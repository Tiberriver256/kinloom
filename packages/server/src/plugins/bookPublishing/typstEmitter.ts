import {
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrCropInsets,
  type BookIrEventItem,
  type BookIrExhibitionPlateCard,
  type BookIrIndexTarget,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrKinLink,
  type BookIrNarrativeBlock,
  type BookIrPersonDossier,
  type BookIrStubSegment,
  type BookIrVolume,
  renderKinloomMarkPaths,
} from '@kinloom/core';
import {
  formatBindingProse,
  formatPaperStockProse,
  pluralize,
  toRomanLower,
  typographize,
} from './bookFormatting.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  computeInsideGutterIn,
  INTERIOR_BLEED_IN,
  roundToThousandth,
} from './geometry.js';
import type { BookBindingStyle, BookPaperStock, BookTrimPresetId } from './types.js';

export interface TypstEmitOptions {
  readonly trimPreset: BookTrimPresetId;
  readonly binding?: BookBindingStyle | undefined;
  readonly paperStock?: BookPaperStock | undefined;
  /**
   * Optional resolver mapping an archive media path (e.g. `/media/portraits/lincoln.jpg`)
   * to a root-relative file path inside Typst's `--root` directory (e.g. `/media/portraits/lincoln.jpg`).
   * When omitted or returning `null`, raster portraits and photo plates degrade gracefully
   * while vector SVG timelines, pedigree charts, migration maps, and crests always render.
   */
  readonly resolveMediaPath?: ((mediaFile: string) => string | null) | undefined;
  /** Optional Pass-2 exact Roman folios keyed by chart code (e.g. `{ "Chart 1": "viii" }`). */
  readonly resolvedChartFolios?: Readonly<Record<string, string>> | undefined;
  /** Optional Pass-2 exact Arabic dossier start pages keyed by person ID (e.g. `{ "per_abraham_lincoln": 2 }`). */
  readonly resolvedPersonPages?: Readonly<Record<string, number>> | undefined;
  /** Optional Pass-2 exact normalized page count so inside gutter matches physical spine thickness. */
  readonly actualPageCount?: number | undefined;
  /** Optional POD ruled Family Notes & Provenance Ledger leaves to reach 24-page hardcover minimum. */
  readonly padLedgerPages?: number | undefined;
  /** Optional final blind verso pad leaf so total PDF page count is strictly even. */
  readonly padEvenVerso?: boolean | undefined;
}

export interface TypstPageMapEntry {
  readonly val?: {
    readonly kind?: string;
    readonly id?: string;
    readonly code?: string;
  };
  readonly bodyPage?: number;
  readonly physicalPage?: number;
  readonly numbering?: string | null;
}

/**
 * Parses the `<kinloom-page-map>` metadata array extracted from Pass 1 (`typst eval` / `typst query`)
 * into exact chart Roman folios and person Arabic dossier page numbers for Pass 2 SVG injection.
 */
export function parseTypstPageMapEntries(entries: unknown): {
  readonly chartFolios: Record<string, string>;
  readonly personPages: Record<string, number>;
} {
  const chartFolios: Record<string, string> = {};
  const personPages: Record<string, number> = {};
  if (!Array.isArray(entries)) {
    return { chartFolios, personPages };
  }
  for (const raw of entries) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as TypstPageMapEntry;
    const kind = item.val?.kind;
    const bodyPage = typeof item.bodyPage === 'number' && item.bodyPage > 0 ? item.bodyPage : null;
    if (!bodyPage) continue;
    if (kind === 'chart' && typeof item.val?.code === 'string') {
      chartFolios[item.val.code] = item.numbering === 'i' ? toRomanLower(bodyPage) : String(bodyPage);
    } else if (kind === 'person' && typeof item.val?.id === 'string') {
      if (personPages[item.val.id] === undefined) {
        personPages[item.val.id] = bodyPage;
      }
    }
  }
  return { chartFolios, personPages };
}

/**
 * Resolves `{{CHART_PG:...}}` and `{{PG:...}}` cross-reference tokens inside Pedigree Chart SVGs,
 * stripping any unresolved tokens cleanly so raw curly-brace placeholders never appear in output.
 */
export function resolvePedigreeSvgTokens(
  rawSvg: string,
  chartFolios?: Readonly<Record<string, string>>,
  personPages?: Readonly<Record<string, number>>
): string {
  let resolved = rawSvg.replace(
    /\{\{CHART_PG:([^}]+)\}\}–\{\{CHART_PG:([^}]+)\}\}/g,
    (_m, c1: string, c2: string) => {
      const f1 = chartFolios?.[c1];
      const f2 = chartFolios?.[c2];
      if (f1 && f2) {
        return f1 === f2 ? `p.\u00A0${f1}` : `pp.\u00A0${f1}–${f2}`;
      }
      return '';
    }
  );
  resolved = resolved.replace(/\{\{CHART_PG:([^}]+)\}\}/g, (_m, code: string) => {
    const f = chartFolios?.[code];
    return f ? `p.\u00A0${f}` : '';
  });
  resolved = resolved.replace(/\{\{PG:([^}]+)\}\}/g, (_m, personId: string) => {
    const pg = personPages?.[personId];
    return pg ? `p.\u00A0${pg}` : '';
  });
  return resolved.replace(/\s*\(\s*\)/g, '');
}

export function escapeTypst(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return String(raw)
    .replaceAll('\u2122', '')
    .replaceAll('\u00ae', '')
    .replaceAll('\\', '\\\\')
    .replaceAll('/', '\\/')
    .replaceAll('#', '\\#')
    .replaceAll('$', '\\$')
    .replaceAll('@', '\\@')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('`', '\\`')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('~', '\\~')
    .replaceAll('=', '\\=')
    .replace(/(\d)\.(?=\s|$)/g, '$1\\.')
    .replace(/^([+-])(?=\s)/gm, '\\$1')
    .replaceAll(' — ', '\u2060\u2009\u2060—\u2009')
    .replace(/(\d)–(\d)/g, '$1\u2060–\u2060$2')
    .replace(
      /\b(RG|Roll|ED|Vol\.|Vols\.|p\.|pp\.|No\.|Nos\.|Fig\.|Figs\.|Chart|Plate)\s+(?=[0-9IVXLCDM])/g,
      '$1\u00A0'
    )
    .replace(/(\b\d+)-([A-Z]\b)/g, '$1\u2011$2');
}

function preventWidowWords(raw: string): string {
  return raw.trim().replace(/\s+(\S+)$/, '\u00A0$1');
}

function bindTrailingParentheticalMarkup(escapedMarkup: string): string {
  return escapedMarkup.replace(/\s+(\([^()]+\))$/, ' #box[$1]');
}

function escapeTypstPathLiteral(raw: string): string {
  return raw.replaceAll('\\', '/').replaceAll('"', '\\"');
}

export function escapeTypstString(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return String(raw)
    .replaceAll('\u2122', '')
    .replaceAll('\u00ae', '')
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

function encodeSvgBytesExpr(svg: string): string {
  const escaped = svg
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '')
    .replaceAll('\n', '\\n');
  return `bytes("${escaped}")`;
}

function buildKinloomMarkSvg(primaryColor: string, accentColor: string, sizePx = 24): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 24 24" fill="none">${renderKinloomMarkPaths(primaryColor, accentColor)}</svg>`;
}

function safeLabelId(prefix: string, rawId: string): string {
  const clean = rawId.replace(/[^A-Za-z0-9_-]/g, '_');
  if (clean === rawId && clean.length > 0) {
    return `${prefix}-${clean}`;
  }
  let hash = 2166136261;
  for (let i = 0; i < rawId.length; i += 1) {
    hash ^= rawId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${prefix}-${clean || 'id'}-${(hash >>> 0).toString(16).slice(0, 6)}`;
}

function unescapeHtmlEntities(raw: string): string {
  return raw
    .replaceAll('&nbsp;', '\u00A0')
    .replaceAll('&#160;', '\u00A0')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
}

function renderCitationHtmlToTypst(formattedHtml: string | undefined, fallbackText: string): string {
  if (!formattedHtml?.includes('<em>')) {
    return escapeTypst(unescapeHtmlEntities((formattedHtml || fallbackText).replace(/<[^>]+>/g, '')));
  }
  const parts: string[] = [];
  const emRe = /<em>([\s\S]*?)<\/em>/gi;
  let cursor = 0;
  for (const m of formattedHtml.matchAll(emRe)) {
    const idx = m.index ?? 0;
    if (idx > cursor) {
      const plain = unescapeHtmlEntities(formattedHtml.slice(cursor, idx).replace(/<[^>]+>/g, ''));
      if (plain) parts.push(escapeTypst(plain));
    }
    const italicInner = unescapeHtmlEntities((m[1] ?? '').replace(/<[^>]+>/g, ''));
    if (italicInner) {
      parts.push(`#emph[${escapeTypst(italicInner)}]`);
    }
    cursor = idx + m[0].length;
  }
  if (cursor < formattedHtml.length) {
    const tail = unescapeHtmlEntities(formattedHtml.slice(cursor).replace(/<[^>]+>/g, ''));
    if (tail) parts.push(escapeTypst(tail));
  }
  return parts.join('');
}

function formatHyperlinkedCitationsTypst(nums: readonly number[]): string {
  if (nums.length === 0) {
    return '';
  }
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const ranges: Array<{ readonly start: number; readonly end: number }> = [];
  let start = sorted[0] ?? 1;
  let prev = start;
  for (let i = 1; i < sorted.length; i += 1) {
    const n = sorted[i] ?? prev;
    if (n === prev + 1) {
      prev = n;
    } else {
      ranges.push({ start, end: prev });
      start = n;
      prev = n;
    }
  }
  ranges.push({ start, end: prev });

  const items = ranges.map(({ start: s, end: e }) => {
    const startLbl = safeLabelId('endnote', String(s));
    if (s === e) {
      return `#kin-endnote-link("${startLbl}", "${s}")`;
    }
    const endLbl = safeLabelId('endnote', String(e));
    return `#kin-endnote-link("${startLbl}", "${s}")–#kin-endnote-link("${endLbl}", "${e}")`;
  });
  return `#kin-cite[${items.join(',#h(0.08em)')}]`;
}

function formatExhibitNotesTypst(nums: readonly number[]): string {
  if (nums.length === 0) {
    return '';
  }
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const word = sorted.length === 1 ? 'NOTE' : 'NOTES';
  const links = sorted.map((n) => {
    const targetLbl = safeLabelId('endnote', String(n));
    return `#kin-endnote-link("${targetLbl}", "${n}")`;
  });
  return `#"\u00A0"#kin-middot#" "#text(fill: kicker)[${word}\u00A0${links.join(', ')}]`;
}

function formatCropExprTypst(cropInsets?: BookIrCropInsets, fallbackUniform = 0.0): string {
  if (
    cropInsets &&
    (cropInsets.top > 0 || cropInsets.right > 0 || cropInsets.bottom > 0 || cropInsets.left > 0)
  ) {
    return `(top: ${cropInsets.top}, right: ${cropInsets.right}, bottom: ${cropInsets.bottom}, left: ${cropInsets.left})`;
  }
  if (fallbackUniform > 0) {
    return String(fallbackUniform);
  }
  return 'none';
}

const PLATE_ITALIC_TITLES_RE =
  /(Evening Star|Chronicling America|New York Times|Illinois State Journal|Sangamo Journal|Chicago Tribune|History of the Town of Hingham|History of Fayette County)/g;

function renderStyledPlateTextTypst(raw: string): string {
  const parts = raw.split(PLATE_ITALIC_TITLES_RE);
  if (parts.length <= 1) {
    return escapeTypst(raw);
  }
  return parts.map((seg, idx) => (idx % 2 === 1 ? `#emph[${escapeTypst(seg)}]` : escapeTypst(seg))).join('');
}

interface TrimLayoutConfig {
  readonly preset: BookTrimPresetId;
  readonly isLandscape: boolean;
  readonly isNarrowPortrait: boolean;
  readonly isMediumWidth: boolean;
  readonly isCompactHeight: boolean;
  readonly isTallPortrait: boolean;
  readonly pageWidthIn: number;
  readonly pageHeightIn: number;
  readonly topMarginIn: number;
  readonly bottomMarginIn: number;
  readonly innerMarginIn: number;
  readonly outerMarginIn: number;
  readonly railWidthIn: number;
  readonly railGapIn: number;
  readonly bodyFontPt: number;
  readonly gazetteerCols: 2 | 3;
  readonly indexCols: 2 | 3;
  readonly endnoteCols: 1 | 2;
  readonly continuationCols: 1 | 2;
  readonly rosterCols: 2 | 3;
  readonly milestoneCols: 2 | 3;
}

interface HitAnchorRegistry {
  nextCounter: number;
  readonly placeHitLabelsByPlaceId: Map<string, string[]>;
  readonly placeHitSourcePersonsByPlaceId: Map<string, Set<string>>;
  readonly personMentionLabelsByPersonId: Map<string, string[]>;
  readonly personMentionSourcePersonsByTargetId: Map<string, Set<string>>;
  emitPlaceHits: (placeIds: readonly string[] | undefined, sourcePersonId?: string) => string;
  emitPersonMentionHits: (personIds: readonly string[] | undefined, selfPersonId: string) => string;
}

function createHitAnchorRegistry(): HitAnchorRegistry {
  const placeHitLabelsByPlaceId = new Map<string, string[]>();
  const placeHitSourcePersonsByPlaceId = new Map<string, Set<string>>();
  const personMentionLabelsByPersonId = new Map<string, string[]>();
  const personMentionSourcePersonsByTargetId = new Map<string, Set<string>>();
  const registry: HitAnchorRegistry = {
    nextCounter: 1,
    placeHitLabelsByPlaceId,
    placeHitSourcePersonsByPlaceId,
    personMentionLabelsByPersonId,
    personMentionSourcePersonsByTargetId,
    emitPlaceHits(placeIds, sourcePersonId) {
      if (!placeIds || placeIds.length === 0) return '';
      const unique = [...new Set(placeIds)];
      const tags: string[] = [];
      for (const plId of unique) {
        const lbl = `plhit-${registry.nextCounter}`;
        registry.nextCounter += 1;
        const arr = placeHitLabelsByPlaceId.get(plId) ?? [];
        arr.push(lbl);
        placeHitLabelsByPlaceId.set(plId, arr);
        if (sourcePersonId) {
          const srcSet = placeHitSourcePersonsByPlaceId.get(plId) ?? new Set<string>();
          srcSet.add(sourcePersonId);
          placeHitSourcePersonsByPlaceId.set(plId, srcSet);
        }
        tags.push(`#metadata(none) <${lbl}>`);
      }
      return tags.join('');
    },
    emitPersonMentionHits(personIds, selfPersonId) {
      if (!personIds || personIds.length === 0) return '';
      const unique = [...new Set(personIds)].filter((pid) => pid !== selfPersonId);
      const tags: string[] = [];
      for (const pid of unique) {
        const lbl = `perhit-${registry.nextCounter}`;
        registry.nextCounter += 1;
        const arr = personMentionLabelsByPersonId.get(pid) ?? [];
        arr.push(lbl);
        personMentionLabelsByPersonId.set(pid, arr);
        if (selfPersonId) {
          const srcSet = personMentionSourcePersonsByTargetId.get(pid) ?? new Set<string>();
          srcSet.add(selfPersonId);
          personMentionSourcePersonsByTargetId.set(pid, srcSet);
        }
        tags.push(`#metadata(none) <${lbl}>`);
      }
      return tags.join('');
    },
  };
  return registry;
}

function resolveTrimLayout(preset: BookTrimPresetId, estimatedPages = 120): TrimLayoutConfig {
  const spec = BOOK_TRIM_PRESETS[preset];
  const isLandscape = spec.trimWidthIn > spec.trimHeightIn;
  const isNarrowPortrait = spec.trimWidthIn <= 6.8;
  const isMediumWidth = spec.trimWidthIn <= 8.8;
  const isCompactHeight = spec.trimHeightIn <= 7.5;
  const isTallPortrait = !isNarrowPortrait && spec.trimHeightIn >= 10.0;

  const insideGutterIn = computeInsideGutterIn(estimatedPages);
  const rawInner = Math.max(insideGutterIn, isNarrowPortrait ? 0.74 : isCompactHeight ? 0.8 : 0.875);
  const rawOuter = isNarrowPortrait ? 0.54 : isCompactHeight ? 0.66 : isMediumWidth ? 0.68 : 0.825;
  const rawTop = isCompactHeight ? 0.81 : isNarrowPortrait ? 0.81 : 0.84;
  const rawBottom = isCompactHeight ? 0.82 : isNarrowPortrait ? 0.83 : 0.94;

  return {
    preset,
    isLandscape,
    isNarrowPortrait,
    isMediumWidth,
    isCompactHeight,
    isTallPortrait,
    pageWidthIn: roundToThousandth(spec.trimWidthIn + 2 * INTERIOR_BLEED_IN),
    pageHeightIn: roundToThousandth(spec.trimHeightIn + 2 * INTERIOR_BLEED_IN),
    topMarginIn: roundToThousandth(INTERIOR_BLEED_IN + rawTop),
    bottomMarginIn: roundToThousandth(INTERIOR_BLEED_IN + rawBottom),
    innerMarginIn: roundToThousandth(INTERIOR_BLEED_IN + rawInner),
    outerMarginIn: roundToThousandth(INTERIOR_BLEED_IN + rawOuter),
    railWidthIn: isNarrowPortrait ? 1.42 : isCompactHeight ? 2.04 : isMediumWidth ? 2.22 : 2.64,
    railGapIn: isNarrowPortrait ? 0.14 : isCompactHeight ? 0.2 : isMediumWidth ? 0.24 : 0.28,
    bodyFontPt: isNarrowPortrait ? 9.25 : isCompactHeight ? 9.4 : 9.9,
    gazetteerCols: spec.trimWidthIn <= 9.2 ? 2 : 3,
    indexCols: isCompactHeight ? 3 : spec.trimWidthIn <= 9.2 ? 2 : 3,
    endnoteCols: isNarrowPortrait ? 1 : 2,
    continuationCols: isNarrowPortrait ? 1 : 2,
    rosterCols: isNarrowPortrait ? 2 : 3,
    milestoneCols: isNarrowPortrait ? 2 : 3,
  };
}

function emitTypstPreamble(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  layout: TrimLayoutConfig
): string {
  const titleStrEsc = escapeTypstString(volume.volumeTitle);
  const authorStrEsc = escapeTypstString(ir.familyName);
  const bookTitleMarkup = escapeTypst(volume.volumeTitle.toUpperCase());
  const pillWidthPt = layout.isNarrowPortrait ? '41pt' : '48pt';
  const pillFontPt = layout.isNarrowPortrait ? '5.5pt' : '5.9pt';

  return `// Generated by Kinloom Unified Single-IR Typst Engine v${ir.engineVersion}
// Content Hash: ${ir.contentHash}
#let paper = rgb("#FCF9F2")
#let mat = rgb("#F3EFE6")
#let navy = rgb("#1B2A4A")
#let ink = rgb("#1A1D23")
#let muted = rgb("#5C5549")
#let kicker = rgb("#8A6B3E")
#let gold = rgb("#B08D57")
#let rule = rgb("#D4C8B4")
#let rule-soft = rgb("#E5DEC9")
#let badge-border = rgb("#C8C1B4")

#let serif-font = ("Caladea", "Liberation Serif", "DejaVu Serif", "Noto Serif")
#let mono-font = ("DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono")

#let sec-state = state("kinloom-section", "")
#let mode-state = state("kinloom-mode", "normal")
#let set-sec(title) = {
  sec-state.update(title)
  [#metadata(title) <kinloom-page-sec>]
}

#let kin-middot = context { let tr = text.tracking; box(inset: (x: 0.14em + tr))[#text(style: "normal", tracking: 0pt)[·]] }

#let orn-diamond-rule() = align(center)[
  #box(baseline: 0pt)[
    #grid(
      columns: (34pt, 5pt, 34pt),
      column-gutter: 7pt,
      align: (right + horizon, center + horizon, left + horizon),
      line(length: 34pt, stroke: 0.85pt + gold),
      rotate(45deg)[#rect(width: 4.2pt, height: 4.2pt, fill: gold, stroke: none)],
      line(length: 34pt, stroke: 0.85pt + gold),
    )
  ]
]

#let recto-break() = {
  [#metadata(none) <kinloom-pre-recto>]
  pagebreak(to: "odd")
  [#metadata(none) <kinloom-post-recto>]
}

#let is-auto-blank-verso(p) = {
  if not calc.even(p) { return false }
  let prev-marks = query(<kinloom-pre-recto>).filter(m => m.location().page() == p - 1)
  if prev-marks.len() == 0 { return false }
  let next-marks = query(<kinloom-post-recto>).filter(m => m.location().page() == p + 1)
  next-marks.len() > 0
}

#let conf-pill(tier, lbl) = {
  let bg = if tier == "confirmed" { rgb("#EEF3EF") } else if tier == "inferred" { rgb("#F6F0E4") } else { rgb("#F6ECE8") }
  let bar = if tier == "confirmed" { rgb("#2D5A4C") } else if tier == "inferred" { rgb("#9C712B") } else { rgb("#8C4A32") }
  let fg = if tier == "confirmed" { rgb("#204237") } else if tier == "inferred" { rgb("#6E4E1B") } else { rgb("#6E3622") }
  box(
    width: ${pillWidthPt},
    fill: bg,
    inset: (x: 3.5pt, y: 2.1pt),
    stroke: (bottom: 1.05pt + bar),
    baseline: 1pt,
  )[#align(center)[#text(font: serif-font, size: ${pillFontPt}, weight: "semibold", tracking: 0.08em, fill: fg)[#upper(lbl)]]]
}

#let rail-label(txt) = block(sticky: true, above: 8pt, below: 4pt, width: 100%)[
  #stack(
    dir: ttb,
    spacing: 3.2pt,
    text(font: serif-font, size: 7.0pt, tracking: 0.14em, fill: kicker)[#upper(txt)],
    line(length: 100%, stroke: 0.45pt + rule),
  )
]

#let kin-cite(body) = [#sym.wj#box(height: 0pt)[#h(0.06em)#super(typographic: false, size: 0.66em, baseline: -0.38em)[#text(style: "normal", weight: "regular", fill: kicker)[#body]]]]

#let kin-endnote-link(lbl-name, txt) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    link(matches.first().location())[#txt]
  } else {
    [#txt]
  }
}

#let kin-person-ref(lbl-name) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    let loc = matches.first().location()
    let pg = counter(page).at(loc).first()
    box[#link(loc)[#text(font: serif-font, size: 7.4pt, fill: kicker)[#emph[p.]#h(0.15em)#strong[#pg]]]]
  }
}

#let kin-page-ref(lbl-name, prefix: "p.\u{00A0}") = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    let loc = matches.first().location()
    let pg = counter(page).at(loc).first()
    let fmt = loc.page-numbering()
    let disp = if fmt != none { numbering(fmt, pg) } else { str(pg) }
    box[#link(loc)[#prefix#disp]]
  }
}

#let kin-fit-svg(data, max-h) = layout(avail => {
  let probe = image(data, format: "svg", width: avail.width)
  let dim = measure(probe)
  if dim.height > max-h and max-h > 40pt {
    align(center)[#image(data, format: "svg", height: max-h)]
  } else {
    probe
  }
})

#let kin-tight-art(path, max-w, max-h, frame-inset: 1.5pt, crop: none) = layout(avail => {
  let ct = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("top", default: 0.0) } else { float(crop) }
  let cr = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("right", default: 0.0) } else { float(crop) }
  let cb = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("bottom", default: 0.0) } else { float(crop) }
  let cl = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("left", default: 0.0) } else { float(crop) }
  let dim = measure(image(path, height: 100pt))
  let raw-ar = if dim.height > 0pt { dim.width / dim.height } else { 1.0 }
  let vis-w-frac = calc.max(0.2, 1.0 - cl - cr)
  let vis-h-frac = calc.max(0.2, 1.0 - ct - cb)
  let ar = raw-ar * (vis-w-frac / vis-h-frac)
  let resolved-w = if type(max-w) == ratio {
    avail.width * max-w
  } else if type(max-w) == relative {
    avail.width * max-w.ratio + max-w.length
  } else {
    calc.min(avail.width, max-w)
  }
  let lim-w = calc.max(20pt, resolved-w - 2 * frame-inset - 1pt)
  let lim-h = calc.max(20pt, max-h - 2 * frame-inset - 1pt)
  let fit-w = calc.min(lim-w, lim-h * ar)
  let fit-h = fit-w / ar
  let has-crop = ct > 0.0 or cr > 0.0 or cb > 0.0 or cl > 0.0
  let art = if has-crop {
    let full-w = fit-w / vis-w-frac
    let full-h = fit-h / vis-h-frac
    box(width: fit-w, height: fit-h, clip: true)[
      #place(top + left, dx: -full-w * cl, dy: -full-h * ct)[
        #image(path, width: full-w, height: full-h)
      ]
    ]
  } else {
    image(path, width: fit-w, height: fit-h)
  }
  box(fill: paper, stroke: 0.45pt + badge-border, inset: frame-inset)[#art]
})

#let dossier-banner(title-node, meta-node) = block(sticky: true, above: 0pt, below: 7.5pt, width: 100%)[
  #layout(avail => {
    let tw = measure(title-node).width
    let mw = measure(meta-node).width
    if tw + mw + 12pt <= avail.width {
      grid(
        columns: (1fr, auto),
        column-gutter: 8pt,
        align: (left + bottom, right + bottom),
        title-node,
        meta-node,
      )
    } else {
      title-node
      v(5pt)
      meta-node
    }
    v(4pt)
    line(length: 100%, stroke: 0.75pt + navy)
  })
]

#let kin-balanced-cols(n, gutter: 0.28in, items, keep-with-next-flags: none) = layout(avail => {
  if items.len() == 0 { return }
  if n <= 1 or items.len() == 1 {
    items.join()
    return
  }
  let col-w = (avail.width - (n - 1) * gutter) / n
  let hs = items.map(it => measure(block(width: col-w)[#it]).height)
  let total-h = hs.fold(0pt, (acc, x) => acc + x)
  let cols = ()
  let start = 0
  let rem-h = total-h
  for c in range(0, n) {
    let cols-left = n - c
    if cols-left <= 1 or start >= items.len() {
      let slice = if start < items.len() { items.slice(start) } else { () }
      cols.push(slice)
      start = items.len()
    } else {
      let target = rem-h / cols-left
      let acc = 0pt
      let best-end = start + 1
      let max-end = items.len() - (cols-left - 1)
      for k in range(start, max-end) {
        let h-k = hs.at(k)
        let is-sticky = if keep-with-next-flags != none and k < keep-with-next-flags.len() {
          keep-with-next-flags.at(k)
        } else {
          false
        }
        if k > start and acc + h-k > target and ((acc + h-k) - target > target - acc) {
          break
        }
        acc += h-k
        best-end = k + 1
        if not is-sticky and acc >= target {
          break
        }
      }
      while best-end > start + 1 and keep-with-next-flags != none and best-end - 1 < keep-with-next-flags.len() and keep-with-next-flags.at(best-end - 1) {
        best-end -= 1
      }
      if best-end == start + 1 and keep-with-next-flags != none and start < keep-with-next-flags.len() and keep-with-next-flags.at(start) and start + 2 <= max-end {
        best-end = start + 2
      }
      let used = hs.slice(start, best-end).fold(0pt, (a, b) => a + b)
      rem-h = calc.max(0pt, rem-h - used)
      cols.push(items.slice(start, best-end))
      start = best-end
    }
  }
  grid(
    columns: (1fr,) * n,
    column-gutter: gutter,
    align: left + top,
    ..cols.map(col-items => [#col-items.join()]),
  )
})

#let kin-toc-row(lbl-name, title-content, num-prefix: none, meta-note: none, sub-note: none) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    let loc = matches.first().location()
    let pg = counter(page).at(loc).first()
    let fmt = loc.page-numbering()
    let folio = if fmt != none { numbering(fmt, pg) } else { str(pg) }
    block(above: 0pt, below: if sub-note != none { 6.2pt } else { 4.8pt }, width: 100%)[
      #set par(justify: false, leading: 0.42em, first-line-indent: 0pt)
      #set text(hyphenate: false)
      #link(loc)[
        #grid(
          columns: if num-prefix != none { (22pt, 1fr, 24pt) } else { (1fr, 24pt) },
          column-gutter: 5pt,
          align: (x, _) => if num-prefix != none {
            if x == 0 { left + top } else if x == 2 { right + bottom } else { left + bottom }
          } else {
            if x == 1 { right + bottom } else { left + bottom }
          },
          ..if num-prefix != none {
            (text(font: serif-font, size: 8.4pt, fill: kicker, tracking: 0.06em)[#num-prefix],)
          } else { () },
          box(width: 100%)[
            #text(size: 9.6pt, fill: ink)[#title-content]
            #if meta-note != none {
              h(4pt)
              box[#text(size: 8.2pt, style: "italic", fill: muted)[(#meta-note)]]
            }
            #h(10pt, weak: true)
            #box(width: 1fr, align(right, repeat(text(size: 8pt, fill: rule)[#h(2.2pt).])))
          ],
          text(font: serif-font, size: 9.4pt, weight: "semibold", number-width: "tabular", fill: navy)[#folio],
        )
      ]
      #if sub-note != none {
        pad(left: if num-prefix != none { 27pt } else { 0pt }, top: 1.5pt)[
          #text(size: 8.1pt, style: "italic", fill: muted)[#sub-note]
        ]
      }
    ]
  }
}

#let kin-gazetteer-refs(hit-labels) = context {
  let pgs = ()
  let loc-map = (:)
  for lbl in hit-labels {
    let m = query(label(lbl))
    if m.len() > 0 {
      let loc = m.first().location()
      let pg = counter(page).at(loc).first()
      pgs.push(pg)
      if str(pg) not in loc-map {
        loc-map.insert(str(pg), loc)
      }
    }
  }
  let sorted = pgs.sorted().dedup()
  if sorted.len() == 0 { return }
  let ranges = ()
  let s = sorted.first()
  let prev = s
  for i in range(1, sorted.len()) {
    let cur = sorted.at(i)
    if cur == prev + 1 {
      prev = cur
    } else {
      ranges.push((s, prev))
      s = cur
      prev = cur
    }
  }
  ranges.push((s, prev))
  let prefix = if sorted.len() == 1 and ranges.first().at(0) == ranges.first().at(1) { [See p.\u{00A0}] } else { [See pp.\u{00A0}] }
  let formatted = ranges.map(r => {
    let rs = r.at(0)
    let re = r.at(1)
    let txt = if rs == re { str(rs) } else { str(rs) + "–" + str(re) }
    let target = loc-map.at(str(rs), default: none)
    if target != none { box[#link(target)[#txt]] } else { box[#txt] }
  }).join([, ])
  block(above: 3pt, below: 0pt)[#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.4pt, style: "italic", fill: kicker, hyphenate: false)[#prefix#formatted]]]
}

#let kin-index-entry(term-content, principal-spans, principal-gaz, mention-labels, row-below: 3.4pt) = context {
  let all-pgs = ()
  let prin-pgs = ()
  let loc-map = (:)

  for sp in principal-spans {
    let pstart = sp.at(0)
    let pend = sp.at(1)
    if pstart != "" and pend != "" {
      let ms = query(label(pstart))
      let me = query(label(pend))
      if ms.len() > 0 {
        let loc-s = ms.first().location()
        let pg-s = counter(page).at(loc-s).first()
        let pg-e = if me.len() > 0 { calc.max(pg-s, counter(page).at(me.first().location()).first()) } else { pg-s }
        for p in range(pg-s, pg-e + 1) {
          all-pgs.push(p)
          prin-pgs.push(p)
          if str(p) not in loc-map {
            loc-map.insert(str(p), loc-s)
          }
        }
      }
    }
  }

  if principal-gaz != "" {
    let mg = query(label(principal-gaz))
    if mg.len() > 0 {
      let loc-g = mg.first().location()
      let pg-g = counter(page).at(loc-g).first()
      all-pgs.push(pg-g)
      prin-pgs.push(pg-g)
      loc-map.insert(str(pg-g), loc-g)
    }
  }

  for mlbl in mention-labels {
    let mm = query(label(mlbl))
    if mm.len() > 0 {
      let loc-m = mm.first().location()
      let pg-m = counter(page).at(loc-m).first()
      all-pgs.push(pg-m)
      if str(pg-m) not in loc-map {
        loc-map.insert(str(pg-m), loc-m)
      }
    }
  }

  let sorted = all-pgs.sorted().dedup()
  if sorted.len() == 0 { return }
  let prin-dedup = prin-pgs.sorted().dedup()

  let ranges = ()
  let s = sorted.first()
  let prev = s
  let cur-prin = s in prin-dedup
  for i in range(1, sorted.len()) {
    let cur = sorted.at(i)
    let is-p = cur in prin-dedup
    if cur == prev + 1 and is-p == cur-prin {
      prev = cur
    } else {
      ranges.push((s, prev, cur-prin))
      s = cur
      prev = cur
      cur-prin = is-p
    }
  }
  ranges.push((s, prev, cur-prin))

  let rendered-pages = ranges.map(r => {
    let rs = r.at(0)
    let re = r.at(1)
    let is-p = r.at(2)
    let txt = if rs == re { str(rs) } else { str(rs) + "–" + str(re) }
    let styled = if is-p { strong(text(fill: navy)[#txt]) } else { text(fill: ink)[#txt] }
    let target = loc-map.at(str(rs), default: none)
    if target != none { box[#link(target)[#styled]] } else { box[#styled] }
  }).join([, ])

  block(above: 0pt, below: row-below, width: 100%)[
    #par(hanging-indent: 1.1em, first-line-indent: 0pt, justify: false, leading: 0.45em)[
      #text(size: 8.0pt, fill: ink, hyphenate: false)[#term-content, #rendered-pages]
    ]
  ]
}

#let kin-dropcap(letter, pieces) = layout(avail => {
  let one-h = measure(box(width: 200pt)[#par(leading: 0.54em)[Ag]]).height
  let two-h = measure(box(width: 200pt)[#par(leading: 0.54em)[Ag\\ Ag]]).height
  let actual-lead = two-h - 2 * one-h
  let step = two-h - one-h
  let cap-1 = measure(text(top-edge: "cap-height", bottom-edge: "baseline")[H]).height
  let target-cap-h = cap-1 + step
  let probe-h = measure(text(font: serif-font, size: 26pt, top-edge: "cap-height", bottom-edge: "baseline")[#letter]).height
  let exact-pt = if probe-h > 0pt { 26pt * (target-cap-h / probe-h) } else { 26pt }
  let cap = text(font: serif-font, size: exact-pt, weight: "regular", top-edge: "cap-height", bottom-edge: "baseline", fill: navy)[#letter]
  let kern-r = if letter in ("A", "L") { 1.9pt } else if letter in ("T", "V", "W", "Y") { 1.1pt } else if letter in ("F", "P") { 2.4pt } else if letter in ("I", "J") { 3.5pt } else if letter in ("C", "G", "O", "Q", "S") { 3.6pt } else { 3.2pt }
  let cap-w = measure(cap).width + kern-r
  let side-w = calc.max(64pt, avail.width - cap-w)
  let max-probe = calc.min(pieces.len(), 48)
  let split-idx = pieces.len()
  for idx in range(1, max-probe + 1) {
    let cand = pieces.slice(0, idx).join([ ])
    let h = measure(box(width: side-w)[#par(justify: true, leading: 0.54em, first-line-indent: 0pt)[#cand]]).height
    if h > two-h + 0.6pt {
      split-idx = calc.max(1, idx - 1)
      break
    }
  }
  let head-part = pieces.slice(0, split-idx).join([ ])
  let tail-part = if split-idx < pieces.len() { pieces.slice(split-idx).join([ ]) } else { none }
  let head-natural-h = measure(box(width: side-w)[#par(justify: true, leading: 0.54em, first-line-indent: 0pt)[#head-part]]).height
  block(width: 100%, above: 0pt, below: 0.54em)[
    #stack(
      dir: ttb,
      spacing: actual-lead,
      grid(
        columns: (cap-w, 1fr),
        align: (left + top, left + top),
        cap,
        if tail-part != none {
          block(height: head-natural-h, width: 100%, above: 0pt, below: 0pt)[
            #par(justify: true, leading: 0.54em, first-line-indent: 0pt)[#head-part#linebreak(justify: true)]
          ]
        } else {
          par(justify: true, leading: 0.54em, first-line-indent: 0pt)[#head-part]
        },
      ),
      ..if tail-part != none {
        (par(justify: true, leading: 0.54em, first-line-indent: 0pt)[#tail-part],)
      } else {
        ()
      },
    )
  ]
})

#let section-header(title-txt, subtitle-txt: none, continued: false, outlined: true) = block(sticky: true, above: 0pt, below: 10pt, width: 100%)[
  #heading(level: 1, outlined: outlined)[
    #title-txt#if continued { h(4pt); text(size: ${layout.isNarrowPortrait ? '11pt' : '12.5pt'}, style: "italic", fill: muted)[(continued)] }
  ]
  #if subtitle-txt != none {
    v(6.5pt)
    par(first-line-indent: 0pt, justify: false, leading: 0.45em)[
      #text(size: ${layout.isNarrowPortrait ? '9.2pt' : '10.1pt'}, style: "italic", fill: muted, hyphenate: false)[#subtitle-txt]
    ]
  }
  #v(6.5pt)
  #line(length: 100%, stroke: 0.75pt + rule)
]

#set document(
  title: "${titleStrEsc}",
  author: "${authorStrEsc}",
)

#set page(
  width: ${layout.pageWidthIn}in,
  height: ${layout.pageHeightIn}in,
  fill: paper,
  numbering: "i",
  margin: (
    top: ${layout.topMarginIn}in,
    bottom: ${layout.bottomMarginIn}in,
    inside: ${layout.innerMarginIn}in,
    outside: ${layout.outerMarginIn}in,
  ),
  header-ascent: 0.16in,
  footer-descent: 0.22in,
  header: context {
    let p = here().page()
    if is-auto-blank-verso(p) { return }
    let blind-here = query(<kinloom-blind-page>).filter(m => m.location().page() == p)
    if blind-here.len() > 0 { return }
    let drop-here = query(<kinloom-drop-page>).filter(m => m.location().page() == p)
    if drop-here.len() > 0 { return }
    let mode = mode-state.at(here())
    if mode == "blind" { return }
    let here-marks = query(<kinloom-page-sec>).filter(m => m.location().page() == p)
    let sec = if here-marks.len() > 0 { here-marks.first().value } else { sec-state.at(here()) }
    set par(justify: false, first-line-indent: 0pt, leading: 0.36em)
    set text(font: serif-font, size: 7.4pt, fill: muted, tracking: 0.12em, hyphenate: false)
    stack(
      dir: ttb,
      spacing: 3.5pt,
      if calc.odd(p) {
        align(right)[#upper(sec)]
      } else {
        align(left)[${bookTitleMarkup}]
      },
      line(length: 100%, stroke: 0.45pt + rule),
    )
  },
  footer: context {
    let p = here().page()
    if is-auto-blank-verso(p) { return }
    let blind-here = query(<kinloom-blind-page>).filter(m => m.location().page() == p)
    if blind-here.len() > 0 { return }
    let mode = mode-state.at(here())
    if mode == "blind" { return }
    let pg = counter(page).get().first()
    let fmt = here().page-numbering()
    let disp = if fmt != none { numbering(fmt, pg) } else { str(pg) }
    let drop-here = query(<kinloom-drop-page>).filter(m => m.location().page() == p)
    set text(font: serif-font, size: 8.8pt, fill: muted)
    if drop-here.len() > 0 {
      align(center)[#disp]
    } else if calc.odd(p) {
      align(right)[#disp]
    } else {
      align(left)[#disp]
    }
  },
)

#set text(
  font: serif-font,
  size: ${layout.bodyFontPt}pt,
  fill: ink,
  lang: "en",
  hyphenate: auto,
  costs: (hyphenation: 135%, runt: 150%, widow: 150%, orphan: 150%),
)

#show " · ": [#"\u{00A0}"#kin-middot#" "]

#set par(
  justify: true,
  leading: 0.54em,
  spacing: 0.54em,
  first-line-indent: 0pt,
  justification-limits: (
    spacing: (min: 74%, max: 132%),
    tracking: (min: -0.01em, max: 0.015em),
  ),
)
#show heading.where(level: 1): it => {
  set par(justify: false, first-line-indent: 0pt, leading: 0.34em)
  set text(font: serif-font, size: ${layout.isNarrowPortrait ? '16.5pt' : '19.5pt'}, weight: "regular", fill: navy, hyphenate: false)
  block(sticky: true, above: 0pt, below: 0pt)[#it.body]
}
#show heading.where(level: 2): it => {
  set par(justify: false, first-line-indent: 0pt, leading: 0.34em)
  set text(font: serif-font, size: ${layout.isNarrowPortrait ? '15.0pt' : '17.8pt'}, weight: "regular", fill: navy, hyphenate: false)
  block(sticky: true, above: 0pt, below: 0pt)[#it.body]
}
`;
}

function renderSingleInlineRunTypst(run: BookIrInlineRun): string {
  if (run.kind === 'cite') {
    return formatHyperlinkedCitationsTypst(run.citationIndices);
  }
  if (run.kind === 'fig-callout') {
    return `#text(style: "italic", size: 8.8pt, fill: muted)[${escapeTypst(run.text)}]`;
  }
  const escaped = escapeTypst(run.text);
  if (run.bold && run.italic) {
    return `#strong[#emph[${escaped}]]`;
  }
  if (run.bold) {
    return `#strong[${escaped}]`;
  }
  if (run.italic) {
    return `#emph[${escaped}]`;
  }
  return escaped;
}

/**
 * Emits a paragraph's inline runs, optionally converting standard prose openings
 * (e.g. "In December 1859...", "St. Andrew's Parish...") into a metric-locked 2-line Caladea
 * drop-cap while leaving synthetic tokens (`BIO_MARKER_...`) contiguous and protecting
 * sentence-ending years (`1844.`) as Typst string literals so they are never parsed as list markers.
 */
function emitParagraphBlockTypst(
  block: BookIrNarrativeBlock,
  allowDropCap: boolean,
  indentFirstLine: boolean,
  hitAnchors = ''
): string {
  const firstRun = block.runs[0];
  if (
    allowDropCap &&
    block.dropCap &&
    firstRun?.kind === 'text' &&
    !firstRun.bold &&
    !firstRun.italic &&
    !firstRun.text.includes('_')
  ) {
    const dropMatch = /^([A-ZÀ-ÖØ-Þ])([a-zà-öø-ÿ.'’\s-][\s\S]*)$/.exec(firstRun.text);
    if (dropMatch?.[1] && dropMatch[2]) {
      const rawCapLetter = dropMatch[1];
      const restRuns: BookIrInlineRun[] = [{ kind: 'text', text: dropMatch[2] }, ...block.runs.slice(1)];
      const pieces: string[] = [];
      let glueToPrevious = false;
      let prevRunWasItalic = false;
      for (const r of restRuns) {
        if (r.kind === 'cite') {
          const italicKern = prevRunWasItalic ? '#h(0.05em)' : '';
          const sup = `${italicKern}${formatHyperlinkedCitationsTypst(r.citationIndices)}`;
          if (pieces.length > 0) {
            const last = pieces[pieces.length - 1] ?? '';
            if (last.endsWith(']')) {
              pieces[pieces.length - 1] = `${last.slice(0, -1)}${sup}]`;
            } else {
              pieces.push(`[${sup}]`);
            }
          } else {
            pieces.push(`[${sup}]`);
          }
          glueToPrevious = false;
          prevRunWasItalic = false;
        } else if (r.kind === 'fig-callout' || r.bold || r.italic) {
          const rendered = renderSingleInlineRunTypst(r);
          if (glueToPrevious && pieces.length > 0 && (pieces[pieces.length - 1] ?? '').endsWith(']')) {
            const prev = pieces[pieces.length - 1] ?? '';
            pieces[pieces.length - 1] = `${prev.slice(0, -1)}${rendered}]`;
          } else {
            pieces.push(`[${rendered}]`);
          }
          glueToPrevious = r.kind === 'text' && !/[ \t\r\n]$/.test(r.text);
          prevRunWasItalic = r.kind === 'text' && Boolean(r.italic);
        } else {
          prevRunWasItalic = false;
          const rawProtected = r.text
            .replaceAll(' — ', '\u2060\u2009\u2060— ')
            .replace(/(\d)–(\d)/g, '$1\u2060–\u2060$2')
            .replace(
              /\b(RG|Roll|ED|Vol\.|Vols\.|p\.|pp\.|No\.|Nos\.|Fig\.|Figs\.|Chart|Plate)\s+(?=[0-9IVXLCDM])/g,
              '$1\u00A0'
            )
            .replace(/(\b\d+)-([A-Z]\b)/g, '$1\u2011$2');
          const hasLeadingSpace = /^[ \t\r\n]/.test(rawProtected);
          const hasTrailingSpace = /[ \t\r\n]$/.test(rawProtected);
          const words = rawProtected
            .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
            .split(/[ \t\r\n]+/)
            .filter(Boolean);
          words.forEach((w, wi) => {
            const tokExpr = `#"${escapeTypstString(w)}"`;
            if (
              wi === 0 &&
              !hasLeadingSpace &&
              glueToPrevious &&
              pieces.length > 0 &&
              (pieces[pieces.length - 1] ?? '').endsWith(']')
            ) {
              const prev = pieces[pieces.length - 1] ?? '';
              pieces[pieces.length - 1] = `${prev.slice(0, -1)}${tokExpr}]`;
            } else {
              pieces.push(`[${tokExpr}]`);
            }
          });
          if (words.length > 0) {
            glueToPrevious = !hasTrailingSpace;
          }
        }
      }
      if (pieces.length >= 3) {
        if (hitAnchors) {
          pieces[0] = `[${hitAnchors}${pieces[0]?.slice(1) ?? ']'} `;
          pieces[0] = pieces[0].trimEnd();
        }
        return `#kin-dropcap("${escapeTypstString(rawCapLetter)}", (${pieces.join(', ')},))`;
      }
    }
  }

  const renderedRuns: string[] = [];
  block.runs.forEach((r, rIdx) => {
    const prevRun = rIdx > 0 ? block.runs[rIdx - 1] : undefined;
    if (r.kind === 'cite' && prevRun?.kind === 'text' && prevRun.italic) {
      renderedRuns.push('#h(0.05em)');
    }
    renderedRuns.push(renderSingleInlineRunTypst(r));
  });
  const body = `${hitAnchors}${renderedRuns.join('')}`;
  if (indentFirstLine) {
    return `#par(first-line-indent: (amount: 1.3em, all: true), spacing: 0.54em)[${body}]`;
  }
  return `#par(first-line-indent: 0pt, spacing: 0.54em)[${body}]`;
}

function formatSubheadMarkupTypst(raw: string): string {
  const trailingSpanMatch = /^(.*?\S)\s+(\([^()]+\))$/.exec(raw.trim());
  const renderPart = (str: string): string =>
    str
      .split(/(\bc\.\s*)/g)
      .map((seg) => (/^c\.\s*$/.test(seg) ? `#emph[c.] ` : escapeTypst(seg.toUpperCase())))
      .join('');
  if (trailingSpanMatch?.[1] && trailingSpanMatch[2]) {
    return `${renderPart(trailingSpanMatch[1])} #box[${renderPart(trailingSpanMatch[2])}]`;
  }
  return renderPart(raw);
}

function emitNarrativeBlockTypst(
  block: BookIrNarrativeBlock,
  allowDropCap: boolean,
  indentFirstLine: boolean,
  hitAnchors = '',
  stickyBeforeQuote = false
): string {
  if (block.kind === 'heading') {
    const formatted = formatSubheadMarkupTypst(block.plainText);
    return `#block(sticky: true, above: 8pt, below: 4pt, width: 100%)[${hitAnchors}#par(justify: false, first-line-indent: 0pt, leading: 0.38em)[#text(size: 7.5pt, weight: "semibold", tracking: 0.11em, fill: navy, hyphenate: false)[${formatted}]]]`;
  }
  if (block.kind === 'blockquote') {
    const quoteRuns: string[] = [];
    for (const r of block.runs) {
      if (r.kind === 'cite') {
        quoteRuns.push('#h(0.05em)');
      }
      quoteRuns.push(renderSingleInlineRunTypst(r));
    }
    const body = `${hitAnchors}${quoteRuns.join('')}`;
    return `#block(above: 6pt, below: 6pt, inset: (left: 9pt, y: 2pt), stroke: (left: 1.4pt + gold))[#par(first-line-indent: 0pt, leading: 0.48em)[#text(size: 8.9pt, style: "italic", fill: muted)[${body}]]]`;
  }
  const paraMarkup = emitParagraphBlockTypst(block, allowDropCap, indentFirstLine, hitAnchors);
  if (stickyBeforeQuote && block.plainText.length <= 230) {
    return `#block(sticky: true, above: 0pt, below: 0.54em, width: 100%)[${paraMarkup}]`;
  }
  return paraMarkup;
}

function emitFrontMatter(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  layout: TrimLayoutConfig,
  options: TypstEmitOptions
): string {
  const lines: string[] = [];
  const markSvg = buildKinloomMarkSvg('#1B2A4A', '#B08D57', 24);
  const editionDisplay = ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition';
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const compiledDate = ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10);

  // p. i (Recto): Half-Title — blind folio, no running head
  lines.push(`#metadata(none) <kinloom-blind-page>`);
  lines.push(`#pad(top: ${layout.isCompactHeight ? '1.35in' : '1.95in'})[`);
  lines.push(`  #align(center)[`);
  lines.push(
    `    #par(justify: false)[#text(size: ${layout.isNarrowPortrait ? '19pt' : '23.5pt'}, weight: "regular", fill: navy, tracking: 0.03em, hyphenate: false)[${escapeTypst(volume.volumeTitle)}]]`
  );
  lines.push(`    #v(8pt)`);
  lines.push(`    #orn-diamond-rule()`);
  lines.push(`  ]`);
  lines.push(`]`);
  lines.push(`#pagebreak()`);

  // p. ii (Verso): Frontispiece (tight museum mat) or clean blind verso so Title Page lands on Recto p. iii
  lines.push(`#metadata(none) <kinloom-blind-page>`);
  const fp = ir.frontispiece;
  const resolvedFpPath = fp && options.resolveMediaPath ? options.resolveMediaPath(fp.file) : null;
  if (fp && resolvedFpPath) {
    const safePath = escapeTypstPathLiteral(resolvedFpPath);
    const trimCapIn = layout.isNarrowPortrait ? 2.65 : layout.isCompactHeight ? 2.75 : 2.82;
    const maxWNum = Math.max(2.15, Math.min(fp.maxWidthIn, trimCapIn));
    const maxW = maxWNum.toFixed(2);
    const maxH = layout.isCompactHeight ? '3.4in' : '4.55in';
    const fpCropExpr = formatCropExprTypst(fp.cropInsets);
    const metaJoin = fp.metaParts.map((m) => escapeTypst(m)).join(' · ');
    const personLbl = fp.linkedPersonId ? safeLabelId('pstart', fp.linkedPersonId) : null;
    const capTrimmed = fp.caption.replace(/\.+$/, '').trim();
    let secondLine = '';
    if (metaJoin && personLbl) {
      secondLine = `\\ ${metaJoin}#"\u00A0"#kin-middot#" "#text(fill: kicker)[#kin-page-ref("${personLbl}", prefix: "see p.\u00A0")].`;
    } else if (metaJoin) {
      secondLine = `\\ ${metaJoin}.`;
    } else if (personLbl) {
      secondLine = `\\ #text(fill: kicker)[#kin-page-ref("${personLbl}", prefix: "See p.\u00A0")].`;
    }
    lines.push(
      `#block(width: 100%, height: 100%, inset: (bottom: ${layout.isCompactHeight ? '0.14in' : '0.26in'}))[#align(center + horizon)[`
    );
    lines.push(`  #context {`);
    lines.push(
      `    let fp-mat = box(fill: mat, stroke: 0.5pt + badge-border, inset: 11pt)[#kin-tight-art("${safePath}", ${maxW}in, ${maxH}, frame-inset: 2pt, crop: ${fpCropExpr})]`
    );
    lines.push(`    let cap-w = calc.max(2.05in, measure(fp-mat).width)`);
    lines.push(`    fp-mat`);
    lines.push(`    v(10pt)`);
    lines.push(`    block(width: cap-w)[`);
    lines.push(`      #par(justify: false, leading: 0.48em)[`);
    lines.push(
      `        #text(size: 8.4pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(capTrimmed)}.${secondLine}]`
    );
    lines.push(`      ]`);
    lines.push(`    ]`);
    lines.push(`  }`);
    lines.push(`]]`);
  }
  lines.push(`#pagebreak()`);

  // p. iii (Recto): Full Title Page — double mitered archival frame, 2-arg row alignment, blind folio
  lines.push(`#metadata(none) <kinloom-blind-page>`);
  lines.push(`#box(width: 100%, height: 100%, stroke: 0.8pt + rule, inset: 5pt)[`);
  lines.push(
    `  #box(width: 100%, height: 100%, stroke: 0.5pt + gold, inset: (x: ${layout.isNarrowPortrait ? '0.38in' : '0.72in'}, y: ${layout.isCompactHeight ? '0.42in' : '0.64in'}))[`
  );
  lines.push(`    #grid(`);
  lines.push(`      columns: (1fr),`);
  lines.push(`      rows: (auto, 1fr, auto),`);
  lines.push(
    `      align: (x, y) => center + (if y == 0 { top } else if y == 1 { horizon } else { bottom }),`
  );
  lines.push(
    `      text(size: ${layout.isNarrowPortrait ? '7.5pt' : '8.4pt'}, tracking: 0.22em, fill: kicker)[${escapeTypst(ir.familyName.toUpperCase())} · ARCHIVAL MONOGRAPH],`
  );
  lines.push(`      [`);
  lines.push(
    `        #par(justify: false, leading: 0.36em)[#text(size: ${layout.isNarrowPortrait ? '22pt' : '29.5pt'}, weight: "regular", fill: navy, hyphenate: false)[${splitBalancedCoverTitleLines(
      volume.volumeTitle
    )
      .map((ln) => escapeTypst(ln))
      .join('\\ ')}]]`
  );
  lines.push(`        #v(10pt)`);
  lines.push(`        #orn-diamond-rule()`);
  lines.push(`        #v(10pt)`);
  lines.push(
    `        #align(center)[#block(width: 88%)[#par(justify: false, leading: 0.52em)[#text(size: ${layout.isNarrowPortrait ? '9.8pt' : '10.8pt'}, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(ir.subtitle.replace(/\s+(\S+)$/, '\u00A0$1'))}]]]]`
  );
  if (volume.totalVolumes > 1) {
    lines.push(`        #v(8pt)`);
    lines.push(
      `        #text(size: 8.8pt, fill: kicker)[${escapeTypst(volume.yearSpan)} · ${escapeTypst(volume.personRangeLabel)}]`
    );
  }
  lines.push(`      ],`);
  lines.push(`      [`);
  lines.push(
    `        #align(center)[#image(${encodeSvgBytesExpr(markSvg)}, format: "svg", width: 18pt, height: 18pt)]`
  );
  lines.push(`        #v(4pt)`);
  lines.push(`        #text(size: 8.2pt, tracking: 0.2em, fill: navy)[KINLOOM ARCHIVAL PRESS]\\`);
  lines.push(`        #v(2.5pt)`);
  lines.push(
    `        #text(size: 7.8pt, style: "italic", fill: muted)[${escapeTypst(editionDisplay)} · ${escapeTypst(editionYear)}]`
  );
  lines.push(`      ],`);
  lines.push(`    )`);
  lines.push(`  ]`);
  lines.push(`]`);
  lines.push(`#pagebreak()`);

  // p. iv (Verso): Copyright, Imprint & Privacy Notice — blind folio
  lines.push(`#metadata(none) <kinloom-blind-page>`);
  lines.push(`#align(left + bottom)[`);
  lines.push(`  #block(width: ${layout.isNarrowPortrait ? '100%' : '82%'}, below: 0.25in)[`);
  lines.push(`    #set par(justify: false, leading: 0.52em, spacing: 0.92em)`);
  lines.push(`    #text(size: 9.8pt, weight: "semibold", fill: navy)[${escapeTypst(volume.volumeTitle)}]`);
  lines.push(`    #parbreak()`);
  lines.push(
    `    #text(size: 8.4pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(preventWidowWords(ir.subtitle))}]`
  );
  lines.push(`    #v(6pt)`);
  lines.push(`    #line(length: 44pt, stroke: 0.65pt + gold)`);
  lines.push(`    #v(6pt)`);
  lines.push(`    #set text(size: 8.1pt, fill: muted, hyphenate: false)`);
  lines.push(
    `    *Archive:* ${escapeTypst(ir.familyName)}\\ *Edition:* ${escapeTypst((ir.editionLabel ?? editionDisplay).replace(/\s*\(Living Redacted\)\s*$/i, ''))}\\ *Compiled:* ${escapeTypst(compiledDate)}`
  );
  lines.push(`    #parbreak()`);
  const versoPrivacyClean = ir.privacyNotice.replace(
    /^(?:Public Archival Edition|Private Family Edition)\.\s*/i,
    ''
  );
  lines.push(
    `    © ${escapeTypst(editionYear)} ${escapeTypst(ir.familyName)} Archive. Published by Kinloom Archival Press, United States. First Archival Edition. Historical public-domain photographs and records remain in the public domain as credited in the\u00A0endnotes.`
  );
  lines.push(`    #parbreak()`);
  lines.push(`    ${escapeTypst(preventWidowWords(versoPrivacyClean))}`);
  lines.push(`    #parbreak()`);
  lines.push(
    `    Compiled and typeset in accordance with #emph[The Chicago Manual of Style] (17th edition) and the Genealogical Proof Standard of the Board for Certification of\u00A0Genealogists.`
  );
  lines.push(`  ]`);
  lines.push(`]`);

  // Optional p. v (Recto): Dedication — NO "Dedication" heading (CMOS 1.36), blind folio
  if (ir.dedication?.trim()) {
    lines.push(`#recto-break()`);
    lines.push(`#metadata(none) <kinloom-blind-page>`);
    lines.push(`#align(center + horizon)[`);
    lines.push(`  #block(width: 72%)[`);
    lines.push(`    #orn-diamond-rule()`);
    lines.push(`    #v(10pt)`);
    lines.push(
      `    #par(justify: false, leading: 0.58em)[#text(size: 10.5pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(preventWidowWords(typographize(ir.dedication.trim())))}]]`
    );
    lines.push(`    #v(10pt)`);
    lines.push(`    #orn-diamond-rule()`);
    lines.push(`  ]`);
    lines.push(`]`);
  }

  // Table of Contents (Recto, centered Roman drop folio)
  lines.push(`#recto-break()`);
  lines.push(`#metadata(none) <kinloom-drop-page>`);
  lines.push(`#set-sec("Contents")`);
  lines.push(
    `#section-header([Table of Contents], subtitle-txt: [Chapters, ancestor charts, and archival reference matter], outlined: true)`
  );

  const pedigreePlates =
    volume.pedigreePlatesByTrim?.[layout.preset] ?? ir.pedigreePlatesByTrim?.[layout.preset] ?? [];
  const timelineSvg =
    volume.timelineSvgByTrim?.[layout.preset] ?? ir.overview?.timelineSvgByTrim[layout.preset] ?? '';
  const hasOverview = Boolean(ir.overview && (timelineSvg.length > 0 || ir.stats.includedPeople >= 0));
  const galleryPlates = volume.galleryPlates ?? [];
  const hasResolvedGallery =
    Boolean(options.resolveMediaPath) &&
    (galleryPlates.some((g) => Boolean(options.resolveMediaPath?.(g.file))) ||
      volume.photoPlates.some((p) => Boolean(options.resolveMediaPath?.(p.file))));
  const isFinalVolume = volume.volumeNumber === volume.totalVolumes;
  const showChapterSubtitles = volume.chapters.length <= 7;

  const buildTocGroupHeader = (label: string, topSpace = '10pt'): string =>
    `#v(${topSpace})\n` +
    `#block(sticky: true, below: 4pt, width: 100%)[` +
    `#text(size: 7.4pt, tracking: 0.16em, fill: kicker)[${escapeTypst(label.toUpperCase())}]` +
    `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`;

  const tocLeftCol: string[] = [];
  const tocRightCol: string[] = [];

  if (ir.preface || hasOverview || pedigreePlates.length > 0) {
    tocLeftCol.push(buildTocGroupHeader('Front Matter', '4pt'));
    if (ir.preface) {
      tocLeftCol.push(`#kin-toc-row("sec-preface", [Archival Preface & Methodology])`);
    }
    if (hasOverview) {
      tocLeftCol.push(`#kin-toc-row("sec-overview", [Family Overview & Synoptic Timeline])`);
    }
    if (pedigreePlates.length > 0) {
      tocLeftCol.push(`#kin-toc-row("sec-pedigree", [Ancestor Pedigree Charts])`);
    }
  }

  if (volume.chapters.length > 0) {
    const chTarget = layout.isLandscape ? tocLeftCol : tocLeftCol;
    chTarget.push(buildTocGroupHeader('Lineage Chapters', layout.isLandscape ? '8pt' : '12pt'));
    for (const ch of volume.chapters) {
      const chLbl = safeLabelId('ch', String(ch.number));
      const roman = ch.romanNumeral ?? String(ch.number);
      const countNote = pluralize(ch.people.length, 'dossier').replace(' ', '\u00A0');
      const isGenericSub = !ch.subtitle || ch.subtitle === 'Biographical dossiers and archival records';
      const subNote =
        showChapterSubtitles && !isGenericSub && !(layout.isCompactHeight && volume.chapters.length >= 4)
          ? `[${escapeTypst(ch.subtitle)}]`
          : 'none';
      const chTitleMarkup = bindTrailingParentheticalMarkup(escapeTypst(ch.title));
      chTarget.push(
        `#kin-toc-row("${chLbl}", [${chTitleMarkup}], num-prefix: "${escapeTypstString(roman)}", meta-note: "${escapeTypstString(countNote)}", sub-note: ${subNote})`
      );
    }
  }

  const refTarget = layout.isLandscape ? tocRightCol : tocLeftCol;
  refTarget.push(buildTocGroupHeader('Reference & Back Matter', layout.isLandscape ? '4pt' : '12pt'));
  if (hasResolvedGallery) {
    refTarget.push(`#kin-toc-row("sec-plates", [Selected Archival Plates & Historic Sites])`);
  }
  if (isFinalVolume && ir.gazetteer.length > 0) {
    refTarget.push(`#kin-toc-row("sec-gazetteer", [Historical Place Gazetteer])`);
  }
  const atlas = volume.migrationAtlasByTrim?.[layout.preset] ?? ir.migrationAtlasByTrim?.[layout.preset];
  if (isFinalVolume && atlas && atlas.stopCount > 0) {
    refTarget.push(`#kin-toc-row("sec-atlas", [Archival Migration Atlas])`);
  }
  if (isFinalVolume && ir.endnotes.length > 0) {
    refTarget.push(`#kin-toc-row("sec-endnotes", [Source Citations & Provenance Endnotes])`);
  }
  const indexList = volume.indexEntries ?? ir.indexEntries ?? [];
  if (indexList.length > 0) {
    refTarget.push(`#kin-toc-row("sec-index", [Surname & Place Index])`);
  }
  refTarget.push(`#kin-toc-row("sec-colophon", [Colophon])`);

  if (layout.isLandscape && tocRightCol.length > 0) {
    lines.push(
      `#grid(columns: (1fr, 1fr), column-gutter: 0.36in, align: (left + top, left + top),\n  [\n${tocLeftCol.join('\n')}\n  ],\n  [\n${tocRightCol.join('\n')}\n  ],\n)`
    );
  } else {
    lines.push(...tocLeftCol);
  }

  // Archival Preface & Methodology (balanced 2-column prose + Inventory & Confidence Tiers)
  if (ir.preface) {
    const pf = ir.preface;
    lines.push(`#pagebreak()`);
    lines.push(`#metadata(none) <kinloom-drop-page>`);
    lines.push(`#metadata(none) <sec-preface>`);
    lines.push(`#set-sec("Archival Preface")`);
    lines.push(`#section-header([${escapeTypst(pf.heading)}], subtitle-txt: [${escapeTypst(pf.subtitle)}])`);

    const openWidowSafe = preventWidowWords(pf.openingParagraph);
    const openParaBlock: BookIrNarrativeBlock = {
      kind: 'paragraph',
      plainText: openWidowSafe,
      runs: [{ kind: 'text', text: openWidowSafe }],
      dropCap: true,
    };
    const convStyled = escapeTypst(preventWidowWords(pf.conventionsBody)).replace(/\bc\.\s/g, '#emph[c.] ');
    const proseCols = layout.isNarrowPortrait ? 1 : 2;
    const prefaceItems = [
      `[#block(above: 0pt, below: 0.54em)[${emitParagraphBlockTypst(openParaBlock, true, false)}]]`,
      `[#block(above: 0pt, below: 0.54em)[#par(first-line-indent: (amount: 1.3em, all: true))[${escapeTypst(preventWidowWords(pf.privacyParagraph))}]]]`,
      `[#block(above: 0pt, below: 0.54em)[#par(first-line-indent: (amount: 1.3em, all: true))[*Editorial & Dating Conventions.* ${convStyled}]]]`,
      `[#block(above: 0pt, below: 2pt)[#par(first-line-indent: (amount: 1.3em, all: true))[*Genealogical Proof Standard.* ${escapeTypst(preventWidowWords(pf.gpsBody))}]]]`,
    ];
    lines.push(`#kin-balanced-cols(${proseCols}, gutter: 0.34in, (${prefaceItems.join(', ')},))`);

    lines.push(`#v(${layout.isCompactHeight ? '8pt' : '12pt'})`);
    lines.push(`#line(length: 100%, stroke: 0.45pt + rule)`);
    lines.push(`#v(${layout.isCompactHeight ? '5pt' : '8pt'})`);

    const invTable = [
      `#rail-label("Archive Inventory")`,
      `#table(`,
      `  columns: (1fr, auto),`,
      `  inset: (x: 0pt, y: 3.3pt),`,
      `  align: (left + horizon, right + horizon),`,
      `  stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`,
      `  table.header(`,
      `    text(size: 6.6pt, tracking: 0.12em, fill: muted)[CATEGORY],`,
      `    text(size: 6.6pt, tracking: 0.12em, fill: muted)[COUNT],`,
      `  ),`,
      ...pf.inventoryRows.map(
        (r) =>
          `  [#text(size: 8.3pt, fill: ink)[${escapeTypst(r.category)}]], [#text(font: serif-font, size: 8.5pt, weight: "bold", number-width: "tabular", fill: navy)[${r.count}]],`
      ),
      `)`,
    ].join('\n');

    const tiersBox = [
      `#rail-label("Evidentiary Confidence Tiers")`,
      ...pf.confidenceTiers.map(
        (t) =>
          `#block(above: 4pt, below: 5.5pt)[#set text(size: 8.0pt); ` +
          `#grid(columns: (54pt, 1fr), column-gutter: 8pt, align: (left + top, left + top), ` +
          `conf-pill("${t.tier}", "${escapeTypstString(t.label)}"), ` +
          `par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.0pt, fill: muted, hyphenate: false)[${escapeTypst(preventWidowWords(t.description))}]])]`
      ),
    ].join('\n');

    if (layout.isNarrowPortrait) {
      lines.push(invTable);
      lines.push(`#v(8pt)`);
      lines.push(tiersBox);
    } else {
      lines.push(`#grid(columns: (1.1fr, 1fr), column-gutter: 0.36in, [${invTable}], [${tiersBox}])`);
    }
  }

  // Family Overview & Synoptic Timeline
  if (ir.overview) {
    const ov = ir.overview;
    const milestones = ov.milestonesByTrim[layout.preset] ?? [];
    lines.push(`#pagebreak()`);
    lines.push(`#metadata(none) <kinloom-drop-page>`);
    lines.push(`#metadata(none) <sec-overview>`);
    lines.push(`#set-sec("Family Overview")`);
    lines.push(`#section-header([${escapeTypst(ov.heading)}], subtitle-txt: [${escapeTypst(ov.subtitle)}])`);
    if (timelineSvg.length > 0) {
      lines.push(
        `#block(width: 100%, above: 2pt, below: 6pt)[#image(${encodeSvgBytesExpr(timelineSvg)}, format: "svg", width: 100%)]`
      );
    }
    if (milestones.length > 0) {
      lines.push(`#rail-label("Selected Chronological Milestones")`);
      const numMCols = Math.min(layout.milestoneCols, milestones.length);
      const mCols = Array.from({ length: numMCols }, () => '1fr').join(', ');
      const perMCol = Math.ceil(milestones.length / numMCols);
      lines.push(`#grid(columns: (${mCols}), column-gutter: 14pt, align: left + top,`);
      for (let mc = 0; mc < numMCols; mc += 1) {
        const colSlice = milestones.slice(mc * perMCol, (mc + 1) * perMCol);
        const colCells = colSlice.map((ms) => {
          const placePart = ms.placeLabel
            ? ` #text(style: "italic", fill: muted)[(${escapeTypst(ms.placeLabel)})]`
            : '';
          return (
            `    #block(above: 0pt, below: 6.5pt, width: 100%)[#grid(columns: (27pt, 1fr), column-gutter: 6pt, align: (left + top, left + top), ` +
            `text(font: serif-font, size: 7.8pt, weight: "bold", number-width: "tabular", fill: navy)[${escapeTypst(ms.year)}], ` +
            `par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.8pt, fill: ink, hyphenate: false)[${escapeTypst(ms.body)}${placePart}]])]`
          );
        });
        lines.push(`  [\n${colCells.join('\n')}\n  ],`);
      }
      lines.push(`)`);
    } else {
      lines.push(
        `#text(size: 9pt, style: "italic", fill: muted)[No chronological family milestones recorded in this archive scope.]`
      );
    }
  }

  // Classical 4-Generation Horizontal Ahnentafel Pedigree Charts
  if (pedigreePlates.length > 0) {
    const fallbackChartFolios: Record<string, string> = {};
    const baseFrontPage =
      4 + (ir.dedication?.trim() ? 2 : 0) + 1 + (ir.preface ? 1 : 0) + (ir.overview ? 1 : 0);
    pedigreePlates.forEach((pl, pIdx) => {
      const estRoman = toRomanLower(baseFrontPage + pIdx + 1);
      for (const code of pl.chartCodes) {
        fallbackChartFolios[code] = estRoman;
      }
    });
    const activeChartFolios = options.resolvedChartFolios ?? fallbackChartFolios;

    pedigreePlates.forEach((plate, idx) => {
      const isOpener = idx === 0;
      lines.push(`#pagebreak()`);
      if (isOpener) {
        lines.push(`#metadata(none) <kinloom-drop-page>`);
        lines.push(`#metadata(none) <sec-pedigree>`);
      }
      lines.push(`#set-sec("Ancestor Pedigree Charts")`);
      for (const code of plate.chartCodes) {
        lines.push(`#metadata((kind: "chart", code: "${escapeTypstString(code)}")) <kinloom-ref>`);
      }
      lines.push(
        `#section-header([${escapeTypst(plate.heading)}], subtitle-txt: [${escapeTypst(plate.subtitle)}], outlined: ${isOpener ? 'true' : 'false'})`
      );
      const maxPedSvgHeightPt = Math.max(
        180,
        Math.floor((layout.pageHeightIn - layout.topMarginIn - layout.bottomMarginIn) * 72 - 60)
      );
      const resolvedSvg = resolvePedigreeSvgTokens(plate.svg, activeChartFolios, options.resolvedPersonPages);
      lines.push(
        `#block(width: 100%, above: 2pt)[#kin-fit-svg(${encodeSvgBytesExpr(resolvedSvg)}, ${maxPedSvgHeightPt}pt)]`
      );
    });
  }

  // NOTE: Do NOT emit `#recto-break()` at the end of front matter! The first body section
  // (`emitChapter` for Chapter I or `emitBackMatter` when a volume has 0 chapters) transitions
  // cleanly on `#pagebreak(to: "odd")` + `#set page(numbering: "1")` + `#counter(page).update(1)`.
  return lines.join('\n');
}

function emitBodyTransitionHeader(): string {
  return [
    `#metadata(none) <kinloom-pre-recto>`,
    `#pagebreak(to: "odd")`,
    `#set page(numbering: "1")`,
    `#counter(page).update(1)`,
    `#metadata(none) <kinloom-post-recto>`,
  ].join('\n');
}

function emitInlineExhibitCardTypst(
  ex: BookIrInlineExhibit,
  resolvedPath: string,
  variant: 'rail' | 'main' | 'continuation',
  layout: TrimLayoutConfig
): string {
  const safePath = escapeTypstPathLiteral(resolvedPath);
  const notesMarkup = formatExhibitNotesTypst(ex.footnoteNums);
  const cropExpr = formatCropExprTypst(ex.cropInsets, ex.needsNegativeCrop ? 0.055 : 0.0);

  if (variant === 'rail') {
    const maxH = layout.isCompactHeight ? '1.30in' : '1.68in';
    return `#block(above: 7pt, below: 4pt, width: 100%)[
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 6pt, width: 100%)[
    #align(center)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 1.5pt, crop: ${cropExpr})]
    #v(4pt)
    #line(length: 100%, stroke: 0.4pt + rule)
    #v(3pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[
      #text(font: serif-font, size: 6.6pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
      ${ex.provenanceLine ? `\\ #text(font: mono-font, size: 6.1pt, fill: muted, hyphenate: false)[${escapeTypst(ex.provenanceLine)}]` : ''}
    ]
    #v(2pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
      #text(size: 7.3pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(ex.caption)}]
    ]
  ]
]`;
  }

  // Side-by-side museum card for vertical/square scans on main or continuation columns (including tall portrait docs < 0.85 AR on narrow trade-6x9)
  const useSideBySideExhibit =
    (ex.aspectRatio <= 1.08 &&
      !layout.isNarrowPortrait &&
      (variant === 'main' || layout.continuationCols === 1)) ||
    (layout.isNarrowPortrait && ex.aspectRatio < 0.85);
  if (useSideBySideExhibit) {
    const isTallDoc = ex.aspectRatio < 0.75;
    const imgW = layout.isNarrowPortrait
      ? '1.12in'
      : layout.isCompactHeight
        ? isTallDoc
          ? '1.42in'
          : '1.32in'
        : isTallDoc
          ? '1.72in'
          : '1.56in';
    const imgH = layout.isNarrowPortrait
      ? '1.52in'
      : layout.isCompactHeight
        ? isTallDoc
          ? '1.78in'
          : '1.44in'
        : isTallDoc
          ? '2.22in'
          : '1.78in';
    const vAlign = isTallDoc ? 'top' : 'horizon';
    return `#block(above: 6pt, below: 6pt, width: 100%)[
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 7pt, width: 100%)[
    #grid(
      columns: (auto, 1fr),
      column-gutter: 10pt,
      align: (center + ${vAlign}, left + ${vAlign}),
      kin-tight-art("${safePath}", ${imgW}, ${imgH}, frame-inset: 2pt, crop: ${cropExpr}),
      [
        #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
          #text(font: serif-font, size: 7.0pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
          ${ex.provenanceLine ? `\\ #text(font: mono-font, size: 6.5pt, fill: muted, hyphenate: false)[${escapeTypst(ex.provenanceLine)}]` : ''}
        ]
        #v(3.5pt)
        #line(length: 100%, stroke: 0.4pt + rule)
        #v(3.5pt)
        #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[
          #text(size: 7.8pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(ex.caption)}]
        ]
      ],
    )
  ]
]`;
  }

  const maxH = layout.isCompactHeight ? '1.46in' : variant === 'continuation' ? '1.78in' : '1.88in';
  return `#block(above: 6pt, below: 6pt, width: 100%)[
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 7pt, width: 100%)[
    #align(center)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr})]
    #v(4.5pt)
    #line(length: 100%, stroke: 0.4pt + rule)
    #v(3pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
      #text(font: serif-font, size: 7.0pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
      ${ex.provenanceLine ? `\\ #text(font: mono-font, size: 6.4pt, fill: muted, hyphenate: false)[${escapeTypst(ex.provenanceLine)}]` : ''}
    ]
    #v(2.5pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[
      #text(size: 7.8pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(ex.caption)}]
    ]
  ]
]`;
}

function emitEventsTableTypst(
  events: readonly BookIrEventItem[],
  headingLabel: string,
  layout: TrimLayoutConfig,
  selfPersonId: string,
  hitRegistry: HitAnchorRegistry,
  isContinuationFullWidth = false
): string {
  if (events.length === 0) {
    return '';
  }
  const dateColW = layout.isNarrowPortrait ? (isContinuationFullWidth ? '1.04in' : '0.74in') : '1.06in';
  const rows: string[] = [];
  rows.push(`#block(above: 8pt, below: 4pt, width: 100%)[`);
  rows.push(`  #rail-label("${escapeTypstString(headingLabel)}")`);
  rows.push(`  #table(`);
  rows.push(`    columns: (${dateColW}, 1fr, auto),`);
  rows.push(`    column-gutter: 6pt,`);
  rows.push(`    inset: (x: 0pt, y: 3.3pt),`);
  rows.push(`    align: (left + top, left + top, right + top),`);
  rows.push(`    stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`);
  for (const ev of events) {
    const titleTxt = ev.titleLabel ?? (ev.description ? `${ev.kind}: ${ev.description}` : ev.kind);
    const placeSuffix = ev.placeLabel
      ? `\u2060\u2009\u2060—\u2009#emph[${escapeTypst(ev.placeLabel)}]#h(0.05em)`
      : !ev.titleLabel && ev.placeName
        ? `\u2060\u2009\u2060—\u2009#emph[${escapeTypst(ev.placeName)}]#h(0.05em)`
        : '';
    const citeSup = formatHyperlinkedCitationsTypst(ev.citationIndices);
    const tier = ev.confidenceTier ?? 'confirmed';
    const tierLbl = ev.confidenceLabel ?? 'Confirmed';
    const rowHits =
      hitRegistry.emitPlaceHits(ev.placeIds, selfPersonId) +
      hitRegistry.emitPersonMentionHits(ev.participantPersonIds, selfPersonId);
    rows.push(
      `    [${rowHits}#par(justify: false, leading: 0.38em)[#text(font: mono-font, size: 7.2pt, weight: "bold", fill: navy, hyphenate: false)[${escapeTypst(ev.dateLabel)}]]],` +
        ` [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 8.2pt, fill: ink, hyphenate: false)[${escapeTypst(titleTxt)}${placeSuffix}${citeSup}]]],` +
        ` [#conf-pill("${tier}", "${escapeTypstString(tierLbl)}")],`
    );
  }
  rows.push(`  )`);
  rows.push(`]`);
  return rows.join('\n');
}

function emitStubSegmentsTypst(
  segments: readonly BookIrStubSegment[],
  selfPersonId: string,
  hitRegistry: HitAnchorRegistry
): string {
  return segments
    .map((seg) => {
      if (seg.middot) {
        return `#"\u00A0"#kin-middot#" "`;
      }
      let txt = escapeTypst(seg.text);
      if (seg.bold && seg.italic) {
        txt = `#strong[#emph[${txt}]]`;
      } else if (seg.bold) {
        txt = `#strong[${txt}]`;
      } else if (seg.italic) {
        txt = `#emph[${txt}]`;
      }
      if (seg.personRefId && seg.personInScope) {
        const hit = hitRegistry.emitPersonMentionHits([seg.personRefId], selfPersonId);
        const pLbl = safeLabelId('pstart', seg.personRefId);
        return `${hit}${txt} #kin-person-ref("${pLbl}")`;
      }
      return txt;
    })
    .join('');
}

function emitExhibitionPlatesPagesTypst(
  plates: readonly BookIrExhibitionPlateCard[],
  sectionTitle: string,
  openerHeading: string,
  openerSubtitle: string,
  continuedHeading: string,
  layout: TrimLayoutConfig,
  resolveMediaPath: (mediaFile: string) => string | null,
  hitRegistry: HitAnchorRegistry,
  anchorLabel?: string
): string {
  const resolved = plates
    .map((card) => {
      const rel = resolveMediaPath(card.file);
      return rel ? { card, rel } : null;
    })
    .filter((x): x is { card: BookIrExhibitionPlateCard; rel: string } => x !== null);

  if (resolved.length === 0) {
    return '';
  }

  const lines: string[] = [];
  for (let i = 0; i < resolved.length; i += 2) {
    const pair = resolved.slice(i, i + 2);
    const isFirst = i === 0;
    lines.push(`#pagebreak()`);
    if (isFirst) {
      lines.push(`#metadata(none) <kinloom-drop-page>`);
      if (anchorLabel) {
        lines.push(`#metadata(none) <${anchorLabel}>`);
      }
    }
    const pFirstNum = pair[0]?.card.plateNumber ?? i + 1;
    const pLastNum = pair[pair.length - 1]?.card.plateNumber ?? pFirstNum;
    const contRangeSub =
      pFirstNum === pLastNum ? `Exhibition Plate ${pFirstNum}` : `Exhibition Plates ${pFirstNum}–${pLastNum}`;
    lines.push(`#set-sec("${escapeTypstString(sectionTitle)}")`);
    if (isFirst) {
      lines.push(
        `#section-header([${escapeTypst(openerHeading)}], subtitle-txt: [${escapeTypst(openerSubtitle)}], outlined: ${anchorLabel ? 'true' : 'false'})`
      );
    } else {
      lines.push(
        `#section-header([${escapeTypst(continuedHeading)}], subtitle-txt: [${escapeTypst(contRangeSub)}], continued: true, outlined: false)`
      );
    }

    const resolvePlateH = (card: BookIrExhibitionPlateCard, defaultIn: number): string =>
      `${Math.min(defaultIn, card.maxHeightIn ?? defaultIn).toFixed(2)}in`;

    if (pair.length === 1 && pair[0]) {
      const { card, rel } = pair[0];
      const safePath = escapeTypstPathLiteral(rel);
      const cropExpr = formatCropExprTypst(card.cropInsets, card.needsNegativeCrop ? 0.055 : 0.0);
      const maxH = resolvePlateH(card, layout.isCompactHeight ? 3.3 : 4.4);
      lines.push(`#v(8pt)`);
      lines.push(
        `#grid(columns: ${layout.isNarrowPortrait ? '(1fr)' : '(1.42fr, 1fr)'}, column-gutter: 18pt, row-gutter: 10pt, align: (center + horizon, left + horizon),`
      );
      lines.push(
        `  box(fill: mat, stroke: 0.5pt + badge-border, inset: 11pt)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr})],`
      );
      const cardHits =
        hitRegistry.emitPlaceHits(card.mentionedPlaceIds) +
        hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '');
      lines.push(`  [`);
      lines.push(
        `    ${cardHits}#text(size: 7.4pt, tracking: 0.16em, fill: kicker)[PLATE ${card.plateNumber}]`
      );
      lines.push(`    #v(4pt)`);
      lines.push(
        `    #par(first-line-indent: 0pt, justify: false, leading: 0.38em)[#text(size: 11.5pt, weight: "semibold", fill: navy, hyphenate: false)[${renderStyledPlateTextTypst(card.title)}]]`
      );
      if (card.context) {
        lines.push(`    #v(4pt)`);
        lines.push(
          `    #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[#text(size: 8.6pt, fill: ink, hyphenate: false)[${renderStyledPlateTextTypst(card.context)}]]`
        );
      }
      if (card.metaLine || card.rightsLine) {
        lines.push(`    #v(4pt)`);
        lines.push(
          `    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.0pt, style: "italic", fill: muted, hyphenate: false)[${renderStyledPlateTextTypst(card.metaLine || card.rightsLine)}]]`
        );
      }
      lines.push(`  ],`);
      lines.push(`)`);
    } else if (layout.isTallPortrait) {
      // Portrait Quarto: 2-row horizontal museum exhibition layout (tight mat left | scholarly label right)
      for (let pIdx = 0; pIdx < pair.length; pIdx += 1) {
        const entry = pair[pIdx];
        if (!entry) continue;
        const { card, rel } = entry;
        const safePath = escapeTypstPathLiteral(rel);
        const cropExpr = formatCropExprTypst(card.cropInsets, card.needsNegativeCrop ? 0.055 : 0.0);
        const maxH = resolvePlateH(card, 2.85);
        if (pIdx > 0) lines.push(`#v(14pt)`);
        lines.push(
          `#grid(columns: (1.42fr, 1fr), column-gutter: 16pt, align: (center + horizon, left + horizon),`
        );
        lines.push(
          `  box(fill: mat, stroke: 0.5pt + badge-border, inset: 10pt)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr})],`
        );
        const cardHits =
          hitRegistry.emitPlaceHits(card.mentionedPlaceIds) +
          hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '');
        lines.push(`  [`);
        lines.push(
          `    ${cardHits}#text(size: 7.2pt, tracking: 0.16em, fill: kicker)[PLATE ${card.plateNumber}]`
        );
        lines.push(`    #v(3.5pt)`);
        lines.push(
          `    #par(first-line-indent: 0pt, justify: false, leading: 0.38em)[#text(size: 10.6pt, weight: "semibold", fill: navy, hyphenate: false)[${renderStyledPlateTextTypst(card.title)}]]`
        );
        if (card.context) {
          lines.push(`    #v(3.5pt)`);
          lines.push(
            `    #par(first-line-indent: 0pt, justify: false, leading: 0.45em)[#text(size: 8.4pt, fill: ink, hyphenate: false)[${renderStyledPlateTextTypst(card.context)}]]`
          );
        }
        if (card.metaLine || card.rightsLine) {
          lines.push(`    #v(3.5pt)`);
          lines.push(
            `    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 7.9pt, style: "italic", fill: muted, hyphenate: false)[${renderStyledPlateTextTypst(card.metaLine || card.rightsLine)}]]`
          );
        }
        lines.push(`  ],`);
        lines.push(`)`);
      }
    } else {
      // Landscape or Narrow Trade: side-by-side 2-column (landscape) or stacked (trade) cards
      const cols = layout.isNarrowPortrait ? '(1fr)' : '(1fr, 1fr)';
      const baseImgH = layout.isNarrowPortrait ? 1.85 : layout.isCompactHeight ? 2.1 : 2.72;
      lines.push(`#grid(columns: ${cols}, column-gutter: 16pt, row-gutter: 12pt,`);
      for (const { card, rel } of pair) {
        const safePath = escapeTypstPathLiteral(rel);
        const cropExpr = formatCropExprTypst(card.cropInsets, card.needsNegativeCrop ? 0.055 : 0.0);
        const imgH = resolvePlateH(card, baseImgH);
        lines.push(`  [`);
        lines.push(
          `    #align(center)[#box(fill: mat, stroke: 0.5pt + badge-border, inset: 9pt)[#kin-tight-art("${safePath}", 100%, ${imgH}, frame-inset: 2pt, crop: ${cropExpr})]]`
        );
        const cardHits =
          hitRegistry.emitPlaceHits(card.mentionedPlaceIds) +
          hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '');
        lines.push(`    #v(5pt)`);
        lines.push(
          `    ${cardHits}#text(size: 7.0pt, tracking: 0.15em, fill: kicker)[PLATE ${card.plateNumber}]`
        );
        lines.push(`    #v(2.5pt)`);
        lines.push(
          `    #par(first-line-indent: 0pt, justify: false, leading: 0.38em)[#text(size: 9.8pt, weight: "semibold", fill: navy, hyphenate: false)[${renderStyledPlateTextTypst(card.title)}]]`
        );
        if (card.context) {
          lines.push(`    #v(2.5pt)`);
          lines.push(
            `    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.1pt, fill: ink, hyphenate: false)[${renderStyledPlateTextTypst(card.context)}]]`
          );
        }
        if (card.metaLine || card.rightsLine) {
          lines.push(`    #v(2.5pt)`);
          lines.push(
            `    #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.6pt, style: "italic", fill: muted, hyphenate: false)[${renderStyledPlateTextTypst(card.metaLine || card.rightsLine)}]]`
          );
        }
        lines.push(`  ],`);
      }
      lines.push(`)`);
    }
  }

  return lines.join('\n');
}

function estimateNarrativeBlockPt(
  blk: BookIrNarrativeBlock,
  charsPerLine: number,
  lineHeightPt: number
): number {
  if (blk.kind === 'heading') {
    return 17;
  }
  if (blk.kind === 'blockquote') {
    const lines = Math.max(1, Math.ceil(blk.plainText.length / Math.max(24, charsPerLine - 6)));
    return lines * (lineHeightPt * 0.94) + 14;
  }
  const lines = Math.max(1, Math.ceil(blk.plainText.length / charsPerLine));
  return lines * lineHeightPt + 5.2;
}

function estimateInlineExhibitPt(
  ex: BookIrInlineExhibit,
  variant: 'rail' | 'main' | 'continuation',
  layout: TrimLayoutConfig
): number {
  if (variant === 'rail') {
    return (layout.isCompactHeight ? 1.3 : 1.68) * 72 + 52;
  }
  if (
    (ex.aspectRatio <= 1.08 &&
      !layout.isNarrowPortrait &&
      (variant === 'main' || layout.continuationCols === 1)) ||
    (layout.isNarrowPortrait && ex.aspectRatio < 0.85)
  ) {
    const isTallDoc = ex.aspectRatio < 0.75;
    const hIn = layout.isNarrowPortrait
      ? 1.52
      : layout.isCompactHeight
        ? isTallDoc
          ? 1.78
          : 1.44
        : isTallDoc
          ? 2.22
          : 1.78;
    return hIn * 72 + 26;
  }
  const hIn = layout.isCompactHeight ? 1.46 : variant === 'continuation' ? 1.78 : 1.88;
  return hIn * 72 + 56;
}

function estimateEventRowPt(ev: BookIrEventItem, charsPerEventDescLine: number): number {
  const titleTxt = ev.titleLabel ?? (ev.description ? `${ev.kind}: ${ev.description}` : ev.kind);
  const placeLen = ev.placeLabel ? ev.placeLabel.length + 3 : 0;
  const lines = Math.max(1, Math.ceil((titleTxt.length + placeLen) / charsPerEventDescLine));
  return lines * 10.2 + 5.0;
}

function emitPersonDossier(
  dossier: BookIrPersonDossier,
  chapterTitle: string,
  layout: TrimLayoutConfig,
  hitRegistry: HitAnchorRegistry,
  resolveMediaPath?: ((mediaFile: string) => string | null) | undefined
): string {
  const parts: string[] = [];
  const pStartLbl = safeLabelId('pstart', dossier.id);
  const pEndLbl = safeLabelId('pend', dossier.id);
  const dossierNumPrefix = dossier.dossierNumber ? `${dossier.dossierNumber}. ` : '';
  const genLabel = dossier.generationRoman
    ? `Generation ${dossier.generationRoman} · ${dossier.lifespan}`
    : dossier.lifespan;

  const resolvedPortrait =
    dossier.portraitFile && resolveMediaPath ? resolveMediaPath(dossier.portraitFile) : null;

  // Separate inline exhibits into resolved raster items
  const allInlineExhibits = dossier.inlineExhibits ?? [];
  const resolvedExhibits = allInlineExhibits
    .map((ex) => {
      const rel = resolveMediaPath ? resolveMediaPath(ex.file) : null;
      return rel ? { ex, rel } : null;
    })
    .filter((x): x is { ex: BookIrInlineExhibit; rel: string } => x !== null);

  let railExhibits = resolvedExhibits.filter((x) => x.ex.placement === 'rail');
  const rawMainOpenerExhibits = resolvedExhibits.filter((x) => x.ex.placement === 'opener-main');
  const rawContExhibits = resolvedExhibits.filter((x) => x.ex.placement === 'continuation');

  // Synthesize narrativeBlocks fallback if compiled without structured narrativeBlocks
  const blocks: readonly BookIrNarrativeBlock[] =
    dossier.narrativeBlocks && dossier.narrativeBlocks.length > 0
      ? dossier.narrativeBlocks
      : dossier.biographyParagraphs.map((p, idx) => {
          if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
            return {
              kind: 'heading',
              plainText: p.slice(2, -2),
              runs: [{ kind: 'text', text: p.slice(2, -2) }],
            };
          }
          return {
            kind: 'paragraph',
            plainText: p,
            runs: [{ kind: 'text', text: p }],
            ...(idx === 0 ? { dropCap: true } : {}),
          };
        });

  // Calibrated point-budget solver for Asymmetric 2-Column Opener vs Continuation
  const availHeightPt = (layout.pageHeightIn - layout.topMarginIn - layout.bottomMarginIn) * 72 - 8;
  const safeOpenerBudgetPt = availHeightPt - 12;
  const mainColWidthIn = Math.max(
    2.4,
    layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - layout.railWidthIn - layout.railGapIn
  );
  const charsPerMainLine = Math.max(28, Math.floor((mainColWidthIn * 72) / (layout.bodyFontPt * 0.392)));
  const lineHeightPt = layout.bodyFontPt * 1.26;
  const pillPlusGutterIn = layout.isNarrowPortrait ? (41 + 12) / 72 : (48 + 12) / 72;
  const charsPerEventDescLine = Math.max(
    18,
    Math.floor(
      ((mainColWidthIn - (layout.isNarrowPortrait ? 0.74 : 1.06) - pillPlusGutterIn) * 72) / (8.2 * 0.358)
    )
  );

  // 1. Check Left Rail height budget so rail never spills onto an unheaded page 2
  const portraitPt = resolvedPortrait
    ? (layout.isNarrowPortrait ? 1.28 : layout.isCompactHeight ? 1.56 : 1.98) * 72 + 42
    : 0;
  const kin = dossier.kinship;
  const parentCount = kin ? kin.parents.length : dossier.parentNames.length;
  const spouseCount = kin ? kin.spouses.length : dossier.spouseNames.length;
  const kinRowPt = layout.isNarrowPortrait ? 20 : 15.5;
  const railBasePt =
    portraitPt + 56 + (parentCount + spouseCount > 0 ? 28 + (parentCount + spouseCount) * kinRowPt : 0);

  const promotedFromRail: Array<{ ex: BookIrInlineExhibit; rel: string }> = [];
  if (railExhibits.length > 0) {
    const exPt = railExhibits.reduce(
      (sum, item) => sum + estimateInlineExhibitPt(item.ex, 'rail', layout),
      0
    );
    const minChildRowsPt = (kin ? Math.min(3, kin.children.length) : 0) * kinRowPt + 18;
    if (railBasePt + minChildRowsPt + exPt > availHeightPt * 0.92) {
      promotedFromRail.push(...railExhibits);
      railExhibits = [];
    }
  }
  const railExPt = railExhibits.reduce(
    (sum, item) => sum + estimateInlineExhibitPt(item.ex, 'rail', layout),
    0
  );
  const remRailForChildrenPt = Math.max(0, availHeightPt * 0.91 - railBasePt - railExPt - 20);
  const dynamicMaxRailChildren = Math.max(2, Math.min(12, Math.floor(remRailForChildrenPt / kinRowPt)));

  // 2. Greedily pack Main Opener Column narrative blocks + interleaved inline exhibits
  const mainBannerPt = 44 + (dossier.narrativeLeadTitle ? 18 : 0);
  let usedMainPt = mainBannerPt;
  let openerBlockSplit = 0;

  // Map rawMainOpenerExhibits by their anchor block index
  const mainExByBlock = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
  for (const item of rawMainOpenerExhibits) {
    const anchor = Math.max(0, Math.min(Math.max(0, blocks.length - 1), item.ex.afterBlockIndex ?? 0));
    const list = mainExByBlock.get(anchor) ?? [];
    list.push(item);
    mainExByBlock.set(anchor, list);
  }

  const keptOpenerMainByBlock = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
  const promotedMainExhibits: Array<{ ex: BookIrInlineExhibit; rel: string }> = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (!blk) continue;
    const bPt = estimateNarrativeBlockPt(blk, charsPerMainLine, lineHeightPt);
    if (i > 0 && usedMainPt + bPt > safeOpenerBudgetPt) {
      break;
    }
    usedMainPt += bPt;
    openerBlockSplit = i + 1;

    const candidateExhibits = mainExByBlock.get(i) ?? [];
    for (const item of candidateExhibits) {
      const exPt = estimateInlineExhibitPt(item.ex, 'main', layout);
      if (usedMainPt + exPt <= safeOpenerBudgetPt) {
        usedMainPt += exPt;
        const arr = keptOpenerMainByBlock.get(i) ?? [];
        arr.push(item);
        keptOpenerMainByBlock.set(i, arr);
      } else {
        promotedMainExhibits.push(item);
      }
    }
  }

  // Push any opener-main exhibits anchored at >= openerBlockSplit into continuation
  for (const [bIdx, list] of mainExByBlock.entries()) {
    if (bIdx >= openerBlockSplit) {
      promotedMainExhibits.push(...list);
    }
  }

  // Never leave a trailing subheading stranded at the bottom of the opener
  while (openerBlockSplit > 1 && blocks[openerBlockSplit - 1]?.kind === 'heading') {
    openerBlockSplit -= 1;
    usedMainPt = Math.max(mainBannerPt, usedMainPt - 23);
  }

  // Absorb a single short trailing paragraph onto opener if no continuation exhibits or events exist
  if (
    blocks.length === openerBlockSplit + 1 &&
    promotedMainExhibits.length === 0 &&
    promotedFromRail.length === 0 &&
    rawContExhibits.length === 0 &&
    dossier.events.length === 0
  ) {
    const lastBlk = blocks[openerBlockSplit];
    if (lastBlk) {
      const lastPt = estimateNarrativeBlockPt(lastBlk, charsPerMainLine, lineHeightPt);
      if (usedMainPt + lastPt <= availHeightPt * 0.95) {
        openerBlockSplit = blocks.length;
        usedMainPt += lastPt;
      }
    }
  }

  const openerBlocks = blocks.slice(0, openerBlockSplit);
  const continuationBlocks = blocks.slice(openerBlockSplit);

  const finalContExhibits = [...promotedFromRail, ...promotedMainExhibits, ...rawContExhibits].sort(
    (a, b) => a.ex.figNum - b.ex.figNum
  );

  // Account for stub lead paragraph & estimate stub ledger height so stub openers NEVER overflow onto dangling-vline pages!
  if (openerBlocks.length === 0 && dossier.stubContext?.leadSegments?.length) {
    const leadChars = dossier.stubContext.leadSegments.reduce(
      (s, seg) => s + seg.text.length + (seg.personInScope ? 7 : 0),
      0
    );
    const leadLines = Math.max(1, Math.ceil(leadChars / charsPerMainLine));
    usedMainPt += leadLines * lineHeightPt + 8;
  }

  let estStubLedgerPt = 0;
  if (dossier.stubContext) {
    const sc = dossier.stubContext;
    const stubRowCharsPerLine = Math.max(
      18,
      Math.floor(((mainColWidthIn - (layout.isNarrowPortrait ? 0.74 : 0.94) - 0.084) * 72) / (8.1 * 0.365))
    );
    const stubCitCharsPerLine = Math.max(22, Math.floor((mainColWidthIn * 72) / (7.9 * 0.365)));
    if (sc.rows.length > 0) {
      const rowsPt = sc.rows.reduce((sum, r) => {
        const cLen = r.segments.reduce((a, seg) => a + seg.text.length + (seg.personInScope ? 7 : 0), 0);
        return sum + Math.max(1, Math.ceil(cLen / stubRowCharsPerLine)) * 9.8 + 6.4;
      }, 0);
      estStubLedgerPt += 20 + rowsPt;
    }
    if (sc.citedSources.length > 0 || sc.archivalScans.length > 0) {
      const citPt = sc.citedSources.reduce(
        (sum, c) =>
          sum + Math.max(1, Math.ceil((c.formattedText.length + 8) / stubCitCharsPerLine)) * 9.5 + 5.2,
        0
      );
      const scansPt = sc.archivalScans.reduce(
        (sum, s) => sum + Math.max(1, Math.ceil((s.length + 15) / stubCitCharsPerLine)) * 9.5 + 5.2,
        0
      );
      estStubLedgerPt += 20 + citPt + scansPt;
    }
  }

  // 3. Pack Opener Events when prose concludes on the opener
  let visibleEventCount = 0;
  let usedOpenerEventsPt = 0;
  if (
    continuationBlocks.length === 0 &&
    dossier.events.length > 0 &&
    (finalContExhibits.length === 0 || safeOpenerBudgetPt - usedMainPt >= 96)
  ) {
    const allRowPts = dossier.events.map((ev) => estimateEventRowPt(ev, charsPerEventDescLine));
    const totalAllEventsPt = 24 + allRowPts.reduce((a, b) => a + b, 0);
    const rowPts: number[] = [];
    if (
      finalContExhibits.length === 0 &&
      usedMainPt + totalAllEventsPt + estStubLedgerPt <= availHeightPt - 6
    ) {
      visibleEventCount = dossier.events.length;
      rowPts.push(...allRowPts);
    } else {
      let evBudgetLeft = safeOpenerBudgetPt - usedMainPt - 26;
      for (let ei = 0; ei < dossier.events.length; ei += 1) {
        const rPt = allRowPts[ei] ?? 17;
        if (evBudgetLeft - rPt < (ei < dossier.events.length - 1 ? 14 : 0)) {
          break;
        }
        evBudgetLeft -= rPt;
        rowPts.push(rPt);
        visibleEventCount += 1;
      }
    }
    const remEvents = dossier.events.length - visibleEventCount;
    if (remEvents > 0 && remEvents <= 2 && visibleEventCount >= 4) {
      visibleEventCount = Math.max(2, dossier.events.length - 3);
    }
    if (visibleEventCount === 1 && dossier.events.length > 1) {
      visibleEventCount = 0;
    }
    usedOpenerEventsPt =
      visibleEventCount > 0
        ? 24 +
          rowPts.slice(0, visibleEventCount).reduce((a, b) => a + b, 0) +
          (visibleEventCount < dossier.events.length ? 14 : 0)
        : dossier.events.length > 0 && finalContExhibits.length === 0
          ? 14
          : 0;
  }

  const openerEvents = dossier.events.slice(0, visibleEventCount);
  const overflowEvents = dossier.events.slice(visibleEventCount);

  const placeStubLedgerOnOpener =
    Boolean(dossier.stubContext) &&
    continuationBlocks.length === 0 &&
    finalContExhibits.length === 0 &&
    overflowEvents.length === 0 &&
    usedMainPt + usedOpenerEventsPt + estStubLedgerPt <= availHeightPt - 8;
  const spillStubLedgerToContinuation = Boolean(dossier.stubContext) && !placeStubLedgerOnOpener;

  // Start dossier on its own archival page
  parts.push(`#pagebreak(weak: true)`);
  parts.push(`#set-sec("${escapeTypstString(chapterTitle)}")`);
  parts.push(`#metadata((kind: "person", id: "${escapeTypstString(dossier.id)}")) <kinloom-ref>`);
  parts.push(`#metadata(none) <${pStartLbl}>`);

  // Build Left Rail Content
  const railLines: string[] = [];
  if (resolvedPortrait) {
    const safePortrait = escapeTypstPathLiteral(resolvedPortrait);
    const maxPortraitH = layout.isNarrowPortrait ? '1.30in' : layout.isCompactHeight ? '1.58in' : '2.02in';
    const railInnerMaxWIn = Math.max(0.95, layout.railWidthIn - 0.18);
    const maxPortraitWExpr =
      dossier.portraitMaxWidthIn !== undefined && dossier.portraitMaxWidthIn < railInnerMaxWIn
        ? `${dossier.portraitMaxWidthIn.toFixed(2)}in`
        : '100%';
    const portraitCropExpr = formatCropExprTypst(dossier.portraitCropInsets);
    const capText = (dossier.portraitCaption || dossier.displayName).replace(/\.+$/, '').trim();
    const provPart = dossier.portraitProvenance
      ? ` · ${escapeTypst(dossier.portraitProvenance.replace(/\.+$/, '').trim())}`
      : '';
    railLines.push(`#box(fill: mat, stroke: 0.5pt + badge-border, inset: 6pt, width: 100%)[`);
    railLines.push(
      `  #align(center)[#kin-tight-art("${safePortrait}", ${maxPortraitWExpr}, ${maxPortraitH}, frame-inset: 1.5pt, crop: ${portraitCropExpr})]`
    );
    railLines.push(`  #v(4pt)`);
    railLines.push(
      `  #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.3pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(capText)}${provPart}.]]`
    );
    railLines.push(`]`);
  }

  // Vital Record Ledger (with BORN/BAPTIZED & DIED/BURIED labels + fine-grained place hit anchors)
  const birthLbl = dossier.vitalBirthLabel ?? 'BORN';
  const deathLbl = dossier.vitalDeathLabel ?? 'DIED';
  const vitalLabelColW = birthLbl.length > 5 || deathLbl.length > 5 ? '44pt' : '32pt';
  const vitalHits = hitRegistry.emitPlaceHits(dossier.vitalPlaceIds, dossier.id);

  railLines.push(`#rail-label("Vital Record Ledger")`);
  if (vitalHits) {
    railLines.push(vitalHits);
  }
  const vitalBirth =
    dossier.vitalBirthLine ??
    ([dossier.birthDateLabel, dossier.birthPlace].filter(Boolean).join(' · ') || undefined);
  const vitalDeath =
    dossier.vitalDeathLine ??
    ([dossier.deathDateLabel, dossier.deathPlace].filter(Boolean).join(' · ') || undefined);

  railLines.push(`#table(`);
  railLines.push(`  columns: (${vitalLabelColW}, 1fr),`);
  railLines.push(`  column-gutter: 5pt,`);
  railLines.push(`  inset: (x: 0pt, y: 2.5pt),`);
  railLines.push(`  stroke: none,`);
  if (vitalBirth) {
    railLines.push(
      `  [#text(size: 6.4pt, weight: "semibold", tracking: 0.07em, fill: muted)[${escapeTypst(birthLbl)}]], [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.8pt, fill: ink, hyphenate: false)[${escapeTypst(vitalBirth)}]]],`
    );
  }
  if (vitalDeath) {
    railLines.push(
      `  [#text(size: 6.4pt, weight: "semibold", tracking: 0.07em, fill: muted)[${escapeTypst(deathLbl)}]], [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.8pt, fill: ink, hyphenate: false)[${escapeTypst(vitalDeath)}]]],`
    );
  }
  if (!vitalBirth && !vitalDeath) {
    railLines.push(
      `  [#text(size: 6.4pt, weight: "semibold", tracking: 0.07em, fill: muted)[SPAN]], [#text(size: 7.8pt, fill: ink, hyphenate: false)[${escapeTypst(dossier.lifespan)}]],`
    );
    if (dossier.primaryPlaceLabel) {
      railLines.push(
        `  [#text(size: 6.4pt, weight: "semibold", tracking: 0.07em, fill: muted)[PLACE]], [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.8pt, fill: ink, hyphenate: false)[${escapeTypst(dossier.primaryPlaceLabel)}]]],`
      );
    }
  }
  railLines.push(`)`);

  // Documented Kinship
  const hasStructuredKin =
    kin && (kin.parents.length > 0 || kin.spouses.length > 0 || kin.children.length > 0);
  const hasFallbackKin =
    !hasStructuredKin &&
    (dossier.parentNames.length > 0 || dossier.spouseNames.length > 0 || dossier.childNames.length > 0);

  const renderKinLinkItem = (item: BookIrKinLink): string => {
    const hit = item.inScope ? hitRegistry.emitPersonMentionHits([item.personId], dossier.id) : '';
    const numPart = item.numeral ? `#emph[${escapeTypst(item.numeral)}] ` : '';
    const spanPart = item.lifespan ? ` #box[(${escapeTypst(item.lifespan)})]` : '';
    const refPart = item.inScope ? ` #kin-person-ref("${safeLabelId('pstart', item.personId)}")` : '';
    const marPart = item.marriageDateLabel
      ? `\\ #h(3pt)#text(size: 7.2pt, style: "italic", fill: muted)[m. ${escapeTypst(item.marriageDateLabel)}]`
      : '';
    const hangOpt = item.numeral ? ', hanging-indent: 0.95em' : ', hanging-indent: 0.7em';
    return `#par(first-line-indent: 0pt${hangOpt}, justify: false, leading: 0.40em, spacing: 0.28em)[${hit}#text(size: 7.8pt, fill: ink, hyphenate: false)[${numPart}${escapeTypst(item.displayName)}${spanPart}${refPart}${marPart}]]`;
  };

  if (hasStructuredKin && kin) {
    railLines.push(`#rail-label("Documented Kinship")`);
    if (kin.parents.length > 0) {
      const bioP = kin.parents.filter((p) => !p.isAdoptive);
      const adoptP = kin.parents.filter((p) => p.isAdoptive);
      if (bioP.length > 0 && adoptP.length > 0) {
        railLines.push(
          `#block(above: 3pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[BIOLOGICAL PARENTS]]`
        );
        for (const p of bioP) railLines.push(renderKinLinkItem(p));
        railLines.push(
          `#block(above: 4pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[ADOPTIVE PARENTS]]`
        );
        for (const p of adoptP) railLines.push(renderKinLinkItem(p));
      } else if (adoptP.length > 0) {
        const adoptHead = adoptP.length === 1 ? 'ADOPTIVE PARENT' : 'ADOPTIVE PARENTS';
        railLines.push(
          `#block(above: 3pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[${adoptHead}]]`
        );
        for (const p of adoptP) railLines.push(renderKinLinkItem(p));
      } else {
        const parHead = kin.parents.length === 1 ? 'PARENT' : 'PARENTS';
        railLines.push(
          `#block(above: 3pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[${parHead}]]`
        );
        for (const p of kin.parents) railLines.push(renderKinLinkItem(p));
      }
    }
    if (kin.spouses.length > 0) {
      const spHead = kin.spouses.length === 1 ? 'SPOUSE' : 'SPOUSES';
      railLines.push(
        `#block(above: 5pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[${spHead}]]`
      );
      for (const s of kin.spouses) railLines.push(renderKinLinkItem(s));
    }
    if (kin.children.length > 0) {
      const effectiveMaxChildren =
        kin.children.length === dynamicMaxRailChildren + 1 ? kin.children.length : dynamicMaxRailChildren;
      const shown = kin.children.slice(0, effectiveMaxChildren);
      const hiddenChildren = kin.children.slice(shown.length);
      if (hiddenChildren.length > 0) {
        const hiddenHits = hitRegistry.emitPersonMentionHits(
          hiddenChildren.filter((c) => c.inScope).map((c) => c.personId),
          dossier.id
        );
        if (hiddenHits) railLines.push(hiddenHits);
      }
      const childHead = kin.children.length === 1 ? 'CHILD' : 'CHILDREN';
      railLines.push(
        `#block(above: 5pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[${childHead} #text(tracking: 0pt)[(${kin.children.length})]]]`
      );
      let prevCoParent = '';
      for (const c of shown) {
        if (c.coParentLabel && c.coParentLabel !== prevCoParent) {
          prevCoParent = c.coParentLabel;
          railLines.push(
            `#block(above: 2pt, below: 1.5pt)[#text(size: 6.3pt, style: "italic", fill: muted, hyphenate: false)[(${escapeTypst(c.coParentLabel)})]]`
          );
        }
        railLines.push(renderKinLinkItem(c));
      }
      if (hiddenChildren.length > 0) {
        railLines.push(
          `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.4pt, style: "italic", fill: muted)[+${escapeTypst(pluralize(hiddenChildren.length, 'additional child', 'additional children'))} recorded]]`
        );
      }
    }
  } else if (hasFallbackKin) {
    railLines.push(`#rail-label("Documented Kinship")`);
    if (dossier.parentNames.length > 0) {
      railLines.push(
        `#block(above: 3pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[PARENTS]]`
      );
      for (const nm of dossier.parentNames) {
        railLines.push(
          `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.8pt)[${escapeTypst(nm)}]]`
        );
      }
    }
    if (dossier.spouseNames.length > 0) {
      railLines.push(
        `#block(above: 5pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[SPOUSE(S)]]`
      );
      for (const nm of dossier.spouseNames) {
        railLines.push(
          `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.8pt)[${escapeTypst(nm)}]]`
        );
      }
    }
    if (dossier.childNames.length > 0) {
      railLines.push(
        `#block(above: 5pt, below: 2pt)[#text(size: 6.5pt, tracking: 0.1em, fill: muted)[CHILDREN]]`
      );
      for (const nm of dossier.childNames.slice(0, 8)) {
        railLines.push(
          `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.8pt)[${escapeTypst(nm)}]]`
        );
      }
    }
  }

  for (const { ex, rel } of railExhibits) {
    railLines.push(emitInlineExhibitCardTypst(ex, rel, 'rail', layout));
  }

  // Build Right Main Column Content
  const mainLines: string[] = [];
  mainLines.push(
    `#dossier-banner(` +
      `heading(level: 2, outlined: true)[${escapeTypst(dossierNumPrefix + dossier.displayName)}], ` +
      `text(size: ${layout.isNarrowPortrait ? '8.6pt' : '9.6pt'}, style: "italic", fill: muted)[${escapeTypst(genLabel)}]` +
      `)`
  );

  if (dossier.narrativeLeadTitle && openerBlocks.length > 0) {
    const formattedLead = formatSubheadMarkupTypst(dossier.narrativeLeadTitle);
    mainLines.push(
      `#block(sticky: true, above: 6.5pt, below: 4.5pt, width: 100%)[#par(justify: false, first-line-indent: 0pt, leading: 0.38em)[#text(size: 7.5pt, weight: "semibold", tracking: 0.11em, fill: navy, hyphenate: false)[${formattedLead}]]]`
    );
  }

  if (openerBlocks.length > 0) {
    let prevWasParagraph = false;
    openerBlocks.forEach((blk, idx) => {
      const indent = prevWasParagraph && blk.kind === 'paragraph';
      const blkHits =
        hitRegistry.emitPlaceHits(blk.mentionedPlaceIds, dossier.id) +
        hitRegistry.emitPersonMentionHits(blk.mentionedPersonIds, dossier.id);
      const nextIsQuote = openerBlocks[idx + 1]?.kind === 'blockquote' && !keptOpenerMainByBlock.has(idx);
      mainLines.push(
        emitNarrativeBlockTypst(blk, idx === 0 || !prevWasParagraph, indent, blkHits, nextIsQuote)
      );
      prevWasParagraph = blk.kind === 'paragraph';

      const interleaved = keptOpenerMainByBlock.get(idx);
      if (interleaved) {
        for (const { ex, rel } of interleaved) {
          mainLines.push(emitInlineExhibitCardTypst(ex, rel, 'main', layout));
          prevWasParagraph = false;
        }
      }
    });
  } else if (dossier.stubContext?.leadSegments && dossier.stubContext.leadSegments.length > 0) {
    mainLines.push(
      `#par(first-line-indent: 0pt, spacing: 0.5em)[${emitStubSegmentsTypst(dossier.stubContext.leadSegments, dossier.id, hitRegistry)}]`
    );
  } else if (continuationBlocks.length === 0) {
    mainLines.push(
      `#par(first-line-indent: 0pt)[#text(size: 8.8pt, style: "italic", fill: muted)[Documented in vital registers and chronological life events below.]]`
    );
  }

  if (openerEvents.length > 0) {
    mainLines.push(
      emitEventsTableTypst(openerEvents, 'Chronological Life Events', layout, dossier.id, hitRegistry)
    );
    if (overflowEvents.length > 0) {
      mainLines.push(
        `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.6pt, style: "italic", fill: muted)[Additional life events continue on following page (${pluralize(overflowEvents.length, 'additional event')} recorded).]]`
      );
    }
  } else if (overflowEvents.length > 0 && continuationBlocks.length === 0 && finalContExhibits.length === 0) {
    mainLines.push(
      `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.6pt, style: "italic", fill: muted)[Chronological life events continue on following page (${pluralize(overflowEvents.length, 'documented event')} recorded).]]`
    );
  }

  // Grounded Stub-Person Archival Context Ledger
  const emitStubLedgerBlock = (targetLines: string[]): void => {
    if (!dossier.stubContext) return;
    const sc = dossier.stubContext;
    if (sc.rows.length > 0) {
      targetLines.push(`#block(above: 9pt, below: 4pt, width: 100%)[`);
      targetLines.push(`  #rail-label("Archival Record & Kinship Context")`);
      targetLines.push(`  #table(`);
      targetLines.push(`    columns: (${layout.isNarrowPortrait ? '0.74in' : '0.94in'}, 1fr),`);
      targetLines.push(`    column-gutter: 6pt,`);
      targetLines.push(`    inset: (x: 0pt, y: 3.2pt),`);
      targetLines.push(`    stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`);
      for (const row of sc.rows) {
        const rowPlaceHits = hitRegistry.emitPlaceHits(row.placeIds, dossier.id);
        targetLines.push(
          `    [${rowPlaceHits}#text(size: 6.8pt, weight: "semibold", tracking: 0.08em, fill: muted, hyphenate: false)[${escapeTypst(row.label.toUpperCase())}]],` +
            ` [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 8.1pt, fill: ink, hyphenate: false)[${emitStubSegmentsTypst(row.segments, dossier.id, hitRegistry)}]]],`
        );
      }
      targetLines.push(`  )`);
      targetLines.push(`]`);
    }
    if (sc.citedSources.length > 0 || sc.archivalScans.length > 0) {
      const scanHits =
        hitRegistry.emitPlaceHits(sc.scanPlaceIds, dossier.id) +
        hitRegistry.emitPersonMentionHits(sc.scanPersonIds, dossier.id);
      targetLines.push(`#block(above: 7pt, below: 2pt, width: 100%)[`);
      targetLines.push(`  #rail-label("Cited Archival Sources & Documentary Evidence")`);
      if (scanHits) targetLines.push(`  ${scanHits}`);
      for (const cit of sc.citedSources) {
        const badge =
          cit.citationNum !== null
            ? `#kin-endnote-link("${safeLabelId('endnote', String(cit.citationNum))}", "Note ${cit.citationNum}")`
            : '';
        const formattedCit = renderCitationHtmlToTypst(cit.formattedHtml, cit.formattedText);
        targetLines.push(
          `  #block(above: 2pt, below: 3pt, inset: (bottom: 2.5pt), stroke: (bottom: 0.4pt + rule-soft), width: 100%)[` +
            `#par(first-line-indent: 0pt, hanging-indent: 3.4em, justify: false, leading: 0.42em)[` +
            `${badge ? `#text(font: mono-font, size: 7.0pt, weight: "semibold", fill: navy)[${badge}]#h(4.5pt)` : ''}` +
            `#text(size: 7.9pt, fill: ink, hyphenate: false)[${formattedCit}]]]`
        );
      }
      for (const scanCap of sc.archivalScans) {
        targetLines.push(
          `  #block(above: 2pt, below: 3pt, inset: (bottom: 2.5pt), stroke: (bottom: 0.4pt + rule-soft), width: 100%)[` +
            `#par(first-line-indent: 0pt, hanging-indent: 3.4em, justify: false, leading: 0.42em)[` +
            `#text(font: mono-font, size: 6.8pt, weight: "semibold", tracking: 0.06em, fill: kicker)[ARCHIVAL SCAN]#h(4.5pt)` +
            `#text(size: 7.8pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(scanCap)}]]]`
        );
      }
      targetLines.push(`]`);
    }
  };

  if (placeStubLedgerOnOpener) {
    emitStubLedgerBlock(mainLines);
  } else if (
    spillStubLedgerToContinuation &&
    continuationBlocks.length === 0 &&
    finalContExhibits.length === 0 &&
    overflowEvents.length === 0
  ) {
    mainLines.push(
      `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.6pt, style: "italic", fill: muted)[Archival record & cited documentary sources continue on following page.]]`
    );
  }

  // Emit Asymmetric Two-Column Opener Grid using native `grid.vline` (zero dangling vertical line!)
  const halfGapIn = roundToThousandth(layout.railGapIn / 2);
  const col0WidthIn = roundToThousandth(layout.railWidthIn + halfGapIn);
  parts.push(`#grid(`);
  parts.push(`  columns: (${col0WidthIn}in, 1fr),`);
  parts.push(`  column-gutter: 0pt,`);
  parts.push(
    `  inset: (x, y) => (left: if x == 1 { ${halfGapIn}in } else { 0pt }, right: if x == 0 { ${halfGapIn}in } else { 0pt }, y: 0pt),`
  );
  parts.push(`  align: (left + top, left + top),`);
  parts.push(`  grid.vline(x: 1, stroke: 0.55pt + rule),`);
  parts.push(`  [\n${railLines.join('\n')}\n  ],`);
  parts.push(`  [\n${mainLines.join('\n')}\n  ],`);
  parts.push(`)`);

  const emitContinuationPageHeader = (): void => {
    parts.push(`#pagebreak()`);
    parts.push(`#set-sec("${escapeTypstString(`${dossier.displayName} (continued)`)}")`);
    parts.push(
      `#dossier-banner(` +
        `text(size: ${layout.isNarrowPortrait ? '13.8pt' : '16.2pt'}, fill: navy)[${escapeTypst(dossier.displayName)} #text(size: ${layout.isNarrowPortrait ? '10.2pt' : '11.5pt'}, style: "italic", fill: muted)[(continued)]], ` +
        `text(size: ${layout.isNarrowPortrait ? '8.5pt' : '9.4pt'}, style: "italic", fill: muted)[${escapeTypst(genLabel)}]` +
        `)`
    );
  };

  // Emit Full-Width Continuation Page(s) for remaining biography prose, inline continuation exhibits, overflow life events, or spilled stub ledgers
  if (
    continuationBlocks.length > 0 ||
    finalContExhibits.length > 0 ||
    overflowEvents.length > 0 ||
    spillStubLedgerToContinuation
  ) {
    emitContinuationPageHeader();
    let usedContPageVertPt = 44;

    if (continuationBlocks.length > 0 || finalContExhibits.length > 0) {
      const exhibitsByRelIdx = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
      for (const item of finalContExhibits) {
        const rawAbs = item.ex.afterBlockIndex ?? openerBlockSplit;
        let relIdx =
          continuationBlocks.length > 0
            ? Math.min(continuationBlocks.length - 1, Math.max(0, rawAbs - openerBlockSplit))
            : 0;
        while (relIdx + 1 < continuationBlocks.length && continuationBlocks[relIdx]?.kind === 'heading') {
          relIdx += 1;
        }
        const arr = exhibitsByRelIdx.get(relIdx) ?? [];
        arr.push(item);
        exhibitsByRelIdx.set(relIdx, arr);
      }

      const streamItems: Array<{
        readonly markup: string;
        readonly isSticky: boolean;
        readonly estPt: number;
      }> = [];
      const contColWidthIn =
        layout.continuationCols === 2
          ? (layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - 0.32) / 2
          : layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn;
      const contCharsPerLine = Math.max(28, Math.floor((contColWidthIn * 72) / (layout.bodyFontPt * 0.495)));

      if (continuationBlocks.length === 0) {
        const singleExVariant = finalContExhibits.length === 1 ? 'main' : 'continuation';
        for (const item of finalContExhibits) {
          streamItems.push({
            markup: emitInlineExhibitCardTypst(item.ex, item.rel, singleExVariant, layout),
            isSticky: false,
            estPt: estimateInlineExhibitPt(item.ex, singleExVariant, layout),
          });
        }
      } else {
        let prevPara = false;
        continuationBlocks.forEach((blk, relIdx) => {
          const indent = prevPara && blk.kind === 'paragraph';
          const blkHits =
            hitRegistry.emitPlaceHits(blk.mentionedPlaceIds, dossier.id) +
            hitRegistry.emitPersonMentionHits(blk.mentionedPersonIds, dossier.id);
          const nextIsQuote =
            continuationBlocks[relIdx + 1]?.kind === 'blockquote' && !exhibitsByRelIdx.has(relIdx);
          streamItems.push({
            markup: emitNarrativeBlockTypst(blk, false, indent, blkHits, nextIsQuote),
            isSticky: blk.kind === 'heading' || (nextIsQuote && blk.plainText.length <= 230),
            estPt: estimateNarrativeBlockPt(blk, contCharsPerLine, lineHeightPt),
          });
          prevPara = blk.kind === 'paragraph';
          const attached = exhibitsByRelIdx.get(relIdx);
          if (attached) {
            for (const item of attached) {
              streamItems.push({
                markup: emitInlineExhibitCardTypst(item.ex, item.rel, 'continuation', layout),
                isSticky: false,
                estPt: estimateInlineExhibitPt(item.ex, 'continuation', layout),
              });
              prevPara = false;
            }
          }
        });
      }

      const totalContStreamPt = streamItems.reduce((acc, it) => acc + it.estPt, 0);
      const singlePageContCapPt = (availHeightPt - 52) * layout.continuationCols * 0.88;

      if (continuationBlocks.length === 0 && finalContExhibits.length === 1) {
        parts.push(streamItems.map((it) => it.markup).join('\n'));
        usedContPageVertPt += totalContStreamPt;
      } else if (
        layout.continuationCols === 2 &&
        totalContStreamPt <= singlePageContCapPt &&
        streamItems.length >= 2
      ) {
        // Fit-on-1-page balanced 2-column continuation so both columns terminate symmetrically above Life Events!
        const itemsTuple = streamItems.map((it) => `[\n${it.markup}\n]`).join(', ');
        const stickyTuple = streamItems.map((it) => (it.isSticky ? 'true' : 'false')).join(', ');
        parts.push(
          `#kin-balanced-cols(2, gutter: 0.32in, (${itemsTuple},), keep-with-next-flags: (${stickyTuple},))`
        );
        usedContPageVertPt += totalContStreamPt / 2 + 12;
      } else {
        // Multi-page continuation stream: chunk into explicit headed continuation pages so EVERY continuation page carries a proper banner!
        const perPageStreamCap = (availHeightPt - 54) * layout.continuationCols * 0.88;
        let sCursor = 0;
        let pageIdx = 0;
        while (sCursor < streamItems.length) {
          if (pageIdx > 0) {
            emitContinuationPageHeader();
          }
          let sSum = 0;
          let sEnd = sCursor;
          while (sEnd < streamItems.length) {
            const curIt = streamItems[sEnd];
            if (!curIt) break;
            if (sEnd > sCursor && sSum + curIt.estPt > perPageStreamCap) break;
            sSum += curIt.estPt;
            sEnd += 1;
          }
          while (sEnd > sCursor + 1 && streamItems[sEnd - 1]?.isSticky) {
            sEnd -= 1;
          }
          if (sEnd === sCursor + 1 && streamItems[sCursor]?.isSticky && sCursor + 2 <= streamItems.length) {
            sEnd = sCursor + 2;
          }
          const slice = streamItems.slice(sCursor, sEnd);
          const sliceSum = slice.reduce((a, b) => a + b.estPt, 0);
          if (layout.continuationCols === 2 && slice.length >= 2) {
            const itemsTuple = slice.map((it) => `[\n${it.markup}\n]`).join(', ');
            const stickyTuple = slice.map((it) => (it.isSticky ? 'true' : 'false')).join(', ');
            parts.push(
              `#kin-balanced-cols(2, gutter: 0.32in, (${itemsTuple},), keep-with-next-flags: (${stickyTuple},))`
            );
            usedContPageVertPt = 44 + sliceSum / 2 + 12;
          } else {
            parts.push(slice.map((it) => it.markup).join('\n'));
            usedContPageVertPt = 44 + sliceSum;
          }
          sCursor = sEnd;
          pageIdx += 1;
        }
      }
    }

    if (overflowEvents.length > 0) {
      const fullWidthIn = layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn;
      const contEventDescChars = Math.max(
        24,
        Math.floor(
          ((fullWidthIn - (layout.isNarrowPortrait ? 1.04 : 1.06) - pillPlusGutterIn) * 72) / (8.2 * 0.358)
        )
      );
      let evCursor = 0;
      let evFirstChunk = openerEvents.length === 0;
      while (evCursor < overflowEvents.length) {
        let remPagePt = availHeightPt - usedContPageVertPt - 14;
        // Start a fresh headed continuation page if fewer than 2 rows fit below prose/exhibits
        const probeFirstTwo =
          24 +
          overflowEvents
            .slice(evCursor, Math.min(overflowEvents.length, evCursor + 2))
            .reduce((s, e) => s + estimateEventRowPt(e, contEventDescChars), 0);
        if (usedContPageVertPt > 60 && remPagePt < probeFirstTwo) {
          emitContinuationPageHeader();
          usedContPageVertPt = 44;
          remPagePt = availHeightPt - usedContPageVertPt - 14;
        }
        let budget = remPagePt - 24;
        let take = 0;
        while (evCursor + take < overflowEvents.length) {
          const ev = overflowEvents[evCursor + take];
          if (!ev) break;
          const rPt = estimateEventRowPt(ev, contEventDescChars);
          if (take > 0 && budget - rPt < 0) break;
          budget -= rPt;
          take += 1;
        }
        const leftAfter = overflowEvents.length - (evCursor + take);
        if (leftAfter > 0 && leftAfter <= 4 && take >= 12) {
          take = Math.ceil((take + leftAfter) / 2);
        } else if (leftAfter > 0 && leftAfter <= 2 && take >= 4) {
          take = Math.max(2, take - (3 - leftAfter));
        }
        const evSlice = overflowEvents.slice(evCursor, evCursor + take);
        const evHead = evFirstChunk ? 'Chronological Life Events' : 'Chronological Life Events (continued)';
        parts.push(emitEventsTableTypst(evSlice, evHead, layout, dossier.id, hitRegistry, true));
        const slicePt = 26 + evSlice.reduce((s, e) => s + estimateEventRowPt(e, contEventDescChars), 0);
        usedContPageVertPt += slicePt;
        evCursor += take;
        evFirstChunk = false;
        if (evCursor < overflowEvents.length) {
          emitContinuationPageHeader();
          usedContPageVertPt = 44;
        }
      }
    }

    if (spillStubLedgerToContinuation) {
      if (usedContPageVertPt > 60 && usedContPageVertPt + estStubLedgerPt > availHeightPt - 16) {
        emitContinuationPageHeader();
      }
      const contStubLines: string[] = [];
      emitStubLedgerBlock(contStubLines);
      if (contStubLines.length > 0) {
        parts.push(contStubLines.join('\n'));
      }
    }
  }

  // Per-Person Exhibition Plates (if any additional non-cameo, non-inline photos exist)
  if (resolveMediaPath && dossier.personExhibitionPlates && dossier.personExhibitionPlates.length > 0) {
    const platesMarkup = emitExhibitionPlatesPagesTypst(
      dossier.personExhibitionPlates,
      `${chapterTitle} · Archival Plates`,
      `Archival Plates — ${dossier.displayName}`,
      pluralize(dossier.personExhibitionPlates.length, 'exhibition archival plate'),
      `Archival Plates — ${dossier.displayName}`,
      layout,
      resolveMediaPath,
      hitRegistry
    );
    if (platesMarkup) {
      parts.push(platesMarkup);
    }
  }

  parts.push(`#metadata(none) <${pEndLbl}>`);
  return parts.join('\n');
}

function emitChapter(
  chapter: BookIrChapter,
  layout: TrimLayoutConfig,
  hitRegistry: HitAnchorRegistry,
  isFirstBodySection: boolean,
  resolveMediaPath?: ((mediaFile: string) => string | null) | undefined
): string {
  const parts: string[] = [];
  const roman = chapter.romanNumeral ?? String(chapter.number);
  const chLbl = safeLabelId('ch', String(chapter.number));
  const subtitle = chapter.subtitle ?? 'Biographical dossiers and archival records';

  // Chapter Opener Page (Odd Recto, blind folio, suppressed running head)
  if (isFirstBodySection) {
    parts.push(emitBodyTransitionHeader());
  } else {
    parts.push(`#recto-break()`);
  }
  parts.push(`#metadata(none) <kinloom-blind-page>`);
  parts.push(`#metadata(none) <${chLbl}>`);
  parts.push(`#set-sec("${escapeTypstString(chapter.title)}")`);

  const openerTopSink = layout.isCompactHeight
    ? '0.42in'
    : layout.isTallPortrait && chapter.people.length <= 12
      ? '1.62in'
      : '1.08in';
  const chapterTitlePt = layout.isNarrowPortrait ? '20pt' : layout.isCompactHeight ? '22.5pt' : '26.5pt';
  parts.push(`#pad(top: ${openerTopSink})[`);
  parts.push(`  #align(center)[`);
  parts.push(`    #text(size: 8.2pt, tracking: 0.22em, fill: kicker)[CHAPTER ${escapeTypst(roman)}]`);
  parts.push(`    #v(7pt)`);
  // Wrap `#heading` inside `#block(width: 84%)` (never `#par[...]`) for balanced multi-line chapter titles.
  parts.push(
    `    #block(width: 84%)[#heading(level: 1, outlined: true)[#text(size: ${chapterTitlePt}, fill: navy)[${bindTrailingParentheticalMarkup(escapeTypst(chapter.title))}]]]`
  );
  parts.push(`    #v(9pt)`);
  parts.push(`    #orn-diamond-rule()`);
  parts.push(`    #v(7pt)`);
  parts.push(
    `    #par(justify: false, leading: 0.48em)[#text(size: ${layout.isNarrowPortrait ? '9.8pt' : '10.8pt'}, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(subtitle)}]]`
  );
  parts.push(`  ]`);
  parts.push(`  #v(${layout.isCompactHeight ? '14pt' : '24pt'})`);
  parts.push(`  #line(length: 100%, stroke: 0.6pt + rule)`);
  parts.push(`  #v(5pt)`);
  parts.push(
    `  #text(size: 7.1pt, tracking: 0.14em, fill: kicker)[BIOGRAPHICAL DOSSIERS IN THIS CHAPTER (${escapeTypst(pluralize(chapter.people.length, 'INDIVIDUAL').toUpperCase())})]`
  );
  parts.push(`  #v(6pt)`);

  const maxRosterShown = layout.isTallPortrait ? 45 : 27;
  const shownPeople = chapter.people.slice(0, maxRosterShown);
  const remCount = chapter.people.length - shownPeople.length;
  const numCols = Math.min(layout.rosterCols, Math.max(1, shownPeople.length));
  const rCols = Array.from({ length: numCols }, () => '1fr').join(', ');

  if (shownPeople.length > 0) {
    // Column-major chronological ordering so readers scan top-to-bottom down col 1, then col 2, then col 3
    const perCol = Math.ceil(shownPeople.length / numCols);
    parts.push(`  #grid(columns: (${rCols}), column-gutter: 16pt, align: left + top,`);
    for (let c = 0; c < numCols; c += 1) {
      const colSlice = shownPeople.slice(c * perCol, (c + 1) * perCol);
      const rowBelowPt = layout.isCompactHeight && shownPeople.length > 18 ? '4.2pt' : '5.3pt';
      const colRows = colSlice.map((p) => {
        const pLbl = safeLabelId('pstart', p.id);
        const shortLife = p.lifespan.replace('Dates unknown', 'n.d.');
        return (
          `      #block(above: 0pt, below: ${rowBelowPt}, width: 100%)[#context {` +
          ` set par(justify: false, leading: 0.40em, first-line-indent: 0pt);` +
          ` set text(hyphenate: false);` +
          ` let m = query(label("${pLbl}"));` +
          ` let pg = if m.len() > 0 { str(counter(page).at(m.first().location()).first()) } else { "" };` +
          ` let row = grid(columns: (1fr, auto), column-gutter: 4pt, align: (left + bottom, right + bottom),` +
          `   box(width: 100%)[#text(size: 8.0pt, fill: ink)[${escapeTypst(p.displayName)}] #box[#text(size: 7.3pt, style: "italic", fill: muted)[(${escapeTypst(shortLife)})]]#h(6pt, weak: true)#box(width: 1fr, align(right, repeat(text(size: 7.4pt, fill: rule)[#h(1.8pt).])))],` +
          `   text(font: serif-font, size: 7.9pt, weight: "semibold", number-width: "tabular", fill: navy)[#pg],` +
          ` );` +
          ` if m.len() > 0 { link(m.first().location())[#row] } else { row }` +
          ` }]`
        );
      });
      parts.push(`    [\n${colRows.join('\n')}\n    ],`);
    }
    parts.push(`  )`);
  }
  if (remCount > 0) {
    parts.push(`  #v(5pt)`);
    parts.push(
      `  #text(size: 7.6pt, style: "italic", fill: muted)[…and ${escapeTypst(pluralize(remCount, 'additional biographical dossier'))} in this chapter.]`
    );
  }
  parts.push(`]`);

  for (const person of chapter.people) {
    parts.push(emitPersonDossier(person, chapter.title, layout, hitRegistry, resolveMediaPath));
  }

  return parts.join('\n');
}

interface WeightedChunkItem {
  readonly markup: string;
  readonly estPt: number;
  readonly isStickyHeader?: boolean | undefined;
  readonly groupLabel?: string | undefined;
  readonly itemLabel?: string | undefined;
}

/**
 * Partitions back-matter items (Gazetteer cards, Endnotes, or Index lines) into balanced
 * multi-column page chunks with anti-orphan redistribution so no page ever holds a lonely
 * 1-card Gazetteer orphan or 1-line Index runt, and every page gets a `(continued)` header.
 */
function partitionMultiColumnPages(
  items: readonly WeightedChunkItem[],
  numCols: number,
  firstPageColBudgetPt: number,
  contPageColBudgetPt: number,
  minRealItemsLastPage: number
): WeightedChunkItem[][] {
  if (items.length === 0) return [];
  const pages: WeightedChunkItem[][] = [];
  let cursor = 0;

  while (cursor < items.length) {
    const isFirst = pages.length === 0;
    const totalBudget = (isFirst ? firstPageColBudgetPt : contPageColBudgetPt) * numCols;
    let sumPt = 0;
    let end = cursor;

    while (end < items.length) {
      const it = items[end];
      if (!it) break;
      if (end > cursor && sumPt + it.estPt > totalBudget) {
        break;
      }
      sumPt += it.estPt;
      end += 1;
    }

    // Never end a page on a sticky group/letter header
    while (end > cursor + 1 && items[end - 1]?.isStickyHeader) {
      end -= 1;
    }
    if (end === cursor + 1 && items[cursor]?.isStickyHeader && cursor + 2 <= items.length) {
      end = cursor + 2;
    }

    // Check if the remaining tail after `end` is a tiny orphan (`1..minRealItemsLastPage - 1`)
    const remSlice = items.slice(end);
    const remRealCount = remSlice.filter((x) => !x.isStickyHeader).length;
    const remPt = remSlice.reduce((a, b) => a + b.estPt, 0);

    if (remRealCount > 0 && remRealCount < minRealItemsLastPage) {
      if (sumPt + remPt <= totalBudget * 1.075) {
        // Absorb tiny tail onto this page cleanly within the 7.5% safety margin
        end = items.length;
      } else {
        // Otherwise pull back enough items so the final page holds a dignified balanced group
        let pulledReal = remRealCount;
        while (end > cursor + minRealItemsLastPage && pulledReal < minRealItemsLastPage) {
          end -= 1;
          if (!items[end]?.isStickyHeader) {
            pulledReal += 1;
          }
        }
        while (end > cursor + 1 && items[end - 1]?.isStickyHeader) {
          end -= 1;
        }
      }
    }

    pages.push(items.slice(cursor, end));
    cursor = end;
  }

  // Rebalance final two pages when the tail page holds < 58% of the penultimate page's weight (e.g. 19/4 endnotes -> 12/11)
  if (pages.length >= 2) {
    const prev = pages[pages.length - 2];
    const last = pages[pages.length - 1];
    if (prev && last) {
      const maxLastBudget = contPageColBudgetPt * numCols * 0.96;
      let prevSum = prev.reduce((a, b) => a + b.estPt, 0);
      let lastSum = last.reduce((a, b) => a + b.estPt, 0);
      while (prev.length > minRealItemsLastPage + 1 && prevSum > lastSum * 1.32) {
        const move = prev[prev.length - 1];
        const beforeMove = prev[prev.length - 2];
        if (!move || move.isStickyHeader) {
          break;
        }
        if (beforeMove?.isStickyHeader) {
          if (prev.length <= minRealItemsLastPage + 2) {
            break;
          }
          const sameGroupAtTopOfLast =
            Boolean(beforeMove.groupLabel) &&
            last[0]?.groupLabel === beforeMove.groupLabel &&
            Boolean(last[0]?.isStickyHeader);
          const addedLastPt = move.estPt + (sameGroupAtTopOfLast ? 0 : beforeMove.estPt);
          if (lastSum + addedLastPt > maxLastBudget) {
            break;
          }
          prev.pop();
          prev.pop();
          if (sameGroupAtTopOfLast) {
            last.splice(1, 0, move);
          } else {
            last.unshift(move);
            last.unshift(beforeMove);
          }
          prevSum -= move.estPt + beforeMove.estPt;
          lastSum += addedLastPt;
          continue;
        }
        if (lastSum + move.estPt > maxLastBudget) {
          break;
        }
        prev.pop();
        last.unshift(move);
        prevSum -= move.estPt;
        lastSum += move.estPt;
      }
    }
  }

  return pages;
}

function emitBackMatter(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  layout: TrimLayoutConfig,
  options: TypstEmitOptions,
  hitRegistry: HitAnchorRegistry,
  needsBodyTransition: boolean
): string {
  const parts: string[] = [];
  const isFinalVolume = volume.volumeNumber === volume.totalVolumes;
  let pendingTransition = needsBodyTransition;

  const emitSectionPageStart = (): string => {
    if (pendingTransition) {
      pendingTransition = false;
      return emitBodyTransitionHeader();
    }
    return `#pagebreak()`;
  };

  const availBodyPt = (layout.pageHeightIn - layout.topMarginIn - layout.bottomMarginIn) * 72 - 10;
  const liveWidthIn = layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn;

  // 1. Selected Archival Plates & Historic Sites (Exhibition Gallery)
  if (options.resolveMediaPath) {
    const galleryCards: readonly BookIrExhibitionPlateCard[] =
      volume.galleryPlates && volume.galleryPlates.length > 0
        ? volume.galleryPlates
        : volume.photoPlates.map((p, idx) => ({
            plateNumber: idx + 1,
            mediaId: p.id,
            file: p.file,
            title: p.caption || p.title,
            context: '',
            metaLine: p.dateLabel ?? '',
            rightsLine: p.provenance ?? '',
          }));
    if (galleryCards.some((c) => Boolean(options.resolveMediaPath?.(c.file))) && pendingTransition) {
      parts.push(emitBodyTransitionHeader());
      pendingTransition = false;
    }
    const gallerySection = emitExhibitionPlatesPagesTypst(
      galleryCards,
      'Archival Plates',
      'Selected Archival Plates & Historic Sites',
      `${pluralize(galleryCards.length, 'exhibition plate')} from the ${ir.familyName} collection`,
      'Selected Archival Plates & Historic Sites',
      layout,
      options.resolveMediaPath,
      hitRegistry,
      'sec-plates'
    );
    if (gallerySection) {
      parts.push(
        needsBodyTransition && parts.length === 1
          ? gallerySection.replace(/^#pagebreak\(\)\n/, '')
          : gallerySection
      );
    }
  }

  // 2. Historical Place Gazetteer (balanced multi-column pages, side-by-side thumbnails, page-exact See pp. X–Y)
  const atlas = volume.migrationAtlasByTrim?.[layout.preset] ?? ir.migrationAtlasByTrim?.[layout.preset];
  if (isFinalVolume && ir.gazetteer.length > 0) {
    const gazColWIn = (liveWidthIn - (layout.gazetteerCols - 1) * 0.26) / layout.gazetteerCols;
    const gazCharsPerLine = Math.max(24, Math.floor((gazColWIn * 72) / (8.0 * 0.5)));
    const useSideThumb = !layout.isNarrowPortrait && gazColWIn >= 2.75;
    const sideThumbW = gazColWIn < 3.15 ? '0.96in' : '1.12in';
    const sideThumbH = gazColWIn < 3.15 ? '0.74in' : '0.84in';

    const GAZ_REGION_ABBREV: Readonly<Record<string, string>> = {
      Illinois: 'Ill.',
      Indiana: 'Ind.',
      Iowa: 'Iowa',
      Kentucky: 'Ky.',
      Maryland: 'Md.',
      Massachusetts: 'Mass.',
      'New Jersey': 'N.J.',
      Pennsylvania: 'Pa.',
      Virginia: 'Va.',
      Vermont: 'Vt.',
      'District of Columbia': 'D.C.',
      'D.C.': 'D.C.',
      England: 'Eng.',
      'United Kingdom': 'U.K.',
      Ireland: 'Ire.',
    };
    const normalizeGazStem = (name: string): string =>
      name
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/,\s*D\.C\.$/i, '')
        .replace(/\s+County$/i, '')
        .trim()
        .toLowerCase();
    const baseTownCounts = new Map<string, number>();
    for (const gp of ir.gazetteer) {
      const stem = normalizeGazStem(gp.name);
      baseTownCounts.set(stem, (baseTownCounts.get(stem) ?? 0) + 1);
    }
    const formatDisambiguatedGazHeaderName = (gp: (typeof ir.gazetteer)[number]): string => {
      const base = gp.name
        .replace(/\s*\([^)]*\)\s*$/, '')
        .replace(/\bCounty\b/g, 'Co.')
        .trim();
      const stem = normalizeGazStem(gp.name);
      if ((baseTownCounts.get(stem) ?? 0) <= 1 || /\([^)]+\)/.test(gp.name) || /,\s*D\.C\.$/i.test(gp.name)) {
        return base;
      }
      const fullParts = (gp.fullName ?? gp.name)
        .replace(/,\s*(?:United States(?: of America)?|U\.S\.A\.|USA)$/i, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const region = fullParts[fullParts.length - 1] ?? '';
      const shortRegion = GAZ_REGION_ABBREV[region] ?? region;
      return shortRegion ? `${base} (${shortRegion})` : base;
    };

    const gazItems: WeightedChunkItem[] = ir.gazetteer.map((place) => {
      const gazLbl = safeLabelId('gaz', place.id);
      const displayTitle = place.fullName ?? place.name;
      const stopNum = atlas?.stopNumberByPlaceId[place.id] ?? place.stopNumber;
      const stopColor = atlas?.stopColorByPlaceId[place.id] ?? place.stopColor ?? '#1B2A4A';
      const metaBits: string[] = [];
      if (place.placeTypeLabel) metaBits.push(place.placeTypeLabel);
      if (place.coordinatesLabel) {
        metaBits.push(place.coordinatesLabel);
      } else if (place.latitude !== undefined && place.longitude !== undefined) {
        metaBits.push(`${place.latitude.toFixed(2)}°, ${place.longitude.toFixed(2)}°`);
      }
      const resolvedThumb =
        place.thumbnailFile && options.resolveMediaPath
          ? options.resolveMediaPath(place.thumbnailFile)
          : null;

      // Combine page-exact <plhit-*> anchors with pstart fallback ONLY for linked dossiers without a fine-grained anchor
      const fineHits = hitRegistry.placeHitLabelsByPlaceId.get(place.id) ?? [];
      const coveredSourcePids = hitRegistry.placeHitSourcePersonsByPlaceId.get(place.id) ?? new Set<string>();
      const fallbackPersonStarts = (place.linkedPersonIds ?? [])
        .filter((pid) => !coveredSourcePids.has(pid))
        .map((pid) => safeLabelId('pstart', pid));
      const allRefLabels = [...new Set([...fineHits, ...fallbackPersonStarts])].map((l) => `"${l}"`);

      const cardLines: string[] = [];
      cardLines.push(
        `#block(above: 0pt, below: 8pt, width: 100%)[#box(width: 100%, inset: (top: 5pt), stroke: (top: 0.45pt + rule))[`
      );
      cardLines.push(`  #metadata(none) <${gazLbl}>`);
      if (stopNum !== undefined) {
        cardLines.push(
          `  #par(first-line-indent: 0pt, justify: false, leading: 0.38em)[` +
            `#box(fill: rgb("${escapeTypstString(stopColor)}"), radius: 1.5pt, inset: (x: 4pt, y: 1.5pt), baseline: 1pt)[#text(font: serif-font, size: 6.8pt, weight: "bold", fill: paper)[${stopNum}]]` +
            ` #h(4pt)#text(size: 8.8pt, weight: "semibold", fill: navy, hyphenate: false)[${escapeTypst(displayTitle)}]]`
        );
      } else {
        cardLines.push(
          `  #par(first-line-indent: 0pt, justify: false, leading: 0.38em)[#text(size: 8.8pt, weight: "semibold", fill: navy, hyphenate: false)[${escapeTypst(displayTitle)}]]`
        );
      }
      if (metaBits.length > 0) {
        cardLines.push(
          `  #v(1.5pt)#par(first-line-indent: 0pt, justify: false)[#text(font: mono-font, size: 6.5pt, fill: muted, hyphenate: false)[${escapeTypst(metaBits.join(' · '))}]]`
        );
      }

      const thumbCropExpr = formatCropExprTypst(place.thumbnailCropInsets);
      if (resolvedThumb && useSideThumb) {
        const safeThumb = escapeTypstPathLiteral(resolvedThumb);
        const rightPieces: string[] = [];
        if (place.summary) {
          rightPieces.push(
            `#par(first-line-indent: 0pt, justify: false, leading: 0.43em)[#text(size: 7.9pt, fill: ink, hyphenate: false)[${escapeTypst(place.summary)}]]`
          );
        }
        if (place.thumbnailCaption) {
          rightPieces.push(
            `${place.summary ? '#v(2pt)' : ''}#par(first-line-indent: 0pt, justify: false, leading: 0.40em)[#text(size: 6.8pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(place.thumbnailCaption)}]]`
          );
        }
        if (allRefLabels.length > 0) {
          rightPieces.push(`#kin-gazetteer-refs((${allRefLabels.join(', ')},))`);
        }
        cardLines.push(
          `  #v(3.5pt)#grid(columns: (auto, 1fr), column-gutter: 8pt, align: (left + top, left + top),` +
            ` box(fill: mat, stroke: 0.45pt + badge-border, inset: 3pt)[#kin-tight-art("${safeThumb}", ${sideThumbW}, ${sideThumbH}, frame-inset: 1pt, crop: ${thumbCropExpr})],` +
            ` [${rightPieces.join('\n')}])`
        );
      } else {
        if (resolvedThumb) {
          const safeThumb = escapeTypstPathLiteral(resolvedThumb);
          const stackedAlign = layout.isNarrowPortrait ? 'left' : 'center';
          const stackedMaxW = layout.isNarrowPortrait ? '1.65in' : '100%';
          const stackedMaxH = layout.isNarrowPortrait ? '1.04in' : '0.88in';
          cardLines.push(
            `  #v(3.5pt)#align(${stackedAlign})[#box(fill: mat, stroke: 0.45pt + badge-border, inset: 3.5pt)[#kin-tight-art("${safeThumb}", ${stackedMaxW}, ${stackedMaxH}, frame-inset: 1pt, crop: ${thumbCropExpr})]]`
          );
          if (place.thumbnailCaption) {
            cardLines.push(
              `  #v(2pt)#par(first-line-indent: 0pt, justify: false, leading: 0.40em)[#text(size: 6.8pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(place.thumbnailCaption)}]]`
            );
          }
        }
        if (place.summary) {
          cardLines.push(
            `  #v(2.5pt)#par(first-line-indent: 0pt, justify: false, leading: 0.43em)[#text(size: 7.9pt, fill: ink, hyphenate: false)[${escapeTypst(place.summary)}]]`
          );
        }
        if (allRefLabels.length > 0) {
          cardLines.push(`  #kin-gazetteer-refs((${allRefLabels.join(', ')},))`);
        }
      }
      cardLines.push(`]]`);

      // Conservative card height estimate for anti-orphan multi-page chunking
      const titleLines = Math.max(1, Math.ceil(displayTitle.length / Math.max(18, gazCharsPerLine - 6)));
      const sumChars =
        (place.summary?.length ?? 0) +
        (resolvedThumb && useSideThumb ? (place.thumbnailCaption?.length ?? 0) : 0);
      const sumLineCap = resolvedThumb && useSideThumb ? Math.max(16, gazCharsPerLine - 16) : gazCharsPerLine;
      const sumLines = sumChars > 0 ? Math.ceil(sumChars / sumLineCap) : 0;
      const textBodyPt = sumLines * 11.4 + (allRefLabels.length > 0 ? 13 : 0);
      const thumbPt = resolvedThumb
        ? useSideThumb
          ? Math.max(70, textBodyPt)
          : 74 + (place.thumbnailCaption ? 16 : 0) + textBodyPt
        : textBodyPt;
      const estPt = 16 + titleLines * 12.5 + (metaBits.length > 0 ? 11 : 0) + thumbPt + 9;

      return { markup: cardLines.join('\n'), estPt, itemLabel: formatDisambiguatedGazHeaderName(place) };
    });

    const gazSafety = layout.isCompactHeight ? 0.82 : 0.88;
    const gazFirstBudgetPt = (availBodyPt - 64) * gazSafety;
    const gazContBudgetPt = (availBodyPt - 50) * gazSafety;
    const gazPages = partitionMultiColumnPages(
      gazItems,
      layout.gazetteerCols,
      gazFirstBudgetPt,
      gazContBudgetPt,
      Math.max(3, layout.gazetteerCols + 1)
    );

    const hasAtlas = Boolean(atlas && atlas.stopCount > 0);
    const gazSub = hasAtlas
      ? `[${escapeTypst(pluralize(ir.gazetteer.length, 'documented locality', 'documented localities'))} · Numbered markers (1–${atlas?.stopCount}) correspond to the Migration Atlas\u00A0(#kin-page-ref("sec-atlas"))]`
      : `[${escapeTypst(pluralize(ir.gazetteer.length, 'documented locality', 'documented localities'))}]`;

    gazPages.forEach((pageItems, pIdx) => {
      parts.push(emitSectionPageStart());
      if (pIdx === 0) {
        parts.push(`#metadata(none) <kinloom-drop-page>`);
        parts.push(`#metadata(none) <sec-gazetteer>`);
        parts.push(`#set-sec("Place Gazetteer")`);
        parts.push(`#section-header([Historical Place Gazetteer], subtitle-txt: ${gazSub})`);
      } else {
        const firstPl = pageItems[0]?.itemLabel ?? '';
        const lastPl = pageItems[pageItems.length - 1]?.itemLabel ?? firstPl;
        const rangeSub =
          firstPl && lastPl && firstPl !== lastPl
            ? `[${escapeTypst(`${firstPl} — ${lastPl}`)}]`
            : firstPl
              ? `[${escapeTypst(firstPl)}]`
              : 'none';
        parts.push(`#set-sec("Place Gazetteer")`);
        parts.push(
          `#section-header([Historical Place Gazetteer], subtitle-txt: ${rangeSub}, continued: true, outlined: false)`
        );
      }
      const tuple = pageItems.map((it) => `[\n${it.markup}\n]`).join(', ');
      parts.push(`#kin-balanced-cols(${layout.gazetteerCols}, gutter: 0.26in, (${tuple},))`);
    });
  }

  // 3. Regional Migration Atlas SVG Map
  if (isFinalVolume && atlas && atlas.stopCount > 0 && atlas.svg.length > 0) {
    parts.push(emitSectionPageStart());
    parts.push(`#metadata(none) <kinloom-drop-page>`);
    parts.push(`#metadata(none) <sec-atlas>`);
    parts.push(`#set-sec("Migration Atlas")`);
    const maxAtlasSvgHeightPt = Math.max(
      180,
      Math.floor((layout.pageHeightIn - layout.topMarginIn - layout.bottomMarginIn) * 72 - 60)
    );
    parts.push(
      `#section-header([${escapeTypst(atlas.heading)}], subtitle-txt: [${escapeTypst(atlas.subtitle)}])`
    );
    parts.push(
      `#block(width: 100%, above: 2pt)[#kin-fit-svg(${encodeSvgBytesExpr(atlas.svg)}, ${maxAtlasSvgHeightPt}pt)]`
    );
  }

  // 4. Scholarly Source Citations & Provenance Endnotes (balanced columns + page-chunked `(continued)` headers)
  if (isFinalVolume && ir.endnotes.length > 0) {
    const endColWIn = (liveWidthIn - (layout.endnoteCols - 1) * 0.3) / layout.endnoteCols;
    const endCharsPerLine = Math.max(28, Math.floor((endColWIn * 72 - 22) / (8.1 * 0.49)));

    const noteItems: WeightedChunkItem[] = ir.endnotes.map((note) => {
      const noteLbl = safeLabelId('endnote', String(note.index));
      const fallbackPlain = [note.title, note.author, note.date].filter(Boolean).join('. ');
      const plainText = note.formattedText ?? fallbackPlain;
      const richBody = renderCitationHtmlToTypst(note.formattedHtml, plainText);
      const markup = [
        `#block(above: 0pt, below: 5.5pt, width: 100%)[#box(width: 100%)[`,
        `  #metadata(none) <${noteLbl}>`,
        `  #grid(columns: (17pt, 1fr), column-gutter: 4pt, align: (right + top, left + top),` +
          ` text(size: 8.1pt, weight: "bold", fill: navy)[${note.index}.],` +
          ` par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.1pt, fill: ink, hyphenate: false)[${richBody}]])`,
        `]]`,
      ].join('\n');
      const lines = Math.max(1, Math.ceil(plainText.length / endCharsPerLine));
      const estPt = lines * 11.7 + 7;
      return { markup, estPt, itemLabel: String(note.index) };
    });

    const noteFirstBudgetPt = (availBodyPt - 62) * 0.88;
    const noteContBudgetPt = (availBodyPt - 48) * 0.88;
    const notePages = partitionMultiColumnPages(
      noteItems,
      layout.endnoteCols,
      noteFirstBudgetPt,
      noteContBudgetPt,
      Math.max(3, layout.endnoteCols * 2)
    );

    notePages.forEach((pageNotes, pIdx) => {
      parts.push(emitSectionPageStart());
      if (pIdx === 0) {
        parts.push(`#metadata(none) <kinloom-drop-page>`);
        parts.push(`#metadata(none) <sec-endnotes>`);
        parts.push(`#set-sec("Source Endnotes")`);
        parts.push(
          `#section-header([Source Citations & Provenance Endnotes], subtitle-txt: [${escapeTypst(pluralize(ir.endnotes.length, 'archival source & documentary citation'))} formatted to scholarly genealogical standards])`
        );
      } else {
        const nFirst = pageNotes[0]?.itemLabel ?? '';
        const nLast = pageNotes[pageNotes.length - 1]?.itemLabel ?? nFirst;
        const noteRange =
          nFirst && nLast
            ? `[Notes ${escapeTypst(nFirst === nLast ? nFirst : `${nFirst}–${nLast}`)}]`
            : 'none';
        parts.push(`#set-sec("Source Endnotes")`);
        parts.push(
          `#section-header([Source Citations & Provenance Endnotes], subtitle-txt: ${noteRange}, continued: true, outlined: false)`
        );
      }
      const tuple = pageNotes.map((it) => `[\n${it.markup}\n]`).join(', ');
      parts.push(`#kin-balanced-cols(${layout.endnoteCols}, gutter: 0.30in, (${tuple},))`);
    });
  }

  // 5. Surname & Place Back-of-Book Index (page-exact hits, bold married-woman aliases, balanced columns, zero orphan tail pages)
  const indexTargets: readonly BookIrIndexTarget[] =
    volume.indexEntries && volume.indexEntries.length > 0
      ? volume.indexEntries
      : volume.chapters.flatMap((ch) =>
          ch.people.map((p) => ({
            term: p.indexName ?? p.displayName,
            category: 'person' as const,
            letter: (p.indexName ?? p.displayName).slice(0, 1).toUpperCase() || 'A',
            sortKey: (p.indexName ?? p.displayName).toLowerCase(),
            principalPersonId: p.id,
            mentioningPersonIds: [],
          }))
        );

  if (indexTargets.length > 0) {
    const personEntries = indexTargets.filter((e) => e.category === 'person');
    const placeEntries = isFinalVolume ? indexTargets.filter((e) => e.category === 'place') : [];

    const idxColWIn = (liveWidthIn - (layout.indexCols - 1) * 0.26) / layout.indexCols;
    const idxCharsPerLine = Math.max(22, Math.floor((idxColWIn * 72) / (8.0 * 0.43)));

    const buildIndexItems = (entries: readonly BookIrIndexTarget[]): WeightedChunkItem[] => {
      const out: WeightedChunkItem[] = [];
      let lastLetter = '';
      for (const entry of entries) {
        if (entry.letter !== lastLetter) {
          lastLetter = entry.letter;
          out.push({
            markup:
              `#block(sticky: true, above: 6pt, below: 3pt, width: 100%)[` +
              `#text(size: 9.6pt, weight: "bold", fill: navy)[${escapeTypst(lastLetter)}]` +
              `#v(1.5pt)#line(length: 100%, stroke: 0.4pt + rule)]`,
            estPt: 20,
            isStickyHeader: true,
            groupLabel: lastLetter,
          });
        }

        const principalIds = new Set<string>();
        if (entry.principalPersonId) principalIds.add(entry.principalPersonId);
        for (const extraPid of entry.principalPersonIds ?? []) {
          principalIds.add(extraPid);
        }
        const principalSpans = [...principalIds].map(
          (pid) => `("${safeLabelId('pstart', pid)}", "${safeLabelId('pend', pid)}")`
        );
        const spansTuple = principalSpans.length > 0 ? `(${principalSpans.join(', ')},)` : `()`;
        const gaz = entry.principalPlaceId ? safeLabelId('gaz', entry.principalPlaceId) : '';

        let mentionLabels: string[];
        let distinctSourceCount = 0;
        if (entry.category === 'place' && entry.principalPlaceId) {
          const finePlaceHits = hitRegistry.placeHitLabelsByPlaceId.get(entry.principalPlaceId) ?? [];
          const coveredSources =
            hitRegistry.placeHitSourcePersonsByPlaceId.get(entry.principalPlaceId) ?? new Set<string>();
          const fallbackPlaceStarts = entry.mentioningPersonIds
            .filter((pid) => !coveredSources.has(pid))
            .map((pid) => safeLabelId('pstart', pid));
          mentionLabels = [...new Set([...finePlaceHits, ...fallbackPlaceStarts])];
          distinctSourceCount = coveredSources.size + fallbackPlaceStarts.length;
        } else {
          // Personal name entry: use fine-grained <perhit-*> anchors, falling back to pstart ONLY for mentioning dossiers without a <perhit-*> anchor!
          const fineMentions: string[] = [];
          const coveredSources = new Set<string>();
          for (const pid of principalIds) {
            for (const lbl of hitRegistry.personMentionLabelsByPersonId.get(pid) ?? []) {
              fineMentions.push(lbl);
            }
            for (const srcPid of hitRegistry.personMentionSourcePersonsByTargetId.get(pid) ?? []) {
              coveredSources.add(srcPid);
            }
          }
          const fallbackDossierStarts = entry.mentioningPersonIds
            .filter((pid) => !principalIds.has(pid) && !coveredSources.has(pid))
            .map((pid) => safeLabelId('pstart', pid));
          mentionLabels = [...new Set([...fineMentions, ...fallbackDossierStarts])];
          distinctSourceCount = coveredSources.size + fallbackDossierStarts.length;
        }

        const mentionTuple =
          mentionLabels.length > 0 ? `(${mentionLabels.map((l) => `"${l}"`).join(', ')},)` : `()`;
        const approxFolioChars = 4 + Math.min(14, Math.ceil(distinctSourceCount * 2.2));
        const approxChars = entry.term.length + approxFolioChars;
        const lines = Math.max(1, Math.ceil(approxChars / idxCharsPerLine));
        const estPt = (lines === 1 ? 8.0 : lines * 11.4) + 3.4;

        out.push({
          markup: `#kin-index-entry([${escapeTypst(entry.term)}], ${spansTuple}, "${gaz}", ${mentionTuple})`,
          estPt,
          groupLabel: lastLetter,
        });
      }
      return out;
    };

    const personIdxItems = buildIndexItems(personEntries);
    const placeIdxItems = buildIndexItems(placeEntries);

    const idxSubParts = [
      ...(personEntries.length > 0 ? [pluralize(personEntries.length, 'personal name')] : []),
      ...(placeEntries.length > 0 ? [pluralize(placeEntries.length, 'historic place')] : []),
      'Bold folios indicate principal dossiers or Gazetteer\u00A0entries',
    ];

    const personTotalPt = personIdxItems.reduce((a, b) => a + b.estPt, 0);
    const placeTotalPt = placeIdxItems.reduce((a, b) => a + b.estPt, 0);
    const firstPageIdxBudgetPt = (availBodyPt - 82) * 0.88;
    const contPageIdxBudgetPt = (availBodyPt - 64) * 0.88;

    // Check if BOTH Personal Names and Historic Places fit comfortably on a single page together
    if (
      personIdxItems.length > 0 &&
      placeIdxItems.length > 0 &&
      (personTotalPt + placeTotalPt) / layout.indexCols + 34 <= firstPageIdxBudgetPt
    ) {
      parts.push(emitSectionPageStart());
      parts.push(`#metadata(none) <kinloom-drop-page>`);
      parts.push(`#metadata(none) <sec-index>`);
      parts.push(`#set-sec("Index")`);
      parts.push(
        `#section-header([Surname & Place Index], subtitle-txt: [${escapeTypst(idxSubParts.join(' · '))}])`
      );

      const emitGroupSubbanner = (lbl: string, topGap: string): void => {
        if (topGap !== '0pt') parts.push(`#v(${topGap})`);
        parts.push(
          `#block(sticky: true, below: 5pt, width: 100%)[` +
            `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[${escapeTypst(lbl.toUpperCase())}]` +
            `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
        );
      };

      emitGroupSubbanner('Index of Personal Names', '0pt');
      parts.push(
        `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${personIdxItems.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${personIdxItems.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
      );
      emitGroupSubbanner('Index of Historic Places', '12pt');
      parts.push(
        `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${placeIdxItems.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${placeIdxItems.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
      );
    } else {
      // Partition Personal Names into balanced page(s), then try fitting Historic Places onto the bottom of the last Personal Names page or its own balanced page(s)
      const personPages =
        personIdxItems.length > 0
          ? partitionMultiColumnPages(
              personIdxItems,
              layout.indexCols,
              firstPageIdxBudgetPt,
              contPageIdxBudgetPt,
              Math.max(6, layout.indexCols * 3)
            )
          : [];

      let emittedIndexOpener = false;
      let placesAbsorbedCount = 0;

      const withContinuedLetterHeader = (
        chunk: readonly WeightedChunkItem[]
      ): readonly WeightedChunkItem[] => {
        const first = chunk[0];
        if (!first || first.isStickyHeader || !first.groupLabel) {
          return chunk;
        }
        const contHeader: WeightedChunkItem = {
          markup:
            `#block(sticky: true, above: 6pt, below: 3pt, width: 100%)[` +
            `#text(size: 9.6pt, weight: "bold", fill: navy)[${escapeTypst(first.groupLabel)} #text(size: 7.6pt, weight: "regular", style: "italic", fill: muted)[(continued)]]` +
            `#v(1.5pt)#line(length: 100%, stroke: 0.4pt + rule)]`,
          estPt: 20,
          isStickyHeader: true,
          groupLabel: first.groupLabel,
        };
        return [contHeader, ...chunk];
      };

      const chunkLetterSpan = (chunk: readonly WeightedChunkItem[]): string => {
        const letters = chunk.map((x) => x.groupLabel).filter((g): g is string => Boolean(g));
        const a = letters[0];
        const b = letters[letters.length - 1];
        if (!a || !b) return '';
        return a === b ? a : `${a}–${b}`;
      };

      personPages.forEach((rawPChunk, pIdx) => {
        const pChunk = pIdx > 0 ? withContinuedLetterHeader(rawPChunk) : rawPChunk;
        const isLastPersonPage = pIdx === personPages.length - 1;
        const isOpener = !emittedIndexOpener;
        const usedColH = pChunk.reduce((a, b) => a + b.estPt, 0) / layout.indexCols;
        const pageBudget = isOpener ? firstPageIdxBudgetPt : contPageIdxBudgetPt;
        const placeColH = placeTotalPt / layout.indexCols;
        const canAbsorbAllPlacesHere =
          isLastPersonPage && placeIdxItems.length > 0 && usedColH + 30 + placeColH <= pageBudget * 1.08;
        const remVertForInlinePlacesPt = pageBudget - usedColH - 34;
        let inlinePlacePrefix: WeightedChunkItem[] = [];
        if (
          isLastPersonPage &&
          !canAbsorbAllPlacesHere &&
          remVertForInlinePlacesPt >= 165 &&
          placeIdxItems.length > 0
        ) {
          const inlineStreamBudget = remVertForInlinePlacesPt * layout.indexCols * 0.94;
          let pAcc = 0;
          let pEnd = 0;
          while (pEnd < placeIdxItems.length) {
            const pit = placeIdxItems[pEnd];
            if (!pit) break;
            if (pEnd > 0 && pAcc + pit.estPt > inlineStreamBudget) break;
            pAcc += pit.estPt;
            pEnd += 1;
          }
          while (pEnd > 1 && placeIdxItems[pEnd - 1]?.isStickyHeader) {
            pEnd -= 1;
          }
          const realTaken = placeIdxItems.slice(0, pEnd).filter((x) => !x.isStickyHeader).length;
          const realLeft = placeIdxItems.slice(pEnd).filter((x) => !x.isStickyHeader).length;
          if (realTaken >= layout.indexCols * 2 && realLeft >= layout.indexCols * 2) {
            inlinePlacePrefix = placeIdxItems.slice(0, pEnd);
          }
        }
        const hasInlinePlacesOnThisPage = canAbsorbAllPlacesHere || inlinePlacePrefix.length > 0;

        emittedIndexOpener = true;
        parts.push(emitSectionPageStart());
        if (isOpener) {
          parts.push(`#metadata(none) <kinloom-drop-page>`);
          parts.push(`#metadata(none) <sec-index>`);
          parts.push(`#set-sec("Index")`);
          parts.push(
            `#section-header([Surname & Place Index], subtitle-txt: [${escapeTypst(idxSubParts.join(' · '))}])`
          );
        } else {
          const span = chunkLetterSpan(pChunk);
          const inlinePlacesForSpan = canAbsorbAllPlacesHere ? placeIdxItems : inlinePlacePrefix;
          const inlinePlSpan = chunkLetterSpan(inlinePlacesForSpan);
          const contSub = hasInlinePlacesOnThisPage
            ? `[Personal Names (${escapeTypst(span)}) & Historic Places${inlinePlSpan ? ` (${escapeTypst(inlinePlSpan)})` : ''}]`
            : span
              ? `[Personal Names · ${escapeTypst(span)}]`
              : 'none';
          parts.push(`#set-sec("Index")`);
          parts.push(
            `#section-header([Surname & Place Index], subtitle-txt: ${contSub}, continued: true, outlined: false)`
          );
        }
        const subLbl = pIdx === 0 ? 'INDEX OF PERSONAL NAMES' : 'INDEX OF PERSONAL NAMES (CONTINUED)';
        parts.push(
          `#block(sticky: true, below: 5pt, width: 100%)[` +
            `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[${subLbl}]` +
            `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
        );
        parts.push(
          `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${pChunk.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${pChunk.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
        );

        if (canAbsorbAllPlacesHere) {
          placesAbsorbedCount = placeIdxItems.length;
          parts.push(`#v(10pt)`);
          parts.push(
            `#block(sticky: true, below: 5pt, width: 100%)[` +
              `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[INDEX OF HISTORIC PLACES]` +
              `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
          );
          parts.push(
            `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${placeIdxItems.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${placeIdxItems.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
          );
        } else if (inlinePlacePrefix.length > 0) {
          placesAbsorbedCount = inlinePlacePrefix.length;
          parts.push(`#v(10pt)`);
          parts.push(
            `#block(sticky: true, below: 5pt, width: 100%)[` +
              `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[INDEX OF HISTORIC PLACES]` +
              `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
          );
          parts.push(
            `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${inlinePlacePrefix.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${inlinePlacePrefix.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
          );
        }
      });

      const remainingPlaceItems = placeIdxItems.slice(placesAbsorbedCount);
      if (remainingPlaceItems.length > 0) {
        const placePages = partitionMultiColumnPages(
          remainingPlaceItems,
          layout.indexCols,
          emittedIndexOpener ? contPageIdxBudgetPt : firstPageIdxBudgetPt,
          contPageIdxBudgetPt,
          Math.max(6, layout.indexCols * 3)
        );
        placePages.forEach((rawPlChunk, plIdx) => {
          const isContPlaces = placesAbsorbedCount > 0 || plIdx > 0;
          const plChunk = isContPlaces ? withContinuedLetterHeader(rawPlChunk) : rawPlChunk;
          const isOpener = !emittedIndexOpener;
          emittedIndexOpener = true;
          parts.push(emitSectionPageStart());
          if (isOpener) {
            parts.push(`#metadata(none) <kinloom-drop-page>`);
            parts.push(`#metadata(none) <sec-index>`);
            parts.push(`#set-sec("Index")`);
            parts.push(
              `#section-header([Surname & Place Index], subtitle-txt: [${escapeTypst(idxSubParts.join(' · '))}])`
            );
          } else {
            const plSpan = chunkLetterSpan(plChunk);
            const plSub = plSpan ? `[Historic Places · ${escapeTypst(plSpan)}]` : `[Historic Places]`;
            parts.push(`#set-sec("Index")`);
            parts.push(
              `#section-header([Surname & Place Index], subtitle-txt: ${plSub}, continued: true, outlined: false)`
            );
          }
          const subLbl = !isContPlaces ? 'INDEX OF HISTORIC PLACES' : 'INDEX OF HISTORIC PLACES (CONTINUED)';
          parts.push(
            `#block(sticky: true, below: 5pt, width: 100%)[` +
              `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[${subLbl}]` +
              `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
          );
          parts.push(
            `#kin-balanced-cols(${layout.indexCols}, gutter: 0.26in, (${plChunk.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${plChunk.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},))`
          );
        });
      }
    }
  }

  // 6. Archival Colophon (blind folio, suppressed running head)
  const markSvg = buildKinloomMarkSvg('#1B2A4A', '#B08D57', 28);
  const trimLabel = BOOK_TRIM_PRESETS[layout.preset].label;
  const bindingProse = formatBindingProse(options.binding ?? 'hardcover-casewrap-glossy').toLowerCase();
  const paperProse = formatPaperStockProse(options.paperStock ?? '80lb-coated-white-color').toLowerCase();
  const compiledDate = ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10);

  parts.push(emitSectionPageStart());
  parts.push(`#metadata(none) <kinloom-blind-page>`);
  parts.push(`#metadata(none) <sec-colophon>`);
  parts.push(`#place(hide(heading(level: 1, outlined: true)[Colophon]))`);
  parts.push(
    `#block(width: 100%, height: 100%, inset: (bottom: ${layout.isCompactHeight ? '0.16in' : '0.28in'}))[#align(center + horizon)[`
  );
  const colophonWidthIn = roundToThousandth(
    Math.min(4.5, liveWidthIn * (layout.isNarrowPortrait ? 0.88 : 0.74))
  );
  parts.push(`  #block(width: ${colophonWidthIn}in)[`);
  parts.push(
    `    #align(center)[#image(${encodeSvgBytesExpr(markSvg)}, format: "svg", width: 22pt, height: 22pt)]`
  );
  parts.push(`    #v(7pt)`);
  parts.push(`    #text(size: 8.2pt, tracking: 0.22em, fill: kicker)[COLOPHON]`);
  parts.push(`    #v(6pt)`);
  parts.push(`    #orn-diamond-rule()`);
  parts.push(`    #v(8pt)`);
  parts.push(
    `    #par(first-line-indent: 0pt, justify: false, leading: 0.56em)[#text(size: 9.2pt, fill: ink, hyphenate: false)[This archival monograph of #emph[${escapeTypst(volume.volumeTitle)}] was compiled on ${escapeTypst(compiledDate)}. Produced in ${escapeTypst(trimLabel)} format, bound as a ${escapeTypst(bindingProse)} on ${escapeTypst(paperProse)}.]]`
  );
  parts.push(`    #v(7pt)`);
  parts.push(
    `    #par(first-line-indent: 0pt, justify: false)[#text(size: 9.0pt, fill: ink, hyphenate: false)[Typeset in Caladea and DejaVu Sans Mono by Kinloom\u00A0Archival\u00A0Press.]]`
  );
  parts.push(`    #v(7pt)`);
  parts.push(
    `    #par(first-line-indent: 0pt, justify: false, leading: 0.50em)[#text(size: 8.1pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(preventWidowWords(ir.privacyNotice))}]]`
  );
  parts.push(`  ]`);
  parts.push(`]]`);

  // 7. Optional POD Hardcover Minimum 24-Page Ruled Ledger Leaves & Even-Verso Pad
  const ledgerPages = Math.max(0, options.padLedgerPages ?? 0);
  for (let i = 0; i < ledgerPages; i += 1) {
    parts.push(`#pagebreak()`);
    parts.push(`#set-sec("Family Notes Ledger")`);
    parts.push(
      `#section-header([Family Notes & Provenance Ledger], subtitle-txt: [Ruled archival leaf for handwritten annotations and family provenance], outlined: ${i === 0 ? 'true' : 'false'})`
    );
    const ruleCount = layout.isCompactHeight ? 11 : 15;
    for (let r = 0; r < ruleCount; r += 1) {
      parts.push(`#v(${layout.isCompactHeight ? '18pt' : '22pt'})`);
      parts.push(`#line(length: 100%, stroke: 0.45pt + rule)`);
    }
  }

  if (options.padEvenVerso) {
    parts.push(`#pagebreak()`);
    parts.push(`#metadata(none) <kinloom-blind-page>`);
    parts.push(`#v(1pt)`);
  }

  // Emit `<kinloom-page-map>` metadata snapshot for Pass-2 Pedigree SVG token resolution
  parts.push(`#context {`);
  parts.push(`  let items = query(<kinloom-ref>).map(el => (`);
  parts.push(`    val: el.value,`);
  parts.push(`    bodyPage: counter(page).at(el.location()).first(),`);
  parts.push(`    physicalPage: el.location().page(),`);
  parts.push(`    numbering: el.location().page-numbering(),`);
  parts.push(`  ))`);
  parts.push(`  [#metadata(items) <kinloom-page-map>]`);
  parts.push(`}`);

  return parts.join('\n');
}

/**
 * Emits complete, self-contained Typst 0.13+ interior source for a single volume
 * from the canonical Book IR.
 */
export function emitTypstVolumeFromIr(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  options: TypstEmitOptions
): string {
  const layout = resolveTrimLayout(options.trimPreset, options.actualPageCount ?? volume.estimatedPages);
  const hitRegistry = createHitAnchorRegistry();
  const sections: string[] = [
    emitTypstPreamble(ir, volume, layout),
    emitFrontMatter(ir, volume, layout, options),
  ];

  volume.chapters.forEach((chapter, idx) => {
    sections.push(emitChapter(chapter, layout, hitRegistry, idx === 0, options.resolveMediaPath));
  });

  sections.push(emitBackMatter(ir, volume, layout, options, hitRegistry, volume.chapters.length === 0));

  return sections.join('\n\n');
}

function splitBalancedCoverTitleLines(title: string): readonly string[] {
  const clean = typographize(title.trim());
  if (clean.length <= 24) {
    return [clean];
  }
  const words = clean.split(/\s+/);
  if (words.length < 3) {
    return [clean];
  }
  let bestSplit = Math.ceil(words.length / 2);
  let bestDiff = Number.POSITIVE_INFINITY;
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
 * Emits a museum-grade cloth-and-foil wraparound hardcover spread in Typst
 * (Back Cover + Raised-Band Top-to-Bottom Spine + Double-Rule Mitered Gold Front Cover)
 * using exact Lulu/IngramSpark spine & wrap dimensions calculated from actual page count.
 */
export function emitTypstCoverFromIr(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  params: {
    readonly trimPreset: BookTrimPresetId;
    readonly binding?: BookBindingStyle | undefined;
    readonly paperStock?: BookPaperStock | undefined;
    readonly actualPageCount: number;
  }
): string {
  const dims = computeCoverDimensionsOffline({
    trimPreset: params.trimPreset,
    binding: params.binding ?? 'hardcover-casewrap-glossy',
    paperStock: params.paperStock ?? '80lb-coated-white-color',
    interiorPageCount: Math.max(24, Math.min(800, params.actualPageCount)),
  });
  const wrapIn = dims.wrapAllowanceIn;
  const spineIn = dims.spineWidthIn;
  const panelWidthIn = Number(((dims.totalWidthIn - 2 * wrapIn - spineIn) / 2).toFixed(4));
  const panelHeightIn = Number((dims.totalHeightIn - 2 * wrapIn).toFixed(4));
  const isCompactPanel = panelWidthIn <= 6.8;

  const titleLines = splitBalancedCoverTitleLines(volume.volumeTitle);
  const titleLinesMarkup = titleLines.map((ln) => escapeTypst(ln)).join('\\ ');
  const spineTitleEsc = escapeTypst(typographize(volume.volumeTitle).toUpperCase());
  const rawCoverSubtitle = typographize(ir.subtitle).replace(/\s+(\S+)$/, '\u00A0$1');
  const subtitleEsc = escapeTypst(rawCoverSubtitle);
  const panelPadV = '0.46in';
  const familyUpperEsc = escapeTypst(typographize(ir.familyName).toUpperCase());
  const editionYear = escapeTypst(ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026');
  const summaryText = escapeTypst(
    ir.editorialSummary ??
      `This hardcover archival monograph preserves ${pluralize(volume.personCount, 'documented life', 'documented lives')} of the ${ir.familyName} lineage (${volume.yearSpan}), uniting structured biographical dossiers, exhibition photographic plates, an archival migration atlas, and documentary provenance endnotes.`
  );
  const privacyEsc = escapeTypst(ir.privacyNotice);

  const spineFontPt = Math.max(7.2, Math.min(10.0, Number((dims.maxSpineTextHeightIn * 36).toFixed(1))));
  const coverTitlePt = isCompactPanel ? 23 : 31.5;
  const coverSubPt = isCompactPanel ? 10.2 : 12.0;

  const crestSvg = buildKinloomMarkSvg('#C9A45C', '#F5F0E6', 26);
  const smallMarkSvg = buildKinloomMarkSvg('#C9A45C', '#F5F0E6', 16);

  const statGenerations = ir.totalGenerations ?? Math.max(1, volume.chapters.length);
  const statLives = volume.personCount;
  const statPlates = ir.stats.includedMedia;
  const statSources = ir.stats.includedSources;

  return `// Kinloom Hardcover Wraparound Cover — Total: ${dims.totalWidthIn.toFixed(3)}x${dims.totalHeightIn.toFixed(3)}in, Spine: ${spineIn.toFixed(3)}in
#let cloth = rgb("#1D2D44")
#let gold = rgb("#C9A45C")
#let gold-muted = rgb("#9E7F47")
#let ivory = rgb("#F5F0E6")
#let parchment = rgb("#D6CFC2")
#let serif-font = ("Caladea", "Liberation Serif", "DejaVu Serif", "Noto Serif")
#let kin-middot = context { let tr = text.tracking; box(inset: (x: 0.14em + tr))[#text(style: "normal", tracking: 0pt)[·]] }

#let cover-diamond-rule() = align(center)[
  #grid(
    columns: (36pt, 5pt, 36pt),
    column-gutter: 8pt,
    align: (right + horizon, center + horizon, left + horizon),
    line(length: 36pt, stroke: 0.8pt + gold),
    rotate(45deg)[#rect(width: 4.5pt, height: 4.5pt, fill: gold, stroke: none)],
    line(length: 36pt, stroke: 0.8pt + gold),
  )
]

#let corner-ornaments(size: 6.5pt, off: -1pt, stroke-col: gold, body) = box(width: 100%, height: 100%)[
  #body
  #place(top + left, dx: off, dy: off)[#rect(width: size, height: size, fill: cloth, stroke: 0.9pt + stroke-col)]
  #place(top + right, dx: -off, dy: off)[#rect(width: size, height: size, fill: cloth, stroke: 0.9pt + stroke-col)]
  #place(bottom + left, dx: off, dy: -off)[#rect(width: size, height: size, fill: cloth, stroke: 0.9pt + stroke-col)]
  #place(bottom + right, dx: -off, dy: -off)[#rect(width: size, height: size, fill: cloth, stroke: 0.9pt + stroke-col)]
]

#set document(
  title: "${escapeTypstString(`${volume.volumeTitle} — Hardcover Wraparound Cover`)}",
  author: "${escapeTypstString(ir.familyName)}",
)

#set page(
  width: ${dims.totalWidthIn.toFixed(4)}in,
  height: ${dims.totalHeightIn.toFixed(4)}in,
  margin: ${wrapIn.toFixed(4)}in,
  fill: cloth,
)

#set text(font: serif-font, fill: ivory, lang: "en", hyphenate: false)
#show " · ": [#"\u{00A0}"#kin-middot#" "]

#grid(
  columns: (${panelWidthIn.toFixed(4)}in, ${spineIn.toFixed(4)}in, ${panelWidthIn.toFixed(4)}in),
  rows: (${panelHeightIn.toFixed(4)}in),
  // 1. Back Cover Panel (uniform horizontal datum with spine & front cover + >= 2.22in POD barcode safe zone)
  pad(
    top: ${panelPadV},
    bottom: ${panelPadV},
    left: ${isCompactPanel ? '0.48in' : '0.60in'},
    right: ${isCompactPanel ? '0.38in' : '0.45in'},
  )[
    #corner-ornaments(size: 6.0pt, off: -0.8pt, stroke-col: gold-muted)[
      #box(
        width: 100%,
        height: 100%,
        stroke: 0.85pt + gold-muted,
        inset: (x: ${isCompactPanel ? '0.34in' : '0.66in'}, y: ${isCompactPanel ? '0.38in' : '0.54in'}),
      )[
        #grid(
          columns: (1fr),
          rows: (1fr, auto),
          align: (x, y) => left + (if y == 0 { top } else { bottom }),
          block(width: ${panelWidthIn > 8.8 ? '6.6in' : '100%'})[
            #text(size: 8.2pt, tracking: 0.24em, fill: gold)[ABOUT THIS ARCHIVE]
            #v(9pt)
            #par(justify: false, leading: 0.40em)[#text(size: ${isCompactPanel ? '13.5pt' : '15.5pt'}, style: "italic", fill: ivory)[${escapeTypst(typographize(volume.volumeTitle))}]]
            #v(9pt)
            #line(length: 48pt, stroke: 0.75pt + gold)
            #v(11pt)
            #block(width: 100%)[
              #par(justify: false, leading: 0.62em)[#text(size: ${isCompactPanel ? '9.0pt' : '10.1pt'}, fill: parchment)[${summaryText}]]
            ]
            #v(${isCompactPanel ? '13pt' : '16pt'})
            #line(length: 100%, stroke: 0.75pt + gold-muted)
            #v(10pt)
            #grid(
              columns: (auto, auto, auto, auto),
              column-gutter: 1fr,
              [
                #text(size: ${isCompactPanel ? '14.5pt' : '18pt'}, fill: gold)[${statGenerations}]\\
                #text(size: 6.1pt, tracking: 0.11em, fill: parchment)[GENERATIONS]
              ],
              [
                #text(size: ${isCompactPanel ? '14.5pt' : '18pt'}, fill: gold)[${statLives}]\\
                #text(size: 6.1pt, tracking: 0.11em, fill: parchment)[DOCUMENTED LIVES]
              ],
              [
                #text(size: ${isCompactPanel ? '14.5pt' : '18pt'}, fill: gold)[${statPlates}]\\
                #text(size: 6.1pt, tracking: 0.11em, fill: parchment)[ARCHIVAL PLATES]
              ],
              [
                #text(size: ${isCompactPanel ? '14.5pt' : '18pt'}, fill: gold)[${statSources}]\\
                #text(size: 6.1pt, tracking: 0.11em, fill: parchment)[ARCHIVAL SOURCES]
              ],
            )
            #v(10pt)
            #line(length: 100%, stroke: 0.75pt + gold-muted)
          ],
          block(width: ${isCompactPanel ? '100% - 2.22in' : '100% - 2.38in'})[
            #grid(
              columns: (14pt, 1fr),
              column-gutter: 7pt,
              align: (left + horizon, left + horizon),
              image(${encodeSvgBytesExpr(smallMarkSvg)}, format: "svg", width: 14pt, height: 14pt),
              text(size: ${isCompactPanel ? '6.9pt' : '7.6pt'}, tracking: ${isCompactPanel ? '0.14em' : '0.20em'}, fill: gold)[KINLOOM ARCHIVAL PRESS],
            )
            #v(4.5pt)
            #par(justify: false, leading: 0.46em)[#text(size: ${isCompactPanel ? '7.2pt' : '7.8pt'}, style: "italic", fill: parchment)[${privacyEsc}]]
          ],
        )
      ]
    ]
  ],
  // 2. Hardcover Spine Panel (aligned to identical panelPadV horizontal datum)
  pad(y: ${panelPadV})[
    #grid(
      columns: (1fr),
      rows: (auto, 1fr, auto),
      align: (x, y) => center + (if y == 0 { top } else if y == 1 { horizon } else { bottom }),
      box(width: 68%)[
        #stack(
          dir: ttb,
          spacing: 2.4pt,
          line(length: 100%, stroke: 1.4pt + gold),
          line(length: 100%, stroke: 0.8pt + gold-muted),
        )
      ],
      [${
        dims.allowSpineText
          ? `#layout(avail => {
        let base-pt = ${spineFontPt}pt
        let probe = text(size: base-pt, weight: "semibold", tracking: 0.15em, top-edge: "cap-height", bottom-edge: "baseline", fill: ivory)[${spineTitleEsc}]
        let pw = measure(probe).width
        let max-len = calc.max(36pt, avail.height - 18pt)
        let fit-pt = if pw > max-len and pw > 0pt { calc.max(5.5pt, base-pt * ((max-len * 0.97) / pw)) } else { base-pt }
        rotate(90deg, reflow: true)[#box[#text(size: fit-pt, weight: "semibold", tracking: 0.15em, top-edge: "cap-height", bottom-edge: "baseline", fill: ivory)[${spineTitleEsc}]]]
      })`
          : ''
      }],
      box(width: 68%)[
        #stack(
          dir: ttb,
          spacing: 5pt,
          ..${dims.allowSpineText ? `(align(center)[#image(${encodeSvgBytesExpr(smallMarkSvg)}, format: "svg", width: 11pt, height: 11pt)],)` : '()'},
          stack(
            dir: ttb,
            spacing: 2.4pt,
            line(length: 100%, stroke: 0.8pt + gold-muted),
            line(length: 100%, stroke: 1.4pt + gold),
          ),
        )
      ],
    )
  ],
  // 3. Front Cover Panel (double-rule mitered gold foil frame + 44pt diamond crest column + true vertical centering)
  pad(
    top: ${panelPadV},
    bottom: ${panelPadV},
    left: ${isCompactPanel ? '0.38in' : '0.45in'},
    right: ${isCompactPanel ? '0.48in' : '0.60in'},
  )[
    #corner-ornaments(size: 6.5pt, off: -1pt, stroke-col: gold)[
      #box(width: 100%, height: 100%, stroke: 1.45pt + gold, inset: 5.5pt)[
        #box(
          width: 100%,
          height: 100%,
          stroke: 0.85pt + gold-muted,
          inset: (x: ${isCompactPanel ? '0.40in' : '0.68in'}, y: ${isCompactPanel ? '0.42in' : '0.54in'}),
        )[
          #grid(
            columns: (1fr),
            rows: (auto, 1fr, auto),
            align: (x, y) => center + (if y == 0 { top } else if y == 1 { horizon } else { bottom }),
            [
              #text(size: ${isCompactPanel ? '7.5pt' : '8.6pt'}, tracking: 0.25em, fill: gold)[${familyUpperEsc} · ARCHIVAL MONOGRAPH]
              #v(12pt)
              #grid(
                columns: (38pt, 44pt, 38pt),
                column-gutter: 10pt,
                align: (right + horizon, center + horizon, left + horizon),
                line(length: 38pt, stroke: 0.8pt + gold-muted),
                rotate(45deg)[
                  #box(width: 30pt, height: 30pt, stroke: 0.85pt + gold-muted)[
                    #align(center + horizon)[#rotate(-45deg)[#image(${encodeSvgBytesExpr(crestSvg)}, format: "svg", width: 18pt, height: 18pt)]]
                  ]
                ],
                line(length: 38pt, stroke: 0.8pt + gold-muted),
              )
            ],
            block(width: ${panelWidthIn > 8.8 ? '6.6in' : '100%'})[
              #par(justify: false, leading: 0.36em)[#text(size: ${coverTitlePt}pt, weight: "regular", fill: ivory, tracking: 0.015em)[${titleLinesMarkup}]]
              #v(12pt)
              #cover-diamond-rule()
              #v(12pt)
              #align(center)[#block(width: ${isCompactPanel ? '94%' : panelWidthIn > 8.8 ? '5.2in' : '88%'})[
                #par(justify: false, leading: 0.56em)[#text(size: ${coverSubPt}pt, style: "italic", fill: parchment)[${subtitleEsc}]]
              ]]
            ],
            [
              #line(length: 28pt, stroke: 0.85pt + gold-muted)
              #v(6pt)
              #text(size: 8.2pt, tracking: 0.24em, fill: gold)[KINLOOM ARCHIVAL PRESS]\\
              #v(2.5pt)
              #text(size: 7.4pt, tracking: 0.18em, fill: parchment)[Archival Edition · ${editionYear}]
            ],
          )
        ]
      ]
    ]
  ],
)
`;
}
