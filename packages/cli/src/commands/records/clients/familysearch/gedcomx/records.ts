import { collapseWhitespace } from '../../../runtime/parse.js';
import { isPlainRecord } from '../../../runtime/primitives.js';
import {
  ANY_ARK_RE,
  COMPOUND_DGS_SUFFIX_RE,
  cleanCitationText,
  containsEmbeddedSsn,
  DGS_CHILD_NAME_RE,
  extractAllIdentifierStrings,
  extractPersistentIdentifiers,
  IMAGE_ARK_RE,
  isSensitiveSsnValue,
  normalizeDgsNumber,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  scrubSsnText,
  shortFactType,
} from '../identifiers.js';
import { normalizePlaceText } from '../normalizerResultHelpers.js';
import { extractSourceMemoryId } from '../searchQuery.js';
import {
  FAMILYSEARCH_DOSSIER_PRIVACY_WARNING,
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_LIVING_BIRTH_WINDOW_YEARS,
  FAMILYSEARCH_LIVING_WARNING,
  FAMILYSEARCH_RECORD_PRIVACY_EVENT_YEAR,
  FAMILYSEARCH_RECORD_PRIVACY_WARNING,
  type FamilySearchAuthMode,
  FamilySearchError,
  type FsAncestryResult,
  type FsFactSummary,
  type FsMemoriesResult,
  type FsPersonResult,
  type FsRecordPerson,
  type FsRecordRelationship,
  type FsRecordRelationshipFact,
  type FsRecordResult,
  type FsRelatedPerson,
  type FsSourcesResult,
} from '../types.js';
import { extractFactSummary, extractFacts } from './facts.js';
import {
  extractFieldValueText,
  extractFirstFieldText,
  extractRecordPersonRefId,
  isSensitiveFieldKey,
  normalizeFieldFilterToken,
  PERSONA_ARK_RE,
} from './fields.js';
import {
  extractPersonGender,
  extractPersonName,
  isResolvedPersonName,
  replaceUnknownTitlePrefix,
} from './primitives.js';
import {
  COLLECTION_REF_ID_RE,
  extractCollectionId,
  extractPrimarySearchEvent,
  inferCollectionTitle,
  pickBestEventFact,
} from './search.js';

const RECORD_ARK_RE = /(ark:\/61903\/1:2:[A-Za-z0-9._-]+)/;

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
