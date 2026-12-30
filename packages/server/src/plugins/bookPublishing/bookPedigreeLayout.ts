import { escapeXml } from '@kinloom/core';
import type {
  AhnentafelConnector,
  AhnentafelPedigreeChart,
  AhnentafelSlot,
  BranchLegendEntry,
} from './bookDataModel.js';
import { typographize } from './bookTypography.js';
import { computeInsideGutterIn, POINTS_PER_INCH } from './geometry.js';
import type { BookTrimPresetId } from './types.js';

export type AhnentafelPlateLayout = 'single' | 'stacked-2up' | 'stacked-3up' | 'stacked-1plus2';

export interface AhnentafelPedigreePlate {
  readonly plateId: string;
  readonly layout: AhnentafelPlateLayout;
  readonly heading: string;
  readonly subtitle: string;
  readonly charts: readonly AhnentafelPedigreeChart[];
}

export interface PedigreeLayoutOptions {
  /** Defaults to 'us-letter-landscape' when omitted for backward compatibility. */
  readonly trimPreset?: BookTrimPresetId | undefined;
  /** Optional volume page count used to verify >= 6.0pt type across stepped gutters. */
  readonly interiorPageCount?: number | undefined;
}

export interface CompactPedigreeContour {
  readonly uByAhnentafel: ReadonlyMap<number, number>;
  /** Always 0 for non-empty charts after normalization. */
  readonly minU: number;
  /** Total vertical span in normalized card-row units. */
  readonly spanU: number;
  /** Normalized vertical coordinate of root slot (#1). */
  readonly rootU: number;
  /** Minimum |u_a - u_b| between distinct cards in the same column (>= 1.0, or Infinity). */
  readonly minSameColDeltaU: number;
}

const SERIF_FONT = "'Caladea', serif";
const MONO_FONT = "'DejaVu Sans Mono', monospace";

const INK_NAVY = '#1B2A4A';
const INK_DARK = '#162133';
const INK_MUTED = '#5A5349';
const INK_TERRACOTTA = '#8C4A32';
const GOLD = '#B08D57';
const PAPER = '#FCF9F2';
const PARCHMENT = '#F2ECE0';
const RULE = '#D5CCB9';

const DEFAULT_TRIM_PRESET: BookTrimPresetId = 'us-letter-landscape';

const SINGLE_PARENT_STEP_U = 0.38;
const SUBTREE_SEPARATION_U = 0.65;
const ROOT_SPLIT_BONUS_U = 0.12;

const DIVIDER_BAND_PT = 11;
const MIXED_PRIMARY_CONT_PENALTY = 100;
const SIBLING_CONT_BONUS = -30;
const COMPANION_PAIR_BONUS = -40;

interface PedigreeTrimProfile {
  readonly id: BookTrimPresetId;
  readonly isPortrait: boolean;
  readonly width: number;
  readonly trimWidthIn: number;
  readonly outerMarginIn: number;
  readonly minInnerMarginIn: number;
  readonly maxPlateH1Line: number;
  readonly maxPlateH2Line: number;
  readonly headingWrapChars: number;
  readonly targetMinMultiH: number;
  readonly minSinglePlateH: number;
  readonly forceTwoRowLegend: boolean;
  readonly twoRowLegendH: number;
  readonly oneRowLegendH: number;
  readonly minFontPt: number;
}

const PEDIGREE_TRIM_PROFILES: Readonly<Record<BookTrimPresetId, PedigreeTrimProfile>> = {
  'us-letter-landscape': {
    id: 'us-letter-landscape',
    isPortrait: false,
    width: 668,
    trimWidthIn: 11.0,
    outerMarginIn: 0.825,
    minInnerMarginIn: 0.875,
    maxPlateH1Line: 418,
    maxPlateH2Line: 396,
    headingWrapChars: 58,
    targetMinMultiH: 320,
    minSinglePlateH: 132,
    forceTwoRowLegend: false,
    twoRowLegendH: 28,
    oneRowLegendH: 20,
    minFontPt: 6.2,
  },
  'a4-landscape': {
    id: 'a4-landscape',
    isPortrait: false,
    width: 718,
    trimWidthIn: 11.69,
    outerMarginIn: 0.825,
    minInnerMarginIn: 0.875,
    maxPlateH1Line: 400,
    maxPlateH2Line: 380,
    headingWrapChars: 62,
    targetMinMultiH: 310,
    minSinglePlateH: 132,
    forceTwoRowLegend: false,
    twoRowLegendH: 28,
    oneRowLegendH: 20,
    minFontPt: 6.2,
  },
  'photo-10x8-landscape': {
    id: 'photo-10x8-landscape',
    isPortrait: false,
    width: 596,
    trimWidthIn: 10.0,
    outerMarginIn: 0.825,
    minInnerMarginIn: 0.875,
    maxPlateH1Line: 380,
    maxPlateH2Line: 360,
    headingWrapChars: 52,
    targetMinMultiH: 296,
    minSinglePlateH: 132,
    forceTwoRowLegend: false,
    twoRowLegendH: 28,
    oneRowLegendH: 20,
    minFontPt: 6.2,
  },
  'small-9x7-landscape': {
    id: 'small-9x7-landscape',
    isPortrait: false,
    width: 524,
    trimWidthIn: 9.0,
    outerMarginIn: 0.825,
    minInnerMarginIn: 0.875,
    maxPlateH1Line: 332,
    maxPlateH2Line: 312,
    headingWrapChars: 45,
    targetMinMultiH: 268,
    minSinglePlateH: 128,
    forceTwoRowLegend: true,
    twoRowLegendH: 28,
    oneRowLegendH: 20,
    minFontPt: 6.2,
  },
  'quarto-8.5x11': {
    id: 'quarto-8.5x11',
    isPortrait: true,
    width: 500,
    trimWidthIn: 8.5,
    outerMarginIn: 0.68,
    minInnerMarginIn: 0.875,
    maxPlateH1Line: 510,
    maxPlateH2Line: 494,
    headingWrapChars: 43,
    targetMinMultiH: 432,
    minSinglePlateH: 140,
    forceTwoRowLegend: true,
    twoRowLegendH: 30,
    oneRowLegendH: 20,
    minFontPt: 6.2,
  },
  'trade-6x9': {
    id: 'trade-6x9',
    isPortrait: true,
    width: 336,
    trimWidthIn: 6.0,
    outerMarginIn: 0.55,
    minInnerMarginIn: 0.65,
    maxPlateH1Line: 402,
    maxPlateH2Line: 390,
    headingWrapChars: 31,
    targetMinMultiH: 342,
    minSinglePlateH: 138,
    forceTwoRowLegend: true,
    twoRowLegendH: 32,
    oneRowLegendH: 20,
    minFontPt: 6.35,
  },
};

const GEN_COLUMN_LABELS_WIDE = [
  'GEN. I · SUBJECT',
  'GEN. II · PARENTS',
  'GEN. III · GRANDPARENTS',
  'GEN. IV · GREAT-GRANDPARENTS',
] as const;

const GEN_COLUMN_LABELS_MEDIUM = [
  'GEN. I · SUBJECT',
  'GEN. II · PARENTS',
  'GEN. III · GRANDPARENTS',
  'GEN. IV · GT.-GRANDPARENTS',
] as const;

const GEN_COLUMN_LABELS_COMPACT = [
  'I · SUBJECT',
  'II · PARENTS',
  'III · GRANDPARENTS',
  'IV · GT-GRANDPARENTS',
] as const;

function resolveTrimProfile(options?: PedigreeLayoutOptions): PedigreeTrimProfile {
  const presetId = options?.trimPreset ?? DEFAULT_TRIM_PRESET;
  const base = PEDIGREE_TRIM_PROFILES[presetId];
  const worstCasePages = options?.interiorPageCount ?? 650;
  const insideGutterIn = Math.max(base.minInnerMarginIn, computeInsideGutterIn(worstCasePages));
  const liveWidthPt = (base.trimWidthIn - insideGutterIn - base.outerMarginIn) * POINTS_PER_INCH;
  const cssScale = Math.min(1, liveWidthPt / base.width);
  const dynamicMinFontPt = Math.max(base.minFontPt, Math.ceil((6.04 / cssScale) * 20) / 20);
  if (dynamicMinFontPt === base.minFontPt) {
    return base;
  }
  return {
    ...base,
    minFontPt: dynamicMinFontPt,
  };
}

function effectiveMaxPlateHeight(heading: string, profile: PedigreeTrimProfile): number {
  return heading.length > profile.headingWrapChars ? profile.maxPlateH2Line : profile.maxPlateH1Line;
}

/**
 * Estimates final rendered character length after compiler token substitution
 * (`{{CHART_PG:Chart 2}}` -> `p. viii`, `{{PG:id}}` -> `p. 128`).
 */
function estimateDisplayText(rawText: string): string {
  return rawText
    .replace(/\{\{CHART_PG:[^}]+\}\}–\{\{CHART_PG:[^}]+\}\}/g, 'pp.\u00A0viii–xii')
    .replace(/\{\{CHART_PG:[^}]+\}\}/g, 'p.\u00A0viii')
    .replace(/\{\{PG:[^}]+\}\}/g, 'p.\u00A0128');
}

function estimateDisplayLength(rawText: string): number {
  return estimateDisplayText(rawText).length;
}

function truncateCleanly(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const cut = text.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.58) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;·:\s]+$/, '')}…`;
}

function formatBranchLegendLabel(rawLabel: string, maxChars = 24): string {
  const stripped = typographize(rawLabel)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*\([^)]*$/, '')
    .trim();
  const base = stripped || typographize(rawLabel).trim();
  if (base.length <= maxChars) {
    return base;
  }
  const cut = base.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s]+$/, '')}…`;
}

function wrapCardName(name: string, maxCharsSingle = 24, maxCharsLine = 26): readonly string[] {
  if (name.length <= maxCharsSingle) {
    return [name];
  }
  const words = name.split(/\s+/);
  if (words.length <= 1) {
    return [name.length > maxCharsLine ? `${name.slice(0, Math.max(1, maxCharsLine - 1))}…` : name];
  }
  let bestIdx = 1;
  let bestMaxLen = Number.POSITIVE_INFINITY;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const maxLen = Math.max(a.length, b.length);
    const diff = Math.abs(a.length - b.length);
    const bothFit = maxLen <= maxCharsLine;
    const prevFit = bestMaxLen <= maxCharsLine;
    if (
      (bothFit && !prevFit) ||
      (bothFit && prevFit && diff < bestDiff) ||
      (!bothFit && !prevFit && (maxLen < bestMaxLen || (maxLen === bestMaxLen && diff < bestDiff)))
    ) {
      bestMaxLen = maxLen;
      bestDiff = diff;
      bestIdx = i;
    }
  }
  const l1 = words.slice(0, bestIdx).join(' ');
  const l2 = words.slice(bestIdx).join(' ');
  return [truncateCleanly(l1, maxCharsLine), truncateCleanly(l2, maxCharsLine)];
}

/**
 * Compacts mini-header subtitles semantically on narrow `trade-6x9` and `stacked-1plus2` half-plates
 * so subtitles never slice mid-word (e.g. `"7 documented anc…"` -> `"4-Gen. Pedigree · 7 ancestors"`).
 */
function compactMiniHeaderSubtitle(rawSubtitle: string, maxChars: number): string {
  const spaced = rawSubtitle.replaceAll(' · ', ' \u00A0·\u00A0 ');
  if (spaced.length <= maxChars) {
    return spaced;
  }

  const tier2 = rawSubtitle
    .replace(/\bAncestor Pedigree\b/g, 'Pedigree')
    .replace(/\bdocumented ancestor\b/g, 'ancestor')
    .replace(/\bdocumented ancestors\b/g, 'ancestors')
    .replace(/\s*·\s*Generations\s+[IVXLC–-]+$/i, '')
    .replaceAll(' · ', ' \u00A0·\u00A0 ');
  if (tier2.length <= maxChars) {
    return tier2;
  }

  const wordToNum: Readonly<Record<string, string>> = {
    One: '1',
    Two: '2',
    Three: '3',
    Four: '4',
  };
  const tier3 = tier2
    .replace(/\b(One|Two|Three|Four)-Generation\b/g, (_m, w: string) => `${wordToNum[w] ?? w}-Gen.`)
    .replace(/\bContinuation\b/g, 'Cont.');
  if (tier3.length <= maxChars) {
    return tier3;
  }

  const tier4 = tier3.replace(/\b(\d-Gen\.)\s+(?:Pedigree|Cont\.)/g, '$1');
  if (tier4.length <= maxChars) {
    return tier4;
  }

  if (maxChars < 14) {
    return '';
  }
  return truncateCleanly(tier4, maxChars);
}

/**
 * Formats a Column-0 top callout (`← From Chart 1, #8 (...)` or `Biological Line → Chart 1B (...)`)
 * strictly inside `cardW` (1 or 2 centered lines) so it never crosses the Column 0->1 gutter
 * or collides with Column 1 Card `#2` or vertical elbow connectors.
 */
function layoutColumnZeroCalloutLines(rawText: string, maxCharsPerLine: number): readonly string[] {
  if (estimateDisplayLength(rawText) <= maxCharsPerLine) {
    return [rawText];
  }
  const shortSingle = rawText.replace(/\bChart\s+/g, 'Ch.\u00A0');
  if (estimateDisplayLength(shortSingle) <= maxCharsPerLine) {
    return [shortSingle];
  }

  const fitCalloutLine = (line: string): string => {
    if (estimateDisplayLength(line) <= maxCharsPerLine) {
      return line;
    }
    const compact = line.replace(/\bCharts\s+/g, 'Ch.\u00A0').replace(/\bChart\s+/g, 'Ch.\u00A0');
    if (estimateDisplayLength(compact) <= maxCharsPerLine) {
      return compact;
    }
    // Never slice inside an unresolved `{{CHART_PG:...}}` placeholder token
    if (compact.includes('{{')) {
      return compact;
    }
    return truncateCleanly(compact, maxCharsPerLine);
  };

  const dotIdx = rawText.indexOf(' · ');
  if (dotIdx > 0) {
    return [
      fitCalloutLine(rawText.slice(0, dotIdx).trim()),
      fitCalloutLine(rawText.slice(dotIdx + 3).trim()),
    ];
  }

  const arrowIdx = rawText.indexOf(' → ');
  if (arrowIdx > 0) {
    return [
      fitCalloutLine(`${rawText.slice(0, arrowIdx).trim()} →`),
      fitCalloutLine(rawText.slice(arrowIdx + 3).trim()),
    ];
  }

  const parenIdx = rawText.indexOf(' ({{CHART_PG:');
  if (parenIdx > 0) {
    return [
      fitCalloutLine(rawText.slice(0, parenIdx).trim()),
      fitCalloutLine(rawText.slice(parenIdx + 1).trim()),
    ];
  }

  const plainParenIdx = rawText.lastIndexOf(' (');
  if (plainParenIdx > 0) {
    return [
      fitCalloutLine(rawText.slice(0, plainParenIdx).trim()),
      fitCalloutLine(rawText.slice(plainParenIdx + 1).trim()),
    ];
  }

  return [fitCalloutLine(rawText)];
}

/**
 * Formats a Column-0 spouse cross-reference (`m. Name · Chart 2 (...)`) strictly inside `maxW`
 * (1 or 2 flush-left italic lines) so it never crosses vertical connector stems or `#3`.
 */
function layoutColumnZeroSpouseLines(rawSpouse: string, maxCharsPerLine: number): readonly string[] {
  const clean = rawSpouse.replaceAll(' · ', ' \u00A0·\u00A0 ');
  if (estimateDisplayLength(clean) <= maxCharsPerLine) {
    return [clean];
  }

  const abbreviateMiddleNames = (spousePart: string): string => {
    if (spousePart.length <= maxCharsPerLine) {
      return spousePart;
    }
    const prefixMatch = /^(m\.\s+)(.+)$/.exec(spousePart);
    const prefix = prefixMatch ? (prefixMatch[1] ?? '') : '';
    const nameBody = prefixMatch ? (prefixMatch[2] ?? spousePart) : spousePart;
    const tokens = nameBody.trim().split(/\s+/);
    if (tokens.length >= 3) {
      const first = tokens[0] ?? '';
      const last = tokens[tokens.length - 1] ?? '';
      const mids = tokens
        .slice(1, -1)
        .map((t) => `${t.charAt(0)}.`)
        .join(' ');
      const abbr = `${prefix}${first} ${mids} ${last}`;
      if (abbr.length <= maxCharsPerLine) {
        return abbr;
      }
      const firstLast = `${prefix}${first} ${last}`;
      if (firstLast.length <= maxCharsPerLine) {
        return firstLast;
      }
    }
    return truncateCleanly(spousePart, maxCharsPerLine);
  };

  const dotIdx = rawSpouse.indexOf(' · ');
  if (dotIdx > 0) {
    const left = abbreviateMiddleNames(rawSpouse.slice(0, dotIdx).trim());
    let right = rawSpouse.slice(dotIdx + 3).trim();
    if (estimateDisplayLength(right) > maxCharsPerLine) {
      right = right.replace(/\bCharts\s+/g, 'Ch.\u00A0').replace(/\bChart\s+/g, 'Ch.\u00A0');
    }
    if (!right.includes('{{') && estimateDisplayLength(right) > maxCharsPerLine) {
      right = truncateCleanly(right, maxCharsPerLine);
    }
    return [left, right];
  }

  return [abbreviateMiddleNames(rawSpouse.trim())];
}

interface SubtreeContourResult {
  readonly positions: Map<number, number>;
  readonly colBounds: Map<number, { min: number; max: number }>;
  readonly minU: number;
  readonly maxU: number;
  readonly rootU: number;
}

/**
 * Computes a subtree-compact vertical coordinate assignment for an Ahnentafel pedigree chart.
 * Collapses unpopulated binary quadrants while guaranteeing:
 * 1. `minSameColDeltaU >= 1.0` across all cards sharing a generation column (zero card overlap).
 * 2. `>= 0.65` row-unit vertical separation between every paternal (`2n`) and maternal (`2n + 1`)
 *    subtree across all columns (zero orthogonal connector crossings).
 */
export function computeCompactPedigreeContour(chart: AhnentafelPedigreeChart): CompactPedigreeContour {
  if (chart.slots.length === 0) {
    return {
      uByAhnentafel: new Map(),
      minU: 0,
      spanU: 0,
      rootU: 0,
      minSameColDeltaU: Number.POSITIVE_INFINITY,
    };
  }

  const slotByNum = new Map<number, AhnentafelSlot>();
  let maxAhn = 1;
  for (const slot of chart.slots) {
    slotByNum.set(slot.ahnentafelNum, slot);
    if (slot.ahnentafelNum > maxAhn) {
      maxAhn = slot.ahnentafelNum;
    }
  }

  const subtreeHasAnyCache = new Map<number, boolean>();
  const hasAnyInSubtree = (ahnNum: number): boolean => {
    if (ahnNum > maxAhn) {
      return false;
    }
    const cached = subtreeHasAnyCache.get(ahnNum);
    if (cached !== undefined) {
      return cached;
    }
    const present = slotByNum.has(ahnNum) || hasAnyInSubtree(ahnNum * 2) || hasAnyInSubtree(ahnNum * 2 + 1);
    subtreeHasAnyCache.set(ahnNum, present);
    return present;
  };

  const mergeColPoint = (bounds: Map<number, { min: number; max: number }>, col: number, u: number): void => {
    const prev = bounds.get(col);
    if (prev) {
      bounds.set(col, { min: Math.min(prev.min, u), max: Math.max(prev.max, u) });
    } else {
      bounds.set(col, { min: u, max: u });
    }
  };

  const solveSubtree = (ahnNum: number): SubtreeContourResult => {
    const slot = slotByNum.get(ahnNum);
    const hasUpper = hasAnyInSubtree(ahnNum * 2);
    const hasLower = hasAnyInSubtree(ahnNum * 2 + 1);

    if (!hasUpper && !hasLower) {
      const positions = new Map<number, number>();
      const colBounds = new Map<number, { min: number; max: number }>();
      if (slot) {
        positions.set(ahnNum, 0);
        colBounds.set(slot.col, { min: 0, max: 0 });
      }
      return { positions, colBounds, minU: 0, maxU: 0, rootU: 0 };
    }

    if (hasUpper && !hasLower) {
      const upper = solveSubtree(ahnNum * 2);
      const rootU = upper.rootU + SINGLE_PARENT_STEP_U;
      const positions = new Map(upper.positions);
      const colBounds = new Map(upper.colBounds);
      let minU = upper.minU;
      let maxU = upper.maxU;
      if (slot) {
        positions.set(ahnNum, rootU);
        mergeColPoint(colBounds, slot.col, rootU);
        minU = Math.min(minU, rootU);
        maxU = Math.max(maxU, rootU);
      }
      return { positions, colBounds, minU, maxU, rootU };
    }

    if (!hasUpper && hasLower) {
      const lower = solveSubtree(ahnNum * 2 + 1);
      const rootU = lower.rootU - SINGLE_PARENT_STEP_U;
      const positions = new Map(lower.positions);
      const colBounds = new Map(lower.colBounds);
      let minU = lower.minU;
      let maxU = lower.maxU;
      if (slot) {
        positions.set(ahnNum, rootU);
        mergeColPoint(colBounds, slot.col, rootU);
        minU = Math.min(minU, rootU);
        maxU = Math.max(maxU, rootU);
      }
      return { positions, colBounds, minU, maxU, rootU };
    }

    const upper = solveSubtree(ahnNum * 2);
    const lower = solveSubtree(ahnNum * 2 + 1);

    let perColShift = Number.NEGATIVE_INFINITY;
    for (const [col, uBound] of upper.colBounds) {
      const lBound = lower.colBounds.get(col);
      if (lBound) {
        perColShift = Math.max(perColShift, uBound.max - lBound.min + 1.0);
      }
    }

    const minSubtreeGap = SUBTREE_SEPARATION_U + (ahnNum === 1 ? ROOT_SPLIT_BONUS_U : 0);
    const subtreeShift = upper.maxU - lower.minU + minSubtreeGap;
    const shift = Math.max(perColShift, subtreeShift);

    const positions = new Map(upper.positions);
    for (const [k, v] of lower.positions) {
      positions.set(k, v + shift);
    }

    const colBounds = new Map<number, { min: number; max: number }>();
    for (const [col, b] of upper.colBounds) {
      colBounds.set(col, { min: b.min, max: b.max });
    }
    for (const [col, b] of lower.colBounds) {
      const shiftedMin = b.min + shift;
      const shiftedMax = b.max + shift;
      const prev = colBounds.get(col);
      if (prev) {
        colBounds.set(col, {
          min: Math.min(prev.min, shiftedMin),
          max: Math.max(prev.max, shiftedMax),
        });
      } else {
        colBounds.set(col, { min: shiftedMin, max: shiftedMax });
      }
    }

    const rootU = 0.5 * (upper.rootU + (lower.rootU + shift));
    let minU = Math.min(upper.minU, lower.minU + shift);
    let maxU = Math.max(upper.maxU, lower.maxU + shift);
    if (slot) {
      positions.set(ahnNum, rootU);
      mergeColPoint(colBounds, slot.col, rootU);
      minU = Math.min(minU, rootU);
      maxU = Math.max(maxU, rootU);
    }

    return { positions, colBounds, minU, maxU, rootU };
  };

  const solved = solveSubtree(1);
  let fallbackCursor = solved.maxU;
  for (const slot of chart.slots) {
    if (!solved.positions.has(slot.ahnentafelNum)) {
      fallbackCursor += 1.0;
      solved.positions.set(slot.ahnentafelNum, fallbackCursor);
    }
  }

  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;
  for (const slot of chart.slots) {
    const u = solved.positions.get(slot.ahnentafelNum) ?? 0;
    if (u < rawMin) rawMin = u;
    if (u > rawMax) rawMax = u;
  }

  const normalized = new Map<number, number>();
  for (const slot of chart.slots) {
    const rawU = solved.positions.get(slot.ahnentafelNum) ?? rawMin;
    normalized.set(slot.ahnentafelNum, Math.round((rawU - rawMin) * 1_000_000) / 1_000_000);
  }

  let minSameColDeltaU = Number.POSITIVE_INFINITY;
  for (let i = 0; i < chart.slots.length; i += 1) {
    const a = chart.slots[i];
    if (!a) continue;
    const ua = normalized.get(a.ahnentafelNum) ?? 0;
    for (let j = i + 1; j < chart.slots.length; j += 1) {
      const b = chart.slots[j];
      if (!b || a.col !== b.col) continue;
      const rawDelta = Math.abs(ua - (normalized.get(b.ahnentafelNum) ?? 0));
      const dU = Math.abs(rawDelta - 1.0) < 1e-6 ? 1.0 : Math.round(rawDelta * 1_000_000) / 1_000_000;
      if (dU > 0 && dU < minSameColDeltaU) {
        minSameColDeltaU = dU;
      }
    }
  }

  const spanU = Number.isFinite(rawMin)
    ? Math.max(0, Math.round((rawMax - rawMin) * 1_000_000) / 1_000_000)
    : 0;
  const rootSlot = chart.slots.find((s) => s.col === 0) ?? chart.slots[0];
  const rootU = rootSlot ? (normalized.get(rootSlot.ahnentafelNum) ?? 0) : 0;

  return {
    uByAhnentafel: normalized,
    minU: 0,
    spanU,
    rootU,
    minSameColDeltaU,
  };
}

function isCompanionChart(chart: AhnentafelPedigreeChart): boolean {
  return Boolean(
    chart.backRef?.includes('Adoptive Line') ||
      chart.backRef?.includes('Biological Line') ||
      chart.backRef?.includes('Line ·')
  );
}

function isContinuationChart(chart: AhnentafelPedigreeChart): boolean {
  return Boolean(chart.parentChartCode) && !isCompanionChart(chart);
}

function isDegenerateStubChart(chart: AhnentafelPedigreeChart): boolean {
  return chart.slots.length <= 1 && chart.connectors.length === 0;
}

function sanitizeChartAgainstPrunedCodes(
  chart: AhnentafelPedigreeChart,
  prunedCodes: ReadonlySet<string>
): AhnentafelPedigreeChart {
  if (prunedCodes.size === 0) {
    return chart;
  }
  let compiledPrunedPatterns: ReadonlyArray<{ readonly code: string; readonly re: RegExp }> | null = null;
  let changed = false;
  const nextSlots = chart.slots.map((slot) => {
    let nextSlot = slot;
    if (slot.continuationChartCode && prunedCodes.has(slot.continuationChartCode)) {
      changed = true;
      const { continuationChartCode: _droppedCont, ...rest } = nextSlot;
      nextSlot = rest;
    }
    if (nextSlot.spouseChartRef) {
      if (compiledPrunedPatterns === null) {
        compiledPrunedPatterns = [...prunedCodes].map((code) => {
          const escapedCode = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return {
            code,
            re: new RegExp(`\\s*·\\s*${escapedCode}\\s*\\(\\{\\{CHART_PG:${escapedCode}\\}\\}\\)`, 'g'),
          };
        });
      }
      let cleanedSpouseRef = nextSlot.spouseChartRef;
      for (const pat of compiledPrunedPatterns) {
        if (cleanedSpouseRef.includes(pat.code)) {
          cleanedSpouseRef = cleanedSpouseRef.replace(pat.re, '');
        }
      }
      if (cleanedSpouseRef !== nextSlot.spouseChartRef) {
        changed = true;
        nextSlot = { ...nextSlot, spouseChartRef: cleanedSpouseRef };
      }
    }
    return nextSlot;
  });
  return changed ? { ...chart, slots: nextSlots } : chart;
}

function computeChartRegionDemand(
  chart: AhnentafelPedigreeChart,
  contour: CompactPedigreeContour,
  profile: PedigreeTrimProfile,
  showMiniHeader: boolean,
  mode: 'min' | 'ideal',
  layoutHint: AhnentafelPlateLayout
): number {
  const miniHeaderH = showMiniHeader ? 15 : 0;
  const colHeaderH = 13;
  const regionPad = mode === 'min' ? 5.5 : showMiniHeader ? 12 : 16;

  const minCardH = layoutHint === 'stacked-3up' ? 36 : profile.isPortrait ? (showMiniHeader ? 37 : 42) : 36;
  const idealCardH = profile.isPortrait ? (showMiniHeader ? 45 : 50) : showMiniHeader ? 42 : 52;
  const cardH = mode === 'min' ? minCardH : idealCardH;
  const gap =
    mode === 'min'
      ? layoutHint === 'stacked-3up'
        ? 3.8
        : 4.2
      : showMiniHeader
        ? profile.isPortrait
          ? 7.5
          : 6.0
        : 8.5;
  const pitch = cardH + gap;

  const rootSlot = chart.slots.find((s) => s.col === 0);
  const hasTopCallout = Boolean(rootSlot && (chart.backRef || rootSlot.companionChartRef));
  const hasBottomSpouse = Boolean(rootSlot?.spouseChartRef);

  const extraHead = hasTopCallout ? Math.max(0, 19.5 - contour.rootU * pitch) : 0;
  const extraFoot = hasBottomSpouse
    ? Math.max(0, 14.5 - Math.max(0, contour.spanU - contour.rootU) * pitch)
    : 0;

  return miniHeaderH + colHeaderH + regionPad + cardH + contour.spanU * pitch + extraHead + extraFoot;
}

function formatCodeList(codes: readonly string[]): string {
  if (codes.length <= 1) {
    return codes[0] ?? '';
  }
  if (codes.length === 2) {
    return `${codes[0]} & ${codes[1]}`;
  }
  return `${codes.slice(0, -1).join(', ')} & ${codes[codes.length - 1]}`;
}

function extractChartRootName(chart: AhnentafelPedigreeChart): string {
  const stripped = chart.title.replace(/^Chart\s+\S+:\s*/i, '').trim();
  if (stripped && stripped !== chart.title) {
    return stripped;
  }
  const rootSlot = chart.slots.find((s) => s.col === 0) ?? chart.slots[0];
  return rootSlot?.name ?? chart.title;
}

function countDistinctDocumentedAncestors(charts: readonly AhnentafelPedigreeChart[]): number {
  const distinctPersonIds = new Set<string>();
  let redactedSlots = 0;
  for (const chart of charts) {
    for (const slot of chart.slots) {
      if (slot.personId) {
        distinctPersonIds.add(slot.personId);
      } else {
        redactedSlots += 1;
      }
    }
  }
  return distinctPersonIds.size + redactedSlots;
}

function buildPlateMetadata(
  slice: readonly AhnentafelPedigreeChart[],
  layout: AhnentafelPlateLayout
): { readonly plateId: string; readonly heading: string; readonly subtitle: string } {
  const first = slice[0];
  if (layout === 'single' || slice.length === 1) {
    return {
      plateId: first?.chartId ?? 'pedigree-plate',
      heading: `Ancestor Pedigree — ${first?.title ?? ''}`,
      subtitle: first?.subtitle ?? '',
    };
  }

  const plateId = slice.map((c) => c.chartId).join('-');
  const codes = slice.map((c) => c.chartCode.replace(/^Chart\s+/i, '').trim());
  const codeList = formatCodeList(codes);
  const countWord = slice.length === 2 ? 'two' : 'three';
  const allContinuations = slice.every(isContinuationChart);

  if (allContinuations) {
    const totalAnc = slice.reduce((sum, c) => sum + c.slots.length, 0);
    return {
      plateId,
      heading: `Ancestor Pedigree — Continuation Charts ${codeList}`,
      subtitle: `Extended Ancestral Branches · ${totalAnc} documented ancestors across ${countWord} continuation lines`,
    };
  }

  const second = slice[1];
  const isCompanionPair =
    slice.length === 2 &&
    Boolean(first && second && first.rootPersonId === second.rootPersonId && isCompanionChart(second));

  const uniqueAnc = countDistinctDocumentedAncestors(slice);
  const ancWord = uniqueAnc === 1 ? 'ancestor' : 'ancestors';

  if (isCompanionPair && first) {
    const rootName = extractChartRootName(first);
    return {
      plateId,
      heading: `Ancestor Pedigree — Charts ${codeList}: ${rootName}`,
      subtitle: `Adoptive & Biological Lineages · ${uniqueAnc} documented ${ancWord}`,
    };
  }

  const allPrimaryOrCompanion = slice.every((c) => !isContinuationChart(c));
  if (allPrimaryOrCompanion) {
    return {
      plateId,
      heading: `Ancestor Pedigree — Charts ${codeList}`,
      subtitle: `Primary Ancestral Lineages · ${uniqueAnc} documented ${ancWord} across ${countWord} focal lines`,
    };
  }

  const primaryRootName = first ? extractChartRootName(first) : 'Primary Lineage';
  return {
    plateId,
    heading: `Ancestor Pedigree — Charts ${codeList}`,
    subtitle: `${primaryRootName} & Extended Ancestral Branches · ${uniqueAnc} documented ${ancWord} across ${countWord} charts`,
  };
}

function estimatePlateLegendHeight(
  charts: readonly AhnentafelPedigreeChart[],
  profile: PedigreeTrimProfile
): number {
  if (profile.forceTwoRowLegend || profile.width <= 530) {
    return profile.twoRowLegendH;
  }
  const usedColors = new Set<string>();
  for (const ch of charts) {
    for (const s of ch.slots) {
      if (!s.isRedactedLiving) {
        usedColors.add(s.branchColor.toLowerCase());
      }
    }
  }
  return usedColors.size >= 4 && profile.width < 640 ? profile.twoRowLegendH : profile.oneRowLegendH;
}

function computeGroupAffinityScore(slice: readonly AhnentafelPedigreeChart[]): number {
  if (slice.length <= 1) {
    return 0;
  }
  let score = 0;
  const hasPrimary = slice.some((c) => !isContinuationChart(c));
  const hasContinuation = slice.some(isContinuationChart);
  if (hasPrimary && hasContinuation) {
    score += MIXED_PRIMARY_CONT_PENALTY;
  }

  for (let i = 0; i < slice.length - 1; i += 1) {
    const a = slice[i];
    const b = slice[i + 1];
    if (!a || !b) continue;
    if (a.rootPersonId === b.rootPersonId && isCompanionChart(b)) {
      score += COMPANION_PAIR_BONUS;
    } else if (
      isContinuationChart(a) &&
      isContinuationChart(b) &&
      a.parentChartCode &&
      a.parentChartCode === b.parentChartCode
    ) {
      score += SIBLING_CONT_BONUS;
    }
  }
  return score;
}

interface CandidateTransition {
  readonly nextIndex: number;
  readonly plate: AhnentafelPedigreePlate;
  readonly demandRatio: number;
  readonly affinityCost: number;
}

/**
 * Packs Ahnentafel pedigree charts into trim-adaptive archival plates using exact
 * minimum-plate Dynamic Programming with genealogical affinity tie-breaking:
 * 1. Prunes degenerate 1-slot 0-connector stub charts (`slots.length <= 1 && connectors.length === 0`).
 * 2. Minimizes total physical pedigree pages first (`single`, `stacked-2up`, Portrait `stacked-3up`,
 *    and Landscape `stacked-1plus2`).
 * 3. Breaks equal-plate-count ties by preserving primary/continuation hierarchy and keeping sibling
 *    continuations or adoptive/biological companion charts together.
 */
export function packPedigreeChartsIntoPlates(
  charts: readonly AhnentafelPedigreeChart[],
  options?: PedigreeLayoutOptions
): readonly AhnentafelPedigreePlate[] {
  if (charts.length === 0) {
    return [];
  }

  const prunedCodes = new Set<string>();
  const keptRaw: AhnentafelPedigreeChart[] = [];
  for (const ch of charts) {
    if (isDegenerateStubChart(ch)) {
      prunedCodes.add(ch.chartCode);
    } else {
      keptRaw.push(ch);
    }
  }
  if (keptRaw.length === 0) {
    return [];
  }

  const activeCharts = keptRaw.map((ch) => sanitizeChartAgainstPrunedCodes(ch, prunedCodes));
  const profile = resolveTrimProfile(options);
  const contours = activeCharts.map((ch) => computeCompactPedigreeContour(ch));
  const n = activeCharts.length;

  const evaluateCandidate = (
    startIdx: number,
    count: 1 | 2 | 3,
    layout: AhnentafelPlateLayout
  ): CandidateTransition | null => {
    if (startIdx + count > n) {
      return null;
    }
    const slice = activeCharts.slice(startIdx, startIdx + count);
    const sliceContours = contours.slice(startIdx, startIdx + count);
    const c0 = slice[0];
    const k0 = sliceContours[0];
    if (!c0 || !k0) {
      return null;
    }

    const meta = buildPlateMetadata(slice, layout);
    const legendH = estimatePlateLegendHeight(slice, profile);
    const maxPlateH = effectiveMaxPlateHeight(meta.heading, profile);
    const maxBodyH = maxPlateH - legendH;

    let minBodyDemand = 0;
    if (layout === 'single') {
      minBodyDemand = computeChartRegionDemand(c0, k0, profile, false, 'min', 'single');
    } else if (layout === 'stacked-2up') {
      const c1 = slice[1];
      const k1 = sliceContours[1];
      if (!c1 || !k1) return null;
      if (!profile.isPortrait && (k0.spanU + k1.spanU > 3.8 || c0.slots.length + c1.slots.length > 10)) {
        return null;
      }
      minBodyDemand =
        computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-2up') +
        DIVIDER_BAND_PT +
        computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-2up');
    } else if (layout === 'stacked-3up') {
      if (!profile.isPortrait) return null;
      const c1 = slice[1];
      const c2 = slice[2];
      const k1 = sliceContours[1];
      const k2 = sliceContours[2];
      if (!c1 || !c2 || !k1 || !k2) return null;
      minBodyDemand =
        computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-3up') +
        computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-3up') +
        computeChartRegionDemand(c2, k2, profile, true, 'min', 'stacked-3up') +
        2 * DIVIDER_BAND_PT;
      if (minBodyDemand > maxBodyH) {
        return null;
      }
    } else if (layout === 'stacked-1plus2') {
      if (profile.isPortrait) return null;
      const c1 = slice[1];
      const c2 = slice[2];
      const k1 = sliceContours[1];
      const k2 = sliceContours[2];
      if (!c1 || !c2 || !k1 || !k2) return null;
      if (c1.maxDepth > 2 || c2.maxDepth > 2 || c1.slots.length > 4 || c2.slots.length > 4) {
        return null;
      }
      const topH = computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-1plus2');
      const botLeftH = computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-1plus2');
      const botRightH = computeChartRegionDemand(c2, k2, profile, true, 'min', 'stacked-1plus2');
      minBodyDemand = topH + DIVIDER_BAND_PT + Math.max(botLeftH, botRightH);
      if (minBodyDemand > maxBodyH) {
        return null;
      }
    }

    if (layout !== 'single' && minBodyDemand > maxBodyH) {
      return null;
    }

    return {
      nextIndex: startIdx + count,
      plate: {
        plateId: meta.plateId,
        layout,
        heading: meta.heading,
        subtitle: meta.subtitle,
        charts: slice,
      },
      demandRatio: Math.min(1.2, minBodyDemand / Math.max(1, maxBodyH)),
      affinityCost: computeGroupAffinityScore(slice),
    };
  };

  interface DpState {
    readonly plateCount: number;
    readonly sumRatio: number;
    readonly sumRatioSq: number;
    readonly affinitySum: number;
    readonly secondaryCost: number;
    readonly plate: AhnentafelPedigreePlate | null;
    readonly nextIndex: number;
  }

  const dp: Array<DpState | undefined> = Array.from({ length: n + 1 }, () => undefined);
  dp[n] = {
    plateCount: 0,
    sumRatio: 0,
    sumRatioSq: 0,
    affinitySum: 0,
    secondaryCost: 0,
    plate: null,
    nextIndex: n,
  };

  for (let i = n - 1; i >= 0; i -= 1) {
    const candidates: CandidateTransition[] = [];
    const singleCand = evaluateCandidate(i, 1, 'single');
    if (singleCand) candidates.push(singleCand);
    const twoUpCand = evaluateCandidate(i, 2, 'stacked-2up');
    if (twoUpCand) candidates.push(twoUpCand);
    if (profile.isPortrait) {
      const threeUpCand = evaluateCandidate(i, 3, 'stacked-3up');
      if (threeUpCand) candidates.push(threeUpCand);
    } else {
      const onePlusTwoCand = evaluateCandidate(i, 3, 'stacked-1plus2');
      if (onePlusTwoCand) candidates.push(onePlusTwoCand);
    }

    let best: DpState | undefined;
    for (const cand of candidates) {
      const tail = dp[cand.nextIndex];
      if (!tail) continue;
      const plateCount = 1 + tail.plateCount;
      const sumRatio = cand.demandRatio + tail.sumRatio;
      const sumRatioSq = cand.demandRatio * cand.demandRatio + tail.sumRatioSq;
      const variancePenalty = Math.max(0, sumRatioSq - (sumRatio * sumRatio) / plateCount) * 20;
      const affinitySum = cand.affinityCost + tail.affinitySum;
      const secondaryCost = affinitySum + variancePenalty;

      if (
        !best ||
        plateCount < best.plateCount ||
        (plateCount === best.plateCount && secondaryCost < best.secondaryCost - 1e-6)
      ) {
        best = {
          plateCount,
          sumRatio,
          sumRatioSq,
          affinitySum,
          secondaryCost,
          plate: cand.plate,
          nextIndex: cand.nextIndex,
        };
      }
    }
    dp[i] = best;
  }

  const result: AhnentafelPedigreePlate[] = [];
  let cursor = 0;
  let state = dp[cursor];
  while (cursor < n && state?.plate) {
    result.push(state.plate);
    cursor = state.nextIndex;
    state = dp[cursor];
  }
  return result;
}

interface ChartRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly showMiniHeader: boolean;
}

function renderChartIntoRegion(
  chart: AhnentafelPedigreeChart,
  contour: CompactPedigreeContour,
  region: ChartRegion,
  profile: PedigreeTrimProfile,
  samePageChartCodes?: ReadonlySet<string>
): string {
  const depth = chart.maxDepth;
  const fs = (pt: number): string => Math.max(profile.minFontPt, pt).toFixed(2).replace(/0$/, '');

  const miniHeaderH = region.showMiniHeader ? 15.5 : 0;
  const colHeaderH = 13;
  const topRegionPad = 3.8;
  const bottomRegionPad = 3.8;
  const contentTop = region.y + miniHeaderH + colHeaderH + topRegionPad;
  const contentBottom = region.y + region.h - bottomRegionPad;
  const availH = Math.max(44, contentBottom - contentTop);

  const slotMap = new Map<number, AhnentafelSlot>(chart.slots.map((s) => [s.ahnentafelNum, s]));

  // Per-column-gap adoptive widening: widen ONLY gaps that actually carry an adoptive badge
  const adoptiveGapCols = new Set<number>();
  for (const conn of chart.connectors) {
    if (conn.kind === 'adoptive') {
      const child = slotMap.get(conn.childAhnentafel);
      if (child) {
        adoptiveGapCols.add(child.col);
      }
    }
  }

  const isCompactRegion = region.w <= 360;
  const isMediumRegion = !isCompactRegion && region.w <= 530;
  const baseGutterW = isCompactRegion
    ? depth === 4
      ? 11
      : 16
    : isMediumRegion
      ? depth === 4
        ? 17
        : 22
      : depth === 4
        ? 19
        : depth === 3
          ? 24
          : 26;
  const adoptiveGutterW = isCompactRegion ? 27 : depth === 4 ? 35 : 37;

  const gapWidths: number[] = [];
  let totalGuttersW = 0;
  for (let col = 0; col < depth - 1; col += 1) {
    const gw = adoptiveGapCols.has(col) ? adoptiveGutterW : baseGutterW;
    gapWidths.push(gw);
    totalGuttersW += gw;
  }

  const cardW = depth <= 1 ? region.w : (region.w - totalGuttersW) / depth;
  const colOffsets: number[] = [0];
  for (let col = 0; col < depth - 1; col += 1) {
    const prev = colOffsets[col] ?? 0;
    const gw = gapWidths[col] ?? baseGutterW;
    colOffsets.push(prev + cardW + gw);
  }
  const colXOf = (col: number): number => region.x + (colOffsets[col] ?? 0);

  const stripSamePageBackPointerFolio = (raw: string): string => {
    if (!raw || !samePageChartCodes || samePageChartCodes.size === 0) return raw;
    let cleaned = raw.replace(/\s*\(\{\{CHART_PG:([^}]+)\}\}\)/g, (full, code: string) =>
      samePageChartCodes.has(code.trim()) ? '' : full
    );
    if (chart.parentChartCode && samePageChartCodes.has(chart.parentChartCode)) {
      cleaned = cleaned.replace(/\s*\(p\.\s*[0-9ivxlcdm]+\)/gi, '');
    }
    return cleaned.replace(/\s{2,}/g, ' ').trim();
  };

  const rootSlot = chart.slots.find((s) => s.col === 0);
  const rawRootCallout = stripSamePageBackPointerFolio(
    rootSlot ? (chart.backRef ?? rootSlot.companionChartRef ?? '') : ''
  );
  const calloutBoxW = depth >= 2 ? cardW : Math.min(region.w, Math.max(cardW, 180));
  const calloutFontPt = Math.max(profile.minFontPt, 6.2);
  const useSerifCallout = cardW < 100;
  const calloutCharW = useSerifCallout ? calloutFontPt * 0.46 : calloutFontPt * 0.59;
  const maxCalloutCharsPerLine = Math.max(12, Math.floor((calloutBoxW - 6.0) / calloutCharW));
  const rootCalloutLines = rawRootCallout
    ? layoutColumnZeroCalloutLines(rawRootCallout, maxCalloutCharsPerLine)
    : [];
  const topCalloutReserve = rootCalloutLines.length >= 2 ? 23.8 : rootCalloutLines.length === 1 ? 17.8 : 0;

  const rawRootSpouse = rootSlot?.spouseChartRef ?? '';
  const spouseMaxW = depth >= 2 ? cardW - 1.0 : region.w - 4.0;
  const spouseFontPt = Math.max(profile.minFontPt, 6.45);
  const maxSpouseCharsPerLine = Math.max(15, Math.floor(spouseMaxW / (spouseFontPt * 0.47)));
  const rootSpouseLines = rawRootSpouse
    ? layoutColumnZeroSpouseLines(rawRootSpouse, maxSpouseCharsPerLine)
    : [];
  const bottomSpouseReserve = rootSpouseLines.length >= 2 ? 19.6 : rootSpouseLines.length === 1 ? 13.2 : 0;

  const measureVerticalBounds = (
    cH: number,
    p: number
  ): { readonly minTop: number; readonly maxBot: number; readonly extent: number } => {
    let minTop = Number.POSITIVE_INFINITY;
    let maxBot = Number.NEGATIVE_INFINITY;
    for (const slot of chart.slots) {
      const u = contour.uByAhnentafel.get(slot.ahnentafelNum) ?? 0;
      const cy = u * p;
      const slotTop = cy - cH / 2 - (slot.col === 0 ? topCalloutReserve : 0);
      const slotBot = cy + cH / 2 + (slot.col === 0 ? bottomSpouseReserve : 0);
      if (slotTop < minTop) minTop = slotTop;
      if (slotBot > maxBot) maxBot = slotBot;
    }
    if (!Number.isFinite(minTop)) {
      return { minTop: 0, maxBot: cH, extent: cH };
    }
    return { minTop, maxBot, extent: maxBot - minTop };
  };

  const approxHead = topCalloutReserve > 0 ? Math.max(0, topCalloutReserve - contour.rootU * 40) : 0;
  const approxFoot =
    bottomSpouseReserve > 0
      ? Math.max(0, bottomSpouseReserve - Math.max(0, contour.spanU - contour.rootU) * 40)
      : 0;
  const usableH = Math.max(36, availH - approxHead - approxFoot);

  let cardH = 46;
  let pitch = 52;
  const maxCardCap =
    profile.width <= 380
      ? 46
      : region.showMiniHeader
        ? profile.isPortrait
          ? 49
          : 47
        : profile.isPortrait
          ? 51
          : 53;

  if (Number.isFinite(contour.minSameColDeltaU)) {
    const gap = availH >= 200 ? 4.8 : 3.8;
    const ratio = contour.spanU / contour.minSameColDeltaU;
    const maxCardH = Math.floor((usableH - ratio * gap) / (1 + ratio));
    // Preserve >= 35pt standard cards whenever feasible, stepping down to >= 28pt only on dense
    // 8-row compact landscape frames (e.g. 15-slot 9x7) so #15 never overflows into the footer legend.
    const standardFloorExtent = 35 + ratio * (35 + 3.4);
    const minCardFloor = standardFloorExtent <= usableH + 0.2 ? 35 : 28;
    cardH = Math.max(minCardFloor, Math.min(maxCardCap, maxCardH));
    const effMinGap = cardH < 34 ? 3.2 : gap;
    const minPitch = (cardH + effMinGap) / contour.minSameColDeltaU;
    const maxPitch = contour.spanU > 0 ? Math.max(minPitch, (usableH - cardH) / contour.spanU) : minPitch;
    const idealPitch = cardH + (region.showMiniHeader ? (profile.isPortrait ? 7.5 : 6.0) : 8.5);
    pitch = Math.max(minPitch, Math.min(maxPitch, idealPitch));
  } else {
    cardH = Math.max(36, Math.min(maxCardCap - 1, Math.floor(usableH * 0.62)));
    const maxPitch = contour.spanU > 0 ? Math.max(24, (usableH - cardH) / contour.spanU) : 44;
    pitch = Math.min(maxPitch, cardH + 6);
  }

  // Exact closed-form fit refinement so cards, callouts, or spouse tags never clip contentTop/contentBottom
  for (let step = 0; step < 20; step += 1) {
    const bounds = measureVerticalBounds(cardH, pitch);
    if (bounds.extent <= availH + 0.1) {
      break;
    }
    const minGapFloor = cardH < 34 ? 3.2 : 3.5;
    const minAllowedPitch = Number.isFinite(contour.minSameColDeltaU)
      ? (cardH + minGapFloor) / contour.minSameColDeltaU
      : 20;
    if (contour.spanU > 0 && pitch > minAllowedPitch + 0.35) {
      const excess = bounds.extent - availH;
      pitch = Math.max(minAllowedPitch, pitch - Math.max(0.5, excess / Math.max(0.5, contour.spanU)));
    } else if (cardH > 28) {
      cardH -= 1;
      const nextGapFloor = cardH < 34 ? 3.2 : 3.5;
      if (Number.isFinite(contour.minSameColDeltaU)) {
        pitch = Math.max((cardH + nextGapFloor) / contour.minSameColDeltaU, pitch - 1);
      }
    } else {
      break;
    }
  }

  const finalBounds = measureVerticalBounds(cardH, pitch);
  const targetTop = contentTop + Math.max(0, (availH - finalBounds.extent) * 0.48);
  const yOrigin = targetTop - finalBounds.minTop;
  const slotCenterY = (ahnNum: number): number => yOrigin + (contour.uByAhnentafel.get(ahnNum) ?? 0) * pitch;

  // Mini-header with semantic subtitle compaction (zero mid-word "7 documented anc…" slices)
  let miniHeaderSvg = '';
  if (region.showMiniHeader) {
    const titleSize = isCompactRegion ? 8.6 : 9.4;
    const subSize = Math.max(profile.minFontPt, isCompactRegion ? 6.5 : 7.1);
    const titleEstW = chart.title.length * (titleSize * 0.51);
    const availSubW = region.w - titleEstW - 12;
    const maxSubChars = Math.floor(availSubW / (subSize * 0.48));
    const subText = maxSubChars >= 14 ? compactMiniHeaderSubtitle(chart.subtitle, maxSubChars) : '';
    miniHeaderSvg = `<g>
      <text x="${region.x.toFixed(1)}" y="${(region.y + 11.5).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(titleSize)}" font-weight="700" fill="${INK_NAVY}">${escapeXml(chart.title)}</text>
      ${subText ? `<text x="${(region.x + region.w).toFixed(1)}" y="${(region.y + 11.5).toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="${fs(subSize)}" font-style="italic" fill="${INK_MUTED}">${escapeXml(subText)}</text>` : ''}
    </g>`;
  }

  // Width-tiered column generation headers (`IV · GT-GRANDPARENTS` with zero inter-column collision at 336pt 4-gen)
  const colLabels =
    cardW >= 126
      ? GEN_COLUMN_LABELS_WIDE
      : cardW >= 88
        ? GEN_COLUMN_LABELS_MEDIUM
        : GEN_COLUMN_LABELS_COMPACT;
  const headerY = region.y + miniHeaderH + 9.6;
  const headerRuleY = region.y + miniHeaderH + colHeaderH;
  const headerMarkup = Array.from({ length: depth }, (_, col) => {
    const label = colLabels[col] ?? '';
    const cx = colXOf(col) + cardW / 2;
    const colLetterSpacing = cardW >= 136 ? '0.45' : cardW >= 88 ? '0.25' : '-0.04';
    return `<text x="${cx.toFixed(1)}" y="${headerY.toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="${fs(6.35)}" font-weight="600" letter-spacing="${colLetterSpacing}" fill="${INK_MUTED}">${escapeXml(label)}</text>`;
  }).join('\n');

  // Orthogonal connectors + cream knockout Adoptive badge centered with >= 1.8pt card clearance
  const adoptiveLabeledChildren = new Set<number>();
  const adoptTagOverlays: string[] = [];
  const connectorMarkup = chart.connectors
    .map((conn: AhnentafelConnector) => {
      const child = slotMap.get(conn.childAhnentafel);
      const parent = slotMap.get(conn.parentAhnentafel);
      if (!child || !parent) return '';
      const x1 = colXOf(child.col) + cardW;
      const y1 = slotCenterY(child.ahnentafelNum);
      const x2 = colXOf(parent.col);
      const y2 = slotCenterY(parent.ahnentafelNum);
      const localGutterW = Math.max(8, x2 - x1);
      const midX = x1 + localGutterW * 0.5;
      const isAdoptive = conn.kind === 'adoptive';
      const stroke = isAdoptive ? INK_TERRACOTTA : '#7A7469';
      const dash = isAdoptive ? ' stroke-dasharray="3.2 2.2"' : '';
      if (isAdoptive && !adoptiveLabeledChildren.has(conn.childAhnentafel)) {
        adoptiveLabeledChildren.add(conn.childAhnentafel);
        const tagW = isCompactRegion ? 23.0 : 30.5;
        const tagX = Math.max(region.x, x1 + (localGutterW - tagW) * 0.5);
        const tagY = y1 - 13.0;
        const adoptLabel = isCompactRegion ? 'Adopt.' : 'Adoptive';
        adoptTagOverlays.push(
          `<g><rect x="${tagX.toFixed(1)}" y="${tagY.toFixed(1)}" width="${tagW.toFixed(1)}" height="10.0" rx="1.5" fill="${PAPER}" stroke="${INK_TERRACOTTA}" stroke-width="0.45" stroke-opacity="0.35" /><text x="${(tagX + tagW / 2).toFixed(1)}" y="${(tagY + 7.3).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="${fs(6.3)}" font-style="italic" font-weight="600" fill="${INK_TERRACOTTA}">${adoptLabel}</text></g>`
        );
      }
      return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} H ${midX.toFixed(1)} V ${y2.toFixed(1)} H ${x2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${isAdoptive ? '0.95' : '0.80'}"${dash} />`;
    })
    .join('\n');

  const isCompactCard = cardW < 92;
  const isUltraDenseCard = cardH < 34;
  const leftPad = isCompactCard ? 5.2 : 7.5;

  const estimateItalicPlaceWidthPt = (str: string, pt: number): number => {
    let em = 0;
    for (const ch of str) {
      if ("ijlI1.,'’;:!| ".includes(ch)) em += 0.28;
      else if ('mwWMQODGNHU'.includes(ch)) em += 0.68;
      else if (ch === '→') em += 0.74;
      else if (ch >= 'A' && ch <= 'Z') em += 0.54;
      else em += 0.43;
    }
    return em * pt;
  };

  const fitPedigreeVitalPlaces = (raw: string, maxWidthPt: number, pt: number): string => {
    const clean = raw.trim();
    if (!clean) return '';
    if (estimateItalicPlaceWidthPt(clean, pt) <= maxWidthPt) {
      return clean;
    }
    const stripCounty = (s: string): string => s.replace(/\s+Co\./g, '');
    if (!clean.includes(' → ')) {
      const noCo = stripCounty(clean);
      if (estimateItalicPlaceWidthPt(noCo, pt) <= maxWidthPt) return noCo;
      const maxCh = Math.max(12, Math.floor(maxWidthPt / (pt * 0.44)));
      return clean.length > maxCh ? `${clean.slice(0, maxCh - 1).trimEnd()}…` : clean;
    }
    const [origRaw = '', destRaw = ''] = clean.split(' → ').map((s) => s.trim());
    const candidates: string[] = [];
    // 1. Strip "Co." on both sides
    candidates.push(`${stripCounty(origRaw)} → ${stripCounty(destRaw)}`);
    // 2. Deduplicate shared trailing state/country ("Hingham, MA → Scituate, MA" -> "Hingham → Scituate, MA")
    const origParts = origRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const destParts = destRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const origRegion = origParts.length >= 2 ? origParts[origParts.length - 1] : '';
    const destRegion = destParts.length >= 2 ? destParts[destParts.length - 1] : '';
    if (origRegion && destRegion && origRegion === destRegion && origParts[0]) {
      candidates.push(`${stripCounty(origParts[0])} → ${stripCounty(destRaw)}`);
    }
    // 3. Abbreviate Washington, D.C. -> Wash., D.C. or D.C. when paired with long origin
    if (/Washington,\s*D\.C\./i.test(destRaw)) {
      candidates.push(`${stripCounty(origRaw)} → Wash., D.C.`);
      if (origRegion) {
        candidates.push(`${origRegion} → Washington, D.C.`);
      }
    }
    // 4. Origin region/state -> stripped-Co. destination ("VA → Coles, IL", "PA → Jefferson, KY", "England → Hingham, MA")
    if (origRegion) {
      candidates.push(`${origRegion} → ${stripCounty(destRaw)}`);
    }
    // 5. Bare locality names without states ("Monmouth → Rockingham")
    if (origParts[0] && destParts[0]) {
      candidates.push(`${stripCounty(origParts[0])} → ${stripCounty(destParts[0])}`);
    }
    // 6. Origin locality alone (never leave a dangling "→ …")
    candidates.push(stripCounty(origRaw));

    for (const cand of candidates) {
      if (cand && estimateItalicPlaceWidthPt(cand, pt) <= maxWidthPt) {
        return cand;
      }
    }
    const maxCh = Math.max(12, Math.floor(maxWidthPt / (pt * 0.44)));
    const fallback = stripCounty(origRaw);
    return fallback.length > maxCh ? `${fallback.slice(0, maxCh - 1).trimEnd()}…` : fallback;
  };

  const renderPedigreePlaceMarkup = (text: string): string => {
    if (!text.includes('→')) return escapeXml(text);
    return text
      .split('→')
      .map((seg) => escapeXml(seg))
      .join('<tspan font-style="normal">→</tspan>');
  };

  const cardMarkup = chart.slots
    .map((slot) => {
      const x = colXOf(slot.col);
      const cy = slotCenterY(slot.ahnentafelNum);
      const y = cy - cardH / 2;

      if (slot.isRedactedLiving) {
        const redactedLabel = isCompactCard && cardW < 78 ? 'Living' : slot.name;
        return `<g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="1.5" fill="#F4EFE6" stroke="#B8B0A0" stroke-width="0.70" stroke-dasharray="3 2.5" />
          <text x="${(x + leftPad).toFixed(1)}" y="${(y + (isUltraDenseCard ? 7.6 : 9.0)).toFixed(1)}" font-family="${MONO_FONT}" font-size="${fs(6.2)}" fill="#7A7469">#${slot.ahnentafelNum}</text>
          <text x="${(x + cardW / 2).toFixed(1)}" y="${(y + cardH / 2 + 2.6).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="${fs(isCompactCard ? 7.2 : 8.0)}" font-style="italic" fill="${INK_MUTED}">${escapeXml(redactedLabel)}</text>
        </g>`;
      }

      const isRoot = slot.col === 0;
      const innerTextW = Math.max(36, cardW - leftPad - (isCompactCard ? 4.0 : 6.2));
      const nonRootSinglePt = Math.max(profile.minFontPt, isUltraDenseCard || isCompactCard ? 7.1 : 8.1);
      const rawRootSinglePt = Math.max(profile.minFontPt, isUltraDenseCard || isCompactCard ? 7.5 : 8.8);
      const rawRootMaxChars = Math.max(
        11,
        Math.floor((innerTextW - (isRoot ? 3.5 : 0)) / (rawRootSinglePt * 0.515))
      );
      const nonRootMaxChars = Math.max(11, Math.floor(innerTextW / (nonRootSinglePt * 0.515)));
      const fitsAtNonRootPt =
        isRoot && slot.name.length > rawRootMaxChars && slot.name.length <= nonRootMaxChars;
      const singleNamePt = isRoot ? (fitsAtNonRootPt ? nonRootSinglePt : rawRootSinglePt) : nonRootSinglePt;
      const twoLineNamePt = Math.max(profile.minFontPt, cardW < 84 ? 6.5 : isCompactCard ? 6.7 : 7.5);
      const singleLineMaxChars = Math.max(11, Math.floor(innerTextW / (singleNamePt * 0.515)));
      const wrapLineMaxChars = Math.max(12, Math.floor(innerTextW / (twoLineNamePt * 0.505)));
      const nameLines = isUltraDenseCard
        ? [truncateCleanly(slot.name, singleLineMaxChars)]
        : wrapCardName(slot.name, singleLineMaxChars, wrapLineMaxChars);
      const nameSize = nameLines.length === 1 ? singleNamePt : twoLineNamePt;

      const hasPlace = Boolean(slot.vitalPlaces) && !isUltraDenseCard;
      const hasBirthNote = Boolean(slot.birthNameNote) && !isUltraDenseCard;
      const topMetaY = y + (isUltraDenseCard ? 7.5 : cardH <= 38 ? 8.1 : 8.7);
      const bottomMetaY = y + cardH - (isUltraDenseCard ? 3.0 : cardH <= 38 ? 3.4 : 4.3);

      let nameSvg = '';
      if (nameLines.length === 1) {
        const contOffset = slot.continuationChartCode ? (isUltraDenseCard ? 0.6 : 1.3) : 0;
        const ny =
          (isUltraDenseCard
            ? y + cardH * 0.59
            : hasPlace || hasBirthNote
              ? y + (cardH <= 38 ? 16.5 : cardH <= 41 ? 17.8 : 19.8)
              : y + cardH * 0.54) + contOffset;
        nameSvg = `<text x="${(x + leftPad).toFixed(1)}" y="${ny.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(nameSize)}" font-weight="700" fill="${INK_DARK}">${escapeXml(nameLines[0] ?? '')}</text>`;
        if (hasBirthNote && slot.birthNameNote) {
          const maxBirthChars = Math.max(13, Math.floor(innerTextW / 3.25));
          const rawBirth = `(${slot.birthNameNote})`;
          const birthText =
            rawBirth.length > maxBirthChars ? `${rawBirth.slice(0, maxBirthChars - 2)}…)` : rawBirth;
          nameSvg += `<text x="${(x + leftPad).toFixed(1)}" y="${(ny + (cardH <= 38 ? 7.1 : 8.2)).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.3)}" font-style="italic" fill="${INK_TERRACOTTA}">${escapeXml(birthText)}</text>`;
        } else if (hasPlace && slot.vitalPlaces) {
          const plText = fitPedigreeVitalPlaces(slot.vitalPlaces, innerTextW, 6.25);
          nameSvg += `<text x="${(x + leftPad).toFixed(1)}" y="${(ny + (cardH <= 38 ? 7.0 : 8.2)).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.25)}" font-style="italic" fill="${INK_MUTED}">${renderPedigreePlaceMarkup(plText)}</text>`;
        }
      } else {
        const contTwoLineShift = slot.continuationChartCode ? 1.4 : 0;
        const ny1 = y + (cardH <= 38 ? 15.9 : 17.1) + contTwoLineShift;
        const ny2 = ny1 + (isCompactCard ? (cardH <= 38 ? 7.5 : 7.8) : 8.0);
        const [l0 = '', l1 = ''] = nameLines;
        nameSvg = `<text x="${(x + leftPad).toFixed(1)}" y="${ny1.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(nameSize)}" font-weight="700" fill="${INK_DARK}">${escapeXml(l0)}</text>
          <text x="${(x + leftPad).toFixed(1)}" y="${ny2.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(nameSize)}" font-weight="700" fill="${INK_DARK}">${escapeXml(l1)}</text>`;
        if (slot.vitalPlaces && cardH >= 44) {
          const plText = fitPedigreeVitalPlaces(slot.vitalPlaces, innerTextW, 6.2);
          nameSvg += `<text x="${(x + leftPad).toFixed(1)}" y="${(ny2 + 7.2).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.2)}" font-style="italic" fill="${INK_MUTED}">${renderPedigreePlaceMarkup(plText)}</text>`;
        }
      }

      const folioToken = slot.personId ? `{{PG:${slot.personId}}}` : '';
      const folioReserveW = folioToken ? (isCompactCard ? 21 : 27) : 0;
      const availLifeW = Math.max(24, cardW - leftPad - 4.2 - folioReserveW);

      const normalizedLifespan =
        availLifeW < 64 && slot.lifespan === 'dates unrecorded' ? 'n.d.' : slot.lifespan;
      const isDatesItalic =
        normalizedLifespan === 'dates unrecorded' ||
        normalizedLifespan === 'n.d.' ||
        normalizedLifespan.startsWith('fl.');
      const candidateWithMarriage = [normalizedLifespan, slot.marriageTag].filter(Boolean).join(' · ');
      const droppedMarriageFromBottom = Boolean(
        slot.marriageTag && candidateWithMarriage.length * 3.65 > availLifeW
      );
      const lifeText = droppedMarriageFromBottom ? normalizedLifespan : candidateWithMarriage;
      const topRightMarriageSvg =
        droppedMarriageFromBottom && slot.marriageTag && !slot.continuationChartCode
          ? `<text x="${(x + cardW - (isCompactCard ? 3.5 : 5.0)).toFixed(1)}" y="${topMetaY.toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="${fs(6.1)}" font-style="italic" fill="${INK_MUTED}">${escapeXml(slot.marriageTag)}</text>`
          : '';

      // Post-token-sized continuation badge guaranteed clear of `#ahnNum` on left and card border on right
      let contPill = '';
      if (slot.continuationChartCode) {
        const ahnTextW = `#${slot.ahnentafelNum}`.length * 3.85;
        const minPillX = x + leftPad + ahnTextW + 2.6;
        const maxPillW = Math.max(34, cardW - (minPillX - x) - 2.0);
        const useSerifBadge = cardW < 100;
        const badgeFont = useSerifBadge ? SERIF_FONT : MONO_FONT;
        const badgeFontPt = Math.max(profile.minFontPt, 6.2);
        const badgeCharW = useSerifBadge ? badgeFontPt * 0.445 : badgeFontPt * 0.595;

        const fullLabel = `${slot.continuationChartCode} ({{CHART_PG:${slot.continuationChartCode}}}) →`;
        const shortCode = slot.continuationChartCode.replace(/^Chart\s+/i, 'Ch.\u00A0');
        const shortLabel = `${shortCode} ({{CHART_PG:${slot.continuationChartCode}}}) →`;
        const ultraShortLabel = `${shortCode}·{{CHART_PG:${slot.continuationChartCode}}}→`;

        const fullEstW = estimateDisplayLength(fullLabel) * badgeCharW + 6.0;
        const shortEstW = estimateDisplayLength(shortLabel) * badgeCharW + 4.8;
        const contLabel =
          !useSerifBadge && fullEstW <= maxPillW
            ? fullLabel
            : shortEstW <= maxPillW + 1.0
              ? shortLabel
              : ultraShortLabel;
        const desiredPillW = estimateDisplayLength(contLabel) * badgeCharW + (useSerifBadge ? 4.6 : 6.0);
        const contPillW = Math.min(maxPillW, Math.max(useSerifBadge ? 42 : 66, desiredPillW));
        const pillX = x + cardW - contPillW - 2.0;
        const pillY = y + (isUltraDenseCard ? 1.1 : 1.4);
        const pillH = isUltraDenseCard ? 8.4 : 9.0;
        const pillTextY = pillY + (isUltraDenseCard ? 6.2 : 6.6);
        contPill = `<g>
          <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${contPillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="1.4" fill="${PARCHMENT}" stroke="${GOLD}" stroke-width="0.58" />
          <text x="${(pillX + contPillW / 2).toFixed(1)}" y="${pillTextY.toFixed(1)}" text-anchor="middle" font-family="${badgeFont}" font-size="${fs(6.2)}" font-weight="${useSerifBadge ? '700' : '600'}" fill="${INK_NAVY}">${escapeXml(contLabel)}</text>
        </g>`;
      }

      // Column-0 top callout pill flush with Card #1 (`calloutW === cardW` when depth >= 2)
      let topCalloutSvg = '';
      if (slot.col === 0 && rootCalloutLines.length > 0) {
        const calloutFont = useSerifCallout ? SERIF_FONT : MONO_FONT;
        const maxEstLineW = Math.max(
          ...rootCalloutLines.map((ln) => estimateDisplayLength(ln) * calloutCharW + 8.0)
        );
        const calloutW = depth >= 2 ? cardW : Math.min(region.w, Math.max(cardW, maxEstLineW));
        const calloutX = Math.max(region.x, Math.min(x, region.x + region.w - calloutW));
        if (rootCalloutLines.length === 1) {
          const pillH = 13.4;
          const pillY = y - 17.2;
          topCalloutSvg = `<g>
            <rect x="${calloutX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${calloutW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="1.5" fill="${PARCHMENT}" stroke="${GOLD}" stroke-width="0.62" />
            <text x="${(calloutX + calloutW / 2).toFixed(1)}" y="${(pillY + 9.0).toFixed(1)}" text-anchor="middle" font-family="${calloutFont}" font-size="${fs(6.2)}" font-weight="${useSerifCallout ? '700' : '600'}" fill="${INK_NAVY}">${escapeXml(rootCalloutLines[0] ?? '')}</text>
          </g>`;
        } else {
          const pillH = 19.6;
          const pillY = y - 23.2;
          topCalloutSvg = `<g>
            <rect x="${calloutX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${calloutW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="1.5" fill="${PARCHMENT}" stroke="${GOLD}" stroke-width="0.62" />
            <text x="${(calloutX + calloutW / 2).toFixed(1)}" y="${(pillY + 8.2).toFixed(1)}" text-anchor="middle" font-family="${calloutFont}" font-size="${fs(6.2)}" font-weight="${useSerifCallout ? '700' : '600'}" fill="${INK_NAVY}">${escapeXml(rootCalloutLines[0] ?? '')}</text>
            <text x="${(calloutX + calloutW / 2).toFixed(1)}" y="${(pillY + 15.8).toFixed(1)}" text-anchor="middle" font-family="${calloutFont}" font-size="${fs(6.2)}" font-weight="${useSerifCallout ? '700' : '600'}" fill="${INK_NAVY}">${escapeXml(rootCalloutLines[1] ?? '')}</text>
          </g>`;
        }
      }

      // Column-0 spouse cross-reference wrapped cleanly within Column 0 (`<= cardW`)
      let spouseSvg = '';
      if (slot.col === 0 && rootSpouseLines.length > 0) {
        spouseSvg = rootSpouseLines
          .map(
            (ln, idx) =>
              `<text x="${(x + 1.0).toFixed(1)}" y="${(y + cardH + (rootSpouseLines.length === 1 ? 10.8 : 9.4 + idx * 7.3)).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.45)}" font-style="italic" fill="${INK_MUTED}">${escapeXml(ln)}</text>`
          )
          .join('');
      }

      const rootAccentBorder = isRoot
        ? `<rect x="${(x + 3.2).toFixed(1)}" y="${(y + 1.8).toFixed(1)}" width="${Math.max(4, cardW - 5.0).toFixed(1)}" height="${Math.max(4, cardH - 3.6).toFixed(1)}" rx="1" fill="none" stroke="${GOLD}" stroke-width="0.55" stroke-opacity="0.55" />`
        : '';

      return `<g>
        ${topCalloutSvg}
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="1.5" fill="#FAF8F3" stroke="#CFC6B5" stroke-width="0.65" />
        ${rootAccentBorder}
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="3.0" height="${cardH.toFixed(1)}" rx="1" fill="${slot.branchColor}" />
        <text x="${(x + leftPad).toFixed(1)}" y="${topMetaY.toFixed(1)}" font-family="${MONO_FONT}" font-size="${fs(6.2)}" fill="#6E675C">#${slot.ahnentafelNum}</text>
        ${topRightMarriageSvg}
        ${contPill}
        ${nameSvg}
        ${
          lifeText
            ? `<text x="${(x + leftPad).toFixed(1)}" y="${bottomMetaY.toFixed(1)}" font-family="${isDatesItalic ? SERIF_FONT : MONO_FONT}" font-size="${fs(6.25)}" ${isDatesItalic ? 'font-style="italic" ' : ''}fill="${INK_MUTED}">${escapeXml(lifeText)}</text>`
            : ''
        }
        ${folioToken ? `<text x="${(x + cardW - (isCompactCard ? 3.5 : 5.0)).toFixed(1)}" y="${bottomMetaY.toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="${fs(6.7)}" font-weight="700" fill="${INK_NAVY}">${folioToken}</text>` : ''}
        ${spouseSvg}
      </g>`;
    })
    .join('\n');

  return `<g>
    ${miniHeaderSvg}
    ${headerMarkup}
    <line x1="${region.x.toFixed(1)}" y1="${headerRuleY.toFixed(1)}" x2="${(region.x + region.w).toFixed(1)}" y2="${headerRuleY.toFixed(1)}" stroke="${RULE}" stroke-width="0.60" />
    ${connectorMarkup}
    ${cardMarkup}
    ${adoptTagOverlays.join('\n')}
  </g>`;
}

function allocateProportionalBandHeights(
  minHeights: readonly number[],
  weights: readonly number[],
  totalAvailBandsH: number
): readonly number[] {
  const sumMin = minHeights.reduce((acc, h) => acc + h, 0);
  if (sumMin <= 0) {
    return minHeights;
  }
  if (totalAvailBandsH <= sumMin) {
    const scale = totalAvailBandsH / sumMin;
    return minHeights.map((h) => h * scale);
  }
  const slack = totalAvailBandsH - sumMin;
  const sumWeights = Math.max(
    0.01,
    weights.reduce((acc, w) => acc + w, 0)
  );
  return minHeights.map((minH, idx) => minH + slack * ((weights[idx] ?? 1) / sumWeights));
}

/**
 * Renders an Ahnentafel Pedigree Plate (`single`, `stacked-2up`, `stacked-3up`, or `stacked-1plus2`)
 * in native 1:1 print-point `viewBox` coordinates tailored to the target `trimPreset`:
 * - Snug vertical framing on lone charts (eliminating oversized empty boxes around sparse trees).
 * - Demand-proportional vertical band allocation across multi-packed plates (`71–86%` Portrait fill
 *   when `>= 5` total slots are packed).
 * - Adaptive 2-row contextual footer legend on narrow trims (`width <= 530pt`) and `>= 6.0pt` physical type.
 */
export function renderAhnentafelPedigreePlateSvg(
  plate: AhnentafelPedigreePlate,
  branchLegend: readonly BranchLegendEntry[],
  options?: PedigreeLayoutOptions
): string {
  const profile = resolveTrimProfile(options);
  const width = profile.width;
  const fs = (pt: number): string => Math.max(profile.minFontPt, pt).toFixed(2).replace(/0$/, '');

  const contours = plate.charts.map((ch) => computeCompactPedigreeContour(ch));

  // Collect contextual plate legend data first so exact footer height (1-row vs 2-row) is known
  const usedColors = new Set<string>();
  let hasAdoptive = false;
  let maxAhn = 1;
  let totalSlots = 0;
  for (const ch of plate.charts) {
    totalSlots += ch.slots.length;
    for (const s of ch.slots) {
      if (!s.isRedactedLiving) {
        usedColors.add(s.branchColor.toLowerCase());
      }
      if (s.ahnentafelNum > maxAhn) {
        maxAhn = s.ahnentafelNum;
      }
    }
    if (ch.connectors.some((c) => c.kind === 'adoptive')) {
      hasAdoptive = true;
    }
  }

  const activeBranches = branchLegend.filter((b) => usedColors.has(b.color.toLowerCase()));
  const rawShownBranches = activeBranches.length > 0 ? activeBranches : branchLegend.slice(0, 1);
  const shownBranches = rawShownBranches.slice(0, width <= 380 ? 5 : 6);

  const isCompactFooter = width <= 380;
  const chartTheoreticalMaxAhn = Math.max(
    maxAhn,
    ...plate.charts.map((c) => (c.maxDepth >= 2 ? (1 << c.maxDepth) - 1 : maxAhn))
  );
  const ahnNote =
    maxAhn > 3
      ? isCompactFooter
        ? ` \u00A0·\u00A0 Ahnentafel 1–${chartTheoreticalMaxAhn}`
        : ` \u00A0·\u00A0 Chart-local Ahnentafel nos. 1–${chartTheoreticalMaxAhn}`
      : '';
  const dossierPhrase = width < 310 ? ' = Dossier' : ' = Biographical dossier';
  const rightLegendEstW = `p. n${dossierPhrase}${ahnNote}`.length * 3.55;
  const connectorKeyEstW = hasAdoptive ? 128 : 66;

  const rawSingleRowSwatchesW = shownBranches.reduce((acc, item) => {
    const lbl = formatBranchLegendLabel(item.label, 24);
    return acc + lbl.length * 3.65 + 22;
  }, 0);

  const useTwoRowFooter =
    profile.forceTwoRowLegend ||
    width <= 530 ||
    rawSingleRowSwatchesW + 14 + connectorKeyEstW + 16 + rightLegendEstW > width;

  const legendH = useTwoRowFooter ? profile.twoRowLegendH : profile.oneRowLegendH;
  const maxPlateH = effectiveMaxPlateHeight(plate.heading, profile);
  const maxBodyH = Math.max(96, maxPlateH - legendH);

  // Compute compact/proportional plate body height strictly within [minSingleBodyH .. maxBodyH]
  let bodyH = maxBodyH;
  let bodyMarkup = '';

  const c0 = plate.charts[0];
  const k0 = contours[0];
  const samePageChartCodes = new Set(plate.charts.map((c) => c.chartCode));

  if (plate.layout === 'single' && c0 && k0) {
    const idealSingleH = computeChartRegionDemand(c0, k0, profile, false, 'ideal', 'single');
    const minSingleBodyH = Math.max(88, profile.minSinglePlateH - legendH);
    bodyH = Math.min(maxBodyH, Math.max(minSingleBodyH, Math.ceil(idealSingleH)));
    bodyMarkup = renderChartIntoRegion(
      c0,
      k0,
      { x: 0, y: 0, w: width, h: bodyH - 2.5, showMiniHeader: false },
      profile,
      samePageChartCodes
    );
  } else if (plate.layout === 'stacked-2up' && c0 && k0 && plate.charts[1] && contours[1]) {
    const c1 = plate.charts[1];
    const k1 = contours[1];
    const min0 = computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-2up');
    const min1 = computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-2up');
    const ideal0 = computeChartRegionDemand(c0, k0, profile, true, 'ideal', 'stacked-2up');
    const ideal1 = computeChartRegionDemand(c1, k1, profile, true, 'ideal', 'stacked-2up');

    const rawIdealBodyH = ideal0 + DIVIDER_BAND_PT + ideal1;
    const portraitTargetBodyH =
      profile.isPortrait && totalSlots >= 5
        ? Math.min(maxBodyH, Math.max(profile.targetMinMultiH - legendH, rawIdealBodyH))
        : rawIdealBodyH;
    const slackCappedBodyH = Math.min(portraitTargetBodyH, rawIdealBodyH + 64);
    bodyH = Math.min(
      maxBodyH,
      Math.max(Math.ceil(min0 + DIVIDER_BAND_PT + min1), Math.ceil(slackCappedBodyH))
    );

    const [h0 = (bodyH - DIVIDER_BAND_PT) / 2] = allocateProportionalBandHeights(
      [min0, min1],
      [k0.spanU + 1.0, k1.spanU + 1.0],
      bodyH - DIVIDER_BAND_PT
    );
    const band0H = Math.round(h0);
    const divY = band0H + 3;
    const band2Top = divY + 6;

    bodyMarkup = [
      renderChartIntoRegion(
        c0,
        k0,
        { x: 0, y: 0, w: width, h: band0H, showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
      `<line x1="0" y1="${divY}" x2="${width}" y2="${divY}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(
        c1,
        k1,
        { x: 0, y: band2Top, w: width, h: Math.max(44, bodyH - band2Top - 2), showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
    ].join('\n');
  } else if (
    plate.layout === 'stacked-3up' &&
    c0 &&
    k0 &&
    plate.charts[1] &&
    contours[1] &&
    plate.charts[2] &&
    contours[2]
  ) {
    const c1 = plate.charts[1];
    const c2 = plate.charts[2];
    const k1 = contours[1];
    const k2 = contours[2];
    const min0 = computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-3up');
    const min1 = computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-3up');
    const min2 = computeChartRegionDemand(c2, k2, profile, true, 'min', 'stacked-3up');
    const ideal0 = computeChartRegionDemand(c0, k0, profile, true, 'ideal', 'stacked-3up');
    const ideal1 = computeChartRegionDemand(c1, k1, profile, true, 'ideal', 'stacked-3up');
    const ideal2 = computeChartRegionDemand(c2, k2, profile, true, 'ideal', 'stacked-3up');

    const rawIdealBodyH = ideal0 + ideal1 + ideal2 + 2 * DIVIDER_BAND_PT;
    const minTotalBodyH = min0 + min1 + min2 + 2 * DIVIDER_BAND_PT;
    const portraitTargetBodyH =
      profile.isPortrait && totalSlots >= 5
        ? Math.min(maxBodyH, Math.max(profile.targetMinMultiH - legendH, rawIdealBodyH))
        : rawIdealBodyH;
    bodyH = Math.min(maxBodyH, Math.max(Math.ceil(minTotalBodyH), Math.ceil(portraitTargetBodyH)));

    const availBandsH = Math.max(180, bodyH - 2 * DIVIDER_BAND_PT);
    const [h0 = availBandsH / 3, h1 = availBandsH / 3] = allocateProportionalBandHeights(
      [min0, min1, min2],
      [k0.spanU + 1.0, k1.spanU + 1.0, k2.spanU + 1.0],
      availBandsH
    );

    const band0H = Math.round(h0);
    const div1Y = band0H + 3;
    const band2Top = div1Y + 6;
    const band1H = Math.round(h1);
    const div2Y = band2Top + band1H + 3;
    const band3Top = div2Y + 6;

    bodyMarkup = [
      renderChartIntoRegion(
        c0,
        k0,
        { x: 0, y: 0, w: width, h: band0H, showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
      `<line x1="0" y1="${div1Y}" x2="${width}" y2="${div1Y}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(
        c1,
        k1,
        { x: 0, y: band2Top, w: width, h: Math.max(44, band1H), showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
      `<line x1="0" y1="${div2Y}" x2="${width}" y2="${div2Y}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(
        c2,
        k2,
        { x: 0, y: band3Top, w: width, h: Math.max(44, bodyH - band3Top - 2), showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
    ].join('\n');
  } else if (
    plate.layout === 'stacked-1plus2' &&
    c0 &&
    k0 &&
    plate.charts[1] &&
    contours[1] &&
    plate.charts[2] &&
    contours[2]
  ) {
    const c1 = plate.charts[1];
    const c2 = plate.charts[2];
    const k1 = contours[1];
    const k2 = contours[2];
    const minTop = computeChartRegionDemand(c0, k0, profile, true, 'min', 'stacked-1plus2');
    const minBot = Math.max(
      computeChartRegionDemand(c1, k1, profile, true, 'min', 'stacked-1plus2'),
      computeChartRegionDemand(c2, k2, profile, true, 'min', 'stacked-1plus2')
    );
    const idealTop = computeChartRegionDemand(c0, k0, profile, true, 'ideal', 'stacked-1plus2');
    const idealBot = Math.max(
      computeChartRegionDemand(c1, k1, profile, true, 'ideal', 'stacked-1plus2'),
      computeChartRegionDemand(c2, k2, profile, true, 'ideal', 'stacked-1plus2')
    );
    const rawIdealBodyH = idealTop + DIVIDER_BAND_PT + idealBot;
    bodyH = Math.min(
      maxBodyH,
      Math.max(Math.ceil(minTop + DIVIDER_BAND_PT + minBot), Math.ceil(rawIdealBodyH))
    );

    const [hTop = (bodyH - DIVIDER_BAND_PT) / 2] = allocateProportionalBandHeights(
      [minTop, minBot],
      [k0.spanU + 1.0, Math.max(k1.spanU, k2.spanU) + 1.0],
      bodyH - DIVIDER_BAND_PT
    );

    const topBandH = Math.round(hTop);
    const midY = topBandH + 3;
    const botTop = midY + 6;
    const botH = Math.max(44, bodyH - botTop - 2);
    const colGap = width <= 530 ? 16 : 24;
    const halfW = (width - colGap) / 2;
    const splitRuleX = halfW + colGap / 2;

    bodyMarkup = [
      renderChartIntoRegion(
        c0,
        k0,
        { x: 0, y: 0, w: width, h: topBandH, showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
      `<line x1="0" y1="${midY}" x2="${width}" y2="${midY}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(
        c1,
        k1,
        { x: 0, y: botTop, w: halfW, h: botH, showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
      `<line x1="${splitRuleX.toFixed(1)}" y1="${midY + 9}" x2="${splitRuleX.toFixed(1)}" y2="${bodyH - 7}" stroke="${RULE}" stroke-width="0.60" />`,
      renderChartIntoRegion(
        c2,
        k2,
        { x: halfW + colGap, y: botTop, w: halfW, h: botH, showMiniHeader: true },
        profile,
        samePageChartCodes
      ),
    ].join('\n');
  }

  const legendTopY = bodyH;
  const height = legendTopY + legendH;

  // Footer markup (adaptive 1-row vs 2-row)
  const branchCount = Math.max(1, shownBranches.length);
  const availSwatchRowW = useTwoRowFooter ? width : width - connectorKeyEstW - rightLegendEstW - 30;
  const maxBranchChars = Math.max(10, Math.min(24, Math.floor((availSwatchRowW / branchCount - 18) / 3.65)));

  const swatchRowY = useTwoRowFooter ? legendTopY + 5.2 : legendTopY + 7.0;
  const swatchTextY = useTwoRowFooter ? legendTopY + 10.8 : legendTopY + 12.6;
  let lx = 2;
  const swatchGap = width <= 380 ? 16 : 22;
  const legendSwatches = shownBranches
    .map((item) => {
      const label = formatBranchLegendLabel(item.label, maxBranchChars);
      const markup = `<rect x="${lx.toFixed(1)}" y="${swatchRowY.toFixed(1)}" width="6.2" height="6.2" rx="1" fill="${item.color}" /><text x="${(lx + 9.2).toFixed(1)}" y="${swatchTextY.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.6)}" fill="${INK_MUTED}">${escapeXml(label)}</text>`;
      lx += label.length * 3.6 + swatchGap;
      return markup;
    })
    .join('');

  const keyRowLineY = useTwoRowFooter ? legendTopY + 21.6 : legendTopY + 10.2;
  const keyRowTextY = useTwoRowFooter ? legendTopY + 24.2 : legendTopY + 12.6;
  const keyStartX = useTwoRowFooter
    ? 0
    : Math.max(lx + 12, Math.min(250, width - rightLegendEstW - connectorKeyEstW - 16));
  const adoptOffset = width <= 380 ? 58 : 64;
  const adoptiveKeySvg = hasAdoptive
    ? `<line x1="${(keyStartX + adoptOffset).toFixed(1)}" y1="${keyRowLineY.toFixed(1)}" x2="${(keyStartX + adoptOffset + 13).toFixed(1)}" y2="${keyRowLineY.toFixed(1)}" stroke="${INK_TERRACOTTA}" stroke-width="0.90" stroke-dasharray="3 2" /><text x="${(keyStartX + adoptOffset + 16.5).toFixed(1)}" y="${keyRowTextY.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.6)}" fill="${INK_MUTED}">Adoptive</text>`
    : '';
  const connectorKeySvg = `<line x1="${keyStartX.toFixed(1)}" y1="${keyRowLineY.toFixed(1)}" x2="${(keyStartX + 13).toFixed(1)}" y2="${keyRowLineY.toFixed(1)}" stroke="#7A7469" stroke-width="0.85" /><text x="${(keyStartX + 16.5).toFixed(1)}" y="${keyRowTextY.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${fs(6.6)}" fill="${INK_MUTED}">Biological</text>${adoptiveKeySvg}`;

  const rightLegendSvg = `<text x="${width - 2}" y="${keyRowTextY.toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="${fs(6.6)}" fill="${INK_MUTED}"><tspan font-weight="700" fill="${INK_NAVY}">p.\u00A0n</tspan>${escapeXml(dossierPhrase)}${escapeXml(ahnNote)}</text>`;

  return `<svg class="book-pedigree-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(plate.heading)}">
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    ${bodyMarkup}
    <line x1="0" y1="${legendTopY}" x2="${width}" y2="${legendTopY}" stroke="${RULE}" stroke-width="0.60" />
    ${legendSwatches}
    ${connectorKeySvg}
    ${rightLegendSvg}
  </svg>`;
}

/**
 * Convenience wrapper for rendering a single AhnentafelPedigreeChart with trim-adaptive
 * 1:1 print-point width and snug height.
 */
export function renderAhnentafelPedigreeChartSvg(
  chart: AhnentafelPedigreeChart,
  branchLegend: readonly BranchLegendEntry[],
  options?: PedigreeLayoutOptions
): string {
  return renderAhnentafelPedigreePlateSvg(
    {
      plateId: chart.chartId,
      layout: 'single',
      heading: `Ancestor Pedigree — ${chart.title}`,
      subtitle: chart.subtitle,
      charts: [chart],
    },
    branchLegend,
    options
  );
}
