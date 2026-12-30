import type {
  WeeklyDigestCronStatus,
  WeeklyDigestDeliveryProvider,
  WeeklyDigestDiagnosticsData,
  WeeklyDigestPreviewData,
  WeeklyDigestRunStatus,
  WeeklyDigestRunSummary,
  WeeklyDigestRunTriggerKind,
  WeeklyDigestSendNowInput,
  WeeklyDigestSendNowResult,
  WeeklyDigestSendTestResult,
  WeeklyDigestSubscriptionState,
  WeeklyDigestSuppressionReason,
} from '../lib/weeklyDigestModel.js';
import { ApiClientError, parseErrorEnvelope, stripTrailingSlash } from './httpWiki/apiError.js';
import { resolvePluginRequestCredentials } from './pluginApiClient.js';

export type {
  WeeklyDigestRunStatus,
  WeeklyDigestRunSummary,
  WeeklyDigestRunTriggerKind,
  WeeklyDigestSendNowInput,
  WeeklyDigestSendNowResult,
  WeeklyDigestSendTestResult,
  WeeklyDigestSubscriptionState,
  WeeklyDigestSuppressionReason,
};

export interface WeeklyDigestRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface WeeklyDigestClient {
  getPreview(options?: WeeklyDigestRequestOptions): Promise<WeeklyDigestPreviewData | null>;
  sendTest(options?: WeeklyDigestRequestOptions): Promise<WeeklyDigestSendTestResult>;
  sendNow(
    input?: WeeklyDigestSendNowInput,
    options?: WeeklyDigestRequestOptions
  ): Promise<WeeklyDigestSendNowResult>;
  getRuns(options?: WeeklyDigestRequestOptions): Promise<readonly WeeklyDigestRunSummary[] | null>;
  getDiagnostics(options?: WeeklyDigestRequestOptions): Promise<WeeklyDigestDiagnosticsData | null>;
  getSubscription(options?: WeeklyDigestRequestOptions): Promise<WeeklyDigestSubscriptionState | null>;
  setSubscription(
    input: {
      readonly subscribed: boolean;
      readonly consentSource?: 'self_opt_in' | 'onboarding' | undefined;
    },
    options?: WeeklyDigestRequestOptions
  ): Promise<WeeklyDigestSubscriptionState>;
}

export interface HttpWeeklyDigestClientOptions {
  readonly apiBaseUrl?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly credentials?: RequestCredentials | undefined;
}

const VALID_PROVIDERS = new Set<WeeklyDigestDeliveryProvider>(['resend', 'cloudflare_email']);
const VALID_CRON_STATUSES = new Set<WeeklyDigestCronStatus>(['active', 'awaiting_first_tick']);
const VALID_TRIGGER_KINDS = new Set<WeeklyDigestRunTriggerKind>(['scheduled', 'manual', 'manual_force']);
const VALID_RUN_STATUSES = new Set<WeeklyDigestRunStatus>([
  'running',
  'sent',
  'partial',
  'partial_complete',
  'skipped_empty',
  'failed',
]);
const VALID_SUPPRESSION_REASONS = new Set<WeeklyDigestSuppressionReason>([
  'hard_bounce',
  'complaint',
  'provider_suppressed',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(obj: Record<string, unknown>, key: string, fallback = ''): string {
  return typeof obj[key] === 'string' ? obj[key] : fallback;
}

function readNullableString(obj: Record<string, unknown>, key: string): string | null {
  return typeof obj[key] === 'string' ? obj[key] : null;
}

function readNumber(obj: Record<string, unknown>, key: string, fallback = 0): number {
  const value = obj[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parsePreviewResponse(raw: unknown): WeeklyDigestPreviewData {
  if (!isRecord(raw) || typeof raw['subject'] !== 'string' || typeof raw['html'] !== 'string') {
    throw new Error('Missing subject or html in weekly digest preview payload');
  }
  const excludedPrivacy = readNumber(raw, 'excluded_privacy_count', -1);
  const heldUnreviewed = readNumber(raw, 'held_unreviewed_count', -1);
  const duplicateWarn = readNumber(raw, 'duplicate_warning_count', -1);
  return {
    subject: raw['subject'],
    html: raw['html'],
    text: readString(raw, 'text'),
    html_bytes: readNumber(raw, 'html_bytes', raw['html'].length),
    trimmed_count: readNumber(raw, 'trimmed_count', 0),
    ...(excludedPrivacy >= 0 ? { excluded_privacy_count: excludedPrivacy } : {}),
    ...(heldUnreviewed >= 0 ? { held_unreviewed_count: heldUnreviewed } : {}),
    ...(duplicateWarn >= 0 ? { duplicate_warning_count: duplicateWarn } : {}),
  };
}

function parseDiagnosticsResponse(raw: unknown): WeeklyDigestDiagnosticsData {
  if (!isRecord(raw)) {
    throw new Error('Expected object in weekly digest diagnostics payload');
  }
  const providerRaw = readString(raw, 'delivery_provider', 'resend');
  const delivery_provider: WeeklyDigestDeliveryProvider = VALID_PROVIDERS.has(
    providerRaw as WeeklyDigestDeliveryProvider
  )
    ? (providerRaw as WeeklyDigestDeliveryProvider)
    : 'resend';
  const cronRaw = readString(raw, 'cron_status', 'awaiting_first_tick');
  const cron_status: WeeklyDigestCronStatus = VALID_CRON_STATUSES.has(cronRaw as WeeklyDigestCronStatus)
    ? (cronRaw as WeeklyDigestCronStatus)
    : 'awaiting_first_tick';
  const warnings = Array.isArray(raw['warnings'])
    ? raw['warnings'].filter((w): w is string => typeof w === 'string')
    : [];
  return {
    enabled: Boolean(raw['enabled']),
    delivery_provider,
    subscriber_count: readNumber(raw, 'subscriber_count', 0),
    cron_status,
    warnings,
  };
}

function parseRunRow(raw: unknown): WeeklyDigestRunSummary | null {
  if (!isRecord(raw) || typeof raw['run_id'] !== 'string') {
    return null;
  }
  const triggerRaw = readString(raw, 'trigger_kind', 'scheduled');
  const trigger_kind: WeeklyDigestRunTriggerKind = VALID_TRIGGER_KINDS.has(
    triggerRaw as WeeklyDigestRunTriggerKind
  )
    ? (triggerRaw as WeeklyDigestRunTriggerKind)
    : 'scheduled';
  const statusRaw = readString(raw, 'status', 'sent');
  const status: WeeklyDigestRunStatus = VALID_RUN_STATUSES.has(statusRaw as WeeklyDigestRunStatus)
    ? (statusRaw as WeeklyDigestRunStatus)
    : 'sent';
  return {
    run_id: raw['run_id'],
    week_key: readString(raw, 'week_key'),
    trigger_kind,
    triggered_by: readNullableString(raw, 'triggered_by'),
    window_start: readString(raw, 'window_start'),
    window_end: readString(raw, 'window_end'),
    status,
    batch_count: readNumber(raw, 'batch_count', 0),
    recipient_count: readNumber(raw, 'recipient_count', 0),
    sent_count: readNumber(raw, 'sent_count', 0),
    failed_count: readNumber(raw, 'failed_count', 0),
    subject: readString(raw, 'subject'),
    error_summary: readNullableString(raw, 'error_summary'),
    started_at: readString(raw, 'started_at'),
    completed_at: readNullableString(raw, 'completed_at'),
  };
}

function parseRunsResponse(raw: unknown): readonly WeeklyDigestRunSummary[] {
  if (!isRecord(raw) || !Array.isArray(raw['runs'])) {
    throw new Error('Expected runs array in weekly digest runs payload');
  }
  const parsed: WeeklyDigestRunSummary[] = [];
  for (const item of raw['runs']) {
    const row = parseRunRow(item);
    if (row) {
      parsed.push(row);
    }
  }
  return parsed;
}

function parseSubscriptionResponse(raw: unknown, defaultEnabled = true): WeeklyDigestSubscriptionState {
  if (!isRecord(raw)) {
    throw new Error('Expected object in weekly digest subscription payload');
  }
  const reasonRaw = readNullableString(raw, 'suppression_reason');
  const suppression_reason: WeeklyDigestSuppressionReason | null =
    reasonRaw && VALID_SUPPRESSION_REASONS.has(reasonRaw as WeeklyDigestSuppressionReason)
      ? (reasonRaw as WeeklyDigestSuppressionReason)
      : null;
  return {
    enabled: typeof raw['enabled'] === 'boolean' ? raw['enabled'] : defaultEnabled,
    email: readString(raw, 'email'),
    subscribed: Boolean(raw['subscribed']),
    suppressed: Boolean(raw['suppressed']),
    suppression_reason,
  };
}

function readOutcomeMessage(raw: Record<string, unknown>): string | null {
  const rawOutcome = raw['outcome'];
  if (typeof rawOutcome === 'string' && rawOutcome.trim().length > 0) {
    return rawOutcome.trim();
  }
  if (isRecord(rawOutcome)) {
    const errMsg = readNullableString(rawOutcome, 'errorMessage');
    if (errMsg && errMsg.trim().length > 0) {
      return errMsg.trim();
    }
    const errCode = readNullableString(rawOutcome, 'errorCode');
    if (errCode && errCode.trim().length > 0) {
      return errCode.trim();
    }
  }
  const topErr = readNullableString(raw, 'errorMessage') ?? readNullableString(raw, 'error');
  return topErr && topErr.trim().length > 0 ? topErr.trim() : null;
}

function parseSendTestResponse(raw: unknown): WeeklyDigestSendTestResult {
  if (!isRecord(raw)) {
    throw new Error('Expected object in weekly digest send-test payload');
  }
  const messageId = readNullableString(raw, 'messageId');
  const outcome = readOutcomeMessage(raw);
  return {
    ok: Boolean(raw['ok']),
    to: readString(raw, 'to'),
    ...(messageId !== null ? { messageId } : {}),
    ...(outcome !== null ? { outcome } : {}),
  };
}

function parseSendNowResponse(raw: unknown): WeeklyDigestSendNowResult {
  if (!isRecord(raw)) {
    throw new Error('Expected object in weekly digest send-now payload');
  }
  const runId = typeof raw['run_id'] === 'string' ? raw['run_id'] : undefined;
  const sentCount = typeof raw['sent_count'] === 'number' ? raw['sent_count'] : undefined;
  const failedCount = typeof raw['failed_count'] === 'number' ? raw['failed_count'] : undefined;
  return {
    ...(runId !== undefined ? { run_id: runId } : {}),
    status: readString(raw, 'status', 'sent'),
    ...(sentCount !== undefined ? { sent_count: sentCount } : {}),
    ...(failedCount !== undefined ? { failed_count: failedCount } : {}),
    recipient_count: readNumber(raw, 'recipient_count', 0),
  };
}

/**
 * HTTP transport adapter for the `kinloom-weekly-digest` server plugin endpoints.
 * Keeps all `/api/plugins/weekly-digest/*` network I/O isolated inside `packages/ui/src/adapters/`.
 */
export function createHttpWeeklyDigestClient(
  options: HttpWeeklyDigestClientOptions = {}
): WeeklyDigestClient {
  const apiBase = stripTrailingSlash(options.apiBaseUrl ?? '');
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  const credentials = resolvePluginRequestCredentials(apiBase, options.credentials);

  const apiUrl = (path: string): string => `${apiBase}${path}`;

  async function fetchJson<T>(
    path: string,
    parse: (raw: unknown) => T,
    init?: Omit<RequestInit, 'credentials'> & { readonly nullOn404?: boolean }
  ): Promise<T | null> {
    const { nullOn404, ...reqInit } = init ?? {};
    const headers = new Headers(reqInit.headers);
    if (!headers.has('accept')) {
      headers.set('accept', 'application/json');
    }
    const res = await fetchImpl(apiUrl(path), {
      ...reqInit,
      credentials,
      headers,
    });
    if (nullOn404 && res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw await parseErrorEnvelope(res);
    }
    let raw: unknown;
    try {
      raw = await res.json();
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid JSON response from ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    try {
      return parse(raw);
    } catch (err) {
      throw new ApiClientError(
        res.status,
        'INVALID_API_RESPONSE',
        `Invalid payload from ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    getPreview(reqOptions?: WeeklyDigestRequestOptions): Promise<WeeklyDigestPreviewData | null> {
      return fetchJson('/api/plugins/weekly-digest/preview', parsePreviewResponse, {
        nullOn404: true,
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },

    async sendTest(reqOptions?: WeeklyDigestRequestOptions): Promise<WeeklyDigestSendTestResult> {
      const result = await fetchJson('/api/plugins/weekly-digest/send-test', parseSendTestResponse, {
        method: 'POST',
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (!result) {
        throw new ApiClientError(404, 'NOT_FOUND', 'Weekly digest test endpoint is unavailable.');
      }
      return result;
    },

    async sendNow(
      input: WeeklyDigestSendNowInput = {},
      reqOptions?: WeeklyDigestRequestOptions
    ): Promise<WeeklyDigestSendNowResult> {
      const result = await fetchJson('/api/plugins/weekly-digest/send-now', parseSendNowResponse, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          force: Boolean(input.force),
          confirm_force: Boolean(input.confirmForce),
        }),
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
      if (!result) {
        throw new ApiClientError(404, 'NOT_FOUND', 'Weekly digest send endpoint is unavailable.');
      }
      return result;
    },

    getRuns(reqOptions?: WeeklyDigestRequestOptions): Promise<readonly WeeklyDigestRunSummary[] | null> {
      return fetchJson('/api/plugins/weekly-digest/runs', parseRunsResponse, {
        nullOn404: true,
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },

    getDiagnostics(reqOptions?: WeeklyDigestRequestOptions): Promise<WeeklyDigestDiagnosticsData | null> {
      return fetchJson('/api/plugins/weekly-digest/diagnostics', parseDiagnosticsResponse, {
        nullOn404: true,
        ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
      });
    },

    getSubscription(reqOptions?: WeeklyDigestRequestOptions): Promise<WeeklyDigestSubscriptionState | null> {
      return fetchJson(
        '/api/plugins/weekly-digest/subscription',
        (raw) => parseSubscriptionResponse(raw, true),
        {
          nullOn404: true,
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
    },

    async setSubscription(
      input: {
        readonly subscribed: boolean;
        readonly consentSource?: 'self_opt_in' | 'onboarding' | undefined;
      },
      reqOptions?: WeeklyDigestRequestOptions
    ): Promise<WeeklyDigestSubscriptionState> {
      const result = await fetchJson(
        '/api/plugins/weekly-digest/subscription',
        (raw) => parseSubscriptionResponse(raw, true),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            subscribed: input.subscribed,
            consent_source: input.consentSource ?? 'self_opt_in',
          }),
          ...(reqOptions?.signal ? { signal: reqOptions.signal } : {}),
        }
      );
      if (!result) {
        throw new ApiClientError(404, 'NOT_FOUND', 'Weekly digest subscription endpoint is unavailable.');
      }
      return result;
    },
  };
}
