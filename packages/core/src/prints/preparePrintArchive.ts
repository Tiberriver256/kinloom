import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';
import {
  formatBranchTitle,
  formatLifespan,
  formatYearSpan,
  romanNumeral,
  shortTitle,
  typographicQuotes,
} from './svgHelpers.js';
import type {
  ArchivalWallPrintOptions,
  PreparedPrintArchive,
  PrintBranchPalette,
  PrintMilestoneEvent,
  PrintPerson,
  PrintPlaceBand,
  PrintPlaceFriezeItem,
  PrintTrajectory,
  PrintTrajectorySegment,
} from './types.js';

const BRANCH_SWATCHES: readonly Omit<PrintBranchPalette, 'key' | 'label'>[] = [
  { main: '#1B2A41', soft: '#354D6E', light: '#DCE3EC', darkAccent: '#9CC0E8', tint: '#EDF1F6' },
  { main: '#7A4612', soft: '#A56A2E', light: '#EFE3D3', darkAccent: '#D89C56', tint: '#F6EFE6' },
  { main: '#355E4E', soft: '#55826F', light: '#DCE8E2', darkAccent: '#8BBFA8', tint: '#EDF4F0' },
  { main: '#5E3D5C', soft: '#825F80', light: '#E7DDE6', darkAccent: '#C79EC4', tint: '#F3EDF3' },
  { main: '#2C4C6B', soft: '#517394', light: '#DFE8F0', darkAccent: '#8AB8E0', tint: '#ECF2F7' },
  { main: '#7F3524', soft: '#A85643', light: '#F0DFDA', darkAccent: '#E09A88', tint: '#F7EFEA' },
];

const BAND_ACCENTS = [
  '#2B425B',
  '#6C4B2C',
  '#3B5849',
  '#8D521B',
  '#2B5343',
  '#1B2A41',
  '#7F231B',
  '#5A3B5E',
] as const;

const APPROX_RE = /[~?]/;
const REDACTED_NAME_RE = /^(?:living(?:\s+person)?|redacted|private(?:\s+person)?)$/i;

function isExcludedLivingPerson(person: Person): boolean {
  if (person.is_living) {
    return true;
  }
  return REDACTED_NAME_RE.test(person.full_name.trim());
}

function resolveMediaHref(
  rawUrl: string | null | undefined,
  overrideUri: string | undefined,
  mediaBaseUrl: string | undefined
): string | null {
  if (overrideUri && overrideUri.trim().length > 0) {
    return overrideUri.trim();
  }
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (/^(?:data:|https?:|blob:|\/\/)/i.test(trimmed)) {
    return trimmed;
  }
  if (mediaBaseUrl && mediaBaseUrl.trim().length > 0) {
    const base = mediaBaseUrl.trim().replace(/\/+$/, '');
    if (base.length > 0) {
      if (trimmed.startsWith(`${base}/`)) {
        return trimmed;
      }
      const rel = trimmed.replace(/^\/+/, '');
      return `${base}/${rel}`;
    }
  }
  return trimmed;
}

function computeGenerations(
  people: readonly Person[],
  parentsOf: ReadonlyMap<string, ReadonlySet<string>>,
  childrenOf: ReadonlyMap<string, ReadonlySet<string>>,
  spousesOf: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, number> {
  const gen = new Map<string, number>();
  if (people.length === 0) {
    return gen;
  }

  const byBirth = [...people].sort(
    (a, b) => (a.birth_year ?? 9999) - (b.birth_year ?? 9999) || a.id.localeCompare(b.id)
  );
  const visitedComponents: Array<Map<string, number>> = [];

  for (const seed of byBirth) {
    if (gen.has(seed.id)) {
      continue;
    }
    const comp = new Map<string, number>();
    comp.set(seed.id, 0);
    const queue: string[] = [seed.id];
    let head = 0;

    while (head < queue.length) {
      const current = queue[head] as string;
      head += 1;
      const g = comp.get(current) as number;
      for (const sp of spousesOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(sp)) {
          comp.set(sp, g);
          queue.push(sp);
        }
      }
      for (const ch of childrenOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(ch)) {
          comp.set(ch, g + 1);
          queue.push(ch);
        }
      }
      for (const pa of parentsOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(pa)) {
          comp.set(pa, g - 1);
          queue.push(pa);
        }
      }
    }

    let minG = Infinity;
    for (const v of comp.values()) {
      if (v < minG) {
        minG = v;
      }
    }
    const normalized = new Map<string, number>();
    for (const [id, v] of comp.entries()) {
      const shifted = v - minG + 1;
      normalized.set(id, shifted);
      gen.set(id, shifted);
    }
    visitedComponents.push(normalized);
  }

  if (visitedComponents.length > 1) {
    const primary = visitedComponents[0] as Map<string, number>;
    let anchorYr = Infinity;
    let anchorGen = 1;
    for (const p of people) {
      const g = primary.get(p.id);
      if (g !== undefined && p.birth_year !== null && p.birth_year < anchorYr) {
        anchorYr = p.birth_year;
        anchorGen = g;
      }
    }
    if (Number.isFinite(anchorYr)) {
      const birthById = new Map<string, number | null>(
        people.map((p) => [p.id, p.birth_year ?? (p.death_year !== null ? p.death_year - 35 : null)])
      );
      for (let i = 1; i < visitedComponents.length; i += 1) {
        const comp = visitedComponents[i] as Map<string, number>;
        let firstYr = Infinity;
        let firstGen = 1;
        for (const [id, g] of comp.entries()) {
          const byr = birthById.get(id) ?? null;
          if (byr !== null && byr < firstYr) {
            firstYr = byr;
            firstGen = g;
          }
        }
        if (Number.isFinite(firstYr)) {
          const targetGen = Math.max(1, Math.round((firstYr - anchorYr) / 30) + anchorGen);
          const delta = targetGen - firstGen;
          if (delta !== 0) {
            for (const [id, v] of comp.entries()) {
              gen.set(id, Math.max(1, v + delta));
            }
          }
        }
      }
    }
  }

  return gen;
}

function popcount32(x: number): number {
  let v = (x >>> 0) - ((x >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

/**
 * Computes the number of distinct reachable people (excluding self) for each
 * person in `people` using iterative Tarjan SCC condensation and 32-person
 * batched `Uint32Array` bitset propagation in O(V) working memory.
 */
function computeReachableCounts(
  people: readonly Person[],
  adj: ReadonlyMap<string, ReadonlySet<string>>
): Uint32Array {
  const n = people.length;
  const counts = new Uint32Array(n);
  if (n === 0) {
    return counts;
  }

  const idToIndex = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    idToIndex.set((people[i] as Person).id, i);
  }

  const offsets = new Int32Array(n + 1);
  const targetsList: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const neighbors = adj.get((people[i] as Person).id);
    if (neighbors) {
      for (const nextId of neighbors) {
        const nextIdx = idToIndex.get(nextId);
        if (nextIdx !== undefined) {
          targetsList.push(nextIdx);
        }
      }
    }
    offsets[i + 1] = targetsList.length;
  }

  // Iterative Tarjan SCC condensation (emits SCCs in reverse topological order 0..sccCount-1)
  const disc = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const tarjanStack = new Int32Array(n);
  const compOf = new Int32Array(n).fill(-1);
  const dfsNode = new Int32Array(n);
  const dfsEdge = new Int32Array(n);
  let tarjanTop = 0;
  let sccCount = 0;
  let timer = 0;

  for (let start = 0; start < n; start += 1) {
    if ((disc[start] as number) !== -1) {
      continue;
    }
    disc[start] = timer;
    low[start] = timer;
    timer += 1;
    tarjanStack[tarjanTop] = start;
    tarjanTop += 1;
    onStack[start] = 1;

    dfsNode[0] = start;
    dfsEdge[0] = offsets[start] as number;
    let dfsTop = 1;

    while (dfsTop > 0) {
      const frame = dfsTop - 1;
      const u = dfsNode[frame] as number;
      const edgeIdx = dfsEdge[frame] as number;
      const edgeEnd = offsets[u + 1] as number;

      if (edgeIdx < edgeEnd) {
        dfsEdge[frame] = edgeIdx + 1;
        const v = targetsList[edgeIdx] as number;
        const vDisc = disc[v] as number;
        if (vDisc === -1) {
          disc[v] = timer;
          low[v] = timer;
          timer += 1;
          tarjanStack[tarjanTop] = v;
          tarjanTop += 1;
          onStack[v] = 1;

          dfsNode[dfsTop] = v;
          dfsEdge[dfsTop] = offsets[v] as number;
          dfsTop += 1;
        } else if (onStack[v] === 1 && vDisc < (low[u] as number)) {
          low[u] = vDisc;
        }
      } else {
        dfsTop -= 1;
        if (low[u] === disc[u]) {
          while (tarjanTop > 0) {
            tarjanTop -= 1;
            const w = tarjanStack[tarjanTop] as number;
            onStack[w] = 0;
            compOf[w] = sccCount;
            if (w === u) {
              break;
            }
          }
          sccCount += 1;
        }
        if (dfsTop > 0) {
          const parent = dfsNode[dfsTop - 1] as number;
          if ((low[u] as number) < (low[parent] as number)) {
            low[parent] = low[u] as number;
          }
        }
      }
    }
  }

  // Group nodes by SCC and build deduplicated condensed DAG in CSR format
  const sccNodeOffsets = new Int32Array(sccCount + 1);
  for (let u = 0; u < n; u += 1) {
    const c = compOf[u] as number;
    sccNodeOffsets[c + 1] = (sccNodeOffsets[c + 1] as number) + 1;
  }
  for (let c = 0; c < sccCount; c += 1) {
    sccNodeOffsets[c + 1] = (sccNodeOffsets[c + 1] as number) + (sccNodeOffsets[c] as number);
  }
  const sccCursor = sccNodeOffsets.slice(0, sccCount);
  const sccNodes = new Int32Array(n);
  for (let u = 0; u < n; u += 1) {
    const c = compOf[u] as number;
    const pos = sccCursor[c] as number;
    sccNodes[pos] = u;
    sccCursor[c] = pos + 1;
  }

  const dagOffsets = new Int32Array(sccCount + 1);
  const dagTargetsList: number[] = [];
  const lastSeen = new Int32Array(sccCount).fill(-1);
  for (let c = 0; c < sccCount; c += 1) {
    dagOffsets[c] = dagTargetsList.length;
    const nodeStart = sccNodeOffsets[c] as number;
    const nodeEnd = sccNodeOffsets[c + 1] as number;
    for (let idx = nodeStart; idx < nodeEnd; idx += 1) {
      const u = sccNodes[idx] as number;
      const edgeStart = offsets[u] as number;
      const edgeEnd = offsets[u + 1] as number;
      for (let e = edgeStart; e < edgeEnd; e += 1) {
        const vc = compOf[targetsList[e] as number] as number;
        if (vc !== c && (lastSeen[vc] as number) !== c) {
          lastSeen[vc] = c;
          dagTargetsList.push(vc);
        }
      }
    }
  }
  dagOffsets[sccCount] = dagTargetsList.length;

  // Fast O(V+E) path when the condensed DAG is a tree/forest (no node has >1 incoming DAG edge):
  // exact reachability is simply subtreeSize(c) = sccSize(c) + sum(subtreeSize(v)).
  const dagInDegree = new Int32Array(sccCount);
  let isForest = true;
  for (let e = 0; e < dagTargetsList.length; e += 1) {
    const v = dagTargetsList[e] as number;
    const nextIn = (dagInDegree[v] as number) + 1;
    dagInDegree[v] = nextIn;
    if (nextIn > 1) {
      isForest = false;
      break;
    }
  }

  const sccCounts = new Uint32Array(sccCount);
  if (isForest) {
    for (let c = 0; c < sccCount; c += 1) {
      let total = (sccNodeOffsets[c + 1] as number) - (sccNodeOffsets[c] as number);
      const start = dagOffsets[c] as number;
      const end = dagOffsets[c + 1] as number;
      for (let e = start; e < end; e += 1) {
        total += sccCounts[dagTargetsList[e] as number] as number;
      }
      sccCounts[c] = total;
    }
  } else {
    // Batched 128-person (4x Uint32) bitset propagation across the condensed DAG (4x fewer DAG passes)
    const b0 = new Uint32Array(sccCount);
    const b1 = new Uint32Array(sccCount);
    const b2 = new Uint32Array(sccCount);
    const b3 = new Uint32Array(sccCount);
    const dagTargets = Int32Array.from(dagTargetsList);
    for (let batchStart = 0; batchStart < n; batchStart += 128) {
      b0.fill(0);
      b1.fill(0);
      b2.fill(0);
      b3.fill(0);
      const batchEnd = Math.min(n, batchStart + 128);
      for (let v = batchStart; v < batchEnd; v += 1) {
        const c = compOf[v] as number;
        const bitIdx = v - batchStart;
        if (bitIdx < 32) {
          b0[c] = (b0[c] as number) | (1 << bitIdx);
        } else if (bitIdx < 64) {
          b1[c] = (b1[c] as number) | (1 << (bitIdx - 32));
        } else if (bitIdx < 96) {
          b2[c] = (b2[c] as number) | (1 << (bitIdx - 64));
        } else {
          b3[c] = (b3[c] as number) | (1 << (bitIdx - 96));
        }
      }
      for (let c = 0; c < sccCount; c += 1) {
        let m0 = b0[c] as number;
        let m1 = b1[c] as number;
        let m2 = b2[c] as number;
        let m3 = b3[c] as number;
        const start = dagOffsets[c] as number;
        const end = dagOffsets[c + 1] as number;
        for (let e = start; e < end; e += 1) {
          const t = dagTargets[e] as number;
          m0 |= b0[t] as number;
          m1 |= b1[t] as number;
          m2 |= b2[t] as number;
          m3 |= b3[t] as number;
        }
        b0[c] = m0;
        b1[c] = m1;
        b2[c] = m2;
        b3[c] = m3;
        if ((m0 | m1 | m2 | m3) !== 0) {
          let add = 0;
          if (m0 !== 0) add += popcount32(m0);
          if (m1 !== 0) add += popcount32(m1);
          if (m2 !== 0) add += popcount32(m2);
          if (m3 !== 0) add += popcount32(m3);
          sccCounts[c] = (sccCounts[c] as number) + add;
        }
      }
    }
  }

  for (let u = 0; u < n; u += 1) {
    counts[u] = (sccCounts[compOf[u] as number] as number) - 1;
  }
  return counts;
}

/**
 * Iterative single-source traversal returning all distinct IDs reachable from
 * `startId` in `adj`, excluding `startId` itself.
 */
function collectReachableSet(adj: ReadonlyMap<string, ReadonlySet<string>>, startId: string): Set<string> {
  const visited = new Set<string>();
  const startNeighbors = adj.get(startId);
  if (!startNeighbors || startNeighbors.size === 0) {
    return visited;
  }
  const stack: string[] = [];
  for (const next of startNeighbors) {
    if (next !== startId && !visited.has(next)) {
      visited.add(next);
      stack.push(next);
    }
  }
  while (stack.length > 0) {
    const current = stack.pop() as string;
    const neighbors = adj.get(current);
    if (!neighbors) {
      continue;
    }
    for (const next of neighbors) {
      if (next !== startId && !visited.has(next)) {
        visited.add(next);
        stack.push(next);
      }
    }
  }
  return visited;
}

function pickFocalPersonId(
  people: readonly Person[],
  peopleById: ReadonlyMap<string, Person>,
  requestedId: string | undefined,
  parentsOf: ReadonlyMap<string, ReadonlySet<string>>,
  childrenOf: ReadonlyMap<string, ReadonlySet<string>>,
  spousesOf: ReadonlyMap<string, ReadonlySet<string>>,
  spanCountsByPerson: ReadonlyMap<string, number>,
  generations: ReadonlyMap<string, number>
): string | null {
  if (people.length === 0) {
    return null;
  }
  if (requestedId && peopleById.has(requestedId)) {
    return requestedId;
  }

  const ancestorCounts = computeReachableCounts(people, parentsOf);
  const descendantCounts = computeReachableCounts(people, childrenOf);

  let maxGen = 1;
  for (const g of generations.values()) {
    if (g > maxGen) {
      maxGen = g;
    }
  }
  const midGen = (1 + maxGen) / 2;

  let bestId = (people[0] as Person).id;
  let bestScore = -Infinity;

  for (let i = 0; i < people.length; i += 1) {
    const p = people[i] as Person;
    const anc = ancestorCounts[i] as number;
    const desc = descendantCounts[i] as number;
    const spouses = spousesOf.get(p.id) as ReadonlySet<string>;
    const hasSpouse = spouses.size > 0 ? 8 : 0;
    let bestSpouseBonus = 0;
    for (const spId of spouses) {
      const sp = peopleById.get(spId);
      if (sp) {
        const spBonus = (sp.portrait_url || sp.thumb_url ? 4 : 0) + Math.min(12, sp.event_count * 0.5);
        if (spBonus > bestSpouseBonus) {
          bestSpouseBonus = spBonus;
        }
      }
    }

    const hasBoth = anc > 0 && desc > 0 ? 34 : 0;
    const bridgeScore = Math.min(anc, desc) * 4;
    const eventScore = Math.min(80, p.event_count * 2.5);
    const spanScore = Math.min(24, (spanCountsByPerson.get(p.id) ?? 0) * 3);
    const portraitBonus = p.portrait_url || p.thumb_url ? 12 : 0;
    const g = generations.get(p.id) as number;
    const centralGenBonus = maxGen > 2 ? Math.max(0, 8 - Math.abs(g - midGen) * 2) : 0;

    const score =
      hasBoth +
      bridgeScore +
      anc * 1.2 +
      desc * 1.2 +
      hasSpouse +
      bestSpouseBonus +
      eventScore +
      spanScore +
      portraitBonus +
      centralGenBonus;

    if (score > bestScore || (score === bestScore && p.id < bestId)) {
      bestScore = score;
      bestId = p.id;
    }
  }
  return bestId;
}

function buildPlaceBands(
  bundle: ArchiveBundle,
  people: readonly PrintPerson[],
  placesById: ReadonlyMap<string, Place>,
  validEvents: readonly ArchiveEvent[]
): {
  readonly placeBands: readonly PrintPlaceBand[];
  readonly placeToBandId: (placeId: string | null) => string;
} {
  const ancestorMap = bundle.place_ancestors;

  // Detect countries that have child states in this archive so federal districts
  // (e.g., Washington, D.C. whose direct parent is United States) keep their own band.
  const countriesWithStates = new Set<string>();
  for (const pl of placesById.values()) {
    if (pl.place_type === 'state' && pl.parent_id) {
      countriesWithStates.add(pl.parent_id);
    }
  }

  const resolvedRegionMemo = new Map<string, Place | null>();
  const resolveRegionPlace = (placeId: string): Place | null => {
    const cached = resolvedRegionMemo.get(placeId);
    if (cached !== undefined) {
      return cached;
    }
    const place = placesById.get(placeId);
    if (!place) {
      resolvedRegionMemo.set(placeId, null);
      return null;
    }
    if (place.place_type === 'state' || place.place_type === 'country') {
      resolvedRegionMemo.set(placeId, place);
      return place;
    }
    const ancIds = ancestorMap[placeId] ?? [];
    for (const aid of ancIds) {
      const anc = placesById.get(aid);
      if (anc && anc.place_type === 'state') {
        resolvedRegionMemo.set(placeId, anc);
        return anc;
      }
    }
    let cursor: Place | undefined = place;
    let guard = 0;
    while (cursor?.parent_id && guard < 10) {
      guard += 1;
      const parent = placesById.get(cursor.parent_id);
      if (!parent) {
        break;
      }
      if (parent.place_type === 'state') {
        resolvedRegionMemo.set(placeId, parent);
        return parent;
      }
      if (parent.place_type === 'country' && countriesWithStates.has(parent.id)) {
        resolvedRegionMemo.set(placeId, cursor);
        return cursor;
      }
      cursor = parent;
    }
    for (const aid of ancIds) {
      const anc = placesById.get(aid);
      if (anc && anc.place_type === 'country') {
        const res = countriesWithStates.has(anc.id) ? place : anc;
        resolvedRegionMemo.set(placeId, res);
        return res;
      }
    }
    resolvedRegionMemo.set(placeId, place);
    return place;
  };

  interface BandAccumulator {
    readonly key: string;
    title: string;
    readonly regionFullName: string;
    readonly mergedTitles: string[];
    readonly placeIds: Set<string>;
    readonly subNames: Set<string>;
    readonly coordPlaceWeights: Map<Place, number>;
    coordCount: number;
    latSum: number;
    lngSum: number;
    readonly yearCounts: Map<number, number>;
    yearTotal: number;
    earliestYear: number;
    weight: number;
    cachedMedianYear: number;
  }

  const computeWeightedMedianYear = (acc: BandAccumulator): number => {
    if (acc.yearTotal === 0) {
      return acc.earliestYear;
    }
    const entries = [...acc.yearCounts.entries()];
    if (entries.length > 1) {
      entries.sort((a, b) => a[0] - b[0]);
    }
    const targetIdx = Math.floor(acc.yearTotal / 2);
    let seen = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] as [number, number];
      seen += entry[1];
      if (seen > targetIdx) {
        return entry[0];
      }
    }
    return acc.earliestYear;
  };

  const accumulators = new Map<string, BandAccumulator>();
  const ensureBand = (placeId: string, yearHint: number | null, weightInc: number): void => {
    const place = placesById.get(placeId);
    if (!place) {
      return;
    }
    const region = resolveRegionPlace(placeId) as Place;
    let acc = accumulators.get(region.id);
    if (!acc) {
      const initialYear = yearHint ?? 9999;
      acc = {
        key: region.id,
        title: region.name.toUpperCase(),
        regionFullName: region.full_name,
        mergedTitles: [region.name],
        placeIds: new Set<string>([region.id]),
        subNames: new Set<string>(),
        coordPlaceWeights: new Map<Place, number>(),
        coordCount: 0,
        latSum: 0,
        lngSum: 0,
        yearCounts: new Map<number, number>(),
        yearTotal: 0,
        earliestYear: initialYear,
        weight: 0,
        cachedMedianYear: initialYear,
      };
      accumulators.set(region.id, acc);
    }
    acc.placeIds.add(placeId);
    if (place.id !== region.id && place.place_type !== 'country') {
      acc.subNames.add(place.name);
    }
    if (Number.isFinite(place.lat) && Number.isFinite(place.lng) && (place.lat !== 0 || place.lng !== 0)) {
      acc.coordPlaceWeights.set(place, (acc.coordPlaceWeights.get(place) ?? 0) + 1);
      acc.coordCount += 1;
      acc.latSum += place.lat;
      acc.lngSum += place.lng;
    }
    if (yearHint !== null) {
      acc.yearCounts.set(yearHint, (acc.yearCounts.get(yearHint) ?? 0) + 1);
      acc.yearTotal += 1;
      if (yearHint < acc.earliestYear) {
        acc.earliestYear = yearHint;
      }
    }
    acc.weight += weightInc;
  };

  const validPersonIds = new Set(people.map((p) => p.id));
  for (const p of people) {
    if (p.placeId) {
      ensureBand(p.placeId, p.birthYear, 2);
    }
  }
  for (const span of bundle.residence_spans) {
    if (!validPersonIds.has(span.person_id)) {
      continue;
    }
    ensureBand(span.place_id, span.start_year, 3);
  }
  for (const evt of validEvents) {
    if (evt.place_id) {
      ensureBand(evt.place_id, evt.year, 1);
    }
  }

  if (accumulators.size === 0) {
    const fallbackBand: PrintPlaceBand = {
      id: 'band_primary',
      roman: 'I',
      title: 'ARCHIVAL HOMELAND',
      subtitle: 'Documented residences',
      centroid: null,
      tint: '#FBF7EE',
      accent: BAND_ACCENTS[0],
      placeIds: new Set<string>(),
    };
    return {
      placeBands: [fallbackBand],
      placeToBandId: () => fallbackBand.id,
    };
  }

  for (const acc of accumulators.values()) {
    acc.cachedMedianYear = computeWeightedMedianYear(acc);
  }

  const regionTransitions = new Map<string, Map<string, number>>();
  const recordDirectedTransition = (fromId: string, toId: string): void => {
    let neighbors = regionTransitions.get(fromId);
    if (!neighbors) {
      neighbors = new Map<string, number>();
      regionTransitions.set(fromId, neighbors);
    }
    neighbors.set(toId, (neighbors.get(toId) ?? 0) + 1);
  };
  const addTransition = (r1: string, r2: string): void => {
    if (r1 === r2) return;
    recordDirectedTransition(r1, r2);
    recordDirectedTransition(r2, r1);
  };

  const spansByPerson = new Map<string, Array<{ readonly place_id: string; readonly start_year: number }>>();
  for (const span of bundle.residence_spans) {
    if (!validPersonIds.has(span.person_id) || span.start_year === null) continue;
    let list = spansByPerson.get(span.person_id);
    if (!list) {
      list = [];
      spansByPerson.set(span.person_id, list);
    }
    list.push({ place_id: span.place_id, start_year: span.start_year });
  }
  for (const list of spansByPerson.values()) {
    list.sort((a, b) => a.start_year - b.start_year);
    for (let i = 1; i < list.length; i += 1) {
      const r1 = resolveRegionPlace((list[i - 1] as { place_id: string }).place_id);
      const r2 = resolveRegionPlace((list[i] as { place_id: string }).place_id);
      if (r1 && r2) {
        addTransition(r1.id, r2.id);
      }
    }
  }

  const compareVictim = (a: BandAccumulator, b: BandAccumulator): number =>
    a.weight - b.weight || b.earliestYear - a.earliestYear || a.key.localeCompare(b.key);

  const MAX_BANDS = 8;
  const active: BandAccumulator[] = [...accumulators.values()];

  for (let i = active.length - 1; i >= 0; i -= 1) {
    const acc = active[i] as BandAccumulator;
    if (active.length > 1 && countriesWithStates.has(acc.key)) {
      active.splice(i, 1);
      const med = acc.cachedMedianYear;
      let bestTarget = active[0] as BandAccumulator;
      let bestDist = Infinity;
      for (const cand of active) {
        const d = Math.abs(cand.cachedMedianYear - med);
        if (d < bestDist) {
          bestDist = d;
          bestTarget = cand;
        }
      }
      for (const pid of acc.placeIds) bestTarget.placeIds.add(pid);
      bestTarget.weight += acc.weight;
    }
  }

  while (active.length > MAX_BANDS) {
    let minIdx = 0;
    let victim = active[0] as BandAccumulator;
    for (let i = 1; i < active.length; i += 1) {
      const cand = active[i] as BandAccumulator;
      if (compareVictim(cand, victim) < 0) {
        minIdx = i;
        victim = cand;
      }
    }
    const lastIdx = active.length - 1;
    if (minIdx !== lastIdx) {
      active[minIdx] = active[lastIdx] as BandAccumulator;
    }
    active.pop();

    const vMed = victim.cachedMedianYear;
    const vHasCenter = victim.coordCount > 0;
    const vLat = vHasCenter ? victim.latSum / victim.coordCount : 0;
    const vLng = vHasCenter ? victim.lngSum / victim.coordCount : 0;
    const victimTransitions = regionTransitions.get(victim.key);

    let bestTarget = active[0] as BandAccumulator;
    let bestScore = -Infinity;

    for (let i = 0; i < active.length; i += 1) {
      const cand = active[i] as BandAccumulator;
      const transCount = victimTransitions?.get(cand.key) ?? 0;
      const yearDist = Math.abs(vMed - cand.cachedMedianYear);
      const earlyDist = Math.abs(victim.earliestYear - cand.earliestYear);
      const baseScore = transCount * 120 - yearDist * 1.4 - earlyDist * 0.8;
      if (baseScore < bestScore) {
        continue;
      }

      let geoPenalty = 10;
      if (vHasCenter && cand.coordCount > 0) {
        const dLat = vLat - cand.latSum / cand.coordCount;
        const dLng = vLng - cand.lngSum / cand.coordCount;
        geoPenalty =
          Math.abs(dLat) >= 80 || Math.abs(dLng) >= 80 ? 40 : Math.min(40, Math.hypot(dLat, dLng) * 0.5);
      }

      const score = baseScore - geoPenalty;
      if (score > bestScore || (score === bestScore && compareVictim(cand, bestTarget) < 0)) {
        bestScore = score;
        bestTarget = cand;
      }
    }

    // Preserve pre-final-merge comparator order so the stable final sort matches baseline tie-breaks.
    if (active.length === MAX_BANDS) {
      active.sort(compareVictim);
    }

    for (const pid of victim.placeIds) {
      bestTarget.placeIds.add(pid);
    }
    for (const name of victim.mergedTitles) {
      if (!bestTarget.mergedTitles.includes(name)) {
        bestTarget.mergedTitles.push(name);
      }
      bestTarget.subNames.add(name);
    }
    for (const sub of victim.subNames) {
      bestTarget.subNames.add(sub);
    }
    for (const [pl, cnt] of victim.coordPlaceWeights) {
      bestTarget.coordPlaceWeights.set(pl, (bestTarget.coordPlaceWeights.get(pl) ?? 0) + cnt);
    }
    bestTarget.coordCount += victim.coordCount;
    bestTarget.latSum += victim.latSum;
    bestTarget.lngSum += victim.lngSum;
    if (victim.yearTotal > 0) {
      for (const [yr, cnt] of victim.yearCounts) {
        bestTarget.yearCounts.set(yr, (bestTarget.yearCounts.get(yr) ?? 0) + cnt);
      }
      bestTarget.yearTotal += victim.yearTotal;
    }
    if (victim.earliestYear < bestTarget.earliestYear) {
      bestTarget.earliestYear = victim.earliestYear;
    }
    bestTarget.cachedMedianYear = computeWeightedMedianYear(bestTarget);
    bestTarget.weight += victim.weight;
  }

  active.sort(
    (a, b) =>
      a.earliestYear - b.earliestYear ||
      a.cachedMedianYear - b.cachedMedianYear ||
      b.weight - a.weight ||
      a.title.localeCompare(b.title)
  );

  const computeRepresentativeCentroid = (
    acc: BandAccumulator
  ): { readonly lat: number; readonly lng: number } | null => {
    if (acc.coordCount === 0) {
      return null;
    }
    const entries = [...acc.coordPlaceWeights.entries()];
    entries.sort((a, b) => a[0].lng - b[0].lng);
    const targetIdx = Math.floor(acc.coordCount / 2);
    let seen = 0;
    let medLng = entries[0]?.[0].lng ?? 0;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i] as [Place, number];
      seen += entry[1];
      if (seen > targetIdx) {
        medLng = entry[0].lng;
        break;
      }
    }
    let cLatSum = 0;
    let cLngSum = 0;
    let cCount = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const [pl, cnt] = entries[i] as [Place, number];
      if (Math.abs(pl.lng - medLng) <= 20) {
        cLatSum += pl.lat * cnt;
        cLngSum += pl.lng * cnt;
        cCount += cnt;
      }
    }
    return {
      lat: cLatSum / cCount,
      lng: cLngSum / cCount,
    };
  };

  const deriveFallbackBandSubtitle = (acc: BandAccumulator, primaryTitle: string): string => {
    const parts = acc.regionFullName
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const parentContext = parts.filter((s) => s.toLowerCase() !== primaryTitle.toLowerCase());
    if (parentContext.length > 0) {
      return parentContext.join(', ');
    }
    return 'Documented Corridor';
  };

  const placeBands: PrintPlaceBand[] = active.map((acc, idx) => {
    const primaryTitle = acc.mergedTitles[0] as string;
    const displayTitle =
      acc.mergedTitles.length === 2
        ? `${primaryTitle} & ${acc.mergedTitles[1]}`.toUpperCase()
        : acc.mergedTitles.length > 2
          ? `${primaryTitle} & REGION`.toUpperCase()
          : primaryTitle.toUpperCase();
    const subList = [...acc.subNames]
      .filter((s) => s.toLowerCase() !== primaryTitle.toLowerCase())
      .slice(0, 3);

    return {
      id: `band_${idx + 1}`,
      roman: romanNumeral(idx + 1),
      title: displayTitle,
      subtitle: subList.length > 0 ? subList.join(' · ') : deriveFallbackBandSubtitle(acc, primaryTitle),
      centroid: computeRepresentativeCentroid(acc),
      tint: idx % 2 === 0 ? '#FBF7EE' : '#F5EFE2',
      accent: BAND_ACCENTS[idx % BAND_ACCENTS.length] as string,
      placeIds: acc.placeIds,
    };
  });

  const placeLookup = new Map<string, string>();
  for (const band of placeBands) {
    for (const pid of band.placeIds) {
      placeLookup.set(pid, band.id);
    }
  }
  const defaultBandId = (placeBands[0] as PrintPlaceBand).id;

  const placeToBandId = (placeId: string | null): string => {
    if (!placeId) {
      return defaultBandId;
    }
    const direct = placeLookup.get(placeId);
    if (direct) {
      return direct;
    }
    const region = resolveRegionPlace(placeId);
    if (region) {
      const viaRegion = placeLookup.get(region.id);
      if (viaRegion) {
        return viaRegion;
      }
    }
    return defaultBandId;
  };

  return { placeBands, placeToBandId };
}

function buildTrajectories(
  bundle: ArchiveBundle,
  people: readonly PrintPerson[],
  validEvents: readonly ArchiveEvent[],
  placeToBandId: (placeId: string | null) => string,
  bandIndexById: ReadonlyMap<string, number>,
  fallbackStartYear: number
): {
  readonly trajectories: Map<string, PrintTrajectory>;
  readonly spansUsed: number;
  readonly migrationTransitions: number;
} {
  const validIds = new Set(people.map((p) => p.id));
  const spansByPerson = new Map<string, Array<{ readonly place_id: string; readonly start_year: number }>>();
  let spansUsed = 0;

  for (const span of bundle.residence_spans) {
    if (!validIds.has(span.person_id) || span.start_year === null) {
      continue;
    }
    let list = spansByPerson.get(span.person_id);
    if (!list) {
      list = [];
      spansByPerson.set(span.person_id, list);
    }
    list.push({ place_id: span.place_id, start_year: span.start_year });
    spansUsed += 1;
  }

  const moveEventsByPrincipal = new Map<string, ArchiveEvent[]>();
  for (const evt of validEvents) {
    if (evt.year === null || !evt.place_id) {
      continue;
    }
    const isMove =
      evt.category === 'migration' || evt.category === 'homestead' || evt.event_kind === 'residence_anchor';
    if (!isMove) {
      continue;
    }
    for (const part of evt.participants) {
      if (part.role !== 'principal' || !validIds.has(part.person_id)) {
        continue;
      }
      let list = moveEventsByPrincipal.get(part.person_id);
      if (!list) {
        list = [];
        moveEventsByPrincipal.set(part.person_id, list);
      }
      list.push(evt);
    }
  }

  const mergeAdjacent = (
    segs: readonly { bandId: string; startYear: number; endYear: number }[]
  ): PrintTrajectorySegment[] => {
    const out: PrintTrajectorySegment[] = [];
    for (const seg of segs) {
      const prev = out[out.length - 1];
      if (prev && prev.bandId === seg.bandId) {
        out[out.length - 1] = {
          bandId: prev.bandId,
          startYear: prev.startYear,
          endYear: Math.max(prev.endYear, seg.endYear),
        };
      } else {
        out.push({ bandId: seg.bandId, startYear: seg.startYear, endYear: seg.endYear });
      }
    }
    return out;
  };

  const trajectories = new Map<string, PrintTrajectory>();
  let migrationTransitions = 0;

  for (const p of people) {
    const bYr =
      p.birthYear ??
      (p.deathYear !== null ? Math.max(fallbackStartYear, p.deathYear - 35) : fallbackStartYear);
    const dYr = Math.max(bYr, p.deathYear ?? bYr + 60);
    const primaryBand = placeToBandId(p.placeId);
    const rawSpans = spansByPerson.get(p.id);
    const spans = rawSpans ? [...rawSpans].sort((a, b) => a.start_year - b.start_year) : [];
    const rawMoves = moveEventsByPrincipal.get(p.id);

    const anchors: Array<{ readonly year: number; readonly band: string; readonly prio: number }> = [];
    for (const s of spans) {
      anchors.push({
        year: Math.max(bYr, Math.min(dYr, s.start_year)),
        band: placeToBandId(s.place_id),
        prio: 3,
      });
    }

    if (rawMoves) {
      for (const e of rawMoves) {
        const eyr = e.year as number;
        if (eyr >= bYr - 1 && eyr <= dYr + 1) {
          anchors.push({
            year: Math.max(bYr, Math.min(dYr, eyr)),
            band: placeToBandId(e.place_id),
            prio: 2,
          });
        }
      }
    }

    anchors.sort((a, b) => a.year - b.year || b.prio - a.prio);
    const dedup: Array<{ readonly year: number; readonly band: string; readonly prio: number }> = [];
    for (const a of anchors) {
      const prev = dedup[dedup.length - 1];
      if (!prev) {
        dedup.push(a);
      } else if (Math.abs(a.year - prev.year) < 1) {
        if (a.prio > prev.prio) {
          dedup[dedup.length - 1] = a;
        }
      } else {
        dedup.push(a);
      }
    }

    const rawSegs: Array<{ bandId: string; startYear: number; endYear: number }> = [];
    if (dedup.length === 0) {
      rawSegs.push({ bandId: primaryBand, startYear: bYr, endYear: dYr });
    } else {
      const first = dedup[0] as { readonly year: number; readonly band: string; readonly prio: number };
      if (first.year > bYr) {
        rawSegs.push({ bandId: first.band, startYear: bYr, endYear: first.year });
      }
      for (let i = 0; i < dedup.length; i += 1) {
        const cur = dedup[i] as { readonly year: number; readonly band: string; readonly prio: number };
        const next = dedup[i + 1];
        const endY = next ? next.year : dYr;
        rawSegs.push({ bandId: cur.band, startYear: cur.year, endYear: Math.max(cur.year, endY) });
      }
    }

    let merged = mergeAdjacent(rawSegs);

    // Smooth brief distant excursion spikes (e.g. a <=6-year schooling/visit trip
    // that jumps >=3 bands away and immediately returns to the surrounding region)
    if (merged.length >= 3) {
      const smoothed: Array<{ bandId: string; startYear: number; endYear: number }> = [];
      for (let i = 0; i < merged.length; i += 1) {
        const cur = merged[i] as PrintTrajectorySegment;
        const prev = i > 0 ? merged[i - 1] : undefined;
        const next = i < merged.length - 1 ? merged[i + 1] : undefined;
        const dur = cur.endYear - cur.startYear;
        if (prev && next && dur <= 6) {
          const curIdx = bandIndexById.get(cur.bandId) as number;
          const prevIdx = bandIndexById.get(prev.bandId) as number;
          const nextIdx = bandIndexById.get(next.bandId) as number;
          const jumpOut = Math.abs(curIdx - prevIdx);
          const jumpBack = Math.abs(curIdx - nextIdx);
          const baseDist = Math.abs(prevIdx - nextIdx);
          if (jumpOut >= 3 && jumpBack >= 3 && baseDist <= 2) {
            smoothed.push({ bandId: prev.bandId, startYear: cur.startYear, endYear: cur.endYear });
            continue;
          }
        }
        smoothed.push({ ...cur });
      }
      merged = mergeAdjacent(smoothed);
    }

    merged[0] = { ...(merged[0] as PrintTrajectorySegment), startYear: bYr };
    merged[merged.length - 1] = { ...(merged[merged.length - 1] as PrintTrajectorySegment), endYear: dYr };

    migrationTransitions += Math.max(0, merged.length - 1);
    trajectories.set(p.id, { person: p, segments: merged, spanCount: spans.length });
  }

  return { trajectories, spansUsed, migrationTransitions };
}

function selectMilestoneEvents(
  validEvents: readonly ArchiveEvent[],
  byId: ReadonlyMap<string, PrintPerson>,
  placesById: ReadonlyMap<string, Place>,
  placeToBandId: (placeId: string | null) => string,
  focalPersonId: string | null,
  yearMin: number,
  yearMax: number
): readonly PrintMilestoneEvent[] {
  const MAX_BUCKET = 119;
  const buckets: Array<
    Array<{ readonly evt: ArchiveEvent; readonly principalId: string | null }> | undefined
  > = new Array(MAX_BUCKET + 1);
  let highestScore = -1;

  for (let i = 0; i < validEvents.length; i += 1) {
    const evt = validEvents[i];
    if (!evt || evt.year === null || evt.title.trim().length === 0) {
      continue;
    }
    let score = 0;
    if (evt.scope === 'national' || evt.scope === 'global') {
      score += 25;
    } else if (evt.scope === 'family') {
      score += 18;
    }
    if (evt.category === 'migration' || evt.category === 'family_milestone') {
      score += 22;
    }
    if (evt.severity_rank !== null && evt.severity_rank !== undefined) {
      score += Math.min(20, Math.max(0, Math.trunc(evt.severity_rank * 4)));
    }
    let principalId: string | null = null;
    const pts = evt.participants;
    for (let j = 0; j < pts.length; j += 1) {
      const pt = pts[j];
      if (pt && pt.role === 'principal' && byId.has(pt.person_id)) {
        principalId = pt.person_id;
        break;
      }
    }
    if (principalId !== null && focalPersonId && principalId === focalPersonId) {
      score += 26;
    }
    if (evt.place_id) {
      score += 6;
    }
    const clampedScore = score > MAX_BUCKET ? MAX_BUCKET : score < 0 ? 0 : score;
    if (clampedScore > highestScore) {
      highestScore = clampedScore;
    }
    let bucket = buckets[clampedScore];
    if (!bucket) {
      bucket = [];
      buckets[clampedScore] = bucket;
    }
    bucket.push({ evt, principalId });
  }

  if (highestScore < 0) {
    return [];
  }

  const maxEvents = 14;
  const minGapYears = Math.max(2, Math.floor((yearMax - yearMin) / (maxEvents * 3.2)));
  const picked: Array<{ readonly evt: ArchiveEvent; readonly principalId: string | null }> = [];

  for (let s = highestScore; s >= 0 && picked.length < maxEvents; s -= 1) {
    const bucket = buckets[s];
    if (!bucket || bucket.length === 0) {
      continue;
    }
    if (bucket.length > 1) {
      bucket.sort((a, b) => (a.evt.year as number) - (b.evt.year as number));
    }
    for (let i = 0; i < bucket.length && picked.length < maxEvents; i += 1) {
      const cand = bucket[i] as { readonly evt: ArchiveEvent; readonly principalId: string | null };
      const yr = cand.evt.year as number;
      let tooClose = false;
      for (let k = 0; k < picked.length; k += 1) {
        if (Math.abs(((picked[k]?.evt.year as number) ?? 0) - yr) < minGapYears) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        picked.push(cand);
      }
    }
  }

  picked.sort((a, b) => (a.evt.year as number) - (b.evt.year as number));

  return picked.map(({ evt, principalId }) => {
    const place = evt.place_id ? placesById.get(evt.place_id) : null;
    const person = principalId ? byId.get(principalId) : null;
    const cleanTitle = shortTitle(evt.title.trim(), 28);
    const rawSub = place ? place.full_name : (person?.fullName ?? evt.display_date);
    const subtitle = shortTitle(rawSub, 32);
    const emphasis =
      evt.scope === 'national' ||
      (focalPersonId !== null && principalId === focalPersonId) ||
      (evt.severity_rank !== null && evt.severity_rank !== undefined && evt.severity_rank >= 4);
    return {
      event: evt,
      id: evt.id,
      year: evt.year as number,
      shortTitle: cleanTitle,
      subtitle,
      personId: principalId,
      bandId: placeToBandId(evt.place_id ?? person?.placeId ?? null),
      emphasis,
    };
  });
}

function cleanPlaceFriezeTitle(place: Place): string {
  const caption = place.photo_caption?.trim();
  if (!caption) {
    return shortTitle(place.name, 28);
  }
  const beforeDash = caption.split(/\s+[—–-]\s+/)[0] as string;
  const withoutParens = beforeDash.replace(/\s*\([^)]*\)/g, '').trim();
  const stripped = withoutParens
    .replace(
      /^(?:Historical marker at (?:the )?|Reconstructed (?:pioneer )?(?:living-history )?|View of (?:the )?|Photograph of (?:the )?)/i,
      ''
    )
    .trim();
  const firstClause = (stripped.split(',')[0] as string).trim();
  if (firstClause.length >= 6 && firstClause.length <= 32) {
    return typographicQuotes(`${firstClause.charAt(0).toUpperCase()}${firstClause.slice(1)}`);
  }
  if (place.name.length >= 3 && place.name.length <= 28) {
    return typographicQuotes(place.name);
  }
  return shortTitle(firstClause, 28);
}

function buildPlaceFrieze(
  bundle: ArchiveBundle,
  validEvents: readonly ArchiveEvent[],
  placeToBandId: (placeId: string | null) => string,
  options: ArchivalWallPrintOptions
): readonly PrintPlaceFriezeItem[] {
  if (options.includePortraits === false) {
    return [];
  }
  const yearsByPlace = new Map<string, { min: number; max: number }>();
  const recordYear = (placeId: string, yr: number): void => {
    const prev = yearsByPlace.get(placeId);
    if (!prev) {
      yearsByPlace.set(placeId, { min: yr, max: yr });
    } else {
      if (yr < prev.min) prev.min = yr;
      if (yr > prev.max) prev.max = yr;
    }
  };

  for (const span of bundle.residence_spans) {
    if (span.start_year !== null) {
      recordYear(span.place_id, span.start_year);
    }
    if (span.end_year !== null) {
      recordYear(span.place_id, span.end_year);
    }
  }
  for (const evt of validEvents) {
    if (evt.place_id && evt.year !== null) {
      recordYear(evt.place_id, evt.year);
    }
  }

  const items: PrintPlaceFriezeItem[] = [];
  for (const place of bundle.places) {
    const href = resolveMediaHref(
      place.photo_url,
      options.placePhotoDataUris?.[place.id],
      options.mediaBaseUrl
    );
    if (!href) {
      continue;
    }
    const range = yearsByPlace.get(place.id);
    const yr = range?.min ?? 1850;
    const dateLabel =
      range && range.max - range.min >= 2 && range.max - range.min <= 45
        ? `${range.min}–${range.max}`
        : String(yr);
    const subParts = place.full_name
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanSub =
      subParts.length >= 3 ? `${subParts[0]}, ${subParts[subParts.length - 1]}` : place.full_name;
    items.push({
      placeId: place.id,
      title: cleanPlaceFriezeTitle(place),
      subtitle: shortTitle(cleanSub, 30),
      year: yr,
      dateLabel,
      bandId: placeToBandId(place.id),
      photoHref: href,
    });
  }

  items.sort((a, b) => a.year - b.year || a.title.localeCompare(b.title));
  return items.slice(0, 8);
}

export function preparePrintArchive(
  bundle: ArchiveBundle,
  options: ArchivalWallPrintOptions = {}
): PreparedPrintArchive {
  const includePortraits = options.includePortraits !== false;
  const includeEvents = options.includeEvents !== false;

  const eligiblePeople: Person[] = [];
  const excludedIds = new Set<string>();
  const eligiblePeopleById = new Map<string, Person>();

  for (const p of bundle.people) {
    if (isExcludedLivingPerson(p)) {
      excludedIds.add(p.id);
    } else {
      eligiblePeople.push(p);
      eligiblePeopleById.set(p.id, p);
    }
  }
  const redactedCount = Math.max(excludedIds.size, bundle.meta.counts.living_redacted);
  const placesById = new Map<string, Place>(bundle.places.map((pl) => [pl.id, pl]));

  const parentsOf = new Map<string, Set<string>>();
  const childrenOf = new Map<string, Set<string>>();
  const spousesOf = new Map<string, Set<string>>();
  for (const p of eligiblePeople) {
    parentsOf.set(p.id, new Set<string>());
    childrenOf.set(p.id, new Set<string>());
    spousesOf.set(p.id, new Set<string>());
  }

  for (const edge of bundle.kinship) {
    if (!eligiblePeopleById.has(edge.from) || !eligiblePeopleById.has(edge.to)) {
      continue;
    }
    if (edge.relation === 'parent') {
      (childrenOf.get(edge.from) as Set<string>).add(edge.to);
      (parentsOf.get(edge.to) as Set<string>).add(edge.from);
    } else if (edge.relation === 'child') {
      (parentsOf.get(edge.from) as Set<string>).add(edge.to);
      (childrenOf.get(edge.to) as Set<string>).add(edge.from);
    } else {
      (spousesOf.get(edge.from) as Set<string>).add(edge.to);
      (spousesOf.get(edge.to) as Set<string>).add(edge.from);
    }
  }

  const spanCountsByPerson = new Map<string, number>();
  for (const span of bundle.residence_spans) {
    if (eligiblePeopleById.has(span.person_id)) {
      spanCountsByPerson.set(span.person_id, (spanCountsByPerson.get(span.person_id) ?? 0) + 1);
    }
  }

  const validEvents = bundle.events.filter((evt) => {
    for (const pt of evt.participants) {
      if (excludedIds.has(pt.person_id)) {
        return false;
      }
    }
    return true;
  });

  const generations = computeGenerations(eligiblePeople, parentsOf, childrenOf, spousesOf);

  const focalPersonId = pickFocalPersonId(
    eligiblePeople,
    eligiblePeopleById,
    options.focalPersonId,
    parentsOf,
    childrenOf,
    spousesOf,
    spanCountsByPerson,
    generations
  );

  let focalSpouseId: string | null = null;
  if (focalPersonId) {
    const focalSpouses = [...(spousesOf.get(focalPersonId) as Set<string>)];
    const focalKids = childrenOf.get(focalPersonId) as Set<string>;
    focalSpouses.sort((a, b) => {
      let aShared = 0;
      for (const k of childrenOf.get(a) as Set<string>) {
        if (focalKids.has(k)) aShared += 1;
      }
      let bShared = 0;
      for (const k of childrenOf.get(b) as Set<string>) {
        if (focalKids.has(k)) bShared += 1;
      }
      return bShared - aShared || a.localeCompare(b);
    });
    focalSpouseId = focalSpouses[0] ?? null;
  }

  const directAncestors = focalPersonId ? collectReachableSet(parentsOf, focalPersonId) : new Set<string>();
  const directDescendants = focalPersonId
    ? collectReachableSet(childrenOf, focalPersonId)
    : new Set<string>();
  const spouseAncestors = focalSpouseId ? collectReachableSet(parentsOf, focalSpouseId) : new Set<string>();

  const rawBranchCounts = new Map<string, number>();
  const rawBranchOfPerson = new Map<string, string>();
  for (const p of eligiblePeople) {
    const key = (p.branch?.trim() || p.surname.trim().toLowerCase() || 'family').toLowerCase();
    rawBranchOfPerson.set(p.id, key);
    rawBranchCounts.set(key, (rawBranchCounts.get(key) ?? 0) + 1);
  }

  const focalBranchKey = focalPersonId ? (rawBranchOfPerson.get(focalPersonId) as string) : null;
  const focalSpouseBranchKey = focalSpouseId ? (rawBranchOfPerson.get(focalSpouseId) as string) : null;

  const sortedBranchKeys = [...rawBranchCounts.entries()]
    .sort((a, b) => {
      if (a[0] === focalBranchKey) return -1;
      if (b[0] === focalBranchKey) return 1;
      if (a[0] === focalSpouseBranchKey) return -1;
      if (b[0] === focalSpouseBranchKey) return 1;
      return b[1] - a[1] || a[0].localeCompare(b[0]);
    })
    .map(([k]) => k);

  const MAX_BRANCHES = BRANCH_SWATCHES.length;
  const keptBranchKeys =
    sortedBranchKeys.length > MAX_BRANCHES
      ? [...sortedBranchKeys.slice(0, MAX_BRANCHES - 1), 'allied']
      : sortedBranchKeys.length > 0
        ? sortedBranchKeys
        : ['family'];
  const keptBranchSet = new Set(keptBranchKeys);

  const branches: PrintBranchPalette[] = keptBranchKeys.map((key, idx) => {
    const swatch = BRANCH_SWATCHES[idx % BRANCH_SWATCHES.length] as Omit<PrintBranchPalette, 'key' | 'label'>;
    const label =
      options.branchLabels?.[key] ?? (key === 'allied' ? 'Allied Lines' : `${formatBranchTitle(key)} Line`);
    return {
      key,
      label: typographicQuotes(label),
      main: swatch.main,
      soft: swatch.soft,
      light: swatch.light,
      darkAccent: swatch.darkAccent,
      tint: swatch.tint,
    };
  });
  const branchByKey = new Map<string, PrintBranchPalette>(branches.map((b) => [b.key, b]));

  let portraitsCount = 0;
  let minBirthVal = Infinity;
  let maxDeathVal = -Infinity;
  let minAnyYear = Infinity;
  let maxAnyYear = -Infinity;
  let generationsCount = 0;

  const people: PrintPerson[] = eligiblePeople.map((raw) => {
    const rawBranch = rawBranchOfPerson.get(raw.id) as string;
    const branchKey = keptBranchSet.has(rawBranch) ? rawBranch : 'allied';
    const birthApprox = APPROX_RE.test(raw.birth_edtf);
    const deathApprox = APPROX_RE.test(raw.death_edtf);
    const portraitHref = includePortraits
      ? resolveMediaHref(
          raw.portrait_url ?? raw.thumb_url,
          options.portraitDataUris?.[raw.id],
          options.mediaBaseUrl
        )
      : null;
    if (portraitHref) {
      portraitsCount += 1;
    }
    const genVal = generations.get(raw.id) as number;
    if (genVal > generationsCount) {
      generationsCount = genVal;
    }
    if (raw.birth_year !== null) {
      if (raw.birth_year < minBirthVal) minBirthVal = raw.birth_year;
      if (raw.birth_year < minAnyYear) minAnyYear = raw.birth_year;
      if (raw.birth_year > maxAnyYear) maxAnyYear = raw.birth_year;
    }
    if (raw.death_year !== null) {
      if (raw.death_year > maxDeathVal) maxDeathVal = raw.death_year;
      if (raw.death_year < minAnyYear) minAnyYear = raw.death_year;
      if (raw.death_year > maxAnyYear) maxAnyYear = raw.death_year;
    }
    const place = raw.primary_place_id ? placesById.get(raw.primary_place_id) : null;
    return {
      raw,
      id: raw.id,
      fullName: raw.full_name,
      surname: raw.surname,
      branchKey,
      generation: genVal,
      birthYear: raw.birth_year,
      deathYear: raw.death_year,
      birthApprox,
      deathApprox,
      lifespanLabel: formatLifespan(raw.birth_year, raw.death_year, birthApprox, deathApprox),
      parents: [...(parentsOf.get(raw.id) as Set<string>)],
      children: [...(childrenOf.get(raw.id) as Set<string>)],
      spouses: [...(spousesOf.get(raw.id) as Set<string>)],
      portraitHref,
      placeId: raw.primary_place_id,
      placeName: place?.name ?? '',
      isFocal: raw.id === focalPersonId,
      isFocalSpouse: raw.id === focalSpouseId,
      isDirectLine: raw.id === focalPersonId || directAncestors.has(raw.id) || directDescendants.has(raw.id),
      isDirectAncestor: directAncestors.has(raw.id),
      isDirectDescendant: directDescendants.has(raw.id),
      isSpouseAncestor: spouseAncestors.has(raw.id) || raw.id === focalSpouseId,
    };
  });

  const byId = new Map<string, PrintPerson>(people.map((p) => [p.id, p]));

  const spousePairs: Array<readonly [string, string]> = [];
  const seenSpouse = new Set<string>();
  const parentChildEdges: Array<readonly [string, string]> = [];
  for (const p of people) {
    for (const sp of p.spouses) {
      const key = p.id < sp ? `${p.id}|${sp}` : `${sp}|${p.id}`;
      if (!seenSpouse.has(key)) {
        seenSpouse.add(key);
        spousePairs.push([p.id, sp]);
      }
    }
    for (const ch of p.children) {
      parentChildEdges.push([p.id, ch]);
    }
  }

  const hasAnyYear = Number.isFinite(minAnyYear);
  const minBirth = Number.isFinite(minBirthVal) ? minBirthVal : null;
  const maxDeath = Number.isFinite(maxDeathVal) ? maxDeathVal : hasAnyYear ? maxAnyYear : null;

  const rawMinYear = hasAnyYear ? minAnyYear : 1800;
  const rawMaxYear = hasAnyYear ? maxAnyYear : rawMinYear + 100;
  const yearMin = Math.floor((rawMinYear - 5) / 10) * 10;
  const yearMax = Math.max(yearMin + 40, Math.ceil((rawMaxYear + 10) / 10) * 10);

  const { placeBands, placeToBandId } = buildPlaceBands(bundle, people, placesById, validEvents);
  const bandIndexById = new Map<string, number>(placeBands.map((b, idx) => [b.id, idx]));
  const { trajectories, spansUsed, migrationTransitions } = buildTrajectories(
    bundle,
    people,
    validEvents,
    placeToBandId,
    bandIndexById,
    rawMinYear
  );

  const milestoneEvents = includeEvents
    ? selectMilestoneEvents(validEvents, byId, placesById, placeToBandId, focalPersonId, yearMin, yearMax)
    : [];

  const placeFrieze = buildPlaceFrieze(bundle, validEvents, placeToBandId, options);

  const marriageEvents: Array<{ readonly year: number; readonly pair: readonly [string, string] }> = [];
  const seenMarriageKey = new Set<string>();
  for (const evt of validEvents) {
    if (evt.category !== 'family_milestone' || evt.year === null) {
      continue;
    }
    let pA: string | null = null;
    let pB: string | null = null;
    for (const pt of evt.participants) {
      if (pt.role === 'principal' && byId.has(pt.person_id)) {
        if (!pA) {
          pA = pt.person_id;
        } else if (!pB) {
          pB = pt.person_id;
          break;
        }
      }
    }
    if (pA && pB) {
      const key = pA < pB ? `${pA}|${pB}` : `${pB}|${pA}`;
      if (!seenMarriageKey.has(key)) {
        seenMarriageKey.add(key);
        marriageEvents.push({ year: evt.year, pair: [pA, pB] });
      }
    }
  }

  const focalPerson = focalPersonId ? (byId.get(focalPersonId) as PrintPerson) : null;
  const focalSpouse = focalSpouseId ? (byId.get(focalSpouseId) as PrintPerson) : null;

  const defaultTitle =
    focalPerson &&
    focalSpouse &&
    focalPerson.surname &&
    focalSpouse.surname &&
    focalPerson.surname !== focalSpouse.surname
      ? `The ${focalPerson.surname} & ${focalSpouse.surname} Archive`
      : focalPerson?.surname
        ? `The ${focalPerson.surname} Family Archive`
        : 'Family Archival Wall Print';

  const defaultSubtitle = `${people.length} Documented ${people.length === 1 ? 'Life' : 'Lives'} · ${generationsCount} ${generationsCount === 1 ? 'Generation' : 'Generations'} (${formatYearSpan(minBirth, maxDeath)})`;

  const resolvedTitle = typographicQuotes(options.archiveTitle?.trim() || defaultTitle);
  const resolvedSubtitle = typographicQuotes(options.archiveSubtitle?.trim() || defaultSubtitle);

  return {
    title: resolvedTitle,
    subtitle: resolvedSubtitle,
    people,
    byId,
    placesById,
    branches,
    branchByKey,
    spousePairs,
    parentChildEdges,
    focalPerson,
    focalSpouse,
    yearMin,
    yearMax,
    minBirth,
    maxDeath,
    generationsCount,
    placeBands,
    trajectories,
    migrationTransitions,
    milestoneEvents,
    placeFrieze,
    marriageEvents,
    stats: {
      peopleCount: people.length,
      generationsCount,
      placesCount: placesById.size,
      spansCount: spansUsed,
      eventsCount: validEvents.length,
      portraitsCount,
      redactedCount,
    },
  };
}
