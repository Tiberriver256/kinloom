import {
  asRevisionId,
  KINLOOM_OG_DIMENSIONS,
  type OgImageRasterizer,
  parseKinloomConfig,
  type RawPerson,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { FixedClock } from '../adapters/systemClock.js';
import { base64UrlDecodeString, base64UrlEncodeString, hmacSignBase64Url, sha256Hex } from '../crypto.js';
import { renderAndCacheOgPng } from './ogPngRenderer.js';
import { DEFAULT_OG_SHARE_TOKEN_TTL_SECONDS, signOgShareToken, verifyOgShareToken } from './ogShareToken.js';
import { createKinloomServer } from './router.js';

function createDeterministicTestOgRasterizer(): OgImageRasterizer {
  return {
    adapterKind: 'test-stub',
    async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
      const payload = new TextEncoder().encode(svg);
      const out = new Uint8Array(24 + payload.byteLength);
      out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const view = new DataView(out.buffer);
      view.setUint32(16, KINLOOM_OG_DIMENSIONS.width);
      view.setUint32(20, KINLOOM_OG_DIMENSIONS.height);
      out.set(payload, 24);
      return out;
    },
  };
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
  };
}

function isPngMagic(bytes: Uint8Array): boolean {
  const magic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return bytes.byteLength >= 24 && magic.every((b, idx) => bytes[idx] === b);
}

// Minimal valid 1x1 PNG bytes for portrait vignette tests
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeDynamicOgSiteConfig() {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    brand: { dynamicOg: true },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

describe('portable /privacy and /og/* routes on createKinloomServer', () => {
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
    portrait_url: null,
    thumb_url: null,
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
    portrait_url: null,
    thumb_url: null,
  };

  it('serves GET and HEAD /privacy unauthenticated with security headers', async () => {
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

  async function seedPeople() {
    const siteConfig = makeDynamicOgSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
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
      ],
    });
    expect(await ports.repository.getHeadRevisionId()).toBe(asRevisionId(2));
    return { siteConfig, ports };
  }

  it('serves /og/site.svg and /og/person/:id.svg with strict living-person redaction in public mode', async () => {
    const { siteConfig, ports } = await seedPeople();
    const publicServer = createKinloomServer({ siteConfig, ports, sessionSecret, mode: 'public' });

    const siteOg = await publicServer.fetch(new Request(`${origin}/og/site.svg`));
    expect(siteOg.status).toBe(200);
    expect(siteOg.headers.get('content-type')).toContain('image/svg+xml');
    expect(siteOg.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await siteOg.text()).toContain('Alder Family Archive');

    const deceasedOg = await publicServer.fetch(new Request(`${origin}/og/person/${deceased.id}.svg`));
    expect(deceasedOg.status).toBe(200);
    expect(deceasedOg.headers.get('cache-control')).toBe('public, max-age=3600');
    const deceasedSvg = await deceasedOg.text();
    expect(deceasedSvg).toContain('Arthur Alder');
    expect(deceasedSvg).toContain('1842–1918');

    const livingOg = await publicServer.fetch(new Request(`${origin}/og/person/${living.id}.svg`));
    expect(livingOg.status).toBe(200);
    const livingSvg = await livingOg.text();
    expect(livingSvg).toContain('Alder Family Archive');
    expect(livingSvg).not.toContain('Jordan');
    expect(livingSvg).not.toContain('1990');
  });

  it('serves token-gated 1200x630 PNG cards on /og/share/:token.png with R2 caching, portrait embedding, and strict fallbacks', async () => {
    const siteConfig = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        footerCredit: 'Built with Kinloom',
      },
      theme: { accent: '#2F5245' },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
    });
    const baseIso = '2026-06-01T12:00:00.000Z';
    const baseClock = new FixedClock(baseIso);
    const ports = {
      ...createInMemoryServerPorts(siteConfig, { initialIso: baseIso }),
      ogImageRasterizer: createDeterministicTestOgRasterizer(),
    };
    await ports.mediaStore.put({
      key: 'portraits/arthur.png',
      body: new Uint8Array(TINY_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: await sha256Hex(TINY_PNG_BYTES),
    });
    await ports.repository.createInvite({
      token: 'inv_active_og_1',
      label: 'Family Share',
      created_by: 'steward@example.org',
      created_at: ports.clock.nowIso(),
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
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
          summary: 'Seed deceased person with portrait',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            ...deceased,
            portrait_url: '/media/portraits/arthur.png',
          }),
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
      ],
    });

    const server = createKinloomServer({ siteConfig, ports, sessionSecret, mode: 'private' });

    const expectedInvHash = await sha256Hex('inv_active_og_1');
    const expectedExp = Math.floor(baseClock.now().getTime() / 1000) + DEFAULT_OG_SHARE_TOKEN_TTL_SECONDS;
    const deceasedToken = await signOgShareToken({
      secret: sessionSecret,
      inviteToken: 'inv_active_og_1',
      personId: deceased.id,
      revisionId: 1,
      clock: baseClock,
    });
    // Raw invite secret must never appear in the base64url token payload
    const decodedPayloadStr = base64UrlDecodeString(deceasedToken.split('.')[0] ?? '') ?? '';
    expect(decodedPayloadStr).not.toContain('inv_active_og_1');
    expect(decodedPayloadStr).toContain(expectedInvHash);

    expect(await verifyOgShareToken(sessionSecret, deceasedToken, baseClock)).toEqual({
      v: 1,
      invHash: expectedInvHash,
      pid: deceased.id,
      rev: 1,
      exp: expectedExp,
    });
    expect(await verifyOgShareToken(sessionSecret, `${deceasedToken}tampered`, baseClock)).toBeNull();
    expect(await verifyOgShareToken(sessionSecret, 'malformed-token', baseClock)).toBeNull();

    // Expired token (past 5-minute TTL) is rejected by verifyOgShareToken and falls back to generic site PNG
    const expiredClock = new FixedClock(
      new Date(baseClock.now().getTime() + (DEFAULT_OG_SHARE_TOKEN_TTL_SECONDS + 1) * 1000).toISOString()
    );
    expect(await verifyOgShareToken(sessionSecret, deceasedToken, expiredClock)).toBeNull();
    const expiredServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, clock: expiredClock },
      sessionSecret,
      mode: 'private',
    });
    const expiredRes = await expiredServer.fetch(new Request(`${origin}/og/share/${deceasedToken}.png`));
    expect(expiredRes.status).toBe(200);
    const expiredBytes = new Uint8Array(await expiredRes.arrayBuffer());

    // 1. Valid signed token renders 1200x630 PNG under 300 KiB and caches in mediaStore
    const res1 = await server.fetch(new Request(`${origin}/og/share/${deceasedToken}.png`));
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toBe('image/png');
    expect(res1.headers.get('cache-control')).toBe('private, no-store');
    expect(res1.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res1.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const bytes1 = new Uint8Array(await res1.arrayBuffer());
    expect(isPngMagic(bytes1)).toBe(true);
    expect(readPngDimensions(bytes1)).toEqual({
      width: KINLOOM_OG_DIMENSIONS.width,
      height: KINLOOM_OG_DIMENSIONS.height,
    });
    expect(bytes1.byteLength).toBeLessThan(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes);
    expect(expiredBytes).not.toEqual(bytes1);

    // 2. Second request serves identical cached bytes
    const res2 = await server.fetch(new Request(`${origin}/og/share/${deceasedToken}.png`));
    expect(res2.status).toBe(200);
    const bytes2 = new Uint8Array(await res2.arrayBuffer());
    expect(bytes2).toEqual(bytes1);

    // 3. HEAD request returns 200 image/png with empty body and strict privacy headers
    const headRes = await server.fetch(
      new Request(`${origin}/og/share/${deceasedToken}.png`, { method: 'HEAD' })
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('image/png');
    expect(headRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await headRes.text()).toBe('');

    // 4. Tampered token and living-person token strictly fall back to the generic site PNG card
    const badRes = await server.fetch(new Request(`${origin}/og/share/not-a-valid-token.png`));
    expect(badRes.status).toBe(200);
    const genericBytes = new Uint8Array(await badRes.arrayBuffer());
    expect(isPngMagic(genericBytes)).toBe(true);
    expect(readPngDimensions(genericBytes)).toEqual({ width: 1200, height: 630 });
    expect(genericBytes).not.toEqual(bytes1);
    expect(expiredBytes).toEqual(genericBytes);

    const livingToken = await signOgShareToken({
      secret: sessionSecret,
      inviteToken: 'inv_active_og_1',
      personId: living.id,
      revisionId: 2,
      clock: baseClock,
    });
    const livingRes = await server.fetch(new Request(`${origin}/og/share/${livingToken}.png`));
    expect(livingRes.status).toBe(200);
    const livingBytes = new Uint8Array(await livingRes.arrayBuffer());
    expect(livingBytes).toEqual(genericBytes);

    // 5. Token verification rejects signed non-JSON or invalid-schema payloads
    const nonJsonEncoded = base64UrlEncodeString('{not-json');
    const nonJsonSig = await hmacSignBase64Url(sessionSecret, `og-share-v1:${nonJsonEncoded}`);
    expect(await verifyOgShareToken(sessionSecret, `${nonJsonEncoded}.${nonJsonSig}`, baseClock)).toBeNull();

    const badSchemaEncoded = base64UrlEncodeString(JSON.stringify({ v: 2, inv: '', pid: '', rev: -1 }));
    const badSchemaSig = await hmacSignBase64Url(sessionSecret, `og-share-v1:${badSchemaEncoded}`);
    expect(
      await verifyOgShareToken(sessionSecret, `${badSchemaEncoded}.${badSchemaSig}`, baseClock)
    ).toBeNull();

    // 6. Unconfigured ogImageRasterizer returns 503 with privacy headers
    const serverWithoutRasterizer = createKinloomServer({
      siteConfig,
      ports: createInMemoryServerPorts(siteConfig, { initialIso: baseIso }),
      sessionSecret,
      mode: 'private',
    });
    const unconfiguredRes = await serverWithoutRasterizer.fetch(
      new Request(`${origin}/og/share/${deceasedToken}.png`)
    );
    expect(unconfiguredRes.status).toBe(503);
    expect(unconfiguredRes.headers.get('cache-control')).toBe('private, no-store');

    // 7. renderAndCacheOgPng falls back to portrait-free SVG when PNG exceeds 300 KiB budget
    const oversizedBytes = new Uint8Array(KINLOOM_OG_DIMENSIONS.recommendedMaxBytes + 128);
    const compactBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const renderedSvgs: string[] = [];
    const budgetResult = await renderAndCacheOgPng({
      cacheKey: 'og-cache/person/budget-test/rev-1.png',
      renderSvg: () => '<svg>with-portrait</svg>',
      renderFallbackSvgWithoutPortrait: () => '<svg>without-portrait</svg>',
      rasterize: async (svg) => {
        renderedSvgs.push(svg);
        return svg.includes('with-portrait') ? oversizedBytes : compactBytes;
      },
    });
    expect(renderedSvgs).toEqual(['<svg>with-portrait</svg>', '<svg>without-portrait</svg>']);
    expect(budgetResult).toEqual(compactBytes);
  });

  it('falls back to the generic site card without leaking person data on /og/person/:id.svg in private mode', async () => {
    const { siteConfig, ports } = await seedPeople();
    const server = createKinloomServer({ siteConfig, ports, sessionSecret, mode: 'private' });

    const bundleRes = await server.fetch(new Request(`${origin}/api/bundle`));
    expect(bundleRes.status).toBe(401);

    const siteOg = await server.fetch(new Request(`${origin}/og/site.svg`));
    expect(siteOg.status).toBe(200);
    expect(siteOg.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(await siteOg.text()).toContain('Alder Family Archive');

    const deceasedOg = await server.fetch(new Request(`${origin}/og/person/${deceased.id}.svg`));
    expect(deceasedOg.status).toBe(200);
    expect(deceasedOg.headers.get('cache-control')).toBe('private, no-store');
    const deceasedSvg = await deceasedOg.text();
    expect(deceasedSvg).toContain('Alder Family Archive');
    expect(deceasedSvg).not.toContain('Arthur Alder');
    expect(deceasedSvg).not.toContain('1842');
    expect(deceasedSvg).not.toContain('1918');

    const livingOg = await server.fetch(new Request(`${origin}/og/person/${living.id}.svg`));
    expect(livingOg.status).toBe(200);
    expect(livingOg.headers.get('cache-control')).toBe('private, no-store');
    const livingSvg = await livingOg.text();
    expect(livingSvg).toContain('Alder Family Archive');
    expect(livingSvg).not.toContain('Jordan');
    expect(livingSvg).not.toContain('1990');
  });
});
