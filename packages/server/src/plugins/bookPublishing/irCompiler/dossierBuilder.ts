import {
  type BookIrChapter,
  type BookIrPersonDossier,
  formatDeceasedLifespan,
  type Person,
} from '@kinloom/core';
import {
  comparePeopleChronologically,
  extractEdtfYear,
  groupScopedPeopleIntoChapters,
  selectPersonNarratives,
} from '../bookDataModel.js';
import { cleanPersonDisplayName } from '../bookArchivalText.js';
import { buildPersonIndexName } from '../bookPersonFormatting.js';
import {
  formatArchivalDate,
  toRomanLower,
  toRomanUpper,
  typographize,
} from '../bookTypography.js';
import { formatRegisterRangeLabel, type NgsqSequencedEntry } from '../ngsqSequencer.js';
import type { BookIrCompileContext } from './context.js';
import {
  buildDossierKinshipAndSiblings,
  buildDossierPlatesAndIndexMentions,
  buildDossierStubContext,
} from './dossierEnrichment.js';
import {
  compileDossierChronologicalEvents,
  compileDossierNarrativesAndExhibits,
  extractDossierPortraitAndVitals,
} from './dossierEventsAndExhibits.js';
import { estimateDossierLines, formatYearSpan } from './irHelpers.js';

interface EffectiveChapterGroup {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sectionKind?: BookIrChapter['sectionKind'] | undefined;
  readonly trackPrefix?: string | undefined;
  readonly errataEntries?: BookIrChapter['errataEntries'] | undefined;
  readonly entries: readonly (
    | { readonly kind: 'legacy'; readonly person: Person }
    | { readonly kind: 'ngsq'; readonly entry: NgsqSequencedEntry }
  )[];
}

export function buildCompactLivingUnitDossier(
  ctx: BookIrCompileContext,
  entry: NgsqSequencedEntry
): BookIrPersonDossier {
  const {
    prepared: { scopedSortYears },
    parentsOf,
    spousesOf,
    childrenOf,
    hasHomonym,
    buildMinimalKinLink,
    recordPersonIndexMention,
    counters,
  } = ctx;

  const person = entry.person;
  const cleanName = cleanPersonDisplayName(person.full_name);
  const birthYear =
    typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
      ? person.birth_year
      : extractEdtfYear(person.birth_edtf);
  const lifespan = birthYear !== null ? `b. ${birthYear}` : 'Living';
  const genNum = entry.generation;
  const genRoman = genNum > 0 ? toRomanUpper(genNum) : undefined;
  const lpParents = parentsOf.get(person.id) ?? [];
  const lpSpouses = spousesOf.get(person.id) ?? [];
  const lpChildren = (childrenOf.get(person.id) ?? []).toSorted((a, b) =>
    comparePeopleChronologically(a, b, scopedSortYears)
  );
  const idxName = buildPersonIndexName(person, lifespan, hasHomonym(person));
  recordPersonIndexMention(idxName, person.id, true);
  return {
    id: person.id,
    dossierNumber: counters.globalDossierNum,
    registerNumber: entry.registerNumber,
    entryKind: 'living_minimal',
    isInlinePartner: entry.isInlinePartner,
    ...(entry.partnerOfPersonId ? { partnerOfPersonId: entry.partnerOfPersonId } : {}),
    ...(entry.continuationCitation ? { continuationCitation: entry.continuationCitation } : {}),
    ...(entry.continuationCategory ? { continuationCategory: entry.continuationCategory } : {}),
    generationNumber: genNum,
    ...(genRoman ? { generationRoman: genRoman } : {}),
    displayName: cleanName,
    sortName: cleanName,
    indexName: idxName,
    lifespan,
    birthYear,
    deathYear: null,
    parentNames: lpParents.map((p) => cleanPersonDisplayName(p.full_name)),
    spouseNames: lpSpouses.map((s) => cleanPersonDisplayName(s.full_name)),
    childNames: lpChildren.map((c) => cleanPersonDisplayName(c.full_name)),
    kinship: {
      parents: lpParents.map((p) => buildMinimalKinLink(p)),
      spouses: lpSpouses.map((s) => buildMinimalKinLink(s, { marriageDateLabel: undefined })),
      children: lpChildren.map((c, ci) => buildMinimalKinLink(c, { numeral: `${toRomanLower(ci + 1)}.` })),
    },
    biographyParagraphs: [],
    events: [],
    media: [],
    citationIndices: [],
    estimatedLines: 8,
  };
}

export interface BookIrChaptersBuildResult {
  readonly chapters: readonly BookIrChapter[];
  readonly clusterIdByPersonId: ReadonlyMap<string, string>;
}

export function buildBookIrChapters(ctx: BookIrCompileContext): BookIrChaptersBuildResult {
  const {
    siteConfig,
    prepared: { familyName, scopedPeople, scopedMedia },
    generationalModel,
    registerSource,
    eventsByPersonId,
    primaryMediaByPersonId,
    allLinkedMediaByPersonId,
    dedicatedNarrativesByPersonId,
    sharedNarrativesByPersonId,
    ngsqResult,
    marriedAliasSyncPairs,
    rawIndexAccum,
    counters,
    registerBackwardCompatPhotoPlate,
  } = ctx;

  const chapterGroups: readonly EffectiveChapterGroup[] = ngsqResult
    ? ngsqResult.sections.map((sec) => ({
        id: sec.id,
        title: sec.title,
        subtitle: sec.subtitle,
        sectionKind: sec.sectionKind,
        trackPrefix: sec.trackPrefix,
        errataEntries: sec.errataEntries,
        entries: sec.entries.map((entry) => ({ kind: 'ngsq' as const, entry })),
      }))
    : groupScopedPeopleIntoChapters(scopedPeople, siteConfig, {
        minimalConfigFallbackFamilyName: familyName,
        useBranchDescriptionFallback: true,
      }).map((g) => ({
        id: g.id,
        title: g.title,
        subtitle: g.subtitle,
        sectionKind: 'legacy' as const,
        entries: g.people.map((person) => ({ kind: 'legacy' as const, person })),
      }));

  const clusterIdByPersonId = new Map<string, string>();
  if (ngsqResult) {
    for (const sec of ngsqResult.sections) {
      for (const e of sec.entries) {
        clusterIdByPersonId.set(e.canonicalId, e.clusterId);
      }
    }
  }

  const chapters: BookIrChapter[] = chapterGroups.map((group, chIdx) => {
    const dossiers: BookIrPersonDossier[] = group.entries.map((wrapped) => {
      counters.globalDossierNum += 1;
      const ngsqEntry = wrapped.kind === 'ngsq' ? wrapped.entry : undefined;
      if (ngsqEntry?.entryKind === 'living_minimal') {
        return buildCompactLivingUnitDossier(ctx, ngsqEntry);
      }
      const person = wrapped.kind === 'ngsq' ? wrapped.entry.person : wrapped.person;
      const cleanName = cleanPersonDisplayName(person.full_name);
      const lifespan = formatDeceasedLifespan(person);
      const genNum = ngsqEntry
        ? ngsqEntry.generation
        : (generationalModel.displayGenerationByPersonId.get(person.id) ?? 1);
      const genRoman = genNum > 0 ? toRomanUpper(genNum) : undefined;
      const personEvents = eventsByPersonId.get(person.id) ?? [];
      const primaryPersonMedia = primaryMediaByPersonId.get(person.id) ?? [];
      const allLinkedPersonMedia = allLinkedMediaByPersonId.get(person.id) ?? [];

      for (const med of allLinkedPersonMedia) {
        registerBackwardCompatPhotoPlate(med, cleanName);
      }

      const dedicatedNars = dedicatedNarrativesByPersonId.get(person.id);
      const hasDedicatedNarratives = Boolean(dedicatedNars && dedicatedNars.length > 0);
      const personNarratives =
        dedicatedNars && dedicatedNars.length > 0
          ? dedicatedNars
          : (sharedNarrativesByPersonId.get(person.id) ?? selectPersonNarratives(person.id, []));

      const portraitAndVitals = extractDossierPortraitAndVitals(ctx, {
        person,
        cleanName,
        personEvents,
        primaryPersonMedia,
        allLinkedPersonMedia,
      });

      // Parse structured biography narratives + footnotes FIRST (so narrative citations get low footnote numbers)
      const personCitations = new Set<number>();
      const registerPersonSource = (sid: string): number | null => {
        const num = registerSource(sid);
        if (num !== null) {
          personCitations.add(num);
        }
        return num;
      };

      const narrativesAndExhibits = compileDossierNarrativesAndExhibits(ctx, {
        person,
        cleanName,
        personNarratives,
        hasDedicatedNarratives,
        primaryPersonMedia,
        cameoMedia: portraitAndVitals.cameoMedia,
        pBirthYear: portraitAndVitals.pBirthYear,
        pDeathYear: portraitAndVitals.pDeathYear,
        personCitations,
        registerPersonSource,
      });

      const irEvents = compileDossierChronologicalEvents(ctx, {
        person,
        personEvents,
        personNarratives,
        isPrimarySubject: portraitAndVitals.isPrimarySubject,
        registerPersonSource,
      });

      const kinship = buildDossierKinshipAndSiblings(ctx, {
        person,
        personEvents,
      });

      const stubContext = buildDossierStubContext(ctx, {
        person,
        cleanName,
        lifespan,
        groupTitle: group.title,
        genRoman,
        birthPlaceFull: portraitAndVitals.birthPlaceFull,
        cameoMedia: portraitAndVitals.cameoMedia,
        hasDedicatedNarratives,
        narrativeBlocks: narrativesAndExhibits.narrativeBlocks,
        inlineExhibits: narrativesAndExhibits.inlineExhibits,
        irEvents,
        personEvents,
        allLinkedPersonMedia,
        kinship,
        registerPersonSource,
      });

      const platesAndIndex = buildDossierPlatesAndIndexMentions(ctx, {
        person,
        cleanName,
        lifespan,
        genRoman,
        preProgenitorSuperscript: ngsqEntry?.preProgenitorSuperscript,
        primaryPersonMedia,
        allLinkedPersonMedia,
        cameoMedia: portraitAndVitals.cameoMedia,
        actuallyEmbeddedMediaIds: narrativesAndExhibits.actuallyEmbeddedMediaIds,
        parents: kinship.parents,
        spouses: kinship.spouses,
        children: kinship.children,
      });

      return {
        id: person.id,
        dossierNumber: counters.globalDossierNum,
        ...(ngsqEntry
          ? {
              registerNumber: ngsqEntry.registerNumber,
              entryKind: ngsqEntry.entryKind,
              isInlinePartner: ngsqEntry.isInlinePartner,
              ...(ngsqEntry.partnerOfPersonId ? { partnerOfPersonId: ngsqEntry.partnerOfPersonId } : {}),
              ...(ngsqEntry.continuationCitation
                ? { continuationCitation: ngsqEntry.continuationCitation }
                : {}),
              ...(ngsqEntry.continuationCategory
                ? { continuationCategory: ngsqEntry.continuationCategory }
                : {}),
              ...(ngsqEntry.errataNotes ? { errataNotes: ngsqEntry.errataNotes } : {}),
              ...(ngsqEntry.preProgenitorSuperscript
                ? { preProgenitorSuperscript: ngsqEntry.preProgenitorSuperscript }
                : {}),
            }
          : {}),
        generationNumber: genNum,
        ...(genRoman ? { generationRoman: genRoman } : {}),
        displayName: cleanName,
        sortName: cleanName,
        indexName: platesAndIndex.idxName,
        lifespan,
        birthYear: extractEdtfYear(portraitAndVitals.resolvedBirthEdtf),
        deathYear: extractEdtfYear(portraitAndVitals.resolvedDeathEdtf),
        birthDateLabel: formatArchivalDate(portraitAndVitals.resolvedBirthEdtf) || undefined,
        birthPlace: portraitAndVitals.birthPlaceFull
          ? typographize(portraitAndVitals.birthPlaceFull)
          : undefined,
        deathDateLabel: formatArchivalDate(portraitAndVitals.resolvedDeathEdtf) || undefined,
        deathPlace: portraitAndVitals.deathPlaceFull
          ? typographize(portraitAndVitals.deathPlaceFull)
          : undefined,
        vitalBirthLabel: portraitAndVitals.vitalBirthLabel,
        vitalDeathLabel: portraitAndVitals.vitalDeathLabel,
        vitalBirthLine: portraitAndVitals.vitalBirthLine,
        vitalDeathLine: portraitAndVitals.vitalDeathLine,
        ...(portraitAndVitals.vitalPlaceIdSet.size > 0
          ? { vitalPlaceIds: [...portraitAndVitals.vitalPlaceIdSet] }
          : {}),
        primaryPlaceLabel: portraitAndVitals.primaryPlaceFull
          ? typographize(portraitAndVitals.primaryPlaceFull)
          : undefined,
        parentNames: kinship.parents.map((p) => cleanPersonDisplayName(p.full_name)),
        spouseNames: kinship.spouses.map((s) => cleanPersonDisplayName(s.full_name)),
        childNames: kinship.children.map((c) => cleanPersonDisplayName(c.full_name)),
        kinship: {
          parents: kinship.parentLinks,
          spouses: kinship.spouseLinks,
          children: kinship.childLinks,
          ...(kinship.siblingLinks.length > 0 ? { siblings: kinship.siblingLinks } : {}),
          ...(kinship.halfSiblingLinks.length > 0 ? { halfSiblings: kinship.halfSiblingLinks } : {}),
        },
        ...(platesAndIndex.lineageContext ? { lineageContext: platesAndIndex.lineageContext } : {}),
        portraitMediaId: portraitAndVitals.cameoMedia?.id,
        portraitFile: portraitAndVitals.cameoMedia?.file,
        portraitCaption: portraitAndVitals.portraitCaption,
        portraitProvenance: portraitAndVitals.portraitProvenance,
        ...(portraitAndVitals.cameoCropInsets
          ? { portraitCropInsets: portraitAndVitals.cameoCropInsets }
          : {}),
        ...(portraitAndVitals.portraitMaxWidthIn !== undefined
          ? { portraitMaxWidthIn: portraitAndVitals.portraitMaxWidthIn }
          : {}),
        biographyParagraphs: narrativesAndExhibits.biographyParagraphs,
        narrativeLeadTitle: narrativesAndExhibits.narrativeLeadTitle,
        narrativeBlocks: narrativesAndExhibits.narrativeBlocks,
        inlineExhibits: narrativesAndExhibits.inlineExhibits,
        stubContext,
        personExhibitionPlates: platesAndIndex.personExhibitionPlates,
        events: irEvents,
        media: platesAndIndex.irMedia,
        citationIndices: [...personCitations].sort((a, b) => a - b),
        estimatedLines: estimateDossierLines({
          biographyParagraphs: narrativesAndExhibits.biographyParagraphs,
          events: irEvents,
          inlineExhibits: narrativesAndExhibits.inlineExhibits,
          personExhibitionPlates: platesAndIndex.personExhibitionPlates,
        }),
      };
    });

    const chapterRegRange = formatRegisterRangeLabel(dossiers.map((d) => d.registerNumber));
    return {
      id: group.id,
      number: chIdx + 1,
      romanNumeral: toRomanUpper(chIdx + 1),
      title: group.title,
      subtitle: group.subtitle,
      yearSpan: formatYearSpan(dossiers),
      ...(group.sectionKind ? { sectionKind: group.sectionKind } : {}),
      ...(group.trackPrefix !== undefined ? { trackPrefix: group.trackPrefix } : {}),
      ...(chapterRegRange ? { registerRangeLabel: chapterRegRange } : {}),
      ...(group.errataEntries && group.errataEntries.length > 0
        ? { errataEntries: group.errataEntries }
        : {}),
      people: dossiers,
    };
  });

  // Sync all secondary mentioningPersonIds onto married-woman alias index entries so maiden and married entries match 1-to-1
  for (const pair of marriedAliasSyncPairs) {
    const canonKey = `person::${typographize(pair.canonicalTerm.trim()).toLowerCase()}`;
    const marriedKey = `person::${typographize(pair.marriedTerm.trim()).toLowerCase()}`;
    const canonEntry = rawIndexAccum.get(canonKey);
    const marriedEntry = rawIndexAccum.get(marriedKey);
    if (canonEntry && marriedEntry) {
      for (const mPid of canonEntry.mentioningPersonIds) {
        marriedEntry.mentioningPersonIds.add(mPid);
      }
    }
  }

  // Also include unattached / place-level archival plates for backward compatibility & gallery selection
  for (const med of scopedMedia) {
    registerBackwardCompatPhotoPlate(med, familyName);
  }

  return { chapters, clusterIdByPersonId };
}
