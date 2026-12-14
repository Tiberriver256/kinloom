import type { Clock, EmailSender, TransactionalEmailMessage } from '@kinloom/core';
import { KinloomHttpError, randomBase64Url } from '@kinloom/server';
import type { SendEmailBinding, SendEmailMessageBuilder } from '../types.js';

export const DEFAULT_EMAIL_FROM = 'noreply@kinloom.org';

const TEXT_ENCODER = new TextEncoder();
// RFC 2047 §2 caps each encoded-word at 75 chars: "=?UTF-8?B?" (10) + base64(<=45 bytes = 60 chars) + "?=" (2) = 72 <= 75.
const MAX_RFC2047_CHUNK_BYTES = 45;

export interface CloudflareEmailSenderOptions {
  binding?: SendEmailBinding | undefined;
  fromEmail?: string | undefined;
  clock?: Clock;
}

export function sanitizeHeaderValue(value: string): string {
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
    }
    out += value[i];
  }
  return out.trim();
}

function base64EncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function hasNonAsciiPrintable(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return true;
    }
  }
  return false;
}

/**
 * Encodes a header value using RFC 2047 Base64 (`=?UTF-8?B?...?=`) when it contains
 * non-ASCII characters, splitting safely on Unicode codepoint boundaries so each
 * encoded-word stays within the 75-character RFC 2047 limit. Pure printable ASCII
 * strings are sanitized and returned unchanged.
 */
export function encodeRfc2047Base64(value: string): string {
  const sanitized = sanitizeHeaderValue(value);
  if (!sanitized || !hasNonAsciiPrintable(sanitized)) {
    return sanitized;
  }

  const encodedWords: string[] = [];
  let chunkBytes: number[] = [];

  for (const ch of sanitized) {
    const charBytes = TEXT_ENCODER.encode(ch);
    if (chunkBytes.length > 0 && chunkBytes.length + charBytes.length > MAX_RFC2047_CHUNK_BYTES) {
      encodedWords.push(`=?UTF-8?B?${base64EncodeBytes(new Uint8Array(chunkBytes))}?=`);
      chunkBytes = [];
    }
    for (const byte of charBytes) {
      chunkBytes.push(byte);
    }
  }

  if (chunkBytes.length > 0) {
    encodedWords.push(`=?UTF-8?B?${base64EncodeBytes(new Uint8Array(chunkBytes))}?=`);
  }

  return encodedWords.join(' ');
}

function sanitizeCustomHeaders(
  headers: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  if (!headers) {
    return undefined;
  }
  const sanitized: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = sanitizeHeaderValue(rawKey);
    const val = sanitizeHeaderValue(rawValue);
    if (!key || !val || /[\s:]/.test(key)) {
      continue;
    }
    sanitized[key] = encodeRfc2047Base64(val);
    count += 1;
  }
  return count > 0 ? sanitized : undefined;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractDomain(email: string): string {
  const atIdx = email.lastIndexOf('@');
  if (atIdx === -1) {
    return 'kinloom.org';
  }
  const domain = email.slice(atIdx + 1).trim();
  return domain || 'kinloom.org';
}

function renderMagicLinkCtaHtml(safeUrl: string, safeTitle: string): string {
  const label = `Sign in to ${safeTitle}`;
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:8px 0 24px 0;">',
    '<tr>',
    '<td align="center" style="padding:0;">',
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeUrl}" style="height:48px;v-text-anchor:middle;width:300px;" arcsize="10%" strokecolor="#1B2A41" fillcolor="#1B2A41"><w:anchorlock/><center style="color:#FCF9F2;font-family:Arial,sans-serif;font-size:16px;font-weight:bold;">${label}</center></v:roundrect><![endif]-->`,
    '<!--[if !mso]><!-->',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">',
    '<tr>',
    '<td class="kl-cta-cell" align="center" bgcolor="#1B2A41" style="background-color:#1B2A41;border-radius:6px;">',
    `<a class="kl-cta" href="${safeUrl}" style="display:inline-block;min-height:48px;line-height:48px;padding:0 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;color:#FCF9F2;background-color:#1B2A41;text-decoration:none;border-radius:6px;mso-line-height-rule:exactly;">${label}</a>`,
    '</td>',
    '</tr>',
    '</table>',
    '<!--<![endif]-->',
    '</td>',
    '</tr>',
    '</table>',
  ].join('');
}

function renderMagicLinkEmailHtml(params: {
  readonly safeTitle: string;
  readonly safeUrl: string;
  readonly expiresMinutes: number;
}): string {
  const { safeTitle, safeUrl, expiresMinutes } = params;
  const preheader = `Your one-time sign-in link for ${safeTitle} (valid for ${expiresMinutes} minutes).`;
  const styles = [
    ':root{color-scheme:light dark;supported-color-schemes:light dark;}',
    'body,table,td,p,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;}',
    'a[x-apple-data-detectors]{color:inherit !important;text-decoration:none !important;font-size:inherit !important;font-family:inherit !important;font-weight:inherit !important;line-height:inherit !important;}',
    '.kl-link{color:#1D4E89;text-decoration:underline;}',
    '@media (prefers-color-scheme: dark){',
    '.kl-canvas{background-color:#171614 !important;color:#E4DDD0 !important;}',
    '.kl-card{background-color:#1F1D1A !important;color:#E4DDD0 !important;border-color:#3A3630 !important;}',
    '.kl-heading,.kl-ink{color:#E4DDD0 !important;}',
    '.kl-muted{color:#D7CEC0 !important;}',
    '.kl-divider{border-color:#3A3630 !important;}',
    '.kl-note{background-color:#2A2723 !important;color:#E4DDD0 !important;border-color:#3A3630 !important;}',
    '.kl-link{color:#F6D191 !important;}',
    '.kl-cta,.kl-cta-cell{background-color:#F6D191 !important;color:#171614 !important;border-color:#F6D191 !important;}',
    '}',
    '[data-ogsb] .kl-canvas{background-color:#171614 !important;}',
    '[data-ogsb] .kl-card{background-color:#1F1D1A !important;border-color:#3A3630 !important;}',
    '[data-ogsb] .kl-note{background-color:#2A2723 !important;border-color:#3A3630 !important;}',
    '[data-ogsb] .kl-cta,[data-ogsb] .kl-cta-cell{background-color:#F6D191 !important;}',
    '[data-ogsc] .kl-canvas,[data-ogsc] .kl-card,[data-ogsc] .kl-heading,[data-ogsc] .kl-ink,[data-ogsc] .kl-note{color:#E4DDD0 !important;}',
    '[data-ogsc] .kl-muted{color:#D7CEC0 !important;}',
    '[data-ogsc] .kl-link{color:#F6D191 !important;}',
    '[data-ogsc] .kl-cta{color:#171614 !important;}',
  ].join('');

  return [
    '<!DOCTYPE html>',
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta http-equiv="X-UA-Compatible" content="IE=edge">',
    '<meta name="x-apple-disable-message-reformatting">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<title>Sign in to ${safeTitle}</title>`,
    '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->',
    `<style>${styles}</style>`,
    '</head>',
    '<body class="kl-canvas" style="margin:0;padding:0;background-color:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;-webkit-text-size-adjust:100%;">',
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:14px;line-height:1.4;color:#F5EFE2;">${preheader}</div>`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-canvas" style="width:100%;border-collapse:collapse;background-color:#F5EFE2;">',
    '<tr>',
    '<td align="center" style="padding:24px 12px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="580" class="kl-card" style="width:100%;max-width:580px;border-collapse:collapse;background-color:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px;">',
    '<tr>',
    '<td style="padding:32px 28px 24px 28px;">',
    '<p class="kl-muted" style="margin:0 0 12px 0;font-size:12px;line-height:1.4;letter-spacing:0.1em;text-transform:uppercase;font-weight:600;color:#4E4A42;">Private Family Archive</p>',
    `<h1 class="kl-heading" style="margin:0 0 14px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">Sign in to ${safeTitle}</h1>`,
    '<p class="kl-ink" style="margin:0 0 22px 0;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Open your one-time sign-in link below, then select Continue on the confirmation page to enter your private family archive. No password is needed.</p>',
    renderMagicLinkCtaHtml(safeUrl, safeTitle),
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 20px 0;">',
    '<tr>',
    `<td class="kl-note" style="padding:14px 16px;background-color:#F5EFE2;border:1px solid #EAE1CE;border-radius:6px;font-size:14px;line-height:1.6;mso-line-height-rule:exactly;color:#23272E;">This link expires in ${expiresMinutes} minutes and can only be used once.</td>`,
    '</tr>',
    '</table>',
    `<p class="kl-muted" style="margin:0;font-size:13px;line-height:1.6;mso-line-height-rule:exactly;color:#4E4A42;word-break:break-all;">Or copy and paste this link into your browser:<br><a class="kl-link" href="${safeUrl}" style="color:#1D4E89;text-decoration:underline;word-break:break-all;">${safeUrl}</a></p>`,
    '</td>',
    '</tr>',
    '<tr>',
    '<td class="kl-divider" style="padding:20px 28px 24px 28px;border-top:1px solid #EAE1CE;font-size:13px;line-height:1.6;mso-line-height-rule:exactly;color:#4E4A42;">',
    '<p class="kl-muted" style="margin:0 0 6px 0;font-size:13px;line-height:1.6;color:#4E4A42;">If you did not request this sign-in email, you can safely ignore it.</p>',
    `<p class="kl-muted" style="margin:0;font-size:13px;line-height:1.6;color:#4E4A42;">${safeTitle} &middot; Kinloom Private Family Archive</p>`,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');
}

export function buildMagicLinkEmailMessage(params: {
  fromEmail: string;
  toEmail: string;
  siteTitle: string;
  magicLinkUrl: string;
  expiresMinutes: number;
}): SendEmailMessageBuilder {
  const from = sanitizeHeaderValue(params.fromEmail);
  const to = sanitizeHeaderValue(params.toEmail);
  const siteTitle = sanitizeHeaderValue(params.siteTitle) || 'Kinloom';
  const encodedFromName = encodeRfc2047Base64(siteTitle);
  const subject = encodeRfc2047Base64(`Sign in to ${siteTitle}`);

  const text = [
    `Sign in to ${siteTitle}`,
    '',
    'Open this one-time link, then select Continue on the confirmation page to sign in:',
    params.magicLinkUrl,
    '',
    `This link expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'If you did not request this email, you can ignore it.',
  ].join('\n');

  const safeTitle = escapeHtml(siteTitle);
  const safeUrl = escapeHtml(params.magicLinkUrl);
  const html = renderMagicLinkEmailHtml({
    safeTitle,
    safeUrl,
    expiresMinutes: params.expiresMinutes,
  });

  return {
    from: { email: from, name: encodedFromName },
    to,
    subject,
    text,
    html,
    headers: {
      'Auto-Submitted': 'auto-generated',
    },
  };
}

export function buildTransactionalEmailMessage(message: TransactionalEmailMessage): SendEmailMessageBuilder {
  const fromEmail = sanitizeHeaderValue(message.from);
  const fromName = message.fromName ? encodeRfc2047Base64(message.fromName) : '';
  const to = sanitizeHeaderValue(message.to);
  const subject = encodeRfc2047Base64(message.subject);
  const replyTo = message.replyTo ? sanitizeHeaderValue(message.replyTo) : '';
  const headers = sanitizeCustomHeaders(message.headers);

  return {
    from: fromName ? { email: fromEmail, name: fromName } : fromEmail,
    to,
    subject,
    text: message.text,
    html: message.html,
    ...(replyTo ? { replyTo } : {}),
    ...(headers ? { headers } : {}),
  };
}

export function buildMagicLinkMimeMessage(params: {
  fromEmail: string;
  toEmail: string;
  siteTitle: string;
  magicLinkUrl: string;
  expiresMinutes: number;
  now?: Date;
}): string {
  const from = sanitizeHeaderValue(params.fromEmail);
  const to = sanitizeHeaderValue(params.toEmail);
  const siteTitle = sanitizeHeaderValue(params.siteTitle) || 'Kinloom';
  const encodedFromName = encodeRfc2047Base64(siteTitle);
  const encodedSubject = encodeRfc2047Base64(`Sign in to ${siteTitle}`);
  const dateHeader = (params.now ?? new Date()).toUTCString();
  const messageId = `<kinloom-${randomBase64Url(12)}@${extractDomain(from)}>`;

  const bodyLines = [
    `Sign in to ${siteTitle}`,
    '',
    'Open this one-time link, then select Continue on the confirmation page to sign in:',
    params.magicLinkUrl,
    '',
    `This link expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'If you did not request this email, you can ignore it.',
  ];

  const headers = [
    `From: ${encodedFromName} <${from}>`,
    `To: ${to}`,
    `Subject: ${encodedSubject}`,
    `Date: ${dateHeader}`,
    `Message-ID: ${messageId}`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
  ];

  return `${headers.join('\r\n')}\r\n\r\n${bodyLines.join('\r\n')}\r\n`;
}

function formatDeliveryErrorDetail(error: unknown, secretToRedact: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  return secretToRedact ? raw.split(secretToRedact).join('[redacted]') : raw;
}

// Cloudflare Email Service rejects these recipients before delivery. On the Workers Free plan,
// E_RECIPIENT_PLAN_RESTRICTED means only verified destination addresses can receive mail.
const RECIPIENT_REJECTION_CODES = new Set([
  'E_RECIPIENT_PLAN_RESTRICTED',
  'E_RECIPIENT_NOT_ALLOWED',
  'E_RECIPIENT_SUPPRESSED',
]);

function readErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null;
  }
  const code = (error as { code: unknown }).code;
  return typeof code === 'string' && code ? code : null;
}

function readMessageId(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null || !('messageId' in result)) {
    return undefined;
  }
  const id = (result as { messageId: unknown }).messageId;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/**
 * Cloudflare SEND_EMAIL binding implementation of EmailSender.
 * Uses Cloudflare Email Service's native structured EmailMessageBuilder payload.
 */
export class CloudflareEmailSender implements EmailSender {
  readonly adapterKind = 'cloudflare-email';
  readonly configured: boolean;
  private readonly binding?: SendEmailBinding | undefined;
  private readonly fromEmail: string;

  constructor(options: CloudflareEmailSenderOptions = {}) {
    this.binding = options.binding;
    this.configured = Boolean(options.binding);
    this.fromEmail = sanitizeHeaderValue(options.fromEmail ?? DEFAULT_EMAIL_FROM);
  }

  async sendMagicLink(params: {
    toEmail: string;
    siteTitle: string;
    magicLinkUrl: string;
    expiresMinutes: number;
  }): Promise<void> {
    if (!this.binding) {
      throw new KinloomHttpError(
        503,
        'EMAIL_SENDER_UNCONFIGURED',
        'Magic-link email delivery is not configured for this archive.'
      );
    }

    const message = buildMagicLinkEmailMessage({
      fromEmail: this.fromEmail,
      toEmail: params.toEmail,
      siteTitle: params.siteTitle,
      magicLinkUrl: params.magicLinkUrl,
      expiresMinutes: params.expiresMinutes,
    });

    try {
      await this.binding.send(message);
    } catch (error) {
      if (error instanceof KinloomHttpError) {
        throw error;
      }
      const detail = formatDeliveryErrorDetail(error, params.magicLinkUrl);
      const code = readErrorCode(error);
      console.error(`[kinloom/worker] SEND_EMAIL binding delivery failed (${code ?? 'no code'}): ${detail}`);
      if (code && RECIPIENT_REJECTION_CODES.has(code)) {
        throw new KinloomHttpError(
          502,
          'EMAIL_RECIPIENT_NOT_ALLOWED',
          'This archive cannot send sign-in email to that address yet. Ask the archive owner for help.'
        );
      }
      throw new KinloomHttpError(
        502,
        'EMAIL_DELIVERY_FAILED',
        'Unable to send sign-in email right now. Please try again later.'
      );
    }
  }

  async sendEmail(message: TransactionalEmailMessage): Promise<{ messageId?: string }> {
    if (!this.binding) {
      throw new KinloomHttpError(
        503,
        'EMAIL_SENDER_UNCONFIGURED',
        'Email delivery is not configured for this archive.'
      );
    }

    const payload = buildTransactionalEmailMessage({
      ...message,
      from: sanitizeHeaderValue(message.from) || this.fromEmail,
    });

    try {
      const result = await this.binding.send(payload);
      const messageId = readMessageId(result);
      return messageId ? { messageId } : {};
    } catch (error) {
      if (error instanceof KinloomHttpError) {
        throw error;
      }
      const detail = formatDeliveryErrorDetail(error, message.to);
      const code = readErrorCode(error);
      console.error(`[kinloom/worker] SEND_EMAIL binding delivery failed (${code ?? 'no code'}): ${detail}`);
      if (code && RECIPIENT_REJECTION_CODES.has(code)) {
        throw new KinloomHttpError(
          502,
          'EMAIL_RECIPIENT_NOT_ALLOWED',
          'This archive cannot send email to that address.'
        );
      }
      throw new KinloomHttpError(
        502,
        'EMAIL_DELIVERY_FAILED',
        'Unable to send email right now. Please try again later.'
      );
    }
  }
}
