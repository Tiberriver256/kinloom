import type { BookIrPersonDossier, BookIrVolume } from '@kinloom/core';
import { sanitizeNarrativeProseJargon } from './bookArchivalText.js';
import { formatDisplayRegisterNumber } from './bookPersonFormatting.js';
import type { BookTrimPresetId } from './types.js';
import { resolveTrimLayout, type TrimLayoutConfig } from './typstEmitter.js';

export interface BboxWord {
  readonly xMin: number;
  readonly yMin: number;
  readonly xMax: number;
  readonly yMax: number;
  readonly text: string;
}

export interface BboxLine {
  readonly xMin: number;
  readonly yMin: number;
  readonly xMax: number;
  readonly yMax: number;
  readonly words: readonly BboxWord[];
  readonly text: string;
}

export interface BboxPage {
  readonly physicalPage: number;
  readonly widthPt: number;
  readonly heightPt: number;
  readonly lines: readonly BboxLine[];
}

export type LayoutProbeKind =
  | 'dossier-opener-start'
  | 'dossier-opener-rail-end'
  | 'dossier-opener-main-end'
  | 'dossier-cont-prose-start'
  | 'dossier-cont-prose-end'
  | 'cont-item'
  | 'cont-prose-tail-end'
  | 'dossier-events-start'
  | 'dossier-events-end'
  | 'dossier-stub-start'
  | 'dossier-stub-end'
  | 'dossier-end'
  | 'living-unit'
  | 'subheading'
  | 'exhibit'
  | 'page-section';

export interface LayoutProbeEntry {
  readonly kind: LayoutProbeKind;
  readonly physPage: number;
  readonly bodyPage: number;
  readonly xPt: number;
  readonly yPt: number;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly register?: string | undefined;
  readonly text?: string | undefined;
  readonly section?: string | undefined;
  readonly cols?: number | undefined;
  readonly pageIdx?: number | undefined;
  readonly totalPages?: number | undefined;
  readonly figNum?: number | undefined;
  readonly variant?: string | undefined;
  readonly idx?: number | undefined;
  readonly sticky?: boolean | undefined;
  readonly isFloat?: boolean | undefined;
}

export type PageLayoutRole =
  | 'front-matter'
  | 'copyright'
  | 'quick-finder'
  | 'chapter-opener'
  | 'living-spread'
  | 'dossier-opener'
  | 'dossier-opener-spill'
  | 'dossier-continuation-intermediate'
  | 'dossier-continuation-final'
  | 'dossier-events-intermediate'
  | 'dossier-events-final'
  | 'plates'
  | 'gazetteer-intermediate'
  | 'gazetteer-final'
  | 'endnotes-intermediate'
  | 'endnotes-final'
  | 'index-intermediate'
  | 'index-final'
  | 'atlas'
  | 'colophon'
  | 'ledger-pad'
  | 'blank-verso'
  | 'other';

export interface PageLayoutMetrics {
  readonly physicalPage: number;
  readonly pageWidthPt: number;
  readonly pageHeightPt: number;
  readonly role: PageLayoutRole;
  readonly ownerId?: string | undefined;
  readonly ownerName?: string | undefined;
  readonly contentTopPt: number;
  readonly contentBottomPt: number;
  readonly contentLeftPt: number;
  readonly contentRightPt: number;
  readonly inkMinY: number | null;
  readonly inkMaxY: number | null;
  readonly verticalFillRatio: number;
  readonly bottomWhitespaceRatio: number;
  readonly columnCount: 1 | 2 | 3;
  readonly columnLineCounts: readonly number[];
  readonly columnBottomYs: readonly number[];
  readonly columnBalanceRatio: number | null;
  readonly bodyLineCount: number;
  readonly proseLineCount: number;
  readonly marginBleedCount: number;
  readonly bboxOverlapCount: number;
  readonly strandedHeadingCount: number;
  readonly isEmptyContinuedPage: boolean;
}

export type LayoutViolationCode =
  | 'OPENER_SPILL'
  | 'OPENER_UNDERFILL_WASTE'
  | 'SPARSE_INTERMEDIATE_PAGE'
  | 'ORPHAN_PROSE_PAGE'
  | 'STRANDED_HEADING'
  | 'ORPHANED_COLUMN_HEADING'
  | 'COLUMN_IMBALANCE'
  | 'GUTTER_BLEED'
  | 'HYPHEN_LADDER'
  | 'LOOSE_JUSTIFIED_LINE'
  | 'COLUMN_WIDOW_LINE'
  | 'FIGURE_ORDER_VIOLATION'
  | 'TABLE_ORPHAN_ROW'
  | 'TITLE_LEADING_PUNCTUATION'
  | 'TITLE_LINE_COLLISION'
  | 'BROKEN_CROSS_REF_PUNCTUATION'
  | 'EMPTY_CONTINUED_PAGE'
  | 'MARGIN_BLEED'
  | 'BBOX_OVERLAP'
  | 'TEXT_CONSERVATION_MISSING'
  | 'TEXT_CONSERVATION_DUPLICATE'
  | 'LIVING_UNIT_BLANK_PAGE'
  | 'TIER1_LIVING_LEAK'
  | 'DUPLICATE_REGISTER_NUMBER'
  | 'QUICK_FINDER_MISSING'
  | 'RUNNING_HEADER_REGISTER_MISSING'
  | 'CAPTION_RAW_JARGON'
  | 'INDEX_ORDER_VIOLATION';

export interface LayoutLintViolation {
  readonly code: LayoutViolationCode;
  readonly severity: 'error' | 'warning';
  readonly physicalPage: number;
  readonly ownerId?: string | undefined;
  readonly ownerName?: string | undefined;
  readonly message: string;
  readonly measured: Readonly<Record<string, number | string>>;
}

export interface DossierLayoutSpan {
  readonly id: string;
  readonly name: string;
  readonly openerStartPage: number;
  readonly openerRailEndPage: number;
  readonly openerMainEndPage: number;
  readonly openerEndPage: number;
  readonly openerSpilled: boolean;
  readonly proseStartPage: number | null;
  readonly proseEndPage: number | null;
  readonly eventsStartPage: number | null;
  readonly eventsEndPage: number | null;
  readonly stubStartPage: number | null;
  readonly stubEndPage: number | null;
  readonly dossierEndPage: number;
  readonly continuationCols: 1 | 2;
}

export interface LayoutLintThresholds {
  /** Minimum vertical fill ratio on intermediate continuation pages (default 0.78 -> <= 22% bottom whitespace). */
  readonly minIntermediateFillRatio?: number | undefined;
  /** Minimum body lines on a prose continuation page without events/stub/exhibits (default 8). */
  readonly minProseContinuationLines?: number | undefined;
  /** Bottom band percentage where a heading with zero following body lines is considered stranded (default 0.08). */
  readonly strandedHeadingBottomBand?: number | undefined;
  /** Margin bleed tolerance in points (default 5.5pt for italic overhangs and dropcaps). */
  readonly marginTolerancePt?: number | undefined;
  /** Center column gutter intrusion tolerance in points (default 3.5pt). */
  readonly gutterTolerancePt?: number | undefined;
  /** Multiplier over median body word space for justified river warnings (default 4.5). */
  readonly looseJustifiedGapMultiplier?: number | undefined;
  /** Minimum internal inter-word gap in points to flag a justified river warning (default 18pt). */
  readonly looseJustifiedGapMinPt?: number | undefined;
  /** Minimum internal inter-word gap in points to escalate a justified river to an error (default 24pt). */
  readonly looseJustifiedErrorGapMinPt?: number | undefined;
}

export interface RuleEvaluationStat {
  readonly evaluated: number;
  readonly skipped: number;
}

export interface LayoutScorecard {
  readonly trimPreset: BookTrimPresetId;
  readonly totalPages: number;
  readonly dossierCount: number;
  readonly openerSpills: number;
  readonly openerUnderfillWastes: number;
  readonly sparseIntermediatePages: number;
  readonly orphanProsePages: number;
  readonly emptyContinuedPages: number;
  readonly intermediatePageCount: number;
  readonly minIntermediateFillRatio: number | null;
  readonly p10IntermediateFillRatio: number | null;
  readonly p50IntermediateFillRatio: number | null;
  readonly maxIntermediateBottomWhitespacePct: number | null;
  readonly marginBleeds: number;
  readonly gutterBleeds: number;
  readonly hyphenLadders: number;
  readonly looseJustifiedLines: number;
  readonly columnWidowLines: number;
  readonly figureOrderViolations: number;
  readonly tableOrphanRows: number;
  readonly bboxOverlaps: number;
  readonly strandedHeadings: number;
  readonly orphanedColumnHeadings: number;
  readonly columnImbalances: number;
  readonly titleLeadingPunctuation: number;
  readonly titleLineCollisions: number;
  readonly brokenCrossRefPunctuation: number;
  readonly captionRawJargon: number;
  readonly indexOrderViolations: number;
  readonly textConservationOk: boolean;
  readonly missingParagraphCount: number;
  readonly duplicateParagraphCount: number;
  readonly errorCount: number;
  readonly warningCount: number;
  readonly passed: boolean;
  readonly violations: readonly LayoutLintViolation[];
  readonly dossiers: readonly DossierLayoutSpan[];
  readonly pages: readonly PageLayoutMetrics[];
  /** Per-rule evaluation vs skip counts so silent guard skips are surfaced in scorecards. */
  readonly ruleCoverage: Readonly<Record<string, RuleEvaluationStat>>;
}

export interface AnalyzeRenderedPdfLayoutInput {
  readonly bboxLayoutXml: string;
  readonly layoutProbes: unknown;
  readonly trimPreset: BookTrimPresetId;
  readonly actualPageCount?: number | undefined;
  readonly expectedVolume?: BookIrVolume | undefined;
  readonly expectedEdition?: 'public' | 'private' | undefined;
  readonly thresholds?: LayoutLintThresholds | undefined;
}

function unescapeXmlEntities(raw: string): string {
  return raw
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&#39;', "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)));
}

function parseAttrNumber(attrs: string, name: string): number {
  const re = new RegExp(`\\b${name}="([^"]+)"`);
  const match = re.exec(attrs);
  if (!match?.[1]) return 0;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Parses Poppler `pdftotext -bbox-layout` XHTML output into per-page lines and word bounding boxes.
 */
export function parsePdftotextBboxLayout(xml: string): readonly BboxPage[] {
  const pages: BboxPage[] = [];
  const pageRe = /<page\b([^>]*)>([\s\S]*?)<\/page>/g;
  let pageMatch: RegExpExecArray | null = pageRe.exec(xml);
  let physicalPage = 0;

  while (pageMatch !== null) {
    physicalPage += 1;
    const pageAttrs = pageMatch[1] ?? '';
    const pageBody = pageMatch[2] ?? '';
    const widthPt = parseAttrNumber(pageAttrs, 'width');
    const heightPt = parseAttrNumber(pageAttrs, 'height');

    const lines: BboxLine[] = [];
    const lineRe = /<line\b([^>]*)>([\s\S]*?)<\/line>/g;
    let lineMatch: RegExpExecArray | null = lineRe.exec(pageBody);

    while (lineMatch !== null) {
      const lineAttrs = lineMatch[1] ?? '';
      const lineBody = lineMatch[2] ?? '';
      const words: BboxWord[] = [];
      const wordRe = /<word\b([^>]*)>([\s\S]*?)<\/word>/g;
      let wordMatch: RegExpExecArray | null = wordRe.exec(lineBody);

      while (wordMatch !== null) {
        const wAttrs = wordMatch[1] ?? '';
        const wText = unescapeXmlEntities(wordMatch[2] ?? '');
        if (wText.length > 0) {
          words.push({
            xMin: parseAttrNumber(wAttrs, 'xMin'),
            yMin: parseAttrNumber(wAttrs, 'yMin'),
            xMax: parseAttrNumber(wAttrs, 'xMax'),
            yMax: parseAttrNumber(wAttrs, 'yMax'),
            text: wText,
          });
        }
        wordMatch = wordRe.exec(lineBody);
      }

      if (words.length > 0) {
        lines.push({
          xMin: parseAttrNumber(lineAttrs, 'xMin'),
          yMin: parseAttrNumber(lineAttrs, 'yMin'),
          xMax: parseAttrNumber(lineAttrs, 'xMax'),
          yMax: parseAttrNumber(lineAttrs, 'yMax'),
          words,
          text: words.map((w) => w.text).join(' '),
        });
      }
      lineMatch = lineRe.exec(pageBody);
    }

    pages.push({ physicalPage, widthPt, heightPt, lines });
    pageMatch = pageRe.exec(xml);
  }

  return pages;
}

const VALID_PROBE_KINDS = new Set<string>([
  'dossier-opener-start',
  'dossier-opener-rail-end',
  'dossier-opener-main-end',
  'dossier-cont-prose-start',
  'dossier-cont-prose-end',
  'cont-item',
  'cont-prose-tail-end',
  'dossier-events-start',
  'dossier-events-end',
  'dossier-stub-start',
  'dossier-stub-end',
  'dossier-end',
  'living-unit',
  'subheading',
  'exhibit',
  'page-section',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readOptionalString(rec: Record<string, unknown>, key: string): string | undefined {
  const val = rec[key];
  return typeof val === 'string' ? val : undefined;
}

function readOptionalNumber(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

function readOptionalBoolean(rec: Record<string, unknown>, key: string): boolean | undefined {
  const val = rec[key];
  return typeof val === 'boolean' ? val : undefined;
}

/**
 * Parses the JSON payload from `<kinloom-layout-report>` emitted by Typst 0.15+.
 */
export function parseTypstLayoutProbes(raw: unknown): readonly LayoutProbeEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: LayoutProbeEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const val = item['val'];
    if (!isRecord(val)) continue;
    const kind = val['kind'];
    if (typeof kind !== 'string' || !VALID_PROBE_KINDS.has(kind)) continue;
    const physPage = readOptionalNumber(item, 'physPage');
    const bodyPage = readOptionalNumber(item, 'bodyPage') ?? physPage ?? 0;
    const xPt = readOptionalNumber(item, 'xPt') ?? 0;
    const yPt = readOptionalNumber(item, 'yPt') ?? 0;
    if (!physPage || physPage < 1) continue;

    out.push({
      kind: kind as LayoutProbeKind,
      physPage,
      bodyPage,
      xPt,
      yPt,
      id: readOptionalString(val, 'id'),
      name: readOptionalString(val, 'name'),
      register: readOptionalString(val, 'register'),
      text: readOptionalString(val, 'text'),
      section: readOptionalString(val, 'section'),
      cols: readOptionalNumber(val, 'cols'),
      pageIdx: readOptionalNumber(val, 'pageIdx'),
      totalPages: readOptionalNumber(val, 'totalPages'),
      figNum: readOptionalNumber(val, 'figNum'),
      variant: readOptionalString(val, 'variant'),
      idx: readOptionalNumber(val, 'idx'),
      sticky: readOptionalBoolean(val, 'sticky'),
      isFloat: readOptionalBoolean(val, 'isFloat'),
    });
  }
  return out;
}

function isIntermediateRole(role: PageLayoutRole): boolean {
  return (
    role === 'dossier-continuation-intermediate' ||
    role === 'dossier-events-intermediate' ||
    role === 'gazetteer-intermediate' ||
    role === 'endnotes-intermediate' ||
    role === 'index-intermediate'
  );
}

function normalizeTokensForConservation(raw: string): readonly string[] {
  const normalized = raw
    .normalize('NFKD')
    .replaceAll('\u00AD', '')
    .replaceAll('\u200B', '')
    .replaceAll('\u2060', '')
    .replaceAll('\u2009', ' ')
    .replaceAll('\u00A0', ' ')
    .replaceAll('\u2011', '-')
    .replaceAll('\uFB01', 'fi')
    .replaceAll('\uFB02', 'fl')
    .replaceAll('\uFB00', 'ff')
    .replaceAll('\uFB03', 'ffi')
    .replaceAll('\uFB04', 'ffl')
    .replace(/[\u2018\u2019\u201C\u201D'"`]/g, '')
    .replace(/\[[0-9,\s–—-]+\]/g, ' ')
    .replace(/\(\s*See\s+Figs?\.\s*[0-9,\s–—-]+\.?\s*\)/gi, ' ')
    .replace(/[–—-]/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];
  return normalized.split(' ').filter((w) => w.length >= 2);
}

function joinLineWithoutHyphenBreak(line: BboxLine): string {
  // Drop tiny superscript citation tokens (digits/commas/dashes) and dropcap single-letter glyphs
  const kept = line.words.filter((w) => {
    const h = w.yMax - w.yMin;
    const t = w.text.trim();
    if (h < 8.5 && /^[\d,–—.\-\s]+$/.test(t)) {
      return false;
    }
    return true;
  });
  return kept.map((w) => w.text).join(' ');
}

function extractBodyTextForConservation(
  pages: readonly BboxPage[],
  startPage: number,
  endPage: number,
  layout: TrimLayoutConfig,
  fullWidthStopsByPage?: ReadonlyMap<number, readonly number[]>
): string {
  const contentTopPt = layout.topMarginIn * 72;
  const contentBottomPt = (layout.pageHeightIn - layout.bottomMarginIn) * 72;
  const chunks: string[] = [];

  for (const page of pages) {
    if (page.physicalPage < startPage || page.physicalPage > endPage) continue;
    const isMultiColPage = page.physicalPage > startPage && layout.continuationCols === 2;
    const isRecto = page.physicalPage % 2 === 1;
    const contentLeftPt = (isRecto ? layout.innerMarginIn : layout.outerMarginIn) * 72;
    const contentRightPt =
      (layout.pageWidthIn - (isRecto ? layout.outerMarginIn : layout.innerMarginIn)) * 72;
    const contentWidthPt = contentRightPt - contentLeftPt;
    const midX = (contentLeftPt + contentRightPt) / 2;

    const bodyLines = page.lines.filter(
      (ln) =>
        ln.yMax > contentTopPt - 2 &&
        ln.yMin < contentBottomPt + 2 &&
        !isBannerLikeLine(ln, contentTopPt, contentWidthPt)
    );
    if (isMultiColPage) {
      const stopCandidates: number[] = (fullWidthStopsByPage?.get(page.physicalPage) ?? []).filter(
        (y) => y > contentTopPt + 2
      );
      for (const ln of bodyLines) {
        if (ln.yMin > contentTopPt + 2 && /^CHRONOLOGICAL\s+LIFE\s+EVENTS\b/i.test(ln.text.trim())) {
          stopCandidates.push(ln.yMin);
        }
      }
      const stopY = stopCandidates.length > 0 ? Math.min(...stopCandidates) - 2 : Number.POSITIVE_INFINITY;
      const leftLines: BboxLine[] = [];
      const rightLines: BboxLine[] = [];
      const fullLines: BboxLine[] = [];
      const belowStopLines: BboxLine[] = [];
      for (const ln of bodyLines) {
        if (ln.yMin >= stopY) {
          belowStopLines.push(ln);
        } else if (ln.xMax <= midX + 8) {
          leftLines.push(ln);
        } else if (ln.xMin >= midX - 8) {
          rightLines.push(ln);
        } else {
          fullLines.push(ln);
        }
      }
      leftLines.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
      rightLines.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
      const ordered = [...fullLines, ...leftLines, ...rightLines, ...belowStopLines];
      for (const ln of ordered) {
        chunks.push(joinLineWithoutHyphenBreak(ln));
      }
    } else {
      for (const ln of bodyLines) {
        chunks.push(joinLineWithoutHyphenBreak(ln));
      }
    }
  }

  // Rejoin end-of-line automatic soft-hyphenated words (\u00AD).
  // Keep explicit literal hyphens ('-', '\u2010', '\u2011') as word boundaries so hyphenated compounds
  // like "twenty-five" normalize to the same tokens as IR plainText.
  const rejoined = chunks.join('\n').replace(/(\p{L})\u00AD[\u2060\s]*\n\s*(\p{L})/gu, '$1$2');
  return normalizeTokensForConservation(rejoined).join(' ');
}

function extractParagraphWords(plainText: string): readonly string[] {
  return normalizeTokensForConservation(plainText);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while (idx <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, idx);
    if (found < 0) break;
    count += 1;
    idx = found + Math.max(1, Math.floor(needle.length / 2));
  }
  return count;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx] ?? null;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function buildDossierSpans(probes: readonly LayoutProbeEntry[]): readonly DossierLayoutSpan[] {
  const byId = new Map<
    string,
    {
      id: string;
      name: string;
      openerStartPage: number;
      openerRailEndPage: number;
      openerMainEndPage: number;
      proseStartPage: number | null;
      proseEndPage: number | null;
      proseTailEndPage: number | null;
      eventsStartPage: number | null;
      eventsEndPage: number | null;
      stubStartPage: number | null;
      stubEndPage: number | null;
      dossierEndPage: number;
      continuationCols: 1 | 2;
    }
  >();

  for (const p of probes) {
    if (!p.id) continue;
    if (p.kind === 'dossier-opener-start') {
      byId.set(p.id, {
        id: p.id,
        name: p.name ?? p.id,
        openerStartPage: p.physPage,
        openerRailEndPage: p.physPage,
        openerMainEndPage: p.physPage,
        proseStartPage: null,
        proseEndPage: null,
        proseTailEndPage: null,
        eventsStartPage: null,
        eventsEndPage: null,
        stubStartPage: null,
        stubEndPage: null,
        dossierEndPage: p.physPage,
        continuationCols: 2,
      });
      continue;
    }
    const rec = byId.get(p.id);
    if (!rec) continue;
    if (p.kind === 'dossier-opener-rail-end') {
      rec.openerRailEndPage = Math.max(rec.openerRailEndPage, p.physPage);
    } else if (p.kind === 'dossier-opener-main-end') {
      rec.openerMainEndPage = Math.max(rec.openerMainEndPage, p.physPage);
    } else if (p.kind === 'dossier-cont-prose-start') {
      rec.proseStartPage =
        rec.proseStartPage === null ? p.physPage : Math.min(rec.proseStartPage, p.physPage);
      if (p.cols === 1 || p.cols === 2) {
        rec.continuationCols = p.cols;
      }
    } else if (p.kind === 'dossier-cont-prose-end') {
      rec.proseEndPage = rec.proseEndPage === null ? p.physPage : Math.max(rec.proseEndPage, p.physPage);
    } else if (p.kind === 'cont-prose-tail-end') {
      // Authoritative end-of-prose page inside the column flow (cannot be pushed onto a following events page)
      rec.proseTailEndPage =
        rec.proseTailEndPage === null ? p.physPage : Math.max(rec.proseTailEndPage, p.physPage);
    } else if (p.kind === 'dossier-events-start') {
      rec.eventsStartPage =
        rec.eventsStartPage === null ? p.physPage : Math.min(rec.eventsStartPage, p.physPage);
    } else if (p.kind === 'dossier-events-end') {
      rec.eventsEndPage = rec.eventsEndPage === null ? p.physPage : Math.max(rec.eventsEndPage, p.physPage);
    } else if (p.kind === 'dossier-stub-start') {
      rec.stubStartPage = rec.stubStartPage === null ? p.physPage : Math.min(rec.stubStartPage, p.physPage);
    } else if (p.kind === 'dossier-stub-end') {
      rec.stubEndPage = rec.stubEndPage === null ? p.physPage : Math.max(rec.stubEndPage, p.physPage);
    } else if (p.kind === 'dossier-end') {
      rec.dossierEndPage = Math.max(rec.dossierEndPage, p.physPage);
    }
  }

  return [...byId.values()].map((rec) => {
    const openerEndPage = Math.max(rec.openerStartPage, rec.openerRailEndPage, rec.openerMainEndPage);
    return {
      ...rec,
      proseEndPage: rec.proseTailEndPage ?? rec.proseEndPage,
      openerEndPage,
      openerSpilled: openerEndPage > rec.openerStartPage,
    };
  });
}

export const DEFAULT_OPENER_HEAL_SCALES = [0.84, 0.72] as const;

export interface SpilledOpenerColumns {
  readonly railSpilledIds: readonly string[];
  readonly mainSpilledIds: readonly string[];
}

/**
 * Splits spilled dossier openers by which column spilled (`rail` vs `main`) so Pass-2 self-healing
 * can tighten only the spilling column without artificially underfilling the sibling column.
 */
export function extractSpilledOpenerColumns(layoutProbes: unknown): SpilledOpenerColumns {
  const probes = parseTypstLayoutProbes(layoutProbes);
  const spans = buildDossierSpans(probes);
  const railSpilledIds: string[] = [];
  const mainSpilledIds: string[] = [];
  for (const span of spans) {
    if (!span.openerSpilled) continue;
    if (span.openerRailEndPage > span.openerStartPage) {
      railSpilledIds.push(span.id);
    }
    if (span.openerMainEndPage > span.openerStartPage) {
      mainSpilledIds.push(span.id);
    }
  }
  return { railSpilledIds, mainSpilledIds };
}

/**
 * Extracts unique person IDs whose dossier opener spilled across more than one physical page
 * from a raw `<kinloom-layout-report>` payload emitted by Typst 0.15+.
 */
export function extractSpilledOpenerPersonIds(layoutProbes: unknown): readonly string[] {
  const probes = parseTypstLayoutProbes(layoutProbes);
  const spans = buildDossierSpans(probes);
  return spans.filter((span) => span.openerSpilled).map((span) => span.id);
}

/**
 * Computes tightened `openerBudgetScaleByPersonId` overrides for Pass-2 self-healing.
 * Steps each spilled dossier through `0.84` -> `0.72` (clamped at `0.65`) while preserving
 * previously tightened scales for dossiers that already healed on an earlier pass.
 */
export function computeTightenedOpenerBudgetScales(
  spilledPersonIds: readonly string[],
  previousScales?: Readonly<Record<string, number>>
): Record<string, number> {
  const next: Record<string, number> = { ...(previousScales ?? {}) };
  for (const personId of spilledPersonIds) {
    const prev = next[personId] ?? 1.0;
    if (prev > DEFAULT_OPENER_HEAL_SCALES[0]) {
      next[personId] = DEFAULT_OPENER_HEAL_SCALES[0];
    } else if (prev > DEFAULT_OPENER_HEAL_SCALES[1]) {
      next[personId] = DEFAULT_OPENER_HEAL_SCALES[1];
    } else {
      next[personId] = Math.max(0.65, Math.round((prev - 0.07) * 100) / 100);
    }
  }
  return next;
}

export interface ContinuationTailAdjustments {
  readonly contColBreakIndexByPersonId: Record<string, number>;
  readonly promotedFullWidthExhibitFigNumsByPersonId: Record<string, readonly number[]>;
  readonly contBalancedTailStartIndexByPersonId: Record<string, number>;
  readonly contSplitLastParagraphByPersonId: Record<string, number>;
}

/**
 * Computes Pass-2 continuation tail adjustments from Pass-1 `<kinloom-layout-report>` probes:
 * 1. Promotes lone trailing exhibits stranded in Column 1 above Chronological Life Events to `'full-width'`.
 * 2. Inserts a static `#colbreak()` between stream items on imbalanced partial final 2-column pages.
 * 3. Wraps single-block final-page tails in a bounded O(1) 2-column balance box when no item break exists.
 * 4. Computes a sentence-boundary split fraction when a single prior-page paragraph spills onto an empty-Col-2 final page.
 */
export function computeContinuationTailAdjustments(
  layoutProbes: unknown,
  trimPreset: BookTrimPresetId,
  estimatedPages = 120,
  excludePersonIds?: ReadonlySet<string>
): ContinuationTailAdjustments {
  const contColBreakIndexByPersonId: Record<string, number> = {};
  const promotedFullWidthExhibitFigNumsByPersonId: Record<string, readonly number[]> = {};
  const contBalancedTailStartIndexByPersonId: Record<string, number> = {};
  const contSplitLastParagraphByPersonId: Record<string, number> = {};

  const probes = parseTypstLayoutProbes(layoutProbes);
  const layout = resolveTrimLayout(trimPreset, estimatedPages);
  if (layout.continuationCols !== 2) {
    return {
      contColBreakIndexByPersonId,
      promotedFullWidthExhibitFigNumsByPersonId,
      contBalancedTailStartIndexByPersonId,
      contSplitLastParagraphByPersonId,
    };
  }

  const pageWidthPt = layout.pageWidthIn * 72;
  const contentTopPt = layout.topMarginIn * 72;
  const contentBottomPt = (layout.pageHeightIn - layout.bottomMarginIn) * 72;
  const availHeightPt = Math.max(120, contentBottomPt - contentTopPt);
  const midX = pageWidthPt * 0.45;

  const exhibitPages = new Set<number>();
  const exhibitProbesByPage = new Map<number, LayoutProbeEntry[]>();
  const spans = buildDossierSpans(probes);
  const itemsByDossier = new Map<string, LayoutProbeEntry[]>();
  const tailEndByDossier = new Map<string, LayoutProbeEntry>();

  for (const p of probes) {
    if (p.kind === 'exhibit') {
      if (p.variant !== 'full-width') {
        exhibitPages.add(p.physPage);
      }
      const exList = exhibitProbesByPage.get(p.physPage) ?? [];
      exList.push(p);
      exhibitProbesByPage.set(p.physPage, exList);
    } else if (p.kind === 'cont-item' && p.id && p.idx !== undefined) {
      const list = itemsByDossier.get(p.id) ?? [];
      list.push(p);
      itemsByDossier.set(p.id, list);
    } else if (p.kind === 'cont-prose-tail-end' && p.id) {
      tailEndByDossier.set(p.id, p);
    }
  }

  for (const span of spans) {
    if (excludePersonIds?.has(span.id)) continue;
    if (span.continuationCols !== 2 || span.proseStartPage === null || span.proseEndPage === null) continue;
    const tailEnd = tailEndByDossier.get(span.id);
    if (!tailEnd) continue;
    const finalPage = tailEnd.physPage;
    const finalPageExhibits = (exhibitProbesByPage.get(finalPage) ?? []).filter(
      (ex) => ex.variant !== 'full-width'
    );
    const finalPageHasExhibit = finalPageExhibits.length > 0;
    // If Column 2 on the final page already holds an exhibit, do not alter Pass-2 layout
    if (finalPageExhibits.some((ex) => ex.xPt >= midX)) continue;

    const allItems = (itemsByDossier.get(span.id) ?? []).sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0));
    if (allItems.length === 0) continue;

    const linearY = (probe: LayoutProbeEntry): number =>
      probe.xPt < midX
        ? Math.max(0, probe.yPt - contentTopPt)
        : availHeightPt + Math.max(0, probe.yPt - contentTopPt);

    const endS = linearY(tailEnd);
    const col1H = Math.min(availHeightPt, endS);
    const col2H = Math.max(0, endS - availHeightPt);

    // Case 1: Sole trailing exhibit stranded alone in Column 1 with empty Column 2 -> promote to 'full-width'
    if (col2H === 0 && finalPageExhibits.length === 1 && !layout.isNarrowPortrait) {
      const loneEx = finalPageExhibits[0];
      const nonFloatItemsOnFinal = allItems.filter((it) => it.physPage === finalPage && !it.isFloat);
      const exTopOffset = loneEx ? Math.max(0, loneEx.yPt - contentTopPt) : 999;
      if (
        loneEx?.figNum !== undefined &&
        loneEx.xPt < midX &&
        exTopOffset <= 72 &&
        col1H <= 360 &&
        nonFloatItemsOnFinal.length === 0
      ) {
        promotedFullWidthExhibitFigNumsByPersonId[span.id] = [loneEx.figNum];
        continue;
      }
    }

    const estimateSpilledParagraphPrevHeight = (item: LayoutProbeEntry): number => {
      const rawHPrev =
        item.xPt < midX
          ? Math.max(0, availHeightPt - Math.max(0, item.yPt - contentTopPt)) + availHeightPt
          : Math.max(0, availHeightPt - Math.max(0, item.yPt - contentTopPt));
      const prevPageExhibits = (exhibitProbesByPage.get(finalPage - 1) ?? []).filter(
        (ex) => ex.variant !== 'full-width'
      );
      const blockingCount = prevPageExhibits.filter((ex) =>
        item.xPt < midX
          ? (ex.xPt < midX && ex.yPt >= item.yPt - 12) || ex.xPt >= midX
          : ex.xPt >= midX && ex.yPt >= item.yPt - 12
      ).length;
      return Math.max(36, rawHPrev - blockingCount * 220);
    };

    if (allItems.length < 2) {
      // Single-item continuation spilling onto a second page or starting on finalPage with empty Col 2
      if (col2H === 0 && col1H >= 60 && finalPage > span.proseStartPage && !finalPageHasExhibit) {
        const onlyItem = allItems[0];
        if (onlyItem && onlyItem.physPage === finalPage && linearY(onlyItem) <= 28 && !onlyItem.isFloat) {
          contBalancedTailStartIndexByPersonId[span.id] = onlyItem.idx ?? 0;
        } else if (onlyItem && onlyItem.physPage === finalPage - 1 && !onlyItem.sticky && !onlyItem.isFloat) {
          const hPrev = estimateSpilledParagraphPrevHeight(onlyItem);
          const hTotal = Math.max(1, hPrev + col1H);
          contSplitLastParagraphByPersonId[span.id] = Math.min(
            0.96,
            Math.max(0.15, (hPrev + col1H * 0.5) / hTotal)
          );
        }
      }
      continue;
    }

    let lastFloatIdx = -1;
    let lastFloatIdxOnFinalPage = -1;
    let lastCol1FloatIdxOnFinalPage = -1;
    const itemByIdx = new Map<number, LayoutProbeEntry>();
    for (const it of allItems) {
      if (it.idx !== undefined) {
        itemByIdx.set(it.idx, it);
        if (it.isFloat) {
          if (it.idx > lastFloatIdx) lastFloatIdx = it.idx;
          if (it.physPage === finalPage) {
            if (it.idx > lastFloatIdxOnFinalPage) {
              lastFloatIdxOnFinalPage = it.idx;
            }
            if (it.xPt < midX && it.idx > lastCol1FloatIdxOnFinalPage) {
              lastCol1FloatIdxOnFinalPage = it.idx;
            }
          }
        }
      }
    }

    // 1-page exhibit-free continuations are already balanced by #kin-flow-cols's #grid
    if (finalPage === span.proseStartPage && lastFloatIdx < 0 && !finalPageHasExhibit) continue;

    const isShortTail = col1H < 90;
    if (col1H < 48 || col2H >= col1H * 0.6) continue;

    let bestIdx: number | null = null;
    let bestMaxH = col1H;
    let bestPrefersCol1 = false;
    const minCol1Pt = isShortTail ? 22 : 64;
    const minCol2Pt = isShortTail ? 22 : 48;
    const minImprovementPt = isShortTail ? 18 : 36;
    const minCol1ToCol2 = col2H === 0 ? 0.34 : 0.5;
    const minBalanceRatio = col2H === 0 ? 0.32 : 0.45;

    for (const it of allItems) {
      if (it.physPage !== finalPage || it.idx === undefined || it.idx <= 0) continue;
      // Never break at or before a floated exhibit anchored in Col 1 of finalPage; moving that float into
      // Col 2 removes its height from Col 1 and adds it to Col 2, invalidating linearY(it) and starving Col 1.
      if (it.idx <= lastCol1FloatIdxOnFinalPage) continue;
      if (!finalPageHasExhibit && it.idx <= lastFloatIdxOnFinalPage) continue;
      if (it.xPt >= midX) continue;
      const curIdx = it.idx;
      const prev = itemByIdx.get(curIdx - 1);
      if (prev?.sticky) continue;
      // Walk backward across any floated exhibits so #colbreak() never strands a sticky subheading
      // alone in Column 1 when a floated exhibit sits between the heading and its following paragraph.
      let backIdx = curIdx - 1;
      while (backIdx >= 0 && itemByIdx.get(backIdx)?.isFloat) {
        backIdx -= 1;
      }
      if (backIdx >= 0 && itemByIdx.get(backIdx)?.sticky) continue;
      // Reject breaking when earlier items starting on finalPage are solely sticky headings (which would
      // strand a lone heading in Col 1). Floated exhibits or spilled prior-page prose fill Col 1 cleanly.
      const priorOnFinalPage = allItems.filter(
        (prior) => prior.physPage === finalPage && prior.idx !== undefined && prior.idx < curIdx
      );
      if (priorOnFinalPage.length > 0 && priorOnFinalPage.every((prior) => prior.sticky)) {
        continue;
      }

      const col1IfBreak = linearY(it);
      const col2IfBreak = endS - col1IfBreak;
      if (col1IfBreak < minCol1Pt || col2IfBreak < minCol2Pt) continue;
      if (col2IfBreak > availHeightPt - 28) continue;
      const candidateMaxH = Math.max(col1IfBreak, col2IfBreak);
      const candidateMinH = Math.min(col1IfBreak, col2IfBreak);
      if (col1IfBreak < col2IfBreak * minCol1ToCol2 || candidateMinH < candidateMaxH * minBalanceRatio) {
        continue;
      }

      const prefersCol1 = col1IfBreak >= col2IfBreak;
      if (
        candidateMaxH < bestMaxH - 1 ||
        (Math.abs(candidateMaxH - bestMaxH) <= 1 && prefersCol1 && !bestPrefersCol1)
      ) {
        bestMaxH = candidateMaxH;
        bestIdx = it.idx;
        bestPrefersCol1 = prefersCol1;
      }
    }

    if (bestIdx !== null && bestMaxH <= col1H - minImprovementPt) {
      contColBreakIndexByPersonId[span.id] = bestIdx;
      continue;
    }

    // Fallback when no clean item-boundary #colbreak() balanced an empty-Col-2 final page
    const hasSingleCol1FloatWithDeepProse =
      finalPageHasExhibit &&
      finalPageExhibits.length === 1 &&
      (finalPageExhibits[0]?.xPt ?? midX) < midX &&
      col1H > 360;
    if (
      col2H === 0 &&
      col1H >= 60 &&
      finalPage > span.proseStartPage &&
      (!finalPageHasExhibit || hasSingleCol1FloatWithDeepProse)
    ) {
      const firstOnFinal = allItems.find((it) => it.physPage === finalPage && it.idx !== undefined);
      if (
        !finalPageHasExhibit &&
        firstOnFinal?.idx !== undefined &&
        linearY(firstOnFinal) <= 28 &&
        !firstOnFinal.isFloat
      ) {
        contBalancedTailStartIndexByPersonId[span.id] = firstOnFinal.idx;
      } else if (!firstOnFinal) {
        const lastItem = allItems[allItems.length - 1];
        if (lastItem && lastItem.physPage === finalPage - 1 && !lastItem.sticky && !lastItem.isFloat) {
          const hPrev = estimateSpilledParagraphPrevHeight(lastItem);
          const proseOnFinal = hasSingleCol1FloatWithDeepProse ? Math.max(72, col1H - 220) : col1H;
          const targetCol2H = hasSingleCol1FloatWithDeepProse
            ? Math.max(48, Math.min(col1H * 0.5, proseOnFinal - 48))
            : col1H * 0.5;
          const hTotal = Math.max(1, hPrev + proseOnFinal);
          const headH = hPrev + Math.max(24, proseOnFinal - targetCol2H);
          contSplitLastParagraphByPersonId[span.id] = Math.min(0.96, Math.max(0.15, headH / hTotal));
        }
      }
    }
  }

  return {
    contColBreakIndexByPersonId,
    promotedFullWidthExhibitFigNumsByPersonId,
    contBalancedTailStartIndexByPersonId,
    contSplitLastParagraphByPersonId,
  };
}

/**
 * Computes Pass-2 static `#colbreak()` item indices from Pass-1 `<kinloom-layout-report>` probes
 * so partial final 2-column continuation pages (both multi-page and float-bearing) balance cleanly
 * across both columns above Chronological Life Events with zero Typst convergence overhead.
 */
export function computeBalancedContinuationBreaks(
  layoutProbes: unknown,
  trimPreset: BookTrimPresetId,
  estimatedPages = 120,
  excludePersonIds?: ReadonlySet<string>
): Record<string, number> {
  return computeContinuationTailAdjustments(layoutProbes, trimPreset, estimatedPages, excludePersonIds)
    .contColBreakIndexByPersonId;
}

function isBannerLikeLine(line: BboxLine, contentTopPt: number, contentWidthPt: number): boolean {
  if (line.yMin > contentTopPt + 38) return false;
  if (/CHRONOLOGICAL\s+LIFE\s+EVENTS/i.test(line.text)) return false;
  if (/\(continued\)/i.test(line.text)) return true;
  if (/Generation\s+[IVXLCDM]+/i.test(line.text) && line.xMax - line.xMin > contentWidthPt * 0.5) {
    return true;
  }
  return false;
}

interface ColumnBounds {
  readonly left: number;
  readonly right: number;
}

function isSuperscriptCitationWord(word: BboxWord): boolean {
  const h = word.yMax - word.yMin;
  return h < 8.5 && /^[\d,–—.\-\s]+$/.test(word.text.trim());
}

function splitLinesIntoColumnSegments(
  lines: readonly BboxLine[],
  columns: readonly ColumnBounds[]
): readonly (readonly BboxLine[])[] {
  const buckets: BboxLine[][] = columns.map(() => []);
  for (const ln of lines) {
    const grouped: BboxWord[][] = columns.map(() => []);
    for (const w of ln.words) {
      const cx = (w.xMin + w.xMax) / 2;
      let targetIdx = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let ci = 0; ci < columns.length; ci += 1) {
        const col = columns[ci];
        if (!col) continue;
        if (cx >= col.left - 8 && cx <= col.right + 8) {
          targetIdx = ci;
          bestDist = -1;
          break;
        }
        const dist = cx < col.left ? col.left - cx : cx - col.right;
        if (dist < bestDist) {
          bestDist = dist;
          targetIdx = ci;
        }
      }
      grouped[targetIdx]?.push(w);
    }
    for (let ci = 0; ci < columns.length; ci += 1) {
      const ws = grouped[ci];
      if (!ws || ws.length === 0) continue;
      const sorted = [...ws].sort((a, b) => a.xMin - b.xMin);
      buckets[ci]?.push({
        xMin: Math.min(...sorted.map((w) => w.xMin)),
        yMin: Math.min(...sorted.map((w) => w.yMin)),
        xMax: Math.max(...sorted.map((w) => w.xMax)),
        yMax: Math.max(...sorted.map((w) => w.yMax)),
        words: sorted,
        text: sorted.map((w) => w.text).join(' '),
      });
    }
  }
  for (const bucket of buckets) {
    bucket.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
  }
  return buckets;
}

function isHyphenatedLineEnd(line: BboxLine): boolean {
  const h = line.yMax - line.yMin;
  if (h < 8.0 || h > 16.0) return false;
  const nonSup = line.words.filter((w) => !isSuperscriptCitationWord(w));
  if (nonSup.length < 2) return false;
  const lastWord = nonSup[nonSup.length - 1];
  if (!lastWord) return false;
  const trimmed = lastWord.text.trim();
  if (trimmed.length < 2) return false;
  return /\u00AD$/.test(trimmed) || /\p{L}[\u2010-]$/u.test(trimmed);
}

function isLineNearSubheading(
  line: BboxLine,
  pageSubheads: readonly LayoutProbeEntry[],
  colBounds: ColumnBounds
): boolean {
  const h = line.yMax - line.yMin;
  if (h < 8.6 && /^[A-Z0-9\s.,:&()–—'-]+$/.test(line.text.trim()) && line.text.trim().length >= 6) {
    return true;
  }
  for (const sh of pageSubheads) {
    if (sh.xPt < colBounds.left - 12 || sh.xPt > colBounds.right + 12) continue;
    if (line.yMin >= sh.yPt - 6 && line.yMin <= sh.yPt + 30) {
      const normHead = (sh.text ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
      const normLine = line.text.replace(/[^a-z0-9]/gi, '').toLowerCase();
      if (normHead.length >= 4 && normLine.length > 0 && normHead.includes(normLine)) {
        return true;
      }
      if (Math.abs(line.yMin - sh.yPt) <= 5) {
        return true;
      }
    }
  }
  return false;
}

function isTableOrLedgerStartLine(text: string): boolean {
  return /^(?:CHRONOLOGICAL\s+LIFE\s+EVENTS|ARCHIVAL\s+RECORD\s*&\s*KINSHIP\s+CONTEXT|CITED\s+ARCHIVAL\s+SOURCES)/i.test(
    text.trim()
  );
}

const FIGURE_CAPTION_LINE_RE = /^FIG\.\s*(\d+)\b/;
const EXHIBIT_PACKED_INTERMEDIATE_FILL_RATIO = 0.72;

function isBodyProseCandidateLine(
  line: BboxLine,
  pageSubheads: readonly LayoutProbeEntry[],
  colBounds: ColumnBounds
): boolean {
  const h = line.yMax - line.yMin;
  if (h < 8.6 || h > 16.5) return false;
  const trimmed = line.text.trim();
  if (trimmed.length === 0) return false;
  if (/^[\d,–—.\-\s]+$/.test(trimmed)) return false;
  if (FIGURE_CAPTION_LINE_RE.test(trimmed)) return false;
  if (/\b(?:CONFIRMED|INFERRED|POSSIBLE)\s*$/i.test(trimmed)) return false;
  if (
    /^(?:Additional life events continue|Chronological life events continue|Archival record & cited)/i.test(
      trimmed
    )
  ) {
    return false;
  }
  if (isLineNearSubheading(line, pageSubheads, colBounds)) return false;
  return true;
}

function filterProseLinesBeforeTables(
  colLines: readonly BboxLine[],
  pageSubheads: readonly LayoutProbeEntry[],
  colBounds: ColumnBounds,
  maxY: number
): readonly BboxLine[] {
  const out: BboxLine[] = [];
  for (const ln of colLines) {
    if (ln.yMin >= maxY) break;
    if (isTableOrLedgerStartLine(ln.text)) break;
    if (isBodyProseCandidateLine(ln, pageSubheads, colBounds)) {
      out.push(ln);
    }
  }
  return out;
}

function computeMedianPositive(values: readonly number[], fallback: number): number {
  const positive = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (positive.length === 0) return fallback;
  return positive[Math.floor(positive.length / 2)] ?? fallback;
}

function extractCitedFigureNumbers(text: string): readonly number[] {
  const cited: number[] = [];
  const calloutRe = /\(\s*See\s+Figs?\.\s*([0-9,\s–—-]+)\.?[\s)]*\)/gi;
  let match: RegExpExecArray | null = calloutRe.exec(text);
  while (match !== null) {
    const rawList = match[1] ?? '';
    for (const part of rawList.split(',')) {
      const rangeMatch = /^\s*(\d+)\s*[–—-]\s*(\d+)\s*$/.exec(part);
      if (rangeMatch?.[1] && rangeMatch[2]) {
        const start = Number.parseInt(rangeMatch[1], 10);
        const end = Number.parseInt(rangeMatch[2], 10);
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start <= 20) {
          for (let n = start; n <= end; n += 1) {
            cited.push(n);
          }
        }
      } else {
        for (const m of part.matchAll(/\d+/g)) {
          const n = Number.parseInt(m[0], 10);
          if (Number.isFinite(n) && n > 0) cited.push(n);
        }
      }
    }
    match = calloutRe.exec(text);
  }
  return cited;
}

function countEventsTableRowsOnPage(
  lines: readonly BboxLine[],
  contentLeftPt: number,
  contentRightPt: number
): number {
  const pillMatches = lines.filter((ln) =>
    ln.words.some(
      (w) => w.xMax >= contentRightPt - 34 && /^(?:CONFIRMED|INFERRED|POSSIBLE)$/i.test(w.text.trim())
    )
  );
  if (pillMatches.length > 0) {
    return pillMatches.length;
  }
  const dateStarts = lines.filter((ln) => {
    const first = ln.words[0];
    return first !== undefined && first.xMin <= contentLeftPt + 14 && !isTableOrLedgerStartLine(ln.text);
  });
  return dateStarts.length;
}

/**
 * Evaluates exact rendered-PDF layout metrics and quantitative editorial invariants from
 * `pdftotext -bbox-layout` output and `<kinloom-layout-report>` probes.
 */
export function analyzeRenderedPdfLayout(input: AnalyzeRenderedPdfLayoutInput): LayoutScorecard {
  const bboxPages = parsePdftotextBboxLayout(input.bboxLayoutXml);
  const probes = parseTypstLayoutProbes(input.layoutProbes);
  const totalPages = bboxPages.length;
  const layout = resolveTrimLayout(input.trimPreset, input.actualPageCount ?? totalPages);

  const minIntermediateFillRatio = input.thresholds?.minIntermediateFillRatio ?? 0.78;
  const minProseContinuationLines = input.thresholds?.minProseContinuationLines ?? 8;
  const strandedHeadingBottomBand = input.thresholds?.strandedHeadingBottomBand ?? 0.08;
  const marginTolerancePt = input.thresholds?.marginTolerancePt ?? 5.5;
  const gutterTolerancePt = input.thresholds?.gutterTolerancePt ?? 3.5;
  const looseJustifiedGapMultiplier = input.thresholds?.looseJustifiedGapMultiplier ?? 4.5;
  const looseJustifiedGapMinPt = input.thresholds?.looseJustifiedGapMinPt ?? 18;
  const looseJustifiedErrorGapMinPt = input.thresholds?.looseJustifiedErrorGapMinPt ?? 24;

  const dossiers = buildDossierSpans(probes);
  const violations: LayoutLintViolation[] = [];
  const ruleStats = new Map<string, { evaluated: number; skipped: number }>();
  const recordRule = (rule: string, outcome: 'evaluated' | 'skipped'): void => {
    const entry = ruleStats.get(rule) ?? { evaluated: 0, skipped: 0 };
    entry[outcome] += 1;
    ruleStats.set(rule, entry);
  };

  // Map page-level roles, columns, exhibits, and subheadings from probes
  const pageRoleMap = new Map<
    number,
    { role: PageLayoutRole; ownerId?: string | undefined; ownerName?: string | undefined; cols: 1 | 2 | 3 }
  >();
  const platesPages = new Set<number>();
  const exhibitPages = new Set<number>();
  const exhibitProbesByPage = new Map<number, LayoutProbeEntry[]>();
  const subheadingsByPage = new Map<number, LayoutProbeEntry[]>();
  const proseRegionStopsByPage = new Map<number, number[]>();
  const eventsOrStubStopsByPage = new Map<number, number[]>();
  const eventsEndYByDossierAndPage = new Map<string, number>();

  const quickFinderPages = new Set<number>();
  let quickFinderEndPage: number | null = null;

  for (const p of probes) {
    if (p.kind === 'exhibit') {
      exhibitPages.add(p.physPage);
      const exArr = exhibitProbesByPage.get(p.physPage) ?? [];
      exArr.push(p);
      exhibitProbesByPage.set(p.physPage, exArr);
    } else if (p.kind === 'subheading') {
      const arr = subheadingsByPage.get(p.physPage) ?? [];
      arr.push(p);
      subheadingsByPage.set(p.physPage, arr);
    } else if (p.kind === 'dossier-events-end' && p.id) {
      eventsEndYByDossierAndPage.set(`${p.id}:${p.physPage}`, p.yPt);
    } else if (
      p.kind === 'dossier-cont-prose-end' ||
      p.kind === 'dossier-events-start' ||
      p.kind === 'dossier-stub-start'
    ) {
      const arr = proseRegionStopsByPage.get(p.physPage) ?? [];
      arr.push(p.yPt);
      proseRegionStopsByPage.set(p.physPage, arr);
      if (p.kind === 'dossier-events-start' || p.kind === 'dossier-stub-start') {
        const evArr = eventsOrStubStopsByPage.get(p.physPage) ?? [];
        evArr.push(p.yPt);
        eventsOrStubStopsByPage.set(p.physPage, evArr);
      }
    } else if (p.kind === 'page-section') {
      const sec = p.section ?? '';
      if (sec === 'plates') {
        platesPages.add(p.physPage);
        pageRoleMap.set(p.physPage, { role: 'plates', ownerId: p.id, cols: 1 });
      } else if (sec === 'chapter-opener') {
        pageRoleMap.set(p.physPage, { role: 'chapter-opener', ownerId: p.id, cols: 1 });
      } else if (sec === 'quick-finder') {
        quickFinderPages.add(p.physPage);
        pageRoleMap.set(p.physPage, { role: 'quick-finder', ownerId: p.id, cols: 1 });
      } else if (sec === 'quick-finder-end') {
        quickFinderEndPage = Math.max(quickFinderEndPage ?? 0, p.physPage);
        quickFinderPages.add(p.physPage);
        if (!pageRoleMap.has(p.physPage)) {
          pageRoleMap.set(p.physPage, { role: 'quick-finder', ownerId: p.id, cols: 1 });
        }
      } else if (sec === 'living-spread') {
        pageRoleMap.set(p.physPage, { role: 'living-spread', ownerId: p.id, cols: 2 });
      } else if (sec === 'atlas') {
        pageRoleMap.set(p.physPage, { role: 'atlas', cols: 1 });
      } else if (sec === 'copyright') {
        pageRoleMap.set(p.physPage, { role: 'copyright', cols: 1 });
      } else if (sec === 'colophon') {
        pageRoleMap.set(p.physPage, { role: 'colophon', cols: 1 });
      } else if (sec === 'ledger-pad') {
        pageRoleMap.set(p.physPage, { role: 'ledger-pad', cols: 1 });
      } else if (sec === 'verso-pad') {
        pageRoleMap.set(p.physPage, { role: 'blank-verso', cols: 1 });
      } else if (sec === 'gazetteer' || sec === 'endnotes' || sec === 'index' || sec === 'living-ledger') {
        const isInter = p.pageIdx !== undefined && p.totalPages !== undefined && p.pageIdx < p.totalPages - 1;
        const role: PageLayoutRole =
          sec === 'gazetteer'
            ? isInter
              ? 'gazetteer-intermediate'
              : 'gazetteer-final'
            : sec === 'endnotes'
              ? isInter
                ? 'endnotes-intermediate'
                : 'endnotes-final'
              : isInter
                ? 'index-intermediate'
                : 'index-final';
        const cols: 1 | 2 | 3 = p.cols === 3 ? 3 : p.cols === 2 ? 2 : 1;
        pageRoleMap.set(p.physPage, { role, cols });
      }
    }
  }

  // Assign dossier roles and detect OPENER_SPILL
  const eventsPages = new Set<number>();
  const stubPages = new Set<number>();
  for (const d of dossiers) {
    recordRule('OPENER_SPILL', 'evaluated');
    pageRoleMap.set(d.openerStartPage, {
      role: 'dossier-opener',
      ownerId: d.id,
      ownerName: d.name,
      cols: 2,
    });
    if (d.openerSpilled) {
      const railSpilled = d.openerRailEndPage > d.openerStartPage;
      const mainSpilled = d.openerMainEndPage > d.openerStartPage;
      const which = railSpilled && mainSpilled ? 'rail+main' : railSpilled ? 'rail' : 'main';
      violations.push({
        code: 'OPENER_SPILL',
        severity: 'error',
        physicalPage: d.openerEndPage,
        ownerId: d.id,
        ownerName: d.name,
        message: `Dossier "${d.name}" opener spilled from page ${d.openerStartPage} to page ${d.openerEndPage} (${which}).`,
        measured: {
          openerStartPage: d.openerStartPage,
          openerEndPage: d.openerEndPage,
          spilledColumn: which,
        },
      });
      for (let sp = d.openerStartPage + 1; sp <= d.openerEndPage; sp += 1) {
        if (!pageRoleMap.has(sp)) {
          pageRoleMap.set(sp, {
            role: 'dossier-opener-spill',
            ownerId: d.id,
            ownerName: d.name,
            cols: 2,
          });
        }
      }
    }

    if (d.eventsStartPage !== null && d.eventsEndPage !== null) {
      for (let ep = d.eventsStartPage; ep <= d.eventsEndPage; ep += 1) {
        eventsPages.add(ep);
      }
    }
    if (d.stubStartPage !== null && d.stubEndPage !== null) {
      for (let sp = d.stubStartPage; sp <= d.stubEndPage; sp += 1) {
        stubPages.add(sp);
      }
    }

    const contPageSet = new Set<number>();
    const addRange = (a: number | null, b: number | null): void => {
      if (a === null || b === null) return;
      for (let p = a; p <= b; p += 1) {
        if (p > d.openerEndPage && !platesPages.has(p)) {
          contPageSet.add(p);
        }
      }
    };
    addRange(d.proseStartPage, d.proseEndPage);
    addRange(d.eventsStartPage, d.eventsEndPage);
    addRange(d.stubStartPage, d.stubEndPage);

    const contPages = [...contPageSet].sort((a, b) => a - b);
    const lastContPage = contPages[contPages.length - 1] ?? null;

    for (const cp of contPages) {
      const hasProse =
        d.proseStartPage !== null &&
        d.proseEndPage !== null &&
        cp >= d.proseStartPage &&
        cp <= d.proseEndPage;
      const isLast = cp === lastContPage;
      const role: PageLayoutRole = hasProse
        ? isLast
          ? 'dossier-continuation-final'
          : 'dossier-continuation-intermediate'
        : isLast
          ? 'dossier-events-final'
          : 'dossier-events-intermediate';
      pageRoleMap.set(cp, {
        role,
        ownerId: d.id,
        ownerName: d.name,
        cols: hasProse ? d.continuationCols : 1,
      });
    }
  }

  if (quickFinderPages.size > 0) {
    const qfStart = Math.min(...quickFinderPages);
    const qfEnd = Math.max(...quickFinderPages, quickFinderEndPage ?? qfStart);
    for (let qp = qfStart; qp <= qfEnd; qp += 1) {
      quickFinderPages.add(qp);
      if (!pageRoleMap.has(qp)) {
        pageRoleMap.set(qp, { role: 'quick-finder', ownerId: 'sec-quick-finder', cols: 1 });
      }
    }
  }

  // First non-frontmatter page boundary
  const firstBodyPage = Math.min(...[...pageRoleMap.keys(), totalPages + 1]);

  // Also infer continuation pages inside multi-page back-matter sections (gazetteer/endnotes/index)
  // if Typst native flow overflows a section across multiple pages without per-page probes.
  const sortedSectionStarts = probes
    .filter(
      (p) =>
        p.kind === 'page-section' &&
        (p.section === 'gazetteer' ||
          p.section === 'endnotes' ||
          p.section === 'index' ||
          p.section === 'living-ledger')
    )
    .sort((a, b) => a.physPage - b.physPage);
  for (let i = 0; i < sortedSectionStarts.length; i += 1) {
    const cur = sortedSectionStarts[i];
    if (!cur?.section) continue;
    const nextStart =
      probes
        .filter(
          (p) => p.physPage > cur.physPage && (p.kind === 'page-section' || p.kind === 'dossier-opener-start')
        )
        .map((p) => p.physPage)
        .sort((a, b) => a - b)[0] ?? totalPages + 1;
    const spanEnd = nextStart - 1;
    if (spanEnd > cur.physPage) {
      const cols: 1 | 2 | 3 = cur.cols === 3 ? 3 : cur.cols === 2 ? 2 : 1;
      for (let sp = cur.physPage; sp <= spanEnd; sp += 1) {
        const isInter = sp < spanEnd;
        const role: PageLayoutRole =
          cur.section === 'gazetteer'
            ? isInter
              ? 'gazetteer-intermediate'
              : 'gazetteer-final'
            : cur.section === 'endnotes'
              ? isInter
                ? 'endnotes-intermediate'
                : 'endnotes-final'
              : isInter
                ? 'index-intermediate'
                : 'index-final';
        pageRoleMap.set(sp, { role, cols });
      }
    }
  }

  const contentTopPt = layout.topMarginIn * 72;
  const contentBottomPt = (layout.pageHeightIn - layout.bottomMarginIn) * 72;
  const contentHeightPt = Math.max(1, contentBottomPt - contentTopPt);

  const pageMetrics: PageLayoutMetrics[] = [];
  const intermediateFillRatios: number[] = [];
  interface ProseColumnRecord {
    readonly physicalPage: number;
    readonly role: PageLayoutRole;
    readonly ownerId?: string | undefined;
    readonly ownerName?: string | undefined;
    readonly columnIndex: number;
    readonly bounds: ColumnBounds;
    readonly lines: readonly BboxLine[];
    readonly allColLines: readonly BboxLine[];
    readonly pageSubheads: readonly LayoutProbeEntry[];
    readonly proseRegionBottomY: number;
  }
  const proseColumnsByPage = new Map<number, ProseColumnRecord[]>();
  const globalBodyWordGaps: number[] = [];

  for (const page of bboxPages) {
    const pNum = page.physicalPage;
    const isRecto = pNum % 2 === 1;
    const contentLeftPt = (isRecto ? layout.innerMarginIn : layout.outerMarginIn) * 72;
    const contentRightPt =
      (layout.pageWidthIn - (isRecto ? layout.outerMarginIn : layout.innerMarginIn)) * 72;
    const contentWidthPt = Math.max(1, contentRightPt - contentLeftPt);

    const assigned = pageRoleMap.get(pNum);
    let role: PageLayoutRole = assigned?.role ?? (pNum < firstBodyPage ? 'front-matter' : 'other');
    if (page.lines.length === 0 && role !== 'ledger-pad') {
      role = 'blank-verso';
    }
    const ownerId = assigned?.ownerId;
    const ownerName = assigned?.ownerName;
    const columnCount: 1 | 2 | 3 = assigned?.cols ?? 1;

    const headerLines = page.lines.filter((ln) => ln.yMax <= contentTopPt - 2);
    const footerLines = page.lines.filter((ln) => ln.yMin >= contentBottomPt + 2);
    const bodyLines = page.lines.filter((ln) => ln.yMax > contentTopPt - 2 && ln.yMin < contentBottomPt + 2);

    const inkMinY = bodyLines.length > 0 ? Math.min(...bodyLines.map((l) => l.yMin)) : null;
    const inkMaxY = bodyLines.length > 0 ? Math.max(...bodyLines.map((l) => l.yMax)) : null;
    const verticalFillRatio =
      inkMaxY !== null ? round4(Math.max(0, Math.min(1.25, (inkMaxY - contentTopPt) / contentHeightPt))) : 0;
    const bottomWhitespaceRatio = round4(Math.max(0, 1 - Math.min(1, verticalFillRatio)));

    // Column breakdown
    const nonBannerBodyLines = bodyLines.filter((ln) => !isBannerLikeLine(ln, contentTopPt, contentWidthPt));
    const colLineCounts: number[] = [];
    const colBottomYs: number[] = [];
    let columnBalanceRatio: number | null = null;

    if (columnCount === 2 && role !== 'dossier-opener' && role !== 'dossier-opener-spill') {
      const midX = (contentLeftPt + contentRightPt) / 2;
      const leftCol = nonBannerBodyLines.filter((ln) => ln.xMax <= midX + 8);
      const rightCol = nonBannerBodyLines.filter((ln) => ln.xMin >= midX - 8);
      const leftTop = leftCol.length > 0 ? Math.min(...leftCol.map((l) => l.yMin)) : contentTopPt;
      const rightTop = rightCol.length > 0 ? Math.min(...rightCol.map((l) => l.yMin)) : contentTopPt;
      const leftBot = leftCol.length > 0 ? Math.max(...leftCol.map((l) => l.yMax)) : leftTop;
      const rightBot = rightCol.length > 0 ? Math.max(...rightCol.map((l) => l.yMax)) : rightTop;
      colLineCounts.push(leftCol.length, rightCol.length);
      colBottomYs.push(round4(leftBot), round4(rightBot));
      const lSpan = Math.max(0, leftBot - leftTop);
      const rSpan = Math.max(0, rightBot - rightTop);
      const maxSpan = Math.max(lSpan, rSpan);
      columnBalanceRatio = maxSpan > 12 ? round4(Math.min(lSpan, rSpan) / maxSpan) : null;
    } else if (columnCount === 3) {
      const colW = contentWidthPt / 3;
      const spans: number[] = [];
      for (let c = 0; c < 3; c += 1) {
        const cLeft = contentLeftPt + c * colW;
        const cRight = cLeft + colW;
        const cLines = nonBannerBodyLines.filter(
          (ln) => (ln.xMin + ln.xMax) / 2 >= cLeft && (ln.xMin + ln.xMax) / 2 <= cRight
        );
        colLineCounts.push(cLines.length);
        const top = cLines.length > 0 ? Math.min(...cLines.map((l) => l.yMin)) : contentTopPt;
        const bot = cLines.length > 0 ? Math.max(...cLines.map((l) => l.yMax)) : top;
        colBottomYs.push(round4(bot));
        spans.push(Math.max(0, bot - top));
      }
      const maxSpan = Math.max(...spans, 0);
      columnBalanceRatio = maxSpan > 12 ? round4(Math.min(...spans) / maxSpan) : null;
    } else {
      colLineCounts.push(nonBannerBodyLines.length);
      colBottomYs.push(inkMaxY !== null ? round4(inkMaxY) : 0);
    }

    // 1. Margin bleed check (strict on dossier, copyright, colophon & back-matter text pages; exempt SVG-heavy / graphic pages)
    let marginBleedCount = 0;
    const checkMargins =
      role !== 'front-matter' &&
      role !== 'atlas' &&
      role !== 'plates' &&
      role !== 'blank-verso' &&
      role !== 'chapter-opener';
    if (checkMargins) {
      recordRule('MARGIN_BLEED', 'evaluated');
      for (const ln of bodyLines) {
        for (const w of ln.words) {
          if (
            w.xMin < contentLeftPt - marginTolerancePt ||
            w.xMax > contentRightPt + marginTolerancePt ||
            w.yMin < contentTopPt - marginTolerancePt ||
            w.yMax > contentBottomPt + marginTolerancePt
          ) {
            marginBleedCount += 1;
          }
        }
      }
      if (marginBleedCount > 0) {
        violations.push({
          code: 'MARGIN_BLEED',
          severity: 'error',
          physicalPage: pNum,
          ownerId,
          ownerName,
          message: `Page ${pNum} (${role}) has ${marginBleedCount} word(s) extending outside live content margins.`,
          measured: {
            marginBleedCount,
            contentLeftPt: round4(contentLeftPt),
            contentRightPt: round4(contentRightPt),
            contentTopPt: round4(contentTopPt),
            contentBottomPt: round4(contentBottomPt),
          },
        });
      }
    } else {
      recordRule('MARGIN_BLEED', 'skipped');
    }

    // 1b. Center column gutter bleed check (Column-1 prose words extending into/past center 0.32in gutter)
    const pageProseStopsForPage = proseRegionStopsByPage.get(pNum) ?? [];
    const proseRegionStopsAboveBottom = pageProseStopsForPage.filter((y) => y > contentTopPt + 2);
    const pageProseBottomY =
      proseRegionStopsAboveBottom.length > 0
        ? Math.min(...proseRegionStopsAboveBottom) - 4
        : contentBottomPt + 2;
    const isTwoColProseCont =
      columnCount === 2 &&
      (role === 'dossier-continuation-intermediate' || role === 'dossier-continuation-final');
    if (isTwoColProseCont) {
      recordRule('GUTTER_BLEED', 'evaluated');
      const midX = (contentLeftPt + contentRightPt) / 2;
      const halfGutterPt = 0.16 * 72; // 0.32in / 2 = 11.52pt
      const col1RightEdge = midX - halfGutterPt;
      let gutterBleedCount = 0;
      let worstWord = '';
      let worstXMax = 0;
      for (const ln of nonBannerBodyLines) {
        if (ln.yMin >= pageProseBottomY) continue;
        if (isTableOrLedgerStartLine(ln.text)) break;
        for (const w of ln.words) {
          if (w.xMin < col1RightEdge + 1.5 && w.xMax > col1RightEdge + gutterTolerancePt) {
            gutterBleedCount += 1;
            if (w.xMax > worstXMax) {
              worstXMax = w.xMax;
              worstWord = w.text;
            }
          }
        }
      }
      if (gutterBleedCount > 0) {
        violations.push({
          code: 'GUTTER_BLEED',
          severity: 'error',
          physicalPage: pNum,
          ownerId,
          ownerName,
          message: `Page ${pNum} (${role}${ownerName ? ` · ${ownerName}` : ''}) has ${gutterBleedCount} Column-1 word(s) extending into the center gutter (worst "${worstWord}" xMax=${round4(worstXMax)}pt > col1Right=${round4(col1RightEdge)}pt).`,
          measured: {
            gutterBleedCount,
            worstWord,
            worstXMaxPt: round4(worstXMax),
            col1RightEdgePt: round4(col1RightEdge),
          },
        });
      }
    } else {
      recordRule('GUTTER_BLEED', 'skipped');
    }

    // Collect column-local prose segments for paragraph optimization rules (HYPHEN_LADDER, LOOSE_JUSTIFIED_LINE, COLUMN_WIDOW_LINE)
    if (
      role === 'dossier-opener' ||
      role === 'dossier-continuation-intermediate' ||
      role === 'dossier-continuation-final'
    ) {
      const pageSubheadsForProse = subheadingsByPage.get(pNum) ?? [];
      let proseCols: ColumnBounds[] = [];
      if (role === 'dossier-opener') {
        const railSplitX = contentLeftPt + (layout.railWidthIn + layout.railGapIn / 2) * 72;
        const mainLeft = contentLeftPt + (layout.railWidthIn + layout.railGapIn) * 72;
        proseCols = [{ left: Math.max(railSplitX, mainLeft - 2), right: contentRightPt }];
      } else if (columnCount === 2) {
        const midX = (contentLeftPt + contentRightPt) / 2;
        const halfGutterPt = 0.16 * 72;
        proseCols = [
          { left: contentLeftPt, right: midX - halfGutterPt },
          { left: midX + halfGutterPt, right: contentRightPt },
        ];
      } else {
        proseCols = [{ left: contentLeftPt, right: contentRightPt }];
      }

      const candidateLines =
        role === 'dossier-opener'
          ? nonBannerBodyLines.filter((ln) => ln.xMin >= (proseCols[0]?.left ?? contentLeftPt) - 6)
          : nonBannerBodyLines.filter((ln) => ln.yMin < pageProseBottomY);
      const splitCols = splitLinesIntoColumnSegments(candidateLines, proseCols);
      const colRecs: ProseColumnRecord[] = [];
      for (let ci = 0; ci < proseCols.length; ci += 1) {
        const bounds = proseCols[ci];
        const allColLines = splitCols[ci] ?? [];
        if (!bounds) continue;
        const proseLines = filterProseLinesBeforeTables(
          allColLines,
          pageSubheadsForProse,
          bounds,
          role === 'dossier-opener' ? contentBottomPt + 2 : pageProseBottomY
        );
        colRecs.push({
          physicalPage: pNum,
          role,
          ownerId,
          ownerName,
          columnIndex: ci,
          bounds,
          lines: proseLines,
          allColLines,
          pageSubheads: pageSubheadsForProse,
          proseRegionBottomY: role === 'dossier-opener' ? contentBottomPt + 2 : pageProseBottomY,
        });
        for (const ln of proseLines) {
          for (let wi = 0; wi < ln.words.length - 1; wi += 1) {
            const curW = ln.words[wi];
            const nextW = ln.words[wi + 1];
            if (!curW || !nextW) continue;
            if (isSuperscriptCitationWord(curW) || isSuperscriptCitationWord(nextW)) continue;
            const g = nextW.xMin - curW.xMax;
            if (g > 0.5 && g < 12) {
              globalBodyWordGaps.push(g);
            }
          }
        }
      }
      proseColumnsByPage.set(pNum, colRecs);
    }

    // 2. BBox overlap check (header/footer collisions, opener rail/main crossing, 2-col gutter crossing, same-col vertical overlap)
    let bboxOverlapCount = 0;
    if (checkMargins) {
      const headerMaxY = headerLines.length > 0 ? Math.max(...headerLines.map((l) => l.yMax)) : -1;
      const footerMinY = footerLines.length > 0 ? Math.min(...footerLines.map((l) => l.yMin)) : 99_999;
      for (const ln of bodyLines) {
        if (headerMaxY > 0 && ln.yMin < headerMaxY - 1.0) {
          bboxOverlapCount += 1;
        }
        if (footerMinY < 99_000 && ln.yMax > footerMinY + 1.0) {
          bboxOverlapCount += 1;
        }
      }

      if (role === 'dossier-opener') {
        const railSplitX = contentLeftPt + (layout.railWidthIn + layout.railGapIn / 2) * 72;
        for (const ln of bodyLines) {
          for (const w of ln.words) {
            if (w.xMin < railSplitX - 5 && w.xMax > railSplitX + 5) {
              bboxOverlapCount += 1;
            }
          }
        }
      }

      if (
        columnCount === 2 &&
        (role === 'dossier-continuation-intermediate' || role === 'dossier-continuation-final') &&
        !eventsPages.has(pNum) &&
        !stubPages.has(pNum)
      ) {
        const midX = (contentLeftPt + contentRightPt) / 2;
        for (const ln of nonBannerBodyLines) {
          if (ln.yMin >= pageProseBottomY) continue;
          for (const w of ln.words) {
            if (w.xMin < midX - 6 && w.xMax > midX + 6) {
              bboxOverlapCount += 1;
            }
          }
        }
      }

      // Same-column severe line overlap (ignoring dropcap boxes > 18pt tall and superscript citation runs)
      const regularLines = nonBannerBodyLines.filter((ln) => {
        const h = ln.yMax - ln.yMin;
        if (h < 8.5 || h > 18.0) return false;
        // Ignore pure citation-number superscript lines split off by Poppler
        if (/^[\d,–—.\-\s]+$/.test(ln.text.trim())) return false;
        return true;
      });
      for (let i = 0; i < regularLines.length; i += 1) {
        const a = regularLines[i];
        if (!a) continue;
        for (let j = i + 1; j < regularLines.length; j += 1) {
          const b = regularLines[j];
          if (!b) continue;
          const xOverlap = Math.min(a.xMax, b.xMax) - Math.max(a.xMin, b.xMin);
          if (xOverlap <= 4) continue;
          const yOverlap = Math.min(a.yMax, b.yMax) - Math.max(a.yMin, b.yMin);
          const minH = Math.min(a.yMax - a.yMin, b.yMax - b.yMin);
          if (minH > 0 && yOverlap > minH * 0.55) {
            bboxOverlapCount += 1;
          }
        }
      }

      if (bboxOverlapCount > 0) {
        violations.push({
          code: 'BBOX_OVERLAP',
          severity: 'error',
          physicalPage: pNum,
          ownerId,
          ownerName,
          message: `Page ${pNum} (${role}) has ${bboxOverlapCount} bounding-box overlap(s) or collision(s).`,
          measured: { bboxOverlapCount },
        });
      }
    }

    // 3. Stranded & orphaned Column-1 subheading check
    let strandedHeadingCount = 0;
    const pageSubheads = subheadingsByPage.get(pNum) ?? [];
    const pageProseStops = proseRegionStopsByPage.get(pNum) ?? [];
    const bottomThresholdY = contentTopPt + contentHeightPt * (1 - strandedHeadingBottomBand);
    for (const sh of pageSubheads) {
      const midX = (contentLeftPt + contentRightPt) / 2;
      const isTwoCol = columnCount === 2 && role !== 'dossier-opener' && role !== 'dossier-opener-spill';
      const inLeftCol = sh.xPt < midX;
      const stopCandidates = pageProseStops.filter((y) => y > sh.yPt + 2);
      const proseRegionBottomY =
        stopCandidates.length > 0 ? Math.min(...stopCandidates) - 4 : contentBottomPt + 2;
      const normHeading = (sh.text ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
      const followingLines = nonBannerBodyLines.filter((ln) => {
        if (ln.yMin < sh.yPt - 4 || ln.yMin >= proseRegionBottomY) return false;
        if (isTwoCol && (inLeftCol ? ln.xMax > midX + 10 : ln.xMin < midX - 10)) return false;
        if (ln.yMin <= sh.yPt + 4) return false;
        if (ln.yMin <= sh.yPt + 36 && normHeading.length >= 4) {
          const lnNorm = ln.text.replace(/[^a-z0-9]/gi, '').toLowerCase();
          if (lnNorm.length > 0 && normHeading.includes(lnNorm)) {
            return false;
          }
        }
        return true;
      });
      if (followingLines.length === 0) {
        const rightColProseLines = isTwoCol
          ? nonBannerBodyLines.filter((ln) => ln.xMin >= midX - 10 && ln.yMin < proseRegionBottomY)
          : [];
        if (isTwoCol && inLeftCol && rightColProseLines.length > 0) {
          strandedHeadingCount += 1;
          violations.push({
            code: 'ORPHANED_COLUMN_HEADING',
            severity: 'error',
            physicalPage: pNum,
            ownerId,
            ownerName,
            message: `Page ${pNum} has an orphaned subheading "${sh.text ?? ''}" in Column 1 with zero body lines below it while Column 2 has ${rightColProseLines.length} prose line(s).`,
            measured: {
              headingYPt: round4(sh.yPt),
              column: 1,
              col2ProseLines: rightColProseLines.length,
            },
          });
        } else if (sh.yPt >= bottomThresholdY) {
          strandedHeadingCount += 1;
          violations.push({
            code: 'STRANDED_HEADING',
            severity: 'error',
            physicalPage: pNum,
            ownerId,
            ownerName,
            message: `Page ${pNum} has a stranded heading "${sh.text ?? ''}" in the bottom ${Math.round(strandedHeadingBottomBand * 100)}% of the column with zero following body lines.`,
            measured: {
              headingYPt: round4(sh.yPt),
              bottomThresholdY: round4(bottomThresholdY),
            },
          });
        }
      }
    }

    // 3b. Title-page leading punctuation & vertical line collision checks (Half-Title p. 1 & Title Page p. 3)
    if (role === 'front-matter' && pNum <= 3) {
      const displayTitleLines = [...bodyLines]
        .filter((ln) => ln.yMax - ln.yMin >= 14)
        .sort((a, b) => a.yMin - b.yMin);
      for (const ln of bodyLines) {
        const trimmed = ln.text.trim();
        if (/^[—–\-·]\s*\S/.test(trimmed)) {
          violations.push({
            code: 'TITLE_LEADING_PUNCTUATION',
            severity: 'error',
            physicalPage: pNum,
            message: `Front-matter title page ${pNum} has a line starting with leading punctuation: "${trimmed.slice(0, 64)}".`,
            measured: {
              yMin: round4(ln.yMin),
              lineHeightPt: round4(ln.yMax - ln.yMin),
              text: trimmed.slice(0, 64),
            },
          });
        }
      }
      const titleBlockLines = [...bodyLines]
        .filter((ln) => ln.yMax - ln.yMin >= 10)
        .sort((a, b) => a.yMin - b.yMin);
      for (let ti = 0; ti < titleBlockLines.length - 1; ti += 1) {
        const prev = titleBlockLines[ti];
        const next = titleBlockLines[ti + 1];
        if (!prev || !next) continue;
        // Check pairs anchored by a display title line (>= 14pt tall) whose x-ranges overlap horizontally
        if (prev.yMax - prev.yMin < 14 && next.yMax - next.yMin < 14) continue;
        const xOverlap = Math.min(prev.xMax, next.xMax) - Math.max(prev.xMin, next.xMin);
        if (xOverlap <= 0) continue;
        if (next.yMin <= prev.yMax) {
          violations.push({
            code: 'TITLE_LINE_COLLISION',
            severity: 'error',
            physicalPage: pNum,
            message: `Front-matter title page ${pNum} has vertically colliding title lines ("${prev.text.trim().slice(0, 40)}" and "${next.text.trim().slice(0, 40)}", overlap ${round4(prev.yMax - next.yMin)}pt).`,
            measured: {
              overlapPt: round4(prev.yMax - next.yMin),
              prevYMax: round4(prev.yMax),
              nextYMin: round4(next.yMin),
              displayTitleLineCount: displayTitleLines.length,
            },
          });
        }
      }
    }

    // 3c. 2-column continuation severe column imbalance check (active on ALL 2-column continuations, including exhibit pages)
    if (
      columnCount === 2 &&
      (role === 'dossier-continuation-final' || role === 'dossier-continuation-intermediate')
    ) {
      recordRule('COLUMN_IMBALANCE', 'evaluated');
      const midX = (contentLeftPt + contentRightPt) / 2;
      const evStops = (eventsOrStubStopsByPage.get(pNum) ?? []).filter((y) => y > contentTopPt + 2);
      const eventsHeadingStops = nonBannerBodyLines
        .filter(
          (ln) => ln.yMin > contentTopPt + 2 && /^CHRONOLOGICAL\s+LIFE\s+EVENTS\b/i.test(ln.text.trim())
        )
        .map((ln) => ln.yMin);
      const rawPageExhibits = exhibitProbesByPage.get(pNum) ?? [];
      const fullWidthExhibitStops = rawPageExhibits
        .filter((ex) => ex.variant === 'full-width' && ex.yPt > contentTopPt + 2)
        .map((ex) => ex.yPt);
      const regionBottomCandidates = [...evStops, ...eventsHeadingStops, ...fullWidthExhibitStops];
      const exhibitRegionBottomY =
        regionBottomCandidates.length > 0 ? Math.min(...regionBottomCandidates) - 4 : contentBottomPt + 6;
      const proseStops = pageProseStops.filter((y) => y > contentTopPt + 2);
      const proseRegionBottomY =
        regionBottomCandidates.length > 0
          ? Math.min(...regionBottomCandidates) - 4
          : proseStops.length > 0
            ? Math.max(...proseStops) + 2
            : contentBottomPt + 2;
      const proseLines = nonBannerBodyLines.filter((ln) => ln.yMin < proseRegionBottomY);
      const leftProse = proseLines.filter((ln) => ln.xMax <= midX + 8);
      const rightProse = proseLines.filter((ln) => ln.xMin >= midX - 8);
      const pageExhibits = rawPageExhibits.filter(
        (ex) => ex.variant !== 'full-width' && ex.yPt >= contentTopPt - 12 && ex.yPt < exhibitRegionBottomY
      );
      const leftExhibits = pageExhibits.filter((ex) => ex.xPt < midX);
      const rightExhibits = pageExhibits.filter((ex) => ex.xPt >= midX);

      const measureColumnSpan = (
        colLines: readonly BboxLine[],
        colExhibits: readonly LayoutProbeEntry[]
      ): number => {
        if (colLines.length === 0 && colExhibits.length === 0) return 0;
        const mins: number[] = colLines.map((l) => l.yMin);
        const maxs: number[] = colLines.map((l) => l.yMax);
        for (const ex of colExhibits) {
          mins.push(ex.yPt);
          const hasLineBelow = colLines.some((l) => l.yMax >= ex.yPt + 24);
          if (!hasLineBelow) {
            maxs.push(Math.min(proseRegionBottomY, ex.yPt + 120));
          }
        }
        if (mins.length === 0 || maxs.length === 0) return 0;
        return Math.max(0, Math.max(...maxs) - Math.min(...mins));
      };

      const leftSpan = measureColumnSpan(leftProse, leftExhibits);
      const rightSpan = measureColumnSpan(rightProse, rightExhibits);
      const maxSpan = Math.max(leftSpan, rightSpan);
      const minSpan = Math.min(leftSpan, rightSpan);
      const tallerLines = leftSpan >= rightSpan ? leftProse.length : rightProse.length;
      const tallerHasExhibit = leftSpan >= rightSpan ? leftExhibits.length > 0 : rightExhibits.length > 0;
      const ownerSpan = ownerId ? dossiers.find((d) => d.id === ownerId) : undefined;
      const isSinglePageCont =
        !ownerSpan ||
        ownerSpan.proseStartPage === null ||
        ownerSpan.proseEndPage === null ||
        ownerSpan.proseStartPage === ownerSpan.proseEndPage;
      const isFinalProsePage =
        !ownerSpan || ownerSpan.proseEndPage === null || pNum === ownerSpan.proseEndPage;
      const nextPageBbox = bboxPages.find((bp) => bp.physicalPage === pNum + 1);
      const nextPageBodyLines = nextPageBbox
        ? nextPageBbox.lines.filter((ln) => ln.yMax > contentTopPt - 2 && ln.yMin < contentBottomPt + 2)
        : [];
      const nextPageFillRatio =
        nextPageBodyLines.length > 0
          ? (Math.max(...nextPageBodyLines.map((l) => l.yMax)) - contentTopPt) / contentHeightPt
          : 0;
      const spillsSparseEventsNext =
        role === 'dossier-continuation-intermediate' && eventsPages.has(pNum + 1) && nextPageFillRatio < 0.35;
      const hasFullWidthStopBelow = regionBottomCandidates.length > 0;
      const isEmptyRightColAboveFullWidth =
        hasFullWidthStopBelow &&
        rightSpan === 0 &&
        leftSpan >= 70 &&
        (leftProse.length >= 6 || leftExhibits.length > 0);
      const isBrokenSplit =
        isEmptyRightColAboveFullWidth ||
        leftSpan < rightSpan * 0.3 ||
        (!isFinalProsePage && minSpan < maxSpan * 0.5) ||
        ((isSinglePageCont || exhibitPages.has(pNum) || hasFullWidthStopBelow) &&
          rightSpan < leftSpan * 0.3) ||
        (exhibitPages.has(pNum) &&
          (isSinglePageCont || !isFinalProsePage || spillsSparseEventsNext) &&
          leftSpan >= contentHeightPt * 0.8 &&
          rightSpan < leftSpan * 0.48);
      if (
        (isEmptyRightColAboveFullWidth || (maxSpan >= 100 && (tallerLines >= 8 || tallerHasExhibit))) &&
        isBrokenSplit
      ) {
        violations.push({
          code: 'COLUMN_IMBALANCE',
          severity: 'error',
          physicalPage: pNum,
          ownerId,
          ownerName,
          message: `Page ${pNum}${ownerName ? ` (${ownerName})` : ''} has severe 2-column imbalance (${round4((minSpan / maxSpan) * 100)}% shorter/taller ratio; left=${leftProse.length} lines/${leftExhibits.length} exhibits, right=${rightProse.length} lines/${rightExhibits.length} exhibits).`,
          measured: {
            leftSpanPt: round4(leftSpan),
            rightSpanPt: round4(rightSpan),
            balanceRatio: round4(minSpan / maxSpan),
            leftLines: leftProse.length,
            rightLines: rightProse.length,
            leftExhibits: leftExhibits.length,
            rightExhibits: rightExhibits.length,
          },
        });
      }
    }

    // 3d. Multi-column back-matter column balance guard (index-final + ALL intermediate multi-col back-matter pages)
    if (
      columnCount >= 2 &&
      (role === 'index-final' ||
        role === 'index-intermediate' ||
        role === 'gazetteer-intermediate' ||
        role === 'endnotes-intermediate')
    ) {
      recordRule('COLUMN_IMBALANCE', 'evaluated');
      const backMatterLines = nonBannerBodyLines.filter((ln) => {
        if (ln.xMax - ln.xMin > contentWidthPt * 0.65) return false;
        const txt = ln.text.trim();
        if (!txt || /^[A-Z]$/.test(txt)) return false;
        if (
          /^(?:SURNAME\s*&\s*PLACE\s+INDEX|INDEX\s+OF\s+(?:PERSONAL\s+NAMES|HISTORIC\s+PLACES)|ENDNOTES\s+REFERENCE|HISTORICAL\s+PLACE\s+GAZETTEER|SOURCE\s+CITATIONS\s*&\s*PROVENANCE\s+ENDNOTES)/i.test(
            txt
          )
        ) {
          return false;
        }
        return true;
      });
      if (role === 'index-final') {
        const colSplitX =
          columnCount === 3 ? contentLeftPt + contentWidthPt / 3 : (contentLeftPt + contentRightPt) / 2;
        const col1Entries = backMatterLines.filter((ln) => ln.xMax <= colSplitX + 8);
        const col2Entries = backMatterLines.filter((ln) => ln.xMin >= colSplitX - 8);
        if (col1Entries.length >= 4 && col2Entries.length === 0) {
          violations.push({
            code: 'COLUMN_IMBALANCE',
            severity: 'error',
            physicalPage: pNum,
            message: `Index final page ${pNum} is unbalanced: Column 1 holds ${col1Entries.length} entry line(s) while Column 2 is completely empty.`,
            measured: {
              reason: 'index-final-empty-col2',
              col1Entries: col1Entries.length,
              col2Entries: col2Entries.length,
            },
          });
        }
      } else {
        const colW = contentWidthPt / columnCount;
        const colBuckets: BboxLine[][] = Array.from({ length: columnCount }, () => []);
        for (const ln of backMatterLines) {
          const cx = (ln.xMin + ln.xMax) / 2;
          const cIdx = Math.max(0, Math.min(columnCount - 1, Math.floor((cx - contentLeftPt) / colW)));
          colBuckets[cIdx]?.push(ln);
        }
        const colCounts = colBuckets.map((b) => b.length);
        const colSpans = colBuckets.map((b) =>
          b.length === 0
            ? 0
            : Math.max(0, Math.max(...b.map((l) => l.yMax)) - Math.min(...b.map((l) => l.yMin)))
        );
        const maxLines = Math.max(...colCounts, 0);
        const minLines = Math.min(...colCounts);
        const maxSpan = Math.max(...colSpans, 0);
        const minSpan = Math.min(...colSpans);
        const hasEmptyCol = minLines === 0 && maxLines >= 4;
        const hasSevereImbalance = maxSpan >= 100 && maxLines >= 8 && minSpan < maxSpan * 0.5;
        if (hasEmptyCol || hasSevereImbalance) {
          violations.push({
            code: 'COLUMN_IMBALANCE',
            severity: 'error',
            physicalPage: pNum,
            message: `Intermediate ${role} page ${pNum} has severe column imbalance (columns=${colCounts.join('/')}, balance=${maxSpan > 0 ? round4((minSpan / maxSpan) * 100) : 0}%).`,
            measured: {
              reason: `${role}-column-imbalance`,
              col1Entries: colCounts[0] ?? 0,
              col2Entries: colCounts[1] ?? 0,
              balanceRatio: maxSpan > 0 ? round4(minSpan / maxSpan) : 0,
            },
          });
        }
      }
    }

    // 3e. Raw internal archive/API jargon check on rendered captions & non-endnote text
    if (role === 'endnotes-intermediate' || role === 'endnotes-final') {
      recordRule('CAPTION_RAW_JARGON', 'skipped');
    } else if (bodyLines.length > 0) {
      recordRule('CAPTION_RAW_JARGON', 'evaluated');
      const jargonPatterns: ReadonlyArray<{ readonly label: string; readonly re: RegExp }> = [
        { label: 'ark:/', re: /\bark:\/\S*/i },
        { label: 'aineistoId', re: /\baineistoId\b/i },
        { label: 'fileId', re: /\bfileId\b/i },
        { label: 'byte-identical', re: /\bbyte-identical\b/i },
        { label: 'PID', re: /\bPIDs?\b/ },
        { label: 'staged as an unproven', re: /\bstaged as an unproven\b/i },
      ];
      for (const ln of bodyLines) {
        for (const pat of jargonPatterns) {
          const match = pat.re.exec(ln.text);
          if (match) {
            violations.push({
              code: 'CAPTION_RAW_JARGON',
              severity: 'error',
              physicalPage: pNum,
              ownerId,
              ownerName,
              message: `Page ${pNum}${ownerName ? ` (${ownerName})` : ''} contains raw internal archive/API jargon "${match[0]}" in rendered text.`,
              measured: {
                token: pat.label,
                matched: match[0].slice(0, 48),
                snippet: ln.text.trim().slice(0, 80),
              },
            });
            break;
          }
        }
      }
    }

    // 4. Empty "(continued)" page check
    const hasContinuedMarker =
      headerLines.some((l) => /\(continued\)/i.test(l.text)) ||
      bodyLines.some(
        (l) => isBannerLikeLine(l, contentTopPt, contentWidthPt) && /\(continued\)/i.test(l.text)
      );
    const isEmptyContinuedPage =
      hasContinuedMarker && nonBannerBodyLines.length === 0 && !exhibitPages.has(pNum);
    if (isEmptyContinuedPage) {
      violations.push({
        code: 'EMPTY_CONTINUED_PAGE',
        severity: 'error',
        physicalPage: pNum,
        ownerId,
        ownerName,
        message: `Page ${pNum} is an empty "(continued)" page with zero body lines.`,
        measured: { nonBannerBodyLines: 0 },
      });
    }

    // 5. Sparse intermediate continuation page check
    if (isIntermediateRole(role)) {
      recordRule('SPARSE_INTERMEDIATE_PAGE', 'evaluated');
      intermediateFillRatios.push(verticalFillRatio);
      const captionExhibitCount = nonBannerBodyLines.filter((ln) =>
        FIGURE_CAPTION_LINE_RE.test(ln.text.trim())
      ).length;
      const probeExhibitCount = exhibitProbesByPage.get(pNum)?.length ?? 0;
      const isExhibitPackedTwoColContinuation =
        role === 'dossier-continuation-intermediate' &&
        columnCount === 2 &&
        colLineCounts.every((count) => count > 0) &&
        Math.max(captionExhibitCount, probeExhibitCount) >= 2;
      const effectiveMinIntermediateFillRatio = isExhibitPackedTwoColContinuation
        ? Math.min(minIntermediateFillRatio, EXHIBIT_PACKED_INTERMEDIATE_FILL_RATIO)
        : minIntermediateFillRatio;
      if (verticalFillRatio < effectiveMinIntermediateFillRatio) {
        violations.push({
          code: 'SPARSE_INTERMEDIATE_PAGE',
          severity: 'error',
          physicalPage: pNum,
          ownerId,
          ownerName,
          message: `Intermediate page ${pNum} (${role}${ownerName ? ` · ${ownerName}` : ''}) has vertical fill ${(verticalFillRatio * 100).toFixed(1)}% (< ${Math.round(effectiveMinIntermediateFillRatio * 100)}%, bottom whitespace ${(bottomWhitespaceRatio * 100).toFixed(1)}%).`,
          measured: {
            verticalFillRatio,
            minFillRatio: effectiveMinIntermediateFillRatio,
            bottomWhitespacePct: round4(bottomWhitespaceRatio * 100),
            inkMaxY: inkMaxY !== null ? round4(inkMaxY) : 0,
            contentBottomPt: round4(contentBottomPt),
          },
        });
      }
    }

    // 6. Orphan/widow prose continuation page check (< 8 lines unless short final tail with events/stub/exhibits)
    const isProseCont = role === 'dossier-continuation-intermediate' || role === 'dossier-continuation-final';
    const proseLineCount = isProseCont ? nonBannerBodyLines.length : 0;
    const hasNonProseCompanion = eventsPages.has(pNum) || stubPages.has(pNum) || exhibitPages.has(pNum);
    if (isProseCont) {
      recordRule('ORPHAN_PROSE_PAGE', hasNonProseCompanion ? 'skipped' : 'evaluated');
    }
    if (
      isProseCont &&
      proseLineCount > 0 &&
      proseLineCount < minProseContinuationLines &&
      !hasNonProseCompanion
    ) {
      violations.push({
        code: 'ORPHAN_PROSE_PAGE',
        severity: 'error',
        physicalPage: pNum,
        ownerId,
        ownerName,
        message: `Prose continuation page ${pNum}${ownerName ? ` (${ownerName})` : ''} has only ${proseLineCount} body line(s) (< ${minProseContinuationLines}) with no events, stub ledger, or exhibits.`,
        measured: {
          proseLineCount,
          minProseContinuationLines,
        },
      });
    }

    pageMetrics.push({
      physicalPage: pNum,
      pageWidthPt: round4(page.widthPt),
      pageHeightPt: round4(page.heightPt),
      role,
      ownerId,
      ownerName,
      contentTopPt: round4(contentTopPt),
      contentBottomPt: round4(contentBottomPt),
      contentLeftPt: round4(contentLeftPt),
      contentRightPt: round4(contentRightPt),
      inkMinY: inkMinY !== null ? round4(inkMinY) : null,
      inkMaxY: inkMaxY !== null ? round4(inkMaxY) : null,
      verticalFillRatio,
      bottomWhitespaceRatio,
      columnCount,
      columnLineCounts: colLineCounts,
      columnBottomYs: colBottomYs,
      columnBalanceRatio,
      bodyLineCount: bodyLines.length,
      proseLineCount,
      marginBleedCount,
      bboxOverlapCount,
      strandedHeadingCount,
      isEmptyContinuedPage,
    });
  }

  // 6b. Opener underfill waste check (> 35% empty vertical void in main opener column while next page opens with prose)
  const bboxByPageNum = new Map(bboxPages.map((bp) => [bp.physicalPage, bp]));
  const metricByPageNum = new Map(pageMetrics.map((pm) => [pm.physicalPage, pm]));
  for (const d of dossiers) {
    if (d.openerSpilled || d.proseStartPage === null) {
      recordRule('OPENER_UNDERFILL_WASTE', 'skipped');
      continue;
    }
    const openerPage = bboxByPageNum.get(d.openerStartPage);
    const openerMetric = metricByPageNum.get(d.openerStartPage);
    const contMetric = metricByPageNum.get(d.proseStartPage);
    if (!openerPage || !openerMetric || !contMetric) {
      recordRule('OPENER_UNDERFILL_WASTE', 'skipped');
      continue;
    }

    // Measure actual narrative prose lines on the continuation page (excluding banners, tables, and
    // exhibit captions) so an opener underfill is NEVER masked merely because the next page also
    // carries an inline exhibit.
    const contProseCols = proseColumnsByPage.get(d.proseStartPage);
    const contNarrativeProseLines =
      contProseCols && contProseCols.length > 0
        ? contProseCols.reduce((sum, colRec) => sum + colRec.lines.length, 0)
        : contMetric.proseLineCount;

    const railSplitX = openerMetric.contentLeftPt + (layout.railWidthIn + layout.railGapIn / 2) * 72;
    const openerMainLines = openerPage.lines.filter(
      (ln) => ln.yMax > contentTopPt - 2 && ln.yMin < contentBottomPt + 2 && ln.xMin >= railSplitX - 4
    );
    if (openerMainLines.length < 4) {
      recordRule('OPENER_UNDERFILL_WASTE', 'skipped');
      continue;
    }
    recordRule('OPENER_UNDERFILL_WASTE', 'evaluated');
    const mainMaxY = Math.max(...openerMainLines.map((l) => l.yMax));
    const mainFillRatio = Math.max(0, Math.min(1, (mainMaxY - contentTopPt) / contentHeightPt));
    const mainVoidRatio = 1 - mainFillRatio;
    const remainingMainPt = Math.max(0, contentBottomPt - mainMaxY);

    if (mainVoidRatio > 0.35 && remainingMainPt >= 120 && contNarrativeProseLines >= 8) {
      violations.push({
        code: 'OPENER_UNDERFILL_WASTE',
        severity: 'error',
        physicalPage: d.openerStartPage,
        ownerId: d.id,
        ownerName: d.name,
        message: `Dossier "${d.name}" opener on page ${d.openerStartPage} leaves ${round4(mainVoidRatio * 100)}% empty vertical void (${round4(remainingMainPt)}pt unused) while page ${d.proseStartPage} opens with ${contNarrativeProseLines} continuation prose lines.`,
        measured: {
          mainFillRatio: round4(mainFillRatio),
          mainVoidPct: round4(mainVoidRatio * 100),
          remainingMainPt: round4(remainingMainPt),
          nextPageProseLines: contNarrativeProseLines,
        },
      });
    }
  }

  // 6b2. Broken cross-reference punctuation check (dangling middots, empty `see p. .`, empty `()`/`(p. )`, orphaned mid-line or block-ending `/`, empty `, image )`, literal Typst `[]`)
  const brokenCrossRefPatterns: readonly { readonly label: string; readonly re: RegExp }[] = [
    { label: 'dangling-middot', re: /·\s*[.,;:)\]]/ },
    { label: 'empty-see-page', re: /\bsee\s+p\.\s*[.,;:)\]]/i },
    { label: 'empty-paren-ref', re: /\(\s*(?:see\s+)?(?:p\.|pp\.)?\s*\)/i },
    { label: 'orphaned-slash-before-punct', re: /\s\/\s*[(),.;:·]/ },
    { label: 'orphaned-slash-after-punct', re: /[([·]\s*\/\s/ },
    { label: 'double-slash-separator', re: /(?:^|\s)\/\s*\/(?:\s|$)/ },
    { label: 'empty-image-token', re: /[,;(]\s*(?:image|file)\s*[)\]]/i },
  ];
  const findLiteralTypstBrackets = (raw: string): string | null => {
    if (/^\s*\[\s*\]\s*$/.test(raw)) {
      return raw.trim();
    }
    const stripped = raw
      .replace(/‘[^’]*’/g, 'Q')
      .replace(/“[^”]*”/g, 'Q')
      .replace(/(?<!\w)'[^']*'(?!\w)/g, 'Q')
      .replace(/"[^"]*"/g, 'Q')
      .replace(/`[^`]*`/g, 'Q')
      .replace(/:\s*\[\s*\]/g, ': Q');
    const match = /\[\s*\]/.exec(stripped);
    return match ? match[0] : null;
  };
  const hasUnclosedOpeningQuote = (raw: string): boolean => {
    const openDouble = (raw.match(/“/g) ?? []).length;
    const closeDouble = (raw.match(/”/g) ?? []).length;
    if (openDouble > closeDouble) return true;
    const openSingle = (raw.match(/‘/g) ?? []).length;
    const closeSingle = (raw.replace(/[A-Za-z0-9]’[A-Za-z]/g, '').match(/’/g) ?? []).length;
    if (openSingle > closeSingle) return true;
    const straightDouble = (raw.match(/"/g) ?? []).length;
    return straightDouble % 2 === 1;
  };
  const isEpitaphLineBreakSlash = (raw: string): boolean => {
    if (hasUnclosedOpeningQuote(raw)) return true;
    return (
      /\b(?:inscribed|inscription|epitaph|marker|headstone|gravestone|monument|stone|tablet|plaque)\b/i.test(
        raw
      ) && /[A-Z]{2,}(?:[.,]|\s+[A-Z0-9.'’]+)*\s+\/\s*$/.test(raw)
    );
  };
  const isNewBlockStartLine = (candText: string): boolean =>
    /^[(),.;:·]/.test(candText) ||
    /^\d+\.\s/.test(candText) ||
    /^[A-Z]$/.test(candText) ||
    FIGURE_CAPTION_LINE_RE.test(candText) ||
    /^CHRONOLOGICAL\s+LIFE\s+EVENTS\b/i.test(candText) ||
    /^(?:SURNAME\s*&\s*PLACE\s+INDEX|INDEX\s+OF\s+(?:PERSONAL\s+NAMES|HISTORIC\s+PLACES)|ENDNOTES\s+REFERENCE|HISTORICAL\s+PLACE\s+GAZETTEER|SOURCE\s+CITATIONS\s*&\s*PROVENANCE\s+ENDNOTES|CHAPTER\s+[IVXLCDM0-9]+|PART\s+[IVXLCDM0-9]+)/i.test(
      candText
    );
  const bboxPageByNum = new Map<number, BboxPage>(bboxPages.map((bp) => [bp.physicalPage, bp]));
  const hasWrappedContinuationLine = (ln: BboxLine, page: BboxPage): boolean => {
    const lnH = Math.max(1, ln.yMax - ln.yMin);
    const maxWrapGap = Math.max(5.5, lnH * 0.55);
    const sameColBelow = page.lines.some((cand) => {
      if (cand === ln) return false;
      const candText = cand.text.trim();
      if (!candText || isNewBlockStartLine(candText)) return false;
      const vGap = cand.yMin - ln.yMax;
      if (vGap < -1.5 || vGap > maxWrapGap) return false;
      const horizOverlap = Math.min(ln.xMax, cand.xMax) - Math.max(ln.xMin, cand.xMin);
      if (horizOverlap < 12 || Math.abs(cand.xMin - ln.xMin) > 24) return false;
      const candH = Math.max(1, cand.yMax - cand.yMin);
      if (Math.abs(candH - lnH) > 2.5) return false;
      return true;
    });
    if (sameColBelow) return true;

    const isRecto = page.physicalPage % 2 === 1;
    const pContentLeft = (isRecto ? layout.innerMarginIn : layout.outerMarginIn) * 72;
    const pContentRight = (layout.pageWidthIn - (isRecto ? layout.outerMarginIn : layout.innerMarginIn)) * 72;
    const pMidX = (pContentLeft + pContentRight) / 2;
    if (ln.yMax <= contentTopPt - 2 || ln.yMin >= contentBottomPt + 2) return false;

    const hasAnyBodyLineBelowInSameCol = page.lines.some((cand) => {
      if (cand === ln) return false;
      if (cand.yMax <= contentTopPt - 2 || cand.yMin >= contentBottomPt + 2) return false;
      if (cand.yMin < ln.yMax - 1.5) return false;
      const horizOverlap = Math.min(ln.xMax, cand.xMax) - Math.max(ln.xMin, cand.xMin);
      return horizOverlap >= 12;
    });
    if (hasAnyBodyLineBelowInSameCol) return false;

    let nextColTopLine: BboxLine | undefined;
    if (ln.xMax <= pMidX + 8) {
      const col2Lines = page.lines
        .filter(
          (cand) =>
            cand !== ln &&
            cand.xMin >= pMidX - 8 &&
            cand.yMax > contentTopPt - 2 &&
            cand.yMin < contentBottomPt + 2 &&
            !isBannerLikeLine(cand, contentTopPt, pContentRight - pContentLeft)
        )
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
      nextColTopLine = col2Lines[0];
    }
    if (!nextColTopLine) {
      const nextPage = bboxPageByNum.get(page.physicalPage + 1);
      if (nextPage) {
        const nextRecto = nextPage.physicalPage % 2 === 1;
        const nLeft = (nextRecto ? layout.innerMarginIn : layout.outerMarginIn) * 72;
        const nRight = (layout.pageWidthIn - (nextRecto ? layout.outerMarginIn : layout.innerMarginIn)) * 72;
        const nMidX = (nLeft + nRight) / 2;
        const nextCol1Lines = nextPage.lines
          .filter(
            (cand) =>
              cand.xMax <= nMidX + 8 &&
              cand.yMax > contentTopPt - 2 &&
              cand.yMin < contentBottomPt + 2 &&
              !isBannerLikeLine(cand, contentTopPt, nRight - nLeft)
          )
          .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
        nextColTopLine = nextCol1Lines[0];
      }
    }
    if (!nextColTopLine) return false;
    const nextText = nextColTopLine.text.trim();
    if (!nextText || isNewBlockStartLine(nextText)) return false;
    if (nextColTopLine.yMin > contentTopPt + 20) return false;
    const nextH = Math.max(1, nextColTopLine.yMax - nextColTopLine.yMin);
    if (Math.abs(nextH - lnH) > 2.5) return false;
    return true;
  };
  for (const page of bboxPages) {
    recordRule('BROKEN_CROSS_REF_PUNCTUATION', 'evaluated');
    const pNum = page.physicalPage;
    const roleInfo = pageRoleMap.get(pNum);
    for (const ln of page.lines) {
      const text = ln.text.trim();
      if (text.length === 0) continue;
      let matched = false;
      for (const pat of brokenCrossRefPatterns) {
        const match = pat.re.exec(text);
        if (match) {
          violations.push({
            code: 'BROKEN_CROSS_REF_PUNCTUATION',
            severity: 'error',
            physicalPage: pNum,
            ownerId: roleInfo?.ownerId,
            ownerName: roleInfo?.ownerName,
            message: `Page ${pNum} contains broken cross-reference punctuation ("${match[0]}") in "${text.slice(0, 90)}".`,
            measured: {
              pattern: pat.label,
              matchedText: match[0],
              lineText: text.slice(0, 120),
            },
          });
          matched = true;
          break;
        }
      }
      if (!matched) {
        const literalBrackets = findLiteralTypstBrackets(text);
        if (literalBrackets) {
          violations.push({
            code: 'BROKEN_CROSS_REF_PUNCTUATION',
            severity: 'error',
            physicalPage: pNum,
            ownerId: roleInfo?.ownerId,
            ownerName: roleInfo?.ownerName,
            message: `Page ${pNum} contains broken cross-reference punctuation ("${literalBrackets}") in "${text.slice(0, 90)}".`,
            measured: {
              pattern: 'literal-typst-brackets',
              matchedText: literalBrackets,
              lineText: text.slice(0, 120),
            },
          });
          matched = true;
        }
      }
      if (
        !matched &&
        /\s\/\s*$/.test(text) &&
        !hasWrappedContinuationLine(ln, page) &&
        !isEpitaphLineBreakSlash(text)
      ) {
        violations.push({
          code: 'BROKEN_CROSS_REF_PUNCTUATION',
          severity: 'error',
          physicalPage: pNum,
          ownerId: roleInfo?.ownerId,
          ownerName: roleInfo?.ownerName,
          message: `Page ${pNum} contains broken cross-reference punctuation (" /") in "${text.slice(0, 90)}".`,
          measured: {
            pattern: 'dangling-trailing-slash',
            matchedText: ' /',
            lineText: text.slice(0, 120),
          },
        });
      }
    }

    if (roleInfo?.role === 'plates') {
      const isRecto = pNum % 2 === 1;
      const pContentLeft = (isRecto ? layout.innerMarginIn : layout.outerMarginIn) * 72;
      const pContentRight =
        (layout.pageWidthIn - (isRecto ? layout.outerMarginIn : layout.innerMarginIn)) * 72;
      const pMidX = (pContentLeft + pContentRight) / 2;
      const plateBodyLines = page.lines.filter(
        (ln) =>
          ln.yMax > contentTopPt - 2 &&
          ln.yMin < contentBottomPt + 2 &&
          !isBannerLikeLine(ln, contentTopPt, pContentRight - pContentLeft)
      );

      const leftColLines = plateBodyLines
        .filter((ln) => ln.xMax <= pMidX + 10)
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
      const rightColLines = plateBodyLines
        .filter((ln) => ln.xMin >= pMidX - 10)
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
      const wideLines = plateBodyLines
        .filter((ln) => ln.xMax > pMidX + 10 && ln.xMin < pMidX - 10)
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);

      const findUnbalancedParenToken = (blockText: string): string | null => {
        let depth = 0;
        for (let i = 0; i < blockText.length; i += 1) {
          const ch = blockText[i];
          if (ch === '(') {
            depth += 1;
          } else if (ch === ')') {
            if (depth === 0) return ')';
            depth -= 1;
          }
        }
        return depth > 0 ? '(' : null;
      };

      const checkPlateColumnBlocks = (colLines: readonly BboxLine[]): void => {
        const blocks: BboxLine[][] = [];
        for (const ln of colLines) {
          const lnText = ln.text.trim();
          if (!lnText) continue;
          const prevBlock = blocks[blocks.length - 1];
          const prevLine = prevBlock?.[prevBlock.length - 1];
          if (!prevBlock || !prevLine || /^PLATE\s+\d+\b/i.test(lnText)) {
            blocks.push([ln]);
            continue;
          }
          const prevH = Math.max(1, prevLine.yMax - prevLine.yMin);
          const curH = Math.max(1, ln.yMax - ln.yMin);
          const vGap = ln.yMin - prevLine.yMax;
          const startsNewParagraph =
            /^PLATE\s+\d+\b/i.test(prevLine.text.trim()) ||
            Math.abs(curH - prevH) > 1.2 ||
            vGap > Math.max(6, prevH * 0.65);
          if (startsNewParagraph) {
            blocks.push([ln]);
          } else {
            prevBlock.push(ln);
          }
        }

        for (const block of blocks) {
          const combined = block
            .map((b) => b.text.trim())
            .join(' ')
            .trim();
          const badParen = findUnbalancedParenToken(combined);
          if (badParen) {
            violations.push({
              code: 'BROKEN_CROSS_REF_PUNCTUATION',
              severity: 'error',
              physicalPage: pNum,
              ownerId: roleInfo.ownerId,
              ownerName: roleInfo.ownerName,
              message: `Page ${pNum} contains unbalanced parentheses ("${badParen}") in plate caption block "${combined.slice(0, 90)}".`,
              measured: {
                pattern: 'unbalanced-plate-parens',
                matchedText: badParen,
                lineText: combined.slice(0, 120),
              },
            });
          }
        }
      };

      checkPlateColumnBlocks(leftColLines);
      checkPlateColumnBlocks(rightColLines);
      checkPlateColumnBlocks(wideLines);
    }
  }

  // 6c. Paragraph optimization rules: HYPHEN_LADDER, LOOSE_JUSTIFIED_LINE, COLUMN_WIDOW_LINE
  const medianBodyWordSpacePt = computeMedianPositive(globalBodyWordGaps, 2.2);
  const looseWarnThresholdPt = Math.max(
    looseJustifiedGapMinPt,
    medianBodyWordSpacePt * looseJustifiedGapMultiplier
  );
  const looseErrorThresholdPt = Math.max(looseJustifiedErrorGapMinPt, medianBodyWordSpacePt * 6.0);

  for (const [pNum, colRecs] of proseColumnsByPage.entries()) {
    for (const colRec of colRecs) {
      const {
        lines: pLines,
        bounds,
        columnIndex,
        role: colRole,
        ownerId: cOwnerId,
        ownerName: cOwnerName,
      } = colRec;
      if (pLines.length === 0) continue;

      const lineSteps: number[] = [];
      const lineGaps: number[] = [];
      for (let li = 1; li < pLines.length; li += 1) {
        const prev = pLines[li - 1];
        const cur = pLines[li];
        if (!prev || !cur) continue;
        const step = cur.yMin - prev.yMin;
        if (step >= 7 && step <= 22) lineSteps.push(step);
        const gap = cur.yMin - prev.yMax;
        if (gap >= 0.5 && gap <= 12) lineGaps.push(gap);
      }
      const medianLineStep = computeMedianPositive(lineSteps, 13.5);
      const medianLineGap = computeMedianPositive(lineGaps, 3.8);

      // 6c-1. HYPHEN_LADDER (error >= 4 consecutive hyphenated line breaks, warning === 3)
      let runLines: BboxLine[] = [];
      const flushHyphenRun = (): void => {
        if (runLines.length >= 3) {
          const severity: 'error' | 'warning' = runLines.length >= 4 ? 'error' : 'warning';
          const sampleWords = runLines
            .map((ln) => {
              const nonSup = ln.words.filter((w) => !isSuperscriptCitationWord(w));
              return nonSup[nonSup.length - 1]?.text ?? '';
            })
            .join(', ');
          violations.push({
            code: 'HYPHEN_LADDER',
            severity,
            physicalPage: pNum,
            ownerId: cOwnerId,
            ownerName: cOwnerName,
            message: `Page ${pNum}${cOwnerName ? ` (${cOwnerName})` : ''} Column ${columnIndex + 1} has ${runLines.length} consecutive hyphenated line breaks (${sampleWords}).`,
            measured: {
              consecutiveLines: runLines.length,
              column: columnIndex + 1,
              sampleWords,
            },
          });
        }
        runLines = [];
      };
      for (let li = 0; li < pLines.length; li += 1) {
        const ln = pLines[li];
        if (!ln) continue;
        if (isHyphenatedLineEnd(ln)) {
          const prevRun = runLines[runLines.length - 1];
          if (prevRun && ln.yMin - prevRun.yMin > medianLineStep * 1.45) {
            flushHyphenRun();
          }
          runLines.push(ln);
        } else {
          flushHyphenRun();
        }
      }
      flushHyphenRun();

      // 6c-2. LOOSE_JUSTIFIED_LINE (justified rivers on full-width body prose lines)
      const supOverlayWords = colRec.allColLines.flatMap((cand) =>
        cand.words.filter((w) => isSuperscriptCitationWord(w))
      );
      for (const ln of pLines) {
        // Must span justified right margin (excludes ragged-right headings, final short lines, captions)
        if (ln.xMax < bounds.right - 8) continue;
        // Skip dropcap lines (indented deeply beside a dropcap glyph)
        if (ln.xMin > bounds.left + 22) continue;
        const bodyWordCount = ln.words.filter((w) => !isSuperscriptCitationWord(w)).length;
        if (bodyWordCount < 3) continue;
        // Keep ALL words (including superscript endnote clusters and Poppler-split superscripts overlapping
        // this baseline) in the horizontal word stream so citation clusters never create synthetic rivers.
        const streamWords: BboxWord[] = [...ln.words];
        for (const sw of supOverlayWords) {
          if (sw.yMax >= ln.yMin - 3 && sw.yMin <= ln.yMax + 2 && !ln.words.includes(sw)) {
            streamWords.push(sw);
          }
        }
        streamWords.sort((a, b) => a.xMin - b.xMin || a.xMax - b.xMax);
        let maxGapPt = 0;
        let gapPair = '';
        let prevWord = streamWords[0];
        let rightEdge = prevWord ? prevWord.xMax : 0;
        for (let wi = 1; wi < streamWords.length; wi += 1) {
          const b = streamWords[wi];
          if (!prevWord || !b) continue;
          const g = b.xMin - rightEdge;
          if (g > maxGapPt) {
            maxGapPt = g;
            gapPair = `${prevWord.text} | ${b.text}`;
          }
          if (b.xMax >= rightEdge) {
            rightEdge = b.xMax;
            prevWord = b;
          }
        }
        if (maxGapPt >= looseWarnThresholdPt) {
          const ratio = maxGapPt / medianBodyWordSpacePt;
          const severity: 'error' | 'warning' = maxGapPt >= looseErrorThresholdPt ? 'error' : 'warning';
          violations.push({
            code: 'LOOSE_JUSTIFIED_LINE',
            severity,
            physicalPage: pNum,
            ownerId: cOwnerId,
            ownerName: cOwnerName,
            message: `Page ${pNum}${cOwnerName ? ` (${cOwnerName})` : ''} Column ${columnIndex + 1} has a loose justified line gap of ${round4(maxGapPt)}pt (${round4(ratio)}x median ${round4(medianBodyWordSpacePt)}pt, "${gapPair}").`,
            measured: {
              maxGapPt: round4(maxGapPt),
              medianWordSpacePt: round4(medianBodyWordSpacePt),
              gapRatio: round4(ratio),
              column: columnIndex + 1,
              gapPair,
            },
          });
        }
      }

      // 6c-3. COLUMN_WIDOW_LINE (lone 1-line paragraph widow at top of column or continuation page)
      const isCol2 = colRole !== 'dossier-opener' && columnIndex === 1;
      const isContPageTopCol1 =
        (colRole === 'dossier-continuation-intermediate' || colRole === 'dossier-continuation-final') &&
        columnIndex === 0;
      if (isCol2 || isContPageTopCol1) {
        let prevColRec: ProseColumnRecord | undefined;
        if (isCol2) {
          prevColRec = colRecs[0];
        } else if (cOwnerId) {
          const prevPageCols = proseColumnsByPage.get(pNum - 1);
          if (prevPageCols && prevPageCols.length > 0 && prevPageCols[0]?.ownerId === cOwnerId) {
            prevColRec = [...prevPageCols].reverse().find((r) => r.lines.length > 0);
          }
        }
        const firstLine = pLines[0];
        const prevLastLine = prevColRec?.lines[prevColRec.lines.length - 1];
        if (firstLine && prevColRec && prevLastLine) {
          const firstIsTopOfColumn =
            colRec.allColLines.length > 0 &&
            Math.abs((colRec.allColLines[0]?.yMin ?? firstLine.yMin) - firstLine.yMin) <= 4;
          const firstUnindented = firstLine.xMin - bounds.left < 6;
          const prevWasFullWidth = prevLastLine.xMax >= prevColRec.bounds.right - 12;
          const secondLine = pLines[1];
          const hasSubheadAfterFirst = colRec.pageSubheads.some(
            (sh) =>
              sh.xPt >= bounds.left - 12 &&
              sh.xPt <= bounds.right + 12 &&
              sh.yPt > firstLine.yMin + 2 &&
              (!secondLine || sh.yPt <= secondLine.yMin + 4)
          );
          const firstIsShortClosingLine = firstLine.xMax < bounds.right - 14;
          const secondIsIndented = secondLine !== undefined && secondLine.xMin - bounds.left >= 8;
          const secondHasBlockGap =
            secondLine !== undefined &&
            secondLine.yMin - firstLine.yMax > Math.max(medianLineGap * 1.45, 7.5);
          const isLoneTopLine =
            pLines.length === 1 ||
            hasSubheadAfterFirst ||
            secondIsIndented ||
            secondHasBlockGap ||
            firstIsShortClosingLine;

          if (firstIsTopOfColumn && firstUnindented && prevWasFullWidth && isLoneTopLine) {
            violations.push({
              code: 'COLUMN_WIDOW_LINE',
              severity: 'error',
              physicalPage: pNum,
              ownerId: cOwnerId,
              ownerName: cOwnerName,
              message: `Page ${pNum}${cOwnerName ? ` (${cOwnerName})` : ''} Column ${columnIndex + 1} opens with a lone 1-line paragraph widow ("${firstLine.text.trim().slice(0, 60)}").`,
              measured: {
                column: columnIndex + 1,
                firstLineWidthPt: round4(firstLine.xMax - firstLine.xMin),
                colWidthPt: round4(bounds.right - bounds.left),
                text: firstLine.text.trim().slice(0, 60),
              },
            });
          }
        }
      }
    }
  }

  // 6d. Coupled object placement: FIGURE_ORDER_VIOLATION (caption monotonic order + cited figure existence)
  for (const d of dossiers) {
    recordRule('FIGURE_ORDER_VIOLATION', 'evaluated');
    const captionFigs: Array<{ readonly figNum: number; readonly page: number }> = [];
    const citedFigs: Array<{ readonly figNum: number; readonly page: number }> = [];

    for (let pNum = d.openerStartPage; pNum <= d.dossierEndPage; pNum += 1) {
      const bp = bboxByPageNum.get(pNum);
      const pm = metricByPageNum.get(pNum);
      if (!bp || !pm) continue;
      if (pm.role === 'plates') continue;
      const bodyLinesOnPage = bp.lines.filter(
        (ln) => ln.yMax > contentTopPt - 2 && ln.yMin < contentBottomPt + 2
      );
      let orderedLines: BboxLine[];
      if (pNum === d.openerStartPage) {
        const railSplitX = pm.contentLeftPt + (layout.railWidthIn + layout.railGapIn / 2) * 72;
        const railLines = bodyLinesOnPage
          .filter((ln) => ln.xMin < railSplitX - 2)
          .sort((a, b) => a.yMin - b.yMin);
        const mainLines = bodyLinesOnPage
          .filter((ln) => ln.xMin >= railSplitX - 2)
          .sort((a, b) => a.yMin - b.yMin);
        orderedLines = [...railLines, ...mainLines];
      } else if (pm.columnCount === 2) {
        const fwStops = [
          ...(exhibitProbesByPage.get(pNum) ?? [])
            .filter((ex) => ex.variant === 'full-width' && ex.yPt > contentTopPt + 2)
            .map((ex) => ex.yPt),
          ...(eventsOrStubStopsByPage.get(pNum) ?? []).filter((y) => y > contentTopPt + 2),
        ];
        const fullWidthStartY = fwStops.length > 0 ? Math.min(...fwStops) - 4 : Number.POSITIVE_INFINITY;
        const twoColLines = bodyLinesOnPage.filter((ln) => ln.yMax < fullWidthStartY);
        const fullWidthLines = bodyLinesOnPage
          .filter((ln) => ln.yMax >= fullWidthStartY)
          .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
        const midX = (pm.contentLeftPt + pm.contentRightPt) / 2;
        const [col1, col2] = splitLinesIntoColumnSegments(twoColLines, [
          { left: pm.contentLeftPt, right: midX - 8 },
          { left: midX + 8, right: pm.contentRightPt },
        ]);
        orderedLines = [...(col1 ?? []), ...(col2 ?? []), ...fullWidthLines];
      } else {
        orderedLines = [...bodyLinesOnPage].sort((a, b) => a.yMin - b.yMin);
      }

      for (const ln of orderedLines) {
        const trimmed = ln.text.trim();
        const capMatch = FIGURE_CAPTION_LINE_RE.exec(trimmed);
        if (capMatch?.[1]) {
          const fn = Number.parseInt(capMatch[1], 10);
          if (Number.isFinite(fn) && fn > 0) {
            captionFigs.push({ figNum: fn, page: pNum });
          }
        }
        for (const citedNum of extractCitedFigureNumbers(trimmed)) {
          citedFigs.push({ figNum: citedNum, page: pNum });
        }
      }
    }

    // Fallback to exhibit probes if caption text wasn't matched (e.g. probe-only unit fixtures)
    if (captionFigs.length === 0) {
      for (let pNum = d.openerStartPage; pNum <= d.dossierEndPage; pNum += 1) {
        const exProbes = (exhibitProbesByPage.get(pNum) ?? []).sort((a, b) => a.yPt - b.yPt);
        for (const ep of exProbes) {
          if (ep.figNum !== undefined && ep.figNum > 0) {
            captionFigs.push({ figNum: ep.figNum, page: pNum });
          }
        }
      }
    }

    const renderedFigSet = new Set<number>();
    let prevFigNum = 0;
    for (const cap of captionFigs) {
      renderedFigSet.add(cap.figNum);
      if (cap.figNum <= prevFigNum || (prevFigNum === 0 && cap.figNum !== 1)) {
        violations.push({
          code: 'FIGURE_ORDER_VIOLATION',
          severity: 'error',
          physicalPage: cap.page,
          ownerId: d.id,
          ownerName: d.name,
          message: `Dossier "${d.name}" rendered Fig. ${cap.figNum} on page ${cap.page} out of monotonic ascending order (expected ${prevFigNum + 1}).`,
          measured: {
            observedFigNum: cap.figNum,
            expectedFigNum: prevFigNum + 1,
          },
        });
      }
      prevFigNum = Math.max(prevFigNum, cap.figNum);
    }

    const reportedMissingFigs = new Set<number>();
    for (const cite of citedFigs) {
      if (!renderedFigSet.has(cite.figNum) && !reportedMissingFigs.has(cite.figNum)) {
        reportedMissingFigs.add(cite.figNum);
        violations.push({
          code: 'FIGURE_ORDER_VIOLATION',
          severity: 'error',
          physicalPage: cite.page,
          ownerId: d.id,
          ownerName: d.name,
          message: `Dossier "${d.name}" cites "(See Fig. ${cite.figNum})" on page ${cite.page}, but no matching Fig. ${cite.figNum} caption was rendered in the dossier.`,
          measured: {
            citedFigNum: cite.figNum,
            renderedCaptionCount: renderedFigSet.size,
          },
        });
      }
    }
  }

  // 6e. Coupled object placement: TABLE_ORPHAN_ROW (multi-page Chronological Life Events split header & 1-row orphan check)
  for (const d of dossiers) {
    if (d.eventsStartPage === null || d.eventsEndPage === null) {
      recordRule('TABLE_ORPHAN_ROW', 'skipped');
      continue;
    }
    recordRule('TABLE_ORPHAN_ROW', 'evaluated');
    const isMultiPageSplit = d.eventsEndPage > d.eventsStartPage;
    if (isMultiPageSplit) {
      // Check starting page of a multi-page split table for 1 lone orphan row before the page break
      const startBp = bboxByPageNum.get(d.eventsStartPage);
      const startPm = metricByPageNum.get(d.eventsStartPage);
      if (startBp && startPm) {
        const startContentW = startPm.contentRightPt - startPm.contentLeftPt;
        const startLines = startBp.lines
          .filter(
            (ln) =>
              ln.yMax > contentTopPt - 2 &&
              ln.yMin < contentBottomPt + 2 &&
              !isBannerLikeLine(ln, contentTopPt, startContentW)
          )
          .sort((a, b) => a.yMin - b.yMin);
        const startHeaderIdx = startLines.findIndex((ln) => /CHRONOLOGICAL\s+LIFE\s+EVENTS/i.test(ln.text));
        if (startHeaderIdx >= 0) {
          const startDataLines = startLines.slice(startHeaderIdx + 1);
          const startRowCount = countEventsTableRowsOnPage(
            startDataLines,
            startPm.contentLeftPt,
            startPm.contentRightPt
          );
          if (startRowCount === 1) {
            violations.push({
              code: 'TABLE_ORPHAN_ROW',
              severity: 'error',
              physicalPage: d.eventsStartPage,
              ownerId: d.id,
              ownerName: d.name,
              message: `Dossier "${d.name}" Chronological Life Events table started on page ${d.eventsStartPage} with only 1 lone orphan row before breaking onto page ${d.eventsStartPage + 1}.`,
              measured: {
                reason: 'single-orphan-start-row',
                rowCount: startRowCount,
                eventsStartPage: d.eventsStartPage,
                eventsEndPage: d.eventsEndPage,
              },
            });
          }
        }
      }

      for (let pNum = d.eventsStartPage + 1; pNum <= d.eventsEndPage; pNum += 1) {
        const bp = bboxByPageNum.get(pNum);
        const pm = metricByPageNum.get(pNum);
        if (!bp || !pm) continue;
        const evEndY = eventsEndYByDossierAndPage.get(`${d.id}:${pNum}`) ?? contentBottomPt + 2;
        const pageContentW = pm.contentRightPt - pm.contentLeftPt;
        const evLines = bp.lines
          .filter(
            (ln) =>
              ln.yMax > contentTopPt - 2 &&
              ln.yMin < evEndY + 2 &&
              !isBannerLikeLine(ln, contentTopPt, pageContentW)
          )
          .sort((a, b) => a.yMin - b.yMin);
        const headerIdx = evLines.findIndex((ln) => /CHRONOLOGICAL\s+LIFE\s+EVENTS/i.test(ln.text));
        if (headerIdx < 0) {
          violations.push({
            code: 'TABLE_ORPHAN_ROW',
            severity: 'error',
            physicalPage: pNum,
            ownerId: d.id,
            ownerName: d.name,
            message: `Dossier "${d.name}" Chronological Life Events table split onto page ${pNum} without repeating its table header.`,
            measured: {
              reason: 'missing-repeated-header',
              eventsStartPage: d.eventsStartPage,
              eventsEndPage: d.eventsEndPage,
            },
          });
        }
        const dataLines = headerIdx >= 0 ? evLines.slice(headerIdx + 1) : evLines;
        const rowCount = countEventsTableRowsOnPage(dataLines, pm.contentLeftPt, pm.contentRightPt);
        if (pNum === d.eventsEndPage && rowCount === 1) {
          violations.push({
            code: 'TABLE_ORPHAN_ROW',
            severity: 'error',
            physicalPage: pNum,
            ownerId: d.id,
            ownerName: d.name,
            message: `Dossier "${d.name}" Chronological Life Events table split onto page ${pNum} leaving only 1 lone orphan row.`,
            measured: {
              reason: 'single-orphan-row',
              rowCount,
              eventsStartPage: d.eventsStartPage,
              eventsEndPage: d.eventsEndPage,
            },
          });
        }
      }
    } else {
      // Also catch opener->continuation events splits that leave 1 lone "(continued)" row on the continuation page
      const pNum = d.eventsStartPage;
      const bp = bboxByPageNum.get(pNum);
      const pm = metricByPageNum.get(pNum);
      if (bp && pm) {
        const evEndY = eventsEndYByDossierAndPage.get(`${d.id}:${pNum}`) ?? contentBottomPt + 2;
        const pageContentW = pm.contentRightPt - pm.contentLeftPt;
        const evLines = bp.lines
          .filter(
            (ln) =>
              ln.yMax > contentTopPt - 2 &&
              ln.yMin < evEndY + 2 &&
              !isBannerLikeLine(ln, contentTopPt, pageContentW)
          )
          .sort((a, b) => a.yMin - b.yMin);
        const contHeaderIdx = evLines.findIndex((ln) =>
          /CHRONOLOGICAL\s+LIFE\s+EVENTS\s*\(CONTINUED\)/i.test(ln.text)
        );
        if (contHeaderIdx >= 0) {
          const dataLines = evLines.slice(contHeaderIdx + 1);
          const rowCount = countEventsTableRowsOnPage(dataLines, pm.contentLeftPt, pm.contentRightPt);
          if (rowCount === 1) {
            violations.push({
              code: 'TABLE_ORPHAN_ROW',
              severity: 'error',
              physicalPage: pNum,
              ownerId: d.id,
              ownerName: d.name,
              message: `Dossier "${d.name}" Chronological Life Events (continued) table on page ${pNum} has only 1 lone orphan row.`,
              measured: {
                reason: 'single-orphan-continuation-row',
                rowCount,
              },
            });
          }
        }
      }
    }
  }

  // 6f. Modern Family Quick Finder 1-row orphan spill check
  const sortedQuickFinderPages = [...quickFinderPages].sort((a, b) => a - b);
  if (sortedQuickFinderPages.length >= 2) {
    recordRule('TABLE_ORPHAN_ROW', 'evaluated');
    const firstQfPage = sortedQuickFinderPages[0] ?? 0;
    for (const qfPage of sortedQuickFinderPages) {
      if (qfPage <= firstQfPage) continue;
      const bp = bboxByPageNum.get(qfPage);
      const pm = metricByPageNum.get(qfPage);
      if (!bp || !pm) continue;
      const pageContentW = pm.contentRightPt - pm.contentLeftPt;
      const qfLines = bp.lines
        .filter(
          (ln) =>
            ln.yMax > contentTopPt - 2 &&
            ln.yMin < contentBottomPt + 2 &&
            !isBannerLikeLine(ln, contentTopPt, pageContentW)
        )
        .sort((a, b) => a.yMin - b.yMin);
      const keyBoxIdx = qfLines.findIndex((ln) =>
        /HOW\s+TO\s+READ\s+NGSQ\s+REGISTER\s+NUMBERS/i.test(ln.text)
      );
      const tableZoneLines = keyBoxIdx >= 0 ? qfLines.slice(0, keyBoxIdx) : qfLines;
      const qfDataRows = tableZoneLines.filter(
        (ln) => /\bVol\.\s*[IVXLCDM]+\s*·/i.test(ln.text) && !/^\s*RELATIVE\b/i.test(ln.text)
      );
      if (qfDataRows.length === 1) {
        violations.push({
          code: 'TABLE_ORPHAN_ROW',
          severity: 'error',
          physicalPage: qfPage,
          message: `Modern Family Quick Finder spilled onto page ${qfPage} leaving only 1 lone orphan row.`,
          measured: {
            reason: 'quick-finder-single-orphan-row',
            rowCount: qfDataRows.length,
            quickFinderPages: sortedQuickFinderPages.length,
          },
        });
      }
    }
  }

  // 6g. Surname & Place Index monotonic reading-order check (Page P Col 1 -> Col 2 -> Page P+1 Col 1 ...)
  const indexPages = pageMetrics
    .filter((pm) => pm.role === 'index-intermediate' || pm.role === 'index-final')
    .sort((a, b) => a.physicalPage - b.physicalPage);
  if (indexPages.length === 0) {
    recordRule('INDEX_ORDER_VIOLATION', 'skipped');
  } else {
    recordRule('INDEX_ORDER_VIOLATION', 'evaluated');
    const INDEX_GROUP_RESET_RE = /^INDEX\s+OF\s+(?:PERSONAL\s+NAMES|HISTORIC\s+PLACES)\b/i;
    const INDEX_IGNORE_HEADER_RE =
      /^(?:SURNAME\s*&\s*PLACE\s+INDEX|ENDNOTES\s+REFERENCE|NUMBERED\s+SUPERSCRIPT\s+CITATIONS|BOLD\s+FOLIOS\s+INDICATE|\d[\d,]*\s+PERSONAL\s+NAMES?|\d[\d,]*\s+HISTORIC\s+PLACES?)/i;
    const INDEX_ENTRY_HEAD_RE = /^([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'\- ]{1,30}),/;
    const INDEX_COLLATION_PARTICLE_RE =
      /^(?:van|von|de|del|der|ter|ten|la|le|du|di|da|st\.|saint|fort|mount|new|old|west|east|north|south)\s+/i;

    let lastLetter = '';
    let lastLetterPage = 0;
    let lastLetterCol = 0;

    for (const pm of indexPages) {
      const pNum = pm.physicalPage;
      const bp = bboxByPageNum.get(pNum);
      if (!bp) continue;
      const pageContentW = pm.contentRightPt - pm.contentLeftPt;
      const colCount = Math.max(1, pm.columnCount);
      const colW = pageContentW / colCount;
      const colBounds: ColumnBounds[] = Array.from({ length: colCount }, (_, ci) => ({
        left: pm.contentLeftPt + ci * colW + (ci > 0 ? 8 : 0),
        right: pm.contentLeftPt + (ci + 1) * colW - (ci < colCount - 1 ? 8 : 0),
      }));

      const rawLines = bp.lines
        .filter(
          (ln) =>
            ln.yMax > contentTopPt - 2 &&
            ln.yMin < contentBottomPt + 2 &&
            !isBannerLikeLine(ln, contentTopPt, pageContentW)
        )
        .sort((a, b) => a.yMin - b.yMin);

      const resetBanners = rawLines.filter((ln) => INDEX_GROUP_RESET_RE.test(ln.text.trim()));
      interface IndexBand {
        readonly minY: number;
        readonly maxY: number;
        readonly resetsCursor: boolean;
      }
      const bands: IndexBand[] = [];
      let prevY = contentTopPt - 4;
      for (const banner of resetBanners) {
        if (banner.yMin > prevY + 4) {
          bands.push({ minY: prevY, maxY: banner.yMin - 1, resetsCursor: false });
        }
        prevY = banner.yMax + 1;
        bands.push({ minY: prevY, maxY: contentBottomPt + 4, resetsCursor: true });
      }
      if (bands.length === 0) {
        bands.push({ minY: contentTopPt - 4, maxY: contentBottomPt + 4, resetsCursor: false });
      } else {
        for (let bi = 0; bi < bands.length - 1; bi += 1) {
          const curBand = bands[bi];
          const nextBand = bands[bi + 1];
          if (curBand && nextBand && curBand.maxY > nextBand.minY) {
            bands[bi] = { ...curBand, maxY: nextBand.minY - 1 };
          }
        }
      }

      for (const band of bands) {
        if (band.resetsCursor) {
          lastLetter = '';
          lastLetterPage = 0;
          lastLetterCol = 0;
        }
        const bandLines = rawLines.filter((ln) => {
          if (ln.yMin < band.minY || ln.yMin > band.maxY) return false;
          if (ln.xMax - ln.xMin > pageContentW * 0.65) return false;
          const txt = ln.text.trim();
          if (!txt || INDEX_GROUP_RESET_RE.test(txt) || INDEX_IGNORE_HEADER_RE.test(txt)) return false;
          return true;
        });
        if (bandLines.length === 0) continue;

        const splitCols = colCount > 1 ? splitLinesIntoColumnSegments(bandLines, colBounds) : [bandLines];
        for (let ci = 0; ci < splitCols.length; ci += 1) {
          const colLines = splitCols[ci] ?? [];
          const colLeft = colBounds[ci]?.left ?? pm.contentLeftPt;
          let colRegressed = false;
          for (const ln of colLines) {
            const txt = ln.text.trim();
            if (/^[A-Z]$/.test(txt)) {
              if (lastLetter && txt < lastLetter && !colRegressed) {
                colRegressed = true;
                violations.push({
                  code: 'INDEX_ORDER_VIOLATION',
                  severity: 'error',
                  physicalPage: pNum,
                  message: `Index letter group "${txt}" on page ${pNum} Column ${ci + 1} appeared out of alphabetical order after "${lastLetter}" (page ${lastLetterPage} Column ${lastLetterCol}).`,
                  measured: {
                    observedLetter: txt,
                    previousLetter: lastLetter,
                    previousPage: lastLetterPage,
                    previousColumn: lastLetterCol,
                    column: ci + 1,
                  },
                });
              }
              if (!lastLetter || txt >= lastLetter) {
                lastLetter = txt;
                lastLetterPage = pNum;
                lastLetterCol = ci + 1;
              }
              continue;
            }
            if (
              lastLetter &&
              !colRegressed &&
              ln.xMin <= colLeft + 5.5 &&
              !INDEX_COLLATION_PARTICLE_RE.test(txt) &&
              INDEX_ENTRY_HEAD_RE.test(txt)
            ) {
              const folded = (txt[0] ?? '')
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toUpperCase();
              if (/^[A-Z]$/.test(folded) && folded < lastLetter) {
                colRegressed = true;
                violations.push({
                  code: 'INDEX_ORDER_VIOLATION',
                  severity: 'error',
                  physicalPage: pNum,
                  message: `Index entry "${txt.slice(0, 48)}" (${folded}) on page ${pNum} Column ${ci + 1} appeared out of alphabetical order after letter group "${lastLetter}" (page ${lastLetterPage} Column ${lastLetterCol}).`,
                  measured: {
                    observedLetter: folded,
                    previousLetter: lastLetter,
                    previousPage: lastLetterPage,
                    previousColumn: lastLetterCol,
                    column: ci + 1,
                  },
                });
              }
            }
          }
        }
      }
    }
  }

  // 7. 100% Text conservation check (IR narrative paragraphs -> compiled PDF text)
  let missingParagraphCount = 0;
  let duplicateParagraphCount = 0;
  const livingUnitProbes = probes.filter((p) => p.kind === 'living-unit');
  const livingProbeById = new Map<string, LayoutProbeEntry>();
  for (const lp of livingUnitProbes) {
    if (lp.id) livingProbeById.set(lp.id, lp);
  }

  if (input.expectedVolume) {
    recordRule('TEXT_CONSERVATION', 'evaluated');
    const allIrDossiers: BookIrPersonDossier[] = input.expectedVolume.chapters.flatMap((ch) => ch.people);
    const spanById = new Map(dossiers.map((d) => [d.id, d]));

    for (const irDossier of allIrDossiers) {
      if (irDossier.entryKind === 'living_minimal') {
        if (!livingProbeById.has(irDossier.id)) {
          missingParagraphCount += 1;
          violations.push({
            code: 'TEXT_CONSERVATION_MISSING',
            severity: 'error',
            physicalPage: 0,
            ownerId: irDossier.id,
            ownerName: irDossier.displayName,
            message: `Living unit "${irDossier.displayName}" (${irDossier.id}) missing from layout probes.`,
            measured: { missingLivingUnit: 1 },
          });
        }
        continue;
      }
      const span = spanById.get(irDossier.id);
      if (!span) {
        missingParagraphCount += Math.max(1, irDossier.biographyParagraphs.length);
        violations.push({
          code: 'TEXT_CONSERVATION_MISSING',
          severity: 'error',
          physicalPage: 0,
          ownerId: irDossier.id,
          ownerName: irDossier.displayName,
          message: `Dossier "${irDossier.displayName}" (${irDossier.id}) missing from layout probes.`,
          measured: { missingDossier: 1 },
        });
        continue;
      }

      const conservationFullWidthStops = new Map<number, number[]>();
      for (const [pg, ys] of eventsOrStubStopsByPage.entries()) {
        conservationFullWidthStops.set(pg, [...ys]);
      }
      for (const [pg, exs] of exhibitProbesByPage.entries()) {
        for (const ex of exs) {
          if (ex.variant === 'full-width') {
            const arr = conservationFullWidthStops.get(pg) ?? [];
            arr.push(ex.yPt);
            conservationFullWidthStops.set(pg, arr);
          }
        }
      }
      const renderedText = extractBodyTextForConservation(
        bboxPages,
        span.openerStartPage,
        span.dossierEndPage,
        layout,
        conservationFullWidthStops
      );

      const blocks =
        irDossier.narrativeBlocks && irDossier.narrativeBlocks.length > 0
          ? irDossier.narrativeBlocks.filter((b) => b.kind === 'paragraph' || b.kind === 'blockquote')
          : irDossier.biographyParagraphs
              .filter((p) => !(p.startsWith('**') && p.endsWith('**')))
              .map((p) => ({ kind: 'paragraph' as const, plainText: p, runs: [] }));

      const expectedAnchorCounts = new Map<string, number>();
      const anchors: Array<{ readonly idx: number; readonly head: string; readonly tail: string }> = [];

      blocks.forEach((blk, idx) => {
        const words = extractParagraphWords(sanitizeNarrativeProseJargon(blk.plainText));
        if (words.length < 4) return;
        // Skip word 0 on dropcap-eligible opening paragraphs because the dropcap initial sits in a separate grid cell
        const headStart = idx === 0 && words.length >= 6 ? 1 : 0;
        const head = words.slice(headStart, Math.min(headStart + 5, words.length)).join(' ');
        const tail = words.slice(Math.max(0, words.length - 5)).join(' ');
        anchors.push({ idx, head, tail });
        if (words.length >= 6) {
          const dupAnchor = words.slice(headStart, Math.min(headStart + 9, words.length)).join(' ');
          expectedAnchorCounts.set(dupAnchor, (expectedAnchorCounts.get(dupAnchor) ?? 0) + 1);
        }
      });

      // Collect legitimate non-narrative companion texts rendered inside this dossier's span
      // (exhibit/portrait/plate captions, provenance lines, events, stub scans) so verbatim reuse
      // of a historic primary quote in both a blockquote and an exhibit caption is not misreported
      // as accidental narrative block duplication.
      const companionTexts: string[] = [];
      if (irDossier.portraitCaption) companionTexts.push(irDossier.portraitCaption);
      if (irDossier.portraitProvenance) companionTexts.push(irDossier.portraitProvenance);
      for (const ex of irDossier.inlineExhibits ?? []) {
        if (ex.caption) companionTexts.push(ex.caption);
        if (ex.provenanceLine) companionTexts.push(ex.provenanceLine);
      }
      for (const pl of irDossier.personExhibitionPlates ?? []) {
        if (pl.title) companionTexts.push(pl.title);
        if (pl.context) companionTexts.push(pl.context);
      }
      for (const ev of irDossier.events) {
        if (ev.titleLabel) companionTexts.push(ev.titleLabel);
        if (ev.description) companionTexts.push(ev.description);
      }
      for (const scan of irDossier.stubContext?.archivalScans ?? []) {
        companionTexts.push(scan);
      }
      for (const cit of irDossier.stubContext?.citedSources ?? []) {
        if (cit.formattedText) companionTexts.push(cit.formattedText);
      }
      const normalizedCompanionTexts = companionTexts
        .map((t) => normalizeTokensForConservation(t).join(' '))
        .filter((t) => t.length > 0);

      for (const a of anchors) {
        const hasHead = renderedText.includes(a.head);
        const hasTail = renderedText.includes(a.tail);
        if (!hasHead || !hasTail) {
          missingParagraphCount += 1;
          violations.push({
            code: 'TEXT_CONSERVATION_MISSING',
            severity: 'error',
            physicalPage: span.openerStartPage,
            ownerId: irDossier.id,
            ownerName: irDossier.displayName,
            message: `Dossier "${irDossier.displayName}" paragraph #${a.idx + 1} missing from PDF text (head=${String(hasHead)}, tail=${String(hasTail)}).`,
            measured: { paragraphIndex: a.idx, anchor: a.head.slice(0, 48) },
          });
        }
      }

      for (const [anchor, expectedCount] of expectedAnchorCounts.entries()) {
        if (anchor.length < 24) continue;
        const companionOccurrences = normalizedCompanionTexts.reduce(
          (sum, text) => sum + countOccurrences(text, anchor),
          0
        );
        const maxExpected = expectedCount + companionOccurrences;
        const observed = countOccurrences(renderedText, anchor);
        if (observed > maxExpected) {
          duplicateParagraphCount += 1;
          violations.push({
            code: 'TEXT_CONSERVATION_DUPLICATE',
            severity: 'error',
            physicalPage: span.openerStartPage,
            ownerId: irDossier.id,
            ownerName: irDossier.displayName,
            message: `Dossier "${irDossier.displayName}" anchor "${anchor.slice(0, 40)}..." appeared ${observed} times (expected ${maxExpected}).`,
            measured: { observed, expectedCount: maxExpected },
          });
        }
      }
    }
  }

  // 8. NGSQ & Tier-1/Tier-2 structural layout assertions
  // 8a. Zero Tier 1 living leaks
  if (input.expectedEdition === 'public') {
    for (const lp of livingUnitProbes) {
      violations.push({
        code: 'TIER1_LIVING_LEAK',
        severity: 'error',
        physicalPage: lp.physPage,
        ownerId: lp.id,
        ownerName: lp.name,
        message: `Tier 1 public edition rendered a living-unit probe on page ${lp.physPage}.`,
        measured: { livingUnitLeak: 1 },
      });
    }
    if (input.expectedVolume) {
      const leakedLiving = input.expectedVolume.chapters
        .flatMap((ch) => ch.people)
        .filter((d) => d.entryKind === 'living_minimal');
      for (const leak of leakedLiving) {
        violations.push({
          code: 'TIER1_LIVING_LEAK',
          severity: 'error',
          physicalPage: 0,
          ownerId: leak.id,
          ownerName: leak.displayName,
          message: `Tier 1 public edition IR volume contains living_minimal entry "${leak.displayName}".`,
          measured: { livingIrLeak: 1 },
        });
      }
      if ((input.expectedVolume.livingLedger?.length ?? 0) > 0) {
        violations.push({
          code: 'TIER1_LIVING_LEAK',
          severity: 'error',
          physicalPage: 0,
          message: `Tier 1 public edition volume contains ${input.expectedVolume.livingLedger?.length ?? 0} livingLedger entries.`,
          measured: { livingLedgerLeak: input.expectedVolume.livingLedger?.length ?? 0 },
        });
      }
    }
  }

  // 8b. Zero duplicate register numbers across probes and expectedVolume
  const seenProbeRegs = new Map<string, { readonly id: string; readonly page: number }>();
  for (const probe of probes) {
    if (
      (probe.kind === 'dossier-opener-start' || probe.kind === 'living-unit') &&
      probe.register &&
      probe.id
    ) {
      const prev = seenProbeRegs.get(probe.register);
      if (prev && prev.id !== probe.id) {
        violations.push({
          code: 'DUPLICATE_REGISTER_NUMBER',
          severity: 'error',
          physicalPage: probe.physPage,
          ownerId: probe.id,
          ownerName: probe.name,
          message: `Duplicate register number "${formatDisplayRegisterNumber(probe.register)}" rendered for "${probe.id}" (previously "${prev.id}" on page ${prev.page}).`,
          measured: { registerNumber: probe.register, previousPage: prev.page },
        });
      } else {
        seenProbeRegs.set(probe.register, { id: probe.id, page: probe.physPage });
      }
    }
  }
  if (input.expectedVolume) {
    const seenIrRegs = new Map<string, string>();
    for (const d of input.expectedVolume.chapters.flatMap((ch) => ch.people)) {
      if (!d.registerNumber) continue;
      const prevId = seenIrRegs.get(d.registerNumber);
      if (prevId && prevId !== d.id) {
        violations.push({
          code: 'DUPLICATE_REGISTER_NUMBER',
          severity: 'error',
          physicalPage: 0,
          ownerId: d.id,
          ownerName: d.displayName,
          message: `Duplicate register number "${formatDisplayRegisterNumber(d.registerNumber)}" in Book IR shared by "${prevId}" and "${d.id}".`,
          measured: { registerNumber: d.registerNumber },
        });
      } else {
        seenIrRegs.set(d.registerNumber, d.id);
      }
    }
  }

  // 8c. Zero orphan blank pages caused by consecutive living units (must share spreads)
  if (input.expectedVolume) {
    const metricByPage = new Map(pageMetrics.map((m) => [m.physicalPage, m]));
    for (const ch of input.expectedVolume.chapters) {
      let run: BookIrPersonDossier[] = [];
      const checkLivingRun = (livingRun: readonly BookIrPersonDossier[]): void => {
        if (livingRun.length < 2) return;
        const unitPages = livingRun
          .map((u) => livingProbeById.get(u.id)?.physPage)
          .filter((pg): pg is number => pg !== undefined);
        const uniquePages = new Set(unitPages);
        if (uniquePages.size === livingRun.length) {
          const allNearEmpty = [...uniquePages].every((pg) => {
            const m = metricByPage.get(pg);
            return m !== undefined && m.verticalFillRatio < 0.28;
          });
          if (allNearEmpty) {
            violations.push({
              code: 'LIVING_UNIT_BLANK_PAGE',
              severity: 'error',
              physicalPage: unitPages[0] ?? 0,
              message: `Consecutive living units (${livingRun.length}) each rendered on an isolated near-blank page instead of sharing a spread.`,
              measured: { livingUnitCount: livingRun.length, distinctPages: uniquePages.size },
            });
          }
        }
      };
      for (const d of ch.people) {
        if (d.entryKind === 'living_minimal') {
          run.push(d);
        } else {
          checkLivingRun(run);
          run = [];
        }
      }
      checkLivingRun(run);
    }
  }

  // 8d. Modern Family Quick Finder presence check
  if (input.expectedVolume?.quickFinder) {
    const hasQuickFinderProbe = probes.some((p) => p.kind === 'page-section' && p.section === 'quick-finder');
    if (!hasQuickFinderProbe) {
      violations.push({
        code: 'QUICK_FINDER_MISSING',
        severity: 'error',
        physicalPage: 0,
        message: 'Expected Volume I Modern Family Quick Finder was not rendered in layout probes.',
        measured: { quickFinderMissing: 1 },
      });
    }
  }

  // 8e. Register-number running header check for NGSQ volumes (clean register numbers without `#`)
  const expectedDisplayRegs = new Set(
    (input.expectedVolume?.chapters ?? [])
      .flatMap((ch) => ch.people)
      .map((p) => p.registerNumber)
      .filter((r): r is string => Boolean(r))
      .map(formatDisplayRegisterNumber)
  );
  if (expectedDisplayRegs.size > 0 && bboxPages.length > 0) {
    const bodyDossierOrLivingPages = pageMetrics.filter(
      (m) =>
        m.role === 'dossier-opener' ||
        m.role === 'dossier-continuation-intermediate' ||
        m.role === 'dossier-continuation-final' ||
        m.role === 'living-spread'
    );
    if (bodyDossierOrLivingPages.length > 0) {
      const bboxByPage = new Map(bboxPages.map((bp) => [bp.physicalPage, bp]));
      const hasAnyRegisterHeader = bodyDossierOrLivingPages.some((m) => {
        const bp = bboxByPage.get(m.physicalPage);
        if (!bp) return false;
        const hdrLines = bp.lines.filter((ln) => ln.yMax <= m.contentTopPt - 2);
        return hdrLines.some((ln) => ln.text.split(/\s+/).some((tok) => expectedDisplayRegs.has(tok)));
      });
      if (!hasAnyRegisterHeader) {
        violations.push({
          code: 'RUNNING_HEADER_REGISTER_MISSING',
          severity: 'error',
          physicalPage: bodyDossierOrLivingPages[0]?.physicalPage ?? 0,
          message: 'NGSQ volume body pages are missing register-number running headers.',
          measured: { checkedBodyPages: bodyDossierOrLivingPages.length },
        });
      }
    }
  }

  const sortedInter = [...intermediateFillRatios].sort((a, b) => a - b);
  const minInter = sortedInter[0] ?? null;
  const p10Inter = percentile(sortedInter, 0.1);
  const p50Inter = percentile(sortedInter, 0.5);
  const maxInterBottomWsPct =
    minInter !== null ? round4(Math.max(0, (1 - Math.min(1, minInter)) * 100)) : null;

  const openerSpills = violations.filter((v) => v.code === 'OPENER_SPILL').length;
  const openerUnderfillWastes = violations.filter((v) => v.code === 'OPENER_UNDERFILL_WASTE').length;
  const sparseIntermediatePages = violations.filter((v) => v.code === 'SPARSE_INTERMEDIATE_PAGE').length;
  const orphanProsePages = violations.filter((v) => v.code === 'ORPHAN_PROSE_PAGE').length;
  const emptyContinuedPages = violations.filter((v) => v.code === 'EMPTY_CONTINUED_PAGE').length;
  const marginBleeds = pageMetrics.reduce((s, p) => s + p.marginBleedCount, 0);
  const gutterBleeds = violations.filter((v) => v.code === 'GUTTER_BLEED').length;
  const hyphenLadders = violations.filter((v) => v.code === 'HYPHEN_LADDER').length;
  const looseJustifiedLines = violations.filter((v) => v.code === 'LOOSE_JUSTIFIED_LINE').length;
  const columnWidowLines = violations.filter((v) => v.code === 'COLUMN_WIDOW_LINE').length;
  const figureOrderViolations = violations.filter((v) => v.code === 'FIGURE_ORDER_VIOLATION').length;
  const tableOrphanRows = violations.filter((v) => v.code === 'TABLE_ORPHAN_ROW').length;
  const bboxOverlaps = pageMetrics.reduce((s, p) => s + p.bboxOverlapCount, 0);
  const strandedHeadings = violations.filter((v) => v.code === 'STRANDED_HEADING').length;
  const orphanedColumnHeadings = violations.filter((v) => v.code === 'ORPHANED_COLUMN_HEADING').length;
  const columnImbalances = violations.filter((v) => v.code === 'COLUMN_IMBALANCE').length;
  const titleLeadingPunctuation = violations.filter((v) => v.code === 'TITLE_LEADING_PUNCTUATION').length;
  const titleLineCollisions = violations.filter((v) => v.code === 'TITLE_LINE_COLLISION').length;
  const brokenCrossRefPunctuation = violations.filter(
    (v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION'
  ).length;
  const captionRawJargon = violations.filter((v) => v.code === 'CAPTION_RAW_JARGON').length;
  const indexOrderViolations = violations.filter((v) => v.code === 'INDEX_ORDER_VIOLATION').length;
  if (!input.expectedVolume) {
    recordRule('TEXT_CONSERVATION', 'skipped');
  }
  const ruleCoverage: Record<string, RuleEvaluationStat> = {};
  for (const [ruleName, counts] of [...ruleStats.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    ruleCoverage[ruleName] = { evaluated: counts.evaluated, skipped: counts.skipped };
  }
  const errorCount = violations.filter((v) => v.severity === 'error').length;
  const warningCount = violations.filter((v) => v.severity === 'warning').length;

  return {
    trimPreset: input.trimPreset,
    totalPages,
    dossierCount: dossiers.length,
    openerSpills,
    openerUnderfillWastes,
    sparseIntermediatePages,
    orphanProsePages,
    emptyContinuedPages,
    intermediatePageCount: sortedInter.length,
    minIntermediateFillRatio: minInter,
    p10IntermediateFillRatio: p10Inter,
    p50IntermediateFillRatio: p50Inter,
    maxIntermediateBottomWhitespacePct: maxInterBottomWsPct,
    marginBleeds,
    gutterBleeds,
    hyphenLadders,
    looseJustifiedLines,
    columnWidowLines,
    figureOrderViolations,
    tableOrphanRows,
    bboxOverlaps,
    strandedHeadings,
    orphanedColumnHeadings,
    columnImbalances,
    titleLeadingPunctuation,
    titleLineCollisions,
    brokenCrossRefPunctuation,
    captionRawJargon,
    indexOrderViolations,
    textConservationOk: missingParagraphCount === 0 && duplicateParagraphCount === 0,
    missingParagraphCount,
    duplicateParagraphCount,
    errorCount,
    warningCount,
    passed: errorCount === 0,
    violations,
    dossiers,
    pages: pageMetrics,
    ruleCoverage,
  };
}

/**
 * Formats a LayoutScorecard into a concise Markdown summary table for reports and CI logs.
 */
export function formatLayoutScorecardMarkdown(scorecard: LayoutScorecard, title?: string): string {
  const fmtPct = (ratio: number | null): string => (ratio === null ? 'n/a' : `${(ratio * 100).toFixed(1)}%`);
  const lines: string[] = [];
  if (title) {
    lines.push(`### ${title}`);
    lines.push('');
  }
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Trim preset | \`${scorecard.trimPreset}\` |`);
  lines.push(`| Status | ${scorecard.passed ? 'PASS' : `FAIL (${scorecard.errorCount} errors)`} |`);
  lines.push(`| Total pages | ${scorecard.totalPages} |`);
  lines.push(`| Dossiers | ${scorecard.dossierCount} |`);
  lines.push(`| Opener spills | ${scorecard.openerSpills} |`);
  lines.push(`| Opener underfill wastes (> 35% void) | ${scorecard.openerUnderfillWastes} |`);
  lines.push(`| Intermediate pages | ${scorecard.intermediatePageCount} |`);
  lines.push(`| Sparse intermediate pages (< 78% fill) | ${scorecard.sparseIntermediatePages} |`);
  lines.push(
    `| Min / P10 / P50 intermediate fill | ${fmtPct(scorecard.minIntermediateFillRatio)} / ${fmtPct(scorecard.p10IntermediateFillRatio)} / ${fmtPct(scorecard.p50IntermediateFillRatio)} |`
  );
  lines.push(
    `| Max intermediate bottom whitespace | ${scorecard.maxIntermediateBottomWhitespacePct === null ? 'n/a' : `${scorecard.maxIntermediateBottomWhitespacePct.toFixed(1)}%`} |`
  );
  lines.push(`| Orphan prose pages | ${scorecard.orphanProsePages} |`);
  lines.push(`| Empty continued pages | ${scorecard.emptyContinuedPages} |`);
  lines.push(`| Stranded headings | ${scorecard.strandedHeadings} |`);
  lines.push(`| Orphaned Column-1 headings | ${scorecard.orphanedColumnHeadings} |`);
  lines.push(`| Column imbalances (< 30% ratio) | ${scorecard.columnImbalances} |`);
  lines.push(`| Title leading punctuation | ${scorecard.titleLeadingPunctuation} |`);
  lines.push(`| Title line collisions | ${scorecard.titleLineCollisions} |`);
  lines.push(`| Broken cross-reference punctuation | ${scorecard.brokenCrossRefPunctuation} |`);
  lines.push(`| Raw caption/text jargon | ${scorecard.captionRawJargon} |`);
  lines.push(`| Index order violations | ${scorecard.indexOrderViolations} |`);
  lines.push(`| Margin bleeds | ${scorecard.marginBleeds} |`);
  lines.push(`| Gutter bleeds | ${scorecard.gutterBleeds} |`);
  lines.push(`| Hyphen ladders | ${scorecard.hyphenLadders} |`);
  lines.push(`| Loose justified lines | ${scorecard.looseJustifiedLines} |`);
  lines.push(`| Column widow lines | ${scorecard.columnWidowLines} |`);
  lines.push(`| Figure order violations | ${scorecard.figureOrderViolations} |`);
  lines.push(`| Table orphan rows | ${scorecard.tableOrphanRows} |`);
  lines.push(`| BBox overlaps | ${scorecard.bboxOverlaps} |`);
  lines.push(
    `| Text conservation | ${scorecard.textConservationOk ? 'OK (100%)' : `FAIL (${scorecard.missingParagraphCount} missing, ${scorecard.duplicateParagraphCount} dup)`} |`
  );

  const coverageEntries = Object.entries(scorecard.ruleCoverage);
  if (coverageEntries.length > 0) {
    lines.push('');
    lines.push('#### Rule Evaluation Coverage');
    lines.push('| Rule | Evaluated | Skipped |');
    lines.push('| --- | --- | --- |');
    for (const [ruleName, stat] of coverageEntries) {
      lines.push(`| \`${ruleName}\` | ${stat.evaluated} | ${stat.skipped} |`);
    }
  }

  if (scorecard.violations.length > 0) {
    lines.push('');
    lines.push('#### Violations (first 20)');
    for (const v of scorecard.violations.slice(0, 20)) {
      lines.push(`- \`[${v.code}]\` p.${v.physicalPage}: ${v.message}`);
    }
  }
  return lines.join('\n');
}
