import type { InvitePreviewDestinationKind, UserRole } from '@kinloom/core';
import {
  escapeHtml,
  renderArchivalCtaButtonHtml,
  renderArchivalEmailDocument,
  renderArchivalNoticeBoxHtml,
} from './archivalEmailPrimitives.js';

export interface RenderWelcomeEmailInput {
  readonly siteTitle: string;
  readonly recipientName: string;
  readonly role: UserRole;
  readonly signInUrl: string;
  readonly addedByName?: string | undefined;
}

export interface RenderedOnboardingEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export interface RenderInviteEmailInput {
  readonly siteTitle: string;
  readonly inviteUrl: string;
  readonly senderName?: string | undefined;
  readonly inviteLabel?: string | undefined;
  readonly pageTitle?: string | undefined;
  readonly personalNote?: string | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly isGuestInvite?: boolean | undefined;
  readonly archiveMode?: 'private' | 'public' | undefined;
  readonly previewImageUrl?: string | undefined;
  readonly previewKind?: InvitePreviewDestinationKind | string | undefined;
  readonly previewDescription?: string | undefined;
}

const PREVIEW_KIND_LABELS: Readonly<Record<InvitePreviewDestinationKind, string>> = {
  person: 'Family Member',
  place: 'Family Place',
  tree: 'Family Tree',
  map: 'Migration Map',
  kinship: 'Family Relationships',
  stories: 'Family Stories',
  story: 'Family Story',
  recipes: 'Family Recipes',
  recipe: 'Family Recipe',
  book: 'Family Book',
  podcast: 'Family Podcast',
  time: 'Historical Snapshot',
  evidence: 'Archival Evidence',
  places: 'Family Places',
  media: 'Archival Artifact',
};

function formatPreviewKindLabel(rawKind?: InvitePreviewDestinationKind | string | undefined): string | null {
  if (!rawKind) {
    return null;
  }
  const normalized = sanitizeOnboardingHeaderText(rawKind);
  if (!normalized) {
    return null;
  }
  if (Object.hasOwn(PREVIEW_KIND_LABELS, normalized)) {
    return PREVIEW_KIND_LABELS[normalized as InvitePreviewDestinationKind];
  }
  return normalized;
}

function sanitizePreviewImageUrl(rawUrl?: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  const cleaned = sanitizeOnboardingHeaderText(rawUrl);
  if (!cleaned || (!cleaned.startsWith('https://') && !cleaned.startsWith('http://'))) {
    return null;
  }
  return cleaned;
}

/**
 * Strips and collapses ASCII control characters (`0x00–0x1F`, `0x7F`, including CR/LF/NUL)
 * from single-line email header and subject inputs to prevent SMTP header injection across
 * all EmailSender adapters.
 */
export function sanitizeOnboardingHeaderText(value: string): string {
  let out = '';
  let pendingSpace = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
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

function sanitizeMultilineBodyText(value: string): string {
  const normalized = value.replace(/\r\n?/g, '\n');
  let out = '';
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    if ((code <= 0x1f && code !== 0x0a && code !== 0x09) || code === 0x7f) {
      continue;
    }
    out += normalized[i];
  }
  return out.trim();
}

function describeMemberRole(role: UserRole): { readonly label: string; readonly summary: string } {
  switch (role) {
    case 'admin':
      return {
        label: 'Administrator',
        summary: 'You can browse records, contribute edits, and manage family access and archive settings.',
      };
    case 'editor':
      return {
        label: 'Editor',
        summary: 'You can browse family records, add stories and citations, and invite relatives to explore.',
      };
    case 'viewer':
      return {
        label: 'Viewer',
        summary: 'You can browse family profiles, places, timelines, and participate in family discussions.',
      };
    default: {
      const _exhaustive: never = role;
      return _exhaustive;
    }
  }
}

function formatExpiryDateUtc(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const month = months[date.getUTCMonth()];
  if (!month) {
    return null;
  }
  return `${month} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/**
 * Renders a branded archival HTML and plain-text welcome email for a newly enrolled family member.
 */
export function renderWelcomeEmail(input: RenderWelcomeEmailInput): RenderedOnboardingEmail {
  const siteTitle = sanitizeOnboardingHeaderText(input.siteTitle) || 'Family Archive';
  const recipientName = sanitizeOnboardingHeaderText(input.recipientName) || 'Family Member';
  const addedByName = input.addedByName ? sanitizeOnboardingHeaderText(input.addedByName) || null : null;
  const roleInfo = describeMemberRole(input.role);

  const subject = sanitizeOnboardingHeaderText(`Welcome to ${siteTitle}`);
  const preheader = sanitizeOnboardingHeaderText(
    `You have been enrolled as an archive ${roleInfo.label} in ${siteTitle}.`
  );

  const introCopy = addedByName
    ? `${addedByName} has enrolled you in ${siteTitle} as an archive ${roleInfo.label}.`
    : `You have been enrolled in ${siteTitle} as an archive ${roleInfo.label}.`;

  const noticeCopy =
    'Sign in with this email address to open the archive. You can use a one-time email sign-in link or Google Sign-In if enabled for your family archive.';

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Family Member Enrollment &middot; ${escapeHtml(roleInfo.label)}</p>`,
    `<p class="kl-ink" style="margin:0 0 16px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Hello ${escapeHtml(recipientName)},</p>`,
    `<p class="kl-ink" style="margin:0 0 14px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(introCopy)}</p>`,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(roleInfo.summary)}</p>`,
    renderArchivalCtaButtonHtml({
      url: input.signInUrl,
      label: 'Sign in to the Archive',
      vmlWidthPx: 260,
      marginTopPx: 8,
    }),
    renderArchivalNoticeBoxHtml({
      message: noticeCopy,
      margin: '4px 0 8px 0',
    }),
  ].join('');

  const footerHtml = `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">If the button above does not open automatically, copy and paste this link into your browser:<br><a class="kl-link" href="${escapeHtml(input.signInUrl)}" style="color:#1D4E89;text-decoration:underline;word-break:break-all;">${escapeHtml(input.signInUrl)}</a></p>`;

  const html = renderArchivalEmailDocument({
    title: subject,
    preheader,
    bodyHtml,
    footerHtml,
  });

  const textLines = [
    `${siteTitle} — Welcome`,
    '',
    `Hello ${recipientName},`,
    '',
    introCopy,
    roleInfo.summary,
    '',
    'Sign in to the Archive:',
    input.signInUrl,
    '',
    noticeCopy,
  ];

  return {
    subject,
    html,
    text: textLines.join('\n'),
  };
}

/**
 * Renders a branded archival HTML and plain-text invitation email for an admin or personal share link.
 */
export function renderInviteEmail(input: RenderInviteEmailInput): RenderedOnboardingEmail {
  const siteTitle = sanitizeOnboardingHeaderText(input.siteTitle) || 'Family Archive';
  const senderName = input.senderName ? sanitizeOnboardingHeaderText(input.senderName) || null : null;
  const pageTitle = input.pageTitle ? sanitizeOnboardingHeaderText(input.pageTitle) || null : null;
  const inviteLabel = input.inviteLabel ? sanitizeOnboardingHeaderText(input.inviteLabel) || null : null;
  const personalNote = input.personalNote ? sanitizeMultilineBodyText(input.personalNote) || null : null;
  const previewImageUrl = sanitizePreviewImageUrl(input.previewImageUrl);
  const previewKindLabel = formatPreviewKindLabel(input.previewKind);
  const previewDescription = input.previewDescription
    ? sanitizeOnboardingHeaderText(input.previewDescription) || null
    : null;
  const isGuestInvite = input.isGuestInvite !== false;
  const archiveMode = input.archiveMode ?? 'private';

  const subject = sanitizeOnboardingHeaderText(
    pageTitle ? `${pageTitle} — ${siteTitle}` : `You are invited to ${siteTitle}`
  );

  const preheader = sanitizeOnboardingHeaderText(
    pageTitle
      ? senderName
        ? `${senderName} shared "${pageTitle}" from ${siteTitle}.`
        : `Explore "${pageTitle}" in ${siteTitle}.`
      : senderName
        ? `${senderName} invited you to explore ${siteTitle}.`
        : `Explore ${siteTitle} with your family invitation link.`
  );

  const subtitleText = previewKindLabel
    ? `Shared Archival Page · ${previewKindLabel}`
    : pageTitle
      ? `Shared Archival Page · ${pageTitle}`
      : inviteLabel
        ? `Family Invitation · ${inviteLabel}`
        : 'Family Archive Invitation';

  const leadText = pageTitle
    ? senderName
      ? `${senderName} shared "${pageTitle}" with you in ${siteTitle}.`
      : `You have been invited to view "${pageTitle}" in ${siteTitle}.`
    : senderName
      ? `${senderName} invited you to explore ${siteTitle}.`
      : `You have been invited to explore ${siteTitle}.`;

  const hasPreviewMetadata = Boolean(previewImageUrl || previewKindLabel || previewDescription);
  const previewCardHtml = hasPreviewMetadata
    ? (() => {
        const previewAlt = pageTitle
          ? previewKindLabel
            ? `${pageTitle} (${previewKindLabel}) — ${siteTitle} archival preview`
            : `${pageTitle} — ${siteTitle} archival preview`
          : `${siteTitle} archival preview`;

        const imageRowHtml = previewImageUrl
          ? `<tr><td style="padding:0;line-height:0;font-size:0;"><a href="${escapeHtml(input.inviteUrl)}" style="display:block;text-decoration:none;"><img src="${escapeHtml(previewImageUrl)}" alt="${escapeHtml(previewAlt)}" width="532" style="display:block;width:100%;max-width:532px;height:auto;border:0;outline:none;text-decoration:none;"></a></td></tr>`
          : '';

        const captionParts: string[] = [];
        if (previewKindLabel) {
          captionParts.push(
            `<p class="kl-muted" style="margin:0 0 ${pageTitle || previewDescription ? '4px' : '0'} 0;font-size:12px;line-height:1.4;mso-line-height-rule:exactly;letter-spacing:0.06em;text-transform:uppercase;font-weight:700;color:#4E4A42;">${escapeHtml(previewKindLabel)}</p>`
          );
        }
        if (pageTitle) {
          captionParts.push(
            `<p class="kl-heading" style="margin:0 0 ${previewDescription ? '6px' : '0'} 0;font-family:Georgia,'Times New Roman',serif;font-size:18px;line-height:1.35;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(pageTitle)}</p>`
          );
        }
        if (previewDescription) {
          captionParts.push(
            `<p class="kl-ink" style="margin:0;font-size:15px;line-height:1.6;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(previewDescription)}</p>`
          );
        }

        const captionRowHtml =
          captionParts.length > 0
            ? `<tr><td class="kl-note"${previewImageUrl ? ' style="padding:14px 16px;background-color:#F5EFE2;border-top:1px solid #EAE1CE;"' : ' style="padding:14px 16px;background-color:#F5EFE2;"'}>${captionParts.join('')}</td></tr>`
            : '';

        return [
          '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-card kl-divider" style="width:100%;border-collapse:separate;margin:0 0 18px 0;border:1px solid #EAE1CE;border-radius:6px;overflow:hidden;">',
          imageRowHtml,
          captionRowHtml,
          '</table>',
        ].join('');
      })()
    : '';

  const personalNoteHtml = personalNote
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 18px 0;"><tr><td class="kl-note" style="padding:14px 16px;background-color:#F5EFE2;border-left:3px solid #1B2A41;border-radius:4px;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(personalNote)}</td></tr></table>`
    : '';

  const formattedExpiry = input.expiresAt ? formatExpiryDateUtc(input.expiresAt) : null;
  const nonGuestTarget = pageTitle ? 'view this page' : 'explore this archive';
  const expiryNotice = !isGuestInvite
    ? archiveMode === 'public'
      ? `This archive is publicly accessible — open the link above to ${nonGuestTarget} without signing in.`
      : `Because this is a private family archive, you will need to sign in with an enrolled family account to ${nonGuestTarget}.`
    : formattedExpiry
      ? `This private family invitation link stays active until ${formattedExpiry}, and an archive administrator can turn it off at any time.`
      : 'This private family invitation link can be used to browse the archive as a guest or enroll your email, and an archive administrator can turn it off at any time.';

  const ctaLabel = pageTitle ? 'Open Shared Page' : 'Open Family Archive';

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">${escapeHtml(subtitleText)}</p>`,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(leadText)}</p>`,
    previewCardHtml,
    personalNoteHtml,
    renderArchivalCtaButtonHtml({
      url: input.inviteUrl,
      label: ctaLabel,
      vmlWidthPx: 260,
      marginTopPx: 8,
    }),
    renderArchivalNoticeBoxHtml({
      message: expiryNotice,
      margin: '4px 0 8px 0',
    }),
  ].join('');

  const footerHtml = `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">If the button above does not open automatically, copy and paste this link into your browser:<br><a class="kl-link" href="${escapeHtml(input.inviteUrl)}" style="color:#1D4E89;text-decoration:underline;word-break:break-all;">${escapeHtml(input.inviteUrl)}</a></p>`;

  const html = renderArchivalEmailDocument({
    title: subject,
    preheader,
    bodyHtml,
    footerHtml,
  });

  const textLines: string[] = [`${siteTitle} — ${subtitleText}`, '', leadText, ''];
  if (previewKindLabel || previewDescription) {
    if (previewKindLabel) {
      textLines.push(pageTitle ? `${previewKindLabel}: ${pageTitle}` : previewKindLabel);
    }
    if (previewDescription) {
      textLines.push(previewDescription);
    }
    textLines.push('');
  }
  if (personalNote) {
    textLines.push(`Note from ${senderName ?? 'sender'}:`, personalNote, '');
  }
  textLines.push(`${ctaLabel}:`, input.inviteUrl, '', expiryNotice);

  return {
    subject,
    html,
    text: textLines.join('\n'),
  };
}
