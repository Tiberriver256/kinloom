import type { DiscussionAnchor, DiscussionEntityType, DiscussionLinkedSource } from '@kinloom/core';
import { base64UrlDecodeBytes, base64UrlEncodeBytes, hmacSignBase64Url } from '../crypto.js';

export const DISCUSSION_OPT_OUT_TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60; // 180 days
export const DISCUSSION_OPT_OUT_FUTURE_SKEW_SECONDS = 5 * 60; // 5 minutes
const DISCUSSION_OPT_OUT_TOKEN_PURPOSE = 'discussion_email_opt_out';
const DISCUSSION_OPT_OUT_KEY_DERIVATION_DOMAIN = 'kinloom-discussion-opt-out-v1';

const BARE_EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const PRIVATE_ARCHIVE_SIGN_IN_NOTE =
  'Because this is a private family archive, you may be asked to sign in with your email to read the full discussion.';

const GENERIC_LIVING_SUBJECT_PREFIX = 'Your family archive research request has an answer';
const GENERIC_LIVING_BODY_NOTICE =
  'A researcher answered your family archive request. Sign in to the archive to view the findings and linked records.';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeOrigin(rawOrigin: string): string {
  const trimmed = rawOrigin.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid archive origin URL: ${rawOrigin}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Archive origin must use HTTP or HTTPS (received ${parsed.protocol}).`);
  }
  return parsed.origin;
}

async function deriveOptOutSigningKey(sessionSecret: string): Promise<string> {
  return hmacSignBase64Url(sessionSecret, DISCUSSION_OPT_OUT_KEY_DERIVATION_DOMAIN);
}

export interface DiscussionOptOutTokenClaims {
  readonly canonicalOrigin: string;
  readonly email: string;
  readonly issuedAtUnix: number;
}

export type VerifyDiscussionOptOutTokenResult =
  | { readonly ok: true; readonly claims: DiscussionOptOutTokenClaims }
  | {
      readonly ok: false;
      readonly code: 'MALFORMED_TOKEN' | 'INVALID_SIGNATURE' | 'WRONG_ORIGIN' | 'EXPIRED' | 'FUTURE_SKEW';
    };

function buildOptOutCanonicalPayload(claims: DiscussionOptOutTokenClaims): string {
  return [
    'v1',
    DISCUSSION_OPT_OUT_TOKEN_PURPOSE,
    claims.canonicalOrigin.replace(/\/+$/, ''),
    claims.email.trim().toLowerCase(),
    String(Math.trunc(claims.issuedAtUnix)),
  ].join('\n');
}

/**
 * Signs a domain-separated, origin-bound HMAC-SHA256 one-click opt-out token for
 * research completion email notifications.
 */
export async function signDiscussionOptOutToken(params: {
  readonly email: string;
  readonly canonicalOrigin: string;
  readonly issuedAtUnix: number;
  readonly sessionSecret: string;
}): Promise<string> {
  const normalized: DiscussionOptOutTokenClaims = {
    canonicalOrigin: normalizeOrigin(params.canonicalOrigin),
    email: params.email.trim().toLowerCase(),
    issuedAtUnix: Math.trunc(params.issuedAtUnix),
  };
  const payload = buildOptOutCanonicalPayload(normalized);
  const payloadBytes = new TextEncoder().encode(payload);
  const signingKey = await deriveOptOutSigningKey(params.sessionSecret);
  const sig = await hmacSignBase64Url(signingKey, payload);
  return `${base64UrlEncodeBytes(payloadBytes)}.${sig}`;
}

/**
 * Verifies a signed research-completion opt-out token using constant-time MAC validation
 * before parsing claims or touching any database. Supports optional key rotation.
 */
export async function verifyDiscussionOptOutToken(params: {
  readonly token: string;
  readonly expectedOrigin: string;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly nowUnixSeconds: number;
}): Promise<VerifyDiscussionOptOutTokenResult> {
  const parts = params.token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const payloadBytes = base64UrlDecodeBytes(parts[0]);
  const sigBytes = base64UrlDecodeBytes(parts[1]);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 32) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  let payloadStr: string;
  try {
    payloadStr = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  const secrets = [params.sessionSecret];
  if (params.previousSessionSecret && params.previousSessionSecret.length >= 16) {
    secrets.push(params.previousSessionSecret);
  }

  let sigValid = false;
  for (const secret of secrets) {
    const signingKey = await deriveOptOutSigningKey(secret);
    const expectedSig = await hmacSignBase64Url(signingKey, payloadStr);
    if (constantTimeEqualStrings(parts[1], expectedSig)) {
      sigValid = true;
      break;
    }
  }
  if (!sigValid) {
    return { ok: false, code: 'INVALID_SIGNATURE' };
  }

  const lines = payloadStr.split('\n');
  if (lines.length !== 5 || lines[0] !== 'v1' || lines[1] !== DISCUSSION_OPT_OUT_TOKEN_PURPOSE) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const canonicalOrigin = lines[2] ?? '';
  const email = (lines[3] ?? '').trim().toLowerCase();
  const issuedAtUnix = Number(lines[4]);

  if (!Number.isInteger(issuedAtUnix) || issuedAtUnix <= 0 || !BARE_EMAIL_RE.test(email)) {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }

  let expectedOrigin: string;
  try {
    expectedOrigin = normalizeOrigin(params.expectedOrigin);
  } catch {
    return { ok: false, code: 'WRONG_ORIGIN' };
  }
  if (canonicalOrigin !== expectedOrigin) {
    return { ok: false, code: 'WRONG_ORIGIN' };
  }

  if (issuedAtUnix > params.nowUnixSeconds + DISCUSSION_OPT_OUT_FUTURE_SKEW_SECONDS) {
    return { ok: false, code: 'FUTURE_SKEW' };
  }
  if (params.nowUnixSeconds - issuedAtUnix > DISCUSSION_OPT_OUT_TOKEN_TTL_SECONDS) {
    return { ok: false, code: 'EXPIRED' };
  }

  return {
    ok: true,
    claims: {
      canonicalOrigin,
      email,
      issuedAtUnix,
    },
  };
}

/**
 * Deterministic Resend/email idempotency key for a research request completion email.
 */
export function buildResearchCompletionIdempotencyKey(threadId: string): string {
  return `research-complete-${threadId}-v1`;
}

/**
 * Builds an opaque, zero-PII deep link to the answered discussion thread.
 * When `isLivingLinked` is true, always uses the opaque `entityId` instead of a name-derived slug.
 */
export function buildDiscussionThreadDeepLink(params: {
  readonly siteOrigin: string;
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly entitySlug: string;
  readonly targetPersonId?: string | undefined;
  readonly threadId: string;
  readonly isLivingLinked: boolean;
}): string {
  const origin = normalizeOrigin(params.siteOrigin);
  const qs = `?discussion=1&thread=${encodeURIComponent(params.threadId)}`;
  const slugSegment =
    !params.isLivingLinked && params.entitySlug.trim().length > 0
      ? params.entitySlug.trim()
      : params.entityId.trim();
  const pathSegment = encodeURIComponent(slugSegment);

  switch (params.entityType) {
    case 'person':
      return `${origin}/person/${pathSegment}${qs}`;
    case 'place':
      return `${origin}/place/${pathSegment}${qs}`;
    case 'event':
      return `${origin}/time${qs}`;
    case 'source':
      return `${origin}/evidence${qs}`;
    case 'media':
      return `${origin}/evidence${qs}`;
    case 'narrative': {
      const trimmedEntityId = params.entityId.trim();
      const trimmedEntitySlug = params.entitySlug.trim();
      const trimmedTargetPersonId = params.targetPersonId?.trim() ?? '';
      if (params.isLivingLinked) {
        return trimmedTargetPersonId.length > 0
          ? `${origin}/person/${encodeURIComponent(trimmedTargetPersonId)}${qs}`
          : `${origin}/${qs}`;
      }
      const resolvedTarget =
        trimmedEntitySlug.length > 0 && trimmedEntitySlug !== trimmedEntityId
          ? trimmedEntitySlug
          : trimmedTargetPersonId;
      return resolvedTarget.length > 0
        ? `${origin}/person/${encodeURIComponent(resolvedTarget)}${qs}`
        : `${origin}/${qs}`;
    }
    default: {
      const _exhaustive: never = params.entityType;
      return _exhaustive;
    }
  }
}

export function buildDiscussionOptOutUrl(siteOrigin: string, token: string): string {
  const origin = normalizeOrigin(siteOrigin);
  return `${origin}/api/discussions/email-opt-out?token=${encodeURIComponent(token)}`;
}

export interface RenderResearchCompletionEmailInput {
  readonly siteOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly recipientName?: string | null | undefined;
  readonly researcherName: string;
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly entitySlug: string;
  readonly targetPersonId?: string | undefined;
  readonly entityTitle: string;
  readonly threadId: string;
  readonly anchor: DiscussionAnchor;
  readonly resolutionSummary: string;
  readonly linkedSources: readonly DiscussionLinkedSource[];
  readonly isLivingLinked: boolean;
  readonly unsubscribeUrl: string;
}

export interface RenderedResearchCompletionEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly deepLinkUrl: string;
  readonly idempotencyKey: string;
  readonly headers: Readonly<Record<string, string>>;
}

const ARCHIVAL_EMAIL_STYLES = [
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

function renderPrimaryCtaHtml(url: string, label: string): string {
  const escapedUrl = escapeHtml(url);
  const escapedLabel = escapeHtml(label);
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:16px 0 24px 0;">',
    '<tr>',
    '<td align="center" style="padding:0;">',
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapedUrl}" style="height:48px;v-text-anchor:middle;width:280px;" arcsize="10%" strokecolor="#1B2A41" fillcolor="#1B2A41"><w:anchorlock/><center style="color:#FCF9F2;font-family:Arial,sans-serif;font-size:17px;font-weight:bold;">${escapedLabel}</center></v:roundrect><![endif]-->`,
    '<!--[if !mso]><!-->',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">',
    '<tr>',
    '<td class="kl-cta-cell" align="center" bgcolor="#1B2A41" style="background-color:#1B2A41;border-radius:6px;">',
    `<a class="kl-cta" href="${escapedUrl}" style="display:inline-block;min-height:48px;line-height:48px;padding:0 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:17px;font-weight:700;color:#FCF9F2;background-color:#1B2A41;text-decoration:none;border-radius:6px;mso-line-height-rule:exactly;">${escapedLabel}</a>`,
    '</td>',
    '</tr>',
    '</table>',
    '<!--<![endif]-->',
    '</td>',
    '</tr>',
    '</table>',
  ].join('');
}

/**
 * Renders the Light/Dark archival research completion email in HTML and plain text.
 * Enforces the living-person email redaction fence: when `isLivingLinked` is true,
 * person names, quotes, dates, findings, and source titles are omitted from both
 * subject and body.
 */
export function renderResearchCompletionEmail(
  input: RenderResearchCompletionEmailInput
): RenderedResearchCompletionEmail {
  const siteTitle = input.siteTitle.trim() || 'Family Archive';
  const deepLinkUrl = buildDiscussionThreadDeepLink({
    siteOrigin: input.siteOrigin,
    entityType: input.entityType,
    entityId: input.entityId,
    entitySlug: input.entitySlug,
    targetPersonId: input.targetPersonId,
    threadId: input.threadId,
    isLivingLinked: input.isLivingLinked,
  });
  const idempotencyKey = buildResearchCompletionIdempotencyKey(input.threadId);
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };

  if (input.isLivingLinked) {
    const subject = `${GENERIC_LIVING_SUBJECT_PREFIX} — ${siteTitle}`;
    const preheader = 'A researcher answered your family archive request.';
    const privateNoteHtml =
      input.archiveMode === 'private'
        ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:4px 0 18px 0;"><tr><td class="kl-note" style="padding:14px 16px;background-color:#F5EFE2;border:1px solid #EAE1CE;border-radius:6px;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(PRIVATE_ARCHIVE_SIGN_IN_NOTE)}</td></tr></table>`
        : '';

    const html = [
      '<!DOCTYPE html>',
      '<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '<meta http-equiv="X-UA-Compatible" content="IE=edge">',
      '<meta name="x-apple-disable-message-reformatting">',
      '<meta name="color-scheme" content="light dark">',
      '<meta name="supported-color-schemes" content="light dark">',
      `<title>${escapeHtml(subject)}</title>`,
      `<style>${ARCHIVAL_EMAIL_STYLES}</style>`,
      '</head>',
      '<body class="kl-canvas" style="margin:0;padding:0;background-color:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;">',
      `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:14px;line-height:1.4;color:#F5EFE2;">${escapeHtml(preheader)}</div>`,
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-canvas" style="width:100%;border-collapse:collapse;background-color:#F5EFE2;">',
      '<tr><td align="center" style="padding:24px 12px;">',
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="580" class="kl-card" style="width:100%;max-width:580px;border-collapse:collapse;background-color:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px;">',
      '<tr><td style="padding:28px 24px 20px 24px;">',
      `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
      '<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Research Request Update</p>',
      `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(GENERIC_LIVING_BODY_NOTICE)}</p>`,
      privateNoteHtml,
      renderPrimaryCtaHtml(deepLinkUrl, 'Sign in to View Answer'),
      '</td></tr>',
      '<tr><td class="kl-divider" style="padding:20px 24px 26px 24px;border-top:1px solid #EAE1CE;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">',
      `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You received this message because you asked to be notified when your research request in ${escapeHtml(siteTitle)} was answered. <a class="kl-link" href="${escapeHtml(input.unsubscribeUrl)}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;">Unsubscribe from research request emails</a></p>`,
      '</td></tr>',
      '</table>',
      '</td></tr>',
      '</table>',
      '</body>',
      '</html>',
    ].join('');

    const textLines = [
      `${siteTitle} — Research Request Update`,
      '',
      GENERIC_LIVING_BODY_NOTICE,
      '',
      ...(input.archiveMode === 'private' ? [PRIVATE_ARCHIVE_SIGN_IN_NOTE, ''] : []),
      'Sign in to View Answer:',
      deepLinkUrl,
      '',
      'Unsubscribe from research request emails:',
      input.unsubscribeUrl,
    ];

    return {
      subject,
      html,
      text: textLines.join('\n'),
      deepLinkUrl,
      idempotencyKey,
      headers,
    };
  }

  const recipientName = input.recipientName?.trim() || null;
  const entityTitle = input.entityTitle.trim() || input.entityId;
  const researcherName = input.researcherName.trim() || 'Archive Researcher';
  const subject = `Research answered: ${entityTitle} — ${siteTitle}`;
  const preheader = `${researcherName} answered your research request on ${entityTitle}.`;

  const salutationHtml = recipientName
    ? `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Hi ${escapeHtml(recipientName)},</p>`
    : '';

  const quoteBlockHtml =
    input.anchor.kind === 'text_quote'
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 18px 0;"><tr><td class="kl-note" style="padding:12px 16px;background-color:#F5EFE2;border-left:3px solid #1B2A41;border-radius:4px;font-size:15px;line-height:1.6;mso-line-height-rule:exactly;color:#4E4A42;">&ldquo;${escapeHtml(input.anchor.exact)}&rdquo;</td></tr></table>`
      : '';

  const linkedSourcesHtml =
    input.linkedSources.length > 0
      ? [
          '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:16px 0 18px 0;">',
          '<tr><td class="kl-divider" style="padding:0 0 8px 0;border-bottom:1px solid #EAE1CE;">',
          '<h2 class="kl-heading" style="margin:0;font-family:Georgia,\'Times New Roman\',serif;font-size:18px;line-height:1.35;font-weight:700;color:#1B2A41;">Linked Sources &amp; Records</h2>',
          '</td></tr>',
          ...input.linkedSources.map(
            (src) =>
              `<tr><td class="kl-ink" style="padding:8px 0 0 0;font-size:16px;line-height:1.55;color:#23272E;">&bull; ${escapeHtml(src.title)}</td></tr>`
          ),
          '</table>',
        ].join('')
      : '';

  const privateNoteHtml =
    input.archiveMode === 'private'
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:4px 0 18px 0;"><tr><td class="kl-note" style="padding:14px 16px;background-color:#F5EFE2;border:1px solid #EAE1CE;border-radius:6px;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(PRIVATE_ARCHIVE_SIGN_IN_NOTE)}</td></tr></table>`
      : '';

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta http-equiv="X-UA-Compatible" content="IE=edge">',
    '<meta name="x-apple-disable-message-reformatting">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<title>${escapeHtml(subject)}</title>`,
    `<style>${ARCHIVAL_EMAIL_STYLES}</style>`,
    '</head>',
    '<body class="kl-canvas" style="margin:0;padding:0;background-color:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;">',
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:14px;line-height:1.4;color:#F5EFE2;">${escapeHtml(preheader)}</div>`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-canvas" style="width:100%;border-collapse:collapse;background-color:#F5EFE2;">',
    '<tr><td align="center" style="padding:24px 12px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="580" class="kl-card" style="width:100%;max-width:580px;border-collapse:collapse;background-color:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px;">',
    '<tr><td style="padding:28px 24px 20px 24px;">',
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Research Request Answered &middot; ${escapeHtml(entityTitle)}</p>`,
    salutationHtml,
    `<p class="kl-ink" style="margin:0 0 14px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;"><strong>${escapeHtml(researcherName)}</strong> answered your research request on <strong>${escapeHtml(entityTitle)}</strong>:</p>`,
    quoteBlockHtml,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(input.resolutionSummary.trim())}</p>`,
    linkedSourcesHtml,
    privateNoteHtml,
    renderPrimaryCtaHtml(deepLinkUrl, 'View Discussion in Archive'),
    '</td></tr>',
    '<tr><td class="kl-divider" style="padding:20px 24px 26px 24px;border-top:1px solid #EAE1CE;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">',
    `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You received this message because you asked to be notified when your research request in ${escapeHtml(siteTitle)} was answered. <a class="kl-link" href="${escapeHtml(input.unsubscribeUrl)}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;">Unsubscribe from research request emails</a></p>`,
    '</td></tr>',
    '</table>',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('');

  const textLines: string[] = [`${siteTitle} — Research Request Answered (${entityTitle})`, ''];
  if (recipientName) {
    textLines.push(`Hi ${recipientName},`, '');
  }
  textLines.push(`${researcherName} answered your research request on ${entityTitle}:`, '');
  if (input.anchor.kind === 'text_quote') {
    textLines.push(`> "${input.anchor.exact}"`, '');
  }
  textLines.push(input.resolutionSummary.trim(), '');
  if (input.linkedSources.length > 0) {
    textLines.push('LINKED SOURCES & RECORDS');
    textLines.push('------------------------');
    for (const src of input.linkedSources) {
      textLines.push(`* ${src.title}`);
    }
    textLines.push('');
  }
  if (input.archiveMode === 'private') {
    textLines.push(PRIVATE_ARCHIVE_SIGN_IN_NOTE, '');
  }
  textLines.push('View Discussion in Archive:', deepLinkUrl, '');
  textLines.push('Unsubscribe from research request emails:', input.unsubscribeUrl);

  return {
    subject,
    html,
    text: textLines.join('\n'),
    deepLinkUrl,
    idempotencyKey,
    headers,
  };
}
