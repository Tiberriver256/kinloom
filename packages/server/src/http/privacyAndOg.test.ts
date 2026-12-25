import {
  type AssetHandler,
  asRevisionId,
  asSha256Hex,
  KINLOOM_OG_DIMENSIONS,
  type MediaItem,
  type MediaStore,
  type Place,
  parseKinloomConfig,
  type RawPerson,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts, InMemoryOgImageCache } from '../adapters/inMemory.js';
import { createSharpOgImageRasterizer } from '../adapters/sharpOgRasterizer.js';
import { sha256Hex } from '../crypto.js';
import { FixedClock } from '../index.js';
import { InMemoryRecipesRepository } from '../plugins/recipes/inMemoryRecipesRepository.js';
import { createRecipesServerPlugin } from '../plugins/recipes/serverPlugin.js';
import {
  bytesToBase64,
  MAX_OG_VIGNETTE_BYTES,
  resolveAssetVignetteDataUri,
  resolveVignetteDataUri,
} from '../services/ogImageHelpers.js';
import { parseOgHtmlRoute } from './ogHeadRewrite.js';
import {
  appendOgPreviewKeyToUrl,
  isWellFormedOgPreviewKey,
  resolveOgPreviewTargetForPath,
  serializeOgPreviewTarget,
  signOgPreviewKey,
  verifyOgPreviewKey,
} from './ogPreviewKey.js';
import type { OgImageCache, OgImageRasterizer } from './pluginLifecycle.js';
import { createKinloomServer } from './router.js';
import {
  createPrivacyAndOgRouteHandler,
  handleDynamicOgRequest,
  PRIVATE_OG_CACHE_CONTROL,
  PUBLIC_OG_CACHE_CONTROL,
} from './routes/ogRoutes.js';
import { renderPrivacyPolicyHtml } from './routes/privacyRoutes.js';
import {
  applySecurityHeaders,
  DEFAULT_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from './securityHeaders.js';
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
    portrait_url: '/media/jordan-portrait.png',
    thumb_url: '/media/jordan-thumb.png',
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

  it('adapts /privacy copy to public and private modes, documents the two-tier living-person rule, deduplicates generic or trailing Family, and avoids magic-link jargon', async () => {
    const starterConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Kinloom Family Archive',
        familyName: 'Family',
        gedcomSourceName: 'KINLOOM_ARCHIVE',
        footerCredit: 'Built with Kinloom',
      },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
    });

    const publicServer = createKinloomServer({
      siteConfig: starterConfig,
      ports: createInMemoryServerPorts(starterConfig),
      sessionSecret,
      mode: 'public',
    });
    const publicRes = await publicServer.fetch(new Request(`${origin}/privacy`));
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('cache-control')).toBe('public, max-age=3600');
    const publicHtml = await publicRes.text();
    expect(publicHtml).toContain(
      'Kinloom Family Archive is a non-commercial, public family history archive maintained for the family.'
    );
    expect(publicHtml).toContain('open to read without creating an account or signing in');
    expect(publicHtml).toContain('one-time email sign-in link');
    expect(publicHtml).toContain(
      'Public archives, public link previews, and public books redact all living people.'
    );
    expect(publicHtml).toContain(
      'Authenticated private family archives and private-edition family books may include living relatives’ first and last name, birth year, and kinship links only, with zero biographies, portraits, document scans, or addresses.'
    );
    expect(publicHtml).not.toMatch(/magic-link/i);
    expect(publicHtml).not.toMatch(/Family family/i);
    expect(publicHtml).not.toContain('Access to this archive is restricted');
    expect(publicHtml).toContain('Built with Kinloom');

    const privateServer = createKinloomServer({
      siteConfig: starterConfig,
      ports: createInMemoryServerPorts(starterConfig),
      sessionSecret,
      mode: 'private',
    });
    const privateRes = await privateServer.fetch(new Request(`${origin}/privacy`));
    expect(privateRes.status).toBe(200);
    const privateHtml = await privateRes.text();
    expect(privateHtml).toContain(
      'Kinloom Family Archive is a non-commercial, private family history archive maintained for members of the family.'
    );
    expect(privateHtml).toContain(
      'Access to this archive is restricted to invited family members and administrators.'
    );
    expect(privateHtml).toContain('one-time email sign-in link');
    expect(privateHtml).toContain('two-tier privacy rule');
    expect(privateHtml).not.toMatch(/magic-link/i);
    expect(privateHtml).not.toMatch(/Family family/i);

    const trailingFamilyConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ALDER_ARCHIVE',
      },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    const defaultDirectHtml = renderPrivacyPolicyHtml(trailingFamilyConfig);
    expect(defaultDirectHtml).toContain(
      'Alder Family Archive is a non-commercial, private family history archive maintained for members of the Alder family.'
    );
    expect(defaultDirectHtml).not.toMatch(/Alder Family family/i);

    const publicAlderHtml = renderPrivacyPolicyHtml(trailingFamilyConfig, { mode: 'public' });
    expect(publicAlderHtml).toContain(
      'Alder Family Archive is a non-commercial, public family history archive maintained for the Alder family.'
    );
    expect(publicAlderHtml).not.toMatch(/Alder Family family/i);

    const nonWordBoundaryConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Myfamily Archive',
        familyName: 'Myfamily',
        gedcomSourceName: 'MYFAMILY_ARCHIVE',
      },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    expect(renderPrivacyPolicyHtml(nonWordBoundaryConfig, { mode: 'public' })).toContain(
      'maintained for the Myfamily family.'
    );

    const duplicateFamilyConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Family Archive',
        familyName: 'Family   FAMILY',
        gedcomSourceName: 'FAMILY_ARCHIVE',
      },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    expect(renderPrivacyPolicyHtml(duplicateFamilyConfig, { mode: 'public' })).toContain(
      'maintained for the family.'
    );

    const longWhitespaceConfig = {
      ...trailingFamilyConfig,
      site: {
        ...trailingFamilyConfig.site,
        familyName: `a${' '.repeat(50_000)}b`,
      },
    };
    const t0 = performance.now();
    const longHtml = renderPrivacyPolicyHtml(longWhitespaceConfig, { mode: 'public' });
    expect(performance.now() - t0).toBeLessThan(200);
    expect(longHtml).toContain('maintained for the a');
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
    const { handleDynamicOgRequest } = await import('./routes/ogRoutes.js');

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
      async getLivingPersonIds() {
        return new Set<string>();
      },
      async loadActiveEntitiesByTypes() {
        return {
          head_revision_id: asRevisionId(1),
          entities: [
            {
              entity_type: 'person' as const,
              entity_id: slugPerson.id,
              slug: slugPerson.slug,
              current_revision_id: asRevisionId(1),
              has_primary_source: true,
              updated_at: '2026-06-15T12:00:00Z',
              data: slugPerson as unknown as Record<string, unknown>,
              deleted_at: null,
            },
            {
              entity_type: 'place' as const,
              entity_id: slugPlace.id,
              slug: slugPlace.slug,
              current_revision_id: asRevisionId(1),
              has_primary_source: true,
              updated_at: '2026-06-15T12:00:00Z',
              data: slugPlace as unknown as Record<string, unknown>,
              deleted_at: null,
            },
          ],
        };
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

  it('compileHtmlHeadOgRewriter matches rewriteHtmlHeadWithOgTags byte-for-byte and scans the template once', async () => {
    const { compileHtmlHeadOgRewriter, rewriteHtmlHeadWithOgTags } = await import('./ogHeadRewrite.js');
    const injectedA = '    <title>Route A</title>\n    <meta property="og:title" content="Route A" />';
    const injectedB = '    <title>Route B</title>\n    <meta property="og:title" content="Route B" />';

    const cases = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Old</title><meta property="og:title" content="Old" /></head><body></body></html>',
      `<head>${'\t'.repeat(20_000)}x</head>`,
      '<head>'.repeat(1_000),
      `<head>${'<title>'.repeat(1_000)}</head>`,
      `<head>${'<meta '.repeat(1_000)}</head>`,
      [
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
      ].join('\n'),
      '<head',
      '<html><body>No head tag</body></html>',
    ];

    for (const html of cases) {
      const compiled = compileHtmlHeadOgRewriter(html);
      expect(compiled(injectedA)).toBe(rewriteHtmlHeadWithOgTags(html, injectedA));
      expect(compiled(injectedB)).toBe(rewriteHtmlHeadWithOgTags(html, injectedB));
    }

    // Verify single-scan performance across 100 routes on a ~140 KiB template
    const largeTemplate = `<!doctype html><html><head><meta charset="utf-8"><title>Old</title><style>${'a{color:#000}'.repeat(10_000)}</style></head><body><div id="root"></div></body></html>`;
    const compiledLarge = compileHtmlHeadOgRewriter(largeTemplate);
    const t0 = performance.now();
    for (let i = 0; i < 100; i += 1) {
      const result = compiledLarge(`    <title>Route ${i}</title>`);
      expect(result).toContain(`<title>Route ${i}</title>`);
    }
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  it('preserves dollar-sign replacement sequences and escapes HTML meta injection in compileHtmlHeadOgRewriter', async () => {
    const { compileHtmlHeadOgRewriter, renderRouteOgHeadTags } = await import('./ogHeadRewrite.js');
    const template =
      '<!doctype html><html><HEAD><meta charset="utf-8"><TITLE>Old</TITLE></HEAD   ><body><div id="root"></div></body></html>';
    const rewriter = compileHtmlHeadOgRewriter(template);
    const headTags = renderRouteOgHeadTags({
      metadata: {
        title: "Arthur $& $' $` $$ $1 <script>alert(1)</script>",
        description: 'Estate valued at $100 $$ $& "quoted" & verified',
        imagePath: '/og/person/arthur.png',
        imageAlt: 'Portrait $& $$',
        ogType: 'profile',
        redacted: false,
      },
      siteName: 'Alder $$ Archive',
      canonicalUrl: 'https://archive.example.com/person/arthur',
      absoluteImageUrl: 'https://archive.example.com/og/person/arthur.png',
    });

    const rewritten = rewriter(headTags);
    expect(rewritten).toContain(
      '<title>Arthur $&amp; $&#39; $` $$ $1 &lt;script&gt;alert(1)&lt;/script&gt;</title>'
    );
    expect(rewritten).toContain(
      'content="Estate valued at $100 $$ $&amp; &quot;quoted&quot; &amp; verified"'
    );
    expect(rewritten).toContain('<meta property="og:site_name" content="Alder $$ Archive" />');
    expect(rewritten).not.toContain('<script>alert(1)</script>');
    expect(rewritten).toContain('</HEAD   ><body>');

    // Direct raw replacement-pattern tokens ($&, $', $`, $$, $1) must never be expanded by String.replace
    const rawDollarBlock = "    <title>Raw $& $' $` $$ $1</title>";
    expect(rewriter(rawDollarBlock)).toContain(rawDollarBlock);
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

  it('re-renders once without vignette when PNG exceeds recommendedMaxBytes and falls back on rasterize timeout', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const renderedSvgs: string[] = [];
    const oversizedPng = new Uint8Array(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 4096);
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
    expect(timeoutRes?.headers.get('x-kinloom-og-fallback')).toBeNull();
    expect(new Uint8Array(await timeoutRes!.arrayBuffer())).toEqual(TINY_PNG_BYTES);
  });

  it('sets x-kinloom-og-fallback: missing-rasterizer when ogImageRasterizer is omitted', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);

    const assetFallbackRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      assetHandler: createStubAssetHandler(),
    });
    expect(assetFallbackRes?.status).toBe(200);
    expect(assetFallbackRes?.headers.get('content-type')).toBe('image/png');
    expect(assetFallbackRes?.headers.get('x-kinloom-og-fallback')).toBe('missing-rasterizer');

    const redirectFallbackRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
    });
    expect(redirectFallbackRes?.status).toBe(302);
    expect(redirectFallbackRes?.headers.get('location')).toBe('/og-default.png');
    expect(redirectFallbackRes?.headers.get('x-kinloom-og-fallback')).toBe('missing-rasterizer');
  });

  it('mints and verifies signed ?og= preview keys on private archives, enforces living-person and auth boundaries, and unfurls active guest passes', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const secondDeceased: RawPerson = {
      id: 'per_clara_alder',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1846',
      death_edtf: '1922',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    };
    const cutoffLiving: RawPerson = {
      id: 'per_taylor_alder',
      slug: 'taylor-alder',
      full_name: 'Taylor Alder',
      given_name: 'Taylor',
      surname: 'Alder',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1988',
      death_edtf: '',
      is_living: false,
      lineage_group: 'descendant',
      branch: 'alder',
      has_primary_source: false,
      portrait_url: null,
      thumb_url: null,
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: secondDeceased.id,
          slug: secondDeceased.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed second deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(secondDeceased),
        },
        {
          entity_type: 'person',
          entity_id: cutoffLiving.id,
          slug: cutoffLiving.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed birth-cutoff living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(cutoffLiving),
        },
      ],
    });

    await ports.repository.upsertUser({
      email: 'steward@archive.example.test',
      display_name: 'Archive Steward',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const editorToken = await signSessionToken({
      secret: sessionSecret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@archive.example.test',
        display_name: 'Archive Steward',
        role: 'editor',
      },
    });
    const editorCookie = `${PROD_SESSION_COOKIE_NAME}=${editorToken}`;

    const previousSecret = 'fedcba9876543210fedcba9876543210';
    const capturedSvgs: string[] = [];
    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: {
          async rasterizeSvgToPng(svg) {
            capturedSvgs.push(svg);
            return TINY_PNG_BYTES;
          },
        },
      },
      sessionSecret,
      previousSessionSecret: previousSecret,
      mode: 'private',
    });

    // 1. Anonymous caller cannot mint OG preview key (401)
    const anonMint = await server.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ path: `/person/${deceased.slug}` }),
      })
    );
    expect(anonMint.status).toBe(401);

    // 2. Signed-in editor mints OG preview keys for deceased person (slug + ID match), place, tree, map, kinship
    const mintKey = async (path: string) =>
      server.fetch(
        new Request(`${origin}/api/og/preview-key`, {
          method: 'POST',
          headers: { cookie: editorCookie, origin, 'content-type': 'application/json' },
          body: JSON.stringify({ path }),
        })
      );

    const personSlugMintRes = await mintKey(`/person/${deceased.slug}?tab=bio`);
    expect(personSlugMintRes.status).toBe(200);
    expect(personSlugMintRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    const personSlugMint = (await personSlugMintRes.json()) as { key: string | null; query_param: string };
    expect(personSlugMint.query_param).toBe('og');
    expect(isWellFormedOgPreviewKey(personSlugMint.key)).toBe(true);
    const arthurKey = personSlugMint.key as string;

    const personIdMint = (await (await mintKey(`/person/${deceased.id}`)).json()) as { key: string };
    expect(personIdMint.key).toBe(arthurKey);

    const placeKey = ((await (await mintKey(`/place/${harborPlace.slug}`)).json()) as { key: string }).key;
    const treeKey = ((await (await mintKey('/tree')).json()) as { key: string }).key;
    const mapKey = ((await (await mintKey('/map')).json()) as { key: string }).key;
    const kinshipKey = ((await (await mintKey('/kinship')).json()) as { key: string }).key;

    // 3. Living people (both explicit is_living and birth-cutoff living) are strictly refused with 403
    expect((await mintKey(`/person/${living.slug}`)).status).toBe(403);
    expect((await mintKey(`/person/${cutoffLiving.slug}`)).status).toBe(403);

    // Non-OG or unknown paths return { key: null }
    expect(await (await mintKey('/')).json()).toEqual({ key: null, query_param: 'og' });
    expect(await (await mintKey('/unknown-route')).json()).toEqual({ key: null, query_param: 'og' });
    expect(await (await mintKey('/person/does-not-exist')).json()).toEqual({ key: null, query_param: 'og' });

    // 4. Bare URL on private archive returns generic site OG only (zero entity leak)
    const bareHtml = await (await server.fetch(new Request(`${origin}/person/${deceased.slug}`))).text();
    expect(bareHtml).toContain('<title>Alder Family Archive</title>');
    expect(bareHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(bareHtml).not.toContain('Arthur Alder');
    expect(bareHtml).not.toContain('1842');

    // 5. Valid ?og=<key> on deceased person URL returns custom OG meta AND working raster og:image without login
    const signedHtmlRes = await server.fetch(
      new Request(`${origin}/person/${deceased.slug}?og=${encodeURIComponent(arthurKey)}`)
    );
    expect(signedHtmlRes.status).toBe(200);
    const signedHtml = await signedHtmlRes.text();
    expect(signedHtml).toContain('<title>Arthur Alder (1842–1918) | Alder Family Archive</title>');
    expect(signedHtml).toContain(
      'property="og:title" content="Arthur Alder (1842–1918) | Alder Family Archive"'
    );
    expect(signedHtml).toContain('property="og:type" content="profile"');
    expect(signedHtml).toContain('name="twitter:card" content="summary_large_image"');
    const ogImageMatch = signedHtml.match(/<meta property="og:image" content="([^"]+)"/);
    expect(ogImageMatch?.[1]).toBe(`${origin}/og/person/${deceased.id}.png?og=${arthurKey}`);

    ports.ogImageCache.clear();
    const ogImgRes = await server.fetch(new Request(ogImageMatch![1]!));
    expect(ogImgRes.status).toBe(200);
    expect(ogImgRes.headers.get('content-type')).toBe('image/png');
    expect(ogImgRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(hasPngMagicBytes(new Uint8Array(await ogImgRes.arrayBuffer()))).toBe(true);
    expect(capturedSvgs.at(-1)).toContain('Arthur Alder');
    expect(capturedSvgs.at(-1)).toContain('data:image/png;base64,');
    expect(ports.ogImageCache.size).toBe(0);

    // Place, tree, map, and kinship signed ?og= URLs also unfurl and return 200 image/png
    for (const [pagePath, key, expectedTitle] of [
      [`/place/${harborPlace.slug}`, placeKey, 'Harbor, Ohio | Alder Family Archive'],
      ['/tree', treeKey, 'Family Tree | Alder Family Archive'],
      ['/map', mapKey, 'Migration Map | Alder Family Archive'],
      ['/kinship', kinshipKey, 'Kinship Finder | Alder Family Archive'],
    ] as const) {
      const html = await (await server.fetch(new Request(`${origin}${pagePath}?og=${key}`))).text();
      expect(html).toContain(`<title>${expectedTitle}</title>`);
      const imgUrl = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
      expect(imgUrl).toContain(`?og=${key}`);
      const imgRes = await server.fetch(new Request(imgUrl!));
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get('content-type')).toBe('image/png');
    }

    // 6. Tampered key, malformed key, missing key, or key for Person A used on Person B / Place -> generic OG + 403 image
    const tamperedKey = `${arthurKey.slice(0, -1)}${arthurKey.endsWith('A') ? 'B' : 'A'}`;
    for (const badUrl of [
      `${origin}/person/${deceased.slug}?og=not-a-valid-key`,
      `${origin}/person/${deceased.slug}?og=${tamperedKey}`,
      `${origin}/person/${secondDeceased.slug}?og=${arthurKey}`,
      `${origin}/place/${harborPlace.slug}?og=${arthurKey}`,
      `${origin}/tree?og=${arthurKey}`,
    ]) {
      const html = await (await server.fetch(new Request(badUrl))).text();
      expect(html).toContain('<title>Alder Family Archive</title>');
      expect(html).toContain(`property="og:image" content="${origin}/og/site.png"`);
      expect(html).not.toContain('Arthur Alder');
      expect(html).not.toContain('Clara Alder');
      expect(html).not.toContain('Harbor, Ohio');
    }

    for (const badImgUrl of [
      `${origin}/og/person/${deceased.id}.png`,
      `${origin}/og/person/${deceased.id}.png?og=malformed`,
      `${origin}/og/person/${deceased.id}.png?og=${tamperedKey}`,
      `${origin}/og/person/${secondDeceased.id}.png?og=${arthurKey}`,
      `${origin}/og/person/per_missing.png?og=${arthurKey}`,
      `${origin}/og/place/${harborPlace.id}.png?og=${arthurKey}`,
      `${origin}/og/place/plc_missing.png?og=${placeKey}`,
      `${origin}/og/tree.png?og=${arthurKey}`,
    ]) {
      const imgRes = await server.fetch(new Request(badImgUrl));
      expect(imgRes.status).toBe(403);
      expect(imgRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    }

    // 7. Living person defense in depth: even a forged/stale key signed with the real secret is rejected on both HTML and image
    const staleLivingKey = await signOgPreviewKey({ kind: 'person', id: living.id }, sessionSecret);
    const livingHtml = await (
      await server.fetch(new Request(`${origin}/person/${living.slug}?og=${staleLivingKey}`))
    ).text();
    expect(livingHtml).toContain('<title>Alder Family Archive</title>');
    expect(livingHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(livingHtml).not.toContain('Jordan Alder');
    expect(livingHtml).not.toContain('1990');

    const livingImgRes = await server.fetch(
      new Request(`${origin}/og/person/${living.id}.png?og=${staleLivingKey}`)
    );
    expect(livingImgRes.status).toBe(403);

    // 8. Secret rotation: key signed with previousSessionSecret still verifies cleanly
    const rotatedKey = await signOgPreviewKey({ kind: 'person', id: deceased.id }, previousSecret);
    const rotatedHtml = await (
      await server.fetch(new Request(`${origin}/person/${deceased.slug}?og=${rotatedKey}`))
    ).text();
    expect(rotatedHtml).toContain('Arthur Alder (1842–1918)');
    const rotatedImgRes = await server.fetch(
      new Request(`${origin}/og/person/${deceased.id}.png?og=${rotatedKey}`)
    );
    expect(rotatedImgRes.status).toBe(200);

    // 9. Zero auth bypass: valid ?og=<key> NEVER authorizes /api/bundle, /api/entities, /media/*, or /data/*
    for (const protectedUrl of [
      `${origin}/api/bundle?og=${arthurKey}`,
      `${origin}/api/entities/person/${deceased.id}?og=${arthurKey}`,
      `${origin}/media/arthur-thumb.png?og=${arthurKey}`,
      `${origin}/data/bundle.json?og=${arthurKey}`,
    ]) {
      const res = await server.fetch(new Request(protectedUrl));
      expect(res.status).toBe(401);
    }

    // 10. Family Guest Pass (/invite/:token?next=...) unfurls deceased person cleanly for both bots and browser HTML requests without consuming uses
    const inviteRes = await server.fetch(
      new Request(`${origin}/api/invites/personal`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ next: `/person/${deceased.slug}` }),
      })
    );
    expect(inviteRes.status).toBe(201);
    const inviteJson = (await inviteRes.json()) as { invite: { token: string }; share_url: string };

    const androidGenericUa = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36';
    for (const headers of [
      { 'user-agent': 'WhatsApp/2.23.20 A' },
      { accept: 'text/html' },
      { accept: '*/*', 'user-agent': androidGenericUa },
      { 'user-agent': androidGenericUa },
      { accept: 'application/json, */*', 'user-agent': androidGenericUa },
      { accept: 'text/html, application/json' },
    ] as const) {
      const unfurlRes = await server.fetch(new Request(inviteJson.share_url, { headers }));
      expect(unfurlRes.status).toBe(200);
      expect(unfurlRes.headers.get('content-type')).toContain('text/html');
      expect(unfurlRes.headers.get('set-cookie')).toBeNull();
      const unfurlHtml = await unfurlRes.text();
      expect(unfurlHtml).toContain('Arthur Alder (1842–1918) | Alder Family Archive');
      expect(unfurlHtml).toContain(
        '<meta property="og:title" content="Arthur Alder (1842–1918) | Alder Family Archive" />'
      );
      expect(unfurlHtml).not.toContain(inviteJson.invite.token);
      const guestOgImg = unfurlHtml.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
      expect(guestOgImg).toBe(`${origin}/og/person/${deceased.id}.png?og=${arthurKey}`);
      const guestImgRes = await server.fetch(new Request(guestOgImg!));
      expect(guestImgRes.status).toBe(200);
      expect(guestImgRes.headers.get('content-type')).toBe('image/png');
    }
    expect((await ports.repository.getInvite(inviteJson.invite.token))?.uses).toBe(0);

    // Explicit Accept: application/json on /invite/:token?next=... still returns JSON without consuming uses
    const inviteJsonRes = await server.fetch(
      new Request(inviteJson.share_url, {
        headers: { accept: 'application/json' },
      })
    );
    expect(inviteJsonRes.status).toBe(200);
    expect(inviteJsonRes.headers.get('content-type')).toContain('application/json');
    expect(inviteJsonRes.headers.get('set-cookie')).toBeNull();
    expect(await inviteJsonRes.json()).toMatchObject({
      status: 'active',
      next: `/person/${deceased.slug}`,
    });
    expect((await ports.repository.getInvite(inviteJson.invite.token))?.uses).toBe(0);

    // Mobile messaging unfurlers hitting /api/auth/invite/:token redemption route must never redeem or set cookies
    for (const botUa of [
      'Mozilla/5.0 (compatible; Google-PageRenderer)',
      'Google-Read-Aloud',
      'AndroidMessages/2026.1',
    ]) {
      const redeemBotRes = await server.fetch(
        new Request(
          `${origin}/api/auth/invite/${inviteJson.invite.token}?next=${encodeURIComponent(`/person/${deceased.slug}`)}`,
          { headers: { 'user-agent': botUa, accept: '*/*' } }
        )
      );
      expect(redeemBotRes.status).toBe(200);
      expect(redeemBotRes.headers.get('content-type')).toContain('text/html');
      expect(redeemBotRes.headers.get('set-cookie')).toBeNull();
    }
    expect((await ports.repository.getInvite(inviteJson.invite.token))?.uses).toBe(0);

    // Active guest pass pointing to a living person falls back strictly to generic archive invite preview (both bots and Accept: */*)
    for (const headers of [
      { 'user-agent': 'WhatsApp/2.23.20 A' },
      { accept: '*/*', 'user-agent': androidGenericUa },
    ] as const) {
      const livingGuestRes = await server.fetch(
        new Request(
          `${origin}/invite/${inviteJson.invite.token}?next=${encodeURIComponent(`/person/${living.slug}`)}`,
          { headers }
        )
      );
      expect(livingGuestRes.status).toBe(200);
      expect(livingGuestRes.headers.get('content-type')).toContain('text/html');
      expect(livingGuestRes.headers.get('set-cookie')).toBeNull();
      const livingGuestHtml = await livingGuestRes.text();
      expect(livingGuestHtml).toContain('You&#39;re invited to Alder Family Archive');
      expect(livingGuestHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
      expect(livingGuestHtml).not.toContain('Jordan');
      expect(livingGuestHtml).not.toContain('1990');
      expect(livingGuestHtml).not.toContain(inviteJson.invite.token);
    }
    expect((await ports.repository.getInvite(inviteJson.invite.token))?.uses).toBe(0);

    // Revoked guest pass pointing to deceased person falls back strictly to generic invite preview
    await ports.repository.revokeInvite(inviteJson.invite.token, ports.clock.nowIso());
    const revokedGuestHtml = await (
      await server.fetch(
        new Request(inviteJson.share_url, { headers: { 'user-agent': 'WhatsApp/2.23.20 A' } })
      )
    ).text();
    expect(revokedGuestHtml).toContain('You&#39;re invited to Alder Family Archive');
    expect(revokedGuestHtml).not.toContain('Arthur Alder');

    // 11. Public mode returns { key: null } from /api/og/preview-key
    const publicServer = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
    });
    const publicMintRes = await publicServer.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ path: `/person/${deceased.slug}` }),
      })
    );
    expect(publicMintRes.status).toBe(200);
    expect(await publicMintRes.json()).toEqual({ key: null, query_param: 'og' });

    // Pure helper edge checks
    expect(serializeOgPreviewTarget({ kind: 'place', id: 'plc_1' })).toBe('place:plc_1');
    expect(serializeOgPreviewTarget({ kind: 'kinship' })).toBe('kinship');
    expect(appendOgPreviewKeyToUrl('/og/tree.png?v=1', arthurKey)).toBe(`/og/tree.png?v=1&og=${arthurKey}`);
    expect(
      await verifyOgPreviewKey({
        key: 'bad',
        target: { kind: 'tree' },
        sessionSecret,
      })
    ).toBe(false);
  });

  it('rewrites HTML OG tags and renders 1200x630 PNG cards for stories, recipes, time, evidence, places, filtered explorer views, allowlisted filters, deleted entities, and living-name scrubbing', async () => {
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Synthetic test archive for full-route OG cards.',
        footerCredit: 'Built with Kinloom',
      },
      brand: { dynamicOg: true },
      branches: [{ id: 'alder', label: 'Alder' }],
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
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
    const deletedAncestor: RawPerson = {
      ...deceased,
      id: 'per_deleted_alder',
      slug: 'deleted-alder',
      full_name: 'Deleted Alder',
      given_name: 'Deleted',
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
        {
          entity_type: 'person',
          entity_id: deletedAncestor.id,
          slug: deletedAncestor.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Deleted Alder',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deletedAncestor),
        },
      ],
    });
    const deletedHead = await ports.repository.getEntity('person', deletedAncestor.id);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedAncestor.id,
          slug: deletedAncestor.slug,
          action: 'delete',
          expected_parent_revision_id: deletedHead?.current_revision_id ?? null,
          summary: 'Soft-delete test ancestor',
          has_primary_source: false,
          before_json: toEntityPayload(deletedAncestor),
          after_json: null,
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

    await recipesRepo.createRecipe({
      id: 'rec_living_named',
      data: {
        slug: 'named-after-living',
        title: 'Jordan Alder Sunday Pancakes',
        summary: 'Made with Jordan Alder every autumn.',
        story_md: '',
        ingredients: [{ id: 'ing_3', quantity: '2', unit: 'cups', item: 'flour', note: '', group: '' }],
        steps: [{ id: 'stp_3', instruction: 'Cook on griddle', note: '' }],
        prep_minutes: 10,
        cook_minutes: 15,
        servings: '4',
        course: 'breakfast',
        tags: [],
        provenance_note: '',
        source_era: '',
        attributed_person_id: null,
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
    const livingMentionStoryJson = JSON.stringify({
      schemaVersion: 1,
      id: 'story_living_mention',
      slug: 'reunion-memories',
      personId: deceased.id,
      title: 'Reunion Notes for Arthur Alder',
      summary: 'Recalled by Jordan Alder in 2024.',
      format: 'scroll',
      citations: [],
      beats: [{ id: 'b1', key: 'k1', title: 'Note', body: 'Memory.', caption: '2024', citationIds: [] }],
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
        if (u.pathname === '/stories/reunion-memories.story.json') {
          return new Response(livingMentionStoryJson, {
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

    // Spoofed branch & era query params are rejected and never echoed
    const spoofedTreeHtml = await (
      await publicServer.fetch(new Request(`${origin}/tree?branch=Spoofed+Notice`))
    ).text();
    expect(spoofedTreeHtml).toContain('<title>Family Tree | Alder Family Archive</title>');
    expect(spoofedTreeHtml).toContain(`property="og:url" content="${origin}/tree"`);
    expect(spoofedTreeHtml).not.toContain('Spoofed');

    const spoofedTimeHtml = await (
      await publicServer.fetch(new Request(`${origin}/time?era=Fake+Era+Text`))
    ).text();
    expect(spoofedTimeHtml).toContain('<title>Historical Snapshot | Alder Family Archive</title>');
    expect(spoofedTimeHtml).toContain(`property="og:url" content="${origin}/time"`);
    expect(spoofedTimeHtml).not.toContain('Fake');

    // Soft-deleted entities never appear in OG metadata
    const deletedPersonHtml = await (
      await publicServer.fetch(new Request(`${origin}/person/${deletedAncestor.slug}`))
    ).text();
    expect(deletedPersonHtml).toContain('<title>Alder Family Archive</title>');
    expect(deletedPersonHtml).not.toContain('Deleted Alder');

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
      await publicServer.fetch(new Request(`${origin}/tree?focus=${deceased.slug}&branch=alder`))
    ).text();
    expect(treeHtml).toContain('<title>Arthur Alder — Family Tree | Alder Family Archive</title>');
    expect(treeHtml).toContain(
      `property="og:url" content="${origin}/tree?focus=${deceased.slug}&amp;branch=alder"`
    );
    expect(treeHtml).toContain(
      `property="og:image" content="${origin}/og/tree.png?focus=${deceased.slug}&amp;branch=alder"`
    );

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

    // 3. Living-person redaction & name scrubbing across stories, recipes, kinship, tree, and map
    const livingStoryHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/jordan-modern-story`))
    ).text();
    expect(livingStoryHtml).toContain('<title>Alder Family Archive</title>');
    expect(livingStoryHtml).not.toContain('Jordan');

    const scrubbedStoryHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/reunion-memories`))
    ).text();
    expect(scrubbedStoryHtml).toContain('Reunion Notes for Arthur Alder');
    expect(scrubbedStoryHtml).not.toContain('Jordan Alder');

    const livingRecipeHtml = await (
      await publicServer.fetch(new Request(`${origin}/recipes/living-attributed-chili`))
    ).text();
    expect(livingRecipeHtml).toContain('<title>Family Recipes | Alder Family Archive</title>');
    expect(livingRecipeHtml).not.toContain('Jordan');

    const livingNamedRecipeHtml = await (
      await publicServer.fetch(new Request(`${origin}/recipes/named-after-living`))
    ).text();
    expect(livingNamedRecipeHtml).toContain('<title>Family Recipes | Alder Family Archive</title>');
    expect(livingNamedRecipeHtml).not.toContain('Jordan');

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

    // Living story, living-mention story, and living recipes never leak living names in PNG SVGs
    const livingStoryPngRes = await publicServer.fetch(
      new Request(`${origin}/og/story/jordan-modern-story.png`)
    );
    expect(livingStoryPngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan');

    const scrubbedStoryPngRes = await publicServer.fetch(
      new Request(`${origin}/og/story/reunion-memories.png`)
    );
    expect(scrubbedStoryPngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan Alder');

    const livingRecipePngRes = await publicServer.fetch(
      new Request(`${origin}/og/recipe/living-attributed-chili.png`)
    );
    expect(livingRecipePngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan');
    expect(capturedSvgs.at(-1)).not.toContain('data:image/png;base64,');

    const livingNamedRecipePngRes = await publicServer.fetch(
      new Request(`${origin}/og/recipe/named-after-living.png`)
    );
    expect(livingNamedRecipePngRes.status).toBe(200);
    expect(capturedSvgs.at(-1)).not.toContain('Jordan');

    // 5. Cache key normalization & bounded length: unrecognized query params & spoofed branch/era hit same cache key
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

    // Spoofed era/branch does not fork the cache key
    const spoofedEraRes1 = await handleDynamicOgRequest({
      pathname: '/og/time.png',
      searchParams: new URLSearchParams('era=SpoofOne'),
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
    const spoofedEraRes2 = await handleDynamicOgRequest({
      pathname: '/og/time.png',
      searchParams: new URLSearchParams('era=SpoofTwo'),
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
    expect(spoofedEraRes1?.headers.get('x-kinloom-og-cache')).toBe('miss');
    expect(spoofedEraRes2?.headers.get('x-kinloom-og-cache')).toBe('hit');

    // 6. Recipe cover vignette falls back to vignette-free card when exceeding recommendedMaxBytes
    const oversizedRecipePng = new Uint8Array(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 4096);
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

    // 7. Private mode fails closed for all new HTML routes and /og/*.png endpoints (even with valid unrelated ?og= key)
    const privateSvgs: string[] = [];
    const privateServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: storyAssetHandler,
        ogImageRasterizer: {
          async rasterizeSvgToPng(svg) {
            privateSvgs.push(svg);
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

    const treeKey = await signOgPreviewKey({ kind: 'tree' }, sessionSecret);
    // Parameter-less tree key renders generic tree card (ignoring unrecognized query params)
    const keyedTreeRes = await privateServer.fetch(
      new Request(`${origin}/og/tree.png?utm_source=share&og=${treeKey}`)
    );
    expect(keyedTreeRes.status).toBe(200);
    expect(keyedTreeRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(privateSvgs.at(-1)).toContain('Family Tree');
    expect(privateSvgs.at(-1)).not.toContain('Arthur Alder');

    // Adding an allowlisted ?focus= parameter onto a parameter-less tree key fails HMAC with 403
    const tamperedTreeRes = await privateServer.fetch(
      new Request(`${origin}/og/tree.png?focus=${deceased.slug}&og=${treeKey}`)
    );
    expect(tamperedTreeRes.status).toBe(403);
    expect(tamperedTreeRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);

    for (const gatedPath of [
      '/og/story/harbor-crossing.png',
      `/og/story/harbor-crossing.png?og=${treeKey}`,
      '/og/recipe/cardamom-rolls.png',
      `/og/recipe/cardamom-rolls.png?og=${treeKey}`,
      '/og/time.png?year=1920',
      `/og/time.png?year=1920&og=${treeKey}`,
      '/og/evidence.png?tab=sources',
      '/og/places.png',
      `/og/kinship.png?from=${deceased.slug}&to=${martha.slug}`,
      `/og/tree.png?focus=${deceased.slug}`,
    ]) {
      const res = await privateServer.fetch(new Request(`${origin}${gatedPath}`));
      expect(res.status, gatedPath).toBe(403);
      expect(res.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    }
  });

  it('strips duplicate canonical/JSON-LD tags and emits single canonical link and XSS-safe route JSON-LD', async () => {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const xssDeceased: RawPerson = {
      id: 'per_xss_test',
      slug: 'xss-test',
      full_name: 'Clara </script><script>alert(1)</script> Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1850',
      death_edtf: '1920',
      is_living: false,
      lineage_group: 'ancestor',
      portrait_url: null,
    };
    const undated: RawPerson = {
      id: 'per_undated_seo',
      slug: 'undated-seo',
      full_name: 'Zhang Wei',
      given_name: 'Zhang',
      surname: 'Wei',
      alt_names: [],
      sex: 'U',
      birth_edtf: '',
      death_edtf: '',
      is_living: false,
      lineage_group: 'extended',
      portrait_url: null,
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: xssDeceased.id,
          slug: xssDeceased.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed XSS deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(xssDeceased),
        },
        {
          entity_type: 'person',
          entity_id: undated.id,
          slug: undated.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed undated person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(undated),
        },
      ],
    });

    const htmlWithExistingSeo = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Old Title</title>
    <link rel="icon" href="/favicon.ico" />
    <link href="/no-rel.css" />
    <link rel="canonical" href="https://stale.example.test/old" />
    <script type="application/ld+json; charset=utf-8">{"@type":"WebSite","name":"Stale"}</script>
    <script src="/theme-init.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>`;

    const assetHandler: AssetHandler = {
      async fetch(): Promise<Response> {
        return new Response(htmlWithExistingSeo, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    };

    const publicServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler },
      sessionSecret,
      mode: 'public',
    });

    const extractJsonLd = (html: string): Record<string, unknown> => {
      const matches = [...html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)];
      expect(matches).toHaveLength(1);
      return JSON.parse(matches[0]?.[1] ?? '{}') as Record<string, unknown>;
    };

    // Deceased person with XSS payload in name
    const xssRes = await publicServer.fetch(new Request(`${origin}/person/${xssDeceased.slug}`));
    expect(xssRes.status).toBe(200);
    const xssHtml = await xssRes.text();
    expect(xssHtml.match(/<link rel="canonical"/g)).toHaveLength(1);
    expect(xssHtml).toContain(`<link rel="canonical" href="${origin}/person/${xssDeceased.slug}" />`);
    expect(xssHtml).not.toContain('stale.example.test');
    expect(xssHtml).not.toContain('"Stale"');
    expect(xssHtml).toContain('<script src="/theme-init.js"></script>');
    expect(xssHtml).not.toContain('<script>alert(1)</script>');
    const xssJsonLd = extractJsonLd(xssHtml);
    expect(xssJsonLd['@type']).toBe('Person');
    expect(xssJsonLd['name']).toBe('Clara </script><script>alert(1)</script> Alder');

    // Living and undated people never produce Person JSON-LD
    for (const hiddenSlug of [living.slug, undated.slug]) {
      const hiddenHtml = await (
        await publicServer.fetch(new Request(`${origin}/person/${hiddenSlug}`))
      ).text();
      expect(hiddenHtml.match(/<link rel="canonical"/g)).toHaveLength(1);
      const hiddenLd = extractJsonLd(hiddenHtml);
      expect(hiddenLd['@type']).toBe('WebSite');
      expect(hiddenHtml).not.toContain('Jordan Alder');
      expect(hiddenHtml).not.toContain('Zhang Wei');
    }

    // Place emits Place JSON-LD with coordinates
    const placeHtml = await (
      await publicServer.fetch(new Request(`${origin}/place/${harborPlace.slug}`))
    ).text();
    expect(placeHtml.match(/<link rel="canonical"/g)).toHaveLength(1);
    const placeLd = extractJsonLd(placeHtml);
    expect(placeLd['@type']).toBe('Place');
    expect(placeLd['name']).toBe('Harbor, Ohio');
    expect(placeLd['geo']).toEqual({ '@type': 'GeoCoordinates', latitude: 41.5, longitude: -81.7 });

    // Private unauthenticated /person/:slug omits entity JSON-LD
    const privateServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler },
      sessionSecret,
      mode: 'private',
    });
    const privateHtml = await (
      await privateServer.fetch(new Request(`${origin}/person/${deceased.slug}`))
    ).text();
    expect(privateHtml.match(/<link rel="canonical"/g)).toHaveLength(1);
    expect(privateHtml).not.toContain('application/ld+json');
    expect(privateHtml).not.toContain('Arthur Alder');
  });

  it('rewrites /books HTML head to /og/books.png on public archives, redacts private /books, and emits SAMEORIGIN framing headers on inline book PDFs', async () => {
    expect(parseOgHtmlRoute('/books')).toEqual({ kind: 'books' });
    expect(parseOgHtmlRoute('/books/')).toEqual({ kind: 'books' });

    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    const capturedSvgs: string[] = [];
    const rasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg) {
        capturedSvgs.push(svg);
        return TINY_PNG_BYTES;
      },
    };

    const publicServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: rasterizer,
      },
      sessionSecret,
      mode: 'public',
    });

    const publicHtmlRes = await publicServer.fetch(new Request(`${origin}/books`));
    expect(publicHtmlRes.status).toBe(200);
    const publicHtml = await publicHtmlRes.text();
    expect(publicHtml).toContain('<title>Family Book | Alder Family Archive</title>');
    expect(publicHtml).toContain(`content="${origin}/og/books.png"`);

    const booksPngRes = await publicServer.fetch(new Request(`${origin}/og/books.png`));
    expect(booksPngRes.status).toBe(200);
    expect(booksPngRes.headers.get('content-type')).toBe('image/png');
    expect(capturedSvgs.some((svg) => svg.includes('Family Book'))).toBe(true);

    const booksSvgRes = await publicServer.fetch(new Request(`${origin}/og/books.svg`));
    expect(booksSvgRes.status).toBe(301);
    expect(booksSvgRes.headers.get('location')).toBe('/og/books.png');

    const privateServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: rasterizer,
      },
      sessionSecret,
      mode: 'private',
    });

    const privateHtmlRes = await privateServer.fetch(new Request(`${origin}/books`));
    expect(privateHtmlRes.status).toBe(200);
    const privateHtml = await privateHtmlRes.text();
    expect(privateHtml).toContain('<title>Alder Family Archive</title>');
    expect(privateHtml).toContain(`content="${origin}/og/site.png"`);
    expect(privateHtml).not.toContain('/og/books.png');

    const privatePngRes = await privateServer.fetch(new Request(`${origin}/og/books.png`));
    expect(privatePngRes.status).toBe(403);

    const privateSvgRes = await privateServer.fetch(new Request(`${origin}/og/books.svg`));
    expect(privateSvgRes.status).toBe(404);

    // Inline book PDF responses opting in via PDF_MEDIA_CONTENT_SECURITY_POLICY permit SAMEORIGIN framing for BookPdfReaderModal's <iframe>
    const inlinePdfRes = applySecurityHeaders(
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'inline; filename="alder-book.pdf"',
          'content-security-policy': PDF_MEDIA_CONTENT_SECURITY_POLICY,
        },
      }),
      { isSecure: true }
    );
    expect(inlinePdfRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(inlinePdfRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");

    const attachmentPdfRes = applySecurityHeaders(
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="alder-book.pdf"',
          'content-security-policy': PDF_MEDIA_CONTENT_SECURITY_POLICY,
        },
      }),
      { isSecure: true }
    );
    expect(attachmentPdfRes.headers.get('x-frame-options')).toBe('DENY');
    expect(attachmentPdfRes.headers.get('content-security-policy')).toBe(DEFAULT_CONTENT_SECURITY_POLICY);

    const nonPdfWithPdfCspRes = applySecurityHeaders(
      new Response('<html></html>', {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': PDF_MEDIA_CONTENT_SECURITY_POLICY,
        },
      }),
      { isSecure: true }
    );
    expect(nonPdfWithPdfCspRes.headers.get('x-frame-options')).toBe('DENY');
    expect(nonPdfWithPdfCspRes.headers.get('content-security-policy')).toBe(DEFAULT_CONTENT_SECURITY_POLICY);
  });

  it('rewrites /podcast HTML head with /og/podcast.png and PodcastSeries JSON-LD on public archives, excludes living narratives, and redacts private /podcast', async () => {
    expect(parseOgHtmlRoute('/podcast')).toEqual({ kind: 'podcast' });
    expect(parseOgHtmlRoute('/podcast/')).toEqual({ kind: 'podcast' });

    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_deceased_pod',
          slug: 'arthur-alder',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_deceased_pod',
            slug: 'arthur-alder',
            given_name: 'Arthur',
            surname: 'Alder',
            full_name: 'Arthur Alder',
            birth_edtf: '1880',
            death_edtf: '1950',
            is_living: false,
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'per_living_pod',
          slug: 'sidney-jones',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_living_pod',
            slug: 'sidney-jones',
            given_name: 'Sidney',
            surname: 'Jones',
            full_name: 'Sidney Jones',
            birth_edtf: '1992',
            is_living: true,
          }),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_deceased_pod',
          slug: 'arthur-biography',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased narrative',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar_deceased_pod',
            slug: 'arthur-biography',
            title: 'Arthur Alder Biography',
            kind: 'biography',
            subject_person_id: 'per_deceased_pod',
            person_ids: ['per_deceased_pod'],
            place_ids: [],
            body_md: 'A narrated biography of Arthur Alder.',
            updated_at: '2026-02-01T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/arthur.mp3',
                duration_seconds: 135,
              },
            },
          }),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_living_pod',
          slug: 'sidney-story',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living narrative',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar_living_pod',
            slug: 'sidney-story',
            title: 'Sidney Jones Private Story',
            kind: 'biography',
            subject_person_id: 'per_living_pod',
            person_ids: ['per_living_pod'],
            place_ids: [],
            body_md: 'Private living story.',
            updated_at: '2026-02-01T00:00:00Z',
            extensions: {
              narrative_audio: {
                file: '/media/audio/sidney.mp3',
                duration_seconds: 90,
              },
            },
          }),
        },
      ],
    });

    const capturedSvgs: string[] = [];
    const rasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg) {
        capturedSvgs.push(svg);
        return TINY_PNG_BYTES;
      },
    };

    const publicServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: rasterizer,
      },
      sessionSecret,
      mode: 'public',
    });

    const publicHtmlRes = await publicServer.fetch(new Request(`${origin}/podcast`));
    expect(publicHtmlRes.status).toBe(200);
    const publicHtml = await publicHtmlRes.text();
    expect(publicHtml).toContain('<title>Family Podcast | Alder Family Archive</title>');
    expect(publicHtml).toContain(`content="${origin}/og/podcast.png"`);
    expect(publicHtml).toContain('"@type":"PodcastSeries"');
    expect(publicHtml).toContain('Arthur Alder Biography');
    expect(publicHtml).not.toContain('Sidney Jones');
    expect(publicHtml).not.toContain('?token=');

    const podcastPngRes = await publicServer.fetch(new Request(`${origin}/og/podcast.png`));
    expect(podcastPngRes.status).toBe(200);
    expect(podcastPngRes.headers.get('content-type')).toBe('image/png');
    expect(capturedSvgs.some((svg) => svg.includes('Family Podcast'))).toBe(true);

    const podcastSvgRes = await publicServer.fetch(new Request(`${origin}/og/podcast.svg`));
    expect(podcastSvgRes.status).toBe(301);
    expect(podcastSvgRes.headers.get('location')).toBe('/og/podcast.png');

    const privateServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: rasterizer,
      },
      sessionSecret,
      mode: 'private',
    });

    const privateHtmlRes = await privateServer.fetch(new Request(`${origin}/podcast`));
    expect(privateHtmlRes.status).toBe(200);
    const privateHtml = await privateHtmlRes.text();
    expect(privateHtml).toContain('<title>Alder Family Archive</title>');
    expect(privateHtml).toContain(`content="${origin}/og/site.png"`);
    expect(privateHtml).not.toContain('/og/podcast.png');
    expect(privateHtml).not.toContain('Arthur Alder Biography');
    expect(privateHtml).not.toContain('PodcastSeries');
    expect(privateHtml).not.toContain('?token=');

    const privatePngRes = await privateServer.fetch(new Request(`${origin}/og/podcast.png`));
    expect(privatePngRes.status).toBe(403);
  });

  it('resolves linked portrait media, fails over across thumb/portrait/media/WebP candidates, keeps >300 KiB portrait PNGs, omits default Kinloom credit, and enforces living-person privacy fail-closed', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const jpegBytes = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const webpBytes = Uint8Array.from([
      0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    ]);
    const jpegSha = await sha256Hex(jpegBytes);
    const webpSha = await sha256Hex(webpBytes);

    await ports.mediaStore.put({
      key: 'media/webp-thumb.webp',
      body: new Uint8Array(webpBytes).buffer,
      contentType: 'image/webp',
      sha256: webpSha,
    });
    await ports.mediaStore.put({
      key: 'media/failover-portrait.jpg',
      body: new Uint8Array(jpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: jpegSha,
    });
    await ports.mediaStore.put({
      key: 'media/linked-media-portrait.jpg',
      body: new Uint8Array(jpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: jpegSha,
    });
    await ports.mediaStore.put({
      key: 'media/joint-living-portrait.jpg',
      body: new Uint8Array(jpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: jpegSha,
    });

    const personWebpThumb: RawPerson = {
      id: 'per_webp_failover',
      slug: 'webp-failover',
      full_name: 'Eleanor Alder',
      given_name: 'Eleanor',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1855',
      death_edtf: '1930',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      thumb_url: '/media/webp-thumb.webp',
      portrait_url: '/media/failover-portrait.jpg',
    };

    const personMediaOnly: RawPerson = {
      id: 'per_media_portrait',
      slug: 'media-portrait',
      full_name: 'Samuel Alder',
      given_name: 'Samuel',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1848',
      death_edtf: '1924',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      thumb_url: null,
      portrait_url: null,
    };

    const personJointLivingMedia: RawPerson = {
      id: 'per_joint_living_media',
      slug: 'joint-living-media',
      full_name: 'Thomas Alder',
      given_name: 'Thomas',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1860',
      death_edtf: '1935',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      thumb_url: null,
      portrait_url: null,
    };

    const linkedPortraitMedia: MediaItem = {
      id: 'med_samuel_portrait',
      kind: 'portrait',
      person_id: personMediaOnly.id,
      file: '/media/linked-media-portrait.jpg',
      thumb_file: '/media/webp-thumb.webp',
      caption: 'Studio portrait of Samuel Alder',
    };

    const jointLivingPortraitMedia: MediaItem = {
      id: 'med_joint_living_portrait',
      kind: 'portrait',
      person_ids: [personJointLivingMedia.id, living.id],
      file: '/media/joint-living-portrait.jpg',
      caption: 'Portrait linked to a living person',
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: personWebpThumb.id,
          slug: personWebpThumb.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed person with WebP thumb + JPEG portrait',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(personWebpThumb),
        },
        {
          entity_type: 'person',
          entity_id: personMediaOnly.id,
          slug: personMediaOnly.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed person with linked portrait media only',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(personMediaOnly),
        },
        {
          entity_type: 'person',
          entity_id: personJointLivingMedia.id,
          slug: personJointLivingMedia.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person with living-linked portrait media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(personJointLivingMedia),
        },
        {
          entity_type: 'media',
          entity_id: linkedPortraitMedia.id,
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed linked portrait media entity',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(linkedPortraitMedia),
        },
        {
          entity_type: 'media',
          entity_id: jointLivingPortraitMedia.id,
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed portrait media referencing living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(jointLivingPortraitMedia),
        },
      ],
    });

    // 1. WebP is rejected directly by resolveVignetteDataUri and MAX_OG_VIGNETTE_BYTES is 2 MiB
    expect(MAX_OG_VIGNETTE_BYTES).toBe(2 * 1024 * 1024);
    expect(await resolveVignetteDataUri('/media/webp-thumb.webp', ports.mediaStore)).toBeUndefined();

    // 2. WebP thumb_url automatically fails over to JPEG portrait_url, AND >300 KiB PNG keeps portrait without fallback
    const largePortraitPng = new Uint8Array(360 * 1024);
    largePortraitPng.set(PNG_MAGIC, 0);
    const failoverSvgs: string[] = [];
    const failoverRes = await handleDynamicOgRequest({
      pathname: `/og/person/${personWebpThumb.id}.png`,
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          failoverSvgs.push(svg);
          return svg.includes('<image ') ? largePortraitPng : TINY_PNG_BYTES;
        },
      },
    });
    expect(failoverRes?.status).toBe(200);
    expect(failoverSvgs).toHaveLength(1);
    expect(failoverSvgs[0]).toContain('data:image/jpeg;base64,');
    expect(failoverSvgs[0]).toContain('preserveAspectRatio="xMidYMin slice"');
    expect(failoverSvgs[0]).not.toMatch(/built with kinloom/i);
    expect((await failoverRes!.arrayBuffer()).byteLength).toBe(largePortraitPng.byteLength);

    // 3. Linked portrait media resolves (skipping WebP thumb_file -> failing over to JPEG file)
    const mediaSvgs: string[] = [];
    const mediaRes = await handleDynamicOgRequest({
      pathname: `/og/person/${personMediaOnly.id}.png`,
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          mediaSvgs.push(svg);
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(mediaRes?.status).toBe(200);
    expect(mediaSvgs).toHaveLength(1);
    expect(mediaSvgs[0]).toContain('Samuel Alder');
    expect(mediaSvgs[0]).toContain('data:image/jpeg;base64,');
    expect(mediaSvgs[0]).not.toMatch(/built with kinloom/i);

    // 4. Portrait media linked to ANY living person is strictly excluded (fail-closed privacy)
    const jointSvgs: string[] = [];
    const jointRes = await handleDynamicOgRequest({
      pathname: `/og/person/${personJointLivingMedia.id}.png`,
      origin,
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          jointSvgs.push(svg);
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(jointRes?.status).toBe(200);
    expect(jointSvgs).toHaveLength(1);
    expect(jointSvgs[0]).toContain('Thomas Alder');
    expect(jointSvgs[0]).not.toContain('<image ');
  });

  it('avoids duplicate getLivingPersonIds and getEntity calls on /recipes/:slug head rewrites and /og/recipe/:slug.png', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
      brand: { dynamicOg: true },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const recipesRepo = new InMemoryRecipesRepository();
    await recipesRepo.createRecipe({
      id: 'rec_1',
      data: {
        slug: 'grandma-apple-pie',
        title: 'Grandma Apple Pie',
        summary: 'Heirloom pie crust.',
        story_md: '',
        ingredients: [{ id: 'ing_1', quantity: '4', unit: 'cups', item: 'apples', note: '', group: '' }],
        steps: [{ id: 'stp_1', instruction: 'Bake until golden', note: '' }],
        prep_minutes: 20,
        cook_minutes: 45,
        servings: '8',
        course: 'dessert',
        tags: [],
        provenance_note: '',
        source_era: '1930s',
        attributed_person_id: 'per_deceased',
      },
      actor: { id: 'steward@example.org', name: 'Steward' },
      nowIso: clock.nowIso(),
    });
    const recipesPlugin = createRecipesServerPlugin({ repository: recipesRepo });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_deceased',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_deceased',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1880-04-12',
            death_edtf: '1955-11-03',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased person',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_living',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            is_living: true,
            birth_edtf: '1992-06-15',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed living person',
        },
      ],
    });

    const getLivingSpy = vi.spyOn(ports.repository, 'getLivingPersonIds');
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getEntitiesBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBatch');

    const server = createKinloomServer({
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      siteConfig,
      ports: {
        ...ports,
        clock,
        plugins: [recipesPlugin],
        ogImageRasterizer: {
          async rasterizeSvgToPng() {
            return TINY_PNG_BYTES;
          },
        },
        assetHandler: {
          async fetch() {
            return new Response(
              '<!doctype html><html><head><title>Alder Family Archive</title></head><body></body></html>',
              { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
            );
          },
        },
      },
    });

    // 1. Cold /recipes/:slug HTML head rewrite: 1 getLivingPersonIds, 1 getEntity, 1 getEntitiesBatch
    const htmlRes = await server.fetch(new Request('https://archive.example.com/recipes/grandma-apple-pie'));
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Grandma Apple Pie');
    expect(getLivingSpy).toHaveBeenCalledTimes(1);
    expect(getEntitySpy).toHaveBeenCalledTimes(1);
    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(1);

    // 2. Warm /og/recipe/:slug.png: 1 getLivingPersonIds, 1 getEntity, 0 additional getEntitiesBatch (cached!)
    getLivingSpy.mockClear();
    getEntitySpy.mockClear();
    getEntitiesBatchSpy.mockClear();
    const ogRes = await server.fetch(
      new Request('https://archive.example.com/og/recipe/grandma-apple-pie.png')
    );
    expect(ogRes.status).toBe(200);
    expect(getLivingSpy).toHaveBeenCalledTimes(1);
    expect(getEntitySpy).toHaveBeenCalledTimes(1);
    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(0);
  });

  it('probes R2 portrait vignette candidates in parallel, preserves precedence, and cancels non-winning streams', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const clock = new FixedClock('2026-12-10T12:00:00Z');

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_parallel',
          slug: 'sidney-parallel',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_parallel',
            slug: 'sidney-parallel',
            full_name: 'Sidney Parallel',
            given_name: 'Sidney',
            surname: 'Parallel',
            is_living: false,
            birth_edtf: '1880-04-12',
            death_edtf: '1955-11-03',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            thumb_url: 'thumbs/sidney.webp',
            portrait_url: 'portraits/sidney.jpg',
          },
          summary: 'Seed person with WebP thumb and JPEG portrait',
        },
      ],
    });

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const cancelledKeys: string[] = [];
    const activeProbeCount = { current: 0, max: 0 };
    const makeStream = (bytes: Uint8Array, key: string): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
        cancel() {
          cancelledKeys.push(key);
        },
      });

    const delayedMediaStore: MediaStore = {
      async head() {
        return { exists: false };
      },
      async put() {},
      async get(key: string) {
        activeProbeCount.current += 1;
        activeProbeCount.max = Math.max(activeProbeCount.max, activeProbeCount.current);
        await new Promise((r) => setTimeout(r, 15));
        activeProbeCount.current -= 1;

        if (key === 'media/thumbs/sidney.webp') {
          return {
            key,
            contentType: 'image/webp',
            sizeBytes: 12,
            body: makeStream(
              new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
              key
            ),
          };
        }
        if (key === 'media/portraits/sidney.jpg') {
          return {
            key,
            contentType: 'image/jpeg',
            sizeBytes: jpegBytes.byteLength,
            body: makeStream(jpegBytes, key),
          };
        }
        if (key === 'portraits/sidney.jpg') {
          return {
            key,
            contentType: 'image/png',
            sizeBytes: TINY_PNG_BYTES.byteLength,
            body: makeStream(TINY_PNG_BYTES, key),
          };
        }
        return null;
      },
    };

    const svgs: string[] = [];
    const res = await handleDynamicOgRequest({
      pathname: '/og/person/sidney-parallel.png',
      origin: 'https://archive.example.com',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      siteConfig,
      repository: ports.repository,
      mediaStore: delayedMediaStore,
      ogImageRasterizer: {
        async rasterizeSvgToPng(svg) {
          svgs.push(svg);
          return TINY_PNG_BYTES;
        },
      },
    });

    expect(res?.status).toBe(200);
    expect(svgs).toHaveLength(1);
    // WebP thumb rejected, media/portraits/sidney.jpg (JPEG) wins over portraits/sidney.jpg (PNG)
    expect(svgs[0]).toContain('data:image/jpeg;base64,');
    // Probes ran in parallel (max concurrency >= 2)
    expect(activeProbeCount.max).toBeGreaterThanOrEqual(2);
    // Both the rejected WebP stream and the non-winning PNG stream were canceled
    expect(cancelledKeys).toContain('media/thumbs/sidney.webp');
    expect(cancelledKeys).toContain('portraits/sidney.jpg');
  });

  it('encodes vignette base64 across remainder lengths, non-zero byteOffset subarrays, and pure-Web lookup fallback', async () => {
    // Capture native Buffer before any stubbing.
    const NativeBuffer = Buffer;
    const toNativeBase64 = (bytes: Uint8Array): string =>
      NativeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

    // Build synthetic PNG-prefixed payloads with len % 3 === 0, 1, and 2, covering all byte values 0x00..0xFF
    // (including 0x80..0x9F which break under TextDecoder('latin1') + btoa).
    const makePayload = (totalLength: number): Uint8Array => {
      const buf = new Uint8Array(totalLength);
      buf.set(PNG_MAGIC, 0);
      for (let i = PNG_MAGIC.length; i < totalLength; i += 1) {
        buf[i] = i & 0xff;
      }
      return buf;
    };

    const payloadRem0 = makePayload(270); // 270 % 3 === 0
    const payloadRem1 = makePayload(271); // 271 % 3 === 1
    const payloadRem2 = makePayload(272); // 272 % 3 === 2

    // Create a subarray with non-zero byteOffset and trailing sentinel bytes.
    const backing = new Uint8Array(payloadRem2.byteLength + 17);
    backing.fill(0xee);
    backing.set(payloadRem2, 9);
    const offsetSubarray = backing.subarray(9, 9 + payloadRem2.byteLength);
    expect(offsetSubarray.byteOffset).toBe(9);
    expect(offsetSubarray.byteLength).toBe(payloadRem2.byteLength);

    const payloadsByKey: Record<string, Uint8Array> = {
      'media/rem0.png': payloadRem0,
      'media/rem1.png': payloadRem1,
      'media/rem2.png': payloadRem2,
      'media/subarray.png': offsetSubarray,
    };

    const mediaStore: MediaStore = {
      async head() {
        return { exists: false };
      },
      async put() {},
      async get(key: string) {
        const bytes = payloadsByKey[key];
        if (!bytes) {
          return null;
        }
        return {
          key,
          contentType: 'image/png',
          sizeBytes: bytes.byteLength,
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
        };
      },
    };

    // 1. Default runtime path (native toBase64 or Buffer)
    const boundaryLengths = [0, 1, 2, 3, 4, 5, 6, 256, 32767, 32768, 32769, 65537];
    const makeArbitraryBytes = (length: number): Uint8Array => {
      const out = new Uint8Array(length);
      for (let i = 0; i < length; i += 1) {
        out[i] = (i * 31 + 17) & 0xff;
      }
      return out;
    };
    const makeSlicedView = (source: Uint8Array, offset: number, trailing: number): Uint8Array => {
      const backingBuf = new Uint8Array(offset + source.byteLength + trailing);
      backingBuf.fill(0xa5);
      backingBuf.set(source, offset);
      return backingBuf.subarray(offset, offset + source.byteLength);
    };
    const all256 = Uint8Array.from({ length: 256 }, (_, i) => i);

    const assertAllByteCasesMatchNative = (): void => {
      expect(bytesToBase64(all256)).toBe(toNativeBase64(all256));
      const sliced256 = makeSlicedView(all256, 13, 19);
      expect(sliced256.byteOffset).toBe(13);
      expect(sliced256.byteLength).toBe(256);
      expect(bytesToBase64(sliced256)).toBe(toNativeBase64(sliced256));

      for (const len of boundaryLengths) {
        const raw = makeArbitraryBytes(len);
        const expected = toNativeBase64(raw);
        expect(bytesToBase64(raw)).toBe(expected);
        const sliced = makeSlicedView(raw, 7, 11);
        expect(sliced.byteOffset).toBe(7);
        expect(sliced.byteLength).toBe(len);
        expect(bytesToBase64(sliced)).toBe(expected);
      }
    };

    assertAllByteCasesMatchNative();
    for (const [key, payload] of Object.entries(payloadsByKey)) {
      const expected = toNativeBase64(payload);
      expect(bytesToBase64(payload)).toBe(expected);
      expect(await resolveVignetteDataUri(`/${key}`, mediaStore)).toBe(`data:image/png;base64,${expected}`);
    }

    // 2. Tier 1 path: Uint8Array.toBase64 is preferred when available
    const customBytes = new Uint8Array([0x4d, 0x61, 0x6e]) as Uint8Array & { toBase64?: () => string };
    const toBase64Spy = vi.fn(() => 'TWFu');
    customBytes.toBase64 = toBase64Spy;
    expect(bytesToBase64(customBytes)).toBe('TWFu');
    expect(toBase64Spy).toHaveBeenCalledTimes(1);

    // 3. Tier 2 path: Buffer.from(bytes.buffer, bytes.byteOffset, len) when Uint8Array.prototype.toBase64 is unavailable
    const protoDescriptor = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64');
    if (protoDescriptor) {
      Object.defineProperty(Uint8Array.prototype, 'toBase64', {
        value: undefined,
        configurable: true,
        writable: true,
      });
    }
    try {
      assertAllByteCasesMatchNative();
      for (const payload of Object.values(payloadsByKey)) {
        const expected = toNativeBase64(payload);
        expect(bytesToBase64(payload)).toBe(expected);
      }

      // 4. Tier 3 path: Pure-Web lookup fallback when both Uint8Array.prototype.toBase64 and Buffer are unavailable
      vi.stubGlobal('Buffer', undefined);
      assertAllByteCasesMatchNative();
      for (const [key, payload] of Object.entries(payloadsByKey)) {
        const expected = toNativeBase64(payload);
        expect(bytesToBase64(payload)).toBe(expected);
        expect(await resolveVignetteDataUri(`/${key}`, mediaStore)).toBe(`data:image/png;base64,${expected}`);
      }
    } finally {
      vi.unstubAllGlobals();
      if (protoDescriptor) {
        Object.defineProperty(Uint8Array.prototype, 'toBase64', protoDescriptor);
      }
    }
  });

  it('returns 200 with empty bodies and expected headers on HEAD requests for person, place, and recipe OG PNG routes', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
      brand: { dynamicOg: true },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const clock = new FixedClock('2026-12-10T12:00:00Z');
    const recipesRepo = new InMemoryRecipesRepository();
    await recipesRepo.createRecipe({
      id: 'rec_head',
      data: {
        slug: 'head-apple-pie',
        title: 'Head Apple Pie',
        summary: 'Heirloom pie crust.',
        story_md: '',
        ingredients: [{ id: 'ing_1', quantity: '4', unit: 'cups', item: 'apples', note: '', group: '' }],
        steps: [{ id: 'stp_1', instruction: 'Bake until golden', note: '' }],
        prep_minutes: 20,
        cook_minutes: 45,
        servings: '8',
        course: 'dessert',
        tags: [],
        provenance_note: '',
        source_era: '1930s',
        attributed_person_id: 'per_head_person',
      },
      actor: { id: 'steward@example.org', name: 'Steward' },
      nowIso: clock.nowIso(),
    });
    const recipesPlugin = createRecipesServerPlugin({ repository: recipesRepo });

    const headPlace: Place = {
      id: 'plc_head_place',
      slug: 'alder-harbor',
      name: 'Alder Harbor',
      full_name: 'Alder Harbor, Ohio',
      place_type: 'town',
      parent_id: null,
      lat: 41.5,
      lng: -81.7,
      summary: 'Coastal settlement.',
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_head_person',
          slug: 'sidney-head',
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_head_person',
            slug: 'sidney-head',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            is_living: false,
            birth_edtf: '1880-04-12',
            death_edtf: '1955-11-03',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
          summary: 'Seed deceased person for HEAD OG test',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: headPlace.id,
          slug: headPlace.slug,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(headPlace),
          summary: 'Seed place for HEAD OG test',
        },
      ],
    });

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        clock,
        plugins: [recipesPlugin],
        ogImageCache: new InMemoryOgImageCache(),
        ogImageRasterizer: {
          async rasterizeSvgToPng() {
            return TINY_PNG_BYTES;
          },
        },
      },
      sessionSecret: 'test-session-secret-0123456789abcdef',
      mode: 'public',
    });

    const paths = [
      '/og/person/per_head_person.png',
      '/og/place/plc_head_place.png',
      '/og/recipe/head-apple-pie.png',
    ];

    for (const ogPath of paths) {
      const missRes = await server.fetch(
        new Request(`https://archive.example.com${ogPath}`, { method: 'HEAD' })
      );
      expect(missRes.status).toBe(200);
      expect(missRes.headers.get('content-type')).toBe('image/png');
      expect(missRes.headers.get('content-length')).toBe(String(TINY_PNG_BYTES.byteLength));
      expect(missRes.headers.get('cache-control')).toBe(PUBLIC_OG_CACHE_CONTROL);
      expect(missRes.headers.get('referrer-policy')).toBe('same-origin');
      expect(missRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(missRes.headers.get('x-kinloom-og-cache')).toBe('miss');
      expect((await missRes.arrayBuffer()).byteLength).toBe(0);

      const hitRes = await server.fetch(
        new Request(`https://archive.example.com${ogPath}`, { method: 'HEAD' })
      );
      expect(hitRes.status).toBe(200);
      expect(hitRes.headers.get('content-type')).toBe('image/png');
      expect(hitRes.headers.get('content-length')).toBe(String(TINY_PNG_BYTES.byteLength));
      expect(hitRes.headers.get('cache-control')).toBe(PUBLIC_OG_CACHE_CONTROL);
      expect(hitRes.headers.get('referrer-policy')).toBe('same-origin');
      expect(hitRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(hitRes.headers.get('x-kinloom-og-cache')).toBe('hit');
      expect((await hitRes.arrayBuffer()).byteLength).toBe(0);

      const getRes = await server.fetch(
        new Request(`https://archive.example.com${ogPath}`, { method: 'GET' })
      );
      expect(getRes.status).toBe(200);
      expect(Object.fromEntries(hitRes.headers.entries())).toEqual(
        Object.fromEntries(getRes.headers.entries())
      );
      const getBytes = new Uint8Array(await getRes.arrayBuffer());
      expect(getBytes).toEqual(TINY_PNG_BYTES);
    }
  });

  it('mints, verifies, and enforces fail-closed privacy for signed ?og= keys across all 13 non-root routes and canonical filters', async () => {
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Synthetic private archive for full v1 signed OG key coverage.',
        footerCredit: 'Built with Kinloom',
      },
      brand: { dynamicOg: true },
      branches: [
        { id: 'alder', label: 'Alder' },
        { id: 'cedar', label: 'Cedar' },
      ],
      migrationEras: [
        { id: 'migration', label: 'Great Migration', startYear: 1880, endYear: 1930 },
        { id: 'pioneer', label: 'Pioneer Era', startYear: 1830, endYear: 1879 },
      ],
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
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
    await recipesRepo.createRecipe({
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
      title: 'Jordan Alder Today',
      summary: 'Modern living-person story.',
      format: 'scroll',
      citations: [],
      beats: [{ id: 'b1', key: 'k1', title: 'Today', body: 'Living.', caption: '2026', citationIds: [] }],
    });

    const renderedSvgs: string[] = [];
    const sessionSecret = '0123456789abcdef0123456789abcdef0123456789abcdef';
    const origin = 'https://archive.example.test';
    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: {
          async fetch(request) {
            const reqPath = new URL(request.url).pathname;
            if (reqPath === '/stories/harbor-crossing.story.json') {
              return new Response(deceasedStoryJson, {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            if (reqPath === '/stories/jordan-modern-story.story.json') {
              return new Response(livingStoryJson, {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return createStubAssetHandler().fetch(request);
          },
        },
        ogImageRasterizer: {
          async rasterizeSvgToPng(svg) {
            renderedSvgs.push(svg);
            return TINY_PNG_BYTES;
          },
        },
        plugins: [recipesPlugin],
      },
      sessionSecret,
      mode: 'private',
    });

    await ports.repository.upsertUser({
      email: 'steward@archive.example.test',
      display_name: 'Archive Steward',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const editorToken = await signSessionToken({
      secret: sessionSecret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@archive.example.test',
        display_name: 'Archive Steward',
        role: 'editor',
      },
    });
    const editorCookie = `${PROD_SESSION_COOKIE_NAME}=${editorToken}`;
    const mintKey = async (path: string): Promise<Response> =>
      server.fetch(
        new Request(`${origin}/api/og/preview-key`, {
          method: 'POST',
          headers: {
            cookie: editorCookie,
            origin,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ path }),
        })
      );

    // 1. Parameter-less v1 serialization stays byte-for-byte compatible; sorted canonical query order
    expect(serializeOgPreviewTarget({ kind: 'person', id: 'per_1' })).toBe('person:per_1');
    expect(serializeOgPreviewTarget({ kind: 'place', id: 'plc_1' })).toBe('place:plc_1');
    expect(serializeOgPreviewTarget({ kind: 'tree' })).toBe('tree');
    expect(serializeOgPreviewTarget({ kind: 'map' })).toBe('map');
    expect(serializeOgPreviewTarget({ kind: 'kinship' })).toBe('kinship');
    expect(serializeOgPreviewTarget({ kind: 'tree', focus: 'per_1', branch: 'alder' })).toBe(
      'tree?branch=alder&focus=per_1'
    );
    expect(
      serializeOgPreviewTarget({
        kind: 'map',
        year: '1900',
        place: 'plc_1',
        person: 'per_1',
        era: 'migration',
      })
    ).toBe('map?era=migration&person=per_1&place=plc_1&year=1900');

    // 2. All 13 non-root routes mint valid v1.<hmac> keys
    const allThirteenPaths = [
      `/person/${deceased.slug}`,
      `/place/${harborPlace.slug}`,
      '/tree',
      '/map',
      '/kinship',
      '/stories',
      '/stories/harbor-crossing',
      '/recipes',
      '/recipes/cardamom-rolls',
      '/books',
      '/time',
      '/evidence',
      '/places',
    ];
    const mintedKeys = new Map<string, string>();
    for (const routePath of allThirteenPaths) {
      const res = await mintKey(routePath);
      expect(res.status, routePath).toBe(200);
      const body = (await res.json()) as { key: string | null; query_param: string };
      expect(isWellFormedOgPreviewKey(body.key), routePath).toBe(true);
      mintedKeys.set(routePath, body.key as string);
    }

    // 3. Living-person checks fail closed with 403 on living entities, stories, recipes, and filters
    for (const forbiddenPath of [
      `/person/${living.slug}`,
      '/stories/jordan-modern-story',
      '/recipes/living-attributed-chili',
      `/tree?focus=${living.slug}`,
      `/tree?focus=${living.id}&branch=alder`,
      `/map?person=${living.slug}&era=migration`,
      `/kinship?from=${deceased.slug}&to=${living.slug}`,
      `/kinship?from=${living.slug}&to=${deceased.slug}`,
    ]) {
      const res = await mintKey(forbiddenPath);
      expect(res.status, forbiddenPath).toBe(403);
    }

    // Missing story / recipe slugs return { key: null }
    expect(await (await mintKey('/stories/does-not-exist')).json()).toEqual({
      key: null,
      query_param: 'og',
    });
    expect(await (await mintKey('/recipes/does-not-exist')).json()).toEqual({
      key: null,
      query_param: 'og',
    });

    // 4. Secondary routes (/stories/:slug, /recipes/:slug, /books, /time, /evidence, /places) unfurl HTML & PNG
    const storyKey = mintedKeys.get('/stories/harbor-crossing')!;
    const storyHtml = await (
      await server.fetch(new Request(`${origin}/stories/harbor-crossing?og=${storyKey}`))
    ).text();
    expect(storyHtml).toContain('The Harbor Crossing');
    const storyImgMatch = storyHtml.match(/<meta property="og:image" content="([^"]+)"/);
    expect(storyImgMatch?.[1]).toBe(`${origin}/og/story/harbor-crossing.png?og=${storyKey}`);
    const storyPngRes = await server.fetch(new Request(storyImgMatch![1]!));
    expect(storyPngRes.status).toBe(200);
    expect(storyPngRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(renderedSvgs.at(-1)).toContain('The Harbor Crossing');

    const recipeKey = mintedKeys.get('/recipes/cardamom-rolls')!;
    const recipeHtml = await (
      await server.fetch(new Request(`${origin}/recipes/cardamom-rolls?og=${recipeKey}`))
    ).text();
    expect(recipeHtml).toContain('Cardamom Farmhouse Rolls');
    const recipeImgMatch = recipeHtml.match(/<meta property="og:image" content="([^"]+)"/);
    expect(recipeImgMatch?.[1]).toBe(`${origin}/og/recipe/cardamom-rolls.png?og=${recipeKey}`);
    const recipePngRes = await server.fetch(new Request(recipeImgMatch![1]!));
    expect(recipePngRes.status).toBe(200);
    expect(recipePngRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(renderedSvgs.at(-1)).toContain('Cardamom Farmhouse');
    expect(renderedSvgs.at(-1)).toContain('Rolls');
    expect(renderedSvgs.at(-1)).toContain('FROM MARTHA ALDER');

    const booksKey = mintedKeys.get('/books')!;
    const booksPngRes = await server.fetch(new Request(`${origin}/og/books.png?og=${booksKey}`));
    expect(booksPngRes.status).toBe(200);
    expect(booksPngRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(renderedSvgs.at(-1)).toContain('Family Book');

    // 5. Filtered routes mint keys, render bound query context in HTML & PNG, ignore unknown params, and reject tampering
    const filteredTreeMint = (await (
      await mintKey(`/tree?focus=${deceased.slug}&branch=alder&utm_source=sms`)
    ).json()) as { key: string };
    expect(isWellFormedOgPreviewKey(filteredTreeMint.key)).toBe(true);
    const filteredTreeKey = filteredTreeMint.key;

    const filteredTreeHtml = await (
      await server.fetch(
        new Request(`${origin}/tree?focus=${deceased.slug}&branch=alder&utm_source=sms&og=${filteredTreeKey}`)
      )
    ).text();
    expect(filteredTreeHtml).toContain('Arthur Alder — Family Tree');
    const treeCanonicalMatch = filteredTreeHtml.match(/<link rel="canonical" href="([^"]+)"/);
    expect(treeCanonicalMatch?.[1]).toBe(
      `${origin}/tree?focus=${deceased.id}&amp;branch=alder&amp;og=${filteredTreeKey}`
    );
    const treeImgMatch = filteredTreeHtml.match(/<meta property="og:image" content="([^"]+)"/);
    const treeImgUrl = treeImgMatch![1]!.replaceAll('&amp;', '&');
    expect(treeImgUrl).toBe(`${origin}/og/tree.png?focus=${deceased.id}&branch=alder&og=${filteredTreeKey}`);
    const treePngRes = await server.fetch(new Request(treeImgUrl));
    expect(treePngRes.status).toBe(200);
    expect(treePngRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect(renderedSvgs.at(-1)).toContain('Arthur Alder');
    expect(renderedSvgs.at(-1)).toContain('Alder branch');

    // Tampering with bound query params fails HMAC -> 403 on PNG and generic site card on HTML
    const tamperedTreePng = await server.fetch(
      new Request(`${origin}/og/tree.png?focus=${martha.id}&branch=alder&og=${filteredTreeKey}`)
    );
    expect(tamperedTreePng.status).toBe(403);
    const tamperedBranchPng = await server.fetch(
      new Request(`${origin}/og/tree.png?focus=${deceased.id}&branch=cedar&og=${filteredTreeKey}`)
    );
    expect(tamperedBranchPng.status).toBe(403);
    const tamperedTreeHtml = await (
      await server.fetch(
        new Request(`${origin}/tree?focus=${martha.slug}&branch=alder&og=${filteredTreeKey}`)
      )
    ).text();
    expect(tamperedTreeHtml).toContain('<title>Alder Family Archive</title>');
    expect(tamperedTreeHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);

    // Filtered /map, /kinship, /time, /evidence
    const mapEraKey = ((await (await mintKey('/map?era=migration')).json()) as { key: string }).key;
    const mapEraHtml = await (
      await server.fetch(new Request(`${origin}/map?era=migration&og=${mapEraKey}`))
    ).text();
    expect(mapEraHtml).toContain('Great Migration');
    const mapImgUrl = mapEraHtml
      .match(/<meta property="og:image" content="([^"]+)"/)![1]!
      .replaceAll('&amp;', '&');
    expect(mapImgUrl).toBe(`${origin}/og/map.png?era=migration&og=${mapEraKey}`);
    expect((await server.fetch(new Request(mapImgUrl))).status).toBe(200);
    expect(renderedSvgs.at(-1)).toContain('Migration Map · Great');
    expect(renderedSvgs.at(-1)).toContain('>Migration<');
    expect((await server.fetch(new Request(`${origin}/og/map.png?era=pioneer&og=${mapEraKey}`))).status).toBe(
      403
    );

    const kinshipPairKey = (
      (await (await mintKey(`/kinship?from=${deceased.slug}&to=${martha.slug}`)).json()) as { key: string }
    ).key;
    const kinshipHtml = await (
      await server.fetch(
        new Request(`${origin}/kinship?from=${deceased.slug}&to=${martha.slug}&og=${kinshipPairKey}`)
      )
    ).text();
    expect(kinshipHtml).toContain('Arthur Alder &amp; Martha Alder');
    const kinshipImgUrl = kinshipHtml
      .match(/<meta property="og:image" content="([^"]+)"/)![1]!
      .replaceAll('&amp;', '&');
    expect(kinshipImgUrl).toBe(
      `${origin}/og/kinship.png?from=${deceased.id}&to=${martha.id}&og=${kinshipPairKey}`
    );
    expect((await server.fetch(new Request(kinshipImgUrl))).status).toBe(200);
    expect(renderedSvgs.at(-1)).toContain('Arthur Alder &amp; Martha');
    expect(renderedSvgs.at(-1)).toContain('>Alder<');

    const timeYearKey = ((await (await mintKey('/time?year=1920')).json()) as { key: string }).key;
    const timePngRes = await server.fetch(new Request(`${origin}/og/time.png?year=1920&og=${timeYearKey}`));
    expect(timePngRes.status).toBe(200);
    expect(renderedSvgs.at(-1)).toContain('Historical Snapshot');
    expect(renderedSvgs.at(-1)).toContain('1920');
    expect(
      (await server.fetch(new Request(`${origin}/og/time.png?year=1925&og=${timeYearKey}`))).status
    ).toBe(403);

    const evidenceTabKey = ((await (await mintKey('/evidence?tab=sources')).json()) as { key: string }).key;
    const evidencePngRes = await server.fetch(
      new Request(`${origin}/og/evidence.png?tab=sources&og=${evidenceTabKey}`)
    );
    expect(evidencePngRes.status).toBe(200);
    expect(renderedSvgs.at(-1)).toContain('Sources');
    expect(
      (await server.fetch(new Request(`${origin}/og/evidence.png?tab=conflicts&og=${evidenceTabKey}`))).status
    ).toBe(403);

    // 6. Active /invite/:token?next=... preserves filtered route context in canonicalUrl and og:image
    const inviteRes = await server.fetch(
      new Request(`${origin}/api/invites/personal`, {
        method: 'POST',
        headers: {
          cookie: editorCookie,
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ next: `/tree?focus=${deceased.slug}&branch=alder` }),
      })
    );
    expect(inviteRes.status).toBe(201);
    const inviteJson = (await inviteRes.json()) as { invite: { token: string }; share_url: string };
    const inviteFilteredHtml = await (
      await server.fetch(
        new Request(inviteJson.share_url, {
          headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' },
        })
      )
    ).text();
    expect(inviteFilteredHtml).toContain('Arthur Alder — Family Tree');
    const inviteCanonical = inviteFilteredHtml.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    expect(inviteCanonical).toContain(`/tree?focus=${deceased.id}&amp;branch=alder&amp;og=v1.`);
    const inviteImgUrl = inviteFilteredHtml
      .match(/<meta property="og:image" content="([^"]+)"/)![1]!
      .replaceAll('&amp;', '&');
    expect(inviteImgUrl).toContain(`/og/tree.png?focus=${deceased.id}&branch=alder&og=v1.`);
    expect((await server.fetch(new Request(inviteImgUrl))).status).toBe(200);

    // 7. HEAD on signed filtered OG route returns 200 with exact Content-Length and empty body (#279 compatibility)
    const headSignedRes = await server.fetch(new Request(inviteImgUrl, { method: 'HEAD' }));
    expect(headSignedRes.status).toBe(200);
    expect(headSignedRes.headers.get('content-type')).toBe('image/png');
    expect(headSignedRes.headers.get('content-length')).toBe(String(TINY_PNG_BYTES.byteLength));
    expect(headSignedRes.headers.get('cache-control')).toBe(PRIVATE_OG_CACHE_CONTROL);
    expect((await headSignedRes.arrayBuffer()).byteLength).toBe(0);

    // 8. Cross-route replay rejection (same filter values on different routes must not validate)
    expect(
      (await server.fetch(new Request(`${origin}/og/time.png?era=migration&og=${mapEraKey}`))).status
    ).toBe(403);
    expect((await server.fetch(new Request(`${origin}/og/map.png?year=1920&og=${timeYearKey}`))).status).toBe(
      403
    );

    // 9. Delimiter-collision resistance in canonical target serialization
    expect(serializeOgPreviewTarget({ kind: 'tree', branch: 'alder&focus=p1' })).not.toBe(
      serializeOgPreviewTarget({ kind: 'tree', branch: 'alder', focus: 'p1' })
    );
    expect(serializeOgPreviewTarget({ kind: 'stories' })).not.toBe(
      serializeOgPreviewTarget({ kind: 'story', slug: 'stories' })
    );

    // 10. Path traversal, double-slash, and encoded-slash rejection
    for (const badPath of [
      '//person/arthur-alder',
      '/person//arthur-alder',
      '/person/../arthur-alder',
      '/recipes/..',
      '/recipes/cardamom%2Frolls',
      '/stories/..%2Fharbor-crossing',
      '/tree\\..\\person\\arthur-alder',
    ]) {
      const badResolved = await resolveOgPreviewTargetForPath({
        pathname: badPath,
        entityStore: ports.repository,
        siteConfig,
        clock: ports.clock,
      });
      expect(badResolved).toEqual({ status: 'ineligible' });
    }

    // 11. Effective-living cutoff enforcement (is_living: false within cutoff without death_edtf)
    const cutoffLiving: RawPerson = {
      ...deceased,
      id: 'per_cutoff_living',
      slug: 'cutoff-living',
      full_name: 'Jordan Alder',
      given_name: 'Jordan',
      is_living: false,
      birth_edtf: '1988',
      death_edtf: '',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: cutoffLiving.id,
          slug: cutoffLiving.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed cutoff-living person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(cutoffLiving),
        },
      ],
    });
    for (const cutoffPath of [
      `/person/${cutoffLiving.slug}`,
      `/tree?focus=${cutoffLiving.slug}&branch=alder`,
      `/map?person=${cutoffLiving.slug}&era=migration`,
      `/kinship?from=${deceased.slug}&to=${cutoffLiving.slug}`,
    ]) {
      const cutoffMint = await mintKey(cutoffPath);
      expect(cutoffMint.status).toBe(403);
    }

    // 12. Oversized/unknown query params are stripped without affecting canonical signature
    const oversizedSuffix = `noise=${'x'.repeat(512)}&branch=${'y'.repeat(512)}`;
    const normalizedTimeRes = await server.fetch(
      new Request(`${origin}/og/time.png?year=1920&${oversizedSuffix}&og=${timeYearKey}`)
    );
    expect(normalizedTimeRes.status).toBe(200);
  });

  it('preserves createPrivacyAndOgRouteHandler compatibility for /privacy, /og/site.png, and unmatched paths', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    const handler = createPrivacyAndOgRouteHandler({
      siteConfig,
      entityStore: ports.repository,
      clock: new FixedClock('2026-06-01T00:00:00Z'),
      mode: 'public',
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return new Uint8Array(TINY_PNG_BYTES);
        },
      },
    });

    const privacyRes = await handler({
      pathname: '/privacy',
      origin: 'https://archive.example.test',
      method: 'GET',
      isSecure: true,
    });
    expect(privacyRes?.status).toBe(200);
    expect(await privacyRes?.text()).toContain('Privacy Policy');

    const siteOgRes = await handler({
      pathname: '/og/site.png',
      origin: 'https://archive.example.test',
      method: 'GET',
      isSecure: true,
    });
    expect(siteOgRes?.status).toBe(200);
    expect(siteOgRes?.headers.get('content-type')).toBe('image/png');

    const unmatchedRes = await handler({
      pathname: '/api/health',
      origin: 'https://archive.example.test',
      method: 'GET',
      isSecure: true,
    });
    expect(unmatchedRes).toBeNull();
  });

  it('serves live /sitemap.xml with public stories and manifest ETag invalidation, emits Article JSON-LD on /stories/:slug, and embeds safe story OG vignettes with byte-budget fallback', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const pngBytes = new Uint8Array(TINY_PNG_BYTES);
    const pngSha = await sha256Hex(pngBytes);
    const jpegBytes = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const jpegSha = await sha256Hex(jpegBytes);

    await ports.mediaStore.put({
      key: 'media/deceased-portrait.jpg',
      body: new Uint8Array(jpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: jpegSha,
    });
    await ports.mediaStore.put({
      key: 'media/living-linked-beat.jpg',
      body: new Uint8Array(jpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: jpegSha,
    });

    // Attach deceased portrait and a living-linked media item in repository
    const deceasedRow = await ports.repository.getEntity('person', deceased.id);
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deceased.id,
          slug: deceased.slug,
          action: 'update',
          expected_parent_revision_id: deceasedRow?.current_revision_id ?? null,
          summary: 'Add deceased portrait',
          has_primary_source: true,
          before_json: toEntityPayload(deceased),
          after_json: toEntityPayload({
            ...deceased,
            thumb_url: null,
            portrait_url: '/media/deceased-portrait.jpg',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'med_living_beat',
          slug: 'living-linked-beat',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-linked beat media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_living_beat',
            file: '/media/living-linked-beat.jpg',
            caption: 'Family photo with living relative',
            kind: 'family_photo',
            person_ids: [living.id],
          },
        },
      ],
    });

    const makeStoryJson = (overrides: Record<string, unknown>): Record<string, unknown> => ({
      schemaVersion: 1,
      format: 'scroll',
      id: 'story_harbor',
      slug: 'harbor-crossing',
      personId: deceased.id,
      title: 'Harbor Crossing',
      summary: 'Arthur Alder crossed Lake Erie in 1874.',
      publishedAt: '2026-03-15',
      author: 'Clara Alder',
      citations: [],
      beats: [
        {
          id: 'b1',
          key: 'b1',
          title: 'Departure',
          body: 'Departing the harbor.',
          caption: 'Harbor illustration',
          media: { asset: '/stories/assets/harbor-cover.png', alt: 'Harbor cover' },
          citationIds: [],
        },
      ],
      ...overrides,
    });

    let manifestVersion = 1;
    const storiesMap: Record<string, Record<string, unknown>> = {
      'harbor-crossing': makeStoryJson({}),
      'portrait-fallback-story': makeStoryJson({
        id: 'story_portrait_fallback',
        slug: 'portrait-fallback-story',
        title: 'Portrait Fallback Story',
        beats: [
          {
            id: 'b1',
            key: 'b1',
            title: 'External URL blocked',
            body: 'Should ignore external URL.',
            caption: 'Blocked',
            media: { asset: 'https://evil.example/ssrf.png', alt: 'External' },
            citationIds: [],
          },
          {
            id: 'b2',
            key: 'b2',
            title: 'Living-linked media blocked',
            body: 'Should ignore living-linked media.',
            caption: 'Living linked',
            media: { asset: '/media/living-linked-beat.jpg', alt: 'Living photo' },
            citationIds: [],
          },
          {
            id: 'b3',
            key: 'b3',
            title: 'Oversized asset blocked',
            body: 'Should ignore >2MiB asset.',
            caption: 'Oversized',
            media: { asset: '/stories/assets/oversized.png', alt: 'Oversized' },
            citationIds: [],
          },
        ],
      }),
      'living-story': makeStoryJson({
        id: 'story_living',
        slug: 'living-story',
        personId: living.id,
        title: 'Modern Story',
      }),
      'jordan-alder-story': makeStoryJson({
        id: 'story_living_slug',
        slug: 'jordan-alder-story',
        personId: deceased.id,
        title: 'Safe Title',
      }),
    };

    const oversizedAssetBytes = new Uint8Array(2 * 1024 * 1024 + 64);
    oversizedAssetBytes.set(pngBytes, 0);

    const baseHtml =
      '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>';
    const assetHandler: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/stories/stories-manifest.json') {
          const stories = [
            {
              id: 'story_harbor',
              slug: 'harbor-crossing',
              personId: deceased.id,
              title: 'Harbor Crossing',
              summary: 'Arthur Alder crossed Lake Erie in 1874.',
              format: 'scroll',
              beatCount: 1,
              citationCount: 0,
              publishedAt: '2026-03-15',
            },
            {
              id: 'story_portrait_fallback',
              slug: 'portrait-fallback-story',
              personId: deceased.id,
              title: 'Portrait Fallback Story',
              summary: 'Falls back to deceased portrait.',
              format: 'scroll',
              beatCount: 3,
              citationCount: 0,
              publishedAt: '2026-03-16',
            },
            {
              id: 'story_living',
              slug: 'living-story',
              personId: living.id,
              title: 'Modern Story',
              summary: 'Living person story.',
              format: 'scroll',
              beatCount: 1,
              citationCount: 0,
              publishedAt: '2026-03-17',
            },
            {
              id: 'story_living_slug',
              slug: 'jordan-alder-story',
              personId: deceased.id,
              title: 'Safe Title',
              summary: 'Living name in slug.',
              format: 'scroll',
              beatCount: 1,
              citationCount: 0,
              publishedAt: '2026-03-18',
            },
          ];
          return new Response(
            JSON.stringify({
              version: 1,
              updatedAt: manifestVersion === 1 ? '2026-03-15T00:00:00Z' : '2026-03-20T00:00:00Z',
              stories,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        const storyMatch = pathname.match(/^\/stories\/([^/]+)\.story\.json$/);
        if (storyMatch?.[1] && storiesMap[storyMatch[1]]) {
          return new Response(JSON.stringify(storiesMap[storyMatch[1]]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (pathname === '/stories/assets/harbor-cover.png') {
          return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (pathname === '/stories/assets/oversized.png') {
          return new Response(oversizedAssetBytes, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response(baseHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    };

    const capturedSvgs: string[] = [];
    let forceOversizedFirstPng = false;
    const rasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg: string) {
        capturedSvgs.push(svg);
        if (forceOversizedFirstPng && svg.includes('data:image/')) {
          return new Uint8Array(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 100);
        }
        return new Uint8Array(TINY_PNG_BYTES);
      },
    };

    const publicServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler, ogImageRasterizer: rasterizer },
      sessionSecret,
      mode: 'public',
    });

    // 1. Live /sitemap.xml includes /stories and public stories, excludes living stories, and invalidates ETag on manifest change
    const sitemapRes1 = await publicServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(sitemapRes1.status).toBe(200);
    const etag1 = sitemapRes1.headers.get('etag');
    expect(etag1).toBeTruthy();
    const sitemapXml1 = await sitemapRes1.text();
    expect(sitemapXml1).toContain(`<loc>${origin}/stories</loc>`);
    expect(sitemapXml1).toContain(`<loc>${origin}/stories/harbor-crossing</loc>`);
    expect(sitemapXml1).toContain(`<loc>${origin}/stories/portrait-fallback-story</loc>`);
    expect(sitemapXml1).not.toContain('living-story');
    expect(sitemapXml1).not.toContain('jordan-alder-story');

    manifestVersion = 2;
    const sitemapRes2 = await publicServer.fetch(
      new Request(`${origin}/sitemap.xml`, { headers: { 'if-none-match': etag1 ?? '' } })
    );
    expect(sitemapRes2.status).toBe(200);
    const etag2 = sitemapRes2.headers.get('etag');
    expect(etag2).toBeTruthy();
    expect(etag2).not.toBe(etag1);

    // 2. Public /stories/:slug emits Article JSON-LD; living /stories/:slug falls back to WebSite JSON-LD
    const storyHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/harbor-crossing`))
    ).text();
    const storyLdMatch = storyHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/);
    expect(storyLdMatch?.[1]).toBeTruthy();
    const storyLd = JSON.parse(storyLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(storyLd['@type']).toBe('Article');
    expect(storyLd['headline']).toBe('Harbor Crossing');
    expect(storyLd['datePublished']).toBe('2026-03-15');
    expect(storyLd['author']).toEqual({ '@type': 'Person', name: 'Clara Alder' });
    expect(storyLd['about']).toEqual({ '@type': 'Person', name: 'Arthur Alder' });

    const livingStoryHtml = await (
      await publicServer.fetch(new Request(`${origin}/stories/living-story`))
    ).text();
    const livingLdMatch = livingStoryHtml.match(/<script type="application\/ld\+json">([^<]+)<\/script>/);
    expect(livingLdMatch?.[1]).toBeTruthy();
    const livingLd = JSON.parse(livingLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(livingLd['@type']).toBe('WebSite');
    expect(livingStoryHtml).not.toContain('Modern Story');

    // 3. /og/story/:slug.png embeds beat PNG asset from assetHandler
    capturedSvgs.length = 0;
    const harborOgRes = await publicServer.fetch(new Request(`${origin}/og/story/harbor-crossing.png`));
    expect(harborOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');

    // 4. Rejects SSRF external URL, living-linked media, and oversized >2MiB asset, falling back to deceased subject portrait
    capturedSvgs.length = 0;
    const fallbackOgRes = await publicServer.fetch(
      new Request(`${origin}/og/story/portrait-fallback-story.png`)
    );
    expect(fallbackOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('data:image/jpeg;base64,');

    // 5. Triggers renderSvgWithoutVignette when rasterized PNG exceeds 1_500_000 bytes
    capturedSvgs.length = 0;
    forceOversizedFirstPng = true;
    const { ogImageCache: _omittedCache, ...uncachedPorts } = ports;
    const uncachedPublicServer = createKinloomServer({
      siteConfig,
      ports: { ...uncachedPorts, assetHandler, ogImageRasterizer: rasterizer },
      sessionSecret,
      mode: 'public',
    });
    const budgetOgRes = await uncachedPublicServer.fetch(
      new Request(`${origin}/og/story/harbor-crossing.png`)
    );
    expect(budgetOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(2);
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');
    expect(capturedSvgs[1]).not.toContain('data:image/');

    // 6. Private mode blocks unauthenticated /og/story/:slug.png
    const privateServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler, ogImageRasterizer: rasterizer },
      sessionSecret,
      mode: 'private',
    });
    const privateStoryOgRes = await privateServer.fetch(
      new Request(`${origin}/og/story/harbor-crossing.png`)
    );
    expect(privateStoryOgRes.status).toBe(403);
    expect(pngSha.length).toBeGreaterThan(0);
  });

  it('covers resolveAssetVignetteDataUri validation guards and live story sitemap/OG edge branches', async () => {
    // 1. Direct resolveAssetVignetteDataUri edge cases
    const stubHandler: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/stories/throw.png') {
          throw new Error('boom');
        }
        if (pathname === '/stories/missing.png') {
          return new Response('not found', { status: 404 });
        }
        if (pathname === '/stories/bad-mime.svg') {
          return new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        }
        if (pathname === '/stories/no-mime.bin') {
          return new Response(new Uint8Array(TINY_PNG_BYTES), { status: 200 });
        }
        if (pathname === '/stories/zero-len.png') {
          return new Response(new Uint8Array(TINY_PNG_BYTES), {
            status: 200,
            headers: { 'content-type': 'image/png', 'content-length': '0' },
          });
        }
        if (pathname === '/stories/too-big-header.png') {
          return new Response(new Uint8Array(TINY_PNG_BYTES), {
            status: 200,
            headers: { 'content-type': 'image/png', 'content-length': String(MAX_OG_VIGNETTE_BYTES + 1) },
          });
        }
        if (pathname === '/stories/bad-magic.png') {
          return new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), {
            status: 200,
            headers: { 'content-type': 'image/png', 'content-length': '8' },
          });
        }
        return new Response(new Uint8Array(TINY_PNG_BYTES), {
          status: 200,
          headers: { 'content-type': 'image/png; charset=binary' },
        });
      },
    };

    expect(await resolveAssetVignetteDataUri(null, stubHandler, origin)).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/ok.png', undefined, origin)).toBeUndefined();
    expect(
      await resolveAssetVignetteDataUri('https://evil.example/a.png', stubHandler, origin)
    ).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/throw.png', stubHandler, origin)).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/missing.png', stubHandler, origin)).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/bad-mime.svg', stubHandler, origin)).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/no-mime.bin', stubHandler, origin)).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/zero-len.png', stubHandler, origin)).toBeUndefined();
    expect(
      await resolveAssetVignetteDataUri('/stories/too-big-header.png', stubHandler, origin)
    ).toBeUndefined();
    expect(await resolveAssetVignetteDataUri('/stories/bad-magic.png', stubHandler, origin)).toBeUndefined();
    const okUri = await resolveAssetVignetteDataUri('stories/ok.png', stubHandler, origin);
    expect(okUri).toContain('data:image/png;base64,');

    // 2. Live /sitemap.xml story filtering edge cases: missing handler, 404/invalid manifest, empty/unsafe slugs,
    //    living narrative links, soft-deleted narrative/person, living title, and 0 surviving public stories.
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    // Seed a narrative linked to a living person, a soft-deleted narrative, and a soft-deleted person
    const deletedPerson: RawPerson = {
      ...deceased,
      id: 'per_soft_deleted',
      slug: 'soft-deleted-person',
      full_name: 'Soft Deleted',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deleted person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deletedPerson),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_living_linked',
          slug: 'living-linked-narrative',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-linked narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_living_linked',
            slug: 'living-linked-narrative',
            title: 'Family Notes',
            narrative_kind: 'biography',
            body_md: 'Notes.',
            person_ids: [deceased.id, living.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_soft_deleted',
          slug: 'soft-deleted-narrative',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed soft-deleted narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_soft_deleted',
            slug: 'soft-deleted-narrative',
            title: 'Old Notes',
            narrative_kind: 'biography',
            body_md: 'Old.',
            person_ids: [deceased.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });
    const delPersonRow = await ports.repository.getEntity('person', deletedPerson.id);
    const delNarRow = await ports.repository.getEntity('narrative', 'nar_soft_deleted');
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'delete',
          expected_parent_revision_id: delPersonRow?.current_revision_id ?? null,
          summary: 'Soft-delete person',
          has_primary_source: false,
          before_json: toEntityPayload(deletedPerson),
          after_json: null,
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_soft_deleted',
          slug: 'soft-deleted-narrative',
          action: 'delete',
          expected_parent_revision_id: delNarRow?.current_revision_id ?? null,
          summary: 'Soft-delete narrative',
          has_primary_source: false,
          before_json: delNarRow && 'data' in delNarRow ? delNarRow.data : null,
          after_json: null,
        },
      ],
    });

    // 2a. Missing assetHandler still serves sitemap cleanly without /stories
    const { assetHandler: _noHandler, ...portsWithoutHandler } = ports;
    const noHandlerServer = createKinloomServer({
      siteConfig,
      ports: portsWithoutHandler,
      sessionSecret,
      mode: 'public',
    });
    const noHandlerXml = await (await noHandlerServer.fetch(new Request(`${origin}/sitemap.xml`))).text();
    expect(noHandlerXml).not.toContain('/stories');

    // 2b. Invalid manifest JSON schema and 404 manifest
    for (const badManifestRes of [
      () => new Response('missing', { status: 404 }),
      () => new Response(JSON.stringify({ invalid: true }), { status: 200 }),
      () =>
        new Response(JSON.stringify({ version: 1, updatedAt: '2026-03-15T00:00:00Z', stories: [] }), {
          status: 200,
        }),
      () =>
        new Response(
          JSON.stringify({
            version: 1,
            updatedAt: '2026-03-15T00:00:00Z',
            stories: [
              {
                id: 's_bad',
                slug: '../bad',
                personId: deceased.id,
                title: 'Bad',
                summary: 'Bad',
                format: 'scroll',
                beatCount: 1,
                citationCount: 0,
              },
            ],
          }),
          { status: 200 }
        ),
    ]) {
      const srv = createKinloomServer({
        siteConfig,
        ports: {
          ...ports,
          assetHandler: { fetch: async () => badManifestRes() },
        },
        sessionSecret,
        mode: 'public',
      });
      const xml = await (await srv.fetch(new Request(`${origin}/sitemap.xml`))).text();
      expect(xml).not.toContain('/stories');
    }

    // 2c. Manifest with stories that all fail-closed filter out (404, invalid schema, living narrative, soft-deleted narrative/person, living title)
    const filteredOutStories: Record<string, unknown> = {
      'invalid-schema': { notAStory: true },
      'living-linked-narrative': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'nar_living_linked',
        slug: 'living-linked-narrative',
        personId: deceased.id,
        title: 'Linked Narrative Story',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
      'soft-deleted-narrative': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'nar_soft_deleted',
        slug: 'soft-deleted-narrative',
        personId: deceased.id,
        title: 'Deleted Narrative Story',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
      'soft-deleted-person-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story_del_person',
        slug: 'soft-deleted-person-story',
        personId: deletedPerson.id,
        title: 'Deleted Person Story',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
      'living-title-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story_living_title',
        slug: 'living-title-story',
        personId: deceased.id,
        title: 'Memories with Jordan Alder',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
    };
    const filteredManifest = {
      version: 1,
      updatedAt: '2026-03-15T00:00:00Z',
      stories: [
        'missing-story',
        'invalid-schema',
        'living-linked-narrative',
        'soft-deleted-narrative',
        'soft-deleted-person-story',
        'living-title-story',
      ].map((slug) => ({
        id: `id_${slug}`,
        slug,
        personId: deceased.id,
        title: slug,
        summary: slug,
        format: 'scroll',
        beatCount: 1,
        citationCount: 0,
        publishedAt: '2026-03-15',
      })),
    };
    const allFilteredServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: {
          async fetch(request: Request): Promise<Response> {
            const p = new URL(request.url).pathname;
            if (p === '/stories/stories-manifest.json') {
              return new Response(JSON.stringify(filteredManifest), { status: 200 });
            }
            const m = p.match(/^\/stories\/([^/]+)\.story\.json$/);
            if (m?.[1] && filteredOutStories[m[1]]) {
              return new Response(JSON.stringify(filteredOutStories[m[1]]), { status: 200 });
            }
            return new Response('missing', { status: 404 });
          },
        },
      },
      sessionSecret,
      mode: 'public',
    });
    const allFilteredXml = await (await allFilteredServer.fetch(new Request(`${origin}/sitemap.xml`))).text();
    expect(allFilteredXml).not.toContain('/stories');

    // 3. Story OG card with mediaStore cover vignette, plain typography card (no vignette), and fallback living-media loader
    const pngBytes = new Uint8Array(TINY_PNG_BYTES);
    const pngSha = await sha256Hex(pngBytes);
    await ports.mediaStore.put({
      key: 'media/safe-beat.png',
      body: new Uint8Array(pngBytes).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await ports.mediaStore.put({
      key: 'media/living-beat-fallback.png',
      body: new Uint8Array(pngBytes).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    const livingJpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const livingJpegSha = await sha256Hex(livingJpegBytes);
    await ports.mediaStore.put({
      key: 'media/living-direct-portrait.jpg',
      body: new Uint8Array(livingJpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: livingJpegSha,
    });
    await ports.mediaStore.put({
      key: 'media/living-event-photo.jpg',
      body: new Uint8Array(livingJpegBytes).buffer,
      contentType: 'image/jpeg',
      sha256: livingJpegSha,
    });

    const capturedSvgs: string[] = [];
    const capturingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg: string) {
        capturedSvgs.push(svg);
        return new Uint8Array(TINY_PNG_BYTES);
      },
    };

    const minimalRepo = {
      getEntity: ports.repository.getEntity.bind(ports.repository),
      ...(ports.repository.getEntityBySlug
        ? { getEntityBySlug: ports.repository.getEntityBySlug.bind(ports.repository) }
        : {}),
      getLivingPersonIds: async () => new Set<string>([living.id]),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(1),
        kinship: [],
        entities: [
          {
            entity_type: 'person' as const,
            entity_id: deceased.id,
            slug: deceased.slug,
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: toEntityPayload(deceased),
          },
          {
            entity_type: 'person' as const,
            entity_id: living.id,
            slug: living.slug,
            current_revision_id: asRevisionId(1),
            has_primary_source: false,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: toEntityPayload({
              ...living,
              portrait_url: '/media/living-direct-portrait.jpg',
              thumb_url: '/media/living-direct-portrait.jpg',
            }),
          },
          {
            entity_type: 'event' as const,
            entity_id: 'evt_living_photo',
            slug: null,
            current_revision_id: asRevisionId(1),
            has_primary_source: false,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: {
              id: 'evt_living_photo',
              category: 'residence',
              title: 'Family Reunion',
              participants: [{ person_id: living.id, role: 'subject' }],
              photo_url: '/media/living-event-photo.jpg',
            },
          },
          {
            entity_type: 'media' as const,
            entity_id: 'med_bad',
            slug: 'med-bad',
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: { invalid: true },
          },
          {
            entity_type: 'media' as const,
            entity_id: 'med_deceased',
            slug: 'med-deceased',
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: {
              id: 'med_deceased',
              file: '/media/safe-beat.png',
              caption: 'Deceased beat',
              kind: 'photo',
              person_ids: [deceased.id],
            },
          },
          {
            entity_type: 'media' as const,
            entity_id: 'med_living_fb',
            slug: 'med-living-fb',
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            created_at: ports.clock.nowIso(),
            updated_at: ports.clock.nowIso(),
            data: {
              id: 'med_living_fb',
              file: '/media/living-beat-fallback.png',
              caption: 'Living beat',
              kind: 'photo',
              person_ids: [living.id],
            },
          },
        ],
      }),
    };

    // 3a. Story whose first beats reference living media, direct living person portrait, and living event photo
    // (all blocked via loadActiveSnapshot fallback), falling through to the safe deceased beat in mediaStore
    const mediaStoreStoryRes = await handleDynamicOgRequest({
      pathname: '/og/story/media-store-story.png',
      searchParams: new URLSearchParams(),
      headOnly: false,
      isSecure: true,
      origin,
      mode: 'public',
      siteConfig,
      repository: minimalRepo,
      mediaStore: ports.mediaStore,
      assetHandler: {
        fetch: async () =>
          new Response(
            JSON.stringify({
              schemaVersion: 1,
              format: 'scroll',
              id: 'story_ms',
              slug: 'media-store-story',
              personId: deceased.id,
              title: 'Media Store Story',
              summary: 'Uses mediaStore cover.',
              citations: [],
              beats: [
                {
                  id: 'b0a',
                  key: 'b0a',
                  title: 'Blocked Direct Portrait',
                  body: 'Blocked',
                  caption: 'Blocked',
                  media: { asset: '/media/living-direct-portrait.jpg', alt: 'Blocked' },
                  citationIds: [],
                },
                {
                  id: 'b0b',
                  key: 'b0b',
                  title: 'Blocked Event Photo',
                  body: 'Blocked',
                  caption: 'Blocked',
                  media: { asset: '/media/living-event-photo.jpg', alt: 'Blocked' },
                  citationIds: [],
                },
                {
                  id: 'b1',
                  key: 'b1',
                  title: 'Blocked',
                  body: 'Blocked',
                  caption: 'Blocked',
                  media: { asset: '/media/living-beat-fallback.png', alt: 'Blocked' },
                  citationIds: [],
                },
                {
                  id: 'b2',
                  key: 'b2',
                  title: 'Safe',
                  body: 'Safe',
                  caption: 'Safe',
                  media: { asset: '/media/safe-beat.png', alt: 'Safe' },
                  citationIds: [],
                },
              ],
            }),
            { status: 200 }
          ),
      },
      ogImageRasterizer: capturingRasterizer,
    });
    expect(mediaStoreStoryRes?.status).toBe(200);
    expect(capturedSvgs[0]).toContain('data:image/png;base64,');

    // 3a-ii. Story referencing only living person direct portrait + living event photo embeds no vignette
    capturedSvgs.length = 0;
    const onlyLivingMediaStoryRes = await handleDynamicOgRequest({
      pathname: '/og/story/living-media-only-story.png',
      searchParams: new URLSearchParams(),
      headOnly: false,
      isSecure: true,
      origin,
      mode: 'public',
      siteConfig,
      repository: minimalRepo,
      mediaStore: ports.mediaStore,
      assetHandler: {
        fetch: async () =>
          new Response(
            JSON.stringify({
              schemaVersion: 1,
              format: 'scroll',
              id: 'story_living_media_only',
              slug: 'living-media-only-story',
              personId: deceased.id,
              title: 'Living Media Only Story',
              summary: 'All cover candidates are living-linked.',
              citations: [],
              beats: [
                {
                  id: 'b1',
                  key: 'b1',
                  title: 'Blocked Direct Portrait',
                  body: 'Blocked',
                  caption: 'Blocked',
                  media: { asset: '/media/living-direct-portrait.jpg', alt: 'Blocked' },
                  citationIds: [],
                },
                {
                  id: 'b2',
                  key: 'b2',
                  title: 'Blocked Event Photo',
                  body: 'Blocked',
                  caption: 'Blocked',
                  media: { asset: '/media/living-event-photo.jpg', alt: 'Blocked' },
                  citationIds: [],
                },
              ],
            }),
            { status: 200 }
          ),
      },
      ogImageRasterizer: capturingRasterizer,
    });
    expect(onlyLivingMediaStoryRes?.status).toBe(200);
    // Both living-linked JPEG beat candidates must be blocked; only the deceased subject's portrait fallback (top-aligned PNG) may render.
    expect(capturedSvgs[0]).not.toContain('data:image/jpeg;base64,');
    expect(capturedSvgs[0]).toContain('preserveAspectRatio="xMidYMin slice"');

    // 3b. Plain story without cover media or portrait renders typography-only OG card
    capturedSvgs.length = 0;
    const plainStoryRes = await handleDynamicOgRequest({
      pathname: '/og/story/plain-story.png',
      searchParams: new URLSearchParams(),
      headOnly: false,
      isSecure: true,
      origin,
      mode: 'public',
      siteConfig,
      repository: {
        getEntity: async () => null,
      },
      assetHandler: {
        fetch: async () =>
          new Response(
            JSON.stringify({
              schemaVersion: 1,
              format: 'scroll',
              id: 'story_plain',
              slug: 'plain-story',
              personId: 'per_unknown',
              title: 'Plain Typography Story',
              summary: 'No images attached.',
              citations: [],
              beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Text', caption: 'Cap', citationIds: [] }],
            }),
            { status: 200 }
          ),
      },
      ogImageRasterizer: capturingRasterizer,
    });
    expect(plainStoryRes?.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).not.toContain('data:image/');
  });

  it('batches /sitemap.xml story soft-delete lookups via getEntitiesBatch with deduplicated keys and matches fallback XML byte-for-byte', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    const deletedPerson: RawPerson = {
      ...deceased,
      id: 'per_batch_deleted',
      slug: 'batch-deleted-person',
      full_name: 'Batch Deleted Person',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed batch deleted person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deletedPerson),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_active_public',
          slug: 'active-public-story',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed active public narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_active_public',
            slug: 'active-public-story',
            title: 'Active Public Story',
            narrative_kind: 'biography',
            body_md: 'Public archival notes.',
            person_ids: [deceased.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_batch_deleted',
          slug: 'batch-deleted-narrative',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed batch deleted narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_batch_deleted',
            slug: 'batch-deleted-narrative',
            title: 'Batch Deleted Narrative',
            narrative_kind: 'biography',
            body_md: 'Removed notes.',
            person_ids: [deceased.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });

    const delPersonRow = await ports.repository.getEntity('person', deletedPerson.id);
    const delNarRow = await ports.repository.getEntity('narrative', 'nar_batch_deleted');
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'delete',
          expected_parent_revision_id: delPersonRow?.current_revision_id ?? null,
          summary: 'Soft-delete batch person',
          has_primary_source: false,
          before_json: toEntityPayload(deletedPerson),
          after_json: null,
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_batch_deleted',
          slug: 'batch-deleted-narrative',
          action: 'delete',
          expected_parent_revision_id: delNarRow?.current_revision_id ?? null,
          summary: 'Soft-delete batch narrative',
          has_primary_source: false,
          before_json: delNarRow && 'data' in delNarRow ? delNarRow.data : null,
          after_json: null,
        },
      ],
    });

    const makeStory = (id: string, slug: string, personId: string, title: string) => ({
      schemaVersion: 1,
      format: 'scroll',
      id,
      slug,
      personId,
      title,
      summary: 'Summary.',
      citations: [],
      beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
    });

    const storiesBySlug: Record<string, unknown> = {
      'active-public-story': makeStory(
        'nar_active_public',
        'active-public-story',
        deceased.id,
        'Active Public Story'
      ),
      'unmatched-story-b': makeStory(
        'story_unmatched_b',
        'unmatched-story-b',
        'per_shared_unmatched',
        'Harbor Logbook Part Two'
      ),
      'unmatched-story-a': makeStory(
        'story_unmatched_a',
        'unmatched-story-a',
        'per_shared_unmatched',
        'Harbor Logbook Part One'
      ),
      'batch-deleted-narrative': makeStory(
        'nar_batch_deleted',
        'batch-deleted-narrative',
        deceased.id,
        'Deleted Narrative Story'
      ),
      'batch-deleted-person-story': makeStory(
        'story_batch_del_person',
        'batch-deleted-person-story',
        deletedPerson.id,
        'Deleted Person Story'
      ),
      'living-title-filtered': makeStory(
        'story_living_sync',
        'living-title-filtered',
        'per_never_queried',
        'Memories with Jordan Alder'
      ),
    };
    const manifest = {
      version: 1,
      updatedAt: '2026-03-15T00:00:00Z',
      stories: Object.keys(storiesBySlug).map((slug) => ({
        id: `id_${slug}`,
        slug,
        personId: deceased.id,
        title: slug,
        summary: slug,
        format: 'scroll',
        beatCount: 1,
        citationCount: 0,
        publishedAt: '2026-03-15',
      })),
    };
    const assetHandler: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const p = new URL(request.url).pathname;
        if (p === '/stories/stories-manifest.json') {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        const m = p.match(/^\/stories\/([^/]+)\.story\.json$/);
        if (m?.[1] && storiesBySlug[m[1]]) {
          return new Response(JSON.stringify(storiesBySlug[m[1]]), { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    };

    const getEntitiesBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBatch');
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getEntityBySlugSpy = vi.spyOn(ports.repository, 'getEntityBySlug');

    const batchedServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler },
      sessionSecret,
      mode: 'public',
    });
    const batchedRes = await batchedServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(batchedRes.status).toBe(200);
    const batchedXml = await batchedRes.text();

    expect(batchedXml).toContain(`<loc>${origin}/stories</loc>`);
    expect(batchedXml).toContain(`<loc>${origin}/stories/active-public-story</loc>`);
    expect(batchedXml).toContain(`<loc>${origin}/stories/unmatched-story-a</loc>`);
    expect(batchedXml).toContain(`<loc>${origin}/stories/unmatched-story-b</loc>`);
    expect(batchedXml).not.toContain('batch-deleted-narrative');
    expect(batchedXml).not.toContain('batch-deleted-person-story');
    expect(batchedXml).not.toContain('living-title-filtered');

    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(1);
    expect(getEntitiesBatchSpy.mock.calls[0]?.[0]).toEqual([
      { entityType: 'narrative', entityId: 'story_unmatched_b' },
      { entityType: 'person', entityId: 'per_shared_unmatched' },
      { entityType: 'narrative', entityId: 'story_unmatched_a' },
      { entityType: 'narrative', entityId: 'nar_batch_deleted' },
      { entityType: 'narrative', entityId: 'story_batch_del_person' },
      { entityType: 'person', entityId: deletedPerson.id },
    ]);
    expect(getEntitySpy).toHaveBeenCalledTimes(0);
    expect(getEntityBySlugSpy).toHaveBeenCalledTimes(0);

    getEntitiesBatchSpy.mockRestore();
    getEntitySpy.mockRestore();
    getEntityBySlugSpy.mockRestore();

    // Verify byte-identical XML and deduplicated getEntity fallback when getEntitiesBatch is omitted
    const fallbackGetEntitySpy = vi.fn(ports.repository.getEntity.bind(ports.repository));
    const boundGetEntityBySlug = ports.repository.getEntityBySlug?.bind(ports.repository);
    const fallbackGetEntityBySlugSpy = vi.fn(boundGetEntityBySlug ?? (async () => null));
    const fallbackRepository = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository) as object),
      ports.repository,
      {
        getEntitiesBatch: undefined,
        getEntity: fallbackGetEntitySpy,
        getEntityBySlug: fallbackGetEntityBySlugSpy,
      }
    ) as typeof ports.repository;

    const fallbackServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, repository: fallbackRepository, assetHandler },
      sessionSecret,
      mode: 'public',
    });
    const fallbackRes = await fallbackServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(fallbackRes.status).toBe(200);
    const fallbackXml = await fallbackRes.text();

    expect(fallbackXml).toBe(batchedXml);
    expect(fallbackGetEntitySpy).toHaveBeenCalledTimes(6);
    expect(fallbackGetEntityBySlugSpy).toHaveBeenCalledTimes(0);
  });

  it('makes zero repository soft-delete lookup calls on /sitemap.xml when no unmatched story candidates remain', async () => {
    const siteConfig = makeDynamicOgSiteConfig(true);
    const ports = createInMemoryServerPorts(siteConfig);
    await seedArchive(ports);

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'narrative',
          entity_id: 'nar_active_only',
          slug: 'active-only-story',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed active narrative',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'nar_active_only',
            slug: 'active-only-story',
            title: 'Active Only Story',
            narrative_kind: 'biography',
            body_md: 'Public story.',
            person_ids: [deceased.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          },
        },
      ],
    });

    const storiesBySlug: Record<string, unknown> = {
      'active-only-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'nar_active_only',
        slug: 'active-only-story',
        personId: deceased.id,
        title: 'Active Only Story',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
      'sync-filtered-story': {
        schemaVersion: 1,
        format: 'scroll',
        id: 'story_sync_filtered',
        slug: 'sync-filtered-story',
        personId: 'per_unmatched_sync_filtered',
        title: 'Visit with Jordan Alder',
        summary: 'Summary.',
        citations: [],
        beats: [{ id: 'b1', key: 'b1', title: 'B1', body: 'Body', caption: 'Cap', citationIds: [] }],
      },
    };
    const manifest = {
      version: 1,
      updatedAt: '2026-03-15T00:00:00Z',
      stories: Object.keys(storiesBySlug).map((slug) => ({
        id: `id_${slug}`,
        slug,
        personId: deceased.id,
        title: slug,
        summary: slug,
        format: 'scroll',
        beatCount: 1,
        citationCount: 0,
        publishedAt: '2026-03-15',
      })),
    };
    const assetHandler: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const p = new URL(request.url).pathname;
        if (p === '/stories/stories-manifest.json') {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        const m = p.match(/^\/stories\/([^/]+)\.story\.json$/);
        if (m?.[1] && storiesBySlug[m[1]]) {
          return new Response(JSON.stringify(storiesBySlug[m[1]]), { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    };

    const getEntitiesBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBatch');
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getEntityBySlugSpy = vi.spyOn(ports.repository, 'getEntityBySlug');

    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, assetHandler },
      sessionSecret,
      mode: 'public',
    });
    const res = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(res.status).toBe(200);
    const xml = await res.text();

    expect(xml).toContain(`<loc>${origin}/stories/active-only-story</loc>`);
    expect(xml).not.toContain('sync-filtered-story');
    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(0);
    expect(getEntitySpy).toHaveBeenCalledTimes(0);
    expect(getEntityBySlugSpy).toHaveBeenCalledTimes(0);
  });

  it('emits a single deduplicated RSS autodiscovery link on public HTML routes and omits it on private or redacted routes', async () => {
    const { compileHtmlHeadOgRewriter, renderRouteOgHeadTags, resolveRouteHeadTagsBlock } = await import(
      './ogHeadRewrite.js'
    );
    const config = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Creek Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        canonicalUrl: 'https://archive.example.org',
      },
      brand: { dynamicOg: true },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    const ports = createInMemoryServerPorts(config);
    await seedArchive(ports);

    // 1. Public live person route emits /api/podcast/feed.xml RSS autodiscovery tag
    const publicTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://archive.example.org/person/${deceased.id}`),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: config,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(publicTags).toContain(
      '<link rel="alternate" type="application/rss+xml" title="Alder Creek Family Archive Podcast" href="https://archive.example.org/api/podcast/feed.xml" />'
    );

    // 2. Rewriting a template that already contains an RSS alternate link deduplicates it to exactly 1 tag
    const templateWithExistingRss = `<!doctype html><html><head>
      <title>Old</title>
      <link rel="alternate" type="application/rss+xml" title="Stale" href="https://stale.example.org/rss.xml" />
    </head><body></body></html>`;
    const rewritten = compileHtmlHeadOgRewriter(templateWithExistingRss)(publicTags!);
    const rssMatches = rewritten.match(/type="application\/rss\+xml"/g) ?? [];
    expect(rssMatches).toHaveLength(1);
    expect(rewritten).not.toContain('stale.example.org');

    // 3. Redacted living person route on public archive omits RSS autodiscovery tag
    const livingTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://archive.example.org/person/${living.id}`),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: config,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(livingTags).not.toContain('application/rss+xml');

    // 4. Private archive omits RSS autodiscovery tag for both anonymous and authenticated users
    const privateAnonTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://archive.example.org/person/${deceased.id}`),
      mode: 'private',
      principal: { kind: 'anonymous' },
      siteConfig: config,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(privateAnonTags).not.toContain('application/rss+xml');

    const privateUserTags = await resolveRouteHeadTagsBlock({
      url: new URL(`https://archive.example.org/person/${deceased.id}`),
      mode: 'private',
      principal: {
        kind: 'user',
        email: 'steward@example.org',
        display_name: 'Archive Steward',
        role: 'admin',
      },
      siteConfig: config,
      entityStore: ports.repository,
      clock: ports.clock,
    });
    expect(privateUserTags).not.toContain('application/rss+xml');

    // 5. renderRouteOgHeadTags fails closed when metadata.redacted is true even if rssFeed is passed
    const redactedDirect = renderRouteOgHeadTags({
      metadata: {
        title: 'Private',
        description: 'Redacted',
        ogType: 'website',
        imagePath: '/og/site.png',
        imageAlt: 'Site',
        redacted: true,
      },
      siteName: 'Alder Creek Family Archive',
      canonicalUrl: 'https://archive.example.org/',
      absoluteImageUrl: 'https://archive.example.org/og/site.png',
      rssFeed: {
        href: 'https://archive.example.org/podcast.xml',
        title: 'Alder Creek Family Archive Podcast',
      },
    });
    expect(redactedDirect).not.toContain('application/rss+xml');
  });

  it('computes living-safe kinship OG metadata and dual-portrait /og/kinship.png cards across deceased, living-intermediate, and living-endpoint paths', async () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ALDER_KINSHIP_TEST',
      },
      privacy: { referenceYear: 2026, livingCutoffYears: 101 },
      brand: { dynamicOg: true },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    const grandParent: RawPerson = {
      id: 'per_gp',
      slug: 'samuel-alder',
      full_name: 'Samuel Alder',
      given_name: 'Samuel',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1820',
      death_edtf: '1890',
      portrait_url: '/media/samuel-portrait.png',
    };
    const deceasedParent: RawPerson = {
      id: 'per_mid_dead',
      slug: 'thomas-alder',
      full_name: 'Thomas Alder',
      given_name: 'Thomas',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1850',
      death_edtf: '1918',
      portrait_url: null,
    };
    const grandChild: RawPerson = {
      id: 'per_gc',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1880',
      death_edtf: '1950',
      portrait_url: '/media/clara-portrait.png',
    };
    const livingIntermediate: RawPerson = {
      id: 'per_mid_living',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1988',
      death_edtf: '',
      portrait_url: null,
    };
    const deceasedSiblingA: RawPerson = {
      id: 'per_sib_a',
      slug: 'alice-alder',
      full_name: 'Alice Alder',
      given_name: 'Alice',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1895',
      death_edtf: '1965',
      portrait_url: null,
    };
    const deceasedSiblingB: RawPerson = {
      id: 'per_sib_b',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1898',
      death_edtf: '1970',
      portrait_url: null,
    };

    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
      0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00,
      0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
      0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const pngSha = await sha256Hex(validPng);
    await ports.mediaStore.put({
      key: 'media/samuel-portrait.png',
      body: new Uint8Array(validPng).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await ports.mediaStore.put({
      key: 'media/clara-portrait.png',
      body: new Uint8Array(validPng).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await ports.mediaStore.put({
      key: 'media/living-group-portrait.png',
      body: new Uint8Array(validPng).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-01-01T00:00:00Z',
      operations: [
        ...[
          grandParent,
          deceasedParent,
          grandChild,
          livingIntermediate,
          deceasedSiblingA,
          deceasedSiblingB,
        ].map((person) => ({
          entity_type: 'person' as const,
          entity_id: person.id,
          slug: person.slug,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: `Seed ${person.full_name}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(person),
        })),
        {
          entity_type: 'media',
          entity_id: 'med_living_group',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-linked group portrait',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_living_group',
            kind: 'portrait',
            file: 'media/living-group-portrait.png',
            title: 'Group photo with living relative',
            person_ids: [deceasedSiblingA.id, livingIntermediate.id],
          }),
        },
        // Linear deceased chain: Samuel -> Thomas -> Clara
        {
          entity_type: 'kinship_edge',
          entity_id: 'kin_gp_mid',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Samuel -> Thomas parent edge',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({ from: grandParent.id, to: deceasedParent.id, relation: 'parent' }),
        },
        {
          entity_type: 'kinship_edge',
          entity_id: 'kin_mid_gc',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Thomas -> Clara parent edge',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({ from: deceasedParent.id, to: grandChild.id, relation: 'parent' }),
        },
        // V-topology through a living MRCA: Alice -(child)-> Sidney (living) -(parent)-> Henry
        {
          entity_type: 'kinship_edge',
          entity_id: 'kin_siba_living',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Alice -> Sidney child edge',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            from: deceasedSiblingA.id,
            to: livingIntermediate.id,
            relation: 'child',
          }),
        },
        {
          entity_type: 'kinship_edge',
          entity_id: 'kin_living_sibb',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Sidney -> Henry parent edge',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            from: livingIntermediate.id,
            to: deceasedSiblingB.id,
            relation: 'parent',
          }),
        },
      ],
    });

    const origin = 'https://archive.example.com';
    const capturedSvgs: string[] = [];
    const capturingRasterizer: OgImageRasterizer = {
      rasterizeSvgToPng: async (svg: string) => {
        capturedSvgs.push(svg);
        return validPng;
      },
    };

    const publicServer = createKinloomServer({
      mode: 'public',
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: capturingRasterizer,
      },
      sessionSecret: 'test-session-secret-kinship-og-0123456789',
    });

    // 1. Public HTML OG tags for connected deceased pair include relationship headline, via ancestor, steps, and overlap
    const connectedHtml = await (
      await publicServer.fetch(
        new Request(`${origin}/kinship?from=${grandParent.slug}&to=${grandChild.slug}`)
      )
    ).text();
    expect(connectedHtml).toContain(
      '<title>Samuel Alder is the Grandparent of Clara Alder | Alder Family Archive</title>'
    );
    expect(connectedHtml).toContain('Connected via Thomas Alder');
    expect(connectedHtml).toContain('2 steps');
    expect(connectedHtml).toContain('10 yrs lifespan overlap (1880–1890)');

    // 2. /og/kinship.png renders dual-portrait archival card for connected deceased pair
    capturedSvgs.length = 0;
    const dualPngRes = await publicServer.fetch(
      new Request(`${origin}/og/kinship.png?from=${grandParent.slug}&to=${grandChild.slug}`)
    );
    expect(dualPngRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('Samuel Alder is the');
    expect(capturedSvgs[0]).toContain('Grandparent of Clara Alder');
    expect(capturedSvgs[0]).toContain('Connected via Thomas Alder · 2 steps');
    expect(capturedSvgs[0]).toContain('10 YRS OVERLAP · 1880–1890');
    expect(capturedSvgs[0]).toContain('id="kl-kinship-clip-0"');
    expect(capturedSvgs[0]).toContain('id="kl-kinship-clip-1"');

    // 3. Living MRCA/intermediate node: keeps relationship label, omits living relative name, blocks living-linked portrait
    const livingMrcaHtml = await (
      await publicServer.fetch(
        new Request(`${origin}/kinship?from=${deceasedSiblingA.slug}&to=${deceasedSiblingB.slug}`)
      )
    ).text();
    expect(livingMrcaHtml).toContain(
      '<title>Alice Alder is the Sibling of Henry Alder | Alder Family Archive</title>'
    );
    expect(livingMrcaHtml).not.toContain('Sidney');
    expect(livingMrcaHtml).not.toContain('Common ancestor');

    capturedSvgs.length = 0;
    const livingMrcaPngRes = await publicServer.fetch(
      new Request(`${origin}/og/kinship.png?from=${deceasedSiblingA.slug}&to=${deceasedSiblingB.slug}`)
    );
    expect(livingMrcaPngRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('Sibling of Henry Alder');
    expect(capturedSvgs[0]).not.toContain('Sidney');
    expect(capturedSvgs[0]).not.toContain('<image ');
    expect(capturedSvgs[0]).toContain('>AA<');
    expect(capturedSvgs[0]).toContain('>HA<');

    // 4. Living endpoint: entire preview redacted to generic Kinship Finder metadata and card
    const livingEndpointHtml = await (
      await publicServer.fetch(
        new Request(`${origin}/kinship?from=${grandParent.slug}&to=${livingIntermediate.slug}`)
      )
    ).text();
    expect(livingEndpointHtml).toContain('<title>Kinship Finder | Alder Family Archive</title>');
    expect(livingEndpointHtml).not.toContain('Sidney');
    expect(livingEndpointHtml).not.toContain('Samuel');

    capturedSvgs.length = 0;
    const livingEndpointPngRes = await publicServer.fetch(
      new Request(`${origin}/og/kinship.png?from=${grandParent.slug}&to=${livingIntermediate.slug}`)
    );
    expect(livingEndpointPngRes.status).toBe(200);
    expect(capturedSvgs[0]).toContain('Kinship Finder');
    expect(capturedSvgs[0]).not.toContain('Sidney');
    expect(capturedSvgs[0]).not.toContain('<image ');

    // 5. Private archive signed ?og= preview also emits computed relationship headline
    const secret = 'test-session-secret-kinship-og-0123456789';
    const privateServer = createKinloomServer({
      mode: 'private',
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: capturingRasterizer,
      },
      sessionSecret: secret,
    });
    const signedKey = await signOgPreviewKey(
      { kind: 'kinship', from: grandParent.id, to: grandChild.id },
      secret
    );
    const signedHtml = await (
      await privateServer.fetch(
        new Request(`${origin}/kinship?from=${grandParent.slug}&to=${grandChild.slug}&og=${signedKey}`)
      )
    ).text();
    expect(signedHtml).toContain(
      '<title>Samuel Alder is the Grandparent of Clara Alder | Alder Family Archive</title>'
    );
    expect(signedHtml).toContain('Connected via Thomas Alder');
  });

  it('redacts living-only places, scrubs living names on shared places, omits living-linked vignettes, and rejects living-only place preview keys with 403', async () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ALDER_LIVING_PLACE_TEST',
      },
      privacy: { referenceYear: 2026, livingCutoffYears: 101 },
      brand: { dynamicOg: true },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const origin = 'https://archive.example.test';
    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
      0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00,
      0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
      0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const pngBase64 = Buffer.from(validPng).toString('base64');
    const pngSha = await sha256Hex(validPng);

    const livingCanary: RawPerson = {
      id: 'per_canary_living',
      slug: 'canary-living',
      full_name: 'Canary Living',
      given_name: 'Canary',
      surname: 'Living',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1995',
      death_edtf: '',
      is_living: true,
      lineage_group: 'descendant',
      portrait_url: null,
    };
    const deceasedAncestor: RawPerson = {
      id: 'per_deceased_ancestor',
      slug: 'deceased-ancestor',
      full_name: 'Eleanor Alder',
      given_name: 'Eleanor',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1850',
      death_edtf: '1920',
      is_living: false,
      lineage_group: 'ancestor',
      portrait_url: '/media/group-with-living.png',
      thumb_url: '/media/group-with-living-thumb.png',
    };
    const canaryHomePlace: Place = {
      id: 'plc_canary_home',
      slug: 'canary-home',
      name: 'Canary Lane',
      full_name: '123 Canary Lane',
      place_type: 'homestead',
      parent_id: null,
      lat: 40.7128,
      lng: -74.006,
      summary: 'Home of Canary Living',
      photo_url: '/media/living-home.png',
    };
    const namedAfterLivingPlace: Place = {
      id: 'plc_named_living',
      slug: 'canary-living-farm',
      name: 'Canary Living Farm',
      full_name: 'Canary Living Farm, Vermont',
      place_type: 'homestead',
      parent_id: null,
      lat: 44.2601,
      lng: -72.5754,
      summary: 'Family farmstead',
    };
    const sharedHistoricalPlace: Place = {
      id: 'plc_shared_harbor',
      slug: 'shared-harbor',
      name: 'Shared Harbor',
      full_name: 'Shared Harbor, Maine',
      place_type: 'town',
      parent_id: null,
      lat: 43.6591,
      lng: -70.2568,
      summary: 'Historic harbor founded by Eleanor Alder and visited by Canary Living',
      photo_url: '/media/living-home.png',
    };

    for (const key of [
      'media/living-home.png',
      'media/group-with-living.png',
      'media/group-with-living-thumb.png',
    ]) {
      await ports.mediaStore.put({
        key,
        body: new Uint8Array(validPng).buffer,
        contentType: 'image/png',
        sha256: pngSha,
      });
    }

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-15T12:00:00Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: livingCanary.id,
          slug: livingCanary.slug,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(livingCanary),
          summary: 'Seed living person',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: deceasedAncestor.id,
          slug: deceasedAncestor.slug,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deceasedAncestor),
          summary: 'Seed deceased ancestor with living-linked group portrait',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: canaryHomePlace.id,
          slug: canaryHomePlace.slug,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(canaryHomePlace),
          summary: 'Seed living-only place',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: namedAfterLivingPlace.id,
          slug: namedAfterLivingPlace.slug,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(namedAfterLivingPlace),
          summary: 'Seed place containing living name',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: sharedHistoricalPlace.id,
          slug: sharedHistoricalPlace.slug,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(sharedHistoricalPlace),
          summary: 'Seed shared historical place',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_living_residence',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'evt_living_residence',
            title: 'Residence of Canary Living',
            scope: 'personal',
            event_kind: 'residence_anchor',
            edtf_date: '2024',
            place_id: canaryHomePlace.id,
            participants: [{ person_id: livingCanary.id, role: 'subject' }],
            sources: [],
          }),
          summary: 'Seed living residence event',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_shared_deceased',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'evt_shared_deceased',
            title: 'Birth of Eleanor Alder',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1850',
            place_id: sharedHistoricalPlace.id,
            participants: [{ person_id: deceasedAncestor.id, role: 'subject' }],
            sources: [],
          }),
          summary: 'Seed deceased event at shared harbor',
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'evt_shared_living',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'evt_shared_living',
            title: 'Residence at Shared Harbor',
            scope: 'personal',
            event_kind: 'residence_anchor',
            edtf_date: '2024',
            place_id: sharedHistoricalPlace.id,
            participants: [{ person_id: livingCanary.id, role: 'subject' }],
            sources: [],
          }),
          summary: 'Seed living event at shared harbor',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_living_home',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_living_home',
            kind: 'family_photo',
            file: '/media/living-home.png',
            caption: 'Home exterior',
            person_id: livingCanary.id,
            person_ids: [livingCanary.id],
          }),
          summary: 'Seed living-linked place photo media',
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_group_living_portrait',
          slug: null,
          expected_parent_revision_id: null,
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_group_living_portrait',
            kind: 'portrait',
            file: '/media/group-with-living.png',
            thumb_file: '/media/group-with-living-thumb.png',
            caption: 'Group portrait',
            person_id: deceasedAncestor.id,
            person_ids: [deceasedAncestor.id, livingCanary.id],
          }),
          summary: 'Seed living-linked group portrait media',
        },
      ],
    });

    const capturedSvgs: string[] = [];
    const capturingRasterizer: OgImageRasterizer = {
      async rasterizeSvgToPng(svg) {
        capturedSvgs.push(svg);
        return new Uint8Array(validPng);
      },
    };

    const publicServer = createKinloomServer({
      mode: 'public',
      siteConfig,
      sessionSecret: 'test-session-secret-living-place-public-012345',
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: capturingRasterizer,
      },
    });

    // 1. Local proof probes: living-only place must redact all 4 HTML and OG PNG routes
    const placeHtml = await (await publicServer.fetch(new Request(`${origin}/place/canary-home`))).text();
    const mapHtml = await (await publicServer.fetch(new Request(`${origin}/map?place=canary-home`))).text();

    capturedSvgs.length = 0;
    const placeOgRes = await publicServer.fetch(new Request(`${origin}/og/place/canary-home.png`));
    const mapOgRes = await publicServer.fetch(new Request(`${origin}/og/map.png?place=canary-home`));
    expect(placeOgRes.status).toBe(200);
    expect(mapOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(2);
    const [placeOgSvg, mapOgSvg] = capturedSvgs;

    for (const payload of [placeHtml, mapHtml, placeOgSvg, mapOgSvg]) {
      expect(payload).not.toContain('123 Canary Lane');
      expect(payload).not.toContain('Canary Living');
      expect(payload).not.toContain('40.7128');
      expect(payload).not.toContain('-74.006');
      expect(payload).not.toContain(`data:image/png;base64,${pngBase64}`);
    }
    expect(placeHtml).toContain('<title>Alder Family Archive</title>');
    expect(placeHtml).toContain(`property="og:image" content="${origin}/og/site.png"`);
    expect(placeHtml).toContain('"@type":"WebSite"');
    expect(placeHtml).not.toContain('GeoCoordinates');
    expect(placeHtml).not.toContain('"@type":"Place"');

    expect(mapHtml).toContain('<title>Migration Map | Alder Family Archive</title>');
    expect(mapHtml).toContain(`property="og:image" content="${origin}/og/map.png"`);
    expect(mapHtml).not.toContain('place=canary-home');
    expect(mapHtml).toContain('"@type":"WebSite"');
    expect(mapHtml).not.toContain('GeoCoordinates');

    expect(placeOgSvg).toContain('Alder Family Archive');
    expect(mapOgSvg).toContain('Migration Map');

    // 2. Place whose name contains a living person's name is also redacted to generic site metadata
    const namedLivingHtml = await (
      await publicServer.fetch(new Request(`${origin}/place/canary-living-farm`))
    ).text();
    expect(namedLivingHtml).toContain('<title>Alder Family Archive</title>');
    expect(namedLivingHtml).not.toContain('Canary Living');
    expect(namedLivingHtml).not.toContain('44.2601');
    expect(namedLivingHtml).not.toContain('GeoCoordinates');

    // 3. Shared historical place stays visible, scrubs living name from summary, and omits living-linked photo vignette
    const sharedPlaceHtml = await (
      await publicServer.fetch(new Request(`${origin}/place/shared-harbor`))
    ).text();
    expect(sharedPlaceHtml).toContain('<title>Shared Harbor, Maine | Alder Family Archive</title>');
    expect(sharedPlaceHtml).not.toContain('Canary Living');
    expect(sharedPlaceHtml).toContain('Eleanor Alder');

    capturedSvgs.length = 0;
    const sharedPlaceOgRes = await publicServer.fetch(new Request(`${origin}/og/place/shared-harbor.png`));
    expect(sharedPlaceOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('Shared Harbor, Maine');
    expect(capturedSvgs[0]).not.toContain('Canary Living');
    expect(capturedSvgs[0]).not.toContain('<image ');
    expect(capturedSvgs[0]).not.toContain(`data:image/png;base64,${pngBase64}`);

    // 4. Deceased person whose portrait_url / thumb_url is a living-linked group photo omits the vignette
    capturedSvgs.length = 0;
    const deceasedOgRes = await publicServer.fetch(
      new Request(`${origin}/og/person/${deceasedAncestor.slug}.png`)
    );
    expect(deceasedOgRes.status).toBe(200);
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('Eleanor Alder');
    expect(capturedSvgs[0]).not.toContain('<image ');
    expect(capturedSvgs[0]).not.toContain(`data:image/png;base64,${pngBase64}`);

    // 5. resolveVignetteDataUri returns undefined without reading mediaStore when repository links blob to living person
    let mediaStoreReads = 0;
    const trackedMediaStore: MediaStore = {
      adapterKind: ports.mediaStore.adapterKind,
      head: (key) => ports.mediaStore.head(key),
      put: (params) => ports.mediaStore.put(params),
      async get(key) {
        mediaStoreReads += 1;
        return ports.mediaStore.get(key);
      },
    };
    expect(
      await resolveVignetteDataUri(
        '/media/living-home.png',
        trackedMediaStore,
        MAX_OG_VIGNETTE_BYTES,
        ports.repository
      )
    ).toBeUndefined();
    expect(mediaStoreReads).toBe(0);

    // 6. Private mode: POST /api/og/preview-key returns HTTP 403 for living-only places and ?og= fails closed
    const secret = 'test-session-secret-living-place-og-0123456789';
    await ports.repository.upsertUser({
      email: 'viewer@archive.example.test',
      display_name: 'Archive Viewer',
      role: 'viewer',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const viewerToken = await signSessionToken({
      secret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'viewer@archive.example.test',
        display_name: 'Archive Viewer',
        role: 'viewer',
      },
    });
    const viewerCookie = `${PROD_SESSION_COOKIE_NAME}=${viewerToken}`;
    const privateServer = createKinloomServer({
      mode: 'private',
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createStubAssetHandler(),
        ogImageRasterizer: capturingRasterizer,
      },
      sessionSecret: secret,
    });

    const placePreviewKeyRes = await privateServer.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: {
          cookie: viewerCookie,
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ path: '/place/canary-home' }),
      })
    );
    expect(placePreviewKeyRes.status).toBe(403);

    const mapPreviewKeyRes = await privateServer.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: {
          cookie: viewerCookie,
          origin,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ path: '/map?place=canary-home' }),
      })
    );
    expect(mapPreviewKeyRes.status).toBe(403);

    // Even if a preview key was minted before the place became living-only, ?og= verification fails closed
    const preMintedPlaceKey = await signOgPreviewKey({ kind: 'place', id: canaryHomePlace.id }, secret);
    const privatePlaceHtml = await (
      await privateServer.fetch(new Request(`${origin}/place/canary-home?og=${preMintedPlaceKey}`))
    ).text();
    expect(privatePlaceHtml).toContain('<title>Alder Family Archive</title>');
    expect(privatePlaceHtml).not.toContain('123 Canary Lane');
    expect(privatePlaceHtml).not.toContain('Canary Living');

    const privatePlaceOgRes = await privateServer.fetch(
      new Request(`${origin}/og/place/canary-home.png?og=${preMintedPlaceKey}`)
    );
    expect(privatePlaceOgRes.status).toBe(403);
  });
});
