export type BrandSurface = 'parchment' | 'navy';
export type BrandIconVariant = 'any' | 'apple' | 'maskable';
export type FaviconColorMode = 'adaptive' | 'light' | 'dark';

export const KINLOOM_BRAND_PALETTE = {
  parchment: '#F5EFE2',
  ivory: '#FCF9F2',
  linen: '#EAE1CE',
  charcoalFolio: '#171614',
  navy: '#1B2A41',
  navyElevated: '#20324D',
  ochre: '#7A4612',
  pine: '#2F5245',
  inkPrimary: '#23272E',
  inkSecondary: '#4E4A42',
  inkInverse: '#FCF9F2',
  inkInverseMuted: '#D6CEBE',
  ruleLight: '#D6CEBE',
  ruleDark: '#334663',
  ruleDarkChrome: '#8FA6C4',
} as const;

export const KINLOOM_OG_DIMENSIONS = {
  width: 1200,
  height: 630,
  safeX: 60,
  safeY: 15,
  safeWidth: 1080,
  safeHeight: 600,
  recommendedMaxBytes: 1_500_000,
} as const;

export const KINLOOM_ICON_SIZES = {
  ico: [16, 32, 48] as const,
  appleTouch: 180,
  pwaSmall: 192,
  pwaLarge: 512,
  maskable: 512,
  maskableSafeRatio: 0.8,
} as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const XML_ESCAPE_TRIGGER_RE = /[&<>"']/;

export function escapeXml(value: string): string {
  if (!XML_ESCAPE_TRIGGER_RE.test(value)) {
    return value;
  }
  const len = value.length;
  let out = '';
  let last = 0;
  for (let i = 0; i < len; i += 1) {
    const c = value.charCodeAt(i);
    let rep: string;
    if (c === 38) rep = '&amp;';
    else if (c === 60) rep = '&lt;';
    else if (c === 62) rep = '&gt;';
    else if (c === 34) rep = '&quot;';
    else if (c === 39) rep = '&#39;';
    else continue;
    if (i > last) {
      out += value.slice(last, i);
    }
    out += rep;
    last = i + 1;
  }
  return last < len ? out + value.slice(last) : out;
}

export function normalizeHex(candidate: string | undefined, fallback: string): string {
  if (candidate && HEX_COLOR_RE.test(candidate.trim())) {
    return candidate.trim().toUpperCase();
  }
  return fallback;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const normalized = normalizeHex(hex, KINLOOM_BRAND_PALETTE.ochre);
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex);
  const toLinear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): readonly [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const hue2rgb = (p: number, q: number, rawT: number): number => {
    const t = rawT < 0 ? rawT + 1 : rawT > 1 ? rawT - 1 : rawT;
    if (t < 1 / 6) {
      return p + (q - p) * 6 * t;
    }
    if (t < 1 / 2) {
      return q;
    }
    if (t < 2 / 3) {
      return p + (q - p) * (2 / 3 - t) * 6;
    }
    return p;
  };
  let r: number;
  let g: number;
  let b: number;
  if (s === 0) {
    r = l;
    g = l;
    b = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toByteHex = (unit: number): string =>
    Math.round(Math.min(255, Math.max(0, unit * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toByteHex(r)}${toByteHex(g)}${toByteHex(b)}`;
}

/**
 * Lightens a dark site accent in HSL while preserving its hue so the favicon accent weave
 * meets at least `minContrast` (default 6.0:1, strictly exceeding WCAG AA 4.5:1) on dark tiles.
 */
export function deriveDarkModeFaviconAccent(
  hex: string,
  bgHex: string = KINLOOM_BRAND_PALETTE.navyElevated,
  minContrast = 6.0
): string {
  const normalized = normalizeHex(hex, KINLOOM_BRAND_PALETTE.ochre);
  const normalizedBg = normalizeHex(bgHex, KINLOOM_BRAND_PALETTE.navyElevated);
  if (contrastRatio(normalized, normalizedBg) >= minContrast) {
    return normalized;
  }
  const [r, g, b] = parseHexRgb(normalized);
  const [h, s, l] = rgbToHsl(r, g, b);
  let lo = l;
  let hi = 1;
  let best = '#FFFFFF';
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = hslToHex(h, s, mid);
    if (contrastRatio(candidate, normalizedBg) >= minContrast) {
      best = candidate;
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return best;
}

export function renderKinloomMarkPaths(primaryColor: string, accentColor: string): string {
  return [
    `<path d="M8 2.5V13.5M8 18.5V21.5" stroke="${primaryColor}" stroke-width="2.5" stroke-linecap="round"/>`,
    `<path d="M16 2.5V5.5M16 10.5V21.5" stroke="${primaryColor}" stroke-width="2.5" stroke-linecap="round"/>`,
    `<path d="M2.5 8H5.5M10.5 8H21.5" stroke="${accentColor}" stroke-width="2.5" stroke-linecap="round"/>`,
    `<path d="M2.5 16H13.5M18.5 16H21.5" stroke="${primaryColor}" stroke-width="2.5" stroke-linecap="round"/>`,
  ].join('\n    ');
}

export interface RenderFaviconSvgOptions {
  readonly accent?: string;
  readonly accentDark?: string;
  readonly label?: string;
  readonly customMarkInnerSvg?: string;
  readonly mode?: FaviconColorMode;
}

export function renderFaviconSvg(options?: RenderFaviconSvgOptions): string {
  const mode: FaviconColorMode = options?.mode ?? 'adaptive';
  const accent = normalizeHex(options?.accent, KINLOOM_BRAND_PALETTE.ochre);
  const darkAccent = options?.accentDark
    ? normalizeHex(
        options.accentDark,
        deriveDarkModeFaviconAccent(accent, KINLOOM_BRAND_PALETTE.navyElevated)
      )
    : deriveDarkModeFaviconAccent(accent, KINLOOM_BRAND_PALETTE.navyElevated);
  const label = escapeXml(options?.label?.trim() || 'Kinloom icon');
  const markContent = options?.customMarkInnerSvg
    ? options.customMarkInnerSvg
    : [
        '<path class="kl-warp" d="M8 2.5V13.5M8 18.5V21.5" stroke-width="2.5" stroke-linecap="round"/>',
        '<path class="kl-warp" d="M16 2.5V5.5M16 10.5V21.5" stroke-width="2.5" stroke-linecap="round"/>',
        '<path class="kl-accent" d="M2.5 8H5.5M10.5 8H21.5" stroke-width="2.5" stroke-linecap="round"/>',
        '<path class="kl-warp" d="M2.5 16H13.5M18.5 16H21.5" stroke-width="2.5" stroke-linecap="round"/>',
      ].join('\n    ');

  let styleRules: string;
  if (mode === 'light') {
    styleRules = [
      `    .kl-bg { fill: ${KINLOOM_BRAND_PALETTE.parchment}; stroke: ${KINLOOM_BRAND_PALETTE.ruleLight}; }`,
      `    .kl-warp { stroke: ${KINLOOM_BRAND_PALETTE.navy}; }`,
      `    .kl-accent { stroke: ${accent}; }`,
    ].join('\n');
  } else if (mode === 'dark') {
    styleRules = [
      `    .kl-bg { fill: ${KINLOOM_BRAND_PALETTE.navyElevated}; stroke: ${KINLOOM_BRAND_PALETTE.ruleDarkChrome}; }`,
      `    .kl-warp { stroke: ${KINLOOM_BRAND_PALETTE.ivory}; }`,
      `    .kl-accent { stroke: ${darkAccent}; }`,
    ].join('\n');
  } else {
    styleRules = [
      `    .kl-bg { fill: ${KINLOOM_BRAND_PALETTE.parchment}; stroke: ${KINLOOM_BRAND_PALETTE.ruleLight}; }`,
      `    .kl-warp { stroke: ${KINLOOM_BRAND_PALETTE.navy}; }`,
      `    .kl-accent { stroke: ${accent}; }`,
      '    @media (prefers-color-scheme: dark) {',
      `      .kl-bg { fill: ${KINLOOM_BRAND_PALETTE.navyElevated}; stroke: ${KINLOOM_BRAND_PALETTE.ruleDarkChrome}; }`,
      `      .kl-warp { stroke: ${KINLOOM_BRAND_PALETTE.ivory}; }`,
      `      .kl-accent { stroke: ${darkAccent}; }`,
      '    }',
    ].join('\n');
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none" role="img" aria-label="${label}">
  <style>
${styleRules}
  </style>
  <rect class="kl-bg" x="0.75" y="0.75" width="30.5" height="30.5" rx="6" stroke-width="1.5"/>
  <g transform="translate(4, 4)">
    ${markContent}
  </g>
</svg>
`;
}

export function renderLightFaviconSvg(options?: Omit<RenderFaviconSvgOptions, 'mode'>): string {
  return renderFaviconSvg({ ...options, mode: 'light' });
}

export function renderDarkFaviconSvg(options?: Omit<RenderFaviconSvgOptions, 'mode'>): string {
  return renderFaviconSvg({ ...options, mode: 'dark' });
}

export function renderIconSvg(options: {
  size: number;
  variant: BrandIconVariant;
  surface?: BrandSurface;
  accent?: string;
  transparentBackground?: boolean;
  customMarkInnerSvg?: string;
}): string {
  const { size, variant, transparentBackground = false } = options;
  const surface: BrandSurface = options.surface ?? 'parchment';
  const accent = normalizeHex(options.accent, KINLOOM_BRAND_PALETTE.ochre);
  const bgColor = surface === 'navy' ? KINLOOM_BRAND_PALETTE.navy : KINLOOM_BRAND_PALETTE.parchment;
  const borderColor = surface === 'navy' ? KINLOOM_BRAND_PALETTE.ruleDark : KINLOOM_BRAND_PALETTE.ruleLight;
  const primaryStroke = surface === 'navy' ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;

  const markRatio =
    variant === 'maskable' ? 0.52 : variant === 'apple' ? 0.68 : transparentBackground ? 0.8 : 0.72;
  const markSize = size * markRatio;
  const scale = markSize / 24;
  const offset = (size - markSize) / 2;

  const backgroundMarkup = transparentBackground
    ? ''
    : variant === 'apple' || variant === 'maskable'
      ? `<rect x="0" y="0" width="${size}" height="${size}" fill="${bgColor}"/>`
      : `<rect x="${(size * 0.02).toFixed(2)}" y="${(size * 0.02).toFixed(2)}" width="${(size * 0.96).toFixed(2)}" height="${(size * 0.96).toFixed(2)}" rx="${(size * 0.18).toFixed(2)}" fill="${bgColor}" stroke="${borderColor}" stroke-width="${Math.max(1, size * 0.025).toFixed(2)}"/>`;

  const markContent = options.customMarkInnerSvg
    ? options.customMarkInnerSvg
    : renderKinloomMarkPaths(primaryStroke, accent);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" fill="none">
  ${backgroundMarkup}
  <g transform="translate(${offset.toFixed(2)}, ${offset.toFixed(2)}) scale(${scale.toFixed(4)})">
    ${markContent}
  </g>
</svg>
`;
}

const OG_LEFT_X = 80;
const OG_RIGHT_PANEL_X = 808;
const OG_TEXT_MAX_WIDTH = 676; // 80 + 676 = 756px -> >= 52px gutter before x=808
const OG_KICKER_X = 172;
const OG_KICKER_MAX_WIDTH = 584; // 172 + 584 = 756px -> >= 52px gutter before x=808
const OG_WIDTH_SAFETY_FACTOR = 1.03;

// Measured glyph advance ratios (em) from bundled Newsreader Bold (700) in @resvg/resvg-wasm.
const NEWSREADER_BOLD_WIDTHS: Readonly<Record<string, number>> = {
  '0': 0.634,
  '1': 0.634,
  '2': 0.634,
  '3': 0.634,
  '4': 0.634,
  '5': 0.634,
  '6': 0.634,
  '7': 0.634,
  '8': 0.634,
  '9': 0.634,
  A: 0.78,
  B: 0.709,
  C: 0.712,
  D: 0.785,
  E: 0.687,
  F: 0.636,
  G: 0.77,
  H: 0.854,
  I: 0.388,
  J: 0.491,
  K: 0.795,
  L: 0.655,
  M: 1.048,
  N: 0.786,
  O: 0.776,
  P: 0.67,
  Q: 0.776,
  R: 0.729,
  S: 0.603,
  T: 0.715,
  U: 0.792,
  V: 0.748,
  W: 1.06,
  X: 0.78,
  Y: 0.744,
  Z: 0.664,
  a: 0.495,
  b: 0.566,
  c: 0.445,
  d: 0.571,
  e: 0.458,
  f: 0.506,
  g: 0.511,
  h: 0.603,
  i: 0.316,
  j: 0.286,
  k: 0.6,
  l: 0.305,
  m: 0.885,
  n: 0.613,
  o: 0.51,
  p: 0.561,
  q: 0.551,
  r: 0.424,
  s: 0.403,
  t: 0.379,
  u: 0.575,
  v: 0.511,
  w: 0.758,
  x: 0.547,
  y: 0.52,
  z: 0.461,
  ' ': 0.214,
  '.': 0.256,
  ',': 0.261,
  '-': 0.31,
  "'": 0.217,
  '"': 0.411,
  '&': 0.749,
  '·': 0.215,
  '–': 0.448,
  '—': 0.613,
  '(': 0.303,
  ')': 0.303,
  '…': 0.738,
  ':': 0.277,
  ';': 0.283,
  '/': 0.407,
  '!': 0.292,
  '?': 0.505,
};

// Measured glyph advance ratios (em) from bundled Newsreader Medium (500) in @resvg/resvg-wasm.
const NEWSREADER_MEDIUM_WIDTHS: Readonly<Record<string, number>> = {
  '0': 0.587,
  '1': 0.587,
  '2': 0.587,
  '3': 0.587,
  '4': 0.587,
  '5': 0.587,
  '6': 0.587,
  '7': 0.587,
  '8': 0.587,
  '9': 0.587,
  A: 0.732,
  B: 0.66,
  C: 0.699,
  D: 0.762,
  E: 0.654,
  F: 0.606,
  G: 0.749,
  H: 0.817,
  I: 0.353,
  J: 0.46,
  K: 0.75,
  L: 0.619,
  M: 1.0,
  N: 0.776,
  O: 0.761,
  P: 0.623,
  Q: 0.761,
  R: 0.671,
  S: 0.569,
  T: 0.684,
  U: 0.775,
  V: 0.709,
  W: 0.996,
  X: 0.737,
  Y: 0.702,
  Z: 0.642,
  a: 0.461,
  b: 0.538,
  c: 0.421,
  d: 0.547,
  e: 0.437,
  f: 0.471,
  g: 0.482,
  h: 0.574,
  i: 0.291,
  j: 0.259,
  k: 0.559,
  l: 0.28,
  m: 0.848,
  n: 0.585,
  o: 0.492,
  p: 0.539,
  q: 0.526,
  r: 0.385,
  s: 0.374,
  t: 0.338,
  u: 0.538,
  v: 0.482,
  w: 0.712,
  x: 0.519,
  y: 0.483,
  z: 0.431,
  ' ': 0.224,
  '.': 0.238,
  ',': 0.246,
  '-': 0.302,
  "'": 0.204,
  '"': 0.372,
  '&': 0.716,
  '·': 0.198,
  '–': 0.459,
  '—': 0.624,
  '(': 0.291,
  ')': 0.291,
  '…': 0.671,
  ':': 0.261,
  ';': 0.273,
  '/': 0.403,
  '!': 0.277,
  '?': 0.461,
};

const MONO_ADVANCE_EM = 0.6;

function buildAsciiWidthTable(table: Readonly<Record<string, number>>): Float64Array {
  const out = new Float64Array(128);
  out.fill(-1);
  for (let code = 0; code < 128; code += 1) {
    const w = table[String.fromCharCode(code)];
    if (w !== undefined) {
      out[code] = w;
    }
  }
  return out;
}

const NEWSREADER_BOLD_ASCII_WIDTHS = buildAsciiWidthTable(NEWSREADER_BOLD_WIDTHS);
const NEWSREADER_MEDIUM_ASCII_WIDTHS = buildAsciiWidthTable(NEWSREADER_MEDIUM_WIDTHS);

type OgFontMeasureStyle = 'serif-bold' | 'serif-medium' | 'mono';

function estimateTextWidthPx(
  text: string,
  fontSize: number,
  style: OgFontMeasureStyle,
  letterSpacing = 0
): number {
  const len = text.length;
  if (len === 0) {
    return 0;
  }
  if (style === 'mono') {
    let charCount = 0;
    for (let i = 0; i < len; i += 1) {
      const code = text.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i += 1;
        }
      }
      charCount += 1;
    }
    const raw = charCount * (fontSize * MONO_ADVANCE_EM) + Math.max(0, charCount - 1) * letterSpacing;
    return raw * OG_WIDTH_SAFETY_FACTOR;
  }
  const table = style === 'serif-bold' ? NEWSREADER_BOLD_WIDTHS : NEWSREADER_MEDIUM_WIDTHS;
  const asciiTable = style === 'serif-bold' ? NEWSREADER_BOLD_ASCII_WIDTHS : NEWSREADER_MEDIUM_ASCII_WIDTHS;
  let units = 0;
  let charCount = 0;
  for (let i = 0; i < len; i += 1) {
    const code = text.charCodeAt(i);
    charCount += 1;
    if (code < 128) {
      const w = asciiTable[code];
      units += w !== undefined && w >= 0 ? w : 0.62;
      continue;
    }
    let ch: string;
    let cp = code;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        ch = text.slice(i, i + 2);
        cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      } else {
        ch = text[i] ?? '';
      }
    } else {
      ch = text[i] ?? '';
    }
    let w = table[ch];
    if (w === undefined) {
      const base = ch.normalize('NFD').replace(/\p{M}/gu, '');
      w = table[base];
    }
    if (w === undefined) {
      w = cp >= 0x1100 ? 0.98 : 0.62;
    }
    units += w;
  }
  const raw = units * fontSize + Math.max(0, charCount - 1) * letterSpacing;
  return raw * OG_WIDTH_SAFETY_FACTOR;
}

const TRAILING_JOIN_PUNCTUATION_CHAR = /[\s,;:·–—-]/u;

function stripTrailingJoinPunctuation(value: string): string {
  let end = value.length;
  while (end > 0) {
    const ch = value[end - 1];
    if (ch !== undefined && TRAILING_JOIN_PUNCTUATION_CHAR.test(ch)) {
      end -= 1;
    } else {
      break;
    }
  }
  return value.slice(0, end);
}

function truncateSingleOversizedWord(
  word: string,
  maxWidthPx: number,
  fontSize: number,
  style: OgFontMeasureStyle,
  letterSpacing: number
): string {
  const chars = Array.from(word);
  let out = '';
  for (const ch of chars) {
    const next = `${out}${ch}`;
    if (estimateTextWidthPx(`${next}…`, fontSize, style, letterSpacing) > maxWidthPx) {
      break;
    }
    out = next;
  }
  return out ? `${out}…` : '…';
}

function appendWordBoundaryEllipsis(
  line: string,
  maxWidthPx: number,
  fontSize: number,
  style: OgFontMeasureStyle,
  letterSpacing: number
): string {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  while (tokens.length > 0) {
    const candidate = `${stripTrailingJoinPunctuation(tokens.join(' '))}…`;
    if (estimateTextWidthPx(candidate, fontSize, style, letterSpacing) <= maxWidthPx) {
      return candidate;
    }
    tokens.pop();
  }
  return truncateSingleOversizedWord(line.trim(), maxWidthPx, fontSize, style, letterSpacing);
}

interface WrappedTextResult {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

function splitAfterHyphens(token: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    if (token.charCodeAt(i) === 45) {
      parts.push(token.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < token.length) {
    parts.push(token.slice(start));
  }
  return parts;
}

function wrapTextByWidth(
  text: string,
  maxWidthPx: number,
  fontSize: number,
  maxLines: number,
  style: OgFontMeasureStyle,
  letterSpacing = 0
): WrappedTextResult {
  const rawWords = text.trim().split(/\s+/).filter(Boolean);
  if (rawWords.length === 0 || maxLines <= 0) {
    return { lines: [], truncated: false };
  }

  // Split only an individual hyphenated mega-word when that single token exceeds maxWidthPx.
  const words: string[] = [];
  for (const token of rawWords) {
    if (
      estimateTextWidthPx(token, fontSize, style, letterSpacing) > maxWidthPx &&
      token.includes('-') &&
      token.length > 2
    ) {
      const parts = splitAfterHyphens(token);
      if (parts.length > 1) {
        words.push(...parts);
        continue;
      }
    }
    words.push(token);
  }

  const lines: string[] = [];
  let current = '';
  let truncated = false;

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (!word) {
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (estimateTextWidthPx(candidate, fontSize, style, letterSpacing) <= maxWidthPx) {
      current = candidate;
      continue;
    }

    if (!current) {
      // Single mega-word exceeds line width on its own.
      if (lines.length === maxLines - 1) {
        lines.push(truncateSingleOversizedWord(word, maxWidthPx, fontSize, style, letterSpacing));
        truncated = true;
        return { lines, truncated };
      }
      lines.push(truncateSingleOversizedWord(word, maxWidthPx, fontSize, style, letterSpacing));
      truncated = true;
      continue;
    }

    if (lines.length === maxLines - 1) {
      lines.push(appendWordBoundaryEllipsis(current, maxWidthPx, fontSize, style, letterSpacing));
      truncated = true;
      return { lines, truncated };
    }

    lines.push(current);
    if (estimateTextWidthPx(word, fontSize, style, letterSpacing) <= maxWidthPx) {
      current = word;
    } else if (lines.length === maxLines - 1) {
      lines.push(truncateSingleOversizedWord(word, maxWidthPx, fontSize, style, letterSpacing));
      truncated = true;
      return { lines, truncated };
    } else {
      lines.push(truncateSingleOversizedWord(word, maxWidthPx, fontSize, style, letterSpacing));
      truncated = true;
      current = '';
    }
  }

  if (current) {
    lines.push(current);
  }

  // Avoid dangling short conjunctions/prepositions at the end of line 1 in a 2-line heading.
  if (!truncated && lines.length === 2 && style === 'serif-bold') {
    const firstTokens = (lines[0] ?? '').split(' ');
    const lastOfFirst = firstTokens[firstTokens.length - 1];
    if (
      firstTokens.length > 2 &&
      lastOfFirst &&
      /^(?:of|in|on|at|to|by|for|the|and|&|·)$/i.test(lastOfFirst)
    ) {
      const candidateSecond = `${lastOfFirst} ${lines[1] ?? ''}`;
      if (estimateTextWidthPx(candidateSecond, fontSize, style, letterSpacing) <= maxWidthPx) {
        lines[0] = firstTokens.slice(0, -1).join(' ');
        lines[1] = candidateSecond;
      }
    }
  }

  return { lines: lines.slice(0, maxLines), truncated };
}

interface FittedTextLayout {
  readonly lines: readonly string[];
  readonly fontSize: number;
  readonly lineHeight: number;
}

function fitTitleLayout(title: string): FittedTextLayout {
  const tiers: ReadonlyArray<{ readonly fontSize: number; readonly maxLines: number }> = [
    { fontSize: 74, maxLines: 1 },
    { fontSize: 66, maxLines: 1 },
    { fontSize: 58, maxLines: 1 },
    { fontSize: 62, maxLines: 2 },
    { fontSize: 54, maxLines: 2 },
    { fontSize: 48, maxLines: 2 },
    { fontSize: 46, maxLines: 3 },
    { fontSize: 42, maxLines: 3 },
  ];

  for (const tier of tiers) {
    const wrapped = wrapTextByWidth(title, OG_TEXT_MAX_WIDTH, tier.fontSize, tier.maxLines, 'serif-bold');
    if (!wrapped.truncated) {
      return {
        lines: wrapped.lines,
        fontSize: tier.fontSize,
        lineHeight: Math.round(tier.fontSize * 1.18),
      };
    }
  }

  const fallbackFontSize = 42;
  const fallback = wrapTextByWidth(title, OG_TEXT_MAX_WIDTH, fallbackFontSize, 3, 'serif-bold');
  return {
    lines: fallback.lines,
    fontSize: fallbackFontSize,
    lineHeight: Math.round(fallbackFontSize * 1.18),
  };
}

function fitSubtitleLayout(subtitle: string, titleLineCount: number): FittedTextLayout {
  const tiers: ReadonlyArray<{ readonly fontSize: number; readonly maxLines: number }> =
    titleLineCount >= 3
      ? [
          { fontSize: 34, maxLines: 1 },
          { fontSize: 30, maxLines: 2 },
          { fontSize: 27, maxLines: 2 },
        ]
      : [
          { fontSize: 38, maxLines: 1 },
          { fontSize: 34, maxLines: 2 },
          { fontSize: 30, maxLines: 2 },
          { fontSize: 28, maxLines: 3 },
        ];

  for (const tier of tiers) {
    const wrapped = wrapTextByWidth(
      subtitle,
      OG_TEXT_MAX_WIDTH,
      tier.fontSize,
      tier.maxLines,
      'serif-medium'
    );
    if (!wrapped.truncated) {
      return {
        lines: wrapped.lines,
        fontSize: tier.fontSize,
        lineHeight: Math.round(tier.fontSize * 1.32),
      };
    }
  }

  const lastTier = tiers[tiers.length - 1] ?? { fontSize: 28, maxLines: 2 };
  const fallback = wrapTextByWidth(
    subtitle,
    OG_TEXT_MAX_WIDTH,
    lastTier.fontSize,
    lastTier.maxLines,
    'serif-medium'
  );
  return {
    lines: fallback.lines,
    fontSize: lastTier.fontSize,
    lineHeight: Math.round(lastTier.fontSize * 1.32),
  };
}

function fitKickerLayout(kicker: string): {
  readonly text: string;
  readonly fontSize: number;
  readonly letterSpacing: number;
} {
  const upper = (kicker.trim() || 'FAMILY ARCHIVE').toUpperCase();
  const tiers: ReadonlyArray<{ readonly fontSize: number; readonly letterSpacing: number }> = [
    { fontSize: 28, letterSpacing: 2.2 },
    { fontSize: 24, letterSpacing: 1.9 },
    { fontSize: 20, letterSpacing: 1.6 },
    { fontSize: 18, letterSpacing: 1.4 },
  ];

  for (const tier of tiers) {
    if (estimateTextWidthPx(upper, tier.fontSize, 'mono', tier.letterSpacing) <= OG_KICKER_MAX_WIDTH) {
      return { text: upper, ...tier };
    }
  }

  const smallest = tiers[tiers.length - 1] ?? { fontSize: 18, letterSpacing: 1.4 };
  const wrapped = wrapTextByWidth(
    upper,
    OG_KICKER_MAX_WIDTH,
    smallest.fontSize,
    1,
    'mono',
    smallest.letterSpacing
  );
  return {
    text: wrapped.lines[0] ?? upper,
    ...smallest,
  };
}

function fitMetadataLine(metadataLine: string): {
  readonly text: string;
  readonly fontSize: number;
  readonly letterSpacing: number;
} | null {
  const upper = metadataLine.trim().toUpperCase();
  if (!upper) {
    return null;
  }
  const tiers: ReadonlyArray<{ readonly fontSize: number; readonly letterSpacing: number }> = [
    { fontSize: 22, letterSpacing: 1.8 },
    { fontSize: 20, letterSpacing: 1.6 },
    { fontSize: 18, letterSpacing: 1.4 },
  ];
  for (const tier of tiers) {
    if (estimateTextWidthPx(upper, tier.fontSize, 'mono', tier.letterSpacing) <= OG_TEXT_MAX_WIDTH) {
      return { text: upper, ...tier };
    }
  }
  const smallest = tiers[tiers.length - 1] ?? { fontSize: 18, letterSpacing: 1.4 };
  const wrapped = wrapTextByWidth(
    upper,
    OG_TEXT_MAX_WIDTH,
    smallest.fontSize,
    1,
    'mono',
    smallest.letterSpacing
  );
  const text = wrapped.lines[0]?.trim();
  return text ? { text, ...smallest } : null;
}

export const KINLOOM_PODCAST_ARTWORK_SIZE = 1400;

export function renderPodcastArtworkSvg(options: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly surface?: BrandSurface | undefined;
  readonly accent?: string | undefined;
  readonly customMarkInnerSvg?: string | undefined;
}): string {
  const size = KINLOOM_PODCAST_ARTWORK_SIZE;
  const surface: BrandSurface = options.surface ?? 'parchment';
  const accent = normalizeHex(options.accent, KINLOOM_BRAND_PALETTE.ochre);
  const isNavy = surface === 'navy';
  const bg = isNavy ? KINLOOM_BRAND_PALETTE.navy : KINLOOM_BRAND_PALETTE.parchment;
  const cardBg = isNavy ? '#22344F' : KINLOOM_BRAND_PALETTE.ivory;
  const effectiveAccent = isNavy ? deriveDarkModeFaviconAccent(accent, cardBg) : accent;
  const ruleColor = isNavy ? KINLOOM_BRAND_PALETTE.ruleDark : KINLOOM_BRAND_PALETTE.ruleLight;
  const innerRuleColor = isNavy ? '#2B3F5E' : '#E5DAC5';
  const topBarColor = isNavy ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;
  const titleColor = isNavy ? KINLOOM_BRAND_PALETTE.inkInverse : KINLOOM_BRAND_PALETTE.inkPrimary;
  const subtitleColor = isNavy ? KINLOOM_BRAND_PALETTE.inkInverseMuted : KINLOOM_BRAND_PALETTE.inkSecondary;
  const markPrimary = isNavy ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;

  const markContent = options.customMarkInnerSvg
    ? options.customMarkInnerSvg
    : renderKinloomMarkPaths(markPrimary, effectiveAccent);

  const serifBoldFont = `'Newsreader', Georgia, 'Times New Roman', serif`;
  const serifMediumFont = `'Newsreader Medium', 'Newsreader', Georgia, 'Times New Roman', serif`;
  const monoFont = `'IBM Plex Mono SemiBold', 'IBM Plex Mono', 'DejaVu Sans Mono', ui-monospace, monospace`;

  const maxTextWidth = 1040;
  const rawTitle = options.title.trim() || 'Kinloom';
  const titleTiers: ReadonlyArray<{ readonly fontSize: number; readonly maxLines: number }> = [
    { fontSize: 112, maxLines: 2 },
    { fontSize: 96, maxLines: 2 },
    { fontSize: 82, maxLines: 2 },
    { fontSize: 74, maxLines: 3 },
    { fontSize: 64, maxLines: 3 },
  ];
  let titleLines: readonly string[] = [rawTitle];
  let titleFontSize = 64;
  for (const tier of titleTiers) {
    const wrapped = wrapTextByWidth(rawTitle, maxTextWidth, tier.fontSize, tier.maxLines, 'serif-bold');
    titleLines = wrapped.lines;
    titleFontSize = tier.fontSize;
    if (!wrapped.truncated) {
      break;
    }
  }
  const titleLineHeight = Math.round(titleFontSize * 1.18);
  const titleStartY = titleLines.length >= 3 ? 690 : titleLines.length === 2 ? 730 : 770;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="${size / 2}" y="${titleStartY + idx * titleLineHeight}" text-anchor="middle" fill="${titleColor}" font-family="${serifBoldFont}" font-size="${titleFontSize}" font-weight="700">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  const lastTitleY = titleStartY + Math.max(0, titleLines.length - 1) * titleLineHeight;
  const ruleY = lastTitleY + 56;

  const rawSubtitle = options.subtitle?.trim() || 'Family History Podcast';
  const wrappedSubtitle = wrapTextByWidth(rawSubtitle, maxTextWidth, 42, 2, 'serif-medium');
  const subtitleStartY = ruleY + 78;
  const subtitleSvg = wrappedSubtitle.lines
    .map(
      (line, idx) =>
        `<text x="${size / 2}" y="${subtitleStartY + idx * 56}" text-anchor="middle" fill="${subtitleColor}" font-family="${serifMediumFont}" font-size="42" font-weight="500">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" fill="none">
  <rect x="0" y="0" width="${size}" height="${size}" fill="${bg}"/>
  <rect x="64" y="64" width="${size - 128}" height="${size - 128}" fill="${cardBg}" stroke="${ruleColor}" stroke-width="3"/>
  <rect x="86" y="86" width="${size - 172}" height="${size - 172}" stroke="${innerRuleColor}" stroke-width="1.5"/>
  <rect x="64" y="64" width="${size - 128}" height="16" fill="${topBarColor}"/>
  <rect x="64" y="64" width="440" height="16" fill="${effectiveAccent}"/>
  <g transform="translate(556, 224) scale(12)">
    ${markContent}
  </g>
  <text x="${size / 2}" y="582" text-anchor="middle" fill="${effectiveAccent}" font-family="${monoFont}" font-size="32" font-weight="600" letter-spacing="4.2">FAMILY ARCHIVE PODCAST</text>
  ${titleSvg}
  <line x1="520" y1="${ruleY}" x2="880" y2="${ruleY}" stroke="${effectiveAccent}" stroke-width="5" stroke-linecap="round"/>
  ${subtitleSvg}
</svg>
`;
}

export interface OgKinshipPortraitSlot {
  readonly initials: string;
  readonly portraitDataUri?: string | undefined;
}

export interface OgFanChartPanelOptions {
  readonly initials?: string | undefined;
  readonly portraitDataUri?: string | undefined;
}

function buildFanSectorPath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startDeg: number,
  endDeg: number
): string {
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = (endDeg * Math.PI) / 180;
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  const ox1 = cx + rOuter * Math.cos(startRad);
  const oy1 = cy + rOuter * Math.sin(startRad);
  const ox2 = cx + rOuter * Math.cos(endRad);
  const oy2 = cy + rOuter * Math.sin(endRad);
  const ix1 = cx + rInner * Math.cos(endRad);
  const iy1 = cy + rInner * Math.sin(endRad);
  const ix2 = cx + rInner * Math.cos(startRad);
  const iy2 = cy + rInner * Math.sin(startRad);
  return `M ${ox1.toFixed(1)} ${oy1.toFixed(1)} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${ox2.toFixed(1)} ${oy2.toFixed(1)} L ${ix1.toFixed(1)} ${iy1.toFixed(1)} A ${rInner} ${rInner} 0 ${largeArc} 0 ${ix2.toFixed(1)} ${iy2.toFixed(1)} Z`;
}

function renderFanChartPanel(params: {
  readonly fanChart: OgFanChartPanelOptions;
  readonly isNavy: boolean;
  readonly panelBg: string;
  readonly cardBg: string;
  readonly ruleColor: string;
  readonly innerRuleColor: string;
  readonly accent: string;
  readonly treeInk: string;
  readonly serifBoldFont: string;
}): { readonly defs: string; readonly panel: string } {
  const { fanChart, isNavy, panelBg, cardBg, ruleColor, innerRuleColor, accent, treeInk, serifBoldFont } =
    params;
  const effectiveAccent = isNavy ? deriveDarkModeFaviconAccent(accent, cardBg) : accent;
  const medallionBg = isNavy ? '#22344F' : KINLOOM_BRAND_PALETTE.linen;
  const sectorAltFill = isNavy ? '#253956' : KINLOOM_BRAND_PALETTE.linen;
  const cx = OG_RIGHT_PANEL_X + 155;
  const cy = 358;
  const startSweepDeg = -195;
  const totalSweepDeg = 210;

  const rings: ReadonlyArray<{
    readonly rInner: number;
    readonly rOuter: number;
    readonly count: number;
    readonly gapDeg: number;
    readonly highlightIndex: number;
    readonly strokeOpacity: number;
  }> = [
    { rInner: 54, rOuter: 80, count: 2, gapDeg: 2.4, highlightIndex: 0, strokeOpacity: 0.72 },
    { rInner: 84, rOuter: 107, count: 4, gapDeg: 1.8, highlightIndex: 1, strokeOpacity: 0.56 },
    { rInner: 111, rOuter: 132, count: 8, gapDeg: 1.3, highlightIndex: 2, strokeOpacity: 0.42 },
  ];

  const sectorPaths: string[] = [];
  for (const ring of rings) {
    const step = totalSweepDeg / ring.count;
    for (let i = 0; i < ring.count; i += 1) {
      const segStart = startSweepDeg + i * step + ring.gapDeg / 2;
      const segEnd = startSweepDeg + (i + 1) * step - ring.gapDeg / 2;
      const d = buildFanSectorPath(cx, cy, ring.rInner, ring.rOuter, segStart, segEnd);
      const isHighlighted = i === ring.highlightIndex;
      const fill = isHighlighted ? effectiveAccent : i % 2 === 0 ? cardBg : sectorAltFill;
      const fillOpacity = isHighlighted ? (isNavy ? '0.26' : '0.18') : '0.92';
      const stroke = isHighlighted ? effectiveAccent : ruleColor;
      const strokeWidth = isHighlighted ? '1.6' : '1.2';
      sectorPaths.push(
        `    <path d="${d}" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${stroke}" stroke-opacity="${ring.strokeOpacity}" stroke-width="${strokeWidth}"/>`
      );
    }
  }

  const r = 44;
  const clipR = 42;
  const defs = fanChart.portraitDataUri
    ? `  <defs>
    <clipPath id="kl-fan-focal-clip">
      <circle cx="${cx}" cy="${cy}" r="${clipR}"/>
    </clipPath>
  </defs>`
    : '';

  const initials = fanChart.initials?.trim().slice(0, 3).toUpperCase();
  let focalMedallion: string;
  if (fanChart.portraitDataUri) {
    focalMedallion = `    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${medallionBg}"/>
    <image href="${escapeXml(fanChart.portraitDataUri)}" x="${cx - clipR}" y="${cy - clipR}" width="${clipR * 2}" height="${clipR * 2}" preserveAspectRatio="xMidYMin slice" clip-path="url(#kl-fan-focal-clip)"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${effectiveAccent}" stroke-width="3.5"/>`;
  } else if (initials) {
    focalMedallion = `    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${medallionBg}" stroke="${effectiveAccent}" stroke-width="3.5"/>
    <text x="${cx}" y="${cy + 11}" text-anchor="middle" fill="${effectiveAccent}" font-family="${serifBoldFont}" font-size="30" font-weight="700" letter-spacing="1.4">${escapeXml(initials)}</text>`;
  } else {
    focalMedallion = `    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${medallionBg}" stroke="${effectiveAccent}" stroke-width="3"/>
    <circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="${treeInk}" stroke-opacity="0.35" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="7" fill="${effectiveAccent}"/>`;
  }

  const panel = `  <rect x="${OG_RIGHT_PANEL_X}" y="92" width="310" height="446" rx="4" fill="${panelBg}" stroke="${ruleColor}" stroke-width="1.5"/>
  <rect x="${OG_RIGHT_PANEL_X + 14}" y="106" width="282" height="418" rx="2" fill="none" stroke="${innerRuleColor}" stroke-width="1"/>
  <g data-og-visual="fan-chart">
${sectorPaths.join('\n')}
${focalMedallion}
  </g>`;

  return { defs, panel };
}

function renderKinshipDualPortraitPanel(params: {
  readonly slots: readonly [OgKinshipPortraitSlot, OgKinshipPortraitSlot];
  readonly isNavy: boolean;
  readonly panelBg: string;
  readonly cardBg: string;
  readonly ruleColor: string;
  readonly innerRuleColor: string;
  readonly accent: string;
  readonly serifBoldFont: string;
}): { readonly defs: string; readonly panel: string } {
  const { slots, isNavy, panelBg, cardBg, ruleColor, innerRuleColor, accent, serifBoldFont } = params;
  const effectiveAccent = isNavy ? deriveDarkModeFaviconAccent(accent, cardBg) : accent;
  const medallionBg = isNavy ? '#22344F' : KINLOOM_BRAND_PALETTE.linen;
  const cy = 315;
  const r = 52;
  const clipR = 50;
  const centers: readonly [number, number] = [OG_RIGHT_PANEL_X + 86, OG_RIGHT_PANEL_X + 224];
  const clipPaths: string[] = [];
  const medallions: string[] = [];

  for (let i = 0; i < 2; i += 1) {
    const slot = slots[i];
    const cx = centers[i];
    if (!slot || cx === undefined) {
      continue;
    }
    const initials = (slot.initials.trim() || '?').slice(0, 3).toUpperCase();
    if (slot.portraitDataUri) {
      const clipId = `kl-kinship-clip-${i}`;
      clipPaths.push(`    <clipPath id="${clipId}">
      <circle cx="${cx}" cy="${cy}" r="${clipR}"/>
    </clipPath>`);
      medallions.push(`  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${medallionBg}"/>
  <image href="${escapeXml(slot.portraitDataUri)}" x="${cx - clipR}" y="${cy - clipR}" width="${clipR * 2}" height="${clipR * 2}" preserveAspectRatio="xMidYMin slice" clip-path="url(#${clipId})"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${effectiveAccent}" stroke-width="3.5"/>`);
    } else {
      medallions.push(`  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${medallionBg}" stroke="${effectiveAccent}" stroke-width="3.5"/>
  <text x="${cx}" y="${cy + 13}" text-anchor="middle" fill="${effectiveAccent}" font-family="${serifBoldFont}" font-size="36" font-weight="700" letter-spacing="1.5">${escapeXml(initials)}</text>`);
    }
  }

  const defs =
    clipPaths.length > 0
      ? `  <defs>
${clipPaths.join('\n')}
  </defs>`
      : '';

  const connectorX1 = centers[0] + r + 2;
  const connectorX2 = centers[1] - r - 2;
  const midX = Math.round((centers[0] + centers[1]) / 2);

  const panel = `  <rect x="${OG_RIGHT_PANEL_X}" y="92" width="310" height="446" rx="4" fill="${panelBg}" stroke="${ruleColor}" stroke-width="1.5"/>
  <rect x="${OG_RIGHT_PANEL_X + 14}" y="106" width="282" height="418" rx="2" fill="none" stroke="${innerRuleColor}" stroke-width="1"/>
  <rect x="${OG_RIGHT_PANEL_X + 20}" y="220" width="270" height="190" rx="6" fill="${cardBg}" stroke="${ruleColor}" stroke-width="1.25"/>
  <line x1="${connectorX1}" y1="${cy}" x2="${connectorX2}" y2="${cy}" stroke="${ruleColor}" stroke-width="2"/>
  <circle cx="${midX}" cy="${cy}" r="3.5" fill="${effectiveAccent}"/>
${medallions.join('\n')}`;

  return { defs, panel };
}

export function renderOgCardSvg(options: {
  title: string;
  subtitle: string;
  metadataLine?: string;
  footerCredit?: string | null;
  kicker?: string;
  surface?: BrandSurface;
  accent?: string;
  customMarkInnerSvg?: string;
  vignetteDataUri?: string;
  vignetteAlign?: 'top' | 'center';
  kinshipPortraits?: readonly [OgKinshipPortraitSlot, OgKinshipPortraitSlot];
  fanChart?: OgFanChartPanelOptions;
}): string {
  const { width, height } = KINLOOM_OG_DIMENSIONS;
  const surface: BrandSurface = options.surface ?? 'parchment';
  const accent = normalizeHex(options.accent, KINLOOM_BRAND_PALETTE.ochre);
  const isNavy = surface === 'navy';
  const bg = isNavy ? KINLOOM_BRAND_PALETTE.navy : KINLOOM_BRAND_PALETTE.parchment;
  const cardBg = isNavy ? '#22344F' : KINLOOM_BRAND_PALETTE.ivory;
  const panelBg = isNavy ? '#17253A' : KINLOOM_BRAND_PALETTE.parchment;
  const ruleColor = isNavy ? KINLOOM_BRAND_PALETTE.ruleDark : KINLOOM_BRAND_PALETTE.ruleLight;
  const innerRuleColor = isNavy ? '#2B3F5E' : '#E5DAC5';
  const topBarColor = isNavy ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;
  const titleColor = isNavy ? KINLOOM_BRAND_PALETTE.inkInverse : KINLOOM_BRAND_PALETTE.inkPrimary;
  const subtitleColor = isNavy ? KINLOOM_BRAND_PALETTE.inkInverseMuted : KINLOOM_BRAND_PALETTE.inkSecondary;
  const markPrimary = isNavy ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;
  const treeInk = isNavy ? KINLOOM_BRAND_PALETTE.ivory : KINLOOM_BRAND_PALETTE.navy;

  const markContent = options.customMarkInnerSvg
    ? options.customMarkInnerSvg
    : renderKinloomMarkPaths(markPrimary, accent);

  const serifBoldFont = `'Newsreader', Georgia, 'Times New Roman', serif`;
  const serifMediumFont = `'Newsreader Medium', 'Newsreader', Georgia, 'Times New Roman', serif`;
  const monoFont = `'IBM Plex Mono SemiBold', 'IBM Plex Mono', 'DejaVu Sans Mono', ui-monospace, monospace`;

  const kickerLayout = fitKickerLayout(options.kicker ?? '');
  const titleLayout = fitTitleLayout(options.title);
  const subtitleLayout = fitSubtitleLayout(options.subtitle, titleLayout.lines.length);
  const metaLayout = fitMetadataLine(options.metadataLine ?? '');

  // Optically center the title + rule + subtitle + optional metadata block in the left body zone.
  const titleAscent = Math.round(titleLayout.fontSize * 0.78);
  const titleSpan =
    titleLayout.lines.length > 0 ? titleAscent + (titleLayout.lines.length - 1) * titleLayout.lineHeight : 0;
  const gapTitleToRule = 28;
  const gapRuleToSubtitle =
    subtitleLayout.lines.length > 0 ? 22 + Math.round(subtitleLayout.fontSize * 0.78) : 0;
  const subtitleSpan =
    subtitleLayout.lines.length > 1 ? (subtitleLayout.lines.length - 1) * subtitleLayout.lineHeight : 0;
  const gapToMeta = metaLayout ? 44 : 0;
  const totalBlockHeight = titleSpan + gapTitleToRule + gapRuleToSubtitle + subtitleSpan + gapToMeta;

  const zoneTop = 182;
  const zoneBottom = 534;
  const blockTop = Math.max(zoneTop, Math.round(zoneTop + (zoneBottom - zoneTop - totalBlockHeight) * 0.4));
  const titleStartY = blockTop + titleAscent;

  const titleSvg = titleLayout.lines
    .map(
      (line, idx) =>
        `<text x="${OG_LEFT_X}" y="${titleStartY + idx * titleLayout.lineHeight}" fill="${titleColor}" font-family="${serifBoldFont}" font-size="${titleLayout.fontSize}" font-weight="700">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  const lastTitleBaseline =
    titleLayout.lines.length > 0
      ? titleStartY + (titleLayout.lines.length - 1) * titleLayout.lineHeight
      : blockTop + 40;
  const ruleY = lastTitleBaseline + gapTitleToRule;

  const subtitleY = ruleY + 22 + Math.round(subtitleLayout.fontSize * 0.78);
  const subtitleSvg = subtitleLayout.lines
    .map(
      (line, idx) =>
        `<text x="${OG_LEFT_X}" y="${subtitleY + idx * subtitleLayout.lineHeight}" fill="${subtitleColor}" font-family="${serifMediumFont}" font-size="${subtitleLayout.fontSize}" font-weight="500">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  const lastSubtitleBaseline =
    subtitleLayout.lines.length > 0
      ? subtitleY + (subtitleLayout.lines.length - 1) * subtitleLayout.lineHeight
      : ruleY;
  const metaY = Math.min(lastSubtitleBaseline + 44, 544);
  const metaSvg = metaLayout
    ? `<text x="${OG_LEFT_X}" y="${metaY}" fill="${subtitleColor}" font-family="${monoFont}" font-size="${metaLayout.fontSize}" font-weight="600" letter-spacing="${metaLayout.letterSpacing}">${escapeXml(metaLayout.text)}</text>`
    : '';

  const kickerBaselineY = Math.round(124 + kickerLayout.fontSize * 0.35);

  const footerCreditSvg = options.footerCredit?.trim()
    ? `<text x="1146" y="576" text-anchor="end" fill="${subtitleColor}" opacity="0.58" font-family="${monoFont}" font-size="13" letter-spacing="1.4">${escapeXml(options.footerCredit.trim().toUpperCase())}</text>`
    : '';

  const kinshipPanel = options.kinshipPortraits
    ? renderKinshipDualPortraitPanel({
        slots: options.kinshipPortraits,
        isNavy,
        panelBg,
        cardBg,
        ruleColor,
        innerRuleColor,
        accent,
        serifBoldFont,
      })
    : null;

  const fanChartPanel =
    !kinshipPanel && options.fanChart
      ? renderFanChartPanel({
          fanChart: options.fanChart,
          isNavy,
          panelBg,
          cardBg,
          ruleColor,
          innerRuleColor,
          accent,
          treeInk,
          serifBoldFont,
        })
      : null;

  const rightPanelDefs = kinshipPanel
    ? kinshipPanel.defs
    : fanChartPanel
      ? fanChartPanel.defs
      : options.vignetteDataUri
        ? `  <defs>
    <clipPath id="kl-vignette-clip">
      <rect x="816" y="100" width="294" height="430" rx="2"/>
    </clipPath>
  </defs>`
        : '';

  const vignetteAspectRatio = options.vignetteAlign === 'center' ? 'xMidYMid slice' : 'xMidYMin slice';

  const rightPanelSvg = kinshipPanel
    ? kinshipPanel.panel
    : fanChartPanel
      ? fanChartPanel.panel
      : options.vignetteDataUri
        ? `  <rect x="${OG_RIGHT_PANEL_X}" y="92" width="310" height="446" rx="4" fill="${panelBg}" stroke="${ruleColor}" stroke-width="1.5"/>
  <image href="${escapeXml(options.vignetteDataUri)}" x="816" y="100" width="294" height="430" preserveAspectRatio="${vignetteAspectRatio}" clip-path="url(#kl-vignette-clip)"/>`
        : `  <g transform="translate(${OG_RIGHT_PANEL_X}, 92)">
    <rect x="0" y="0" width="310" height="446" rx="4" fill="${panelBg}" stroke="${ruleColor}" stroke-width="1.5"/>
    <path d="M155 376 V300 M85 300 H225 M85 300 V220 M225 300 V220 M45 220 H125 M185 220 H265 M45 220 V140 M125 220 V140 M185 220 V140 M265 220 V140 M45 140 V82 M125 140 V82 M185 140 V82 M265 140 V82" stroke="${treeInk}" stroke-width="3" stroke-linecap="round" opacity="0.28"/>
    <path d="M155 376 V300 H85 V220 H125 V140" stroke="${accent}" stroke-width="4" stroke-linecap="round" opacity="0.88"/>
    <circle cx="155" cy="376" r="14" fill="${accent}"/>
    <circle cx="85" cy="300" r="11" fill="${treeInk}"/>
    <circle cx="225" cy="300" r="11" fill="${treeInk}" opacity="0.45"/>
    <circle cx="45" cy="220" r="9" fill="${treeInk}" opacity="0.45"/>
    <circle cx="125" cy="220" r="10" fill="${accent}"/>
    <circle cx="185" cy="220" r="9" fill="${treeInk}" opacity="0.45"/>
    <circle cx="265" cy="220" r="9" fill="${treeInk}" opacity="0.45"/>
    <circle cx="45" cy="140" r="7" fill="${treeInk}" opacity="0.35"/>
    <circle cx="125" cy="140" r="8" fill="${treeInk}"/>
    <circle cx="185" cy="140" r="7" fill="${treeInk}" opacity="0.35"/>
    <circle cx="265" cy="140" r="7" fill="${treeInk}" opacity="0.35"/>
    <circle cx="45" cy="82" r="5" fill="${treeInk}" opacity="0.25"/>
    <circle cx="125" cy="82" r="5" fill="${treeInk}" opacity="0.25"/>
    <circle cx="185" cy="82" r="5" fill="${treeInk}" opacity="0.25"/>
    <circle cx="265" cy="82" r="5" fill="${treeInk}" opacity="0.25"/>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" fill="none">
${rightPanelDefs}
  <rect x="0" y="0" width="${width}" height="${height}" fill="${bg}"/>
  <rect x="28" y="28" width="${width - 56}" height="${height - 56}" fill="${cardBg}" stroke="${ruleColor}" stroke-width="2"/>
  <rect x="38" y="38" width="${width - 76}" height="${height - 76}" stroke="${innerRuleColor}" stroke-width="1"/>
  <rect x="28" y="28" width="${width - 56}" height="8" fill="${topBarColor}"/>
  <rect x="28" y="28" width="320" height="8" fill="${accent}"/>
  <g transform="translate(80, 90) scale(2.8)">
    ${markContent}
  </g>
  <text x="${OG_KICKER_X}" y="${kickerBaselineY}" fill="${accent}" font-family="${monoFont}" font-size="${kickerLayout.fontSize}" font-weight="600" letter-spacing="${kickerLayout.letterSpacing}">${escapeXml(kickerLayout.text)}</text>
  ${titleSvg}
  <line x1="${OG_LEFT_X}" y1="${ruleY}" x2="752" y2="${ruleY}" stroke="${accent}" stroke-width="3.5"/>
  ${subtitleSvg}
  ${metaSvg}
${rightPanelSvg}
  ${footerCreditSvg}
</svg>
`;
}
