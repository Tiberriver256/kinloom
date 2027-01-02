import { edtfYearBounds } from '../edtf.js';
import { UNICODE_LIVING_BOUNDARY_PREFIX } from './policy.js';
import {
  buildPatternPrefilter,
  buildPrefixTrieRegexBody,
  mayMatchPattern,
  mayMatchPrefilter,
  registerPatternPrefilter,
  type WordTokenPrefilter,
} from './prefilter.js';

export interface LivingNamePerson {
  full_name?: unknown;
  given_name?: unknown;
  surname?: unknown;
  alt_names?: unknown;
  birth_edtf?: unknown;
}

export interface LivingNameTarget {
  location: string;
  text: string;
  /** Optional latest calendar year of the entity being scanned (e.g. 1791 for a 1791 event). */
  maxYear?: number | null | undefined;
}

export interface LivingNameHit {
  location: string;
  match: string;
}

export interface DerivedLivingNameRule {
  pattern: RegExp;
  /** Derived First Surname only applies when target.maxYear is null/undefined or >= minYear. */
  minYear: number | null;
}

export interface CompiledLivingNameMatcher {
  exactPattern: RegExp | null;
  derivedRules: DerivedLivingNameRule[];
  deceasedSupersetPattern?: RegExp | null | undefined;
}

export interface CompileLivingNameMatcherOptions {
  /** Optional explicit reference year used to clamp derived minYear bounds (zero ambient Date). */
  referenceYear?: number | undefined;
}

export const NARRATIVE_POSTHUMOUS_HORIZON_YEARS = 100;

export interface NarrativeMaxYearInput {
  subjectPersonId?: string | null | undefined;
  personIds: readonly string[];
  eventIds: readonly string[];
  livingIds: ReadonlySet<string>;
  deathYearByPersonId: ReadonlyMap<string, number | null>;
  eventMaxYearById: ReadonlyMap<string, number | null>;
}

export interface SourceCitingEventLike {
  edtf_date?: unknown;
  sources?: unknown;
}

const MAX_LIVING_NAME_HITS = 50;
const UNICODE_WORD_CHAR_RE = /[\p{L}\p{N}_]/u;
const matcherCombinedPrefilter = new WeakMap<CompiledLivingNameMatcher, WordTokenPrefilter>();

export function extractLatestEdtfYear(raw: unknown): number | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const bounds = edtfYearBounds(raw);
  return bounds ? bounds[1] : null;
}

export function extractEarliestEdtfYear(raw: unknown): number | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const bounds = edtfYearBounds(raw);
  return bounds ? bounds[0] : null;
}

export function computeSourceMaxYearById(
  events: readonly SourceCitingEventLike[]
): Map<string, number | null> {
  const sourceMaxYearById = new Map<string, number | null>();
  for (const event of events) {
    const rawSources = event.sources;
    if (!Array.isArray(rawSources) || rawSources.length === 0) {
      continue;
    }
    const eventYear = extractLatestEdtfYear(event.edtf_date);
    for (const ref of rawSources) {
      let sourceId = '';
      if (typeof ref === 'string') {
        sourceId = ref.trim();
      } else if (typeof ref === 'object' && ref !== null && 'source_id' in ref) {
        const candidate = (ref as { source_id?: unknown }).source_id;
        if (typeof candidate === 'string') {
          sourceId = candidate.trim();
        }
      }
      if (!sourceId) {
        continue;
      }
      const prev = sourceMaxYearById.get(sourceId);
      if (prev === undefined) {
        sourceMaxYearById.set(sourceId, eventYear);
      } else if (prev !== null) {
        sourceMaxYearById.set(sourceId, eventYear === null ? null : Math.max(prev, eventYear));
      }
    }
  }
  return sourceMaxYearById;
}

export function resolveNarrativeMaxYear(input: NarrativeMaxYearInput): number | null {
  const { subjectPersonId, personIds, eventIds, livingIds, deathYearByPersonId, eventMaxYearById } = input;
  const hasSubject = Boolean(subjectPersonId);
  if (!hasSubject && personIds.length === 0) {
    return null;
  }
  let maxDeathYear: number | null = null;
  if (subjectPersonId) {
    if (livingIds.has(subjectPersonId)) {
      return null;
    }
    const subjDeath = deathYearByPersonId.get(subjectPersonId) ?? null;
    if (subjDeath === null) {
      return null;
    }
    maxDeathYear = subjDeath;
  }
  for (const personId of personIds) {
    if (livingIds.has(personId)) {
      return null;
    }
    const deathYear = deathYearByPersonId.get(personId) ?? null;
    if (deathYear === null) {
      return null;
    }
    maxDeathYear = maxDeathYear === null ? deathYear : Math.max(maxDeathYear, deathYear);
  }
  if (maxDeathYear === null) {
    return null;
  }
  let narrativeMaxYear = maxDeathYear + NARRATIVE_POSTHUMOUS_HORIZON_YEARS;
  for (const eventId of eventIds) {
    const eventYear = eventMaxYearById.get(eventId);
    if (typeof eventYear === 'number' && eventYear > narrativeMaxYear) {
      narrativeMaxYear = eventYear;
    }
  }
  return narrativeMaxYear;
}

function extractFirstTokenIfAtLeast(
  raw: unknown,
  minTokenCount: 2 | 3,
  matchingLastLower?: string
): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const len = raw.length;
  let start = 0;
  while (start < len && raw.charCodeAt(start) <= 32) {
    start += 1;
  }
  let end = len;
  while (end > start && raw.charCodeAt(end - 1) <= 32) {
    end -= 1;
  }
  if (start >= end) {
    return null;
  }

  let firstEnd = start;
  while (firstEnd < end && raw.charCodeAt(firstEnd) > 32) {
    firstEnd += 1;
  }
  if (firstEnd >= end) {
    return null;
  }

  let cur = firstEnd;
  let tokenCount = 1;
  let lastTokenStart = start;
  while (cur < end) {
    while (cur < end && raw.charCodeAt(cur) <= 32) {
      cur += 1;
    }
    if (cur < end) {
      lastTokenStart = cur;
      tokenCount += 1;
      while (cur < end && raw.charCodeAt(cur) > 32) {
        cur += 1;
      }
    }
  }

  if (tokenCount < minTokenCount) {
    return null;
  }
  if (matchingLastLower !== undefined && raw.slice(lastTokenStart, end).toLowerCase() !== matchingLastLower) {
    return null;
  }
  return raw.slice(start, firstEnd);
}

function derivedFirstSurname(person: LivingNamePerson): string | null {
  const surname = typeof person.surname === 'string' ? person.surname.trim() : '';
  if (!surname) {
    return null;
  }
  let first = extractFirstTokenIfAtLeast(person.given_name, 2);
  if (!first) {
    first = extractFirstTokenIfAtLeast(person.full_name, 3, surname.toLowerCase());
    if (!first) {
      return null;
    }
  }
  if (first.length + 1 + surname.length < 6) {
    return null;
  }
  return `${first} ${surname}`;
}

interface CandidateKeyLeadFilter {
  readonly mask: number;
  readonly hasNonAscii: boolean;
}

function asciiLeadCharBit(c: number): number {
  const lower = c >= 65 && c <= 90 ? c | 32 : c;
  if (lower >= 97 && lower <= 122) {
    return 1 << (lower - 97);
  }
  if (lower >= 48 && lower <= 57) {
    return 1 << 26;
  }
  return 1 << 27;
}

function buildCandidateKeyLeadFilter(keys: Iterable<string>): CandidateKeyLeadFilter {
  let mask = 0;
  let hasNonAscii = false;
  for (const key of keys) {
    if (key.length === 0) {
      continue;
    }
    const c = key.charCodeAt(0);
    if (c >= 128) {
      hasNonAscii = true;
    } else {
      mask |= asciiLeadCharBit(c);
    }
  }
  return { mask, hasNonAscii };
}

function leadCharMatchesFilter(raw: unknown, filter: CandidateKeyLeadFilter): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  const len = raw.length;
  let i = 0;
  while (i < len && raw.charCodeAt(i) <= 32) {
    i += 1;
  }
  if (i >= len) {
    return false;
  }
  const c = raw.charCodeAt(i);
  if (c >= 128) {
    return filter.hasNonAscii;
  }
  return (filter.mask & asciiLeadCharBit(c)) !== 0;
}

function addDeceasedExactNameKeysIfRelevant(
  person: LivingNamePerson,
  candidateDerivedKeys: { readonly has: (key: string) => boolean },
  deceasedNameKeys: Set<string>,
  leadFilter: CandidateKeyLeadFilter
): void {
  const fullNameMatches = leadCharMatchesFilter(person.full_name, leadFilter);
  if (fullNameMatches && typeof person.full_name === 'string') {
    const cleaned = person.full_name.trim();
    if (cleaned.length >= 6) {
      const lower = cleaned.toLowerCase();
      if (candidateDerivedKeys.has(lower)) {
        deceasedNameKeys.add(lower);
      }
    }
  }
  if (Array.isArray(person.alt_names)) {
    for (let i = 0; i < person.alt_names.length; i += 1) {
      const raw = person.alt_names[i];
      if (leadCharMatchesFilter(raw, leadFilter) && typeof raw === 'string') {
        const cleaned = raw.trim();
        if (cleaned.length >= 6) {
          const lower = cleaned.toLowerCase();
          if (candidateDerivedKeys.has(lower)) {
            deceasedNameKeys.add(lower);
          }
        }
      }
    }
  }
  if (fullNameMatches || leadCharMatchesFilter(person.given_name, leadFilter)) {
    const derived = derivedFirstSurname(person);
    if (derived) {
      const lower = derived.toLowerCase();
      if (candidateDerivedKeys.has(lower)) {
        deceasedNameKeys.add(lower);
      }
    }
  }
}

function addStoredMultiwordNames(person: LivingNamePerson, out: Set<string>): void {
  if (typeof person.full_name === 'string') {
    const cleaned = person.full_name.trim();
    if (cleaned.length >= 6 && cleaned.includes(' ')) {
      out.add(cleaned);
    }
  }
  if (Array.isArray(person.alt_names)) {
    for (const raw of person.alt_names) {
      if (typeof raw === 'string') {
        const cleaned = raw.trim();
        if (cleaned.length >= 6 && cleaned.includes(' ')) {
          out.add(cleaned);
        }
      }
    }
  }
}

function charBeforeIndex(text: string, idx: number): string {
  const prevCode = text.charCodeAt(idx - 1);
  if (idx >= 2 && prevCode >= 0xdc00 && prevCode <= 0xdfff) {
    return text.slice(idx - 2, idx);
  }
  return text.charAt(idx - 1);
}

function charAtIndex(text: string, idx: number): string {
  const code = text.charCodeAt(idx);
  if (idx + 1 < text.length && code >= 0xd800 && code <= 0xdbff) {
    return text.slice(idx, idx + 2);
  }
  return text.charAt(idx);
}

function containsWordBoundedSubstring(haystackLower: string, needleLower: string): boolean {
  if (haystackLower.length <= needleLower.length) {
    return false;
  }
  let searchFrom = 0;
  const maxStart = haystackLower.length - needleLower.length;
  while (searchFrom <= maxStart) {
    const idx = haystackLower.indexOf(needleLower, searchFrom);
    if (idx === -1) {
      return false;
    }
    const beforeOk = idx === 0 || !UNICODE_WORD_CHAR_RE.test(charBeforeIndex(haystackLower, idx));
    const afterIdx = idx + needleLower.length;
    const afterOk =
      afterIdx === haystackLower.length || !UNICODE_WORD_CHAR_RE.test(charAtIndex(haystackLower, afterIdx));
    if (beforeOk && afterOk) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

const UNICODE_WORD_SPAN_RE = /[\p{L}\p{N}_]+/gu;

function collectDeceasedSupersetNames(
  livingLabels: readonly string[],
  deceasedPeople: readonly LivingNamePerson[],
  livingPrefilter: WordTokenPrefilter | null
): string[] {
  if (livingLabels.length === 0 || deceasedPeople.length === 0) {
    return [];
  }
  const candidateDeceased = new Set<string>();
  for (let i = 0; i < deceasedPeople.length; i += 1) {
    const deceased = deceasedPeople[i];
    if (!deceased) continue;
    if (typeof deceased.full_name === 'string') {
      const cleaned = deceased.full_name.trim();
      if (cleaned.length >= 6 && cleaned.includes(' ') && mayMatchPrefilter(livingPrefilter, cleaned)) {
        candidateDeceased.add(cleaned);
      }
    }
    if (Array.isArray(deceased.alt_names)) {
      for (let j = 0; j < deceased.alt_names.length; j += 1) {
        const raw = deceased.alt_names[j];
        if (typeof raw === 'string') {
          const cleaned = raw.trim();
          if (cleaned.length >= 6 && cleaned.includes(' ') && mayMatchPrefilter(livingPrefilter, cleaned)) {
            candidateDeceased.add(cleaned);
          }
        }
      }
    }
  }
  if (candidateDeceased.size === 0) {
    return [];
  }

  // Index unique living labels in O(L) by exact single word or consecutive 2-word bigram so
  // each deceased name only tests living labels sharing an exact consecutive word pair.
  const seenLiving = new Set<string>();
  const singleWordLiving = new Set<string>();
  const livingByBigram = new Map<string, string[]>();
  const fallbackLivingLowers: string[] = [];

  for (let i = 0; i < livingLabels.length; i += 1) {
    const raw = livingLabels[i];
    if (!raw) {
      continue;
    }
    const lower = raw.toLowerCase();
    if (seenLiving.has(lower)) {
      continue;
    }
    seenLiving.add(lower);

    const spans = lower.match(UNICODE_WORD_SPAN_RE);
    if (!spans || spans.length === 0) {
      fallbackLivingLowers.push(lower);
      continue;
    }
    const first = spans[0];
    if (!first) {
      fallbackLivingLowers.push(lower);
      continue;
    }
    if (spans.length === 1) {
      if (first.length === lower.length) {
        singleWordLiving.add(first);
      } else {
        fallbackLivingLowers.push(lower);
      }
      continue;
    }
    const second = spans[1];
    if (!second) {
      fallbackLivingLowers.push(lower);
      continue;
    }
    const startsWithFirst = lower.startsWith(first);
    const secondBoundedOnRight = spans.length > 2 || lower.endsWith(second);
    if (startsWithFirst && secondBoundedOnRight) {
      const bigramKey = `${first}\0${second}`;
      const bucket = livingByBigram.get(bigramKey);
      if (bucket) {
        bucket.push(lower);
      } else {
        livingByBigram.set(bigramKey, [lower]);
      }
    } else {
      fallbackLivingLowers.push(lower);
    }
  }

  const supersets: string[] = [];
  for (const deceasedName of candidateDeceased) {
    const deceasedLower = deceasedName.toLowerCase();
    let matched = false;

    const spans = deceasedLower.match(UNICODE_WORD_SPAN_RE);
    if (spans && spans.length > 0) {
      if (singleWordLiving.size > 0) {
        for (let i = 0; i < spans.length; i += 1) {
          const tok = spans[i];
          if (tok && deceasedLower.length > tok.length && singleWordLiving.has(tok)) {
            matched = true;
            break;
          }
        }
      }
      if (!matched && livingByBigram.size > 0) {
        for (let i = 0; i + 1 < spans.length; i += 1) {
          const left = spans[i];
          const right = spans[i + 1];
          if (!left || !right) {
            continue;
          }
          const bucket = livingByBigram.get(`${left}\0${right}`);
          if (!bucket) {
            continue;
          }
          for (let j = 0; j < bucket.length; j += 1) {
            const candidate = bucket[j];
            if (candidate && containsWordBoundedSubstring(deceasedLower, candidate)) {
              matched = true;
              break;
            }
          }
          if (matched) {
            break;
          }
        }
      }
    }

    if (!matched && fallbackLivingLowers.length > 0) {
      for (let i = 0; i < fallbackLivingLowers.length; i += 1) {
        const candidate = fallbackLivingLowers[i];
        if (candidate && containsWordBoundedSubstring(deceasedLower, candidate)) {
          matched = true;
          break;
        }
      }
    }

    if (matched) {
      supersets.push(deceasedName);
    }
  }
  return supersets;
}

function collectDeceasedSupersetSpans(pattern: RegExp, text: string): Array<[number, number]> {
  if (!mayMatchPattern(pattern, text)) {
    return [];
  }
  const hasLeadingBoundaryGroup = pattern.source.startsWith(UNICODE_LIVING_BOUNDARY_PREFIX);
  const spans: Array<[number, number]> = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const prefix = hasLeadingBoundaryGroup ? (match[1] ?? '') : '';
    const matchedText = hasLeadingBoundaryGroup ? match[2] : match[0];
    if (!matchedText) {
      continue;
    }
    const start = match.index + prefix.length;
    spans.push([start, start + matchedText.length]);
  }
  return spans;
}

function isStrictlyInsideSpan(
  matchStart: number,
  matchEnd: number,
  spans: readonly [number, number][]
): boolean {
  const matchLen = matchEnd - matchStart;
  for (const [spanStart, spanEnd] of spans) {
    if (spanStart <= matchStart && matchEnd <= spanEnd && spanEnd - spanStart > matchLen) {
      return true;
    }
  }
  return false;
}

function buildUnicodeAlternationRegex(names: readonly string[]): RegExp | null {
  if (names.length === 0) {
    return null;
  }
  const uniqueNames = [...new Set(names)].toSorted((a, b) => b.length - a.length);
  const body = buildPrefixTrieRegexBody(uniqueNames, true);
  const pattern = new RegExp(`${UNICODE_LIVING_BOUNDARY_PREFIX}${body})(?![\\p{L}\\p{N}_])`, 'giu');
  registerPatternPrefilter(pattern, uniqueNames, true);
  return pattern;
}

export function compileLivingNameMatcher(
  livingPeople: readonly LivingNamePerson[],
  deceasedPeople: readonly LivingNamePerson[] = [],
  options?: CompileLivingNameMatcherOptions
): CompiledLivingNameMatcher {
  const exactNames = new Set<string>();
  const candidateDerivedByKey = new Map<string, { label: string; minYear: number | null }>();

  for (const person of livingPeople) {
    addStoredMultiwordNames(person, exactNames);
    const derived = derivedFirstSurname(person);
    if (derived) {
      const key = derived.toLowerCase();
      const birthYear = extractEarliestEdtfYear(person.birth_edtf);
      let minYear = birthYear !== null ? birthYear - 2 : null;
      if (minYear !== null && options?.referenceYear !== undefined && minYear > options.referenceYear) {
        minYear = options.referenceYear;
      }
      const existing = candidateDerivedByKey.get(key);
      if (!existing) {
        candidateDerivedByKey.set(key, { label: derived, minYear });
      } else if (existing.minYear === null || minYear === null) {
        existing.minYear = null;
      } else if (minYear < existing.minYear) {
        existing.minYear = minYear;
      }
    }
  }

  if (candidateDerivedByKey.size > 0 && deceasedPeople.length > 0) {
    const leadFilter = buildCandidateKeyLeadFilter(candidateDerivedByKey.keys());
    const deceasedCollisions = new Set<string>();
    for (let i = 0; i < deceasedPeople.length; i += 1) {
      const deceased = deceasedPeople[i];
      if (deceased) {
        addDeceasedExactNameKeysIfRelevant(deceased, candidateDerivedByKey, deceasedCollisions, leadFilter);
      }
    }
    for (const collided of deceasedCollisions) {
      candidateDerivedByKey.delete(collided);
    }
  }

  const byMinYear = new Map<number | null, string[]>();
  const allCombinedLabels: string[] = [...exactNames];
  for (const { label, minYear } of candidateDerivedByKey.values()) {
    allCombinedLabels.push(label);
    const bucket = byMinYear.get(minYear);
    if (bucket) {
      bucket.push(label);
    } else {
      byMinYear.set(minYear, [label]);
    }
  }
  const derivedRules: DerivedLivingNameRule[] = [];
  for (const [minYear, labels] of byMinYear.entries()) {
    const pattern = buildUnicodeAlternationRegex(labels);
    if (pattern) {
      derivedRules.push({ pattern, minYear });
    }
  }

  const combinedPrefilter =
    allCombinedLabels.length > 0 ? buildPatternPrefilter(allCombinedLabels, true) : null;

  const deceasedSupersetPattern = buildUnicodeAlternationRegex(
    collectDeceasedSupersetNames(allCombinedLabels, deceasedPeople, combinedPrefilter)
  );

  const matcher: CompiledLivingNameMatcher = {
    exactPattern: buildUnicodeAlternationRegex([...exactNames]),
    derivedRules,
    deceasedSupersetPattern,
  };
  if (combinedPrefilter && (matcher.exactPattern ? 1 : 0) + derivedRules.length > 0) {
    matcherCombinedPrefilter.set(matcher, combinedPrefilter);
  }
  return matcher;
}

export function mayMatchLivingNameMatcher(matcher: CompiledLivingNameMatcher, text: string): boolean {
  if (!text) {
    return false;
  }
  if (!matcher.exactPattern && matcher.derivedRules.length === 0) {
    return false;
  }
  const combined = matcherCombinedPrefilter.get(matcher);
  if (combined) {
    return mayMatchPrefilter(combined, text);
  }
  if (matcher.exactPattern && mayMatchPattern(matcher.exactPattern, text)) {
    return true;
  }
  for (const rule of matcher.derivedRules) {
    if (mayMatchPattern(rule.pattern, text)) {
      return true;
    }
  }
  return false;
}

export function collectLivingNameRegexLabels(
  livingPeople: readonly LivingNamePerson[],
  deceasedPeople: readonly LivingNamePerson[] = []
): string[] {
  const names = new Set<string>();
  const candidateDerived = new Map<string, string>();
  for (const person of livingPeople) {
    addStoredMultiwordNames(person, names);
    const derived = derivedFirstSurname(person);
    if (derived) {
      const lower = derived.toLowerCase();
      if (!candidateDerived.has(lower)) {
        candidateDerived.set(lower, derived);
      }
    }
  }
  if (candidateDerived.size > 0) {
    const leadFilter = buildCandidateKeyLeadFilter(candidateDerived.keys());
    const deceasedCollisions = new Set<string>();
    for (let i = 0; i < deceasedPeople.length; i += 1) {
      const deceased = deceasedPeople[i];
      if (deceased) {
        addDeceasedExactNameKeysIfRelevant(deceased, candidateDerived, deceasedCollisions, leadFilter);
      }
    }
    for (const [lower, label] of candidateDerived.entries()) {
      if (!deceasedCollisions.has(lower)) {
        names.add(label);
      }
    }
  }
  return [...names];
}

export function compileLivingNameRegex(
  livingPeople: readonly LivingNamePerson[],
  deceasedPeople: readonly LivingNamePerson[] = []
): RegExp | null {
  return buildUnicodeAlternationRegex(collectLivingNameRegexLabels(livingPeople, deceasedPeople));
}

export function collectLivingNameHits(
  pattern: RegExp | null,
  targets: readonly LivingNameTarget[]
): LivingNameHit[] {
  if (!pattern) {
    return [];
  }
  const hasLeadingBoundaryGroup = pattern.source.startsWith(UNICODE_LIVING_BOUNDARY_PREFIX);
  const hits: LivingNameHit[] = [];
  for (const target of targets) {
    if (!target.text || !mayMatchPattern(pattern, target.text)) {
      continue;
    }
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(target.text)) !== null) {
      if (hits.length >= MAX_LIVING_NAME_HITS) {
        return hits;
      }
      const text = hasLeadingBoundaryGroup ? match[2] : match[0];
      if (text) {
        hits.push({ location: target.location, match: text });
      }
    }
  }
  return hits;
}

export function collectLivingNameHitsWithMatcher(
  matcher: CompiledLivingNameMatcher,
  targets: readonly LivingNameTarget[]
): LivingNameHit[] {
  if (!matcher.exactPattern && matcher.derivedRules.length === 0) {
    return [];
  }
  const deceasedSupersetPattern = matcher.deceasedSupersetPattern ?? null;
  const combined = matcherCombinedPrefilter.get(matcher);
  const hits: LivingNameHit[] = [];
  const seen = new Set<string>();
  const scanPattern = (
    pattern: RegExp,
    target: LivingNameTarget,
    getDeceasedSpans: () => readonly [number, number][]
  ): boolean => {
    if (!mayMatchPattern(pattern, target.text)) {
      return false;
    }
    const hasLeadingBoundaryGroup = pattern.source.startsWith(UNICODE_LIVING_BOUNDARY_PREFIX);
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(target.text)) !== null) {
      const prefix = hasLeadingBoundaryGroup ? (match[1] ?? '') : '';
      const text = hasLeadingBoundaryGroup ? match[2] : match[0];
      if (!text) {
        continue;
      }
      const matchStart = match.index + prefix.length;
      const matchEnd = matchStart + text.length;
      if (deceasedSupersetPattern && isStrictlyInsideSpan(matchStart, matchEnd, getDeceasedSpans())) {
        continue;
      }
      const key = `${target.location}\0${matchStart}\0${text.toLowerCase()}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      hits.push({ location: target.location, match: text });
      if (hits.length >= MAX_LIVING_NAME_HITS) {
        return true;
      }
    }
    return false;
  };

  for (const target of targets) {
    if (!target.text) {
      continue;
    }
    if (combined && !mayMatchPrefilter(combined, target.text)) {
      continue;
    }
    let deceasedSpans: Array<[number, number]> | null = null;
    const getDeceasedSpans = (): readonly [number, number][] => {
      if (deceasedSpans === null) {
        deceasedSpans = deceasedSupersetPattern
          ? collectDeceasedSupersetSpans(deceasedSupersetPattern, target.text)
          : [];
      }
      return deceasedSpans;
    };
    if (matcher.exactPattern && scanPattern(matcher.exactPattern, target, getDeceasedSpans)) {
      return hits;
    }
    for (const rule of matcher.derivedRules) {
      if (rule.minYear !== null && typeof target.maxYear === 'number' && target.maxYear < rule.minYear) {
        continue;
      }
      if (scanPattern(rule.pattern, target, getDeceasedSpans)) {
        return hits;
      }
    }
  }
  return hits;
}
