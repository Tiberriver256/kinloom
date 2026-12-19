import {
  collectSourceLocatorCandidates,
  deduplicateSourceItems,
  extractArtifactMetadataFields,
  extractFacts,
  extractNameFromForm,
  extractPersonName,
  extractResourceId,
  extractVital,
  normalizeMemoriesResponse,
  normalizeMemoryType,
  normalizePersonResponse,
  normalizePlaceText,
  normalizeSourcesResponse,
  parseStrictAscendancyNumber,
  readBinaryCandidateUrl,
  resolveSourceTitle,
  selectMemoryArtifactUrl,
  selectMemoryThumbnailUrl,
  selectMoreSpecificPlace,
  selectMostSpecificFactPlace,
} from './gedcomxNormalizers.js';
import {
  cleanCitationText,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  scrubSsnText,
  shortFactType,
} from './identifiers.js';
import {
  buildAncestryWebUrl,
  buildMemoriesWebUrl,
  buildPersonWebUrl,
  buildSourcesWebUrl,
} from './searchQuery.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_WARNING,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FsAncestryEntry,
  type FsAncestryResult,
  type FsFactSummary,
  type FsMemoriesResult,
  type FsMemoryItem,
  type FsPersonResult,
  type FsRelatedPerson,
  type FsSourceItem,
  type FsSourcesResult,
  type FsSpouseSummary,
} from './types.js';

const DATE_TEXT_KEYS = [
  'originalText',
  'original',
  'localizedText',
  'localized',
  'formal',
  'text',
  'value',
] as const;

const PLACE_TEXT_KEYS = ['originalText', 'original', 'localizedText', 'localized', 'text', 'value'] as const;

function readFlexibleText(value: unknown, keys: readonly string[]): string | null {
  const direct = readNonEmptyString(value);
  if (direct) {
    return direct;
  }
  const rec = readRecord(value);
  if (!rec) {
    return null;
  }
  for (const key of keys) {
    const candidate = readNonEmptyString(rec[key]);
    if (candidate) {
      return candidate;
    }
  }
  return null;
}

function normalizeGenderLabel(raw: unknown): string | null {
  const rec = readRecord(raw);
  const str = readNonEmptyString(rec ? rec['type'] : raw);
  if (!str) {
    return null;
  }
  const short = shortFactType(str);
  const lower = short.toLowerCase();
  if (lower === 'male') return 'Male';
  if (lower === 'female') return 'Female';
  if (lower === 'unknown') return 'Unknown';
  return short;
}

function extractServicePersonName(person: Record<string, unknown>): string {
  const direct =
    readNonEmptyString(person['name']) ??
    readNonEmptyString(person['fullName']) ??
    readNonEmptyString(person['displayName']);
  if (direct) {
    return direct;
  }
  const details = readRecord(person['details']);
  const detailsName = details
    ? (readNonEmptyString(details['name']) ?? readNonEmptyString(details['fullName']))
    : null;
  if (detailsName) {
    return detailsName;
  }
  const nameConclusion = readRecord(person['nameConclusion']);
  const conclusionDetails = nameConclusion ? readRecord(nameConclusion['details']) : null;
  if (conclusionDetails) {
    for (const form of readRecordArray(conclusionDetails['nameForms'])) {
      const candidate = extractNameFromForm(form);
      if (candidate) {
        return candidate;
      }
    }
  }
  return extractPersonName(person);
}

function extractServiceVital(
  container: Record<string, unknown>,
  field: 'birth' | 'death' | 'burial'
): { readonly date: string | null; readonly place: string | null } {
  const rawVital = readRecord(container[field]) ?? readRecord(container[`${field}Conclusion`]);
  const vitalDetails = (rawVital ? readRecord(rawVital['details']) : null) ?? rawVital;
  const date =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['date'], DATE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['dateText']))
      : null) ?? readNonEmptyString(container[`${field}Date`]);
  const rawPlace =
    (vitalDetails
      ? (readFlexibleText(vitalDetails['place'], PLACE_TEXT_KEYS) ??
        readNonEmptyString(vitalDetails['placeText']))
      : null) ?? readNonEmptyString(container[`${field}Place`]);
  return { date, place: normalizePlaceText(rawPlace) };
}

function extractServiceFacts(container: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  const rawFacts = [...readRecordArray(container['facts']), ...readRecordArray(container['otherFacts'])];
  for (const rawFact of rawFacts) {
    const details = readRecord(rawFact['details']) ?? rawFact;
    const rawType =
      readNonEmptyString(rawFact['type']) ?? readNonEmptyString(rawFact['conclusionType']) ?? 'Fact';
    const date = readFlexibleText(details['date'], DATE_TEXT_KEYS) ?? readNonEmptyString(details['dateText']);
    const rawPlace =
      readFlexibleText(details['place'], PLACE_TEXT_KEYS) ?? readNonEmptyString(details['placeText']);
    const place = normalizePlaceText(rawPlace);
    const value = readNonEmptyString(details['value']) ?? readNonEmptyString(details['description']);
    facts.push({ type: shortFactType(rawType), date, place, value });
  }
  return facts;
}

function extractServiceMarriage(container: Record<string, unknown>): {
  readonly date: string | null;
  readonly place: string | null;
} {
  const facts = extractServiceFacts(container);
  const marriageFacts = facts.filter((fact) => fact.type.toLowerCase() === 'marriage');
  let date = marriageFacts.find((fact) => fact.date !== null)?.date ?? null;
  let place = selectMostSpecificFactPlace(marriageFacts);

  for (const candidateKey of ['marriage', 'marriageEvent', 'marriageFact', 'event'] as const) {
    const node = readRecord(container[candidateKey]);
    if (!node) {
      continue;
    }
    const nodeType = (readNonEmptyString(node['type']) ?? '').toLowerCase();
    if (candidateKey === 'event' && nodeType && !nodeType.includes('marriage')) {
      continue;
    }
    const details = readRecord(node['details']) ?? node;
    const nodeDate =
      readFlexibleText(details['date'], DATE_TEXT_KEYS) ?? readNonEmptyString(details['dateText']);
    const nodePlace = normalizePlaceText(
      readFlexibleText(details['place'], PLACE_TEXT_KEYS) ?? readNonEmptyString(details['placeText'])
    );
    date = date ?? nodeDate;
    place = selectMoreSpecificPlace(place, nodePlace);
  }

  const directDate = readFlexibleText(container['marriageDate'], DATE_TEXT_KEYS);
  const directPlace = normalizePlaceText(readFlexibleText(container['marriagePlace'], PLACE_TEXT_KEYS));
  return {
    date: date ?? directDate,
    place: selectMoreSpecificPlace(place, directPlace),
  };
}

function parseServiceRelativeMeta(
  raw: unknown,
  targetPid: string
): {
  readonly pid: string;
  readonly name: string | null;
  readonly living: boolean | null;
  readonly lifespan: string | null;
} | null {
  const rec = readRecord(raw);
  if (!rec) {
    return null;
  }
  const relPid = (
    readNonEmptyString(rec['id']) ??
    readNonEmptyString(rec['personId']) ??
    extractResourceId(rec)
  )?.toUpperCase();
  if (!relPid || relPid === targetPid) {
    return null;
  }
  const extractedName = extractServicePersonName(rec);
  const details = readRecord(rec['details']) ?? rec;
  const display = readRecord(rec['display']);
  const living =
    typeof rec['living'] === 'boolean'
      ? rec['living']
      : typeof rec['isLiving'] === 'boolean'
        ? rec['isLiving']
        : typeof details['living'] === 'boolean'
          ? details['living']
          : typeof details['isLiving'] === 'boolean'
            ? details['isLiving']
            : null;
  const lifespan =
    readNonEmptyString(rec['lifeSpan']) ??
    readNonEmptyString(rec['lifespan']) ??
    readNonEmptyString(details['lifeSpan']) ??
    readNonEmptyString(details['lifespan']) ??
    (display ? readNonEmptyString(display['lifespan']) : null);
  return {
    pid: relPid,
    name: extractedName === '(unknown name)' ? null : extractedName,
    living,
    lifespan,
  };
}

function addServiceSpouse(
  map: Map<string, FsSpouseSummary>,
  raw: unknown,
  targetPid: string,
  marriage: { readonly date: string | null; readonly place: string | null }
): void {
  const meta = parseServiceRelativeMeta(raw, targetPid);
  if (!meta) {
    return;
  }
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
    ...meta,
    relationship: 'spouse',
    marriage_date: marriage.date,
    marriage_place: marriage.place,
  });
}

function addServiceRelatedPerson(
  map: Map<string, FsRelatedPerson>,
  raw: unknown,
  targetPid: string,
  relationship: 'parent' | 'child'
): void {
  const meta = parseServiceRelativeMeta(raw, targetPid);
  if (!meta || map.has(meta.pid)) {
    return;
  }
  map.set(meta.pid, {
    ...meta,
    relationship,
  });
}

export function normalizeServicePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  if (root && readRecordArray(root['persons']).length > 0) {
    return normalizePersonResponse(root, pid, env, transport);
  }

  const data = (root ? readRecord(root['data']) : null) ?? root;
  const personNode = (data ? readRecord(data['person']) : null) ?? data;
  if (
    !data ||
    !personNode ||
    !(
      personNode['id'] ||
      personNode['personId'] ||
      personNode['name'] ||
      personNode['fullName'] ||
      personNode['nameConclusion'] ||
      personNode['details'] ||
      personNode['facts'] ||
      personNode['birth'] ||
      personNode['death'] ||
      personNode['burial']
    )
  ) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const details = readRecord(personNode['details']) ?? personNode;
  const targetPid = (
    readNonEmptyString(personNode['id']) ??
    readNonEmptyString(personNode['personId']) ??
    readNonEmptyString(data['id']) ??
    pid
  ).toUpperCase();
  const living =
    personNode['living'] === true || personNode['isLiving'] === true || details['living'] === true;
  const lifespan =
    readNonEmptyString(personNode['lifeSpan']) ??
    readNonEmptyString(personNode['lifespan']) ??
    readNonEmptyString(details['lifeSpan']) ??
    readNonEmptyString(details['lifespan']);

  const facts = extractServiceFacts(personNode);
  if (details !== personNode) {
    facts.push(...extractServiceFacts(details));
  }

  const birthVital = extractServiceVital(details, 'birth');
  const deathVital = extractServiceVital(details, 'death');
  const burialVital = extractServiceVital(details, 'burial');

  const vitalEntries: readonly {
    readonly type: 'Birth' | 'Death' | 'Burial';
    readonly vital: { readonly date: string | null; readonly place: string | null };
  }[] = [
    { type: 'Birth', vital: birthVital },
    { type: 'Death', vital: deathVital },
    { type: 'Burial', vital: burialVital },
  ];
  for (const entry of vitalEntries) {
    if (
      (entry.vital.date || entry.vital.place) &&
      !facts.some((fact) => fact.type.toLowerCase() === entry.type.toLowerCase())
    ) {
      facts.push({
        type: entry.type,
        date: entry.vital.date,
        place: entry.vital.place,
        value: null,
      });
    }
  }

  const birthFacts = facts.filter((f) => f.type.toLowerCase() === 'birth');
  const deathFacts = facts.filter((f) => f.type.toLowerCase() === 'death');
  const birth = {
    date: birthVital.date ?? birthFacts.find((f) => f.date !== null)?.date ?? null,
    place: selectMoreSpecificPlace(birthVital.place, selectMostSpecificFactPlace(birthFacts)),
  };
  const death = {
    date: deathVital.date ?? deathFacts.find((f) => f.date !== null)?.date ?? null,
    place: selectMoreSpecificPlace(deathVital.place, selectMostSpecificFactPlace(deathFacts)),
  };

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsSpouseSummary>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  for (const item of [...readRecordArray(data['parents']), ...readRecordArray(data['familiesAsChild'])]) {
    const coupleKeys = ['parent1', 'parent2', 'father', 'mother', 'husband', 'wife'] as const;
    const nestedParents = readRecordArray(item['parents']);
    let foundNested = false;
    for (const key of coupleKeys) {
      if (item[key]) {
        addServiceRelatedPerson(parentsMap, item[key], targetPid, 'parent');
        foundNested = true;
      }
    }
    for (const parent of nestedParents) {
      addServiceRelatedPerson(parentsMap, parent, targetPid, 'parent');
      foundNested = true;
    }
    if (!foundNested) {
      addServiceRelatedPerson(parentsMap, item, targetPid, 'parent');
    }
  }

  for (const item of [
    ...readRecordArray(data['spouses']),
    ...readRecordArray(data['familiesAsParent']),
    ...readRecordArray(data['families']),
  ]) {
    const marriage = extractServiceMarriage(item);
    const partnerKeys = ['spouse', 'husband', 'wife', 'parent1', 'parent2'] as const;
    let foundPartner = false;
    for (const key of partnerKeys) {
      if (item[key]) {
        addServiceSpouse(spousesMap, item[key], targetPid, marriage);
        foundPartner = true;
      }
    }
    if (!foundPartner) {
      addServiceSpouse(spousesMap, item, targetPid, marriage);
    }
    for (const child of readRecordArray(item['children'])) {
      addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
    }
  }

  for (const child of readRecordArray(data['children'])) {
    addServiceRelatedPerson(childrenMap, child, targetPid, 'child');
  }

  return {
    ok: true,
    id: targetPid,
    pid: targetPid,
    name: extractServicePersonName(personNode),
    gender: normalizeGenderLabel(personNode['gender'] ?? details['gender']),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan,
    birth,
    death,
    facts,
    parents: [...parentsMap.values()],
    spouses: [...spousesMap.values()],
    children: [...childrenMap.values()],
    url: buildPersonWebUrl(env, targetPid),
    transport,
  };
}

export function normalizeServiceSourcesResponse(
  payload: unknown,
  pid: string,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsSourcesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(root, pid, limit, env, transport);
  }
  if (data && readRecordArray(data['sourceDescriptions']).length > 0) {
    return normalizeSourcesResponse(data, pid, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['sources'] ??
          data?.['sourceReferences'] ??
          data?.['source-references'] ??
          root?.['sources'] ??
          root?.['sourceReferences'] ??
          root?.['source-references'] ??
          root?.['data']
      );

  const normalizedItems: FsSourceItem[] = [];
  for (const entry of rawItems) {
    const nestedDesc = readRecord(entry['sourceDescription']) ?? readRecord(entry['description']);
    const id =
      readNonEmptyString(entry['id']) ??
      readNonEmptyString(entry['sourceId']) ??
      readNonEmptyString(entry['descriptionId']) ??
      readNonEmptyString(nestedDesc?.['id']) ??
      `src-${normalizedItems.length + 1}`;
    const rawTitle = readLocalizedText(
      entry['title'] ??
        entry['titles'] ??
        entry['sourceTitle'] ??
        nestedDesc?.['title'] ??
        nestedDesc?.['titles']
    );
    const citation = cleanCitationText(
      readLocalizedText(
        entry['citation'] ??
          entry['citations'] ??
          entry['sourceCitation'] ??
          nestedDesc?.['citation'] ??
          nestedDesc?.['citations']
      )
    );
    const notes: string[] = [];
    const rawNotes = entry['notes'] ?? nestedDesc?.['notes'];
    if (Array.isArray(rawNotes)) {
      for (const note of rawNotes) {
        const direct = readNonEmptyString(note);
        if (direct) {
          notes.push(direct);
          continue;
        }
        const rec = readRecord(note);
        const text = rec ? readNonEmptyString(rec['text']) : null;
        if (text) {
          notes.push(text);
        }
      }
    } else {
      const singleNote = readNonEmptyString(entry['note'] ?? nestedDesc?.['note']);
      if (singleNote) {
        notes.push(singleNote);
      }
    }
    const attribution = readRecord(entry['attribution']) ?? readRecord(nestedDesc?.['attribution']);
    const modifiedRaw =
      entry['modified'] ??
      entry['modifiedDate'] ??
      nestedDesc?.['modified'] ??
      nestedDesc?.['modifiedDate'] ??
      attribution?.['modified'];
    const modified =
      typeof modifiedRaw === 'number' && Number.isFinite(modifiedRaw)
        ? new Date(modifiedRaw).toISOString()
        : readNonEmptyString(modifiedRaw);

    const locator = collectSourceLocatorCandidates([entry, nestedDesc], citation);
    const resolvedUrl = locator.url;
    const ark = locator.ark;
    const memoryId = locator.memoryId;
    const title = resolveSourceTitle(rawTitle, citation, ark, resolvedUrl, memoryId);
    normalizedItems.push({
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

  const items = deduplicateSourceItems(normalizedItems);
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

export function normalizeServiceAncestryResponse(
  payload: unknown,
  pid: string,
  generations: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsAncestryResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  const rawCollection =
    data?.['persons'] ??
    data?.['ancestors'] ??
    data?.['ahnentafel'] ??
    root?.['persons'] ??
    root?.['ancestors'] ??
    root?.['ahnentafel'];

  const entries: Array<{ readonly person: Record<string, unknown>; readonly fallbackAsc: number | null }> =
    [];
  if (Array.isArray(rawCollection)) {
    for (const person of readRecordArray(rawCollection)) {
      entries.push({ person, fallbackAsc: null });
    }
  } else {
    const mapRecord = readRecord(rawCollection);
    if (mapRecord) {
      for (const [key, val] of Object.entries(mapRecord)) {
        const rec = readRecord(val);
        if (!rec) {
          continue;
        }
        const fallbackAsc = /^\d+$/.test(key) ? Number.parseInt(key, 10) : null;
        entries.push({ person: rec, fallbackAsc });
      }
    }
  }

  const ancestors: FsAncestryEntry[] = [];
  for (const { person, fallbackAsc } of entries) {
    const personPid = (
      readNonEmptyString(person['id']) ?? readNonEmptyString(person['personId'])
    )?.toUpperCase();
    if (!personPid) {
      continue;
    }
    const display = readRecord(person['display']);
    const ascNum = parseStrictAscendancyNumber(
      person['ascendancyNumber'] ?? person['ahnentafel'] ?? display?.['ascendancyNumber'] ?? fallbackAsc
    );
    if (ascNum === null) {
      continue;
    }
    const genRaw = person['generation'];
    const generation =
      typeof genRaw === 'number' && Number.isInteger(genRaw) && genRaw >= 1
        ? genRaw
        : Math.floor(Math.log2(ascNum)) + 1;
    const facts = extractFacts(person);
    const serviceBirth = extractServiceVital(person, 'birth');
    const serviceDeath = extractServiceVital(person, 'death');
    const gedcomBirth = extractVital(person, facts, 'birth');
    const gedcomDeath = extractVital(person, facts, 'death');

    ancestors.push({
      ascendancy_number: ascNum,
      generation,
      pid: personPid,
      name: extractServicePersonName(person),
      living: person['living'] === true || person['isLiving'] === true,
      lifespan:
        readNonEmptyString(person['lifeSpan']) ??
        readNonEmptyString(person['lifespan']) ??
        (display ? readNonEmptyString(display['lifespan']) : null),
      birth_date: serviceBirth.date ?? gedcomBirth.date,
      birth_place: selectMoreSpecificPlace(serviceBirth.place, gedcomBirth.place),
      death_date: serviceDeath.date ?? gedcomDeath.date,
      death_place: selectMoreSpecificPlace(serviceDeath.place, gedcomDeath.place),
      url: buildPersonWebUrl(env, personPid),
    });
  }

  ancestors.sort((a, b) => a.ascendancy_number - b.ascendancy_number);
  const containsLiving = ancestors.some((a) => a.living);

  return {
    ok: true,
    pid,
    generations,
    contains_living: containsLiving,
    living_warning: containsLiving ? FAMILYSEARCH_LIVING_WARNING : null,
    ancestors,
    url: buildAncestryWebUrl(env, pid),
    transport,
  };
}

export function normalizeServiceMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const data = root ? readRecord(root['data']) : null;
  if (root && readRecordArray(root['sourceDescriptions']).length > 0) {
    return normalizeMemoriesResponse(root, pid, filterType, limit, env, transport);
  }

  const rawItems = Array.isArray(payload)
    ? readRecordArray(payload)
    : readRecordArray(
        data?.['memories'] ??
          data?.['artifacts'] ??
          data?.['items'] ??
          root?.['memories'] ??
          root?.['artifacts'] ??
          root?.['items'] ??
          root?.['data']
      );

  const allItems: FsMemoryItem[] = [];
  for (const item of rawItems) {
    const rawId = item['id'] ?? item['artifactId'] ?? item['memoryId'];
    const id =
      typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : readNonEmptyString(rawId);
    if (!id) {
      continue;
    }
    const contentType =
      readNonEmptyString(item['contentType']) ??
      readNonEmptyString(item['mediaType']) ??
      readNonEmptyString(item['mimeType']);
    const resourceType =
      readNonEmptyString(item['category']) ??
      readNonEmptyString(item['artifactType']) ??
      readNonEmptyString(item['type']) ??
      readNonEmptyString(item['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(item['links']);
    const memoryLink = links ? readRecord(links['memory']) : null;
    const artifactUrl =
      readBinaryCandidateUrl(item['artifactUrl']) ??
      readBinaryCandidateUrl(item['originalUrl']) ??
      readBinaryCandidateUrl(item['url']) ??
      selectMemoryArtifactUrl(item);
    const thumbnailUrl = selectMemoryThumbnailUrl(item);
    const meta = extractArtifactMetadataFields(item);
    const pageUrl =
      readNonEmptyString(item['pageUrl']) ??
      readNonEmptyString(item['memoryUrl']) ??
      (memoryLink ? readNonEmptyString(memoryLink['href']) : null) ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(item['title'] ?? item['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      thumbnail_url: thumbnailUrl,
      width: meta.width,
      height: meta.height,
      size: meta.size,
      filename: meta.filename,
      description: readLocalizedText(item['description'] ?? item['descriptions']),
    });
  }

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
