import { type Place, renderKinloomMarkPaths } from '@kinloom/core';
import { KINLOOM_SERVER_VERSION } from '../../../version.js';
import {
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
} from '../bookBackMatter.js';
import {
  cleanPlateTitle,
  compressPageRanges,
  restoreNordicPlaceDiacritics,
} from '../bookArchivalText.js';
import { trimTextToClauseBoundary } from '../bookMarkdownProofs.js';
import {
  escapeHtml,
  formatArchivalDate,
  formatBindingProse,
  formatCoordinates,
  formatPaperStockProse,
  pluralize,
  toRomanUpper,
  typographize,
} from '../bookTypography.js';
import { buildBookInteriorCss, renderBookCoverHtml } from '../bookStyles.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  computeInteriorGeometry,
  normalizeBookPageCount,
  resolveLuluPodPackageId,
} from '../geometry.js';
import type {
  BookBuildReport,
  BookCompiledPage,
  BookIndexEntry,
  BookPhysicalSpec,
  CompiledBookDocument,
} from '../types.js';
import type { HtmlBookCompileContext } from './context.js';
import type { HtmlFrontMatterResult } from './frontMatter.js';

/**
 * Renders a single compiled HTML book page section with recto/verso classes,
 * running head, optional display header, content markup, and folio.
 */
export function renderPageHtml(page: BookCompiledPage, bookTitle: string): string {
  const isRecto = page.pageNumber % 2 === 1;
  const sideClass = isRecto ? 'is-recto' : 'is-verso';
  const noHeadClass = page.suppressRunningHead ? 'no-running-head' : '';
  const noFolioClass = page.suppressFolio ? 'no-folio' : '';
  const runningHeadText = isRecto ? page.sectionTitle : bookTitle;
  const displayFolio = page.displayFolio ?? String(page.pageNumber);

  const isFullCustomDisplay =
    page.kind === 'half-title' ||
    page.kind === 'frontispiece' ||
    page.kind === 'title' ||
    page.kind === 'copyright' ||
    page.kind === 'dedication' ||
    page.kind === 'chapter-opener' ||
    page.kind === 'biography' ||
    page.kind === 'colophon' ||
    page.kind === 'blank-verso';

  const headerMarkup =
    !isFullCustomDisplay && page.heading
      ? `<h2 class="book-page-heading">${escapeHtml(page.heading).replace(/\s*\(Continued\)$/i, ' <span class="heading-continued">(continued)</span>')}</h2>
           ${page.subtitle ? `<p class="book-page-subtitle">${escapeHtml(page.subtitle).replaceAll(' · ', '<span class="middot">·</span>')}</p>` : ''}
           <div class="book-heading-rule"></div>`
      : '';

  const contentMarkup =
    page.htmlContent ??
    page.lines
      .map((line) =>
        line === '' ? '<div class="book-spacer"></div>' : `<p class="bio-para">${escapeHtml(line)}</p>`
      )
      .join('\n');

  return `<section class="book-page book-page-${page.kind} ${sideClass} ${noHeadClass} ${noFolioClass}" data-page-number="${page.pageNumber}" data-display-folio="${escapeHtml(displayFolio)}">
      <header class="book-running-head"><span>${escapeHtml(runningHeadText)}</span></header>
      ${headerMarkup}
      <div class="book-page-content">${contentMarkup}</div>
      <div class="book-folio ${page.isDropFolio ? 'is-drop-folio' : ''}">${escapeHtml(displayFolio)}</div>
    </section>`;
}

/**
 * Emits Part III back matter (archival photo gallery, historical place gazetteer,
 * regional migration atlas, endnotes, surname & place index, colophon, TOC population,
 * and hardcover page-count padding) and assembles the final `CompiledBookDocument`.
 */
export function emitHtmlBackMatterAndFinalize(
  ctx: HtmlBookCompileContext,
  frontMatter: HtmlFrontMatterResult
): CompiledBookDocument {
  const {
    opts,
    edition,
    trimPreset,
    binding,
    paperStock,
    proofMarks,
    generatedAt,
    editionYear,
    humanCompiledDate,
    brand,
    archive,
    isAllowedImageUri,
    imageAudits,
    warnings,
    getFormattedSource,
    registerSource,
    citedSourcesOrdered,
    chapters,
    totalGenerations,
    migrationPlate,
    gazetteerPlaces,
    indexPageMap,
    recordIndexTerm,
    pages,
    pushPage,
    trimGeom,
    placeMediaByPlaceId,
    dossierBodyPageByPersonId,
    placeBodyPagesMap,
    chapterSummaries,
    allDossierDisplayedMediaIds,
  } = ctx;
  const {
    redacted,
    familyName,
    title,
    subtitle,
    lifeSpanForSubtitle,
    scopedPeople,
    scopedEvents,
    scopedMedia,
    scopedNarratives,
  } = archive;
  const { isNarrowPortraitTrim, isCompactLandscapeTrim, isTallPortraitTrim } = trimGeom;
  const { frontispieceMedia, tocPageIndex, prefaceRef, overviewRef, pedigreeRef, earliestYear, latestYear } =
    frontMatter;

  // Archival Photographic & Documentary Plates Gallery
  const candidateGalleryMedia = scopedMedia.filter(
    (m) =>
      isAllowedImageUri(m.file) &&
      m.kind !== 'portrait' &&
      m.id !== frontispieceMedia?.id &&
      !/lincoln tomb and oak ridge/i.test(m.caption)
  );
  const unplacedGalleryMedia = candidateGalleryMedia.filter((m) => !allDossierDisplayedMediaIds.has(m.id));
  const galleryMedia =
    unplacedGalleryMedia.length > 0 || ctx.globalPlateNum > 0
      ? unplacedGalleryMedia
      : candidateGalleryMedia.slice(0, 2);
  const backMatterGeom = computeInteriorGeometry({
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: Math.max(24, pages.length + 60),
  });

  let platesStartFolio = '';
  if (galleryMedia.length > 0) {
    const gallerySlice = galleryMedia.slice(0, 8);
    const galleryChunks = packPhotoPlateChunks(gallerySlice, backMatterGeom, {
      firstPageIsSectionOpener: true,
      fallbackTitlePrefix: 'Archival Plate',
    });
    galleryChunks.forEach((packedChunk, chunkIdx) => {
      const chunk = packedChunk.items;
      const isFirst = chunkIdx === 0;
      const isSingle = packedChunk.layout === 'hero-1up';
      const cardsHtml = packedChunk.cards
        .map((card) => {
          const m = card.item;
          ctx.globalPlateNum += 1;
          const plateTitle =
            card.title || cleanPlateTitle(m.caption || `Archival Plate ${ctx.globalPlateNum}`);
          const needsNegativeCrop = /lccn|glass[- ]plate|gettysburg/i.test(
            `${m.caption} ${m.provenance ?? ''}`
          );
          const imgHtml = needsNegativeCrop
            ? `<span class="plate-crop-box"><img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" /></span>`
            : `<img src="${escapeHtml(m.file)}" alt="${escapeHtml(plateTitle)}" />`;
          if (isSingle) {
            return `<div class="plate-hero-grid">
              <div class="plate-mat-frame">${imgHtml}</div>
              <div class="plate-label">
                <div class="plate-num">Plate ${ctx.globalPlateNum}</div>
                <h3 class="plate-title">${escapeHtml(plateTitle)}</h3>
                ${card.context ? `<p class="plate-context">${escapeHtml(card.context)}</p>` : ''}
                ${card.metaLine ? `<p class="plate-provenance">${escapeHtml(card.metaLine)}</p>` : ''}
                ${card.rightsLine ? `<p class="plate-rights">${escapeHtml(card.rightsLine)}</p>` : ''}
              </div>
            </div>`;
          }
          return `<figure class="plate-card-inner">
            <div class="plate-mat-frame">${imgHtml}</div>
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

      const galRef = pushPage({
        kind: 'photo-plate',
        sectionTitle: 'Archival Plates',
        heading: isFirst ? 'Selected Archival Plates & Historic Sites' : 'Archival Plates (Continued)',
        subtitle: isFirst
          ? `${pluralize(gallerySlice.length, 'exhibition plate')} from the ${familyName} collection`
          : 'Exhibition plates',
        lines: chunk.map(
          (m, idx) => `Plate ${ctx.globalPlateNum - chunk.length + idx + 1}: ${typographize(m.caption)}`
        ),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        imageDataUri: chunk[0]?.file,
        imageCaption: chunk[0]?.caption,
        htmlContent: isSingle ? cardsHtml : `<div class="plate-multi-grid">${cardsHtml}</div>`,
      });
      if (isFirst) {
        platesStartFolio = galRef.displayFolio;
      }
    });
  }

  // Historical Place Gazetteer (paginated by simulated 2- or 3-column CSS Grid row heights + tail rebalancing!)
  const formatGazetteerRefsLabel = (pl: Place): string => {
    const linkedPages = [...(placeBodyPagesMap.get(pl.id) ?? [])].toSorted((a, b) => a - b);
    if (linkedPages.length === 1) return `See p. ${linkedPages[0]}`;
    if (linkedPages.length > 1) return `See pp. ${compressPageRanges(linkedPages)}`;
    return '';
  };
  const gazetteerPages = paginateGazetteerByRowHeight(gazetteerPlaces, backMatterGeom, {
    hasThumbnail: (pl) => placeMediaByPlaceId.has(pl.id),
    getRefsLabel: formatGazetteerRefsLabel,
  });
  let gazetteerStartFolio = '';

  if (gazetteerPages.length === 0) {
    const ref = pushPage({
      kind: 'gazetteer',
      sectionTitle: 'Place Gazetteer',
      heading: 'Historical Place Gazetteer',
      subtitle: '0 documented localities',
      lines: ['No places documented in this archive scope.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No places documented in this archive scope.</p>',
    });
    gazetteerStartFolio = ref.displayFolio;
  } else {
    gazetteerPages.forEach((gazPage, chunkIdx) => {
      const chunk = gazPage.items;
      const isFirst = chunkIdx === 0;
      const cardsHtml = chunk
        .map((pl) => {
          const stopNum = migrationPlate.stopNumberByPlaceId.get(pl.id);
          const stopColor = migrationPlate.stopColorByPlaceId.get(pl.id) ?? '#1B2A4A';
          const coords = formatCoordinates(pl.lat, pl.lng);
          const thumb = placeMediaByPlaceId.get(pl.id);
          const refsLabel = formatGazetteerRefsLabel(pl);
          const typeLabel = pl.place_type.replaceAll('_', ' ').toUpperCase();
          const displayPlaceName = restoreNordicPlaceDiacritics(typographize(pl.full_name));
          const formattedPlaceNameHtml = escapeHtml(displayPlaceName).replace(
            /(?:United States|USA)$/,
            (m) => `<span class="nowrap">${m}</span>`
          );
          const cleanSummary = pl.summary
            ? restoreNordicPlaceDiacritics(typographize(pl.summary)).replace(
                /\b(Anders(?:\s+and\s+Christina)?|Carl\s+Erik)\s+Sjogren\b/g,
                '$1 Sjögren'
              )
            : '';
          return `<article class="gazetteer-card">
            <div class="gazetteer-head">
              ${stopNum ? `<span class="gazetteer-badge" style="background: ${stopColor};">${stopNum}</span>` : ''}
              <span class="gazetteer-name">${formattedPlaceNameHtml}</span>
            </div>
            <div class="gazetteer-meta">${escapeHtml(typeLabel)}<span class="middot">·</span>${escapeHtml(coords)}</div>
            ${thumb ? `<figure class="gazetteer-thumb-mat"><img class="gazetteer-thumb" src="${escapeHtml(thumb.file)}" alt="${escapeHtml(typographize(pl.full_name))}" /><figcaption class="gazetteer-thumb-cap">${escapeHtml(trimTextToClauseBoundary(cleanPlateTitle(thumb.caption || pl.name), isNarrowPortraitTrim ? 72 : 110, true, { mode: 'basic' }))}</figcaption></figure>` : ''}
            ${cleanSummary ? `<p class="gazetteer-desc">${escapeHtml(cleanSummary)}</p>` : ''}
            ${refsLabel ? `<div class="gazetteer-refs">${escapeHtml(refsLabel)}</div>` : ''}
          </article>`;
        })
        .join('\n');

      const ref = pushPage({
        kind: 'gazetteer',
        sectionTitle: 'Place Gazetteer',
        heading: isFirst ? 'Historical Place Gazetteer' : 'Historical Place Gazetteer (Continued)',
        subtitle: isFirst
          ? `${pluralize(gazetteerPlaces.length, 'documented locality', 'documented localities')} · Numbered markers (1–${migrationPlate.stopCount}) correspond to the Migration Atlas (p. {{ATLAS_PG}})`
          : `${restoreNordicPlaceDiacritics(chunk[0]?.name ?? '')}–${restoreNordicPlaceDiacritics(chunk[chunk.length - 1]?.name ?? '')} · Localities ${gazPage.startNum}–${gazPage.endNum} of ${gazetteerPlaces.length}`,
        lines: chunk.map((pl) => {
          const stopNum = migrationPlate.stopNumberByPlaceId.get(pl.id);
          const coords = formatCoordinates(pl.lat, pl.lng);
          return `${stopNum ? `[${stopNum}] ` : ''}${typographize(pl.full_name)} (${coords})${pl.summary ? ` — ${typographize(pl.summary)}` : ''}`;
        }),
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: `<div class="gazetteer-grid">${cardsHtml}</div>`,
      });
      if (isFirst) {
        gazetteerStartFolio = ref.displayFolio;
      }
      for (const pl of chunk) {
        for (const bioPg of placeBodyPagesMap.get(pl.id) ?? []) {
          recordIndexTerm('place', pl.full_name, bioPg, false);
        }
        recordIndexTerm('place', pl.full_name, ref.bodyNum, true);
      }
    });
  }

  // Regional Migration Atlas Plate
  const mapRef = pushPage({
    kind: 'migration-map',
    sectionTitle: 'Migration Atlas',
    heading: 'Archival Migration Atlas',
    suppressRunningHead: true,
    isDropFolio: true,
    subtitle: `${migrationPlate.stopCount < migrationPlate.geolocatedPlaceCount ? `${migrationPlate.stopCount} primary migration hubs (of ${migrationPlate.geolocatedPlaceCount} geolocated localities)` : pluralize(migrationPlate.stopCount, 'mapped locality', 'mapped localities')} · ${pluralize(migrationPlate.segmentCount, 'recorded family journey', 'recorded family journeys')}`,
    lines: [
      `Documented migration corridors across ${pluralize(migrationPlate.stopCount, 'locality', 'localities')} and ${pluralize(migrationPlate.segmentCount, 'individual journey', 'individual journeys')}.`,
    ],
    footnotes: [],
    htmlContent: `<div class="book-plate-frame">${migrationPlate.svg}</div>`,
  });

  // Resolve {{ATLAS_PG}} in Gazetteer opener subtitle
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i];
    if (pg?.subtitle?.includes('{{ATLAS_PG}}')) {
      pages[i] = { ...pg, subtitle: pg.subtitle.replaceAll('{{ATLAS_PG}}', mapRef.displayFolio) };
    }
  }

  // Register any remaining non-placeholder sources so the full archive bibliography is complete
  for (const src of redacted.sources) {
    registerSource(src.id);
  }

  // Source Citations & Provenance Endnotes
  const scholarlyEndnotes = paginateScholarlyEndnotes(citedSourcesOrdered, backMatterGeom, (src) =>
    getFormattedSource(src, true)
  );
  let endnotesStartFolio = '';
  if (scholarlyEndnotes.pages.length === 0) {
    const ref = pushPage({
      kind: 'endnotes',
      sectionTitle: 'Source Endnotes',
      heading: 'Source Citations & Provenance Endnotes',
      subtitle: '0 archival source & documentary citations',
      lines: ['No archival sources recorded.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No archival sources recorded.</p>',
    });
    endnotesStartFolio = ref.displayFolio;
  } else {
    scholarlyEndnotes.pages.forEach((endnotePage) => {
      const isFirst = endnotePage.isFirstPage;
      const ref = pushPage({
        kind: 'endnotes',
        sectionTitle: 'Source Endnotes',
        heading: endnotePage.heading,
        subtitle: endnotePage.subtitle,
        lines: endnotePage.lines,
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: endnotePage.htmlContent,
      });
      if (isFirst) {
        endnotesStartFolio = ref.displayFolio;
      }
    });
  }

  // Back-of-Book Index
  const rawIndexSnapshot: BookIndexEntry[] = [...indexPageMap.values()].map((entry) => ({
    term: entry.term,
    category: entry.category,
    pages: [...entry.pages].toSorted((a, b) => a - b),
    principalPages: [...entry.principalPages].toSorted((a, b) => a - b),
  }));
  const balancedIndex = paginateIndexSectionsBalanced(rawIndexSnapshot, backMatterGeom);
  const indexEntries: BookIndexEntry[] = [...balancedIndex.personEntries, ...balancedIndex.placeEntries].map(
    ({ letter: _letter, sortKey: _sortKey, ...rest }) => rest
  );

  let indexStartFolio = '';
  if (balancedIndex.pages.length === 0) {
    const ref = pushPage({
      kind: 'index',
      sectionTitle: 'Index',
      heading: 'Surname & Place Index',
      subtitle: '0 indexed entries',
      lines: ['No indexed entries.'],
      footnotes: [],
      suppressRunningHead: true,
      isDropFolio: true,
      htmlContent: '<p class="bio-para">No indexed entries.</p>',
    });
    indexStartFolio = ref.displayFolio;
  } else {
    balancedIndex.pages.forEach((idxPage) => {
      const isFirst = idxPage.isFirstIndexPage;
      const ref = pushPage({
        kind: 'index',
        sectionTitle: 'Index',
        heading: idxPage.heading,
        subtitle: idxPage.subtitle,
        lines: idxPage.lines,
        footnotes: [],
        suppressRunningHead: isFirst,
        isDropFolio: isFirst,
        htmlContent: idxPage.htmlContent,
      });
      if (isFirst) {
        indexStartFolio = ref.displayFolio;
      }
    });
  }

  // Colophon
  const trimLabel = BOOK_TRIM_PRESETS[trimPreset].label;
  const bindingProse = formatBindingProse(binding);
  const paperProse = formatPaperStockProse(paperStock);
  const colophonRef = pushPage({
    kind: 'colophon',
    sectionTitle: 'Colophon',
    heading: 'Colophon',
    lines: [
      `This archival volume of ${title} was compiled for the ${familyName} archive on ${humanCompiledDate}.`,
      `Format: ${trimLabel}, bound in ${bindingProse.toLowerCase()} on ${paperProse.toLowerCase()}.`,
      `Typeset in classic archival book serif and tabular archival monospace by Kinloom Archival Press (Release ${KINLOOM_SERVER_VERSION}).`,
      redacted.colophonNotice,
    ],
    footnotes: [],
    suppressRunningHead: true,
    suppressFolio: true,
    htmlContent: `<div class="colophon-wrap">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths('#1B2A4A', '#B08D57')}</svg>
      <div class="colophon-heading">Colophon</div>
      <div class="orn-rule"><span class="orn-rule-line"></span><span class="orn-rule-diamond"></span><span class="orn-rule-line"></span></div>
      <p class="colophon-prose">This archival monograph of <em>${escapeHtml(title)}</em> was compiled on ${escapeHtml(formatArchivalDate(generatedAt) || humanCompiledDate)}. Produced in ${escapeHtml(trimLabel)} format, bound as a ${escapeHtml(bindingProse.toLowerCase())} on ${escapeHtml(paperProse.toLowerCase())}.</p>
      <p class="colophon-prose">Typeset in Caladea and DejaVu Sans Mono by Kinloom Archival Press.</p>
      <p class="colophon-spec-note">${edition === 'public' ? 'Public Archival Edition. Living relatives and private contemporary media have been withheld in accordance with archival privacy standards.' : escapeHtml(typographize(redacted.colophonNotice))}</p>
    </div>`,
  });

  // Populate Adaptive Editorial Table of Contents now that every Roman & Arabic folio is finalized!
  const frontTocItems = [
    { label: 'Archival Preface & Methodology', folio: prefaceRef.displayFolio },
    { label: 'Family Overview & Synoptic Timeline', folio: overviewRef.displayFolio },
    ...(pedigreeRef ? [{ label: 'Ancestor Pedigree Charts', folio: pedigreeRef.displayFolio }] : []),
  ];
  const chapterTocItems = chapterSummaries.map((ch, idx) => ({
    num: toRomanUpper(idx + 1),
    label: ch.title,
    subtitle: chapters[idx]?.subtitle ?? '',
    meta: pluralize(ch.personCount, 'dossier'),
    folio: ch.displayStartFolio ?? String(ch.startPage),
  }));
  const backTocItems = [
    ...(platesStartFolio
      ? [{ label: 'Selected Archival Plates & Historic Sites', folio: platesStartFolio }]
      : []),
    { label: 'Historical Place Gazetteer', folio: gazetteerStartFolio },
    { label: 'Archival Migration Atlas', folio: mapRef.displayFolio },
    { label: 'Source Citations & Provenance Endnotes', folio: endnotesStartFolio },
    { label: 'Surname & Place Index', folio: indexStartFolio },
    { label: 'Colophon', folio: colophonRef.displayFolio },
  ];

  const totalTocRows = frontTocItems.length + chapterTocItems.length + backTocItems.length;
  const useSingleColToc = isNarrowPortraitTrim || (isTallPortraitTrim && totalTocRows <= 20);
  const useSpaciousToc = isTallPortraitTrim && totalTocRows <= 16;
  const isSpaciousLandscapeTrim = !isNarrowPortraitTrim && !isCompactLandscapeTrim && !isTallPortraitTrim;
  const showTocChapterSubtitles =
    (isTallPortraitTrim && chapterTocItems.length <= 7) ||
    (isSpaciousLandscapeTrim && chapterTocItems.length <= 5);

  const renderTocRow = (
    label: string,
    folio: string,
    num?: string,
    meta?: string,
    chapterSub?: string
  ): string => {
    const rowHtml = `<div class="toc-row">
      ${num ? `<span class="toc-chapter-num">${escapeHtml(num)}</span>` : ''}
      <span class="toc-label">${escapeHtml(label)}${meta ? `<span class="toc-meta">(${escapeHtml(meta)})</span>` : ''}</span>
      <span class="toc-dots"></span>
      <span class="toc-folio">${escapeHtml(folio)}</span>
    </div>`;
    if (chapterSub?.trim()) {
      return `<div class="toc-row-block">
        ${rowHtml}
        <div class="toc-chapter-sub">${escapeHtml(chapterSub.trim())}</div>
      </div>`;
    }
    return rowHtml;
  };

  const tocGridClasses = [
    'toc-grid',
    ...(useSingleColToc ? ['toc-single-col'] : []),
    ...(useSpaciousToc ? ['toc-spacious'] : []),
  ].join(' ');

  const tocHtml = `<div class="${tocGridClasses}">
    <div>
      <div class="toc-group">
        <div class="toc-group-label">Front Matter</div>
        ${frontTocItems.map((it) => renderTocRow(it.label, it.folio)).join('')}
      </div>
      <div class="toc-group">
        <div class="toc-group-label">Lineage Chapters</div>
        ${chapterTocItems
          .map((it) =>
            renderTocRow(
              it.label,
              it.folio,
              it.num,
              it.meta,
              showTocChapterSubtitles ? it.subtitle : undefined
            )
          )
          .join('')}
      </div>
    </div>
    <div>
      <div class="toc-group">
        <div class="toc-group-label">Reference &amp; Back Matter</div>
        ${backTocItems.map((it) => renderTocRow(it.label, it.folio)).join('')}
      </div>
    </div>
  </div>`;

  const tocPlainLines: string[] = [
    ...frontTocItems.map((it) => `${it.label}  ${it.folio}`),
    ...chapterTocItems.map((it) => `Chapter ${it.num}: ${it.label}  ${it.folio}`),
    ...backTocItems.map((it) => `${it.label}  ${it.folio}`),
  ];

  // Resolve any {{PERSON_PG:<id>}} cross-reference tokens (e.g. Frontispiece dossier link)
  for (let i = 0; i < pages.length; i += 1) {
    const pg = pages[i];
    if (!pg) continue;
    const hasHtmlPersonToken = Boolean(pg.htmlContent?.includes('{{PERSON_PG:'));
    const hasLinePersonToken = pg.lines.some((ln) => ln.includes('{{PERSON_PG:'));
    if (hasHtmlPersonToken || hasLinePersonToken) {
      const resolvedHtml = hasHtmlPersonToken
        ? pg.htmlContent
            ?.replace(/\{\{PERSON_PG:([^}]+)\}\}/g, (_m, pid: string) => {
              const folio = dossierBodyPageByPersonId.get(pid);
              return folio ? String(folio) : '';
            })
            .replace(/<span class="middot">·<\/span>see p\. \./g, '.')
        : pg.htmlContent;
      const resolvedLines = hasLinePersonToken
        ? pg.lines.map((ln) =>
            ln
              .replace(/\{\{PERSON_PG:([^}]+)\}\}/g, (_m, pid: string) => {
                const folio = dossierBodyPageByPersonId.get(pid);
                return folio ? String(folio) : '';
              })
              .replace(/\s*·\s*see p\.\s*\.?$/, '')
          )
        : pg.lines;
      pages[i] = { ...pg, htmlContent: resolvedHtml, lines: resolvedLines };
    }
  }

  const existingTocPage = pages[tocPageIndex];
  if (existingTocPage) {
    pages[tocPageIndex] = {
      ...existingTocPage,
      lines: tocPlainLines,
      htmlContent: tocHtml,
    };
  }

  // Enforce hardcover minimum 24 pages & even page count (Lulu/IngramSpark POD gate)
  const rawContentPages = pages.length;
  const pageCountNorm = normalizeBookPageCount(rawContentPages, {
    allowExceedMaxPages: opts.allowExceedMaxPages,
  });
  for (let i = 0; i < pageCountNorm.ledgerPages; i += 1) {
    pushPage({
      kind: 'notes-ledger',
      sectionTitle: 'Family Notes Ledger',
      heading: 'Family Notes & Provenance Ledger',
      subtitle: 'Ruled archival leaf for handwritten annotations and family provenance',
      lines: [],
      footnotes: [],
      htmlContent: `<div class="ledger-lines">${Array.from({ length: 14 }, () => '<div class="ledger-rule"></div>').join('')}</div>`,
    });
  }
  if (pageCountNorm.versoPad) {
    pushPage({
      kind: 'blank-verso',
      sectionTitle: '',
      heading: '',
      lines: [],
      footnotes: [],
      suppressRunningHead: true,
      suppressFolio: true,
    });
  }

  const spec: BookPhysicalSpec = {
    trimPreset,
    binding,
    paperStock,
    interiorPageCount: pageCountNorm.finalPages,
  };
  const interiorGeometry = computeInteriorGeometry(spec);
  const coverDimensions = computeCoverDimensionsOffline(spec, resolveLuluPodPackageId(spec));

  const interiorHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} — Archival Interior</title>
  <style>${buildBookInteriorCss(interiorGeometry, proofMarks)}</style>
</head>
<body data-edition="${edition}" data-trim="${trimPreset}" data-pages="${pageCountNorm.finalPages}">
  ${pages.map((page) => renderPageHtml(page, title)).join('\n')}
</body>
</html>`;

  const coverHtml = renderBookCoverHtml({
    title,
    subtitle,
    familyName,
    colophonNotice: redacted.colophonNotice,
    coverDimensions,
    accentColor: brand.accent,
    proofMarks,
    editionYear,
    editorialSummary: `This hardcover archival monograph preserves ${pluralize(scopedPeople.length, 'documented life', 'documented lives')} across ${pluralize(totalGenerations, 'generation')} of the ${familyName} lineage (${lifeSpanForSubtitle.earliestYear !== '—' ? lifeSpanForSubtitle.earliestYear : earliestYear}–${latestYear}), uniting structured biographical dossiers, exhibition photographic plates, an archival migration atlas, and archival documentary provenance endnotes.`,
    stats: {
      generations: totalGenerations,
      people: scopedPeople.length,
      plates: scopedMedia.length,
      sources: citedSourcesOrdered.length,
    },
  });

  const report: BookBuildReport = {
    title,
    subtitle,
    familyName,
    edition,
    colophonNotice: redacted.colophonNotice,
    generatedAt,
    scope: {
      branchId: opts.branchId?.trim() || null,
      rootPersonId: opts.rootPersonId?.trim() || null,
    },
    counts: {
      includedPeople: scopedPeople.length,
      excludedLivingPeople: redacted.excludedLivingPeopleCount,
      includedEvents: scopedEvents.length,
      includedPlaces: gazetteerPlaces.length,
      includedSources: citedSourcesOrdered.length,
      includedMedia: scopedMedia.length,
      excludedLivingMedia: redacted.excludedLivingMediaCount,
      includedNarratives: scopedNarratives.length,
      rawContentPages,
      paddingPages: pageCountNorm.paddingPages,
      finalPageCount: pageCountNorm.finalPages,
    },
    spec,
    interiorGeometry,
    coverDimensions,
    chapters: chapterSummaries,
    imageAudits,
    warnings,
    privacy: {
      edition,
      livingPeopleExcluded: redacted.excludedLivingPeopleCount,
      livingMediaExcluded: redacted.excludedLivingMediaCount,
      reviewFlagsDetected: redacted.reviewFlags.length,
      reviewFlagsAcknowledged: redacted.reviewFlagsAcknowledged,
    },
  };

  return {
    report,
    pages,
    indexEntries,
    interiorHtml,
    coverHtml,
  };
}
