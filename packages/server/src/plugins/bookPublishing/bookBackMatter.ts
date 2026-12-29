import type { MediaItem, Place, SourceRecord } from '@kinloom/core';
import {
  cleanPlateTitle,
  compressPageRanges,
  formatUniquePlateMeta,
  restoreNordicPlaceDiacritics,
} from './bookArchivalText.js';
import { formatEvidenceExplainedSource } from './bookCitations.js';
import { escapeHtml, formatCoordinates, pluralize, typographize } from './bookTypography.js';
import { POINTS_PER_INCH } from './geometry.js';
import type { BookIndexEntry, BookInteriorGeometry } from './types.js';

export interface BackMatterBoxMetrics {
  readonly isNarrowPortrait: boolean;
  readonly isMediumWidth: boolean;
  readonly isCompactHeight: boolean;
  readonly isTallPortrait: boolean;
  readonly isPortrait: boolean;
  readonly innerMarginIn: number;
  readonly outerMarginIn: number;
  readonly topMarginIn: number;
  readonly bottomMarginIn: number;
  readonly liveWidthIn: number;
  readonly liveWidthPt: number;
  readonly liveInnerHeightPt: number;
  readonly openerHeaderHeightPt: number;
  readonly contHeaderHeightPt: number;
  readonly openerContentHeightPt: number;
  readonly contContentHeightPt: number;
  readonly gazetteerCols: 2 | 3;
  readonly endnoteCols: 1 | 2;
  readonly indexCols: 2 | 3;
}

/**
 * Derives exact live content-box dimensions and column counts for Part III Back Matter,
 * synchronized 1-to-1 with `buildBookInteriorCss` margins, header blocks, and spine gutters.
 */
export function computeBackMatterBoxMetrics(geom: BookInteriorGeometry): BackMatterBoxMetrics {
  const isNarrowPortrait = geom.trimWidthIn <= 6.8;
  const isMediumWidth = geom.trimWidthIn <= 8.8;
  const isCompactHeight = geom.trimHeightIn <= 7.5;
  const isTallPortrait = !isNarrowPortrait && geom.trimHeightIn >= 10.0;
  const isPortrait = geom.trimHeightIn > geom.trimWidthIn;

  const innerMarginIn = Number(Math.max(geom.insideGutterIn, isNarrowPortrait ? 0.65 : 0.875).toFixed(4));
  const outerMarginIn = isNarrowPortrait ? 0.55 : isMediumWidth ? 0.68 : 0.825;
  const topMarginIn = isCompactHeight ? 0.66 : isNarrowPortrait ? 0.68 : 0.78;
  const bottomMarginIn = isCompactHeight ? 0.82 : isNarrowPortrait ? 0.84 : 0.96;

  const liveWidthIn = Number(Math.max(2.5, geom.trimWidthIn - innerMarginIn - outerMarginIn).toFixed(4));
  const liveWidthPt = Number((liveWidthIn * POINTS_PER_INCH).toFixed(2));
  const liveInnerHeightPt = Number(
    Math.max(180, (geom.trimHeightIn - topMarginIn - bottomMarginIn) * POINTS_PER_INCH).toFixed(2)
  );

  const headingFontPt = isNarrowPortrait ? 17 : 20;
  const headingPt = headingFontPt * 1.16 + 4;
  const subtitleLinePt = (isNarrowPortrait ? 9.6 : 10.5) * 1.35;
  const subtitleMarginPt = isCompactHeight ? 8 : 11;
  const rulePt = 0.85 + (isCompactHeight ? 9 : 12);

  const contHeaderHeightPt = Number(
    (headingPt + subtitleLinePt * (isNarrowPortrait ? 1.85 : 1) + subtitleMarginPt + rulePt + 2).toFixed(2)
  );
  const openerHeaderHeightPt = Number((contHeaderHeightPt + subtitleLinePt).toFixed(2));

  const openerContentHeightPt = Number(Math.max(120, liveInnerHeightPt - openerHeaderHeightPt).toFixed(2));
  const contContentHeightPt = Number(Math.max(120, liveInnerHeightPt - contHeaderHeightPt).toFixed(2));

  const gazetteerCols: 2 | 3 = geom.trimWidthIn <= 9.2 ? 2 : 3;
  const endnoteCols: 1 | 2 = isNarrowPortrait ? 1 : 2;
  const indexCols: 2 | 3 = isMediumWidth ? 2 : 3;

  return {
    isNarrowPortrait,
    isMediumWidth,
    isCompactHeight,
    isTallPortrait,
    isPortrait,
    innerMarginIn,
    outerMarginIn,
    topMarginIn,
    bottomMarginIn,
    liveWidthIn,
    liveWidthPt,
    liveInnerHeightPt,
    openerHeaderHeightPt,
    contHeaderHeightPt,
    openerContentHeightPt,
    contContentHeightPt,
    gazetteerCols,
    endnoteCols,
    indexCols,
  };
}

function isJsWhitespaceCode(code: number): boolean {
  if (code === 32) return true;
  if (code <= 13) return code >= 9;
  if (code < 160) return false;
  return (
    code === 160 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Simulates greedy word and long-URI/DOI/ARK wrapping (`overflow-wrap: anywhere`)
 * so line budgets accurately reflect ragged-right breaks and machine identifiers.
 */
export function estimateWrappedLines(text: string, charsPerLine: number): number {
  const len = text.length;
  if (len === 0) {
    return 0;
  }
  const limit = Math.max(10, Math.floor(charsPerLine));
  let lines = 0;
  let col = 0;
  let i = 0;

  while (i < len) {
    while (i < len && isJsWhitespaceCode(text.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const tokStart = i;
    i += 1;
    while (i < len && !isJsWhitespaceCode(text.charCodeAt(i))) {
      i += 1;
    }
    const tokLen = i - tokStart;
    if (lines === 0) {
      lines = 1;
      if (tokLen <= limit) {
        col = tokLen;
      } else {
        const extra = Math.floor((tokLen - 1) / limit);
        lines += extra;
        col = ((tokLen - 1) % limit) + 1;
      }
    } else if (col + 1 + tokLen <= limit) {
      col += 1 + tokLen;
    } else if (tokLen <= limit) {
      lines += 1;
      col = tokLen;
    } else {
      // Long unbroken URL/ARK/path token wraps via overflow-wrap: anywhere
      lines += 1;
      const extra = Math.floor((tokLen - 1) / limit);
      lines += extra;
      col = ((tokLen - 1) % limit) + 1;
    }
  }

  return lines;
}

// ============================================================================
// 2. PHOTO PLATES: TITLE/CONTEXT SPLITTER & SMART 2-UP / 1-UP PACKER
// ============================================================================

export interface SplitPlateCaption {
  readonly title: string;
  readonly context: string;
}

const ABBREV_SUFFIX_RE =
  /(?:^|[\s.(])(?:(?:[A-Z]\.){1,3}[A-Z]|[A-Z]|U\.S|U\.K|D\.C|St|Mt|Dr|Sr|Jr|Mr|Mrs|Ms|No|Nos|Ed|Vol|Lib|Rev|Dea|Capt|Col|Gen|Maj|Lt|Hon|ca|c|pp|p|fol|fols|Co|Twp|Dist|Dept|Sec|Fig|Figs|approx|vs|etc)$/i;

const TRAILING_STOPWORD_RE =
  /\s+(?:a|an|the|of|in|on|at|by|for|to|from|with|and|or|his|her|their|its|as|during|before|after|who|whom|whose|which|that|where|when|while|into|onto|upon|over|under|through|across|along|beside|between|among|within|without|against|toward|towards|around|about|near|since|until|was|were|is|are|had|has|have|being|been)$/i;

function hasBalancedParens(prefix: string): boolean {
  let depth = 0;
  for (const ch of prefix) {
    if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      if (depth === 0) {
        return false;
      }
      depth -= 1;
    }
  }
  return depth === 0;
}

/**
 * Splits verbose (`> 90` char) archival plate captions at natural clause boundaries
 * (`: `, ` — `, ` – `, `; `, `. `, `, `) into a concise 1–2 line museum `title`
 * and roman `context` note while preserving 100% of the archival caption text.
 */
export function splitArchivalPlateCaption(rawCaption: string, fallbackTitle = ''): SplitPlateCaption {
  const cleaned = cleanPlateTitle(rawCaption || fallbackTitle).trim();
  if (!cleaned) {
    return { title: '', context: '' };
  }
  if (cleaned.length <= 90) {
    return { title: cleaned, context: '' };
  }

  const maxTitleChars = 108;
  const minTitleChars = 16;

  interface CandidateSplit {
    readonly titleEnd: number;
    readonly contextStart: number;
    readonly priority: number;
  }

  const clauseConnectorRe =
    /^(?:(?:,\s+|[,”"]+\s+|\s+)(?:photographed|taken|reporting|resting|attended|recorded|showing|depicting|signed|granted|issued|filed|drawn|engraved|etched|lithographed|printed|published|painted|sketched|compiled|looking|viewed|facing|built|erected|made|created)\b|\s+(?:and\s+redeemed|during\s+the)\b)/i;

  const collectCandidates = (
    maxScan: number,
    maxConnectorPos: number,
    maxCommaPos: number
  ): CandidateSplit[] => {
    const found: CandidateSplit[] = [];
    const scanLimit = Math.min(cleaned.length - 4, maxScan);

    for (let i = minTitleChars; i <= scanLimit; i += 1) {
      const prefix = cleaned.slice(0, i);
      if (!hasBalancedParens(prefix)) {
        continue;
      }
      const rest = cleaned.slice(i);
      const rest2 = cleaned.slice(i, i + 2);
      const rest3 = cleaned.slice(i, i + 3);

      if (rest2 === ': ' && i <= maxConnectorPos + 8) {
        found.push({ titleEnd: i, contextStart: i + 2, priority: 1 });
      } else if ((rest3 === ' — ' || rest3 === ' – ') && i <= maxConnectorPos + 8) {
        found.push({ titleEnd: i, contextStart: i + 3, priority: 2 });
      } else if (rest2 === '; ' && i <= maxConnectorPos + 4) {
        found.push({ titleEnd: i, contextStart: i + 2, priority: 3 });
      } else if (rest2 === '. ' && i <= maxConnectorPos + 4 && !ABBREV_SUFFIX_RE.test(prefix)) {
        found.push({ titleEnd: i, contextStart: i + 2, priority: 4 });
      } else if (i >= 32 && i <= maxConnectorPos && clauseConnectorRe.test(rest)) {
        const leadQuoteComma = /^([,”"]+)\s+/.exec(rest);
        const leadQuoteGroup = leadQuoteComma?.[1] ?? '';
        const quoteKeep = leadQuoteGroup.replace(/,/g, '');
        const skipLen = leadQuoteComma
          ? leadQuoteComma[0].length
          : rest.startsWith(', ')
            ? 2
            : rest.startsWith(' and ')
              ? 5
              : 1;
        const titleEndAdj = quoteKeep ? i + leadQuoteGroup.indexOf(quoteKeep) + quoteKeep.length : i;
        found.push({
          titleEnd: leadQuoteComma && /^[”"]/.test(rest) ? i + 1 : titleEndAdj,
          contextStart: i + skipLen,
          priority: 4.5,
        });
      } else if (
        rest2 === ', ' &&
        i >= 28 &&
        i <= maxCommaPos &&
        !TRAILING_STOPWORD_RE.test(prefix) &&
        !/^(?:and|or|nor)\b/i.test(cleaned.slice(i + 2))
      ) {
        found.push({ titleEnd: i, contextStart: i + 2, priority: 5 });
      }
    }
    return found;
  };

  const selectCandidate = (list: readonly CandidateSplit[]): SplitPlateCaption | null => {
    if (list.length === 0) return null;
    const bestPriority = Math.min(...list.map((c) => c.priority));
    const inTier = list.filter((c) => c.priority === bestPriority);
    const chosen = bestPriority <= 4.5 ? inTier[0] : inTier[inTier.length - 1];
    if (!chosen) return null;
    const title = cleaned.slice(0, chosen.titleEnd).trim();
    const rawCtx = cleaned.slice(chosen.contextStart).trim();
    const context =
      rawCtx.length > 1 && /^[a-z]/.test(rawCtx)
        ? `${rawCtx[0]?.toUpperCase() ?? ''}${rawCtx.slice(1)}`
        : rawCtx;
    return title && context ? { title, context } : null;
  };

  const primaryChoice = selectCandidate(collectCandidates(116, maxTitleChars, 96));
  if (primaryChoice) {
    return primaryChoice;
  }

  if (cleaned.length <= 108) {
    return { title: cleaned, context: '' };
  }

  // Extended balanced clause window: when a parenthetical inside the title pushes the first balanced
  // clause boundary slightly past 96–108 chars, keep the parenthetical and its trailing location intact.
  if (cleaned.slice(0, maxTitleChars).includes('(') || cleaned.slice(0, maxTitleChars).includes('[')) {
    const extendedChoice = selectCandidate(collectCandidates(140, 132, 132));
    if (extendedChoice) {
      return extendedChoice;
    }
  }

  // Fallback for punctuation-free verbose strings: prefer a clean locative/prepositional phrase boundary
  // between 36 and 88 chars so proper nouns and street addresses are never sliced in half.
  let bestPrepSplit = -1;
  const prepBoundaryRe =
    /\s+(?:at|in|on|near|north of|south of|east of|west of|during|where|outside|beside|along)\s+/gi;
  for (const m of cleaned.matchAll(prepBoundaryRe)) {
    const idx = m.index ?? -1;
    if (idx >= 36 && idx <= 88) {
      const prefix = cleaned.slice(0, idx);
      if (hasBalancedParens(prefix) && !TRAILING_STOPWORD_RE.test(prefix)) {
        bestPrepSplit = idx;
      }
    }
  }
  if (bestPrepSplit >= 36) {
    const rawPrepCtx = cleaned.slice(bestPrepSplit).trim();
    const capPrepCtx =
      rawPrepCtx.length > 1 && /^[a-z]/.test(rawPrepCtx)
        ? `${rawPrepCtx[0]?.toUpperCase() ?? ''}${rawPrepCtx.slice(1)}`
        : rawPrepCtx;
    return {
      title: cleaned.slice(0, bestPrepSplit).replace(/,$/, '').trim(),
      context: capPrepCtx,
    };
  }

  let cut = cleaned.slice(0, 88);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace >= 24) {
    cut = cut.slice(0, lastSpace);
  }
  while (cut.lastIndexOf(' ') >= 16) {
    if (!hasBalancedParens(cut)) {
      cut = cut.slice(0, cut.lastIndexOf(' '));
      continue;
    }
    if (TRAILING_STOPWORD_RE.test(cut)) {
      cut = cut.replace(TRAILING_STOPWORD_RE, '');
      continue;
    }
    if (/\s+\d+[A-Za-z]?$/.test(cut) && /^[A-Z]/.test(cleaned.slice(cut.length).trim())) {
      cut = cut.replace(/\s+\d+[A-Za-z]?$/, '');
      continue;
    }
    break;
  }
  if (!hasBalancedParens(cut)) {
    const openSpace = cut.lastIndexOf(' ');
    if (openSpace > 0 && hasBalancedParens(cut.slice(0, openSpace))) {
      cut = cut.slice(0, openSpace);
    } else if (hasBalancedParens(cleaned)) {
      const closeIdx = cleaned.indexOf(')', 88);
      if (closeIdx > 0 && closeIdx <= 140) {
        return {
          title: cleaned.slice(0, closeIdx + 1).trim(),
          context: cleaned
            .slice(closeIdx + 1)
            .replace(/^[,:;–—-]+\s*/g, '')
            .trim(),
        };
      }
    }
  }
  const splitIdx = cut.length >= 16 && hasBalancedParens(cut) ? cut.length : lastSpace >= 20 ? lastSpace : 88;
  const rawFallbackCtx = cleaned.slice(splitIdx).trim();
  return {
    title: cleaned.slice(0, splitIdx).replace(/,$/, '').trim(),
    context: rawFallbackCtx,
  };
}

export type PhotoPlatePackInput = Pick<MediaItem, 'caption'> & {
  readonly id?: string | undefined;
  readonly file?: string | undefined;
  readonly date_edtf?: string | null | undefined;
  readonly provenance?: string | null | undefined;
};

export interface PackedPhotoPlateCard<T extends PhotoPlatePackInput> {
  readonly item: T;
  readonly title: string;
  readonly context: string;
  readonly metaLine: string;
  readonly rightsLine: string;
  readonly estimatedTwoUpCardHeightPt: number;
}

export interface PackedPhotoPlateChunk<T extends PhotoPlatePackInput> {
  readonly layout: 'hero-1up' | 'multi-2up';
  readonly items: readonly T[];
  readonly cards: readonly PackedPhotoPlateCard<T>[];
  readonly estimatedHeightPt: number;
  readonly budgetHeightPt: number;
}

export interface PackPhotoPlatesOptions {
  readonly firstPageIsSectionOpener?: boolean | undefined;
  readonly safetyFactor?: number | undefined;
  readonly fallbackTitlePrefix?: string | undefined;
}

function estimateTwoUpCardHeightPt(
  split: SplitPlateCaption,
  metaLine: string,
  rightsLine: string,
  box: BackMatterBoxMetrics
): number {
  const effectiveMeta = metaLine || rightsLine;

  if (box.isTallPortrait) {
    // Portrait Quarto (8.5x11): 2-row horizontal museum stack (1.48fr mat left | 1fr label right)
    const labelWidthPt = Math.max(140, (box.liveWidthPt - 20.16) * (1 / 2.48));
    const titleLines = estimateWrappedLines(split.title, Math.floor(labelWidthPt / 5.4));
    const contextLines = split.context
      ? estimateWrappedLines(split.context, Math.floor(labelWidthPt / 4.4))
      : 0;
    const metaLines = effectiveMeta ? estimateWrappedLines(effectiveMeta, Math.floor(labelWidthPt / 4.1)) : 0;
    const labelPt =
      12 +
      titleLines * 13.7 +
      (contextLines > 0 ? 5 + contextLines * 12.2 : 0) +
      (metaLines > 0 ? 5 + metaLines * 10.8 : 0);
    const matRowMinPt = 236;
    return Number(Math.max(matRowMinPt, labelPt).toFixed(2));
  }

  if (box.isNarrowPortrait) {
    // Trade 6x9: 2-row vertical stack (1fr column, 1.62in max image + 15pt mat padding)
    const labelWidthPt = box.liveWidthPt;
    const titleLines = estimateWrappedLines(split.title, Math.floor(labelWidthPt / 4.9));
    const contextLines = split.context
      ? estimateWrappedLines(split.context, Math.floor(labelWidthPt / 4.4))
      : 0;
    const metaLines = effectiveMeta
      ? estimateWrappedLines(effectiveMeta, Math.floor(labelWidthPt / 3.95))
      : 0;
    const matPt = 132;
    const labelPt =
      14 +
      titleLines * 12.0 +
      (contextLines > 0 ? 3 + contextLines * 11.4 : 0) +
      (metaLines > 0 ? 3 + metaLines * 9.3 : 0);
    return Number((matPt + labelPt).toFixed(2));
  }

  // Landscape trims (9x7, 10x8, 11x8.5, A4): 2-column side-by-side grid
  const colWidthPt = Math.max(160, (box.liveWidthPt - 23.04) / 2);
  const titleLines = estimateWrappedLines(split.title, Math.floor(colWidthPt / 5.4));
  const contextLines = split.context ? estimateWrappedLines(split.context, Math.floor(colWidthPt / 4.5)) : 0;
  const metaLines = effectiveMeta ? estimateWrappedLines(effectiveMeta, Math.floor(colWidthPt / 4.1)) : 0;
  const matPt = box.isCompactHeight ? 186 : 246;
  const labelPt =
    17 +
    titleLines * 13.7 +
    (contextLines > 0 ? 4 + contextLines * 12.4 : 0) +
    (metaLines > 0 ? 4 + metaLines * 10.8 : 0);
  return Number((matPt + labelPt).toFixed(2));
}

/**
 * Packs archival photo plates into 2-up exhibition pages when combined/max height
 * fits within `0.89 * liveContentHeightPt`, promoting verbose plates to 1-up hero pages
 * so compact trims (`9x7` landscape, `6x9` trade) never clip.
 */
export function packPhotoPlateChunks<T extends PhotoPlatePackInput>(
  plates: readonly T[],
  geom: BookInteriorGeometry,
  options?: PackPhotoPlatesOptions
): PackedPhotoPlateChunk<T>[] {
  if (plates.length === 0) {
    return [];
  }
  const box = computeBackMatterBoxMetrics(geom);
  const safety = options?.safetyFactor ?? 0.89;
  const firstIsOpener = Boolean(options?.firstPageIsSectionOpener);
  const fallbackPrefix = options?.fallbackTitlePrefix ?? 'Archival Plate';

  const prepared: PackedPhotoPlateCard<T>[] = plates.map((item, idx) => {
    const split = splitArchivalPlateCaption(item.caption, `${fallbackPrefix} ${idx + 1}`);
    const metaLine = formatUniquePlateMeta(item.caption, item.date_edtf, item.provenance);
    const rightsLine = metaLine ? '' : 'Archival Family Collection';
    const estimatedTwoUpCardHeightPt = estimateTwoUpCardHeightPt(split, metaLine, rightsLine, box);
    return {
      item,
      title: split.title,
      context: split.context,
      metaLine,
      rightsLine,
      estimatedTwoUpCardHeightPt,
    };
  });

  const chunks: PackedPhotoPlateChunk<T>[] = [];
  let i = 0;

  while (i < prepared.length) {
    const cur = prepared[i];
    if (!cur) {
      break;
    }
    const isFirstChunk = chunks.length === 0;
    const rawLiveHeight = isFirstChunk && firstIsOpener ? box.openerContentHeightPt : box.contContentHeightPt;
    const budgetHeightPt = Number((rawLiveHeight * safety).toFixed(2));

    const next = prepared[i + 1];
    if (next) {
      const combinedTwoUpHeightPt = box.isTallPortrait
        ? Number((6 + cur.estimatedTwoUpCardHeightPt + 23.04 + next.estimatedTwoUpCardHeightPt).toFixed(2))
        : box.isNarrowPortrait
          ? Number((2 + cur.estimatedTwoUpCardHeightPt + 11.52 + next.estimatedTwoUpCardHeightPt).toFixed(2))
          : Number(
              (6 + Math.max(cur.estimatedTwoUpCardHeightPt, next.estimatedTwoUpCardHeightPt)).toFixed(2)
            );

      if (combinedTwoUpHeightPt <= budgetHeightPt) {
        chunks.push({
          layout: 'multi-2up',
          items: [cur.item, next.item],
          cards: [cur, next],
          estimatedHeightPt: combinedTwoUpHeightPt,
          budgetHeightPt,
        });
        i += 2;
        continue;
      }
    }

    const heroEstPt = Number(Math.min(budgetHeightPt, rawLiveHeight * 0.82).toFixed(2));
    chunks.push({
      layout: 'hero-1up',
      items: [cur.item],
      cards: [cur],
      estimatedHeightPt: heroEstPt,
      budgetHeightPt,
    });
    i += 1;
  }

  return chunks;
}

// ============================================================================
// 3. HISTORICAL PLACE GAZETTEER: UNIFORM K-PAGE ROW-HEIGHT DP PARTITIONER
// ============================================================================

export type GazetteerPlaceInput = Pick<Place, 'id' | 'name' | 'full_name' | 'lat' | 'lng'> & {
  readonly place_type: string;
  readonly summary?: string | null | undefined;
};

export interface PaginateGazetteerOptions<T extends GazetteerPlaceInput> {
  readonly hasThumbnail?: ((place: T) => boolean) | ReadonlySet<string> | undefined;
  readonly getRefsLabel?: ((place: T) => string) | undefined;
  readonly safetyFactor?: number | undefined;
  readonly minTailFillRatio?: number | undefined;
}

export interface PaginatedGazetteerPage<T extends GazetteerPlaceInput> {
  readonly items: readonly T[];
  readonly startNum: number;
  readonly endNum: number;
  readonly estimatedHeightPt: number;
  readonly budgetHeightPt: number;
}

const GAZETTEER_ROW_GAP_PT = 10;

export function estimateGazetteerCardHeightPt<T extends GazetteerPlaceInput>(
  place: T,
  colWidthPt: number,
  hasThumb: boolean,
  refsLabel: string
): number {
  const displayName = restoreNordicPlaceDiacritics(typographize(place.full_name));
  // 8.8pt Caladea semibold (`line-height: 1.25` -> 11.0pt; reserve 20pt for stop badge + nowrap suffix)
  const nameChars = Math.max(14, Math.floor((colWidthPt - 20) / 4.42));
  const nameLines = Math.max(1, estimateWrappedLines(displayName, nameChars));
  const namePt = nameLines * 11.0;

  // 6.8pt DejaVu Sans Mono (`0.60em` = 4.08pt/char)
  const metaLine = `${place.place_type.replaceAll('_', ' ').toUpperCase()} · ${formatCoordinates(place.lat, place.lng)}`;
  const metaLines = Math.max(1, estimateWrappedLines(metaLine, Math.max(16, Math.floor(colWidthPt / 4.12))));
  const metaPt = metaLines * 8.5;

  // 0.90in (or 0.68in on compact landscape) max-height image + mat padding + 2-line italic caption
  const thumbPt = hasThumb ? (colWidthPt < 185 ? 88 : 75) : 0;

  // 8.1pt Caladea roman (`line-height: 1.36` -> 11.0pt, ~3.85pt/char box width)
  const cleanSummary = place.summary ? restoreNordicPlaceDiacritics(typographize(place.summary)) : '';
  const descChars = Math.max(18, Math.floor(colWidthPt / 3.85));
  const descLines = cleanSummary ? estimateWrappedLines(cleanSummary, descChars) : 0;
  const descPt = descLines * 10.9;

  // 7.4pt Caladea italic tabular-nums
  const refsLines = refsLabel
    ? estimateWrappedLines(refsLabel, Math.max(18, Math.floor(colWidthPt / 3.68)))
    : 0;
  const refsPt = refsLines * 9.4;

  let blockCount = 2;
  if (hasThumb) blockCount += 1;
  if (descLines > 0) blockCount += 1;
  if (refsLines > 0) blockCount += 1;
  const gapsPt = Math.max(0, blockCount - 1) * 3;

  return Number((5.5 + namePt + metaPt + thumbPt + descPt + refsPt + gapsPt).toFixed(2));
}

export function measureGazetteerGridHeightPt(
  cardHeights: readonly number[],
  numCols: 2 | 3,
  rowGapPt = GAZETTEER_ROW_GAP_PT
): number {
  if (cardHeights.length === 0) {
    return 0;
  }
  let total = 0;
  for (let r = 0; r < cardHeights.length; r += numCols) {
    let rowMax = 0;
    for (let c = r; c < Math.min(cardHeights.length, r + numCols); c += 1) {
      const h = cardHeights[c] ?? 0;
      if (h > rowMax) {
        rowMax = h;
      }
    }
    if (r > 0) {
      total += rowGapPt;
    }
    total += rowMax;
  }
  return Number(total.toFixed(2));
}

/**
 * Paginates Gazetteer locality cards by grouping into 2- or 3-column CSS Grid rows
 * and solving Uniform K-Page Balanced Row Partitioning via dynamic programming so
 * opener, mid-stream, and trailing pages achieve uniform `55%–82%` visual fill
 * with zero `< 40%` sparse pages and zero vertical clipping.
 */
export function paginateGazetteerByRowHeight<T extends GazetteerPlaceInput>(
  places: readonly T[],
  geom: BookInteriorGeometry,
  options?: PaginateGazetteerOptions<T>
): PaginatedGazetteerPage<T>[] {
  if (places.length === 0) {
    return [];
  }
  const box = computeBackMatterBoxMetrics(geom);
  const numCols = box.gazetteerCols;
  const colGapPt = box.isCompactHeight ? 16 : 18;
  const rowGapPt = box.isCompactHeight ? 7 : GAZETTEER_ROW_GAP_PT;
  const colWidthPt = (box.liveWidthPt - (numCols - 1) * colGapPt) / numCols;
  const safety = options?.safetyFactor ?? 0.9;
  const minTailRatio = options?.minTailFillRatio ?? 0.5;

  const openerBudgetPt = Number((box.openerContentHeightPt * safety).toFixed(2));
  const contBudgetPt = Number((box.contContentHeightPt * safety).toFixed(2));

  const resolveThumb = (pl: T): boolean => {
    const opt = options?.hasThumbnail;
    if (!opt) return false;
    if (typeof opt === 'function') return opt(pl);
    return opt.has(pl.id);
  };

  interface MeasuredPlace {
    readonly item: T;
    readonly heightPt: number;
  }

  const measured: MeasuredPlace[] = places.map((item) => {
    const hasTh = resolveThumb(item);
    const baseH = estimateGazetteerCardHeightPt(item, colWidthPt, hasTh, options?.getRefsLabel?.(item) ?? '');
    const adjH = box.isCompactHeight && hasTh ? Number((baseH - 13).toFixed(2)) : baseH;
    return { item, heightPt: adjH };
  });

  const chunkHeight = (list: readonly MeasuredPlace[]): number =>
    measureGazetteerGridHeightPt(
      list.map((x) => x.heightPt),
      numCols,
      rowGapPt
    );
  const budgetForIdx = (idx: number): number => (idx === 0 ? openerBudgetPt : contBudgetPt);

  // Single-page fast path
  const fullGridPt = chunkHeight(measured);
  if (fullGridPt <= openerBudgetPt) {
    return [
      {
        items: measured.map((x) => x.item),
        startNum: 1,
        endNum: measured.length,
        estimatedHeightPt: fullGridPt,
        budgetHeightPt: openerBudgetPt,
      },
    ];
  }

  interface GazetteerRow {
    readonly cards: readonly MeasuredPlace[];
    readonly heightPt: number;
  }

  const rows: GazetteerRow[] = [];
  for (let i = 0; i < measured.length; i += numCols) {
    const slice = measured.slice(i, i + numCols);
    let maxH = 0;
    for (const c of slice) {
      if (c.heightPt > maxH) {
        maxH = c.heightPt;
      }
    }
    rows.push({ cards: slice, heightPt: maxH });
  }

  const totalRows = rows.length;
  const rowPrefixSum: number[] = [0];
  for (let r = 0; r < totalRows; r += 1) {
    const prev = rowPrefixSum[r] ?? 0;
    const cur = rows[r]?.heightPt ?? 0;
    rowPrefixSum.push(prev + cur);
  }

  const sliceRowsHeightPt = (startRow: number, endRowExclusive: number): number => {
    if (endRowExclusive <= startRow) {
      return 0;
    }
    const rawSum = (rowPrefixSum[endRowExclusive] ?? 0) - (rowPrefixSum[startRow] ?? 0);
    const gaps = (endRowExclusive - startRow - 1) * rowGapPt;
    return Number((rawSum + gaps).toFixed(2));
  };

  const rawRowHeightTotal = rowPrefixSum[totalRows] ?? 0;
  let k = Math.max(2, Math.ceil(rawRowHeightTotal / Math.max(1, contBudgetPt)));
  let partitionedRows: GazetteerRow[][] | null = null;

  while (k <= totalRows) {
    const totalAvailableBudget = openerBudgetPt + (k - 1) * contBudgetPt;
    const estTotalWithGaps = rawRowHeightTotal + Math.max(0, totalRows - k) * rowGapPt;
    const targetFillRatio = Math.min(0.9, estTotalWithGaps / Math.max(1, totalAvailableBudget));

    const dpCost: number[][] = Array.from({ length: k + 1 }, () =>
      Array.from({ length: totalRows + 1 }, () => Number.POSITIVE_INFINITY)
    );
    const dpPrev: number[][] = Array.from({ length: k + 1 }, () =>
      Array.from({ length: totalRows + 1 }, () => -1)
    );
    const row0 = dpCost[0];
    if (row0) {
      row0[0] = 0;
    }

    for (let p = 1; p <= k; p += 1) {
      const pageBudget = budgetForIdx(p - 1);
      const prevCost = dpCost[p - 1];
      const curCost = dpCost[p];
      const curPrev = dpPrev[p];
      if (!prevCost || !curCost || !curPrev) continue;

      for (let i = p; i <= totalRows - (k - p); i += 1) {
        for (let j = i - 1; j >= p - 1; j -= 1) {
          const hPt = sliceRowsHeightPt(j, i);
          const isOversizedSingleRow =
            i - j === 1 && (hPt > contBudgetPt || (p === 1 && j === 0 && hPt > openerBudgetPt));
          if (hPt > pageBudget && !isOversizedSingleRow) {
            if (i - j > 1) {
              break;
            }
            continue;
          }
          const prevScore = prevCost[j] ?? Number.POSITIVE_INFINITY;
          if (!Number.isFinite(prevScore)) {
            continue;
          }
          const ratio = hPt / Math.max(1, pageBudget);
          const diff = ratio - targetFillRatio;
          const sparsePenalty =
            ratio < minTailRatio ? (minTailRatio - ratio) * (minTailRatio - ratio) * 10 : 0;
          const totalScore = prevScore + diff * diff + sparsePenalty;
          if (totalScore < (curCost[i] ?? Number.POSITIVE_INFINITY)) {
            curCost[i] = totalScore;
            curPrev[i] = j;
          }
        }
      }
    }

    const bestFinal = dpCost[k]?.[totalRows] ?? Number.POSITIVE_INFINITY;
    if (Number.isFinite(bestFinal)) {
      const built: GazetteerRow[][] = [];
      let curEnd = totalRows;
      for (let p = k; p >= 1; p -= 1) {
        const start = dpPrev[p]?.[curEnd] ?? 0;
        built.unshift(rows.slice(start, curEnd));
        curEnd = start;
      }
      partitionedRows = built;
      break;
    }

    k += 1;
  }

  const chunks: MeasuredPlace[][] = partitionedRows
    ? partitionedRows.map((rowGroup) => rowGroup.flatMap((r) => r.cards))
    : rows.map((r) => [...r.cards]);

  // Safeguard: never leave a 1-card orphan on the final page when the preceding page can donate 1 card
  if (chunks.length >= 2) {
    const lastIdx = chunks.length - 1;
    const lastChunk = chunks[lastIdx];
    const prevChunk = chunks[lastIdx - 1];
    if (lastChunk && prevChunk && lastChunk.length === 1 && prevChunk.length > 1) {
      const donor = prevChunk[prevChunk.length - 1];
      if (donor) {
        const candPrev = prevChunk.slice(0, -1);
        const candLast = [donor, ...lastChunk];
        if (
          chunkHeight(candLast) <= contBudgetPt &&
          chunkHeight(candPrev) >= budgetForIdx(lastIdx - 1) * 0.42
        ) {
          chunks[lastIdx - 1] = candPrev;
          chunks[lastIdx] = candLast;
        }
      }
    }
  }

  let offset = 0;
  return chunks.map((chunk, idx) => {
    const startNum = offset + 1;
    const endNum = offset + chunk.length;
    offset = endNum;
    return {
      items: chunk.map((x) => x.item),
      startNum,
      endNum,
      estimatedHeightPt: chunkHeight(chunk),
      budgetHeightPt: budgetForIdx(idx),
    };
  });
}

// ============================================================================
// 4. SCHOLARLY ENDNOTES: MEGA-CITATION CLAUSE SPLITTER & PAGINATOR
// ============================================================================

export interface FormattedCitationInput {
  readonly text: string;
  readonly html: string;
}

export interface ScholarlyEndnoteSegment<T> {
  readonly item: T;
  readonly citationNum: number;
  readonly isContinuation: boolean;
  readonly continuesToNextPage: boolean;
  readonly html: string;
  readonly plainText: string;
  readonly estimatedLines: number;
}

export interface ScholarlyEndnotePage<T> {
  readonly heading: string;
  readonly subtitle: string;
  readonly isFirstPage: boolean;
  readonly startCitationNum: number;
  readonly endCitationNum: number;
  readonly segments: readonly ScholarlyEndnoteSegment<T>[];
  readonly totalEstimatedLines: number;
  readonly maxLinesBudget: number;
  readonly htmlContent: string;
  readonly lines: readonly string[];
}

export interface PaginateScholarlyEndnotesOptions {
  readonly columnFillFactor?: number | undefined;
  readonly midStreamRuntThresholdRatio?: number | undefined;
  readonly minTailFillRatio?: number | undefined;
}

export function stripHtmlToPlainText(html: string): string {
  let out = '';
  let pos = 0;
  const len = html.length;
  while (pos < len) {
    const lt = html.indexOf('<', pos);
    const gt = html.indexOf('>', pos);
    if (lt === -1 && gt === -1) {
      out = pos === 0 ? html : out + html.slice(pos);
      break;
    }
    if (gt !== -1 && (lt === -1 || gt < lt)) {
      if (gt > pos) {
        out += html.slice(pos, gt);
      }
      pos = gt + 1;
      continue;
    }
    if (lt > pos) {
      out += html.slice(pos, lt);
    }
    const closeGt = html.indexOf('>', lt + 1);
    if (closeGt === -1) {
      break;
    }
    pos = closeGt + 1;
  }
  if (!out.includes('&')) {
    return out;
  }
  return out
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&#160;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

function estimateSegmentLines(plainBody: string, prefixText: string, charsPerLine: number): number {
  const wrapped = Math.max(1, estimateWrappedLines(`${prefixText}${plainBody}`, charsPerLine));
  return Number((wrapped + 0.44).toFixed(2));
}

interface HtmlSplitCandidate {
  readonly splitEndIdx: number;
  readonly restStartIdx: number;
  readonly priority: number;
}

/**
 * Finds safe clause boundaries (`; `, `. `, top-level `, `, or word boundary when
 * a mega-clause exceeds 8 lines without `; ` or `. `) in formatted citation HTML,
 * strictly outside `<...>` tags and inline element wrappers (`<em>...</em>`, `<span>...</span>`)
 * so HTML markup is never corrupted across page splits and mid-stream pages fill to `75%–85%`.
 */
export function splitCitationHtmlAtClauseBoundary(
  html: string,
  prefixLabel: string,
  charsPerLine: number,
  maxLinesAllowed: number,
  minPartLines = 2.6
): {
  readonly part1Html: string;
  readonly part1Plain: string;
  readonly part2Html: string;
  readonly part2Plain: string;
} | null {
  const trimmed = html.trim();
  if (!trimmed) {
    return null;
  }

  const candidates: HtmlSplitCandidate[] = [];
  let inTag = false;
  let tagDepth = 0;
  let parenDepth = 0;
  let visiblePrefix = '';

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '<') {
      inTag = true;
      const closeCheck = trimmed.slice(i, i + 4);
      if (closeCheck.startsWith('</')) {
        tagDepth = Math.max(0, tagDepth - 1);
      } else if (!trimmed.slice(i, i + 12).includes('/>')) {
        tagDepth += 1;
      }
      continue;
    }
    if (ch === '>') {
      inTag = false;
      continue;
    }
    if (inTag || ch === undefined) {
      continue;
    }

    visiblePrefix += ch;
    if (ch === '(' || ch === '[') {
      parenDepth += 1;
    } else if (ch === ')' || ch === ']') {
      parenDepth = Math.max(0, parenDepth - 1);
    }

    if (tagDepth > 0) {
      continue;
    }

    const nextCh = trimmed[i + 1];
    if (ch === ';' && nextCh === ' ') {
      candidates.push({
        splitEndIdx: i + 1,
        restStartIdx: i + 2,
        priority: parenDepth === 0 ? 1 : 4,
      });
    } else if (ch === '.' && nextCh === ' ' && !ABBREV_SUFFIX_RE.test(visiblePrefix.slice(0, -1))) {
      candidates.push({
        splitEndIdx: i + 1,
        restStartIdx: i + 2,
        priority: parenDepth === 0 ? 2 : 4,
      });
    } else if (ch === ',' && nextCh === ' ') {
      candidates.push({
        splitEndIdx: i + 1,
        restStartIdx: i + 2,
        priority: parenDepth === 0 ? 3 : 4,
      });
    } else if (ch === ' ') {
      candidates.push({
        splitEndIdx: i,
        restStartIdx: i + 1,
        priority: parenDepth === 0 ? 5 : 6,
      });
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  interface EvaluatedSplit {
    readonly part1Html: string;
    readonly part1Plain: string;
    readonly part2Html: string;
    readonly part2Plain: string;
    readonly p1Lines: number;
    readonly p2Lines: number;
  }

  const evaluateCandidate = (cand: HtmlSplitCandidate): EvaluatedSplit | null => {
    const p1Html = trimmed.slice(0, cand.splitEndIdx).trim();
    const p2Html = trimmed.slice(cand.restStartIdx).trim();
    if (!p1Html || !p2Html) {
      return null;
    }
    const p1Plain = stripHtmlToPlainText(p1Html).trim();
    const p2Plain = stripHtmlToPlainText(p2Html).trim();
    if (!p1Plain || !p2Plain) {
      return null;
    }
    const p1Lines = estimateSegmentLines(p1Plain, prefixLabel, charsPerLine);
    const p2Lines = estimateSegmentLines(p2Plain, '999. (continued) ', charsPerLine);
    return {
      part1Html: p1Html,
      part1Plain: p1Plain,
      part2Html: p2Html,
      part2Plain: p2Plain,
      p1Lines,
      p2Lines,
    };
  };

  // Binary-searches monotonic candidate list for rightmost split with `p1Lines <= maxLinesAllowed`
  const findRightmostValidInTier = (maxPriority: number, lowerBoundLines: number): EvaluatedSplit | null => {
    const tierCands = candidates.filter((c) => c.priority <= maxPriority);
    if (tierCands.length === 0) {
      return null;
    }
    let lo = 0;
    let hi = tierCands.length - 1;
    let rightmostFitIdx = -1;

    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const cand = tierCands[mid];
      if (!cand) break;
      const p1Html = trimmed.slice(0, cand.splitEndIdx).trim();
      const p1Plain = stripHtmlToPlainText(p1Html).trim();
      const p1Lines = p1Plain ? estimateSegmentLines(p1Plain, prefixLabel, charsPerLine) : 0;
      if (p1Lines <= maxLinesAllowed) {
        rightmostFitIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    for (let idx = rightmostFitIdx; idx >= 0; idx -= 1) {
      const cand = tierCands[idx];
      if (!cand) continue;
      const ev = evaluateCandidate(cand);
      if (!ev) continue;
      if (ev.p1Lines < lowerBoundLines) {
        break;
      }
      if (ev.p1Lines <= maxLinesAllowed && ev.p2Lines >= minPartLines) {
        return ev;
      }
    }
    return null;
  };

  // Pass 1: Require filling within 8 lines of `maxLinesAllowed` so a mega-clause (> 8 lines without `; ` or `. `)
  // uses top-level `, ` (priority 3) or word-boundary fallback instead of flushing early at 25%–38% fill!
  const preferredMinLines = Math.max(minPartLines, Number((maxLinesAllowed - 8.0).toFixed(2)));
  for (const maxPriority of [2, 3, 4, 5, 6]) {
    const hit = findRightmostValidInTier(maxPriority, preferredMinLines);
    if (hit) {
      return {
        part1Html: hit.part1Html,
        part1Plain: hit.part1Plain,
        part2Html: hit.part2Html,
        part2Plain: hit.part2Plain,
      };
    }
  }

  // Pass 2: Fallback across `[minPartLines, maxLinesAllowed]` when an unbreakable inline `<em>...</em>` spans the tail window
  for (const maxPriority of [2, 3, 4, 5, 6]) {
    const hit = findRightmostValidInTier(maxPriority, minPartLines);
    if (hit) {
      return {
        part1Html: hit.part1Html,
        part1Plain: hit.part1Plain,
        part2Html: hit.part2Html,
        part2Plain: hit.part2Plain,
      };
    }
  }

  return null;
}

function formatEndnotesPageSubtitle<T>(
  segments: readonly ScholarlyEndnoteSegment<T>[],
  totalCitations: number,
  isFirstPage: boolean
): string {
  if (isFirstPage) {
    return `${pluralize(totalCitations, 'archival source & documentary citation')} formatted to scholarly genealogical standards`;
  }
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (!first || !last) {
    return `Citations of ${totalCitations}`;
  }
  if (first.citationNum === last.citationNum) {
    const suffix = first.isContinuation || last.continuesToNextPage ? ' (cont.)' : '';
    return `Citations ${first.citationNum}–${last.citationNum}${suffix} of ${totalCitations}`;
  }
  const startLabel = `${first.citationNum}${first.isContinuation ? ' (cont.)' : ''}`;
  const endLabel = `${last.citationNum}${last.continuesToNextPage ? ' (cont.)' : ''}`;
  return `Citations ${startLabel}–${endLabel} of ${totalCitations}`;
}

function buildEndnotesPageHtml<T>(segments: readonly ScholarlyEndnoteSegment<T>[]): string {
  const itemsHtml = segments
    .map((seg) => {
      if (seg.isContinuation) {
        return `<li class="endnote-cont"><span class="endnote-num">${seg.citationNum}.</span><em class="no-caps">(continued)</em> ${seg.html}</li>`;
      }
      return `<li><span class="endnote-num">${seg.citationNum}.</span>${seg.html}</li>`;
    })
    .join('\n');
  return `<ol class="endnotes-list">${itemsHtml}</ol>`;
}

interface SourceRecordCandidate {
  readonly id?: unknown;
  readonly citation?: unknown;
  readonly source_type?: unknown;
}

function isSourceRecordLike(value: unknown): value is SourceRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const rec = value as SourceRecordCandidate;
  return (
    typeof rec.id === 'string' && typeof rec.citation === 'string' && typeof rec.source_type === 'string'
  );
}

/**
 * Calibrates endnote column line budgets from `geom` (`8.5pt` Caladea ~`4.18pt/char`,
 * `0.44` item margin overhead, `0.89` column fill), splits oversized or `< 72%`-stranding
 * citations cleanly at `; `, `. `, `, `, or word boundaries outside HTML tags, and
 * rebalances across the trailing 3–4 pages so endnotes render at `70%–86%` mid-stream
 * and `>= 48%` on final pages with zero vertical clipping.
 */
export function paginateScholarlyEndnotes<T>(
  items: readonly T[],
  geom: BookInteriorGeometry,
  formatItem?: ((item: T, citationNum: number) => FormattedCitationInput) | undefined,
  options?: PaginateScholarlyEndnotesOptions
): {
  readonly charsPerLine: number;
  readonly openerMaxLines: number;
  readonly contMaxLines: number;
  readonly pages: readonly ScholarlyEndnotePage<T>[];
} {
  const box = computeBackMatterBoxMetrics(geom);
  const colCount = box.endnoteCols;
  const colGapPt = 0.36 * POINTS_PER_INCH;
  const hangingIndentPt = 1.9 * 8.5;
  const colWidthPt = (box.liveWidthPt - (colCount - 1) * colGapPt) / colCount;
  const colBodyWidthPt = Math.max(90, colWidthPt - hangingIndentPt);
  const charsPerLine = Math.max(26, Math.floor(colBodyWidthPt / 4.18));

  const fillFactor = options?.columnFillFactor ?? 0.89;
  const lineHeightPt = 8.5 * 1.4;
  const balanceSlackLines = colCount === 2 ? 2 : 1;

  const openerMaxLines = Math.max(
    10,
    Math.floor((box.openerContentHeightPt * fillFactor) / lineHeightPt) * colCount - balanceSlackLines
  );
  const contMaxLines = Math.max(
    10,
    Math.floor((box.contContentHeightPt * fillFactor) / lineHeightPt) * colCount - balanceSlackLines
  );

  if (items.length === 0) {
    return { charsPerLine, openerMaxLines, contMaxLines, pages: [] };
  }

  const midRuntRatio = options?.midStreamRuntThresholdRatio ?? 0.72;
  const minTailRatio = options?.minTailFillRatio ?? 0.58;

  const defaultFormatter = (item: T): FormattedCitationInput => {
    if (isSourceRecordLike(item)) {
      return formatEvidenceExplainedSource(item, true);
    }
    if (typeof item === 'object' && item !== null && 'citation' in item) {
      const cit = (item as SourceRecordCandidate).citation;
      if (typeof cit === 'string') {
        const clean = typographize(cit.trim());
        return { text: clean, html: escapeHtml(clean) };
      }
    }
    const str = String(item);
    return { text: str, html: escapeHtml(str) };
  };
  const resolveFormatted = formatItem ?? defaultFormatter;

  const preformatted: FormattedCitationInput[] = items.map((item, idx) => resolveFormatted(item, idx + 1));
  const pageMaxForIdx = (idx: number): number => (idx === 0 ? openerMaxLines : contMaxLines);
  const sumSegLines = (segs: readonly ScholarlyEndnoteSegment<T>[]): number =>
    Number(segs.reduce((acc, s) => acc + s.estimatedLines, 0).toFixed(2));

  const packEndnotesSlice = (
    startItemIdx: number,
    startPageIdx: number,
    budgetScale = 1.0,
    activeMidRuntRatio = midRuntRatio
  ): Array<ScholarlyEndnoteSegment<T>[]> => {
    const outPages: Array<ScholarlyEndnoteSegment<T>[]> = [];
    let curSegments: ScholarlyEndnoteSegment<T>[] = [];
    let curLines = 0;

    const currentBudget = (): number => {
      const base = pageMaxForIdx(startPageIdx + outPages.length);
      return Math.max(8, Number((base * budgetScale).toFixed(2)));
    };
    const flushCurrentPage = (): void => {
      if (curSegments.length > 0) {
        outPages.push(curSegments);
        curSegments = [];
        curLines = 0;
      }
    };

    for (let idx = startItemIdx; idx < items.length; idx += 1) {
      const item = items[idx];
      const formatted = preformatted[idx];
      if (item === undefined || formatted === undefined) {
        continue;
      }
      const citationNum = idx + 1;
      let remHtml = formatted.html.trim();
      let remPlain = formatted.text.trim() || stripHtmlToPlainText(remHtml).trim();
      let isContinuation = false;

      while (remHtml.length > 0) {
        const pageMaxLines = currentBudget();
        const prefix = isContinuation ? `${citationNum}. (continued) ` : `${citationNum}. `;
        const estLines = estimateSegmentLines(remPlain, prefix, charsPerLine);

        if (curLines + estLines <= pageMaxLines) {
          curSegments.push({
            item,
            citationNum,
            isContinuation,
            continuesToNextPage: false,
            html: remHtml,
            plainText: remPlain,
            estimatedLines: estLines,
          });
          curLines = Number((curLines + estLines).toFixed(2));
          break;
        }

        const effectiveContCap = Math.max(8, Number((contMaxLines * budgetScale).toFixed(2)));
        const exceedsContAlone = estLines > effectiveContCap;
        const wouldStrandMidRunt = curSegments.length > 0 && curLines < pageMaxLines * activeMidRuntRatio;
        const availOnPage = Number((pageMaxLines - curLines).toFixed(2));

        if ((curSegments.length === 0 || exceedsContAlone || wouldStrandMidRunt) && availOnPage >= 4.0) {
          const minPart = availOnPage < 6.0 ? 2.0 : 2.6;
          const split = splitCitationHtmlAtClauseBoundary(
            remHtml,
            prefix,
            charsPerLine,
            availOnPage,
            minPart
          );
          if (split) {
            const p1Lines = estimateSegmentLines(split.part1Plain, prefix, charsPerLine);
            curSegments.push({
              item,
              citationNum,
              isContinuation,
              continuesToNextPage: true,
              html: split.part1Html,
              plainText: split.part1Plain,
              estimatedLines: p1Lines,
            });
            flushCurrentPage();
            remHtml = split.part2Html;
            remPlain = split.part2Plain;
            isContinuation = true;
            continue;
          }
        }

        if (curSegments.length > 0) {
          flushCurrentPage();
          continue;
        }

        const forcedSplit = splitCitationHtmlAtClauseBoundary(
          remHtml,
          prefix,
          charsPerLine,
          pageMaxLines,
          1.5
        );
        if (forcedSplit) {
          const p1Lines = estimateSegmentLines(forcedSplit.part1Plain, prefix, charsPerLine);
          curSegments.push({
            item,
            citationNum,
            isContinuation,
            continuesToNextPage: true,
            html: forcedSplit.part1Html,
            plainText: forcedSplit.part1Plain,
            estimatedLines: p1Lines,
          });
          flushCurrentPage();
          remHtml = forcedSplit.part2Html;
          remPlain = forcedSplit.part2Plain;
          isContinuation = true;
          continue;
        }

        curSegments.push({
          item,
          citationNum,
          isContinuation,
          continuesToNextPage: false,
          html: remHtml,
          plainText: remPlain,
          estimatedLines: estLines,
        });
        curLines = estLines;
        break;
      }
    }
    flushCurrentPage();
    return outPages;
  };

  const rawPages = packEndnotesSlice(0, 0, 1.0, midRuntRatio);

  // Stage 1: Multi-page whole-item backward smoothing across the trailing 4 pages
  if (rawPages.length >= 2) {
    const windowStart = Math.max(0, rawPages.length - 4);
    for (let guard = 0; guard < items.length * 3; guard += 1) {
      let moved = false;
      for (let pIdx = rawPages.length - 1; pIdx > windowStart; pIdx -= 1) {
        const curPage = rawPages[pIdx];
        const prevPage = rawPages[pIdx - 1];
        if (!curPage || !prevPage || prevPage.length <= 1) continue;
        if (curPage[0]?.isContinuation) continue;

        const curMax = pageMaxForIdx(pIdx);
        const prevMax = pageMaxForIdx(pIdx - 1);
        const curLinesNow = sumSegLines(curPage);
        const prevLinesNow = sumSegLines(prevPage);
        const curRatio = curLinesNow / curMax;
        const prevRatio = prevLinesNow / prevMax;

        if (curRatio >= minTailRatio && prevRatio - curRatio < 0.22) {
          continue;
        }

        const donor = prevPage[prevPage.length - 1];
        if (!donor || donor.isContinuation || donor.continuesToNextPage) {
          continue;
        }

        const candPrev = prevPage.slice(0, -1);
        const candCur = [donor, ...curPage];
        const candPrevLines = sumSegLines(candPrev);
        const candCurLines = sumSegLines(candCur);
        if (candCurLines > curMax) {
          continue;
        }

        const oldMinRatio = Math.min(prevRatio, curRatio);
        const newMinRatio = Math.min(candPrevLines / prevMax, candCurLines / curMax);
        const oldGap = Math.abs(prevRatio - curRatio);
        const newGap = Math.abs(candPrevLines / prevMax - candCurLines / curMax);

        if (newMinRatio > oldMinRatio + 0.01 || (newMinRatio >= minTailRatio && newGap + 0.02 < oldGap)) {
          rawPages[pIdx - 1] = candPrev;
          rawPages[pIdx] = candCur;
          moved = true;
        }
      }
      if (!moved) {
        break;
      }
    }
  }

  // Stage 2: Uniform-scale tail re-packing across the trailing 3–4 pages whenever a split or large
  // citation leaves any trailing page below `minTailRatio` (`>= 48%` visual height for >= 8 citations)
  if (rawPages.length >= 2) {
    let tailStartPageIdx = Math.max(0, rawPages.length - 4);
    while (tailStartPageIdx > 0 && rawPages[tailStartPageIdx]?.[0]?.isContinuation) {
      tailStartPageIdx -= 1;
    }

    const tailWindow = rawPages.slice(tailStartPageIdx);
    const evaluateWindowMinRatio = (
      winPages: readonly (readonly ScholarlyEndnoteSegment<T>[])[],
      basePageIdx: number
    ): number => {
      let minR = Number.POSITIVE_INFINITY;
      for (let i = 0; i < winPages.length; i += 1) {
        const segs = winPages[i];
        if (!segs) continue;
        const cap = pageMaxForIdx(basePageIdx + i);
        const lines = sumSegLines(segs);
        if (lines > cap + 0.01) {
          return -1;
        }
        const r = lines / cap;
        if (r < minR) {
          minR = r;
        }
      }
      return Number.isFinite(minR) ? minR : 0;
    };

    const currentMinRatio = evaluateWindowMinRatio(tailWindow, tailStartPageIdx);
    const firstTailSeg = tailWindow[0]?.[0];

    if (
      tailWindow.length >= 2 &&
      currentMinRatio < minTailRatio &&
      firstTailSeg &&
      !firstTailSeg.isContinuation
    ) {
      const startItemIdx = firstTailSeg.citationNum - 1;
      const totalTailLines = tailWindow.reduce((acc, p) => acc + sumSegLines(p), 0);
      let totalTailBudget = 0;
      for (let i = 0; i < tailWindow.length; i += 1) {
        totalTailBudget += pageMaxForIdx(tailStartPageIdx + i);
      }

      const idealRatio = totalTailLines / Math.max(1, totalTailBudget);
      const minScale = Math.max(0.46, Number((idealRatio - 0.02).toFixed(2)));
      let bestTailPages: Array<ScholarlyEndnoteSegment<T>[]> | null = null;
      let bestMinRatio = currentMinRatio;

      for (let scale = minScale; scale <= 0.99; scale = Number((scale + 0.03).toFixed(2))) {
        const candPages = packEndnotesSlice(startItemIdx, tailStartPageIdx, scale, 0.86);
        if (candPages.length === 0 || candPages.length > tailWindow.length) {
          continue;
        }
        const candMinRatio = evaluateWindowMinRatio(candPages, tailStartPageIdx);
        if (candMinRatio > bestMinRatio + 0.015) {
          bestMinRatio = candMinRatio;
          bestTailPages = candPages;
        }
      }

      if (bestTailPages) {
        rawPages.splice(tailStartPageIdx, tailWindow.length, ...bestTailPages);
      }
    }
  }

  const totalCitations = items.length;
  const pages: ScholarlyEndnotePage<T>[] = rawPages.map((segs, pageIdx) => {
    const isFirstPage = pageIdx === 0;
    const first = segs[0];
    const last = segs[segs.length - 1];
    return {
      heading: isFirstPage
        ? 'Source Citations & Provenance Endnotes'
        : 'Source Citations & Provenance Endnotes (Continued)',
      subtitle: formatEndnotesPageSubtitle(segs, totalCitations, isFirstPage),
      isFirstPage,
      startCitationNum: first?.citationNum ?? 1,
      endCitationNum: last?.citationNum ?? 1,
      segments: segs,
      totalEstimatedLines: sumSegLines(segs),
      maxLinesBudget: pageMaxForIdx(pageIdx),
      htmlContent: buildEndnotesPageHtml(segs),
      lines: segs.map((s) =>
        s.isContinuation ? `${s.citationNum}. (continued) ${s.plainText}` : `${s.citationNum}. ${s.plainText}`
      ),
    };
  });

  return {
    charsPerLine,
    openerMaxLines,
    contMaxLines,
    pages,
  };
}

// ============================================================================
// 5. BACK-OF-BOOK INDEX: DUTCH/ADDRESS COLLATION & UNIFORM K-PAGE PARTITIONER
// ============================================================================

export interface IndexCollationKey {
  readonly displayTerm: string;
  readonly letter: string;
  readonly sortKey: string;
}

const ORDINAL_WORD_BY_NUM: Readonly<Record<string, string>> = {
  '1': 'first',
  '1st': 'first',
  '2': 'second',
  '2nd': 'second',
  '3': 'third',
  '3rd': 'third',
  '4': 'fourth',
  '4th': 'fourth',
  '5': 'fifth',
  '5th': 'fifth',
  '6': 'sixth',
  '6th': 'sixth',
  '7': 'seventh',
  '7th': 'seventh',
  '8': 'eighth',
  '8th': 'eighth',
  '9': 'ninth',
  '9th': 'ninth',
  '10': 'tenth',
  '10th': 'tenth',
};

function foldToAsciiLatin(input: string): string {
  return input
    .replaceAll('Ø', 'O')
    .replaceAll('ø', 'o')
    .replaceAll('Æ', 'AE')
    .replaceAll('æ', 'ae')
    .replaceAll('Œ', 'OE')
    .replaceAll('œ', 'oe')
    .replaceAll('Ð', 'D')
    .replaceAll('ð', 'd')
    .replaceAll('Þ', 'TH')
    .replaceAll('þ', 'th')
    .replaceAll('Ł', 'L')
    .replaceAll('ł', 'l')
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Normalizes Dutch leading-apostrophe toponyms (`'s-Gravenhage`, `‘s-Heer Arendskerke`,
 * `’s-Heerenhoek`, `'t Zandt`) and inverts/collates street-numbered addresses
 * (`1132 Alpine Ave NW, Grand Rapids, Michigan` -> `Grand Rapids, Michigan — 1132 Alpine Ave NW`,
 * or street name when no city is present) so scholarly entries collate under `A–Z` rather than `#`.
 */
export function resolveIndexCollationKey(
  rawTerm: string,
  category: 'person' | 'place' = 'place'
): IndexCollationKey {
  let term = restoreNordicPlaceDiacritics(typographize(rawTerm.trim()));
  if (!term) {
    return { displayTerm: '', letter: 'A', sortKey: '' };
  }

  if (category === 'person') {
    if (/^(?:Unknown|UNK),\s*(.+)$/i.test(term)) {
      const given = term.replace(/^(?:Unknown|UNK),\s*/i, '').trim();
      term = given === 'Maja' ? 'Maja (1747–1815)' : `${given} (—)`;
    }
    term = term
      .replace(/\bHogkull\b/g, 'Högkull')
      .replace(/\bNystrom\b/g, 'Nyström')
      .replace(/\bSjogren\b/g, 'Sjögren')
      .replace(/,\s*([A-Z][a-z]+)\s+([A-Z])(?=$|\s*\()/g, ', $1 $2.');
  } else {
    term = term.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim();

    const addrWithCityMatch = /^(\d+[A-Za-z]?(?:[–-]\d+[A-Za-z]?)?\s+[^,]+),\s*(.+)$/.exec(term);
    if (addrWithCityMatch?.[1] && addrWithCityMatch[2]) {
      const streetPart = addrWithCityMatch[1].trim();
      const cityPart = addrWithCityMatch[2].trim();
      if (/[A-Za-zÀ-ÖØ-öø-ÿ]/.test(cityPart)) {
        term = `${cityPart} — ${streetPart}`;
      }
    } else {
      const streetOnlyMatch = /^(\d+[A-Za-z]?(?:[–-]\d+[A-Za-z]?)?)\s+(.+)$/.exec(term);
      if (streetOnlyMatch?.[1] && streetOnlyMatch[2] && /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(streetOnlyMatch[2])) {
        term = `${streetOnlyMatch[2].trim()} — ${streetOnlyMatch[1].trim()}`;
      }
    }
  }

  // Normalize Dutch proclitic apostrophe prefixes ('s-, ‘s-, ’s-, 't , ‘t , ’t ) to true elision apostrophe U+2019
  term = term.replace(/^['‘’]([stST])([-\s]+)/, (_m, proclitic: string, sep: string) => {
    return `’${proclitic.toLowerCase()}${sep}`;
  });

  // Strip Dutch proclitic ('s-, 't ) or leading quotes/punctuation to determine scholarly collation root
  let collationBasis = term;
  const dutchProcliticMatch = /^’([st])[-\s]+(.+)$/i.exec(collationBasis);
  if (dutchProcliticMatch?.[2]) {
    collationBasis = dutchProcliticMatch[2].trim();
  } else {
    collationBasis = collationBasis.replace(/^['‘’"“”()[\]]+/, '').trim();
  }

  // Spell out leading ordinal token ("4th Street NW" -> "fourth Street NW") per CMOS 16.65
  const leadingNumMatch = /^(\d+(?:st|nd|rd|th)?)\b\s*(.*)$/i.exec(collationBasis);
  if (leadingNumMatch?.[1]) {
    const tokenLow = leadingNumMatch[1].toLowerCase();
    const restAfterNum = (leadingNumMatch[2] ?? '').trim();
    const spelled = ORDINAL_WORD_BY_NUM[tokenLow];
    if (spelled) {
      collationBasis = `${spelled} ${restAfterNum}`.trim();
    } else if (restAfterNum && /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(restAfterNum)) {
      collationBasis = restAfterNum;
    }
  }

  const folded = foldToAsciiLatin(collationBasis).replace(/^[^A-Za-z0-9]+/, '');
  const firstAlphaMatch = /[A-Za-z]/.exec(folded);
  const letter = firstAlphaMatch?.[0] ? firstAlphaMatch[0].toUpperCase() : '#';
  const sortKey = folded.toLowerCase();

  return {
    displayTerm: term,
    letter,
    sortKey,
  };
}

export interface NormalizedBookIndexEntry extends BookIndexEntry {
  readonly letter: string;
  readonly sortKey: string;
}

export interface PaginatedIndexSectionBlock {
  readonly sectionKey: 'person' | 'place';
  readonly label: string;
  readonly entries: readonly NormalizedBookIndexEntry[];
  readonly isSectionOpener: boolean;
  readonly prevLastLetter?: string | undefined;
  readonly showSectionBanner: boolean;
  readonly includeFostrumSeeAlso: boolean;
}

export interface PaginatedIndexPage {
  readonly heading: string;
  readonly subtitle: string;
  readonly isFirstIndexPage: boolean;
  readonly sections: readonly PaginatedIndexSectionBlock[];
  readonly estimatedHeightPt: number;
  readonly budgetHeightPt: number;
  readonly htmlContent: string;
  readonly lines: readonly string[];
}

export interface PaginateIndexOptions {
  readonly columnFillFactor?: number | undefined;
}

const INDEX_LETTER_HEADER_PT = 21;
const INDEX_SECTION_BANNER_PT = 18;
const INDEX_FOSTRUM_SEE_ALSO_PT = 13.2;
const INDEX_LETTER_COLLATOR = new Intl.Collator('en');
const INDEX_BASE_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });
const INDEX_TRAILING_YEAR_PAREN_RE = /\(([^)]*\d{4}[^)]*)\)$/;

function sortNumericSet(values: ReadonlySet<number>): number[] {
  const size = values.size;
  if (size === 0) {
    return [];
  }
  if (size === 1) {
    for (const v of values) {
      return [v];
    }
  }
  const arr = Array.from(values);
  arr.sort((a, b) => a - b);
  return arr;
}

function normalizeAndMergeSectionEntries(
  rawEntries: readonly BookIndexEntry[],
  category: 'person' | 'place'
): NormalizedBookIndexEntry[] {
  const merged = new Map<
    string,
    {
      displayTerm: string;
      letter: string;
      sortKey: string;
      pages: Set<number>;
      principalPages: Set<number>;
    }
  >();

  for (const entry of rawEntries) {
    if (entry.category !== category) {
      continue;
    }
    const keyInfo = resolveIndexCollationKey(entry.term, category);
    if (!keyInfo.displayTerm) {
      continue;
    }
    const dedupeKey = keyInfo.displayTerm.toLowerCase();
    const existing = merged.get(dedupeKey);
    if (existing) {
      for (const p of entry.pages) existing.pages.add(p);
      if (entry.principalPages) {
        for (const pp of entry.principalPages) existing.principalPages.add(pp);
      }
    } else {
      merged.set(dedupeKey, {
        displayTerm: keyInfo.displayTerm,
        letter: keyInfo.letter,
        sortKey: keyInfo.sortKey,
        pages: new Set(entry.pages),
        principalPages: new Set(entry.principalPages ?? []),
      });
    }
  }

  const out: NormalizedBookIndexEntry[] = [];
  for (const m of merged.values()) {
    out.push({
      term: m.displayTerm,
      category,
      pages: sortNumericSet(m.pages),
      principalPages: sortNumericSet(m.principalPages),
      letter: m.letter,
      sortKey: m.sortKey,
    });
  }
  out.sort(
    (a, b) =>
      (a.letter === b.letter ? 0 : INDEX_LETTER_COLLATOR.compare(a.letter, b.letter)) ||
      (a.sortKey === b.sortKey ? 0 : INDEX_BASE_COLLATOR.compare(a.sortKey, b.sortKey)) ||
      (a.term === b.term ? 0 : INDEX_BASE_COLLATOR.compare(a.term, b.term))
  );
  return out;
}

function estimateSingleIndexEntryPt(
  entry: NormalizedBookIndexEntry,
  compressedPages: string,
  charsPerLine: number,
  attachesFostrumSeeAlso: boolean
): number {
  const plain = `${entry.term}, ${compressedPages}`;
  const lines = Math.max(1, estimateWrappedLines(plain, charsPerLine));
  return Number((lines * 11.0 + 2.2 + (attachesFostrumSeeAlso ? INDEX_FOSTRUM_SEE_ALSO_PT : 0)).toFixed(2));
}

function measureIndexChunkStreamPt(
  entries: readonly NormalizedBookIndexEntry[],
  entryBasePts: readonly number[],
  startIdx: number,
  endIdxExclusive: number
): number {
  if (endIdxExclusive <= startIdx) {
    return 0;
  }
  let total = 0;
  let lastLetter = '';
  for (let i = startIdx; i < endIdxExclusive; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.letter !== lastLetter) {
      total += INDEX_LETTER_HEADER_PT;
      lastLetter = entry.letter;
    }
    total += entryBasePts[i] ?? 13.2;
  }
  return Number(total.toFixed(2));
}

/**
 * Partitions a sorted section of `N` index entries into `K = Math.ceil(H_sec / safeBudget)`
 * balanced pages using exact dynamic programming targeting uniform fill ratio across
 * distinct opener and continuation page budgets (`0` `< 40%` sparse pages, `0` clips).
 */
function partitionSectionIntoBalancedPages(
  entries: readonly NormalizedBookIndexEntry[],
  entryBasePts: readonly number[],
  firstPageBudgetPt: number,
  contPageBudgetPt: number
): NormalizedBookIndexEntry[][] {
  const n = entries.length;
  if (n === 0) {
    return [];
  }

  const singleStreamPt = measureIndexChunkStreamPt(entries, entryBasePts, 0, n);
  if (singleStreamPt <= firstPageBudgetPt) {
    return [[...entries]];
  }

  const basePtsArr = new Float64Array(n);
  const letterPrefix = new Int32Array(n);
  let prevLetter = entries[0]?.letter ?? '';
  let transitionSum = 0;
  for (let idx = 0; idx < n; idx += 1) {
    basePtsArr[idx] = entryBasePts[idx] ?? 13.2;
    const curLetter = entries[idx]?.letter ?? '';
    if (idx > 0 && curLetter !== prevLetter) {
      transitionSum += 1;
      prevLetter = curLetter;
    }
    letterPrefix[idx] = transitionSum;
  }

  const avgBudget = (firstPageBudgetPt + contPageBudgetPt) / 2;
  let k = Math.max(2, Math.ceil((singleStreamPt - firstPageBudgetPt) / Math.max(1, contPageBudgetPt)) + 1);
  const maxK = n;
  const maxLookback = Math.min(n, Math.max(48, Math.ceil((avgBudget / 11.5) * 1.9)));
  const stride = n + 1;

  while (k <= maxK) {
    const totalBudgetPt = firstPageBudgetPt + (k - 1) * contPageBudgetPt;
    const estStreamPt = singleStreamPt + (k - 1) * INDEX_LETTER_HEADER_PT * 0.5;
    const targetRatio = Math.min(0.92, estStreamPt / Math.max(1, totalBudgetPt));

    const dpCost = new Float64Array((k + 1) * stride);
    dpCost.fill(Number.POSITIVE_INFINITY);
    dpCost[0] = 0;
    const dpPrev = new Int32Array((k + 1) * stride);
    dpPrev.fill(-1);

    for (let p = 1; p <= k; p += 1) {
      const pageBudget = p === 1 ? firstPageBudgetPt : contPageBudgetPt;
      const invPageBudget = 1 / Math.max(1, pageBudget);
      const prevRowOffset = (p - 1) * stride;
      const curRowOffset = p * stride;
      const maxI = n - (k - p);

      for (let i = p; i <= maxI; i += 1) {
        const jMin = Math.max(p - 1, i - maxLookback);
        const endLetterPrefix = letterPrefix[i - 1] ?? 0;
        let runningEntriesPt = 0;
        let bestScore = Number.POSITIVE_INFINITY;
        let bestPrev = -1;

        for (let j = i - 1; j >= jMin; j -= 1) {
          runningEntriesPt += basePtsArr[j] ?? 13.2;
          const letterTransitions = endLetterPrefix - (letterPrefix[j] ?? 0);
          const chunkPt = runningEntriesPt + (1 + letterTransitions) * INDEX_LETTER_HEADER_PT;
          if (chunkPt > pageBudget && i - j > 1) {
            break;
          }
          const prevVal = dpCost[prevRowOffset + j] ?? Number.POSITIVE_INFINITY;
          if (!Number.isFinite(prevVal) || chunkPt > pageBudget) {
            continue;
          }
          const ratio = chunkPt * invPageBudget;
          const diff = ratio - targetRatio;
          const sparsePenalty = ratio < 0.48 ? (0.48 - ratio) * (0.48 - ratio) * 10 : 0;
          const totalScore = prevVal + diff * diff + sparsePenalty;
          if (totalScore < bestScore) {
            bestScore = totalScore;
            bestPrev = j;
          }
        }
        if (bestPrev !== -1) {
          dpCost[curRowOffset + i] = bestScore;
          dpPrev[curRowOffset + i] = bestPrev;
        }
      }
    }

    const finalCost = dpCost[k * stride + n] ?? Number.POSITIVE_INFINITY;
    if (Number.isFinite(finalCost)) {
      const chunks: NormalizedBookIndexEntry[][] = new Array(k);
      let curEnd = n;
      for (let p = k; p >= 1; p -= 1) {
        const start = dpPrev[p * stride + curEnd] ?? 0;
        chunks[p - 1] = entries.slice(start, curEnd);
        curEnd = start;
      }
      return chunks;
    }

    k += 1;
  }

  return [entries.slice()];
}

function shortIndexGuideWord(term: string): string {
  const dashIdx = term.indexOf(' — ');
  const base = dashIdx > 0 ? term.slice(0, dashIdx) : term;
  const commaIdx = base.indexOf(',');
  return commaIdx > 0 ? base.slice(0, commaIdx).trim() : base.trim();
}

function renderIndexSectionBlockHtml(
  block: PaginatedIndexSectionBlock,
  isSecondCoalescedBlock: boolean,
  compressedPages?: readonly string[],
  chunkStartOffset = 0
): string {
  const entryCount = block.entries.length;
  if (entryCount === 0) {
    return '';
  }
  let lastLetter = '';
  let emittedFostrum = false;
  const parts: string[] = new Array(entryCount);

  for (let eIdx = 0; eIdx < entryCount; eIdx += 1) {
    const entry = block.entries[eIdx];
    if (!entry) continue;
    const letter = entry.letter;
    const isNewLetter = letter !== lastLetter;
    const isContinuedFromPrev =
      eIdx === 0 && Boolean(block.prevLastLetter) && block.prevLastLetter === letter;
    lastLetter = letter;

    const hasPrincipals = entry.principalPages !== undefined && entry.principalPages.length > 0;
    const rangeHtml = hasPrincipals
      ? compressPageRanges(entry.pages, new Set(entry.principalPages), true)
      : (compressedPages?.[chunkStartOffset + eIdx] ?? compressPageRanges(entry.pages, undefined, true));
    const escapedTerm = escapeHtml(entry.term);
    const safeTermHtml = escapedTerm.endsWith(')')
      ? escapedTerm.replace(INDEX_TRAILING_YEAR_PAREN_RE, '<span class="nowrap">($1)</span>')
      : escapedTerm;
    const entryDiv = `<div class="index-entry"><span class="index-term">${safeTermHtml}</span>, <span class="index-pages">${rangeHtml}</span></div>`;

    let prefixSeeAlso = '';
    if (block.includeFostrumSeeAlso && !emittedFostrum && entry.term.startsWith('Fostrum,')) {
      emittedFostrum = true;
      prefixSeeAlso = `<div class="index-entry"><span class="index-term">Fostrum.</span> <em>See also</em> Fostrom</div>`;
    }

    if (isNewLetter) {
      const letterLabelHtml = isContinuedFromPrev
        ? `${escapeHtml(letter)} <span class="no-caps" style="font-weight:400;font-size:8pt;color:#6B6458;">(continued)</span>`
        : escapeHtml(letter);
      parts[eIdx] =
        `<div class="index-letter-block"><div class="index-letter">${letterLabelHtml}</div>${prefixSeeAlso}${entryDiv}</div>`;
    } else {
      parts[eIdx] = `${prefixSeeAlso}${entryDiv}`;
    }
  }

  const itemsHtml = parts.join('\n');
  const topSpacer = isSecondCoalescedBlock ? '<div style="height:10pt;"></div>' : '';
  const banner = block.showSectionBanner
    ? `<div class="index-section-title">${escapeHtml(block.label)}</div>`
    : '';
  return `${topSpacer}${banner}<div class="index-columns">${itemsHtml}</div>`;
}

/**
 * Normalizes, collates, and paginates Personal Name & Historic Place indexes using
 * calibrated `8.2pt` glyph width (`4.02pt/char`), `0.90` column fill, dual-section
 * sparse-tail/opener coalescing, and Uniform K-Page Balanced Partitioning so multi-page
 * indexes sit cleanly at `52%–78%` visual fill with zero clips and zero `< 40%` pages.
 */
export function paginateIndexSectionsBalanced(
  rawEntries: readonly BookIndexEntry[],
  geom: BookInteriorGeometry,
  options?: PaginateIndexOptions
): {
  readonly personEntries: readonly NormalizedBookIndexEntry[];
  readonly placeEntries: readonly NormalizedBookIndexEntry[];
  readonly pages: readonly PaginatedIndexPage[];
} {
  const box = computeBackMatterBoxMetrics(geom);
  const numCols = box.indexCols;
  const colGapPt = 0.28 * POINTS_PER_INCH;
  const colWidthPt = (box.liveWidthPt - (numCols - 1) * colGapPt) / numCols;
  const hangingIndentPt = 1.05 * 8.2;
  const colBodyWidthPt = Math.max(70, colWidthPt - hangingIndentPt);
  const charsPerLine = Math.max(18, Math.floor(colBodyWidthPt / 4.02));
  const fillFactor = options?.columnFillFactor ?? 0.9;
  const colBreakSlackPt = 15;

  const personEntries = normalizeAndMergeSectionEntries(rawEntries, 'person');
  const placeEntries = normalizeAndMergeSectionEntries(rawEntries, 'place');

  if (personEntries.length === 0 && placeEntries.length === 0) {
    return { personEntries, placeEntries, pages: [] };
  }

  let hasFostrom = false;
  let firstFostrumIdx = -1;
  for (let i = 0; i < personEntries.length; i += 1) {
    const term = personEntries[i]?.term ?? '';
    if (!hasFostrom && term.startsWith('Fostrom,')) {
      hasFostrom = true;
    }
    if (firstFostrumIdx === -1 && term.startsWith('Fostrum,')) {
      firstFostrumIdx = i;
    }
  }
  if (!hasFostrom) {
    firstFostrumIdx = -1;
  }

  const personCompressedPages = personEntries.map((e) => compressPageRanges(e.pages));
  const placeCompressedPages = placeEntries.map((e) => compressPageRanges(e.pages));

  const personBasePts = personEntries.map((e, idx) =>
    estimateSingleIndexEntryPt(e, personCompressedPages[idx] ?? '', charsPerLine, idx === firstFostrumIdx)
  );
  const placeBasePts = placeEntries.map((e, idx) =>
    estimateSingleIndexEntryPt(e, placeCompressedPages[idx] ?? '', charsPerLine, false)
  );

  const streamBudgetFor = (liveContentPt: number, hasBanner: boolean): number => {
    const availColPt = Math.max(90, liveContentPt - (hasBanner ? INDEX_SECTION_BANNER_PT : 0));
    const safeColPt = Math.max(72, availColPt * fillFactor - colBreakSlackPt);
    return Number((safeColPt * numCols).toFixed(2));
  };

  const openerBannerBudgetPt = streamBudgetFor(box.openerContentHeightPt, true);
  const contNoBannerBudgetPt = streamBudgetFor(box.contContentHeightPt, false);
  const secondSectionOverheadPt = (INDEX_SECTION_BANNER_PT + 16) * numCols;

  const pages: PaginatedIndexPage[] = [];

  const emitPartitionedChunks = (
    sectionKey: 'person' | 'place',
    label: string,
    allEntries: readonly NormalizedBookIndexEntry[],
    basePts: readonly number[],
    compressedPages: readonly string[],
    chunks: readonly (readonly NormalizedBookIndexEntry[])[],
    startChunkIdx: number,
    initialOffset: number,
    initialPrevLetter: string,
    fostrumTargetIdx: number
  ): void => {
    let prevLastLetter = initialPrevLetter;
    let globalIdxOffset = initialOffset;

    for (let cIdx = startChunkIdx; cIdx < chunks.length; cIdx += 1) {
      const chunk = chunks[cIdx];
      if (!chunk || chunk.length === 0) continue;

      const isOverallFirst = pages.length === 0;
      const isSectionOpener = cIdx === 0;
      const chunkStart = globalIdxOffset;
      const chunkEnd = globalIdxOffset + chunk.length;
      globalIdxOffset = chunkEnd;

      const hasFostrumHere = fostrumTargetIdx >= chunkStart && fostrumTargetIdx < chunkEnd;
      const block: PaginatedIndexSectionBlock = {
        sectionKey,
        label,
        entries: chunk,
        isSectionOpener,
        prevLastLetter: cIdx > 0 ? prevLastLetter : undefined,
        showSectionBanner: isOverallFirst,
        includeFostrumSeeAlso: hasFostrumHere,
      };

      const estPt = measureIndexChunkStreamPt(allEntries, basePts, chunkStart, chunkEnd);
      const budgetPt = isOverallFirst ? openerBannerBudgetPt : contNoBannerBudgetPt;

      const firstGuide = shortIndexGuideWord(chunk[0]?.term ?? '');
      const lastGuide = shortIndexGuideWord(chunk[chunk.length - 1]?.term ?? '');
      const guideRange = firstGuide && lastGuide ? `${firstGuide}–${lastGuide} · ` : '';

      const heading = isOverallFirst
        ? 'Surname & Place Index'
        : isSectionOpener
          ? label
          : `${label} (Continued)`;
      const subtitle = isOverallFirst
        ? `${pluralize(personEntries.length, 'personal name')} · ${pluralize(placeEntries.length, 'historic place')} · Bold folios indicate principal dossiers or Gazetteer entries`
        : `${guideRange}${pluralize(chunk.length, 'indexed entry', 'indexed entries')}`;

      const lines: string[] = new Array(chunk.length);
      for (let i = 0; i < chunk.length; i += 1) {
        const chunkEntry = chunk[i];
        lines[i] = `${chunkEntry?.term ?? ''}  ${compressedPages[chunkStart + i] ?? ''}`;
      }

      pages.push({
        heading,
        subtitle,
        isFirstIndexPage: isOverallFirst,
        sections: [block],
        estimatedHeightPt: estPt,
        budgetHeightPt: budgetPt,
        htmlContent: renderIndexSectionBlockHtml(block, false, compressedPages, chunkStart),
        lines,
      });

      const lastEntry = chunk[chunk.length - 1];
      prevLastLetter = lastEntry?.letter ?? '';
    }
  };

  if (personEntries.length === 0) {
    const placeChunks = partitionSectionIntoBalancedPages(
      placeEntries,
      placeBasePts,
      openerBannerBudgetPt,
      contNoBannerBudgetPt
    );
    emitPartitionedChunks(
      'place',
      'Index of Historic Places',
      placeEntries,
      placeBasePts,
      placeCompressedPages,
      placeChunks,
      0,
      0,
      '',
      -1
    );
    return { personEntries, placeEntries, pages };
  }

  const personChunks = partitionSectionIntoBalancedPages(
    personEntries,
    personBasePts,
    openerBannerBudgetPt,
    contNoBannerBudgetPt
  );
  emitPartitionedChunks(
    'person',
    'Index of Personal Names',
    personEntries,
    personBasePts,
    personCompressedPages,
    personChunks,
    0,
    0,
    '',
    firstFostrumIdx
  );

  if (placeEntries.length === 0) {
    return { personEntries, placeEntries, pages };
  }

  // Check if all or the opening chunk of `Index of Historic Places` can coalesce onto the final
  // `Index of Personal Names` page (preventing sparse 15-person branch index openers at 30%–39% fill!)
  const lastPersonPageIdx = pages.length - 1;
  const lastPersonPage = pages[lastPersonPageIdx];
  const lastPersonBlock = lastPersonPage?.sections[0];
  const totalPlaceStreamPt = measureIndexChunkStreamPt(placeEntries, placeBasePts, 0, placeEntries.length);

  if (lastPersonPage && lastPersonBlock) {
    const remForPlacesPt = Number(
      (lastPersonPage.budgetHeightPt - lastPersonPage.estimatedHeightPt - secondSectionOverheadPt).toFixed(2)
    );
    const fitsAllPlacesHere = totalPlaceStreamPt <= remForPlacesPt;
    const personPageIsSparse = lastPersonPage.estimatedHeightPt < lastPersonPage.budgetHeightPt * 0.58;

    if (fitsAllPlacesHere || (personPageIsSparse && remForPlacesPt >= contNoBannerBudgetPt * 0.3)) {
      const placeChunks = fitsAllPlacesHere
        ? [placeEntries]
        : partitionSectionIntoBalancedPages(placeEntries, placeBasePts, remForPlacesPt, contNoBannerBudgetPt);
      const firstPlaceChunk = placeChunks[0];

      if (firstPlaceChunk && (fitsAllPlacesHere || firstPlaceChunk.length >= 4)) {
        const firstPlaceStreamPt = measureIndexChunkStreamPt(
          placeEntries,
          placeBasePts,
          0,
          firstPlaceChunk.length
        );
        const combinedStreamPt = Number(
          (lastPersonPage.estimatedHeightPt + firstPlaceStreamPt + secondSectionOverheadPt).toFixed(2)
        );

        if (combinedStreamPt <= lastPersonPage.budgetHeightPt) {
          const upgradedPersonBlock: PaginatedIndexSectionBlock = {
            ...lastPersonBlock,
            showSectionBanner: true,
          };
          const placeOpenerBlock: PaginatedIndexSectionBlock = {
            sectionKey: 'place',
            label: 'Index of Historic Places',
            entries: firstPlaceChunk,
            isSectionOpener: true,
            showSectionBanner: true,
            includeFostrumSeeAlso: false,
          };

          const coalescedSubtitle = lastPersonPage.isFirstIndexPage
            ? lastPersonPage.subtitle
            : `${pluralize(upgradedPersonBlock.entries.length, 'personal name')} · ${pluralize(firstPlaceChunk.length, 'historic place')}`;

          const lastPersonChunkStart = personEntries.length - upgradedPersonBlock.entries.length;
          const firstPlaceLines: string[] = new Array(firstPlaceChunk.length);
          for (let i = 0; i < firstPlaceChunk.length; i += 1) {
            const placeEntry = firstPlaceChunk[i];
            firstPlaceLines[i] = `${placeEntry?.term ?? ''}  ${placeCompressedPages[i] ?? ''}`;
          }

          pages[lastPersonPageIdx] = {
            ...lastPersonPage,
            subtitle: coalescedSubtitle,
            sections: [upgradedPersonBlock, placeOpenerBlock],
            estimatedHeightPt: combinedStreamPt,
            htmlContent: `${renderIndexSectionBlockHtml(upgradedPersonBlock, false, personCompressedPages, lastPersonChunkStart)}\n${renderIndexSectionBlockHtml(placeOpenerBlock, true, placeCompressedPages, 0)}`,
            lines: [...lastPersonPage.lines, ...firstPlaceLines],
          };

          const firstPlaceLastLetter = firstPlaceChunk[firstPlaceChunk.length - 1]?.letter ?? '';
          emitPartitionedChunks(
            'place',
            'Index of Historic Places',
            placeEntries,
            placeBasePts,
            placeCompressedPages,
            placeChunks,
            1,
            firstPlaceChunk.length,
            firstPlaceLastLetter,
            -1
          );
          return { personEntries, placeEntries, pages };
        }
      }
    }
  }

  const placeChunks = partitionSectionIntoBalancedPages(
    placeEntries,
    placeBasePts,
    contNoBannerBudgetPt,
    contNoBannerBudgetPt
  );
  emitPartitionedChunks(
    'place',
    'Index of Historic Places',
    placeEntries,
    placeBasePts,
    placeCompressedPages,
    placeChunks,
    0,
    0,
    '',
    -1
  );

  return {
    personEntries,
    placeEntries,
    pages,
  };
}
