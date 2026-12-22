import { collapseWhitespace } from '../../runtime/parse.js';
import { scrubNullableSsnText, scrubSsnText } from './identifiers.js';
import {
  buildAncestryWebUrl,
  buildMemoriesWebUrl,
  buildPersonWebUrl,
  buildSourcesWebUrl,
} from './searchQuery.js';
import {
  FAMILYSEARCH_LIVING_WARNING,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  type FamilySearchMemoryFilter,
  type FsAncestryEntry,
  type FsAncestryResult,
  type FsMemoriesResult,
  type FsMemoryItem,
  type FsPersonResult,
  type FsRelatedPerson,
  type FsSourceItem,
  type FsSourcesResult,
  type FsSpouseSummary,
} from './types.js';

const GENERIC_COUNTRY_PLACES = new Set([
  'united states',
  'united states of america',
  'usa',
  'u.s.a.',
  'u.s.',
  'us',
  'canada',
  'mexico',
  'united kingdom',
  'great britain',
  'england',
  'scotland',
  'wales',
  'ireland',
  'northern ireland',
  'germany',
  'france',
  'italy',
  'spain',
  'portugal',
  'netherlands',
  'the netherlands',
  'holland',
  'belgium',
  'switzerland',
  'austria',
  'poland',
  'sweden',
  'norway',
  'denmark',
  'finland',
  'russia',
  'ukraine',
  'czechia',
  'czech republic',
  'hungary',
  'greece',
  'australia',
  'new zealand',
  'china',
  'japan',
  'india',
  'brazil',
  'argentina',
  'south africa',
]);

export function normalizePlaceText(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const segments = raw
    .split(',')
    .map((part) => collapseWhitespace(part))
    .filter((part) => part.length > 0);
  return segments.length > 0 ? segments.join(', ') : null;
}

export function selectMoreSpecificPlace(
  displayPlace: string | null,
  factPlace: string | null
): string | null {
  const cleanDisplay = normalizePlaceText(displayPlace);
  const cleanFact = normalizePlaceText(factPlace);
  if (!cleanDisplay) {
    return cleanFact;
  }
  if (!cleanFact) {
    return cleanDisplay;
  }
  const displaySegments = cleanDisplay.split(', ');
  const factSegments = cleanFact.split(', ');
  if (
    displaySegments.length === 1 &&
    GENERIC_COUNTRY_PLACES.has(cleanDisplay.toLowerCase()) &&
    factSegments.length > 1
  ) {
    return cleanFact;
  }
  return cleanDisplay;
}

function normalizeSourceUrlForDedupe(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const sortedParams = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    const query = new URLSearchParams(sortedParams).toString();
    return `${parsed.origin.toLowerCase()}${cleanPath}${query ? `?${query}` : ''}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

function mergeDuplicateSourceItem(existing: FsSourceItem, incoming: FsSourceItem): FsSourceItem {
  const seenNotes = new Set(existing.notes.map((n) => collapseWhitespace(n).toLowerCase()));
  const mergedNotes = [...existing.notes];
  for (const note of incoming.notes) {
    const key = collapseWhitespace(note).toLowerCase();
    if (key && !seenNotes.has(key)) {
      seenNotes.add(key);
      mergedNotes.push(note);
    }
  }
  return {
    id: existing.id,
    title: existing.title,
    citation: existing.citation ?? incoming.citation,
    url: existing.url ?? incoming.url,
    ark: existing.ark ?? incoming.ark,
    memory_id: existing.memory_id ?? incoming.memory_id,
    notes: mergedNotes,
    modified: existing.modified ?? incoming.modified,
  };
}

export function deduplicateSourceItems(items: readonly FsSourceItem[]): FsSourceItem[] {
  const deduped: FsSourceItem[] = [];
  const indexByLocatorTitle = new Map<string, number[]>();
  const seenUnlocated = new Set<string>();

  for (const item of items) {
    const normTitle = collapseWhitespace(item.title).toLowerCase();
    const normCitation = item.citation ? collapseWhitespace(item.citation).toLowerCase() : '';
    const locator = item.ark
      ? `ark:${item.ark.toLowerCase()}`
      : item.memory_id
        ? `mem:${item.memory_id.toLowerCase()}`
        : item.url
          ? `url:${normalizeSourceUrlForDedupe(item.url)}`
          : null;

    if (locator === null) {
      const notesKey = item.notes.map((n) => collapseWhitespace(n).toLowerCase()).join('\0');
      const key = `${normTitle}\0${normCitation}\0${notesKey}`;
      if (seenUnlocated.has(key)) {
        continue;
      }
      seenUnlocated.add(key);
      deduped.push(item);
      continue;
    }

    const bucketKey = `${locator}\0${normTitle}`;
    const candidateIndices = indexByLocatorTitle.get(bucketKey);
    let merged = false;
    if (candidateIndices) {
      for (const idx of candidateIndices) {
        const existing = deduped[idx];
        if (!existing) {
          continue;
        }
        const existingCitation = existing.citation ? collapseWhitespace(existing.citation).toLowerCase() : '';
        if (existingCitation === normCitation || !existingCitation || !normCitation) {
          deduped[idx] = mergeDuplicateSourceItem(existing, item);
          merged = true;
          break;
        }
      }
    }
    if (!merged) {
      const nextIdx = deduped.length;
      deduped.push(item);
      if (candidateIndices) {
        candidateIndices.push(nextIdx);
      } else {
        indexByLocatorTitle.set(bucketKey, [nextIdx]);
      }
    }
  }

  return deduped;
}

export function upsertSpouseSummary(
  map: Map<string, FsSpouseSummary>,
  meta: Omit<FsRelatedPerson, 'relationship'>,
  marriage: { readonly date: string | null; readonly place: string | null }
): void {
  const existing = map.get(meta.pid);
  if (existing) {
    map.set(meta.pid, {
      ...existing,
      marriage_date: existing.marriage_date ?? marriage.date,
      marriage_place: selectMoreSpecificPlace(existing.marriage_place, marriage.place),
    });
    return;
  }
  map.set(meta.pid, {
    pid: meta.pid,
    name: meta.name,
    relationship: 'spouse',
    living: meta.living,
    lifespan: meta.lifespan,
    marriage_date: marriage.date,
    marriage_place: marriage.place,
  });
}

export function finalizePersonResult(
  fields: Omit<FsPersonResult, 'ok' | 'id' | 'living_warning' | 'url' | 'requested_pid' | 'redirected_from'>,
  env: FamilySearchEnv
): FsPersonResult {
  return {
    ok: true,
    id: fields.pid,
    pid: fields.pid,
    name: fields.name,
    gender: fields.gender,
    living: fields.living,
    living_warning: fields.living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan: fields.lifespan,
    birth: fields.birth,
    death: fields.death,
    facts: fields.facts,
    parents: fields.parents,
    spouses: fields.spouses,
    children: fields.children,
    url: buildPersonWebUrl(env, fields.pid),
    transport: fields.transport,
  };
}

export function buildScrubbedSourceItem(item: FsSourceItem): FsSourceItem {
  return {
    ...item,
    title: scrubSsnText(item.title),
    citation: scrubNullableSsnText(item.citation),
    notes: item.notes.map((note) => scrubSsnText(note)),
  };
}

export function finalizeSourcesResult(
  rawItems: readonly FsSourceItem[],
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const items = deduplicateSourceItems(rawItems);
  const sources = items.slice(0, limit);
  return {
    ok: true,
    pid,
    total: items.length,
    truncated: sources.length < items.length,
    sources,
    url: buildSourcesWebUrl(env, pid),
    transport,
  };
}

export function finalizeAncestryResult(
  ancestors: readonly FsAncestryEntry[],
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const sorted = [...ancestors].sort((a, b) => a.ascendancy_number - b.ascendancy_number);
  const containsLiving = sorted.some((a) => a.living);
  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors: sorted,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

export function buildMemoryItem(
  input: Omit<FsMemoryItem, 'title' | 'width' | 'height' | 'size' | 'filename'> & {
    readonly title: string | null;
    readonly meta: Pick<FsMemoryItem, 'width' | 'height' | 'size' | 'filename'>;
  }
): FsMemoryItem {
  return {
    id: input.id,
    title: input.title ?? '(untitled memory)',
    media_type: input.media_type,
    content_type: input.content_type,
    url: input.url,
    artifact_url: input.artifact_url,
    thumbnail_url: input.thumbnail_url,
    width: input.meta.width,
    height: input.meta.height,
    size: input.meta.size,
    filename: input.meta.filename,
    description: input.description,
  };
}

export function finalizeMemoriesResult(
  allItems: readonly FsMemoryItem[],
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const filtered =
    filterType === 'all' ? allItems : allItems.filter((item) => item.media_type === filterType);
  const memories = filtered.slice(0, limit);
  return {
    ok: true,
    pid,
    filter_type: filterType,
    total: filtered.length,
    truncated: memories.length < filtered.length,
    memories,
    url: buildMemoriesWebUrl(env, pid),
    transport,
  };
}
