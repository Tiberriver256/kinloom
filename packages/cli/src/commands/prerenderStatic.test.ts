import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ArchiveBundleSchema,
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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../cli/runCli.js';
import {
  assertPathWithinDir,
  assertSafeStaticRouteSegment,
  buildStaticCanonicalUrl,
  defaultRasterizeSvgToPng,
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
    expect(assertSafeStaticRouteSegment('harbor-crossing', 'story')).toBe('harbor-crossing');
    for (const bad of ['', '.', '..', '../evil', 'a/b', 'a\\b', 'id\0bad', 'foo%2fbar']) {
      expect(() => assertSafeStaticRouteSegment(bad, 'person')).toThrow(/Unsafe person route segment/);
      expect(() => assertSafeStaticRouteSegment(bad, 'story')).toThrow(/Unsafe story route segment/);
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
    expect(result.secondaryRoutesWritten).toBe(7); // tree, map, kinship, places, time, evidence, stories
    expect(result.storyRoutesWritten).toBe(0);
    expect(result.personRoutesWritten).toBe(1);
    expect(result.placeRoutesWritten).toBe(1);
    expect(result.skippedLivingPeople).toBe(3);
    expect(result.sitemapWritten).toBe(true);
    expect(result.robotsWritten).toBe(true);
    expect(result.htmlFilesWritten).toBe(11); // index, 404, 7 secondary routes, 1 person, 1 place
    expect(result.ogImagesWritten).toBe(10); // site, 7 secondary routes, 1 person, 1 place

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

    // Check 404.html, secondary routes, and canonical-slug place HTML files
    for (const relPath of [
      'index.html',
      '404.html',
      'tree/index.html',
      'map/index.html',
      'kinship/index.html',
      'places/index.html',
      'time/index.html',
      'evidence/index.html',
      'stories/index.html',
      'place/springfield-il/index.html',
    ]) {
      const html = await readFile(path.join(distDir, relPath), 'utf8');
      expect(html).toContain('property="og:image" content="https://tiberriver256.github.io/kinloom/og/');
      expect(html).toContain('<script type="application/ld+json">');
      expect(html).not.toContain('//og/');
    }

    // Check PNG dimensions and byte budget (< 300 KB)
    for (const relPng of [
      'og/site.png',
      'og/tree.png',
      'og/map.png',
      'og/kinship.png',
      'og/places.png',
      'og/time.png',
      'og/evidence.png',
      'og/stories.png',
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
    expect(textOut.join('\n')).toContain('Pre-rendered 11 HTML files and 10 OG PNG cards');

    const jsonOut: string[] = [];
    expect(
      await runCli(['prerender-static', '--dist', 'dist', '--base-url', '/kinloom/', '--json'], {
        cwd: dir,
        io: { stdout: (m) => jsonOut.push(m), stderr: () => {} },
      })
    ).toBe(0);
    const parsed = JSON.parse(jsonOut.join('\n')) as {
      baseUrl: string;
      htmlFilesWritten: number;
      secondaryRoutesWritten: number;
      storyRoutesWritten: number;
      sitemapWritten: boolean;
      robotsWritten: boolean;
    };
    expect(parsed.baseUrl).toBe('/kinloom/');
    expect(parsed.htmlFilesWritten).toBe(11);
    expect(parsed.secondaryRoutesWritten).toBe(7);
    expect(parsed.storyRoutesWritten).toBe(0);
    expect(parsed.sitemapWritten).toBe(true);
    expect(parsed.robotsWritten).toBe(true);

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

  it('renders all static place type badges, birth-event place context lines, and skips living-linked portrait media', async () => {
    const dir = await makeTempDir('kinloom-prerender-place-badges-');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_hannah',
          slug: 'hannah-alder',
          full_name: 'Hannah Alder',
          given_name: 'Hannah',
          surname: 'Alder',
          birth_edtf: '1855',
          death_edtf: '1930',
          is_living: false,
          thumb_url: 'https://cdn.example.com/external-ignored.jpg',
          portrait_url: '../outside-ignored.jpg',
          sex: 'F',
          lineage_group: 'ancestor',
          alt_names: [],
        },
        {
          id: 'p_living_shared',
          slug: 'living-shared',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          birth_edtf: '1992',
          death_edtf: '',
          is_living: true,
          portrait_url: null,
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'places.yaml'),
      serializePlacesYaml([
        {
          id: 'pl_country',
          slug: 'united-states',
          name: 'United States',
          full_name: 'United States',
          place_type: 'country',
          parent_id: null,
          lat: 39.8283,
          lng: -98.5795,
          summary: 'National records archive',
        },
        {
          id: 'pl_state',
          slug: 'illinois',
          name: 'Illinois',
          full_name: 'Illinois, USA',
          place_type: 'state',
          parent_id: 'pl_country',
          lat: 40.6331,
          lng: -89.3985,
          summary: 'Prairie state records',
        },
        {
          id: 'pl_county',
          slug: 'sangamon-county',
          name: 'Sangamon County',
          full_name: 'Sangamon County, Illinois',
          place_type: 'county',
          parent_id: 'pl_state',
          lat: 39.7576,
          lng: -89.6584,
          summary: 'County courthouse ledgers',
        },
        {
          id: 'pl_town',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Illinois',
          place_type: 'town',
          parent_id: 'pl_county',
          lat: 39.7817,
          lng: -89.6501,
          summary: 'Town settlement records',
        },
        {
          id: 'pl_homestead',
          slug: 'alder-homestead',
          name: 'Alder Homestead',
          full_name: 'Alder Homestead, Sangamon County',
          place_type: 'homestead',
          parent_id: 'pl_county',
          lat: 39.76,
          lng: -89.65,
          summary: 'Original family farmstead',
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'events.yaml'),
      serializeEventsYaml([
        {
          id: 'ev_no_place',
          title: 'Undated family note',
          category: 'other',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1860',
          place_id: null,
          summary: '',
          sources: [],
          participants: [{ person_id: 'p_hannah', role: 'subject' }],
        },
        {
          id: 'ev_birth_private_place',
          title: 'Birth of Alex Garcia',
          category: 'birth',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1992',
          place_id: 'pl_living_only',
          summary: '',
          sources: [],
          participants: [{ person_id: 'p_living_shared', role: 'subject' }],
        },
        {
          id: 'ev_birth_hannah',
          title: 'Birth of Hannah Alder',
          category: 'birth',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1855',
          place_id: 'pl_homestead',
          summary: '',
          sources: [],
          participants: [{ person_id: 'p_hannah', role: 'subject' }],
        },
        {
          id: 'ev_other_places',
          title: 'Residence census',
          category: 'census',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '1880',
          place_id: 'pl_country',
          summary: '',
          sources: [],
          participants: [{ person_id: 'p_hannah', role: 'subject' }],
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(
      path.join(dataDir, 'media.yaml'),
      serializeMediaYaml([
        {
          id: 'med_doc_skip',
          kind: 'document_scan',
          person_id: 'p_hannah',
          file: '/media/doc.jpg',
          caption: 'Non-portrait document',
        },
        {
          id: 'med_living_group',
          kind: 'portrait',
          person_ids: ['p_hannah', 'p_living_shared'],
          thumb_file: '/media/living-group-thumb.jpg',
          file: '/media/living-group.jpg',
          caption: 'Group portrait containing living person',
        },
        {
          id: 'med_hannah_thumb',
          kind: 'portrait',
          person_id: 'p_hannah',
          thumb_file: '/media/hannah-thumb.jpg',
          file: '/media/hannah-full.jpg',
          caption: 'Hannah solo portrait',
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'hannah-thumb.jpg'));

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
    expect(result.placeRoutesWritten).toBe(5);
    const hannahSvg = capturedSvgs.find((s) => s.includes('Hannah Alder')) ?? '';
    expect(hannahSvg).toContain('ALDER HOMESTEAD, SANGAMON COUNTY');
    expect(hannahSvg).toContain('data:image/jpeg;base64,');
    expect(capturedSvgs.some((s) => s.includes('>COUNTRY</text>'))).toBe(true);
    expect(capturedSvgs.some((s) => s.includes('>STATE</text>'))).toBe(true);
    expect(capturedSvgs.some((s) => s.includes('>COUNTY</text>'))).toBe(true);
    expect(capturedSvgs.some((s) => s.includes('>TOWN &amp; SETTLEMENT</text>'))).toBe(true);
    expect(capturedSvgs.some((s) => s.includes('>HOMESTEAD</text>'))).toBe(true);
  });

  it('memoizes repeated vignette loads per canonical file path and crop position across concurrent jobs', async () => {
    const dir = await makeTempDir('kinloom-prerender-vignette-cache-');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');

    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_shared_1',
          slug: 'shared-1',
          full_name: 'Arthur Alder',
          given_name: 'Arthur',
          surname: 'Alder',
          birth_edtf: '1850',
          death_edtf: '1920',
          is_living: false,
          portrait_url: '/media/shared.jpg',
          sex: 'M',
          lineage_group: 'ancestor',
          alt_names: [],
        },
        {
          id: 'p_shared_2',
          slug: 'shared-2',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          birth_edtf: '1852',
          death_edtf: '1924',
          is_living: false,
          portrait_url: 'media/shared.jpg',
          sex: 'F',
          lineage_group: 'ancestor',
          alt_names: [],
        },
        {
          id: 'p_shared_3',
          slug: 'shared-3',
          full_name: 'Henry Alder',
          given_name: 'Henry',
          surname: 'Alder',
          birth_edtf: '1854',
          death_edtf: '1928',
          is_living: false,
          portrait_url: '/media/shared.jpg',
          sex: 'M',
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
          id: 'pl_shared_1',
          slug: 'place-shared-1',
          name: 'Springfield',
          full_name: 'Springfield, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.78,
          lng: -89.65,
          photo_url: '/media/shared.jpg',
        },
        {
          id: 'pl_shared_2',
          slug: 'place-shared-2',
          name: 'New Salem',
          full_name: 'New Salem, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.98,
          lng: -89.84,
          photo_url: 'media/shared.jpg',
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'shared.jpg'));

    const jpegSpy = vi.spyOn(sharp.prototype, 'jpeg');
    try {
      const capturedSvgs: string[] = [];
      const smallPng = Buffer.alloc(12_000, 1);
      const result = await runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir,
        configPath,
        concurrency: 6,
        rasterizeSvg: async (svg) => {
          capturedSvgs.push(svg);
          return smallPng;
        },
      });

      expect(result.personRoutesWritten).toBe(3);
      expect(result.placeRoutesWritten).toBe(2);
      // 3 people share ('.../media/shared.jpg', 'north') -> 1 encode
      // 2 places share ('.../media/shared.jpg', 'attention') -> 1 encode
      expect(jpegSpy).toHaveBeenCalledTimes(2);
      const svgsWithVignette = capturedSvgs.filter((s) => s.includes('data:image/jpeg;base64,'));
      expect(svgsWithVignette).toHaveLength(5);
    } finally {
      jpegSpy.mockRestore();
    }
  });

  it('uses tryValidateArchiveBundle fast path for canonical bundles and falls back to ArchiveBundleSchema.parse for non-canonical bundles', async () => {
    const dir = await makeTempDir('kinloom-prerender-fast-validate-');
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');
    const siteConfig = parseKinloomConfigYaml(SAMPLE_CONFIG_YAML);

    const compiled = compileArchive({
      people: [
        {
          id: 'p_arthur_fast',
          slug: 'arthur-fast',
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

    const smallPng = Buffer.alloc(12_000, 1);
    const parseSpy = vi.spyOn(ArchiveBundleSchema, 'parse');
    try {
      const canonicalResult = await runPrerenderStaticCommand({
        cwd: dir,
        rasterizeSvg: async () => smallPng,
      });
      expect(canonicalResult.source).toBe('bundle');
      expect(canonicalResult.personRoutesWritten).toBe(1);
      expect(parseSpy).not.toHaveBeenCalled();

      // Non-canonical bundle (omitted defaulted `alt_names` triggers fast-validator null -> Zod fallback)
      const [firstPerson, ...restPeople] = compiled.bundle.people;
      if (!firstPerson) {
        throw new Error('Expected compiled bundle to include at least one person');
      }
      const { alt_names: _omittedAltNames, ...personWithoutDefaultedAltNames } = firstPerson;
      const nonCanonical = {
        ...compiled.bundle,
        people: [personWithoutDefaultedAltNames, ...restPeople],
      };
      await writeFile(path.join(distDir, 'data', 'archive.json'), JSON.stringify(nonCanonical), 'utf8');
      const fallbackResult = await runPrerenderStaticCommand({
        cwd: dir,
        rasterizeSvg: async () => smallPng,
      });
      expect(fallbackResult.source).toBe('bundle');
      expect(fallbackResult.personRoutesWritten).toBe(1);
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('rasterizes native 1200x630 SVGs without resizing and resizes SVGs when non-native dimensions are requested', async () => {
    const nativeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630"><rect width="1200" height="630" fill="#F5EFE2"/></svg>`;
    const resizeSpy = vi.spyOn(sharp.prototype, 'resize');
    try {
      const nativeBuf = await defaultRasterizeSvgToPng(
        nativeSvg,
        KINLOOM_OG_DIMENSIONS.width,
        KINLOOM_OG_DIMENSIONS.height
      );
      expect(resizeSpy).not.toHaveBeenCalled();
      expect(nativeBuf.byteLength).toBeLessThanOrEqual(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);
      const nativeMeta = await sharp(nativeBuf).metadata();
      expect(nativeMeta.width).toBe(1200);
      expect(nativeMeta.height).toBe(630);
      expect(nativeMeta.format).toBe('png');

      // Non-native requested dimensions trigger resize
      const resizedBuf = await defaultRasterizeSvgToPng(nativeSvg, 600, 315);
      expect(resizeSpy).toHaveBeenCalledTimes(1);
      const resizedMeta = await sharp(resizedBuf).metadata();
      expect(resizedMeta.width).toBe(600);
      expect(resizedMeta.height).toBe(315);

      // Leading comment spoofing native dimensions must NOT skip resize
      const commentSpoofSvg = `<!-- <svg width="1200" height="630"> --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 315" width="600" height="315"><rect width="600" height="315" fill="#F5EFE2"/></svg>`;
      const spoofBuf = await defaultRasterizeSvgToPng(
        commentSpoofSvg,
        KINLOOM_OG_DIMENSIONS.width,
        KINLOOM_OG_DIMENSIONS.height
      );
      expect(resizeSpy).toHaveBeenCalledTimes(2);
      const spoofMeta = await sharp(spoofBuf).metadata();
      expect(spoofMeta.width).toBe(1200);
      expect(spoofMeta.height).toBe(630);
    } finally {
      resizeSpy.mockRestore();
    }

    // Invalid SVGs reject cleanly without poisoning subsequent rasterization calls
    await expect(defaultRasterizeSvgToPng('not-an-svg', 1200, 630)).rejects.toThrow();
    await expect(defaultRasterizeSvgToPng('<svg width="1200" height="630"', 1200, 630)).rejects.toThrow();
    const recoveredBuf = await defaultRasterizeSvgToPng(nativeSvg, 1200, 630);
    const recoveredMeta = await sharp(recoveredBuf).metadata();
    expect(recoveredMeta.width).toBe(1200);
    expect(recoveredMeta.height).toBe(630);
  });

  it('preserves dollar-sign strings in prerendered HTML, enforces bounded concurrency, and drains cleanly on rasterizer failure', async () => {
    const dir = await makeTempDir('kinloom-prerender-hardening-');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');

    const deceasedPeople = Array.from({ length: 20 }, (_, i) => ({
      id: `p_cap_${i}`,
      slug: `cap-person-${i}`,
      full_name: i === 0 ? "Arthur $& $' $` $$ Alder" : `Ancestor ${i} Alder`,
      given_name: i === 0 ? 'Arthur' : `Ancestor ${i}`,
      surname: 'Alder',
      birth_edtf: '1850',
      death_edtf: '1920',
      is_living: false,
      portrait_url: null,
      sex: 'M' as const,
      lineage_group: 'ancestor' as const,
      alt_names: [],
    }));
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        ...deceasedPeople,
        {
          id: 'p_living_secret',
          slug: 'sidney-living-secret',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1992',
          death_edtf: '',
          is_living: true,
          portrait_url: null,
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const smallPng = Buffer.alloc(12_000, 1);

    // 1. Concurrency > MAX_CONCURRENCY (16) is clamped, and dollar-sign titles remain uncorrupted
    let active = 0;
    let peakActive = 0;
    const clampedResult = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      concurrency: 1000,
      rasterizeSvg: async () => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return smallPng;
      },
    });
    expect(clampedResult.personRoutesWritten).toBe(20);
    expect(clampedResult.skippedLivingPeople).toBe(1);
    expect(peakActive).toBeLessThanOrEqual(16);
    expect(await exists(path.join(distDir, 'person', 'sidney-living-secret', 'index.html'))).toBe(false);

    const dollarHtml = await readFile(path.join(distDir, 'person', 'cap-person-0', 'index.html'), 'utf8');
    expect(dollarHtml).toContain('Arthur $&amp; $&#39; $` $$ Alder');
    expect(dollarHtml).not.toContain('Sidney Jones');

    // 2. NaN concurrency falls back to default rather than skipping all jobs
    const nanResult = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      concurrency: Number.NaN,
      rasterizeSvg: async () => smallPng,
    });
    expect(nanResult.htmlFilesWritten).toBe(29);
    expect(nanResult.ogImagesWritten).toBe(28);

    // 3. Concurrency error stops scheduling new jobs and drains in-flight jobs before rejecting
    let startedAfterFailure = 0;
    let finishedAfterReject = 0;
    let rejected = false;
    let callCount = 0;
    await expect(
      runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir,
        configPath,
        concurrency: 3,
        rasterizeSvg: async () => {
          callCount += 1;
          const idx = callCount;
          if (idx === 1) {
            throw new Error('simulated rasterizer failure');
          }
          if (idx > 4) {
            startedAfterFailure += 1;
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
          if (rejected) {
            finishedAfterReject += 1;
          }
          return smallPng;
        },
      })
    ).rejects.toThrow('simulated rasterizer failure');
    rejected = true;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(startedAfterFailure).toBe(0);
    expect(finishedAfterReject).toBe(0);
  });

  it('emits route-appropriate Schema.org JSON-LD, subpath-aware sitemap.xml and robots.txt, and skips sitemap/robots without canonical origin', async () => {
    const extractJsonLd = (html: string): Record<string, unknown> => {
      const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      expect(match?.[1]).toBeTruthy();
      return JSON.parse(match?.[1] ?? '{}') as Record<string, unknown>;
    };

    const dir = await makeTempDir('kinloom-prerender-seo-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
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
          photo_url: null,
        },
        {
          id: 'pl_living_home',
          slug: 'living-only-home',
          name: 'Modern Residence',
          full_name: 'Modern Residence, Somewhere',
          place_type: 'homestead',
          parent_id: null,
          lat: 40.0,
          lng: -90.0,
          summary: 'Private residence.',
          photo_url: null,
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'events.yaml'),
      serializeEventsYaml([
        {
          id: 'ev_living_res',
          title: 'Residence of Sidney Jones',
          category: 'residence',
          scope: 'personal',
          event_kind: 'point_event',
          edtf_date: '2020',
          place_id: 'pl_living_home',
          participants: [{ person_id: 'p_sidney_jones_living', role: 'principal' }],
          summary: 'Modern residence',
          sources: [],
        },
      ]),
      'utf8'
    );

    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const smallPng = Buffer.alloc(4096, 1);
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      baseUrl: '/kinloom/',
      canonicalOrigin: 'https://tiberriver256.github.io',
      referenceYear: 2026,
      rasterizeSvg: async () => smallPng,
    });

    expect(result.sitemapWritten).toBe(true);
    expect(result.robotsWritten).toBe(true);
    expect(result.placeRoutesWritten).toBe(1);

    // WebSite JSON-LD on root, 404, and directory routes
    for (const [relPath, expectedUrl, expectedImage] of [
      [
        'index.html',
        'https://tiberriver256.github.io/kinloom/',
        'https://tiberriver256.github.io/kinloom/og/site.png',
      ],
      [
        '404.html',
        'https://tiberriver256.github.io/kinloom/',
        'https://tiberriver256.github.io/kinloom/og/site.png',
      ],
      [
        'places/index.html',
        'https://tiberriver256.github.io/kinloom/places',
        'https://tiberriver256.github.io/kinloom/og/places.png',
      ],
      [
        'time/index.html',
        'https://tiberriver256.github.io/kinloom/time',
        'https://tiberriver256.github.io/kinloom/og/time.png',
      ],
      [
        'evidence/index.html',
        'https://tiberriver256.github.io/kinloom/evidence',
        'https://tiberriver256.github.io/kinloom/og/evidence.png',
      ],
      [
        'stories/index.html',
        'https://tiberriver256.github.io/kinloom/stories',
        'https://tiberriver256.github.io/kinloom/og/stories.png',
      ],
    ] as const) {
      const html = await readFile(path.join(distDir, relPath), 'utf8');
      const jsonLd = extractJsonLd(html);
      expect(jsonLd['@context']).toBe('https://schema.org');
      expect(jsonLd['@type']).toBe('WebSite');
      expect(jsonLd['url']).toBe(expectedUrl);
      expect(jsonLd['image']).toBe(expectedImage);
    }

    // Person JSON-LD on deceased person route
    const personJsonLd = extractJsonLd(
      await readFile(path.join(distDir, 'person', 'arthur-alder-1850', 'index.html'), 'utf8')
    );
    expect(personJsonLd['@type']).toBe('Person');
    expect(personJsonLd['name']).toBe('Arthur Alder');
    expect(personJsonLd['birthDate']).toBe('1850-03-14');
    expect(personJsonLd['deathDate']).toBe('1922-11-02');
    expect(personJsonLd['url']).toBe('https://tiberriver256.github.io/kinloom/person/arthur-alder-1850');
    expect(personJsonLd['image']).toBe(
      'https://tiberriver256.github.io/kinloom/og/person/arthur-alder-1850.png'
    );

    // Place JSON-LD on public place route
    const placeJsonLd = extractJsonLd(
      await readFile(path.join(distDir, 'place', 'springfield-il', 'index.html'), 'utf8')
    );
    expect(placeJsonLd['@type']).toBe('Place');
    expect(placeJsonLd['name']).toBe('Springfield, Sangamon County, Illinois');
    expect(placeJsonLd['url']).toBe('https://tiberriver256.github.io/kinloom/place/springfield-il');
    expect(placeJsonLd['image']).toBe('https://tiberriver256.github.io/kinloom/og/place/springfield-il.png');

    // Sitemap & robots.txt with subpath-aware absolute URLs and living privacy redaction
    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/places</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/time</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/evidence</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/stories</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/person/arthur-alder-1850</loc>');
    expect(sitemap).toContain('<loc>https://tiberriver256.github.io/kinloom/place/springfield-il</loc>');
    expect(sitemap).not.toContain('sidney-jones-living');
    expect(sitemap).not.toContain('alex-garcia-recent');
    expect(sitemap).not.toContain('zhang-wei-undated');
    expect(sitemap).not.toContain('living-only-home');

    const robots = await readFile(path.join(distDir, 'robots.txt'), 'utf8');
    expect(robots).toBe(
      'User-agent: *\nAllow: /\nSitemap: https://tiberriver256.github.io/kinloom/sitemap.xml\n'
    );

    // Missing canonical origin skips sitemap.xml and robots.txt without failing
    const noOriginDir = await makeTempDir('kinloom-prerender-no-origin-');
    const noOriginData = path.join(noOriginDir, 'data');
    const noOriginDist = path.join(noOriginDir, 'dist');
    await mkdir(noOriginData, { recursive: true });
    await mkdir(noOriginDist, { recursive: true });
    await writeFile(
      path.join(noOriginDir, 'kinloom.config.yaml'),
      `site:\n  title: Minimal Archive\n  familyName: Alder\n  gedcomSourceName: ALDER_MIN\n`,
      'utf8'
    );
    await writeFile(path.join(noOriginData, 'people.yaml'), serializePeopleYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'places.yaml'), serializePlacesYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'events.yaml'), serializeEventsYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(noOriginData, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');
    await writeFile(path.join(noOriginDist, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const prevEnvOrigin = process.env['VITE_CANONICAL_ORIGIN'];
    delete process.env['VITE_CANONICAL_ORIGIN'];
    try {
      const noOriginRes = await runPrerenderStaticCommand({
        cwd: noOriginDir,
        distDir: 'dist',
        dataDir: noOriginData,
        rasterizeSvg: async () => smallPng,
      });
      expect(noOriginRes.canonicalOrigin).toBeNull();
      expect(noOriginRes.sitemapWritten).toBe(false);
      expect(noOriginRes.robotsWritten).toBe(false);
      expect(await exists(path.join(noOriginDist, 'sitemap.xml'))).toBe(false);
      expect(await exists(path.join(noOriginDist, 'robots.txt'))).toBe(false);
    } finally {
      if (prevEnvOrigin !== undefined) {
        process.env['VITE_CANONICAL_ORIGIN'] = prevEnvOrigin;
      }
    }
  });

  it('prerenders conditional /books while preserving dist/books/manifest.json and other book assets', async () => {
    const smallPng = Buffer.alloc(4096, 1);

    // 1. Triggered by dist/books/manifest.json (and preserves manifest.json + PDF across reruns)
    const dir = await makeTempDir('kinloom-prerender-books-manifest-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'books'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await writeFile(path.join(distDir, 'books', 'manifest.json'), '{"editions":[]}', 'utf8');
    await writeFile(path.join(distDir, 'books', 'alder-book.pdf'), 'pdf-bytes', 'utf8');
    await writeFile(path.join(distDir, 'books', 'index.html'), '<html>stale book</html>', 'utf8');

    const res = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      rasterizeSvg: async () => smallPng,
    });
    expect(res.secondaryRoutesWritten).toBe(8);
    expect(await exists(path.join(distDir, 'books', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'og', 'books.png'))).toBe(true);
    expect(await readFile(path.join(distDir, 'books', 'manifest.json'), 'utf8')).toBe('{"editions":[]}');
    expect(await readFile(path.join(distDir, 'books', 'alder-book.pdf'), 'utf8')).toBe('pdf-bytes');
    const booksHtml = await readFile(path.join(distDir, 'books', 'index.html'), 'utf8');
    expect(booksHtml).toContain('<title>Family Book | Alder Family Archive</title>');
    expect(booksHtml).toContain('/og/books.png');
    expect(await readFile(path.join(distDir, 'sitemap.xml'), 'utf8')).toContain('/alder/books</loc>');

    // 2. Triggered by kinloom-book-publishing plugin in config
    const pluginDir = await makeTempDir('kinloom-prerender-books-plugin-');
    await writeSampleYamlFixture(pluginDir);
    await writeFile(
      path.join(pluginDir, 'kinloom.config.yaml'),
      `${SAMPLE_CONFIG_YAML}plugins:\n  - kinloom-book-publishing\n`,
      'utf8'
    );
    const pluginDist = path.join(pluginDir, 'dist');
    await mkdir(pluginDist, { recursive: true });
    await writeFile(path.join(pluginDist, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const pluginRes = await runPrerenderStaticCommand({
      cwd: pluginDir,
      distDir: 'dist',
      rasterizeSvg: async () => smallPng,
    });
    expect(pluginRes.secondaryRoutesWritten).toBe(8);
    expect(await exists(path.join(pluginDist, 'books', 'index.html'))).toBe(true);
    expect(await exists(path.join(pluginDist, 'og', 'books.png'))).toBe(true);
  });

  it('discovers compiled stories, prerenders public /stories/:slug shells and cards, preserves *.story.json assets, and redacts living-linked stories', async () => {
    const dir = await makeTempDir('kinloom-prerender-stories-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'story_living_narrative',
          slug: 'living-narrative-story',
          title: 'Modern Gathering',
          body_md: 'A family gathering.',
          person_ids: ['p_arthur_alder_1850', 'p_sidney_jones_living'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      ]),
      'utf8'
    );

    const distDir = path.join(dir, 'dist');
    const distStoriesDir = path.join(distDir, 'stories');
    const publicStoriesDir = path.join(dir, 'public', 'stories');
    await mkdir(distStoriesDir, { recursive: true });
    await mkdir(publicStoriesDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    // Stale story HTML shell that should be cleaned up without deleting *.story.json files
    await mkdir(path.join(distStoriesDir, 'stale-removed-story'), { recursive: true });
    await writeFile(
      path.join(distStoriesDir, 'stale-removed-story', 'index.html'),
      '<html>stale story</html>',
      'utf8'
    );
    // Non-empty story asset subdirectory must be preserved when cleaning HTML
    await mkdir(path.join(distStoriesDir, 'assets'), { recursive: true });
    await writeFile(path.join(distStoriesDir, 'assets', 'keep.txt'), 'preserve-me', 'utf8');

    const makeStory = (overrides: {
      id: string;
      slug: string;
      personId: string;
      title: string;
      summary: string;
    }) => ({
      schemaVersion: 1,
      format: 'scroll',
      ...overrides,
      citations: [],
      beats: [
        {
          id: 'b1',
          key: 'opening',
          title: 'Opening',
          body: 'Archival text.',
          caption: 'Caption.',
          citationIds: [],
        },
      ],
    });

    // 1. Public deceased story in dist/stories/ (mentions living name in summary -> summary scrubbed)
    const publicStoryJson = JSON.stringify(
      makeStory({
        id: 'story_harbor',
        slug: 'harbor-crossing',
        personId: 'p_arthur_alder_1850',
        title: 'The Harbor Crossing of 1882',
        summary: 'Arthur Alder crossed the harbor; preserved by Sidney Jones.',
      })
    );
    await writeFile(path.join(distStoriesDir, 'harbor-crossing.story.json'), publicStoryJson, 'utf8');
    // Duplicate slug in public/stories/ should be ignored in favor of dist/stories/
    await writeFile(path.join(publicStoriesDir, 'harbor-crossing.story.json'), publicStoryJson, 'utf8');

    // 2. Public deceased story discovered from public/stories/ (references person by slug)
    await writeFile(
      path.join(publicStoriesDir, 'mill-ledger.story.json'),
      JSON.stringify(
        makeStory({
          id: 'story_mill',
          slug: 'mill-ledger',
          personId: 'arthur-alder-1850',
          title: 'The Mill Ledger',
          summary: 'Original account books from 1891.',
        })
      ),
      'utf8'
    );

    // 3. Living subject person story -> MUST be excluded
    await writeFile(
      path.join(distStoriesDir, 'sidney-story.story.json'),
      JSON.stringify(
        makeStory({
          id: 'story_sidney',
          slug: 'sidney-story',
          personId: 'p_sidney_jones_living',
          title: 'Modern Story',
          summary: 'Should never prerender.',
        })
      ),
      'utf8'
    );

    // 4. Story linked to a living-person narrative -> MUST be excluded
    await writeFile(
      path.join(distStoriesDir, 'living-narrative-story.story.json'),
      JSON.stringify(
        makeStory({
          id: 'story_living_narrative',
          slug: 'living-narrative-story',
          personId: 'p_arthur_alder_1850',
          title: 'Family Gathering',
          summary: 'Linked to living person in narratives.yaml.',
        })
      ),
      'utf8'
    );

    // 5. Story with living person's name in title -> MUST be excluded
    await writeFile(
      path.join(distStoriesDir, 'living-name-title.story.json'),
      JSON.stringify(
        makeStory({
          id: 'story_living_title',
          slug: 'living-name-title',
          personId: 'p_arthur_alder_1850',
          title: 'Notes from Sidney Jones',
          summary: 'Mentions living person in title.',
        })
      ),
      'utf8'
    );

    // 6. Malformed JSON and invalid-schema story files -> ignored safely
    await writeFile(path.join(distStoriesDir, 'corrupt.story.json'), '{not-valid-json', 'utf8');
    await writeFile(
      path.join(distStoriesDir, 'invalid-schema.story.json'),
      JSON.stringify({ format: 'unknown', slug: 'invalid-schema' }),
      'utf8'
    );

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
    });

    expect(result.storyRoutesWritten).toBe(2);

    // Asset preservation: *.story.json and non-empty asset subdirs intact, stale HTML cleaned
    expect(await readFile(path.join(distStoriesDir, 'harbor-crossing.story.json'), 'utf8')).toBe(
      publicStoryJson
    );
    expect(await readFile(path.join(distStoriesDir, 'assets', 'keep.txt'), 'utf8')).toBe('preserve-me');
    expect(await exists(path.join(distStoriesDir, 'stale-removed-story', 'index.html'))).toBe(false);

    // Public story routes generated with OG tags, JSON-LD, and 1200x630 PNGs
    for (const slug of ['harbor-crossing', 'mill-ledger']) {
      const html = await readFile(path.join(distStoriesDir, slug, 'index.html'), 'utf8');
      expect(html).toContain(`property="og:url" content="https://archive.example.com/alder/stories/${slug}"`);
      expect(html).toContain(
        `property="og:image" content="https://archive.example.com/alder/og/story/${slug}.png"`
      );
      expect(html).toContain('<script type="application/ld+json">');
      expect(html).not.toContain('Sidney Jones');

      const png = await readFile(path.join(distDir, 'og', 'story', `${slug}.png`));
      const meta = await sharp(png).metadata();
      expect(meta.width).toBe(KINLOOM_OG_DIMENSIONS.width);
      expect(meta.height).toBe(KINLOOM_OG_DIMENSIONS.height);
      expect(meta.format).toBe('png');
    }

    // Living-linked stories never produce HTML shells, OG PNGs, or sitemap entries
    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://archive.example.com/alder/stories/harbor-crossing</loc>');
    expect(sitemap).toContain('<loc>https://archive.example.com/alder/stories/mill-ledger</loc>');
    for (const redactedSlug of ['sidney-story', 'living-narrative-story', 'living-name-title', 'corrupt']) {
      expect(await exists(path.join(distStoriesDir, redactedSlug, 'index.html'))).toBe(false);
      expect(await exists(path.join(distDir, 'og', 'story', `${redactedSlug}.png`))).toBe(false);
      expect(sitemap).not.toContain(redactedSlug);
    }
  });

  it('escapes </script> XSS payloads in JSON-LD, scrubs living names from place summaries and story slugs, removes stale sitemap/robots, and enforces exact sitemap route parity', async () => {
    const dir = await makeTempDir('kinloom-prerender-xss-parity-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);

    const xssPayload = 'Arthur </script><script>alert("xss")</script> & \u2028\u2029 Alder';
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_arthur_xss',
          slug: 'arthur-xss',
          full_name: xssPayload,
          given_name: 'Arthur',
          surname: 'Alder',
          alt_names: ['</script><!--'],
          sex: 'M',
          birth_edtf: '1850-03-14',
          death_edtf: '1922-11-02',
          is_living: false,
          portrait_url: null,
          branch: 'main',
          lineage_group: 'ancestors',
        },
        {
          id: 'p_sidney_jones_living',
          slug: 'sidney-jones-living',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          birth_edtf: '1990-05-10',
          death_edtf: '',
          is_living: true,
          portrait_url: null,
          branch: 'main',
          lineage_group: 'descendants',
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'places.yaml'),
      serializePlacesYaml([
        {
          id: 'pl_springfield',
          slug: 'springfield-il',
          name: 'Springfield',
          full_name: 'Springfield & Sangamon <script> County, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.7817,
          lng: -89.6501,
          summary: 'Historic town later visited by Sidney Jones </script><img src=x>.',
          photo_url: null,
        },
      ]),
      'utf8'
    );

    const distDir = path.join(dir, 'dist');
    const distStoriesDir = path.join(distDir, 'stories');
    await mkdir(distStoriesDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    // Story whose slug embeds a living person's name must be excluded
    await writeFile(
      path.join(distStoriesDir, 'sidney-jones-reunion.story.json'),
      JSON.stringify({
        schemaVersion: 1,
        format: 'scroll',
        id: 'story_living_slug',
        slug: 'sidney-jones-reunion',
        personId: 'p_arthur_xss',
        title: 'Family Reunion',
        summary: 'Annual gathering.',
        citations: [],
        beats: [
          {
            id: 'b1',
            key: 'opening',
            title: 'Opening',
            body: 'Archival text.',
            caption: 'Caption.',
            citationIds: [],
          },
        ],
      }),
      'utf8'
    );

    const smallPng = Buffer.alloc(4096, 1);
    const res = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      baseUrl: '/alder/',
      canonicalOrigin: 'https://archive.example.com',
      referenceYear: 2026,
      rasterizeSvg: async () => smallPng,
    });

    expect(res.personRoutesWritten).toBe(1);
    expect(res.placeRoutesWritten).toBe(1);
    expect(res.storyRoutesWritten).toBe(0);
    expect(await exists(path.join(distStoriesDir, 'sidney-jones-reunion', 'index.html'))).toBe(false);

    // 1. Person JSON-LD escapes <, >, &, U+2028, U+2029 and parses back identically
    const personHtml = await readFile(path.join(distDir, 'person', 'arthur-xss', 'index.html'), 'utf8');
    const personJsonLdRawMatch = personHtml.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
    );
    expect(personJsonLdRawMatch?.[1]).toBeDefined();
    const personJsonLdRaw = personJsonLdRawMatch?.[1] ?? '';
    expect(personJsonLdRaw).not.toContain('</script>');
    expect(personJsonLdRaw).not.toContain('<');
    expect(personJsonLdRaw).not.toContain('>');
    expect(personJsonLdRaw).not.toContain('&');
    expect(personJsonLdRaw).not.toContain('\u2028');
    expect(personJsonLdRaw).not.toContain('\u2029');
    expect(personJsonLdRaw).toContain('\\u003c/script\\u003e');
    expect(personJsonLdRaw).toContain('\\u0026');
    expect(personJsonLdRaw).toContain('\\u2028');
    expect(personJsonLdRaw).toContain('\\u2029');
    const parsedPersonLd = JSON.parse(personJsonLdRaw) as Record<string, unknown>;
    expect(parsedPersonLd['name']).toBe(xssPayload);

    // 2. Place JSON-LD and HTML scrub living names from summary and escape XSS payloads
    const placeHtml = await readFile(path.join(distDir, 'place', 'springfield-il', 'index.html'), 'utf8');
    expect(placeHtml).not.toContain('Sidney Jones');
    const placeJsonLdRawMatch = placeHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const placeJsonLdRaw = placeJsonLdRawMatch?.[1] ?? '';
    expect(placeJsonLdRaw).not.toContain('Sidney Jones');
    expect(placeJsonLdRaw).not.toContain('</script>');
    expect(placeJsonLdRaw).toContain('\\u003c/script\\u003e');

    // 3. Exact 1-to-1 route parity between sitemap.xml and prerendered public HTML files, zero double slashes
    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    const locs = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1] ?? '');
    expect(locs.length).toBeGreaterThan(0);
    for (const loc of locs) {
      expect(loc.startsWith('https://archive.example.com/alder')).toBe(true);
      expect(loc.slice('https://'.length)).not.toContain('//');
      const rel = loc.slice('https://archive.example.com/alder'.length).replace(/^\/+/, '');
      const htmlFile = rel ? path.join(distDir, rel, 'index.html') : path.join(distDir, 'index.html');
      expect(await exists(htmlFile)).toBe(true);
    }
    // Every prerendered HTML route except 404.html is represented in sitemap.xml
    expect(locs.length).toBe(res.htmlFilesWritten - 1);

    // 4. Rerunning without a canonical origin wipes stale sitemap.xml and robots.txt
    await writeFile(
      configPath,
      `site:\n  title: Minimal Archive\n  familyName: Alder\n  gedcomSourceName: ALDER_MIN\n`,
      'utf8'
    );
    const prevEnvOrigin = process.env['VITE_CANONICAL_ORIGIN'];
    delete process.env['VITE_CANONICAL_ORIGIN'];
    try {
      const noOriginRes = await runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir,
        configPath,
        baseUrl: '/',
        referenceYear: 2026,
        rasterizeSvg: async () => smallPng,
      });
      expect(noOriginRes.sitemapWritten).toBe(false);
      expect(noOriginRes.robotsWritten).toBe(false);
      expect(await exists(path.join(distDir, 'sitemap.xml'))).toBe(false);
      expect(await exists(path.join(distDir, 'robots.txt'))).toBe(false);
    } finally {
      if (prevEnvOrigin !== undefined) {
        process.env['VITE_CANONICAL_ORIGIN'] = prevEnvOrigin;
      }
    }
  });

  it('prerenders /recipes and static /recipes/:slug HTML with Schema.org Recipe JSON-LD, living-person scrubbing, and sitemap.xml entries', async () => {
    const dir = await makeTempDir('kinloom-prerender-recipes-');
    const dataDir = path.join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    const configPath = path.join(dataDir, 'kinloom.config.yaml');
    await writeFile(
      configPath,
      [
        'schemaVersion: 1',
        'site:',
        '  title: Alder Family Archive',
        '  familyName: Alder',
        '  gedcomSourceName: ALDER_ARCHIVE',
        '  canonicalUrl: https://archive.example.com/alder',
        'plugins:',
        '  - kinloom-recipes',
        'privacy:',
        '  livingCutoffYears: 101',
        '  referenceYear: 2026',
        '',
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_clara',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          birth_edtf: '1875',
          death_edtf: '1952',
          lineage_group: 'ancestors',
          portrait_url: null,
        },
        {
          id: 'p_living',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          alt_names: [],
          sex: 'U',
          is_living: true,
          birth_edtf: '1992',
          death_edtf: '',
          lineage_group: 'descendants',
          portrait_url: null,
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml([]), 'utf8');

    const distDir = path.join(dir, 'dist');
    const distRecipesDir = path.join(distDir, 'recipes');
    await mkdir(distRecipesDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    await writeFile(
      path.join(distRecipesDir, 'catalog.json'),
      JSON.stringify({
        recipes: [
          {
            slug: 'heirloom-apple-pie',
            title: 'Heirloom Apple Pie',
            summary: 'Autumn orchard pie enjoyed by Sidney Jones.',
            ingredients: [
              { quantity: '6', unit: 'cups', item: 'tart apples </script>', note: 'sliced by Sidney Jones' },
            ],
            steps: [{ instruction: 'Bake at 400F until golden.', note: 'Serve warm' }],
            prep_minutes: 25,
            cook_minutes: 50,
            servings: '8 slices',
            course: 'dessert',
            tags: ['heirloom', 'pie'],
            attributed_person_id: 'p_clara',
          },
          {
            slug: 'living-attributed-stew',
            title: 'Sidney Jones Winter Stew',
            summary: 'Hearty winter stew.',
            ingredients: ['2 cups broth'],
            steps: ['Simmer 1 hour.'],
            prep_minutes: 15,
            cook_minutes: 60,
            course: 'main',
            attributed_person_id: 'p_living',
          },
          {
            slug: 'sidney-jones-birthday-cake',
            title: 'Birthday Cake',
            summary: 'Simple vanilla cake.',
            ingredients: ['2 cups flour'],
            steps: ['Bake 30 minutes.'],
            course: 'dessert',
          },
          {
            slug: 'unverified-author-bread',
            title: 'Farmhouse Loaf',
            summary: 'Crusty sourdough.',
            ingredients: ['3 cups flour'],
            steps: ['Bake at 450F.'],
            course: 'bread',
            attributed_person_name: 'Jordan Alder',
          },
        ],
      }),
      'utf8'
    );

    const smallPng = Buffer.alloc(4096, 1);
    const res = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      baseUrl: '/alder/',
      canonicalOrigin: 'https://archive.example.com',
      referenceYear: 2026,
      rasterizeSvg: async () => smallPng,
    });

    expect(res.recipeRoutesWritten).toBe(4);
    expect(res.sitemapWritten).toBe(true);
    expect(await exists(path.join(distRecipesDir, 'index.html'))).toBe(true);
    expect(await exists(path.join(distRecipesDir, 'heirloom-apple-pie', 'index.html'))).toBe(true);
    expect(await exists(path.join(distRecipesDir, 'living-attributed-stew', 'index.html'))).toBe(true);

    // 1. sitemap.xml includes safe recipes and excludes living-attributed and living-slug recipes
    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('<loc>https://archive.example.com/alder/recipes</loc>');
    expect(sitemap).toContain('<loc>https://archive.example.com/alder/recipes/heirloom-apple-pie</loc>');
    expect(sitemap).toContain('<loc>https://archive.example.com/alder/recipes/unverified-author-bread</loc>');
    expect(sitemap).not.toContain('living-attributed-stew');
    expect(sitemap).not.toContain('sidney-jones-birthday-cake');
    expect(sitemap).not.toContain('sidney-jones');

    // 2. Deceased-attributed recipe HTML emits Schema.org Recipe JSON-LD with escaped script tags and scrubbed living names
    const pieHtml = await readFile(path.join(distRecipesDir, 'heirloom-apple-pie', 'index.html'), 'utf8');
    expect(pieHtml).not.toContain('Sidney Jones');
    const pieLdMatch = pieHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(pieLdMatch?.[1]).toBeDefined();
    expect(pieLdMatch?.[1]).not.toContain('</script>');
    expect(pieLdMatch?.[1]).toContain('\\u003c/script\\u003e');
    const pieLd = JSON.parse(pieLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(pieLd['@type']).toBe('Recipe');
    expect(pieLd['name']).toBe('Heirloom Apple Pie');
    expect(pieLd['prepTime']).toBe('PT25M');
    expect(pieLd['cookTime']).toBe('PT50M');
    expect(pieLd['totalTime']).toBe('PT1H15M');
    expect(pieLd['recipeYield']).toBe('8 slices');
    expect(pieLd['recipeCategory']).toBe('Dessert');
    expect(pieLd['keywords']).toBe('heirloom, pie');
    expect(pieLd['author']).toEqual({ '@type': 'Person', name: 'Clara Alder' });
    expect(pieLd['recipeIngredient']).toEqual(['6 cups tart apples </script>, sliced by Living']);
    expect(pieLd['recipeInstructions']).toEqual([
      { '@type': 'HowToStep', text: 'Bake at 400F until golden. (Serve warm)' },
    ]);

    // 3. Living-attributed recipe HTML scrubs living name and omits author from Recipe JSON-LD
    const stewHtml = await readFile(
      path.join(distRecipesDir, 'living-attributed-stew', 'index.html'),
      'utf8'
    );
    expect(stewHtml).not.toContain('Sidney Jones');
    const stewLdMatch = stewHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const stewLd = JSON.parse(stewLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(stewLd['@type']).toBe('Recipe');
    expect(stewLd['author']).toBeUndefined();
    expect(stewLd['prepTime']).toBe('PT15M');
    expect(stewLd['cookTime']).toBe('PT1H');
    expect(stewLd['totalTime']).toBe('PT1H15M');

    // 4. Unverified attributed_person_name without a verified deceased RawPerson must NOT populate Recipe JSON-LD author
    const unverifiedHtml = await readFile(
      path.join(distRecipesDir, 'unverified-author-bread', 'index.html'),
      'utf8'
    );
    expect(unverifiedHtml).not.toContain('Jordan Alder');
    const unverifiedLdMatch = unverifiedHtml.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
    );
    const unverifiedLd = JSON.parse(unverifiedLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(unverifiedLd['@type']).toBe('Recipe');
    expect(unverifiedLd['author']).toBeUndefined();
  });

  it('emits Article JSON-LD and embeds safe story beat/portrait vignettes with fallbackSvg byte-budget protection', async () => {
    const dir = await makeTempDir('kinloom-prerender-story-parity-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    const distStoriesDir = path.join(distDir, 'stories');
    const assetsDir = path.join(distStoriesDir, 'assets');
    const mediaDir = path.join(distDir, 'media');
    await mkdir(assetsDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    const validPng = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 120, g: 85, b: 60 } },
    })
      .png()
      .toBuffer();
    const validJpeg = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 60, g: 95, b: 130 } },
    })
      .jpeg()
      .toBuffer();

    await writeFile(path.join(assetsDir, 'cover.png'), validPng);
    await writeFile(path.join(mediaDir, 'arthur-portrait.jpg'), validJpeg);
    await writeFile(path.join(mediaDir, 'living-beat.jpg'), validJpeg);
    await writeFile(
      path.join(dataDir, 'media.yaml'),
      serializeMediaYaml([
        {
          id: 'med_arthur_portrait',
          file: '/media/arthur-portrait.jpg',
          caption: 'Arthur Alder portrait',
          kind: 'portrait',
          person_ids: ['p_arthur_alder_1850'],
        },
        {
          id: 'med_living_beat',
          file: '/media/living-beat.jpg',
          caption: 'Living relative photo',
          kind: 'family_photo',
          person_ids: ['p_sidney_jones_living'],
        },
      ]),
      'utf8'
    );

    const harborStory = {
      schemaVersion: 1,
      format: 'scroll',
      id: 'story_harbor',
      slug: 'harbor-crossing',
      personId: 'p_arthur_alder_1850',
      title: 'Harbor Crossing',
      summary: 'Arthur Alder sailed across the lake in 1874.',
      publishedAt: '2026-03-15',
      author: 'Clara Alder',
      citations: [],
      beats: [
        {
          id: 'b1',
          key: 'b1',
          title: 'Departure',
          body: 'Departing Ohio.',
          caption: 'Cover',
          media: { asset: '/stories/assets/cover.png', alt: 'Harbor cover' },
          citationIds: [],
        },
      ],
    };
    const portraitFallbackStory = {
      schemaVersion: 1,
      format: 'scroll',
      id: 'story_portrait',
      slug: 'portrait-fallback',
      personId: 'p_arthur_alder_1850',
      title: 'Portrait Fallback',
      summary: 'Falls back to deceased portrait when beat asset is linked to living person.',
      publishedAt: '2026-03-16',
      author: 'Sidney Jones',
      citations: [],
      beats: [
        {
          id: 'b1',
          key: 'b1',
          title: 'Living photo rejected',
          body: 'Should skip living-linked beat asset.',
          caption: 'Living photo',
          media: { asset: '/media/living-beat.jpg', alt: 'Living photo' },
          citationIds: [],
        },
      ],
    };

    await writeFile(
      path.join(distStoriesDir, 'harbor-crossing.story.json'),
      JSON.stringify(harborStory),
      'utf8'
    );
    await writeFile(
      path.join(distStoriesDir, 'portrait-fallback.story.json'),
      JSON.stringify(portraitFallbackStory),
      'utf8'
    );

    const capturedStorySvgs: string[] = [];
    const smallPng = Buffer.alloc(4096, 1);
    const oversizedPng = Buffer.alloc(1_500_100, 2);

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        if (svg.includes('Harbor Crossing') || svg.includes('Portrait Fallback')) {
          capturedStorySvgs.push(svg);
        }
        if (svg.includes('Harbor Crossing') && svg.includes('data:image/jpeg;base64,')) {
          return oversizedPng;
        }
        return smallPng;
      },
    });

    expect(result.storyRoutesWritten).toBe(2);
    expect(result.vignetteFallbacks).toBeGreaterThanOrEqual(1);

    // 1. Harbor Crossing HTML emits Schema.org Article JSON-LD
    const harborHtml = await readFile(path.join(distStoriesDir, 'harbor-crossing', 'index.html'), 'utf8');
    const harborLdMatch = harborHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const harborLd = JSON.parse(harborLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(harborLd['@type']).toBe('Article');
    expect(harborLd['headline']).toBe('Harbor Crossing');
    expect(harborLd['datePublished']).toBe('2026-03-15');
    expect(harborLd['author']).toEqual({ '@type': 'Person', name: 'Clara Alder' });
    expect(harborLd['about']).toEqual({ '@type': 'Person', name: 'Arthur Alder' });

    // 2. Portrait Fallback HTML omits living author from Article JSON-LD
    const portraitHtml = await readFile(path.join(distStoriesDir, 'portrait-fallback', 'index.html'), 'utf8');
    const portraitLdMatch = portraitHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const portraitLd = JSON.parse(portraitLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(portraitLd['@type']).toBe('Article');
    expect(portraitLd['author']).toBeUndefined();
    expect(portraitLd['about']).toEqual({ '@type': 'Person', name: 'Arthur Alder' });
    expect(portraitHtml).not.toContain('Sidney Jones');

    // 3. Harbor Crossing attempted vignette then fell back to text-only SVG due to byte budget
    const harborSvgs = capturedStorySvgs.filter((svg) => svg.includes('Harbor Crossing'));
    expect(harborSvgs).toHaveLength(2);
    expect(harborSvgs[0]).toContain('data:image/jpeg;base64,');
    expect(harborSvgs[1]).not.toContain('data:image/');

    // 4. Portrait Fallback skipped living-linked beat asset and embedded deceased portrait vignette
    const portraitSvgs = capturedStorySvgs.filter((svg) => svg.includes('Portrait Fallback'));
    expect(portraitSvgs).toHaveLength(1);
    expect(portraitSvgs[0]).toContain('data:image/jpeg;base64,');
  });

  it('rejects external, traversal, oversized, and non-raster story beat assets and renders typography-only card when no vignette is available', async () => {
    const dir = await makeTempDir('kinloom-prerender-story-invalid-assets-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    const distStoriesDir = path.join(distDir, 'stories');
    const assetsDir = path.join(distStoriesDir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');

    // Oversized >2 MiB file and fake PNG with SVG bytes
    await writeFile(path.join(assetsDir, 'oversized.png'), Buffer.alloc(2 * 1024 * 1024 + 32, 0x41));
    await writeFile(
      path.join(assetsDir, 'fake.png'),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    );

    const textOnlyStory = {
      schemaVersion: 1,
      format: 'scroll',
      id: 'story_text_only',
      slug: 'text-only-story',
      personId: 'p_unknown_subject',
      title: 'Text Only Story',
      summary: 'All beat assets are invalid and subject has no portrait.',
      citations: [],
      beats: [
        {
          id: 'b1',
          key: 'b1',
          title: 'External',
          body: 'External URL',
          caption: 'External',
          media: { asset: 'https://evil.example/a.png', alt: 'External' },
          citationIds: [],
        },
        {
          id: 'b2',
          key: 'b2',
          title: 'Traversal',
          body: 'Traversal path',
          caption: 'Traversal',
          media: { asset: '../secret.png', alt: 'Traversal' },
          citationIds: [],
        },
        {
          id: 'b3',
          key: 'b3',
          title: 'Oversized',
          body: 'Oversized asset',
          caption: 'Oversized',
          media: { asset: '/stories/assets/oversized.png', alt: 'Oversized' },
          citationIds: [],
        },
        {
          id: 'b4',
          key: 'b4',
          title: 'Fake PNG',
          body: 'Non-raster bytes',
          caption: 'Fake',
          media: { asset: '/stories/assets/fake.png', alt: 'Fake' },
          citationIds: [],
        },
      ],
    };

    await writeFile(
      path.join(distStoriesDir, 'text-only-story.story.json'),
      JSON.stringify(textOnlyStory),
      'utf8'
    );

    const capturedSvgs: string[] = [];
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        if (svg.includes('Text Only Story')) {
          capturedSvgs.push(svg);
        }
        return Buffer.alloc(2048, 1);
      },
    });

    expect(result.storyRoutesWritten).toBe(1);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).not.toContain('data:image/');
  });

  it('pre-renders one canonical HTML shell and 1200x630 OG PNG per public reading document and skips living-linked documents', async () => {
    const dir = await makeTempDir('kinloom-prerender-readings-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);

    // Add sources and events linking one reading document to deceased Arthur Alder and one to living Sidney Jones
    await writeFile(
      path.join(dataDir, 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_census_1850',
          source_type: 'census',
          citation: '1850 U.S. Federal Census — Springfield, NARA M432, Roll 127',
        },
        {
          id: 'src_living_vital',
          source_type: 'vital_record',
          citation: 'Modern Vital Record Extract, Private folder',
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'events.yaml'),
      serializeEventsYaml([
        {
          id: 'evt_arthur_census',
          title: '1850 Federal Census',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1850-08-29',
          place_id: 'pl_springfield_il',
          summary: 'Enumerated in Springfield.',
          participants: [{ person_id: 'p_arthur_alder_1850', role: 'subject' }],
          sources: [{ source_id: 'src_census_1850', citation_detail: 'Sheet 129A', confidence: 'high' }],
        },
        {
          id: 'evt_sidney_birth',
          title: 'Modern Birth Record',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1988-05-10',
          place_id: null,
          summary: 'Living person birth event.',
          participants: [{ person_id: 'p_sidney_jones_living', role: 'subject' }],
          sources: [{ source_id: 'src_living_vital', citation_detail: 'Page 1', confidence: 'high' }],
        },
      ]),
      'utf8'
    );

    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await createSampleJpeg(path.join(distDir, 'media', 'arthur.jpg'));
    await createSampleJpeg(path.join(distDir, 'media', 'springfield.jpg'));
    await createSampleJpeg(path.join(distDir, 'media', 'census-scan-1850.jpg'));
    await createSampleJpeg(path.join(distDir, 'media', 'sidney-scan.jpg'));

    const readingsBundle = {
      version: 1,
      documents: {
        src_census_1850: {
          source_id: 'src_census_1850',
          title: '1850 U.S. Federal Census — Springfield',
          author: 'U.S. Bureau of the Census',
          provenance: 'NARA M432, Roll 127 (public domain).',
          pages: [
            {
              page: 1,
              label: 'Sheet 129A — Family 375',
              file: 'p1.txt',
              image_url: '/media/census-scan-1850.jpg',
              text: 'Dwelling 375: Arthur Alder, Age 41, Farmer in Springfield.',
            },
            {
              page: 2,
              label: 'Sheet 129B',
              file: 'p2.txt',
              text: 'Second page transcript.',
            },
          ],
        },
        src_living_vital: {
          source_id: 'src_living_vital',
          title: 'Modern Vital Record Extract',
          author: 'County Clerk',
          provenance: 'Private folder',
          pages: [
            {
              page: 1,
              label: 'Page 1',
              file: 'v1.txt',
              image_url: '/media/sidney-scan.jpg',
              text: 'Birth record for a living descendant.',
            },
          ],
        },
        src_living_name_in_title: {
          source_id: 'src_living_name_in_title',
          title: 'Journal of Sidney Jones',
          author: 'Sidney Jones',
          provenance: 'Held privately',
          pages: [
            {
              page: 1,
              label: 'Entry 1',
              file: 'j1.txt',
              text: 'Personal notes.',
            },
          ],
        },
      },
      event_page_map: {
        evt_arthur_census: { src_census_1850: 1 },
        evt_sidney_birth: { src_living_vital: 1 },
      },
    };
    await writeFile(path.join(distDir, 'data', 'readings.json'), JSON.stringify(readingsBundle), 'utf8');

    const capturedSvgs: string[] = [];
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg, width, height) => {
        if (svg.includes('Dwelling 375')) {
          capturedSvgs.push(svg);
        }
        return await defaultRasterizeSvgToPng(svg, width, height);
      },
    });

    expect(result.readingRoutesWritten).toBe(1);

    // Public reading document has canonical HTML shell and 1200x630 OG PNG with matted scan vignette
    const publicHtmlPath = path.join(distDir, 'evidence', 'src_census_1850', 'index.html');
    const publicOgPath = path.join(distDir, 'og', 'evidence-src_census_1850.png');
    expect(await exists(publicHtmlPath)).toBe(true);
    expect(await exists(publicOgPath)).toBe(true);

    const publicHtml = await readFile(publicHtmlPath, 'utf8');
    expect(publicHtml).toContain('1850 U.S. Federal Census');
    expect(publicHtml).toContain('/alder/og/evidence-src_census_1850.png');
    expect(publicHtml).toContain('property="og:type" content="article"');
    expect(publicHtml).toContain(
      'rel="canonical" href="https://archive.example.com/alder/evidence/src_census_1850"'
    );
    expect(publicHtml).toContain('"@type":"DigitalDocument"');
    expect(publicHtml).toContain('"identifier":"src_census_1850"');

    const sitemapXml = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemapXml).toContain('<loc>https://archive.example.com/alder/evidence/src_census_1850</loc>');
    expect(sitemapXml).not.toContain('src_living_vital');
    expect(sitemapXml).not.toContain('src_living_name_in_title');

    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('data:image/jpeg;base64,');

    const pngMeta = await sharp(publicOgPath).metadata();
    expect(pngMeta.width).toBe(KINLOOM_OG_DIMENSIONS.width);
    expect(pngMeta.height).toBe(KINLOOM_OG_DIMENSIONS.height);

    // Living-linked and living-name-matching reading documents must NEVER be prerendered
    expect(await exists(path.join(distDir, 'evidence', 'src_living_vital', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'og', 'evidence-src_living_vital.png'))).toBe(false);
    expect(await exists(path.join(distDir, 'evidence', 'src_living_name_in_title', 'index.html'))).toBe(
      false
    );
    expect(await exists(path.join(distDir, 'og', 'evidence-src_living_name_in_title.png'))).toBe(false);
  });

  it('prerenders /books/index.html with schema.org/Book JSON-LD and /og/books.png with cover vignette and counts from public dist/books/manifest.json', async () => {
    const dir = await makeTempDir('kinloom-prerender-books-');
    const dataDir = path.join(dir, 'data');
    const distDir = path.join(dir, 'dist');
    const booksDir = path.join(distDir, 'books');
    await mkdir(dataDir, { recursive: true });
    await mkdir(booksDir, { recursive: true });

    const configPath = path.join(dir, 'kinloom.config.yaml');
    await writeFile(configPath, SAMPLE_CONFIG_YAML, 'utf8');
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await writeFile(path.join(dataDir, 'people.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'places.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'events.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'sources.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), '[]\n', 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), '[]\n', 'utf8');

    const coverPng = await sharp({
      create: { width: 320, height: 420, channels: 3, background: { r: 47, g: 82, b: 69 } },
    })
      .png()
      .toBuffer();
    await writeFile(path.join(booksDir, 'cover-v1.png'), coverPng);

    const publicManifest = {
      contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      engineVersion: 'typst-0.15.1',
      irSchemaVersion: '1.0.0',
      edition: 'public',
      publishedAt: '2026-12-10T12:00:00Z',
      publishedBy: 'github-actions',
      backendKind: 'static',
      totalPeople: 38,
      totalVolumes: 2,
      artifacts: [
        {
          artifactId: 'portrait-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Volume I',
          filename: 'book-v1.pdf',
          contentType: 'application/pdf',
          byteLength: 5_000_000,
          pageCount: 140,
          coverPreviewUrl: '/books/cover-v1.png',
          sha256: 'sha256:aaaa',
          r2Key: 'books/book-v1.pdf',
        },
        {
          artifactId: 'epub-v1',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'Complete E-Book',
          filename: 'book.epub',
          contentType: 'application/epub+zip',
          byteLength: 2_000_000,
          sha256: 'sha256:bbbb',
          r2Key: 'books/book.epub',
        },
      ],
    };
    await writeFile(path.join(booksDir, 'manifest.json'), JSON.stringify(publicManifest), 'utf8');

    const capturedBookSvgs: string[] = [];
    await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        if (svg.includes('Family Book')) {
          capturedBookSvgs.push(svg);
        }
        return Buffer.alloc(2048, 1);
      },
    });

    const booksHtml = await readFile(path.join(booksDir, 'index.html'), 'utf8');
    expect(booksHtml).toContain('<meta property="og:type" content="book" />');
    expect(booksHtml).toContain('2 volumes, 38 ancestors, 140 pages');
    expect(booksHtml).toContain('"@type":"Book"');
    expect(booksHtml).toContain('"workExample"');
    expect(capturedBookSvgs).toHaveLength(1);
    expect(capturedBookSvgs[0]).toContain('data:image/jpeg;base64,');
    expect(capturedBookSvgs[0]).toContain('2 VOLUMES · 38 ANCESTORS · 140 PAGES');

    // Private manifest must not leak counts or cover art in static prerender
    await writeFile(
      path.join(booksDir, 'manifest.json'),
      JSON.stringify({ ...publicManifest, edition: 'private', totalPeople: 999 }),
      'utf8'
    );
    capturedBookSvgs.length = 0;
    await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        if (svg.includes('Family Book')) {
          capturedBookSvgs.push(svg);
        }
        return Buffer.alloc(2048, 1);
      },
    });
    const privateBooksHtml = await readFile(path.join(booksDir, 'index.html'), 'utf8');
    expect(privateBooksHtml).toContain('<meta property="og:type" content="book" />');
    expect(privateBooksHtml).toContain('"@type":"Book"');
    expect(privateBooksHtml).not.toContain('999');
    expect(capturedBookSvgs).toHaveLength(1);
    expect(capturedBookSvgs[0]).not.toContain('data:image/');
    expect(capturedBookSvgs[0]).not.toContain('999');
  });

  it('emits canonical /calendar.ics, /podcast.xml, artwork, chapters, transcripts, and RSS discovery links with fail-closed living privacy', async () => {
    const dir = await makeTempDir('kinloom-prerender-feeds-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'media', 'audio'), { recursive: true });
    await mkdir(path.join(distDir, 'stories'), { recursive: true });
    await writeFile(
      path.join(distDir, 'index.html'),
      SAMPLE_INDEX_HTML.replace(
        '<title>Old Title</title>',
        '<title>Old Title</title>\n    <link rel="alternate" type="application/rss+xml" title="Old RSS" href="https://stale.example.com/old.xml" />'
      ),
      'utf8'
    );

    // Create audio and raster image fixtures on disk for size hydration and magic-byte artwork checks
    await writeFile(path.join(distDir, 'media', 'audio', 'arthur-bio.mp3'), Buffer.alloc(4096, 7));
    await writeFile(path.join(distDir, 'media', 'audio', 'sidney-living.mp3'), Buffer.alloc(2048, 8));
    await writeFile(path.join(distDir, 'media', 'audio', 'alder-doc.mp3'), Buffer.alloc(8192, 9));
    await createSampleJpeg(path.join(distDir, 'media', 'arthur.jpg'));

    // Seed narratives: one deceased bio (with living name in body_md to verify scrubbing) and one living-linked bio
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'nar_arthur_bio',
          slug: 'arthur-alder-bio',
          title: 'Life of Arthur Alder',
          kind: 'biography',
          subject_person_id: 'p_arthur_alder_1850',
          summary: 'Biography of Arthur Alder remembered by Sidney Jones.',
          person_ids: ['p_arthur_alder_1850'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Arthur Alder lived in Springfield. Sidney Jones later preserved his letters.',
          extensions: {
            narrative_audio: {
              file: '/media/audio/arthur-bio.mp3',
              duration_seconds: 95,
            },
          },
        },
        {
          id: 'nar_sidney_living',
          slug: 'sidney-jones-bio',
          title: 'Life of Sidney Jones',
          kind: 'biography',
          subject_person_id: 'p_sidney_jones_living',
          summary: 'Living person biography.',
          person_ids: ['p_sidney_jones_living'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Sidney Jones private narrative.',
          extensions: {
            narrative_audio: {
              file: '/media/audio/sidney-living.mp3',
              duration_seconds: 45,
            },
          },
        },
      ]),
      'utf8'
    );

    // Seed documentary story with chapters and living-linked beat media to verify chapter artwork stripping
    await writeFile(
      path.join(distDir, 'stories', 'alder-homestead.story.json'),
      JSON.stringify({
        schemaVersion: 1,
        format: 'documentary',
        id: 'story_alder_doc',
        slug: 'alder-homestead',
        personId: 'p_arthur_alder_1850',
        title: 'The Alder Homestead',
        summary: 'Documentary on Arthur Alder.',
        audio: {
          asset: '/media/audio/alder-doc.mp3',
          durationMs: 60_000,
        },
        citations: [],
        beats: [
          {
            id: 'b1',
            title: 'Arrival with Sidney Jones',
            startMs: 0,
            durationMs: 30_000,
            narration: 'Arthur Alder settled here, later documented by Sidney Jones.',
            caption: 'Opening',
            media: { asset: '/media/arthur.jpg', alt: 'Arthur' },
            citationIds: [],
          },
          {
            id: 'b2',
            title: 'Later Years',
            startMs: 30_000,
            durationMs: 30_000,
            narration: 'Arthur remained in Springfield.',
            caption: 'Closing',
            media: { asset: '/media/sidney.jpg', alt: 'Living portrait' },
            citationIds: [],
          },
        ],
      }),
      'utf8'
    );

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]),
    });

    expect(result.calendarFeedWritten).toBe(true);
    expect(result.podcastFeedWritten).toBe(true);

    // Verify /calendar.ics
    const calendarIcs = await readFile(path.join(distDir, 'calendar.ics'), 'utf8');
    expect(calendarIcs).toContain('REFRESH-INTERVAL;VALUE=DURATION:P1D\r\n');
    expect(calendarIcs).toContain('X-PUBLISHED-TTL:PT24H\r\n');
    expect(calendarIcs).toContain('X-WR-CALDESC:Historical archive for the Alder family.\r\n');
    expect(calendarIcs).toContain('Arthur Alder');
    expect(calendarIcs).toContain('https://archive.example.com/alder/person/arthur-alder-1850');
    expect(calendarIcs).not.toContain('Sidney Jones');
    expect(calendarIcs).not.toContain('Alex Garcia');

    // Verify /podcast.xml and static podcast assets
    const podcastXml = await readFile(path.join(distDir, 'podcast.xml'), 'utf8');
    expect(podcastXml).toContain('<podcast:locked>yes</podcast:locked>');
    expect(podcastXml).toContain('<itunes:block>yes</itunes:block>');
    expect(podcastXml).toContain(
      '<atom:link href="https://archive.example.com/alder/podcast.xml" rel="self" type="application/rss+xml" />'
    );
    expect(podcastXml).toContain(
      '<itunes:image href="https://archive.example.com/alder/podcast/artwork.png" />'
    );
    expect(podcastXml).toContain(
      '<enclosure url="https://archive.example.com/alder/media/audio/arthur-bio.mp3" length="4096" type="audio/mpeg" />'
    );
    expect(podcastXml).toContain(
      '<enclosure url="https://archive.example.com/alder/media/audio/alder-doc.mp3" length="8192" type="audio/mpeg" />'
    );
    expect(podcastXml).toContain(
      '<podcast:chapters url="https://archive.example.com/alder/podcast/chapters/story_alder_doc.json" type="application/json+chapters" />'
    );
    expect(podcastXml).toContain(
      '<podcast:transcript url="https://archive.example.com/alder/podcast/transcripts/story_alder_doc.vtt" type="text/vtt" />'
    );
    expect(podcastXml).toContain(
      '<podcast:transcript url="https://archive.example.com/alder/podcast/transcripts/nar_arthur_bio.txt" type="text/plain" />'
    );
    expect(podcastXml).not.toContain('Sidney Jones');
    expect(podcastXml).not.toContain('sidney-living.mp3');
    expect(podcastXml).not.toContain('/api/podcast/');

    expect(await exists(path.join(distDir, 'podcast', 'artwork.png'))).toBe(true);
    const chaptersJson = JSON.parse(
      await readFile(path.join(distDir, 'podcast', 'chapters', 'story_alder_doc.json'), 'utf8')
    ) as { chapters: Array<{ title: string; img?: string }> };
    expect(chaptersJson.chapters).toHaveLength(2);
    expect(chaptersJson.chapters[0]?.title).not.toContain('Sidney Jones');
    expect(chaptersJson.chapters[0]?.img).toBe('https://archive.example.com/alder/media/arthur.jpg');
    expect(chaptersJson.chapters[1]?.img).toBeUndefined();

    const vtt = await readFile(path.join(distDir, 'podcast', 'transcripts', 'story_alder_doc.vtt'), 'utf8');
    expect(vtt).toContain('WEBVTT');
    expect(vtt).not.toContain('Sidney Jones');

    const txt = await readFile(path.join(distDir, 'podcast', 'transcripts', 'nar_arthur_bio.txt'), 'utf8');
    expect(txt).toContain('Arthur Alder');
    expect(txt).not.toContain('Sidney Jones');

    // Verify deduplicated RSS autodiscovery link in prerendered HTML
    const indexHtml = await readFile(path.join(distDir, 'index.html'), 'utf8');
    const rssLinks = indexHtml.match(/type="application\/rss\+xml"/g) ?? [];
    expect(rssLinks).toHaveLength(1);
    expect(indexHtml).toContain(
      '<link rel="alternate" type="application/rss+xml" title="Alder Family Archive Podcast" href="https://archive.example.com/alder/podcast.xml" />'
    );
    expect(indexHtml).not.toContain('stale.example.com');

    // Verify dist/podcast/index.html, dist/og/podcast.png, PodcastSeries JSON-LD, and /podcast in dist/sitemap.xml
    const podcastHtml = await readFile(path.join(distDir, 'podcast', 'index.html'), 'utf8');
    expect(podcastHtml).toContain(
      'property="og:image" content="https://archive.example.com/alder/og/podcast.png"'
    );
    expect(podcastHtml).toContain('"@type":"PodcastSeries"');
    expect(podcastHtml).toContain('"webFeed":"https://archive.example.com/alder/podcast.xml"');
    expect(podcastHtml).toContain('Life of Arthur Alder');
    expect(podcastHtml).not.toContain('Sidney Jones');

    const podcastOgPng = await readFile(path.join(distDir, 'og', 'podcast.png'));
    expect(podcastOgPng.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );

    const sitemapXml = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemapXml).toContain('<loc>https://archive.example.com/alder/podcast</loc>');
    expect(sitemapXml.match(/<loc>https:\/\/archive\.example\.com\/alder\/podcast<\/loc>/g)).toHaveLength(1);
  });

  it('prerenders /podcast and /og/podcast.png without canonicalOrigin, and omits /podcast when only living or zero episodes exist', async () => {
    const dir = await makeTempDir('kinloom-prerender-podcast-gate-');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'media', 'audio'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await writeFile(path.join(distDir, 'media', 'audio', 'arthur-bio.mp3'), Buffer.alloc(4096, 7));
    await writeFile(path.join(distDir, 'media', 'audio', 'sidney-living.mp3'), Buffer.alloc(2048, 8));

    // Config without canonicalUrl
    const noOriginConfigPath = path.join(dir, 'kinloom.no-origin.config.yaml');
    const rawConfigYaml = await readFile(configPath, 'utf8');
    await writeFile(noOriginConfigPath, rawConfigYaml.replace(/^\s*canonicalUrl:.*$/m, ''), 'utf8');

    // 1. Public episode without canonicalOrigin: emits dist/podcast/index.html & dist/og/podcast.png, omits podcast.xml/artwork.png
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'nar_arthur_bio',
          slug: 'arthur-alder-bio',
          title: 'Life of Arthur Alder',
          kind: 'biography',
          subject_person_id: 'p_arthur_alder_1850',
          summary: 'Biography of Arthur Alder.',
          person_ids: ['p_arthur_alder_1850'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Arthur Alder lived in Springfield.',
          extensions: {
            narrative_audio: {
              file: '/media/audio/arthur-bio.mp3',
              duration_seconds: 95,
            },
          },
        },
      ]),
      'utf8'
    );

    const noOriginResult = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath: noOriginConfigPath,
      referenceYear: 2026,
      rasterizeSvg: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]),
    });

    expect(noOriginResult.canonicalOrigin).toBeNull();
    expect(noOriginResult.podcastFeedWritten).toBe(false);
    expect(noOriginResult.sitemapWritten).toBe(false);
    expect(await exists(path.join(distDir, 'podcast', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'og', 'podcast.png'))).toBe(true);
    expect(await exists(path.join(distDir, 'podcast.xml'))).toBe(false);
    expect(await exists(path.join(distDir, 'podcast', 'artwork.png'))).toBe(false);

    const noOriginPodcastHtml = await readFile(path.join(distDir, 'podcast', 'index.html'), 'utf8');
    expect(noOriginPodcastHtml).toContain('property="og:image" content="/og/podcast.png"');
    expect(noOriginPodcastHtml).toContain('"@type":"PodcastSeries"');
    expect(noOriginPodcastHtml).not.toContain('"webFeed"');

    // 2. Rebuild with ONLY living-person audio episode and canonicalOrigin: cleans up stale dist/podcast/ and omits /podcast from sitemap
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'nar_sidney_living',
          slug: 'sidney-jones-bio',
          title: 'Life of Sidney Jones',
          kind: 'biography',
          subject_person_id: 'p_sidney_jones_living',
          summary: 'Living person biography.',
          person_ids: ['p_sidney_jones_living'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Sidney Jones private narrative.',
          extensions: {
            narrative_audio: {
              file: '/media/audio/sidney-living.mp3',
              duration_seconds: 45,
            },
          },
        },
      ]),
      'utf8'
    );

    const livingOnlyResult = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]),
    });

    expect(livingOnlyResult.podcastFeedWritten).toBe(false);
    expect(livingOnlyResult.sitemapWritten).toBe(true);
    expect(await exists(path.join(distDir, 'podcast', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'og', 'podcast.png'))).toBe(false);
    expect(await exists(path.join(distDir, 'podcast.xml'))).toBe(false);
    const livingOnlySitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(livingOnlySitemap).not.toContain('/podcast</loc>');
  });

  it('emits a single kinloom-prerendered-og static meta signal across HTML shells and stays idempotent on re-runs', async () => {
    const { resolveOgCardImagePathFromRoute } = await import('@kinloom/core');
    const dir = await makeTempDir('kinloom-prerender-meta-');
    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);

    const runOnce = () =>
      runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir,
        configPath,
        referenceYear: 2026,
        rasterizeSvg: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 8, 9]),
      });

    await runOnce();
    const firstIndexHtml = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(firstIndexHtml).toContain('<meta name="kinloom-prerendered-og" content="static" />');
    expect(firstIndexHtml.split('name="kinloom-prerendered-og"').length - 1).toBe(1);

    const treeHtml = await readFile(path.join(distDir, 'tree', 'index.html'), 'utf8');
    expect(treeHtml).toContain('<meta name="kinloom-prerendered-og" content="static" />');

    // Re-running prerender-static on already-prerendered dist/index.html must not duplicate the meta tag
    await runOnce();
    const secondIndexHtml = await readFile(path.join(distDir, 'index.html'), 'utf8');
    expect(secondIndexHtml.split('name="kinloom-prerendered-og"').length - 1).toBe(1);

    // Core static route contract matches emitted person OG asset path
    const expectedPersonOg = resolveOgCardImagePathFromRoute({
      mode: 'page',
      targetPath: '/person/arthur-alder-1850',
      dynamicOg: false,
      prerenderedStaticOg: true,
    });
    expect(expectedPersonOg).toBe('/og/person/arthur-alder-1850.png');
    expect(await exists(path.join(distDir, 'og', 'person', 'arthur-alder-1850.png'))).toBe(true);
  });

  it('enforces strict path containment against dot-dot traversal, sibling prefix collisions, and null bytes', () => {
    const rootDir = path.resolve('/tmp/kinloom-out');
    expect(assertPathWithinDir(rootDir, rootDir)).toBe(rootDir);
    expect(assertPathWithinDir(rootDir, path.join(rootDir, 'person', 'arthur-1850', 'index.html'))).toBe(
      path.join(rootDir, 'person', 'arthur-1850', 'index.html')
    );
    expect(assertPathWithinDir(rootDir, path.join(rootDir, 'og', 'alice..bob.png'))).toBe(
      path.join(rootDir, 'og', 'alice..bob.png')
    );
    expect(assertPathWithinDir(rootDir, path.join(rootDir, '.hidden', 'index.html'))).toBe(
      path.join(rootDir, '.hidden', 'index.html')
    );
    expect(assertPathWithinDir(rootDir, `${rootDir}${path.sep}og${path.sep}`)).toBe(path.join(rootDir, 'og'));

    for (const escaped of [
      `${rootDir}2`,
      `${rootDir}2${path.sep}index.html`,
      `${rootDir}-sibling${path.sep}og${path.sep}site.png`,
      path.join(rootDir, '..', 'secret.txt'),
      path.join(rootDir, 'person', '..', '..', 'etc', 'passwd'),
      `${rootDir}${path.sep}person${path.sep}..${path.sep}..${path.sep}escape.html`,
      `${rootDir}${path.sep}person${path.sep}bad\0name.html`,
      path.resolve('/etc/passwd'),
    ]) {
      expect(() => assertPathWithinDir(rootDir, escaped)).toThrow(
        /Refusing to write outside target directory/
      );
    }
  });

  it('scopes sharp.concurrency(1) during parallel default Sharp OG rasterization and restores prior concurrency', async () => {
    const dir = await makeTempDir('kinloom-prerender-sharp-scope-');
    const distDir = path.join(dir, 'dist');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    const { dataDir, configPath } = await writeSampleYamlFixture(dir);

    let simulatedSharpConc = 8;
    const setCalls: number[] = [];
    const concurrencySpy = vi.spyOn(sharp, 'concurrency').mockImplementation((next?: number) => {
      if (next !== undefined) {
        setCalls.push(next);
        simulatedSharpConc = next;
      }
      return simulatedSharpConc;
    });

    try {
      const result = await runPrerenderStaticCommand({
        cwd: dir,
        distDir: 'dist',
        dataDir,
        configPath,
        referenceYear: 2026,
      });

      expect(result.ogImagesWritten).toBeGreaterThanOrEqual(8);
      expect(setCalls).toEqual([1, 8]);
      expect(simulatedSharpConc).toBe(8);

      const sitePng = await readFile(path.join(distDir, 'og', 'site.png'));
      const personPng = await readFile(path.join(distDir, 'og', 'person', 'arthur-alder-1850.png'));
      for (const png of [sitePng, personPng]) {
        const meta = await sharp(png).metadata();
        expect(meta.format).toBe('png');
        expect(meta.width).toBe(KINLOOM_OG_DIMENSIONS.width);
        expect(meta.height).toBe(KINLOOM_OG_DIMENSIONS.height);
        expect(png.byteLength).toBeLessThanOrEqual(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);
      }
    } finally {
      concurrencySpy.mockRestore();
    }
  });

  it('preserves deterministic output across concurrent story, recipe, and stale directory cleanup runs', async () => {
    const dir = await makeTempDir('kinloom-prerender-concurrent-sidecars-');
    const distDir = path.join(dir, 'dist');
    await mkdir(path.join(distDir, 'stories', 'stale-story-a'), { recursive: true });
    await mkdir(path.join(distDir, 'stories', 'stale-story-b'), { recursive: true });
    await mkdir(path.join(distDir, 'recipes', 'stale-recipe-a'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), SAMPLE_INDEX_HTML, 'utf8');
    await writeFile(
      path.join(distDir, 'stories', 'stale-story-a', 'index.html'),
      '<html>stale</html>',
      'utf8'
    );
    await writeFile(
      path.join(distDir, 'stories', 'stale-story-b', 'index.html'),
      '<html>stale</html>',
      'utf8'
    );
    await writeFile(
      path.join(distDir, 'recipes', 'stale-recipe-a', 'index.html'),
      '<html>stale</html>',
      'utf8'
    );

    const { dataDir, configPath } = await writeSampleYamlFixture(dir);
    for (const slug of ['zeta-voyage', 'alpha-voyage', 'mid-voyage']) {
      await writeFile(
        path.join(distDir, 'stories', `${slug}.story.json`),
        JSON.stringify({
          schemaVersion: 1,
          id: `story_${slug}`,
          slug,
          format: 'scroll',
          title: `Story ${slug}`,
          summary: `Summary for ${slug}`,
          personId: 'p_arthur_alder_1850',
          citations: [],
          beats: [
            {
              id: 'b1',
              key: 'opening',
              title: 'Opening',
              body: 'Archival narrative.',
              caption: 'Caption.',
              citationIds: [],
            },
          ],
        }),
        'utf8'
      );
    }
    for (const slug of ['walnut-cake', 'apple-pie', 'rye-bread']) {
      await writeFile(
        path.join(distDir, 'recipes', `${slug}.recipe.json`),
        JSON.stringify({
          slug,
          title: `Heirloom ${slug}`,
          summary: `Kitchen card for ${slug}`,
          ingredients: ['2 cups flour'],
          steps: ['Bake until golden.'],
          attributed_person_id: 'p_arthur_alder_1850',
        }),
        'utf8'
      );
    }

    const stubPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const res = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      canonicalOrigin: 'https://archive.example.com',
      referenceYear: 2026,
      rasterizeSvg: async () => stubPng,
    });

    expect(res.storyRoutesWritten).toBe(3);
    expect(res.recipeRoutesWritten).toBe(3);
    expect(await exists(path.join(distDir, 'stories', 'stale-story-a'))).toBe(false);
    expect(await exists(path.join(distDir, 'stories', 'stale-story-b'))).toBe(false);
    expect(await exists(path.join(distDir, 'recipes', 'stale-recipe-a'))).toBe(false);
    expect(await exists(path.join(distDir, 'stories', 'alpha-voyage.story.json'))).toBe(true);
    expect(await exists(path.join(distDir, 'recipes', 'apple-pie.recipe.json'))).toBe(true);

    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    const alphaIdx = sitemap.indexOf('/stories/alpha-voyage</loc>');
    const midIdx = sitemap.indexOf('/stories/mid-voyage</loc>');
    const zetaIdx = sitemap.indexOf('/stories/zeta-voyage</loc>');
    expect(alphaIdx).toBeGreaterThan(-1);
    expect(alphaIdx).toBeLessThan(midIdx);
    expect(midIdx).toBeLessThan(zetaIdx);

    const appleIdx = sitemap.indexOf('/recipes/apple-pie</loc>');
    const ryeIdx = sitemap.indexOf('/recipes/rye-bread</loc>');
    const walnutIdx = sitemap.indexOf('/recipes/walnut-cake</loc>');
    expect(appleIdx).toBeGreaterThan(-1);
    expect(appleIdx).toBeLessThan(ryeIdx);
    expect(ryeIdx).toBeLessThan(walnutIdx);
  });
});
