import { getCurrentReferenceYear } from '../clock.js';
import type { ArchiveBundle, KinshipEdge, Person, Place } from '../schemas/entities.js';

/** Maximum active kinship edges materialized for server-side OG kinship resolution. */
export const MAX_KINSHIP_OG_EDGES = 100_000;

export interface KinshipStep {
  fromId: string;
  toId: string;
  relation: 'parent' | 'child' | 'spouse';
}

export interface KinshipPathResult {
  connected: boolean;
  steps: KinshipStep[];
  personIds: string[];
  relationshipLabel: string;
  overlapYears: {
    start: number;
    end: number;
    durationYears: number;
  } | null;
  sharedPlaces: {
    place: Place;
    distanceMiles: number;
  }[];
}

interface KinshipNeighborIdx {
  readonly toIdx: number;
  readonly relation: KinshipStep['relation'];
}

export interface CompiledKinshipEdgeGraph {
  readonly edgeCount: number;
  readonly idxById: ReadonlyMap<string, number>;
  readonly idByIdx: readonly string[];
  readonly adjByIdx: readonly (readonly KinshipNeighborIdx[])[];
  readonly visitedStamp: Int32Array;
  readonly prevFromIdx: Int32Array;
  readonly prevRelByIdx: KinshipStep['relation'][];
  readonly queue: Int32Array;
  stamp: number;
}

interface CompiledKinshipGraph extends CompiledKinshipEdgeGraph {
  readonly peopleRef: ArchiveBundle['people'];
  readonly eventsRef: ArchiveBundle['events'];
  readonly kinshipRef: ArchiveBundle['kinship'];
  readonly personByIdx: readonly (Person | undefined)[];
  readonly placesByIdx: readonly (ReadonlySet<string> | undefined)[];
}

const kinshipGraphCache = new WeakMap<ArchiveBundle, CompiledKinshipGraph>();

function invertKinshipRelation(relation: KinshipStep['relation']): KinshipStep['relation'] {
  if (relation === 'parent') {
    return 'child';
  }
  if (relation === 'child') {
    return 'parent';
  }
  return 'spouse';
}

const NEIGHBOR_SET_THRESHOLD = 8;

function relationCode(relation: KinshipStep['relation']): number {
  return relation === 'parent' ? 0 : relation === 'child' ? 1 : 2;
}

function pushUniqueNeighbor(
  list: KinshipNeighborIdx[],
  seenSets: (Set<number> | undefined)[],
  nodeIdx: number,
  toIdx: number,
  relation: KinshipStep['relation']
): void {
  let seen = seenSets[nodeIdx];
  if (seen === undefined) {
    if (list.length < NEIGHBOR_SET_THRESHOLD) {
      for (let i = 0; i < list.length; i += 1) {
        const existing = list[i] as KinshipNeighborIdx;
        if (existing.toIdx === toIdx && existing.relation === relation) {
          return;
        }
      }
      list.push({ toIdx, relation });
      return;
    }
    seen = new Set<number>();
    for (let i = 0; i < list.length; i += 1) {
      const existing = list[i] as KinshipNeighborIdx;
      seen.add(existing.toIdx * 3 + relationCode(existing.relation));
    }
    seenSets[nodeIdx] = seen;
  }
  const key = toIdx * 3 + relationCode(relation);
  if (seen.has(key)) {
    return;
  }
  seen.add(key);
  list.push({ toIdx, relation });
}

export function compileKinshipEdgeGraph(edges: readonly KinshipEdge[]): CompiledKinshipEdgeGraph {
  const idxById = new Map<string, number>();
  const idByIdx: string[] = [];
  const adjByIdx: KinshipNeighborIdx[][] = [];
  const seenByIdx: (Set<number> | undefined)[] = [];

  const ensureNode = (id: string): number => {
    let idx = idxById.get(id);
    if (idx === undefined) {
      idx = idByIdx.length;
      idxById.set(id, idx);
      idByIdx.push(id);
      adjByIdx.push([]);
      seenByIdx.push(undefined);
    }
    return idx;
  };

  for (const edge of edges) {
    const u = ensureNode(edge.from);
    const v = ensureNode(edge.to);
    pushUniqueNeighbor(adjByIdx[u] as KinshipNeighborIdx[], seenByIdx, u, v, edge.relation);
  }
  for (const edge of edges) {
    const u = idxById.get(edge.from);
    const v = idxById.get(edge.to);
    if (u !== undefined && v !== undefined) {
      pushUniqueNeighbor(
        adjByIdx[v] as KinshipNeighborIdx[],
        seenByIdx,
        v,
        u,
        invertKinshipRelation(edge.relation)
      );
    }
  }

  const nodeCount = idByIdx.length;
  return {
    edgeCount: edges.length,
    idxById,
    idByIdx,
    adjByIdx,
    visitedStamp: new Int32Array(nodeCount),
    prevFromIdx: new Int32Array(nodeCount),
    prevRelByIdx: new Array<KinshipStep['relation']>(nodeCount),
    queue: new Int32Array(Math.max(1, nodeCount)),
    stamp: 0,
  };
}

function buildKinshipGraph(bundle: ArchiveBundle): CompiledKinshipGraph {
  const idxById = new Map<string, number>();
  const idByIdx: string[] = [];
  const personByIdx: (Person | undefined)[] = [];
  const adjByIdx: KinshipNeighborIdx[][] = [];
  const seenByIdx: (Set<number> | undefined)[] = [];

  const ensureNode = (id: string): number => {
    let idx = idxById.get(id);
    if (idx === undefined) {
      idx = idByIdx.length;
      idxById.set(id, idx);
      idByIdx.push(id);
      personByIdx.push(undefined);
      adjByIdx.push([]);
      seenByIdx.push(undefined);
    }
    return idx;
  };

  for (const p of bundle.people) {
    const idx = ensureNode(p.id);
    personByIdx[idx] = p;
  }

  for (const edge of bundle.kinship) {
    const u = ensureNode(edge.from);
    const v = ensureNode(edge.to);
    pushUniqueNeighbor(adjByIdx[u] as KinshipNeighborIdx[], seenByIdx, u, v, edge.relation);
  }
  for (const edge of bundle.kinship) {
    const u = idxById.get(edge.from);
    const v = idxById.get(edge.to);
    if (u !== undefined && v !== undefined) {
      pushUniqueNeighbor(
        adjByIdx[v] as KinshipNeighborIdx[],
        seenByIdx,
        v,
        u,
        invertKinshipRelation(edge.relation)
      );
    }
  }

  const nodeCount = idByIdx.length;
  const placesByIdx = new Array<Set<string> | undefined>(nodeCount);
  for (const ev of bundle.events) {
    if (!ev.place_id) {
      continue;
    }
    for (const pt of ev.participants) {
      const pIdx = idxById.get(pt.person_id);
      if (pIdx === undefined) {
        continue;
      }
      let set = placesByIdx[pIdx];
      if (!set) {
        set = new Set<string>();
        placesByIdx[pIdx] = set;
      }
      set.add(ev.place_id);
    }
  }

  return {
    edgeCount: bundle.kinship.length,
    peopleRef: bundle.people,
    eventsRef: bundle.events,
    kinshipRef: bundle.kinship,
    idxById,
    idByIdx,
    personByIdx,
    placesByIdx,
    adjByIdx,
    visitedStamp: new Int32Array(nodeCount),
    prevFromIdx: new Int32Array(nodeCount),
    prevRelByIdx: new Array<KinshipStep['relation']>(nodeCount),
    queue: new Int32Array(Math.max(1, nodeCount)),
    stamp: 0,
  };
}

function getOrBuildKinshipGraph(bundle: ArchiveBundle): CompiledKinshipGraph {
  const cached = kinshipGraphCache.get(bundle);
  if (
    cached &&
    cached.peopleRef === bundle.people &&
    cached.eventsRef === bundle.events &&
    cached.kinshipRef === bundle.kinship
  ) {
    return cached;
  }
  const built = buildKinshipGraph(bundle);
  kinshipGraphCache.set(bundle, built);
  return built;
}

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${n}th`;
  }
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function describeBloodRelation(up: number, down: number): string {
  if (up === 0 && down === 0) {
    return 'Same person';
  }
  if (up > 0 && down === 0) {
    if (up === 1) {
      return 'Child of';
    }
    if (up === 2) {
      return 'Grandchild of';
    }
    if (up === 3) {
      return 'Great-Grandchild of';
    }
    return `${ordinal(up - 2)} Great-Grandchild of`;
  }
  if (down > 0 && up === 0) {
    if (down === 1) {
      return 'Parent of';
    }
    if (down === 2) {
      return 'Grandparent of';
    }
    if (down === 3) {
      return 'Great-Grandparent of';
    }
    return `${ordinal(down - 2)} Great-Grandparent of`;
  }
  if (up === 1 && down === 1) {
    return 'Sibling of';
  }
  if (up === 1 && down === 2) {
    return 'Aunt / Uncle of';
  }
  if (up === 2 && down === 1) {
    return 'Niece / Nephew of';
  }
  if (up === 1 && down > 2) {
    const greats = down - 2;
    return greats === 1 ? 'Great-Aunt / Great-Uncle of' : `${ordinal(greats)} Great-Aunt / Uncle of`;
  }
  if (down === 1 && up > 2) {
    const greats = up - 2;
    return greats === 1 ? 'Great-Niece / Great-Nephew of' : `${ordinal(greats)} Great-Niece / Nephew of`;
  }
  const degree = Math.min(up, down) - 1;
  const removed = Math.abs(up - down);
  if (removed === 0) {
    return `${ordinal(degree)} Cousin of`;
  }
  let removedLabel = `${removed}x`;
  if (removed === 1) {
    removedLabel = 'once';
  } else if (removed === 2) {
    removedLabel = 'twice';
  }
  return `${ordinal(degree)} Cousin ${removedLabel} removed of`;
}

export function describeKinshipSteps(steps: readonly KinshipStep[]): string {
  const stepCount = steps.length;
  const firstStep = steps[0];
  if (!firstStep) {
    return 'Same person';
  }
  if (stepCount === 1 && firstStep.relation === 'spouse') {
    return 'Spouse of';
  }

  let spouseCount = 0;
  let singleSpouseIdx = -1;
  let stepIdx = 0;
  for (const st of steps) {
    if (st.relation === 'spouse') {
      spouseCount += 1;
      singleSpouseIdx = stepIdx;
      if (spouseCount > 1) {
        break;
      }
    }
    stepIdx += 1;
  }

  if (spouseCount === 0) {
    let up = 0;
    let down = 0;
    let seenDown = false;
    let monotonic = true;
    for (const s of steps) {
      if (s.relation === 'child') {
        if (seenDown) {
          monotonic = false;
        }
        up += 1;
      } else {
        seenDown = true;
        down += 1;
      }
    }
    if (monotonic) {
      return describeBloodRelation(up, down);
    }
    return `Connected by ${stepCount} genealogical steps`;
  }

  if (spouseCount === 1) {
    if (singleSpouseIdx === 0) {
      const rest = describeKinshipSteps(steps.slice(1));
      if (rest === 'Child of') {
        return 'Child-in-Law of';
      }
      if (rest === 'Sibling of') {
        return 'Sibling-in-Law of';
      }
      return `Spouse of ${rest}`;
    }
    if (singleSpouseIdx === stepCount - 1) {
      const prefix = describeKinshipSteps(steps.slice(0, -1));
      if (prefix === 'Parent of') {
        return 'Parent-in-Law of';
      }
      if (prefix === 'Sibling of') {
        return 'Sibling-in-Law of';
      }
      return `${prefix.replace(/ of$/, '')} of Spouse of`;
    }
  }

  return `Related by marriage (${stepCount} steps)`;
}

export function computeLifeOverlap(
  a: Person,
  b: Person,
  referenceYear = getCurrentReferenceYear()
): KinshipPathResult['overlapYears'] {
  const aStart = a.birth_year;
  const bStart = b.birth_year;
  if (aStart === null || bStart === null) {
    return null;
  }
  const aEnd = a.death_year ?? (a.is_living ? referenceYear : aStart + 72);
  const bEnd = b.death_year ?? (b.is_living ? referenceYear : bStart + 72);
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  if (end < start) {
    return null;
  }
  return { start, end, durationYears: Math.max(1, end - start) };
}

function runKinshipBfs(params: {
  graph: CompiledKinshipEdgeGraph;
  fromId: string;
  toId: string;
  overlapYears: KinshipPathResult['overlapYears'];
  sharedPlaces: KinshipPathResult['sharedPlaces'];
}): KinshipPathResult {
  const { graph, fromId, toId, overlapYears, sharedPlaces } = params;
  if (fromId === toId) {
    return {
      connected: true,
      steps: [],
      personIds: [fromId],
      relationshipLabel: 'Same person',
      overlapYears,
      sharedPlaces,
    };
  }

  const fromIdx = graph.idxById.get(fromId);
  const toIdx = graph.idxById.get(toId);
  if (fromIdx === undefined || toIdx === undefined) {
    return {
      connected: false,
      steps: [],
      personIds: [],
      relationshipLabel: 'No documented kinship path in this archive slice',
      overlapYears,
      sharedPlaces,
    };
  }

  const stamp = (graph.stamp + 1) & 0x3fffffff || 1;
  if (stamp === 1) {
    graph.visitedStamp.fill(0);
  }
  graph.stamp = stamp;

  const { visitedStamp, prevFromIdx, prevRelByIdx, queue, adjByIdx, idByIdx } = graph;
  visitedStamp[fromIdx] = stamp;
  queue[0] = fromIdx;
  let qHead = 0;
  let qTail = 1;
  let found = false;

  while (qHead < qTail && !found) {
    const cur = queue[qHead] as number;
    qHead += 1;
    const neighbors = adjByIdx[cur] as readonly KinshipNeighborIdx[];
    for (const edge of neighbors) {
      const next = edge.toIdx;
      if (visitedStamp[next] === stamp) {
        continue;
      }
      visitedStamp[next] = stamp;
      prevFromIdx[next] = cur;
      prevRelByIdx[next] = edge.relation;
      if (next === toIdx) {
        found = true;
        break;
      }
      queue[qTail] = next;
      qTail += 1;
    }
  }

  if (!found) {
    return {
      connected: false,
      steps: [],
      personIds: [],
      relationshipLabel: 'No documented kinship path in this archive slice',
      overlapYears,
      sharedPlaces,
    };
  }

  let depth = 0;
  let cursor = toIdx;
  while (cursor !== fromIdx) {
    depth += 1;
    cursor = prevFromIdx[cursor] as number;
  }

  const steps = new Array<KinshipStep>(depth);
  const personIds = new Array<string>(depth + 1);
  personIds[0] = fromId;

  cursor = toIdx;
  for (let i = depth - 1; i >= 0; i -= 1) {
    const pIdx = prevFromIdx[cursor] as number;
    const toPersonId = idByIdx[cursor] as string;
    steps[i] = {
      fromId: idByIdx[pIdx] as string,
      toId: toPersonId,
      relation: prevRelByIdx[cursor] as KinshipStep['relation'],
    };
    personIds[i + 1] = toPersonId;
    cursor = pIdx;
  }

  return {
    connected: true,
    steps,
    personIds,
    relationshipLabel: describeKinshipSteps(steps),
    overlapYears,
    sharedPlaces,
  };
}

export function findKinshipPathInEdgeGraph(params: {
  fromId: string;
  toId: string;
  graph: CompiledKinshipEdgeGraph;
  fromPerson?: Person | undefined;
  toPerson?: Person | undefined;
  referenceYear?: number | undefined;
}): KinshipPathResult {
  const { fromId, toId, graph, fromPerson, toPerson, referenceYear = getCurrentReferenceYear() } = params;
  const overlapYears =
    fromPerson && toPerson ? computeLifeOverlap(fromPerson, toPerson, referenceYear) : null;
  return runKinshipBfs({
    graph,
    fromId,
    toId,
    overlapYears,
    sharedPlaces: [],
  });
}

export function findKinshipPath(params: {
  fromId: string;
  toId: string;
  bundle: ArchiveBundle;
  placesById: ReadonlyMap<string, Place>;
  referenceYear?: number | undefined;
}): KinshipPathResult {
  const { fromId, toId, bundle, placesById, referenceYear = getCurrentReferenceYear() } = params;
  const graph = getOrBuildKinshipGraph(bundle);
  const fromIdx = graph.idxById.get(fromId);
  const toIdx = graph.idxById.get(toId);

  const personA = fromIdx !== undefined ? graph.personByIdx[fromIdx] : undefined;
  const personB = toIdx !== undefined ? graph.personByIdx[toIdx] : undefined;
  const overlapYears = personA && personB ? computeLifeOverlap(personA, personB, referenceYear) : null;

  const placesA = fromIdx !== undefined ? graph.placesByIdx[fromIdx] : undefined;
  const placesB = toIdx !== undefined ? graph.placesByIdx[toIdx] : undefined;
  const sharedPlaces: { place: Place; distanceMiles: number }[] = [];
  if (placesA && placesB) {
    const [smaller, larger] = placesA.size <= placesB.size ? [placesA, placesB] : [placesB, placesA];
    for (const pid of smaller) {
      if (larger.has(pid)) {
        const pl = placesById.get(pid);
        if (pl && pl.place_type !== 'country' && pl.place_type !== 'state') {
          sharedPlaces.push({ place: pl, distanceMiles: 0 });
        }
      }
    }
  }

  return runKinshipBfs({
    graph,
    fromId,
    toId,
    overlapYears,
    sharedPlaces,
  });
}
