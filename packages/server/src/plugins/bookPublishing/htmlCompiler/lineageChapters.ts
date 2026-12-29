import type { Person } from '@kinloom/core';
import { restoreNordicPlaceDiacritics } from '../bookArchivalText.js';
import { deduplicateChronologicalEvents } from '../bookDataModel.js';
import { trimTextToClauseBoundary } from '../bookMarkdownProofs.js';
import { escapeHtml, pluralize, toRomanUpper, typographize } from '../bookTypography.js';
import { countWrappedTextLines, type HtmlBookCompileContext } from './context.js';
import { emitHtmlPersonDossier } from './dossierRenderer.js';

function resolvePgTokensLinear(
  text: string,
  dossierBodyPageByPersonId: ReadonlyMap<string, number>,
  wrapParens: boolean
): string {
  let pos = text.indexOf('{{PG:');
  if (pos === -1) return text;
  let out = '';
  let last = 0;
  while (pos !== -1) {
    const end = text.indexOf('}}', pos + 5);
    if (end === -1) break;
    const targetId = text.slice(pos + 5, end);
    if (targetId.length === 0 || targetId.indexOf('}') !== -1) {
      pos = text.indexOf('{{PG:', pos + 5);
      continue;
    }
    if (pos > last) {
      out += text.slice(last, pos);
    }
    const targetBodyPage = dossierBodyPageByPersonId.get(targetId);
    if (targetBodyPage) {
      out += wrapParens ? ` (p.\u00A0${targetBodyPage})` : `p.\u00A0${targetBodyPage}`;
    }
    last = end + 2;
    pos = text.indexOf('{{PG:', last);
  }
  return last < text.length ? out + text.slice(last) : out;
}

function buildSmallCohortCards(
  ctx: HtmlBookCompileContext,
  people: readonly Person[],
  includeNarrativeNote: boolean,
  singleCol: boolean
): { readonly html: string; readonly estPt: number } {
  const { archive, entities, generationalModel, trimGeom } = ctx;
  const { placeById } = archive;
  const { eventsByPersonId, dedicatedNarrativesByPersonId, sharedNarrativesByPersonId } = entities;
  const { isNarrowPortraitTrim, liveContentWidthPt } = trimGeom;

  const cardColCount = isNarrowPortraitTrim || singleCol ? 1 : 2;
  const cardOuterW =
    cardColCount === 1 ? Math.min(liveContentWidthPt, 5.8 * 72) : (liveContentWidthPt - 16.0) / 2;
  const cardInnerW = Math.max(90, cardOuterW - 19.5);
  const headCpl = Math.max(16, Math.floor((cardInnerW - 58) / 5.0));
  const metaCpl = Math.max(18, Math.floor(cardInnerW / 4.2));

  const built = people.map((p, pIdx) => {
    const pName = ctx.getCleanDisplayName(p);
    const life = ctx.getLifespan(p).replace('Dates unknown', 'n.d.');
    const pGen = generationalModel.displayGenerationByPersonId.get(p.id) ?? 1;
    const pEvents = eventsByPersonId.get(p.id) ?? [];
    const pBirthYrMatch = p.birth_edtf ? /(\d{4})/.exec(p.birth_edtf) : null;
    const pBirthYr = pBirthYrMatch ? Number(pBirthYrMatch[1]) : null;
    const pOwnEvents = pBirthYr
      ? pEvents.filter((ev) => {
          const m = ev.edtf_date ? /(\d{4})/.exec(ev.edtf_date) : null;
          const y = m ? Number(m[1]) : ev.year;
          return !(typeof y === 'number' && y < pBirthYr - 1);
        })
      : pEvents;
    const pDedupedEvents = deduplicateChronologicalEvents(pOwnEvents);
    const pPlaceId = p.primary_place_id ?? pEvents.find((e) => e.place_id)?.place_id;
    const rawPlace = pPlaceId ? (placeById.get(pPlaceId)?.full_name ?? '') : '';
    const cleanPlace = rawPlace
      ? restoreNordicPlaceDiacritics(
          typographize(rawPlace.replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '').trim())
        )
      : '';
    const pDedicatedNar = dedicatedNarrativesByPersonId.get(p.id)?.[0];
    const pSharedNar = sharedNarrativesByPersonId.get(p.id)?.[0];
    const pNar = pDedicatedNar ?? pSharedNar;
    let narNote = '';
    if (includeNarrativeNote) {
      if (pNar) {
        const colonIdx = pNar.title.indexOf(':');
        if (colonIdx > 0 && colonIdx + 1 < pNar.title.length) {
          narNote = trimTextToClauseBoundary(
            restoreNordicPlaceDiacritics(typographize(pNar.title.slice(colonIdx + 1).trim())),
            76,
            false,
            { mode: 'basic' }
          );
        } else if (!pNar.title.toLowerCase().includes(pName.toLowerCase())) {
          narNote = trimTextToClauseBoundary(
            restoreNordicPlaceDiacritics(typographize(pNar.title)),
            76,
            false,
            { mode: 'basic' }
          );
        } else {
          narNote = 'Biographical dossier & archival narrative';
        }
      } else if ('bio_summary' in p && typeof p.bio_summary === 'string' && p.bio_summary.trim().length > 0) {
        narNote = 'Biographical summary';
      }
    }
    const metaSegments = [
      `Generation ${toRomanUpper(pGen)}`,
      ...(cleanPlace ? [cleanPlace] : []),
      ...(pDedupedEvents.length > 0 ? [pluralize(pDedupedEvents.length, 'documented event')] : []),
      ...(narNote ? [narNote] : []),
    ];
    const headPlain = `${ctx.globalDossierNum + pIdx + 1}. ${pName}`;
    const metaPlain = metaSegments.join(' · ');
    const headLines = countWrappedTextLines(headPlain, headCpl);
    const metaLines = countWrappedTextLines(metaPlain, metaCpl);
    const cardPt = 14.5 + headLines * 12.6 + 2.5 + metaLines * 11.2;
    const cardHtml = `<div class="roster-card">
                <div class="roster-card-head">
                  <span class="roster-name">${ctx.globalDossierNum + pIdx + 1}. ${escapeHtml(pName)}</span>
                  <span class="roster-dates">${escapeHtml(life)}<span class="kinship-pg">{{PG:${p.id}}}</span></span>
                </div>
                <div class="roster-card-meta">${metaSegments.map((seg) => escapeHtml(seg)).join('<span class="middot">·</span>')}</div>
              </div>`;
    return { cardHtml, cardPt };
  });

  let gridPt = 4.0;
  for (let i = 0; i < built.length; i += cardColCount) {
    const rowSlice = built.slice(i, i + cardColCount);
    const rowMax = Math.max(...rowSlice.map((c) => c.cardPt));
    gridPt += rowMax + (i > 0 ? 8.0 : 0);
  }
  return {
    html: `<div class="chapter-roster-cards${singleCol ? ' roster-cards-single' : ''}">
          ${built.map((b) => b.cardHtml).join('')}
        </div>`,
    estPt: gridPt,
  };
}

/**
 * Emits Part II lineage chapters (Arabic folios starting at 1): chapter openers,
 * small cohort cards, per-person biographical dossiers, exhibition plates, and
 * cross-reference folio patching (`{{PG:personId}}`).
 */
export function emitHtmlLineageChapters(ctx: HtmlBookCompileContext): void {
  const {
    chapters,
    pages,
    pushPage,
    ensureNextIsRecto,
    trimGeom,
    dossierBodyPageByPersonId,
    chapterSummaries,
  } = ctx;
  const {
    isNarrowPortraitTrim,
    isCompactLandscapeTrim,
    isTallPortraitTrim,
    liveContentHeightPt,
    liveContentWidthPt,
    maxChapterRosterRows,
  } = trimGeom;

  for (let chIdx = 0; chIdx < chapters.length; chIdx += 1) {
    const chapter = chapters[chIdx];
    if (!chapter) continue;
    ensureNextIsRecto();

    const chapterRoman = toRomanUpper(chIdx + 1);
    const rosterLines = chapter.people.map((p) => {
      const life = ctx.getLifespan(p);
      return `${ctx.getCleanDisplayName(p)} (${life})`;
    });

    const formattedChapterTitleHtml = escapeHtml(chapter.title).replace(
      /\((\d{4}–\d{4})\)/g,
      '<span class="nowrap">($1)</span>'
    );

    // Dynamic height-solved `.chapter-opener` budget (accounts for trim height + wrapped chapter title & epigraph lines!)
    const chWrapPadTopPt = isCompactLandscapeTrim ? 32.4 : 51.84;
    const chHeroMarginBottomPt = isCompactLandscapeTrim ? 17.28 : 24.48;
    const chTitleFontPt = isNarrowPortraitTrim ? 21 : 28;
    const chTitleLinePt = chTitleFontPt * 1.16;
    const chTitleCpl = Math.max(14, Math.floor(liveContentWidthPt / (0.58 * chTitleFontPt)));
    const chTitleLines = countWrappedTextLines(chapter.title, chTitleCpl);
    const chEpigraphFontPt = isNarrowPortraitTrim ? 10 : 11;
    const chEpigraphLinePt = chEpigraphFontPt * 1.42;
    const chEpigraphMaxW = Math.min(liveContentWidthPt, 6.2 * 72);
    const chEpigraphCpl = Math.max(20, Math.floor(chEpigraphMaxW / (0.53 * chEpigraphFontPt)));
    const chEpigraphLines = countWrappedTextLines(chapter.subtitle, chEpigraphCpl);
    const chHeroAndBoxHeaderPt =
      chWrapPadTopPt +
      19.5 +
      chTitleLines * chTitleLinePt +
      34.4 +
      chEpigraphLines * chEpigraphLinePt +
      chHeroMarginBottomPt +
      31.0;
    const chapterRosterBudgetPt = Math.max(44, liveContentHeightPt - chHeroAndBoxHeaderPt - 16.0);

    const rosterColCount = isNarrowPortraitTrim ? 2 : 3;
    const extraChapterHeaderLines = Math.max(0, chTitleLines - 1) + Math.max(0, chEpigraphLines - 2);
    const editorialChapterRosterCap = isCompactLandscapeTrim
      ? Math.max(6, Math.min(maxChapterRosterRows, 14 - 2 * extraChapterHeaderLines))
      : isNarrowPortraitTrim
        ? Math.max(6, Math.min(maxChapterRosterRows, 18 - 2 * extraChapterHeaderLines))
        : isTallPortraitTrim
          ? Math.max(15, Math.min(maxChapterRosterRows, 54 - 3 * extraChapterHeaderLines))
          : Math.max(12, Math.min(maxChapterRosterRows, 33 - 3 * extraChapterHeaderLines));
    const rosterColWidthPt =
      (liveContentWidthPt - (rosterColCount - 1) * 20.16) / Math.max(1, rosterColCount);
    const rosterRowNameCpl = Math.max(12, Math.floor((rosterColWidthPt - 48) / 4.4));
    const avgRosterRowPt = (() => {
      const sample = chapter.people.slice(0, Math.min(chapter.people.length, editorialChapterRosterCap));
      if (sample.length === 0) return 15.5;
      const totalPt = sample.reduce((acc, p) => {
        const nm = ctx.getCleanDisplayName(p);
        const lns = countWrappedTextLines(nm, rosterRowNameCpl);
        return acc + lns * 12.6 + 2.8;
      }, 0);
      return Math.max(15.2, totalPt / sample.length);
    })();
    const needsOverflowFooterReserve = chapter.people.length > editorialChapterRosterCap ? 18.0 : 0;
    const budgetRowsPerCol = Math.max(
      2,
      Math.floor((chapterRosterBudgetPt - needsOverflowFooterReserve) / avgRosterRowPt)
    );
    const budgetChapterRosterCap = budgetRowsPerCol * rosterColCount;
    let dynamicMaxChapterRosterRows = Math.min(editorialChapterRosterCap, budgetChapterRosterCap);
    if (
      chapter.people.length > dynamicMaxChapterRosterRows &&
      needsOverflowFooterReserve === 0 &&
      Math.ceil(dynamicMaxChapterRosterRows / rosterColCount) * avgRosterRowPt + 18.0 > chapterRosterBudgetPt
    ) {
      dynamicMaxChapterRosterRows = Math.max(
        rosterColCount * 2,
        dynamicMaxChapterRosterRows - rosterColCount
      );
    }

    const selectedSmallCohortCards = (() => {
      if (chapter.people.length === 0 || chapter.people.length > 6) {
        return null;
      }
      const preferSingle = chapter.people.length <= (isCompactLandscapeTrim ? 2 : 3);
      if (preferSingle) {
        const singleFull = buildSmallCohortCards(ctx, chapter.people, true, true);
        if (singleFull.estPt <= chapterRosterBudgetPt) return singleFull.html;
      }
      if (!isNarrowPortraitTrim) {
        const twoColFull = buildSmallCohortCards(ctx, chapter.people, true, false);
        if (twoColFull.estPt <= chapterRosterBudgetPt) return twoColFull.html;
        const twoColCompact = buildSmallCohortCards(ctx, chapter.people, false, false);
        if (twoColCompact.estPt <= chapterRosterBudgetPt) return twoColCompact.html;
      } else {
        const narrowFull = buildSmallCohortCards(ctx, chapter.people, true, true);
        if (narrowFull.estPt <= chapterRosterBudgetPt) return narrowFull.html;
        const narrowCompact = buildSmallCohortCards(ctx, chapter.people, false, true);
        if (narrowCompact.estPt <= chapterRosterBudgetPt) return narrowCompact.html;
      }
      return null;
    })();

    const chapterRosterBodyHtml =
      selectedSmallCohortCards ??
      `<div class="chapter-roster-grid">
          ${chapter.people
            .slice(0, dynamicMaxChapterRosterRows)
            .map((p) => {
              const life = ctx.getLifespan(p).replace('Dates unknown', 'n.d.');
              return `<div class="roster-row">
                <span class="roster-name">${escapeHtml(ctx.getCleanDisplayName(p))}</span>
                <span class="roster-dates">${escapeHtml(life)}</span>
              </div>`;
            })
            .join('')}
        </div>
        ${
          chapter.people.length > dynamicMaxChapterRosterRows
            ? `<p style="margin:6pt 0 0;font-size:7.6pt;font-style:italic;color:#6B6458;text-indent:0;">…and ${pluralize(chapter.people.length - dynamicMaxChapterRosterRows, 'additional biographical dossier')} in this chapter.</p>`
            : ''
        }`;

    const openerRef = pushPage({
      kind: 'chapter-opener',
      sectionTitle: `Chapter ${chapterRoman} · ${chapter.title}`,
      heading: chapter.title,
      subtitle: chapter.subtitle,
      lines: rosterLines,
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
      htmlContent: `<div class="chapter-opener-wrap">
        <div class="chapter-opener-hero">
          <div class="chapter-kicker">Chapter ${chapterRoman}</div>
          <h2 class="chapter-title-main">${formattedChapterTitleHtml}</h2>
          <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
          <p class="chapter-epigraph">${escapeHtml(chapter.subtitle)}</p>
        </div>
        <div class="chapter-roster-box">
          <div class="chapter-roster-title">Biographical Dossiers in This Chapter (${pluralize(chapter.people.length, 'Individual')})</div>
          ${chapterRosterBodyHtml}
        </div>
      </div>`,
    });

    let chapterMediaCount = 0;
    for (const person of chapter.people) {
      chapterMediaCount += emitHtmlPersonDossier(ctx, chapter.title, person);
    }

    chapterSummaries.push({
      id: chapter.id,
      title: chapter.title,
      startPage: openerRef.physicalPage,
      displayStartFolio: openerRef.displayFolio,
      personCount: chapter.people.length,
      mediaCount: chapterMediaCount,
    });
  }

  // Resolve `{{PG:personId}}` dossier folio cross-reference placeholders across ALL pages (pedigree charts, chapter openers, dossiers)
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
    const p = pages[pageIdx];
    if (!p) continue;
    const rawHtml = p.htmlContent;
    const resolvedHtml =
      rawHtml !== undefined ? resolvePgTokensLinear(rawHtml, dossierBodyPageByPersonId, false) : undefined;
    const htmlChanged = resolvedHtml !== rawHtml;

    let linesChanged = false;
    let resolvedLines = p.lines;
    for (let li = 0; li < p.lines.length; li += 1) {
      const ln = p.lines[li];
      if (ln && ln.indexOf('{{PG:') !== -1) {
        if (!linesChanged) {
          resolvedLines = p.lines.slice();
          linesChanged = true;
        }
        (resolvedLines as string[])[li] = resolvePgTokensLinear(ln, dossierBodyPageByPersonId, true);
      }
    }

    if (htmlChanged || linesChanged) {
      pages[pageIdx] = { ...p, htmlContent: resolvedHtml, lines: resolvedLines };
    }
  }
}
