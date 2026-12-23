import { collapseWhitespace } from '../../../runtime/parse.js';
import {
  cleanCitationText,
  extractAllIdentifierStrings,
  extractArkFromText,
  readLinkHref,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  scrubSsnText,
} from '../identifiers.js';
import { finalizeAncestryResult, finalizeSourcesResult } from '../normalizerResultHelpers.js';
import { buildPersonWebUrl, extractSourceMemoryId } from '../searchQuery.js';
import type {
  FamilySearchAuthMode,
  FamilySearchEnv,
  FsAncestryEntry,
  FsAncestryResult,
  FsSourceItem,
  FsSourcesResult,
} from '../types.js';
import { extractFacts, extractVital } from './facts.js';
import { extractPersonName } from './primitives.js';

const SOURCE_PLACEHOLDER_TITLE_RE = /^(?:<\s*unknown\s*>|unknown|\(untitled source\))[\s,.;:-]*$/i;

const SOURCE_UNKNOWN_PREFIX_RE = /^<\s*unknown\s*>\s*[,;:-]\s*(.+)$/i;

function extractFallbackTitleFromCitation(citation: string | null): string | null {
  if (!citation) {
    return null;
  }
  const cleaned = collapseWhitespace(citation);
  if (!cleaned) {
    return null;
  }
  const quotedMatch = /^["'\u201c]([^"'\u201d]{3,160})["'\u201d]/.exec(cleaned);
  const collection = quotedMatch?.[1]?.replace(/[,.;:\s]+$/, '').trim() || null;
  const entryMatch = /\)\s*,?\s*(Entry for [^.;]{3,120})/i.exec(cleaned);
  const entrySummary = entryMatch?.[1]?.replace(/[,.;:\s]+$/, '').trim() || null;
  if (collection && entrySummary) {
    const combined = `${collection} (${entrySummary})`;
    return combined.length <= 180 ? combined : `${combined.slice(0, 177).trimEnd()}...`;
  }
  if (collection) {
    return collection;
  }
  const stripped = collapseWhitespace(
    cleaned.replace(/\(https?:\/\/[^)]+\)/gi, '').replace(/https?:\/\/\S+/gi, '')
  );
  const firstClause = stripped
    .split(/[.;]\s+/)[0]
    ?.replace(/[,.;:\s]+$/, '')
    .trim();
  if (firstClause && firstClause.length >= 3) {
    return firstClause.length <= 140 ? firstClause : `${firstClause.slice(0, 137).trimEnd()}...`;
  }
  return null;
}

function extractFallbackTitleFromLocator(
  ark: string | null,
  url: string | null,
  memoryId: string | null
): string | null {
  if (ark) {
    if (/^ark:\/61903\/3:1:/i.test(ark)) return `FamilySearch Image (${ark})`;
    if (/^ark:\/61903\/3:2:/i.test(ark)) return `FamilySearch Memory (${ark})`;
    if (/^ark:\/61903\/1:[12]:/i.test(ark)) return `FamilySearch Record (${ark})`;
    return `FamilySearch Source (${ark})`;
  }
  if (memoryId) {
    return `FamilySearch Memory (${memoryId})`;
  }
  if (url) {
    try {
      const parsed = new URL(url);
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      const label = cleanPath && cleanPath !== '/' ? `${parsed.hostname}${cleanPath}` : parsed.hostname;
      return `Source (${label})`;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveSourceTitle(
  rawTitle: string | null,
  citation: string | null,
  ark: string | null,
  url: string | null,
  memoryId: string | null
): string {
  const trimmed = rawTitle ? collapseWhitespace(rawTitle) : null;
  if (trimmed) {
    const unknownPrefix = SOURCE_UNKNOWN_PREFIX_RE.exec(trimmed);
    if (unknownPrefix?.[1]) {
      const suffix = unknownPrefix[1].trim();
      if (suffix && !SOURCE_PLACEHOLDER_TITLE_RE.test(suffix)) {
        return suffix;
      }
    } else if (!SOURCE_PLACEHOLDER_TITLE_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return (
    extractFallbackTitleFromCitation(citation) ??
    extractFallbackTitleFromLocator(ark, url, memoryId) ??
    '(untitled source)'
  );
}

const SOURCE_METADATA_API_PATH_RE = /\/platform\/sources\/descriptions\/[^/?#]+(?:\/|$)/i;

const CITATION_HTTP_URL_RE = /(https?:\/\/[^\s)>"']+)/i;

function isSourceMetadataApiUrl(rawUrl: string): boolean {
  return SOURCE_METADATA_API_PATH_RE.test(rawUrl);
}

function extractUrlFromCitationText(citation: string | null): string | null {
  if (!citation) {
    return null;
  }
  const match = CITATION_HTTP_URL_RE.exec(citation);
  if (!match?.[1]) {
    return null;
  }
  const trimmed = match[1].replace(/[.,;:]+$/, '');
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

export function collectSourceLocatorCandidates(
  containers: readonly (Record<string, unknown> | null | undefined)[],
  citation: string | null
): {
  readonly url: string | null;
  readonly ark: string | null;
  readonly memoryId: string | null;
} {
  const candidates: string[] = [];
  const pushCandidate = (raw: unknown, allowMetadataApi = false): void => {
    const text = readNonEmptyString(raw);
    if (!text) {
      return;
    }
    if (!allowMetadataApi && /^https?:\/\//i.test(text) && isSourceMetadataApiUrl(text)) {
      return;
    }
    candidates.push(text);
  };

  for (const container of containers) {
    if (!container) {
      continue;
    }
    for (const key of [
      'about',
      'url',
      'uri',
      'webUrl',
      'aboutUrl',
      'resource',
      'resourceUrl',
      'sourceUrl',
      'recordUrl',
      'arkUrl',
      'href',
      'ark',
    ]) {
      pushCandidate(container[key]);
    }
    const resourceObj = readRecord(container['resource']);
    if (resourceObj) {
      pushCandidate(resourceObj['about']);
      pushCandidate(resourceObj['url']);
      pushCandidate(resourceObj['uri']);
      pushCandidate(resourceObj['href']);
    }
    const links = readRecord(container['links']);
    if (links) {
      const preferredRels = [
        'record',
        'persona',
        'description',
        'source',
        'web',
        'source-description',
        'artifact',
        'memory',
        'self',
      ];
      for (const rel of preferredRels) {
        pushCandidate(readLinkHref(links, rel));
      }
      for (const [rel, val] of Object.entries(links)) {
        if (preferredRels.includes(rel)) {
          continue;
        }
        const rec = readRecord(val);
        pushCandidate(rec ? rec['href'] : val);
      }
    }
    for (const linkItem of readRecordArray(container['link'])) {
      pushCandidate(linkItem['href']);
    }
    for (const idStr of extractAllIdentifierStrings(container)) {
      pushCandidate(idStr);
    }
  }

  const citationUrl = extractUrlFromCitationText(citation);
  if (citationUrl) {
    pushCandidate(citationUrl);
  }

  let resolvedUrl: string | null = null;
  let ark: string | null = null;
  let memoryId: string | null = null;

  for (const candidate of candidates) {
    if (!resolvedUrl && /^https?:\/\//i.test(candidate)) {
      resolvedUrl = candidate;
    }
    if (!ark) {
      ark = extractArkFromText(candidate);
    }
    if (!memoryId) {
      memoryId = extractSourceMemoryId(candidate);
    }
    if (resolvedUrl && ark && memoryId) {
      break;
    }
  }

  return { url: resolvedUrl, ark, memoryId };
}

export function normalizeSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const sourceRefByDescId = new Map<string, Record<string, unknown>>();
  if (root) {
    for (const person of readRecordArray(root['persons'])) {
      for (const ref of readRecordArray(person['sources'])) {
        const descId =
          readNonEmptyString(ref['descriptionId']) ??
          readNonEmptyString(ref['description'])?.replace(/^#/, '') ??
          null;
        if (descId && !sourceRefByDescId.has(descId)) {
          sourceRefByDescId.set(descId, ref);
        }
      }
    }
  }
  const rawItems: FsSourceItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']) ?? `src-${rawItems.length + 1}`;
    const matchedRef = sourceRefByDescId.get(id);
    const about = readNonEmptyString(desc['about']);
    const rawTitle = readLocalizedText(desc['titles']);
    const citation = cleanCitationText(readLocalizedText(desc['citations']));
    const locator = collectSourceLocatorCandidates([desc, matchedRef], citation);
    const resolvedUrl = locator.url;
    const ark = locator.ark;
    const memoryId = locator.memoryId;
    const title = resolveSourceTitle(rawTitle, citation, ark, resolvedUrl, memoryId);
    if (about === `#${pid}` && !citation && title === '(untitled source)') {
      continue;
    }
    const notes: string[] = [];
    for (const note of readRecordArray(desc['notes'])) {
      const text = readNonEmptyString(note['text']);
      if (text) {
        notes.push(text);
      }
    }
    const attribution = readRecord(desc['attribution']) ?? readRecord(matchedRef?.['attribution']);
    const modifiedRaw = attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    rawItems.push({
      id,
      title: scrubSsnText(title),
      citation: scrubNullableSsnText(citation),
      url: resolvedUrl,
      ark,
      memory_id: memoryId,
      notes: notes.map((note) => scrubSsnText(note)),
      modified,
    });
  }

  return finalizeSourcesResult(rawItems, pid, limit, env, transport);
}

export function parseStrictAscendancyNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return parsed >= 1 ? parsed : null;
    }
  }
  return null;
}

export function normalizeAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  const ancestors: FsAncestryEntry[] = [];

  for (const person of persons) {
    const personPid = readNonEmptyString(person['id'])?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascNum = parseStrictAscendancyNumber(display?.['ascendancyNumber']);
    if (ascNum === null) {
      continue;
    }
    const generation = Math.floor(Math.log2(ascNum)) + 1;
    const facts = extractFacts(person);
    const birth = extractVital(person, facts, 'birth');
    const death = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractPersonName(person),
      living: person['living'] === true,
      lifespan: display ? readNonEmptyString(display['lifespan']) : null,
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      url: buildPersonWebUrl(env, personPid),
    });
  }

  return finalizeAncestryResult(ancestors, pid, generations, env, transport);
}
