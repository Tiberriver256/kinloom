import { edtfYear, haversineMiles, parseEdtfInterval } from './edtf.js';
import { fastLocaleCompare } from './fastCompare.js';
import type { ArchiveEvent, ConfidenceTier, Place, RawPerson, ResidenceSpan } from './schemas/entities.js';

export interface ResidenceAnchor {
  id: string;
  edtf_date: string;
  place_id: string;
  time_min: number;
  time_max: number;
  year?: number | null | undefined;
}

export interface DeriveResidenceSpansOptions {
  includeLiving?: boolean | undefined;
  placesCacheKey?: object | undefined;
}

const proximityCacheByObj = new WeakMap<object, Map<string, boolean>>();

export function getProximityPairCache(
  placesById: ReadonlyMap<string, Place>,
  placesCacheKey?: object
): Map<string, boolean> {
  const keyObj: object = placesCacheKey ?? placesById;
  let pairCache = proximityCacheByObj.get(keyObj);
  if (!pairCache) {
    pairCache = new Map<string, boolean>();
    proximityCacheByObj.set(keyObj, pairCache);
  }
  return pairCache;
}

function isWithin15MilesCached(
  placesById: ReadonlyMap<string, Place>,
  pairCache: Map<string, boolean>,
  p1Id: string,
  p2Id: string
): boolean {
  if (p1Id === p2Id) {
    return true;
  }
  const pairKey = p1Id < p2Id ? `${p1Id}\0${p2Id}` : `${p2Id}\0${p1Id}`;
  const cached = pairCache.get(pairKey);
  if (cached !== undefined) {
    return cached;
  }

  const p1 = placesById.get(p1Id);
  const p2 = placesById.get(p2Id);
  let within = false;
  if (p1 && p2) {
    if (haversineMiles(p1.lat, p1.lng, p2.lat, p2.lng) <= 15) {
      within = true;
    } else if (p1.parent_id && p1.parent_id === p2.parent_id) {
      const parent = placesById.get(p1.parent_id);
      if (parent && parent.place_type === 'county') {
        within = true;
      }
    }
  }
  pairCache.set(pairKey, within);
  return within;
}

/**
 * Build the place ancestor chain map (place_id -> [place_id, parent_id, ...]) with cycle guard.
 */
export function buildPlaceAncestors(
  placesById: ReadonlyMap<string, Pick<Place, 'id' | 'parent_id'>>
): Record<string, string[]> {
  const ancestors: Record<string, string[]> = {};
  for (const pid of placesById.keys()) {
    const chain: string[] = [];
    let cur: string | null = pid;
    while (cur && placesById.has(cur) && !chain.includes(cur)) {
      chain.push(cur);
      cur = placesById.get(cur)?.parent_id ?? null;
    }
    ancestors[pid] = chain;
  }
  return ancestors;
}

export function samePlaceOrWithin15Miles(
  placesById: ReadonlyMap<string, Place>,
  p1Id: string | null | undefined,
  p2Id: string | null | undefined
): boolean {
  if (!p1Id || !p2Id) {
    return false;
  }
  if (p1Id === p2Id) {
    return true;
  }
  return isWithin15MilesCached(placesById, getProximityPairCache(placesById), p1Id, p2Id);
}

const CONFIDENCE_TIER_RANK: Readonly<Record<ConfidenceTier, number>> = {
  Confirmed: 3,
  Inferred: 2,
  Possible: 1,
};

function higherConfidenceTier(a: ConfidenceTier, b: ConfidenceTier): ConfidenceTier {
  return CONFIDENCE_TIER_RANK[a] >= CONFIDENCE_TIER_RANK[b] ? a : b;
}

function minNullableYear(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return Math.min(a, b);
}

function maxNullableYear(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return Math.max(a, b);
}

function spanTier(gapDays: number): ConfidenceTier | null {
  if (gapDays <= 0) {
    return 'Confirmed';
  }
  if (gapDays <= 4017.75) {
    return 'Inferred'; // 11 * 365.25
  }
  if (gapDays <= 7670.25) {
    return 'Possible'; // 21 * 365.25
  }
  return null;
}

function compareResidenceAnchors(a: ResidenceAnchor, b: ResidenceAnchor): number {
  return (
    a.time_min - b.time_min ||
    a.time_max - b.time_max ||
    fastLocaleCompare(a.place_id, b.place_id) ||
    fastLocaleCompare(a.id, b.id)
  );
}

function formatSpanId(seq: number): string {
  if (seq < 10) return `span_000${seq}`;
  if (seq < 100) return `span_00${seq}`;
  if (seq < 1000) return `span_0${seq}`;
  return `span_${seq}`;
}

interface ClosedMultiYearInterval {
  readonly startYear: number;
  readonly endYear: number;
}

function parseClosedMultiYearInterval(edtf: string): ClosedMultiYearInterval | null {
  if (!edtf.includes('/')) {
    return null;
  }
  const parsed = parseEdtfInterval(edtf);
  if (!parsed || !Number.isFinite(parsed.startMs) || !Number.isFinite(parsed.endMs)) {
    return null;
  }
  const startYear = new Date(parsed.startMs).getUTCFullYear();
  const endYear = new Date(parsed.endMs).getUTCFullYear();
  if (endYear <= startYear) {
    return null;
  }
  return { startYear, endYear };
}

function anchorStartYear(anchor: ResidenceAnchor): number | null {
  return anchor.year !== undefined ? anchor.year : edtfYear(anchor.edtf_date);
}

function anchorEndYear(anchor: ResidenceAnchor): number | null {
  const closed = parseClosedMultiYearInterval(anchor.edtf_date);
  if (closed) {
    return closed.endYear;
  }
  return anchor.year !== undefined ? anchor.year : edtfYear(anchor.edtf_date);
}

export function appendResidenceSpansForPerson(
  personId: string,
  anchors: readonly ResidenceAnchor[],
  placesById: ReadonlyMap<string, Place>,
  pairCache: Map<string, boolean>,
  out: ResidenceSpan[],
  startOffset: number
): void {
  const firstAnchor = anchors[0];
  if (!firstAnchor) {
    return;
  }

  const personStartIdx = out.length;

  const pushOrCoalesceSpan = (
    placeId: string,
    timeMin: number,
    timeMax: number,
    startYear: number | null,
    endYear: number | null,
    tier: ConfidenceTier,
    fromEventId: string,
    toEventId: string
  ): void => {
    const prev = out.length > personStartIdx ? out[out.length - 1] : undefined;
    if (prev && prev.place_id === placeId) {
      const sameYearWindow =
        prev.start_year !== null &&
        prev.end_year !== null &&
        prev.start_year === startYear &&
        prev.end_year === endYear;
      const overlappingSameTier = prev.confidence_tier === tier && timeMin <= prev.time_max;
      if (sameYearWindow || overlappingSameTier) {
        if (timeMin < prev.time_min) {
          prev.time_min = timeMin;
        }
        if (timeMax > prev.time_max) {
          prev.time_max = timeMax;
        }
        prev.start_year = minNullableYear(prev.start_year, startYear);
        prev.end_year = maxNullableYear(prev.end_year, endYear);
        prev.confidence_tier = higherConfidenceTier(prev.confidence_tier, tier);
        prev.to_event_id = toEventId;
        return;
      }
    }

    const seq = startOffset + (out.length - personStartIdx) + 1;
    out.push({
      id: formatSpanId(seq),
      person_id: personId,
      place_id: placeId,
      time_min: timeMin,
      time_max: timeMax,
      start_year: startYear,
      end_year: endYear,
      confidence_tier: tier,
      from_event_id: fromEventId,
      to_event_id: toEventId,
    });
  };

  if (anchors.length === 1) {
    const closed = parseClosedMultiYearInterval(firstAnchor.edtf_date);
    if (closed) {
      pushOrCoalesceSpan(
        firstAnchor.place_id,
        firstAnchor.time_min,
        Math.max(firstAnchor.time_min, firstAnchor.time_max),
        closed.startYear,
        closed.endYear,
        'Confirmed',
        firstAnchor.id,
        firstAnchor.id
      );
    }
    return;
  }

  const secondAnchor = anchors[1];
  let sorted: readonly ResidenceAnchor[];
  if (anchors.length === 2 && secondAnchor) {
    sorted = compareResidenceAnchors(firstAnchor, secondAnchor) <= 0 ? anchors : [secondAnchor, firstAnchor];
  } else {
    let alreadySorted = true;
    let prevCheck = firstAnchor;
    for (let i = 1; i < anchors.length; i += 1) {
      const cur = anchors[i];
      if (!cur) {
        continue;
      }
      if (compareResidenceAnchors(prevCheck, cur) > 0) {
        alreadySorted = false;
        break;
      }
      prevCheck = cur;
    }
    sorted = alreadySorted ? anchors : anchors.toSorted(compareResidenceAnchors);
  }

  const pairTiers = new Array<ConfidenceTier | null>(sorted.length - 1);
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (a && b && isWithin15MilesCached(placesById, pairCache, a.place_id, b.place_id)) {
      pairTiers[i] = spanTier(b.time_min - a.time_max);
    } else {
      pairTiers[i] = null;
    }
  }

  for (let i = 0; i < sorted.length; i += 1) {
    const cur = sorted[i];
    if (!cur) {
      continue;
    }
    const prevTier = i > 0 ? (pairTiers[i - 1] ?? null) : null;
    if (prevTier !== null) {
      const a = sorted[i - 1];
      if (a) {
        const startYear = anchorStartYear(a);
        const endYear = maxNullableYear(anchorEndYear(a), anchorEndYear(cur));
        const nextTimeMax = Math.max(a.time_max, cur.time_max);
        pushOrCoalesceSpan(a.place_id, a.time_min, nextTimeMax, startYear, endYear, prevTier, a.id, cur.id);
      }
      continue;
    }

    const nextTier = i < pairTiers.length ? (pairTiers[i] ?? null) : null;
    if (nextTier === null) {
      const closed = parseClosedMultiYearInterval(cur.edtf_date);
      if (closed) {
        pushOrCoalesceSpan(
          cur.place_id,
          cur.time_min,
          Math.max(cur.time_min, cur.time_max),
          closed.startYear,
          closed.endYear,
          'Confirmed',
          cur.id,
          cur.id
        );
      }
    }
  }
}

/**
 * Derive residence spans for a single person from their residence anchor events.
 */
export function deriveResidenceSpansForPerson(
  personId: string,
  anchors: readonly ResidenceAnchor[],
  placesById: ReadonlyMap<string, Place>,
  startIndex = 0
): ResidenceSpan[] {
  if (anchors.length === 0) {
    return [];
  }
  const out: ResidenceSpan[] = [];
  appendResidenceSpansForPerson(
    personId,
    anchors,
    placesById,
    getProximityPairCache(placesById),
    out,
    startIndex
  );
  return out;
}

/**
 * Derive residence spans via bounded same-place bridging (Confirmed overlap, 11-year Inferred, 21-year Possible).
 */
export function deriveResidenceSpans(
  people: readonly Pick<RawPerson, 'id' | 'is_living'>[],
  events: readonly (Pick<
    ArchiveEvent,
    'id' | 'event_kind' | 'edtf_date' | 'place_id' | 'time_min' | 'time_max' | 'participants'
  > & { year?: number | null | undefined })[],
  placesById: ReadonlyMap<string, Place>,
  options?: DeriveResidenceSpansOptions
): ResidenceSpan[] {
  const includeLiving = options?.includeLiving ?? false;
  const pairCache = getProximityPairCache(placesById, options?.placesCacheKey);
  const personIdxById = new Map<string, number>();
  people.forEach((p, i) => {
    if (!p.is_living || includeLiving) {
      personIdxById.set(p.id, i);
    }
  });

  const anchorsByPersonIdx = new Array<ResidenceAnchor[] | undefined>(people.length);

  for (const ev of events) {
    if (
      ev.event_kind !== 'residence_anchor' ||
      ev.time_min === null ||
      ev.time_max === null ||
      !ev.place_id
    ) {
      continue;
    }
    const anchor = ev as ResidenceAnchor;
    for (const pt of ev.participants) {
      const pIdx = personIdxById.get(pt.person_id);
      if (pIdx === undefined) {
        continue;
      }
      const list = anchorsByPersonIdx[pIdx];
      if (!list) {
        anchorsByPersonIdx[pIdx] = [anchor];
      } else {
        list.push(anchor);
      }
    }
  }

  const spans: ResidenceSpan[] = [];
  people.forEach((person, i) => {
    const anchors = anchorsByPersonIdx[i];
    if (!anchors || anchors.length === 0) {
      return;
    }
    appendResidenceSpansForPerson(person.id, anchors, placesById, pairCache, spans, spans.length);
  });

  return spans;
}
