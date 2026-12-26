import type { UserRole } from '@kinloom/core';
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
  const siteTitle = input.siteTitle.trim() || 'Family Archive';
  const recipientName = input.recipientName.trim() || 'Family Member';
  const addedByName = input.addedByName?.trim() || null;
  const roleInfo = describeMemberRole(input.role);

  const subject = `Welcome to ${siteTitle}`;
  const preheader = `You have been enrolled as a ${roleInfo.label} in ${siteTitle}.`;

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
  const siteTitle = input.siteTitle.trim() || 'Family Archive';
  const senderName = input.senderName?.trim() || null;
  const pageTitle = input.pageTitle?.trim() || null;
  const inviteLabel = input.inviteLabel?.trim() || null;
  const personalNote = input.personalNote?.trim() || null;
  const isGuestInvite = input.isGuestInvite !== false;

  const subject = pageTitle ? `${pageTitle} — ${siteTitle}` : `You are invited to ${siteTitle}`;

  const preheader = pageTitle
    ? senderName
      ? `${senderName} shared "${pageTitle}" from ${siteTitle}.`
      : `Explore "${pageTitle}" in ${siteTitle}.`
    : senderName
      ? `${senderName} invited you to explore ${siteTitle}.`
      : `Explore ${siteTitle} with your family invitation link.`;

  const subtitleText = pageTitle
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

  const personalNoteHtml = personalNote
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:0 0 18px 0;"><tr><td class="kl-note" style="padding:14px 16px;background-color:#F5EFE2;border-left:3px solid #1B2A41;border-radius:4px;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;white-space:pre-line;">${escapeHtml(personalNote)}</td></tr></table>`
    : '';

  const formattedExpiry = input.expiresAt ? formatExpiryDateUtc(input.expiresAt) : null;
  const expiryNotice = !isGuestInvite
    ? 'Because this is a private family archive, you will need to sign in with an enrolled family account to view this page.'
    : formattedExpiry
      ? `This private family invitation link stays active until ${formattedExpiry} and can be revoked at any time by an archive administrator.`
      : 'This private family invitation link can be used to browse the archive as a guest or enroll your email, and can be revoked at any time by an archive administrator.';

  const ctaLabel = pageTitle ? 'Open Shared Page' : 'Open Family Archive';

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">${escapeHtml(subtitleText)}</p>`,
    `<p class="kl-ink" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(leadText)}</p>`,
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
