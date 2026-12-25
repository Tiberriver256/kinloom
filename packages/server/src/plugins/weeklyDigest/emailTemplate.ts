import {
  type CompiledWeeklyDigest,
  DIGEST_SECTION_KINDS,
  type DigestBullet,
  type DigestBulletPreviewMedia,
  type DigestLinkedRecord,
  type DigestSection,
  type DigestSectionKind,
  MAX_BULLETS_PER_SECTION,
  MAX_TOTAL_BULLETS,
  type UpcomingDigestMilestone,
} from '@kinloom/core';
import {
  escapeHtml,
  renderArchivalCtaButtonHtml,
  renderArchivalEmailDocument,
  renderArchivalNoticeBoxHtml,
} from '../../email/archivalEmailPrimitives.js';

/** Hard UTF-8 byte ceiling for rendered HTML (80 KiB — safely below Gmail's 102 KB clip threshold). */
export const WEEKLY_DIGEST_HTML_MAX_BYTES = 81_920;

/** Placeholder preserved in frozen digest snapshots and substituted per-recipient at send time. */
export const UNSUBSCRIBE_URL_PLACEHOLDER = '{{UNSUBSCRIBE_URL}}';

/** Placeholder preserved in frozen digest snapshots for per-recipient personal salutation. */
export const DISPLAY_NAME_PLACEHOLDER = '{{DISPLAY_NAME}}';

/** Default cap on visible upcoming milestones before folding remainder into an overflow summary. */
export const MAX_VISIBLE_UPCOMING_MILESTONES = 10;

/** Hard cap on inline framed thumbnails per digest email to stay well below the 80 KiB HTML limit. */
export const MAX_DIGEST_THUMBNAILS = 6;

/** Pixel width and height for inline archival bullet thumbnails. */
export const DIGEST_THUMBNAIL_SIZE_PX = 76;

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
  /**
   * Optional resolver returning a signed HTTPS preview image URL for an eligible bullet thumbnail.
   * When omitted on `'private'` archives, thumbnails are omitted fail-closed so unauthenticated
   * `/media/*` URLs are never emitted.
   */
  readonly resolvePreviewMediaUrl?:
    | ((preview: DigestBulletPreviewMedia) => string | null | undefined)
    | undefined;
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

function resolveSafePreviewImageUrl(params: {
  readonly preview: DigestBulletPreviewMedia;
  readonly canonicalOrigin: string;
  readonly archiveMode: 'public' | 'private';
  readonly resolvePreviewMediaUrl?:
    | ((preview: DigestBulletPreviewMedia) => string | null | undefined)
    | undefined;
}): string | null {
  const { preview, canonicalOrigin, archiveMode, resolvePreviewMediaUrl } = params;
  if (resolvePreviewMediaUrl) {
    const raw = resolvePreviewMediaUrl(preview)?.trim();
    if (!raw) {
      return null;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' || parsed.origin !== canonicalOrigin) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }
  if (archiveMode !== 'public') {
    return null;
  }
  try {
    return resolveCanonicalPathUrl(canonicalOrigin, preview.path);
  } catch {
    return null;
  }
}

/**
 * Ranks thumbnail-eligible bullets so human-authored additions and stories receive priority
 * when capping inline thumbnails at `MAX_DIGEST_THUMBNAILS` (6).
 */
function compareThumbnailPriority(a: DigestBullet, b: DigestBullet): number {
  const aHuman = a.authorType === 'human' ? 1 : 0;
  const bHuman = b.authorType === 'human' ? 1 : 0;
  if (aHuman !== bHuman) {
    return bHuman - aHuman;
  }
  const sectionDiff = SECTION_PRIORITY[a.kind] - SECTION_PRIORITY[b.kind];
  if (sectionDiff !== 0) {
    return sectionDiff;
  }
  if (a.distinctPeopleCount !== b.distinctPeopleCount) {
    return b.distinctPeopleCount - a.distinctPeopleCount;
  }
  if (a.createdAt !== b.createdAt) {
    return b.createdAt > a.createdAt ? 1 : -1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function selectBulletThumbnails(params: {
  readonly sections: readonly MutableSection[];
  readonly canonicalOrigin: string;
  readonly archiveMode: 'public' | 'private';
  readonly resolvePreviewMediaUrl?:
    | ((preview: DigestBulletPreviewMedia) => string | null | undefined)
    | undefined;
}): ReadonlyMap<string, { readonly src: string; readonly alt: string; readonly targetHref: string }> {
  const candidates: Array<{
    readonly bullet: DigestBullet;
    readonly src: string;
    readonly alt: string;
    readonly targetHref: string;
  }> = [];

  for (const section of params.sections) {
    for (const bullet of section.bullets) {
      const preview = bullet.previewMedia;
      if (!preview) {
        continue;
      }
      const src = resolveSafePreviewImageUrl({
        preview,
        canonicalOrigin: params.canonicalOrigin,
        archiveMode: params.archiveMode,
        resolvePreviewMediaUrl: params.resolvePreviewMediaUrl,
      });
      if (!src) {
        continue;
      }
      let targetHref: string;
      try {
        targetHref = resolveCanonicalPathUrl(params.canonicalOrigin, preview.targetPath || '/');
      } catch {
        targetHref = resolveCanonicalPathUrl(params.canonicalOrigin, '/');
      }
      const alt = preview.alt.trim() || bullet.title.trim();
      candidates.push({ bullet, src, alt, targetHref });
    }
  }

  candidates.sort((a, b) => compareThumbnailPriority(a.bullet, b.bullet));
  const selected = new Map<
    string,
    { readonly src: string; readonly alt: string; readonly targetHref: string }
  >();
  for (const item of candidates.slice(0, MAX_DIGEST_THUMBNAILS)) {
    selected.set(item.bullet.id, {
      src: item.src,
      alt: item.alt,
      targetHref: item.targetHref,
    });
  }
  return selected;
}

function renderBulletHtml(
  bullet: DigestBullet,
  canonicalOrigin: string,
  thumbnail?: { readonly src: string; readonly alt: string; readonly targetHref: string }
): string {
  const notesHtml =
    bullet.notes && bullet.notes.trim().length > 0
      ? `<p class="kl-ink" style="margin:6px 0 0 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(bullet.notes.trim())}</p>`
      : '';
  const relatedHtml = renderRelatedRecordsHtml(
    bullet.linkedRecords,
    bullet.extraLinkedRecordCount,
    canonicalOrigin
  );
  const textColumnHtml = [
    `<p class="kl-ink" style="margin:0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;font-weight:600;color:#23272E;">${escapeHtml(bullet.title)}</p>`,
    notesHtml,
    `<p class="kl-muted" style="margin:4px 0 0 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">&mdash; ${escapeHtml(bullet.attribution)}</p>`,
    relatedHtml,
  ].join('');

  if (thumbnail) {
    const thumbSize = DIGEST_THUMBNAIL_SIZE_PX;
    const frameWidth = thumbSize + 10;
    const escapedSrc = escapeHtml(thumbnail.src);
    const escapedAlt = escapeHtml(thumbnail.alt);
    const escapedTargetHref = escapeHtml(thumbnail.targetHref);
    return [
      `<tr data-digest-bullet="${escapeHtml(bullet.id)}" data-digest-has-thumbnail="true">`,
      '<td style="padding:0 0 18px 0;">',
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">',
      '<tr>',
      `<td width="${frameWidth}" valign="top" style="width:${frameWidth}px;vertical-align:top;padding:0 16px 0 0;">`,
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="${frameWidth}" style="width:${frameWidth}px;border-collapse:separate;">`,
      '<tr>',
      `<td class="kl-thumb-frame" style="padding:4px;background-color:#FFFFFF;border:1px solid #EAE1CE;border-radius:6px;line-height:0;font-size:0;">`,
      `<a href="${escapedTargetHref}" style="display:block;text-decoration:none;border:0;">`,
      `<img src="${escapedSrc}" alt="${escapedAlt}" width="${thumbSize}" height="${thumbSize}" style="display:block;width:${thumbSize}px;height:${thumbSize}px;object-fit:cover;border-radius:4px;border:0;outline:none;text-decoration:none;font-size:12px;line-height:1.3;color:#4E4A42;">`,
      '</a>',
      '</td>',
      '</tr>',
      '</table>',
      '</td>',
      '<td valign="top" style="vertical-align:top;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">',
      textColumnHtml,
      '</td>',
      '</tr>',
      '</table>',
      '</td>',
      '</tr>',
    ].join('');
  }

  return [
    `<tr data-digest-bullet="${escapeHtml(bullet.id)}">`,
    '<td style="padding:0 0 18px 0;font-size:17px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">',
    textColumnHtml,
    '</td>',
    '</tr>',
  ].join('');
}

function renderSectionHtml(
  section: MutableSection,
  canonicalOrigin: string,
  thumbnailsByBulletId: ReadonlyMap<
    string,
    { readonly src: string; readonly alt: string; readonly targetHref: string }
  >
): string {
  if (section.bullets.length === 0 && section.overflowCount === 0) {
    return '';
  }

  const bulletsHtml = section.bullets
    .map((bullet) => renderBulletHtml(bullet, canonicalOrigin, thumbnailsByBulletId.get(bullet.id)))
    .join('');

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

function renderEmailHtml(params: {
  readonly digest: CompiledWeeklyDigest;
  readonly sections: readonly MutableSection[];
  readonly upcomingMilestones: MutableMilestonesBlock;
  readonly canonicalOrigin: string;
  readonly siteTitle: string;
  readonly archiveMode: 'public' | 'private';
  readonly displayName: string | null;
  readonly unsubscribeTarget: string;
  readonly resolvePreviewMediaUrl?:
    | ((preview: DigestBulletPreviewMedia) => string | null | undefined)
    | undefined;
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
    resolvePreviewMediaUrl,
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

  const thumbnailsByBulletId = selectBulletThumbnails({
    sections,
    canonicalOrigin,
    archiveMode,
    resolvePreviewMediaUrl,
  });
  const sectionsHtml = sections
    .map((section) => renderSectionHtml(section, canonicalOrigin, thumbnailsByBulletId))
    .join('');
  const milestonesHtml = renderUpcomingMilestonesHtml(upcomingMilestones, canonicalOrigin);

  const privateNoteHtml =
    archiveMode === 'private'
      ? renderArchivalNoticeBoxHtml({
          message: PRIVATE_ARCHIVE_SIGN_IN_NOTE,
          dataAttributes: { 'data-private-archive-note': 'true' },
        })
      : '';

  const unsubscribeHref =
    unsubscribeTarget === UNSUBSCRIBE_URL_PLACEHOLDER
      ? UNSUBSCRIBE_URL_PLACEHOLDER
      : escapeHtml(unsubscribeTarget);

  const bodyHtml = [
    `<h1 class="kl-heading" style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:1.3;mso-line-height-rule:exactly;font-weight:700;color:#1B2A41;">${escapeHtml(siteTitle)}</h1>`,
    `<p class="kl-muted" style="margin:0 0 22px 0;font-size:15px;line-height:1.5;mso-line-height-rule:exactly;color:#4E4A42;">Weekly Family Updates &middot; ${escapeHtml(digest.dateRange)}</p>`,
    salutationHtml,
    sectionsHtml,
    milestonesHtml,
    privateNoteHtml,
    renderArchivalCtaButtonHtml({
      url: archiveHomeUrl,
      label: 'Open the Family Archive',
    }),
  ].join('');

  const footerHtml = [
    `<p class="kl-ink" style="margin:0 0 12px 0;font-size:15px;line-height:1.65;mso-line-height-rule:exactly;color:#23272E;">${escapeHtml(WARM_REPLY_PROMPT)}</p>`,
    `<p class="kl-muted" style="margin:0;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;color:#4E4A42;">You are receiving this weekly summary from ${escapeHtml(siteTitle)}. <a class="kl-link" href="${unsubscribeHref}" style="color:#1D4E89;text-decoration:underline;font-size:14px;line-height:1.65;mso-line-height-rule:exactly;">Unsubscribe from weekly updates</a></p>`,
  ].join('');

  return renderArchivalEmailDocument({
    title: digest.subject,
    preheader,
    preheaderDataAttributes: { 'data-digest-preheader': 'true' },
    bodyHtml,
    footerHtml,
    footerDataAttributes: { 'data-digest-footer': 'true' },
  });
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
    resolvePreviewMediaUrl: options.resolvePreviewMediaUrl,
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
      resolvePreviewMediaUrl: options.resolvePreviewMediaUrl,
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
