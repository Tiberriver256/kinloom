import { collapseWhitespace } from '../../../runtime/parse.js';
import { readNonEmptyString, readRecord, readRecordArray, shortFactType } from '../identifiers.js';
import { extractFirstFieldText } from './fields.js';

const UNKNOWN_NAME_PLACEHOLDER_RE = /^<unknown>$/i;

const NAME_PART_ORDER: Readonly<Record<string, number>> = {
  prefix: 0,
  given: 1,
  surname: 2,
  suffix: 3,
};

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

export function isResolvedPersonName(name: string | null | undefined): name is string {
  return Boolean(name && name !== '(unknown name)' && !UNKNOWN_NAME_PLACEHOLDER_RE.test(name));
}

export function replaceUnknownTitlePrefix(title: string | null, resolvedName: string | null): string | null {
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

export function extractPersonGender(person: Record<string, unknown>): string | null {
  const display = readRecord(person['display']);
  const displayGender = display ? readNonEmptyString(display['gender']) : null;
  if (displayGender) {
    return displayGender;
  }
  const gender = readRecord(person['gender']);
  const rawType = gender ? readNonEmptyString(gender['type']) : null;
  return rawType ? shortFactType(rawType) : null;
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
