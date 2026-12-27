import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrExhibitionPlateCard,
  type BookIrFrontispiece,
  type BookIrIndexTarget,
  type BookIrLivingRelativeEntry,
  type BookIrMediaItem,
  type BookIrMigrationAtlas,
  type BookIrPedigreePlate,
  type BookIrPersonDossier,
  type BookIrPreface,
  type BookIrQuickFinder,
  type BookIrRecipeChapter,
  type BookIrVolume,
  type BookLedgerV2,
} from '@kinloom/core';
import { prepareBookRecipeChapter } from '../bookDataModel.js';
import { pluralize, toRomanUpper } from '../bookTypography.js';
import {
  buildModernFamilyQuickFinder,
  finalizeBookLedgerWithVolumes,
  formatRegisterRangeLabel,
  type PackableSection,
  packSectionsIntoBalancedVolumes,
} from '../ngsqSequencer.js';
import type { BookIrCompileContext } from './context.js';
import {
  areAdjacentSpouses,
  countDossierUniqueImages,
  DEFAULT_MAX_IMAGES_PER_VOLUME,
  DEFAULT_MAX_VOLUME_PAGES,
  DEFAULT_TARGET_VOLUME_PAGES,
  formatPersonRange,
  formatYearSpan,
  LINES_PER_PAGE_ESTIMATE,
} from './irHelpers.js';
import type { BookIrVisualsAndBackMatterResult } from './visualsAndBackMatter.js';

/**
 * Partitions chapters into print-safe volumes without EVER truncating or splitting
 * a single person's biography. Handles 0 people, 1 person, 5,000+ people, and
 * arbitrarily long single biographies cleanly.
 */
export function partitionChaptersIntoVolumes(params: {
  readonly chapters: readonly BookIrChapter[];
  readonly photoPlates: readonly BookIrMediaItem[];
  readonly galleryPlates: readonly BookIrExhibitionPlateCard[];
  readonly livingLedger?: readonly BookIrLivingRelativeEntry[] | undefined;
  readonly recipeChapter?: BookIrRecipeChapter | undefined;
  readonly baseTitle: string;
  readonly targetPagesPerVolume: number;
  readonly maxPagesPerVolume: number;
  readonly spousePairs?: ReadonlySet<string> | undefined;
  readonly selectVolumeFrontispiece?: (
    volumePeopleIds: ReadonlySet<string>
  ) => BookIrFrontispiece | undefined;
  readonly buildVolumeVisuals: (
    volumePeopleIds: ReadonlySet<string>,
    isFinalVolume: boolean
  ) => {
    readonly timelineSvgByTrim: Readonly<Record<string, string>>;
    readonly pedigreePlatesByTrim: Readonly<Record<string, readonly BookIrPedigreePlate[]>>;
    readonly migrationAtlasByTrim: Readonly<Record<string, BookIrMigrationAtlas>>;
    readonly indexEntries: readonly BookIrIndexTarget[];
  };
}): readonly BookIrVolume[] {
  const {
    chapters,
    photoPlates,
    galleryPlates,
    livingLedger,
    recipeChapter,
    baseTitle,
    targetPagesPerVolume,
    maxPagesPerVolume,
    spousePairs,
    selectVolumeFrontispiece,
    buildVolumeVisuals,
  } = params;

  interface MutableBucket {
    chapters: BookIrChapter[];
    estimatedLines: number;
  }

  const frontAndBackMatterLines = 18 * LINES_PER_PAGE_ESTIMATE;
  const maxContentLines = Math.max(
    LINES_PER_PAGE_ESTIMATE * 20,
    maxPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
  );
  const targetContentLines = Math.min(
    maxContentLines,
    Math.max(
      LINES_PER_PAGE_ESTIMATE * 16,
      targetPagesPerVolume * LINES_PER_PAGE_ESTIMATE - frontAndBackMatterLines
    )
  );

  const buckets: MutableBucket[] = [];
  let current: MutableBucket = { chapters: [], estimatedLines: 0 };

  for (const chapter of chapters) {
    const chapterHeaderLines = 24;
    let slicePeople: BookIrPersonDossier[] = [];
    let sliceLines = chapterHeaderLines;
    let partIndex = 0;

    const flushSlice = (finalForChapter: boolean): void => {
      if (slicePeople.length === 0) {
        return;
      }
      partIndex += 1;
      const suffix = !finalForChapter || partIndex > 1 ? ` (Part ${partIndex})` : '';
      const chNum = current.chapters.length + 1;
      current.chapters.push({
        id: partIndex === 1 && finalForChapter ? chapter.id : `${chapter.id}-pt${partIndex}`,
        number: chNum,
        romanNumeral: toRomanUpper(chNum),
        title: `${chapter.title}${suffix}`,
        subtitle: chapter.subtitle,
        yearSpan: formatYearSpan(slicePeople),
        people: slicePeople,
      });
      current.estimatedLines += sliceLines;
      slicePeople = [];
      sliceLines = chapterHeaderLines;
    };

    for (const person of chapter.people) {
      const wouldExceed =
        (current.estimatedLines + sliceLines + person.estimatedLines > maxContentLines ||
          (current.estimatedLines + sliceLines >= targetContentLines && slicePeople.length > 0)) &&
        (current.chapters.length > 0 || slicePeople.length > 0);

      if (wouldExceed) {
        const prevPerson = slicePeople[slicePeople.length - 1];
        const splitsAdjacentSpouses =
          prevPerson !== undefined && areAdjacentSpouses(prevPerson, person, spousePairs);

        if (splitsAdjacentSpouses && prevPerson) {
          const curWithBoth = current.estimatedLines + sliceLines + person.estimatedLines;
          const curWithoutPrev = current.estimatedLines + sliceLines - prevPerson.estimatedLines;
          const prevBeforePrev = slicePeople.length >= 2 ? slicePeople[slicePeople.length - 2] : undefined;
          const movingPrevBreaksEarlierCouple =
            prevBeforePrev !== undefined && areAdjacentSpouses(prevBeforePrev, prevPerson, spousePairs);
          const canKeepBothInCurrent = curWithBoth <= maxContentLines;
          const canMovePrevToNext =
            !movingPrevBreaksEarlierCouple &&
            (current.chapters.length > 0 || slicePeople.length > 1) &&
            chapterHeaderLines + prevPerson.estimatedLines + person.estimatedLines <= maxContentLines;

          if (canKeepBothInCurrent || canMovePrevToNext) {
            const preferMovePrevToNext =
              canMovePrevToNext &&
              (!canKeepBothInCurrent ||
                (slicePeople.length === 1 && current.chapters.length > 0) ||
                Math.abs(curWithoutPrev - targetContentLines) < Math.abs(curWithBoth - targetContentLines));

            if (preferMovePrevToNext) {
              slicePeople.pop();
              sliceLines -= prevPerson.estimatedLines;
              flushSlice(false);
              buckets.push(current);
              current = { chapters: [], estimatedLines: 0 };
              slicePeople.push(prevPerson);
              sliceLines += prevPerson.estimatedLines;
            }
          } else {
            flushSlice(false);
            buckets.push(current);
            current = { chapters: [], estimatedLines: 0 };
          }
        } else {
          flushSlice(false);
          buckets.push(current);
          current = { chapters: [], estimatedLines: 0 };
        }
      }

      slicePeople.push(person);
      sliceLines += person.estimatedLines;
    }
    flushSlice(true);
  }

  if (current.chapters.length > 0 || buckets.length === 0) {
    buckets.push(current);
  }

  const totalVolumes = buckets.length;
  const platesPerVolume =
    totalVolumes > 0 ? Math.ceil(photoPlates.length / totalVolumes) : photoPlates.length;
  const galleryPerVolume =
    totalVolumes > 0 ? Math.ceil(galleryPlates.length / totalVolumes) : galleryPlates.length;

  return buckets.map((bucket, idx) => {
    const volumeNumber = idx + 1;
    // Renumber dossiers 1..N inside each volume so volume-scoped references stay sequential
    let volDossierCounter = 0;
    const renumberedChapters: BookIrChapter[] = bucket.chapters.map((ch, cIdx) => ({
      ...ch,
      number: cIdx + 1,
      romanNumeral: toRomanUpper(cIdx + 1),
      people: ch.people.map((p) => {
        volDossierCounter += 1;
        return {
          ...p,
          dossierNumber: volDossierCounter,
        };
      }),
    }));

    const allPeople = renumberedChapters.flatMap((ch) => ch.people);
    const volumePeopleIds = new Set(allPeople.map((p) => p.id));
    const volumePlates = photoPlates.slice(idx * platesPerVolume, (idx + 1) * platesPerVolume);
    const volumeGallery = galleryPlates.slice(idx * galleryPerVolume, (idx + 1) * galleryPerVolume);
    const plateLines = volumeGallery.length * 16;
    const estimatedPages = Math.max(
      24,
      Math.ceil((bucket.estimatedLines + frontAndBackMatterLines + plateLines) / LINES_PER_PAGE_ESTIMATE)
    );
    const volumeTitle =
      totalVolumes === 1
        ? baseTitle
        : `${baseTitle} — Volume ${toRomanUpper(volumeNumber)} of ${toRomanUpper(totalVolumes)}`;

    const isFinalVol = volumeNumber === totalVolumes;
    const visuals = buildVolumeVisuals(volumePeopleIds, isFinalVol);
    const volumeFrontispiece = selectVolumeFrontispiece?.(volumePeopleIds);

    return {
      volumeNumber,
      totalVolumes,
      volumeTitle,
      yearSpan: formatYearSpan(allPeople),
      personRangeLabel: formatPersonRange(allPeople),
      chapters: renumberedChapters,
      ...(volumeFrontispiece ? { frontispiece: volumeFrontispiece } : {}),
      photoPlates: volumePlates,
      galleryPlates: volumeGallery,
      timelineSvgByTrim: visuals.timelineSvgByTrim,
      pedigreePlatesByTrim: visuals.pedigreePlatesByTrim,
      migrationAtlasByTrim: visuals.migrationAtlasByTrim,
      ...(isFinalVol && livingLedger && livingLedger.length > 0 ? { livingLedger } : {}),
      ...(isFinalVol && recipeChapter && recipeChapter.totalRecipes > 0 ? { recipeChapter } : {}),
      indexEntries: visuals.indexEntries,
      estimatedPages,
      personCount: allPeople.length,
    };
  });
}

export function assembleBookIrVolumesAndResult(
  ctx: BookIrCompileContext,
  chapters: readonly BookIrChapter[],
  clusterIdByPersonId: ReadonlyMap<string, string>,
  backMatter: BookIrVisualsAndBackMatterResult
): BookIntermediateRepresentation {
  const {
    siteConfig,
    opts,
    edition,
    digitalArchive,
    generatedAt,
    editionYear,
    compiledDateLabel,
    prepared: {
      redacted,
      familyName,
      title,
      subtitle,
      scopedPeople,
      livingScopedPeople,
      scopedPersonIds,
      personById,
      scopedEvents,
      scopedMedia,
    },
    contentHash,
    totalGenerations,
    parentsOf,
    spousesOf,
    spousePairs,
    childrenOf,
    sequencingStrategy,
    numberingSystem,
    ngsqResult,
    gazetteerPlaces,
    frontispiece,
    selectVolumeFrontispiece,
    allPhotoPlatesBackwardCompat,
  } = ctx;

  const {
    galleryPlates,
    endnotes,
    validSourceCount,
    spanEarliest,
    latestYear,
    livingLedger,
    buildVisualsForScope,
    fullScopeVisuals,
    overview,
    preface,
    gazetteer,
  } = backMatter;

  const recipeChapter =
    opts.includeRecipesChapter !== false && opts.recipes && opts.recipes.length > 0
      ? prepareBookRecipeChapter({
          recipes: opts.recipes,
          bundle: ctx.bundle,
          privacyPeople: opts.recipePrivacyPeople ?? ctx.rawFullPeople,
          siteConfig,
          referenceYear: ctx.referenceYear,
          groupBy: opts.recipeGrouping,
        })
      : undefined;

  const targetVolPages =
    opts.targetPagesPerVolume ?? siteConfig.book?.volumes?.targetPagesPortrait ?? DEFAULT_TARGET_VOLUME_PAGES;
  const maxVolPages =
    opts.maxPagesPerVolume ?? siteConfig.book?.volumes?.maxPagesPortrait ?? DEFAULT_MAX_VOLUME_PAGES;
  const minTailVolPages = opts.minContinuationPages ?? siteConfig.book?.volumes?.minContinuationPages;

  let volumes: readonly BookIrVolume[];
  let compiledLedger: BookLedgerV2 | undefined;
  let quickFinder: BookIrQuickFinder | undefined;

  if (ngsqResult) {
    interface PackableDossierEntry {
      readonly id: string;
      readonly clusterId: string;
      readonly estimatedLines: number;
      readonly imageCount: number;
      readonly dossier: BookIrPersonDossier;
    }

    const packableSections: PackableSection<PackableDossierEntry>[] = chapters.map((ch) => ({
      id: ch.id,
      title: ch.title,
      subtitle: ch.subtitle ?? 'Biographical dossiers and archival records',
      sectionKind: ch.sectionKind && ch.sectionKind !== 'legacy' ? ch.sectionKind : ('descendant' as const),
      trackPrefix: ch.trackPrefix ?? '',
      entries: ch.people.map((d) => ({
        id: d.id,
        clusterId: clusterIdByPersonId.get(d.id) ?? `single:${d.id}`,
        estimatedLines: d.estimatedLines,
        imageCount: countDossierUniqueImages(d),
        dossier: d,
      })),
      ...(ch.errataEntries ? { errataEntries: ch.errataEntries } : {}),
    }));

    const finalVolumeExtraBackMatterLines = Math.ceil(
      gazetteer.length * 3.5 + endnotes.length * 0.8 + (livingLedger?.length ?? 0) * 0.8
    );

    const packed = packSectionsIntoBalancedVolumes({
      sections: packableSections,
      targetPagesPerVolume: targetVolPages,
      maxPagesPerVolume: maxVolPages,
      minTailPages: minTailVolPages,
      startingVolumeNumber: ngsqResult.nextVolumeNumberStart,
      maxImagesPerVolume: DEFAULT_MAX_IMAGES_PER_VOLUME,
      finalVolumeExtraBackMatterLines,
    });

    compiledLedger = finalizeBookLedgerWithVolumes({
      sequencing: ngsqResult,
      packedVolumes: packed,
    });

    const volumeByPersonId = new Map<string, number>();
    for (const [pid, entry] of Object.entries(compiledLedger.people)) {
      const firstApp = entry.appearances[0];
      if (firstApp) {
        volumeByPersonId.set(pid, firstApp.volumeNumber);
      }
    }

    const quickFinderFocalId =
      opts.modernQuickFinderPersonId ??
      siteConfig.book?.modernQuickFinderPersonId ??
      ngsqResult.focalAnchor?.primaryId;
    if (!ngsqResult.isContinuation && quickFinderFocalId) {
      quickFinder =
        buildModernFamilyQuickFinder({
          focalPersonId: quickFinderFocalId,
          partnerPersonId:
            quickFinderFocalId === ngsqResult.focalAnchor?.primaryId
              ? ngsqResult.focalAnchor.partnerId
              : undefined,
          peopleById: personById,
          parentsOf,
          spousesOf,
          childrenOf,
          registerByPersonId: ngsqResult.registerByPersonId,
          listedUnderByPersonId: ngsqResult.listedUnderByPersonId,
          volumeByPersonId,
          edition,
        }) ?? undefined;
    }

    const totalSetVolumes = ngsqResult.isContinuation ? compiledLedger.frozenVolumes.length : packed.length;
    const platesPerVol =
      packed.length > 0 ? Math.ceil(allPhotoPlatesBackwardCompat.length / packed.length) : 0;
    const galleryPerVol = packed.length > 0 ? Math.ceil(galleryPlates.length / packed.length) : 0;

    volumes = packed.map((vol, idx) => {
      let volDossierCounter = 0;
      const volChapters: BookIrChapter[] = vol.sections.map((slice, cIdx) => {
        const numberedPeople = slice.entries.map((entry) => {
          volDossierCounter += 1;
          return {
            ...entry.dossier,
            dossierNumber: volDossierCounter,
          };
        });
        const regRange = formatRegisterRangeLabel(numberedPeople.map((p) => p.registerNumber));
        return {
          id: slice.id,
          number: cIdx + 1,
          romanNumeral: toRomanUpper(cIdx + 1),
          title: slice.title,
          subtitle: slice.subtitle,
          yearSpan: formatYearSpan(numberedPeople),
          sectionKind: slice.sectionKind,
          trackPrefix: slice.trackPrefix,
          ...(regRange ? { registerRangeLabel: regRange } : {}),
          ...(slice.errataEntries ? { errataEntries: slice.errataEntries } : {}),
          people: numberedPeople,
        };
      });

      const allPeople = volChapters.flatMap((ch) => ch.people);
      const volPeopleIds = new Set(allPeople.map((p) => p.id));
      const volPlates = allPhotoPlatesBackwardCompat.slice(idx * platesPerVol, (idx + 1) * platesPerVol);
      const volGallery = galleryPlates.slice(idx * galleryPerVol, (idx + 1) * galleryPerVol);
      const isFinalVol = idx === packed.length - 1;
      const visuals =
        volPeopleIds.size === scopedPersonIds.size && isFinalVol && !ngsqResult.isContinuation
          ? fullScopeVisuals
          : buildVisualsForScope(volPeopleIds, false);
      const volRegRange = formatRegisterRangeLabel(allPeople.map((p) => p.registerNumber));
      const volumeTitle = ngsqResult.isContinuation
        ? `${title} — Volume ${toRomanUpper(vol.volumeNumber)} (${editionYear} Continuation)`
        : totalSetVolumes === 1
          ? title
          : `${title} — Volume ${toRomanUpper(vol.volumeNumber)} of ${toRomanUpper(totalSetVolumes)}`;

      const volFrontispiece = selectVolumeFrontispiece(volPeopleIds);
      return {
        volumeNumber: vol.volumeNumber,
        totalVolumes: totalSetVolumes,
        volumeTitle,
        yearSpan: formatYearSpan(allPeople),
        personRangeLabel: formatPersonRange(allPeople),
        ...(volRegRange ? { registerRangeLabel: volRegRange } : {}),
        ...(vol.volumeNumber === 1 && quickFinder ? { quickFinder } : {}),
        ...(volFrontispiece ? { frontispiece: volFrontispiece } : {}),
        ...(ngsqResult.isContinuation
          ? {
              isContinuationVolume: true,
              continuationFromYear: ngsqResult.continuationFromYear,
            }
          : {}),
        chapters: volChapters,
        photoPlates: volPlates,
        galleryPlates: volGallery,
        timelineSvgByTrim: visuals.timelineSvgByTrim,
        pedigreePlatesByTrim: visuals.pedigreePlatesByTrim,
        migrationAtlasByTrim: visuals.migrationAtlasByTrim,
        ...(isFinalVol && recipeChapter && recipeChapter.totalRecipes > 0 ? { recipeChapter } : {}),
        indexEntries: visuals.indexEntries,
        estimatedPages: vol.estimatedPages,
        personCount: allPeople.length,
      };
    });
  } else {
    volumes = partitionChaptersIntoVolumes({
      chapters,
      photoPlates: allPhotoPlatesBackwardCompat,
      galleryPlates,
      livingLedger,
      recipeChapter,
      baseTitle: title,
      targetPagesPerVolume: targetVolPages,
      maxPagesPerVolume: maxVolPages,
      spousePairs,
      selectVolumeFrontispiece,
      buildVolumeVisuals: (volIds, isFinalVol) =>
        volIds.size === scopedPersonIds.size && isFinalVol
          ? fullScopeVisuals
          : buildVisualsForScope(volIds, isFinalVol),
    });
  }

  const finalPreface: BookIrPreface =
    volumes.length > 1 && endnotes.length > 0
      ? {
          ...preface,
          conventionsBody: `Dates are standardized in genealogical day–month–year order (for example, 25 February 1924), with approximate dates denoted by c. and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines with numbered citations. Numbered endnotes for all volumes appear in the Endnotes section at the back of Volume ${toRomanUpper(volumes.length)}.`,
        }
      : preface;

  const editorialSummary = `This hardcover archival monograph preserves ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage (${spanEarliest}–${latestYear}), uniting structured biographical dossiers, exhibition photographic plates, an archival migration atlas, and archival documentary provenance endnotes.`;

  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash,
    title,
    subtitle,
    familyName,
    dedication: redacted.dedication || opts.dedication,
    edition,
    ...(digitalArchive ? { digitalArchive } : {}),
    sequencingStrategy,
    numberingSystem,
    ...(quickFinder ? { quickFinder } : {}),
    ...(compiledLedger ? { ledger: compiledLedger } : {}),
    editionLabel:
      edition === 'public' ? 'Public Archival Edition (Living Redacted)' : 'Private Family Edition',
    editionYear,
    compiledDateLabel,
    archiveYearSpan: {
      earliestYear: spanEarliest,
      latestYear,
    },
    totalGenerations,
    editorialSummary,
    generatedAt,
    privacyNotice: redacted.colophonNotice,
    stats: {
      includedPeople: scopedPeople.length,
      includedLivingPeople: livingScopedPeople.length,
      excludedLivingPeople: redacted.excludedLivingPeopleCount,
      includedEvents: scopedEvents.length,
      includedPlaces: gazetteerPlaces.length,
      includedSources: validSourceCount,
      includedMedia: scopedMedia.length,
      excludedLivingMedia: redacted.excludedLivingMediaCount,
      ...(recipeChapter ? { includedRecipes: recipeChapter.totalRecipes } : {}),
    },
    frontispiece,
    preface: finalPreface,
    overview,
    pedigreePlatesByTrim: fullScopeVisuals.pedigreePlatesByTrim,
    migrationAtlasByTrim: fullScopeVisuals.migrationAtlasByTrim,
    ...(livingLedger ? { livingLedger } : {}),
    ...(recipeChapter ? { recipeChapter } : {}),
    indexEntries: fullScopeVisuals.indexEntries,
    volumes,
    gazetteer,
    endnotes,
  };
}
