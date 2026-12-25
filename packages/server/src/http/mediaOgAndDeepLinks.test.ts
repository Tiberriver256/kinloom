import {
  type AssetHandler,
  asRevisionId,
  entitySlugLookupCompositeKey,
  type MediaItem,
  parseKinloomConfig,
  type RawPerson,
  type StoredEntityRow,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts, InMemoryOgImageCache } from '../adapters/inMemory.js';
import { createSharpOgImageRasterizer } from '../adapters/sharpOgRasterizer.js';
import { sha256Hex } from '../crypto.js';
import { InMemoryRecipesRepository } from '../plugins/recipes/inMemoryRecipesRepository.js';
import { createRecipesServerPlugin } from '../plugins/recipes/serverPlugin.js';
import { resolveInvitePreviewDestination } from './invitePreviewDestination.js';
import type { OgEntityStore } from './ogContentResolvers.js';
import { resolveSafeMediaForOg } from './ogMediaResolver.js';
import { createKinloomServer } from './router.js';
import { handleDynamicOgRequest } from './routes/ogRoutes.js';
import { PROD_SESSION_COOKIE_NAME, signSessionToken } from './session.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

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
    <title>Alder Family Archive</title>
    <meta name="description" content="Generic placeholder" />
  </head>
  <body><div id="root"></div></body>
</html>`;

function createStubAssetHandler(): AssetHandler {
  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === '/og-default.png') {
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

function makeSiteConfig(dynamicOg = true) {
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
  return bytes.byteLength >= PNG_MAGIC.length && PNG_MAGIC.every((b, idx) => bytes[idx] === b);
}

async function seedFixtureArchive(options: { authMode: 'public' | 'private' }) {
  const origin = 'https://archive.example.test';
  const sessionSecret = '0123456789abcdef0123456789abcdef';
  const siteConfig = makeSiteConfig(true);
  const ports = createInMemoryServerPorts(siteConfig);
  const ogImageCache = new InMemoryOgImageCache();
  const recipesRepo = new InMemoryRecipesRepository();
  const recipesPlugin = createRecipesServerPlugin({ repository: recipesRepo });

  const deceasedPerson: RawPerson = {
    id: 'p-clara',
    slug: 'clara-alder',
    full_name: 'Clara Alder',
    given_name: 'Clara',
    surname: 'Alder',
    alt_names: [],
    sex: 'F',
    birth_edtf: '1865',
    death_edtf: '1938',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'alder',
    portrait_url: null,
    has_primary_source: true,
  };
  const livingPerson: RawPerson = {
    id: 'p-jordan',
    slug: 'jordan-alder',
    full_name: 'Jordan Alder',
    given_name: 'Jordan',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    birth_edtf: '1998',
    death_edtf: '',
    is_living: true,
    lineage_group: 'descendant',
    branch: 'alder',
    portrait_url: null,
    has_primary_source: false,
  };

  const safeMedia: MediaItem = {
    id: 'm-letter-1892',
    file: '/media/letter-1892.png',
    kind: 'document_scan',
    caption: 'Letter from Portland Harbor',
    date_edtf: '1892',
    person_id: 'p-clara',
    person_slug: 'clara-alder',
    person_name: 'Clara Alder',
    callouts: [
      { id: 'sig-top', label: 'Signature in top margin', bbox: [0.1, 0.1, 0.3, 0.2] },
      { label: 'Harbor postmark', bbox: [0.6, 0.1, 0.3, 0.2] },
    ],
  };

  const livingMedia: MediaItem = {
    id: 'm-living-pic',
    file: '/media/living-photo.png',
    kind: 'portrait',
    caption: 'Jordan Alder at graduation',
    date_edtf: '2020',
    person_id: 'p-jordan',
    person_slug: 'jordan-alder',
    person_name: 'Jordan Alder',
    callouts: [{ id: 'grad-cap', label: 'Private graduation detail', bbox: [0.2, 0.2, 0.5, 0.5] }],
  };

  const eventLinkedLivingMedia: MediaItem = {
    id: 'm-living-event-pic',
    file: '/media/living-photo.png',
    kind: 'family_photo',
    caption: 'Reunion group photo',
    date_edtf: '2022',
    event_id: 'ev-reunion-2022',
  };

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
    nowIso: ports.clock.nowIso(),
    operations: [
      {
        entity_type: 'person',
        entity_id: deceasedPerson.id,
        slug: deceasedPerson.slug,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed deceased person',
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload(deceasedPerson),
      },
      {
        entity_type: 'person',
        entity_id: livingPerson.id,
        slug: livingPerson.slug,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living person',
        has_primary_source: false,
        before_json: null,
        after_json: toEntityPayload(livingPerson),
      },
      {
        entity_type: 'event',
        entity_id: 'ev-reunion-2022',
        slug: null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed reunion event with living participant',
        has_primary_source: false,
        before_json: null,
        after_json: toEntityPayload({
          id: 'ev-reunion-2022',
          type: 'custom',
          title: 'Alder Reunion',
          participants: [
            { person_id: 'p-clara', role: 'attendee' },
            { person_id: 'p-jordan', role: 'attendee' },
          ],
          date_edtf: '2022',
          date_display: '2022',
          time_min: 2022,
          time_max: 2022,
        }),
      },
      {
        entity_type: 'media',
        entity_id: safeMedia.id,
        slug: null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed safe media',
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload(safeMedia),
      },
      {
        entity_type: 'media',
        entity_id: livingMedia.id,
        slug: null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed living media',
        has_primary_source: false,
        before_json: null,
        after_json: toEntityPayload(livingMedia),
      },
      {
        entity_type: 'media',
        entity_id: eventLinkedLivingMedia.id,
        slug: null,
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed event-linked living media',
        has_primary_source: false,
        before_json: null,
        after_json: toEntityPayload(eventLinkedLivingMedia),
      },
    ],
  });

  const pngSha = await sha256Hex(TINY_PNG_BYTES);
  for (const key of ['media/letter-1892.png', 'media/living-photo.png', 'recipes/pie-card.png']) {
    await ports.mediaStore.put({
      key,
      body: new Uint8Array(TINY_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
  }

  await ports.repository.upsertUser({
    email: 'editor@example.test',
    display_name: 'Sam Birch',
    role: 'editor',
    added_by: 'bootstrap',
    added_at: ports.clock.nowIso(),
    last_login_at: null,
  });

  const recipe = await recipesRepo.createRecipe({
    id: 'rec-1',
    data: {
      slug: 'apple-galette',
      title: 'Clara Alder Apple Galette',
      summary: 'Handwritten index card from 1912.',
      story_md: '',
      ingredients: [{ id: 'ing-1', quantity: '4', unit: '', item: 'apples', note: '', group: '' }],
      steps: [{ id: 'step-1', instruction: 'Bake until golden.', note: '' }],
      prep_minutes: null,
      cook_minutes: null,
      servings: '',
      course: 'dessert',
      tags: ['heirloom'],
      provenance_note: '',
      source_era: '1912',
      attributed_person_id: 'p-clara',
    },
    actor: { id: 'editor@example.test', name: 'Sam Birch' },
    nowIso: '2026-01-01T00:00:00Z',
  });
  await recipesRepo.addPhoto({
    id: 'rphoto-1',
    recipe_id: recipe.id,
    r2_key: 'recipes/pie-card.png',
    mime_type: 'image/png',
    size_bytes: TINY_PNG_BYTES.byteLength,
    sha256: pngSha,
    width: 1,
    height: 1,
    orientation: 1,
    caption: 'Front of 1912 handwritten recipe card',
    card_side: 'front',
    sort_order: 0,
    uploaded_by: { id: 'editor@example.test', name: 'Sam Birch' },
    nowIso: '2026-01-01T00:00:00Z',
  });

  const sharpRasterizer = createSharpOgImageRasterizer();
  const capturedSvgs: string[] = [];
  const capturingRasterizer = {
    async rasterizeSvgToPng(svg: string): Promise<Uint8Array> {
      capturedSvgs.push(svg);
      return sharpRasterizer.rasterizeSvgToPng(svg);
    },
  };

  const server = createKinloomServer({
    siteConfig,
    ports: {
      ...ports,
      assetHandler: createStubAssetHandler(),
      ogImageRasterizer: capturingRasterizer,
      ogImageCache,
      plugins: [recipesPlugin],
    },
    sessionSecret,
    mode: options.authMode,
  });

  const sessionToken = await signSessionToken({
    secret: sessionSecret,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'editor@example.test',
      display_name: 'Sam Birch',
      role: 'editor',
    },
  });
  const authCookie = `${PROD_SESSION_COOKIE_NAME}=${sessionToken}`;

  return {
    server,
    ports,
    siteConfig,
    recipesRepo,
    recipesPlugin,
    ogImageCache,
    capturedSvgs,
    origin,
    authCookie,
  };
}

describe('media deep links, dynamic /og/media cards, ?og= keys, and invite previews', () => {
  it('rewrites HTML OG tags and renders 1200x630 /og/media/:id.png cards (and 301 redirects .svg) on public archives', async () => {
    const { server, capturedSvgs, origin } = await seedFixtureArchive({ authMode: 'public' });

    const personHtmlRes = await server.fetch(
      new Request(`${origin}/person/clara-alder?item=m-letter-1892&callout=sig-top`, {
        headers: { accept: 'text/html' },
      })
    );
    expect(personHtmlRes.status).toBe(200);
    const personHtml = await personHtmlRes.text();
    expect(personHtml).toContain('Letter from Portland Harbor');
    expect(personHtml).toContain('Signature in top margin');
    expect(personHtml).toContain('/og/media/m-letter-1892.png?callout=sig-top');
    expect(personHtml).toContain(`${origin}/person/clara-alder?item=m-letter-1892&amp;callout=sig-top`);

    const evidenceHtmlRes = await server.fetch(
      new Request(`${origin}/evidence?tab=media&media=letter&item=m-letter-1892`, {
        headers: { accept: 'text/html' },
      })
    );
    expect(evidenceHtmlRes.status).toBe(200);
    const evidenceHtml = await evidenceHtmlRes.text();
    expect(evidenceHtml).toContain('Letter from Portland Harbor');
    expect(evidenceHtml).toContain('/og/media/m-letter-1892.png');

    const recipeHtmlRes = await server.fetch(
      new Request(`${origin}/recipes/apple-galette?item=rphoto-1`, {
        headers: { accept: 'text/html' },
      })
    );
    expect(recipeHtmlRes.status).toBe(200);
    const recipeHtml = await recipeHtmlRes.text();
    expect(recipeHtml).toContain('Front of 1912 handwritten recipe card');
    expect(recipeHtml).toContain('/og/media/rphoto-1.png');

    // .svg permanently redirects to .png
    const svgRedirectRes = await server.fetch(
      new Request(`${origin}/og/media/m-letter-1892.svg?callout=sig-top`)
    );
    expect(svgRedirectRes.status).toBe(301);
    expect(svgRedirectRes.headers.get('location')).toContain('/og/media/m-letter-1892.png');

    // .png rasterizes real 1200x630 PNG from SVG containing caption, callout subtitle, and vignette
    const pngRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png?callout=sig-top`));
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toContain('image/png');
    const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(hasPngMagicBytes(pngBytes)).toBe(true);
    const renderedSvg = capturedSvgs.at(-1) ?? '';
    expect(renderedSvg).toContain('Letter from Portland');
    expect(renderedSvg).toContain('Harbor');
    expect(renderedSvg).toContain('Signature in top margin');
    expect(renderedSvg).toContain('data:image/png;base64,');

    // Unknown callouts are ignored so cache keys remain bounded
    const unknownCalloutPngRes = await server.fetch(
      new Request(`${origin}/og/media/m-letter-1892.png?callout=does-not-exist`)
    );
    expect(unknownCalloutPngRes.status).toBe(200);
    const unknownCalloutSvg = capturedSvgs.at(-1) ?? '';
    expect(unknownCalloutSvg).not.toContain('does-not-exist');
  });

  it('fails closed for living-linked media across HTML OG tags, /og/media cards, and invite previews', async () => {
    const { server, ports, siteConfig, recipesPlugin, capturedSvgs, origin } = await seedFixtureArchive({
      authMode: 'public',
    });

    for (const livingMediaId of ['m-living-pic', 'm-living-event-pic']) {
      const htmlRes = await server.fetch(
        new Request(`${origin}/person/clara-alder?item=${livingMediaId}&callout=grad-cap`, {
          headers: { accept: 'text/html' },
        })
      );
      const html = await htmlRes.text();
      expect(html).not.toContain('Jordan Alder');
      expect(html).not.toContain('Private graduation detail');
      expect(html).not.toContain('Reunion group photo');
      expect(html).not.toContain(`/og/media/${livingMediaId}`);

      const pngRes = await server.fetch(
        new Request(`${origin}/og/media/${livingMediaId}.png?callout=grad-cap`)
      );
      expect(pngRes.status).toBe(200);
      expect(pngRes.headers.get('content-type')).toBe('image/png');
      const renderedSvg = capturedSvgs.at(-1) ?? '';
      expect(renderedSvg.length).toBeGreaterThan(0);
      expect(renderedSvg).not.toContain('Jordan Alder');
      expect(renderedSvg).not.toContain('Private graduation detail');
      expect(renderedSvg).not.toContain('Reunion group photo');
      expect(renderedSvg).not.toContain('data:image/');

      const preview = await resolveInvitePreviewDestination({
        repository: ports.repository,
        clock: ports.clock,
        ports,
        nextPath: `/evidence?tab=media&item=${livingMediaId}`,
        siteConfig,
        plugins: [recipesPlugin],
      });
      expect(preview).toBeNull();
    }
  });

  it('mints and verifies target-bound ?og= keys for media deep links on private archives and refuses living media', async () => {
    const { server, capturedSvgs, origin, authCookie } = await seedFixtureArchive({ authMode: 'private' });

    const gatedHtmlRes = await server.fetch(
      new Request(`${origin}/person/clara-alder?item=m-letter-1892&callout=sig-top`, {
        headers: { accept: 'text/html' },
      })
    );
    const gatedHtml = await gatedHtmlRes.text();
    expect(gatedHtml).not.toContain('Letter from Portland Harbor');
    expect(gatedHtml).not.toContain('Signature in top margin');

    const mintRes = await server.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', cookie: authCookie },
        body: JSON.stringify({ path: '/person/clara-alder?item=m-letter-1892&callout=sig-top' }),
      })
    );
    expect(mintRes.status).toBe(200);
    const mintBody = (await mintRes.json()) as { key: string };
    expect(mintBody.key).toMatch(/^v1\./);

    const unlockedHtmlRes = await server.fetch(
      new Request(`${origin}/person/clara-alder?item=m-letter-1892&callout=sig-top&og=${mintBody.key}`, {
        headers: { accept: 'text/html' },
      })
    );
    const unlockedHtml = await unlockedHtmlRes.text();
    expect(unlockedHtml).toContain('Letter from Portland Harbor');
    expect(unlockedHtml).toContain('Signature in top margin');
    expect(unlockedHtml).toContain(`/og/media/m-letter-1892.png?callout=sig-top&amp;og=${mintBody.key}`);

    const unlockedPngRes = await server.fetch(
      new Request(`${origin}/og/media/m-letter-1892.png?callout=sig-top&og=${mintBody.key}`)
    );
    expect(unlockedPngRes.status).toBe(200);
    const unlockedSvg = capturedSvgs.at(-1) ?? '';
    expect(unlockedSvg).toContain('Letter from Portland');
    expect(unlockedSvg).toContain('Harbor');
    expect(unlockedSvg).toContain('Signature in top margin');

    const wrongCalloutPngRes = await server.fetch(
      new Request(`${origin}/og/media/m-letter-1892.png?callout=1&og=${mintBody.key}`)
    );
    expect(wrongCalloutPngRes.status).toBe(403);

    const livingMintRes = await server.fetch(
      new Request(`${origin}/api/og/preview-key`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', cookie: authCookie },
        body: JSON.stringify({ path: '/person/clara-alder?item=m-living-pic' }),
      })
    );
    expect(livingMintRes.status).toBe(403);
  });

  it('returns safe media invite preview metadata for eligible non-living ?item= deep links', async () => {
    const { ports, siteConfig, recipesPlugin } = await seedFixtureArchive({ authMode: 'private' });

    const mediaPreview = await resolveInvitePreviewDestination({
      repository: ports.repository,
      clock: ports.clock,
      ports,
      nextPath: '/person/clara-alder?item=m-letter-1892&callout=sig-top',
      siteConfig,
      plugins: [recipesPlugin],
    });
    expect(mediaPreview).toEqual({
      kind: 'media',
      title: 'Signature in top margin — Letter from Portland Harbor',
      description:
        'Highlighted excerpt "Signature in top margin" in Letter from Portland Harbor (1892) in Alder Family Archive.',
      imagePath: '/og/media/m-letter-1892.png?callout=sig-top',
      ogTarget: { kind: 'media', id: 'm-letter-1892', callout: 'sig-top' },
    });

    const recipePhotoPreview = await resolveInvitePreviewDestination({
      repository: ports.repository,
      clock: ports.clock,
      ports,
      nextPath: '/recipes/apple-galette?item=rphoto-1',
      siteConfig,
      plugins: [recipesPlugin],
    });
    expect(recipePhotoPreview).toMatchObject({
      kind: 'media',
      title: 'Front of 1912 handwritten recipe card',
      imagePath: '/og/media/rphoto-1.png',
      ogTarget: { kind: 'media', id: 'rphoto-1' },
    });
    expect(recipePhotoPreview?.description).toBeTruthy();
  });

  it('rejects forged ?og= keys before media lookups, screens lowercase provenance, fails closed on missing event_id, and avoids shared site cache writes on missing media', async () => {
    const privateFixture = await seedFixtureArchive({ authMode: 'private' });
    const getEntitySpy = vi.spyOn(privateFixture.ports.repository, 'getEntity');
    const forgedKey = `v1.${'B'.repeat(43)}`;
    const forgedRes = await privateFixture.server.fetch(
      new Request(`${privateFixture.origin}/og/media/m-letter-1892.png?callout=sig-top&og=${forgedKey}`)
    );
    expect(forgedRes.status).toBe(403);
    expect(getEntitySpy).not.toHaveBeenCalledWith('media', 'm-letter-1892');

    const publicFixture = await seedFixtureArchive({ authMode: 'public' });
    const author = { author_id: 'editor@example.test', author_name: 'Editor', author_type: 'human' as const };
    await publicFixture.ports.repository.commitAtomicMutations({
      batch_id: null,
      author,
      nowIso: publicFixture.ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'media',
          entity_id: 'm-prov-leak',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Media with lowercase living name in provenance',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'm-prov-leak',
            person_id: 'per_clara',
            person_name: 'Clara Alder',
            file: '/media/prov-leak.jpg',
            caption: 'Harbor postcard',
            kind: 'family_photo',
            provenance: 'Scanned by jordan alder in 2024',
          },
        },
        {
          entity_type: 'media',
          entity_id: 'm-dangling-event',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Media with missing event link',
          has_primary_source: false,
          before_json: null,
          after_json: {
            id: 'm-dangling-event',
            person_id: 'per_clara',
            person_name: 'Clara Alder',
            file: '/media/dangling.jpg',
            caption: 'Reunion snapshot',
            kind: 'family_photo',
            event_id: 'evt_missing_record',
          },
        },
      ],
    });

    const provResult = await resolveSafeMediaForOg({
      itemId: 'm-prov-leak',
      entityStore: publicFixture.ports.repository,
      siteConfig: publicFixture.siteConfig,
      clock: publicFixture.ports.clock,
      mode: 'public',
    });
    expect(provResult.status).toBe('redacted');

    const danglingResult = await resolveSafeMediaForOg({
      itemId: 'm-dangling-event',
      entityStore: publicFixture.ports.repository,
      siteConfig: publicFixture.siteConfig,
      clock: publicFixture.ports.clock,
      mode: 'public',
    });
    expect(danglingResult.status).toBe('redacted');

    const cachePut = vi.fn(async () => undefined);
    const missingCacheRes = await handleDynamicOgRequest({
      pathname: '/og/media/does-not-exist.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin: publicFixture.origin,
      siteConfig: publicFixture.siteConfig,
      repository: publicFixture.ports.repository,
      ogImageCache: {
        async get() {
          return null;
        },
        put: cachePut,
      },
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(missingCacheRes?.status).toBe(200);
    expect(cachePut).not.toHaveBeenCalled();
  });

  it('serves warm public /og/media/:id.png cache hits with at most one getHeadRevisionId query and zero entity or privacy queries', async () => {
    const { server, ports, origin } = await seedFixtureArchive({ authMode: 'public' });

    const coldRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png`));
    expect(coldRes.status).toBe(200);
    expect(coldRes.headers.get('x-kinloom-og-cache')).toBe('miss');

    const headRevSpy = vi.spyOn(ports.repository, 'getHeadRevisionId');
    const getEntitySpy = vi.spyOn(ports.repository, 'getEntity');
    const getLivingSpy = vi.spyOn(ports.repository, 'getLivingPersonIds');
    const getSlugsBatchSpy = vi.spyOn(ports.repository, 'getEntitiesBySlugsBatch');
    const findMediaUrlsSpy = vi.fn(async () => new Set<string>());
    Object.assign(ports.repository, { findMediaUrlsLinkedToLiving: findMediaUrlsSpy });

    const warmRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png`));
    expect(warmRes.status).toBe(200);
    expect(warmRes.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(headRevSpy).toHaveBeenCalledTimes(1);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(getLivingSpy).not.toHaveBeenCalled();
    expect(getSlugsBatchSpy).not.toHaveBeenCalled();
    expect(findMediaUrlsSpy).not.toHaveBeenCalled();
  });

  it('re-checks and writes only the canonical cache key for unrecognized callout params and reuses cached site cards on redacted media', async () => {
    const { ports, siteConfig, origin } = await seedFixtureArchive({ authMode: 'public' });
    const cacheEntries = new Map<string, Uint8Array>();
    const cacheGet = vi.fn(async (key: string) => {
      const hit = cacheEntries.get(key);
      return hit ? new Uint8Array(hit) : null;
    });
    const cachePut = vi.fn(async (key: string, bytes: Uint8Array) => {
      cacheEntries.set(key, new Uint8Array(bytes));
    });
    const rasterizeSvgToPng = vi.fn(async () => TINY_PNG_BYTES);

    const bogusColdRes = await handleDynamicOgRequest({
      pathname: '/og/media/m-letter-1892.png',
      searchParams: new URLSearchParams({ callout: 'bogus' }),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: ports.repository,
      ogImageCache: { get: cacheGet, put: cachePut },
      ogImageRasterizer: { rasterizeSvgToPng },
      clock: ports.clock,
    });
    expect(bogusColdRes?.status).toBe(200);
    expect(bogusColdRes?.headers.get('x-kinloom-og-cache')).toBe('miss');
    expect(rasterizeSvgToPng).toHaveBeenCalledTimes(1);
    expect(cachePut).toHaveBeenCalledTimes(1);
    const writtenKeys = [...cacheEntries.keys()];
    expect(writtenKeys).toHaveLength(1);
    expect(writtenKeys[0]).toMatch(/^og\/v1\/media\/m-letter-1892\/r\d+-[0-9a-f]+\.png$/);
    expect(writtenKeys[0]).not.toContain('-q-');

    // Second request with a different bogus callout misses raw key, then hits canonical media key without rasterizing.
    const bogusWarmRes = await handleDynamicOgRequest({
      pathname: '/og/media/m-letter-1892.png',
      searchParams: new URLSearchParams({ callout: 'another-bogus' }),
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: ports.repository,
      ogImageCache: { get: cacheGet, put: cachePut },
      ogImageRasterizer: { rasterizeSvgToPng },
      clock: ports.clock,
    });
    expect(bogusWarmRes?.status).toBe(200);
    expect(bogusWarmRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(rasterizeSvgToPng).toHaveBeenCalledTimes(1);
    expect(cachePut).toHaveBeenCalledTimes(1);

    // Warm the shared site card, then request a living-linked media item: hits site card without writing under /media/:id.
    const siteWarmRes = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: ports.repository,
      ogImageCache: { get: cacheGet, put: cachePut },
      ogImageRasterizer: { rasterizeSvgToPng },
      clock: ports.clock,
    });
    expect(siteWarmRes?.status).toBe(200);
    expect(rasterizeSvgToPng).toHaveBeenCalledTimes(2);
    expect(cachePut).toHaveBeenCalledTimes(2);

    const livingRes = await handleDynamicOgRequest({
      pathname: '/og/media/m-living-pic.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: ports.repository,
      ogImageCache: { get: cacheGet, put: cachePut },
      ogImageRasterizer: { rasterizeSvgToPng },
      clock: ports.clock,
    });
    expect(livingRes?.status).toBe(200);
    expect(livingRes?.headers.get('x-kinloom-og-cache')).toBe('hit');
    expect(rasterizeSvgToPng).toHaveBeenCalledTimes(2);
    expect(cachePut).toHaveBeenCalledTimes(2);
    expect([...cacheEntries.keys()].some((key) => key.includes('m-living-pic'))).toBe(false);
  });

  it('invalidates cached public /og/media/:id.png when a photo is updated to tag a living person and rolls over across calendar years', async () => {
    const { server, ports, capturedSvgs, ogImageCache, origin } = await seedFixtureArchive({
      authMode: 'public',
    });

    const firstRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png`));
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get('x-kinloom-og-cache')).toBe('miss');

    const secondRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png`));
    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get('x-kinloom-og-cache')).toBe('hit');

    const existingMedia = await ports.repository.getEntity('media', 'm-letter-1892');
    expect(existingMedia).not.toBeNull();
    const currentMediaData = existingMedia && 'data' in existingMedia ? existingMedia.data : {};
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'editor@example.test', author_name: 'Sam Birch', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'media',
          entity_id: 'm-letter-1892',
          slug: null,
          action: 'update',
          expected_parent_revision_id: existingMedia?.current_revision_id ?? null,
          summary: 'Tag living descendant on photo',
          has_primary_source: true,
          before_json: currentMediaData,
          after_json: {
            ...currentMediaData,
            person_ids: ['p-clara', 'p-jordan'],
          },
        },
      ],
    });

    const cacheSizeBefore = ogImageCache.size;
    const afterUpdateRes = await server.fetch(new Request(`${origin}/og/media/m-letter-1892.png`));
    expect(afterUpdateRes.status).toBe(200);
    expect(afterUpdateRes.headers.get('x-kinloom-og-cache')).toBe('bypass');
    const redactedSvg = capturedSvgs.at(-1) ?? '';
    expect(redactedSvg).not.toContain('Letter from Portland');
    expect(redactedSvg).not.toContain('data:image/');
    expect(ogImageCache.size).toBe(cacheSizeBefore);

    // Calendar-year rollover guardrail: when privacy.referenceYear is unset, advancing the year invalidates cache keys.
    const dynamicYearConfig = parseKinloomConfig({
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
      },
    });
    const yearCache = new InMemoryOgImageCache();
    let currentYear = 2026;
    const rollingClock = {
      now: () => new Date(`${currentYear}-06-01T12:00:00.000Z`),
      nowIso: () => `${currentYear}-06-01T12:00:00.000Z`,
      currentYear: () => currentYear,
    };
    const year2026Res = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig: dynamicYearConfig,
      repository: ports.repository,
      ogImageCache: yearCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
      clock: rollingClock,
    });
    expect(year2026Res?.headers.get('x-kinloom-og-cache')).toBe('miss');

    currentYear = 2027;
    const year2027Res = await handleDynamicOgRequest({
      pathname: '/og/site.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig: dynamicYearConfig,
      repository: ports.repository,
      ogImageCache: yearCache,
      ogImageRasterizer: {
        async rasterizeSvgToPng() {
          return TINY_PNG_BYTES;
        },
      },
      clock: rollingClock,
    });
    expect(year2027Res?.headers.get('x-kinloom-og-cache')).toBe('miss');
    expect(yearCache.size).toBe(2);
  });

  it('batches 15 tagged non-living people and 3 media URLs into single D1 round-trips and parallelizes event + living-ID lookups', async () => {
    const siteConfig = makeSiteConfig(true);
    const taggedPersonIds = Array.from({ length: 15 }, (_, idx) => `p-ancestor-${idx + 1}`);
    const personRows = new Map<string, StoredEntityRow>();
    for (const pid of taggedPersonIds) {
      const person: RawPerson = {
        id: pid,
        slug: pid,
        full_name: `Ancestor ${pid}`,
        given_name: 'Ancestor',
        surname: pid,
        alt_names: [],
        sex: 'U',
        birth_edtf: '1850',
        death_edtf: '1920',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        portrait_url: null,
        has_primary_source: true,
      };
      personRows.set(pid, {
        entity_type: 'person',
        entity_id: pid,
        slug: pid,
        data: toEntityPayload(person),
        current_revision_id: asRevisionId(1),
        has_primary_source: true,
        updated_at: '2026-01-01T00:00:00.000Z',
        deleted_at: null,
      });
    }

    const mediaItem: MediaItem = {
      id: 'm-group-1895',
      file: '/media/group-1895.jpg',
      thumb_file: '/media/group-1895-thumb.jpg',
      poster_url: '/media/group-1895-poster.jpg',
      kind: 'family_photo',
      caption: '1895 Homestead Gathering',
      date_edtf: '1895',
      person_id: taggedPersonIds[0],
      person_ids: taggedPersonIds.slice(0, 10),
      event_id: 'ev-gathering-1895',
    };

    const eventRow: StoredEntityRow = {
      entity_type: 'event',
      entity_id: 'ev-gathering-1895',
      slug: null,
      data: toEntityPayload({
        id: 'ev-gathering-1895',
        type: 'custom',
        scope: 'family',
        event_kind: 'point_event',
        title: '1895 Homestead Gathering',
        participants: taggedPersonIds
          .slice(10)
          .map((personId) => ({ person_id: personId, role: 'attendee' })),
        date_edtf: '1895',
        date_display: '1895',
        time_min: 1895,
        time_max: 1895,
      }),
      current_revision_id: asRevisionId(1),
      has_primary_source: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };

    const mediaRow: StoredEntityRow = {
      entity_type: 'media',
      entity_id: mediaItem.id,
      slug: null,
      data: toEntityPayload(mediaItem),
      current_revision_id: asRevisionId(1),
      has_primary_source: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };

    // Track concurrent invocation of getEntity('event', ...) and getLivingPersonIds().
    let eventInFlight = false;
    let sawEventAndLivingInParallel = false;
    let releaseEvent: (() => void) | null = null;
    const eventGate = new Promise<void>((resolve) => {
      releaseEvent = resolve;
    });

    const getEntity = vi.fn(async (entityType: string, entityId: string) => {
      if (entityType === 'media' && entityId === mediaItem.id) {
        return mediaRow;
      }
      if (entityType === 'event' && entityId === 'ev-gathering-1895') {
        eventInFlight = true;
        await eventGate;
        eventInFlight = false;
        return eventRow;
      }
      return null;
    });

    const getLivingPersonIds = vi.fn(async () => {
      if (eventInFlight) {
        sawEventAndLivingInParallel = true;
      }
      releaseEvent?.();
      return new Set<string>(['p-living-unrelated']);
    });

    const getEntitiesBySlugsBatch = vi.fn(
      async (
        keys: readonly { readonly entityType: 'person' | 'place' | 'narrative'; readonly slugOrId: string }[]
      ) => {
        const result = new Map<string, StoredEntityRow | null>();
        for (const key of keys) {
          const composite = entitySlugLookupCompositeKey(key.entityType, key.slugOrId);
          result.set(composite, personRows.get(key.slugOrId) ?? null);
        }
        return result;
      }
    );

    const findMediaUrlsLinkedToLiving = vi.fn(async () => new Set<string>());
    const getEntityBySlug = vi.fn(async () => null);
    const isMediaUrlLinkedToLiving = vi.fn(async () => false);
    const isMediaUrlLinkedToLivingPerson = vi.fn(async () => false);
    const getEntitiesBatch = vi.fn(async () => new Map<string, StoredEntityRow | null>());

    const batchStore: OgEntityStore = {
      getEntity,
      getEntityBySlug,
      getEntitiesBySlugsBatch,
      getEntitiesBatch,
      getLivingPersonIds,
      findMediaUrlsLinkedToLiving,
      isMediaUrlLinkedToLiving,
      isMediaUrlLinkedToLivingPerson,
      getHeadRevisionId: async () => asRevisionId(7),
    };

    const resolved = await resolveSafeMediaForOg({
      itemId: mediaItem.id,
      entityStore: batchStore,
      siteConfig,
      mode: 'public',
    });

    expect(resolved.status).toBe('ok');
    expect(sawEventAndLivingInParallel).toBe(true);
    expect(getEntity).toHaveBeenCalledTimes(2);
    expect(getEntity).toHaveBeenNthCalledWith(1, 'media', mediaItem.id);
    expect(getEntity).toHaveBeenNthCalledWith(2, 'event', 'ev-gathering-1895');
    expect(getLivingPersonIds).toHaveBeenCalledTimes(1);
    expect(getEntitiesBySlugsBatch).toHaveBeenCalledTimes(1);
    expect(getEntitiesBySlugsBatch.mock.calls[0]?.[0]).toHaveLength(15);
    expect(findMediaUrlsLinkedToLiving).toHaveBeenCalledTimes(1);
    expect(findMediaUrlsLinkedToLiving).toHaveBeenCalledWith(
      ['/media/group-1895-thumb.jpg', '/media/group-1895.jpg', '/media/group-1895-poster.jpg'],
      new Set(['p-living-unrelated'])
    );
    expect(getEntityBySlug).not.toHaveBeenCalled();
    expect(isMediaUrlLinkedToLiving).not.toHaveBeenCalled();
    expect(isMediaUrlLinkedToLivingPerson).not.toHaveBeenCalled();

    // Verify findMediaUrlsLinkedToLiving redacts when any URL is linked to a living person.
    findMediaUrlsLinkedToLiving.mockResolvedValueOnce(new Set(['/media/group-1895.jpg']));
    const redactedByUrl = await resolveSafeMediaForOg({
      itemId: mediaItem.id,
      entityStore: batchStore,
      siteConfig,
      mode: 'public',
    });
    expect(redactedByUrl.status).toBe('redacted');

    // Verify minimal-store fallback without batch methods still resolves safely.
    const minimalStore: OgEntityStore = {
      async getEntity(entityType, entityId) {
        if (entityType === 'media' && entityId === mediaItem.id) return mediaRow;
        if (entityType === 'event' && entityId === 'ev-gathering-1895') return eventRow;
        if (entityType === 'person') return personRows.get(entityId) ?? null;
        return null;
      },
      async getLivingPersonIds() {
        return new Set<string>();
      },
    };
    const fallbackResolved = await resolveSafeMediaForOg({
      itemId: mediaItem.id,
      entityStore: minimalStore,
      siteConfig,
      mode: 'public',
    });
    expect(fallbackResolved.status).toBe('ok');
  });

  it('never caches plugin recipe photos in headRev-keyed ogImageCache so edits mentioning living people and deletes take effect immediately', async () => {
    // 1. Editing a recipe to mention a living person immediately stops serving the recipe photo PNG without bumping headRev.
    const editFixture = await seedFixtureArchive({ authMode: 'public' });
    const headRevBeforeEdit = await editFixture.ports.repository.getHeadRevisionId();

    const firstEditRes = await editFixture.server.fetch(
      new Request(`${editFixture.origin}/og/media/rphoto-1.png`)
    );
    expect(firstEditRes.status).toBe(200);
    expect(firstEditRes.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(editFixture.ogImageCache.size).toBe(0);
    const firstEditSvg = editFixture.capturedSvgs.at(-1) ?? '';
    expect(firstEditSvg).toContain('Front of 1912');
    expect(firstEditSvg).toContain('handwritten recipe card');
    expect(firstEditSvg).toContain('data:image/png;base64,');

    const updateOutcome = await editFixture.recipesRepo.updateRecipe({
      id: 'rec-1',
      data: {
        expected_version: 1,
        slug: 'apple-galette',
        title: 'Clara Alder Apple Galette',
        summary: 'Shared by Jordan Alder at the reunion.',
        story_md: '',
        ingredients: [{ id: 'ing-1', quantity: '4', unit: '', item: 'apples', note: '', group: '' }],
        steps: [{ id: 'step-1', instruction: 'Bake until golden.', note: '' }],
        prep_minutes: null,
        cook_minutes: null,
        servings: '',
        course: 'dessert',
        tags: ['heirloom'],
        provenance_note: '',
        source_era: '1912',
        attributed_person_id: 'p-clara',
      },
      actor: { id: 'editor@example.test', name: 'Sam Birch' },
      nowIso: '2026-01-02T00:00:00Z',
    });
    expect(updateOutcome.kind).toBe('updated');
    expect(await editFixture.ports.repository.getHeadRevisionId()).toBe(headRevBeforeEdit);

    const afterLivingEditRes = await editFixture.server.fetch(
      new Request(`${editFixture.origin}/og/media/rphoto-1.png`)
    );
    expect(afterLivingEditRes.status).toBe(200);
    expect(afterLivingEditRes.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(editFixture.ogImageCache.size).toBe(0);
    const afterLivingEditSvg = editFixture.capturedSvgs.at(-1) ?? '';
    expect(afterLivingEditSvg).not.toContain('handwritten recipe card');
    expect(afterLivingEditSvg).not.toContain('Jordan Alder');
    expect(afterLivingEditSvg).not.toContain('data:image/');

    // 2. Deleting a recipe photo immediately stops serving the recipe photo PNG without bumping headRev.
    const deleteFixture = await seedFixtureArchive({ authMode: 'public' });
    const headRevBeforeDelete = await deleteFixture.ports.repository.getHeadRevisionId();

    const firstDeleteRes = await deleteFixture.server.fetch(
      new Request(`${deleteFixture.origin}/og/media/rphoto-1.png`)
    );
    expect(firstDeleteRes.status).toBe(200);
    expect(firstDeleteRes.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(deleteFixture.ogImageCache.size).toBe(0);
    const firstDeleteSvg = deleteFixture.capturedSvgs.at(-1) ?? '';
    expect(firstDeleteSvg).toContain('Front of 1912');
    expect(firstDeleteSvg).toContain('handwritten recipe card');
    expect(firstDeleteSvg).toContain('data:image/png;base64,');

    const deleted = await deleteFixture.recipesRepo.softDeletePhoto(
      'rec-1',
      'rphoto-1',
      '2026-01-02T00:00:00Z'
    );
    expect(deleted).not.toBeNull();
    expect(await deleteFixture.ports.repository.getHeadRevisionId()).toBe(headRevBeforeDelete);

    const afterDeleteRes = await deleteFixture.server.fetch(
      new Request(`${deleteFixture.origin}/og/media/rphoto-1.png`)
    );
    expect(afterDeleteRes.status).toBe(200);
    expect(afterDeleteRes.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(deleteFixture.ogImageCache.size).toBe(0);
    const afterDeleteSvg = deleteFixture.capturedSvgs.at(-1) ?? '';
    expect(afterDeleteSvg).not.toContain('handwritten recipe card');
    expect(afterDeleteSvg).not.toContain('data:image/');
  });

  it('bypasses early media OG cache when repository lacks getHeadRevisionId or headRev is 0', async () => {
    const { ports, siteConfig, origin } = await seedFixtureArchive({ authMode: 'public' });
    const rasterizer = {
      async rasterizeSvgToPng() {
        return TINY_PNG_BYTES;
      },
    };

    const storeWithoutRevision: OgEntityStore = {
      getEntity: (type, id) => ports.repository.getEntity(type, id),
      getLivingPersonIds: () => ports.repository.getLivingPersonIds(),
    };
    const noRevCache = new InMemoryOgImageCache();
    const noRevRes1 = await handleDynamicOgRequest({
      pathname: '/og/media/m-letter-1892.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: storeWithoutRevision,
      ogImageCache: noRevCache,
      ogImageRasterizer: rasterizer,
      clock: ports.clock,
    });
    expect(noRevRes1?.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(noRevCache.size).toBe(0);

    const zeroRevCache = new InMemoryOgImageCache();
    const storeWithZeroRev: OgEntityStore = {
      ...storeWithoutRevision,
      getHeadRevisionId: async () => asRevisionId(0),
    };
    const zeroRevRes = await handleDynamicOgRequest({
      pathname: '/og/media/m-letter-1892.png',
      headOnly: false,
      isSecure: true,
      mode: 'public',
      origin,
      siteConfig,
      repository: storeWithZeroRev,
      ogImageCache: zeroRevCache,
      ogImageRasterizer: rasterizer,
      clock: ports.clock,
    });
    expect(zeroRevRes?.headers.get('x-kinloom-og-cache')).toBe('bypass');
    expect(zeroRevCache.size).toBe(0);
  });

  it('redacts media referencing a living person by slug via defense-in-depth effectiveLivingIds check', async () => {
    const siteConfig = makeSiteConfig(true);
    const slugReferencedMedia: MediaItem = {
      id: 'm-slug-ref',
      file: '/media/slug-ref.jpg',
      kind: 'family_photo',
      caption: 'Porch snapshot',
      date_edtf: '1920',
      person_id: 'jordan-alder-slug',
    };
    const mediaRow: StoredEntityRow = {
      entity_type: 'media',
      entity_id: slugReferencedMedia.id,
      slug: null,
      data: toEntityPayload(slugReferencedMedia),
      current_revision_id: asRevisionId(1),
      has_primary_source: true,
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };
    // Simulate a row whose payload fields would pass isOgPersonRedacted, while effectiveLivingIds
    // marks its canonical entity ID as living.
    const personRow: StoredEntityRow = {
      entity_type: 'person',
      entity_id: 'p-jordan',
      slug: 'jordan-alder-slug',
      data: toEntityPayload({
        id: 'p-jordan',
        slug: 'jordan-alder-slug',
        full_name: 'Jordan Alder',
        given_name: 'Jordan',
        surname: 'Alder',
        alt_names: [],
        sex: 'U',
        birth_edtf: '1850',
        death_edtf: '1920',
        is_living: false,
        lineage_group: 'descendant',
        branch: 'alder',
        portrait_url: null,
        has_primary_source: false,
      }),
      current_revision_id: asRevisionId(1),
      has_primary_source: false,
      updated_at: '2026-01-01T00:00:00.000Z',
      deleted_at: null,
    };

    const batchStore: OgEntityStore = {
      async getEntity(entityType, entityId) {
        if (entityType === 'media' && entityId === slugReferencedMedia.id) return mediaRow;
        return null;
      },
      async getLivingPersonIds() {
        return new Set<string>(['p-jordan']);
      },
      async getEntitiesBySlugsBatch(keys) {
        const result = new Map<string, StoredEntityRow | null>();
        for (const key of keys) {
          const composite = entitySlugLookupCompositeKey(key.entityType, key.slugOrId);
          result.set(composite, key.slugOrId === 'jordan-alder-slug' ? personRow : null);
        }
        return result;
      },
      async findMediaUrlsLinkedToLiving() {
        return new Set<string>();
      },
    };
    const batchResult = await resolveSafeMediaForOg({
      itemId: slugReferencedMedia.id,
      entityStore: batchStore,
      siteConfig,
      mode: 'public',
    });
    expect(batchResult.status).toBe('redacted');

    const fallbackStore: OgEntityStore = {
      async getEntity(entityType, entityId) {
        if (entityType === 'media' && entityId === slugReferencedMedia.id) return mediaRow;
        return null;
      },
      async getEntityBySlug(entityType, slug) {
        if (entityType === 'person' && slug === 'jordan-alder-slug') return personRow;
        return null;
      },
      async getLivingPersonIds() {
        return new Set<string>(['p-jordan']);
      },
    };
    const fallbackResult = await resolveSafeMediaForOg({
      itemId: slugReferencedMedia.id,
      entityStore: fallbackStore,
      siteConfig,
      mode: 'public',
    });
    expect(fallbackResult.status).toBe('redacted');
  });
});
