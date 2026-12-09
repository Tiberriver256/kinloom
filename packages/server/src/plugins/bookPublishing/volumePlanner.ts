import { type ArchiveBundle, getMediaPersonIds, type KinloomSiteConfig, type Person } from '@kinloom/core';
import { cleanPersonDisplayName, toRomanUpper, typographize } from './bookFormatting.js';
import { BOOK_TRIM_PRESETS, computeTrimLiveTextArea } from './geometry.js';
import type { BookCompileOptions, BookTrimPresetId, VolumeScopedArchiveBundle } from './types.js';

/**
 * Portrait 8.5 × 11 in / 6 × 9 in (long-edge vertical spine):
 * 360 target / 420 max pages (~300–380 actual pages, ~0.80"–0.98" spine on 60# cream)
 * gives classic heirloom monograph presence without hinge strain or Worker memory pressure.
 */
export const PORTRAIT_TARGET_VOLUME_PAGES = 360;
export const PORTRAIT_MAX_VOLUME_PAGES = 420;

/**
 * Landscape ("oblong" folio bound on the short vertical spine, width > height):
 * Wider horizontal cantilever exerts higher lever-arm torque on the shorter
 * spine hinge and creates a steeper gutter dome across open spreads, so landscape
 * monographs target 280 / max 330 pages (~240–310 actual pages) for flatter viewing.
 */
export const LANDSCAPE_TARGET_VOLUME_PAGES = 280;
export const LANDSCAPE_MAX_VOLUME_PAGES = 330;

export const DEFAULT_TARGET_VOLUME_PAGES = PORTRAIT_TARGET_VOLUME_PAGES;
export const DEFAULT_MAX_VOLUME_PAGES = PORTRAIT_MAX_VOLUME_PAGES;

export function isLandscapeTrimPreset(trimPreset?: BookTrimPresetId): boolean {
  if (!trimPreset) {
    return false;
  }
  const preset = BOOK_TRIM_PRESETS[trimPreset];
  return preset.trimWidthIn > preset.trimHeightIn;
}

export function resolveVolumePageBudget(options?: {
  readonly trimPreset?: BookTrimPresetId | undefined;
  readonly targetVolumePages?: number | undefined;
  readonly maxVolumePages?: number | undefined;
}): { readonly targetVolumePages: number; readonly maxVolumePages: number } {
  const landscape = isLandscapeTrimPreset(options?.trimPreset);
  const maxVolumePages =
    options?.maxVolumePages ?? (landscape ? LANDSCAPE_MAX_VOLUME_PAGES : PORTRAIT_MAX_VOLUME_PAGES);
  const targetVolumePages =
    options?.targetVolumePages ??
    Math.min(
      Math.max(10, maxVolumePages - 20),
      landscape ? LANDSCAPE_TARGET_VOLUME_PAGES : PORTRAIT_TARGET_VOLUME_PAGES
    );
  return { targetVolumePages, maxVolumePages };
}

export interface BookVolumeSegmentSummary {
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly partIndex: number | null;
  readonly partCount: number;
  readonly label: string;
  readonly peopleCount: number;
  readonly yearSpan: string;
  readonly firstPersonName: string;
  readonly lastPersonName: string;
}

export interface BookVolumePlanEntry {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly romanNumeral: string;
  readonly volumeKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly peopleCount: number;
  readonly citedSourcesCount: number;
  readonly mediaCount: number;
  readonly estimatedPages: number;
  readonly personIds: readonly string[];
  readonly segments: readonly BookVolumeSegmentSummary[];
}

export interface BookVolumePlan {
  readonly isMultiVolume: boolean;
  readonly totalVolumes: number;
  readonly totalPeopleCount: number;
  readonly totalEstimatedPages: number;
  readonly maxVolumePages: number;
  readonly volumes: readonly BookVolumePlanEntry[];
}

export interface PlanArchivalBookVolumesParams {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly options?: BookCompileOptions | undefined;
  readonly targetVolumePages?: number | undefined;
  readonly maxVolumePages?: number | undefined;
}

export interface ChronologicalChapterSlice {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly yearSpan: string;
  readonly people: readonly Person[];
}

interface PersonMetrics {
  readonly bioWeight: number;
  readonly citedSourceIds: ReadonlySet<string>;
  readonly placeIds: ReadonlySet<string>;
  readonly mediaIds: ReadonlySet<string>;
}

interface TrimDensityProfile {
  readonly landscape: boolean;
  readonly orientationFactor: number;
  readonly bioMultiplier: number;
  readonly endnoteMultiplier: number;
  readonly gazetteerMultiplier: number;
  readonly indexMultiplier: number;
  readonly photoPlateMultiplier: number;
}

const PORTRAIT_REF_LIVE_AREA_SQ_IN = computeTrimLiveTextArea('quarto-8.5x11').liveAreaSqIn;
const LANDSCAPE_REF_LIVE_AREA_SQ_IN = computeTrimLiveTextArea('us-letter-landscape').liveAreaSqIn;

function resolveTrimDensityProfile(trimPreset?: BookTrimPresetId): TrimDensityProfile {
  const effectiveTrim: BookTrimPresetId = trimPreset ?? 'quarto-8.5x11';
  const live = computeTrimLiveTextArea(effectiveTrim);
  const refArea = live.isLandscape ? LANDSCAPE_REF_LIVE_AREA_SQ_IN : PORTRAIT_REF_LIVE_AREA_SQ_IN;
  const areaExpansion = refArea / live.liveAreaSqIn;
  const orientationFactor = live.isLandscape ? 0.87 : 0.81;

  if (effectiveTrim === 'quarto-8.5x11' || effectiveTrim === 'us-letter-landscape') {
    return {
      landscape: live.isLandscape,
      orientationFactor,
      bioMultiplier: 1,
      endnoteMultiplier: 1,
      gazetteerMultiplier: 1,
      indexMultiplier: 1,
      photoPlateMultiplier: 1,
    };
  }

  const preset = BOOK_TRIM_PRESETS[effectiveTrim];
  const isNarrowPortrait = preset.trimWidthIn <= 6.8;
  const isCompactLandscape = preset.trimHeightIn <= 7.5;

  const bioMultiplier =
    areaExpansion < 1
      ? Math.max(0.97, areaExpansion ** 0.55)
      : areaExpansion ** (isNarrowPortrait ? 0.88 : 0.97);

  const endnoteMultiplier = isNarrowPortrait
    ? 1.62
    : isCompactLandscape
      ? 1.68
      : Math.max(1, areaExpansion ** 0.55);
  const gazetteerMultiplier = isNarrowPortrait
    ? 1.36
    : isCompactLandscape
      ? 1.54
      : Math.max(1, areaExpansion ** 0.45);
  const indexMultiplier = isNarrowPortrait
    ? 1.3
    : isCompactLandscape
      ? 1.45
      : Math.max(1, areaExpansion ** 0.45);
  const photoPlateMultiplier = isNarrowPortrait
    ? 1.35
    : isCompactLandscape
      ? 1.2
      : Math.max(1, areaExpansion ** 0.4);

  return {
    landscape: live.isLandscape,
    orientationFactor,
    bioMultiplier,
    endnoteMultiplier,
    gazetteerMultiplier,
    indexMultiplier,
    photoPlateMultiplier,
  };
}

/**
 * Matches a person against a configured `lineageSections` entry using `lineageGroups`
 * as the primary classifier (and `branchId` only when `lineageGroups` is empty or
 * when multiple sections share the same `lineageGroup` across different branches).
 */
export function doesPersonMatchLineageSection(
  person: Pick<Person, 'lineage_group' | 'branch'>,
  section: KinloomSiteConfig['lineageSections'][number],
  allSections: readonly KinloomSiteConfig['lineageSections'][number][]
): boolean {
  const sectionGroups = new Set((section.lineageGroups ?? []).map((g) => g.toLowerCase()));
  const sectionBranch = section.branchId?.toLowerCase();
  const personGroup = (person.lineage_group ?? '').toLowerCase();
  const personBranch = person.branch?.toLowerCase();

  if (sectionGroups.size > 0) {
    if (!sectionGroups.has(personGroup)) {
      return false;
    }
    const sharedAcrossBranches = Boolean(
      sectionBranch &&
        allSections.some(
          (other) =>
            other.id !== section.id &&
            other.branchId?.toLowerCase() &&
            other.branchId.toLowerCase() !== sectionBranch &&
            (other.lineageGroups ?? []).some((g) => g.toLowerCase() === personGroup)
        )
    );
    if (sharedAcrossBranches && personBranch && personBranch !== sectionBranch) {
      return false;
    }
    return true;
  }

  return Boolean(sectionBranch && personBranch === sectionBranch);
}

function extractEdtfYear(edtf?: string | null): number | null {
  if (!edtf) {
    return null;
  }
  const match = /\b(1[0-9]{3}|20[0-9]{2})\b/.exec(edtf);
  return match?.[1] ? Number.parseInt(match[1], 10) : null;
}

/**
 * Computes an oldest-to-youngest chronological sort year for every person in an
 * archive, inferring generation-aligned years from spouses, parents, children, or
 * earliest dated life events when a person's exact birth year is unrecorded so
 * undated spouses stay alongside their family in the same volume.
 */
export function buildChronologicalSortYears(
  people: readonly Person[],
  kinship: readonly ArchiveBundle['kinship'][number][],
  events: readonly ArchiveBundle['events'][number][]
): Map<string, number> {
  const directYears = new Map<string, number>();
  for (const person of people) {
    const direct =
      typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
        ? person.birth_year
        : extractEdtfYear(person.birth_edtf);
    if (direct !== null) {
      directYears.set(person.id, direct);
    }
  }

  const spousesOf = new Map<string, string[]>();
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const pushEdge = (map: Map<string, string[]>, key: string, val: string): void => {
    const list = map.get(key);
    if (list) {
      list.push(val);
    } else {
      map.set(key, [val]);
    }
  };

  for (const edge of kinship) {
    if (edge.relation === 'spouse') {
      pushEdge(spousesOf, edge.from, edge.to);
      pushEdge(spousesOf, edge.to, edge.from);
    } else if (edge.relation === 'parent') {
      pushEdge(parentsOf, edge.to, edge.from);
      pushEdge(childrenOf, edge.from, edge.to);
    }
  }

  const earliestEventYear = new Map<string, number>();
  for (const event of events) {
    const y =
      (typeof event.year === 'number' && Number.isFinite(event.year) ? event.year : null) ??
      extractEdtfYear(event.edtf_date);
    if (y === null) {
      continue;
    }
    for (const pt of event.participants ?? []) {
      const prev = earliestEventYear.get(pt.person_id);
      if (prev === undefined || y < prev) {
        earliestEventYear.set(pt.person_id, y);
      }
    }
  }

  const resolved = new Map<string, number>(directYears);
  for (const person of people) {
    if (resolved.has(person.id)) {
      continue;
    }
    // 1. Spouse's birth year keeps married couples together in the same era/volume
    const spouseYears = (spousesOf.get(person.id) ?? [])
      .map((sid) => directYears.get(sid))
      .filter((y): y is number => y !== undefined);
    if (spouseYears.length > 0) {
      resolved.set(person.id, Math.min(...spouseYears));
      continue;
    }
    // 2. Parent birth year + 28
    const parentYears = (parentsOf.get(person.id) ?? [])
      .map((pid) => directYears.get(pid))
      .filter((y): y is number => y !== undefined);
    if (parentYears.length > 0) {
      resolved.set(person.id, Math.max(...parentYears) + 28);
      continue;
    }
    // 3. Child birth year - 28
    const childYears = (childrenOf.get(person.id) ?? [])
      .map((cid) => directYears.get(cid))
      .filter((y): y is number => y !== undefined);
    if (childYears.length > 0) {
      resolved.set(person.id, Math.min(...childYears) - 28);
      continue;
    }
    // 4. Earliest life event year or death year - 55
    const evtY = earliestEventYear.get(person.id);
    if (evtY !== undefined) {
      resolved.set(person.id, evtY);
      continue;
    }
    const deathY =
      typeof person.death_year === 'number' && Number.isFinite(person.death_year)
        ? person.death_year
        : extractEdtfYear(person.death_edtf);
    if (deathY !== null) {
      resolved.set(person.id, deathY - 55);
      continue;
    }
    resolved.set(person.id, 9999);
  }

  return resolved;
}

/**
 * Sorts people strictly from oldest to youngest using resolved chronological birth/era years.
 */
export function sortPeopleOldestToYoungest(
  people: readonly Person[],
  kinship: readonly ArchiveBundle['kinship'][number][],
  events: readonly ArchiveBundle['events'][number][]
): { readonly sorted: Person[]; readonly sortYears: ReadonlyMap<string, number> } {
  const sortYears = buildChronologicalSortYears(people, kinship, events);
  const sorted = [...people].sort((a, b) => {
    const ya = sortYears.get(a.id) ?? 9999;
    const yb = sortYears.get(b.id) ?? 9999;
    if (ya !== yb) {
      return ya - yb;
    }
    const ea = a.birth_edtf || '9999';
    const eb = b.birth_edtf || '9999';
    if (ea !== eb) {
      return ea.localeCompare(eb);
    }
    return a.full_name.localeCompare(b.full_name) || a.id.localeCompare(b.id);
  });
  return { sorted, sortYears };
}

function centuryOrdinalTitle(centuryStart: number): string {
  const centuryNum = Math.floor(centuryStart / 100) + 1;
  switch (centuryNum) {
    case 15:
      return 'Fifteenth-Century Origins';
    case 16:
      return 'Sixteenth-Century Origins';
    case 17:
      return 'Seventeenth-Century Generations';
    case 18:
      return 'Eighteenth-Century Generations';
    case 19:
      return 'Nineteenth-Century Generations';
    case 20:
      return 'Twentieth-Century Generations';
    case 21:
      return 'Twenty-First-Century Generations';
    default:
      return `${centuryNum}th-Century Generations`;
  }
}

function formatKnownYearSpan(people: readonly Person[], sortYears?: ReadonlyMap<string, number>): string {
  const explicitYears = people
    .map(
      (p) =>
        (typeof p.birth_year === 'number' && Number.isFinite(p.birth_year) ? p.birth_year : null) ??
        extractEdtfYear(p.birth_edtf)
    )
    .filter((y): y is number => y !== null);
  const years =
    explicitYears.length > 0
      ? explicitYears
      : people.map((p) => sortYears?.get(p.id) ?? 9999).filter((y) => y < 9999);
  if (years.length === 0) {
    return '';
  }
  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  return minYear === maxYear ? `${minYear}` : `${minYear}–${maxYear}`;
}

/**
 * Groups an already-chronological (oldest -> youngest) person list into natural
 * century chapters (merging tiny < 3-person edge buckets into the adjacent century)
 * so every biography inside a compiled book or volume reads smoothly in time order.
 */
export function buildChronologicalChapters(
  people: readonly Person[],
  kinship: readonly ArchiveBundle['kinship'][number][],
  events: readonly ArchiveBundle['events'][number][]
): ChronologicalChapterSlice[] {
  if (people.length === 0) {
    return [];
  }
  const { sorted, sortYears } = sortPeopleOldestToYoungest(people, kinship, events);
  const buckets: { century: number; people: Person[] }[] = [];

  for (const person of sorted) {
    const y = sortYears.get(person.id) ?? 9999;
    const century = y < 9999 ? Math.floor(y / 100) * 100 : 9900;
    const last = buckets[buckets.length - 1];
    if (last && last.century === century) {
      last.people.push(person);
    } else {
      buckets.push({ century, people: [person] });
    }
  }

  // Merge tiny (< 3 people) edge buckets into their neighbor so we don't emit a 1-person chapter opener
  if (buckets.length > 1 && (buckets[0]?.people.length ?? 0) < 3 && buckets[1]) {
    buckets[1].people = [...(buckets[0]?.people ?? []), ...buckets[1].people];
    buckets.shift();
  }
  if (
    buckets.length > 1 &&
    (buckets[buckets.length - 1]?.people.length ?? 0) < 3 &&
    buckets[buckets.length - 2]
  ) {
    const tail = buckets.pop();
    const prev = buckets[buckets.length - 1];
    if (tail && prev) {
      prev.people = [...prev.people, ...tail.people];
    }
  }

  return buckets.map((bucket, idx) => {
    const span = formatKnownYearSpan(bucket.people, sortYears);
    const spanMatch = /^(\d{4})–(\d{4})$/.exec(span);
    const spansMultipleCenturies = Boolean(
      spanMatch?.[1] &&
        spanMatch?.[2] &&
        Math.floor(Number.parseInt(spanMatch[1], 10) / 100) !==
          Math.floor(Number.parseInt(spanMatch[2], 10) / 100)
    );
    const first = cleanPersonDisplayName(bucket.people[0]?.full_name ?? '');
    const last = cleanPersonDisplayName(bucket.people[bucket.people.length - 1]?.full_name ?? '');
    const baseTitle =
      buckets.length === 1 || spansMultipleCenturies
        ? span
          ? `Generations of ${span}`
          : 'Documented Family Chronicle'
        : bucket.century === 9900
          ? 'Additional Documented Relatives'
          : span
            ? `${centuryOrdinalTitle(bucket.century)} (${span})`
            : centuryOrdinalTitle(bucket.century);
    const subtitle =
      first && last && first !== last
        ? `Chronological dossiers from ${first} to ${last}`
        : 'Chronological biographical dossiers and archival records';

    return {
      id: `era-${bucket.century === 9900 ? 'undated' : bucket.century}-${idx + 1}`,
      title: typographize(baseTitle),
      subtitle: typographize(subtitle),
      yearSpan: span,
      people: bucket.people,
    };
  });
}

function buildEligiblePeople(bundle: ArchiveBundle, options?: BookCompileOptions): Person[] {
  const includeLiving = Boolean(options?.includeLiving && options?.edition === 'private');
  const branchId = options?.branchId?.trim().toLowerCase();
  if (!branchId) {
    return bundle.people.filter((person) => includeLiving || !person.is_living);
  }
  return bundle.people.filter((person) => {
    if (!includeLiving && person.is_living) {
      return false;
    }
    return person.branch?.toLowerCase() === branchId || person.lineage_group.toLowerCase() === branchId;
  });
}

function collectSourceRefs(refs: unknown, out: Set<string>): void {
  if (!Array.isArray(refs)) {
    return;
  }
  for (const item of refs) {
    if (typeof item === 'string' && item.trim()) {
      out.add(item);
    } else if (item && typeof item === 'object') {
      const rec = item as { readonly source_id?: unknown; readonly id?: unknown };
      if (typeof rec.source_id === 'string' && rec.source_id.trim()) {
        out.add(rec.source_id);
      } else if (typeof rec.id === 'string' && rec.id.trim()) {
        out.add(rec.id);
      }
    }
  }
}

const INLINE_CITATION_TOKEN_RE = /\[[@^]([^\]|]+)(?:\|([^\]]+))?\]/g;

function collectNarrativeInlineRefs(
  bodyMd: string | null | undefined,
  sourceIdsOut: Set<string>,
  mediaIdsOut: Set<string>
): void {
  if (!bodyMd) {
    return;
  }
  for (const match of bodyMd.matchAll(INLINE_CITATION_TOKEN_RE)) {
    const rawSourceId = match[1]?.trim();
    if (rawSourceId) {
      sourceIdsOut.add(rawSourceId);
    }
    const rawMediaId = match[2]?.trim();
    if (rawMediaId) {
      mediaIdsOut.add(rawMediaId);
    }
  }
}

/**
 * Produces a self-contained ArchiveBundle slice containing only the specified
 * people and the events, narratives, media, kinship links, cited sources, and
 * places referenced by those people, while preserving `ancestralContext` so
 * cross-volume generational numbering and pedigree charts retain full-tree depth.
 */
export function filterBundleForBookVolume(
  bundle: ArchiveBundle,
  personIds: readonly string[]
): VolumeScopedArchiveBundle {
  const idSet = new Set(personIds);
  const people = bundle.people.filter((person) => idSet.has(person.id));
  const events = bundle.events.filter((event) =>
    (event.participants ?? []).some((participant) => idSet.has(participant.person_id))
  );
  const keptEventIds = new Set(events.map((event) => event.id));
  const narratives = (bundle.narratives ?? []).filter(
    (narrative) =>
      (narrative.subject_person_id !== undefined && idSet.has(narrative.subject_person_id)) ||
      (narrative.person_ids ?? []).some((id) => idSet.has(id))
  );

  const citedSourceIds = new Set<string>();
  const inlineProofMediaIds = new Set<string>();
  for (const event of events) {
    collectSourceRefs(event.sources, citedSourceIds);
  }
  for (const narrative of narratives) {
    collectSourceRefs(narrative.source_ids, citedSourceIds);
    collectNarrativeInlineRefs(narrative.body_md, citedSourceIds, inlineProofMediaIds);
  }

  const media = (bundle.media ?? []).filter(
    (item) =>
      getMediaPersonIds(item).some((id) => idSet.has(id)) ||
      (typeof item.event_id === 'string' && keptEventIds.has(item.event_id)) ||
      inlineProofMediaIds.has(item.id)
  );
  const kinship = bundle.kinship.filter((edge) => idSet.has(edge.from) || idSet.has(edge.to));

  for (const item of media) {
    if (item.source_id) {
      citedSourceIds.add(item.source_id);
    }
  }
  const sources = bundle.sources.filter((source) => citedSourceIds.has(source.id));

  const referencedPlaceIds = new Set<string>();
  for (const person of people) {
    if (person.primary_place_id) {
      referencedPlaceIds.add(person.primary_place_id);
    }
  }
  for (const event of events) {
    if (event.place_id) {
      referencedPlaceIds.add(event.place_id);
    }
    for (const ancestorId of event.place_ancestors ?? []) {
      referencedPlaceIds.add(ancestorId);
    }
  }
  for (const narrative of narratives) {
    for (const placeId of narrative.place_ids ?? []) {
      referencedPlaceIds.add(placeId);
    }
  }
  const places = bundle.places.filter((place) => referencedPlaceIds.has(place.id));

  const existingAncestral = (bundle as VolumeScopedArchiveBundle).ancestralContext;
  const ancestralContext = existingAncestral ?? {
    people: bundle.people,
    kinship: bundle.kinship,
  };

  return {
    ...bundle,
    people,
    events,
    narratives,
    media,
    kinship,
    sources,
    places,
    ancestralContext,
  };
}

function buildPersonMetricsMap(bundle: ArchiveBundle): Map<string, PersonMetrics> {
  const validSourceIds = new Set(bundle.sources.map((s) => s.id));
  const validPlaceIds = new Set(bundle.places.map((p) => p.id));
  const mediaById = new Map((bundle.media ?? []).map((m) => [m.id, m]));

  const narrativeCharsByPerson = new Map<string, number>();
  const sourcesByPerson = new Map<string, Set<string>>();
  const placesByPerson = new Map<string, Set<string>>();
  const mediaByPerson = new Map<string, Set<string>>();
  const participantsByEventId = new Map<string, string[]>();

  const ensureSet = (map: Map<string, Set<string>>, key: string): Set<string> => {
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    return set;
  };

  for (const person of bundle.people) {
    if (person.primary_place_id && validPlaceIds.has(person.primary_place_id)) {
      ensureSet(placesByPerson, person.id).add(person.primary_place_id);
    }
  }

  for (const event of bundle.events) {
    const evtSources = new Set<string>();
    collectSourceRefs(event.sources, evtSources);
    const eventPids: string[] = [];
    for (const participant of event.participants ?? []) {
      const pid = participant.person_id;
      eventPids.push(pid);
      if (evtSources.size > 0) {
        const pSrc = ensureSet(sourcesByPerson, pid);
        for (const sid of evtSources) {
          if (validSourceIds.has(sid)) {
            pSrc.add(sid);
          }
        }
      }
      if (event.place_id && validPlaceIds.has(event.place_id)) {
        const pPlc = ensureSet(placesByPerson, pid);
        pPlc.add(event.place_id);
        for (const anc of event.place_ancestors ?? []) {
          if (validPlaceIds.has(anc)) {
            pPlc.add(anc);
          }
        }
      }
    }
    if (eventPids.length > 0) {
      participantsByEventId.set(event.id, eventPids);
    }
  }

  for (const narrative of bundle.narratives ?? []) {
    const body = String(narrative.body_md ?? '');
    const narSources = new Set<string>();
    const narMediaIds = new Set<string>();
    collectSourceRefs(narrative.source_ids, narSources);
    collectNarrativeInlineRefs(body, narSources, narMediaIds);

    if (narrative.subject_person_id) {
      narrativeCharsByPerson.set(
        narrative.subject_person_id,
        (narrativeCharsByPerson.get(narrative.subject_person_id) ?? 0) + body.length
      );
    }
    const targetIds = new Set<string>(narrative.person_ids ?? []);
    if (narrative.subject_person_id) {
      targetIds.add(narrative.subject_person_id);
    }
    for (const pid of targetIds) {
      if (narSources.size > 0) {
        const pSrc = ensureSet(sourcesByPerson, pid);
        for (const sid of narSources) {
          if (validSourceIds.has(sid)) {
            pSrc.add(sid);
          }
        }
      }
      for (const mid of narMediaIds) {
        const linkedMedia = mediaById.get(mid);
        if (linkedMedia) {
          ensureSet(mediaByPerson, pid).add(linkedMedia.id);
          if (linkedMedia.source_id && validSourceIds.has(linkedMedia.source_id)) {
            ensureSet(sourcesByPerson, pid).add(linkedMedia.source_id);
          }
        }
      }
      for (const plId of narrative.place_ids ?? []) {
        if (validPlaceIds.has(plId)) {
          ensureSet(placesByPerson, pid).add(plId);
        }
      }
    }
  }

  for (const item of bundle.media ?? []) {
    const linkedPids = new Set<string>(getMediaPersonIds(item));
    if (typeof item.event_id === 'string') {
      for (const pid of participantsByEventId.get(item.event_id) ?? []) {
        linkedPids.add(pid);
      }
    }
    for (const pid of linkedPids) {
      ensureSet(mediaByPerson, pid).add(item.id);
      if (item.source_id && validSourceIds.has(item.source_id)) {
        ensureSet(sourcesByPerson, pid).add(item.source_id);
      }
    }
  }

  const metrics = new Map<string, PersonMetrics>();
  for (const person of bundle.people) {
    const narChars = narrativeCharsByPerson.get(person.id) ?? 0;
    const bioWeight = 2.2 + narChars / 2600 + (person.event_count ?? 0) * 0.11;
    metrics.set(person.id, {
      bioWeight,
      citedSourceIds: sourcesByPerson.get(person.id) ?? new Set<string>(),
      placeIds: placesByPerson.get(person.id) ?? new Set<string>(),
      mediaIds: mediaByPerson.get(person.id) ?? new Set<string>(),
    });
  }
  return metrics;
}

interface SliceEstimate {
  readonly estimatedPages: number;
  readonly citedSourcesCount: number;
  readonly mediaCount: number;
}

function estimateSlicePages(
  people: readonly Person[],
  chapterCount: number,
  metrics: ReadonlyMap<string, PersonMetrics>,
  density: TrimDensityProfile
): SliceEstimate {
  if (people.length === 0) {
    return { estimatedPages: 0, citedSourcesCount: 0, mediaCount: 0 };
  }
  let bioSum = 0;
  const uniqueSources = new Set<string>();
  const uniquePlaces = new Set<string>();
  const uniqueMedia = new Set<string>();

  for (const person of people) {
    const m = metrics.get(person.id);
    if (!m) {
      bioSum += 2.2;
      continue;
    }
    bioSum += m.bioWeight;
    for (const sid of m.citedSourceIds) {
      uniqueSources.add(sid);
    }
    for (const plId of m.placeIds) {
      uniquePlaces.add(plId);
    }
    for (const mid of m.mediaIds) {
      uniqueMedia.add(mid);
    }
  }

  // Fixed front-matter, pedigree, chapter-opener, migration-atlas, and colophon skeleton
  // stays trim-invariant; index, biographies, plates, gazetteer, and endnotes scale with trim live area.
  const fixedStructuralOverhead = 10 + chapterCount * 2;
  const baseIndexPages = 2 * density.indexMultiplier;
  const photoPlatePages = uniqueMedia.size * 0.08 * density.photoPlateMultiplier;
  const gazetteerPages = uniquePlaces.size * 0.16 * density.gazetteerMultiplier;
  const endnotePages = uniqueSources.size * 0.18 * density.endnoteMultiplier;
  const scaledBioPages = bioSum * density.bioMultiplier;

  const rawPages = Math.round(
    (fixedStructuralOverhead +
      baseIndexPages +
      scaledBioPages +
      photoPlatePages +
      gazetteerPages +
      endnotePages) *
      density.orientationFactor
  );
  const estimatedPages = rawPages % 2 === 0 ? rawPages : rawPages + 1;
  return {
    estimatedPages,
    citedSourcesCount: uniqueSources.size,
    mediaCount: uniqueMedia.size,
  };
}

function buildChronologicalVolumeSubtitle(
  people: readonly Person[],
  sortYears: ReadonlyMap<string, number>
): string {
  if (people.length === 0) {
    return 'Archival Edition';
  }
  const span = formatKnownYearSpan(people, sortYears);
  const first = cleanPersonDisplayName(people[0]?.full_name ?? '');
  const last = cleanPersonDisplayName(people[people.length - 1]?.full_name ?? '');
  const rangeLabel = first && last && first !== last ? `${first} to ${last}` : first;
  if (span && rangeLabel) {
    return typographize(`${span} · ${rangeLabel}`);
  }
  return typographize(span || rangeLabel || 'Archival Edition');
}

function buildVolumeSegments(
  people: readonly Person[],
  kinship: readonly ArchiveBundle['kinship'][number][],
  events: readonly ArchiveBundle['events'][number][]
): BookVolumeSegmentSummary[] {
  const chapters = buildChronologicalChapters(people, kinship, events);
  return chapters.map((ch) => ({
    chapterId: ch.id,
    chapterTitle: ch.title,
    partIndex: null,
    partCount: 1,
    label: ch.title,
    peopleCount: ch.people.length,
    yearSpan: ch.yearSpan,
    firstPersonName: ch.people[0]?.full_name ?? '',
    lastPersonName: ch.people[ch.people.length - 1]?.full_name ?? '',
  }));
}

/**
 * Plans a single- or multi-volume archival PDF set strictly in chronological order
 * from oldest to youngest (keeping spouses and siblings together in their historical
 * generation), scaling page density by trim live text area so every portrait trim
 * (8.5×11, 6×9) targets 360/420p and every landscape trim (11×8.5, A4, 10×8, 9×7) targets 280/330p.
 */
export function planArchivalBookVolumes(params: PlanArchivalBookVolumesParams): BookVolumePlan {
  const density = resolveTrimDensityProfile(params.options?.trimPreset);
  const { targetVolumePages, maxVolumePages } = resolveVolumePageBudget({
    trimPreset: params.options?.trimPreset,
    targetVolumePages: params.targetVolumePages,
    maxVolumePages: params.maxVolumePages,
  });
  const eligiblePeople = buildEligiblePeople(params.bundle, params.options);

  if (eligiblePeople.length === 0) {
    return {
      isMultiVolume: false,
      totalVolumes: 1,
      totalPeopleCount: 0,
      totalEstimatedPages: 0,
      maxVolumePages,
      volumes: [],
    };
  }

  const { sorted: orderedPeople, sortYears } = sortPeopleOldestToYoungest(
    eligiblePeople,
    params.bundle.kinship,
    params.bundle.events
  );
  const metrics = buildPersonMetricsMap(params.bundle);
  const fullChapters = buildChronologicalChapters(orderedPeople, params.bundle.kinship, params.bundle.events);
  const fullEstimate = estimateSlicePages(orderedPeople, Math.max(1, fullChapters.length), metrics, density);

  if (fullEstimate.estimatedPages <= maxVolumePages || orderedPeople.length <= 1) {
    const segments = buildVolumeSegments(orderedPeople, params.bundle.kinship, params.bundle.events);
    return {
      isMultiVolume: false,
      totalVolumes: 1,
      totalPeopleCount: orderedPeople.length,
      totalEstimatedPages: fullEstimate.estimatedPages,
      maxVolumePages,
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 1,
          romanNumeral: 'I',
          volumeKey: 'vol-1',
          title: 'Complete Edition',
          subtitle: buildChronologicalVolumeSubtitle(orderedPeople, sortYears),
          peopleCount: orderedPeople.length,
          citedSourcesCount: fullEstimate.citedSourcesCount,
          mediaCount: fullEstimate.mediaCount,
          estimatedPages: fullEstimate.estimatedPages,
          personIds: orderedPeople.map((p) => p.id),
          segments,
        },
      ],
    };
  }

  // Build spouse lookup so cut boundaries avoid splitting a husband & wife across adjacent volumes
  const spousePairs = new Set<string>();
  for (const edge of params.bundle.kinship) {
    if (edge.relation === 'spouse') {
      spousePairs.add(`${edge.from}::${edge.to}`);
      spousePairs.add(`${edge.to}::${edge.from}`);
    }
  }

  const weights = orderedPeople.map((p) => {
    const m = metrics.get(p.id);
    if (!m) {
      return 3 * density.bioMultiplier;
    }
    return (
      m.bioWeight * density.bioMultiplier +
      m.citedSourceIds.size * 0.16 * density.endnoteMultiplier +
      m.placeIds.size * 0.12 * density.gazetteerMultiplier +
      m.mediaIds.size * 0.08 * density.photoPlateMultiplier
    );
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  let volumeCount = Math.min(
    orderedPeople.length,
    Math.max(2, Math.ceil((fullEstimate.estimatedPages - 14) / Math.max(12, targetVolumePages - 18)))
  );

  let finalCuts: number[] = [0, orderedPeople.length];
  const maxAttempts = Math.max(1, Math.min(16, orderedPeople.length));

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const targetW = totalWeight / volumeCount;
    const cuts: number[] = [0];
    let start = 0;
    for (let v = 0; v < volumeCount - 1; v++) {
      let acc = 0;
      let end = start;
      const maxEnd = orderedPeople.length - (volumeCount - 1 - v);
      while (end < maxEnd && (acc < targetW || end === start)) {
        const nextAcc = acc + (weights[end] ?? 1);
        if (end > start && nextAcc - targetW > targetW - acc) {
          break;
        }
        acc = nextAcc;
        end += 1;
      }
      cuts.push(end);
      start = end;
    }
    cuts.push(orderedPeople.length);

    // Smooth boundaries monotonically using exact set-deduped volume page estimates (no ping-pong oscillation)
    const maxSmoothingPasses = Math.max(8, volumeCount * 2);
    for (let pass = 0; pass < maxSmoothingPasses; pass++) {
      let moved = false;
      for (let i = 0; i < volumeCount - 1; i++) {
        const leftStart = cuts[i] ?? 0;
        const mid = cuts[i + 1] ?? 0;
        const rightEnd = cuts[i + 2] ?? orderedPeople.length;
        const leftLen = mid - leftStart;
        const rightLen = rightEnd - mid;
        if (leftLen <= 0 || rightLen <= 0) {
          continue;
        }
        const leftEst = estimateSlicePages(
          orderedPeople.slice(leftStart, mid),
          2,
          metrics,
          density
        ).estimatedPages;
        const rightEst = estimateSlicePages(
          orderedPeople.slice(mid, rightEnd),
          2,
          metrics,
          density
        ).estimatedPages;
        const curPeak = Math.max(leftEst, rightEst);
        const curDiff = Math.abs(leftEst - rightEst);

        if (leftEst - rightEst > 18 && leftLen > 1) {
          const candLeft = estimateSlicePages(
            orderedPeople.slice(leftStart, mid - 1),
            2,
            metrics,
            density
          ).estimatedPages;
          const candRight = estimateSlicePages(
            orderedPeople.slice(mid - 1, rightEnd),
            2,
            metrics,
            density
          ).estimatedPages;
          const candPeak = Math.max(candLeft, candRight);
          const candDiff = Math.abs(candLeft - candRight);
          if (candPeak < curPeak || (candPeak <= maxVolumePages && candDiff + 2 < curDiff)) {
            cuts[i + 1] = mid - 1;
            moved = true;
          }
        } else if (rightEst - leftEst > 18 && rightLen > 1) {
          const candLeft = estimateSlicePages(
            orderedPeople.slice(leftStart, mid + 1),
            2,
            metrics,
            density
          ).estimatedPages;
          const candRight = estimateSlicePages(
            orderedPeople.slice(mid + 1, rightEnd),
            2,
            metrics,
            density
          ).estimatedPages;
          const candPeak = Math.max(candLeft, candRight);
          const candDiff = Math.abs(candLeft - candRight);
          if (candPeak < curPeak || (candPeak <= maxVolumePages && candDiff + 2 < curDiff)) {
            cuts[i + 1] = mid + 1;
            moved = true;
          }
        }
      }
      if (!moved) {
        break;
      }
    }

    // Gentle spouse-pair nudge: if the two people straddling a cut are spouses, unite them in the lighter safe volume
    for (let i = 1; i < volumeCount; i++) {
      const leftStart = cuts[i - 1] ?? 0;
      const cutIdx = cuts[i] ?? 0;
      const rightEnd = cuts[i + 1] ?? orderedPeople.length;
      const leftLast = orderedPeople[cutIdx - 1];
      const rightFirst = orderedPeople[cutIdx];
      if (!leftLast || !rightFirst || !spousePairs.has(`${leftLast.id}::${rightFirst.id}`)) {
        continue;
      }
      const leftLen = cutIdx - leftStart;
      const rightLen = rightEnd - cutIdx;

      let moveRightOptionPeak = Number.POSITIVE_INFINITY;
      if (rightLen > 1) {
        const addLeft = estimateSlicePages(
          orderedPeople.slice(leftStart, cutIdx + 1),
          2,
          metrics,
          density
        ).estimatedPages;
        const shrinkRight = estimateSlicePages(
          orderedPeople.slice(cutIdx + 1, rightEnd),
          2,
          metrics,
          density
        ).estimatedPages;
        if (addLeft <= maxVolumePages) {
          moveRightOptionPeak = Math.max(addLeft, shrinkRight);
        }
      }

      let moveLeftOptionPeak = Number.POSITIVE_INFINITY;
      if (leftLen > 1) {
        const shrinkLeft = estimateSlicePages(
          orderedPeople.slice(leftStart, cutIdx - 1),
          2,
          metrics,
          density
        ).estimatedPages;
        const addRight = estimateSlicePages(
          orderedPeople.slice(cutIdx - 1, rightEnd),
          2,
          metrics,
          density
        ).estimatedPages;
        if (addRight <= maxVolumePages) {
          moveLeftOptionPeak = Math.max(shrinkLeft, addRight);
        }
      }

      if (moveRightOptionPeak <= moveLeftOptionPeak && Number.isFinite(moveRightOptionPeak)) {
        cuts[i] = cutIdx + 1;
      } else if (Number.isFinite(moveLeftOptionPeak)) {
        cuts[i] = cutIdx - 1;
      }
    }

    let worstPages = 0;
    for (let i = 0; i < volumeCount; i++) {
      const est = estimateSlicePages(
        orderedPeople.slice(cuts[i], cuts[i + 1]),
        2,
        metrics,
        density
      ).estimatedPages;
      if (est > worstPages) {
        worstPages = est;
      }
    }

    finalCuts = cuts;
    if (worstPages <= maxVolumePages || volumeCount >= orderedPeople.length || attempt === maxAttempts - 1) {
      break;
    }
    volumeCount = Math.min(orderedPeople.length, volumeCount + 1);
  }

  const totalVolumes = finalCuts.length - 1;
  const totalRoman = toRomanUpper(totalVolumes);

  const volumes: BookVolumePlanEntry[] = [];
  for (let idx = 0; idx < totalVolumes; idx++) {
    const volumeNumber = idx + 1;
    const romanNumeral = toRomanUpper(volumeNumber);
    const slicePeople = orderedPeople.slice(finalCuts[idx], finalCuts[idx + 1]);
    const segments = buildVolumeSegments(slicePeople, params.bundle.kinship, params.bundle.events);
    const est = estimateSlicePages(slicePeople, Math.max(1, segments.length), metrics, density);

    volumes.push({
      volumeNumber,
      totalVolumes,
      romanNumeral,
      volumeKey: `vol-${volumeNumber}`,
      title: totalVolumes === 1 ? 'Complete Edition' : `Volume ${romanNumeral} of ${totalRoman}`,
      subtitle: buildChronologicalVolumeSubtitle(slicePeople, sortYears),
      peopleCount: slicePeople.length,
      citedSourcesCount: est.citedSourcesCount,
      mediaCount: est.mediaCount,
      estimatedPages: est.estimatedPages,
      personIds: slicePeople.map((p) => p.id),
      segments,
    });
  }

  const totalEstimatedPages = volumes.reduce((sum, v) => sum + v.estimatedPages, 0);

  return {
    isMultiVolume: totalVolumes > 1,
    totalVolumes,
    totalPeopleCount: orderedPeople.length,
    totalEstimatedPages,
    maxVolumePages,
    volumes,
  };
}
