import type { SelectedInlineProofExhibit } from '../bookDataModel.js';
import { formatUniquePlateMeta } from '../bookArchivalText.js';
import {
  formatInlineProofCaption,
  trimTextToClauseBoundary,
} from '../bookMarkdownProofs.js';
import { formatCompactNoteRefs } from '../bookPersonFormatting.js';
import { escapeHtml } from '../bookTypography.js';
import { countWrappedTextLines, type HtmlBookTrimGeometry } from './context.js';

export type ProofExhibitVariant = 'rail' | 'opener' | 'continuation';

export interface PreparedProofExhibitText {
  readonly cleanCap: string;
  readonly metaLine: string;
  readonly figPlainText: string;
}

export function prepareProofExhibitText(
  ex: SelectedInlineProofExhibit,
  variant: ProofExhibitVariant,
  trimGeom: Pick<HtmlBookTrimGeometry, 'isNarrowPortraitTrim' | 'isCompactLandscapeTrim'>
): PreparedProofExhibitText {
  const { isNarrowPortraitTrim, isCompactLandscapeTrim } = trimGeom;
  const maxCapChars =
    variant === 'rail'
      ? isNarrowPortraitTrim || isCompactLandscapeTrim
        ? 148
        : 205
      : variant === 'opener'
        ? isNarrowPortraitTrim
          ? 170
          : isCompactLandscapeTrim
            ? 195
            : 265
        : isNarrowPortraitTrim || isCompactLandscapeTrim
          ? 240
          : 320;
  const maxProvChars =
    variant === 'rail'
      ? isNarrowPortraitTrim || isCompactLandscapeTrim
        ? 86
        : 132
      : variant === 'opener'
        ? isNarrowPortraitTrim
          ? 96
          : 145
        : 185;

  const baseCap = formatInlineProofCaption(
    ex.media.caption || `${ex.media.kind.replaceAll('_', ' ')}`,
    maxCapChars
  );
  const cleanCap = trimTextToClauseBoundary(baseCap, maxCapChars + 12, true, { mode: 'basic' });

  const rawMeta = formatUniquePlateMeta(ex.media.caption, ex.media.date_edtf, ex.media.provenance)
    .replace(/,?\s*\b(?:IO_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\b(leaves|pp\.?|pages|fols?\.?)\s+(\d+)-(\d+)\b/gi, '$1 $2–$3')
    .replace(/,\s*$/, '')
    .trim();
  const metaLine = trimTextToClauseBoundary(rawMeta, maxProvChars, false, { mode: 'basic' });
  const compactExNotes = formatCompactNoteRefs(ex.footnoteNums);
  const noteText =
    compactExNotes.length > 0
      ? ` · ${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${compactExNotes}`
      : '';
  const figPlainText = `Fig.\u00A0${ex.figNum}${noteText}`;

  return { cleanCap, metaLine, figPlainText };
}

export function estimateRailProofExhibitPt(
  ex: SelectedInlineProofExhibit,
  trimGeom: Pick<
    HtmlBookTrimGeometry,
    'isNarrowPortraitTrim' | 'isCompactLandscapeTrim' | 'railInnerWidthPt' | 'railGapPt'
  >
): number {
  const { cleanCap, metaLine, figPlainText } = prepareProofExhibitText(ex, 'rail', trimGeom);
  const innerW = Math.max(64, trimGeom.railInnerWidthPt - 14.0);
  const maxImgH = trimGeom.isCompactLandscapeTrim ? 104.4 : 131.04;
  const imgH = Math.min(maxImgH, innerW / Math.max(0.45, ex.aspectRatio)) + 1.0;
  const figPt = countWrappedTextLines(figPlainText, Math.max(10, Math.floor(innerW / 4.7))) * 9.2;
  const provPt = metaLine
    ? 1.5 + countWrappedTextLines(metaLine, Math.max(12, Math.floor(innerW / 3.95))) * 8.3
    : 0;
  const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(12, Math.floor(innerW / 3.85))) * 10.5;
  return trimGeom.railGapPt + 14.5 + imgH + 9.5 + figPt + provPt + capPt;
}

export function estimateOpenerMainProofExhibitPt(
  ex: SelectedInlineProofExhibit,
  trimGeom: Pick<HtmlBookTrimGeometry, 'isNarrowPortraitTrim' | 'isCompactLandscapeTrim' | 'mainWidthPt'>
): number {
  const { isNarrowPortraitTrim, isCompactLandscapeTrim, mainWidthPt } = trimGeom;
  const { cleanCap, metaLine, figPlainText } = prepareProofExhibitText(ex, 'opener', trimGeom);
  const marginTop = isNarrowPortraitTrim ? 5.5 : 8.0;
  if (ex.layout === 'portrait-card') {
    const padY = isNarrowPortraitTrim ? 11.0 : 14.0;
    const padX = isNarrowPortraitTrim ? 14.0 : 17.0;
    const gap = isNarrowPortraitTrim ? 7.0 : 10.0;
    const maxImgW = isNarrowPortraitTrim ? 93.6 : 154.8;
    const maxImgH = isNarrowPortraitTrim ? 77.76 : 106.56;
    const ar = Math.max(0.45, ex.aspectRatio);
    const scaleH = Math.min(maxImgH, maxImgW / ar);
    const imgH = scaleH + 1.0;
    const imgW = Math.min(maxImgW, scaleH * ar) + 1.0;
    const sideCapW = Math.max(68, mainWidthPt - padX - imgW - gap);
    const figPt = countWrappedTextLines(figPlainText, Math.max(10, Math.floor(sideCapW / 4.7))) * 9.2;
    const provPt = metaLine
      ? 1.5 + countWrappedTextLines(metaLine, Math.max(12, Math.floor(sideCapW / 3.95))) * 8.3
      : 0;
    const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(12, Math.floor(sideCapW / 3.85))) * 10.5;
    const sideTextPt = figPt + provPt + 4.5 + capPt;
    return marginTop + padY + Math.max(imgH, sideTextPt);
  }

  const padY = isNarrowPortraitTrim ? 10.5 : 13.5;
  const padX = isNarrowPortraitTrim ? 14.0 : 17.0;
  const innerW = Math.max(96, mainWidthPt - padX);
  const maxImgH = isNarrowPortraitTrim ? 64.8 : isCompactLandscapeTrim ? 75.6 : 92.16;
  const imgH = Math.min(maxImgH, innerW / Math.max(0.65, ex.aspectRatio)) + 1.0;
  const figPt = countWrappedTextLines(figPlainText, Math.max(12, Math.floor(innerW / 4.7))) * 9.2;
  const provPt = metaLine
    ? 1.5 + countWrappedTextLines(metaLine, Math.max(14, Math.floor(innerW / 3.95))) * 8.3
    : 0;
  const capPt = 3.5 + countWrappedTextLines(cleanCap, Math.max(14, Math.floor(innerW / 3.85))) * 10.5;
  return marginTop + padY + imgH + 9.5 + figPt + provPt + capPt;
}

export function renderInlineProofExhibitHtml(
  ex: SelectedInlineProofExhibit,
  variant: ProofExhibitVariant,
  trimGeom: Pick<HtmlBookTrimGeometry, 'isNarrowPortraitTrim' | 'isCompactLandscapeTrim'>
): string {
  const { cleanCap, metaLine } = prepareProofExhibitText(ex, variant, trimGeom);
  const compactLabelNotes = formatCompactNoteRefs(ex.footnoteNums);
  const noteLabel =
    compactLabelNotes.length > 0
      ? ` · <span class="proof-exhibit-note">${ex.footnoteNums.length === 1 ? 'Note' : 'Notes'} ${compactLabelNotes}</span>`
      : '';
  const extraCls =
    variant === 'rail'
      ? 'proof-exhibit-rail'
      : variant === 'opener'
        ? ex.layout === 'portrait-card'
          ? 'proof-exhibit-opener proof-exhibit-opener-side'
          : 'proof-exhibit-opener'
        : ex.layout === 'panoramic-strip'
          ? 'proof-exhibit-panoramic'
          : ex.layout === 'portrait-card'
            ? 'proof-exhibit-portrait'
            : 'proof-exhibit-card';
  return `<figure class="proof-exhibit ${extraCls}">
      <div class="proof-exhibit-frame"><img src="${escapeHtml(ex.media.file)}" alt="${escapeHtml(cleanCap)}" /></div>
      <figcaption>
        <div class="proof-exhibit-meta">
          <span class="proof-exhibit-fig">Fig.\u00A0${ex.figNum}${noteLabel}</span>
          ${metaLine ? `<span class="proof-exhibit-prov">${escapeHtml(metaLine)}</span>` : ''}
        </div>
        <p class="proof-exhibit-caption">${escapeHtml(cleanCap)}</p>
      </figcaption>
    </figure>`;
}
