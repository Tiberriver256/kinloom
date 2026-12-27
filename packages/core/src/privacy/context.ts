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

  for (const p of people) {
    const isLiving = preClassified ? p.is_living : resolveEffectiveLiving(p, privacy, referenceYear);
    if (isLiving) {
      livingIds.add(p.id);
      effectiveLivingPeople.push({
        is_living: true,
        full_name: p.full_name,
        given_name: p.given_name,
        surname: p.surname,
        alt_names: [...p.alt_names],
        birth_edtf: p.birth_edtf,
      });
    } else {
      effectiveDeceasedPeople.push({
        is_living: false,
        full_name: p.full_name,
        given_name: p.given_name,
        surname: p.surname,
        alt_names: [...p.alt_names],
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

    const unlinkedLivingNames = collectLivingNames([...effectiveLivingPeople, ...effectiveDeceasedPeople], {
      excludeDeceasedNamesakes: true,
    });
    unlinkedEventTextPattern =
      unlinkedLivingNames.length === livingNames.length
        ? livingPattern
        : compileLivingNamePattern(unlinkedLivingNames);

    const reviewLivingNames = livingNames.filter((name) => name.length >= 5);
    reviewPattern =
      reviewLivingNames.length === livingNames.length
        ? livingPattern
        : compileLivingNamePattern(reviewLivingNames);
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
