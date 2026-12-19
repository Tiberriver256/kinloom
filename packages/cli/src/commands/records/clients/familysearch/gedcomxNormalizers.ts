import { collapseWhitespace } from '../../runtime/parse.js';
import { isPlainRecord } from '../../runtime/primitives.js';
import {
  ANY_ARK_RE,
  COMPOUND_DGS_SUFFIX_RE,
  cleanCitationText,
  containsEmbeddedSsn,
  DGS_CHILD_NAME_RE,
  extractAllIdentifierStrings,
  extractArkFromText,
  extractImageArkFromFields,
  extractImageArkFromLinks,
  extractImageArkFromSourceDescription,
  extractPersistentIdentifiers,
  IMAGE_ARK_RE,
  isSensitiveSsnValue,
  normalizeDgsNumber,
  PID_RE,
  readFiniteNumber,
  readLinkHref,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  scrubSsnText,
  shortFactType,
  TREE_PERSON_URL_PID_RE,
} from './identifiers.js';
import {
  buildAncestryWebUrl,
  buildGedcomXSearchQuery,
  buildMemoriesWebUrl,
  buildPersonWebUrl,
  buildRecordsSearchHint,
  buildSearchWebUrl,
  buildSourcesWebUrl,
  collectSearchWarnings,
  extractSourceMemoryId,
} from './searchQuery.js';
import {
  FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR,
  FAMILYSEARCH_RECORD_PRIVACY_WARNING,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchMemoryType,
  type FamilySearchUserSummary,
  type FsAncestryEntry,
  type FsAncestryResult,
  type FsFactSummary,
  type FsMemoriesResult,
  type FsMemoryItem,
  type FsPersonResult,
  type FsRecordPerson,
  type FsRecordRelationship,
  type FsRecordRelationshipFact,
  type FsRecordResult,
  type FsRelatedPerson,
  type FsSearchHit,
  type FsSearchParams,
  type FsSearchResult,
  type FsSourceItem,
  type FsSourcesResult,
  type FsSpouseSummary,
} from './types.js';

const PERSONA_ARK_RE = /(ark:\/61903\/1:1:[A-Za-z0-9._-]+)/;

const RECORD_ARK_RE = /(ark:\/61903\/1:2:[A-Za-z0-9._-]+)/;

const SENSITIVE_FIELD_RE =
  /ssn|social[_\s-]*security|soc[_\s-]*sec|ss[_\s-]*(?:num|no|nbr|id)|(?:(?<![a-z])(?:tele)?phone|(?:source|home|work|cell|mobile|contact|business|office|personal|residential|day|evening|alt(?:ernate)?|other|landline|primary|secondary)[_\s-]*phone|telephone)(?!tic)|(?:(?<![a-z])|source[_\s-]*)tel[_\s-]*(?:num(?:ber)?|nbr|no)(?![a-z])/i;

const CAMEL_PHONE_FIELD_RE = /[a-z]Phone(?!tic)/;

const RECORD_PERSON_AGE_KEYS = [
  'age',
  'pr_age',
  'pr_age_orig',
  'pr_age_years',
  'pr_age_years_orig',
  'age_years',
  'age_orig',
] as const;

const RECORD_PERSON_BIRTH_DATE_KEYS = [
  'pr_bir_date',
  'pr_bir_date_orig',
  'pr_bir_date_alt_orig',
  'birth_date',
  'birthdate',
  'pr_bir_year',
  'pr_bir_year_orig',
  'birth_year',
  'birthyear',
  'pr_bir_year_est',
  'pr_bir_year_est_orig',
  'birth_year_est',
  'estimated_birth_year',
] as const;

const EXT_ID_FIELD_RE = /(?:^|[^a-z0-9])ext(?:ernal)?[_\s-]*id(?:$|[^a-z0-9])/i;

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const YEAR_ONLY_DATE_RE = /^\d{4}$/;

const EXT_DATA_PROMOTED_FACT_DATES: readonly {
  readonly extKey: string;
  readonly factType: 'Birth' | 'Death' | 'Burial';
}[] = [
  { extKey: 'PR_BIR_DATE_ALT_ORIG', factType: 'Birth' },
  { extKey: 'PR_DEA_DATE_ALT_ORIG', factType: 'Death' },
  { extKey: 'PR_BUR_DATE_ALT_ORIG', factType: 'Burial' },
];

const NOISY_INDEXED_FIELD_KEYS = new Set([
  'sortkey',
  'recordversion',
  'publicationstatus',
  'usermodified',
  'batchid',
  'cdsbatchid',
  'imsctlfileid',
]);

const UNKNOWN_NAME_PLACEHOLDER_RE = /^<unknown>$/i;

const NAME_PART_ORDER: Readonly<Record<string, number>> = {
  prefix: 0,
  given: 1,
  surname: 2,
  suffix: 3,
};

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

export function normalizeMemoryType(
  rawResourceType: string | null,
  contentType: string | null
): FamilySearchMemoryType {
  const combined = `${rawResourceType ?? ''} ${contentType ?? ''}`.toLowerCase();
  if (combined.includes('audio') || combined.includes('mp3') || combined.includes('wav')) {
    return 'audio';
  }
  if (combined.includes('story') || combined.includes('text/plain') || combined.includes('text/html')) {
    return 'story';
  }
  if (combined.includes('document') || combined.includes('pdf') || combined.includes('application/')) {
    return 'document';
  }
  return 'photo';
}

function extractNameFromParts(rawParts: unknown): string | null {
  const parts = readRecordArray(rawParts);
  if (parts.length === 0) {
    return null;
  }
  const extracted: { readonly text: string; readonly rank: number; readonly index: number }[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) {
      continue;
    }
    const text = readNonEmptyString(part['value']) ?? extractFirstFieldText(part['fields']);
    if (!text) {
      continue;
    }
    const rawType = readNonEmptyString(part['type']);
    const shortType = rawType ? shortFactType(rawType).toLowerCase() : '';
    const rank = Object.hasOwn(NAME_PART_ORDER, shortType) ? (NAME_PART_ORDER[shortType] ?? 4) : 4;
    extracted.push({ text, rank, index });
  }
  if (extracted.length === 0) {
    return null;
  }
  const hasTypedPart = extracted.some((item) => item.rank < 4);
  const ordered = hasTypedPart
    ? [...extracted].sort((a, b) => a.rank - b.rank || a.index - b.index)
    : extracted;
  const joined = collapseWhitespace(ordered.map((item) => item.text).join(' '));
  return joined.length > 0 ? joined : null;
}

export function extractNameFromForm(form: Record<string, unknown>): string | null {
  const fullText = readNonEmptyString(form['fullText']);
  if (fullText && !UNKNOWN_NAME_PLACEHOLDER_RE.test(fullText)) {
    return fullText;
  }
  return extractNameFromParts(form['parts']);
}

function isResolvedPersonName(name: string | null | undefined): name is string {
  return Boolean(name && name !== '(unknown name)' && !UNKNOWN_NAME_PLACEHOLDER_RE.test(name));
}

function replaceUnknownTitlePrefix(title: string | null, resolvedName: string | null): string | null {
  if (!title || !isResolvedPersonName(resolvedName)) {
    return title;
  }
  if (/^<unknown>\s*,/i.test(title)) {
    return title.replace(/^<unknown>(?=\s*,)/i, resolvedName);
  }
  if (UNKNOWN_NAME_PLACEHOLDER_RE.test(title)) {
    return resolvedName;
  }
  return title;
}

export function extractPersonName(person: Record<string, unknown>): string {
  const display = readRecord(person['display']);
  const displayName = display ? readNonEmptyString(display['name']) : null;
  if (displayName && !UNKNOWN_NAME_PLACEHOLDER_RE.test(displayName)) {
    return displayName;
  }
  for (const nameObj of readRecordArray(person['names'])) {
    for (const form of readRecordArray(nameObj['nameForms'])) {
      const candidate = extractNameFromForm(form);
      if (candidate) {
        return candidate;
      }
    }
  }
  return '(unknown name)';
}

function extractPersonGender(person: Record<string, unknown>): string | null {
  const display = readRecord(person['display']);
  const displayGender = display ? readNonEmptyString(display['gender']) : null;
  if (displayGender) {
    return displayGender;
  }
  const gender = readRecord(person['gender']);
  const rawType = gender ? readNonEmptyString(gender['type']) : null;
  return rawType ? shortFactType(rawType) : null;
}

function extractFieldValueText(field: Record<string, unknown>): string | null {
  const values = readRecordArray(field['values']);
  const originals: string[] = [];
  const interpreted: string[] = [];
  const fallback: string[] = [];
  for (const val of values) {
    const text = readNonEmptyString(val['text']);
    if (!text) {
      continue;
    }
    const valType = (readNonEmptyString(val['type']) ?? '').toLowerCase();
    if (valType.endsWith('/original') || valType === 'original') {
      originals.push(text);
    } else if (valType.endsWith('/interpreted') || valType === 'interpreted') {
      interpreted.push(text);
    } else {
      fallback.push(text);
    }
  }
  const chosen = originals.length > 0 ? originals : interpreted.length > 0 ? interpreted : fallback;
  if (chosen.length === 0) {
    return null;
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of chosen) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique.join('; ');
}

function extractTypedFieldText(rawFields: unknown, targetTail: string): string | null {
  const target = targetTail.toLowerCase();
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    if (rawType && shortFactType(rawType).toLowerCase() === target) {
      const text = extractFieldValueText(field);
      if (text) {
        return text;
      }
    }
  }
  return null;
}

function extractFirstFieldText(rawFields: unknown, preferredTail?: string): string | null {
  if (preferredTail) {
    const matched = extractTypedFieldText(rawFields, preferredTail);
    if (matched) {
      return matched;
    }
  }
  for (const field of readRecordArray(rawFields)) {
    const text = extractFieldValueText(field);
    if (text) {
      return text;
    }
  }
  return null;
}

function normalizeFieldFilterToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/orig$/, '');
}

function isSensitiveFieldKey(raw: string): boolean {
  return SENSITIVE_FIELD_RE.test(raw) || CAMEL_PHONE_FIELD_RE.test(raw);
}

function isDisallowedIndexedFieldKey(raw: string): boolean {
  if (FORBIDDEN_OBJECT_KEYS.has(raw) || isSensitiveFieldKey(raw)) {
    return true;
  }
  const token = normalizeFieldFilterToken(raw);
  if (!token) {
    return true;
  }
  return NOISY_INDEXED_FIELD_KEYS.has(token) || token.endsWith('sortkey');
}

function shouldStripIndexedField(key: string, text: string): boolean {
  if (isSensitiveSsnValue(text)) {
    return true;
  }
  return EXT_ID_FIELD_RE.test(key) && containsEmbeddedSsn(text);
}

function appendIndexedFieldEntry(out: Record<string, string>, key: string, text: string): void {
  if (
    FORBIDDEN_OBJECT_KEYS.has(key) ||
    isDisallowedIndexedFieldKey(key) ||
    shouldStripIndexedField(key, text)
  ) {
    return;
  }
  const safeText = scrubSsnText(text);
  const existing = Object.hasOwn(out, key) ? out[key] : undefined;
  if (!existing) {
    out[key] = safeText;
    return;
  }
  const existingParts = existing.split('; ').map((part) => part.toLowerCase());
  const newParts = safeText.split('; ').filter((part) => !existingParts.includes(part.toLowerCase()));
  if (newParts.length > 0) {
    out[key] = `${existing}; ${newParts.join('; ')}`;
  }
}

function parseExtDataEntries(field: Record<string, unknown>): Record<string, string> {
  const values = readRecordArray(field['values']);
  const originals: string[] = [];
  const interpreted: string[] = [];
  const fallback: string[] = [];
  for (const val of values) {
    const rawText = typeof val['text'] === 'string' ? val['text'].trim() : '';
    if (!rawText) {
      continue;
    }
    const valType = (readNonEmptyString(val['type']) ?? '').toLowerCase();
    if (valType.endsWith('/original') || valType === 'original') {
      originals.push(rawText);
    } else if (valType.endsWith('/interpreted') || valType === 'interpreted') {
      interpreted.push(rawText);
    } else {
      fallback.push(rawText);
    }
  }

  const orderedTexts = [...originals, ...interpreted, ...fallback];
  const entries: Record<string, string> = {};
  for (const rawText of orderedTexts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      continue;
    }
    if (!isPlainRecord(parsed)) {
      continue;
    }
    for (const rawKey of Object.keys(parsed)) {
      if (!Object.hasOwn(parsed, rawKey)) {
        continue;
      }
      const key = collapseWhitespace(rawKey);
      if (!key || FORBIDDEN_OBJECT_KEYS.has(key) || isDisallowedIndexedFieldKey(key)) {
        continue;
      }
      const rawVal = parsed[rawKey];
      const text =
        typeof rawVal === 'string'
          ? readNonEmptyString(rawVal)
          : typeof rawVal === 'number' && Number.isFinite(rawVal)
            ? String(rawVal)
            : null;
      if (!text || shouldStripIndexedField(key, text)) {
        continue;
      }
      if (!Object.hasOwn(entries, key)) {
        entries[key] = scrubSsnText(text);
      }
    }
  }
  return entries;
}

function extractIndexedFields(rawFields: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of readRecordArray(rawFields)) {
    const rawType = readNonEmptyString(field['type']);
    const values = readRecordArray(field['values']);
    const labelIds = values
      .map((v) => readNonEmptyString(v['labelId']))
      .filter((v): v is string => v !== null);

    if ((rawType && isSensitiveFieldKey(rawType)) || labelIds.some((label) => isSensitiveFieldKey(label))) {
      continue;
    }

    const shortType = rawType ? shortFactType(rawType) : null;
    const candidateKey = shortType && shortType.toLowerCase() !== 'field' ? shortType : (labelIds[0] ?? null);
    if (!candidateKey) {
      continue;
    }
    if (
      normalizeFieldFilterToken(candidateKey) === 'extdata' ||
      labelIds.some((label) => normalizeFieldFilterToken(label) === 'extdata')
    ) {
      const extEntries = parseExtDataEntries(field);
      for (const [extKey, extVal] of Object.entries(extEntries)) {
        appendIndexedFieldEntry(out, extKey, extVal);
      }
      continue;
    }
    if (
      isDisallowedIndexedFieldKey(candidateKey) ||
      labelIds.some((label) => isDisallowedIndexedFieldKey(label))
    ) {
      continue;
    }

    const text = extractFieldValueText(field);
    if (!text) {
      continue;
    }

    appendIndexedFieldEntry(out, candidateKey, text);
  }
  return out;
}

function promoteExtDataDatesOnFacts(
  facts: readonly FsFactSummary[],
  extSources: readonly Readonly<Record<string, string>>[]
): FsFactSummary[] {
  const extLookup = new Map<string, string>();
  for (const source of extSources) {
    for (const [key, value] of Object.entries(source)) {
      const lower = key.toLowerCase();
      if (!extLookup.has(lower)) {
        extLookup.set(lower, value);
      }
    }
  }

  const next: FsFactSummary[] = [...facts];
  for (const { extKey, factType } of EXT_DATA_PROMOTED_FACT_DATES) {
    const extDate = extLookup.get(extKey.toLowerCase());
    if (!extDate) {
      continue;
    }
    const idx = next.findIndex((fact) => fact.type.toLowerCase() === factType.toLowerCase());
    if (idx === -1) {
      next.push({ type: factType, date: extDate, place: null, value: null });
      continue;
    }
    const existing = next[idx];
    if (!existing) {
      continue;
    }
    if (existing.date === null) {
      next[idx] = { ...existing, date: extDate };
      continue;
    }
    if (YEAR_ONLY_DATE_RE.test(existing.date.trim()) && !YEAR_ONLY_DATE_RE.test(extDate.trim())) {
      next[idx] = { ...existing, date: extDate };
    }
  }
  return next;
}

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

export function selectMostSpecificFactPlace(facts: readonly FsFactSummary[]): string | null {
  let best: string | null = null;
  let bestSegments = 0;
  for (const fact of facts) {
    const cleaned = normalizePlaceText(fact.place);
    if (!cleaned) {
      continue;
    }
    const segCount = cleaned.split(', ').length;
    if (
      best === null ||
      segCount > bestSegments ||
      (segCount === bestSegments && cleaned.length > best.length)
    ) {
      best = cleaned;
      bestSegments = segCount;
    }
  }
  return best;
}

function extractFactSummary(rawFact: Record<string, unknown>): FsFactSummary | null {
  const rawType = readNonEmptyString(rawFact['type']) ?? 'Fact';
  const shortType = shortFactType(rawType);
  if (isSensitiveFieldKey(rawType) || isSensitiveFieldKey(shortType)) {
    return null;
  }
  const dateObj = readRecord(rawFact['date']);
  const placeObj = readRecord(rawFact['place']);
  const date =
    (dateObj
      ? (readNonEmptyString(dateObj['original']) ??
        extractFirstFieldText(dateObj['fields'], 'Date') ??
        readLocalizedText(dateObj['normalized']) ??
        readNonEmptyString(dateObj['formal']))
      : readNonEmptyString(rawFact['date'])) ?? extractTypedFieldText(rawFact['fields'], 'Date');
  const rawPlace =
    (placeObj
      ? (readNonEmptyString(placeObj['original']) ??
        extractFirstFieldText(placeObj['fields'], 'Place') ??
        readLocalizedText(placeObj['normalized']))
      : readNonEmptyString(rawFact['place'])) ?? extractTypedFieldText(rawFact['fields'], 'Place');
  const place = normalizePlaceText(rawPlace);
  const rawValue = readNonEmptyString(rawFact['value']);
  const valueIsSensitive = rawValue !== null && isSensitiveSsnValue(rawValue);
  const value = valueIsSensitive ? null : scrubNullableSsnText(rawValue);
  if (valueIsSensitive && date === null && place === null) {
    return null;
  }
  return { type: shortType, date, place, value };
}

export function extractFacts(container: Record<string, unknown>): FsFactSummary[] {
  const facts: FsFactSummary[] = [];
  for (const rawFact of readRecordArray(container['facts'])) {
    const summary = extractFactSummary(rawFact);
    if (summary) {
      facts.push(summary);
    }
  }
  return facts;
}

function factSummaryKey(fact: FsFactSummary): string {
  return [
    fact.type.toLowerCase(),
    fact.date?.toLowerCase() ?? '',
    fact.place?.toLowerCase() ?? '',
    fact.value?.toLowerCase() ?? '',
  ].join('\0');
}

function mergeUniqueFacts(
  existing: readonly FsFactSummary[],
  additions: readonly FsFactSummary[]
): readonly FsFactSummary[] {
  if (additions.length === 0) {
    return existing;
  }
  const seen = new Set(existing.map(factSummaryKey));
  const merged = [...existing];
  let changed = false;
  for (const fact of additions) {
    const key = factSummaryKey(fact);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(fact);
      changed = true;
    }
  }
  return changed ? merged : existing;
}

export function extractVital(
  person: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  kind: 'birth' | 'death'
): { readonly date: string | null; readonly place: string | null } {
  const display = readRecord(person['display']);
  const displayDate = display ? readNonEmptyString(display[`${kind}Date`]) : null;
  const displayPlace = display ? normalizePlaceText(readNonEmptyString(display[`${kind}Place`])) : null;
  const matchingFacts = facts.filter((f) => f.type.toLowerCase() === kind);
  const matchingDate = matchingFacts.find((f) => f.date !== null)?.date ?? null;
  const matchingPlace = selectMostSpecificFactPlace(matchingFacts);
  return {
    date: displayDate ?? matchingDate,
    place: selectMoreSpecificPlace(displayPlace, matchingPlace),
  };
}

export function extractResourceId(ref: unknown): string | null {
  const rec = readRecord(ref);
  if (!rec) {
    return null;
  }
  const resourceId = readNonEmptyString(rec['resourceId']);
  if (resourceId) {
    return resourceId.toUpperCase();
  }
  const resource = readNonEmptyString(rec['resource']);
  if (!resource) {
    return null;
  }
  const match = /([A-Za-z0-9]{4}-[A-Za-z0-9]{3})$/.exec(resource);
  return match?.[1] ? match[1].toUpperCase() : null;
}

export function isExplicitlySignedOutUserPayload(payload: unknown): boolean {
  const root = readRecord(payload);
  if (!root) {
    return false;
  }
  const data = readRecord(root['data']);
  for (const container of [root, data]) {
    if (!container) {
      continue;
    }
    if (
      container['authenticated'] === false ||
      container['loggedIn'] === false ||
      container['isLoggedIn'] === false
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeCurrentUser(payload: unknown): FamilySearchUserSummary {
  const root = readRecord(payload);
  if (!root) {
    return {};
  }
  const users = readRecordArray(root['users']);
  const data = readRecord(root['data']);
  const first = users[0] ?? readRecord(data?.['user']) ?? data ?? readRecord(root['user']) ?? root;
  const id =
    readNonEmptyString(first['id']) ??
    readNonEmptyString(first['cisId']) ??
    readNonEmptyString(first['treeUserId']) ??
    undefined;
  const contactName =
    readNonEmptyString(first['contactName']) ?? readNonEmptyString(first['displayName']) ?? undefined;
  const personId =
    readNonEmptyString(first['personId'])?.toUpperCase() ??
    readNonEmptyString(first['treePersonId'])?.toUpperCase() ??
    undefined;
  if (id || contactName || personId) {
    return {
      id,
      contact_name: contactName,
      person_id: personId,
    };
  }
  const persons = readRecordArray(root['persons']);
  const firstPerson = persons[0];
  if (firstPerson) {
    const display = readRecord(firstPerson['display']);
    return {
      id: undefined,
      contact_name:
        (display ? readNonEmptyString(display['name']) : null) ??
        readNonEmptyString(firstPerson['name']) ??
        undefined,
      person_id: readNonEmptyString(firstPerson['id'])?.toUpperCase() ?? undefined,
    };
  }
  return {};
}

function extractCoupleMarriage(rel: Record<string, unknown>): {
  readonly date: string | null;
  readonly place: string | null;
} {
  const facts = extractFacts(rel);
  const marriageFacts = facts.filter((fact) => fact.type.toLowerCase() === 'marriage');
  const date = marriageFacts.find((fact) => fact.date !== null)?.date ?? null;
  const place = selectMostSpecificFactPlace(marriageFacts);
  return { date, place };
}

export function normalizePersonResponse(
  payload: unknown,
  pid: string,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsPersonResult {
  const root = readRecord(payload);
  const persons = root ? readRecordArray(root['persons']) : [];
  if (persons.length === 0) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const relativeMetaByPid = new Map<
    string,
    { readonly name: string; readonly living: boolean | null; readonly lifespan: string | null }
  >();
  for (const p of persons) {
    const id = readNonEmptyString(p['id'])?.toUpperCase();
    if (id) {
      const pDisplay = readRecord(p['display']);
      relativeMetaByPid.set(id, {
        name: extractPersonName(p),
        living: typeof p['living'] === 'boolean' ? p['living'] : null,
        lifespan: pDisplay ? readNonEmptyString(pDisplay['lifespan']) : null,
      });
    }
  }

  const target = persons.find((p) => readNonEmptyString(p['id'])?.toUpperCase() === pid) ?? persons[0];
  if (!target) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch person ${pid} was not found.`);
  }

  const targetPid = readNonEmptyString(target['id'])?.toUpperCase() ?? pid;
  const display = readRecord(target['display']);
  const living = target['living'] === true;
  const facts = extractFacts(target);
  const birth = extractVital(target, facts, 'birth');
  const death = extractVital(target, facts, 'death');

  const parentsMap = new Map<string, FsRelatedPerson>();
  const spousesMap = new Map<string, FsSpouseSummary>();
  const childrenMap = new Map<string, FsRelatedPerson>();

  const addRel = (
    map: Map<string, FsRelatedPerson>,
    relPid: string | null,
    relationship: 'parent' | 'child'
  ): void => {
    if (!relPid || relPid === targetPid || map.has(relPid)) {
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    map.set(relPid, {
      pid: relPid,
      name: meta?.name ?? null,
      relationship,
      living: meta?.living ?? null,
      lifespan: meta?.lifespan ?? null,
    });
  };

  const addSpouse = (
    relPid: string | null,
    marriage: { readonly date: string | null; readonly place: string | null }
  ): void => {
    if (!relPid || relPid === targetPid) {
      return;
    }
    const existing = spousesMap.get(relPid);
    if (existing) {
      spousesMap.set(relPid, {
        ...existing,
        marriage_date: existing.marriage_date ?? marriage.date,
        marriage_place: selectMoreSpecificPlace(existing.marriage_place, marriage.place),
      });
      return;
    }
    const meta = relativeMetaByPid.get(relPid);
    spousesMap.set(relPid, {
      pid: relPid,
      name: meta?.name ?? null,
      relationship: 'spouse',
      living: meta?.living ?? null,
      lifespan: meta?.lifespan ?? null,
      marriage_date: marriage.date,
      marriage_place: marriage.place,
    });
  };

  for (const rel of root ? readRecordArray(root['childAndParentsRelationships']) : []) {
    const childPid = extractResourceId(rel['child']);
    const parent1Pid = extractResourceId(rel['parent1']) ?? extractResourceId(rel['father']);
    const parent2Pid = extractResourceId(rel['parent2']) ?? extractResourceId(rel['mother']);
    if (childPid === targetPid) {
      addRel(parentsMap, parent1Pid, 'parent');
      addRel(parentsMap, parent2Pid, 'parent');
    }
    if (parent1Pid === targetPid || parent2Pid === targetPid) {
      addRel(childrenMap, childPid, 'child');
    }
  }

  for (const rel of root ? readRecordArray(root['relationships']) : []) {
    const type = (readNonEmptyString(rel['type']) ?? '').toLowerCase();
    const p1 = extractResourceId(rel['person1']);
    const p2 = extractResourceId(rel['person2']);
    if (type.includes('couple')) {
      const marriage = extractCoupleMarriage(rel);
      if (p1 === targetPid) addSpouse(p2, marriage);
      if (p2 === targetPid) addSpouse(p1, marriage);
    } else if (type.includes('parentchild')) {
      if (p2 === targetPid) addRel(parentsMap, p1, 'parent');
      if (p1 === targetPid) addRel(childrenMap, p2, 'child');
    }
  }

  return {
    ok: true,
    id: targetPid,
    pid: targetPid,
    name: extractPersonName(target),
    gender: extractPersonGender(target),
    living,
    living_warning: living ? FAMILYSEARCH_LIVING_WARNING : null,
    lifespan: display ? readNonEmptyString(display['lifespan']) : null,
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

function isNonBinaryMemoryPath(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const p = parsed.pathname.toLowerCase();
    return p.startsWith('/platform/memories/') || p.startsWith('/memories/memory/');
  } catch {
    return true;
  }
}

export function readBinaryCandidateUrl(value: unknown): string | null {
  const url = readNonEmptyString(value);
  if (!url || !/^https?:\/\//i.test(url)) {
    return null;
  }
  return isNonBinaryMemoryPath(url) ? null : url;
}

export function selectMemoryArtifactUrl(desc: Record<string, unknown>): string | null {
  const about = readBinaryCandidateUrl(desc['about']);
  if (about) {
    return about;
  }
  const links = readRecord(desc['links']);
  const imageHref = readBinaryCandidateUrl(readLinkHref(links, 'image'));
  if (imageHref) {
    return imageHref;
  }
  const digitalArtifactHref = readBinaryCandidateUrl(readLinkHref(links, 'digital-artifact'));
  if (digitalArtifactHref) {
    return digitalArtifactHref;
  }
  const thumbHref = readBinaryCandidateUrl(readLinkHref(links, 'image-thumbnail'));
  if (thumbHref) {
    return thumbHref;
  }
  // Never select /platform/memories/.../artifacts/0?flag=fsh (returns HTTP 405 on GET).
  return readBinaryCandidateUrl(readLinkHref(links, 'artifact'));
}

export function selectMemoryThumbnailUrl(desc: Record<string, unknown>): string | null {
  const links = readRecord(desc['links']);
  return (
    readLinkHref(links, 'image-thumbnail') ??
    readLinkHref(links, 'image-icon') ??
    readNonEmptyString(desc['thumbnailUrl']) ??
    readNonEmptyString(desc['thumbUrl']) ??
    readNonEmptyString(desc['iconUrl'])
  );
}

export function extractArtifactMetadataFields(container: Record<string, unknown>): {
  readonly width: number | null;
  readonly height: number | null;
  readonly size: number | null;
  readonly filename: string | null;
} {
  const metaList = readRecordArray(container['artifactMetadata']);
  const meta = metaList[0] ?? null;
  const width = readFiniteNumber(meta?.['width'] ?? container['width']);
  const height = readFiniteNumber(meta?.['height'] ?? container['height']);
  const size = readFiniteNumber(meta?.['size'] ?? container['size']);
  const filename =
    readNonEmptyString(meta?.['filename']) ??
    readNonEmptyString(container['filename']) ??
    readNonEmptyString(container['fileName']);
  return { width, height, size, filename };
}

export function normalizeMemoriesResponse(
  payload: unknown,
  pid: string,
  filterType: FamilySearchMemoryFilter,
  limit: number,
  env: FamilySearchEnv,
  transport: FamilySearchAuthMode
): FsMemoriesResult {
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const allItems: FsMemoryItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (!id) {
      continue;
    }
    const contentType = readNonEmptyString(desc['mediaType']);
    const resourceType = readNonEmptyString(desc['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(desc['links']);
    const artifactUrl = selectMemoryArtifactUrl(desc);
    const thumbnailUrl = selectMemoryThumbnailUrl(desc);
    const meta = extractArtifactMetadataFields(desc);
    const pageUrl =
      readLinkHref(links, 'memory') ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(desc['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      thumbnail_url: thumbnailUrl,
      width: meta.width,
      height: meta.height,
      size: meta.size,
      filename: meta.filename,
      description: readLocalizedText(desc['descriptions']),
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

export function extractArtifactUrlFromMemoryPayload(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const descriptions = readRecordArray(root['sourceDescriptions']);
  const candidates = descriptions.length > 0 ? descriptions : [root];
  for (const desc of candidates) {
    const found = selectMemoryArtifactUrl(desc);
    if (found) {
      return found;
    }
  }
  return null;
}

function inferCollectionTitle(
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

const COLLECTION_REF_ID_RE = /^#?(?:sd_)?c_(\d+)$/i;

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

function pickBestEventFact(facts: readonly FsFactSummary[]): FsFactSummary | null {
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

function extractPrimarySearchEvent(options: {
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

function extractRecordPersonRefId(ref: unknown): string | null {
  const rec = readRecord(ref);
  if (!rec) {
    return null;
  }
  const resourceId = readNonEmptyString(rec['resourceId']);
  if (resourceId) {
    return resourceId;
  }
  const resource = readNonEmptyString(rec['resource']);
  if (!resource) {
    return null;
  }
  const hashIdx = resource.lastIndexOf('#');
  if (hashIdx !== -1 && hashIdx < resource.length - 1) {
    return resource.slice(hashIdx + 1);
  }
  const slashIdx = resource.lastIndexOf('/');
  return slashIdx === -1 ? resource : resource.slice(slashIdx + 1) || null;
}

const RECORD_EVENT_FIELD_KEY_RE =
  /(?:^|_)(?:event|census|obituary|residence|marriage|death|burial|record)(?:_?(?:date|year))$/i;

const RECORD_BIRTH_FIELD_KEY_RE = /(?:^|_)(?:birth|bir)(?:_?(?:date|year))(?:_alt_orig)?$/i;

const YEAR_RANGE_RE = /\+?\b(?:1\d{3}|20\d{2})\s*(?:[-–/]|\bto\b)\s*\+?(?:1\d{3}|20\d{2})\b/gi;

function extractPlausibleYears(text: string | null, maxPlausibleYear: number): number[] {
  if (!text) {
    return [];
  }
  const years: number[] = [];
  const regex = /\b(1\d{3}|20\d{2})\b/g;
  for (const match of text.matchAll(regex)) {
    const rawYear = match[1];
    if (!rawYear) {
      continue;
    }
    const parsed = Number.parseInt(rawYear, 10);
    if (parsed >= 1000 && parsed <= maxPlausibleYear) {
      years.push(parsed);
    }
  }
  return years;
}

export function computeRecordPrivacyWarning(options: {
  readonly title?: string | null | undefined;
  readonly collectionTitle?: string | null | undefined;
  readonly persons: readonly FsRecordPerson[];
  readonly principalIndex: number;
  readonly relationshipFacts: readonly FsRecordRelationshipFact[];
  readonly recordFields: Readonly<Record<string, string>>;
  readonly coverageDates: readonly string[];
  readonly currentYear?: number | undefined;
}): string | null {
  const currentYear = options.currentYear ?? new Date().getUTCFullYear();
  const maxPlausibleYear = currentYear + 1;
  const livingBirthCutoffYear = currentYear - FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS;

  const hasRecentEventYear = (text: string | null): boolean =>
    extractPlausibleYears(text, maxPlausibleYear).some(
      (year) => year >= FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR
    );

  // Inspect ONLY structured event/fact years, never collection_title or title year ranges.
  for (const person of options.persons) {
    for (const fact of person.facts) {
      if (fact.type.toLowerCase() !== 'birth' && hasRecentEventYear(fact.date)) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  for (const relFact of options.relationshipFacts) {
    if (hasRecentEventYear(relFact.date)) {
      return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
    }
  }

  for (const covDate of options.coverageDates) {
    const withoutRanges = covDate.replace(YEAR_RANGE_RE, ' ');
    if (hasRecentEventYear(withoutRanges)) {
      return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
    }
  }

  for (const [key, value] of Object.entries(options.recordFields)) {
    if (RECORD_EVENT_FIELD_KEY_RE.test(key)) {
      const withoutRanges = value.replace(YEAR_RANGE_RE, ' ');
      if (hasRecentEventYear(withoutRanges)) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  for (let i = 0; i < options.persons.length; i += 1) {
    if (i === options.principalIndex) {
      continue;
    }
    const person = options.persons[i];
    if (!person) {
      continue;
    }
    for (const fact of person.facts) {
      if (
        fact.type.toLowerCase() === 'birth' &&
        extractPlausibleYears(fact.date, maxPlausibleYear).some((year) => year >= livingBirthCutoffYear)
      ) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
    for (const [key, value] of Object.entries(person.indexed_fields)) {
      if (
        RECORD_BIRTH_FIELD_KEY_RE.test(key) &&
        extractPlausibleYears(value, maxPlausibleYear).some((year) => year >= livingBirthCutoffYear)
      ) {
        return FAMILYSEARCH_RECORD_PRIVACY_WARNING;
      }
    }
  }

  return null;
}

export function computeDossierPrivacyWarning(options: {
  readonly person: FsPersonResult | null;
  readonly ancestry: FsAncestryResult | null;
  readonly currentYear?: number | undefined;
}): string | null {
  if (options.person?.living || options.ancestry?.contains_living) {
    return FAMILYSEARCH_LIVING_WARNING;
  }
  const person = options.person;
  if (!person) {
    return null;
  }
  const currentYear = options.currentYear ?? new Date().getUTCFullYear();
  const maxPlausibleYear = currentYear + 1;
  const livingBirthCutoffYear = currentYear - FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS;
  const relatives: readonly FsRelatedPerson[] = [...person.parents, ...person.spouses, ...person.children];
  for (const rel of relatives) {
    if (rel.living === true) {
      return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
    }
    if (rel.lifespan) {
      if (/\bliving\b/i.test(rel.lifespan)) {
        return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
      }
      if (rel.living !== false) {
        const match = /^\s*(1\d{3}|20\d{2})\s*[-–]\s*$/.exec(rel.lifespan);
        if (match?.[1]) {
          const birthYear = Number.parseInt(match[1], 10);
          if (birthYear >= livingBirthCutoffYear && birthYear <= maxPlausibleYear) {
            return FAMILYSEARCH_DOSSIER_PRIVACY_WARNING;
          }
        }
      }
    }
  }
  return null;
}

export function computeDossierSourceMemoryIds(
  sources: FsSourcesResult | null,
  memories: FsMemoriesResult | null
): readonly string[] {
  if (!sources || sources.sources.length === 0) {
    return [];
  }
  const existingMemoryIds = new Set<string>();
  for (const mem of memories?.memories ?? []) {
    const trimmedId = mem.id.trim();
    if (trimmedId) {
      existingMemoryIds.add(trimmedId);
    }
    const urlMemoryId = extractSourceMemoryId(mem.url);
    if (urlMemoryId) {
      existingMemoryIds.add(urlMemoryId);
    }
  }
  const seen = new Set<string>();
  const missingIds: string[] = [];
  for (const src of sources.sources) {
    const memoryId = src.memory_id?.trim() || extractSourceMemoryId(src.url);
    if (!memoryId || existingMemoryIds.has(memoryId) || seen.has(memoryId)) {
      continue;
    }
    seen.add(memoryId);
    missingIds.push(memoryId);
  }
  return missingIds;
}

export interface FsRecordFilmMetadata {
  readonly fhl_film_number: string | null;
  readonly digital_film_number: string | null;
  readonly image_number: string | null;
}

const FHL_FILM_TOKENS = new Set([
  'filmnbr',
  'filmnumber',
  'fsfilmnbr',
  'fsfilmnumber',
  'fhlfilm',
  'fhlfilmnbr',
  'fhlfilmnumber',
  'gsfilm',
  'gsfilmnbr',
  'gsfilmnumber',
  'microfilmnbr',
  'microfilmnumber',
  'sourcefilmnbr',
  'sourcefilmnumber',
]);

const DIGITAL_FILM_TOKENS = new Set([
  'digitalfilm',
  'digitalfilmid',
  'digitalfilmno',
  'digitalfilmnbr',
  'digitalfilmnumber',
  'fsdigitalfilmid',
  'fsdigitalfilmno',
  'fsdigitalfilmnbr',
  'fsdigitalfilmnumber',
  'dgs',
  'dgsno',
  'dgsnbr',
  'dgsnumber',
  'fsdgs',
  'fsdgsno',
  'fsdgsnbr',
  'fsdgsnumber',
  'digitalfolder',
  'digitalfolderid',
  'digitalfolderno',
  'digitalfoldernbr',
  'digitalfoldernumber',
  'fsdigitalfolderid',
  'fsdigitalfolderno',
  'fsdigitalfoldernbr',
  'fsdigitalfoldernumber',
  'imagegroupno',
  'imagegroupnbr',
  'imagegroupnumber',
  'fsimagegroupno',
  'fsimagegroupnbr',
  'fsimagegroupnumber',
  'ign',
  'fsign',
]);

const AUTHORITATIVE_IMAGE_NUMBER_TOKENS = new Set(['fsimagenbr', 'fsimagenumber']);

const FALLBACK_IMAGE_NUMBER_TOKENS = new Set([
  'imagenbr',
  'imagenumber',
  'imageindex',
  'fsfolderimageseq',
  'folderimageseq',
]);

const IMS_IMAGE_ID_TOKENS = new Set([
  'fsimsimageid',
  'imsimageid',
  'fseasyimageid',
  'easyimageid',
  'fsimageid',
  'imageid',
]);

const IMS_IMAGE_PATH_RE = /(?:^|\/)(\d{5,12})_(\d+)(?:\.[A-Za-z0-9]+)?$/;

const DGS_URI_RE = /\bdgs:(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i;

const FILM_PATH_DGS_RE =
  /\/(?:search\/film|records\/images\/film|film)\/(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:[/?#]|$)/i;

const QUERY_DGS_PARAM_RE =
  /[?&](?:digitalFilmNumber|digital_film_number|imageGroupNumber|image_group_number|dgs|dgsNumber)=(\d{5,12})(?:_[A-Za-z0-9-]+)*(?:[&#]|$)/i;

const CITATION_DGS_RE =
  /\b(?:(?:digital\s+(?:folder|film)|image\s+group)\s*(?:number|no\.?|nbr\.?|#)?|dgs\s*(?:number|no\.?|nbr\.?|#)?)\s*[:#-]?\s*(\d{5,12})(?:_[A-Za-z0-9-]+)*(?!\d)/i;

function extractDgsFromSourceUri(candidate: string): string | null {
  const match =
    DGS_URI_RE.exec(candidate) ?? FILM_PATH_DGS_RE.exec(candidate) ?? QUERY_DGS_PARAM_RE.exec(candidate);
  return match?.[1] ? normalizeDgsNumber(match[1]) : null;
}

function extractLinkHrefsFromRecord(container: Record<string, unknown>): string[] {
  const links = readRecord(container['links']);
  if (!links) {
    return [];
  }
  const hrefs: string[] = [];
  for (const rawLink of Object.values(links)) {
    const linkRec = readRecord(rawLink);
    const href = linkRec ? readNonEmptyString(linkRec['href']) : readNonEmptyString(rawLink);
    if (href) {
      hrefs.push(href);
    }
  }
  return hrefs;
}

function normalizeImageNumberText(raw: string): string | null {
  const trimmed = collapseWhitespace(raw);
  if (!trimmed) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const stripped = trimmed.replace(/^0+/, '');
    return stripped || '0';
  }
  return trimmed;
}

function parseJsonObjectSegments(raw: string): Record<string, unknown>[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const tryParse = (candidate: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(candidate);
      return isPlainRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(trimmed);
  if (whole) {
    return [whole];
  }
  const results: Record<string, unknown>[] = [];
  for (const part of trimmed.split(/;\s*/)) {
    const segment = part.trim();
    if (!segment.startsWith('{')) {
      continue;
    }
    const obj = tryParse(segment);
    if (obj) {
      results.push(obj);
    }
  }
  return results;
}

export function extractRecordFilmMetadata(options: {
  readonly rootFields?: unknown;
  readonly sourceDescs?: readonly Record<string, unknown>[];
  readonly rawPersons?: readonly Record<string, unknown>[];
  readonly recordFields?: Readonly<Record<string, string>>;
  readonly personFields?: readonly Readonly<Record<string, string>>[];
}): FsRecordFilmMetadata {
  let fhlFilmNumber: string | null = null;
  let digitalFilmNumber: string | null = null;
  let imageNumber: string | null = null;
  let imageNumberPriority = Number.POSITIVE_INFINITY;

  const setImageNumberCandidate = (raw: string, priority: number): void => {
    if (priority >= imageNumberPriority) {
      return;
    }
    const normalized = normalizeImageNumberText(raw);
    if (normalized !== null) {
      imageNumber = normalized;
      imageNumberPriority = priority;
    }
  };

  const applyKeyValue = (rawKey: string, rawValue: string): void => {
    const token = normalizeFieldFilterToken(rawKey);
    const cleaned = collapseWhitespace(rawValue);
    if (!token || !cleaned) {
      return;
    }
    if (!fhlFilmNumber && FHL_FILM_TOKENS.has(token)) {
      fhlFilmNumber = cleaned;
      return;
    }
    if (!digitalFilmNumber && DIGITAL_FILM_TOKENS.has(token)) {
      digitalFilmNumber = normalizeDgsNumber(cleaned);
      return;
    }
    if (AUTHORITATIVE_IMAGE_NUMBER_TOKENS.has(token)) {
      setImageNumberCandidate(cleaned, 1);
      return;
    }
    if (FALLBACK_IMAGE_NUMBER_TOKENS.has(token)) {
      setImageNumberCandidate(cleaned, 3);
      return;
    }
    if (IMS_IMAGE_ID_TOKENS.has(token)) {
      const imsMatch = DGS_CHILD_NAME_RE.exec(cleaned) ?? IMS_IMAGE_PATH_RE.exec(cleaned);
      if (imsMatch?.[1]) {
        if (!digitalFilmNumber) {
          digitalFilmNumber = normalizeDgsNumber(imsMatch[1]);
        }
        if (imsMatch[2]) {
          setImageNumberCandidate(imsMatch[2], 2);
        }
      } else if (!digitalFilmNumber) {
        const compoundMatch = COMPOUND_DGS_SUFFIX_RE.exec(cleaned);
        if (compoundMatch?.[1]) {
          digitalFilmNumber = normalizeDgsNumber(compoundMatch[1]);
        }
      }
    }
  };

  const applyJsonBlob = (rawText: string): void => {
    for (const obj of parseJsonObjectSegments(rawText)) {
      for (const rawKey of Object.keys(obj)) {
        if (!Object.hasOwn(obj, rawKey) || FORBIDDEN_OBJECT_KEYS.has(rawKey)) {
          continue;
        }
        const rawVal = obj[rawKey];
        const text =
          typeof rawVal === 'string'
            ? readNonEmptyString(rawVal)
            : typeof rawVal === 'number' && Number.isFinite(rawVal)
              ? String(rawVal)
              : null;
        if (text) {
          applyKeyValue(rawKey, text);
        }
      }
    }
  };

  const jsonBlobs: string[] = [];

  const inspectRawFieldList = (rawFields: unknown): void => {
    for (const field of readRecordArray(rawFields)) {
      const rawType = readNonEmptyString(field['type']);
      const shortType = rawType ? shortFactType(rawType) : null;
      const values = readRecordArray(field['values']);
      const labelIds = values
        .map((v) => readNonEmptyString(v['labelId']))
        .filter((v): v is string => v !== null);
      const keys = [shortType, ...labelIds].filter((k): k is string => Boolean(k));
      const isJsonCarrier = keys.some((k) => {
        const tok = normalizeFieldFilterToken(k);
        return tok === 'fsunsupported' || tok === 'extdata';
      });
      if (isJsonCarrier) {
        for (const val of values) {
          const text = typeof val['text'] === 'string' ? val['text'].trim() : '';
          if (text) {
            jsonBlobs.push(text);
          }
        }
        continue;
      }
      const fieldText = extractFieldValueText(field);
      if (!fieldText) {
        continue;
      }
      for (const key of keys) {
        applyKeyValue(key, fieldText);
      }
    }
  };

  inspectRawFieldList(options.rootFields);
  for (const desc of options.sourceDescs ?? []) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    if (
      !resType.includes('collection') &&
      !COLLECTION_REF_ID_RE.test(descId) &&
      Array.isArray(desc['fields'])
    ) {
      inspectRawFieldList(desc['fields']);
    }
  }
  for (const rawPerson of options.rawPersons ?? []) {
    if (Array.isArray(rawPerson['fields'])) {
      inspectRawFieldList(rawPerson['fields']);
    }
  }

  const inspectStringFieldRecord = (fields: Readonly<Record<string, string>>): void => {
    for (const [key, value] of Object.entries(fields)) {
      const tok = normalizeFieldFilterToken(key);
      if (tok === 'fsunsupported' || tok === 'extdata') {
        jsonBlobs.push(value);
      } else {
        applyKeyValue(key, value);
      }
    }
  };

  if (options.recordFields) {
    inspectStringFieldRecord(options.recordFields);
  }
  for (const personFieldMap of options.personFields ?? []) {
    inspectStringFieldRecord(personFieldMap);
  }

  for (const blob of jsonBlobs) {
    applyJsonBlob(blob);
  }

  if (!digitalFilmNumber) {
    for (const desc of options.sourceDescs ?? []) {
      const identifiers = readRecord(desc['identifiers']);
      if (identifiers) {
        for (const [idKey, rawVal] of Object.entries(identifiers)) {
          const shortKey = shortFactType(idKey);
          if (typeof rawVal === 'string') {
            applyKeyValue(shortKey, rawVal);
          } else if (Array.isArray(rawVal)) {
            for (const item of rawVal) {
              if (typeof item === 'string') {
                applyKeyValue(shortKey, item);
              }
            }
          }
          if (digitalFilmNumber) {
            break;
          }
        }
      }
      if (digitalFilmNumber) {
        break;
      }
      const candidates = [
        readNonEmptyString(desc['about']),
        ...extractAllIdentifierStrings(desc),
        ...extractLinkHrefsFromRecord(desc),
      ];
      for (const candidate of candidates) {
        const extractedDgs = candidate ? extractDgsFromSourceUri(candidate) : null;
        if (extractedDgs) {
          digitalFilmNumber = extractedDgs;
          break;
        }
      }
      if (digitalFilmNumber) {
        break;
      }
    }
  }

  if (!digitalFilmNumber) {
    for (const desc of options.sourceDescs ?? []) {
      for (const rawCitation of readRecordArray(desc['citations'])) {
        const text = readNonEmptyString(rawCitation['value']);
        const citationMatch = text ? CITATION_DGS_RE.exec(text) : null;
        if (citationMatch?.[1]) {
          digitalFilmNumber = normalizeDgsNumber(citationMatch[1]);
          break;
        }
      }
      if (digitalFilmNumber) {
        break;
      }
    }
  }

  return {
    fhl_film_number: fhlFilmNumber,
    digital_film_number: digitalFilmNumber,
    image_number: imageNumber,
  };
}

const RECORD_EVENT_TYPE_KEYS = ['EVENT_TYPE', 'EventType', 'event_type'] as const;

const RECORD_EVENT_DATE_KEYS = ['EVENT_DATE', 'EventDate', 'event_date'] as const;

const RECORD_EVENT_PLACE_KEYS = ['EVENT_PLACE', 'EventPlace', 'event_place'] as const;

function readFirstRecordField(
  fields: Readonly<Record<string, string>>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    if (Object.hasOwn(fields, key)) {
      const value = fields[key]?.trim();
      if (value) {
        return value;
      }
    }
  }
  return null;
}

export interface FsRecordPrimaryEvent {
  readonly event_type: string | null;
  readonly event_date: string | null;
  readonly event_place: string | null;
}

export function extractRecordPrimaryEvent(options: {
  readonly principal: FsRecordPerson | null;
  readonly queriedPerson: FsRecordPerson | null;
  readonly persons?: readonly FsRecordPerson[] | undefined;
  readonly relationshipFacts: readonly FsRecordRelationshipFact[];
  readonly sourceDescs: readonly Record<string, unknown>[];
  readonly recordFields: Readonly<Record<string, string>>;
}): FsRecordPrimaryEvent {
  const { principal, queriedPerson, persons, relationshipFacts, sourceDescs, recordFields } = options;
  const primaryFacts: readonly FsFactSummary[] =
    principal && principal.facts.length > 0
      ? principal.facts
      : queriedPerson && queriedPerson.facts.length > 0
        ? queriedPerson.facts
        : [];
  const birthFact = pickBestEventFact(primaryFacts.filter((fact) => fact.type.toLowerCase() === 'birth'));
  const deathFact = pickBestEventFact(primaryFacts.filter((fact) => fact.type.toLowerCase() === 'death'));
  const recordDescs = sourceDescs.filter((desc) => {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    return !resType.includes('collection') && !COLLECTION_REF_ID_RE.test(descId);
  });

  const base = extractPrimarySearchEvent({
    primaryFacts,
    birth: { date: birthFact?.date ?? null, place: birthFact?.place ?? null },
    death: { date: deathFact?.date ?? null, place: deathFact?.place ?? null },
    gedcomx: null,
    relationshipFacts,
    sourceDescs: recordDescs,
  });

  let eventType = base.type;
  let eventDate = base.date;
  let eventPlace = base.place;

  const fieldType = readFirstRecordField(recordFields, RECORD_EVENT_TYPE_KEYS);
  const fieldDate = readFirstRecordField(recordFields, RECORD_EVENT_DATE_KEYS);
  const fieldPlace = normalizePlaceText(readFirstRecordField(recordFields, RECORD_EVENT_PLACE_KEYS));

  if (eventType === null && eventDate === null && eventPlace === null) {
    if (fieldType !== null || fieldDate !== null || fieldPlace !== null) {
      return {
        event_type: fieldType,
        event_date: fieldDate,
        event_place: fieldPlace,
      };
    }
    const otherFacts = (persons ?? []).flatMap((person) => person.facts);
    const nonVitalOther = otherFacts.filter((fact) => {
      const lower = fact.type.toLowerCase();
      return lower !== 'birth' && lower !== 'death';
    });
    const bestOther = pickBestEventFact(nonVitalOther) ?? pickBestEventFact(otherFacts);
    if (bestOther) {
      return {
        event_type: bestOther.type,
        event_date: bestOther.date,
        event_place: bestOther.place,
      };
    }
    return {
      event_type: null,
      event_date: null,
      event_place: null,
    };
  }

  const fieldTypeMatches =
    fieldType === null || eventType === null || fieldType.toLowerCase() === eventType.toLowerCase();
  if (fieldTypeMatches) {
    if (eventType === null && fieldType !== null) {
      eventType = fieldType;
    }
    if (eventDate === null && fieldDate !== null) {
      eventDate = fieldDate;
    }
    if (eventPlace === null && fieldPlace !== null) {
      eventPlace = fieldPlace;
    }
  }

  return {
    event_type: eventType,
    event_date: eventDate,
    event_place: eventPlace,
  };
}

function findFieldValueByPriorityKeys(
  rawFieldLists: readonly unknown[],
  fieldSources: readonly Readonly<Record<string, string>>[],
  priorityKeys: readonly string[]
): string | null {
  const lookup = new Map<string, string>();
  for (const source of fieldSources) {
    for (const [key, value] of Object.entries(source)) {
      const lower = key.toLowerCase();
      if (!lookup.has(lower)) {
        lookup.set(lower, value);
      }
    }
  }
  for (const rawFields of rawFieldLists) {
    for (const field of readRecordArray(rawFields)) {
      const text = extractFieldValueText(field);
      if (!text) {
        continue;
      }
      const rawType = readNonEmptyString(field['type']);
      const shortType = rawType ? shortFactType(rawType).toLowerCase() : null;
      if (shortType && !lookup.has(shortType)) {
        lookup.set(shortType, text);
      }
      for (const val of readRecordArray(field['values'])) {
        const labelId = readNonEmptyString(val['labelId'])?.toLowerCase();
        if (labelId && !lookup.has(labelId)) {
          lookup.set(labelId, text);
        }
      }
    }
  }
  for (const key of priorityKeys) {
    const found = lookup.get(key);
    if (found) {
      return found;
    }
  }
  return null;
}

function extractRecordPersonAge(
  rawPerson: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  fieldSources: readonly Readonly<Record<string, string>>[]
): string | null {
  const display = readRecord(rawPerson['display']);
  const displayAge = display ? readNonEmptyString(display['age']) : null;
  if (displayAge) {
    return displayAge;
  }

  const ageFact = facts.find((fact) => fact.type.toLowerCase() === 'age');
  const factAge = ageFact ? (ageFact.value ?? ageFact.date) : null;
  if (factAge) {
    return factAge;
  }

  const rawFactFieldLists: unknown[] = [];
  for (const rawFact of readRecordArray(rawPerson['facts'])) {
    for (const qualifier of readRecordArray(rawFact['qualifiers'])) {
      const qName = readNonEmptyString(qualifier['name']);
      if (qName && shortFactType(qName).toLowerCase() === 'age') {
        const qVal = readNonEmptyString(qualifier['value']);
        if (qVal) {
          return qVal;
        }
      }
    }
    if (Array.isArray(rawFact['fields'])) {
      rawFactFieldLists.push(rawFact['fields']);
    }
  }

  return findFieldValueByPriorityKeys(
    [rawPerson['fields'], ...rawFactFieldLists],
    fieldSources,
    RECORD_PERSON_AGE_KEYS
  );
}

function extractRecordPersonBirthDate(
  rawPerson: Record<string, unknown>,
  facts: readonly FsFactSummary[],
  fieldSources: readonly Readonly<Record<string, string>>[]
): string | null {
  const display = readRecord(rawPerson['display']);
  const displayBirthDate = display ? readNonEmptyString(display['birthDate']) : null;
  const birthFacts = facts.filter((fact) => fact.type.toLowerCase() === 'birth' && fact.date !== null);
  const detailedBirthFactDate =
    birthFacts.find((fact) => fact.date !== null && !YEAR_ONLY_DATE_RE.test(fact.date.trim()))?.date ?? null;
  const birthFactDate = detailedBirthFactDate ?? birthFacts[0]?.date ?? null;

  if (displayBirthDate) {
    if (
      YEAR_ONLY_DATE_RE.test(displayBirthDate.trim()) &&
      birthFactDate !== null &&
      !YEAR_ONLY_DATE_RE.test(birthFactDate.trim())
    ) {
      return birthFactDate;
    }
    return displayBirthDate;
  }
  if (birthFactDate) {
    return birthFactDate;
  }

  const rawBirthFactFieldLists: unknown[] = [];
  for (const rawFact of readRecordArray(rawPerson['facts'])) {
    const rawType = readNonEmptyString(rawFact['type']);
    if (rawType && shortFactType(rawType).toLowerCase() === 'birth' && Array.isArray(rawFact['fields'])) {
      for (const field of readRecordArray(rawFact['fields'])) {
        const fieldType = readNonEmptyString(field['type']);
        if (fieldType && shortFactType(fieldType).toLowerCase() === 'date') {
          const text = extractFieldValueText(field);
          if (text) {
            return text;
          }
        }
      }
      rawBirthFactFieldLists.push(rawFact['fields']);
    }
  }

  return findFieldValueByPriorityKeys(
    [rawPerson['fields'], ...rawBirthFactFieldLists],
    fieldSources,
    RECORD_PERSON_BIRTH_DATE_KEYS
  );
}

export function normalizeRecordResponse(
  payload: unknown,
  ark: string,
  canonicalUrl: string,
  transport: FamilySearchAuthMode,
  currentYear?: number
): FsRecordResult {
  const root = readRecord(payload);
  if (!root) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch record ${ark} returned empty JSON.`);
  }

  let webOrigin = FAMILYSEARCH_ENDPOINTS.production.webOrigin;
  try {
    webOrigin = new URL(canonicalUrl).origin;
  } catch {
    webOrigin = FAMILYSEARCH_ENDPOINTS.production.webOrigin;
  }

  const descriptions = readRecordArray(root['sourceDescriptions']);
  const descById = new Map<string, Record<string, unknown>>();
  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (id) {
      descById.set(id, desc);
    }
  }

  const rootDescRef = readNonEmptyString(root['description']);
  const rootDescId = rootDescRef?.startsWith('#') ? rootDescRef.slice(1) : rootDescRef;
  const primaryDesc = (rootDescId ? descById.get(rootDescId) : undefined) ?? descriptions[0];

  let title: string | null = primaryDesc ? readLocalizedText(primaryDesc['titles']) : null;
  let rawCitation: string | null = primaryDesc ? readLocalizedText(primaryDesc['citations']) : null;
  let recordArk: string | null = null;
  let imageArk: string | null = null;
  let imageUrl: string | null = null;
  let fallbackImageUrl: string | null = null;
  const personArkByRefId = new Map<string, string>();

  for (const desc of descriptions) {
    if (!title) {
      title = readLocalizedText(desc['titles']);
    }
    if (!rawCitation) {
      rawCitation = readLocalizedText(desc['citations']);
    }

    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descAbout = readNonEmptyString(desc['about']);
    const persistentIds = extractPersistentIdentifiers(desc);

    if (descAbout?.startsWith('#')) {
      const refId = descAbout.slice(1);
      if (refId && !personArkByRefId.has(refId)) {
        const personaCandidate = persistentIds
          .map((item) => PERSONA_ARK_RE.exec(item)?.[1] ?? ANY_ARK_RE.exec(item)?.[1] ?? null)
          .find((item): item is string => item !== null);
        if (personaCandidate) {
          personArkByRefId.set(refId, personaCandidate);
        }
      }
    }

    if (!recordArk) {
      for (const candidate of [descAbout ?? '', ...persistentIds]) {
        const recMatch = RECORD_ARK_RE.exec(candidate);
        if (recMatch?.[1]) {
          recordArk = recMatch[1];
          break;
        }
      }
    }

    const links = readRecord(desc['links']);
    const imgLink = links ? (readRecord(links['image']) ?? readRecord(links['digital-artifact'])) : null;
    const imgHref = imgLink ? readNonEmptyString(imgLink['href']) : null;

    if (!imageArk) {
      const isDigitalArtifact = resType.endsWith('/digitalartifact') || resType === 'digitalartifact';
      const imageCandidates = [descAbout ?? '', ...persistentIds, imgHref ?? ''];
      for (const candidate of imageCandidates) {
        const imgArkMatch = IMAGE_ARK_RE.exec(candidate);
        if (imgArkMatch?.[1]) {
          imageArk = imgArkMatch[1];
          imageUrl = `${webOrigin}/${imageArk}`;
          break;
        }
      }
      if (!imageArk && isDigitalArtifact && descAbout && /^https?:\/\//i.test(descAbout) && !imageUrl) {
        imageUrl = descAbout;
      }
    }
    if (imgHref && !fallbackImageUrl) {
      fallbackImageUrl = imgHref;
    }
  }

  if (!imageUrl && fallbackImageUrl) {
    imageUrl = fallbackImageUrl;
  }

  const citation = cleanCitationText(rawCitation);
  const collectionTitle = inferCollectionTitle(descriptions, title, citation, [root]);

  const recordFields = extractIndexedFields(root['fields']);
  for (const desc of descriptions) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    if (resType.includes('record') && Array.isArray(desc['fields'])) {
      const descFields = extractIndexedFields(desc['fields']);
      for (const [key, value] of Object.entries(descFields)) {
        if (!Object.hasOwn(recordFields, key)) {
          recordFields[key] = value;
        }
      }
    }
  }
  const rawPersons = readRecordArray(root['persons']);
  const explicitPrincipalIdx = rawPersons.findIndex((rawPerson) => rawPerson['principal'] === true);
  const principalIdx = explicitPrincipalIdx !== -1 ? explicitPrincipalIdx : rawPersons.length > 0 ? 0 : -1;
  const orderedRawPersons =
    principalIdx > 0
      ? [
          rawPersons[principalIdx] as Record<string, unknown>,
          ...rawPersons.filter((_, idx) => idx !== principalIdx),
        ]
      : rawPersons;

  const filmMetadata = extractRecordFilmMetadata({
    rootFields: root['fields'],
    sourceDescs: descriptions,
    rawPersons: orderedRawPersons,
    recordFields,
  });

  const collectionId = extractCollectionId({
    sourceDescs: descriptions,
    gedcomx: root,
    persons: rawPersons,
    citation,
  });

  const basePersons: FsRecordPerson[] = [];
  const personNameById = new Map<string, string>();
  const personIdByRef = new Map<string, string>();
  for (let i = 0; i < rawPersons.length; i += 1) {
    const rawPerson = rawPersons[i];
    if (!rawPerson) {
      continue;
    }
    const id = readNonEmptyString(rawPerson['id']) ?? `p-${basePersons.length + 1}`;
    const personPersistentIds = extractPersistentIdentifiers(rawPerson);
    const personArk =
      personPersistentIds
        .map((item) => PERSONA_ARK_RE.exec(item)?.[1] ?? ANY_ARK_RE.exec(item)?.[1] ?? null)
        .find((item): item is string => item !== null) ??
      personArkByRefId.get(id) ??
      null;
    const indexedFields = extractIndexedFields(rawPerson['fields']);
    const extSources = i === principalIdx ? [indexedFields, recordFields] : [indexedFields];
    const facts = promoteExtDataDatesOnFacts(extractFacts(rawPerson), extSources);
    const person: FsRecordPerson = {
      id,
      ark: personArk,
      name: extractPersonName(rawPerson),
      role: rawPerson['principal'] === true ? 'principal' : null,
      gender: extractPersonGender(rawPerson),
      age: extractRecordPersonAge(rawPerson, facts, extSources),
      birth_date: extractRecordPersonBirthDate(rawPerson, facts, extSources),
      facts,
      indexed_fields: indexedFields,
    };
    basePersons.push(person);
    personNameById.set(id, person.name);
    personIdByRef.set(id, id);
    if (personArk) {
      personIdByRef.set(personArk, id);
      const arkTail = personArk.slice(personArk.lastIndexOf('/') + 1);
      if (arkTail) {
        personIdByRef.set(arkTail, id);
      }
    }
  }

  const extraFactsByPersonId = new Map<string, FsFactSummary[]>();
  const appendExtraPersonFacts = (personRef: string | null, factsToAdd: readonly FsFactSummary[]): void => {
    if (!personRef || factsToAdd.length === 0) {
      return;
    }
    const resolvedId = personIdByRef.get(personRef);
    if (!resolvedId) {
      return;
    }
    const bucket = extraFactsByPersonId.get(resolvedId);
    if (bucket) {
      bucket.push(...factsToAdd);
    } else {
      extraFactsByPersonId.set(resolvedId, [...factsToAdd]);
    }
  };

  const relationships: FsRecordRelationship[] = [];
  const relationshipFacts: FsRecordRelationshipFact[] = [];
  for (const rawRel of readRecordArray(root['relationships'])) {
    const rawType = readNonEmptyString(rawRel['type']) ?? 'Relationship';
    const relType = shortFactType(rawType);
    const person1Id = extractRecordPersonRefId(rawRel['person1']);
    const person2Id = extractRecordPersonRefId(rawRel['person2']);
    const resolvedPerson1Id = person1Id ? (personIdByRef.get(person1Id) ?? person1Id) : null;
    const resolvedPerson2Id = person2Id ? (personIdByRef.get(person2Id) ?? person2Id) : null;
    const person1Name = resolvedPerson1Id ? (personNameById.get(resolvedPerson1Id) ?? null) : null;
    const person2Name = resolvedPerson2Id ? (personNameById.get(resolvedPerson2Id) ?? null) : null;
    const relFacts = extractFacts(rawRel);
    relationships.push({
      type: relType,
      person1_id: person1Id,
      person1_name: person1Name,
      person2_id: person2Id,
      person2_name: person2Name,
      facts: relFacts,
    });
    for (const fact of relFacts) {
      relationshipFacts.push({
        ...fact,
        relationship_type: relType,
        person1_id: person1Id,
        person1_name: person1Name,
        person2_id: person2Id,
        person2_name: person2Name,
      });
    }
    if (relType.toLowerCase() === 'couple' && relFacts.length > 0) {
      appendExtraPersonFacts(person1Id, relFacts);
      appendExtraPersonFacts(person2Id, relFacts);
    }
  }

  for (const rawEvent of readRecordArray(root['events'])) {
    const eventFact = extractFactSummary(rawEvent);
    if (!eventFact) {
      continue;
    }
    for (const role of readRecordArray(rawEvent['roles'])) {
      const rolePersonRef = extractRecordPersonRefId(role['person']);
      appendExtraPersonFacts(rolePersonRef, [eventFact]);
    }
  }

  const persons: FsRecordPerson[] = basePersons.map((person) => {
    const extraFacts = extraFactsByPersonId.get(person.id);
    if (!extraFacts || extraFacts.length === 0) {
      return person;
    }
    const mergedFacts = mergeUniqueFacts(person.facts, extraFacts);
    return mergedFacts === person.facts ? person : { ...person, facts: mergedFacts };
  });

  const principal: FsRecordPerson | null = principalIdx !== -1 ? (persons[principalIdx] ?? null) : null;
  const principalName: string | null = isResolvedPersonName(principal?.name)
    ? scrubNullableSsnText(principal.name)
    : null;

  const primaryDescAbout = primaryDesc ? readNonEmptyString(primaryDesc['about']) : null;
  const primaryDescTargetId = primaryDescAbout?.startsWith('#') ? primaryDescAbout.slice(1) : null;
  const rootDescTargetId = rootDescId && rootDescId.startsWith('sd_') ? rootDescId.slice(3) : null;
  const queriedPerson =
    persons.find((p) => p.ark !== null && p.ark.toLowerCase() === ark.toLowerCase()) ??
    (primaryDescTargetId ? persons.find((p) => p.id === primaryDescTargetId) : undefined) ??
    (rootDescTargetId ? persons.find((p) => p.id === rootDescTargetId) : undefined) ??
    null;

  const resolvedTitlePersonName = isResolvedPersonName(queriedPerson?.name)
    ? queriedPerson.name
    : isResolvedPersonName(principal?.name)
      ? principal.name
      : null;
  const resolvedTitle = replaceUnknownTitlePrefix(title, resolvedTitlePersonName);

  const coverageDates: string[] = [];
  for (const desc of descriptions) {
    const resType = (readNonEmptyString(desc['resourceType']) ?? '').toLowerCase();
    const descId = readNonEmptyString(desc['id']) ?? '';
    if (resType.includes('collection') || COLLECTION_REF_ID_RE.test(descId)) {
      continue;
    }
    for (const cov of readRecordArray(desc['coverage'])) {
      const temporal = readRecord(cov['temporal']);
      const covDate = temporal
        ? (readNonEmptyString(temporal['original']) ??
          extractFirstFieldText(temporal['fields'], 'Date') ??
          readNonEmptyString(temporal['formal']))
        : null;
      if (covDate) {
        coverageDates.push(covDate);
      }
    }
  }

  const primaryEvent = extractRecordPrimaryEvent({
    principal,
    queriedPerson,
    persons,
    relationshipFacts,
    sourceDescs: descriptions,
    recordFields,
  });

  const privacyWarning = computeRecordPrivacyWarning({
    title: resolvedTitle,
    collectionTitle,
    persons,
    principalIndex: principalIdx,
    relationshipFacts,
    recordFields,
    coverageDates,
    currentYear,
  });

  const imageNumberNote =
    imageArk && filmMetadata.image_number && filmMetadata.digital_film_number
      ? `image_number (${filmMetadata.image_number}) may be waypoint-local on multi-item reels rather than a reel-global DGS frame index; use \`kinloom familysearch download ${imageArk} [--offset N]\` for exact frame targeting.`
      : undefined;

  return {
    ok: true,
    ark,
    record_ark: recordArk,
    title: scrubNullableSsnText(resolvedTitle) ?? ark,
    collection_id: collectionId,
    collection_title: collectionTitle,
    event_type: primaryEvent.event_type,
    event_date: primaryEvent.event_date,
    event_place: primaryEvent.event_place,
    citation: scrubNullableSsnText(citation),
    principal_name: principalName,
    principal,
    queried_person: queriedPerson,
    persons,
    relationships,
    relationship_facts: relationshipFacts,
    record_fields: recordFields,
    dgs_number: filmMetadata.digital_film_number,
    film_number: filmMetadata.fhl_film_number,
    fhl_film_number: filmMetadata.fhl_film_number,
    digital_film_number: filmMetadata.digital_film_number,
    image_number: filmMetadata.image_number,
    ...(imageNumberNote ? { image_number_note: imageNumberNote } : {}),
    privacy_warning: privacyWarning,
    image_ark: imageArk,
    image_url: imageUrl,
    url: canonicalUrl,
    transport,
  };
}

export function parseCatalogIdentifier(
  rawIdentifier: string | null,
  fallbackId: string,
  webOrigin: string
): { readonly id: string; readonly url: string } {
  if (!rawIdentifier) {
    return { id: fallbackId, url: `${webOrigin}/search/catalog/${encodeURIComponent(fallbackId)}` };
  }
  const itemMatch = /\/catalog\/item\/(?:[a-z][a-z0-9_-]*:)?([A-Za-z0-9._-]+)\/?$/i.exec(rawIdentifier);
  if (itemMatch?.[1]) {
    const id = itemMatch[1];
    return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
  }
  const bareSchemeMatch = /^(?:koha|olib):([A-Za-z0-9._-]+)$/i.exec(rawIdentifier);
  if (bareSchemeMatch?.[1]) {
    const id = bareSchemeMatch[1];
    return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
  }
  if (!/^https?:\/\//i.test(rawIdentifier)) {
    const genericNumericScheme = /^[a-z][a-z0-9_-]*:(\d+)$/i.exec(rawIdentifier);
    if (genericNumericScheme?.[1]) {
      const id = genericNumericScheme[1];
      return { id, url: `${webOrigin}/search/catalog/${encodeURIComponent(id)}` };
    }
  }
  if (/^https?:\/\//i.test(rawIdentifier)) {
    return { id: rawIdentifier, url: rawIdentifier };
  }
  return { id: rawIdentifier, url: `${webOrigin}/search/catalog/${encodeURIComponent(rawIdentifier)}` };
}
