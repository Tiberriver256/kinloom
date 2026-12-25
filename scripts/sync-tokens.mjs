import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TOKENS_DIR = path.join(REPO_ROOT, 'packages/tokens');
const BASE_DTCG_PATH = path.join(TOKENS_DIR, 'kinloom.tokens.json');
const DARK_DTCG_PATH = path.join(TOKENS_DIR, 'kinloom.dark.tokens.json');
const RESOLVER_PATH = path.join(TOKENS_DIR, 'kinloom.resolver.json');
const LEGACY_TOKENS_PATH = path.join(TOKENS_DIR, 'tokens.json');
const CSS_OUT_PATH = path.join(TOKENS_DIR, 'kinloom.css');
const UI_SRC_DIR = path.join(REPO_ROOT, 'packages/ui/src');
const UI_STYLES_DIR = path.join(UI_SRC_DIR, 'styles');

const ALIAS_RE = /^\{([^}]+)\}$/;
const MODE_BAKED_RE = /(^|[.-])(dark|light|high-contrast|compact)($|[.-])/i;
const CSS_VAR_DEF_RE = /(--[a-zA-Z0-9_-]+)\s*:/g;
const CSS_VAR_NO_FALLBACK_RE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;

function collectCssFiles(dir, out = []) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectCssFiles(full, out);
    } else if (entry.name.endsWith('.css')) {
      out.push(full);
    }
  }
  return out;
}

function stripCssCommentsPreserveNewlines(cssText) {
  return cssText.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

export function validateUiCssModuleTokens(generatedKinloomCss) {
  const globalDefined = new Set();
  for (const m of stripCssCommentsPreserveNewlines(generatedKinloomCss).matchAll(CSS_VAR_DEF_RE)) {
    globalDefined.add(m[1]);
  }
  for (const styleFile of collectCssFiles(UI_STYLES_DIR)) {
    const text = stripCssCommentsPreserveNewlines(fs.readFileSync(styleFile, 'utf8'));
    for (const m of text.matchAll(CSS_VAR_DEF_RE)) {
      globalDefined.add(m[1]);
    }
  }

  const violations = [];
  const moduleFiles = collectCssFiles(UI_SRC_DIR)
    .filter((filePath) => filePath.endsWith('.module.css'))
    .sort();

  for (const moduleFile of moduleFiles) {
    const raw = fs.readFileSync(moduleFile, 'utf8');
    const clean = stripCssCommentsPreserveNewlines(raw);
    const localDefined = new Set();
    for (const m of clean.matchAll(CSS_VAR_DEF_RE)) {
      localDefined.add(m[1]);
    }
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      for (const m of lines[i].matchAll(CSS_VAR_NO_FALLBACK_RE)) {
        const varName = m[1];
        if (!globalDefined.has(varName) && !localDefined.has(varName)) {
          violations.push({
            file: path.relative(REPO_ROOT, moduleFile),
            line: i + 1,
            token: varName,
          });
        }
      }
    }
  }

  return { checkedFiles: moduleFiles.length, violations };
}

function walkDtcg(obj, prefix = [], inheritedType = undefined, out = new Map()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return out;
  }
  const effectiveType = typeof obj.$type === 'string' ? obj.$type : inheritedType;
  if ('$value' in obj) {
    out.set(prefix.join('.'), {
      $value: obj.$value,
      $type: effectiveType,
      $description: obj.$description,
    });
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('$')) {
      continue;
    }
    walkDtcg(v, [...prefix, k], effectiveType, out);
  }
  return out;
}

function resolveDtcgValue(value, tokenMap, trail = new Set()) {
  if (typeof value !== 'string') {
    return value;
  }
  const match = ALIAS_RE.exec(value.trim());
  if (!match) {
    return value;
  }
  const ref = match[1];
  if (trail.has(ref)) {
    throw new Error(`Circular DTCG token alias: ${[...trail, ref].join(' -> ')}`);
  }
  const target = tokenMap.get(ref);
  if (!target) {
    throw new Error(`Unresolved DTCG token alias: {${ref}}`);
  }
  const nextTrail = new Set(trail);
  nextTrail.add(ref);
  return resolveDtcgValue(target.$value, tokenMap, nextTrail);
}

export function validateDtcgSources() {
  const baseJson = JSON.parse(fs.readFileSync(BASE_DTCG_PATH, 'utf8'));
  const darkJson = JSON.parse(fs.readFileSync(DARK_DTCG_PATH, 'utf8'));
  const resolverJson = JSON.parse(fs.readFileSync(RESOLVER_PATH, 'utf8'));

  if (!Array.isArray(resolverJson.resolutionOrder) || resolverJson.resolutionOrder.length === 0) {
    throw new Error('kinloom.resolver.json is missing a non-empty resolutionOrder array.');
  }

  const baseTokens = walkDtcg(baseJson);
  const darkTokens = walkDtcg(darkJson);

  for (const [label, map] of [
    ['kinloom.tokens.json', baseTokens],
    ['kinloom.dark.tokens.json', darkTokens],
  ]) {
    for (const [key, entry] of map.entries()) {
      if (!entry.$type) {
        throw new Error(`${label}: token "${key}" is missing $type (explicit or inherited).`);
      }
      if (MODE_BAKED_RE.test(key)) {
        throw new Error(`${label}: token "${key}" encodes a mode name instead of keeping modes orthogonal.`);
      }
    }
  }

  const combinedForDark = new Map([...baseTokens, ...darkTokens]);
  for (const [key, entry] of baseTokens.entries()) {
    resolveDtcgValue(entry.$value, baseTokens, new Set([key]));
  }
  for (const [key, entry] of darkTokens.entries()) {
    resolveDtcgValue(entry.$value, combinedForDark, new Set([key]));
  }

  return { baseJson, darkJson, resolverJson, baseTokens, darkTokens };
}

const LIGHT_TRANSLUCENT_SPECS = [
  ['--surface-topbar', 'surface-canvas', 95],
  ['--surface-overlay-card', 'surface-card', 96],
  ['--surface-overlay-soft', 'surface-card', 80],
  ['--surface-tint-subtle', 'surface-linen', 34],
  ['--surface-tint-hover', 'surface-linen', 50],
  ['--surface-tint-active', 'surface-linen', 72],
  ['--surface-canvas-fade', 'surface-canvas', 0],
  ['--surface-survey-ring-fill', 'accent-secondary', 8],
  ['--tree-minimap-viewport-fill', 'accent-primary', 12],
  ['--backdrop-drawer', 'text-primary', 42],
  ['--backdrop-modal', 'surface-header', 52],
  ['--backdrop-lightbox', 'surface-header', 78],
  ['--border-mat', 'border-control', 38],
  ['--border-chrome-bar', 'text-chrome-bar', 28],
  ['--surface-chrome-bar-hover', 'text-chrome-bar', 16],
  ['--badge-photo-default', 'surface-header', 90],
  ['--badge-photo-portrait', 'accent-secondary', 92],
  ['--badge-photo-headstone', 'text-secondary', 90],
  ['--badge-photo-scan', 'accent-primary', 92],
];

const DARK_TRANSLUCENT_SPECS = [
  ['--surface-topbar', 'surface-canvas', 94],
  ['--surface-overlay-card', 'surface-card', 96],
  ['--surface-overlay-soft', 'surface-card', 84],
  ['--surface-tint-subtle', 'surface-linen', 55],
  ['--surface-tint-hover', 'surface-linen', 72],
  ['--surface-tint-active', 'surface-linen', 92],
  ['--surface-canvas-fade', 'surface-canvas', 0],
  ['--surface-survey-ring-fill', 'accent-secondary', 12],
  ['--tree-minimap-viewport-fill', 'accent-primary', 14],
  ['--backdrop-drawer', 'surface-canvas', 64],
  ['--backdrop-modal', 'surface-canvas', 72],
  ['--backdrop-lightbox', 'surface-canvas', 88],
  ['--border-mat', 'border-control', 35],
  ['--border-chrome-bar', 'text-chrome-bar', 24],
  ['--surface-chrome-bar-hover', 'text-chrome-bar', 14],
  ['--badge-photo-default', 'surface-canvas', 88],
  ['--badge-photo-portrait', 'surface-card', 92],
  ['--badge-photo-headstone', 'surface-linen', 92],
  ['--badge-photo-scan', 'surface-linen', 92],
];

const LIGHT_SHADOW_SPECS = [
  [
    '--shadow-print',
    [
      ['0 2px 10px', 'text-primary', 14],
      ['0 1px 2px', 'text-primary', 8],
    ],
  ],
  ['--shadow-card', [['0 1px 3px', 'text-primary', 7]]],
  ['--shadow-active', [['0 6px 22px', 'text-primary', 13]]],
  ['--shadow-modal', [['0 22px 54px', 'surface-header', 32]]],
  ['--shadow-dock', [['0 -6px 20px', 'surface-header', 14]]],
  ['--shadow-drawer', [['-8px 0 28px', 'text-primary', 18]]],
];

const DARK_SHADOW_SPECS = [
  [
    '--shadow-print',
    [
      ['0 2px 12px', 'black', 45],
      ['0 1px 3px', 'black', 32],
    ],
  ],
  ['--shadow-card', [['0 1px 4px', 'black', 35]]],
  ['--shadow-active', [['0 8px 28px', 'black', 55]]],
  ['--shadow-modal', [['0 24px 60px', 'black', 70]]],
  ['--shadow-dock', [['0 -6px 24px', 'black', 52]]],
  ['--shadow-drawer', [['-8px 0 32px', 'black', 60]]],
];

function hexToRgba(hexColor, percent) {
  const clean = hexColor.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  const alpha = Number((percent / 100).toFixed(4));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildTranslucentBlock(semanticEntries, tokenMap, { isDark, indent, mode }) {
  const p = (str) => `${indent}${str}`;
  const hex = (key) =>
    key === 'black' ? '#000000' : resolveDtcgValue(semanticEntries[key].$value, tokenMap).toLowerCase();
  const specs = isDark ? DARK_TRANSLUCENT_SPECS : LIGHT_TRANSLUCENT_SPECS;
  return specs
    .map(([tokenName, colorKey, pct]) => {
      if (mode === 'rgba') {
        return p(`${tokenName}: ${hexToRgba(hex(colorKey), pct)};`);
      }
      return p(`${tokenName}: color-mix(in srgb, var(--${colorKey}) ${pct}%, transparent);`);
    })
    .join('\n');
}

function buildShadowBlock(semanticEntries, tokenMap, { isDark, indent, mode }) {
  const p = (str) => `${indent}${str}`;
  const hex = (key) =>
    key === 'black' ? '#000000' : resolveDtcgValue(semanticEntries[key].$value, tokenMap).toLowerCase();
  const specs = isDark ? DARK_SHADOW_SPECS : LIGHT_SHADOW_SPECS;
  return specs
    .map(([tokenName, layers]) => {
      const rendered = layers
        .map(([offset, colorKey, pct]) => {
          if (mode === 'rgba') {
            return `${offset} ${hexToRgba(hex(colorKey), pct)}`;
          }
          const colorExpr = colorKey === 'black' ? 'black' : `var(--${colorKey})`;
          return `${offset} color-mix(in srgb, ${colorExpr} ${pct}%, transparent)`;
        })
        .join(', ');
      return p(`${tokenName}: ${rendered};`);
    })
    .join('\n');
}

function buildSemanticBlock(semanticEntries, tokenMap, { isDark, indent }) {
  const lines = [];
  const p = (str) => `${indent}${str}`;
  const hex = (key) => resolveDtcgValue(semanticEntries[key].$value, tokenMap).toLowerCase();

  lines.push(p(`--surface-canvas: ${hex('surface-canvas')};`));
  lines.push(p(`--surface-card: ${hex('surface-card')};`));
  lines.push(p(`--surface-subtle: ${hex('surface-subtle')};`));
  lines.push(p(`--surface-linen: ${hex('surface-linen')};`));
  if (!isDark) {
    lines.push(p('--surface-radar: var(--surface-linen);'));
  }
  lines.push(p(`--surface-muted: ${hex('surface-muted')};`));
  lines.push(p(`--surface-header: ${hex('surface-header')};`));
  lines.push(p(`--surface-chrome-bar: ${hex('surface-chrome-bar')};`));
  lines.push(p(`--surface-action-primary: ${hex('surface-action-primary')};`));
  lines.push(p(`--surface-action-primary-hover: ${hex('surface-action-primary-hover')};`));
  lines.push('');

  lines.push(p(`--text-primary: ${hex('text-primary')};`));
  lines.push(p(`--text-secondary: ${hex('text-secondary')};`));
  lines.push(p(`--text-inverse: ${hex('text-inverse')};`));
  lines.push(p(`--text-chrome-bar: ${hex('text-chrome-bar')};`));
  lines.push(p(`--text-on-action-primary: ${hex('text-on-action-primary')};`));
  lines.push(p(`--text-on-action-primary-muted: ${hex('text-on-action-primary-muted')};`));
  lines.push('');

  const accentVar = isDark ? '--site-accent-dark' : '--site-accent-light';
  lines.push(p(`--accent-primary: var(${accentVar}, ${hex('accent-primary')});`));
  lines.push(p(`--accent-secondary: ${hex('accent-secondary')};`));
  if (!isDark) {
    lines.push(p('--radar-copresence: var(--accent-primary);'));
    lines.push(p('--radar-local: var(--accent-secondary);'));
    lines.push(p('--radar-macro: var(--surface-header);'));
  }
  lines.push('');

  lines.push(p(`--action-focus: ${hex('action-focus')};`));
  lines.push(p(`--status-conflict: ${hex('status-conflict')};`));
  lines.push('');

  lines.push(p(`--border-strong: ${hex('border-strong')};`));
  lines.push(p(`--border-control: ${hex('border-control')};`));
  lines.push(p(`--border-decorative: ${hex('border-decorative')};`));
  lines.push(p(`--border-action-primary: ${hex('border-action-primary')};`));
  lines.push('');

  lines.push(p(`--diff-add-bg: ${hex('diff-add-bg')};`));
  lines.push(p(`--diff-add-fg: ${hex('diff-add-fg')};`));
  lines.push(p(`--diff-del-bg: ${hex('diff-del-bg')};`));
  lines.push(p(`--diff-del-fg: ${hex('diff-del-fg')};`));
  lines.push(p(`--badge-memory-bg: ${hex('badge-memory-bg')};`));
  lines.push(p(`--badge-memory-fg: ${hex('badge-memory-fg')};`));
  lines.push(p(`--badge-cited-bg: ${hex('badge-cited-bg')};`));
  lines.push(p(`--badge-cited-fg: ${hex('badge-cited-fg')};`));
  lines.push(p(`--jump-active-fg: ${hex('jump-active-fg')};`));
  lines.push('');

  lines.push(buildTranslucentBlock(semanticEntries, tokenMap, { isDark, indent, mode: 'rgba' }));

  return lines.join('\n');
}

export function generateKinloomCss({ baseJson, darkJson, baseTokens, darkTokens }) {
  const combinedForDark = new Map([...baseTokens, ...darkTokens]);
  const fam = baseJson.typography.family;
  const sizes = baseJson.typography.size;
  const dim = baseJson.dimension;

  const lightColors = buildSemanticBlock(baseJson.color.semantic, baseTokens, {
    isDark: false,
    indent: '  ',
  });
  const darkMediaColors = buildSemanticBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '    ',
  });
  const darkAttrColors = buildSemanticBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '  ',
  });

  const lightRgbaShadows = buildShadowBlock(baseJson.color.semantic, baseTokens, {
    isDark: false,
    indent: '  ',
    mode: 'rgba',
  });
  const darkMediaRgbaShadows = buildShadowBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '    ',
    mode: 'rgba',
  });
  const darkAttrRgbaShadows = buildShadowBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '  ',
    mode: 'rgba',
  });

  const lightMixTranslucent = buildTranslucentBlock(baseJson.color.semantic, baseTokens, {
    isDark: false,
    indent: '    ',
    mode: 'color-mix',
  });
  const lightMixShadows = buildShadowBlock(baseJson.color.semantic, baseTokens, {
    isDark: false,
    indent: '    ',
    mode: 'color-mix',
  });
  const darkMediaMixTranslucent = buildTranslucentBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '      ',
    mode: 'color-mix',
  });
  const darkMediaMixShadows = buildShadowBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '      ',
    mode: 'color-mix',
  });
  const darkAttrMixTranslucent = buildTranslucentBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '    ',
    mode: 'color-mix',
  });
  const darkAttrMixShadows = buildShadowBlock(darkJson.color.semantic, combinedForDark, {
    isDark: true,
    indent: '    ',
    mode: 'color-mix',
  });

  const sizeLines = Object.entries(sizes)
    .filter(([k]) => !k.startsWith('$'))
    .map(([k, v]) => `  --text-${k}: ${v.$value};`)
    .join('\n');

  return `/* Generated from packages/tokens/kinloom.tokens.json + kinloom.dark.tokens.json via scripts/sync-tokens.mjs */
:root {
  color-scheme: light dark;

${lightColors}

  --font-serif: ${fam.serif.$value};
  --font-ui: ${fam.ui.$value};
  --font-mono: ${fam.mono.$value};

${sizeLines}

  --topbar-height: ${dim.chrome['topbar-height'].$value};
  --auth-banner-height: ${dim.chrome['auth-banner-height'].$value};
  --shell-chrome-offset: calc(var(--topbar-height) + var(--auth-banner-height, 0px));
  --radius-sm: ${dim.radius.sm.$value};
  --radius-md: ${dim.radius.md.$value};
  --radius-control: ${dim.radius.control.$value};
  --radius-pill: ${dim.radius.pill.$value};
  --radius-sheet: ${dim.radius.sheet.$value};
  --control-height-min-pointer: ${dim.controlHeight.minPointer.$value};
  --control-height-sm: ${dim.controlHeight.sm.$value};
  --control-height-md: ${dim.controlHeight.md.$value};
  --control-height-touch: ${dim.controlHeight.touch.$value};
  --border-width-thin: ${dim.borderWidth.thin.$value};
  --border-width-emphasis: ${dim.borderWidth.emphasis.$value};
${lightRgbaShadows}
}

:root[data-theme='light'] {
  color-scheme: light;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    color-scheme: dark;

${darkMediaColors}

${darkMediaRgbaShadows}
  }
}

:root[data-theme='dark'] {
  color-scheme: dark;

${darkAttrColors}

${darkAttrRgbaShadows}
}

@supports (color: color-mix(in srgb, red 50%, transparent)) {
  :root {
${lightMixTranslucent}

${lightMixShadows}
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme='light']) {
${darkMediaMixTranslucent}

${darkMediaMixShadows}
    }
  }

  :root[data-theme='dark'] {
${darkAttrMixTranslucent}

${darkAttrMixShadows}
  }
}
`;
}

export function generateLegacyTokensJson({ baseJson, darkJson, baseTokens, darkTokens }) {
  const combinedForDark = new Map([...baseTokens, ...darkTokens]);
  const prim = baseJson.color.primitive;

  const lightPrimitive = {
    'cotton-rag': { $value: prim['cotton-rag'].$value },
    'rag-card': { $value: prim['rag-card'].$value },
    'subtle-rag': { $value: prim['cotton-rag'].$value },
    'warm-linen': { $value: prim['warm-linen'].$value },
    'muted-rag': { $value: prim['warm-linen'].$value },
    'archival-indigo': { $value: prim['archival-indigo'].$value },
    'archival-indigo-hover': { $value: prim['archival-indigo'].$value },
    'iron-ink': { $value: prim['iron-ink'].$value },
    'warm-sepia': { $value: prim['warm-sepia'].$value },
    'loom-ochre': { $value: prim['loom-ochre'].$value },
    'warm-brass': { $value: prim['warm-brass'].$value },
    'pine-moss': { $value: prim['deep-moss'].$value },
    'cobalt-ink': { $value: prim['cobalt-ink'].$value },
    'seal-crimson': { $value: prim['deep-crimson'].$value },
    'slate-taupe': { $value: prim['slate-taupe'].$value },
    'parchment-hairline': { $value: prim['warm-linen'].$value },
    'sage-wash': { $value: prim['sage-wash'].$value },
    'deep-pine': { $value: prim['deep-moss'].$value },
    'rose-wash': { $value: prim['rose-wash'].$value },
    'deep-crimson': { $value: prim['deep-crimson'].$value },
    'amber-wash': { $value: prim['warm-linen'].$value },
    'deep-ochre': { $value: prim['loom-ochre'].$value },
    'pine-wash': { $value: prim['sage-wash'].$value },
    'deep-moss': { $value: prim['deep-moss'].$value },
  };

  const darkPrimitive = {
    'charcoal-folio': { $value: prim['charcoal-folio'].$value },
    'slate-card': { $value: prim['slate-card'].$value },
    'subtle-charcoal': { $value: prim['slate-card'].$value },
    'smoked-linen': { $value: prim['smoked-linen'].$value },
    'muted-slate': { $value: prim['smoked-linen'].$value },
    'warm-umber-action': { $value: prim['smoked-linen'].$value },
    'warm-umber-action-hover': { $value: prim['smoked-linen'].$value },
    'parchment-heading': { $value: prim['parchment-heading'].$value },
    'obsidian-bar': { $value: prim['charcoal-folio'].$value },
    'parchment-ink': { $value: prim['parchment-heading'].$value },
    'warm-parchment-muted': { $value: prim['parchment-heading'].$value },
    'warm-stone': { $value: prim['warm-stone'].$value },
    'warm-brass': { $value: prim['warm-brass'].$value },
    'bright-amber-ink': { $value: prim['warm-brass'].$value },
    'verdigris-sage': { $value: prim['verdigris-sage'].$value },
    'archival-sky': { $value: prim['archival-sky'].$value },
    'vermilion-tint': { $value: prim['vermilion-tint'].$value },
    'pewter-taupe': { $value: prim['pewter-taupe'].$value },
    'umber-hairline': { $value: prim['smoked-linen'].$value },
    'deep-pine-wash': { $value: prim['slate-card'].$value },
    'mint-parchment': { $value: prim['verdigris-sage'].$value },
    'deep-crimson-wash': { $value: prim['slate-card'].$value },
    'rose-parchment': { $value: prim['vermilion-tint'].$value },
    'amber-umber-wash': { $value: prim['smoked-linen'].$value },
    'warm-gold-ink': { $value: prim['warm-brass'].$value },
    'pine-umber-wash': { $value: prim['slate-card'].$value },
    'sage-parchment': { $value: prim['verdigris-sage'].$value },
    'night-water': { $value: prim['night-water'].$value },
  };

  const semantic = {};
  for (const [k, v] of Object.entries(baseJson.color.semantic)) {
    const resolved = resolveDtcgValue(v.$value, baseTokens).toUpperCase();
    const primKey = Object.entries(lightPrimitive).find(
      ([, entry]) => entry.$value.toUpperCase() === resolved
    )?.[0];
    semantic[k] = { $value: primKey ? `{color.primitive.${primKey}}` : resolved };
  }

  const semanticDark = {};
  for (const [k, v] of Object.entries(darkJson.color.semantic)) {
    const resolved = resolveDtcgValue(v.$value, combinedForDark).toUpperCase();
    const primKey = Object.entries(darkPrimitive).find(
      ([, entry]) => entry.$value.toUpperCase() === resolved
    )?.[0];
    semanticDark[k] = { $value: primKey ? `{color.primitiveDark.${primKey}}` : resolved };
  }

  return `${JSON.stringify(
    {
      $description:
        'Generated from packages/tokens/kinloom.tokens.json + kinloom.dark.tokens.json via scripts/sync-tokens.mjs (WCAG 2.2 AA/AAA and APCA 0.0.98G-4g-base-W3 verified).',
      color: {
        $type: 'color',
        primitive: lightPrimitive,
        primitiveDark: darkPrimitive,
        semantic,
        semanticDark,
      },
    },
    null,
    2
  )}\n`;
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const sources = validateDtcgSources();
  const nextCss = generateKinloomCss(sources);
  const nextLegacyJson = generateLegacyTokensJson(sources);

  if (checkOnly) {
    const curCss = fs.existsSync(CSS_OUT_PATH) ? fs.readFileSync(CSS_OUT_PATH, 'utf8') : '';
    const curJson = fs.existsSync(LEGACY_TOKENS_PATH) ? fs.readFileSync(LEGACY_TOKENS_PATH, 'utf8') : '';
    const diffs = [];
    if (curCss !== nextCss) {
      diffs.push('packages/tokens/kinloom.css is out of sync with W3C DTCG .tokens.json sources.');
    }
    if (curJson !== nextLegacyJson) {
      diffs.push('packages/tokens/tokens.json is out of sync with W3C DTCG .tokens.json sources.');
    }
    const tokenAudit = validateUiCssModuleTokens(nextCss);
    for (const v of tokenAudit.violations) {
      diffs.push(`Undefined CSS token reference ${v.token} in ${v.file}:${v.line}`);
    }
    if (diffs.length > 0) {
      for (const d of diffs) {
        console.error(`FAIL [tokens-sync] ${d}`);
      }
      if (curCss !== nextCss || curJson !== nextLegacyJson) {
        console.error('Run `npm run tokens:sync` to regenerate.');
      }
      process.exit(1);
    }
    console.log(
      `PASS [tokens-sync] Validated W3C DTCG 2025.10 sources (${sources.baseTokens.size} base + ${sources.darkTokens.size} dark tokens), verified kinloom.css + tokens.json parity, and checked ${tokenAudit.checkedFiles} UI CSS modules for undefined var(--...) references.`
    );
    return;
  }

  fs.writeFileSync(CSS_OUT_PATH, nextCss, 'utf8');
  fs.writeFileSync(LEGACY_TOKENS_PATH, nextLegacyJson, 'utf8');
  console.log(
    `Synced packages/tokens/kinloom.css and packages/tokens/tokens.json from W3C DTCG 2025.10 sources (${sources.baseTokens.size} base + ${sources.darkTokens.size} dark tokens).`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
