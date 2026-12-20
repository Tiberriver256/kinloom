import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_404_PATH = path.join(REPO_ROOT, 'apps', 'docs', 'public', '404.html');

function run404RedirectScript(pathname: string, search = '', hash = ''): string | null {
  const html = fs.readFileSync(HTML_404_PATH, 'utf8');
  const scriptMatch = /<script>([\s\S]*?)<\/script>/i.exec(html);
  if (!scriptMatch?.[1]) {
    throw new Error('Missing inline <script> in apps/docs/public/404.html');
  }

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
  vm.runInNewContext(scriptMatch[1], sandbox);
  return redirectedTo;
}

describe('apps/docs/public/404.html legacy demo bookmark redirector', () => {
  it('redirects legacy /kinloom/<demo-route> bookmarks to /kinloom/demo/<demo-route> preserving query and hash', () => {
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
    expect(run404RedirectScript('/kinloom/books')).toBe('/kinloom/demo/books');
    expect(run404RedirectScript('/kinloom/recipes')).toBe('/kinloom/demo/recipes');
    expect(run404RedirectScript('/kinloom/stories')).toBe('/kinloom/demo/stories');
    expect(run404RedirectScript('/kinloom/ai-assistants')).toBe('/kinloom/demo/ai-assistants');
    expect(run404RedirectScript('/kinloom/privacy')).toBe('/kinloom/demo/privacy');
  });

  it('supports root-relative local preview paths without /kinloom prefix', () => {
    expect(run404RedirectScript('/tree', '?mode=full')).toBe('/demo/tree?mode=full');
    expect(run404RedirectScript('/person/mary-todd')).toBe('/demo/person/mary-todd');
  });

  it('does not loop on /kinloom/demo/* or redirect genuine unknown guide paths', () => {
    expect(run404RedirectScript('/kinloom/demo/tree')).toBeNull();
    expect(run404RedirectScript('/kinloom/unknown-guide-page')).toBeNull();
    expect(run404RedirectScript('/kinloom/getting-started/typo')).toBeNull();
  });
});
