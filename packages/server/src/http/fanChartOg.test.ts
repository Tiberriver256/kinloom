import {
  asRevisionId,
  type Clock,
  type EntityPayload,
  type KinloomSiteConfig,
  type MediaStore,
  parseKinloomConfig,
  type StoredEntityRow,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { OgEntityStore } from './ogContentResolvers.js';
import { buildCanonicalQueryString, parseOgHtmlRoute, resolveRouteHeadTagsBlock } from './ogHeadRewrite.js';
import { resolveOgPreviewTargetForPath, serializeOgPreviewTarget, signOgPreviewKey } from './ogPreviewKey.js';
import { renderTreeOgCardSvg } from './routes/og/ogExplorerCards.js';
import { computeNormalizedOgQueryHash } from './routes/og/ogPathAndCache.js';
import { handleDynamicOgRequest } from './routes/ogRoutes.js';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_FAN_TEST',
    canonicalUrl: 'https://archive.example.com',
  },
  brand: { dynamicOg: true },
  privacy: { livingCutoffYear: 1920, livingCutoffYears: 101, referenceYear: 2026 },
  branches: [{ id: 'western', label: 'Western Branch', description: 'Western branch' }],
});

const CLOCK: Clock = {
  now: () => new Date('2026-12-14T12:00:00Z'),
  nowIso: () => '2026-12-14T12:00:00.000Z',
  currentYear: () => 2026,
};

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64'
);

function makePersonRow(
  id: string,
  slug: string,
  fullName: string,
  overrides: EntityPayload = {}
): StoredEntityRow {
  const parts = fullName.split(' ');
  const data: EntityPayload = {
    id,
    slug,
    full_name: fullName,
    given_name: parts[0] ?? fullName,
    surname: parts.slice(1).join(' ') || 'Alder',
    is_living: false,
    birth_edtf: '1854-03-10',
    death_edtf: '1931-09-22',
    lineage_group: 'ancestor',
    alt_names: [],
    ...overrides,
  };
  return {
    entity_type: 'person',
    entity_id: id,
    slug,
    data,
    current_revision_id: asRevisionId(1),
    has_primary_source: true,
    updated_at: '2026-12-01T00:00:00Z',
    deleted_at: null,
  };
}

function makeEntityStore(rows: readonly StoredEntityRow[]): OgEntityStore {
  const byId = new Map<string, StoredEntityRow>();
  const bySlug = new Map<string, StoredEntityRow>();
  const livingIds = new Set<string>();
  for (const row of rows) {
    byId.set(row.entity_id, row);
    if (row.slug) {
      bySlug.set(row.slug, row);
    }
    if (row.entity_type === 'person' && row.data['is_living'] === true) {
      livingIds.add(row.entity_id);
    }
  }
  return {
    getEntity: async (_type, id) => {
      const row = byId.get(id);
      if (!row) return null;
      return {
        entity_type: row.entity_type,
        entity_id: row.entity_id,
        slug: row.slug,
        data: row.data,
        current_revision_id: row.current_revision_id,
        has_primary_source: row.has_primary_source,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
      };
    },
    getEntityBySlug: async (_type, slugOrId) => bySlug.get(slugOrId) ?? byId.get(slugOrId) ?? null,
    getLivingPersonIds: async () => livingIds,
    isMediaUrlLinkedToLiving: async () => false,
    listPortraitMediaForPerson: async () => [],
  };
}

function makeMediaStore(entries: Readonly<Record<string, Uint8Array>>): MediaStore {
  return {
    put: async () => {},
    get: async (key) => {
      const bytes = entries[key];
      if (!bytes) return null;
      return {
        key,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        contentType: 'image/png',
        sizeBytes: bytes.byteLength,
      };
    },
    delete: async () => {},
    head: async (key) => {
      const bytes = entries[key];
      if (!bytes) return { exists: false };
      return { exists: true, contentType: 'image/png', sizeBytes: bytes.byteLength };
    },
  };
}

describe('Ancestor Fan Chart OG routing, canonicalization, preview keys, caching, and card rendering', () => {
  const deceasedRow = makePersonRow('per_arthur', 'arthur-alder', 'Arthur Alder', {
    portrait_url: '/media/arthur-portrait.png',
  });
  const livingRow = makePersonRow('per_sidney', 'sidney-jones', 'Sidney Jones', {
    is_living: true,
    birth_edtf: '1992-05-01',
    death_edtf: '',
    portrait_url: '/media/sidney-portrait.png',
  });
  const store = makeEntityStore([deceasedRow, livingRow]);
  const mediaStore = makeMediaStore({
    'media/arthur-portrait.png': TINY_PNG_BYTES,
    'media/sidney-portrait.png': TINY_PNG_BYTES,
  });

  it('parses surface=fan, legacy view=fan, and anchor in parseOgHtmlRoute', () => {
    expect(
      parseOgHtmlRoute('/tree', new URLSearchParams('surface=fan&anchor=arthur-alder'), SITE_CONFIG)
    ).toEqual({
      kind: 'tree',
      surface: 'fan',
      anchor: 'arthur-alder',
    });

    expect(
      parseOgHtmlRoute('/tree', new URLSearchParams('view=fan&anchor=arthur-alder'), SITE_CONFIG)
    ).toEqual({
      kind: 'tree',
      surface: 'fan',
      anchor: 'arthur-alder',
    });

    expect(
      parseOgHtmlRoute(
        '/tree',
        new URLSearchParams('surface=diagram&focus=arthur-alder&branch=western'),
        SITE_CONFIG
      )
    ).toEqual({
      kind: 'tree',
      focus: 'arthur-alder',
      branch: 'western',
    });
  });

  it('emits surface=fan and resolved non-redacted anchor in buildCanonicalQueryString and omits anchor when redacted or unresolved', () => {
    expect(
      buildCanonicalQueryString(
        { kind: 'tree', surface: 'fan', anchor: 'arthur-alder', branch: 'western' },
        false,
        { anchorResolved: true }
      )
    ).toBe('?surface=fan&anchor=arthur-alder&branch=western');

    expect(
      buildCanonicalQueryString(
        { kind: 'tree', surface: 'fan', anchor: 'sidney-jones', branch: 'western' },
        true,
        { anchorResolved: true }
      )
    ).toBe('?surface=fan&branch=western');

    expect(
      buildCanonicalQueryString({ kind: 'tree', surface: 'fan', anchor: 'unknown-slug' }, false, {
        anchorResolved: false,
      })
    ).toBe('?surface=fan');

    // Backward-compatible non-fan /tree canonical query string
    expect(
      buildCanonicalQueryString({ kind: 'tree', focus: 'arthur-alder', branch: 'western' }, false, {
        focusResolved: true,
      })
    ).toBe('?focus=arthur-alder&branch=western');
  });

  it('resolves head tags for deceased and legacy Fan Chart links and redacts living anchors', async () => {
    const deceasedHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/tree?surface=fan&anchor=arthur-alder'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: SITE_CONFIG,
      entityStore: store,
      clock: CLOCK,
    });
    expect(deceasedHead).toContain(
      '<link rel="canonical" href="https://archive.example.com/tree?surface=fan&amp;anchor=arthur-alder" />'
    );
    expect(deceasedHead).toContain(
      '<meta property="og:url" content="https://archive.example.com/tree?surface=fan&amp;anchor=arthur-alder" />'
    );
    expect(deceasedHead).toContain('Arthur Alder — Ancestor Fan Chart | Alder Family Archive');
    expect(deceasedHead).toContain('/og/tree.png?surface=fan&amp;anchor=arthur-alder');

    // Legacy ?view=fan normalizes to canonical surface=fan
    const legacyHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/tree?view=fan&anchor=arthur-alder'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: SITE_CONFIG,
      entityStore: store,
      clock: CLOCK,
    });
    expect(legacyHead).toContain(
      '<link rel="canonical" href="https://archive.example.com/tree?surface=fan&amp;anchor=arthur-alder" />'
    );
    expect(legacyHead).toContain('Arthur Alder — Ancestor Fan Chart | Alder Family Archive');

    // Living anchor omits anchor from canonical/og:url and serves redacted generic Ancestor Fan Chart metadata
    const livingHead = await resolveRouteHeadTagsBlock({
      url: new URL('https://archive.example.com/tree?surface=fan&anchor=sidney-jones'),
      mode: 'public',
      principal: { kind: 'anonymous' },
      siteConfig: SITE_CONFIG,
      entityStore: store,
      clock: CLOCK,
    });
    expect(livingHead).toContain(
      '<link rel="canonical" href="https://archive.example.com/tree?surface=fan" />'
    );
    expect(livingHead).toContain(
      '<meta property="og:url" content="https://archive.example.com/tree?surface=fan" />'
    );
    expect(livingHead).toContain('Ancestor Fan Chart | Alder Family Archive');
    expect(livingHead).not.toContain('Sidney');
    expect(livingHead).not.toContain('sidney-jones');
  });

  it('includes surface and anchor in preview key targets and returns living when anchor or focus is living', async () => {
    const deceasedTarget = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams('surface=fan&anchor=arthur-alder'),
      entityStore: store,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(deceasedTarget.status).toBe('eligible');
    if (deceasedTarget.status === 'eligible') {
      expect(deceasedTarget.target).toEqual({
        kind: 'tree',
        surface: 'fan',
        anchor: 'per_arthur',
      });
      expect(deceasedTarget.anchorPerson?.id).toBe('per_arthur');
      expect(serializeOgPreviewTarget(deceasedTarget.target)).toBe('tree?anchor=per_arthur&surface=fan');
      const key = await signOgPreviewKey(deceasedTarget.target, 'synthetic-secret-0123456789abcdef');
      expect(key).toMatch(/^v1\.[A-Za-z0-9_-]{43}$/);
    }

    // Legacy ?view=fan normalizes to the same preview target
    const legacyTarget = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams('view=fan&anchor=arthur-alder'),
      entityStore: store,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(legacyTarget.status).toBe('eligible');
    if (legacyTarget.status === 'eligible') {
      expect(legacyTarget.target).toEqual({
        kind: 'tree',
        surface: 'fan',
        anchor: 'per_arthur',
      });
    }

    // Living anchor returns status: 'living'
    const livingAnchorTarget = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams('surface=fan&anchor=sidney-jones'),
      entityStore: store,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(livingAnchorTarget).toEqual({ status: 'living' });

    // Deceased anchor + living focus also returns status: 'living'
    const mixedLivingTarget = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams('surface=fan&anchor=arthur-alder&focus=sidney-jones'),
      entityStore: store,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(mixedLivingTarget).toEqual({ status: 'living' });

    // Non-fan preview key payload remains backward compatible
    expect(serializeOgPreviewTarget({ kind: 'tree', focus: 'per_arthur', branch: 'western' })).toBe(
      'tree?branch=western&focus=per_arthur'
    );
  });

  it('incorporates surface and anchor into computeNormalizedOgQueryHash for tree OG caching', () => {
    const baseTreeHash = computeNormalizedOgQueryHash('tree', SITE_CONFIG, new URLSearchParams());
    const fanOnlyHash = computeNormalizedOgQueryHash('tree', SITE_CONFIG, new URLSearchParams('surface=fan'));
    const legacyFanHash = computeNormalizedOgQueryHash('tree', SITE_CONFIG, new URLSearchParams('view=fan'));
    const fanAnchorHash = computeNormalizedOgQueryHash(
      'tree',
      SITE_CONFIG,
      new URLSearchParams('surface=fan&anchor=arthur-alder')
    );
    const otherAnchorHash = computeNormalizedOgQueryHash(
      'tree',
      SITE_CONFIG,
      new URLSearchParams('surface=fan&anchor=clara-alder')
    );

    expect(baseTreeHash).toBeNull();
    expect(fanOnlyHash).not.toBeNull();
    expect(fanOnlyHash).toBe(legacyFanHash);
    expect(fanAnchorHash).not.toBe(fanOnlyHash);
    expect(fanAnchorHash).not.toBe(otherAnchorHash);
  });

  it('renders concentric-arc Fan Chart SVG with focal portrait vignette, vignette-free fallback, and living redaction', async () => {
    const deceasedCard = await renderTreeOgCardSvg({
      siteConfig: SITE_CONFIG,
      repository: store,
      mediaStore,
      effectiveSearchParams: new URLSearchParams('surface=fan&anchor=arthur-alder'),
      refYear: 2026,
    });
    expect(deceasedCard.svg).toContain('data-og-visual="fan-chart"');
    expect(deceasedCard.svg).toContain('Arthur Alder');
    expect(deceasedCard.svg).toContain('1854–1931');
    expect(deceasedCard.svg).toContain('Ancestor Fan Chart');
    expect(deceasedCard.svg).toContain('id="kl-fan-focal-clip"');
    expect(deceasedCard.svg).toContain('<image href="data:image/png;base64,');
    expect(deceasedCard.renderSvgWithoutVignette).not.toBeNull();

    const fallbackSvg = deceasedCard.renderSvgWithoutVignette?.() ?? '';
    expect(fallbackSvg).toContain('data-og-visual="fan-chart"');
    expect(fallbackSvg).toContain('Arthur Alder');
    expect(fallbackSvg).not.toContain('<image ');
    expect(fallbackSvg).toContain('>AA<');

    // Living anchor renders redacted generic concentric-arc Ancestor Fan Chart without name, lifespan, or portrait
    const livingCard = await renderTreeOgCardSvg({
      siteConfig: SITE_CONFIG,
      repository: store,
      mediaStore,
      effectiveSearchParams: new URLSearchParams('surface=fan&anchor=sidney-jones'),
      refYear: 2026,
    });
    expect(livingCard.svg).toContain('data-og-visual="fan-chart"');
    expect(livingCard.svg).toContain('Ancestor Fan Chart');
    expect(livingCard.svg).not.toContain('Sidney');
    expect(livingCard.svg).not.toContain('1992');
    expect(livingCard.svg).not.toContain('<image ');
    expect(livingCard.renderSvgWithoutVignette).toBeNull();
  });

  it('completes a private-mode handleDynamicOgRequest round-trip: 200 PNG for signed deceased anchor, 403 for living anchor', async () => {
    const secret = 'synthetic-session-secret-for-fan-chart-og-roundtrip';
    const capturedSvgs: string[] = [];
    const rasterizer = {
      async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
        capturedSvgs.push(svg);
        return TINY_PNG_BYTES;
      },
    };

    const deceasedTarget = await resolveOgPreviewTargetForPath({
      pathname: '/tree',
      searchParams: new URLSearchParams('surface=fan&anchor=arthur-alder'),
      entityStore: store,
      siteConfig: SITE_CONFIG,
      clock: CLOCK,
    });
    expect(deceasedTarget.status).toBe('eligible');
    if (deceasedTarget.status !== 'eligible') {
      return;
    }

    const signedDeceasedKey = await signOgPreviewKey(deceasedTarget.target, secret);
    const deceasedRes = await handleDynamicOgRequest({
      pathname: '/og/tree.png',
      searchParams: new URLSearchParams('surface=fan&anchor=arthur-alder'),
      ogPreviewKey: signedDeceasedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: SITE_CONFIG,
      repository: store,
      mediaStore,
      clock: CLOCK,
      ogImageRasterizer: rasterizer,
    });
    expect(deceasedRes?.status).toBe(200);
    expect(deceasedRes?.headers.get('content-type')).toBe('image/png');
    expect(capturedSvgs).toHaveLength(1);
    expect(capturedSvgs[0]).toContain('data-og-visual="fan-chart"');
    expect(capturedSvgs[0]).toContain('Arthur Alder');

    // Even if a key were signed for a living anchor target, private-mode handleDynamicOgRequest must fail closed with 403
    const livingSignedKey = await signOgPreviewKey(
      { kind: 'tree', surface: 'fan', anchor: 'per_sidney' },
      secret
    );
    const livingRes = await handleDynamicOgRequest({
      pathname: '/og/tree.png',
      searchParams: new URLSearchParams('surface=fan&anchor=sidney-jones'),
      ogPreviewKey: livingSignedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: SITE_CONFIG,
      repository: store,
      mediaStore,
      clock: CLOCK,
      ogImageRasterizer: rasterizer,
    });
    expect(livingRes?.status).toBe(403);
    expect(capturedSvgs).toHaveLength(1);

    // Reusing the deceased key with a living anchor also returns 403
    const swappedRes = await handleDynamicOgRequest({
      pathname: '/og/tree.png',
      searchParams: new URLSearchParams('surface=fan&anchor=sidney-jones'),
      ogPreviewKey: signedDeceasedKey,
      sessionSecret: secret,
      headOnly: false,
      isSecure: true,
      mode: 'private',
      origin: 'https://archive.example.com',
      siteConfig: SITE_CONFIG,
      repository: store,
      mediaStore,
      clock: CLOCK,
      ogImageRasterizer: rasterizer,
    });
    expect(swappedRes?.status).toBe(403);
    expect(capturedSvgs).toHaveLength(1);
  });
});
