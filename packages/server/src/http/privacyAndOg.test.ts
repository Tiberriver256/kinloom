import {
  type AssetHandler,
  asRevisionId,
  asSha256Hex,
  type Place,
  parseKinloomConfig,
  type RawPerson,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts, InMemoryOgImageCache } from '../adapters/inMemory.js';
import { createSharpOgImageRasterizer } from '../adapters/sharpOgRasterizer.js';
import { sha256Hex } from '../crypto.js';
import { InMemoryRecipesRepository } from '../plugins/recipes/inMemoryRecipesRepository.js';
import { createRecipesServerPlugin } from '../plugins/recipes/serverPlugin.js';
import type { OgImageCache, OgImageRasterizer } from './pluginLifecycle.js';
import { createKinloomServer } from './router.js';
import {
  handleDynamicOgRequest,
  MAX_OG_VIGNETTE_BYTES,
  PRIVATE_OG_CACHE_CONTROL,
  PUBLIC_OG_CACHE_CONTROL,
  resolveVignetteDataUri,
} from './routes/privacyAndOgRoutes.js';
import { PROD_SESSION_COOKIE_NAME, signSessionToken } from './session.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

// Minimal valid 1x1 PNG (67 bytes) for synthetic portraits and fallback assets.
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const WORKER_SPA_INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Family Archive</title>
    <meta name="description" content="Generic placeholder" />
    <meta property="og:title" content="Old Title" />
    <meta name="twitter:card" content="summary" />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

function createStubAssetHandler(options?: { includeOgDefault?: boolean }): AssetHandler {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/og-default.png' && options?.includeOgDefault !== false) {
        return new Response(request.method === 'HEAD' ? null : new Uint8Array(TINY_PNG_BYTES).buffer, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response(request.method === 'HEAD' ? null : WORKER_SPA_INDEX_HTML, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  };
}

function makeDynamicOgSiteConfig(dynamicOg = true) {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    brand: { dynamicOg },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

function hasPngMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_MAGIC.length) {
    return false;
  }
  return PNG_MAGIC.every((b, idx) => bytes[idx] === b);
}

describe('portable /privacy, /og/*.png, and HTML head rewriting on createKinloomServer', () => {
  const origin = 'https://archive.example.test';
  const sessionSecret = '0123456789abcdef0123456789abcdef';

  const deceased: RawPerson = {
    id: 'per_arthur_alder',
    slug: 'arthur-alder',
    full_name: 'Arthur Alder',
    given_name: 'Arthur',
    surname: 'Alder',
    alt_names: [],
    sex: 'M',
    birth_edtf: '1842',
    death_edtf: '1918',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'alder',
    has_primary_source: true,
    portrait_url: '/media/arthur-portrait.png',
    thumb_url: '/media/arthur-thumb.png',
  };

  const living: RawPerson = {
    id: 'per_jordan_alder',
    slug: 'jordan-alder',
    full_name: 'Jordan Alder',
    given_name: 'Jordan',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1990-06-15',
    death_edtf: '',
    is_living: true,
    lineage_group: 'descendant',
    branch: 'alder',
    has_primary_source: false,
    portrait_url: '/media/arthur-portrait.png',
    thumb_url: '/media/arthur-thumb.png',
  };

  const harborPlace: Place = {
    id: 'plc_harbor_ohio',
    slug: 'harbor-ohio',
    name: 'Harbor',
    full_name: 'Harbor, Ohio',
    place_type: 'town',
    parent_id: null,
    lat: 41.5,
    lng: -81.7,
    summary: 'Historic lakefront settlement of the Alder family.',
    photo_url: '/media/harbor-photo.png',
  };

  async function seedArchive(ports: ReturnType<typeof createInMemoryServerPorts>) {
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deceased.id,
          slug: deceased.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deceased),
        },
        {
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(living),
        },
        {
          entity_type: 'place',
          entity_id: harborPlace.id,
          slug: harborPlace.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed harbor place',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(harborPlace),
        },
      ],
    });
    const pngSha = await sha256Hex(TINY_PNG_BYTES);
    await ports.mediaStore.put({
      key: 'media/arthur-thumb.png',
      body: new Uint8Array(TINY_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await ports.mediaStore.put({
      key: 'media/harbor-photo.png',
      body: new Uint8Array(TINY_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
  }

  it('serves GET and HEAD /privacy unauthenticated with security headers and untouched title', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({ siteConfig, ports, sessionSecret, mode: 'private' });

    const res = await server.fetch(new Request(`${origin}/privacy`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
    const html = await res.text();
    expect(html).toContain('<title>Privacy Policy | Alder Family Archive</title>');
    expect(html).toContain('zero advertisements');

    const headRes = await server.fetch(new Request(`${origin}/privacy/`, { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');
  });

  it('enforces private-mode gate: blocks unauthenticated /og/* entity/view cards with 403 and emits generic site HTML head', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);
    expect(await ports.repository.getHeadRevisionId()).toBe(asRevisionId(3));

    const capturedSvgs: string[] = [];
    const rasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg) {
        capturedSvgs.push(svg);
        return TINY_PNG_BYTES;
      },
    };
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: rasterizer,
      },
      sessionSecret,
      mode: 'private',
    });

    // /og/site.png stays public even on private archives
    const siteOg = await server.fetch(new Request(`${origin}/og/site.png`));
    expect(siteOg.status).toBe(200);
    expect(siteOg.headers.get('content-type')).toBe('image/png');
    expect(hasPngMagicBytes(new Uint8Array(await siteOg.arrayBuffer()))).toBe(true);

    // Unauthenticated entity & view routes must return 403 with private, no-store and zero entity leaks
    for (const path of [
      `/og/person/${deceased.id}.png`,
      `/og/place/${harborPlace.id}.png`,
      '/og/tree.png',
      '/og/map.png',
      '/og/kinship.png',
    ]) {
      const res = await server.fetch(new Request(`${origin}${path}`));
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
      const body = await res.text();
      expect(body).not.toContain('Arthur Alder');
      expect(body).not.toContain('1842');
      expect(body).not.toContain('Harbor');
    }

    // Legacy .svg routes must return 404 on private archives (never bypass private gate)
    for (const legacyPath of [
      `/og/person/${deceased.id}.svg`,
      `/og/place/${harborPlace.id}.svg`,
      '/og/site.svg',
    ]) {
      const legacyRes = await server.fetch(new Request(`${origin}${legacyPath}`));
      expect(legacyRes.status).toBe(404);
      expect(legacyRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    }

    // Unauthenticated HTML /person/:id on private archive must NOT query entities or leak entity metadata
    getEntitySpy.mockClear();
    const htmlRes = await server.fetch(new Request(`${origin}/person/${deceased.id}`));
    expect(htmlRes.status).toBe(200);
    expect(getEntitySpy).not.toHaveBeenCalled();
    const html = await htmlRes.text();
    expect(html).toContain('<title>Alder Family Archive</title>');
    expect(html).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(html).not.toContain('Arthur Alder');
    expect(html).not.toContain('1842');
    expect(html).not.toContain('<title>Family Archive</title>');

    // Authenticated user on private archive receives card with private, no-store and does NOT write to shared cache
    await ports.repository.upsertUser({
      email: 'viewer@archive.example.test',
      display_name: 'Archive Viewer',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const sessionToken = await signSessionToken({
      secret: sessionSecret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'viewer@archive.example.test',
        display_name: 'Archive Viewer',
        role: 'editor',
      },
    });
    ports.ogImageCache.clear();
    const authedOg = await server.fetch(
      new Request(`${origin}/og/person/${deceased.id}.png`, {
        headers: { cookie: `${PROD_SESSION_COOKIE_NAME}=${sessionToken}` },
      })
    );
    expect(authedOg.status).toBe(200);
    expect(authedOg.headers.get('content-type')).toBe('image/png');
    expect(authedOg.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(ports.ogImageCache.size).toBe(0);
    expect(capturedSvgs.at(-1)).toContain('Arthur Alder');
  });

  it('rewrites HTML head tags and rasterizes cached PNGs with portrait embedding on public archives', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const sharpRasterizer = createSharpOgImageRasterizer();
    const capturedSvgs: string[] = [];
    const countingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg, opts) {
        capturedSvgs.push(svg);
        return sharpRasterizer.rasterizeSvgToPng(svg, opts);
      },
    };

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: countingRasterizer,
      },
      sessionSecret,
      mode: 'public',
    });

    // HTML <head> rewriting for deceased person
    const personHtmlRes = await server.fetch(new Request(`${origin}/person/${deceased.id}`));
    expect(personHtmlRes.status).toBe(200);
    const personHtml = await personHtmlRes.text();
    expect(personHtml).toContain('<title>Arthur Alder (1842–1918) | Alder Family Archive</title>');
    expect(personHtml).toContain('property="og:type" content="profile"');
    expect(personHtml).toContain(`property="og:url" content="${origin}/person/${deceased.id}"`);
    expect(personHtml).toContain(`property="og:image" content="${origin}/og/person/${deceased.id}.png"`);
    expect(personHtml).toContain('property="og:image:type" content="image/png"');
    expect(personHtml).toContain('property="og:image:width" content="1200"');
    expect(personHtml).toContain('property="og:image:height" content="630"');
    expect(personHtml).toContain('name="twitter:card" content="summary_large_image"');
    // Duplicate tags stripped
    expect(personHtml.match(/<title>/g)).toHaveLength(1);
    expect(personHtml).not.toContain('Old Title');
    expect(personHtml).not.toContain('Generic placeholder');

    // HTML <head> rewriting for living person must redact completely
    const livingHtmlRes = await server.fetch(new Request(`${origin}/person/${living.id}`));
    const livingHtml = await livingHtmlRes.text();
    expect(livingHtml).toContain('<title>Alder Family Archive</title>');
    expect(livingHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(livingHtml).not.toContain('Jordan');
    expect(livingHtml).not.toContain('1990');

    // HTML <head> rewriting for place, tree, map, kinship, and root
    const placeHtml = await (await server.fetch(new Request(`${origin}/place/${harborPlace.id}`))).text();
    expect(placeHtml).toContain('<title>Harbor, Ohio | Alder Family Archive</title>');
    expect(placeHtml).toContain(`property="og:image" content="${origin}/og/place/${harborPlace.id}.png"`);

    for (const [routePath, expectedImage] of [
      ['/', '/og/site.png'],
      ['/tree', '/og/tree.png'],
      ['/map', '/og/map.png'],
      ['/kinship', '/og/kinship.png'],
    ] as const) {
      const html = await (await server.fetch(new Request(`${origin}${routePath}`))).text();
      expect(html).toContain(`property="og:image" content="${origin}${expectedImage}"`);
      expect(html).toContain('property="og:image:type" content="image/png"');
    }

    // Deceased person PNG card embeds portrait and returns valid PNG bytes
    const deceasedPngRes = await server.fetch(new Request(`${origin}/og/person/${deceased.id}.png`));
    expect(deceasedPngRes.status).toBe(200);
    expect(deceasedPngRes.headers.get('content-type')).toBe('image/png');
    expect(deceasedPngRes.headers.get('cache-control')).toBe(PUBLIC_OG_CACHE_CONTROL);
    expect(deceasedPngRes.headers.get('x-kinloom-og-cache')).toBe('miss');
    const deceasedPngBytes = new Uint8Array(await deceasedPngRes.arrayBuffer());
    expect(hasPngMagicBytes(deceasedPngBytes)).toBe(true);
    expect(capturedSvgs[0]).toContain('Arthur Alder');
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');

    // Second request hits cache without invoking rasterizer again
    const countBeforeHit = capturedSvgs.length;
    const cachedRes = await server.fetch(new Request(`${origin}/og/person/${deceased.id}.png`));
    expect(cachedRes.status).toBe(200);
    expect(cachedRes.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(capturedSvgs.length).toBe(countBeforeHit);

    // Living person PNG card falls back to generic site card with zero living info or portrait
    const livingPngRes = await server.fetch(new Request(`${origin}/og/person/${living.id}.png`));
    expect(livingPngRes.status).toBe(200);
    expect(hasPngMagicBytes(new Uint8Array(await livingPngRes.arrayBuffer()))).toBe(true);
    const livingSvg = capturedSvgs.at(-1) ?? '';
    expect(livingSvg).toContain('Alder Family Archive');
    expect(livingSvg).not.toContain('Jordan');
    expect(livingSvg).not.toContain('1990');
    expect(livingSvg).not.toContain('data:image/png;base64,');

    // Place, tree, map, kinship, and site PNG endpoints all return valid PNGs
    for (const ogPath of [
      `/og/place/${harborPlace.id}.png`,
      '/og/tree.png',
      '/og/map.png',
      '/og/kinship.png',
      '/og/site.png',
    ]) {
      const res = await server.fetch(new Request(`${origin}${ogPath}`));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(hasPngMagicBytes(new Uint8Array(await res.arrayBuffer()))).toBe(true);
    }

    // Legacy .svg paths redirect to .png on public archives
    const legacyRedirect = await server.fetch(new Request(`${origin}/og/person/${deceased.id}.svg`));
    expect(legacyRedirect.status).toBe(301);
    expect(legacyRedirect.headers.get('location')).toBe(`/og/person/${deceased.id}.png`);
  });

  it('blocks SSRF, invalid keys, mismatched magic bytes, and oversized portraits in resolveVignetteDataUri', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);

    // Store a spoofed PNG (actually text bytes) and an oversized PNG (> 512 KiB)
    const fakeBytes = new TextEncoder().encode('not-a-real-png');
    await ports.mediaStore.put({
      key: 'media/spoofed.png',
      body: fakeBytes.buffer,
      contentType: 'image/png',
      sha256: await sha256Hex(fakeBytes),
    });
    const oversized = new Uint8Array(MAX_OG_VIGNETTE_BYTES + 16);
    oversized.set(PNG_MAGIC, 0);
    await ports.mediaStore.put({
      key: 'media/oversized.png',
      body: oversized.buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('0'.repeat(64)),
    });

    expect(
      await resolveVignetteDataUri('https://evil.example/portrait.png', ports.mediaStore)
    ).toBeUndefined();
    expect(
      await resolveVignetteDataUri('http://169.254.169.254/latest/meta-data', ports.mediaStore)
    ).toBeUndefined();
    expect(await resolveVignetteDataUri('//evil.example/a.png', ports.mediaStore)).toBeUndefined();
    expect(await resolveVignetteDataUri('/media/../secret.png', ports.mediaStore)).toBeUndefined();
    expect(await resolveVignetteDataUri('/media/spoofed.png', ports.mediaStore)).toBeUndefined();
    expect(await resolveVignetteDataUri('/media/oversized.png', ports.mediaStore)).toBeUndefined();
    expect(await resolveVignetteDataUri('/media/missing.png', ports.mediaStore)).toBeUndefined();
  });

  it('degrades gracefully to /og-default.png when ogImageRasterizer is absent or throws', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);

    // 1. No rasterizer configured, assetHandler has /og-default.png -> serves static PNG
    const serverWithoutRasterizer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler({ includeOgDefault: true }),
      },
      sessionSecret,
      mode: 'public',
    });
    const fallbackRes = await serverWithoutRasterizer.fetch(new Request(`${origin}/og/site.png`));
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get('content-type')).toBe('image/png');
    expect(hasPngMagicBytes(new Uint8Array(await fallbackRes.arrayBuffer()))).toBe(true);

    // 2. Rasterizer throws and no assetHandler -> redirects cleanly to /og-default.png (never 500 or raw SVG)
    const failingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng() {
        throw new Error('WASM OOM');
      },
    };
    const serverWithFailingRasterizer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        ogImageCache: new InMemoryOgImageCache(),
        ogImageRasterizer: failingRasterizer,
      },
      sessionSecret,
      mode: 'public',
    });
    const redirectRes = await serverWithFailingRasterizer.fetch(new Request(`${origin}/og/tree.png`));
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('location')).toBe('/og-default.png');
  });

  it('covers ogHeadRewrite helpers, HEAD requests, missing/slug place lookups, and cache error tolerance', async () => {
    const { hasPrivateArchiveViewerAccess, parseOgHtmlRoute, toAbsoluteOriginUrl } = await import(
      './ogHeadRewrite.js'
    );
    const { handleDynamicOgRequest } = await import('./routes/privacyAndOgRoutes.js');

    expect(
      hasPrivateArchiveViewerAccess({
        kind: 'agent',
        token_id: 'tok_1',
        label: 'Batch Agent',
        scope: 'write_batch',
      })
    ).toBe(true);
    expect(
      hasPrivateArchiveViewerAccess({
        kind: 'agent',
        token_id: 'tok_2',
        label: 'Backup Agent',
        scope: 'read_backup',
      })
    ).toBe(true);
    expect(
      hasPrivateArchiveViewerAccess({
        kind: 'anonymous',
      })
    ).toBe(false);

    expect(parseOgHtmlRoute('/tree///')).toEqual({ kind: 'tree' });
    expect(parseOgHtmlRoute('/person/%E0%A4%A')).toEqual({ kind: 'person', id: '%E0%A4%A' });
    expect(parseOgHtmlRoute('/unmapped/sub/path')).toBeNull();
    expect(toAbsoluteOriginUrl('https://archive.example', 'https://cdn.example/og.png')).toBe(
      'https://cdn.example/og.png'
    );
    expect(toAbsoluteOriginUrl('https://archive.example', 'og/site.png')).toBe(
      'https://archive.example/og/site.png'
    );

    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const waitUntilPromises: Promise<unknown>[] = [];
    const failingCache = {
      async get() {
        throw new Error('cache read failed');
      },
      async put() {
        throw new Error('cache write failed');
      },
    };
    const stubRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng() {
        return new Uint8Array(PNG_MAGIC);
      },
    };

    // Missing place falls back to site card SVG and tolerates cache errors + HEAD requests
    const headRes = await handleDynamicOgRequest({
      pathname: '/og/place/plc_missing.png',
      headOnly: true,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      ogImageRasterizer: stubRasterizer,
      ogImageCache: failingCache,
      waitUntil(promise) {
        waitUntilPromises.push(promise);
      },
    });
    expect(headRes?.status).toBe(200);
    expect(headRes?.headers.get('content-type')).toBe('image/png');
    expect((await headRes!.arrayBuffer()).byteLength).toBe(0);

    // Legacy .svg redirects across all route kinds in public mode
    for (const [svgPath, expectedPng] of [
      ['/og/site.svg', '/og/site.png'],
      ['/og/tree.svg', '/og/tree.png'],
      ['/og/map.svg', '/og/map.png'],
      ['/og/kinship.svg', '/og/kinship.png'],
      ['/og/place/plc_1.svg', '/og/place/plc_1.png'],
    ] as const) {
      const redirectRes = await handleDynamicOgRequest({
        pathname: svgPath,
        headOnly: false,
        isSecure: true,
        mode: 'public',
        siteConfig,
        repository: ports.repository,
        ogImageRasterizer: stubRasterizer,
      });
      expect(redirectRes?.status).toBe(301);
      expect(redirectRes?.headers.get('location')).toBe(expectedPng);
    }

    // Invalid percent-encoding in person ID falls back safely without throwing
    const badPercentRes = await handleDynamicOgRequest({
      pathname: '/og/person/%E0%A4%A.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      ogImageRasterizer: stubRasterizer,
    });
    expect(badPercentRes?.status).toBe(200);

    // Fallback when assetHandler returns non-PNG or throws -> 302 redirect to /og-default.png
    const nonPngFallback = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      assetHandler: {
        async fetch() {
          return new Response('not png', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        },
      },
    });
    expect(nonPngFallback?.status).toBe(302);
    expect(nonPngFallback?.headers.get('location')).toBe('/og-default.png');

    const throwingFallback = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      assetHandler: {
        async fetch() {
          throw new Error('asset fetch failed');
        },
      },
    });
    expect(throwingFallback?.status).toBe(302);
    expect(throwingFallback?.headers.get('location')).toBe('/og-default.png');

    // Slug lookup for deceased person and place
    const slugPerson = {
      id: 'per_slug_test',
      slug: 'slug-ancestor',
      full_name: 'Slug Ancestor',
      given_name: 'Slug',
      surname: 'Ancestor',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1850',
      death_edtf: '1920',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    };
    const slugPlace = {
      id: 'plc_slug_test',
      slug: 'slug-village',
      name: 'Slug Village',
      full_name: 'Slug Village, Oregon',
      place_type: 'town',
      parent_id: null,
      lat: 44.5,
      lng: -123.2,
      summary: 'Historic settlement',
    };
    const slugRepo = {
      async getEntity() {
        return null;
      },
      async getEntityBySlug(type: string, slug: string) {
        if (type === 'person' && slug === 'slug-ancestor') {
          return { data: slugPerson, deleted_at: null } as never;
        }
        if (type === 'place' && slug === 'slug-village') {
          return { data: slugPlace, deleted_at: null } as never;
        }
        return null;
      },
    };
    const svgsRendered: string[] = [];
    const capturingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg) {
        svgsRendered.push(svg);
        return new Uint8Array(PNG_MAGIC);
      },
    };
    const slugPersonRes = await handleDynamicOgRequest({
      pathname: '/og/person/slug-ancestor.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: slugRepo,
      ogImageRasterizer: capturingRasterizer,
    });
    expect(slugPersonRes?.status).toBe(200);
    expect(svgsRendered[0]).toContain('Slug Ancestor');

    const slugPlaceRes = await handleDynamicOgRequest({
      pathname: '/og/place/slug-village.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: slugRepo,
      ogImageRasterizer: capturingRasterizer,
    });
    expect(slugPlaceRes?.status).toBe(200);
    expect(svgsRendered[1]).toContain('Slug Village, Oregon');

    // resolveVignetteDataUri stream overflow, empty chunk, and disallowed mime
    const streamLimitStore = {
      async get(key: string) {
        if (key === 'media/oversized-stream.png') {
          return {
            key,
            contentType: 'image/png',
            sizeBytes: 10,
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array(0));
                controller.enqueue(new Uint8Array(32));
                controller.close();
              },
            }),
          };
        }
        if (key === 'media/bad-mime.svg') {
          return {
            key,
            contentType: 'image/svg+xml',
            sizeBytes: 10,
            body: new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3]));
                controller.close();
              },
            }),
          };
        }
        return null;
      },
      async put() {},
      async delete() {},
      async head() {
        return { exists: false };
      },
    };
    expect(await resolveVignetteDataUri('/media/oversized-stream.png', streamLimitStore, 16)).toBeUndefined();
    expect(await resolveVignetteDataUri('bad-mime.svg', streamLimitStore, 1024)).toBeUndefined();
    expect(await resolveVignetteDataUri('../escape.png', streamLimitStore, 1024)).toBeUndefined();

    // Exercise default dimensions in createSharpOgImageRasterizer
    const sharpDefault = await createSharpOgImageRasterizer().rasterizeSvgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#fff"/></svg>'
    );
    expect(PNG_MAGIC.every((b, idx) => sharpDefault[idx] === b)).toBe(true);
  });

  it('rewrites HTML head in linear time without polynomial ReDoS on adversarial inputs', async () => {
    const { rewriteHtmlHeadWithOgTags } = await import('./ogHeadRewrite.js');
    const injected = '    <title>New Title</title>';

    // Adversarial repetition of tabs (previously triggered O(N^2) backtracking in TITLE_TAG_PATTERN)
    const manyTabsHtml = `<head>${'\t'.repeat(40_000)}x</head>`;
    const t0 = performance.now();
    const rewrittenTabs = rewriteHtmlHeadWithOgTags(manyTabsHtml, injected);
    const elapsedTabsMs = performance.now() - t0;
    expect(rewrittenTabs).toContain('<title>New Title</title>');
    expect(elapsedTabsMs).toBeLessThan(500);

    // Adversarial unclosed tags
    expect(rewriteHtmlHeadWithOgTags('<head>'.repeat(5_000), injected)).toBe('<head>'.repeat(5_000));
    expect(rewriteHtmlHeadWithOgTags(`<head>${'<title>'.repeat(5_000)}</head>`, injected)).toContain(
      injected
    );
    expect(rewriteHtmlHeadWithOgTags(`<head>${'<meta '.repeat(5_000)}</head>`, injected)).toContain(injected);

    // Edge cases: <header> before <head>, whitespace before >, CRLF, unquoted/single-quoted/boolean meta attrs
    const edgeHtml = [
      '<header>ignored</header>',
      '<HEAD data-x="1">',
      '\t<TITLE>Old</TITLE>\t\r\n',
      "  <meta data-flag property = 'og:title' content='Old' />\r\n",
      '  <meta name=description content=Old>',
      '  <meta name="twitter:card" content="summary">',
      '  <meta name="viewport" content="width=device-width">',
      '  <meta property="og:unterminated',
      '  <title unclosed',
      '</headx>',
      '</head   >',
    ].join('\n');
    const rewrittenEdge = rewriteHtmlHeadWithOgTags(edgeHtml, injected);
    expect(rewrittenEdge).toContain('<meta name="viewport" content="width=device-width">');
    expect(rewrittenEdge).toContain('<title>New Title</title>');
    expect(rewrittenEdge).not.toContain('<TITLE>Old</TITLE>');
    expect(rewrittenEdge).not.toContain("property = 'og:title'");
    expect(rewrittenEdge).not.toContain('name=description');
    expect(rewrittenEdge).not.toContain('name="twitter:card"');

    // Unclosed <head opening tag
    expect(rewriteHtmlHeadWithOgTags('<head', injected)).toBe('<head');
  });

  it('derives og:url and og:image from spec.canonicalUrl behind preview or proxy domains', async () => {
    const { resolveRouteHeadTagsBlock } = await import('./ogHeadRewrite.js');
    const configWithCanonical = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Creek Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        canonicalUrl: 'https://archive.example.org/app',
      },
      brand: { dynamicOg: true },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    const ports = createInMemoryServerPorts(configWithCanonical);
    await seedArchive(ports);

    const publicTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://preview-123.workers.dev/person/${deceased.id}`),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: configWithCanonical,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(publicTags).toContain(
      `<meta property="og:url" content="https://archive.example.org/person/${deceased.id}" />`
    );
    expect(publicTags).toContain(
      `<meta property="og:image" content="https://archive.example.org/og/person/${deceased.id}.png" />`
    );
    expect(publicTags).toContain(
      `<meta name="twitter:image" content="https://archive.example.org/og/person/${deceased.id}.png" />`
    );

    const privateAnonTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://preview-123.workers.dev/person/${deceased.id}`),
      mode: 'private',
      principal: { kind: 'anonymous' },
      siteConfig: configWithCanonical,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(privateAnonTags).toContain(
      `<meta property="og:url" content="https://archive.example.org/person/${deceased.id}" />`
    );
    expect(privateAnonTags).toContain(
      '<meta property="og:image" content="https://archive.example.org/og/site.png" />'
    );

    const malformedCanonicalConfig = {
      ...configWithCanonical,
      site: {
        ...configWithCanonical.site,
        canonicalUrl: 'not-a-valid-url',
      },
    };
    const fallbackTags = await resolveRouteHeadTagsBlock({
      url: new URL('https://preview-123.workers.dev/tree'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: malformedCanonicalConfig,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(fallbackTags).toContain(
      '<meta property="og:url" content="https://preview-123.workers.dev/tree" />'
    );
    expect(fallbackTags).toContain(
      '<meta property="og:image" content="https://preview-123.workers.dev/og/tree.png" />'
    );
  });

  it('forwards waitUntil through createDynamicOgRouteHandler to ogImageCache.get and ogImageCache.put', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const getWaitUntilCalls: boolean[] = [];
    const putWaitUntilCalls: boolean[] = [];
    const backing = new InMemoryOgImageCache();
    const spyCache: OgImageCache = {
      async get(cacheKey, options) {
        getWaitUntilCalls.push(typeof options?.waitUntil === 'function');
        return backing.get(cacheKey, options);
      },
      async put(cacheKey, pngBytes, options) {
        putWaitUntilCalls.push(typeof options?.waitUntil === 'function');
        await backing.put(cacheKey, pngBytes, options);
      },
    };

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        ogImageRasterizer: {
          async rasterizeSvgToPng() {
            return TINY_PNG_BYTES;
          },
        },
        ogImageCache: spyCache,
      },
      sessionSecret,
      mode: 'public',
    });

    const waitUntil = vi.fn();
    const res = await server.fetch(new Request(`${origin}/og/person/${deceased.id}.png`), {
      waitUntil,
    });
    expect(res.status).toBe(200);
    expect(getWaitUntilCalls).toEqual([true]);
    expect(putWaitUntilCalls).toEqual([true]);

    const treeRes = await server.fetch(new Request(`${origin}/og/tree.png`), {
      waitUntil,
    });
    expect(treeRes.status).toBe(200);
    expect(getWaitUntilCalls).toEqual([true, true]);
    expect(putWaitUntilCalls).toEqual([true, true]);
  });

  it('re-renders once without vignette when PNG exceeds 300 KiB and falls back on rasterize timeout', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const renderedSvgs: string[] = [];
    const oversizedPng = new Uint8Array(305 * 1024);
    oversizedPng.set(PNG_MAGIC, 0);

    const budgetRes = await handleDynamicOgRequest({
      pathname: `/og/person/${deceased.id}.png`,
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          renderedSvgs.push(svg);
          return svg.includes('<image ') ? oversizedPng : TINY_PNG_BYTES;
        },
      },
    });
    expect(budgetRes?.status).toBe(200);
    expect(renderedSvgs).toHaveLength(2);
    expect(renderedSvgs[0]).toContain('<image ');
    expect(renderedSvgs[1]).not.toContain('<image ');
    const budgetBytes = new Uint8Array(await budgetRes!.arrayBuffer());
    expect(budgetBytes.byteLength).toBe(TINY_PNG_BYTES.byteLength);

    // Timeout falls back cleanly to /og-default.png
    const timeoutRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      rasterizeTimeoutMs: 25,
      assetHandler: createStubAssetHandler(),
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return new Promise<Uint8Array>(() => {
            // Intentionally never settles to verify timeout fallback.
          });
        },
      },
    });
    expect(timeoutRes?.status).toBe(200);
    expect(timeoutRes?.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await timeoutRes!.arrayBuffer())).toEqual(TINY_PNG_BYTES);
  });

  it('rewrites HTML OG tags and renders 1200x630 PNG cards for stories, recipes, time, evidence, places, filtered explorer views, and unmapped routes', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const martha: RawPerson = {
      ...deceased,
      id: 'per_martha_alder',
      slug: 'martha-alder',
      full_name: 'Martha Alder',
      given_name: 'Martha',
      sex: 'F',
      birth_edtf: '1846',
      death_edtf: '1924',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: martha.id,
          slug: martha.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Martha Alder',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(martha),
        },
      ],
    });

    const recipesRepo = new InMemoryRecipesRepository();
    const deceasedRecipe = await recipesRepo.createRecipe({
      id: 'rec_cardamom',
      data: {
        slug: 'cardamom-rolls',
        title: 'Cardamom Farmhouse Rolls',
        summary: 'Sweet yeast rolls baked for winter holidays.',
        story_md: '',
        ingredients: [{ id: 'ing_1', quantity: '4', unit: 'cups', item: 'flour', note: '', group: '' }],
        steps: [{ id: 'stp_1', instruction: 'Bake until golden', note: '' }],
        prep_minutes: 30,
        cook_minutes: 20,
        servings: '12 rolls',
        course: 'bread',
        tags: ['holiday'],
        provenance_note: 'Copied from Martha ledger',
        source_era: '1910s',
        attributed_person_id: martha.id,
      },
      actor: { id: 'editor@archive.example.test', name: 'Editor' },
      nowIso: ports.clock.nowIso(),
    });
    const pngSha = await sha256Hex(TINY_PNG_BYTES);
    await ports.mediaStore.put({
      key: 'plugins/recipes/rec_cardamom/pho_cover.png',
      body: new Uint8Array(TINY_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await recipesRepo.addPhoto({
      id: 'pho_cover',
      recipe_id: deceasedRecipe.id,
      r2_key: 'plugins/recipes/rec_cardamom/pho_cover.png',
      mime_type: 'image/png',
      size_bytes: TINY_PNG_BYTES.byteLength,
      sha256: pngSha,
      width: 1,
      height: 1,
      orientation: 1,
      caption: 'Recipe card cover',
      card_side: 'front',
      sort_order: 0,
      set_cover: true,
      uploaded_by: { id: 'editor@archive.example.test', name: 'Editor' },
      nowIso: ports.clock.nowIso(),
    });

    await recipesRepo.createRecipe({
      id: 'rec_living',
      data: {
        slug: 'living-attributed-chili',
        title: 'Family Chili',
        summary: 'Test recipe attributed to a living person.',
        story_md: '',
        ingredients: [{ id: 'ing_2', quantity: '2', unit: 'cups', item: 'beans', note: '', group: '' }],
        steps: [{ id: 'stp_2', instruction: 'Simmer', note: '' }],
        prep_minutes: 15,
        cook_minutes: 45,
        servings: '6',
        course: 'main',
        tags: [],
        provenance_note: '',
        source_era: '',
        attributed_person_id: living.id,
      },
      actor: { id: 'editor@archive.example.test', name: 'Editor' },
      nowIso: ports.clock.nowIso(),
    });

    const recipesPlugin = createRecipesServerPlugin({ repository: recipesRepo });

    const deceasedStoryJson = JSON.stringify({
      schemaVersion: 1,
      id: 'story_harbor',
      slug: 'harbor-crossing',
      personId: deceased.id,
      title: 'The Harbor Crossing',
      summary: 'How Arthur Alder settled on Lake Erie.',
      format: 'scroll',
      citations: [],
      beats: [
        { id: 'b1', key: 'k1', title: 'Arrival', body: 'Arrived in 1868.', caption: '1868', citationIds: [] },
      ],
    });
    const livingStoryJson = JSON.stringify({
      schemaVersion: 1,
      id: 'story_living',
      slug: 'jordan-modern-story',
      personId: living.id,
      title: 'Jordan Today',
      summary: 'Private living person story.',
      format: 'scroll',
      citations: [],
      beats: [{ id: 'b1', key: 'k1', title: 'Today', body: 'Living.', caption: '2026', citationIds: [] }],
    });

    const storyAssetHandler: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const u = new URL(request.url);
        if (u.pathname === '/stories/harbor-crossing.story.json') {
          return new Response(deceasedStoryJson, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u.pathname === '/stories/jordan-modern-story.story.json') {
          return new Response(livingStoryJson, {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return createStubAssetHandler().fetch(request);
      },
    };

    const sharpRasterizer = createSharpOgImageRasterizer();
    const capturedSvgs: string[] = [];
    const capturingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg, opts) {
        capturedSvgs.push(svg);
        return sharpRasterizer.rasterizeSvgToPng(svg, opts);
      },
    };

    function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
    }

    const publicServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: storyAssetHandler,
        ogImageRasterizer: capturingRasterizer,
        plugins: [recipesPlugin],
      },
      sessionSecret,
      mode: 'public',
    });

    // 1. HTML head rewriting for all shareable routes in public mode
    const storyHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/harbor-crossing`))
    ).text();
    expect(storyHtml).toContain('<title>The Harbor Crossing | Alder Family Archive</title>');
    expect(storyHtml).toContain('property="og:type" content="article"');
    expect(storyHtml).toContain(`property="og:image" content="${origin}/og/story/harbor-crossing.png"`);

    const recipeHtml = await (
      await publicServer.fetch(new Request(`${origin}/recipes/cardamom-rolls`))
    ).text();
    expect(recipeHtml).toContain('<title>Cardamom Farmhouse Rolls | Alder Family Archive</title>');
    expect(recipeHtml).toContain('Martha Alder');
    expect(recipeHtml).toContain(`property="og:image" content="${origin}/og/recipe/cardamom-rolls.png"`);

    const timeHtml = await (
      await publicServer.fetch(new Request(`${origin}/time?year=1920&utm_source=chat`))
    ).text();
    expect(timeHtml).toContain('<title>Historical Snapshot 1920 | Alder Family Archive</title>');
    expect(timeHtml).toContain(`property="og:url" content="${origin}/time?year=1920"`);
    expect(timeHtml).toContain(`property="og:image" content="${origin}/og/time.png?year=1920"`);
    expect(timeHtml).not.toContain('utm_source');

    const evidenceHtml = await (
      await publicServer.fetch(new Request(`${origin}/evidence?tab=sources`))
    ).text();
    expect(evidenceHtml).toContain('<title>Evidence Registry — Sources | Alder Family Archive</title>');
    expect(evidenceHtml).toContain(`property="og:url" content="${origin}/evidence?tab=sources"`);
    expect(evidenceHtml).toContain(`property="og:image" content="${origin}/og/evidence.png?tab=sources"`);

    const placesHtml = await (await publicServer.fetch(new Request(`${origin}/places`))).text();
    expect(placesHtml).toContain('<title>Places | Alder Family Archive</title>');
    expect(placesHtml).toContain(`property="og:image" content="${origin}/og/places.png"`);

    const kinshipHtml = await (
      await publicServer.fetch(
        new Request(`${origin}/kinship?from=${deceased.slug}&to=${martha.slug}&extra=ignore`)
      )
    ).text();
    expect(kinshipHtml).toContain(
      '<title>Arthur Alder &amp; Martha Alder — Kinship | Alder Family Archive</title>'
    );
    expect(kinshipHtml).toContain(
      `property="og:url" content="${origin}/kinship?from=${deceased.slug}&amp;to=${martha.slug}"`
    );
    expect(kinshipHtml).not.toContain('extra=ignore');

    const treeHtml = await (
      await publicServer.fetch(new Request(`${origin}/tree?focus=${deceased.slug}`))
    ).text();
    expect(treeHtml).toContain('<title>Arthur Alder — Family Tree | Alder Family Archive</title>');
    expect(treeHtml).toContain(`property="og:url" content="${origin}/tree?focus=${deceased.slug}"`);
    expect(treeHtml).toContain(`property="og:image" content="${origin}/og/tree.png?focus=${deceased.slug}"`);

    const mapHtml = await (
      await publicServer.fetch(new Request(`${origin}/map?person=${deceased.slug}`))
    ).text();
    expect(mapHtml).toContain('<title>Arthur Alder — Migration Map | Alder Family Archive</title>');
    expect(mapHtml).toContain(`property="og:url" content="${origin}/map?person=${deceased.slug}"`);
    expect(mapHtml).toContain(`property="og:image" content="${origin}/og/map.png?person=${deceased.slug}"`);

    // 2. Unmapped HTML route falls back to rewritten site-level OG tags with absolute og:image URL
    const unmappedHtml = await (
      await publicServer.fetch(new Request(`${origin}/some/unmapped/route?foo=bar`))
    ).text();
    expect(unmappedHtml).toContain('<title>Alder Family Archive</title>');
    expect(unmappedHtml).toContain(`property="og:url" content="${origin}/some/unmapped/route"`);
    expect(unmappedHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(unmappedHtml).not.toContain('content="/og-default.png"');

    // 3. Living-person redaction across story, recipe, kinship, tree, and map
    const livingStoryHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/jordan-modern-story`))
    ).text();
    expect(livingStoryHtml).toContain('<title>Alder Family Archive</title>');
    expect(livingStoryHtml).not.toContain('Jordan');

    const livingRecipeHtml = await (
      await publicServer.fetch(new Request(`${origin}/recipes/living-attributed-chili`))
    ).text();
    expect(livingRecipeHtml).toContain('<title>Family Recipes | Alder Family Archive</title>');
    expect(livingRecipeHtml).not.toContain('Jordan');

    const livingKinshipHtml = await (
      await publicServer.fetch(new Request(`${origin}/kinship?from=${deceased.slug}&to=${living.slug}`))
    ).text();
    expect(livingKinshipHtml).toContain('<title>Kinship Finder | Alder Family Archive</title>');
    expect(livingKinshipHtml).toContain(`property="og:url" content="${origin}/kinship"`);
    expect(livingKinshipHtml).not.toContain('Jordan');

    const livingTreeHtml = await (
      await publicServer.fetch(new Request(`${origin}/tree?focus=${living.slug}`))
    ).text();
    expect(livingTreeHtml).toContain('<title>Family Tree | Alder Family Archive</title>');
    expect(livingTreeHtml).toContain(`property="og:url" content="${origin}/tree"`);
    expect(livingTreeHtml).not.toContain('Jordan');

    const livingMapHtml = await (
      await publicServer.fetch(new Request(`${origin}/map?person=${living.slug}`))
    ).text();
    expect(livingMapHtml).toContain('<title>Migration Map | Alder Family Archive</title>');
    expect(livingMapHtml).toContain(`property="og:url" content="${origin}/map"`);
    expect(livingMapHtml).not.toContain('Jordan');

    // 4. Dynamic 1200x630 PNG cards for all new endpoints and query states
    for (const ogUrl of [
      '/og/story/harbor-crossing.png',
      '/og/recipe/cardamom-rolls.png',
      '/og/time.png?year=1920',
      '/og/evidence.png?tab=sources',
      '/og/places.png',
      `/og/kinship.png?from=${deceased.slug}&to=${martha.slug}`,
      `/og/tree.png?focus=${deceased.slug}`,
      `/og/map.png?person=${deceased.slug}`,
    ]) {
      const res = await publicServer.fetch(new Request(`${origin}${ogUrl}`));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(hasPngMagicBytes(bytes)).toBe(true);
      expect(readPngDimensions(bytes)).toEqual({ width: 1200, height: 630 });
    }

    // Recipe card embeds local cover photo vignette
    const recipeSvg = capturedSvgs.find((s) => s.includes('Cardamom Farmhouse')) ?? '';
    expect(recipeSvg).toContain('data:image/png;base64,');

    // Living story and living-attributed recipe PNG cards fall back without living names or portraits
    const livingStoryPngRes = await publicServer.fetch(
      new Request(`${origin}/og/story/jordan-modern-story.png`)
    );
    expect(livingStoryPngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan');

    const livingRecipePngRes = await publicServer.fetch(
      new Request(`${origin}/og/recipe/living-attributed-chili.png`)
    );
    expect(livingRecipePngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan');
    expect(capturedSvgs.at(-1)).not.toContain('data:image/png;base64,');

    // 5. Cache key normalization & bounded length: unrecognized query params hit same cache key
    const cacheKeysSeen: string[] = [];
    const trackingBacking = new InMemoryOgImageCache();
    const trackingCache: OgImageCache = {
      async get(key, opts) {
        cacheKeysSeen.push(key);
        return trackingBacking.get(key, opts);
      },
      async put(key, bytes, opts) {
        await trackingBacking.put(key, bytes, opts);
      },
    };
    const cacheTestRes1 = await handleDynamicOgRequest({
      pathname: '/og/kinship.png',
      searchParams: new URLSearchParams(`from=${deceased.slug}&to=${martha.slug}&utm_source=abc`),
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      ogImageCache: trackingCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    const cacheTestRes2 = await handleDynamicOgRequest({
      pathname: '/og/kinship.png',
      searchParams: new URLSearchParams(`to=${martha.slug}&from=${deceased.slug}&noise=999`),
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      ogImageCache: trackingCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(cacheTestRes1?.headers.get('x-kinloom-og-cache')).toBe('miss');
    expect(cacheTestRes2?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(cacheKeysSeen[0]).toBe(cacheKeysSeen[1]);
    expect((cacheKeysSeen[0] ?? '').length).toBeLessThan(100);

    // 6. Recipe cover vignette falls back to vignette-free card when exceeding recommendedMaxBytes
    const oversizedRecipePng = new Uint8Array(305 * 1024);
    oversizedRecipePng.set(PNG_MAGIC, 0);
    const recipeSvgs: string[] = [];
    const recipeBudgetRes = await handleDynamicOgRequest({
      pathname: '/og/recipe/cardamom-rolls.png',
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      plugins: [recipesPlugin],
      ports: { ...ports, plugins: [recipesPlugin] },
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          recipeSvgs.push(svg);
          return svg.includes('<image ') ? oversizedRecipePng : TINY_PNG_BYTES;
        },
      },
    });
    expect(recipeBudgetRes?.status).toBe(200);
    expect(recipeSvgs).toHaveLength(2);
    expect(recipeSvgs[0]).toContain('<image ');
    expect(recipeSvgs[1]).not.toContain('<image ');

    // 7. Private mode fails closed for all new HTML routes and /og/*.png endpoints
    const privateServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: storyAssetHandler,
        ogImageRasterizer: {
          async rasterizeSvgToPng() {
            return TINY_PNG_BYTES;
          },
        },
        plugins: [recipesPlugin],
      },
      sessionSecret,
      mode: 'private',
    });

    const privateTimeHtml = await (await privateServer.fetch(new Request(`${origin}/time?year=1920`))).text();
    expect(privateTimeHtml).toContain('<title>Alder Family Archive</title>');
    expect(privateTimeHtml).toContain(`property="og:url" content="${origin}/time"`);
    expect(privateTimeHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(privateTimeHtml).not.toContain('1920');

    for (const gatedPath of [
      '/og/story/harbor-crossing.png',
      '/og/recipe/cardamom-rolls.png',
      '/og/time.png?year=1920',
      '/og/evidence.png?tab=sources',
      '/og/places.png',
      `/og/kinship.png?from=${deceased.slug}&to=${martha.slug}`,
      `/og/tree.png?focus=${deceased.slug}`,
    ]) {
      const res = await privateServer.fetch(new Request(`${origin}${gatedPath}`));
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    }
  });
});
