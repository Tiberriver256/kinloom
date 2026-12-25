import {
  asSha256Hex,
  type KinloomSiteConfig,
  type MediaItem,
  parseKinloomConfig,
  type RawPerson,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  createInMemoryServerPorts,
  createKinloomServer,
  getSessionCookieName,
  signSessionToken,
} from '../../index.js';
import { createWeeklyDigestPlugin, WEEKLY_DIGEST_PLUGIN_ID } from '../weeklyDigestPlugin.js';
import {
  buildSignedDigestPreviewMediaUrl,
  DIGEST_PREVIEW_MEDIA_ROUTE_PATH,
  DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE,
  DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS,
} from './previewMediaToken.js';
import { InMemoryWeeklyDigestStore } from './store.js';

const ORIGIN = 'https://archive.example.org';
const SESSION_SECRET = 'primary-session-secret-32-bytes-minimum';
const PREVIOUS_SESSION_SECRET = 'previous-session-secret-32-bytes-minimum';
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'The Jones Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'JONES_ARCHIVE',
    },
    defaultBranchId: 'main',
    branches: [{ id: 'main', label: 'Main', surnames: ['Jones'], lineageGroups: ['ancestor'] }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
    },
  });
}

async function setupPrivateArchiveHarness(options?: {
  readonly sessionSecret?: string;
  readonly previousSessionSecret?: string;
}) {
  const siteConfig = makeSiteConfig();
  const basePorts = createInMemoryServerPorts(siteConfig, {
    initialIso: '2026-12-20T14:00:00.000Z',
  });
  const { repository, mediaStore, clock, pluginSettingsStore } = basePorts;

  await repository.upsertUser({
    email: 'steward@archive.example.org',
    display_name: 'Margaret Jones',
    role: 'admin',
    added_by: 'bootstrap',
    added_at: clock.nowIso(),
    last_login_at: null,
  });

  await pluginSettingsStore?.savePluginSettings({
    pluginId: WEEKLY_DIGEST_PLUGIN_ID,
    values: { enabled: true },
    secretMutations: [],
    updatedBy: 'steward@archive.example.org',
    updatedAt: clock.nowIso(),
  });

  const store = new InMemoryWeeklyDigestStore();
  const plugin = createWeeklyDigestPlugin({
    siteOrigin: ORIGIN,
    storeOverride: store,
  });

  const sessionSecret = options?.sessionSecret ?? SESSION_SECRET;
  const server = createKinloomServer({
    siteConfig,
    mode: 'private',
    sessionSecret,
    ...(options?.previousSessionSecret ? { previousSessionSecret: options.previousSessionSecret } : {}),
    ports: {
      ...basePorts,
      plugins: [plugin],
    },
  });

  const adminToken = await signSessionToken({
    secret: sessionSecret,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'steward@archive.example.org',
      display_name: 'Margaret Jones',
      role: 'admin',
    },
  });
  const adminHeaders = {
    cookie: `${getSessionCookieName(true)}=${adminToken}`,
    origin: ORIGIN,
    'content-type': 'application/json',
    'X-Kinloom-Changeset-Version': '1',
  };

  const arthur: RawPerson = {
    id: 'p_arthur',
    slug: 'arthur-jones',
    full_name: 'Arthur Jones',
    given_name: 'Arthur',
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1880',
    death_edtf: '1950',
    portrait_url: '/media/arthur-portrait.jpg',
    thumb_url: '/media/arthur-thumb.jpg',
  };

  const homesteadMedia: MediaItem = {
    id: 'm_homestead',
    kind: 'family_photo',
    person_id: arthur.id,
    file: '/media/homestead-1924.jpg',
    thumb_file: '/media/homestead-1924-thumb.jpg',
    caption: '1924 Homestead Photograph',
    mime_type: 'image/jpeg',
  };

  const seedRes = await server.fetch(
    new Request(`${ORIGIN}/api/batches`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        batch_id: 'batch_homestead',
        author_type: 'human',
        change_kind: 'addition',
        title: 'Added 1924 Homestead Photograph',
        summary: 'addition: Added 1924 Homestead Photograph',
        include_in_digest: true,
        has_primary_source: true,
        patches: [
          { action: 'create', entity_type: 'person', entity_id: arthur.id, data: arthur },
          { action: 'create', entity_type: 'media', entity_id: homesteadMedia.id, data: homesteadMedia },
        ],
      }),
    })
  );
  expect(seedRes.status).toBe(201);

  await mediaStore.put({
    key: 'media/homestead-1924-thumb.jpg',
    body: JPEG_BYTES.buffer.slice(0),
    contentType: 'image/jpeg',
    sha256: asSha256Hex('a'.repeat(64)),
  });
  await mediaStore.put({
    key: 'media/arthur-thumb.jpg',
    body: JPEG_BYTES.buffer.slice(0),
    contentType: 'image/jpeg',
    sha256: asSha256Hex('b'.repeat(64)),
  });
  await mediaStore.put({
    key: 'media/bad-vector.svg',
    body: SVG_BYTES.buffer.slice(0),
    contentType: 'image/svg+xml',
    sha256: asSha256Hex('c'.repeat(64)),
  });

  // Advance clock slightly so windowEnd > createdAt of batch_homestead
  clock.advanceMs(60_000);

  return {
    server,
    repository,
    mediaStore,
    clock,
    plugin,
    basePorts,
    adminHeaders,
    arthur,
    homesteadMedia,
  };
}

describe('weeklyDigestPlugin signed media-preview route', () => {
  it('renders signed preview URLs in digest HTML and serves thumbnails without session cookies on private archives', async () => {
    const h = await setupPrivateArchiveHarness();

    // Direct /media/* is blocked without authentication on a private archive
    const directRes = await h.server.fetch(new Request(`${ORIGIN}/media/homestead-1924-thumb.jpg`));
    expect(directRes.status).toBe(401);

    // Admin fetches preview digest HTML
    const previewRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, {
        headers: { cookie: h.adminHeaders.cookie },
      })
    );
    expect(previewRes.status).toBe(200);
    const payload = (await previewRes.json()) as { html: string; text: string };

    // Extract signed media-preview URL from rendered HTML
    const match = payload.html.match(
      /src="(https:\/\/archive\.example\.org\/api\/plugins\/weekly-digest\/media-preview\?token=[^"]+)"/
    );
    expect(match?.[1]).toBeTruthy();
    const signedUrl = match?.[1] as string;

    // Plain-text output omits the signed preview URL
    expect(payload.text).not.toContain('media-preview');

    // Email client fetches signed preview URL WITHOUT cookies -> 200 with safe headers
    const imgRes = await h.server.fetch(new Request(signedUrl));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/jpeg');
    expect(imgRes.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(imgRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(imgRes.headers.get('referrer-policy')).toBe('no-referrer');
    const body = new Uint8Array(await imgRes.arrayBuffer());
    expect(body).toEqual(JPEG_BYTES);

    // HEAD request also works without cookies
    const headRes = await h.server.fetch(new Request(signedUrl, { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('image/jpeg');
    expect(headRes.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(headRes.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('rejects tampered and expired tokens with HTTP 403 and supports zero-downtime secret rotation via previousSessionSecret', async () => {
    const h = await setupPrivateArchiveHarness({
      sessionSecret: PREVIOUS_SESSION_SECRET,
    });

    // Mint a signed preview URL using the old (soon-to-be previous) session secret
    const previewRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, {
        headers: { cookie: h.adminHeaders.cookie },
      })
    );
    const payload = (await previewRes.json()) as { html: string };
    const signedUrl = payload.html.match(/src="([^"]+media-preview\?token=[^"]+)"/)?.[1] as string;
    expect(signedUrl).toBeTruthy();

    // Tampered token -> 403
    const tamperedRes = await h.server.fetch(new Request(`${signedUrl}tampered`));
    expect(tamperedRes.status).toBe(403);
    expect(tamperedRes.headers.get('cache-control')).toBe('no-store');
    expect(tamperedRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Missing token -> 403
    const missingRes = await h.server.fetch(new Request(`${ORIGIN}${DIGEST_PREVIEW_MEDIA_ROUTE_PATH}`));
    expect(missingRes.status).toBe(403);

    // Rotate sessionSecret while keeping old secret as previousSessionSecret -> still 200!
    const rotated = await setupPrivateArchiveHarness({
      sessionSecret: SESSION_SECRET,
      previousSessionSecret: PREVIOUS_SESSION_SECRET,
    });
    const rotatedRes = await rotated.server.fetch(new Request(signedUrl));
    expect(rotatedRes.status).toBe(200);

    // Advance clock past 60 days -> 403 EXPIRED
    rotated.clock.advanceMs((DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS + 10) * 1000);
    const expiredRes = await rotated.server.fetch(new Request(signedUrl));
    expect(expiredRes.status).toBe(403);
  });

  it('fails closed immediately (HTTP 403) when a linked person is marked living and returns 404 when a media record is deleted', async () => {
    const h = await setupPrivateArchiveHarness();

    const previewRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, {
        headers: { cookie: h.adminHeaders.cookie },
      })
    );
    const payload = (await previewRes.json()) as { html: string };
    const signedUrl = payload.html.match(/src="([^"]+media-preview\?token=[^"]+)"/)?.[1] as string;
    expect(signedUrl).toBeTruthy();

    // Initially valid -> 200
    expect((await h.server.fetch(new Request(signedUrl))).status).toBe(200);

    const { death_edtf: _removedDeath, ...arthurBase } = h.arthur;
    // Mark Arthur living -> live isMediaBlobLinkedToLiving revokes preview immediately with HTTP 403
    const livingUpdate = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: h.adminHeaders,
        body: JSON.stringify({
          batch_id: 'batch_mark_living',
          author_type: 'human',
          change_kind: 'fix',
          title: 'Corrected living status',
          summary: 'fix: Corrected living status',
          include_in_digest: false,
          has_primary_source: true,
          patches: [
            {
              action: 'update',
              entity_type: 'person',
              entity_id: h.arthur.id,
              merge: false,
              data: {
                ...arthurBase,
                is_living: true,
                birth_edtf: '1990',
              },
            },
          ],
        }),
      })
    );
    expect(livingUpdate.status).toBe(201);

    const revokedRes = await h.server.fetch(new Request(signedUrl));
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.headers.get('cache-control')).toBe('no-store');
    expect(revokedRes.headers.get('x-content-type-options')).toBe('nosniff');

    // Restore deceased status, then delete the media record (blob remains in mediaStore) -> 404
    const restoreRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: h.adminHeaders,
        body: JSON.stringify({
          batch_id: 'batch_restore_deceased',
          author_type: 'human',
          change_kind: 'fix',
          title: 'Restored deceased status',
          summary: 'fix: Restored deceased status',
          include_in_digest: false,
          has_primary_source: true,
          patches: [
            {
              action: 'update',
              entity_type: 'person',
              entity_id: h.arthur.id,
              data: h.arthur,
            },
          ],
        }),
      })
    );
    expect(restoreRes.status).toBe(201);

    const deleteMediaRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: h.adminHeaders,
        body: JSON.stringify({
          batch_id: 'batch_delete_media',
          author_type: 'human',
          change_kind: 'fix',
          title: 'Removed photo record',
          summary: 'fix: Removed photo record',
          include_in_digest: false,
          has_primary_source: true,
          patches: [
            {
              action: 'delete',
              entity_type: 'media',
              entity_id: h.homesteadMedia.id,
            },
          ],
        }),
      })
    );
    expect(deleteMediaRes.status).toBe(201);

    const deletedRes = await h.server.fetch(new Request(signedUrl));
    expect(deletedRes.status).toBe(404);
    expect(deletedRes.headers.get('cache-control')).toBe('no-store');
  });

  it('rejects non-raster / SVG blobs even if a valid token points to an active media record', async () => {
    const h = await setupPrivateArchiveHarness();

    const addSvgRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: h.adminHeaders,
        body: JSON.stringify({
          batch_id: 'batch_svg',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Added SVG',
          summary: 'addition: Added SVG',
          include_in_digest: true,
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'media',
              entity_id: 'm_svg',
              data: {
                id: 'm_svg',
                kind: 'document_scan',
                person_id: h.arthur.id,
                file: '/media/bad-vector.svg',
                caption: 'Vector graphic',
                mime_type: 'image/svg+xml',
              },
            },
          ],
        }),
      })
    );
    expect(addSvgRes.status).toBe(201);

    const route = h.plugin.routes?.find(
      (r) => r.method === 'GET' && r.pathPrefix === DIGEST_PREVIEW_MEDIA_ROUTE_PATH
    );
    expect(route).toBeDefined();

    const secret = 'direct-test-preview-secret-32-bytes';
    const svgUrl = await buildSignedDigestPreviewMediaUrl({
      siteOrigin: ORIGIN,
      mediaPath: '/media/bad-vector.svg',
      secret,
      issuedAtUnix: Math.floor(h.clock.now().getTime() / 1000),
    });

    const res = await route?.handle({
      request: new Request(svgUrl),
      url: new URL(svgUrl),
      principal: { kind: 'anonymous' },
      siteConfig: makeSiteConfig(),
      mode: 'private',
      derivePluginSigningKey: async (purpose) =>
        purpose === DIGEST_PREVIEW_MEDIA_SIGNING_PURPOSE ? secret : '',
      ports: h.basePorts,
    });
    expect(res?.status).toBe(403);
  });
});
