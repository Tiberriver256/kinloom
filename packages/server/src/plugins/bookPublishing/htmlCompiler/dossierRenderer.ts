import type { MediaItem, Person } from '@kinloom/core';
import {
  cleanArchivalCaptionText,
  formatUniquePlateMeta,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import {
  comparePeopleChronologically,
  deduplicateChronologicalEvents,
  lookupImageDimensions,
  type SelectedInlineProofExhibit,
  selectInlineBiographyProofMedia,
  selectPersonNarratives,
} from '../bookDataModel.js';
import {
  normalizeSingleNewlineMarkdownParagraphs,
  type RenderedNarrativeBlock,
  renderMarkdownBlocksWithProofs,
  splitOversizedOpeningMarkdownParagraph,
  stripMarkdownToPlain,
  trimTextToClauseBoundary,
} from '../bookMarkdownProofs.js';
import {
  formatCompactNoteRefs,
  formatConfidenceBadge,
  normalizeEventTitleProse,
  sanitizePortraitRailText,
} from '../bookPersonFormatting.js';
import {
  escapeHtml,
  formatArchivalDate,
  pluralize,
  toRomanLower,
  toRomanUpper,
  typographize,
} from '../bookTypography.js';
import { countWrappedTextLines, type HtmlBookCompileContext } from './context.js';
import { buildStubDossierEnrichment, emitDossierContinuationIndexAndPlates } from './dossierContinuation.js';
import {
  estimateOpenerMainProofExhibitPt,
  estimateRailProofExhibitPt,
  renderInlineProofExhibitHtml,
} from './proofExhibits.js';

const NON_SUBJECT_ROLES = new Set(['parent', 'spouse', 'child', 'sibling', 'household', 'witness']);
const CITE_REF_OPEN_TAG = '<sup class="cite-ref">';
const CITE_REF_CLOSE_TAG = '</sup>';
const RE_BIRTH_TITLE = /\b(?:birth|born|baptis)/i;
const RE_DEATH_TITLE = /\b(?:death|died|burial|assassination)/i;
const RE_YEAR_4 = /(\d{4})/;
const RE_CROPPED_PAREN = /\s*\(\s*cropped(?:\s+[a-z]+)?\s*\)/gi;
const RE_MARRIAGE_TITLE = /\bmarri/i;
const RE_MD_TABLE_LINE = /^\s*\|/;
const RE_MD_HR_LINE = /^\s*---+$/;

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

function findFirstCiteRefEndIndex(html: string, fn: number): number {
  const fnStr = String(fn);
  const fnLen = fnStr.length;
  let pos = html.indexOf(CITE_REF_OPEN_TAG);
  while (pos !== -1) {
    const innerStart = pos + CITE_REF_OPEN_TAG.length;
    const nextLt = html.indexOf('<', innerStart);
    if (nextLt === -1) return -1;
    if (html.startsWith(CITE_REF_CLOSE_TAG, nextLt)) {
      let idx = html.indexOf(fnStr, innerStart);
      while (idx !== -1 && idx + fnLen <= nextLt) {
        const leftOk = idx === innerStart || !isAsciiWordCode(html.charCodeAt(idx - 1));
        const rightOk = idx + fnLen === nextLt || !isAsciiWordCode(html.charCodeAt(idx + fnLen));
        if (leftOk && rightOk) {
          return nextLt + CITE_REF_CLOSE_TAG.length;
        }
        idx = html.indexOf(fnStr, idx + 1);
      }
    }
    pos = html.indexOf(CITE_REF_OPEN_TAG, nextLt + 1);
  }
  return -1;
}

/**
 * Emits the complete HTML biographical dossier for one person (opener leaf, optional
 * balanced continuation leaves, index/gazetteer cross-references, and exhibition plates),
 * returning the number of primary media items associated with the person.
 */
export function emitHtmlPersonDossier(
  ctx: HtmlBookCompileContext,
  chapterTitle: string,
  person: Person
): number {
  const {
    opts,
    archive,
    entities,
    isAllowedImageUri,
    getFormattedSource,
    registerSource,
    citedSourcesOrdered,
    kinship,
    generationalModel,
    pages,
    pushPage,
    trimGeom,
    dossierBodyPageByPersonId,
    dossierPageIndicesByPersonId,
    allDossierDisplayedMediaIds,
  } = ctx;
  const { scopedPersonIds } = archive;
  const {
    eventsByPersonId,
    primaryMediaByPersonId: mediaByPersonId,
    mediaById,
    mediaBySourceId,
    mediaIdsByFile,
    dedicatedNarrativesByPersonId,
    sharedNarrativesByPersonId,
  } = entities;
  const {
    isNarrowPortraitTrim,
    isCompactLandscapeTrim,
    isTallPortraitTrim,
    liveContentHeightPt,
    railInnerWidthPt,
    mainWidthPt,
    railGapPt,
    railLabelPt,
    railMaxBudgetPt,
    mainMaxBudgetPt,
  } = trimGeom;

  ctx.globalDossierNum += 1;
  const dossierNum = ctx.globalDossierNum;
  const cleanName = ctx.getCleanDisplayName(person);
  const lifespan = ctx.getLifespan(person);
  const gen = generationalModel.displayGenerationByPersonId.get(person.id) ?? 1;
  const personEvents = eventsByPersonId.get(person.id) ?? [];
  const dedicatedNars = dedicatedNarrativesByPersonId.get(person.id);
  const personNarratives =
    dedicatedNars && dedicatedNars.length > 0
      ? dedicatedNars
      : (sharedNarrativesByPersonId.get(person.id) ?? selectPersonNarratives(person.id, []));
  const personMedia = mediaByPersonId.get(person.id) ?? [];

  // Primary portrait cameo (portrait first, else renderable person.portrait_url)
  const cameoMedia =
    personMedia.find((m) => m.kind === 'portrait' && isAllowedImageUri(m.file)) ??
    (person.portrait_url && isAllowedImageUri(person.portrait_url)
      ? ({
          id: `portrait-${person.id}`,
          file: person.portrait_url,
          caption: `${cleanName}`,
          kind: 'portrait',
        } as MediaItem)
      : undefined);
  if (cameoMedia) {
    allDossierDisplayedMediaIds.add(cameoMedia.id);
    for (const id of mediaIdsByFile.get(cameoMedia.file) ?? []) {
      allDossierDisplayedMediaIds.add(id);
    }
  }

  // Vital records extraction
  const cleanNameLow = cleanName.toLowerCase();
  const isPrimarySubject = (e: (typeof personEvents)[number]): boolean => {
    const myPt = e.participants.find((pt) => pt.person_id === person.id);
    if (myPt?.role) {
      if (myPt.role === 'principal' || myPt.role === 'subject' || myPt.role === 'primary') return true;
      if (NON_SUBJECT_ROLES.has(myPt.role)) return false;
    }
    return e.title.toLowerCase().includes(cleanNameLow);
  };
  const birthEv = personEvents.find(
    (e) =>
      isPrimarySubject(e) && ((e.category ?? '').toLowerCase() === 'birth' || RE_BIRTH_TITLE.test(e.title))
  );
  const deathEv = personEvents.find(
    (e) =>
      isPrimarySubject(e) && ((e.category ?? '').toLowerCase() === 'death' || RE_DEATH_TITLE.test(e.title))
  );
  const birthPlaceTypo = ctx.getTypographizedPlaceFullName(birthEv?.place_id);
  const deathPlaceTypo = ctx.getTypographizedPlaceFullName(deathEv?.place_id);

  const firstPlaceId = personEvents.find((e) => e.place_id)?.place_id;
  const primaryPlaceTypo = ctx.getTypographizedPlaceFullName(firstPlaceId);

  const birthDateFmt = formatArchivalDate(person.birth_edtf);
  const deathDateFmt = formatArchivalDate(person.death_edtf);
  const birthLine =
    birthDateFmt && birthPlaceTypo ? `${birthDateFmt} · ${birthPlaceTypo}` : birthDateFmt || birthPlaceTypo;
  const deathLine =
    deathDateFmt && deathPlaceTypo ? `${deathDateFmt} · ${deathPlaceTypo}` : deathDateFmt || deathPlaceTypo;

  // Compute exact `.dossier-banner` height (accounting for 2-line flex wrap on narrow/long names)
  const nameFontPt = isNarrowPortraitTrim ? 16 : 19;
  const nameLinePt = nameFontPt * 1.15;
  const lifeFontPt = isNarrowPortraitTrim ? 9.2 : 10.5;
  const lifeLinePt = lifeFontPt * 1.22;
  const bannerNamePlain = `${dossierNum}. ${cleanName}`;
  const bannerLifePlain = `Generation ${toRomanUpper(gen)} · ${lifespan}`;
  const estBannerNameW = bannerNamePlain.length * 0.53 * nameFontPt;
  const estBannerLifeW = bannerLifePlain.length * 0.49 * lifeFontPt;
  const bannerChromePt = (isNarrowPortraitTrim ? 4.5 + 6.5 : 6.0 + 9.0) + 0.75;
  const bannerPt =
    estBannerNameW + 10 + estBannerLifeW <= mainWidthPt
      ? nameLinePt + bannerChromePt
      : Math.max(1, Math.ceil(estBannerNameW / mainWidthPt)) * nameLinePt + 4.0 + lifeLinePt + bannerChromePt;

  // Exact `.dossier-main` block height estimators (calibrated for ragged-right `text-wrap: pretty` + drop cap)
  const proseFontPt = isNarrowPortraitTrim ? 9.4 : 10.0;
  const proseLinePt = isNarrowPortraitTrim ? 14.15 : 15.05;
  const proseCpl = Math.max(22, Math.floor(mainWidthPt / (0.535 * proseFontPt)));
  const subheadCpl = Math.max(18, Math.floor(mainWidthPt / (0.62 * 8.6)));
  const quoteFontPt = isNarrowPortraitTrim ? 8.8 : 9.3;
  const quoteLinePt = isNarrowPortraitTrim ? 12.8 : 13.5;
  const quoteCpl = Math.max(18, Math.floor(Math.max(90, mainWidthPt - 22) / (0.5 * quoteFontPt)));

  const estimateSubheadPt = (text: string): number => 11.5 + countWrappedTextLines(text, subheadCpl) * 11.3;
  const estimateMainBlockPt = (blk: RenderedNarrativeBlock): number => {
    if (blk.kind === 'heading') {
      return estimateSubheadPt(blk.plainText);
    }
    if (blk.kind === 'blockquote') {
      return 11.5 + countWrappedTextLines(blk.plainText, quoteCpl) * quoteLinePt;
    }
    return countWrappedTextLines(`Indent ${blk.plainText}`, proseCpl) * proseLinePt;
  };

  // Collect bio_summary & narrative structured blocks
  const narrativeHtmlBlocks: string[] = [];
  const plainNarrativeLines: string[] = [];
  let usedDropCap = false;
  let bioSummaryPt = 0;

  const bioText =
    'bio_summary' in person && typeof person.bio_summary === 'string' ? person.bio_summary.trim() : '';
  if (bioText) {
    const bioStructured = renderMarkdownBlocksWithProofs(bioText, { dropCapFirst: true });
    narrativeHtmlBlocks.push(...bioStructured.map((b) => b.html));
    bioSummaryPt = bioStructured.reduce((acc, b) => acc + estimateMainBlockPt(b), 0);
    usedDropCap = bioStructured.length > 0;
    plainNarrativeLines.push(stripMarkdownToPlain(bioText));
  }

  // Parse primary narrative blocks FIRST so inline narrative footnotes register before event-only footnotes
  const primaryNar = personNarratives[0];
  let allNarStructuredBlocks: RenderedNarrativeBlock[] = [];
  if (primaryNar) {
    const citeNums = primaryNar.source_ids
      .map((sid) => registerSource(sid))
      .filter((n): n is number => n !== null);
    const citeSup = citeNums.length > 0 ? citeNums.toSorted((a, b) => a - b).join(',') : undefined;
    const rawFilteredMd = primaryNar.body_md
      .split(/\r?\n/)
      .filter((ln) => !RE_MD_TABLE_LINE.test(ln) && !RE_MD_HR_LINE.test(ln))
      .join('\n');
    const unfusedMd = normalizeSingleNewlineMarkdownParagraphs(restoreNordicPlaceDiacritics(rawFilteredMd));
    const preparedMd = (() => {
      if (primaryNar.subject_person_id !== person.id) {
        return unfusedMd;
      }
      const minEventReserveEstimatePt = personEvents.length === 0 ? 0 : isCompactLandscapeTrim ? 38.0 : 58.0;
      const availFirstParaPt = Math.max(
        120,
        mainMaxBudgetPt - bannerPt - bioSummaryPt - 36.0 - minEventReserveEstimatePt
      );
      const maxFirstParaLines = Math.max(7, Math.floor(availFirstParaPt / proseLinePt));
      const maxOpeningParaPlainChars = Math.max(320, (maxFirstParaLines - 1) * proseCpl);
      return splitOversizedOpeningMarkdownParagraph(unfusedMd, maxOpeningParaPlainChars, {
        mode: 'balanced-markdown',
      });
    })();
    allNarStructuredBlocks = renderMarkdownBlocksWithProofs(preparedMd, {
      dropCapFirst: !usedDropCap,
      citeSuperscript: citeSup,
      resolveFootnote: (sid) => registerSource(sid),
      stripLeadingH1: true,
    });
  }

  // Pre-filter, deduplicate, and pre-format ALL chronological life events up front so exact wrapped
  // row heights and Full-Fit Override budgets match the rendered DOM 1-to-1!
  const birthYrMatch = person.birth_edtf ? RE_YEAR_4.exec(person.birth_edtf) : null;
  const personBirthYear = birthYrMatch ? Number(birthYrMatch[1]) : null;
  const ownTimelineEvents = personBirthYear
    ? personEvents.filter((ev) => {
        const evStartMatch = ev.edtf_date ? RE_YEAR_4.exec(ev.edtf_date) : null;
        const evStartYear = evStartMatch ? Number(evStartMatch[1]) : ev.year;
        if (typeof evStartYear === 'number' && evStartYear < personBirthYear - 1) return false;
        return true;
      })
    : personEvents;
  const dedupedEvents = deduplicateChronologicalEvents(ownTimelineEvents);

  const evDateColPt = isNarrowPortraitTrim ? 56.16 : 80.64;
  const evGapPt = isNarrowPortraitTrim ? 5.0 : 8.0;
  const evBadgeWidthPt = isNarrowPortraitTrim ? 45.0 : 53.0;
  const evDescWidthPt = Math.max(70, mainWidthPt - evDateColPt - 2 * evGapPt - evBadgeWidthPt);
  const evFontPt = isNarrowPortraitTrim ? 8.1 : 8.6;
  const evLinePt = isNarrowPortraitTrim ? 10.85 : 11.95;
  const evDescCpl = Math.max(12, Math.floor(evDescWidthPt / (0.52 * evFontPt)));
  const evDateCpl = isNarrowPortraitTrim ? 13 : 17;
  const evDateLinePt = isNarrowPortraitTrim ? 9.0 : 10.0;
  const evPadBorderPt = isNarrowPortraitTrim ? 6.2 : 7.6;
  const timelineHeadPt = 7.0 + railLabelPt;
  const overflowNoticePt =
    4.0 +
    countWrappedTextLines(
      'Additional life events continue on p. 999 (99 additional events recorded).',
      Math.max(20, Math.floor(mainWidthPt / 3.85))
    ) *
      10.4;

  const formattedEvents = dedupedEvents.map((ev) => {
    const dateStr = formatArchivalDate(ev.edtf_date) || 'Undated';
    const placeDisp = ctx.getEventPlaceDisplay(ev.place_id);
    const { placeName, cleanPlName, baseCounty } = placeDisp;
    const plainTitle = typographize(ev.title);
    const evTitle = normalizeEventTitleProse(plainTitle, {
      cleanPlaceName: cleanPlName,
      baseCounty,
      alreadyTypographized: true,
    });
    const evTitleLow = evTitle.toLowerCase();
    const showPlace =
      Boolean(cleanPlName) &&
      !evTitleLow.includes(placeDisp.cleanPlNameLow) &&
      !(baseCounty.length >= 4 && evTitleLow.includes(placeDisp.baseCountyLow));
    const citeNums: number[] = [];
    const evSources = ev.sources;
    for (let si = 0; si < evSources.length; si += 1) {
      const s = evSources[si];
      if (!s) continue;
      const num = registerSource(s.source_id);
      if (num !== null) citeNums.push(num);
    }
    const compactRefs = citeNums.length > 0 ? formatCompactNoteRefs(citeNums) : '';
    const badge = formatConfidenceBadge(evSources[0]?.confidence);
    const html = `<div class="event-row">
          <span class="event-date">${escapeHtml(dateStr)}</span>
          <span class="event-desc">${escapeHtml(evTitle)}${showPlace ? ` — <span class="event-place">${escapeHtml(cleanPlName)}</span>` : ''}${compactRefs ? `<sup class="cite-ref">${compactRefs}</sup>` : ''}</span>
          <span class="conf-badge conf-${badge.tier}">${badge.label}</span>
        </div>`;

    const plainTitleLow = plainTitle === evTitle ? evTitleLow : plainTitle.toLowerCase();
    const plainSuffix =
      placeName && !plainTitleLow.includes(placeDisp.placeNameLow)
        ? ` — ${placeDisp.typographizedPlaceName}`
        : '';
    const plainLine = `• ${dateStr}: ${plainTitle}${plainSuffix}`;

    const fullDescForWrap = `${evTitle}${showPlace ? ` — ${cleanPlName}` : ''}${compactRefs ? ` ${compactRefs}` : ''}`;
    const descLines = countWrappedTextLines(fullDescForWrap, evDescCpl);
    const dateLines = countWrappedTextLines(dateStr, evDateCpl);
    const rowPt = Math.max(dateLines * evDateLinePt, descLines * evLinePt) + evPadBorderPt;

    return {
      html,
      plainLine,
      citeNums,
      rowPt,
    };
  });

  // Solve trim-aware `openingBlockCount`
  let openingBlockCount = 0;
  let openingProsePt = bioSummaryPt;
  const continuationBioBlocks: RenderedNarrativeBlock[] = [];
  let continuationBioTitle = '';

  if (primaryNar && allNarStructuredBlocks.length > 0) {
    const titleDuplicatesPerson = primaryNar.title.toLowerCase().includes(cleanName.toLowerCase());
    const syntheticTitlePt =
      !titleDuplicatesPerson && allNarStructuredBlocks[0]?.kind !== 'heading'
        ? estimateSubheadPt(typographize(primaryNar.title))
        : 0;

    // Group blocks into atomic [optional-headings..., proseBlock] units so headings never orphan
    const atomicUnits: Array<{
      readonly endIndex: number;
      readonly unitPt: number;
      readonly plainLen: number;
    }> = [];
    {
      let pendingPt = 0;
      for (let bi = 0; bi < allNarStructuredBlocks.length; bi += 1) {
        const blk = allNarStructuredBlocks[bi];
        if (!blk) continue;
        const bPt = estimateMainBlockPt(blk);
        if (blk.kind === 'heading') {
          pendingPt += bPt;
        } else {
          atomicUnits.push({
            endIndex: bi + 1,
            unitPt: pendingPt + bPt,
            plainLen: blk.plainText.length,
          });
          pendingPt = 0;
        }
      }
    }

    const totalAllEventsPt =
      formattedEvents.length > 0 ? timelineHeadPt + formattedEvents.reduce((acc, e) => acc + e.rowPt, 0) : 0;
    const totalAllBioProsePt =
      bioSummaryPt + syntheticTitlePt + atomicUnits.reduce((acc, u) => acc + u.unitPt, 0);
    const hasAnyInlineProofCandidate =
      allNarStructuredBlocks.some((b) => b.proofRefs.length > 0) ||
      personMedia.some((m) => m.id !== cameoMedia?.id && m.kind !== 'portrait' && isAllowedImageUri(m.file));

    if (
      atomicUnits.length > 0 &&
      !hasAnyInlineProofCandidate &&
      bannerPt + totalAllBioProsePt + totalAllEventsPt <= mainMaxBudgetPt
    ) {
      // Full-biography absorption override: every paragraph and every event fits on the opener!
      const lastUnit = atomicUnits[atomicUnits.length - 1];
      openingBlockCount = lastUnit ? lastUnit.endIndex : 0;
      openingProsePt = totalAllBioProsePt;
    } else if (atomicUnits.length > 0) {
      const minEventsReserveCount = Math.min(2, formattedEvents.length);
      const minTimelineReservePt =
        formattedEvents.length === 0
          ? 0
          : timelineHeadPt +
            formattedEvents.slice(0, minEventsReserveCount).reduce((acc, e) => acc + e.rowPt, 0) +
            (formattedEvents.length > minEventsReserveCount ? overflowNoticePt : 0);
      const hardProseMaxPt = mainMaxBudgetPt - bannerPt - minTimelineReservePt;
      const thirdParaTargetCapPt = formattedEvents.length > 4 ? 405 : 475;
      const maxProseUnits = isTallPortraitTrim ? 3 : 2;

      let curPt = bioSummaryPt + syntheticTitlePt;
      let acceptedUnits = 0;
      for (let ui = 0; ui < atomicUnits.length; ui += 1) {
        const unit = atomicUnits[ui];
        if (!unit) continue;
        if (acceptedUnits === 0) {
          if (bioSummaryPt > 0 && curPt + unit.unitPt > hardProseMaxPt) {
            break;
          }
          curPt += unit.unitPt;
          openingBlockCount = unit.endIndex;
          acceptedUnits += 1;
          continue;
        }
        if (acceptedUnits >= maxProseUnits) {
          break;
        }
        const unitCapPt =
          acceptedUnits >= 2 ? Math.min(hardProseMaxPt, thirdParaTargetCapPt) : hardProseMaxPt;
        if (curPt + unit.unitPt > unitCapPt) {
          break;
        }
        // Anti-orphan guard for 3rd paragraph on Quarto: never strand a single tiny trailing paragraph alone
        if (acceptedUnits === 2 && primaryNar.subject_person_id === person.id) {
          const remUnits = atomicUnits.slice(ui + 1);
          if (remUnits.length === 1 && (remUnits[0]?.plainLen ?? 0) < 380) {
            break;
          }
        }
        curPt += unit.unitPt;
        openingBlockCount = unit.endIndex;
        acceptedUnits += 1;
      }
      openingProsePt = acceptedUnits > 0 ? curPt : bioSummaryPt;
    } else {
      // Edge case: narrative contained only a heading
      openingBlockCount = bioSummaryPt === 0 ? Math.min(1, allNarStructuredBlocks.length) : 0;
    }

    while (openingBlockCount > 1 && allNarStructuredBlocks[openingBlockCount - 1]?.kind === 'heading') {
      openingBlockCount -= 1;
    }

    const openingBlocks = allNarStructuredBlocks.slice(0, openingBlockCount);
    if (openingBlocks.length > 0) {
      if (!titleDuplicatesPerson && openingBlocks[0]?.kind !== 'heading') {
        narrativeHtmlBlocks.push(
          `<h4 class="bio-subhead">${escapeHtml(typographize(primaryNar.title))}</h4>`
        );
        plainNarrativeLines.push(typographize(primaryNar.title));
      }
      narrativeHtmlBlocks.push(...openingBlocks.map((b) => b.html));
      usedDropCap = true;
      for (const b of openingBlocks) {
        if (b.plainText) {
          plainNarrativeLines.push(b.plainText);
        }
      }
    }
    if (primaryNar.subject_person_id === person.id && allNarStructuredBlocks.length > openingBlockCount) {
      continuationBioTitle = typographize(primaryNar.title);
      continuationBioBlocks.push(...allNarStructuredBlocks.slice(openingBlockCount));
    }
  }

  // Select & classify inline primary-source proof imagery linked to this biography's footnotes!
  const proofSelection = selectInlineBiographyProofMedia({
    personId: person.id,
    blocks: allNarStructuredBlocks,
    openingBlockCount,
    personMedia,
    mediaById,
    mediaBySourceId,
    cameoMediaId: cameoMedia?.id,
    hasPortraitCameo: Boolean(cameoMedia),
    isRenderableUri: isAllowedImageUri,
    maxContinuationExhibits: 2,
    imageDimensionsByFile: opts.imageDimensionsByFile,
  });

  // Exact `.dossier-rail` point-height solver: portrait cameo + wrapped vitals + wrapped kinship + rail exhibit
  const parents = kinship.parentsOf.get(person.id) ?? [];
  const spouses = kinship.spousesOf.get(person.id) ?? [];
  const rawChildren = kinship.childrenOf.get(person.id) ?? [];
  const children =
    rawChildren.length <= 1
      ? rawChildren
      : rawChildren.toSorted((a, b) => comparePeopleChronologically(a, b));

  const maxCameoMetaChars = isNarrowPortraitTrim || isCompactLandscapeTrim ? 88 : 118;
  const maxCameoCapChars = isNarrowPortraitTrim || isCompactLandscapeTrim ? 138 : 176;
  const cameoMeta = cameoMedia
    ? trimTextToClauseBoundary(
        sanitizePortraitRailText(
          formatUniquePlateMeta(cameoMedia.caption, cameoMedia.date_edtf, cameoMedia.provenance).replace(
            RE_CROPPED_PAREN,
            ''
          )
        ),
        maxCameoMetaChars,
        false,
        { mode: 'basic' }
      )
    : '';
  const cleanCameoCap = cameoMedia
    ? trimTextToClauseBoundary(
        sanitizePortraitRailText(cleanArchivalCaptionText(cameoMedia.caption).replace(RE_CROPPED_PAREN, '')),
        maxCameoCapChars,
        false,
        { mode: 'basic' }
      )
    : '';
  const portraitPt = (() => {
    if (!cameoMedia) return 0;
    const innerCameoW = Math.max(60, railInnerWidthPt - (isNarrowPortraitTrim ? 8.0 : 11.0));
    const maxCameoImgH = isNarrowPortraitTrim ? 87.84 : isCompactLandscapeTrim ? 118.8 : 147.6;
    const cameoDims = lookupImageDimensions(cameoMedia.file, opts.imageDimensionsByFile);
    const cameoImgH =
      (cameoDims
        ? Math.min(maxCameoImgH, innerCameoW / Math.max(0.45, cameoDims.aspectRatio))
        : maxCameoImgH) + 1.0;
    const cameoCapFull = `${cleanCameoCap}${cameoMeta ? ` · ${cameoMeta}` : ''}.`;
    const capFontPt = isNarrowPortraitTrim ? 6.8 : 7.5;
    const capLinePt = isNarrowPortraitTrim ? 8.6 : 9.9;
    const capCpl = Math.max(12, Math.floor(innerCameoW / (0.5 * capFontPt)));
    const capLines = countWrappedTextLines(cameoCapFull, capCpl);
    return (
      (isNarrowPortraitTrim ? 8.0 : 11.0) +
      cameoImgH +
      (isNarrowPortraitTrim ? 3.0 : 4.0) +
      capLines * capLinePt
    );
  })();

  const vitalTdWidthPt = Math.max(48, railInnerWidthPt - (isNarrowPortraitTrim ? 36.0 : 44.64));
  const vitalFontPt = isNarrowPortraitTrim ? 7.7 : 8.3;
  const vitalLinePt = isNarrowPortraitTrim ? 10.0 : 11.4;
  const vitalCpl = Math.max(10, Math.floor(vitalTdWidthPt / (0.5 * vitalFontPt)));
  const activeVitalStrings: string[] = [];
  if (birthLine) activeVitalStrings.push(birthLine);
  if (deathLine) activeVitalStrings.push(deathLine);
  if (!birthLine && !deathLine) activeVitalStrings.push(lifespan);
  if (!birthLine && primaryPlaceTypo) activeVitalStrings.push(primaryPlaceTypo);
  const railVitalPt =
    railLabelPt +
    activeVitalStrings.reduce((acc, s) => acc + countWrappedTextLines(s, vitalCpl) * vitalLinePt + 4.2, 0);

  const kinFontPt = isNarrowPortraitTrim ? 7.6 : 8.2;
  const kinLinePt = isNarrowPortraitTrim ? 9.9 : 11.3;
  const kinItemMarginPt = isNarrowPortraitTrim ? 1.2 : 2.0;
  const kinGroupHeadPt = 11.2 + (isNarrowPortraitTrim ? 3.5 : 5.0);
  const kinCpl = Math.max(14, Math.floor(railInnerWidthPt / (0.5 * kinFontPt)));

  const estimateKinEntryPt = (rel: Person, prefix = ''): number => {
    const rName = ctx.getCleanDisplayName(rel);
    const rLife = ctx.getLifespan(rel).replace('Dates unknown', '');
    const pgSuffix = scopedPersonIds.has(rel.id) ? ' p.\u00A0999' : '';
    const plain = `${prefix ? `${prefix} ` : ''}${rName}${rLife ? ` (${rLife})` : ''}${pgSuffix}`;
    return countWrappedTextLines(plain, kinCpl) * kinLinePt + kinItemMarginPt;
  };

  const adoptParents = parents.filter((p) => (p.lineage_group ?? '').toLowerCase().includes('adopt'));
  const bioParents = parents.filter((p) => !(p.lineage_group ?? '').toLowerCase().includes('adopt'));
  const parentGroupCount =
    parents.length === 0 ? 0 : adoptParents.length > 0 && bioParents.length > 0 ? 2 : 1;
  const railParentsPt =
    parentGroupCount * kinGroupHeadPt + parents.reduce((acc, p) => acc + estimateKinEntryPt(p), 0);

  const spouseWithDates = spouses.map((s) => {
    const mEv = personEvents.find(
      (e) =>
        ((e.category ?? '').toLowerCase() === 'marriage' || RE_MARRIAGE_TITLE.test(e.title)) &&
        (e.participants.some((pt) => pt.person_id === s.id) ||
          e.title.toLowerCase().includes(ctx.getCleanDisplayName(s).toLowerCase()))
    );
    const mDate = mEv?.edtf_date ? formatArchivalDate(mEv.edtf_date) : '';
    const marriagePt = mDate ? countWrappedTextLines(`m. ${mDate}`, kinCpl) * 9.8 : 0;
    return { spouse: s, mDate, itemPt: estimateKinEntryPt(s) + marriagePt };
  });
  const railSpousesPt =
    spouseWithDates.length > 0 ? kinGroupHeadPt + spouseWithDates.reduce((acc, x) => acc + x.itemPt, 0) : 0;

  const childItemPts = children.map((c, ci) => estimateKinEntryPt(c, `${toRomanLower(ci + 1)}.`));
  const estimateChildrenGroupPt = (shownCount: number): number => {
    if (children.length === 0) return 0;
    let pt = kinGroupHeadPt;
    for (let i = 0; i < shownCount; i += 1) {
      pt += childItemPts[i] ?? 0;
    }
    if (shownCount < children.length) {
      const morePlain = `+${children.length - shownCount} additional children recorded`;
      pt += countWrappedTextLines(morePlain, kinCpl) * kinLinePt + kinItemMarginPt;
    }
    return pt;
  };

  const hasAnyKin = parents.length > 0 || spouses.length > 0 || children.length > 0;
  const railBaseBeforeChildrenPt =
    (cameoMedia ? portraitPt + railGapPt : 0) +
    railVitalPt +
    (hasAnyKin ? railGapPt + railLabelPt + railParentsPt + railSpousesPt : 0);

  const minChildrenWithRailProof = Math.min(
    children.length,
    isNarrowPortraitTrim ? 4 : isCompactLandscapeTrim ? 3 : 5
  );
  const railExhibitPt =
    !cameoMedia && proofSelection.openerRailExhibit
      ? estimateRailProofExhibitPt(proofSelection.openerRailExhibit, trimGeom)
      : Number.POSITIVE_INFINITY;
  const canFitOpenerRailProof =
    !cameoMedia &&
    Boolean(proofSelection.openerRailExhibit) &&
    railBaseBeforeChildrenPt + estimateChildrenGroupPt(minChildrenWithRailProof) + railExhibitPt <=
      railMaxBudgetPt;
  const activeOpenerRailExhibit =
    canFitOpenerRailProof && proofSelection.openerRailExhibit ? proofSelection.openerRailExhibit : undefined;

  // Solve dynamic `maxRailChildren` strictly within the remaining `.dossier-rail` point budget
  const remainingRailForChildrenPt =
    railMaxBudgetPt - railBaseBeforeChildrenPt - (activeOpenerRailExhibit ? railExhibitPt : 0);
  const editorialChildCap = isNarrowPortraitTrim || isCompactLandscapeTrim ? 7 : isTallPortraitTrim ? 14 : 9;
  let maxRailChildren = 0;
  let omitChildOverflowLine = false;
  if (children.length > 0) {
    let fitted = -1;
    for (let k = Math.min(children.length, editorialChildCap); k >= 0; k -= 1) {
      if (estimateChildrenGroupPt(k) <= remainingRailForChildrenPt) {
        fitted = k;
        break;
      }
    }
    if (fitted >= 0) {
      maxRailChildren = fitted;
    } else {
      maxRailChildren = 0;
      omitChildOverflowLine = true;
    }
  }

  // If rail exhibit couldn't fit in a tall left rail, promote it gracefully to the right main column!
  const candidateMainExhibit =
    proofSelection.openerMainExhibit ??
    (!canFitOpenerRailProof && !cameoMedia ? (proofSelection.openerRailExhibit ?? undefined) : undefined);

  const candidateMainExhibitPt = candidateMainExhibit
    ? estimateOpenerMainProofExhibitPt(candidateMainExhibit, trimGeom)
    : Number.POSITIVE_INFINITY;
  const minEventsForMainProofCount = Math.min(2, formattedEvents.length);
  const minEventsForMainProofPt =
    formattedEvents.length === 0
      ? 0
      : timelineHeadPt +
        formattedEvents.slice(0, minEventsForMainProofCount).reduce((acc, e) => acc + e.rowPt, 0) +
        (formattedEvents.length > minEventsForMainProofCount ? overflowNoticePt : 0);
  const canFitOpenerMainProof =
    Boolean(candidateMainExhibit) &&
    bannerPt + openingProsePt + proseLinePt + candidateMainExhibitPt + minEventsForMainProofPt <=
      mainMaxBudgetPt;
  const promotedMainToCont: SelectedInlineProofExhibit[] =
    !canFitOpenerMainProof && candidateMainExhibit && continuationBioBlocks.length > 0
      ? [
          {
            ...candidateMainExhibit,
            placement: 'continuation-inline',
            afterBlockIndex: openingBlockCount,
          },
        ]
      : [];
  let seqFig = 1;
  const renumberedRailExhibit = activeOpenerRailExhibit
    ? { ...activeOpenerRailExhibit, figNum: seqFig++ }
    : undefined;
  const activeOpenerMainExhibit =
    canFitOpenerMainProof && candidateMainExhibit ? { ...candidateMainExhibit, figNum: seqFig++ } : undefined;
  const renumberedContinuationExhibits = [...promotedMainToCont, ...proofSelection.continuationExhibits].map(
    (ex) => ({
      ...ex,
      figNum: seqFig++,
    })
  );
  const actuallyEmbeddedMediaIds = new Set<string>();
  if (renumberedRailExhibit) actuallyEmbeddedMediaIds.add(renumberedRailExhibit.media.id);
  if (activeOpenerMainExhibit) actuallyEmbeddedMediaIds.add(activeOpenerMainExhibit.media.id);
  for (const ex of renumberedContinuationExhibits) {
    actuallyEmbeddedMediaIds.add(ex.media.id);
  }
  for (const id of actuallyEmbeddedMediaIds) {
    allDossierDisplayedMediaIds.add(id);
  }

  // Dynamic `visibleEvents` solver with Full-Fit Override
  const usedMainBeforeEventsPt =
    bannerPt + openingProsePt + (activeOpenerMainExhibit ? proseLinePt + candidateMainExhibitPt : 0);
  const remainingEventsBudgetPt = mainMaxBudgetPt - usedMainBeforeEventsPt;
  let maxVisibleEvents = 0;

  if (formattedEvents.length > 0) {
    const fullFitEventsPt = timelineHeadPt + formattedEvents.reduce((acc, e) => acc + e.rowPt, 0);
    if (fullFitEventsPt <= remainingEventsBudgetPt) {
      maxVisibleEvents = formattedEvents.length;
    } else {
      let runningRowsPt = 0;
      let kFit = 0;
      for (let i = 0; i < formattedEvents.length; i += 1) {
        const evItem = formattedEvents[i];
        if (!evItem) continue;
        if (timelineHeadPt + runningRowsPt + evItem.rowPt + overflowNoticePt > remainingEventsBudgetPt) {
          break;
        }
        runningRowsPt += evItem.rowPt;
        kFit = i + 1;
      }
      const splitHardCap = isTallPortraitTrim
        ? activeOpenerMainExhibit
          ? 9
          : 16
        : isCompactLandscapeTrim
          ? activeOpenerMainExhibit
            ? 4
            : 6
          : activeOpenerMainExhibit
            ? 5
            : 10;
      maxVisibleEvents = Math.min(kFit, splitHardCap);
      // Anti-runt tail split when there is no continuation prose to share the overflow leaf
      const remCount = formattedEvents.length - maxVisibleEvents;
      if (continuationBioBlocks.length === 0 && remCount > 0 && remCount < 4 && maxVisibleEvents > 3) {
        maxVisibleEvents = Math.max(3, formattedEvents.length - 4);
      }
    }
  }

  const visibleFormattedEvents = formattedEvents.slice(0, maxVisibleEvents);
  const overflowFormattedEvents = formattedEvents.slice(maxVisibleEvents);
  const eventRowsHtml = visibleFormattedEvents.map((e) => e.html);
  const overflowEventRowsHtml = overflowFormattedEvents.map((e) => e.html);
  const plainEventLines = visibleFormattedEvents.map((e) => e.plainLine);

  const pageFootnotes: string[] = [];
  const seenPageFn = new Set<number>();
  for (const e of visibleFormattedEvents) {
    for (const num of e.citeNums) {
      if (!seenPageFn.has(num)) {
        seenPageFn.add(num);
        const src = citedSourcesOrdered[num - 1];
        if (src) {
          pageFootnotes.push(`${num}. ${getFormattedSource(src).text}`);
        }
      }
    }
  }

  // Structured Kinship Block (resolve already-emitted or out-of-scope folios eagerly; keep `{{PG:id}}` only for forward refs)
  const renderKinshipEntry = (rel: Person, prefix = ''): string => {
    const rName = ctx.getCleanDisplayName(rel);
    const rLife = ctx.getLifespan(rel).replace('Dates unknown', '');
    const knownPg = dossierBodyPageByPersonId.get(rel.id);
    const pgHtml =
      knownPg !== undefined ? `p.\u00A0${knownPg}` : scopedPersonIds.has(rel.id) ? `{{PG:${rel.id}}}` : '';
    return `<p class="kinship-item">${prefix ? `<em>${prefix}</em> ` : ''}${escapeHtml(rName)}${rLife ? ` (${escapeHtml(rLife)})` : ''}<span class="kinship-pg">${pgHtml}</span></p>`;
  };

  const kinshipHtml = hasAnyKin
    ? `<div>
              <div class="rail-section-label">Documented Kinship</div>
              ${(() => {
                if (parents.length === 0) return '';
                if (adoptParents.length > 0 && bioParents.length > 0) {
                  return `<div class="kinship-group"><span class="kinship-role">Biological Parents</span>${bioParents.map((p) => renderKinshipEntry(p)).join('')}</div>
                    <div class="kinship-group"><span class="kinship-role">Adoptive Parents</span>${adoptParents.map((p) => renderKinshipEntry(p)).join('')}</div>`;
                }
                return `<div class="kinship-group"><span class="kinship-role">Parents</span>${parents.map((p) => renderKinshipEntry(p)).join('')}</div>`;
              })()}
              ${
                spouseWithDates.length > 0
                  ? `<div class="kinship-group"><span class="kinship-role">${spouseWithDates.length === 1 ? 'Spouse' : 'Spouses'}</span>${spouseWithDates
                      .map(({ spouse: s, mDate }) => {
                        const entry = renderKinshipEntry(s);
                        return mDate
                          ? `${entry.slice(0, -4)}<span style="display:block;font-size:7.4pt;font-style:italic;color:#6B6458;margin-left:2pt;">m. ${escapeHtml(mDate)}</span></p>`
                          : entry;
                      })
                      .join('')}</div>`
                  : ''
              }
              ${(() => {
                if (children.length === 0) return '';
                if (omitChildOverflowLine && maxRailChildren === 0) {
                  return `<div class="kinship-group"><span class="kinship-role">Children (${children.length} recorded)</span></div>`;
                }
                return `<div class="kinship-group"><span class="kinship-role">Children (${children.length})</span>${children
                  .slice(0, maxRailChildren)
                  .map((c, ci) => renderKinshipEntry(c, `${toRomanLower(ci + 1)}.`))
                  .join('')}${
                  children.length > maxRailChildren
                    ? `<p class="kinship-item"><em>+${children.length - maxRailChildren} additional children recorded</em></p>`
                    : ''
                }</div>`;
              })()}
            </div>`
    : '';

  const portraitHtml = cameoMedia
    ? `<div class="portrait-bay">
            <div class="portrait-crop-frame"><img src="${escapeHtml(cameoMedia.file)}" alt="${escapeHtml(cleanCameoCap)}" /></div>
            <p class="portrait-caption" style="overflow-wrap:anywhere;word-break:break-word;">${escapeHtml(cleanCameoCap)}${cameoMeta ? `<span class="middot">·</span>${escapeHtml(cameoMeta)}` : ''}.</p>
          </div>`
    : '';

  // Compute estimated single-page opener height to detect sparse stub-person dossiers (< 38% live height)
  const estRailUsedPt =
    railBaseBeforeChildrenPt +
    (children.length > 0
      ? omitChildOverflowLine && maxRailChildren === 0
        ? kinGroupHeadPt
        : estimateChildrenGroupPt(maxRailChildren)
      : 0) +
    (renumberedRailExhibit ? railExhibitPt : 0);
  const estVisibleEventsPt =
    visibleFormattedEvents.length > 0
      ? timelineHeadPt +
        visibleFormattedEvents.reduce((acc, e) => acc + e.rowPt, 0) +
        (overflowFormattedEvents.length > 0 ? overflowNoticePt : 0)
      : overflowFormattedEvents.length > 0 && remainingEventsBudgetPt >= 22
        ? overflowNoticePt
        : 0;
  const estMainUsedPt =
    bannerPt +
    openingProsePt +
    estVisibleEventsPt +
    (activeOpenerMainExhibit ? proseLinePt + candidateMainExhibitPt : 0);
  const estOpenerFillRatio = Math.max(estRailUsedPt, estMainUsedPt) / Math.max(1, liveContentHeightPt);

  let stubLeadParaHtml = '';
  let stubArchivalContextHtml = '';

  if (continuationBioBlocks.length === 0 && overflowEventRowsHtml.length === 0 && estOpenerFillRatio < 0.38) {
    const stubResult = buildStubDossierEnrichment({
      ctx,
      chapterTitle,
      person,
      cleanName,
      lifespan,
      gen,
      parents,
      spouses,
      children,
      personEvents,
      dedupedEvents,
      narrativeHtmlBlocks,
      plainNarrativeLines,
      estMainUsedPt,
      proseCpl,
      proseLinePt,
    });
    stubLeadParaHtml = stubResult.stubLeadParaHtml;
    stubArchivalContextHtml = stubResult.stubArchivalContextHtml;
  }

  const dossierHtml = `<div class="dossier-grid">
        <aside class="dossier-rail">
          ${portraitHtml}
          <div>
            <div class="rail-section-label">Vital Record Ledger</div>
            <table class="vital-table">
              ${birthLine ? `<tr><th>Born</th><td>${escapeHtml(birthLine)}</td></tr>` : ''}
              ${deathLine ? `<tr><th>Died</th><td>${escapeHtml(deathLine)}</td></tr>` : ''}
              ${!birthLine && !deathLine ? `<tr><th>Span</th><td>${escapeHtml(lifespan)}</td></tr>` : ''}
              ${!birthLine && primaryPlaceTypo ? `<tr><th>Place</th><td>${escapeHtml(primaryPlaceTypo)}</td></tr>` : ''}
            </table>
          </div>
          ${kinshipHtml}
          ${renumberedRailExhibit ? renderInlineProofExhibitHtml(renumberedRailExhibit, 'rail', trimGeom) : ''}
        </aside>
        <div class="dossier-main">
          <div class="dossier-banner">
            <h2 class="dossier-name">${dossierNum}. ${escapeHtml(cleanName)}</h2>
            <span class="dossier-lifespan">Generation ${toRomanUpper(gen)}<span class="middot">·</span>${escapeHtml(lifespan)}</span>
          </div>
          ${stubLeadParaHtml}
          ${(() => {
            if (!activeOpenerMainExhibit || narrativeHtmlBlocks.length === 0)
              return narrativeHtmlBlocks.join('\n');
            const tag = ` <span class="fig-callout">(see Fig.\u00A0${activeOpenerMainExhibit.figNum})</span>`;
            let placed = false;
            const out = narrativeHtmlBlocks.map((h) => {
              if (placed || !h.includes('<sup class="cite-ref">')) return h;
              for (const fn of activeOpenerMainExhibit.footnoteNums) {
                const endIdx = findFirstCiteRefEndIndex(h, fn);
                if (endIdx !== -1) {
                  placed = true;
                  return `${h.slice(0, endIdx)}${tag}${h.slice(endIdx)}`;
                }
              }
              return h;
            });
            return out.join('\n');
          })()}
          ${
            eventRowsHtml.length > 0
              ? `<div class="timeline-ledger-wrap">
                  <div class="rail-section-label">Chronological Life Events</div>
                  ${eventRowsHtml.join('\n')}
                  ${overflowFormattedEvents.length > 0 ? `<p style="margin:4pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;">Additional life events continue on p.\u00A0{{EVENTS_PG}} (${pluralize(overflowFormattedEvents.length, 'additional event')} recorded).</p>` : ''}
                </div>`
              : overflowFormattedEvents.length > 0 && remainingEventsBudgetPt >= 22
                ? `<p style="margin:6pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;">Chronological life events continue on p.\u00A0{{EVENTS_PG}} (${pluralize(overflowFormattedEvents.length, 'documented event')} recorded).</p>`
                : ''
          }
          ${activeOpenerMainExhibit ? renderInlineProofExhibitHtml(activeOpenerMainExhibit, 'opener', trimGeom) : ''}
          ${stubArchivalContextHtml}
        </div>
      </div>`;

  const sortedFootnotes =
    pageFootnotes.length <= 1
      ? pageFootnotes
      : pageFootnotes.toSorted((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10)).slice(0, 5);

  const dossierPageIdx = pages.length;
  const dossierRef = pushPage({
    kind: 'biography',
    sectionTitle: chapterTitle,
    heading: `${dossierNum}. ${cleanName}`,
    subtitle: lifespan,
    lines: [
      `Lifespan: ${lifespan}`,
      ...(primaryPlaceTypo ? [`Primary Place: ${primaryPlaceTypo}`] : []),
      ...(parents.length > 0
        ? [`Parents: ${parents.map((p) => ctx.getCleanDisplayName(p)).join(', ')}`]
        : []),
      ...(spouses.length > 0 ? [`Spouse: ${spouses.map((s) => ctx.getCleanDisplayName(s)).join(', ')}`] : []),
      ...plainNarrativeLines,
      ...(plainEventLines.length > 0 ? ['', 'Chronological Life Events:', ...plainEventLines] : []),
    ],
    footnotes: sortedFootnotes,
    htmlContent: dossierHtml,
    imageDataUri: cameoMedia?.file,
    imageCaption: cameoMedia?.caption,
  });

  dossierBodyPageByPersonId.set(person.id, dossierRef.bodyNum);
  dossierPageIndicesByPersonId.set(person.id, dossierPageIdx);

  emitDossierContinuationIndexAndPlates({
    ctx,
    chapterTitle,
    person,
    cleanName,
    lifespan,
    gen,
    dossierPageIdx,
    dossierRef,
    openingBlockCount,
    continuationBioTitle,
    continuationBioBlocks,
    overflowEventRowsHtml,
    renumberedContinuationExhibits,
    parents,
    spouses,
    children,
    personEvents,
    personNarratives,
    personMedia,
    cameoMedia,
    actuallyEmbeddedMediaIds,
  });

  return personMedia.length;
}
