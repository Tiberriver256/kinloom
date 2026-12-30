import { assembleArchiveBundle } from './compile/bundleAssembly.js';
import { compileAndAttachMedia } from './compile/mediaAndStats.js';
import { aggregatePersonEventsAndSpans } from './compile/personEventAggregation.js';
import {
  buildPreparedBaseArchiveFresh,
  clonePlacesAndKinship,
  type DualSharedPreparedContext,
  getCachedPreparedBaseArchive,
  hasPreparedBaseBlockers,
  preparePeopleStage1,
  prepareStage2Collections,
  resolveEffectivePrivacy,
  resolveStage1People,
} from './compile/preparedBaseCache.js';
import type { CompileArchiveInput, CompileArchiveResult } from './compile/types.js';
import { buildPrivateLivingIdsContext } from './privacy/context.js';
import { applyPrivacyFilter, buildCompiledPrivacyContext } from './privacy.js';

export {
  buildTimedEvent,
  collectUncitedEntityKeys,
  compareArchiveEvents,
  mergeEventSources,
  resolvePersonBranch,
} from './compile/enrichment.js';
export {
  clonePronunciationLexiconFast,
  type ExtractedEntityCollections,
  extractCollectionsFromEntityRows,
  extractCollectionsFromSnapshot,
} from './compile/snapshot.js';
export {
  ALLOWED_MANUAL_MEDIA_KINDS,
  type AncestryHouseholdEvent,
  type AncestryPersonRecord,
  type CompileArchiveInput,
  type CompileArchiveResult,
  type CompiledMediaOverlay,
  EVENT_HERO_MEDIA_KINDS,
  type ExtractedSnapshotCollections,
} from './compile/types.js';

function compileArchiveInternal(
  input: CompileArchiveInput,
  dualCtx?: DualSharedPreparedContext
): CompileArchiveResult {
  const { siteConfig, mode, generatedAt = new Date().toISOString() } = input;
  const { effectiveReferenceYear, privacy } = resolveEffectivePrivacy(
    siteConfig,
    generatedAt,
    input.referenceYear
  );

  // Stage 1: Clone inputs once, assign branches, resolve living status, and cache deceased EDTF years.
  const { rawPeople, preBirthYears, preDeathYears } = resolveStage1People(
    input.people,
    siteConfig,
    privacy,
    effectiveReferenceYear,
    dualCtx
  );
  const privacyContext =
    mode === 'public'
      ? buildCompiledPrivacyContext(rawPeople, 'public', {
          privacy,
          referenceYear: effectiveReferenceYear,
          preClassified: true,
        })
      : buildPrivateLivingIdsContext(rawPeople, privacy, effectiveReferenceYear);
  const { livingIds } = privacyContext;
  const { places, placesById, kinship } = clonePlacesAndKinship(input.places, input.kinship);

  // Stage 2: Prepare pre-sorted timed events, cleaned sources, and place ancestor chains.
  const { timedEvents, uniqueSources, placeAncestors, enrichedHouseholdCount } = prepareStage2Collections({
    input,
    rawPeople,
    placesById,
    livingIds,
    dualCtx,
  });

  // Stage 3: Apply living-person privacy filter before deriving residence spans so redacted events cannot leak.
  const {
    people: redactedRawPeople,
    events: sortedEvents,
    reviewFlags,
  } = applyPrivacyFilter(rawPeople, timedEvents, [], mode, {
    privacy,
    referenceYear: effectiveReferenceYear,
    cloneInputs: false,
    sources: uniqueSources,
    privacyContext,
  });

  // Stage 4: Single pass over people & sortedEvents, residence spans, and per-person summary stats.
  const { compiledPeople, peopleById, eventsById, residenceSpans } = aggregatePersonEventsAndSpans({
    redactedRawPeople,
    sortedEvents,
    placesById,
    rawPlaces: input.places,
    livingIds,
    includeLivingSpans: mode === 'private' && !privacy.stripLivingResidenceSpans,
    compiledMediaOverlay: input.compiledMediaOverlay,
    media: input.media,
    sharedResidenceSpans: dualCtx?.sharedResidenceSpans,
    onComputedPrivateSpans: dualCtx?.onComputedPrivateSpans,
    preBirthYears,
    preDeathYears,
  });

  // Stage 5: Privacy-filter and attach media, portraits, hero photos, narratives, and assemble bundle.
  const finalMedia = compileAndAttachMedia({
    compiledPeople,
    sortedEvents,
    peopleById,
    eventsById,
    livingIds,
    stripLivingPortraits: mode === 'public' || privacy.stripLivingPortraits,
    compiledMediaOverlay: input.compiledMediaOverlay,
    media: input.media,
    resolveThumbUrl: input.resolveThumbUrl,
    mediaExists: input.mediaExists,
  });

  return assembleArchiveBundle({
    mode,
    generatedAt,
    version: input.version,
    maxRevisionId: input.maxRevisionId,
    compiledPeople,
    peopleById,
    sortedEvents,
    residenceSpans,
    places,
    placeAncestors,
    kinship,
    uniqueSources,
    finalMedia,
    rawNarratives: input.narratives,
    pronunciationLexicon: siteConfig.pronunciations,
    privacyContext,
    reviewFlags,
    enrichedHouseholdCount,
  });
}

/**
 * Compiles raw archive collections into a validated, privacy-filtered {@link ArchiveBundle}.
 *
 * @remarks
 * Clones caller inputs once at entry and runs {@link applyPrivacyFilter} before deriving
 * residence spans or attaching media so redacted living-person records never leak.
 * Privacy state: accepts raw, unfiltered inputs and returns a pre-filtered bundle for `input.mode`.
 *
 * @param input - Raw people, events, places, kinship, sources, site configuration, and `mode`.
 * @returns {@link CompileArchiveResult} containing the compiled `bundle`, `reviewFlags`, and stats.
 */
export function compileArchive(input: CompileArchiveInput): CompileArchiveResult {
  return compileArchiveInternal(input);
}

/**
 * Compiles both `'private'` and `'public'` bundles from one raw base input without mutating inputs.
 *
 * @remarks
 * Shares pre-sorted timed events, citation cleanings, living-status resolution, and
 * deceased-only residence spans between both outputs while enforcing fail-closed `'public'`
 * living-person redaction on `publicResult`.
 * Privacy state: accepts raw, unfiltered inputs and returns separate `'private'` and `'public'`
 * pre-filtered bundles.
 *
 * @param baseInput - Archive compilation input excluding `mode`.
 * @returns Object containing both `privateResult` and `publicResult`.
 */
export function compileArchiveDual(baseInput: Omit<CompileArchiveInput, 'mode'>): {
  privateResult: CompileArchiveResult;
  publicResult: CompileArchiveResult;
} {
  if (hasPreparedBaseBlockers(baseInput)) {
    return {
      privateResult: compileArchiveInternal({ ...baseInput, mode: 'private' }),
      publicResult: compileArchiveInternal({ ...baseInput, mode: 'public' }),
    };
  }

  const generatedAt = baseInput.generatedAt ?? new Date().toISOString();
  const { effectiveReferenceYear, privacy } = resolveEffectivePrivacy(
    baseInput.siteConfig,
    generatedAt,
    baseInput.referenceYear
  );
  const stage1 = preparePeopleStage1(baseInput.people, baseInput.siteConfig, privacy, effectiveReferenceYear);
  const cachedPrepared = getCachedPreparedBaseArchive(baseInput.events, baseInput.places, baseInput.sources);
  const prepared =
    cachedPrepared ?? buildPreparedBaseArchiveFresh(baseInput.events, baseInput.places, baseInput.sources);

  let sharedSpansForPublic: DualSharedPreparedContext['sharedResidenceSpans'];
  const sharedBase = {
    prepared,
    preResolvedPeople: stage1.rawPeople,
    preResolvedBirthYears: stage1.birthYears,
    preResolvedDeathYears: stage1.deathYears,
  };
  const privateResult = compileArchiveInternal(
    { ...baseInput, generatedAt, mode: 'private' },
    {
      ...sharedBase,
      consumePreparedInPlace: false,
      onComputedPrivateSpans: (spans, canShare) => {
        if (canShare) {
          sharedSpansForPublic = spans;
        }
      },
    }
  );
  const publicResult = compileArchiveInternal(
    { ...baseInput, generatedAt, mode: 'public' },
    { ...sharedBase, consumePreparedInPlace: !cachedPrepared, sharedResidenceSpans: sharedSpansForPublic }
  );

  return { privateResult, publicResult };
}
