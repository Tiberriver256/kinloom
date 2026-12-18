import { describe, expect, it } from 'vitest';
import {
  buildStaticAutoUpdatePrBody,
  classifySemverBump,
  compareSemver,
  DEFAULT_SITE_UPDATE_POLICY,
  isEligibleForAutoUpdate,
  isWithinMaintenanceWindowUtc,
  parseAdminSiteUpdatesResponse,
  parseSemver,
  parseSiteUpdateMutationResponse,
  type SiteUpdateReleaseInfo,
  SiteUpdateReleaseInfoSchema,
  verifyReleaseSafety,
} from './siteUpdates.js';

const validRelease: SiteUpdateReleaseInfo = {
  version: '0.92.0',
  tag: 'v0.92.0',
  published_at: '2026-11-28T12:00:00Z',
  bump_kind: 'minor',
  summary: 'Admin Panel automatic updates and rollback.',
  highlights: ['One-click updates from Admin Panel', 'Automatic pre-update backups'],
  sha256: 'a1ba67a130459e662b49538193e8c2e2cdf4f19ec11af902db8fd658a4b1eed0',
  provenance_url:
    'https://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-v0.92.0.intoto.jsonl',
  release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.92.0',
  requires_migrations: ['0009_site_updates.sql'],
  breaking_notes: null,
};

describe('siteUpdates pure domain contracts & TUF-inspired security gates', () => {
  it('parses, compares, and classifies SemVer bumps accurately including prereleases and invalid inputs', () => {
    expect(parseSemver('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: null });
    expect(parseSemver('0.92.0-beta.1')).toEqual({ major: 0, minor: 92, patch: 0, prerelease: 'beta.1' });
    expect(parseSemver('not-a-version')).toBeNull();

    expect(compareSemver('1.0.0', '0.99.9')).toBeGreaterThan(0);
    expect(compareSemver('0.92.0', '0.91.9')).toBeGreaterThan(0);
    expect(compareSemver('0.91.1', '0.91.0')).toBeGreaterThan(0);
    expect(compareSemver('0.92.0', '0.92.0-beta.1')).toBeGreaterThan(0);
    expect(compareSemver('0.92.0-beta.1', '0.92.0')).toBeLessThan(0);
    expect(compareSemver('0.92.0-beta.2', '0.92.0-beta.1')).toBeGreaterThan(0);
    expect(compareSemver('0.91.0', '0.91.0')).toBe(0);
    expect(compareSemver('bad', '0.91.0')).not.toBe(0);

    expect(classifySemverBump('0.91.0', '0.91.1')).toBe('patch');
    expect(classifySemverBump('0.91.0', '0.92.0')).toBe('minor');
    expect(classifySemverBump('0.91.0', '1.0.0')).toBe('major');
    expect(classifySemverBump('0.91.0', '0.90.0')).toBe('none');
    expect(classifySemverBump('bad', '0.91.1')).toBe('none');
  });

  it('blocks rollback attacks, freeze attacks, non-HTTPS/untrusted/malformed origins, invalid timestamps, and SHA-256 errors', () => {
    expect(
      verifyReleaseSafety({
        currentVersion: '0.91.0',
        release: {
          ...validRelease,
          spa_assets_url:
            'https://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-spa-assets-v0.92.0.json',
          spa_assets_sha256: 'b'.repeat(64),
        },
        nowIso: '2026-11-29T12:00:00Z',
        expectedSha256: validRelease.sha256,
        expectedSpaAssetsSha256: 'b'.repeat(64),
      })
    ).toEqual({ ok: true, reasons: [] });

    // Invalid release version
    const invalidVer = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, version: 'not-semver' },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(invalidVer.ok).toBe(false);
    expect(invalidVer.reasons[0]).toContain('not valid SemVer');

    // Rollback attack: older version served during apply
    const rollbackCheck = verifyReleaseSafety({
      currentVersion: '0.93.0',
      release: validRelease,
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(rollbackCheck.ok).toBe(false);
    expect(rollbackCheck.reasons[0]).toContain('rollback attack blocked');

    // Freeze attack: stale metadata & invalid published_at
    const freezeCheck = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, published_at: '2024-01-01T00:00:00Z' },
      nowIso: '2026-11-29T12:00:00Z',
      maxMetadataAgeDays: 90,
    });
    expect(freezeCheck.ok).toBe(false);
    expect(freezeCheck.reasons.some((r) => r.includes('freeze attack'))).toBe(true);

    const badTimestamp = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, published_at: 'not-a-date' },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(badTimestamp.ok).toBe(false);
    expect(badTimestamp.reasons).toContain('Release published_at timestamp is invalid.');

    // SSRF / untrusted origin, HTTP, and malformed URL (including bundle_url, spa_assets_url, and migrations_url)
    const ssrfCheck = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: {
        ...validRelease,
        release_url: 'http://evil.example.com/release',
        provenance_url: 'https://evil.example.com/fake.intoto.jsonl',
        bundle_url: 'https://evil.example.com/worker.mjs',
        spa_assets_url: 'https://evil.example.com/spa.json',
        migrations_url: 'http://github.com/migrations.json',
      },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(ssrfCheck.ok).toBe(false);
    expect(ssrfCheck.reasons.length).toBeGreaterThanOrEqual(5);

    // GitHub release asset CDN redirect hosts are explicitly allowlisted
    const githubCdnCheck = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: {
        ...validRelease,
        bundle_url:
          'https://release-assets.githubusercontent.com/github-production-release-asset/1/kinloom-worker-v0.92.0.mjs',
        spa_assets_url:
          'https://objects.githubusercontent.com/github-production-release-asset/1/kinloom-spa-assets-v0.92.0.json',
      },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(githubCdnCheck).toEqual({ ok: true, reasons: [] });

    const malformedUrlCheck = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, release_url: ':::not-a-url:::', provenance_url: null },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(malformedUrlCheck.ok).toBe(false);
    expect(malformedUrlCheck.reasons).toContain('Malformed release URL.');

    // Malformed SHA-256 & mismatch (Worker bundle + SPA assets bundle)
    const badShaFormat = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, sha256: 'short-hash', spa_assets_sha256: 'bad-spa-hash' },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(badShaFormat.ok).toBe(false);
    expect(badShaFormat.reasons).toContain('Release SHA-256 digest is malformed.');
    expect(badShaFormat.reasons).toContain('Release SPA assets SHA-256 digest is malformed.');

    const hashCheck = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: { ...validRelease, spa_assets_sha256: 'b'.repeat(64) },
      nowIso: '2026-11-29T12:00:00Z',
      expectedSha256: '0'.repeat(64),
      expectedSpaAssetsSha256: 'c'.repeat(64),
    });
    expect(hashCheck.ok).toBe(false);
    expect(hashCheck.reasons).toContain('Release SHA-256 checksum mismatch.');
    expect(hashCheck.reasons).toContain('Release SPA assets SHA-256 checksum mismatch.');

    const dynamicOgUnsafe = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: {
        ...validRelease,
        dynamic_og_bundle_url: 'https://evil.example/kinloom-worker-dynamic-og-v0.92.0.mjs',
        dynamic_og_wasm_url:
          'http://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-resvg-v0.92.0.wasm',
        dynamic_og_sha256: 'bad-og-sha',
        dynamic_og_wasm_sha256: 'bad-wasm-sha',
      },
      nowIso: '2026-11-29T12:00:00Z',
    });
    expect(dynamicOgUnsafe.ok).toBe(false);
    expect(dynamicOgUnsafe.reasons).toContain(
      'Untrusted dynamic-OG bundle URL origin "https://evil.example".'
    );
    expect(dynamicOgUnsafe.reasons).toContain('Untrusted dynamic-OG WASM URL: HTTPS is required.');
    expect(dynamicOgUnsafe.reasons).toContain('Release dynamic-OG bundle SHA-256 digest is malformed.');
    expect(dynamicOgUnsafe.reasons).toContain('Release dynamic-OG WASM SHA-256 digest is malformed.');

    const dynamicOgMismatch = verifyReleaseSafety({
      currentVersion: '0.91.0',
      release: {
        ...validRelease,
        dynamic_og_bundle_url:
          'https://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-worker-dynamic-og-v0.92.0.mjs',
        dynamic_og_wasm_url:
          'https://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-resvg-v0.92.0.wasm',
        dynamic_og_sha256: 'd'.repeat(64),
        dynamic_og_wasm_sha256: 'e'.repeat(64),
      },
      nowIso: '2026-11-29T12:00:00Z',
      expectedDynamicOgSha256: '1'.repeat(64),
      expectedDynamicOgWasmSha256: '2'.repeat(64),
    });
    expect(dynamicOgMismatch.ok).toBe(false);
    expect(dynamicOgMismatch.reasons).toContain('Release dynamic-OG bundle SHA-256 checksum mismatch.');
    expect(dynamicOgMismatch.reasons).toContain('Release dynamic-OG WASM SHA-256 checksum mismatch.');
  });

  it('enforces auto-update policy eligibility and UTC maintenance windows', () => {
    expect(isEligibleForAutoUpdate(DEFAULT_SITE_UPDATE_POLICY, '0.91.0', '0.91.1')).toBe(true);
    expect(isEligibleForAutoUpdate(DEFAULT_SITE_UPDATE_POLICY, '0.91.0', '0.92.0')).toBe(false);
    expect(
      isEligibleForAutoUpdate({ ...DEFAULT_SITE_UPDATE_POLICY, mode: 'minor_and_patch' }, '0.91.0', '0.92.0')
    ).toBe(true);
    expect(
      isEligibleForAutoUpdate({ ...DEFAULT_SITE_UPDATE_POLICY, mode: 'minor_and_patch' }, '0.91.0', '1.0.0')
    ).toBe(false);
    expect(
      isEligibleForAutoUpdate({ ...DEFAULT_SITE_UPDATE_POLICY, mode: 'manual' }, '0.91.0', '0.91.1')
    ).toBe(false);

    // Maintenance window checks
    expect(isWithinMaintenanceWindowUtc(null, new Date('2026-11-29T12:00:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('03:00-05:00', new Date('2026-11-29T03:00:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('03:00-05:00', new Date('2026-11-29T04:59:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('03:00-05:00', new Date('2026-11-29T05:00:00Z'))).toBe(false);
    expect(isWithinMaintenanceWindowUtc('23:00-02:00', new Date('2026-11-29T23:30:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('23:00-02:00', new Date('2026-11-29T01:15:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('23:00-02:00', new Date('2026-11-29T12:00:00Z'))).toBe(false);
    expect(isWithinMaintenanceWindowUtc('03:00-03:00', new Date('2026-11-29T12:00:00Z'))).toBe(true);
    expect(isWithinMaintenanceWindowUtc('bad-window', new Date('2026-11-29T12:00:00Z'))).toBe(false);
    expect(isWithinMaintenanceWindowUtc('25:00-26:00', new Date('2026-11-29T12:00:00Z'))).toBe(false);
  });

  it('parses AdminSiteUpdatesResponse and SiteUpdateMutationResponse payloads', () => {
    const statusPayload = {
      current_version: '0.99.0',
      deployment_mode: 'live_server' as const,
      supports_live_apply: true,
      github_writeback_required: false as const,
      release_feed_origin: 'https://api.github.com',
      last_checked_at: '2026-11-29T12:00:00Z',
      policy: DEFAULT_SITE_UPDATE_POLICY,
      available_release: {
        ...validRelease,
        spa_assets_url:
          'https://github.com/Tiberriver256/kinloom/releases/download/v0.92.0/kinloom-spa-assets-v0.92.0.json',
        spa_assets_sha256: 'a'.repeat(64),
      },
      preflight_checks: [
        {
          id: 'schema_compat',
          label: 'Schema compatibility',
          status: 'pass' as const,
          detail: 'Additive migration 0010_site_update_runtime.sql is ready.',
        },
      ],
      checkpoints: [],
      recent_runs: [],
      pending_migrations: ['0010_site_update_runtime.sql'],
    };

    const parsedStatus = parseAdminSiteUpdatesResponse(statusPayload);
    expect(parsedStatus.available_release?.spa_assets_sha256).toBe('a'.repeat(64));

    const parsedMutation = parseSiteUpdateMutationResponse({
      run: {
        run_id: 'run_123',
        kind: 'apply',
        status: 'succeeded',
        from_version: '0.99.0',
        to_version: '0.99.1',
        triggered_by: 'admin@archive.example',
        trigger_source: 'admin_panel',
        started_at: '2026-11-29T12:00:00Z',
        completed_at: '2026-11-29T12:00:05Z',
        checkpoint_id: 'chk_123',
        error_message: null,
        steps: [
          {
            step: 'apply',
            status: 'pass',
            detail: 'Promoted ver_123',
            duration_ms: 42,
          },
        ],
      },
      status: statusPayload,
    });
    expect(parsedMutation.run.status).toBe('succeeded');
  });

  it('builds hobbyist-friendly static GitHub Pages auto-PR descriptions for patch, minor, and major releases', () => {
    const minorBody = buildStaticAutoUpdatePrBody({
      currentVersion: '0.91.0',
      targetVersion: '0.92.0',
      bumpKind: 'minor',
      highlights: ['Improved mobile navigation', 'Faster search'],
      releaseUrl: validRelease.release_url,
      provenanceUrl: validRelease.provenance_url,
      validationPassed: true,
      schemaCompatible: true,
    });
    expect(minorBody).toContain('v0.91.0');
    expect(minorBody).toContain('v0.92.0');
    expect(minorBody).toContain('Revert');
    expect(minorBody).toContain('SLSA provenance bundle');

    const majorFailedBody = buildStaticAutoUpdatePrBody({
      currentVersion: '0.92.0',
      targetVersion: '1.0.0',
      bumpKind: 'major',
      highlights: [],
      validationPassed: false,
      schemaCompatible: false,
      breakingNotes: 'Update custom theme tokens.',
    });
    expect(majorFailedBody).toContain('Major upgrade');
    expect(majorFailedBody).toContain('Schema review required');
    expect(majorFailedBody).toContain('Checks require attention');
    expect(majorFailedBody).toContain('Update custom theme tokens.');
    expect(majorFailedBody).toContain('General stability, security, and archival UI improvements.');

    const patchBody = buildStaticAutoUpdatePrBody({
      currentVersion: '0.91.0',
      targetVersion: '0.91.1',
      bumpKind: 'patch',
      highlights: ['Security fix'],
      validationPassed: true,
      schemaCompatible: true,
    });
    expect(patchBody).toContain('Patch update');
  });

  it('enforces http(s) URL protocols in SiteUpdateReleaseInfoSchema while rejecting unsafe schemes', () => {
    expect(SiteUpdateReleaseInfoSchema.safeParse(validRelease).success).toBe(true);
    expect(
      SiteUpdateReleaseInfoSchema.safeParse({
        ...validRelease,
        release_url: 'http://github.com/Tiberriver256/kinloom/releases/tag/v0.92.0',
      }).success
    ).toBe(true);

    for (const unsafeUrl of [
      'javascript:alert(1)',
      'data:text/plain,payload',
      'file:///etc/passwd',
      'ftp://github.com/release.tgz',
    ]) {
      expect(
        SiteUpdateReleaseInfoSchema.safeParse({
          ...validRelease,
          release_url: unsafeUrl,
        }).success
      ).toBe(false);
      expect(
        SiteUpdateReleaseInfoSchema.safeParse({
          ...validRelease,
          bundle_url: unsafeUrl,
        }).success
      ).toBe(false);
    }
  });
});
