import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  compileArchive,
  KINLOOM_OG_DIMENSIONS,
  parseKinloomConfigYaml,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli/runCli.js';
import {
  assertSafeStaticRouteSegment,
  buildStaticCanonicalUrl,
  normalizeStaticBaseUrl,
  runPrerenderStaticCommand,
} from './prerenderStatic.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_CONFIG_YAML = `site:
  title: Alder Family Archive
  familyName: Alder Family
  gedcomSourceName: ALDER_ARCHIVE
  description: Historical archive for the Alder family.
  canonicalUrl: https://archive.example.com/alder
  footerCredit: Built with Kinloom
theme:
  accent: "#2F5245"
privacy:
  livingCutoffYears: 101
  referenceYear: 2026
`;

const SAMPLE_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Old Title</title>
    <meta name="description" content="Old description" />
    <meta property="og:title" content="Old Title" />
    <meta property="og:image" content="/og-default.png" />
    <style>body{margin:0;background:#F5EFE2}</style>
    <meta name="kinloom-route-preload" content="e30=">
    <script>window.__KINLOOM_ARCHIVE_PROMISE__=fetch("/alder/data/archive.json");</script>
    <script type="module" src="/alder/assets/index.js"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

async function createSampleJpeg(targetPath: string): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const buf = await sharp({
    create: {
      width: 64,
      height: 64,
      channels: 3,
      background: { r: 90, g: 120, b: 100 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  await writeFile(targetPath, buf);
}

async function writeSampleYamlFixture(dir: string): Promise<{ dataDir: string; configPath: string }> {
  const dataDir = path.join(dir, 'data');
  await mkdir(dataDir, { recursive: true });
  const configPath = path.join(dir, 'kinloom.config.yaml');
  await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');

  await writeFile(
    path.join(dataDir, 'people.yaml'),
    serializePeopleYaml([
      {
        id: 'p_arthur_alder_1850',
        slug: 'arthur-alder-1850',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        birth_edtf: '1850-03-14',
        death_edtf: '1922-11-02',
        is_living: false,
        portrait_url: '/media/arthur.jpg',
        sex: 'M',
        lineage_group: 'ancestor',
        alt_names: [],
      },
      {
        id: 'p_sidney_jones_living',
        slug: 'sidney-jones-living',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1988-05-10',
        death_edtf: '',
        is_living: true,
        portrait_url: '/media/sidney.jpg',
        sex: 'U',
        lineage_group: 'descendant',
        alt_names: [],
      },
      {
        id: 'p_alex_garcia_recent',
        slug: 'alex-garcia-recent',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        birth_edtf: '1950-01-01',
        death_edtf: '',
        is_living: false,
        portrait_url: null,
        sex: 'U',
        lineage_group: 'descendant',
        alt_names: [],
      },
      {
        id: 'p_zhang_wei_undated',
        slug: 'zhang-wei-undated',
        full_name: 'Zhang Wei',
        given_name: 'Wei',
        surname: 'Zhang',
        birth_edtf: '',
        death_edtf: '',
        is_living: false,
        portrait_url: null,
        sex: 'U',
        lineage_group: 'extended',
        alt_names: [],
      },
    ]),
    'utf8'
  );
  await writeFile(
    path.join(dataDir, 'places.yaml'),
    serializePlacesYaml([
      {
        id: 'pl_springfield_il',
        slug: 'springfield-il',
        name: 'Springfield',
        full_name: 'Springfield, Sangamon County, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.7817,
        lng: -89.6501,
        summary: 'Historic Illinois state capital.',
        photo_url: '/media/springfield.jpg',
      },
    ]),
    'utf8'
  );
  await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

  return { dataDir, configPath };
}

describe('kinloom prerender-static command', () => {
  it('normalizes baseUrl for root and subpath deployments without duplicate slashes', () => {
    expect(normalizeStaticBaseUrl(undefined)).toBe('/');
    expect(normalizeStaticBaseUrl('')).toBe('/');
    expect(normalizeStaticBaseUrl('/')).toBe('/');
    expect(normalizeStaticBaseUrl('///')).toBe('/');
    expect(normalizeStaticBaseUrl('kinloom')).toBe('/kinloom/');
    expect(normalizeStaticBaseUrl('/kinloom')).toBe('/kinloom/');
    expect(normalizeStaticBaseUrl('/kinloom/')).toBe('/kinloom/');
    expect(normalizeStaticBaseUrl('//kinloom//')).toBe('/kinloom/');

    expect(buildStaticCanonicalUrl('https://tiberriver256.github.io', '/', '')).toBe(
      'https://tiberriver256.github.io/'
    );
    expect(buildStaticCanonicalUrl('https://tiberriver256.github.io', '/', '/og/site.png')).toBe(
      'https://tiberriver256.github.io/og/site.png'
    );
    expect(buildStaticCanonicalUrl('https://tiberriver256.github.io', '/kinloom/', '')).toBe(
      'https://tiberriver256.github.io/kinloom/'
    );
    expect(
      buildStaticCanonicalUrl(
        'https://tiberriver256.github.io',
        '/kinloom/',
        '/og/person/abraham-lincoln-1809.png'
      )
    ).toBe('https://tiberriver256.github.io/kinloom/og/person/abraham-lincoln-1809.png');
    expect(buildStaticCanonicalUrl(null, '/kinloom/', '/tree')).toBe('/kinloom/tree');
    expect(
      buildStaticCanonicalUrl('https://archive.example.com', '/kinloom/', 'https://cdn.example.com/a.png')
    ).toBe('https://cdn.example.com/a.png');
  });

  it('rejects unsafe route segments containing path traversal sequences', () => {
    expect(assertSafeStaticRouteSegment('arthur-alder-1850', 'person')).toBe('arthur-alder-1850');
    for (const bad of ['', '.', '..', '../evil', 'a/b', 'a\\b', 'id\0bad', 'foo%2fbar']) {
      expect(() => assertSafeStaticRouteSegment(bad, 'person')).toThrow(/Unsafe person route segment/);
    }
  });

  it('pre-renders canonical-slug HTML shells and 1200x630 OG PNGs from YAML, wipes stale output, and excludes living people', async () => {
    const dir = await makeTempDir('kinloom-prerender-yaml-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'arthur.jpg'));
    await createSampleJpeg(path.join(distDir, 'media', 'springfield.jpg'));

    // Plant stale prerendered files that must be wiped before fresh output is written
    await mkdir(path.join(distDir, 'person', 'stale-living-person'), { recursive: true });
    await writeFile(
      path.join(distDir, 'person', 'stale-living-person', 'index.html'),
      '<html>stale</html>',
      'utf8'
    );
    await mkdir(path.join(distDir, 'og', 'person'), { recursive: true });
    await writeFile(path.join(distDir, 'og', 'person', 'stale-living-person.png'), 'stale', 'utf8');

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      baseUrl: '/kinloom/',
      canonicalOrigin: 'https://tiberriver256.github.io',
      referenceYear: 2026,
    });

    expect(result.source).toBe('yaml');
    expect(result.baseUrl).toBe('/kinloom/');
    expect(result.canonicalOrigin).toBe('https://tiberriver256.github.io');
    expect(result.personRoutesWritten).toBe(1);
    expect(result.placeRoutesWritten).toBe(1);
    expect(result.skippedLivingPeople).toBe(3);
    expect(result.htmlFilesWritten).toBe(7); // index, 404, tree, map, kinship, 1 person, 1 place
    expect(result.ogImagesWritten).toBe(6); // site, tree, map, kinship, 1 person, 1 place

    // Stale files were wiped, canonical slugs emitted, zero living people emitted
    const personHtmlDirs = await readdir(path.join(distDir, 'person'));
    expect(personHtmlDirs).toEqual(['arthur-alder-1850']);
    const personOgFiles = await readdir(path.join(distDir, 'og', 'person'));
    expect(personOgFiles).toEqual(['arthur-alder-1850.png']);
    expect(await exists(path.join(distDir, 'person', 'stale-living-person', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'og', 'person', 'stale-living-person.png'))).toBe(false);

    // Check person HTML tags and preserved inline style / preload script
    const arthurHtml = await readFile(
      path.join(distDir, 'person', 'arthur-alder-1850', 'index.html'),
      'utf8'
    );
    expect(arthurHtml).toContain('<title>Arthur Alder (1850–1922) | Alder Family Archive</title>');
    expect(arthurHtml).toContain(
      'property="og:url" content="https://tiberriver256.github.io/kinloom/person/arthur-alder-1850"'
    );
    expect(arthurHtml).toContain(
      'property="og:image" content="https://tiberriver256.github.io/kinloom/og/person/arthur-alder-1850.png"'
    );
    expect(arthurHtml).toContain('<style>body{margin:0;background:#F5EFE2}</style>');
    expect(arthurHtml).toContain('<meta name="kinloom-route-preload" content="e30=">');
    expect(arthurHtml).not.toContain('Sidney Jones');
    expect(arthurHtml).not.toContain('Alex Garcia');
    expect(arthurHtml).not.toContain('Zhang Wei');

    // Check 404.html, tree, map, kinship, and canonical-slug place HTML files
    for (const relPath of [
      'index.html',
      '404.html',
      'tree/index.html',
      'map/index.html',
      'kinship/index.html',
      'place/springfield-il/index.html',
    ]) {
      const html = await readFile(path.join(distDir, relPath), 'utf8');
      expect(html).toContain('property="og:image" content="https://tiberriver256.github.io/kinloom/og/');
      expect(html).not.toContain('//og/');
    }

    // Check PNG dimensions and byte budget (< 300 KB)
    for (const relPng of [
      'og/site.png',
      'og/tree.png',
      'og/map.png',
      'og/kinship.png',
      'og/person/arthur-alder-1850.png',
      'og/place/springfield-il.png',
    ]) {
      const buf = await readFile(path.join(distDir, relPng));
      expect(buf.byteLength).toBeLessThanOrEqual(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);
      const meta = await sharp(buf).metadata();
      expect(meta.width).toBe(KINLOOM_OG_DIMENSIONS.width);
      expect(meta.height).toBe(KINLOOM_OG_DIMENSIONS.height);
      expect(meta.format).toBe('png');
    }
  });

  it('loads compiled dist/data/archive.json automatically and still excludes living people fail-closed', async () => {
    const dir = await makeTempDir('kinloom-prerender-bundle-');
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');
    const siteConfig = parseKinloomConfigYaml(SAMPLE_CONFIG_YAML);

    const compiled = compileArchive({
      people: [
        {
          id: 'p_arthur_alder_1850',
          slug: 'arthur-alder-1850',
          full_name: 'Arthur Alder',
          given_name: 'Arthur',
          surname: 'Alder',
          birth_edtf: '1850-03-14',
          death_edtf: '1922-11-02',
          is_living: false,
          portrait_url: null,
          sex: 'M',
          lineage_group: 'ancestor',
          alt_names: [],
        },
        {
          id: 'p_sidney_jones_living',
          slug: 'sidney-jones-living',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1990-01-01',
          death_edtf: '',
          is_living: true,
          portrait_url: null,
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      referenceYear: 2026,
    });

    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await writeFile(path.join(distDir, 'data', 'archive.json'), JSON.stringify(compiled.bundle), 'utf8');

    const result = await runPrerenderStaticCommand({ cwd: dir });
    expect(result.source).toBe('bundle');
    expect(result.canonicalOrigin).toBe('https://archive.example.com');
    expect(result.baseUrl).toBe('/alder/');
    expect(result.personRoutesWritten).toBe(1);
    expect(result.skippedLivingPeople).toBe(1);
    expect(await exists(path.join(distDir, 'person', 'arthur-alder-1850', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'person', 'sidney-jones-living', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'og', 'person', 'sidney-jones-living.png'))).toBe(false);
  });

  it('automatically falls back to vignette-free OG PNG under 300 KB when vignette PNG exceeds budget', async () => {
    const dir = await makeTempDir('kinloom-prerender-fallback-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'arthur.jpg'));

    const smallPng = Buffer.alloc(12_000, 1);
    const oversizedPng = Buffer.alloc(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 4096, 2);

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      rasterizeSvg: async (svg) => (svg.includes('kl-vignette-clip') ? oversizedPng : smallPng),
    });

    expect(result.vignetteFallbacks).toBe(1);
    const arthurPng = await readFile(path.join(distDir, 'og', 'person', 'arthur-alder-1850.png'));
    expect(arthurPng.byteLength).toBe(smallPng.byteLength);
    expect(arthurPng.byteLength).toBeLessThanOrEqual(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);
  });

  it('dispatches via runCli for text output, --json output, --help, and surfaces validation errors', async () => {
    const dir = await makeTempDir('kinloom-prerender-cli-');
    await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const helpOut: string[] = [];
    expect(
      await runCli(['prerender-static', '--help'], {
        cwd: dir,
        io: { stdout: (m) => helpOut.push(m), stderr: () => {} },
      })
    ).toBe(0);
    expect(helpOut.join('\n')).toContain('--canonical-origin');

    const textOut: string[] = [];
    expect(
      await runCli(['prerender-static', '--dist', 'dist', '--base-url', '/'], {
        cwd: dir,
        io: { stdout: (m) => textOut.push(m), stderr: () => {} },
      })
    ).toBe(0);
    expect(textOut.join('\n')).toContain('Pre-rendered 7 HTML files and 6 OG PNG cards');

    const jsonOut: string[] = [];
    expect(
      await runCli(['prerender-static', '--dist', 'dist', '--base-url', '/kinloom/', '--json'], {
        cwd: dir,
        io: { stdout: (m) => jsonOut.push(m), stderr: () => {} },
      })
    ).toBe(0);
    const parsed = JSON.parse(jsonOut.join('\n')) as { baseUrl: string; htmlFilesWritten: number };
    expect(parsed.baseUrl).toBe('/kinloom/');
    expect(parsed.htmlFilesWritten).toBe(7);

    // Validation error cases
    await expect(runPrerenderStaticCommand({ cwd: dir, distDir: 'missing-dist' })).rejects.toThrow(
      /Missing built SPA entry/
    );

    await expect(
      runPrerenderStaticCommand({ cwd: dir, distDir: 'dist', canonicalOrigin: 'not-a-url' })
    ).rejects.toThrow(/Invalid --canonical-origin/);

    await expect(
      runPrerenderStaticCommand({ cwd: dir, distDir: 'dist', canonicalOrigin: 'ftp://example.com' })
    ).rejects.toThrow(/Invalid --canonical-origin/);

    await expect(
      runPrerenderStaticCommand({ cwd: dir, distDir: 'dist', configPath: 'missing.yaml' })
    ).rejects.toThrow(/Config file not found/);

    const badConfigPath = path.join(dir, 'bad.yaml');
    await writeFile(badConfigPath, 'site: [broken', 'utf8');
    await expect(
      runPrerenderStaticCommand({ cwd: dir, distDir: 'dist', configPath: badConfigPath })
    ).rejects.toThrow(/Invalid kinloom.config.yaml/);

    const emptyDir = await makeTempDir('kinloom-prerender-empty-');
    await mkdir(path.join(emptyDir, 'dist'), { recursive: true });
    await writeFile(path.join(emptyDir, 'dist', 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await expect(runPrerenderStaticCommand({ cwd: emptyDir })).rejects.toThrow(
      /Could not locate kinloom.config.yaml/
    );

    await writeFile(path.join(emptyDir, 'kinloom.config.yaml'), SAMPLE_CONFIG_YAML, 'utf8');
    await expect(runPrerenderStaticCommand({ cwd: emptyDir })).rejects.toThrow(/No compiled bundle/);

    await mkdir(path.join(emptyDir, 'dist', 'data'), { recursive: true });
    await writeFile(path.join(emptyDir, 'dist', 'data', 'archive.json'), '{bad-json', 'utf8');
    await expect(runPrerenderStaticCommand({ cwd: emptyDir })).rejects.toThrow(
      /Failed to parse compiled bundle/
    );
  });

  it('handles env var defaults, data-dir config auto-detection, mediaDir vignettes, corrupt images, and place vignette fallbacks', async () => {
    const dir = await makeTempDir('kinloom-prerender-branches-');
    const dataDir = path.join(dir, 'custom-data');
    const mediaDir = path.join(dir, 'custom-media');
    const distDir = path.join(dir, 'dist');
    await mkdir(dataDir, { recursive: true });
    await mkdir(path.join(mediaDir, 'media'), { recursive: true });
    await mkdir(distDir, { recursive: true });

    await writeFile(
      path.join(dataDir, 'kinloom.config.yaml'),
      `site:
  title: Minimal Archive
  familyName: Alder
  gedcomSourceName: ALDER_MIN
`,
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_corrupt_portrait',
          slug: 'corrupt-portrait',
          full_name: 'Arthur Alder',
          given_name: 'Arthur',
          surname: 'Alder',
          birth_edtf: '1850',
          death_edtf: '1920',
          is_living: false,
          portrait_url: '/media/corrupt.jpg',
          sex: 'M',
          lineage_group: 'ancestor',
          alt_names: [],
        },
        {
          id: 'p_external_portrait',
          slug: 'external-portrait',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          birth_edtf: '1855',
          death_edtf: '1930',
          is_living: false,
          portrait_url: 'https://example.com/clara.jpg',
          sex: 'F',
          lineage_group: 'ancestor',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'places.yaml'),
      serializePlacesYaml([
        {
          id: 'pl_with_photo',
          slug: 'with-photo',
          name: 'Hingham',
          full_name: 'Hingham, Norfolk',
          place_type: 'town',
          parent_id: null,
          lat: 52.58,
          lng: 0.98,
          photo_url: '/media/hingham.jpg',
        },
        {
          id: 'pl_no_photo',
          slug: 'no-photo',
          name: 'Norfolk',
          full_name: 'Norfolk, England',
          place_type: 'county',
          parent_id: null,
          lat: 52.63,
          lng: 1.29,
          photo_url: '../escape.jpg',
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    await writeFile(path.join(mediaDir, 'media', 'corrupt.jpg'), 'not-a-jpeg', 'utf8');
    await createSampleJpeg(path.join(mediaDir, 'media', 'hingham.jpg'));

    const prevBase = process.env['VITE_BASE_PATH'];
    const prevOrigin = process.env['VITE_CANONICAL_ORIGIN'];
    process.env['VITE_BASE_PATH'] = '/subpath/';
    process.env['VITE_CANONICAL_ORIGIN'] = 'https://pages.example.com';

    try {
      const smallPng = Buffer.alloc(10_000, 1);
      const oversizedPng = Buffer.alloc(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 1024, 2);
      const res = await runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir: 'custom-data',
        mediaDir: 'custom-media',
        concurrency: 2,
        rasterizeSvg: async (svg) => (svg.includes('kl-vignette-clip') ? oversizedPng : smallPng),
      });
      expect(res.baseUrl).toBe('/subpath/');
      expect(res.canonicalOrigin).toBe('https://pages.example.com');
      expect(res.personRoutesWritten).toBe(2);
      expect(res.placeRoutesWritten).toBe(2);
      expect(res.vignetteFallbacks).toBe(1);

      process.env['VITE_BASE_PATH'] = '';
      process.env['VITE_CANONICAL_ORIGIN'] = 'not-a-valid-origin';
      const fallbackRes = await runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir: 'custom-data',
        rasterizeSvg: async () => smallPng,
      });
      expect(fallbackRes.baseUrl).toBe('/');
      expect(fallbackRes.canonicalOrigin).toBeNull();
    } finally {
      if (prevBase === undefined) {
        delete process.env['VITE_BASE_PATH'];
      } else {
        process.env['VITE_BASE_PATH'] = prevBase;
      }
      if (prevOrigin === undefined) {
        delete process.env['VITE_CANONICAL_ORIGIN'];
      } else {
        process.env['VITE_CANONICAL_ORIGIN'] = prevOrigin;
      }
    }
  });

  it('resolves linked portrait media with candidate failover and omits default Kinloom credit on prerendered OG cards', async () => {
    const dir = await makeTempDir('kinloom-prerender-media-failover-');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_clara_media',
          slug: 'clara-media',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          birth_edtf: '1852',
          death_edtf: '1928',
          is_living: false,
          thumb_url: '/media/missing-thumb.jpg',
          portrait_url: null,
          sex: 'F',
          lineage_group: 'ancestor',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(
      path.join(dataDir, 'media.yaml'),
      serializeMediaYaml([
        {
          id: 'med_clara_portrait',
          kind: 'portrait',
          person_id: 'p_clara_media',
          file: '/media/clara-linked.jpg',
          caption: 'Clara Alder portrait',
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'clara-linked.jpg'));

    const capturedSvgs: string[] = [];
    const smallPng = Buffer.alloc(12_000, 1);
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      rasterizeSvg: async (svg) => {
        capturedSvgs.push(svg);
        return smallPng;
      },
    });

    expect(result.personRoutesWritten).toBe(1);
    expect(result.vignetteFallbacks).toBe(0);
    const claraSvg = capturedSvgs.find((s) => s.includes('Clara Alder')) ?? '';
    expect(claraSvg).toContain('data:image/jpeg;base64,');
    expect(claraSvg).toContain('preserveAspectRatio="xMidYMin slice"');
    for (const svg of capturedSvgs) {
      expect(svg).not.toMatch(/built with kinloom/i);
    }
  });
});
