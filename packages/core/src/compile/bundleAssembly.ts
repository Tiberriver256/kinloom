import { markTrustedArchiveBundle } from '../fastCompare.js';
import { type CompiledPrivacyContext, getInternalPrivacyFastMatchers } from '../privacy/context.js';
import { tryScrubAsciiWithPrefilterObj } from '../privacy/prefilter.js';
import { filterNarrativesForPrivacy, scrubLivingNames } from '../privacy.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  BuildMode,
  KinshipEdge,
  MediaItem,
  Narrative,
  Person,
  Place,
  Pronunciation,
  ResidenceSpan,
  SourceRecord,
} from '../schemas/entities.js';
import { collectUncitedEntityKeys } from './enrichment.js';
import { clonePronunciationLexiconFast } from './snapshot.js';
import type { CompileArchiveResult } from './types.js';

export interface AssembleArchiveBundleInput {
  readonly mode: BuildMode;
  readonly generatedAt: string;
  readonly version?: string | undefined;
  readonly maxRevisionId?: number | undefined;
  readonly compiledPeople: Person[];
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly sortedEvents: ArchiveEvent[];
  readonly residenceSpans: ResidenceSpan[];
  readonly places: Place[];
  readonly placeAncestors: Record<string, string[]>;
  readonly kinship: KinshipEdge[];
  readonly uniqueSources: SourceRecord[];
  readonly finalMedia: MediaItem[];
  readonly rawNarratives?: readonly Narrative[] | undefined;
  readonly pronunciationLexicon?: Readonly<Record<string, Pronunciation>> | undefined;
  readonly privacyContext: CompiledPrivacyContext;
  readonly reviewFlags: string[];
  readonly enrichedHouseholdCount: number;
}

export function assembleArchiveBundle(params: AssembleArchiveBundleInput): CompileArchiveResult {
  const {
    mode,
    generatedAt,
    version,
    maxRevisionId,
    compiledPeople,
    peopleById,
    sortedEvents,
    residenceSpans,
    places,
    placeAncestors,
    kinship,
    uniqueSources,
    finalMedia,
    rawNarratives,
    pronunciationLexicon,
    privacyContext,
    reviewFlags,
    enrichedHouseholdCount,
  } = params;

  const { livingIds } = privacyContext;
  const fastMatchers = mode === 'public' ? getInternalPrivacyFastMatchers(privacyContext) : undefined;

  const scrubUnlinked = (text: string): string => {
    if (!text) {
      return text;
    }
    if (fastMatchers) {
      if (!fastMatchers.hasUnlinkedNames) {
        return text;
      }
      if (fastMatchers.unlinkedPrefilter) {
        const fast = tryScrubAsciiWithPrefilterObj(fastMatchers.unlinkedPrefilter, text, 'Living');
        if (fast !== null) {
          return fast;
        }
      }
      const pat = fastMatchers.getUnlinkedEventTextPattern();
      return pat ? scrubLivingNames(text, pat) : text;
    }
    const pat = privacyContext.unlinkedEventTextPattern;
    return pat ? scrubLivingNames(text, pat) : text;
  };

  const shouldScrubUnlinked = fastMatchers
    ? fastMatchers.hasUnlinkedNames
    : privacyContext.unlinkedEventTextPattern !== null;

  if (shouldScrubUnlinked) {
    for (const pl of places) {
      if (pl.summary) {
        pl.summary = scrubUnlinked(pl.summary);
      }
      if (pl.photo_caption) {
        pl.photo_caption = scrubUnlinked(pl.photo_caption);
      }
    }
    for (const item of finalMedia) {
      if (item.caption) {
        item.caption = scrubUnlinked(item.caption);
      }
      if (item.provenance) {
        item.provenance = scrubUnlinked(item.provenance);
      }
      if (item.transcription) {
        item.transcription = scrubUnlinked(item.transcription);
      }
      if (item.translation) {
        item.translation = scrubUnlinked(item.translation);
      }
      if (item.callouts) {
        for (const callout of item.callouts) {
          callout.label = scrubUnlinked(callout.label);
          if (callout.note) {
            callout.note = scrubUnlinked(callout.note);
          }
        }
      }
    }
  }

  const narratives =
    rawNarratives === undefined
      ? undefined
      : rawNarratives.length === 0
        ? []
        : filterNarrativesForPrivacy(rawNarratives, livingIds, privacyContext.livingPattern, mode, {
            cloneInputs: true,
            unlinkedLivingPattern: privacyContext.unlinkedEventTextPattern,
          });

  if (narratives) {
    for (const n of narratives) {
      if (n.subject_person_id && !peopleById.has(n.subject_person_id)) {
        reviewFlags.push(`[${n.id}] references unknown subject_person_id '${n.subject_person_id}'.`);
      }
    }
  }

  const uncitedKeys = collectUncitedEntityKeys({
    people: compiledPeople,
    events: sortedEvents,
    places,
    sources: uniqueSources,
    media: finalMedia,
    narratives,
  });

  const bundle: ArchiveBundle = {
    meta: {
      ...(version ? { version } : {}),
      build_mode: mode,
      generated_at: generatedAt,
      ...(maxRevisionId !== undefined ? { max_revision_id: maxRevisionId } : {}),
      ...(uncitedKeys.length > 0 ? { uncited_entity_keys: uncitedKeys } : {}),
      counts: {
        people: compiledPeople.length,
        living_redacted: livingIds.size,
        events: sortedEvents.length,
        residence_spans: residenceSpans.length,
        places: places.length,
        sources: uniqueSources.length,
        media: finalMedia.length,
        ...(narratives !== undefined ? { narratives: narratives.length } : {}),
      },
    },
    media: finalMedia,
    people: compiledPeople,
    events: sortedEvents,
    residence_spans: residenceSpans,
    places,
    place_ancestors: placeAncestors,
    kinship,
    sources: uniqueSources,
    ...(narratives !== undefined ? { narratives } : {}),
    ...(pronunciationLexicon && Object.keys(pronunciationLexicon).length > 0
      ? { pronunciations: clonePronunciationLexiconFast(pronunciationLexicon) }
      : {}),
  };

  markTrustedArchiveBundle(bundle);

  return {
    bundle,
    reviewFlags,
    enrichedHouseholdCount,
    ...(mode === 'public' ? { privacyContext } : {}),
  };
}
