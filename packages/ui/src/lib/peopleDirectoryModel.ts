import type {
  ArchiveBundle,
  BranchConfig,
  KinloomSiteConfig,
  Person,
  Place,
  ResidenceSpan,
} from '@kinloom/core';
import { fastLocaleCompare, resolveDefaultBranchId } from '@kinloom/core';
import { formatGenerationNumeral } from './generationNumeral.js';
import { isRedactedLivingPlaceholder } from './redactedLiving.js';
import { inferGenerations } from './tree/generationInference.js';
import { isGenericFamilyName } from './vocabulary.js';

const EMPTY_STRING_LIST: readonly string[] = [];

export type PeopleDirectoryView = 'generation' | 'az';

export const DIRECTORY_JUMP_STRIP_THRESHOLD = 25;
export const DIRECTORY_SECTION_CAP_TRIGGER = 24;
export const DIRECTORY_SECTION_INITIAL_VISIBLE = 18;
export const LIVING_AUTO_COLLAPSE_THRESHOLD = 12;
export const FRONTISPIECE_MAX_LINKS = 4;
export const PHOTO_FILTER_SATURATION_RATIO = 0.85;

export interface GenerationDirectorySection {
  readonly kind: 'generation';
  readonly generationIndex: number;
  readonly id: string;
  readonly heading: string;
  readonly shortLabel: string;
  readonly subtitle: string;
  readonly snapshotYear: number | null;
  readonly people: readonly Person[];
}

export interface AlphabeticalDirectorySection {
  readonly kind: 'az';
  readonly letter: string;
  readonly id: string;
  readonly heading: string;
  readonly shortLabel: string;
  readonly snapshotYear: null;
  readonly people: readonly Person[];
}

export type DirectorySection = GenerationDirectorySection | AlphabeticalDirectorySection;

export interface DirectoryJumpItem {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly isLiving?: boolean;
}

export interface PeopleDirectoryFilterState {
  readonly view: PeopleDirectoryView;
  readonly branch: string;
  readonly onlyWithPhotos: boolean;
  readonly query: string;
}

export interface PeopleDirectoryIndexedPerson {
  readonly person: Person;
  readonly branchId: string;
  readonly hasPhoto: boolean;
  readonly alphabetBucket: string;
  readonly genIndex: number;
  readonly searchFullName: string;
  readonly searchSurname: string;
  readonly searchAltNames: readonly string[];
  readonly searchPlaceFullName: string;
}

export interface PeopleDirectoryArchiveBase {
  readonly publicPeople: readonly Person[];
  readonly indexedPeople: readonly PeopleDirectoryIndexedPerson[];
  readonly defaultBranchId: string;
  readonly branchCounts: Readonly<Record<string, number>>;
  readonly branchWithPhotosCounts: Readonly<Record<string, number>>;
  readonly populatedBranches: readonly BranchConfig[];
  readonly storyHooks: ReadonlyMap<string, string>;
  readonly genByPersonId: ReadonlyMap<string, number>;
}

export interface PeopleDirectoryModel {
  readonly publicPeople: readonly Person[];
  readonly populatedBranches: readonly BranchConfig[];
  readonly branchCounts: Readonly<Record<string, number>>;
  readonly withPhotosCount: number;
  readonly isPhotoFilterSaturated: boolean;
  readonly activeFilterCount: number;
  readonly filteredPeople: readonly Person[];
  readonly sections: readonly DirectorySection[];
  readonly livingPeople: readonly Person[];
  readonly showJumpStrip: boolean;
  readonly autoCollapseLiving: boolean;
  readonly jumpItems: readonly DirectoryJumpItem[];
  readonly storyHooks: ReadonlyMap<string, string>;
}

export interface ArchiveFrontispieceLink {
  readonly label: string;
  readonly to: string;
}

export interface ArchiveFrontispieceConfig {
  readonly kicker?: string | undefined;
  readonly headline?: string | undefined;
  readonly intro: string;
  readonly image?: string | undefined;
  readonly imageAlt?: string | undefined;
  readonly imageCaption?: string | undefined;
  readonly featuredLinks?: readonly ArchiveFrontispieceLink[] | undefined;
}

export interface ResolvedArchiveFrontispiece {
  readonly kicker: string | null;
  readonly headline: string;
  readonly intro: string;
  readonly metadataLine: string | null;
  readonly image: string | null;
  readonly imageAlt: string;
  readonly imageCaption: string | null;
  readonly featuredLinks: readonly ArchiveFrontispieceLink[];
  readonly isEditorialFrontispiece: boolean;
}

const DEFAULT_ARCHIVE_DESCRIPTION =
  'Original sources, historical places, and documented lineage woven into one archive.';

export function formatNonBreakingCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count}\u00A0${count === 1 ? singular : plural}`;
}

export function isRedactedLivingPerson(person: Person): boolean {
  return isRedactedLivingPlaceholder(person);
}

export function hasPersonPhotoOrMedia(person: Person): boolean {
  return (person.media_count || 0) > 0 || Boolean(person.portrait_url);
}

export function countActiveDirectoryFilters(
  filter: Pick<PeopleDirectoryFilterState, 'query' | 'branch' | 'onlyWithPhotos'>
): number {
  return (
    (filter.query.trim().length > 0 ? 1 : 0) +
    (filter.branch !== 'all' ? 1 : 0) +
    (filter.onlyWithPhotos ? 1 : 0)
  );
}

export function isPhotoFilterSaturated(withPhotosCount: number, totalCount: number): boolean {
  return totalCount > 0 && withPhotosCount / totalCount >= PHOTO_FILTER_SATURATION_RATIO;
}

const STORY_EVENT_CATEGORY_RANK: Readonly<Record<string, number>> = {
  migration: 0,
  homestead: 0,
  career: 0,
  occupation: 0,
  military: 0,
  public_office: 0,
  service: 0,
  life_milestone: 2,
  vital: 2,
  birth: 2,
  death: 2,
  burial: 2,
};

const STORY_PARTICIPANT_ROLES = new Set(['principal', 'spouse', 'subject']);

function rankStoryEventCategory(category: string | null | undefined): number {
  const normalized = category?.trim().toLowerCase() ?? '';
  if (!normalized) {
    return 2;
  }
  return STORY_EVENT_CATEGORY_RANK[normalized] ?? 1;
}

const ABBREVIATION_BEFORE_PERIOD_RE =
  /(?:\b(?:Jr|Sr|Dr|Mr|Mrs|Ms|St|Capt|Maj|Gen|Rev|Col|Lt|Hon|Gov|Sen|Pres|No|Vol|p|pp)|[A-Z]\.[A-Z])$/i;

const WHITESPACE_NORMALIZE_RE = /\s{2}|[^\S ]/;

function cleanStoryHookText(raw: string, options?: { readonly firstSentenceOnly?: boolean }): string {
  const withoutFootnotes = raw.includes('[^') ? raw.replace(/\[\^[^\]]+\]/g, '') : raw;
  const trimmed = withoutFootnotes.trim();
  if (!trimmed) {
    return '';
  }
  const stripped = WHITESPACE_NORMALIZE_RE.test(trimmed) ? trimmed.replace(/\s+/g, ' ') : trimmed;
  if (!options?.firstSentenceOnly) {
    return stripped;
  }
  let searchFrom = 20;
  while (searchFrom < stripped.length) {
    const idx = stripped.indexOf('. ', searchFrom);
    if (idx === -1) {
      break;
    }
    const prefix = stripped.slice(0, idx);
    if (!ABBREVIATION_BEFORE_PERIOD_RE.test(prefix)) {
      return stripped.slice(0, idx + 1);
    }
    searchFrom = idx + 2;
  }
  return stripped;
}

function stripLeadingPersonName(hook: string, fullName: string): string {
  const name = fullName.trim();
  if (!name || !hook.startsWith(`${name} `)) {
    return hook;
  }
  const rest = hook.slice(name.length + 1).trim();
  if (rest.length < 12) {
    return hook;
  }
  const firstCode = rest.charCodeAt(0);
  if (firstCode < 97 || firstCode > 122) {
    return hook;
  }
  return `${String.fromCharCode(firstCode - 32)}${rest.slice(1)}`;
}

function compareResidenceSpans(a: ResidenceSpan, b: ResidenceSpan): number {
  const aStart = a.start_year ?? a.time_min;
  const bStart = b.start_year ?? b.time_min;
  if (aStart !== bStart) {
    return aStart - bStart;
  }
  return fastLocaleCompare(a.id, b.id);
}

function buildResidenceJourneyHook(
  spans: readonly ResidenceSpan[],
  placesById: ReadonlyMap<string, Place>
): string | null {
  const ordered = spans.length > 1 ? spans.toSorted(compareResidenceSpans) : spans;
  const distinctPlaces = new Set<string>();
  for (const span of ordered) {
    const placeName = placesById.get(span.place_id)?.name.trim();
    if (placeName) {
      distinctPlaces.add(placeName);
      if (distinctPlaces.size === 3) {
        break;
      }
    }
  }
  if (distinctPlaces.size < 2) {
    return null;
  }
  return [...distinctPlaces].join(' → ');
}

export function buildPersonStoryHookMap(
  bundle: ArchiveBundle | null,
  placesById: ReadonlyMap<string, Place>
): ReadonlyMap<string, string> {
  const hooks = new Map<string, string>();
  if (!bundle) return hooks;

  // Never derive narrative, event, or residence hooks for living people.
  const eligiblePeople: Person[] = [];
  const slotById = new Map<string, number>();
  for (const person of bundle.people) {
    if (!person.is_living && !isRedactedLivingPerson(person)) {
      slotById.set(person.id, eligiblePeople.length);
      eligiblePeople.push(person);
    }
  }
  const count = eligiblePeople.length;
  if (count === 0) return hooks;

  const resolved = new Uint8Array(count);
  let unresolved = count;
  const commit = (slot: number, text: string): void => {
    const person = eligiblePeople[slot] as Person;
    hooks.set(person.id, stripLeadingPersonName(text, person.full_name));
    resolved[slot] = 1;
    unresolved -= 1;
  };

  if (bundle.narratives?.length) {
    const bestBio = new Int8Array(count).fill(2);
    const bestId: (string | undefined)[] = new Array(count);
    const bestText: (string | undefined)[] = new Array(count);
    for (const narrative of bundle.narratives) {
      const slot = narrative.subject_person_id ? slotById.get(narrative.subject_person_id) : undefined;
      if (slot === undefined || !narrative.summary) continue;
      const bio = narrative.kind === 'biography' ? 0 : 1;
      const prevBio = bestBio[slot] as number;
      if (
        bio > prevBio ||
        (bio === prevBio && fastLocaleCompare(narrative.id, bestId[slot] as string) >= 0)
      ) {
        continue;
      }
      const cleaned = cleanStoryHookText(narrative.summary, { firstSentenceOnly: true });
      if (cleaned) {
        bestBio[slot] = bio;
        bestId[slot] = narrative.id;
        bestText[slot] = cleaned;
      }
    }
    for (let s = 0; s < count; s += 1) {
      const text = bestText[s];
      if (text !== undefined) commit(s, text);
    }
    if (unresolved === 0) return hooks;
  }

  const events = bundle.events;
  const bestRank = new Int8Array(count).fill(127);
  const bestYear = new Float64Array(count);
  const bestEvIdx = new Int32Array(count).fill(-1);
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || (ev.scope !== 'personal' && ev.scope !== 'family') || !ev.title) continue;
    let rank = -1;
    let year = Number.POSITIVE_INFINITY;
    let valid = false;
    for (const pt of ev.participants) {
      if (!STORY_PARTICIPANT_ROLES.has(pt.role)) continue;
      const slot = slotById.get(pt.person_id);
      if (slot === undefined || resolved[slot]) continue;
      if (rank === -1) {
        rank = rankStoryEventCategory(ev.category);
        year = ev.year ?? Number.POSITIVE_INFINITY;
      }
      const prevRank = bestRank[slot] as number;
      if (
        prevRank !== 127 &&
        (rank > prevRank ||
          (rank === prevRank &&
            (year > (bestYear[slot] as number) ||
              (year === (bestYear[slot] as number) &&
                fastLocaleCompare(ev.id, (events[bestEvIdx[slot] as number] as { id: string }).id) >= 0))))
      ) {
        continue;
      }
      if (!valid) {
        if (ev.title.includes('[^') ? !cleanStoryHookText(ev.title) : !ev.title.trim()) break;
        valid = true;
      }
      bestRank[slot] = rank;
      bestYear[slot] = year;
      bestEvIdx[slot] = i;
    }
  }
  for (let s = 0; s < count; s += 1) {
    const evIdx = bestEvIdx[s] as number;
    if (evIdx !== -1) {
      const cleaned = cleanStoryHookText((events[evIdx] as { title: string }).title);
      if (cleaned) commit(s, cleaned);
    }
  }
  if (unresolved === 0) return hooks;

  const spansBySlot: (ResidenceSpan[] | undefined)[] = new Array(count);
  for (const span of bundle.residence_spans) {
    const slot = slotById.get(span.person_id);
    if (slot === undefined || resolved[slot]) continue;
    (spansBySlot[slot] ??= []).push(span);
  }
  for (let s = 0; s < count; s += 1) {
    const spans = spansBySlot[s];
    if (!spans) continue;
    const hook = buildResidenceJourneyHook(spans, placesById);
    if (hook) hooks.set((eligiblePeople[s] as Person).id, hook);
  }
  return hooks;
}

export function buildDirectoryJumpTargetId(sectionId: string): string {
  return `dir-sec-${sectionId}`;
}

export function compareByBirthThenName(a: Person, b: Person): number {
  if (a.birth_year === null && b.birth_year === null) {
    return fastLocaleCompare(a.full_name, b.full_name);
  }
  if (a.birth_year === null) {
    return 1;
  }
  if (b.birth_year === null) {
    return -1;
  }
  return a.birth_year - b.birth_year || fastLocaleCompare(a.full_name, b.full_name);
}

export function extractSurnameSortKey(person: Person): string {
  const explicitSurname = person.surname.trim();
  if (explicitSurname) return explicitSurname;
  const full = person.full_name.trim();
  const match = /\S+$/.exec(full);
  return match ? match[0] : '';
}

function extractAlphabetBucketFromKey(key: string): string {
  if (!key) return '#';
  const c = key.charCodeAt(0);
  if (c >= 65 && c <= 90) return key[0] as string;
  if (c >= 97 && c <= 122) return String.fromCharCode(c - 32);
  if (c < 128) return '#';
  const initial =
    key
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toUpperCase()[0] ?? '';
  return /^[A-Z]$/.test(initial) ? initial : '#';
}

export function extractAlphabetBucket(person: Person): string {
  return extractAlphabetBucketFromKey(extractSurnameSortKey(person));
}

export function compareBySurnameThenGiven(a: Person, b: Person): number {
  const surnameDiff = fastLocaleCompare(extractSurnameSortKey(a), extractSurnameSortKey(b));
  if (surnameDiff !== 0) {
    return surnameDiff;
  }
  const givenDiff = fastLocaleCompare(a.given_name.trim(), b.given_name.trim());
  if (givenDiff !== 0) {
    return givenDiff;
  }
  return compareByBirthThenName(a, b);
}

export function computeDirectoryBranchCounts(
  publicPeople: readonly Person[],
  defaultBranchId: string
): Record<string, number> {
  const counts: Record<string, number> = { all: publicPeople.length };
  for (const person of publicPeople) {
    const branchId = person.branch || defaultBranchId;
    counts[branchId] = (counts[branchId] || 0) + 1;
  }
  return counts;
}

function matchesIndexedSearchQuery(entry: PeopleDirectoryIndexedPerson, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  if (entry.searchFullName.includes(normalizedQuery)) {
    return true;
  }
  if (entry.searchSurname.includes(normalizedQuery)) {
    return true;
  }
  for (const alt of entry.searchAltNames) {
    if (alt.includes(normalizedQuery)) {
      return true;
    }
  }
  return entry.searchPlaceFullName.includes(normalizedQuery);
}

/**
 * Precomputes archive-invariant directory metadata and story hooks once per archive change.
 * Living-person privacy-filter state: accepts a raw or pre-filtered `ArchiveBundle`, excludes
 * redacted living placeholders from `publicPeople` via `isRedactedLivingPerson`, and excludes both
 * `person.is_living` and redacted living placeholders from `storyHooks` via `buildPersonStoryHookMap`.
 */
function computeDirectoryGenerations(bundle: ArchiveBundle | null): ReadonlyMap<string, number> {
  if (!bundle || bundle.people.length === 0) {
    return new Map<string, number>();
  }
  return inferGenerations(bundle.people, bundle.kinship);
}

function formatGenerationYearRange(people: readonly Person[]): {
  subtitle: string;
  snapshotYear: number | null;
} {
  const years: number[] = [];
  for (const p of people) {
    if (p.birth_year !== null) {
      years.push(p.birth_year);
    }
  }
  if (years.length === 0) {
    return { subtitle: '', snapshotYear: null };
  }
  years.sort((a, b) => a - b);
  const minYear = years[0] as number;
  const maxYear = years[years.length - 1] as number;
  const medianYear = years[Math.floor(years.length / 2)] as number;
  const snapshotYear = Math.max(1600, Math.min(1995, medianYear));
  const subtitle = minYear === maxYear ? String(minYear) : `${minYear}-${maxYear}`;
  return { subtitle, snapshotYear };
}

export function buildPeopleDirectoryArchiveBase(params: {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly placesById: ReadonlyMap<string, Place>;
}): PeopleDirectoryArchiveBase {
  const { bundle, siteConfig, placesById } = params;
  const keyedPublic: { person: Person; surnameKey: string; givenKey: string }[] = [];
  if (bundle) {
    for (const person of bundle.people) {
      if (!isRedactedLivingPerson(person)) {
        keyedPublic.push({
          person,
          surnameKey: extractSurnameSortKey(person),
          givenKey: person.given_name.trim(),
        });
      }
    }
    keyedPublic.sort(
      (a, b) =>
        fastLocaleCompare(a.surnameKey, b.surnameKey) ||
        fastLocaleCompare(a.givenKey, b.givenKey) ||
        compareByBirthThenName(a.person, b.person)
    );
  }
  const defaultBranchId = resolveDefaultBranchId(siteConfig);
  const genByPersonId = computeDirectoryGenerations(bundle);
  let cachedStoryHooks: ReadonlyMap<string, string> | undefined;
  const getStoryHooks = (): ReadonlyMap<string, string> => {
    if (cachedStoryHooks === undefined) {
      cachedStoryHooks = buildPersonStoryHookMap(bundle, placesById);
    }
    return cachedStoryHooks;
  };

  const publicPeople: Person[] = new Array(keyedPublic.length);
  const branchCounts: Record<string, number> = { all: keyedPublic.length };
  const branchPhotoTallies: Record<string, number> = {};
  const indexedPeople: PeopleDirectoryIndexedPerson[] = new Array(keyedPublic.length);
  let totalWithPhotos = 0;

  for (let i = 0; i < keyedPublic.length; i += 1) {
    const entry = keyedPublic[i] as { person: Person; surnameKey: string; givenKey: string };
    const { person, surnameKey } = entry;
    publicPeople[i] = person;
    const branchId = person.branch || defaultBranchId;
    branchCounts[branchId] = (branchCounts[branchId] ?? 0) + 1;
    const hasPhoto = hasPersonPhotoOrMedia(person);
    if (hasPhoto) {
      totalWithPhotos += 1;
      branchPhotoTallies[branchId] = (branchPhotoTallies[branchId] ?? 0) + 1;
    }
    const placeFullName = person.primary_place_id
      ? (placesById.get(person.primary_place_id)?.full_name ?? '')
      : '';
    const altCount = person.alt_names.length;
    const searchAltNames =
      altCount === 0 ? EMPTY_STRING_LIST : person.alt_names.map((alt) => alt.toLowerCase());
    indexedPeople[i] = {
      person,
      branchId,
      hasPhoto,
      alphabetBucket: extractAlphabetBucketFromKey(surnameKey),
      genIndex: genByPersonId.get(person.id) ?? 0,
      searchFullName: person.full_name.toLowerCase(),
      searchSurname: person.surname.toLowerCase(),
      searchAltNames,
      searchPlaceFullName: placeFullName.toLowerCase(),
    };
  }

  const branchWithPhotosCounts: Record<string, number> = { all: totalWithPhotos, ...branchPhotoTallies };
  const populatedBranches = siteConfig.branches.filter((b) => (branchCounts[b.id] || 0) > 0);

  return {
    publicPeople,
    indexedPeople,
    defaultBranchId,
    branchCounts,
    branchWithPhotosCounts,
    populatedBranches,
    get storyHooks(): ReadonlyMap<string, string> {
      return getStoryHooks();
    },
    genByPersonId,
  };
}

/**
 * Builds the filtered, bucketed, and sorted People Directory view model.
 * Living-person privacy-filter state: inherits `publicPeople` (redacted living placeholders excluded)
 * and `storyHooks` (all living and redacted living people excluded) from `archiveBase` or
 * `buildPeopleDirectoryArchiveBase`.
 */
export function buildPeopleDirectoryModel(params: {
  readonly bundle: ArchiveBundle | null;
  readonly siteConfig: KinloomSiteConfig;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly filter: PeopleDirectoryFilterState;
  readonly archiveBase?: PeopleDirectoryArchiveBase | undefined;
}): PeopleDirectoryModel {
  const { bundle, siteConfig, placesById, filter, archiveBase } = params;
  const base = archiveBase ?? buildPeopleDirectoryArchiveBase({ bundle, siteConfig, placesById });
  const { publicPeople, indexedPeople, branchCounts, branchWithPhotosCounts, populatedBranches } = base;

  const activeBranch =
    filter.branch !== 'all' && populatedBranches.some((b) => b.id === filter.branch) ? filter.branch : 'all';

  const branchScopedCount = branchCounts[activeBranch] ?? 0;
  const withPhotosCount = branchWithPhotosCounts[activeBranch] ?? 0;
  const photoFilterSaturated = isPhotoFilterSaturated(withPhotosCount, branchScopedCount);
  const activeFilterCount = countActiveDirectoryFilters({
    query: filter.query,
    branch: activeBranch,
    onlyWithPhotos: filter.onlyWithPhotos,
  });
  const normalizedQuery = filter.query.trim().toLowerCase();
  const filteredPeople: Person[] = [];

  if (filter.view === 'az') {
    const byLetter = new Map<string, Person[]>();
    for (const entry of indexedPeople) {
      if (activeBranch !== 'all' && entry.branchId !== activeBranch) {
        continue;
      }
      if (filter.onlyWithPhotos && !entry.hasPhoto) {
        continue;
      }
      if (!matchesIndexedSearchQuery(entry, normalizedQuery)) {
        continue;
      }
      filteredPeople.push(entry.person);
      const list = byLetter.get(entry.alphabetBucket);
      if (list) {
        list.push(entry.person);
      } else {
        byLetter.set(entry.alphabetBucket, [entry.person]);
      }
    }

    const sortedLetters = [...byLetter.keys()].toSorted((a, b) => {
      if (a === '#') {
        return 1;
      }
      if (b === '#') {
        return -1;
      }
      return a.localeCompare(b);
    });

    const sections: AlphabeticalDirectorySection[] = sortedLetters.map((letter) => {
      const people = byLetter.get(letter) ?? [];
      const sectionKey = letter === '#' ? 'other' : letter.toLowerCase();
      return {
        kind: 'az',
        letter,
        id: `az-${sectionKey}`,
        heading: letter,
        shortLabel: letter,
        snapshotYear: null,
        people,
      };
    });

    const jumpItems: DirectoryJumpItem[] = sections.map((sec) => ({
      id: buildDirectoryJumpTargetId(sec.id),
      label: sec.shortLabel,
      count: sec.people.length,
    }));

    return {
      publicPeople,
      populatedBranches,
      branchCounts,
      withPhotosCount,
      isPhotoFilterSaturated: photoFilterSaturated,
      activeFilterCount,
      filteredPeople,
      sections,
      livingPeople: [],
      showJumpStrip: filteredPeople.length > DIRECTORY_JUMP_STRIP_THRESHOLD,
      autoCollapseLiving: false,
      jumpItems,
      get storyHooks(): ReadonlyMap<string, string> {
        return base.storyHooks;
      },
    };
  }

  const buckets = new Map<number, Person[]>();
  const livingPeople: Person[] = [];

  for (const entry of indexedPeople) {
    if (activeBranch !== 'all' && entry.branchId !== activeBranch) {
      continue;
    }
    if (filter.onlyWithPhotos && !entry.hasPhoto) {
      continue;
    }
    if (!matchesIndexedSearchQuery(entry, normalizedQuery)) {
      continue;
    }
    filteredPeople.push(entry.person);
    if (entry.person.is_living) {
      livingPeople.push(entry.person);
      continue;
    }
    const list = buckets.get(entry.genIndex);
    if (list) {
      list.push(entry.person);
    } else {
      buckets.set(entry.genIndex, [entry.person]);
    }
  }

  const sortedGenIndices = [...buckets.keys()].toSorted((a, b) => b - a);
  const sections: GenerationDirectorySection[] = [];
  for (const genIndex of sortedGenIndices) {
    const matched = buckets.get(genIndex);
    if (!matched || matched.length === 0) {
      continue;
    }
    const numeral = formatGenerationNumeral(genIndex + 1);
    const { subtitle, snapshotYear } = formatGenerationYearRange(matched);
    sections.push({
      kind: 'generation',
      generationIndex: genIndex,
      id: `gen-${genIndex + 1}`,
      heading: `Generation ${numeral}`,
      shortLabel: `Gen ${numeral}`,
      subtitle,
      snapshotYear,
      people: matched,
    });
  }

  const autoCollapseLiving =
    livingPeople.length > LIVING_AUTO_COLLAPSE_THRESHOLD && normalizedQuery.length === 0;

  const jumpItems: DirectoryJumpItem[] = [];
  if (livingPeople.length > 0) {
    jumpItems.push({
      id: buildDirectoryJumpTargetId('living'),
      label: 'Living',
      count: livingPeople.length,
      isLiving: true,
    });
  }
  for (const sec of sections) {
    jumpItems.push({
      id: buildDirectoryJumpTargetId(sec.id),
      label: sec.shortLabel,
      count: sec.people.length,
    });
  }

  return {
    publicPeople,
    populatedBranches,
    branchCounts,
    withPhotosCount,
    isPhotoFilterSaturated: photoFilterSaturated,
    activeFilterCount,
    filteredPeople,
    sections,
    livingPeople,
    showJumpStrip: false,
    autoCollapseLiving,
    jumpItems,
    get storyHooks(): ReadonlyMap<string, string> {
      return base.storyHooks;
    },
  };
}

export function computeVisibleSectionPeople(params: {
  readonly people: readonly Person[];
  readonly isExpanded: boolean;
  readonly hasActiveQuery?: boolean;
}): {
  readonly visible: readonly Person[];
  readonly hiddenCount: number;
} {
  const { people, isExpanded } = params;
  if (people.length > DIRECTORY_SECTION_CAP_TRIGGER && !isExpanded) {
    return {
      visible: people.slice(0, DIRECTORY_SECTION_INITIAL_VISIBLE),
      hiddenCount: people.length - DIRECTORY_SECTION_INITIAL_VISIBLE,
    };
  }
  return {
    visible: people,
    hiddenCount: 0,
  };
}

export function formatLivingLifespan(person: Person): string {
  return person.birth_year !== null ? `b. ${person.birth_year} · Living` : 'Living';
}

export function formatPersonDirectoryLifespan(person: Person): string {
  if (person.is_living) {
    return formatLivingLifespan(person);
  }
  if (person.birth_year === null && person.death_year === null) {
    return 'Dates unknown';
  }
  return `${person.birth_year ?? '?'}–${person.death_year ?? '?'}`;
}

export function parseDirectoryUrlParams(
  searchParams: URLSearchParams,
  populatedBranches: readonly BranchConfig[]
): {
  readonly view: PeopleDirectoryView;
  readonly branch: string;
} {
  const view: PeopleDirectoryView = searchParams.get('view') === 'az' ? 'az' : 'generation';
  const rawBranch = searchParams.get('branch') ?? 'all';
  const branch = rawBranch !== 'all' && populatedBranches.some((b) => b.id === rawBranch) ? rawBranch : 'all';
  return { view, branch };
}

export function parseDirectoryFilterUrlParams(
  searchParams: URLSearchParams,
  populatedBranches: readonly BranchConfig[]
): PeopleDirectoryFilterState {
  const { view, branch } = parseDirectoryUrlParams(searchParams, populatedBranches);
  const query = searchParams.get('q') ?? '';
  const photosParam = searchParams.get('photos');
  const onlyWithPhotos = photosParam === '1' || photosParam === 'true';
  return { view, branch, query, onlyWithPhotos };
}

export function buildDirectoryUrlParams(
  current: URLSearchParams,
  patch: {
    readonly view?: PeopleDirectoryView;
    readonly branch?: string;
    readonly query?: string;
    readonly onlyWithPhotos?: boolean;
  }
): URLSearchParams {
  const next = new URLSearchParams(current);
  if (patch.view !== undefined) {
    next.set('view', patch.view);
  }
  if (patch.branch !== undefined) {
    if (patch.branch === 'all') {
      next.delete('branch');
    } else {
      next.set('branch', patch.branch);
    }
  }
  if (patch.query !== undefined) {
    const trimmed = patch.query.trim();
    if (trimmed.length === 0) {
      next.delete('q');
    } else {
      next.set('q', trimmed);
    }
  }
  if (patch.onlyWithPhotos !== undefined) {
    if (patch.onlyWithPhotos) {
      next.set('photos', '1');
    } else {
      next.delete('photos');
    }
  }
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isSafeInternalRoute(route: string): boolean {
  return route.startsWith('/') && !route.startsWith('//');
}

function parseFrontispieceExtension(raw: unknown): ArchiveFrontispieceConfig | null {
  if (!isRecord(raw)) {
    return null;
  }
  const intro = readNonEmptyString(raw['intro']);
  if (!intro) {
    return null;
  }

  const featuredLinks: ArchiveFrontispieceLink[] = [];
  if (Array.isArray(raw['featuredLinks'])) {
    for (const item of raw['featuredLinks']) {
      if (featuredLinks.length >= FRONTISPIECE_MAX_LINKS) {
        break;
      }
      if (!isRecord(item)) {
        continue;
      }
      const label = readNonEmptyString(item['label']);
      const to = readNonEmptyString(item['to']);
      if (label && to && isSafeInternalRoute(to)) {
        featuredLinks.push({ label, to });
      }
    }
  }

  return {
    kicker: readNonEmptyString(raw['kicker']),
    headline: readNonEmptyString(raw['headline']),
    intro,
    image: readNonEmptyString(raw['image']),
    imageAlt: readNonEmptyString(raw['imageAlt']),
    imageCaption: readNonEmptyString(raw['imageCaption']),
    featuredLinks,
  };
}

export function buildArchiveSummaryLine(bundle: ArchiveBundle | null): string | null {
  if (!bundle) {
    return null;
  }
  const publicPeople = bundle.people.filter((p) => !isRedactedLivingPerson(p));
  if (publicPeople.length === 0) {
    return null;
  }

  const parts: string[] = [`${publicPeople.length} ${publicPeople.length === 1 ? 'person' : 'people'}`];

  if (bundle.places.length > 0) {
    parts.push(`${bundle.places.length} ${bundle.places.length === 1 ? 'place' : 'places'}`);
  }

  let minYear: number | null = null;
  let maxYear: number | null = null;
  for (const person of publicPeople) {
    if (person.birth_year !== null) {
      minYear = minYear === null ? person.birth_year : Math.min(minYear, person.birth_year);
      maxYear = maxYear === null ? person.birth_year : Math.max(maxYear, person.birth_year);
    }
    if (person.death_year !== null) {
      minYear = minYear === null ? person.death_year : Math.min(minYear, person.death_year);
      maxYear = maxYear === null ? person.death_year : Math.max(maxYear, person.death_year);
    }
  }

  if (minYear !== null && maxYear !== null) {
    parts.push(minYear === maxYear ? `${minYear}` : `${minYear}–${maxYear}`);
  }

  return parts.join(' · ');
}

export function resolveArchiveFrontispiece(
  siteConfig: KinloomSiteConfig,
  bundle: ArchiveBundle | null
): ResolvedArchiveFrontispiece {
  const custom = parseFrontispieceExtension(siteConfig.extensions?.['frontispiece']);
  const computedSummary = buildArchiveSummaryLine(bundle);
  const metadataLine = readNonEmptyString(siteConfig.brand?.metadataLine) ?? computedSummary;

  const defaultHeadline = isGenericFamilyName(siteConfig.site.familyName)
    ? siteConfig.site.title
    : siteConfig.site.familyName;

  if (custom) {
    const headline = custom.headline ?? defaultHeadline;
    return {
      kicker: custom.kicker ?? null,
      headline,
      intro: custom.intro,
      metadataLine,
      image: custom.image ?? readNonEmptyString(siteConfig.brand?.vignetteImage) ?? null,
      imageAlt: custom.imageAlt ?? `${headline} archival frontispiece`,
      imageCaption: custom.imageCaption ?? null,
      featuredLinks: custom.featuredLinks ?? [],
      isEditorialFrontispiece: true,
    };
  }

  const brandVignette = readNonEmptyString(siteConfig.brand?.vignetteImage) ?? null;
  const brandSubtitle = readNonEmptyString(siteConfig.brand?.subtitle);
  const headline = defaultHeadline;
  const intro =
    brandSubtitle ?? readNonEmptyString(siteConfig.site.description) ?? DEFAULT_ARCHIVE_DESCRIPTION;

  return {
    kicker: null,
    headline,
    intro,
    metadataLine,
    image: brandVignette,
    imageAlt: readNonEmptyString(siteConfig.brand?.ogImageAlt) ?? `${headline} archival vignette`,
    imageCaption: null,
    featuredLinks: [],
    isEditorialFrontispiece: Boolean(brandVignette || brandSubtitle),
  };
}
