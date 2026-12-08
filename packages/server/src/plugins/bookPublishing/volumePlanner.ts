import type { ArchiveBundle, KinloomSiteConfig, Person } from '@kinloom/core';
import { toRomanUpper } from './bookFormatting.js';
import type { BookCompileOptions } from './types.js';

export const DEFAULT_TARGET_VOLUME_PAGES = 200;
export const DEFAULT_MAX_VOLUME_PAGES = 240;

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

interface ChapterGroup {
  readonly id: string;
  readonly title: string;
  readonly people: Person[];
}

interface PlannedSegment {
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly partIndex: number | null;
  readonly partCount: number;
  readonly people: Person[];
}

interface PersonMetrics {
  readonly bioWeight: number;
  readonly citedSourceIds: ReadonlySet<string>;
  readonly placeIds: ReadonlySet<string>;
  readonly mediaIds: ReadonlySet<string>;
}

function sortPeopleChronologically(people: readonly Person[]): Person[] {
  return [...people].sort((a, b) => {
    const ya = a.birth_year ?? 9999;
    const yb = b.birth_year ?? 9999;
    if (ya !== yb) {
      return ya - yb;
    }
    return a.full_name.localeCompare(b.full_name);
  });
}

function buildEligiblePeople(bundle: ArchiveBundle, options?: BookCompileOptions): Person[] {
  const includeLiving = Boolean(options?.includeLiving && options?.edition === 'private');
  const branchId = options?.branchId?.trim().toLowerCase();
  return bundle.people.filter((person) => {
    if (!includeLiving && person.is_living) {
      return false;
    }
    if (branchId && person.branch?.toLowerCase() !== branchId) {
      return false;
    }
    return true;
  });
}

function buildOrderedChapters(
  eligiblePeople: readonly Person[],
  siteConfig: KinloomSiteConfig
): ChapterGroup[] {
  const chapters: ChapterGroup[] = [];
  const assigned = new Set<string>();

  for (const section of siteConfig.lineageSections ?? []) {
    const sectionGroups = new Set((section.lineageGroups ?? []).map((g) => g.toLowerCase()));
    const sectionBranch = section.branchId?.toLowerCase();
    const matched = eligiblePeople.filter((person) => {
      if (assigned.has(person.id)) {
        return false;
      }
      if (sectionBranch && person.branch?.toLowerCase() === sectionBranch) {
        return true;
      }
      return Boolean(person.lineage_group && sectionGroups.has(person.lineage_group.toLowerCase()));
    });
    if (matched.length > 0) {
      for (const person of matched) {
        assigned.add(person.id);
      }
      chapters.push({
        id: section.id,
        title: section.title,
        people: sortPeopleChronologically(matched),
      });
    }
  }

  const unassigned = eligiblePeople.filter((person) => !assigned.has(person.id));
  if (unassigned.length > 0) {
    chapters.push({
      id: 'additional_ancestors',
      title: 'Additional Documented Ancestors',
      people: sortPeopleChronologically(unassigned),
    });
  }

  return chapters;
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

/**
 * Produces a self-contained ArchiveBundle slice containing only the specified
 * people and the events, narratives, media, kinship links, cited sources, and
 * places referenced by those people.
 */
export function filterBundleForBookVolume(
  bundle: ArchiveBundle,
  personIds: readonly string[]
): ArchiveBundle {
  const idSet = new Set(personIds);
  const people = bundle.people.filter((person) => idSet.has(person.id));
  const events = bundle.events.filter((event) =>
    (event.participants ?? []).some((participant) => idSet.has(participant.person_id))
  );
  const narratives = (bundle.narratives ?? []).filter(
    (narrative) =>
      (Boolean(narrative.subject_person_id) && idSet.has(narrative.subject_person_id as string)) ||
      (narrative.person_ids ?? []).some((id) => idSet.has(id))
  );
  const media = (bundle.media ?? []).filter((item) => (item.person_ids ?? []).some((id) => idSet.has(id)));
  const kinship = bundle.kinship.filter((edge) => idSet.has(edge.from) || idSet.has(edge.to));

  const citedSourceIds = new Set<string>();
  for (const event of events) {
    collectSourceRefs(event.sources, citedSourceIds);
  }
  for (const narrative of narratives) {
    collectSourceRefs(narrative.source_ids, citedSourceIds);
    const body = String(narrative.body_md ?? '');
    for (const match of body.matchAll(/\[@([^\]]+)\]/g)) {
      if (match[1]) {
        citedSourceIds.add(match[1]);
      }
    }
  }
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

  return {
    ...bundle,
    people,
    events,
    narratives,
    media,
    kinship,
    sources,
    places,
  };
}

function buildPersonMetricsMap(bundle: ArchiveBundle): Map<string, PersonMetrics> {
  const validSourceIds = new Set(bundle.sources.map((s) => s.id));
  const validPlaceIds = new Set(bundle.places.map((p) => p.id));

  const narrativeCharsByPerson = new Map<string, number>();
  const sourcesByPerson = new Map<string, Set<string>>();
  const placesByPerson = new Map<string, Set<string>>();
  const mediaByPerson = new Map<string, Set<string>>();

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
    for (const participant of event.participants ?? []) {
      const pid = participant.person_id;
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
  }

  for (const narrative of bundle.narratives ?? []) {
    const body = String(narrative.body_md ?? '');
    const narSources = new Set<string>();
    collectSourceRefs(narrative.source_ids, narSources);
    for (const match of body.matchAll(/\[@([^\]]+)\]/g)) {
      if (match[1]) {
        narSources.add(match[1]);
      }
    }
    const targetIds = new Set<string>(narrative.person_ids ?? []);
    if (narrative.subject_person_id) {
      targetIds.add(narrative.subject_person_id);
    }
    if (narrative.subject_person_id) {
      narrativeCharsByPerson.set(
        narrative.subject_person_id,
        (narrativeCharsByPerson.get(narrative.subject_person_id) ?? 0) + body.length
      );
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
      for (const plId of narrative.place_ids ?? []) {
        if (validPlaceIds.has(plId)) {
          ensureSet(placesByPerson, pid).add(plId);
        }
      }
    }
  }

  for (const item of bundle.media ?? []) {
    for (const pid of item.person_ids ?? []) {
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

/**
 * Fast, deterministic (< 1 ms) page-count estimator calibrated against real
 * Gillman, Maat, Rairdon, and Demo archive builds. Accounts for front matter,
 * chapter openers, biographies, photo plates, gazetteer/map, volume-scoped
 * endnotes, and index pages.
 */
function estimateSlicePages(
  people: readonly Person[],
  chapterCount: number,
  metrics: ReadonlyMap<string, PersonMetrics>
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

  const frontAndIndexOverhead = 12 + chapterCount * 2;
  const photoPlatePages = uniqueMedia.size * 0.08;
  const gazetteerPages = uniquePlaces.size * 0.16;
  const endnotePages = uniqueSources.size * 0.18;
  const rawPages = Math.round(
    (frontAndIndexOverhead + bioSum + photoPlatePages + gazetteerPages + endnotePages) * 0.86
  );
  // Round up to even page count (matching book signature parity)
  const estimatedPages = rawPages % 2 === 0 ? rawPages : rawPages + 1;
  return {
    estimatedPages,
    citedSourcesCount: uniqueSources.size,
    mediaCount: uniqueMedia.size,
  };
}

function formatYearSpan(people: readonly Person[]): string {
  const years = people
    .map((p) => p.birth_year)
    .filter((y): y is number => typeof y === 'number' && Number.isFinite(y));
  if (years.length === 0) {
    return '';
  }
  const minYear = Math.min(...years);
  const maxYear = Math.max(...years);
  return minYear === maxYear ? `${minYear}` : `${minYear}–${maxYear}`;
}

function buildSegmentSummary(segment: PlannedSegment): BookVolumeSegmentSummary {
  const yearSpan = formatYearSpan(segment.people);
  const label =
    segment.partIndex !== null
      ? `${segment.chapterTitle} (Part ${segment.partIndex} of ${segment.partCount})`
      : segment.chapterTitle;
  return {
    chapterId: segment.chapterId,
    chapterTitle: segment.chapterTitle,
    partIndex: segment.partIndex,
    partCount: segment.partCount,
    label,
    peopleCount: segment.people.length,
    yearSpan,
    firstPersonName: segment.people[0]?.full_name ?? '',
    lastPersonName: segment.people[segment.people.length - 1]?.full_name ?? '',
  };
}

function buildVolumeSubtitle(segments: readonly BookVolumeSegmentSummary[]): string {
  if (segments.length === 0) {
    return 'Archival Edition';
  }
  if (segments.length === 1 && segments[0]) {
    const seg = segments[0];
    return seg.yearSpan ? `${seg.label} · ${seg.yearSpan}` : seg.label;
  }
  const titles = segments.map((s) => s.chapterTitle);
  const years: number[] = [];
  for (const seg of segments) {
    for (const m of seg.yearSpan.matchAll(/\d{4}/g)) {
      years.push(Number(m[0]));
    }
  }
  const combinedSpan =
    years.length === 0
      ? ''
      : Math.min(...years) === Math.max(...years)
        ? `${Math.min(...years)}`
        : `${Math.min(...years)}–${Math.max(...years)}`;
  const joined =
    titles.length === 2 ? `${titles[0]} & ${titles[1]}` : `${titles[0]} + ${titles.length - 1} more`;
  return combinedSpan ? `${joined} · ${combinedSpan}` : joined;
}

function splitChapterIntoBalancedParts(params: {
  readonly chapter: ChapterGroup;
  readonly metrics: ReadonlyMap<string, PersonMetrics>;
  readonly targetVolumePages: number;
  readonly maxVolumePages: number;
}): PlannedSegment[] {
  const { chapter, metrics, targetVolumePages, maxVolumePages } = params;
  const people = chapter.people;
  if (people.length <= 1) {
    return [
      {
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        partIndex: null,
        partCount: 1,
        people,
      },
    ];
  }

  const fullEst = estimateSlicePages(people, 1, metrics).estimatedPages;
  const weights = people.map((p) => {
    const m = metrics.get(p.id);
    if (!m) {
      return 3;
    }
    return m.bioWeight + m.citedSourceIds.size * 0.16 + m.placeIds.size * 0.12 + m.mediaIds.size * 0.08;
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  let partCount = Math.min(people.length, Math.max(2, Math.ceil((fullEst - 14) / (targetVolumePages - 18))));

  for (let attempt = 0; attempt < 3; attempt++) {
    const targetWeight = totalWeight / partCount;
    const cuts: number[] = [0];
    let start = 0;
    for (let part = 0; part < partCount - 1; part++) {
      let acc = 0;
      let end = start;
      const maxEnd = people.length - (partCount - 1 - part);
      while (end < maxEnd && (acc < targetWeight || end === start)) {
        const nextAcc = acc + (weights[end] ?? 1);
        if (end > start && nextAcc - targetWeight > targetWeight - acc) {
          break;
        }
        acc = nextAcc;
        end += 1;
      }
      cuts.push(end);
      start = end;
    }
    cuts.push(people.length);

    // Balance adjacent boundaries using exact set-deduped slice estimates
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < partCount - 1; i++) {
        const leftSlice = people.slice(cuts[i], cuts[i + 1]);
        const rightSlice = people.slice(cuts[i + 1], cuts[i + 2]);
        const leftEst = estimateSlicePages(leftSlice, 1, metrics).estimatedPages;
        const rightEst = estimateSlicePages(rightSlice, 1, metrics).estimatedPages;
        if (leftEst - rightEst > 28 && leftSlice.length > 2) {
          cuts[i + 1] = (cuts[i + 1] ?? 0) - 1;
        } else if (rightEst - leftEst > 28 && rightSlice.length > 2) {
          cuts[i + 1] = (cuts[i + 1] ?? 0) + 1;
        }
      }
    }

    let worstEst = 0;
    for (let i = 0; i < partCount; i++) {
      const est = estimateSlicePages(people.slice(cuts[i], cuts[i + 1]), 1, metrics).estimatedPages;
      if (est > worstEst) {
        worstEst = est;
      }
    }

    if (worstEst <= maxVolumePages || partCount >= people.length || attempt === 2) {
      const segments: PlannedSegment[] = [];
      for (let i = 0; i < partCount; i++) {
        segments.push({
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          partIndex: i + 1,
          partCount,
          people: people.slice(cuts[i], cuts[i + 1]),
        });
      }
      return segments;
    }

    partCount = Math.min(people.length, partCount + 1);
  }

  return [
    {
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      partIndex: null,
      partCount: 1,
      people,
    },
  ];
}

/**
 * Deterministically plans a single- or multi-volume archival PDF set in < 10 ms
 * so every volume stays comfortably inside single-request PDF rendering limits
 * and physical hardcover bookbinding ergonomics.
 */
export function planArchivalBookVolumes(params: PlanArchivalBookVolumesParams): BookVolumePlan {
  const targetVolumePages = params.targetVolumePages ?? DEFAULT_TARGET_VOLUME_PAGES;
  const maxVolumePages = params.maxVolumePages ?? DEFAULT_MAX_VOLUME_PAGES;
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

  const chapters = buildOrderedChapters(eligiblePeople, params.siteConfig);
  const metrics = buildPersonMetricsMap(params.bundle);
  const fullEstimate = estimateSlicePages(eligiblePeople, chapters.length, metrics);

  if (fullEstimate.estimatedPages <= maxVolumePages) {
    const segments = chapters.map((ch) =>
      buildSegmentSummary({
        chapterId: ch.id,
        chapterTitle: ch.title,
        partIndex: null,
        partCount: 1,
        people: ch.people,
      })
    );
    return {
      isMultiVolume: false,
      totalVolumes: 1,
      totalPeopleCount: eligiblePeople.length,
      totalEstimatedPages: fullEstimate.estimatedPages,
      maxVolumePages,
      volumes: [
        {
          volumeNumber: 1,
          totalVolumes: 1,
          romanNumeral: 'I',
          volumeKey: 'vol-1',
          title: 'Complete Edition',
          subtitle: buildVolumeSubtitle(segments),
          peopleCount: eligiblePeople.length,
          citedSourcesCount: fullEstimate.citedSourcesCount,
          mediaCount: fullEstimate.mediaCount,
          estimatedPages: fullEstimate.estimatedPages,
          personIds: eligiblePeople.map((p) => p.id),
          segments,
        },
      ],
    };
  }

  // Build editorial segments: whole chapters when they fit, balanced chronological parts for mega-chapters
  const segments: PlannedSegment[] = [];
  for (const chapter of chapters) {
    const chapterEst = estimateSlicePages(chapter.people, 1, metrics).estimatedPages;
    if (chapterEst <= maxVolumePages) {
      segments.push({
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        partIndex: null,
        partCount: 1,
        people: chapter.people,
      });
    } else {
      segments.push(
        ...splitChapterIntoBalancedParts({
          chapter,
          metrics,
          targetVolumePages,
          maxVolumePages,
        })
      );
    }
  }

  // Greedily pack adjacent segments into volumes without exceeding maxVolumePages
  const packed: PlannedSegment[][] = [];
  let current: PlannedSegment[] = [];
  for (const segment of segments) {
    if (current.length === 0) {
      current.push(segment);
      continue;
    }
    const candidate = [...current, segment];
    const candidatePeople = candidate.flatMap((s) => s.people);
    const uniqueChapterIds = new Set(candidate.map((s) => s.chapterId));
    const combinedEst = estimateSlicePages(candidatePeople, uniqueChapterIds.size, metrics).estimatedPages;
    if (combinedEst <= maxVolumePages) {
      current.push(segment);
    } else {
      packed.push(current);
      current = [segment];
    }
  }
  if (current.length > 0) {
    packed.push(current);
  }

  const totalVolumes = packed.length;
  const totalRoman = toRomanUpper(totalVolumes);

  const volumes: BookVolumePlanEntry[] = packed.map((segs, idx) => {
    const volumeNumber = idx + 1;
    const romanNumeral = toRomanUpper(volumeNumber);
    const people = segs.flatMap((s) => s.people);
    const uniqueChapterIds = new Set(segs.map((s) => s.chapterId));
    const est = estimateSlicePages(people, uniqueChapterIds.size, metrics);
    const segmentSummaries = segs.map(buildSegmentSummary);

    return {
      volumeNumber,
      totalVolumes,
      romanNumeral,
      volumeKey: `vol-${volumeNumber}`,
      title: totalVolumes === 1 ? 'Complete Edition' : `Volume ${romanNumeral} of ${totalRoman}`,
      subtitle: buildVolumeSubtitle(segmentSummaries),
      peopleCount: people.length,
      citedSourcesCount: est.citedSourcesCount,
      mediaCount: est.mediaCount,
      estimatedPages: est.estimatedPages,
      personIds: people.map((p) => p.id),
      segments: segmentSummaries,
    };
  });

  const totalEstimatedPages = volumes.reduce((sum, v) => sum + v.estimatedPages, 0);

  return {
    isMultiVolume: totalVolumes > 1,
    totalVolumes,
    totalPeopleCount: eligiblePeople.length,
    totalEstimatedPages,
    maxVolumePages,
    volumes,
  };
}
