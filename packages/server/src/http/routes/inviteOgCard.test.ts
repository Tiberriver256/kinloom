import { type Place, parseKinloomConfig, type RawPerson, toEntityPayload } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createSharpOgImageRasterizer } from '../../adapters/sharpOgRasterizer.js';
import { bytesToStream, sha256Hex } from '../../crypto.js';
import { AdminService } from '../../services/adminService.js';
import { InvitePreviewService, parseInvitePreviewTarget } from '../../services/invitePreviewService.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signInviteOgCapabilityToken, signSessionToken } from '../session.js';
import { createInviteOgRouteHandler } from './inviteOgRoutes.js';

const ORIGIN = 'https://stout.family';
const SESSION_SECRET = 'test-secret-for-signed-og-cards-2026';

// Minimal valid 1x1 PNG
const TINY_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return { width, height };
}

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&#39;': "'",
  '&quot;': '"',
  '&lt;': '<',
  '&gt;': '>',
};

function extractMetaContent(html: string, attrName: 'property' | 'name', key: string): string | null {
  const re = new RegExp(`<meta\\s+${attrName}="${key}"\\s+content="([^"]*)"`, 'i');
  const match = html.match(re);
  if (match?.[1] === undefined) return null;
  return match[1].replace(/&(?:amp|#39|quot|lt|gt);/g, (entity) => HTML_ENTITY_MAP[entity] ?? entity);
}

const DECEASED_ARTHUR: RawPerson = {
  id: 'per_arthur_stout',
  slug: 'arthur-stout',
  full_name: 'Arthur Stout',
  given_name: 'Arthur',
  surname: 'Stout',
  alt_names: [],
  sex: 'M',
  birth_edtf: '1878',
  death_edtf: '1949',
  is_living: false,
  lineage_group: 'ancestor',
  branch: 'stout',
  has_primary_source: true,
  portrait_url: '/media/arthur-portrait.png',
  thumb_url: null,
};

const LIVING_CAROL: RawPerson = {
  id: 'per_carol_living',
  slug: 'carol-living',
  full_name: 'Carol Living',
  given_name: 'Carol',
  surname: 'Living',
  alt_names: [],
  sex: 'F',
  birth_edtf: '1988-05-12',
  death_edtf: '',
  is_living: true,
  lineage_group: 'descendant',
  branch: 'stout',
  has_primary_source: false,
  portrait_url: '/media/carol-secret.png',
  thumb_url: null,
};

const PLACE_BEDFORD: Place = {
  id: 'plc_bedford_ma',
  slug: 'bedford-ma',
  name: 'Bedford',
  full_name: 'Bedford, Massachusetts',
  place_type: 'town',
  parent_id: null,
  lat: 42.4906,
  lng: -71.276,
  summary: 'Historic Middlesex County town settled in 1729.',
  photo_url: '/media/bedford-town.png',
};

async function setupFixture(options?: {
  withRasterizer?: boolean;
  failingRasterizer?: boolean;
  withAssetHandler?: boolean;
}) {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Stout Family Archive',
      familyName: 'Stout Family',
      gedcomSourceName: 'STOUT_OG_TEST',
      footerCredit: 'Built with Kinloom',
    },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
  const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-06-01T12:00:00.000Z' });

  await ports.repository.upsertUser({
    email: 'admin@stout.family',
    display_name: 'Steward',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
  });
  await ports.repository.upsertUser({
    email: 'grandpa@stout.family',
    display_name: 'Father-in-Law',
    role: 'editor',
    added_by: 'admin@stout.family',
    added_at: '2026-01-02T00:00:00Z',
    last_login_at: null,
  });

  const seedResult = await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'admin@stout.family', author_name: 'Steward', author_type: 'human' },
    nowIso: '2026-06-01T11:00:00.000Z',
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: DECEASED_ARTHUR.id,
        slug: DECEASED_ARTHUR.slug,
        expected_parent_revision_id: null,
        before_json: null,
        after_json: toEntityPayload(DECEASED_ARTHUR),
        has_primary_source: true,
        summary: 'Seed deceased ancestor Arthur Stout',
      },
      {
        action: 'create',
        entity_type: 'person',
        entity_id: LIVING_CAROL.id,
        slug: LIVING_CAROL.slug,
        expected_parent_revision_id: null,
        before_json: null,
        after_json: toEntityPayload(LIVING_CAROL),
        has_primary_source: false,
        summary: 'Seed living relative Carol Living',
      },
      {
        action: 'create',
        entity_type: 'place',
        entity_id: PLACE_BEDFORD.id,
        slug: PLACE_BEDFORD.slug,
        expected_parent_revision_id: null,
        before_json: null,
        after_json: toEntityPayload(PLACE_BEDFORD),
        has_primary_source: false,
        summary: 'Seed historical place Bedford',
      },
    ],
  });
  expect(seedResult.kind).toBe('committed');

  const tinyHash = await sha256Hex(TINY_PNG_BYTES);
  await ports.mediaStore.put({
    key: 'media/arthur-portrait.png',
    body: bytesToStream(TINY_PNG_BYTES),
    contentType: 'image/png',
    sha256: tinyHash,
  });
  await ports.mediaStore.put({
    key: 'media/carol-secret.png',
    body: bytesToStream(TINY_PNG_BYTES),
    contentType: 'image/png',
    sha256: tinyHash,
  });
  await ports.mediaStore.put({
    key: 'media/bedford-town.png',
    body: bytesToStream(TINY_PNG_BYTES),
    contentType: 'image/png',
    sha256: tinyHash,
  });

  const ogImageRasterizer = options?.failingRasterizer
    ? {
        adapterKind: 'failing-test',
        async rasterizeSvgToPng() {
          throw new Error('Synthetic rasterizer failure');
        },
      }
    : options?.withRasterizer === false
      ? undefined
      : createSharpOgImageRasterizer();

  const assetHandler = options?.withAssetHandler
    ? {
        async fetch(request: Request) {
          if (new URL(request.url).pathname === '/og-default.png') {
            return new Response(TINY_PNG_BYTES, {
              status: 200,
              headers: { 'content-type': 'image/png' },
            });
          }
          return new Response('Not Found', { status: 404 });
        },
      }
    : undefined;

  const server = createKinloomServer({
    siteConfig,
    mode: 'private',
    sessionSecret: SESSION_SECRET,
    ports: {
      ...ports,
      ...(ogImageRasterizer ? { ogImageRasterizer } : {}),
      ...(assetHandler ? { assetHandler } : {}),
    },
  });

  const editorToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'grandpa@stout.family',
      display_name: 'Father-in-Law',
      role: 'editor',
    },
  });
  const editorCookie = `${getSessionCookieName(true)}=${editorToken}`;

  const inviteRes = await server.fetch(
    new Request(`${ORIGIN}/api/invites/personal`, {
      method: 'POST',
      headers: {
        cookie: editorCookie,
        origin: ORIGIN,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ next: '/person/arthur-stout' }),
    })
  );
  const inviteJson = (await inviteRes.json()) as {
    invite: { token: string };
    share_url: string;
  };

  return {
    siteConfig,
    ports,
    server,
    inviteToken: inviteJson.invite.token,
    shareUrl: inviteJson.share_url,
  };
}

describe('Capability-signed dynamic raster OG cards for private invites', () => {
  it('parses safe destination targets from nextPath', () => {
    expect(parseInvitePreviewTarget('/person/arthur-stout')).toEqual({
      kind: 'person',
      slug: 'arthur-stout',
    });
    expect(parseInvitePreviewTarget('/place/bedford-ma?tab=history')).toEqual({
      kind: 'place',
      slug: 'bedford-ma',
    });
    expect(parseInvitePreviewTarget('/')).toEqual({ kind: 'site' });
    expect(parseInvitePreviewTarget('//evil.com/person/arthur-stout')).toEqual({ kind: 'site' });
  });

  it('serves rich OG + Twitter HTML and a valid 1200x630 PNG with portrait for deceased ancestor without redeeming invite', async () => {
    const { ports, server, inviteToken, shareUrl } = await setupFixture();

    const crawlerRes = await server.fetch(
      new Request(shareUrl, {
        method: 'GET',
        headers: { 'user-agent': 'WhatsApp/2.23.20 A' },
      })
    );

    expect(crawlerRes.status).toBe(200);
    expect(crawlerRes.headers.get('set-cookie')).toBeNull();
    expect(crawlerRes.headers.get('cache-control')).toBe('private, no-store');
    expect(crawlerRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(crawlerRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const html = await crawlerRes.text();
    expect(html).not.toContain(inviteToken);
    expect(extractMetaContent(html, 'property', 'og:title')).toBe(
      'Arthur Stout (1878–1949) | Stout Family Archive'
    );
    expect(extractMetaContent(html, 'property', 'og:type')).toBe('profile');
    expect(extractMetaContent(html, 'property', 'og:image:width')).toBe('1200');
    expect(extractMetaContent(html, 'property', 'og:image:height')).toBe('630');
    expect(extractMetaContent(html, 'name', 'twitter:card')).toBe('summary_large_image');

    const ogImageUrl = extractMetaContent(html, 'property', 'og:image');
    expect(ogImageUrl).toMatch(/^https:\/\/stout\.family\/api\/og\/invite-card\.png\?cap=/);
    expect(ogImageUrl).not.toContain(inviteToken);

    const inviteAfterHtml = await ports.repository.getInvite(inviteToken);
    expect(inviteAfterHtml?.uses).toBe(0);

    // Fetch the signed PNG capability URL
    const imgRes = await server.fetch(new Request(ogImageUrl as string, { method: 'GET' }));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(imgRes.headers.get('set-cookie')).toBeNull();
    expect(imgRes.headers.get('cache-control')).toBe('private, no-store');
    expect(imgRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(imgRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    const pngBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(pngBytes.slice(0, 8)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(readPngDimensions(pngBytes)).toEqual({ width: 1200, height: 630 });

    // HEAD request also succeeds cleanly with zero body
    const headRes = await server.fetch(new Request(ogImageUrl as string, { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('image/png');
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    const inviteAfterImage = await ports.repository.getInvite(inviteToken);
    expect(inviteAfterImage?.uses).toBe(0);
  });

  it('strictly redacts living relatives in both crawler HTML and signed OG card SVG/PNG', async () => {
    const { siteConfig, ports, server, inviteToken } = await setupFixture();
    const livingUrl = `${ORIGIN}/invite/${inviteToken}?next=${encodeURIComponent('/person/carol-living')}`;

    const crawlerRes = await server.fetch(
      new Request(livingUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Slackbot-LinkExpanding 1.0' },
      })
    );
    expect(crawlerRes.status).toBe(200);
    const html = await crawlerRes.text();
    expect(html).not.toContain('Carol');
    expect(html).not.toContain('1988');
    expect(extractMetaContent(html, 'property', 'og:title')).toBe("You're invited to Stout Family Archive");
    expect(extractMetaContent(html, 'property', 'og:type')).toBe('website');

    const ogImageUrl = extractMetaContent(html, 'property', 'og:image');
    expect(ogImageUrl).toMatch(/^https:\/\/stout\.family\/api\/og\/invite-card\.png\?cap=/);

    const imgRes = await server.fetch(new Request(ogImageUrl as string, { method: 'GET' }));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(readPngDimensions(new Uint8Array(await imgRes.arrayBuffer()))).toEqual({
      width: 1200,
      height: 630,
    });

    // Even if a valid capability token explicitly targets the living person's ID, SVG rendering redacts fail-closed
    const previewService = new InvitePreviewService({
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
    });
    const forgedLivingCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex(inviteToken),
      target: `person:${LIVING_CAROL.id}`,
    });
    const svgResult = await previewService.renderCapabilityCardSvg(forgedLivingCap);
    expect(svgResult.status).toBe('ok');
    if (svgResult.status === 'ok') {
      expect(svgResult.svg).not.toContain('Carol');
      expect(svgResult.svg).not.toContain('1988');
      expect(svgResult.svg).not.toContain('data:image/');
      expect(svgResult.svg).toContain('Stout Family Archive');
    }
  });

  it('supports place destinations and skips oversized (>2 MB) portraits gracefully', async () => {
    const { siteConfig, ports, server, inviteToken } = await setupFixture();
    const placeUrl = `${ORIGIN}/invite/${inviteToken}?next=${encodeURIComponent('/place/bedford-ma')}`;

    const crawlerRes = await server.fetch(
      new Request(placeUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Twitterbot/1.0' },
      })
    );
    expect(crawlerRes.status).toBe(200);
    const html = await crawlerRes.text();
    expect(extractMetaContent(html, 'property', 'og:title')).toBe(
      'Bedford, Massachusetts | Stout Family Archive'
    );
    expect(extractMetaContent(html, 'property', 'og:type')).toBe('article');

    const ogImageUrl = extractMetaContent(html, 'property', 'og:image');
    const imgRes = await server.fetch(new Request(ogImageUrl as string, { method: 'GET' }));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');

    // Replace Arthur's portrait with a >2 MB payload and verify SVG omits vignetteDataUri gracefully
    const oversized = new Uint8Array(2 * 1024 * 1024 + 64);
    await ports.mediaStore.put({
      key: 'media/arthur-portrait.png',
      body: bytesToStream(oversized),
      contentType: 'image/png',
      sha256: await sha256Hex(oversized),
    });

    const previewService = new InvitePreviewService({
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
    });
    const cap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex(inviteToken),
      target: `person:${DECEASED_ARTHUR.id}`,
    });
    const svgResult = await previewService.renderCapabilityCardSvg(cap);
    expect(svgResult.status).toBe('ok');
    if (svgResult.status === 'ok') {
      expect(svgResult.svg).toContain('Arthur Stout');
      expect(svgResult.svg).not.toContain('data:image/');
    }
  });

  it('immediately rejects both HTML details and previously minted capability URLs after AdminService.revokeInvite', async () => {
    const { ports, server, inviteToken, shareUrl } = await setupFixture();

    // Mint capability URL while invite is active
    const activeRes = await server.fetch(
      new Request(shareUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Discordbot/2.0' },
      })
    );
    const activeHtml = await activeRes.text();
    const mintedCapUrl = extractMetaContent(activeHtml, 'property', 'og:image');
    expect(mintedCapUrl).toContain('/api/og/invite-card.png?cap=');

    // Revoke the invite via AdminService.revokeInvite
    const adminService = new AdminService({
      repository: ports.repository,
      clock: ports.clock,
    });
    await adminService.revokeInvite({ token: inviteToken });

    // HTML crawler response now returns generic non-revealing archive stub with /og-default.png
    const revokedHtmlRes = await server.fetch(
      new Request(shareUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Discordbot/2.0' },
      })
    );
    expect(revokedHtmlRes.status).toBe(200);
    const revokedHtml = await revokedHtmlRes.text();
    expect(revokedHtml).not.toContain('Arthur Stout');
    expect(revokedHtml).not.toContain('1878');
    expect(extractMetaContent(revokedHtml, 'property', 'og:image')).toBe(`${ORIGIN}/og-default.png`);

    // Previously minted signed image URL is immediately rejected with 403 and no private details
    const revokedImgRes = await server.fetch(new Request(mintedCapUrl as string, { method: 'GET' }));
    expect(revokedImgRes.status).toBe(403);
    expect(revokedImgRes.headers.get('cache-control')).toBe('private, no-store');
    expect(revokedImgRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(revokedImgRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const revokedBody = await revokedImgRes.text();
    expect(revokedBody).not.toContain('Arthur Stout');

    // Missing or tampered cap tokens are also rejected
    const missingCapRes = await server.fetch(
      new Request(`${ORIGIN}/api/og/invite-card.png`, { method: 'GET' })
    );
    expect(missingCapRes.status).toBe(403);
    const tamperedCapRes = await server.fetch(
      new Request(`${ORIGIN}/api/og/invite-card.png?cap=tampered.token`, { method: 'GET' })
    );
    expect(tamperedCapRes.status).toBe(403);
  });

  it('falls back to /og-default.png when rasterization fails or rasterizer is unconfigured', async () => {
    const failing = await setupFixture({ failingRasterizer: true, withAssetHandler: true });
    const crawlerRes = await failing.server.fetch(
      new Request(failing.shareUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Applebot/0.1' },
      })
    );
    const capUrl = extractMetaContent(await crawlerRes.text(), 'property', 'og:image');
    const imgRes = await failing.server.fetch(new Request(capUrl as string, { method: 'GET' }));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(imgRes.headers.get('cache-control')).toBe('private, no-store');

    const noRasterizer = await setupFixture({ withRasterizer: false, withAssetHandler: false });
    const crawlerRes2 = await noRasterizer.server.fetch(
      new Request(noRasterizer.shareUrl, {
        method: 'GET',
        headers: { 'user-agent': 'Applebot/0.1' },
      })
    );
    const capUrl2 = extractMetaContent(await crawlerRes2.text(), 'property', 'og:image');
    const redirectRes = await noRasterizer.server.fetch(new Request(capUrl2 as string, { method: 'GET' }));
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('location')).toBe('/og-default.png');
  });

  it('covers edge cases in target parsing, portrait validation, invite labels, HEAD requests, timeouts, and asset fallback', async () => {
    // Verify extractMetaContent decodes HTML entities in a single pass without double-unescaping
    expect(
      extractMetaContent(
        '<meta property="og:title" content="&amp;quot;Stout&amp;quot; &amp;#39;Archive&amp;#39;" />',
        'property',
        'og:title'
      )
    ).toBe('&quot;Stout&quot; &#39;Archive&#39;');
    expect(extractMetaContent('<meta property="og:title" content="" />', 'property', 'og:title')).toBe('');

    // Target parsing edge cases including malformed percent-encoding and non-entity routes
    expect(parseInvitePreviewTarget('/person/%E0%A4%A')).toEqual({ kind: 'person', slug: '%E0%A4%A' });
    expect(parseInvitePreviewTarget('/place/bedford-ma?tab=map#top')).toEqual({
      kind: 'place',
      slug: 'bedford-ma',
    });
    expect(parseInvitePreviewTarget('/timeline')).toEqual({ kind: 'site' });

    const { ports, siteConfig, server, inviteToken } = await setupFixture({
      withRasterizer: true,
      withAssetHandler: false,
    });

    // Invite with empty label and invite whose label already contains "Private Invite"
    await ports.repository.createInvite({
      token: 'inv_empty_label',
      label: '   ',
      created_by: 'steward@example.org',
      created_at: '2026-01-01T00:00:00Z',
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    await ports.repository.createInvite({
      token: 'inv_labeled_private',
      label: 'Family Private Invite',
      created_by: 'steward@example.org',
      created_at: '2026-01-01T00:00:00Z',
      expires_at: null,
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });

    // Place without summary and with unsafe external photo_url
    const barePlace: Place = {
      id: 'plc_bare',
      slug: 'bare-place',
      name: 'Bare',
      full_name: 'Bare Township',
      place_type: 'town',
      parent_id: null,
      lat: 42.5,
      lng: -71.3,
      summary: '',
      photo_url: 'https://external.example.com/photo.png',
    };

    // Person with non-image MIME, missing media, and traversal URL
    const mimePerson: RawPerson = {
      ...DECEASED_ARTHUR,
      id: 'per_mime_test',
      slug: 'mime-test',
      portrait_url: '/media/not-an-image.pdf',
    };
    const traversalPerson: RawPerson = {
      ...DECEASED_ARTHUR,
      id: 'per_traversal_test',
      slug: 'traversal-test',
      portrait_url: '/media/../secret.png',
    };
    const missingMediaPerson: RawPerson = {
      ...DECEASED_ARTHUR,
      id: 'per_missing_media',
      slug: 'missing-media',
      portrait_url: '/media/does-not-exist.png',
    };

    const seedEdge = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@stout.family', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-01T11:30:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'place',
          entity_id: barePlace.id,
          slug: barePlace.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(barePlace),
          has_primary_source: false,
          summary: 'Seed bare place',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: mimePerson.id,
          slug: mimePerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(mimePerson),
          has_primary_source: true,
          summary: 'Seed non-image MIME person',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: traversalPerson.id,
          slug: traversalPerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(traversalPerson),
          has_primary_source: true,
          summary: 'Seed traversal portrait person',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: missingMediaPerson.id,
          slug: missingMediaPerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(missingMediaPerson),
          has_primary_source: true,
          summary: 'Seed missing media person',
        },
      ],
    });
    expect(seedEdge.kind).toBe('committed');
    await ports.mediaStore.put({
      key: 'media/not-an-image.pdf',
      body: bytesToStream(TINY_PNG_BYTES),
      contentType: 'application/pdf',
      sha256: await sha256Hex(TINY_PNG_BYTES),
    });

    const previewService = new InvitePreviewService({
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
      rasterizeTimeoutMs: 20,
      ogImageRasterizer: {
        adapterKind: 'empty-png',
        async rasterizeSvgToPng() {
          return new Uint8Array(0);
        },
      },
    });

    // Missing entity falls back to generic site metadata
    const missingMeta = await previewService.resolveDestinationMetadata('/person/nonexistent-slug');
    expect(missingMeta.targetKey).toBe('site');
    const barePlaceMeta = await previewService.resolveDestinationMetadata('/place/bare-place');
    expect(barePlaceMeta.description).toContain('Bare Township in Stout Family Archive.');

    // Unknown invite hash returns invalid
    const unknownCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex('inv_unknown_token'),
      target: 'site',
    });
    expect(await previewService.renderCapabilityCardSvg(unknownCap)).toEqual({ status: 'invalid' });

    // Empty label & bare place SVG rendering
    const barePlaceCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex('inv_empty_label'),
      target: `place:${barePlace.id}`,
    });
    const barePlaceSvg = await previewService.renderCapabilityCardSvg(barePlaceCap);
    expect(barePlaceSvg.status).toBe('ok');
    if (barePlaceSvg.status === 'ok') {
      expect(barePlaceSvg.svg).toContain('Town · Historical Place');
      expect(barePlaceSvg.svg).toContain('PRIVATE INVITE');
    }

    // Pre-labeled invite + non-image MIME, traversal, and missing media all omit portrait cleanly
    for (const pid of [mimePerson.id, traversalPerson.id, missingMediaPerson.id]) {
      const cap = await signInviteOgCapabilityToken({
        secret: SESSION_SECRET,
        clock: ports.clock,
        ttlSeconds: 300,
        invite_hash: await sha256Hex('inv_labeled_private'),
        target: `person:${pid}`,
      });
      const res = await previewService.renderCapabilityCardSvg(cap);
      expect(res.status).toBe('ok');
      if (res.status === 'ok') {
        expect(res.svg).not.toContain('data:image/');
      }
    }

    // Empty PNG bytes from rasterizer triggers fallback_default
    const emptyPngResult = await previewService.renderCapabilityCardPng(barePlaceCap);
    expect(emptyPngResult).toEqual({ status: 'fallback_default' });

    // Rasterizer timeout triggers fallback_default
    const slowService = new InvitePreviewService({
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
      rasterizeTimeoutMs: 10,
      ogImageRasterizer: {
        adapterKind: 'slow',
        async rasterizeSvgToPng() {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return TINY_PNG_BYTES;
        },
      },
    });
    expect(await slowService.renderCapabilityCardPng(barePlaceCap)).toEqual({ status: 'fallback_default' });

    // HEAD requests on /api/og/invite-card.png (missing cap, invalid cap, valid cap) and POST rejection
    const headMissing = await server.fetch(
      new Request(`${ORIGIN}/api/og/invite-card.png`, { method: 'HEAD' })
    );
    expect(headMissing.status).toBe(403);
    expect(await headMissing.text()).toBe('');

    const headInvalid = await server.fetch(
      new Request(`${ORIGIN}/api/og/invite-card.png?cap=bad.token`, { method: 'HEAD' })
    );
    expect(headInvalid.status).toBe(403);

    const validCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex(inviteToken),
      target: `person:${DECEASED_ARTHUR.id}`,
    });
    const headValid = await server.fetch(
      new Request(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`, { method: 'HEAD' })
    );
    expect(headValid.status).toBe(200);
    expect(headValid.headers.get('content-type')).toBe('image/png');
    expect(await headValid.text()).toBe('');

    const postRes = await server.fetch(new Request(`${ORIGIN}/api/og/invite-card.png`, { method: 'POST' }));
    expect(postRes.status).not.toBe(200);
  });

  it('covers remaining InvitePreviewService, InviteOgRoutes, and SharpOgRasterizer branches', async () => {
    const { ports, siteConfig, inviteToken } = await setupFixture({
      withRasterizer: true,
      withAssetHandler: false,
    });

    // 1. SharpOgRasterizer default dimensions when options are omitted
    const sharpRasterizer = createSharpOgImageRasterizer();
    const defaultPng = await sharpRasterizer.rasterizeSvgToPng(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="#fff"/></svg>'
    );
    expect(readPngDimensions(defaultPng)).toEqual({ width: 1200, height: 630 });

    // 2. InviteOgRoutes fallback branches: HEAD with valid asset, non-image asset, and throwing assetHandler
    const failingService = new InvitePreviewService({
      siteConfig,
      repository: ports.repository,
      mediaStore: ports.mediaStore,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
    });
    const validCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: await sha256Hex(inviteToken),
      target: 'site',
    });

    const headAssetHandler = createInviteOgRouteHandler({
      invitePreviewService: failingService,
      assetHandler: {
        async fetch() {
          return new Response(TINY_PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        },
      },
    });
    const headAssetRes = await headAssetHandler({
      request: new Request(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`, {
        method: 'HEAD',
      }),
      url: new URL(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`),
      pathname: '/api/og/invite-card.png',
      method: 'HEAD',
      isSecure: true,
      segments: ['api', 'og', 'invite-card.png'],
      auth: { principal: { kind: 'anonymous' } } as never,
    });
    expect(headAssetRes?.status).toBe(200);
    expect(await headAssetRes?.text()).toBe('');

    const nonImageAssetHandler = createInviteOgRouteHandler({
      invitePreviewService: failingService,
      assetHandler: {
        async fetch() {
          return new Response('not-found', { status: 404, headers: { 'content-type': 'text/plain' } });
        },
      },
    });
    const nonImageRes = await nonImageAssetHandler({
      request: new Request(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`),
      url: new URL(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`),
      pathname: '/api/og/invite-card.png',
      method: 'GET',
      isSecure: true,
      segments: ['api', 'og', 'invite-card.png'],
      auth: { principal: { kind: 'anonymous' } } as never,
    });
    expect(nonImageRes?.status).toBe(302);

    const throwingAssetHandler = createInviteOgRouteHandler({
      invitePreviewService: failingService,
      assetHandler: {
        async fetch() {
          throw new Error('asset fetch failed');
        },
      },
    });
    const throwingAssetRes = await throwingAssetHandler({
      request: new Request(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`),
      url: new URL(`${ORIGIN}/api/og/invite-card.png?cap=${encodeURIComponent(validCap)}`),
      pathname: '/api/og/invite-card.png',
      method: 'GET',
      isSecure: true,
      segments: ['api', 'og', 'invite-card.png'],
      auth: { principal: { kind: 'anonymous' } } as never,
    });
    expect(throwingAssetRes?.status).toBe(302);

    // 3. InvitePreviewService edge branches: empty site title, no referenceYear, no getEntityBySlug, portrait edge cases
    const minimalSiteConfig = {
      ...siteConfig,
      site: { ...siteConfig.site, title: '' },
      privacy: { ...siteConfig.privacy, referenceYear: undefined },
    };
    const noSlugRepo = {
      getEntity: ports.repository.getEntity.bind(ports.repository),
      listInvites: ports.repository.listInvites.bind(ports.repository),
    };

    const edgePerson: RawPerson = {
      ...DECEASED_ARTHUR,
      id: 'per_edge_blank',
      slug: 'edge-blank',
      full_name: '   ',
      portrait_url: null,
      thumb_url: '/media/stream-zero.png',
    };
    const edgePlace: Place = {
      id: 'plc_edge_blank',
      slug: 'edge-place',
      name: '   ',
      full_name: '   ',
      place_type: 'town',
      parent_id: null,
      lat: 42.5,
      lng: -71.3,
      summary: '',
      photo_url: '/media/a/b/c/d/e/f/g/h/i/too-deep.png',
    };
    const nonMediaPerson: RawPerson = {
      ...DECEASED_ARTHUR,
      id: 'per_non_media',
      slug: 'non-media',
      portrait_url: '/assets/not-media.png',
      thumb_url: null,
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@stout.family', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-01T11:35:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: edgePerson.id,
          slug: edgePerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(edgePerson),
          has_primary_source: true,
          summary: 'Seed edge person',
        },
        {
          action: 'create',
          entity_type: 'place',
          entity_id: edgePlace.id,
          slug: edgePlace.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(edgePlace),
          has_primary_source: true,
          summary: 'Seed edge place',
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: nonMediaPerson.id,
          slug: nonMediaPerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(nonMediaPerson),
          has_primary_source: true,
          summary: 'Seed non-media person',
        },
      ],
    });

    // Custom mediaStore exercising: head exists + get null, sizeBytes > max, sizeBytes === 0, stream exceeding limit, and throw
    let mediaMode:
      | 'get_null'
      | 'obj_oversized'
      | 'zero_size_valid'
      | 'zero_size_empty'
      | 'stream_overflow'
      | 'throw' = 'zero_size_valid';
    const customMediaStore = {
      async head() {
        if (mediaMode === 'throw') {
          throw new Error('storage down');
        }
        return { exists: true };
      },
      async get() {
        if (mediaMode === 'get_null') {
          return null;
        }
        if (mediaMode === 'obj_oversized') {
          return {
            body: bytesToStream(TINY_PNG_BYTES),
            contentType: 'image/png',
            sizeBytes: 3 * 1024 * 1024,
          };
        }
        if (mediaMode === 'zero_size_valid') {
          return {
            body: bytesToStream(TINY_PNG_BYTES),
            contentType: 'image/png',
            sizeBytes: 0,
          };
        }
        if (mediaMode === 'zero_size_empty') {
          return {
            body: bytesToStream(new Uint8Array(0)),
            contentType: 'image/png',
            sizeBytes: 0,
          };
        }
        // stream_overflow: sizeBytes looks small, actual stream exceeds 2MB
        return {
          body: bytesToStream(new Uint8Array(2 * 1024 * 1024 + 32)),
          contentType: 'image/png',
          sizeBytes: 100,
        };
      },
    };

    const edgeService = new InvitePreviewService({
      siteConfig: minimalSiteConfig,
      repository: noSlugRepo,
      mediaStore: customMediaStore as never,
      clock: ports.clock,
      sessionSecret: SESSION_SECRET,
    });

    expect(edgeService.buildGenericFallbackHtml(ORIGIN)).toContain('Family Archive');
    const htmlWithEmptyTitle = await edgeService.buildCrawlerPreviewHtml({
      inviteToken,
      nextPath: `/place/${edgePlace.id}`,
      origin: ORIGIN,
    });
    expect(htmlWithEmptyTitle).toContain('Historical Place');

    const inviteHash = await sha256Hex(inviteToken);
    // Empty person: and place: targets fall back to generic card
    for (const target of ['person:', 'place:', `place:${edgePlace.id}`, `person:${nonMediaPerson.id}`]) {
      const cap = await signInviteOgCapabilityToken({
        secret: SESSION_SECRET,
        clock: ports.clock,
        ttlSeconds: 300,
        invite_hash: inviteHash,
        target,
      });
      const res = await edgeService.renderCapabilityCardSvg(cap);
      expect(res.status).toBe('ok');
    }

    // Exercise all customMediaStore branches via edgePerson (blank full_name + thumb_url)
    const edgePersonCap = await signInviteOgCapabilityToken({
      secret: SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 300,
      invite_hash: inviteHash,
      target: `person:${edgePerson.id}`,
    });
    for (const mode of [
      'zero_size_valid',
      'zero_size_empty',
      'get_null',
      'obj_oversized',
      'stream_overflow',
      'throw',
    ] as const) {
      mediaMode = mode;
      const res = await edgeService.renderCapabilityCardSvg(edgePersonCap);
      expect(res.status).toBe('ok');
      if (res.status === 'ok') {
        expect(res.svg).toContain('Historical Person');
        if (mode === 'zero_size_valid') {
          expect(res.svg).toContain('data:image/png;base64,');
        } else {
          expect(res.svg).not.toContain('data:image/');
        }
      }
    }
  });
});
