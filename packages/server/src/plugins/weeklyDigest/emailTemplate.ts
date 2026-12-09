import {
  type CompiledWeeklyDigest,
  DIGEST_SECTION_KINDS,
  type DigestBullet,
  type DigestLinkedRecord,
  type DigestSection,
  type DigestSectionKind,
  MAX_BULLETS_PER_SECTION,
  MAX_TOTAL_BULLETS,
  type UpcomingDigestMilestone,
} from '@kinloom/core';

/** Hard UTF-8 byte ceiling for rendered HTML (80 KiB — safely below Gmail's 102 KB clip threshold). */
export const WEEKLY_DIGEST_HTML_MAX_BYTES = 81_920;

/** Placeholder preserved in frozen digest snapshots and substituted per-recipient at send time. */
export const UNSUBSCRIBE_URL_PLACEHOLDER = '{{UNSUBSCRIBE_URL}}';

/** Placeholder preserved in frozen digest snapshots for per-recipient personal salutation. */
export const DISPLAY_NAME_PLACEHOLDER = '{{DISPLAY_NAME}}';

/** Default cap on visible upcoming milestones before folding remainder into an overflow summary. */
export const MAX_VISIBLE_UPCOMING_MILESTONES = 10;

export interface WeeklyDigestEmailRenderOptions {
  /** Canonical HTTPS archive origin (e.g. `https://archive.example.org`). */
  readonly siteOrigin: string;
  /** Human-readable archive title (e.g. `The Jones Family Archive`). */
  readonly siteTitle: string;
  /** Archive access mode; `'private'` adds a calm sign-in expectation note above the primary CTA. */
  readonly archiveMode: 'public' | 'private';
  /** Optional recipient display name for `Hi ${displayName},` salutation; omitted cleanly when null/empty. */
  readonly displayName?: string | null | undefined;
  /** Per-recipient HTTPS unsubscribe URL, or `{{UNSUBSCRIBE_URL}}` (default) for frozen snapshots. */
  readonly unsubscribeUrl?: string | undefined;
  /** Optional Reply-To email address (used for metadata context alongside the warm reply footer). */
  readonly replyToEmail?: string | null | undefined;
  /** Optional override for the HTML UTF-8 byte ceiling (defaults to `81_920`). */
  readonly maxHtmlBytes?: number | undefined;
}

export interface RenderedWeeklyDigestEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly htmlBytes: number;
  readonly trimmedCount: number;
}

interface MutableSection {
  readonly kind: DigestSectionKind;
  readonly heading: string;
  bullets: DigestBullet[];
  readonly totalCount: number;
  overflowCount: number;
  overflowLabel: string | null;
  overflowPath: string | null;
}

const SECTION_DEFAULT_HEADINGS: Readonly<Record<DigestSectionKind, string>> = {
  addition: 'New People, Places & Photos',
  story: 'New Stories & Memories',
  research: 'New Research & Sources',
  fix: 'Corrections & Fixes',
};

const OVERFLOW_NOUNS: Readonly<
  Record<DigestSectionKind, { readonly singular: string; readonly plural: string }>
> = {
  addition: { singular: 'new addition', plural: 'new additions' },
  story: { singular: 'story update', plural: 'story updates' },
  research: { singular: 'research update', plural: 'research updates' },
  fix: { singular: 'correction', plural: 'corrections' },
};

const SECTION_PRIORITY: Readonly<Record<DigestSectionKind, number>> = {
  addition: 0,
  story: 1,
  research: 2,
  fix: 3,
};

const PRIVATE_ARCHIVE_SIGN_IN_NOTE =
  'Because this is a private family archive, you may be asked to sign in with your email to read full records.';

const WARM_REPLY_PROMPT = 'Have a memory or correction to share? Reply to this email.';

const UTF8_ENCODER = new TextEncoder();

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally rejects ASCII control chars in paths
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function normalizeSiteOrigin(rawOrigin: string): string {
  const trimmed = rawOrigin.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid siteOrigin URL: ${rawOrigin}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`siteOrigin must use HTTPS (received ${parsed.protocol})`);
  }
  return parsed.origin;
}

function resolveCanonicalPathUrl(canonicalOrigin: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    CONTROL_CHARS_RE.test(trimmed)
  ) {
    throw new Error(`Invalid relative archive path: ${rawPath}`);
  }
  const resolved = new URL(trimmed, canonicalOrigin);
  if (resolved.protocol !== 'https:' || resolved.origin !== canonicalOrigin) {
    throw new Error(`Resolved URL escaped canonical origin: ${resolved.toString()}`);
  }
  return resolved.toString();
}

function resolveUnsubscribeTarget(rawUnsubscribeUrl: string | undefined): string {
  const value = rawUnsubscribeUrl?.trim();
  if (!value || value === UNSUBSCRIBE_URL_PLACEHOLDER) {
    return UNSUBSCRIBE_URL_PLACEHOLDER;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid unsubscribeUrl: ${rawUnsubscribeUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`unsubscribeUrl must use HTTPS (received ${parsed.protocol})`);
  }
  return parsed.toString();
}

function formatOverflowLabel(kind: DigestSectionKind, overflowCount: number): string {
  const noun = OVERFLOW_NOUNS[kind];
  return `+${overflowCount} more ${overflowCount === 1 ? noun.singular : noun.plural} — View all in Recent Changes`;
}

function buildOverflowPath(windowStart: string, windowEnd: string, kind: DigestSectionKind): string {
  return `/changes?from=${encodeURIComponent(windowStart)}&to=${encodeURIComponent(windowEnd)}&change_kind=${kind}`;
}

/**
 * Ranks higher-priority bullets first: human edits before agent edits, more distinct people
 * before fewer, newer timestamps before older, then deterministic lexical ID order.
 */
function compareBulletPriority(a: DigestBullet, b: DigestBullet): number {
  const aHuman = a.authorType === 'human' ? 1 : 0;
  const bHuman = b.authorType === 'human' ? 1 : 0;
  if (aHuman !== bHuman) {
    return bHuman - aHuman;
  }
  if (a.distinctPeopleCount !== b.distinctPeopleCount) {
    return b.distinctPeopleCount - a.distinctPeopleCount;
  }
  if (a.createdAt !== b.createdAt) {
    return b.createdAt > a.createdAt ? 1 : -1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? -1 : 1;
  }
  return SECTION_PRIORITY[a.kind] - SECTION_PRIORITY[b.kind];
}

function normalizeSections(digest: CompiledWeeklyDigest): {
  sections: MutableSection[];
  initialTrimmedCount: number;
} {
  const byKind = new Map<DigestSectionKind, DigestSection>();
  for (const section of digest.sections) {
    if (!byKind.has(section.kind)) {
      byKind.set(section.kind, section);
    }
  }

  let initialTrimmedCount = 0;
  const sections: MutableSection[] = [];

  // Enforce canonical section order and <= 5 bullets per section
  for (const kind of DIGEST_SECTION_KINDS) {
    const src = byKind.get(kind);
    if (!src) {
      continue;
    }
    const sortedBullets = [...src.bullets].toSorted(compareBulletPriority);
    const visible = sortedBullets.slice(0, MAX_BULLETS_PER_SECTION);
    const excessFromSection = sortedBullets.length - visible.length;
    initialTrimmedCount += excessFromSection;

    const overflowCount = Math.max(0, src.overflowCount) + excessFromSection;
    const overflowLabel =
      overflowCount > 0
        ? excessFromSection > 0 || !src.overflowLabel
          ? formatOverflowLabel(kind, overflowCount)
          : src.overflowLabel
        : null;
    const overflowPath =
      overflowCount > 0
        ? (src.overflowPath ?? buildOverflowPath(digest.windowStart, digest.windowEnd, kind))
        : null;

    sections.push({
      kind,
      heading: src.heading.trim() || SECTION_DEFAULT_HEADINGS[kind],
      bullets: visible,
      totalCount: Math.max(src.totalCount, visible.length + overflowCount),
      overflowCount,
      overflowLabel,
      overflowPath,
    });
  }

  // Enforce <= 15 total visible bullets across all sections
  const countVisible = (): number => sections.reduce((sum, s) => sum + s.bullets.length, 0);
  while (countVisible() > MAX_TOTAL_BULLETS) {
    if (!trimLowestRankedBullet(sections, digest.windowStart, digest.windowEnd)) {
      break;
    }
    initialTrimmedCount += 1;
  }

  return { sections, initialTrimmedCount };
}

/**
 * Removes the single lowest-ranked visible bullet across all sections and folds it
 * into its section's overflow link. Returns `true` if a bullet was trimmed.
 */
function trimLowestRankedBullet(sections: MutableSection[], windowStart: string, windowEnd: string): boolean {
  let worstSection: MutableSection | null = null;
  let worstIndex = -1;
  let worstBullet: DigestBullet | null = null;

  for (const section of sections) {
    for (let i = 0; i < section.bullets.length; i += 1) {
      const candidate = section.bullets[i];
      if (!candidate) {
        continue;
      }
      if (!worstBullet || !worstSection) {
        worstBullet = candidate;
        worstSection = section;
        worstIndex = i;
        continue;
      }
      const cmp = compareBulletPriority(candidate, worstBullet);
      // Higher cmp means candidate is lower priority than worstBullet; break ties toward later sections
      if (cmp > 0 || (cmp === 0 && SECTION_PRIORITY[section.kind] >= SECTION_PRIORITY[worstSection.kind])) {
        worstBullet = candidate;
        worstSection = section;
        worstIndex = i;
      }
    }
  }

  if (!worstSection || worstIndex < 0) {
    return false;
  }

  worstSection.bullets.splice(worstIndex, 1);
  worstSection.overflowCount += 1;
  worstSection.overflowLabel = formatOverflowLabel(worstSection.kind, worstSection.overflowCount);
  worstSection.overflowPath =
    worstSection.overflowPath ?? buildOverflowPath(windowStart, windowEnd, worstSection.kind);
  return true;
}

function buildPreheader(digest: CompiledWeeklyDigest, siteTitle: string): string {
  const count = digest.totalSubstantiveItems;
  const noun = count === 1 ? 'update' : 'updates';
  return `${count} family archive ${noun} in ${siteTitle} (${digest.dateRange}).`;
}

function renderRelatedRecordsHtml(
  records: readonly DigestLinkedRecord[],
  extraCount: number,
  canonicalOrigin: string
): string {
  if (records.length === 0) {
    return '';
  }
  const parts = records.map((record) => {
    const href = escapeHtml(resolveCanonicalPathUrl(canonicalOrigin, record.path));
    return `<a class="kl-link" href="${href}" style="color:#1D4E89;text-decoration:underline;">${escapeHtml(record.label)}</a>`;
  });
  if (extraCount > 0) {
    parts.push(`<span class="kl-muted" style="color:#4E4A42;">+${extraCount} more</span>`);
  }
  return `<p class="kl-muted" style="margin:6px 0 0 0;font-size:15px;line-height:1.8;mso-line-height-rule:exactly;color:#4E4A42;">Related: ${parts.join(' &middot; ')}</p>`;
}

function renderBulletHtml(bullet: DigestBullet, canonicalOrigin: string): string {
  const notesHtml =
    bullet.notes && bullet.notes.trim().length > 0
      ? `<p class="kl-ink" style="margin:6px 0 0 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(bullet.notes.trim())}</p>`
      : '';
  const relatedHtml = renderRelatedRecordsHtml(
    bullet.linkedRecords,
    bullet.extraLinkedRecordCount,
    canonicalOrigin
  );
  return [
    `<tr data-digest-bullet="${escapeHtml(bullet.id)}">`,
    '<td style="padding:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">',
    `<p class="kl-ink" style="margin:0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;font-weight:600;color:#23272E;">${escapeHtml(bullet.title)}</p>`,
    notesHtml,
    `<p class="kl-muted" style="margin:4px 0 0 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">&mdash; ${escapeHtml(bullet.attribution)}</p>`,
    relatedHtml,
    '</td>',
    '</tr>',
  ].join('');
}

function renderSectionHtml(section: MutableSection, canonicalOrigin: string): string {
  if (section.bullets.length === 0 && section.overflowCount === 0) {
    return '';
  }

  const bulletsHtml = section.bullets.map((bullet) => renderBulletHtml(bullet, canonicalOrigin)).join('');

  const overflowHtml =
    section.overflowCount > 0 && section.overflowLabel && section.overflowPath
      ? `<tr><td style="padding:2px 0 8px 0;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;"><a class="kl-link" href="${escapeHtml(resolveCanonicalPathUrl(canonicalOrigin, section.overflowPath))}" style="color:#1D4E89;text-decoration:underline;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;">${escapeHtml(section.overflowLabel)}</a></td></tr>`
      : '';

  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" data-digest-section="${section.kind}" style="width:100%;border-collapse:collapse;margin:0 0 24px 0;">`,
    '<tr>',
    '<td class="kl-divider" style="padding:0 0 10px 0;border-bottom:1px solid #EAE1CE;">',
    `<h2 class="kl-heading" style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:21px;line-height:1.35;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(section.heading)}</h2>`,
    '</td>',
    '</tr>',
    '<tr><td style="padding:14px 0 0 0;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">',
    bulletsHtml,
    overflowHtml,
    '</table>',
    '</td></tr>',
    '</table>',
  ].join('');
}

const SALUTATION_HTML_SUFFIX = `>Hi ${DISPLAY_NAME_PLACEHOLDER},</p>`;
const SALUTATION_ATTR = 'data-digest-salutation="true"';
const SALUTATION_TEXT_PLACEHOLDER_RE = /Hi \{\{DISPLAY_NAME\}\},\r?\n(?:\r?\n)?/g;

function stripSalutationPlaceholderHtml(html: string): string {
  let result = '';
  let cursor = 0;

  while (cursor < html.length) {
    const suffixIndex = html.indexOf(SALUTATION_HTML_SUFFIX, cursor);
    if (suffixIndex === -1) {
      result += html.slice(cursor);
      break;
    }

    const segment = html.slice(cursor, suffixIndex);
    const openRel = segment.lastIndexOf('<p');
    const nextChar = openRel >= 0 ? segment.charCodeAt(openRel + 2) : -1;
    const isWordBoundary =
      nextChar === 32 || nextChar === 9 || nextChar === 10 || nextChar === 13 || nextChar === 12;

    if (
      openRel >= 0 &&
      isWordBoundary &&
      segment.indexOf('>', openRel) === -1 &&
      segment.indexOf(SALUTATION_ATTR, openRel) !== -1
    ) {
      result += segment.slice(0, openRel);
    } else {
      result += segment + SALUTATION_HTML_SUFFIX;
    }

    cursor = suffixIndex + SALUTATION_HTML_SUFFIX.length;
  }

  return result;
}

/**
 * Substitutes `{{DISPLAY_NAME}}` in frozen HTML and plain-text digest templates.
 * Escapes HTML entities in the HTML body, and omits the entire salutation block cleanly
 * when `displayName` is null or blank.
 */
export function applyRecipientSalutation(params: {
  readonly html: string;
  readonly text: string;
  readonly displayName: string | null | undefined;
}): { readonly html: string; readonly text: string } {
  const trimmed = params.displayName?.trim() ?? '';
  if (trimmed.length === 0) {
    return {
      html: stripSalutationPlaceholderHtml(params.html),
      text: params.text.replace(SALUTATION_TEXT_PLACEHOLDER_RE, ''),
    };
  }
  return {
    html: params.html.replaceAll(DISPLAY_NAME_PLACEHOLDER, escapeHtml(trimmed)),
    text: params.text.replaceAll(DISPLAY_NAME_PLACEHOLDER, trimmed),
  };
}

interface MutableMilestonesBlock {
  items: UpcomingDigestMilestone[];
  overflowCount: number;
}

function normalizeUpcomingMilestones(
  milestones: readonly UpcomingDigestMilestone[] | undefined
): MutableMilestonesBlock {
  if (!milestones || milestones.length === 0) {
    return { items: [], overflowCount: 0 };
  }
  const visible = milestones.slice(0, MAX_VISIBLE_UPCOMING_MILESTONES);
  return {
    items: [...visible],
    overflowCount: Math.max(0, milestones.length - visible.length),
  };
}

function renderUpcomingMilestonesHtml(block: MutableMilestonesBlock, canonicalOrigin: string): string {
  if (block.items.length === 0 && block.overflowCount === 0) {
    return '';
  }

  const rowsHtml = block.items
    .map((m) => {
      const href = escapeHtml(resolveCanonicalPathUrl(canonicalOrigin, m.canonicalPath));
      const yearLabel = m.originYear > 0 ? ` (${m.originYear})` : '';
      return [
        `<tr data-digest-milestone="${escapeHtml(m.id)}">`,
        '<td style="padding:0 0 12px 0;font-size:16px;line-height:1.6;mso-line-height-rule:exactly;color:#23272E;">',
        `<span class="kl-muted" style="font-weight:600;color:#4E4A42;">${escapeHtml(m.displayDate)}</span>`,
        ' &middot; ',
        `<a class="kl-link" href="${href}" style="color:#1D4E89;text-decoration:underline;font-weight:600;">${escapeHtml(m.title)}</a>`,
        `<span class="kl-muted" style="color:#4E4A42;">${escapeHtml(yearLabel)}</span>`,
        '</td>',
        '</tr>',
      ].join('');
    })
    .join('');

  const overflowHtml =
    block.overflowCount > 0
      ? `<tr><td style="padding:2px 0 6px 0;font-size:15px;line-height:1.6;mso-line-height-rule:exactly;"><a class="kl-link" href="${escapeHtml(resolveCanonicalPathUrl(canonicalOrigin, '/'))}" style="color:#1D4E89;text-decoration:underline;">+${block.overflowCount} more upcoming ${block.overflowCount === 1 ? 'milestone' : 'milestones'} in the archive</a></td></tr>`
      : '';

  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" data-digest-section="upcoming_milestones" style="width:100%;border-collapse:collapse;margin:0 0 24px 0;">',
    '<tr>',
    '<td class="kl-divider" style="padding:0 0 10px 0;border-bottom:1px solid #EAE1CE;">',
    '<h2 class="kl-heading" style="margin:0;font-family:Georgia,\'Times New Roman\',serif;font-size:21px;line-height:1.35;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">Upcoming Family Milestones</h2>',
    '</td>',
    '</tr>',
    '<tr><td style="padding:14px 0 0 0;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">',
    rowsHtml,
    overflowHtml,
    '</table>',
    '</td></tr>',
    '</table>',
  ].join('');
}

function renderPrimaryCtaHtml(archiveHomeUrl: string): string {
  const escapedUrl = escapeHtml(archiveHomeUrl);
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:8px 0 24px 0;">',
    '<tr>',
    '<td align="center" style="padding:0;">',
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${escapedUrl}" style="height:48px;v-text-anchor:middle;width:280px;" arcsize="10%" strokecolor="#1B2A41" fillcolor="#1B2A41"><w:anchorlock/><center style="color:#FCF9F2;font-family:Arial,sans-serif;font-size:17px;font-weight:bold;">Open the Family Archive</center></v:roundrect><![endif]-->`,
    '<!--[if !mso]><!-->',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">',
    '<tr>',
    '<td class="kl-cta-cell" align="center" bgcolor="#1B2A41" style="background-color:#1B2A41;border-radius:6px;">',
    `<a class="kl-cta" href="${escapedUrl}" style="display:inline-block;min-height:48px;line-height:48px;padding:0 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:17px;font-weight:700;color:#FCF9F2;background-color:#1B2A41;text-decoration:none;border-radius:6px;mso-line-height-rule:exactly;">Open the Family Archive</a>`,
    '</td>',
    '</tr>',
    '</table>',
    '<!--<![endif]-->',
    '</td>',
    '</tr>',
    '</table>',
  ].join('');
}

function renderEmailHtml(params: {
  readonly digest: CompiledWeeklyDigest;
  readonly sections: readonly MutableSection[];
  readonly upcomingMilestones: MutableMilestonesBlock;
  readonly canonicalOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly displayName: string | null;
  readonly unsubscribeTarget: string;
}): string {
  const {
    digest,
    sections,
    upcomingMilestones,
    canonicalOrigin,
    siteTitle,
    archiveMode,
    displayName,
    unsubscribeTarget,
  } = params;

  const archiveHomeUrl = resolveCanonicalPathUrl(canonicalOrigin, '/');
  const preheader = buildPreheader(digest, siteTitle);
  const salutationNameHtml =
    displayName === DISPLAY_NAME_PLACEHOLDER
      ? DISPLAY_NAME_PLACEHOLDER
      : displayName
        ? escapeHtml(displayName)
        : null;
  const salutationHtml = salutationNameHtml
    ? `<p class="kl-ink" data-digest-salutation="true" style="margin:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">Hi ${salutationNameHtml},</p>`
    : '';

  const sectionsHtml = sections.map((section) => renderSectionHtml(section, canonicalOrigin)).join('');
  const milestonesHtml = renderUpcomingMilestonesHtml(upcomingMilestones, canonicalOrigin);

  const privateNoteHtml =
    archiveMode === 'private'
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;margin:4px 0 18px 0;"><tr><td class="kl-note" data-private-archive-note="true" style="padding:14px 16px;background-color:#F5EFE2;border:1px solid #EAE1CE;border-radius:6px;font-size:16px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(PRIVATE_ARCHIVE_SIGN_IN_NOTE)}</td></tr></table>`
      : '';

  const unsubscribeHref =
    unsubscribeTarget === UNSUBSCRIBE_URL_PLACEHOLDER
      ? UNSUBSCRIBE_URL_PLACEHOLDER
      : escapeHtml(unsubscribeTarget);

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
    `<title>${escapeHtml(digest.subject)}</title>`,
    '<!--[if gte mso 9]><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->',
    `<style>${styles}</style>`,
    '</head>',
    '<body class="kl-canvas" style="margin:0;padding:0;background-color:#F5EFE2;color:#23272E;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;-webkit-text-size-adjust:100%;">',
    `<div data-digest-preheader="true" style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:14px;line-height:1.4;color:#F5EFE2;">${escapeHtml(preheader)}</div>`,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="kl-canvas" style="width:100%;border-collapse:collapse;background-color:#F5EFE2;">',
    '<tr>',
    '<td align="center" style="padding:24px 12px;">',
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="580" class="kl-card" style="width:100%;max-width:580px;border-collapse:collapse;background-color:#FCF9F2;border:1px solid #EAE1CE;border-radius:8px;">',
    '<tr>',
    '<td style="padding:28px 24px 20px 24px;">',
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Weekly Family Updates &middot; ${escapeHtml(digest.dateRange)}</p>`,
    salutationHtml,
    sectionsHtml,
    milestonesHtml,
    privateNoteHtml,
    renderPrimaryCtaHtml(archiveHomeUrl),
    '</td>',
    '</tr>',
    '<tr>',
    '<td class="kl-divider" data-digest-footer="true" style="padding:20px 24px 26px 24px;border-top:1px solid #EAE1CE;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">',
    `<p class="kl-ink" style="margin:0 0 12px 0;font-size:15px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(WARM_REPLY_PROMPT)}</p>`,
    `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You are receiving this weekly summary from ${escapeHtml(siteTitle)}. <a class="kl-link" href="${unsubscribeHref}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;">Unsubscribe from weekly updates</a></p>`,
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

function renderEmailText(params: {
  readonly digest: CompiledWeeklyDigest;
  readonly sections: readonly MutableSection[];
  readonly upcomingMilestones: MutableMilestonesBlock;
  readonly canonicalOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly displayName: string | null;
  readonly unsubscribeTarget: string;
}): string {
  const {
    digest,
    sections,
    upcomingMilestones,
    canonicalOrigin,
    siteTitle,
    archiveMode,
    displayName,
    unsubscribeTarget,
  } = params;

  const lines: string[] = [];
  lines.push(`${siteTitle} — Weekly Family Updates (${digest.dateRange})`);
  lines.push('');

  if (displayName) {
    lines.push(`Hi ${displayName},`);
    lines.push('');
  }

  for (const section of sections) {
    if (section.bullets.length === 0 && section.overflowCount === 0) {
      continue;
    }
    lines.push(section.heading.toUpperCase());
    lines.push('-'.repeat(Math.min(section.heading.length, 48)));
    for (const bullet of section.bullets) {
      lines.push(`* ${bullet.title} — ${bullet.attribution}`);
      if (bullet.notes && bullet.notes.trim().length > 0) {
        lines.push(`  ${bullet.notes.trim()}`);
      }
      if (bullet.linkedRecords.length > 0) {
        lines.push('  Related:');
        for (const record of bullet.linkedRecords) {
          lines.push(`  - ${record.label}`);
          lines.push(resolveCanonicalPathUrl(canonicalOrigin, record.path));
        }
        if (bullet.extraLinkedRecordCount > 0) {
          lines.push(`  (+${bullet.extraLinkedRecordCount} more)`);
        }
      }
      lines.push('');
    }
    if (section.overflowCount > 0 && section.overflowLabel && section.overflowPath) {
      lines.push(section.overflowLabel);
      lines.push(resolveCanonicalPathUrl(canonicalOrigin, section.overflowPath));
      lines.push('');
    }
  }

  if (upcomingMilestones.items.length > 0 || upcomingMilestones.overflowCount > 0) {
    lines.push('UPCOMING FAMILY MILESTONES');
    lines.push('--------------------------');
    for (const m of upcomingMilestones.items) {
      const yearLabel = m.originYear > 0 ? ` (${m.originYear})` : '';
      lines.push(`* ${m.displayDate} — ${m.title}${yearLabel}`);
      lines.push(`  ${resolveCanonicalPathUrl(canonicalOrigin, m.canonicalPath)}`);
    }
    if (upcomingMilestones.overflowCount > 0) {
      lines.push(
        `+${upcomingMilestones.overflowCount} more upcoming ${upcomingMilestones.overflowCount === 1 ? 'milestone' : 'milestones'} in the archive`
      );
      lines.push(resolveCanonicalPathUrl(canonicalOrigin, '/'));
    }
    lines.push('');
  }

  if (archiveMode === 'private') {
    lines.push(PRIVATE_ARCHIVE_SIGN_IN_NOTE);
    lines.push('');
  }

  lines.push('Open the Family Archive:');
  lines.push(resolveCanonicalPathUrl(canonicalOrigin, '/'));
  lines.push('');
  lines.push(WARM_REPLY_PROMPT);
  lines.push('');
  lines.push('Unsubscribe from weekly updates:');
  lines.push(unsubscribeTarget);

  return lines.join('\n');
}

/**
 * Renders a compiled weekly digest into accessible Light/Dark `text/html` and matching
 * `text/plain` email bodies while strictly enforcing the `< 80 KB` (`81_920` bytes UTF-8)
 * HTML ceiling by iteratively moving lowest-ranked items into per-section overflow links.
 */
export function renderWeeklyDigestEmail(
  digest: CompiledWeeklyDigest,
  options: WeeklyDigestEmailRenderOptions
): RenderedWeeklyDigestEmail {
  const canonicalOrigin = normalizeSiteOrigin(options.siteOrigin);
  const siteTitle = options.siteTitle.trim() || 'Family Archive';
  const displayName = options.displayName?.trim() || null;
  const unsubscribeTarget = resolveUnsubscribeTarget(options.unsubscribeUrl);
  const maxHtmlBytes = options.maxHtmlBytes ?? WEEKLY_DIGEST_HTML_MAX_BYTES;

  const { sections, initialTrimmedCount } = normalizeSections(digest);
  const upcomingMilestones = normalizeUpcomingMilestones(digest.upcomingMilestones);
  let trimmedCount = initialTrimmedCount + upcomingMilestones.overflowCount;

  let html = renderEmailHtml({
    digest,
    sections,
    upcomingMilestones,
    canonicalOrigin,
    siteTitle,
    archiveMode: options.archiveMode,
    displayName,
    unsubscribeTarget,
  });
  let htmlBytes = utf8ByteLength(html);

  while (htmlBytes >= maxHtmlBytes) {
    let trimmed = false;
    if (upcomingMilestones.items.length > 0) {
      upcomingMilestones.items.pop();
      upcomingMilestones.overflowCount += 1;
      trimmed = true;
    } else if (upcomingMilestones.overflowCount > 0) {
      upcomingMilestones.overflowCount = 0;
      trimmed = true;
    } else {
      trimmed = trimLowestRankedBullet(sections, digest.windowStart, digest.windowEnd);
    }
    if (!trimmed) {
      break;
    }
    trimmedCount += 1;
    html = renderEmailHtml({
      digest,
      sections,
      upcomingMilestones,
      canonicalOrigin,
      siteTitle,
      archiveMode: options.archiveMode,
      displayName,
      unsubscribeTarget,
    });
    htmlBytes = utf8ByteLength(html);
  }

  const text = renderEmailText({
    digest,
    sections,
    upcomingMilestones,
    canonicalOrigin,
    siteTitle,
    archiveMode: options.archiveMode,
    displayName,
    unsubscribeTarget,
  });

  return {
    subject: digest.subject,
    html,
    text,
    htmlBytes,
    trimmedCount,
  };
}
