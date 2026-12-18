import { z } from 'zod';

export const SITE_UPDATE_CHANNELS = ['stable', 'beta'] as const;
export type SiteUpdateChannel = (typeof SITE_UPDATE_CHANNELS)[number];
export const SiteUpdateChannelSchema = z.enum(SITE_UPDATE_CHANNELS);

export const AUTO_UPDATE_MODES = ['manual', 'patch_only', 'minor_and_patch'] as const;
export type AutoUpdateMode = (typeof AUTO_UPDATE_MODES)[number];
export const AutoUpdateModeSchema = z.enum(AUTO_UPDATE_MODES);

export const SITE_UPDATE_DEPLOYMENT_MODES = ['live_server', 'static_github_pages'] as const;
export type SiteUpdateDeploymentMode = (typeof SITE_UPDATE_DEPLOYMENT_MODES)[number];
export const SiteUpdateDeploymentModeSchema = z.enum(SITE_UPDATE_DEPLOYMENT_MODES);

export const SITE_UPDATE_BUMP_KINDS = ['none', 'patch', 'minor', 'major'] as const;
export type SiteUpdateBumpKind = (typeof SITE_UPDATE_BUMP_KINDS)[number];
export const SiteUpdateBumpKindSchema = z.enum(SITE_UPDATE_BUMP_KINDS);

export const SITE_UPDATE_PREFLIGHT_STATUSES = ['pass', 'warn', 'fail'] as const;
export type SiteUpdatePreflightStatus = (typeof SITE_UPDATE_PREFLIGHT_STATUSES)[number];
export const SiteUpdatePreflightStatusSchema = z.enum(SITE_UPDATE_PREFLIGHT_STATUSES);

export const SiteUpdatePreflightCheckSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  status: SiteUpdatePreflightStatusSchema,
  detail: z.string().min(1),
});
export type SiteUpdatePreflightCheck = z.infer<typeof SiteUpdatePreflightCheckSchema>;

const HttpOrHttpsUrlSchema = z.url({ protocol: /^https?$/ });

export const SiteUpdateReleaseInfoSchema = z.object({
  version: z.string().min(1),
  tag: z.string().min(1),
  published_at: z.string().min(1),
  bump_kind: SiteUpdateBumpKindSchema,
  summary: z.string().min(1),
  highlights: z.array(z.string().min(1)).default([]),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  provenance_url: HttpOrHttpsUrlSchema.nullable(),
  release_url: HttpOrHttpsUrlSchema.nullable(),
  bundle_url: HttpOrHttpsUrlSchema.nullable().optional(),
  spa_assets_url: HttpOrHttpsUrlSchema.nullable().optional(),
  spa_assets_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional(),
  migrations_url: HttpOrHttpsUrlSchema.nullable().optional(),
  dynamic_og_bundle_url: HttpOrHttpsUrlSchema.nullable().optional(),
  dynamic_og_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional(),
  dynamic_og_wasm_url: HttpOrHttpsUrlSchema.nullable().optional(),
  dynamic_og_wasm_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional(),
  dynamic_og_wasm_module_name: z.string().min(1).nullable().optional(),
  requires_migrations: z.array(z.string().min(1)).default([]),
  breaking_notes: z.string().nullable().default(null),
});
export type SiteUpdateReleaseInfo = z.infer<typeof SiteUpdateReleaseInfoSchema>;

export const SiteUpdatePolicySchema = z.object({
  mode: AutoUpdateModeSchema,
  channel: SiteUpdateChannelSchema,
  auto_backup_before_update: z.boolean(),
  auto_rollback_on_health_failure: z.boolean(),
  maintenance_window_utc: z
    .string()
    .regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/)
    .nullable()
    .default(null),
  updated_at: z.string().nullable().default(null),
  updated_by: z.string().nullable().default(null),
});
export type SiteUpdatePolicy = z.infer<typeof SiteUpdatePolicySchema>;

export const DEFAULT_SITE_UPDATE_POLICY: SiteUpdatePolicy = {
  mode: 'patch_only',
  channel: 'stable',
  auto_backup_before_update: true,
  auto_rollback_on_health_failure: true,
  maintenance_window_utc: '03:00-05:00',
  updated_at: null,
  updated_by: null,
};

export const SiteUpdateCheckpointSchema = z.object({
  checkpoint_id: z.string().min(1),
  created_at: z.string().min(1),
  created_by: z.string().min(1),
  from_version: z.string().min(1),
  target_version: z.string().min(1),
  head_revision_id: z.number().int().nonnegative(),
  entity_count: z.number().int().nonnegative(),
  schema_migration_level: z.string().nullable(),
  backup_ref: z.string().min(1),
  d1_bookmark: z.string().nullable().default(null),
  worker_version_id: z.string().min(1).nullable().optional(),
  note: z.string().nullable().default(null),
});
export type SiteUpdateCheckpoint = z.infer<typeof SiteUpdateCheckpointSchema>;

export const SITE_UPDATE_STEP_NAMES = [
  'preflight',
  'backup',
  'verify',
  'migrate',
  'apply',
  'health_check',
  'rollback',
] as const;
export type SiteUpdateStepName = (typeof SITE_UPDATE_STEP_NAMES)[number];
export const SiteUpdateStepNameSchema = z.enum(SITE_UPDATE_STEP_NAMES);

export const SiteUpdateStepLogSchema = z.object({
  step: SiteUpdateStepNameSchema,
  status: z.enum(['pass', 'fail', 'skipped']),
  detail: z.string().min(1),
  duration_ms: z.number().int().nonnegative(),
});
export type SiteUpdateStepLog = z.infer<typeof SiteUpdateStepLogSchema>;

export const SiteUpdateRunRecordSchema = z.object({
  run_id: z.string().min(1),
  kind: z.enum(['apply', 'rollback']),
  status: z.enum(['succeeded', 'rolled_back', 'failed']),
  from_version: z.string().min(1),
  to_version: z.string().min(1),
  triggered_by: z.string().min(1),
  trigger_source: z.enum(['admin_panel', 'auto_policy']),
  started_at: z.string().min(1),
  completed_at: z.string().min(1),
  checkpoint_id: z.string().nullable(),
  error_message: z.string().nullable().default(null),
  steps: z.array(SiteUpdateStepLogSchema),
});
export type SiteUpdateRunRecord = z.infer<typeof SiteUpdateRunRecordSchema>;

export const AdminSiteUpdatesResponseSchema = z.object({
  current_version: z.string().min(1),
  deployment_mode: SiteUpdateDeploymentModeSchema,
  supports_live_apply: z.boolean(),
  github_writeback_required: z.literal(false),
  release_feed_origin: z.string().min(1),
  last_checked_at: z.string().nullable(),
  available_release: SiteUpdateReleaseInfoSchema.nullable(),
  policy: SiteUpdatePolicySchema,
  preflight_checks: z.array(SiteUpdatePreflightCheckSchema),
  checkpoints: z.array(SiteUpdateCheckpointSchema),
  recent_runs: z.array(SiteUpdateRunRecordSchema),
  pending_migrations: z.array(z.string()),
});
export type AdminSiteUpdatesResponse = z.infer<typeof AdminSiteUpdatesResponseSchema>;

export const UpdateSiteUpdatePolicyRequestSchema = z.object({
  mode: AutoUpdateModeSchema,
  channel: SiteUpdateChannelSchema,
  auto_backup_before_update: z.boolean(),
  auto_rollback_on_health_failure: z.boolean(),
  maintenance_window_utc: z
    .string()
    .regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/)
    .nullable()
    .optional(),
});
export type UpdateSiteUpdatePolicyRequest = z.infer<typeof UpdateSiteUpdatePolicyRequestSchema>;

export const ApplySiteUpdateRequestSchema = z.object({
  target_version: z.string().min(1),
  create_backup: z.boolean().default(true),
  confirm_major_upgrade: z.boolean().default(false),
});
export type ApplySiteUpdateRequest = z.infer<typeof ApplySiteUpdateRequestSchema>;

export const RollbackSiteUpdateRequestSchema = z.object({
  checkpoint_id: z.string().min(1),
  restore_data_snapshot: z.boolean().default(false),
  reason: z.string().max(240).optional(),
});
export type RollbackSiteUpdateRequest = z.infer<typeof RollbackSiteUpdateRequestSchema>;

export const SiteUpdateMutationResponseSchema = z.object({
  run: SiteUpdateRunRecordSchema,
  status: AdminSiteUpdatesResponseSchema,
});
export type SiteUpdateMutationResponse = z.infer<typeof SiteUpdateMutationResponseSchema>;

export function parseAdminSiteUpdatesResponse(raw: unknown): AdminSiteUpdatesResponse {
  return AdminSiteUpdatesResponseSchema.parse(raw);
}

export function parseSiteUpdateMutationResponse(raw: unknown): SiteUpdateMutationResponse {
  return SiteUpdateMutationResponseSchema.parse(raw);
}

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return a.localeCompare(b);
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

export function classifySemverBump(currentVersion: string, targetVersion: string): SiteUpdateBumpKind {
  const cur = parseSemver(currentVersion);
  const tgt = parseSemver(targetVersion);
  if (!cur || !tgt || compareSemver(targetVersion, currentVersion) <= 0) {
    return 'none';
  }
  if (tgt.major > cur.major) return 'major';
  if (tgt.minor > cur.minor) return 'minor';
  return 'patch';
}

export const DEFAULT_ALLOWED_RELEASE_ORIGINS: readonly string[] = [
  'https://api.github.com',
  'https://github.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
  'https://registry.npmjs.org',
];

export interface ReleaseSafetyVerificationInput {
  readonly currentVersion: string;
  readonly release: SiteUpdateReleaseInfo;
  readonly nowIso: string;
  readonly maxMetadataAgeDays?: number;
  readonly allowedOrigins?: readonly string[];
  readonly expectedSha256?: string | null;
  readonly expectedSpaAssetsSha256?: string | null;
  readonly expectedDynamicOgSha256?: string | null;
  readonly expectedDynamicOgWasmSha256?: string | null;
}

export interface ReleaseSafetyVerificationResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

/**
 * TUF-inspired release verification gate:
 * - Enforces HTTPS + allowlisted origins (SSRF/MITM protection)
 * - Enforces strictly monotonic version progression (blocks rollback attacks on apply)
 * - Enforces metadata freshness window (blocks indefinite freeze attacks)
 * - Verifies SHA-256 digest format and exact match when expected digest is supplied
 */
export function verifyReleaseSafety(input: ReleaseSafetyVerificationInput): ReleaseSafetyVerificationResult {
  const reasons: string[] = [];
  const allowedOrigins = input.allowedOrigins ?? DEFAULT_ALLOWED_RELEASE_ORIGINS;
  const maxAgeDays = input.maxMetadataAgeDays ?? 365;

  if (!parseSemver(input.release.version)) {
    reasons.push(`Release version "${input.release.version}" is not valid SemVer.`);
  } else if (compareSemver(input.release.version, input.currentVersion) <= 0) {
    reasons.push(
      `Release ${input.release.version} is not newer than installed ${input.currentVersion} (rollback attack blocked).`
    );
  }

  for (const [label, rawUrl] of [
    ['release URL', input.release.release_url],
    ['provenance URL', input.release.provenance_url],
    ['bundle URL', input.release.bundle_url ?? null],
    ['SPA assets URL', input.release.spa_assets_url ?? null],
    ['migrations URL', input.release.migrations_url ?? null],
    ['dynamic-OG bundle URL', input.release.dynamic_og_bundle_url ?? null],
    ['dynamic-OG WASM URL', input.release.dynamic_og_wasm_url ?? null],
  ] as const) {
    if (!rawUrl) continue;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:') {
        reasons.push(`Untrusted ${label}: HTTPS is required.`);
      } else if (!allowedOrigins.includes(parsed.origin)) {
        reasons.push(`Untrusted ${label} origin "${parsed.origin}".`);
      }
    } catch {
      reasons.push(`Malformed ${label}.`);
    }
  }

  const publishedMs = Date.parse(input.release.published_at);
  const nowMs = Date.parse(input.nowIso);
  if (Number.isNaN(publishedMs)) {
    reasons.push('Release published_at timestamp is invalid.');
  } else if (!Number.isNaN(nowMs)) {
    const ageDays = (nowMs - publishedMs) / (1000 * 60 * 60 * 24);
    if (ageDays > maxAgeDays) {
      reasons.push(`Release metadata is older than ${maxAgeDays} days (possible freeze attack).`);
    }
  }

  if (input.release.sha256 !== null && !/^[a-f0-9]{64}$/.test(input.release.sha256)) {
    reasons.push('Release SHA-256 digest is malformed.');
  }
  if (
    input.expectedSha256 &&
    input.release.sha256 &&
    input.release.sha256.toLowerCase() !== input.expectedSha256.toLowerCase()
  ) {
    reasons.push('Release SHA-256 checksum mismatch.');
  }

  const spaSha256 = input.release.spa_assets_sha256 ?? null;
  if (spaSha256 !== null && !/^[a-f0-9]{64}$/.test(spaSha256)) {
    reasons.push('Release SPA assets SHA-256 digest is malformed.');
  }
  if (
    input.expectedSpaAssetsSha256 &&
    spaSha256 &&
    spaSha256.toLowerCase() !== input.expectedSpaAssetsSha256.toLowerCase()
  ) {
    reasons.push('Release SPA assets SHA-256 checksum mismatch.');
  }

  const dynamicOgSha256 = input.release.dynamic_og_sha256 ?? null;
  if (dynamicOgSha256 !== null && !/^[a-f0-9]{64}$/.test(dynamicOgSha256)) {
    reasons.push('Release dynamic-OG bundle SHA-256 digest is malformed.');
  }
  if (
    input.expectedDynamicOgSha256 &&
    dynamicOgSha256 &&
    dynamicOgSha256.toLowerCase() !== input.expectedDynamicOgSha256.toLowerCase()
  ) {
    reasons.push('Release dynamic-OG bundle SHA-256 checksum mismatch.');
  }

  const dynamicOgWasmSha256 = input.release.dynamic_og_wasm_sha256 ?? null;
  if (dynamicOgWasmSha256 !== null && !/^[a-f0-9]{64}$/.test(dynamicOgWasmSha256)) {
    reasons.push('Release dynamic-OG WASM SHA-256 digest is malformed.');
  }
  if (
    input.expectedDynamicOgWasmSha256 &&
    dynamicOgWasmSha256 &&
    dynamicOgWasmSha256.toLowerCase() !== input.expectedDynamicOgWasmSha256.toLowerCase()
  ) {
    reasons.push('Release dynamic-OG WASM SHA-256 checksum mismatch.');
  }

  return { ok: reasons.length === 0, reasons };
}

export function isEligibleForAutoUpdate(
  policy: SiteUpdatePolicy,
  currentVersion: string,
  targetVersion: string
): boolean {
  if (policy.mode === 'manual') {
    return false;
  }
  const bump = classifySemverBump(currentVersion, targetVersion);
  if (bump === 'none' || bump === 'major') {
    return false;
  }
  if (policy.mode === 'patch_only') {
    return bump === 'patch';
  }
  return bump === 'patch' || bump === 'minor';
}

const MAINTENANCE_WINDOW_RE = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

/**
 * Evaluates whether a UTC timestamp falls inside an optional HH:MM-HH:MM maintenance window.
 * Supports midnight-wrapping windows (e.g. "23:00-02:00"). Null window means unrestricted.
 */
export function isWithinMaintenanceWindowUtc(windowUtc: string | null | undefined, now: Date): boolean {
  if (!windowUtc) {
    return true;
  }
  const match = MAINTENANCE_WINDOW_RE.exec(windowUtc.trim());
  if (!match) {
    return false;
  }
  const startH = Number(match[1]);
  const startM = Number(match[2]);
  const endH = Number(match[3]);
  const endM = Number(match[4]);
  if (startH > 23 || endH > 23 || startM > 59 || endM > 59) {
    return false;
  }
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;
  if (startMinutes === endMinutes) {
    return true;
  }
  const nowMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (startMinutes < endMinutes) {
    return nowMinutes >= startMinutes && nowMinutes < endMinutes;
  }
  return nowMinutes >= startMinutes || nowMinutes < endMinutes;
}

export interface StaticAutoUpdatePrBodyInput {
  readonly currentVersion: string;
  readonly targetVersion: string;
  readonly bumpKind: SiteUpdateBumpKind;
  readonly highlights: readonly string[];
  readonly releaseUrl?: string | null;
  readonly provenanceUrl?: string | null;
  readonly validationPassed: boolean;
  readonly schemaCompatible: boolean;
  readonly breakingNotes?: string | null;
}

/**
 * Generates a calm, hobbyist-friendly Pull Request description for static (no-backend)
 * GitHub Pages Kinloom sites updated via automated PR workflow.
 */
export function buildStaticAutoUpdatePrBody(input: StaticAutoUpdatePrBodyInput): string {
  const bumpLabel =
    input.bumpKind === 'major'
      ? 'Major upgrade — review notes before merging'
      : input.bumpKind === 'minor'
        ? 'Minor update — new features & improvements'
        : 'Patch update — bug fixes & security improvements';

  const lines: string[] = [
    `## Kinloom Update: \`v${input.currentVersion}\` → \`v${input.targetVersion}\``,
    '',
    `**Update type:** ${bumpLabel}`,
    `**Archive data safety:** ${input.schemaCompatible ? 'Your `data/*.yaml` files passed schema validation with zero changes required.' : 'Schema review required before merging.'}`,
    `**Build & checks:** ${input.validationPassed ? 'Static build and archive verification passed.' : 'Checks require attention — inspect workflow logs before merging.'}`,
    '',
    '### What changed',
    ...(input.highlights.length > 0
      ? input.highlights.map((item) => `- ${item}`)
      : ['- General stability, security, and archival UI improvements.']),
  ];

  if (input.breakingNotes) {
    lines.push('', '### Review before merging', input.breakingNotes);
  }

  if (input.releaseUrl || input.provenanceUrl) {
    lines.push('', '### Verification & provenance');
    if (input.releaseUrl) {
      lines.push(`- Release notes: ${input.releaseUrl}`);
    }
    if (input.provenanceUrl) {
      lines.push(`- SLSA provenance bundle: ${input.provenanceUrl}`);
    }
  }

  lines.push(
    '',
    '### Easy rollback',
    'If anything looks unexpected after merging, click **Revert** on this Pull Request in GitHub (or run `git revert <merge-commit>`) to restore `v' +
      input.currentVersion +
      '` cleanly. Your family archive data in `data/` is untouched.'
  );

  return `${lines.join('\n')}\n`;
}
