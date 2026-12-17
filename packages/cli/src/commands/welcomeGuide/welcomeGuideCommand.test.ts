import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../cli/runCli.js';
import {
  patchSpaIndexHtmlForLoopback,
  pickFeaturedDeceasedPerson,
  preparePublicWelcomeArchive,
  startWelcomeGuideLoopbackServer,
} from './loopbackServer.js';
import type { BoundingBox } from './types.js';
import {
  countPdfPages,
  defaultWelcomeGuideBrowserFactory,
  formatWelcomeGuideSummary,
  resolveLocator,
  runWelcomeGuideCommand,
  type WelcomeGuideBrowserHandle,
  type WelcomeGuideLocatorHandle,
  type WelcomeGuidePageHandle,
} from './welcomeGuideCommand.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeBlankPng(width = 2160, height = 1440): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 245, g: 239, b: 226, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

const VALID_THREE_PAGE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Pages /Count 3 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n4 0 obj << /Type /Page >> endobj\n%%EOF\n',
  'latin1'
);

interface FakeBrowserOptions {
  readonly boxByQuery?: Readonly<Record<string, BoundingBox | null>>;
  readonly countByQuery?: Readonly<Record<string, number>>;
  readonly consoleErrorOnUrl?: RegExp | undefined;
  readonly pageErrorOnUrl?: RegExp | undefined;
  readonly pdfBuffer?: Buffer | undefined;
  readonly injectedHtmlLeak?: string | undefined;
}

function createFakeBrowser(rawPng: Buffer, opts: FakeBrowserOptions = {}): WelcomeGuideBrowserHandle {
  let lastRouteCount = 0;

  const makeLocator = (key: string): WelcomeGuideLocatorHandle => {
    const loc: WelcomeGuideLocatorHandle = {
      async waitFor() {},
      async scrollIntoViewIfNeeded() {},
      async fill() {},
      async click() {},
      async boundingBox() {
        if (opts.boxByQuery && key in opts.boxByQuery) {
          return opts.boxByQuery[key] ?? null;
        }
        return { x: 180, y: 180, width: 180, height: 42 };
      },
      async isVisible() {
        return true;
      },
      async count() {
        if (opts.countByQuery && key in opts.countByQuery) {
          return opts.countByQuery[key]!;
        }
        return 1;
      },
      nth() {
        return loc;
      },
      first() {
        return loc;
      },
    };
    return loc;
  };

  return {
    async newContext(ctxOpts) {
      const width = (ctxOpts?.viewport?.width ?? 1080) * (ctxOpts?.deviceScaleFactor ?? 2);
      const height = (ctxOpts?.viewport?.height ?? 720) * (ctxOpts?.deviceScaleFactor ?? 2);
      const resizedPng =
        width === 2160 && height === 1440
          ? rawPng
          : await sharp(rawPng).resize(width, height).png().toBuffer();

      return {
        async newPage(): Promise<WelcomeGuidePageHandle> {
          const consoleHandlers: Array<(msg: { type(): string; text(): string }) => void> = [];
          const pageErrorHandlers: Array<(err: Error) => void> = [];
          let routeHandler:
            | ((route: {
                request(): { url(): string; resourceType(): string };
                continue(): Promise<void>;
                fulfill(response: { status: number; contentType?: string; body: string }): Promise<void>;
              }) => Promise<void>)
            | undefined;

          return {
            async goto(url) {
              if (routeHandler && lastRouteCount === 0) {
                lastRouteCount += 1;
                await routeHandler({
                  request: () => ({ url: () => url, resourceType: () => 'document' }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
                await routeHandler({
                  request: () => ({
                    url: () => 'https://fonts.googleapis.com/css2',
                    resourceType: () => 'stylesheet',
                  }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
                await routeHandler({
                  request: () => ({
                    url: () => 'https://cdn.example.com/pixel.txt',
                    resourceType: () => 'fetch',
                  }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
              }
              if (opts.consoleErrorOnUrl?.test(url)) {
                for (const h of consoleHandlers) {
                  h({ type: () => 'log', text: () => 'Ignored info log' });
                  h({ type: () => 'error', text: () => 'Simulated 500 error' });
                }
              }
              if (opts.pageErrorOnUrl?.test(url)) {
                for (const h of pageErrorHandlers) {
                  h(new Error('Simulated uncaught runtime error'));
                }
              }
            },
            async setContent() {},
            getByRole(role, options) {
              return makeLocator(`role:${role}:${String(options?.name ?? '')}`);
            },
            locator(selector, options) {
              return makeLocator(`css:${selector}:${String(options?.hasText ?? '')}`);
            },
            async screenshot() {
              return new Uint8Array(resizedPng);
            },
            async pdf() {
              return new Uint8Array(opts.pdfBuffer ?? VALID_THREE_PAGE_PDF);
            },
            async evaluate() {
              return undefined as never;
            },
            on(event: 'console' | 'pageerror', handler: unknown) {
              if (event === 'console') {
                consoleHandlers.push(handler as (msg: { type(): string; text(): string }) => void);
              } else {
                pageErrorHandlers.push(handler as (err: Error) => void);
              }
            },
            async route(_pattern, handler) {
              routeHandler = handler;
            },
            async close() {},
          };
        },
        async close() {},
      };
    },
    async close() {},
  };
}

describe('loopbackServer and public archive preparation', () => {
  it('patches SPA index.html cleanly without duplicating meta tags', () => {
    const raw =
      '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader" /></head><body></body></html>';
    const patched = patchSpaIndexHtmlForLoopback(raw);
    expect(patched).not.toContain('fonts.googleapis.com');
    expect(patched).toContain('name="kinloom-backend" content="http"');
    expect(patched).toContain('name="kinloom-all-plugins" content="true"');
    expect(patchSpaIndexHtmlForLoopback(patched)).toBe(patched);

    const headless = patchSpaIndexHtmlForLoopback('<div>no head</div>');
    expect(headless).toContain('name="kinloom-backend"');
  });

  it('compiles local data strictly in public mode and extracts living-person names for leak checks', async () => {
    const repoDir = await makeTempDir('kinloom-wg-repo-');
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'media'), { recursive: true });
    await writeFile(path.join(repoDir, 'media', 'clara-portrait.jpg'), Buffer.from('jpeg-stub'));
    await writeFile(path.join(repoDir, 'media', 'living-secret.jpg'), Buffer.from('secret-stub'));

    await writeFile(
      path.join(repoDir, 'kinloom.config.yaml'),
      `site:
  title: Alder Synthetic Archive
  familyName: Alder Family
  gedcomSourceName: ALDER_TEST
  canonicalUrl: https://archive.example.com
theme:
  accent: "#7A4612"
privacy:
  livingCutoffYears: 101
  referenceYear: 2026
`,
      'utf8'
    );

    await writeFile(
      path.join(repoDir, 'data', 'people.yaml'),
      `- id: p_clara
  slug: clara-alder
  full_name: Clara Alder
  given_name: Clara
  surname: Alder
  alt_names: []
  sex: F
  is_living: false
  lineage_group: pivot_ancestor
  birth_edtf: "1890-05-01"
  death_edtf: "1968-10-12"
  portrait_url: /media/clara-portrait.jpg
- id: p_sidney
  slug: sidney-jones
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  alt_names: []
  sex: X
  is_living: true
  lineage_group: descendant
  birth_edtf: "1995-03-14"
  portrait_url: null
`,
      'utf8'
    );

    await writeFile(
      path.join(repoDir, 'data', 'media.yaml'),
      `- id: m_clara_scan
  kind: document_scan
  file: media/clara-portrait.jpg
  thumb_file: clara-thumb.jpg
  caption: Sample record scan
  person_ids:
    - p_clara
`,
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'data', 'places.yaml'),
      `- id: pl_alder_town
  slug: alder-town
  name: Alder Town
  full_name: Alder Town, Ohio
  place_type: town
  parent_id: null
  lat: 40.0
  lng: -83.0
  photo_url: /media/alder-town.jpg
`,
      'utf8'
    );
    await writeFile(
      path.join(repoDir, 'data', 'events.yaml'),
      `- id: ev_alder_birth
  title: Birth of Clara Alder
  scope: personal
  event_kind: residence_anchor
  category: life_milestone
  edtf_date: "1890-05-01"
  place_id: pl_alder_town
  summary: Born in Alder Town.
  photo_url: /media/alder-birth.jpg
  participants:
    - person_id: p_clara
      role: principal
`,
      'utf8'
    );

    const prepared = preparePublicWelcomeArchive(repoDir);
    expect(prepared.siteConfig.site.title).toBe('Alder Synthetic Archive');
    expect(prepared.featuredPerson.slug).toBe('clara-alder');
    expect(prepared.livingNames).toContain('Sidney Jones');
    expect(prepared.publicBundle.people.some((p) => p.full_name === 'Sidney Jones')).toBe(false);
    expect(prepared.allowedMediaPaths.has('clara-portrait.jpg')).toBe(true);
    expect(prepared.allowedMediaPaths.has('media/clara-thumb.jpg')).toBe(true);
    expect(prepared.allowedMediaPaths.has('alder-town.jpg')).toBe(true);
    expect(prepared.allowedMediaPaths.has('alder-birth.jpg')).toBe(true);
    expect(prepared.allowedMediaPaths.has('living-secret.jpg')).toBe(false);

    // Fallback repo with no data/ directory uses synthetic Alder archive, honoring optional kinloom.config.yaml.
    const emptyDir = await makeTempDir('kinloom-wg-empty-');
    const fallback = preparePublicWelcomeArchive(emptyDir);
    expect(fallback.featuredPerson.slug).toBe('clara-alder');

    await writeFile(
      path.join(emptyDir, 'kinloom.config.yaml'),
      `site:\n  title: Custom Empty Archive\n  familyName: Alder Family\n  gedcomSourceName: CUSTOM\n`,
      'utf8'
    );
    expect(preparePublicWelcomeArchive(emptyDir).siteConfig.site.title).toBe('Custom Empty Archive');

    // Scoring prefers ancestor with narrative and portrait over plain descendant.
    const scoredBundle = {
      ...fallback.publicBundle,
      people: [
        { ...fallback.publicBundle.people[0]!, id: 'p_plain', slug: 'plain', lineage_group: 'descendant' },
        {
          ...fallback.publicBundle.people[0]!,
          id: 'p_anc',
          slug: 'ancestor-with-portrait',
          lineage_group: 'ancestor',
        },
      ],
      media: [
        {
          id: 'm_port',
          kind: 'portrait' as const,
          file: 'media/anc.jpg',
          thumb_file: 'media/anc-thumb.jpg',
          caption: 'Portrait',
          person_ids: ['p_anc'],
          event_ids: [],
          place_ids: [],
          source_ids: [],
        },
      ],
      narratives: [
        {
          id: 'n_anc',
          slug: 'anc-bio',
          title: 'Bio',
          body_md: 'Story',
          person_ids: ['p_anc'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      ],
    };
    expect(pickFeaturedDeceasedPerson(scoredBundle).slug).toBe('ancestor-with-portrait');

    // Bundle with zero deceased people throws clearly.
    expect(() =>
      pickFeaturedDeceasedPerson({
        ...prepared.publicBundle,
        people: prepared.publicBundle.people.map((p) => ({ ...p, is_living: true })),
      })
    ).toThrow(/no deceased people/);
  });

  it('serves all loopback endpoints, blocks living media, and rejects missing dist/index.html', async () => {
    const repoDir = await makeTempDir('kinloom-wg-srv-');
    const distDir = path.join(repoDir, 'dist');
    const mediaDir = path.join(repoDir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    await writeFile(path.join(mediaDir, 'clara.jpg'), Buffer.from('public-img'));
    await writeFile(path.join(mediaDir, 'living.jpg'), Buffer.from('private-img'));

    const baseArchive = preparePublicWelcomeArchive(repoDir);
    const archive = {
      ...baseArchive,
      allowedMediaPaths: new Set(['clara.jpg', 'media/clara.jpg']),
      mediaSearchDirs: [mediaDir],
    };

    await expect(startWelcomeGuideLoopbackServer({ distDir, archive })).rejects.toThrow(
      /Built SPA index\.html not found/
    );

    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(
      path.join(distDir, 'index.html'),
      '<html><head></head><body><div id="root"></div></body></html>'
    );
    await writeFile(path.join(distDir, 'app.js'), 'console.log("ok");');
    await writeFile(path.join(distDir, 'data.bin'), Buffer.from([1, 2, 3]));

    const server = await startWelcomeGuideLoopbackServer({ distDir, archive });
    try {
      expect(server.getAuthState()).toBe('invite-gate');

      const authAnon = await fetch(`${server.origin}/api/auth/me`);
      expect(authAnon.status).toBe(200);
      expect(((await authAnon.json()) as { session: { authenticated: boolean } }).session.authenticated).toBe(
        false
      );

      const bundle401 = await fetch(`${server.origin}/api/bundle`);
      expect(bundle401.status).toBe(401);

      const inviteRes = await fetch(`${server.origin}/api/auth/invite/demo-family-pass/preview`);
      expect(inviteRes.status).toBe(200);
      expect(((await inviteRes.json()) as { status: string }).status).toBe('active');

      const magicRes = await fetch(`${server.origin}/api/auth/magic-link/request`, {
        method: 'POST',
        body: JSON.stringify({ email: 'relative@example.com' }),
      });
      expect(magicRes.status).toBe(200);
      expect(server.getMagicLinkRequestCount()).toBe(1);

      const magicAlias = await fetch(`${server.origin}/api/auth/magic-link`, {
        method: 'POST',
        body: JSON.stringify({ email: 'relative@example.com' }),
      });
      expect(magicAlias.status).toBe(200);
      expect(server.getMagicLinkRequestCount()).toBe(2);

      server.setAuthState('authenticated');
      const bundle200 = await fetch(`${server.origin}/api/bundle`);
      expect(bundle200.status).toBe(200);

      for (const okPath of [
        '/api/bootstrap',
        '/api/site-config',
        '/api/auth/me',
        '/api/auth/me/onboarding',
        '/api/pronunciations',
        '/api/plugins/book-publishing/prebuilt',
        '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior',
        '/api/observability/config',
        '/api/observability/page-visits',
        '/api/observability/page-visits?kind=person&slug=clara-alder',
        '/api/open-finance/summary',
        '/api/plugins/recipes/by-person/p_clara_alder',
        '/api/plugins/recipes',
        '/api/plugins/observability-stats/status',
        '/data/archive.json',
        '/media/clara.jpg',
        '/app.js',
        '/data.bin',
        '/person/clara-alder',
      ]) {
        const res = await fetch(`${server.origin}${okPath}`);
        expect(res.status, `Expected 200 for ${okPath}`).toBe(200);
      }

      const beaconRes = await fetch(`${server.origin}/api/observability/page-visits/beacon`, {
        method: 'POST',
        body: '{}',
      });
      expect(beaconRes.status).toBe(204);

      const obsPost = await fetch(`${server.origin}/api/plugins/observability-stats/ping`, {
        method: 'POST',
      });
      expect(obsPost.status).toBe(200);

      expect((await fetch(`${server.origin}/media/living.jpg`)).status).toBe(404);
      expect((await fetch(`${server.origin}/media/..%2Findex.html`)).status).toBe(404);
      expect((await fetch(`${server.origin}/api/nonexistent`)).status).toBe(404);
      const narrativeAudioRes = await fetch(`${server.origin}/api/plugins/narrative-audio/status`);
      expect(narrativeAudioRes.status).toBe(200);
      expect(await narrativeAudioRes.json()).toEqual({ enabled: false, tracks: [] });
    } finally {
      await server.close();
    }
  });

  it('resolves archive-media directories, falls back missing deceased thumbnails to local originals, handles R2-only public assets, and blocks living media', async () => {
    const repoDir = await makeTempDir('kinloom-wg-thumbs-');
    const distDir = path.join(repoDir, 'dist');
    const archivePhotosDir = path.join(repoDir, 'archive-media', 'media', 'photos');
    const audioDir = path.join(repoDir, 'audio');
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    fs.mkdirSync(archivePhotosDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });

    await writeFile(
      path.join(distDir, 'index.html'),
      '<html><head></head><body><div id="root"></div></body></html>'
    );
    await writeFile(path.join(archivePhotosDir, 'clara-alder-portrait.jpg'), Buffer.from('clara-full-jpg'));
    await writeFile(path.join(archivePhotosDir, 'arthur-alder-portrait.png'), Buffer.from('arthur-full-png'));
    await writeFile(path.join(archivePhotosDir, 'living-secret.jpg'), Buffer.from('living-private-jpg'));
    await writeFile(path.join(audioDir, 'clara-name.mp3'), Buffer.from('clara-mp3-bytes'));

    await writeFile(
      path.join(repoDir, 'data', 'people.yaml'),
      `- id: p_clara
  slug: clara-alder
  full_name: Clara Alder
  given_name: Clara
  surname: Alder
  alt_names: []
  sex: F
  is_living: false
  lineage_group: pivot_ancestor
  birth_edtf: "1890-05-01"
  death_edtf: "1968-10-12"
  portrait_url: /media/photos/clara-alder-portrait.jpg
  thumb_url: /media/thumbs/clara-thumb-hash.webp
  pronunciation:
    phonetic: KLAHR-uh AWL-der
    audio_url: /audio/clara-name.mp3
- id: p_arthur
  slug: arthur-alder
  full_name: Arthur Alder
  given_name: Arthur
  surname: Alder
  alt_names: []
  sex: M
  is_living: false
  lineage_group: ancestor
  birth_edtf: "1865-02-10"
  death_edtf: "1940-09-04"
  portrait_url: null
  thumb_url: /media/thumbs/arthur-alder-portrait.webp
  pronunciation:
    phonetic: AR-thur AWL-der
    audio_url: /media/audio/arthur-r2-only.mp3
- id: p_sidney
  slug: sidney-jones
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  alt_names: []
  sex: X
  is_living: true
  lineage_group: descendant
  birth_edtf: "1995-03-14"
  portrait_url: /media/photos/living-secret.jpg
  thumb_url: /media/thumbs/living-secret.webp
`,
      'utf8'
    );

    await writeFile(
      path.join(repoDir, 'data', 'media.yaml'),
      `- id: m_clara_suffix_thumb
  kind: portrait
  file: /media/photos/clara-alder-portrait.jpg
  thumb_file: /media/photos/clara-alder-portrait.jpg.thumb.webp
  caption: Suffix thumbnail fixture
  person_ids:
    - p_clara
- id: m_r2_only_scan
  kind: document_scan
  file: /media/scans/r2-only-deed.jpg
  caption: R2-only scan fixture
  person_ids:
    - p_clara
- id: m_r2_only_pdf
  kind: document_scan
  file: /media/scans/r2-only-packet.pdf
  caption: R2-only PDF fixture
  person_ids:
    - p_clara
`,
      'utf8'
    );

    const archive = preparePublicWelcomeArchive(repoDir);
    const server = await startWelcomeGuideLoopbackServer({
      distDir,
      archive,
      initialAuthState: 'authenticated',
    });
    try {
      // 1. Direct file inside archive-media/media/photos/
      const directRes = await fetch(`${server.origin}/media/photos/clara-alder-portrait.jpg`);
      expect(directRes.status).toBe(200);
      expect(await directRes.text()).toBe('clara-full-jpg');

      // 2. Missing local /media/thumbs/<hash>.webp falls back via thumbFallbackPaths to portrait_url
      const mappedThumbRes = await fetch(`${server.origin}/media/thumbs/clara-thumb-hash.webp`);
      expect(mappedThumbRes.status).toBe(200);
      expect(await mappedThumbRes.text()).toBe('clara-full-jpg');

      // 3. Missing local /media/thumbs/<stem>.webp falls back by stem across archive-media/media/photos/
      const stemThumbRes = await fetch(`${server.origin}/media/thumbs/arthur-alder-portrait.webp`);
      expect(stemThumbRes.status).toBe(200);
      expect(await stemThumbRes.text()).toBe('arthur-full-png');

      // 4. Missing .thumb.webp suffix resolves to matching local original
      const archiveWithoutMap = { ...archive, thumbFallbackPaths: new Map<string, string>() };
      const suffixServer = await startWelcomeGuideLoopbackServer({
        distDir,
        archive: archiveWithoutMap,
        initialAuthState: 'authenticated',
      });
      try {
        const suffixRes = await fetch(
          `${suffixServer.origin}/media/photos/clara-alder-portrait.jpg.thumb.webp`
        );
        expect(suffixRes.status).toBe(200);
        expect(await suffixRes.text()).toBe('clara-full-jpg');
      } finally {
        await suffixServer.close();
      }

      // 5. Local /audio/ file for deceased pronunciation serves cleanly
      const audioRes = await fetch(`${server.origin}/audio/clara-name.mp3`);
      expect(audioRes.status).toBe(200);
      expect(await audioRes.text()).toBe('clara-mp3-bytes');

      // 6. R2-only allowed deceased image and audio serve clean placeholders without 404 console errors
      const r2ImgRes = await fetch(`${server.origin}/media/scans/r2-only-deed.jpg`);
      expect(r2ImgRes.status).toBe(200);
      expect(r2ImgRes.headers.get('content-type')).toBe('image/png');

      const r2AudioRes = await fetch(`${server.origin}/media/audio/arthur-r2-only.mp3`);
      expect(r2AudioRes.status).toBe(200);
      expect(r2AudioRes.headers.get('content-type')).toBe('audio/wav');

      // 7. Non-image/non-audio missing file still returns 404
      expect((await fetch(`${server.origin}/media/scans/r2-only-packet.pdf`)).status).toBe(404);

      // 8. Living-person media and living-person thumbnails ALWAYS return 404
      expect((await fetch(`${server.origin}/media/photos/living-secret.jpg`)).status).toBe(404);
      expect((await fetch(`${server.origin}/media/thumbs/living-secret.webp`)).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('supports optional --person selection for deceased ancestors and fails closed for living or unknown slugs', async () => {
    const repoDir = await makeTempDir('kinloom-wg-person-');
    const distDir = path.join(repoDir, 'dist');
    const outDir = path.join(repoDir, 'out');
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html><head></head><body></body></html>');

    await writeFile(
      path.join(repoDir, 'data', 'people.yaml'),
      `- id: p_clara
  slug: clara-alder
  full_name: Clara Alder
  given_name: Clara
  surname: Alder
  alt_names: []
  sex: F
  is_living: false
  lineage_group: pivot_ancestor
  birth_edtf: "1890-05-01"
  death_edtf: "1968-10-12"
- id: p_arthur
  slug: arthur-alder
  full_name: Arthur Alder
  given_name: Arthur
  surname: Alder
  alt_names: []
  sex: M
  is_living: false
  lineage_group: ancestor
  birth_edtf: "1865-02-10"
  death_edtf: "1940-09-04"
- id: p_sidney
  slug: sidney-jones
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  alt_names: []
  sex: X
  is_living: true
  lineage_group: descendant
  birth_edtf: "1995-03-14"
`,
      'utf8'
    );

    // Direct preparation selects requested deceased ancestor
    const selected = preparePublicWelcomeArchive(repoDir, { personSlug: 'arthur-alder' });
    expect(selected.featuredPerson.slug).toBe('arthur-alder');
    expect(selected.featuredPerson.full_name).toBe('Arthur Alder');

    // Fails closed when given a living person's slug
    expect(() => preparePublicWelcomeArchive(repoDir, { personSlug: 'sidney-jones' })).toThrow(
      /Cannot showcase living person "sidney-jones"/
    );

    // Fails closed when given an unknown slug
    expect(() => preparePublicWelcomeArchive(repoDir, { personSlug: 'nonexistent-person' })).toThrow(
      /Deceased ancestor "nonexistent-person" was not found/
    );

    // Synthetic fallback archive also respects personSlug
    const emptyDir = await makeTempDir('kinloom-wg-person-empty-');
    expect(preparePublicWelcomeArchive(emptyDir, { personSlug: 'arthur-alder' }).featuredPerson.slug).toBe(
      'arthur-alder'
    );
    expect(() => preparePublicWelcomeArchive(emptyDir, { personSlug: 'missing-slug' })).toThrow(
      /was not found/
    );

    // CLI --person selects deceased ancestor end-to-end
    const rawPng = await makeBlankPng();
    const jsonLines: string[] = [];
    const okExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        outDir,
        '--person',
        'arthur-alder',
        '--no-books',
        '--json',
      ],
      {
        cwd: repoDir,
        io: { stdout: (l) => jsonLines.push(l), stderr: () => {} },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(okExit).toBe(0);
    const parsed = JSON.parse(jsonLines.join('\n')) as { ok: boolean; featuredPersonSlug: string };
    expect(parsed.ok).toBe(true);
    expect(parsed.featuredPersonSlug).toBe('arthur-alder');

    // CLI --person rejects living person with non-zero exit code
    const errLines: string[] = [];
    const livingExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        path.join(repoDir, 'out-living'),
        '--person',
        'sidney-jones',
      ],
      {
        cwd: repoDir,
        io: { stdout: () => {}, stderr: (l) => errLines.push(l) },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(livingExit).toBe(1);
    expect(errLines.join('\n')).toContain('Cannot showcase living person');
  });
});

describe('welcomeGuideCommand and CLI integration', () => {
  it('counts PDF pages accurately and handles missing Playwright cleanly', async () => {
    expect(countPdfPages(VALID_THREE_PAGE_PDF)).toBe(3);
    expect(countPdfPages(Buffer.from('not a pdf'))).toBe(0);
    expect(countPdfPages(Buffer.from('%PDF-1.4\n%%EOF\n'))).toBe(0);

    await expect(
      defaultWelcomeGuideBrowserFactory(async () => {
        throw new Error('missing');
      })
    ).rejects.toThrow(/requires optional `playwright-core`/);

    const fakeHandle = createFakeBrowser(await makeBlankPng(64, 64));
    const launched = await defaultWelcomeGuideBrowserFactory(async (name) => {
      if (name === 'playwright-core') {
        return { notChromium: true };
      }
      if (name === 'playwright') {
        return { chromium: { executablePath: () => '/nonexistent', launch: async () => fakeHandle } };
      }
      throw new Error('not found');
    });
    expect(launched).toBe(fakeHandle);

    await expect(
      defaultWelcomeGuideBrowserFactory(async () => ({ chromium: { launch: 'not-a-fn' } }))
    ).rejects.toThrow(/requires optional/);
  });

  it('runs welcome-guide end-to-end via CLI and fails closed on missing targets, console errors, and leaks', async () => {
    const repoDir = await makeTempDir('kinloom-wg-e2e-');
    const distDir = path.join(repoDir, 'dist');
    const outDir = path.join(repoDir, 'out');
    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html><head></head><body></body></html>');

    const rawPng = await makeBlankPng();

    // 1. CLI --help exits 0
    const helpLines: string[] = [];
    const helpExit = await runCli(['welcome-guide', '--help'], {
      cwd: repoDir,
      io: { stdout: (l) => helpLines.push(l), stderr: () => {} },
    });
    expect(helpExit).toBe(0);
    expect(helpLines.join('\n')).toContain('Usage: kinloom welcome-guide');

    // 2. CLI invalid --timeout-ms exits 2
    const errLines: string[] = [];
    const badArgExit = await runCli(['welcome-guide', '--timeout-ms', 'abc'], {
      cwd: repoDir,
      io: { stdout: () => {}, stderr: (l) => errLines.push(l) },
    });
    expect(badArgExit).toBe(2);

    // 3. Full happy path via runCli with --json and --keep-screenshots
    const jsonLines: string[] = [];
    const okStderr: string[] = [];
    const okExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        outDir,
        '--site-url',
        'https://archive.example.com',
        '--steward',
        'Alex Garcia',
        '--keep-screenshots',
        '--check',
        '--json',
      ],
      {
        cwd: repoDir,
        io: { stdout: (l) => jsonLines.push(l), stderr: (l) => okStderr.push(l) },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(okExit, `stdout=${jsonLines.join('\n')}\nstderr=${okStderr.join('\n')}`).toBe(0);
    const parsedReport = JSON.parse(jsonLines.join('\n')) as {
      ok: boolean;
      stepsVerified: number;
      screensVerified: number;
      pdfPages: number;
      htmlPath: string;
      pdfPath: string;
    };
    expect(parsedReport.ok).toBe(true);
    expect(parsedReport.stepsVerified).toBe(5);
    expect(parsedReport.screensVerified).toBe(6);
    expect(parsedReport.pdfPages).toBe(3);
    expect(fs.existsSync(parsedReport.htmlPath)).toBe(true);
    expect(fs.existsSync(parsedReport.pdfPath)).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'screenshots', 'step-1-invite-landing.png'))).toBe(true);

    // 4. Optional Google link missing still passes; required button missing fails closed (exit 1)
    const optionalPass = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-opt'),
      includeBooks: false,
      browserFactory: async () =>
        createFakeBrowser(rawPng, {
          countByQuery: { 'role:link:/(?:Sign in|Continue) with Google/i': 0 },
        }),
    });
    expect(optionalPass.ok).toBe(true);
    expect(optionalPass.report.screensVerified).toBe(5);

    const failTextLines: string[] = [];
    const failExit = await runCli(
      ['welcome-guide', '--repo', repoDir, '--out', path.join(repoDir, 'out-fail'), '--no-books'],
      {
        cwd: repoDir,
        io: { stdout: (l) => failTextLines.push(l), stderr: () => {} },
        welcomeGuideBrowserFactory: async () =>
          createFakeBrowser(rawPng, {
            countByQuery: { 'role:button:/^Send sign-in link$/i': 0 },
            consoleErrorOnUrl: /\/person\//,
            pageErrorOnUrl: /\/tree/,
          }),
      }
    );
    expect(failExit).toBe(1);
    expect(failTextLines.join('\n')).toContain('Family Welcome Guide: FAIL');
    expect(failTextLines.join('\n')).toContain('Missing required UI control');
    expect(failTextLines.join('\n')).toContain('Console errors:');

    // 5. Missing bounding box and empty PDF fail closed
    const badPdfResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-badpdf'),
      includeBooks: false,
      browserFactory: async () =>
        createFakeBrowser(rawPng, {
          boxByQuery: { 'role:button:/^Fit$/i': null },
          pdfBuffer: Buffer.from('broken'),
        }),
    });
    expect(badPdfResult.ok).toBe(false);
    expect(badPdfResult.report.failedSteps.some((f) => f.reason.includes('bounding box'))).toBe(true);
    expect(badPdfResult.report.failedSteps.some((f) => f.stepId === 'pdf-output')).toBe(true);

    // 6. Living-person name leak blocks writing HTML/PDF
    const leakResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-leak'),
      steward: 'Sidney Jones',
      includeBooks: false,
      prepareArchive: (dir) => ({
        ...preparePublicWelcomeArchive(dir),
        livingNames: ['Sidney Jones'],
      }),
      browserFactory: async () => createFakeBrowser(rawPng),
    });
    expect(leakResult.ok).toBe(false);
    expect(leakResult.report.livingLeaks).toEqual(['Sidney Jones']);
    expect(leakResult.report.htmlPath).toBeNull();
    expect(formatWelcomeGuideSummary(leakResult.report)).toContain('Living-person leaks: Sidney Jones');

    // 7. Default examples/demo/dist fallback, indexed locator, and non-Error throw handling
    const monoRepoDir = await makeTempDir('kinloom-wg-mono-');
    const demoDistDir = path.join(monoRepoDir, 'examples', 'demo', 'dist');
    fs.mkdirSync(demoDistDir, { recursive: true });
    await writeFile(path.join(demoDistDir, 'index.html'), '<html><head></head><body></body></html>');

    const fakePage = await (await createFakeBrowser(rawPng).newContext()).newPage();
    expect(resolveLocator(fakePage, { kind: 'css', selector: 'h1', index: 0 })).toBeDefined();

    const nonErrorStepResult = await runWelcomeGuideCommand({
      repoDir: monoRepoDir,
      outDir: path.join(monoRepoDir, 'out-nonerr'),
      steps: [
        {
          stepNumber: 1,
          id: 'failing-step',
          title: 'Failing Step',
          summary: 'Triggers string rejection.',
          screens: [
            {
              id: 'screen-fail',
              caption: 'Fail',
              route: '/',
              authState: 'authenticated',
              viewport: { width: 1080, height: 720, deviceScaleFactor: 2 },
              waitFor: { kind: 'css', selector: 'h1', index: 0 },
              callouts: [
                {
                  number: 1,
                  label: 'Heading',
                  detail: 'Main heading',
                  locator: { kind: 'css', selector: 'h1', index: 0 },
                },
              ],
            },
          ],
        },
      ],
      browserFactory: async () => ({
        async newContext() {
          return {
            async newPage() {
              const p = await (await createFakeBrowser(rawPng).newContext()).newPage();
              return {
                ...p,
                async goto() {
                  throw 'string-rejection';
                },
              };
            },
            async close() {},
          };
        },
        async close() {},
      }),
    });
    expect(nonErrorStepResult.ok).toBe(false);
    expect(nonErrorStepResult.report.failedSteps[0]?.reason).toBe('string-rejection');

    // Missing dist dir throws clearly when resolving default dist path
    const missingDistRepo = await makeTempDir('kinloom-wg-nodist-');
    await expect(
      runWelcomeGuideCommand({
        repoDir: missingDistRepo,
        outDir: path.join(missingDistRepo, 'out'),
        browserFactory: async () => createFakeBrowser(rawPng),
      })
    ).rejects.toThrow(/Built SPA index\.html not found/);
  });
});
