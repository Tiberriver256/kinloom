/**
 * High-performance, 100% fail-closed living-person privacy parity fast paths for the
 * Weekly Digest server plugin:
 * - {@link buildLivingTextGuardFast}: replaces eager dual `compileLivingNameMatcher` O(|L|*|D|)
 *   deceased-superset compilation and 4-way full-population RegExp builds with an O(|L|)
 *   token-indexed pre-filter and lazy per-call verification against `@kinloom/core`'s exact
 *   matching semantics.
 * - {@link compileWeeklyDigestFast}: narrows `rawPeople`/`rawEvents` passed into `@kinloom/core`'s
 *   `compileWeeklyDigest` to the exact living/referenced subset needed for revision/media/recipe
 *   privacy enforcement, then computes `upcomingMilestones` via {@link extractUpcomingMilestonesFast}
 *   over the full raw archive.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Both helpers require raw, unfiltered `rawPeople` (and `rawEvents` / `rawNarratives` /
 *   `rawMedia`) so living-person classification (`resolveEffectiveLiving`), living-text
 *   redaction, and upcoming-milestone filtering remain 100% fail-closed on both `'private'`
 *   and `'public'` archives.
 */

import {
  type BuildLivingTextGuardInput,
  type CompiledLivingNameMatcher,
  type CompiledWeeklyDigest,
  type CompileWeeklyDigestInput,
  collectLivingNameHitsWithMatcher,
  compileLivingNameMatcher,
  compileWeeklyDigest,
  type EntityPayload,
  fastLocaleCompare,
  getMediaPersonIds,
  type LivingGuardMatchOptions,
  type LivingTextGuard,
  type RawEvent,
  type RawPerson,
  resolveEffectiveLiving,
} from '@kinloom/core';
import {
  addCorpusWordsAndBigrams,
  derivedFirstSurname,
  extractUpcomingMilestonesFast,
  type FoldedPersonRecord,
  foldTextForLivingScanFast,
  isAsciiWordCode,
  nameMayAppearInCorpus,
  normalizeWordForUnicodeIu,
  personMayAppearInCorpus,
  toFoldedPersonRecord,
} from './calendarFastPath.js';

const UNICODE_WORD_TOKEN_RE = /[\p{L}\p{N}_]+/gu;

function escapeLivingNameRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPlaceholderLivingName(normalized: string): boolean {
  return normalized.length === 0 || normalized === 'living';
}

function isPureAsciiString(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) >= 128) {
      return false;
    }
  }
  return true;
}

function isSingleAsciiWord(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!isAsciiWordCode(value.charCodeAt(i))) {
      return false;
    }
  }
  return true;
}

function hasUnicodeFoldToAsciiChar(value: string): boolean {
  return value.includes('\u017f') || value.includes('\u212a');
}

function collectPureAsciiWordTokens(value: string): string[] {
  const tokens: string[] = [];
  let hasNonAscii = false;
  let wordStart = -1;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c >= 128) {
      hasNonAscii = true;
      break;
    }
    if (isAsciiWordCode(c)) {
      if (wordStart === -1) {
        wordStart = i;
      }
    } else if (wordStart !== -1) {
      tokens.push(value.slice(wordStart, i).toLowerCase());
      wordStart = -1;
    }
  }
  if (!hasNonAscii) {
    if (wordStart !== -1) {
      tokens.push(value.slice(wordStart).toLowerCase());
    }
    return tokens;
  }

  tokens.length = 0;
  UNICODE_WORD_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = UNICODE_WORD_TOKEN_RE.exec(value);
  while (match !== null) {
    const tok = match[0];
    if (isPureAsciiString(tok)) {
      tokens.push(tok.toLowerCase());
    }
    match = UNICODE_WORD_TOKEN_RE.exec(value);
  }
  return tokens;
}

function pickSmallestBucketAnchor<T>(
  tokens: readonly string[],
  buckets: ReadonlyMap<string, readonly T[]>
): string | null {
  let best: string | null = null;
  let bestCount = Number.POSITIVE_INFINITY;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) {
      continue;
    }
    const count = buckets.get(tok)?.length ?? 0;
    if (count < bestCount || (count === bestCount && best !== null && tok.length > best.length)) {
      best = tok;
      bestCount = count;
    }
  }
  return best;
}

function compileSingleTokenBoundaryRegex(token: string): RegExp {
  return new RegExp(`(^|[^\\p{L}\\p{N}_])(?:${escapeLivingNameRegExp(token)})(?![\\p{L}\\p{N}_])`, 'iu');
}

interface IndexedTokenPattern {
  readonly raw: string;
  readonly requiredAsciiWords: readonly string[];
  readonly pureAsciiLower: string | null;
  regex: RegExp | null;
}

class TokenIndexedBoundaryMatcher {
  private readonly singleAsciiWords = new Set<string>();
  private readonly byAsciiToken = new Map<string, IndexedTokenPattern[]>();
  private readonly unicodeFallback: IndexedTokenPattern[] = [];
  private readonly alwaysCheck: IndexedTokenPattern[] = [];
  private readonly seenRaw = new Set<string>();
  private hasPatterns = false;

  add(rawToken: string): void {
    if (rawToken.length === 0 || this.seenRaw.has(rawToken)) {
      return;
    }
    this.seenRaw.add(rawToken);
    this.hasPatterns = true;
    if (isSingleAsciiWord(rawToken)) {
      this.singleAsciiWords.add(rawToken.toLowerCase());
      return;
    }
    const asciiTokens = collectPureAsciiWordTokens(rawToken);
    const pureAscii = isPureAsciiString(rawToken);
    const entry: IndexedTokenPattern = {
      raw: rawToken,
      requiredAsciiWords: asciiTokens,
      pureAsciiLower: pureAscii ? rawToken.toLowerCase() : null,
      regex: null,
    };
    const anchor = pickSmallestBucketAnchor(asciiTokens, this.byAsciiToken);
    if (anchor !== null) {
      const bucket = this.byAsciiToken.get(anchor);
      if (bucket) {
        bucket.push(entry);
      } else {
        this.byAsciiToken.set(anchor, [entry]);
      }
      return;
    }
    if (pureAscii || hasUnicodeFoldToAsciiChar(rawToken)) {
      this.alwaysCheck.push(entry);
    } else {
      this.unicodeFallback.push(entry);
    }
  }

  get isEmpty(): boolean {
    return !this.hasPatterns;
  }

  private testEntries(
    entries: readonly IndexedTokenPattern[],
    text: string,
    words: ReadonlySet<string>,
    textLower: string
  ): boolean {
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry) {
        continue;
      }
      let allWordsPresent = true;
      for (let j = 0; j < entry.requiredAsciiWords.length; j += 1) {
        const req = entry.requiredAsciiWords[j];
        if (req !== undefined && !words.has(req)) {
          allWordsPresent = false;
          break;
        }
      }
      if (!allWordsPresent) {
        continue;
      }
      if (entry.pureAsciiLower !== null && !textLower.includes(entry.pureAsciiLower)) {
        continue;
      }
      let re = entry.regex;
      if (re === null) {
        re = compileSingleTokenBoundaryRegex(entry.raw);
        entry.regex = re;
      }
      if (re.test(text)) {
        return true;
      }
    }
    return false;
  }

  matches(text: string, words: ReadonlySet<string>, textLower: string, textIsPureAscii: boolean): boolean {
    if (!this.hasPatterns) {
      return false;
    }
    for (const w of words) {
      if (this.singleAsciiWords.has(w)) {
        return true;
      }
      const bucket = this.byAsciiToken.get(w);
      if (bucket !== undefined && this.testEntries(bucket, text, words, textLower)) {
        return true;
      }
    }
    if (this.alwaysCheck.length > 0 && this.testEntries(this.alwaysCheck, text, words, textLower)) {
      return true;
    }
    if (
      !textIsPureAscii &&
      this.unicodeFallback.length > 0 &&
      this.testEntries(this.unicodeFallback, text, words, textLower)
    ) {
      return true;
    }
    return false;
  }
}

interface IndexedLivingCandidate<T> {
  readonly person: T;
  readonly fullName: string;
  readonly givenName: string;
  readonly surname: string;
  readonly altNames: readonly string[];
  readonly derived: string | null;
}

class LivingPersonTokenIndex<T> {
  private readonly byAsciiToken = new Map<string, IndexedLivingCandidate<T>[]>();
  private readonly unicodeFallback: IndexedLivingCandidate<T>[] = [];
  private readonly alwaysCheck: IndexedLivingCandidate<T>[] = [];

  add(person: T, fullName: string, givenName: string, surname: string, altNames: readonly string[]): void {
    const derived = derivedFirstSurname(fullName, givenName, surname);
    const candidate: IndexedLivingCandidate<T> = {
      person,
      fullName,
      givenName,
      surname,
      altNames,
      derived,
    };
    const seenAnchors = new Set<string>();
    let addedUnicode = false;
    let addedAlways = false;

    const indexSurface = (surface: string | null) => {
      if (!surface) {
        return;
      }
      const trimmed = surface.trim();
      if (trimmed.length === 0) {
        return;
      }
      const anchor = pickSmallestBucketAnchor(collectPureAsciiWordTokens(trimmed), this.byAsciiToken);
      if (anchor !== null) {
        if (!seenAnchors.has(anchor)) {
          seenAnchors.add(anchor);
          const bucket = this.byAsciiToken.get(anchor);
          if (bucket) {
            bucket.push(candidate);
          } else {
            this.byAsciiToken.set(anchor, [candidate]);
          }
        }
      } else if (isPureAsciiString(trimmed) || hasUnicodeFoldToAsciiChar(trimmed)) {
        if (!addedAlways) {
          addedAlways = true;
          this.alwaysCheck.push(candidate);
        }
      } else if (!addedUnicode) {
        addedUnicode = true;
        this.unicodeFallback.push(candidate);
      }
    };

    indexSurface(fullName);
    for (let i = 0; i < altNames.length; i += 1) {
      indexSurface(altNames[i] ?? null);
    }
    indexSurface(derived);
  }

  collectMatching(
    words: ReadonlySet<string>,
    bigrams: ReadonlySet<string>,
    textLower: string,
    textIsPureAscii: boolean
  ): T[] {
    const matched: T[] = [];
    let seen: Set<IndexedLivingCandidate<T>> | null = null;

    const checkCandidate = (cand: IndexedLivingCandidate<T>) => {
      if (seen?.has(cand)) {
        return;
      }
      if (
        personMayAppearInCorpus(
          cand.fullName,
          cand.givenName,
          cand.surname,
          cand.altNames,
          words,
          bigrams,
          textLower
        )
      ) {
        if (seen === null) {
          seen = new Set<IndexedLivingCandidate<T>>();
        }
        seen.add(cand);
        matched.push(cand.person);
      }
    };

    for (const w of words) {
      const bucket = this.byAsciiToken.get(w);
      if (bucket !== undefined) {
        for (let i = 0; i < bucket.length; i += 1) {
          const cand = bucket[i];
          if (cand) {
            checkCandidate(cand);
          }
        }
      }
    }
    for (let i = 0; i < this.alwaysCheck.length; i += 1) {
      const cand = this.alwaysCheck[i];
      if (cand) {
        checkCandidate(cand);
      }
    }
    if (!textIsPureAscii) {
      for (let i = 0; i < this.unicodeFallback.length; i += 1) {
        const cand = this.unicodeFallback[i];
        if (cand) {
          checkCandidate(cand);
        }
      }
    }
    return matched;
  }
}

/**
 * Builds a hardened, fail-closed {@link LivingTextGuard} with 100% parity against
 * `@kinloom/core`'s `buildLivingTextGuard`, deferring O(|L| * |D|) deceased-superset
 * compilation and full-population RegExp construction until actually needed for a matched
 * candidate surface.
 */
export function buildLivingTextGuardFast(input: BuildLivingTextGuardInput): LivingTextGuard {
  const { rawPeople, privacy, referenceYear } = input;
  const livingPeople: RawPerson[] = [];
  const deceasedPeople: RawPerson[] = [];
  const deceasedById = new Map<string, RawPerson>();
  const livingPersonIds = new Set<string>();
  const livingSlugs = new Set<string>();

  for (let i = 0; i < rawPeople.length; i += 1) {
    const person = rawPeople[i];
    if (!person) {
      continue;
    }
    if (resolveEffectiveLiving(person, privacy, referenceYear)) {
      livingPeople.push(person);
      livingPersonIds.add(person.id);
      const slug = person.slug.trim();
      if (slug.length > 0) {
        livingSlugs.add(slug);
      }
    } else {
      deceasedPeople.push(person);
      deceasedById.set(person.id, person);
    }
  }

  let cachedRawMatcher: CompiledLivingNameMatcher | null = null;
  let cachedFoldedMatcher: CompiledLivingNameMatcher | null = null;

  if (livingPeople.length === 0) {
    const emptyMatcher: CompiledLivingNameMatcher = {
      exactPattern: null,
      derivedRules: [],
      deceasedSupersetPattern: null,
    };
    return {
      livingPersonIds,
      livingSlugs,
      matcher: emptyMatcher,
      foldedMatcher: emptyMatcher,
      matches(): boolean {
        return false;
      },
    };
  }

  const rawIdMatcher = new TokenIndexedBoundaryMatcher();
  const foldedIdMatcher = new TokenIndexedBoundaryMatcher();
  const livingFullAndAltMatcher = new TokenIndexedBoundaryMatcher();
  const livingGivenMatcher = new TokenIndexedBoundaryMatcher();
  const livingFullAndAltSet = new Set<string>();

  const rawLivingIndex = new LivingPersonTokenIndex<RawPerson>();
  const foldedLivingIndex = new LivingPersonTokenIndex<FoldedPersonRecord>();
  const foldedLivingPeople: FoldedPersonRecord[] = [];

  for (let i = 0; i < livingPeople.length; i += 1) {
    const person = livingPeople[i];
    if (!person) {
      continue;
    }
    const trimmedId = person.id.trim();
    if (trimmedId.length > 0) {
      rawIdMatcher.add(trimmedId);
      const foldedId = foldTextForLivingScanFast(trimmedId);
      if (foldedId.length >= 3) {
        foldedIdMatcher.add(foldedId);
      }
    }
    const slug = person.slug.trim();
    if (slug.length > 0) {
      rawIdMatcher.add(slug);
      const foldedSlug = foldTextForLivingScanFast(slug);
      if (!isPlaceholderLivingName(foldedSlug) && foldedSlug.length >= 3) {
        foldedIdMatcher.add(foldedSlug);
      }
    }

    const fp = toFoldedPersonRecord(person);
    foldedLivingPeople.push(fp);

    if (!isPlaceholderLivingName(fp.full_name) && fp.full_name.length >= 3) {
      livingFullAndAltSet.add(fp.full_name);
      livingFullAndAltMatcher.add(fp.full_name);
    }

    for (let j = 0; j < fp.alt_names.length; j += 1) {
      const foldedAlt = fp.alt_names[j];
      if (foldedAlt && !isPlaceholderLivingName(foldedAlt) && foldedAlt.length >= 3) {
        livingFullAndAltSet.add(foldedAlt);
        livingFullAndAltMatcher.add(foldedAlt);
      }
    }

    if (!isPlaceholderLivingName(fp.given_name)) {
      if (fp.given_name.length >= 3) {
        livingGivenMatcher.add(fp.given_name);
      }
      const spaceIdx = fp.given_name.indexOf(' ');
      const firstToken = spaceIdx === -1 ? fp.given_name : fp.given_name.slice(0, spaceIdx);
      if (!isPlaceholderLivingName(firstToken) && firstToken.length >= 3) {
        livingGivenMatcher.add(firstToken);
      }
    }

    rawLivingIndex.add(person, person.full_name, person.given_name, person.surname, person.alt_names);
    foldedLivingIndex.add(fp, fp.full_name, fp.given_name, fp.surname, fp.alt_names);
  }

  // Lazy deceased caches: only built if a surface actually triggers a living-name candidate or given-name mask.
  let rawDeceasedIndex: LivingPersonTokenIndex<RawPerson> | null = null;
  let foldedDeceasedIndex: LivingPersonTokenIndex<FoldedPersonRecord> | null = null;
  let foldedDeceasedPeopleCache: FoldedPersonRecord[] | null = null;
  const safeDeceasedFullNameCache = new Map<string, string | null>();

  const getSafeDeceasedFullName = (deceasedId: string): string | null => {
    const cached = safeDeceasedFullNameCache.get(deceasedId);
    if (cached !== undefined) {
      return cached;
    }
    const person = deceasedById.get(deceasedId);
    if (!person) {
      safeDeceasedFullNameCache.set(deceasedId, null);
      return null;
    }
    const foldedFull = foldTextForLivingScanFast(person.full_name);
    const safe =
      !isPlaceholderLivingName(foldedFull) && foldedFull.length >= 3 && !livingFullAndAltSet.has(foldedFull)
        ? foldedFull
        : null;
    safeDeceasedFullNameCache.set(deceasedId, safe);
    return safe;
  };

  const getRawDeceasedIndex = (): LivingPersonTokenIndex<RawPerson> => {
    if (rawDeceasedIndex === null) {
      const idx = new LivingPersonTokenIndex<RawPerson>();
      for (let i = 0; i < deceasedPeople.length; i += 1) {
        const p = deceasedPeople[i];
        if (p) {
          idx.add(p, p.full_name, p.given_name, p.surname, p.alt_names);
        }
      }
      rawDeceasedIndex = idx;
    }
    return rawDeceasedIndex;
  };

  const getFoldedDeceasedPeople = (): FoldedPersonRecord[] => {
    if (foldedDeceasedPeopleCache === null) {
      foldedDeceasedPeopleCache = deceasedPeople.map(toFoldedPersonRecord);
    }
    return foldedDeceasedPeopleCache;
  };

  const getFoldedDeceasedIndex = (): LivingPersonTokenIndex<FoldedPersonRecord> => {
    if (foldedDeceasedIndex === null) {
      const idx = new LivingPersonTokenIndex<FoldedPersonRecord>();
      const foldedDec = getFoldedDeceasedPeople();
      for (let i = 0; i < foldedDec.length; i += 1) {
        const fp = foldedDec[i];
        if (fp) {
          idx.add(fp, fp.full_name, fp.given_name, fp.surname, fp.alt_names);
        }
      }
      foldedDeceasedIndex = idx;
    }
    return foldedDeceasedIndex;
  };

  const guard: LivingTextGuard = {
    livingPersonIds,
    livingSlugs,
    get matcher(): CompiledLivingNameMatcher {
      if (cachedRawMatcher === null) {
        cachedRawMatcher = compileLivingNameMatcher(livingPeople, deceasedPeople, { referenceYear });
      }
      return cachedRawMatcher;
    },
    get foldedMatcher(): CompiledLivingNameMatcher {
      if (cachedFoldedMatcher === null) {
        cachedFoldedMatcher = compileLivingNameMatcher(foldedLivingPeople, getFoldedDeceasedPeople(), {
          referenceYear,
        });
      }
      return cachedFoldedMatcher;
    },
    matches(text: string, options?: LivingGuardMatchOptions): boolean {
      if (!text || text.trim().length === 0) {
        return false;
      }

      const textIsPureAscii = isPureAsciiString(text);
      const rawLower = normalizeWordForUnicodeIu(text);
      const rawWords = new Set<string>();
      const rawBigrams = new Set<string>();
      addCorpusWordsAndBigrams(text, rawWords, rawBigrams);

      if (rawIdMatcher.matches(text, rawWords, rawLower, textIsPureAscii)) {
        return true;
      }

      const folded = foldTextForLivingScanFast(text);
      const foldedIsPureAscii = folded.length === 0 ? true : isPureAsciiString(folded);
      let foldedLower = '';
      let foldedWords: Set<string> | null = null;
      let foldedBigrams: Set<string> | null = null;

      if (folded.length > 0) {
        foldedLower = normalizeWordForUnicodeIu(folded);
        foldedWords = new Set<string>();
        foldedBigrams = new Set<string>();
        addCorpusWordsAndBigrams(folded, foldedWords, foldedBigrams);

        if (foldedIdMatcher.matches(folded, foldedWords, foldedLower, foldedIsPureAscii)) {
          return true;
        }
        if (livingFullAndAltMatcher.matches(folded, foldedWords, foldedLower, foldedIsPureAscii)) {
          return true;
        }
      }

      const candRawLiving = rawLivingIndex.collectMatching(rawWords, rawBigrams, rawLower, textIsPureAscii);
      if (candRawLiving.length > 0) {
        const candRawDeceased = getRawDeceasedIndex().collectMatching(
          rawWords,
          rawBigrams,
          rawLower,
          textIsPureAscii
        );
        const scopedRawMatcher = compileLivingNameMatcher(candRawLiving, candRawDeceased, {
          referenceYear,
        });
        if (collectLivingNameHitsWithMatcher(scopedRawMatcher, [{ location: 'raw', text }]).length > 0) {
          return true;
        }
      }

      if (folded.length > 0 && foldedWords !== null && foldedBigrams !== null) {
        const candFoldedLiving = foldedLivingIndex.collectMatching(
          foldedWords,
          foldedBigrams,
          foldedLower,
          foldedIsPureAscii
        );
        if (candFoldedLiving.length > 0) {
          const candFoldedDeceased = getFoldedDeceasedIndex().collectMatching(
            foldedWords,
            foldedBigrams,
            foldedLower,
            foldedIsPureAscii
          );
          const scopedFoldedMatcher = compileLivingNameMatcher(candFoldedLiving, candFoldedDeceased, {
            referenceYear,
          });
          if (
            collectLivingNameHitsWithMatcher(scopedFoldedMatcher, [{ location: 'folded', text: folded }])
              .length > 0
          ) {
            return true;
          }
        }

        if (
          !livingGivenMatcher.isEmpty &&
          livingGivenMatcher.matches(folded, foldedWords, foldedLower, foldedIsPureAscii)
        ) {
          const touchedDeceased = options?.touchedDeceasedPersonIds;
          if (!touchedDeceased || touchedDeceased.size === 0) {
            return true;
          }
          const safeDeceasedNames: string[] = [];
          for (const deceasedId of touchedDeceased) {
            const safeName = getSafeDeceasedFullName(deceasedId);
            if (safeName !== null) {
              safeDeceasedNames.push(safeName);
            }
          }
          if (safeDeceasedNames.length === 0) {
            return true;
          }
          const sortedNames = [...new Set(safeDeceasedNames)].toSorted(
            (a, b) => b.length - a.length || fastLocaleCompare(a, b)
          );
          const maskRegex = new RegExp(
            `(^|[^\\p{L}\\p{N}_])(?:${sortedNames.map((n) => escapeLivingNameRegExp(n)).join('|')})(?![\\p{L}\\p{N}_])`,
            'giu'
          );
          const candidateText = folded.replace(maskRegex, '$1 ');
          const maskedWords = new Set<string>();
          const maskedBigrams = new Set<string>();
          addCorpusWordsAndBigrams(candidateText, maskedWords, maskedBigrams);
          if (
            livingGivenMatcher.matches(
              candidateText,
              maskedWords,
              normalizeWordForUnicodeIu(candidateText),
              isPureAsciiString(candidateText)
            )
          ) {
            return true;
          }
        }
      }

      return false;
    },
  };

  return guard;
}

function collectStringArrayIds(raw: unknown, out: Set<string>): void {
  if (!Array.isArray(raw)) {
    return;
  }
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        out.add(trimmed);
      }
    }
  }
}

function collectEventParticipantIdsInto(payload: EntityPayload | null | undefined, out: Set<string>): void {
  if (!payload || !Array.isArray(payload['participants'])) {
    return;
  }
  for (const raw of payload['participants']) {
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      const pid = (raw as Record<string, unknown>)['person_id'];
      if (typeof pid === 'string') {
        const trimmed = pid.trim();
        if (trimmed.length > 0) {
          out.add(trimmed);
        }
      }
    }
  }
}

/**
 * Compiles a Weekly Digest with 100% parity against `@kinloom/core`'s `compileWeeklyDigest`
 * while eliminating the redundant full-archive `extractUpcomingMilestones` scan inside core.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Evaluates living-person classification over ALL `input.rawPeople` and provides a complete
 *   `livingGuard` over all living and deceased people.
 * - Passes the exact subset of living people and raw events reachable by `revisions`,
 *   `rawMedia`, `rawNarratives`, `publicBundle`, and `recentRecipes` into `compileWeeklyDigest`
 *   so core's internal `extractUpcomingMilestones` does zero O(|L|*|D|) work, then computes
 *   `upcomingMilestones` via {@link extractUpcomingMilestonesFast} over the complete raw archive.
 */
export function compileWeeklyDigestFast(input: CompileWeeklyDigestInput): CompiledWeeklyDigest {
  const livingGuard =
    input.livingGuard ??
    buildLivingTextGuardFast({
      rawPeople: input.rawPeople,
      privacy: input.siteConfig.privacy,
      referenceYear: input.referenceYear,
    });

  const livingPersonById = new Map<string, RawPerson>();
  for (let i = 0; i < input.rawPeople.length; i += 1) {
    const person = input.rawPeople[i];
    if (person && livingGuard.livingPersonIds.has(person.id)) {
      livingPersonById.set(person.id, person);
    }
  }

  const referencedPersonIds = new Set<string>();
  const referencedEventIds = new Set<string>();
  const referencedNarrativeIds = new Set<string>();

  for (let i = 0; i < input.revisions.length; i += 1) {
    const rev = input.revisions[i];
    if (!rev) {
      continue;
    }
    switch (rev.entity_type) {
      case 'person': {
        referencedPersonIds.add(rev.entity_id);
        break;
      }
      case 'event': {
        referencedEventIds.add(rev.entity_id);
        collectEventParticipantIdsInto(rev.after_json, referencedPersonIds);
        collectEventParticipantIdsInto(rev.before_json, referencedPersonIds);
        break;
      }
      case 'narrative': {
        referencedNarrativeIds.add(rev.entity_id);
        for (const payload of [rev.after_json, rev.before_json]) {
          if (!payload) {
            continue;
          }
          const subj = payload['subject_person_id'];
          if (typeof subj === 'string' && subj.trim().length > 0) {
            referencedPersonIds.add(subj.trim());
          }
          collectStringArrayIds(payload['person_ids'], referencedPersonIds);
        }
        break;
      }
      case 'media': {
        for (const payload of [rev.after_json, rev.before_json]) {
          if (!payload) {
            continue;
          }
          const pid = payload['person_id'];
          if (typeof pid === 'string' && pid.trim().length > 0) {
            referencedPersonIds.add(pid.trim());
          }
          collectStringArrayIds(payload['person_ids'], referencedPersonIds);
          const eid = payload['event_id'];
          if (typeof eid === 'string' && eid.trim().length > 0) {
            referencedEventIds.add(eid.trim());
          }
        }
        break;
      }
      case 'kinship_edge': {
        for (const payload of [rev.after_json, rev.before_json]) {
          if (!payload) {
            continue;
          }
          for (const field of ['from', 'to']) {
            const pid = payload[field];
            if (typeof pid === 'string' && pid.trim().length > 0) {
              referencedPersonIds.add(pid.trim());
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  for (const m of input.rawMedia ?? []) {
    for (const pid of getMediaPersonIds(m)) {
      referencedPersonIds.add(pid);
    }
    if (m.event_id) {
      referencedEventIds.add(m.event_id);
    }
  }
  for (const m of input.publicBundle.media ?? []) {
    for (const pid of getMediaPersonIds(m)) {
      referencedPersonIds.add(pid);
    }
    if (m.event_id) {
      referencedEventIds.add(m.event_id);
    }
  }
  for (const n of input.publicBundle.narratives ?? []) {
    referencedNarrativeIds.add(n.id);
    if (n.subject_person_id) {
      referencedPersonIds.add(n.subject_person_id);
    }
    for (const pid of n.person_ids) {
      referencedPersonIds.add(pid);
    }
  }
  for (const n of input.rawNarratives ?? []) {
    if (referencedNarrativeIds.has(n.id)) {
      if (n.subject_person_id) {
        referencedPersonIds.add(n.subject_person_id);
      }
      for (const pid of n.person_ids) {
        referencedPersonIds.add(pid);
      }
    }
  }
  for (const ev of input.publicBundle.events) {
    for (const pt of ev.participants) {
      if (livingPersonById.has(pt.person_id)) {
        referencedPersonIds.add(pt.person_id);
      }
    }
  }

  const relevantRawEvents: RawEvent[] = [];
  for (const ev of input.rawEvents ?? []) {
    if (referencedEventIds.has(ev.id)) {
      relevantRawEvents.push(ev);
      for (const pt of ev.participants) {
        if (livingPersonById.has(pt.person_id)) {
          referencedPersonIds.add(pt.person_id);
        }
      }
    }
  }

  // Include any living person whose attributed ID or name may appear in recentRecipes.
  const relevantLivingPersonIds = new Set<string>();
  for (const pid of referencedPersonIds) {
    if (livingPersonById.has(pid)) {
      relevantLivingPersonIds.add(pid);
    }
  }

  if (input.recentRecipes && input.recentRecipes.length > 0) {
    const recipeWords = new Set<string>();
    const recipeBigrams = new Set<string>();
    const recipeCorpusParts: string[] = [];
    for (let i = 0; i < input.recentRecipes.length; i += 1) {
      const recipe = input.recentRecipes[i];
      if (!recipe) {
        continue;
      }
      if (recipe.attributed_person_id && livingPersonById.has(recipe.attributed_person_id)) {
        relevantLivingPersonIds.add(recipe.attributed_person_id);
      }
      const summary = recipe.summary ?? '';
      const era = recipe.source_era ?? '';
      if (summary.length > 0) {
        recipeCorpusParts.push(summary);
        addCorpusWordsAndBigrams(summary, recipeWords, recipeBigrams);
      }
      if (era.length > 0) {
        recipeCorpusParts.push(era);
        addCorpusWordsAndBigrams(era, recipeWords, recipeBigrams);
      }
    }
    if (recipeCorpusParts.length > 0) {
      const recipeCorpusLower = normalizeWordForUnicodeIu(recipeCorpusParts.join('\0'));
      for (const [pid, person] of livingPersonById.entries()) {
        if (relevantLivingPersonIds.has(pid)) {
          continue;
        }
        let mayAppear = nameMayAppearInCorpus(
          person.full_name,
          recipeWords,
          recipeBigrams,
          recipeCorpusLower
        );
        if (!mayAppear) {
          for (let j = 0; j < person.alt_names.length; j += 1) {
            const alt = person.alt_names[j];
            if (alt && nameMayAppearInCorpus(alt, recipeWords, recipeBigrams, recipeCorpusLower)) {
              mayAppear = true;
              break;
            }
          }
        }
        if (mayAppear) {
          relevantLivingPersonIds.add(pid);
        }
      }
    }
  }

  const relevantLivingPeople: RawPerson[] = [];
  for (const pid of relevantLivingPersonIds) {
    const p = livingPersonById.get(pid);
    if (p) {
      relevantLivingPeople.push(p);
    }
  }

  const compiled = compileWeeklyDigest({
    ...input,
    rawPeople: relevantLivingPeople,
    rawEvents: relevantRawEvents,
    livingGuard,
  });

  const parsedWindowEndMs = Date.parse(input.windowEnd);
  const upcomingMilestones = Number.isFinite(parsedWindowEndMs)
    ? extractUpcomingMilestonesFast({
        people: input.rawPeople,
        events: input.rawEvents ?? [],
        privacy: input.siteConfig.privacy,
        referenceYear: input.referenceYear,
        fromDate: new Date(parsedWindowEndMs),
        windowDays: 14,
      })
    : [];

  return {
    ...compiled,
    upcomingMilestones,
  };
}
