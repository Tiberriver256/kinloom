import type {
  BookIrCitationRef,
  BookIrExhibitionPlateCard,
  BookIrGazetteerEntry,
  BookIrIndexTarget,
  BookIrLivingRelativeEntry,
  BookIrMigrationAtlas,
  BookIrOverview,
  BookIrOverviewMilestone,
  BookIrPedigreePlate,
  BookIrPreface,
  MediaItem,
  Person,
} from '@kinloom/core';
import {
  cleanPersonDisplayName,
  cleanPlateTitle,
  formatUniquePlateMeta,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import { resolveIndexCollationKey, splitArchivalPlateCaption } from '../bookBackMatter.js';
import {
  buildAhnentafelPedigreeCharts,
  comparePeopleChronologically,
  computeArchiveYearSpan,
  extractEdtfYear,
  resolveMediaPersonIds,
} from '../bookDataModel.js';
import { trimTextToClauseBoundary } from '../bookMarkdownProofs.js';
import { packPedigreeChartsIntoPlates } from '../bookPedigreeLayout.js';
import { buildPersonIndexName } from '../bookPersonFormatting.js';
import {
  prepareBookMigrationAtlasData,
  renderAhnentafelPedigreePlateSvg,
  renderPreparedBookMigrationAtlasSvg,
  resolveMigrationAtlasLayoutProfile,
} from '../bookPlates.js';
import {
  prepareBookTimelineData,
  renderPreparedBookTimelineSvg,
  resolveOverviewMilestoneCount,
} from '../bookTimelineSvg.js';
import { formatCoordinates, pluralize, toRomanLower, toRomanUpper, typographize } from '../bookTypography.js';
import type { BookTrimPresetId } from '../types.js';
import type { BookIrCompileContext } from './context.js';
import { ALL_BOOK_TRIM_PRESETS, isIrRenderableImageFile, resolveMediaCropInsets } from './irHelpers.js';

export interface BookIrScopeVisuals {
  readonly timelineSvgByTrim: Readonly<Record<string, string>>;
  readonly pedigreePlatesByTrim: Readonly<Record<string, readonly BookIrPedigreePlate[]>>;
  readonly migrationAtlasByTrim: Readonly<Record<string, BookIrMigrationAtlas>>;
  readonly indexEntries: readonly BookIrIndexTarget[];
}

export interface BookIrVisualsAndBackMatterResult {
  readonly galleryPlates: readonly BookIrExhibitionPlateCard[];
  readonly endnotes: readonly BookIrCitationRef[];
  readonly validSourceCount: number;
  readonly spanEarliest: string;
  readonly latestYear: string;
  readonly livingLedger: readonly BookIrLivingRelativeEntry[] | undefined;
  readonly buildVisualsForScope: (
    scopeIds: ReadonlySet<string>,
    includeLivingLedgerEntries?: boolean
  ) => BookIrScopeVisuals;
  readonly fullScopeVisuals: BookIrScopeVisuals;
  readonly overview: BookIrOverview;
  readonly preface: BookIrPreface;
  readonly gazetteer: readonly BookIrGazetteerEntry[];
}

export function buildBookIrVisualsAndBackMatter(ctx: BookIrCompileContext): BookIrVisualsAndBackMatterResult {
  const {
    siteConfig,
    opts,
    edition,
    prepared: {
      redacted,
      familyName,
      lifeSpanForSubtitle,
      includeLiving,
      scopedSortYears,
      scopedPeople,
      livingScopedPeople,
      scopedPersonIds,
      personById,
      placeById,
      scopedEvents,
      scopedMedia,
    },
    rawFullPeople,
    rawFullKinship,
    redactedFullLivingIds,
    safeFullPersonById,
    generationalModel,
    totalGenerations,
    getFormattedSource,
    registerSource,
    citedSourcesOrdered,
    eventById,
    parentsOf,
    spousesOf,
    childrenOf,
    hasHomonym,
    formatMinimalRelativeLifespan,
    ngsqResult,
    buildMinimalKinLink,
    gazetteerPlaces,
    searchablePlaceIdsByLowerName,
    placeMentionMatcher,
    searchablePersonIdsByLowerName,
    personMentionMatcher,
    frontispieceMedia,
    allDossierDisplayedMediaIds,
    placeLinkedPersonIdsMap,
    rawIndexAccum,
    counters,
    collectPlaceHierarchyIds,
    recordPersonIndexMention,
  } = ctx;

  // Back-matter Exhibition Gallery Plates (excluding media already displayed in frontispiece or dossiers)
  const candidateGalleryMedia = scopedMedia.filter(
    (m) =>
      isIrRenderableImageFile(m.file) &&
      m.kind !== 'portrait' &&
      m.id !== frontispieceMedia?.id &&
      !/lincoln tomb and oak ridge/i.test(m.caption ?? '')
  );
  const unplacedGalleryMedia = candidateGalleryMedia.filter((m) => !allDossierDisplayedMediaIds.has(m.id));
  const selectedGalleryMedia = (
    unplacedGalleryMedia.length > 0 || counters.globalPlateNum > 0
      ? unplacedGalleryMedia
      : candidateGalleryMedia.slice(0, 2)
  ).slice(0, 8);

  const collectPlateMentions = (
    m: MediaItem
  ): { readonly personIds: readonly string[]; readonly placeIds: readonly string[] } => {
    const pSet = new Set<string>();
    if (m.kind === 'family_photo' || m.kind === 'portrait') {
      for (const pid of resolveMediaPersonIds(m)) {
        if (scopedPersonIds.has(pid)) pSet.add(pid);
      }
    } else if (m.person_id && scopedPersonIds.has(m.person_id)) {
      pSet.add(m.person_id);
    }
    const textForMentions = `${m.caption ?? ''} ${m.provenance ?? ''}`;
    if (personMentionMatcher) {
      const mediaPersonSet = new Set(resolveMediaPersonIds(m));
      for (const pm of personMentionMatcher.findMatches(textForMentions)) {
        const cands = searchablePersonIdsByLowerName.get(pm.key) ?? [];
        const resolved = cands.length <= 1 ? cands : cands.filter((cid) => mediaPersonSet.has(cid));
        for (const cid of resolved) {
          if (scopedPersonIds.has(cid)) pSet.add(cid);
        }
      }
    }
    const plSet = new Set<string>();
    const linkedEvPlace = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    for (const anc of collectPlaceHierarchyIds(linkedEvPlace)) plSet.add(anc);
    if (placeMentionMatcher && m.caption) {
      for (const plm of placeMentionMatcher.findMatches(m.caption)) {
        for (const plId of searchablePlaceIdsByLowerName.get(plm.key) ?? []) {
          for (const anc of collectPlaceHierarchyIds(plId)) plSet.add(anc);
        }
      }
    }
    return { personIds: [...pSet], placeIds: [...plSet] };
  };

  const galleryPlates: BookIrExhibitionPlateCard[] = selectedGalleryMedia.map((m) => {
    counters.globalPlateNum += 1;
    const metaLine = formatUniquePlateMeta(m.caption ?? '', m.date_edtf, m.provenance);
    const dedupedPlateCaption = (m.caption ?? '')
      .replace(metaLine && /NAID\s+\d+/i.test(metaLine) ? /\s*\(NARA\s+NAID\s+\d+[^)]*\)/gi : /$^/, '')
      .replace(
        metaLine && /Chronicling America/i.test(metaLine)
          ? /\s*\(Chronicling America(?:,\s*LCCN\s+[^)]+)?\)/gi
          : /$^/,
        ''
      );
    const split = splitArchivalPlateCaption(dedupedPlateCaption, `Archival Plate ${counters.globalPlateNum}`);
    const rightsLine = metaLine ? '' : 'Archival Family Collection';
    const plateCrop = resolveMediaCropInsets(m.file, m.kind, m.caption, m.provenance);
    const extD =
      opts.imageDimensionsByFile?.[m.file] ??
      opts.imageDimensionsByFile?.[(m.file.split('?')[0] ?? m.file).split('/').pop() ?? ''];
    const maxHeightIn =
      extD && extD.heightPx > 0 && extD.heightPx < 560
        ? Number(Math.max(1.85, extD.heightPx / 202).toFixed(2))
        : undefined;
    const mentions = collectPlateMentions(m);
    return {
      plateNumber: counters.globalPlateNum,
      mediaId: m.id,
      file: m.file,
      title: split.title || cleanPlateTitle(m.caption || `Archival Plate ${counters.globalPlateNum}`),
      context: split.context,
      metaLine,
      rightsLine,
      needsNegativeCrop: Boolean(plateCrop),
      ...(plateCrop ? { cropInsets: plateCrop } : {}),
      ...(maxHeightIn ? { maxHeightIn } : {}),
      ...(mentions.personIds.length > 0 ? { mentionedPersonIds: mentions.personIds } : {}),
      ...(mentions.placeIds.length > 0 ? { mentionedPlaceIds: mentions.placeIds } : {}),
    };
  });

  // Register any remaining non-placeholder sources so the Archive Source Directory is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  const endnotes: BookIrCitationRef[] = citedSourcesOrdered.map((src, idx) => {
    const formatted = getFormattedSource(src);
    return {
      index: idx + 1,
      sourceId: src.id,
      title: src.citation,
      author: src.author ?? undefined,
      date: undefined,
      url: src.url ?? undefined,
      formattedText: formatted.text,
      formattedHtml: formatted.html,
    };
  });

  // Precompute Overview & Synoptic Timeline across all 6 trim presets
  const minLineageYear = Number(lifeSpanForSubtitle.earliestYear);
  const datedEvents = scopedEvents.filter((e) => {
    if (!e.edtf_date) return false;
    const yr = Number(e.edtf_date.slice(0, 4));
    return Number.isFinite(minLineageYear) && Number.isFinite(yr) ? yr >= minLineageYear : true;
  });
  const { earliestYear, latestYear } = computeArchiveYearSpan(datedEvents, scopedPeople);
  const spanEarliest =
    lifeSpanForSubtitle.earliestYear !== '—' ? lifeSpanForSubtitle.earliestYear : earliestYear;

  const formatOverviewMilestone = (ev: (typeof datedEvents)[number]): BookIrOverviewMilestone => {
    const place = ev.place_id ? placeById.get(ev.place_id)?.name : '';
    let evTitle = restoreNordicPlaceDiacritics(
      typographize(ev.title ?? ev.summary ?? 'Recorded milestone')
        .replace(/\s*\(NARA\s+NAID\s+\d+\)/gi, '')
        .replace(/\s*\(Statutory Analysis\)/gi, '')
        .replace(/\bresided in Rural\b/gi, 'resided in rural township')
        .replace(/\bResided in\b/g, 'resided in')
        .replace(/\bGraduated from\b/g, 'graduated from')
        .replace(/\bAttended\b/g, 'attended')
        .trim()
    );
    const firstParticipantId = ev.participants?.[0]?.person_id;
    const firstParticipant = firstParticipantId ? personById.get(firstParticipantId) : undefined;
    if (firstParticipant) {
      const pName = cleanPersonDisplayName(firstParticipant.full_name);
      const surname = (firstParticipant.surname || pName.split(/\s+/).at(-1) || '').toLowerCase();
      if (surname.length >= 3 && !evTitle.toLowerCase().includes(surname)) {
        evTitle = `${pName}: ${evTitle}`;
      }
    }
    const cleanPlace = place
      ? restoreNordicPlaceDiacritics(typographize(place.replace(/\s*\([^)]*\)/g, '').trim()))
      : '';
    const hasExplicitMilestoneLoc =
      /\b(?:in|at|near|from|to)\s+[A-Z][A-Za-z.’'() -]+,\s*[A-Z][A-Za-z.’' -]+/.test(evTitle) ||
      /\bBattle of\s+[A-Z][A-Za-z’' -]+\s+in\s+[A-Z]/.test(evTitle);
    const showPlace =
      Boolean(cleanPlace) &&
      !hasExplicitMilestoneLoc &&
      !evTitle.toLowerCase().includes(cleanPlace.toLowerCase());
    return {
      id: ev.id,
      year: ev.edtf_date?.slice(0, 4) ?? '',
      body: evTitle,
      placeLabel: showPlace ? cleanPlace : undefined,
    };
  };

  const formattedMilestoneByIdx = new Map<number, BookIrOverviewMilestone>();
  const getFormattedOverviewMilestone = (idx: number): BookIrOverviewMilestone | undefined => {
    const cached = formattedMilestoneByIdx.get(idx);
    if (cached !== undefined) {
      return cached;
    }
    const ev = datedEvents[idx];
    if (!ev) {
      return undefined;
    }
    const formatted = formatOverviewMilestone(ev);
    formattedMilestoneByIdx.set(idx, formatted);
    return formatted;
  };

  // Precompute pivotal high-rank/focal anchor indices once across all 6 trim presets
  const scoredAnchors: { readonly idx: number; readonly score: number }[] = [];
  for (let idx = 0; idx < datedEvents.length; idx += 1) {
    const ev = datedEvents[idx];
    if (!ev) continue;
    let score = ev.severity_rank ?? 0;
    const rawTitle = ev.title ?? '';
    if (rawTitle.length > 0) {
      if (idx < 6 && /sailed|atlantic|emigrat/i.test(rawTitle)) score += 14;
      if (score >= 12 || /lincoln|emancipation/i.test(rawTitle)) {
        if (/birth of abraham lincoln at sinking spring|birth of abraham lincoln\b/i.test(rawTitle)) {
          score += 20;
        }
        if (/marriage of abraham lincoln and mary/i.test(rawTitle)) score += 15;
        if (/emancipation proclamation/i.test(rawTitle)) score += 18;
        if (/death of abraham lincoln in washington/i.test(rawTitle)) score += 20;
      }
    }
    if (score >= 12) {
      scoredAnchors.push({ idx, score });
    }
  }
  scoredAnchors.sort((a, b) => b.score - a.score);

  const milestonesByTargetCount = new Map<number, readonly BookIrOverviewMilestone[]>();
  const sampleMilestonesForTrim = (preset: BookTrimPresetId): readonly BookIrOverviewMilestone[] => {
    const target = resolveOverviewMilestoneCount(preset);
    const cachedForTarget = milestonesByTargetCount.get(target);
    if (cachedForTarget !== undefined) {
      return cachedForTarget;
    }
    let result: BookIrOverviewMilestone[];
    if (datedEvents.length <= target) {
      result = [];
      for (let idx = 0; idx < datedEvents.length; idx += 1) {
        const formatted = getFormattedOverviewMilestone(idx);
        if (formatted) result.push(formatted);
      }
    } else {
      // Pin foundational & focal anchor milestones first (earliest, latest, plus pivotal high-rank/focal subject milestones)
      const anchorIndices = new Set<number>([0, datedEvents.length - 1]);
      const anchorCap = Math.min(target, 6);
      for (let i = 0; i < scoredAnchors.length && anchorIndices.size < anchorCap; i += 1) {
        const cand = scoredAnchors[i];
        if (cand) anchorIndices.add(cand.idx);
      }
      const stepDenom = Math.max(1, target - 1);
      for (let i = 0; i < target && anchorIndices.size < target; i += 1) {
        const idx = Math.round((i * (datedEvents.length - 1)) / stepDenom);
        anchorIndices.add(idx);
      }
      for (let idx = 0; idx < datedEvents.length && anchorIndices.size < target; idx += 1) {
        anchorIndices.add(idx);
      }
      const sortedIndices = Array.from(anchorIndices);
      sortedIndices.sort((a, b) => a - b);
      const count = Math.min(target, sortedIndices.length);
      result = [];
      for (let i = 0; i < count; i += 1) {
        const targetIdx = sortedIndices[i];
        if (targetIdx === undefined) continue;
        const formatted = getFormattedOverviewMilestone(targetIdx);
        if (formatted) result.push(formatted);
      }
    }
    milestonesByTargetCount.set(target, result);
    return result;
  };

  // Build Tier 2 minimal living ledger for Private Family Editions ONLY (zero living entries in Public Edition)
  const branchLabelMap = new Map<string, string>(
    (siteConfig.branches ?? []).map((b) => [b.id.toLowerCase(), b.label])
  );
  const livingLedger: readonly BookIrLivingRelativeEntry[] | undefined =
    !ngsqResult && includeLiving && livingScopedPeople.length > 0
      ? livingScopedPeople
          .map((lp) => {
            const genNum = generationalModel.displayGenerationByPersonId.get(lp.id);
            const genRoman = genNum !== undefined ? toRomanUpper(genNum) : undefined;
            const birthYear =
              typeof lp.birth_year === 'number' && Number.isFinite(lp.birth_year)
                ? lp.birth_year
                : extractEdtfYear(lp.birth_edtf);
            const lpParents = parentsOf.get(lp.id) ?? [];
            const lpSpouses = spousesOf.get(lp.id) ?? [];
            const lpChildren = (childrenOf.get(lp.id) ?? []).toSorted((a, b) =>
              comparePeopleChronologically(a, b, scopedSortYears)
            );
            const lpSibMap = new Map<string, Person>();
            for (const par of lpParents) {
              for (const sib of childrenOf.get(par.id) ?? []) {
                if (sib.id !== lp.id) lpSibMap.set(sib.id, sib);
              }
            }
            const lpSiblings = [...lpSibMap.values()].toSorted((a, b) =>
              comparePeopleChronologically(a, b, scopedSortYears)
            );
            const lpLife = formatMinimalRelativeLifespan(lp);
            recordPersonIndexMention(buildPersonIndexName(lp, lpLife, hasHomonym(lp)), null, false, lp.id);
            return {
              id: lp.id,
              displayName: cleanPersonDisplayName(lp.full_name),
              givenName: cleanPersonDisplayName(lp.given_name),
              surname: lp.surname,
              birthYear,
              ...(genNum !== undefined ? { generationNumber: genNum } : {}),
              ...(genRoman !== undefined ? { generationRoman: genRoman } : {}),
              ...(lp.branch && branchLabelMap.get(lp.branch.toLowerCase())
                ? { branchLabel: branchLabelMap.get(lp.branch.toLowerCase()) }
                : {}),
              parents: lpParents.map((p) => buildMinimalKinLink(p)),
              spouses: lpSpouses.map((s) => buildMinimalKinLink(s, { marriageDateLabel: undefined })),
              children: lpChildren.map((c, ci) =>
                buildMinimalKinLink(c, { numeral: `${toRomanLower(ci + 1)}.` })
              ),
              siblings: lpSiblings.map((s) => buildMinimalKinLink(s)),
            };
          })
          .toSorted(
            (a, b) =>
              (a.generationNumber ?? 99) - (b.generationNumber ?? 99) ||
              a.surname.localeCompare(b.surname) ||
              (a.birthYear ?? 9999) - (b.birthYear ?? 9999) ||
              a.givenName.localeCompare(b.givenName)
          )
      : undefined;

  // Helper to build visual plates & index entries for either the full archive or a sliced multi-volume bucket
  const buildVisualsForScope = (
    scopeIds: ReadonlySet<string>,
    includeLivingLedgerEntries = true
  ): BookIrScopeVisuals => {
    const subPeople =
      scopeIds.size === scopedPeople.length ? scopedPeople : scopedPeople.filter((p) => scopeIds.has(p.id));

    const timelineSvgByTrim: Record<string, string> = {};
    const pedigreePlatesByTrim: Record<string, readonly BookIrPedigreePlate[]> = {};
    const migrationAtlasByTrim: Record<string, BookIrMigrationAtlas> = {};

    const pedSet =
      subPeople.length > 0
        ? buildAhnentafelPedigreeCharts({
            fullPeople: includeLiving ? [...safeFullPersonById.values()] : rawFullPeople,
            fullKinship: rawFullKinship,
            scopedPeople: subPeople,
            scopedKinship: redacted.kinship,
            redactedLivingIds: redactedFullLivingIds,
            places: redacted.places,
            events: redacted.events,
            siteConfig,
            rootPersonId: opts.rootPersonId,
            maxCharts: 10,
          })
        : null;

    const isVolumeScopedTimeline = scopeIds.size < scopedPeople.length;
    const preparedTimeline = subPeople.length > 0 ? prepareBookTimelineData(subPeople, siteConfig) : null;
    const preparedMigrationAtlas = prepareBookMigrationAtlasData(redacted, subPeople, siteConfig);
    const stopNumberRecord: Record<string, number> = {};
    for (const [k, v] of preparedMigrationAtlas.stopNumberByPlaceId) {
      stopNumberRecord[k] = v;
    }
    const stopColorRecord: Record<string, string> = {};
    for (const [k, v] of preparedMigrationAtlas.stopColorByPlaceId) {
      stopColorRecord[k] = v;
    }
    const atlasSubtitle =
      preparedMigrationAtlas.totalPlotted < preparedMigrationAtlas.stops.length
        ? `${preparedMigrationAtlas.totalPlotted} primary migration hubs (of ${preparedMigrationAtlas.stops.length} geolocated localities) · ${pluralize(preparedMigrationAtlas.segments.length, 'recorded family journey', 'recorded family journeys')}`
        : `${pluralize(preparedMigrationAtlas.totalPlotted, 'mapped locality', 'mapped localities')} · ${pluralize(preparedMigrationAtlas.segments.length, 'recorded family journey', 'recorded family journeys')}`;
    const atlasByLayoutProfile = new Map<string, BookIrMigrationAtlas>();

    for (const preset of ALL_BOOK_TRIM_PRESETS) {
      timelineSvgByTrim[preset] = preparedTimeline
        ? renderPreparedBookTimelineSvg(preparedTimeline, {
            trimPreset: preset,
            ...(isVolumeScopedTimeline ? { scopeLabel: 'in this volume' } : {}),
          })
        : '';

      if (pedSet && pedSet.charts.length > 0) {
        const packed = packPedigreeChartsIntoPlates(pedSet.charts, { trimPreset: preset });
        pedigreePlatesByTrim[preset] = packed.map((plate) => ({
          plateId: plate.plateId,
          heading: typographize(plate.heading)
            .replace(/(“[^”]{1,14}”)\s+(\S+)/g, '$1\u00A0$2')
            .replace(/\s+(\S+)$/, '\u00A0$1'),
          subtitle: typographize(plate.subtitle),
          chartCodes: plate.charts.map((c) => c.chartCode),
          svg: renderAhnentafelPedigreePlateSvg(plate, pedSet.branchLegend, { trimPreset: preset }),
        }));
      } else {
        pedigreePlatesByTrim[preset] = [];
      }

      const atlasLayoutProfile = resolveMigrationAtlasLayoutProfile(preset);
      let cachedAtlas = atlasByLayoutProfile.get(atlasLayoutProfile);
      if (!cachedAtlas) {
        const mig = renderPreparedBookMigrationAtlasSvg(preparedMigrationAtlas, {
          trimPreset: preset,
        });
        cachedAtlas = {
          heading: 'Archival Migration Atlas',
          subtitle: atlasSubtitle,
          stopCount: mig.stopCount,
          geolocatedPlaceCount: mig.geolocatedPlaceCount,
          segmentCount: mig.segmentCount,
          svg: mig.svg,
          stopNumberByPlaceId: stopNumberRecord,
          stopColorByPlaceId: stopColorRecord,
        };
        atlasByLayoutProfile.set(atlasLayoutProfile, cachedAtlas);
      }
      migrationAtlasByTrim[preset] = cachedAtlas;
    }

    // Build collated Surname & Place Index entries for this volume scope
    const collatedMap = new Map<
      string,
      {
        term: string;
        category: 'person' | 'place';
        letter: string;
        sortKey: string;
        principalPersonId?: string | undefined;
        livingLedgerPersonId?: string | undefined;
        principalPlaceId?: string | undefined;
        mentioningPersonIds: Set<string>;
      }
    >();

    for (const entry of rawIndexAccum.values()) {
      const relevantMentions = [...entry.mentioningPersonIds].filter((pid) => scopeIds.has(pid));
      const principalInScope =
        entry.principalPersonId && scopeIds.has(entry.principalPersonId)
          ? entry.principalPersonId
          : undefined;
      const livingInVol =
        includeLivingLedgerEntries && entry.livingLedgerPersonId ? entry.livingLedgerPersonId : undefined;
      if (!principalInScope && !livingInVol && relevantMentions.length === 0) {
        continue;
      }
      const col = resolveIndexCollationKey(entry.term, 'person');
      if (!col.displayTerm) continue;
      const key = `person::${col.displayTerm.toLowerCase()}`;
      const existing = collatedMap.get(key);
      if (existing) {
        for (const pid of relevantMentions) existing.mentioningPersonIds.add(pid);
        if (principalInScope) existing.principalPersonId = principalInScope;
        if (livingInVol) existing.livingLedgerPersonId = livingInVol;
      } else {
        collatedMap.set(key, {
          term: col.displayTerm,
          category: 'person',
          letter: col.letter,
          sortKey: col.sortKey,
          principalPersonId: principalInScope,
          ...(livingInVol ? { livingLedgerPersonId: livingInVol } : {}),
          mentioningPersonIds: new Set(relevantMentions),
        });
      }
    }

    for (const pl of gazetteerPlaces) {
      const fullNameRaw = pl.full_name ?? pl.name;
      const col = resolveIndexCollationKey(fullNameRaw, 'place');
      if (!col.displayTerm) continue;
      const linkedInScope = [...(placeLinkedPersonIdsMap.get(pl.id) ?? [])].filter((pid) =>
        scopeIds.has(pid)
      );
      const key = `place::${col.displayTerm.toLowerCase()}`;
      const existing = collatedMap.get(key);
      if (existing) {
        for (const pid of linkedInScope) existing.mentioningPersonIds.add(pid);
        if (!existing.principalPlaceId) existing.principalPlaceId = pl.id;
      } else {
        collatedMap.set(key, {
          term: col.displayTerm,
          category: 'place',
          letter: col.letter,
          sortKey: col.sortKey,
          principalPlaceId: pl.id,
          mentioningPersonIds: new Set(linkedInScope),
        });
      }
    }

    const sortEntries = (cat: 'person' | 'place'): BookIrIndexTarget[] =>
      [...collatedMap.values()]
        .filter((e) => e.category === cat)
        .toSorted((a, b) => a.sortKey.localeCompare(b.sortKey) || a.term.localeCompare(b.term))
        .map((e) => ({
          term: e.term,
          category: e.category,
          letter: e.letter,
          sortKey: e.sortKey,
          principalPersonId: e.principalPersonId,
          ...(e.livingLedgerPersonId ? { livingLedgerPersonId: e.livingLedgerPersonId } : {}),
          principalPlaceId: e.principalPlaceId,
          mentioningPersonIds: [...e.mentioningPersonIds],
        }));

    const indexEntries: BookIrIndexTarget[] = [...sortEntries('person'), ...sortEntries('place')];

    return {
      timelineSvgByTrim,
      pedigreePlatesByTrim,
      migrationAtlasByTrim,
      indexEntries,
    };
  };

  const fullScopeVisuals = buildVisualsForScope(scopedPersonIds);
  const milestonesByTrim: Record<string, readonly BookIrOverviewMilestone[]> = {};
  for (const preset of ALL_BOOK_TRIM_PRESETS) {
    milestonesByTrim[preset] = sampleMilestonesForTrim(preset);
  }

  const overview: BookIrOverview = {
    heading: 'Family Overview & Synoptic Timeline',
    subtitle: `${spanEarliest}–${latestYear} · ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')}`,
    timelineSvgByTrim: fullScopeVisuals.timelineSvgByTrim,
    milestonesByTrim,
  };

  const validSourceCount = endnotes.length;
  const preface: BookIrPreface = {
    heading: 'Archival Preface & Methodology',
    subtitle: 'Genealogical Proof Standard, privacy safeguards, and editorial conventions',
    openingParagraph: `This archival monograph preserves ${pluralize(scopedPeople.length, 'documented individual')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage. Every biographical dossier, visual plate, and cartographic stop has been compiled directly from structured archival and documentary citations and historical place records.`,
    privacyParagraph:
      edition === 'public'
        ? `In keeping with archival privacy standards, ${pluralize(redacted.excludedLivingPeopleCount, 'living relative')} and private contemporary media have been withheld from this public edition.`
        : `This private family edition includes ${pluralize(livingScopedPeople.length, 'living family member')} strictly via minimal kinship entries (name, birth year, and family ties only). No biographical essays, portraits, exact birthdates, addresses, or private contemporary events are printed for living individuals.`,
    conventionsBody:
      'Dates are standardized in genealogical day–month–year order (for example, 25 February 1924), with approximate dates denoted by c. and pre-1752 colonial entries reflecting historical parish and town records. Biographical dossiers present vital records, structured parent–spouse–child kinship blocks, continuous narrative prose, and chronological life timelines linked to numbered back-of-book endnotes.',
    gpsBody:
      'In keeping with the Board for Certification of Genealogists (BCG) Genealogical Proof Standard, citations distinguish original, derivative, and authored sources, and each documented life event carries an explicit evidentiary tier distinguishing direct documentary confirmation from indirect evidence or working hypotheses.',
    inventoryRows: [
      { category: 'Documented Generations', count: totalGenerations },
      { category: 'Included Ancestors', count: scopedPeople.length },
      edition === 'private'
        ? { category: 'Living Family Connections', count: livingScopedPeople.length }
        : { category: 'Excluded Living Individuals', count: redacted.excludedLivingPeopleCount },
      { category: 'Chronological Life Events', count: scopedEvents.length },
      { category: 'Documented Historic Localities', count: gazetteerPlaces.length },
      { category: 'Archival & Documentary Sources', count: validSourceCount },
      { category: 'Cataloged Archival Media', count: scopedMedia.length },
    ],
    confidenceTiers: [
      {
        tier: 'confirmed',
        label: 'Confirmed',
        description: 'Directly corroborated by contemporary vital, census, probate, or parish records.',
      },
      {
        tier: 'inferred',
        label: 'Inferred',
        description: 'Reasoned conclusion supported by converging indirect evidence and kinship context.',
      },
      {
        tier: 'possible',
        label: 'Possible',
        description: 'Provisional lead retained transparently for future archival verification.',
      },
    ],
  };

  // Map place photos for Gazetteer thumbnails via linked event places
  const placeMediaByPlaceId = new Map<string, MediaItem>();
  for (const m of scopedMedia) {
    const linkedPlaceId = m.event_id ? eventById.get(m.event_id)?.place_id : undefined;
    if (
      linkedPlaceId &&
      m.kind === 'milestone' &&
      isIrRenderableImageFile(m.file) &&
      !/portrait|tomb|burial/i.test(m.caption ?? '') &&
      !placeMediaByPlaceId.has(linkedPlaceId)
    ) {
      placeMediaByPlaceId.set(linkedPlaceId, m);
    }
  }

  const canonicalAtlas = fullScopeVisuals.migrationAtlasByTrim['quarto-8.5x11'];
  const gazetteer: BookIrGazetteerEntry[] = gazetteerPlaces.map((place) => {
    const linkedIds = [...(placeLinkedPersonIdsMap.get(place.id) ?? [])];
    const stopNumber = canonicalAtlas?.stopNumberByPlaceId[place.id];
    const stopColor = canonicalAtlas?.stopColorByPlaceId[place.id];
    const thumb = placeMediaByPlaceId.get(place.id);
    const hasCoords = typeof place.lat === 'number' && typeof place.lng === 'number';
    const rawFull = place.full_name ?? place.name;
    const displayFull = restoreNordicPlaceDiacritics(typographize(rawFull));
    const cleanSummary = place.summary
      ? restoreNordicPlaceDiacritics(typographize(place.summary)).replace(
          /\b(Anders(?:\s+and\s+Christina)?|Carl\s+Erik)\s+Sjogren\b/g,
          '$1 Sjögren'
        )
      : undefined;

    return {
      id: place.id,
      name: typographize(place.name),
      fullName: displayFull,
      placeTypeLabel: (place.place_type ?? 'locality').replaceAll('_', ' ').toUpperCase(),
      coordinatesLabel: hasCoords ? formatCoordinates(place.lat, place.lng) : undefined,
      stopNumber,
      stopColor,
      thumbnailFile: thumb?.file,
      thumbnailCaption: thumb
        ? trimTextToClauseBoundary(cleanPlateTitle(thumb.caption || place.name), 148, true)
        : undefined,
      ...(thumb
        ? (() => {
            const tCrop = resolveMediaCropInsets(thumb.file, thumb.kind, thumb.caption, thumb.provenance);
            return tCrop ? { thumbnailCropInsets: tCrop } : {};
          })()
        : {}),
      summary: cleanSummary,
      latitude: typeof place.lat === 'number' ? place.lat : undefined,
      longitude: typeof place.lng === 'number' ? place.lng : undefined,
      linkedPeopleCount: linkedIds.length,
      linkedPersonIds: linkedIds,
    };
  });

  return {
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
  };
}
