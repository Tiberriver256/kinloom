import {
  type ArchiveEvent,
  formatDeceasedLifespan,
  type MediaItem,
  type Narrative,
  type Person,
} from '@kinloom/core';
import { cleanPersonDisplayName, cleanPlateTitle } from '../bookArchivalText.js';
import { packPhotoPlateChunks, stripHtmlToPlainText } from '../bookBackMatter.js';
import { isDraftPlaceholderSource } from '../bookCitations.js';
import {
  type ContinuationPagePlan,
  collectNormalizedAltNamesAndPlaces,
  collectPersonSiblings,
  filterExhibitionPhotoPlates,
  paginateBiographyContinuationPages,
  type SelectedInlineProofExhibit,
} from '../bookDataModel.js';
import {
  formatInlineProofCaption,
  type RenderedNarrativeBlock,
  trimTextToClauseBoundary,
} from '../bookMarkdownProofs.js';
import { formatVitalCoverageNote } from '../bookPersonFormatting.js';
import { escapeHtml, formatArchivalDate, pluralize, toRomanUpper, typographize } from '../bookTypography.js';
import { countWrappedTextLines, type HtmlBookCompileContext, type PushedPageRef } from './context.js';
import { renderInlineProofExhibitHtml } from './proofExhibits.js';

const CITE_REF_OPEN_TAG = '<sup class="cite-ref">';
const CITE_REF_CLOSE_TAG = '</sup>';

function isAsciiWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
  );
}

function findLastCiteRefEndIndex(html: string, fn: number): number {
  const fnStr = String(fn);
  const fnLen = fnStr.length;
  let lastEnd = -1;
  let pos = html.indexOf(CITE_REF_OPEN_TAG);
  while (pos !== -1) {
    const innerStart = pos + CITE_REF_OPEN_TAG.length;
    const nextLt = html.indexOf('<', innerStart);
    if (nextLt === -1) break;
    if (html.startsWith(CITE_REF_CLOSE_TAG, nextLt)) {
      let idx = html.indexOf(fnStr, innerStart);
      while (idx !== -1 && idx + fnLen <= nextLt) {
        const leftOk = idx === innerStart || !isAsciiWordCode(html.charCodeAt(idx - 1));
        const rightOk = idx + fnLen === nextLt || !isAsciiWordCode(html.charCodeAt(idx + fnLen));
        if (leftOk && rightOk) {
          lastEnd = nextLt + CITE_REF_CLOSE_TAG.length;
          break;
        }
        idx = html.indexOf(fnStr, idx + 1);
      }
    }
    pos = html.indexOf(CITE_REF_OPEN_TAG, nextLt + 1);
  }
  return lastEnd;
}

export interface StubEnrichmentParams {
  readonly ctx: HtmlBookCompileContext;
  readonly chapterTitle: string;
  readonly person: Person;
  readonly cleanName: string;
  readonly lifespan: string;
  readonly gen: number;
  readonly parents: readonly Person[];
  readonly spouses: readonly Person[];
  readonly children: readonly Person[];
  readonly personEvents: readonly ArchiveEvent[];
  readonly dedupedEvents: readonly ArchiveEvent[];
  readonly narrativeHtmlBlocks: readonly string[];
  readonly plainNarrativeLines: string[];
  readonly estMainUsedPt: number;
  readonly proseCpl: number;
  readonly proseLinePt: number;
}

export function buildStubDossierEnrichment(params: StubEnrichmentParams): {
  readonly stubLeadParaHtml: string;
  readonly stubArchivalContextHtml: string;
} {
  const {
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
  } = params;
  const {
    archive,
    entities,
    kinship,
    safeFullPersonById,
    safeFullParentsOf,
    safeFullChildrenOf,
    registerSource,
    getFormattedSource,
    trimGeom,
  } = ctx;
  const { scopedPersonIds, personById, placeById, sourceById } = archive;
  const { allLinkedMediaByPersonId: associatedStubMediaByPersonId, mentioningSubjectNarrativesByPersonId } =
    entities;
  const { isNarrowPortraitTrim, isTallPortraitTrim, mainWidthPt, railLabelPt, mainMaxBudgetPt } = trimGeom;

  let stubLeadParaHtml = '';
  let stubArchivalContextHtml = '';

  const fullParents = parents.length > 0 ? parents : (safeFullParentsOf.get(person.id) ?? []);
  const sortedSiblings = collectPersonSiblings({
    personId: person.id,
    parents: fullParents,
    childrenOf: kinship.childrenOf,
    safeFullChildrenOf,
  });

  const relatedNarratives = mentioningSubjectNarrativesByPersonId.get(person.id) ?? [];
  const relatedSubjects: Person[] = [];
  const seenRelatedSubjectIds = new Set<string>();
  for (const rn of relatedNarratives) {
    const sid = rn.subject_person_id;
    if (!sid || seenRelatedSubjectIds.has(sid)) continue;
    const sp = personById.get(sid) ?? safeFullPersonById.get(sid);
    if (sp) {
      seenRelatedSubjectIds.add(sid);
      relatedSubjects.push(sp);
    }
  }

  const associatedMedia = associatedStubMediaByPersonId.get(person.id) ?? [];
  const stubSourceIdsOrdered: string[] = [];
  const seenStubSourceIds = new Set<string>();
  const collectSourceId = (sid: string | null | undefined): void => {
    if (!sid || seenStubSourceIds.has(sid)) return;
    const srcObj = sourceById.get(sid);
    if (!srcObj || isDraftPlaceholderSource(srcObj)) return;
    seenStubSourceIds.add(sid);
    stubSourceIdsOrdered.push(sid);
  };
  for (const ev of personEvents) {
    for (const s of ev.sources) collectSourceId(s.source_id);
  }
  for (const m of associatedMedia) {
    collectSourceId(m.source_id);
  }
  if (stubSourceIdsOrdered.length < 2) {
    for (const rn of relatedNarratives) {
      for (const sid of rn.source_ids) {
        if (stubSourceIdsOrdered.length >= 3) break;
        collectSourceId(sid);
      }
    }
  }

  const hasGroundedStubContext =
    fullParents.length > 0 ||
    spouses.length > 0 ||
    children.length > 0 ||
    dedupedEvents.length > 0 ||
    stubSourceIdsOrdered.length > 0;

  if (!hasGroundedStubContext) {
    return { stubLeadParaHtml, stubArchivalContextHtml };
  }

  let remainingStubPt = Math.max(0, mainMaxBudgetPt - estMainUsedPt - 8.0);
  const formatRelativeRefHtml = (rel: Person): string => {
    const rName = escapeHtml(ctx.getCleanDisplayName(rel));
    const rLife = formatDeceasedLifespan(rel).replace('Dates unknown', '');
    const rLifePart = rLife ? ` (${escapeHtml(rLife)})` : '';
    const rPgPart = scopedPersonIds.has(rel.id) ? `<span class="kinship-pg">{{PG:${rel.id}}}</span>` : '';
    return `${rName}${rLifePart}${rPgPart}`;
  };

  const { altNamesClean, recordedPlaces } = collectNormalizedAltNamesAndPlaces({
    person,
    cleanName,
    personEvents,
    placeById,
    fallbackToPlaceName: false,
  });

  if (narrativeHtmlBlocks.length === 0 && remainingStubPt >= 56) {
    const sentences: string[] = [];
    const altClause =
      altNamesClean.length > 0
        ? ` (also recorded in archival registers as ${altNamesClean.map((a) => escapeHtml(a)).join(' and ')})`
        : '';
    const spanClause = lifespan && lifespan !== 'Dates unknown' ? ` (${escapeHtml(lifespan)})` : '';
    const placeClause = recordedPlaces[0] ? ` in ${escapeHtml(recordedPlaces[0])}` : '';
    if (fullParents.length > 0) {
      const parentRefs = fullParents.map((par) => formatRelativeRefHtml(par)).join(' and ');
      sentences.push(
        `<strong>${escapeHtml(cleanName)}</strong>${altClause}${spanClause} is documented in Generation ${toRomanUpper(gen)} of <em>${escapeHtml(chapterTitle)}</em>${placeClause} as the ${person.sex === 'F' ? 'daughter' : person.sex === 'M' ? 'son' : 'child'} of ${parentRefs}.`
      );
    } else {
      sentences.push(
        `<strong>${escapeHtml(cleanName)}</strong>${altClause}${spanClause} is documented in Generation ${toRomanUpper(gen)} of <em>${escapeHtml(chapterTitle)}</em>${placeClause}.`
      );
    }
    if (sortedSiblings.length > 0) {
      const inScopeSibCount = sortedSiblings.filter((s) => scopedPersonIds.has(s.id)).length;
      sentences.push(
        `Archival kinship records place ${escapeHtml(person.given_name || cleanName)} within a documented sibling household of ${pluralize(sortedSiblings.length + 1, 'child', 'children')}${inScopeSibCount > 0 ? ` (${pluralize(inScopeSibCount, 'sibling dossier')} cross-referenced in this volume)` : ''}.`
      );
    }
    if (relatedSubjects.length > 0) {
      const relLinks = relatedSubjects
        .slice(0, 3)
        .map((sp) => formatRelativeRefHtml(sp))
        .join(' and ');
      sentences.push(
        `Extended household narrative and primary-record analysis appear in the biographical ${relatedSubjects.length === 1 ? 'dossier' : 'dossiers'} of ${relLinks}.`
      );
    }
    const leadInner = sentences.join(' ');
    const leadPlain = stripHtmlToPlainText(leadInner);
    const estLeadPt = countWrappedTextLines(leadPlain, proseCpl) * proseLinePt + 6.0;
    if (estLeadPt <= remainingStubPt) {
      stubLeadParaHtml = `<p class="bio-para bio-para-opening">${leadInner}</p>`;
      plainNarrativeLines.push(leadPlain);
      remainingStubPt -= estLeadPt;
    }
  }

  // Structured Archival Record & Kinship Context ledger rows
  const contextRows: Array<{
    readonly label: string;
    readonly valueHtml: string;
    readonly plain: string;
  }> = [];
  const lineageVal = `${escapeHtml(chapterTitle)}<span class="middot">·</span>Generation ${toRomanUpper(gen)}${
    altNamesClean.length > 0
      ? `<span class="middot">·</span>Recorded variants: ${altNamesClean.map((a) => `<em>${escapeHtml(a)}</em>`).join(', ')}`
      : ''
  }`;
  contextRows.push({
    label: 'Lineage',
    valueHtml: lineageVal,
    plain: stripHtmlToPlainText(lineageVal),
  });

  if (fullParents.length > 0) {
    const pHtml = fullParents.map((par) => formatRelativeRefHtml(par)).join('<span class="middot">·</span>');
    contextRows.push({
      label: 'Parentage',
      valueHtml: pHtml,
      plain: stripHtmlToPlainText(pHtml),
    });
  }

  if (sortedSiblings.length > 0) {
    const maxShownSibs = isTallPortraitTrim ? 7 : 5;
    const shownSibs = sortedSiblings.slice(0, maxShownSibs);
    const remSibs = sortedSiblings.length - shownSibs.length;
    const sibHtml = `${shownSibs.map((s) => formatRelativeRefHtml(s)).join('<span class="middot">·</span>')}${
      remSibs > 0 ? ` <em>(+${pluralize(remSibs, 'additional documented sibling')})</em>` : ''
    }`;
    contextRows.push({
      label: 'Siblings',
      valueHtml: sibHtml,
      plain: stripHtmlToPlainText(sibHtml),
    });
  }

  if (spouses.length > 0 || children.length > 0) {
    const parts: string[] = [];
    if (spouses.length > 0) {
      parts.push(`Spouse: ${spouses.map((s) => formatRelativeRefHtml(s)).join(', ')}`);
    }
    if (children.length > 0) {
      const shownCh = children.slice(0, 5);
      parts.push(
        `Children (${children.length}): ${shownCh.map((c) => formatRelativeRefHtml(c)).join(', ')}${
          children.length > 5 ? ` (+${children.length - 5} more)` : ''
        }`
      );
    }
    const famHtml = parts.join('<span class="middot">·</span>');
    contextRows.push({
      label: 'Household',
      valueHtml: famHtml,
      plain: stripHtmlToPlainText(famHtml),
    });
  }

  if (recordedPlaces.length > 0) {
    const locHtml = recordedPlaces
      .slice(0, 3)
      .map((pl) => escapeHtml(pl))
      .join('<span class="middot">·</span>');
    contextRows.push({
      label: 'Localities',
      valueHtml: locHtml,
      plain: recordedPlaces.slice(0, 3).join(' · '),
    });
  }

  const vitalCoverageNote = formatVitalCoverageNote(person);
  const statusParts = [
    pluralize(dedupedEvents.length, 'chronological life event'),
    pluralize(stubSourceIdsOrdered.length, 'cited archival source'),
    ...(associatedMedia.length > 0
      ? [pluralize(associatedMedia.length, 'linked documentary record scan')]
      : []),
  ];
  const statusHtml = `${escapeHtml(statusParts.join(' · '))}. <em>${escapeHtml(vitalCoverageNote)}</em>`;
  contextRows.push({
    label: 'Status',
    valueHtml: statusHtml,
    plain: `${statusParts.join(' · ')}. ${vitalCoverageNote}`,
  });

  const ctxLabelWidthPt = isNarrowPortraitTrim ? 52.0 : 68.0;
  const ctxValWidthPt = Math.max(80, mainWidthPt - ctxLabelWidthPt - 8.0);
  const ctxFontPt = isNarrowPortraitTrim ? 7.9 : 8.4;
  const ctxLinePt = isNarrowPortraitTrim ? 11.1 : 12.0;
  const ctxValCpl = Math.max(16, Math.floor(ctxValWidthPt / (0.52 * ctxFontPt)));

  const acceptedCtxRowsHtml: string[] = [];
  let ctxBlockPt = 11.0 + railLabelPt;
  if (ctxBlockPt + 24.0 <= remainingStubPt) {
    for (const row of contextRows) {
      const rPt = countWrappedTextLines(row.plain, ctxValCpl) * ctxLinePt + 6.2;
      if (acceptedCtxRowsHtml.length > 0 && ctxBlockPt + rPt > remainingStubPt) {
        break;
      }
      if (ctxBlockPt + rPt <= remainingStubPt) {
        acceptedCtxRowsHtml.push(
          `<tr style="border-bottom:0.5pt solid #E3DCCD;"><th style="text-align:left;vertical-align:top;padding:3pt 8pt 3pt 0;width:${isNarrowPortraitTrim ? '0.72in' : '0.94in'};font-size:7.3pt;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#5C5549;">${escapeHtml(row.label)}</th><td style="vertical-align:top;padding:3pt 0;color:#1A1D23;">${row.valueHtml}</td></tr>`
        );
        ctxBlockPt += rPt;
      }
    }
  }

  let sourcesSubBlockHtml = '';
  if (acceptedCtxRowsHtml.length > 0) {
    remainingStubPt -= ctxBlockPt;
    // Render formatted Evidence Explained source citations + linked documentary record notes within remaining budget
    const citCpl = Math.max(20, Math.floor(mainWidthPt / (0.51 * (isNarrowPortraitTrim ? 7.7 : 8.1))));
    const citLinePt = isNarrowPortraitTrim ? 10.6 : 11.4;
    const citItemsHtml: string[] = [];
    let citUsedPt = 10.0 + railLabelPt;

    if (stubSourceIdsOrdered.length > 0 && citUsedPt + 22.0 <= remainingStubPt) {
      const maxStubCits = isTallPortraitTrim ? 5 : 3;
      for (const sid of stubSourceIdsOrdered.slice(0, maxStubCits)) {
        const srcObj = sourceById.get(sid);
        if (!srcObj) continue;
        const fnNum = registerSource(sid);
        const formattedSrc = getFormattedSource(srcObj, true);
        const prefixPlain = fnNum ? `Note ${fnNum} — ` : '';
        const itemPt = countWrappedTextLines(`${prefixPlain}${formattedSrc.text}`, citCpl) * citLinePt + 4.8;
        if (citUsedPt + itemPt > remainingStubPt) {
          break;
        }
        const noteBadgeHtml = fnNum
          ? `<span style="font-family:'DejaVu Sans Mono',monospace;font-size:7.1pt;font-weight:600;color:#1B2A4A;margin-right:5pt;">Note ${fnNum}</span>`
          : '';
        citItemsHtml.push(
          `<div style="padding:2.4pt 0;border-bottom:0.45pt solid #EAE3D5;font-size:${isNarrowPortraitTrim ? '7.7pt' : '8.1pt'};line-height:1.38;color:#2B2F36;">${noteBadgeHtml}${formattedSrc.html}</div>`
        );
        citUsedPt += itemPt;
      }
    }

    if (associatedMedia.length > 0 && citUsedPt + 24.0 <= remainingStubPt) {
      for (const m of associatedMedia.slice(0, isTallPortraitTrim ? 2 : 1)) {
        const cleanDocCap = trimTextToClauseBoundary(
          formatInlineProofCaption(m.caption || 'Archival record scan', 180),
          185,
          true,
          { mode: 'basic' }
        );
        const mPt = countWrappedTextLines(`Exhibit Scan — ${cleanDocCap}`, citCpl) * citLinePt + 4.8;
        if (citUsedPt + mPt > remainingStubPt) break;
        citItemsHtml.push(
          `<div style="padding:2.4pt 0;border-bottom:0.45pt solid #EAE3D5;font-size:${isNarrowPortraitTrim ? '7.6pt' : '8.0pt'};line-height:1.36;color:#3E3A34;"><span style="font-family:'DejaVu Sans Mono',monospace;font-size:7.0pt;font-weight:600;color:#8A6B3E;text-transform:uppercase;letter-spacing:0.06em;margin-right:5pt;">Archival Scan</span><em>${escapeHtml(cleanDocCap)}</em></div>`
        );
        citUsedPt += mPt;
      }
    }

    if (citItemsHtml.length > 0) {
      sourcesSubBlockHtml = `<div style="margin-top:10pt;">
                <div class="rail-section-label">Cited Archival Sources &amp; Documentary Evidence</div>
                ${citItemsHtml.join('\n')}
              </div>`;
    }

    stubArchivalContextHtml = `<div class="archival-context-ledger" style="margin-top:11pt;">
              <div class="rail-section-label">Archival Record &amp; Kinship Context</div>
              <table style="width:100%;border-collapse:collapse;font-size:${isNarrowPortraitTrim ? '7.9pt' : '8.4pt'};line-height:1.4;">
                ${acceptedCtxRowsHtml.join('\n')}
              </table>
              ${sourcesSubBlockHtml}
            </div>`;
  }

  return { stubLeadParaHtml, stubArchivalContextHtml };
}

export interface DossierContinuationAndPlatesParams {
  readonly ctx: HtmlBookCompileContext;
  readonly chapterTitle: string;
  readonly person: Person;
  readonly cleanName: string;
  readonly lifespan: string;
  readonly gen: number;
  readonly dossierPageIdx: number;
  readonly dossierRef: PushedPageRef;
  readonly openingBlockCount: number;
  readonly continuationBioTitle: string;
  readonly continuationBioBlocks: RenderedNarrativeBlock[];
  readonly overflowEventRowsHtml: readonly string[];
  readonly renumberedContinuationExhibits: readonly SelectedInlineProofExhibit[];
  readonly parents: readonly Person[];
  readonly spouses: readonly Person[];
  readonly children: readonly Person[];
  readonly personEvents: readonly ArchiveEvent[];
  readonly personNarratives: readonly Narrative[];
  readonly personMedia: readonly MediaItem[];
  readonly cameoMedia: MediaItem | undefined;
  readonly actuallyEmbeddedMediaIds: ReadonlySet<string>;
}

export function emitDossierContinuationIndexAndPlates(params: DossierContinuationAndPlatesParams): void {
  const {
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
  } = params;
  const {
    isAllowedImageUri,
    recordIndexTerm,
    pages,
    pushPage,
    trimGeom,
    searchablePlaceIdsByLowerName,
    placeMentionMatcher,
    placeBodyPagesMap,
    allDossierDisplayedMediaIds,
  } = ctx;
  const {
    isNarrowPortraitTrim,
    isCompactLandscapeTrim,
    previewGeom,
    liveContentHeightPt,
    liveContentWidthPt,
    contColCount,
    contColWidthPt,
    continuationCharsPerLine,
    contEventDescCharsPerLine,
  } = trimGeom;

  // Paginate remaining paragraphs + inline proof exhibits into balanced 2-column archival continuation leaves
  if (continuationBioBlocks.length > 0 || overflowEventRowsHtml.length > 0) {
    // Anchor "(see Fig. n)" directly after the sentence/note that cites each continuation exhibit
    for (const ex of renumberedContinuationExhibits) {
      if (ex.afterBlockIndex === undefined) continue;
      const ci = ex.afterBlockIndex - openingBlockCount;
      const blk = continuationBioBlocks[ci];
      const closeTag =
        blk?.kind === 'paragraph' && blk.html.endsWith('</p>')
          ? '</p>'
          : blk?.kind === 'blockquote' && blk.html.endsWith('</blockquote>')
            ? '</blockquote>'
            : null;
      if (!blk || !closeTag) continue;
      const tag = ` <span class="fig-callout">(see Fig. ${ex.figNum})</span>`;
      let anchored = false;
      for (const fn of ex.footnoteNums) {
        const endIdx = findLastCiteRefEndIndex(blk.html, fn);
        if (endIdx !== -1) {
          continuationBioBlocks[ci] = {
            ...blk,
            html: `${blk.html.slice(0, endIdx)}${tag}${blk.html.slice(endIdx)}`,
          };
          anchored = true;
          break;
        }
      }
      if (!anchored) {
        const mergedHtml = `${blk.html.slice(0, -closeTag.length)}${tag}${closeTag}`.replace(
          /<span class="fig-callout">\(see Figs?\.\s*([0-9,\s–]+)\)<\/span>\s*<span class="fig-callout">\(see Fig\.\s*(\d+)\)<\/span>/g,
          '<span class="fig-callout">(see Figs. $1, $2)</span>'
        );
        continuationBioBlocks[ci] = {
          ...blk,
          html: mergedHtml,
        };
      }
    }
    const contBannerPt =
      cleanName.length > (isNarrowPortraitTrim ? 18 : 26)
        ? isNarrowPortraitTrim
          ? 50
          : 58
        : isNarrowPortraitTrim
          ? 33
          : 38;
    const contSafetyPt = isCompactLandscapeTrim ? 18 : isNarrowPortraitTrim ? 20 : 28;
    const contMaxVerticalPt = Math.max(140, liveContentHeightPt - contBannerPt - contSafetyPt);
    const overflowEventRowHeightsPt = overflowEventRowsHtml.map((rowHtml) => {
      const plainRow = stripHtmlToPlainText(rowHtml);
      const descChars = Math.max(1, plainRow.length - 18);
      const lines = Math.max(1, Math.ceil(descChars / contEventDescCharsPerLine));
      return 7.5 + lines * 10.6;
    });
    const contPlans = paginateBiographyContinuationPages({
      continuationBlocks: continuationBioBlocks,
      blockIndexOffset: openingBlockCount,
      continuationExhibits: renumberedContinuationExhibits,
      overflowEventCount: overflowEventRowsHtml.length,
      maxPages: 28,
      maxColPt: contMaxVerticalPt * contColCount,
      charsPerColLine: continuationCharsPerLine,
      colCount: contColCount,
      maxVerticalPt: contMaxVerticalPt,
      contentHeightPt: liveContentHeightPt,
      contentWidthPt: liveContentWidthPt,
      colWidthPt: contColWidthPt,
      bannerPt: contBannerPt,
      isCompactHeight: isCompactLandscapeTrim,
      isNarrowPortrait: isNarrowPortraitTrim,
      overflowEventRowHeightsPt,
    });
    const expandedPlans: Array<{
      readonly items: ContinuationPagePlan['items'];
      readonly eventRows: readonly string[];
    }> = contPlans.map((plan) => {
      const evStart = plan.eventStartIndex ?? 0;
      const evCount = plan.eventCount ?? (plan.includeOverflowEvents ? overflowEventRowsHtml.length : 0);
      return {
        items: plan.items,
        eventRows: evCount > 0 ? overflowEventRowsHtml.slice(evStart, evStart + evCount) : [],
      };
    });
    expandedPlans.forEach((plan, cIdx) => {
      const renderedItems = plan.items.map((item) =>
        item.type === 'block'
          ? item.block.html
          : renderInlineProofExhibitHtml(item.exhibit, 'continuation', trimGeom)
      );
      const plainItems = plan.items.map((item) =>
        item.type === 'block'
          ? item.block.plainText
          : `Fig.\u00A0${item.exhibit.figNum}: ${formatInlineProofCaption(item.exhibit.media.caption)}`
      );
      const appendEventsHtml =
        plan.eventRows.length > 0
          ? `<div class="timeline-ledger-wrap timeline-ledger-cont" style="margin-top:${renderedItems.length > 0 ? '10pt' : '2pt'};">
                  <div class="rail-section-label">Chronological Life Events (continued)</div>
                  ${plan.eventRows.join('\n')}
                </div>`
          : '';
      const contRef = pushPage({
        kind: 'biography',
        sectionTitle: chapterTitle,
        heading: `${cleanName} — Biography (continued${expandedPlans.length > 1 ? ` · Part ${cIdx + 2}` : ''})`,
        subtitle: continuationBioTitle,
        lines: plainItems,
        footnotes: [],
        htmlContent: `<div class="dossier-banner">
              <h3 class="dossier-name">${escapeHtml(cleanName)} <span class="heading-continued">(continued)</span></h3>
              <span class="dossier-lifespan">Generation ${toRomanUpper(gen)}<span class="middot">·</span>${escapeHtml(lifespan)}</span>
            </div>
            ${renderedItems.length > 0 ? `<div class="bio-continuation-cols">${renderedItems.join('\n')}</div>` : ''}
            ${appendEventsHtml}`,
      });
      if (plan.eventRows.length > 0 && pages[dossierPageIdx]?.htmlContent?.includes('{{EVENTS_PG}}')) {
        const dp = pages[dossierPageIdx];
        if (dp?.htmlContent) {
          pages[dossierPageIdx] = {
            ...dp,
            htmlContent: dp.htmlContent.replaceAll('{{EVENTS_PG}}', String(contRef.bodyNum)),
          };
        }
      }
      recordIndexTerm('person', ctx.getPersonIndexName(person, lifespan), contRef.bodyNum, false);
    });
  }

  // Record person in Index (bold principal biography page!) + secondary kinship appearances
  const idxTerm = ctx.getPersonIndexName(person, lifespan);
  recordIndexTerm('person', idxTerm, dossierRef.bodyNum, true);
  for (const rel of parents) {
    recordIndexTerm(
      'person',
      ctx.getPersonIndexName(rel, formatDeceasedLifespan(rel)),
      dossierRef.bodyNum,
      false
    );
  }
  for (const rel of spouses) {
    recordIndexTerm(
      'person',
      ctx.getPersonIndexName(rel, formatDeceasedLifespan(rel)),
      dossierRef.bodyNum,
      false
    );
  }
  for (const rel of children) {
    recordIndexTerm(
      'person',
      ctx.getPersonIndexName(rel, formatDeceasedLifespan(rel)),
      dossierRef.bodyNum,
      false
    );
  }
  // Married-woman cross-reference under husband's surname (NGSQ Every-Name standard)
  if (person.sex === 'F' && spouses.length > 0) {
    const husbSurname = spouses[0]?.surname?.trim();
    const maidenClean = person.surname?.trim() ?? '';
    if (
      husbSurname &&
      maidenClean &&
      maidenClean.toLowerCase() !== 'unknown' &&
      maidenClean.toLowerCase() !== 'unk' &&
      husbSurname.toLowerCase() !== maidenClean.toLowerCase()
    ) {
      const marriedTerm = `${husbSurname}, ${cleanPersonDisplayName(person.given_name)} (${maidenClean})`;
      recordIndexTerm('person', marriedTerm, dossierRef.bodyNum, false);
    }
  }

  // Track place cross-references for Gazetteer (propagating up parent_id hierarchy)
  const recordPlaceRef = (startPlaceId: string | null | undefined) => {
    for (const curPlaceId of ctx.collectPlaceHierarchyIds(startPlaceId)) {
      let set = placeBodyPagesMap.get(curPlaceId);
      if (!set) {
        set = new Set<number>();
        placeBodyPagesMap.set(curPlaceId, set);
      }
      set.add(dossierRef.bodyNum);
    }
  };
  for (const ev of personEvents) {
    recordPlaceRef(ev.place_id);
  }
  // Also capture localities mentioned in this person's biographical narrative in O(T + K) via Aho-Corasick matcher
  if (placeMentionMatcher && personNarratives.length > 0) {
    const personNarPlain = personNarratives.map((n) => n.body_md).join(' ');
    if (personNarPlain.length > 0) {
      const seenMatchedLow = new Set<string>();
      for (const m of placeMentionMatcher.findMatches(personNarPlain)) {
        const matchedLow = m.key;
        if (!matchedLow || seenMatchedLow.has(matchedLow)) continue;
        seenMatchedLow.add(matchedLow);
        for (const pid of searchablePlaceIdsByLowerName.get(matchedLow) ?? []) {
          recordPlaceRef(pid);
        }
      }
    }
  }

  // Museum Exhibition Photo Plates (only for non-portrait or additional plates so we don't duplicate a lone cameo)
  const exhibitionPlates = filterExhibitionPhotoPlates({
    media: personMedia,
    isRenderableFile: isAllowedImageUri,
    embeddedMediaIds: actuallyEmbeddedMediaIds,
    cameoMediaId: cameoMedia?.id,
  });
  for (const m of exhibitionPlates) {
    allDossierDisplayedMediaIds.add(m.id);
  }
  const packedPersonPlates = packPhotoPlateChunks(exhibitionPlates, previewGeom, {
    fallbackTitlePrefix: `${cleanName} Archival Plate`,
  });
  for (const [pChunkIdx, packedChunk] of packedPersonPlates.entries()) {
    const chunk = packedChunk.items;
    const isSingle = packedChunk.layout === 'hero-1up';
    const plateCardsHtml = packedChunk.cards
      .map((card) => {
        const m = card.item;
        ctx.globalPlateNum += 1;
        const plateTitle = card.title || cleanPlateTitle(m.caption || `${cleanName} Archival Plate`);
        const heroContext =
          card.context ||
          `Archival photographic and documentary record associated with ${cleanName} (${lifespan}).`;
        if (isSingle) {
          return `<div class="plate-hero-grid">
                <div class="plate-mat-frame">
                  <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
                </div>
                <div class="plate-label">
                  <div class="plate-num">Plate ${ctx.globalPlateNum}</div>
                  <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                  <p class="plate-context">${escapeHtml(heroContext)}</p>
                  ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                  ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
                </div>
              </div>`;
        }
        return `<figure class="plate-card-inner">
              <div class="plate-mat-frame">
                <img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />
              </div>
              <figcaption class="plate-label">
                <div class="plate-num">Plate ${ctx.globalPlateNum}</div>
                <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                ${card.context ? `<p class="plate-context">${escapeHtml(card.context)}</p>` : ''}
                ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
              </figcaption>
            </figure>`;
      })
      .join('\n');

    const plateRef = pushPage({
      kind: 'photo-plate',
      sectionTitle: `${chapterTitle} · Archival Plates`,
      heading: pChunkIdx === 0 ? `Archival Plates — ${cleanName}` : 'Archival Plates (Continued)',
      subtitle:
        pChunkIdx === 0
          ? pluralize(chunk.length, 'exhibition archival plate')
          : `${cleanName} · ${pluralize(chunk.length, 'exhibition archival plate')}`,
      lines: chunk.map((m, idx) => {
        const meta = [
          m.date_edtf ? formatArchivalDate(m.date_edtf) : '',
          m.provenance ? typographize(m.provenance) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return `Plate ${ctx.globalPlateNum - chunk.length + idx + 1}: ${typographize(m.caption)}${meta ? ` (${meta})` : ''}`;
      }),
      footnotes: [],
      imageDataUri: chunk[0]?.file,
      imageCaption: chunk[0]?.caption,
      htmlContent: isSingle ? plateCardsHtml : `<div class="plate-multi-grid">${plateCardsHtml}</div>`,
    });
    recordIndexTerm('person', idxTerm, plateRef.bodyNum);
  }
}
