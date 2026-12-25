import type { DiscussionAnchor, DiscussionEntityType, DiscussionLinkedSource } from '@kinloom/core';
import { base64UrlDecodeBytesStrict, base64UrlEncodeBytes, hmacSignBase64Url } from '../crypto.js';
import {
  escapeHtml,
  isValidBareEmailAddress,
  renderArchivalCtaButtonHtml,
  renderArchivalEmailDocument,
  renderArchivalNoticeBoxHtml,
} from '../email/archivalEmailPrimitives.js';

export const DISCUSSION_OPT_OUT_TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60; // 180 days
export const DISCUSSION_OPT_OUT_FUTURE_SKEW_SECONDS = 5 * 60; // 5 minutes
const DISCUSSION_OPT_OUT_TOKEN_PURPOSE = 'discussion_email_opt_out';
const DISCUSSION_OPT_OUT_KEY_DERIVATION_DOMAIN = 'kinloom-discussion-opt-out-v1';

export type DiscussionEmailCategory = 'research_completion' | 'discussion_reply' | 'research_request_alert';

const DISCUSSION_EMAIL_CATEGORIES = new Set<string>([
  'research_completion',
  'discussion_reply',
  'research_request_alert',
]);

const PRIVATE_ARCHIVE_SIGN_IN_NOTE =
  'Because this is a private family archive, you may be asked to sign in with your email to read the full discussion.';

const GENERIC_LIVING_SUBJECT_PREFIX = 'Your family archive research request has an answer';
const GENERIC_LIVING_BODY_NOTICE =
  'A researcher answered your family archive request. Sign in to the archive to view the findings and linked records.';

const GENERIC_LIVING_NEW_REQUEST_SUBJECT_PREFIX = 'New family archive research request';
const GENERIC_LIVING_NEW_REQUEST_BODY_NOTICE =
  'A family member submitted a new research request in the archive. Sign in to the archive to review and claim it.';

const GENERIC_LIVING_REPLY_SUBJECT_PREFIX = 'New reply in a family archive discussion';
const GENERIC_LIVING_REPLY_BODY_NOTICE =
  'A family member posted a new reply in a discussion you participated in. Sign in to the archive to read the thread.';

const MAX_ALERT_PREVIEW_LENGTH = 280;

function sanitizeEmailSubject(raw: string): string {
  // Strip CR, LF, and Unicode/ASCII control characters so non-Worker/custom EmailSender adapters cannot suffer header injection.
  return raw
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  readonly category: DiscussionEmailCategory;
}

export type VerifyDiscussionOptOutTokenResult =
  | { readonly ok: true; readonly claims: DiscussionOptOutTokenClaims }
  | {
      readonly ok: false;
      readonly code: 'MALFORMED_TOKEN' | 'INVALID_SIGNATURE' | 'WRONG_ORIGIN' | 'EXPIRED' | 'FUTURE_SKEW';
    };

function buildOptOutCanonicalPayload(claims: DiscussionOptOutTokenClaims): string {
  if (claims.category === 'research_completion') {
    return [
      'v1',
      DISCUSSION_OPT_OUT_TOKEN_PURPOSE,
      claims.canonicalOrigin.replace(/\/+$/, ''),
      claims.email.trim().toLowerCase(),
      String(Math.trunc(claims.issuedAtUnix)),
    ].join('\n');
  }
  return [
    'v2',
    DISCUSSION_OPT_OUT_TOKEN_PURPOSE,
    claims.canonicalOrigin.replace(/\/+$/, ''),
    claims.email.trim().toLowerCase(),
    String(Math.trunc(claims.issuedAtUnix)),
    claims.category,
  ].join('\n');
}

/**
 * Signs a domain-separated, origin-bound HMAC-SHA256 one-click opt-out token for
 * discussion and research email notifications.
 */
export async function signDiscussionOptOutToken(params: {
  readonly email: string;
  readonly canonicalOrigin: string;
  readonly issuedAtUnix: number;
  readonly sessionSecret: string;
  readonly category?: DiscussionEmailCategory | undefined;
}): Promise<string> {
  const normalized: DiscussionOptOutTokenClaims = {
    canonicalOrigin: normalizeOrigin(params.canonicalOrigin),
    email: params.email.trim().toLowerCase(),
    issuedAtUnix: Math.trunc(params.issuedAtUnix),
    category: params.category ?? 'research_completion',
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
  const payloadBytes = base64UrlDecodeBytesStrict(parts[0]);
  const sigBytes = base64UrlDecodeBytesStrict(parts[1]);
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
  let category: DiscussionEmailCategory = 'research_completion';
  if (lines[0] === 'v1') {
    if (lines.length !== 5 || lines[1] !== DISCUSSION_OPT_OUT_TOKEN_PURPOSE) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
  } else if (lines[0] === 'v2') {
    const rawCategory = lines[5] ?? '';
    if (
      lines.length !== 6 ||
      lines[1] !== DISCUSSION_OPT_OUT_TOKEN_PURPOSE ||
      !DISCUSSION_EMAIL_CATEGORIES.has(rawCategory)
    ) {
      return { ok: false, code: 'MALFORMED_TOKEN' };
    }
    category = rawCategory as DiscussionEmailCategory;
  } else {
    return { ok: false, code: 'MALFORMED_TOKEN' };
  }
  const canonicalOrigin = lines[2] ?? '';
  const email = (lines[3] ?? '').trim().toLowerCase();
  const issuedAtUnix = Number(lines[4]);

  if (!Number.isInteger(issuedAtUnix) || issuedAtUnix <= 0 || !isValidBareEmailAddress(email)) {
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
      category,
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
 * Deterministic Resend/email idempotency key for a new research request alert email.
 */
export function buildNewResearchRequestIdempotencyKey(threadId: string, recipientKey: string): string {
  return `research-request-new-${threadId}-${recipientKey}-v1`;
}

/**
 * Deterministic Resend/email idempotency key for a discussion reply alert email.
 */
export function buildDiscussionReplyIdempotencyKey(commentId: string, recipientKey: string): string {
  return `discussion-reply-${commentId}-${recipientKey}-v1`;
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

  const privateNoteHtml =
    input.archiveMode === 'private'
      ? renderArchivalNoticeBoxHtml({ message: PRIVATE_ARCHIVE_SIGN_IN_NOTE })
      : '';
  const footerHtml = `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You received this message because you asked to be notified when your research request in ${escapeHtml(siteTitle)} was answered. <a class="kl-link" href="${escapeHtml(input.unsubscribeUrl)}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;">Unsubscribe from research request emails</a></p>`;

  if (input.isLivingLinked) {
    const subject = `${GENERIC_LIVING_SUBJECT_PREFIX} — ${siteTitle}`;
    const preheader = 'A researcher answered your family archive request.';
    const bodyHtml = [
      `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
      '<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Research Request Update</p>',
      `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(GENERIC_LIVING_BODY_NOTICE)}</p>`,
      privateNoteHtml,
      renderArchivalCtaButtonHtml({
        url: deepLinkUrl,
        label: 'Sign in to View Answer',
        marginTopPx: 16,
      }),
    ].join('');

    const html = renderArchivalEmailDocument({
      title: subject,
      preheader,
      bodyHtml,
      footerHtml,
    });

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
  const subject = sanitizeEmailSubject(`Research answered: ${entityTitle} — ${siteTitle}`);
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

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Research Request Answered &middot; ${escapeHtml(entityTitle)}</p>`,
    salutationHtml,
    `<p class="kl-ink" style="margin:0 0 14px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;"><strong>${escapeHtml(researcherName)}</strong> answered your research request on <strong>${escapeHtml(entityTitle)}</strong>:</p>`,
    quoteBlockHtml,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(input.resolutionSummary.trim())}</p>`,
    linkedSourcesHtml,
    privateNoteHtml,
    renderArchivalCtaButtonHtml({
      url: deepLinkUrl,
      label: 'View Discussion in Archive',
      marginTopPx: 16,
    }),
  ].join('');

  const html = renderArchivalEmailDocument({
    title: subject,
    preheader,
    bodyHtml,
    footerHtml,
  });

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

function truncateAlertPreview(bodyMd: string): string {
  const collapsed = bodyMd.trim();
  if (collapsed.length <= MAX_ALERT_PREVIEW_LENGTH) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_ALERT_PREVIEW_LENGTH - 3)}...`;
}

export interface RenderNewResearchRequestEmailInput {
  readonly siteOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly recipientName?: string | null | undefined;
  readonly recipientKey: string;
  readonly requesterName: string;
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly entitySlug: string;
  readonly targetPersonId?: string | undefined;
  readonly entityTitle: string;
  readonly threadId: string;
  readonly anchor: DiscussionAnchor;
  readonly openingBodyMd: string;
  readonly isLivingLinked: boolean;
  readonly unsubscribeUrl: string;
}

/**
 * Renders the Light/Dark archival new research request alert email for editors and admins.
 * Enforces the living-person email redaction fence: when `isLivingLinked` is true,
 * person names, slugs, quotes, and opening comment excerpts are omitted from both subject and body.
 */
export function renderNewResearchRequestEmail(
  input: RenderNewResearchRequestEmailInput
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
  const idempotencyKey = buildNewResearchRequestIdempotencyKey(input.threadId, input.recipientKey);
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };

  const privateNoteHtml =
    input.archiveMode === 'private'
      ? renderArchivalNoticeBoxHtml({ message: PRIVATE_ARCHIVE_SIGN_IN_NOTE })
      : '';
  const footerHtml = `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You received this message because you are an editor or administrator in ${escapeHtml(siteTitle)}. <a class="kl-link" href="${escapeHtml(input.unsubscribeUrl)}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;">Unsubscribe from new research request alerts</a></p>`;

  if (input.isLivingLinked) {
    const subject = `${GENERIC_LIVING_NEW_REQUEST_SUBJECT_PREFIX} — ${siteTitle}`;
    const preheader = 'A family member submitted a new research request in the archive.';
    const bodyHtml = [
      `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
      '<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">New Research Request</p>',
      `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(GENERIC_LIVING_NEW_REQUEST_BODY_NOTICE)}</p>`,
      privateNoteHtml,
      renderArchivalCtaButtonHtml({
        url: deepLinkUrl,
        label: 'Sign in to View Request',
        marginTopPx: 16,
      }),
    ].join('');

    const html = renderArchivalEmailDocument({
      title: subject,
      preheader,
      bodyHtml,
      footerHtml,
    });

    const textLines = [
      `${siteTitle} — New Research Request`,
      '',
      GENERIC_LIVING_NEW_REQUEST_BODY_NOTICE,
      '',
      ...(input.archiveMode === 'private' ? [PRIVATE_ARCHIVE_SIGN_IN_NOTE, ''] : []),
      'Sign in to View Request:',
      deepLinkUrl,
      '',
      'Unsubscribe from new research request alerts:',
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
  const requesterName = input.requesterName.trim() || 'Family Member';
  const preview = truncateAlertPreview(input.openingBodyMd);
  const subject = sanitizeEmailSubject(`New research request: ${entityTitle} — ${siteTitle}`);
  const preheader = `${requesterName} submitted a new research request on ${entityTitle}.`;

  const salutationHtml = recipientName
    ? `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Hi ${escapeHtml(recipientName)},</p>`
    : '';

  const quoteBlockHtml =
    input.anchor.kind === 'text_quote'
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 18px 0;"><tr><td class="kl-note" style="padding:12px 16px;background-color:#F5EFE2;border-left:3px solid #1B2A41;border-radius:4px;font-size:15px;line-height:1.6;mso-line-height-rule:exactly;color:#4E4A42;">&ldquo;${escapeHtml(input.anchor.exact)}&rdquo;</td></tr></table>`
      : '';

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">New Research Request &middot; ${escapeHtml(entityTitle)}</p>`,
    salutationHtml,
    `<p class="kl-ink" style="margin:0 0 14px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;"><strong>${escapeHtml(requesterName)}</strong> submitted a new research request on <strong>${escapeHtml(entityTitle)}</strong>:</p>`,
    quoteBlockHtml,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(preview)}</p>`,
    privateNoteHtml,
    renderArchivalCtaButtonHtml({
      url: deepLinkUrl,
      label: 'View Request in Archive',
      marginTopPx: 16,
    }),
  ].join('');

  const html = renderArchivalEmailDocument({
    title: subject,
    preheader,
    bodyHtml,
    footerHtml,
  });

  const textLines: string[] = [`${siteTitle} — New Research Request (${entityTitle})`, ''];
  if (recipientName) {
    textLines.push(`Hi ${recipientName},`, '');
  }
  textLines.push(`${requesterName} submitted a new research request on ${entityTitle}:`, '');
  if (input.anchor.kind === 'text_quote') {
    textLines.push(`> "${input.anchor.exact}"`, '');
  }
  textLines.push(preview, '');
  if (input.archiveMode === 'private') {
    textLines.push(PRIVATE_ARCHIVE_SIGN_IN_NOTE, '');
  }
  textLines.push('View Request in Archive:', deepLinkUrl, '');
  textLines.push('Unsubscribe from new research request alerts:', input.unsubscribeUrl);

  return {
    subject,
    html,
    text: textLines.join('\n'),
    deepLinkUrl,
    idempotencyKey,
    headers,
  };
}

export interface RenderDiscussionReplyEmailInput {
  readonly siteOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly recipientName?: string | null | undefined;
  readonly recipientKey: string;
  readonly replyAuthorName: string;
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly entitySlug: string;
  readonly targetPersonId?: string | undefined;
  readonly entityTitle: string;
  readonly threadId: string;
  readonly commentId: string;
  readonly anchor: DiscussionAnchor;
  readonly replyBodyMd: string;
  readonly isLivingLinked: boolean;
  readonly unsubscribeUrl: string;
}

/**
 * Renders the Light/Dark archival discussion reply alert email for thread participants.
 * Enforces the living-person email redaction fence: when `isLivingLinked` is true,
 * person names, slugs, quotes, and reply text are omitted from both subject and body.
 */
export function renderDiscussionReplyEmail(
  input: RenderDiscussionReplyEmailInput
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
  const idempotencyKey = buildDiscussionReplyIdempotencyKey(input.commentId, input.recipientKey);
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${input.unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };

  const privateNoteHtml =
    input.archiveMode === 'private'
      ? renderArchivalNoticeBoxHtml({ message: PRIVATE_ARCHIVE_SIGN_IN_NOTE })
      : '';
  const footerHtml = `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You received this message because you participated in a discussion in ${escapeHtml(siteTitle)}. <a class="kl-link" href="${escapeHtml(input.unsubscribeUrl)}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;">Unsubscribe from discussion reply alerts</a></p>`;

  if (input.isLivingLinked) {
    const subject = `${GENERIC_LIVING_REPLY_SUBJECT_PREFIX} — ${siteTitle}`;
    const preheader = 'A family member posted a new reply in a discussion you participated in.';
    const bodyHtml = [
      `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
      '<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Discussion Reply</p>',
      `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(GENERIC_LIVING_REPLY_BODY_NOTICE)}</p>`,
      privateNoteHtml,
      renderArchivalCtaButtonHtml({
        url: deepLinkUrl,
        label: 'Sign in to View Discussion',
        marginTopPx: 16,
      }),
    ].join('');

    const html = renderArchivalEmailDocument({
      title: subject,
      preheader,
      bodyHtml,
      footerHtml,
    });

    const textLines = [
      `${siteTitle} — Discussion Reply`,
      '',
      GENERIC_LIVING_REPLY_BODY_NOTICE,
      '',
      ...(input.archiveMode === 'private' ? [PRIVATE_ARCHIVE_SIGN_IN_NOTE, ''] : []),
      'Sign in to View Discussion:',
      deepLinkUrl,
      '',
      'Unsubscribe from discussion reply alerts:',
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
  const replyAuthorName = input.replyAuthorName.trim() || 'Family Member';
  const preview = truncateAlertPreview(input.replyBodyMd);
  const subject = sanitizeEmailSubject(`New reply on ${entityTitle} — ${siteTitle}`);
  const preheader = `${replyAuthorName} replied to a discussion on ${entityTitle}.`;

  const salutationHtml = recipientName
    ? `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Hi ${escapeHtml(recipientName)},</p>`
    : '';

  const quoteBlockHtml =
    input.anchor.kind === 'text_quote'
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 18px 0;"><tr><td class="kl-note" style="padding:12px 16px;background-color:#F5EFE2;border-left:3px solid #1B2A41;border-radius:4px;font-size:15px;line-height:1.6;mso-line-height-rule:exactly;color:#4E4A42;">&ldquo;${escapeHtml(input.anchor.exact)}&rdquo;</td></tr></table>`
      : '';

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">New Reply &middot; ${escapeHtml(entityTitle)}</p>`,
    salutationHtml,
    `<p class="kl-ink" style="margin:0 0 14px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;"><strong>${escapeHtml(replyAuthorName)}</strong> replied to a discussion on <strong>${escapeHtml(entityTitle)}</strong>:</p>`,
    quoteBlockHtml,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(preview)}</p>`,
    privateNoteHtml,
    renderArchivalCtaButtonHtml({
      url: deepLinkUrl,
      label: 'View Discussion in Archive',
      marginTopPx: 16,
    }),
  ].join('');

  const html = renderArchivalEmailDocument({
    title: subject,
    preheader,
    bodyHtml,
    footerHtml,
  });

  const textLines: string[] = [`${siteTitle} — New Reply (${entityTitle})`, ''];
  if (recipientName) {
    textLines.push(`Hi ${recipientName},`, '');
  }
  textLines.push(`${replyAuthorName} replied to a discussion on ${entityTitle}:`, '');
  if (input.anchor.kind === 'text_quote') {
    textLines.push(`> "${input.anchor.exact}"`, '');
  }
  textLines.push(preview, '');
  if (input.archiveMode === 'private') {
    textLines.push(PRIVATE_ARCHIVE_SIGN_IN_NOTE, '');
  }
  textLines.push('View Discussion in Archive:', deepLinkUrl, '');
  textLines.push('Unsubscribe from discussion reply alerts:', input.unsubscribeUrl);

  return {
    subject,
    html,
    text: textLines.join('\n'),
    deepLinkUrl,
    idempotencyKey,
    headers,
  };
}
