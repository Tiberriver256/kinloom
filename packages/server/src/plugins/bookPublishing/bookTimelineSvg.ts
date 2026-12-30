import { escapeXml, type KinloomSiteConfig, type Person } from '@kinloom/core';
import { cleanPersonDisplayName, restoreNordicPlaceDiacritics } from './bookArchivalText.js';
import { type BranchLegendEntry, buildBranchLegend, extractEdtfYear } from './bookDataModel.js';
import { typographize } from './bookTypography.js';
import type { BookTrimPresetId } from './types.js';

const SERIF_FONT = "'Caladea', serif";
const MONO_FONT = "'DejaVu Sans Mono', monospace";

const INK_NAVY = '#1B2A4A';
const INK_DARK = '#162133';
const INK_MUTED = '#5A5349';
const GOLD = '#B08D57';
const PAPER = '#FCF9F2';
const RULE = '#D5CCB9';

const NOBILIARY_PARTICLES_RE = /^(?:van|der|den|de|het|ten|ter|te|von|af|av|du|la|le)$/i;
const SUFFIX_TOKEN_RE = /^(?:Jr\.?|Sr\.?|II|III|IV|V)$/i;
const EDGE_QUOTES_RE = /^[“"‘']+|[”"’']+$/g;
const PARENS_PLACE_RE = /\s*\([^)]*(?:Skatteg[aå]rd|Parish|Township|County)[^)]*\)/gi;
const INITIAL_JOIN_RE = /([A-Z])\.([A-Za-z])/g;
const DIRECT_LINEAGE_RE = /direct|pivot|focal|nuclear|president/i;
const DESCENDANT_SPOUSE_RE = /descendant_spouse/i;
const DESCENDANT_RE = /descendant/i;
const ANCESTOR_RE = /ancestor|patriarch/i;
const NORDIC_BRANCH_RE = /fostrom|shogren|swanson|nordic|swed|finn/i;

const ASCII_SERIF_EM_WIDTH = (() => {
  const table = new Float64Array(128);
  for (let code = 0; code < 128; code += 1) {
    const ch = String.fromCharCode(code);
    if (ch === 'M' || ch === 'W' || ch === '%' || ch === '@') {
      table[code] = 0.88;
    } else if (ch === 'm' || ch === 'w') {
      table[code] = 0.76;
    } else if (ch === 'I' || ch === 'J') {
      table[code] = 0.39;
    } else if (ch === 'E' || ch === 'F' || ch === 'L' || ch === 'P' || ch === 'S') {
      table[code] = 0.59;
    } else if (ch >= 'A' && ch <= 'Z') {
      table[code] = 0.71;
    } else if ("fijlt.,:;'!|()[] ".includes(ch)) {
      table[code] = 0.32;
    } else if (ch === 'c' || ch === 'r' || ch === 's') {
      table[code] = 0.47;
    } else {
      table[code] = 0.55;
    }
  }
  return table;
})();

const WIDE_NON_ASCII_CAPITALS = 'ÄÖÅÜÉÈÊÁÀÂÓÒÔÚÙÛÑÇØ';
const NARROW_NON_ASCII_LOWER = 'äöåéèê';

export interface BookTimelineSvgOptions {
  readonly trimPreset?: BookTrimPresetId | undefined;
  readonly scopeLabel?: string | undefined;
}

export interface BookTimelineProfile {
  readonly width: number;
  readonly height: number;
  readonly axisTop: number;
  readonly lanesTop: number;
  readonly lanesBottom: number;
  readonly maxTracks: number;
  readonly maxRowHeight: number;
  readonly sparkTop: number;
  readonly sparkBottom: number;
}

const BOOK_TIMELINE_PROFILES: Readonly<Record<BookTrimPresetId, BookTimelineProfile>> = {
  'quarto-8.5x11': {
    width: 500,
    height: 308,
    axisTop: 28,
    lanesTop: 44,
    lanesBottom: 254,
    maxTracks: 19,
    maxRowHeight: 14.5,
    sparkTop: 266,
    sparkBottom: 298,
  },
  'trade-6x9': {
    width: 330,
    height: 224,
    axisTop: 34,
    lanesTop: 50,
    lanesBottom: 177,
    maxTracks: 12,
    maxRowHeight: 12.6,
    sparkTop: 186,
    sparkBottom: 214,
  },
  'us-letter-landscape': {
    width: 668,
    height: 238,
    axisTop: 28,
    lanesTop: 45,
    lanesBottom: 186,
    maxTracks: 12,
    maxRowHeight: 12.2,
    sparkTop: 196,
    sparkBottom: 228,
  },
  'a4-landscape': {
    width: 718,
    height: 220,
    axisTop: 28,
    lanesTop: 45,
    lanesBottom: 168,
    maxTracks: 12,
    maxRowHeight: 11.8,
    sparkTop: 178,
    sparkBottom: 210,
  },
  'photo-10x8-landscape': {
    width: 598,
    height: 200,
    axisTop: 28,
    lanesTop: 45,
    lanesBottom: 150,
    maxTracks: 10,
    maxRowHeight: 11.5,
    sparkTop: 160,
    sparkBottom: 190,
  },
  'small-9x7-landscape': {
    width: 526,
    height: 184,
    axisTop: 27,
    lanesTop: 42,
    lanesBottom: 141,
    maxTracks: 10,
    maxRowHeight: 10.9,
    sparkTop: 150,
    sparkBottom: 176,
  },
};

/**
 * Resolves the trim-adaptive milestone sample count for the Family Overview & Synoptic Timeline page
 * so every trim renders a complete rectangular milestone grid at ~75–84% page fill with zero overflow.
 */
export function resolveOverviewMilestoneCount(trimPreset?: BookTrimPresetId): number {
  switch (trimPreset) {
    case 'quarto-8.5x11':
      return 12;
    case 'trade-6x9':
      return 8;
    case 'small-9x7-landscape':
      return 6;
    default:
      return 9;
  }
}

/**
 * Estimates rendered advance width in points for proportional archival serif text (Caladea / Georgia)
 * with a small print safety margin so label halos cover 100% of glyphs and never crowd plot borders.
 */
function estimateSerifWidthPt(text: string, fontSizePt: number): number {
  let emSum = 0;
  const len = text.length;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 128) {
      emSum += ASCII_SERIF_EM_WIDTH[code] ?? 0.55;
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
      emSum += 0.55;
      continue;
    }
    if (code === 0x00c6 || code === 0x0152) {
      emSum += 0.88;
    } else if (code === 0x2019) {
      emSum += 0.32;
    } else {
      const ch = text[i] ?? '';
      if (WIDE_NON_ASCII_CAPITALS.includes(ch)) {
        emSum += 0.71;
      } else if (NARROW_NON_ASCII_LOWER.includes(ch)) {
        emSum += 0.47;
      } else {
        emSum += 0.55;
      }
    }
  }
  return emSum * fontSizePt * 1.05;
}

/**
 * Compresses interior given names / patronymics to initials when full names cannot fit cleanly outside
 * a lifespan bar, while preserving European nobiliary particles (e.g., "Willemina van der Laan").
 */
function compactMiddleGivenNames(cleanName: string): string {
  const parts = cleanName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3) {
    return cleanName;
  }
  const first = parts[0] ?? '';
  const last = parts[parts.length - 1] ?? '';
  const middles = parts.slice(1, -1);
  if (middles.some((tok) => NOBILIARY_PARTICLES_RE.test(tok))) {
    return cleanName;
  }
  let compressedAny = false;
  const compactMiddles = middles.map((tok) => {
    if (tok.endsWith('.') || tok.length <= 2) {
      return tok;
    }
    const cp = tok.codePointAt(0);
    if (cp === undefined) {
      return tok;
    }
    compressedAny = true;
    return `${String.fromCodePoint(cp)}.`;
  });
  return compressedAny ? [first, ...compactMiddles, last].join(' ') : cleanName;
}

/**
 * Compresses all given names to initials (e.g. "Robert Todd Lincoln" -> "R. T. Lincoln")
 * as a narrow-canvas right-side fallback before flipping labels leftward across older generations.
 */
function initialedGivenNames(cleanName: string): string {
  const parts = cleanName.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    return cleanName;
  }
  let endIdx = parts.length - 1;
  if (SUFFIX_TOKEN_RE.test(parts[endIdx] ?? '') && endIdx >= 2) {
    endIdx -= 1;
  }
  const givenParts = parts.slice(0, endIdx);
  if (givenParts.some((tok) => NOBILIARY_PARTICLES_RE.test(tok))) {
    return compactMiddleGivenNames(cleanName);
  }
  const initials = givenParts.map((tok) => {
    const cleanTok = tok.replace(EDGE_QUOTES_RE, '');
    const cp = cleanTok.codePointAt(0);
    return cp !== undefined ? `${String.fromCodePoint(cp)}.` : tok;
  });
  return [...initials, ...parts.slice(endIdx)].join(' ');
}

/**
 * Formats a lineage branch label for timeline legends by stripping parenthetical year spans
 * cleanly (e.g. "Lincoln Line (1622–1985)" -> "Lincoln Line") and truncating on word boundaries.
 */
function formatTimelineBranchLegendLabel(rawLabel: string, maxChars = 24): string {
  const stripped = typographize(rawLabel)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*\([^)]*$/, '')
    .trim();
  const base = stripped || typographize(rawLabel).trim();
  if (base.length <= maxChars) {
    return base;
  }
  const withoutSuffix = base.replace(/\s+(?:Line|Branch|Lineage|Family)$/i, '').trim();
  if (withoutSuffix.length <= maxChars) {
    return withoutSuffix;
  }
  const cut = withoutSuffix.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s&]+$/, '')}…`;
}

function truncateLabelToPtWidth(label: string, maxWidthPt: number, fontSizePt: number): string {
  if (estimateSerifWidthPt(label, fontSizePt) <= maxWidthPt) {
    return label;
  }
  const budget = Math.max(18, maxWidthPt);
  let maxChars = label.length - 1;
  while (maxChars > 4) {
    const cut = label.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(' ');
    const wordSafe = lastSpace >= Math.floor(maxChars * 0.55) ? cut.slice(0, lastSpace) : cut;
    const candidate = `${wordSafe.replace(/[,;:\s(]+$/, '')}…`;
    if (estimateSerifWidthPt(candidate, fontSizePt) <= budget) {
      return candidate;
    }
    maxChars = Math.min(maxChars - 1, wordSafe.length - 1);
  }
  return `${label.slice(0, 4)}…`;
}

function normalizeBarName(fullName: string): string {
  let cleaned = cleanPersonDisplayName(fullName);
  if (cleaned.includes('(')) {
    cleaned = cleaned.replace(PARENS_PLACE_RE, '');
  }
  if (cleaned.includes('.')) {
    cleaned = cleaned.replace(INITIAL_JOIN_RE, '$1. $2');
  }
  if (cleaned.includes('Nystrom')) {
    cleaned = cleaned.replace(/\bNystrom\b/g, 'Nyström');
  }
  if (cleaned.includes('Hogkull')) {
    cleaned = cleaned.replace(/\bHogkull\b/g, 'Högkull');
  }
  if (cleaned.includes('Sjogren')) {
    cleaned = cleaned.replace(/\bSjogren\b/g, 'Sjögren');
  }
  return restoreNordicPlaceDiacritics(cleaned.trim());
}

type LabelPlacement = 'left' | 'right';

interface PreparedTimelineItem {
  readonly person: Person;
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly openEnd: boolean;
  readonly approxStart: boolean;
  readonly approxEnd: boolean;
  readonly color: string;
  readonly priority: number;
  readonly orderIdx: number;
  readonly suffix: string;
  readonly fullLabel: string;
  readonly fullW: number;
  compactLabel: string | null;
  compactW: number;
  initialedLabel: string | null;
  initialedW: number;
}

interface PreparedTimelineBucket {
  readonly color: string;
  readonly items: readonly PreparedTimelineItem[];
}

interface PreparedHistoricalMilestone {
  readonly year: number;
  readonly label: string;
  readonly shortLabel: string;
}

interface ConcurrencyBucket {
  readonly year: number;
  readonly count: number;
}

export interface PreparedBookTimelineData {
  readonly branchLegend: readonly BranchLegendEntry[];
  readonly datedCount: number;
  readonly minYear: number;
  readonly maxYear: number;
  readonly span: number;
  readonly earliestDatedStart: number;
  readonly allUniqueIds: boolean;
  readonly branchBuckets: readonly PreparedTimelineBucket[];
  readonly historicalMilestones: readonly PreparedHistoricalMilestone[];
  readonly concurrencyBuckets: readonly ConcurrencyBucket[];
  readonly peakCount: number;
}

function getCompactLabelAndWidth(item: PreparedTimelineItem): {
  readonly label: string;
  readonly width: number;
} {
  if (item.compactLabel === null) {
    const label = `${compactMiddleGivenNames(item.name)}${item.suffix}`;
    item.compactLabel = label;
    item.compactW = label === item.fullLabel ? item.fullW : estimateSerifWidthPt(label, 6.5);
  }
  return { label: item.compactLabel, width: item.compactW };
}

function getInitialedLabelAndWidth(item: PreparedTimelineItem): {
  readonly label: string;
  readonly width: number;
} {
  if (item.initialedLabel === null) {
    const label = `${initialedGivenNames(item.name)}${item.suffix}`;
    item.initialedLabel = label;
    item.initialedW =
      label === item.fullLabel
        ? item.fullW
        : label === item.compactLabel
          ? item.compactW
          : estimateSerifWidthPt(label, 6.5);
  }
  return { label: item.initialedLabel, width: item.initialedW };
}

/**
 * Precomputes trim-invariant timeline data (lifespan normalization, chronological sorting,
 * branch-color priority buckets, historical milestones, and 5-year concurrency sparkline buckets)
 * so multi-trim book compilation runs extraction and sorting once instead of once per trim preset.
 */
export function prepareBookTimelineData(
  people: readonly Person[],
  siteConfig?: KinloomSiteConfig
): PreparedBookTimelineData | null {
  const { legend: branchLegend, colorForPerson } = buildBranchLegend(people, siteConfig);

  const rawDated: Array<{
    readonly person: Person;
    readonly name: string;
    readonly start: number;
    readonly end: number;
    readonly openEnd: boolean;
    readonly approxStart: boolean;
    readonly approxEnd: boolean;
    readonly color: string;
  }> = [];

  for (const p of people) {
    const b = extractEdtfYear(p.birth_edtf);
    const d = extractEdtfYear(p.death_edtf);
    if (b === null && d === null) {
      continue;
    }
    const start = b ?? (d ?? 1800) - 55;
    const end = d ?? Math.min(start + 65, 2025);
    rawDated.push({
      person: p,
      name: normalizeBarName(p.full_name),
      start,
      end: Math.max(start + 2, end),
      openEnd: d === null,
      approxStart: b === null || (p.birth_edtf?.includes('~') ?? false),
      approxEnd: d === null || (p.death_edtf?.includes('~') ?? false),
      color: colorForPerson(p),
    });
  }

  if (rawDated.length === 0) {
    return null;
  }

  rawDated.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));

  const nameCounts = new Map<string, number>();
  const seenIds = new Set<string>();
  let allUniqueIds = true;
  let rawMin = rawDated[0]?.start ?? 1800;
  let rawMax = rawDated[0]?.end ?? 1800;

  for (const d of rawDated) {
    nameCounts.set(d.name, (nameCounts.get(d.name) ?? 0) + 1);
    if (allUniqueIds) {
      if (seenIds.has(d.person.id)) {
        allUniqueIds = false;
      } else {
        seenIds.add(d.person.id);
      }
    }
    if (d.start < rawMin) rawMin = d.start;
    if (d.end > rawMax) rawMax = d.end;
  }

  const minYear = Math.floor(rawMin / 25) * 25;
  // Avoid projecting a fictional 2050 future axis tick when present-day records end in 2026–2030.
  const maxYear = rawMax > 2025 && rawMax <= 2030 ? rawMax : Math.ceil(rawMax / 25) * 25;
  const span = Math.max(50, maxYear - minYear);
  const earliestDatedStart = rawDated[0]?.start ?? rawMin;
  const latestDatedEnd = rawMax;

  const featuredIds = new Set<string>();
  for (const pair of siteConfig?.featuredKinshipPairs ?? []) {
    if (pair.fromId) featuredIds.add(pair.fromId);
    if (pair.toId) featuredIds.add(pair.toId);
  }

  const bucketsByColor = new Map<string, PreparedTimelineItem[]>();
  const bucketOrder: PreparedTimelineBucket[] = [];

  for (let i = 0; i < rawDated.length; i += 1) {
    const d = rawDated[i];
    if (!d) continue;
    const isMononym = !d.name.includes(' ');
    const suffix = d.openEnd
      ? ` (b. ${d.start})`
      : isMononym
        ? ` (${d.start}–${d.end})`
        : (nameCounts.get(d.name) ?? 0) > 1
          ? ` (${d.start})`
          : '';
    const fullLabel = `${d.name}${suffix}`;
    const fullW = estimateSerifWidthPt(fullLabel, 6.5);

    const lg = (d.person.lineage_group ?? '').toLowerCase();
    let priority = 0;
    if (DIRECT_LINEAGE_RE.test(lg)) priority += 44;
    else if (DESCENDANT_SPOUSE_RE.test(lg)) priority += 34;
    else if (DESCENDANT_RE.test(lg)) priority += 32;
    else if (ANCESTOR_RE.test(lg)) priority += 22;
    if (featuredIds.has(d.person.id)) priority += 28;
    if (d.start === earliestDatedStart) priority += 22;
    if (d.end === latestDatedEnd) priority += 46;
    if (d.person.portrait_url || (d.person as { portrait_media_id?: string | null }).portrait_media_id) {
      priority += 18;
    }
    if (DESCENDANT_RE.test(lg) && d.end - d.start >= 70) {
      priority += 24;
    }
    if (!d.approxStart && !d.approxEnd) priority += 10;

    const preparedItem: PreparedTimelineItem = {
      person: d.person,
      name: d.name,
      start: d.start,
      end: d.end,
      openEnd: d.openEnd,
      approxStart: d.approxStart,
      approxEnd: d.approxEnd,
      color: d.color,
      priority,
      orderIdx: i,
      suffix,
      fullLabel,
      fullW,
      compactLabel: null,
      compactW: 0,
      initialedLabel: null,
      initialedW: 0,
    };

    let bucketItems = bucketsByColor.get(d.color);
    if (!bucketItems) {
      bucketItems = [];
      bucketsByColor.set(d.color, bucketItems);
      bucketOrder.push({ color: d.color, items: bucketItems });
    }
    bucketItems.push(preparedItem);
  }

  // Within each branch color, every candidate shares the same branchAdjust, so sorting once by
  // (priority DESC, start ASC, orderIdx ASC) preserves exact global selection order across all trims.
  for (const bucketItems of bucketsByColor.values()) {
    bucketItems.sort((a, b) => b.priority - a.priority || a.start - b.start || a.orderIdx - b.orderIdx);
  }

  const isNordicArchive = (siteConfig?.branches ?? []).some((b) =>
    NORDIC_BRANCH_RE.test(`${b.id} ${b.label}`)
  );
  const historicalMilestones = (
    isNordicArchive
      ? [
          { year: 1776, label: 'U.S. Independence', shortLabel: 'Independence' },
          { year: 1861, label: 'Civil War', shortLabel: 'Civil War' },
          { year: 1880, label: 'Nordic Emigration Peak', shortLabel: 'Emigration Peak' },
          { year: 1941, label: 'World War II', shortLabel: 'WWII' },
        ]
      : [
          { year: 1675, label: 'King Philip’s War', shortLabel: 'King Philip’s War' },
          { year: 1776, label: 'Independence', shortLabel: 'Independence' },
          { year: 1861, label: 'Civil War', shortLabel: 'Civil War' },
          { year: 1929, label: 'Depression', shortLabel: 'Depression' },
        ]
  ).filter((m) => m.year > minYear + 12 && m.year < maxYear - 12);

  const numBuckets = Math.floor((maxYear - minYear) / 5) + 1;
  const diff = new Int32Array(numBuckets + 1);
  for (const d of rawDated) {
    const kStart = Math.max(0, Math.ceil((d.start - minYear) / 5));
    const kEnd = Math.min(numBuckets - 1, Math.floor((d.end - minYear) / 5));
    if (kStart <= kEnd) {
      diff[kStart] = (diff[kStart] ?? 0) + 1;
      diff[kEnd + 1] = (diff[kEnd + 1] ?? 0) - 1;
    }
  }
  const concurrencyBuckets: ConcurrencyBucket[] = new Array<ConcurrencyBucket>(numBuckets);
  let running = 0;
  let peakCount = 1;
  for (let k = 0; k < numBuckets; k += 1) {
    running += diff[k] ?? 0;
    if (running > peakCount) peakCount = running;
    concurrencyBuckets[k] = { year: minYear + k * 5, count: running };
  }

  return {
    branchLegend,
    datedCount: rawDated.length,
    minYear,
    maxYear,
    span,
    earliestDatedStart,
    allUniqueIds,
    branchBuckets: bucketOrder,
    historicalMilestones,
    concurrencyBuckets,
    peakCount,
  };
}

interface SelectedTimelineBar {
  readonly item: PreparedTimelineItem;
  readonly x1: number;
  readonly x2: number;
  readonly labelText: string;
  readonly labelWidthPt: number;
  readonly placement: LabelPlacement;
  readonly blockStart: number;
  readonly blockEnd: number;
  readonly blockEndPlus7: number;
  track: number;
  col: number;
}

/**
 * Renders a prepared synoptic timeline dataset for a specific book trim preset.
 */
export function renderPreparedBookTimelineSvg(
  prepared: PreparedBookTimelineData | null,
  options?: BookTimelineSvgOptions
): string {
  if (!prepared || prepared.datedCount === 0) {
    return '';
  }

  const trimPreset: BookTrimPresetId = options?.trimPreset ?? 'us-letter-landscape';
  const profile = BOOK_TIMELINE_PROFILES[trimPreset];
  const {
    branchLegend,
    datedCount,
    minYear,
    maxYear,
    span,
    earliestDatedStart,
    allUniqueIds,
    branchBuckets,
    historicalMilestones,
    concurrencyBuckets,
    peakCount,
  } = prepared;

  const { width, height, axisTop, lanesTop, lanesBottom, maxTracks, maxRowHeight, sparkTop, sparkBottom } =
    profile;
  const isNarrowCanvas = width <= 380;
  const plotLeft = 6;
  const plotRight = width - 6;
  const plotW = plotRight - plotLeft;
  const safeLabelLeft = plotLeft + 2;
  const safeLabelRight = plotRight - 3;
  const lateEraThreshold = minYear + span * 0.66;
  const lateTrackThreshold = earliestDatedStart + 40;

  const xOf = (year: number): number => plotLeft + ((year - minYear) / span) * plotW;

  // Reusable flat typed-array lane buffers for zero-allocation feasibility trials in Phase A + B.
  // Committed segment coordinates live in `committedStarts` / `committedEndsPlus7` and prefix
  // snapshots (`prefixLaneLens`, `prefixLastTrackByCol`, `prefixMaxCol`) are rebuilt only on bar
  // admissions, so candidate feasibility checks never copy prefix coordinates.
  let laneCap = 16;
  let committedStarts = new Float64Array(maxTracks * laneCap);
  let committedEndsPlus7 = new Float64Array(maxTracks * laneCap);
  let trialStarts = new Float64Array(maxTracks * laneCap);
  let trialEndsPlus7 = new Float64Array(maxTracks * laneCap);
  const laneLens = new Int32Array(maxTracks);
  let colStride = 16;
  let lastTrackByCol = new Int32Array(colStride);
  lastTrackByCol.fill(-1);
  let maxColUsed = -1;
  let lastAssignedCol = 0;
  let trialTracks = new Int32Array(64);
  let trialCols = new Int32Array(64);

  let prefixCap = 64;
  let prefixLaneLens = new Int32Array(prefixCap * maxTracks);
  let prefixLastTrackByCol = new Int32Array(prefixCap * colStride);
  prefixLastTrackByCol.fill(-1);
  let prefixMaxCol = new Int32Array(prefixCap);
  prefixMaxCol.fill(-1);

  // Integer-pixel pigeonhole density counters (strict interior coverage of [px, px + 1)) plus
  // prefix sums of saturated pixels for O(1) exact range-saturation queries across [cStart..cEnd].
  const covLen = Math.ceil(plotRight) + 16;
  const allCov = new Int16Array(covLen);
  const lateCov = new Int16Array(covLen);
  const allSatPrefix = new Int32Array(covLen + 1);
  const lateSatPrefix = new Int32Array(covLen + 1);
  let hasAnyAllSat = false;
  let hasAnyLateSat = false;

  const growLaneCap = (minCap: number): void => {
    const oldCap = laneCap;
    let nextCap = oldCap * 2;
    while (nextCap < minCap) {
      nextCap *= 2;
    }
    const nextCommittedStarts = new Float64Array(maxTracks * nextCap);
    const nextCommittedEnds = new Float64Array(maxTracks * nextCap);
    const nextTrialStarts = new Float64Array(maxTracks * nextCap);
    const nextTrialEnds = new Float64Array(maxTracks * nextCap);
    for (let t = 0; t < maxTracks; t += 1) {
      const oldBase = t * oldCap;
      const newBase = t * nextCap;
      nextCommittedStarts.set(committedStarts.subarray(oldBase, oldBase + oldCap), newBase);
      nextCommittedEnds.set(committedEndsPlus7.subarray(oldBase, oldBase + oldCap), newBase);
      nextTrialStarts.set(trialStarts.subarray(oldBase, oldBase + oldCap), newBase);
      nextTrialEnds.set(trialEndsPlus7.subarray(oldBase, oldBase + oldCap), newBase);
    }
    committedStarts = nextCommittedStarts;
    committedEndsPlus7 = nextCommittedEnds;
    trialStarts = nextTrialStarts;
    trialEndsPlus7 = nextTrialEnds;
    laneCap = nextCap;
  };

  const ensurePrefixCapacity = (neededEntries: number, neededColStride: number): void => {
    if (neededEntries <= prefixCap && neededColStride <= colStride) {
      return;
    }
    while (prefixCap < neededEntries) {
      prefixCap *= 2;
    }
    while (colStride < neededColStride) {
      colStride *= 2;
    }
    prefixLaneLens = new Int32Array(prefixCap * maxTracks);
    prefixLastTrackByCol = new Int32Array(prefixCap * colStride);
    prefixMaxCol = new Int32Array(prefixCap);
    if (lastTrackByCol.length < colStride) {
      lastTrackByCol = new Int32Array(colStride);
    }
  };

  const rebuildCommittedCache = (selectedChrono: readonly SelectedTimelineBar[], fromIdx = 0): void => {
    const m = selectedChrono.length;
    let maxColNeeded = 0;
    for (let i = 0; i < m; i += 1) {
      const c = selectedChrono[i]?.col ?? 0;
      if (c > maxColNeeded) maxColNeeded = c;
    }
    let fullRebuild = fromIdx === 0;
    if (maxColNeeded + 2 > laneCap) {
      growLaneCap(maxColNeeded + 2);
      fullRebuild = true;
    }
    if (m + 1 > prefixCap || maxColNeeded + 2 > colStride) {
      ensurePrefixCapacity(m + 1, maxColNeeded + 2);
      fullRebuild = true;
    }

    const startI = fullRebuild ? 0 : fromIdx;
    if (startI === 0) {
      prefixLaneLens.fill(0, 0, maxTracks);
      prefixLastTrackByCol.fill(-1, 0, colStride);
      prefixMaxCol[0] = -1;
    }

    for (let i = startI; i < m; i += 1) {
      const bar = selectedChrono[i];
      if (!bar) continue;
      const t = bar.track;
      const c = bar.col;
      const segIdx = t * laneCap + c;
      committedStarts[segIdx] = bar.blockStart;
      committedEndsPlus7[segIdx] = bar.blockEndPlus7;

      const prevLensBase = i * maxTracks;
      const nextLensBase = (i + 1) * maxTracks;
      prefixLaneLens.copyWithin(nextLensBase, prevLensBase, prevLensBase + maxTracks);
      prefixLaneLens[nextLensBase + t] = c + 1;

      const prevColBase = i * colStride;
      const nextColBase = (i + 1) * colStride;
      prefixLastTrackByCol.copyWithin(nextColBase, prevColBase, prevColBase + colStride);
      prefixLastTrackByCol[nextColBase + c] = t;
      const prevMax = prefixMaxCol[i] as number;
      prefixMaxCol[i + 1] = Math.max(c, prevMax);
    }
  };

  const findCandidateTrackInPrefix = (
    prefixIdx: number,
    startYear: number,
    blockStart: number,
    blockEndPlus7: number
  ): number => {
    const minAllowedTrack = startYear > lateTrackThreshold ? 1 : 0;
    const lensBase = prefixIdx * maxTracks;
    const colBase = prefixIdx * colStride;
    const pMaxCol = prefixMaxCol[prefixIdx] as number;
    let chosen = -1;
    let bestCol = Number.POSITIVE_INFINITY;

    for (let t = minAllowedTrack; t < maxTracks; t += 1) {
      const colIdx = prefixLaneLens[lensBase + t] as number;
      if (colIdx >= bestCol) continue;
      const minTrackForCol = colIdx <= pMaxCol ? (prefixLastTrackByCol[colBase + colIdx] as number) + 1 : 0;
      if (t < minTrackForCol) continue;

      if (colIdx === 0) {
        lastAssignedCol = 0;
        return t;
      }

      const rowBase = t * laneCap;
      let collides = false;
      for (let k = 0; k < colIdx; k += 1) {
        const segS = committedStarts[rowBase + k] as number;
        const segEPlus7 = committedEndsPlus7[rowBase + k] as number;
        if (!(blockEndPlus7 <= segS || blockStart >= segEPlus7)) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        bestCol = colIdx;
        chosen = t;
      }
    }

    if (chosen !== -1) {
      lastAssignedCol = bestCol;
    }
    return chosen;
  };

  const assignTrackTrial = (
    prefixLensBase: number,
    startYear: number,
    blockStart: number,
    blockEndPlus7: number
  ): number => {
    const minAllowedTrack = startYear > lateTrackThreshold ? 1 : 0;
    let chosen = -1;
    let bestCol = Number.POSITIVE_INFINITY;

    for (let t = minAllowedTrack; t < maxTracks; t += 1) {
      const colIdx = laneLens[t] as number;
      if (colIdx >= bestCol) continue;
      const minTrackForCol = colIdx <= maxColUsed ? (lastTrackByCol[colIdx] as number) + 1 : 0;
      if (t < minTrackForCol) continue;

      if (colIdx === 0) {
        chosen = t;
        break;
      }

      const rowBase = t * laneCap;
      const prefixLen = prefixLaneLens[prefixLensBase + t] as number;
      let collides = false;
      for (let k = 0; k < prefixLen; k += 1) {
        const segS = committedStarts[rowBase + k] as number;
        const segEPlus7 = committedEndsPlus7[rowBase + k] as number;
        if (!(blockEndPlus7 <= segS || blockStart >= segEPlus7)) {
          collides = true;
          break;
        }
      }
      if (!collides) {
        for (let k = prefixLen; k < colIdx; k += 1) {
          const segS = trialStarts[rowBase + k] as number;
          const segEPlus7 = trialEndsPlus7[rowBase + k] as number;
          if (!(blockEndPlus7 <= segS || blockStart >= segEPlus7)) {
            collides = true;
            break;
          }
        }
      }
      if (!collides) {
        bestCol = colIdx;
        chosen = t;
      }
    }

    if (chosen === -1) {
      return -1;
    }

    const assignedCol = laneLens[chosen] as number;
    if (assignedCol >= laneCap) {
      growLaneCap(assignedCol + 1);
    }
    const writeIdx = chosen * laneCap + assignedCol;
    trialStarts[writeIdx] = blockStart;
    trialEndsPlus7[writeIdx] = blockEndPlus7;
    laneLens[chosen] = assignedCol + 1;

    if (assignedCol >= lastTrackByCol.length) {
      const grown = new Int32Array(Math.max(lastTrackByCol.length * 2, assignedCol + 1));
      grown.fill(-1);
      grown.set(lastTrackByCol);
      lastTrackByCol = grown;
    }
    lastTrackByCol[assignedCol] = chosen;
    if (assignedCol > maxColUsed) {
      maxColUsed = assignedCol;
    }
    lastAssignedCol = assignedCol;
    return chosen;
  };

  /**
   * Deterministic monotonic chronological track allocator shared by BOTH candidate admission (Phase A)
   * and final rendering (Phase B):
   * 1. Every admitted candidate is guaranteed to fit in the final layout (zero Phase-A -> Phase-B silent drops).
   * 2. Within every horizontal column index `c = lane.length`, track indices strictly increase
   *    (`t > lastTrackByCol[c]`), making vertical chronological inversions impossible across all trims.
   * Prefix snapshots and committed track segments are read directly without copying prefix coordinates.
   */
  let admittedCandTrack = 0;
  let admittedCandCol = 0;
  const canAllocateWithCandidate = (
    selectedChrono: readonly SelectedTimelineBar[],
    insertIdx: number,
    candStart: number,
    candBlockStart: number,
    candBlockEndPlus7: number
  ): boolean => {
    // O(1) sound pigeonhole range-saturation rejection across every integer pixel in [cStart..cEnd]
    if (hasAnyAllSat || (hasAnyLateSat && candStart > lateTrackThreshold)) {
      const cStart = Math.max(0, Math.ceil(candBlockStart));
      const cEnd = Math.min(covLen - 1, Math.floor(candBlockEndPlus7) - 1);
      if (cStart <= cEnd) {
        if (hasAnyAllSat && (allSatPrefix[cEnd + 1] as number) > (allSatPrefix[cStart] as number)) {
          return false;
        }
        if (
          hasAnyLateSat &&
          candStart > lateTrackThreshold &&
          (lateSatPrefix[cEnd + 1] as number) > (lateSatPrefix[cStart] as number)
        ) {
          return false;
        }
      }
    }

    const candTrack = findCandidateTrackInPrefix(insertIdx, candStart, candBlockStart, candBlockEndPlus7);
    if (candTrack === -1) {
      return false;
    }
    admittedCandTrack = candTrack;
    admittedCandCol = lastAssignedCol;

    const n = selectedChrono.length;
    const suffixLen = n - insertIdx;
    if (suffixLen === 0) {
      return true;
    }

    const prefixLensBase = insertIdx * maxTracks;
    for (let t = 0; t < maxTracks; t += 1) {
      laneLens[t] = prefixLaneLens[prefixLensBase + t] as number;
    }
    const pMaxCol = prefixMaxCol[insertIdx] as number;
    const colBase = insertIdx * colStride;
    for (let c = 0; c <= pMaxCol; c += 1) {
      lastTrackByCol[c] = prefixLastTrackByCol[colBase + c] as number;
    }
    maxColUsed = pMaxCol;

    if (admittedCandCol >= laneCap) {
      growLaneCap(admittedCandCol + 1);
    }
    const candWriteIdx = admittedCandTrack * laneCap + admittedCandCol;
    trialStarts[candWriteIdx] = candBlockStart;
    trialEndsPlus7[candWriteIdx] = candBlockEndPlus7;
    laneLens[admittedCandTrack] = admittedCandCol + 1;
    if (admittedCandCol >= lastTrackByCol.length) {
      const grown = new Int32Array(Math.max(lastTrackByCol.length * 2, admittedCandCol + 1));
      grown.fill(-1);
      grown.set(lastTrackByCol);
      lastTrackByCol = grown;
    }
    lastTrackByCol[admittedCandCol] = admittedCandTrack;
    if (admittedCandCol > maxColUsed) {
      maxColUsed = admittedCandCol;
    }

    if (suffixLen > trialTracks.length) {
      const nextSize = Math.max(trialTracks.length * 2, suffixLen);
      trialTracks = new Int32Array(nextSize);
      trialCols = new Int32Array(nextSize);
    }
    for (let j = 0; j < suffixLen; j += 1) {
      const bar = selectedChrono[insertIdx + j];
      if (!bar) continue;
      const t = assignTrackTrial(prefixLensBase, bar.item.start, bar.blockStart, bar.blockEndPlus7);
      if (t === -1) {
        return false;
      }
      trialTracks[j] = t;
      trialCols[j] = lastAssignedCol;
    }
    return true;
  };

  const numBuckets = branchBuckets.length;
  const bucketCursors = new Int32Array(numBuckets);
  const bucketSelectedCounts = new Int32Array(numBuckets);
  const processedIds = allUniqueIds ? null : new Set<string>();
  const selectedChrono: SelectedTimelineBar[] = [];
  rebuildCommittedCache(selectedChrono);

  // Binary max-heap over non-empty branch buckets: O(N log B) instead of O(N * B)
  const bucketHeap = new Int32Array(numBuckets);
  const bucketTopScore = new Float64Array(numBuckets);
  const bucketTopItem: Array<PreparedTimelineItem | null> = new Array(numBuckets).fill(null);
  let heapSize = 0;

  const advanceBucketTop = (b: number): boolean => {
    const bucket = branchBuckets[b];
    if (!bucket) {
      bucketTopItem[b] = null;
      return false;
    }
    const items = bucket.items;
    let cursor = bucketCursors[b] as number;
    if (processedIds) {
      while (cursor < items.length) {
        const maybe = items[cursor];
        if (!maybe || !processedIds.has(maybe.person.id)) break;
        cursor += 1;
      }
      bucketCursors[b] = cursor;
    }
    if (cursor >= items.length) {
      bucketTopItem[b] = null;
      return false;
    }
    const cand = items[cursor] ?? null;
    if (!cand) {
      bucketTopItem[b] = null;
      return false;
    }
    const bCount = bucketSelectedCounts[b] as number;
    const branchAdjust = bCount === 0 ? 55 : -Math.min(45, bCount * 6);
    bucketTopItem[b] = cand;
    bucketTopScore[b] = cand.priority + branchAdjust;
    return true;
  };

  const bucketBeats = (a: number, b: number): boolean => {
    const scoreA = bucketTopScore[a] as number;
    const scoreB = bucketTopScore[b] as number;
    if (scoreA !== scoreB) {
      return scoreA > scoreB;
    }
    const itemA = bucketTopItem[a];
    const itemB = bucketTopItem[b];
    if (!itemA || !itemB) {
      return Boolean(itemA);
    }
    if (itemA.start !== itemB.start) {
      return itemA.start < itemB.start;
    }
    return itemA.orderIdx < itemB.orderIdx;
  };

  const heapSiftDown = (idx: number): void => {
    let i = idx;
    for (;;) {
      const left = (i << 1) + 1;
      if (left >= heapSize) break;
      const right = left + 1;
      let best = left;
      if (right < heapSize && bucketBeats(bucketHeap[right] as number, bucketHeap[left] as number)) {
        best = right;
      }
      if (!bucketBeats(bucketHeap[best] as number, bucketHeap[i] as number)) {
        break;
      }
      const tmp = bucketHeap[i] as number;
      bucketHeap[i] = bucketHeap[best] as number;
      bucketHeap[best] = tmp;
      i = best;
    }
  };

  for (let b = 0; b < numBuckets; b += 1) {
    if (advanceBucketTop(b)) {
      bucketHeap[heapSize] = b;
      heapSize += 1;
    }
  }
  for (let i = (heapSize >> 1) - 1; i >= 0; i -= 1) {
    heapSiftDown(i);
  }

  while (heapSize > 0) {
    const bestBucketIdx = bucketHeap[0] as number;
    const bestItem = bucketTopItem[bestBucketIdx];
    if (!bestItem) {
      heapSize -= 1;
      if (heapSize > 0) {
        bucketHeap[0] = bucketHeap[heapSize] as number;
        heapSiftDown(0);
      }
      continue;
    }
    if (processedIds?.has(bestItem.person.id)) {
      if (advanceBucketTop(bestBucketIdx)) {
        heapSiftDown(0);
      } else {
        heapSize -= 1;
        if (heapSize > 0) {
          bucketHeap[0] = bucketHeap[heapSize] as number;
          heapSiftDown(0);
        }
      }
      continue;
    }

    bucketCursors[bestBucketIdx] = (bucketCursors[bestBucketIdx] as number) + 1;
    if (processedIds) {
      processedIds.add(bestItem.person.id);
    }

    const x1 = xOf(bestItem.start);
    const x2 = Math.max(x1 + 8, xOf(bestItem.end));
    const rightAvail = safeLabelRight - (x2 + 5);
    const leftAvail = x1 - 5 - safeLabelLeft;

    let displayLabel = bestItem.fullLabel;
    let labelWidthPt = bestItem.fullW;
    let placement: LabelPlacement = 'right';

    if (rightAvail >= bestItem.fullW) {
      displayLabel = bestItem.fullLabel;
      labelWidthPt = bestItem.fullW;
      placement = 'right';
    } else {
      const compact = getCompactLabelAndWidth(bestItem);
      if (rightAvail >= compact.width) {
        displayLabel = compact.label;
        labelWidthPt = compact.width;
        placement = 'right';
      } else {
        const initialed = getInitialedLabelAndWidth(bestItem);
        const isLateEraBar = bestItem.start >= lateEraThreshold;
        if (rightAvail >= initialed.width) {
          displayLabel = initialed.label;
          labelWidthPt = initialed.width;
          placement = 'right';
        } else if (isLateEraBar && leftAvail >= initialed.width) {
          // Late-era bars near the right edge ALWAYS place labels cleanly to the left of their bar
          // (never painting across the middle of their own lifespan bar)
          if (!isNarrowCanvas && compact.width <= 84 && leftAvail >= compact.width) {
            displayLabel = compact.label;
            labelWidthPt = compact.width;
          } else {
            displayLabel = initialed.label;
            labelWidthPt = initialed.width;
          }
          placement = 'left';
        } else if (leftAvail >= bestItem.fullW) {
          displayLabel = bestItem.fullLabel;
          labelWidthPt = bestItem.fullW;
          placement = 'left';
        } else if (leftAvail >= compact.width) {
          displayLabel = compact.label;
          labelWidthPt = compact.width;
          placement = 'left';
        } else if (leftAvail >= initialed.width) {
          displayLabel = initialed.label;
          labelWidthPt = initialed.width;
          placement = 'left';
        } else {
          placement = leftAvail >= rightAvail ? 'left' : 'right';
          const availPt = placement === 'left' ? leftAvail : rightAvail;
          displayLabel = truncateLabelToPtWidth(compact.label, availPt, 6.5);
          labelWidthPt = estimateSerifWidthPt(displayLabel, 6.5);
        }
      }
    }

    const haloPad = labelWidthPt + 7;
    const blockStart = placement === 'left' ? Math.max(plotLeft, x1 - haloPad) : x1;
    const blockEnd = placement === 'right' ? Math.min(plotRight, x2 + haloPad) : x2;

    // Upper-bound binary search preserves stable chronological `(start ASC, end ASC)` ordering
    let lo = 0;
    let hi = selectedChrono.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const prev = selectedChrono[mid];
      if (!prev) break;
      const cmp = prev.item.start - bestItem.start || prev.item.end - bestItem.end;
      if (cmp <= 0) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const insertIdx = lo;

    const blockEndPlus7 = blockEnd + 7;
    if (canAllocateWithCandidate(selectedChrono, insertIdx, bestItem.start, blockStart, blockEndPlus7)) {
      const suffixLen = selectedChrono.length - insertIdx;
      for (let j = 0; j < suffixLen; j += 1) {
        const bar = selectedChrono[insertIdx + j];
        if (!bar) continue;
        bar.track = trialTracks[j] as number;
        bar.col = trialCols[j] as number;
      }
      selectedChrono.splice(insertIdx, 0, {
        item: bestItem,
        x1,
        x2,
        labelText: displayLabel,
        labelWidthPt,
        placement,
        blockStart,
        blockEnd,
        blockEndPlus7,
        track: admittedCandTrack,
        col: admittedCandCol,
      });
      bucketSelectedCounts[bestBucketIdx] = (bucketSelectedCounts[bestBucketIdx] as number) + 1;
      const pStart = Math.max(0, Math.ceil(blockStart));
      const pEnd = Math.min(covLen - 1, Math.floor(blockEndPlus7) - 1);
      const isLate = bestItem.start > lateTrackThreshold;
      const lateLimit = maxTracks - 1;
      let newAllSat = false;
      let newLateSat = false;
      for (let px = pStart; px <= pEnd; px += 1) {
        const nextAll = (allCov[px] as number) + 1;
        allCov[px] = nextAll;
        if (nextAll === maxTracks) newAllSat = true;
        if (isLate) {
          const nextLate = (lateCov[px] as number) + 1;
          lateCov[px] = nextLate;
          if (nextLate === lateLimit) newLateSat = true;
        }
      }
      if (newAllSat) {
        hasAnyAllSat = true;
        let acc = 0;
        for (let px = 0; px < covLen; px += 1) {
          if ((allCov[px] as number) >= maxTracks) acc += 1;
          allSatPrefix[px + 1] = acc;
        }
      }
      if (newLateSat) {
        hasAnyLateSat = true;
        let acc = 0;
        for (let px = 0; px < covLen; px += 1) {
          if ((lateCov[px] as number) >= lateLimit) acc += 1;
          lateSatPrefix[px + 1] = acc;
        }
      }
      rebuildCommittedCache(selectedChrono, insertIdx);
    }

    if (advanceBucketTop(bestBucketIdx)) {
      heapSiftDown(0);
    } else {
      heapSize -= 1;
      if (heapSize > 0) {
        bucketHeap[0] = bucketHeap[heapSize] as number;
        heapSiftDown(0);
      }
    }
  }

  let maxTrack = -1;
  for (let i = 0; i < selectedChrono.length; i += 1) {
    const bar = selectedChrono[i];
    if (bar && bar.track > maxTrack) {
      maxTrack = bar.track;
    }
  }

  const lanesSpan = lanesBottom - lanesTop;
  const usedTracks = Math.max(1, maxTrack + 1);
  const rowH = Math.min(maxRowHeight, lanesSpan / usedTracks);
  const usedH = usedTracks * rowH;
  const lanesStart = lanesTop + Math.max(0, Math.round((lanesSpan - usedH) * 0.42));

  const gridParts: string[] = [];
  const step = isNarrowCanvas ? (span > 175 ? 50 : 25) : span > 260 ? 50 : 25;
  const firstTick = Math.ceil(minYear / step) * step;
  for (let y = firstTick; y <= maxYear; y += step) {
    const x = xOf(y);
    const isMajor = y % 100 === 0;
    const tickAnchor = x <= plotLeft + 10 ? 'start' : x >= plotRight - 10 ? 'end' : 'middle';
    gridParts.push(
      `<line x1="${x.toFixed(1)}" y1="${axisTop}" x2="${x.toFixed(1)}" y2="${sparkBottom}" stroke="${isMajor ? '#CBC1AE' : '#E5DEC9'}" stroke-width="${isMajor ? '0.75' : '0.55'}" />`,
      `<line x1="${x.toFixed(1)}" y1="${(axisTop - 2.6).toFixed(1)}" x2="${x.toFixed(1)}" y2="${axisTop}" stroke="${INK_NAVY}" stroke-width="${isMajor ? '0.8' : '0.6'}" opacity="${isMajor ? '0.75' : '0.45'}" />`,
      `<text x="${x.toFixed(1)}" y="${axisTop - 6.8}" text-anchor="${tickAnchor}" font-family="${MONO_FONT}" font-size="6.8" font-weight="${isMajor ? '600' : '400'}" fill="${isMajor ? INK_NAVY : INK_MUTED}">${y}</text>`
    );
  }

  const milestoneXs = historicalMilestones.map((m) => xOf(m.year));
  const placedMilestoneBoxes: Array<{ left: number; right: number }> = [];
  const milestoneParts: string[] = [];

  historicalMilestones.forEach((m, idx) => {
    const x = milestoneXs[idx] ?? xOf(m.year);
    const nextX = milestoneXs[idx + 1];
    const candidates = m.shortLabel !== m.label ? [m.label, m.shortLabel] : [m.label];

    let chosenRender: {
      text: string;
      anchor: 'start' | 'end';
      labelX: number;
      haloX: number;
      haloW: number;
    } | null = null;

    for (const candText of candidates) {
      const textW = estimateSerifWidthPt(candText, 6.3);
      const haloW = textW + 4.2;
      const preferLeft = Boolean(nextX !== undefined && nextX - x < haloW + 7);
      const sideOrder: readonly ('start' | 'end')[] = preferLeft ? ['end', 'start'] : ['start', 'end'];

      for (const anchor of sideOrder) {
        const labelX = anchor === 'end' ? x - 3.5 : x + 3;
        const haloX = anchor === 'end' ? labelX - haloW + 1.6 : labelX - 1.6;
        const boxLeft = haloX;
        const boxRight = haloX + haloW;
        if (boxLeft < plotLeft + 1 || boxRight > plotRight - 1) {
          continue;
        }
        const overlapsExistingBox = placedMilestoneBoxes.some(
          (b) => boxLeft < b.right + 2 && boxRight > b.left - 2
        );
        const crossesOtherLine = milestoneXs.some(
          (otherX, otherIdx) => otherIdx !== idx && otherX > boxLeft - 1 && otherX < boxRight + 1
        );
        if (!overlapsExistingBox && !crossesOtherLine) {
          chosenRender = { text: candText, anchor, labelX, haloX, haloW };
          break;
        }
      }
      if (chosenRender) {
        break;
      }
    }

    if (chosenRender) {
      placedMilestoneBoxes.push({
        left: chosenRender.haloX,
        right: chosenRender.haloX + chosenRender.haloW,
      });
      milestoneParts.push(`<g>
      <line x1="${x.toFixed(1)}" y1="${axisTop + 1}" x2="${x.toFixed(1)}" y2="${lanesBottom}" stroke="${GOLD}" stroke-width="0.6" stroke-dasharray="2 2.5" opacity="0.72" />
      <rect x="${chosenRender.haloX.toFixed(1)}" y="${(axisTop + 2.6).toFixed(1)}" width="${chosenRender.haloW.toFixed(1)}" height="8.4" rx="1.2" fill="${PAPER}" opacity="0.93" />
      <text x="${chosenRender.labelX.toFixed(1)}" y="${axisTop + 9.5}" text-anchor="${chosenRender.anchor}" font-family="${SERIF_FONT}" font-size="6.3" font-style="italic" fill="#7D6238">${escapeXml(chosenRender.text)}</text>
    </g>`);
    } else {
      milestoneParts.push(
        `<line x1="${x.toFixed(1)}" y1="${axisTop + 1}" x2="${x.toFixed(1)}" y2="${lanesBottom}" stroke="${GOLD}" stroke-width="0.6" stroke-dasharray="2 2.5" opacity="0.55" />`
      );
    }
  });

  const barParts = selectedChrono.map((bar) => {
    const item = bar.item;
    const y = lanesStart + bar.track * rowH + rowH * 0.5;
    const barH = 3.8;
    const haloW = bar.labelWidthPt + 4.4;
    const labelX = bar.placement === 'left' ? bar.x1 - 5 : bar.x2 + 5;
    const anchor = bar.placement === 'left' ? 'end' : 'start';
    const rawHaloX = bar.placement === 'left' ? labelX - haloW + 1.8 : labelX - 1.8;
    const haloX =
      bar.placement === 'left'
        ? Math.max(1, Math.min(bar.x1 - haloW - 1.5, rawHaloX))
        : Math.max(bar.x2 + 1.5, Math.min(width - haloW - 1, rawHaloX));
    return `<g>
      ${
        item.openEnd
          ? `<rect x="${bar.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${Math.max(8, (bar.x2 - bar.x1) * 0.62).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="0.82" /><line x1="${(bar.x1 + Math.max(8, (bar.x2 - bar.x1) * 0.62) + 1).toFixed(1)}" y1="${y.toFixed(1)}" x2="${bar.x2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${item.color}" stroke-width="1.6" stroke-dasharray="2.5 2" opacity="0.6" />`
          : `<rect x="${bar.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${(bar.x2 - bar.x1).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="${item.approxStart || item.approxEnd ? '0.74' : '0.94'}" />`
      }
      <rect x="${haloX.toFixed(1)}" y="${(y - 4.6).toFixed(1)}" width="${haloW.toFixed(1)}" height="8.6" rx="1.2" fill="${PAPER}" opacity="0.94" />
      <text x="${labelX.toFixed(1)}" y="${(y + 2.2).toFixed(1)}" text-anchor="${anchor}" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_DARK}">${escapeXml(bar.labelText)}</text>
    </g>`;
  });

  const sparkCoords = concurrencyBuckets.map((b) => {
    const x = xOf(b.year);
    const y = sparkBottom - (b.count / peakCount) * (sparkBottom - sparkTop - 12);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPath = `M ${xOf(minYear).toFixed(1)},${sparkBottom} L ${sparkCoords.join(' L ')} L ${xOf(maxYear).toFixed(1)},${sparkBottom} Z`;
  const linePath = `M ${sparkCoords.join(' L ')}`;
  const scopeTag = options?.scopeLabel?.trim();
  const concLabel = isNarrowCanvas
    ? scopeTag
      ? `CONCURRENT LIVES (${datedCount.toLocaleString('en-US')} IN VOL. · PEAK: ${peakCount} · ${selectedChrono.length} SHOWN)`
      : `CONCURRENT LIVES (${datedCount} DATED · PEAK: ${peakCount} · ${selectedChrono.length} SHOWN)`
    : scopeTag
      ? `CONCURRENT DOCUMENTED RELATIVES (${datedCount.toLocaleString('en-US')} DATED LIVES ${scopeTag.toUpperCase()} · PEAK: ${peakCount} · ${selectedChrono.length} REPRESENTATIVE BARS SHOWN)`
      : `CONCURRENT DOCUMENTED RELATIVES (ALL ${datedCount} DATED LIVES · PEAK: ${peakCount} · ${selectedChrono.length} REPRESENTATIVE BARS SHOWN)`;
  const concHaloW = Math.min(plotW - 4, concLabel.length * 3.74 + 5);

  const renderedBranchColors = new Set(selectedChrono.map((bar) => bar.item.color));
  const legendItems = branchLegend.filter((item) => renderedBranchColors.has(item.color)).slice(0, 4);
  const legendFontPt = isNarrowCanvas ? 6.1 : 6.4;
  const legendGap = isNarrowCanvas ? 8.5 : 15;
  let formattedLegend = legendItems.map((item) => {
    const text = formatTimelineBranchLegendLabel(item.label, 24);
    const estW = 9.0 + estimateSerifWidthPt(text, legendFontPt);
    return { color: item.color, text, estW };
  });
  let totalLegendW =
    formattedLegend.reduce((sum, it) => sum + it.estW, 0) +
    Math.max(0, formattedLegend.length - 1) * legendGap;
  if (totalLegendW > plotW) {
    formattedLegend = legendItems.map((item) => {
      const text = formatTimelineBranchLegendLabel(item.label, isNarrowCanvas ? 13 : 20);
      const estW = 9.0 + estimateSerifWidthPt(text, legendFontPt);
      return { color: item.color, text, estW };
    });
    totalLegendW =
      formattedLegend.reduce((sum, it) => sum + it.estW, 0) +
      Math.max(0, formattedLegend.length - 1) * legendGap;
  }
  const legendStartX = Math.max(plotLeft, plotRight - totalLegendW);
  const legendY = isNarrowCanvas ? 12.8 : 11.4;
  let legendCursorX = 0;
  const legendNodes = formattedLegend.map((it) => {
    const node = `<rect x="${legendCursorX.toFixed(1)}" y="-5.5" width="7" height="3.8" rx="1" fill="${it.color}" /><text x="${(legendCursorX + 9.0).toFixed(1)}" y="-1.8" font-family="${SERIF_FONT}" font-size="${legendFontPt}" fill="${INK_MUTED}">${escapeXml(it.text)}</text>`;
    legendCursorX += it.estW + legendGap;
    return node;
  });

  return `<svg class="book-timeline-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Synoptic family lifespan timeline">
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <line x1="${plotLeft}" y1="${axisTop}" x2="${plotRight}" y2="${axisTop}" stroke="${INK_NAVY}" stroke-width="0.85" />
    ${gridParts.join('\n')}
    ${milestoneParts.join('\n')}
    ${barParts.join('\n')}
    <line x1="${plotLeft}" y1="${sparkTop - 4}" x2="${plotRight}" y2="${sparkTop - 4}" stroke="${RULE}" stroke-width="0.6" />
    <line x1="${plotLeft}" y1="${sparkBottom}" x2="${plotRight}" y2="${sparkBottom}" stroke="${RULE}" stroke-width="0.6" />
    <path d="${areaPath}" fill="${INK_NAVY}" opacity="0.14" />
    <path d="${linePath}" fill="none" stroke="${INK_NAVY}" stroke-width="1.05" />
    <rect x="${(plotLeft + 2.5).toFixed(1)}" y="${(sparkTop - 0.8).toFixed(1)}" width="${Math.min(plotW - 8, concHaloW).toFixed(1)}" height="8.8" rx="1.2" fill="${PAPER}" opacity="0.94" />
    <text x="${(plotLeft + 4.5).toFixed(1)}" y="${sparkTop + 6.2}" font-family="${MONO_FONT}" font-size="6.2" fill="${INK_MUTED}">${concLabel}</text>
    ${
      legendNodes.length > 0
        ? `<g transform="translate(${legendStartX.toFixed(1)}, ${legendY})">\n      ${legendNodes.join('')}\n    </g>`
        : ''
    }
  </svg>`;
}

/**
 * Renders a Tufte / Priestley-inspired Synoptic Lifespan & Demographic Concurrency SVG
 * at native 1:1 print-point `viewBox` dimensions for the requested book trim preset:
 * - Flush to page grid margins (no inset black bounding box)
 * - Native 1:1 point scale across all 6 trim presets so strokes stay >= 0.55pt and glyphs >= 6.2pt
 * - All labels placed cleanly in dark ink with accurate serif width halos and optical lane centering
 */
export function renderBookTimelineSvg(
  people: readonly Person[],
  siteConfig?: KinloomSiteConfig,
  options?: BookTimelineSvgOptions
): string {
  return renderPreparedBookTimelineSvg(prepareBookTimelineData(people, siteConfig), options);
}
