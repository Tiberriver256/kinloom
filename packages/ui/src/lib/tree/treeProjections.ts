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
  const walkUp = (id: string): void => {
    for (const pid of model.parentMap.get(id) ?? []) {
      if (!ancestorIds.has(pid)) {
        ancestorIds.add(pid);
        walkUp(pid);
      }
    }
  };
  walkUp(selectedPersonId);

  const descendantIds = new Set<string>();
  const walkDown = (id: string): void => {
    for (const cid of model.childMap.get(id) ?? []) {
      if (!descendantIds.has(cid)) {
        descendantIds.add(cid);
        walkDown(cid);
      }
    }
  };
  walkDown(selectedPersonId);

  const immediateParentIds = new Set<string>(model.parentMap.get(selectedPersonId) ?? []);
  const immediateSpouseIds = new Set<string>(model.spouseMap.get(selectedPersonId) ?? []);
  const immediateChildIds = new Set<string>(model.childMap.get(selectedPersonId) ?? []);

  const highlightedPersonIds = new Set<string>([
    selectedPersonId,
    ...ancestorIds,
    ...descendantIds,
    ...immediateSpouseIds,
    ...immediateChildIds,
  ]);

  // Include co-parents of immediate children so the nuclear family stays intact.
  for (const cid of immediateChildIds) {
    for (const pid of model.parentMap.get(cid) ?? []) {
      highlightedPersonIds.add(pid);
    }
  }

  const highlightedUnionIds = new Set<string>();
  for (const union of model.unions) {
    const partnerSelected = union.partnerIds.includes(selectedPersonId);
    const connectsHighlightedParentToChild =
      union.partnerIds.some((pid) => highlightedPersonIds.has(pid)) &&
      union.allChildIds.some((cid) => highlightedPersonIds.has(cid));
    if (partnerSelected || connectsHighlightedParentToChild) {
      highlightedUnionIds.add(union.id);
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
    for (const g of model.generations) {
      for (const pid of g.personIds) {
        if (!model.earlyLossIds.has(pid)) {
          visibleIds.add(pid);
        }
      }
    }
    for (const u of model.unions) {
      for (const pid of u.hangingChildIds) {
        if (!model.earlyLossIds.has(pid)) {
          visibleIds.add(pid);
        }
      }
      for (const pid of u.earlyLossChildIds) {
        if (model.earlyLossIds.has(pid)) {
          visibleIds.add(pid);
        }
      }
      for (const pid of u.collapsedSiblingIds) {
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
  readonly lifespanLabel: string;
}

const personSearchIndexCache = new WeakMap<Person, CachedPersonSearchEntry>();

function hasSubstring(text: string, needle: string): boolean {
  return text.includes(needle);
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
    for (const alt of foldedAlts) {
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
    cached = {
      eligiblePublic,
      eligiblePrivate,
      foldedFull,
      foldedGiven,
      foldedSurname,
      foldedAlts,
      haystack: parts.join(' '),
      lifespanLabel: formatCardLifespan(person),
    };
    personSearchIndexCache.set(person, cached);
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
  const surfaceIndex = getModelSurfaceIndex(model);
  const isPrivateMode = buildMode === 'private';
  const hasBranchFilter = branchFilter !== 'all';

  const topHeap: RankedSearchEntry[] = [];

  for (let order = 0; order < people.length; order += 1) {
    const person = people[order];
    if (!person) {
      continue;
    }
    const entry = getPersonSearchEntry(person);
    if (!(isPrivateMode ? entry.eligiblePrivate : entry.eligiblePublic)) {
      continue;
    }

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
    } else {
      if (singleToken !== undefined) {
        if (!hasSubstring(entry.haystack, singleToken)) {
          continue;
        }
      } else {
        let allMatched = true;
        for (const token of queryTokens) {
          if (!hasSubstring(entry.haystack, token)) {
            allMatched = false;
            break;
          }
        }
        if (!allMatched) {
          continue;
        }
      }
      if (entry.foldedFull === normalizedQuery) {
        score += 200;
      } else if (entry.foldedFull.startsWith(normalizedQuery)) {
        score += 150;
      } else if (
        entry.foldedGiven.startsWith(normalizedQuery) ||
        entry.foldedSurname.startsWith(normalizedQuery)
      ) {
        score += 125;
      } else if (entry.foldedFull.includes(normalizedQuery)) {
        score += 100;
      } else {
        let matchedAlt = false;
        for (const alt of entry.foldedAlts) {
          if (alt.includes(normalizedQuery)) {
            matchedAlt = true;
            break;
          }
        }
        score += matchedAlt ? 80 : 60;
      }
      if (model.directPersonIds.has(person.id)) {
        score += 10;
      }
    }

    const personBranch = person.branch || defaultBranchId;
    const isOutsideCurrentBranch = hasBranchFilter && personBranch !== branchFilter;
    const isOutsideCurrentMode =
      !isOutsideCurrentBranch &&
      !surfaceIndex.visibleIds.has(person.id) &&
      model.peopleById.has(person.id) &&
      !surfaceIndex.collapsedUnionByPersonId.has(person.id);

    if (!isOutsideCurrentBranch) {
      score += 12;
    }
    if (!isOutsideCurrentMode) {
      score += 4;
    }

    if (topHeap.length >= limit) {
      const worst = topHeap[0];
      if (
        worst !== undefined &&
        (score < worst.score ||
          (score === worst.score && sortPeopleChronologically(person, worst.person) >= 0))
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
