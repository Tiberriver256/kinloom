import type {
  Clock,
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginStatusContext,
  PluginSettingScalarValue,
  PluginSettingsSchema,
  PluginSettingsStore,
} from '@kinloom/core';
import type {
  KinloomServerPlugin,
  ServerRequestErrorEvent,
  ServerRequestResponseEvent,
  ServerRequestStartEvent,
  ServerSecurityEvent,
  ServerTelemetryCacheStatus,
  ServerTimingSpanName,
} from '../http/pluginLifecycle.js';
import { redactObservabilityText, sanitizeObservabilityErrorCode } from '../http/redaction.js';
import { getPluginSettingsCacheEpoch } from '../services/pluginSettingsCache.js';
import { KINLOOM_SERVER_VERSION } from '../version.js';
import { createSecurityTelemetryHandler, type WorkersSecurityTelemetryOption } from './securityTelemetry.js';
import { createWebAnalyticsDocumentContributions, type WebAnalyticsOptions } from './webAnalytics.js';

export {
  buildSecurityTelemetryLogRecord,
  createSecurityTelemetryHandler,
  defaultSecurityTelemetrySink,
  isSecurityTelemetryEnabled,
  type SecurityTelemetryAlertSink,
  type SecurityTelemetryLogLevel,
  type SecurityTelemetryLogRecord,
  type SecurityTelemetryOptions,
  type SecurityTelemetrySink,
  type WorkersSecurityTelemetryOption,
} from './securityTelemetry.js';
export {
  CLOUDFLARE_WEB_ANALYTICS_BEACON_URL,
  CLOUDFLARE_WEB_ANALYTICS_CONNECT_ORIGIN,
  CLOUDFLARE_WEB_ANALYTICS_PRIVACY_DISCLOSURE_ID,
  CLOUDFLARE_WEB_ANALYTICS_PRIVACY_SUMMARY,
  CLOUDFLARE_WEB_ANALYTICS_SCRIPT_ORIGIN,
  type CloudflareWebAnalyticsToken,
  createWebAnalyticsDocumentContributions,
  isCloudflareWebAnalyticsToken,
  isWebAnalyticsEnabled,
  renderCloudflareWebAnalyticsBeaconHtml,
  validateCloudflareWebAnalyticsToken,
  type WebAnalyticsOptions,
} from './webAnalytics.js';
export { redactObservabilityText, sanitizeObservabilityErrorCode };

export const WORKERS_OBSERVABILITY_PLUGIN_ID = 'kinloom-workers-observability';

export type WorkersObservabilityLogLevel = 'info' | 'warn' | 'error';

export interface WorkersObservabilityLogRecord {
  readonly event: 'http_request';
  readonly timestamp: string;
  readonly level: WorkersObservabilityLogLevel;
  readonly request_id: string;
  readonly method: string;
  readonly route: string;
  readonly status: number;
  readonly duration_ms: number;
  readonly cache_status: ServerTelemetryCacheStatus | null;
  readonly bundle_revision: number | null;
  readonly error_code: string | null;
  readonly spans_ms?: Readonly<Partial<Record<ServerTimingSpanName, number>>>;
}

export type WorkersObservabilitySink = (record: WorkersObservabilityLogRecord) => void | Promise<void>;

export interface WorkersObservabilityPluginOptions {
  /**
   * When false, returns a no-op plugin with zero lifecycle hooks, zero headers, and zero logs.
   * Defaults to true when the factory is explicitly invoked.
   */
  readonly enabled?: boolean;
  /** Emit RFC Server-Timing headers on API and bundle responses. Defaults to true. */
  readonly emitServerTiming?: boolean;
  /** Emit X-Request-Id response headers. Defaults to true. */
  readonly includeRequestIdHeader?: boolean;
  /** Structured JSON log sink. Defaults to console.log / console.error JSON lines. */
  readonly sink?: WorkersObservabilitySink;
  /** Optional Clock for deterministic ISO timestamps and elapsed timing fallback. */
  readonly clock?: Clock;
  /** Optional monotonic/millisecond timestamp function for deterministic duration measurement. */
  readonly now?: () => number;
  /** Optional request ID generator fallback when no safe incoming request ID or cf-ray exists. */
  readonly generateRequestId?: () => string;
  /** TTL in milliseconds for caching hydrated plugin settings per Worker isolate (default: 10000). */
  readonly settingsCacheTtlMs?: number;
  /**
   * Opt-in security and abuse telemetry (structured security_event logs and fault-isolated alert sink).
   * Strictly OFF by default even when createWorkersObservabilityPlugin() is registered.
   */
  readonly securityTelemetry?: WorkersSecurityTelemetryOption;
  /**
   * Opt-in privacy-first Cloudflare Web Analytics (RUM and Core Web Vitals).
   * Strictly OFF by default even when createWorkersObservabilityPlugin() is registered.
   */
  readonly webAnalytics?: WebAnalyticsOptions;
}

interface PerRequestObservabilityState {
  readonly requestId: string;
  readonly startedAtMs: number | null;
  errorCode: string | null;
}

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SAFE_CF_RAY_PATTERN = /^[A-Za-z0-9-]{4,64}$/;
const SUSPICIOUS_TOKEN_PREFIX_PATTERN = /^(?:kin_|tok_|sess_|bearer|jwt_|eyJ)/i;
const CANONICAL_METHOD_PATTERN = /^[A-Z]{2,16}$/;

const SERVER_TIMING_ORDER: readonly ServerTimingSpanName[] = ['d1', 'r2', 'bundle', 'total'];

function roundDurationMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatDurationNumber(value: number): string {
  const rounded = roundDurationMs(value);
  return String(Number(rounded.toFixed(2)));
}

function sanitizeMethod(method: string): string {
  const upper = method.trim().toUpperCase();
  return CANONICAL_METHOD_PATTERN.test(upper) ? upper : 'UNKNOWN';
}

function sanitizeRouteForLog(route: string): string {
  const withoutQuery = route.split(/[?#]/)[0] ?? '/';
  const redacted = redactObservabilityText(withoutQuery);
  return redacted.startsWith('/') ? redacted : `/${redacted}`;
}

function isSafeIncomingRequestId(raw: string | null): raw is string {
  if (!raw) {
    return false;
  }
  const trimmed = raw.trim();
  if (!SAFE_REQUEST_ID_PATTERN.test(trimmed)) {
    return false;
  }
  if (SUSPICIOUS_TOKEN_PREFIX_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

function isSafeCfRay(raw: string | null): raw is string {
  if (!raw) {
    return false;
  }
  return SAFE_CF_RAY_PATTERN.test(raw.trim());
}

function defaultGenerateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Propagates a validated incoming X-Request-Id or Cloudflare cf-ray header,
 * falling back to a generated UUID when absent or unsafe.
 */
export function resolveObservabilityRequestId(
  request: Request,
  generateRequestId: () => string = defaultGenerateRequestId
): string {
  const incomingRequestId = request.headers.get('x-request-id');
  if (isSafeIncomingRequestId(incomingRequestId)) {
    return incomingRequestId.trim();
  }
  const cfRay = request.headers.get('cf-ray');
  if (isSafeCfRay(cfRay)) {
    return cfRay.trim();
  }
  const generated = generateRequestId();
  return isSafeIncomingRequestId(generated) ? generated.trim() : defaultGenerateRequestId();
}

/**
 * Formats a W3C/RFC Server-Timing header value from recorded span durations in canonical order.
 */
export function formatServerTimingHeader(
  spans: Readonly<Partial<Record<ServerTimingSpanName, number>>>
): string {
  const parts: string[] = [];
  for (const name of SERVER_TIMING_ORDER) {
    const duration = spans[name];
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
      parts.push(`${name};dur=${formatDurationNumber(duration)}`);
    }
  }
  return parts.join(', ');
}

function defaultWorkersObservabilitySink(record: WorkersObservabilityLogRecord): void {
  const line = JSON.stringify(record);
  if (record.level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

function resolveLogLevel(status: number): WorkersObservabilityLogLevel {
  if (status >= 500) {
    return 'error';
  }
  if (status >= 400) {
    return 'warn';
  }
  return 'info';
}

function readTimestampIso(options: WorkersObservabilityPluginOptions): string {
  if (options.clock) {
    return options.clock.nowIso();
  }
  return new Date().toISOString();
}

function readCustomNowMs(options: WorkersObservabilityPluginOptions): number | null {
  if (options.now) {
    return options.now();
  }
  return null;
}

function readState(metadata: Map<string, unknown>): PerRequestObservabilityState | null {
  const raw = metadata.get(WORKERS_OBSERVABILITY_PLUGIN_ID);
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'requestId' in raw &&
    typeof (raw as { requestId: unknown }).requestId === 'string'
  ) {
    return raw as PerRequestObservabilityState;
  }
  return null;
}

const LOG_LEVEL_SEVERITY: Readonly<Record<WorkersObservabilityLogLevel, number>> = {
  info: 0,
  warn: 1,
  error: 2,
};

function isLogLevel(value: unknown): value is WorkersObservabilityLogLevel {
  return value === 'info' || value === 'warn' || value === 'error';
}

const DEFAULT_SETTINGS_CACHE_TTL_MS = 10_000;

function buildWorkersObservabilitySettingsSchema(defaults: {
  readonly emitServerTiming: boolean;
  readonly includeRequestIdHeader: boolean;
  readonly minLogLevel: WorkersObservabilityLogLevel;
  readonly includeEditableControls?: boolean;
}): PluginSettingsSchema {
  const includeEditableControls = defaults.includeEditableControls !== false;
  const sections: PluginSettingsSchema['sections'] = [
    {
      id: 'runtime_status',
      title: 'Runtime & Backend Status',
      description:
        'Read-only status derived from the active server ports and Worker deployment configuration.',
      fields: [
        {
          key: 'runtime_platform',
          label: 'Runtime Platform',
          type: 'readonly',
          defaultValue: 'portable-server',
        },
        {
          key: 'storage_bindings',
          label: 'Active Storage & Email Bindings',
          type: 'readonly',
          defaultValue: 'in-memory',
        },
        {
          key: 'observability_status',
          label: 'Observability Status',
          type: 'readonly',
          defaultValue: includeEditableControls ? 'active' : 'disabled',
        },
        {
          key: 'server_timing_status',
          label: 'Server-Timing Header',
          type: 'readonly',
          defaultValue: includeEditableControls && defaults.emitServerTiming ? 'enabled' : 'disabled',
        },
        {
          key: 'security_telemetry_status',
          label: 'Security Telemetry',
          type: 'readonly',
          defaultValue: 'disabled',
        },
        {
          key: 'web_analytics_status',
          label: 'Cloudflare Web Analytics',
          type: 'readonly',
          defaultValue: 'disabled',
        },
      ],
    },
    ...(includeEditableControls
      ? [
          {
            id: 'telemetry_controls',
            title: 'Safe Telemetry Controls',
            description:
              'Runtime toggles for privacy-safe HTTP telemetry headers and structured log verbosity.',
            fields: [
              {
                key: 'emit_server_timing',
                label: 'Emit Server-Timing headers',
                type: 'boolean' as const,
                defaultValue: defaults.emitServerTiming,
                helpText:
                  'Include W3C Server-Timing span durations (d1, r2, bundle, total) on API and bundle responses.',
              },
              {
                key: 'include_request_id_header',
                label: 'Include X-Request-Id header',
                type: 'boolean' as const,
                defaultValue: defaults.includeRequestIdHeader,
                helpText:
                  'Propagate or generate a privacy-safe X-Request-Id correlation header on responses.',
              },
              {
                key: 'log_level_threshold',
                label: 'Minimum Structured Log Level',
                type: 'select' as const,
                required: true,
                defaultValue: defaults.minLogLevel,
                helpText: 'Filter structured http_request telemetry logs by minimum severity level.',
                options: [
                  { value: 'info', label: 'Info (all requests)' },
                  { value: 'warn', label: 'Warn (4xx and 5xx only)' },
                  { value: 'error', label: 'Error (5xx only)' },
                ],
              },
            ],
          },
        ]
      : []),
  ];
  return {
    title: 'Cloudflare Backend & Observability',
    description:
      'Inspect active Cloudflare runtime bindings and observability capabilities, and adjust safe request telemetry toggles.',
    sections,
  };
}

function buildWorkersReadonlySettings(
  ctx: KinloomServerPluginReadonlySettingsContext,
  state: {
    readonly enabled: boolean;
    readonly emitServerTiming: boolean;
    readonly securityTelemetry: boolean;
    readonly webAnalytics: boolean;
  }
): Readonly<Record<string, PluginSettingScalarValue>> {
  const isWorkers = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  const hasCloudflareAdapter =
    ctx.ports.repository.adapterKind === 'd1' ||
    ctx.ports.bundleCache.adapterKind === 'r2' ||
    ctx.ports.mediaStore.adapterKind === 'r2';
  const platformLabel = isWorkers || hasCloudflareAdapter ? 'cloudflare-workers' : 'portable-server';
  const bindingsSummary = [
    `repository=${ctx.ports.repository.adapterKind ?? 'custom'}`,
    `bundle_cache=${ctx.ports.bundleCache.adapterKind ?? 'custom'}`,
    `media_store=${ctx.ports.mediaStore.adapterKind ?? 'custom'}`,
    `email=${ctx.ports.emailSender.adapterKind ?? 'custom'}`,
  ].join(', ');

  return {
    runtime_platform: platformLabel,
    storage_bindings: bindingsSummary,
    observability_status: state.enabled ? 'active' : 'disabled',
    server_timing_status: state.enabled && state.emitServerTiming ? 'enabled' : 'disabled',
    security_telemetry_status: state.enabled && state.securityTelemetry ? 'enabled' : 'disabled',
    web_analytics_status: state.enabled && state.webAnalytics ? 'enabled' : 'disabled',
  };
}

/**
 * Opt-in Kinloom server plugin for Cloudflare Workers Observability.
 * Emits privacy-safe structured JSON logs, X-Request-Id propagation, and RFC Server-Timing headers.
 * Passing `{ enabled: false }` returns an inert no-op plugin with zero lifecycle hooks.
 */
const WORKERS_OBSERVABILITY_DOCS = {
  id: 'docs-workers-observability',
  title: 'Cloudflare Workers Observability',
  summary:
    'Structured request logs, Server-Timing spans, security telemetry, and optional Cloudflare Web Analytics.',
  sections: [
    {
      id: 'overview',
      heading: 'Overview & Telemetry Controls',
      markdown:
        'Captures structured JSON request logs, `Server-Timing` spans (`d1`, `r2`, `bundle`, `total`), and optional security event telemetry without leaking living-person PII or credentials.',
    },
    {
      id: 'configuration',
      heading: 'Enabling & Privacy Disclosures',
      markdown:
        'Adjust `Server-Timing`, `X-Request-Id`, and log-level thresholds in **Plugins & Publishing**. Observability, security telemetry, and Cloudflare Web Analytics are read-only status indicators configured in your Worker deployment options. When Web Analytics is active, Kinloom automatically adds its disclosure to `/privacy`.',
    },
  ],
} as const;

export function createWorkersObservabilityPlugin(
  options: WorkersObservabilityPluginOptions = {}
): KinloomServerPlugin {
  if (options.enabled === false) {
    const disabledSchema = buildWorkersObservabilitySettingsSchema({
      emitServerTiming: false,
      includeRequestIdHeader: false,
      minLogLevel: 'info',
      includeEditableControls: false,
    });
    return {
      id: WORKERS_OBSERVABILITY_PLUGIN_ID,
      name: 'Cloudflare Workers Observability (disabled)',
      documentation: WORKERS_OBSERVABILITY_DOCS,
      version: KINLOOM_SERVER_VERSION,
      changelog: [
        {
          version: '0.61.0',
          date: '2026-11-28',
          summary: 'X-Request-Id, Server-Timing headers, and structured request telemetry.',
          changes: [
            {
              category: 'added',
              text: 'X-Request-Id, Server-Timing headers, and structured request telemetry.',
            },
          ],
        },
      ],
      status: 'disabled',
      settingsSchema: disabledSchema,
      observabilityFlags: {
        enabled: false,
        serverTiming: false,
        securityTelemetry: false,
        webAnalytics: false,
      },
      getStatus: () => ({ status: 'disabled', detail: 'Disabled via plugin options' }),
      getReadonlySettings: (ctx) =>
        buildWorkersReadonlySettings(ctx, {
          enabled: false,
          emitServerTiming: false,
          securityTelemetry: false,
          webAnalytics: false,
        }),
    };
  }

  const initialEmitServerTiming = options.emitServerTiming ?? true;
  const initialIncludeRequestIdHeader = options.includeRequestIdHeader ?? true;
  const initialMinLogLevel: WorkersObservabilityLogLevel = 'info';

  let emitServerTiming = initialEmitServerTiming;
  let includeRequestIdHeader = initialIncludeRequestIdHeader;
  let minLogLevel: WorkersObservabilityLogLevel = initialMinLogLevel;
  const sink: WorkersObservabilitySink = options.sink ?? defaultWorkersObservabilitySink;
  const generateRequestId = options.generateRequestId ?? defaultGenerateRequestId;
  const settingsCacheTtlMs = Math.max(0, options.settingsCacheTtlMs ?? DEFAULT_SETTINGS_CACHE_TTL_MS);
  let lastHydratedAtMs: number | null = null;
  let lastHydratedStore: PluginSettingsStore | null = null;
  let lastHydratedEpoch = -1;

  function readCacheClockMs(): number {
    if (options.clock) {
      const parsed = Date.parse(options.clock.nowIso());
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
    return Date.now();
  }

  function applyPersistedValues(values: Readonly<Record<string, PluginSettingScalarValue>>): void {
    emitServerTiming =
      typeof values['emit_server_timing'] === 'boolean'
        ? values['emit_server_timing']
        : initialEmitServerTiming;
    includeRequestIdHeader =
      typeof values['include_request_id_header'] === 'boolean'
        ? values['include_request_id_header']
        : initialIncludeRequestIdHeader;
    minLogLevel = isLogLevel(values['log_level_threshold'])
      ? values['log_level_threshold']
      : initialMinLogLevel;
  }

  function isSettingsCacheFresh(store: PluginSettingsStore): boolean {
    if (settingsCacheTtlMs <= 0 || lastHydratedStore !== store || lastHydratedAtMs === null) {
      return false;
    }
    const currentEpoch = getPluginSettingsCacheEpoch(store, WORKERS_OBSERVABILITY_PLUGIN_ID);
    const nowMs = readCacheClockMs();
    return (
      lastHydratedEpoch === currentEpoch &&
      nowMs >= lastHydratedAtMs &&
      nowMs - lastHydratedAtMs < settingsCacheTtlMs
    );
  }

  async function hydrateSettings(store: PluginSettingsStore | undefined, force = false): Promise<void> {
    if (!store) {
      return;
    }
    if (!force && isSettingsCacheFresh(store)) {
      return;
    }
    const currentEpoch = getPluginSettingsCacheEpoch(store, WORKERS_OBSERVABILITY_PLUGIN_ID);
    // Hydrate independently in the current request context; never share Promises across Worker requests (Error 1101).
    try {
      const stored = await store.getSettings(WORKERS_OBSERVABILITY_PLUGIN_ID);
      if (stored) {
        applyPersistedValues(stored.values);
      }
      lastHydratedStore = store;
      lastHydratedEpoch = currentEpoch;
      lastHydratedAtMs = readCacheClockMs();
    } catch {
      // Keep last known isolate values when settings store is unavailable.
    }
  }

  const settingsSchema = buildWorkersObservabilitySettingsSchema({
    emitServerTiming,
    includeRequestIdHeader,
    minLogLevel,
  });

  function ensureState(request: Request, metadata: Map<string, unknown>): PerRequestObservabilityState {
    const existing = readState(metadata);
    if (existing) {
      return existing;
    }
    const created: PerRequestObservabilityState = {
      requestId: resolveObservabilityRequestId(request, generateRequestId),
      startedAtMs: readCustomNowMs(options),
      errorCode: null,
    };
    metadata.set(WORKERS_OBSERVABILITY_PLUGIN_ID, created);
    return created;
  }

  const securityEventHandler = options.securityTelemetry
    ? createSecurityTelemetryHandler({
        option: options.securityTelemetry,
        resolveRequestId: (event: ServerSecurityEvent) =>
          ensureState(event.request, event.metadata).requestId,
        readTimestampIso: () => readTimestampIso(options),
      })
    : undefined;

  const documentContributions = createWebAnalyticsDocumentContributions(options.webAnalytics);

  function describeActiveFeatures(): string {
    const activeFeatures: string[] = [];
    if (emitServerTiming) {
      activeFeatures.push('server-timing');
    }
    if (includeRequestIdHeader) {
      activeFeatures.push('request-id');
    }
    if (securityEventHandler) {
      activeFeatures.push('security-telemetry');
    }
    if (documentContributions) {
      activeFeatures.push('web-analytics');
    }
    return activeFeatures.length > 0 ? activeFeatures.join(', ') : 'structured-logs';
  }

  return {
    id: WORKERS_OBSERVABILITY_PLUGIN_ID,
    name: 'Cloudflare Workers Observability',
    documentation: WORKERS_OBSERVABILITY_DOCS,
    version: KINLOOM_SERVER_VERSION,
    status: 'active',
    settingsSchema,
    get observabilityFlags() {
      return {
        enabled: true,
        serverTiming: emitServerTiming,
        securityTelemetry: Boolean(securityEventHandler),
        webAnalytics: Boolean(documentContributions),
      };
    },
    getObservabilityFlags: async (ctx?: KinloomServerPluginStatusContext) => {
      await hydrateSettings(ctx?.ports.pluginSettingsStore, false);
      return {
        enabled: true,
        serverTiming: emitServerTiming,
        securityTelemetry: Boolean(securityEventHandler),
        webAnalytics: Boolean(documentContributions),
      };
    },
    getStatus: async (ctx?: KinloomServerPluginStatusContext) => {
      await hydrateSettings(ctx?.ports.pluginSettingsStore, false);
      return {
        status: 'active',
        detail: describeActiveFeatures(),
      };
    },
    getReadonlySettings: (ctx) => {
      const effectiveServerTiming =
        typeof ctx.values['emit_server_timing'] === 'boolean'
          ? ctx.values['emit_server_timing']
          : emitServerTiming;
      return buildWorkersReadonlySettings(ctx, {
        enabled: true,
        emitServerTiming: effectiveServerTiming,
        securityTelemetry: Boolean(securityEventHandler),
        webAnalytics: Boolean(documentContributions),
      });
    },
    onSettingsUpdated: (event) => {
      applyPersistedValues(event.values);
      if (lastHydratedStore) {
        lastHydratedEpoch = getPluginSettingsCacheEpoch(lastHydratedStore, WORKERS_OBSERVABILITY_PLUGIN_ID);
      }
      lastHydratedAtMs = readCacheClockMs();
    },
    ...(documentContributions ? { documentContributions } : {}),

    onRequestStart(event: ServerRequestStartEvent): void {
      ensureState(event.telemetry.request, event.telemetry.metadata);
    },

    onError(event: ServerRequestErrorEvent): void {
      const state = ensureState(event.telemetry.request, event.telemetry.metadata);
      state.errorCode = sanitizeObservabilityErrorCode(event.errorCode);
    },

    onResponse(event: ServerRequestResponseEvent): void | Promise<void> {
      const finish = (): void | Promise<void> => {
        const { telemetry } = event;
        const state = ensureState(telemetry.request, telemetry.metadata);

        const endCustomMs = readCustomNowMs(options);
        const rawDurationMs =
          state.startedAtMs !== null && endCustomMs !== null
            ? Math.max(0, endCustomMs - state.startedAtMs)
            : Math.max(0, event.durationMs);
        const durationMs = roundDurationMs(rawDurationMs);

        const spansWithTotal: Partial<Record<ServerTimingSpanName, number>> = {};
        for (const spanName of ['d1', 'r2', 'bundle'] as const) {
          const value = telemetry.spans[spanName];
          if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
            spansWithTotal[spanName] = roundDurationMs(value);
          }
        }
        spansWithTotal.total = durationMs;

        if (includeRequestIdHeader) {
          telemetry.responseHeaders.set('x-request-id', state.requestId);
        }

        if (emitServerTiming && telemetry.isApiOrBundleRoute) {
          const headerValue = formatServerTimingHeader(spansWithTotal);
          if (headerValue) {
            telemetry.responseHeaders.set('server-timing', headerValue);
          }
        }

        const level = resolveLogLevel(event.status);
        if (LOG_LEVEL_SEVERITY[level] < LOG_LEVEL_SEVERITY[minLogLevel]) {
          return;
        }

        const errorCode = sanitizeObservabilityErrorCode(event.errorCode ?? state.errorCode);
        const record: WorkersObservabilityLogRecord = {
          event: 'http_request',
          timestamp: readTimestampIso(options),
          level,
          request_id: state.requestId,
          method: sanitizeMethod(telemetry.method),
          route: sanitizeRouteForLog(telemetry.route),
          status: event.status,
          duration_ms: durationMs,
          cache_status: telemetry.cacheStatus,
          bundle_revision: telemetry.bundleRevision,
          error_code: errorCode,
          spans_ms: spansWithTotal,
        };

        const sinkResult = sink(record);
        if (sinkResult && typeof (sinkResult as PromiseLike<void>).then === 'function') {
          if (event.waitUntil) {
            event.waitUntil(
              Promise.resolve(sinkResult).catch((error: unknown) => {
                try {
                  event.reportPluginError?.(WORKERS_OBSERVABILITY_PLUGIN_ID, error);
                } catch {
                  // Isolate reporter failures so telemetry never affects HTTP responses.
                }
              })
            );
            return;
          }
          return Promise.resolve(sinkResult);
        }
      };

      const store = event.ports?.pluginSettingsStore;
      if (store && !isSettingsCacheFresh(store)) {
        return hydrateSettings(store).then(finish);
      }
      return finish();
    },

    ...(securityEventHandler ? { onSecurityEvent: securityEventHandler } : {}),
  };
}
