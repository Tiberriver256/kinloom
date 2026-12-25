import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  KINLOOM_OG_DIMENSIONS,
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
import {
  assertSafeStaticRouteSegment,
  buildStaticCanonicalUrl,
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

const BASE_CONFIG_YAML = `site:
  title: Alder Family Archive
  familyName: Alder Family
  gedcomSourceName: ALDER_ARCHIVE
  description: Historical archive for the Alder family.
  canonicalUrl: https://archive.example.com/alder
  footerCredit: Archive Steward
theme:
  accent: "#2F5245"
privacy:
  livingCutoffYears: 101
  referenceYear: 2026
`;

const BASE_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Placeholder</title>
    <meta name="description" content="Placeholder" />
    <meta property="og:title" content="Placeholder" />
    <meta property="og:image" content="/og-default.png" />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

async function createJpeg(targetPath: string, width = 48, height = 48): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const buf = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 72, g: 104, b: 88 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();
  await writeFile(targetPath, buf);
}

async function writeEmptyDataDir(
  dir: string,
  configYaml = BASE_CONFIG_YAML
): Promise<{ dataDir: string; distDir: string; configPath: string }> {
  const dataDir = path.join(dir, 'data');
  const distDir = path.join(dir, 'dist');
  await mkdir(dataDir, { recursive: true });
  await mkdir(distDir, { recursive: true });
  const configPath = path.join(dir, 'kinloom.config.yaml');
  await writeFile(configPath, configYaml, 'utf8');
  await writeFile(path.join(distDir, 'index.html'), BASE_INDEX_HTML, 'utf8');
  await writeFile(path.join(dataDir, 'people.yaml'), serializePeopleYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');
  return { dataDir, distDir, configPath };
}

const TINY_PNG = Buffer.alloc(4096, 1);

describe('prerenderStatic branch and privacy edge cases', () => {
  it('rejects encoded backslashes, null bytes, and embedded dot-dot across all route segment kinds', () => {
    for (const kind of ['person', 'place', 'story', 'recipe', 'episode', 'reading'] as const) {
      expect(assertSafeStaticRouteSegment('taylor-brown-1850', kind)).toBe('taylor-brown-1850');
      for (const bad of ['foo%5cbar', 'foo%00bar', 'foo..bar', '   ', '../up']) {
        expect(() => assertSafeStaticRouteSegment(bad, kind)).toThrow(
          new RegExp(`Unsafe ${kind} route segment`)
        );
      }
    }
    expect(
      buildStaticCanonicalUrl('https://archive.example.com', '/alder/', 'HTTPS://cdn.example.com/card.png')
    ).toBe('HTTPS://cdn.example.com/card.png');
    expect(buildStaticCanonicalUrl('https://archive.example.com', '/alder/', '///tree')).toBe(
      'https://archive.example.com/alder/tree'
    );
  });

  it('handles malformed dist readings.json fallback to public/data/readings.json and scrubs/skips living-linked readings', async () => {
    const dir = await makeTempDir('kinloom-prerender-readings-branch-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);

    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_taylor',
          slug: 'taylor-brown',
          full_name: 'Taylor Brown',
          given_name: 'Taylor',
          surname: 'Brown',
          birth_edtf: '1848',
          death_edtf: '1918',
          is_living: false,
          sex: 'U',
          lineage_group: 'ancestor',
          alt_names: [],
          portrait_url: null,
        },
        {
          id: 'p_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1991',
          death_edtf: '',
          is_living: true,
          portrait_url: '/media/sidney-portrait.jpg',
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'sources.yaml'),
      serializeSourcesYaml([
        { id: 'src_public', source_type: 'letter', citation: 'Taylor Brown letter, 1890' },
        { id: 'src_media_living', source_type: 'photo', citation: 'Living photo source' },
        { id: 'src_nar_living', source_type: 'other', citation: 'Living narrative source' },
      ]),
      'utf8'
    );
    // Note: YAML mode loads media from compiled.bundle.media (already privacy-stripped), so test
    // living-media reading exclusion against a bundle that retains raw media metadata separately.
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'nar_living_src',
          slug: 'nar-living-src',
          title: 'Private Memo',
          body_md: 'Notes.',
          subject_person_id: 'p_sidney',
          person_ids: ['p_sidney'],
          event_ids: [],
          place_ids: [],
          source_ids: ['src_nar_living'],
        },
      ]),
      'utf8'
    );

    // Corrupt dist/data/readings.json must fall through to valid public/data/readings.json
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(path.join(distDir, 'data', 'readings.json'), '{not-valid-json', 'utf8');
    await mkdir(path.join(dir, 'public', 'data'), { recursive: true });
    await writeFile(
      path.join(dir, 'public', 'data', 'readings.json'),
      JSON.stringify({
        version: 1,
        documents: {
          src_empty_pages: {
            source_id: 'src_empty_pages',
            title: 'Empty Source',
            author: '',
            provenance: '',
            pages: [],
          },
          src_nar_living: {
            source_id: 'src_nar_living',
            title: 'Public Looking Memo',
            author: 'Clerk',
            provenance: 'Archive',
            pages: [{ page: 1, label: 'P1', file: 'p1.txt', text: 'Safe text.' }],
          },
          src_sidney_jones_slug: {
            source_id: 'src_sidney_jones_slug',
            title: 'Benign Title',
            author: 'Clerk',
            provenance: 'Archive',
            pages: [{ page: 1, label: 'P1', file: 'p1.txt', text: 'Safe text.' }],
          },
          src_living_page_label: {
            source_id: 'src_living_page_label',
            title: 'Benign Ledger',
            author: 'Clerk',
            provenance: 'Archive',
            pages: [{ page: 1, label: 'Sidney Jones Page', file: 'p1.txt', text: 'Safe text.' }],
          },
          src_public: {
            source_id: 'src_public',
            title: '1890 Ledger',
            author: 'Living',
            provenance: 'Donated by Sidney Jones',
            pages: [
              {
                page: 1,
                label: 'Folio 1',
                file: 'p1.txt',
                // Blocked because linked to living person's portrait_url
                image_url: '/media/sidney-portrait.jpg',
                text: 'Recorded by Taylor Brown with Sidney Jones noted in margin.',
              },
            ],
          },
        },
        event_page_map: {},
      }),
      'utf8'
    );
    await createJpeg(path.join(distDir, 'media', 'sidney-portrait.jpg'));

    const readingSvgs: string[] = [];
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        if (svg.includes('1890 Ledger')) {
          readingSvgs.push(svg);
        }
        return TINY_PNG;
      },
    });

    expect(result.readingRoutesWritten).toBe(1);
    expect(await exists(path.join(distDir, 'evidence', 'src_public', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'evidence', 'src_empty_pages', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'evidence', 'src_nar_living', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'evidence', 'src_sidney_jones_slug', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'evidence', 'src_living_page_label', 'index.html'))).toBe(false);

    const html = await readFile(path.join(distDir, 'evidence', 'src_public', 'index.html'), 'utf8');
    expect(html).not.toContain('Sidney Jones');
    expect(readingSvgs).toHaveLength(1);
    expect(readingSvgs[0]).toContain('1 PAGE');
    expect(readingSvgs[0]).not.toContain('data:image/jpeg;base64,');
    expect(readingSvgs[0]).not.toContain('Sidney Jones');
  });

  it('triggers vignette fallback on oversized reading scan OG PNG and ignores non-raster or >2MB scans', async () => {
    const dir = await makeTempDir('kinloom-prerender-reading-vig-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);
    await createJpeg(path.join(distDir, 'media', 'scan-ok.jpg'));
    await writeFile(path.join(distDir, 'media', 'scan-webp.webp'), Buffer.from('RIFF0000WEBP'));
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(
      path.join(distDir, 'data', 'readings.json'),
      JSON.stringify({
        version: 1,
        documents: {
          src_ok: {
            source_id: 'src_ok',
            title: 'Deed Scan',
            author: 'Recorder',
            provenance: 'County Vault',
            pages: [
              {
                page: 1,
                label: 'Page 1',
                file: 'p1.txt',
                image_url: '/media/scan-ok.jpg',
                text: 'Land deed conveyed in 1872.',
              },
            ],
          },
          src_webp: {
            source_id: 'src_webp',
            title: 'Webp Scan',
            author: 'Recorder',
            provenance: 'County Vault',
            pages: [
              {
                page: 1,
                label: 'Page 1',
                file: 'p1.txt',
                image_url: '/media/scan-webp.webp',
                text: 'Unsupported raster format.',
              },
            ],
          },
        },
        event_page_map: {},
      }),
      'utf8'
    );

    const oversized = Buffer.alloc(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 2048, 9);
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      rasterizeSvg: async (svg) => (svg.includes('kl-vignette-clip') ? oversized : TINY_PNG),
    });

    expect(result.readingRoutesWritten).toBe(2);
    expect(result.vignetteFallbacks).toBe(1);
    const okPng = await readFile(path.join(distDir, 'og', 'evidence-src_ok.png'));
    expect(okPng.byteLength).toBe(TINY_PNG.byteLength);
  });

  it('discovers recipes from array catalogs, data/recipes.json, and .recipe.json, skips invalid or fully-redacted recipes, and omits living-name slugs from sitemap', async () => {
    const dir = await makeTempDir('kinloom-prerender-recipes-branch-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);

    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1992',
          death_edtf: '',
          is_living: true,
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
          portrait_url: null,
        },
        {
          id: 'p_morgan',
          slug: 'morgan-lee',
          full_name: 'Morgan Lee',
          given_name: 'Morgan',
          surname: 'Lee',
          birth_edtf: '1855',
          death_edtf: '1928',
          is_living: false,
          sex: 'U',
          lineage_group: 'ancestor',
          alt_names: [],
          portrait_url: null,
        },
      ]),
      'utf8'
    );

    await mkdir(path.join(distDir, 'recipes'), { recursive: true });
    await mkdir(path.join(dir, 'public', 'recipes'), { recursive: true });
    await mkdir(path.join(distDir, 'data'), { recursive: true });

    // Array catalog with invalid entries and string-form ingredients/steps
    await writeFile(
      path.join(distDir, 'recipes', 'catalog.json'),
      JSON.stringify([
        null,
        { slug: '', title: 'Missing Slug' },
        { slug: 'no-title' },
        {
          slug: 'sidney-jones',
          title: 'Sidney Jones',
          summary: 'Title becomes empty after scrubbing.',
        },
        {
          slug: 'sidney-jones-cake',
          title: 'Grandma Cake',
          summary: 'Shared by Sidney Jones',
          ingredients: [
            'Sidney Jones',
            '2 cups flour',
            { item: '' },
            { item: 'sugar', quantity: '1', unit: 'cup', note: 'fine', group: 'dry' },
          ],
          steps: [
            'Sidney Jones',
            'Stir well',
            { instruction: '' },
            { instruction: 'Bake 30 min', note: '350F' },
          ],
          prep_minutes: -5,
          cook_minutes: 32.9,
          tags: ['baking', ''],
          attributed_person: { id: 'p_morgan', full_name: 'Morgan Lee' },
          cover_photo_url: '/media/cake.jpg',
        },
      ]),
      'utf8'
    );
    // Malformed catalog file must be ignored without throwing
    await writeFile(path.join(dir, 'public', 'recipes', 'catalog.json'), '{broken', 'utf8');
    // data/recipes.json object form
    await writeFile(
      path.join(distDir, 'data', 'recipes.json'),
      JSON.stringify({
        recipes: [
          {
            slug: 'rye-bread',
            title: 'Rye Bread',
            summary: 'Classic hearth loaf.',
            ingredients: ['rye flour'],
            steps: ['Knead and bake'],
            prepMinutes: 20,
            cookMinutes: 45,
          },
        ],
      }),
      'utf8'
    );
    // Malformed .recipe.json file must be ignored cleanly
    await writeFile(path.join(dir, 'public', 'recipes', 'broken.recipe.json'), 'not-json', 'utf8');
    await writeFile(
      path.join(distDir, 'recipes', 'soup.recipe.json'),
      JSON.stringify({
        slug: 'barley-soup',
        title: 'Barley Soup',
        summary: 'Warm winter pot.',
        attributed_person_id: 'p_sidney',
      }),
      'utf8'
    );
    await createJpeg(path.join(distDir, 'media', 'cake.jpg'));

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => TINY_PNG,
    });

    expect(result.recipeRoutesWritten).toBe(4); // sidney-jones (scrubbed to Living), sidney-jones-cake, rye-bread, barley-soup
    expect(await exists(path.join(distDir, 'recipes', 'sidney-jones', 'index.html'))).toBe(true);
    const scrubbedTitleHtml = await readFile(
      path.join(distDir, 'recipes', 'sidney-jones', 'index.html'),
      'utf8'
    );
    expect(scrubbedTitleHtml).not.toContain('Sidney Jones');
    expect(await exists(path.join(distDir, 'recipes', 'rye-bread', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'recipes', 'barley-soup', 'index.html'))).toBe(true);

    const cakeHtml = await readFile(path.join(distDir, 'recipes', 'sidney-jones-cake', 'index.html'), 'utf8');
    expect(cakeHtml).not.toContain('Sidney Jones');
    expect(cakeHtml).toContain('PT32M');

    const sitemap = await readFile(path.join(distDir, 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain('/alder/recipes/rye-bread');
    expect(sitemap).not.toContain('/alder/recipes/sidney-jones');
    expect(sitemap).not.toContain('/alder/recipes/sidney-jones-cake');
    expect(sitemap).not.toContain('/alder/recipes/barley-soup');
  });

  it('prerenders /recipes and /books via plugin flags with missing/corrupt/empty manifest fallback and cleans stale HTML dirs safely', async () => {
    const dir = await makeTempDir('kinloom-prerender-plugins-');
    const pluginConfig = `site:
  title: Plugin Archive
  familyName: Alder
  gedcomSourceName: ALDER_PLUG
plugins:
  - kinloom-book-publishing
  - kinloom-recipes
`;
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir, pluginConfig);

    // Plant corrupt manifest, stale empty story dir, and non-empty story dir holding .story.json
    await mkdir(path.join(distDir, 'books'), { recursive: true });
    await writeFile(path.join(distDir, 'books', 'manifest.json'), '{bad-manifest', 'utf8');
    await mkdir(path.join(distDir, 'stories', 'stale-empty'), { recursive: true });
    await writeFile(path.join(distDir, 'stories', 'stale-empty', 'index.html'), '<html>old</html>', 'utf8');
    await mkdir(path.join(distDir, 'stories', 'keep-assets'), { recursive: true });
    await writeFile(path.join(distDir, 'stories', 'keep-assets', 'index.html'), '<html>old</html>', 'utf8');
    await writeFile(path.join(distDir, 'stories', 'keep-assets', 'asset.txt'), 'keep-me', 'utf8');

    // Malformed and schema-invalid .story.json must be skipped cleanly
    await writeFile(path.join(distDir, 'stories', 'bad.story.json'), '{bad', 'utf8');
    await writeFile(
      path.join(distDir, 'stories', 'invalid.story.json'),
      JSON.stringify({ nope: true }),
      'utf8'
    );

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      concurrency: 999,
      rasterizeSvg: async () => TINY_PNG,
    });

    expect(result.canonicalOrigin).toBeNull();
    expect(result.sitemapWritten).toBe(false);
    expect(result.robotsWritten).toBe(false);
    expect(result.calendarFeedWritten).toBe(false);
    expect(result.podcastFeedWritten).toBe(false);
    expect(result.secondaryRoutesWritten).toBe(9); // 7 base + recipes + books
    expect(await exists(path.join(distDir, 'books', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'recipes', 'index.html'))).toBe(true);
    expect(await exists(path.join(distDir, 'stories', 'stale-empty'))).toBe(false);
    expect(await exists(path.join(distDir, 'stories', 'keep-assets', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'stories', 'keep-assets', 'asset.txt'))).toBe(true);

    // Fallback copy when manifest is invalid
    const booksHtml = await readFile(path.join(distDir, 'books', 'index.html'), 'utf8');
    expect(booksHtml).toContain('Read or download archival family book editions');
  });

  it('ignores non-books coverPreviewUrl on public book manifest and handles person/place empty fallbacks and primary_place_id', async () => {
    const dir = await makeTempDir('kinloom-prerender-entity-fallbacks-');
    const { distDir, configPath } = await writeEmptyDataDir(dir);
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(
      path.join(distDir, 'data', 'archive.json'),
      JSON.stringify({
        schemaVersion: 1,
        generatedAt: '2026-12-09T12:00:00Z',
        meta: {
          build_mode: 'public',
          generated_at: '2026-12-09T12:00:00Z',
          version: '1.0.0',
          counts: {
            people: 1,
            living_redacted: 0,
            events: 0,
            residence_spans: 0,
            places: 1,
            sources: 0,
          },
        },
        people: [
          {
            id: 'p_unnamed',
            slug: 'unnamed-ancestor',
            full_name: '',
            given_name: '',
            surname: 'Alder',
            birth_edtf: '1840',
            death_edtf: '1900',
            birth_year: 1840,
            death_year: 1900,
            event_count: 0,
            media_count: 0,
            is_living: false,
            primary_place_id: 'pl_empty_summary',
            portrait_url: 'data:image/png;base64,AAAA',
            sex: 'U',
            lineage_group: 'ancestor',
            alt_names: [],
          },
        ],
        places: [
          {
            id: 'pl_empty_summary',
            slug: 'millbrook',
            name: 'Millbrook',
            full_name: 'Millbrook, New York',
            place_type: 'homestead',
            parent_id: null,
            lat: 41.78,
            lng: -73.69,
          },
        ],
        place_ancestors: { pl_empty_summary: ['pl_empty_summary'] },
        events: [],
        sources: [],
        kinship: [],
        media: [],
        narratives: [],
        residence_spans: [],
      }),
      'utf8'
    );
    await mkdir(path.join(distDir, 'books'), { recursive: true });
    await writeFile(
      path.join(distDir, 'books', 'manifest.json'),
      JSON.stringify({
        contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        engineVersion: 'typst-0.15.1',
        irSchemaVersion: '1.0.0',
        edition: 'public',
        publishedAt: '2026-12-10T12:00:00Z',
        publishedBy: 'github-actions',
        backendKind: 'static',
        totalPeople: 1,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'portrait-v1-interior',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Volume I',
            filename: 'book-v1.pdf',
            contentType: 'application/pdf',
            byteLength: 100_000,
            pageCount: 24,
            coverPreviewUrl: '/other/cover.png',
            sha256: 'sha256:aaaa',
            r2Key: 'books/book-v1.pdf',
          },
        ],
      }),
      'utf8'
    );

    const capturedSvgs: string[] = [];
    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      configPath,
      concurrency: 0,
      referenceYear: 2026,
      rasterizeSvg: async (svg) => {
        capturedSvgs.push(svg);
        return TINY_PNG;
      },
    });

    expect(result.source).toBe('bundle');
    expect(result.personRoutesWritten).toBe(1);
    expect(result.placeRoutesWritten).toBe(1);
    const personSvg = capturedSvgs.find((s) => s.includes('Historical Person')) ?? '';
    expect(personSvg).toContain('MILLBROOK, NEW YORK');
    expect(personSvg).not.toContain('data:image/jpeg;base64,');
    const placeSvg = capturedSvgs.find((s) => s.includes('homestead in Alder Family Archive')) ?? '';
    expect(placeSvg.length).toBeGreaterThan(0);
    const bookSvg = capturedSvgs.find((s) => s.includes('Family Book')) ?? '';
    expect(bookSvg).toContain('1 VOLUME · 1 ANCESTOR · 24 PAGES');
    expect(bookSvg).not.toContain('data:image/jpeg;base64,');
  });

  it('skips podcast episodes with missing/living/empty audio and strips living or non-raster chapter artwork while emitting txt transcripts', async () => {
    const dir = await makeTempDir('kinloom-prerender-podcast-branch-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);

    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_alex',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          birth_edtf: '1850',
          death_edtf: '1920',
          is_living: false,
          sex: 'U',
          lineage_group: 'ancestor',
          alt_names: [],
          portrait_url: null,
        },
        {
          id: 'p_zhang',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Wei',
          surname: 'Zhang',
          birth_edtf: '1993',
          death_edtf: '',
          is_living: true,
          portrait_url: '/media/zhang-living.jpg',
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await createJpeg(path.join(distDir, 'media', 'alex-ep.jpg'));
    await createJpeg(path.join(distDir, 'media', 'zhang-living.jpg'));
    await writeFile(path.join(distDir, 'media', 'bad-art.webp'), Buffer.from('RIFF0000WEBP'));
    await writeFile(path.join(distDir, 'media', 'alex-audio.mp3'), Buffer.alloc(1024, 3));
    await writeFile(path.join(distDir, 'media', 'empty-audio.mp3'), Buffer.alloc(0));

    // Add narrative with living artwork stripped and txt transcript
    await writeFile(
      path.join(dataDir, 'narratives.yaml'),
      serializeNarrativesYaml([
        {
          id: 'nar_alex_txt',
          slug: 'alex-txt-bio',
          title: 'Life of Alex Garcia',
          kind: 'biography',
          subject_person_id: 'p_alex',
          summary: 'Narrated biography.',
          person_ids: ['p_alex'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Alex Garcia walked the harbor.',
          extensions: {
            narrative_audio: {
              file: '/media/alex-audio.mp3',
              duration_seconds: 120,
              artwork_file: '/media/zhang-living.jpg',
              transcript_text: 'Alex Garcia walked the harbor.',
            },
          },
        },
        {
          id: 'nar_empty_audio',
          slug: 'empty-audio-bio',
          title: 'Empty Audio Bio',
          kind: 'biography',
          subject_person_id: 'p_alex',
          summary: 'Should be skipped.',
          person_ids: ['p_alex'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'No audio bytes.',
          extensions: {
            narrative_audio: {
              file: '/media/empty-audio.mp3',
              duration_seconds: 60,
            },
          },
        },
        {
          id: 'nar_unsafe_audio',
          slug: 'unsafe-audio-bio',
          title: 'Unsafe Audio Bio',
          kind: 'biography',
          subject_person_id: 'p_alex',
          summary: 'Should be skipped.',
          person_ids: ['p_alex'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Traversal key.',
          extensions: {
            narrative_audio: {
              file: '../secret.mp3',
              duration_seconds: 60,
            },
          },
        },
      ]),
      'utf8'
    );

    await mkdir(path.join(distDir, 'stories'), { recursive: true });
    // Eligible documentary with living and non-raster chapter artwork stripped
    await writeFile(
      path.join(distDir, 'stories', 'alex-doc.story.json'),
      JSON.stringify({
        schemaVersion: 1,
        format: 'documentary',
        id: 'story_alex_doc',
        slug: 'alex-doc',
        title: 'Alex Garcia Documentary',
        summary: 'Narrated biography.',
        personId: 'p_alex',
        audio: {
          asset: '/media/alex-audio.mp3',
          durationMs: 120_000,
        },
        citations: [],
        beats: [
          {
            id: 'b1',
            title: 'Opening',
            startMs: 0,
            durationMs: 30_000,
            narration: 'Alex Garcia arrives.',
            caption: 'Start',
            media: { asset: '/media/zhang-living.jpg', alt: 'Blocked' },
            citationIds: [],
          },
          {
            id: 'b2',
            title: 'Second',
            startMs: 30_000,
            durationMs: 30_000,
            narration: 'Non-raster art chapter.',
            caption: 'Later',
            media: { asset: '/media/bad-art.webp', alt: 'WebP' },
            citationIds: [],
          },
          {
            id: 'b3',
            title: 'Third',
            startMs: 60_000,
            durationMs: 30_000,
            narration: 'Valid JPEG chapter.',
            caption: 'Final',
            media: { asset: '/media/alex-ep.jpg', alt: 'Valid' },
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
      rasterizeSvg: async () => TINY_PNG,
    });

    expect(result.podcastFeedWritten).toBe(true);
    const rss = await readFile(path.join(distDir, 'podcast.xml'), 'utf8');
    expect(rss).toContain('alex-audio.mp3');
    expect(rss).toContain('length="1024"');
    expect(rss).not.toContain('zhang-living.jpg');
    expect(rss).not.toContain('empty-audio.mp3');
    expect(rss).not.toContain('secret.mp3');

    const chaptersRaw = await readFile(
      path.join(distDir, 'podcast', 'chapters', 'story_alex_doc.json'),
      'utf8'
    );
    expect(chaptersRaw).not.toContain('zhang-living.jpg');
    expect(chaptersRaw).not.toContain('bad-art.webp');
    expect(chaptersRaw).toContain('alex-ep.jpg');
  });

  it('prefers explicit --data YAML directory over existing dist/data/archive.json', async () => {
    const dir = await makeTempDir('kinloom-prerender-explicit-data-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(path.join(distDir, 'data', 'archive.json'), '{not-even-parsed', 'utf8');

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => TINY_PNG,
    });
    expect(result.source).toBe('yaml');
  });

  it('skips reading documents linked to living media items present in a compiled bundle', async () => {
    const dir = await makeTempDir('kinloom-prerender-bundle-media-reading-');
    const { distDir, configPath } = await writeEmptyDataDir(dir);
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(
      path.join(distDir, 'data', 'archive.json'),
      JSON.stringify({
        meta: {
          build_mode: 'private',
          generated_at: '2026-12-09T12:00:00Z',
          version: '1.0.0',
          counts: {
            people: 1,
            living_redacted: 0,
            events: 0,
            residence_spans: 0,
            places: 0,
            sources: 1,
            media: 1,
          },
        },
        people: [
          {
            id: 'p_sidney_living',
            slug: 'sidney-living',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            birth_edtf: '1991',
            death_edtf: '',
            birth_year: 1991,
            death_year: null,
            event_count: 0,
            media_count: 1,
            is_living: true,
            primary_place_id: null,
            portrait_url: null,
            sex: 'U',
            lineage_group: 'descendant',
            alt_names: [],
          },
        ],
        places: [],
        place_ancestors: {},
        events: [],
        sources: [{ id: 'src_living_media', source_type: 'other', citation: 'Private record' }],
        kinship: [],
        media: [
          {
            id: 'med_living_src',
            kind: 'document_scan',
            person_id: 'p_sidney_living',
            source_id: 'src_living_media',
            file: '/media/private-scan.jpg',
            caption: 'Private scan',
          },
        ],
        narratives: [],
        residence_spans: [],
      }),
      'utf8'
    );
    await writeFile(
      path.join(distDir, 'data', 'readings.json'),
      JSON.stringify({
        version: 1,
        documents: {
          src_living_media: {
            source_id: 'src_living_media',
            title: 'Benign Record Title',
            author: 'Clerk',
            provenance: 'Archive',
            pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Neutral text.' }],
          },
        },
        event_page_map: {},
      }),
      'utf8'
    );

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => TINY_PNG,
    });
    expect(result.source).toBe('bundle');
    expect(result.readingRoutesWritten).toBe(0);
    expect(await exists(path.join(distDir, 'evidence', 'src_living_media', 'index.html'))).toBe(false);
  });

  it('skips reading documents linked to living media items in YAML mode using raw media', async () => {
    const dir = await makeTempDir('kinloom-prerender-yaml-media-reading-');
    const { dataDir, distDir, configPath } = await writeEmptyDataDir(dir);
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      serializePeopleYaml([
        {
          id: 'p_sidney_living',
          slug: 'sidney-living',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1991',
          death_edtf: '',
          is_living: true,
          portrait_url: null,
          sex: 'U',
          lineage_group: 'descendant',
          alt_names: [],
        },
        {
          id: 'p_alex_deceased',
          slug: 'alex-garcia',
          full_name: 'Alex Garcia',
          given_name: 'Alex',
          surname: 'Garcia',
          birth_edtf: '1880',
          death_edtf: '1950',
          is_living: false,
          portrait_url: null,
          sex: 'M',
          lineage_group: 'ancestor',
          alt_names: [],
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'sources.yaml'),
      serializeSourcesYaml([
        { id: 'src_living_yaml_media', source_type: 'other', citation: 'Private record' },
        { id: 'src_deceased_yaml', source_type: 'other', citation: 'Historical ledger' },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'media.yaml'),
      serializeMediaYaml([
        {
          id: 'med_living_yaml_src',
          kind: 'document_scan',
          person_id: 'p_sidney_living',
          source_id: 'src_living_yaml_media',
          file: '/media/private-yaml-scan.jpg',
          caption: 'Private YAML scan',
        },
        {
          id: 'med_deceased_yaml_src',
          kind: 'document_scan',
          person_id: 'p_alex_deceased',
          source_id: 'src_deceased_yaml',
          file: '/media/historical-ledger.jpg',
          caption: 'Historical ledger scan',
        },
      ]),
      'utf8'
    );
    await mkdir(path.join(distDir, 'data'), { recursive: true });
    await writeFile(
      path.join(distDir, 'data', 'readings.json'),
      JSON.stringify({
        version: 1,
        documents: {
          src_living_yaml_media: {
            source_id: 'src_living_yaml_media',
            title: 'Benign Record Title',
            author: 'Clerk',
            provenance: 'Archive',
            pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Neutral text.' }],
          },
          src_deceased_yaml: {
            source_id: 'src_deceased_yaml',
            title: 'Historical Ledger',
            author: 'Archivist',
            provenance: 'County Archive',
            pages: [{ page: 1, label: 'Page 1', file: 'p2.txt', text: 'Historical entry.' }],
          },
        },
        event_page_map: {},
      }),
      'utf8'
    );

    const result = await runPrerenderStaticCommand({
      cwd: dir,
      distDir: 'dist',
      dataDir,
      configPath,
      referenceYear: 2026,
      rasterizeSvg: async () => TINY_PNG,
    });
    expect(result.source).toBe('yaml');
    expect(result.readingRoutesWritten).toBe(1);
    expect(await exists(path.join(distDir, 'evidence', 'src_living_yaml_media', 'index.html'))).toBe(false);
    expect(await exists(path.join(distDir, 'evidence', 'src_deceased_yaml', 'index.html'))).toBe(true);
  });
});
