import { escapeXml, KINLOOM_BRAND_PALETTE, renderKinloomMarkPaths } from '../brandkitSvg.js';
import { getArchivalWallPrintPaletteTheme, type PrintPaletteTheme } from './palettes.js';
import type { ArchivalWallPrintPalette, ArchivalWallPrintSize } from './types.js';
import { ARCHIVAL_WALL_PRINT_SIZES } from './types.js';

export const PRINT_SERIF_FONT = `'Newsreader', Georgia, 'Times New Roman', serif`;
export const PRINT_MONO_FONT = `'IBM Plex Mono', 'DejaVu Sans Mono', ui-monospace, monospace`;
export const TNUM_ATTR = `font-variant-numeric="tabular-nums" style="font-variant-numeric: tabular-nums"`;

export interface EmbeddedWallPrintFontFace {
  readonly family: string;
  readonly weight: string | number;
  readonly style?: 'normal' | 'italic';
  readonly woff2Base64: string;
}

const SAFE_FAMILY_STRIP_RE = /['"<>&\\\r\n;{}]/g;
const SAFE_WEIGHT_STRIP_RE = /[^0-9\s-]/g;
const SAFE_BASE64_STRIP_RE = /[^A-Za-z0-9+/=]/g;

/**
 * Builds CSS `@font-face` rules referencing base64 `data:font/woff2` URIs.
 * Pure string helper with no DOM, network, or Node dependencies.
 */
export function buildEmbeddedFontFaceCss(fonts: readonly EmbeddedWallPrintFontFace[]): string {
  const rules: string[] = [];
  for (const font of fonts) {
    const family = font.family.replace(SAFE_FAMILY_STRIP_RE, '').trim();
    const woff2Base64 = font.woff2Base64.replace(SAFE_BASE64_STRIP_RE, '');
    if (!family || !woff2Base64) {
      continue;
    }
    const style = font.style === 'italic' ? 'italic' : 'normal';
    const rawWeight = String(font.weight).replace(SAFE_WEIGHT_STRIP_RE, '').trim() || '400';
    rules.push(
      `@font-face{font-family:'${family}';font-style:${style};font-weight:${rawWeight};font-display:block;src:url(data:font/woff2;base64,${woff2Base64}) format('woff2');}`
    );
  }
  return rules.join('');
}

/**
 * Injects a `<defs><style>@font-face { ... }</style></defs>` block immediately after
 * the root `<svg ...>` opening tag so standalone SVG downloads, canvas PNG rasterization,
 * and PDF print windows render `Newsreader` and `IBM Plex Mono` offline without host stylesheets.
 *
 * Operates strictly on pre-filtered archival SVG markup without modifying living-person
 * privacy filtering or the lightweight live preview SVG.
 */
export function embedWallPrintFontsInSvg(svg: string, fonts: readonly EmbeddedWallPrintFontFace[]): string {
  if (fonts.length === 0) {
    return svg;
  }
  const openTagMatch = /^(\s*<svg\b[^>]*>)/i.exec(svg);
  if (!openTagMatch) {
    return svg;
  }
  const css = buildEmbeddedFontFaceCss(fonts);
  if (!css) {
    return svg;
  }
  const prefix = openTagMatch[1] as string;
  return `${prefix}\n  <defs><style>${css}</style></defs>${svg.slice(prefix.length)}`;
}

export function esc(value: string | number | null | undefined): string {
  return escapeXml(String(value ?? ''));
}

/**
 * Converts straight ASCII quotes, apostrophes, and numeric year hyphens into
 * true bookplate typography (curly quotes ‘…’ / “…” / ’ and en-dash –), while
 * preserving straight primes (°, ', ") after digits for coordinates and inches.
 */
export function typographicQuotes(input: string): string {
  if (!/['"-]/.test(input)) {
    return input;
  }
  return (
    input
      // Numeric 4-digit year ranges: 1884-1962 -> 1884–1962
      .replace(/\b(\d{3,4})-(\d{3,4})\b/g, '$1–$2')
      // Double hyphen -> em-dash
      .replace(/--/g, '—')
      // Opening double quote at start or after whitespace/open-bracket
      .replace(/(^|[\s([—–])"(?=\S)/g, '$1“')
      // Closing double quote (preserve straight inch prime directly after a digit like 24" or 3")
      .replace(/([^\d])"/g, '$1”')
      // Apostrophes inside or immediately after words (e.g. Family's, weaver's, Adams')
      .replace(/([A-Za-z])'([A-Za-z])/g, '$1’$2')
      .replace(/([A-Za-z])'(?=\s|$|[,.;:!?)\]])/g, '$1’')
      // Leading decade/year elision ('65, '70s -> ’65, ’70s) uses true downward apostrophe U+2019
      .replace(/(^|[\s([—–])'(?=\d{2}s?\b)/g, '$1’')
      // Opening single quote before a word ('Virginia')
      .replace(/(^|[\s([—–])'(?=[A-Za-z])/g, '$1‘')
      // Any remaining non-numeric single quote (preserve coordinate primes like 42°30'N)
      .replace(/([^\d°])'/g, '$1’')
  );
}

const ROMAN_TABLE: readonly (readonly [number, string])[] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

export function romanNumeral(n: number): string {
  if (!Number.isFinite(n) || n <= 0) {
    return String(n);
  }
  let rem = Math.floor(n);
  let out = '';
  for (const [val, sym] of ROMAN_TABLE) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

export function initials(name: string): string {
  const cleaned = name
    .replace(/\(.*?\)/g, '')
    .replace(/^(?:Capt\.|Col\.|Dr\.|Gen\.|Gov\.|Hon\.|Lt\.|Maj\.|Rev\.|Sen\.|Senator)\s+/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  const first = parts[0];
  if (!first) {
    return '?';
  }
  const last = parts[parts.length - 1];
  if (parts.length === 1 || !last) {
    return first.slice(0, 2).toUpperCase();
  }
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
}

const TITLE_PHRASE_RE =
  /(?:^the\s+|\b(?:archive|family(?:['’]s)?|lineage|line|chronicle|tapestry|atlas|corridor|regions?|county|valley|frontier|prairie|woods)\b|&)/i;

/**
 * Truncates an archive title, branch label, or place heading at a clean word
 * boundary without ever reducing words to single-letter initials.
 */
export function shortTitle(text: string, maxLen = 36): string {
  const trimmed = typographicQuotes(text.trim());
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  const slice = trimmed.slice(0, Math.max(4, maxLen - 1)).trimEnd();
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.5)) {
    return `${slice
      .slice(0, lastSpace)
      .replace(/[,;·&–—-]+$/, '')
      .trimEnd()}…`;
  }
  return `${slice.replace(/[,;·&–—-]+$/, '').trimEnd()}…`;
}

export function shortName(fullName: string, maxLen = 22): string {
  const trimmed = typographicQuotes(fullName.trim());
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  if (TITLE_PHRASE_RE.test(trimmed)) {
    return shortTitle(trimmed, maxLen);
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 3) {
    const first = parts[0] as string;
    const last = parts[parts.length - 1] as string;
    const mid = parts
      .slice(1, -1)
      .map((w) => (w.length > 2 ? `${w.charAt(0)}.` : w))
      .join(' ');
    const candidate = `${first} ${mid} ${last}`;
    if (candidate.length <= maxLen) {
      return candidate;
    }
    const twoPart = `${first} ${last}`;
    if (twoPart.length <= maxLen) {
      return twoPart;
    }
    return `${twoPart
      .slice(0, Math.max(4, maxLen - 1))
      .replace(/[-–—.,]+$/, '')
      .trimEnd()}…`;
  }
  return `${trimmed
    .slice(0, Math.max(4, maxLen - 1))
    .replace(/[-–—.,]+$/, '')
    .trimEnd()}…`;
}

export function formatLifespan(
  birthYear: number | null,
  deathYear: number | null,
  birthApprox: boolean,
  deathApprox: boolean
): string {
  if (birthYear === null && deathYear === null) {
    return 'Dates unrecorded';
  }
  const b = birthYear !== null ? (birthApprox ? `c.\u00A0${birthYear}` : `${birthYear}`) : '?';
  const d = deathYear !== null ? (deathApprox ? `c.\u00A0${deathYear}` : `${deathYear}`) : '?';
  if (birthYear !== null && deathYear !== null && birthYear === deathYear) {
    return b;
  }
  return `${b}–${d}`;
}

export function formatYearSpan(minYear: number | null, maxYear: number | null): string {
  if (minYear !== null && maxYear !== null) {
    return minYear === maxYear ? `${minYear}` : `${minYear}–${maxYear}`;
  }
  if (minYear !== null) {
    return `From ${minYear}`;
  }
  if (maxYear !== null) {
    return `Until ${maxYear}`;
  }
  return 'Undated Archive';
}

export function formatBranchTitle(rawKey: string): string {
  const cleaned = rawKey.replace(/[_-]+/g, ' ').trim();
  if (!cleaned) {
    return 'Family Line';
  }
  return cleaned
    .split(/\s+/)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(' ');
}

export interface RectBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export function rectsOverlap(a: RectBox, b: RectBox, pad = 4): boolean {
  return !(
    a.right + pad < b.left ||
    a.left - pad > b.right ||
    a.bottom + pad < b.top ||
    a.top - pad > b.bottom
  );
}

export interface CenturySpan {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

export function computeCenturySpans(yearMin: number, yearMax: number): readonly CenturySpan[] {
  const spans: CenturySpan[] = [];
  let cursor = yearMin;
  while (cursor < yearMax) {
    const centuryIndex = Math.floor(cursor / 100) + 1;
    const nextBoundary = Math.min(yearMax, centuryIndex * 100);
    spans.push({
      start: cursor,
      end: nextBoundary,
      label: `${romanNumeral(centuryIndex)} CENTURY`,
    });
    cursor = nextBoundary;
  }
  return spans;
}

export function renderBuiltWithKinloomBadge(options: {
  readonly x: number;
  readonly y: number;
  readonly dark?: boolean;
  readonly palette?: ArchivalWallPrintPalette;
  readonly scale?: number;
}): string {
  const scale = options.scale ?? 1.45;
  const unitScale = scale / 1.45;
  const theme: PrintPaletteTheme | null = options.palette
    ? getArchivalWallPrintPaletteTheme(options.palette)
    : null;
  const isDark = theme ? theme.dark : Boolean(options.dark);
  const primary = theme
    ? theme.badgePrimary
    : isDark
      ? KINLOOM_BRAND_PALETTE.ivory
      : KINLOOM_BRAND_PALETTE.navy;
  const accent = theme ? theme.badgeAccent : isDark ? '#D89C56' : KINLOOM_BRAND_PALETTE.ochre;
  const wordFill = primary;
  const mark = renderKinloomMarkPaths(primary, accent);
  return `<g transform="translate(${options.x.toFixed(1)}, ${options.y.toFixed(1)}) scale(${unitScale.toFixed(3)})">
    <g transform="translate(0, 1.5) scale(1.45)">${mark}</g>
    <text x="48" y="10.5" font-family="${PRINT_MONO_FONT}" font-size="10.5" font-weight="600" fill="${accent}" letter-spacing="1.4">BUILT WITH</text>
    <text x="48" y="37" font-family="${PRINT_SERIF_FONT}" font-size="22.5" font-weight="600" fill="${wordFill}">Kinloom</text>
  </g>`;
}

export function resolveOutputDimensions(
  requestedSize: ArchivalWallPrintSize | undefined,
  defaultSize: ArchivalWallPrintSize
): {
  readonly physicalSize: ArchivalWallPrintSize;
  readonly physicalSizeLabel: string;
  readonly widthIn: number;
  readonly heightIn: number;
  readonly widthPx: number;
  readonly heightPx: number;
} {
  const spec = ARCHIVAL_WALL_PRINT_SIZES[requestedSize ?? defaultSize];
  return {
    physicalSize: spec.id,
    physicalSizeLabel: spec.label,
    widthIn: spec.widthIn,
    heightIn: spec.heightIn,
    widthPx: spec.widthPx,
    heightPx: spec.heightPx,
  };
}

export function renderEmptyArchivePlate(options: {
  readonly width: number;
  readonly height: number;
  readonly dark?: boolean;
  readonly palette?: ArchivalWallPrintPalette;
  readonly plateNumber: string;
  readonly plateTitle: string;
  readonly archiveTitle: string;
  readonly redactedCount: number;
}): string {
  const paletteId: ArchivalWallPrintPalette = options.palette ?? (options.dark ? 'nocturne' : 'parchment');
  const theme = getArchivalWallPrintPaletteTheme(paletteId);
  const cleanArchiveTitle = typographicQuotes(options.archiveTitle);
  const maxTitleW = options.width - 240;
  const titleFontSize = Math.min(
    56,
    Math.max(32, Math.floor(maxTitleW / Math.max(1, cleanArchiveTitle.length * 0.56)))
  );
  const note =
    options.redactedCount > 0
      ? `All ${options.redactedCount} living ${options.redactedCount === 1 ? 'record is' : 'records are'} excluded for archival privacy.`
      : 'Add documented ancestors to generate this archival wall print.';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${options.width} ${options.height}" width="${options.width}" height="${options.height}">
  <rect width="${options.width}" height="${options.height}" fill="${theme.sheetBg}" />
  <rect x="44" y="44" width="${options.width - 88}" height="${options.height - 88}" fill="none" stroke="${theme.ruleStrong}" stroke-width="2.4" />
  <rect x="56" y="56" width="${options.width - 112}" height="${options.height - 112}" fill="none" stroke="${theme.accent}" stroke-width="1" />
  <text x="${options.width / 2}" dx="2" y="${options.height / 2 - 64}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="18" font-weight="600" fill="${theme.accent}" letter-spacing="4">KINLOOM ARCHIVAL PLATE ${esc(options.plateNumber)} · ${esc(options.plateTitle.toUpperCase())}</text>
  <text x="${options.width / 2}" y="${options.height / 2}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="600" fill="${theme.ink}">${esc(cleanArchiveTitle)}</text>
  <text x="${options.width / 2}" y="${options.height / 2 + 54}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="24" fill="${theme.inkMuted}" ${TNUM_ATTR}>${esc(note)}</text>
  ${renderBuiltWithKinloomBadge({ x: options.width - 260, y: options.height - 120, palette: paletteId })}
</svg>`;
}
