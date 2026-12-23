import {
  isSensitiveSsnValue,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
  scrubNullableSsnText,
  shortFactType,
} from '../identifiers.js';
import { normalizePlaceText, selectMoreSpecificPlace } from '../normalizerResultHelpers.js';
import type { FsFactSummary } from '../types.js';
import { extractFirstFieldText, extractTypedFieldText, isSensitiveFieldKey } from './fields.js';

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

export function extractFactSummary(rawFact: Record<string, unknown>): FsFactSummary | null {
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
