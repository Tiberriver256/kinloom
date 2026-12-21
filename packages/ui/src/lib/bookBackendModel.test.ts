import { describe, expect, it } from 'vitest';
import {
  formatBackendKindLabel,
  formatShortHash,
  parseUiBookBackendHealth,
  parseUiBookBackendSchedule,
  parseUiBookBackendSetup,
  parseUiBookBackendSync,
  parseUiBookBackendTrigger,
  parseUiBookPrebuiltResponse,
} from './bookBackendModel.js';

describe('bookBackendModel parsers and formatters', () => {
  it('throws on malformed responses for every parser', () => {
    expect(() => parseUiBookBackendHealth(null)).toThrow('Malformed book backend health response.');
    expect(() => parseUiBookBackendHealth({})).toThrow('Malformed book backend health response.');
    expect(() => parseUiBookBackendSetup(null)).toThrow('Malformed book backend setup response.');
    expect(() => parseUiBookBackendSchedule(null)).toThrow('Malformed book backend schedule response.');
    expect(() => parseUiBookBackendSchedule({ schedule: null })).toThrow(
      'Malformed book backend schedule response.'
    );
    expect(() => parseUiBookBackendTrigger(null)).toThrow('Malformed book backend trigger response.');
    expect(() => parseUiBookBackendSync(null)).toThrow('Malformed book backend sync response.');
    expect(() => parseUiBookPrebuiltResponse(null, (id) => id)).toThrow('Malformed prebuilt books response.');
  });

  it('parses health, setup, schedule, trigger, and sync responses across valid and fallback enum values', () => {
    const health = parseUiBookBackendHealth({
      backendId: 'b1',
      backendKind: 'unknown-kind',
      status: 'unknown-status',
      monitored: 'not-bool',
      summary: 123,
      checkedAt: null,
      lastBuildAt: '',
      lastBuildStatus: 'unknown-build',
      lastBuildUrl: 'https://archive.example.com/run/1',
      contentHashDrift: true,
      pluginVersionDrift: false,
      deployedPluginVersion: '0.157.0',
      expectedPluginVersion: '0.157.0',
      checks: [
        null,
        { notId: true },
        { id: 'c1', status: 'pass', detail: 'ok' },
        { id: 'c2', label: 'Check 2', status: 'warn', detail: 'warn', remediation: 'Fix it' },
        { id: 'c3', label: 'Check 3', status: 'fail', detail: 'fail' },
        { id: 'c4', label: 'Check 4', status: 'bogus', detail: 'fallback' },
      ],
    });
    expect(health.backendKind).toBe('static');
    expect(health.status).toBe('unconfigured');
    expect(health.lastBuildStatus).toBe('idle');
    expect(health.lastBuildUrl).toBe('https://archive.example.com/run/1');
    expect(health.checks).toHaveLength(4);
    expect(health.checks[0]?.label).toBe('c1');
    expect(health.checks[1]?.remediation).toBe('Fix it');
    expect(health.checks[3]?.status).toBe('warn');

    const healthVariants = ['healthy', 'degraded', 'unhealthy', 'static_pipeline', 'unconfigured'] as const;
    for (const status of healthVariants) {
      expect(parseUiBookBackendHealth({ backendId: 'b', status, checks: 'not-array' }).status).toBe(status);
    }
    const buildVariants = ['idle', 'queued', 'running', 'succeeded', 'failed', 'skipped_unchanged'] as const;
    for (const lastBuildStatus of buildVariants) {
      expect(
        parseUiBookBackendHealth({ backendId: 'b', backendKind: 'github-actions', lastBuildStatus })
          .lastBuildStatus
      ).toBe(lastBuildStatus);
    }

    const setup = parseUiBookBackendSetup({
      backendId: 'b2',
      backendKind: 'cloudflare-container',
      ready: true,
      summary: 'Ready',
      checkedAt: '2026-12-14T00:00:00Z',
      checks: [],
    });
    expect(setup.backendKind).toBe('cloudflare-container');
    expect(setup.ready).toBe(true);

    const schedule = parseUiBookBackendSchedule({
      backendId: 'b2',
      backendKind: 'github-actions',
      schedule: {
        supported: true,
        enabled: true,
        cron: '0 3 * * 0',
        timezone: 'America/New_York',
        description: 'Weekly build',
        lastRunAt: '2026-12-07T03:00:00Z',
        nextRunAt: '2026-12-14T03:00:00Z',
        source: 'workflow',
      },
    });
    expect(schedule.schedule.cron).toBe('0 3 * * 0');

    const trigger = parseUiBookBackendTrigger({
      accepted: true,
      status: 'queued',
      runId: 'run-1',
      runUrl: 'https://archive.example.com/runs/1',
      message: 'Queued',
      triggeredAt: '2026-12-14T00:00:00Z',
    });
    expect(trigger.accepted).toBe(true);

    const syncWithUrl = parseUiBookBackendSync({
      updated: true,
      targetVersion: '0.157.0',
      previousVersion: '0.156.0',
      targetResource: 'workflow',
      summary: 'Updated',
      syncedAt: '2026-12-14T00:00:00Z',
      changeUrl: 'https://archive.example.com/pr/1',
    });
    expect(syncWithUrl.changeUrl).toBe('https://archive.example.com/pr/1');

    const syncNoUrl = parseUiBookBackendSync({
      updated: false,
      targetVersion: '0.157.0',
      previousVersion: null,
      targetResource: 'workflow',
      summary: 'Unchanged',
      syncedAt: '2026-12-14T00:00:00Z',
    });
    expect(syncNoUrl.changeUrl).toBeUndefined();
  });

  it('parses prebuilt manifests, chapter outlines, safe cover URLs, and formats labels and hashes', () => {
    const withManifest = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:abcdef1234567890',
        publishedContentHash: 'sha256:abcdef1234567890',
        isUpToDate: true,
        lastBuildAt: '2026-12-14T00:00:00Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:abcdef1234567890',
          engineVersion: '0.15.1',
          irSchemaVersion: '1',
          edition: 'private',
          publishedAt: '2026-12-14T00:00:00Z',
          publishedBy: 'steward@example.org',
          backendKind: 'github-actions',
          totalPeople: 42,
          totalVolumes: Number.NaN,
          artifacts: [
            null,
            { notArtifactId: 1 },
            {
              artifactId: 'art-1',
              format: 'landscape-pdf',
              kind: 'cover',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Volume I',
              filename: 'book.pdf',
              contentType: 'application/pdf',
              byteLength: 1024,
              pageCount: 120,
              coverPreviewUrl: '/api/plugins/book-publishing/cover/art-1',
              chapterSummaries: [
                null,
                { title: '   ' },
                { title: 'Preface', startPage: 1 },
                { title: 'Appendix', startPage: 0 },
              ],
              sha256: 'abc',
              r2Key: 'books/art-1.pdf',
            },
            {
              artifactId: 'art-2',
              format: 'epub',
              kind: 'epub',
              coverPreviewUrl: 'https://evil.example.com/cover.png',
              chapterSummaries: [{ title: '   ' }],
            },
            {
              artifactId: 'art-3',
              format: 'unknown',
              kind: 'unknown',
              chapterSummaries: 'not-array',
            },
          ],
        },
      },
      (id) => `/download/${id}`
    );

    expect(withManifest.manifest?.edition).toBe('private');
    expect(withManifest.manifest?.totalVolumes).toBe(1);
    expect(withManifest.manifest?.artifacts).toHaveLength(3);
    expect(withManifest.manifest?.artifacts[0]?.coverPreviewUrl).toBe(
      '/api/plugins/book-publishing/cover/art-1'
    );
    expect(withManifest.manifest?.artifacts[0]?.chapterSummaries).toEqual([
      { title: 'Preface', startPage: 1 },
      { title: 'Appendix' },
    ]);
    expect(withManifest.manifest?.artifacts[1]?.coverPreviewUrl).toBeUndefined();
    expect(withManifest.manifest?.artifacts[1]?.chapterSummaries).toBeUndefined();
    expect(withManifest.manifest?.artifacts[2]?.format).toBe('portrait-pdf');
    expect(withManifest.manifest?.artifacts[2]?.kind).toBe('interior');

    const noManifest = parseUiBookPrebuiltResponse(
      { currentContentHash: 'sha256:1234', manifest: null },
      (id) => id
    );
    expect(noManifest.manifest).toBeNull();

    expect(formatBackendKindLabel('github-actions')).toBe('GitHub Actions');
    expect(formatBackendKindLabel('cloudflare-container')).toBe('Cloudflare Container');
    expect(formatBackendKindLabel('static')).toBe('Static Publish Pipeline');

    expect(formatShortHash(null)).toBe('Never published');
    expect(formatShortHash('sha256:0123456789abcdef0123')).toBe('0123456789ab');
  });

  it('parses multi-volume EPUB artifacts, epub-bundle zip metadata, and legacy manifests without EPUB extensions', () => {
    const multiVolume = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:epubmulti12345678',
        publishedContentHash: 'sha256:epubmulti12345678',
        isUpToDate: true,
        lastBuildAt: '2026-12-21T00:00:00Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:epubmulti12345678',
          engineVersion: '2.3.4',
          irSchemaVersion: '2.1.0',
          edition: 'public',
          publishedAt: '2026-12-21T00:00:00Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 320,
          totalVolumes: 2,
          epubTotalVolumes: 3,
          artifacts: [
            {
              artifactId: 'epub-vol-01',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 3,
              volumeTitle: 'Example Archive, Vol. 1 of 3 (1740-1850)',
              filename: 'book-vol-01.epub',
              contentType: 'application/epub+zip',
              byteLength: 40_265_318,
              kindleCompatible: true,
              sha256: 'sha256:e1',
              r2Key: 'books/epubmulti/book-vol-01.epub',
            },
            {
              artifactId: 'epub-bundle',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Example Archive (All 3 EPUB Volumes)',
              filename: 'example-archive-epub-volumes.zip',
              contentType: 'application/zip',
              byteLength: 109_366_477,
              epubVolumeCount: 3,
              kindleCompatible: true,
              sha256: 'sha256:ezip',
              r2Key: 'books/epubmulti/example-archive-epub-volumes.zip',
            },
          ],
        },
      },
      (id) => `/api/plugins/book-publishing/prebuilt/download/${id}`
    );

    expect(multiVolume.manifest?.epubTotalVolumes).toBe(3);
    expect(multiVolume.manifest?.artifacts).toHaveLength(2);
    expect(multiVolume.manifest?.artifacts[0]).toMatchObject({
      artifactId: 'epub-vol-01',
      format: 'epub',
      kind: 'epub',
      volumeNumber: 1,
      totalVolumes: 3,
      kindleCompatible: true,
      downloadUrl: '/api/plugins/book-publishing/prebuilt/download/epub-vol-01',
    });
    expect(multiVolume.manifest?.artifacts[1]).toMatchObject({
      artifactId: 'epub-bundle',
      format: 'epub-bundle',
      kind: 'epub-bundle',
      epubVolumeCount: 3,
      kindleCompatible: true,
      contentType: 'application/zip',
      downloadUrl: '/api/plugins/book-publishing/prebuilt/download/epub-bundle',
    });

    const legacy = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:legacy1234',
        publishedContentHash: 'sha256:legacy1234',
        isUpToDate: true,
        lastBuildAt: '2026-12-01T00:00:00Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:legacy1234',
          engineVersion: '2.2.0',
          irSchemaVersion: '2.0.0',
          publishedAt: '2026-12-01T00:00:00Z',
          publishedBy: 'static-cli',
          backendKind: 'static',
          totalPeople: 20,
          totalVolumes: 1,
          epubTotalVolumes: 0,
          artifacts: [
            {
              artifactId: 'epub-complete',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Example Archive',
              filename: 'book.epub',
              contentType: 'application/epub+zip',
              byteLength: 8_500_000,
              epubVolumeCount: 0,
              sha256: 'sha256:legacy-epub',
              r2Key: 'books/legacy/book.epub',
            },
          ],
        },
      },
      (id) => `/download/${id}`
    );

    expect(legacy.manifest?.epubTotalVolumes).toBeUndefined();
    expect(legacy.manifest?.artifacts[0]?.epubVolumeCount).toBeUndefined();
    expect(legacy.manifest?.artifacts[0]?.kindleCompatible).toBeUndefined();
  });
});
