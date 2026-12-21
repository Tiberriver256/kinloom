import {
  type BookBackendBuildStatus,
  type BookBackendCheckStatus,
  type BookBackendHealthReport,
  type BookBackendHealthStatus,
  type BookBackendKind,
  type BookBackendScheduleState,
  type BookBackendSetupCheck,
  type BookBackendSetupReport,
  type BookBackendSyncDeploymentResult,
  type BookBackendTriggerResult,
  type BookPublishedArtifactEntry,
  type BookPublishedChapterOutlineEntry,
  type BookPublishedManifest,
  isSafeSameOriginRelativePath,
} from '@kinloom/core';

export interface UiBookPrebuiltArtifact extends BookPublishedArtifactEntry {
  readonly downloadUrl: string;
}

export interface UiBookPrebuiltManifest extends Omit<BookPublishedManifest, 'artifacts'> {
  readonly artifacts: readonly UiBookPrebuiltArtifact[];
}

export interface UiBookPrebuiltResponse {
  readonly currentContentHash: string;
  readonly publishedContentHash: string | null;
  readonly isUpToDate: boolean;
  readonly lastBuildAt: string | null;
  readonly lastBuildStatus: BookBackendBuildStatus;
  readonly manifest: UiBookPrebuiltManifest | null;
}

export interface UiBookBackendScheduleResponse {
  readonly backendId: string;
  readonly backendKind: BookBackendKind;
  readonly schedule: BookBackendScheduleState;
}

export interface UiBookBackendScheduleUpdateInput {
  readonly enabled: boolean;
  readonly cron: string;
  readonly timezone?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseBackendKind(value: unknown): BookBackendKind {
  if (value === 'static' || value === 'github-actions' || value === 'cloudflare-container') {
    return value;
  }
  return 'static';
}

function parseHealthStatus(value: unknown): BookBackendHealthStatus {
  if (
    value === 'healthy' ||
    value === 'degraded' ||
    value === 'unhealthy' ||
    value === 'static_pipeline' ||
    value === 'unconfigured'
  ) {
    return value;
  }
  return 'unconfigured';
}

function parseBuildStatus(value: unknown): BookBackendBuildStatus {
  if (
    value === 'idle' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'succeeded' ||
    value === 'failed' ||
    value === 'skipped_unchanged'
  ) {
    return value;
  }
  return 'idle';
}

function parseCheckStatus(value: unknown): BookBackendCheckStatus {
  if (value === 'pass' || value === 'warn' || value === 'fail') {
    return value;
  }
  return 'warn';
}

function parseChecks(raw: unknown): BookBackendSetupCheck[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item['id'] === 'string')
    .map((item) => {
      const remediation = asString(item['remediation']);
      return {
        id: asString(item['id']),
        label: asString(item['label'], asString(item['id'])),
        status: parseCheckStatus(item['status']),
        detail: asString(item['detail']),
        ...(remediation ? { remediation } : {}),
      };
    });
}

export function parseUiBookBackendHealth(raw: unknown): BookBackendHealthReport {
  if (!isRecord(raw) || typeof raw['backendId'] !== 'string') {
    throw new Error('Malformed book backend health response.');
  }
  const lastBuildUrl = asNullableString(raw['lastBuildUrl']);
  return {
    backendId: raw['backendId'],
    backendKind: parseBackendKind(raw['backendKind']),
    status: parseHealthStatus(raw['status']),
    monitored: asBoolean(raw['monitored'], false),
    summary: asString(raw['summary']),
    checkedAt: asString(raw['checkedAt']),
    lastBuildAt: asNullableString(raw['lastBuildAt']),
    lastBuildStatus: parseBuildStatus(raw['lastBuildStatus']),
    ...(lastBuildUrl ? { lastBuildUrl } : {}),
    contentHashDrift: asBoolean(raw['contentHashDrift'], false),
    pluginVersionDrift: asBoolean(raw['pluginVersionDrift'], false),
    deployedPluginVersion: asNullableString(raw['deployedPluginVersion']),
    expectedPluginVersion: asString(raw['expectedPluginVersion']),
    checks: parseChecks(raw['checks']),
  };
}

export function parseUiBookBackendSetup(raw: unknown): BookBackendSetupReport {
  if (!isRecord(raw) || typeof raw['backendId'] !== 'string') {
    throw new Error('Malformed book backend setup response.');
  }
  return {
    backendId: raw['backendId'],
    backendKind: parseBackendKind(raw['backendKind']),
    ready: asBoolean(raw['ready'], false),
    summary: asString(raw['summary']),
    checkedAt: asString(raw['checkedAt']),
    checks: parseChecks(raw['checks']),
  };
}

export function parseUiBookBackendSchedule(raw: unknown): UiBookBackendScheduleResponse {
  if (!isRecord(raw) || !isRecord(raw['schedule'])) {
    throw new Error('Malformed book backend schedule response.');
  }
  const s = raw['schedule'];
  return {
    backendId: asString(raw['backendId']),
    backendKind: parseBackendKind(raw['backendKind']),
    schedule: {
      supported: asBoolean(s['supported'], false),
      enabled: asBoolean(s['enabled'], false),
      cron: asNullableString(s['cron']),
      timezone: asString(s['timezone'], 'UTC'),
      description: asString(s['description']),
      lastRunAt: asNullableString(s['lastRunAt']),
      nextRunAt: asNullableString(s['nextRunAt']),
      source: asString(s['source']),
    },
  };
}

export function parseUiBookBackendTrigger(raw: unknown): BookBackendTriggerResult {
  if (!isRecord(raw) || typeof raw['accepted'] !== 'boolean') {
    throw new Error('Malformed book backend trigger response.');
  }
  return {
    accepted: raw['accepted'],
    status: parseBuildStatus(raw['status']),
    runId: asNullableString(raw['runId']),
    runUrl: asNullableString(raw['runUrl']),
    message: asString(raw['message']),
    triggeredAt: asString(raw['triggeredAt']),
  };
}

export function parseUiBookBackendSync(raw: unknown): BookBackendSyncDeploymentResult {
  if (!isRecord(raw) || typeof raw['updated'] !== 'boolean') {
    throw new Error('Malformed book backend sync response.');
  }
  const changeUrl = asNullableString(raw['changeUrl']);
  return {
    updated: raw['updated'],
    targetVersion: asString(raw['targetVersion']),
    previousVersion: asNullableString(raw['previousVersion']),
    targetResource: asString(raw['targetResource']),
    summary: asString(raw['summary']),
    syncedAt: asString(raw['syncedAt']),
    ...(changeUrl ? { changeUrl } : {}),
  };
}

function parseChapterSummaries(raw: unknown): BookPublishedChapterOutlineEntry[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const parsed: BookPublishedChapterOutlineEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item['title'] !== 'string') {
      continue;
    }
    const title = item['title'].trim();
    if (!title) {
      continue;
    }
    const rawPage = item['startPage'];
    const startPage =
      typeof rawPage === 'number' && Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : undefined;
    parsed.push(startPage !== undefined ? { title, startPage } : { title });
  }
  return parsed.length > 0 ? parsed : undefined;
}

export function parseUiBookPrebuiltResponse(
  raw: unknown,
  resolveDownloadUrl: (artifactId: string) => string
): UiBookPrebuiltResponse {
  if (!isRecord(raw) || typeof raw['currentContentHash'] !== 'string') {
    throw new Error('Malformed prebuilt books response.');
  }
  const manifestRaw = isRecord(raw['manifest']) ? raw['manifest'] : null;
  let manifest: UiBookPrebuiltManifest | null = null;
  if (manifestRaw && Array.isArray(manifestRaw['artifacts'])) {
    const artifacts: UiBookPrebuiltArtifact[] = manifestRaw['artifacts']
      .filter((a): a is Record<string, unknown> => isRecord(a) && typeof a['artifactId'] === 'string')
      .map((a) => {
        const artifactId = asString(a['artifactId']);
        const formatRaw = a['format'];
        const format: UiBookPrebuiltArtifact['format'] =
          formatRaw === 'landscape-pdf' || formatRaw === 'epub' || formatRaw === 'epub-bundle'
            ? formatRaw
            : 'portrait-pdf';
        const kindRaw = a['kind'];
        const kind: UiBookPrebuiltArtifact['kind'] =
          kindRaw === 'cover' || kindRaw === 'epub' || kindRaw === 'epub-bundle' ? kindRaw : 'interior';
        const pageCount = typeof a['pageCount'] === 'number' ? a['pageCount'] : undefined;
        const epubVolumeCountRaw = a['epubVolumeCount'];
        const epubVolumeCount =
          typeof epubVolumeCountRaw === 'number' &&
          Number.isInteger(epubVolumeCountRaw) &&
          epubVolumeCountRaw >= 1
            ? epubVolumeCountRaw
            : undefined;
        const kindleCompatible =
          typeof a['kindleCompatible'] === 'boolean' ? a['kindleCompatible'] : undefined;
        const rawCoverPreviewUrl = asNullableString(a['coverPreviewUrl']);
        const coverPreviewUrl = isSafeSameOriginRelativePath(rawCoverPreviewUrl)
          ? rawCoverPreviewUrl
          : undefined;
        const chapterSummaries = parseChapterSummaries(a['chapterSummaries']);
        return {
          artifactId,
          format,
          kind,
          volumeNumber: asNumber(a['volumeNumber'], 1),
          totalVolumes: asNumber(a['totalVolumes'], 1),
          volumeTitle: asString(a['volumeTitle'], 'Volume I'),
          filename: asString(a['filename']),
          contentType: asString(a['contentType']),
          byteLength: asNumber(a['byteLength'], 0),
          ...(pageCount !== undefined ? { pageCount } : {}),
          ...(coverPreviewUrl !== undefined ? { coverPreviewUrl } : {}),
          ...(chapterSummaries !== undefined ? { chapterSummaries } : {}),
          ...(epubVolumeCount !== undefined ? { epubVolumeCount } : {}),
          ...(kindleCompatible !== undefined ? { kindleCompatible } : {}),
          sha256: asString(a['sha256']),
          r2Key: asString(a['r2Key']),
          downloadUrl: resolveDownloadUrl(artifactId),
        };
      });
    const editionRaw = manifestRaw['edition'];
    const edition: 'public' | 'private' | undefined =
      editionRaw === 'private' || editionRaw === 'public' ? editionRaw : undefined;
    const epubTotalVolumesRaw = manifestRaw['epubTotalVolumes'];
    const epubTotalVolumes =
      typeof epubTotalVolumesRaw === 'number' &&
      Number.isInteger(epubTotalVolumesRaw) &&
      epubTotalVolumesRaw >= 1
        ? epubTotalVolumesRaw
        : undefined;
    manifest = {
      contentHash: asString(manifestRaw['contentHash']),
      engineVersion: asString(manifestRaw['engineVersion']),
      irSchemaVersion: asString(manifestRaw['irSchemaVersion']),
      ...(edition !== undefined ? { edition } : {}),
      publishedAt: asString(manifestRaw['publishedAt']),
      publishedBy: asString(manifestRaw['publishedBy']),
      backendKind: parseBackendKind(manifestRaw['backendKind']),
      totalPeople: asNumber(manifestRaw['totalPeople'], 0),
      totalVolumes: asNumber(manifestRaw['totalVolumes'], 1),
      ...(epubTotalVolumes !== undefined ? { epubTotalVolumes } : {}),
      artifacts,
    };
  }
  return {
    currentContentHash: raw['currentContentHash'],
    publishedContentHash: asNullableString(raw['publishedContentHash']),
    isUpToDate: asBoolean(raw['isUpToDate'], false),
    lastBuildAt: asNullableString(raw['lastBuildAt']),
    lastBuildStatus: parseBuildStatus(raw['lastBuildStatus']),
    manifest,
  };
}

export function formatBackendKindLabel(kind: BookBackendKind): string {
  switch (kind) {
    case 'github-actions':
      return 'GitHub Actions';
    case 'cloudflare-container':
      return 'Cloudflare Container';
    case 'static':
      return 'Static Publish Pipeline';
  }
}

export function formatShortHash(hash: string | null | undefined): string {
  if (!hash) {
    return 'Never published';
  }
  return hash.replace(/^sha256:/, '').slice(0, 12);
}
