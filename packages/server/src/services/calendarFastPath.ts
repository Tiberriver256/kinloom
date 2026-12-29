/**
 * High-performance, 100% RFC 5545 and living-person privacy parity fast paths for
 * {@link CalendarService}:
 * - Corpus-filtered milestone extraction reusing `@kinloom/core`'s living-name matchers
 *   only for living and deceased names whose tokens actually appear in candidate anniversary
 *   events (eliminating O(|L| * |D|) deceased-superset scans and unused RegExp compilations).
 * - Zero-`TextEncoder` RFC 5545 ICS line folding and escaping with byte-for-byte parity
 *   against `serializeMilestonesToIcs`.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - {@link extractCalendarMilestonesFast} accepts raw, unfiltered `people` and `events`
 *   collections and strictly excludes all living people (via `resolveEffectiveLiving`) and
 *   all events involving or naming a living relative in BOTH `public` and `private` modes.
 */

import {
  CALENDAR_MILESTONE_CATEGORIES,
  type CalendarMilestone,
  type CalendarMilestoneCategory,
  collectLivingNameHitsWithMatcher,
  collectLivingNames,
  compileLivingNameMatcher,
  compileLivingNamePattern,
  type ExtractCalendarMilestonesInput,
  type ExtractUpcomingMilestonesInput,
  fastLocaleCompare,
  type LivingNamePerson,
  parseExactCalendarDay,
  type RawEvent,
  type RawPerson,
  resolveEffectiveLiving,
  type SerializeMilestonesToIcsOptions,
  type UpcomingDigestMilestone,
} from '@kinloom/core';

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const ANNIVERSARY_KEYWORD_RE = /\b(?:marriage|married|wedding|anniversary|milestone)\b/i;
const ANNIVERSARY_CATEGORIES = new Set(['marriage', 'wedding', 'anniversary', 'milestone']);

const CATEGORY_ORDER: Readonly<Record<CalendarMilestoneCategory, number>> = {
  birthday: 0,
  anniversary: 1,
  memorial: 2,
};

const CATEGORY_LABELS: Readonly<Record<CalendarMilestoneCategory, string>> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  memorial: 'Memorial',
};

const DEFAULT_MIN_ANCHOR_YEAR = 1972;

const FOLD_PUNCTUATION_RE = /['’‘`\-–—_/]+/g;
const COMBINING_MARKS_RE = /\p{Mn}+/gu;
const WHITESPACE_RE = /\s+/g;
const UNICODE_WORD_TOKEN_RE = /[\p{L}\p{N}_]+/gu;

function isAnniversaryOrMilestoneEvent(event: RawEvent): boolean {
  if (event.event_kind !== 'point_event') {
    return false;
  }
  if (event.scope !== 'personal' && event.scope !== 'family') {
    return false;
  }
  const normalizedCategory = event.category?.trim().toLowerCase() ?? '';
  if (normalizedCategory && ANNIVERSARY_CATEGORIES.has(normalizedCategory)) {
    return true;
  }
  return ANNIVERSARY_KEYWORD_RE.test(event.title);
}

function formatPersonPossessiveBirthday(fullName: string): string {
  const clean = fullName.trim();
  if (clean.endsWith('s') || clean.endsWith('S')) {
    return `${clean}' Birthday`;
  }
  return `${clean}'s Birthday`;
}

/**
 * Matches `foldTextForLivingScan` in `@kinloom/core/calendar/extractMilestones.ts` with a
 * zero-NFKD fast path for clean ASCII strings (no non-ASCII code units, no punctuation in
 * `['’‘`\-–—_/]`, and no leading, trailing, repeated, or non-space whitespace).
 */
export function foldTextForLivingScanFast(value: string): string {
  const len = value.length;
  if (len === 0) {
    return '';
  }
  let needsFullFold = false;
  let prevWasSpace = false;
  for (let i = 0; i < len; i += 1) {
    const c = value.charCodeAt(i);
    if (c >= 128) {
      needsFullFold = true;
      break;
    }
    if (c === 32) {
      if (i === 0 || i === len - 1 || prevWasSpace) {
        needsFullFold = true;
        break;
      }
      prevWasSpace = true;
      continue;
    }
    prevWasSpace = false;
    if (c < 32 || c === 39 || c === 45 || c === 47 || c === 95 || c === 96) {
      needsFullFold = true;
      break;
    }
  }
  if (!needsFullFold) {
    return value.toLowerCase();
  }
  return value
    .normalize('NFKD')
    .replace(COMBINING_MARKS_RE, '')
    .replace(FOLD_PUNCTUATION_RE, ' ')
    .replace(WHITESPACE_RE, ' ')
    .trim()
    .toLowerCase();
}

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 128) {
      return false;
    }
  }
  return true;
}

export function normalizeWordForUnicodeIu(word: string): string {
  const lower = word.toLowerCase();
  if (isPureAscii(lower)) {
    return lower;
  }
  // Under JS /iu simple case folding, U+017F (long s) and U+212A (Kelvin sign) are the only
  // non-ASCII code points that fold to ASCII letters ('s' and 'k').
  return lower.replaceAll('\u017f', 's').replaceAll('\u212a', 'k');
}

export function isAsciiWordCode(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;
}

export function addCorpusWordsAndBigrams(text: string, words: Set<string>, bigrams: Set<string>): void {
  const len = text.length;
  if (len === 0) {
    return;
  }
  // Fast zero-regex ASCII path; falls back to Unicode token scanner on any non-ASCII code unit.
  let hasNonAscii = false;
  let wordStart = -1;
  let prevWord = '';
  let prevWordEnd = -2;
  for (let i = 0; i < len; i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 128) {
      hasNonAscii = true;
      break;
    }
    if (isAsciiWordCode(c)) {
      if (wordStart === -1) {
        wordStart = i;
      }
    } else if (wordStart !== -1) {
      const w = text.slice(wordStart, i).toLowerCase();
      words.add(w);
      if (wordStart === prevWordEnd + 1 && text.charCodeAt(prevWordEnd) === 32) {
        bigrams.add(`${prevWord} ${w}`);
      }
      prevWord = w;
      prevWordEnd = i;
      wordStart = -1;
    }
  }
  if (!hasNonAscii) {
    if (wordStart !== -1) {
      const w = text.slice(wordStart, len).toLowerCase();
      words.add(w);
      if (wordStart === prevWordEnd + 1 && text.charCodeAt(prevWordEnd) === 32) {
        bigrams.add(`${prevWord} ${w}`);
      }
    }
    return;
  }
  UNICODE_WORD_TOKEN_RE.lastIndex = 0;
  let prevUniWord = '';
  let prevUniEnd = -2;
  let match: RegExpExecArray | null = UNICODE_WORD_TOKEN_RE.exec(text);
  while (match !== null) {
    const w = normalizeWordForUnicodeIu(match[0]);
    words.add(w);
    if (match.index === prevUniEnd + 1 && text.charCodeAt(prevUniEnd) === 32) {
      bigrams.add(`${prevUniWord} ${w}`);
    }
    prevUniWord = w;
    prevUniEnd = match.index + match[0].length;
    match = UNICODE_WORD_TOKEN_RE.exec(text);
  }
}

function extractFirstTokenIfAtLeast(
  raw: string,
  minTokenCount: 2 | 3,
  matchingLastLower?: string
): string | null {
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

export function derivedFirstSurname(fullName: string, givenName: string, surname: string): string | null {
  const cleanSurname = surname.trim();
  if (!cleanSurname) {
    return null;
  }
  let first = extractFirstTokenIfAtLeast(givenName, 2);
  if (!first) {
    first = extractFirstTokenIfAtLeast(fullName, 3, cleanSurname.toLowerCase());
    if (!first) {
      return null;
    }
  }
  if (first.length + 1 + cleanSurname.length < 6) {
    return null;
  }
  return `${first} ${cleanSurname}`;
}

/**
 * Zero-false-negative pre-check proving whether a candidate name string can match any text
 * inside the candidate anniversary event corpus under Unicode word-bounded `/u` or `/iu`.
 */
export function nameMayAppearInCorpus(
  rawName: string,
  corpusWords: ReadonlySet<string>,
  corpusBigrams: ReadonlySet<string>,
  corpusLower: string
): boolean {
  const trimmed = rawName.trim();
  const len = trimmed.length;
  if (len === 0) {
    return false;
  }

  // Zero-regex ASCII fast path: scan word tokens and adjacent space-separated bigrams in O(1) Set lookups.
  let hasNonAscii = false;
  let wordStart = -1;
  let prevWord = '';
  let prevWordEnd = -2;
  for (let i = 0; i < len; i += 1) {
    const c = trimmed.charCodeAt(i);
    if (c >= 128) {
      hasNonAscii = true;
      break;
    }
    if (isAsciiWordCode(c)) {
      if (wordStart === -1) {
        wordStart = i;
      }
    } else if (wordStart !== -1) {
      const w = trimmed.slice(wordStart, i).toLowerCase();
      if (!corpusWords.has(w)) {
        return false;
      }
      if (wordStart === prevWordEnd + 1 && trimmed.charCodeAt(prevWordEnd) === 32) {
        if (!corpusBigrams.has(`${prevWord} ${w}`)) {
          return false;
        }
      }
      prevWord = w;
      prevWordEnd = i;
      wordStart = -1;
    }
  }
  if (!hasNonAscii) {
    if (wordStart !== -1) {
      const w = trimmed.slice(wordStart, len).toLowerCase();
      if (!corpusWords.has(w)) {
        return false;
      }
      if (wordStart === prevWordEnd + 1 && trimmed.charCodeAt(prevWordEnd) === 32) {
        if (!corpusBigrams.has(`${prevWord} ${w}`)) {
          return false;
        }
      }
    }
    return corpusLower.includes(trimmed.toLowerCase());
  }

  // Unicode fallback: every pure-ASCII maximal word token must exist in corpusWords.
  UNICODE_WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = UNICODE_WORD_TOKEN_RE.exec(trimmed);
  while (match !== null) {
    const token = match[0];
    if (isPureAscii(token) && !corpusWords.has(token.toLowerCase())) {
      return false;
    }
    match = UNICODE_WORD_TOKEN_RE.exec(trimmed);
  }
  return true;
}

export function personMayAppearInCorpus(
  fullName: string,
  givenName: string,
  surname: string,
  altNames: readonly string[],
  corpusWords: ReadonlySet<string>,
  corpusBigrams: ReadonlySet<string>,
  corpusLower: string
): boolean {
  if (nameMayAppearInCorpus(fullName, corpusWords, corpusBigrams, corpusLower)) {
    return true;
  }
  for (let i = 0; i < altNames.length; i += 1) {
    const alt = altNames[i];
    if (alt !== undefined && nameMayAppearInCorpus(alt, corpusWords, corpusBigrams, corpusLower)) {
      return true;
    }
  }
  const derived = derivedFirstSurname(fullName, givenName, surname);
  if (derived !== null && nameMayAppearInCorpus(derived, corpusWords, corpusBigrams, corpusLower)) {
    return true;
  }
  return false;
}

export interface FoldedPersonRecord {
  readonly full_name: string;
  readonly given_name: string;
  readonly surname: string;
  readonly alt_names: readonly string[];
  readonly birth_edtf: string;
}

export function toFoldedPersonRecord(person: RawPerson): FoldedPersonRecord {
  const foldedAlts: string[] = [];
  for (let i = 0; i < person.alt_names.length; i += 1) {
    const alt = person.alt_names[i];
    if (alt !== undefined) {
      const folded = foldTextForLivingScanFast(alt);
      if (folded.length > 0) {
        foldedAlts.push(folded);
      }
    }
  }
  return {
    full_name: foldTextForLivingScanFast(person.full_name),
    given_name: foldTextForLivingScanFast(person.given_name),
    surname: foldTextForLivingScanFast(person.surname),
    alt_names: foldedAlts,
    birth_edtf: person.birth_edtf,
  };
}

interface CandidateAnniversaryEvent {
  readonly eventId: string;
  readonly title: string;
  readonly rawSummary: string;
  readonly month: number;
  readonly day: number;
  readonly year: number;
  readonly isoDate: string;
  readonly participantIds: readonly string[];
  readonly canonicalPath: string;
}

function matchesGlobalPattern(pattern: RegExp, text: string): boolean {
  pattern.lastIndex = 0;
  return pattern.test(text);
}

interface UpcomingWindowSlot {
  readonly sortMs: number;
  readonly year: number;
  readonly occurrenceDate: string;
  readonly displayDate: string;
}

function extractCalendarMilestonesCore(
  input: ExtractCalendarMilestonesInput,
  windowByMd: ReadonlyMap<number, UpcomingWindowSlot> | null
): CalendarMilestone[] {
  const activeCategories = new Set<CalendarMilestoneCategory>(
    input.categories && input.categories.length > 0 ? input.categories : CALENDAR_MILESTONE_CATEGORIES
  );

  const peopleById = new Map<string, RawPerson>();
  const livingPersonIds = new Set<string>();
  const livingPeople: RawPerson[] = [];
  const deceasedPeople: RawPerson[] = [];

  for (let i = 0; i < input.people.length; i += 1) {
    const person = input.people[i];
    if (!person) {
      continue;
    }
    peopleById.set(person.id, person);
    if (resolveEffectiveLiving(person, input.privacy, input.referenceYear)) {
      livingPersonIds.add(person.id);
      livingPeople.push(person);
    } else {
      deceasedPeople.push(person);
    }
  }

  const milestones: CalendarMilestone[] = [];
  const includeBirthdays = activeCategories.has('birthday');
  const includeMemorials = activeCategories.has('memorial');

  if (includeBirthdays || includeMemorials) {
    for (let i = 0; i < deceasedPeople.length; i += 1) {
      const person = deceasedPeople[i];
      if (!person) {
        continue;
      }
      const displayName = person.full_name.trim() || `${person.given_name} ${person.surname}`.trim();
      if (!displayName || displayName.toLowerCase() === 'living') {
        continue;
      }

      let canonicalPath: string | null = null;

      if (includeBirthdays) {
        const birth = parseExactCalendarDay(person.birth_edtf);
        if (birth && (windowByMd === null || windowByMd.has(birth.month * 32 + birth.day))) {
          canonicalPath = `/person/${encodeURIComponent(person.slug)}`;
          milestones.push({
            id: `birthday-${person.id}`,
            category: 'birthday',
            title: formatPersonPossessiveBirthday(displayName),
            summary: `Born ${birth.isoDate}`,
            month: birth.month,
            day: birth.day,
            originYear: birth.year,
            edtfDate: birth.isoDate,
            personIds: [person.id],
            canonicalPath,
          });
        }
      }

      if (includeMemorials) {
        const death = parseExactCalendarDay(person.death_edtf);
        if (death && (windowByMd === null || windowByMd.has(death.month * 32 + death.day))) {
          if (canonicalPath === null) {
            canonicalPath = `/person/${encodeURIComponent(person.slug)}`;
          }
          milestones.push({
            id: `memorial-${person.id}`,
            category: 'memorial',
            title: `${displayName} Memorial`,
            summary: `Passed away ${death.isoDate}`,
            month: death.month,
            day: death.day,
            originYear: death.year,
            edtfDate: death.isoDate,
            personIds: [person.id],
            canonicalPath,
          });
        }
      }
    }
  }

  if (activeCategories.has('anniversary')) {
    const candidates: CandidateAnniversaryEvent[] = [];

    for (let i = 0; i < input.events.length; i += 1) {
      const event = input.events[i];
      if (!event || !isAnniversaryOrMilestoneEvent(event)) {
        continue;
      }
      const exactDay = parseExactCalendarDay(event.edtf_date);
      if (!exactDay) {
        continue;
      }
      if (windowByMd !== null && !windowByMd.has(exactDay.month * 32 + exactDay.day)) {
        continue;
      }

      const participantIds: string[] = [];
      let involvesLiving = false;
      let primaryPerson: RawPerson | undefined;

      for (let j = 0; j < event.participants.length; j += 1) {
        const participant = event.participants[j];
        if (!participant) {
          continue;
        }
        const pid = participant.person_id;
        participantIds.push(pid);
        if (livingPersonIds.has(pid)) {
          involvesLiving = true;
        }
        if (!primaryPerson) {
          primaryPerson = peopleById.get(pid);
        }
      }

      if (involvesLiving) {
        continue;
      }

      const title = event.title.trim();
      if (!title) {
        continue;
      }

      candidates.push({
        eventId: event.id,
        title,
        rawSummary: event.summary.trim(),
        month: exactDay.month,
        day: exactDay.day,
        year: exactDay.year,
        isoDate: exactDay.isoDate,
        participantIds,
        canonicalPath: primaryPerson ? `/person/${encodeURIComponent(primaryPerson.slug)}` : '/',
      });
    }

    if (candidates.length > 0) {
      if (livingPeople.length === 0) {
        for (let i = 0; i < candidates.length; i += 1) {
          const c = candidates[i];
          if (!c) {
            continue;
          }
          milestones.push({
            id: `anniversary-${c.eventId}`,
            category: 'anniversary',
            title: c.title,
            summary: c.rawSummary || `${c.title} (${c.isoDate})`,
            month: c.month,
            day: c.day,
            originYear: c.year,
            edtfDate: c.isoDate,
            personIds: c.participantIds,
            canonicalPath: c.canonicalPath,
          });
        }
      } else {
        const rawWords = new Set<string>();
        const rawBigrams = new Set<string>();
        const foldedWords = new Set<string>();
        const foldedBigrams = new Set<string>();
        const rawCorpusParts = new Array<string>(candidates.length * 2);
        const foldedCorpusParts = new Array<string>(candidates.length * 2);
        const foldedTitles = new Array<string>(candidates.length);
        const foldedSummaries = new Array<string>(candidates.length);

        for (let i = 0; i < candidates.length; i += 1) {
          const c = candidates[i];
          if (!c) {
            continue;
          }
          rawCorpusParts[i * 2] = c.title;
          rawCorpusParts[i * 2 + 1] = c.rawSummary;
          addCorpusWordsAndBigrams(c.title, rawWords, rawBigrams);
          addCorpusWordsAndBigrams(c.rawSummary, rawWords, rawBigrams);

          const fTitle = foldTextForLivingScanFast(c.title);
          const fSummary = foldTextForLivingScanFast(c.rawSummary);
          foldedTitles[i] = fTitle;
          foldedSummaries[i] = fSummary;
          foldedCorpusParts[i * 2] = fTitle;
          foldedCorpusParts[i * 2 + 1] = fSummary;
          addCorpusWordsAndBigrams(fTitle, foldedWords, foldedBigrams);
          addCorpusWordsAndBigrams(fSummary, foldedWords, foldedBigrams);
        }

        const rawCorpusLower = normalizeWordForUnicodeIu(rawCorpusParts.join('\0'));
        const foldedCorpusLower = normalizeWordForUnicodeIu(foldedCorpusParts.join('\0'));

        // Raw pass: filter living and deceased people to those whose names can appear in the corpus.
        const activeRawLiving: RawPerson[] = [];
        for (let i = 0; i < livingPeople.length; i += 1) {
          const p = livingPeople[i];
          if (
            p &&
            personMayAppearInCorpus(
              p.full_name,
              p.given_name,
              p.surname,
              p.alt_names,
              rawWords,
              rawBigrams,
              rawCorpusLower
            )
          ) {
            activeRawLiving.push(p);
          }
        }

        let rawMatcher: ReturnType<typeof compileLivingNameMatcher> | null = null;
        let exactPattern: RegExp | null = null;
        if (activeRawLiving.length > 0) {
          const activeRawDeceased: RawPerson[] = [];
          for (let i = 0; i < deceasedPeople.length; i += 1) {
            const p = deceasedPeople[i];
            if (
              p &&
              personMayAppearInCorpus(
                p.full_name,
                p.given_name,
                p.surname,
                p.alt_names,
                rawWords,
                rawBigrams,
                rawCorpusLower
              )
            ) {
              activeRawDeceased.push(p);
            }
          }
          rawMatcher = compileLivingNameMatcher(activeRawLiving, activeRawDeceased, {
            referenceYear: input.referenceYear,
          });
          exactPattern = compileLivingNamePattern(
            collectLivingNames(
              activeRawLiving.map((p) => ({
                is_living: true as const,
                full_name: p.full_name,
                alt_names: p.alt_names,
              }))
            )
          );
        }

        // Folded pass: fold living people once and filter against folded corpus.
        const activeFoldedLiving: FoldedPersonRecord[] = [];
        for (let i = 0; i < livingPeople.length; i += 1) {
          const p = livingPeople[i];
          if (!p) {
            continue;
          }
          const fp = toFoldedPersonRecord(p);
          if (
            personMayAppearInCorpus(
              fp.full_name,
              fp.given_name,
              fp.surname,
              fp.alt_names,
              foldedWords,
              foldedBigrams,
              foldedCorpusLower
            )
          ) {
            activeFoldedLiving.push(fp);
          }
        }

        let foldedMatcher: ReturnType<typeof compileLivingNameMatcher> | null = null;
        let foldedExactPattern: RegExp | null = null;
        if (activeFoldedLiving.length > 0) {
          const activeFoldedDeceased: LivingNamePerson[] = [];
          for (let i = 0; i < deceasedPeople.length; i += 1) {
            const p = deceasedPeople[i];
            if (!p) {
              continue;
            }
            const fp = toFoldedPersonRecord(p);
            if (
              personMayAppearInCorpus(
                fp.full_name,
                fp.given_name,
                fp.surname,
                fp.alt_names,
                foldedWords,
                foldedBigrams,
                foldedCorpusLower
              )
            ) {
              activeFoldedDeceased.push(fp);
            }
          }
          foldedMatcher = compileLivingNameMatcher(activeFoldedLiving, activeFoldedDeceased, {
            referenceYear: input.referenceYear,
          });
          foldedExactPattern = compileLivingNamePattern(
            collectLivingNames(
              activeFoldedLiving.map((p) => ({
                is_living: true as const,
                full_name: p.full_name,
                alt_names: [...p.alt_names],
              }))
            )
          );
        }

        for (let i = 0; i < candidates.length; i += 1) {
          const c = candidates[i];
          if (!c) {
            continue;
          }
          if (
            rawMatcher !== null &&
            collectLivingNameHitsWithMatcher(rawMatcher, [
              { location: 'title', text: c.title, maxYear: c.year },
              { location: 'summary', text: c.rawSummary, maxYear: c.year },
            ]).length > 0
          ) {
            continue;
          }
          if (
            exactPattern !== null &&
            (matchesGlobalPattern(exactPattern, c.title) || matchesGlobalPattern(exactPattern, c.rawSummary))
          ) {
            continue;
          }
          const fTitle = foldedTitles[i] ?? '';
          const fSummary = foldedSummaries[i] ?? '';
          if (
            foldedMatcher !== null &&
            collectLivingNameHitsWithMatcher(foldedMatcher, [
              { location: 'title', text: fTitle, maxYear: c.year },
              { location: 'summary', text: fSummary, maxYear: c.year },
            ]).length > 0
          ) {
            continue;
          }
          if (
            foldedExactPattern !== null &&
            (matchesGlobalPattern(foldedExactPattern, fTitle) ||
              matchesGlobalPattern(foldedExactPattern, fSummary))
          ) {
            continue;
          }

          milestones.push({
            id: `anniversary-${c.eventId}`,
            category: 'anniversary',
            title: c.title,
            summary: c.rawSummary || `${c.title} (${c.isoDate})`,
            month: c.month,
            day: c.day,
            originYear: c.year,
            edtfDate: c.isoDate,
            personIds: c.participantIds,
            canonicalPath: c.canonicalPath,
          });
        }
      }
    }
  }

  if (windowByMd === null) {
    milestones.sort(
      (a, b) =>
        a.month - b.month ||
        a.day - b.day ||
        CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
        fastLocaleCompare(a.id, b.id)
    );
  }

  return milestones;
}

/**
 * Extracts recurring annual historical milestones from raw archive people and events with
 * fail-closed living-person privacy parity against `@kinloom/core`'s `extractCalendarMilestones`.
 */
export function extractCalendarMilestonesFast(input: ExtractCalendarMilestonesInput): CalendarMilestone[] {
  return extractCalendarMilestonesCore(input, null);
}

/**
 * Extracts public-safe historical milestones occurring within the next `windowDays`
 * (inclusive, default 14) starting from `fromDate` (UTC calendar date) with 100% parity
 * against `@kinloom/core`'s `extractUpcomingMilestones`.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Accepts raw, unfiltered `people` and `events` collections and evaluates living-person
 *   classification across all `people` while restricting anniversary living-name scanning to
 *   candidate events occurring inside the lookahead window.
 */
export function extractUpcomingMilestonesFast(
  input: ExtractUpcomingMilestonesInput
): UpcomingDigestMilestone[] {
  const startUtcMs = Date.UTC(
    input.fromDate.getUTCFullYear(),
    input.fromDate.getUTCMonth(),
    input.fromDate.getUTCDate()
  );
  if (!Number.isFinite(startUtcMs)) {
    return [];
  }
  const windowDays = Math.max(0, Math.min(365, Math.trunc(input.windowDays ?? 14)));
  const windowByMd = new Map<number, UpcomingWindowSlot>();

  for (let offset = 0; offset <= windowDays; offset += 1) {
    const occMs = startUtcMs + offset * 86_400_000;
    const d = new Date(occMs);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const mdKey = month * 32 + day;
    if (!windowByMd.has(mdKey)) {
      windowByMd.set(mdKey, {
        sortMs: occMs,
        year,
        occurrenceDate: `${year}-${pad2(month)}-${pad2(day)}`,
        displayDate: `${MONTH_ABBR[month - 1] ?? 'Jan'} ${day}`,
      });
    }
  }

  const inWindowMilestones = extractCalendarMilestonesCore(
    {
      people: input.people,
      events: input.events,
      privacy: input.privacy,
      referenceYear: input.referenceYear,
    },
    windowByMd
  );

  const upcoming: { readonly sortMs: number; readonly item: UpcomingDigestMilestone }[] = [];
  for (let i = 0; i < inWindowMilestones.length; i += 1) {
    const milestone = inWindowMilestones[i];
    if (!milestone) {
      continue;
    }
    const slot = windowByMd.get(milestone.month * 32 + milestone.day);
    if (!slot) {
      continue;
    }
    upcoming.push({
      sortMs: slot.sortMs,
      item: {
        id: milestone.id,
        category: milestone.category,
        title: milestone.title,
        occurrenceDate: slot.occurrenceDate,
        displayDate: slot.displayDate,
        originYear: milestone.originYear,
        yearsSince: Math.max(0, slot.year - milestone.originYear),
        canonicalPath: milestone.canonicalPath,
      },
    });
  }

  upcoming.sort(
    (a, b) =>
      a.sortMs - b.sortMs ||
      CATEGORY_ORDER[a.item.category] - CATEGORY_ORDER[b.item.category] ||
      fastLocaleCompare(a.item.id, b.item.id)
  );

  return upcoming.map((entry) => entry.item);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function pad4(n: number): string {
  if (n >= 1000) {
    return String(n);
  }
  return String(n).padStart(4, '0');
}

function isGregorianLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysInGregorianMonth(year: number, month: number): number {
  if (month === 2) {
    return isGregorianLeapYear(year) ? 29 : 28;
  }
  return MONTH_DAYS[month] ?? 30;
}

function nextCalendarDateYyyymmdd(year: number, month: number, day: number): string {
  const maxDay = daysInGregorianMonth(year, month);
  if (day < maxDay) {
    return `${pad4(year)}${pad2(month)}${pad2(day + 1)}`;
  }
  if (month < 12) {
    return `${pad4(year)}${pad2(month + 1)}01`;
  }
  return `${pad4(year + 1)}0101`;
}

function formatUtcTimestamp(date: Date): string {
  return `${pad4(date.getUTCFullYear())}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

function extractUidHost(siteOrigin: string): string {
  try {
    const parsed = new URL(siteOrigin);
    if (parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // Fall through to safe fallback host
  }
  return 'kinloom.local';
}

function normalizeOrigin(siteOrigin: string): string {
  const trimmed = siteOrigin.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === trimmed.length ? trimmed : trimmed.slice(0, end);
}

function buildCanonicalUrl(origin: string, canonicalPath: string): string {
  const path = canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`;
  return origin ? `${origin}${path}` : path;
}

function resolveAnchorYear(originYear: number, month: number, day: number, minAnchorYear: number): number {
  let year = Math.max(originYear, minAnchorYear);
  if (month === 2 && day === 29) {
    while (!isGregorianLeapYear(year)) {
      year += 1;
    }
  }
  return year;
}

/**
 * Single-pass RFC 5545 TEXT escaper with a zero-allocation fast path when no special
 * characters (`\`, `\r`, `\n`, `;`, `,`) are present.
 */
export function escapeIcsTextFast(value: string): string {
  const len = value.length;
  let firstSpecial = -1;
  for (let i = 0; i < len; i += 1) {
    const c = value.charCodeAt(i);
    if (c === 92 || c === 13 || c === 10 || c === 59 || c === 44) {
      firstSpecial = i;
      break;
    }
  }
  if (firstSpecial === -1) {
    return value;
  }
  let out = value.slice(0, firstSpecial);
  let last = firstSpecial;
  for (let i = firstSpecial; i < len; i += 1) {
    const c = value.charCodeAt(i);
    let esc: string | null = null;
    if (c === 92) {
      esc = '\\\\';
    } else if (c === 13) {
      esc = '\\n';
      if (i + 1 < len && value.charCodeAt(i + 1) === 10) {
        if (i > last) {
          out += value.slice(last, i);
        }
        out += esc;
        i += 1;
        last = i + 1;
        continue;
      }
    } else if (c === 10) {
      esc = '\\n';
    } else if (c === 59) {
      esc = '\\;';
    } else if (c === 44) {
      esc = '\\,';
    }
    if (esc !== null) {
      if (i > last) {
        out += value.slice(last, i);
      }
      out += esc;
      last = i + 1;
    }
  }
  if (last < len) {
    out += value.slice(last);
  }
  return out;
}

/**
 * Zero-`TextEncoder` RFC 5545 line folder computing exact UTF-8 octet lengths directly from
 * UTF-16 code units (handling ASCII, 2-byte, 3-byte BMP/lone-surrogate U+FFFD, and 4-byte
 * surrogate pairs identically to `TextEncoder.encode`).
 */
export function foldIcsLineFast(line: string): string {
  const len = line.length;
  // Max UTF-8 length per UTF-16 code unit is 3 bytes (surrogate pairs use 4 bytes across 2 units),
  // so any line with <= 25 UTF-16 code units is guaranteed <= 75 UTF-8 octets.
  if (len <= 25) {
    return line;
  }

  // Pure-ASCII fast path: 1 code unit == 1 UTF-8 octet, so <= 75 returns directly and > 75 slices in 75/74-char steps.
  let ascii = true;
  for (let i = 0; i < len; i += 1) {
    if (line.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    if (len <= 75) {
      return line;
    }
    let out = line.slice(0, 75);
    for (let i = 75; i < len; i += 74) {
      out += `\r\n ${line.slice(i, i + 74)}`;
    }
    return out;
  }

  let bytes = 0;
  let limit = 75;
  let chunkStart = 0;
  let out = '';

  for (let i = 0; i < len; ) {
    const code = line.charCodeAt(i);
    let cpLen = 1;
    let cpBytes: number;
    if (code < 0x80) {
      cpBytes = 1;
    } else if (code < 0x800) {
      cpBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = line.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cpLen = 2;
        cpBytes = 4;
      } else {
        cpBytes = 3;
      }
    } else {
      cpBytes = 3;
    }
    if (bytes + cpBytes > limit && i > chunkStart) {
      out = out.length === 0 ? line.slice(chunkStart, i) : `${out}\r\n ${line.slice(chunkStart, i)}`;
      chunkStart = i;
      bytes = cpBytes;
      limit = 74; // Continuation lines start with a leading SPACE (1 octet)
    } else {
      bytes += cpBytes;
    }
    i += cpLen;
  }

  if (chunkStart === 0) {
    return line;
  }
  return `${out}\r\n ${line.slice(chunkStart)}`;
}

/**
 * Serializes {@link CalendarMilestone} records into an RFC 5545 `VCALENDAR` document with
 * 100% byte-identical output to `@kinloom/core`'s `serializeMilestonesToIcs` and zero
 * `TextEncoder` allocations.
 */
export function serializeMilestonesToIcsFast(
  milestones: readonly CalendarMilestone[],
  options: SerializeMilestonesToIcsOptions
): string {
  const cleanOrigin = normalizeOrigin(options.siteOrigin);
  const uidHost = extractUidHost(cleanOrigin);
  const dtstampLine = `DTSTAMP:${formatUtcTimestamp(options.dtstampDate ?? new Date(Date.UTC(2026, 0, 1, 0, 0, 0)))}`;
  const calName = options.calendarName.trim() || 'Family Archive Milestones';
  const calDescription = options.calendarDescription?.trim();
  const minAnchorYear =
    options.minAnchorYear !== undefined && Number.isFinite(options.minAnchorYear)
      ? Math.trunc(options.minAnchorYear)
      : DEFAULT_MIN_ANCHOR_YEAR;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Kinloom//Family Archive Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    foldIcsLineFast(`X-WR-CALNAME:${escapeIcsTextFast(calName)}`),
    ...(calDescription ? [foldIcsLineFast(`X-WR-CALDESC:${escapeIcsTextFast(calDescription)}`)] : []),
    'REFRESH-INTERVAL;VALUE=DURATION:P1D',
    'X-PUBLISHED-TTL:PT24H',
  ];

  for (let i = 0; i < milestones.length; i += 1) {
    const milestone = milestones[i];
    if (!milestone) {
      continue;
    }
    const anchorYear = resolveAnchorYear(milestone.originYear, milestone.month, milestone.day, minAnchorYear);
    const dtstart = `${pad4(anchorYear)}${pad2(milestone.month)}${pad2(milestone.day)}`;
    const dtend = nextCalendarDateYyyymmdd(anchorYear, milestone.month, milestone.day);
    const canonicalUrl = buildCanonicalUrl(cleanOrigin, milestone.canonicalPath);
    const uidLine = `UID:kinloom-${milestone.id}@${uidHost}`;
    const escapedSummary = escapeIcsTextFast(milestone.summary);
    const escapedUrl = escapeIcsTextFast(canonicalUrl);
    const descriptionLine = `DESCRIPTION:${escapedSummary}\\nView in archive: ${escapedUrl}`;

    lines.push('BEGIN:VEVENT');
    lines.push(foldIcsLineFast(uidLine));
    lines.push(dtstampLine);
    lines.push(`DTSTART;VALUE=DATE:${dtstart}`);
    lines.push(`DTEND;VALUE=DATE:${dtend}`);
    lines.push('RRULE:FREQ=YEARLY');
    lines.push(foldIcsLineFast(`SUMMARY:${escapeIcsTextFast(milestone.title)}`));
    lines.push(foldIcsLineFast(descriptionLine));
    lines.push(foldIcsLineFast(`URL:${canonicalUrl}`));
    lines.push(`CATEGORIES:${CATEGORY_LABELS[milestone.category]}`);
    lines.push('TRANSP:TRANSPARENT');
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');

  return `${lines.join('\r\n')}\r\n`;
}
