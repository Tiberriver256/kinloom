import type { ArchiveBundle, ArchiveEvent, Person, Place, ReadingsBundle } from '../schemas/entities.js';

export type SearchResultKind = 'person' | 'place' | 'event' | 'reading';

export interface ArchiveSearchResult {
  id: string;
  kind: SearchResultKind;
  title: string;
  subtitle: string;
  snippet?: string;
  score: number;
  route?: string;
  sourceReaderTarget?: {
    sourceId: string;
    page: number;
    query: string;
  };
}

interface IndexedPersonSearchEntry {
  readonly person: Person;
  readonly primaryPlace: Place | undefined;
  readonly nameLower: string;
  readonly hay: string;
}

interface IndexedPlaceSearchEntry {
  readonly place: Place;
  readonly nameLower: string;
  readonly hay: string;
}

interface IndexedEventSearchEntry {
  readonly event: ArchiveEvent;
  readonly place: Place | undefined;
  readonly firstPerson: Person | undefined;
  readonly titleLower: string;
  readonly summaryLower: string;
  readonly hay: string;
  readonly sevBonus: number;
}

interface CompiledBundleSearchIndex {
  readonly peopleRef: ArchiveBundle['people'];
  readonly placesRef: ArchiveBundle['places'];
  readonly eventsRef: ArchiveBundle['events'];
  readonly peopleEntries: readonly IndexedPersonSearchEntry[];
  readonly placeEntries: readonly IndexedPlaceSearchEntry[];
  readonly eventEntries: readonly IndexedEventSearchEntry[];
}

interface IndexedReadingPageEntry {
  readonly sourceId: string;
  readonly docTitle: string;
  readonly docAuthor: string;
  readonly page: number;
  readonly label: string;
  readonly text: string;
  readonly textLower: string;
  readonly hay: string;
}

const TITLE_COLLATOR = new Intl.Collator();

const bundleSearchCache = new WeakMap<
  ArchiveBundle,
  WeakMap<ReadonlyMap<string, Place>, CompiledBundleSearchIndex>
>();
const readingsSearchCache = new WeakMap<ReadingsBundle, readonly IndexedReadingPageEntry[]>();

function truncateAtWordBoundary(text: string, maxLength: number): string {
  const normalized = text.replaceAll(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  const budget = Math.max(1, maxLength - 1);
  let cut = normalized.slice(0, budget);
  if (normalized[budget] && !/\s/.test(normalized[budget])) {
    const lastSpace = cut.lastIndexOf(' ');
    if (lastSpace > Math.floor(budget * 0.4)) {
      cut = cut.slice(0, lastSpace);
    }
  }
  return `${cut.replace(/[\s,;:-]+$/, '')}…`;
}

function buildExcerptWithLower(text: string, lower: string, qLower: string, radius: number): string {
  if (!qLower) {
    return truncateAtWordBoundary(text, radius * 2);
  }
  const idx = lower.indexOf(qLower);
  if (idx === -1) {
    return truncateAtWordBoundary(text, radius * 2);
  }
  let start = Math.max(0, idx - radius);
  if (start > 0 && !/\s/.test(text[start - 1] ?? '') && !/\s/.test(text[start] ?? '')) {
    const nextSpace = text.indexOf(' ', start);
    if (nextSpace !== -1 && nextSpace < idx) {
      start = nextSpace + 1;
    }
  }
  let end = Math.min(text.length, idx + qLower.length + radius);
  if (end < text.length && !/\s/.test(text[end - 1] ?? '') && !/\s/.test(text[end] ?? '')) {
    const prevSpace = text.lastIndexOf(' ', end);
    if (prevSpace >= idx + qLower.length) {
      end = prevSpace;
    }
  }
  const raw = text.slice(start, end).replaceAll(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${raw}${end < text.length ? '…' : ''}`;
}

export function buildExcerpt(text: string, query: string, radius = 64): string {
  return buildExcerptWithLower(
    text,
    text.toLowerCase(),
    query.trim().replace(/\s+/g, ' ').toLowerCase(),
    radius
  );
}

function buildBundleSearchIndex(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>
): CompiledBundleSearchIndex {
  const placeFullLowerById = new Map<string, string>();
  const placeEntries: IndexedPlaceSearchEntry[] = [];
  for (const pl of bundle.places) {
    const nameLower = pl.name.toLowerCase();
    const fullLower = pl.full_name.toLowerCase();
    placeFullLowerById.set(pl.id, fullLower);
    placeEntries.push({
      place: pl,
      nameLower,
      hay: `${nameLower} ${fullLower} ${pl.place_type.toLowerCase()}`,
    });
  }
  placeEntries.sort((a, b) => TITLE_COLLATOR.compare(a.place.full_name, b.place.full_name));

  const getPlaceFullLower = (placeId: string, place: Place | undefined): string => {
    const cached = placeFullLowerById.get(placeId);
    if (cached !== undefined) {
      return cached;
    }
    if (!place) {
      return '';
    }
    const computed = place.full_name.toLowerCase();
    placeFullLowerById.set(placeId, computed);
    return computed;
  };

  const peopleById = new Map<string, Person>();
  const peopleEntries: IndexedPersonSearchEntry[] = [];

  for (const p of bundle.people) {
    peopleById.set(p.id, p);
    if (p.is_living && p.full_name === 'Living') {
      continue;
    }
    const primaryPlace = p.primary_place_id ? placesById.get(p.primary_place_id) : undefined;
    const primaryPlaceLower = p.primary_place_id ? getPlaceFullLower(p.primary_place_id, primaryPlace) : '';
    const altJoined = p.alt_names.length > 0 ? p.alt_names.join(' ').toLowerCase() : '';
    const nameLower = p.full_name.toLowerCase();
    const hay = `${nameLower} ${altJoined} ${p.birth_year ?? ''} ${p.death_year ?? ''} ${primaryPlaceLower}`;
    peopleEntries.push({
      person: p,
      primaryPlace,
      nameLower,
      hay,
    });
  }
  peopleEntries.sort((a, b) => TITLE_COLLATOR.compare(a.person.full_name, b.person.full_name));

  const eventEntries: IndexedEventSearchEntry[] = [];
  for (const ev of bundle.events) {
    if (ev.scope !== 'personal' && ev.scope !== 'family' && ev.scope !== 'local' && ev.scope !== 'state') {
      continue;
    }
    const place = ev.place_id ? placesById.get(ev.place_id) : undefined;
    const placeLower = ev.place_id ? getPlaceFullLower(ev.place_id, place) : '';
    let conflictText = '';
    if (ev.alternate_dates?.length || ev.alternate_places?.length || ev.fact_conflicts?.length) {
      const parts: string[] = [];
      if (ev.alternate_dates) {
        for (const a of ev.alternate_dates) {
          parts.push(`${a.edtf_date} ${a.note}`);
        }
      }
      if (ev.alternate_places) {
        for (const a of ev.alternate_places) {
          parts.push(`${a.place_name} ${a.note}`);
        }
      }
      if (ev.fact_conflicts) {
        for (const a of ev.fact_conflicts) {
          parts.push(`${a.claim} ${a.note}`);
        }
      }
      conflictText = parts.join(' ').toLowerCase();
    }

    let firstPerson: Person | undefined;
    for (const pt of ev.participants) {
      const candidate = peopleById.get(pt.person_id);
      if (candidate && (!candidate.is_living || candidate.full_name !== 'Living')) {
        firstPerson = candidate;
        break;
      }
    }

    const titleLower = ev.title.toLowerCase();
    const summaryLower = ev.summary.toLowerCase();
    const hay = `${titleLower} ${summaryLower} ${ev.display_date.toLowerCase()} ${ev.edtf_date.toLowerCase()} ${placeLower} ${conflictText}`;

    eventEntries.push({
      event: ev,
      place,
      firstPerson,
      titleLower,
      summaryLower,
      hay,
      sevBonus: Math.min(10, ev.severity_rank || 0),
    });
  }

  return {
    peopleRef: bundle.people,
    placesRef: bundle.places,
    eventsRef: bundle.events,
    peopleEntries,
    placeEntries,
    eventEntries,
  };
}

function getOrBuildBundleSearchIndex(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>
): CompiledBundleSearchIndex {
  let byPlacesMap = bundleSearchCache.get(bundle);
  if (byPlacesMap) {
    const cached = byPlacesMap.get(placesById);
    if (
      cached &&
      cached.peopleRef === bundle.people &&
      cached.placesRef === bundle.places &&
      cached.eventsRef === bundle.events
    ) {
      return cached;
    }
  } else {
    byPlacesMap = new WeakMap();
    bundleSearchCache.set(bundle, byPlacesMap);
  }
  const built = buildBundleSearchIndex(bundle, placesById);
  byPlacesMap.set(placesById, built);
  return built;
}

function getOrBuildReadingsIndex(readings: ReadingsBundle): readonly IndexedReadingPageEntry[] {
  const cached = readingsSearchCache.get(readings);
  if (cached) {
    return cached;
  }
  const entries: IndexedReadingPageEntry[] = [];
  for (const doc of Object.values(readings.documents)) {
    const docTitleLower = doc.title.toLowerCase();
    for (const page of doc.pages) {
      const textLower = page.text.toLowerCase();
      entries.push({
        sourceId: doc.source_id,
        docTitle: doc.title,
        docAuthor: doc.author,
        page: page.page,
        label: page.label,
        text: page.text,
        textLower,
        hay: `${docTitleLower} ${page.label.toLowerCase()} ${textLower}`,
      });
    }
  }
  readingsSearchCache.set(readings, entries);
  return entries;
}

function matchesQuery(haystack: string, singleToken: string | undefined, tokens: readonly string[]): boolean {
  if (singleToken !== undefined) {
    return haystack.includes(singleToken);
  }
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token !== undefined && !haystack.includes(token)) {
      return false;
    }
  }
  return true;
}

function countNonOverlappingOccurrences(textLower: string, needle: string): number {
  let count = 0;
  let pos = 0;
  const step = needle.length;
  while (true) {
    const idx = textLower.indexOf(needle, pos);
    if (idx === -1) {
      return count;
    }
    count += 1;
    pos = idx + step;
  }
}

export function searchArchive(params: {
  query: string;
  bundle: ArchiveBundle | null;
  placesById: ReadonlyMap<string, Place>;
  readings?: ReadingsBundle | null;
  limitPerKind?: number;
}): ArchiveSearchResult[] {
  const { query, bundle, placesById, readings, limitPerKind = 6 } = params;
  const trimmedQuery = query.trim().replace(/\s+/g, ' ');
  const q = trimmedQuery.toLowerCase();
  if (!bundle || q.length < 2) {
    return [];
  }

  const filteredTokens = q.split(' ').filter((t) => t.length >= 2);
  const tokens = filteredTokens.length > 0 ? filteredTokens : [q];
  const singleToken = tokens.length === 1 ? tokens[0] : undefined;
  const index = getOrBuildBundleSearchIndex(bundle, placesById);

  // 1. People
  const peopleCandidates: { entry: IndexedPersonSearchEntry; score: number }[] = [];
  for (const entry of index.peopleEntries) {
    if (!matchesQuery(entry.hay, singleToken, tokens)) {
      continue;
    }
    let score = 70;
    if (entry.nameLower === q) {
      score = 120;
    } else if (entry.nameLower.startsWith(q)) {
      score = 105;
    } else if (entry.nameLower.includes(q)) {
      score = 92;
    }
    peopleCandidates.push({ entry, score });
  }
  peopleCandidates.sort((a, b) => b.score - a.score);
  const topPeople: ArchiveSearchResult[] = peopleCandidates
    .slice(0, limitPerKind)
    .map(({ entry: { person: p, primaryPlace: pl }, score }) => ({
      id: `person:${p.id}`,
      kind: 'person',
      title: p.full_name,
      subtitle: `${p.birth_year || '?'}–${p.death_year || (p.is_living ? 'Living' : '?')}${
        pl ? ` · ${pl.full_name}` : ''
      }`,
      score,
      route: `/person/${p.slug}`,
    }));

  // 2. Places
  const placeCandidates: { entry: IndexedPlaceSearchEntry; score: number }[] = [];
  for (const entry of index.placeEntries) {
    if (!matchesQuery(entry.hay, singleToken, tokens)) {
      continue;
    }
    let score = 82;
    if (entry.nameLower === q) {
      score = 110;
    } else if (entry.nameLower.startsWith(q)) {
      score = 98;
    }
    placeCandidates.push({ entry, score });
  }
  placeCandidates.sort((a, b) => b.score - a.score);
  const topPlaces: ArchiveSearchResult[] = placeCandidates
    .slice(0, limitPerKind)
    .map(({ entry: { place: pl }, score }) => ({
      id: `place:${pl.id}`,
      kind: 'place',
      title: pl.full_name,
      subtitle: `${pl.place_type.toUpperCase()} · ${pl.lat.toFixed(2)}°N, ${Math.abs(pl.lng).toFixed(2)}°${
        pl.lng >= 0 ? 'E' : 'W'
      }`,
      score,
      route: `/place/${pl.slug}`,
    }));

  // 3. Events
  const eventCandidates: { entry: IndexedEventSearchEntry; score: number }[] = [];
  for (const entry of index.eventEntries) {
    if (!matchesQuery(entry.hay, singleToken, tokens)) {
      continue;
    }
    const titleHit = entry.titleLower.includes(q);
    eventCandidates.push({
      entry,
      score: (titleHit ? 94 : 76) + entry.sevBonus,
    });
  }
  eventCandidates.sort((a, b) => b.score - a.score);
  const topEvents: ArchiveSearchResult[] = eventCandidates.slice(0, limitPerKind).map(({ entry, score }) => {
    const { event: ev, place: pl, firstPerson } = entry;
    let route = '/';
    if (firstPerson) {
      route = `/person/${firstPerson.slug}?event=${ev.id}`;
    } else if (pl) {
      route = `/place/${pl.slug}`;
    }
    return {
      id: `event:${ev.id}`,
      kind: 'event',
      title: ev.title,
      subtitle: `${ev.display_date}${pl ? ` · ${pl.name}` : ''}${
        firstPerson ? ` · ${firstPerson.full_name}` : ''
      }`,
      snippet: buildExcerptWithLower(ev.summary, entry.summaryLower, q, 58),
      score,
      route,
    };
  });

  // 4. Primary Source Transcriptions
  let topReadings: ArchiveSearchResult[] = [];
  if (readings) {
    const readingEntries = getOrBuildReadingsIndex(readings);
    const readingCandidates: { entry: IndexedReadingPageEntry; score: number }[] = [];
    for (const pg of readingEntries) {
      if (!matchesQuery(pg.hay, singleToken, tokens)) {
        continue;
      }
      const exactCount = countNonOverlappingOccurrences(pg.textLower, q);
      readingCandidates.push({
        entry: pg,
        score: 74 + Math.min(20, exactCount * 4),
      });
    }
    readingCandidates.sort((a, b) => b.score - a.score);
    topReadings = readingCandidates.slice(0, limitPerKind).map(({ entry, score }) => ({
      id: `reading:${entry.sourceId}:${entry.page}`,
      kind: 'reading',
      title: `${entry.docTitle} — ${entry.label}`,
      subtitle: entry.docAuthor,
      snippet: buildExcerptWithLower(entry.text, entry.textLower, q, 66),
      score,
      sourceReaderTarget: {
        sourceId: entry.sourceId,
        page: entry.page,
        query: trimmedQuery,
      },
    }));
  }

  return [...topPeople, ...topPlaces, ...topEvents, ...topReadings];
}
