import { readNonEmptyString, readRecord, readRecordArray, shortFactType } from '../identifiers.js';

export const PERSONA_ARK_RE = /(ark:\/61903\/1:1:[A-Za-z0-9._-]+)/;

const SENSITIVE_FIELD_RE =
  /ssn|social[_\s-]*security|soc[_\s-]*sec|ss[_\s-]*(?:num|no|nbr|id)|(?:(?<![a-z])(?:tele)?phone|(?:source|home|work|cell|mobile|contact|business|office|personal|residential|day|evening|alt(?:ernate)?|other|landline|primary|secondary)[_\s-]*phone|telephone)(?!tic)|(?:(?<![a-z])|source[_\s-]*)tel[_\s-]*(?:num(?:ber)?|nbr|no)(?![a-z])/i;

const CAMEL_PHONE_FIELD_RE = /[a-z]Phone(?!tic)/;

export function extractFieldValueText(field: Record<string, unknown>): string | null {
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

export function extractTypedFieldText(rawFields: unknown, targetTail: string): string | null {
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

export function extractFirstFieldText(rawFields: unknown, preferredTail?: string): string | null {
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

export function normalizeFieldFilterToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/orig$/, '');
}

export function isSensitiveFieldKey(raw: string): boolean {
  return SENSITIVE_FIELD_RE.test(raw) || CAMEL_PHONE_FIELD_RE.test(raw);
}

export function extractRecordPersonRefId(ref: unknown): string | null {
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
