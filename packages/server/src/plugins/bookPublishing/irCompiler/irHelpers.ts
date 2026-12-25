import {
  type BookIrCropInsets,
  type BookIrDigitalArchive,
  type BookIrEventItem,
  type BookIrExhibitionPlateCard,
  type BookIrFrontispiece,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrPersonDossier,
  type MediaCalloutBbox,
  type MediaItem,
  resolveSeoCanonicalOrigin,
} from '@kinloom/core';
import { cleanArchivalCaptionText, formatUniquePlateMeta } from '../bookArchivalText.js';
import { parseImageDataUriDimensions } from '../bookDataModel.js';
import { QR_MAX_UTF8_BYTES } from '../qrCodeSvg.js';
import type { BookEdition, BookTrimPresetId } from '../types.js';

export const DEFAULT_TARGET_VOLUME_PAGES = 320;
export const DEFAULT_MAX_VOLUME_PAGES = 400;
export const DEFAULT_MAX_IMAGES_PER_VOLUME = 450;
export const LINES_PER_PAGE_ESTIMATE = 42;
export const CHARS_PER_LINE_ESTIMATE = 78;

export function countDossierUniqueImages(dossier: BookIrPersonDossier): number {
  const refs = new Set<string>();
  if (dossier.portraitFile) refs.add(dossier.portraitFile);
  for (const ex of dossier.inlineExhibits ?? []) {
    if (ex.file) refs.add(ex.file);
  }
  for (const card of dossier.personExhibitionPlates ?? []) {
    if (card.file) refs.add(card.file);
  }
  return refs.size;
}

export const ALL_BOOK_TRIM_PRESETS: readonly BookTrimPresetId[] = [
  'quarto-8.5x11',
  'us-letter-landscape',
  'trade-6x9',
  'small-9x7-landscape',
  'photo-10x8-landscape',
  'a4-landscape',
] as const;

// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control characters in archive URLs before URL parsing
const ARCHIVE_URL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const UTF8_URL_ENCODER = new TextEncoder();

export function validateRawBookArchiveCandidate(raw?: string | null): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || ARCHIVE_URL_CONTROL_CHAR_RE.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      return null;
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
  } catch {
    return null;
  }
  return resolveSeoCanonicalOrigin(trimmed);
}

/**
 * Resolves the canonical digital archive link metadata for a compiled book edition.
 *
 * - Prefers `siteConfig.site.canonicalUrl` and falls back to `archiveUrl`.
 * - Rejects non-`http(s)://` schemes, control characters, and embedded URL credentials.
 * - Strips query strings and URL fragments via `resolveSeoCanonicalOrigin`.
 * - For `private` editions, truncates the URL to the bare origin (`https://host`) so printed or
 *   shared copies never expose private paths, query parameters, or living-person deep links.
 * - Enforces QR UTF-8 byte capacity (`<= 666` bytes) so Typst QR rendering never overflows.
 */
export function resolveBookDigitalArchive(params: {
  readonly canonicalUrl?: string | null | undefined;
  readonly archiveUrl?: string | null | undefined;
  readonly edition: BookEdition;
}): BookIrDigitalArchive | undefined {
  const resolved =
    validateRawBookArchiveCandidate(params.canonicalUrl) ??
    validateRawBookArchiveCandidate(params.archiveUrl);
  if (!resolved) {
    return undefined;
  }
  const originOnly = new URL(resolved).origin;
  let url = params.edition === 'private' ? originOnly : resolved;
  if (UTF8_URL_ENCODER.encode(url).byteLength > QR_MAX_UTF8_BYTES) {
    if (UTF8_URL_ENCODER.encode(originOnly).byteLength > QR_MAX_UTF8_BYTES) {
      return undefined;
    }
    url = originOnly;
  }
  const displayUrl = url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return {
    url,
    displayUrl,
    accessScope: params.edition === 'private' ? 'private-origin' : 'public',
  };
}

export function splitMarkdownParagraphs(markdown: string): string[] {
  return markdown
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

export function isIrRenderableImageFile(file?: string | null): boolean {
  if (!file?.trim()) {
    return false;
  }
  const f = file.trim();
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(f)) {
    return true;
  }
  const clean = (f.split('?')[0] ?? f).toLowerCase();
  if (/\.(?:mp3|wav|ogg|m4a|mp4|webm|mov|pdf)$/i.test(clean)) {
    return false;
  }
  return (
    clean.startsWith('/media/') ||
    clean.startsWith('media/') ||
    clean.startsWith('/sources/') ||
    clean.startsWith('http://') ||
    clean.startsWith('https://') ||
    /\.(?:jpe?g|png|webp|gif|svg)$/i.test(clean)
  );
}

const EXPLICIT_MEDIA_CROP_INSETS: Readonly<Record<string, BookIrCropInsets>> = {
  'portrait-abraham-lincoln.jpg': { top: 0.014, right: 0.018, bottom: 0.064, left: 0.016 },
  'portrait-dennis-hanks.jpg': { top: 0.005, right: 0.01, bottom: 0.076, left: 0.01 },
  'family-abraham-tad-1865.jpg': { top: 0.025, right: 0.106, bottom: 0.028, left: 0.054 },
  'family-willie-tad-lockwood.jpg': { top: 0.046, right: 0.088, bottom: 0.166, left: 0.068 },
  'place-springfield-rally-1860.jpg': { top: 0.028, right: 0.018, bottom: 0.106, left: 0.018 },
  'place-inauguration-capitol-1861.jpg': { top: 0.06, right: 0.056, bottom: 0.114, left: 0.058 },
  'place-old-ship-church-hingham.jpg': { top: 0.054, right: 0.179, bottom: 0.065, left: 0.187 },
  'portrait-james-harlan.jpg': { top: 0.085, right: 0.074, bottom: 0.095, left: 0.076 },
  'portrait-mary-todd.jpg': { top: 0.036, right: 0.058, bottom: 0.105, left: 0.048 },
  'portrait-tad-lincoln.jpg': { top: 0.071, right: 0.095, bottom: 0.126, left: 0.097 },
  'portrait-edward-baker-lincoln.jpg': { top: 0.022, right: 0.03, bottom: 0.028, left: 0.028 },
  'portrait-john-hanks.jpg': { top: 0.032, right: 0.024, bottom: 0.112, left: 0.024 },
  'scan-chronam-evening-star-1865.jpg': { top: 0.008, right: 0.012, bottom: 0.01, left: 0.012 },
  'scan-census-1850-springfield.jpg': { top: 0.008, right: 0.012, bottom: 0.01, left: 0.062 },
  'scan-census-1860-springfield.jpg': { top: 0.028, right: 0.112, bottom: 0.052, left: 0.082 },
  'scan-nara-patent-6469-drawing.jpg': { top: 0.082, right: 0.042, bottom: 0.108, left: 0.046 },
  'scan-nara-treasury-1868.jpg': { top: 0.055, right: 0.035, bottom: 0.048, left: 0.022 },
};

export function bboxToBookCropInsets(bbox: MediaCalloutBbox): BookIrCropInsets {
  const [x, y, width, height] = bbox;
  const round4 = (n: number): number => Math.round(Math.max(0, Math.min(1, n)) * 10_000) / 10_000;
  return {
    top: round4(y),
    right: round4(1 - (x + width)),
    bottom: round4(1 - (y + height)),
    left: round4(x),
  };
}

export function resolveMediaCropInsets(
  file: string | undefined | null,
  kind?: string | null,
  caption?: string | null,
  provenance?: string | null
): BookIrCropInsets | undefined {
  if (!file) return undefined;
  const baseName = (file.split('?')[0] ?? file).split('/').pop() ?? '';
  const explicit = EXPLICIT_MEDIA_CROP_INSETS[baseName];
  if (explicit) {
    return explicit;
  }
  const meta = `${caption ?? ''} ${provenance ?? ''}`;
  const isProtectedDocument =
    kind === 'document_scan' ||
    kind === 'record_scan' ||
    /chronicling america|newspaper|evening star|tribune|journal|times|patent|census|proclamation|security|treasury/i.test(
      meta
    );
  if (!isProtectedDocument && /lccn|glass[- ]plate|gettysburg/i.test(meta)) {
    return { top: 0.055, right: 0.055, bottom: 0.055, left: 0.055 };
  }
  return undefined;
}

export function unescapeBasicHtmlEntities(raw: string): string {
  return raw
    .replaceAll('&nbsp;', '\u00A0')
    .replaceAll('&#160;', '\u00A0')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

/**
 * Parses a formatted HTML paragraph/blockquote/heading from `renderMarkdownBlocksWithProofs`
 * into structured, format-neutral `BookIrInlineRun[]` tokens (bold, italic, superscript citations,
 * and inline figure callouts) so both Typst and EPUB render exact scholarly typography.
 */
export function parseHtmlInlineRuns(blockHtml: string): BookIrInlineRun[] {
  const inner = blockHtml
    .replace(/^<(?:p|blockquote|h4)\b[^>]*>/i, '')
    .replace(/<\/(?:p|blockquote|h4)>$/i, '');

  const runs: BookIrInlineRun[] = [];
  const tokenRe =
    /<sup class="cite-ref">([^<]+)<\/sup>|<span class="fig-callout">([^<]+)<\/span>|<strong>([\s\S]*?)<\/strong>|<em>([\s\S]*?)<\/em>|<span class="no-caps">([\s\S]*?)<\/span>/gi;

  let cursor = 0;
  const pushText = (raw: string, bold = false, italic = false): void => {
    const text = unescapeBasicHtmlEntities(raw.replace(/<[^>]+>/g, ''));
    if (!text) {
      return;
    }
    runs.push({
      kind: 'text',
      text,
      ...(bold ? { bold: true } : {}),
      ...(italic ? { italic: true } : {}),
    });
  };

  for (const match of inner.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      pushText(inner.slice(cursor, idx));
    }
    if (match[1] !== undefined) {
      const nums = match[1]
        .split(',')
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (nums.length > 0) {
        runs.push({ kind: 'cite', citationIndices: nums });
      }
    } else if (match[2] !== undefined) {
      const calloutText = unescapeBasicHtmlEntities(match[2]);
      const figNums = [...calloutText.matchAll(/\d+/g)]
        .map((m) => Number.parseInt(m[0], 10))
        .filter((n) => Number.isFinite(n));
      runs.push({
        kind: 'fig-callout',
        text: calloutText,
        ...(figNums.length > 0 ? { figNums } : {}),
      });
    } else if (match[3] !== undefined) {
      const strongInner = match[3];
      if (/^<em>([\s\S]*)<\/em>$/i.test(strongInner)) {
        pushText(strongInner.replace(/^<em>|<\/em>$/gi, ''), true, true);
      } else {
        pushText(strongInner, true, false);
      }
    } else if (match[4] !== undefined) {
      pushText(match[4], false, true);
    } else if (match[5] !== undefined) {
      pushText(match[5], false, false);
    }
    cursor = idx + match[0].length;
  }
  if (cursor < inner.length) {
    pushText(inner.slice(cursor));
  }
  return runs;
}

export function attachFigCalloutToHtml(
  blockHtml: string,
  figNum: number,
  footnoteNums: readonly number[]
): string {
  const makeTag = (standaloneSentence: boolean): string =>
    standaloneSentence
      ? ` <span class="fig-callout">(See Fig.\u00A0${figNum}.)</span>`
      : ` <span class="fig-callout">(see Fig.\u00A0${figNum})</span>`;
  for (const fn of footnoteNums) {
    const reSupG = new RegExp(`<sup class="cite-ref">[^<]*\\b${fn}\\b[^<]*</sup>`, 'g');
    const matches = [...blockHtml.matchAll(reSupG)];
    const lastMatch = matches[matches.length - 1];
    if (lastMatch && lastMatch.index !== undefined) {
      const beforeSup = blockHtml.slice(0, lastMatch.index);
      const afterSentenceDot = /[.!?][”"']*$/.test(beforeSup.trimEnd());
      const endIdx = lastMatch.index + lastMatch[0].length;
      return `${blockHtml.slice(0, endIdx)}${makeTag(afterSentenceDot)}${blockHtml.slice(endIdx)}`;
    }
  }
  const closeTag = blockHtml.endsWith('</p>')
    ? '</p>'
    : blockHtml.endsWith('</blockquote>')
      ? '</blockquote>'
      : null;
  if (!closeTag) {
    return blockHtml;
  }
  const bodyBeforeClose = blockHtml.slice(0, -closeTag.length);
  const standaloneAtEnd = /[.!?][”"']*(?:<sup class="cite-ref">[^<]*<\/sup>)?\s*$/.test(bodyBeforeClose);
  return `${bodyBeforeClose}${makeTag(standaloneAtEnd)}${closeTag}`
    .replace(
      /<span class="fig-callout">\(See Figs?\.\s*([0-9,\s–]+)\.\)<\/span>\s*<span class="fig-callout">\(See Fig\.\s*(\d+)\.\)<\/span>/g,
      '<span class="fig-callout">(See Figs.\u00A0$1, $2.)</span>'
    )
    .replace(
      /<span class="fig-callout">\(see Figs?\.\s*([0-9,\s–]+)\)<\/span>\s*<span class="fig-callout">\(see Fig\.\s*(\d+)\)<\/span>/g,
      '<span class="fig-callout">(see Figs.\u00A0$1, $2)</span>'
    );
}

export function estimateDossierLines(dossier: {
  readonly biographyParagraphs: readonly string[];
  readonly events: readonly BookIrEventItem[];
  readonly inlineExhibits: readonly BookIrInlineExhibit[];
  readonly personExhibitionPlates: readonly BookIrExhibitionPlateCard[];
}): number {
  let lines = 12;
  for (const para of dossier.biographyParagraphs) {
    lines += Math.max(1, Math.ceil(para.length / CHARS_PER_LINE_ESTIMATE)) + 1;
  }
  if (dossier.events.length > 0) {
    lines += 3 + dossier.events.length * 1.45;
  }
  if (dossier.inlineExhibits.length > 0) {
    lines += dossier.inlineExhibits.length * 10;
  }
  if (dossier.personExhibitionPlates.length > 0) {
    lines += dossier.personExhibitionPlates.length * 18;
  }
  return Math.ceil(lines);
}

export function formatYearSpan(people: readonly BookIrPersonDossier[]): string {
  const years: number[] = [];
  for (const p of people) {
    if (p.birthYear !== null) {
      years.push(p.birthYear);
    }
    if (p.deathYear !== null) {
      years.push(p.deathYear);
    }
  }
  if (years.length === 0) {
    return 'Archival Record';
  }
  const minY = Math.min(...years);
  const maxY = Math.max(...years);
  return minY === maxY ? String(minY) : `${minY}–${maxY}`;
}

export function formatPersonRange(people: readonly BookIrPersonDossier[]): string {
  if (people.length === 0) {
    return 'No recorded individuals';
  }
  const first = people[0];
  const last = people[people.length - 1];
  if (!first || !last || first.id === last.id) {
    return first?.displayName ?? '';
  }
  return `${first.displayName} to ${last.displayName}`;
}

export function areAdjacentSpouses(
  a: BookIrPersonDossier,
  b: BookIrPersonDossier,
  spousePairs?: ReadonlySet<string>
): boolean {
  if (spousePairs?.has(`${a.id}::${b.id}`)) {
    return true;
  }
  return (
    Boolean(a.kinship?.spouses.some((s) => s.personId === b.id)) ||
    Boolean(b.kinship?.spouses.some((s) => s.personId === a.id))
  );
}

function isAnnotatedGroupPhoto(m: MediaItem): boolean {
  return /moomey-sr-family|albert moomey \(seated left\)|annotated|labeled|marked/i.test(
    `${m.id} ${m.caption ?? ''} ${m.provenance ?? ''}`
  );
}

function isArchivalFallbackFrontispieceKind(m: MediaItem): boolean {
  const kindStr = String(m.kind ?? '');
  return (
    kindStr === 'place' || kindStr === 'headstone' || kindStr === 'document_scan' || kindStr === 'record_scan'
  );
}

/**
 * Selects the best archival frontispiece plate from a candidate media pool
 * matching the HTML compiler priority rules.
 */
export function selectFrontispieceFromMediaPool(params: {
  readonly pool: readonly MediaItem[];
  readonly title: string;
  readonly scopedPersonIds: ReadonlySet<string>;
  readonly imageDimensionsByFile?:
    | Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
    | undefined;
}): BookIrFrontispiece | undefined {
  const { pool, title, scopedPersonIds, imageDimensionsByFile } = params;
  const chosen =
    pool.find(
      (m) =>
        isIrRenderableImageFile(m.file) &&
        !isAnnotatedGroupPhoto(m) &&
        (m.kind === 'portrait' || m.kind === 'milestone' || m.kind === 'family_photo')
    ) ??
    pool.find(
      (m) =>
        isIrRenderableImageFile(m.file) &&
        (m.kind === 'family_photo' || m.kind === 'milestone' || m.kind === 'portrait')
    ) ??
    pool.find(
      (m) =>
        isIrRenderableImageFile(m.file) && !isAnnotatedGroupPhoto(m) && isArchivalFallbackFrontispieceKind(m)
    ) ??
    pool.find((m) => isIrRenderableImageFile(m.file) && !isAnnotatedGroupPhoto(m));
  if (!chosen) return undefined;

  const rawCap = chosen.caption ?? title;
  const fpMeta = formatUniquePlateMeta(rawCap, chosen.date_edtf, chosen.provenance);
  const fpExtDims =
    imageDimensionsByFile?.[chosen.file] ??
    imageDimensionsByFile?.[chosen.file.split('?')[0]?.split('/').pop() ?? ''];
  const fpCropInsets = resolveMediaCropInsets(chosen.file, chosen.kind, chosen.caption, chosen.provenance);
  const fpDims = fpExtDims
    ? { width: fpExtDims.widthPx, height: fpExtDims.heightPx }
    : parseImageDataUriDimensions(chosen.file);
  const fpVisWidthPx = fpDims
    ? fpDims.width * (1 - (fpCropInsets?.left ?? 0) - (fpCropInsets?.right ?? 0))
    : null;
  const fpMaxWidthIn = fpVisWidthPx
    ? Math.min(4.2, Math.max(2.15, Number((fpVisWidthPx / 213).toFixed(2))))
    : 2.82;
  const fpDesc = cleanArchivalCaptionText(rawCap).replace(/\.+$/, '');
  const fpMetaParts = fpMeta
    ? fpMeta
        .split(' · ')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const fpPrimaryPersonId = chosen.person_ids?.[0] ?? (chosen.person_id || undefined);
  return {
    mediaId: chosen.id,
    file: chosen.file,
    caption: fpDesc,
    metaParts: fpMetaParts,
    linkedPersonId:
      fpPrimaryPersonId && scopedPersonIds.has(fpPrimaryPersonId) ? fpPrimaryPersonId : undefined,
    maxWidthIn: fpMaxWidthIn,
    cropBottomLabel: /captioned\s+[‘'""]/i.test(rawCap),
    ...(fpCropInsets ? { cropInsets: fpCropInsets } : {}),
  };
}
