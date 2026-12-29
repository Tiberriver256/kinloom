import path from 'node:path';
import { CliValidationError } from '../../errors.js';
import {
  parseExpectedPluginsCsv,
  runSyntheticProbe,
  type SyntheticProbeBundleColdSnapshot,
  type SyntheticProbeClock,
  type SyntheticProbeReport,
} from '../../plugins/syntheticProbe.js';
import {
  checkFaviconLightAccentDrift,
  checkServiceWorkerAccentDrift,
  checkWebManifestDrift,
  type ExpectedBrandkitProfile,
  tryLoadExpectedBrandkitProfile,
} from './shared/brandkitDrift.js';
import {
  type EphemeralAuthCleanupSummary,
  type EphemeralSignalTarget,
  hasWranglerConfig,
  normalizeSiteUrl,
  redeemEphemeralInviteSession,
  withEphemeralD1Auth,
} from './shared/ephemeralAuth.js';
import type { WranglerExecutor } from './shared/wrangler.js';

export { VERIFY_LIVE_HELP } from './help.js';

const DEFAULT_VERIFY_LIVE_TIMEOUT_MS = 15_000;
const PWA_FETCH_CONCURRENCY = 6;
const YEAR_ONLY_RE = /^\d{4}$/;

async function runWithConcurrency<TItem, TOut>(
  items: readonly TItem[],
  limit: number,
  worker: (item: TItem, idx: number) => Promise<TOut>
): Promise<TOut[]> {
  if (items.length === 0) {
    return [];
  }
  const results: TOut[] = Array.from({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= items.length) {
          return;
        }
        const item = items[idx];
        if (item === undefined) {
          continue;
        }
        results[idx] = await worker(item, idx);
      }
    })
  );
  return results;
}

export type VerifyLiveAuthMode = 'ephemeral-d1' | 'bearer-token' | 'anonymous';

export interface AnonymousBundleGateResult {
  readonly status: 'pass' | 'fail';
  readonly url: string;
  readonly httpStatus: number | null;
  readonly detail: string;
  readonly violations: readonly string[];
}

export interface LiveBundlePrivacyCounts {
  readonly livingPeople: number;
  readonly livingPortraits: number;
  readonly livingExactBirthdates: number;
  readonly livingResidenceSpans: number;
  readonly livingMedia: number;
  readonly livingNarratives: number;
  readonly livingEventLeaks: number;
  readonly livingPrimaryPlaces: number;
}

export interface LiveBundlePrivacyResult {
  readonly status: 'pass' | 'fail';
  readonly url: string;
  readonly httpStatus: number | null;
  readonly buildMode: 'private' | 'public' | 'unknown';
  readonly counts: LiveBundlePrivacyCounts;
  readonly violations: readonly string[];
}

export interface VerifyLiveBrowserCookieSpec {
  readonly name: string;
  readonly value: string;
  readonly url: string;
}

export interface VerifyLiveBrowserPageHandle {
  goto(url: string, options?: { readonly waitUntil?: string; readonly timeout?: number }): Promise<unknown>;
  waitForSelector?(
    selector: string,
    options?: { readonly state?: 'attached' | 'visible'; readonly timeout?: number }
  ): Promise<unknown>;
  evaluate<T>(expr: string): Promise<T>;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  on(
    event: 'requestfailed',
    listener: (req: { url(): string; failure(): { errorText?: string } | null }) => void
  ): void;
  on(event: 'response', listener: (res: { url(): string; status(): number }) => void): void;
  close(): Promise<void>;
}

export interface VerifyLiveBrowserContextHandle {
  addCookies?(cookies: readonly VerifyLiveBrowserCookieSpec[]): Promise<void>;
  newPage(): Promise<VerifyLiveBrowserPageHandle>;
  close(): Promise<void>;
}

export interface VerifyLiveBrowserHandle {
  newContext(options?: {
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly extraHTTPHeaders?: Readonly<Record<string, string>>;
  }): Promise<VerifyLiveBrowserContextHandle>;
  close(): Promise<void>;
}

export type VerifyLiveBrowserFactory = () => Promise<VerifyLiveBrowserHandle>;

export interface VerifyLiveBrowserCheckResult {
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly url: string;
  readonly h1Visible: boolean;
  readonly h1Text: string;
  readonly pageErrors: readonly string[];
  readonly failedRequests: readonly string[];
  readonly failedResponses: readonly string[];
  readonly violations: readonly string[];
}

export interface VerifyLivePwaAssetStatus {
  readonly path: string;
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly detail: string;
}

export interface VerifyLivePwaCheckResult {
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly assets: readonly VerifyLivePwaAssetStatus[];
  readonly violations: readonly string[];
}

export interface VerifyLiveCommandOptions {
  readonly repoDir?: string | undefined;
  readonly url?: string | undefined;
  readonly token?: string | undefined;
  readonly withTempAuth?: boolean | undefined;
  readonly expectPlugins?: readonly string[] | undefined;
  readonly browser?: boolean | undefined;
  readonly checkPwa?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly json?: boolean | undefined;
  readonly backupTokenLabel?: string | undefined;
  readonly wranglerBin?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly execWrangler?: WranglerExecutor | undefined;
  readonly browserFactory?: VerifyLiveBrowserFactory | undefined;
  readonly clock?: SyntheticProbeClock | undefined;
  readonly signalTarget?: EphemeralSignalTarget | undefined;
  readonly onSignalAfterCleanup?: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
}

export interface LiveBookManifestPrivacyResult {
  readonly status: 'pass' | 'fail' | 'skipped';
  readonly url: string;
  readonly httpStatus: number | null;
  readonly siteEdition: 'private' | 'public' | 'unknown';
  readonly manifestEdition: 'private' | 'public' | 'none' | 'unknown';
  readonly violations: readonly string[];
}

export interface VerifyLiveCommandResult {
  readonly ok: boolean;
  readonly targetUrl: string;
  readonly authMode: VerifyLiveAuthMode;
  readonly anonymousGate: AnonymousBundleGateResult;
  readonly probe: SyntheticProbeReport;
  readonly privacy: LiveBundlePrivacyResult;
  readonly bookManifest?: LiveBookManifestPrivacyResult | undefined;
  readonly browser: VerifyLiveBrowserCheckResult;
  readonly pwa: VerifyLivePwaCheckResult;
  readonly cleanup: EphemeralAuthCleanupSummary | null;
  readonly violations: readonly string[];
  readonly rendered: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTrimmedString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  return typeof value === 'string' ? value.trim() : '';
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] {
  const value = obj[key];
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

function emptyPrivacyCounts(): LiveBundlePrivacyCounts {
  return {
    livingPeople: 0,
    livingPortraits: 0,
    livingExactBirthdates: 0,
    livingResidenceSpans: 0,
    livingMedia: 0,
    livingNarratives: 0,
    livingEventLeaks: 0,
    livingPrimaryPlaces: 0,
  };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function evaluateLiveBundlePrivacy(
  payload: unknown,
  url: string,
  httpStatus: number
): LiveBundlePrivacyResult {
  if (!isRecord(payload) || !Array.isArray(payload['people'])) {
    return {
      status: 'fail',
      url,
      httpStatus,
      buildMode: 'unknown',
      counts: emptyPrivacyCounts(),
      violations: ['Live /api/bundle returned invalid bundle JSON (missing people array).'],
    };
  }

  const meta = isRecord(payload['meta']) ? payload['meta'] : null;
  const rawMode = meta ? readTrimmedString(meta, 'build_mode') : '';
  const buildMode: 'private' | 'public' | 'unknown' =
    rawMode === 'private' || rawMode === 'public' ? rawMode : 'unknown';

  const livingPeople: Record<string, unknown>[] = [];
  const livingIds = new Set<string>();
  for (const rawPerson of payload['people']) {
    if (!isRecord(rawPerson)) {
      continue;
    }
    const id = readTrimmedString(rawPerson, 'id');
    const fullName = readTrimmedString(rawPerson, 'full_name');
    if (rawPerson['is_living'] === true || fullName.toLowerCase() === 'living') {
      livingPeople.push(rawPerson);
      if (id) {
        livingIds.add(id);
      }
    }
  }

  let livingPortraits = 0;
  let livingExactBirthdates = 0;
  let livingResidenceSpans = 0;
  let livingMedia = 0;
  let livingNarratives = 0;
  let livingEventLeaks = 0;
  let livingPrimaryPlaces = 0;
  const violations: string[] = [];

  for (const person of livingPeople) {
    const id = readTrimmedString(person, 'id') || 'unknown';
    const fullName = readTrimmedString(person, 'full_name');
    const birthEdtf = readTrimmedString(person, 'birth_edtf');
    const altNames = readStringArray(person, 'alt_names');
    const primaryPlaceId = readTrimmedString(person, 'primary_place_id');
    const portraitUrl = readTrimmedString(person, 'portrait_url');
    const thumbUrl = readTrimmedString(person, 'thumb_url');
    const mediaCount = typeof person['media_count'] === 'number' ? person['media_count'] : 0;

    if (buildMode === 'public') {
      if (fullName !== 'Living') {
        violations.push(`Living privacy leak: public person '${id}' exposed non-redacted full_name.`);
      }
      if (birthEdtf.length > 0) {
        livingExactBirthdates += 1;
        violations.push(`Living privacy leak: public person '${id}' exposed birth_edtf '${birthEdtf}'.`);
      }
      if (altNames.length > 0) {
        violations.push(`Living privacy leak: public person '${id}' exposed alt_names.`);
      }
    } else if (birthEdtf.length > 0 && !YEAR_ONLY_RE.test(birthEdtf)) {
      livingExactBirthdates += 1;
      violations.push(
        `Living privacy leak: person '${id}' exposed non-year birth_edtf '${birthEdtf}' (must be year-only or omitted).`
      );
    }

    if (portraitUrl || thumbUrl) {
      livingPortraits += 1;
      violations.push(`Living privacy leak: person '${id}' exposed portrait_url/thumb_url.`);
    }
    if (primaryPlaceId) {
      livingPrimaryPlaces += 1;
      violations.push(`Living privacy leak: person '${id}' exposed primary_place_id.`);
    }
    if (mediaCount > 0) {
      livingMedia += 1;
      violations.push(`Living privacy leak: person '${id}' reported media_count=${mediaCount}.`);
    }
  }

  const livingEventIds = new Set<string>();
  const events = Array.isArray(payload['events']) ? payload['events'] : [];
  for (const rawEvent of events) {
    if (!isRecord(rawEvent)) {
      continue;
    }
    const participants = Array.isArray(rawEvent['participants']) ? rawEvent['participants'] : [];
    const hasLiving = participants.some(
      (part) => isRecord(part) && livingIds.has(readTrimmedString(part, 'person_id'))
    );
    if (!hasLiving) {
      continue;
    }
    const eventId = readTrimmedString(rawEvent, 'id') || 'unknown';
    livingEventIds.add(eventId);
    const edtfDate = readTrimmedString(rawEvent, 'edtf_date');
    if (edtfDate.length > 0 && !YEAR_ONLY_RE.test(edtfDate)) {
      livingEventLeaks += 1;
      violations.push(`Living privacy leak: event '${eventId}' exposed exact edtf_date '${edtfDate}'.`);
    }
    if (readTrimmedString(rawEvent, 'place_id')) {
      livingEventLeaks += 1;
      violations.push(`Living privacy leak: event '${eventId}' exposed place_id.`);
    }
    if (readTrimmedString(rawEvent, 'photo_url')) {
      livingEventLeaks += 1;
      violations.push(`Living privacy leak: event '${eventId}' exposed photo_url.`);
    }
  }

  const residenceSpans = Array.isArray(payload['residence_spans']) ? payload['residence_spans'] : [];
  for (const rawSpan of residenceSpans) {
    if (!isRecord(rawSpan)) {
      continue;
    }
    if (livingIds.has(readTrimmedString(rawSpan, 'person_id'))) {
      livingResidenceSpans += 1;
      const spanId = readTrimmedString(rawSpan, 'id') || 'unknown';
      violations.push(`Living privacy leak: residence_span '${spanId}' linked to living person.`);
    }
  }

  const mediaItems = Array.isArray(payload['media']) ? payload['media'] : [];
  for (const rawMedia of mediaItems) {
    if (!isRecord(rawMedia)) {
      continue;
    }
    const linked =
      livingIds.has(readTrimmedString(rawMedia, 'person_id')) ||
      livingEventIds.has(readTrimmedString(rawMedia, 'event_id')) ||
      readStringArray(rawMedia, 'person_ids').some((pid) => livingIds.has(pid));
    if (linked) {
      livingMedia += 1;
      const mediaId = readTrimmedString(rawMedia, 'id') || 'unknown';
      violations.push(`Living privacy leak: media '${mediaId}' linked to living person or event.`);
    }
  }

  const narratives = Array.isArray(payload['narratives']) ? payload['narratives'] : [];
  for (const rawNarrative of narratives) {
    if (!isRecord(rawNarrative)) {
      continue;
    }
    const linked =
      livingIds.has(readTrimmedString(rawNarrative, 'subject_person_id')) ||
      livingIds.has(readTrimmedString(rawNarrative, 'person_id')) ||
      readStringArray(rawNarrative, 'person_ids').some((pid) => livingIds.has(pid)) ||
      readStringArray(rawNarrative, 'subject_person_ids').some((pid) => livingIds.has(pid));
    if (linked) {
      livingNarratives += 1;
      const narrativeId = readTrimmedString(rawNarrative, 'id') || 'unknown';
      violations.push(`Living privacy leak: narrative '${narrativeId}' linked to living person.`);
    }
  }

  return {
    status: violations.length === 0 ? 'pass' : 'fail',
    url,
    httpStatus,
    buildMode,
    counts: {
      livingPeople: livingPeople.length,
      livingPortraits,
      livingExactBirthdates,
      livingResidenceSpans,
      livingMedia,
      livingNarratives,
      livingEventLeaks,
      livingPrimaryPlaces,
    },
    violations,
  };
}

export function evaluateLiveBookManifestPrivacy(
  payload: unknown,
  bundleBuildMode: 'private' | 'public' | 'unknown',
  url: string,
  httpStatus: number
): LiveBookManifestPrivacyResult {
  if (!isRecord(payload)) {
    return {
      status: 'fail',
      url,
      httpStatus,
      siteEdition: 'unknown',
      manifestEdition: 'unknown',
      violations: ['Live /api/plugins/book-publishing/prebuilt returned non-object JSON payload.'],
    };
  }

  const rawSiteEdition = readTrimmedString(payload, 'edition');
  const siteEdition: 'private' | 'public' | 'unknown' =
    rawSiteEdition === 'private' || rawSiteEdition === 'public' ? rawSiteEdition : 'unknown';

  const manifest = isRecord(payload['manifest']) ? payload['manifest'] : null;
  const rawManifestEdition = manifest ? readTrimmedString(manifest, 'edition') : '';
  const manifestEdition: 'private' | 'public' | 'none' | 'unknown' = !manifest
    ? 'none'
    : rawManifestEdition === 'private' || rawManifestEdition === 'public'
      ? rawManifestEdition
      : rawManifestEdition.length === 0
        ? 'none'
        : 'unknown';

  const violations: string[] = [];
  if (bundleBuildMode === 'public') {
    if (siteEdition === 'private') {
      violations.push(
        'Book manifest privacy leak: public site reported edition="private" on /api/plugins/book-publishing/prebuilt.'
      );
    }
    if (manifestEdition === 'private') {
      violations.push('Book manifest privacy leak: public site published a private-edition book manifest.');
    }
  }
  if (manifest && rawManifestEdition.length > 0 && manifestEdition === 'unknown') {
    violations.push(`Book manifest edition invalid: unexpected manifest.edition='${rawManifestEdition}'.`);
  }

  const totalPeople = manifest && typeof manifest['totalPeople'] === 'number' ? manifest['totalPeople'] : 0;
  const rawArtifacts = manifest && Array.isArray(manifest['artifacts']) ? manifest['artifacts'] : [];
  if (totalPeople > 0) {
    for (const item of rawArtifacts) {
      if (!isRecord(item)) continue;
      if (item['kind'] === 'interior' && item['contentType'] === 'application/pdf') {
        const byteLength = typeof item['byteLength'] === 'number' ? item['byteLength'] : 0;
        const artifactId = readTrimmedString(item, 'artifactId') || 'unknown';
        if (!Number.isFinite(byteLength) || byteLength < 1024) {
          violations.push(
            `Book manifest interior PDF '${artifactId}' has suspiciously small byteLength (${byteLength} bytes for ${totalPeople} people).`
          );
        }
      }
    }
  }

  return {
    status: violations.length === 0 ? 'pass' : 'fail',
    url,
    httpStatus,
    siteEdition,
    manifestEdition,
    violations,
  };
}

function findFirstInteriorPdfArtifactId(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const manifest = isRecord(payload['manifest']) ? payload['manifest'] : null;
  if (!manifest) return null;
  const totalPeople = typeof manifest['totalPeople'] === 'number' ? manifest['totalPeople'] : 0;
  if (totalPeople <= 0) return null;
  const rawArtifacts = Array.isArray(manifest['artifacts']) ? manifest['artifacts'] : [];
  for (const item of rawArtifacts) {
    if (!isRecord(item)) continue;
    if (item['kind'] === 'interior' && item['contentType'] === 'application/pdf') {
      const artifactId = readTrimmedString(item, 'artifactId');
      if (artifactId) return artifactId;
    }
  }
  return null;
}

async function readLeadingResponseBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const needed = Math.min(value.byteLength, maxBytes - total);
      chunks.push(value.subarray(0, needed));
      total += needed;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

type RawBookManifestFetchResult =
  | { readonly settled: true; readonly result: LiveBookManifestPrivacyResult }
  | {
      readonly settled: false;
      readonly url: string;
      readonly httpStatus: number;
      readonly parsed: unknown;
    };

async function fetchLiveBookManifestRaw(input: {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly sessionCookie?: string | undefined;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
}): Promise<RawBookManifestFetchResult> {
  const url = `${input.baseUrl}/api/plugins/book-publishing/prebuilt`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (input.bearerToken) {
    headers['Authorization'] = `Bearer ${input.bearerToken}`;
  } else if (input.sessionCookie) {
    headers['Cookie'] = input.sessionCookie;
  }

  try {
    const response = await fetchWithTimeout(
      input.fetchImpl,
      url,
      { method: 'GET', headers },
      input.timeoutMs
    );
    if (response.status === 404 || response.status === 405 || response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      return {
        settled: true,
        result: {
          status: 'skipped',
          url,
          httpStatus: response.status,
          siteEdition: 'unknown',
          manifestEdition: 'none',
          violations: [],
        },
      };
    }
    const bodyText = await response.text();
    if (response.status !== 200) {
      return {
        settled: true,
        result: {
          status: 'fail',
          url,
          httpStatus: response.status,
          siteEdition: 'unknown',
          manifestEdition: 'unknown',
          violations: [
            `GET /api/plugins/book-publishing/prebuilt returned HTTP ${response.status} (expected 200 or 404).`,
          ],
        },
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return {
        settled: true,
        result: {
          status: 'fail',
          url,
          httpStatus: response.status,
          siteEdition: 'unknown',
          manifestEdition: 'unknown',
          violations: ['GET /api/plugins/book-publishing/prebuilt returned non-JSON response body.'],
        },
      };
    }
    return {
      settled: false,
      url,
      httpStatus: response.status,
      parsed,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      settled: true,
      result: {
        status: 'fail',
        url,
        httpStatus: null,
        siteEdition: 'unknown',
        manifestEdition: 'unknown',
        violations: [`GET /api/plugins/book-publishing/prebuilt request failed: ${message}`],
      },
    };
  }
}

async function finishLiveBookManifestPrivacy(
  raw: RawBookManifestFetchResult,
  input: {
    readonly baseUrl: string;
    readonly bundleBuildMode: 'private' | 'public' | 'unknown';
    readonly bearerToken?: string | undefined;
    readonly sessionCookie?: string | undefined;
    readonly fetchImpl: typeof fetch;
    readonly timeoutMs: number;
  }
): Promise<LiveBookManifestPrivacyResult> {
  if (raw.settled) {
    return raw.result;
  }

  const evaluated = evaluateLiveBookManifestPrivacy(
    raw.parsed,
    input.bundleBuildMode,
    raw.url,
    raw.httpStatus
  );
  if (evaluated.status !== 'pass') {
    return evaluated;
  }

  const firstInteriorId = findFirstInteriorPdfArtifactId(raw.parsed);
  if (!firstInteriorId) {
    return evaluated;
  }

  try {
    const downloadUrl = `${input.baseUrl}/api/plugins/book-publishing/prebuilt/download/${encodeURIComponent(firstInteriorId)}`;
    const probeHeaders: Record<string, string> = {
      Accept: 'application/pdf',
      Range: 'bytes=0-1023',
    };
    if (input.bearerToken) {
      probeHeaders['Authorization'] = `Bearer ${input.bearerToken}`;
    } else if (input.sessionCookie) {
      probeHeaders['Cookie'] = input.sessionCookie;
    }
    const pdfRes = await fetchWithTimeout(
      input.fetchImpl,
      downloadUrl,
      { method: 'GET', headers: probeHeaders },
      input.timeoutMs
    );
    const pdfViolations: string[] = [];
    if (pdfRes.status !== 200 && pdfRes.status !== 206) {
      await pdfRes.body?.cancel().catch(() => undefined);
      pdfViolations.push(
        `Prebuilt interior PDF '${firstInteriorId}' download returned HTTP ${pdfRes.status} (expected 200 or 206).`
      );
    } else {
      const contentType = (pdfRes.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('application/pdf')) {
        pdfViolations.push(
          `Prebuilt interior PDF '${firstInteriorId}' returned unexpected Content-Type '${contentType || 'missing'}' (expected application/pdf).`
        );
      }
      const leading = await readLeadingResponseBytes(pdfRes, 16);
      const headerStr = new TextDecoder().decode(leading);
      if (!headerStr.startsWith('%PDF-')) {
        pdfViolations.push(
          `Prebuilt interior PDF '${firstInteriorId}' response did not begin with a valid %PDF- header.`
        );
      }
    }

    if (pdfViolations.length > 0) {
      return {
        ...evaluated,
        status: 'fail',
        violations: [...evaluated.violations, ...pdfViolations],
      };
    }
    return evaluated;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'fail',
      url: raw.url,
      httpStatus: null,
      siteEdition: 'unknown',
      manifestEdition: 'unknown',
      violations: [`GET /api/plugins/book-publishing/prebuilt request failed: ${message}`],
    };
  }
}

async function checkAnonymousBundleGate(
  baseUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<AnonymousBundleGateResult> {
  const url = `${baseUrl}/api/bundle`;
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      url,
      { method: 'GET', headers: { Accept: 'application/json' } },
      timeoutMs
    );
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) {
      return {
        status: 'pass',
        url,
        httpStatus: 401,
        detail: 'Anonymous /api/bundle returned HTTP 401 (privacy gate active).',
        violations: [],
      };
    }
    const detail = `Anonymous GET /api/bundle returned HTTP ${response.status} (expected HTTP 401 privacy gate).`;
    return {
      status: 'fail',
      url,
      httpStatus: response.status,
      detail,
      violations: [detail],
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const detail = `Anonymous GET /api/bundle request failed: ${message}`;
    return {
      status: 'fail',
      url,
      httpStatus: null,
      detail,
      violations: [detail],
    };
  }
}

function evaluateCapturedBundlePrivacy(snapshot: SyntheticProbeBundleColdSnapshot): LiveBundlePrivacyResult {
  if (snapshot.httpStatus === null) {
    return {
      status: 'fail',
      url: snapshot.url,
      httpStatus: null,
      buildMode: 'unknown',
      counts: emptyPrivacyCounts(),
      violations: [`Authenticated GET /api/bundle request failed: ${snapshot.error ?? 'Unknown error'}`],
    };
  }
  if (snapshot.httpStatus !== 200) {
    return {
      status: 'fail',
      url: snapshot.url,
      httpStatus: snapshot.httpStatus,
      buildMode: 'unknown',
      counts: emptyPrivacyCounts(),
      violations: [`Authenticated GET /api/bundle returned HTTP ${snapshot.httpStatus} (expected 200).`],
    };
  }
  if (!snapshot.parseOk) {
    return {
      status: 'fail',
      url: snapshot.url,
      httpStatus: snapshot.httpStatus,
      buildMode: 'unknown',
      counts: emptyPrivacyCounts(),
      violations: ['Authenticated GET /api/bundle returned non-JSON response body.'],
    };
  }
  return evaluateLiveBundlePrivacy(snapshot.parsed, snapshot.url, snapshot.httpStatus);
}

async function checkAuthenticatedBundlePrivacy(input: {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly sessionCookie?: string | undefined;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
}): Promise<LiveBundlePrivacyResult> {
  const url = `${input.baseUrl}/api/bundle`;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (input.bearerToken) {
    headers['Authorization'] = `Bearer ${input.bearerToken}`;
  } else if (input.sessionCookie) {
    headers['Cookie'] = input.sessionCookie;
  }

  try {
    const response = await fetchWithTimeout(
      input.fetchImpl,
      url,
      { method: 'GET', headers },
      input.timeoutMs
    );
    const bodyText = await response.text();
    if (response.status !== 200) {
      return {
        status: 'fail',
        url,
        httpStatus: response.status,
        buildMode: 'unknown',
        counts: emptyPrivacyCounts(),
        violations: [`Authenticated GET /api/bundle returned HTTP ${response.status} (expected 200).`],
      };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return {
        status: 'fail',
        url,
        httpStatus: response.status,
        buildMode: 'unknown',
        counts: emptyPrivacyCounts(),
        violations: ['Authenticated GET /api/bundle returned non-JSON response body.'],
      };
    }
    return evaluateLiveBundlePrivacy(parsed, url, response.status);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'fail',
      url,
      httpStatus: null,
      buildMode: 'unknown',
      counts: emptyPrivacyCounts(),
      violations: [`Authenticated GET /api/bundle request failed: ${message}`],
    };
  }
}

function isTrackedSmokePath(requestUrl: string, targetOrigin: string): boolean {
  try {
    const parsed = new URL(requestUrl);
    if (parsed.origin !== targetOrigin) {
      return false;
    }
    return parsed.pathname.startsWith('/assets/') || parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}

function parseSessionCookieSpec(cookiePair: string, baseUrl: string): VerifyLiveBrowserCookieSpec | null {
  const eqIdx = cookiePair.indexOf('=');
  if (eqIdx <= 0) {
    return null;
  }
  const name = cookiePair.slice(0, eqIdx).trim();
  const value = cookiePair.slice(eqIdx + 1).trim();
  if (!name || !value) {
    return null;
  }
  return { name, value, url: new URL(baseUrl).origin };
}

interface PlaywrightChromiumLauncher {
  readonly chromium: {
    launch(options?: { readonly headless?: boolean }): Promise<VerifyLiveBrowserHandle>;
  };
}

function isPlaywrightChromiumLauncher(value: unknown): value is PlaywrightChromiumLauncher {
  if (!isRecord(value) || !isRecord(value['chromium'])) {
    return false;
  }
  return typeof value['chromium']['launch'] === 'function';
}

async function defaultVerifyLiveBrowserFactory(): Promise<VerifyLiveBrowserHandle> {
  for (const modName of ['playwright-core', 'playwright'] as const) {
    try {
      const loaded: unknown = await import(modName);
      if (isPlaywrightChromiumLauncher(loaded)) {
        return await loaded.chromium.launch({ headless: true });
      }
    } catch {
      // Try next Playwright module candidate
    }
  }
  throw new Error(
    'Playwright is not installed (install playwright-core or playwright for `kinloom verify-live --browser`).'
  );
}

const INSPECT_H1_EXPR = `(() => {
  const h1 = document.querySelector('h1');
  if (!h1) return { visible: false, text: '' };
  const rect = h1.getBoundingClientRect();
  const cs = getComputedStyle(h1);
  const text = (h1.textContent || '').trim();
  const visible = rect.width > 0 && rect.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && text.length > 0;
  return { visible, text };
})()`;

async function runBrowserSmokeCheck(input: {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly sessionCookie?: string | undefined;
  readonly timeoutMs: number;
  readonly browserFactory?: VerifyLiveBrowserFactory | undefined;
}): Promise<VerifyLiveBrowserCheckResult> {
  const targetUrl = `${input.baseUrl}/`;
  const targetOrigin = new URL(input.baseUrl).origin;
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const failedResponses: string[] = [];
  const violations: string[] = [];

  let browser: VerifyLiveBrowserHandle | null = null;
  let context: VerifyLiveBrowserContextHandle | null = null;
  let page: VerifyLiveBrowserPageHandle | null = null;
  let h1Visible = false;
  let h1Text = '';

  try {
    browser = await (input.browserFactory ?? defaultVerifyLiveBrowserFactory)();
    const extraHTTPHeaders: Record<string, string> = {};
    if (input.sessionCookie) {
      extraHTTPHeaders['Cookie'] = input.sessionCookie;
    } else if (input.bearerToken) {
      extraHTTPHeaders['Authorization'] = `Bearer ${input.bearerToken}`;
    }

    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ...(Object.keys(extraHTTPHeaders).length > 0 ? { extraHTTPHeaders } : {}),
    });

    if (input.sessionCookie && context.addCookies) {
      const spec = parseSessionCookieSpec(input.sessionCookie, input.baseUrl);
      if (spec) {
        await context.addCookies([spec]);
      }
    }

    page = await context.newPage();
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('requestfailed', (req) => {
      const reqUrl = req.url();
      if (isTrackedSmokePath(reqUrl, targetOrigin)) {
        const reason = req.failure()?.errorText;
        failedRequests.push(reason ? `${reqUrl} (${reason})` : reqUrl);
      }
    });
    page.on('response', (res) => {
      const resUrl = res.url();
      if (res.status() >= 400 && isTrackedSmokePath(resUrl, targetOrigin)) {
        failedResponses.push(`${res.status()} ${resUrl}`);
      }
    });

    await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: input.timeoutMs });
    if (page.waitForSelector) {
      await page
        .waitForSelector('h1', { state: 'visible', timeout: Math.min(5_000, input.timeoutMs) })
        .catch(() => undefined);
    }

    const h1State = await page.evaluate<{ readonly visible: boolean; readonly text: string }>(
      INSPECT_H1_EXPR
    );
    h1Visible = Boolean(h1State?.visible);
    h1Text = typeof h1State?.text === 'string' ? h1State.text : '';

    if (!h1Visible) {
      violations.push('Browser smoke check failed: visible non-empty <h1> was not rendered on /.');
    }
    if (pageErrors.length > 0) {
      violations.push(`Browser smoke check captured ${pageErrors.length} pageerror(s): ${pageErrors[0]}`);
    }
    if (failedRequests.length > 0) {
      violations.push(
        `Browser smoke check observed ${failedRequests.length} failed /assets/* or /api/* request(s): ${failedRequests[0]}`
      );
    }
    if (failedResponses.length > 0) {
      violations.push(
        `Browser smoke check observed ${failedResponses.length} HTTP >=400 /assets/* or /api/* response(s): ${failedResponses[0]}`
      );
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    violations.push(`Browser smoke check failed: ${message}`);
  } finally {
    await page?.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
  }

  return {
    status: violations.length === 0 ? 'pass' : 'fail',
    url: targetUrl,
    h1Visible,
    h1Text,
    pageErrors,
    failedRequests,
    failedResponses,
    violations,
  };
}

async function runPwaChecks(input: {
  readonly baseUrl: string;
  readonly bearerToken?: string | undefined;
  readonly sessionCookie?: string | undefined;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
  readonly expectedBrandkit?: ExpectedBrandkitProfile | null | undefined;
}): Promise<VerifyLivePwaCheckResult> {
  const headers: Record<string, string> = {};
  if (input.bearerToken) {
    headers['Authorization'] = `Bearer ${input.bearerToken}`;
  } else if (input.sessionCookie) {
    headers['Cookie'] = input.sessionCookie;
  }

  interface PwaAssetOutcome {
    readonly asset: VerifyLivePwaAssetStatus;
    readonly violation: string | null;
  }

  const manifestIconSources: Array<{ readonly src: string; readonly declaredType?: string | undefined }> = [];

  const fetchAsset = async (
    assetPath: string,
    validate: (body: string, contentType: string) => string | null
  ): Promise<PwaAssetOutcome> => {
    const url = `${input.baseUrl}${assetPath}`;
    try {
      const response = await fetchWithTimeout(
        input.fetchImpl,
        url,
        { method: 'GET', headers },
        input.timeoutMs
      );
      const body = await response.text();
      if (response.status !== 200) {
        const detail = `HTTP ${response.status} (expected 200)`;
        return {
          asset: { path: assetPath, ok: false, httpStatus: response.status, detail },
          violation: `PWA check failed for ${assetPath}: ${detail}.`,
        };
      }
      const contentType = response.headers.get('content-type') ?? '';
      const validationError = validate(body, contentType);
      if (validationError) {
        return {
          asset: { path: assetPath, ok: false, httpStatus: response.status, detail: validationError },
          violation: `PWA check failed for ${assetPath}: ${validationError}.`,
        };
      }
      return {
        asset: { path: assetPath, ok: true, httpStatus: 200, detail: 'ok' },
        violation: null,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        asset: { path: assetPath, ok: false, httpStatus: null, detail: message },
        violation: `PWA check failed for ${assetPath}: ${message}`,
      };
    }
  };

  const fetchBinaryIconAsset = async (iconEntry: {
    readonly src: string;
    readonly declaredType?: string | undefined;
  }): Promise<PwaAssetOutcome> => {
    const { src: rawIconSrc, declaredType } = iconEntry;
    const baseOrigin = new URL(input.baseUrl).origin;
    let resolvedUrl: URL;
    try {
      resolvedUrl = new URL(rawIconSrc, `${input.baseUrl}/`);
    } catch {
      const detail = `invalid icon URL "${rawIconSrc}"`;
      return {
        asset: { path: rawIconSrc, ok: false, httpStatus: null, detail },
        violation: `PWA check failed for ${rawIconSrc}: ${detail}.`,
      };
    }

    const assetPath = resolvedUrl.pathname;
    if (resolvedUrl.origin !== baseOrigin) {
      const detail = `icon URL points outside target origin (${resolvedUrl.origin})`;
      return {
        asset: { path: assetPath, ok: false, httpStatus: null, detail },
        violation: `PWA check failed for ${assetPath}: ${detail}.`,
      };
    }

    try {
      const response = await fetchWithTimeout(
        input.fetchImpl,
        resolvedUrl.toString(),
        { method: 'GET', headers },
        input.timeoutMs
      );
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        const detail = `HTTP ${response.status} (expected 200)`;
        return {
          asset: { path: assetPath, ok: false, httpStatus: response.status, detail },
          violation: `PWA check failed for ${assetPath}: ${detail}.`,
        };
      }

      const contentType = response.headers.get('content-type') ?? '';
      const normalizedMime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      const declaredMime = declaredType?.split(';')[0]?.trim().toLowerCase() ?? '';
      const bytes = new Uint8Array(await response.arrayBuffer());

      if (normalizedMime.includes('text/html')) {
        const detail = `received HTML fallback (${normalizedMime}) instead of binary icon`;
        return {
          asset: { path: assetPath, ok: false, httpStatus: 200, detail },
          violation: `PWA check failed for ${assetPath}: ${detail}.`,
        };
      }

      const lowerPath = assetPath.toLowerCase();
      const isIcoPath =
        lowerPath.endsWith('.ico') ||
        declaredMime === 'image/x-icon' ||
        declaredMime === 'image/vnd.microsoft.icon' ||
        declaredMime === 'image/ico';
      const isSvgIcon = lowerPath.endsWith('.svg') || declaredMime === 'image/svg+xml';

      if (isSvgIcon) {
        if (normalizedMime !== 'image/svg+xml') {
          const detail = `unexpected Content-Type "${contentType || '(missing)'}" (expected image/svg+xml)`;
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
        const svgText = new TextDecoder().decode(bytes);
        if (!svgText.toLowerCase().includes('<svg')) {
          const detail = 'response body does not contain an SVG document';
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
      } else if (isIcoPath) {
        const validIcoMime =
          normalizedMime === 'image/x-icon' ||
          normalizedMime === 'image/vnd.microsoft.icon' ||
          normalizedMime === 'image/ico';
        if (!validIcoMime) {
          const detail = `unexpected Content-Type "${contentType || '(missing)'}" (expected image/x-icon)`;
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
        const frameCount = bytes.byteLength >= 6 ? (bytes[4] ?? 0) | ((bytes[5] ?? 0) << 8) : 0;
        const validIcoMagic =
          bytes.byteLength >= 6 &&
          bytes[0] === 0x00 &&
          bytes[1] === 0x00 &&
          bytes[2] === 0x01 &&
          bytes[3] === 0x00 &&
          frameCount >= 1;
        if (!validIcoMagic) {
          const detail = 'response body does not have a valid ICO signature';
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
      } else {
        if (normalizedMime !== 'image/png') {
          const detail = `unexpected Content-Type "${contentType || '(missing)'}" (expected image/png)`;
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
        const validPngMagic =
          bytes.byteLength >= 8 &&
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47 &&
          bytes[4] === 0x0d &&
          bytes[5] === 0x0a &&
          bytes[6] === 0x1a &&
          bytes[7] === 0x0a;
        if (!validPngMagic) {
          const detail = 'response body does not have a valid PNG signature';
          return {
            asset: { path: assetPath, ok: false, httpStatus: 200, detail },
            violation: `PWA check failed for ${assetPath}: ${detail}.`,
          };
        }
      }

      return {
        asset: { path: assetPath, ok: true, httpStatus: 200, detail: 'ok' },
        violation: null,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        asset: { path: assetPath, ok: false, httpStatus: null, detail: message },
        violation: `PWA check failed for ${assetPath}: ${message}`,
      };
    }
  };

  const [manifestOutcome, swOutcome, faviconLightOutcome, faviconDarkOutcome] = await Promise.all([
    fetchAsset('/site.webmanifest', (body) => {
      const manifestCheck = checkWebManifestDrift(body, input.expectedBrandkit);
      if (manifestCheck.parseError) {
        return manifestCheck.parseError;
      }
      try {
        const parsed = JSON.parse(body) as { icons?: unknown };
        if (Array.isArray(parsed.icons)) {
          for (const entry of parsed.icons) {
            if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
              const rawSrc = (entry as { src?: unknown }).src;
              const rawType = (entry as { type?: unknown }).type;
              if (typeof rawSrc === 'string' && rawSrc.trim().length > 0) {
                manifestIconSources.push({
                  src: rawSrc.trim(),
                  ...(typeof rawType === 'string' && rawType.trim().length > 0
                    ? { declaredType: rawType.trim() }
                    : {}),
                });
              }
            }
          }
        }
      } catch {
        // Handled by manifestCheck.parseError above.
      }
      const hasName = manifestCheck.manifestName !== null || manifestCheck.manifestShortName !== null;
      if (!hasName || !manifestCheck.hasIcons) {
        return 'manifest missing required name or non-empty icons array';
      }
      if (manifestCheck.driftMessage) {
        return manifestCheck.driftMessage;
      }
      return null;
    }),
    fetchAsset('/sw.js', (body) => {
      const trimmed = body.trim();
      if (!trimmed) {
        return 'empty service worker script';
      }
      if (/^<!doctype\s+html|^<html\b/i.test(trimmed)) {
        return 'received HTML fallback instead of JavaScript service worker';
      }
      if (input.expectedBrandkit) {
        const swDrift = checkServiceWorkerAccentDrift(body, input.expectedBrandkit);
        if (swDrift.driftMessage) {
          return swDrift.driftMessage;
        }
      }
      return null;
    }),
    fetchAsset('/favicon-light.svg', (body) => {
      if (!body.toLowerCase().includes('<svg')) {
        return 'response body does not contain an SVG document';
      }
      if (input.expectedBrandkit) {
        const faviconDrift = checkFaviconLightAccentDrift(body, input.expectedBrandkit);
        if (faviconDrift.driftMessage) {
          return faviconDrift.driftMessage;
        }
      }
      return null;
    }),
    fetchAsset('/favicon-dark.svg', (body) => {
      if (!body.toLowerCase().includes('<svg')) {
        return 'response body does not contain an SVG document';
      }
      return null;
    }),
  ]);

  const seenIconTargets = new Set<string>();
  const rasterIconTargets: Array<{ readonly src: string; readonly declaredType?: string | undefined }> = [];
  for (const candidate of [...manifestIconSources, { src: 'apple-touch-icon.png' }, { src: 'favicon.ico' }]) {
    let dedupeKey = candidate.src;
    try {
      dedupeKey = new URL(candidate.src, `${input.baseUrl}/`).href;
    } catch {
      // Keep raw string so fetchBinaryIconAsset reports the invalid URL.
    }
    if (!seenIconTargets.has(dedupeKey)) {
      seenIconTargets.add(dedupeKey);
      rasterIconTargets.push(candidate);
    }
  }

  const iconOutcomes = await runWithConcurrency(
    rasterIconTargets,
    PWA_FETCH_CONCURRENCY,
    fetchBinaryIconAsset
  );

  const orderedOutcomes: readonly PwaAssetOutcome[] = [
    manifestOutcome,
    swOutcome,
    faviconLightOutcome,
    faviconDarkOutcome,
    ...iconOutcomes,
  ];
  const assets: VerifyLivePwaAssetStatus[] = [];
  const violations: string[] = [];
  for (const outcome of orderedOutcomes) {
    assets.push(outcome.asset);
    if (outcome.violation) {
      violations.push(outcome.violation);
    }
  }

  return {
    status: violations.length === 0 ? 'pass' : 'fail',
    assets,
    violations,
  };
}

export function formatVerifyLiveTextReport(result: Omit<VerifyLiveCommandResult, 'rendered'>): string {
  const lines: string[] = [
    `Live Verification: ${result.ok ? 'PASS' : 'FAIL'}`,
    `Target:     ${result.targetUrl}`,
    `Auth Mode:  ${result.authMode}`,
    `Anon Gate:  ${result.anonymousGate.status.toUpperCase()} (${result.anonymousGate.detail})`,
    `Probe:      ${result.probe.ok ? 'PASS' : 'FAIL'} (html=${result.probe.html.status}, bundle=${result.probe.bundle.status}, plugins=${result.probe.plugins?.status ?? 'skipped'})`,
    `Privacy:    ${result.privacy.status.toUpperCase()} (mode=${result.privacy.buildMode}, living=${result.privacy.counts.livingPeople}, portraits=${result.privacy.counts.livingPortraits}, exactBirth=${result.privacy.counts.livingExactBirthdates}, spans=${result.privacy.counts.livingResidenceSpans}, media=${result.privacy.counts.livingMedia}, narratives=${result.privacy.counts.livingNarratives})`,
    ...(result.bookManifest && result.bookManifest.status !== 'skipped'
      ? [
          `Books:      ${result.bookManifest.status.toUpperCase()} (siteEdition=${result.bookManifest.siteEdition}, manifestEdition=${result.bookManifest.manifestEdition})`,
        ]
      : []),
    `Browser:    ${result.browser.status.toUpperCase()}${result.browser.status === 'skipped' ? ' (--browser not set)' : ` (h1Visible=${result.browser.h1Visible}, pageErrors=${result.browser.pageErrors.length}, failedReq=${result.browser.failedRequests.length}, failedRes=${result.browser.failedResponses.length})`}`,
    `PWA:        ${result.pwa.status.toUpperCase()}${result.pwa.status === 'skipped' ? ' (--check-pwa not set)' : ` (${result.pwa.assets.filter((a) => a.ok).length}/${result.pwa.assets.length} assets ok)`}`,
  ];
  if (result.cleanup) {
    lines.push(
      `D1 Cleanup: PASS (backupBefore=${result.cleanup.backupCountBefore ?? 'n/a'}, backupAfter=${result.cleanup.backupCountAfter}, remainingTmp=${result.cleanup.remainingTmpCount}, deletedTokens=${result.cleanup.deletedTokenIds.length}, deletedInvites=${result.cleanup.deletedInviteTokens.length})`
    );
  }
  if (result.violations.length > 0) {
    lines.push('Violations:');
    for (const violation of result.violations) {
      lines.push(`  - ${violation}`);
    }
  }
  return lines.join('\n');
}

export async function runVerifyLiveCommand(
  options: VerifyLiveCommandOptions = {}
): Promise<VerifyLiveCommandResult> {
  const repoDir = path.resolve(options.repoDir?.trim() || process.cwd());
  const explicitToken = options.token?.trim() || undefined;
  if (options.withTempAuth && explicitToken) {
    throw new CliValidationError('Specify either `--token` or `--with-temp-auth`, not both.');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_VERIFY_LIVE_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500) {
    throw new CliValidationError('Option `--timeout-ms` must be an integer >= 500.');
  }

  const expectPlugins = options.expectPlugins ?? [];
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const useEphemeralAuth = Boolean(options.withTempAuth) || (!explicitToken && hasWranglerConfig(repoDir));
  const authMode: VerifyLiveAuthMode = useEphemeralAuth
    ? 'ephemeral-d1'
    : explicitToken
      ? 'bearer-token'
      : 'anonymous';

  const runChecks = async (params: {
    readonly baseUrl: string;
    readonly bearerToken?: string | undefined;
    readonly sessionCookie?: string | undefined;
  }): Promise<Omit<VerifyLiveCommandResult, 'cleanup' | 'rendered'>> => {
    const canReuseProbeBundle = Boolean(params.bearerToken) || !params.sessionCookie;
    let capturedSnapshot: SyntheticProbeBundleColdSnapshot | null = null;
    let resolveBundleSnapshot: ((snapshot: SyntheticProbeBundleColdSnapshot | null) => void) | null = null;
    const bundleSnapshotPromise = new Promise<SyntheticProbeBundleColdSnapshot | null>((resolve) => {
      resolveBundleSnapshot = resolve;
    });

    const anonymousGatePromise = checkAnonymousBundleGate(params.baseUrl, fetchImpl, timeoutMs);

    const probePromise = runSyntheticProbe({
      targetUrl: params.baseUrl,
      token: params.bearerToken,
      timeoutMs,
      checkPlugins: true,
      expectPlugins,
      fetchImpl,
      clock: options.clock,
      ...(canReuseProbeBundle
        ? {
            onBundleColdSnapshot: (snapshot) => {
              capturedSnapshot = snapshot;
              resolveBundleSnapshot?.(snapshot);
              resolveBundleSnapshot = null;
            },
          }
        : {}),
      resolveAnonymousBundleStatus: async () => (await anonymousGatePromise).httpStatus,
    }).finally(() => {
      resolveBundleSnapshot?.(capturedSnapshot);
      resolveBundleSnapshot = null;
    });

    const privacyPromise: Promise<LiveBundlePrivacyResult> = canReuseProbeBundle
      ? bundleSnapshotPromise.then((snapshot) =>
          snapshot
            ? evaluateCapturedBundlePrivacy(snapshot)
            : checkAuthenticatedBundlePrivacy({
                baseUrl: params.baseUrl,
                bearerToken: params.bearerToken,
                sessionCookie: params.sessionCookie,
                fetchImpl,
                timeoutMs,
              })
        )
      : checkAuthenticatedBundlePrivacy({
          baseUrl: params.baseUrl,
          bearerToken: params.bearerToken,
          sessionCookie: params.sessionCookie,
          fetchImpl,
          timeoutMs,
        });

    const rawBookManifestPromise = fetchLiveBookManifestRaw({
      baseUrl: params.baseUrl,
      bearerToken: params.bearerToken,
      sessionCookie: params.sessionCookie,
      fetchImpl,
      timeoutMs,
    });

    const bookManifestPromise = Promise.all([rawBookManifestPromise, privacyPromise]).then(
      ([rawBookManifest, privacy]) =>
        finishLiveBookManifestPrivacy(rawBookManifest, {
          baseUrl: params.baseUrl,
          bundleBuildMode: privacy.buildMode,
          bearerToken: params.bearerToken,
          sessionCookie: params.sessionCookie,
          fetchImpl,
          timeoutMs,
        })
    );

    const browserPromise: Promise<VerifyLiveBrowserCheckResult> = options.browser
      ? runBrowserSmokeCheck({
          baseUrl: params.baseUrl,
          bearerToken: params.bearerToken,
          sessionCookie: params.sessionCookie,
          timeoutMs,
          browserFactory: options.browserFactory,
        })
      : Promise.resolve({
          status: 'skipped',
          url: `${params.baseUrl}/`,
          h1Visible: false,
          h1Text: '',
          pageErrors: [],
          failedRequests: [],
          failedResponses: [],
          violations: [],
        });

    const expectedBrandkit = options.checkPwa ? tryLoadExpectedBrandkitProfile(repoDir) : null;
    const pwaPromise: Promise<VerifyLivePwaCheckResult> = options.checkPwa
      ? runPwaChecks({
          baseUrl: params.baseUrl,
          bearerToken: params.bearerToken,
          sessionCookie: params.sessionCookie,
          fetchImpl,
          timeoutMs,
          expectedBrandkit,
        })
      : Promise.resolve({
          status: 'skipped',
          assets: [],
          violations: [],
        });

    const [anonymousGate, probe, privacy, bookManifest, browser, pwa] = await Promise.all([
      anonymousGatePromise,
      probePromise,
      privacyPromise,
      bookManifestPromise,
      browserPromise,
      pwaPromise,
    ]);

    const violations = [
      ...anonymousGate.violations,
      ...probe.violations,
      ...privacy.violations,
      ...bookManifest.violations,
      ...browser.violations,
      ...pwa.violations,
    ];

    return {
      ok: violations.length === 0,
      targetUrl: params.baseUrl,
      authMode,
      anonymousGate,
      probe,
      privacy,
      bookManifest,
      browser,
      pwa,
      violations,
    };
  };

  let coreResult: Omit<VerifyLiveCommandResult, 'cleanup' | 'rendered'>;
  let cleanup: EphemeralAuthCleanupSummary | null = null;

  if (useEphemeralAuth) {
    const wrapped = await withEphemeralD1Auth(
      {
        repoDir,
        urlOverride: options.url,
        wranglerBin: options.wranglerBin,
        execWrangler: options.execWrangler,
        agentTokenScopes: ['read_backup'],
        mintInvite: Boolean(options.browser),
        tokenLabel: 'tmp-kinloom-verify-live',
        inviteLabel: 'tmp-kinloom-verify-live-invite',
        createdBy: 'kinloom verify-live',
        backupTokenLabel: options.backupTokenLabel,
        signalTarget: options.signalTarget,
        onSignalAfterCleanup: options.onSignalAfterCleanup,
      },
      async (auth) => {
        const resolvedUrl = options.url?.trim()
          ? normalizeSiteUrl(options.url).baseUrl
          : (auth.baseUrl ?? '');
        if (!resolvedUrl) {
          throw new CliValidationError(
            'Missing target URL. Pass `--url <url>` or configure `routes[0].pattern` in wrangler config.'
          );
        }
        const bearerToken = auth.agentTokens.read_backup?.rawToken;
        let sessionCookie: string | undefined;
        if (options.browser && auth.invite) {
          sessionCookie = await redeemEphemeralInviteSession({
            baseUrl: resolvedUrl,
            inviteToken: auth.invite.token,
            fetchImpl,
            timeoutMs,
          });
        }
        return runChecks({ baseUrl: resolvedUrl, bearerToken, sessionCookie });
      }
    );
    coreResult = wrapped.value;
    cleanup = wrapped.cleanup;
  } else {
    if (!options.url?.trim()) {
      throw new CliValidationError(
        'Missing target URL. Pass `--url <url>` or run inside an archive directory with a wrangler config.'
      );
    }
    const baseUrl = normalizeSiteUrl(options.url).baseUrl;
    coreResult = await runChecks({ baseUrl, bearerToken: explicitToken });
  }

  const fullWithoutRendered: Omit<VerifyLiveCommandResult, 'rendered'> = {
    ...coreResult,
    cleanup,
  };
  const rendered = options.json
    ? `${JSON.stringify(fullWithoutRendered, null, 2)}\n`
    : formatVerifyLiveTextReport(fullWithoutRendered);

  return {
    ...fullWithoutRendered,
    rendered,
  };
}

export { parseExpectedPluginsCsv };
