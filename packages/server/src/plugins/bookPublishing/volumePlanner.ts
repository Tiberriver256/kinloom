import { type ArchiveBundle, getMediaPersonIds, type KinloomSiteConfig, type Person } from '@kinloom/core';
import { buildChronologicalSortYears, extractEdtfYear, sortPeopleOldestToYoungest } from './bookDataModel.js';

export { buildChronologicalSortYears, sortPeopleOldestToYoungest };

import { cleanPersonDisplayName } from './bookArchivalText.js';
import { isRenderableImageUri } from './bookPersonFormatting.js';
import { toRomanUpper, typographize } from './bookTypography.js';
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

/**
 * Single-volume embedded media byte budgets so photo-rich family archives stay safely
 * below Cloudflare Workers' 128 MiB isolate ceiling and Browser Rendering single-request
 * PDF payload limits even when compacted page counts fit under maxVolumePages.
 */
export const TARGET_VOLUME_MEDIA_BYTES = 34 * 1024 * 1024;
export const MAX_VOLUME_MEDIA_BYTES = 46 * 1024 * 1024;
export const DEFAULT_UNPROBED_IMAGE_BYTES = 1_250_000;

export function estimateRenderableImageBytes(
  rawUri: string | null | undefined,
  mediaBytesByFile?: Readonly<Record<string, number>>
): number {
  const uri = rawUri?.trim() ?? '';
  if (!uri || !isRenderableImageUri(uri)) {
    return 0;
  }
  if (uri.startsWith('data:image/')) {
    const commaIdx = uri.indexOf(',');
    const payloadLen = commaIdx >= 0 ? Math.max(0, uri.length - commaIdx - 1) : uri.length;
    return Math.max(1, Math.floor((payloadLen * 3) / 4));
  }
  if (mediaBytesByFile) {
    const direct = mediaBytesByFile[uri];
    if (typeof direct === 'number' && Number.isFinite(direct) && direct >= 0) {
      return direct;
    }
    const altKey = uri.startsWith('/') ? uri.slice(1) : `/${uri}`;
    const alt = mediaBytesByFile[altKey];
    if (typeof alt === 'number' && Number.isFinite(alt) && alt >= 0) {
      return alt;
    }
  }
  return DEFAULT_UNPROBED_IMAGE_BYTES;
}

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
  readonly mediaBytesByFile?: Readonly<Record<string, number>> | undefined;
  readonly targetVolumeMediaBytes?: number | undefined;
  readonly maxVolumeMediaBytes?: number | undefined;
}

export interface ChronologicalChapterSlice {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly yearSpan: string;
  readonly people: readonly Person[];
}

interface PersonMetrics {
  readonly cleanProseChars: number;
  readonly subheadCount: number;
  readonly eventCount: number;
  readonly citedSourceIds: ReadonlySet<string>;
  readonly placeIds: ReadonlySet<string>;
  readonly mediaIds: ReadonlySet<string>;
  readonly proofMediaIds: ReadonlySet<string>;
  readonly exhibitionMediaIds: ReadonlySet<string>;
  readonly renderableImageFiles: ReadonlySet<string>;
  readonly personExhibitionChunks: number;
}

interface VolumeMetricsContext {
  readonly byPerson: ReadonlyMap<string, PersonMetrics>;
  readonly sourceCharsById: ReadonlyMap<string, number>;
  readonly imageBytesByFile: ReadonlyMap<string, number>;
}

interface TrimDensityProfile {
  readonly landscape: boolean;
  readonly safetyFactor: number;
  readonly bioMultiplier: number;
  readonly endnoteMultiplier: number;
  readonly gazetteerMultiplier: number;
  readonly indexMultiplier: number;
  readonly photoPlateMultiplier: number;
}

const PORTRAIT_REF_LIVE_AREA_SQ_IN = computeTrimLiveTextArea('quarto-8.5x11').liveAreaSqIn;

/**
 * Resolves post-Pass-3 trim page-density multipliers anchored to Quarto 8.5×11 live text area
 * (`64.311 sq in`), preserving strict monotonicity across live text area within both Portrait
 * (`quarto-8.5x11` < `trade-6x9`) and Landscape (`a4-landscape` < `us-letter-landscape` <
 * `photo-10x8-landscape` < `small-9x7-landscape`) families while accounting for shorter
 * landscape column heights, single-column `trade-6x9` endnotes/hero plates, and 2-column `<= 9.2"` gazetteers.
 */
function resolveTrimDensityProfile(trimPreset?: BookTrimPresetId): TrimDensityProfile {
  const effectiveTrim: BookTrimPresetId = trimPreset ?? 'quarto-8.5x11';
  const live = computeTrimLiveTextArea(effectiveTrim);
  const preset = BOOK_TRIM_PRESETS[effectiveTrim];
  const quartoAreaRatio = PORTRAIT_REF_LIVE_AREA_SQ_IN / live.liveAreaSqIn;
  const safetyFactor = 1.025;

  if (effectiveTrim === 'quarto-8.5x11') {
    return {
      landscape: false,
      safetyFactor,
      bioMultiplier: 1,
      endnoteMultiplier: 1,
      gazetteerMultiplier: 1,
      indexMultiplier: 1,
      photoPlateMultiplier: 1,
    };
  }

  const isNarrowPortrait = !live.isLandscape && preset.trimWidthIn <= 6.8;
  const isCompactLandscape = live.isLandscape && preset.trimHeightIn <= 7.5;
  const isTwoColLandscapeGazetteer = live.isLandscape && preset.trimWidthIn <= 9.2;

  const landscapeBioChrome = live.isLandscape ? (isCompactLandscape ? 1.1 : 1.06) : 1;
  const bioMultiplier = quartoAreaRatio ** 0.76 * landscapeBioChrome;

  const endnoteMultiplier =
    quartoAreaRatio ** (isNarrowPortrait ? 1.02 : 1.18) * (live.isLandscape ? 1.06 : 1);

  const gazetteerLandscapeFactor = live.isLandscape
    ? isTwoColLandscapeGazetteer
      ? 1.18
      : quartoAreaRatio < 1.1
        ? 1.15
        : 1.1
    : 1;
  const gazetteerMultiplier = quartoAreaRatio ** (isNarrowPortrait ? 0.94 : 0.88) * gazetteerLandscapeFactor;

  const indexMultiplier = quartoAreaRatio ** (isNarrowPortrait ? 0.88 : 0.86) * (live.isLandscape ? 1.12 : 1);

  const photoPlateLandscapeFactor = live.isLandscape ? (isCompactLandscape ? 1.27 : 1.24) : 1;
  const photoPlateMultiplier =
    quartoAreaRatio ** (isNarrowPortrait ? 0.95 : 0.72) * photoPlateLandscapeFactor;

  return {
    landscape: live.isLandscape,
    safetyFactor,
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

function countOrderedSliceChapters(
  orderedSlice: readonly Person[],
  sortYears: ReadonlyMap<string, number>
): number {
  if (orderedSlice.length === 0) {
    return 1;
  }
  const bucketCounts: number[] = [];
  let prevCentury: number | null = null;
  for (const person of orderedSlice) {
    const y = sortYears.get(person.id) ?? 9999;
    const century = y < 9999 ? Math.floor(y / 100) * 100 : 9900;
    if (prevCentury === century && bucketCounts.length > 0) {
      const lastIdx = bucketCounts.length - 1;
      bucketCounts[lastIdx] = (bucketCounts[lastIdx] ?? 0) + 1;
    } else {
      bucketCounts.push(1);
      prevCentury = century;
    }
  }
  if (bucketCounts.length > 1 && (bucketCounts[0] ?? 0) < 3) {
    const head = bucketCounts.shift() ?? 0;
    bucketCounts[0] = (bucketCounts[0] ?? 0) + head;
  }
  if (bucketCounts.length > 1 && (bucketCounts[bucketCounts.length - 1] ?? 0) < 3) {
    const tail = bucketCounts.pop() ?? 0;
    const prevIdx = bucketCounts.length - 1;
    bucketCounts[prevIdx] = (bucketCounts[prevIdx] ?? 0) + tail;
  }
  return Math.max(1, bucketCounts.length);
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
const INLINE_ENTITY_CODE_RE = /`(?:per|src|evt|pla|med)_[a-z0-9_]+`/gi;
const INLINE_MARKDOWN_LINK_RE = /!?\[([^\]]*)\]\([^)]+\)/g;
const MARKDOWN_SUBHEAD_RE = /(?:^|\n)[ \t]*#{2,6}[ \t]+/g;

function measureCleanNarrativeProse(bodyMd: string): {
  readonly cleanProseChars: number;
  readonly subheadCount: number;
} {
  if (!bodyMd) {
    return { cleanProseChars: 0, subheadCount: 0 };
  }
  let subheadCount = 0;
  for (const _match of bodyMd.matchAll(MARKDOWN_SUBHEAD_RE)) {
    subheadCount += 1;
  }
  const cleanProseChars = bodyMd
    .replaceAll(INLINE_CITATION_TOKEN_RE, '')
    .replaceAll(INLINE_ENTITY_CODE_RE, '')
    .replaceAll(INLINE_MARKDOWN_LINK_RE, '$1')
    .trim().length;
  return { cleanProseChars, subheadCount };
}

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
    const evAncestors =
      event.place_ancestors ?? (event.place_id ? bundle.place_ancestors?.[event.place_id] : undefined) ?? [];
    for (const ancestorId of evAncestors) {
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

function buildVolumeMetricsContext(
  bundle: ArchiveBundle,
  mediaBytesByFile?: Readonly<Record<string, number>>
): VolumeMetricsContext {
  const validSourceIds = new Set<string>();
  const sourceCharsById = new Map<string, number>();
  for (const source of bundle.sources) {
    validSourceIds.add(source.id);
    const charLen =
      source.citation.trim().length +
      (source.author?.trim().length ?? 0) +
      (source.publisher?.trim().length ?? 0) +
      (source.repository?.trim().length ?? 0);
    sourceCharsById.set(source.id, charLen);
  }

  const validPlaceIds = new Set(bundle.places.map((p) => p.id));
  const mediaById = new Map((bundle.media ?? []).map((m) => [m.id, m]));

  const cleanProseCharsByPerson = new Map<string, number>();
  const subheadCountsByPerson = new Map<string, number>();
  const eventCountsByPerson = new Map<string, number>();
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
      eventCountsByPerson.set(pid, (eventCountsByPerson.get(pid) ?? 0) + 1);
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
        const evAncestors = event.place_ancestors ?? bundle.place_ancestors?.[event.place_id] ?? [];
        for (const anc of evAncestors) {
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
      const measured = measureCleanNarrativeProse(body);
      cleanProseCharsByPerson.set(
        narrative.subject_person_id,
        (cleanProseCharsByPerson.get(narrative.subject_person_id) ?? 0) + measured.cleanProseChars
      );
      subheadCountsByPerson.set(
        narrative.subject_person_id,
        (subheadCountsByPerson.get(narrative.subject_person_id) ?? 0) + measured.subheadCount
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

  const imageBytesByFile = new Map<string, number>();
  const recordImageFile = (rawFile: string | null | undefined, outSet: Set<string>): void => {
    const trimmed = rawFile?.trim() ?? '';
    if (!trimmed || !isRenderableImageUri(trimmed)) {
      return;
    }
    outSet.add(trimmed);
    if (!imageBytesByFile.has(trimmed)) {
      imageBytesByFile.set(trimmed, estimateRenderableImageBytes(trimmed, mediaBytesByFile));
    }
  };

  const byPerson = new Map<string, PersonMetrics>();
  for (const person of bundle.people) {
    const cleanProseChars = cleanProseCharsByPerson.get(person.id) ?? 0;
    const subheadCount = subheadCountsByPerson.get(person.id) ?? 0;
    const eventCount = person.event_count ?? eventCountsByPerson.get(person.id) ?? 0;
    const allPersonMediaIds = mediaByPerson.get(person.id) ?? new Set<string>();
    const proofMediaIds = new Set<string>();
    const exhibitionMediaIds = new Set<string>();
    const renderableImageFiles = new Set<string>();
    let skippedPrimaryCameo = false;

    if (person.portrait_url) {
      recordImageFile(person.portrait_url, renderableImageFiles);
    }

    for (const mid of allPersonMediaIds) {
      const item = mediaById.get(mid);
      if (!item || !isRenderableImageUri(item.file)) {
        continue;
      }
      recordImageFile(item.file, renderableImageFiles);
      if (item.kind === 'record_scan' || item.kind === 'document_scan' || item.kind === 'headstone') {
        proofMediaIds.add(mid);
        continue;
      }
      if (item.kind === 'portrait' && !skippedPrimaryCameo) {
        skippedPrimaryCameo = true;
        proofMediaIds.add(mid);
        continue;
      }
      exhibitionMediaIds.add(mid);
    }

    const personExhibitionChunks = exhibitionMediaIds.size > 0 ? Math.ceil(exhibitionMediaIds.size / 2) : 0;

    byPerson.set(person.id, {
      cleanProseChars,
      subheadCount,
      eventCount,
      citedSourceIds: sourcesByPerson.get(person.id) ?? new Set<string>(),
      placeIds: placesByPerson.get(person.id) ?? new Set<string>(),
      mediaIds: allPersonMediaIds,
      proofMediaIds,
      exhibitionMediaIds,
      renderableImageFiles,
      personExhibitionChunks,
    });
  }

  return { byPerson, sourceCharsById, imageBytesByFile };
}

interface SliceEstimate {
  readonly estimatedPages: number;
  readonly citedSourcesCount: number;
  readonly mediaCount: number;
  readonly estimatedMediaBytes: number;
}

function estimateSlicePages(
  people: readonly Person[],
  chapterCount: number,
  metricsCtx: VolumeMetricsContext,
  density: TrimDensityProfile
): SliceEstimate {
  if (people.length === 0) {
    return { estimatedPages: 0, citedSourcesCount: 0, mediaCount: 0, estimatedMediaBytes: 0 };
  }

  let cleanProseSum = 0;
  let subheadSum = 0;
  let eventSum = 0;
  let proseFreeEventOverflowSum = 0;
  let exhibitionChunkSum = 0;
  const uniqueSources = new Set<string>();
  const uniquePlaces = new Set<string>();
  const uniqueMedia = new Set<string>();
  const uniqueProofMedia = new Set<string>();
  const uniqueExhibitionMedia = new Set<string>();
  const uniqueRenderableFiles = new Set<string>();

  for (const person of people) {
    const m = metricsCtx.byPerson.get(person.id);
    if (!m) {
      const rawEv = person.event_count ?? 0;
      eventSum += rawEv;
      if (rawEv > 7) {
        proseFreeEventOverflowSum += 0.85 + (rawEv - 7) * 0.08;
      }
      continue;
    }
    cleanProseSum += m.cleanProseChars;
    subheadSum += m.subheadCount;
    eventSum += m.eventCount;
    if (m.cleanProseChars === 0 && m.eventCount > 7) {
      proseFreeEventOverflowSum += 0.85 + (m.eventCount - 7) * 0.08;
    }
    exhibitionChunkSum += m.personExhibitionChunks;
    for (const sid of m.citedSourceIds) {
      uniqueSources.add(sid);
    }
    for (const plId of m.placeIds) {
      uniquePlaces.add(plId);
    }
    for (const mid of m.mediaIds) {
      uniqueMedia.add(mid);
    }
    for (const mid of m.proofMediaIds) {
      uniqueProofMedia.add(mid);
    }
    for (const mid of m.exhibitionMediaIds) {
      uniqueExhibitionMedia.add(mid);
    }
    for (const file of m.renderableImageFiles) {
      uniqueRenderableFiles.add(file);
    }
  }

  let estimatedMediaBytes = 0;
  for (const file of uniqueRenderableFiles) {
    estimatedMediaBytes += metricsCtx.imageBytesByFile.get(file) ?? estimateRenderableImageBytes(file);
  }

  let citedSourceChars = 0;
  for (const sid of uniqueSources) {
    citedSourceChars += metricsCtx.sourceCharsById.get(sid) ?? 0;
  }

  const personCount = people.length;
  const fixedStructuralOverhead = 11 + chapterCount * 1.5;
  const bioQuartoPages =
    1.28 * personCount +
    cleanProseSum / 2850 +
    subheadSum * 0.06 +
    eventSum * 0.055 +
    proseFreeEventOverflowSum +
    Math.min(uniqueProofMedia.size, personCount * 2.4) * 0.05;

  const effectiveExhibitionItems = 0.5 * uniqueExhibitionMedia.size + 0.5 * exhibitionChunkSum;
  const fallbackProofGalleryPages =
    uniqueExhibitionMedia.size < 8
      ? Math.min(8, uniqueProofMedia.size) * 0.62
      : uniqueExhibitionMedia.size < 20
        ? Math.min(4, uniqueProofMedia.size) * 0.3
        : 0;
  const photoPlateQuartoPages = effectiveExhibitionItems * 0.49 + fallbackProofGalleryPages;

  const gazetteerQuartoPages = uniquePlaces.size * 0.18;
  const endnoteQuartoPages = uniqueSources.size * 0.025 + citedSourceChars / 4200;
  const indexQuartoPages = Math.max(2, (personCount + uniquePlaces.size) * 0.026);

  const rawPages = Math.round(
    (fixedStructuralOverhead +
      bioQuartoPages * density.bioMultiplier +
      photoPlateQuartoPages * density.photoPlateMultiplier +
      gazetteerQuartoPages * density.gazetteerMultiplier +
      endnoteQuartoPages * density.endnoteMultiplier +
      indexQuartoPages * density.indexMultiplier) *
      density.safetyFactor
  );
  const estimatedPages = rawPages % 2 === 0 ? rawPages : rawPages + 1;
  return {
    estimatedPages,
    citedSourcesCount: uniqueSources.size,
    mediaCount: uniqueMedia.size,
    estimatedMediaBytes,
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

interface CachedVolumeMetricsEntry {
  readonly peopleRef: unknown;
  readonly peopleLen: number;
  readonly eventsRef: unknown;
  readonly eventsLen: number;
  readonly placesRef: unknown;
  readonly placesLen: number;
  readonly sourcesRef: unknown;
  readonly sourcesLen: number;
  readonly mediaRef: unknown;
  readonly mediaLen: number;
  readonly narrativesRef: unknown;
  readonly narrativesLen: number;
  readonly mediaBytesRef: unknown;
  readonly ctx: VolumeMetricsContext;
}

const volumeMetricsContextCache = new WeakMap<ArchiveBundle, CachedVolumeMetricsEntry>();

function getOrBuildVolumeMetricsContext(
  bundle: ArchiveBundle,
  mediaBytesByFile?: Readonly<Record<string, number>>
): VolumeMetricsContext {
  const cached = volumeMetricsContextCache.get(bundle);
  if (
    cached &&
    cached.peopleRef === bundle.people &&
    cached.peopleLen === bundle.people.length &&
    cached.eventsRef === bundle.events &&
    cached.eventsLen === bundle.events.length &&
    cached.placesRef === bundle.places &&
    cached.placesLen === bundle.places.length &&
    cached.sourcesRef === bundle.sources &&
    cached.sourcesLen === bundle.sources.length &&
    cached.mediaRef === bundle.media &&
    cached.mediaLen === (bundle.media?.length ?? 0) &&
    cached.narrativesRef === bundle.narratives &&
    cached.narrativesLen === (bundle.narratives?.length ?? 0) &&
    cached.mediaBytesRef === mediaBytesByFile
  ) {
    return cached.ctx;
  }
  const ctx = buildVolumeMetricsContext(bundle, mediaBytesByFile);
  volumeMetricsContextCache.set(bundle, {
    peopleRef: bundle.people,
    peopleLen: bundle.people.length,
    eventsRef: bundle.events,
    eventsLen: bundle.events.length,
    placesRef: bundle.places,
    placesLen: bundle.places.length,
    sourcesRef: bundle.sources,
    sourcesLen: bundle.sources.length,
    mediaRef: bundle.media,
    mediaLen: bundle.media?.length ?? 0,
    narrativesRef: bundle.narratives,
    narrativesLen: bundle.narratives?.length ?? 0,
    mediaBytesRef: mediaBytesByFile,
    ctx,
  });
  return ctx;
}

function buildChronologicalChaptersFromOrdered(
  sorted: readonly Person[],
  sortYears: ReadonlyMap<string, number>
): ChronologicalChapterSlice[] {
  if (sorted.length === 0) {
    return [];
  }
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
      prev.people.push(...tail.people);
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

function buildVolumeSegmentsFromOrdered(
  orderedPeople: readonly Person[],
  sortYears: ReadonlyMap<string, number>
): BookVolumeSegmentSummary[] {
  const chapters = buildChronologicalChaptersFromOrdered(orderedPeople, sortYears);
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

  const maxVolumeMediaBytes = Math.max(1024, params.maxVolumeMediaBytes ?? MAX_VOLUME_MEDIA_BYTES);
  const targetVolumeMediaBytes = Math.min(
    maxVolumeMediaBytes,
    Math.max(1024, params.targetVolumeMediaBytes ?? TARGET_VOLUME_MEDIA_BYTES)
  );

  const { sorted: orderedPeople, sortYears } = sortPeopleOldestToYoungest(
    eligiblePeople,
    params.bundle.kinship,
    params.bundle.events
  );
  const metricsCtx = getOrBuildVolumeMetricsContext(params.bundle, params.mediaBytesByFile);
  const fullChapterCount = Math.max(1, countOrderedSliceChapters(orderedPeople, sortYears));
  const fullEstimate = estimateSlicePages(orderedPeople, fullChapterCount, metricsCtx, density);
  const mediaOverflowActive = fullEstimate.estimatedMediaBytes > maxVolumeMediaBytes;

  if ((fullEstimate.estimatedPages <= maxVolumePages && !mediaOverflowActive) || orderedPeople.length <= 1) {
    const segments = buildVolumeSegmentsFromOrdered(orderedPeople, sortYears);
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
    const m = metricsCtx.byPerson.get(p.id);
    if (!m) {
      return 2 * density.bioMultiplier;
    }
    let personSrcChars = 0;
    for (const sid of m.citedSourceIds) {
      personSrcChars += metricsCtx.sourceCharsById.get(sid) ?? 0;
    }
    const personBioQuarto =
      1.28 +
      m.cleanProseChars / 2850 +
      m.subheadCount * 0.06 +
      m.eventCount * 0.055 +
      Math.min(m.proofMediaIds.size, 2.4) * 0.05;
    const personPlateQuarto = (0.5 * m.exhibitionMediaIds.size + 0.5 * m.personExhibitionChunks) * 0.49;
    const personEndnoteQuarto = m.citedSourceIds.size * 0.025 + personSrcChars / 4200;
    const personGazetteerQuarto = m.placeIds.size * 0.14;
    const personIndexQuarto = (1 + m.placeIds.size) * 0.026;
    let personMediaBytes = 0;
    if (mediaOverflowActive) {
      for (const file of m.renderableImageFiles) {
        personMediaBytes += metricsCtx.imageBytesByFile.get(file) ?? 0;
      }
    }
    const mediaWeightEquiv = mediaOverflowActive
      ? (personMediaBytes / targetVolumeMediaBytes) * targetVolumePages * 0.75
      : 0;
    return (
      personBioQuarto * density.bioMultiplier +
      personPlateQuarto * density.photoPlateMultiplier +
      personEndnoteQuarto * density.endnoteMultiplier +
      personGazetteerQuarto * density.gazetteerMultiplier +
      personIndexQuarto * density.indexMultiplier +
      mediaWeightEquiv
    );
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const rangeEstimateCache = new Map<number, number>();
  const rangeStride = orderedPeople.length + 1;
  const estimateOrderedRangePages = (startIdx: number, endIdx: number): number => {
    const cacheKey = startIdx * rangeStride + endIdx;
    const cached = rangeEstimateCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const slice = orderedPeople.slice(startIdx, endIdx);
    const chCount = countOrderedSliceChapters(slice, sortYears);
    const est = estimateSlicePages(slice, chCount, metricsCtx, density);
    const pages = !mediaOverflowActive
      ? est.estimatedPages
      : Math.max(
          est.estimatedPages,
          Math.round((est.estimatedMediaBytes / maxVolumeMediaBytes) * maxVolumePages)
        );
    rangeEstimateCache.set(cacheKey, pages);
    return pages;
  };

  const pageBasedVolumes = Math.ceil(
    (fullEstimate.estimatedPages - 14) / Math.max(12, targetVolumePages - 18)
  );
  const mediaBasedVolumes = mediaOverflowActive
    ? Math.ceil(fullEstimate.estimatedMediaBytes / targetVolumeMediaBytes)
    : 1;
  let volumeCount = Math.min(orderedPeople.length, Math.max(2, pageBasedVolumes, mediaBasedVolumes));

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
        const leftEst = estimateOrderedRangePages(leftStart, mid);
        const rightEst = estimateOrderedRangePages(mid, rightEnd);
        const curPeak = Math.max(leftEst, rightEst);
        const curDiff = Math.abs(leftEst - rightEst);

        if (leftEst - rightEst > 18 && leftLen > 1) {
          const candLeft = estimateOrderedRangePages(leftStart, mid - 1);
          const candRight = estimateOrderedRangePages(mid - 1, rightEnd);
          const candPeak = Math.max(candLeft, candRight);
          const candDiff = Math.abs(candLeft - candRight);
          if (candPeak < curPeak || (candPeak <= maxVolumePages && candDiff + 2 < curDiff)) {
            cuts[i + 1] = mid - 1;
            moved = true;
          }
        } else if (rightEst - leftEst > 18 && rightLen > 1) {
          const candLeft = estimateOrderedRangePages(leftStart, mid + 1);
          const candRight = estimateOrderedRangePages(mid + 1, rightEnd);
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
        const addLeft = estimateOrderedRangePages(leftStart, cutIdx + 1);
        const shrinkRight = estimateOrderedRangePages(cutIdx + 1, rightEnd);
        if (addLeft <= maxVolumePages) {
          moveRightOptionPeak = Math.max(addLeft, shrinkRight);
        }
      }

      let moveLeftOptionPeak = Number.POSITIVE_INFINITY;
      if (leftLen > 1) {
        const shrinkLeft = estimateOrderedRangePages(leftStart, cutIdx - 1);
        const addRight = estimateOrderedRangePages(cutIdx - 1, rightEnd);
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

    let hasSplittableOverflow = false;
    for (let i = 0; i < volumeCount; i++) {
      const sliceStart = cuts[i] ?? 0;
      const sliceEnd = cuts[i + 1] ?? orderedPeople.length;
      if (sliceEnd - sliceStart <= 1) {
        continue;
      }
      if (estimateOrderedRangePages(sliceStart, sliceEnd) > maxVolumePages) {
        hasSplittableOverflow = true;
        break;
      }
    }

    finalCuts = cuts;
    if (!hasSplittableOverflow || volumeCount >= orderedPeople.length || attempt === maxAttempts - 1) {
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
    const segments = buildVolumeSegmentsFromOrdered(slicePeople, sortYears);
    const est = estimateSlicePages(slicePeople, Math.max(1, segments.length), metricsCtx, density);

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
