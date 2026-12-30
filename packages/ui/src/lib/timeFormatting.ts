import type {
  ArchiveBundle,
  ArchiveEvent,
  MigrationEraConfig,
  Place,
  TimePlaceLane,
  TimeSnapshot,
} from '@kinloom/core';
import {
  classifyMigrationStage,
  getCurrentReferenceYear,
  getPersonAliveYearBounds,
  parseTimeYearParam,
  TIME_MAX_YEAR,
  TIME_MIN_YEAR,
} from '@kinloom/core';

export interface ArchiveYearDensityPoint {
  readonly year: number;
  readonly aliveCount: number;
  readonly eventCount: number;
}

export interface RidgelineGeometry {
  readonly areaPath: string;
  readonly linePath: string;
  readonly activeX: number;
  readonly hasData: boolean;
}

export type TimeCategoryFilter = 'all' | 'cited' | 'milestones' | 'residence' | 'context';

export interface TimeSearchQueryState {
  readonly year: number | null;
  readonly category: TimeCategoryFilter;
  readonly era: string;
}

const VALID_TIME_CATEGORIES: ReadonlySet<TimeCategoryFilter> = new Set([
  'all',
  'cited',
  'milestones',
  'residence',
  'context',
]);

const NBSP = '\u00A0';

let cachedUsNumberFormat: Intl.NumberFormat | null = null;

export function formatUsNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return '0';
  }
  if (Number.isInteger(value)) {
    if (value === 0) {
      return Object.is(value, -0) ? '-0' : '0';
    }
    if (value > -1000 && value < 1000) {
      return String(value);
    }
    if (Number.isSafeInteger(value)) {
      const negative = value < 0;
      const digits = String(negative ? -value : value);
      const firstGroup = digits.length % 3 || 3;
      let out = digits.slice(0, firstGroup);
      for (let i = firstGroup; i < digits.length; i += 3) {
        out += `,${digits.slice(i, i + 3)}`;
      }
      return negative ? `-${out}` : out;
    }
  }
  cachedUsNumberFormat ??= new Intl.NumberFormat('en-US');
  return cachedUsNumberFormat.format(value);
}

export function formatCountWithUnit(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatUsNumber(count)}${NBSP}${count === 1 ? singular : plural}`;
}

export function formatYearSpan(
  startYear: number | string | null | undefined,
  endYear: number | string | null | undefined,
  fallback = 'Undated'
): string {
  const start =
    startYear === null ||
    startYear === undefined ||
    (typeof startYear === 'number' && !Number.isFinite(startYear))
      ? ''
      : String(startYear).trim();
  const end =
    endYear === null || endYear === undefined || (typeof endYear === 'number' && !Number.isFinite(endYear))
      ? ''
      : String(endYear).trim();
  if (!start && !end) {
    return fallback;
  }
  if (!start) {
    return end;
  }
  if (!end || start === end) {
    return start;
  }
  return `${start}–${end}`;
}

const MINUS_SIGN = '−';
const PRIME = '′';
const DOUBLE_PRIME = '″';

export type GeographicCoordinateStyle = 'decimal' | 'dms' | 'dms-prime' | 'signed-decimal' | 'signed-dms';

export function formatGeographicCoordinates(
  lat: number,
  lng: number,
  style: GeographicCoordinateStyle = 'decimal'
): string {
  const safeLat = Number.isFinite(lat) ? Math.max(-90, Math.min(90, lat)) : 0;
  const safeLng = Number.isFinite(lng) ? Math.max(-180, Math.min(180, lng)) : 0;
  const latHemi = safeLat >= 0 ? 'N' : 'S';
  const lngHemi = safeLng >= 0 ? 'E' : 'W';

  if (style === 'decimal') {
    return `${Math.abs(safeLat).toFixed(2)}°${latHemi}, ${Math.abs(safeLng).toFixed(2)}°${lngHemi}`;
  }

  if (style === 'signed-decimal') {
    const fmtSigned = (val: number): string => `${val < 0 ? MINUS_SIGN : ''}${Math.abs(val).toFixed(2)}°`;
    return `${fmtSigned(safeLat)}, ${fmtSigned(safeLng)}`;
  }

  const toDms = (absVal: number, minMark: string, secMark: string, spaced = false): string => {
    const totalSeconds = Math.round(absVal * 3600);
    const deg = Math.floor(totalSeconds / 3600);
    const rem = totalSeconds % 3600;
    const min = Math.floor(rem / 60);
    const sec = rem % 60;
    const mm = String(min).padStart(2, '0');
    const ss = String(sec).padStart(2, '0');
    return spaced ? `${deg}° ${mm}${minMark} ${ss}${secMark}` : `${deg}°${mm}${minMark}${ss}${secMark}`;
  };

  if (style === 'dms-prime') {
    return `${toDms(Math.abs(safeLat), PRIME, DOUBLE_PRIME)}${latHemi}, ${toDms(Math.abs(safeLng), PRIME, DOUBLE_PRIME)}${lngHemi}`;
  }

  if (style === 'signed-dms') {
    const fmtSignedDms = (val: number): string =>
      `${val < 0 ? MINUS_SIGN : ''}${toDms(Math.abs(val), PRIME, DOUBLE_PRIME, true)}`;
    return `${fmtSignedDms(safeLat)}, ${fmtSignedDms(safeLng)}`;
  }

  return `${toDms(Math.abs(safeLat), "'", '"')}${latHemi}, ${toDms(Math.abs(safeLng), "'", '"')}${lngHemi}`;
}

const COORDINATE_OR_MEASURE_RE =
  /(?:[-−]?\d{1,3}°(?:\s*\d{1,2}['′](?:\s*\d{1,2}(?:\.\d+)?["″])?)?(?:\s*[NSEW]\b)?|[-−]?\d{1,3}(?:\.\d+)?°(?:\s*[NSEW]\b)?|\b\d{1,3}['′](?:\s*\d{1,2}(?:\.\d+)?["″])?)/g;

function normalizeProtectedCoordinateToken(token: string): string {
  if (token.startsWith('-') && token.includes('°')) {
    return `${MINUS_SIGN}${token.slice(1)}`;
  }
  return token;
}

function smartenProseSegment(segment: string): string {
  return segment
    .replaceAll('...', '…')
    .replace(/-{2,}/g, (match) => (match.length === 2 ? '—' : match))
    .replaceAll(/\b(between)\s+(\d{4})\s*[-–]\s*(\d{2,4})\b/gi, '$1 $2 and $3')
    .replaceAll(/\b(from)\s+(\d{4})\s*[-–]\s*(\d{2,4})\b/gi, '$1 $2 to $3')
    .replaceAll(/\b(\d{4})-(\d{2,4})\b/g, '$1–$2')
    .replaceAll(/\b(1\d{2}0|20\d0)'s\b/g, '$1s')
    .replaceAll(/\bB\.C\.E\.(?=\s|$|[),.;:])/g, 'BCE')
    .replaceAll(/\bC\.E\.(?=\s|$|[),.;:])/g, 'CE')
    .replaceAll(/\bB\.C\.(?=\s|$|[),.;:])/g, 'BC')
    .replaceAll(/\bA\.D\.(?=\s|$|[),.;:])/g, 'AD')
    .replaceAll(/\b(\d{1,4})\s+AD\b/g, 'AD $1')
    .replaceAll(/(^|[\s([—–])"(?=\S)/g, '$1“')
    .replaceAll('"', '”')
    .replaceAll(/([\p{L}\p{N}])'([\p{L}\p{N}])/gu, '$1’$2')
    .replaceAll(/(^|[\s([—–])'(?=\d{2}s?\b)/g, '$1’')
    .replaceAll(/(^|[\s([—–])'(?=\p{L})/gu, '$1‘')
    .replaceAll(/([\p{L}.!?])'(?=[\s,.;:!?)\]}—–]|$)/gu, '$1’');
}

const MAX_ARCHIVAL_PROSE_CACHE_SIZE = 512;
const archivalProseCache = new Map<string, string>();

/**
 * Formats prose with curly quotes/apostrophes, typographic en-dashes on year ranges,
 * period-free era designations, and Unicode ellipses while strictly preserving straight
 * primes (°, ', ", ′, ″) and minus signs (−) on coordinates and measurements.
 */
export function formatArchivalProse(text: string): string {
  if (!text) {
    return '';
  }
  const cached = archivalProseCache.get(text);
  if (cached !== undefined) {
    return cached;
  }
  let result = '';
  let lastIndex = 0;
  COORDINATE_OR_MEASURE_RE.lastIndex = 0;
  for (const match of text.matchAll(COORDINATE_OR_MEASURE_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      result += smartenProseSegment(text.slice(lastIndex, idx));
    }
    result += normalizeProtectedCoordinateToken(match[0]);
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) {
    result += smartenProseSegment(text.slice(lastIndex));
  }
  if (archivalProseCache.size >= MAX_ARCHIVAL_PROSE_CACHE_SIZE) {
    const oldestKey = archivalProseCache.keys().next().value;
    if (oldestKey !== undefined) {
      archivalProseCache.delete(oldestKey);
    }
  }
  archivalProseCache.set(text, result);
  return result;
}

export function computeRangeValueFromPointer(params: {
  readonly clientX: number;
  readonly trackLeft: number;
  readonly trackWidth: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly thumbSizePx?: number;
}): number | null {
  const { clientX, trackLeft, trackWidth, min, max, step = 1, thumbSizePx = 16 } = params;
  if (!Number.isFinite(clientX) || !Number.isFinite(trackWidth) || trackWidth <= 0) {
    return null;
  }
  if (max <= min) {
    return min;
  }
  const inset = Math.min(thumbSizePx / 2, trackWidth * 0.25);
  const usableWidth = Math.max(1, trackWidth - inset * 2);
  const ratio = Math.max(0, Math.min(1, (clientX - (trackLeft + inset)) / usableWidth));
  const raw = min + ratio * (max - min);
  const safeStep = step > 0 ? step : 1;
  const snapped = min + Math.round((raw - min) / safeStep) * safeStep;
  return Math.max(min, Math.min(max, snapped));
}

export function ensureTerminalPunctuation(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  if (/\.{2}$/.test(trimmed) && !/\.{3}$/.test(trimmed)) {
    return trimmed.slice(0, -1);
  }
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function truncateAtWordBoundary(text: string, maxLength = 185): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  const slice = cleaned.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const boundary = lastSpace > Math.floor(maxLength * 0.55) ? slice.slice(0, lastSpace) : slice;
  const stripped = boundary.replace(/[\s,;:\-—–(]+$/u, '').replace(/\.{1,3}$/, '');
  return `${stripped}…`;
}

const COMMON_ABBREVIATION_END_RE =
  /(?:^|[\s(])(?:U\.S|U\.K|D\.C|St|Jr|Sr|Mr|Mrs|Ms|Hon|Gov|Gen|Col|Capt|Lt|Sgt|Rev|Dr|Prof|c|ca|est|calc|bef|aft)\.$/i;

export function extractFirstSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  const boundaryRe = /([.!?])(?=\s+|$)/g;
  for (const match of trimmed.matchAll(boundaryRe)) {
    const idx = match.index;
    if (idx === undefined) {
      continue;
    }
    const candidate = trimmed.slice(0, idx + 1);
    if (match[1] === '.' && COMMON_ABBREVIATION_END_RE.test(candidate)) {
      continue;
    }
    return candidate;
  }
  return trimmed;
}

export function cleanTimeActivityNote(
  note: string,
  sourceEvent?: ArchiveEvent | null,
  maxLength = 185
): string {
  const trimmed = note.replaceAll('...', '…').trim();
  if (!trimmed) {
    return '';
  }

  if (sourceEvent?.summary) {
    const rawSummary = sourceEvent.summary.replaceAll('...', '…').trim();
    const firstSentence = extractFirstSentence(rawSummary);
    if (
      trimmed.endsWith('…') &&
      firstSentence.length > maxLength &&
      firstSentence.startsWith(trimmed.slice(0, 24))
    ) {
      return formatArchivalProse(truncateAtWordBoundary(firstSentence, maxLength));
    }
    if (COMMON_ABBREVIATION_END_RE.test(trimmed)) {
      if (firstSentence.length > trimmed.length && firstSentence.startsWith(trimmed)) {
        const out =
          firstSentence.length > maxLength ? truncateAtWordBoundary(firstSentence, maxLength) : firstSentence;
        return formatArchivalProse(out);
      }
      const colonIdx = trimmed.indexOf(': ');
      if (colonIdx !== -1) {
        const prefix = trimmed.slice(0, colonIdx + 2);
        const body = trimmed.slice(colonIdx + 2);
        if (body.length > 0 && firstSentence.length > body.length && firstSentence.startsWith(body)) {
          const restored = `${prefix}${firstSentence}`;
          const out = restored.length > maxLength ? truncateAtWordBoundary(restored, maxLength) : restored;
          return formatArchivalProse(out);
        }
      }
    }
  }

  const withoutDoublePeriods = trimmed
    .replaceAll(/([A-Za-z]\.)\.(?=\s|$)/g, '$1')
    .replace(/([^.])\.\.$/, '$1.');
  const cleanEllipsis = withoutDoublePeriods.replace(/[\s,;:\-—–(]+…$/u, '…').replace(/\.{2,}…$/, '…');
  const bounded =
    cleanEllipsis.length > maxLength ? truncateAtWordBoundary(cleanEllipsis, maxLength) : cleanEllipsis;
  return formatArchivalProse(bounded);
}

const densityMemo = new WeakMap<ArchiveBundle, Map<string, readonly ArchiveYearDensityPoint[]>>();

const MAX_ARCHIVE_DENSITY_YEAR_SPAN = 100_000;

export function computeArchiveYearDensity(
  bundle: ArchiveBundle,
  minYear = TIME_MIN_YEAR,
  maxYear = TIME_MAX_YEAR
): readonly ArchiveYearDensityPoint[] {
  if (!Number.isSafeInteger(minYear) || !Number.isSafeInteger(maxYear)) {
    return [];
  }
  const start = Math.min(minYear, maxYear);
  const end = Math.max(minYear, maxYear);
  const spanLen = end - start + 1;
  if (!Number.isSafeInteger(spanLen) || spanLen <= 0 || spanLen > MAX_ARCHIVE_DENSITY_YEAR_SPAN) {
    return [];
  }
  const cacheKey = `${start}:${end}`;
  const byRange = densityMemo.get(bundle);
  const cached = byRange?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const referenceYear = getCurrentReferenceYear();
  const eventCounts = new Int32Array(spanLen);
  const minEventYearByPerson = new Map<string, number>();
  const maxEventYearByPerson = new Map<string, number>();

  for (const ev of bundle.events) {
    const evYear = ev.year;
    if (
      evYear === null ||
      !Number.isSafeInteger(evYear) ||
      (ev.scope !== 'personal' && ev.scope !== 'family')
    ) {
      continue;
    }
    if (evYear >= start && evYear <= end) {
      eventCounts[evYear - start] = (eventCounts[evYear - start] ?? 0) + 1;
    }
    for (const pt of ev.participants) {
      const pid = pt.person_id;
      const prevMin = minEventYearByPerson.get(pid);
      if (prevMin === undefined || evYear < prevMin) {
        minEventYearByPerson.set(pid, evYear);
      }
      const prevMax = maxEventYearByPerson.get(pid);
      if (prevMax === undefined || evYear > prevMax) {
        maxEventYearByPerson.set(pid, evYear);
      }
    }
  }

  const aliveDiff = new Int32Array(spanLen + 1);
  for (const person of bundle.people) {
    if (person.is_living && person.full_name === 'Living') {
      continue;
    }
    const isUndated = person.birth_year === null && person.death_year === null;
    const minEventYear = isUndated ? (minEventYearByPerson.get(person.id) ?? null) : null;
    const maxEventYear = isUndated ? (maxEventYearByPerson.get(person.id) ?? null) : null;
    const bounds = getPersonAliveYearBounds(person, minEventYear, maxEventYear, referenceYear);
    if (!bounds) {
      continue;
    }
    const lo = Math.max(start, bounds[0]);
    const hi = Math.min(end, bounds[1]);
    if (lo > hi) {
      continue;
    }
    aliveDiff[lo - start] = (aliveDiff[lo - start] ?? 0) + 1;
    aliveDiff[hi - start + 1] = (aliveDiff[hi - start + 1] ?? 0) - 1;
  }

  const points: ArchiveYearDensityPoint[] = new Array<ArchiveYearDensityPoint>(spanLen);
  let runningAlive = 0;
  for (let i = 0; i < spanLen; i += 1) {
    runningAlive += aliveDiff[i] ?? 0;
    points[i] = {
      year: start + i,
      aliveCount: runningAlive,
      eventCount: eventCounts[i] ?? 0,
    };
  }

  if (byRange) {
    byRange.set(cacheKey, points);
  } else {
    densityMemo.set(bundle, new Map([[cacheKey, points]]));
  }
  return points;
}

interface CachedRidgelineBase {
  readonly areaPath: string;
  readonly linePath: string;
  readonly hasData: boolean;
  readonly minYear: number;
  readonly maxYear: number;
}

const ridgelineBaseMemo = new WeakMap<readonly ArchiveYearDensityPoint[], Map<string, CachedRidgelineBase>>();

function computeRidgelineBase(
  density: readonly ArchiveYearDensityPoint[],
  width: number,
  height: number
): CachedRidgelineBase {
  const key = `${width}:${height}`;
  let byDims = ridgelineBaseMemo.get(density);
  const cached = byDims?.get(key);
  if (cached) {
    return cached;
  }

  const minYear = density[0]?.year ?? 0;
  const maxYear = density.at(-1)?.year ?? minYear + 1;

  let maxWeight = 0;
  const weights = new Float64Array(density.length);
  for (let i = 0; i < density.length; i += 1) {
    const pt = density[i];
    const w = pt ? pt.aliveCount + pt.eventCount * 0.5 : 0;
    weights[i] = w;
    if (w > maxWeight) {
      maxWeight = w;
    }
  }

  let built: CachedRidgelineBase;
  if (maxWeight <= 0) {
    built = { areaPath: '', linePath: '', hasData: false, minYear, maxYear };
  } else {
    const bucketCount = Math.min(80, density.length);
    const topPad = 3;
    const baseline = height - 1;
    const usableH = baseline - topPad;
    const lineParts: string[] = new Array<string>(bucketCount);

    for (let i = 0; i < bucketCount; i += 1) {
      const startIdx = Math.floor((i * density.length) / bucketCount);
      const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) * density.length) / bucketCount));
      let peak = 0;
      for (let j = startIdx; j < endIdx && j < weights.length; j += 1) {
        const w = weights[j] ?? 0;
        if (w > peak) {
          peak = w;
        }
      }
      const x = Number((bucketCount === 1 ? 0 : (i / (bucketCount - 1)) * width).toFixed(2));
      const y = Number((baseline - (peak / maxWeight) * usableH).toFixed(2));
      lineParts[i] = `${i === 0 ? 'M' : 'L'}${x},${y}`;
    }

    const linePath = lineParts.join(' ');
    const areaPath = `${linePath} L${width},${baseline} L0,${baseline} Z`;
    built = { areaPath, linePath, hasData: true, minYear, maxYear };
  }

  if (!byDims) {
    byDims = new Map();
    ridgelineBaseMemo.set(density, byDims);
  }
  byDims.set(key, built);
  return built;
}

export function buildRidgelineGeometry(
  density: readonly ArchiveYearDensityPoint[],
  activeYear: number,
  width = 400,
  height = 28
): RidgelineGeometry {
  if (density.length < 2) {
    return { areaPath: '', linePath: '', activeX: 0, hasData: false };
  }

  const base = computeRidgelineBase(density, width, height);
  const span = Math.max(1, base.maxYear - base.minYear);
  const clampedActive = Math.max(base.minYear, Math.min(base.maxYear, activeYear));
  const activeX = Number((((clampedActive - base.minYear) / span) * width).toFixed(2));

  return {
    areaPath: base.areaPath,
    linePath: base.linePath,
    activeX,
    hasData: base.hasData,
  };
}

export function parseTimeSearchParams(
  searchParams: URLSearchParams,
  validEraIds: ReadonlySet<string>
): TimeSearchQueryState {
  const year = parseTimeYearParam(searchParams.get('year'));
  const rawCategory = (searchParams.get('category')?.trim() ?? '') as TimeCategoryFilter;
  const category: TimeCategoryFilter = VALID_TIME_CATEGORIES.has(rawCategory) ? rawCategory : 'all';
  const rawEra = searchParams.get('era')?.trim() ?? '';
  const era = rawEra && validEraIds.has(rawEra) ? rawEra : 'all';
  return { year, category, era };
}

export function buildTimeSearchParams(state: {
  readonly year: number;
  readonly category: TimeCategoryFilter;
  readonly era: string;
}): URLSearchParams {
  const next = new URLSearchParams();
  next.set('year', String(state.year));
  if (state.category !== 'all') {
    next.set('category', state.category);
  }
  if (state.era !== 'all') {
    next.set('era', state.era);
  }
  return next;
}

export function hasVerifiedEventCitation(ev: ArchiveEvent | undefined | null): boolean {
  return Boolean(ev?.sources.some((s) => s.source_id !== 'src_unverified_tree_entry'));
}

export function filterTimeSnapshotByCategory(params: {
  readonly snapshot: TimeSnapshot;
  readonly category: TimeCategoryFilter;
  readonly era: string;
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly migrationEras: readonly MigrationEraConfig[];
}): TimeSnapshot {
  const { snapshot, category, era, eventsById, migrationEras } = params;
  if (category === 'all' && era === 'all') {
    return snapshot;
  }

  const matchesCategory = (entry: TimeSnapshot['lanes'][number]['people'][number]): boolean => {
    if (category === 'all' || category === 'context') {
      return true;
    }
    const ev = entry.nearestEventId ? eventsById.get(entry.nearestEventId) : undefined;
    if (category === 'cited') {
      return hasVerifiedEventCitation(ev);
    }
    if (category === 'milestones') {
      return entry.exactYearMatch;
    }
    return ev?.event_kind === 'residence_anchor' || entry.activityTitle.startsWith('Residing in ');
  };

  const lanes: TimePlaceLane[] = [];
  for (const lane of snapshot.lanes) {
    if (era !== 'all') {
      const stage = classifyMigrationStage(lane.place, migrationEras, snapshot.year);
      if (stage !== era) {
        continue;
      }
    }
    if (category === 'context') {
      if (lane.localEvents.length > 0) {
        lanes.push(lane);
      }
      continue;
    }
    const filteredPeople = lane.people.filter(matchesCategory);
    if (filteredPeople.length > 0) {
      lanes.push({
        place: lane.place,
        people: filteredPeople,
        localEvents: lane.localEvents,
      });
    }
  }

  const unlocatedPeople =
    era !== 'all' || category === 'context' || category === 'residence'
      ? []
      : snapshot.unlocatedPeople.filter(matchesCategory);
  const locatedCount = lanes.reduce((sum, lane) => sum + lane.people.length, 0);

  return {
    ...snapshot,
    locatedCount,
    unlocatedCount: unlocatedPeople.length,
    lanes,
    unlocatedPeople,
  };
}
