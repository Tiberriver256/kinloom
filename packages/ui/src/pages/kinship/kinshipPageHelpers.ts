import type { ArchiveBundle, KinshipPathResult, Person, Place } from '@kinloom/core';
import { findKinshipPath } from '@kinloom/core';
import type { ArchiveDataContextValue } from '../../context/ArchiveDataContext.js';
import {
  computeLifespanOverlapSparkline,
  formatKinshipPresentation,
  type KinshipSummaryPresentation,
  type KinshipTopology,
  type KinshipTopologyNode,
  type LifespanOverlapSparkline,
  partitionKinshipTopology,
} from '../../lib/kinshipPresentation.js';

export interface ResolvedKinshipPreset {
  readonly label: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note?: string;
}

export function formatKinshipPersonOption(person: {
  full_name: string;
  birth_year: number | null;
  death_year: number | null;
}): string {
  const trimmed = person.full_name.trim();
  if (person.birth_year === null && person.death_year === null) {
    return trimmed;
  }
  const years = `${person.birth_year || '?'}–${person.death_year || '?'}`;
  if (/\(\d{4}(?:[–-]\d{4})?\)$/.test(trimmed)) {
    return trimmed.replace(/\(\d{4}(?:[–-]\d{4})?\)$/, `(${years})`);
  }
  return `${trimmed} (${years})`;
}

export function matchesKinshipFilter(person: Person, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  if (person.full_name.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  if (person.alt_names.some((alt) => alt.toLowerCase().includes(normalizedQuery))) {
    return true;
  }
  if (person.birth_year !== null && String(person.birth_year).includes(normalizedQuery)) {
    return true;
  }
  return person.death_year !== null && String(person.death_year).includes(normalizedQuery);
}

export function isSelectableKinshipPerson(person: Person): boolean {
  return !person.is_living || person.full_name !== 'Living';
}

export function resolveKinshipPresets(
  featuredPairs: ArchiveDataContextValue['siteConfig']['featuredKinshipPairs'],
  peopleById: ReadonlyMap<string, Person>,
  peopleBySlug: ReadonlyMap<string, Person>
): ResolvedKinshipPreset[] {
  const items: ResolvedKinshipPreset[] = [];
  for (const pair of featuredPairs) {
    const pA = peopleById.get(pair.fromId) ?? peopleBySlug.get(pair.fromId);
    const pB = peopleById.get(pair.toId) ?? peopleBySlug.get(pair.toId);
    if (pA && pB) {
      items.push({
        label: pair.label.replace(/\s*<->\s*/g, ' ↔ '),
        fromId: pA.id,
        toId: pB.id,
        ...(pair.note !== undefined ? { note: pair.note } : {}),
      });
    }
  }
  return items;
}

export function resolveSelectableParam(
  raw: string | null,
  peopleById: ReadonlyMap<string, Person>,
  peopleBySlug: ReadonlyMap<string, Person>
): string | undefined {
  if (!raw) {
    return undefined;
  }
  const matched = peopleBySlug.get(raw) ?? peopleById.get(raw);
  if (matched && isSelectableKinshipPerson(matched)) {
    return matched.id;
  }
  return undefined;
}

export function resolveDefaultToId(
  paramToId: string | undefined,
  effectiveFromId: string,
  resolvedPresets: readonly ResolvedKinshipPreset[],
  selectablePeople: readonly Person[]
): string {
  if (paramToId) {
    return paramToId;
  }
  const presetTo = resolvedPresets[0]?.toId;
  if (presetTo && presetTo !== effectiveFromId) {
    return presetTo;
  }
  return selectablePeople.find((p) => p.id !== effectiveFromId)?.id ?? selectablePeople[0]?.id ?? '';
}

export function buildKinshipTreePathUrl(
  result: KinshipPathResult | null,
  personA: Person | undefined,
  peopleById: ReadonlyMap<string, Person>
): string | null {
  if (!result?.connected || result.personIds.length <= 1 || !personA) {
    return null;
  }
  const pathParam = result.personIds.map((id) => peopleById.get(id)?.slug || id).join(',');
  return `/tree?mode=full&focus=${encodeURIComponent(personA.slug)}&path=${encodeURIComponent(pathParam)}`;
}

export interface KinshipComputedView {
  readonly selectablePeople: readonly Person[];
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly visiblePresets: readonly ResolvedKinshipPreset[];
  readonly visiblePresetsKey: string;
  readonly normalizedFilter: string;
  readonly filteredPeople: readonly Person[];
  readonly fromOptions: readonly Person[];
  readonly toOptions: readonly Person[];
  readonly personA: Person | undefined;
  readonly personB: Person | undefined;
  readonly result: KinshipPathResult | null;
  readonly presentation: KinshipSummaryPresentation | null;
  readonly topology: KinshipTopology | null;
  readonly sparkline: LifespanOverlapSparkline | null;
  readonly treePathUrl: string | null;
}

export interface KinshipPairSelection {
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly personA: Person | undefined;
  readonly personB: Person | undefined;
  readonly visiblePresets: readonly ResolvedKinshipPreset[];
  readonly visiblePresetsKey: string;
}

export interface KinshipPathPresentation {
  readonly result: KinshipPathResult | null;
  readonly presentation: KinshipSummaryPresentation | null;
  readonly topology: KinshipTopology | null;
  readonly sparkline: LifespanOverlapSparkline | null;
  readonly treePathUrl: string | null;
}

export interface KinshipFilterOptions {
  readonly normalizedFilter: string;
  readonly filteredPeople: readonly Person[];
  readonly fromOptions: readonly Person[];
  readonly toOptions: readonly Person[];
}

export function computeSelectableKinshipPeople(people: readonly Person[] | undefined): readonly Person[] {
  if (!people) {
    return [];
  }
  return people
    .filter(isSelectableKinshipPerson)
    .toSorted(
      (a, b) => (a.birth_year ?? 9999) - (b.birth_year ?? 9999) || a.full_name.localeCompare(b.full_name)
    );
}

export function computeKinshipPairSelection(params: {
  readonly featuredPairs: ArchiveDataContextValue['siteConfig']['featuredKinshipPairs'];
  readonly fromParam: string | null;
  readonly toParam: string | null;
  readonly selectablePeople: readonly Person[];
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly peopleBySlug: ReadonlyMap<string, Person>;
  readonly loading: boolean;
  readonly bundle: ArchiveBundle | null;
}): KinshipPairSelection {
  const { featuredPairs, fromParam, toParam, selectablePeople, peopleById, peopleBySlug, loading, bundle } =
    params;

  const resolvedPresets = resolveKinshipPresets(featuredPairs, peopleById, peopleBySlug);
  const initialDefaultFrom = resolvedPresets[0]?.fromId || selectablePeople[0]?.id || '';
  const effectiveFromId = resolveSelectableParam(fromParam, peopleById, peopleBySlug) || initialDefaultFrom;
  const effectiveToId = resolveDefaultToId(
    resolveSelectableParam(toParam, peopleById, peopleBySlug),
    effectiveFromId,
    resolvedPresets,
    selectablePeople
  );

  const visiblePresets = resolvedPresets.filter(
    (preset) =>
      !(
        (preset.fromId === effectiveFromId && preset.toId === effectiveToId) ||
        (preset.fromId === effectiveToId && preset.toId === effectiveFromId)
      )
  );
  const visiblePresetsKey =
    loading || !bundle ? '' : visiblePresets.map((p) => `${p.fromId}:${p.toId}`).join('|');

  const personA = peopleById.get(effectiveFromId);
  const personB = peopleById.get(effectiveToId);

  return {
    effectiveFromId,
    effectiveToId,
    personA,
    personB,
    visiblePresets,
    visiblePresetsKey,
  };
}

export function computeKinshipPathPresentation(params: {
  readonly bundle: ArchiveBundle | null;
  readonly effectiveFromId: string;
  readonly effectiveToId: string;
  readonly personA: Person | undefined;
  readonly personB: Person | undefined;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
}): KinshipPathPresentation {
  const { bundle, effectiveFromId, effectiveToId, personA, personB, peopleById, placesById } = params;

  const result =
    bundle && effectiveFromId && effectiveToId
      ? findKinshipPath({ fromId: effectiveFromId, toId: effectiveToId, bundle, placesById })
      : null;

  const presentation =
    result && personA && personB
      ? formatKinshipPresentation({
          fromId: effectiveFromId,
          toId: effectiveToId,
          personAName: personA.full_name,
          personBName: personB.full_name,
          result,
        })
      : null;

  const topology =
    result?.connected && result.personIds.length > 0
      ? partitionKinshipTopology(result.personIds, result.steps)
      : null;

  const sparkline =
    result && personA && personB
      ? computeLifespanOverlapSparkline(personA, personB, result.overlapYears)
      : null;

  const treePathUrl = buildKinshipTreePathUrl(result, personA, peopleById);

  return {
    result,
    presentation,
    topology,
    sparkline,
    treePathUrl,
  };
}

export function computeKinshipFilterOptions(params: {
  readonly selectablePeople: readonly Person[];
  readonly personFilter: string;
  readonly personA: Person | undefined;
  readonly personB: Person | undefined;
}): KinshipFilterOptions {
  const { selectablePeople, personFilter, personA, personB } = params;

  const normalizedFilter = personFilter.trim().toLowerCase();
  const filteredPeople = normalizedFilter
    ? selectablePeople.filter((p) => matchesKinshipFilter(p, normalizedFilter))
    : selectablePeople;

  const fromOptions =
    personA && !filteredPeople.some((p) => p.id === personA.id)
      ? [personA, ...filteredPeople]
      : filteredPeople;
  const toOptions =
    personB && !filteredPeople.some((p) => p.id === personB.id)
      ? [personB, ...filteredPeople]
      : filteredPeople;

  return {
    normalizedFilter,
    filteredPeople,
    fromOptions,
    toOptions,
  };
}

export function computeKinshipPageView(params: {
  readonly bundle: ArchiveBundle | null;
  readonly loading: boolean;
  readonly siteConfig: ArchiveDataContextValue['siteConfig'];
  readonly searchParams: URLSearchParams;
  readonly personFilter: string;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly peopleBySlug: ReadonlyMap<string, Person>;
  readonly placesById: ReadonlyMap<string, Place>;
}): KinshipComputedView {
  const { bundle, loading, siteConfig, searchParams, personFilter, peopleById, peopleBySlug, placesById } =
    params;

  const selectablePeople = computeSelectableKinshipPeople(bundle?.people);
  const pairSelection = computeKinshipPairSelection({
    featuredPairs: siteConfig.featuredKinshipPairs,
    fromParam: searchParams.get('from'),
    toParam: searchParams.get('to'),
    selectablePeople,
    peopleById,
    peopleBySlug,
    loading,
    bundle,
  });
  const pathPresentation = computeKinshipPathPresentation({
    bundle,
    effectiveFromId: pairSelection.effectiveFromId,
    effectiveToId: pairSelection.effectiveToId,
    personA: pairSelection.personA,
    personB: pairSelection.personB,
    peopleById,
    placesById,
  });
  const filterOptions = computeKinshipFilterOptions({
    selectablePeople,
    personFilter,
    personA: pairSelection.personA,
    personB: pairSelection.personB,
  });

  return {
    selectablePeople,
    ...pairSelection,
    ...filterOptions,
    ...pathPresentation,
  };
}

export interface KinshipEdgeDisplay {
  readonly relText: string;
  readonly desktopArrow: string;
  readonly mobileArrow: string;
}

export function resolveKinshipEdgeDisplay(
  edgeFromPrev: KinshipTopologyNode['edgeFromPrev'],
  isV: boolean
): KinshipEdgeDisplay {
  if (edgeFromPrev === 'parent') {
    return { relText: 'parent of', desktopArrow: isV ? '↓' : '→', mobileArrow: '↓' };
  }
  if (edgeFromPrev === 'child') {
    return { relText: 'child of', desktopArrow: isV ? '↑' : '→', mobileArrow: '↓' };
  }
  if (edgeFromPrev === 'spouse') {
    return { relText: 'married to', desktopArrow: '↔', mobileArrow: '↕' };
  }
  return { relText: '', desktopArrow: '→', mobileArrow: '↓' };
}

export interface KinshipStepLayout {
  readonly itemRoleClass: string;
  readonly gridColumn?: number;
  readonly gridRow?: number;
  readonly pillClass: string;
}

export function resolveKinshipStepLayout(
  node: KinshipTopologyNode,
  topology: KinshipTopology
): KinshipStepLayout {
  const isV = topology.topology === 'v';
  let itemRoleClass = 'kinship-step-item';
  let gridColumn: number | undefined;
  let gridRow: number | undefined;

  if (isV) {
    const ascendCount = topology.ascending.length;
    if (node.role === 'apex') {
      itemRoleClass = 'kinship-step-item is-apex';
      gridColumn = 2;
      gridRow = 1;
    } else if (node.index < ascendCount) {
      itemRoleClass = 'kinship-step-item is-ascending';
      gridColumn = 1;
      gridRow = ascendCount + 1 - node.index;
    } else {
      const descOffset = node.index - ascendCount;
      itemRoleClass = 'kinship-step-item is-descending';
      gridColumn = 3;
      gridRow = descOffset + 1;
    }
  }

  const isEndpoint = node.index === 0 || node.index === topology.orderedNodes.length - 1;
  const pillClass =
    node.role === 'apex'
      ? 'kinship-node-pill is-apex'
      : isEndpoint
        ? 'kinship-node-pill endpoint'
        : 'kinship-node-pill';

  return {
    itemRoleClass,
    ...(gridColumn !== undefined ? { gridColumn } : {}),
    ...(gridRow !== undefined ? { gridRow } : {}),
    pillClass,
  };
}
