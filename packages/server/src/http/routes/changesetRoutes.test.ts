import type { RevisionBatchMeta, RevisionRecord } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts, createKinloomServer, signSessionToken } from '../../index.js';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticHistoricalPerson,
  createSyntheticSiteConfig,
} from '../../testing/adapterContractSuite.js';

const ORIGIN = CONTRACT_TEST_ORIGIN;

const MINIMAL_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00,
  0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
  0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f, 0x00, 0x05, 0xfe, 0x02, 0xfe, 0xdc,
  0xcc, 0x59, 0xe7, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

async function setupServerWithAdmin(startIso = '2026-12-01T12:00:00.000Z') {
  const siteConfig = createSyntheticSiteConfig();
  const ports = createInMemoryServerPorts(siteConfig, { initialIso: startIso });
  await ports.repository.upsertUser({
    email: 'admin@example.test',
    display_name: 'Admin Alder',
    role: 'admin',
    added_by: 'bootstrap',
    added_at: ports.clock.nowIso(),
    last_login_at: ports.clock.nowIso(),
  });
  const server = createKinloomServer({
    siteConfig,
    sessionSecret: CONTRACT_SESSION_SECRET,
    ports,
  });
  const token = await signSessionToken({
    secret: CONTRACT_SESSION_SECRET,
    clock: ports.clock,
    ttlSeconds: 86_400,
    payload: {
      kind: 'user',
      email: 'admin@example.test',
      display_name: 'Admin Alder',
      role: 'admin',
    },
  });
  return {
    server,
    ports,
    adminCookie: `__Host-kinloom_session=${token}`,
    setNow: (iso: string) => {
      ports.clock.advanceMs(Date.parse(iso) - ports.clock.now().getTime());
    },
  };
}

describe('Structured changeset HTTP routes (P1.3)', () => {
  it('enforces strict changeset validation and 409 DUPLICATE_BATCH_ID on POST /api/batches', async () => {
    const { server, adminCookie } = await setupServerWithAdmin();
    const baseHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    const p1 = createSyntheticHistoricalPerson({ id: 'per_cs_1' });
    const p2 = createSyntheticHistoricalPerson({
      id: 'per_cs_2',
      full_name: 'Clara Alder',
      slug: 'clara-alder',
    });
    const p3 = createSyntheticHistoricalPerson({
      id: 'per_cs_3',
      full_name: 'Thomas Alder',
      slug: 'thomas-alder',
    });

    // 1. Strict v1 rejects untyped summary
    const untypedV1 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_untyped_v1',
          author_type: 'agent',
          summary: 'Added Arthur without a prefix',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(untypedV1.status).toBe(400);
    const untypedV1Json = (await untypedV1.json()) as { error: { code: string } };
    expect(untypedV1Json.error.code).toBe('VALIDATION_ERROR');

    // 2. Strict v1 rejects git trap prefix (feat:)
    const gitTrapV1 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_git_trap',
          author_type: 'agent',
          summary: 'feat: Added Arthur Alder',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(gitTrapV1.status).toBe(400);
    const gitTrapJson = (await gitTrapV1.json()) as { error: { code: string; message: string } };
    expect(gitTrapJson.error.code).toBe('VALIDATION_ERROR');
    expect(gitTrapJson.error.message).toContain('addition');

    // 3. Explicit change_kind conflicting with summary prefix -> 400 VALIDATION_ERROR even without header
    const conflictKind = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          batch_id: 'batch_conflict_kind',
          author_type: 'agent',
          change_kind: 'research',
          summary: 'fix: Corrected Arthur birth year',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(conflictKind.status).toBe(400);
    expect(((await conflictKind.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    // 4. Canonical v1 wire envelope (change_kind + title + matching summary + batch_group_id + notes) -> 201, no deprecation header
    const validV1 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_v1_ok',
          batch_group_id: 'grp_census_1880',
          author_type: 'agent',
          change_kind: 'research',
          title: 'Added 1880 census record for Arthur Alder',
          notes: 'NARA reel 42, page 17',
          include_in_digest: true,
          summary: 'research: Added 1880 census record for Arthur Alder',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(validV1.status).toBe(201);
    expect(validV1.headers.get('x-kinloom-deprecation')).toBeNull();
    const validV1Json = (await validV1.json()) as {
      batch_id: string;
      change_kind: string;
      title: string;
      include_in_digest: boolean;
      revisions: RevisionRecord[];
    };
    expect(validV1Json.batch_id).toBe('batch_v1_ok');
    expect(validV1Json.change_kind).toBe('research');
    expect(validV1Json.title).toBe('Added 1880 census record for Arthur Alder');
    expect(validV1Json.include_in_digest).toBe(true);
    expect(validV1Json.revisions[0]?.change_kind).toBe('research');
    expect(validV1Json.revisions[0]?.include_in_digest).toBe(true);

    // 5. Duplicate batch_id -> 409 DUPLICATE_BATCH_ID (even with a new entity payload)
    const dupRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_v1_ok',
          author_type: 'agent',
          change_kind: 'addition',
          title: 'Duplicate batch attempt',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p2.id, data: p2 }],
        }),
      })
    );
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { error: { code: string } }).error.code).toBe('DUPLICATE_BATCH_ID');

    // 6. Legacy <=0.115.x client (no v1 header, no change_kind, untyped summary) -> 400 VALIDATION_ERROR with remediation hint
    const legacyRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          batch_id: 'batch_legacy_0115',
          author_type: 'human',
          summary: 'Imported Clara Alder from family bible',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p2.id, data: p2 }],
        }),
      })
    );
    expect(legacyRes.status).toBe(400);
    expect(legacyRes.headers.get('x-kinloom-deprecation')).toBeNull();
    const legacyJson = (await legacyRes.json()) as { error: { code: string; message: string } };
    expect(legacyJson.error.code).toBe('VALIDATION_ERROR');
    expect(legacyJson.error.message).toMatch(/addition|story|research|fix|chore/i);

    // 7. V1 client sending change_kind + title without summary -> 201, no deprecation header
    const noSummaryV1 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_v1_no_summary',
          author_type: 'human',
          change_kind: 'chore',
          title: 'Tidied Thomas Alder metadata fields',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p3.id, data: p3 }],
        }),
      })
    );
    expect(noSummaryV1.status).toBe(201);
    expect(noSummaryV1.headers.get('x-kinloom-deprecation')).toBeNull();
    const noSummaryJson = (await noSummaryV1.json()) as {
      change_kind: string;
      title: string;
      include_in_digest: boolean;
    };
    expect(noSummaryJson.change_kind).toBe('chore');
    expect(noSummaryJson.include_in_digest).toBe(false);
  });

  it('marks reverted batch via markBatchReverted and records revert ops as chore / include_in_digest: false', async () => {
    const { server, ports, adminCookie, setNow } = await setupServerWithAdmin('2026-12-01T10:00:00.000Z');
    const baseHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    const p1 = createSyntheticHistoricalPerson({ id: 'per_rev_1' });
    const createRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_to_revert',
          author_type: 'agent',
          change_kind: 'addition',
          title: 'Added Arthur Alder draft',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(createRes.status).toBe(201);

    setNow('2026-12-01T11:30:00.000Z');
    const revertRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches/batch_to_revert/revert`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({ summary: 'Revert draft import' }),
      })
    );
    expect(revertRes.status).toBe(201);
    const revertJson = (await revertRes.json()) as {
      reverted_batch_id: string;
      revisions: RevisionRecord[];
    };
    expect(revertJson.reverted_batch_id).toBe('batch_to_revert');
    expect(revertJson.revisions).toHaveLength(1);
    expect(revertJson.revisions[0]?.action).toBe('revert');
    expect(revertJson.revisions[0]?.batch_id).toBeNull();
    expect(revertJson.revisions[0]?.change_kind).toBe('chore');
    expect(revertJson.revisions[0]?.include_in_digest).toBe(false);

    const batchesMap = await ports.repository.listRevisionBatchesByIds?.(['batch_to_revert']);
    const revertedMeta = batchesMap?.get('batch_to_revert');
    expect(revertedMeta?.reverted_at).toBe('2026-12-01T11:30:00.000Z');
  });

  it('defaults and honors explicit change_kind and include_in_digest on standalone entity write routes', async () => {
    const { server, adminCookie } = await setupServerWithAdmin();
    const baseHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    const p1 = createSyntheticHistoricalPerson({ id: 'per_standalone_1' });

    // POST create without change_kind -> defaults to addition / include_in_digest: true
    const createRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          entity_id: p1.id,
          data: p1,
          summary: 'Added Arthur Alder via web editor',
          has_primary_source: true,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { revision: RevisionRecord };
    expect(created.revision.change_kind).toBe('addition');
    expect(created.revision.include_in_digest).toBe(true);

    // PUT update with explicit change_kind: 'chore' and include_in_digest: false
    const updateRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${p1.id}`, {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify({
          expected_parent_revision_id: created.revision.revision_id,
          data: { ...p1, alt_names: ['A. Alder'] },
          summary: 'Normalized whitespace in alternate names',
          has_primary_source: true,
          change_kind: 'chore',
          include_in_digest: false,
        }),
      })
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { revision: RevisionRecord };
    expect(updated.revision.change_kind).toBe('chore');
    expect(updated.revision.include_in_digest).toBe(false);

    // DELETE without change_kind -> defaults to fix / include_in_digest: true
    const deleteRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${p1.id}`, {
        method: 'DELETE',
        headers: baseHeaders,
        body: JSON.stringify({
          expected_parent_revision_id: updated.revision.revision_id,
          summary: 'Removed duplicate draft record',
        }),
      })
    );
    expect(deleteRes.status).toBe(200);
    const deleted = (await deleteRes.json()) as { revision: RevisionRecord };
    expect(deleted.revision.change_kind).toBe('fix');
    expect(deleted.revision.include_in_digest).toBe(true);

    // RESTORE with explicit include_in_digest: false
    const restoreRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${p1.id}/restore`, {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          expected_parent_revision_id: deleted.revision.revision_id,
          summary: 'Restored record after verification',
          include_in_digest: false,
        }),
      })
    );
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as { revision: RevisionRecord };
    expect(restored.revision.change_kind).toBe('fix');
    expect(restored.revision.include_in_digest).toBe(false);
  });

  it('enforces strict changeset validation and returns change_kind/title/include_in_digest on POST /api/media/upload', async () => {
    const { server, adminCookie } = await setupServerWithAdmin();
    const makeForm = (fields: Record<string, string>) => {
      const fd = new FormData();
      fd.set('file', new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'portrait.png');
      fd.set('metadata', JSON.stringify({ kind: 'portrait', caption: 'Family portrait 1910' }));
      for (const [k, v] of Object.entries(fields)) {
        fd.set(k, v);
      }
      return fd;
    };

    // 1. Strict v1 rejects untyped summary
    const v1Bad = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
          'X-Kinloom-Changeset-Version': '1',
        },
        body: makeForm({ summary: 'Uploaded portrait without prefix' }),
      })
    );
    expect(v1Bad.status).toBe(400);
    expect(((await v1Bad.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    // 2. Strict v1 succeeds with canonical multipart fields and no deprecation header
    const v1Ok = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
          'X-Kinloom-Changeset-Version': '1',
        },
        body: makeForm({
          summary: 'addition: Uploaded 1910 Alder family portrait',
          change_kind: 'addition',
          title: 'Uploaded 1910 Alder family portrait',
          notes: 'Scanned at 600dpi',
          include_in_digest: 'false',
        }),
      })
    );
    expect(v1Ok.status).toBe(201);
    expect(v1Ok.headers.get('x-kinloom-deprecation')).toBeNull();
    const v1OkJson = (await v1Ok.json()) as {
      change_kind: string;
      title: string;
      include_in_digest: boolean;
      revision: RevisionRecord;
    };
    expect(v1OkJson.change_kind).toBe('addition');
    expect(v1OkJson.title).toBe('Uploaded 1910 Alder family portrait');
    expect(v1OkJson.include_in_digest).toBe(false);
    expect(v1OkJson.revision.change_kind).toBe('addition');
    expect(v1OkJson.revision.include_in_digest).toBe(false);

    // 3. Legacy <=0.115.x client (no v1 header, untyped summary) -> 400 VALIDATION_ERROR without deprecation header
    const legacyUpload = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
        },
        body: makeForm({ summary: 'Legacy photo upload from desktop' }),
      })
    );
    expect(legacyUpload.status).toBe(400);
    expect(legacyUpload.headers.get('x-kinloom-deprecation')).toBeNull();
    const legacyJson = (await legacyUpload.json()) as { error: { code: string; message: string } };
    expect(legacyJson.error.code).toBe('VALIDATION_ERROR');
    expect(legacyJson.error.message).toMatch(/addition|story|research|fix|chore/i);
  });

  it('batch-fetches revision_batches without N+1 and filters by change_kind/kind/from/to on GET /api/revisions', async () => {
    const { server, ports, adminCookie, setNow } = await setupServerWithAdmin('2026-12-01T09:00:00.000Z');
    const baseHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    const p1 = createSyntheticHistoricalPerson({ id: 'per_feed_1' });
    const p2 = createSyntheticHistoricalPerson({
      id: 'per_feed_2',
      full_name: 'Martha Alder',
      slug: 'martha-alder',
    });

    // Batch 1 (research) at 09:00
    const b1 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_feed_research',
          author_type: 'agent',
          change_kind: 'research',
          title: 'Added 1880 census findings',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p1.id, data: p1 }],
        }),
      })
    );
    expect(b1.status).toBe(201);

    // Batch 2 (addition) at 12:00
    setNow('2026-12-01T12:00:00.000Z');
    const b2 = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...baseHeaders, 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_feed_addition',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Added Martha Alder profile',
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: p2.id, data: p2 }],
        }),
      })
    );
    expect(b2.status).toBe(201);

    // Standalone fix at 15:00
    setNow('2026-12-01T15:00:00.000Z');
    const s1 = await server.fetch(
      new Request(`${ORIGIN}/api/entities/person/${p1.id}`, {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify({
          expected_parent_revision_id: 1,
          data: { ...p1, alt_names: ['Art Alder'] },
          summary: 'Added nickname from family letter',
          has_primary_source: true,
        }),
      })
    );
    expect(s1.status).toBe(200);

    // Spy on listRevisionBatchesByIds to verify single batched fetch (zero N+1)
    const batchFetchSpy = vi.spyOn(ports.repository, 'listRevisionBatchesByIds');

    // Unfiltered feed returns all 3 revisions + batches map for both batches in 1 call
    const allRes = await server.fetch(
      new Request(`${ORIGIN}/api/revisions`, { headers: { cookie: adminCookie } })
    );
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as {
      items: RevisionRecord[];
      next_cursor: number | null;
      batches: Record<string, RevisionBatchMeta>;
    };
    expect(allJson.items).toHaveLength(3);
    expect(Object.keys(allJson.batches).sort()).toEqual(['batch_feed_addition', 'batch_feed_research']);
    expect(allJson.batches['batch_feed_research']?.title).toBe('Added 1880 census findings');
    expect(allJson.batches['batch_feed_addition']?.change_kind).toBe('addition');
    expect(batchFetchSpy).toHaveBeenCalledTimes(1);

    // Filter by change_kind=research
    const researchRes = await server.fetch(
      new Request(`${ORIGIN}/api/revisions?change_kind=research`, { headers: { cookie: adminCookie } })
    );
    expect(researchRes.status).toBe(200);
    const researchJson = (await researchRes.json()) as {
      items: RevisionRecord[];
      batches: Record<string, RevisionBatchMeta>;
    };
    expect(researchJson.items).toHaveLength(1);
    expect(researchJson.items[0]?.batch_id).toBe('batch_feed_research');
    expect(Object.keys(researchJson.batches)).toEqual(['batch_feed_research']);

    // Filter by kind=fix alias
    const fixRes = await server.fetch(
      new Request(`${ORIGIN}/api/revisions?kind=fix`, { headers: { cookie: adminCookie } })
    );
    expect(fixRes.status).toBe(200);
    const fixJson = (await fixRes.json()) as {
      items: RevisionRecord[];
      batches: Record<string, RevisionBatchMeta>;
    };
    expect(fixJson.items).toHaveLength(1);
    expect(fixJson.items[0]?.change_kind).toBe('fix');
    expect(fixJson.batches).toEqual({});

    // Filter by from / to time window (11:00..13:00 -> only batch_feed_addition)
    const windowRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/revisions?from=${encodeURIComponent('2026-12-01T11:00:00.000Z')}&to=${encodeURIComponent('2026-12-01T13:00:00.000Z')}`,
        { headers: { cookie: adminCookie } }
      )
    );
    expect(windowRes.status).toBe(200);
    const windowJson = (await windowRes.json()) as {
      items: RevisionRecord[];
      batches: Record<string, RevisionBatchMeta>;
    };
    expect(windowJson.items).toHaveLength(1);
    expect(windowJson.items[0]?.batch_id).toBe('batch_feed_addition');
    expect(Object.keys(windowJson.batches)).toEqual(['batch_feed_addition']);

    // Invalid change_kind -> 400 VALIDATION_ERROR
    const invalidKindRes = await server.fetch(
      new Request(`${ORIGIN}/api/revisions?change_kind=not_a_kind`, { headers: { cookie: adminCookie } })
    );
    expect(invalidKindRes.status).toBe(400);
    expect(((await invalidKindRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR'
    );
  });

  it('enforces RBAC and CSRF on v1 changeset POST /api/media/upload and POST /api/batches for viewer, invite_viewer, read_backup agent, and editor', async () => {
    const { server, ports, adminCookie } = await setupServerWithAdmin();
    const nowIso = ports.clock.nowIso();

    await ports.repository.upsertUser({
      email: 'viewer@example.test',
      display_name: 'Viewer Alder',
      role: 'viewer',
      added_by: 'admin@example.test',
      added_at: nowIso,
      last_login_at: nowIso,
    });
    await ports.repository.upsertUser({
      email: 'editor@example.test',
      display_name: 'Editor Alder',
      role: 'editor',
      added_by: 'admin@example.test',
      added_at: nowIso,
      last_login_at: nowIso,
    });
    const inviteCreateRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'Family Viewer Link', expires_in_days: 30 }),
      })
    );
    expect(inviteCreateRes.status).toBe(201);
    const { invite: createdInvite } = (await inviteCreateRes.json()) as {
      invite: { token: string; label: string };
    };

    const viewerToken = await signSessionToken({
      secret: CONTRACT_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 86_400,
      payload: {
        kind: 'user',
        email: 'viewer@example.test',
        display_name: 'Viewer Alder',
        role: 'viewer',
      },
    });
    const editorToken = await signSessionToken({
      secret: CONTRACT_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 86_400,
      payload: {
        kind: 'user',
        email: 'editor@example.test',
        display_name: 'Editor Alder',
        role: 'editor',
      },
    });
    const inviteToken = await signSessionToken({
      secret: CONTRACT_SESSION_SECRET,
      clock: ports.clock,
      ttlSeconds: 86_400,
      payload: {
        kind: 'invite_viewer',
        invite_token: createdInvite.token,
        label: createdInvite.label,
      },
    });

    const viewerCookie = `__Host-kinloom_session=${viewerToken}`;
    const editorCookie = `__Host-kinloom_session=${editorToken}`;
    const inviteCookie = `__Host-kinloom_session=${inviteToken}`;

    const tokenCreateRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/agent-tokens`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ label: 'Backup Reader', scope: 'read_backup' }),
      })
    );
    expect(tokenCreateRes.status).toBe(201);
    const { plaintext_secret: readBackupToken } = (await tokenCreateRes.json()) as {
      plaintext_secret: string;
    };

    const makeV1UploadForm = () => {
      const fd = new FormData();
      fd.set('file', new Blob([MINIMAL_PNG_BYTES], { type: 'image/png' }), 'rbac-check.png');
      fd.set('metadata', JSON.stringify({ kind: 'portrait', caption: 'RBAC check photo' }));
      fd.set('change_kind', 'addition');
      fd.set('title', 'RBAC verification photo upload');
      fd.set('summary', 'addition: RBAC verification photo upload');
      return fd;
    };

    const batchPayload = JSON.stringify({
      batch_id: 'batch_rbac_check',
      author_type: 'human',
      change_kind: 'addition',
      title: 'RBAC verification batch',
      summary: 'addition: RBAC verification batch',
      has_primary_source: true,
      patches: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_rbac_1',
          data: createSyntheticHistoricalPerson({ id: 'per_rbac_1' }),
        },
      ],
    });

    // viewer, invite_viewer, and read_backup agent all receive 403 FORBIDDEN on POST /api/media/upload without writing blobs
    for (const headers of [
      { cookie: viewerCookie, origin: ORIGIN, 'X-Kinloom-Changeset-Version': '1' },
      { cookie: inviteCookie, origin: ORIGIN, 'X-Kinloom-Changeset-Version': '1' },
      { authorization: `Bearer ${readBackupToken}`, 'X-Kinloom-Changeset-Version': '1' },
    ]) {
      const res = await server.fetch(
        new Request(`${ORIGIN}/api/media/upload`, {
          method: 'POST',
          headers,
          body: makeV1UploadForm(),
        })
      );
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    }
    expect(ports.mediaStore.putCount).toBe(0);

    // Missing Origin header on cookie-authenticated editor upload is rejected with 403 CSRF_ORIGIN_MISMATCH
    const csrfRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, 'X-Kinloom-Changeset-Version': '1' },
        body: makeV1UploadForm(),
      })
    );
    expect(csrfRes.status).toBe(403);
    expect(((await csrfRes.json()) as { error: { code: string } }).error.code).toBe('CSRF_ORIGIN_MISMATCH');
    expect(ports.mediaStore.putCount).toBe(0);

    // viewer, invite_viewer, and editor all receive 403 FORBIDDEN on POST /api/batches
    for (const cookie of [viewerCookie, inviteCookie, editorCookie]) {
      const batchRes = await server.fetch(
        new Request(`${ORIGIN}/api/batches`, {
          method: 'POST',
          headers: {
            cookie,
            origin: ORIGIN,
            'content-type': 'application/json',
            'X-Kinloom-Changeset-Version': '1',
          },
          body: batchPayload,
        })
      );
      expect(batchRes.status).toBe(403);
      expect(((await batchRes.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    }

    // editor succeeds with 201 on v1 changeset POST /api/media/upload
    const editorUploadRes = await server.fetch(
      new Request(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'X-Kinloom-Changeset-Version': '1' },
        body: makeV1UploadForm(),
      })
    );
    expect(editorUploadRes.status).toBe(201);
    expect(editorUploadRes.headers.get('x-kinloom-deprecation')).toBeNull();
    expect(ports.mediaStore.putCount).toBe(1);
  });
});
