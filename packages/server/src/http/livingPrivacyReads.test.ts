import {
  asRevisionId,
  asSha256Hex,
  type EntityReadStore,
  type MediaStore,
  normalizeMediaReferencePath,
  type RawPerson,
  type RevisionLogStore,
  type RevisionRecord,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { FixedClock } from '../adapters/systemClock.js';
import { BundleReadService } from '../services/bundleReadService.js';
import { MediaService } from '../services/mediaService.js';
import { WikiWriteService } from '../services/wikiWriteService.js';
import {
  createSyntheticEvent,
  createSyntheticHistoricalPerson,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import { createKinloomServer } from './router.js';
import { signSessionToken } from './session.js';

const ORIGIN = 'https://archive.example.test';
const SECRET = 'kinloom-living-privacy-reads-test-secret-2026';

// Minimal valid 1x1 PNG bytes (magic header + IHDR/IDAT/IEND)
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18,
  0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

// Minimal valid 2x1 PNG bytes (magic header + IHDR/IDAT/IEND with valid CRCs)
const SECOND_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x7b, 0x40, 0xe8, 0xdd, 0x00, 0x00, 0x00,
  0x0f, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0xf8, 0xcf, 0xc0, 0xc0, 0xf0, 0x1f, 0x00, 0x06, 0x01,
  0x01, 0xff, 0x5d, 0xff, 0x4d, 0x72, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function getSetCookies(res: Response): string[] {
  const headers = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') {
    return headers.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function extractCookiePair(res: Response, namePrefix: string): string {
  const match = getSetCookies(res)
    .map((c) => c.split(';')[0]?.trim() ?? '')
    .find((pair) => pair.startsWith(`${namePrefix}=`) && pair !== `${namePrefix}=`);
  return match ?? '';
}

async function createUserCookie(
  ports: ReturnType<typeof createInMemoryServerPorts>,
  user: { email: string; display_name: string; role: 'admin' | 'editor' }
): Promise<string> {
  await ports.repository.upsertUser({
    email: user.email,
    display_name: user.display_name,
    role: user.role,
    added_by: 'seed',
    added_at: ports.clock.nowIso(),
    last_login_at: ports.clock.nowIso(),
  });
  const token = await signSessionToken({
    secret: SECRET,
    clock: ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: user.email,
      display_name: user.display_name,
      role: user.role,
    },
  });
  return `__Host-kinloom_session=${token}`;
}

async function createInviteViewerCookie(
  server: ReturnType<typeof createKinloomServer>,
  adminCookie: string
): Promise<string> {
  const invRes = await server.fetch(
    new Request(`${ORIGIN}/api/admin/invites`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
      body: JSON.stringify({ label: 'Family viewer invite' }),
    })
  );
  expect(invRes.status).toBe(201);
  const created = (await invRes.json()) as { invite_url: string };
  const redeemRes = await server.fetch(new Request(created.invite_url));
  expect(redeemRes.status).toBe(302);
  return extractCookiePair(redeemRes, '__Host-kinloom_session');
}

async function uploadMediaViaApi(params: {
  server: ReturnType<typeof createKinloomServer>;
  cookie: string;
  bytes: Uint8Array;
  metadata: Record<string, unknown>;
  summary: string;
}): Promise<{ mediaId: string; url: string; revisionId: number }> {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(params.bytes)], { type: 'image/png' }), 'portrait.png');
  form.set('metadata', JSON.stringify(params.metadata));
  form.set('change_kind', 'addition');
  form.set('title', params.summary);
  form.set('summary', `addition: ${params.summary}`);
  const res = await params.server.fetch(
    new Request(`${ORIGIN}/api/media/upload`, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: params.cookie },
      body: form,
    })
  );
  expect(res.status).toBe(201);
  const body = (await res.json()) as {
    media: { id: string };
    url: string;
    revision: { revision_id: number };
  };
  return { mediaId: body.media.id, url: body.url, revisionId: body.revision.revision_id };
}

describe('living-person privacy enforcement on revision and media reads', () => {
  for (const mode of ['private', 'public'] as const) {
    it(`blocks living PII on GET /api/revisions, GET /api/entities/media/:id, and GET /media/:key after deceased-to-living correction in ${mode} mode`, async () => {
      const siteConfig = createSyntheticSiteConfig();
      const ports = createInMemoryServerPorts(siteConfig);
      const server = createKinloomServer({ siteConfig, ports, sessionSecret: SECRET, mode });

      const adminCookie = await createUserCookie(ports, {
        email: 'steward@example.org',
        display_name: 'Archive Steward',
        role: 'admin',
      });
      const editorCookie = await createUserCookie(ports, {
        email: 'alex@example.com',
        display_name: 'Alex Garcia',
        role: 'editor',
      });
      const viewerCookie = await createInviteViewerCookie(server, adminCookie);

      // 1. Create p_corr as deceased (birth_edtf: 1990-06-15, death_edtf: 2020-01-01)
      const pCorr: RawPerson = {
        ...createSyntheticHistoricalPerson({
          id: 'p_corr',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1990-06-15',
          death_edtf: '2020-01-01',
          is_living: false,
        }),
      };
      const createCorrRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            entity_id: pCorr.id,
            data: toEntityPayload(pCorr),
            summary: 'Create p_corr initially marked deceased',
            has_primary_source: true,
          }),
        })
      );
      expect(createCorrRes.status).toBe(201);
      const createCorrBody = (await createCorrRes.json()) as { revision: { revision_id: number } };

      // Upload portrait media linked to p_corr
      const uploadedCorr = await uploadMediaViaApi({
        server,
        cookie: editorCookie,
        bytes: VALID_PNG_BYTES,
        metadata: {
          id: 'med_corr_portrait',
          kind: 'portrait',
          person_id: 'p_corr',
          caption: 'Sidney Jones private portrait',
        },
        summary: 'Upload portrait for p_corr',
      });
      const portraitUrl = uploadedCorr.url;

      // Attach portrait_url to p_corr
      const attachRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person/p_corr`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            expected_parent_revision_id: createCorrBody.revision.revision_id,
            data: toEntityPayload({ ...pCorr, portrait_url: portraitUrl }),
            summary: 'Attach portrait URL to p_corr',
            has_primary_source: true,
          }),
        })
      );
      expect(attachRes.status).toBe(200);
      const attachBody = (await attachRes.json()) as { revision: { revision_id: number } };

      // Also create a truly deceased person + portrait to confirm non-living reads stay 200
      const pDec = createSyntheticHistoricalPerson({
        id: 'p_dec',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        given_name: 'Zhang',
        surname: 'Wei',
        birth_edtf: '1888-03-12',
        death_edtf: '1964-11-02',
        is_living: false,
      });
      const createDecRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            entity_id: pDec.id,
            data: toEntityPayload(pDec),
            summary: 'Create deceased ancestor p_dec',
            has_primary_source: true,
          }),
        })
      );
      expect(createDecRes.status).toBe(201);
      const createDecBody = (await createDecRes.json()) as { revision: { revision_id: number } };

      const uploadedDec = await uploadMediaViaApi({
        server,
        cookie: editorCookie,
        bytes: SECOND_PNG_BYTES,
        metadata: {
          id: 'med_dec_portrait',
          kind: 'portrait',
          person_id: 'p_dec',
          caption: 'Zhang Wei archival portrait',
        },
        summary: 'Upload portrait for p_dec',
      });
      const attachDecRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person/p_dec`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            expected_parent_revision_id: createDecBody.revision.revision_id,
            data: toEntityPayload({ ...pDec, portrait_url: uploadedDec.url }),
            summary: 'Attach portrait URL to p_dec',
            has_primary_source: true,
          }),
        })
      );
      expect(attachDecRes.status).toBe(200);

      // Now correct p_corr to is_living: true
      const markLivingRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person/p_corr`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            expected_parent_revision_id: attachBody.revision.revision_id,
            data: toEntityPayload({
              ...pCorr,
              death_edtf: '',
              is_living: true,
              portrait_url: portraitUrl,
            }),
            summary: 'Correct p_corr status to living',
            has_primary_source: true,
          }),
        })
      );
      expect(markLivingRes.status).toBe(200);

      // 2. As invite_viewer, verify all three read paths block living-person PII
      const revRes = await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_id=p_corr`, { headers: { cookie: viewerCookie } })
      );
      expect(revRes.status).toBe(200);
      const revText = await revRes.text();
      expect(revText).not.toContain('1990-06-15');
      expect(revText).not.toContain(portraitUrl);
      const revJson = JSON.parse(revText) as { items: RevisionRecord[] };
      const createRev = revJson.items.find((r) => r.action === 'create');
      expect(createRev?.before_json).toBeNull();
      expect(createRev?.after_json?.['birth_edtf']).toBe(mode === 'public' ? '' : '1990');
      expect(createRev?.after_json?.['portrait_url']).toBeNull();
      if (mode === 'public') {
        expect(createRev?.after_json?.['full_name']).toBe('Living');
        expect(createRev?.after_json?.['given_name']).toBe('Living');
        expect(createRev?.after_json?.['surname']).toBe('');
      }

      // GET /api/entities/person/:id must also apply mode-consistent living redaction
      const personEntityRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person/p_corr`, { headers: { cookie: viewerCookie } })
      );
      expect(personEntityRes.status).toBe(200);
      const personEntityBody = (await personEntityRes.json()) as { entity: Record<string, unknown> };
      expect(personEntityBody.entity['birth_edtf']).toBe(mode === 'public' ? '' : '1990');
      expect(personEntityBody.entity['portrait_url']).toBeNull();
      if (mode === 'public') {
        expect(personEntityBody.entity['full_name']).toBe('Living');
      }

      // Media revision history for med_corr_portrait must also strip living media fields
      const mediaRevRes = await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_type=media&entity_id=${uploadedCorr.mediaId}`, {
          headers: { cookie: viewerCookie },
        })
      );
      expect(mediaRevRes.status).toBe(200);
      const mediaRevText = await mediaRevRes.text();
      expect(mediaRevText).not.toContain(portraitUrl);
      expect(mediaRevText).not.toContain('Sidney Jones private portrait');
      const mediaRevJson = JSON.parse(mediaRevText) as { items: RevisionRecord[] };
      expect(mediaRevJson.items[0]?.before_json).toBeNull();
      expect(mediaRevJson.items[0]?.after_json).toMatchObject({
        id: uploadedCorr.mediaId,
        kind: 'portrait',
        redacted: true,
      });

      // GET /api/entities/media/:id must return 404
      const mediaEntityRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/media/${uploadedCorr.mediaId}`, {
          headers: { cookie: viewerCookie },
        })
      );
      expect(mediaEntityRes.status).toBe(404);

      // GET /media/:key must return 404 without immutable caching
      const mediaBlobRes = await server.fetch(
        new Request(`${ORIGIN}${portraitUrl}`, { headers: { cookie: viewerCookie } })
      );
      expect(mediaBlobRes.status).toBe(404);
      expect(mediaBlobRes.headers.get('cache-control')).not.toContain('immutable');
      expect(mediaBlobRes.headers.get('cache-control')).toContain('no-store');

      if (mode === 'public') {
        const publicAnonBlobRes = await server.fetch(new Request(`${ORIGIN}${portraitUrl}`));
        expect(publicAnonBlobRes.status).toBe(404);
      }

      // 3. Deceased-only revisions, media entity, and media blob continue returning 200 unchanged
      const decRevRes = await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_id=p_dec`, { headers: { cookie: viewerCookie } })
      );
      expect(decRevRes.status).toBe(200);
      const decRevText = await decRevRes.text();
      expect(decRevText).toContain('1888-03-12');
      expect(decRevText).toContain(uploadedDec.url);

      const decMediaEntityRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/media/${uploadedDec.mediaId}`, {
          headers: { cookie: viewerCookie },
        })
      );
      expect(decMediaEntityRes.status).toBe(200);
      const decMediaBody = (await decMediaEntityRes.json()) as { entity: { file: string; caption: string } };
      expect(decMediaBody.entity.file).toBe(uploadedDec.url);
      expect(decMediaBody.entity.caption).toBe('Zhang Wei archival portrait');

      const decMediaBlobRes = await server.fetch(
        new Request(`${ORIGIN}${uploadedDec.url}`, { headers: { cookie: viewerCookie } })
      );
      expect(decMediaBlobRes.status).toBe(200);
      expect(decMediaBlobRes.headers.get('cache-control')).toContain('immutable');
      expect(new Uint8Array(await decMediaBlobRes.arrayBuffer())).toEqual(SECOND_PNG_BYTES);
    });
  }

  it('blocks deduplicated blobs, soft-deleted media, historical person.portrait_url, and event-linked living media', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({ siteConfig, ports, sessionSecret: SECRET, mode: 'private' });

    const adminCookie = await createUserCookie(ports, {
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'admin',
    });
    const editorCookie = await createUserCookie(ports, {
      email: 'alex@example.com',
      display_name: 'Alex Garcia',
      role: 'editor',
    });
    const viewerCookie = await createInviteViewerCookie(server, adminCookie);

    const pDec = createSyntheticHistoricalPerson({
      id: 'p_dedupe_dec',
      slug: 'arthur-jones',
      full_name: 'Arthur Jones',
      birth_edtf: '1880-01-01',
      death_edtf: '1950-01-01',
      is_living: false,
    });
    const pCorr = createSyntheticHistoricalPerson({
      id: 'p_dedupe_corr',
      slug: 'robin-jones',
      full_name: 'Robin Jones',
      birth_edtf: '1992-04-10',
      death_edtf: '2021-01-01',
      is_living: false,
    });

    for (const person of [pDec, pCorr]) {
      const res = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            entity_id: person.id,
            data: toEntityPayload(person),
            summary: `Create ${person.id}`,
            has_primary_source: true,
          }),
        })
      );
      expect(res.status).toBe(201);
    }

    // Deduplicated blob shared between p_dedupe_dec and p_dedupe_corr
    const decUpload = await uploadMediaViaApi({
      server,
      cookie: editorCookie,
      bytes: VALID_PNG_BYTES,
      metadata: {
        id: 'med_dedupe_dec',
        kind: 'portrait',
        person_id: pDec.id,
        caption: 'Shared photo deceased link',
      },
      summary: 'Upload shared photo for deceased',
    });
    const corrUpload = await uploadMediaViaApi({
      server,
      cookie: editorCookie,
      bytes: VALID_PNG_BYTES,
      metadata: {
        id: 'med_dedupe_corr',
        kind: 'portrait',
        person_id: pCorr.id,
        caption: 'Shared photo corrected link',
      },
      summary: 'Upload deduplicated photo for p_dedupe_corr',
    });
    expect(corrUpload.url).toBe(decUpload.url);

    // Event-linked media where p_dedupe_corr is an event participant
    const evt = createSyntheticEvent({
      id: 'evt_corr_gathering',
      title: 'Family Reunion',
      edtf_date: '2015-08-14',
      place_id: 'plc_hometown',
      summary: 'Reunion at 123 Oak Street',
      participants: [{ person_id: pCorr.id, role: 'principal' }],
    });
    const createEvtRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/event`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
        body: JSON.stringify({
          entity_id: evt.id,
          data: toEntityPayload(evt),
          summary: 'Create gathering event',
          has_primary_source: true,
        }),
      })
    );
    expect(createEvtRes.status).toBe(201);

    const eventMediaUpload = await uploadMediaViaApi({
      server,
      cookie: editorCookie,
      bytes: SECOND_PNG_BYTES,
      metadata: {
        id: 'med_evt_corr',
        kind: 'portrait',
        event_id: evt.id,
        caption: 'Reunion group photo',
      },
      summary: 'Upload event media',
    });

    // Soft-delete med_dedupe_corr before marking p_dedupe_corr living
    const delMediaRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/media/${corrUpload.mediaId}`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
        body: JSON.stringify({
          expected_parent_revision_id: corrUpload.revisionId,
          summary: 'Soft-delete corrected media before living update',
        }),
      })
    );
    expect(delMediaRes.status).toBe(200);

    // Also attach a direct historical portrait_url (without a media entity) to p_dedupe_corr
    const directBlobKey = 'media/direct-historical-portrait.png';
    await ports.mediaStore.put({
      key: directBlobKey,
      body: new Uint8Array(VALID_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('a'.repeat(64)),
    });
    const pCorrCurrent = (await (
      await server.fetch(
        new Request(`${ORIGIN}/api/entities/person/${pCorr.id}`, { headers: { cookie: editorCookie } })
      )
    ).json()) as { current_revision_id: number };

    const attachDirectRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${pCorr.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
        body: JSON.stringify({
          expected_parent_revision_id: pCorrCurrent.current_revision_id,
          data: toEntityPayload({ ...pCorr, portrait_url: `/${directBlobKey}` }),
          summary: 'Attach direct historical portrait',
          has_primary_source: true,
        }),
      })
    );
    expect(attachDirectRes.status).toBe(200);
    const attachDirectBody = (await attachDirectRes.json()) as { revision: { revision_id: number } };

    // Mark p_dedupe_corr living
    const markLivingRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${pCorr.id}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
        body: JSON.stringify({
          expected_parent_revision_id: attachDirectBody.revision.revision_id,
          data: toEntityPayload({ ...pCorr, death_edtf: '', is_living: true }),
          summary: 'Mark p_dedupe_corr living',
          has_primary_source: true,
        }),
      })
    );
    expect(markLivingRes.status).toBe(200);

    // 1. Deduplicated + soft-deleted media blob must be blocked (404)
    const dedupeBlobRes = await server.fetch(
      new Request(`${ORIGIN}${decUpload.url}`, { headers: { cookie: viewerCookie } })
    );
    expect(dedupeBlobRes.status).toBe(404);

    // 2. Historical person.portrait_url blob (even with no media entity and stripped active portrait_url) must be blocked (404)
    const directBlobRes = await server.fetch(
      new Request(`${ORIGIN}/${directBlobKey}`, { headers: { cookie: viewerCookie } })
    );
    expect(directBlobRes.status).toBe(404);

    // 3. Event-linked media entity, blob, and revisions must all enforce living privacy
    const evtMediaEntityRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/media/${eventMediaUpload.mediaId}`, {
        headers: { cookie: viewerCookie },
      })
    );
    expect(evtMediaEntityRes.status).toBe(404);

    const evtMediaBlobRes = await server.fetch(
      new Request(`${ORIGIN}${eventMediaUpload.url}`, { headers: { cookie: viewerCookie } })
    );
    expect(evtMediaBlobRes.status).toBe(404);

    const evtRevText = await (
      await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_id=${evt.id}`, { headers: { cookie: viewerCookie } })
      )
    ).text();
    expect(evtRevText).not.toContain('2015-08-14');
    expect(evtRevText).not.toContain('123 Oak Street');
    expect(evtRevText).not.toContain('plc_hometown');

    const evtMediaRevText = await (
      await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_id=${eventMediaUpload.mediaId}`, {
          headers: { cookie: viewerCookie },
        })
      )
    ).text();
    expect(evtMediaRevText).not.toContain(eventMediaUpload.url);
    expect(evtMediaRevText).not.toContain('Reunion group photo');
  });

  it('fails closed on malformed legacy revision payloads and supports MediaService fallback stores', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    const ports = createInMemoryServerPorts(siteConfig);

    const malformedRevisions: RevisionRecord[] = [
      {
        revision_id: 1,
        batch_id: null,
        entity_type: 'person',
        entity_id: 'p_malformed',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy malformed person revision',
        has_primary_source: true,
        before_json: null,
        after_json: {
          broken_schema: true,
          birth_edtf: '1991-09-20',
          portrait_url: '/media/legacy-secret.png',
          thumb_url: '/media/legacy-secret-thumb.png',
          pronunciation: { ipa: 'test' },
        },
        created_at: clock.nowIso(),
      },
      {
        revision_id: 2,
        batch_id: null,
        entity_type: 'event',
        entity_id: 'evt_malformed',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy malformed event revision',
        has_primary_source: true,
        before_json: null,
        after_json: {
          broken_schema: true,
          edtf_date: '2019-07-04',
          place_id: 'plc_secret',
          summary: 'Private address details',
          photo_url: '/media/event-secret.png',
          photo_placeholder_caption: 'Secret caption',
          sources: [{ source_id: 'src_1', scan_url: '/sources/secret.pdf' }],
        },
        created_at: clock.nowIso(),
      },
      {
        revision_id: 3,
        batch_id: null,
        entity_type: 'media',
        entity_id: 'med_malformed',
        parent_revision_id: null,
        action: 'delete',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy malformed media delete revision',
        has_primary_source: true,
        before_json: {
          id: 'med_malformed',
          kind: 'portrait',
          person_ids: 'not-an-array',
          file: '/media/malformed-portrait.png',
          caption: 'Sensitive caption',
        },
        after_json: null,
        created_at: clock.nowIso(),
      },
    ];

    const customRepo: EntityReadStore & RevisionLogStore = {
      getHeadRevisionId: async () => asRevisionId(3),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p_malformed']),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(3),
        entities: [],
        kinship: [],
      }),
      listRevisions: async () => ({ items: malformedRevisions, next_cursor: null }),
      getRevisionById: async () => null,
      getRevisionsByBatch: async () => [],
      upsertStewardReview: async () => {
        throw new Error('not used');
      },
      deleteStewardReview: async () => false,
    };

    const reader = new BundleReadService({
      repository: customRepo,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
    });
    const listed = await reader.listRevisions({ limit: 10 });
    const serialized = JSON.stringify(listed.items);

    expect(serialized).not.toContain('1991-09-20');
    expect(serialized).not.toContain('/media/legacy-secret.png');
    expect(serialized).not.toContain('/media/legacy-secret-thumb.png');
    expect(serialized).not.toContain('2019-07-04');
    expect(serialized).not.toContain('plc_secret');
    expect(serialized).not.toContain('Private address details');
    expect(serialized).not.toContain('/media/event-secret.png');
    expect(serialized).not.toContain('/media/malformed-portrait.png');
    expect(serialized).not.toContain('Sensitive caption');
    expect(listed.items[0]?.before_json).toBeNull();
    expect(listed.items[2]?.after_json).toBeNull();
    expect(listed.items[2]?.before_json).toEqual({
      id: 'med_malformed',
      kind: 'portrait',
      redacted: true,
    });

    // MediaService fallback when EntityReadStore omits isMediaUrlLinkedToLivingPerson
    const livingMediaUrl = '/media/fallback-living.png';
    const livingEventMediaUrl = '/media/fallback-event-living.png';
    const safeMediaUrl = '/media/fallback-safe.png';
    const fallbackRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p_liv']),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          {
            entity_type: 'person',
            entity_id: 'p_liv',
            slug: 'living-person',
            data: { id: 'p_liv', portrait_url: livingMediaUrl },
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
          {
            entity_type: 'event',
            entity_id: 'evt_fallback_liv',
            slug: null,
            data: toEntityPayload(
              createSyntheticEvent({
                id: 'evt_fallback_liv',
                title: 'Fallback Event',
                participants: [{ person_id: 'p_liv', role: 'principal' }],
              })
            ),
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
          {
            entity_type: 'media',
            entity_id: 'med_fallback_evt',
            slug: null,
            data: {
              id: 'med_fallback_evt',
              kind: 'portrait',
              event_id: 'evt_fallback_liv',
              file: livingEventMediaUrl,
              caption: 'Event linked fallback media',
            },
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
          {
            entity_type: 'media',
            entity_id: 'med_fallback_safe',
            slug: null,
            data: {
              id: 'med_fallback_safe',
              kind: 'portrait',
              person_id: 'p_dec_only',
              file: safeMediaUrl,
              caption: 'Safe deceased media',
            },
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
        ],
        kinship: [],
      }),
    };
    const mediaStore: MediaStore = ports.mediaStore;
    await mediaStore.put({
      key: 'media/fallback-living.png',
      body: new Uint8Array(VALID_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('b'.repeat(64)),
    });
    await mediaStore.put({
      key: 'media/fallback-event-living.png',
      body: new Uint8Array(VALID_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('d'.repeat(64)),
    });
    await mediaStore.put({
      key: 'media/fallback-safe.png',
      body: new Uint8Array(SECOND_PNG_BYTES).buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('c'.repeat(64)),
    });

    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
    });
    const mediaService = new MediaService({
      repository: fallbackRepo,
      mediaStore,
      wikiWriteService,
      siteConfig,
    });

    await expect(
      mediaService.getMedia({ key: 'fallback-living.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    await expect(
      mediaService.getMedia({ key: 'fallback-event-living.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const safeRes = await mediaService.getMedia({ key: 'fallback-safe.png', rangeHeader: null });
    expect(safeRes.status).toBe(200);
    expect(safeRes.object.key).toBe(`media/${safeMediaUrl.slice('/media/'.length)}`);
  });

  it('normalizes relative media keys (media/<key>, bare <key>) and covers /sources/<key> blobs', async () => {
    expect(normalizeMediaReferencePath('/media/abc.png')).toBe('/media/abc.png');
    expect(normalizeMediaReferencePath('media/abc.png')).toBe('/media/abc.png');
    expect(normalizeMediaReferencePath('./media/abc.png?thumb=1')).toBe('/media/abc.png');
    expect(normalizeMediaReferencePath('abc.png')).toBe('/media/abc.png');
    expect(normalizeMediaReferencePath('/sources/scan.pdf')).toBe('/sources/scan.pdf');
    expect(normalizeMediaReferencePath('sources/scan.pdf')).toBe('/sources/scan.pdf');
    expect(normalizeMediaReferencePath('https://example.com/a.png')).toBeNull();
    expect(normalizeMediaReferencePath('   ')).toBeNull();
    expect(normalizeMediaReferencePath(null)).toBeNull();

    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({ siteConfig, ports, sessionSecret: SECRET, mode: 'private' });

    const adminCookie = await createUserCookie(ports, {
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'admin',
    });
    const viewerCookie = await createInviteViewerCookie(server, adminCookie);

    const pLiv = createSyntheticHistoricalPerson({
      id: 'p_rel_liv',
      slug: 'sidney-rel',
      full_name: 'Sidney Jones',
      birth_edtf: '1995-04-01',
      death_edtf: '',
      is_living: true,
      portrait_url: 'media/rel-portrait.png',
    });
    const pDec = createSyntheticHistoricalPerson({
      id: 'p_rel_dec',
      slug: 'zhang-rel',
      full_name: 'Zhang Wei',
      birth_edtf: '1880-01-01',
      death_edtf: '1950-01-01',
      is_living: false,
    });

    const commit = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Archive Steward', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: pLiv.id,
          slug: pLiv.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person with relative portrait_url',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(pLiv),
        },
        {
          entity_type: 'person',
          entity_id: pDec.id,
          slug: pDec.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(pDec),
        },
        {
          entity_type: 'media',
          entity_id: 'med_rel_bare',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living media with bare key',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_rel_bare',
            kind: 'portrait',
            person_id: pLiv.id,
            file: 'bare-living.png',
            caption: 'Bare key living photo',
          },
        },
        {
          entity_type: 'media',
          entity_id: 'med_rel_source',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living media referencing sources/ prefix',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_rel_source',
            kind: 'document_scan',
            person_id: pLiv.id,
            file: 'sources/living-scan.png',
            caption: 'Living source scan',
          },
        },
        {
          entity_type: 'media',
          entity_id: 'med_dec_source',
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased media referencing /sources/ prefix',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_dec_source',
            kind: 'document_scan',
            person_id: pDec.id,
            file: '/sources/deceased-scan.png',
            caption: 'Deceased source scan',
          },
        },
      ],
    });
    expect(commit.kind).toBe('committed');

    for (const [key, bytes, shaChar] of [
      ['media/rel-portrait.png', VALID_PNG_BYTES, '1'],
      ['media/bare-living.png', VALID_PNG_BYTES, '2'],
      ['sources/living-scan.png', VALID_PNG_BYTES, '3'],
      ['sources/deceased-scan.png', SECOND_PNG_BYTES, '4'],
    ] as const) {
      await ports.mediaStore.put({
        key,
        body: new Uint8Array(bytes).buffer,
        contentType: 'image/png',
        sha256: asSha256Hex(shaChar.repeat(64)),
      });
    }

    const relPortraitRes = await server.fetch(
      new Request(`${ORIGIN}/media/rel-portrait.png`, { headers: { cookie: viewerCookie } })
    );
    expect(relPortraitRes.status).toBe(404);

    const bareLivingRes = await server.fetch(
      new Request(`${ORIGIN}/media/bare-living.png`, { headers: { cookie: viewerCookie } })
    );
    expect(bareLivingRes.status).toBe(404);

    const livingSourceRes = await server.fetch(
      new Request(`${ORIGIN}/sources/living-scan.png`, { headers: { cookie: viewerCookie } })
    );
    expect(livingSourceRes.status).toBe(404);

    const decSourceRes = await server.fetch(
      new Request(`${ORIGIN}/sources/deceased-scan.png`, { headers: { cookie: viewerCookie } })
    );
    expect(decSourceRes.status).toBe(200);
  });

  for (const mode of ['public', 'private'] as const) {
    it(`blocks active, soft-deleted, and revision-only event photo_url and sources[].scan_url involving living participants in ${mode} mode`, async () => {
      const baseConfig = createSyntheticSiteConfig();
      const siteConfig = {
        ...baseConfig,
        privacy: {
          ...baseConfig.privacy,
          stripLivingPortraits: true,
        },
      };
      const ports = createInMemoryServerPorts(siteConfig);
      const server = createKinloomServer({ siteConfig, ports, sessionSecret: SECRET, mode });

      const adminCookie = await createUserCookie(ports, {
        email: 'steward@example.org',
        display_name: 'Archive Steward',
        role: 'admin',
      });
      const viewerCookie = await createInviteViewerCookie(server, adminCookie);
      const readHeaders = mode === 'private' ? { cookie: viewerCookie } : {};

      const wikiWrite = new WikiWriteService({
        repository: ports.repository,
        bundleCache: ports.bundleCache,
        clock: ports.clock,
        siteConfig,
      });
      const author = {
        author_id: 'steward@example.org',
        author_name: 'Archive Steward',
        author_type: 'human' as const,
      };

      const personInitial = createSyntheticHistoricalPerson({
        id: 'p_living_target',
        slug: 'sidney-event-target',
        full_name: 'Sidney Jones',
        birth_edtf: '1990-06-15',
        death_edtf: '2020-01-01',
        is_living: false,
      });
      const createdPerson = await wikiWrite.createEntity({
        entityType: 'person',
        entityId: personInitial.id,
        data: toEntityPayload(personInitial),
        summary: 'Seed person initially deceased',
        hasPrimarySource: true,
        author,
      });

      const deceasedPerson = createSyntheticHistoricalPerson({
        id: 'p_dec_event_only',
        slug: 'zhang-event-only',
        full_name: 'Zhang Wei',
        birth_edtf: '1880-01-01',
        death_edtf: '1950-01-01',
        is_living: false,
      });
      await wikiWrite.createEntity({
        entityType: 'person',
        entityId: deceasedPerson.id,
        data: toEntityPayload(deceasedPerson),
        summary: 'Seed deceased person',
        hasPrimarySource: true,
        author,
      });

      // Active event with photo_url + sources[].scan_url
      await wikiWrite.createEntity({
        entityType: 'event',
        entityId: 'evt_living_reunion',
        data: toEntityPayload(
          createSyntheticEvent({
            id: 'evt_living_reunion',
            participants: [{ person_id: 'p_living_target', role: 'principal' }],
            photo_url: '/media/living-event-canary.png',
            sources: [
              { source_id: 'src_living_1', confidence: 'high', scan_url: '/sources/living-scan-canary.png' },
            ],
          })
        ),
        summary: 'Seed event with photo_url and scan_url',
        hasPrimarySource: true,
        author,
      });

      // Event that will be soft-deleted
      const deletedEvent = await wikiWrite.createEntity({
        entityType: 'event',
        entityId: 'evt_living_deleted',
        data: toEntityPayload(
          createSyntheticEvent({
            id: 'evt_living_deleted',
            participants: [{ person_id: 'p_living_target', role: 'principal' }],
            photo_url: 'media/deleted-event-canary.png',
            sources: [
              { source_id: 'src_living_2', confidence: 'high', scan_url: 'sources/deleted-scan-canary.png' },
            ],
          })
        ),
        summary: 'Seed event to soft-delete',
        hasPrimarySource: true,
        author,
      });

      // Event whose URLs are later cleared (revision-only)
      const revOnlyEventData = createSyntheticEvent({
        id: 'evt_living_rev_only',
        participants: [{ person_id: 'p_living_target', role: 'principal' }],
        photo_url: 'rev-only-event-canary.png',
        sources: [
          { source_id: 'src_living_3', confidence: 'high', scan_url: '/sources/rev-only-scan-canary.png' },
        ],
      });
      const revOnlyEvent = await wikiWrite.createEntity({
        entityType: 'event',
        entityId: 'evt_living_rev_only',
        data: toEntityPayload(revOnlyEventData),
        summary: 'Seed event with revision-only URLs',
        hasPrimarySource: true,
        author,
      });

      // Deceased-only event
      await wikiWrite.createEntity({
        entityType: 'event',
        entityId: 'evt_deceased_only',
        data: toEntityPayload(
          createSyntheticEvent({
            id: 'evt_deceased_only',
            participants: [{ person_id: deceasedPerson.id, role: 'principal' }],
            photo_url: '/media/deceased-event-canary.png',
            sources: [
              { source_id: 'src_dec_1', confidence: 'high', scan_url: '/sources/deceased-scan-canary.png' },
            ],
          })
        ),
        summary: 'Seed deceased-only event',
        hasPrimarySource: true,
        author,
      });

      // Soft-delete evt_living_deleted, clear URLs on evt_living_rev_only, then mark p_living_target living
      await wikiWrite.deleteEntity({
        entityType: 'event',
        entityId: 'evt_living_deleted',
        expectedParentRevisionId: asRevisionId(deletedEvent.revision.revision_id),
        summary: 'Soft-delete event with living media',
        author,
      });
      await wikiWrite.updateEntity({
        entityType: 'event',
        entityId: 'evt_living_rev_only',
        expectedParentRevisionId: asRevisionId(revOnlyEvent.revision.revision_id),
        data: toEntityPayload({
          ...revOnlyEventData,
          photo_url: null,
          sources: [{ source_id: 'src_living_3', confidence: 'high', scan_url: null }],
        }),
        summary: 'Clear event media URLs from active row',
        hasPrimarySource: true,
        author,
      });
      await wikiWrite.updateEntity({
        entityType: 'person',
        entityId: 'p_living_target',
        expectedParentRevisionId: asRevisionId(createdPerson.revision.revision_id),
        data: toEntityPayload({ ...personInitial, death_edtf: '', is_living: true }),
        summary: 'Correct person status to living',
        hasPrimarySource: true,
        author,
      });

      for (const [key, bytes, shaChar] of [
        ['media/living-event-canary.png', VALID_PNG_BYTES, '1'],
        ['sources/living-scan-canary.png', VALID_PNG_BYTES, '2'],
        ['media/deleted-event-canary.png', VALID_PNG_BYTES, '3'],
        ['sources/deleted-scan-canary.png', VALID_PNG_BYTES, '4'],
        ['media/rev-only-event-canary.png', VALID_PNG_BYTES, '5'],
        ['sources/rev-only-scan-canary.png', VALID_PNG_BYTES, '6'],
        ['media/deceased-event-canary.png', SECOND_PNG_BYTES, '7'],
        ['sources/deceased-scan-canary.png', SECOND_PNG_BYTES, '8'],
      ] as const) {
        await ports.mediaStore.put({
          key,
          body: new Uint8Array(bytes).buffer,
          contentType: 'image/png',
          sha256: asSha256Hex(shaChar.repeat(64)),
        });
      }

      for (const blockedPath of [
        '/media/living-event-canary.png',
        '/sources/living-scan-canary.png',
        '/media/deleted-event-canary.png',
        '/sources/deleted-scan-canary.png',
        '/media/rev-only-event-canary.png',
        '/sources/rev-only-scan-canary.png',
      ]) {
        const res = await server.fetch(new Request(`${ORIGIN}${blockedPath}`, { headers: readHeaders }));
        expect(res.status, `Expected 404 for ${blockedPath} in ${mode} mode`).toBe(404);
      }

      for (const allowedPath of ['/media/deceased-event-canary.png', '/sources/deceased-scan-canary.png']) {
        const res = await server.fetch(new Request(`${ORIGIN}${allowedPath}`, { headers: readHeaders }));
        expect(res.status, `Expected 200 for ${allowedPath} in ${mode} mode`).toBe(200);
      }
    });
  }

  it('blocks living and malformed event photo_url and sources[].scan_url in MediaService fallback store while allowing deceased-only events', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-06-01T00:00:00.000Z');
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: clock.nowIso() });

    const fallbackRepo: EntityReadStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getEntity: async () => null,
      getEntityBySlug: async () => null,
      getEntitiesBatch: async () => new Map(),
      getLivingPersonIds: async () => new Set(['p_fallback_liv']),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(1),
        entities: [
          {
            entity_type: 'event',
            entity_id: 'evt_fallback_living_urls',
            slug: null,
            data: toEntityPayload(
              createSyntheticEvent({
                id: 'evt_fallback_living_urls',
                participants: [{ person_id: 'p_fallback_liv', role: 'principal' }],
                photo_url: '/media/fallback-evt-photo.png',
                sources: [
                  { source_id: 'src_fb_1', confidence: 'high', scan_url: '/sources/fallback-evt-scan.png' },
                ],
              })
            ),
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
          {
            entity_type: 'event',
            entity_id: 'evt_fallback_malformed',
            slug: null,
            data: {
              id: '',
              photo_url: 'media/fallback-malformed-photo.png',
              sources: [{ scan_url: 'sources/fallback-malformed-scan.png' }],
            },
            current_revision_id: asRevisionId(1),
            has_primary_source: false,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
          {
            entity_type: 'event',
            entity_id: 'evt_fallback_dec_urls',
            slug: null,
            data: toEntityPayload(
              createSyntheticEvent({
                id: 'evt_fallback_dec_urls',
                participants: [{ person_id: 'p_dec_only', role: 'principal' }],
                photo_url: '/media/fallback-dec-evt-photo.png',
                sources: [
                  {
                    source_id: 'src_fb_2',
                    confidence: 'high',
                    scan_url: '/sources/fallback-dec-evt-scan.png',
                  },
                ],
              })
            ),
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: clock.nowIso(),
          },
        ],
        kinship: [],
      }),
    };

    for (const [key, bytes, shaChar] of [
      ['media/fallback-evt-photo.png', VALID_PNG_BYTES, '1'],
      ['sources/fallback-evt-scan.png', VALID_PNG_BYTES, '2'],
      ['media/fallback-malformed-photo.png', VALID_PNG_BYTES, '3'],
      ['sources/fallback-malformed-scan.png', VALID_PNG_BYTES, '4'],
      ['media/fallback-dec-evt-photo.png', SECOND_PNG_BYTES, '5'],
      ['sources/fallback-dec-evt-scan.png', SECOND_PNG_BYTES, '6'],
    ] as const) {
      await ports.mediaStore.put({
        key,
        body: new Uint8Array(bytes).buffer,
        contentType: 'image/png',
        sha256: asSha256Hex(shaChar.repeat(64)),
      });
    }

    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
    });
    const mediaService = new MediaService({
      repository: fallbackRepo,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
      mode: 'public',
    });

    await expect(
      mediaService.getMedia({ prefix: 'media', key: 'fallback-evt-photo.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      mediaService.getMedia({ prefix: 'sources', key: 'fallback-evt-scan.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      mediaService.getMedia({ prefix: 'media', key: 'fallback-malformed-photo.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      mediaService.getMedia({ prefix: 'sources', key: 'fallback-malformed-scan.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });

    const decPhoto = await mediaService.getMedia({
      prefix: 'media',
      key: 'fallback-dec-evt-photo.png',
      rangeHeader: null,
    });
    expect(decPhoto.status).toBe(200);

    const decScan = await mediaService.getMedia({
      prefix: 'sources',
      key: 'fallback-dec-evt-scan.png',
      rangeHeader: null,
    });
    expect(decScan.status).toBe(200);
  });

  it('blocks active, soft-deleted, revision-only, and malformed living-only place photos and source scans in public and stripLivingPortraits modes while serving historical, shared, and gazetteer places', async () => {
    const clock = new FixedClock('2026-06-01T12:00:00.000Z');
    const baseSiteConfig = createSyntheticSiteConfig();
    const siteConfig = {
      ...baseSiteConfig,
      privacy: {
        ...baseSiteConfig.privacy,
        stripLivingPortraits: true,
      },
    };
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: clock.nowIso() });
    const author = {
      author_id: 'steward@example.org',
      author_name: 'Steward Admin',
      author_type: 'human' as const,
    };

    const livingPerson = createSyntheticHistoricalPerson({
      id: 'p_living',
      slug: 'riley-living',
      full_name: 'Riley Jones',
      birth_edtf: '1992-04-10',
      death_edtf: '',
      is_living: true,
      portrait_url: '/media/living-portrait.png',
    });
    const livingPersonPayload = {
      ...toEntityPayload(livingPerson),
      primary_place_id: 'pl_living_home',
    };
    const deceasedPerson = createSyntheticHistoricalPerson({
      id: 'p_deceased',
      slug: 'arthur-deceased',
      full_name: 'Arthur Jones',
      birth_edtf: '1880-01-01',
      death_edtf: '1950-01-01',
      is_living: false,
    });

    const countyPlace = {
      id: 'pl_county',
      slug: 'oak-county',
      name: 'Oak County',
      full_name: 'Oak County, Oregon',
      place_type: 'county',
      parent_id: null,
      lat: 45.5,
      lng: -122.6,
      photo_url: '/media/county-ancestor.png',
    };
    const livingOnlyPlace = {
      id: 'pl_living_home',
      slug: 'living-home',
      name: 'Living Home',
      full_name: 'Living Home, Oak County, Oregon',
      place_type: 'homestead',
      parent_id: 'pl_county',
      lat: 45.52,
      lng: -122.67,
      photo_url: '/media/living-home-photo.png',
      sources: [
        { source_id: 'src_home_deed', confidence: 'high', scan_url: '/sources/living-home-deed.pdf' },
      ],
    };
    const livingSoftDeletedPlace = {
      id: 'pl_living_deleted',
      slug: 'living-deleted',
      name: 'Living Deleted Home',
      full_name: 'Living Deleted Home, Oregon',
      place_type: 'homestead',
      parent_id: null,
      lat: 45.53,
      lng: -122.68,
      photo_url: '/media/living-deleted-place.png',
      sources: [
        { source_id: 'src_del_deed', confidence: 'high', scan_url: '/sources/living-deleted-deed.pdf' },
      ],
    };
    const livingRevOnlyPlace = {
      id: 'pl_living_rev',
      slug: 'living-rev',
      name: 'Living Rev Home',
      full_name: 'Living Rev Home, Oregon',
      place_type: 'homestead',
      parent_id: null,
      lat: 45.54,
      lng: -122.69,
      photo_url: '/media/living-rev-place.png',
      sources: [{ source_id: 'src_rev_deed', confidence: 'high', scan_url: '/sources/living-rev-deed.pdf' }],
    };
    const historicalPlace = {
      id: 'pl_historical_mill',
      slug: 'historical-mill',
      name: 'Historical Mill',
      full_name: 'Historical Mill, Oak County, Oregon',
      place_type: 'homestead',
      parent_id: 'pl_county',
      lat: 45.51,
      lng: -122.66,
      photo_url: '/media/historical-mill.png',
      sources: [
        { source_id: 'src_mill_deed', confidence: 'high', scan_url: '/sources/historical-mill-deed.pdf' },
      ],
    };
    const sharedPlace = {
      id: 'pl_shared_town',
      slug: 'shared-town',
      name: 'Shared Town',
      full_name: 'Shared Town, Oregon',
      place_type: 'town',
      parent_id: null,
      lat: 45.55,
      lng: -122.65,
      photo_url: '/media/shared-town.png',
    };
    const gazetteerPlace = {
      id: 'pl_gazetteer',
      slug: 'standalone-gazetteer',
      name: 'Standalone Gazetteer',
      full_name: 'Standalone Gazetteer, Oregon',
      place_type: 'town',
      parent_id: null,
      lat: 45.56,
      lng: -122.64,
      photo_url: '/media/gazetteer-city.png',
    };
    const malformedPlace = {
      id: 'pl_malformed',
      // Missing required slug/name/lat/lng -> fails PlaceSchema validation -> must fail closed
      photo_url: '/media/malformed-place.png',
      sources: [{ scan_url: '/sources/malformed-place-scan.pdf' }],
    };

    const livingResidenceEvent = createSyntheticEvent({
      id: 'evt_living_res',
      title: 'Living residence',
      place_id: 'pl_living_home',
      participants: [{ person_id: 'p_living', role: 'principal' }],
    });
    const livingDeletedPlaceEvent = createSyntheticEvent({
      id: 'evt_living_del_place',
      title: 'Living deleted residence',
      place_id: 'pl_living_deleted',
      participants: [{ person_id: 'p_living', role: 'principal' }],
    });
    const livingRevPlaceEvent = createSyntheticEvent({
      id: 'evt_living_rev_place',
      title: 'Living rev residence',
      place_id: 'pl_living_rev',
      participants: [{ person_id: 'p_living', role: 'principal' }],
    });
    const historicalMillEvent = createSyntheticEvent({
      id: 'evt_hist_mill',
      title: 'Historical mill work',
      place_id: 'pl_historical_mill',
      participants: [{ person_id: 'p_deceased', role: 'principal' }],
    });
    const sharedLivingEvent = createSyntheticEvent({
      id: 'evt_shared_liv',
      title: 'Shared town living visit',
      place_id: 'pl_shared_town',
      participants: [{ person_id: 'p_living', role: 'principal' }],
    });
    const sharedDeceasedEvent = createSyntheticEvent({
      id: 'evt_shared_dec',
      title: 'Shared town historical event',
      place_id: 'pl_shared_town',
      participants: [{ person_id: 'p_deceased', role: 'principal' }],
    });

    const commit1 = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author,
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: livingPerson.id,
          slug: livingPerson.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: true,
          before_json: null,
          after_json: livingPersonPayload,
        },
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
        ...[
          countyPlace,
          livingOnlyPlace,
          livingSoftDeletedPlace,
          livingRevOnlyPlace,
          historicalPlace,
          sharedPlace,
          gazetteerPlace,
        ].map((pl) => ({
          entity_type: 'place' as const,
          entity_id: pl.id,
          slug: pl.slug,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: `Seed ${pl.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(pl),
        })),
        {
          entity_type: 'place',
          entity_id: malformedPlace.id,
          slug: 'malformed-place',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed malformed place payload',
          has_primary_source: true,
          before_json: null,
          after_json: malformedPlace,
        },
        ...[
          livingResidenceEvent,
          livingDeletedPlaceEvent,
          livingRevPlaceEvent,
          historicalMillEvent,
          sharedLivingEvent,
          sharedDeceasedEvent,
        ].map((ev) => ({
          entity_type: 'event' as const,
          entity_id: ev.id,
          slug: null,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: `Seed ${ev.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(ev),
        })),
      ],
    });
    expect(commit1.kind).toBe('committed');
    if (commit1.kind !== 'committed') {
      throw new Error('Expected committed');
    }
    const delPlaceRev = commit1.revisions.find((r) => r.entity_id === 'pl_living_deleted')!;
    const revOnlyPlaceRev = commit1.revisions.find((r) => r.entity_id === 'pl_living_rev')!;

    // Soft-delete pl_living_deleted and clear photo_url/sources on pl_living_rev
    const commit2 = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author,
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'place',
          entity_id: 'pl_living_deleted',
          slug: 'living-deleted',
          action: 'delete',
          expected_parent_revision_id: asRevisionId(delPlaceRev.revision_id),
          summary: 'Soft-delete living-only place',
          has_primary_source: true,
          before_json: toEntityPayload(livingSoftDeletedPlace),
          after_json: null,
        },
        {
          entity_type: 'place',
          entity_id: 'pl_living_rev',
          slug: 'living-rev',
          action: 'update',
          expected_parent_revision_id: asRevisionId(revOnlyPlaceRev.revision_id),
          summary: 'Clear living-only place media fields',
          has_primary_source: true,
          before_json: toEntityPayload(livingRevOnlyPlace),
          after_json: toEntityPayload({ ...livingRevOnlyPlace, photo_url: null, sources: [] }),
        },
      ],
    });
    expect(commit2.kind).toBe('committed');

    for (const [key, shaChar] of [
      ['media/living-portrait.png', '1'],
      ['media/living-home-photo.png', '2'],
      ['sources/living-home-deed.pdf', '3'],
      ['media/living-deleted-place.png', '4'],
      ['sources/living-deleted-deed.pdf', '5'],
      ['media/living-rev-place.png', '6'],
      ['sources/living-rev-deed.pdf', '7'],
      ['media/malformed-place.png', '8'],
      ['sources/malformed-place-scan.pdf', '9'],
      ['media/historical-mill.png', 'a'],
      ['sources/historical-mill-deed.pdf', 'b'],
      ['media/shared-town.png', 'c'],
      ['media/county-ancestor.png', 'd'],
      ['media/gazetteer-city.png', 'e'],
    ] as const) {
      await ports.mediaStore.put({
        key,
        body: new Uint8Array(VALID_PNG_BYTES).buffer,
        contentType: key.endsWith('.pdf') ? 'application/pdf' : 'image/png',
        sha256: asSha256Hex(shaChar.repeat(64)),
      });
    }

    const publicServer = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret: SECRET,
      mode: 'public',
    });

    // Living-only, soft-deleted, revision-only, and malformed place blobs must return 404 on GET and HEAD
    for (const blockedPath of [
      '/media/living-portrait.png',
      '/media/living-home-photo.png',
      '/sources/living-home-deed.pdf',
      '/media/living-deleted-place.png',
      '/sources/living-deleted-deed.pdf',
      '/media/living-rev-place.png',
      '/sources/living-rev-deed.pdf',
      '/media/malformed-place.png',
      '/sources/malformed-place-scan.pdf',
    ]) {
      const getRes = await publicServer.fetch(new Request(`${ORIGIN}${blockedPath}`));
      expect(getRes.status, `GET ${blockedPath} should be 404`).toBe(404);
      const headRes = await publicServer.fetch(new Request(`${ORIGIN}${blockedPath}`, { method: 'HEAD' }));
      expect(headRes.status, `HEAD ${blockedPath} should be 404`).toBe(404);
    }

    // Historical, shared, ancestor-retained, and standalone gazetteer place blobs must return 200
    for (const allowedPath of [
      '/media/historical-mill.png',
      '/sources/historical-mill-deed.pdf',
      '/media/shared-town.png',
      '/media/county-ancestor.png',
      '/media/gazetteer-city.png',
    ]) {
      const getRes = await publicServer.fetch(new Request(`${ORIGIN}${allowedPath}`));
      expect(getRes.status, `GET ${allowedPath} should be 200`).toBe(200);
      const headRes = await publicServer.fetch(new Request(`${ORIGIN}${allowedPath}`, { method: 'HEAD' }));
      expect(headRes.status, `HEAD ${allowedPath} should be 200`).toBe(200);
    }

    // Private mode with stripLivingPortraits: true also blocks living-only place blobs for authenticated viewer
    const privateServer = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret: SECRET,
      mode: 'private',
    });
    const adminCookie = await createUserCookie(ports, {
      email: 'steward@example.org',
      display_name: 'Steward Admin',
      role: 'admin',
    });
    const viewerCookie = await createInviteViewerCookie(privateServer, adminCookie);
    const strippedPhotoRes = await privateServer.fetch(
      new Request(`${ORIGIN}/media/living-home-photo.png`, { headers: { cookie: viewerCookie } })
    );
    expect(strippedPhotoRes.status).toBe(404);
    const strippedScanRes = await privateServer.fetch(
      new Request(`${ORIGIN}/sources/living-home-deed.pdf`, { headers: { cookie: viewerCookie } })
    );
    expect(strippedScanRes.status).toBe(404);
    const strippedHistRes = await privateServer.fetch(
      new Request(`${ORIGIN}/media/historical-mill.png`, { headers: { cookie: viewerCookie } })
    );
    expect(strippedHistRes.status).toBe(200);

    // MediaService snapshot fallback (minimal EntityReadStore without isMediaUrlLinkedToLivingPerson)
    const activeSnapshot = await ports.repository.loadActiveSnapshot();
    const fallbackRepo: EntityReadStore = {
      getHeadRevisionId: () => ports.repository.getHeadRevisionId(),
      getEntity: (t, id) => ports.repository.getEntity(t, id),
      getLivingPersonIds: () => ports.repository.getLivingPersonIds(),
      loadActiveSnapshot: async () => activeSnapshot,
    };
    const wikiWriteService = new WikiWriteService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
    });
    const fallbackMediaService = new MediaService({
      repository: fallbackRepo,
      mediaStore: ports.mediaStore,
      wikiWriteService,
      siteConfig,
      mode: 'public',
    });
    await expect(
      fallbackMediaService.getMedia({ prefix: 'media', key: 'living-home-photo.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      fallbackMediaService.getMedia({ prefix: 'sources', key: 'living-home-deed.pdf', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(
      fallbackMediaService.getMedia({ prefix: 'media', key: 'malformed-place.png', rangeHeader: null })
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const fbHist = await fallbackMediaService.getMedia({
      prefix: 'media',
      key: 'historical-mill.png',
      rangeHeader: null,
    });
    expect(fbHist.status).toBe(200);
    const fbShared = await fallbackMediaService.getMedia({
      prefix: 'media',
      key: 'shared-town.png',
      rangeHeader: null,
    });
    expect(fbShared.status).toBe(200);
  });
});
