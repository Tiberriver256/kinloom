import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverExtensionRoutesFromRepo, extractExtensionRoutesFromConfig } from './routeDiscovery.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('extractExtensionRoutesFromConfig', () => {
  it('extracts route and routes entries with Extension labels', () => {
    const result = extractExtensionRoutesFromConfig({
      extensions: {
        'alder-story': {
          enabled: true,
          route: '/stories/frontier-memoir',
        },
        'quilt-showcase': {
          routes: ['/showcase/quilt-gallery', '/showcase/quilt-patterns'],
        },
        'combined-module': {
          route: '/chronicles/river-crossing',
          routes: ['/chronicles/homestead-ledger', '/chronicles/river-crossing'],
        },
      },
    });

    expect(result).toEqual([
      {
        extensionKey: 'alder-story',
        route: '/stories/frontier-memoir',
        label: 'Extension: alder-story',
      },
      {
        extensionKey: 'quilt-showcase',
        route: '/showcase/quilt-gallery',
        label: 'Extension: quilt-showcase',
      },
      {
        extensionKey: 'quilt-showcase',
        route: '/showcase/quilt-patterns',
        label: 'Extension: quilt-showcase',
      },
      {
        extensionKey: 'combined-module',
        route: '/chronicles/river-crossing',
        label: 'Extension: combined-module',
      },
      {
        extensionKey: 'combined-module',
        route: '/chronicles/homestead-ledger',
        label: 'Extension: combined-module',
      },
    ]);
  });

  it('skips disabled extensions, non-object entries, non-string array items, and invalid configs', () => {
    expect(extractExtensionRoutesFromConfig(null)).toEqual([]);
    expect(extractExtensionRoutesFromConfig('not-an-object')).toEqual([]);
    expect(extractExtensionRoutesFromConfig({})).toEqual([]);
    expect(extractExtensionRoutesFromConfig({ extensions: ['invalid'] })).toEqual([]);

    const result = extractExtensionRoutesFromConfig({
      extensions: {
        disabled_ext: { enabled: false, route: '/stories/hidden', routes: ['/stories/also-hidden'] },
        primitive_ext: true,
        null_ext: null,
        array_ext: ['/stories/ignored'],
        mixed_items: {
          route: 42,
          routes: [null, 123, { path: '/nested' }, '/showcase/quilt-gallery', ''],
        },
      },
    });

    expect(result).toEqual([
      {
        extensionKey: 'mixed_items',
        route: '/showcase/quilt-gallery',
        label: 'Extension: mixed_items',
      },
    ]);
  });

  it('deduplicates across extensions and excludes core or plugin routes', () => {
    const exclude = new Set(['/', '/tree', '/recipes', '/person/ada-lovelace']);
    const result = extractExtensionRoutesFromConfig(
      {
        extensions: {
          'first-ext': {
            route: '/stories/frontier-memoir/',
            routes: ['/tree', '/recipes', '/showcase/quilt-gallery'],
          },
          'second-ext': {
            route: '/stories/frontier-memoir',
            routes: ['/showcase/quilt-gallery#top', '/person/ada-lovelace', '/oral-history'],
          },
        },
      },
      exclude
    );

    expect(result).toEqual([
      {
        extensionKey: 'first-ext',
        route: '/stories/frontier-memoir',
        label: 'Extension: first-ext',
      },
      {
        extensionKey: 'first-ext',
        route: '/showcase/quilt-gallery',
        label: 'Extension: first-ext',
      },
      {
        extensionKey: 'second-ext',
        route: '/oral-history',
        label: 'Extension: second-ext',
      },
    ]);
  });

  it('rejects external URLs, bare relative paths, and api or admin routes', () => {
    const result = extractExtensionRoutesFromConfig({
      extensions: {
        unsafe_ext: {
          routes: [
            '',
            '   ',
            'stories/foo',
            'https://evil.example/stories/memoir',
            'http://evil.example/stories/memoir',
            '//cdn.example/x',
            'mailto:archivist@alder.example',
            'javascript:alert(1)',
            '/api',
            '/api/',
            '/api/bundle',
            '/API/internal?debug=1',
            '/admin',
            '/admin/',
            '/admin/settings',
            '/Admin/users?tab=roles',
            '/apiculture',
            '/stories/frontier-memoir',
          ],
        },
      },
    });

    expect(result).toEqual([
      {
        extensionKey: 'unsafe_ext',
        route: '/apiculture',
        label: 'Extension: unsafe_ext',
      },
      {
        extensionKey: 'unsafe_ext',
        route: '/stories/frontier-memoir',
        label: 'Extension: unsafe_ext',
      },
    ]);
  });

  it('normalizes trailing slashes, duplicate slashes, query strings, and hashes', () => {
    const result = extractExtensionRoutesFromConfig({
      extensions: {
        'alder-story': {
          routes: [
            '  /stories//frontier-memoir///  ',
            '/showcase/quilt-gallery/?era=1890&view=grid#plate-2',
            '/stories/frontier-memoir#chapter-1',
            '/chronicles///ledger/#summary',
          ],
        },
      },
    });

    expect(result).toEqual([
      {
        extensionKey: 'alder-story',
        route: '/stories/frontier-memoir',
        label: 'Extension: alder-story',
      },
      {
        extensionKey: 'alder-story',
        route: '/showcase/quilt-gallery?era=1890&view=grid',
        label: 'Extension: alder-story',
      },
      {
        extensionKey: 'alder-story',
        route: '/chronicles/ledger',
        label: 'Extension: alder-story',
      },
    ]);
  });
});

describe('discoverExtensionRoutesFromRepo', () => {
  it('parses a full valid kinloom.config.yaml', async () => {
    const tmp = await makeTempDir('kinloom-ext-full-');
    fs.writeFileSync(
      path.join(tmp, 'kinloom.config.yaml'),
      [
        'schemaVersion: 1',
        'site:',
        '  title: Alder Family Archive',
        '  familyName: Alder',
        '  gedcomSourceName: ALDER_ARCHIVE',
        'extensions:',
        '  alder-story:',
        '    enabled: true',
        '    route: /stories/frontier-memoir',
        '  quilt-gallery:',
        '    routes:',
        '      - /showcase/quilt-gallery',
        '      - /api/blocked',
      ].join('\n'),
      'utf8'
    );

    const routes = discoverExtensionRoutesFromRepo(tmp, new Set(['/']));
    expect(routes).toEqual([
      {
        extensionKey: 'alder-story',
        route: '/stories/frontier-memoir',
        label: 'Extension: alder-story',
      },
      {
        extensionKey: 'quilt-gallery',
        route: '/showcase/quilt-gallery',
        label: 'Extension: quilt-gallery',
      },
    ]);
  });

  it('falls back to raw YAML parsing when schema validation fails on minimal config', async () => {
    const tmp = await makeTempDir('kinloom-ext-min-');
    fs.writeFileSync(
      path.join(tmp, 'kinloom.config.yaml'),
      ['extensions:', '  frontier-memoir:', '    route: /stories/frontier-memoir/'].join('\n'),
      'utf8'
    );

    expect(discoverExtensionRoutesFromRepo(tmp)).toEqual([
      {
        extensionKey: 'frontier-memoir',
        route: '/stories/frontier-memoir',
        label: 'Extension: frontier-memoir',
      },
    ]);
  });

  it('returns an empty array when kinloom.config.yaml is missing or malformed', async () => {
    const missingDir = await makeTempDir('kinloom-ext-missing-');
    expect(discoverExtensionRoutesFromRepo(missingDir)).toEqual([]);

    const badDir = await makeTempDir('kinloom-ext-bad-');
    fs.writeFileSync(path.join(badDir, 'kinloom.config.yaml'), 'extensions:\n  broken: [unclosed\n', 'utf8');
    expect(discoverExtensionRoutesFromRepo(badDir)).toEqual([]);
  });
});
