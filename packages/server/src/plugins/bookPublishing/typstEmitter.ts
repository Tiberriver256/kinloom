import {
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrCropInsets,
  type BookIrErratumEntry,
  type BookIrEventItem,
  type BookIrExhibitionPlateCard,
  type BookIrIndexTarget,
  type BookIrInlineExhibit,
  type BookIrInlineRun,
  type BookIrKinLink,
  type BookIrNarrativeBlock,
  type BookIrPersonDossier,
  type BookIrQuickFinder,
  type BookIrStubSegment,
  type BookIrVolume,
  formatVolumeRoman,
  renderKinloomMarkPaths,
  renderQrCodeSvg,
} from '@kinloom/core';
import { sanitizeNarrativeProseJargon, stripRawArchivalJargon } from './bookArchivalText.js';
import { formatDisplayRegisterNumber } from './bookPersonFormatting.js';
import {
  formatBindingProse,
  formatPaperStockProse,
  pluralize,
  toRomanLower,
  typographize,
} from './bookTypography.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  computeInsideGutterIn,
  INTERIOR_BLEED_IN,
  roundToThousandth,
} from './geometry.js';
import type { BookBindingStyle, BookPaperStock, BookTrimPresetId } from './types.js';

const EN_COLLATOR = new Intl.Collator('en');
const EN_BASE_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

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
  /** Optional Pass-2 opener budget scale overrides keyed by person ID (e.g. `0.86` after a Pass-1 spill). */
  readonly openerBudgetScaleByPersonId?: Readonly<Record<string, number>> | undefined;
  /** Optional Pass-2 left-rail opener budget scale overrides keyed by person ID so rail-only spills never shrink the main narrative column. */
  readonly openerRailBudgetScaleByPersonId?: Readonly<Record<string, number>> | undefined;
  /** Optional Pass-2 continuation column-break item index overrides keyed by person ID for balanced partial final prose pages. */
  readonly contColBreakIndexByPersonId?: Readonly<Record<string, number>> | undefined;
  /** Optional Pass-2 exhibit figure numbers promoted to full-width horizontal cards keyed by person ID. */
  readonly promotedFullWidthExhibitFigNumsByPersonId?:
    | Readonly<Record<string, readonly number[]>>
    | undefined;
  /** Optional Pass-2 item start index where a final-page single-block tail is wrapped in a bounded 2-column balance block. */
  readonly contBalancedTailStartIndexByPersonId?: Readonly<Record<string, number>> | undefined;
  /** Optional Pass-2 sentence-boundary split fraction (0..1) for a final continuation paragraph spilling onto an empty-Col-2 page. */
  readonly contSplitLastParagraphByPersonId?: Readonly<Record<string, number>> | undefined;
  /** Optional pre-measured pixel dimensions keyed by media file URL (e.g. `/media/foo.jpg`) for zero-decode Pass-1 image stubs. */
  readonly imageDimensionsByFile?:
    | Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
    | undefined;
}

function formatTightArtArArg(
  mediaFile: string | undefined,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>,
  fallbackAr?: number
): string {
  const dims = mediaFile ? imageDimensionsByFile?.[mediaFile] : undefined;
  const raw =
    dims && dims.widthPx > 0 && dims.heightPx > 0
      ? dims.widthPx / dims.heightPx
      : fallbackAr && Number.isFinite(fallbackAr) && fallbackAr > 0
        ? fallbackAr
        : undefined;
  if (!raw || !Number.isFinite(raw) || raw <= 0) {
    return '';
  }
  const clamped = Math.max(0.2, Math.min(5.0, raw));
  return `, ar: ${clamped.toFixed(4)}`;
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

function stripEmptyParensLinear(input: string): string {
  let result = '';
  let pos = 0;
  while (pos < input.length) {
    const open = input.indexOf('(', pos);
    if (open === -1) {
      result += input.slice(pos);
      break;
    }
    let scan = open + 1;
    while (scan < input.length && /\s/.test(input[scan] ?? '')) {
      scan += 1;
    }
    if (input[scan] === ')') {
      let before = open;
      while (before > pos && /\s/.test(input[before - 1] ?? '')) {
        before -= 1;
      }
      result += input.slice(pos, before);
      pos = scan + 1;
    } else {
      result += input.slice(pos, open + 1);
      pos = open + 1;
    }
  }
  return result;
}

/**
 * Resolves `{{CHART_PG:...}}` and `{{PG:...}}` cross-reference tokens inside Pedigree Chart SVGs,
 * stripping any unresolved tokens cleanly so raw curly-brace placeholders never appear in output.
 */
export function resolvePedigreeSvgTokens(
  rawSvg: string,
  chartFolios?: Readonly<Record<string, string>>,
  personPages?: Readonly<Record<string, number>>,
  currentPlateFolio?: string
): string {
  let out = '';
  let pos = 0;
  while (pos < rawSvg.length) {
    const nextToken = rawSvg.indexOf('{{', pos);
    if (nextToken === -1) {
      out += rawSvg.slice(pos);
      break;
    }
    out += rawSvg.slice(pos, nextToken);
    if (rawSvg.startsWith('{{CHART_PG:', nextToken)) {
      const valueStart = nextToken + '{{CHART_PG:'.length;
      const firstBrace = rawSvg.indexOf('}', valueStart);
      if (firstBrace === -1) {
        out += rawSvg.slice(nextToken);
        break;
      }
      if (firstBrace > valueStart && rawSvg[firstBrace + 1] === '}') {
        const c1 = rawSvg.slice(valueStart, firstBrace);
        const after1 = firstBrace + 2;
        if (rawSvg.startsWith('–{{CHART_PG:', after1)) {
          const v2Start = after1 + '–{{CHART_PG:'.length;
          const secondBrace = rawSvg.indexOf('}', v2Start);
          if (secondBrace !== -1 && secondBrace > v2Start && rawSvg[secondBrace + 1] === '}') {
            const c2 = rawSvg.slice(v2Start, secondBrace);
            const f1 = chartFolios?.[c1];
            const f2 = chartFolios?.[c2];
            if (f1 && f2) {
              if (!(currentPlateFolio && f1 === currentPlateFolio && f2 === currentPlateFolio)) {
                out += f1 === f2 ? `p.\u00A0${f1}` : `pp.\u00A0${f1}–${f2}`;
              }
            }
            pos = secondBrace + 2;
            continue;
          }
        }
        const f = chartFolios?.[c1];
        if (f && (!currentPlateFolio || f !== currentPlateFolio)) {
          out += `p.\u00A0${f}`;
        }
        pos = after1;
        continue;
      }
      out += rawSvg.slice(nextToken, firstBrace + 1);
      pos = firstBrace + 1;
      continue;
    }
    if (rawSvg.startsWith('{{PG:', nextToken)) {
      const valueStart = nextToken + '{{PG:'.length;
      const firstBrace = rawSvg.indexOf('}', valueStart);
      if (firstBrace === -1) {
        out += rawSvg.slice(nextToken);
        break;
      }
      if (firstBrace > valueStart && rawSvg[firstBrace + 1] === '}') {
        const personId = rawSvg.slice(valueStart, firstBrace);
        const pg = personPages?.[personId];
        if (pg) {
          out += `p.\u00A0${pg}`;
        }
        pos = firstBrace + 2;
        continue;
      }
      out += rawSvg.slice(nextToken, firstBrace + 1);
      pos = firstBrace + 1;
      continue;
    }
    out += '{{';
    pos = nextToken + 2;
  }
  return stripEmptyParensLinear(out);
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

const LIVING_REDACTED_SUFFIX = '(living redacted)';

function stripLivingRedactedSuffix(label: string): string {
  const trimmedEnd = label.trimEnd();
  if (trimmedEnd.toLowerCase().endsWith(LIVING_REDACTED_SUFFIX)) {
    return trimmedEnd.slice(0, trimmedEnd.length - LIVING_REDACTED_SUFFIX.length).trimEnd();
  }
  return label;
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

function insertCitationBreakOpportunities(raw: string): string {
  return raw.replace(/\S{24,}/g, (tok) => {
    const withPunct = tok.replace(/([/?&=_;])(?=\S)/g, '$1\u200B');
    return withPunct.replace(/[A-Za-z0-9]{26,}/g, (run) =>
      run.replace(/([A-Za-z0-9]{16})(?=[A-Za-z0-9])/g, '$1\u200B')
    );
  });
}

function renderCitationHtmlToTypst(formattedHtml: string | undefined, fallbackText: string): string {
  if (!formattedHtml?.includes('<em>')) {
    return escapeTypst(
      insertCitationBreakOpportunities(
        unescapeHtmlEntities((formattedHtml || fallbackText).replace(/<[^>]+>/g, ''))
      )
    );
  }
  const parts: string[] = [];
  const emRe = /<em>([\s\S]*?)<\/em>/gi;
  let cursor = 0;
  for (const m of formattedHtml.matchAll(emRe)) {
    const idx = m.index ?? 0;
    if (idx > cursor) {
      const plain = unescapeHtmlEntities(formattedHtml.slice(cursor, idx).replace(/<[^>]+>/g, ''));
      if (plain) parts.push(escapeTypst(insertCitationBreakOpportunities(plain)));
    }
    const italicInner = unescapeHtmlEntities((m[1] ?? '').replace(/<[^>]+>/g, ''));
    if (italicInner) {
      parts.push(`#emph[${escapeTypst(insertCitationBreakOpportunities(italicInner))}]`);
    }
    cursor = idx + m[0].length;
  }
  if (cursor < formattedHtml.length) {
    const tail = unescapeHtmlEntities(formattedHtml.slice(cursor).replace(/<[^>]+>/g, ''));
    if (tail) parts.push(escapeTypst(insertCitationBreakOpportunities(tail)));
  }
  return parts.join('');
}

function formatEndnoteLinkTypst(
  num: number,
  displayText: string,
  emittedEndnoteNums?: ReadonlySet<number>
): string {
  if (!emittedEndnoteNums) {
    return `#kin-endnote-link("${safeLabelId('endnote', String(num))}", "${escapeTypstString(displayText)}")`;
  }
  if (emittedEndnoteNums.has(num)) {
    return `#link(label("${safeLabelId('endnote', String(num))}"))[${escapeTypst(displayText)}]`;
  }
  return escapeTypst(displayText);
}

function formatHyperlinkedCitationsTypst(
  nums: readonly number[],
  emittedEndnoteNums?: ReadonlySet<number>
): string {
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
    if (s === e) {
      return formatEndnoteLinkTypst(s, String(s), emittedEndnoteNums);
    }
    return `${formatEndnoteLinkTypst(s, String(s), emittedEndnoteNums)}–${formatEndnoteLinkTypst(e, String(e), emittedEndnoteNums)}`;
  });
  return `#kin-cite[${items.join(',#h(0.08em)')}]`;
}

function formatExhibitNotesTypst(nums: readonly number[], emittedEndnoteNums?: ReadonlySet<number>): string {
  if (nums.length === 0) {
    return '';
  }
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const word = sorted.length === 1 ? 'NOTE' : 'NOTES';
  const links = sorted.map((n) => formatEndnoteLinkTypst(n, String(n), emittedEndnoteNums));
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

export interface TrimLayoutConfig {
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
  readonly emittedEndnoteNums: ReadonlySet<number>;
  readonly placeKeyByPlaceId: Map<string, string>;
  readonly placeHitSourcePersonsByPlaceId: Map<string, Set<string>>;
  readonly personKeyByPersonId: Map<string, string>;
  readonly personMentionSourcePersonsByTargetId: Map<string, Set<string>>;
  emitPlaceHits: (
    placeIds: readonly string[] | undefined,
    sourcePersonId?: string,
    scopeKey?: string
  ) => string;
  emitPersonMentionHits: (
    personIds: readonly string[] | undefined,
    selfPersonId: string,
    scopeKey?: string
  ) => string;
}

function createHitAnchorRegistry(emittedEndnoteNums: ReadonlySet<number>): HitAnchorRegistry {
  let nextPlaceKey = 0;
  let nextPersonKey = 0;
  const placeKeyByPlaceId = new Map<string, string>();
  const placeHitSourcePersonsByPlaceId = new Map<string, Set<string>>();
  const personKeyByPersonId = new Map<string, string>();
  const personMentionSourcePersonsByTargetId = new Map<string, Set<string>>();
  const emittedPlacesByScope = new Map<string, Set<string>>();
  const emittedPersonsByScope = new Map<string, Set<string>>();

  const getPlaceKey = (plId: string): string => {
    const existing = placeKeyByPlaceId.get(plId);
    if (existing !== undefined) return existing;
    const key = String(nextPlaceKey);
    nextPlaceKey += 1;
    placeKeyByPlaceId.set(plId, key);
    return key;
  };

  const getPersonKey = (pid: string): string => {
    const existing = personKeyByPersonId.get(pid);
    if (existing !== undefined) return existing;
    const key = String(nextPersonKey);
    nextPersonKey += 1;
    personKeyByPersonId.set(pid, key);
    return key;
  };

  return {
    emittedEndnoteNums,
    placeKeyByPlaceId,
    placeHitSourcePersonsByPlaceId,
    personKeyByPersonId,
    personMentionSourcePersonsByTargetId,
    emitPlaceHits(placeIds, sourcePersonId, scopeKey) {
      if (!placeIds || placeIds.length === 0) return '';
      const unique = [...new Set(placeIds)];
      const scopeSet = scopeKey ? (emittedPlacesByScope.get(scopeKey) ?? new Set<string>()) : null;
      if (scopeKey && scopeSet && !emittedPlacesByScope.has(scopeKey)) {
        emittedPlacesByScope.set(scopeKey, scopeSet);
      }
      const keys: string[] = [];
      for (const plId of unique) {
        if (sourcePersonId) {
          const srcSet = placeHitSourcePersonsByPlaceId.get(plId) ?? new Set<string>();
          srcSet.add(sourcePersonId);
          placeHitSourcePersonsByPlaceId.set(plId, srcSet);
        }
        if (scopeSet) {
          if (scopeSet.has(plId)) continue;
          scopeSet.add(plId);
        }
        keys.push(`"${getPlaceKey(plId)}"`);
      }
      if (keys.length === 0) return '';
      return `#metadata((${keys.join(',')},))<kin-plhit>`;
    },
    emitPersonMentionHits(personIds, selfPersonId, scopeKey) {
      if (!personIds || personIds.length === 0) return '';
      const unique = [...new Set(personIds)].filter((pid) => pid !== selfPersonId);
      const scopeSet = scopeKey ? (emittedPersonsByScope.get(scopeKey) ?? new Set<string>()) : null;
      if (scopeKey && scopeSet && !emittedPersonsByScope.has(scopeKey)) {
        emittedPersonsByScope.set(scopeKey, scopeSet);
      }
      const keys: string[] = [];
      for (const pid of unique) {
        if (selfPersonId) {
          const srcSet = personMentionSourcePersonsByTargetId.get(pid) ?? new Set<string>();
          srcSet.add(selfPersonId);
          personMentionSourcePersonsByTargetId.set(pid, srcSet);
        }
        if (scopeSet) {
          if (scopeSet.has(pid)) continue;
          scopeSet.add(pid);
        }
        keys.push(`"${getPersonKey(pid)}"`);
      }
      if (keys.length === 0) return '';
      return `#metadata((${keys.join(',')},))<kin-perhit>`;
    },
  };
}

export function resolveTrimLayout(preset: BookTrimPresetId, estimatedPages = 120): TrimLayoutConfig {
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
#let reg-state = state("kinloom-reg", "")
#let mode-state = state("kinloom-mode", "normal")
#let cont-banner-state = state("kinloom-cont-banner", none)
#let set-sec(title) = {
  sec-state.update(title)
  [#metadata(("sec", title)) <kin-pmeta>]
}
#let set-reg(reg) = {
  reg-state.update(reg)
  [#metadata(("reg", reg)) <kin-pmeta>]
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
  [#metadata(("pre", none)) <kin-pmeta>]
  pagebreak(to: "odd")
  [#metadata(("post", none)) <kin-pmeta>]
}

#let kin-pmeta-scan(p, want-verso: true) = {
  let all = query(<kin-pmeta>)
  let n = all.len()
  let check-verso = want-verso and calc.even(p)
  let target-lo = if check-verso { p - 1 } else { p }
  let target-hi = if check-verso { p + 1 } else { p }
  let lo = 0
  let hi = n
  while lo < hi {
    let mid = calc.quo(lo + hi, 2)
    if all.at(mid).location().page() < target-lo {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  let blind = false
  let drop = false
  let opener = false
  let pre-prev = false
  let post-next = false
  let cont-first = none
  let reg-first = none
  let reg-last = none
  let sec-first = none
  let i = lo
  while i < n {
    let el = all.at(i)
    let pg = el.location().page()
    if pg > target-hi { break }
    let v = el.value
    let k = v.at(0)
    if pg == p {
      if k == "blind" {
        blind = true
      } else if k == "drop" {
        drop = true
      } else if k == "opener" {
        opener = true
      } else if k == "cont" and cont-first == none {
        cont-first = v.at(1)
      } else if k == "reg" and v.at(1) != "" {
        if reg-first == none { reg-first = v.at(1) }
        reg-last = v.at(1)
      } else if k == "sec" and sec-first == none {
        sec-first = v.at(1)
      }
    } else if pg == p - 1 and k == "pre" {
      pre-prev = true
    } else if pg == p + 1 and k == "post" {
      post-next = true
    }
    i += 1
  }
  (
    auto-blank: check-verso and pre-prev and post-next,
    blind: blind,
    drop: drop,
    opener: opener,
    cont: cont-first,
    reg-first: reg-first,
    reg-last: reg-last,
    sec: sec-first,
  )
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

#let rail-label(txt, above: 8pt, below: 4pt) = block(sticky: true, above: above, below: below, width: 100%)[
  #stack(
    dir: ttb,
    spacing: 3.0pt,
    text(font: serif-font, size: 7.0pt, tracking: 0.14em, fill: kicker)[#upper(txt)],
    line(length: 100%, stroke: 0.45pt + rule),
  )
]

#let kin-cite(body) = [#sym.wj#box(height: 0pt)[#h(0.06em)#super(typographic: false, size: 0.66em, baseline: -0.38em)[#text(style: "normal", weight: "regular", fill: kicker)[#body]]]]

#let kin-build-single-map(elems) = {
  let m = (:)
  let phys-to-body = (:)
  for el in elems {
    let k = el.value
    if k not in m {
      let loc = el.location()
      let ps = str(loc.page())
      let pg = if ps in phys-to-body {
        phys-to-body.at(ps)
      } else {
        let b = counter(page).at(loc).first()
        phys-to-body.insert(ps, b)
        b
      }
      m.insert(k, (pg: pg, loc: loc))
    }
  }
  m
}

#let kin-build-hit-map(elems) = {
  let m = (:)
  let phys-to-body = (:)
  for el in elems {
    let loc = el.location()
    let ps = str(loc.page())
    let pg = if ps in phys-to-body {
      phys-to-body.at(ps)
    } else {
      let b = counter(page).at(loc).first()
      phys-to-body.insert(ps, b)
      b
    }
    let pg-str = str(pg)
    for k in el.value {
      if k in m {
        if pg-str not in m.at(k) {
          m.at(k).insert(pg-str, loc)
        }
      } else {
        let d = (:)
        d.insert(pg-str, loc)
        m.insert(k, d)
      }
    }
  }
  m
}

#let kin-person-ref-map(ps-map, lbl-name, before: [], after: [], paren: false) = {
  let entry = ps-map.at(lbl-name, default: none)
  if entry != none {
    let loc = entry.loc
    let pg = entry.pg
    let inner = link(loc)[#text(font: serif-font, size: ${layout.isNarrowPortrait ? '6.9pt' : '7.3pt'}, fill: kicker)[#emph[p.]#h(0.14em)#strong[#pg]]]
    if paren {
      [#before#box[(#inner)]#after]
    } else {
      [#before#box[#inner]#after]
    }
  }
}

#let kin-split-justified-para(words, target-idx, col-w, first-indent: false, hits: none, probes: none, target-tail-h: none) = context {
  let n = words.len()
  if n < 4 {
    if probes != none { probes.at(0) }
    if hits != none { hits }
    if first-indent {
      par(justify: true, leading: 0.54em, first-line-indent: (amount: 1.3em, all: true), spacing: 0.54em)[#words.join([ ])]
    } else {
      par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#words.join([ ])]
    }
    if probes != none { probes.at(1) }
    return
  }
  let mk-head(k) = {
    let body = words.slice(0, k).join([ ])
    if first-indent {
      par(justify: true, leading: 0.54em, first-line-indent: (amount: 1.3em, all: true), spacing: 0.54em)[#body]
    } else {
      par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#body]
    }
  }
  let mk-tail(k) = {
    let body = words.slice(k).join([ ])
    par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#body]
  }
  let line-h = measure(par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[Xg]).height
  let min-tail-h = calc.max(18pt, line-h * 1.55)
  let full-h = measure(block(width: col-w)[#mk-head(n)]).height
  if full-h < min-tail-h * 2 {
    if probes != none { probes.at(0) }
    if hits != none { hits }
    mk-head(n)
    if probes != none { probes.at(1) }
    return
  }
  let idx = calc.min(n - 2, calc.max(1, target-idx))
  let want-tail = if target-tail-h != none {
    calc.max(min-tail-h, calc.min(target-tail-h, full-h - min-tail-h))
  } else { none }
  if want-tail != none {
    let lo = 1
    let hi = n - 2
    for _ in range(0, 10) {
      if lo >= hi { break }
      let mid = calc.ceil((lo + hi) / 2)
      let th = measure(block(width: col-w)[#mk-tail(mid)]).height
      if th >= want-tail {
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    idx = lo
  }
  let base-h = measure(block(width: col-w)[#mk-head(idx)]).height
  let fwd = none
  for step in range(1, 24) {
    if idx + step >= n { break }
    let h = measure(block(width: col-w)[#mk-head(idx + step)]).height
    if h > base-h + 0.6pt {
      fwd = idx + step - 1
      break
    }
  }
  let bwd = none
  let back = idx
  for _ in range(0, 24) {
    if back <= 1 { break }
    let h = measure(block(width: col-w)[#mk-head(back - 1)]).height
    if h < base-h - 0.6pt {
      bwd = back - 1
      break
    }
    back -= 1
  }
  let cands = ()
  if fwd != none and fwd >= 1 and fwd <= n - 2 { cands.push(fwd) }
  if bwd != none and bwd >= 1 and bwd <= n - 2 and bwd != fwd { cands.push(bwd) }
  if cands.len() == 0 { cands.push(idx) }
  let best = none
  let best-dist = 99999pt
  for c in cands {
    let th = measure(block(width: col-w)[#mk-tail(c)]).height
    if th >= min-tail-h {
      let d = if want-tail != none { calc.abs(th - want-tail) } else { calc.abs(c - idx) * 1pt }
      if best == none or d < best-dist - 0.5pt or (calc.abs(d - best-dist) <= 0.5pt and c > best) {
        best = c
        best-dist = d
      }
    }
  }
  if best == none {
    let cur = if bwd != none { bwd } else { idx }
    let cur-h = measure(block(width: col-w)[#mk-head(cur)]).height
    best = cur
    for _ in range(0, 60) {
      if cur <= 1 { break }
      let prev-h = measure(block(width: col-w)[#mk-head(cur - 1)]).height
      cur -= 1
      if prev-h < cur-h - 0.6pt {
        cur-h = prev-h
        best = cur
        if measure(block(width: col-w)[#mk-tail(cur)]).height >= min-tail-h {
          break
        }
      }
    }
  }
  let head-body = words.slice(0, best).join([ ])
  let tail-body = words.slice(best).join([ ])
  if probes != none { probes.at(0) }
  if hits != none { hits }
  if first-indent {
    par(justify: true, leading: 0.54em, first-line-indent: (amount: 1.3em, all: true), spacing: 0.54em)[#head-body#linebreak(justify: true)]
  } else {
    par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#head-body#linebreak(justify: true)]
  }
  colbreak()
  par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#tail-body]
  if probes != none { probes.at(1) }
}

#let kin-endnote-link(lbl-name, txt) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    link(matches.first().location())[#txt]
  } else {
    [#txt]
  }
}

#let kin-person-ref(lbl-name, before: [], after: [], paren: false) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    let loc = matches.first().location()
    let pg = counter(page).at(loc).first()
    let inner = link(loc)[#text(font: serif-font, size: ${layout.isNarrowPortrait ? '6.9pt' : '7.3pt'}, fill: kicker)[#emph[p.]#h(0.14em)#strong[#pg]]]
    if paren {
      [#before#box[(#inner)]#after]
    } else {
      [#before#box[#inner]#after]
    }
  }
}

#let kin-connection-callout(kicker-txt, body-content, anchor-lbl: none, above: 0pt) = {
  block(
    above: above,
    below: ${layout.isNarrowPortrait ? '5.5pt' : '6.5pt'},
    width: 100%,
    fill: mat,
    stroke: (left: 1.5pt + gold),
    inset: (left: ${layout.isNarrowPortrait ? '5.2pt' : '6.5pt'}, right: ${layout.isNarrowPortrait ? '4.5pt' : '5.5pt'}, top: ${layout.isNarrowPortrait ? '3.8pt' : '4.5pt'}, bottom: ${layout.isNarrowPortrait ? '3.8pt' : '4.5pt'}),
  )[
    #grid(
      columns: (1fr, auto),
      column-gutter: 4pt,
      align: (left + horizon, right + horizon),
      text(size: ${layout.isNarrowPortrait ? '5.7pt' : '6.0pt'}, weight: "semibold", tracking: 0.12em, fill: kicker)[#upper(kicker-txt)],
      if anchor-lbl != none { kin-person-ref(anchor-lbl) } else { [] },
    )
    #v(2.2pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[
      #text(size: ${layout.isNarrowPortrait ? '7.0pt' : '7.45pt'}, fill: ink, hyphenate: false)[#body-content]
    ]
  ]
}

#let kin-subhead(txt, first: false, above: 4.8pt) = {
  block(
    sticky: true,
    above: if first { 1.5pt } else { above },
    below: 2.2pt,
    width: 100%,
    stroke: if first { none } else { (top: 0.35pt + rule-soft) },
    inset: (top: if first { 0pt } else { 3.5pt }, bottom: 0pt),
  )[
    #text(size: ${layout.isNarrowPortrait ? '5.7pt' : '6.0pt'}, weight: "semibold", tracking: 0.11em, fill: muted)[#upper(txt)]
  ]
}

#let kin-row(name, span: none, ref-lbl: none, sub-note: none, numeral: none, below: 2.0pt, hits: none) = {
  block(above: 0pt, below: below, width: 100%)[
    #if numeral != none {
      grid(
        columns: (${layout.isNarrowPortrait ? '13pt' : '15pt'}, 1fr, auto),
        column-gutter: (${layout.isNarrowPortrait ? '2.5pt' : '3pt'}, ${layout.isNarrowPortrait ? '3pt' : '4pt'}),
        align: (right + top, left + top, right + top),
        text(size: ${layout.isNarrowPortrait ? '6.5pt' : '6.9pt'}, style: "italic", fill: muted)[#numeral],
        par(first-line-indent: 0pt, justify: false, leading: 0.38em, spacing: 0pt)[
          #hits#text(size: ${layout.isNarrowPortrait ? '6.9pt' : '7.4pt'}, fill: ink, hyphenate: false)[#name]#if span != none { text(size: ${layout.isNarrowPortrait ? '6.3pt' : '6.7pt'}, fill: muted)[ (#span)] }
          #if sub-note != none {
            linebreak()
            text(size: ${layout.isNarrowPortrait ? '6.2pt' : '6.6pt'}, style: "italic", fill: muted, hyphenate: false)[#sub-note]
          }
        ],
        if ref-lbl != none { kin-person-ref(ref-lbl) } else { [] },
      )
    } else {
      grid(
        columns: (1fr, auto),
        column-gutter: ${layout.isNarrowPortrait ? '3pt' : '4pt'},
        align: (left + top, right + top),
        par(first-line-indent: 0pt, hanging-indent: 0.5em, justify: false, leading: 0.38em, spacing: 0pt)[
          #hits#text(size: ${layout.isNarrowPortrait ? '6.9pt' : '7.4pt'}, fill: ink, hyphenate: false)[#name]#if span != none { text(size: ${layout.isNarrowPortrait ? '6.3pt' : '6.7pt'}, fill: muted)[ (#span)] }
          #if sub-note != none {
            linebreak()
            h(4pt)
            text(size: ${layout.isNarrowPortrait ? '6.2pt' : '6.6pt'}, style: "italic", fill: muted, hyphenate: false)[#sub-note]
          }
        ],
        if ref-lbl != none { kin-person-ref(ref-lbl) } else { [] },
      )
    }
  ]
}

#let kin-sib-item(name, span: none, ref-lbl: none, hits: none) = box[
  #hits#text(size: ${layout.isNarrowPortrait ? '6.8pt' : '7.2pt'}, fill: ink)[#name]#if span != none { text(size: ${layout.isNarrowPortrait ? '6.2pt' : '6.6pt'}, fill: muted)[ (#span)] }#if ref-lbl != none { [#h(2pt)#kin-person-ref(ref-lbl)] }
]

#let kin-page-ref(lbl-name, prefix: "p.\u{00A0}", before: [], after: [], fallback: [], fill: none) = context {
  let matches = query(label(lbl-name))
  if matches.len() > 0 {
    let loc = matches.first().location()
    let pg = counter(page).at(loc).first()
    let fmt = loc.page-numbering()
    let disp = if fmt != none { numbering(fmt, pg) } else { str(pg) }
    let ref-body = if fill != none {
      text(fill: fill)[#link(loc)[#prefix#disp]]
    } else {
      link(loc)[#prefix#disp]
    }
    [#before#box[#ref-body]#after]
  } else {
    [#fallback]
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

#let kin-stub-images = sys.inputs.at("kinloom-stub-images", default: "false") == "true"

#let kin-tight-art(path, max-w, max-h, frame-inset: 1.5pt, crop: none, ar: none) = layout(avail => {
  let ct = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("top", default: 0.0) } else { float(crop) }
  let cr = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("right", default: 0.0) } else { float(crop) }
  let cb = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("bottom", default: 0.0) } else { float(crop) }
  let cl = if crop == none { 0.0 } else if type(crop) == dictionary { crop.at("left", default: 0.0) } else { float(crop) }
  let raw-ar = if kin-stub-images {
    if ar != none and float(ar) > 0.0 { float(ar) } else { 1.25 }
  } else {
    let dim = measure(image(path, height: 100pt))
    if dim.height > 0pt { dim.width / dim.height } else { 1.0 }
  }
  let vis-w-frac = calc.max(0.04, 1.0 - cl - cr)
  let vis-h-frac = calc.max(0.04, 1.0 - ct - cb)
  let eff-ar = raw-ar * (vis-w-frac / vis-h-frac)
  let resolved-w = if type(max-w) == ratio {
    avail.width * max-w
  } else if type(max-w) == relative {
    avail.width * max-w.ratio + max-w.length
  } else {
    calc.min(avail.width, max-w)
  }
  let lim-w = calc.max(20pt, resolved-w - 2 * frame-inset - 1pt)
  let lim-h = calc.max(20pt, max-h - 2 * frame-inset - 1pt)
  let fit-w = calc.min(lim-w, lim-h * eff-ar)
  let fit-h = fit-w / eff-ar
  let has-crop = ct > 0.0 or cr > 0.0 or cb > 0.0 or cl > 0.0
  let art = if kin-stub-images {
    box(width: fit-w, height: fit-h, fill: luma(242), stroke: 0.35pt + rule)
  } else if has-crop {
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
      while best-end < items.len() and keep-with-next-flags != none and best-end - 1 < keep-with-next-flags.len() and keep-with-next-flags.at(best-end - 1) {
        best-end += 1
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

#let kin-balance-tail(n, gutter: 0.32in, max-h: none, probe-body, render-body: none) = layout(avail => {
  let out-body = if render-body != none { render-body } else { probe-body }
  let limit-h = if max-h != none { calc.min(avail.height * 0.96, max-h) } else { avail.height * 0.96 }
  let col-w = (avail.width - (n - 1) * gutter) / n
  let single-h = measure(block(width: col-w)[#probe-body]).height
  if single-h < 48pt or single-h > limit-h * (n - 0.16) {
    columns(n, gutter: gutter)[#out-body]
    return
  }
  let lo = calc.max(12pt, single-h / n)
  let hi = calc.min(limit-h, single-h + 24pt)
  let best-h = none
  if hi > lo {
    let probe(h) = {
      let m = measure(columns(n, gutter: gutter)[#probe-body], width: avail.width, height: h)
      if m.height < h - 0.01pt { return m.height }
      let m2 = measure(columns(n, gutter: gutter)[#probe-body], width: avail.width, height: h + 1pt)
      if m2.height < h + 0.9pt { return m2.height }
      none
    }
    let h-hi = probe(hi)
    if h-hi != none {
      best-h = h-hi
      for _ in range(0, 9) {
        let mid = (lo + hi) / 2
        let h-mid = probe(mid)
        if h-mid != none {
          best-h = h-mid
          hi = mid
        } else {
          lo = mid
        }
      }
    }
  }
  if best-h != none and best-h >= single-h * 0.44 and best-h + 4pt <= limit-h {
    block(width: avail.width, height: best-h + 4pt)[#columns(n, gutter: gutter)[#out-body]]
  } else {
    columns(n, gutter: gutter)[#out-body]
  }
})

#let kin-flow-multipage-2col(
  gutter: 0.32in,
  items,
  float-items: none,
  is-float-flags: none,
  keep-with-next-flags: none,
  flow-id: none,
  top-margin: 0.96in,
  bottom-margin: 0.90in,
  last-para-sentences: none,
  last-para-words: none,
  col-w: none,
  last-para-indent: false,
  last-para-hits: none,
  last-para-probes: none,
  has-events-below: false,
) = {
  if items.len() == 0 { return }
  let render-plain = () => {
    let body-arr = if float-items != none { float-items } else { items }
    columns(2, gutter: gutter)[#body-arr.join()]
  }
  if flow-id == none or items.len() < 1 {
    render-plain()
    return
  }
  let s-lbl = label("kin-fc-s-" + flow-id)
  let e-lbl = label("kin-fc-e-" + flow-id)
  let m-lbl = label("kin-fc-m-" + flow-id)
  let t-lbl = label("kin-fc-t-" + flow-id)
  context {
    let s-locs = query(s-lbl)
    let e-locs = query(e-lbl)
    let m-locs = query(m-lbl)
    let t-locs = query(t-lbl)
    let eff-col-w = if col-w != none { col-w } else { (page.width - 1.8in - gutter) / 2 }
    let chosen-break = none
    let balance-tail-start = none
    let balance-tail-max-h = none
    let split-last-sent = none
    let split-last-word-tail-h = none
    if t-locs.len() == 1 {
      let tv = t-locs.first().value
      let tk = tv.at("kind", default: "tail")
      if tk == "tail" {
        balance-tail-start = tv.start
        balance-tail-max-h = tv.max-h
      } else if tk == "split" {
        split-last-sent = tv.sent
      } else if tk == "word-split" {
        split-last-word-tail-h = tv.tail-h
      } else if tk == "break" {
        chosen-break = tv.k
      }
    } else if s-locs.len() == items.len() and e-locs.len() == items.len() {
      let last-pg = e-locs.last().location().page()
      let first-pg = s-locs.first().location().page()
      let col-h = calc.max(120pt, page.height - top-margin - bottom-margin)
      let mid-x = page.width * 0.45
      let is-sticky(idx) = if keep-with-next-flags != none and idx >= 0 and idx < keep-with-next-flags.len() {
        keep-with-next-flags.at(idx)
      } else { false }
      let is-flt(idx) = if is-float-flags != none and idx >= 0 and idx < is-float-flags.len() {
        is-float-flags.at(idx)
      } else { false }
      let first-on-last = none
      let has-float-on-last = false
      for i in range(0, items.len()) {
        let sp-pg = s-locs.at(i).location().page()
        let ep-pg = e-locs.at(i).location().page()
        if sp-pg == last-pg and first-on-last == none {
          first-on-last = i
        }
        if (sp-pg == last-pg or ep-pg == last-pg) and is-flt(i) {
          has-float-on-last = true
        }
      }
      if not has-float-on-last and last-pg > first-pg {
        if query(<kin-cflt>).any(f => f.location().page() == last-pg) {
          has-float-on-last = true
        }
      }
      if not has-float-on-last and last-pg > first-pg {
        let h-spill = 0pt
        if first-on-last == none {
          let ep = e-locs.last().location().position()
          if m-locs.len() == 1 and m-locs.first().location().page() == last-pg {
            let mp = m-locs.first().location().position()
            h-spill = calc.max(0pt, mp.y - top-margin) + calc.max(0pt, ep.y - top-margin)
          } else {
            h-spill = if ep.x < mid-x {
              calc.max(0pt, ep.y - top-margin)
            } else {
              col-h + calc.max(0pt, ep.y - top-margin)
            }
          }
        } else if first-on-last > 0 and e-locs.at(first-on-last - 1).location().page() == last-pg {
          let ep = e-locs.at(first-on-last - 1).location().position()
          h-spill = if ep.x < mid-x {
            calc.max(0pt, ep.y - top-margin)
          } else {
            col-h + calc.max(0pt, ep.y - top-margin)
          }
        }
        let item-hs = ()
        let total-h = h-spill
        if first-on-last != none {
          for i in range(first-on-last, items.len()) {
            let sp = s-locs.at(i).location().position()
            let ep = e-locs.at(i).location().position()
            let hi = if sp.x < mid-x and ep.x >= mid-x {
              calc.max(0pt, col-h - (sp.y - top-margin)) + calc.max(0pt, ep.y - top-margin)
            } else {
              calc.max(0pt, ep.y - sp.y)
            }
            item-hs.push(hi)
            total-h += hi
          }
        }
        if first-on-last != none and total-h >= 72pt and total-h <= col-h * 1.72 {
          let acc = h-spill
          let best-k = none
          let best-max = total-h
          let best-prefers-c1 = false
          for offset in range(0, item-hs.len()) {
            let k = first-on-last + offset
            let c1 = acc
            let c2 = total-h - acc
            let prior-is-sticky = k > 0 and is-sticky(k - 1)
            let has-body-before = h-spill >= 36pt or (offset > 0 and range(first-on-last, k).any(j => not is-sticky(j) and not is-flt(j)))
            if k > 0 and not prior-is-sticky and has-body-before and c1 >= 40pt and c2 >= 36pt and c1 <= col-h * 0.94 and c2 <= col-h * 0.94 {
              let c-max = calc.max(c1, c2)
              let c-min = calc.min(c1, c2)
              if c-min >= c-max * 0.34 {
                let prefers-c1 = c1 >= c2
                if c-max < best-max - 1pt or (calc.abs(c-max - best-max) <= 1pt and prefers-c1 and not best-prefers-c1) {
                  best-max = c-max
                  best-k = k
                  best-prefers-c1 = prefers-c1
                }
              }
            }
            acc += item-hs.at(offset)
          }
          if best-k != none and best-max <= total-h - 24pt {
            chosen-break = best-k
          } else if has-events-below and first-on-last > 0 and h-spill <= col-h * 0.45 {
            let rem-h = col-h - h-spill - 12pt
            if rem-h >= 120pt {
              balance-tail-start = first-on-last
              balance-tail-max-h = rem-h
            }
          }
        } else if first-on-last == none and has-events-below and (last-para-sentences != none or last-para-words != none) and h-spill >= 60pt and h-spill <= col-h * 0.96 {
          let sp-last = s-locs.last().location()
          if sp-last.page() <= last-pg - 1 {
            let line-h = measure(par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[Xg]).height
            let min-tail-h = calc.max(18pt, line-h * 1.55)
            let target-tail-h = h-spill * 0.5
            let best-s = none
            if last-para-sentences != none and last-para-sentences.len() >= 2 {
              let best-dist = 99999pt
              let s-count = last-para-sentences.len()
              for step in range(1, s-count) {
                let k = s-count - step
                let tb = last-para-sentences.slice(k).map(s => s.at(0)).join([ ])
                let th = measure(block(width: eff-col-w)[#par(justify: true, leading: 0.54em, first-line-indent: 0pt, spacing: 0.54em)[#tb]]).height
                if th > h-spill * 0.72 { break }
                if th >= calc.max(min-tail-h, h-spill * 0.36) and th <= calc.min(h-spill - min-tail-h, h-spill * 0.64) {
                  let d = calc.abs(th - target-tail-h)
                  if best-s == none or d < best-dist {
                    best-dist = d
                    best-s = k
                  }
                }
              }
            }
            if best-s != none {
              split-last-sent = best-s
            } else if last-para-words != none and last-para-words.len() >= 6 {
              split-last-word-tail-h = target-tail-h
            }
          }
        }
      }
    }
    let pick-item(i, use-flt) = if use-flt and float-items != none { float-items.at(i) } else { items.at(i) }
    if balance-tail-start != none {
      let tail-probe = for i in range(balance-tail-start, items.len()) { pick-item(i, false) }
      let tail-render = for i in range(balance-tail-start, items.len()) {
        [#metadata(i)#s-lbl]
        pick-item(i, false)
        [#metadata(i)#e-lbl]
      }
      [#metadata((kind: "tail", start: balance-tail-start, max-h: balance-tail-max-h))#t-lbl]
      columns(2, gutter: gutter)[
        #for i in range(0, balance-tail-start) {
          [#metadata(i)#s-lbl]
          pick-item(i, true)
          [#metadata(i)#e-lbl]
        }
      ]
      kin-balance-tail(2, gutter: gutter, max-h: balance-tail-max-h, tail-probe, render-body: tail-render)
    } else if split-last-sent != none and last-para-sentences != none {
      let last-i = items.len() - 1
      let head-body = last-para-sentences.slice(0, split-last-sent).map(s => s.at(0)).join([ ])
      let tail-body = last-para-sentences.slice(split-last-sent).map(s => s.at(0)).join([ ])
      [#metadata((kind: "split", sent: split-last-sent))#t-lbl]
      columns(2, gutter: gutter)[
        #for i in range(0, last-i) {
          [#metadata(i)#s-lbl]
          pick-item(i, true)
          [#metadata(i)#e-lbl]
        }
        #metadata(last-i)#s-lbl
        #if last-para-probes != none { last-para-probes.at(0) }
        #if last-para-hits != none { last-para-hits }
        #if last-para-indent {
          par(first-line-indent: (amount: 1.3em, all: true), spacing: 0.54em)[#head-body]
        } else {
          par(first-line-indent: 0pt, spacing: 0.54em)[#head-body]
        }
        #metadata(0)#m-lbl
        #colbreak()
        #par(first-line-indent: 0pt, spacing: 0.54em)[#tail-body]
        #if last-para-probes != none { last-para-probes.at(1) }
        #metadata(last-i)#e-lbl
      ]
    } else if split-last-word-tail-h != none and last-para-words != none {
      let last-i = items.len() - 1
      [#metadata((kind: "word-split", tail-h: split-last-word-tail-h))#t-lbl]
      columns(2, gutter: gutter)[
        #for i in range(0, last-i) {
          [#metadata(i)#s-lbl]
          pick-item(i, true)
          [#metadata(i)#e-lbl]
        }
        #metadata(last-i)#s-lbl
        #kin-split-justified-para(last-para-words, 1, eff-col-w, first-indent: last-para-indent, hits: last-para-hits, probes: last-para-probes, target-tail-h: split-last-word-tail-h)
        #metadata(last-i)#e-lbl
      ]
    } else {
      if chosen-break != none {
        [#metadata((kind: "break", k: chosen-break))#t-lbl]
      }
      columns(2, gutter: gutter)[
        #for i in range(0, items.len()) {
          if chosen-break != none and i == chosen-break { colbreak() }
          [#metadata(i)#s-lbl]
          pick-item(i, chosen-break == none or i < chosen-break)
          [#metadata(i)#e-lbl]
        }
      ]
    }
  }
}

#let kin-flow-cols(
  n,
  gutter: 0.30in,
  items,
  keep-with-next-flags: none,
  multi-page-body: none,
  flow-id: none,
  float-items: none,
  is-float-flags: none,
  top-margin: 0.96in,
  bottom-margin: 0.90in,
  last-para-sentences: none,
  last-para-words: none,
  col-w: none,
  last-para-indent: false,
  last-para-hits: none,
  last-para-probes: none,
  has-events-below: false,
) = {
  if items.len() == 0 { return }
  if n <= 1 {
    items.join()
    return
  }
  if items.len() > 24 {
    if n == 2 and flow-id != none {
      kin-flow-multipage-2col(
        gutter: gutter,
        items,
        float-items: float-items,
        is-float-flags: is-float-flags,
        keep-with-next-flags: keep-with-next-flags,
        flow-id: flow-id,
        top-margin: top-margin,
        bottom-margin: bottom-margin,
        last-para-sentences: last-para-sentences,
        last-para-words: last-para-words,
        col-w: col-w,
        last-para-indent: last-para-indent,
        last-para-hits: last-para-hits,
        last-para-probes: last-para-probes,
        has-events-below: has-events-below,
      )
    } else {
      let mp = if multi-page-body != none { multi-page-body } else { items.join() }
      columns(n, gutter: gutter)[#mp]
    }
    return
  }
  layout(avail => {
    let body = items.join()
    let col-w = (avail.width - (n - 1) * gutter) / n
    let single-page-limit = avail.height * (n - 0.14)
    let single-h = measure(block(width: col-w)[#body]).height
    if single-h > single-page-limit {
      if n == 2 and flow-id != none {
        kin-flow-multipage-2col(
          gutter: gutter,
          items,
          float-items: float-items,
          is-float-flags: is-float-flags,
          keep-with-next-flags: keep-with-next-flags,
          flow-id: flow-id,
          top-margin: top-margin,
          bottom-margin: bottom-margin,
          last-para-sentences: last-para-sentences,
          last-para-words: last-para-words,
          col-w: col-w,
          last-para-indent: last-para-indent,
          last-para-hits: last-para-hits,
          last-para-probes: last-para-probes,
          has-events-below: has-events-below,
        )
      } else {
        let mp = if multi-page-body != none { multi-page-body } else { body }
        columns(n, gutter: gutter)[#mp]
      }
      return
    }
    let hs = ()
    let total-h = 0pt
    let grid-ok = items.len() >= n
    if grid-ok {
      for it in items {
        let h = measure(block(width: col-w)[#it]).height
        hs.push(h)
        total-h += h
        if total-h > single-page-limit {
          grid-ok = false
          break
        }
      }
    }
    if grid-ok {
      let cols = ()
      let col-hs = ()
      let start = 0
      let rem-h = total-h
      let has-stranded-sticky = false
      for c in range(0, n) {
        let cols-left = n - c
        if cols-left <= 1 or start >= items.len() {
          let slice = if start < items.len() { items.slice(start) } else { () }
          let used = if start < items.len() { hs.slice(start).fold(0pt, (a, b) => a + b) } else { 0pt }
          cols.push(slice)
          col-hs.push(used)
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
          if keep-with-next-flags != none and best-end - 1 < keep-with-next-flags.len() and keep-with-next-flags.at(best-end - 1) {
            has-stranded-sticky = true
          }
          let used = hs.slice(start, best-end).fold(0pt, (a, b) => a + b)
          rem-h = calc.max(0pt, rem-h - used)
          cols.push(items.slice(start, best-end))
          col-hs.push(used)
          start = best-end
        }
      }
      let max-col-h = col-hs.fold(0pt, (a, b) => calc.max(a, b))
      let min-col-h = col-hs.fold(max-col-h, (a, b) => calc.min(a, b))
      let well-balanced = max-col-h <= 64pt or min-col-h >= max-col-h * 0.68
      if not has-stranded-sticky and max-col-h <= avail.height * 0.96 and well-balanced {
        grid(
          columns: (1fr,) * n,
          column-gutter: gutter,
          align: left + top,
          ..cols.map(col-items => [#col-items.join()]),
        )
        return
      }
    }
    // Native Typst balanced columns: splits long paragraphs cleanly across columns while honoring sticky headings
    let lo = calc.max(12pt, single-h / n)
    let hi = calc.min(avail.height * 0.96, single-h + 24pt)
    let best-h = none
    if hi > lo {
      let probe-fit(h) = {
        let m = measure(columns(n, gutter: gutter)[#body], width: avail.width, height: h)
        if m.height < h - 0.01pt {
          return m.height
        }
        let m2 = measure(columns(n, gutter: gutter)[#body], width: avail.width, height: h + 1pt)
        if m2.height < h + 0.9pt {
          return m2.height
        }
        none
      }
      let h-hi = probe-fit(hi)
      if h-hi != none {
        best-h = h-hi
        for _ in range(0, 9) {
          let mid = (lo + hi) / 2
          let h-mid = probe-fit(mid)
          if h-mid != none {
            best-h = h-mid
            hi = mid
          } else {
            lo = mid
          }
        }
      }
    }
    if best-h != none and best-h + 2pt <= avail.height * 0.96 {
      block(width: avail.width, height: best-h + 2pt)[
        #columns(n, gutter: gutter)[#body]
      ]
    } else {
      let mp = if multi-page-body != none { multi-page-body } else { body }
      columns(n, gutter: gutter)[#mp]
    }
  })
}

#let kin-index-cols(n, gutter: 0.26in, bottom-margin: 0.9in, group-id, items, keep-with-next-flags: none, entries-ready: true, wait-for: none) = {
  if items.len() == 0 { return }
  let done-lbl = label("kin-idx-done-" + group-id)
  if n <= 1 or items.len() == 1 {
    if entries-ready {
      [#metadata(true)#done-lbl]
    }
    items.join()
    return
  }
  let pos-lbl = label("kin-idx-pos-" + group-id)
  let rdy-lbl = label("kin-idx-rdy-" + group-id)
  let brk-lbl = label("kin-idx-brk-" + group-id)
  let brk-locs = query(brk-lbl)
  let rdy-locs = query(rdy-lbl)
  let locs = query(pos-lbl)
  let upstream-ready = if wait-for != none { query(wait-for).len() == 1 } else { rdy-locs.len() == 1 }
  let break-indices = ()
  let latch-breaks = false
  let mark-done = false
  if brk-locs.len() == 1 {
    break-indices = brk-locs.first().value
    latch-breaks = true
    mark-done = true
  } else if upstream-ready and locs.len() == items.len() and items.len() >= 2 {
    mark-done = true
    latch-breaks = true
    let last-pg = locs.last().location().page()
    let first-on-last = none
    let col-mins = ()
    let col-maxs = ()
    for c in range(0, n) {
      col-mins.push(none)
      col-maxs.push(none)
    }
    let col-w-est = page.width / n
    for i in range(0, locs.len()) {
      let loc = locs.at(i).location()
      if loc.page() == last-pg {
        if first-on-last == none { first-on-last = i }
        let pos = loc.position()
        let c = calc.min(n - 1, calc.max(0, calc.floor(pos.x / col-w-est)))
        let prev-min = col-mins.at(c)
        let prev-max = col-maxs.at(c)
        if prev-min == none or pos.y < prev-min { col-mins.at(c) = pos.y }
        if prev-max == none or pos.y > prev-max { col-maxs.at(c) = pos.y }
      }
    }
    if first-on-last != none {
      let tail-len = items.len() - first-on-last
      let min-y = none
      for c in range(0, n) {
        let mn = col-mins.at(c)
        if mn != none and (min-y == none or mn < min-y) { min-y = mn }
      }
      let item-cols = ()
      let item-ys = ()
      for k in range(first-on-last, items.len()) {
        let pos = locs.at(k).location().position()
        let c = calc.min(n - 1, calc.max(0, calc.floor(pos.x / col-w-est)))
        item-cols.push(c)
        item-ys.push(pos.y)
      }
      let item-hs = ()
      let total-h = 0pt
      for idx in range(0, tail-len) {
        let c = item-cols.at(idx)
        let y0 = item-ys.at(idx)
        let h = if idx + 1 < tail-len and item-cols.at(idx + 1) == c {
          calc.max(6pt, item-ys.at(idx + 1) - y0)
        } else {
          12pt
        }
        item-hs.push(h)
        total-h += h
      }
      let avail-last-h = if min-y != none {
        calc.max(120pt, page.height - bottom-margin - min-y)
      } else {
        page.height - bottom-margin * 2
      }
      let col2-empty = n >= 2 and col-mins.at(1) == none
      let max-balance-h = avail-last-h * (1.42 + (n - 2) * 0.45)
      if tail-len >= n and (col2-empty or total-h <= max-balance-h) {
        for b in range(1, n) {
          let want-h = total-h * b / n
          let acc-h = 0pt
          let target = first-on-last + calc.ceil(tail-len * b / n)
          for idx in range(0, tail-len) {
            if idx > 0 and acc-h >= want-h {
              target = first-on-last + idx
              break
            }
            acc-h += item-hs.at(idx)
          }
          let base-target = target
          while target > first-on-last and keep-with-next-flags != none and target - 1 < keep-with-next-flags.len() and keep-with-next-flags.at(target - 1) {
            target -= 1
          }
          if target <= first-on-last {
            target = base-target
            while target < items.len() and keep-with-next-flags != none and target - 1 < keep-with-next-flags.len() and keep-with-next-flags.at(target - 1) {
              target += 1
            }
          }
          if target > first-on-last and target < items.len() and (break-indices.len() == 0 or target > break-indices.last()) {
            let h-before = item-hs.slice(0, target - first-on-last).fold(0pt, (a, x) => a + x)
            let h-after = total-h - h-before
            if col2-empty or (h-before <= avail-last-h * 0.92 and h-after <= avail-last-h * 0.92) {
              break-indices.push(target)
            }
          }
        }
      }
    }
  }
  if entries-ready {
    [#metadata(true)#rdy-lbl]
  }
  if mark-done {
    [#metadata(true)#done-lbl]
  }
  if latch-breaks {
    [#metadata(break-indices)#brk-lbl]
  }
  columns(n, gutter: gutter)[
    #for i in range(0, items.len()) {
      if i in break-indices { colbreak() }
      [#metadata(i)#pos-lbl]
      items.at(i)
    }
  ]
}

#let kin-toc-row(lbl-name, title-content, num-prefix: none, meta-note: none, sub-note: none, folio-override: none) = context {
  let matches = if lbl-name != none { query(label(lbl-name)) } else { () }
  if folio-override != none or matches.len() > 0 {
    let loc = if matches.len() > 0 { matches.first().location() } else { none }
    let folio = if folio-override != none {
      folio-override
    } else {
      let pg = counter(page).at(loc).first()
      let fmt = loc.page-numbering()
      if fmt != none { numbering(fmt, pg) } else { str(pg) }
    }
    let folio-col-w = if folio-override != none { auto } else { 24pt }
    let row-grid = grid(
      columns: if num-prefix != none { (22pt, 1fr, folio-col-w) } else { (1fr, folio-col-w) },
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
      box[#text(font: serif-font, size: if folio-override != none { 8.6pt } else { 9.4pt }, weight: "semibold", number-width: "tabular", fill: navy)[#folio]],
    )
    block(above: 0pt, below: if sub-note != none { 6.2pt } else { 4.8pt }, width: 100%)[
      #set par(justify: false, leading: 0.42em, first-line-indent: 0pt)
      #set text(hyphenate: false)
      #if loc != none { link(loc)[#row-grid] } else { row-grid }
      #if sub-note != none {
        pad(left: if num-prefix != none { 27pt } else { 0pt }, top: 1.5pt)[
          #text(size: 8.1pt, style: "italic", fill: muted)[#sub-note]
        ]
      }
    ]
  }
}

#let kin-gazetteer-refs(pl-hits, ps-map, pl-key, fallback-pstarts) = {
  let loc-map = if pl-key != "" { pl-hits.at(pl-key, default: (:)) } else { (:) }
  for lbl in fallback-pstarts {
    let e = ps-map.at(lbl, default: none)
    if e != none {
      let pg-str = str(e.pg)
      if pg-str not in loc-map {
        loc-map.insert(pg-str, e.loc)
      }
    }
  }
  let sorted = loc-map.keys().map(s => int(s)).sorted()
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
    let linked = if target != none { link(target)[#txt] } else { [#txt] }
    if rs != re { box[#linked] } else { linked }
  }).join([, ])
  block(above: 3pt, below: 0pt)[#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.4pt, style: "italic", fill: kicker, hyphenate: false)[#prefix#formatted]]]
}

#let kin-index-entry(
  maps,
  term-content,
  principal-spans,
  principal-gaz,
  hit-kind,
  hit-keys,
  fallback-pstarts,
  living-lbl,
  row-below: 3.4pt,
) = {
  let loc-map = (:)
  let prin-set = (:)

  for sp in principal-spans {
    let pstart = sp.at(0)
    let pend = sp.at(1)
    if pstart != "" {
      let es = maps.ps.at(pstart, default: none)
      if es != none {
        let ee = if pend != "" { maps.pe.at(pend, default: none) } else { none }
        let pg-s = es.pg
        let pg-e = if ee != none { calc.max(pg-s, ee.pg) } else { pg-s }
        for p in range(pg-s, pg-e + 1) {
          let ps = str(p)
          prin-set.insert(ps, true)
          if ps not in loc-map {
            loc-map.insert(ps, es.loc)
          }
        }
      }
    }
  }

  if principal-gaz != "" {
    let eg = maps.gaz.at(principal-gaz, default: none)
    if eg != none {
      let ps = str(eg.pg)
      prin-set.insert(ps, true)
      loc-map.insert(ps, eg.loc)
    }
  }

  let hit-src = if hit-kind == "pl" { maps.pl } else { maps.per }
  for hk in hit-keys {
    let hd = hit-src.at(hk, default: none)
    if hd != none {
      for (ps, loc) in hd.pairs() {
        if ps not in loc-map {
          loc-map.insert(ps, loc)
        }
      }
    }
  }

  for flbl in fallback-pstarts {
    let ef = maps.ps.at(flbl, default: none)
    if ef != none {
      let ps = str(ef.pg)
      if ps not in loc-map {
        loc-map.insert(ps, ef.loc)
      }
    }
  }

  if living-lbl != "" {
    let elv = maps.liv.at(living-lbl, default: none)
    if elv != none {
      let ps = str(elv.pg)
      if ps not in loc-map {
        loc-map.insert(ps, elv.loc)
      }
    }
  }

  let sorted = loc-map.keys().map(s => int(s)).sorted()
  if sorted.len() == 0 { return }

  let ranges = ()
  let s = sorted.first()
  let prev = s
  let cur-prin = str(s) in prin-set
  for i in range(1, sorted.len()) {
    let cur = sorted.at(i)
    let is-p = str(cur) in prin-set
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
    let linked = if target != none { link(target)[#styled] } else { styled }
    if rs != re { box[#linked] } else { linked }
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
    let pm = kin-pmeta-scan(p)
    if pm.auto-blank or pm.blind or pm.drop { return }
    let mode = mode-state.at(here())
    if mode == "blind" { return }
    let active-cont = if pm.opener {
      none
    } else if pm.cont != none {
      pm.cont
    } else {
      cont-banner-state.at(here())
    }
    let clean-reg(v) = v.trim("#", at: start)
    let cur-reg = reg-state.at(here())
    let reg-range = if pm.reg-first != none {
      let r-first = clean-reg(pm.reg-first)
      let r-last = clean-reg(pm.reg-last)
      if r-first == r-last { r-first } else { r-first + " – " + r-last }
    } else if cur-reg != "" and here().page-numbering() == "1" {
      clean-reg(cur-reg)
    } else {
      ""
    }
    if active-cont != none {
      let is-sec-cont = active-cont.at("kind", default: "dossier") == "section"
      let title-size = if is-sec-cont { ${layout.isNarrowPortrait ? '11.5pt' : '13.2pt'} } else { ${layout.isNarrowPortrait ? '12.2pt' : '14.2pt'} }
      let cont-size = if is-sec-cont { ${layout.isNarrowPortrait ? '8.8pt' : '9.8pt'} } else { ${layout.isNarrowPortrait ? '9.2pt' : '10.4pt'} }
      let base-meta = active-cont.at("meta", default: "")
      let meta-txt = if not is-sec-cont and reg-range != "" {
        if base-meta != "" { reg-range + " · " + base-meta } else { reg-range }
      } else {
        base-meta
      }
      let rule-stroke = if is-sec-cont { 0.65pt + rule } else { 0.75pt + navy }
      set par(justify: false, first-line-indent: 0pt, leading: 0.34em)
      set text(font: serif-font, hyphenate: false)
      align(bottom)[
        #if meta-txt != "" {
          grid(
            columns: (1fr, auto),
            column-gutter: 8pt,
            align: (left + bottom, right + bottom),
            text(size: title-size, fill: navy)[#active-cont.title #text(size: cont-size, style: "italic", fill: muted)[(continued)]],
            text(size: ${layout.isNarrowPortrait ? '8.0pt' : '8.8pt'}, style: "italic", fill: muted)[#meta-txt],
          )
        } else {
          align(left)[#text(size: title-size, fill: navy)[#active-cont.title #text(size: cont-size, style: "italic", fill: muted)[(continued)]]]
        }
        #v(3.5pt)
        #line(length: 100%, stroke: rule-stroke)
      ]
      return
    }
    let sec = if pm.sec != none { pm.sec } else { sec-state.at(here()) }
    set par(justify: false, first-line-indent: 0pt, leading: 0.36em)
    set text(font: serif-font, size: 7.4pt, fill: muted, tracking: 0.12em, hyphenate: false)
    align(bottom)[
      #stack(
        dir: ttb,
        spacing: 3.5pt,
        if reg-range != "" {
          if calc.odd(p) {
            grid(
              columns: (1fr, auto),
              column-gutter: 8pt,
              align: (left + bottom, right + bottom),
              text(fill: muted)[#upper(sec)],
              text(weight: "bold", tracking: 0.04em, fill: navy)[#reg-range],
            )
          } else {
            grid(
              columns: (auto, 1fr),
              column-gutter: 8pt,
              align: (left + bottom, right + bottom),
              text(weight: "bold", tracking: 0.04em, fill: navy)[#reg-range],
              text(fill: muted)[${bookTitleMarkup}],
            )
          }
        } else if calc.odd(p) {
          align(right)[#upper(sec)]
        } else {
          align(left)[${bookTitleMarkup}]
        },
        line(length: 100%, stroke: 0.45pt + rule),
      )
    ]
  },
  footer: context {
    let p = here().page()
    let pm = kin-pmeta-scan(p)
    if pm.auto-blank or pm.blind { return }
    let mode = mode-state.at(here())
    if mode == "blind" { return }
    let pg = counter(page).get().first()
    let fmt = here().page-numbering()
    let disp = if fmt != none { numbering(fmt, pg) } else { str(pg) }
    set text(font: serif-font, size: 8.8pt, fill: muted)
    if pm.drop {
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
  costs: (hyphenation: 250%, runt: 200%, widow: 250%, orphan: 200%),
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

function extractFigNumsFromCalloutRun(
  run: Extract<BookIrInlineRun, { readonly kind: 'fig-callout' }>
): readonly number[] {
  if (run.figNums && run.figNums.length > 0) {
    return run.figNums;
  }
  const nums: number[] = [];
  for (const part of run.text.replace(/^\(\s*See\s+Figs?\.\s*|\.?[\s)]*$/gi, '').split(',')) {
    const rangeMatch = /^\s*(\d+)\s*[–—-]\s*(\d+)\s*$/.exec(part);
    if (rangeMatch?.[1] && rangeMatch[2]) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start <= 20) {
        for (let n = start; n <= end; n += 1) {
          nums.push(n);
        }
      }
    } else {
      const single = Number.parseInt(part.trim(), 10);
      if (Number.isFinite(single) && single > 0) {
        nums.push(single);
      }
    }
  }
  return nums;
}

function remapNarrativeBlockFigCallouts(
  block: BookIrNarrativeBlock,
  figNumRemap: ReadonlyMap<number, number>
): BookIrNarrativeBlock {
  if (!block.runs.some((r) => r.kind === 'fig-callout')) {
    return block;
  }
  const nextRuns: BookIrInlineRun[] = [];
  for (const run of block.runs) {
    if (run.kind !== 'fig-callout') {
      nextRuns.push(run);
      continue;
    }
    const origNums = extractFigNumsFromCalloutRun(run);
    const mapped = [
      ...new Set(
        origNums.map((n) => figNumRemap.get(n)).filter((n): n is number => n !== undefined && n > 0)
      ),
    ].sort((a, b) => a - b);
    if (mapped.length === 0) {
      const prev = nextRuns[nextRuns.length - 1];
      if (prev && prev.kind === 'text' && prev.text.endsWith(' ')) {
        const trimmed = prev.text.replace(/[ \t]+$/, '');
        if (trimmed.length > 0) {
          nextRuns[nextRuns.length - 1] = { ...prev, text: trimmed };
        } else {
          nextRuns.pop();
        }
      }
      continue;
    }
    const isCapital = /^\(\s*See\b/.test(run.text);
    const hasPeriod = /\.\s*\)$/.test(run.text);
    const label =
      mapped.length === 1 ? (isCapital ? 'See Fig.' : 'see Fig.') : isCapital ? 'See Figs.' : 'see Figs.';
    nextRuns.push({
      kind: 'fig-callout',
      text: `(${label}\u00A0${mapped.join(', ')}${hasPeriod ? '.' : ''})`,
      figNums: mapped,
    });
  }
  return {
    ...block,
    runs: nextRuns,
  };
}

function renderSingleInlineRunTypst(run: BookIrInlineRun, emittedEndnoteNums?: ReadonlySet<number>): string {
  if (run.kind === 'cite') {
    return formatHyperlinkedCitationsTypst(run.citationIndices, emittedEndnoteNums);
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
  hitAnchors = '',
  emittedEndnoteNums?: ReadonlySet<number>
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
          const sup = `${italicKern}${formatHyperlinkedCitationsTypst(r.citationIndices, emittedEndnoteNums)}`;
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
          const rendered = renderSingleInlineRunTypst(r, emittedEndnoteNums);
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
    renderedRuns.push(renderSingleInlineRunTypst(r, emittedEndnoteNums));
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

function sanitizeNarrativeBlockForPrint(block: BookIrNarrativeBlock): BookIrNarrativeBlock {
  const cleanPlain = sanitizeNarrativeProseJargon(block.plainText).trim();
  const cleanRuns: BookIrInlineRun[] = [];
  for (const run of block.runs) {
    if (run.kind === 'text') {
      const cleaned = sanitizeNarrativeProseJargon(run.text);
      if (cleaned.length > 0) {
        cleanRuns.push({ ...run, text: cleaned });
      }
    } else {
      cleanRuns.push(run);
    }
  }
  return {
    ...block,
    plainText: cleanPlain,
    runs: cleanRuns,
  };
}

function emitNarrativeBlockTypst(
  rawBlock: BookIrNarrativeBlock,
  allowDropCap: boolean,
  indentFirstLine: boolean,
  hitAnchors = '',
  stickyBeforeQuote = false,
  emittedEndnoteNums?: ReadonlySet<number>
): string {
  const block = sanitizeNarrativeBlockForPrint(rawBlock);
  if (block.kind === 'heading') {
    const formatted = formatSubheadMarkupTypst(block.plainText);
    const probe = `#metadata((kind: "subheading", text: "${escapeTypstString(block.plainText.slice(0, 80))}")) <kinloom-layout-probe>`;
    return `#block(sticky: true, above: 10.5pt, below: 3.5pt, width: 100%)[${hitAnchors}${probe}#par(justify: false, first-line-indent: 0pt, leading: 0.36em)[#text(size: 7.5pt, weight: "semibold", tracking: 0.11em, fill: navy, hyphenate: false)[${formatted}]]]`;
  }
  if (block.kind === 'blockquote') {
    const quoteRuns: string[] = [];
    for (const r of block.runs) {
      if (r.kind === 'cite') {
        quoteRuns.push('#h(0.05em)');
      }
      quoteRuns.push(renderSingleInlineRunTypst(r, emittedEndnoteNums));
    }
    const body = `${hitAnchors}${quoteRuns.join('')}`;
    return `#block(above: 7.5pt, below: 7.5pt, inset: (left: 10pt, right: 4pt, y: 2.5pt), stroke: (left: 1.4pt + gold))[#par(first-line-indent: 0pt, leading: 0.48em)[#text(size: 8.9pt, style: "italic", fill: muted)[${body}]]]`;
  }
  const paraMarkup = emitParagraphBlockTypst(
    block,
    allowDropCap,
    indentFirstLine,
    hitAnchors,
    emittedEndnoteNums
  );
  if (stickyBeforeQuote && block.plainText.length <= 230) {
    return `#block(sticky: true, above: 0pt, below: 0.54em, width: 100%)[${paraMarkup}]`;
  }
  return paraMarkup;
}

interface PersonVolumeLocation {
  readonly volumeNumber: number;
  readonly registerNumber?: string | undefined;
}

function buildPersonVolumeLocationMap(
  ir: BookIntermediateRepresentation
): ReadonlyMap<string, PersonVolumeLocation> {
  const byId = new Map<string, PersonVolumeLocation>();
  for (const vol of ir.volumes) {
    for (const ch of vol.chapters) {
      for (const person of ch.people) {
        if (!byId.has(person.id)) {
          byId.set(person.id, {
            volumeNumber: vol.volumeNumber,
            ...(person.registerNumber ? { registerNumber: person.registerNumber } : {}),
          });
        }
      }
    }
  }
  return byId;
}

function formatCrossVolumeRefText(loc: PersonVolumeLocation): string {
  const volRoman = formatVolumeRoman(loc.volumeNumber);
  return loc.registerNumber
    ? `Vol.\u00A0${volRoman},\u00A0${formatDisplayRegisterNumber(loc.registerNumber)}`
    : `Vol.\u00A0${volRoman}`;
}

function emitFrontMatter(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume,
  layout: TrimLayoutConfig,
  options: TypstEmitOptions,
  personLocations: ReadonlyMap<string, PersonVolumeLocation>
): string {
  const lines: string[] = [];
  const markSvg = buildKinloomMarkSvg('#1B2A4A', '#B08D57', 24);
  const editionDisplay = ir.edition === 'public' ? 'Public Archival Edition' : 'Private Family Edition';
  const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4) ?? '2026';
  const compiledDate = ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10);
  const { mainTitle, volumeSubtitle } = resolveVolumeDisplayTitle(ir, volume);

  // p. i (Recto): Half-Title — blind folio, no running head
  lines.push(`#metadata(("blind", none)) <kin-pmeta>`);
  lines.push(`#pad(top: ${layout.isCompactHeight ? '1.35in' : '1.95in'})[`);
  lines.push(`  #align(center)[`);
  lines.push(
    `    #block[#set text(size: ${layout.isNarrowPortrait ? '19pt' : '23.5pt'}, weight: "regular", fill: navy, tracking: 0.03em, hyphenate: false); #par(justify: false, leading: 0.56em)[${splitBalancedCoverTitleLines(
      mainTitle
    )
      .map((ln) => escapeTypst(ln))
      .join('\\ ')}]]`
  );
  if (volumeSubtitle) {
    lines.push(`    #v(${layout.isNarrowPortrait ? '6pt' : '7pt'})`);
    lines.push(
      `    #text(size: ${layout.isNarrowPortrait ? '10.2pt' : '11.8pt'}, style: "italic", tracking: 0.04em, fill: kicker, hyphenate: false)[${escapeTypst(volumeSubtitle)}]`
    );
  }
  lines.push(`    #v(9pt)`);
  lines.push(`    #orn-diamond-rule()`);
  lines.push(`  ]`);
  lines.push(`]`);
  lines.push(`#pagebreak()`);

  // p. ii (Verso): Frontispiece (tight museum mat) or clean blind verso so Title Page lands on Recto p. iii
  lines.push(`#metadata(("blind", none)) <kin-pmeta>`);
  const fp = volume.frontispiece ?? ir.frontispiece;
  const resolvedFpPath = fp && options.resolveMediaPath ? options.resolveMediaPath(fp.file) : null;
  if (fp && resolvedFpPath) {
    const safePath = escapeTypstPathLiteral(resolvedFpPath);
    const trimCapIn = layout.isNarrowPortrait ? 2.65 : layout.isCompactHeight ? 2.75 : 2.82;
    const maxWNum = Math.max(2.15, Math.min(fp.maxWidthIn, trimCapIn));
    const maxW = maxWNum.toFixed(2);
    const maxH = layout.isCompactHeight ? '3.4in' : '4.55in';
    const fpCropExpr = formatCropExprTypst(fp.cropInsets);
    const fpArArg = formatTightArtArArg(fp.file, options.imageDimensionsByFile, 0.8);
    const metaJoin = fp.metaParts
      .map((m) => typographize(stripRawArchivalJargon(m)).replace(/\.+$/, '').trim())
      .filter((m) => m.length > 0)
      .map((m) => escapeTypst(m))
      .join(' · ');
    const fpLocation = fp.linkedPersonId ? personLocations.get(fp.linkedPersonId) : undefined;
    const isLinkedInThisVolume = Boolean(fpLocation && fpLocation.volumeNumber === volume.volumeNumber);
    const personLbl =
      isLinkedInThisVolume && fp.linkedPersonId ? safeLabelId('pstart', fp.linkedPersonId) : null;
    const capTrimmed = typographize(stripRawArchivalJargon(fp.caption)).replace(/\.+$/, '').trim();
    let secondLine = '';
    if (personLbl) {
      if (metaJoin) {
        secondLine = `\\ ${metaJoin}#kin-page-ref("${personLbl}", prefix: "see p.\u00A0", before: [#"\u00A0"#kin-middot#" "], after: [.], fallback: [.], fill: kicker)`;
      } else {
        secondLine = `#kin-page-ref("${personLbl}", prefix: "See p.\u00A0", before: [\\ ], after: [.], fill: kicker)`;
      }
    } else if (fpLocation && fpLocation.volumeNumber !== volume.volumeNumber) {
      const crossRef = escapeTypst(formatCrossVolumeRefText(fpLocation));
      if (metaJoin) {
        secondLine = `\\ ${metaJoin}#"\u00A0"#kin-middot#" "#box[#text(fill: kicker)[see ${crossRef}]].`;
      } else {
        secondLine = `\\ #box[#text(fill: kicker)[See ${crossRef}]].`;
      }
    } else if (metaJoin) {
      secondLine = `\\ ${metaJoin}.`;
    }
    lines.push(
      `#block(width: 100%, height: 100%, inset: (bottom: ${layout.isCompactHeight ? '0.14in' : '0.26in'}))[#align(center + horizon)[`
    );
    lines.push(`  #context {`);
    lines.push(
      `    let fp-mat = box(fill: mat, stroke: 0.5pt + badge-border, inset: 11pt)[#kin-tight-art("${safePath}", ${maxW}in, ${maxH}, frame-inset: 2pt, crop: ${fpCropExpr}${fpArArg})]`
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
  lines.push(`#metadata(("blind", none)) <kin-pmeta>`);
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
    `        #block[#set text(size: ${layout.isNarrowPortrait ? '22pt' : '29.5pt'}, weight: "regular", fill: navy, hyphenate: false); #par(justify: false, leading: 0.56em)[${splitBalancedCoverTitleLines(
      mainTitle
    )
      .map((ln) => escapeTypst(ln))
      .join('\\ ')}]]`
  );
  if (volumeSubtitle) {
    lines.push(`        #v(${layout.isNarrowPortrait ? '7pt' : '9pt'})`);
    lines.push(
      `        #text(size: ${layout.isNarrowPortrait ? '11pt' : '13pt'}, style: "italic", tracking: 0.04em, fill: kicker, hyphenate: false)[${escapeTypst(volumeSubtitle)}]`
    );
  }
  lines.push(`        #v(${volumeSubtitle ? '11pt' : '10pt'})`);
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
  lines.push(`#metadata(("blind", none)) <kin-pmeta>`);
  lines.push(`#metadata((kind: "page-section", section: "copyright")) <kinloom-layout-probe>`);
  lines.push(`#align(left + bottom)[`);
  lines.push(`  #block(width: ${layout.isNarrowPortrait ? '100%' : '82%'}, below: 0.25in)[`);
  lines.push(`    #set par(justify: false, leading: 0.52em, spacing: 0.92em)`);
  lines.push(
    `    #text(size: 9.8pt, weight: "semibold", fill: navy)[${escapeTypst(mainTitle)}]${
      volumeSubtitle
        ? `\\ #text(size: 8.6pt, style: "italic", fill: kicker)[${escapeTypst(volumeSubtitle)}]`
        : ''
    }`
  );
  lines.push(`    #parbreak()`);
  lines.push(
    `    #text(size: 8.4pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(preventWidowWords(ir.subtitle))}]`
  );
  lines.push(`    #v(6pt)`);
  lines.push(`    #line(length: 44pt, stroke: 0.65pt + gold)`);
  lines.push(`    #v(6pt)`);
  lines.push(`    #set text(size: 8.1pt, fill: muted, hyphenate: false)`);
  const copyrightArchiveLine = ir.digitalArchive
    ? `\\ *Online Archive:* #link("${escapeTypstString(ir.digitalArchive.url)}")[#text(fill: navy)[${escapeTypst(ir.digitalArchive.displayUrl)}]]${
        ir.digitalArchive.accessScope === 'private-origin'
          ? ` ${escapeTypst('(sign-in required for private family archive access)')}`
          : ''
      }`
    : '';
  lines.push(
    `    *Archive:* ${escapeTypst(ir.familyName)}\\ *Edition:* ${escapeTypst(stripLivingRedactedSuffix(ir.editionLabel ?? editionDisplay))}\\ *Compiled:* ${escapeTypst(compiledDate)}${copyrightArchiveLine}`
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
    lines.push(`#metadata(("blind", none)) <kin-pmeta>`);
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
  lines.push(`#metadata(("drop", none)) <kin-pmeta>`);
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

  if (volume.quickFinder || ir.preface || hasOverview || pedigreePlates.length > 0) {
    tocLeftCol.push(buildTocGroupHeader('Front Matter', '4pt'));
    if (volume.quickFinder) {
      tocLeftCol.push(`#kin-toc-row("sec-quick-finder", [Modern Family Quick Finder])`);
    }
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
  } else if (!isFinalVolume && volume.totalVolumes > 1 && ir.endnotes.length > 0) {
    const finalVolRoman = formatVolumeRoman(volume.totalVolumes);
    refTarget.push(
      `#kin-toc-row("sec-endnotes-ref", [Source Citations & Provenance Endnotes], meta-note: "Full endnotes in Vol.\u00A0${escapeTypstString(finalVolRoman)}", folio-override: "Vol.\u00A0${escapeTypstString(finalVolRoman)}")`
    );
  }
  const hasLivingLedger =
    isFinalVolume && ir.edition === 'private' && (volume.livingLedger ?? ir.livingLedger ?? []).length > 0;
  if (hasLivingLedger) {
    refTarget.push(`#kin-toc-row("sec-living-connections", [Living Family Connections])`);
  }
  const tocRecipeChapter = isFinalVolume ? (volume.recipeChapter ?? ir.recipeChapter) : undefined;
  if (tocRecipeChapter && tocRecipeChapter.totalRecipes > 0) {
    refTarget.push(`#kin-toc-row("sec-family-kitchen", [${escapeTypst(tocRecipeChapter.title)}])`);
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

  // 2-Page Front-Matter Modern Family Quick Finder (Volume I)
  if (volume.quickFinder) {
    lines.push(emitQuickFinderSpread(volume.quickFinder, volume.volumeNumber, layout));
  }

  // Archival Preface & Methodology (balanced 2-column prose + Inventory & Confidence Tiers)
  if (ir.preface) {
    const pf = ir.preface;
    lines.push(`#pagebreak()`);
    lines.push(`#metadata(("drop", none)) <kin-pmeta>`);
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
    const rawConventions =
      volume.totalVolumes > 1 && ir.endnotes.length > 0
        ? pf.conventionsBody.includes('Numbered endnotes for all volumes')
          ? pf.conventionsBody
          : pf.conventionsBody.replace(
              /linked to numbered back-of-book endnotes\.?/i,
              `with numbered citations. Numbered endnotes for all volumes appear in the Endnotes section at the back of Volume ${formatVolumeRoman(volume.totalVolumes)}.`
            )
        : pf.conventionsBody;
    const convStyled = escapeTypst(preventWidowWords(rawConventions)).replace(/\bc\.\s/g, '#emph[c.] ');
    const proseCols = layout.isNarrowPortrait ? 1 : 2;
    const prefaceItems = [
      `[#block(above: 0pt, below: 0.54em)[${emitParagraphBlockTypst(openParaBlock, true, false)}]]`,
      `[#block(above: 0pt, below: 0.54em)[#par(first-line-indent: (amount: 1.3em, all: true))[${escapeTypst(preventWidowWords(pf.privacyParagraph))}]]]`,
      `[#block(above: 0pt, below: 0.54em)[#par(first-line-indent: (amount: 1.3em, all: true))[*Editorial & Dating Conventions.* ${convStyled}]]]`,
      `[#block(above: 0pt, below: 2pt)[#par(first-line-indent: (amount: 1.3em, all: true))[*Genealogical Proof Standard.* ${escapeTypst(preventWidowWords(pf.gpsBody))}]]]`,
    ];
    lines.push(`#kin-flow-cols(${proseCols}, gutter: 0.34in, (${prefaceItems.join(', ')},))`);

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
          `  [#text(size: 8.3pt, fill: ink)[${escapeTypst(r.category)}]], [#text(font: serif-font, size: 8.5pt, weight: "bold", number-width: "tabular", fill: navy)[${escapeTypst(r.count.toLocaleString('en-US'))}]],`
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
    lines.push(`#metadata(("drop", none)) <kin-pmeta>`);
    lines.push(`#metadata(none) <sec-overview>`);
    lines.push(`#set-sec("Family Overview")`);
    const ovSubtitle =
      volume.totalVolumes > 1 && volume.timelineSvgByTrim?.[layout.preset]
        ? `${volume.yearSpan} · ${volume.personCount.toLocaleString('en-US')} ${volume.personCount === 1 ? 'documented life' : 'documented lives'} in this volume (${ir.stats.includedPeople.toLocaleString('en-US')} across ${pluralize(volume.totalVolumes, 'volume')})`
        : ov.subtitle;
    lines.push(`#section-header([${escapeTypst(ov.heading)}], subtitle-txt: [${escapeTypst(ovSubtitle)}])`);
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
        lines.push(`#metadata(("drop", none)) <kin-pmeta>`);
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
      const currentPlateFolio = plate.chartCodes.map((c) => activeChartFolios[c]).find(Boolean);
      const resolvedSvg = resolvePedigreeSvgTokens(
        plate.svg,
        activeChartFolios,
        options.resolvedPersonPages,
        currentPlateFolio
      );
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

function emitQuickFinderSpread(
  quickFinder: BookIrQuickFinder,
  currentVolumeNumber: number,
  layout: TrimLayoutConfig
): string {
  const out: string[] = [];
  const renderGroupTable = (group: BookIrQuickFinder['groups'][number]): string => {
    const rows = group.entries.map((entry) => {
      const regText = formatDisplayRegisterNumber(entry.registerNumber);
      const volReg = `Vol. ${formatVolumeRoman(entry.volumeNumber)} · ${regText}`;
      const pageCell =
        entry.volumeNumber === currentVolumeNumber && !entry.registerNumber.startsWith('under ')
          ? `kin-person-ref("${safeLabelId('pstart', entry.personId)}")`
          : `text(size: 7.8pt, fill: muted)[—]`;
      const lifeText = entry.lifespan ? ` (${entry.lifespan})` : '';
      return (
        `  [#text(size: 8.4pt, weight: "semibold", fill: ink)[${escapeTypst(entry.displayName)}]` +
        `#text(size: 7.4pt, style: "italic", fill: muted)[${escapeTypst(lifeText)}]], ` +
        `[#text(size: 7.6pt, fill: muted)[${escapeTypst(entry.relationLabel)}]], ` +
        `[#text(font: serif-font, size: 8.0pt, weight: "bold", fill: navy)[${escapeTypst(volReg)}]], ` +
        `[#${pageCell}],`
      );
    });

    const rowInsetY = layout.isCompactHeight ? '2.6pt' : '3.2pt';
    const qfCols = layout.isNarrowPortrait
      ? '(1.45fr, 1.0fr, 1.06in, 0.40in)'
      : '(1.5fr, 1.05fr, 1.22in, 0.48in)';
    const formatAtomicQfPair = (pairRows: readonly string[]): string =>
      [
        `  table.cell(colspan: 4, inset: 0pt, stroke: none)[#box(width: 100%)[`,
        `    #grid(`,
        `      columns: ${qfCols},`,
        `      inset: (x: 3pt, y: ${rowInsetY}),`,
        `      align: (left + horizon, left + horizon, right + horizon, right + horizon),`,
        `      stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`,
        ...pairRows.map((r) => `    ${r}`),
        `    )`,
        `  ]],`,
      ].join('\n');

    const bodyRows =
      rows.length >= 4
        ? [formatAtomicQfPair(rows.slice(0, 2)), ...rows.slice(2, -2), formatAtomicQfPair(rows.slice(-2))]
        : rows;

    return [
      `#block(sticky: true, above: 6pt, below: 2pt, width: 100%)[#rail-label("${escapeTypstString(group.heading)}", above: 0pt, below: 0pt)]`,
      `#table(`,
      `  columns: ${qfCols},`,
      `  inset: (x: 3pt, y: ${rowInsetY}),`,
      `  align: (left + horizon, left + horizon, right + horizon, right + horizon),`,
      `  stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`,
      `  table.header(`,
      `    repeat: true,`,
      `    text(size: 6.4pt, tracking: 0.12em, fill: muted)[RELATIVE],`,
      `    text(size: 6.4pt, tracking: 0.12em, fill: muted)[RELATION],`,
      `    text(size: 6.4pt, tracking: 0.12em, fill: muted)[VOL. & REGISTER],`,
      `    text(size: 6.4pt, tracking: 0.12em, fill: muted)[FOLIO],`,
      `  ),`,
      ...bodyRows,
      `)`,
    ].join('\n');
  };

  // Continuous 2-page flow (Recto -> Verso) with no artificial hard break after Parents/Focal Couple
  out.push(`#recto-break()`);
  out.push(`#metadata(("drop", none)) <kin-pmeta>`);
  out.push(`#metadata(none) <sec-quick-finder>`);
  out.push(
    `#metadata((kind: "page-section", section: "quick-finder", id: "sec-quick-finder")) <kinloom-layout-probe>`
  );
  out.push(`#set-sec("Modern Family Quick Finder")`);
  out.push(`#cont-banner-state.update((kind: "section", title: "Modern Family Quick Finder", meta: ""))`);
  out.push(
    `#section-header([${escapeTypst(quickFinder.heading)}], subtitle-txt: [${escapeTypst(quickFinder.subtitle)}], outlined: true)`
  );
  out.push(
    `#par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.5pt, fill: ink)[Use this directory to jump straight to immediate family members across the set. Every entry carries a permanent #strong[Volume + Register Number] that remains frozen across future continuation volumes.]]`
  );
  out.push(`#v(3pt)`);
  for (const grp of quickFinder.groups) {
    out.push(renderGroupTable(grp));
  }
  out.push(`#v(8pt)`);
  out.push(`#box(width: 100%, fill: mat, stroke: (left: 1.8pt + gold), inset: (x: 10pt, y: 7pt))[`);
  out.push(
    `  #text(size: 7.2pt, weight: "semibold", tracking: 0.14em, fill: kicker)[HOW TO READ NGSQ REGISTER NUMBERS]`
  );
  out.push(`  #v(4pt)`);
  out.push(`  #grid(columns: (auto, 1fr), column-gutter: 10pt, row-gutter: 3.5pt, align: left + top,`);
  out.push(
    `    text(size: 7.9pt, weight: "bold", fill: navy)[${escapeTypst('1, 2, 3')}], text(size: 7.9pt, fill: ink)[Sequential descendant register numbers advancing generation by generation.],`
  );
  out.push(
    `    text(size: 7.9pt, weight: "bold", fill: navy)[${escapeTypst('1a, 5a')}], text(size: 7.9pt, fill: ink)[Spouse or partner placed immediately adjacent to their married partner.],`
  );
  out.push(
    `    text(size: 7.9pt, weight: "bold", fill: navy)[${escapeTypst('A-1, B-1')}], text(size: 7.9pt, fill: ink)[Converging ancestral branch tracks running oldest to youngest toward the focal couple.],`
  );
  out.push(
    `    text(size: 7.9pt, weight: "bold", fill: navy)[${escapeTypst('45.1 / A1')}], text(size: 7.9pt, fill: ink)[Added sibling addendum (.1) or newly documented pre-progenitor generation (A, B, C).],`
  );
  out.push(
    `    text(size: 7.9pt, weight: "bold", fill: navy)[${escapeTypst('U-1')}], text(size: 7.9pt, fill: ink)[Unplaced records appendix awaiting documentary linkage to a numbered branch.],`
  );
  out.push(`  )`);
  out.push(`]`);
  out.push(`#cont-banner-state.update(none)`);
  out.push(
    `#metadata((kind: "page-section", section: "quick-finder-end", id: "sec-quick-finder-end")) <kinloom-layout-probe>`
  );

  return out.join('\n');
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
  variant: 'rail' | 'main' | 'continuation' | 'full-width',
  layout: TrimLayoutConfig,
  floatInColumn = false,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>,
  emittedEndnoteNums?: ReadonlySet<number>
): string {
  const wrapFloat = (cardMarkup: string): string =>
    floatInColumn
      ? `#place(auto, float: true, clearance: 9pt)[#metadata(true)<kin-cflt>${cardMarkup}]`
      : cardMarkup;
  const safePath = escapeTypstPathLiteral(resolvedPath);
  const notesMarkup = formatExhibitNotesTypst(ex.footnoteNums, emittedEndnoteNums);
  const cropExpr = formatCropExprTypst(ex.cropInsets, ex.needsNegativeCrop ? 0.055 : 0.0);
  const exArArg = formatTightArtArArg(ex.file, imageDimensionsByFile, ex.aspectRatio);
  const safeCaption = typographize(stripRawArchivalJargon(ex.caption));
  const safeProvenance = ex.provenanceLine ? typographize(stripRawArchivalJargon(ex.provenanceLine)) : '';

  const exProbe = `#metadata((kind: "exhibit", figNum: ${ex.figNum}, variant: "${variant}")) <kinloom-layout-probe>`;
  if (variant === 'rail') {
    const maxH = layout.isCompactHeight ? '1.30in' : '1.68in';
    return `#block(above: 7pt, below: 4pt, width: 100%)[
  ${exProbe}
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 6pt, width: 100%)[
    #align(center)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 1.5pt, crop: ${cropExpr}${exArArg})]
    #v(4pt)
    #line(length: 100%, stroke: 0.4pt + rule)
    #v(3pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[
      #text(font: serif-font, size: 6.6pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
      ${safeProvenance ? `\\ #text(font: mono-font, size: 6.1pt, fill: muted, hyphenate: false)[${escapeTypst(safeProvenance)}]` : ''}
    ]
    #v(2pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
      #text(size: 7.3pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(safeCaption)}]
    ]
  ]
]`;
  }

  // Full-width horizontal side-by-side museum card for single trailing exhibits above Chronological Life Events
  if (variant === 'full-width' && !layout.isNarrowPortrait) {
    const isLandscapeArt = ex.aspectRatio > 1.08;
    const imgW = layout.isCompactHeight
      ? isLandscapeArt
        ? '2.55in'
        : '1.68in'
      : isLandscapeArt
        ? '2.95in'
        : '1.92in';
    const imgH = layout.isCompactHeight
      ? isLandscapeArt
        ? '1.62in'
        : '1.78in'
      : isLandscapeArt
        ? '2.05in'
        : '2.18in';
    const vAlign = ex.aspectRatio < 0.75 ? 'top' : 'horizon';
    return `#block(above: 8pt, below: 8pt, width: 100%)[
  ${exProbe}
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 8pt, width: 100%)[#align(left)[
    #grid(
      columns: (auto, 1fr),
      column-gutter: 12pt,
      align: (center + ${vAlign}, left + ${vAlign}),
      kin-tight-art("${safePath}", ${imgW}, ${imgH}, frame-inset: 2pt, crop: ${cropExpr}${exArArg}),
      [
        #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
          #text(font: serif-font, size: 7.2pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
          ${safeProvenance ? `\\ #text(font: mono-font, size: 6.6pt, fill: muted, hyphenate: false)[${escapeTypst(safeProvenance)}]` : ''}
        ]
        #v(4pt)
        #line(length: 100%, stroke: 0.4pt + rule)
        #v(4pt)
        #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[
          #text(size: 8.0pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(safeCaption)}]
        ]
      ],
    )
  ]]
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
    return wrapFloat(`#block(above: 6pt, below: 6pt, width: 100%)[
  ${exProbe}
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 7pt, width: 100%)[#align(left)[
    #grid(
      columns: (auto, 1fr),
      column-gutter: 10pt,
      align: (center + ${vAlign}, left + ${vAlign}),
      kin-tight-art("${safePath}", ${imgW}, ${imgH}, frame-inset: 2pt, crop: ${cropExpr}${exArArg}),
      [
        #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
          #text(font: serif-font, size: 7.0pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
          ${safeProvenance ? `\\ #text(font: mono-font, size: 6.5pt, fill: muted, hyphenate: false)[${escapeTypst(safeProvenance)}]` : ''}
        ]
        #v(3.5pt)
        #line(length: 100%, stroke: 0.4pt + rule)
        #v(3.5pt)
        #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[
          #text(size: 7.8pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(safeCaption)}]
        ]
      ],
    )
  ]]
]`);
  }

  const maxH = layout.isCompactHeight ? '1.46in' : variant === 'continuation' ? '1.92in' : '1.88in';
  return wrapFloat(`#block(above: 6pt, below: 6pt, width: 100%)[
  ${exProbe}
  #box(fill: mat, stroke: 0.5pt + badge-border, inset: 7pt, width: 100%)[#align(left)[
    #align(center)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr}${exArArg})]
    #v(4.5pt)
    #line(length: 100%, stroke: 0.4pt + rule)
    #v(3pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[
      #text(font: serif-font, size: 7.0pt, weight: "bold", tracking: 0.08em, fill: navy)[FIG.\u00A0${ex.figNum}${notesMarkup}]
      ${safeProvenance ? `\\ #text(font: mono-font, size: 6.4pt, fill: muted, hyphenate: false)[${escapeTypst(safeProvenance)}]` : ''}
    ]
    #v(2.5pt)
    #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[
      #text(size: 7.8pt, style: "italic", fill: ink, hyphenate: false)[${escapeTypst(safeCaption)}]
    ]
  ]]
]`);
}

function emitEventsTableTypst(
  events: readonly BookIrEventItem[],
  headingLabel: string,
  layout: TrimLayoutConfig,
  selfPersonId: string,
  hitRegistry: HitAnchorRegistry,
  isContinuationFullWidth = false,
  hitScopeKey?: string
): string {
  if (events.length === 0) {
    return '';
  }
  const dateColW = layout.isNarrowPortrait ? (isContinuationFullWidth ? '1.04in' : '0.74in') : '1.06in';
  const pillColW = layout.isNarrowPortrait ? '41pt' : '48pt';
  const keepTableIntact = events.length <= 4;
  let rowCounter = 0;
  const formatEventRowCells = (ev: BookIrEventItem): string => {
    const rowScope = hitScopeKey ?? `ev:${selfPersonId}:${rowCounter}`;
    rowCounter += 1;
    const titleTxt = ev.titleLabel ?? (ev.description ? `${ev.kind}: ${ev.description}` : ev.kind);
    const placeSuffix = ev.placeLabel
      ? `\u2060\u2009\u2060—\u2009#emph[${escapeTypst(ev.placeLabel)}]#h(0.05em)`
      : !ev.titleLabel && ev.placeName
        ? `\u2060\u2009\u2060—\u2009#emph[${escapeTypst(ev.placeName)}]#h(0.05em)`
        : '';
    const citeSup = formatHyperlinkedCitationsTypst(ev.citationIndices, hitRegistry.emittedEndnoteNums);
    const tier = ev.confidenceTier ?? 'confirmed';
    const tierLbl = ev.confidenceLabel ?? 'Confirmed';
    const rowHits =
      hitRegistry.emitPlaceHits(ev.placeIds, selfPersonId, rowScope) +
      hitRegistry.emitPersonMentionHits(ev.participantPersonIds, selfPersonId, rowScope);
    return (
      `[${rowHits}#par(justify: false, leading: 0.38em)[#text(font: mono-font, size: 7.2pt, weight: "bold", fill: navy, hyphenate: false)[${escapeTypst(ev.dateLabel)}]]],` +
      ` [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 8.2pt, fill: ink, hyphenate: false)[${escapeTypst(titleTxt)}${placeSuffix}${citeSup}]]],` +
      ` [#conf-pill("${tier}", "${escapeTypstString(tierLbl)}")],`
    );
  };
  const formatAtomicRowPair = (pair: readonly BookIrEventItem[]): string =>
    [
      `    table.cell(colspan: 3, inset: 0pt, stroke: none)[#box(width: 100%)[`,
      `      #grid(`,
      `        columns: (${dateColW}, 1fr, ${pillColW}),`,
      `        column-gutter: 6pt,`,
      `        inset: (x: 0pt, y: 3.3pt),`,
      `        align: (left + top, left + top, right + top),`,
      `        stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`,
      ...pair.map((ev) => `        ${formatEventRowCells(ev)}`),
      `      )`,
      `    ]],`,
    ].join('\n');

  const isCompactContEvents = isContinuationFullWidth && events.length <= 4;
  const rowInsetY = isCompactContEvents ? '2.6pt' : '3.3pt';
  const rows: string[] = [];
  rows.push(
    `#block(above: ${isCompactContEvents ? '7pt' : isContinuationFullWidth ? '10pt' : '8pt'}, below: 4pt, width: 100%)[${keepTableIntact ? '#box(width: 100%)[' : ''}`
  );
  if (!isContinuationFullWidth) {
    rows.push(`  #rail-label("${escapeTypstString(headingLabel)}")`);
  }
  rows.push(`  #table(`);
  rows.push(`    columns: (${dateColW}, 1fr, ${pillColW}),`);
  rows.push(`    column-gutter: 6pt,`);
  rows.push(`    inset: (x: 0pt, y: ${rowInsetY}),`);
  rows.push(`    align: (left + top, left + top, right + top),`);
  rows.push(`    stroke: (_, y) => (top: none, bottom: 0.4pt + rule-soft),`);
  if (isContinuationFullWidth) {
    rows.push(
      `    table.header(repeat: true, table.cell(colspan: 3, inset: (x: 0pt, top: 0pt, bottom: 4pt), stroke: (bottom: 0.45pt + rule))[#text(font: serif-font, size: 7.0pt, tracking: 0.14em, fill: kicker)[#upper("${escapeTypstString(headingLabel)}")]],),`
    );
  }
  if (!keepTableIntact && isContinuationFullWidth && events.length >= 5) {
    // Keep the opening 2 rows and closing 2 rows atomic so a multi-page split never strands 1 orphan or widow row
    rows.push(formatAtomicRowPair(events.slice(0, 2)));
    for (const ev of events.slice(2, -2)) {
      rows.push(`    ${formatEventRowCells(ev)}`);
    }
    rows.push(formatAtomicRowPair(events.slice(-2)));
  } else {
    for (const ev of events) {
      rows.push(`    ${formatEventRowCells(ev)}`);
    }
  }
  rows.push(`  )`);
  rows.push(`${keepTableIntact ? ']' : ''}]`);
  return rows.join('\n');
}

function emitStubSegmentsTypst(
  segments: readonly BookIrStubSegment[],
  selfPersonId: string,
  hitRegistry: HitAnchorRegistry,
  hitScopeKey?: string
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
        const hit = hitRegistry.emitPersonMentionHits([seg.personRefId], selfPersonId, hitScopeKey);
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
  anchorLabel?: string,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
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
    lines.push(
      `#metadata((kind: "page-section", section: "plates", id: "${escapeTypstString(anchorLabel ?? sectionTitle)}")) <kinloom-layout-probe>`
    );
    if (isFirst) {
      lines.push(`#metadata(("drop", none)) <kin-pmeta>`);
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
      const plateArArg = formatTightArtArArg(card.file, imageDimensionsByFile, 1.33);
      const maxH = resolvePlateH(card, layout.isCompactHeight ? 3.3 : 4.4);
      lines.push(`#v(8pt)`);
      lines.push(
        `#grid(columns: ${layout.isNarrowPortrait ? '(1fr)' : '(1.42fr, 1fr)'}, column-gutter: 18pt, row-gutter: 10pt, align: (center + horizon, left + horizon),`
      );
      lines.push(
        `  box(fill: mat, stroke: 0.5pt + badge-border, inset: 11pt)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr}${plateArArg})],`
      );
      const plateScope = `plate:${card.plateNumber}`;
      const cardHits =
        hitRegistry.emitPlaceHits(card.mentionedPlaceIds, undefined, plateScope) +
        hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '', plateScope);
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
        const plateArArg = formatTightArtArArg(card.file, imageDimensionsByFile, 1.33);
        const maxH = resolvePlateH(card, 2.85);
        if (pIdx > 0) lines.push(`#v(14pt)`);
        lines.push(
          `#grid(columns: (1.42fr, 1fr), column-gutter: 16pt, align: (center + horizon, left + horizon),`
        );
        lines.push(
          `  box(fill: mat, stroke: 0.5pt + badge-border, inset: 10pt)[#kin-tight-art("${safePath}", 100%, ${maxH}, frame-inset: 2pt, crop: ${cropExpr}${plateArArg})],`
        );
        const plateScope = `plate:${card.plateNumber}`;
        const cardHits =
          hitRegistry.emitPlaceHits(card.mentionedPlaceIds, undefined, plateScope) +
          hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '', plateScope);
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
        const plateArArg = formatTightArtArArg(card.file, imageDimensionsByFile, 1.33);
        const imgH = resolvePlateH(card, baseImgH);
        lines.push(`  [`);
        lines.push(
          `    #align(center)[#box(fill: mat, stroke: 0.5pt + badge-border, inset: 9pt)[#kin-tight-art("${safePath}", 100%, ${imgH}, frame-inset: 2pt, crop: ${cropExpr}${plateArArg})]]`
        );
        const plateScope = `plate:${card.plateNumber}`;
        const cardHits =
          hitRegistry.emitPlaceHits(card.mentionedPlaceIds, undefined, plateScope) +
          hitRegistry.emitPersonMentionHits(card.mentionedPersonIds, '', plateScope);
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

function countNarrativeBlockEffectiveChars(blk: BookIrNarrativeBlock): number {
  let chars = blk.plainText.length;
  for (const r of blk.runs) {
    if (r.kind === 'cite') {
      chars += 3.5 + r.citationIndices.length * 2.2;
    }
  }
  return chars;
}

function estimateNarrativeBlockPt(
  blk: BookIrNarrativeBlock,
  colWidthPt: number,
  charsPerLine: number,
  lineHeightPt: number,
  isDropCap = false
): number {
  if (blk.kind === 'heading') {
    const headCharsPerLine = Math.max(18, Math.floor(colWidthPt / 5.0));
    const lines = Math.max(1, Math.ceil(blk.plainText.length / headCharsPerLine));
    return 14 + lines * 9.8;
  }
  const effChars = countNarrativeBlockEffectiveChars(blk);
  if (blk.kind === 'blockquote') {
    const quoteCharsPerLine = Math.max(20, Math.floor((colWidthPt - 14) / 3.65));
    const lines = Math.max(1, Math.ceil((effChars * 1.03) / quoteCharsPerLine));
    return lines * (lineHeightPt * 0.88) + 15;
  }
  const dropCapChars = isDropCap && blk.dropCap ? 10 : 0;
  const lines = Math.max(1, Math.ceil(((effChars + dropCapChars) * 1.02) / charsPerLine));
  return lines * lineHeightPt + 1.5;
}

const NON_SENTENCE_UPPER_INITIAL_RE = /(?:^|[\s([{"“‘'—–-])[A-Z]\.["”’)\]]*$/;
const NON_SENTENCE_ABBREV_RE =
  /(?:^|[\s([{"“‘'—–-])(?:(?:[A-Za-z]\.){2,}|(?:Mr|Mrs|Ms|Dr|Rev|Hon|Jr|Sr|St|Mt|Ft|Wm|Thos|Chas|Geo|Jas|Jno|Robt|Edw|Benj|c|ca|b|d|m|p|pp|Vol|Vols|No|Nos|Fig|Figs|Co|Twp|Dist|Dept|Sec|Ch|Art|Ed|Lib|Fol|Fols|Capt|Col|Lt|Sgt|Cpl|Pfc|Pvt|Maj|Gen|Brig|Prof|Pres|Gov|Sen|Rep|Jan|Feb|Mar|Apr|Aug|Sept|Sep|Oct|Nov|Dec|vs|etc|approx|fl|cf|ibid|al)\.)["”’)\]]*$/i;

function endsWithNonSentenceAbbreviation(prefix: string): boolean {
  const trimmed = prefix.trimEnd();
  if (!trimmed.includes('.')) {
    return false;
  }
  return NON_SENTENCE_UPPER_INITIAL_RE.test(trimmed) || NON_SENTENCE_ABBREV_RE.test(trimmed);
}

/**
 * Splits an oversized opening paragraph block cleanly at a sentence boundary (or word boundary
 * fallback) while preserving every inline run and citation without loss or duplication.
 */
export function splitParagraphBlockForBudget(
  blk: BookIrNarrativeBlock,
  maxChars: number
): readonly [BookIrNarrativeBlock, BookIrNarrativeBlock] | null {
  if (blk.kind !== 'paragraph' || maxChars < 120) {
    return null;
  }
  const totalEff = countNarrativeBlockEffectiveChars(blk);
  if (totalEff <= maxChars || blk.runs.length === 0) {
    return null;
  }

  const minChars = Math.max(80, Math.floor(maxChars * 0.35));
  let bestSentence: { runIdx: number; offset: number } | null = null;
  let bestWord: { runIdx: number; offset: number } | null = null;
  let acc = 0;

  for (let ri = 0; ri < blk.runs.length; ri += 1) {
    const run = blk.runs[ri];
    if (!run) continue;
    if (run.kind === 'cite') {
      acc += 3.5 + run.citationIndices.length * 2.2;
      continue;
    }
    const txt = run.text;
    if (run.kind === 'text') {
      for (let ci = 0; ci < txt.length; ci += 1) {
        const pos = acc + ci + 1;
        if (pos > maxChars) break;
        if (pos < minChars) continue;
        const ch = txt[ci];
        if (ch === ' ' && ci > 0 && ci < txt.length - 1) {
          const prefix = txt.slice(0, ci);
          if (endsWithNonSentenceAbbreviation(prefix)) {
            continue;
          }
          bestWord = { runIdx: ri, offset: ci };
          const prevSlice = txt.slice(Math.max(0, ci - 3), ci);
          if (/[.!?]["”’)\]]*$/.test(prevSlice)) {
            bestSentence = { runIdx: ri, offset: ci };
          }
        }
      }
      // Also allow splitting right after a sentence-ending run followed by a cite run + space
      const endPos = acc + txt.length;
      const trimmedEnd = txt.trimEnd();
      if (
        endPos >= minChars &&
        endPos <= maxChars &&
        /[.!?]["”’)\]]*$/.test(trimmedEnd) &&
        !endsWithNonSentenceAbbreviation(trimmedEnd)
      ) {
        const nextRun = blk.runs[ri + 1];
        if (nextRun?.kind === 'cite') {
          bestSentence = { runIdx: ri + 1, offset: -1 };
        }
      }
    }
    acc += txt.length;
    if (acc > maxChars) break;
  }

  const chosen = bestSentence ?? bestWord;
  if (!chosen) return null;

  const headRuns: BookIrInlineRun[] = [];
  const tailRuns: BookIrInlineRun[] = [];

  for (let ri = 0; ri < blk.runs.length; ri += 1) {
    const run = blk.runs[ri];
    if (!run) continue;
    if (ri < chosen.runIdx) {
      headRuns.push(run);
    } else if (ri > chosen.runIdx) {
      tailRuns.push(run);
    } else if (chosen.offset < 0) {
      headRuns.push(run);
    } else if (run.kind === 'text') {
      const leftTxt = run.text.slice(0, chosen.offset).trimEnd();
      const rightTxt = run.text.slice(chosen.offset).trimStart();
      if (leftTxt.length > 0) {
        headRuns.push({ ...run, text: leftTxt });
      }
      if (rightTxt.length > 0) {
        tailRuns.push({ ...run, text: rightTxt });
      }
    } else {
      headRuns.push(run);
    }
  }

  // Keep any immediately leading cite run glued to headRuns instead of starting tailRuns with a bare citation
  while (tailRuns[0]?.kind === 'cite') {
    const moved = tailRuns.shift();
    if (moved) headRuns.push(moved);
  }
  if (tailRuns[0]?.kind === 'text') {
    const trimmed = tailRuns[0].text.trimStart();
    if (trimmed.length === 0) {
      tailRuns.shift();
    } else {
      tailRuns[0] = { ...tailRuns[0], text: trimmed };
    }
  }

  const runsToPlain = (runs: readonly BookIrInlineRun[]): string =>
    runs
      .map((r) => (r.kind === 'cite' ? '' : r.text))
      .join('')
      .trim();

  const headPlain = runsToPlain(headRuns);
  const tailPlain = runsToPlain(tailRuns);
  if (headPlain.length < 40 || tailPlain.length < 40) {
    return null;
  }

  return [
    {
      ...blk,
      plainText: headPlain,
      runs: headRuns,
    },
    {
      ...blk,
      plainText: tailPlain,
      runs: tailRuns,
      dropCap: false,
      mentionedPlaceIds: undefined,
      mentionedPersonIds: undefined,
    },
  ];
}

/**
 * Splits a continuation paragraph at the sentence boundary closest to `targetFraction`
 * (strictly preferring sentence breaks; never splits mid-sentence) so a spilled final-page
 * paragraph tail can flow cleanly across Column 1 and Column 2 without losing or duplicating text.
 */
function splitParagraphBlockAtSentenceFraction(
  blk: BookIrNarrativeBlock,
  targetFraction: number
): readonly [BookIrNarrativeBlock, BookIrNarrativeBlock] | null {
  if (blk.kind !== 'paragraph' || blk.runs.length === 0) return null;
  const totalEff = countNarrativeBlockEffectiveChars(blk);
  if (totalEff < 160) return null;
  const clampedFrac = Math.min(0.96, Math.max(0.15, targetFraction));
  // targetFraction = (hPrev + 0.5 * col1H) / (hPrev + col1H) => spill starts at 2 * targetFraction - 1.
  // Never split before spillStartFrac so #colbreak() never fires on the prior page.
  const spillStartFrac = Math.max(0.12, 2 * clampedFrac - 1);
  const spillSpan = Math.max(0.04, 1 - spillStartFrac);
  const targetChars = totalEff * clampedFrac;
  const minFrac = Math.min(clampedFrac - 0.04, spillStartFrac + spillSpan * 0.34);
  const maxFrac = Math.max(clampedFrac + 0.04, spillStartFrac + spillSpan * 0.66);
  const minChars = Math.max(60, totalEff * Math.min(0.95, Math.max(0.12, minFrac)));
  const maxChars = Math.min(totalEff - 45, totalEff * Math.min(0.98, maxFrac));
  if (maxChars <= minChars) return null;

  let bestSentence: { runIdx: number; offset: number; dist: number } | null = null;
  let acc = 0;

  for (let ri = 0; ri < blk.runs.length; ri += 1) {
    const run = blk.runs[ri];
    if (!run) continue;
    if (run.kind === 'cite') {
      acc += 3.5 + run.citationIndices.length * 2.2;
      continue;
    }
    const txt = run.text;
    if (run.kind === 'text') {
      for (let ci = 0; ci < txt.length; ci += 1) {
        const pos = acc + ci + 1;
        if (pos > maxChars) break;
        if (pos < minChars) continue;
        if (txt[ci] === ' ' && ci > 0 && ci < txt.length - 1) {
          const prefix = txt.slice(0, ci);
          if (endsWithNonSentenceAbbreviation(prefix)) continue;
          if (/[.!?](?:\[\d[\d,\s–-]*\]|["”’)\]])*$/.test(prefix)) {
            const dist = Math.abs(pos - targetChars);
            if (!bestSentence || dist < bestSentence.dist) {
              bestSentence = { runIdx: ri, offset: ci, dist };
            }
          }
        }
      }
      const endPos = acc + txt.length;
      const trimmedEnd = txt.trimEnd();
      if (
        endPos >= minChars &&
        endPos <= maxChars &&
        /[.!?]["”’)\]]*$/.test(trimmedEnd) &&
        !endsWithNonSentenceAbbreviation(trimmedEnd)
      ) {
        const nextRun = blk.runs[ri + 1];
        if (nextRun?.kind === 'cite') {
          const dist = Math.abs(endPos - targetChars);
          if (!bestSentence || dist < bestSentence.dist) {
            bestSentence = { runIdx: ri + 1, offset: -1, dist };
          }
        }
      }
    }
    acc += txt.length;
    if (acc > maxChars) break;
  }

  if (!bestSentence) return null;

  const headRuns: BookIrInlineRun[] = [];
  const tailRuns: BookIrInlineRun[] = [];
  for (let ri = 0; ri < blk.runs.length; ri += 1) {
    const run = blk.runs[ri];
    if (!run) continue;
    if (ri < bestSentence.runIdx) {
      headRuns.push(run);
    } else if (ri > bestSentence.runIdx) {
      tailRuns.push(run);
    } else if (bestSentence.offset < 0) {
      headRuns.push(run);
    } else if (run.kind === 'text') {
      const leftTxt = run.text.slice(0, bestSentence.offset).trimEnd();
      const rightTxt = run.text.slice(bestSentence.offset).trimStart();
      if (leftTxt.length > 0) headRuns.push({ ...run, text: leftTxt });
      if (rightTxt.length > 0) tailRuns.push({ ...run, text: rightTxt });
    } else {
      headRuns.push(run);
    }
  }
  while (tailRuns[0]?.kind === 'cite') {
    const moved = tailRuns.shift();
    if (moved) headRuns.push(moved);
  }
  if (tailRuns[0]?.kind === 'text') {
    const trimmed = tailRuns[0].text.trimStart();
    if (trimmed.length === 0) tailRuns.shift();
    else tailRuns[0] = { ...tailRuns[0], text: trimmed };
  }
  const runsToPlain = (runs: readonly BookIrInlineRun[]): string =>
    runs
      .map((r) => (r.kind === 'cite' ? '' : r.text))
      .join('')
      .trim();
  const headPlain = runsToPlain(headRuns);
  const tailPlain = runsToPlain(tailRuns);
  if (headPlain.length < 40 || tailPlain.length < 40) return null;
  return [
    { ...blk, plainText: headPlain, runs: headRuns },
    {
      ...blk,
      plainText: tailPlain,
      runs: tailRuns,
      dropCap: false,
      mentionedPlaceIds: undefined,
      mentionedPersonIds: undefined,
    },
  ];
}

/**
 * Splits a sanitized paragraph block into sentence-level Typst markup segments with character
 * weights so multi-page 2-column continuation tails that spill a single paragraph onto a final
 * page above Chronological Life Events can split cleanly at a sentence boundary in single-pass Typst.
 */
function splitParagraphBlockIntoTypstSentences(
  rawBlock: BookIrNarrativeBlock,
  emittedEndnoteNums?: ReadonlySet<number>
): readonly { readonly markup: string; readonly chars: number }[] | null {
  const block = sanitizeNarrativeBlockForPrint(rawBlock);
  if (block.kind !== 'paragraph' || block.runs.length === 0) return null;
  const sentences: Array<{ runs: BookIrInlineRun[] }> = [{ runs: [] }];

  for (let ri = 0; ri < block.runs.length; ri += 1) {
    const run = block.runs[ri];
    if (!run) continue;
    if (run.kind === 'cite') {
      const cur = sentences[sentences.length - 1];
      if (cur) cur.runs.push(run);
      const nextRun = block.runs[ri + 1];
      if (nextRun?.kind !== 'cite') {
        let prevTextIdx = ri - 1;
        while (prevTextIdx >= 0 && block.runs[prevTextIdx]?.kind === 'cite') {
          prevTextIdx -= 1;
        }
        const prevRun = prevTextIdx >= 0 ? block.runs[prevTextIdx] : undefined;
        if (
          prevRun?.kind === 'text' &&
          /[.!?]["”’)\]]*$/.test(prevRun.text.trimEnd()) &&
          !endsWithNonSentenceAbbreviation(prevRun.text.trimEnd()) &&
          ri < block.runs.length - 1
        ) {
          sentences.push({ runs: [] });
        }
      }
      continue;
    }
    if (run.kind === 'text') {
      const txt = run.text;
      let start = 0;
      for (let ci = 0; ci < txt.length; ci += 1) {
        if (txt[ci] === ' ' && ci > start && ci < txt.length - 1) {
          const prefix = txt.slice(start, ci);
          if (
            /[.!?](?:\[\d[\d,\s–-]*\]|["”’)\]])*$/.test(prefix) &&
            !endsWithNonSentenceAbbreviation(prefix)
          ) {
            const seg = txt.slice(start, ci).trimEnd();
            if (seg.length > 0) {
              sentences[sentences.length - 1]?.runs.push({ ...run, text: seg });
            }
            sentences.push({ runs: [] });
            start = ci + 1;
          }
        }
      }
      const rem = txt.slice(start);
      if (rem.length > 0) {
        const cleanedRem = sentences[sentences.length - 1]?.runs.length === 0 ? rem.trimStart() : rem;
        if (cleanedRem.length > 0) {
          sentences[sentences.length - 1]?.runs.push({ ...run, text: cleanedRem });
        }
      }
      continue;
    }
    sentences[sentences.length - 1]?.runs.push(run);
  }

  const nonEmpty = sentences.filter((s) => s.runs.length > 0);
  if (nonEmpty.length < 2) return null;

  return nonEmpty.map((s) => {
    const rendered: string[] = [];
    let chars = 0;
    s.runs.forEach((r, idx) => {
      if (r.kind === 'cite') {
        const prev = s.runs[idx - 1];
        if (!prev || prev.kind !== 'cite') rendered.push('#h(0.05em)');
        chars += 4;
      } else {
        chars += r.text.length;
      }
      rendered.push(renderSingleInlineRunTypst(r, emittedEndnoteNums));
    });
    return { markup: rendered.join(''), chars: Math.max(1, chars) };
  });
}

/**
 * Tokenizes a sanitized paragraph block into word-level Typst markup items (keeping inline
 * citations and adjacent punctuation attached to their word) so `#kin-split-justified-para`
 * can break a single long spilled sentence cleanly at a natural line-end across two columns.
 */
function splitParagraphBlockIntoTypstWordTokens(
  rawBlock: BookIrNarrativeBlock,
  emittedEndnoteNums?: ReadonlySet<number>
): readonly { readonly markup: string; readonly chars: number }[] | null {
  const block = sanitizeNarrativeBlockForPrint(rawBlock);
  if (block.kind !== 'paragraph' || block.runs.length === 0) return null;
  const tokens: Array<{ markup: string; chars: number }> = [];
  let glueToPrevious = false;
  let prevWasItalic = false;

  const appendToken = (markup: string, chars: number, glue: boolean): void => {
    if (glue && tokens.length > 0) {
      const last = tokens[tokens.length - 1];
      if (last) {
        last.markup += markup;
        last.chars += chars;
        return;
      }
    }
    tokens.push({ markup, chars: Math.max(1, chars) });
  };

  for (const r of block.runs) {
    if (r.kind === 'cite') {
      const sup = `${prevWasItalic ? '#h(0.05em)' : ''}${formatHyperlinkedCitationsTypst(r.citationIndices, emittedEndnoteNums)}`;
      appendToken(sup, 4, true);
      glueToPrevious = false;
      prevWasItalic = false;
      continue;
    }
    if (r.kind === 'fig-callout') {
      appendToken(renderSingleInlineRunTypst(r, emittedEndnoteNums), r.text.length, glueToPrevious);
      glueToPrevious = false;
      prevWasItalic = false;
      continue;
    }
    const hasLeadingSpace = /^[ \t\r\n]/.test(r.text);
    const hasTrailingSpace = /[ \t\r\n]$/.test(r.text);
    const words = r.text
      .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '')
      .split(/[ \t\r\n]+/)
      .filter(Boolean);
    words.forEach((w, wi) => {
      const escaped = escapeTypst(w);
      const rendered =
        r.bold && r.italic
          ? `#strong[#emph[${escaped}]]`
          : r.bold
            ? `#strong[${escaped}]`
            : r.italic
              ? `#emph[${escaped}]`
              : escaped;
      appendToken(rendered, w.length, wi === 0 && !hasLeadingSpace && glueToPrevious);
    });
    glueToPrevious = words.length > 0 ? !hasTrailingSpace : glueToPrevious && !hasTrailingSpace;
    prevWasItalic = Boolean(r.italic);
  }

  return tokens.length >= 6 ? tokens : null;
}

function estimateInlineExhibitPt(
  ex: BookIrInlineExhibit,
  variant: 'rail' | 'main' | 'continuation',
  layout: TrimLayoutConfig,
  containerWidthPt: number,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>
): number {
  const dims = imageDimensionsByFile?.[ex.file];
  const rawAr =
    dims && dims.widthPx > 0 && dims.heightPx > 0
      ? dims.widthPx / dims.heightPx
      : ex.aspectRatio || (variant === 'rail' ? 1.25 : 1.5);
  const crop = ex.cropInsets;
  const fallbackCrop = ex.needsNegativeCrop ? 0.055 : 0.0;
  const visW = Math.max(0.2, 1.0 - (crop?.left ?? fallbackCrop) - (crop?.right ?? fallbackCrop));
  const visH = Math.max(0.2, 1.0 - (crop?.top ?? fallbackCrop) - (crop?.bottom ?? fallbackCrop));
  const safeAr = Math.max(0.25, rawAr * (visW / visH));
  if (variant === 'rail') {
    const maxImgW = Math.max(48, containerWidthPt - 16);
    const maxImgH = (layout.isCompactHeight ? 1.3 : 1.68) * 72 - 4;
    const fitH = Math.min(maxImgH, maxImgW / safeAr);
    const boxTextW = Math.max(64, containerWidthPt - 12);
    const capLines = Math.max(1, Math.ceil(ex.caption.length / Math.max(16, Math.floor(boxTextW / 3.05))));
    const provLines = ex.provenanceLine
      ? Math.max(1, Math.ceil(ex.provenanceLine.length / Math.max(14, Math.floor(boxTextW / 3.7))))
      : 0;
    return fitH + 36 + capLines * 8.6 + provLines * 7.6;
  }
  if (
    (ex.aspectRatio <= 1.08 &&
      !layout.isNarrowPortrait &&
      (variant === 'main' || layout.continuationCols === 1)) ||
    (layout.isNarrowPortrait && ex.aspectRatio < 0.85)
  ) {
    const isTallDoc = ex.aspectRatio < 0.75;
    const wIn = layout.isNarrowPortrait
      ? 1.12
      : layout.isCompactHeight
        ? isTallDoc
          ? 1.42
          : 1.32
        : isTallDoc
          ? 1.72
          : 1.56;
    const hIn = layout.isNarrowPortrait
      ? 1.52
      : layout.isCompactHeight
        ? isTallDoc
          ? 1.78
          : 1.44
        : isTallDoc
          ? 2.22
          : 1.78;
    const fitW = Math.min(wIn * 72 - 5, (hIn * 72 - 5) * safeAr);
    const fitH = fitW / safeAr;
    const textColW = Math.max(72, containerWidthPt - 14 - fitW - 5 - 10);
    const capLines = Math.max(1, Math.ceil(ex.caption.length / Math.max(16, Math.floor(textColW / 3.25))));
    const provLines = ex.provenanceLine
      ? Math.max(1, Math.ceil(ex.provenanceLine.length / Math.max(14, Math.floor(textColW / 3.95))))
      : 0;
    const textColPt = 26 + capLines * 9.2 + provLines * 8.0;
    return Math.max(fitH + 5, textColPt) + 24;
  }
  const hIn = layout.isCompactHeight ? 1.46 : variant === 'continuation' ? 1.92 : 1.88;
  const maxImgW = Math.max(72, containerWidthPt - 19);
  const maxImgH = hIn * 72 - 5;
  const fitH = Math.min(maxImgH, maxImgW / safeAr);
  const boxTextW = Math.max(96, containerWidthPt - 14);
  const capLines = Math.max(1, Math.ceil(ex.caption.length / Math.max(22, Math.floor(boxTextW / 3.25))));
  const provLines = ex.provenanceLine
    ? Math.max(1, Math.ceil(ex.provenanceLine.length / Math.max(18, Math.floor(boxTextW / 3.95))))
    : 0;
  return fitH + 42 + capLines * 9.2 + provLines * 8.0;
}

function estimateEventRowPt(ev: BookIrEventItem, charsPerEventDescLine: number, dateColChars = 15): number {
  const titleTxt = ev.titleLabel ?? (ev.description ? `${ev.kind}: ${ev.description}` : ev.kind);
  const placeLen = ev.placeLabel ? ev.placeLabel.length + 4 : 0;
  const citeLen = ev.citationIndices.length > 0 ? 4 + ev.citationIndices.length * 2.2 : 0;
  const descLines = Math.max(
    1,
    Math.ceil(((titleTxt.length + placeLen + citeLen) * 1.03) / charsPerEventDescLine)
  );
  const dateLines = Math.max(1, Math.ceil(ev.dateLabel.length / Math.max(10, dateColChars)));
  const lines = Math.max(descLines, dateLines);
  return Math.max(15.2, 6.2 + lines * 9.4);
}

function emitPersonDossier(
  dossier: BookIrPersonDossier,
  chapterTitle: string,
  layout: TrimLayoutConfig,
  hitRegistry: HitAnchorRegistry,
  volumeNumber: number,
  personLocations: ReadonlyMap<string, PersonVolumeLocation>,
  resolveMediaPath?: ((mediaFile: string) => string | null) | undefined,
  openerBudgetScale = 1.0,
  openerRailBudgetScale?: number | undefined,
  contColBreakIndex?: number | undefined,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>,
  promotedFullWidthExhibitFigNums?: readonly number[] | undefined,
  contBalancedTailStartIndex?: number | undefined,
  contSplitLastParagraph?: number | undefined
): string {
  const parts: string[] = [];
  const pStartLbl = safeLabelId('pstart', dossier.id);
  const pEndLbl = safeLabelId('pend', dossier.id);
  const displayReg = formatDisplayRegisterNumber(dossier.registerNumber ?? '');
  const genPrefixText = dossier.preProgenitorSuperscript
    ? `Pre-Progenitor Gen. ${dossier.preProgenitorSuperscript}`
    : dossier.generationRoman
      ? `Generation ${dossier.generationRoman}`
      : '';
  const genLabel = genPrefixText ? `${genPrefixText} · ${dossier.lifespan}` : dossier.lifespan;
  const bannerMetaPlain = displayReg ? `${displayReg} · ${genLabel}` : genLabel;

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
  const rawBlocks: readonly BookIrNarrativeBlock[] =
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
  const clampedScale = Math.max(0.65, Math.min(1.0, openerBudgetScale));
  const clampedRailScale = Math.max(0.65, Math.min(1.0, openerRailBudgetScale ?? openerBudgetScale));
  const safeOpenerBudgetPt = (availHeightPt - 20) * clampedScale;
  const mainColWidthIn = Math.max(
    2.4,
    layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - layout.railWidthIn - layout.railGapIn
  );
  const mainColWidthPt = mainColWidthIn * 72;
  const railBoxWidthPt = layout.railWidthIn * 72;
  const charsPerMainLine = Math.max(24, Math.floor(mainColWidthPt / (layout.bodyFontPt * 0.422)));
  const lineHeightPt = layout.bodyFontPt * 1.21;
  const pillPlusGutterIn = layout.isNarrowPortrait ? (41 + 12) / 72 : (48 + 12) / 72;
  const openerDateColWIn = layout.isNarrowPortrait ? 0.74 : 1.06;
  const openerDateColChars = Math.max(10, Math.floor((openerDateColWIn * 72) / (7.2 * 0.62)));
  const charsPerEventDescLine = Math.max(
    16,
    Math.floor(((mainColWidthIn - openerDateColWIn - pillPlusGutterIn) * 72) / (8.2 * 0.425))
  );

  // 1. Calibrated Left Rail height budget (Prototype v2 progressive disclosure) so rail NEVER spills onto Page 2
  const railTextWidthPt = Math.max(84, (layout.railWidthIn - 0.12) * 72);
  const railNameFontPt = layout.isNarrowPortrait ? 6.9 : 7.4;
  const railVitalDateFontPt = layout.isNarrowPortrait ? 7.2 : 7.7;
  const railVitalPlaceFontPt = layout.isNarrowPortrait ? 6.6 : 7.1;
  const birthLbl = dossier.vitalBirthLabel ?? 'BORN';
  const deathLbl = dossier.vitalDeathLabel ?? 'DIED';
  const vitalLabelW = birthLbl.length > 5 || deathLbl.length > 5 ? 44 : 30;
  const vitalDateChars = Math.max(
    10,
    Math.floor((railTextWidthPt - vitalLabelW - 5) / (railVitalDateFontPt * 0.49))
  );
  const vitalPlaceChars = Math.max(
    12,
    Math.floor((railTextWidthPt - vitalLabelW - 5) / (railVitalPlaceFontPt * 0.48))
  );

  const splitVitalDateAndPlace = (
    dateLbl?: string,
    placeLbl?: string,
    combined?: string
  ): { readonly date: string; readonly place: string } | null => {
    if (dateLbl || placeLbl) {
      return { date: dateLbl ?? '', place: placeLbl ?? '' };
    }
    if (!combined?.trim()) return null;
    const sepIdx = combined.indexOf(' · ');
    if (sepIdx >= 0) {
      return {
        date: combined.slice(0, sepIdx).trim(),
        place: combined.slice(sepIdx + 3).trim(),
      };
    }
    return { date: combined.trim(), place: '' };
  };

  const vitalBirthPair = splitVitalDateAndPlace(
    dossier.birthDateLabel,
    dossier.birthPlace,
    dossier.vitalBirthLine
  );
  const vitalDeathPair = splitVitalDateAndPlace(
    dossier.deathDateLabel,
    dossier.deathPlace,
    dossier.vitalDeathLine
  );

  let portraitPt = 0;
  const basePortraitMaxHIn = layout.isNarrowPortrait ? 1.28 : layout.isCompactHeight ? 1.54 : 2.02;
  const effectivePortraitMaxHIn =
    clampedRailScale < 1.0
      ? roundToThousandth(basePortraitMaxHIn * Math.max(0.75, clampedRailScale))
      : basePortraitMaxHIn;
  if (resolvedPortrait) {
    const capText = (dossier.portraitCaption || dossier.displayName).replace(/\.+$/, '').trim();
    const provLen = dossier.portraitProvenance ? dossier.portraitProvenance.length + 3 : 0;
    const capCharsPerLine = Math.max(14, Math.floor((railTextWidthPt - 12) / (7.2 * 0.45)));
    const capLines = Math.max(1, Math.ceil((capText.length + provLen + 2) / capCharsPerLine));
    portraitPt = effectivePortraitMaxHIn * 72 + 18 + capLines * 9.4;
  }

  // Orientation Callout height estimate (Prototype v2 gold-rule box)
  const lineageCtx = dossier.lineageContext;
  let calloutPt = 0;
  if (lineageCtx) {
    const calloutBodyW = Math.max(72, railTextWidthPt - (layout.isNarrowPortrait ? 12 : 14));
    const calloutCharsPerLine = Math.max(
      14,
      Math.floor(calloutBodyW / ((layout.isNarrowPortrait ? 7.0 : 7.45) * 0.45))
    );
    const inlineRefExtra =
      (lineageCtx.summarySegments ?? []).filter((s) => s.personRefId && s.personInScope).length * 7;
    const summaryLines = Math.max(
      1,
      Math.ceil(((lineageCtx.summaryText.length + inlineRefExtra) * 1.04) / calloutCharsPerLine)
    );
    const descentChars =
      lineageCtx.descentTrail && lineageCtx.descentTrail.length > 0
        ? 9 + lineageCtx.descentTrail.reduce((acc, st) => acc + st.shortName.length + 10, 0)
        : 0;
    const descentLines = descentChars > 0 ? Math.max(1, Math.ceil(descentChars / calloutCharsPerLine)) : 0;
    calloutPt = (resolvedPortrait ? 6.5 : 0) + 18 + summaryLines * 9.4 + descentLines * 9.0 + 6.5;
  }

  const estimateVitalPairPt = (pair: { readonly date: string; readonly place: string } | null): number => {
    if (!pair) return 0;
    const dLines = pair.date ? Math.max(1, Math.ceil((pair.date.length * 1.04) / vitalDateChars)) : 0;
    const pLines = pair.place ? Math.max(1, Math.ceil((pair.place.length * 1.04) / vitalPlaceChars)) : 0;
    return dLines * 9.6 + pLines * 8.8 + 4.4;
  };
  const vitalFallbackPt =
    !vitalBirthPair && !vitalDeathPair
      ? 14 +
        (dossier.primaryPlaceLabel
          ? Math.max(1, Math.ceil(dossier.primaryPlaceLabel.length / vitalPlaceChars)) * 9.4
          : 0)
      : 0;
  const vitalLedgerPt =
    17 + estimateVitalPairPt(vitalBirthPair) + estimateVitalPairPt(vitalDeathPair) + vitalFallbackPt + 4;

  const kin = dossier.kinship;
  const compactKinSpacing =
    Boolean(resolvedPortrait) || (kin?.children.length ?? 0) >= 6 || clampedRailScale < 0.92;
  const kinRowBelowPt = compactKinSpacing ? 1.6 : 2.0;

  const estimateKinRowPt = (item: BookIrKinLink): number => {
    const numW = item.numeral ? (layout.isNarrowPortrait ? 15.5 : 18) : 0;
    const refW = item.inScope && !item.isLiving ? (layout.isNarrowPortrait ? 22 : 25) : 0;
    const availW = Math.max(48, railTextWidthPt - numW - refW);
    const charsPerLine = Math.max(11, Math.floor(availW / (railNameFontPt * 0.46)));
    const totalChars = item.displayName.length + (item.lifespan ? item.lifespan.length + 3 : 0);
    const nameLines = Math.max(1, Math.ceil((totalChars * 1.04) / charsPerLine));
    const marExtra =
      !item.isLiving && item.marriageDateLabel
        ? Math.max(1, Math.ceil((item.marriageDateLabel.length + 4) / charsPerLine)) * 8.8
        : 0;
    return nameLines * 8.4 + marExtra + kinRowBelowPt + 0.6;
  };

  let kinshipBasePt = 0;
  if (
    kin &&
    (kin.parents.length > 0 ||
      kin.spouses.length > 0 ||
      kin.children.length > 0 ||
      (kin.siblings?.length ?? 0) > 0 ||
      (lineageCtx?.twoHopRelatives?.links.length ?? 0) > 0)
  ) {
    kinshipBasePt += 21; // #rail-label("Kinship Ledger")
    if (kin.parents.length > 0) {
      const bioP = kin.parents.filter((p) => !p.isAdoptive);
      const adoptP = kin.parents.filter((p) => p.isAdoptive);
      kinshipBasePt += bioP.length > 0 && adoptP.length > 0 ? 27 : 13;
      for (const p of kin.parents) kinshipBasePt += estimateKinRowPt(p);
    }
    if (kin.spouses.length > 0) {
      kinshipBasePt += 15;
      for (const s of kin.spouses) kinshipBasePt += estimateKinRowPt(s);
    }
    if (kin.children.length > 0) {
      kinshipBasePt += 15; // Children (N) subhead
    }
  } else if (
    dossier.parentNames.length > 0 ||
    dossier.spouseNames.length > 0 ||
    dossier.childNames.length > 0
  ) {
    kinshipBasePt += 21;
    if (dossier.parentNames.length > 0) kinshipBasePt += 13 + dossier.parentNames.length * 12;
    if (dossier.spouseNames.length > 0) kinshipBasePt += 15 + dossier.spouseNames.length * 12;
    if (dossier.childNames.length > 0) kinshipBasePt += 15;
  }

  const railBasePt = portraitPt + calloutPt + vitalLedgerPt + kinshipBasePt;

  const promotedFromRail: Array<{ ex: BookIrInlineExhibit; rel: string }> = [];
  if (railExhibits.length > 0) {
    const exPt = railExhibits.reduce(
      (sum, item) =>
        sum + estimateInlineExhibitPt(item.ex, 'rail', layout, railBoxWidthPt, imageDimensionsByFile),
      0
    );
    const minChildRowsPt = kin
      ? kin.children.slice(0, 3).reduce((s, c) => s + estimateKinRowPt(c), 0) + 14
      : 0;
    if (railBasePt + minChildRowsPt + exPt > availHeightPt * 0.91 * clampedRailScale) {
      promotedFromRail.push(...railExhibits);
      railExhibits = [];
    }
  }
  const railExPt = railExhibits.reduce(
    (sum, item) =>
      sum + estimateInlineExhibitPt(item.ex, 'rail', layout, railBoxWidthPt, imageDimensionsByFile),
    0
  );

  // Progressive Disclosure Tier 1 + Tier 2 budget allocation
  const railLimitPt = availHeightPt * 0.95 * clampedRailScale;
  let remRailPt = Math.max(0, railLimitPt - railBasePt - railExPt - 8);

  // Prioritize 2-hop relatives (Parents-in-law / Grandparents) when a living bridge exists
  const twoHopGroup = lineageCtx?.twoHopRelatives;
  const twoHopPt =
    twoHopGroup && twoHopGroup.links.length > 0
      ? 15 + twoHopGroup.links.reduce((sum, lk) => sum + estimateKinRowPt(lk), 0)
      : 0;
  const hasLivingBridge = Boolean(
    kin && (kin.parents.some((p) => p.isLiving) || kin.spouses.some((s) => s.isLiving))
  );
  let showTwoHopInRail = false;
  if (twoHopPt > 0 && hasLivingBridge && remRailPt >= twoHopPt) {
    showTwoHopInRail = true;
    remRailPt -= twoHopPt;
  }

  let dynamicMaxRailChildren = 0;
  if (kin && kin.children.length > 0) {
    let usedChildPt = 0;
    let prevCoParent = '';
    for (const c of kin.children) {
      const coParentPt = c.coParentLabel && c.coParentLabel !== prevCoParent ? 11 : 0;
      const cPt = estimateKinRowPt(c) + coParentPt;
      if (usedChildPt + cPt > remRailPt) break;
      usedChildPt += cPt;
      if (c.coParentLabel) prevCoParent = c.coParentLabel;
      dynamicMaxRailChildren += 1;
      if (dynamicMaxRailChildren >= 14) break;
    }
    remRailPt = Math.max(0, remRailPt - usedChildPt);
  }

  // If 2-hop wasn't reserved earlier (non-living portrait-less dossier), show if space remains
  if (!showTwoHopInRail && twoHopPt > 0 && remRailPt >= twoHopPt) {
    showTwoHopInRail = true;
    remRailPt -= twoHopPt;
  }

  // Tier 2 Siblings: show only when remaining rail height cleanly accommodates them
  const railSiblings = kin?.siblings ?? [];
  const renderSiblingsAsRows =
    (kin?.children.length ?? 0) === 0 && railSiblings.length > 0 && railSiblings.length <= 3;
  let showSiblingsInRail = false;
  if (railSiblings.length > 0) {
    const estSibPt = renderSiblingsAsRows
      ? 15 + railSiblings.reduce((sum, s) => sum + estimateKinRowPt({ ...s, numeral: 'i.' }), 0)
      : (() => {
          const sibCharsPerLine = Math.max(
            14,
            Math.floor(railTextWidthPt / ((layout.isNarrowPortrait ? 6.8 : 7.2) * 0.48))
          );
          const totalSibChars = railSiblings.reduce(
            (sum, s) =>
              sum +
              Math.min(s.displayName.length, 16) +
              (s.lifespan ? s.lifespan.length + 3 : 0) +
              (s.inScope && !s.isLiving ? 7 : 0) +
              2,
            0
          );
          const sibLines = Math.max(1, Math.ceil((totalSibChars * 1.1) / sibCharsPerLine));
          return 15 + sibLines * 10.6 + 4;
        })();
    if (remRailPt >= estSibPt) {
      showSiblingsInRail = true;
      remRailPt -= estSibPt;
    }
  }

  // 2. Greedily pack Main Opener Column narrative blocks + interleaved inline exhibits
  const titleStrFull = dossier.displayName;
  const titleFontPt = layout.isNarrowPortrait ? 15.0 : 17.8;
  const bannerWraps =
    titleStrFull.length * titleFontPt * 0.44 + bannerMetaPlain.length * 9.6 * 0.43 + 14 > mainColWidthPt;
  const titleLineCount = Math.max(1, Math.ceil((titleStrFull.length * titleFontPt * 0.44) / mainColWidthPt));
  const leadLineCount = dossier.narrativeLeadTitle
    ? Math.max(
        1,
        Math.ceil(dossier.narrativeLeadTitle.length / Math.max(18, Math.floor(mainColWidthPt / 5.0)))
      )
    : 0;
  const mainBannerPt =
    (bannerWraps ? titleLineCount * (titleFontPt * 1.18) + 24 : 31) +
    (dossier.narrativeLeadTitle ? leadLineCount * 9.8 + 11 : 0);

  // If blocks[0] itself exceeds the remaining opener budget, split it cleanly at a sentence/word boundary
  // so an adversarial 900-word opening paragraph can NEVER spill the opener grid onto Page 2!
  const blocks: BookIrNarrativeBlock[] = [...rawBlocks];
  let contFirstBlockIsSplitTail = false;
  let splitBlockIndex: number | null = null;
  if (blocks[0]?.kind === 'paragraph') {
    const firstPt = estimateNarrativeBlockPt(blocks[0], mainColWidthPt, charsPerMainLine, lineHeightPt, true);
    const maxFirstPt = Math.max(84, safeOpenerBudgetPt - mainBannerPt - 12);
    if (firstPt > maxFirstPt) {
      const maxFirstLines = Math.max(5, Math.floor((maxFirstPt - 4) / lineHeightPt));
      const maxFirstChars = Math.max(140, Math.floor((maxFirstLines * charsPerMainLine) / 1.04) - 10);
      const splitPair = splitParagraphBlockForBudget(blocks[0], maxFirstChars);
      if (splitPair) {
        blocks.splice(0, 1, splitPair[0], splitPair[1]);
        contFirstBlockIsSplitTail = true;
        splitBlockIndex = 0;
      }
    }
  }

  let usedMainPt =
    mainBannerPt +
    (dossier.continuationCitation ? 22 : 0) +
    (dossier.errataNotes && dossier.errataNotes.length > 0 ? 18 + dossier.errataNotes.length * 11 : 0);
  let openerBlockSplit = 0;

  // Map rawMainOpenerExhibits by their anchor block index
  const mainExByBlock = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
  for (const item of rawMainOpenerExhibits) {
    const shiftedAnchor =
      contFirstBlockIsSplitTail && (item.ex.afterBlockIndex ?? 0) > 0
        ? (item.ex.afterBlockIndex ?? 0) + 1
        : (item.ex.afterBlockIndex ?? 0);
    const anchor = Math.max(0, Math.min(Math.max(0, blocks.length - 1), shiftedAnchor));
    const list = mainExByBlock.get(anchor) ?? [];
    list.push(item);
    mainExByBlock.set(anchor, list);
  }

  const keptOpenerMainByBlock = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
  const promotedMainExhibits: Array<{ ex: BookIrInlineExhibit; rel: string }> = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (!blk) continue;
    const isFirstParaDropCap =
      blk.kind === 'paragraph' && (i === 0 || (i === 1 && blocks[0]?.kind === 'heading'));
    const bPt = estimateNarrativeBlockPt(
      blk,
      mainColWidthPt,
      charsPerMainLine,
      lineHeightPt,
      isFirstParaDropCap
    );
    if (i > 0 && usedMainPt + bPt > safeOpenerBudgetPt) {
      // Allow a long paragraph (including after inline exhibits or subheadings) to start flowing
      // on the opener when significant vertical space remains, avoiding a half-empty opener page.
      const remPt = safeOpenerBudgetPt - usedMainPt;
      const prevIsHeading = blocks[i - 1]?.kind === 'heading';
      const minSplitRemPt = prevIsHeading ? 48 : 54;
      if (blk.kind === 'paragraph' && remPt >= minSplitRemPt && usedMainPt / safeOpenerBudgetPt < 0.92) {
        const minHeadChars = prevIsHeading
          ? Math.max(100, Math.floor(charsPerMainLine * 2.2))
          : Math.max(130, Math.floor(charsPerMainLine * 2.8));
        const hasLaterCompanion =
          i < blocks.length - 1 ||
          dossier.events.length > 0 ||
          Boolean(dossier.stubContext) ||
          rawContExhibits.length > 0 ||
          promotedFromRail.length > 0 ||
          [...mainExByBlock.keys()].some((k) => k >= i);
        const minTailChars = hasLaterCompanion
          ? Math.max(180, Math.floor(charsPerMainLine * 3.5))
          : Math.max(520, Math.floor(charsPerMainLine * 9.5));
        const totalEff = countNarrativeBlockEffectiveChars(blk);
        const maxHeadLines = Math.max(4, Math.floor((remPt - 10) / lineHeightPt));
        const budgetMaxHeadChars = Math.floor((maxHeadLines * charsPerMainLine) / 1.06) - 12;
        // Cap the head target so a paragraph barely exceeding remPt leaves at least minTailChars
        // on the continuation page instead of rejecting the split and dumping the whole paragraph.
        let attemptMaxChars = Math.min(budgetMaxHeadChars, Math.floor(totalEff - minTailChars * 1.05));
        for (let attempt = 0; attempt < 4 && attemptMaxChars >= minHeadChars; attempt += 1) {
          const splitPair = splitParagraphBlockForBudget(blk, attemptMaxChars);
          if (!splitPair) {
            break;
          }
          const [headBlk, tailBlk] = splitPair;
          const headPt = estimateNarrativeBlockPt(
            headBlk,
            mainColWidthPt,
            charsPerMainLine,
            lineHeightPt,
            isFirstParaDropCap
          );
          if (
            usedMainPt + headPt <= safeOpenerBudgetPt - 6 &&
            headBlk.plainText.length >= minHeadChars &&
            tailBlk.plainText.length >= minTailChars
          ) {
            blocks.splice(i, 1, headBlk, tailBlk);
            const shifted = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
            for (const [k, list] of mainExByBlock.entries()) {
              shifted.set(k >= i ? k + 1 : k, list);
            }
            mainExByBlock.clear();
            for (const [k, list] of shifted.entries()) {
              mainExByBlock.set(k, list);
            }
            usedMainPt += headPt;
            openerBlockSplit = i + 1;
            contFirstBlockIsSplitTail = true;
            splitBlockIndex = i;
            break;
          }
          if (tailBlk.plainText.length < minTailChars) {
            const deficit = minTailChars - tailBlk.plainText.length;
            attemptMaxChars = Math.min(attemptMaxChars - 40, headBlk.plainText.length - deficit - 24);
          } else if (usedMainPt + headPt > safeOpenerBudgetPt - 6) {
            attemptMaxChars = Math.floor(attemptMaxChars * 0.88) - 24;
          } else {
            break;
          }
        }
      }
      break;
    }
    usedMainPt += bPt;
    openerBlockSplit = i + 1;

    const candidateExhibits = mainExByBlock.get(i) ?? [];
    for (const item of candidateExhibits) {
      const exPt = estimateInlineExhibitPt(item.ex, 'main', layout, mainColWidthPt, imageDimensionsByFile);
      if (usedMainPt + exPt <= safeOpenerBudgetPt) {
        usedMainPt += exPt;
        const arr = keptOpenerMainByBlock.get(i) ?? [];
        arr.push(item);
        keptOpenerMainByBlock.set(i, arr);
      } else {
        promotedMainExhibits.push(item);
      }
    }
    if (contFirstBlockIsSplitTail && i === 0) {
      break;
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
    const popped = blocks[openerBlockSplit - 1];
    openerBlockSplit -= 1;
    const poppedExhibits = keptOpenerMainByBlock.get(openerBlockSplit);
    if (poppedExhibits && poppedExhibits.length > 0) {
      promotedMainExhibits.push(...poppedExhibits);
      keptOpenerMainByBlock.delete(openerBlockSplit);
    }
    usedMainPt = Math.max(
      mainBannerPt,
      usedMainPt -
        (popped ? estimateNarrativeBlockPt(popped, mainColWidthPt, charsPerMainLine, lineHeightPt) : 24)
    );
  }

  // Absorb a single short trailing paragraph onto opener if no continuation exhibits or events exist
  if (
    !contFirstBlockIsSplitTail &&
    blocks.length === openerBlockSplit + 1 &&
    promotedMainExhibits.length === 0 &&
    promotedFromRail.length === 0 &&
    rawContExhibits.length === 0 &&
    dossier.events.length === 0
  ) {
    const lastBlk = blocks[openerBlockSplit];
    if (lastBlk) {
      const lastPt = estimateNarrativeBlockPt(lastBlk, mainColWidthPt, charsPerMainLine, lineHeightPt);
      if (usedMainPt + lastPt <= availHeightPt * 0.94 * clampedScale) {
        openerBlockSplit = blocks.length;
        usedMainPt += lastPt;
      }
    }
  }

  const rawOpenerBlocks = blocks.slice(0, openerBlockSplit);
  const rawContinuationBlocks = blocks.slice(openerBlockSplit);

  const finalContExhibits = [...promotedFromRail, ...promotedMainExhibits, ...rawContExhibits].sort(
    (a, b) => a.ex.figNum - b.ex.figNum
  );

  // Map continuation exhibits to their continuation block anchors before emitting any text so every
  // exhibit gets a monotonic Fig. 1..K number in its exact visual emission order (rail -> opener
  // main -> continuation) and inline `(See Fig. N.)` callouts remap/prune atomically.
  const exhibitsByRelIdx = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
  if (rawContinuationBlocks.length > 0) {
    for (const item of finalContExhibits) {
      const rawAbsBase = item.ex.afterBlockIndex ?? openerBlockSplit;
      const rawAbs = splitBlockIndex !== null && rawAbsBase >= splitBlockIndex ? rawAbsBase + 1 : rawAbsBase;
      let relIdx = Math.min(rawContinuationBlocks.length - 1, Math.max(0, rawAbs - openerBlockSplit));
      while (relIdx + 1 < rawContinuationBlocks.length && rawContinuationBlocks[relIdx]?.kind === 'heading') {
        relIdx += 1;
      }
      const arr = exhibitsByRelIdx.get(relIdx) ?? [];
      arr.push(item);
      exhibitsByRelIdx.set(relIdx, arr);
    }
  }

  const visualExhibitOrder: Array<{ ex: BookIrInlineExhibit; rel: string }> = [...railExhibits];
  for (let idx = 0; idx < rawOpenerBlocks.length; idx += 1) {
    const interleaved = keptOpenerMainByBlock.get(idx);
    if (interleaved) {
      visualExhibitOrder.push(...interleaved);
    }
  }
  if (rawContinuationBlocks.length === 0) {
    visualExhibitOrder.push(...finalContExhibits);
  } else {
    for (let relIdx = 0; relIdx < rawContinuationBlocks.length; relIdx += 1) {
      const attached = exhibitsByRelIdx.get(relIdx);
      if (attached) {
        visualExhibitOrder.push(...attached);
      }
    }
  }

  const figNumRemap = new Map<number, number>();
  const remappedExhibitByOrig = new Map<BookIrInlineExhibit, BookIrInlineExhibit>();
  visualExhibitOrder.forEach((item, idx) => {
    const finalFigNum = idx + 1;
    figNumRemap.set(item.ex.figNum, finalFigNum);
    remappedExhibitByOrig.set(item.ex, { ...item.ex, figNum: finalFigNum });
  });
  const resolveEmittedExhibit = (ex: BookIrInlineExhibit): BookIrInlineExhibit =>
    remappedExhibitByOrig.get(ex) ?? ex;

  const openerBlocks = rawOpenerBlocks.map((blk) => remapNarrativeBlockFigCallouts(blk, figNumRemap));
  const continuationBlocks = rawContinuationBlocks.map((blk) =>
    remapNarrativeBlockFigCallouts(blk, figNumRemap)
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
    const allRowPts = dossier.events.map((ev) =>
      estimateEventRowPt(ev, charsPerEventDescLine, openerDateColChars)
    );
    const totalAllEventsPt = 28 + allRowPts.reduce((a, b) => a + b, 0);
    const rowPts: number[] = [];
    if (
      finalContExhibits.length === 0 &&
      usedMainPt + totalAllEventsPt + estStubLedgerPt <= safeOpenerBudgetPt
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
    if (remEvents === 1 && visibleEventCount >= 3) {
      visibleEventCount = Math.max(2, dossier.events.length - 2);
    } else if (remEvents === 1 && visibleEventCount === 2) {
      visibleEventCount = 0;
    } else if (remEvents > 0 && remEvents <= 2 && visibleEventCount >= 4) {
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
    usedMainPt + usedOpenerEventsPt + estStubLedgerPt <= safeOpenerBudgetPt;
  const spillStubLedgerToContinuation = Boolean(dossier.stubContext) && !placeStubLedgerOnOpener;

  // Start dossier on its own archival page
  parts.push(`#pagebreak(weak: true)`);
  parts.push(`#metadata(("opener", none)) <kin-pmeta>`);
  parts.push(`#set-sec("${escapeTypstString(chapterTitle)}")`);
  if (displayReg) {
    parts.push(`#set-reg("${escapeTypstString(displayReg)}")`);
  }
  parts.push(`#metadata((kind: "person", id: "${escapeTypstString(dossier.id)}")) <kinloom-ref>`);
  const probeRegField = dossier.registerNumber
    ? `, register: "${escapeTypstString(dossier.registerNumber)}"`
    : '';
  parts.push(
    `#metadata((kind: "dossier-opener-start", id: "${escapeTypstString(dossier.id)}", name: "${escapeTypstString(dossier.displayName)}"${probeRegField})) <kinloom-layout-probe>`
  );
  parts.push(`#metadata(none) <${pStartLbl}>`);
  parts.push(`#metadata("${escapeTypstString(pStartLbl)}")<kin-pstart>`);

  const openerScope = `opener:${dossier.id}`;

  // Build Left Rail Content
  const railLines: string[] = [];
  if (resolvedPortrait) {
    const safePortrait = escapeTypstPathLiteral(resolvedPortrait);
    const maxPortraitH = `${effectivePortraitMaxHIn.toFixed(2)}in`;
    const railInnerMaxWIn = Math.max(0.95, layout.railWidthIn - 0.18);
    const maxPortraitWExpr =
      dossier.portraitMaxWidthIn !== undefined && dossier.portraitMaxWidthIn < railInnerMaxWIn
        ? `${dossier.portraitMaxWidthIn.toFixed(2)}in`
        : '100%';
    const portraitCropExpr = formatCropExprTypst(dossier.portraitCropInsets);
    const portraitArArg = formatTightArtArArg(dossier.portraitFile, imageDimensionsByFile, 0.8);
    const capText = (dossier.portraitCaption || dossier.displayName).replace(/\.+$/, '').trim();
    const provPart = dossier.portraitProvenance
      ? ` · ${escapeTypst(dossier.portraitProvenance.replace(/\.+$/, '').trim())}`
      : '';
    railLines.push(`#box(fill: mat, stroke: 0.5pt + badge-border, inset: 6pt, width: 100%)[`);
    railLines.push(
      `  #align(center)[#kin-tight-art("${safePortrait}", ${maxPortraitWExpr}, ${maxPortraitH}, frame-inset: 1.5pt, crop: ${portraitCropExpr}${portraitArArg})]`
    );
    railLines.push(`  #v(4pt)`);
    railLines.push(
      `  #par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 7.3pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(capText)}${provPart}.]]`
    );
    railLines.push(`]`);
  }

  // Prototype v2 Top Gold-Rule Orientation Callout (links subject to focal anchor)
  if (lineageCtx) {
    const calloutBodyParts: string[] = [];
    if (lineageCtx.summarySegments && lineageCtx.summarySegments.length > 0) {
      for (const seg of lineageCtx.summarySegments) {
        const hit =
          seg.personRefId && seg.personInScope
            ? hitRegistry.emitPersonMentionHits([seg.personRefId], dossier.id, openerScope)
            : '';
        const esc = escapeTypst(seg.text).replace(/^;/, '\\;');
        const styled = seg.bold ? `#strong[${esc}]` : seg.italic ? `#emph[${esc}]` : esc;
        if (seg.personRefId && seg.personInScope) {
          const targetLoc = personLocations.get(seg.personRefId);
          if (targetLoc && targetLoc.volumeNumber !== volumeNumber) {
            const volLabel = escapeTypst(`Vol.\u00A0${formatVolumeRoman(targetLoc.volumeNumber)}`);
            calloutBodyParts.push(
              `${hit}${styled} #box[(#text(font: serif-font, size: ${layout.isNarrowPortrait ? '6.9pt' : '7.3pt'}, fill: kicker)[${volLabel}])]`
            );
          } else {
            calloutBodyParts.push(
              `${hit}${styled}#kin-person-ref("${safeLabelId('pstart', seg.personRefId)}", before: [ ], paren: true)`
            );
          }
        } else {
          calloutBodyParts.push(`${hit}${styled}`);
        }
      }
    } else {
      calloutBodyParts.push(escapeTypst(lineageCtx.summaryText));
    }

    if (lineageCtx.descentTrail && lineageCtx.descentTrail.length > 0) {
      const trailItems = lineageCtx.descentTrail.map((step) => {
        const stepHit = hitRegistry.emitPersonMentionHits([step.personId], dossier.id, openerScope);
        const stepLoc = personLocations.get(step.personId);
        if (stepLoc && stepLoc.volumeNumber !== volumeNumber) {
          const volLabel = escapeTypst(`Vol.\u00A0${formatVolumeRoman(stepLoc.volumeNumber)}`);
          return `#box[${stepHit}${escapeTypst(step.shortName)} (#text(font: serif-font, size: ${layout.isNarrowPortrait ? '6.9pt' : '7.3pt'}, fill: kicker)[${volLabel}])]`;
        }
        return `#box[${stepHit}${escapeTypst(step.shortName)}#kin-person-ref("${safeLabelId('pstart', step.personId)}", before: [ ], paren: true)]`;
      });
      calloutBodyParts.push(
        `\\\n#text(size: ${layout.isNarrowPortrait ? '6.6pt' : '7.0pt'}, fill: muted)[#emph[Descent:] ${trailItems.join(' · ')}.]`
      );
    }

    const anchorArg =
      lineageCtx.anchorPersonId && lineageCtx.anchorPersonId !== dossier.id
        ? `, anchor-lbl: "${safeLabelId('pstart', lineageCtx.anchorPersonId)}"`
        : '';
    const calloutAbove = resolvedPortrait ? '6.5pt' : '0pt';
    railLines.push(
      `#kin-connection-callout("${escapeTypstString(lineageCtx.kickerLabel)}", [${calloutBodyParts.join('')}]${anchorArg}, above: ${calloutAbove})`
    );
  }

  // Prototype v2 Two-Line Vital Record Ledger (date line 1 + muted place line 2, killing single-word state widows)
  const vitalLabelColW = `${vitalLabelW}pt`;
  const vitalHits = hitRegistry.emitPlaceHits(dossier.vitalPlaceIds, dossier.id, openerScope);
  const vitalAbove = lineageCtx ? (resolvedPortrait ? '0.5pt' : '1pt') : resolvedPortrait ? '7pt' : '0pt';

  railLines.push(`#rail-label("Vital Record Ledger", above: ${vitalAbove}, below: 3.5pt)`);
  if (vitalHits) {
    railLines.push(vitalHits);
  }

  const formatTwoLineVitalCell = (pair: { readonly date: string; readonly place: string }): string => {
    const partsCell: string[] = [];
    if (pair.date) {
      partsCell.push(
        `#text(size: ${railVitalDateFontPt}pt, fill: ink, hyphenate: false)[${escapeTypst(pair.date)}]`
      );
    }
    if (pair.place) {
      partsCell.push(
        `#text(size: ${railVitalPlaceFontPt}pt, fill: muted, hyphenate: false)[${escapeTypst(pair.place)}]`
      );
    }
    return `#par(first-line-indent: 0pt, justify: false, leading: 0.40em)[${partsCell.join('\\\n')}]`;
  };

  railLines.push(`#table(`);
  railLines.push(`  columns: (${vitalLabelColW}, 1fr),`);
  railLines.push(`  column-gutter: 5pt,`);
  railLines.push(`  inset: (x: 0pt, y: 2.2pt),`);
  railLines.push(`  stroke: none,`);
  if (vitalBirthPair) {
    railLines.push(
      `  [#text(size: 6.3pt, weight: "semibold", tracking: 0.07em, fill: muted)[${escapeTypst(birthLbl)}]], [${formatTwoLineVitalCell(vitalBirthPair)}],`
    );
  }
  if (vitalDeathPair) {
    railLines.push(
      `  [#text(size: 6.3pt, weight: "semibold", tracking: 0.07em, fill: muted)[${escapeTypst(deathLbl)}]], [${formatTwoLineVitalCell(vitalDeathPair)}],`
    );
  }
  if (!vitalBirthPair && !vitalDeathPair) {
    railLines.push(
      `  [#text(size: 6.3pt, weight: "semibold", tracking: 0.07em, fill: muted)[SPAN]], [#text(size: ${railVitalDateFontPt}pt, fill: ink, hyphenate: false)[${escapeTypst(dossier.lifespan)}]],`
    );
    if (dossier.primaryPlaceLabel) {
      railLines.push(
        `  [#text(size: 6.3pt, weight: "semibold", tracking: 0.07em, fill: muted)[PLACE]], [#par(first-line-indent: 0pt, justify: false, leading: 0.40em)[#text(size: ${railVitalPlaceFontPt}pt, fill: muted, hyphenate: false)[${escapeTypst(dossier.primaryPlaceLabel)}]]],`
      );
    }
  }
  railLines.push(`)`);

  // Prototype v2 Clean Single-Rule Kinship Ledger
  const hasStructuredKin =
    kin &&
    (kin.parents.length > 0 ||
      kin.spouses.length > 0 ||
      kin.children.length > 0 ||
      (showTwoHopInRail && (twoHopGroup?.links.length ?? 0) > 0) ||
      (showSiblingsInRail && railSiblings.length > 0));
  const hasFallbackKin =
    !hasStructuredKin &&
    (dossier.parentNames.length > 0 || dossier.spouseNames.length > 0 || dossier.childNames.length > 0);

  const renderKinRowCall = (item: BookIrKinLink, overrideNumeral?: string): string => {
    const canLink = item.inScope && !item.isLiving;
    const hit = canLink ? hitRegistry.emitPersonMentionHits([item.personId], dossier.id, openerScope) : '';
    const args: string[] = [`[${escapeTypst(item.displayName)}]`];
    const num = overrideNumeral ?? item.numeral;
    if (num) {
      args.push(`numeral: "${escapeTypstString(num)}"`);
    }
    if (item.lifespan) {
      args.push(`span: "${escapeTypstString(item.lifespan)}"`);
    }
    if (canLink) {
      args.push(`ref-lbl: "${safeLabelId('pstart', item.personId)}"`);
    }
    if (!item.isLiving && item.marriageDateLabel) {
      args.push(`sub-note: "m. ${escapeTypstString(item.marriageDateLabel)}"`);
    }
    if (kinRowBelowPt !== 2.0) {
      args.push(`below: ${kinRowBelowPt}pt`);
    }
    if (hit) {
      args.push(`hits: [${hit}]`);
    }
    return `#kin-row(${args.join(', ')})`;
  };

  if (hasStructuredKin && kin) {
    const kinLabelAbove = compactKinSpacing ? '6.5pt' : '7.5pt';
    const subheadAbove = compactKinSpacing ? '4.2pt' : '4.8pt';
    railLines.push(`#rail-label("Kinship Ledger", above: ${kinLabelAbove}, below: 2pt)`);
    let isFirstKinGroup = true;
    const emitSubhead = (label: string): void => {
      if (isFirstKinGroup) {
        railLines.push(`#kin-subhead("${escapeTypstString(label)}", first: true)`);
        isFirstKinGroup = false;
      } else {
        railLines.push(`#kin-subhead("${escapeTypstString(label)}", above: ${subheadAbove})`);
      }
    };

    if (kin.parents.length > 0) {
      const bioP = kin.parents.filter((p) => !p.isAdoptive);
      const adoptP = kin.parents.filter((p) => p.isAdoptive);
      if (bioP.length > 0 && adoptP.length > 0) {
        emitSubhead('Biological Parents');
        for (const p of bioP) railLines.push(renderKinRowCall(p));
        emitSubhead('Adoptive Parents');
        for (const p of adoptP) railLines.push(renderKinRowCall(p));
      } else if (adoptP.length > 0) {
        emitSubhead(adoptP.length === 1 ? 'Adoptive Parent' : 'Adoptive Parents');
        for (const p of adoptP) railLines.push(renderKinRowCall(p));
      } else {
        emitSubhead(kin.parents.length === 1 ? 'Parent' : 'Parents');
        for (const p of kin.parents) railLines.push(renderKinRowCall(p));
      }
    }

    if (showTwoHopInRail && twoHopGroup && twoHopGroup.label === 'Grandparents (2-Hop)') {
      emitSubhead(twoHopGroup.label);
      for (const gp of twoHopGroup.links) railLines.push(renderKinRowCall(gp));
    }

    if (kin.spouses.length > 0) {
      emitSubhead(kin.spouses.length === 1 ? 'Spouse' : `Spouses (${kin.spouses.length})`);
      for (const s of kin.spouses) railLines.push(renderKinRowCall(s));
    }

    if (showTwoHopInRail && twoHopGroup && twoHopGroup.label === 'Parents-in-law (2-Hop)') {
      emitSubhead(twoHopGroup.label);
      for (const pil of twoHopGroup.links) railLines.push(renderKinRowCall(pil));
    }

    if (kin.children.length > 0) {
      const shown = kin.children.slice(0, dynamicMaxRailChildren);
      const hiddenChildren = kin.children.slice(shown.length);
      if (hiddenChildren.length > 0) {
        const hiddenHits = hitRegistry.emitPersonMentionHits(
          hiddenChildren.filter((c) => c.inScope && !c.isLiving).map((c) => c.personId),
          dossier.id,
          openerScope
        );
        if (hiddenHits) railLines.push(hiddenHits);
      }
      emitSubhead(kin.children.length === 1 ? 'Child' : `Children (${kin.children.length})`);
      let prevCoParent = '';
      for (const c of shown) {
        if (c.coParentLabel && c.coParentLabel !== prevCoParent) {
          const coTop = prevCoParent ? '3pt' : '0.5pt';
          prevCoParent = c.coParentLabel;
          railLines.push(
            `#block(above: ${coTop}, below: 1.5pt)[#text(size: 6.4pt, style: "italic", fill: muted, hyphenate: false)[(${escapeTypst(c.coParentLabel)})]]`
          );
        }
        railLines.push(renderKinRowCall(c));
      }
      if (hiddenChildren.length > 0) {
        railLines.push(
          `#par(first-line-indent: 0pt, justify: false)[#text(size: 7.0pt, style: "italic", fill: muted)[+${escapeTypst(pluralize(hiddenChildren.length, 'additional child', 'additional children'))} recorded]]`
        );
      }
    }

    if (showSiblingsInRail && railSiblings.length > 0) {
      emitSubhead(railSiblings.length === 1 ? 'Sibling' : `Siblings (${railSiblings.length})`);
      if (renderSiblingsAsRows) {
        railSiblings.forEach((sib, sIdx) => {
          railLines.push(renderKinRowCall(sib, `${toRomanLower(sIdx + 1)}.`));
        });
      } else {
        const subjectSurname = dossier.displayName.trim().split(/\s+/).at(-1)?.toLowerCase() ?? '';
        const sibItems = railSiblings.map((sib) => {
          const canLink = sib.inScope && !sib.isLiving;
          const hit = canLink
            ? hitRegistry.emitPersonMentionHits([sib.personId], dossier.id, openerScope)
            : '';
          const sibParts = sib.displayName.trim().split(/\s+/);
          const sibLabel =
            sibParts.length >= 2 &&
            subjectSurname.length >= 2 &&
            sibParts.at(-1)?.toLowerCase() === subjectSurname
              ? sibParts.slice(0, -1).join(' ')
              : sib.displayName;
          const args: string[] = [`[${escapeTypst(sibLabel)}]`];
          if (sib.lifespan && !(compactKinSpacing && canLink && railSiblings.length >= 3)) {
            args.push(`span: "${escapeTypstString(sib.lifespan)}"`);
          }
          if (canLink) {
            args.push(`ref-lbl: "${safeLabelId('pstart', sib.personId)}"`);
          }
          if (hit) {
            args.push(`hits: [${hit}]`);
          }
          return `#kin-sib-item(${args.join(', ')})`;
        });
        railLines.push(
          `#block(above: 0pt, below: 0pt)[#par(first-line-indent: 0pt, justify: false, leading: 0.45em)[${sibItems.join(', ')}.]]`
        );
      }
    }
  } else if (hasFallbackKin) {
    railLines.push(`#rail-label("Kinship Ledger", above: 7.5pt, below: 2pt)`);
    let isFirstFallback = true;
    const emitFallbackHead = (label: string): void => {
      if (isFirstFallback) {
        railLines.push(`#kin-subhead("${escapeTypstString(label)}", first: true)`);
        isFirstFallback = false;
      } else {
        railLines.push(`#kin-subhead("${escapeTypstString(label)}")`);
      }
    };
    if (dossier.parentNames.length > 0) {
      emitFallbackHead(dossier.parentNames.length === 1 ? 'Parent' : 'Parents');
      for (const nm of dossier.parentNames) {
        railLines.push(`#kin-row([${escapeTypst(nm)}])`);
      }
    }
    if (dossier.spouseNames.length > 0) {
      emitFallbackHead(dossier.spouseNames.length === 1 ? 'Spouse' : 'Spouses');
      for (const nm of dossier.spouseNames) {
        railLines.push(`#kin-row([${escapeTypst(nm)}])`);
      }
    }
    if (dossier.childNames.length > 0) {
      emitFallbackHead(dossier.childNames.length === 1 ? 'Child' : `Children (${dossier.childNames.length})`);
      dossier.childNames.slice(0, 8).forEach((nm, idx) => {
        railLines.push(`#kin-row([${escapeTypst(nm)}], numeral: "${toRomanLower(idx + 1)}.")`);
      });
    }
  }

  for (const { ex, rel } of railExhibits) {
    railLines.push(
      emitInlineExhibitCardTypst(
        resolveEmittedExhibit(ex),
        rel,
        'rail',
        layout,
        false,
        imageDimensionsByFile,
        hitRegistry.emittedEndnoteNums
      )
    );
  }

  // Build Right Main Column Content
  const mainLines: string[] = [];
  const bannerMetaSize = layout.isNarrowPortrait ? '8.6pt' : '9.6pt';
  const bannerMetaTypst = displayReg
    ? `text(size: ${bannerMetaSize}, fill: muted)[#text(weight: "semibold", fill: navy)[${escapeTypst(displayReg)}] · #emph[${escapeTypst(genLabel)}]]`
    : `text(size: ${bannerMetaSize}, style: "italic", fill: muted)[${escapeTypst(genLabel)}]`;
  mainLines.push(
    `#dossier-banner(` +
      `heading(level: 2, outlined: true)[${escapeTypst(dossier.displayName)}], ` +
      `${bannerMetaTypst}` +
      `)`
  );

  if (dossier.continuationCitation) {
    mainLines.push(
      `#block(above: 0pt, below: 6pt, width: 100%, fill: mat, stroke: (left: 1.6pt + gold), inset: (x: 7pt, y: 4pt))[` +
        `#text(size: 7.8pt, style: "italic", fill: navy)[${escapeTypst(dossier.continuationCitation)}]]`
    );
  }
  if (dossier.errataNotes && dossier.errataNotes.length > 0) {
    mainLines.push(
      `#block(above: 0pt, below: 6pt, width: 100%, inset: (x: 4pt, y: 2pt))[` +
        `#text(size: 7.5pt, style: "italic", fill: muted)[Archival update: ${escapeTypst(dossier.errataNotes.join('; '))}.]]`
    );
  }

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
        hitRegistry.emitPlaceHits(blk.mentionedPlaceIds, dossier.id, openerScope) +
        hitRegistry.emitPersonMentionHits(blk.mentionedPersonIds, dossier.id, openerScope);
      const nextIsQuote = openerBlocks[idx + 1]?.kind === 'blockquote' && !keptOpenerMainByBlock.has(idx);
      mainLines.push(
        emitNarrativeBlockTypst(
          blk,
          idx === 0 || !prevWasParagraph,
          indent,
          blkHits,
          nextIsQuote,
          hitRegistry.emittedEndnoteNums
        )
      );
      prevWasParagraph = blk.kind === 'paragraph';

      const interleaved = keptOpenerMainByBlock.get(idx);
      if (interleaved) {
        for (const { ex, rel } of interleaved) {
          mainLines.push(
            emitInlineExhibitCardTypst(
              resolveEmittedExhibit(ex),
              rel,
              'main',
              layout,
              false,
              imageDimensionsByFile,
              hitRegistry.emittedEndnoteNums
            )
          );
          prevWasParagraph = false;
        }
      }
    });
  } else if (dossier.stubContext?.leadSegments && dossier.stubContext.leadSegments.length > 0) {
    mainLines.push(
      `#par(first-line-indent: 0pt, spacing: 0.5em)[${emitStubSegmentsTypst(dossier.stubContext.leadSegments, dossier.id, hitRegistry, openerScope)}]`
    );
  } else if (continuationBlocks.length === 0) {
    mainLines.push(
      `#par(first-line-indent: 0pt)[#text(size: 8.8pt, style: "italic", fill: muted)[Documented in vital registers and chronological life events below.]]`
    );
  }

  if (openerEvents.length > 0) {
    mainLines.push(
      emitEventsTableTypst(
        openerEvents,
        'Chronological Life Events',
        layout,
        dossier.id,
        hitRegistry,
        false,
        openerScope
      )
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
  const emitStubLedgerBlock = (targetLines: string[], stubScope?: string): void => {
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
        const rowPlaceHits = hitRegistry.emitPlaceHits(row.placeIds, dossier.id, stubScope);
        targetLines.push(
          `    [${rowPlaceHits}#text(size: 6.8pt, weight: "semibold", tracking: 0.08em, fill: muted, hyphenate: false)[${escapeTypst(row.label.toUpperCase())}]],` +
            ` [#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 8.1pt, fill: ink, hyphenate: false)[${emitStubSegmentsTypst(row.segments, dossier.id, hitRegistry, stubScope)}]]],`
        );
      }
      targetLines.push(`  )`);
      targetLines.push(`]`);
    }
    if (sc.citedSources.length > 0 || sc.archivalScans.length > 0) {
      const scanHits =
        hitRegistry.emitPlaceHits(sc.scanPlaceIds, dossier.id, stubScope) +
        hitRegistry.emitPersonMentionHits(sc.scanPersonIds, dossier.id, stubScope);
      targetLines.push(`#block(above: 7pt, below: 2pt, width: 100%)[`);
      targetLines.push(`  #rail-label("Cited Archival Sources & Documentary Evidence")`);
      if (scanHits) targetLines.push(`  ${scanHits}`);
      for (const cit of sc.citedSources) {
        const badge =
          cit.citationNum !== null
            ? formatEndnoteLinkTypst(
                cit.citationNum,
                `Note ${cit.citationNum}`,
                hitRegistry.emittedEndnoteNums
              )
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
        const cleanScan = typographize(stripRawArchivalJargon(scanCap));
        targetLines.push(
          `  #block(above: 2pt, below: 3pt, inset: (bottom: 2.5pt), stroke: (bottom: 0.4pt + rule-soft), width: 100%)[` +
            `#par(first-line-indent: 0pt, hanging-indent: 3.4em, justify: false, leading: 0.42em)[` +
            `#text(font: mono-font, size: 6.8pt, weight: "semibold", tracking: 0.06em, fill: kicker)[ARCHIVAL SCAN]#h(4.5pt)` +
            `#text(size: 7.8pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(cleanScan)}]]]`
        );
      }
      targetLines.push(`]`);
    }
  };

  if (placeStubLedgerOnOpener) {
    emitStubLedgerBlock(mainLines, openerScope);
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
  railLines.push(
    `#metadata((kind: "dossier-opener-rail-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
  );
  mainLines.push(
    `#metadata((kind: "dossier-opener-main-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
  );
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

  // Emit Full-Width Continuation Page(s) using native Typst multi-page flow and state-driven continuation header
  if (
    continuationBlocks.length > 0 ||
    finalContExhibits.length > 0 ||
    overflowEvents.length > 0 ||
    spillStubLedgerToContinuation
  ) {
    const contBannerExpr = `(kind: "dossier", title: "${escapeTypstString(dossier.displayName)}", meta: "${escapeTypstString(genLabel)}")`;
    parts.push(`#pagebreak()`);
    parts.push(`#set-sec("${escapeTypstString(`${dossier.displayName} (continued)`)}")`);
    parts.push(`#cont-banner-state.update(${contBannerExpr})`);
    parts.push(`#metadata(("cont", ${contBannerExpr})) <kin-pmeta>`);

    if (continuationBlocks.length > 0 || finalContExhibits.length > 0) {
      const isSingleFullWidthExhibitOnly = continuationBlocks.length === 0 && finalContExhibits.length === 1;
      const trailingFullWidthExhibits: Array<{ ex: BookIrInlineExhibit; rel: string }> = [];
      const contExhibitsByRelIdx = new Map<number, Array<{ ex: BookIrInlineExhibit; rel: string }>>();
      for (const [k, arr] of exhibitsByRelIdx.entries()) {
        contExhibitsByRelIdx.set(k, [...arr]);
      }
      const pairedOnlyExhibits = [...finalContExhibits];

      // Pass-2 deterministic promotion: any exhibit that Pass-1 probes observed stranded alone in
      // Column 1 on the final continuation page with empty Column 2 is promoted outside #columns(2).
      const promotedFigSet = new Set(promotedFullWidthExhibitFigNums ?? []);
      if (promotedFigSet.size > 0 && !layout.isNarrowPortrait) {
        if (continuationBlocks.length === 0) {
          for (let pi = pairedOnlyExhibits.length - 1; pi >= 0; pi -= 1) {
            const cand = pairedOnlyExhibits[pi];
            if (cand && promotedFigSet.has(cand.ex.figNum)) {
              pairedOnlyExhibits.splice(pi, 1);
              trailingFullWidthExhibits.unshift(cand);
            }
          }
        } else {
          for (const [rIdx, arr] of [...contExhibitsByRelIdx.entries()].sort((a, b) => b[0] - a[0])) {
            for (let ai = arr.length - 1; ai >= 0; ai -= 1) {
              const cand = arr[ai];
              if (cand && promotedFigSet.has(cand.ex.figNum)) {
                arr.splice(ai, 1);
                trailingFullWidthExhibits.unshift(cand);
              }
            }
            if (arr.length === 0) {
              contExhibitsByRelIdx.delete(rIdx);
            }
          }
        }
      }

      // Promote any sole trailing exhibit outside #columns(2) as a full-width horizontal side-by-side
      // card so it never strands alone in Column 1 with a 100%-blank right column above Chronological Life Events.
      if (!isSingleFullWidthExhibitOnly && layout.continuationCols === 2 && promotedFigSet.size === 0) {
        if (
          continuationBlocks.length === 0 &&
          pairedOnlyExhibits.length > 1 &&
          pairedOnlyExhibits.length % 2 === 1
        ) {
          const last = pairedOnlyExhibits.pop();
          if (last) trailingFullWidthExhibits.push(last);
        } else if (continuationBlocks.length > 0 && finalContExhibits.length >= 1) {
          const contColWidthPt =
            ((layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - 0.32) * 72) / 2;
          const contCharsPerLine = Math.max(20, Math.floor(contColWidthPt / (layout.bodyFontPt * 0.422)));
          const blockPts = continuationBlocks.map((b) =>
            estimateNarrativeBlockPt(b, contColWidthPt, contCharsPerLine, lineHeightPt, false)
          );
          const totalProsePt = blockPts.reduce((a, b) => a + b, 0);
          const attachedRelIndices = [...contExhibitsByRelIdx.keys()].sort((a, b) => a - b);
          const maxExRelIdx = attachedRelIndices[attachedRelIndices.length - 1];
          const lastAttached = maxExRelIdx !== undefined ? contExhibitsByRelIdx.get(maxExRelIdx) : undefined;
          const proseAfterMaxExPt =
            maxExRelIdx !== undefined ? blockPts.slice(maxExRelIdx + 1).reduce((a, b) => a + b, 0) : 999;
          if (lastAttached && lastAttached.length % 2 === 1 && proseAfterMaxExPt < 96) {
            const tailCandidate = lastAttached[lastAttached.length - 1];
            const exPt = tailCandidate
              ? estimateInlineExhibitPt(
                  tailCandidate.ex,
                  'continuation',
                  layout,
                  contColWidthPt,
                  imageDimensionsByFile
                )
              : 180;
            const totalExPt = finalContExhibits.reduce(
              (sum, it) =>
                sum +
                estimateInlineExhibitPt(it.ex, 'continuation', layout, contColWidthPt, imageDimensionsByFile),
              0
            );
            const shouldPromoteTrailing =
              finalContExhibits.length === 1 ||
              totalProsePt + totalExPt > availHeightPt * 1.82 ||
              totalProsePt < exPt * 1.6;
            if (shouldPromoteTrailing && tailCandidate && maxExRelIdx !== undefined) {
              lastAttached.pop();
              if (lastAttached.length === 0) {
                contExhibitsByRelIdx.delete(maxExRelIdx);
              }
              trailingFullWidthExhibits.push(tailCandidate);
            }
          } else if (finalContExhibits.length === 1) {
            for (const [rIdx, arr] of contExhibitsByRelIdx.entries()) {
              const singleItem = arr[0];
              if (!singleItem) continue;
              const proseAfterPt = blockPts.slice(rIdx + 1).reduce((a, b) => a + b, 0);
              const exPt = estimateInlineExhibitPt(
                singleItem.ex,
                'continuation',
                layout,
                contColWidthPt,
                imageDimensionsByFile
              );
              if (proseAfterPt < 96 || totalProsePt < exPt * 1.5) {
                contExhibitsByRelIdx.delete(rIdx);
                trailingFullWidthExhibits.push(singleItem);
              }
            }
          }
        }
      }

      const remainingInStreamExhibitsCount =
        continuationBlocks.length === 0
          ? pairedOnlyExhibits.length
          : [...contExhibitsByRelIdx.values()].reduce((sum, arr) => sum + arr.length, 0);
      const effectiveContCols = isSingleFullWidthExhibitOnly ? 1 : layout.continuationCols;
      const hasInlineContExhibits = continuationBlocks.length > 0 && remainingInStreamExhibitsCount > 0;
      parts.push(
        `#metadata((kind: "dossier-cont-prose-start", id: "${escapeTypstString(dossier.id)}", cols: ${effectiveContCols})) <kinloom-layout-probe>`
      );

      interface ContStreamItem {
        readonly markup: string;
        readonly floatMarkup?: string | undefined;
        readonly isSticky: boolean;
        readonly isFloat: boolean;
      }
      const streamItems: ContStreamItem[] = [];

      // Pass-2 split for a single prior-page paragraph spilling onto an empty-Col-2 final page:
      // 1) Prefer a clean sentence boundary strictly on the final page.
      // 2) If the spilled tail sits inside a single long sentence with no sentence break on the final page,
      //    split at a natural justified line-end via `#kin-split-justified-para(...)` so Col 1 stays full-width
      //    and zero `LOOSE_JUSTIFIED_LINE` gaps occur.
      let effectiveContBlocks = continuationBlocks;
      let effectiveSplitColBreakIdx: number | undefined;
      let justifiedLastParaSplit:
        | {
            readonly words: readonly { readonly markup: string; readonly chars: number }[];
            readonly targetWordIdx: number;
            readonly firstIndent: boolean;
            readonly hits: string;
          }
        | undefined;
      if (
        layout.continuationCols === 2 &&
        contColBreakIndex === undefined &&
        contBalancedTailStartIndex === undefined &&
        contSplitLastParagraph !== undefined &&
        continuationBlocks.length > 0 &&
        !contExhibitsByRelIdx.has(continuationBlocks.length - 1)
      ) {
        const lastIdx = continuationBlocks.length - 1;
        const lastBlk = continuationBlocks[lastIdx];
        if (lastBlk?.kind === 'paragraph') {
          const splitPair = splitParagraphBlockAtSentenceFraction(lastBlk, contSplitLastParagraph);
          if (splitPair) {
            effectiveContBlocks = [...continuationBlocks.slice(0, lastIdx), splitPair[0], splitPair[1]];
            effectiveSplitColBreakIdx = -1; // Resolved after building streamItems below
          } else {
            const wordTokens = splitParagraphBlockIntoTypstWordTokens(
              lastBlk,
              hitRegistry.emittedEndnoteNums
            );
            if (wordTokens && wordTokens.length >= 6) {
              const clampedFrac = Math.min(0.96, Math.max(0.15, contSplitLastParagraph));
              const spillStartFrac = Math.max(0.12, 2 * clampedFrac - 1);
              const totalWordChars = wordTokens.reduce((sum, tok) => sum + tok.chars, 0);
              const targetChars = Math.max(
                totalWordChars * Math.min(0.95, spillStartFrac + 0.015),
                totalWordChars * clampedFrac
              );
              let accChars = 0;
              let targetWordIdx = Math.max(1, wordTokens.length - 3);
              for (let wi = 0; wi < wordTokens.length - 2; wi += 1) {
                accChars += wordTokens[wi]?.chars ?? 1;
                if (accChars >= targetChars) {
                  targetWordIdx = Math.max(1, wi + 1);
                  break;
                }
              }
              const prevBlk = continuationBlocks[lastIdx - 1];
              const lastIndent =
                prevBlk?.kind === 'paragraph' &&
                !(continuationBlocks.length === 1 && contFirstBlockIsSplitTail);
              const lastScope = `cont-blk:${dossier.id}:${lastIdx}`;
              const lastHits =
                hitRegistry.emitPlaceHits(lastBlk.mentionedPlaceIds, dossier.id, lastScope) +
                hitRegistry.emitPersonMentionHits(lastBlk.mentionedPersonIds, dossier.id, lastScope);
              effectiveContBlocks = continuationBlocks.slice(0, lastIdx);
              justifiedLastParaSplit = {
                words: wordTokens,
                targetWordIdx,
                firstIndent: lastIndent,
                hits: lastHits,
              };
            }
          }
        }
      }

      if (effectiveContBlocks.length === 0 && !justifiedLastParaSplit) {
        const singleExVariant = isSingleFullWidthExhibitOnly ? 'full-width' : 'continuation';
        for (const item of pairedOnlyExhibits) {
          streamItems.push({
            markup: emitInlineExhibitCardTypst(
              resolveEmittedExhibit(item.ex),
              item.rel,
              singleExVariant,
              layout,
              false,
              imageDimensionsByFile,
              hitRegistry.emittedEndnoteNums
            ),
            isSticky: false,
            isFloat: false,
          });
        }
      } else {
        let prevPara = false;
        effectiveContBlocks.forEach((blk, relIdx) => {
          const isSplitTailBlk =
            effectiveSplitColBreakIdx !== undefined && relIdx === effectiveContBlocks.length - 1;
          const indent =
            prevPara &&
            blk.kind === 'paragraph' &&
            !(relIdx === 0 && contFirstBlockIsSplitTail) &&
            !isSplitTailBlk;
          const blkScope = `cont-blk:${dossier.id}:${relIdx}`;
          const blkHits =
            hitRegistry.emitPlaceHits(blk.mentionedPlaceIds, dossier.id, blkScope) +
            hitRegistry.emitPersonMentionHits(blk.mentionedPersonIds, dossier.id, blkScope);
          const nextIsQuote =
            effectiveContBlocks[relIdx + 1]?.kind === 'blockquote' && !contExhibitsByRelIdx.has(relIdx);
          if (isSplitTailBlk) {
            effectiveSplitColBreakIdx = streamItems.length;
          }
          streamItems.push({
            markup: emitNarrativeBlockTypst(
              blk,
              false,
              indent,
              blkHits,
              nextIsQuote,
              hitRegistry.emittedEndnoteNums
            ),
            isSticky: blk.kind === 'heading' || (nextIsQuote && blk.plainText.length <= 230),
            isFloat: false,
          });
          prevPara = blk.kind === 'paragraph';
          const attached = contExhibitsByRelIdx.get(relIdx);
          if (attached) {
            for (const item of attached) {
              const resolvedEx = resolveEmittedExhibit(item.ex);
              streamItems.push({
                markup: emitInlineExhibitCardTypst(
                  resolvedEx,
                  item.rel,
                  'continuation',
                  layout,
                  false,
                  imageDimensionsByFile,
                  hitRegistry.emittedEndnoteNums
                ),
                floatMarkup: emitInlineExhibitCardTypst(
                  resolvedEx,
                  item.rel,
                  'continuation',
                  layout,
                  true,
                  imageDimensionsByFile,
                  hitRegistry.emittedEndnoteNums
                ),
                isSticky: false,
                isFloat: true,
              });
              prevPara = false;
            }
          }
        });
      }

      if (isSingleFullWidthExhibitOnly) {
        parts.push(streamItems.map((it) => it.markup).join('\n'));
      } else if (layout.continuationCols === 2) {
        const dossierIdEsc = escapeTypstString(dossier.id);
        const tailEndProbe = `#metadata((kind: "cont-prose-tail-end", id: "${dossierIdEsc}")) <kinloom-layout-probe>`;
        const wrapWithProbes = (it: ContStreamItem, idx: number, useFloat: boolean): string => {
          const isFloatFlag = useFloat && it.isFloat;
          const itemProbe = `#metadata((kind: "cont-item", id: "${dossierIdEsc}", idx: ${idx}, sticky: ${it.isSticky ? 'true' : 'false'}, isFloat: ${isFloatFlag ? 'true' : 'false'})) <kinloom-layout-probe>`;
          const body = useFloat && it.floatMarkup ? it.floatMarkup : it.markup;
          const isLast = !justifiedLastParaSplit && idx === streamItems.length - 1;
          return isLast ? `${itemProbe}\n${body}\n${tailEndProbe}` : `${itemProbe}\n${body}`;
        };
        const activeColBreakIndex =
          contColBreakIndex !== undefined ? contColBreakIndex : effectiveSplitColBreakIdx;
        const hasValidColBreak =
          !justifiedLastParaSplit &&
          activeColBreakIndex !== undefined &&
          Number.isInteger(activeColBreakIndex) &&
          activeColBreakIndex > 0 &&
          activeColBreakIndex < streamItems.length;
        const hasValidBalancedTailStart =
          !justifiedLastParaSplit &&
          !hasValidColBreak &&
          contBalancedTailStartIndex !== undefined &&
          Number.isInteger(contBalancedTailStartIndex) &&
          contBalancedTailStartIndex > 0 &&
          contBalancedTailStartIndex < streamItems.length;
        if (justifiedLastParaSplit) {
          const headLines = streamItems.map((it, idx) => wrapWithProbes(it, idx, true));
          const lastIdx = streamItems.length;
          const lastItemProbe = `#metadata((kind: "cont-item", id: "${dossierIdEsc}", idx: ${lastIdx}, sticky: false, isFloat: false)) <kinloom-layout-probe>`;
          const contColWIn = roundToThousandth(
            (layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - 0.32) / 2
          );
          const wordsTuple = justifiedLastParaSplit.words.map((w) => `[${w.markup}]`).join(', ');
          const hitsArg = justifiedLastParaSplit.hits ? `, hits: [${justifiedLastParaSplit.hits}]` : '';
          const splitCall = `#kin-split-justified-para((${wordsTuple},), ${justifiedLastParaSplit.targetWordIdx}, ${contColWIn}in, first-indent: ${justifiedLastParaSplit.firstIndent ? 'true' : 'false'}${hitsArg}, probes: ([${lastItemProbe}], [${tailEndProbe}]))`;
          parts.push(`#columns(2, gutter: 0.32in)[\n${[...headLines, splitCall].join('\n')}\n]`);
        } else if (hasValidColBreak) {
          const bodyLines = streamItems.map((it, idx) => {
            // In Typst, a `#colbreak()` immediately following a `#place(top, float: true)` with no
            // intervening in-flow content can collapse into the same column. Keep an exhibit
            // immediately preceding `activeColBreakIndex` in-flow so it stays anchored in Col 1
            // and `#colbreak()` cleanly starts Col 2 with the next item.
            const useFloat = idx < activeColBreakIndex && !(idx === activeColBreakIndex - 1 && it.isFloat);
            const wrapped = wrapWithProbes(it, idx, useFloat);
            return idx === activeColBreakIndex ? `#colbreak()\n${wrapped}` : wrapped;
          });
          parts.push(`#columns(2, gutter: 0.32in)[\n${bodyLines.join('\n')}\n]`);
        } else if (hasValidBalancedTailStart) {
          const headLines = streamItems
            .slice(0, contBalancedTailStartIndex)
            .map((it, idx) => wrapWithProbes(it, idx, true));
          const tailLines = streamItems
            .slice(contBalancedTailStartIndex)
            .map((it, offset) => wrapWithProbes(it, contBalancedTailStartIndex + offset, false));
          parts.push(`#columns(2, gutter: 0.32in)[\n${headLines.join('\n')}\n]`);
          parts.push(`#kin-balance-tail(2, gutter: 0.32in)[\n${tailLines.join('\n')}\n]`);
        } else {
          const itemsTuple = streamItems
            .map((it, idx) => `[\n${wrapWithProbes(it, idx, false)}\n]`)
            .join(', ');
          const stickyTuple = streamItems.map((it) => (it.isSticky ? 'true' : 'false')).join(', ');
          const floatItemsArg = hasInlineContExhibits
            ? `, float-items: (${streamItems.map((it, idx) => `[\n${wrapWithProbes(it, idx, true)}\n]`).join(', ')},), is-float-flags: (${streamItems.map((it) => (it.isFloat ? 'true' : 'false')).join(', ')},)`
            : '';
          const hasEventsOrFullWidthBelow =
            overflowEvents.length > 0 ||
            spillStubLedgerToContinuation ||
            trailingFullWidthExhibits.length > 0;
          const contColWIn = roundToThousandth(
            (layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - 0.32) / 2
          );
          let lastParaSplitArgs = '';
          if (
            hasEventsOrFullWidthBelow &&
            effectiveContBlocks.length > 0 &&
            streamItems.length > 0 &&
            !streamItems[streamItems.length - 1]?.isFloat &&
            !contExhibitsByRelIdx.has(effectiveContBlocks.length - 1)
          ) {
            const lastBlk = effectiveContBlocks[effectiveContBlocks.length - 1];
            const prevBlk = effectiveContBlocks[effectiveContBlocks.length - 2];
            if (lastBlk?.kind === 'paragraph') {
              const sents = splitParagraphBlockIntoTypstSentences(lastBlk, hitRegistry.emittedEndnoteNums);
              const words = splitParagraphBlockIntoTypstWordTokens(lastBlk, hitRegistry.emittedEndnoteNums);
              if ((sents && sents.length >= 2) || (words && words.length >= 6)) {
                const lastIdx = streamItems.length - 1;
                const lastItemProbe = `#metadata((kind: "cont-item", id: "${dossierIdEsc}", idx: ${lastIdx}, sticky: false, isFloat: false)) <kinloom-layout-probe>`;
                const lastIndent =
                  prevBlk?.kind === 'paragraph' &&
                  !(effectiveContBlocks.length === 1 && contFirstBlockIsSplitTail);
                const lastHits =
                  hitRegistry.emitPlaceHits(lastBlk.mentionedPlaceIds, dossier.id) +
                  hitRegistry.emitPersonMentionHits(lastBlk.mentionedPersonIds, dossier.id);
                const sentArg =
                  sents && sents.length >= 2
                    ? `, last-para-sentences: (${sents.map((s) => `([${s.markup}], ${s.chars})`).join(', ')},)`
                    : '';
                const wordsArg =
                  words && words.length >= 6
                    ? `, last-para-words: (${words.map((w) => `[${w.markup}]`).join(', ')},)`
                    : '';
                lastParaSplitArgs = `${sentArg}${wordsArg}, col-w: ${contColWIn}in, last-para-indent: ${lastIndent ? 'true' : 'false'}${lastHits ? `, last-para-hits: [${lastHits}]` : ''}, last-para-probes: ([${lastItemProbe}], [${tailEndProbe}])`;
              }
            }
          }
          const topMarginIn = roundToThousandth(layout.topMarginIn);
          const bottomMarginIn = roundToThousandth(layout.bottomMarginIn);
          const contColWidthPt =
            ((layout.pageWidthIn - layout.innerMarginIn - layout.outerMarginIn - 0.32) * 72) / 2;
          const contCharsPerLine = Math.max(20, Math.floor(contColWidthPt / (layout.bodyFontPt * 0.422)));
          let estContStreamPt = 0;
          for (const blk of effectiveContBlocks) {
            estContStreamPt += estimateNarrativeBlockPt(
              blk,
              contColWidthPt,
              contCharsPerLine,
              lineHeightPt,
              false
            );
          }
          for (const arr of contExhibitsByRelIdx.values()) {
            for (const item of arr) {
              estContStreamPt += estimateInlineExhibitPt(
                item.ex,
                'continuation',
                layout,
                contColWidthPt,
                imageDimensionsByFile
              );
            }
          }
          if (estContStreamPt > availHeightPt * 1.95) {
            parts.push(
              `#kin-flow-multipage-2col(gutter: 0.32in, (${itemsTuple},), keep-with-next-flags: (${stickyTuple},), flow-id: "${escapeTypstString(dossier.id)}", top-margin: ${topMarginIn}in, bottom-margin: ${bottomMarginIn}in, has-events-below: ${hasEventsOrFullWidthBelow ? 'true' : 'false'}${floatItemsArg}${lastParaSplitArgs})`
            );
          } else {
            parts.push(
              `#kin-flow-cols(2, gutter: 0.32in, (${itemsTuple},), keep-with-next-flags: (${stickyTuple},), flow-id: "${escapeTypstString(dossier.id)}", top-margin: ${topMarginIn}in, bottom-margin: ${bottomMarginIn}in, has-events-below: ${hasEventsOrFullWidthBelow ? 'true' : 'false'}${floatItemsArg}${lastParaSplitArgs})`
            );
          }
        }
      } else {
        parts.push(streamItems.map((it) => it.markup).join('\n'));
      }

      parts.push(
        `#metadata((kind: "dossier-cont-prose-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
      );

      for (const trailingItem of trailingFullWidthExhibits) {
        parts.push(
          emitInlineExhibitCardTypst(
            resolveEmittedExhibit(trailingItem.ex),
            trailingItem.rel,
            'full-width',
            layout,
            false,
            imageDimensionsByFile,
            hitRegistry.emittedEndnoteNums
          )
        );
      }
    }

    if (overflowEvents.length > 0) {
      parts.push(
        `#metadata((kind: "dossier-events-start", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
      );
      const evHead =
        openerEvents.length === 0 ? 'Chronological Life Events' : 'Chronological Life Events (continued)';
      parts.push(emitEventsTableTypst(overflowEvents, evHead, layout, dossier.id, hitRegistry, true));
      parts.push(
        `#metadata((kind: "dossier-events-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
      );
    }

    if (spillStubLedgerToContinuation) {
      parts.push(
        `#metadata((kind: "dossier-stub-start", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
      );
      const contStubLines: string[] = [];
      emitStubLedgerBlock(contStubLines);
      if (contStubLines.length > 0) {
        parts.push(contStubLines.join('\n'));
      }
      parts.push(
        `#metadata((kind: "dossier-stub-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
      );
    }

    parts.push(`#cont-banner-state.update(none)`);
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
      hitRegistry,
      undefined,
      imageDimensionsByFile
    );
    if (platesMarkup) {
      parts.push(platesMarkup);
    }
  }

  parts.push(
    `#metadata((kind: "dossier-end", id: "${escapeTypstString(dossier.id)}")) <kinloom-layout-probe>`
  );
  parts.push(`#metadata(none) <${pEndLbl}>`);
  parts.push(`#metadata("${escapeTypstString(pEndLbl)}")<kin-pend>`);
  return parts.join('\n');
}

function emitChapter(
  chapter: BookIrChapter,
  layout: TrimLayoutConfig,
  hitRegistry: HitAnchorRegistry,
  isFirstBodySection: boolean,
  volumeNumber: number,
  personLocations: ReadonlyMap<string, PersonVolumeLocation>,
  resolveMediaPath?: ((mediaFile: string) => string | null) | undefined,
  openerBudgetScaleByPersonId?: Readonly<Record<string, number>> | undefined,
  openerRailBudgetScaleByPersonId?: Readonly<Record<string, number>> | undefined,
  contColBreakIndexByPersonId?: Readonly<Record<string, number>> | undefined,
  imageDimensionsByFile?: Readonly<Record<string, { readonly widthPx: number; readonly heightPx: number }>>,
  promotedFullWidthExhibitFigNumsByPersonId?: Readonly<Record<string, readonly number[]>> | undefined,
  contBalancedTailStartIndexByPersonId?: Readonly<Record<string, number>> | undefined,
  contSplitLastParagraphByPersonId?: Readonly<Record<string, number>> | undefined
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
  parts.push(`#metadata(("blind", none)) <kin-pmeta>`);
  parts.push(`#metadata(none) <${chLbl}>`);
  parts.push(
    `#metadata((kind: "page-section", section: "chapter-opener", id: "${escapeTypstString(chLbl)}")) <kinloom-layout-probe>`
  );
  parts.push(`#set-sec("${escapeTypstString(chapter.title)}")`);

  const totalChapterPeople = chapter.people.length;
  const openerTopSink = layout.isCompactHeight
    ? totalChapterPeople > 27
      ? '0.26in'
      : '0.42in'
    : totalChapterPeople > 36
      ? '0.42in'
      : layout.isTallPortrait && totalChapterPeople <= 12
        ? '1.62in'
        : '1.08in';
  const chapterTitlePt = layout.isNarrowPortrait ? '20pt' : layout.isCompactHeight ? '22.5pt' : '26.5pt';
  parts.push(`#pad(top: ${openerTopSink})[`);
  parts.push(`  #align(center)[`);
  parts.push(`    #text(size: 8.2pt, tracking: 0.22em, fill: kicker)[CHAPTER ${escapeTypst(roman)}]`);
  parts.push(`    #v(${totalChapterPeople > 36 ? '5pt' : '7pt'})`);
  // Wrap `#heading` inside `#block(width: 84%)` (never `#par[...]`) for balanced multi-line chapter titles.
  parts.push(
    `    #block(width: 84%)[#heading(level: 1, outlined: true)[#text(size: ${chapterTitlePt}, fill: navy)[${bindTrailingParentheticalMarkup(escapeTypst(chapter.title))}]]]`
  );
  parts.push(`    #v(${totalChapterPeople > 36 ? '6pt' : '9pt'})`);
  parts.push(`    #orn-diamond-rule()`);
  parts.push(`    #v(${totalChapterPeople > 36 ? '5pt' : '7pt'})`);
  parts.push(
    `    #par(justify: false, leading: 0.48em)[#text(size: ${layout.isNarrowPortrait ? '9.8pt' : '10.8pt'}, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(subtitle)}]]`
  );
  parts.push(`  ]`);
  parts.push(`  #v(${layout.isCompactHeight ? '10pt' : totalChapterPeople > 36 ? '14pt' : '24pt'})`);
  parts.push(`  #line(length: 100%, stroke: 0.6pt + rule)`);
  parts.push(`  #v(5pt)`);
  parts.push(
    `  #text(size: 7.1pt, tracking: 0.14em, fill: kicker)[BIOGRAPHICAL DOSSIERS IN THIS CHAPTER (${escapeTypst(pluralize(totalChapterPeople, 'INDIVIDUAL').toUpperCase())})]`
  );
  parts.push(`  #v(6pt)`);

  // Show ALL chapter dossiers dynamically across the directory grid (no arbitrary 45-dossier cap)
  const shownPeople = chapter.people;
  const numCols = Math.min(layout.rosterCols, Math.max(1, shownPeople.length));
  const rCols = Array.from({ length: numCols }, () => '1fr').join(', ');
  const isDenseRoster = shownPeople.length > 60;
  const isMediumRoster = shownPeople.length > 36;
  const namePt = isDenseRoster ? '7.0pt' : isMediumRoster ? '7.4pt' : '8.0pt';
  const lifePt = isDenseRoster ? '6.4pt' : isMediumRoster ? '6.8pt' : '7.3pt';
  const folioPt = isDenseRoster ? '7.0pt' : isMediumRoster ? '7.4pt' : '7.9pt';
  const rowBelowPt = isDenseRoster
    ? '2.3pt'
    : isMediumRoster
      ? '3.1pt'
      : layout.isCompactHeight && shownPeople.length > 18
        ? '4.0pt'
        : '5.3pt';
  const colGutterPt = numCols >= 3 && isMediumRoster ? '11pt' : '16pt';
  const maxSinglePagePerCol = layout.isCompactHeight ? 24 : 40;

  if (shownPeople.length > 0) {
    const formatRosterRow = (p: BookIrPersonDossier): string => {
      const pLbl = safeLabelId('pstart', p.id);
      const shortLife = p.lifespan.replace('Dates unknown', 'n.d.');
      const rosterPrefix = p.registerNumber ? `${formatDisplayRegisterNumber(p.registerNumber)} ` : '';
      return (
        `      #block(above: 0pt, below: ${rowBelowPt}, width: 100%)[#{` +
        ` set par(justify: false, leading: 0.38em, first-line-indent: 0pt, hanging-indent: 10pt);` +
        ` set text(hyphenate: false);` +
        ` let entry = kin-ps-map.at("${pLbl}", default: none);` +
        ` let pg = if entry != none { str(entry.pg) } else { "" };` +
        ` let row = grid(columns: (1fr, auto), column-gutter: 4pt, align: (left + bottom, right + bottom),` +
        `   box(width: 100%)[#text(size: ${namePt}, fill: ink)[${escapeTypst(rosterPrefix + p.displayName)}] #box[#text(size: ${lifePt}, style: "italic", fill: muted)[(${escapeTypst(shortLife)})]]#h(5pt, weak: true)#box(width: 1fr, align(right, repeat(text(size: ${lifePt}, fill: rule)[#h(1.6pt).])))],` +
        `   text(font: serif-font, size: ${folioPt}, weight: "semibold", number-width: "tabular", fill: navy)[#pg],` +
        ` );` +
        ` if entry != none { link(entry.loc)[#row] } else { row }` +
        ` }]`
      );
    };

    const perCol = Math.ceil(shownPeople.length / numCols);
    parts.push(`  #context {`);
    parts.push(`    let kin-ps-map = kin-build-single-map(query(<kin-pstart>))`);
    if (perCol <= maxSinglePagePerCol) {
      // Column-major chronological ordering so readers scan top-to-bottom down col 1, then col 2, then col 3
      parts.push(`    grid(columns: (${rCols}), column-gutter: ${colGutterPt}, align: left + top,`);
      for (let c = 0; c < numCols; c += 1) {
        const colSlice = shownPeople.slice(c * perCol, (c + 1) * perCol);
        parts.push(`      [\n${colSlice.map(formatRosterRow).join('\n')}\n      ],`);
      }
      parts.push(`    )`);
    } else {
      // Very large chapter: flow across columns naturally without truncation
      parts.push(
        `    columns(${numCols}, gutter: ${colGutterPt})[\n${shownPeople.map(formatRosterRow).join('\n')}\n    ]`
      );
    }
    parts.push(`  }`);
  }
  parts.push(`]`);

  if (chapter.errataEntries && chapter.errataEntries.length > 0) {
    parts.push(emitErrataTableSection(chapter.title, chapter.errataEntries));
  }

  // Group consecutive Tier-2 `living_minimal` units onto shared flowing spreads (NEVER one blank page per living unit),
  // while deceased inline partners (#5a) and full dossiers open cleanly immediately after.
  let idx = 0;
  while (idx < chapter.people.length) {
    const cur = chapter.people[idx];
    if (!cur) break;
    if (cur.entryKind === 'living_minimal') {
      const livingRun: BookIrPersonDossier[] = [cur];
      let j = idx + 1;
      while (j < chapter.people.length && chapter.people[j]?.entryKind === 'living_minimal') {
        const nextLiving = chapter.people[j];
        if (!nextLiving) break;
        livingRun.push(nextLiving);
        j += 1;
      }
      parts.push(emitSharedSpreadLivingUnits(livingRun, chapter.title, layout));
      idx = j;
      continue;
    }

    parts.push(
      emitPersonDossier(
        cur,
        chapter.title,
        layout,
        hitRegistry,
        volumeNumber,
        personLocations,
        resolveMediaPath,
        openerBudgetScaleByPersonId?.[cur.id] ?? 1.0,
        openerRailBudgetScaleByPersonId?.[cur.id],
        contColBreakIndexByPersonId?.[cur.id],
        imageDimensionsByFile,
        promotedFullWidthExhibitFigNumsByPersonId?.[cur.id],
        contBalancedTailStartIndexByPersonId?.[cur.id],
        contSplitLastParagraphByPersonId?.[cur.id]
      )
    );
    idx += 1;
  }

  return parts.join('\n');
}

function emitSharedSpreadLivingUnits(
  units: readonly BookIrPersonDossier[],
  chapterTitle: string,
  layout: TrimLayoutConfig
): string {
  if (units.length === 0) return '';
  const out: string[] = [];
  out.push(`#pagebreak(weak: true)`);
  out.push(`#set-sec("${escapeTypstString(chapterTitle)}")`);
  out.push(
    `#metadata((kind: "page-section", section: "living-spread", id: "living-${escapeTypstString(units[0]?.id ?? 'run')}")) <kinloom-layout-probe>`
  );
  out.push(
    `#block(sticky: true, above: 0pt, below: 8pt, width: 100%)[` +
      `#text(size: 7.1pt, tracking: 0.14em, fill: kicker)[LIVING FAMILY HOUSEHOLDS · MINIMAL KINSHIP UNITS]` +
      `#v(2.5pt)#line(length: 100%, stroke: 0.5pt + rule)]`
  );

  const cards = units.map((unit) => {
    const pLbl = safeLabelId('pstart', unit.id);
    const reg = unit.registerNumber ?? (unit.dossierNumber ? String(unit.dossierNumber) : '');
    const displayReg = formatDisplayRegisterNumber(reg);
    const regProbe = reg ? `, register: "${escapeTypstString(reg)}"` : '';
    const genSuffix = unit.generationRoman ? ` · Gen. ${unit.generationRoman}` : '';
    const unitMeta = (displayReg ? `${displayReg} · ` : '') + unit.lifespan + genSuffix;
    const spouses = unit.kinship?.spouses ?? [];
    const children = unit.kinship?.children ?? [];

    const fmtSpouse = (sp: BookIrKinLink): string => {
      const regTag = sp.registerNumber ? ` (${formatDisplayRegisterNumber(sp.registerNumber)})` : '';
      const spanTag = sp.lifespan ? ` (${sp.lifespan})` : '';
      return `${sp.displayName}${spanTag}${regTag}`;
    };
    const fmtChild = (ch: BookIrKinLink, cIdx: number): string => {
      const num = ch.numeral ?? `${toRomanLower(cIdx + 1)}.`;
      const regTag = ch.registerNumber ? ` [${formatDisplayRegisterNumber(ch.registerNumber)}]` : '';
      const spanTag = ch.lifespan ? ` (${ch.lifespan})` : '';
      return `${num} ${ch.displayName}${spanTag}${regTag}`;
    };

    const cardLines: string[] = [
      `#block(breakable: false, fill: mat, stroke: (left: 1.5pt + gold, top: 0.35pt + rule-soft, right: 0.35pt + rule-soft, bottom: 0.35pt + rule-soft), inset: (x: 7.5pt, y: 5.5pt), width: 100%, above: 0pt, below: 6.5pt)[`,
      `  #metadata(none) <${pLbl}>`,
      `  #metadata("${escapeTypstString(pLbl)}")<kin-pstart>`,
      ...(displayReg ? [`  #set-reg("${escapeTypstString(displayReg)}")`] : []),
      `  #metadata((kind: "living-unit", id: "${escapeTypstString(unit.id)}", name: "${escapeTypstString(unit.displayName)}"${regProbe})) <kinloom-layout-probe>`,
      `  #par(first-line-indent: 0pt, justify: false, leading: 0.38em, spacing: 2.2pt)[` +
        `#text(size: 9.0pt, weight: "bold", fill: navy)[${escapeTypst(unit.displayName)}] ` +
        `#text(size: 7.8pt, style: "italic", fill: muted)[(${escapeTypst(unitMeta)})]]`,
    ];

    if (unit.continuationCitation) {
      cardLines.push(
        `  #par(first-line-indent: 0pt, justify: false, leading: 0.36em, spacing: 2pt)[` +
          `#text(size: 7.3pt, style: "italic", fill: kicker)[${escapeTypst(unit.continuationCitation)}]]`
      );
    }
    if (spouses.length > 0) {
      const spTxt = spouses.map(fmtSpouse).join('; ');
      cardLines.push(
        `  #par(first-line-indent: 0pt, justify: false, leading: 0.38em, spacing: 2pt)[` +
          `#text(size: 7.6pt, fill: ink)[#strong[${spouses.length === 1 ? 'Spouse' : 'Spouses'}:] ${escapeTypst(spTxt)}]]`
      );
    }
    if (children.length > 0) {
      const chTxt = children.map(fmtChild).join('; ');
      cardLines.push(
        `  #par(first-line-indent: 0pt, justify: false, leading: 0.38em, spacing: 0pt)[` +
          `#text(size: 7.5pt, fill: ink)[#strong[${children.length === 1 ? 'Child' : 'Children'}:] ${escapeTypst(chTxt)}]]`
      );
    }
    cardLines.push(`]`);
    return `[${cardLines.join('\n')}]`;
  });

  const cols = layout.isNarrowPortrait || units.length === 1 ? 1 : 2;
  if (cols === 1) {
    out.push(cards.map((c) => c.slice(1, -1)).join('\n'));
  } else {
    out.push(`#kin-flow-cols(${cols}, gutter: 0.26in, (${cards.join(', ')},))`);
  }
  return out.join('\n');
}

function emitErrataTableSection(chapterTitle: string, errataEntries: readonly BookIrErratumEntry[]): string {
  const rows = errataEntries.map((entry) => {
    const volRef = `Vol. ${formatVolumeRoman(entry.priorVolumeNumber)} (${entry.priorEditionYear})`;
    return (
      `  [#text(size: 8.0pt, weight: "bold", fill: navy)[${escapeTypst(formatDisplayRegisterNumber(entry.registerNumber))}]], ` +
      `[#text(size: 7.6pt, style: "italic", fill: muted)[${escapeTypst(volRef)}]], ` +
      `[#text(size: 8.1pt, weight: "semibold", fill: ink)[${escapeTypst(entry.displayName)}]], ` +
      `[#text(size: 7.8pt, fill: ink)[${escapeTypst(entry.changes.join('; '))}]],`
    );
  });

  return [
    `#pagebreak(weak: true)`,
    `#set-sec("${escapeTypstString(chapterTitle)}")`,
    `#section-header([Additions & Corrections], subtitle-txt: [Documented updates to previously printed register entries], outlined: false)`,
    `#table(`,
    `  columns: (auto, auto, 1.1fr, 1.8fr),`,
    `  inset: (x: 4pt, y: 4.5pt),`,
    `  align: (left + top, left + top, left + top, left + top),`,
    `  stroke: (_, y) => (top: none, bottom: 0.45pt + rule-soft),`,
    `  table.header(`,
    `    text(size: 6.5pt, tracking: 0.12em, fill: muted)[REG. NO.],`,
    `    text(size: 6.5pt, tracking: 0.12em, fill: muted)[PRIOR EDITION],`,
    `    text(size: 6.5pt, tracking: 0.12em, fill: muted)[INDIVIDUAL],`,
    `    text(size: 6.5pt, tracking: 0.12em, fill: muted)[CORRECTION],`,
    `  ),`,
    ...rows,
    `)`,
  ].join('\n');
}

interface FlowSectionItem {
  readonly markup: string;
  readonly isStickyHeader?: boolean | undefined;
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
  parts.push(`#reg-state.update("")`);
  const isFinalVolume = volume.volumeNumber === volume.totalVolumes;
  let pendingTransition = needsBodyTransition;

  const emitSectionPageStart = (): string => {
    if (pendingTransition) {
      pendingTransition = false;
      return emitBodyTransitionHeader();
    }
    return `#pagebreak()`;
  };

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
      'sec-plates',
      options.imageDimensionsByFile
    );
    if (gallerySection) {
      parts.push(
        needsBodyTransition && parts.length === 1
          ? gallerySection.replace(/^#pagebreak\(\)\n/, '')
          : gallerySection
      );
    }
  }

  // 2. Historical Place Gazetteer (native multi-column flow, side-by-side thumbnails, page-exact See pp. X–Y)
  const atlas = volume.migrationAtlasByTrim?.[layout.preset] ?? ir.migrationAtlasByTrim?.[layout.preset];
  if (isFinalVolume && ir.gazetteer.length > 0) {
    const gazColWIn = (liveWidthIn - (layout.gazetteerCols - 1) * 0.26) / layout.gazetteerCols;
    const useSideThumb = !layout.isNarrowPortrait && gazColWIn >= 2.75;
    const sideThumbW = gazColWIn < 3.15 ? '0.96in' : '1.12in';
    const sideThumbH = gazColWIn < 3.15 ? '0.74in' : '0.84in';

    const gazItems: FlowSectionItem[] = ir.gazetteer.map((place) => {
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

      // Combine batched <kin-plhit> place hits with pstart fallback ONLY for linked dossiers without a fine-grained anchor
      const placeKey = hitRegistry.placeKeyByPlaceId.get(place.id) ?? '';
      const coveredSourcePids = hitRegistry.placeHitSourcePersonsByPlaceId.get(place.id) ?? new Set<string>();
      const fallbackPersonStarts = [
        ...new Set(
          (place.linkedPersonIds ?? [])
            .filter((pid) => !coveredSourcePids.has(pid))
            .map((pid) => safeLabelId('pstart', pid))
        ),
      ].map((l) => `"${l}"`);
      const hasAnyRefs = placeKey !== '' || fallbackPersonStarts.length > 0;
      const fallbackTuple = fallbackPersonStarts.length > 0 ? `(${fallbackPersonStarts.join(', ')},)` : `()`;

      const cardLines: string[] = [];
      cardLines.push(
        `#block(above: 0pt, below: 8pt, width: 100%)[#box(width: 100%, inset: (top: 5pt), stroke: (top: 0.45pt + rule))[`
      );
      cardLines.push(`  #metadata(none) <${gazLbl}>`);
      cardLines.push(`  #metadata("${escapeTypstString(gazLbl)}")<kin-gaz>`);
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
      const thumbArArg = formatTightArtArArg(place.thumbnailFile, options.imageDimensionsByFile, 1.33);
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
        if (hasAnyRefs) {
          rightPieces.push(`#kin-gazetteer-refs(kin-pl-hits, kin-ps-map, "${placeKey}", ${fallbackTuple})`);
        }
        cardLines.push(
          `  #v(3.5pt)#grid(columns: (auto, 1fr), column-gutter: 8pt, align: (left + top, left + top),` +
            ` box(fill: mat, stroke: 0.45pt + badge-border, inset: 3pt)[#kin-tight-art("${safeThumb}", ${sideThumbW}, ${sideThumbH}, frame-inset: 1pt, crop: ${thumbCropExpr}${thumbArArg})],` +
            ` [${rightPieces.join('\n')}])`
        );
      } else {
        if (resolvedThumb) {
          const safeThumb = escapeTypstPathLiteral(resolvedThumb);
          const stackedAlign = layout.isNarrowPortrait ? 'left' : 'center';
          const stackedMaxW = layout.isNarrowPortrait ? '1.65in' : '100%';
          const stackedMaxH = layout.isNarrowPortrait ? '1.04in' : '0.88in';
          cardLines.push(
            `  #v(3.5pt)#align(${stackedAlign})[#box(fill: mat, stroke: 0.45pt + badge-border, inset: 3.5pt)[#kin-tight-art("${safeThumb}", ${stackedMaxW}, ${stackedMaxH}, frame-inset: 1pt, crop: ${thumbCropExpr}${thumbArArg})]]`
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
        if (hasAnyRefs) {
          cardLines.push(`  #kin-gazetteer-refs(kin-pl-hits, kin-ps-map, "${placeKey}", ${fallbackTuple})`);
        }
      }
      cardLines.push(`]]`);
      return { markup: cardLines.join('\n') };
    });

    const hasAtlas = Boolean(isFinalVolume && atlas && atlas.stopCount > 0 && atlas.svg.length > 0);
    const gazSub = hasAtlas
      ? `[${escapeTypst(pluralize(ir.gazetteer.length, 'documented locality', 'documented localities'))} · Numbered markers (1–${atlas?.stopCount}) correspond to the Migration Atlas#kin-page-ref("sec-atlas", before: [\u00A0(], after: [)])]`
      : `[${escapeTypst(pluralize(ir.gazetteer.length, 'documented locality', 'documented localities'))}]`;

    parts.push(emitSectionPageStart());
    parts.push(
      `#metadata((kind: "page-section", section: "gazetteer", cols: ${layout.gazetteerCols})) <kinloom-layout-probe>`
    );
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-gazetteer>`);
    parts.push(`#set-sec("Place Gazetteer")`);
    parts.push(`#cont-banner-state.update((kind: "section", title: "Historical Place Gazetteer", meta: ""))`);
    parts.push(`#section-header([Historical Place Gazetteer], subtitle-txt: ${gazSub})`);
    if (gazItems.length > 24 && layout.gazetteerCols > 1) {
      parts.push(
        `#context {\n  let kin-pl-hits = kin-build-hit-map(query(<kin-plhit>))\n  let kin-ps-map = kin-build-single-map(query(<kin-pstart>))\n  columns(${layout.gazetteerCols}, gutter: 0.26in)[\n${gazItems.map((it) => it.markup).join('\n')}\n  ]\n}`
      );
    } else {
      const gazTuple = gazItems.map((it) => `[\n${it.markup}\n]`).join(', ');
      parts.push(
        `#context {\n  let kin-pl-hits = kin-build-hit-map(query(<kin-plhit>))\n  let kin-ps-map = kin-build-single-map(query(<kin-pstart>))\n  kin-flow-cols(${layout.gazetteerCols}, gutter: 0.26in, (${gazTuple},))\n}`
      );
    }
    parts.push(`#cont-banner-state.update(none)`);
  }

  // 3. Regional Migration Atlas SVG Map
  if (isFinalVolume && atlas && atlas.stopCount > 0 && atlas.svg.length > 0) {
    parts.push(emitSectionPageStart());
    parts.push(`#metadata((kind: "page-section", section: "atlas")) <kinloom-layout-probe>`);
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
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

  // 4. Scholarly Source Citations & Provenance Endnotes (native multi-column flow + state continuation banner)
  if (isFinalVolume && ir.endnotes.length > 0) {
    const maxNoteIndex = ir.endnotes.reduce((max, n) => Math.max(max, n.index), 0);
    const noteNumColPt = maxNoteIndex >= 1000 ? 24 : maxNoteIndex >= 100 ? 20 : 17;
    const noteHangPt = noteNumColPt + 4;
    const noteItems: FlowSectionItem[] = ir.endnotes.map((note) => {
      const noteLbl = safeLabelId('endnote', String(note.index));
      const plainText = note.formattedText ?? [note.title, note.author, note.date].filter(Boolean).join('. ');
      const richBody = renderCitationHtmlToTypst(note.formattedHtml, plainText);
      const markup = [
        `#block(above: 0pt, below: 5.5pt, width: 100%)[`,
        `  #metadata(none) <${noteLbl}>`,
        `  #par(hanging-indent: ${noteHangPt}pt, first-line-indent: 0pt, justify: false, leading: 0.44em)[` +
          `#box(width: ${noteNumColPt}pt)[#align(right)[#text(size: 8.1pt, weight: "bold", fill: navy)[${note.index}.]]]` +
          `#h(4pt)#text(size: 8.1pt, fill: ink, hyphenate: false)[${richBody}]]`,
        `]`,
      ].join('\n');
      return { markup };
    });

    parts.push(emitSectionPageStart());
    parts.push(
      `#metadata((kind: "page-section", section: "endnotes", cols: ${layout.endnoteCols})) <kinloom-layout-probe>`
    );
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-endnotes>`);
    parts.push(`#set-sec("Source Endnotes")`);
    parts.push(
      `#cont-banner-state.update((kind: "section", title: "Source Citations & Provenance Endnotes", meta: ""))`
    );
    parts.push(
      `#section-header([Source Citations & Provenance Endnotes], subtitle-txt: [${escapeTypst(pluralize(ir.endnotes.length, 'archival source & documentary citation'))} formatted to scholarly genealogical standards])`
    );
    if (noteItems.length > 24 && layout.endnoteCols > 1) {
      parts.push(
        `#columns(${layout.endnoteCols}, gutter: 0.30in)[\n${noteItems.map((it) => it.markup).join('\n')}\n]`
      );
    } else {
      const noteTuple = noteItems.map((it) => `[\n${it.markup}\n]`).join(', ');
      parts.push(`#kin-flow-cols(${layout.endnoteCols}, gutter: 0.30in, (${noteTuple},))`);
    }
    parts.push(`#cont-banner-state.update(none)`);
  }

  // 4b. Compact Living Family Connections Ledger (Private Family Editions ONLY; strictly Tier 2 minimal fields)
  const livingLedgerEntries =
    isFinalVolume && ir.edition === 'private' ? (volume.livingLedger ?? ir.livingLedger ?? []) : [];
  if (livingLedgerEntries.length > 0) {
    const livingCols = layout.isNarrowPortrait ? 1 : 2;
    const formatLivingKinList = (links: readonly BookIrKinLink[]): string =>
      links
        .map((k) => {
          const span = k.lifespan ? ` #text(size: 7.1pt, fill: muted)[(${escapeTypst(k.lifespan)})]` : '';
          const ref =
            k.inScope && !k.isLiving
              ? ` #kin-person-ref-map(kin-ps-map, "${safeLabelId('pstart', k.personId)}")`
              : '';
          return `#box[${escapeTypst(k.displayName)}${span}${ref}]`;
        })
        .join(', ');

    const livingItems: FlowSectionItem[] = livingLedgerEntries.map((entry) => {
      const lbl = safeLabelId('living', entry.id);
      const yrPart =
        entry.birthYear !== null ? ` #text(size: 7.5pt, fill: muted)[(b. ${entry.birthYear})]` : '';
      const genPart = entry.generationRoman
        ? ` #text(size: 6.8pt, tracking: 0.08em, fill: kicker)[GEN ${escapeTypst(entry.generationRoman)}]`
        : '';
      const relLines: string[] = [];
      if (entry.parents.length > 0) {
        relLines.push(`#emph[Parents:] ${formatLivingKinList(entry.parents)}`);
      }
      if (entry.spouses.length > 0) {
        relLines.push(
          `#emph[${entry.spouses.length === 1 ? 'Spouse' : 'Spouses'}:] ${formatLivingKinList(entry.spouses)}`
        );
      }
      if (entry.children.length > 0) {
        relLines.push(
          `#emph[${entry.children.length === 1 ? 'Child' : 'Children'}:] ${formatLivingKinList(entry.children)}`
        );
      }
      const relBlock =
        relLines.length > 0
          ? `\\\n#text(size: 7.4pt, fill: ink, hyphenate: false)[${relLines.join(' · ')}]`
          : '';
      return {
        markup: [
          `#block(breakable: false, above: 0pt, below: 5.5pt, inset: (bottom: 4pt), stroke: (bottom: 0.35pt + rule-soft), width: 100%)[`,
          `  #metadata(none) <${lbl}>`,
          `  #metadata("${escapeTypstString(lbl)}")<kin-living>`,
          `  #par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.2pt, weight: "semibold", fill: navy, hyphenate: false)[${escapeTypst(entry.displayName)}]${yrPart}${genPart}${relBlock}]`,
          `]`,
        ].join('\n'),
      };
    });

    parts.push(emitSectionPageStart());
    parts.push(
      `#metadata((kind: "page-section", section: "living-ledger", cols: ${livingCols})) <kinloom-layout-probe>`
    );
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-living-connections>`);
    parts.push(`#set-sec("Living Family Connections")`);
    parts.push(`#cont-banner-state.update((kind: "section", title: "Living Family Connections", meta: ""))`);
    parts.push(
      `#section-header([Living Family Connections], subtitle-txt: [${escapeTypst(pluralize(livingLedgerEntries.length, 'living family member'))} · Names, birth years, and kinship ties only])`
    );
    if (livingItems.length > 24 && livingCols > 1) {
      parts.push(
        `#context {\n  let kin-ps-map = kin-build-single-map(query(<kin-pstart>))\n  columns(${livingCols}, gutter: 0.28in)[\n${livingItems.map((it) => it.markup).join('\n')}\n  ]\n}`
      );
    } else {
      const tuple = livingItems.map((it) => `[\n${it.markup}\n]`).join(', ');
      parts.push(
        `#context {\n  let kin-ps-map = kin-build-single-map(query(<kin-pstart>))\n  kin-flow-cols(${livingCols}, gutter: 0.28in, (${tuple},))\n}`
      );
    }
    parts.push(`#cont-banner-state.update(none)`);
  }

  // 4c. Family Kitchen — Optional Heirloom Recipe Chapter (final volume only; privacy-gated in Book IR)
  const recipeChapter = isFinalVolume ? (volume.recipeChapter ?? ir.recipeChapter) : undefined;
  if (recipeChapter && recipeChapter.totalRecipes > 0) {
    parts.push(emitSectionPageStart());
    parts.push(
      `#metadata((kind: "page-section", section: "family-kitchen", cols: 1)) <kinloom-layout-probe>`
    );
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-family-kitchen>`);
    parts.push(`#set-sec("${escapeTypstString(recipeChapter.title)}")`);
    parts.push(
      `#cont-banner-state.update((kind: "section", title: "${escapeTypstString(recipeChapter.title)}", meta: ""))`
    );
    parts.push(
      `#section-header([${escapeTypst(recipeChapter.title)}], subtitle-txt: [${escapeTypst(recipeChapter.subtitle)}])`
    );

    for (const group of recipeChapter.groups) {
      parts.push(
        `#block(above: 14pt, below: 8pt, sticky: true)[#text(size: 10.5pt, weight: "semibold", fill: navy, tracking: 0.04em)[${escapeTypst(group.title.toUpperCase())}] #v(2pt) #line(length: 100%, stroke: 0.6pt + rule-soft)]`
      );
      for (const recipe of group.recipes) {
        const metaParts: string[] = [];
        if (recipe.attributedAncestorName) {
          metaParts.push(recipe.attributedAncestorName);
        }
        if (recipe.sourceEra) metaParts.push(recipe.sourceEra);
        if (recipe.servings) metaParts.push(`Serves ${recipe.servings}`);
        if (recipe.prepMinutes !== null && recipe.prepMinutes !== undefined) {
          metaParts.push(`Prep ${recipe.prepMinutes} min`);
        }
        if (recipe.cookMinutes !== null && recipe.cookMinutes !== undefined) {
          metaParts.push(`Cook ${recipe.cookMinutes} min`);
        }

        const recipeBlocks: string[] = [
          `#block(breakable: true, above: 8pt, below: 12pt, inset: (bottom: 8pt), stroke: (bottom: 0.35pt + rule-soft), width: 100%)[`,
          `  #text(size: 11.5pt, weight: "bold", fill: navy)[${escapeTypst(recipe.title)}]`,
        ];
        if (metaParts.length > 0) {
          recipeBlocks.push(
            `  #v(2pt)\n  #text(size: 8.2pt, style: "italic", fill: slate)[${escapeTypst(metaParts.join(' · '))}]`
          );
        }
        if (recipe.summary) {
          recipeBlocks.push(
            `  #v(4pt)\n  #par(first-line-indent: 0pt, justify: false)[#text(size: 8.8pt)[${escapeTypst(recipe.summary)}]]`
          );
        }
        if (recipe.ingredients.length > 0) {
          recipeBlocks.push(`  #v(5pt)\n  #text(size: 8.2pt, weight: "semibold", fill: navy)[Ingredients]`);
          for (const ing of recipe.ingredients) {
            const qty = [ing.quantity, ing.unit].filter(Boolean).join(' ');
            const line = `${qty ? `${qty} ` : ''}${ing.item}${ing.note ? ` (${ing.note})` : ''}`.trim();
            recipeBlocks.push(`  - #text(size: 8.4pt)[${escapeTypst(line)}]`);
          }
        }
        if (recipe.steps.length > 0) {
          recipeBlocks.push(`  #v(5pt)\n  #text(size: 8.2pt, weight: "semibold", fill: navy)[Instructions]`);
          for (const step of recipe.steps) {
            const noteSuffix = step.note ? ` — ${step.note}` : '';
            recipeBlocks.push(
              `  + #text(size: 8.4pt)[${escapeTypst(step.instruction)}${escapeTypst(noteSuffix)}]`
            );
          }
        }
        const storyParagraphs = recipe.storyParagraphs ?? [];
        if (storyParagraphs.length > 0 || recipe.provenanceNote) {
          recipeBlocks.push(
            `  #v(5pt)\n  #text(size: 8.2pt, weight: "semibold", fill: navy)[Family Story & Notes]`
          );
          for (const para of storyParagraphs) {
            recipeBlocks.push(
              `  #par(first-line-indent: 0pt, justify: false)[#text(size: 8.4pt, style: "italic")[${escapeTypst(para)}]]`
            );
          }
          if (recipe.provenanceNote) {
            recipeBlocks.push(
              `  #par(first-line-indent: 0pt, justify: false)[#text(size: 8pt, fill: slate)[Provenance: ${escapeTypst(recipe.provenanceNote)}]]`
            );
          }
        }
        recipeBlocks.push(`]`);
        parts.push(recipeBlocks.join('\n'));
      }
    }
    parts.push(`#cont-banner-state.update(none)`);
  }

  // 5. Surname & Place Back-of-Book Index (page-exact hits, bold married-woman aliases, balanced columns, zero orphan tail pages)
  const indexTargets: readonly BookIrIndexTarget[] =
    volume.indexEntries && volume.indexEntries.length > 0
      ? volume.indexEntries
      : volume.chapters
          .flatMap((ch) =>
            ch.people.map((p) => ({
              term: p.indexName ?? p.displayName,
              category: 'person' as const,
              letter: (p.indexName ?? p.displayName).slice(0, 1).toUpperCase() || 'A',
              sortKey: (p.indexName ?? p.displayName).toLowerCase(),
              principalPersonId: p.id,
              mentioningPersonIds: [],
            }))
          )
          .toSorted(
            (a, b) =>
              EN_COLLATOR.compare(a.letter, b.letter) || EN_BASE_COLLATOR.compare(a.sortKey, b.sortKey)
          );

  if (indexTargets.length > 0) {
    const personEntries = indexTargets.filter((e) => e.category === 'person');
    const placeEntries = isFinalVolume ? indexTargets.filter((e) => e.category === 'place') : [];

    const buildIndexItems = (entries: readonly BookIrIndexTarget[]): FlowSectionItem[] => {
      const out: FlowSectionItem[] = [];
      let lastLetter = '';
      for (const entry of entries) {
        if (entry.letter !== lastLetter) {
          lastLetter = entry.letter;
          out.push({
            markup:
              `#block(sticky: true, above: 6pt, below: 3pt, width: 100%)[` +
              `#text(size: 9.6pt, weight: "bold", fill: navy)[${escapeTypst(lastLetter)}]` +
              `#v(1.5pt)#line(length: 100%, stroke: 0.4pt + rule)]`,
            isStickyHeader: true,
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

        let hitKind: 'pl' | 'per' = 'per';
        let hitKeys: string[] = [];
        let fallbackPstarts: string[] = [];
        let livingLbl = '';
        if (entry.category === 'place' && entry.principalPlaceId) {
          hitKind = 'pl';
          const plKey = hitRegistry.placeKeyByPlaceId.get(entry.principalPlaceId);
          if (plKey !== undefined) hitKeys = [plKey];
          const coveredSources =
            hitRegistry.placeHitSourcePersonsByPlaceId.get(entry.principalPlaceId) ?? new Set<string>();
          fallbackPstarts = [
            ...new Set(
              entry.mentioningPersonIds
                .filter((pid) => !coveredSources.has(pid))
                .map((pid) => safeLabelId('pstart', pid))
            ),
          ];
        } else {
          hitKind = 'per';
          const keySet = new Set<string>();
          const coveredSources = new Set<string>();
          for (const pid of principalIds) {
            const perKey = hitRegistry.personKeyByPersonId.get(pid);
            if (perKey !== undefined) keySet.add(perKey);
            for (const srcPid of hitRegistry.personMentionSourcePersonsByTargetId.get(pid) ?? []) {
              coveredSources.add(srcPid);
            }
          }
          hitKeys = [...keySet];
          fallbackPstarts = [
            ...new Set(
              entry.mentioningPersonIds
                .filter((pid) => !principalIds.has(pid) && !coveredSources.has(pid))
                .map((pid) => safeLabelId('pstart', pid))
            ),
          ];
          if (isFinalVolume && ir.edition === 'private' && entry.livingLedgerPersonId) {
            livingLbl = safeLabelId('living', entry.livingLedgerPersonId);
          }
        }

        const hitKeysTuple = hitKeys.length > 0 ? `(${hitKeys.map((k) => `"${k}"`).join(', ')},)` : `()`;
        const fallbackTuple =
          fallbackPstarts.length > 0 ? `(${fallbackPstarts.map((l) => `"${l}"`).join(', ')},)` : `()`;

        out.push({
          markup: `#kin-index-entry(kin-idx-maps, [${escapeTypst(entry.term)}], ${spansTuple}, "${gaz}", "${hitKind}", ${hitKeysTuple}, ${fallbackTuple}, "${livingLbl}")`,
          isStickyHeader: false,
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

    parts.push(emitSectionPageStart());
    parts.push(
      `#metadata((kind: "page-section", section: "index", cols: ${layout.indexCols})) <kinloom-layout-probe>`
    );
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-index>`);
    parts.push(`#set-sec("Index")`);
    parts.push(`#cont-banner-state.update((kind: "section", title: "Surname & Place Index", meta: ""))`);
    parts.push(
      `#section-header([Surname & Place Index], subtitle-txt: [${escapeTypst(idxSubParts.join(' · '))}])`
    );

    if (!isFinalVolume && volume.totalVolumes > 1 && ir.endnotes.length > 0) {
      const finalVolRoman = formatVolumeRoman(volume.totalVolumes);
      parts.push(`#metadata(none) <sec-endnotes-ref>`);
      parts.push(
        `#block(above: 0pt, below: 10pt, width: 100%)[#box(width: 100%, fill: mat, stroke: (left: 1.8pt + gold), inset: (x: 9pt, y: 6.5pt))[` +
          `#text(size: 6.9pt, weight: "semibold", tracking: 0.14em, fill: kicker)[ENDNOTES REFERENCE · VOLUME ${escapeTypst(finalVolRoman)}]` +
          `#v(2.5pt)` +
          `#par(first-line-indent: 0pt, justify: false, leading: 0.42em)[#text(size: 8.0pt, fill: ink)[Numbered superscript citations throughout this volume refer to the unified #strong[${escapeTypst(ir.endnotes.length.toLocaleString('en-US'))}-entry Source Citations & Provenance Endnotes] section at the back of Volume\u00A0${escapeTypst(finalVolRoman)}.]]` +
          `]]`
      );
    }

    const indexBottomMarginIn = roundToThousandth(layout.bottomMarginIn);
    if (personIdxItems.length > 0 || placeIdxItems.length > 0) {
      const idxBody: string[] = [
        `#context {`,
        `  let kin-idx-maps = (`,
        `    ps: kin-build-single-map(query(<kin-pstart>)),`,
        `    pe: kin-build-single-map(query(<kin-pend>)),`,
        `    gaz: kin-build-single-map(query(<kin-gaz>)),`,
        `    liv: kin-build-single-map(query(<kin-living>)),`,
        `    pl: kin-build-hit-map(query(<kin-plhit>)),`,
        `    per: kin-build-hit-map(query(<kin-perhit>)),`,
        `  )`,
        `  let kin-idx-ready = kin-idx-maps.ps.len() > 0 or kin-idx-maps.gaz.len() > 0 or kin-idx-maps.liv.len() > 0`,
      ];
      const pushCodeSubbanner = (lbl: string, topGap: string): void => {
        if (topGap !== '0pt') idxBody.push(`  v(${topGap})`);
        idxBody.push(
          `  block(sticky: true, below: 5pt, width: 100%)[` +
            `#text(size: 7.3pt, tracking: 0.16em, fill: kicker)[${escapeTypst(lbl.toUpperCase())}]` +
            `#v(2.5pt)#line(length: 100%, stroke: 0.45pt + rule)]`
        );
      };
      if (personIdxItems.length > 0) {
        pushCodeSubbanner('Index of Personal Names', '0pt');
        idxBody.push(
          `  kin-index-cols(${layout.indexCols}, gutter: 0.26in, bottom-margin: ${indexBottomMarginIn}in, "person", (${personIdxItems.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${personIdxItems.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},), entries-ready: kin-idx-ready)`
        );
      }
      if (placeIdxItems.length > 0) {
        pushCodeSubbanner('Index of Historic Places', personIdxItems.length > 0 ? '12pt' : '0pt');
        const waitArg = personIdxItems.length > 0 ? `, wait-for: label("kin-idx-done-person")` : '';
        idxBody.push(
          `  kin-index-cols(${layout.indexCols}, gutter: 0.26in, bottom-margin: ${indexBottomMarginIn}in, "place", (${placeIdxItems.map((x) => `[\n${x.markup}\n]`).join(', ')},), keep-with-next-flags: (${placeIdxItems.map((x) => (x.isStickyHeader ? 'true' : 'false')).join(', ')},), entries-ready: kin-idx-ready${waitArg})`
        );
      }
      idxBody.push(`}`);
      parts.push(idxBody.join('\n'));
    }
    parts.push(`#cont-banner-state.update(none)`);
  } else if (!isFinalVolume && volume.totalVolumes > 1 && ir.endnotes.length > 0) {
    const finalVolRoman = formatVolumeRoman(volume.totalVolumes);
    parts.push(emitSectionPageStart());
    parts.push(`#metadata(("drop", none)) <kin-pmeta>`);
    parts.push(`#metadata(none) <sec-endnotes-ref>`);
    parts.push(`#set-sec("Source Endnotes")`);
    parts.push(
      `#section-header([Source Citations & Provenance Endnotes], subtitle-txt: [Published in Volume ${escapeTypst(finalVolRoman)}])`
    );
    parts.push(
      `#box(width: 100%, fill: mat, stroke: (left: 1.8pt + gold), inset: (x: 10pt, y: 8pt))[` +
        `#par(first-line-indent: 0pt, justify: false, leading: 0.44em)[#text(size: 8.6pt, fill: ink)[Numbered superscript citations throughout this volume refer to the unified #strong[${escapeTypst(ir.endnotes.length.toLocaleString('en-US'))}-entry Source Citations & Provenance Endnotes] section at the back of Volume\u00A0${escapeTypst(finalVolRoman)}.]]` +
        `]`
    );
  }

  // 6. Archival Colophon (blind folio, suppressed running head)
  const markSvg = buildKinloomMarkSvg('#1B2A4A', '#B08D57', 28);
  const trimLabel = BOOK_TRIM_PRESETS[layout.preset].label;
  const bindingProse = formatBindingProse(options.binding ?? 'hardcover-casewrap-glossy').toLowerCase();
  const paperProse = formatPaperStockProse(options.paperStock ?? '80lb-coated-white-color').toLowerCase();
  const compiledDate = ir.compiledDateLabel ?? ir.generatedAt.slice(0, 10);

  parts.push(emitSectionPageStart());
  parts.push(`#metadata((kind: "page-section", section: "colophon")) <kinloom-layout-probe>`);
  parts.push(`#metadata(("blind", none)) <kin-pmeta>`);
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
  if (ir.digitalArchive) {
    const colophonQrSvg = renderQrCodeSvg(ir.digitalArchive.url, {
      darkColor: '#1B2A4A',
      lightColor: '#FFFFFF',
    });
    const qrSizeIn = layout.isCompactHeight ? '0.88in' : '1.04in';
    const colophonAccessCaption =
      ir.digitalArchive.accessScope === 'private-origin'
        ? 'Scan or visit the archive origin to sign in for private family access.'
        : 'Scan or visit online for archive updates, full-resolution records, and recordings.';
    parts.push(`    #v(${layout.isCompactHeight ? '9pt' : '12pt'})`);
    parts.push(`    #line(length: 44pt, stroke: 0.55pt + gold)`);
    parts.push(`    #v(${layout.isCompactHeight ? '8pt' : '11pt'})`);
    parts.push(
      `    #align(center)[#box(stroke: 0.5pt + rule, fill: white, inset: 2pt)[#image(${encodeSvgBytesExpr(colophonQrSvg)}, format: "svg", width: ${qrSizeIn}, height: ${qrSizeIn})]]`
    );
    parts.push(`    #v(6pt)`);
    parts.push(`    #text(size: 7.4pt, tracking: 0.18em, fill: kicker)[ONLINE ARCHIVE]`);
    parts.push(`    #v(3pt)`);
    parts.push(
      `    #par(first-line-indent: 0pt, justify: false)[#text(size: 8.6pt, weight: "semibold", fill: navy, hyphenate: false)[#link("${escapeTypstString(ir.digitalArchive.url)}")[${escapeTypst(ir.digitalArchive.displayUrl)}]]]`
    );
    parts.push(`    #v(3pt)`);
    parts.push(
      `    #par(first-line-indent: 0pt, justify: false, leading: 0.46em)[#text(size: 7.6pt, style: "italic", fill: muted, hyphenate: false)[${escapeTypst(preventWidowWords(colophonAccessCaption))}]]`
    );
  }
  parts.push(`  ]`);
  parts.push(`]]`);

  // 7. Optional POD Hardcover Minimum 24-Page Ruled Ledger Leaves & Even-Verso Pad
  const ledgerPages = Math.max(0, options.padLedgerPages ?? 0);
  for (let i = 0; i < ledgerPages; i += 1) {
    parts.push(`#pagebreak()`);
    parts.push(`#metadata((kind: "page-section", section: "ledger-pad")) <kinloom-layout-probe>`);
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

  // Guarantee an even physical page count natively in Typst on BOTH Pass 1 and Pass 2
  // so Pass-2 resolved folio expansion can never leave an odd interior page count.
  // Anchors on a static `<kinloom-end-of-content>` label emitted BEFORE `#context` so
  // conditionally inserting `#pagebreak()` never shifts the anchor page or causes convergence oscillation.
  parts.push(`#metadata(none) <kinloom-end-of-content>`);
  parts.push(`#context {`);
  parts.push(`  let end-p = query(<kinloom-end-of-content>).first().location().page()`);
  parts.push(`  if calc.odd(end-p) [`);
  parts.push(`    #pagebreak()`);
  parts.push(`    #metadata((kind: "page-section", section: "verso-pad")) <kinloom-layout-probe>`);
  parts.push(`    #metadata(("blind", none)) <kin-pmeta>`);
  parts.push(`    #v(1pt)`);
  parts.push(`  ]`);
  parts.push(`}`);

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

  // Emit `<kinloom-layout-report>` metadata snapshot for exact rendered-PDF layout linting
  parts.push(`#context {`);
  parts.push(`  let probes = query(<kinloom-layout-probe>).map(el => (`);
  parts.push(`    val: el.value,`);
  parts.push(`    physPage: el.location().page(),`);
  parts.push(`    bodyPage: counter(page).at(el.location()).first(),`);
  parts.push(`    xPt: el.location().position().x.pt(),`);
  parts.push(`    yPt: el.location().position().y.pt(),`);
  parts.push(`  ))`);
  parts.push(`  [#metadata(probes) <kinloom-layout-report>]`);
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
  const isFinalVolume = volume.volumeNumber === volume.totalVolumes;
  const emittedEndnoteNums = new Set<number>(isFinalVolume ? ir.endnotes.map((n) => n.index) : []);
  const hitRegistry = createHitAnchorRegistry(emittedEndnoteNums);
  const personLocations = buildPersonVolumeLocationMap(ir);
  const sections: string[] = [
    emitTypstPreamble(ir, volume, layout),
    emitFrontMatter(ir, volume, layout, options, personLocations),
  ];

  volume.chapters.forEach((chapter, idx) => {
    sections.push(
      emitChapter(
        chapter,
        layout,
        hitRegistry,
        idx === 0,
        volume.volumeNumber,
        personLocations,
        options.resolveMediaPath,
        options.openerBudgetScaleByPersonId,
        options.openerRailBudgetScaleByPersonId,
        options.contColBreakIndexByPersonId,
        options.imageDimensionsByFile,
        options.promotedFullWidthExhibitFigNumsByPersonId,
        options.contBalancedTailStartIndexByPersonId,
        options.contSplitLastParagraphByPersonId
      )
    );
  });

  sections.push(emitBackMatter(ir, volume, layout, options, hitRegistry, volume.chapters.length === 0));

  return sections.join('\n\n');
}

export interface VolumeDisplayTitleParts {
  readonly mainTitle: string;
  readonly volumeSubtitle: string | null;
}

export function resolveVolumeDisplayTitle(
  ir: BookIntermediateRepresentation,
  volume: BookIrVolume
): VolumeDisplayTitleParts {
  const irBase = ir.title.trim();
  const volRaw = volume.volumeTitle.trim();
  const isMultiOrContinuation = volume.totalVolumes > 1 || Boolean(volume.isContinuationVolume);

  if (!isMultiOrContinuation) {
    return {
      mainTitle: volRaw || irBase,
      volumeSubtitle: null,
    };
  }

  const defaultVolumeSubtitle = (): string => {
    const editionYear = ir.editionYear ?? ir.generatedAt.slice(0, 4);
    return volume.isContinuationVolume
      ? `Volume ${formatVolumeRoman(volume.volumeNumber)} (${editionYear} Continuation)`
      : `Volume ${formatVolumeRoman(volume.volumeNumber)} of ${formatVolumeRoman(volume.totalVolumes)}`;
  };

  if (irBase.length > 0 && volRaw.startsWith(irBase)) {
    const stripped = volRaw
      .slice(irBase.length)
      .trim()
      .replace(/^[—–\-·:|\s]+/, '')
      .trim();
    return {
      mainTitle: irBase,
      volumeSubtitle: stripped.length > 0 ? stripped : defaultVolumeSubtitle(),
    };
  }

  const customPrefix = /^(Volume\s+[IVXLCDM\d]+(?:\s+of\s+[IVXLCDM\d]+)?)\s*[—–-]/i.exec(volRaw);
  if (customPrefix?.[1]) {
    const customRest = volRaw.slice(customPrefix[0].length).trim();
    if (customRest.length > 0 && !customRest.includes('\n')) {
      return {
        mainTitle: irBase || customRest,
        volumeSubtitle: `${customPrefix[1].trim()} · ${customRest}`,
      };
    }
  }

  if (!volRaw.includes('\n')) {
    for (let i = 1; i < volRaw.length - 1; i += 1) {
      const ch = volRaw[i];
      if (ch !== '—' && ch !== '–' && ch !== '-') {
        continue;
      }
      const prev = volRaw[i - 1];
      const next = volRaw[i + 1];
      if (!prev || !next || !/\s/.test(prev) || !/\s/.test(next)) {
        continue;
      }
      let j = i + 1;
      while (j < volRaw.length && /\s/.test(volRaw[j] ?? '')) {
        j += 1;
      }
      if (
        volRaw.slice(j, j + 6).toLowerCase() !== 'volume' ||
        j + 6 >= volRaw.length ||
        !/\s/.test(volRaw[j + 6] ?? '')
      ) {
        continue;
      }
      const left = volRaw.slice(0, i).trim();
      const right = volRaw.slice(j).trim();
      if (left.length > 0 && right.length > 6) {
        return {
          mainTitle: left,
          volumeSubtitle: right,
        };
      }
    }
  }

  return {
    mainTitle: volRaw || irBase,
    volumeSubtitle: defaultVolumeSubtitle(),
  };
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
    if (/^[—–\-·,:;]/.test(words[i] ?? '')) {
      continue;
    }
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

  const { mainTitle, volumeSubtitle } = resolveVolumeDisplayTitle(ir, volume);
  const titleLines = splitBalancedCoverTitleLines(mainTitle);
  const titleLinesMarkup = titleLines.map((ln) => escapeTypst(ln)).join('\\ ');
  const volumeSubtitleEsc = volumeSubtitle ? escapeTypst(typographize(volumeSubtitle)) : null;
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
  const backCoverQrBlock = ir.digitalArchive
    ? (() => {
        const coverQrSvg = renderQrCodeSvg(ir.digitalArchive.url, {
          darkColor: '#1D2D44',
          lightColor: '#FFFFFF',
        });
        const coverQrSizeIn = isCompactPanel ? '0.78in' : '0.92in';
        const coverAccessCaption =
          ir.digitalArchive.accessScope === 'private-origin'
            ? 'Scan to open the archive origin. Sign-in required for private family access.'
            : 'Scan to explore live updates, full-resolution records, and recordings online.';
        return `
            #v(${isCompactPanel ? '10pt' : '13pt'})
            #grid(
              columns: (auto, 1fr),
              column-gutter: ${isCompactPanel ? '10pt' : '12pt'},
              align: (left + horizon, left + horizon),
              box(fill: white, inset: 2pt, radius: 1pt)[#image(${encodeSvgBytesExpr(coverQrSvg)}, format: "svg", width: ${coverQrSizeIn}, height: ${coverQrSizeIn})],
              [
                #text(size: 6.8pt, tracking: 0.18em, fill: gold)[ONLINE ARCHIVE]
                #v(2.5pt)
                #par(justify: false, leading: 0.46em)[#text(size: ${isCompactPanel ? '8.2pt' : '9.0pt'}, weight: "semibold", fill: ivory)[#link("${escapeTypstString(ir.digitalArchive.url)}")[${escapeTypst(ir.digitalArchive.displayUrl)}]]]
                #v(2.5pt)
                #par(justify: false, leading: 0.44em)[#text(size: ${isCompactPanel ? '7.0pt' : '7.6pt'}, style: "italic", fill: parchment)[${escapeTypst(coverAccessCaption)}]]
              ],
            )`;
      })()
    : '';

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
            #block[#set text(size: ${isCompactPanel ? '13.5pt' : '15.5pt'}, style: "italic", fill: ivory); #par(justify: false, leading: 0.56em)[${escapeTypst(typographize(mainTitle))}]]${
              volumeSubtitleEsc
                ? `\n            #v(4pt)\n            #text(size: ${isCompactPanel ? '8.8pt' : '9.6pt'}, style: "italic", tracking: 0.04em, fill: gold)[${volumeSubtitleEsc}]`
                : ''
            }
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
            #line(length: 100%, stroke: 0.75pt + gold-muted)${backCoverQrBlock}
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
              #block[#set text(size: ${coverTitlePt}pt, weight: "regular", fill: ivory, tracking: 0.015em); #par(justify: false, leading: 0.56em)[${titleLinesMarkup}]]${
                volumeSubtitleEsc
                  ? `\n              #v(${isCompactPanel ? '7pt' : '9pt'})\n              #text(size: ${isCompactPanel ? '11.2pt' : '13.2pt'}, style: "italic", tracking: 0.05em, fill: gold)[${volumeSubtitleEsc}]`
                  : ''
              }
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
