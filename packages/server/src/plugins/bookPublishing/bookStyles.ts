import { renderKinloomMarkPaths } from '@kinloom/core';
import { escapeHtml, typographize } from './bookFormatting.js';
import type { BookInteriorGeometry, CoverDimensionsResult } from './types.js';

export const ARCHIVAL_SERIF_STACK = "'Caladea', 'DejaVu Serif', Georgia, serif";
export const ARCHIVAL_MONO_STACK = "'DejaVu Sans Mono', monospace";

export interface BookCoverRenderParams {
  readonly title: string;
  readonly subtitle: string;
  readonly familyName: string;
  readonly colophonNotice: string;
  readonly coverDimensions: CoverDimensionsResult;
  readonly accentColor: string;
  readonly proofMarks?: boolean;
  readonly editorialSummary?: string;
  readonly editionYear?: string;
  readonly stats?: {
    readonly generations: number;
    readonly people: number;
    readonly plates: number;
    readonly sources: number;
  };
}

/**
 * Splits a long cover title into two optically balanced display lines so it never
 * crowds the mitered gold frame edges.
 */
function splitBalancedTitleLines(title: string): readonly string[] {
  const clean = typographize(title.trim());
  if (clean.length <= 24) {
    return [clean];
  }
  const words = clean.split(/\s+/);
  if (words.length < 3) {
    return [clean];
  }
  let bestSplit = Math.ceil(words.length / 2);
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const diff = Math.abs(a.length - b.length);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i;
    }
  }
  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

/**
 * Renders the museum-grade cloth-and-foil wraparound hardcover spread HTML
 * (Back Cover + Top-to-Bottom Spine + Front Cover) with hinge-compensated
 * optical centering, double-rule mitered gold framing, and barcode quiet zone.
 */
export function renderBookCoverHtml(params: BookCoverRenderParams): string {
  const dims = params.coverDimensions;
  const wrapIn = dims.wrapAllowanceIn;
  const spineIn = dims.spineWidthIn;
  const panelWidthIn = Number(((dims.totalWidthIn - 2 * wrapIn - spineIn) / 2).toFixed(3));
  const panelHeightIn = Number((dims.totalHeightIn - 2 * wrapIn).toFixed(3));
  const isCompactPanel = panelWidthIn <= 6.8;
  const barcode = dims.barcodeClearanceIn;
  const goldPrimary = '#C9A45C';
  const goldMuted = '#9E7F47';
  const ivory = '#F5F0E6';
  const parchment = '#D6CFC2';
  const clothBg = '#1D2D44';
  const editionYear = params.editionYear ?? '2026';

  const titleLines = splitBalancedTitleLines(params.title);
  const cleanSubtitle = typographize(params.subtitle);
  const cleanTitle = typographize(params.title);
  const cleanColophon = typographize(params.colophonNotice);
  const cleanSummary = typographize(
    params.editorialSummary ??
      `An archival family monograph preserving documented biographies, original records, historic places, and lineage plates of the ${params.familyName} archive.`
  );

  const spineTitle = cleanTitle.toUpperCase();
  const spineFontPt = Math.max(7.5, Math.min(10.5, Number((dims.maxSpineTextHeightIn * 36).toFixed(1))));
  const coverTitlePt = isCompactPanel ? 24 : 34;
  const coverSubPt = isCompactPanel ? 11 : 13.5;
  const innerPadSpec = isCompactPanel ? '0.42in 0.42in 0.40in' : '0.55in 0.72in 0.50in';
  const backPadSpec = isCompactPanel ? '0.45in 0.45in 0.42in' : '0.65in 0.78in 0.55in';

  const stats = params.stats;
  const statsMarkup = stats
    ? `<div class="cover-back-stats">
        <div class="cover-stat"><span class="cover-stat-num">${stats.generations}</span><span class="cover-stat-label">Generations</span></div>
        <div class="cover-stat"><span class="cover-stat-num">${stats.people}</span><span class="cover-stat-label">Documented Lives</span></div>
        <div class="cover-stat"><span class="cover-stat-num">${stats.plates}</span><span class="cover-stat-label">Archival Plates</span></div>
        <div class="cover-stat"><span class="cover-stat-num">${stats.sources}</span><span class="cover-stat-label">Archival Sources</span></div>
      </div>`
    : '';

  const cornerOrnaments = `
    <span class="corner-orn corner-tl"></span>
    <span class="corner-orn corner-tr"></span>
    <span class="corner-orn corner-bl"></span>
    <span class="corner-orn corner-br"></span>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(cleanTitle)} — Hardcover Wraparound</title>
  <style>
    @page {
      size: ${dims.totalWidthIn}in ${dims.totalHeightIn}in;
      margin: 0;
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: ${dims.totalWidthIn}in;
      height: ${dims.totalHeightIn}in;
      background: ${clothBg};
      color: ${ivory};
      font-family: ${ARCHIVAL_SERIF_STACK};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      overflow: hidden;
    }
    .cover-canvas {
      position: relative;
      width: ${dims.totalWidthIn}in;
      height: ${dims.totalHeightIn}in;
      background-color: ${clothBg};
      /* Continuous print-safe archival indigo tone (<= 240% CMYK TAC, zero tiling seams) */
      background-image:
        radial-gradient(ellipse at 50% 48%, rgba(255, 250, 240, 0.04) 0%, rgba(18, 29, 46, 0.16) 100%);
      overflow: hidden;
    }
    .cover-panel {
      position: absolute;
      top: ${wrapIn}in;
      height: ${panelHeightIn}in;
      ${params.proofMarks ? `outline: 1px dashed ${goldPrimary};` : ''}
    }
    .cover-back {
      left: ${wrapIn}in;
      width: ${panelWidthIn}in;
      /* Hinge-compensated live safe area: outer 0.625in, spine-hinge 0.45in */
      padding: ${isCompactPanel ? '0.48in 0.38in 0.35in 0.50in' : '0.625in 0.45in 0.375in 0.625in'};
    }
    .cover-spine {
      left: ${wrapIn + panelWidthIn}in;
      width: ${spineIn}in;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      padding: 0.625in 0;
      ${params.proofMarks ? 'border-left: 1px dashed rgba(201,164,92,0.55); border-right: 1px dashed rgba(201,164,92,0.55);' : ''}
    }
    .cover-front {
      left: ${wrapIn + panelWidthIn + spineIn}in;
      width: ${panelWidthIn}in;
      /* Hinge-compensated live safe area: spine-hinge 0.45in, outer 0.625in */
      padding: ${isCompactPanel ? '0.48in 0.50in 0.48in 0.38in' : '0.625in 0.625in 0.625in 0.45in'};
    }

    /* Front Cover Double-Rule Mitered Gold Foil Frame */
    .front-frame-outer {
      position: relative;
      width: 100%;
      height: 100%;
      border: 1.5pt solid ${goldPrimary};
      padding: 6pt;
    }
    .front-frame-inner {
      position: relative;
      width: 100%;
      height: 100%;
      border: 0.85pt solid ${goldMuted};
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      padding: ${innerPadSpec};
      text-align: center;
    }
    .corner-orn {
      position: absolute;
      width: 10pt;
      height: 10pt;
      border: 1pt solid ${goldPrimary};
      background: ${clothBg};
    }
    .corner-tl { top: -1.5pt; left: -1.5pt; border-right: 0.8pt solid ${goldPrimary}; border-bottom: 0.8pt solid ${goldPrimary}; }
    .corner-tr { top: -1.5pt; right: -1.5pt; border-left: 0.8pt solid ${goldPrimary}; border-bottom: 0.8pt solid ${goldPrimary}; }
    .corner-bl { bottom: -1.5pt; left: -1.5pt; border-right: 0.8pt solid ${goldPrimary}; border-top: 0.8pt solid ${goldPrimary}; }
    .corner-br { bottom: -1.5pt; right: -1.5pt; border-left: 0.8pt solid ${goldPrimary}; border-top: 0.8pt solid ${goldPrimary}; }

    .cover-eyebrow {
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-size: ${isCompactPanel ? '7.8pt' : '9pt'};
      letter-spacing: ${isCompactPanel ? '0.20em' : '0.28em'};
      text-transform: uppercase;
      color: ${goldPrimary};
    }
    .cover-crest-row {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 14pt;
      margin-top: 8pt;
    }
    .cover-crest-rule {
      width: ${isCompactPanel ? '28pt' : '42pt'};
      height: 0.85pt;
      background: ${goldMuted};
    }
    .cover-crest-box {
      width: 42pt;
      height: 42pt;
      border: 0.85pt solid ${goldMuted};
      display: flex;
      align-items: center;
      justify-content: center;
      transform: rotate(45deg);
    }
    .cover-crest-box svg {
      transform: rotate(-45deg);
    }
    .cover-title-block {
      display: flex;
      flex-direction: column;
      align-items: center;
      margin: auto 0;
      padding: 8pt 0;
    }
    .cover-title {
      margin: 0;
      font-size: ${coverTitlePt}pt;
      line-height: 1.16;
      font-weight: 400;
      letter-spacing: 0.015em;
      color: ${ivory};
      text-wrap: balance;
    }
    .cover-title-line {
      display: block;
    }
    .cover-divider {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8pt;
      margin: 16pt 0 14pt;
    }
    .cover-divider-line {
      width: 36pt;
      height: 0.75pt;
      background: ${goldPrimary};
    }
    .cover-divider-diamond {
      width: 5pt;
      height: 5pt;
      background: ${goldPrimary};
      transform: rotate(45deg);
    }
    .cover-subtitle {
      margin: 0;
      font-size: ${coverSubPt}pt;
      line-height: 1.4;
      font-style: italic;
      color: ${parchment};
      max-width: 7.2in;
      text-wrap: balance;
    }
    .cover-imprint {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 5pt;
    }
    .cover-imprint-rule {
      width: 28pt;
      height: 0.85pt;
      background: ${goldMuted};
      margin-bottom: 3pt;
    }
    .cover-imprint-name {
      font-size: 8.5pt;
      letter-spacing: 0.26em;
      text-transform: uppercase;
      color: ${goldPrimary};
    }
    .cover-imprint-year {
      font-size: 7.5pt;
      letter-spacing: 0.22em;
      color: ${goldMuted};
    }

    /* Spine: Raised-band gold rules + Top-to-Bottom US/UK standard title */
    .spine-band {
      width: 68%;
      display: flex;
      flex-direction: column;
      gap: 2.5pt;
    }
    .spine-band-thick { height: 1.5pt; background: ${goldPrimary}; }
    .spine-band-thin { height: 0.85pt; background: ${goldMuted}; }
    .cover-spine-text {
      writing-mode: vertical-rl;
      font-weight: 600;
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-size: ${spineFontPt}pt;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: ${ivory};
      white-space: nowrap;
      margin: auto 0;
    }
    .spine-mark {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6pt;
    }

    /* Back Cover Editorial Frame & Protected Barcode Quiet Zone */
    .back-frame {
      position: relative;
      width: 100%;
      height: 100%;
      border: 0.85pt solid ${goldMuted};
      padding: ${backPadSpec};
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .back-editorial {
      max-width: 6.8in;
    }
    .back-eyebrow {
      font-size: 8.5pt;
      letter-spacing: 0.25em;
      text-transform: uppercase;
      color: ${goldPrimary};
      margin-bottom: 10pt;
    }
    .back-title-echo {
      margin: 0 0 10pt;
      font-size: ${isCompactPanel ? '14pt' : '16pt'};
      font-weight: 400;
      font-style: italic;
      color: ${ivory};
    }
    .back-rule {
      width: 48pt;
      height: 0.75pt;
      background: ${goldPrimary};
      margin-bottom: 14pt;
    }
    .back-summary {
      margin: 0;
      font-size: ${isCompactPanel ? '9.6pt' : '10.5pt'};
      line-height: 1.62;
      color: ${parchment};
    }
    .cover-back-stats {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      flex-wrap: wrap;
      gap: ${isCompactPanel ? '10pt' : '14pt'};
      padding: 14pt 0;
      border-top: 0.8pt solid ${goldMuted};
      border-bottom: 0.8pt solid ${goldMuted};
      margin: 18pt 0;
    }
    .cover-back-stats > div { display: flex; flex-direction: column; gap: 3pt; }
    .cover-stat {
      display: flex;
      flex-direction: column;
      gap: 3pt;
    }
    .cover-stat-num {
      font-size: ${isCompactPanel ? '16pt' : '19pt'};
      line-height: 1.1;
      color: ${goldPrimary};
      font-variant-numeric: tabular-nums;
    }
    .cover-stat-label {
      font-size: ${isCompactPanel ? '6.4pt' : '7pt'};
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: ${parchment};
    }
    .back-footer-row {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 0.4in;
    }
    .back-colophon {
      max-width: calc(100% - 2.35in);
      display: flex;
      flex-direction: column;
      gap: 5pt;
    }
    .back-press-row {
      display: flex;
      align-items: center;
      gap: 8pt;
    }
    .back-press-name {
      font-size: 8pt;
      letter-spacing: 0.22em;
      text-transform: uppercase;
      color: ${goldPrimary};
    }
    .back-edition-note {
      margin: 0;
      font-size: 8.2pt;
      line-height: 1.45;
      font-style: italic;
      color: ${parchment};
    }
    .cover-barcode-safe {
      position: absolute;
      left: ${barcode.xIn}in;
      bottom: ${barcode.yIn}in;
      width: ${barcode.widthIn}in;
      height: ${barcode.heightIn}in;
      background: transparent;
      ${params.proofMarks ? `border: 1px dashed ${goldPrimary};` : ''}
    }
  </style>
</head>
<body>
  <div class="cover-canvas" data-total-width-in="${dims.totalWidthIn}" data-total-height-in="${dims.totalHeightIn}" data-spine-width-in="${spineIn}">
    <section class="cover-panel cover-back" aria-label="Back cover">
      <div class="back-frame">
        ${cornerOrnaments}
        <div class="back-editorial">
          <div class="back-eyebrow">About This Archive</div>
          <h2 class="back-title-echo">${escapeHtml(cleanTitle)}</h2>
          <div class="back-rule"></div>
          <p class="back-summary">${escapeHtml(cleanSummary)}</p>
          ${statsMarkup}
        </div>
        <div class="back-footer-row">
          <div class="back-colophon">
            <div class="back-press-row">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths(goldPrimary, ivory)}</svg>
              <span class="back-press-name">Kinloom Archival Press</span>
            </div>
            <p class="back-edition-note">${escapeHtml(cleanColophon)}</p>
          </div>
        </div>
      </div>
    </section>

    <section class="cover-panel cover-spine" aria-label="Spine" data-spine-text="${dims.allowSpineText ? 'enabled' : 'disabled'}">
      <div class="spine-band"><span class="spine-band-thick"></span><span class="spine-band-thin"></span></div>
      ${dims.allowSpineText ? `<div class="cover-spine-text">${escapeHtml(spineTitle)}</div>` : '<!-- Spine text intentionally omitted (< 80 pages) --><span></span>'}
      <div class="spine-mark">
        ${dims.allowSpineText ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths(goldPrimary, ivory)}</svg>` : ''}
        <div class="spine-band" style="width:100%;min-width:12pt;"><span class="spine-band-thin"></span><span class="spine-band-thick"></span></div>
      </div>
    </section>

    <section class="cover-panel cover-front" aria-label="Front cover">
      <div class="front-frame-outer">
        ${cornerOrnaments}
        <div class="front-frame-inner">
          <div>
            <div class="cover-eyebrow">${escapeHtml(typographize(params.familyName))} · Archival Monograph</div>
            <div class="cover-crest-row">
              <span class="cover-crest-rule"></span>
              <span class="cover-crest-box">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">${renderKinloomMarkPaths(goldPrimary, ivory)}</svg>
              </span>
              <span class="cover-crest-rule"></span>
            </div>
          </div>

          <div class="cover-title-block">
            <h1 class="cover-title">${titleLines.map((l) => `<span class="cover-title-line">${escapeHtml(l)}</span>`).join('')}</h1>
            <div class="cover-divider">
              <span class="cover-divider-line"></span>
              <span class="cover-divider-diamond"></span>
              <span class="cover-divider-line"></span>
            </div>
            <p class="cover-subtitle">${escapeHtml(cleanSubtitle)}</p>
          </div>

          <div class="cover-imprint">
            <span class="cover-imprint-rule"></span>
            <span class="cover-imprint-name">Kinloom Archival Press</span>
            <span class="cover-imprint-year">Archival Edition · ${escapeHtml(editionYear)}</span>
          </div>
        </div>
      </div>
    </section>

    <div class="cover-barcode-safe" aria-label="Publisher barcode quiet zone"></div>
  </div>
</body>
</html>`;
}

/**
 * Generates the museum-grade interior print stylesheet enforcing:
 * - Zero `@page` margin (single source of truth; fixes Chromium printToPDF overflow crash!)
 * - Exact locked `.book-page` bleed box (`width` + `height` + `overflow: hidden`)
 * - Van de Graaf-adapted asymmetric Recto/Verso margins (inner gutter > outer fore-edge, generous foot)
 * - Outer-edge mirrored folios (`>= 0.50in` from trim) & mirrored single-title serif running heads
 * - Classic Bringhurst paragraph rhythm (`1.35em` first-line indent OR vertical spacing, never both)
 * - Tabular numerals, right-aligned numeric headers/columns, zero vertical table cages, and `1px` `10%`-alpha inner keylines
 */
export function buildBookInteriorCss(geom: BookInteriorGeometry, proofMarks: boolean): string {
  const bleedIn = geom.bleedIn;
  const isNarrowPortrait = geom.trimWidthIn <= 6.8;
  const isMediumWidth = geom.trimWidthIn <= 8.8;
  const isCompactHeight = geom.trimHeightIn <= 7.5;
  const isTallPortrait = !isNarrowPortrait && geom.trimHeightIn >= 10.0;
  const isWideLandscape = !isNarrowPortrait && !isCompactHeight && !isTallPortrait;

  const innerPadIn = Number(
    (bleedIn + Math.max(geom.insideGutterIn, isNarrowPortrait ? 0.65 : 0.875)).toFixed(4)
  );
  const outerPadIn = Number((bleedIn + (isNarrowPortrait ? 0.55 : isMediumWidth ? 0.68 : 0.825)).toFixed(4));
  const topPadIn = Number((bleedIn + (isCompactHeight ? 0.66 : isNarrowPortrait ? 0.68 : 0.78)).toFixed(4));
  const bottomPadIn = Number(
    (bleedIn + (isCompactHeight ? 0.82 : isNarrowPortrait ? 0.84 : 0.96)).toFixed(4)
  );
  const headYIn = Number((bleedIn + (isCompactHeight ? 0.36 : 0.42)).toFixed(4));
  const folioYIn = Number((bleedIn + 0.52).toFixed(4)); // Strictly >= 0.50in from trim!

  const dossierRailWidth = isNarrowPortrait ? '1.58in' : isMediumWidth ? '2.36in' : '3.04in';
  const dossierGap = isNarrowPortrait ? '0.18in' : isMediumWidth ? '0.28in' : '0.36in';
  const tocGridCols = isNarrowPortrait ? '1fr' : '1fr 1fr';
  const prefaceGridCols = isNarrowPortrait ? '1fr' : '1.45fr 1fr';
  const gazetteerCols = geom.trimWidthIn <= 9.2 ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)';
  const indexColCount = isMediumWidth ? 2 : 3;
  const endnoteColCount = isNarrowPortrait ? 1 : 2;
  const bioContColCount = isNarrowPortrait ? 1 : 2;
  const rosterColCount = isNarrowPortrait ? 2 : 3;
  const milestoneCols = isNarrowPortrait ? 'repeat(2, 1fr)' : 'repeat(3, 1fr)';
  const plateHeroCols = isNarrowPortrait || isTallPortrait ? '1fr' : '1.75fr 1fr';
  const plateMultiCols = isNarrowPortrait || isTallPortrait ? '1fr' : 'repeat(2, 1fr)';

  return `
    @page {
      size: ${geom.bleedWidthIn}in ${geom.bleedHeightIn}in;
      margin: 0;
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: ${geom.bleedWidthIn}in;
      background: #FCF9F2;
      color: #1A1D23;
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-kerning: normal;
      font-variant-ligatures: common-ligatures contextual;
      orphans: 3;
      widows: 3;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }

    .book-page {
      position: relative;
      width: ${geom.bleedWidthIn}in;
      height: ${geom.bleedHeightIn}in;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      background: #FCF9F2;
      break-after: page;
      page-break-after: always;
      break-inside: avoid;
      ${proofMarks ? `outline: 1px dashed #7A4612; outline-offset: -${bleedIn}in;` : ''}
    }
    .book-page:last-child {
      break-after: auto;
      page-break-after: auto;
    }

    /* True Recto (odd) / Verso (even) asymmetric binding gutter & fore-edge margins */
    .book-page.is-recto {
      padding: ${topPadIn}in ${outerPadIn}in ${bottomPadIn}in ${innerPadIn}in;
    }
    .book-page.is-verso {
      padding: ${topPadIn}in ${innerPadIn}in ${bottomPadIn}in ${outerPadIn}in;
    }

    /* Running Heads: Mirrored single-title serif small caps (CMOS 1.10-1.14) */
    .book-running-head {
      position: absolute;
      top: ${headYIn}in;
      display: flex;
      align-items: baseline;
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-size: 7.8pt;
      font-variant-caps: small-caps;
      letter-spacing: 0.13em;
      text-transform: uppercase;
      color: #5C5549;
      border-bottom: 0.5pt solid #D4C8B4;
      padding-bottom: 4pt;
    }
    .book-page.is-recto .book-running-head {
      left: ${innerPadIn}in;
      right: ${outerPadIn}in;
      justify-content: flex-end;
    }
    .book-page.is-verso .book-running-head {
      left: ${outerPadIn}in;
      right: ${innerPadIn}in;
      justify-content: flex-start;
    }

    /* Outer-Edge Mirrored Folios & Centered Drop Folios (>= 0.52in from trim) */
    .book-folio {
      position: absolute;
      bottom: ${folioYIn}in;
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-size: 9pt;
      font-variant-numeric: tabular-nums;
      color: #4E4A42;
      letter-spacing: 0.04em;
    }
    .book-page.is-recto .book-folio { right: ${outerPadIn}in; left: auto; }
    .book-page.is-verso .book-folio { left: ${outerPadIn}in; right: auto; }
    .book-folio.is-drop-folio {
      left: 0 !important;
      right: 0 !important;
      text-align: center;
    }

    /* Display & Blank Pages: Blind Folios & Suppressed Running Heads */
    .book-page.no-running-head .book-running-head { display: none; }
    .book-page.no-folio .book-folio { display: none; }

    /* Shared Typographic Hierarchy & Heading Keep-With-Next Discipline */
    h1, h2, h3, h4,
    .book-section-kicker,
    .book-page-heading,
    .book-page-subtitle,
    .bio-subhead,
    .rail-section-label,
    .toc-group-label,
    .chapter-roster-title,
    .index-section-title,
    .index-letter,
    .colophon-heading {
      break-after: avoid;
      page-break-after: avoid;
    }

    .book-section-kicker {
      font-size: 8pt;
      letter-spacing: 0.20em;
      text-transform: uppercase;
      color: #8A6B3E;
      margin: 0 0 4pt;
    }
    .book-page-heading {
      margin: 0 0 4pt;
      font-size: ${isNarrowPortrait ? '17pt' : '20pt'};
      line-height: 1.16;
      font-weight: 400;
      color: #1B2A4A;
      letter-spacing: 0.01em;
      text-wrap: balance;
    }
    .heading-continued {
      font-weight: 400;
      font-style: italic;
      font-size: ${isNarrowPortrait ? '11.5pt' : '13pt'};
      color: #5C5549;
    }
    .book-page-subtitle {
      margin: 0 0 ${isCompactHeight ? '8pt' : '11pt'};
      font-style: italic;
      color: #5C5549;
      font-size: ${isNarrowPortrait ? '9.6pt' : '10.5pt'};
      line-height: 1.35;
    }
    .book-heading-rule {
      width: 100%;
      height: 0.85pt;
      background: #D4C8B4;
      margin: 0 0 ${isCompactHeight ? '9pt' : '12pt'};
    }
    .book-page-content {
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
    }
    .book-plate-frame {
      break-inside: avoid;
      page-break-inside: avoid;
    }

    /* Half-Title (p. i, Recto) */
    .display-half-title {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      padding-top: ${isCompactHeight ? '1.6in' : '2.1in'};
      text-align: center;
    }
    .display-half-title h1 {
      margin: 0;
      font-size: ${isNarrowPortrait ? '20pt' : '24pt'};
      font-weight: 400;
      letter-spacing: 0.04em;
      color: #1B2A4A;
      text-wrap: balance;
    }
    .orn-rule {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 7pt;
      margin: 14pt 0;
    }
    .orn-rule-line { width: 34pt; height: 0.85pt; background: #B08D57; }
    .orn-rule-diamond { width: 4.5pt; height: 4.5pt; background: #B08D57; transform: rotate(45deg); }

    /* Frontispiece (p. ii, Verso) */
    .frontispiece-wrap {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12pt;
      break-inside: avoid;
    }
    .frontispiece-mat {
      background: #F3EFE6;
      border: 0.5pt solid #C8C1B4;
      padding: 12pt;
      max-width: ${isNarrowPortrait ? '86%' : '72%'};
      max-height: 76%;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .frontispiece-mat img {
      display: block;
      max-width: 100%;
      max-height: ${isCompactHeight ? '3.5in' : '4.6in'};
      object-fit: contain;
      border: 0.5pt solid #C8C1B4;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
    }
    .frontispiece-caption {
      font-size: 8.5pt;
      font-style: italic;
      color: #5C5549;
      text-align: center;
      max-width: 4.5in;
      text-wrap: balance;
    }

    /* Full Title Page (p. iii, Recto) */
    .display-title-page {
      height: 100%;
      border: 0.8pt solid #D4C8B4;
      padding: 5pt;
    }
    .display-title-inner {
      height: 100%;
      border: 0.5pt solid #B08D57;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      padding: ${isNarrowPortrait ? '0.48in 0.42in 0.42in' : '0.72in 0.85in 0.55in'};
      text-align: center;
    }
    .display-title-eyebrow {
      font-size: ${isNarrowPortrait ? '7.6pt' : '8.5pt'};
      letter-spacing: ${isNarrowPortrait ? '0.18em' : '0.24em'};
      text-transform: uppercase;
      color: #8A6B3E;
    }
    .display-title-main {
      margin: 0;
      font-size: ${isNarrowPortrait ? '22pt' : '31pt'};
      line-height: 1.18;
      font-weight: 400;
      color: #1B2A4A;
      text-wrap: balance;
    }
    .display-title-sub {
      margin: 0 auto;
      font-size: ${isNarrowPortrait ? '11pt' : '13pt'};
      font-style: italic;
      color: #4E4A42;
      max-width: 6.4in;
      text-align: center;
      text-wrap: balance;
    }
    .display-title-imprint {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 5pt;
    }
    .display-title-imprint-name {
      font-size: 8.5pt;
      letter-spacing: 0.24em;
      text-transform: uppercase;
      color: #1B2A4A;
    }
    .display-title-imprint-meta {
      font-size: 8.5pt;
      font-style: italic;
      color: #6B6458;
    }

    /* Copyright / Imprint Page (p. iv, Verso) */
    .copyright-wrap {
      height: 100%;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      padding-bottom: 0.25in;
      max-width: 6.2in;
      font-size: 9pt;
      line-height: 1.55;
      color: #3E3A34;
    }
    .copyright-wrap p {
      margin: 0 0 8pt;
      text-indent: 0;
    }
    .copyright-title {
      font-size: 10pt;
      font-variant-caps: small-caps;
      letter-spacing: 0.10em;
      color: #1B2A4A;
      margin-bottom: 8pt !important;
    }
    .copyright-rule {
      width: 48pt;
      height: 0.5pt;
      background: #B08D57;
      margin: 10pt 0;
    }

    /* Dedication Page (p. v, Recto — NO "Dedication" heading per CMOS 1.36) */
    .dedication-wrap {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-start;
      padding-top: ${isCompactHeight ? '1.55in' : '2.15in'};
      text-align: center;
    }
    .dedication-text {
      margin: 0;
      max-width: 5.4in;
      font-size: ${isNarrowPortrait ? '11.5pt' : '13pt'};
      line-height: 1.65;
      font-style: italic;
      color: #2B2F36;
      text-wrap: balance;
    }

    /* Table of Contents: Grouped with true CSS dotted leaders & right-aligned tabular numerals */
    .toc-grid {
      display: grid;
      grid-template-columns: ${tocGridCols};
      gap: ${isNarrowPortrait ? '14pt' : '0.48in'};
      margin-top: 4pt;
    }
    .toc-grid.toc-single-col {
      grid-template-columns: 1fr;
      max-width: 6.35in;
      gap: 16pt;
    }
    .toc-grid.toc-spacious {
      padding-top: 10pt;
    }
    .toc-group-label {
      font-size: 7.8pt;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #8A6B3E;
      border-bottom: 0.5pt solid #D4C8B4;
      padding-bottom: 3pt;
      margin: 0 0 8pt;
    }
    .toc-grid.toc-spacious .toc-group-label {
      font-size: 8.2pt;
      padding-bottom: 4pt;
      margin-bottom: 9pt;
    }
    .toc-group + .toc-group { margin-top: 14pt; }
    .toc-grid.toc-spacious .toc-group + .toc-group { margin-top: 18pt; }
    .toc-row-block {
      break-inside: avoid;
    }
    .toc-row {
      display: flex;
      align-items: baseline;
      gap: 6pt;
      margin-bottom: 5.5pt;
      font-size: 9.2pt;
      line-height: 1.35;
      break-inside: avoid;
    }
    .toc-grid.toc-spacious .toc-row {
      font-size: 10pt;
      line-height: 1.44;
      margin-bottom: 7pt;
    }
    .toc-chapter-sub {
      padding-left: 28pt;
      margin: -3.5pt 0 8.5pt;
      font-size: 8.4pt;
      line-height: 1.35;
      font-style: italic;
      color: #5C5549;
      max-width: 92%;
      text-indent: 0;
    }
    ${
      isWideLandscape
        ? `.toc-grid:not(.toc-single-col):not(:has(.toc-group:nth-child(2) > :nth-child(5))) {
      padding-top: 22pt;
    }
    .toc-grid:not(.toc-single-col):not(:has(.toc-group:nth-child(2) > :nth-child(5))) .toc-group-label {
      font-size: 8.2pt;
      padding-bottom: 4.5pt;
      margin-bottom: 10.5pt;
    }
    .toc-grid:not(.toc-single-col):not(:has(.toc-group:nth-child(2) > :nth-child(5))) .toc-group + .toc-group {
      margin-top: 22pt;
    }
    .toc-grid:not(.toc-single-col):not(:has(.toc-group:nth-child(2) > :nth-child(5))) .toc-row {
      font-size: 10pt;
      line-height: 1.46;
      margin-bottom: 9.8pt;
    }
    .toc-grid:not(.toc-single-col):not(:has(.toc-group:nth-child(2) > :nth-child(5))) .toc-chapter-sub {
      margin: -3.5pt 0 10pt;
      line-height: 1.38;
    }`
        : ''
    }
    .toc-chapter-num {
      font-size: 8pt;
      letter-spacing: 0.08em;
      color: #8A6B3E;
      min-width: 24pt;
      font-variant-caps: small-caps;
      font-variant-numeric: tabular-nums;
    }
    .toc-label { color: #1A1D23; }
    .toc-meta { font-size: 8.5pt; font-style: italic; color: #6B6458; margin-left: 4pt; }
    .toc-dots {
      flex: 1 1 auto;
      border-bottom: 0.6pt dotted #A79D8A;
      min-width: 14pt;
      transform: translateY(-2pt);
    }
    .toc-folio {
      font-variant-numeric: tabular-nums;
      color: #1B2A4A;
      font-weight: 500;
      min-width: 20pt;
      text-align: right;
    }

    /* Preface & Methodology: Classic Bringhurst Paragraph Rhythm (First-line indent, 0 vertical gap) */
    .preface-grid {
      display: grid;
      grid-template-columns: ${isTallPortrait ? '1fr' : prefaceGridCols};
      gap: ${isTallPortrait ? '20pt' : isNarrowPortrait ? '7pt' : '0.45in'};
      ${isTallPortrait ? 'padding-top: 4pt;' : ''}
    }
    ${
      isTallPortrait
        ? `.preface-prose {
      column-count: 2;
      column-gap: 0.36in;
      column-fill: balance;
    }`
        : ''
    }
    .preface-prose p {
      margin: 0;
      text-indent: 0;
      font-size: ${isTallPortrait ? '10.1pt' : isNarrowPortrait ? '8.9pt' : '10pt'};
      line-height: ${isTallPortrait ? '1.55' : isNarrowPortrait ? '1.38' : '1.52'};
      text-align: justify;
      hyphens: auto;
      orphans: 3;
      widows: 3;
    }
    .preface-prose p + p {
      margin-top: 0;
      text-indent: 1.35em;
    }
    .preface-prose p.bio-para-opening::first-letter,
    .bio-para-opening::first-letter {
      float: left;
      font-size: 25.5pt;
      line-height: 0.78;
      font-weight: 400;
      color: #1B2A4A;
      padding: 2.5pt 2pt 0 0;
      margin-bottom: -2pt;
    }
    .preface-aside {
      ${
        isTallPortrait
          ? `display: grid;
      grid-template-columns: 1.12fr 1fr;
      gap: 0.38in;
      align-items: start;`
          : ''
      }
      border-left: ${isNarrowPortrait || isTallPortrait ? 'none' : '0.6pt solid #D4C8B4'};
      border-top: ${isNarrowPortrait || isTallPortrait ? '0.6pt solid #D4C8B4' : 'none'};
      padding-left: ${isNarrowPortrait || isTallPortrait ? '0' : '0.28in'};
      padding-top: ${isTallPortrait ? '16pt' : isNarrowPortrait ? '6pt' : '0'};
    }
    .preface-aside-block {
      min-width: 0;
    }
    .metrics-ledger {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: ${isTallPortrait ? '0' : isNarrowPortrait ? '6pt' : '14pt'};
      font-size: ${isTallPortrait ? '9.1pt' : isNarrowPortrait ? '8.1pt' : '9pt'};
    }
    .metrics-ledger th {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 6.8pt;
      font-weight: 600;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #6B6458;
      padding: 0 0 2.5pt;
      border-bottom: 0.6pt solid #D4C8B4;
      border-left: none;
      border-right: none;
      text-align: left;
    }
    .metrics-ledger th:last-child {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .metrics-ledger td {
      padding: ${isTallPortrait ? '4.2pt 0' : isNarrowPortrait ? '1.8pt 0' : '3.5pt 0'};
      border-bottom: 0.5pt solid #E3DCCD;
      border-left: none;
      border-right: none;
    }
    .metrics-ledger td:last-child {
      text-align: right;
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: ${isNarrowPortrait ? '8pt' : '8.5pt'};
      font-variant-numeric: tabular-nums;
      color: #1B2A4A;
      font-weight: 600;
    }
    .confidence-list {
      margin: ${isNarrowPortrait ? '3pt 0 0' : '6pt 0 0'};
      padding: 0;
      list-style: none;
      font-size: ${isTallPortrait ? '8.7pt' : isNarrowPortrait ? '7.9pt' : '8.6pt'};
      line-height: ${isTallPortrait ? '1.46' : isNarrowPortrait ? '1.30' : '1.44'};
      color: #3E3A34;
    }
    .confidence-list li {
      display: grid;
      grid-template-columns: 0.82in 1fr;
      gap: 8pt;
      align-items: start;
      margin-bottom: ${isTallPortrait ? '8pt' : isNarrowPortrait ? '3pt' : '6pt'};
      break-inside: avoid;
    }

    /* Overview & Synoptic Timeline */
    .overview-timeline-box {
      margin-bottom: 8pt;
      break-inside: avoid;
    }
    .book-timeline-svg,
    .book-pedigree-svg,
    .book-map-svg {
      width: 100%;
      height: auto;
      display: block;
    }
    .milestone-ledger {
      display: grid;
      grid-template-columns: ${milestoneCols};
      gap: 8pt 16pt;
      border-top: 0.6pt solid #D4C8B4;
      padding-top: 8pt;
    }
    .milestone-item {
      display: grid;
      grid-template-columns: 30pt 1fr;
      column-gap: 5pt;
      align-items: baseline;
      font-size: 8.3pt;
      line-height: 1.42;
      color: #242933;
      break-inside: avoid;
    }
    .milestone-year {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 7.5pt;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: #1B2A4A;
      margin-right: 4pt;
    }
    .milestone-place {
      font-style: italic;
      color: #6B6458;
    }

    /* Chapter Opener (Recto, Optical Vertical Centering + Multi-Column Subject Roster) */
    .chapter-opener-wrap {
      height: 100%;
      min-height: 82%;
      max-height: 100%;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      padding: 0;
    }
    .chapter-opener-wrap::before {
      content: '';
      flex: 1.15 1 0px;
      min-height: 0;
    }
    .chapter-opener-wrap::after {
      content: '';
      flex: 0.85 1 0px;
      min-height: 0;
    }
    .chapter-opener-hero {
      flex-shrink: 0;
      text-align: center;
      margin-bottom: ${isCompactHeight ? '0.13in' : isNarrowPortrait ? '0.16in' : '0.32in'};
    }
    .chapter-opener-hero .orn-rule {
      margin: ${isCompactHeight ? '7.5pt 0' : isNarrowPortrait ? '8.5pt 0' : '14pt 0'};
    }
    .chapter-kicker {
      font-size: ${isCompactHeight || isNarrowPortrait ? '8.2pt' : '9pt'};
      letter-spacing: 0.28em;
      text-transform: uppercase;
      color: #8A6B3E;
      margin: 0 0 ${isCompactHeight || isNarrowPortrait ? '5pt' : '8pt'};
    }
    .chapter-title-main {
      margin: 0;
      font-size: ${isNarrowPortrait ? '18pt' : isCompactHeight ? '20.5pt' : '28pt'};
      line-height: ${isCompactHeight || isNarrowPortrait ? '1.13' : '1.15'};
      font-weight: 400;
      color: #1B2A4A;
      text-wrap: balance;
    }
    .chapter-epigraph {
      margin: ${isCompactHeight || isNarrowPortrait ? '4pt auto 0' : '8pt auto 0'};
      font-size: ${isNarrowPortrait ? '9.3pt' : isCompactHeight ? '9.8pt' : '11pt'};
      line-height: ${isCompactHeight || isNarrowPortrait ? '1.32' : '1.42'};
      font-style: italic;
      color: #5C5549;
      max-width: 6.2in;
      text-wrap: balance;
    }
    .chapter-roster-box {
      flex-shrink: 0;
      border-top: 0.6pt solid #D4C8B4;
      padding-top: ${isCompactHeight ? '7.5pt' : isNarrowPortrait ? '8pt' : '12pt'};
      break-inside: avoid;
    }
    .chapter-roster-title {
      font-size: ${isCompactHeight || isNarrowPortrait ? '7.2pt' : '7.6pt'};
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: #8A6B3E;
      margin: 0 0 ${isCompactHeight || isNarrowPortrait ? '5pt' : '8pt'};
    }
    .chapter-roster-grid {
      column-count: ${rosterColCount};
      column-gap: ${isNarrowPortrait ? '0.20in' : '0.28in'};
    }
    .roster-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 6pt;
      font-size: ${isNarrowPortrait ? '8.0pt' : isCompactHeight ? '8.2pt' : '8.6pt'};
      line-height: ${isCompactHeight || isNarrowPortrait ? '1.32' : '1.45'};
      margin-bottom: ${isCompactHeight || isNarrowPortrait ? '1.5pt' : '2.5pt'};
      break-inside: avoid;
    }
    .roster-name { color: #1A1D23; }
    .roster-dates {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 7.3pt;
      font-variant-numeric: tabular-nums;
      color: #5C5549;
      white-space: nowrap;
      text-align: right;
    }
    .chapter-roster-cards {
      display: grid;
      grid-template-columns: ${isNarrowPortrait ? '1fr' : '1fr 1fr'};
      gap: ${isCompactHeight ? '5.5pt 12pt' : isNarrowPortrait ? '5pt 12pt' : '8pt 16pt'};
      margin-top: ${isCompactHeight || isNarrowPortrait ? '2.5pt' : '4pt'};
    }
    .chapter-roster-cards.roster-cards-single {
      grid-template-columns: 1fr;
      max-width: 5.8in;
    }
    .roster-card {
      padding: ${isCompactHeight ? '5pt 7.5pt' : isNarrowPortrait ? '4.5pt 7.5pt' : '7pt 9pt'};
      border-left: 1.5pt solid #B08D57;
      background: rgba(242, 236, 224, 0.42);
      break-inside: avoid;
    }
    .roster-card-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8pt;
      font-weight: 700;
      font-size: ${isCompactHeight || isNarrowPortrait ? '8.7pt' : '9.4pt'};
      color: #1B2A4A;
    }
    .roster-card-meta {
      margin: ${isCompactHeight || isNarrowPortrait ? '1.5pt 0 0' : '2pt 0 0'};
      font-size: ${isCompactHeight || isNarrowPortrait ? '7.4pt' : '8.0pt'};
      line-height: ${isCompactHeight || isNarrowPortrait ? '1.28' : '1.35'};
      color: #5C5549;
      text-indent: 0;
    }

    /* Biographical Dossier: Modular Museum Grid */
    .dossier-grid {
      display: grid;
      grid-template-columns: minmax(0, ${dossierRailWidth}) minmax(0, 1fr);
      gap: ${dossierGap};
      align-items: start;
    }
    .dossier-rail {
      border-right: 0.6pt solid #D4C8B4;
      padding-right: ${isNarrowPortrait ? '0.14in' : '0.24in'};
      display: flex;
      flex-direction: column;
      gap: ${isNarrowPortrait ? '6pt' : '9pt'};
      align-self: stretch;
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: hidden;
      overflow-y: hidden;
    }
    .dossier-rail > * {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: hidden;
    }
    .dossier-rail * {
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
    }
    .dossier-rail .nowrap {
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .portrait-bay {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow: hidden;
      background: #F3EFE6;
      border: 0.5pt solid #C8C1B4;
      padding: ${isNarrowPortrait ? '3.5pt' : '5pt'};
      break-inside: avoid;
    }
    .portrait-crop-frame {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      max-height: ${isNarrowPortrait ? '1.22in' : isCompactHeight ? '1.65in' : '2.05in'};
    }
    .portrait-bay img {
      display: block;
      width: auto;
      height: auto;
      min-width: 0;
      max-width: 100%;
      max-height: ${isNarrowPortrait ? '1.22in' : isCompactHeight ? '1.65in' : '2.05in'};
      box-sizing: border-box;
      object-fit: contain;
      border: 0.5pt solid #B8AD99;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
      background: #FCF9F2;
    }
    .rail-summary-card {
      background: #F7F3EA;
      border: 0.5pt solid #D4C8B4;
      border-left: 2pt solid #8A6B3E;
      padding: 6pt 7pt;
      font-size: 7.9pt;
      line-height: 1.38;
      color: #3B362E;
      overflow-wrap: anywhere;
      word-break: break-word;
      break-inside: avoid;
    }
    .rail-summary-card strong {
      color: #1B2A4A;
      font-weight: 600;
    }
    .portrait-caption {
      margin: ${isNarrowPortrait ? '3pt 0 0' : '4pt 0 0'};
      font-size: ${isNarrowPortrait ? '6.8pt' : '7.5pt'};
      line-height: ${isNarrowPortrait ? '1.24' : '1.3'};
      font-style: italic;
      color: #5C5549;
      text-indent: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .rail-section-label {
      font-size: 7.2pt;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #8A6B3E;
      border-bottom: 0.5pt solid #D4C8B4;
      padding-bottom: 2pt;
      margin: 0 0 ${isNarrowPortrait ? '3.5pt' : '5pt'};
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .vital-table {
      width: 100%;
      max-width: 100%;
      table-layout: fixed;
      border-collapse: collapse;
      font-size: ${isNarrowPortrait ? '7.7pt' : '8.3pt'};
      line-height: ${isNarrowPortrait ? '1.28' : '1.35'};
      break-inside: avoid;
    }
    .vital-table th {
      text-align: left;
      vertical-align: top;
      font-weight: 600;
      color: #5C5549;
      padding: 2pt 4pt 2pt 0;
      width: ${isNarrowPortrait ? '30pt' : '34pt'};
      font-size: 7.6pt;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      overflow-wrap: anywhere;
      word-break: break-word;
      border: none;
    }
    .vital-table td {
      vertical-align: top;
      color: #1A1D23;
      padding: 2pt 0;
      min-width: 0;
      max-width: 100%;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
      word-break: break-word;
      border: none;
    }
    .kinship-group {
      min-width: 0;
      max-width: 100%;
      font-size: ${isNarrowPortrait ? '7.6pt' : '8.2pt'};
      line-height: ${isNarrowPortrait ? '1.28' : '1.36'};
      margin-bottom: ${isNarrowPortrait ? '3.5pt' : '5pt'};
      overflow-wrap: anywhere;
      word-break: break-word;
      break-inside: avoid;
    }
    .kinship-role {
      font-weight: 400;
      color: #6B6458;
      font-size: 7.2pt;
      text-transform: uppercase;
      letter-spacing: 0.10em;
      display: block;
      margin-bottom: 1.5pt;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .kinship-item {
      margin: 0 0 ${isNarrowPortrait ? '1.2pt' : '2pt'};
      text-indent: 0;
      color: #2B2F36;
      min-width: 0;
      max-width: 100%;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .kinship-pg {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 7pt;
      font-variant-numeric: tabular-nums;
      color: #8A6B3E;
      margin-left: 3pt;
      white-space: nowrap;
    }
    .dossier-rail .kinship-pg {
      max-width: 100%;
      overflow-wrap: anywhere;
    }

    .dossier-main {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
    }
    .dossier-banner {
      border-bottom: 0.75pt solid #1B2A4A;
      padding-bottom: ${isNarrowPortrait ? '4.5pt' : '6pt'};
      margin-bottom: ${isNarrowPortrait ? '6.5pt' : '9pt'};
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 4pt 10pt;
      break-after: avoid;
    }
    .dossier-name {
      margin: 0;
      font-size: ${isNarrowPortrait ? '16pt' : '19pt'};
      line-height: 1.15;
      font-weight: 500;
      color: #1B2A4A;
      text-wrap: balance;
    }
    .dossier-gen-sup {
      font-size: 9pt;
      color: #8A6B3E;
      vertical-align: super;
      margin-left: 1pt;
    }
    .dossier-lifespan {
      font-size: ${isNarrowPortrait ? '9.2pt' : '10.5pt'};
      font-style: italic;
      font-variant-numeric: tabular-nums;
      color: #5C5549;
      white-space: nowrap;
    }
    .bio-subhead {
      margin: 8pt 0 3.5pt;
      font-size: 8.6pt;
      font-weight: 400;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #1B2A4A;
      break-after: avoid;
    }
    /* Classic Bringhurst Book Prose Rhythm: flush-left opening, 1.35em indent on subsequent, NEVER both indent & margin */
    .bio-para {
      margin: 0;
      text-indent: 0;
      max-width: none;
      font-size: ${isNarrowPortrait ? '9.4pt' : '10pt'};
      line-height: 1.48;
      text-align: left;
      text-wrap: pretty;
      hyphens: auto;
      orphans: 3;
      widows: 3;
    }
    .bio-para + .bio-para {
      margin-top: 0;
      text-indent: 1.35em;
    }
    .bio-blockquote {
      margin: 5.5pt 0 5.5pt 1.35em;
      padding: 0.5pt 0 0.5pt 8.5pt;
      border-left: 1pt solid #C8C1B4;
      font-size: ${isNarrowPortrait ? '8.8pt' : '9.3pt'};
      line-height: 1.44;
      font-style: italic;
      color: #2B2F36;
      text-indent: 0;
      orphans: 3;
      widows: 3;
      break-inside: avoid;
    }
    .bio-para-opening,
    .bio-subhead + .bio-para,
    .bio-blockquote + .bio-para,
    .proof-exhibit + .bio-para {
      text-indent: 0;
    }
    .nowrap { white-space: nowrap; }
    .no-caps { text-transform: none; font-style: italic; letter-spacing: 0.02em; }
    .middot { display: inline-block; padding: 0 0.34em; font-style: normal; }
    .index-letter-block { break-inside: avoid; }
    .frontispiece-mat.crop-bottom-label { overflow: hidden; }
    .frontispiece-mat.crop-bottom-label img { object-fit: cover; object-position: center 14%; clip-path: inset(0 0 13% 0); margin-bottom: -11%; }
    .bio-continuation-cols {
      column-count: ${bioContColCount};
      column-gap: 0.36in;
      column-fill: balance;
    }
    .bio-continuation-cols .bio-para {
      max-width: none;
      font-size: 9.2pt;
      line-height: 1.44;
      margin: 0;
    }
    .bio-continuation-cols .bio-para + .bio-para {
      margin-top: 0;
      text-indent: 1.35em;
    }
    .bio-continuation-cols .bio-para-opening,
    .bio-continuation-cols .bio-subhead + .bio-para,
    .bio-continuation-cols .bio-blockquote + .bio-para,
    .bio-continuation-cols .proof-exhibit + .bio-para {
      text-indent: 0;
    }
    .bio-continuation-cols .bio-subhead {
      break-after: avoid;
      margin: 9pt 0 4pt;
    }
    .bio-continuation-cols .bio-subhead:first-child {
      margin-top: 0;
    }

    /* Inline Archival Citation Proof Exhibits (Single-Mat Museum-Grade Primary-Source Inserts) */
    .dossier-main .bio-para {
      max-width: none;
    }
    .proof-exhibit {
      margin: 6pt 0 7pt;
      background: #F4F0E7;
      border: 0.5pt solid #C8C1B4;
      padding: 6pt 7.5pt 5.5pt;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .proof-exhibit-panoramic {
      column-span: all;
      margin: 9pt 0 11pt;
      padding: 7.5pt 9pt 6.5pt;
    }
    .proof-exhibit-rail {
      margin: 2pt 0 0;
      padding: 6pt 6.5pt 5.5pt;
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: hidden;
    }
    .proof-exhibit-opener {
      margin: ${isNarrowPortrait ? '5.5pt 0 0' : '8pt 0 0'};
      padding: ${isNarrowPortrait ? '5pt 6.5pt 4.5pt' : '6.5pt 8pt 6pt'};
    }
    .proof-exhibit-frame {
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      padding: 0;
      border: none;
      background: transparent;
    }
    .proof-exhibit-rail .proof-exhibit-frame {
      width: 100%;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
    }
    .proof-exhibit-frame img {
      display: block;
      border: 0.5pt solid #B8AD99;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
      background: #FCF9F2;
    }
    .proof-exhibit-panoramic .proof-exhibit-frame img {
      width: auto;
      height: auto;
      max-width: 100%;
      max-height: ${isCompactHeight ? '1.65in' : '2.15in'};
      object-fit: contain;
    }
    .proof-exhibit-card .proof-exhibit-frame img {
      width: auto;
      max-width: 100%;
      height: auto;
      max-height: ${isCompactHeight ? '1.95in' : '2.55in'};
      object-fit: contain;
    }
    .proof-exhibit-portrait {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 9pt;
      align-items: start;
      padding: 6.5pt 8pt;
    }
    .proof-exhibit-portrait .proof-exhibit-frame {
      justify-content: flex-start;
    }
    .proof-exhibit-portrait .proof-exhibit-frame img {
      width: auto;
      height: auto;
      max-width: ${isNarrowPortrait ? '1.75in' : '2.35in'};
      max-height: ${isCompactHeight ? '2.15in' : '2.85in'};
      object-fit: contain;
    }
    .proof-exhibit-rail .proof-exhibit-frame img {
      width: auto;
      height: auto;
      min-width: 0;
      max-width: 100%;
      max-height: ${isNarrowPortrait ? '1.28in' : isCompactHeight ? '1.20in' : '1.80in'};
      box-sizing: border-box;
      object-fit: contain;
    }
    .proof-exhibit-opener .proof-exhibit-frame img {
      width: auto;
      height: auto;
      max-width: 100%;
      max-height: ${isNarrowPortrait ? '0.90in' : isCompactHeight ? '1.05in' : '1.28in'};
      object-fit: contain;
    }
    .proof-exhibit-opener-side {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: ${isNarrowPortrait ? '7pt' : '10pt'};
      align-items: center;
      padding: ${isNarrowPortrait ? '5pt 6.5pt' : '6.5pt 8pt'};
    }
    .proof-exhibit-opener-side .proof-exhibit-frame img {
      width: auto;
      height: auto;
      max-width: ${isNarrowPortrait ? '1.30in' : '2.15in'};
      max-height: ${isNarrowPortrait ? '1.08in' : '1.48in'};
      object-fit: contain;
    }
    .proof-exhibit-opener-side .proof-exhibit-meta {
      margin-top: 0;
      padding-top: 0;
      border-top: none;
      padding-bottom: 4pt;
      border-bottom: 0.45pt solid #D4C8B4;
    }
    .proof-exhibit-meta {
      display: flex;
      flex-direction: column;
      gap: 1.5pt;
      margin-top: 5pt;
      padding-top: 4pt;
      border-top: 0.45pt solid #D4C8B4;
    }
    .proof-exhibit-portrait .proof-exhibit-meta {
      margin-top: 0;
      padding-top: 0;
      border-top: none;
      padding-bottom: 4pt;
      border-bottom: 0.45pt solid #D4C8B4;
    }
    .proof-exhibit-fig {
      font-size: 6.9pt;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #1B2A4A;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .proof-exhibit-note {
      color: #8A6B3E;
      font-weight: 600;
    }
    .proof-exhibit-prov {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 6.5pt;
      font-variant-numeric: tabular-nums;
      color: #6B6458;
      text-align: left;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
      line-height: 1.25;
    }
    .proof-exhibit-caption {
      margin: 3.5pt 0 0;
      text-indent: 0;
      font-size: 7.6pt;
      line-height: 1.36;
      font-style: italic;
      color: #3E3A34;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    sup.cite-ref {
      font-size: 6.7pt;
      line-height: 0;
      vertical-align: baseline;
      position: relative;
      top: -0.40em;
      font-variant-numeric: tabular-nums;
      color: #8A6B3E;
      margin-left: 0;
      padding-left: 0;
    }
    .fig-callout {
      font-style: italic;
      color: #5C5549;
      font-size: 8.8pt;
      white-space: nowrap;
    }
    .timeline-ledger-cont .event-row { padding: 3.2pt 0; font-size: 8.1pt; line-height: 1.3; }
    .timeline-ledger-wrap {
      margin-top: 7pt;
      break-inside: avoid-page;
    }
    .event-row {
      display: grid;
      grid-template-columns: ${isNarrowPortrait ? '0.78in' : '1.12in'} minmax(0, 1fr) auto;
      gap: ${isNarrowPortrait ? '5pt' : '8pt'};
      align-items: baseline;
      padding: ${isNarrowPortrait ? '2.8pt 0' : '3.5pt 0'};
      border-bottom: 0.5pt solid #E3DCCD;
      font-size: ${isNarrowPortrait ? '8.1pt' : '8.6pt'};
      line-height: ${isNarrowPortrait ? '1.30' : '1.35'};
      break-inside: avoid;
    }
    .event-date {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: ${isNarrowPortrait ? '6.8pt' : '7.4pt'};
      font-variant-numeric: tabular-nums;
      color: #1B2A4A;
      font-weight: 600;
    }
    .event-desc { color: #1A1D23; min-width: 0; overflow-wrap: break-word; }
    .event-place { font-style: italic; color: #5C5549; }
    .conf-badge {
      font-family: ${ARCHIVAL_SERIF_STACK};
      font-size: ${isNarrowPortrait ? '6.2pt' : '7pt'};
      letter-spacing: ${isNarrowPortrait ? '0.05em' : '0.08em'};
      text-transform: uppercase;
      padding: ${isNarrowPortrait ? '0.5pt 3pt' : '0.5pt 4pt'};
      border-bottom: 0.6pt solid #B8AD99;
      background: #F5F1E8;
      color: #4E4A42;
      white-space: nowrap;
    }
    .conf-confirmed { border-color: #3E5C4E; color: #2D473B; }
    .conf-inferred { border-color: #9A7434; color: #7A5A22; }
    .conf-possible { border-color: #8C4A32; color: #7A3B24; }

    /* Exhibition Photo Plates (Component 7 — Derek Birdsall) */
    .plate-hero-grid {
      display: grid;
      grid-template-columns: ${plateHeroCols};
      gap: ${isNarrowPortrait ? '0.18in' : isTallPortrait ? '0.20in' : '0.38in'};
      height: 100%;
      align-items: center;
      ${isTallPortrait ? 'align-content: center;' : ''}
      break-inside: avoid;
    }
    .plate-multi-grid {
      display: grid;
      grid-template-columns: ${plateMultiCols};
      gap: ${isNarrowPortrait ? '0.16in' : isTallPortrait ? '0.28in' : '0.32in'};
      height: ${isNarrowPortrait ? 'auto' : '100%'};
      align-items: start;
      ${isTallPortrait ? 'align-content: center;' : ''}
      padding-top: ${isNarrowPortrait || isCompactHeight ? '2pt' : '6pt'};
    }
    .plate-card-inner {
      margin: 0 auto;
      width: fit-content;
      min-width: ${isNarrowPortrait ? '2.0in' : '2.65in'};
      max-width: 100%;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      break-inside: avoid;
    }
    .plate-mat-frame {
      background: #F4F1EA;
      border: 0.55pt solid #C8C1B4;
      padding: ${isNarrowPortrait || isCompactHeight ? '6pt 6pt 8pt' : '10pt 10pt 14pt'};
      ${isCompactHeight ? 'min-height: 1.35in;' : ''}
      width: fit-content;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: center;
      break-inside: avoid;
    }
    .plate-card-inner .plate-mat-frame {
      width: 100%;
    }
    .plate-crop-box {
      display: block;
      overflow: hidden;
      border: 0.5pt solid #C8C1B4;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
      line-height: 0;
    }
    .plate-crop-box img {
      border: none !important;
      outline: none !important;
      transform: scale(1.18);
      transform-origin: 36% 48%;
    }
    .plate-hero-grid .plate-mat-frame img {
      display: block;
      max-width: 100%;
      max-height: ${isNarrowPortrait ? '3.4in' : isCompactHeight ? '3.7in' : isTallPortrait ? '5.1in' : '4.9in'};
      object-fit: contain;
      border: 0.5pt solid #C8C1B4;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
    }
    .plate-multi-grid .plate-mat-frame img {
      display: block;
      max-width: 100%;
      max-height: ${isNarrowPortrait ? '1.42in' : isCompactHeight ? '1.72in' : isTallPortrait ? '3.05in' : '3.1in'};
      object-fit: contain;
      border: 0.5pt solid #C8C1B4;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
    }
    .plate-label {
      display: flex;
      flex-direction: column;
      gap: ${isNarrowPortrait ? '2.5pt' : '5pt'};
      padding-top: ${isNarrowPortrait ? '4pt' : '6pt'};
    }
    .plate-num {
      font-size: ${isNarrowPortrait ? '7pt' : '7.5pt'};
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #8A6B3E;
    }
    .plate-title {
      margin: 0;
      font-size: ${isNarrowPortrait || isCompactHeight ? '9.2pt' : '10.5pt'};
      line-height: ${isCompactHeight ? '1.25' : '1.30'};
      font-weight: 600;
      color: #1B2A4A;
    }
    .plate-context {
      margin: 2.5pt 0 0;
      text-indent: 0;
      font-size: ${isNarrowPortrait || isCompactHeight ? '7.8pt' : '8.2pt'};
      line-height: 1.33;
      color: #3E3A33;
      orphans: 3;
      widows: 3;
    }
    .plate-provenance {
      margin: 0;
      text-indent: 0;
      font-size: ${isNarrowPortrait || isCompactHeight ? '7.1pt' : '7.8pt'};
      line-height: ${isCompactHeight ? '1.26' : isNarrowPortrait ? '1.30' : '1.38'};
      font-style: italic;
      color: #5C5549;
      overflow-wrap: anywhere;
    }
    .plate-rights {
      margin: 0;
      text-indent: 0;
      font-size: 6.8pt;
      color: #7A746A;
      letter-spacing: 0.04em;
    }
    ${
      isTallPortrait
        ? `.plate-hero-grid .plate-mat-frame {
      min-height: 4.2in;
    }
    .plate-hero-grid .plate-label {
      max-width: 5.6in;
      margin: 0 auto;
    }
    .plate-multi-grid .plate-card-inner,
    .plate-multi-grid > div {
      width: 100%;
      display: grid;
      grid-template-columns: 1.46fr 1fr;
      gap: 0.26in;
      align-items: center;
    }
    .plate-multi-grid .plate-mat-frame {
      width: 100%;
      min-height: 2.45in;
      padding: 10pt 10pt 12pt;
    }`
        : ''
    }

    /* Historical Place Gazetteer (Atomic Cards) */
    .gazetteer-grid {
      display: grid;
      grid-template-columns: ${gazetteerCols};
      gap: ${isCompactHeight ? '7pt 16pt' : '10pt 18pt'};
    }
    .gazetteer-card {
      border-top: 0.5pt solid #D4C8B4;
      padding-top: 5pt;
      break-inside: avoid;
      page-break-inside: avoid;
      display: flex;
      flex-direction: column;
      gap: 3pt;
    }
    .gazetteer-head {
      display: flex;
      align-items: baseline;
      justify-content: flex-start;
      gap: 4.5pt;
    }
    .gazetteer-name {
      font-size: 8.8pt;
      line-height: 1.25;
      font-weight: 600;
      color: #1B2A4A;
      flex: 1 1 auto;
    }
    .gazetteer-badge {
      display: inline-block;
      flex: 0 0 auto;
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 6.6pt;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      background: #1B2A4A;
      color: #FCF9F2;
      padding: 0.5pt 3.8pt;
      border-radius: 2pt;
    }
    .gazetteer-meta {
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 6.8pt;
      font-variant-numeric: tabular-nums;
      color: #6B6458;
    }
    .gazetteer-thumb-mat {
      margin: 2pt 0 3pt;
      background: #F4F1EA;
      border: 0.5pt solid #C8C1B4;
      padding: 3pt;
      break-inside: avoid;
    }
    .gazetteer-thumb {
      display: block;
      width: auto;
      height: auto;
      max-width: 100%;
      max-height: ${isCompactHeight ? '0.68in' : '0.90in'};
      margin: 0 auto;
      object-fit: contain;
      background: #FAF8F4;
      border: 0.55pt solid #C8C1B4;
      outline: 1px solid rgba(26, 29, 35, 0.10);
      outline-offset: -1px;
    }
    .gazetteer-thumb-cap {
      margin-top: 2pt;
      font-size: 6.6pt;
      line-height: 1.25;
      font-style: italic;
      color: #5C5549;
    }
    .gazetteer-desc {
      margin: 0;
      text-indent: 0;
      font-size: 8.1pt;
      line-height: 1.36;
      color: #2B2F36;
      text-wrap: pretty;
      overflow-wrap: anywhere;
      word-break: break-word;
      orphans: 3;
      widows: 3;
    }
    .gazetteer-refs {
      font-size: 7.4pt;
      font-style: italic;
      font-variant-numeric: tabular-nums;
      color: #8A6B3E;
    }

    /* Source Citations & Endnotes (Multi-Column Hanging Indent + Clean URL/DOI Wrapping) */
    .endnotes-list {
      column-count: ${endnoteColCount};
      column-gap: 0.36in;
      column-fill: balance;
      list-style: none;
      margin: 0;
      padding: 0;
      font-size: 8.5pt;
      line-height: 1.40;
      color: #2B2F36;
    }
    .endnotes-list li {
      padding-left: 1.9em;
      text-indent: -1.9em;
      margin-bottom: 6pt;
      break-inside: auto;
      overflow-wrap: anywhere;
      word-break: break-word;
      orphans: 3;
      widows: 3;
    }
    .endnotes-list li.endnote-cont {
      padding-left: 1.9em;
      text-indent: 0;
    }
    .endnote-num {
      display: inline-block;
      min-width: 1.9em;
      font-family: ${ARCHIVAL_MONO_STACK};
      font-size: 7.8pt;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: #1B2A4A;
      text-indent: 0;
    }

    /* Back-of-Book Index (Alphabetical Surname & Place Grouping, Tabular Locators) */
    .index-section-title {
      font-size: 8pt;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: #8A6B3E;
      border-bottom: 0.5pt solid #D4C8B4;
      padding-bottom: 2pt;
      margin: 0 0 6pt;
    }
    .index-columns {
      column-count: ${indexColCount};
      column-gap: 0.28in;
      font-size: 8.2pt;
      line-height: 1.34;
    }
    .index-letter {
      font-size: 10pt;
      font-weight: 600;
      color: #1B2A4A;
      border-bottom: 0.5pt solid #D4C8B4;
      margin: 6pt 0 3pt;
      padding-bottom: 1pt;
      break-after: avoid;
    }
    .index-letter:first-child { margin-top: 0; }
    .index-entry {
      display: block;
      padding-left: 1.05em;
      text-indent: -1.05em;
      margin-bottom: 2.2pt;
      break-inside: avoid;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .index-term {
      color: #1A1D23;
    }
    .index-pages {
      font-variant-numeric: tabular-nums;
      color: #3E3A34;
      white-space: normal;
      text-indent: 0;
    }
    .idx-principal {
      color: #1B2A4A;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }

    /* Colophon (Human-Readable Archival Prose) */
    .colophon-wrap {
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding-bottom: 0.55in;
      text-align: center;
      max-width: 5.6in;
      margin: 0 auto;
    }
    .colophon-heading {
      font-size: 9pt;
      letter-spacing: 0.24em;
      text-transform: uppercase;
      color: #8A6B3E;
      margin: 12pt 0 8pt;
    }
    .colophon-prose {
      margin: 0 0 10pt;
      text-indent: 0;
      font-size: 9.5pt;
      line-height: 1.62;
      color: #2B2F36;
      orphans: 3;
      widows: 3;
    }
    .colophon-spec-note {
      margin: 0;
      text-indent: 0;
      font-size: 8.3pt;
      line-height: 1.5;
      font-style: italic;
      color: #6B6458;
    }

    /* Ruled Archival Notes Ledger */
    .ledger-lines {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      height: 100%;
      padding: 6pt 0;
    }
    .ledger-rule {
      width: 100%;
      height: 0.5pt;
      background: #D4C8B4;
    }
  `;
}
