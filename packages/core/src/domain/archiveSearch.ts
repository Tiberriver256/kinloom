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

interface CompiledBundleSearchIndex {
  readonly peopleRef: ArchiveBundle['people'];
  readonly placesRef: ArchiveBundle['places'];
  readonly eventsRef: ArchiveBundle['events'];
  readonly places: readonly Place[];
  readonly placeBlob: string;
  readonly placeEnds: Int32Array;
  readonly placeNameEnds: Int32Array;
  readonly people: readonly Person[];
  readonly peopleBlob: string;
  readonly peopleEnds: Int32Array;
  readonly peopleNameEnds: Int32Array;
  readonly events: readonly ArchiveEvent[];
  readonly eventBlob: string;
  readonly eventEnds: Int32Array;
  readonly eventTitleEnds: Int32Array;
  readonly eventSevBonuses: Uint8Array;
  readonly eventSuffixMaxSev: Uint8Array;
  peopleById: Map<string, Person> | null;
}

interface IndexedReadingPageMeta {
  readonly sourceId: string;
  readonly docTitle: string;
  readonly docAuthor: string;
  readonly page: number;
  readonly label: string;
  readonly text: string;
}

interface CompiledReadingsSearchIndex {
  readonly pages: readonly IndexedReadingPageMeta[];
  readonly blob: string;
  readonly ends: Int32Array;
  readonly textStarts: Int32Array;
}

interface ScoredIndexCandidate {
  readonly idx: number;
  readonly score: number;
}

const TITLE_COLLATOR = new Intl.Collator();

const bundleSearchCache = new WeakMap<
  ArchiveBundle,
  WeakMap<ReadonlyMap<string, Place>, CompiledBundleSearchIndex>
>();
const readingsSearchCache = new WeakMap<ReadingsBundle, CompiledReadingsSearchIndex>();

/**
 * Fast ASCII-first comparator matching `TITLE_COLLATOR.compare(a, b)` for UCA primary order.
 * Falls back to `TITLE_COLLATOR.compare` on case differences, punctuation, or non-ASCII characters.
 */
function fastTitleCompare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  const lenA = a.length;
  const lenB = b.length;
  const minLen = lenA < lenB ? lenA : lenB;
  for (let i = 0; i < minLen; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca === cb) {
      if (ca >= 128) {
        return TITLE_COLLATOR.compare(a, b);
      }
      continue;
    }
    const bothLower = ca >= 97 && ca <= 122 && cb >= 97 && cb <= 122;
    const bothUpper = ca >= 65 && ca <= 90 && cb >= 65 && cb <= 90;
    const bothDigits = ca >= 48 && ca <= 57 && cb >= 48 && cb <= 57;
    if (bothLower || bothUpper || bothDigits) {
      const nextA = i + 1 < lenA ? a.charCodeAt(i + 1) : 0;
      const nextB = i + 1 < lenB ? b.charCodeAt(i + 1) : 0;
      if (nextA < 128 && nextB < 128) {
        return ca < cb ? -1 : 1;
      }
    }
    return TITLE_COLLATOR.compare(a, b);
  }
  const nextChar = lenA > minLen ? a.charCodeAt(minLen) : b.charCodeAt(minLen);
  if (nextChar >= 128) {
    return TITLE_COLLATOR.compare(a, b);
  }
  return lenA < lenB ? -1 : 1;
}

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

function buildPlaceCorpusWithDrift(places: readonly Place[]): {
  blob: string;
  ends: Int32Array;
  nameEnds: Int32Array;
} {
  const n = places.length;
  const ends = new Int32Array(n);
  const nameEnds = new Int32Array(n);
  let blob = '';
  for (let i = 0; i < n; i += 1) {
    const pl = places[i];
    if (!pl) {
      continue;
    }
    if (i > 0) {
      blob += '\0';
    }
    const start = blob.length;
    const nameLower = pl.name.toLowerCase();
    nameEnds[i] = start + nameLower.length;
    blob += `${nameLower} ${pl.full_name.toLowerCase()} ${pl.place_type.toLowerCase()}`;
    ends[i] = blob.length;
  }
  return { blob, ends, nameEnds };
}

function buildPeopleCorpusWithDrift(
  people: readonly Person[],
  getPlaceFullName: (placeId: string) => string
): {
  blob: string;
  ends: Int32Array;
  nameEnds: Int32Array;
} {
  const n = people.length;
  const ends = new Int32Array(n);
  const nameEnds = new Int32Array(n);
  let blob = '';
  for (let i = 0; i < n; i += 1) {
    const p = people[i];
    if (!p) {
      continue;
    }
    if (i > 0) {
      blob += '\0';
    }
    const start = blob.length;
    const nameLower = p.full_name.toLowerCase();
    nameEnds[i] = start + nameLower.length;
    const altLower = p.alt_names.length > 0 ? p.alt_names.join(' ').toLowerCase() : '';
    const placeLower = p.primary_place_id ? getPlaceFullName(p.primary_place_id).toLowerCase() : '';
    blob += `${nameLower} ${altLower} ${p.birth_year ?? ''} ${p.death_year ?? ''} ${placeLower}`;
    ends[i] = blob.length;
  }
  return { blob, ends, nameEnds };
}

function appendEventRawSuffix(ev: ArchiveEvent, placeFullName: string): string {
  let suffix = ` ${ev.summary} ${ev.display_date}`;
  if (ev.edtf_date !== ev.display_date || ev.edtf_date.length < 2) {
    suffix += ` ${ev.edtf_date}`;
  }
  if (placeFullName) {
    suffix += ` ${placeFullName}`;
  }
  const altDates = ev.alternate_dates;
  if (altDates && altDates.length > 0) {
    for (let j = 0; j < altDates.length; j += 1) {
      const a = altDates[j];
      if (a) {
        suffix += ` ${a.edtf_date} ${a.note}`;
      }
    }
  }
  const altPlaces = ev.alternate_places;
  if (altPlaces && altPlaces.length > 0) {
    for (let j = 0; j < altPlaces.length; j += 1) {
      const a = altPlaces[j];
      if (a) {
        suffix += ` ${a.place_name} ${a.note}`;
      }
    }
  }
  const conflicts = ev.fact_conflicts;
  if (conflicts && conflicts.length > 0) {
    for (let j = 0; j < conflicts.length; j += 1) {
      const a = conflicts[j];
      if (a) {
        suffix += ` ${a.claim} ${a.note}`;
      }
    }
  }
  return suffix;
}

function buildEventCorpusWithDrift(
  events: readonly ArchiveEvent[],
  getPlaceFullName: (placeId: string) => string
): {
  blob: string;
  ends: Int32Array;
  titleEnds: Int32Array;
} {
  const n = events.length;
  const ends = new Int32Array(n);
  const titleEnds = new Int32Array(n);
  let blob = '';
  for (let i = 0; i < n; i += 1) {
    const ev = events[i];
    if (!ev) {
      continue;
    }
    if (i > 0) {
      blob += '\0';
    }
    const start = blob.length;
    const titleLower = ev.title.toLowerCase();
    titleEnds[i] = start + titleLower.length;
    const placeFullName = ev.place_id ? getPlaceFullName(ev.place_id) : '';
    blob += titleLower + appendEventRawSuffix(ev, placeFullName).toLowerCase();
    ends[i] = blob.length;
  }
  return { blob, ends, titleEnds };
}

function buildBundleSearchIndex(
  bundle: ArchiveBundle,
  placesById: ReadonlyMap<string, Place>
): CompiledBundleSearchIndex {
  const placeFullNameById = new Map<string, string>();
  const places = bundle.places;
  const placeCount = places.length;
  let placeEnds: Int32Array = new Int32Array(placeCount);
  let placeNameEnds: Int32Array = new Int32Array(placeCount);
  let placeAcc = '';
  for (let i = 0; i < placeCount; i += 1) {
    const pl = places[i];
    if (!pl) {
      continue;
    }
    placeFullNameById.set(pl.id, pl.full_name);
    if (i > 0) {
      placeAcc += '\0';
    }
    const start = placeAcc.length;
    placeNameEnds[i] = start + pl.name.length;
    placeAcc += `${pl.name} ${pl.full_name} ${pl.place_type}`;
    placeEnds[i] = placeAcc.length;
  }
  let placeBlob = placeAcc.toLowerCase();
  if (placeBlob.length !== placeAcc.length) {
    const drifted = buildPlaceCorpusWithDrift(places);
    placeBlob = drifted.blob;
    placeEnds = drifted.ends;
    placeNameEnds = drifted.nameEnds;
  }

  const getPlaceFullName = (placeId: string): string => {
    const cached = placeFullNameById.get(placeId);
    if (cached !== undefined) {
      return cached;
    }
    const external = placesById.get(placeId);
    const computed = external ? external.full_name : '';
    placeFullNameById.set(placeId, computed);
    return computed;
  };

  const rawPeople = bundle.people;
  const people: Person[] = [];
  const peopleEndsBuf = new Int32Array(rawPeople.length);
  const peopleNameEndsBuf = new Int32Array(rawPeople.length);
  let peopleAcc = '';
  let peopleCount = 0;
  for (let i = 0; i < rawPeople.length; i += 1) {
    const p = rawPeople[i];
    if (!p || (p.is_living && p.full_name === 'Living')) {
      continue;
    }
    if (peopleCount > 0) {
      peopleAcc += '\0';
    }
    const start = peopleAcc.length;
    const altJoined = p.alt_names.length > 0 ? p.alt_names.join(' ') : '';
    const primaryPlaceFull = p.primary_place_id ? getPlaceFullName(p.primary_place_id) : '';
    peopleNameEndsBuf[peopleCount] = start + p.full_name.length;
    peopleAcc += `${p.full_name} ${altJoined} ${p.birth_year ?? ''} ${p.death_year ?? ''} ${primaryPlaceFull}`;
    peopleEndsBuf[peopleCount] = peopleAcc.length;
    people.push(p);
    peopleCount += 1;
  }
  let peopleEnds: Int32Array =
    peopleCount === rawPeople.length ? peopleEndsBuf : peopleEndsBuf.subarray(0, peopleCount);
  let peopleNameEnds: Int32Array =
    peopleCount === rawPeople.length ? peopleNameEndsBuf : peopleNameEndsBuf.subarray(0, peopleCount);
  let peopleBlob = peopleAcc.toLowerCase();
  if (peopleBlob.length !== peopleAcc.length) {
    const drifted = buildPeopleCorpusWithDrift(people, getPlaceFullName);
    peopleBlob = drifted.blob;
    peopleEnds = drifted.ends;
    peopleNameEnds = drifted.nameEnds;
  }

  const rawEvents = bundle.events;
  const events: ArchiveEvent[] = [];
  const eventEndsBuf = new Int32Array(rawEvents.length);
  const eventTitleEndsBuf = new Int32Array(rawEvents.length);
  const eventSevBuf = new Uint8Array(rawEvents.length);
  let eventAcc = '';
  let eventCount = 0;
  for (let i = 0; i < rawEvents.length; i += 1) {
    const ev = rawEvents[i];
    if (!ev) {
      continue;
    }
    const scope = ev.scope;
    if (scope !== 'personal' && scope !== 'family' && scope !== 'local' && scope !== 'state') {
      continue;
    }
    if (eventCount > 0) {
      eventAcc += '\0';
    }
    const start = eventAcc.length;
    const placeFullName = ev.place_id ? getPlaceFullName(ev.place_id) : '';
    eventTitleEndsBuf[eventCount] = start + ev.title.length;
    eventAcc += ev.title + appendEventRawSuffix(ev, placeFullName);
    eventEndsBuf[eventCount] = eventAcc.length;
    const sev = ev.severity_rank || 0;
    eventSevBuf[eventCount] = sev >= 10 ? 10 : sev > 0 ? sev : 0;
    events.push(ev);
    eventCount += 1;
  }
  let eventEnds: Int32Array =
    eventCount === rawEvents.length ? eventEndsBuf : eventEndsBuf.subarray(0, eventCount);
  let eventTitleEnds: Int32Array =
    eventCount === rawEvents.length ? eventTitleEndsBuf : eventTitleEndsBuf.subarray(0, eventCount);
  const eventSevBonuses = eventCount === rawEvents.length ? eventSevBuf : eventSevBuf.subarray(0, eventCount);
  let eventBlob = eventAcc.toLowerCase();
  if (eventBlob.length !== eventAcc.length) {
    const drifted = buildEventCorpusWithDrift(events, getPlaceFullName);
    eventBlob = drifted.blob;
    eventEnds = drifted.ends;
    eventTitleEnds = drifted.titleEnds;
  }

  const eventSuffixMaxSev = new Uint8Array(eventCount);
  let maxSev = 0;
  for (let i = eventCount - 1; i >= 0; i -= 1) {
    const s = eventSevBonuses[i] ?? 0;
    if (s > maxSev) {
      maxSev = s;
    }
    eventSuffixMaxSev[i] = maxSev;
  }

  return {
    peopleRef: bundle.people,
    placesRef: bundle.places,
    eventsRef: bundle.events,
    places,
    placeBlob,
    placeEnds,
    placeNameEnds,
    people,
    peopleBlob,
    peopleEnds,
    peopleNameEnds,
    events,
    eventBlob,
    eventEnds,
    eventTitleEnds,
    eventSevBonuses,
    eventSuffixMaxSev,
    peopleById: null,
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

function getOrBuildPeopleById(index: CompiledBundleSearchIndex, bundle: ArchiveBundle): Map<string, Person> {
  if (index.peopleById !== null) {
    return index.peopleById;
  }
  const map = new Map<string, Person>();
  for (const p of bundle.people) {
    map.set(p.id, p);
  }
  index.peopleById = map;
  return map;
}

function getOrBuildReadingsIndex(readings: ReadingsBundle): CompiledReadingsSearchIndex {
  const cached = readingsSearchCache.get(readings);
  if (cached) {
    return cached;
  }
  const pages: IndexedReadingPageMeta[] = [];
  for (const doc of Object.values(readings.documents)) {
    for (const page of doc.pages) {
      pages.push({
        sourceId: doc.source_id,
        docTitle: doc.title,
        docAuthor: doc.author,
        page: page.page,
        label: page.label,
        text: page.text,
      });
    }
  }
  const count = pages.length;
  let ends: Int32Array = new Int32Array(count);
  let textStarts: Int32Array = new Int32Array(count);
  let acc = '';
  for (let i = 0; i < count; i += 1) {
    const pg = pages[i];
    if (!pg) {
      continue;
    }
    if (i > 0) {
      acc += '\0';
    }
    acc += `${pg.docTitle} ${pg.label} `;
    textStarts[i] = acc.length;
    acc += pg.text;
    ends[i] = acc.length;
  }
  let blob = acc.toLowerCase();
  if (blob.length !== acc.length) {
    ends = new Int32Array(count);
    textStarts = new Int32Array(count);
    let driftedBlob = '';
    for (let i = 0; i < count; i += 1) {
      const pg = pages[i];
      if (!pg) {
        continue;
      }
      if (i > 0) {
        driftedBlob += '\0';
      }
      driftedBlob += `${pg.docTitle.toLowerCase()} ${pg.label.toLowerCase()} `;
      textStarts[i] = driftedBlob.length;
      driftedBlob += pg.text.toLowerCase();
      ends[i] = driftedBlob.length;
    }
    blob = driftedBlob;
  }
  const built: CompiledReadingsSearchIndex = { pages, blob, ends, textStarts };
  readingsSearchCache.set(readings, built);
  return built;
}

function findEntryIndex(ends: Int32Array, count: number, fromIdx: number, offset: number): number {
  let idx = fromIdx;
  const linearEnd = idx + 4 < count ? idx + 4 : count;
  while (idx < linearEnd) {
    if ((ends[idx] ?? 0) > offset) {
      return idx;
    }
    idx += 1;
  }
  let lo = idx;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((ends[mid] ?? 0) <= offset) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function forEachBlobMatch(
  blob: string,
  ends: Int32Array,
  singleToken: string | undefined,
  tokens: readonly string[],
  onMatch: (idx: number, start: number, end: number, foundPos: number) => boolean
): void {
  const count = ends.length;
  if (count === 0) {
    return;
  }

  if (singleToken !== undefined) {
    const tokenLen = singleToken.length;
    let pos = 0;
    let idx = 0;
    while (idx < count) {
      const found = blob.indexOf(singleToken, pos);
      if (found === -1) {
        break;
      }
      idx = findEntryIndex(ends, count, idx, found);
      const end = ends[idx] ?? 0;
      if (found + tokenLen > end) {
        pos = found + 1;
        continue;
      }
      const start = idx === 0 ? 0 : (ends[idx - 1] ?? 0) + 1;
      if (!onMatch(idx, start, end, found)) {
        break;
      }
      pos = end + 1;
      idx += 1;
    }
    return;
  }

  const tokenCount = tokens.length;
  const anchor = tokens[0] ?? '';
  const anchorLen = anchor.length;
  const nextPos = new Int32Array(tokenCount);
  nextPos.fill(-1);
  let pos = 0;
  let idx = 0;
  while (idx < count) {
    const found = blob.indexOf(anchor, pos);
    if (found === -1) {
      break;
    }
    idx = findEntryIndex(ends, count, idx, found);
    const end = ends[idx] ?? 0;
    if (found + anchorLen > end) {
      pos = found + 1;
      continue;
    }
    const start = idx === 0 ? 0 : (ends[idx - 1] ?? 0) + 1;
    let allMatched = true;
    let leapTo = -1;
    for (let k = 1; k < tokenCount; k += 1) {
      const tok = tokens[k] ?? '';
      let tp = nextPos[k] ?? -1;
      if (tp < start) {
        tp = blob.indexOf(tok, start);
        if (tp === -1) {
          return;
        }
        nextPos[k] = tp;
      }
      if (tp + tok.length > end) {
        allMatched = false;
        if (tp > leapTo) {
          leapTo = tp;
        }
      }
    }
    if (allMatched) {
      if (!onMatch(idx, start, end, -1)) {
        break;
      }
      pos = end + 1;
      idx += 1;
    } else if (leapTo > end) {
      const nextIdx = findEntryIndex(ends, count, idx + 1, leapTo);
      idx = nextIdx;
      pos = nextIdx === 0 ? 0 : (ends[nextIdx - 1] ?? 0) + 1;
    } else {
      pos = end + 1;
      idx += 1;
    }
  }
}

/**
 * Maintains a bounded top-K array in descending `score` order while preserving
 * exact stable insertion order on equal scores.
 */
function insertTopKScore(top: ScoredIndexCandidate[], idx: number, score: number, limit: number): number {
  const len = top.length;
  const tail = len === limit ? top[len - 1] : undefined;
  if (tail !== undefined && score <= tail.score) {
    return tail.score;
  }
  let pos = len;
  while (pos > 0) {
    const prev = top[pos - 1];
    if (prev === undefined || prev.score >= score) {
      break;
    }
    pos -= 1;
  }
  const candidate: ScoredIndexCandidate = { idx, score };
  if (len < limit) {
    top.splice(pos, 0, candidate);
    const nextTail = top.length === limit ? top[limit - 1] : undefined;
    return nextTail !== undefined ? nextTail.score : Number.NEGATIVE_INFINITY;
  }
  for (let i = limit - 1; i > pos; i -= 1) {
    const prev = top[i - 1];
    if (prev !== undefined) {
      top[i] = prev;
    }
  }
  top[pos] = candidate;
  const nextTail = top[limit - 1];
  return nextTail !== undefined ? nextTail.score : Number.NEGATIVE_INFINITY;
}

/**
 * Maintains a bounded top-K array in ascending `TITLE_COLLATOR` order while preserving
 * exact stable insertion order (earlier bundle index wins) on equal collation rank.
 */
function insertTopByTitle<T extends { readonly full_name: string }>(top: T[], item: T, limit: number): void {
  if (limit <= 0) {
    return;
  }
  const len = top.length;
  if (len > limit) {
    top.length = limit;
  }
  const effectiveLen = top.length;
  if (effectiveLen === limit) {
    const tail = top[limit - 1];
    if (tail !== undefined && fastTitleCompare(item.full_name, tail.full_name) >= 0) {
      return;
    }
  }
  let pos = effectiveLen < limit ? effectiveLen : limit - 1;
  while (pos > 0) {
    const prev = top[pos - 1];
    if (prev === undefined || fastTitleCompare(prev.full_name, item.full_name) <= 0) {
      break;
    }
    pos -= 1;
  }
  if (effectiveLen < limit) {
    top.splice(pos, 0, item);
  } else {
    for (let i = limit - 1; i > pos; i -= 1) {
      const prev = top[i - 1];
      if (prev !== undefined) {
        top[i] = prev;
      }
    }
    top[pos] = item;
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
  if (!bundle || q.length < 2 || limitPerKind <= 0) {
    return [];
  }

  const rawTokens = q.split(' ');
  const uniqueTokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const t = rawTokens[i];
    if (t !== undefined && t.length >= 2 && !uniqueTokens.includes(t)) {
      uniqueTokens.push(t);
    }
  }
  const tokens = uniqueTokens.length > 0 ? uniqueTokens : [q];
  if (tokens.length > 1) {
    tokens.sort((a, b) => b.length - a.length);
  }
  const singleToken = tokens.length === 1 ? tokens[0] : undefined;
  const singleTokenIsQ = singleToken === q;
  const qLen = q.length;
  const index = getOrBuildBundleSearchIndex(bundle, placesById);

  // 1. People (discrete score buckets: 120, 105, 92, 70; deferred TITLE_COLLATOR tie-breaking)
  const peopleB120: Person[] = [];
  const peopleB105: Person[] = [];
  const peopleB92: Person[] = [];
  const peopleB70: Person[] = [];
  const { people, peopleBlob, peopleEnds, peopleNameEnds } = index;
  let nextPeopleQPos = -2;
  forEachBlobMatch(peopleBlob, peopleEnds, singleToken, tokens, (idx, start, _end, foundPos) => {
    const person = people[idx];
    if (!person) {
      return true;
    }
    const nameEnd = peopleNameEnds[idx] ?? start;
    const nameLen = nameEnd - start;
    let bucket: 120 | 105 | 92 | 70;
    if (singleTokenIsQ) {
      if (foundPos === start) {
        bucket = qLen === nameLen ? 120 : qLen < nameLen ? 105 : 70;
      } else if (foundPos + qLen <= nameEnd) {
        bucket = 92;
      } else {
        bucket = 70;
      }
    } else if (qLen <= nameLen && peopleBlob.startsWith(q, start)) {
      bucket = qLen === nameLen ? 120 : 105;
    } else if (nextPeopleQPos === -1) {
      bucket = 70;
    } else {
      if (nextPeopleQPos < start) {
        nextPeopleQPos = peopleBlob.indexOf(q, start);
      }
      bucket = nextPeopleQPos !== -1 && nextPeopleQPos + qLen <= nameEnd ? 92 : 70;
    }

    if (bucket === 120) {
      insertTopByTitle(peopleB120, person, limitPerKind);
    } else if (bucket === 105) {
      const cap = limitPerKind - peopleB120.length;
      if (cap > 0) {
        insertTopByTitle(peopleB105, person, cap);
      }
    } else if (bucket === 92) {
      const cap = limitPerKind - peopleB120.length - peopleB105.length;
      if (cap > 0) {
        insertTopByTitle(peopleB92, person, cap);
      }
    } else {
      const cap = limitPerKind - peopleB120.length - peopleB105.length - peopleB92.length;
      if (cap > 0) {
        insertTopByTitle(peopleB70, person, cap);
      }
    }
    return true;
  });

  const topPeople: ArchiveSearchResult[] = [];
  const pushPersonBucket = (bucket: readonly Person[], score: number) => {
    for (const p of bucket) {
      if (topPeople.length >= limitPerKind) {
        break;
      }
      const pl = p.primary_place_id ? placesById.get(p.primary_place_id) : undefined;
      topPeople.push({
        id: `person:${p.id}`,
        kind: 'person',
        title: p.full_name,
        subtitle: `${p.birth_year || '?'}–${p.death_year || (p.is_living ? 'Living' : '?')}${
          pl ? ` · ${pl.full_name}` : ''
        }`,
        score,
        route: `/person/${p.slug}`,
      });
    }
  };
  pushPersonBucket(peopleB120, 120);
  pushPersonBucket(peopleB105, 105);
  pushPersonBucket(peopleB92, 92);
  pushPersonBucket(peopleB70, 70);

  // 2. Places (discrete score buckets: 110, 98, 82; deferred TITLE_COLLATOR tie-breaking)
  const placeB110: Place[] = [];
  const placeB98: Place[] = [];
  const placeB82: Place[] = [];
  const { places, placeBlob, placeEnds, placeNameEnds } = index;
  forEachBlobMatch(placeBlob, placeEnds, singleToken, tokens, (idx, start, _end, foundPos) => {
    const place = places[idx];
    if (!place) {
      return true;
    }
    const nameEnd = placeNameEnds[idx] ?? start;
    const nameLen = nameEnd - start;
    let bucket: 110 | 98 | 82;
    if (singleTokenIsQ) {
      if (foundPos === start) {
        bucket = qLen === nameLen ? 110 : qLen < nameLen ? 98 : 82;
      } else {
        bucket = 82;
      }
    } else if (qLen <= nameLen && placeBlob.startsWith(q, start)) {
      bucket = qLen === nameLen ? 110 : 98;
    } else {
      bucket = 82;
    }

    if (bucket === 110) {
      insertTopByTitle(placeB110, place, limitPerKind);
    } else if (bucket === 98) {
      const cap = limitPerKind - placeB110.length;
      if (cap > 0) {
        insertTopByTitle(placeB98, place, cap);
      }
    } else {
      const cap = limitPerKind - placeB110.length - placeB98.length;
      if (cap > 0) {
        insertTopByTitle(placeB82, place, cap);
      }
    }
    return true;
  });

  const topPlaces: ArchiveSearchResult[] = [];
  const pushPlaceBucket = (bucket: readonly Place[], score: number) => {
    for (const pl of bucket) {
      if (topPlaces.length >= limitPerKind) {
        break;
      }
      topPlaces.push({
        id: `place:${pl.id}`,
        kind: 'place',
        title: pl.full_name,
        subtitle: `${pl.place_type.toUpperCase()} · ${pl.lat.toFixed(2)}°N, ${Math.abs(pl.lng).toFixed(2)}°${
          pl.lng >= 0 ? 'E' : 'W'
        }`,
        score,
        route: `/place/${pl.slug}`,
      });
    }
  };
  pushPlaceBucket(placeB110, 110);
  pushPlaceBucket(placeB98, 98);
  pushPlaceBucket(placeB82, 82);

  // 3. Events (bounded top-K insertion with suffix-max severity early termination)
  const eventCandidates: ScoredIndexCandidate[] = [];
  let minEventScore = Number.NEGATIVE_INFINITY;
  const { events, eventBlob, eventEnds, eventTitleEnds, eventSevBonuses, eventSuffixMaxSev } = index;
  let nextEventQPos = -2;
  forEachBlobMatch(eventBlob, eventEnds, singleToken, tokens, (idx, start, _end, foundPos) => {
    if (eventCandidates.length === limitPerKind) {
      if (94 + (eventSuffixMaxSev[idx] ?? 0) <= minEventScore) {
        return false;
      }
      if (94 + (eventSevBonuses[idx] ?? 0) <= minEventScore) {
        return true;
      }
    }
    const titleEnd = eventTitleEnds[idx] ?? start;
    let inTitle: boolean;
    if (singleTokenIsQ) {
      inTitle = foundPos + qLen <= titleEnd;
    } else if (nextEventQPos === -1) {
      inTitle = false;
    } else {
      if (nextEventQPos < start) {
        nextEventQPos = eventBlob.indexOf(q, start);
      }
      inTitle = nextEventQPos !== -1 && nextEventQPos + qLen <= titleEnd;
    }
    const score = (inTitle ? 94 : 76) + (eventSevBonuses[idx] ?? 0);
    if (eventCandidates.length === limitPerKind && score <= minEventScore) {
      return true;
    }
    minEventScore = insertTopKScore(eventCandidates, idx, score, limitPerKind);
    return true;
  });

  const topEvents: ArchiveSearchResult[] = [];
  if (eventCandidates.length > 0) {
    let peopleMap: Map<string, Person> | undefined;
    for (let i = 0; i < eventCandidates.length; i += 1) {
      const cand = eventCandidates[i];
      if (!cand) {
        continue;
      }
      const ev = events[cand.idx];
      if (!ev) {
        continue;
      }
      const pl = ev.place_id ? placesById.get(ev.place_id) : undefined;
      let firstPerson: Person | undefined;
      if (ev.participants.length > 0) {
        if (peopleMap === undefined) {
          peopleMap = getOrBuildPeopleById(index, bundle);
        }
        for (const pt of ev.participants) {
          const candidate = peopleMap.get(pt.person_id);
          if (candidate && (!candidate.is_living || candidate.full_name !== 'Living')) {
            firstPerson = candidate;
            break;
          }
        }
      }
      let route = '/';
      if (firstPerson) {
        route = `/person/${firstPerson.slug}?event=${ev.id}`;
      } else if (pl) {
        route = `/place/${pl.slug}`;
      }
      topEvents.push({
        id: `event:${ev.id}`,
        kind: 'event',
        title: ev.title,
        subtitle: `${ev.display_date}${pl ? ` · ${pl.name}` : ''}${
          firstPerson ? ` · ${firstPerson.full_name}` : ''
        }`,
        snippet: buildExcerptWithLower(ev.summary, ev.summary.toLowerCase(), q, 58),
        score: cand.score,
        route,
      });
    }
  }

  // 4. Primary Source Transcriptions (bounded top-K insertion, max score 94)
  const topReadings: ArchiveSearchResult[] = [];
  if (readings) {
    const rIdx = getOrBuildReadingsIndex(readings);
    const readingCandidates: ScoredIndexCandidate[] = [];
    let minReadingScore = Number.NEGATIVE_INFINITY;
    let nextReadingQPos = -2;
    forEachBlobMatch(rIdx.blob, rIdx.ends, singleToken, tokens, (idx, _start, end) => {
      if (readingCandidates.length === limitPerKind && minReadingScore >= 94) {
        return false;
      }
      const textStart = rIdx.textStarts[idx] ?? 0;
      let exactCount = 0;
      if (nextReadingQPos !== -1) {
        const maxStart = end - qLen;
        if (nextReadingQPos < textStart) {
          nextReadingQPos = rIdx.blob.indexOf(q, textStart);
        }
        while (nextReadingQPos !== -1 && nextReadingQPos <= maxStart) {
          exactCount += 1;
          if (exactCount >= 5) {
            nextReadingQPos = -2;
            break;
          }
          nextReadingQPos = rIdx.blob.indexOf(q, nextReadingQPos + qLen);
        }
      }
      const score = 74 + Math.min(20, exactCount * 4);
      if (readingCandidates.length === limitPerKind && score <= minReadingScore) {
        return true;
      }
      minReadingScore = insertTopKScore(readingCandidates, idx, score, limitPerKind);
      return true;
    });
    for (let i = 0; i < readingCandidates.length; i += 1) {
      const cand = readingCandidates[i];
      if (!cand) {
        continue;
      }
      const entry = rIdx.pages[cand.idx];
      if (!entry) {
        continue;
      }
      const textStart = rIdx.textStarts[cand.idx] ?? 0;
      const textEnd = rIdx.ends[cand.idx] ?? textStart;
      topReadings.push({
        id: `reading:${entry.sourceId}:${entry.page}`,
        kind: 'reading',
        title: `${entry.docTitle} — ${entry.label}`,
        subtitle: entry.docAuthor,
        snippet: buildExcerptWithLower(entry.text, rIdx.blob.slice(textStart, textEnd), q, 66),
        score: cand.score,
        sourceReaderTarget: {
          sourceId: entry.sourceId,
          page: entry.page,
          query: trimmedQuery,
        },
      });
    }
  }

  return [...topPeople, ...topPlaces, ...topEvents, ...topReadings];
}
