import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_404_PATH = path.join(REPO_ROOT, 'apps', 'docs', 'public', '404.html');
const KINLOOM_APP_PATH = path.join(REPO_ROOT, 'packages', 'ui', 'src', 'KinloomApp.tsx');
const UI_PLUGINS_DIR = path.join(REPO_ROOT, 'packages', 'ui', 'src', 'plugins');
const UI_LIB_DIR = path.join(REPO_ROOT, 'packages', 'ui', 'src', 'lib');
const DOCS_CONTENT_DIR = path.join(REPO_ROOT, 'apps', 'docs', 'content', 'docs');

/**
 * Live archive prefixes intentionally excluded from legacy demo redirects because
 * the User Guide owns the same top-level path segment under `apps/docs/content/docs/`.
 */
const GUIDE_OWNED_EXCLUDED_PREFIXES = new Set<string>(['/admin']);

function extractInlineScript(html: string): string {
  const openTag = '<script>';
  const closeTag = '</script>';
  const start = html.indexOf(openTag);
  const end = start === -1 ? -1 : html.indexOf(closeTag, start + openTag.length);
  if (start === -1 || end === -1) {
    throw new Error('Missing inline <script> in apps/docs/public/404.html');
  }
  return html.slice(start + openTag.length, end);
}

function run404RedirectScript(pathname: string, search = '', hash = ''): string | null {
  const html = fs.readFileSync(HTML_404_PATH, 'utf8');
  const scriptSource = extractInlineScript(html);

  let redirectedTo: string | null = null;
  const sandbox = {
    window: {
      location: {
        pathname,
        search,
        hash,
        replace(target: string) {
          redirectedTo = target;
        },
      },
    },
  };
  vm.runInNewContext(scriptSource, sandbox);
  return redirectedTo;
}

function extractLegacyPrefixesFrom404(): string[] {
  const html = fs.readFileSync(HTML_404_PATH, 'utf8');
  const scriptSource = extractInlineScript(html);
  const marker = 'var LEGACY_PREFIXES =';
  const start = scriptSource.indexOf(marker);
  if (start === -1) {
    throw new Error('Missing LEGACY_PREFIXES declaration in apps/docs/public/404.html');
  }
  const openBracket = scriptSource.indexOf('[', start + marker.length);
  const closeBracket = openBracket === -1 ? -1 : scriptSource.indexOf('];', openBracket);
  if (openBracket === -1 || closeBracket === -1) {
    throw new Error('Malformed LEGACY_PREFIXES array in apps/docs/public/404.html');
  }
  const arrayExpr = scriptSource.slice(openBracket, closeBracket + 1);
  const evaluated: unknown = vm.runInNewContext(`(${arrayExpr})`, {});
  if (!Array.isArray(evaluated) || !evaluated.every((item): item is string => typeof item === 'string')) {
    throw new Error('LEGACY_PREFIXES must be a string array');
  }
  return evaluated;
}

function normalizeRouteToLegacyPrefix(routePath: string): string | null {
  if (routePath === '/' || routePath === '*') {
    return null;
  }
  const paramIdx = routePath.indexOf('/:');
  if (paramIdx !== -1) {
    return routePath.slice(0, paramIdx + 1);
  }
  return routePath;
}

function extractKinloomAppRoutePrefixes(): string[] {
  const source = fs.readFileSync(KINLOOM_APP_PATH, 'utf8');
  const prefixes = new Set<string>();
  const marker = '<Route path="';
  let cursor = 0;

  while (cursor < source.length) {
    const idx = source.indexOf(marker, cursor);
    if (idx === -1) {
      break;
    }
    const valueStart = idx + marker.length;
    const valueEnd = source.indexOf('"', valueStart);
    if (valueEnd === -1) {
      break;
    }
    const routePath = source.slice(valueStart, valueEnd);
    const normalized = normalizeRouteToLegacyPrefix(routePath);
    if (normalized) {
      prefixes.add(normalized);
    }
    cursor = valueEnd + 1;
  }

  return [...prefixes];
}

function extractExportedStringConstant(filePath: string, constantName: string): string {
  const source = fs.readFileSync(filePath, 'utf8');
  const marker = `export const ${constantName} = '`;
  const idx = source.indexOf(marker);
  if (idx === -1) {
    throw new Error(`Missing exported string constant ${constantName} in ${filePath}`);
  }
  const valueStart = idx + marker.length;
  const valueEnd = source.indexOf("'", valueStart);
  if (valueEnd === -1) {
    throw new Error(`Unterminated string constant ${constantName} in ${filePath}`);
  }
  return source.slice(valueStart, valueEnd);
}

function extractPluginRoutePrefixes(): string[] {
  const prefixes = new Set<string>();

  // Book publishing plugin mounts '/books' directly in its routes array.
  const bookPluginSource = fs.readFileSync(path.join(UI_PLUGINS_DIR, 'bookPublishingPlugin.tsx'), 'utf8');
  if (bookPluginSource.includes("path: '/books'")) {
    prefixes.add('/books');
  }

  // Open Finance, Recipes, and Stories plugins mount their default route constants.
  const pluginConstantSpecs: readonly { pluginFile: string; modelFile: string; constantName: string }[] = [
    {
      pluginFile: 'openFinancePlugin.tsx',
      modelFile: 'openFinanceModel.ts',
      constantName: 'DEFAULT_OPEN_FINANCE_ROUTE',
    },
    {
      pluginFile: 'recipesPlugin.tsx',
      modelFile: 'recipes/catalogFilter.ts',
      constantName: 'DEFAULT_RECIPES_ROUTE_BASE',
    },
    {
      pluginFile: 'storiesPlugin.tsx',
      modelFile: 'storiesModel.ts',
      constantName: 'DEFAULT_STORIES_ROUTE_BASE',
    },
  ];

  for (const spec of pluginConstantSpecs) {
    const pluginSource = fs.readFileSync(path.join(UI_PLUGINS_DIR, spec.pluginFile), 'utf8');
    if (!pluginSource.includes(spec.constantName)) {
      throw new Error(`Expected ${spec.pluginFile} to reference ${spec.constantName}`);
    }
    const routePath = extractExportedStringConstant(path.join(UI_LIB_DIR, spec.modelFile), spec.constantName);
    const normalized = normalizeRouteToLegacyPrefix(routePath);
    if (normalized) {
      prefixes.add(normalized);
    }
  }

  return [...prefixes];
}

describe('apps/docs/public/404.html legacy demo bookmark redirector', () => {
  it('redirects legacy /kinloom/<demo-route> bookmarks to /kinloom/demo/<demo-route> preserving query and hash', () => {
    expect(run404RedirectScript('/kinloom/people', '?sort=birth', '#directory')).toBe(
      '/kinloom/demo/people?sort=birth#directory'
    );
    expect(run404RedirectScript('/kinloom/person/abraham-lincoln', '?tab=timeline', '#bio')).toBe(
      '/kinloom/demo/person/abraham-lincoln?tab=timeline#bio'
    );
    expect(run404RedirectScript('/kinloom/place/springfield-il')).toBe('/kinloom/demo/place/springfield-il');
    expect(run404RedirectScript('/kinloom/places')).toBe('/kinloom/demo/places');
    expect(run404RedirectScript('/kinloom/time', '?year=1860')).toBe('/kinloom/demo/time?year=1860');
    expect(run404RedirectScript('/kinloom/tree')).toBe('/kinloom/demo/tree');
    expect(run404RedirectScript('/kinloom/map')).toBe('/kinloom/demo/map');
    expect(run404RedirectScript('/kinloom/kinship')).toBe('/kinloom/demo/kinship');
    expect(run404RedirectScript('/kinloom/evidence')).toBe('/kinloom/demo/evidence');
    expect(run404RedirectScript('/kinloom/changes', '?filter=additions', '#recent')).toBe(
      '/kinloom/demo/changes?filter=additions#recent'
    );
    expect(run404RedirectScript('/kinloom/research', '?status=open', '#queue')).toBe(
      '/kinloom/demo/research?status=open#queue'
    );
    expect(run404RedirectScript('/kinloom/books')).toBe('/kinloom/demo/books');
    expect(run404RedirectScript('/kinloom/recipes')).toBe('/kinloom/demo/recipes');
    expect(run404RedirectScript('/kinloom/stories')).toBe('/kinloom/demo/stories');
    expect(run404RedirectScript('/kinloom/support', '?goal=hosting', '#ledger')).toBe(
      '/kinloom/demo/support?goal=hosting#ledger'
    );
    expect(run404RedirectScript('/kinloom/ai-assistants')).toBe('/kinloom/demo/ai-assistants');
    expect(run404RedirectScript('/kinloom/privacy')).toBe('/kinloom/demo/privacy');
  });

  it('redirects subpaths under /people, /changes, /research, and /support preserving query and hash', () => {
    expect(run404RedirectScript('/kinloom/people/all', '?page=2', '#top')).toBe(
      '/kinloom/demo/people/all?page=2#top'
    );
    expect(run404RedirectScript('/kinloom/changes/42', '?diff=1', '#summary')).toBe(
      '/kinloom/demo/changes/42?diff=1#summary'
    );
    expect(run404RedirectScript('/kinloom/research/item-1', '?tab=notes', '#sources')).toBe(
      '/kinloom/demo/research/item-1?tab=notes#sources'
    );
    expect(run404RedirectScript('/kinloom/support/thanks', '?ref=footer', '#receipt')).toBe(
      '/kinloom/demo/support/thanks?ref=footer#receipt'
    );
  });

  it('supports root-relative local preview paths without /kinloom prefix', () => {
    expect(run404RedirectScript('/tree', '?mode=full')).toBe('/demo/tree?mode=full');
    expect(run404RedirectScript('/person/mary-todd')).toBe('/demo/person/mary-todd');
    expect(run404RedirectScript('/people', '?sort=name', '#top')).toBe('/demo/people?sort=name#top');
    expect(run404RedirectScript('/changes', '?limit=20', '#latest')).toBe('/demo/changes?limit=20#latest');
    expect(run404RedirectScript('/research', '?priority=high', '#open')).toBe(
      '/demo/research?priority=high#open'
    );
    expect(run404RedirectScript('/support', '?currency=usd', '#donate')).toBe(
      '/demo/support?currency=usd#donate'
    );
  });

  it('does not loop on /kinloom/demo/* or redirect genuine unknown guide paths or guide-owned /admin routes', () => {
    expect(run404RedirectScript('/kinloom/demo/tree')).toBeNull();
    expect(run404RedirectScript('/demo/people')).toBeNull();
    expect(run404RedirectScript('/kinloom/admin')).toBeNull();
    expect(run404RedirectScript('/kinloom/admin/nonexistent')).toBeNull();
    expect(run404RedirectScript('/kinloom/unknown-guide-page')).toBeNull();
    expect(run404RedirectScript('/kinloom/getting-started/typo')).toBeNull();
  });

  it('keeps LEGACY_PREFIXES in parity with live routes declared in KinloomApp and UI plugins', () => {
    const legacyPrefixes = extractLegacyPrefixesFrom404();
    const expectedPrefixes = new Set<string>([
      ...extractKinloomAppRoutePrefixes(),
      ...extractPluginRoutePrefixes(),
    ]);

    for (const excluded of GUIDE_OWNED_EXCLUDED_PREFIXES) {
      const guideSectionDir = path.join(DOCS_CONTENT_DIR, excluded.replace(/^\//, ''));
      expect(fs.existsSync(guideSectionDir)).toBe(true);
      expect(legacyPrefixes).not.toContain(excluded);
      expectedPrefixes.delete(excluded);
    }

    expect([...new Set(legacyPrefixes)].sort()).toEqual([...expectedPrefixes].sort());
    expect(legacyPrefixes.length).toBe(expectedPrefixes.size);
  });
});
