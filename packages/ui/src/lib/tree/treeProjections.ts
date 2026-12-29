import type { ArchiveBundle, KinshipEdge, Person, Place } from '@kinloom/core';
import { findKinshipPath } from '@kinloom/core';
import {
  type ArchivalTreeModel,
  formatCardLifespan,
  isDirectSpinePerson,
  isRedactedLivingPlaceholder,
  type LineageSpotlight,
  sortPeopleChronologically,
  type TreeFocusPlan,
  type TreeLineageMode,
  type TreeSearchCandidate,
  type TreeUnion,
} from './types.js';

const normalizedBundleCache = new WeakMap<ArchiveBundle, ArchiveBundle>();

function getNormalizedKinshipBundle(bundle: ArchiveBundle): ArchiveBundle {
  let cached = normalizedBundleCache.get(bundle);
  if (!cached) {
    const normalizedKinship: KinshipEdge[] = [...bundle.kinship];
    for (const edge of bundle.kinship) {
      if (edge.relation === 'parent') {
        normalizedKinship.push({ from: edge.to, to: edge.from, relation: 'child' });
      } else if (edge.relation === 'child') {
        normalizedKinship.push({ from: edge.to, to: edge.from, relation: 'parent' });
      } else if (edge.relation === 'spouse') {
        normalizedKinship.push({ from: edge.to, to: edge.from, relation: 'spouse' });
      }
    }
    cached = { ...bundle, kinship: normalizedKinship };
    normalizedBundleCache.set(bundle, cached);
  }
  return cached;
}

export function computeLineageSpotlight(params: {
  readonly selectedPersonId: string;
  readonly model: ArchivalTreeModel;
  readonly bundle?: ArchiveBundle | null;
  readonly placesById?: ReadonlyMap<string, Place>;
}): LineageSpotlight | null {
  const { selectedPersonId, model, bundle, placesById } = params;
  const selected = model.peopleById.get(selectedPersonId);
  if (!selected) {
    return null;
  }

  const ancestorIds = new Set<string>();
  const upStack: string[] = [selectedPersonId];
  while (upStack.length > 0) {
    const id = upStack.pop() as string;
    const parents = model.parentMap.get(id);
    if (!parents) continue;
    for (let i = 0; i < parents.length; i += 1) {
      const pid = parents[i] as string;
      if (!ancestorIds.has(pid)) {
        ancestorIds.add(pid);
        upStack.push(pid);
      }
    }
  }

  const descendantIds = new Set<string>();
  const downStack: string[] = [selectedPersonId];
  while (downStack.length > 0) {
    const id = downStack.pop() as string;
    const children = model.childMap.get(id);
    if (!children) continue;
    for (let i = 0; i < children.length; i += 1) {
      const cid = children[i] as string;
      if (!descendantIds.has(cid)) {
        descendantIds.add(cid);
        downStack.push(cid);
      }
    }
  }

  const rawParents = model.parentMap.get(selectedPersonId);
  const rawSpouses = model.spouseMap.get(selectedPersonId);
  const rawChildren = model.childMap.get(selectedPersonId);
  const immediateParentIds = new Set<string>(rawParents);
  const immediateSpouseIds = new Set<string>(rawSpouses);
  const immediateChildIds = new Set<string>(rawChildren);

  const highlightedPersonIds = new Set<string>();
  highlightedPersonIds.add(selectedPersonId);
  for (const id of ancestorIds) highlightedPersonIds.add(id);
  for (const id of descendantIds) highlightedPersonIds.add(id);
  if (rawSpouses) {
    for (let i = 0; i < rawSpouses.length; i += 1) {
      highlightedPersonIds.add(rawSpouses[i] as string);
    }
  }
  if (rawChildren) {
    // Include co-parents of immediate children so the nuclear family stays intact.
    for (let i = 0; i < rawChildren.length; i += 1) {
      const cid = rawChildren[i] as string;
      highlightedPersonIds.add(cid);
      const coParents = model.parentMap.get(cid);
      if (coParents) {
        for (let j = 0; j < coParents.length; j += 1) {
          highlightedPersonIds.add(coParents[j] as string);
        }
      }
    }
  }

  const highlightedUnionIds = new Set<string>();
  const unions = model.unions;
  for (let uIdx = 0; uIdx < unions.length; uIdx += 1) {
    const union = unions[uIdx] as TreeUnion;
    const partnerIds = union.partnerIds;
    let partnerSelected = false;
    let anyPartnerHighlighted = false;
    for (let p = 0; p < partnerIds.length; p += 1) {
      const pid = partnerIds[p] as string;
      if (pid === selectedPersonId) {
        partnerSelected = true;
        break;
      }
      if (!anyPartnerHighlighted && highlightedPersonIds.has(pid)) {
        anyPartnerHighlighted = true;
      }
    }
    if (partnerSelected) {
      highlightedUnionIds.add(union.id);
      continue;
    }
    if (anyPartnerHighlighted) {
      const childIds = union.allChildIds;
      for (let c = 0; c < childIds.length; c += 1) {
        if (highlightedPersonIds.has(childIds[c] as string)) {
          highlightedUnionIds.add(union.id);
          break;
        }
      }
    }
  }

  const breadcrumb: Person[] = [];
  const seenTrail = new Set<string>();
  let cursor: Person | undefined = selected;
  while (cursor && !seenTrail.has(cursor.id)) {
    seenTrail.add(cursor.id);
    breadcrumb.unshift(cursor);
    const parentIds: readonly string[] = model.parentMap.get(cursor.id) ?? [];
    if (parentIds.length === 0) {
      break;
    }
    const preferredParentId = parentIds.find((pid) => model.directPersonIds.has(pid)) ?? parentIds[0];
    cursor = preferredParentId !== undefined ? model.peopleById.get(preferredParentId) : undefined;
  }

  let relationshipToPivot: string | null = null;
  let pivotName: string | null = null;
  if (bundle && placesById && model.pivotPersonId && model.pivotPersonId !== selectedPersonId) {
    const pivot = model.peopleById.get(model.pivotPersonId);
    if (pivot) {
      const path = findKinshipPath({
        fromId: selectedPersonId,
        toId: model.pivotPersonId,
        bundle: getNormalizedKinshipBundle(bundle),
        placesById,
      });
      if (path.connected) {
        relationshipToPivot = path.relationshipLabel;
        pivotName = pivot.full_name;
      }
    }
  }

  return {
    selectedPersonId,
    highlightedPersonIds,
    ancestorIds,
    descendantIds,
    immediateSpouseIds,
    immediateChildIds,
    immediateParentIds,
    highlightedUnionIds,
    breadcrumb,
    relationshipToPivot,
    pivotName,
  };
}

function normalizeSearchFold(value: string): string {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 0x80) {
      return value
        .normalize('NFKD')
        .replace(/[\u0300-\u036F]/g, '')
        .toLowerCase()
        .trim();
    }
  }
  return value.toLowerCase().trim();
}

export function isTreeSearchEligible(
  person: Pick<Person, 'is_living' | 'full_name'>,
  buildMode: 'public' | 'private' = 'public'
): boolean {
  const foldedName = person.full_name.trim().toLowerCase();
  if (!foldedName || foldedName === 'living') {
    return false;
  }
  if (isRedactedLivingPlaceholder(person)) {
    return false;
  }
  if (person.is_living && buildMode !== 'private') {
    return false;
  }
  return true;
}

interface ModelSurfaceIndex {
  readonly visibleIds: ReadonlySet<string>;
  readonly collapsedUnionByPersonId: ReadonlyMap<string, TreeUnion>;
}

const modelSurfaceIndexCache = new WeakMap<ArchivalTreeModel, ModelSurfaceIndex>();

function getModelSurfaceIndex(model: ArchivalTreeModel): ModelSurfaceIndex {
  let cached = modelSurfaceIndexCache.get(model);
  if (!cached) {
    const visibleIds = new Set<string>();
    const collapsedUnionByPersonId = new Map<string, TreeUnion>();
    const earlyLossIds = model.earlyLossIds;
    const hasEarlyLoss = (earlyLossIds?.size ?? 0) > 0;
    const generations = model.generations;
    for (let gIdx = 0; gIdx < generations.length; gIdx += 1) {
      const pids = (generations[gIdx] as ArchivalTreeModel['generations'][number]).personIds;
      for (let i = 0; i < pids.length; i += 1) {
        const pid = pids[i] as string;
        if (!hasEarlyLoss || !earlyLossIds?.has(pid)) {
          visibleIds.add(pid);
        }
      }
    }
    const unions = model.unions;
    for (let uIdx = 0; uIdx < unions.length; uIdx += 1) {
      const u = unions[uIdx] as TreeUnion;
      const hanging = u.hangingChildIds;
      for (let i = 0; i < hanging.length; i += 1) {
        const pid = hanging[i] as string;
        if (!hasEarlyLoss || !earlyLossIds?.has(pid)) {
          visibleIds.add(pid);
        }
      }
      if (hasEarlyLoss && earlyLossIds) {
        const early = u.earlyLossChildIds;
        for (let i = 0; i < early.length; i += 1) {
          const pid = early[i] as string;
          if (earlyLossIds.has(pid)) {
            visibleIds.add(pid);
          }
        }
      }
      const collapsed = u.collapsedSiblingIds;
      for (let i = 0; i < collapsed.length; i += 1) {
        const pid = collapsed[i] as string;
        if (!collapsedUnionByPersonId.has(pid)) {
          collapsedUnionByPersonId.set(pid, u);
        }
      }
    }
    cached = { visibleIds, collapsedUnionByPersonId };
    modelSurfaceIndexCache.set(model, cached);
  }
  return cached;
}

export function isPersonVisibleOnCurrentSurface(personId: string, model: ArchivalTreeModel): boolean {
  if (!model.peopleById.has(personId)) {
    return false;
  }
  return getModelSurfaceIndex(model).visibleIds.has(personId);
}

export function findCollapsedUnionForPerson(personId: string, model: ArchivalTreeModel): TreeUnion | null {
  return getModelSurfaceIndex(model).collapsedUnionByPersonId.get(personId) ?? null;
}

export function resolveTreeFocusPlan(params: {
  readonly person: Person;
  readonly model: ArchivalTreeModel;
  readonly currentBranchFilter: string;
  readonly defaultBranchId: string;
  readonly currentMode: TreeLineageMode;
}): TreeFocusPlan {
  const { person, model, currentBranchFilter, defaultBranchId, currentMode } = params;
  const personBranch = person.branch || defaultBranchId;
  const needsBranchReset = currentBranchFilter !== 'all' && personBranch !== currentBranchFilter;
  const nextBranchFilter = needsBranchReset ? 'all' : currentBranchFilter;

  const collapsedUnion = findCollapsedUnionForPerson(person.id, model);
  if (!needsBranchReset && collapsedUnion) {
    return {
      nextBranchFilter,
      nextMode: currentMode,
      expandUnionIds: [collapsedUnion.id],
    };
  }

  const alreadyVisible = !needsBranchReset && isPersonVisibleOnCurrentSurface(person.id, model);
  if (alreadyVisible) {
    return {
      nextBranchFilter,
      nextMode: currentMode,
      expandUnionIds: [],
    };
  }

  const isOnActiveSpine =
    model.anchorPersonId !== null ? model.directPersonIds.has(person.id) : isDirectSpinePerson(person);
  const needsFullMode = currentMode === 'spine' && (!isOnActiveSpine || !alreadyVisible);
  return {
    nextBranchFilter,
    nextMode: needsFullMode ? 'full' : currentMode,
    expandUnionIds: collapsedUnion ? [collapsedUnion.id] : [],
  };
}

export function resolveAnchorBranchFilter(params: {
  readonly anchorPerson: Person;
  readonly currentBranchFilter: string;
  readonly defaultBranchId: string;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly kinship: readonly KinshipEdge[];
}): { readonly nextBranchFilter: string; readonly clearedBranch: boolean } {
  const { anchorPerson, currentBranchFilter, defaultBranchId, peopleById, kinship } = params;
  if (currentBranchFilter === 'all') {
    return { nextBranchFilter: 'all', clearedBranch: false };
  }

  const anchorBranch = anchorPerson.branch || defaultBranchId;
  if (anchorBranch !== currentBranchFilter) {
    return { nextBranchFilter: 'all', clearedBranch: true };
  }

  const parentsByChild = new Map<string, string[]>();
  for (const edge of kinship) {
    if (edge.relation === 'parent') {
      const list = parentsByChild.get(edge.to);
      if (list) {
        list.push(edge.from);
      } else {
        parentsByChild.set(edge.to, [edge.from]);
      }
    } else if (edge.relation === 'child') {
      const list = parentsByChild.get(edge.from);
      if (list) {
        list.push(edge.to);
      } else {
        parentsByChild.set(edge.from, [edge.to]);
      }
    }
  }

  const visited = new Set<string>([anchorPerson.id]);
  const queue: string[] = [anchorPerson.id];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (cur === undefined) {
      continue;
    }
    const parentIds = parentsByChild.get(cur);
    if (!parentIds) {
      continue;
    }
    for (const pid of parentIds) {
      if (visited.has(pid)) {
        continue;
      }
      visited.add(pid);
      const parent = peopleById.get(pid);
      if (!parent || isRedactedLivingPlaceholder(parent)) {
        continue;
      }
      if ((parent.branch || defaultBranchId) !== currentBranchFilter) {
        return { nextBranchFilter: 'all', clearedBranch: true };
      }
      queue.push(pid);
    }
  }

  return { nextBranchFilter: currentBranchFilter, clearedBranch: false };
}

interface CachedPersonSearchEntry {
  readonly eligiblePublic: boolean;
  readonly eligiblePrivate: boolean;
  readonly foldedFull: string;
  readonly foldedGiven: string;
  readonly foldedSurname: string;
  readonly foldedAlts: readonly string[];
  readonly haystack: string;
  readonly asciiMask: number;
  readonly lifespanLabel: string;
}

const personSearchIndexCache = new WeakMap<Person, CachedPersonSearchEntry>();
const peopleArraySearchIndexCache = new WeakMap<readonly Person[], readonly CachedPersonSearchEntry[]>();

function computeAsciiCharMask(text: string): number {
  let mask = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 97 && code <= 122) {
      mask |= 1 << (code - 97);
    } else if (code >= 48 && code <= 57) {
      mask |= 1 << (26 + ((code - 48) % 6));
    }
  }
  return mask;
}

function getPersonSearchEntry(person: Person): CachedPersonSearchEntry {
  let cached = personSearchIndexCache.get(person);
  if (!cached) {
    const eligiblePrivate = isTreeSearchEligible(person, 'private');
    const eligiblePublic = eligiblePrivate && !person.is_living;
    const foldedFull = normalizeSearchFold(person.full_name);
    const foldedGiven = normalizeSearchFold(person.given_name);
    const foldedSurname = normalizeSearchFold(person.surname);
    const foldedAlts = person.alt_names.length > 0 ? person.alt_names.map(normalizeSearchFold) : [];
    const parts: string[] = [];
    if (foldedFull) {
      parts.push(foldedFull);
    }
    for (let i = 0; i < foldedAlts.length; i += 1) {
      const alt = foldedAlts[i] as string;
      if (alt) {
        parts.push(alt);
      }
    }
    if (person.birth_year !== null) {
      parts.push(String(person.birth_year));
    }
    if (person.death_year !== null) {
      parts.push(String(person.death_year));
    }
    const haystack = parts.join(' ');
    cached = {
      eligiblePublic,
      eligiblePrivate,
      foldedFull,
      foldedGiven,
      foldedSurname,
      foldedAlts,
      haystack,
      asciiMask: computeAsciiCharMask(haystack),
      lifespanLabel: formatCardLifespan(person),
    };
    personSearchIndexCache.set(person, cached);
  }
  return cached;
}

function getPeopleSearchEntries(people: readonly Person[]): readonly CachedPersonSearchEntry[] {
  let cached = peopleArraySearchIndexCache.get(people);
  if (!cached || cached.length !== people.length) {
    const len = people.length;
    const arr = new Array<CachedPersonSearchEntry>(len);
    for (let i = 0; i < len; i += 1) {
      arr[i] = getPersonSearchEntry(people[i] as Person);
    }
    cached = arr;
    peopleArraySearchIndexCache.set(people, cached);
  }
  return cached;
}

interface RankedSearchEntry {
  readonly person: Person;
  readonly entry: CachedPersonSearchEntry;
  readonly score: number;
  readonly personBranch: string;
  readonly isOutsideCurrentBranch: boolean;
  readonly isOutsideCurrentMode: boolean;
  readonly order: number;
}

function compareRankedEntries(a: RankedSearchEntry, b: RankedSearchEntry): number {
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  const chrono = sortPeopleChronologically(a.person, b.person);
  if (chrono !== 0) {
    return chrono;
  }
  return a.order - b.order;
}

function isWorseRankedEntry(a: RankedSearchEntry, b: RankedSearchEntry): boolean {
  return compareRankedEntries(a, b) > 0;
}

function heapSiftUp(heap: RankedSearchEntry[], startIdx: number): void {
  let idx = startIdx;
  while (idx > 0) {
    const parentIdx = (idx - 1) >> 1;
    const current = heap[idx];
    const parent = heap[parentIdx];
    if (!current || !parent || !isWorseRankedEntry(current, parent)) {
      break;
    }
    heap[idx] = parent;
    heap[parentIdx] = current;
    idx = parentIdx;
  }
}

function heapSiftDown(heap: RankedSearchEntry[], startIdx: number): void {
  const len = heap.length;
  let idx = startIdx;
  while (true) {
    const leftIdx = idx * 2 + 1;
    if (leftIdx >= len) {
      break;
    }
    const rightIdx = leftIdx + 1;
    let worstIdx = leftIdx;
    const left = heap[leftIdx];
    const right = rightIdx < len ? heap[rightIdx] : undefined;
    if (left && right && isWorseRankedEntry(right, left)) {
      worstIdx = rightIdx;
    }
    const current = heap[idx];
    const worstChild = heap[worstIdx];
    if (!current || !worstChild || !isWorseRankedEntry(worstChild, current)) {
      break;
    }
    heap[idx] = worstChild;
    heap[worstIdx] = current;
    idx = worstIdx;
  }
}

export function searchTreePeople(params: {
  readonly query: string;
  readonly people: readonly Person[];
  readonly buildMode: 'public' | 'private';
  readonly model: ArchivalTreeModel;
  readonly branchFilter: string;
  readonly defaultBranchId: string;
  readonly branchLabelsById: ReadonlyMap<string, string>;
  readonly limit?: number;
  readonly rankingMode?: 'focus' | 'anchor';
}): TreeSearchCandidate[] {
  const {
    query,
    people,
    buildMode,
    model,
    branchFilter,
    defaultBranchId,
    branchLabelsById,
    limit = 10,
    rankingMode = 'focus',
  } = params;

  if (limit <= 0 || people.length === 0) {
    return [];
  }

  const normalizedQuery = normalizeSearchFold(query);
  const queryTokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const tokenCount = queryTokens.length;
  const singleToken = tokenCount === 1 ? queryTokens[0] : undefined;
  const queryMask = tokenCount > 0 ? computeAsciiCharMask(normalizedQuery) : 0;
  const surfaceIndex = getModelSurfaceIndex(model);
  const isPrivateMode = buildMode === 'private';
  const hasBranchFilter = branchFilter !== 'all';
  const entries = getPeopleSearchEntries(people);

  const topHeap: RankedSearchEntry[] = [];

  for (let order = 0; order < people.length; order += 1) {
    const person = people[order];
    if (!person) {
      continue;
    }
    const entry = entries[order] as CachedPersonSearchEntry;
    if (!(isPrivateMode ? entry.eligiblePrivate : entry.eligiblePublic)) {
      continue;
    }

    const worstEntry = topHeap.length >= limit ? topHeap[0] : undefined;
    let score = 0;
    if (tokenCount === 0) {
      if (rankingMode === 'anchor') {
        if (model.anchorPersonId !== null && person.id === model.anchorPersonId) {
          score += 140;
        }
        const genIdx = model.genByPersonId.get(person.id);
        if (genIdx !== undefined) {
          score += (genIdx + 1) * 10;
        } else if (person.birth_year !== null) {
          score += Math.max(0, Math.floor((person.birth_year - 1600) / 25));
        }
        if (person.is_living) {
          score += 12;
        }
        score += Math.min(10, person.event_count);
      } else {
        if (person.id === model.pivotPersonId) {
          score += 120;
        } else if (person.lineage_group === 'pivot_ancestor') {
          score += 110;
        } else if (model.directPersonIds.has(person.id)) {
          score += 70;
        } else {
          score += 30;
        }
        score += Math.min(25, person.event_count);
      }
      if (worstEntry !== undefined && score + 16 < worstEntry.score) {
        continue;
      }
    } else {
      if (queryMask !== 0 && (entry.asciiMask & queryMask) !== queryMask) {
        continue;
      }
      const haystack = entry.haystack;
      if (singleToken !== undefined) {
        if (haystack.indexOf(singleToken) === -1) {
          continue;
        }
      } else {
        let allMatched = true;
        for (let t = 0; t < tokenCount; t += 1) {
          if (haystack.indexOf(queryTokens[t] as string) === -1) {
            allMatched = false;
            break;
          }
        }
        if (!allMatched) {
          continue;
        }
      }
      const fullIdx = entry.foldedFull.indexOf(normalizedQuery);
      if (fullIdx === 0) {
        score += entry.foldedFull.length === normalizedQuery.length ? 200 : 150;
      } else if (
        entry.foldedGiven.startsWith(normalizedQuery) ||
        entry.foldedSurname.startsWith(normalizedQuery)
      ) {
        score += 125;
      } else if (fullIdx > 0) {
        score += 100;
      } else {
        if (worstEntry !== undefined && 80 + 26 < worstEntry.score) {
          continue;
        }
        let matchedAlt = false;
        const alts = entry.foldedAlts;
        for (let a = 0; a < alts.length; a += 1) {
          if ((alts[a] as string).indexOf(normalizedQuery) !== -1) {
            matchedAlt = true;
            break;
          }
        }
        score += matchedAlt ? 80 : 60;
      }
      if (worstEntry !== undefined && score + 26 < worstEntry.score) {
        continue;
      }
      if (model.directPersonIds.has(person.id)) {
        score += 10;
      }
    }

    const personBranch = person.branch || defaultBranchId;
    const isOutsideCurrentBranch = hasBranchFilter && personBranch !== branchFilter;
    if (!isOutsideCurrentBranch) {
      score += 12;
    }
    if (worstEntry !== undefined && score + 4 < worstEntry.score) {
      continue;
    }
    const isOutsideCurrentMode =
      !isOutsideCurrentBranch &&
      !surfaceIndex.visibleIds.has(person.id) &&
      model.peopleById.has(person.id) &&
      !surfaceIndex.collapsedUnionByPersonId.has(person.id);

    if (!isOutsideCurrentMode) {
      score += 4;
    }

    if (worstEntry !== undefined) {
      if (
        score < worstEntry.score ||
        (score === worstEntry.score && sortPeopleChronologically(person, worstEntry.person) >= 0)
      ) {
        continue;
      }
      topHeap[0] = {
        person,
        entry,
        score,
        personBranch,
        isOutsideCurrentBranch,
        isOutsideCurrentMode,
        order,
      };
      heapSiftDown(topHeap, 0);
    } else {
      topHeap.push({
        person,
        entry,
        score,
        personBranch,
        isOutsideCurrentBranch,
        isOutsideCurrentMode,
        order,
      });
      heapSiftUp(topHeap, topHeap.length - 1);
    }
  }

  topHeap.sort(compareRankedEntries);

  const results: TreeSearchCandidate[] = [];
  for (const item of topHeap) {
    const genIdx = model.genByPersonId.get(item.person.id);
    results.push({
      person: item.person,
      lifespanLabel: item.entry.lifespanLabel,
      branchId: item.personBranch,
      branchLabel: branchLabelsById.get(item.personBranch) ?? null,
      genLabel: genIdx !== undefined ? `G${genIdx + 1}` : null,
      isCollapsed: surfaceIndex.collapsedUnionByPersonId.has(item.person.id),
      isOutsideCurrentMode: item.isOutsideCurrentMode,
      isOutsideCurrentBranch: item.isOutsideCurrentBranch,
    });
  }
  return results;
}
