import {
  type ArchiveBundle,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrCitationRef,
  type BookIrCropInsets,
  type BookIrDigitalArchive,
  type BookIrEventItem,
  type BookIrExhibitionPlateCard,
  type BookIrFrontispiece,
  type BookIrGazetteerEntry,
  type BookIrIndexTarget,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrKinLink,
  type BookIrLivingRelativeEntry,
  type BookIrMediaItem,
  type BookIrMigrationAtlas,
  type BookIrNarrativeBlock,
  type BookIrOverview,
  type BookIrOverviewMilestone,
  type BookIrPedigreePlate,
  type BookIrPersonDossier,
  type BookIrPreface,
  type BookIrQuickFinder,
  type BookIrStubContext,
  type BookIrStubSegment,
  type BookIrVolume,
  type BookLedgerV2,
  type BookNumberingMode,
  type BookSequencingStrategy,
  computeBookContentHash,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  resolveEffectiveLiving,
  resolveSeoCanonicalOrigin,
  type SourceRecord,
} from '@kinloom/core';
import { resolveIndexCollationKey, splitArchivalPlateCaption } from './bookBackMatter.js';
import {
  buildAhnentafelPedigreeCharts,
  comparePeopleChronologically,
  computeArchiveYearSpan,
  computeGenerationalModel,
  deduplicateChronologicalEvents,
  extractEdtfYear,
  parseImageDataUriDimensions,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
  selectPersonNarratives,
  sortEventsChronologically,
} from './bookDataModel.js';
import {
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  cleanPersonDisplayName,
  cleanPlateTitle,
  formatArchivalDate,
  formatConfidenceBadge,
  formatCoordinates,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  pluralize,
  type RenderedNarrativeBlock,
  renderMarkdownBlocksWithProofs,
  restoreNordicPlaceDiacritics,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import { buildDossierLineageContext, resolveFocalAnchorCouple } from './bookLineageContext.js';
import { createMentionMatcher } from './bookMentionMatcher.js';
import { packPedigreeChartsIntoPlates } from './bookPedigreeLayout.js';
import {
  renderAhnentafelPedigreePlateSvg,
  renderBookMigrationAtlasSvg,
  renderBookTimelineSvg,
} from './bookPlates.js';
import { resolveOverviewMilestoneCount } from './bookTimelineSvg.js';
import {
  buildModernFamilyQuickFinder,
  finalizeBookLedgerWithVolumes,
  formatRegisterRangeLabel,
  type NgsqSequencedEntry,
  type NgsqSequencingResult,
  type PackableSection,
  packSectionsIntoBalancedVolumes,
  sequenceNgsqBook,
} from './ngsqSequencer.js';
import { runBookPrivacyGate } from './privacyGate.js';
import type { BookEdition, BookTrimPresetId } from './types.js';
import { sortPeopleOldestToYoungest } from './volumePlanner.js';

export interface CompileBookIrOptions {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly dedication?: string | undefined;
  readonly edition?: BookEdition | undefined;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly acknowledgeReviewFlags?: boolean | undefined;
  readonly branchId?: string | undefined;
  readonly rootPersonId?: string | undefined;
  readonly referenceYear?: number | undefined;
  readonly generatedAtIso?: string | undefined;
  readonly imageDimensionsByFile?:
    | Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
    | undefined;
  /** Target interior page budget per print volume before auto-splitting. Default: 320. */
  readonly targetPagesPerVolume?: number | undefined;
  /** Hard ceiling before starting a new volume (single giant biographies are never truncated). Default: 400. */
  readonly maxPagesPerVolume?: number | undefined;
  /** Sequencing strategy override (`legacy-sections`, `progenitor`, or `hourglass`). */
  readonly strategy?: BookSequencingStrategy | undefined;
  /** Numbering mode override (`sequential` or `ngsq-modified-register`). */
  readonly numbering?: BookNumberingMode | undefined;
  /** Prior frozen v2 book-ledger.json for 60-year continuation builds or zero-renumber reprints. */
  readonly priorLedger?: BookLedgerV2 | undefined;
  /** When true (default when priorLedger has frozen volumes), emit a Continuation Volume instead of full reprint. */
  readonly continuationMode?: boolean | undefined;
  /** Optional old-ID -> canonical-ID alias table merged into the ledger. */
  readonly aliases?: Readonly<Record<string, string>> | undefined;
  /** Optional focal person ID override for the Volume I 2-Page Modern Family Quick Finder. */
  readonly modernQuickFinderPersonId?: string | undefined;
  /** Minimum tail pages before greedy volume packer rebalances split boundaries. */
  readonly minContinuationPages?: number | undefined;
  /** Optional fallback archive URL used when `siteConfig.site.canonicalUrl` is unset. */
  readonly archiveUrl?: string | undefined;
}

/**
 * Resolves the canonical digital archive link metadata for a compiled book edition.
 *
 * - Prefers `siteConfig.site.canonicalUrl` and falls back to `archiveUrl`.
 * - Strips usernames, passwords, query strings, and URL fragments via `resolveSeoCanonicalOrigin`.
 * - For `private` editions, truncates the URL to the bare origin (`https://host`) so printed or
 *   shared copies never expose private paths, query parameters, or living-person deep links.
 * - Returns `undefined` when neither input provides a valid `http://` or `https://` URL.
 */
function resolveBookDigitalArchive(params: {
  readonly canonicalUrl?: string | null | undefined;
  readonly archiveUrl?: string | null | undefined;
  readonly edition: BookEdition;
}): BookIrDigitalArchive | undefined {
  const resolved = resolveSeoCanonicalOrigin(params.canonicalUrl, params.archiveUrl);
  if (!resolved) {
    return undefined;
  }
  const url = params.edition === 'private' ? new URL(resolved).origin : resolved;
  const displayUrl = url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return {
    url,
    displayUrl,
    accessScope: params.edition === 'private' ? 'private-origin' : 'public',
  };
}

const DEFAULT_TARGET_VOLUME_PAGES = 320;
const DEFAULT_MAX_VOLUME_PAGES = 400;
const LINES_PER_PAGE_ESTIMATE = 42;
const CHARS_PER_LINE_ESTIMATE = 78;

const ALL_BOOK_TRIM_PRESETS: readonly BookTrimPresetId[] = [
  'quarto-8.5x11',
  'us-letter-landscape',
  'trade-6x9',
  'small-9x7-landscape',
  'photo-10x8-landscape',
  'a4-landscape',
] as const;

function splitMarkdownParagraphs(markdown: string): string[] {
  return markdown
    .replaceAll('\r\n', '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

function isIrRenderableImageFile(file?: string | null): boolean {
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

const CLAUSE_ABBREV_END_RE =
  /(?:^|[\s.(])(?:(?:[A-Z]\.){1,3}[A-Z]|[A-Z]|U\.S|U\.K|D\.C|St|Mt|Ft|Ave|Rd|Blvd|Dr|Sr|Jr|Mr|Mrs|Ms|Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|No|Nos|Ed|Vol|Lib|Rev|Dea|Capt|Col|Gen|Maj|Lt|Sgt|Corp|Pvt|Hon|Prof|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec|ca|c|pp|p|pg|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|Ch|Bk|Pt|Ser|Ln|Sh|approx|vs|etc)$/i;

const CLAUSE_TRAILING_STOPWORD_RE =
  /\s+(?:a|an|the|of|in|on|at|by|for|to|from|with|and|or|his|her|their|its|as|during|before|after|who|whom|whose|which|that|where|when|while|into|onto|upon|over|under|through|across|along|beside|between|among|within|without|against|toward|towards|around|about|near|since|until|was|were|is|are|had|has|have|being|been)$/i;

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

function resolveMediaCropInsets(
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

function splitOversizedOpeningMarkdownParagraph(md: string, maxFirstParaChars = 1020): string {
  const blocks = md.split(/\n\s*\n/);
  const firstIdx = blocks.findIndex((b) => {
    const t = b.trim();
    return Boolean(t) && !t.startsWith('#') && !t.startsWith('>');
  });
  if (firstIdx < 0) return md;
  const first = blocks[firstIdx]?.trim() ?? '';
  if (first.length <= maxFirstParaChars) return md;
  const minSplit = Math.floor(maxFirstParaChars * 0.48);
  const maxSplit = Math.min(first.length - 80, maxFirstParaChars);
  let splitAt = -1;
  for (let i = maxSplit; i >= minSplit; i -= 1) {
    if (first[i] === '.' && first[i + 1] === ' ' && !CLAUSE_ABBREV_END_RE.test(first.slice(0, i))) {
      // Advance past any immediately attached footnote token like `[^src_id]`
      let endPos = i + 1;
      const rest = first.slice(endPos);
      const fnMatch = /^(\[\^[^\]]+\])+/.exec(rest);
      if (fnMatch) {
        endPos += fnMatch[0].length;
      }
      splitAt = endPos;
      break;
    }
  }
  if (splitAt < 0) return md;
  const partA = first.slice(0, splitAt).trim();
  const partB = first.slice(splitAt).trim();
  if (!partA || !partB) return md;
  const nextBlocks = [...blocks];
  nextBlocks.splice(firstIdx, 1, partA, partB);
  return nextBlocks.join('\n\n');
}

function trimTextToClauseBoundary(raw: string, maxChars: number, ensureTrailingPeriod = false): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.length <= maxChars) {
    if (!ensureTrailingPeriod) {
      return trimmed;
    }
    return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
  }
  const limit = Math.max(24, maxChars);
  const minCut = Math.floor(limit * 0.54);
  let cutIdx = -1;
  let usedWordFallback = false;

  for (const sep of ['. ', '; ', ' — ', ' – ', ', ']) {
    let searchFrom = limit;
    while (searchFrom >= minCut) {
      const idx = trimmed.lastIndexOf(sep, searchFrom);
      if (idx < minCut) break;
      if (sep === '. ' && CLAUSE_ABBREV_END_RE.test(trimmed.slice(0, idx))) {
        searchFrom = idx - 1;
        continue;
      }
      cutIdx = idx;
      if (sep === ', ' && ensureTrailingPeriod) {
        usedWordFallback = true;
      }
      break;
    }
    if (cutIdx >= minCut) break;
  }

  if (cutIdx < minCut) {
    const spaceIdx = trimmed.lastIndexOf(' ', limit);
    if (spaceIdx >= minCut) {
      cutIdx = spaceIdx;
      usedWordFallback = true;
    }
  }

  let slice = (cutIdx > 0 ? trimmed.slice(0, cutIdx) : trimmed.slice(0, limit))
    .replace(/[,;·:\s–—-]+$/g, '')
    .trim();
  const openParens = (slice.match(/\(/g) ?? []).length;
  const closeParens = (slice.match(/\)/g) ?? []).length;
  if (openParens > closeParens) {
    const lastOpen = slice.lastIndexOf('(');
    if (lastOpen >= minCut * 0.7) {
      slice = slice
        .slice(0, lastOpen)
        .replace(/[,;·:\s–—-]+$/g, '')
        .trim();
      usedWordFallback = true;
    }
  }
  while (CLAUSE_TRAILING_STOPWORD_RE.test(slice) && slice.indexOf(' ') >= 16) {
    slice = slice
      .replace(CLAUSE_TRAILING_STOPWORD_RE, '')
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (
    /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i.test(
      slice
    ) &&
    slice.indexOf(' ') >= 16
  ) {
    slice = slice
      .replace(
        /\s+(?:Wm|Geo|Chas|Thos|Jas|Jno|Robt|Saml|Benj|Danl|Edw|Fred|Hen|Richd|Mr|Mrs|Ms|Dr|Rev|Capt|Col|Gen|Maj|Lt|Sgt|Hon|Prof)\.?$/i,
        ''
      )
      .replace(/[,;·:\s–—-]+$/g, '')
      .trim();
    usedWordFallback = true;
  }
  if (!usedWordFallback) {
    slice = slice.replace(/\.+$/g, '').trim();
  }
  if (!slice) {
    return trimmed.slice(0, limit).trim();
  }
  if (usedWordFallback) {
    return `${slice.replace(/\.+$/g, '')}…`;
  }
  return ensureTrailingPeriod ? `${slice}.` : slice;
}

function sanitizePortraitRailText(raw: string): string {
  return raw
    .replace(/\s*\|\s*https?:\/\/\S+/gi, '')
    .replace(/\(\s*https?:\/\/[^\s)]+\s*\)/gi, '')
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/,?\s*\b(?:IO_)?[0-9a-f]{24,}\b/gi, '')
    .replace(/\s*->\s*/g, ' — ')
    .replace(/\*+([^*]+)\*+/g, '$1')
    .replace(/\*+/g, '')
    .replace(/\s*[|;]+\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeSingleNewlineMarkdownParagraphs(md: string): string {
  const lines = md.split('\n');
  if (lines.length <= 1) {
    return md;
  }
  const isProseLine = (ln: string): boolean => {
    const t = ln.trim();
    return t.length > 0 && !/^#{1,6}\s/.test(t) && !/^>\s?/.test(t) && !/^[-*+]\s/.test(t);
  };
  const endsCompleteParagraph = (ln: string): boolean =>
    /[.!?]["'”’)*]*(?:\s*\[\^[^\]]+\])*\s*$/.test(ln.trim());
  const startsNewParagraph = (ln: string): boolean => /^(?:\*{1,2}|["“‘'])?[A-ZÀ-ÖØ-Þ]/.test(ln.trim());

  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i] ?? '';
    out.push(cur);
    const nxt = lines[i + 1];
    if (
      nxt !== undefined &&
      isProseLine(cur) &&
      isProseLine(nxt) &&
      cur.trim().length >= 160 &&
      endsCompleteParagraph(cur) &&
      startsNewParagraph(nxt)
    ) {
      out.push('');
    }
  }
  return out.join('\n');
}

function unescapeBasicHtmlEntities(raw: string): string {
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
function parseHtmlInlineRuns(blockHtml: string): BookIrInlineRun[] {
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

function attachFigCalloutToHtml(blockHtml: string, figNum: number, footnoteNums: readonly number[]): string {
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

function estimateDossierLines(dossier: {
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

function formatYearSpan(people: readonly BookIrPersonDossier[]): string {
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

function formatPersonRange(people: readonly BookIrPersonDossier[]): string {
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

function resolveMediaPersonIds(med: MediaItem): string[] {
  const out: string[] = [];
  if (med.person_id) {
    out.push(med.person_id);
  }
  for (const pid of med.person_ids ?? []) {
    if (pid && !out.includes(pid)) {
      out.push(pid);
    }
  }
  return out;
}

interface RawChapterGroup {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly people: readonly Person[];
}

function groupScopedPeopleIntoChapters(
  people: readonly Person[],
  siteConfig: KinloomSiteConfig,
  familyName: string
): readonly RawChapterGroup[] {
  const lineageSections = Array.isArray(siteConfig.lineageSections) ? siteConfig.lineageSections : [];
  if (lineageSections.length > 0) {
    const chapters: RawChapterGroup[] = [];
    const assigned = new Set<string>();

    for (const section of lineageSections) {
      const sectionGroups = new Set((section.lineageGroups ?? []).map((g) => g.toLowerCase()));
      const sectionBranch = section.branchId?.toLowerCase();
      const members = people.filter((p) => {
        if (assigned.has(p.id)) {
          return false;
        }
        const pGroup = (p.lineage_group ?? '').toLowerCase();
        const pBranch = p.branch?.toLowerCase();
        if (sectionGroups.size > 0) {
          if (!sectionGroups.has(pGroup)) {
            return false;
          }
          const groupSharedAcrossBranches = Boolean(
            sectionBranch &&
              lineageSections.some(
                (other) =>
                  other.id !== section.id &&
                  other.branchId?.toLowerCase() &&
                  other.branchId.toLowerCase() !== sectionBranch &&
                  (other.lineageGroups ?? []).some((g) => g.toLowerCase() === pGroup)
              )
          );
          if (groupSharedAcrossBranches && pBranch && pBranch !== sectionBranch) {
            return false;
          }
          return true;
        }
        return Boolean(sectionBranch && pBranch === sectionBranch);
      });

      if (members.length > 0) {
        for (const member of members) {
          assigned.add(member.id);
        }
        const matchingBranch = sectionBranch
          ? (siteConfig.branches ?? []).find((b) => b.id === sectionBranch)
          : undefined;
        const derivedSubtitle =
          section.subtitle ??
          (matchingBranch?.description ? matchingBranch.description : undefined) ??
          'Biographical dossiers and archival records';
        chapters.push({
          id: section.id,
          title: typographize(section.title.replace(/\s*->\s*/g, ' → ')),
          subtitle: typographize(derivedSubtitle),
          people: members,
        });
      }
    }

    const remaining = people.filter((p) => !assigned.has(p.id));
    if (remaining.length > 0) {
      chapters.push({
        id: chapters.length === 0 ? 'chronicle' : 'collateral-and-additional',
        title: chapters.length === 0 ? 'Documented Family Lineage' : 'Additional & Collateral Relatives',
        subtitle: 'Biographical dossiers, kinship ties, and original records',
        people: remaining,
      });
    }
    return chapters;
  }

  // Fallback for synthetic/minimal configs without explicit lineageSections
  const branchLabelById = new Map<string, string>();
  for (const br of siteConfig.branches ?? []) {
    branchLabelById.set(br.id, br.label);
  }
  const grouped = new Map<string, Person[]>();
  for (const person of people) {
    const key = person.lineage_group?.trim() || 'main-lineage';
    const list = grouped.get(key) ?? [];
    list.push(person);
    grouped.set(key, list);
  }
  const sortedGroups = Array.from(grouped.entries()).sort(
    (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])
  );
  return sortedGroups.map(([groupKey, members], idx) => ({
    id: `chapter-${idx + 1}-${groupKey}`,
    title:
      sortedGroups.length === 1
        ? `${familyName} Biographical Chronicles`
        : typographize(branchLabelById.get(groupKey) ?? groupKey),
    subtitle: 'Biographical dossiers and archival records',
    people: members,
  }));
}

function selectScopedPeople(
  peopleInput: readonly Person[],
  kinship: ArchiveBundle['kinship'],
  events: ArchiveBundle['events'],
  siteConfig: KinloomSiteConfig,
  branchId?: string,
  rootPersonId?: string
): { readonly people: readonly Person[]; readonly sortYears: ReadonlyMap<string, number> } {
  let people = [...peopleInput];

  if (branchId?.trim()) {
    const normalizedBranch = branchId.trim().toLowerCase();
    const configuredBranch = (siteConfig.branches ?? []).find((b) => b.id.toLowerCase() === normalizedBranch);
    const allowedGroups = new Set((configuredBranch?.lineageGroups ?? []).map((g) => g.toLowerCase()));
    const allowedSurnames = new Set((configuredBranch?.surnames ?? []).map((s) => s.toLowerCase()));

    people = people.filter((person) => {
      if (person.branch?.toLowerCase() === normalizedBranch) {
        return true;
      }
      if ((person.lineage_group ?? '').toLowerCase() === normalizedBranch) {
        return true;
      }
      if (allowedGroups.has((person.lineage_group ?? '').toLowerCase())) {
        return true;
      }
      if (person.surname && allowedSurnames.has(person.surname.toLowerCase())) {
        return true;
      }
      return false;
    });
  }

  if (rootPersonId?.trim()) {
    const targetId = rootPersonId.trim();
    const parentsByChild = new Map<string, string[]>();
    for (const edge of kinship ?? []) {
      if (edge.relation === 'parent') {
        const list = parentsByChild.get(edge.to) ?? [];
        list.push(edge.from);
        parentsByChild.set(edge.to, list);
      }
    }
    const ancestorIds = new Set<string>([targetId]);
    const queue = [targetId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) continue;
      for (const parentId of parentsByChild.get(current) ?? []) {
        if (!ancestorIds.has(parentId)) {
          ancestorIds.add(parentId);
          queue.push(parentId);
        }
      }
    }
    people = people.filter((p) => ancestorIds.has(p.id));
  }

  const { sorted, sortYears } = sortPeopleOldestToYoungest(people, kinship ?? [], events ?? []);
  return { people: sorted, sortYears };
}

function areAdjacentSpouses(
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

/**
 * Partitions chapters into print-safe volumes without EVER truncating or splitting
 * a single person's biography. Handles 0 people, 1 person, 5,000+ people, and
 * arbitrarily long single biographies cleanly.
 */
function partitionChaptersIntoVolumes(params: {
  readonly chapters: readonly BookIrChapter[];
  readonly photoPlates: readonly BookIrMediaItem[];
  readonly galleryPlates: readonly BookIrExhibitionPlateCard[];
  readonly livingLedger?: readonly BookIrLivingRelativeEntry[] | undefined;
  readonly baseTitle: string;
  readonly targetPagesPerVolume: number;
  readonly maxPagesPerVolume: number;
  readonly spousePairs?: ReadonlySet<string> | undefined;
  readonly selectVolumeFrontispiece?: (
    volumePeopleIds: ReadonlySet<string>
  ) => BookIrFrontispiece | undefined;
  readonly buildVolumeVisuals: (
    volumePeopleIds: ReadonlySet<string>,
    isFinalVolume: boolean
  ) => {
    readonly timelineSvgByTrim: Readonly<Record<string, string>>;
    readonly pedigreePlatesByTrim: Readonly<Record<string, readonly BookIrPedigreePlate[]>>;
    readonly migrationAtlasByTrim: Readonly<Record<string, BookIrMigrationAtlas>>;
    readonly indexEntries: readonly BookIrIndexTarget[];
  };
}): readonly BookIrVolume[] {
  const {
    chapters,
    photoPlates,
    galleryPlates,
    livingLedger,
    baseTitle,
    targetPagesPerVolume,
    maxPagesPerVolume,
    spousePairs,
    selectVolumeFrontispiece,
    buildVolumeVisuals,
  } = params;

  interface MutableBucket {
    chapters: BookIrChapter[];
    estimatedLines: number;
  }

  const frontAndBackMatterLines = 18 * LINES_PER_PAGE_ESTIMATE;
  const maxContentLines = Math.max(
    LINES_PER_PAGE_ESTIMATE * 20,
    maxPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
  );
  const targetContentLines = Math.min(
    maxContentLines,
    Math.max(
      LINES_PER_PAGE_ESTIMATE * 16,
      targetPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
    )
  );

  const buckets: MutableBucket[] = [];
  let current: MutableBucket = { chapters: [], estimatedLines: 0 };

  for (const chapter of chapters) {
    const chapterHeaderLines = 24;
    let slicePeople: BookIrPersonDossier[] = [];
    let sliceLines = chapterHeaderLines;
    let partIndex = 0;

    const flushSlice = (finalForChapter: boolean): void => {
      if (slicePeople.length === 0) {
        return;
      }
      partIndex += 1;
      const suffix = !finalForChapter || partIndex > 1 ? ` (Part ${partIndex})` : '';
      const chNum = current.chapters.length + 1;
      current.chapters.push({
        id: partIndex === 1 && finalForChapter ? chapter.id : `${chapter.id}-pt${partIndex}`,
        number: chNum,
        romanNumeral: toRomanUpper(chNum),
        title: `${chapter.title}${suffix}`,
        subtitle: chapter.subtitle,
        yearSpan: formatYearSpan(slicePeople),
        people: slicePeople,
      });
      current.estimatedLines += sliceLines;
      slicePeople = [];
      sliceLines = chapterHeaderLines;
    };

    for (const person of chapter.people) {
      const wouldExceed =
        (current.estimatedLines + sliceLines + person.estimatedLines > maxContentLines ||
          (current.estimatedLines + sliceLines >= targetContentLines && slicePeople.length > 0)) &&
        (current.chapters.length > 0 || slicePeople.length > 0);

      if (wouldExceed) {
        const prevPerson = slicePeople[slicePeople.length - 1];
        const splitsAdjacentSpouses =
          prevPerson !== undefined && areAdjacentSpouses(prevPerson, person, spousePairs);

        if (splitsAdjacentSpouses && prevPerson) {
          const curWithBoth = current.estimatedLines + sliceLines + person.estimatedLines;
          const curWithoutPrev = current.estimatedLines + sliceLines - prevPerson.estimatedLines;
          const prevBeforePrev = slicePeople.length >= 2 ? slicePeople[slicePeople.length - 2] : undefined;
          const movingPrevBreaksEarlierCouple =
            prevBeforePrev !== undefined && areAdjacentSpouses(prevBeforePrev, prevPerson, spousePairs);
          const canKeepBothInCurrent = curWithBoth <= maxContentLines;
          const canMovePrevToNext =
            !movingPrevBreaksEarlierCouple &&
            (current.chapters.length > 0 || slicePeople.length > 1) &&
            chapterHeaderLines + prevPerson.estimatedLines + person.estimatedLines <= maxContentLines;

          if (canKeepBothInCurrent || canMovePrevToNext) {
            const preferMovePrevToNext =
              canMovePrevToNext &&
              (!canKeepBothInCurrent ||
                (slicePeople.length === 1 && current.chapters.length > 0) ||
                Math.abs(curWithoutPrev - targetContentLines) < Math.abs(curWithBoth - targetContentLines));

            if (preferMovePrevToNext) {
              slicePeople.pop();
              sliceLines -= prevPerson.estimatedLines;
              flushSlice(false);
              buckets.push(current);
              current = { chapters: [], estimatedLines: 0 };
              slicePeople.push(prevPerson);
              sliceLines += prevPerson.estimatedLines;
            }
          } else {
            flushSlice(false);
            buckets.push(current);
            current = { chapters: [], estimatedLines: 0 };
          }
        } else {
          flushSlice(false);
          buckets.push(current);
          current = { chapters: [], estimatedLines: 0 };
        }
      }

      slicePeople.push(person);
      sliceLines += person.estimatedLines;
    }
    flushSlice(true);
  }

  if (current.chapters.length > 0 || buckets.length === 0) {
    buckets.push(current);
  }

  const totalVolumes = buckets.length;
  const platesPerVolume =
    totalVolumes > 0 ? Math.ceil(photoPlates.length / totalVolumes) : photoPlates.length;
  const galleryPerVolume =
    totalVolumes > 0 ? Math.ceil(galleryPlates.length / totalVolumes) : galleryPlates.length;

  return buckets.map((bucket, idx) => {
    const volumeNumber = idx + 1;
    // Renumber dossiers 1..N inside each volume so volume-scoped references stay sequential
    let volDossierCounter = 0;
    const renumberedChapters: BookIrChapter[] = bucket.chapters.map((ch, cIdx) => ({
      ...ch,
      number: cIdx + 1,
      romanNumeral: toRomanUpper(cIdx + 1),
      people: ch.people.map((p) => {
        volDossierCounter += 1;
        return {
          ...p,
          dossierNumber: volDossierCounter,
        };
      }),
    }));

    const allPeople = renumberedChapters.flatMap((ch) => ch.people);
    const volumePeopleIds = new Set(allPeople.map((p) => p.id));
    const volumePlates = photoPlates.slice(idx * platesPerVolume, (idx + 1) * platesPerVolume);
    const volumeGallery = galleryPlates.slice(idx * galleryPerVolume, (idx + 1) * galleryPerVolume);
    const plateLines = volumeGallery.length * 16;
    const estimatedPages = Math.max(
      24,
      Math.ceil((bucket.estimatedLines + frontAndBackMatterLines + plateLines) / LINES_PER_PAGE_ESTIMATE)
    );
    const volumeTitle =
      totalVolumes === 1
        ? baseTitle
        : `${baseTitle} — Volume ${toRomanUpper(volumeNumber)} of ${toRomanUpper(totalVolumes)}`;

    const isFinalVol = volumeNumber === totalVolumes;
    const visuals = buildVolumeVisuals(volumePeopleIds, isFinalVol);
    const volumeFrontispiece = selectVolumeFrontispiece?.(volumePeopleIds);

    return {
      volumeNumber,
      totalVolumes,
      volumeTitle,
      yearSpan: formatYearSpan(allPeople),
      personRangeLabel: formatPersonRange(allPeople),
      chapters: renumberedChapters,
      ...(volumeFrontispiece ? { frontispiece: volumeFrontispiece } : {}),
      photoPlates: volumePlates,
      galleryPlates: volumeGallery,
      timelineSvgByTrim: visuals.timelineSvgByTrim,
      pedigreePlatesByTrim: visuals.pedigreePlatesByTrim,
      migrationAtlasByTrim: visuals.migrationAtlasByTrim,
      ...(isFinalVol && livingLedger && livingLedger.length > 0 ? { livingLedger } : {}),
      indexEntries: visuals.indexEntries,
      estimatedPages,
      personCount: allPeople.length,
    };
  });
}

/**
 * Single canonical Book Intermediate Representation (Book IR) compiler.
 * Feeds Portrait PDF (Typst), Landscape PDF (Typst), and EPUB 3.0 from one
 * unified, privacy-gated data model with 100% archival feature richness and
 * zero arbitrary biography length limits.
 *
 * @remarks
 * Living-person privacy state: enforces {@link runBookPrivacyGate} before emitting dossiers,
 * plates, and back matter, and truncates `digitalArchive.url` to the bare origin on `private`
 * editions (stripping credentials, query strings, fragments, and subpaths).
 */
export async function compileBookIr(params: {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: CompileBookIrOptions | undefined;
}): Promise<BookIntermediateRepresentation> {
  const opts = params.options ?? {};
  const edition: BookEdition = opts.edition ?? 'public';
  const digitalArchive = resolveBookDigitalArchive({
    canonicalUrl: params.siteConfig.site.canonicalUrl,
    archiveUrl: opts.archiveUrl,
    edition,
  });
  const generatedAt = opts.generatedAtIso ?? new Date().toISOString();
  const editionYear = generatedAt.slice(0, 4) || '2026';
  const compiledDateLabel = formatArchivalDate(generatedAt) || formatLongProseDate(generatedAt);
  const referenceYear = opts.referenceYear ?? (Number.parseInt(editionYear, 10) || 2026);

  const redacted = runBookPrivacyGate({
    bundle: params.bundle,
    siteConfig: params.siteConfig,
    edition,
    includeLiving: opts.includeLiving,
    allowLivingPortraits: opts.allowLivingPortraits,
    acknowledgeReviewFlags: opts.acknowledgeReviewFlags,
    referenceYear,
    dedication: opts.dedication,
  });

  const rawFamilyName = typographize(
    params.siteConfig.site.familyName || params.siteConfig.site.title || 'Family Archive'
  );
  const titleFamilyMatch = opts.title?.trim() ? /^The\s+(.+?)\s+Family\b/i.exec(opts.title.trim()) : null;
  const familyName = titleFamilyMatch ? typographize(`${titleFamilyMatch[1]} Family`) : rawFamilyName;
  const title = typographize(
    opts.title?.trim() || params.siteConfig.site.title || `${familyName} — Archival Family History`
  );

  const rawBundlePeople = Array.isArray(params.bundle.people) ? params.bundle.people : [];
  const lifeSpanForSubtitle = computeArchiveYearSpan(
    [],
    rawBundlePeople.filter((p) => !p.is_living)
  );
  const rawSubtitle =
    opts.subtitle?.trim() ||
    params.siteConfig.site.description ||
    (lifeSpanForSubtitle.earliestYear !== '—'
      ? `Documented Lives, Lineage & Original Records, ${lifeSpanForSubtitle.earliestYear}–${lifeSpanForSubtitle.latestYear}`
      : 'A Documented Genealogy & Biographical Chronicle');
  const printAdaptedSubtitle = rawSubtitle.replace(/\bfamily history explorer\b/gi, (match) => {
    if (match === match.toUpperCase()) return 'FAMILY HISTORY CHRONICLE';
    if (match[0] === 'F' && match.includes('History Explorer')) return 'Family History Chronicle';
    if (match[0] === 'F') return 'Family history chronicle';
    return 'family history chronicle';
  });
  const subtitle = typographize(printAdaptedSubtitle);

  const contentHash = await computeBookContentHash(params.bundle, {
    edition,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
    title,
    subtitle,
    dedication: opts.dedication,
  });

  const includeLiving = edition === 'private' && opts.includeLiving === true;
  const { people: scopedAllPeople, sortYears: scopedSortYears } = selectScopedPeople(
    redacted.people,
    [...redacted.kinship],
    [...redacted.events],
    params.siteConfig,
    opts.branchId,
    opts.rootPersonId
  );
  // Full biographical dossiers are compiled ONLY for deceased individuals.
  // In Private Family Editions, living relatives appear strictly via minimal Tier 2 links & livingLedger.
  const scopedPeople = scopedAllPeople.filter((p) => !p.is_living);
  const livingScopedPeople = includeLiving ? scopedAllPeople.filter((p) => p.is_living) : [];
  const scopedPersonIds = new Set(scopedPeople.map((p) => p.id));
  const personById = new Map<string, Person>(scopedAllPeople.map((p) => [p.id, p]));
  const placeById = new Map<string, Place>(redacted.places.map((pl) => [pl.id, pl]));
  const sourceById = new Map<string, SourceRecord>(redacted.sources.map((s) => [s.id, s]));

  const scopedEvents = sortEventsChronologically(
    redacted.events.filter(
      (ev) =>
        (ev.participants?.length ?? 0) === 0 ||
        ev.participants.some((pt) => scopedPersonIds.has(pt.person_id))
    )
  );
  const scopedMedia = redacted.media.filter((m) => {
    const linked = resolveMediaPersonIds(m);
    return linked.length === 0 || linked.some((pid) => scopedPersonIds.has(pid));
  });
  const scopedNarratives = redacted.narratives.filter(
    (n) =>
      (!n.subject_person_id || scopedPersonIds.has(n.subject_person_id)) &&
      ((n.person_ids?.length ?? 0) === 0 || n.person_ids.some((id) => scopedPersonIds.has(id)))
  );

  // Ancestral full-archive context for generation depth & pedigree roots (strictly respecting living redaction!)
  const rawFullPeople = rawBundlePeople.length > 0 ? rawBundlePeople : redacted.people;
  const rawFullKinship = Array.isArray(params.bundle.kinship) ? params.bundle.kinship : redacted.kinship;
  const privacyCfg = params.siteConfig.privacy;
  const redactedFullLivingIds = new Set<string>(
    includeLiving
      ? []
      : rawFullPeople
          .filter(
            (p) => p.is_living || (privacyCfg ? resolveEffectiveLiving(p, privacyCfg, referenceYear) : false)
          )
          .map((p) => p.id)
  );
  const safeFullPersonById = new Map<string, Person>();
  if (includeLiving) {
    // Always populate from Tier-2-sanitized redacted.people first so unsanitized living fields never leak.
    for (const rp of redacted.people) {
      safeFullPersonById.set(rp.id, rp);
    }
    for (const fp of rawFullPeople) {
      if (!safeFullPersonById.has(fp.id) && !fp.is_living) {
        safeFullPersonById.set(fp.id, fp);
      }
    }
  } else {
    for (const fp of rawFullPeople) {
      if (!redactedFullLivingIds.has(fp.id)) {
        safeFullPersonById.set(fp.id, fp);
      }
    }
  }
  const safeFullParentsOf = new Map<string, Person[]>();
  const safeFullChildrenOf = new Map<string, Person[]>();
  for (const edge of rawFullKinship) {
    if (edge.relation !== 'parent') continue;
    const parentP = safeFullPersonById.get(edge.from);
    const childP = safeFullPersonById.get(edge.to);
    if (!parentP || !childP) continue;
    const pArr = safeFullParentsOf.get(childP.id) ?? [];
    if (!pArr.some((x) => x.id === parentP.id)) {
      pArr.push(parentP);
      safeFullParentsOf.set(childP.id, pArr);
    }
    const cArr = safeFullChildrenOf.get(parentP.id) ?? [];
    if (!cArr.some((x) => x.id === childP.id)) {
      cArr.push(childP);
      safeFullChildrenOf.set(parentP.id, cArr);
    }
  }

  const generationalModel = computeGenerationalModel({
    fullPeople: rawFullPeople,
    fullKinship: rawFullKinship,
    scopedPeople: scopedAllPeople,
    scopedKinship: redacted.kinship,
  });
  const totalGenerations = Math.max(1, generationalModel.generationCount);

  // Evidence-Explained citations registry (filters out draft demo placeholders & deduplicates canonical records)
  const formattedSourceCache = new Map<string, { readonly text: string; readonly html: string }>();
  const getFormattedSource = (src: SourceRecord): { readonly text: string; readonly html: string } => {
    const cached = formattedSourceCache.get(src.id);
    if (cached) return cached;
    const computed = formatEvidenceExplainedSource(src, true);
    formattedSourceCache.set(src.id, computed);
    return computed;
  };
  const canonicalSourceKey = (src: SourceRecord): string => {
    const formatted = getFormattedSource(src).text.toLowerCase().replace(/\s+/g, ' ').trim();
    const naidImg = /naid\s+(\d+)[^;.]*image\s+(\d+)/i.exec(formatted);
    if (naidImg?.[1] && naidImg[2]) {
      return `naid:${naidImg[1]}:img:${naidImg[2]}`;
    }
    const iaLeaf = /\(([a-z0-9]{8,})\)/i.exec(formatted);
    const leafNum = /leaf\s+(n?\d+)/i.exec(formatted);
    if (iaLeaf?.[1] && leafNum?.[1]) {
      return `ia:${iaLeaf[1]}:leaf:${leafNum[1]}`;
    }
    return formatted;
  };

  const citedSourceNumbers = new Map<string, number>();
  const citedSourceNumByCanonicalKey = new Map<string, number>();
  const citedSourcesOrdered: SourceRecord[] = [];

  const registerSource = (sourceId: string): number | null => {
    const src = sourceById.get(sourceId);
    if (!src || isDraftPlaceholderSource(src)) {
      return null;
    }
    const existing = citedSourceNumbers.get(sourceId);
    if (existing !== undefined) {
      return existing;
    }
    const key = canonicalSourceKey(src);
    const dupNum = citedSourceNumByCanonicalKey.get(key);
    if (dupNum !== undefined) {
      citedSourceNumbers.set(sourceId, dupNum);
      const prevSrc = citedSourcesOrdered[dupNum - 1];
      if (prevSrc && getFormattedSource(src).text.length > getFormattedSource(prevSrc).text.length) {
        citedSourcesOrdered[dupNum - 1] = src;
      }
      return dupNum;
    }
    const next = citedSourcesOrdered.length + 1;
    citedSourceNumbers.set(sourceId, next);
    citedSourceNumByCanonicalKey.set(key, next);
    citedSourcesOrdered.push(src);
    return next;
  };

  // Pre-index events, media, narratives, and kinship
  const eventsByPersonId = new Map<string, (typeof scopedEvents)[number][]>();
  for (const ev of scopedEvents) {
    const seen = new Set<string>();
    for (const pt of ev.participants ?? []) {
      if (seen.has(pt.person_id)) continue;
      seen.add(pt.person_id);
      const list = eventsByPersonId.get(pt.person_id);
      if (list) list.push(ev);
      else eventsByPersonId.set(pt.person_id, [ev]);
    }
  }

  const primaryMediaByPersonId = new Map<string, MediaItem[]>();
  const allLinkedMediaByPersonId = new Map<string, MediaItem[]>();
  const mediaById = new Map<string, MediaItem>();
  const mediaBySourceId = new Map<string, MediaItem[]>();
  const mediaIdsByFile = new Map<string, string[]>();
  for (const m of scopedMedia) {
    mediaById.set(m.id, m);
    const fList = mediaIdsByFile.get(m.file);
    if (fList) fList.push(m.id);
    else mediaIdsByFile.set(m.file, [m.id]);
    if (m.source_id) {
      const sList = mediaBySourceId.get(m.source_id) ?? [];
      sList.push(m);
      mediaBySourceId.set(m.source_id, sList);
    }
    if (m.person_id) {
      const pList = primaryMediaByPersonId.get(m.person_id) ?? [];
      pList.push(m);
      primaryMediaByPersonId.set(m.person_id, pList);
    }
    for (const pid of resolveMediaPersonIds(m)) {
      const aList = allLinkedMediaByPersonId.get(pid) ?? [];
      aList.push(m);
      allLinkedMediaByPersonId.set(pid, aList);
    }
  }

  const dedicatedNarrativesByPersonId = new Map<string, Narrative[]>();
  const sharedNarrativesByPersonId = new Map<string, Narrative[]>();
  const mentioningSubjectNarrativesByPersonId = new Map<string, Narrative[]>();
  for (const n of scopedNarratives) {
    const dedicatedSubjectId =
      n.subject_person_id ?? (n.person_ids?.length === 1 ? n.person_ids[0] : undefined);
    if (dedicatedSubjectId) {
      const dList = dedicatedNarrativesByPersonId.get(dedicatedSubjectId) ?? [];
      dList.push(n);
      dedicatedNarrativesByPersonId.set(dedicatedSubjectId, dList);
      for (const pid of n.person_ids ?? []) {
        if (pid === dedicatedSubjectId) continue;
        const mList = mentioningSubjectNarrativesByPersonId.get(pid) ?? [];
        mList.push(n);
        mentioningSubjectNarrativesByPersonId.set(pid, mList);
      }
    } else {
      for (const pid of n.person_ids ?? []) {
        const sList = sharedNarrativesByPersonId.get(pid) ?? [];
        sList.push(n);
        sharedNarrativesByPersonId.set(pid, sList);
      }
    }
  }

  // Kinship graph across scoped people
  const parentsOf = new Map<string, Person[]>();
  const spousesOf = new Map<string, Person[]>();
  const spousePairs = new Set<string>();
  const childrenOf = new Map<string, Person[]>();
  for (const edge of redacted.kinship) {
    const fromP = personById.get(edge.from);
    const toP = personById.get(edge.to);
    if (!fromP || !toP) continue;
    if (edge.relation === 'parent') {
      const pList = parentsOf.get(toP.id) ?? [];
      if (!pList.some((x) => x.id === fromP.id)) {
        pList.push(fromP);
        parentsOf.set(toP.id, pList);
      }
      const cList = childrenOf.get(fromP.id) ?? [];
      if (!cList.some((x) => x.id === toP.id)) {
        cList.push(toP);
        childrenOf.set(fromP.id, cList);
      }
    } else if (edge.relation === 'child') {
      const pList = parentsOf.get(fromP.id) ?? [];
      if (!pList.some((x) => x.id === toP.id)) {
        pList.push(toP);
        parentsOf.set(fromP.id, pList);
      }
      const cList = childrenOf.get(toP.id) ?? [];
      if (!cList.some((x) => x.id === fromP.id)) {
        cList.push(fromP);
        childrenOf.set(toP.id, cList);
      }
    } else if (edge.relation === 'spouse') {
      spousePairs.add(`${fromP.id}::${toP.id}`);
      spousePairs.add(`${toP.id}::${fromP.id}`);
      const sListA = spousesOf.get(fromP.id) ?? [];
      if (!sListA.some((x) => x.id === toP.id)) {
        sListA.push(toP);
        spousesOf.set(fromP.id, sListA);
      }
      const sListB = spousesOf.get(toP.id) ?? [];
      if (!sListB.some((x) => x.id === fromP.id)) {
        sListB.push(fromP);
        spousesOf.set(toP.id, sListB);
      }
    }
  }

  // Homonym & near-homonym detection for NGSQ disambiguated personal-name indexing
  // (shared surname + primary given token, e.g. Mary/Mary Ann/Mary “Mamie”, Robert/Robert Smith/Robert Todd, “Virginia” John)
  const extractPrimaryGivenKey = (person: Person): string => {
    const cleaned = cleanPersonDisplayName(person.given_name || person.full_name)
      .replace(/“[^”]*”/g, '')
      .replace(/"[^"]*"/g, '')
      .trim();
    const firstWord = cleaned.split(/\s+/)[0] ?? cleaned;
    return person.surname
      ? `${person.surname.toLowerCase()}::${firstWord.toLowerCase()}`
      : cleanPersonDisplayName(person.full_name).toLowerCase();
  };
  const baseNameCounts = new Map<string, number>();
  for (const person of scopedAllPeople) {
    const key = extractPrimaryGivenKey(person);
    baseNameCounts.set(key, (baseNameCounts.get(key) ?? 0) + 1);
    if (person.sex === 'F') {
      const cleanedGiv = cleanPersonDisplayName(person.given_name || person.full_name)
        .replace(/“[^”]*”/g, '')
        .replace(/"[^"]*"/g, '')
        .trim();
      const firstWord = (cleanedGiv.split(/\s+/)[0] ?? cleanedGiv).toLowerCase();
      const seenHusSurs = new Set<string>();
      for (const sp of spousesOf.get(person.id) ?? []) {
        const hSur = (sp.surname ?? '').trim().toLowerCase();
        if (hSur && hSur !== (person.surname ?? '').trim().toLowerCase() && !seenHusSurs.has(hSur)) {
          seenHusSurs.add(hSur);
          const mKey = `${hSur}::${firstWord}`;
          baseNameCounts.set(mKey, (baseNameCounts.get(mKey) ?? 0) + 1);
        }
      }
    }
  }
  const hasHomonym = (person: Person): boolean => {
    if (/^[“"]/.test(cleanPersonDisplayName(person.full_name))) {
      return true;
    }
    return (baseNameCounts.get(extractPrimaryGivenKey(person)) ?? 0) > 1;
  };

  const formatMinimalRelativeLifespan = (rel: Person): string => {
    if (rel.is_living) {
      const yr =
        typeof rel.birth_year === 'number' && Number.isFinite(rel.birth_year)
          ? rel.birth_year
          : extractEdtfYear(rel.birth_edtf);
      return yr !== null ? `b. ${yr}` : '';
    }
    return formatDeceasedLifespan(rel).replace('Dates unknown', '');
  };

  const sequencingStrategy: BookSequencingStrategy =
    opts.strategy ?? params.siteConfig.book?.strategy ?? 'legacy-sections';
  const numberingSystem: BookNumberingMode =
    opts.numbering ??
    params.siteConfig.book?.numbering ??
    (sequencingStrategy === 'legacy-sections' ? 'sequential' : 'ngsq-modified-register');
  const ngsqResult: NgsqSequencingResult | undefined =
    sequencingStrategy === 'progenitor' || sequencingStrategy === 'hourglass'
      ? sequenceNgsqBook({
          people: scopedAllPeople,
          kinship: redacted.kinship,
          events: redacted.events,
          siteConfig: params.siteConfig,
          edition,
          editionYear: referenceYear,
          strategy: sequencingStrategy,
          rootPersonId: opts.rootPersonId,
          priorLedger: opts.priorLedger,
          continuationMode: opts.continuationMode,
          aliases: opts.aliases,
          sortYears: scopedSortYears,
        })
      : undefined;

  const buildMinimalKinLink = (
    rel: Person,
    extra?: {
      marriageDateLabel?: string | undefined;
      numeral?: string | undefined;
      isAdoptive?: boolean | undefined;
      coParentLabel?: string | undefined;
    }
  ): BookIrKinLink => {
    const rLife = formatMinimalRelativeLifespan(rel);
    const regNum = ngsqResult?.registerByPersonId.get(rel.id);
    if (rel.is_living) {
      const hasInlineLivingUnit = ngsqResult?.statusByPersonId.get(rel.id) === 'living_minimal';
      return {
        personId: rel.id,
        displayName: cleanPersonDisplayName(rel.full_name),
        lifespan: rLife || undefined,
        marriageDateLabel: undefined,
        numeral: extra?.numeral,
        isAdoptive: extra?.isAdoptive,
        isLiving: true,
        ...(extra?.coParentLabel ? { coParentLabel: extra.coParentLabel } : {}),
        ...(regNum ? { registerNumber: regNum } : {}),
        inScope: hasInlineLivingUnit,
      };
    }
    return {
      personId: rel.id,
      displayName: cleanPersonDisplayName(rel.full_name),
      lifespan: rLife || undefined,
      marriageDateLabel: extra?.marriageDateLabel,
      numeral: extra?.numeral,
      isAdoptive: extra?.isAdoptive,
      ...(extra?.coParentLabel ? { coParentLabel: extra.coParentLabel } : {}),
      ...(regNum ? { registerNumber: regNum } : {}),
      inScope: scopedPersonIds.has(rel.id),
    };
  };

  const focalAnchorCouple = resolveFocalAnchorCouple({
    deceasedPeople: scopedPeople,
    parentsOf,
    childrenOf,
    spousesOf,
    siteConfig: params.siteConfig,
    rootPersonId: opts.rootPersonId,
  });

  // Gazetteer places (excluding macro 'country' records when place_type is specified)
  const gazetteerPlaces = redacted.places
    .filter((p) => (p.place_type ?? 'locality') !== 'country')
    .toSorted((a, b) => (a.full_name ?? a.name).localeCompare(b.full_name ?? b.name));

  // Precompile linear-time Aho-Corasick matcher for narrative place mentions
  const givenNameTokenSet = new Set<string>();
  for (const sp of scopedPeople) {
    for (const tok of (sp.given_name ?? '').toLowerCase().split(/\s+/)) {
      if (tok) givenNameTokenSet.add(tok);
    }
  }
  const searchablePlaceIdsByLowerName = new Map<string, string[]>();
  const placeSurfaces: string[] = [];
  const registerSearchablePlaceSurface = (surface: string, placeId: string): void => {
    const trimmed = surface.trim();
    if (trimmed.length < 4) return;
    const low = trimmed.toLowerCase();
    if (givenNameTokenSet.has(low)) return;
    const existingIds = searchablePlaceIdsByLowerName.get(low);
    if (existingIds) {
      if (!existingIds.includes(placeId)) existingIds.push(placeId);
    } else {
      searchablePlaceIdsByLowerName.set(low, [placeId]);
      placeSurfaces.push(trimmed);
    }
  };
  for (const pl of gazetteerPlaces) {
    if (!pl.name) continue;
    registerSearchablePlaceSurface(pl.name, pl.id);
    // Register natural comma-separated prose alias for parenthetical place names (e.g. "Hingham (Norfolk)" -> "Hingham, Norfolk")
    const parenMatch = /^(.+?)\s*\(([^)]+)\)$/.exec(pl.name.trim());
    if (parenMatch?.[1] && parenMatch[2]) {
      registerSearchablePlaceSurface(`${parenMatch[1].trim()}, ${parenMatch[2].trim()}`, pl.id);
    }
  }
  const placeMentionMatcher = createMentionMatcher(placeSurfaces, { rejectQuotedNicknames: true });

  // Precompile linear-time Aho-Corasick person-name matcher for page-exact narrative paragraph mentions
  const searchablePersonIdsByLowerName = new Map<string, string[]>();
  const personSurfaces: string[] = [];
  const registerSearchablePersonSurface = (surface: string, personId: string): void => {
    const norm = typographize(surface.trim());
    if (norm.length < 7 || !norm.includes(' ')) return;
    const low = norm.toLowerCase();
    const arr = searchablePersonIdsByLowerName.get(low);
    if (arr) {
      if (!arr.includes(personId)) arr.push(personId);
    } else {
      searchablePersonIdsByLowerName.set(low, [personId]);
      personSurfaces.push(norm);
    }
  };
  for (const sp of scopedPeople) {
    const cName = cleanPersonDisplayName(sp.full_name);
    registerSearchablePersonSurface(cName, sp.id);
    const strippedNick = cName.replace(/\s+“[^”]+”/g, '').trim();
    if (strippedNick !== cName) {
      registerSearchablePersonSurface(strippedNick, sp.id);
    }
  }
  const personMentionMatcher = createMentionMatcher(personSurfaces);

  // Frontispiece selection (matching compiler.ts priority rules)
  const isAnnotatedGroupPhoto = (m: MediaItem): boolean =>
    /moomey-sr-family|albert moomey \(seated left\)|annotated|labeled|marked/i.test(
      `${m.id} ${m.caption ?? ''} ${m.provenance ?? ''}`
    );
  const isArchivalFallbackFrontispieceKind = (m: MediaItem): boolean => {
    const kindStr = String(m.kind ?? '');
    return (
      kindStr === 'place' ||
      kindStr === 'headstone' ||
      kindStr === 'document_scan' ||
      kindStr === 'record_scan'
    );
  };
  const selectFrontispieceFromMediaPool = (pool: readonly MediaItem[]): BookIrFrontispiece | undefined => {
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
          isIrRenderableImageFile(m.file) &&
          !isAnnotatedGroupPhoto(m) &&
          isArchivalFallbackFrontispieceKind(m)
      ) ??
      pool.find((m) => isIrRenderableImageFile(m.file) && !isAnnotatedGroupPhoto(m));
    if (!chosen) return undefined;

    const rawCap = chosen.caption ?? title;
    const fpMeta = formatUniquePlateMeta(rawCap, chosen.date_edtf, chosen.provenance);
    const fpExtDims =
      opts.imageDimensionsByFile?.[chosen.file] ??
      opts.imageDimensionsByFile?.[chosen.file.split('?')[0]?.split('/').pop() ?? ''];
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
  };

  const frontispiece = selectFrontispieceFromMediaPool(scopedMedia);
  const frontispieceMedia = frontispiece ? scopedMedia.find((m) => m.id === frontispiece.mediaId) : undefined;

  const selectVolumeFrontispiece = (volumePeopleIds: ReadonlySet<string>): BookIrFrontispiece | undefined => {
    const volMedia = scopedMedia.filter((m) => {
      const pIds = resolveMediaPersonIds(m);
      if (pIds.some((pid) => volumePeopleIds.has(pid))) return true;
      if (m.event_id) {
        const ev = eventById.get(m.event_id);
        if (ev?.participants?.some((part) => volumePeopleIds.has(part.person_id))) {
          return true;
        }
      }
      return false;
    });
    return selectFrontispieceFromMediaPool(volMedia) ?? frontispiece;
  };

  // Track displayed media, place->person links, and index mentions
  const allDossierDisplayedMediaIds = new Set<string>();
  const usedSharedInlineMediaIds = new Set<string>();
  const marriedAliasSyncPairs: Array<{
    readonly marriedTerm: string;
    readonly canonicalTerm: string;
    readonly personId: string;
  }> = [];
  const placeLinkedPersonIdsMap = new Map<string, Set<string>>();
  const seenBackwardCompatPlateIds = new Set<string>();
  const allPhotoPlatesBackwardCompat: BookIrMediaItem[] = [];
  let globalDossierNum = 0;
  let globalPlateNum = 0;

  const registerBackwardCompatPhotoPlate = (med: MediaItem, fallbackTitle: string): void => {
    if (
      med.kind === 'portrait' ||
      med.kind === 'audio_oral_history' ||
      med.kind === 'video_story' ||
      seenBackwardCompatPlateIds.has(med.id)
    ) {
      return;
    }
    seenBackwardCompatPlateIds.add(med.id);
    const cleanedPlateCap = med.caption ? cleanArchivalCaptionText(med.caption) : undefined;
    const cleanedPlateProv = med.provenance ? cleanArchivalProvenance(med.provenance) : undefined;
    allPhotoPlatesBackwardCompat.push({
      id: med.id,
      file: med.file,
      title: cleanedPlateCap || fallbackTitle,
      caption: cleanedPlateCap,
      dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
      placeName: undefined,
      provenance: cleanedPlateProv || undefined,
      kind: med.kind,
      personIds: resolveMediaPersonIds(med),
    });
  };

  const collectPlaceHierarchyIds = (startPlaceId: string | null | undefined): string[] => {
    const ids: string[] = [];
    let curPlaceId = startPlaceId;
    const visited = new Set<string>();
    while (curPlaceId && !visited.has(curPlaceId)) {
      visited.add(curPlaceId);
      ids.push(curPlaceId);
      curPlaceId = placeById.get(curPlaceId)?.parent_id;
    }
    return ids;
  };

  const recordPlacePersonLink = (startPlaceId: string | null | undefined, personId: string): void => {
    for (const pid of collectPlaceHierarchyIds(startPlaceId)) {
      const set = placeLinkedPersonIdsMap.get(pid) ?? new Set<string>();
      set.add(personId);
      placeLinkedPersonIdsMap.set(pid, set);
    }
  };

  // Index tracking by person references (resolved dynamically to exact page numbers in Typst & EPUB)
  interface MutableIndexAccum {
    term: string;
    category: 'person' | 'place';
    principalPersonId?: string | undefined;
    livingLedgerPersonId?: string | undefined;
    principalPlaceId?: string | undefined;
    mentioningPersonIds: Set<string>;
  }
  const rawIndexAccum = new Map<string, MutableIndexAccum>();
  const recordPersonIndexMention = (
    term: string,
    mentioningPersonId: string | null,
    isPrincipal = false,
    livingLedgerPersonId?: string
  ): void => {
    const cleaned = typographize(term.trim());
    if (!cleaned) return;
    const key = `person::${cleaned.toLowerCase()}`;
    const existing = rawIndexAccum.get(key);
    if (existing) {
      if (mentioningPersonId) {
        existing.mentioningPersonIds.add(mentioningPersonId);
        if (isPrincipal) {
          existing.principalPersonId = mentioningPersonId;
        }
      }
      if (livingLedgerPersonId) {
        existing.livingLedgerPersonId = livingLedgerPersonId;
      }
    } else {
      rawIndexAccum.set(key, {
        term: cleaned,
        category: 'person',
        principalPersonId: isPrincipal && mentioningPersonId ? mentioningPersonId : undefined,
        ...(livingLedgerPersonId ? { livingLedgerPersonId } : {}),
        mentioningPersonIds: new Set(mentioningPersonId ? [mentioningPersonId] : []),
      });
    }
  };

  const buildCompactLivingUnitDossier = (entry: NgsqSequencedEntry): BookIrPersonDossier => {
    const person = entry.person;
    const cleanName = cleanPersonDisplayName(person.full_name);
    const birthYear =
      typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
        ? person.birth_year
        : extractEdtfYear(person.birth_edtf);
    const lifespan = birthYear !== null ? `b. ${birthYear}` : 'Living';
    const genNum = entry.generation;
    const genRoman = genNum > 0 ? toRomanUpper(genNum) : undefined;
    const lpParents = parentsOf.get(person.id) ?? [];
    const lpSpouses = spousesOf.get(person.id) ?? [];
    const lpChildren = (childrenOf.get(person.id) ?? []).toSorted((a, b) =>
      comparePeopleChronologically(a, b, scopedSortYears)
    );
    const idxName = buildPersonIndexName(person, lifespan, hasHomonym(person));
    recordPersonIndexMention(idxName, person.id, true);
    return {
      id: person.id,
      dossierNumber: globalDossierNum,
      registerNumber: entry.registerNumber,
      entryKind: 'living_minimal',
      isInlinePartner: entry.isInlinePartner,
      ...(entry.partnerOfPersonId ? { partnerOfPersonId: entry.partnerOfPersonId } : {}),
      ...(entry.continuationCitation ? { continuationCitation: entry.continuationCitation } : {}),
      ...(entry.continuationCategory ? { continuationCategory: entry.continuationCategory } : {}),
      generationNumber: genNum,
      ...(genRoman ? { generationRoman: genRoman } : {}),
      displayName: cleanName,
      sortName: cleanName,
      indexName: idxName,
      lifespan,
      birthYear,
      deathYear: null,
      parentNames: lpParents.map((p) => cleanPersonDisplayName(p.full_name)),
      spouseNames: lpSpouses.map((s) => cleanPersonDisplayName(s.full_name)),
      childNames: lpChildren.map((c) => cleanPersonDisplayName(c.full_name)),
      kinship: {
        parents: lpParents.map((p) => buildMinimalKinLink(p)),
        spouses: lpSpouses.map((s) => buildMinimalKinLink(s, { marriageDateLabel: undefined })),
        children: lpChildren.map((c, ci) => buildMinimalKinLink(c, { numeral: `${toRomanLower(ci + 1)}.` })),
      },
      biographyParagraphs: [],
      events: [],
      media: [],
      citationIndices: [],
      estimatedLines: 8,
    };
  };

  interface EffectiveChapterGroup {
    readonly id: string;
    readonly title: string;
    readonly subtitle: string;
    readonly sectionKind?: BookIrChapter['sectionKind'] | undefined;
    readonly trackPrefix?: string | undefined;
    readonly errataEntries?: BookIrChapter['errataEntries'] | undefined;
    readonly entries: readonly (
      | { readonly kind: 'legacy'; readonly person: Person }
      | { readonly kind: 'ngsq'; readonly entry: NgsqSequencedEntry }
    )[];
  }

  const chapterGroups: readonly EffectiveChapterGroup[] = ngsqResult
    ? ngsqResult.sections.map((sec) => ({
        id: sec.id,
        title: sec.title,
        subtitle: sec.subtitle,
        sectionKind: sec.sectionKind,
        trackPrefix: sec.trackPrefix,
        errataEntries: sec.errataEntries,
        entries: sec.entries.map((entry) => ({ kind: 'ngsq' as const, entry })),
      }))
    : groupScopedPeopleIntoChapters(scopedPeople, params.siteConfig, familyName).map((g) => ({
        id: g.id,
        title: g.title,
        subtitle: g.subtitle,
        sectionKind: 'legacy' as const,
        entries: g.people.map((person) => ({ kind: 'legacy' as const, person })),
      }));

  const clusterIdByPersonId = new Map<string, string>();
  if (ngsqResult) {
    for (const sec of ngsqResult.sections) {
      for (const e of sec.entries) {
        clusterIdByPersonId.set(e.canonicalId, e.clusterId);
      }
    }
  }

  const chapters: BookIrChapter[] = chapterGroups.map((group, chIdx) => {
    const dossiers: BookIrPersonDossier[] = group.entries.map((wrapped) => {
      globalDossierNum += 1;
      const ngsqEntry = wrapped.kind === 'ngsq' ? wrapped.entry : undefined;
      if (ngsqEntry?.entryKind === 'living_minimal') {
        return buildCompactLivingUnitDossier(ngsqEntry);
      }
      const person = wrapped.kind === 'ngsq' ? wrapped.entry.person : wrapped.person;
      const cleanName = cleanPersonDisplayName(person.full_name);
      const lifespan = formatDeceasedLifespan(person);
      const genNum = ngsqEntry
        ? ngsqEntry.generation
        : (generationalModel.displayGenerationByPersonId.get(person.id) ?? 1);
      const genRoman = genNum > 0 ? toRomanUpper(genNum) : undefined;
      const personEvents = eventsByPersonId.get(person.id) ?? [];
      const primaryPersonMedia = primaryMediaByPersonId.get(person.id) ?? [];
      const allLinkedPersonMedia = allLinkedMediaByPersonId.get(person.id) ?? [];

      for (const med of allLinkedPersonMedia) {
        registerBackwardCompatPhotoPlate(med, cleanName);
      }

      const dedicatedNars = dedicatedNarrativesByPersonId.get(person.id);
      const personNarratives =
        dedicatedNars && dedicatedNars.length > 0
          ? dedicatedNars
          : (sharedNarrativesByPersonId.get(person.id) ?? selectPersonNarratives(person.id, []));

      // Cameo portrait
      const cameoMedia =
        primaryPersonMedia.find((m) => m.kind === 'portrait' && isIrRenderableImageFile(m.file)) ??
        allLinkedPersonMedia.find((m) => m.kind === 'portrait' && isIrRenderableImageFile(m.file)) ??
        (person.portrait_url && isIrRenderableImageFile(person.portrait_url)
          ? ({
              id: `portrait-${person.id}`,
              file: person.portrait_url,
              caption: cleanName,
              kind: 'portrait',
            } as MediaItem)
          : undefined);

      if (cameoMedia) {
        allDossierDisplayedMediaIds.add(cameoMedia.id);
        for (const id of mediaIdsByFile.get(cameoMedia.file) ?? []) {
          allDossierDisplayedMediaIds.add(id);
        }
      }

      const portraitProvenance = cameoMedia
        ? trimTextToClauseBoundary(
            sanitizePortraitRailText(
              formatUniquePlateMeta(
                cameoMedia.caption ?? cleanName,
                cameoMedia.date_edtf,
                cameoMedia.provenance
              ).replace(/\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi, '')
            ),
            118,
            false
          ) || undefined
        : undefined;
      const portraitCaption = cameoMedia
        ? trimTextToClauseBoundary(
            sanitizePortraitRailText(
              cleanArchivalCaptionText(cameoMedia.caption ?? cleanName)
                .replace(/\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi, '')
                .replace(/,\s*Brady-Handy collection\b/gi, '')
                .replace(
                  portraitProvenance && /NAID\s+\d+/i.test(portraitProvenance)
                    ? /\s*\(NARA\s+NAID\s+\d+\)/gi
                    : /$^/,
                  ''
                )
            ),
            176,
            false
          )
        : undefined;
      const cameoCropInsets = cameoMedia
        ? resolveMediaCropInsets(cameoMedia.file, cameoMedia.kind, cameoMedia.caption, cameoMedia.provenance)
        : undefined;
      const cameoDims = cameoMedia
        ? (opts.imageDimensionsByFile?.[cameoMedia.file] ??
          opts.imageDimensionsByFile?.[
            (cameoMedia.file.split('?')[0] ?? cameoMedia.file).split('/').pop() ?? ''
          ])
        : undefined;
      const portraitMaxWidthIn = cameoDims
        ? Number(
            Math.max(
              0.95,
              (cameoDims.widthPx * (1 - (cameoCropInsets?.left ?? 0) - (cameoCropInsets?.right ?? 0))) / 212
            ).toFixed(2)
          )
        : undefined;

      // Vital records extraction (honoring 'principal' participant role so parent/child homonyms never cross-contaminate)
      const nonSubjectRoles = new Set(['parent', 'spouse', 'child', 'sibling', 'household', 'witness']);
      const givenTok = (person.given_name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      const surnameTok = (person.surname ?? '').trim().toLowerCase();
      const isPrimarySubject = (e: (typeof personEvents)[number]): boolean => {
        const myPt = (e.participants ?? []).find((pt) => pt.person_id === person.id);
        if (myPt?.role) {
          if (myPt.role === 'principal' || myPt.role === 'subject' || myPt.role === 'primary') return true;
          if (nonSubjectRoles.has(myPt.role)) return false;
        }
        const titleLow = (e.title ?? '').toLowerCase();
        if (titleLow.includes(cleanName.toLowerCase())) return true;
        return Boolean(
          givenTok && surnameTok && titleLow.includes(givenTok) && titleLow.includes(surnameTok)
        );
      };

      const pBirthYear = extractEdtfYear(person.birth_edtf);
      const pDeathYear = extractEdtfYear(person.death_edtf);
      const birthEv = personEvents.find((e) => {
        if (!isPrimarySubject(e)) return false;
        const isBirthCat =
          (e.category ?? '').toLowerCase() === 'birth' || /\b(?:birth|born|bapti[sz])/i.test(e.title ?? '');
        if (!isBirthCat) return false;
        const ey = extractEdtfYear(e.edtf_date) ?? e.year;
        return !(pBirthYear && typeof ey === 'number' && Math.abs(ey - pBirthYear) > 5);
      });
      const deathEv = personEvents.find((e) => {
        if (!isPrimarySubject(e)) return false;
        const isDeathCat =
          (e.category ?? '').toLowerCase() === 'death' ||
          /\b(?:death|died|burial|assassination)/i.test(e.title ?? '');
        if (!isDeathCat) return false;
        const ey = extractEdtfYear(e.edtf_date) ?? e.year;
        return !(pDeathYear && typeof ey === 'number' && Math.abs(ey - pDeathYear) > 5);
      });
      const resolveHistoricalPlaceDisplayName = (
        plObj: (typeof redacted.places)[number] | undefined,
        evYear: number | null
      ): string | undefined => {
        if (!plObj) return undefined;
        if (evYear !== null && Array.isArray(plObj.historical_names) && plObj.historical_names.length > 0) {
          for (const hn of plObj.historical_names) {
            const fromYr = extractEdtfYear(hn.valid_from);
            const toYr =
              !hn.valid_to || hn.valid_to === 'present' ? 9999 : (extractEdtfYear(hn.valid_to) ?? 9999);
            if ((fromYr === null || evYear >= fromYr) && evYear <= toYr && hn.name?.trim()) {
              return hn.name.trim();
            }
          }
        }
        return plObj.full_name ?? plObj.name;
      };

      const resolveVitalEventPlaceFull = (
        ev: (typeof personEvents)[number] | undefined,
        evYear: number | null
      ): string | undefined => {
        if (!ev) return undefined;
        const plObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
        let full = resolveHistoricalPlaceDisplayName(plObj, evYear);
        const titleTxt = ev.title ?? '';
        const explicitInMatch =
          /\bin\s+([A-Z][A-Za-z.'’() -]+(?:,\s*[A-Z][A-Za-z.'’ -]+){0,2}?)(?:\s*\((?:interred|buried|later\s+reinterred)|$)/.exec(
            titleTxt
          );
        if (explicitInMatch?.[1]) {
          const loc = explicitInMatch[1].trim();
          if (/^London$/i.test(loc)) {
            full = 'London, England';
          } else if (loc.includes(',')) {
            const locLead = loc.split(',')[0]?.trim().toLowerCase() ?? '';
            const fullLow = (full ?? '').toLowerCase();
            // Keep more-specific city+county full_name (e.g. "Lexington, Fayette County, Kentucky") when title says "in Fayette County, Kentucky"
            if (!full || (!fullLow.startsWith(locLead) && !fullLow.includes(`, ${locLead}`))) {
              full = loc;
            }
          }
        }
        if (full) {
          full = full.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim();
        }
        return full;
      };
      const preferMoreSpecificEdtf = (
        personEdtf: string | null | undefined,
        eventEdtf: string | null | undefined
      ): string | null | undefined => {
        if (
          personEdtf &&
          eventEdtf &&
          eventEdtf.length > personEdtf.length &&
          eventEdtf.startsWith(personEdtf)
        ) {
          return eventEdtf;
        }
        return personEdtf ?? eventEdtf;
      };

      const resolvedBirthEdtf = preferMoreSpecificEdtf(person.birth_edtf, birthEv?.edtf_date);
      const resolvedDeathEdtf = preferMoreSpecificEdtf(person.death_edtf, deathEv?.edtf_date);
      const birthPlaceFull = resolveVitalEventPlaceFull(birthEv, extractEdtfYear(resolvedBirthEdtf));
      const deathPlaceFull = resolveVitalEventPlaceFull(deathEv, extractEdtfYear(resolvedDeathEdtf));
      const firstPlaceId = person.primary_place_id ?? personEvents.find((e) => e.place_id)?.place_id;
      const primaryPlaceFull = firstPlaceId
        ? (placeById.get(firstPlaceId)?.full_name ?? placeById.get(firstPlaceId)?.name)?.replace(
            /,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i,
            ''
          )
        : undefined;

      const vitalBirthLabel =
        birthEv &&
        /\bbapti[sz]/i.test(birthEv.title ?? '') &&
        !/\bborn\b|\bbirth\b/i.test(birthEv.title ?? '') &&
        (!person.birth_edtf || person.birth_edtf === birthEv.edtf_date)
          ? 'BAPTIZED'
          : 'BORN';
      const vitalDeathLabel =
        deathEv &&
        /\bburial|buried|interred\b/i.test(deathEv.title ?? '') &&
        !/\bdeath\b|\bdied\b/i.test(deathEv.title ?? '') &&
        (!person.death_edtf || person.death_edtf === deathEv.edtf_date)
          ? 'BURIED'
          : 'DIED';

      const vitalBirthLine =
        [formatArchivalDate(resolvedBirthEdtf), birthPlaceFull ? typographize(birthPlaceFull) : '']
          .filter(Boolean)
          .join(' · ') || undefined;
      const vitalDeathLine =
        [formatArchivalDate(resolvedDeathEdtf), deathPlaceFull ? typographize(deathPlaceFull) : '']
          .filter(Boolean)
          .join(' · ') || undefined;

      const vitalPlaceIdSet = new Set<string>([
        ...collectPlaceHierarchyIds(birthEv?.place_id),
        ...collectPlaceHierarchyIds(deathEv?.place_id),
        ...collectPlaceHierarchyIds(person.primary_place_id),
      ]);
      // Scan resolved vital lines (e.g. "Riverside, Illinois", "Saluda, Virginia") so state-level Gazetteer/Index entries capture uncataloged towns!
      if (placeMentionMatcher) {
        for (const vLine of [vitalBirthLine, vitalDeathLine]) {
          if (!vLine) continue;
          for (const vm of placeMentionMatcher.findMatches(vLine)) {
            for (const plId of searchablePlaceIdsByLowerName.get(vm.key) ?? []) {
              for (const ancId of collectPlaceHierarchyIds(plId)) {
                vitalPlaceIdSet.add(ancId);
              }
            }
          }
        }
      }
      for (const vpid of vitalPlaceIdSet) {
        recordPlacePersonLink(vpid, person.id);
      }

      // Parse structured biography narratives + footnotes FIRST (so narrative citations get low footnote numbers)
      const personCitations = new Set<number>();
      const registerPersonSource = (sid: string): number | null => {
        const num = registerSource(sid);
        if (num !== null) {
          personCitations.add(num);
        }
        return num;
      };

      const biographyParagraphs: string[] = [];
      for (const nar of personNarratives) {
        if (nar.title && personNarratives.length > 1) {
          biographyParagraphs.push(`**${nar.title}**`);
        }
        biographyParagraphs.push(...splitMarkdownParagraphs(nar.body_md));
      }

      const rawRenderedBlocks: RenderedNarrativeBlock[] = [];
      let usedDropCap = false;
      const bioSummaryText =
        'bio_summary' in person && typeof person.bio_summary === 'string' ? person.bio_summary.trim() : '';
      if (bioSummaryText) {
        const bioBlocks = renderMarkdownBlocksWithProofs(bioSummaryText, { dropCapFirst: true });
        rawRenderedBlocks.push(...bioBlocks);
        usedDropCap = bioBlocks.length > 0;
        if (biographyParagraphs.length === 0) {
          biographyParagraphs.push(...splitMarkdownParagraphs(bioSummaryText));
        }
      }

      const hasDedicatedNarratives = Boolean(dedicatedNars && dedicatedNars.length > 0);
      const narrativeParticipantIds = new Set<string>();
      for (const pn of personNarratives) {
        for (const pid of pn.person_ids ?? []) narrativeParticipantIds.add(pid);
      }
      let narrativeLeadTitle: string | undefined;
      for (let ni = 0; ni < personNarratives.length; ni += 1) {
        const curNar = personNarratives[ni];
        if (!curNar) continue;
        if (hasDedicatedNarratives) {
          for (const pid of curNar.person_ids ?? []) {
            if (pid !== person.id && scopedPersonIds.has(pid)) {
              const relP = personById.get(pid);
              if (relP) {
                recordPersonIndexMention(
                  buildPersonIndexName(relP, formatDeceasedLifespan(relP), hasHomonym(relP)),
                  person.id,
                  false
                );
              }
            }
          }
          for (const plId of curNar.place_ids ?? []) {
            recordPlacePersonLink(plId, person.id);
          }
        }
        const citeNums = (curNar.source_ids ?? [])
          .map((sid) => registerPersonSource(sid))
          .filter((n): n is number => n !== null);
        const citeSup = citeNums.length > 0 ? citeNums.toSorted((a, b) => a - b).join(',') : undefined;
        const rawFilteredMd = curNar.body_md
          .split(/\r?\n/)
          .filter((ln) => !/^\s*\|/.test(ln) && !/^\s*---+$/.test(ln))
          .join('\n');
        const normalizedMd = normalizeSingleNewlineMarkdownParagraphs(
          restoreNordicPlaceDiacritics(rawFilteredMd)
        );
        const unfusedMd = ni === 0 ? splitOversizedOpeningMarkdownParagraph(normalizedMd) : normalizedMd;
        const narBlocks = renderMarkdownBlocksWithProofs(unfusedMd, {
          dropCapFirst: !usedDropCap && ni === 0,
          citeSuperscript: citeSup,
          resolveFootnote: (sid) => registerPersonSource(sid),
          stripLeadingH1: true,
        });
        if (narBlocks.length > 0 && ni === 0) {
          usedDropCap = true;
        }
        for (const blk of narBlocks) {
          for (const pr of blk.proofRefs) {
            if (pr.footnoteNum) personCitations.add(pr.footnoteNum);
          }
        }
        if (ni === 0) {
          if (
            curNar.title &&
            !curNar.title.toLowerCase().includes(cleanName.toLowerCase()) &&
            narBlocks[0]?.kind !== 'heading'
          ) {
            narrativeLeadTitle = typographize(curNar.title);
          }
        } else if (curNar.title && narBlocks[0]?.kind !== 'heading') {
          const hTitle = typographize(curNar.title);
          rawRenderedBlocks.push({
            kind: 'heading',
            html: `<h3>${hTitle.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</h3>`,
            plainText: hTitle,
            proofRefs: [],
          });
        }
        rawRenderedBlocks.push(...narBlocks);
      }

      // Select & classify inline primary-source proof photos/scans/headstones linked to this biography!
      const openingBlockCount = Math.min(rawRenderedBlocks.length, 3);
      const proofSelection = selectInlineBiographyProofMedia({
        personId: person.id,
        isDedicatedNarrative: hasDedicatedNarratives,
        personBirthYear: pBirthYear,
        personDeathYear: pDeathYear,
        excludeSharedMediaIds: usedSharedInlineMediaIds,
        blocks: rawRenderedBlocks,
        openingBlockCount,
        personMedia: primaryPersonMedia,
        mediaById,
        mediaBySourceId,
        cameoMediaId: cameoMedia?.id,
        hasPortraitCameo: Boolean(cameoMedia),
        isRenderableUri: isIrRenderableImageFile,
        maxContinuationExhibits: 3,
        imageDimensionsByFile: opts.imageDimensionsByFile,
      });

      const buildIrExhibit = (
        ex: SelectedInlineProofExhibit,
        figNum: number,
        placement: BookIrInlineExhibit['placement']
      ): BookIrInlineExhibit => {
        const maxCapChars = placement === 'rail' ? 205 : placement === 'opener-main' ? 265 : 320;
        const maxProvChars = placement === 'rail' ? 132 : placement === 'opener-main' ? 145 : 185;
        const cleanedProvenanceInput = ex.media.provenance?.replace(
          /,?\s*\b(?:IO_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
          ''
        );
        const rawMeta = formatUniquePlateMeta(
          ex.media.caption ?? '',
          ex.media.date_edtf,
          cleanedProvenanceInput
        )
          .replace(/\b(leaves|pp\.?|pages|fols?\.?)\s+(\d+)-(\d+)\b/gi, '$1 $2–$3')
          .replace(/,\s*$/, '')
          .trim();
        const provenanceLine = trimTextToClauseBoundary(rawMeta, maxProvChars, false);
        const dedupedRawCap = (ex.media.caption || ex.media.kind.replaceAll('_', ' '))
          .replace(
            provenanceLine && /NAID\s+\d+/i.test(provenanceLine) ? /\s*\(NARA\s+NAID\s+\d+[^)]*\)/gi : /$^/,
            ''
          )
          .replace(
            provenanceLine && /\bM\d+,\s*Roll\s+\d+/i.test(provenanceLine)
              ? /\s*\(NARA\s+M\d+,\s*Roll\s+\d+[^)]*\)/gi
              : /$^/,
            ''
          );
        const baseCap = formatInlineProofCaption(dedupedRawCap, maxCapChars + 32);
        const cleanCap = trimTextToClauseBoundary(baseCap, maxCapChars + 40, true);
        const exCrop = resolveMediaCropInsets(
          ex.media.file,
          ex.media.kind,
          ex.media.caption,
          ex.media.provenance
        );
        return {
          figNum,
          mediaId: ex.media.id,
          file: ex.media.file,
          placement,
          afterBlockIndex: ex.afterBlockIndex,
          layout: ex.layout,
          aspectRatio: ex.aspectRatio,
          footnoteNums: ex.footnoteNums,
          provenanceLine,
          caption: cleanCap,
          ...(exCrop ? { cropInsets: exCrop } : {}),
        };
      };

      const inlineExhibits: BookIrInlineExhibit[] = [];
      const workingBlocksHtml = rawRenderedBlocks.map((b) => b.html);
      if (!cameoMedia && proofSelection.openerRailExhibit) {
        inlineExhibits.push(buildIrExhibit(proofSelection.openerRailExhibit, 1, 'rail'));
      }
      const proseOrderedSelected: Array<{
        readonly raw: SelectedInlineProofExhibit;
        readonly placement: 'opener-main' | 'continuation';
      }> = [
        ...(cameoMedia && proofSelection.openerRailExhibit
          ? [{ raw: proofSelection.openerRailExhibit, placement: 'opener-main' as const }]
          : []),
        ...(proofSelection.openerMainExhibit
          ? [{ raw: proofSelection.openerMainExhibit, placement: 'opener-main' as const }]
          : []),
        ...proofSelection.continuationExhibits.map((raw) => ({
          raw,
          placement: 'continuation' as const,
        })),
      ].toSorted((a, b) => {
        const tierDiff = (a.placement === 'opener-main' ? 0 : 1) - (b.placement === 'opener-main' ? 0 : 1);
        return tierDiff !== 0 ? tierDiff : (a.raw.afterBlockIndex ?? 0) - (b.raw.afterBlockIndex ?? 0);
      });

      let nextFigNum = inlineExhibits.length + 1;
      for (const item of proseOrderedSelected) {
        inlineExhibits.push(buildIrExhibit(item.raw, nextFigNum++, item.placement));
      }

      // Inject `(see Fig. N)` callouts into the citing block HTML before parsing inline runs
      for (const ex of inlineExhibits) {
        if (ex.placement === 'rail') continue;
        let attached = false;
        if (
          ex.afterBlockIndex !== undefined &&
          ex.afterBlockIndex >= 0 &&
          ex.afterBlockIndex < workingBlocksHtml.length
        ) {
          const targetHtml = workingBlocksHtml[ex.afterBlockIndex];
          if (targetHtml) {
            workingBlocksHtml[ex.afterBlockIndex] = attachFigCalloutToHtml(
              targetHtml,
              ex.figNum,
              ex.footnoteNums
            );
            attached = true;
          }
        }
        if (!attached) {
          for (let bi = 0; bi < workingBlocksHtml.length; bi += 1) {
            const h = workingBlocksHtml[bi];
            if (!h?.includes('cite-ref')) continue;
            const matchesFn = ex.footnoteNums.some((fn) =>
              new RegExp(`<sup class="cite-ref">[^<]*\\b${fn}\\b[^<]*</sup>`).test(h)
            );
            if (matchesFn) {
              workingBlocksHtml[bi] = attachFigCalloutToHtml(h, ex.figNum, ex.footnoteNums);
              break;
            }
          }
        }
      }

      const actuallyEmbeddedMediaIds = new Set<string>();
      for (const ex of inlineExhibits) {
        actuallyEmbeddedMediaIds.add(ex.mediaId);
        allDossierDisplayedMediaIds.add(ex.mediaId);
        usedSharedInlineMediaIds.add(ex.mediaId);
      }

      let assignedDropCap = false;
      const narrativeBlocks: BookIrNarrativeBlock[] = rawRenderedBlocks.map((blk, bi) => {
        const htmlWithCallouts = workingBlocksHtml[bi] ?? blk.html;
        const isFirstProse = !assignedDropCap && blk.kind === 'paragraph';
        if (isFirstProse) {
          assignedDropCap = true;
        }
        const blkPlaceIds = new Set<string>();
        if (placeMentionMatcher && blk.plainText) {
          for (const m of placeMentionMatcher.findMatches(blk.plainText)) {
            for (const plId of searchablePlaceIdsByLowerName.get(m.key) ?? []) {
              for (const ancId of collectPlaceHierarchyIds(plId)) {
                blkPlaceIds.add(ancId);
              }
            }
          }
        }
        const blkPersonIds = new Set<string>();
        if (personMentionMatcher && blk.plainText) {
          for (const m of personMentionMatcher.findMatches(blk.plainText)) {
            const cands = searchablePersonIdsByLowerName.get(m.key) ?? [];
            const resolvedCands =
              cands.length <= 1 ? cands : cands.filter((cid) => narrativeParticipantIds.has(cid));
            for (const pid of resolvedCands) {
              if (pid !== person.id && scopedPersonIds.has(pid)) {
                blkPersonIds.add(pid);
                const relObj = personById.get(pid);
                if (relObj) {
                  recordPersonIndexMention(
                    buildPersonIndexName(relObj, formatDeceasedLifespan(relObj), hasHomonym(relObj)),
                    person.id,
                    false
                  );
                }
              }
            }
          }
        }
        return {
          kind: blk.kind,
          plainText: blk.plainText,
          runs: parseHtmlInlineRuns(htmlWithCallouts),
          ...(isFirstProse ? { dropCap: true } : {}),
          ...(blkPlaceIds.size > 0 ? { mentionedPlaceIds: [...blkPlaceIds] } : {}),
          ...(blkPersonIds.size > 0 ? { mentionedPersonIds: [...blkPersonIds] } : {}),
        };
      });

      // Chronological life events (own lifetime filtered + explicit posthumous estate/burial guard)
      const birthYr = extractEdtfYear(person.birth_edtf);
      const deathYr = extractEdtfYear(person.death_edtf);
      const ownTimelineEvents = personEvents.filter((ev) => {
        const y = extractEdtfYear(ev.edtf_date) ?? ev.year;
        if (birthYr && typeof y === 'number' && y < birthYr - 1) {
          return false;
        }
        if (deathYr && typeof y === 'number' && y > deathYr) {
          const myRole = (ev.participants ?? []).find((pt) => pt.person_id === person.id)?.role ?? '';
          const isEstateOrBurial =
            myRole === 'estate' ||
            (isPrimarySubject(ev) &&
              /\b(?:probate|estate|will|appraisement|burial|interment|reinterment|redeemed)\b/i.test(
                `${ev.title ?? ''} ${ev.summary ?? ''}`
              ));
          return isEstateOrBurial;
        }
        return true;
      });
      const dedupedEvents = deduplicateChronologicalEvents(ownTimelineEvents);

      const irEvents: BookIrEventItem[] = dedupedEvents.map((ev) => {
        const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
        const placeObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
        const rawPlaceName = placeObj?.name ?? '';
        const cleanPlName = rawPlaceName
          ? restoreNordicPlaceDiacritics(typographize(rawPlaceName.replace(/\s*\([^)]*\)/g, '').trim()))
          : '';
        const baseCounty = cleanPlName.replace(/\s+County$/i, '').trim();

        let evTitle = restoreNordicPlaceDiacritics(
          typographize(ev.title ?? ev.summary ?? ev.category ?? 'Recorded event')
        )
          .replace(/\bresided in Rural\b/gi, 'resided in rural township')
          .replace(/\bResided in\b/g, 'resided in')
          .replace(/\bGraduated from\b/g, 'graduated from')
          .replace(/\bAttended\b/g, 'attended');

        if (
          cleanPlName &&
          baseCounty &&
          baseCounty !== cleanPlName &&
          evTitle.toLowerCase().endsWith(`in ${baseCounty.toLowerCase()}`)
        ) {
          evTitle = `${evTitle.slice(0, evTitle.length - baseCounty.length)}${cleanPlName}`;
        }
        const evYr = extractEdtfYear(ev.edtf_date) ?? ev.year;
        if (
          deathYr &&
          typeof evYr === 'number' &&
          evYr > deathYr + 1 &&
          !/posthumous|estate/i.test(evTitle)
        ) {
          evTitle = `${evTitle} (posthumous estate record)`;
        }
        const baseCity = cleanPlName.replace(/,\s*D\.C\.$/i, '').trim();
        const hasExplicitTitleLocality =
          /\b(?:in|at|near|from|to)\s+[A-Z][A-Za-z.'’() -]+,\s*[A-Z][A-Za-z.'’ -]+/.test(evTitle) ||
          /\bin\s+London\b/i.test(evTitle) ||
          /\bBattle of\s+[A-Z][A-Za-z’' -]+\s+in\s+[A-Z]/.test(evTitle);
        const showPlace =
          Boolean(cleanPlName) &&
          !hasExplicitTitleLocality &&
          !evTitle.toLowerCase().includes(cleanPlName.toLowerCase()) &&
          !(
            baseCounty &&
            baseCounty.length >= 4 &&
            evTitle.toLowerCase().includes(baseCounty.toLowerCase())
          ) &&
          !(baseCity && baseCity.length >= 5 && evTitle.toLowerCase().includes(baseCity.toLowerCase()));

        const evPlaceIdSet = new Set<string>(
          hasExplicitTitleLocality ? [] : collectPlaceHierarchyIds(ev.place_id)
        );
        if (placeMentionMatcher) {
          for (const em of placeMentionMatcher.findMatches(evTitle)) {
            for (const plId of searchablePlaceIdsByLowerName.get(em.key) ?? []) {
              for (const ancId of collectPlaceHierarchyIds(plId)) {
                evPlaceIdSet.add(ancId);
              }
            }
          }
        }
        for (const epId of evPlaceIdSet) {
          recordPlacePersonLink(epId, person.id);
        }

        const evCites: number[] = [];
        for (const srcRef of ev.sources ?? []) {
          const num = registerPersonSource(srcRef.source_id);
          if (num !== null && !evCites.includes(num)) {
            evCites.push(num);
          }
        }
        const evPlaceIds = [...evPlaceIdSet];
        const renderedRowText = `${evTitle} ${showPlace ? cleanPlName : ''}`;
        const renderedRowLow = renderedRowText.toLowerCase();
        const isNamedInRenderedRow = (relObj: Person): boolean => {
          const fullClean = cleanPersonDisplayName(relObj.full_name);
          const strippedNick = fullClean.replace(/\s+“[^”]+”/g, '').trim();
          for (const surf of [fullClean, strippedNick]) {
            if (!surf) continue;
            const escSurf = surf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`\\b${escSurf}(?=$|[^A-Za-z])`, 'i').test(renderedRowText)) {
              return true;
            }
          }
          const givenFirst = cleanPersonDisplayName(relObj.given_name || '')
            .replace(/“[^”]*”/g, '')
            .trim()
            .split(/\s+/)[0]
            ?.toLowerCase();
          const surLow = (relObj.surname ?? '').trim().toLowerCase();
          if (givenFirst && givenFirst.length >= 3 && surLow && surLow.length >= 3) {
            const escGiv = givenFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const escSur = surLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            // Require word-bounded given name followed within 0-2 tokens (or shared "given and X surname") by word-bounded surname
            if (
              new RegExp(`\\b${escGiv}\\b(?:\\s+(?:[a-z.]+|“[^”]+”)){0,2}\\s+\\b${escSur}\\b`, 'i').test(
                renderedRowLow
              )
            ) {
              return true;
            }
          }
          return false;
        };
        const evPartPids: string[] = [];
        for (const pt of ev.participants ?? []) {
          if (pt.person_id !== person.id && scopedPersonIds.has(pt.person_id)) {
            const relObj = personById.get(pt.person_id);
            if (relObj && isNamedInRenderedRow(relObj)) {
              evPartPids.push(pt.person_id);
              recordPersonIndexMention(
                buildPersonIndexName(relObj, formatDeceasedLifespan(relObj), hasHomonym(relObj)),
                person.id,
                false
              );
            }
          }
        }
        const bestConfRank = Math.max(
          0,
          ...(ev.sources ?? [])
            .filter((s) => {
              const sObj = sourceById.get(s.source_id);
              return sObj ? !isDraftPlaceholderSource(sObj) : true;
            })
            .map((s) => {
              const c = (s.confidence ?? 'high').toLowerCase();
              return c === 'high' || c === 'confirmed' ? 3 : c === 'medium' || c === 'inferred' ? 2 : 1;
            })
        );
        const bestConfStr =
          bestConfRank >= 3 ? 'high' : bestConfRank === 2 ? 'medium' : (ev.sources?.[0]?.confidence ?? 'low');
        const badge = formatConfidenceBadge(bestConfStr);

        return {
          id: ev.id,
          kind: ev.category ?? ev.event_kind ?? 'event',
          dateLabel: dateStr,
          sortYear: extractEdtfYear(ev.edtf_date),
          placeName: rawPlaceName || undefined,
          description: ev.summary ?? ev.title,
          titleLabel: evTitle,
          placeLabel: showPlace ? cleanPlName : undefined,
          confidenceTier: badge.tier,
          confidenceLabel: badge.label as 'Confirmed' | 'Inferred' | 'Possible',
          citationIndices: evCites,
          ...(evPlaceIds.length > 0 ? { placeIds: evPlaceIds } : {}),
          ...(evPartPids.length > 0 ? { participantPersonIds: evPartPids } : {}),
        };
      });

      // Capture place mentions in narratives as well
      if (placeMentionMatcher && personNarratives.length > 0) {
        const narJoined = personNarratives.map((n) => n.body_md).join(' ');
        const seenMatched = new Set<string>();
        for (const m of placeMentionMatcher.findMatches(narJoined)) {
          if (!m.key || seenMatched.has(m.key)) continue;
          seenMatched.add(m.key);
          for (const plId of searchablePlaceIdsByLowerName.get(m.key) ?? []) {
            recordPlacePersonLink(plId, person.id);
          }
        }
      }

      // Structured Kinship Links
      const parents = parentsOf.get(person.id) ?? [];
      const spouses = spousesOf.get(person.id) ?? [];
      const children = (childrenOf.get(person.id) ?? []).toSorted((a, b) =>
        comparePeopleChronologically(a, b, scopedSortYears)
      );

      const toKinLink = buildMinimalKinLink;

      const parentLinks = parents.map((p) =>
        toKinLink(p, { isAdoptive: (p.lineage_group ?? '').toLowerCase().includes('adopt') })
      );
      const spouseLinks = spouses.map((s) => {
        if (s.is_living) {
          return toKinLink(s, { marriageDateLabel: undefined });
        }
        const sClean = cleanPersonDisplayName(s.full_name).toLowerCase();
        const mEv = personEvents.find(
          (e) =>
            ((e.category ?? '').toLowerCase() === 'marriage' || /\bmarri/i.test(e.title ?? '')) &&
            ((e.participants ?? []).some((pt) => pt.person_id === s.id) ||
              (e.title ?? '').toLowerCase().includes(sClean))
        );
        const mDate = mEv?.edtf_date ? formatArchivalDate(mEv.edtf_date) : undefined;
        return toKinLink(s, { marriageDateLabel: mDate || undefined });
      });
      const spouseIdSet = new Set(spouses.map((s) => s.id));
      const childLinks = children.map((c, ci) => {
        const cParents = (parentsOf.get(c.id) ?? safeFullParentsOf.get(c.id) ?? []).filter(
          (cp) => cp.id !== person.id
        );
        const coParent = cParents[0];
        let coParentLabel: string | undefined;
        if (coParent && (spouses.length > 1 || !spouseIdSet.has(coParent.id))) {
          coParentLabel = `with ${cleanPersonDisplayName(coParent.full_name)}`;
        } else if (!coParent && spouses.length > 0) {
          const anySpouseIsParent = spouses.some((sp) =>
            (childrenOf.get(sp.id) ?? safeFullChildrenOf.get(sp.id) ?? []).some((sc) => sc.id === c.id)
          );
          if (!anySpouseIsParent) {
            coParentLabel = 'by prior marriage';
          }
        }
        return toKinLink(c, { numeral: `${toRomanLower(ci + 1)}.`, coParentLabel });
      });

      // Compute full vs half-siblings for all dossiers (feeds both EPUB vital-box parity & stub kinship ledgers)
      const fullParents = parents.length > 0 ? parents : (safeFullParentsOf.get(person.id) ?? []);
      const myParentIdSet = new Set(fullParents.map((p) => p.id));
      const siblingMap = new Map<string, Person>();
      for (const par of fullParents) {
        for (const sib of childrenOf.get(par.id) ?? []) {
          if (sib.id !== person.id) siblingMap.set(sib.id, sib);
        }
        for (const sib of safeFullChildrenOf.get(par.id) ?? []) {
          if (sib.id !== person.id && !siblingMap.has(sib.id)) siblingMap.set(sib.id, sib);
        }
      }
      const sortedAllSiblings = [...siblingMap.values()].toSorted((a, b) =>
        comparePeopleChronologically(a, b, scopedSortYears)
      );
      const isHalfSibling = (sib: Person): boolean => {
        const sibParents = parentsOf.get(sib.id) ?? safeFullParentsOf.get(sib.id) ?? [];
        const sharedCount = sibParents.filter((sp) => myParentIdSet.has(sp.id)).length;
        if (myParentIdSet.size >= 2 && sibParents.length >= 2) {
          return sharedCount < 2;
        }
        if (sibParents.some((sp) => !myParentIdSet.has(sp.id)) && myParentIdSet.size >= 1) {
          return myParentIdSet.size >= 2 || sibParents.length >= 2;
        }
        return false;
      };
      const sortedFullSiblings = sortedAllSiblings.filter((s) => !isHalfSibling(s));
      const sortedHalfSiblings = sortedAllSiblings.filter((s) => isHalfSibling(s));
      const siblingLinks = sortedFullSiblings.map((s) => toKinLink(s));
      const halfSiblingLinks = sortedHalfSiblings.map((s) => toKinLink(s));

      // Stub-person Archival Record & Kinship Context enrichment when prose is absent or brief shared narrative
      let stubContext: BookIrStubContext | undefined;
      const totalProseChars = narrativeBlocks.reduce((acc, b) => acc + b.plainText.length, 0);
      const maxStubEvents = narrativeBlocks.length === 0 ? 8 : cameoMedia ? 5 : 8;
      const wantsLeadSynthesis = narrativeBlocks.length === 0;
      const wantsStubLedgerRows =
        inlineExhibits.length === 0 &&
        irEvents.length <= maxStubEvents &&
        (totalProseChars < 180 || (!hasDedicatedNarratives && !cameoMedia && totalProseChars < 460));

      if (wantsLeadSynthesis || wantsStubLedgerRows) {
        const relatedNarratives = mentioningSubjectNarrativesByPersonId.get(person.id) ?? [];
        const relatedSubjects: Person[] = [];
        const seenRelSubj = new Set<string>();
        for (const rn of relatedNarratives) {
          const sid = rn.subject_person_id;
          if (!sid || seenRelSubj.has(sid)) continue;
          const sp = personById.get(sid) ?? safeFullPersonById.get(sid);
          if (sp) {
            seenRelSubj.add(sid);
            relatedSubjects.push(sp);
          }
        }

        const stubSourceIds: string[] = [];
        const seenStubSrc = new Set<string>();
        const collectSrc = (sid?: string | null): void => {
          if (!sid || seenStubSrc.has(sid)) return;
          const srcObj = sourceById.get(sid);
          if (!srcObj || isDraftPlaceholderSource(srcObj)) return;
          seenStubSrc.add(sid);
          stubSourceIds.push(sid);
        };
        for (const ev of personEvents) {
          for (const s of ev.sources ?? []) collectSrc(s.source_id);
        }
        for (const m of allLinkedPersonMedia) collectSrc(m.source_id);
        if (stubSourceIds.length < 2) {
          for (const rn of relatedNarratives) {
            for (const sid of rn.source_ids ?? []) {
              if (stubSourceIds.length >= 3) break;
              collectSrc(sid);
            }
          }
        }

        const hasGroundedStub =
          fullParents.length > 0 ||
          spouses.length > 0 ||
          children.length > 0 ||
          irEvents.length > 0 ||
          stubSourceIds.length > 0;

        if (hasGroundedStub) {
          const altNamesClean = (person.alt_names ?? [])
            .map((a) => cleanPersonDisplayName(a))
            .filter((a) => a.length > 0 && a.toLowerCase() !== cleanName.toLowerCase());
          const recordedPlaceIds = new Set<string>();
          if (person.primary_place_id) recordedPlaceIds.add(person.primary_place_id);
          for (const ev of personEvents) {
            if (ev.place_id) recordedPlaceIds.add(ev.place_id);
          }
          const recordedPlaces = [...recordedPlaceIds]
            .map((pid) => placeById.get(pid)?.full_name ?? placeById.get(pid)?.name ?? '')
            .filter(Boolean)
            .map((pl) =>
              restoreNordicPlaceDiacritics(
                typographize(pl.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim())
              )
            );

          const makePersonSeg = (rel: Person): BookIrStubSegment => {
            const rName = cleanPersonDisplayName(rel.full_name);
            const rLife = formatMinimalRelativeLifespan(rel);
            return {
              text: `${rName}${rLife ? ` (${rLife})` : ''}`,
              personRefId: rel.is_living ? undefined : rel.id,
              personInScope: !rel.is_living && scopedPersonIds.has(rel.id),
            };
          };

          let leadSegments: BookIrStubSegment[] | undefined;
          if (narrativeBlocks.length === 0) {
            const segs: BookIrStubSegment[] = [{ text: cleanName, bold: true }];
            if (lifespan && lifespan !== 'Dates unknown') {
              segs.push({ text: ` (${lifespan})` });
            }
            if (altNamesClean.length > 0) {
              const isEpithetOrNick = altNamesClean.some((a) => /[“"']|\bof\s+|\bLittle\b/i.test(a));
              const altIntro = isEpithetOrNick
                ? ', known in family and historical accounts as '
                : ', also recorded as ';
              segs.push({ text: altIntro });
              altNamesClean.forEach((a, ai) => {
                if (ai > 0) segs.push({ text: ' and ' });
                segs.push({ text: a, italic: true });
              });
              segs.push({ text: ',' });
            }
            const needsThe = /\b(?:Line|Ancestors|Branch)\b/i.test(group.title);
            segs.push({ text: ` is documented in Generation ${genRoman} of ${needsThe ? 'the ' : ''}` });
            segs.push({ text: group.title, italic: true });
            const leadPlace = birthPlaceFull ? typographize(birthPlaceFull) : recordedPlaces[0];
            if (leadPlace) {
              segs.push({ text: ` in ${leadPlace}` });
            }
            if (fullParents.length > 0) {
              const roleWord = person.sex === 'F' ? 'daughter' : person.sex === 'M' ? 'son' : 'child';
              segs.push({ text: `${leadPlace?.includes(',') ? ',' : ''} as the ${roleWord} of ` });
              fullParents.forEach((par, pi) => {
                if (pi > 0) segs.push({ text: ' and ' });
                segs.push(makePersonSeg(par));
              });
            } else if (spouses.length > 0) {
              const spRole = person.sex === 'F' ? 'wife' : person.sex === 'M' ? 'husband' : 'spouse';
              segs.push({ text: `${leadPlace?.includes(',') ? ',' : ''} as the ${spRole} of ` });
              spouses.forEach((sp, si) => {
                if (si > 0) segs.push({ text: ' and ' });
                segs.push(makePersonSeg(sp));
              });
              if (children.length > 0) {
                const parRole = person.sex === 'F' ? 'mother' : person.sex === 'M' ? 'father' : 'parent';
                segs.push({ text: ` and ${parRole} of ` });
                if (children.length <= 2) {
                  children.forEach((ch, ci) => {
                    if (ci > 0) segs.push({ text: ' and ' });
                    segs.push(makePersonSeg(ch));
                  });
                } else if (children[0]) {
                  segs.push({
                    text: `${pluralize(children.length, 'documented child', 'documented children')}, including `,
                  });
                  segs.push(makePersonSeg(children[0]));
                }
              }
            }
            segs.push({ text: '.' });
            if (fullParents.length > 0 && (spouses.length > 0 || children.length > 0)) {
              const pronoun = person.sex === 'F' ? 'She' : person.sex === 'M' ? 'He' : cleanName;
              if (spouses.length > 0) {
                segs.push({ text: ` ${pronoun} married ` });
                spouses.forEach((sp, si) => {
                  if (si > 0) segs.push({ text: ' and subsequently ' });
                  segs.push(makePersonSeg(sp));
                });
                if (children.length > 0) {
                  segs.push({
                    text: `, with ${pluralize(children.length, 'documented child', 'documented children')} recorded in this archive`,
                  });
                }
                segs.push({ text: '.' });
              }
            }
            if (sortedFullSiblings.length > 0 || sortedHalfSiblings.length > 0) {
              const inScopeSibCount = sortedAllSiblings.filter((s) => scopedPersonIds.has(s.id)).length;
              const kinDesc =
                sortedFullSiblings.length > 0 && sortedHalfSiblings.length > 0
                  ? `${pluralize(sortedFullSiblings.length, 'other documented sibling')} and ${pluralize(sortedHalfSiblings.length, 'half-sibling')}`
                  : sortedHalfSiblings.length > 0
                    ? pluralize(sortedHalfSiblings.length, 'documented half-sibling')
                    : pluralize(sortedFullSiblings.length, 'other documented sibling');
              segs.push({
                text: ` Archival kinship records connect ${person.given_name || cleanName} with ${kinDesc} profiled in this volume${inScopeSibCount > 0 && inScopeSibCount !== sortedAllSiblings.length ? ` (${pluralize(inScopeSibCount, 'kin dossier')} cross-referenced)` : ''}.`,
              });
            }
            if (relatedSubjects.length > 0) {
              segs.push({
                text: ` Extended household narrative and primary-record analysis appear in the biographical ${relatedSubjects.length === 1 ? 'dossier' : 'dossiers'} of `,
              });
              relatedSubjects.slice(0, 3).forEach((sp, si, arr) => {
                if (si > 0) segs.push({ text: si === arr.length - 1 ? ' and ' : ', ' });
                segs.push(makePersonSeg(sp));
              });
              segs.push({ text: '.' });
            }
            leadSegments = segs;
          }

          const rows: Array<{ label: string; segments: BookIrStubSegment[] }> = [];
          const lineageSegs: BookIrStubSegment[] = [
            { text: group.title },
            { text: ' · ', middot: true },
            { text: `Generation ${genRoman}` },
          ];
          if (altNamesClean.length > 0) {
            lineageSegs.push({ text: ' · ', middot: true });
            lineageSegs.push({ text: 'Recorded variants: ' });
            altNamesClean.forEach((a, ai) => {
              if (ai > 0) lineageSegs.push({ text: ', ' });
              lineageSegs.push({ text: a, italic: true });
            });
          }
          rows.push({ label: 'Lineage', segments: lineageSegs });

          // Omit Parentage row when identical in-scope parents are already rendered in the adjacent Left Rail
          if (fullParents.length > 0 && parentLinks.length === 0) {
            const pSegs: BookIrStubSegment[] = [];
            fullParents.forEach((par, pi) => {
              if (pi > 0) pSegs.push({ text: ' · ', middot: true });
              pSegs.push(makePersonSeg(par));
            });
            rows.push({ label: 'Parentage', segments: pSegs });
          }

          const pushSiblingRow = (rowLbl: string, list: readonly Person[], noun: string): void => {
            if (list.length === 0) return;
            const shownSibs = list.slice(0, 6);
            const remSibs = list.length - shownSibs.length;
            const sibSegs: BookIrStubSegment[] = [];
            shownSibs.forEach((s, si) => {
              if (si > 0) sibSegs.push({ text: ' · ', middot: true });
              sibSegs.push(makePersonSeg(s));
            });
            if (remSibs > 0) {
              sibSegs.push({
                text: ` (+${pluralize(remSibs, `additional documented ${noun}`)})`,
                italic: true,
              });
            }
            rows.push({ label: rowLbl, segments: sibSegs });
          };
          pushSiblingRow('Siblings', sortedFullSiblings, 'sibling');
          pushSiblingRow('Half-Siblings', sortedHalfSiblings, 'half-sibling');

          // Omit Household row when Spouse & Children are already rendered in the adjacent Left Rail
          if (
            (spouses.length > 0 || children.length > 0) &&
            spouseLinks.length === 0 &&
            childLinks.length === 0
          ) {
            const hSegs: BookIrStubSegment[] = [];
            if (spouses.length > 0) {
              hSegs.push({ text: 'Spouse: ' });
              spouses.forEach((s, si) => {
                if (si > 0) hSegs.push({ text: ', ' });
                hSegs.push(makePersonSeg(s));
              });
            }
            if (children.length > 0) {
              if (hSegs.length > 0) hSegs.push({ text: ' · ', middot: true });
              hSegs.push({ text: `Children (${children.length}): ` });
              children.slice(0, 5).forEach((c, ci) => {
                if (ci > 0) hSegs.push({ text: ', ' });
                hSegs.push(makePersonSeg(c));
              });
              if (children.length > 5) {
                hSegs.push({ text: ` (+${children.length - 5} more)` });
              }
            }
            rows.push({ label: 'Household', segments: hSegs });
          }

          const allStubPlaceIds = [
            ...new Set([...recordedPlaceIds].flatMap((pid) => collectPlaceHierarchyIds(pid))),
          ];
          if (recordedPlaces.length > 0) {
            const locSegs: BookIrStubSegment[] = [];
            recordedPlaces.slice(0, 3).forEach((pl, pi) => {
              if (pi > 0) locSegs.push({ text: ' · ', middot: true });
              locSegs.push({ text: pl });
            });
            rows.push({
              label: 'Localities',
              segments: locSegs,
              ...(allStubPlaceIds.length > 0 ? { placeIds: allStubPlaceIds } : {}),
            });
          }

          const vitalCoverageNote =
            person.birth_edtf && person.death_edtf
              ? 'Birth and mortality dates documented in archival registers.'
              : person.birth_edtf && !person.death_edtf
                ? 'Birth date documented in civil/parish registers; subsequent death or marriage entry not yet located in extant records.'
                : !person.birth_edtf && person.death_edtf
                  ? 'Death/burial entry documented; birth register entry remains unlocated.'
                  : 'Vital dates unrecorded in extant indexed registers; identity established via kinship records.';
          const statusParts = [
            pluralize(irEvents.length, 'chronological life event'),
            pluralize(stubSourceIds.length, 'cited archival source'),
            ...(allLinkedPersonMedia.filter((m) => m.id !== cameoMedia?.id && m.kind !== 'portrait').length >
            0
              ? [
                  pluralize(
                    allLinkedPersonMedia.filter((m) => m.id !== cameoMedia?.id && m.kind !== 'portrait')
                      .length,
                    'linked documentary record scan'
                  ),
                ]
              : []),
          ];
          rows.push({
            label: 'Status',
            segments: [{ text: `${statusParts.join(' · ')}. ` }, { text: vitalCoverageNote, italic: true }],
          });

          const citedSources = stubSourceIds.slice(0, 4).flatMap((sid) => {
            const srcObj = sourceById.get(sid);
            if (!srcObj) return [];
            const citationNum = registerPersonSource(sid);
            const formatted = getFormattedSource(srcObj);
            return [
              {
                citationNum,
                formattedText: formatted.text,
                formattedHtml: formatted.html,
              },
            ];
          });

          const nonPortraitScans = allLinkedPersonMedia.filter(
            (m) => m.id !== cameoMedia?.id && m.kind !== 'portrait'
          );
          const shownScans = nonPortraitScans.slice(0, 2);
          const archivalScans = shownScans.map((m) =>
            trimTextToClauseBoundary(
              formatInlineProofCaption(m.caption || 'Archival record scan', 180),
              185,
              true
            )
          );
          const scanPlaceIdSet = new Set<string>();
          const scanPersonIdSet = new Set<string>();
          for (const sm of shownScans) {
            for (const pid of resolveMediaPersonIds(sm)) {
              if (pid !== person.id && scopedPersonIds.has(pid)) {
                scanPersonIdSet.add(pid);
              }
            }
            if (placeMentionMatcher && sm.caption) {
              for (const pm of placeMentionMatcher.findMatches(sm.caption)) {
                for (const plId of searchablePlaceIdsByLowerName.get(pm.key) ?? []) {
                  for (const anc of collectPlaceHierarchyIds(plId)) scanPlaceIdSet.add(anc);
                }
              }
            }
          }

          stubContext = wantsStubLedgerRows
            ? {
                leadSegments,
                rows,
                citedSources,
                archivalScans,
                ...(scanPlaceIdSet.size > 0 ? { scanPlaceIds: [...scanPlaceIdSet] } : {}),
                ...(scanPersonIdSet.size > 0 ? { scanPersonIds: [...scanPersonIdSet] } : {}),
              }
            : leadSegments
              ? {
                  leadSegments,
                  rows: [],
                  citedSources: [],
                  archivalScans: [],
                }
              : undefined;
        }
      }

      // Per-person exhibition plates (non-cameo, non-inline, non-scan photos)
      const rawPersonPlates = primaryPersonMedia.filter(
        (m) =>
          isIrRenderableImageFile(m.file) &&
          !actuallyEmbeddedMediaIds.has(m.id) &&
          (!cameoMedia || m.id !== cameoMedia.id) &&
          m.kind !== 'record_scan' &&
          m.kind !== 'document_scan' &&
          m.kind !== 'headstone'
      );
      const resolvePlateMaxHeightIn = (fileUri: string): number | undefined => {
        const extD =
          opts.imageDimensionsByFile?.[fileUri] ??
          opts.imageDimensionsByFile?.[(fileUri.split('?')[0] ?? fileUri).split('/').pop() ?? ''];
        if (extD && extD.heightPx > 0 && extD.heightPx < 560) {
          return Number(Math.max(1.85, extD.heightPx / 202).toFixed(2));
        }
        return undefined;
      };
      const personExhibitionPlates: BookIrExhibitionPlateCard[] = rawPersonPlates.map((m) => {
        allDossierDisplayedMediaIds.add(m.id);
        globalPlateNum += 1;
        const split = splitArchivalPlateCaption(m.caption ?? '', `${cleanName} Archival Plate`);
        const metaLine = formatUniquePlateMeta(m.caption ?? '', m.date_edtf, m.provenance);
        const rightsLine = metaLine ? '' : 'Archival Family Collection';
        const plateCrop = resolveMediaCropInsets(m.file, m.kind, m.caption, m.provenance);
        const maxHeightIn = resolvePlateMaxHeightIn(m.file);
        return {
          plateNumber: globalPlateNum,
          mediaId: m.id,
          file: m.file,
          title: split.title || cleanPlateTitle(m.caption || `${cleanName} Archival Plate`),
          context:
            split.context ||
            `Archival photographic and documentary record associated with ${cleanName} (${lifespan}).`,
          metaLine,
          rightsLine,
          needsNegativeCrop: Boolean(plateCrop),
          ...(plateCrop ? { cropInsets: plateCrop } : {}),
          ...(maxHeightIn ? { maxHeightIn } : {}),
        };
      });

      const irMedia: BookIrMediaItem[] = allLinkedPersonMedia.map((med) => ({
        id: med.id,
        file: med.file,
        title: med.caption || cleanName,
        caption: med.caption ?? undefined,
        dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
        placeName: undefined,
        provenance: med.provenance ?? undefined,
        kind: med.kind,
        personIds: resolveMediaPersonIds(med),
      }));

      const lineageContext = buildDossierLineageContext({
        person,
        genRoman: genRoman ?? ngsqEntry?.preProgenitorSuperscript ?? 'I',
        familyName,
        hasPortrait: Boolean(cameoMedia),
        includeLiving,
        anchor: focalAnchorCouple,
        dossierPersonIds: scopedPersonIds,
        parentsOf,
        childrenOf,
        spousesOf,
        toKinLink: (rel) => toKinLink(rel),
      });

      // Record index mentions (principal dossier + kinship appearances + married-woman maiden cross-ref)
      const idxName = buildPersonIndexName(person, lifespan, hasHomonym(person));
      recordPersonIndexMention(idxName, person.id, true);
      for (const rel of [...parents, ...spouses, ...children]) {
        const relLife = formatMinimalRelativeLifespan(rel);
        recordPersonIndexMention(
          buildPersonIndexName(rel, relLife, hasHomonym(rel)),
          person.id,
          false,
          rel.is_living ? rel.id : undefined
        );
      }
      if (person.sex === 'F') {
        const maidenClean = person.surname?.trim() ?? '';
        if (maidenClean && maidenClean.toLowerCase() !== 'unknown' && maidenClean.toLowerCase() !== 'unk') {
          const marriedSurnames = new Set<string>();
          for (const sp of spouses) {
            const hs = sp.surname?.trim();
            if (hs && hs.toLowerCase() !== maidenClean.toLowerCase()) {
              marriedSurnames.add(hs);
            }
          }
          // Also capture married surname embedded at the end of full_name when spouse is outside scopedPeople
          // (e.g. "Mary Lincoln Isham" with surname="Lincoln", "Emilie Todd Helm" with surname="Todd")
          const nameWords = cleanName
            .replace(/\s+(?:Jr\.|Sr\.|II|III|IV)$/i, '')
            .trim()
            .split(/\s+/);
          const trailingWord = nameWords[nameWords.length - 1]?.replace(/[^A-Za-z'’-]/g, '') ?? '';
          if (
            nameWords.length >= 3 &&
            trailingWord.length >= 3 &&
            /^[A-Z]/.test(trailingWord) &&
            trailingWord.toLowerCase() !== maidenClean.toLowerCase()
          ) {
            marriedSurnames.add(trailingWord);
          }
          const cleanGiven = cleanPersonDisplayName(person.given_name);
          for (const husbSurname of marriedSurnames) {
            const marriedTerm = `${husbSurname}, ${cleanGiven} (${maidenClean})`;
            recordPersonIndexMention(marriedTerm, person.id, true);
            marriedAliasSyncPairs.push({
              marriedTerm,
              canonicalTerm: idxName,
              personId: person.id,
            });
          }
        }
      }

      return {
        id: person.id,
        dossierNumber: globalDossierNum,
        ...(ngsqEntry
          ? {
              registerNumber: ngsqEntry.registerNumber,
              entryKind: ngsqEntry.entryKind,
              isInlinePartner: ngsqEntry.isInlinePartner,
              ...(ngsqEntry.partnerOfPersonId ? { partnerOfPersonId: ngsqEntry.partnerOfPersonId } : {}),
              ...(ngsqEntry.continuationCitation
                ? { continuationCitation: ngsqEntry.continuationCitation }
                : {}),
              ...(ngsqEntry.continuationCategory
                ? { continuationCategory: ngsqEntry.continuationCategory }
                : {}),
              ...(ngsqEntry.errataNotes ? { errataNotes: ngsqEntry.errataNotes } : {}),
              ...(ngsqEntry.preProgenitorSuperscript
                ? { preProgenitorSuperscript: ngsqEntry.preProgenitorSuperscript }
                : {}),
            }
          : {}),
        generationNumber: genNum,
        ...(genRoman ? { generationRoman: genRoman } : {}),
        displayName: cleanName,
        sortName: cleanName,
        indexName: idxName,
        lifespan,
        birthYear: extractEdtfYear(resolvedBirthEdtf),
        deathYear: extractEdtfYear(resolvedDeathEdtf),
        birthDateLabel: formatArchivalDate(resolvedBirthEdtf) || undefined,
        birthPlace: birthPlaceFull ? typographize(birthPlaceFull) : undefined,
        deathDateLabel: formatArchivalDate(resolvedDeathEdtf) || undefined,
        deathPlace: deathPlaceFull ? typographize(deathPlaceFull) : undefined,
        vitalBirthLabel,
        vitalDeathLabel,
        vitalBirthLine,
        vitalDeathLine,
        ...(vitalPlaceIdSet.size > 0 ? { vitalPlaceIds: [...vitalPlaceIdSet] } : {}),
        primaryPlaceLabel: primaryPlaceFull ? typographize(primaryPlaceFull) : undefined,
        parentNames: parents.map((p) => cleanPersonDisplayName(p.full_name)),
        spouseNames: spouses.map((s) => cleanPersonDisplayName(s.full_name)),
        childNames: children.map((c) => cleanPersonDisplayName(c.full_name)),
        kinship: {
          parents: parentLinks,
          spouses: spouseLinks,
          children: childLinks,
          ...(siblingLinks.length > 0 ? { siblings: siblingLinks } : {}),
          ...(halfSiblingLinks.length > 0 ? { halfSiblings: halfSiblingLinks } : {}),
        },
        ...(lineageContext ? { lineageContext } : {}),
        portraitMediaId: cameoMedia?.id,
        portraitFile: cameoMedia?.file,
        portraitCaption,
        portraitProvenance,
        ...(cameoCropInsets ? { portraitCropInsets: cameoCropInsets } : {}),
        ...(portraitMaxWidthIn !== undefined ? { portraitMaxWidthIn } : {}),
        biographyParagraphs,
        narrativeLeadTitle,
        narrativeBlocks,
        inlineExhibits,
        stubContext,
        personExhibitionPlates,
        events: irEvents,
        media: irMedia,
        citationIndices: [...personCitations].sort((a, b) => a - b),
        estimatedLines: estimateDossierLines({
          biographyParagraphs,
          events: irEvents,
          inlineExhibits,
          personExhibitionPlates,
        }),
      };
    });

    const chapterRegRange = formatRegisterRangeLabel(dossiers.map((d) => d.registerNumber));
    return {
      id: group.id,
      number: chIdx + 1,
      romanNumeral: toRomanUpper(chIdx + 1),
      title: group.title,
      subtitle: group.subtitle,
      yearSpan: formatYearSpan(dossiers),
      ...(group.sectionKind ? { sectionKind: group.sectionKind } : {}),
      ...(group.trackPrefix !== undefined ? { trackPrefix: group.trackPrefix } : {}),
      ...(chapterRegRange ? { registerRangeLabel: chapterRegRange } : {}),
      ...(group.errataEntries && group.errataEntries.length > 0
        ? { errataEntries: group.errataEntries }
        : {}),
      people: dossiers,
    };
  });

  // Sync all secondary mentioningPersonIds onto married-woman alias index entries so maiden and married entries match 1-to-1
  for (const pair of marriedAliasSyncPairs) {
    const canonKey = `person::${typographize(pair.canonicalTerm.trim()).toLowerCase()}`;
    const marriedKey = `person::${typographize(pair.marriedTerm.trim()).toLowerCase()}`;
    const canonEntry = rawIndexAccum.get(canonKey);
    const marriedEntry = rawIndexAccum.get(marriedKey);
    if (canonEntry && marriedEntry) {
      for (const mPid of canonEntry.mentioningPersonIds) {
        marriedEntry.mentioningPersonIds.add(mPid);
      }
    }
  }

  // Also include unattached / place-level archival plates for backward compatibility & gallery selection
  for (const med of scopedMedia) {
    registerBackwardCompatPhotoPlate(med, familyName);
  }

  // Back-matter Exhibition Gallery Plates (excluding media already displayed in frontispiece or dossiers)
  const candidateGalleryMedia = scopedMedia.filter(
    (m) =>
      isIrRenderableImageFile(m.file) &&
      m.kind !== 'portrait' &&
      m.id !== frontispieceMedia?.id &&
      !/lincoln tomb and oak ridge/i.test(m.caption ?? '')
  );
  const unplacedGalleryMedia = candidateGalleryMedia.filter((m) => !allDossierDisplayedMediaIds.has(m.id));
  const selectedGalleryMedia = (
    unplacedGalleryMedia.length > 0 || globalPlateNum > 0
      ? unplacedGalleryMedia
      : candidateGalleryMedia.slice(0, 2)
  ).slice(0, 8);

  const eventById = new Map(scopedEvents.map((ev) => [ev.id, ev]));
  const collectPlateMentions = (
    m: MediaItem
  ): { readonly personIds: readonly string[]; readonly placeIds: readonly string[] } => {
    const pSet = new Set<string>();
    if (m.kind === 'family_photo' || m.kind === 'portrait') {
      for (const pid of resolveMediaPersonIds(m)) {
        if (scopedPersonIds.has(pid)) pSet.add(pid);
      }
    } else if (m.person_id && scopedPersonIds.has(m.person_id)) {
      pSet.add(m.person_id);
    }
    const textForMentions = `${m.caption ?? ''} ${m.provenance ?? ''}`;
    if (personMentionMatcher) {
      const mediaPersonSet = new Set(resolveMediaPersonIds(m));
      for (const pm of personMentionMatcher.findMatches(textForMentions)) {
        const cands = searchablePersonIdsByLowerName.get(pm.key) ?? [];
        const resolved = cands.length <= 1 ? cands : cands.filter((cid) => mediaPersonSet.has(cid));
        for (const cid of resolved) {
          if (scopedPersonIds.has(cid)) pSet.add(cid);
        }
      }
    }
    const plSet = new Set<string>();
    const linkedEvPlace = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    for (const anc of collectPlaceHierarchyIds(linkedEvPlace)) plSet.add(anc);
    if (placeMentionMatcher && m.caption) {
      for (const plm of placeMentionMatcher.findMatches(m.caption)) {
        for (const plId of searchablePlaceIdsByLowerName.get(plm.key) ?? []) {
          for (const anc of collectPlaceHierarchyIds(plId)) plSet.add(anc);
        }
      }
    }
    return { personIds: [...pSet], placeIds: [...plSet] };
  };

  const galleryPlates: BookIrExhibitionPlateCard[] = selectedGalleryMedia.map((m) => {
    globalPlateNum += 1;
    const metaLine = formatUniquePlateMeta(m.caption ?? '', m.date_edtf, m.provenance);
    const dedupedPlateCaption = (m.caption ?? '')
      .replace(metaLine && /NAID\s+\d+/i.test(metaLine) ? /\s*\(NARA\s+NAID\s+\d+[^)]*\)/gi : /$^/, '')
      .replace(
        metaLine && /Chronicling America/i.test(metaLine)
          ? /\s*\(Chronicling America(?:,\s*LCCN\s+[^)]+)?\)/gi
          : /$^/,
        ''
      );
    const split = splitArchivalPlateCaption(dedupedPlateCaption, `Archival Plate ${globalPlateNum}`);
    const rightsLine = metaLine ? '' : 'Archival Family Collection';
    const plateCrop = resolveMediaCropInsets(m.file, m.kind, m.caption, m.provenance);
    const extD =
      opts.imageDimensionsByFile?.[m.file] ??
      opts.imageDimensionsByFile?.[(m.file.split('?')[0] ?? m.file).split('/').pop() ?? ''];
    const maxHeightIn =
      extD && extD.heightPx > 0 && extD.heightPx < 560
        ? Number(Math.max(1.85, extD.heightPx / 202).toFixed(2))
        : undefined;
    const mentions = collectPlateMentions(m);
    return {
      plateNumber: globalPlateNum,
      mediaId: m.id,
      file: m.file,
      title: split.title || cleanPlateTitle(m.caption || `Archival Plate ${globalPlateNum}`),
      context: split.context,
      metaLine,
      rightsLine,
      needsNegativeCrop: Boolean(plateCrop),
      ...(plateCrop ? { cropInsets: plateCrop } : {}),
      ...(maxHeightIn ? { maxHeightIn } : {}),
      ...(mentions.personIds.length > 0 ? { mentionedPersonIds: mentions.personIds } : {}),
      ...(mentions.placeIds.length > 0 ? { mentionedPlaceIds: mentions.placeIds } : {}),
    };
  });

  // Register any remaining non-placeholder sources so the Archive Source Directory is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  const endnotes: BookIrCitationRef[] = citedSourcesOrdered.map((src, idx) => {
    const formatted = getFormattedSource(src);
    return {
      index: idx + 1,
      sourceId: src.id,
      title: src.citation,
      author: src.author ?? undefined,
      date: undefined,
      url: src.url ?? undefined,
      formattedText: formatted.text,
      formattedHtml: formatted.html,
    };
  });

  // Precompute Overview & Synoptic Timeline across all 6 trim presets
  const minLineageYear = Number(lifeSpanForSubtitle.earliestYear);
  const datedEvents = scopedEvents.filter((e) => {
    if (!e.edtf_date) return false;
    const yr = Number(e.edtf_date.slice(0, 4));
    return Number.isFinite(minLineageYear) && Number.isFinite(yr) ? yr >= minLineageYear : true;
  });
  const { earliestYear, latestYear } = computeArchiveYearSpan(datedEvents, scopedPeople);
  const spanEarliest =
    lifeSpanForSubtitle.earliestYear !== '—' ? lifeSpanForSubtitle.earliestYear : earliestYear;

  const formatOverviewMilestone = (ev: (typeof datedEvents)[number]): BookIrOverviewMilestone => {
    const place = ev.place_id ? placeById.get(ev.place_id)?.name : '';
    let evTitle = restoreNordicPlaceDiacritics(
      typographize(ev.title ?? ev.summary ?? 'Recorded milestone')
        .replace(/\s*\(NARA\s+NAID\s+\d+\)/gi, '')
        .replace(/\s*\(Statutory Analysis\)/gi, '')
        .replace(/\bresided in Rural\b/gi, 'resided in rural township')
        .replace(/\bResided in\b/g, 'resided in')
        .replace(/\bGraduated from\b/g, 'graduated from')
        .replace(/\bAttended\b/g, 'attended')
        .trim()
    );
    const firstParticipantId = ev.participants?.[0]?.person_id;
    const firstParticipant = firstParticipantId ? personById.get(firstParticipantId) : undefined;
    if (firstParticipant) {
      const pName = cleanPersonDisplayName(firstParticipant.full_name);
      const surname = (firstParticipant.surname || pName.split(/\s+/).at(-1) || '').toLowerCase();
      if (surname.length >= 3 && !evTitle.toLowerCase().includes(surname)) {
        evTitle = `${pName}: ${evTitle}`;
      }
    }
    const cleanPlace = place
      ? restoreNordicPlaceDiacritics(typographize(place.replace(/\s*\([^)]*\)/g, '').trim()))
      : '';
    const hasExplicitMilestoneLoc =
      /\b(?:in|at|near|from|to)\s+[A-Z][A-Za-z.’'() -]+,\s*[A-Z][A-Za-z.’' -]+/.test(evTitle) ||
      /\bBattle of\s+[A-Z][A-Za-z’' -]+\s+in\s+[A-Z]/.test(evTitle);
    const showPlace =
      Boolean(cleanPlace) &&
      !hasExplicitMilestoneLoc &&
      !evTitle.toLowerCase().includes(cleanPlace.toLowerCase());
    return {
      id: ev.id,
      year: ev.edtf_date?.slice(0, 4) ?? '',
      body: evTitle,
      placeLabel: showPlace ? cleanPlace : undefined,
    };
  };

  const sampleMilestonesForTrim = (preset: BookTrimPresetId): readonly BookIrOverviewMilestone[] => {
    const target = resolveOverviewMilestoneCount(preset);
    if (datedEvents.length <= target) {
      return datedEvents.map(formatOverviewMilestone);
    }
    // Pin foundational & focal anchor milestones first (earliest, latest, plus pivotal high-rank/focal subject milestones)
    const anchorIndices = new Set<number>([0, datedEvents.length - 1]);
    const scoredAnchors = datedEvents
      .map((ev, idx) => {
        const tLow = (ev.title ?? '').toLowerCase();
        let score = ev.severity_rank ?? 0;
        if (/sailed|atlantic|emigrat/i.test(tLow) && idx < 6) score += 14;
        if (/birth of abraham lincoln at sinking spring|birth of abraham lincoln\b/i.test(tLow)) score += 20;
        if (/marriage of abraham lincoln and mary/i.test(tLow)) score += 15;
        if (/emancipation proclamation/i.test(tLow)) score += 18;
        if (/death of abraham lincoln in washington/i.test(tLow)) score += 20;
        return { idx, score };
      })
      .filter((x) => x.score >= 12)
      .toSorted((a, b) => b.score - a.score);
    for (const cand of scoredAnchors) {
      if (anchorIndices.size >= Math.min(target, 6)) break;
      anchorIndices.add(cand.idx);
    }
    const stepDenom = Math.max(1, target - 1);
    for (let i = 0; i < target && anchorIndices.size < target; i += 1) {
      const idx = Math.round((i * (datedEvents.length - 1)) / stepDenom);
      anchorIndices.add(idx);
    }
    for (let idx = 0; idx < datedEvents.length && anchorIndices.size < target; idx += 1) {
      anchorIndices.add(idx);
    }
    return [...anchorIndices]
      .toSorted((a, b) => a - b)
      .slice(0, target)
      .map((idx) => datedEvents[idx])
      .filter((ev): ev is (typeof datedEvents)[number] => Boolean(ev))
      .map(formatOverviewMilestone);
  };

  // Build Tier 2 minimal living ledger for Private Family Editions ONLY (zero living entries in Public Edition)
  const branchLabelMap = new Map<string, string>(
    (params.siteConfig.branches ?? []).map((b) => [b.id.toLowerCase(), b.label])
  );
  const livingLedger: readonly BookIrLivingRelativeEntry[] | undefined =
    !ngsqResult && includeLiving && livingScopedPeople.length > 0
      ? livingScopedPeople
          .map((lp) => {
            const genNum = generationalModel.displayGenerationByPersonId.get(lp.id);
            const genRoman = genNum !== undefined ? toRomanUpper(genNum) : undefined;
            const birthYear =
              typeof lp.birth_year === 'number' && Number.isFinite(lp.birth_year)
                ? lp.birth_year
                : extractEdtfYear(lp.birth_edtf);
            const lpParents = parentsOf.get(lp.id) ?? [];
            const lpSpouses = spousesOf.get(lp.id) ?? [];
            const lpChildren = (childrenOf.get(lp.id) ?? []).toSorted((a, b) =>
              comparePeopleChronologically(a, b, scopedSortYears)
            );
            const lpSibMap = new Map<string, Person>();
            for (const par of lpParents) {
              for (const sib of childrenOf.get(par.id) ?? []) {
                if (sib.id !== lp.id) lpSibMap.set(sib.id, sib);
              }
            }
            const lpSiblings = [...lpSibMap.values()].toSorted((a, b) =>
              comparePeopleChronologically(a, b, scopedSortYears)
            );
            const lpLife = formatMinimalRelativeLifespan(lp);
            recordPersonIndexMention(buildPersonIndexName(lp, lpLife, hasHomonym(lp)), null, false, lp.id);
            return {
              id: lp.id,
              displayName: cleanPersonDisplayName(lp.full_name),
              givenName: cleanPersonDisplayName(lp.given_name),
              surname: lp.surname,
              birthYear,
              ...(genNum !== undefined ? { generationNumber: genNum } : {}),
              ...(genRoman !== undefined ? { generationRoman: genRoman } : {}),
              ...(lp.branch && branchLabelMap.get(lp.branch.toLowerCase())
                ? { branchLabel: branchLabelMap.get(lp.branch.toLowerCase()) }
                : {}),
              parents: lpParents.map((p) => buildMinimalKinLink(p)),
              spouses: lpSpouses.map((s) => buildMinimalKinLink(s, { marriageDateLabel: undefined })),
              children: lpChildren.map((c, ci) =>
                buildMinimalKinLink(c, { numeral: `${toRomanLower(ci + 1)}.` })
              ),
              siblings: lpSiblings.map((s) => buildMinimalKinLink(s)),
            };
          })
          .toSorted(
            (a, b) =>
              (a.generationNumber ?? 99) - (b.generationNumber ?? 99) ||
              a.surname.localeCompare(b.surname) ||
              (a.birthYear ?? 9999) - (b.birthYear ?? 9999) ||
              a.givenName.localeCompare(b.givenName)
          )
      : undefined;

  // Helper to build visual plates & index entries for either the full archive or a sliced multi-volume bucket
  const buildVisualsForScope = (scopeIds: ReadonlySet<string>, includeLivingLedgerEntries = true) => {
    const subPeople =
      scopeIds.size === scopedPeople.length ? scopedPeople : scopedPeople.filter((p) => scopeIds.has(p.id));

    const timelineSvgByTrim: Record<string, string> = {};
    const pedigreePlatesByTrim: Record<string, readonly BookIrPedigreePlate[]> = {};
    const migrationAtlasByTrim: Record<string, BookIrMigrationAtlas> = {};

    const pedSet =
      subPeople.length > 0
        ? buildAhnentafelPedigreeCharts({
            fullPeople: includeLiving ? [...safeFullPersonById.values()] : rawFullPeople,
            fullKinship: rawFullKinship,
            scopedPeople: subPeople,
            scopedKinship: redacted.kinship,
            redactedLivingIds: redactedFullLivingIds,
            places: redacted.places,
            events: redacted.events,
            siteConfig: params.siteConfig,
            rootPersonId: opts.rootPersonId,
            maxCharts: 10,
          })
        : null;

    const isVolumeScopedTimeline = scopeIds.size < scopedPeople.length;
    for (const preset of ALL_BOOK_TRIM_PRESETS) {
      timelineSvgByTrim[preset] =
        subPeople.length > 0
          ? renderBookTimelineSvg(subPeople, params.siteConfig, {
              trimPreset: preset,
              ...(isVolumeScopedTimeline ? { scopeLabel: 'in this volume' } : {}),
            })
          : '';

      if (pedSet && pedSet.charts.length > 0) {
        const packed = packPedigreeChartsIntoPlates(pedSet.charts, { trimPreset: preset });
        pedigreePlatesByTrim[preset] = packed.map((plate) => ({
          plateId: plate.plateId,
          heading: typographize(plate.heading)
            .replace(/(“[^”]{1,14}”)\s+(\S+)/g, '$1\u00A0$2')
            .replace(/\s+(\S+)$/, '\u00A0$1'),
          subtitle: typographize(plate.subtitle),
          chartCodes: plate.charts.map((c) => c.chartCode),
          svg: renderAhnentafelPedigreePlateSvg(plate, pedSet.branchLegend, { trimPreset: preset }),
        }));
      } else {
        pedigreePlatesByTrim[preset] = [];
      }

      const mig = renderBookMigrationAtlasSvg(redacted, subPeople, params.siteConfig, {
        trimPreset: preset,
      });
      const stopNumberRecord: Record<string, number> = {};
      for (const [k, v] of mig.stopNumberByPlaceId) {
        stopNumberRecord[k] = v;
      }
      const stopColorRecord: Record<string, string> = {};
      for (const [k, v] of mig.stopColorByPlaceId) {
        stopColorRecord[k] = v;
      }
      const atlasSubtitle =
        mig.stopCount < mig.geolocatedPlaceCount
          ? `${mig.stopCount} primary migration hubs (of ${mig.geolocatedPlaceCount} geolocated localities) · ${pluralize(mig.segmentCount, 'recorded family journey', 'recorded family journeys')}`
          : `${pluralize(mig.stopCount, 'mapped locality', 'mapped localities')} · ${pluralize(mig.segmentCount, 'recorded family journey', 'recorded family journeys')}`;

      migrationAtlasByTrim[preset] = {
        heading: 'Archival Migration Atlas',
        subtitle: atlasSubtitle,
        stopCount: mig.stopCount,
        geolocatedPlaceCount: mig.geolocatedPlaceCount,
        segmentCount: mig.segmentCount,
        svg: mig.svg,
        stopNumberByPlaceId: stopNumberRecord,
        stopColorByPlaceId: stopColorRecord,
      };
    }

    // Build collated Surname & Place Index entries for this volume scope
    const collatedMap = new Map<
      string,
      {
        term: string;
        category: 'person' | 'place';
        letter: string;
        sortKey: string;
        principalPersonId?: string | undefined;
        livingLedgerPersonId?: string | undefined;
        principalPlaceId?: string | undefined;
        mentioningPersonIds: Set<string>;
      }
    >();

    for (const entry of rawIndexAccum.values()) {
      const relevantMentions = [...entry.mentioningPersonIds].filter((pid) => scopeIds.has(pid));
      const principalInScope =
        entry.principalPersonId && scopeIds.has(entry.principalPersonId)
          ? entry.principalPersonId
          : undefined;
      const livingInVol =
        includeLivingLedgerEntries && entry.livingLedgerPersonId ? entry.livingLedgerPersonId : undefined;
      if (!principalInScope && !livingInVol && relevantMentions.length === 0) {
        continue;
      }
      const col = resolveIndexCollationKey(entry.term, 'person');
      if (!col.displayTerm) continue;
      const key = `person::${col.displayTerm.toLowerCase()}`;
      const existing = collatedMap.get(key);
      if (existing) {
        for (const pid of relevantMentions) existing.mentioningPersonIds.add(pid);
        if (principalInScope) existing.principalPersonId = principalInScope;
        if (livingInVol) existing.livingLedgerPersonId = livingInVol;
      } else {
        collatedMap.set(key, {
          term: col.displayTerm,
          category: 'person',
          letter: col.letter,
          sortKey: col.sortKey,
          principalPersonId: principalInScope,
          ...(livingInVol ? { livingLedgerPersonId: livingInVol } : {}),
          mentioningPersonIds: new Set(relevantMentions),
        });
      }
    }

    for (const pl of gazetteerPlaces) {
      const fullNameRaw = pl.full_name ?? pl.name;
      const col = resolveIndexCollationKey(fullNameRaw, 'place');
      if (!col.displayTerm) continue;
      const linkedInScope = [...(placeLinkedPersonIdsMap.get(pl.id) ?? [])].filter((pid) =>
        scopeIds.has(pid)
      );
      const key = `place::${col.displayTerm.toLowerCase()}`;
      const existing = collatedMap.get(key);
      if (existing) {
        for (const pid of linkedInScope) existing.mentioningPersonIds.add(pid);
        if (!existing.principalPlaceId) existing.principalPlaceId = pl.id;
      } else {
        collatedMap.set(key, {
          term: col.displayTerm,
          category: 'place',
          letter: col.letter,
          sortKey: col.sortKey,
          principalPlaceId: pl.id,
          mentioningPersonIds: new Set(linkedInScope),
        });
      }
    }

    const sortEntries = (cat: 'person' | 'place'): BookIrIndexTarget[] =>
      [...collatedMap.values()]
        .filter((e) => e.category === cat)
        .toSorted((a, b) => a.sortKey.localeCompare(b.sortKey) || a.term.localeCompare(b.term))
        .map((e) => ({
          term: e.term,
          category: e.category,
          letter: e.letter,
          sortKey: e.sortKey,
          principalPersonId: e.principalPersonId,
          ...(e.livingLedgerPersonId ? { livingLedgerPersonId: e.livingLedgerPersonId } : {}),
          principalPlaceId: e.principalPlaceId,
          mentioningPersonIds: [...e.mentioningPersonIds],
        }));

    const indexEntries: BookIrIndexTarget[] = [...sortEntries('person'), ...sortEntries('place')];

    return {
      timelineSvgByTrim,
      pedigreePlatesByTrim,
      migrationAtlasByTrim,
      indexEntries,
    };
  };

  const fullScopeVisuals = buildVisualsForScope(scopedPersonIds);
  const milestonesByTrim: Record<string, readonly BookIrOverviewMilestone[]> = {};
  for (const preset of ALL_BOOK_TRIM_PRESETS) {
    milestonesByTrim[preset] = sampleMilestonesForTrim(preset);
  }

  const overview: BookIrOverview = {
    heading: 'Family Overview & Synoptic Timeline',
    subtitle: `${spanEarliest}–${latestYear} · ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')}`,
    timelineSvgByTrim: fullScopeVisuals.timelineSvgByTrim,
    milestonesByTrim,
  };

  const validSourceCount = endnotes.length;
  const preface: BookIrPreface = {
    heading: 'Archival Preface & Methodology',
    subtitle: 'Genealogical Proof Standard, privacy safeguards, and editorial conventions',
    openingParagraph: `This archival monograph preserves ${pluralize(scopedPeople.length, 'documented individual')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage. Every biographical dossier, visual plate, and cartographic stop has been compiled directly from structured archival and documentary citations and historical place records.`,
    privacyParagraph:
      edition === 'public'
        ? `In keeping with archival privacy standards, ${pluralize(redacted.excludedLivingPeopleCount, 'living relative')} and private contemporary media have been withheld from this public edition.`
        : `This private family edition includes ${pluralize(livingScopedPeople.length, 'living family member')} strictly via minimal kinship entries (name, birth year, and family ties only). No biographical essays, portraits, exact birthdates, addresses, or private contemporary events are printed for living individuals.`,
    conventionsBody:
      'Dates are standardized in genealogical day–month–year order (for example, 25 February 1924), with approximate dates denoted by c. and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines linked to numbered back-of-book endnotes.',
    gpsBody:
      'In keeping with the Board for Certification of Genealogists (BCG) Genealogical Proof Standard, citations distinguish original, derivative, and authored sources, and each documented life event carries an explicit evidentiary tier distinguishing direct documentary confirmation from indirect evidence or working hypotheses.',
    inventoryRows: [
      { category: 'Documented Generations', count: totalGenerations },
      { category: 'Included Ancestors', count: scopedPeople.length },
      edition === 'private'
        ? { category: 'Living Family Connections', count: livingScopedPeople.length }
        : { category: 'Excluded Living Individuals', count: redacted.excludedLivingPeopleCount },
      { category: 'Chronological Life Events', count: scopedEvents.length },
      { category: 'Documented Historic Localities', count: gazetteerPlaces.length },
      { category: 'Archival & Documentary Sources', count: validSourceCount },
      { category: 'Cataloged Archival Media', count: scopedMedia.length },
    ],
    confidenceTiers: [
      {
        tier: 'confirmed',
        label: 'Confirmed',
        description: 'Directly corroborated by contemporary vital, census, probate, or parish records.',
      },
      {
        tier: 'inferred',
        label: 'Inferred',
        description: 'Reasoned conclusion supported by converging indirect evidence and kinship context.',
      },
      {
        tier: 'possible',
        label: 'Possible',
        description: 'Provisional lead retained transparently for future archival verification.',
      },
    ],
  };

  // Map place photos for Gazetteer thumbnails via linked event places
  const placeMediaByPlaceId = new Map<string, MediaItem>();
  for (const m of scopedMedia) {
    const linkedPlaceId = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    if (
      linkedPlaceId &&
      m.kind === 'milestone' &&
      isIrRenderableImageFile(m.file) &&
      !/portrait|tomb|burial/i.test(m.caption ?? '') &&
      !placeMediaByPlaceId.has(linkedPlaceId)
    ) {
      placeMediaByPlaceId.set(linkedPlaceId, m);
    }
  }

  const canonicalAtlas = fullScopeVisuals.migrationAtlasByTrim['quarto-8.5x11'];
  const gazetteer: BookIrGazetteerEntry[] = gazetteerPlaces.map((place) => {
    const linkedIds = [...(placeLinkedPersonIdsMap.get(place.id) ?? [])];
    const stopNumber = canonicalAtlas?.stopNumberByPlaceId[place.id];
    const stopColor = canonicalAtlas?.stopColorByPlaceId[place.id];
    const thumb = placeMediaByPlaceId.get(place.id);
    const hasCoords = typeof place.lat === 'number' && typeof place.lng === 'number';
    const rawFull = place.full_name ?? place.name;
    const displayFull = restoreNordicPlaceDiacritics(typographize(rawFull));
    const cleanSummary = place.summary
      ? restoreNordicPlaceDiacritics(typographize(place.summary)).replace(
          /\b(Anders(?:\s+and\s+Christina)?|Carl\s+Erik)\s+Sjogren\b/g,
          '$1 Sjögren'
        )
      : undefined;

    return {
      id: place.id,
      name: typographize(place.name),
      fullName: displayFull,
      placeTypeLabel: (place.place_type ?? 'locality').replaceAll('_', ' ').toUpperCase(),
      coordinatesLabel: hasCoords ? formatCoordinates(place.lat, place.lng) : undefined,
      stopNumber,
      stopColor,
      thumbnailFile: thumb?.file,
      thumbnailCaption: thumb
        ? trimTextToClauseBoundary(cleanPlateTitle(thumb.caption || place.name), 148, true)
        : undefined,
      ...(thumb
        ? (() => {
            const tCrop = resolveMediaCropInsets(thumb.file, thumb.kind, thumb.caption, thumb.provenance);
            return tCrop ? { thumbnailCropInsets: tCrop } : {};
          })()
        : {}),
      summary: cleanSummary,
      latitude: typeof place.lat === 'number' ? place.lat : undefined,
      longitude: typeof place.lng === 'number' ? place.lng : undefined,
      linkedPeopleCount: linkedIds.length,
      linkedPersonIds: linkedIds,
    };
  });

  const targetVolPages =
    opts.targetPagesPerVolume ??
    params.siteConfig.book?.volumes?.targetPagesPortrait ??
    DEFAULT_TARGET_VOLUME_PAGES;
  const maxVolPages =
    opts.maxPagesPerVolume ?? params.siteConfig.book?.volumes?.maxPagesPortrait ?? DEFAULT_MAX_VOLUME_PAGES;
  const minTailVolPages = opts.minContinuationPages ?? params.siteConfig.book?.volumes?.minContinuationPages;

  let volumes: readonly BookIrVolume[];
  let compiledLedger: BookLedgerV2 | undefined;
  let quickFinder: BookIrQuickFinder | undefined;

  if (ngsqResult) {
    interface PackableDossierEntry {
      readonly id: string;
      readonly clusterId: string;
      readonly estimatedLines: number;
      readonly dossier: BookIrPersonDossier;
    }

    const packableSections: PackableSection<PackableDossierEntry>[] = chapters.map((ch) => ({
      id: ch.id,
      title: ch.title,
      subtitle: ch.subtitle ?? 'Biographical dossiers and archival records',
      sectionKind: ch.sectionKind && ch.sectionKind !== 'legacy' ? ch.sectionKind : ('descendant' as const),
      trackPrefix: ch.trackPrefix ?? '',
      entries: ch.people.map((d) => ({
        id: d.id,
        clusterId: clusterIdByPersonId.get(d.id) ?? `single:${d.id}`,
        estimatedLines: d.estimatedLines,
        dossier: d,
      })),
      ...(ch.errataEntries ? { errataEntries: ch.errataEntries } : {}),
    }));

    const packed = packSectionsIntoBalancedVolumes({
      sections: packableSections,
      targetPagesPerVolume: targetVolPages,
      maxPagesPerVolume: maxVolPages,
      minTailPages: minTailVolPages,
      startingVolumeNumber: ngsqResult.nextVolumeNumberStart,
    });

    compiledLedger = finalizeBookLedgerWithVolumes({
      sequencing: ngsqResult,
      packedVolumes: packed,
    });

    const volumeByPersonId = new Map<string, number>();
    for (const [pid, entry] of Object.entries(compiledLedger.people)) {
      const firstApp = entry.appearances[0];
      if (firstApp) {
        volumeByPersonId.set(pid, firstApp.volumeNumber);
      }
    }

    const quickFinderFocalId =
      opts.modernQuickFinderPersonId ??
      params.siteConfig.book?.modernQuickFinderPersonId ??
      ngsqResult.focalAnchor?.primaryId;
    if (!ngsqResult.isContinuation && quickFinderFocalId) {
      quickFinder =
        buildModernFamilyQuickFinder({
          focalPersonId: quickFinderFocalId,
          partnerPersonId:
            quickFinderFocalId === ngsqResult.focalAnchor?.primaryId
              ? ngsqResult.focalAnchor.partnerId
              : undefined,
          peopleById: personById,
          parentsOf,
          spousesOf,
          childrenOf,
          registerByPersonId: ngsqResult.registerByPersonId,
          listedUnderByPersonId: ngsqResult.listedUnderByPersonId,
          volumeByPersonId,
          edition,
        }) ?? undefined;
    }

    const totalSetVolumes = ngsqResult.isContinuation ? compiledLedger.frozenVolumes.length : packed.length;
    const platesPerVol =
      packed.length > 0 ? Math.ceil(allPhotoPlatesBackwardCompat.length / packed.length) : 0;
    const galleryPerVol = packed.length > 0 ? Math.ceil(galleryPlates.length / packed.length) : 0;

    volumes = packed.map((vol, idx) => {
      let volDossierCounter = 0;
      const volChapters: BookIrChapter[] = vol.sections.map((slice, cIdx) => {
        const numberedPeople = slice.entries.map((entry) => {
          volDossierCounter += 1;
          return {
            ...entry.dossier,
            dossierNumber: volDossierCounter,
          };
        });
        const regRange = formatRegisterRangeLabel(numberedPeople.map((p) => p.registerNumber));
        return {
          id: slice.id,
          number: cIdx + 1,
          romanNumeral: toRomanUpper(cIdx + 1),
          title: slice.title,
          subtitle: slice.subtitle,
          yearSpan: formatYearSpan(numberedPeople),
          sectionKind: slice.sectionKind,
          trackPrefix: slice.trackPrefix,
          ...(regRange ? { registerRangeLabel: regRange } : {}),
          ...(slice.errataEntries ? { errataEntries: slice.errataEntries } : {}),
          people: numberedPeople,
        };
      });

      const allPeople = volChapters.flatMap((ch) => ch.people);
      const volPeopleIds = new Set(allPeople.map((p) => p.id));
      const volPlates = allPhotoPlatesBackwardCompat.slice(idx * platesPerVol, (idx + 1) * platesPerVol);
      const volGallery = galleryPlates.slice(idx * galleryPerVol, (idx + 1) * galleryPerVol);
      const isFinalVol = idx === packed.length - 1;
      const visuals =
        volPeopleIds.size === scopedPersonIds.size && isFinalVol && !ngsqResult.isContinuation
          ? fullScopeVisuals
          : buildVisualsForScope(volPeopleIds, false);
      const volRegRange = formatRegisterRangeLabel(allPeople.map((p) => p.registerNumber));
      const volumeTitle = ngsqResult.isContinuation
        ? `${title} — Volume ${toRomanUpper(vol.volumeNumber)} (${editionYear} Continuation)`
        : totalSetVolumes === 1
          ? title
          : `${title} — Volume ${toRomanUpper(vol.volumeNumber)} of ${toRomanUpper(totalSetVolumes)}`;

      const volFrontispiece = selectVolumeFrontispiece(volPeopleIds);
      return {
        volumeNumber: vol.volumeNumber,
        totalVolumes: totalSetVolumes,
        volumeTitle,
        yearSpan: formatYearSpan(allPeople),
        personRangeLabel: formatPersonRange(allPeople),
        ...(volRegRange ? { registerRangeLabel: volRegRange } : {}),
        ...(vol.volumeNumber === 1 && quickFinder ? { quickFinder } : {}),
        ...(volFrontispiece ? { frontispiece: volFrontispiece } : {}),
        ...(ngsqResult.isContinuation
          ? {
              isContinuationVolume: true,
              continuationFromYear: ngsqResult.continuationFromYear,
            }
          : {}),
        chapters: volChapters,
        photoPlates: volPlates,
        galleryPlates: volGallery,
        timelineSvgByTrim: visuals.timelineSvgByTrim,
        pedigreePlatesByTrim: visuals.pedigreePlatesByTrim,
        migrationAtlasByTrim: visuals.migrationAtlasByTrim,
        indexEntries: visuals.indexEntries,
        estimatedPages: vol.estimatedPages,
        personCount: allPeople.length,
      };
    });
  } else {
    volumes = partitionChaptersIntoVolumes({
      chapters,
      photoPlates: allPhotoPlatesBackwardCompat,
      galleryPlates,
      livingLedger,
      baseTitle: title,
      targetPagesPerVolume: targetVolPages,
      maxPagesPerVolume: maxVolPages,
      spousePairs,
      selectVolumeFrontispiece,
      buildVolumeVisuals: (volIds, isFinalVol) =>
        volIds.size === scopedPersonIds.size && isFinalVol
          ? fullScopeVisuals
          : buildVisualsForScope(volIds, isFinalVol),
    });
  }

  const finalPreface: BookIrPreface =
    volumes.length > 1 && endnotes.length > 0
      ? {
          ...preface,
          conventionsBody: `Dates are standardized in genealogical day–month–year order (for example, 25 February 1924), with approximate dates denoted by c. and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines with numbered citations. Numbered endnotes for all volumes appear in the Endnotes section at the back of Volume ${toRomanUpper(volumes.length)}.`,
        }
      : preface;

  const editorialSummary = `This hardcover archival monograph preserves ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage (${spanEarliest}–${latestYear}), uniting structured biographical dossiers, exhibition photographic plates, an archival migration atlas, and archival documentary provenance endnotes.`;

  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash,
    title,
    subtitle,
    familyName,
    dedication: redacted.dedication || opts.dedication,
    edition,
    ...(digitalArchive ? { digitalArchive } : {}),
    sequencingStrategy,
    numberingSystem,
    ...(quickFinder ? { quickFinder } : {}),
    ...(compiledLedger ? { ledger: compiledLedger } : {}),
    editionLabel:
      edition === 'public' ? 'Public Archival Edition (Living Redacted)' : 'Private Family Edition',
    editionYear,
    compiledDateLabel,
    archiveYearSpan: {
      earliestYear: spanEarliest,
      latestYear,
    },
    totalGenerations,
    editorialSummary,
    generatedAt,
    privacyNotice: redacted.colophonNotice,
    stats: {
      includedPeople: scopedPeople.length,
      includedLivingPeople: livingScopedPeople.length,
      excludedLivingPeople: redacted.excludedLivingPeopleCount,
      includedEvents: scopedEvents.length,
      includedPlaces: gazetteerPlaces.length,
      includedSources: validSourceCount,
      includedMedia: scopedMedia.length,
      excludedLivingMedia: redacted.excludedLivingMediaCount,
    },
    frontispiece,
    preface: finalPreface,
    overview,
    pedigreePlatesByTrim: fullScopeVisuals.pedigreePlatesByTrim,
    migrationAtlasByTrim: fullScopeVisuals.migrationAtlasByTrim,
    ...(livingLedger ? { livingLedger } : {}),
    indexEntries: fullScopeVisuals.indexEntries,
    volumes,
    gazetteer,
    endnotes,
  };
}
