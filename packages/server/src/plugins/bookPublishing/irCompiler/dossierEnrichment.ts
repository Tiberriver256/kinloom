import type {
  ArchiveEvent,
  BookIrEventItem,
  BookIrExhibitionPlateCard,
  BookIrInlineExhibit,
  BookIrKinLink,
  BookIrLineageContext,
  BookIrMediaItem,
  BookIrNarrativeBlock,
  BookIrStubContext,
  BookIrStubSegment,
  MediaItem,
  Person,
} from '@kinloom/core';
import { cleanPersonDisplayName, cleanPlateTitle, formatUniquePlateMeta } from '../bookArchivalText.js';
import { splitArchivalPlateCaption } from '../bookBackMatter.js';
import { isDraftPlaceholderSource } from '../bookCitations.js';
import {
  collectNormalizedAltNamesAndPlaces,
  collectPersonSiblings,
  comparePeopleChronologically,
  filterExhibitionPhotoPlates,
  resolveMediaPersonIds,
} from '../bookDataModel.js';
import { buildDossierLineageContext } from '../bookLineageContext.js';
import { formatInlineProofCaption, trimTextToClauseBoundary } from '../bookMarkdownProofs.js';
import { formatVitalCoverageNote } from '../bookPersonFormatting.js';
import { formatArchivalDate, pluralize, toRomanLower, typographize } from '../bookTypography.js';
import type { BookIrCompileContext } from './context.js';
import { isIrRenderableImageFile, resolveMediaCropInsets } from './irHelpers.js';

export interface DossierKinshipAndSiblingsResult {
  readonly parents: readonly Person[];
  readonly spouses: readonly Person[];
  readonly children: readonly Person[];
  readonly fullParents: readonly Person[];
  readonly sortedAllSiblings: readonly Person[];
  readonly sortedFullSiblings: readonly Person[];
  readonly sortedHalfSiblings: readonly Person[];
  readonly parentLinks: readonly BookIrKinLink[];
  readonly spouseLinks: readonly BookIrKinLink[];
  readonly childLinks: readonly BookIrKinLink[];
  readonly siblingLinks: readonly BookIrKinLink[];
  readonly halfSiblingLinks: readonly BookIrKinLink[];
}

export function buildDossierKinshipAndSiblings(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly personEvents: readonly ArchiveEvent[];
  }
): DossierKinshipAndSiblingsResult {
  const { person, personEvents } = params;
  const {
    prepared: { scopedSortYears },
    parentsOf,
    spousesOf,
    childrenOf,
    safeFullParentsOf,
    safeFullChildrenOf,
    buildMinimalKinLink,
  } = ctx;

  const parents = parentsOf.get(person.id) ?? [];
  const spouses = spousesOf.get(person.id) ?? [];
  const rawChildren = childrenOf.get(person.id) ?? [];
  const children =
    rawChildren.length <= 1
      ? rawChildren
      : rawChildren.toSorted((a, b) => comparePeopleChronologically(a, b, scopedSortYears));

  const toKinLink = buildMinimalKinLink;

  const parentLinks =
    parents.length === 0
      ? []
      : parents.map((p) =>
          toKinLink(p, { isAdoptive: (p.lineage_group ?? '').toLowerCase().includes('adopt') })
        );
  const spouseLinks =
    spouses.length === 0
      ? []
      : spouses.map((s) => {
          if (s.is_living) {
            return toKinLink(s, { marriageDateLabel: undefined });
          }
          const sClean = ctx.getCleanDisplayName(s).toLowerCase();
          const mEv = personEvents.find(
            (e) =>
              ((e.category ?? '').toLowerCase() === 'marriage' || /\bmarri/i.test(e.title ?? '')) &&
              ((e.participants ?? []).some((pt) => pt.person_id === s.id) ||
                (e.title ?? '').toLowerCase().includes(sClean))
          );
          const mDate = mEv?.edtf_date ? formatArchivalDate(mEv.edtf_date) : undefined;
          return toKinLink(s, { marriageDateLabel: mDate || undefined });
        });
  const spouseIdSet = children.length > 0 && spouses.length > 1 ? new Set(spouses.map((s) => s.id)) : null;
  const soleSpouseId = spouses.length === 1 ? spouses[0]?.id : undefined;
  const childLinks =
    children.length === 0
      ? []
      : children.map((c, ci) => {
          const allCParents = parentsOf.get(c.id) ?? safeFullParentsOf.get(c.id) ?? [];
          let coParent: Person | undefined;
          for (let pi = 0; pi < allCParents.length; pi += 1) {
            const cp = allCParents[pi];
            if (cp && cp.id !== person.id) {
              coParent = cp;
              break;
            }
          }
          let coParentLabel: string | undefined;
          if (
            coParent &&
            (spouses.length > 1 ||
              (spouseIdSet ? !spouseIdSet.has(coParent.id) : coParent.id !== soleSpouseId))
          ) {
            coParentLabel = `with ${ctx.getCleanDisplayName(coParent)}`;
          } else if (!coParent && spouses.length > 0) {
            const anySpouseIsParent = spouses.some((sp) =>
              (childrenOf.get(sp.id) ?? safeFullChildrenOf.get(sp.id) ?? []).some((sc) => sc.id === c.id)
            );
            if (!anySpouseIsParent) {
              coParentLabel = 'by prior marriage';
            }
          }
          return toKinLink(c, { numeral: `${toRomanLower(ci + 1)}.`, coParentLabel });
        });

  // Compute full vs half-siblings for all dossiers (feeds both EPUB vital-box parity & stub kinship ledgers)
  const fullParents = parents.length > 0 ? parents : (safeFullParentsOf.get(person.id) ?? []);
  const sortedAllSiblings = collectPersonSiblings({
    personId: person.id,
    parents: fullParents,
    childrenOf,
    safeFullChildrenOf,
    sortYears: scopedSortYears,
  });
  let sortedFullSiblings: Person[];
  let sortedHalfSiblings: Person[];
  if (sortedAllSiblings.length === 0) {
    sortedFullSiblings = [];
    sortedHalfSiblings = [];
  } else {
    const myParentIdSet = new Set<string>();
    for (let pi = 0; pi < fullParents.length; pi += 1) {
      const p = fullParents[pi];
      if (p) myParentIdSet.add(p.id);
    }
    const myParentCount = myParentIdSet.size;
    sortedFullSiblings = [];
    sortedHalfSiblings = [];
    for (let si = 0; si < sortedAllSiblings.length; si += 1) {
      const sib = sortedAllSiblings[si] as Person;
      const sibParents = parentsOf.get(sib.id) ?? safeFullParentsOf.get(sib.id) ?? [];
      let sharedCount = 0;
      let hasUnshared = false;
      for (let pi = 0; pi < sibParents.length; pi += 1) {
        const sp = sibParents[pi];
        if (!sp) continue;
        if (myParentIdSet.has(sp.id)) {
          sharedCount += 1;
        } else {
          hasUnshared = true;
        }
      }
      const isHalf =
        myParentCount >= 2 && sibParents.length >= 2
          ? sharedCount < 2
          : hasUnshared && myParentCount >= 1 && (myParentCount >= 2 || sibParents.length >= 2);
      if (isHalf) {
        sortedHalfSiblings.push(sib);
      } else {
        sortedFullSiblings.push(sib);
      }
    }
  }
  const siblingLinks = sortedFullSiblings.length === 0 ? [] : sortedFullSiblings.map((s) => toKinLink(s));
  const halfSiblingLinks = sortedHalfSiblings.length === 0 ? [] : sortedHalfSiblings.map((s) => toKinLink(s));

  return {
    parents,
    spouses,
    children,
    fullParents,
    sortedAllSiblings,
    sortedFullSiblings,
    sortedHalfSiblings,
    parentLinks,
    spouseLinks,
    childLinks,
    siblingLinks,
    halfSiblingLinks,
  };
}

export function buildDossierStubContext(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly cleanName: string;
    readonly lifespan: string;
    readonly groupTitle: string;
    readonly genRoman: string | undefined;
    readonly birthPlaceFull: string | undefined;
    readonly cameoMedia: MediaItem | undefined;
    readonly hasDedicatedNarratives: boolean;
    readonly narrativeBlocks: readonly BookIrNarrativeBlock[];
    readonly inlineExhibits: readonly BookIrInlineExhibit[];
    readonly irEvents: readonly BookIrEventItem[];
    readonly personEvents: readonly ArchiveEvent[];
    readonly allLinkedPersonMedia: readonly MediaItem[];
    readonly kinship: DossierKinshipAndSiblingsResult;
    readonly registerPersonSource: (sid: string) => number | null;
  }
): BookIrStubContext | undefined {
  const {
    person,
    cleanName,
    lifespan,
    groupTitle,
    genRoman,
    birthPlaceFull,
    cameoMedia,
    hasDedicatedNarratives,
    narrativeBlocks,
    inlineExhibits,
    irEvents,
    personEvents,
    allLinkedPersonMedia,
    kinship,
    registerPersonSource,
  } = params;
  const {
    prepared: { scopedPersonIds, personById, placeById, sourceById },
    safeFullPersonById,
    mentioningSubjectNarrativesByPersonId,
    getFormattedSource,
    formatMinimalRelativeLifespan,
    placeMentionMatcher,
    searchablePlaceIdsByLowerName,
    collectPlaceHierarchyIds,
  } = ctx;
  const {
    fullParents,
    spouses,
    children,
    sortedAllSiblings,
    sortedFullSiblings,
    sortedHalfSiblings,
    parentLinks,
    spouseLinks,
    childLinks,
  } = kinship;

  const totalProseChars = narrativeBlocks.reduce((acc, b) => acc + b.plainText.length, 0);
  const maxStubEvents = narrativeBlocks.length === 0 ? 8 : cameoMedia ? 5 : 8;
  const wantsLeadSynthesis = narrativeBlocks.length === 0;
  const wantsStubLedgerRows =
    inlineExhibits.length === 0 &&
    irEvents.length <= maxStubEvents &&
    (totalProseChars < 180 || (!hasDedicatedNarratives && !cameoMedia && totalProseChars < 460));

  if (!wantsLeadSynthesis && !wantsStubLedgerRows) {
    return undefined;
  }

  const relatedNarratives = mentioningSubjectNarrativesByPersonId.get(person.id) ?? [];
  const relatedSubjects: Person[] = [];
  const seenRelSubj = new Set<string>();
  for (const rn of relatedNarratives) {
    const sid = rn.subject_person_id;
    if (!sid || seenRelSubj.has(sid)) continue;
    const sp = personById.get(sid) ?? safeFullPersonById.get(sid);
    if (sp) {
      seenRelSubj.add(sid);
      relatedSubjects.push(sp);
    }
  }

  const stubSourceIds: string[] = [];
  const seenStubSrc = new Set<string>();
  const collectSrc = (sid?: string | null): void => {
    if (!sid || seenStubSrc.has(sid)) return;
    const srcObj = sourceById.get(sid);
    if (!srcObj || isDraftPlaceholderSource(srcObj)) return;
    seenStubSrc.add(sid);
    stubSourceIds.push(sid);
  };
  for (const ev of personEvents) {
    for (const s of ev.sources ?? []) collectSrc(s.source_id);
  }
  for (const m of allLinkedPersonMedia) collectSrc(m.source_id);
  if (stubSourceIds.length < 2) {
    for (const rn of relatedNarratives) {
      for (const sid of rn.source_ids ?? []) {
        if (stubSourceIds.length >= 3) break;
        collectSrc(sid);
      }
    }
  }

  const hasGroundedStub =
    fullParents.length > 0 ||
    spouses.length > 0 ||
    children.length > 0 ||
    irEvents.length > 0 ||
    stubSourceIds.length > 0;

  if (!hasGroundedStub) {
    return undefined;
  }

  const { altNamesClean, recordedPlaceIds, recordedPlaces } = collectNormalizedAltNamesAndPlaces({
    person,
    cleanName,
    personEvents,
    placeById,
    fallbackToPlaceName: true,
    formatPlaceById: ctx.getStubFormattedPlaceName,
  });

  const makePersonSeg = (rel: Person): BookIrStubSegment => {
    const rName = ctx.getCleanDisplayName(rel);
    const rLife = formatMinimalRelativeLifespan(rel);
    return {
      text: `${rName}${rLife ? ` (${rLife})` : ''}`,
      personRefId: rel.is_living ? undefined : rel.id,
      personInScope: !rel.is_living && scopedPersonIds.has(rel.id),
    };
  };

  let leadSegments: BookIrStubSegment[] | undefined;
  if (narrativeBlocks.length === 0) {
    const segs: BookIrStubSegment[] = [{ text: cleanName, bold: true }];
    if (lifespan && lifespan !== 'Dates unknown') {
      segs.push({ text: ` (${lifespan})` });
    }
    if (altNamesClean.length > 0) {
      const isEpithetOrNick = altNamesClean.some((a) => /[“"']|\bof\s+|\bLittle\b/i.test(a));
      const altIntro = isEpithetOrNick
        ? ', known in family and historical accounts as '
        : ', also recorded as ';
      segs.push({ text: altIntro });
      altNamesClean.forEach((a, ai) => {
        if (ai > 0) segs.push({ text: ' and ' });
        segs.push({ text: a, italic: true });
      });
      segs.push({ text: ',' });
    }
    const needsThe = /\b(?:Line|Ancestors|Branch)\b/i.test(groupTitle);
    segs.push({ text: ` is documented in Generation ${genRoman} of ${needsThe ? 'the ' : ''}` });
    segs.push({ text: groupTitle, italic: true });
    const leadPlace = birthPlaceFull ? typographize(birthPlaceFull) : recordedPlaces[0];
    if (leadPlace) {
      segs.push({ text: ` in ${leadPlace}` });
    }
    if (fullParents.length > 0) {
      const roleWord = person.sex === 'F' ? 'daughter' : person.sex === 'M' ? 'son' : 'child';
      segs.push({ text: `${leadPlace?.includes(',') ? ',' : ''} as the ${roleWord} of ` });
      fullParents.forEach((par, pi) => {
        if (pi > 0) segs.push({ text: ' and ' });
        segs.push(makePersonSeg(par));
      });
    } else if (spouses.length > 0) {
      const spRole = person.sex === 'F' ? 'wife' : person.sex === 'M' ? 'husband' : 'spouse';
      segs.push({ text: `${leadPlace?.includes(',') ? ',' : ''} as the ${spRole} of ` });
      spouses.forEach((sp, si) => {
        if (si > 0) segs.push({ text: ' and ' });
        segs.push(makePersonSeg(sp));
      });
      if (children.length > 0) {
        const parRole = person.sex === 'F' ? 'mother' : person.sex === 'M' ? 'father' : 'parent';
        segs.push({ text: ` and ${parRole} of ` });
        if (children.length <= 2) {
          children.forEach((ch, ci) => {
            if (ci > 0) segs.push({ text: ' and ' });
            segs.push(makePersonSeg(ch));
          });
        } else if (children[0]) {
          segs.push({
            text: `${pluralize(children.length, 'documented child', 'documented children')}, including `,
          });
          segs.push(makePersonSeg(children[0]));
        }
      }
    }
    segs.push({ text: '.' });
    if (fullParents.length > 0 && (spouses.length > 0 || children.length > 0)) {
      const pronoun = person.sex === 'F' ? 'She' : person.sex === 'M' ? 'He' : cleanName;
      if (spouses.length > 0) {
        segs.push({ text: ` ${pronoun} married ` });
        spouses.forEach((sp, si) => {
          if (si > 0) segs.push({ text: ' and subsequently ' });
          segs.push(makePersonSeg(sp));
        });
        if (children.length > 0) {
          segs.push({
            text: `, with ${pluralize(children.length, 'documented child', 'documented children')} recorded in this archive`,
          });
        }
        segs.push({ text: '.' });
      }
    }
    if (sortedFullSiblings.length > 0 || sortedHalfSiblings.length > 0) {
      const inScopeSibCount = sortedAllSiblings.filter((s) => scopedPersonIds.has(s.id)).length;
      const kinDesc =
        sortedFullSiblings.length > 0 && sortedHalfSiblings.length > 0
          ? `${pluralize(sortedFullSiblings.length, 'other documented sibling')} and ${pluralize(sortedHalfSiblings.length, 'half-sibling')}`
          : sortedHalfSiblings.length > 0
            ? pluralize(sortedHalfSiblings.length, 'documented half-sibling')
            : pluralize(sortedFullSiblings.length, 'other documented sibling');
      segs.push({
        text: ` Archival kinship records connect ${person.given_name || cleanName} with ${kinDesc} profiled in this volume${inScopeSibCount > 0 && inScopeSibCount !== sortedAllSiblings.length ? ` (${pluralize(inScopeSibCount, 'kin dossier')} cross-referenced)` : ''}.`,
      });
    }
    if (relatedSubjects.length > 0) {
      segs.push({
        text: ` Extended household narrative and primary-record analysis appear in the biographical ${relatedSubjects.length === 1 ? 'dossier' : 'dossiers'} of `,
      });
      relatedSubjects.slice(0, 3).forEach((sp, si, arr) => {
        if (si > 0) segs.push({ text: si === arr.length - 1 ? ' and ' : ', ' });
        segs.push(makePersonSeg(sp));
      });
      segs.push({ text: '.' });
    }
    leadSegments = segs;
  }

  const rows: Array<{ label: string; segments: BookIrStubSegment[]; placeIds?: readonly string[] }> = [];
  const lineageSegs: BookIrStubSegment[] = [
    { text: groupTitle },
    { text: ' · ', middot: true },
    { text: `Generation ${genRoman}` },
  ];
  if (altNamesClean.length > 0) {
    lineageSegs.push({ text: ' · ', middot: true });
    lineageSegs.push({ text: 'Recorded variants: ' });
    altNamesClean.forEach((a, ai) => {
      if (ai > 0) lineageSegs.push({ text: ', ' });
      lineageSegs.push({ text: a, italic: true });
    });
  }
  rows.push({ label: 'Lineage', segments: lineageSegs });

  // Omit Parentage row when identical in-scope parents are already rendered in the adjacent Left Rail
  if (fullParents.length > 0 && parentLinks.length === 0) {
    const pSegs: BookIrStubSegment[] = [];
    fullParents.forEach((par, pi) => {
      if (pi > 0) pSegs.push({ text: ' · ', middot: true });
      pSegs.push(makePersonSeg(par));
    });
    rows.push({ label: 'Parentage', segments: pSegs });
  }

  const pushSiblingRow = (rowLbl: string, list: readonly Person[], noun: string): void => {
    if (list.length === 0) return;
    const shownSibs = list.slice(0, 6);
    const remSibs = list.length - shownSibs.length;
    const sibSegs: BookIrStubSegment[] = [];
    shownSibs.forEach((s, si) => {
      if (si > 0) sibSegs.push({ text: ' · ', middot: true });
      sibSegs.push(makePersonSeg(s));
    });
    if (remSibs > 0) {
      sibSegs.push({
        text: ` (+${pluralize(remSibs, `additional documented ${noun}`)})`,
        italic: true,
      });
    }
    rows.push({ label: rowLbl, segments: sibSegs });
  };
  pushSiblingRow('Siblings', sortedFullSiblings, 'sibling');
  pushSiblingRow('Half-Siblings', sortedHalfSiblings, 'half-sibling');

  // Omit Household row when Spouse & Children are already rendered in the adjacent Left Rail
  if ((spouses.length > 0 || children.length > 0) && spouseLinks.length === 0 && childLinks.length === 0) {
    const hSegs: BookIrStubSegment[] = [];
    if (spouses.length > 0) {
      hSegs.push({ text: 'Spouse: ' });
      spouses.forEach((s, si) => {
        if (si > 0) hSegs.push({ text: ', ' });
        hSegs.push(makePersonSeg(s));
      });
    }
    if (children.length > 0) {
      if (hSegs.length > 0) hSegs.push({ text: ' · ', middot: true });
      hSegs.push({ text: `Children (${children.length}): ` });
      children.slice(0, 5).forEach((c, ci) => {
        if (ci > 0) hSegs.push({ text: ', ' });
        hSegs.push(makePersonSeg(c));
      });
      if (children.length > 5) {
        hSegs.push({ text: ` (+${children.length - 5} more)` });
      }
    }
    rows.push({ label: 'Household', segments: hSegs });
  }

  const allStubPlaceIds: string[] = [];
  for (const pid of recordedPlaceIds) {
    const ancs = collectPlaceHierarchyIds(pid);
    for (let ai = 0; ai < ancs.length; ai += 1) {
      const anc = ancs[ai] as string;
      if (!allStubPlaceIds.includes(anc)) allStubPlaceIds.push(anc);
    }
  }
  if (recordedPlaces.length > 0) {
    const locSegs: BookIrStubSegment[] = [];
    const maxLocs = Math.min(3, recordedPlaces.length);
    for (let pi = 0; pi < maxLocs; pi += 1) {
      if (pi > 0) locSegs.push({ text: ' · ', middot: true });
      locSegs.push({ text: recordedPlaces[pi] as string });
    }
    rows.push({
      label: 'Localities',
      segments: locSegs,
      ...(allStubPlaceIds.length > 0 ? { placeIds: allStubPlaceIds } : {}),
    });
  }

  const nonPortraitScans =
    allLinkedPersonMedia.length === 0
      ? []
      : allLinkedPersonMedia.filter((m) => m.id !== cameoMedia?.id && m.kind !== 'portrait');

  const vitalCoverageNote = formatVitalCoverageNote(person);
  const statusParts = [
    pluralize(irEvents.length, 'chronological life event'),
    pluralize(stubSourceIds.length, 'cited archival source'),
    ...(nonPortraitScans.length > 0
      ? [pluralize(nonPortraitScans.length, 'linked documentary record scan')]
      : []),
  ];
  rows.push({
    label: 'Status',
    segments: [{ text: `${statusParts.join(' · ')}. ` }, { text: vitalCoverageNote, italic: true }],
  });

  const citedSources: Array<{
    readonly citationNum: number | null;
    readonly formattedText: string;
    readonly formattedHtml: string;
  }> = [];
  const maxStubSources = Math.min(4, stubSourceIds.length);
  for (let si = 0; si < maxStubSources; si += 1) {
    const sid = stubSourceIds[si];
    if (!sid) continue;
    const srcObj = sourceById.get(sid);
    if (!srcObj) continue;
    const citationNum = registerPersonSource(sid);
    const formatted = getFormattedSource(srcObj);
    citedSources.push({
      citationNum,
      formattedText: formatted.text,
      formattedHtml: formatted.html,
    });
  }

  const shownScans = nonPortraitScans.length > 2 ? nonPortraitScans.slice(0, 2) : nonPortraitScans;
  const archivalScans =
    shownScans.length === 0
      ? []
      : shownScans.map((m) =>
          trimTextToClauseBoundary(
            formatInlineProofCaption(m.caption || 'Archival record scan', 180),
            185,
            true
          )
        );
  let scanPlaceIds: string[] | undefined;
  let scanPersonIds: string[] | undefined;
  if (shownScans.length > 0) {
    const scanPlaceIdSet = new Set<string>();
    const scanPersonIdSet = new Set<string>();
    for (const sm of shownScans) {
      for (const pid of resolveMediaPersonIds(sm)) {
        if (pid !== person.id && scopedPersonIds.has(pid)) {
          scanPersonIdSet.add(pid);
        }
      }
      if (placeMentionMatcher && sm.caption) {
        for (const pm of placeMentionMatcher.findMatches(sm.caption)) {
          for (const plId of searchablePlaceIdsByLowerName.get(pm.key) ?? []) {
            for (const anc of collectPlaceHierarchyIds(plId)) scanPlaceIdSet.add(anc);
          }
        }
      }
    }
    if (scanPlaceIdSet.size > 0) scanPlaceIds = [...scanPlaceIdSet];
    if (scanPersonIdSet.size > 0) scanPersonIds = [...scanPersonIdSet];
  }

  return wantsStubLedgerRows
    ? {
        leadSegments,
        rows,
        citedSources,
        archivalScans,
        ...(scanPlaceIds ? { scanPlaceIds } : {}),
        ...(scanPersonIds ? { scanPersonIds } : {}),
      }
    : leadSegments
      ? {
          leadSegments,
          rows: [],
          citedSources: [],
          archivalScans: [],
        }
      : undefined;
}

export interface DossierPlatesAndIndexResult {
  readonly personExhibitionPlates: readonly BookIrExhibitionPlateCard[];
  readonly irMedia: readonly BookIrMediaItem[];
  readonly lineageContext: BookIrLineageContext | undefined;
  readonly idxName: string;
}

export function buildDossierPlatesAndIndexMentions(
  ctx: BookIrCompileContext,
  params: {
    readonly person: Person;
    readonly cleanName: string;
    readonly lifespan: string;
    readonly genRoman: string | undefined;
    readonly preProgenitorSuperscript: string | undefined;
    readonly primaryPersonMedia: readonly MediaItem[];
    readonly allLinkedPersonMedia: readonly MediaItem[];
    readonly cameoMedia: MediaItem | undefined;
    readonly actuallyEmbeddedMediaIds: ReadonlySet<string>;
    readonly parents: readonly Person[];
    readonly spouses: readonly Person[];
    readonly children: readonly Person[];
  }
): DossierPlatesAndIndexResult {
  const {
    person,
    cleanName,
    lifespan,
    genRoman,
    preProgenitorSuperscript,
    primaryPersonMedia,
    allLinkedPersonMedia,
    cameoMedia,
    actuallyEmbeddedMediaIds,
    parents,
    spouses,
    children,
  } = params;
  const {
    opts,
    prepared: { familyName, includeLiving, scopedPersonIds },
    parentsOf,
    spousesOf,
    childrenOf,
    focalAnchorCouple,
    buildMinimalKinLink,
    formatMinimalRelativeLifespan,
    allDossierDisplayedMediaIds,
    marriedAliasSyncPairs,
    counters,
    recordPersonIndexMention,
  } = ctx;

  // Per-person exhibition plates (non-cameo, non-inline, non-scan photos)
  const rawPersonPlates = filterExhibitionPhotoPlates({
    media: primaryPersonMedia,
    isRenderableFile: isIrRenderableImageFile,
    embeddedMediaIds: actuallyEmbeddedMediaIds,
    cameoMediaId: cameoMedia?.id,
  });
  const resolvePlateMaxHeightIn = (fileUri: string): number | undefined => {
    const extD =
      opts.imageDimensionsByFile?.[fileUri] ??
      opts.imageDimensionsByFile?.[(fileUri.split('?')[0] ?? fileUri).split('/').pop() ?? ''];
    if (extD && extD.heightPx > 0 && extD.heightPx < 560) {
      return Number(Math.max(1.85, extD.heightPx / 202).toFixed(2));
    }
    return undefined;
  };
  const personExhibitionPlates: BookIrExhibitionPlateCard[] = rawPersonPlates.map((m) => {
    allDossierDisplayedMediaIds.add(m.id);
    counters.globalPlateNum += 1;
    const split = splitArchivalPlateCaption(m.caption ?? '', `${cleanName} Archival Plate`);
    const metaLine = formatUniquePlateMeta(m.caption ?? '', m.date_edtf, m.provenance);
    const rightsLine = metaLine ? '' : 'Archival Family Collection';
    const plateCrop = resolveMediaCropInsets(m.file, m.kind, m.caption, m.provenance);
    const maxHeightIn = resolvePlateMaxHeightIn(m.file);
    return {
      plateNumber: counters.globalPlateNum,
      mediaId: m.id,
      file: m.file,
      title: split.title || cleanPlateTitle(m.caption || `${cleanName} Archival Plate`),
      context:
        split.context ||
        `Archival photographic and documentary record associated with ${cleanName} (${lifespan}).`,
      metaLine,
      rightsLine,
      needsNegativeCrop: Boolean(plateCrop),
      ...(plateCrop ? { cropInsets: plateCrop } : {}),
      ...(maxHeightIn ? { maxHeightIn } : {}),
    };
  });

  const irMedia: BookIrMediaItem[] = allLinkedPersonMedia.map((med) => ({
    id: med.id,
    file: med.file,
    title: med.caption || cleanName,
    caption: med.caption ?? undefined,
    dateLabel: med.date_edtf ? formatArchivalDate(med.date_edtf) : undefined,
    placeName: undefined,
    provenance: med.provenance ?? undefined,
    kind: med.kind,
    personIds: resolveMediaPersonIds(med),
  }));

  const lineageContext = buildDossierLineageContext({
    person,
    genRoman: genRoman ?? preProgenitorSuperscript ?? 'I',
    familyName,
    hasPortrait: Boolean(cameoMedia),
    includeLiving,
    anchor: focalAnchorCouple,
    anchorPathIndex: ctx.anchorPathIndex,
    dossierPersonIds: scopedPersonIds,
    parentsOf,
    childrenOf,
    spousesOf,
    toKinLink: (rel) => buildMinimalKinLink(rel),
  });

  // Record index mentions (principal dossier + kinship appearances + married-woman maiden cross-ref)
  const idxName = ctx.getPersonIndexName(person, lifespan);
  recordPersonIndexMention(idxName, person.id, true);
  for (const rel of parents) {
    const relLife = formatMinimalRelativeLifespan(rel);
    recordPersonIndexMention(
      ctx.getPersonIndexName(rel, relLife),
      person.id,
      false,
      rel.is_living ? rel.id : undefined
    );
  }
  for (const rel of spouses) {
    const relLife = formatMinimalRelativeLifespan(rel);
    recordPersonIndexMention(
      ctx.getPersonIndexName(rel, relLife),
      person.id,
      false,
      rel.is_living ? rel.id : undefined
    );
  }
  for (const rel of children) {
    const relLife = formatMinimalRelativeLifespan(rel);
    recordPersonIndexMention(
      ctx.getPersonIndexName(rel, relLife),
      person.id,
      false,
      rel.is_living ? rel.id : undefined
    );
  }
  if (person.sex === 'F') {
    const maidenClean = person.surname?.trim() ?? '';
    if (maidenClean && maidenClean.toLowerCase() !== 'unknown' && maidenClean.toLowerCase() !== 'unk') {
      const marriedSurnames = new Set<string>();
      for (const sp of spouses) {
        const hs = sp.surname?.trim();
        if (hs && hs.toLowerCase() !== maidenClean.toLowerCase()) {
          marriedSurnames.add(hs);
        }
      }
      // Also capture married surname embedded at the end of full_name when spouse is outside scopedPeople
      // (e.g. "Mary Lincoln Isham" with surname="Lincoln", "Emilie Todd Helm" with surname="Todd")
      const nameWords = cleanName
        .replace(/\s+(?:Jr\.|Sr\.|II|III|IV)$/i, '')
        .trim()
        .split(/\s+/);
      const trailingWord = nameWords[nameWords.length - 1]?.replace(/[^A-Za-z'’-]/g, '') ?? '';
      if (
        nameWords.length >= 3 &&
        trailingWord.length >= 3 &&
        /^[A-Z]/.test(trailingWord) &&
        trailingWord.toLowerCase() !== maidenClean.toLowerCase()
      ) {
        marriedSurnames.add(trailingWord);
      }
      const cleanGiven = cleanPersonDisplayName(person.given_name);
      for (const husbSurname of marriedSurnames) {
        const marriedTerm = `${husbSurname}, ${cleanGiven} (${maidenClean})`;
        recordPersonIndexMention(marriedTerm, person.id, true);
        marriedAliasSyncPairs.push({
          marriedTerm,
          canonicalTerm: idxName,
          personId: person.id,
        });
      }
    }
  }

  return {
    personExhibitionPlates,
    irMedia,
    lineageContext,
    idxName,
  };
}
