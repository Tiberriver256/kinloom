/**
 * Resend Batch API sender for `kinloom-weekly-digest`.
 * Uses a single hardcoded HTTPS endpoint (`https://api.resend.com/emails/batch`)
 * with zero SSRF surface, deterministic `Idempotency-Key`, and exponential backoff.
 */

import { isValidBareEmailAddress, sanitizeDigestError } from './unsubscribeToken.js';

export const RESEND_BATCH_ENDPOINT = 'https://api.resend.com/emails/batch';
export const RESEND_MAX_BATCH_SIZE = 50;
const DEFAULT_RESEND_TIMEOUT_MS = 15_000;
const MAX_RESEND_ERROR_BODY_BYTES = 4_096;

function createResendTimeoutSignal(timeoutMs: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

async function readBoundedErrorBody(
  response: Response,
  maxBytes = MAX_RESEND_ERROR_BODY_BYTES
): Promise<string> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text().catch(() => '');
    return text.slice(0, maxBytes);
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let bytesRead = 0;
  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value && value.byteLength > 0) {
        const remaining = maxBytes - bytesRead;
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
        bytesRead += slice.byteLength;
        out += decoder.decode(slice, { stream: true });
        if (bytesRead >= maxBytes) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
    out += decoder.decode();
  } catch {
    return out;
  } finally {
    reader.releaseLock();
  }
  return out;
}

const PERMANENT_ERROR_PATTERNS = [
  /E_RECIPIENT_SUPPRESSED/i,
  /E_RECIPIENT_NOT_ALLOWED/i,
  /E_RECIPIENT_PLAN_RESTRICTED/i,
  /validation_error/i,
  /invalid_from_address/i,
  /bounce/i,
  /suppressed/i,
];

export interface ResendBatchEmailItem {
  readonly to: string;
  readonly from: string;
  readonly fromName?: string;
  readonly replyTo?: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface ResendBatchDeliveryOutcome {
  readonly email: string;
  readonly ok: boolean;
  readonly messageId?: string;
  readonly permanent?: boolean;
  readonly suppress?: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface SendResendBatchOptions {
  readonly apiKey: string;
  readonly runId: string;
  readonly chunkIndex: number;
  readonly items: readonly ResendBatchEmailItem[];
  readonly fetchImpl?: typeof fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  readonly timeoutMs?: number;
}

function formatFromHeader(from: string, fromName?: string): string {
  if (!isValidBareEmailAddress(from)) {
    throw new Error('Invalid bare from_email address');
  }
  const cleanName = fromName?.replace(/[\r\n<>"]/g, '').trim();
  return cleanName && cleanName.length > 0 ? `${cleanName} <${from}>` : from;
}

function isPermanentProviderError(
  status: number,
  bodyText: string
): { permanent: boolean; suppress: boolean } {
  if (status === 422) {
    return { permanent: true, suppress: true };
  }
  if (status === 400 || status === 401 || status === 403) {
    const suppress = PERMANENT_ERROR_PATTERNS.some((re) => re.test(bodyText));
    return { permanent: true, suppress };
  }
  if (PERMANENT_ERROR_PATTERNS.some((re) => re.test(bodyText))) {
    return { permanent: true, suppress: true };
  }
  return { permanent: false, suppress: false };
}

export async function sendResendEmailBatch(
  options: SendResendBatchOptions
): Promise<readonly ResendBatchDeliveryOutcome[]> {
  if (options.items.length === 0) {
    return [];
  }
  if (options.items.length > RESEND_MAX_BATCH_SIZE) {
    throw new Error(`Resend batch size ${options.items.length} exceeds limit of ${RESEND_MAX_BATCH_SIZE}`);
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const sleepFn = options.sleepImpl ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxRetries = options.maxRetries ?? 2;
  const timeoutMs = options.timeoutMs ?? DEFAULT_RESEND_TIMEOUT_MS;
  const idempotencyKey = `kinloom-digest-${options.runId}-chunk-${options.chunkIndex}`;

  const payload = options.items.map((item) => {
    if (!isValidBareEmailAddress(item.to)) {
      throw new Error('Invalid recipient email address');
    }
    const entry: Record<string, unknown> = {
      from: formatFromHeader(item.from, item.fromName),
      to: [item.to],
      subject: item.subject,
      html: item.html,
      text: item.text,
    };
    if (item.replyTo && isValidBareEmailAddress(item.replyTo)) {
      entry['reply_to'] = item.replyTo;
    }
    if (item.headers && Object.keys(item.headers).length > 0) {
      entry['headers'] = item.headers;
    }
    return entry;
  });

  let lastErrorCode = 'RESEND_NETWORK_ERROR';
  let lastErrorMessage = 'Resend batch request failed';
  let lastPermanent = false;
  let lastSuppress = false;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const signal = createResendTimeoutSignal(timeoutMs);
      const response = await fetchFn(RESEND_BATCH_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        ...(signal ? { signal } : {}),
      });

      if (response.ok) {
        const bodyText = await response.text();
        let parsed: { data?: Array<{ id?: string }> } = {};
        try {
          parsed = JSON.parse(bodyText) as { data?: Array<{ id?: string }> };
        } catch {
          parsed = {};
        }
        const ids = Array.isArray(parsed.data) ? parsed.data : [];
        return options.items.map((item, idx) => ({
          email: item.to,
          ok: true,
          ...(ids[idx]?.id ? { messageId: ids[idx]?.id } : {}),
        }));
      }

      const bodyText = await readBoundedErrorBody(response);
      const classified = isPermanentProviderError(response.status, bodyText);
      lastErrorCode = `RESEND_HTTP_${response.status}`;
      lastErrorMessage = sanitizeDigestError(bodyText || `HTTP ${response.status}`);
      lastPermanent = classified.permanent;
      lastSuppress = classified.suppress;

      if (classified.permanent || (response.status !== 429 && response.status < 500)) {
        break;
      }
    } catch (err) {
      lastErrorCode = 'RESEND_NETWORK_ERROR';
      lastErrorMessage = sanitizeDigestError(err);
      lastPermanent = false;
      lastSuppress = false;
    }

    if (attempt < maxRetries) {
      await sleepFn(250 * 2 ** attempt);
    }
  }

  return options.items.map((item) => ({
    email: item.to,
    ok: false,
    permanent: lastPermanent,
    suppress: lastSuppress,
    errorCode: lastErrorCode,
    errorMessage: lastErrorMessage,
  }));
}
