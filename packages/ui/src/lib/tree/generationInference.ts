import { fastLocaleCompare, type KinshipEdge, type Person } from '@kinloom/core';

export function addUnique(map: Map<string, string[]>, key: string, value: string): void {
  const existing = map.get(key);
  if (!existing) {
    map.set(key, [value]);
    return;
  }
  if (!existing.includes(value)) {
    existing.push(value);
  }
}

export interface KinshipAdjacencyMaps {
  readonly parentMap: Map<string, string[]>;
  readonly childMap: Map<string, string[]>;
  readonly spouseMap: Map<string, string[]>;
}

export function buildKinshipAdjacencyMaps(
  kinship: readonly KinshipEdge[],
  allowedIds?: { has(id: string): boolean } | undefined
): KinshipAdjacencyMaps {
  const parentMap = new Map<string, string[]>();
  const childMap = new Map<string, string[]>();
  const spouseMap = new Map<string, string[]>();

  for (const edge of kinship) {
    if (allowedIds && (!allowedIds.has(edge.from) || !allowedIds.has(edge.to))) {
      continue;
    }
    if (edge.relation === 'parent') {
      addUnique(childMap, edge.from, edge.to);
      addUnique(parentMap, edge.to, edge.from);
    } else if (edge.relation === 'child') {
      addUnique(childMap, edge.to, edge.from);
      addUnique(parentMap, edge.from, edge.to);
    } else if (edge.relation === 'spouse') {
      addUnique(spouseMap, edge.from, edge.to);
      addUnique(spouseMap, edge.to, edge.from);
    }
  }

  return { parentMap, childMap, spouseMap };
}

const DEFAULT_GENERATION_SPAN_YEARS = 28;

function dedupSortNums(arr: number[]): number[] {
  if (arr.length <= 1) return arr;
  arr.sort((a, b) => a - b);
  let w = 1;
  for (let i = 1; i < arr.length; i += 1) {
    if (arr[i] !== arr[w - 1]) arr[w++] = arr[i] as number;
  }
  arr.length = w;
  return arr;
}

function insertSortedNum(arr: number[], val: number): void {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((arr[mid] as number) < val) lo = mid + 1;
    else hi = mid;
  }
  arr.splice(lo, 0, val);
}

function estimateRefYearForGen(targetGen: number, refMedians: ReadonlyMap<number, number>): number | null {
  const direct = refMedians.get(targetGen);
  if (direct !== undefined) return direct;
  let nearestGen: number | null = null;
  let nearestDist = Number.POSITIVE_INFINITY;
  for (const g of refMedians.keys()) {
    const dist = Math.abs(g - targetGen);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestGen = g;
    }
  }
  if (nearestGen === null) return null;
  const base = refMedians.get(nearestGen);
  return base === undefined ? null : base + (targetGen - nearestGen) * DEFAULT_GENERATION_SPAN_YEARS;
}

export function inferGenerations(
  people: readonly Person[],
  kinship: readonly KinshipEdge[],
  parentMap?: ReadonlyMap<string, readonly string[]>,
  childMap?: ReadonlyMap<string, readonly string[]>,
  spouseMap?: ReadonlyMap<string, readonly string[]>
): Map<string, number> {
  const gen = new Map<string, number>();
  const n = people.length;
  if (n === 0) return gen;

  const sortedPeople = people.slice().sort((a, b) => fastLocaleCompare(a.id, b.id));
  const idToIdx = new Map<string, number>();
  for (let i = 0; i < n; i += 1) idToIdx.set((sortedPeople[i] as Person).id, i);

  const parentsIdx: (number[] | undefined)[] = new Array(n);
  const childrenIdx: (number[] | undefined)[] = new Array(n);
  const spousesIdx: (number[] | undefined)[] = new Array(n);
  const hasRawParent = new Uint8Array(n);
  const hasExternalParent = new Uint8Array(n);
  const hasAnyRawEdge = new Uint8Array(n);

  const addRaw = (table: (number[] | undefined)[], from: number, to: number | undefined): void => {
    hasAnyRawEdge[from] = 1;
    if (to !== undefined) (table[from] ??= []).push(to);
  };

  if (parentMap && childMap && spouseMap) {
    const mapList = (
      list: readonly string[] | undefined,
      i: number,
      markExt = false
    ): number[] | undefined => {
      if (!list?.length) return undefined;
      hasAnyRawEdge[i] = 1;
      const out: number[] = [];
      for (const s of list) {
        const idx = idToIdx.get(s);
        if (idx !== undefined) out.push(idx);
        else if (markExt) hasExternalParent[i] = 1;
      }
      return out.length > 0 ? dedupSortNums(out) : undefined;
    };
    for (let i = 0; i < n; i += 1) {
      const id = (sortedPeople[i] as Person).id;
      const pList = parentMap.get(id);
      if (pList?.length) {
        hasRawParent[i] = 1;
        parentsIdx[i] = mapList(pList, i, true);
      }
      childrenIdx[i] = mapList(childMap.get(id), i);
      spousesIdx[i] = mapList(spouseMap.get(id), i);
    }
  } else {
    for (const edge of kinship) {
      const a = idToIdx.get(edge.from);
      const b = idToIdx.get(edge.to);
      if (edge.relation === 'parent' || edge.relation === 'child') {
        const pIdx = edge.relation === 'parent' ? a : b;
        const cIdx = edge.relation === 'parent' ? b : a;
        if (pIdx !== undefined) addRaw(childrenIdx, pIdx, cIdx);
        if (cIdx !== undefined) {
          hasRawParent[cIdx] = 1;
          addRaw(parentsIdx, cIdx, pIdx);
          if (pIdx === undefined) hasExternalParent[cIdx] = 1;
        }
      } else if (edge.relation === 'spouse') {
        if (a !== undefined) addRaw(spousesIdx, a, b);
        if (b !== undefined) addRaw(spousesIdx, b, a);
      }
    }
    for (let i = 0; i < n; i += 1) {
      if (parentsIdx[i]) dedupSortNums(parentsIdx[i] as number[]);
      if (childrenIdx[i]) dedupSortNums(childrenIdx[i] as number[]);
      if (spousesIdx[i]) dedupSortNums(spousesIdx[i] as number[]);
    }
  }

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const connectedComponents: number[][] = [];
  const isolatedIndices: number[] = [];

  for (let i = 0; i < n; i += 1) {
    if (!hasAnyRawEdge[i]) {
      isolatedIndices.push(i);
      continue;
    }
    if (visited[i]) continue;
    const comp: number[] = [];
    let qHead = 0;
    let qTail = 1;
    queue[0] = i;
    visited[i] = 1;
    const enq = (adj: readonly number[] | undefined): void => {
      if (!adj) return;
      for (const nxt of adj) {
        if (!visited[nxt]) {
          visited[nxt] = 1;
          queue[qTail++] = nxt;
        }
      }
    };
    while (qHead < qTail) {
      const cur = queue[qHead++] as number;
      comp.push(cur);
      enq(parentsIdx[cur]);
      enq(childrenIdx[cur]);
      enq(spousesIdx[cur]);
    }
    comp.sort((a, b) => a - b);
    connectedComponents.push(comp);
  }
  connectedComponents.sort((a, b) => b.length - a.length || (a[0] ?? 0) - (b[0] ?? 0));

  const genArr = new Int32Array(n);
  const assigned = new Uint8Array(n);
  const compMark = new Int32Array(n);
  const seenMark = new Int32Array(n);
  const clusterMark = new Int32Array(n);
  const localGen = new Int32Array(n);
  const needRefMedians = connectedComponents.length > 1 || isolatedIndices.length > 0;
  const connectedYearsByGen = new Map<number, number[]>();
  const refMedians = new Map<number, number>();
  let minRefGen = Number.POSITIVE_INFINITY;
  let maxRefGen = Number.NEGATIVE_INFINITY;

  const recordComponentYears = (comp: readonly number[]): void => {
    if (!needRefMedians) return;
    for (const idx of comp) {
      const birthYear = (sortedPeople[idx] as Person).birth_year;
      if (birthYear == null) continue;
      const g = genArr[idx] as number;
      let list = connectedYearsByGen.get(g);
      if (list) insertSortedNum(list, birthYear);
      else {
        list = [birthYear];
        connectedYearsByGen.set(g, list);
        if (g < minRefGen) minRefGen = g;
        if (g > maxRefGen) maxRefGen = g;
      }
      refMedians.set(g, list[list.length >> 1] as number);
    }
  };

  let assignedCount = 0;
  for (let compIdx = 0; compIdx < connectedComponents.length; compIdx += 1) {
    const comp = connectedComponents[compIdx] as number[];
    const compStamp = compIdx + 1;

    let seed = -1;
    let firstRoot = -1;
    let bestRootYear = Number.POSITIVE_INFINITY;
    let bestAny = comp[0] ?? 0;
    let bestAnyYear = sortedPeople[bestAny]?.birth_year ?? Number.POSITIVE_INFINITY;
    for (const idx of comp) {
      compMark[idx] = compStamp;
      localGen[idx] = 0;
      const p = sortedPeople[idx];
      if (seed === -1 && p?.lineage_group === 'pivot_ancestor') seed = idx;
      const yr = p?.birth_year ?? Number.POSITIVE_INFINITY;
      if (!hasRawParent[idx] && (firstRoot === -1 || yr < bestRootYear)) {
        firstRoot = idx;
        bestRootYear = yr;
      }
      if (yr < bestAnyYear) {
        bestAny = idx;
        bestAnyYear = yr;
      }
    }
    if (seed === -1) seed = firstRoot !== -1 ? firstRoot : bestAny;

    seenMark[seed] = compStamp;
    let qHead = 0;
    let qTail = 1;
    queue[0] = seed;
    const visitLocal = (adj: readonly number[] | undefined, nextGen: number): void => {
      if (!adj) return;
      for (const nxt of adj) {
        if (compMark[nxt] === compStamp && seenMark[nxt] !== compStamp) {
          localGen[nxt] = nextGen;
          seenMark[nxt] = compStamp;
          queue[qTail++] = nxt;
        }
      }
    };
    while (qHead < qTail) {
      const cur = queue[qHead++] as number;
      const curGen = localGen[cur] as number;
      visitLocal(childrenIdx[cur], curGen + 1);
      visitLocal(parentsIdx[cur], curGen - 1);
      visitLocal(spousesIdx[cur], curGen);
    }

    const normalizeLocalMin = (): void => {
      let minVal = Number.POSITIVE_INFINITY;
      for (const idx of comp) {
        if (seenMark[idx] === compStamp && (localGen[idx] as number) < minVal) {
          minVal = localGen[idx] as number;
        }
      }
      if (Number.isFinite(minVal) && minVal !== 0) {
        for (const idx of comp) localGen[idx] = (localGen[idx] as number) - minVal;
      }
    };
    normalizeLocalMin();

    const maxForwardIter = Math.min(64, comp.length * 2 + 8);
    for (let iter = 0; iter < maxForwardIter; iter += 1) {
      let changed = false;
      for (const idx of comp) {
        if (!hasRawParent[idx]) continue;
        let maxParent = hasExternalParent[idx] ? 0 : Number.NEGATIVE_INFINITY;
        const parents = parentsIdx[idx];
        if (parents) {
          for (const pIdx of parents) {
            const pg = localGen[pIdx] as number;
            if (pg > maxParent) maxParent = pg;
          }
        }
        if ((localGen[idx] as number) < maxParent + 1) {
          localGen[idx] = maxParent + 1;
          changed = true;
        }
      }
      for (const idx of comp) {
        const spouses = spousesIdx[idx];
        if (!spouses) continue;
        for (const spIdx of spouses) {
          if (compMark[spIdx] !== compStamp) continue;
          const ga = localGen[idx] as number;
          const gb = localGen[spIdx] as number;
          if (ga !== gb) {
            localGen[idx] = localGen[spIdx] = Math.max(ga, gb);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    const spouseClusters: number[][] = [];
    for (const start of comp) {
      if (clusterMark[start] === compStamp) continue;
      const cluster: number[] = [];
      let chHead = 0;
      let chTail = 1;
      queue[0] = start;
      clusterMark[start] = compStamp;
      while (chHead < chTail) {
        const cur = queue[chHead++] as number;
        cluster.push(cur);
        const spouses = spousesIdx[cur];
        if (spouses) {
          for (const spIdx of spouses) {
            if (compMark[spIdx] === compStamp && clusterMark[spIdx] !== compStamp) {
              clusterMark[spIdx] = compStamp;
              queue[chTail++] = spIdx;
            }
          }
        }
      }
      spouseClusters.push(cluster);
    }

    const maxPullIter = Math.min(32, comp.length + 4);
    for (let iter = 0; iter < maxPullIter; iter += 1) {
      let changed = false;
      for (const cluster of spouseClusters) {
        let minChildGen = Number.POSITIVE_INFINITY;
        let curGen = Number.NEGATIVE_INFINITY;
        for (const idx of cluster) {
          const mg = localGen[idx] as number;
          if (mg > curGen) curGen = mg;
          const children = childrenIdx[idx];
          if (!children) continue;
          for (const cIdx of children) {
            if (compMark[cIdx] === compStamp && seenMark[cIdx] === compStamp) {
              const cg = localGen[cIdx] as number;
              if (cg < minChildGen) minChildGen = cg;
            }
          }
        }
        if (Number.isFinite(minChildGen) && minChildGen - 1 > curGen) {
          for (const idx of cluster) localGen[idx] = minChildGen - 1;
          changed = true;
        }
      }
      if (!changed) break;
    }
    normalizeLocalMin();

    let delta = 0;
    if (compIdx > 0 && refMedians.size > 0) {
      const dated: [number, number][] = [];
      let maxLocalGen = 0;
      for (const idx of comp) {
        const lg = localGen[idx] as number;
        if (lg > maxLocalGen) maxLocalGen = lg;
        const birthYear = (sortedPeople[idx] as Person).birth_year;
        if (birthYear != null) dated.push([lg, birthYear]);
      }
      if (dated.length > 0) {
        let bestDelta = 0;
        let bestErr = Number.POSITIVE_INFINITY;
        for (let cand = minRefGen - maxLocalGen - 2; cand <= maxRefGen + 2; cand += 1) {
          let err = 0;
          for (const [g, yr] of dated) {
            const expected = estimateRefYearForGen(g + cand, refMedians);
            if (expected !== null) err += Math.abs(yr - expected);
          }
          if (err < bestErr || (err === bestErr && Math.abs(cand) < Math.abs(bestDelta))) {
            bestErr = err;
            bestDelta = cand;
          }
        }
        delta = bestDelta;
      }
    }

    for (const idx of comp) {
      genArr[idx] = (localGen[idx] as number) + delta;
      assigned[idx] = 1;
    }
    assignedCount += comp.length;
    recordComponentYears(comp);
  }

  if (assignedCount > 0) {
    let minConnected = Number.POSITIVE_INFINITY;
    for (let i = 0; i < n; i += 1) {
      if (assigned[i] && (genArr[i] as number) < minConnected) minConnected = genArr[i] as number;
    }
    if (Number.isFinite(minConnected) && minConnected !== 0) {
      for (let i = 0; i < n; i += 1) {
        if (assigned[i]) genArr[i] = (genArr[i] as number) - minConnected;
      }
      if (isolatedIndices.length > 0) {
        connectedYearsByGen.clear();
        refMedians.clear();
        minRefGen = Number.POSITIVE_INFINITY;
        maxRefGen = Number.NEGATIVE_INFINITY;
        for (const comp of connectedComponents) recordComponentYears(comp);
      }
    }
  }

  if (isolatedIndices.length > 0) {
    const isolatedIdSet = new Set(isolatedIndices.map((idx) => (sortedPeople[idx] as Person).id));
    const isolatedSpousesById = new Map<string, string[]>();
    const hiddenSpouseIds = new Set<string>();
    const linkIso = (a: string, b: string): void => {
      if (isolatedIdSet.has(a)) {
        addUnique(isolatedSpousesById, a, b);
        hiddenSpouseIds.add(b);
      }
    };
    for (const edge of kinship) {
      if (edge.relation === 'spouse') {
        linkIso(edge.from, edge.to);
        linkIso(edge.to, edge.from);
      }
    }
    const hiddenSpouseMaxParentGen = new Map<string, number>();
    if (hiddenSpouseIds.size > 0) {
      for (const edge of kinship) {
        if (edge.relation !== 'parent' && edge.relation !== 'child') continue;
        const childId = edge.relation === 'parent' ? edge.to : edge.from;
        if (!hiddenSpouseIds.has(childId)) continue;
        const parentIdx = idToIdx.get(edge.relation === 'parent' ? edge.from : edge.to);
        if (parentIdx === undefined) continue;
        const pg = genArr[parentIdx] as number;
        const prev = hiddenSpouseMaxParentGen.get(childId);
        if (prev === undefined || pg > prev) hiddenSpouseMaxParentGen.set(childId, pg);
      }
    }
    for (const idx of isolatedIndices) {
      const p = sortedPeople[idx] as Person;
      let inferred: number | null = null;
      const rawSpouses = isolatedSpousesById.get(p.id);
      if (rawSpouses?.length) {
        if (rawSpouses.length > 1) rawSpouses.sort(fastLocaleCompare);
        for (const spId of rawSpouses) {
          const maxPg = hiddenSpouseMaxParentGen.get(spId);
          if (maxPg !== undefined) {
            inferred = maxPg + 1;
            break;
          }
        }
      }
      if (inferred === null && p.birth_year !== null && refMedians.size > 0) {
        let bestGen = 0;
        let bestDiff = Number.POSITIVE_INFINITY;
        for (const [g, med] of refMedians) {
          const diff = Math.abs(p.birth_year - med);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestGen = g;
          }
        }
        inferred = bestGen;
      }
      genArr[idx] = inferred ?? 0;
    }
  }

  const uniqueGens = [...new Set(genArr)].sort((a, b) => a - b);
  const remap = new Map<number, number>(uniqueGens.map((gVal, idx) => [gVal, idx]));
  for (let i = 0; i < n; i += 1) {
    gen.set((sortedPeople[i] as Person).id, remap.get(genArr[i] as number) ?? 0);
  }
  return gen;
}
