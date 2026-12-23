import { collapseWhitespace } from '../../../runtime/parse.js';
import {
  ANY_ARK_RE,
  cleanCitationText,
  extractAllIdentifierStrings,
  extractImageArkFromFields,
  extractImageArkFromLinks,
  extractImageArkFromSourceDescription,
  extractPersistentIdentifiers,
  PID_RE,
  readFiniteNumber,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  shortFactType,
  TREE_PERSON_URL_PID_RE,
} from '../identifiers.js';
import { normalizePlaceText, selectMoreSpecificPlace } from '../normalizerResultHelpers.js';
import {
  buildGedcomXSearchQuery,
  buildPersonWebUrl,
  buildRecordsSearchHint,
  buildSearchWebUrl,
  collectSearchWarnings,
} from '../searchQuery.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  type FsFactSummary,
  type FsSearchHit,
  type FsSearchParams,
  type FsSearchResult,
} from '../types.js';
import { extractFacts, extractVital } from './facts.js';
import {
  extractFieldValueText,
  extractFirstFieldText,
  extractRecordPersonRefId,
  normalizeFieldFilterToken,
  PERSONA_ARK_RE,
} from './fields.js';
import { extractPersonName, replaceUnknownTitlePrefix } from './primitives.js';

export function inferCollectionTitle(
  sourceDescs: readonly Record<string, unknown>[],
  title: string | null,
  citation: string | null,
  extraContainers?: readonly (Record<string, unknown> | null | undefined)[]
): string | null {
  if (extraContainers) {
    for (const container of extraContainers) {
      if (!container) {
        continue;
      }
      const direct =
        readNonEmptyString(container['collectionName']) ?? readNonEmptyString(container['collectionTitle']);
      if (direct) {
        return direct;
      }
    }
  }
  let autoCollectionTitle: string | null = null;
  let genericCollectionTitle: string | null = null;
  for (const sd of sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (!resType.includes('collection')) {
      continue;
    }
    const colTitle = readLocalizedText(sd['titles']);
    if (!colTitle) {
      continue;
    }
    const sdId = readNonEmptyString(sd['id']) ?? '';
    const isAuto = resType.includes('/collection/auto') || sdId.toLowerCase().startsWith('sd_auto_');
    if (isAuto) {
      if (!autoCollectionTitle) {
        autoCollectionTitle = colTitle;
      }
      continue;
    }
    if (COLLECTION_REF_ID_RE.test(sdId)) {
      return colTitle;
    }
    if (!genericCollectionTitle) {
      genericCollectionTitle = colTitle;
    }
  }
  if (genericCollectionTitle) {
    return genericCollectionTitle;
  }
  if (title) {
    const entryMatch = /^Entry for .+?(?:,\s*|\s+in\s+)"([^"]+)"/i.exec(title);
    if (entryMatch?.[1]) {
      return collapseWhitespace(entryMatch[1]);
    }
    const householdMatch = /^Household of .+?(?:,\s*|\s+in\s+)"([^"]+)"/i.exec(title);
    if (householdMatch?.[1]) {
      return collapseWhitespace(householdMatch[1]);
    }
  }
  if (citation) {
    const quotedMatch = /^"([^"]+)"/.exec(citation);
    if (quotedMatch?.[1]) {
      return collapseWhitespace(quotedMatch[1]);
    }
  }
  return autoCollectionTitle;
}

const COLLECTION_URI_PATH_RE = /(?:^|\/)collections?\/(\d+)(?![0-9A-Za-z_-])/i;

const COLLECTION_URI_QUERY_RE = /[?&](?:[fq]\.)?collection(?:_?id)?=(\d+)(?![0-9A-Za-z_-])/i;

export const COLLECTION_REF_ID_RE = /^#?(?:sd_)?c_(\d+)$/i;

const BARE_NUMERIC_ID_RE = /^\d+$/;

function extractCollectionIdFromUri(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const pathMatch = COLLECTION_URI_PATH_RE.exec(raw);
  if (pathMatch?.[1]) {
    return pathMatch[1];
  }
  const queryMatch = COLLECTION_URI_QUERY_RE.exec(raw);
  if (queryMatch?.[1]) {
    return queryMatch[1];
  }
  return null;
}

function extractCollectionIdFromRef(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const refMatch = COLLECTION_REF_ID_RE.exec(raw);
  return refMatch?.[1] ?? null;
}

function extractCollectionIdFromLinks(rawLinks: unknown): string | null {
  const links = readRecord(rawLinks);
  if (!links) {
    return null;
  }
  const directCol = readRecord(links['collection']);
  if (directCol) {
    const href = readNonEmptyString(directCol['href']);
    const fromHref = extractCollectionIdFromUri(href);
    if (fromHref) {
      return fromHref;
    }
    if (href && BARE_NUMERIC_ID_RE.test(href)) {
      return href;
    }
  }
  for (const val of Object.values(links)) {
    const rec = readRecord(val);
    const href = rec ? readNonEmptyString(rec['href']) : null;
    const fromHref = extractCollectionIdFromUri(href);
    if (fromHref) {
      return fromHref;
    }
  }
  return null;
}

function extractCollectionIdFromSourceRefs(rawSources: unknown, mode: 'uri' | 'ref'): string | null {
  for (const src of readRecordArray(rawSources)) {
    const desc = readNonEmptyString(src['description']);
    const descId = readNonEmptyString(src['descriptionId']);
    if (mode === 'uri') {
      const found = extractCollectionIdFromUri(desc) ?? extractCollectionIdFromUri(descId);
      if (found) {
        return found;
      }
    } else {
      const found = extractCollectionIdFromRef(descId) ?? extractCollectionIdFromRef(desc);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function isCollectionFieldToken(token: string): boolean {
  return token === 'collectionid' || token === 'fscollectionid' || token === 'collection';
}

function extractCollectionIdFromFields(rawFields: unknown): string | null {
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    const shortType = rawType ? normalizeFieldFilterToken(shortFactType(rawType)) : '';
    const values = readRecordArray(field['values']);
    const hasCollectionLabel = values.some((v) => {
      const label = readNonEmptyString(v['labelId']);
      return label ? isCollectionFieldToken(normalizeFieldFilterToken(label)) : false;
    });
    if (!isCollectionFieldToken(shortType) && !hasCollectionLabel) {
      continue;
    }
    const text = extractFieldValueText(field);
    if (!text) {
      continue;
    }
    const fromUri = extractCollectionIdFromUri(text);
    if (fromUri) {
      return fromUri;
    }
    if (BARE_NUMERIC_ID_RE.test(text)) {
      return text;
    }
  }
  return null;
}

function extractDirectCollectionProp(container: Record<string, unknown> | null | undefined): string | null {
  if (!container) {
    return null;
  }
  for (const key of ['collectionId', 'collection_id', 'FS_COLLECTION_ID', 'collection'] as const) {
    const raw = container[key];
    if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) {
      return String(raw);
    }
    const text = readNonEmptyString(raw);
    if (!text) {
      continue;
    }
    const fromUri = extractCollectionIdFromUri(text);
    if (fromUri) {
      return fromUri;
    }
    if (BARE_NUMERIC_ID_RE.test(text)) {
      return text;
    }
  }
  return null;
}

export function extractCollectionId(options: {
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly entry?: Record<string, unknown> | null | undefined;
  readonly gedcomx?: Record<string, unknown> | null | undefined;
  readonly persons?: readonly Record<string, unknown>[] | undefined;
  readonly citation?: string | null | undefined;
}): string | null {
  const { sourceDescs, entry, gedcomx, persons = [], citation } = options;
  const entryMeta = readRecord(entry?.['meta']);
  const gedcomxMeta = readRecord(gedcomx?.['meta']);

  // Pass 1: Explicit collection URIs take priority over local description IDs such as sd_c_1.
  for (const sd of sourceDescs) {
    const fromAbout = extractCollectionIdFromUri(readNonEmptyString(sd['about']));
    if (fromAbout) {
      return fromAbout;
    }
    const comp = readRecord(sd['componentOf']);
    if (comp) {
      const fromComp =
        extractCollectionIdFromUri(readNonEmptyString(comp['description'])) ??
        extractCollectionIdFromUri(readNonEmptyString(comp['descriptionId']));
      if (fromComp) {
        return fromComp;
      }
    }
    const fromLinks = extractCollectionIdFromLinks(sd['links']);
    if (fromLinks) {
      return fromLinks;
    }
    for (const ident of extractAllIdentifierStrings(sd)) {
      const fromIdent = extractCollectionIdFromUri(ident);
      if (fromIdent) {
        return fromIdent;
      }
    }
    const fromSources = extractCollectionIdFromSourceRefs(sd['sources'], 'uri');
    if (fromSources) {
      return fromSources;
    }
  }

  for (const container of [gedcomx, entry]) {
    if (!container) {
      continue;
    }
    for (const ident of extractAllIdentifierStrings(container)) {
      const fromIdent = extractCollectionIdFromUri(ident);
      if (fromIdent) {
        return fromIdent;
      }
    }
  }

  const fromContainerLinks =
    extractCollectionIdFromLinks(gedcomx?.['links']) ??
    extractCollectionIdFromLinks(entry?.['links']) ??
    extractCollectionIdFromLinks(gedcomxMeta?.['links']) ??
    extractCollectionIdFromLinks(entryMeta?.['links']);
  if (fromContainerLinks) {
    return fromContainerLinks;
  }

  // Pass 2: Explicit collectionId / FS_COLLECTION_ID properties and GEDCOM X fields.
  const fromDirectProp =
    extractDirectCollectionProp(entry) ??
    extractDirectCollectionProp(entryMeta) ??
    extractDirectCollectionProp(gedcomx) ??
    extractDirectCollectionProp(gedcomxMeta);
  if (fromDirectProp) {
    return fromDirectProp;
  }
  const fromGedcomxFields = extractCollectionIdFromFields(gedcomx?.['fields']);
  if (fromGedcomxFields) {
    return fromGedcomxFields;
  }
  for (const sd of sourceDescs) {
    const fromSdProp = extractDirectCollectionProp(sd) ?? extractDirectCollectionProp(readRecord(sd['meta']));
    if (fromSdProp) {
      return fromSdProp;
    }
    const fromSdFields = extractCollectionIdFromFields(sd['fields']);
    if (fromSdFields) {
      return fromSdFields;
    }
  }
  for (const person of persons) {
    const fromPersonFields = extractCollectionIdFromFields(person['fields']);
    if (fromPersonFields) {
      return fromPersonFields;
    }
  }

  // Pass 3: Structured sd_c_<digits> / c_<digits> references and collection-typed numeric IDs.
  for (const sd of sourceDescs) {
    const comp = readRecord(sd['componentOf']);
    if (comp) {
      const fromCompRef =
        extractCollectionIdFromRef(readNonEmptyString(comp['descriptionId'])) ??
        extractCollectionIdFromRef(readNonEmptyString(comp['description']));
      if (fromCompRef) {
        return fromCompRef;
      }
    }
    const sdId = readNonEmptyString(sd['id']);
    const fromSdRef = extractCollectionIdFromRef(sdId);
    if (fromSdRef) {
      return fromSdRef;
    }
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (resType.includes('collection') && sdId && BARE_NUMERIC_ID_RE.test(sdId)) {
      return sdId;
    }
    const fromSourcesRef = extractCollectionIdFromSourceRefs(sd['sources'], 'ref');
    if (fromSourcesRef) {
      return fromSourcesRef;
    }
  }

  for (const person of persons) {
    const fromPersonSourceRef = extractCollectionIdFromSourceRefs(person['sources'], 'ref');
    if (fromPersonSourceRef) {
      return fromPersonSourceRef;
    }
  }

  // Pass 4: Fallback to explicit collection URL inside citation text.
  return extractCollectionIdFromUri(citation ?? null);
}

function extractFourDigitYear(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const match = /\b(1\d{3}|20\d{2})\b/.exec(raw);
  return match?.[1] ?? null;
}

function extractTreeSearchLifespan(
  primary: Record<string, unknown> | undefined,
  birth: { readonly date: string | null; readonly place: string | null },
  death: { readonly date: string | null; readonly place: string | null }
): string | null {
  const display = primary ? readRecord(primary['display']) : null;
  const displayLifespan = display ? readNonEmptyString(display['lifespan']) : null;
  if (displayLifespan) {
    return displayLifespan;
  }
  const birthYear = extractFourDigitYear(birth.date);
  const deathYear = extractFourDigitYear(death.date);
  if (birthYear && deathYear) {
    return `${birthYear}-${deathYear}`;
  }
  if (birthYear) {
    return `${birthYear}-`;
  }
  if (deathYear) {
    return `-${deathYear}`;
  }
  return null;
}

function extractTreeRefKey(ref: unknown): string | null {
  const raw = extractRecordPersonRefId(ref);
  if (!raw) {
    return null;
  }
  const qIdx = raw.indexOf('?');
  const cleaned = (qIdx === -1 ? raw : raw.slice(0, qIdx)).trim();
  return cleaned ? cleaned.toUpperCase() : null;
}

function collectPersonLookupKeys(person: Record<string, unknown>): string[] {
  const keys: string[] = [];
  const id = readNonEmptyString(person['id'])?.toUpperCase();
  if (id) {
    keys.push(id);
  }
  for (const persistent of extractPersistentIdentifiers(person)) {
    const tail = extractTreeRefKey({ resource: persistent });
    if (tail) {
      keys.push(tail);
    }
  }
  return keys;
}

function extractSearchRelatives(
  gedcomx: Record<string, unknown> | null,
  persons: readonly Record<string, unknown>[],
  primaryKeys: ReadonlySet<string>
): { readonly parents: readonly string[]; readonly spouses: readonly string[] } {
  if (!gedcomx || primaryKeys.size === 0) {
    return { parents: [], spouses: [] };
  }
  const personNameById = new Map<string, string>();
  for (const person of persons) {
    const name = extractPersonName(person);
    if (name === '(unknown name)') {
      continue;
    }
    for (const key of collectPersonLookupKeys(person)) {
      if (!personNameById.has(key)) {
        personNameById.set(key, name);
      }
    }
  }

  const parents: string[] = [];
  const spouses: string[] = [];
  const seenParents = new Set<string>();
  const seenSpouses = new Set<string>();

  const addRelativeName = (target: string[], seen: Set<string>, relId: string | null): void => {
    if (!relId || primaryKeys.has(relId)) {
      return;
    }
    const name = personNameById.get(relId);
    if (!name || seen.has(name)) {
      return;
    }
    seen.add(name);
    target.push(name);
  };

  for (const rel of readRecordArray(gedcomx['relationships'])) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractTreeRefKey(rel['person1']);
    const p2 = extractTreeRefKey(rel['person2']);
    if (type.includes('parentchild')) {
      if (p2 && primaryKeys.has(p2)) {
        addRelativeName(parents, seenParents, p1);
      }
    } else if (type.includes('couple')) {
      if (p1 && primaryKeys.has(p1)) {
        addRelativeName(spouses, seenSpouses, p2);
      } else if (p2 && primaryKeys.has(p2)) {
        addRelativeName(spouses, seenSpouses, p1);
      }
    }
  }

  for (const rel of readRecordArray(gedcomx['childAndParentsRelationships'])) {
    const childId = extractTreeRefKey(rel['child']);
    if (!childId || !primaryKeys.has(childId)) {
      continue;
    }
    const parent1Id = extractTreeRefKey(rel['parent1']) ?? extractTreeRefKey(rel['father']);
    const parent2Id = extractTreeRefKey(rel['parent2']) ?? extractTreeRefKey(rel['mother']);
    addRelativeName(parents, seenParents, parent1Id);
    addRelativeName(parents, seenParents, parent2Id);
  }

  return { parents, spouses };
}

function buildTreeSearchSnippet(
  primary: Record<string, unknown> | undefined,
  birth: { readonly date: string | null; readonly place: string | null },
  death: { readonly date: string | null; readonly place: string | null },
  title: string | null,
  citation: string | null
): string | null {
  const display = primary ? readRecord(primary['display']) : null;
  const lifespan = display ? readNonEmptyString(display['lifespan']) : null;
  const parts: string[] = [];
  if (lifespan) {
    parts.push(lifespan);
  }
  if (birth.date || birth.place) {
    parts.push(`b. ${[birth.date, birth.place].filter(Boolean).join(', ')}`);
  }
  if (death.date || death.place) {
    parts.push(`d. ${[death.date, death.place].filter(Boolean).join(', ')}`);
  }
  if (parts.length > 0) {
    const summary = parts.join(' | ');
    if (summary !== title) {
      return summary;
    }
  }
  if (citation && citation !== title) {
    return citation;
  }
  return null;
}

function extractTreePidFromSearchHit(
  rawEntryId: string | null,
  primary: Record<string, unknown> | undefined,
  linkHref: string | null,
  ark: string | null
): string | null {
  if (rawEntryId && PID_RE.test(rawEntryId.toUpperCase())) {
    return rawEntryId.toUpperCase();
  }
  const primaryId = primary ? readNonEmptyString(primary['id']) : null;
  if (primaryId && PID_RE.test(primaryId.toUpperCase())) {
    return primaryId.toUpperCase();
  }
  if (linkHref) {
    const urlMatch = TREE_PERSON_URL_PID_RE.exec(linkHref);
    if (urlMatch?.[1]) {
      return urlMatch[1].toUpperCase();
    }
  }
  if (ark) {
    const arkPidMatch = /ark:\/61903\/4:1:([A-Za-z0-9]{4}-[A-Za-z0-9]{3})$/i.exec(ark);
    if (arkPidMatch?.[1]) {
      return arkPidMatch[1].toUpperCase();
    }
  }
  return null;
}

function extractCoverageEvent(sourceDescs: readonly Record<string, unknown>[]): {
  readonly type: string | null;
  readonly date: string | null;
  readonly place: string | null;
} | null {
  for (const sd of sourceDescs) {
    for (const cov of readRecordArray(sd['coverage'])) {
      const temporal = readRecord(cov['temporal']);
      const spatial = readRecord(cov['spatial']);
      const date = temporal
        ? (readNonEmptyString(temporal['original']) ??
          extractFirstFieldText(temporal['fields'], 'Date') ??
          readNonEmptyString(temporal['formal']))
        : null;
      const rawPlace = spatial
        ? (readNonEmptyString(spatial['original']) ??
          extractFirstFieldText(spatial['fields'], 'Place') ??
          readNonEmptyString(spatial['description']))
        : null;
      const place = normalizePlaceText(rawPlace);
      if (date !== null || place !== null) {
        const rawRecordType = readNonEmptyString(cov['recordType']);
        return {
          type: rawRecordType ? shortFactType(rawRecordType) : null,
          date,
          place,
        };
      }
    }
  }
  return null;
}

export function pickBestEventFact(facts: readonly FsFactSummary[]): FsFactSummary | null {
  const withDetails = facts.filter((fact) => fact.date !== null || fact.place !== null);
  if (withDetails.length === 0) {
    return null;
  }
  return (
    withDetails.find((fact) => fact.date !== null && fact.place !== null) ??
    withDetails.find((fact) => fact.date !== null) ??
    withDetails[0] ??
    null
  );
}

export function extractPrimarySearchEvent(options: {
  readonly primaryFacts: readonly FsFactSummary[];
  readonly birth: { readonly date: string | null; readonly place: string | null };
  readonly death: { readonly date: string | null; readonly place: string | null };
  readonly gedcomx: Record<string, unknown> | null;
  readonly relationshipFacts?: readonly FsFactSummary[] | undefined;
  readonly sourceDescs: readonly Record<string, unknown>[];
}): {
  readonly type: string | null;
  readonly date: string | null;
  readonly place: string | null;
} {
  const { primaryFacts, birth, death, gedcomx, relationshipFacts, sourceDescs } = options;
  const nonVitalPrimary = primaryFacts.filter((fact) => {
    const lower = fact.type.toLowerCase();
    return lower !== 'birth' && lower !== 'death';
  });
  const bestPrimaryEvent = pickBestEventFact(nonVitalPrimary);
  if (bestPrimaryEvent) {
    return {
      type: bestPrimaryEvent.type,
      date: bestPrimaryEvent.date,
      place: bestPrimaryEvent.place,
    };
  }

  const relFacts: FsFactSummary[] = relationshipFacts ? [...relationshipFacts] : [];
  if (relFacts.length === 0 && gedcomx) {
    for (const rel of readRecordArray(gedcomx['relationships'])) {
      relFacts.push(...extractFacts(rel));
    }
  }
  if (relFacts.length > 0) {
    const bestRelEvent = pickBestEventFact(relFacts);
    if (bestRelEvent) {
      return {
        type: bestRelEvent.type,
        date: bestRelEvent.date,
        place: bestRelEvent.place,
      };
    }
  }

  const coverageEvent = extractCoverageEvent(sourceDescs);
  const coverageTypeLower = coverageEvent?.type?.toLowerCase() ?? null;
  if (
    coverageEvent &&
    coverageTypeLower !== null &&
    coverageTypeLower !== 'birth' &&
    coverageTypeLower !== 'death'
  ) {
    return coverageEvent;
  }

  const deathFact = pickBestEventFact(primaryFacts.filter((f) => f.type.toLowerCase() === 'death'));
  const birthFact = pickBestEventFact(primaryFacts.filter((f) => f.type.toLowerCase() === 'birth'));

  if (coverageTypeLower === 'birth' && (birth.date !== null || birth.place !== null)) {
    return { type: 'Birth', date: birth.date, place: birth.place };
  }
  if (deathFact || death.date !== null || death.place !== null) {
    return {
      type: 'Death',
      date: death.date ?? deathFact?.date ?? null,
      place: selectMoreSpecificPlace(death.place, deathFact?.place ?? null),
    };
  }
  if (birthFact || birth.date !== null || birth.place !== null) {
    return {
      type: 'Birth',
      date: birth.date ?? birthFact?.date ?? null,
      place: selectMoreSpecificPlace(birth.place, birthFact?.place ?? null),
    };
  }
  if (coverageEvent) {
    return coverageEvent;
  }
  return { type: null, date: null, place: null };
}

export function extractSearchHitImageArk(options: {
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly entry?: Record<string, unknown> | null | undefined;
  readonly gedcomx?: Record<string, unknown> | null | undefined;
}): string | null {
  const descById = new Map<string, Record<string, unknown>>();
  for (const sd of options.sourceDescs) {
    const id = readNonEmptyString(sd['id']);
    if (id) {
      descById.set(id, sd);
    }
  }

  // Prefer DigitalArtifact descriptions referenced by the Record sourceDescription in order.
  for (const sd of options.sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (!resType.includes('record')) {
      continue;
    }
    for (const ref of readRecordArray(sd['sources'])) {
      const refId =
        readNonEmptyString(ref['descriptionId']) ??
        readNonEmptyString(ref['description'])?.replace(/^#/, '') ??
        null;
      if (!refId) {
        continue;
      }
      const target = descById.get(refId);
      if (target) {
        const found = extractImageArkFromSourceDescription(target);
        if (found) {
          return found;
        }
      }
    }
  }

  // Next check any DigitalArtifact sourceDescription directly.
  for (const sd of options.sourceDescs) {
    const resType = (readNonEmptyString(sd['resourceType']) ?? '').toLowerCase();
    if (resType.endsWith('/digitalartifact') || resType === 'digitalartifact') {
      const found = extractImageArkFromSourceDescription(sd);
      if (found) {
        return found;
      }
    }
  }

  // Fallback: inspect remaining sourceDescriptions, entry/gedcomx links, and fields.
  for (const sd of options.sourceDescs) {
    const found = extractImageArkFromSourceDescription(sd);
    if (found) {
      return found;
    }
  }

  for (const container of [options.entry, options.gedcomx]) {
    if (!container) {
      continue;
    }
    const found = extractImageArkFromLinks(container);
    if (found) {
      return found;
    }
  }

  return options.gedcomx ? extractImageArkFromFields(options.gedcomx['fields']) : null;
}

export function normalizeSearchResponse(
  payload: unknown,
  params: FsSearchParams,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSearchResult {
  const root = readRecord(payload);
  const entries = root ? readRecordArray(root['entries']) : [];
  const totalRaw = root?.['results'];
  const total = typeof totalRaw === 'number' && Number.isFinite(totalRaw) ? totalRaw : entries.length;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[env].webOrigin;
  const hits: FsSearchHit[] = [];

  for (const entry of entries.slice(0, params.limit)) {
    const content = readRecord(entry['content']);
    const gedcomx = content ? readRecord(content['gedcomx']) : null;
    const persons = gedcomx ? readRecordArray(gedcomx['persons']) : [];
    const rawEntryId = readNonEmptyString(entry['id']);
    const entryPersonaArk =
      rawEntryId && params.scope === 'records'
        ? (PERSONA_ARK_RE.exec(rawEntryId)?.[1] ??
          (/^[A-Za-z0-9._-]+$/.test(rawEntryId) ? `ark:/61903/1:1:${rawEntryId}` : null))
        : null;

    const matchedByArk = entryPersonaArk
      ? persons.find((p) =>
          extractPersistentIdentifiers(p).some((id) =>
            id.toLowerCase().includes(entryPersonaArk.toLowerCase())
          )
        )
      : undefined;
    const matchedByTreeId =
      rawEntryId && params.scope === 'tree'
        ? persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === rawEntryId.toUpperCase())
        : undefined;
    const primary =
      matchedByArk ?? matchedByTreeId ?? persons.find((p) => p['principal'] === true) ?? persons[0];
    const facts = primary ? extractFacts(primary) : [];
    const birth = primary ? extractVital(primary, facts, 'birth') : { date: null, place: null };
    const death = primary ? extractVital(primary, facts, 'death') : { date: null, place: null };
    const entryId =
      rawEntryId ?? (primary ? readNonEmptyString(primary['id']) : null) ?? `hit-${hits.length + 1}`;
    const links = readRecord(entry['links']);
    const personLink = links ? (readRecord(links['person']) ?? readRecord(links['record'])) : null;
    const linkHref = personLink ? readNonEmptyString(personLink['href']) : null;
    const score = readFiniteNumber(entry['score']);
    const confidence = readFiniteNumber(entry['confidence']);

    const sourceDescs = gedcomx ? readRecordArray(gedcomx['sourceDescriptions']) : [];
    let sdTitle: string | null = null;
    let rawCitation: string | null = null;
    const persistentIds: string[] = [];

    for (const sd of sourceDescs) {
      if (!sdTitle) {
        sdTitle = readLocalizedText(sd['titles']);
      }
      if (!rawCitation) {
        rawCitation = readLocalizedText(sd['citations']);
      }
      persistentIds.push(...extractPersistentIdentifiers(sd));
    }

    const resolvedPrimaryName = primary ? extractPersonName(primary) : null;
    const rawTitle = readNonEmptyString(entry['title']) ?? sdTitle;
    const title = replaceUnknownTitlePrefix(rawTitle, resolvedPrimaryName);
    const citation = cleanCitationText(rawCitation);
    const collectionId = extractCollectionId({
      sourceDescs,
      entry,
      gedcomx,
      persons,
      citation,
    });
    const collectionTitle = inferCollectionTitle(sourceDescs, title, citation, [entry, gedcomx]);
    const gedcomxId = gedcomx ? readNonEmptyString(gedcomx['id']) : null;
    const primaryPersistentIds = primary ? extractPersistentIdentifiers(primary) : [];

    const arkSearchCorpus = [
      ...primaryPersistentIds,
      rawEntryId ?? '',
      linkHref ?? '',
      citation ?? '',
      gedcomxId ?? '',
      ...persistentIds,
    ].join(' ');
    const personaArkMatch = PERSONA_ARK_RE.exec(arkSearchCorpus);
    const anyArkMatch = ANY_ARK_RE.exec(arkSearchCorpus);

    let canonicalArk: string | null = null;
    let resolvedUrl: string | null = null;
    let treePid: string | null = null;

    if (params.scope === 'records') {
      canonicalArk = entryPersonaArk ?? personaArkMatch?.[1] ?? anyArkMatch?.[1] ?? null;
      resolvedUrl = canonicalArk ? `${webOrigin}/${canonicalArk}` : linkHref;
    } else {
      canonicalArk = anyArkMatch?.[1] ?? null;
      treePid = extractTreePidFromSearchHit(rawEntryId, primary, linkHref, canonicalArk);
      if (treePid) {
        resolvedUrl = buildPersonWebUrl(env, treePid);
      } else if (linkHref && !/\/platform\//i.test(linkHref)) {
        resolvedUrl = linkHref;
      } else if (canonicalArk) {
        resolvedUrl = `${webOrigin}/${canonicalArk}`;
      } else {
        resolvedUrl = linkHref;
      }
    }

    const primaryEvent = extractPrimarySearchEvent({
      primaryFacts: facts,
      birth,
      death,
      gedcomx,
      sourceDescs,
    });

    const lifespan = params.scope === 'tree' ? extractTreeSearchLifespan(primary, birth, death) : null;
    const living =
      params.scope === 'tree' && primary && typeof primary['living'] === 'boolean' ? primary['living'] : null;
    const primaryRelKeys = new Set<string>();
    if (primary) {
      for (const key of collectPersonLookupKeys(primary)) {
        primaryRelKeys.add(key);
      }
    }
    if (treePid) {
      primaryRelKeys.add(treePid.toUpperCase());
    }
    if (entryPersonaArk) {
      const arkTail = extractTreeRefKey({ resource: entryPersonaArk });
      if (arkTail) {
        primaryRelKeys.add(arkTail);
      }
    }
    const searchRelatives = extractSearchRelatives(gedcomx, persons, primaryRelKeys);

    const snippet =
      params.scope === 'tree'
        ? buildTreeSearchSnippet(primary, birth, death, title, citation)
        : (title ?? citation);

    const imageArk =
      params.scope === 'records' ? extractSearchHitImageArk({ sourceDescs, entry, gedcomx }) : null;

    const safeTitle = scrubNullableSsnText(title);
    const safeCitation = scrubNullableSsnText(citation);
    const safeSnippet = scrubNullableSsnText(snippet);

    hits.push({
      id: entryId,
      pid: treePid,
      living,
      title: safeTitle,
      citation: safeCitation,
      score,
      confidence,
      name: resolvedPrimaryName ?? safeTitle ?? '(untitled hit)',
      lifespan,
      parents: searchRelatives.parents,
      spouses: searchRelatives.spouses,
      birth,
      death,
      birth_date: birth.date,
      birth_place: birth.place,
      death_date: death.date,
      death_place: death.place,
      event_type: primaryEvent.type,
      event_date: primaryEvent.date,
      event_place: primaryEvent.place,
      collection_id: collectionId,
      collection_title: collectionTitle,
      ark: canonicalArk,
      image_ark: imageArk,
      url: resolvedUrl,
      snippet: safeSnippet,
    });
  }

  const hint = buildRecordsSearchHint(params, total);
  return {
    ok: true,
    scope: params.scope,
    query_summary: buildGedcomXSearchQuery(params),
    total,
    returned: hits.length,
    hits,
    warnings: collectSearchWarnings(params, total),
    ...(hint ? { hint } : {}),
    web_url: buildSearchWebUrl(env, params),
    transport,
  };
}
