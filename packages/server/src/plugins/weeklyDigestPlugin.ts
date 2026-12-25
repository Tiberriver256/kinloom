/**
 * Built-in `kinloom-weekly-digest` server plugin (off by default).
 * Exposes all 9 consolidated routes, fault-tolerant `onScheduled`, `onUserDeleted`,
 * admin diagnostics, Light/Dark/Plain-Text preview, and RFC 8058 one-click unsubscribe.
 */

import {
  type ArchiveBundle,
  buildLivingTextGuard,
  type CachedBundleObject,
  CHANGE_KIND_DIGEST_SECTIONS,
  type CompiledWeeklyDigest,
  compileArchive,
  compileWeeklyDigest,
  DIGEST_SECTION_KINDS,
  type DigestSection,
  extractCollectionsFromEntityRows,
  extractUpcomingMilestones,
  formatDigestDateRange,
  type KinloomServerPlugin,
  type KinloomServerPluginContext,
  type KinloomServerPluginScheduledContext,
  type KinloomServerPorts,
  type KinloomSiteConfig,
  type LivingTextGuard,
  type MediaItem,
  type Narrative,
  type NonKinshipEntityType,
  normalizeMediaReferencePath,
  type PluginDatabasePort,
  type PluginSettingsSchema,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionId,
} from '@kinloom/core';
import { loadActiveFeedEntities, resolveFeedReferenceYear } from '../services/feedHelpers.js';
import { isMediaBlobLinkedToLiving } from '../services/mediaService.js';
import {
  computeLocalIsoWeekKey,
  type DigestDeliveryProvider,
  type FrozenDigestSnapshot,
  isDueForScheduledDigest,
  processDigestRunChunk,
} from './weeklyDigest/deliveryEngine.js';
import {
  DISPLAY_NAME_PLACEHOLDER,
  renderWeeklyDigestEmail,
  UNSUBSCRIBE_URL_PLACEHOLDER,
} from './weeklyDigest/emailTemplate.js';
import {
  WEEKLY_DIGEST_DB_NAMESPACE,
  WEEKLY_DIGEST_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_MIGRATIONS,
} from './weeklyDigest/migrations.js';
import {
  buildSignedDigestPreviewMediaUrl,
  DIGEST_PREVIEW_MEDIA_ROUTE_PATH,
  DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE,
  parseSafeDigestPreviewMediaPath,
  verifyDigestPreviewMediaToken,
} from './weeklyDigest/previewMediaToken.js';
import { sendResendEmailBatch } from './weeklyDigest/resendSender.js';
import { verifyResendWebhook } from './weeklyDigest/resendWebhook.js';
import { type DigestRunRow, SqlWeeklyDigestStore, type WeeklyDigestStore } from './weeklyDigest/store.js';
import {
  InvalidTokenRateLimiter,
  isValidBareEmailAddress,
  sanitizeDigestError,
  signDigestToken,
  verifyDigestToken,
} from './weeklyDigest/unsubscribeToken.js';

export { WEEKLY_DIGEST_DB_NAMESPACE, WEEKLY_DIGEST_PLUGIN_ID, WEEKLY_DIGEST_PLUGIN_MIGRATIONS };

export interface WeeklyDigestPluginOptions {
  readonly siteOrigin?: string;
  readonly resendApiKey?: string;
  readonly resendWebhookSecret?: string;
  readonly storeOverride?: WeeklyDigestStore;
  readonly fetchImpl?: typeof fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
}

const WEEKLY_DIGEST_SETTINGS_SCHEMA: PluginSettingsSchema = {
  title: 'Weekly Family Updates Email',
  description:
    'Send a calm, privacy-safe weekly email summarizing new people, stories, research, and corrections.',
  sections: [
    {
      id: 'delivery',
      title: 'Schedule & Delivery',
      fields: [
        { key: 'enabled', label: 'Enable Weekly Updates Email', type: 'boolean', defaultValue: false },
        {
          key: 'schedule_timezone',
          label: 'Schedule timezone (IANA)',
          type: 'string',
          defaultValue: 'America/New_York',
        },
        {
          key: 'schedule_day_local',
          label: 'Delivery day',
          type: 'string',
          defaultValue: 'sunday',
        },
        {
          key: 'schedule_hour_local',
          label: 'Delivery hour (0-23)',
          type: 'number',
          defaultValue: 9,
        },
        {
          key: 'delivery_provider',
          label: 'Delivery provider',
          type: 'string',
          defaultValue: 'resend',
        },
        {
          key: 'resend_api_key',
          label: 'Resend API key (write-only fallback)',
          type: 'secret',
        },
        {
          key: 'resend_webhook_secret',
          label: 'Resend Svix webhook secret (write-only fallback)',
          type: 'secret',
        },
        {
          key: 'unsubscribe_hmac_secret',
          label: 'Unsubscribe HMAC secret',
          type: 'secret',
        },
        {
          key: 'unsubscribe_hmac_secret_prev',
          label: 'Previous unsubscribe HMAC secret (rotation)',
          type: 'secret',
        },
        {
          key: 'from_name',
          label: 'Sender display name',
          type: 'string',
          defaultValue: 'Family Archive Updates',
        },
        {
          key: 'from_email',
          label: 'Sender email address',
          type: 'string',
          defaultValue: 'updates@archive.example.org',
        },
        {
          key: 'reply_to_email',
          label: 'Reply-to email address',
          type: 'string',
          defaultValue: '',
        },
        {
          key: 'agent_batch_policy',
          label: 'AI research batch policy',
          type: 'string',
          defaultValue: 'require_review',
        },
      ],
    },
  ],
};

const UNSUB_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

const PREVIEW_MEDIA_ERROR_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

const SAFE_PREVIEW_IMAGE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

function normalizeContentType(raw: string | undefined | null): string {
  return raw?.split(';')[0]?.trim().toLowerCase() ?? '';
}

async function isMediaPathReferencedByActiveRecord(
  ports: Pick<KinloomServerPorts, 'repository'>,
  canonicalPath: string
): Promise<boolean> {
  const loaded = await loadActiveFeedEntities(ports.repository, ['media', 'person']);
  for (const row of loaded.entities) {
    if (row.entity_type === 'media') {
      if (
        normalizeMediaReferencePath(row.data['file']) === canonicalPath ||
        normalizeMediaReferencePath(row.data['thumb_file']) === canonicalPath
      ) {
        return true;
      }
    } else if (row.entity_type === 'person') {
      if (
        normalizeMediaReferencePath(row.data['portrait_url']) === canonicalPath ||
        normalizeMediaReferencePath(row.data['thumb_url']) === canonicalPath
      ) {
        return true;
      }
    }
  }
  return false;
}

const MAX_PUBLIC_DIGEST_BODY_BYTES = 8 * 1024;

function jsonResp(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...(extraHeaders ?? {}) },
  });
}

function htmlResp(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...UNSUB_SECURITY_HEADERS,
    },
  });
}

function acceptsHtml(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('text/html');
}

function prefersJson(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveSafeArchiveHref(siteOrigin: string | undefined, requestUrl: URL): string {
  const candidate = siteOrigin ?? requestUrl.origin;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return `${parsed.origin}/`;
    }
  } catch {
    // Fall back to root-relative archive path.
  }
  return '/';
}

type ExtractDigestTokenResult =
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly status: 413 };

async function readRequestBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const rawContentLength = request.headers.get('content-length')?.trim();
  if (rawContentLength) {
    const declared = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function extractDigestToken(request: Request, url: URL): Promise<ExtractDigestTokenResult> {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken) {
    return { ok: true, token: queryToken };
  }
  if (request.method.toUpperCase() !== 'POST') {
    return { ok: true, token: '' };
  }
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/json')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_DIGEST_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const body = JSON.parse(text) as { token?: unknown };
      return { ok: true, token: typeof body.token === 'string' ? body.token.trim() : '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const text = await readRequestBodyWithLimit(request, MAX_PUBLIC_DIGEST_BODY_BYTES);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    try {
      const params = new URLSearchParams(text);
      return { ok: true, token: params.get('token')?.trim() ?? '' };
    } catch {
      return { ok: true, token: '' };
    }
  }
  return { ok: true, token: '' };
}

function renderDigestActionHtml(params: {
  readonly title: string;
  readonly heading: string;
  readonly message: string;
  readonly archiveTitle: string;
  readonly archiveHref: string;
  readonly status: number;
  readonly form?: {
    readonly action: string;
    readonly submitLabel: string;
    readonly hiddenToken?: string | undefined;
    readonly buttonVariant?: 'primary' | 'secondary' | undefined;
  };
}): Response {
  const safeTitle = escapeHtml(params.title);
  const safeHeading = escapeHtml(params.heading);
  const safeMessage = escapeHtml(params.message);
  const safeArchiveTitle = escapeHtml(params.archiveTitle);
  const safeArchiveHref = escapeHtml(params.archiveHref);

  const formHtml = params.form
    ? [
        `<form method="POST" action="${escapeHtml(params.form.action)}" class="actions">`,
        params.form.hiddenToken
          ? `<input type="hidden" name="token" value="${escapeHtml(params.form.hiddenToken)}">`
          : '',
        `<button type="submit" class="btn ${params.form.buttonVariant === 'secondary' ? 'btn-secondary' : 'btn-primary'}">${escapeHtml(params.form.submitLabel)}</button>`,
        '</form>',
      ].join('')
    : '';

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${safeTitle} | ${safeArchiveTitle}</title>`,
    '<style>',
    'body{margin:0;padding:40px 16px;background:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;line-height:1.6}',
    'main{max-width:540px;margin:0 auto;padding:32px 28px;background:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px}',
    '.eyebrow{margin:0 0 8px 0;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#5D534A}',
    'h1{margin:0 0 12px 0;font-family:Georgia,"Times New Roman",serif;font-size:26px;line-height:1.25;color:#1B2A41}',
    'p{margin:0 0 18px 0;font-size:16px;color:#23272E}',
    '.actions{margin:20px 0 0 0}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;border-radius:6px;font-size:15px;font-weight:600;cursor:pointer;border:1px solid transparent}',
    '.btn-primary{background:#42240D;color:#FFFFFF;border-color:#42240D}',
    '.btn-primary:hover{background:#5C3A21}',
    '.btn-secondary{background:#F5EFE2;color:#23272E;border-color:#C7B8A5}',
    '.btn-secondary:hover{background:#EAE1CE}',
    '.footer-link{margin:24px 0 0 0;padding-top:16px;border-top:1px solid #EAE1CE;font-size:14px}',
    '.footer-link a{color:#42240D;font-weight:600;text-decoration:underline;display:inline-flex;align-items:center;min-height:44px}',
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    `<p class="eyebrow">${safeArchiveTitle}</p>`,
    `<h1>${safeHeading}</h1>`,
    `<p>${safeMessage}</p>`,
    formHtml,
    `<p class="footer-link"><a href="${safeArchiveHref}">Return to ${safeArchiveTitle}</a></p>`,
    '</main>',
    '</body>',
    '</html>',
  ].join('');

  return htmlResp(html, params.status);
}

function isValidHttpsOrigin(origin: string | undefined): origin is string {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1';
  } catch {
    return false;
  }
}

const DIGEST_ACTIVE_ENTITY_TYPES: readonly NonKinshipEntityType[] = [
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
];

const DIGEST_QUIET_ENTITY_TYPES: readonly NonKinshipEntityType[] = ['person', 'event'];

interface CachedDigestArchiveContext {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly configKey: string;
  readonly publicBundle: ArchiveBundle;
  readonly rawPeople: readonly RawPerson[];
  readonly rawEvents: readonly RawEvent[];
  readonly rawNarratives: readonly Narrative[];
  readonly rawMedia: readonly MediaItem[];
  readonly livingGuard: LivingTextGuard;
}

interface CachedQuietWeekMilestoneContext {
  readonly headRevisionId: RevisionId;
  readonly referenceYear: number;
  readonly configKey: string;
  readonly rawPeople: readonly RawPerson[];
  readonly rawEvents: readonly RawEvent[];
  readonly livingGuard: LivingTextGuard;
}

function isUsablePublicArchiveBundle(value: unknown): value is ArchiveBundle {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ArchiveBundle>;
  return (
    candidate.meta?.build_mode === 'public' &&
    Array.isArray(candidate.people) &&
    Array.isArray(candidate.events) &&
    Array.isArray(candidate.places) &&
    Array.isArray(candidate.sources)
  );
}

/**
 * Attempts to read a fresh `'public'`-mode {@link ArchiveBundle} from `ports.bundleCache`
 * matching `expectedRevisionId`.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Fail-closed guard: strictly requires `parsed.meta.build_mode === 'public'`. On `'private'`
 *   archives where `ports.bundleCache` stores a `'private'`-mode bundle, this helper returns
 *   `null` so the caller compiles a `'public'`-mode bundle instead.
 */
async function tryLoadFreshPublicBundle(
  bundleCache: KinloomServerPorts['bundleCache'] | undefined,
  expectedRevisionId: RevisionId
): Promise<{ readonly revisionId: RevisionId; readonly bundle: ArchiveBundle } | null> {
  if (!bundleCache) {
    return null;
  }
  try {
    let cached:
      | { status: 'not_modified'; etag: string }
      | { status: 'hit'; object: CachedBundleObject }
      | { status: 'miss' } = { status: 'miss' };

    if (bundleCache.hasWarmMemo?.() && typeof bundleCache.getCachedFromMemo === 'function') {
      const memoResult = bundleCache.getCachedFromMemo(null, expectedRevisionId);
      if (memoResult.status !== 'miss') {
        cached = memoResult;
      } else if (typeof bundleCache.getCached === 'function') {
        cached = await bundleCache.getCached(null);
      }
    } else if (typeof bundleCache.getCached === 'function') {
      cached = await bundleCache.getCached(null);
    }

    if (cached.status !== 'hit') {
      return null;
    }

    if (cached.object.revision_id !== expectedRevisionId) {
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
      return null;
    }

    let parsed: unknown;
    if (cached.object.parsedBundle !== undefined) {
      parsed = cached.object.parsedBundle;
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
    } else if (typeof cached.object.body === 'string') {
      parsed = JSON.parse(cached.object.body);
    } else {
      parsed = await new Response(cached.object.body).json();
    }

    if (!isUsablePublicArchiveBundle(parsed)) {
      return null;
    }

    return {
      revisionId: cached.object.revision_id,
      bundle: parsed,
    };
  } catch {
    return null;
  }
}

/**
 * Creates the built-in `kinloom-weekly-digest` server plugin.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Revision-cached loaders read raw, unfiltered entity rows via `loadActiveEntitiesByTypes`
 *   (falling back to `loadActiveSnapshot`) so `buildLivingTextGuard`, `extractUpcomingMilestones`,
 *   and `compileWeeklyDigest` have complete living-person visibility before redaction.
 * - Digest compilation always passes a `'public'`-mode `ArchiveBundle` (reusing `ports.bundleCache`
 *   only when `meta.build_mode === 'public'` and the revision matches) plus raw collections so
 *   living-person records are withheld fail-closed on both `'private'` and `'public'` archives.
 */
export function createWeeklyDigestPlugin(options: WeeklyDigestPluginOptions = {}): KinloomServerPlugin {
  const invalidTokenLimiter = new InvalidTokenRateLimiter();
  const sendTestTimestamps = new Map<string, number[]>();
  let lastManualSendMs = 0;
  const digestCaches = new WeakMap<
    object,
    { digest: CachedDigestArchiveContext | null; quiet: CachedQuietWeekMilestoneContext | null }
  >();
  const getDigestCacheSlot = (repository: object) => {
    let slot = digestCaches.get(repository);
    if (!slot) {
      slot = { digest: null, quiet: null };
      digestCaches.set(repository, slot);
    }
    return slot;
  };
  const buildDigestConfigKey = (siteConfig: KinloomSiteConfig): string =>
    JSON.stringify({
      privacy: siteConfig.privacy,
      site: siteConfig.site,
      branches: siteConfig.branches,
    });

  function resolveStore(pluginDb?: PluginDatabasePort): WeeklyDigestStore {
    if (options.storeOverride) {
      return options.storeOverride;
    }
    if (!pluginDb) {
      throw new Error('Weekly digest plugin requires a scoped PluginDatabasePort');
    }
    return new SqlWeeklyDigestStore(pluginDb);
  }

  async function loadSettings(
    ports?: Pick<KinloomServerPorts, 'pluginSettingsStore'>,
    derivePluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined
  ) {
    const stored = await ports?.pluginSettingsStore?.getSettings(WEEKLY_DIGEST_PLUGIN_ID);
    const values = stored?.values ?? {};
    const enabled = values['enabled'] === true;
    const scheduleTimezone =
      typeof values['schedule_timezone'] === 'string' && values['schedule_timezone'].trim()
        ? values['schedule_timezone'].trim()
        : 'America/New_York';
    const scheduleDayLocal =
      typeof values['schedule_day_local'] === 'string' && values['schedule_day_local'].trim()
        ? values['schedule_day_local'].trim().toLowerCase()
        : 'sunday';
    const scheduleHourLocal =
      typeof values['schedule_hour_local'] === 'number' ? values['schedule_hour_local'] : 9;
    const deliveryProvider: DigestDeliveryProvider =
      values['delivery_provider'] === 'cloudflare_email' ? 'cloudflare_email' : 'resend';
    const fromName =
      typeof values['from_name'] === 'string' && values['from_name'].trim()
        ? values['from_name'].trim()
        : 'Family Archive Updates';
    const fromEmail =
      typeof values['from_email'] === 'string' && values['from_email'].trim()
        ? values['from_email'].trim()
        : 'updates@archive.example.org';
    const replyToEmail =
      typeof values['reply_to_email'] === 'string' && values['reply_to_email'].trim()
        ? values['reply_to_email'].trim()
        : null;
    const agentBatchPolicy: 'require_review' | 'include_all' =
      values['agent_batch_policy'] === 'include_all' ? 'include_all' : 'require_review';

    const secretApiKey =
      options.resendApiKey ||
      (await ports?.pluginSettingsStore?.getSecretValue?.(WEEKLY_DIGEST_PLUGIN_ID, 'resend_api_key')) ||
      null;
    const secretWebhook =
      options.resendWebhookSecret ||
      (await ports?.pluginSettingsStore?.getSecretValue?.(
        WEEKLY_DIGEST_PLUGIN_ID,
        'resend_webhook_secret'
      )) ||
      null;
    const storedHmacPrimary =
      (await ports?.pluginSettingsStore?.getSecretValue?.(
        WEEKLY_DIGEST_PLUGIN_ID,
        'unsubscribe_hmac_secret'
      )) || null;
    const derivedHmacPrimary =
      !storedHmacPrimary && typeof derivePluginSigningKey === 'function'
        ? (await derivePluginSigningKey('kinloom-weekly-digest-unsub-v1')) || null
        : null;
    const hmacPrimary = storedHmacPrimary || derivedHmacPrimary;
    const hmacPrev =
      (await ports?.pluginSettingsStore?.getSecretValue?.(
        WEEKLY_DIGEST_PLUGIN_ID,
        'unsubscribe_hmac_secret_prev'
      )) || null;

    return {
      enabled,
      scheduleTimezone,
      scheduleDayLocal,
      scheduleHourLocal,
      deliveryProvider,
      fromName,
      fromEmail,
      replyToEmail,
      agentBatchPolicy,
      resendApiKey: secretApiKey,
      resendWebhookSecret: secretWebhook,
      hmacPrimary,
      hmacPrev,
    };
  }

  function buildEmptyWeeklyDigest(
    siteConfig: KinloomSiteConfig,
    windowStart: string,
    windowEnd: string
  ): CompiledWeeklyDigest {
    const dateRange = formatDigestDateRange(windowStart, windowEnd);
    const safeStaticSubject = `Weekly Archive Updates — ${dateRange}`;
    const sections: DigestSection[] = DIGEST_SECTION_KINDS.map((kind) => ({
      kind,
      heading: CHANGE_KIND_DIGEST_SECTIONS[kind] as string,
      bullets: [],
      totalCount: 0,
      overflowCount: 0,
      overflowLabel: null,
      overflowPath: null,
    }));

    return {
      subject: safeStaticSubject,
      subjectFallbackUsed: siteConfig.site.title.trim().length > 0,
      dateRange,
      windowStart,
      windowEnd,
      isEmpty: true,
      totalSubstantiveItems: 0,
      totalVisibleBullets: 0,
      sections,
      includedBatchIds: [],
      excluded_summary: {
        privacy: 0,
        system_seed: 0,
        chore: 0,
        reverted: 0,
        create_delete_cancelled: 0,
        previously_included: 0,
        unreviewed_agent: 0,
        outside_window: 0,
      },
      excluded_items: [],
      held_unreviewed_batches: [],
      duplicate_event_warnings: [],
      upcomingMilestones: [],
    };
  }

  async function loadQuietWeekMilestoneContext(
    ports: KinloomServerPorts,
    siteConfig: KinloomSiteConfig,
    referenceYear: number
  ): Promise<CachedQuietWeekMilestoneContext> {
    const slot = getDigestCacheSlot(ports.repository);
    const configKey = buildDigestConfigKey(siteConfig);
    const headRevisionId = await ports.repository.getHeadRevisionId();
    if (
      slot.digest !== null &&
      slot.digest.headRevisionId === headRevisionId &&
      slot.digest.referenceYear === referenceYear &&
      slot.digest.configKey === configKey
    ) {
      return {
        headRevisionId: slot.digest.headRevisionId,
        referenceYear: slot.digest.referenceYear,
        configKey: slot.digest.configKey,
        rawPeople: slot.digest.rawPeople,
        rawEvents: slot.digest.rawEvents,
        livingGuard: slot.digest.livingGuard,
      };
    }
    if (
      slot.quiet !== null &&
      slot.quiet.headRevisionId === headRevisionId &&
      slot.quiet.referenceYear === referenceYear &&
      slot.quiet.configKey === configKey
    ) {
      return slot.quiet;
    }

    // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
    const loaded = await loadActiveFeedEntities(ports.repository, DIGEST_QUIET_ENTITY_TYPES);
    const collections = extractCollectionsFromEntityRows(loaded.entities, DIGEST_QUIET_ENTITY_TYPES);
    const livingGuard = buildLivingTextGuard({
      rawPeople: collections.people,
      privacy: siteConfig.privacy,
      referenceYear,
    });
    const entry: CachedQuietWeekMilestoneContext = {
      headRevisionId: loaded.head_revision_id,
      referenceYear,
      configKey,
      rawPeople: collections.people,
      rawEvents: collections.events,
      livingGuard,
    };
    if (
      slot.quiet === null ||
      slot.quiet.configKey !== configKey ||
      slot.quiet.referenceYear !== referenceYear ||
      entry.headRevisionId >= slot.quiet.headRevisionId
    ) {
      slot.quiet = entry;
    }
    return entry;
  }

  async function loadActiveDigestContext(
    ports: KinloomServerPorts,
    siteConfig: KinloomSiteConfig,
    referenceYear: number
  ): Promise<CachedDigestArchiveContext> {
    const slot = getDigestCacheSlot(ports.repository);
    const configKey = buildDigestConfigKey(siteConfig);
    const headRevisionId = await ports.repository.getHeadRevisionId();
    if (
      slot.digest !== null &&
      slot.digest.headRevisionId === headRevisionId &&
      slot.digest.referenceYear === referenceYear &&
      slot.digest.configKey === configKey
    ) {
      return slot.digest;
    }

    // Execute independently per request; never share I/O Promises across requests (Cloudflare Error 1101).
    const [loaded, cachedPublic] = await Promise.all([
      loadActiveFeedEntities(ports.repository, DIGEST_ACTIVE_ENTITY_TYPES),
      tryLoadFreshPublicBundle(ports.bundleCache, headRevisionId),
    ]);
    const collections = extractCollectionsFromEntityRows(loaded.entities, DIGEST_ACTIVE_ENTITY_TYPES);

    // Fail-closed: ALWAYS use a 'public'-mode ArchiveBundle matching loaded.head_revision_id.
    const publicBundle =
      cachedPublic !== null && cachedPublic.revisionId === loaded.head_revision_id
        ? cachedPublic.bundle
        : compileArchive({
            mode: 'public',
            referenceYear,
            siteConfig,
            people: collections.people,
            events: collections.events,
            places: collections.places,
            sources: collections.sources,
            media: collections.media,
            narratives: collections.narratives,
            kinship: [],
          }).bundle;

    const livingGuard = buildLivingTextGuard({
      rawPeople: collections.people,
      privacy: siteConfig.privacy,
      referenceYear,
    });

    const entry: CachedDigestArchiveContext = {
      headRevisionId: loaded.head_revision_id,
      referenceYear,
      configKey,
      publicBundle,
      rawPeople: collections.people,
      rawEvents: collections.events,
      rawNarratives: collections.narratives,
      rawMedia: collections.media,
      livingGuard,
    };

    if (
      slot.digest === null ||
      slot.digest.configKey !== configKey ||
      slot.digest.referenceYear !== referenceYear ||
      entry.headRevisionId >= slot.digest.headRevisionId
    ) {
      slot.digest = entry;
      if (
        slot.quiet !== null &&
        (slot.quiet.configKey !== configKey ||
          slot.quiet.referenceYear !== referenceYear ||
          slot.quiet.headRevisionId <= entry.headRevisionId)
      ) {
        slot.quiet = null;
      }
    }
    return entry;
  }

  function buildQuietWeekDigest(
    siteConfig: KinloomSiteConfig,
    windowStart: string,
    windowEnd: string,
    referenceYear: number,
    quietContext: CachedQuietWeekMilestoneContext
  ): CompiledWeeklyDigest {
    const base = buildEmptyWeeklyDigest(siteConfig, windowStart, windowEnd);
    const siteTitle = siteConfig.site.title.trim();
    const rawSubject =
      siteTitle.length > 0 ? `${siteTitle} Weekly Updates — ${base.dateRange}` : base.subject;
    const subjectFallbackUsed = quietContext.livingGuard.matches(rawSubject);
    const subject = subjectFallbackUsed ? base.subject : rawSubject;

    const parsedWindowEndMs = Date.parse(windowEnd);
    const upcomingMilestones = Number.isFinite(parsedWindowEndMs)
      ? extractUpcomingMilestones({
          people: quietContext.rawPeople,
          events: quietContext.rawEvents,
          privacy: siteConfig.privacy,
          referenceYear,
          fromDate: new Date(parsedWindowEndMs),
          windowDays: 14,
        })
      : [];

    return {
      ...base,
      subject,
      subjectFallbackUsed,
      upcomingMilestones,
    };
  }

  async function resolvePreviewMediaSecrets(
    settings: Awaited<ReturnType<typeof loadSettings>>,
    derivePluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined,
    derivePreviousPluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined
  ): Promise<{ readonly primarySecret: string | null; readonly previousSecret: string | null }> {
    const derivedPrimary =
      typeof derivePluginSigningKey === 'function'
        ? (await derivePluginSigningKey(DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE)) || null
        : null;
    const derivedPrevious =
      typeof derivePreviousPluginSigningKey === 'function'
        ? (await derivePreviousPluginSigningKey(DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE)) || null
        : null;
    return {
      primarySecret: derivedPrimary || settings.hmacPrimary,
      previousSecret: derivedPrevious || settings.hmacPrev,
    };
  }

  async function handlePreviewMediaRequest(
    ctx: KinloomServerPluginContext,
    method: 'GET' | 'HEAD'
  ): Promise<Response> {
    const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
    const { primarySecret, previousSecret } = await resolvePreviewMediaSecrets(
      settings,
      ctx.derivePluginSigningKey,
      ctx.derivePreviousPluginSigningKey
    );
    if (!primarySecret) {
      return jsonResp(
        { error: { code: 'SERVICE_UNAVAILABLE', message: 'Preview signing key is not configured' } },
        503,
        { ...PREVIEW_MEDIA_ERROR_HEADERS }
      );
    }

    const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'unknown';
    const nowMs = ctx.ports.clock.now().getTime();
    if (invalidTokenLimiter.isBlocked(ip, nowMs)) {
      return jsonResp({ error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts' } }, 429, {
        ...PREVIEW_MEDIA_ERROR_HEADERS,
      });
    }

    const url = new URL(ctx.request.url);
    const token = url.searchParams.get('token') ?? '';
    const expectedOrigin = options.siteOrigin ?? url.origin;
    const verified = await verifyDigestPreviewMediaToken({
      token,
      expectedOrigin,
      primarySecret,
      previousSecret,
      nowUnixSeconds: Math.floor(nowMs / 1000),
    });
    if (!verified.ok) {
      invalidTokenLimiter.recordFailure(ip, nowMs);
      return jsonResp({ error: { code: verified.code, message: 'Invalid or expired preview token' } }, 403, {
        ...PREVIEW_MEDIA_ERROR_HEADERS,
      });
    }

    const parsedPath = parseSafeDigestPreviewMediaPath(verified.claims.mediaPath);
    if (!parsedPath) {
      return jsonResp({ error: { code: 'INVALID_MEDIA_PATH', message: 'Invalid media path' } }, 403, {
        ...PREVIEW_MEDIA_ERROR_HEADERS,
      });
    }

    // Fail-closed live living-person privacy verification on every request
    const linkedToLiving = await isMediaBlobLinkedToLiving(ctx.ports.repository, parsedPath.canonicalPath);
    if (linkedToLiving) {
      return jsonResp(
        { error: { code: 'LIVING_MEDIA_FORBIDDEN', message: 'Media is not available for digest preview' } },
        403,
        { ...PREVIEW_MEDIA_ERROR_HEADERS }
      );
    }

    // Reject deleted or unreferenced records even when content-addressed blobs remain in storage
    const stillActive = await isMediaPathReferencedByActiveRecord(ctx.ports, parsedPath.canonicalPath);
    if (!stillActive) {
      return jsonResp({ error: { code: 'NOT_FOUND', message: 'Media record was not found' } }, 404, {
        ...PREVIEW_MEDIA_ERROR_HEADERS,
      });
    }

    const storeKey = `${parsedPath.prefix}/${parsedPath.key}`;
    if (method === 'HEAD') {
      const head = await ctx.ports.mediaStore.head(storeKey);
      if (!head.exists) {
        return jsonResp({ error: { code: 'NOT_FOUND', message: 'Media object was not found' } }, 404, {
          ...PREVIEW_MEDIA_ERROR_HEADERS,
        });
      }
      const mime = normalizeContentType(head.contentType);
      if (!SAFE_PREVIEW_IMAGE_CONTENT_TYPES.has(mime)) {
        return jsonResp(
          { error: { code: 'FORBIDDEN', message: 'Unsupported media type for digest preview' } },
          403,
          { ...PREVIEW_MEDIA_ERROR_HEADERS }
        );
      }
      const headers = new Headers({
        'content-type': mime,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-robots-tag': 'noindex, nofollow',
      });
      if (head.sizeBytes !== undefined) {
        headers.set('content-length', String(head.sizeBytes));
      }
      if (head.etag) {
        headers.set('etag', head.etag);
      }
      return new Response(null, { status: 200, headers });
    }

    const object = await ctx.ports.mediaStore.get(storeKey);
    if (!object) {
      return jsonResp({ error: { code: 'NOT_FOUND', message: 'Media object was not found' } }, 404, {
        ...PREVIEW_MEDIA_ERROR_HEADERS,
      });
    }
    const mime = normalizeContentType(object.contentType);
    if (!SAFE_PREVIEW_IMAGE_CONTENT_TYPES.has(mime)) {
      if (typeof object.body?.cancel === 'function') {
        void object.body.cancel().catch(() => undefined);
      }
      return jsonResp(
        { error: { code: 'FORBIDDEN', message: 'Unsupported media type for digest preview' } },
        403,
        { ...PREVIEW_MEDIA_ERROR_HEADERS }
      );
    }

    const headers = new Headers({
      'content-type': mime,
      'content-length': String(object.sizeBytes),
      'cache-control': 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex, nofollow',
    });
    if (object.etag) {
      headers.set('etag', object.etag);
    }
    return new Response(object.body, { status: 200, headers });
  }

  async function compileLiveDigest(
    ports: KinloomServerPorts,
    siteConfig: KinloomSiteConfig,
    mode: 'private' | 'public',
    store: WeeklyDigestStore,
    params: {
      readonly windowStart: string;
      readonly windowEnd: string;
      readonly triggerKind: 'scheduled' | 'manual' | 'manual_force';
      readonly skipCompileWhenNoRevisions?: boolean;
      readonly derivePluginSigningKey?: ((purpose?: string) => Promise<string>) | undefined;
      readonly siteOriginOverride?: string | undefined;
    }
  ) {
    const settings = await loadSettings(ports, params.derivePluginSigningKey);
    const listed = await ports.repository.listRevisions({
      from: params.windowStart,
      to: params.windowEnd,
      limit: 500,
    });

    if (listed.items.length === 0 && params.skipCompileWhenNoRevisions) {
      const digest = buildEmptyWeeklyDigest(siteConfig, params.windowStart, params.windowEnd);
      return {
        digest,
        rendered: {
          subject: digest.subject,
          html: '',
          text: '',
          htmlBytes: 0,
          trimmedCount: 0,
        },
        settings,
      };
    }

    const referenceYear = resolveFeedReferenceYear(siteConfig, ports.clock);
    const siteOrigin = params.siteOriginOverride ?? options.siteOrigin ?? 'https://archive.example.org';

    if (listed.items.length === 0) {
      const quietContext = await loadQuietWeekMilestoneContext(ports, siteConfig, referenceYear);
      const digest = buildQuietWeekDigest(
        siteConfig,
        params.windowStart,
        params.windowEnd,
        referenceYear,
        quietContext
      );
      const rendered = renderWeeklyDigestEmail(digest, {
        siteTitle: siteConfig.site.title,
        siteOrigin,
        archiveMode: mode,
        displayName: DISPLAY_NAME_PLACEHOLDER,
        unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
        replyToEmail: settings.replyToEmail,
      });
      return { digest, rendered, settings };
    }

    const context = await loadActiveDigestContext(ports, siteConfig, referenceYear);

    const batchIds = [
      ...new Set(listed.items.map((r) => r.batch_id).filter((id): id is string => Boolean(id))),
    ];
    const batchesMap =
      ports.repository.listRevisionBatchesByIds && batchIds.length > 0
        ? await ports.repository.listRevisionBatchesByIds(batchIds)
        : new Map<string, RevisionBatchMeta>();
    const previouslyIncludedBatchIds = await store.listIncludedBatchIds(batchIds);

    const digest = compileWeeklyDigest({
      publicBundle: context.publicBundle,
      rawPeople: context.rawPeople,
      rawEvents: context.rawEvents,
      rawNarratives: context.rawNarratives,
      rawMedia: context.rawMedia,
      livingGuard: context.livingGuard,
      siteConfig,
      referenceYear,
      revisions: listed.items,
      batchesById: batchesMap,
      windowStart: params.windowStart,
      windowEnd: params.windowEnd,
      triggerKind: params.triggerKind,
      agentBatchPolicy: settings.agentBatchPolicy,
      previouslyIncludedBatchIds,
    });

    const { primarySecret: previewSigningSecret } = await resolvePreviewMediaSecrets(
      settings,
      params.derivePluginSigningKey
    );
    const signedPreviewUrls = new Map<string, string>();
    if (previewSigningSecret && isValidHttpsOrigin(siteOrigin)) {
      const issuedAtUnix = Math.floor(ports.clock.now().getTime() / 1000);
      for (const section of digest.sections) {
        for (const bullet of section.bullets) {
          const mediaPath = bullet.previewMedia?.path;
          if (!mediaPath || signedPreviewUrls.has(mediaPath)) {
            continue;
          }
          try {
            const signedUrl = await buildSignedDigestPreviewMediaUrl({
              siteOrigin,
              mediaPath,
              secret: previewSigningSecret,
              issuedAtUnix,
            });
            signedPreviewUrls.set(mediaPath, signedUrl);
          } catch {
            // Fail closed if a media path is invalid
          }
        }
      }
    }

    const rendered = renderWeeklyDigestEmail(digest, {
      siteTitle: siteConfig.site.title,
      siteOrigin,
      archiveMode: mode,
      displayName: DISPLAY_NAME_PLACEHOLDER,
      unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER,
      replyToEmail: settings.replyToEmail,
      resolvePreviewMediaUrl: (preview) => signedPreviewUrls.get(preview.path) ?? null,
    });

    return { digest, rendered, settings };
  }

  return {
    id: WEEKLY_DIGEST_PLUGIN_ID,
    name: 'Weekly Family Updates Email',
    databaseNamespace: WEEKLY_DIGEST_DB_NAMESPACE,
    migrations: WEEKLY_DIGEST_PLUGIN_MIGRATIONS,
    settingsSchema: WEEKLY_DIGEST_SETTINGS_SCHEMA,

    async getStatus(ctx) {
      const settings = await loadSettings(ctx?.ports);
      if (!settings.enabled) {
        return { status: 'disabled', summary: 'Weekly updates email is off.' };
      }
      if (!isValidHttpsOrigin(options.siteOrigin)) {
        return { status: 'degraded', summary: 'SITE_ORIGIN must be a valid public HTTPS URL.' };
      }
      if (settings.deliveryProvider === 'resend' && !settings.resendApiKey) {
        return { status: 'degraded', summary: 'Resend API key is not configured.' };
      }
      return { status: 'active', summary: `Active (${settings.deliveryProvider}).` };
    },

    async onUserDeleted(event) {
      if (!event.pluginDb && !options.storeOverride) return;
      const store = resolveStore(event.pluginDb);
      await store.deleteSubscriber(event.email);
    },

    async onScheduled(ctx: KinloomServerPluginScheduledContext) {
      const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
      if (!settings.enabled) {
        return;
      }
      const store = resolveStore(ctx.pluginDb);
      const nowDate = ctx.ports.clock.now();
      const nowIso = nowDate.toISOString();
      const siteOrigin = ctx.siteOrigin ?? options.siteOrigin;
      if (!isValidHttpsOrigin(siteOrigin)) {
        await store.upsertCronState({
          last_tick_at: nowIso,
          last_cron_expr: ctx.cron,
          observed_interval_minutes: null,
          last_outcome: 'skipped',
          last_skip_reason: 'MISCONFIGURED_SITE_ORIGIN',
          next_scheduled_send_utc: null,
          updated_at: nowIso,
        });
        return;
      }
      if (!settings.hmacPrimary) {
        await store.upsertCronState({
          last_tick_at: nowIso,
          last_cron_expr: ctx.cron,
          observed_interval_minutes: null,
          last_outcome: 'skipped',
          last_skip_reason: 'MISCONFIGURED_HMAC_SECRET',
          next_scheduled_send_utc: null,
          updated_at: nowIso,
        });
        return;
      }

      const activeRun = await store.getActiveRun();
      if (activeRun) {
        await processDigestRunChunk({
          store,
          run: activeRun,
          provider: settings.deliveryProvider,
          fromEmail: settings.fromEmail,
          fromName: settings.fromName,
          replyToEmail: settings.replyToEmail,
          siteOrigin,
          hmacSecret: settings.hmacPrimary,
          resendApiKey: settings.resendApiKey,
          emailSender: ctx.ports.emailSender,
          leaseOwner: `cron-${nowDate.getTime()}`,
          nowDate,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
        });
        await store.upsertCronState({
          last_tick_at: nowIso,
          last_cron_expr: ctx.cron,
          observed_interval_minutes: null,
          last_outcome: 'resumed_active_run',
          last_skip_reason: null,
          next_scheduled_send_utc: null,
          updated_at: nowIso,
        });
        return;
      }

      const { due, weekKey } = isDueForScheduledDigest({
        nowDate,
        timeZone: settings.scheduleTimezone,
        scheduleDayLocal: settings.scheduleDayLocal,
        scheduleHourLocal: settings.scheduleHourLocal,
      });

      if (!due || (await store.hasScheduledRunForWeek(weekKey))) {
        await store.upsertCronState({
          last_tick_at: nowIso,
          last_cron_expr: ctx.cron,
          observed_interval_minutes: null,
          last_outcome: 'idle',
          last_skip_reason: due ? 'WEEK_ALREADY_SENT' : 'NOT_DUE',
          next_scheduled_send_utc: null,
          updated_at: nowIso,
        });
        return;
      }

      const prevRun = await store.getLatestTerminalScheduledRun();
      const maxLookbackIso = new Date(nowDate.getTime() - 14 * 86_400_000).toISOString();
      const defaultStartIso = new Date(nowDate.getTime() - 7 * 86_400_000).toISOString();
      const windowStart =
        prevRun && prevRun.window_end > maxLookbackIso ? prevRun.window_end : defaultStartIso;

      const { digest, rendered } = await compileLiveDigest(
        ctx.ports,
        ctx.siteConfig,
        ctx.mode ?? 'private',
        store,
        {
          windowStart,
          windowEnd: nowIso,
          triggerKind: 'scheduled',
          skipCompileWhenNoRevisions: true,
          derivePluginSigningKey: ctx.derivePluginSigningKey,
          siteOriginOverride: siteOrigin,
        }
      );

      if (digest.isEmpty) {
        await store.createRunWithDeliveries({
          run: {
            run_id: `run_${nowDate.getTime()}`,
            week_key: weekKey,
            trigger_kind: 'scheduled',
            triggered_by: 'cron',
            window_start: windowStart,
            window_end: nowIso,
            status: 'skipped_empty',
            lease_owner: null,
            lease_expires_at: null,
            last_heartbeat_at: nowIso,
            tick_count: 1,
            frozen_digest_json: null,
            batch_count: 0,
            recipient_count: 0,
            sent_count: 0,
            failed_count: 0,
            excluded_summary_json: JSON.stringify(digest.excluded_summary),
            subject: rendered.subject,
            error_summary: null,
            started_at: nowIso,
            completed_at: nowIso,
          },
          recipientEmails: [],
        });
        return;
      }

      const activeUsers = await ctx.ports.repository.listUsers();
      const activeEmails = new Set(activeUsers.map((u) => u.email.trim().toLowerCase()));
      const subscribers = await store.listSubscribers();
      const recipients = subscribers
        .filter((s) => s.subscribed && !s.suppressed_at && activeEmails.has(s.email))
        .map((s) => s.email);

      if (recipients.length === 0) return;

      const frozen: FrozenDigestSnapshot = {
        subject: rendered.subject,
        htmlTemplate: rendered.html,
        textTemplate: rendered.text,
        includedBatchIds: digest.includedBatchIds,
      };
      const runId = `run_${nowDate.getTime()}`;
      const newRun: DigestRunRow = {
        run_id: runId,
        week_key: weekKey,
        trigger_kind: 'scheduled',
        triggered_by: 'cron',
        window_start: windowStart,
        window_end: nowIso,
        status: 'partial',
        lease_owner: null,
        lease_expires_at: null,
        last_heartbeat_at: nowIso,
        tick_count: 0,
        frozen_digest_json: JSON.stringify(frozen),
        batch_count: digest.includedBatchIds.length,
        recipient_count: recipients.length,
        sent_count: 0,
        failed_count: 0,
        excluded_summary_json: JSON.stringify(digest.excluded_summary),
        subject: rendered.subject,
        error_summary: null,
        started_at: nowIso,
        completed_at: null,
      };

      const created = await store.createRunWithDeliveries({
        run: newRun,
        recipientEmails: recipients,
      });
      if (created.created) {
        await processDigestRunChunk({
          store,
          run: newRun,
          provider: settings.deliveryProvider,
          fromEmail: settings.fromEmail,
          fromName: settings.fromName,
          replyToEmail: settings.replyToEmail,
          siteOrigin,
          hmacSecret: settings.hmacPrimary,
          resendApiKey: settings.resendApiKey,
          emailSender: ctx.ports.emailSender,
          leaseOwner: `cron-${nowDate.getTime()}`,
          nowDate,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
        });
      }
    },

    routes: [
      {
        method: 'GET',
        pathPrefix: '/api/plugins/weekly-digest/preview',
        minRole: 'admin',
        handle: async (ctx: KinloomServerPluginContext) => {
          const store = resolveStore(ctx.pluginDb);
          const nowIso = ctx.ports.clock.nowIso();
          const prevRun = await store.getLatestTerminalScheduledRun();
          const windowStart =
            prevRun?.window_end ?? new Date(ctx.ports.clock.now().getTime() - 7 * 86_400_000).toISOString();
          const { digest, rendered } = await compileLiveDigest(
            ctx.ports,
            ctx.siteConfig,
            ctx.mode ?? 'private',
            store,
            {
              windowStart,
              windowEnd: nowIso,
              triggerKind: 'manual',
              derivePluginSigningKey: ctx.derivePluginSigningKey,
            }
          );
          return jsonResp({
            digest,
            html: rendered.html,
            text: rendered.text,
            subject: rendered.subject,
            html_bytes: rendered.htmlBytes,
            trimmed_count: rendered.trimmedCount,
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/send-test',
        minRole: 'admin',
        handle: async (ctx: KinloomServerPluginContext) => {
          if (ctx.principal.kind !== 'user') {
            return jsonResp({ error: { code: 'FORBIDDEN', message: 'User session required' } }, 403);
          }
          const adminEmail = ctx.principal.email.trim().toLowerCase();
          const nowMs = ctx.ports.clock.now().getTime();
          const recent = (sendTestTimestamps.get(adminEmail) ?? []).filter((t) => nowMs - t < 3_600_000);
          if (recent.length >= 5) {
            return jsonResp(
              { error: { code: 'RATE_LIMITED', message: 'Max 5 test emails per hour per admin' } },
              429
            );
          }
          recent.push(nowMs);
          sendTestTimestamps.set(adminEmail, recent);

          const store = resolveStore(ctx.pluginDb);
          const settings = await loadSettings(ctx.ports);
          const nowIso = ctx.ports.clock.nowIso();
          const windowStart = new Date(nowMs - 7 * 86_400_000).toISOString();
          const { rendered } = await compileLiveDigest(
            ctx.ports,
            ctx.siteConfig,
            ctx.mode ?? 'private',
            store,
            {
              windowStart,
              windowEnd: nowIso,
              triggerKind: 'manual',
              derivePluginSigningKey: ctx.derivePluginSigningKey,
            }
          );

          if (settings.deliveryProvider === 'resend') {
            if (!settings.resendApiKey) {
              return jsonResp(
                { error: { code: 'MISCONFIGURED_PROVIDER', message: 'Resend API key missing' } },
                400
              );
            }
            const outcomes = await sendResendEmailBatch({
              apiKey: settings.resendApiKey,
              runId: `test_${nowMs}`,
              chunkIndex: 0,
              items: [
                {
                  to: adminEmail,
                  from: settings.fromEmail,
                  fromName: settings.fromName,
                  ...(settings.replyToEmail ? { replyTo: settings.replyToEmail } : {}),
                  subject: `[Test] ${rendered.subject}`,
                  html: rendered.html,
                  text: rendered.text,
                },
              ],
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
              ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
            });
            return jsonResp({ ok: outcomes[0]?.ok ?? false, to: adminEmail, outcome: outcomes[0] });
          }

          if (!ctx.ports.emailSender.sendEmail) {
            return jsonResp(
              { error: { code: 'MISCONFIGURED_PROVIDER', message: 'EmailSender unavailable' } },
              400
            );
          }
          const res = await ctx.ports.emailSender.sendEmail({
            to: adminEmail,
            from: settings.fromEmail,
            fromName: settings.fromName,
            ...(settings.replyToEmail ? { replyTo: settings.replyToEmail } : {}),
            subject: `[Test] ${rendered.subject}`,
            html: rendered.html,
            text: rendered.text,
          });
          return jsonResp({ ok: true, to: adminEmail, messageId: res.messageId ?? null });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/send-now',
        minRole: 'admin',
        handle: async (ctx: KinloomServerPluginContext) => {
          const nowDate = ctx.ports.clock.now();
          const nowMs = nowDate.getTime();
          const nowIso = nowDate.toISOString();
          if (nowMs - lastManualSendMs < 10 * 60 * 1000) {
            return jsonResp(
              {
                error: {
                  code: 'COOLDOWN_ACTIVE',
                  message: 'Wait 10 minutes between manual sends',
                },
              },
              429
            );
          }

          let body: { force?: boolean; confirm_force?: boolean } = {};
          try {
            body = (await ctx.request.json()) as { force?: boolean; confirm_force?: boolean };
          } catch {
            body = {};
          }
          if (body.force && !body.confirm_force) {
            return jsonResp(
              {
                error: {
                  code: 'CONFIRM_FORCE_REQUIRED',
                  message: 'confirm_force: true required when force: true',
                },
              },
              400
            );
          }

          const store = resolveStore(ctx.pluginDb);
          const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
          const siteOrigin = options.siteOrigin;
          if (!isValidHttpsOrigin(siteOrigin)) {
            return jsonResp(
              {
                error: {
                  code: 'MISCONFIGURED_SITE_ORIGIN',
                  message: 'Public HTTPS SITE_ORIGIN required',
                },
              },
              400
            );
          }
          if (!settings.hmacPrimary) {
            return jsonResp(
              {
                error: {
                  code: 'MISCONFIGURED_HMAC_SECRET',
                  message: 'Unsubscribe signing key is not configured',
                },
              },
              503
            );
          }

          const existingActive = await store.getActiveRun();
          if (existingActive) {
            return jsonResp(
              {
                error: {
                  code: 'DIGEST_RUN_IN_PROGRESS',
                  message: 'A weekly digest run is already active',
                },
              },
              409
            );
          }

          const prevRun = await store.getLatestTerminalScheduledRun();
          const windowStart = prevRun?.window_end ?? new Date(nowMs - 7 * 86_400_000).toISOString();
          const triggerKind = body.force ? 'manual_force' : 'manual';
          const { digest, rendered } = await compileLiveDigest(
            ctx.ports,
            ctx.siteConfig,
            ctx.mode ?? 'private',
            store,
            {
              windowStart,
              windowEnd: nowIso,
              triggerKind,
              skipCompileWhenNoRevisions: true,
              derivePluginSigningKey: ctx.derivePluginSigningKey,
              siteOriginOverride: siteOrigin,
            }
          );

          if (digest.isEmpty) {
            return jsonResp({ status: 'skipped_empty', recipient_count: 0 });
          }

          const activeUsers = await ctx.ports.repository.listUsers();
          const activeEmails = new Set(activeUsers.map((u) => u.email.trim().toLowerCase()));
          const subscribers = await store.listSubscribers();
          const recipients = subscribers
            .filter((s) => s.subscribed && !s.suppressed_at && activeEmails.has(s.email))
            .map((s) => s.email);

          const runId = `run_manual_${nowMs}`;
          const weekKey = computeLocalIsoWeekKey(nowDate, settings.scheduleTimezone);
          const frozen: FrozenDigestSnapshot = {
            subject: rendered.subject,
            htmlTemplate: rendered.html,
            textTemplate: rendered.text,
            includedBatchIds: digest.includedBatchIds,
          };
          const newRun: DigestRunRow = {
            run_id: runId,
            week_key: weekKey,
            trigger_kind: triggerKind,
            triggered_by: ctx.principal.kind === 'user' ? ctx.principal.email : 'admin',
            window_start: windowStart,
            window_end: nowIso,
            status: 'partial',
            lease_owner: null,
            lease_expires_at: null,
            last_heartbeat_at: nowIso,
            tick_count: 0,
            frozen_digest_json: JSON.stringify(frozen),
            batch_count: digest.includedBatchIds.length,
            recipient_count: recipients.length,
            sent_count: 0,
            failed_count: 0,
            excluded_summary_json: JSON.stringify(digest.excluded_summary),
            subject: rendered.subject,
            error_summary: null,
            started_at: nowIso,
            completed_at: null,
          };

          const created = await store.createRunWithDeliveries({
            run: newRun,
            recipientEmails: recipients,
          });
          if (!created.created) {
            return jsonResp(
              {
                error: {
                  code: 'DIGEST_RUN_IN_PROGRESS',
                  message: 'A weekly digest run is already active',
                },
              },
              409
            );
          }

          lastManualSendMs = nowMs;
          const chunkRes = await processDigestRunChunk({
            store,
            run: newRun,
            provider: settings.deliveryProvider,
            fromEmail: settings.fromEmail,
            fromName: settings.fromName,
            replyToEmail: settings.replyToEmail,
            siteOrigin,
            hmacSecret: settings.hmacPrimary,
            resendApiKey: settings.resendApiKey,
            emailSender: ctx.ports.emailSender,
            leaseOwner: `manual-${nowMs}`,
            nowDate,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
          });

          return jsonResp(
            {
              run_id: runId,
              status: chunkRes.status,
              sent_count: chunkRes.sentCount,
              failed_count: chunkRes.failedCount,
              recipient_count: recipients.length,
            },
            chunkRes.status === 'partial' ? 202 : 200
          );
        },
      },
      {
        method: 'GET',
        pathPrefix: '/api/plugins/weekly-digest/runs',
        minRole: 'admin',
        handle: async (ctx: KinloomServerPluginContext) => {
          const store = resolveStore(ctx.pluginDb);
          const runs = await store.listRecentRuns(20);
          return jsonResp({ runs });
        },
      },
      {
        method: 'GET',
        pathPrefix: '/api/plugins/weekly-digest/diagnostics',
        minRole: 'admin',
        handle: async (ctx: KinloomServerPluginContext) => {
          const store = resolveStore(ctx.pluginDb);
          const settings = await loadSettings(ctx.ports);
          const cronState = await store.getCronState();
          const subscribers = await store.listSubscribers();
          const subscribedCount = subscribers.filter((s) => s.subscribed && !s.suppressed_at).length;
          const warnings: string[] = [];

          if (!isValidHttpsOrigin(options.siteOrigin)) warnings.push('MISCONFIGURED_SITE_ORIGIN');
          if (!isValidBareEmailAddress(settings.fromEmail)) warnings.push('INVALID_FROM_EMAIL');
          if (settings.deliveryProvider === 'cloudflare_email' && subscribedCount > 1) {
            warnings.push('SEND_EMAIL_MULTI_RECIPIENT_WARNING');
          }
          if (
            cronState?.observed_interval_minutes !== null &&
            cronState?.observed_interval_minutes !== undefined &&
            cronState.observed_interval_minutes > 90
          ) {
            warnings.push('CRON_CADENCE_MISMATCH');
          }

          return jsonResp({
            enabled: settings.enabled,
            delivery_provider: settings.deliveryProvider,
            subscriber_count: subscribedCount,
            cron_status: cronState ? 'active' : 'awaiting_first_tick',
            cron_state: cronState,
            warnings,
          });
        },
      },
      {
        method: 'GET',
        pathPrefix: '/api/plugins/weekly-digest/subscription',
        minRole: 'viewer',
        handle: async (ctx: KinloomServerPluginContext) => {
          if (ctx.principal.kind !== 'user') {
            return jsonResp(
              { error: { code: 'FORBIDDEN', message: 'Registered user account required' } },
              403
            );
          }
          const store = resolveStore(ctx.pluginDb);
          const settings = await loadSettings(ctx.ports);
          const sub = await store.getSubscriber(ctx.principal.email);
          return jsonResp({
            enabled: settings.enabled,
            email: ctx.principal.email.toLowerCase(),
            subscribed: Boolean(sub?.subscribed && !sub.suppressed_at),
            suppressed: Boolean(sub?.suppressed_at),
            suppression_reason: sub?.suppression_reason ?? null,
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/subscription',
        minRole: 'viewer',
        handle: async (ctx: KinloomServerPluginContext) => {
          if (ctx.principal.kind !== 'user') {
            return jsonResp(
              { error: { code: 'FORBIDDEN', message: 'Registered user account required' } },
              403
            );
          }
          let body: { subscribed?: boolean; consent_source?: 'self_opt_in' | 'onboarding' } = {};
          try {
            body = (await ctx.request.json()) as typeof body;
          } catch {
            return jsonResp({ error: { code: 'VALIDATION_ERROR', message: 'Invalid JSON body' } }, 400);
          }
          const store = resolveStore(ctx.pluginDb);
          const row = await store.upsertSubscriber({
            email: ctx.principal.email,
            subscribed: Boolean(body.subscribed),
            consent_source: body.consent_source === 'onboarding' ? 'onboarding' : 'self_opt_in',
            display_name: ctx.principal.display_name,
            bumpNonce: !body.subscribed,
            nowIso: ctx.ports.clock.nowIso(),
          });
          return jsonResp({
            email: row.email,
            subscribed: row.subscribed,
            suppressed: Boolean(row.suppressed_at),
          });
        },
      },
      {
        method: 'GET',
        pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
        minRole: 'public',
        csrfExempt: true,
        handle: async (ctx: KinloomServerPluginContext) => {
          const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
          const url = new URL(ctx.request.url);
          const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
          const archiveHref = resolveSafeArchiveHref(options.siteOrigin, url);

          if (!settings.enabled) {
            if (prefersJson(ctx.request)) {
              return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
                ...UNSUB_SECURITY_HEADERS,
              });
            }
            return renderDigestActionHtml({
              title: 'Weekly updates unavailable',
              heading: 'Weekly updates unavailable',
              message: 'Weekly Family Updates emails are not currently enabled for this archive.',
              archiveTitle,
              archiveHref,
              status: 404,
            });
          }
          if (!settings.hmacPrimary) {
            if (prefersJson(ctx.request)) {
              return jsonResp(
                {
                  error: {
                    code: 'SERVICE_UNAVAILABLE',
                    message: 'Unsubscribe signing key is not configured',
                  },
                },
                503,
                { ...UNSUB_SECURITY_HEADERS }
              );
            }
            return renderDigestActionHtml({
              title: 'Service unavailable',
              heading: 'Service unavailable',
              message:
                'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
              archiveTitle,
              archiveHref,
              status: 503,
            });
          }
          const token = url.searchParams.get('token') ?? '';
          const siteOrigin = options.siteOrigin ?? url.origin;
          const verified = await verifyDigestToken({
            token,
            expectedPurpose: 'unsub',
            expectedOrigin: siteOrigin,
            primarySecret: settings.hmacPrimary,
            previousSecret: settings.hmacPrev,
            nowUnixSeconds: Math.floor(ctx.ports.clock.now().getTime() / 1000),
          });
          if (!verified.ok) {
            if (prefersJson(ctx.request)) {
              return jsonResp(
                { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired unsubscribe link' } },
                400,
                { ...UNSUB_SECURITY_HEADERS }
              );
            }
            return renderDigestActionHtml({
              title: 'Invalid or expired unsubscribe link',
              heading: 'Invalid or expired unsubscribe link',
              message:
                'This unsubscribe link is invalid or has expired. Sign in to your archive account to manage your email preferences.',
              archiveTitle,
              archiveHref,
              status: 400,
            });
          }
          return renderDigestActionHtml({
            title: 'Unsubscribe from Weekly Updates',
            heading: 'Unsubscribe from Weekly Updates',
            message:
              'Confirm below to stop receiving Weekly Family Updates summary emails from this archive. You can turn them back on anytime.',
            archiveTitle,
            archiveHref,
            status: 200,
            form: {
              action: `/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(token)}`,
              submitLabel: 'Confirm Unsubscribe',
              buttonVariant: 'primary',
            },
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/unsubscribe',
        minRole: 'public',
        csrfExempt: true,
        handle: async (ctx: KinloomServerPluginContext) => {
          const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
          const url = new URL(ctx.request.url);
          const wantHtml = acceptsHtml(ctx.request);
          const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
          const archiveHref = resolveSafeArchiveHref(options.siteOrigin, url);

          if (!settings.enabled) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Weekly updates unavailable',
                heading: 'Weekly updates unavailable',
                message: 'Weekly Family Updates emails are not currently enabled for this archive.',
                archiveTitle,
                archiveHref,
                status: 404,
              });
            }
            return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          if (!settings.hmacPrimary) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Service unavailable',
                heading: 'Service unavailable',
                message:
                  'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
                archiveTitle,
                archiveHref,
                status: 503,
              });
            }
            return jsonResp(
              {
                error: {
                  code: 'SERVICE_UNAVAILABLE',
                  message: 'Unsubscribe signing key is not configured',
                },
              },
              503,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }
          const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'unknown';
          const nowMs = ctx.ports.clock.now().getTime();
          if (invalidTokenLimiter.isBlocked(ip, nowMs)) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Too many attempts',
                heading: 'Too many attempts',
                message: 'Please wait a few minutes before trying this unsubscribe link again.',
                archiveTitle,
                archiveHref,
                status: 429,
              });
            }
            return jsonResp({ error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts' } }, 429, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          const extracted = await extractDigestToken(ctx.request, url);
          if (!extracted.ok) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Request too large',
                heading: 'Request too large',
                message: 'This unsubscribe request exceeded the maximum allowed size.',
                archiveTitle,
                archiveHref,
                status: 413,
              });
            }
            return jsonResp(
              { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } },
              413,
              {
                ...UNSUB_SECURITY_HEADERS,
              }
            );
          }
          const token = extracted.token;
          const siteOrigin = options.siteOrigin ?? url.origin;
          const verified = await verifyDigestToken({
            token,
            expectedPurpose: 'unsub',
            expectedOrigin: siteOrigin,
            primarySecret: settings.hmacPrimary,
            previousSecret: settings.hmacPrev,
            nowUnixSeconds: Math.floor(nowMs / 1000),
          });
          if (!verified.ok) {
            invalidTokenLimiter.recordFailure(ip, nowMs);
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Invalid or expired unsubscribe link',
                heading: 'Invalid or expired unsubscribe link',
                message:
                  'This unsubscribe link is invalid or has expired. Sign in to your archive account to manage your email preferences.',
                archiveTitle,
                archiveHref,
                status: 400,
              });
            }
            return jsonResp(
              { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired unsubscribe token' } },
              400,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }

          const store = resolveStore(ctx.pluginDb);
          const existing = await store.getSubscriber(verified.claims.email);
          if (!existing) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Unsubscribed from Weekly Updates',
                heading: 'You are unsubscribed',
                message: 'You will no longer receive Weekly Family Updates summary emails from this archive.',
                archiveTitle,
                archiveHref,
                status: 200,
              });
            }
            return jsonResp({ unsubscribed: true }, 200, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }

          const updated = await store.upsertSubscriber({
            email: verified.claims.email,
            subscribed: false,
            consent_source: 'self_opt_in',
            bumpNonce: true,
            nowIso: ctx.ports.clock.nowIso(),
          });

          const resubToken = await signDigestToken(
            {
              purpose: 'resub',
              canonicalOrigin: siteOrigin,
              email: updated.email,
              subscriptionNonce: updated.subscription_nonce,
              issuedAtUnix: Math.floor(nowMs / 1000),
            },
            settings.hmacPrimary
          );

          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Unsubscribed from Weekly Updates',
              heading: 'You are unsubscribed',
              message:
                'You will no longer receive Weekly Family Updates summary emails. Changed your mind? You can resubscribe below or anytime from your Account menu.',
              archiveTitle,
              archiveHref,
              status: 200,
              form: {
                action: '/api/plugins/weekly-digest/resubscribe',
                submitLabel: 'Resubscribe to Weekly Updates',
                hiddenToken: resubToken,
                buttonVariant: 'secondary',
              },
            });
          }

          return jsonResp({ unsubscribed: true, resubscribe_token: resubToken }, 200, {
            ...UNSUB_SECURITY_HEADERS,
          });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/resubscribe',
        minRole: 'public',
        csrfExempt: false,
        handle: async (ctx: KinloomServerPluginContext) => {
          const settings = await loadSettings(ctx.ports, ctx.derivePluginSigningKey);
          const url = new URL(ctx.request.url);
          const wantHtml = acceptsHtml(ctx.request);
          const archiveTitle = ctx.siteConfig.site.title || 'Family Archive';
          const archiveHref = resolveSafeArchiveHref(options.siteOrigin, url);

          if (!settings.enabled) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Weekly updates unavailable',
                heading: 'Weekly updates unavailable',
                message: 'Weekly Family Updates emails are not currently enabled for this archive.',
                archiveTitle,
                archiveHref,
                status: 404,
              });
            }
            return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          if (!settings.hmacPrimary) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Service unavailable',
                heading: 'Service unavailable',
                message:
                  'Weekly email preferences are temporarily unavailable. Please try again later or sign in to the archive.',
                archiveTitle,
                archiveHref,
                status: 503,
              });
            }
            return jsonResp(
              {
                error: {
                  code: 'SERVICE_UNAVAILABLE',
                  message: 'Unsubscribe signing key is not configured',
                },
              },
              503,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }
          const ip = ctx.request.headers.get('cf-connecting-ip') ?? 'unknown';
          const nowMs = ctx.ports.clock.now().getTime();
          if (invalidTokenLimiter.isBlocked(ip, nowMs)) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Too many attempts',
                heading: 'Too many attempts',
                message: 'Please wait a few minutes before trying this resubscribe link again.',
                archiveTitle,
                archiveHref,
                status: 429,
              });
            }
            return jsonResp({ error: { code: 'RATE_LIMITED', message: 'Too many invalid attempts' } }, 429, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          const extracted = await extractDigestToken(ctx.request, url);
          if (!extracted.ok) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Request too large',
                heading: 'Request too large',
                message: 'This resubscribe request exceeded the maximum allowed size.',
                archiveTitle,
                archiveHref,
                status: 413,
              });
            }
            return jsonResp(
              { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } },
              413,
              {
                ...UNSUB_SECURITY_HEADERS,
              }
            );
          }
          const token = extracted.token;
          const siteOrigin = options.siteOrigin ?? url.origin;
          const verified = await verifyDigestToken({
            token,
            expectedPurpose: 'resub',
            expectedOrigin: siteOrigin,
            primarySecret: settings.hmacPrimary,
            previousSecret: settings.hmacPrev,
            nowUnixSeconds: Math.floor(nowMs / 1000),
          });
          if (!verified.ok) {
            invalidTokenLimiter.recordFailure(ip, nowMs);
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Invalid or expired resubscribe link',
                heading: 'Invalid or expired resubscribe link',
                message:
                  'This resubscribe link is invalid or has expired. Sign in to the archive to turn Weekly Family Updates back on.',
                archiveTitle,
                archiveHref,
                status: 400,
              });
            }
            return jsonResp(
              { error: { code: 'INVALID_TOKEN', message: 'Invalid or expired resubscribe token' } },
              400,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }

          const store = resolveStore(ctx.pluginDb);
          const existing = await store.getSubscriber(verified.claims.email);
          if (existing?.suppressed_at) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Email delivery paused',
                heading: 'Email delivery paused',
                message:
                  'Weekly emails are paused for your address because a previous delivery bounced or was reported.',
                archiveTitle,
                archiveHref,
                status: 403,
              });
            }
            return jsonResp(
              {
                error: {
                  code: 'SUPPRESSED',
                  message: 'Address is suppressed due to bounce or complaint',
                },
              },
              403,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }
          if (existing && existing.subscription_nonce !== verified.claims.subscriptionNonce) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Resubscribe link already used',
                heading: 'This link was already used',
                message:
                  'Your weekly email preference has already been updated. Sign in to the archive anytime to review your settings.',
                archiveTitle,
                archiveHref,
                status: 409,
              });
            }
            return jsonResp(
              { error: { code: 'TOKEN_REPLAYED', message: 'Resubscribe token was already used' } },
              409,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }

          const activeUsers = await ctx.ports.repository.listUsers();
          const isActive = activeUsers.some((u) => u.email.trim().toLowerCase() === verified.claims.email);
          if (!isActive) {
            if (wantHtml) {
              return renderDigestActionHtml({
                title: 'Active archive membership required',
                heading: 'Active archive membership required',
                message: 'Weekly Family Updates are available to active archive members.',
                archiveTitle,
                archiveHref,
                status: 403,
              });
            }
            return jsonResp(
              { error: { code: 'FORBIDDEN', message: 'Active archive membership required' } },
              403,
              { ...UNSUB_SECURITY_HEADERS }
            );
          }

          await store.upsertSubscriber({
            email: verified.claims.email,
            subscribed: true,
            consent_source: 'self_opt_in',
            bumpNonce: true,
            nowIso: ctx.ports.clock.nowIso(),
          });

          if (wantHtml) {
            return renderDigestActionHtml({
              title: 'Subscribed to Weekly Updates',
              heading: 'You are resubscribed',
              message:
                'Weekly Family Updates summary emails are turned back on for your account. You can change this preference anytime in your Account menu.',
              archiveTitle,
              archiveHref,
              status: 200,
            });
          }

          return jsonResp({ subscribed: true }, 200, { ...UNSUB_SECURITY_HEADERS });
        },
      },
      {
        method: 'POST',
        pathPrefix: '/api/plugins/weekly-digest/webhooks/resend',
        minRole: 'public',
        csrfExempt: true,
        handle: async (ctx: KinloomServerPluginContext) => {
          const settings = await loadSettings(ctx.ports);
          if (!settings.enabled) {
            return jsonResp({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404, {
              ...UNSUB_SECURITY_HEADERS,
            });
          }
          const rawBody = await ctx.request.text();
          const result = await verifyResendWebhook({
            secret: settings.resendWebhookSecret,
            rawBody,
            svixId: ctx.request.headers.get('svix-id'),
            svixTimestamp: ctx.request.headers.get('svix-timestamp'),
            svixSignature: ctx.request.headers.get('svix-signature'),
            nowUnixSeconds: Math.floor(ctx.ports.clock.now().getTime() / 1000),
          });
          if (!result.ok) {
            return jsonResp(
              { error: { code: result.code, message: sanitizeDigestError(result.code) } },
              result.status
            );
          }
          if (result.suppression) {
            const store = resolveStore(ctx.pluginDb);
            for (const email of result.suppression.emails) {
              await store.suppressSubscriber(email, result.suppression.reason, ctx.ports.clock.nowIso());
            }
          }
          return jsonResp({ ok: true, suppressed: result.suppression?.emails.length ?? 0 });
        },
      },
      {
        method: 'GET',
        pathPrefix: DIGEST_PREVIEW_MEDIA_ROUTE_PATH,
        minRole: 'public',
        csrfExempt: true,
        handle: (ctx: KinloomServerPluginContext) => handlePreviewMediaRequest(ctx, 'GET'),
      },
      {
        method: 'HEAD',
        pathPrefix: DIGEST_PREVIEW_MEDIA_ROUTE_PATH,
        minRole: 'public',
        csrfExempt: true,
        handle: (ctx: KinloomServerPluginContext) => handlePreviewMediaRequest(ctx, 'HEAD'),
      },
    ],
  };
}
