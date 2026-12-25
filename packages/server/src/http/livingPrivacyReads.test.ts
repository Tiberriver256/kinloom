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

  it('enforces public-mode living-person redaction across narrative, place, source, event, media, and revisions for invite_viewer', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({ siteConfig, ports, sessionSecret: SECRET, mode: 'public' });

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

    const livingPerson: RawPerson = {
      ...createSyntheticHistoricalPerson({
        id: 'per_living_1',
        slug: 'jordan-avery',
        full_name: 'Jordan Avery',
        given_name: 'Jordan',
        surname: 'Avery',
        birth_edtf: '1994-05-12',
        death_edtf: '',
        is_living: true,
      }),
    };
    const deceasedPerson: RawPerson = {
      ...createSyntheticHistoricalPerson({
        id: 'per_dec_1',
        slug: 'zhang-wei',
        full_name: 'Zhang Wei',
        given_name: 'Zhang',
        surname: 'Wei',
        birth_edtf: '1888-03-12',
        death_edtf: '1964-11-02',
        is_living: false,
      }),
    };

    for (const [person, summary] of [
      [livingPerson, 'Create living person Jordan Avery'],
      [deceasedPerson, 'Create deceased ancestor Zhang Wei'],
    ] as const) {
      const res = await server.fetch(
        new Request(`${ORIGIN}/api/entities/person`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: editorCookie },
          body: JSON.stringify({
            entity_id: person.id,
            data: toEntityPayload(person),
            summary,
            has_primary_source: true,
          }),
        })
      );
      expect(res.status).toBe(201);
    }

    // Seed living-only narrative, mixed narrative, place, source, and events via batch so batch metadata is also tested
    const batchRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
        body: JSON.stringify({
          batch_id: 'bat_public_living_1',
          change_kind: 'addition',
          title: 'Notes contributed by Jordan Avery',
          notes: 'Oral history recorded with Jordan Avery in 2026.',
          patches: [
            {
              entity_type: 'narrative',
              entity_id: 'nar_living_1',
              action: 'create',
              summary: 'Add biography for Jordan Avery',
              has_primary_source: true,
              data: {
                id: 'nar_living_1',
                slug: 'jordan-avery-bio',
                kind: 'biography',
                subject_person_id: 'per_living_1',
                title: 'Life of Jordan Avery',
                summary: 'Biography about Jordan Avery.',
                body_md: 'Jordan Avery grew up near the harbor.',
                person_ids: ['per_living_1'],
                place_ids: [],
                event_ids: [],
                source_ids: [],
              },
            },
            {
              entity_type: 'narrative',
              entity_id: 'nar_mixed_1',
              action: 'create',
              summary: 'Add family story for Zhang Wei and Jordan Avery',
              has_primary_source: true,
              data: {
                id: 'nar_mixed_1',
                slug: 'zhang-wei-family-story',
                kind: 'family_story',
                subject_person_id: 'per_living_1',
                title: 'Zhang Wei remembered by Jordan Avery',
                summary: 'Jordan Avery recalls Zhang Wei.',
                body_md: 'Zhang Wei built the workshop that Jordan Avery later visited.',
                person_ids: ['per_living_1', 'per_dec_1'],
                place_ids: [],
                event_ids: [],
                source_ids: [],
              },
            },
            {
              entity_type: 'place',
              entity_id: 'plc_living_1',
              action: 'create',
              summary: 'Add homestead place noted by Jordan Avery',
              has_primary_source: true,
              data: {
                id: 'plc_living_1',
                slug: 'harbor-house',
                name: 'Harbor House',
                full_name: 'Harbor House, Rivertown',
                place_type: 'homestead',
                parent_id: null,
                lat: 40.7128,
                lng: -74.006,
                summary: 'Historic home photographed by Jordan Avery.',
                photo_caption: 'Porch steps visited by Jordan Avery in autumn.',
              },
            },
            {
              entity_type: 'source',
              entity_id: 'src_living_1',
              action: 'create',
              summary: 'Add private letter held by Jordan Avery',
              has_primary_source: true,
              data: {
                id: 'src_living_1',
                citation: 'Family Bible in possession of Jordan Avery',
                author: 'Jordan Avery',
                publisher: 'Jordan Avery Private Press',
                source_type: 'document',
                repository: 'Collection of Jordan Avery',
              },
            },
            {
              entity_type: 'event',
              entity_id: 'evt_living_title_1',
              action: 'create',
              summary: 'Add milestone for Jordan Avery',
              has_primary_source: true,
              data: toEntityPayload(
                createSyntheticEvent({
                  id: 'evt_living_title_1',
                  title: 'Graduation of Jordan Avery',
                  participants: [
                    { person_id: 'per_living_1', role: 'principal' },
                    { person_id: 'per_dec_1', role: 'witness' },
                  ],
                  summary: 'Celebrated with Jordan Avery.',
                })
              ),
            },
            {
              entity_type: 'event',
              entity_id: 'evt_dec_mention_1',
              action: 'create',
              summary: 'Add deceased event transcribed by Jordan Avery',
              has_primary_source: true,
              data: toEntityPayload(
                createSyntheticEvent({
                  id: 'evt_dec_mention_1',
                  title: 'Workshop opening noted by Jordan Avery',
                  participants: [{ person_id: 'per_dec_1', role: 'principal' }],
                  summary: 'Zhang Wei opened the workshop (transcribed by Jordan Avery).',
                })
              ),
            },
          ],
        }),
      })
    );
    expect(batchRes.status).toBe(201);
    const batchBody = (await batchRes.json()) as {
      revisions: Array<{ revision_id: number; entity_type: string; entity_id: string }>;
    };

    // Upload a deceased-linked media item whose caption/provenance mention Jordan Avery
    const uploadedDecMedia = await uploadMediaViaApi({
      server,
      cookie: editorCookie,
      bytes: SECOND_PNG_BYTES,
      metadata: {
        id: 'med_dec_mention_1',
        kind: 'portrait',
        person_id: 'per_dec_1',
        caption: 'Zhang Wei workshop donated by Jordan Avery',
        provenance: 'Scanned by Jordan Avery in 2026',
      },
      summary: 'Upload workshop scan from Jordan Avery',
    });

    // 1. GET /api/entities/narrative/nar_living_1 -> 404 (living-only narrative fails closed)
    const livingNarRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/narrative/nar_living_1`, { headers: { cookie: viewerCookie } })
    );
    expect(livingNarRes.status).toBe(404);

    // 2. GET /api/entities/narrative/nar_mixed_1 -> 200 without Jordan Avery or per_living_1
    const mixedNarRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/narrative/nar_mixed_1`, { headers: { cookie: viewerCookie } })
    );
    expect(mixedNarRes.status).toBe(200);
    const mixedNarText = await mixedNarRes.text();
    expect(mixedNarText).not.toContain('Jordan Avery');
    expect(mixedNarText).not.toContain('"subject_person_id":"per_living_1"');
    expect(mixedNarText).not.toContain('per_living_1');
    const mixedNarJson = JSON.parse(mixedNarText) as {
      entity: {
        title: string;
        summary: string;
        body_md: string;
        person_ids: string[];
        subject_person_id?: string;
        living_redacted?: boolean;
      };
    };
    expect(mixedNarJson.entity.subject_person_id).toBeUndefined();
    expect(mixedNarJson.entity.person_ids).toEqual(['per_dec_1']);
    expect(mixedNarJson.entity.living_redacted).toBe(true);
    expect(mixedNarJson.entity.title).toBe('Zhang Wei remembered by Living');
    expect(mixedNarJson.entity.summary).toBe('Living recalls Zhang Wei.');
    expect(mixedNarJson.entity.body_md).toBe('Zhang Wei built the workshop that Living later visited.');

    // 3. GET /api/entities/place/plc_living_1 -> 200 with Jordan Avery replaced by Living
    const placeRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/place/plc_living_1`, { headers: { cookie: viewerCookie } })
    );
    expect(placeRes.status).toBe(200);
    const placeText = await placeRes.text();
    expect(placeText).not.toContain('Jordan Avery');
    const placeJson = JSON.parse(placeText) as { entity: { summary: string; photo_caption: string } };
    expect(placeJson.entity.summary).toBe('Historic home photographed by Living.');
    expect(placeJson.entity.photo_caption).toBe('Porch steps visited by Living in autumn.');

    // 4. GET /api/entities/source/src_living_1 -> 200 with Jordan Avery replaced by Living
    const sourceRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/source/src_living_1`, { headers: { cookie: viewerCookie } })
    );
    expect(sourceRes.status).toBe(200);
    const sourceText = await sourceRes.text();
    expect(sourceText).not.toContain('Jordan Avery');
    const sourceJson = JSON.parse(sourceText) as {
      entity: { citation: string; author: string; publisher: string; repository: string };
    };
    expect(sourceJson.entity.citation).toBe('Family Bible in possession of Living');
    expect(sourceJson.entity.author).toBe('Living');
    expect(sourceJson.entity.publisher).toBe('Living Private Press');
    expect(sourceJson.entity.repository).toBe('Collection of Living');

    // 5. GET /api/entities/event/:id & /api/entities/media/:id scrub living names in public mode
    for (const eventId of ['evt_living_title_1', 'evt_dec_mention_1']) {
      const evRes = await server.fetch(
        new Request(`${ORIGIN}/api/entities/event/${eventId}`, { headers: { cookie: viewerCookie } })
      );
      expect(evRes.status).toBe(200);
      const evText = await evRes.text();
      expect(evText).not.toContain('Jordan Avery');
      expect(evText).toContain('Living');
    }

    const mediaRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/media/${uploadedDecMedia.mediaId}`, {
        headers: { cookie: viewerCookie },
      })
    );
    expect(mediaRes.status).toBe(200);
    const mediaText = await mediaRes.text();
    expect(mediaText).not.toContain('Jordan Avery');
    const mediaJson = JSON.parse(mediaText) as { entity: { caption: string; provenance: string } };
    expect(mediaJson.entity.caption).toBe('Zhang Wei workshop donated by Living');
    expect(mediaJson.entity.provenance).toBe('Scanned by Living in 2026');

    // 6. GET /api/revisions across narrative, person, place, source, event, media never leaks Jordan Avery or subject_person_id
    for (const entityType of ['narrative', 'person', 'place', 'source', 'event', 'media'] as const) {
      const revRes = await server.fetch(
        new Request(`${ORIGIN}/api/revisions?entity_type=${entityType}`, {
          headers: { cookie: viewerCookie },
        })
      );
      expect(revRes.status).toBe(200);
      const revText = await revRes.text();
      expect(revText, `Expected no living name leak on entity_type=${entityType}`).not.toContain(
        'Jordan Avery'
      );
      if (entityType === 'narrative') {
        expect(revText).not.toContain('"subject_person_id":"per_living_1"');
        expect(revText).not.toContain('per_living_1');
        const parsed = JSON.parse(revText) as {
          items: RevisionRecord[];
          batches: Record<string, { title: string; notes: string | null }>;
        };
        const livingOnlyItem = parsed.items.find((r) => r.entity_id === 'nar_living_1');
        expect(livingOnlyItem?.after_json).toMatchObject({
          id: 'nar_living_1',
          redacted: true,
          living_redacted: true,
        });
        expect(livingOnlyItem?.summary).toBe('Add biography for Living');
        expect(parsed.batches['bat_public_living_1']?.title).toBe('Notes contributed by Living');
        expect(parsed.batches['bat_public_living_1']?.notes).toBe(
          'Oral history recorded with Living in 2026.'
        );
      }
    }

    // 7. GET /api/revisions/:id fails closed for living-only narrative and scrubs place/source/mixed-narrative
    const livingNarRev = batchBody.revisions.find((r) => r.entity_id === 'nar_living_1');
    const placeRev = batchBody.revisions.find((r) => r.entity_id === 'plc_living_1');
    const sourceRev = batchBody.revisions.find((r) => r.entity_id === 'src_living_1');
    expect(livingNarRev).toBeDefined();
    expect(placeRev).toBeDefined();
    expect(sourceRev).toBeDefined();

    const livingNarSnapRes = await server.fetch(
      new Request(`${ORIGIN}/api/revisions/${livingNarRev!.revision_id}`, {
        headers: { cookie: viewerCookie },
      })
    );
    expect(livingNarSnapRes.status).toBe(404);

    for (const rev of [placeRev!, sourceRev!]) {
      const snapRes = await server.fetch(
        new Request(`${ORIGIN}/api/revisions/${rev.revision_id}`, { headers: { cookie: viewerCookie } })
      );
      expect(snapRes.status).toBe(200);
      const snapText = await snapRes.text();
      expect(snapText).not.toContain('Jordan Avery');
      expect(snapText).toContain('Living');
    }
  });

  it('fails closed on malformed legacy narrative/place/source revisions and preserves deceased namesakes and private-mode behavior', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-06-01T00:00:00.000Z');
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: clock.nowIso() });

    // Seed a living person ("Jordan Avery"), a living namesake ("Alex Garcia"), and a deceased namesake ("Alex Garcia")
    const livingUnique = createSyntheticHistoricalPerson({
      id: 'p_liv_unique',
      slug: 'jordan-avery',
      full_name: 'Jordan Avery',
      given_name: 'Jordan',
      surname: 'Avery',
      birth_edtf: '1994-05-12',
      death_edtf: '',
      is_living: true,
    });
    const livingNamesake = createSyntheticHistoricalPerson({
      id: 'p_liv_namesake',
      slug: 'alex-garcia-jr',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      birth_edtf: '1998-01-01',
      death_edtf: '',
      is_living: true,
    });
    const deceasedNamesake = createSyntheticHistoricalPerson({
      id: 'p_dec_namesake',
      slug: 'alex-garcia-sr',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      birth_edtf: '1880-01-01',
      death_edtf: '1950-01-01',
      is_living: false,
    });

    const malformedRevisions: RevisionRecord[] = [
      {
        revision_id: 1,
        batch_id: null,
        entity_type: 'narrative',
        entity_id: 'nar_malformed',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy narrative for Jordan Avery',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'nar_malformed',
          subject_person_id: 'p_liv_unique',
          person_ids: 'not-an-array',
          title: 'Secret title for Jordan Avery',
          summary: 'Secret summary for Jordan Avery',
          body_md: 'Private body mentioning Jordan Avery',
        },
        created_at: clock.nowIso(),
      },
      {
        revision_id: 2,
        batch_id: null,
        entity_type: 'place',
        entity_id: 'plc_malformed',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy place for Alex Garcia and Jordan Avery',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'plc_malformed',
          lat: 'not-a-number',
          summary: 'Homestead of Alex Garcia visited by Jordan Avery',
          photo_caption: 'Photo by Jordan Avery of Alex Garcia barn',
        },
        created_at: clock.nowIso(),
      },
      {
        revision_id: 3,
        batch_id: null,
        entity_type: 'source',
        entity_id: 'src_malformed',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        summary: 'Legacy source by Jordan Avery',
        has_primary_source: true,
        before_json: null,
        after_json: {
          id: 'src_malformed',
          citation: '1900 deed of Alex Garcia held by Jordan Avery',
          author: 'Jordan Avery',
          publisher: 12345,
          repository: 'Jordan Avery attic',
        },
        created_at: clock.nowIso(),
      },
    ];

    const customRepo: EntityReadStore & RevisionLogStore = {
      getHeadRevisionId: async () => asRevisionId(3),
      getEntity: async () => null,
      getLivingPersonIds: async () => new Set(['p_liv_unique', 'p_liv_namesake']),
      loadActiveSnapshot: async () => ({
        head_revision_id: asRevisionId(3),
        entities: [livingUnique, livingNamesake, deceasedNamesake].map((p) => ({
          entity_type: 'person' as const,
          entity_id: p.id,
          slug: p.slug,
          data: toEntityPayload(p),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        })),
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

    const publicReader = new BundleReadService({
      repository: customRepo,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
      mode: 'public',
    });
    const publicListed = await publicReader.listRevisions({ limit: 10 });
    const serialized = JSON.stringify(publicListed.items);

    // Malformed payloads fail closed without leaking Jordan Avery or subject_person_id
    expect(serialized).not.toContain('Jordan Avery');
    expect(serialized).not.toContain('p_liv_unique');
    expect(publicListed.items[0]?.after_json).toMatchObject({
      id: 'nar_malformed',
      person_ids: [],
      title: 'Secret title for Living',
      body_md: '',
      living_redacted: true,
    });
    expect(publicListed.items[0]?.after_json?.['subject_person_id']).toBeUndefined();
    expect(publicListed.items[0]?.after_json?.['summary']).toBeUndefined();

    // Deceased namesake ("Alex Garcia") is preserved in unlinked place prose; source uses sourceLivingPattern parity
    expect(publicListed.items[1]?.after_json?.['summary']).toBe('Homestead of Alex Garcia visited by Living');
    expect(publicListed.items[1]?.after_json?.['photo_caption']).toBe('Photo by Living of Alex Garcia barn');
    expect(publicListed.items[1]?.summary).toBe('Legacy place for Alex Garcia and Living');
    expect(publicListed.items[2]?.after_json?.['citation']).not.toContain('Jordan Avery');
    expect(publicListed.items[2]?.after_json?.['author']).toBe('Living');
    expect(publicListed.items[2]?.after_json?.['repository']).toBe('Living attic');
    expect(publicListed.items[2]?.after_json?.['publisher']).toBeUndefined();

    // Private mode keeps existing behavior for narrative/place/source revisions
    const privateReader = new BundleReadService({
      repository: customRepo,
      bundleCache: ports.bundleCache,
      clock,
      siteConfig,
      mode: 'private',
    });
    const privateListed = await privateReader.listRevisions({ limit: 10 });
    expect(privateListed.items[0]?.summary).toBe('Legacy narrative for Jordan Avery');
    expect(privateListed.items[0]?.after_json?.['subject_person_id']).toBe('p_liv_unique');
    expect(privateListed.items[1]?.after_json?.['summary']).toBe(
      'Homestead of Alex Garcia visited by Jordan Avery'
    );
  });
});
