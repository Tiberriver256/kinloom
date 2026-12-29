import type { PrivacyConfig } from '../schemas/config.js';
import type { BuildMode, RawPerson } from '../schemas/entities.js';
import {
  type CompiledLivingNameMatcher,
  compileLivingNameMatcher,
  compileLivingNameRegex,
} from './livingNameMatcher.js';
import {
  collectLivingNames,
  compileLivingNamePattern,
  DEFAULT_LIVING_CUTOFF_YEARS,
  resolveEffectiveLiving,
} from './policy.js';

/**
 * Minimal unredacted person slice captured before in-place privacy redaction so
 * living-name patterns and leak-verification matchers can be built without re-scanning
 * or mutating raw records.
 */
export interface PrivacyPersonSlice {
  readonly is_living: boolean;
  readonly full_name: string;
  readonly given_name: string;
  readonly surname: string;
  readonly alt_names: string[];
  readonly birth_edtf: string;
}

/**
 * Shared per-compilation privacy classification and compiled living-name patterns.
 *
 * @remarks
 * Scoped to a single compilation / privacy-filter invocation (never cached globally
 * across different {@link PrivacyConfig} or `referenceYear` inputs). Captures unredacted
 * living and deceased slices before in-place redaction so downstream consumers such as
 * `applyPrivacyFilter`, narrative/place/media scrubbers, and CLI `scanPublicLivingNames`
 * can reuse the exact same classification and compiled regexes.
 */
export interface CompiledPrivacyContext {
  readonly mode: BuildMode;
  readonly referenceYear: number | undefined;
  readonly livingCutoffYears: number;
  readonly livingIds: ReadonlySet<string>;
  readonly effectiveLivingPeople: readonly PrivacyPersonSlice[];
  readonly effectiveDeceasedPeople: readonly PrivacyPersonSlice[];
  readonly livingPattern: RegExp | null;
  readonly unlinkedEventTextPattern: RegExp | null;
  readonly reviewPattern: RegExp | null;
  readonly sourceLivingPattern: RegExp | null;
  /**
   * Returns a compiled {@link CompiledLivingNameMatcher} for public leak scanning,
   * lazily built once and memoized on this context instance.
   */
  getLivingNameMatcher(): CompiledLivingNameMatcher;
}

export interface BuildCompiledPrivacyContextOptions {
  privacy?: Partial<PrivacyConfig> | undefined;
  referenceYear?: number | undefined;
  /**
   * When `true`, assumes every input person's `is_living` flag has already been
   * resolved via {@link resolveEffectiveLiving} and skips re-evaluating the cutoff.
   */
  preClassified?: boolean | undefined;
}

const EMPTY_LIVING_NAME_MATCHER: CompiledLivingNameMatcher = {
  exactPattern: null,
  derivedRules: [],
  deceasedSupersetPattern: null,
};

const cachedLivingNameMatchers = new WeakMap<CompiledPrivacyContext, CompiledLivingNameMatcher>();

class CompiledPrivacyContextImpl implements CompiledPrivacyContext {
  readonly mode: BuildMode;
  readonly referenceYear: number | undefined;
  readonly livingCutoffYears: number;
  readonly livingIds: ReadonlySet<string>;
  readonly effectiveLivingPeople: readonly PrivacyPersonSlice[];
  readonly effectiveDeceasedPeople: readonly PrivacyPersonSlice[];
  readonly livingPattern: RegExp | null;
  readonly unlinkedEventTextPattern: RegExp | null;
  readonly reviewPattern: RegExp | null;
  readonly sourceLivingPattern: RegExp | null;

  constructor(params: {
    mode: BuildMode;
    referenceYear: number | undefined;
    livingCutoffYears: number;
    livingIds: ReadonlySet<string>;
    effectiveLivingPeople: readonly PrivacyPersonSlice[];
    effectiveDeceasedPeople: readonly PrivacyPersonSlice[];
    livingPattern: RegExp | null;
    unlinkedEventTextPattern: RegExp | null;
    reviewPattern: RegExp | null;
    sourceLivingPattern: RegExp | null;
  }) {
    this.mode = params.mode;
    this.referenceYear = params.referenceYear;
    this.livingCutoffYears = params.livingCutoffYears;
    this.livingIds = params.livingIds;
    this.effectiveLivingPeople = params.effectiveLivingPeople;
    this.effectiveDeceasedPeople = params.effectiveDeceasedPeople;
    this.livingPattern = params.livingPattern;
    this.unlinkedEventTextPattern = params.unlinkedEventTextPattern;
    this.reviewPattern = params.reviewPattern;
    this.sourceLivingPattern = params.sourceLivingPattern;
  }

  getLivingNameMatcher(): CompiledLivingNameMatcher {
    const existing = cachedLivingNameMatchers.get(this);
    if (existing) {
      return existing;
    }
    const matcher =
      this.effectiveLivingPeople.length === 0
        ? EMPTY_LIVING_NAME_MATCHER
        : compileLivingNameMatcher(this.effectiveLivingPeople, this.effectiveDeceasedPeople);
    cachedLivingNameMatchers.set(this, matcher);
    return matcher;
  }
}

function asciiLeadingBit(c: number): number {
  const lower = c >= 65 && c <= 90 ? c | 32 : c;
  if (lower >= 97 && lower <= 122) {
    return 1 << (lower - 97);
  }
  if (lower >= 48 && lower <= 57) {
    return 1 << 26;
  }
  return 1 << 27;
}

function mayStartWithLivingName(raw: string, firstCharMask: number, hasNonAsciiFirst: boolean): boolean {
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
    return hasNonAsciiFirst;
  }
  return (firstCharMask & asciiLeadingBit(c)) !== 0;
}

/**
 * Lightweight internal context for `'private'` compilation where only `livingIds` is needed
 * and the context instance is never exposed to external callers.
 */
export function buildPrivateLivingIdsContext(
  people: readonly Pick<RawPerson, 'id' | 'is_living'>[],
  privacy: Partial<PrivacyConfig> | undefined,
  referenceYear: number | undefined
): CompiledPrivacyContext {
  const livingCutoffYears = privacy?.livingCutoffYears ?? DEFAULT_LIVING_CUTOFF_YEARS;
  const livingIds = new Set<string>();
  for (let i = 0; i < people.length; i += 1) {
    const p = people[i];
    if (p?.is_living) {
      livingIds.add(p.id);
    }
  }
  return new CompiledPrivacyContextImpl({
    mode: 'private',
    referenceYear,
    livingCutoffYears,
    livingIds,
    effectiveLivingPeople: [],
    effectiveDeceasedPeople: [],
    livingPattern: null,
    unlinkedEventTextPattern: null,
    reviewPattern: null,
    sourceLivingPattern: null,
  });
}

/**
 * Classifies effective living vs. deceased people once and compiles the living-name
 * regex patterns required for the target {@link BuildMode}.
 *
 * @param people - Raw (unredacted) person records.
 * @param mode - Target visibility mode (`'public'` compiles living-name patterns; `'private'` skips them).
 * @param options - Optional privacy config, `referenceYear`, and `preClassified` flag.
 * @returns Shared {@link CompiledPrivacyContext} reusable across redaction and verification.
 */
export function buildCompiledPrivacyContext(
  people: readonly Pick<
    RawPerson,
    'id' | 'is_living' | 'full_name' | 'given_name' | 'surname' | 'alt_names' | 'birth_edtf' | 'death_edtf'
  >[],
  mode: BuildMode,
  options?: BuildCompiledPrivacyContextOptions
): CompiledPrivacyContext {
  const privacy = options?.privacy;
  const referenceYear = options?.referenceYear ?? privacy?.referenceYear;
  const livingCutoffYears = privacy?.livingCutoffYears ?? DEFAULT_LIVING_CUTOFF_YEARS;
  const preClassified = options?.preClassified ?? false;

  const livingIds = new Set<string>();
  const effectiveLivingPeople: PrivacyPersonSlice[] = [];
  const effectiveDeceasedPeople: PrivacyPersonSlice[] = [];

  for (let i = 0; i < people.length; i += 1) {
    const p = people[i];
    if (!p) {
      continue;
    }
    const isLiving = preClassified ? p.is_living : resolveEffectiveLiving(p, privacy, referenceYear);
    const altCopy = p.alt_names.length > 0 ? p.alt_names.slice() : [];
    if (isLiving) {
      livingIds.add(p.id);
      effectiveLivingPeople.push({
        is_living: true,
        full_name: p.full_name,
        given_name: p.given_name,
        surname: p.surname,
        alt_names: altCopy,
        birth_edtf: p.birth_edtf,
      });
    } else {
      effectiveDeceasedPeople.push({
        is_living: false,
        full_name: p.full_name,
        given_name: p.given_name,
        surname: p.surname,
        alt_names: altCopy,
        birth_edtf: p.birth_edtf,
      });
    }
  }

  let livingPattern: RegExp | null = null;
  let unlinkedEventTextPattern: RegExp | null = null;
  let reviewPattern: RegExp | null = null;
  let sourceLivingPattern: RegExp | null = null;

  if (mode === 'public' && effectiveLivingPeople.length > 0) {
    const livingNames = collectLivingNames(effectiveLivingPeople);
    livingPattern = compileLivingNamePattern(livingNames);
    sourceLivingPattern = compileLivingNameRegex(effectiveLivingPeople, effectiveDeceasedPeople);

    if (livingNames.length === 0 || effectiveDeceasedPeople.length === 0) {
      unlinkedEventTextPattern = livingPattern;
    } else {
      const livingLowerSet = new Set<string>();
      let firstCharMask = 0;
      let hasNonAsciiFirst = false;
      for (let i = 0; i < livingNames.length; i += 1) {
        const name = livingNames[i];
        if (!name) {
          continue;
        }
        livingLowerSet.add(name.toLowerCase());
        const c0 = name.charCodeAt(0);
        if (c0 >= 128) {
          hasNonAsciiFirst = true;
        } else {
          firstCharMask |= asciiLeadingBit(c0);
        }
      }

      let collidedLower: Set<string> | null = null;
      for (let i = 0; i < effectiveDeceasedPeople.length; i += 1) {
        const dec = effectiveDeceasedPeople[i];
        if (!dec) {
          continue;
        }
        if (mayStartWithLivingName(dec.full_name, firstCharMask, hasNonAsciiFirst)) {
          const fullLower = dec.full_name.trim().toLowerCase();
          if (livingLowerSet.has(fullLower)) {
            if (!collidedLower) {
              collidedLower = new Set<string>();
            }
            collidedLower.add(fullLower);
          }
        }
        const alts = dec.alt_names;
        for (let j = 0; j < alts.length; j += 1) {
          const alt = alts[j];
          if (alt && mayStartWithLivingName(alt, firstCharMask, hasNonAsciiFirst)) {
            const altLower = alt.trim().toLowerCase();
            if (livingLowerSet.has(altLower)) {
              if (!collidedLower) {
                collidedLower = new Set<string>();
              }
              collidedLower.add(altLower);
            }
          }
        }
      }

      if (!collidedLower) {
        unlinkedEventTextPattern = livingPattern;
      } else {
        const collisions = collidedLower;
        const unlinkedLivingNames = livingNames.filter((name) => !collisions.has(name.toLowerCase()));
        unlinkedEventTextPattern = compileLivingNamePattern(unlinkedLivingNames);
      }
    }

    let allAtLeastFive = true;
    for (let i = 0; i < livingNames.length; i += 1) {
      const name = livingNames[i];
      if (name && name.length < 5) {
        allAtLeastFive = false;
        break;
      }
    }
    reviewPattern = allAtLeastFive
      ? livingPattern
      : compileLivingNamePattern(livingNames.filter((name) => name.length >= 5));
  }

  return new CompiledPrivacyContextImpl({
    mode,
    referenceYear,
    livingCutoffYears,
    livingIds,
    effectiveLivingPeople,
    effectiveDeceasedPeople,
    livingPattern,
    unlinkedEventTextPattern,
    reviewPattern,
    sourceLivingPattern,
  });
}
