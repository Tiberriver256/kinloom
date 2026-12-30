import { clonePronunciationLexiconFast } from './compile/snapshot.js';
import { markTrustedArchiveBundle } from './fastCompare.js';
import { applyPatchMutation } from './patch/entityMutators.js';
import {
  attachBundleIndexMemo,
  type BundlePatchMutation,
  createPatchWorkingState,
  type PatchCompiledBundleOptions,
} from './patch/patchState.js';
import {
  reconcileAffectedMedia,
  reconcileNewlyLivingEntities,
  reconcilePersonAndEventDerivedStats,
  reconcilePlaceAncestorsAndSpans,
  reconcileResidenceSpans,
} from './patch/reconcilers.js';
import type { KinloomSiteConfig } from './schemas/config.js';
import type { ArchiveBundle, BuildMode } from './schemas/entities.js';

export type { BundlePatchMutation, PatchCompiledBundleOptions } from './patch/patchState.js';

/**
 * Incrementally patches a compiled {@link ArchiveBundle} in O(affected people) time.
 *
 * @remarks
 * Pure function that never mutates `previousBundle`. Re-evaluates living-person privacy,
 * affected media, place ancestors, derived person stats, and residence spans for touched
 * entities before returning the updated bundle. When patching an already-redacted `'public'`
 * bundle, pass `options.livingNames` from raw storage (or rebuild with {@link compileArchive})
 * so newly created or updated narratives, sources, and events can scrub pre-existing living
 * names whose `full_name` in `previousBundle.people` is already `'Living'`.
 *
 * @param previousBundle - Existing compiled archive bundle.
 * @param mutations - Ordered list of entity create, update, or delete mutations.
 * @param siteConfig - Active {@link KinloomSiteConfig} supplying privacy and branch rules.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional `generatedAt`, `referenceYear`, `legacyContainerSourceIds`, and `livingNames` overrides.
 * @returns New compiled {@link ArchiveBundle} reflecting all mutations.
 */
export function patchCompiledBundle(
  previousBundle: ArchiveBundle,
  mutations: readonly BundlePatchMutation[],
  siteConfig: KinloomSiteConfig,
  mode: BuildMode,
  options?: PatchCompiledBundleOptions
): ArchiveBundle {
  let maxRevisionId = previousBundle.meta.max_revision_id;
  for (const m of mutations) {
    if (m.revision_id !== undefined) {
      maxRevisionId = maxRevisionId === undefined ? m.revision_id : Math.max(maxRevisionId, m.revision_id);
    }
  }

  const pronunciationLexicon =
    siteConfig.pronunciations && Object.keys(siteConfig.pronunciations).length > 0
      ? siteConfig.pronunciations
      : previousBundle.pronunciations && Object.keys(previousBundle.pronunciations).length > 0
        ? previousBundle.pronunciations
        : undefined;

  if (mutations.length === 0) {
    const unchanged: ArchiveBundle = {
      ...previousBundle,
      meta: {
        ...previousBundle.meta,
        build_mode: mode,
        generated_at: options?.generatedAt ?? previousBundle.meta.generated_at,
        ...(maxRevisionId !== undefined ? { max_revision_id: maxRevisionId } : {}),
      },
      ...(pronunciationLexicon
        ? { pronunciations: clonePronunciationLexiconFast(pronunciationLexicon) }
        : {}),
    };
    markTrustedArchiveBundle(unchanged);
    return unchanged;
  }

  const state = createPatchWorkingState(previousBundle, siteConfig, mode, options);

  // Pre-scan whether any media mutation exists in the batch so person/event updates know if media changed!
  for (const m of mutations) {
    if (m.entity_type === 'media') {
      state.mediaMutated = true;
      break;
    }
  }

  for (const m of mutations) {
    applyPatchMutation(state, m);
  }

  state.finalizeCollections();

  reconcileNewlyLivingEntities(state);
  reconcileAffectedMedia(state);
  reconcilePlaceAncestorsAndSpans(state);
  reconcilePersonAndEventDerivedStats(state);
  reconcileResidenceSpans(state);

  const livingRedactedCount = state.getLivingRedactedCount();
  const sortedUncitedKeys = state.hasUncitedChanges()
    ? [...state.getUncitedKeys()].toSorted()
    : previousBundle.meta.uncited_entity_keys;

  const collections = state.getFinalCollections();
  const patched: ArchiveBundle = {
    meta: {
      ...(previousBundle.meta.version ? { version: previousBundle.meta.version } : {}),
      build_mode: mode,
      generated_at: options?.generatedAt ?? previousBundle.meta.generated_at,
      ...(maxRevisionId !== undefined ? { max_revision_id: maxRevisionId } : {}),
      ...(sortedUncitedKeys && sortedUncitedKeys.length > 0
        ? { uncited_entity_keys: sortedUncitedKeys }
        : {}),
      counts: {
        people: collections.people.length,
        living_redacted: livingRedactedCount,
        events: collections.events.length,
        residence_spans: state.residenceSpans.length,
        places: collections.places.length,
        sources: collections.sources.length,
        media: collections.media.length,
        ...(collections.narratives !== undefined ? { narratives: collections.narratives.length } : {}),
      },
    },
    media: collections.media,
    people: collections.people,
    events: collections.events,
    residence_spans: state.residenceSpans,
    places: collections.places,
    place_ancestors: state.placeAncestors,
    kinship: collections.kinship,
    sources: collections.sources,
    ...(collections.narratives !== undefined ? { narratives: collections.narratives } : {}),
    ...(pronunciationLexicon ? { pronunciations: clonePronunciationLexiconFast(pronunciationLexicon) } : {}),
  };

  attachBundleIndexMemo(patched, state.buildDerivedMemo());
  markTrustedArchiveBundle(patched);
  return patched;
}
