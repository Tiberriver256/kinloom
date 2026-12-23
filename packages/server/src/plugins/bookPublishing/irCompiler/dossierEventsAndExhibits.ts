import {
  type ArchiveEvent,
  type BookIrCropInsets,
  type BookIrEventItem,
  type BookIrInlineExhibit,
  type BookIrNarrativeBlock,
  formatDeceasedLifespan,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  resolveInlineMediaStrip,
} from '@kinloom/core';
import {
  deduplicateChronologicalEvents,
  extractEdtfYear,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
} from '../bookDataModel.js';
import {
  cleanArchivalCaptionText,
  cleanPersonDisplayName,
  formatUniquePlateMeta,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import { isDraftPlaceholderSource } from '../bookCitations.js';
import {
  type RenderedNarrativeBlock,
  formatInlineProofCaption,
  normalizeSingleNewlineMarkdownParagraphs,
  renderMarkdownBlocksWithProofs,
  splitOversizedOpeningMarkdownParagraph,
  trimTextToClauseBoundary,
} from '../bookMarkdownProofs.js';
import {
  buildPersonIndexName,
  formatConfidenceBadge,
  normalizeEventTitleProse,
  sanitizePortraitRailText,
} from '../bookPersonFormatting.js';
import {
  formatArchivalDate,
  typographize,
} from '../bookTypography.js';
import type { BookIrCompileContext } from './context.js';
import {
  attachFigCalloutToHtml,
  bboxToBookCropInsets,
  isIrRenderableImageFile,
  parseHtmlInlineRuns,
  resolveMediaCropInsets,
  splitMarkdownParagraphs,
} from './irHelpers.js';

export interface DossierPortraitAndVitalsResult {
  readonly cameoMedia: MediaItem | undefined;
  readonly portraitProvenance: string | undefined;
  readonly portraitCaption: string | undefined;
  readonly cameoCropInsets: BookIrCropInsets | undefined;
  readonly portraitMaxWidthIn: number | undefined;
  readonly pBirthYear: number | null;
  readonly pDeathYear: number | null;
  readonly isPrimarySubject: (e: ArchiveEvent) => boolean;
  readonly resolvedBirthEdtf: string | null | undefined;
  readonly resolvedDeathEdtf: string | null | undefined;
  readonly birthPlaceFull: string | undefined;
  readonly deathPlaceFull: string | undefined;
  readonly primaryPlaceFull: string | undefined;
  readonly vitalBirthLabel: 'BORN' | 'BAPTIZED';
  readonly vitalDeathLabel: 'DIED' | 'BURIED';
  readonly vitalBirthLine: string | undefined;
  readonly vitalDeathLine: string | undefined;
  readonly vitalPlaceIdSet: ReadonlySet<string>;
}

export function extractDossierPortraitAndVitals(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly cleanName: string;
    readonly personEvents: readonly ArchiveEvent[];
    readonly primaryPersonMedia: readonly MediaItem[];
    readonly allLinkedPersonMedia: readonly MediaItem[];
  }
): DossierPortraitAndVitalsResult {
  const { person, cleanName, personEvents, primaryPersonMedia, allLinkedPersonMedia } = params;
  const {
    opts,
    prepared: { placeById },
    allDossierDisplayedMediaIds,
    mediaIdsByFile,
    placeMentionMatcher,
    searchablePlaceIdsByLowerName,
    collectPlaceHierarchyIds,
    recordPlacePersonLink,
  } = ctx;

  // Cameo portrait
  const cameoMedia =
    primaryPersonMedia.find((m) => m.kind === 'portrait' && isIrRenderableImageFile(m.file)) ??
    allLinkedPersonMedia.find((m) => m.kind === 'portrait' && isIrRenderableImageFile(m.file)) ??
    (person.portrait_url && isIrRenderableImageFile(person.portrait_url)
      ? ({
          id: `portrait-${person.id}`,
          file: person.portrait_url,
          caption: cleanName,
          kind: 'portrait',
        } as MediaItem)
      : undefined);

  if (cameoMedia) {
    allDossierDisplayedMediaIds.add(cameoMedia.id);
    for (const id of mediaIdsByFile.get(cameoMedia.file) ?? []) {
      allDossierDisplayedMediaIds.add(id);
    }
  }

  const portraitProvenance = cameoMedia
    ? trimTextToClauseBoundary(
        sanitizePortraitRailText(
          formatUniquePlateMeta(
            cameoMedia.caption ?? cleanName,
            cameoMedia.date_edtf,
            cameoMedia.provenance
          ).replace(/\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi, '')
        ),
        118,
        false
      ) || undefined
    : undefined;
  const portraitCaption = cameoMedia
    ? trimTextToClauseBoundary(
        sanitizePortraitRailText(
          cleanArchivalCaptionText(cameoMedia.caption ?? cleanName)
            .replace(/\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi, '')
            .replace(/,\s*Brady-Handy collection\b/gi, '')
            .replace(
              portraitProvenance && /NAID\s+\d+/i.test(portraitProvenance)
                ? /\s*\(NARA\s+NAID\s+\d+\)/gi
                : /$^/,
              ''
            )
        ),
        176,
        false
      )
    : undefined;
  const cameoCropInsets = cameoMedia
    ? resolveMediaCropInsets(cameoMedia.file, cameoMedia.kind, cameoMedia.caption, cameoMedia.provenance)
    : undefined;
  const cameoDims = cameoMedia
    ? (opts.imageDimensionsByFile?.[cameoMedia.file] ??
      opts.imageDimensionsByFile?.[(cameoMedia.file.split('?')[0] ?? cameoMedia.file).split('/').pop() ?? ''])
    : undefined;
  const portraitMaxWidthIn = cameoDims
    ? Number(
        Math.max(
          0.95,
          (cameoDims.widthPx * (1 - (cameoCropInsets?.left ?? 0) - (cameoCropInsets?.right ?? 0))) / 212
        ).toFixed(2)
      )
    : undefined;

  // Vital records extraction (honoring 'principal' participant role so parent/child homonyms never cross-contaminate)
  const nonSubjectRoles = new Set(['parent', 'spouse', 'child', 'sibling', 'household', 'witness']);
  const givenTok = (person.given_name ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const surnameTok = (person.surname ?? '').trim().toLowerCase();
  const isPrimarySubject = (e: ArchiveEvent): boolean => {
    const myPt = (e.participants ?? []).find((pt) => pt.person_id === person.id);
    if (myPt?.role) {
      if (myPt.role === 'principal' || myPt.role === 'subject' || myPt.role === 'primary') return true;
      if (nonSubjectRoles.has(myPt.role)) return false;
    }
    const titleLow = (e.title ?? '').toLowerCase();
    if (titleLow.includes(cleanName.toLowerCase())) return true;
    return Boolean(givenTok && surnameTok && titleLow.includes(givenTok) && titleLow.includes(surnameTok));
  };

  const pBirthYear = extractEdtfYear(person.birth_edtf);
  const pDeathYear = extractEdtfYear(person.death_edtf);
  const birthEv = personEvents.find((e) => {
    if (!isPrimarySubject(e)) return false;
    const isBirthCat =
      (e.category ?? '').toLowerCase() === 'birth' || /\b(?:birth|born|bapti[sz])/i.test(e.title ?? '');
    if (!isBirthCat) return false;
    const ey = extractEdtfYear(e.edtf_date) ?? e.year;
    return !(pBirthYear && typeof ey === 'number' && Math.abs(ey - pBirthYear) > 5);
  });
  const deathEv = personEvents.find((e) => {
    if (!isPrimarySubject(e)) return false;
    const isDeathCat =
      (e.category ?? '').toLowerCase() === 'death' ||
      /\b(?:death|died|burial|assassination)/i.test(e.title ?? '');
    if (!isDeathCat) return false;
    const ey = extractEdtfYear(e.edtf_date) ?? e.year;
    return !(pDeathYear && typeof ey === 'number' && Math.abs(ey - pDeathYear) > 5);
  });

  const resolveHistoricalPlaceDisplayName = (
    plObj: Place | undefined,
    evYear: number | null
  ): string | undefined => {
    if (!plObj) return undefined;
    if (evYear !== null && Array.isArray(plObj.historical_names) && plObj.historical_names.length > 0) {
      for (const hn of plObj.historical_names) {
        const fromYr = extractEdtfYear(hn.valid_from);
        const toYr =
          !hn.valid_to || hn.valid_to === 'present' ? 9999 : (extractEdtfYear(hn.valid_to) ?? 9999);
        if ((fromYr === null || evYear >= fromYr) && evYear <= toYr && hn.name?.trim()) {
          return hn.name.trim();
        }
      }
    }
    return plObj.full_name ?? plObj.name;
  };

  const resolveVitalEventPlaceFull = (
    ev: ArchiveEvent | undefined,
    evYear: number | null
  ): string | undefined => {
    if (!ev) return undefined;
    const plObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
    let full = resolveHistoricalPlaceDisplayName(plObj, evYear);
    const titleTxt = ev.title ?? '';
    const explicitInMatch =
      /\bin\s+([A-Z][A-Za-z.'’() -]+(?:,\s*[A-Z][A-Za-z.'’ -]+){0,2}?)(?:\s*\((?:interred|buried|later\s+reinterred)|$)/.exec(
        titleTxt
      );
    if (explicitInMatch?.[1]) {
      const loc = explicitInMatch[1].trim();
      if (/^London$/i.test(loc)) {
        full = 'London, England';
      } else if (loc.includes(',')) {
        const locLead = loc.split(',')[0]?.trim().toLowerCase() ?? '';
        const fullLow = (full ?? '').toLowerCase();
        // Keep more-specific city+county full_name (e.g. "Lexington, Fayette County, Kentucky") when title says "in Fayette County, Kentucky"
        if (!full || (!fullLow.startsWith(locLead) && !fullLow.includes(`, ${locLead}`))) {
          full = loc;
        }
      }
    }
    if (full) {
      full = full.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim();
    }
    return full;
  };

  const preferMoreSpecificEdtf = (
    personEdtf: string | null | undefined,
    eventEdtf: string | null | undefined
  ): string | null | undefined => {
    if (personEdtf && eventEdtf && eventEdtf.length > personEdtf.length && eventEdtf.startsWith(personEdtf)) {
      return eventEdtf;
    }
    return personEdtf ?? eventEdtf;
  };

  const resolvedBirthEdtf = preferMoreSpecificEdtf(person.birth_edtf, birthEv?.edtf_date);
  const resolvedDeathEdtf = preferMoreSpecificEdtf(person.death_edtf, deathEv?.edtf_date);
  const birthPlaceFull = resolveVitalEventPlaceFull(birthEv, extractEdtfYear(resolvedBirthEdtf));
  const deathPlaceFull = resolveVitalEventPlaceFull(deathEv, extractEdtfYear(resolvedDeathEdtf));
  const firstPlaceId = person.primary_place_id ?? personEvents.find((e) => e.place_id)?.place_id;
  const primaryPlaceFull = firstPlaceId
    ? (placeById.get(firstPlaceId)?.full_name ?? placeById.get(firstPlaceId)?.name)?.replace(
        /,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i,
        ''
      )
    : undefined;

  const vitalBirthLabel: 'BORN' | 'BAPTIZED' =
    birthEv &&
    /\bbapti[sz]/i.test(birthEv.title ?? '') &&
    !/\bborn\b|\bbirth\b/i.test(birthEv.title ?? '') &&
    (!person.birth_edtf || person.birth_edtf === birthEv.edtf_date)
      ? 'BAPTIZED'
      : 'BORN';
  const vitalDeathLabel: 'DIED' | 'BURIED' =
    deathEv &&
    /\bburial|buried|interred\b/i.test(deathEv.title ?? '') &&
    !/\bdeath\b|\bdied\b/i.test(deathEv.title ?? '') &&
    (!person.death_edtf || person.death_edtf === deathEv.edtf_date)
      ? 'BURIED'
      : 'DIED';

  const vitalBirthLine =
    [formatArchivalDate(resolvedBirthEdtf), birthPlaceFull ? typographize(birthPlaceFull) : '']
      .filter(Boolean)
      .join(' · ') || undefined;
  const vitalDeathLine =
    [formatArchivalDate(resolvedDeathEdtf), deathPlaceFull ? typographize(deathPlaceFull) : '']
      .filter(Boolean)
      .join(' · ') || undefined;

  const vitalPlaceIdSet = new Set<string>([
    ...collectPlaceHierarchyIds(birthEv?.place_id),
    ...collectPlaceHierarchyIds(deathEv?.place_id),
    ...collectPlaceHierarchyIds(person.primary_place_id),
  ]);
  // Scan resolved vital lines (e.g. "Riverside, Illinois", "Saluda, Virginia") so state-level Gazetteer/Index entries capture uncataloged towns!
  if (placeMentionMatcher) {
    for (const vLine of [vitalBirthLine, vitalDeathLine]) {
      if (!vLine) continue;
      for (const vm of placeMentionMatcher.findMatches(vLine)) {
        for (const plId of searchablePlaceIdsByLowerName.get(vm.key) ?? []) {
          for (const ancId of collectPlaceHierarchyIds(plId)) {
            vitalPlaceIdSet.add(ancId);
          }
        }
      }
    }
  }
  for (const vpid of vitalPlaceIdSet) {
    recordPlacePersonLink(vpid, person.id);
  }

  return {
    cameoMedia,
    portraitProvenance,
    portraitCaption,
    cameoCropInsets,
    portraitMaxWidthIn,
    pBirthYear,
    pDeathYear,
    isPrimarySubject,
    resolvedBirthEdtf,
    resolvedDeathEdtf,
    birthPlaceFull,
    deathPlaceFull,
    primaryPlaceFull,
    vitalBirthLabel,
    vitalDeathLabel,
    vitalBirthLine,
    vitalDeathLine,
    vitalPlaceIdSet,
  };
}

export interface DossierNarrativesAndExhibitsResult {
  readonly biographyParagraphs: readonly string[];
  readonly narrativeLeadTitle: string | undefined;
  readonly narrativeBlocks: readonly BookIrNarrativeBlock[];
  readonly inlineExhibits: readonly BookIrInlineExhibit[];
  readonly actuallyEmbeddedMediaIds: ReadonlySet<string>;
}

export function compileDossierNarrativesAndExhibits(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly cleanName: string;
    readonly personNarratives: readonly Narrative[];
    readonly hasDedicatedNarratives: boolean;
    readonly primaryPersonMedia: readonly MediaItem[];
    readonly cameoMedia: MediaItem | undefined;
    readonly pBirthYear: number | null;
    readonly pDeathYear: number | null;
    readonly personCitations: Set<number>;
    readonly registerPersonSource: (sid: string) => number | null;
  }
): DossierNarrativesAndExhibitsResult {
  const {
    person,
    cleanName,
    personNarratives,
    hasDedicatedNarratives,
    primaryPersonMedia,
    cameoMedia,
    pBirthYear,
    pDeathYear,
    personCitations,
    registerPersonSource,
  } = params;
  const {
    opts,
    prepared: { scopedPersonIds, personById },
    mediaById,
    mediaBySourceId,
    hasHomonym,
    placeMentionMatcher,
    searchablePlaceIdsByLowerName,
    personMentionMatcher,
    searchablePersonIdsByLowerName,
    allDossierDisplayedMediaIds,
    usedSharedInlineMediaIds,
    collectPlaceHierarchyIds,
    recordPlacePersonLink,
    recordPersonIndexMention,
  } = ctx;

  const biographyParagraphs: string[] = [];
  for (const nar of personNarratives) {
    if (nar.title && personNarratives.length > 1) {
      biographyParagraphs.push(`**${nar.title}**`);
    }
    biographyParagraphs.push(...splitMarkdownParagraphs(nar.body_md));
  }

  const rawRenderedBlocks: RenderedNarrativeBlock[] = [];
  let usedDropCap = false;
  const bioSummaryText =
    'bio_summary' in person && typeof person.bio_summary === 'string' ? person.bio_summary.trim() : '';
  if (bioSummaryText) {
    const bioBlocks = renderMarkdownBlocksWithProofs(bioSummaryText, { dropCapFirst: true });
    rawRenderedBlocks.push(...bioBlocks);
    usedDropCap = bioBlocks.length > 0;
    if (biographyParagraphs.length === 0) {
      biographyParagraphs.push(...splitMarkdownParagraphs(bioSummaryText));
    }
  }

  const narrativeParticipantIds = new Set<string>();
  for (const pn of personNarratives) {
    for (const pid of pn.person_ids ?? []) narrativeParticipantIds.add(pid);
  }
  let narrativeLeadTitle: string | undefined;
  for (let ni = 0; ni < personNarratives.length; ni += 1) {
    const curNar = personNarratives[ni];
    if (!curNar) continue;
    if (hasDedicatedNarratives) {
      for (const pid of curNar.person_ids ?? []) {
        if (pid !== person.id && scopedPersonIds.has(pid)) {
          const relP = personById.get(pid);
          if (relP) {
            recordPersonIndexMention(
              buildPersonIndexName(relP, formatDeceasedLifespan(relP), hasHomonym(relP)),
              person.id,
              false
            );
          }
        }
      }
      for (const plId of curNar.place_ids ?? []) {
        recordPlacePersonLink(plId, person.id);
      }
    }
    const citeNums = (curNar.source_ids ?? [])
      .map((sid) => registerPersonSource(sid))
      .filter((n): n is number => n !== null);
    const citeSup = citeNums.length > 0 ? citeNums.toSorted((a, b) => a - b).join(',') : undefined;
    const rawFilteredMd = curNar.body_md
      .split(/\r?\n/)
      .filter((ln) => !/^\s*\|/.test(ln) && !/^\s*---+$/.test(ln))
      .join('\n');
    const normalizedMd = normalizeSingleNewlineMarkdownParagraphs(
      restoreNordicPlaceDiacritics(rawFilteredMd)
    );
    const unfusedMd = ni === 0 ? splitOversizedOpeningMarkdownParagraph(normalizedMd) : normalizedMd;
    const narBlocks = renderMarkdownBlocksWithProofs(unfusedMd, {
      dropCapFirst: !usedDropCap && ni === 0,
      citeSuperscript: citeSup,
      resolveFootnote: (sid) => registerPersonSource(sid),
      stripLeadingH1: true,
    });
    if (narBlocks.length > 0 && ni === 0) {
      usedDropCap = true;
    }
    for (const blk of narBlocks) {
      for (const pr of blk.proofRefs) {
        if (pr.footnoteNum) personCitations.add(pr.footnoteNum);
      }
    }
    if (ni === 0) {
      if (
        curNar.title &&
        !curNar.title.toLowerCase().includes(cleanName.toLowerCase()) &&
        narBlocks[0]?.kind !== 'heading'
      ) {
        narrativeLeadTitle = typographize(curNar.title);
      }
    } else if (curNar.title && narBlocks[0]?.kind !== 'heading') {
      const hTitle = typographize(curNar.title);
      rawRenderedBlocks.push({
        kind: 'heading',
        html: `<h3>${hTitle.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</h3>`,
        plainText: hTitle,
        proofRefs: [],
      });
    }
    rawRenderedBlocks.push(...narBlocks);
  }

  // Resolve explicit `[[media:...]]` inline document strips anchored between paragraphs.
  // `mediaById` is already Tier 1/Tier 2 privacy-filtered; resolveInlineMediaStrip also fails closed.
  interface ExplicitBookInlineStrip {
    readonly raw: SelectedInlineProofExhibit;
    readonly placement: 'opener-main' | 'continuation';
    readonly captionOverride?: string | undefined;
    readonly cropInsetsOverride?: BookIrCropInsets | undefined;
  }
  const explicitStrips: ExplicitBookInlineStrip[] = [];
  const explicitStripMediaIds = new Set<string>();
  const openingBlockCount = Math.min(rawRenderedBlocks.length, 3);

  for (let bIdx = 0; bIdx < rawRenderedBlocks.length; bIdx += 1) {
    const blk = rawRenderedBlocks[bIdx];
    if (!blk?.inlineMediaStrips?.length) continue;
    for (const strip of blk.inlineMediaStrips) {
      const resolved = resolveInlineMediaStrip(strip, { mediaById });
      if (!resolved || !isIrRenderableImageFile(resolved.media.file)) continue;
      if (explicitStripMediaIds.has(resolved.media.id)) continue;
      explicitStripMediaIds.add(resolved.media.id);
      const dims = opts.imageDimensionsByFile?.[resolved.media.file];
      const rawRatio = dims && dims.widthPx > 0 && dims.heightPx > 0 ? dims.widthPx / dims.heightPx : 0.78;
      const effRatio = resolved.bbox ? rawRatio * (resolved.bbox[2] / resolved.bbox[3]) : rawRatio;
      const clampedRatio = Math.max(0.45, Math.min(6.0, effRatio));
      const layout: SelectedInlineProofExhibit['layout'] =
        clampedRatio >= 2.2 ? 'panoramic-strip' : clampedRatio >= 1.1 ? 'landscape-card' : 'portrait-card';
      const blockFootnotes = blk.proofRefs
        .filter((r) => r.mediaId === resolved.media.id || r.sourceId === resolved.media.source_id)
        .map((r) => r.footnoteNum)
        .filter((n): n is number => typeof n === 'number');
      const stripPlacement: 'opener-main' | 'continuation' =
        bIdx < openingBlockCount ? 'opener-main' : 'continuation';
      explicitStrips.push({
        raw: {
          figNum: 0,
          placement: stripPlacement === 'opener-main' ? 'opener-main' : 'continuation-inline',
          media: resolved.media,
          afterBlockIndex: bIdx,
          layout,
          aspectRatio: clampedRatio,
          footnoteNums: [...new Set(blockFootnotes)].toSorted((a, b) => a - b),
        },
        placement: stripPlacement,
        captionOverride: resolved.caption,
        ...(resolved.bbox ? { cropInsetsOverride: bboxToBookCropInsets(resolved.bbox) } : {}),
      });
    }
  }

  // Select & classify inline primary-source proof photos/scans/headstones linked to this biography!
  const autoExcludeMediaIds = new Set<string>([...usedSharedInlineMediaIds, ...explicitStripMediaIds]);
  const proofSelection = selectInlineBiographyProofMedia({
    personId: person.id,
    isDedicatedNarrative: hasDedicatedNarratives,
    personBirthYear: pBirthYear,
    personDeathYear: pDeathYear,
    excludeSharedMediaIds: autoExcludeMediaIds,
    blocks: rawRenderedBlocks,
    openingBlockCount,
    personMedia: primaryPersonMedia.filter((m) => !explicitStripMediaIds.has(m.id)),
    mediaById,
    mediaBySourceId,
    cameoMediaId: cameoMedia?.id,
    hasPortraitCameo: Boolean(cameoMedia),
    isRenderableUri: isIrRenderableImageFile,
    maxContinuationExhibits: 3,
    imageDimensionsByFile: opts.imageDimensionsByFile,
  });

  const buildIrExhibit = (
    ex: SelectedInlineProofExhibit,
    figNum: number,
    placement: BookIrInlineExhibit['placement'],
    overrides?: {
      readonly captionOverride?: string | undefined;
      readonly cropInsetsOverride?: BookIrCropInsets | undefined;
    }
  ): BookIrInlineExhibit => {
    const maxCapChars = placement === 'rail' ? 205 : placement === 'opener-main' ? 265 : 320;
    const maxProvChars = placement === 'rail' ? 132 : placement === 'opener-main' ? 145 : 185;
    const cleanedProvenanceInput = ex.media.provenance?.replace(
      /,?\s*\b(?:IO_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      ''
    );
    const rawMeta = formatUniquePlateMeta(ex.media.caption ?? '', ex.media.date_edtf, cleanedProvenanceInput)
      .replace(/\b(leaves|pp\.?|pages|fols?\.?)\s+(\d+)-(\d+)\b/gi, '$1 $2–$3')
      .replace(/,\s*$/, '')
      .trim();
    const provenanceLine = trimTextToClauseBoundary(rawMeta, maxProvChars, false);
    const dedupedRawCap = (
      overrides?.captionOverride?.trim() ||
      ex.media.caption ||
      ex.media.kind.replaceAll('_', ' ')
    )
      .replace(
        provenanceLine && /NAID\s+\d+/i.test(provenanceLine) ? /\s*\(NARA\s+NAID\s+\d+[^)]*\)/gi : /$^/,
        ''
      )
      .replace(
        provenanceLine && /\bM\d+,\s*Roll\s+\d+/i.test(provenanceLine)
          ? /\s*\(NARA\s+M\d+,\s*Roll\s+\d+[^)]*\)/gi
          : /$^/,
        ''
      );
    const baseCap = formatInlineProofCaption(dedupedRawCap, maxCapChars + 32);
    const cleanCap = trimTextToClauseBoundary(baseCap, maxCapChars + 40, true);
    const exCrop =
      overrides?.cropInsetsOverride ??
      resolveMediaCropInsets(ex.media.file, ex.media.kind, ex.media.caption, ex.media.provenance);
    return {
      figNum,
      mediaId: ex.media.id,
      file: ex.media.file,
      placement,
      afterBlockIndex: ex.afterBlockIndex,
      layout: ex.layout,
      aspectRatio: ex.aspectRatio,
      footnoteNums: ex.footnoteNums,
      provenanceLine,
      caption: cleanCap,
      ...(exCrop ? { cropInsets: exCrop } : {}),
    };
  };

  const inlineExhibits: BookIrInlineExhibit[] = [];
  const workingBlocksHtml = rawRenderedBlocks.map((b) => b.html);
  if (
    !cameoMedia &&
    proofSelection.openerRailExhibit &&
    !explicitStripMediaIds.has(proofSelection.openerRailExhibit.media.id)
  ) {
    inlineExhibits.push(buildIrExhibit(proofSelection.openerRailExhibit, 1, 'rail'));
  }
  const proseOrderedSelected: Array<{
    readonly raw: SelectedInlineProofExhibit;
    readonly placement: 'opener-main' | 'continuation';
    readonly captionOverride?: string | undefined;
    readonly cropInsetsOverride?: BookIrCropInsets | undefined;
  }> = [
    ...explicitStrips,
    ...(cameoMedia &&
    proofSelection.openerRailExhibit &&
    !explicitStripMediaIds.has(proofSelection.openerRailExhibit.media.id)
      ? [{ raw: proofSelection.openerRailExhibit, placement: 'opener-main' as const }]
      : []),
    ...(proofSelection.openerMainExhibit &&
    !explicitStripMediaIds.has(proofSelection.openerMainExhibit.media.id)
      ? [{ raw: proofSelection.openerMainExhibit, placement: 'opener-main' as const }]
      : []),
    ...proofSelection.continuationExhibits
      .filter((raw) => !explicitStripMediaIds.has(raw.media.id))
      .map((raw) => ({
        raw,
        placement: 'continuation' as const,
      })),
  ].toSorted((a, b) => {
    const tierDiff = (a.placement === 'opener-main' ? 0 : 1) - (b.placement === 'opener-main' ? 0 : 1);
    return tierDiff !== 0 ? tierDiff : (a.raw.afterBlockIndex ?? 0) - (b.raw.afterBlockIndex ?? 0);
  });

  let nextFigNum = inlineExhibits.length + 1;
  for (const item of proseOrderedSelected) {
    inlineExhibits.push(
      buildIrExhibit(item.raw, nextFigNum++, item.placement, {
        captionOverride: item.captionOverride,
        cropInsetsOverride: item.cropInsetsOverride,
      })
    );
  }

  // Inject `(see Fig. N)` callouts into the citing block HTML before parsing inline runs
  for (const ex of inlineExhibits) {
    if (ex.placement === 'rail') continue;
    let attached = false;
    if (
      ex.afterBlockIndex !== undefined &&
      ex.afterBlockIndex >= 0 &&
      ex.afterBlockIndex < workingBlocksHtml.length
    ) {
      const targetHtml = workingBlocksHtml[ex.afterBlockIndex];
      if (targetHtml) {
        workingBlocksHtml[ex.afterBlockIndex] = attachFigCalloutToHtml(
          targetHtml,
          ex.figNum,
          ex.footnoteNums
        );
        attached = true;
      }
    }
    if (!attached) {
      for (let bi = 0; bi < workingBlocksHtml.length; bi += 1) {
        const h = workingBlocksHtml[bi];
        if (!h?.includes('cite-ref')) continue;
        const matchesFn = ex.footnoteNums.some((fn) =>
          new RegExp(`<sup class="cite-ref">[^<]*\\b${fn}\\b[^<]*</sup>`).test(h)
        );
        if (matchesFn) {
          workingBlocksHtml[bi] = attachFigCalloutToHtml(h, ex.figNum, ex.footnoteNums);
          break;
        }
      }
    }
  }

  const actuallyEmbeddedMediaIds = new Set<string>();
  for (const ex of inlineExhibits) {
    actuallyEmbeddedMediaIds.add(ex.mediaId);
    allDossierDisplayedMediaIds.add(ex.mediaId);
    usedSharedInlineMediaIds.add(ex.mediaId);
  }

  let assignedDropCap = false;
  const narrativeBlocks: BookIrNarrativeBlock[] = rawRenderedBlocks.map((blk, bi) => {
    const htmlWithCallouts = workingBlocksHtml[bi] ?? blk.html;
    const isFirstProse = !assignedDropCap && blk.kind === 'paragraph';
    if (isFirstProse) {
      assignedDropCap = true;
    }
    const blkPlaceIds = new Set<string>();
    if (placeMentionMatcher && blk.plainText) {
      for (const m of placeMentionMatcher.findMatches(blk.plainText)) {
        for (const plId of searchablePlaceIdsByLowerName.get(m.key) ?? []) {
          for (const ancId of collectPlaceHierarchyIds(plId)) {
            blkPlaceIds.add(ancId);
          }
        }
      }
    }
    const blkPersonIds = new Set<string>();
    if (personMentionMatcher && blk.plainText) {
      for (const m of personMentionMatcher.findMatches(blk.plainText)) {
        const cands = searchablePersonIdsByLowerName.get(m.key) ?? [];
        const resolvedCands =
          cands.length <= 1 ? cands : cands.filter((cid) => narrativeParticipantIds.has(cid));
        for (const pid of resolvedCands) {
          if (pid !== person.id && scopedPersonIds.has(pid)) {
            blkPersonIds.add(pid);
            const relObj = personById.get(pid);
            if (relObj) {
              recordPersonIndexMention(
                buildPersonIndexName(relObj, formatDeceasedLifespan(relObj), hasHomonym(relObj)),
                person.id,
                false
              );
            }
          }
        }
      }
    }
    return {
      kind: blk.kind,
      plainText: blk.plainText,
      runs: parseHtmlInlineRuns(htmlWithCallouts),
      ...(isFirstProse ? { dropCap: true } : {}),
      ...(blkPlaceIds.size > 0 ? { mentionedPlaceIds: [...blkPlaceIds] } : {}),
      ...(blkPersonIds.size > 0 ? { mentionedPersonIds: [...blkPersonIds] } : {}),
    };
  });

  return {
    biographyParagraphs,
    narrativeLeadTitle,
    narrativeBlocks,
    inlineExhibits,
    actuallyEmbeddedMediaIds,
  };
}

export function compileDossierChronologicalEvents(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly personEvents: readonly ArchiveEvent[];
    readonly personNarratives: readonly Narrative[];
    readonly isPrimarySubject: (e: ArchiveEvent) => boolean;
    readonly registerPersonSource: (sid: string) => number | null;
  }
): readonly BookIrEventItem[] {
  const { person, personEvents, personNarratives, isPrimarySubject, registerPersonSource } = params;
  const {
    prepared: { scopedPersonIds, personById, placeById, sourceById },
    hasHomonym,
    placeMentionMatcher,
    searchablePlaceIdsByLowerName,
    collectPlaceHierarchyIds,
    recordPlacePersonLink,
    recordPersonIndexMention,
  } = ctx;

  // Chronological life events (own lifetime filtered + explicit posthumous estate/burial guard)
  const birthYr = extractEdtfYear(person.birth_edtf);
  const deathYr = extractEdtfYear(person.death_edtf);
  const ownTimelineEvents = personEvents.filter((ev) => {
    const y = extractEdtfYear(ev.edtf_date) ?? ev.year;
    if (birthYr && typeof y === 'number' && y < birthYr - 1) {
      return false;
    }
    if (deathYr && typeof y === 'number' && y > deathYr) {
      const myRole = (ev.participants ?? []).find((pt) => pt.person_id === person.id)?.role ?? '';
      const isEstateOrBurial =
        myRole === 'estate' ||
        (isPrimarySubject(ev) &&
          /\b(?:probate|estate|will|appraisement|burial|interment|reinterment|redeemed)\b/i.test(
            `${ev.title ?? ''} ${ev.summary ?? ''}`
          ));
      return isEstateOrBurial;
    }
    return true;
  });
  const dedupedEvents = deduplicateChronologicalEvents(ownTimelineEvents);

  const irEvents: BookIrEventItem[] = dedupedEvents.map((ev) => {
    const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
    const placeObj = ev.place_id ? placeById.get(ev.place_id) : undefined;
    const rawPlaceName = placeObj?.name ?? '';
    const cleanPlName = rawPlaceName
      ? restoreNordicPlaceDiacritics(typographize(rawPlaceName.replace(/\s*\([^)]*\)/g, '').trim()))
      : '';
    const baseCounty = cleanPlName.replace(/\s+County$/i, '').trim();

    let evTitle = normalizeEventTitleProse(ev.title ?? ev.summary ?? ev.category ?? 'Recorded event', {
      cleanPlaceName: cleanPlName,
      baseCounty,
      restoreNordicDiacritics: true,
    });
    const evYr = extractEdtfYear(ev.edtf_date) ?? ev.year;
    if (deathYr && typeof evYr === 'number' && evYr > deathYr + 1 && !/posthumous|estate/i.test(evTitle)) {
      evTitle = `${evTitle} (posthumous estate record)`;
    }
    const baseCity = cleanPlName.replace(/,\s*D\.C\.$/i, '').trim();
    const hasExplicitTitleLocality =
      /\b(?:in|at|near|from|to)\s+[A-Z][A-Za-z.'’() -]+,\s*[A-Z][A-Za-z.'’ -]+/.test(evTitle) ||
      /\bin\s+London\b/i.test(evTitle) ||
      /\bBattle of\s+[A-Z][A-Za-z’' -]+\s+in\s+[A-Z]/.test(evTitle);
    const showPlace =
      Boolean(cleanPlName) &&
      !hasExplicitTitleLocality &&
      !evTitle.toLowerCase().includes(cleanPlName.toLowerCase()) &&
      !(baseCounty && baseCounty.length >= 4 && evTitle.toLowerCase().includes(baseCounty.toLowerCase())) &&
      !(baseCity && baseCity.length >= 5 && evTitle.toLowerCase().includes(baseCity.toLowerCase()));

    const evPlaceIdSet = new Set<string>(
      hasExplicitTitleLocality ? [] : collectPlaceHierarchyIds(ev.place_id)
    );
    if (placeMentionMatcher) {
      for (const em of placeMentionMatcher.findMatches(evTitle)) {
        for (const plId of searchablePlaceIdsByLowerName.get(em.key) ?? []) {
          for (const ancId of collectPlaceHierarchyIds(plId)) {
            evPlaceIdSet.add(ancId);
          }
        }
      }
    }
    for (const epId of evPlaceIdSet) {
      recordPlacePersonLink(epId, person.id);
    }

    const evCites: number[] = [];
    for (const srcRef of ev.sources ?? []) {
      const num = registerPersonSource(srcRef.source_id);
      if (num !== null && !evCites.includes(num)) {
        evCites.push(num);
      }
    }
    const evPlaceIds = [...evPlaceIdSet];
    const renderedRowText = `${evTitle} ${showPlace ? cleanPlName : ''}`;
    const renderedRowLow = renderedRowText.toLowerCase();
    const isNamedInRenderedRow = (relObj: Person): boolean => {
      const fullClean = cleanPersonDisplayName(relObj.full_name);
      const strippedNick = fullClean.replace(/\s+“[^”]+”/g, '').trim();
      for (const surf of [fullClean, strippedNick]) {
        if (!surf) continue;
        const escSurf = surf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`\\b${escSurf}(?=$|[^A-Za-z])`, 'i').test(renderedRowText)) {
          return true;
        }
      }
      const givenFirst = cleanPersonDisplayName(relObj.given_name || '')
        .replace(/“[^”]*”/g, '')
        .trim()
        .split(/\s+/)[0]
        ?.toLowerCase();
      const surLow = (relObj.surname ?? '').trim().toLowerCase();
      if (givenFirst && givenFirst.length >= 3 && surLow && surLow.length >= 3) {
        const escGiv = givenFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const escSur = surLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Require word-bounded given name followed within 0-2 tokens (or shared "given and X surname") by word-bounded surname
        if (
          new RegExp(`\\b${escGiv}\\b(?:\\s+(?:[a-z.]+|“[^”]+”)){0,2}\\s+\\b${escSur}\\b`, 'i').test(
            renderedRowLow
          )
        ) {
          return true;
        }
      }
      return false;
    };
    const evPartPids: string[] = [];
    for (const pt of ev.participants ?? []) {
      if (pt.person_id !== person.id && scopedPersonIds.has(pt.person_id)) {
        const relObj = personById.get(pt.person_id);
        if (relObj && isNamedInRenderedRow(relObj)) {
          evPartPids.push(pt.person_id);
          recordPersonIndexMention(
            buildPersonIndexName(relObj, formatDeceasedLifespan(relObj), hasHomonym(relObj)),
            person.id,
            false
          );
        }
      }
    }
    const bestConfRank = Math.max(
      0,
      ...(ev.sources ?? [])
        .filter((s) => {
          const sObj = sourceById.get(s.source_id);
          return sObj ? !isDraftPlaceholderSource(sObj) : true;
        })
        .map((s) => {
          const c = (s.confidence ?? 'high').toLowerCase();
          return c === 'high' || c === 'confirmed' ? 3 : c === 'medium' || c === 'inferred' ? 2 : 1;
        })
    );
    const bestConfStr =
      bestConfRank >= 3 ? 'high' : bestConfRank === 2 ? 'medium' : (ev.sources?.[0]?.confidence ?? 'low');
    const badge = formatConfidenceBadge(bestConfStr);

    return {
      id: ev.id,
      kind: ev.category ?? ev.event_kind ?? 'event',
      dateLabel: dateStr,
      sortYear: extractEdtfYear(ev.edtf_date),
      placeName: rawPlaceName || undefined,
      description: ev.summary ?? ev.title,
      titleLabel: evTitle,
      placeLabel: showPlace ? cleanPlName : undefined,
      confidenceTier: badge.tier,
      confidenceLabel: badge.label as 'Confirmed' | 'Inferred' | 'Possible',
      citationIndices: evCites,
      ...(evPlaceIds.length > 0 ? { placeIds: evPlaceIds } : {}),
      ...(evPartPids.length > 0 ? { participantPersonIds: evPartPids } : {}),
    };
  });

  // Capture place mentions in narratives as well
  if (placeMentionMatcher && personNarratives.length > 0) {
    const narJoined = personNarratives.map((n) => n.body_md).join(' ');
    const seenMatched = new Set<string>();
    for (const m of placeMentionMatcher.findMatches(narJoined)) {
      if (!m.key || seenMatched.has(m.key)) continue;
      seenMatched.add(m.key);
      for (const plId of searchablePlaceIdsByLowerName.get(m.key) ?? []) {
        recordPlacePersonLink(plId, person.id);
      }
    }
  }

  return irEvents;
}
