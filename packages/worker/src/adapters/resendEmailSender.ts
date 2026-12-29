import type { EmailSender, TransactionalEmailMessage } from '@kinloom/core';
import { KinloomHttpError } from '@kinloom/server';
import type { SendEmailAddress, SendEmailMessageBuilder } from '../types.js';
import {
  buildMagicLinkEmailMessage,
  buildTransactionalEmailMessage,
  DEFAULT_EMAIL_FROM,
  sanitizeHeaderValue,
} from './cloudflareEmailSender.js';

/** Hardcoded Resend single-email API endpoint (prevents SSRF). */
export const RESEND_EMAILS_ENDPOINT = 'https://api.resend.com/emails';

const DEFAULT_RESEND_TIMEOUT_MS = 15_000;

const RESEND_RECIPIENT_REJECTION_PATTERNS = [
  /only send testing emails/i,
  /not_allowed/i,
  /suppressed/i,
  /recipient.*not.*allowed/i,
  /domain is not verified/i,
];

const MAX_LOGGED_ERROR_CHARS = 300;
const MAX_ERROR_RESPONSE_BYTES = 4096;
const MAX_OK_RESPONSE_BYTES = 16_384;

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let out = '';
  let bytesRead = 0;
  let canceled = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      const remaining = maxBytes - bytesRead;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          out += decoder.decode(value.subarray(0, remaining), { stream: true });
          bytesRead += remaining;
        }
        canceled = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      out += decoder.decode(value, { stream: true });
      bytesRead += value.byteLength;
      if (bytesRead >= maxBytes) {
        canceled = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    out += decoder.decode();
    return out;
  } catch (err) {
    if (!canceled) {
      await reader.cancel().catch(() => undefined);
    }
    throw err;
  } finally {
    reader.releaseLock();
  }
}

export interface ResendEmailSenderOptions {
  readonly apiKey: string;
  readonly fromEmail?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

function formatResendFrom(from: string | SendEmailAddress): string {
  if (typeof from === 'string') {
    return from;
  }
  const cleanName = sanitizeHeaderValue(from.name).replace(/[<>"]/g, '').trim();
  return cleanName ? `${cleanName} <${from.email}>` : from.email;
}

function formatResendRecipientList(to: SendEmailMessageBuilder['to']): readonly string[] {
  const entries = Array.isArray(to) ? to : [to];
  return entries.map((entry) => (typeof entry === 'string' ? entry : entry.email));
}

function formatResendReplyTo(replyTo: SendEmailMessageBuilder['replyTo']): string | undefined {
  if (!replyTo) {
    return undefined;
  }
  return typeof replyTo === 'string' ? replyTo : replyTo.email;
}

function redactResendErrorDetail(raw: string, secrets: readonly string[]): string {
  let redacted = raw;
  for (const secret of secrets) {
    if (secret) {
      redacted = redacted.split(secret).join('[redacted]');
    }
  }
  redacted = redacted.replace(/\bre_[A-Za-z0-9_]{8,}\b/g, '[redacted]');
  redacted = redacted.replace(/\binv_[A-Za-z0-9_-]{6,}\b/g, '[redacted]');
  redacted = sanitizeHeaderValue(redacted);
  if (redacted.length > MAX_LOGGED_ERROR_CHARS) {
    return `${redacted.slice(0, MAX_LOGGED_ERROR_CHARS)}...`;
  }
  return redacted;
}

function isRecipientOrTestingRestriction(status: number, bodyText: string): boolean {
  if (status !== 403 && status !== 422) {
    return false;
  }
  return RESEND_RECIPIENT_REJECTION_PATTERNS.some((pattern) => pattern.test(bodyText));
}

function readResendMessageId(bodyText: string): string | undefined {
  try {
    const parsed = JSON.parse(bodyText) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id.length > 0 ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Built-in Resend HTTP API implementation of EmailSender for Cloudflare Workers.
 * Uses native Web Fetch against the hardcoded `https://api.resend.com/emails` endpoint
 * with zero Node-only dependencies so it works out of the box on Workers Free and Paid.
 */
export class ResendEmailSender implements EmailSender {
  readonly adapterKind = 'resend';
  readonly configured: boolean;
  private readonly apiKey: string;
  private readonly fromEmail: string;
  private readonly fetchImpl?: typeof fetch | undefined;
  private readonly timeoutMs: number;

  constructor(options: ResendEmailSenderOptions) {
    this.apiKey = options.apiKey.trim();
    this.configured = this.apiKey.length > 0;
    this.fromEmail = sanitizeHeaderValue(options.fromEmail ?? DEFAULT_EMAIL_FROM) || DEFAULT_EMAIL_FROM;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs =
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_RESEND_TIMEOUT_MS;
  }

  private async postEmail(params: {
    readonly message: SendEmailMessageBuilder;
    readonly idempotencyKey?: string | undefined;
    readonly secretsToRedact: readonly string[];
    readonly recipientErrorMessage: string;
    readonly deliveryErrorMessage: string;
  }): Promise<{ messageId?: string }> {
    if (!this.configured) {
      throw new KinloomHttpError(
        503,
        'EMAIL_SENDER_UNCONFIGURED',
        'Magic-link email delivery is not configured for this archive.'
      );
    }

    const payload: Record<string, unknown> = {
      from: formatResendFrom(params.message.from),
      to: formatResendRecipientList(params.message.to),
      subject: params.message.subject,
      ...(params.message.html !== undefined ? { html: params.message.html } : {}),
      ...(params.message.text !== undefined ? { text: params.message.text } : {}),
    };

    const replyTo = formatResendReplyTo(params.message.replyTo);
    if (replyTo) {
      payload['reply_to'] = replyTo;
    }
    if (params.message.headers && Object.keys(params.message.headers).length > 0) {
      payload['headers'] = params.message.headers;
    }

    const requestHeaders: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
    };
    const sanitizedIdempotencyKey = params.idempotencyKey ? sanitizeHeaderValue(params.idempotencyKey) : '';
    if (sanitizedIdempotencyKey) {
      requestHeaders['Idempotency-Key'] = sanitizedIdempotencyKey;
    }

    const timeoutSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(this.timeoutMs)
        : undefined;
    const customFetch = this.fetchImpl;

    let response: Response;
    try {
      const requestInit: RequestInit = {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(payload),
        ...(timeoutSignal !== undefined ? { signal: timeoutSignal } : {}),
      };
      response = customFetch
        ? await customFetch(RESEND_EMAILS_ENDPOINT, requestInit)
        : await globalThis.fetch(RESEND_EMAILS_ENDPOINT, requestInit);
    } catch (error) {
      if (error instanceof KinloomHttpError) {
        throw error;
      }
      const raw = error instanceof Error ? error.message : String(error);
      const detail = redactResendErrorDetail(raw, [this.apiKey, ...params.secretsToRedact]);
      console.error(`[kinloom/worker] Resend API request failed: ${detail}`);
      throw new KinloomHttpError(502, 'EMAIL_DELIVERY_FAILED', params.deliveryErrorMessage);
    }

    let bodyText: string;
    try {
      bodyText = await readBoundedResponseText(
        response,
        response.ok ? MAX_OK_RESPONSE_BYTES : MAX_ERROR_RESPONSE_BYTES
      );
    } catch (error) {
      if (error instanceof KinloomHttpError) {
        throw error;
      }
      const raw = error instanceof Error ? error.message : String(error);
      const detail = redactResendErrorDetail(raw, [this.apiKey, ...params.secretsToRedact]);
      console.error(`[kinloom/worker] Resend API response read failed: ${detail}`);
      throw new KinloomHttpError(502, 'EMAIL_DELIVERY_FAILED', params.deliveryErrorMessage);
    }

    if (response.ok) {
      const messageId = readResendMessageId(bodyText);
      return messageId ? { messageId } : {};
    }

    const detail = redactResendErrorDetail(bodyText || `HTTP ${response.status}`, [
      this.apiKey,
      ...params.secretsToRedact,
    ]);
    console.error(`[kinloom/worker] Resend API delivery failed (HTTP ${response.status}): ${detail}`);

    if (isRecipientOrTestingRestriction(response.status, bodyText)) {
      throw new KinloomHttpError(502, 'EMAIL_RECIPIENT_NOT_ALLOWED', params.recipientErrorMessage);
    }

    throw new KinloomHttpError(502, 'EMAIL_DELIVERY_FAILED', params.deliveryErrorMessage);
  }

  async sendMagicLink(params: {
    toEmail: string;
    siteTitle: string;
    magicLinkUrl: string;
    expiresMinutes: number;
  }): Promise<void> {
    const message = buildMagicLinkEmailMessage({
      fromEmail: this.fromEmail,
      toEmail: params.toEmail,
      siteTitle: params.siteTitle,
      magicLinkUrl: params.magicLinkUrl,
      expiresMinutes: params.expiresMinutes,
    });

    await this.postEmail({
      message,
      secretsToRedact: [params.magicLinkUrl, params.toEmail],
      recipientErrorMessage:
        'This archive cannot send sign-in email to that address yet. Ask the archive owner for help.',
      deliveryErrorMessage: 'Unable to send sign-in email right now. Please try again later.',
    });
  }

  async sendEmail(message: TransactionalEmailMessage): Promise<{ messageId?: string }> {
    const payload = buildTransactionalEmailMessage({
      ...message,
      from: sanitizeHeaderValue(message.from) || this.fromEmail,
    });

    return this.postEmail({
      message: payload,
      idempotencyKey: message.idempotencyKey,
      secretsToRedact: [message.to],
      recipientErrorMessage: 'This archive cannot send email to that address.',
      deliveryErrorMessage: 'Unable to send email right now. Please try again later.',
    });
  }
}
