import type { PrivacyConfig } from '../schemas/config.js';
import type { BuildMode, RawPerson } from '../schemas/entities.js';
import {
  type CompiledLivingNameMatcher,
  collectLivingNameRegexLabels,
  compileLivingNameMatcher,
  compileLivingNameRegex,
} from './livingNameMatcher.js';
import {
  collectLivingNames,
  compileLivingNamePattern,
  DEFAULT_LIVING_CUTOFF_YEARS,
  resolveEffectiveLiving,
} from './policy.js';
import { buildPatternPrefilter, registerPrefilterObject, type WordTokenPrefilter } from './prefilter.js';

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

/**
 * Internal zero-regex pure-ASCII matcher bundle attached to `CompiledPrivacyContext`.
 * Allows `applyPrivacyFilter` to scan and scrub pure-ASCII archives using L1-resident
 * bigram hash tables without ever compiling multi-thousand-branch Unicode trie RegExps.
 */
export interface InternalPrivacyFastMatchers {
  readonly hasLivingNames: boolean;
  readonly hasUnlinkedNames: boolean;
  readonly hasReviewNames: boolean;
  readonly hasSourceNames: boolean;
  readonly reviewSameAsUnlinked: boolean;
  readonly livingPrefilter: WordTokenPrefilter | null;
  readonly livingPrefilterSentinel: RegExp | null;
  readonly unlinkedPrefilter: WordTokenPrefilter | null;
  readonly reviewPrefilter: WordTokenPrefilter | null;
  readonly sourcePrefilter: WordTokenPrefilter | null;
  getLivingPattern(): RegExp | null;
  getUnlinkedEventTextPattern(): RegExp | null;
  getReviewPattern(): RegExp | null;
  getSourceLivingPattern(): RegExp | null;
}

const EMPTY_LIVING_NAME_MATCHER: CompiledLivingNameMatcher = {
  exactPattern: null,
  derivedRules: [],
  deceasedSupersetPattern: null,
};

const cachedLivingNameMatchers = new WeakMap<CompiledPrivacyContext, CompiledLivingNameMatcher>();
const internalFastMatchers = new WeakMap<CompiledPrivacyContext, InternalPrivacyFastMatchers>();

export function getInternalPrivacyFastMatchers(
  ctx: CompiledPrivacyContext
): InternalPrivacyFastMatchers | undefined {
  return internalFastMatchers.get(ctx);
}

class CompiledPrivacyContextImpl implements CompiledPrivacyContext {
  readonly mode: BuildMode;
  readonly referenceYear: number | undefined;
  readonly livingCutoffYears: number;
  readonly livingIds: ReadonlySet<string>;
  readonly effectiveLivingPeople: readonly PrivacyPersonSlice[];
  readonly effectiveDeceasedPeople: readonly PrivacyPersonSlice[];

  private readonly livingNames: readonly string[];
  private readonly unlinkedNames: readonly string[];
  private readonly reviewNames: readonly string[];
  private readonly unlinkedSameAsLiving: boolean;
  private readonly reviewSameAsLiving: boolean;
  private readonly hasPublicLiving: boolean;

  private livingPatternBuilt = false;
  private livingPatternValue: RegExp | null = null;
  private unlinkedPatternBuilt = false;
  private unlinkedPatternValue: RegExp | null = null;
  private reviewPatternBuilt = false;
  private reviewPatternValue: RegExp | null = null;
  private sourcePatternBuilt = false;
  private sourcePatternValue: RegExp | null = null;

  constructor(params: {
    mode: BuildMode;
    referenceYear: number | undefined;
    livingCutoffYears: number;
    livingIds: ReadonlySet<string>;
    effectiveLivingPeople: readonly PrivacyPersonSlice[];
    effectiveDeceasedPeople: readonly PrivacyPersonSlice[];
    livingNames: readonly string[];
    unlinkedNames: readonly string[];
    reviewNames: readonly string[];
    unlinkedSameAsLiving: boolean;
    reviewSameAsLiving: boolean;
  }) {
    this.mode = params.mode;
    this.referenceYear = params.referenceYear;
    this.livingCutoffYears = params.livingCutoffYears;
    this.livingIds = params.livingIds;
    this.effectiveLivingPeople = params.effectiveLivingPeople;
    this.effectiveDeceasedPeople = params.effectiveDeceasedPeople;
    this.livingNames = params.livingNames;
    this.unlinkedNames = params.unlinkedNames;
    this.reviewNames = params.reviewNames;
    this.unlinkedSameAsLiving = params.unlinkedSameAsLiving;
    this.reviewSameAsLiving = params.reviewSameAsLiving;
    this.hasPublicLiving = params.mode === 'public' && params.effectiveLivingPeople.length > 0;

    if (this.hasPublicLiving) {
      const livingPf = this.livingNames.length > 0 ? buildPatternPrefilter(this.livingNames, false) : null;
      let unlinkedPfBuilt = this.unlinkedSameAsLiving || this.unlinkedNames.length === 0;
      let unlinkedPfValue: WordTokenPrefilter | null = this.unlinkedSameAsLiving ? livingPf : null;
      let reviewPfBuilt = this.reviewSameAsLiving || this.reviewNames.length === 0;
      let reviewPfValue: WordTokenPrefilter | null = this.reviewSameAsLiving ? livingPf : null;
      let sourcePfBuilt = false;
      let sourcePfValue: WordTokenPrefilter | null = null;
      let hasSourceNamesValue = true;

      const ensureSourcePf = (): WordTokenPrefilter | null => {
        if (!sourcePfBuilt) {
          sourcePfBuilt = true;
          const sourceLabels = collectLivingNameRegexLabels(
            this.effectiveLivingPeople,
            this.effectiveDeceasedPeople
          );
          hasSourceNamesValue = sourceLabels.length > 0;
          sourcePfValue = sourceLabels.length > 0 ? buildPatternPrefilter(sourceLabels, true) : null;
        }
        return sourcePfValue;
      };

      let livingSentinel: RegExp | null = null;
      if (livingPf) {
        livingSentinel = new RegExp('', 'gu');
        registerPrefilterObject(livingSentinel, livingPf);
      }

      const self = this;
      internalFastMatchers.set(this, {
        hasLivingNames: this.livingNames.length > 0,
        hasUnlinkedNames: this.unlinkedNames.length > 0,
        hasReviewNames: this.reviewNames.length > 0,
        get hasSourceNames(): boolean {
          ensureSourcePf();
          return hasSourceNamesValue;
        },
        reviewSameAsUnlinked: this.reviewSameAsLiving && this.unlinkedSameAsLiving,
        livingPrefilter: livingPf,
        livingPrefilterSentinel: livingSentinel,
        get unlinkedPrefilter(): WordTokenPrefilter | null {
          if (!unlinkedPfBuilt) {
            unlinkedPfBuilt = true;
            unlinkedPfValue = buildPatternPrefilter(self.unlinkedNames, false);
          }
          return unlinkedPfValue;
        },
        get reviewPrefilter(): WordTokenPrefilter | null {
          if (!reviewPfBuilt) {
            reviewPfBuilt = true;
            reviewPfValue = buildPatternPrefilter(self.reviewNames, false);
          }
          return reviewPfValue;
        },
        get sourcePrefilter(): WordTokenPrefilter | null {
          return ensureSourcePf();
        },
        getLivingPattern: () => this.livingPattern,
        getUnlinkedEventTextPattern: () => this.unlinkedEventTextPattern,
        getReviewPattern: () => this.reviewPattern,
        getSourceLivingPattern: () => this.sourceLivingPattern,
      });
    }
  }

  get livingPattern(): RegExp | null {
    if (!this.hasPublicLiving) {
      return null;
    }
    if (!this.livingPatternBuilt) {
      this.livingPatternValue = compileLivingNamePattern(this.livingNames);
      this.livingPatternBuilt = true;
    }
    return this.livingPatternValue;
  }

  get unlinkedEventTextPattern(): RegExp | null {
    if (!this.hasPublicLiving) {
      return null;
    }
    if (this.unlinkedSameAsLiving) {
      return this.livingPattern;
    }
    if (!this.unlinkedPatternBuilt) {
      this.unlinkedPatternValue = compileLivingNamePattern(this.unlinkedNames);
      this.unlinkedPatternBuilt = true;
    }
    return this.unlinkedPatternValue;
  }

  get reviewPattern(): RegExp | null {
    if (!this.hasPublicLiving) {
      return null;
    }
    if (this.reviewSameAsLiving) {
      return this.livingPattern;
    }
    if (!this.reviewPatternBuilt) {
      this.reviewPatternValue = compileLivingNamePattern(this.reviewNames);
      this.reviewPatternBuilt = true;
    }
    return this.reviewPatternValue;
  }

  get sourceLivingPattern(): RegExp | null {
    if (!this.hasPublicLiving) {
      return null;
    }
    if (!this.sourcePatternBuilt) {
      this.sourcePatternValue = compileLivingNameRegex(
        this.effectiveLivingPeople,
        this.effectiveDeceasedPeople
      );
      this.sourcePatternBuilt = true;
    }
    return this.sourcePatternValue;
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
    livingNames: [],
    unlinkedNames: [],
    reviewNames: [],
    unlinkedSameAsLiving: true,
    reviewSameAsLiving: true,
  });
}

/**
 * Classifies effective living vs. deceased people once and compiles the living-name
 * prefilters (and lazy regex patterns) required for the target {@link BuildMode}.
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

  let livingNames: readonly string[] = [];
  let unlinkedNames: readonly string[] = [];
  let reviewNames: readonly string[] = [];
  let unlinkedSameAsLiving = true;
  let reviewSameAsLiving = true;

  if (mode === 'public' && effectiveLivingPeople.length > 0) {
    livingNames = collectLivingNames(effectiveLivingPeople);
    unlinkedNames = livingNames;

    if (livingNames.length > 0 && effectiveDeceasedPeople.length > 0) {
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

      if (collidedLower) {
        const collisions = collidedLower;
        unlinkedNames = livingNames.filter((name) => !collisions.has(name.toLowerCase()));
        unlinkedSameAsLiving = false;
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
    if (allAtLeastFive) {
      reviewNames = livingNames;
      reviewSameAsLiving = true;
    } else {
      reviewNames = livingNames.filter((name) => name.length >= 5);
      reviewSameAsLiving = false;
    }
  }

  return new CompiledPrivacyContextImpl({
    mode,
    referenceYear,
    livingCutoffYears,
    livingIds,
    effectiveLivingPeople,
    effectiveDeceasedPeople,
    livingNames,
    unlinkedNames,
    reviewNames,
    unlinkedSameAsLiving,
    reviewSameAsLiving,
  });
}
