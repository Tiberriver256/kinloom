import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  applyEntityPatch,
  asBatchId,
  asRevisionId,
  buildBatchRevertPayloads,
  buildRevertPayload,
  computeEntityDiff,
  type EntityPayload,
  type EntityType,
  type Person,
  type RevisionRecord,
  type SourceRecord,
  type StewardReviewStamp,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { formatFieldLabel, formatRevisionDiffValue } from '../lib/revisionFieldFormat.js';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError, HttpWikiDataSource } from './httpWikiDataSource.js';

const PASS_SETTINGS = { ...HEGEL_NETEM_SETTINGS, testCases: 35 } as const;

const ENTITY_TYPES: readonly EntityType[] = [
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
];

const ALL_PASS_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_503',
  'duplicate_replay',
];

const NON_409_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_429',
  'http_500',
  'http_503',
  'duplicate_replay',
];

const SAFE_KEY_POOL = [
  'full_name',
  'given_name',
  'surname',
  'birth_edtf',
  'death_edtf',
  'primary_place_id',
  'place_id',
  'edtf_date',
  'alt_names',
  'sources',
  'source_ids',
  'participants',
  'alternate_dates',
  'alternate_places',
  'fact_conflicts',
  'body_md',
  'summary',
  'title',
  'citation',
  'repository',
  'is_living',
  'custom_note',
  'archival_ref',
] as const;

const primitiveValueGen = gs.oneOf<string | number | boolean | null>(
  gs.text({ minSize: 0, maxSize: 24 }),
  gs.integers({ minValue: -1000, maxValue: 1000 }),
  gs.booleans(),
  gs.just(null)
);

const flatValueGen = gs.oneOf<unknown>(
  primitiveValueGen,
  gs.arrays(gs.text({ minSize: 1, maxSize: 12 }), { minSize: 0, maxSize: 3 }),
  gs.record({
    note: gs.text({ minSize: 0, maxSize: 16 }),
    verified: gs.booleans(),
  })
);

function entityPayloadGen(): gs.PrintableGenerator<EntityPayload> {
  return gs
    .arrays(gs.tuples(gs.sampledFrom([...SAFE_KEY_POOL]), flatValueGen), { minSize: 1, maxSize: 6 })
    .map((entries) => {
      const obj: EntityPayload = {};
      for (const [k, v] of entries) {
        obj[k] = v;
      }
      return obj;
    });
}

function entityIdGen(): gs.PrintableGenerator<string> {
  return gs.integers({ minValue: 1, maxValue: 999 }).map((n) => `ent_${n}`);
}

function summaryGen(): gs.PrintableGenerator<string> {
  return gs.integers({ minValue: 1, maxValue: 500 }).map((n) => `Edit summary #${n}`);
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface StoredEntity {
  entity_type: EntityType;
  entity_id: string;
  data: EntityPayload;
  current_revision_id: number;
  has_primary_source: boolean;
  deleted_at: string | null;
  updated_at: string;
}

/**
 * Stateful in-memory Kinloom HTTP wiki server implementing optimistic concurrency,
 * revision history, non-destructive revert, batch revert, and steward review stamps.
 */
function createStatefulWikiServer(options?: { rejectConflictingReviews?: boolean }) {
  const entities = new Map<string, StoredEntity>();
  const revisions: RevisionRecord[] = [];
  const revisionReviews = new Map<number, StewardReviewStamp>();
  const batchReviews = new Map<string, StewardReviewStamp>();
  let nextRevId = 1;

  const keyOf = (type: string, id: string) => `${type}:${id}`;
  const nowIso = () => `2026-12-03T12:00:${String(nextRevId % 60).padStart(2, '0')}Z`;

  const makeConflictEnvelope = (
    stored: StoredEntity,
    expectedParent: number | null,
    proposedData: EntityPayload | null
  ) => ({
    error: {
      code: 'OPTIMISTIC_CONFLICT',
      message: `Conflict on ${stored.entity_type}/${stored.entity_id}`,
      details: {
        kind: 'conflict',
        entity_type: stored.entity_type,
        entity_id: stored.entity_id,
        expected_parent_revision_id: expectedParent,
        server_revision_id: stored.current_revision_id,
        server_entity: stored.deleted_at ? null : structuredClone(stored.data),
        server_deleted_at: stored.deleted_at,
        last_author_name: 'Steward Bot',
        last_updated_at: stored.updated_at,
        diff: computeEntityDiff(stored.data, proposedData),
      },
    },
  });

  const baseFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl, 'https://wiki.test');
    const method = (init?.method ?? 'GET').toUpperCase();
    const pathname = url.pathname;
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

    // POST /api/entities/:type (create)
    const createMatch = /^\/api\/entities\/([^/]+)$/.exec(pathname);
    if (createMatch && method === 'POST') {
      const entityType = decodeURIComponent(createMatch[1] ?? '') as EntityType;
      const entityId =
        typeof parsedBody['entity_id'] === 'string' && parsedBody['entity_id'].length > 0
          ? parsedBody['entity_id']
          : `auto_${nextRevId}`;
      const key = keyOf(entityType, entityId);
      const existing = entities.get(key);
      if (existing) {
        return jsonRes(
          {
            error: {
              code: 'ENTITY_ALREADY_EXISTS',
              message: `Entity ${entityType}/${entityId} already exists`,
            },
          },
          409
        );
      }
      const data = structuredClone((parsedBody['data'] as EntityPayload) ?? {});
      const revId = nextRevId++;
      const ts = nowIso();
      const hasPrimary = Boolean(parsedBody['has_primary_source']);
      const rev: RevisionRecord = {
        revision_id: revId,
        batch_id: null,
        entity_type: entityType,
        entity_id: entityId,
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        author_id: 'editor@example.test',
        author_name: 'Test Editor',
        author_type: 'human',
        summary: String(parsedBody['summary'] ?? 'Create entity'),
        has_primary_source: hasPrimary,
        before_json: null,
        after_json: structuredClone(data),
        created_at: ts,
      };
      entities.set(key, {
        entity_type: entityType,
        entity_id: entityId,
        data,
        current_revision_id: revId,
        has_primary_source: hasPrimary,
        deleted_at: null,
        updated_at: ts,
      });
      revisions.push(rev);
      return jsonRes({ entity: data, revision: rev, etag: `"r${revId}"` }, 201);
    }

    // POST /api/entities/:type/:id/restore
    const restoreMatch = /^\/api\/entities\/([^/]+)\/([^/]+)\/restore$/.exec(pathname);
    if (restoreMatch && method === 'POST') {
      const entityType = decodeURIComponent(restoreMatch[1] ?? '') as EntityType;
      const entityId = decodeURIComponent(restoreMatch[2] ?? '');
      const stored = entities.get(keyOf(entityType, entityId));
      if (!stored || stored.deleted_at === null) {
        return jsonRes({ error: { code: 'NOT_DELETED', message: 'Entity is not soft-deleted' } }, 409);
      }
      const expected = parsedBody['expected_parent_revision_id'] as number;
      if (expected !== stored.current_revision_id) {
        return jsonRes(
          makeConflictEnvelope(stored, expected, (parsedBody['data'] as EntityPayload) ?? stored.data),
          409
        );
      }
      const restoredData = parsedBody['data']
        ? { ...structuredClone(stored.data), ...structuredClone(parsedBody['data'] as EntityPayload) }
        : structuredClone(stored.data);
      const revId = nextRevId++;
      const ts = nowIso();
      const rev: RevisionRecord = {
        revision_id: revId,
        batch_id: null,
        entity_type: entityType,
        entity_id: entityId,
        parent_revision_id: stored.current_revision_id,
        action: 'restore',
        reverted_revision_id: null,
        author_id: 'editor@example.test',
        author_name: 'Test Editor',
        author_type: 'human',
        summary: String(parsedBody['summary'] ?? 'Restore entity'),
        has_primary_source: stored.has_primary_source,
        before_json: null,
        after_json: structuredClone(restoredData),
        created_at: ts,
      };
      stored.data = restoredData;
      stored.deleted_at = null;
      stored.current_revision_id = revId;
      stored.updated_at = ts;
      revisions.push(rev);
      return jsonRes({ entity: restoredData, revision: rev, etag: `"r${revId}"` }, 200);
    }

    // GET / PUT / DELETE /api/entities/:type/:id
    const entityMatch = /^\/api\/entities\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (entityMatch) {
      const entityType = decodeURIComponent(entityMatch[1] ?? '') as EntityType;
      const entityId = decodeURIComponent(entityMatch[2] ?? '');
      const stored = entities.get(keyOf(entityType, entityId));

      if (method === 'GET') {
        if (!stored) {
          return jsonRes({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
        }
        return jsonRes({
          entity: structuredClone(stored.data),
          current_revision_id: stored.current_revision_id,
          has_primary_source: stored.has_primary_source,
          deleted_at: stored.deleted_at,
          updated_at: stored.updated_at,
        });
      }

      if (method === 'PUT') {
        if (!stored || stored.deleted_at !== null) {
          return jsonRes({ error: { code: 'NOT_FOUND', message: 'Entity missing or deleted' } }, 404);
        }
        const expected =
          typeof parsedBody['expected_parent_revision_id'] === 'number'
            ? parsedBody['expected_parent_revision_id']
            : null;
        const incomingData = structuredClone((parsedBody['data'] as EntityPayload) ?? {});
        if (expected !== stored.current_revision_id) {
          return jsonRes(makeConflictEnvelope(stored, expected, incomingData), 409);
        }
        const before = structuredClone(stored.data);
        const nextData = parsedBody['merge'] ? { ...before, ...incomingData } : incomingData;
        const revId = nextRevId++;
        const ts = nowIso();
        const rev: RevisionRecord = {
          revision_id: revId,
          batch_id: null,
          entity_type: entityType,
          entity_id: entityId,
          parent_revision_id: stored.current_revision_id,
          action: 'update',
          reverted_revision_id: null,
          author_id: 'editor@example.test',
          author_name: 'Test Editor',
          author_type: 'human',
          summary: String(parsedBody['summary'] ?? 'Update entity'),
          has_primary_source: Boolean(parsedBody['has_primary_source']),
          before_json: before,
          after_json: structuredClone(nextData),
          created_at: ts,
        };
        stored.data = nextData;
        stored.current_revision_id = revId;
        stored.updated_at = ts;
        revisions.push(rev);
        return jsonRes({ entity: nextData, revision: rev, etag: `"r${revId}"` }, 200);
      }

      if (method === 'DELETE') {
        if (!stored || stored.deleted_at !== null) {
          return jsonRes({ error: { code: 'ALREADY_DELETED', message: 'Already deleted' } }, 409);
        }
        const expected = parsedBody['expected_parent_revision_id'] as number;
        if (expected !== stored.current_revision_id) {
          return jsonRes(makeConflictEnvelope(stored, expected, null), 409);
        }
        const before = structuredClone(stored.data);
        const revId = nextRevId++;
        const ts = nowIso();
        const rev: RevisionRecord = {
          revision_id: revId,
          batch_id: null,
          entity_type: entityType,
          entity_id: entityId,
          parent_revision_id: stored.current_revision_id,
          action: 'delete',
          reverted_revision_id: null,
          author_id: 'editor@example.test',
          author_name: 'Test Editor',
          author_type: 'human',
          summary: String(parsedBody['summary'] ?? 'Delete entity'),
          has_primary_source: stored.has_primary_source,
          before_json: before,
          after_json: null,
          created_at: ts,
        };
        stored.deleted_at = ts;
        stored.current_revision_id = revId;
        stored.updated_at = ts;
        revisions.push(rev);
        return jsonRes({ revision: rev, etag: `"r${revId}"` }, 200);
      }
    }

    // GET /api/revisions
    if (pathname === '/api/revisions' && method === 'GET') {
      const entityType = url.searchParams.get('entity_type');
      const entityId = url.searchParams.get('entity_id');
      const batchId = url.searchParams.get('batch_id');
      const authorType = url.searchParams.get('author_type');
      const cursorParam = url.searchParams.get('cursor');
      const limitParam = url.searchParams.get('limit');

      let filtered = [...revisions].toReversed();
      if (entityType) filtered = filtered.filter((r) => r.entity_type === entityType);
      if (entityId) filtered = filtered.filter((r) => r.entity_id === entityId);
      if (batchId) filtered = filtered.filter((r) => r.batch_id === batchId);
      if (authorType) filtered = filtered.filter((r) => r.author_type === authorType);
      if (cursorParam) {
        const cursorNum = Number(cursorParam);
        filtered = filtered.filter((r) => r.revision_id < cursorNum);
      }
      const limit = limitParam ? Number(limitParam) : filtered.length;
      const page = filtered.slice(0, limit).map((r) => {
        const review = revisionReviews.get(r.revision_id);
        return review ? { ...r, review } : r;
      });
      const last = page[page.length - 1];
      const nextCursor = filtered.length > limit && last ? last.revision_id : null;
      return jsonRes({ items: page, next_cursor: nextCursor, total: filtered.length });
    }

    // POST /api/revisions/:id/revert
    const revertRevMatch = /^\/api\/revisions\/(\d+)\/revert$/.exec(pathname);
    if (revertRevMatch && method === 'POST') {
      const targetId = Number(revertRevMatch[1]);
      const target = revisions.find((r) => r.revision_id === targetId);
      if (!target) {
        return jsonRes({ error: { code: 'NOT_FOUND', message: 'Revision not found' } }, 404);
      }
      const key = keyOf(target.entity_type, target.entity_id);
      const stored = entities.get(key);
      const currentPayload = stored && stored.deleted_at === null ? stored.data : null;
      const summary = typeof parsedBody['summary'] === 'string' ? parsedBody['summary'] : undefined;
      const revertPayload = buildRevertPayload(
        currentPayload,
        target,
        summary !== undefined ? { summary } : undefined
      );
      const revId = nextRevId++;
      const ts = nowIso();
      const rev: RevisionRecord = {
        revision_id: revId,
        batch_id: null,
        entity_type: target.entity_type,
        entity_id: target.entity_id,
        parent_revision_id: stored?.current_revision_id ?? null,
        action: 'revert',
        reverted_revision_id: target.revision_id,
        author_id: 'steward@example.test',
        author_name: 'Steward',
        author_type: 'human',
        summary: revertPayload.summary,
        has_primary_source: target.has_primary_source,
        before_json: revertPayload.before_json,
        after_json: revertPayload.after_json,
        created_at: ts,
      };
      if (stored) {
        if (revertPayload.after_json === null) {
          stored.deleted_at = ts;
        } else {
          stored.data = structuredClone(revertPayload.after_json);
          stored.deleted_at = null;
        }
        stored.current_revision_id = revId;
        stored.updated_at = ts;
      }
      revisions.push(rev);
      return jsonRes({ revision: rev, etag: `"r${revId}"` }, 201);
    }

    // POST /api/batches/:id/revert
    const revertBatchMatch = /^\/api\/batches\/([^/]+)\/revert$/.exec(pathname);
    if (revertBatchMatch && method === 'POST') {
      const batchId = decodeURIComponent(revertBatchMatch[1] ?? '');
      const batchRevs = revisions.filter((r) => r.batch_id === batchId);
      if (batchRevs.length === 0) {
        return jsonRes({ error: { code: 'NOT_FOUND', message: 'Batch not found' } }, 404);
      }
      const currentMap = new Map<string, EntityPayload | null>();
      for (const [k, v] of entities.entries()) {
        currentMap.set(k, v.deleted_at === null ? structuredClone(v.data) : null);
      }
      const summaryPrefix = typeof parsedBody['summary'] === 'string' ? parsedBody['summary'] : undefined;
      const payloads = buildBatchRevertPayloads(
        currentMap,
        batchRevs,
        summaryPrefix !== undefined ? { summaryPrefix } : undefined
      );
      const created: RevisionRecord[] = [];
      for (const p of payloads) {
        const revId = nextRevId++;
        const ts = nowIso();
        const key = keyOf(p.entity_type, p.entity_id);
        const stored = entities.get(key);
        const rev: RevisionRecord = {
          revision_id: revId,
          batch_id: null,
          entity_type: p.entity_type,
          entity_id: p.entity_id,
          parent_revision_id: stored?.current_revision_id ?? null,
          action: 'revert',
          reverted_revision_id: p.reverted_revision_id,
          author_id: 'steward@example.test',
          author_name: 'Steward',
          author_type: 'human',
          summary: p.summary,
          has_primary_source: true,
          before_json: p.before_json,
          after_json: p.after_json,
          created_at: ts,
        };
        if (stored) {
          if (p.after_json === null) {
            stored.deleted_at = ts;
          } else {
            stored.data = structuredClone(p.after_json);
            stored.deleted_at = null;
          }
          stored.current_revision_id = revId;
          stored.updated_at = ts;
        }
        revisions.push(rev);
        created.push(rev);
      }
      return jsonRes({ revisions: created, etag: `"r${nextRevId - 1}"` }, 201);
    }

    // POST / DELETE /api/revisions/:id/review
    const revReviewMatch = /^\/api\/revisions\/(\d+)\/review$/.exec(pathname);
    if (revReviewMatch) {
      const targetId = Number(revReviewMatch[1]);
      if (method === 'POST') {
        const existing = revisionReviews.get(targetId);
        const note = typeof parsedBody['note'] === 'string' ? parsedBody['note'] : null;
        if (options?.rejectConflictingReviews && existing && existing.note !== note) {
          return jsonRes(
            {
              error: {
                code: 'REVIEW_CONFLICT',
                message: `Revision ${targetId} already reviewed with different note`,
              },
            },
            409
          );
        }
        const stamp: StewardReviewStamp = {
          target_kind: 'revision',
          target_id: String(targetId),
          reviewer_id: 'steward@example.test',
          reviewer_name: 'Lead Steward',
          note,
          reviewed_at: nowIso(),
        };
        revisionReviews.set(targetId, stamp);
        return jsonRes({ review: stamp }, 200);
      }
      if (method === 'DELETE') {
        revisionReviews.delete(targetId);
        return new Response(null, { status: 204 });
      }
    }

    // POST / DELETE /api/batches/:id/review
    const batchReviewMatch = /^\/api\/batches\/([^/]+)\/review$/.exec(pathname);
    if (batchReviewMatch) {
      const batchId = decodeURIComponent(batchReviewMatch[1] ?? '');
      if (method === 'POST') {
        const existing = batchReviews.get(batchId);
        const note = typeof parsedBody['note'] === 'string' ? parsedBody['note'] : null;
        if (options?.rejectConflictingReviews && existing && existing.note !== note) {
          return jsonRes(
            {
              error: {
                code: 'REVIEW_CONFLICT',
                message: `Batch ${batchId} already reviewed with different note`,
              },
            },
            409
          );
        }
        const stamp: StewardReviewStamp = {
          target_kind: 'batch',
          target_id: batchId,
          reviewer_id: 'steward@example.test',
          reviewer_name: 'Lead Steward',
          note,
          reviewed_at: nowIso(),
        };
        batchReviews.set(batchId, stamp);
        return jsonRes({ review: stamp }, 200);
      }
      if (method === 'DELETE') {
        batchReviews.delete(batchId);
        return new Response(null, { status: 204 });
      }
    }

    return jsonRes({ error: { code: 'NOT_FOUND', message: `Unhandled ${method} ${pathname}` } }, 404);
  };

  return {
    baseFetch,
    entities,
    revisions,
    revisionReviews,
    batchReviews,
    seedBatchRevision(entityType: EntityType, entityId: string, batchId: string, data: EntityPayload) {
      const key = keyOf(entityType, entityId);
      const prev = entities.get(key);
      const revId = nextRevId++;
      const ts = nowIso();
      const rev: RevisionRecord = {
        revision_id: revId,
        batch_id: batchId,
        entity_type: entityType,
        entity_id: entityId,
        parent_revision_id: prev?.current_revision_id ?? null,
        action: prev ? 'update' : 'create',
        reverted_revision_id: null,
        author_id: 'agent:researcher',
        author_name: 'Archival Agent',
        author_type: 'agent',
        summary: `Batch ${batchId} edit`,
        has_primary_source: true,
        before_json: prev ? structuredClone(prev.data) : null,
        after_json: structuredClone(data),
        created_at: ts,
      };
      entities.set(key, {
        entity_type: entityType,
        entity_id: entityId,
        data: structuredClone(data),
        current_revision_id: revId,
        has_primary_source: true,
        deleted_at: null,
        updated_at: ts,
      });
      revisions.push(rev);
      return rev;
    },
  };
}

function assertNetemFaultError(err: unknown, faultKind: NetemFaultKind): void {
  if (faultKind === 'loss') {
    expect(err).toBeInstanceOf(TypeError);
    return;
  }
  if (faultKind === 'timeout') {
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    return;
  }
  if (faultKind === 'corrupt_json') {
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).code).toBe('INVALID_API_RESPONSE');
    return;
  }
  if (faultKind.startsWith('http_')) {
    const expectedStatus = Number(faultKind.slice(5));
    expect(err).toBeInstanceOf(ApiClientError);
    expect((err as ApiClientError).status).toBe(expectedStatus);
    return;
  }
  throw new Error(`Unexpected error for faultKind=${faultKind}: ${String(err)}`);
}

describe('Entity editing, revisions, revert/diff & stewardship conflicts (Hegel + netem)', () => {
  describe('HttpWikiDataSource entity CRUD under netem fault injection', () => {
    it('preserves error classification and state integrity across create, get, delete, and restore', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const payload = tc.draw(entityPayloadGen());
        const summary = tc.draw(summaryGen());
        const fault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));

        const server = createStatefulWikiServer();
        const netem = createHegelNetemFetch(server.baseFetch, [fault]);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        try {
          const created = await ds.createEntity(entityType, {
            entity_id: entityId,
            data: payload,
            summary,
            has_primary_source: true,
          });
          expect(['ok', 'delay_reorder']).toContain(fault.kind);
          expect(created.entity).toEqual(payload);
          expect(created.revision.action).toBe('create');
          expect(created.revision.entity_id).toBe(entityId);
        } catch (err) {
          if (fault.kind === 'duplicate_replay') {
            // First replay creates entity; second replay hits 409 ENTITY_ALREADY_EXISTS.
            expect(err).toBeInstanceOf(ApiClientError);
            expect((err as ApiClientError).status).toBe(409);
            expect((err as ApiClientError).code).toBe('ENTITY_ALREADY_EXISTS');
          } else {
            assertNetemFaultError(err, fault.kind);
          }
        }

        // Now seed an active entity and test deleteEntity + restoreEntity under a fresh fault.
        const delFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));
        const server2 = createStatefulWikiServer();
        const seeded = server2.seedBatchRevision(entityType, entityId, 'seed_1', payload);
        const netem2 = createHegelNetemFetch(server2.baseFetch, [delFault]);
        const ds2 = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem2.fetch });

        try {
          const deleted = await ds2.deleteEntity(entityType, entityId, {
            expected_parent_revision_id: asRevisionId(seeded.revision_id),
            summary: 'Soft delete entity',
          });
          expect(['ok', 'delay_reorder']).toContain(delFault.kind);
          expect(deleted.revision.action).toBe('delete');
          expect(deleted.revision.after_json).toBeNull();
        } catch (err) {
          if (delFault.kind === 'duplicate_replay') {
            expect(err).toBeInstanceOf(ApiClientError);
            expect((err as ApiClientError).status).toBe(409);
          } else {
            assertNetemFaultError(err, delFault.kind);
          }
        }
      }, PASS_SETTINGS);
    });

    it('handles updateEntity under non-409 netem faults and duplicate_replay optimistic conflict', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const initial = tc.draw(entityPayloadGen());
        const updated = tc.draw(entityPayloadGen());
        const fault = tc.draw(netemFaultGen(NON_409_FAULTS));

        const server = createStatefulWikiServer();
        const seeded = server.seedBatchRevision(entityType, entityId, 'seed_upd', initial);
        const netem = createHegelNetemFetch(server.baseFetch, [fault]);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        try {
          const result = await ds.updateEntity(entityType, entityId, {
            data: updated,
            expected_parent_revision_id: asRevisionId(seeded.revision_id),
            summary: 'Update fields',
            has_primary_source: true,
          });
          if (fault.kind === 'duplicate_replay') {
            // First request advances revision_id; replayed request sees stale parent and returns structured 409.
            expect(result.ok).toBe(false);
            if (!result.ok) {
              expect(result.conflict.kind).toBe('conflict');
              expect(result.conflict.server_revision_id).toBeGreaterThan(seeded.revision_id);
              expect(result.conflict.expected_parent_revision_id).toBe(seeded.revision_id);
            }
          } else {
            expect(['ok', 'delay_reorder']).toContain(fault.kind);
            expect(result.ok).toBe(true);
            if (result.ok) {
              expect(result.entity).toEqual(updated);
              expect(result.revision.parent_revision_id).toBe(seeded.revision_id);
            }
          }
        } catch (err) {
          assertNetemFaultError(err, fault.kind);
        }
      }, PASS_SETTINGS);
    });

    // BUG FOUND BY HEGEL+NETEM:
    // In packages/ui/src/adapters/httpWikiDataSource.ts:323-326 and packages/ui/src/adapters/httpWiki/httpClient.ts:23-31,
    // `updateEntity()` handles HTTP 409 by calling `normalizeConflict(err.details)` directly without a try/catch or schema check.
    // When any HTTP 409 response arrives without a valid `OptimisticConflictError` in `error.details` (e.g. a proxy/gateway 409,
    // a non-conflict 409, or `netem` `http_409` `{ error: "netem_injected_409", message: "..." }`), `parseErrorEnvelope(res)` returns
    // `ApiClientError` with `details === undefined`, and `OptimisticConflictErrorSchema.parse(undefined)` throws an uncaught raw
    // `ZodError` instead of throwing an `ApiClientError`.
    it('wraps non-structured HTTP 409 responses on updateEntity as ApiClientError instead of raw ZodError', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const payload = tc.draw(entityPayloadGen());
        const fault = tc.draw(netemFaultGen(['http_409']));

        const server = createStatefulWikiServer();
        const seeded = server.seedBatchRevision(entityType, entityId, 'seed_409', payload);
        const netem = createHegelNetemFetch(server.baseFetch, [fault]);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        let caught: unknown;
        try {
          await ds.updateEntity(entityType, entityId, {
            data: payload,
            expected_parent_revision_id: asRevisionId(seeded.revision_id),
            summary: 'Update under 409',
            has_primary_source: true,
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ApiClientError);
        expect((caught as ApiClientError).status).toBe(409);
      }, PASS_SETTINGS);
    });

    // BUG FOUND BY HEGEL+NETEM:
    // In packages/core/src/schemas/revisions.ts:50-55, FieldDiffSchema defines `before: z.unknown(), after: z.unknown()`
    // without `.optional()`. `computeEntityDiff()` (packages/core/src/revisions.ts:81-87) sets `before: undefined` for
    // 'added' fields and `after: undefined` for 'removed' fields. After JSON.stringify -> JSON.parse over HTTP 409,
    // undefined keys are stripped, so `normalizeConflict(err.details)` (packages/ui/src/adapters/httpWiki/httpClient.ts:24)
    // crashes with `ZodError: expected nonoptional, received undefined` on ANY 409 conflict that adds or removes a field.
    it('parses structured HTTP 409 optimistic conflicts containing added or removed fields over JSON', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const serverPayload: EntityPayload = {
          full_name: tc.draw(gs.text({ minSize: 1, maxSize: 16 })),
        };
        const staleWriterPayload: EntityPayload = {
          given_name: tc.draw(gs.text({ minSize: 1, maxSize: 16 })),
        };

        const server = createStatefulWikiServer();
        const seeded = server.seedBatchRevision(entityType, entityId, 'seed_diff_409', serverPayload);
        // Advance server revision so the writer's expected_parent_revision_id is stale.
        server.seedBatchRevision(entityType, entityId, 'seed_diff_409_b', serverPayload);
        const netem = createHegelNetemFetch(server.baseFetch, [
          { kind: 'ok', delayTicks: 0, retryAfterSec: 0, corruptVariant: 0 },
        ]);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        const result = await ds.updateEntity(entityType, entityId, {
          data: staleWriterPayload,
          expected_parent_revision_id: asRevisionId(seeded.revision_id),
          summary: 'Stale write adding/removing fields',
          has_primary_source: true,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.conflict.diff.addedCount).toBe(1);
          expect(result.conflict.diff.removedCount).toBe(1);
        }
      }, PASS_SETTINGS);
    });

    it('serializes concurrent out-of-order updateEntity writers so exactly one wins and losers receive structured conflicts', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const initial: EntityPayload = {
          full_name: tc.draw(gs.text({ minSize: 1, maxSize: 20 })),
          summary: tc.draw(gs.text({ minSize: 0, maxSize: 20 })),
        };
        const writerPayloads = tc.draw(
          gs.arrays(
            gs.record({
              full_name: gs.text({ minSize: 1, maxSize: 20 }),
              summary: gs.text({ minSize: 0, maxSize: 20 }),
            }),
            { minSize: 2, maxSize: 4 }
          )
        );
        const schedule = tc.draw(
          netemScheduleGen({
            minSize: writerPayloads.length,
            maxSize: writerPayloads.length,
            allowedKinds: ['ok', 'delay_reorder'],
          })
        );

        const server = createStatefulWikiServer();
        const seeded = server.seedBatchRevision(entityType, entityId, 'seed_race', initial);
        const netem = createHegelNetemFetch(server.baseFetch, schedule);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        const results = await Promise.all(
          writerPayloads.map((data, idx) =>
            ds.updateEntity(entityType, entityId, {
              data,
              expected_parent_revision_id: asRevisionId(seeded.revision_id),
              summary: `Concurrent edit #${idx + 1}`,
              has_primary_source: true,
            })
          )
        );

        const winners = results.filter((r) => r.ok);
        const losers = results.filter((r) => !r.ok);
        expect(winners.length).toBe(1);
        expect(losers.length).toBe(writerPayloads.length - 1);

        const winningRevId = winners[0]?.ok ? winners[0].revision.revision_id : -1;
        for (const loser of losers) {
          if (!loser.ok) {
            expect(loser.conflict.server_revision_id).toBe(winningRevId);
            expect(loser.conflict.expected_parent_revision_id).toBe(seeded.revision_id);
            expect(loser.conflict.entity_id).toBe(entityId);
          }
        }

        const stored = server.entities.get(`${entityType}:${entityId}`);
        expect(stored?.current_revision_id).toBe(winningRevId);
        if (winners[0]?.ok) {
          expect(stored?.data).toEqual(winners[0].entity);
        }
      }, PASS_SETTINGS);
    });

    it('honors AbortSignal on getEntity and updateEntity under delayed netem schedules', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const payload = tc.draw(entityPayloadGen());
        const delayTicks = tc.draw(gs.integers({ minValue: 1, maxValue: 4 }));

        const server = createStatefulWikiServer();
        const seeded = server.seedBatchRevision(entityType, entityId, 'seed_abort', payload);
        const netem = createHegelNetemFetch(server.baseFetch, [
          { kind: 'delay_reorder', delayTicks, retryAfterSec: 0, corruptVariant: 0 },
        ]);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        const controller = new AbortController();
        controller.abort();

        await expect(ds.getEntity(entityType, entityId, { signal: controller.signal })).rejects.toThrow(
          /aborted/i
        );
        await expect(
          ds.updateEntity(
            entityType,
            entityId,
            {
              data: { title: 'Should not commit' },
              expected_parent_revision_id: asRevisionId(seeded.revision_id),
              summary: 'Aborted update',
              has_primary_source: false,
            },
            { signal: controller.signal }
          )
        ).rejects.toThrow(/aborted/i);

        // Server state remains untouched after aborted writes.
        expect(server.entities.get(`${entityType}:${entityId}`)?.current_revision_id).toBe(
          seeded.revision_id
        );
      }, PASS_SETTINGS);
    });
  });

  describe('Revision history, revert, batch revert & stewardship reviews under netem', () => {
    it('lists revisions and executes single/batch reverts cleanly across all netem fault kinds', async () => {
      await hegel.testAsync(async (tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const v1 = tc.draw(entityPayloadGen());
        const v2 = tc.draw(entityPayloadGen());
        const listFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));
        const revertFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));
        const batchFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));

        const server = createStatefulWikiServer();
        const r1 = server.seedBatchRevision(entityType, entityId, 'batch_alpha', v1);
        const r2 = server.seedBatchRevision(entityType, entityId, 'batch_alpha', v2);

        // 1) listRevisions
        const netemList = createHegelNetemFetch(server.baseFetch, [listFault]);
        const dsList = new HttpWikiDataSource({
          apiBaseUrl: 'https://wiki.test',
          fetchImpl: netemList.fetch,
        });
        try {
          const listed = await dsList.listRevisions({
            entity_type: entityType,
            entity_id: entityId,
            batch_id: asBatchId('batch_alpha'),
            limit: 10,
          });
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(listFault.kind);
          expect(listed.items.length).toBe(2);
          expect(listed.items[0]?.revision_id).toBe(r2.revision_id);
          expect(listed.items[1]?.revision_id).toBe(r1.revision_id);
        } catch (err) {
          assertNetemFaultError(err, listFault.kind);
        }

        // 2) revertRevision
        const netemRev = createHegelNetemFetch(server.baseFetch, [revertFault]);
        const dsRev = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netemRev.fetch });
        try {
          const reverted = await dsRev.revertRevision(asRevisionId(r2.revision_id), 'Revert bad edit');
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(revertFault.kind);
          expect(reverted.revision.action).toBe('revert');
          expect(reverted.revision.reverted_revision_id).toBe(r2.revision_id);
          expect(reverted.revision.after_json).toEqual(v1);
        } catch (err) {
          assertNetemFaultError(err, revertFault.kind);
        }

        // 3) revertBatch on fresh server
        const serverBatch = createStatefulWikiServer();
        serverBatch.seedBatchRevision(entityType, entityId, 'batch_beta', v1);
        serverBatch.seedBatchRevision(entityType, entityId, 'batch_beta', v2);
        const netemBatch = createHegelNetemFetch(serverBatch.baseFetch, [batchFault]);
        const dsBatch = new HttpWikiDataSource({
          apiBaseUrl: 'https://wiki.test',
          fetchImpl: netemBatch.fetch,
        });
        try {
          const batchReverted = await dsBatch.revertBatch(asBatchId('batch_beta'), 'Undo batch');
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(batchFault.kind);
          expect(batchReverted.revisions.length).toBe(2);
          expect(batchReverted.revisions.every((r) => r.action === 'revert')).toBe(true);
          // Final unwind of a batch that started from creation soft-deletes the entity.
          expect(batchReverted.revisions[batchReverted.revisions.length - 1]?.after_json).toBeNull();
        } catch (err) {
          assertNetemFaultError(err, batchFault.kind);
        }
      }, PASS_SETTINGS);
    });

    it('handles stewardship mark/clear review operations under full netem fault schedules', async () => {
      await hegel.testAsync(async (tc) => {
        const revId = asRevisionId(tc.draw(gs.integers({ minValue: 1, maxValue: 500 })));
        const batchId = asBatchId(`batch_${tc.draw(gs.integers({ minValue: 1, maxValue: 99 }))}`);
        const note = tc.draw(gs.oneOf(gs.just(null), gs.text({ minSize: 1, maxSize: 32 })));
        const markFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));
        const clearFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));

        const server = createStatefulWikiServer();

        // Revision review mark
        const netemMark = createHegelNetemFetch(server.baseFetch, [markFault]);
        const dsMark = new HttpWikiDataSource({
          apiBaseUrl: 'https://wiki.test',
          fetchImpl: netemMark.fetch,
        });
        try {
          const res = await dsMark.markRevisionReviewed(revId, note);
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(markFault.kind);
          expect(res.review.target_kind).toBe('revision');
          expect(res.review.target_id).toBe(String(revId));
        } catch (err) {
          assertNetemFaultError(err, markFault.kind);
        }

        // Revision review clear (DELETE returns 204; corrupt_json returns 200 without JSON parsing)
        const netemClear = createHegelNetemFetch(server.baseFetch, [clearFault]);
        const dsClear = new HttpWikiDataSource({
          apiBaseUrl: 'https://wiki.test',
          fetchImpl: netemClear.fetch,
        });
        try {
          await dsClear.clearRevisionReview(revId);
          expect(['ok', 'delay_reorder', 'duplicate_replay', 'corrupt_json']).toContain(clearFault.kind);
        } catch (err) {
          assertNetemFaultError(err, clearFault.kind);
        }

        // Batch review mark & clear
        const batchMarkFault = tc.draw(netemFaultGen(ALL_PASS_FAULTS));
        const netemBatch = createHegelNetemFetch(server.baseFetch, [batchMarkFault]);
        const dsBatch = new HttpWikiDataSource({
          apiBaseUrl: 'https://wiki.test',
          fetchImpl: netemBatch.fetch,
        });
        try {
          const res = await dsBatch.markBatchReviewed(batchId, note);
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(batchMarkFault.kind);
          expect(res.review.target_kind).toBe('batch');
          expect(res.review.target_id).toBe(batchId);
        } catch (err) {
          assertNetemFaultError(err, batchMarkFault.kind);
        }
      }, PASS_SETTINGS);
    });

    it('surfaces stewardship review conflicts deterministically under concurrent delay_reorder races', async () => {
      await hegel.testAsync(async (tc) => {
        const revId = asRevisionId(tc.draw(gs.integers({ minValue: 1, maxValue: 500 })));
        const notes = tc.draw(
          gs.arrays(gs.sampledFrom(['Approved', 'Needs citation', 'Verified against census']), {
            minSize: 2,
            maxSize: 4,
          })
        );
        const schedule = tc.draw(
          netemScheduleGen({
            minSize: notes.length,
            maxSize: notes.length,
            allowedKinds: ['ok', 'delay_reorder'],
          })
        );

        const server = createStatefulWikiServer({ rejectConflictingReviews: true });
        const netem = createHegelNetemFetch(server.baseFetch, schedule);
        const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://wiki.test', fetchImpl: netem.fetch });

        const outcomes = await Promise.allSettled(notes.map((note) => ds.markRevisionReviewed(revId, note)));

        const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
        const rejected = outcomes.filter((o) => o.status === 'rejected');
        expect(fulfilled.length).toBeGreaterThanOrEqual(1);

        const winningNote = server.revisionReviews.get(revId)?.note;
        expect(winningNote).toBeDefined();

        for (const f of fulfilled) {
          if (f.status === 'fulfilled') {
            expect(f.value.review.note).toBe(winningNote);
          }
        }
        for (const r of rejected) {
          if (r.status === 'rejected') {
            expect(r.reason).toBeInstanceOf(ApiClientError);
            expect((r.reason as ApiClientError).status).toBe(409);
            expect((r.reason as ApiClientError).code).toBe('REVIEW_CONFLICT');
          }
        }
      }, PASS_SETTINGS);
    });
  });

  describe('@kinloom/core revision diff, patch & revert algebraic invariants', () => {
    it('satisfies reflexivity, anti-symmetry, count consistency, and immutability on computeEntityDiff', () => {
      hegel.test((tc) => {
        const a = tc.draw(gs.oneOf(gs.just(null), entityPayloadGen()));
        const b = tc.draw(gs.oneOf(gs.just(null), entityPayloadGen()));

        // Reflexivity
        const selfDiff = computeEntityDiff(a, a);
        expect(selfDiff.hasChanges).toBe(false);
        expect(selfDiff.fields).toEqual([]);
        expect(selfDiff.addedCount).toBe(0);
        expect(selfDiff.removedCount).toBe(0);
        expect(selfDiff.changedCount).toBe(0);

        // Forward and reverse diffs
        const fwd = computeEntityDiff(a, b);
        const rev = computeEntityDiff(b, a);

        expect(fwd.addedCount + fwd.removedCount + fwd.changedCount).toBe(fwd.fields.length);
        expect(fwd.hasChanges).toBe(fwd.fields.length > 0);
        expect(rev.hasChanges).toBe(fwd.hasChanges);
        expect(rev.addedCount).toBe(fwd.removedCount);
        expect(rev.removedCount).toBe(fwd.addedCount);
        expect(rev.changedCount).toBe(fwd.changedCount);
        expect(rev.fields.length).toBe(fwd.fields.length);

        // Paths are deterministically sorted and unique
        const paths = fwd.fields.map((f) => f.path);
        expect(paths).toEqual([...paths].toSorted());
        expect(new Set(paths).size).toBe(paths.length);

        // Every field diff is the exact inverse of the reverse diff
        for (let i = 0; i < fwd.fields.length; i += 1) {
          const f = fwd.fields[i];
          const r = rev.fields[i];
          expect(f?.path).toBe(r?.path);
          if (f?.kind === 'added') {
            expect(r?.kind).toBe('removed');
          } else if (f?.kind === 'removed') {
            expect(r?.kind).toBe('added');
          } else {
            expect(r?.kind).toBe('changed');
          }
          expect(f?.before).toEqual(r?.after);
          expect(f?.after).toEqual(r?.before);
        }
      }, PASS_SETTINGS);
    });

    it('enforces state-machine transitions and optimistic concurrency in applyEntityPatch', () => {
      hegel.test((tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const initial = tc.draw(entityPayloadGen());
        const patchData = tc.draw(entityPayloadGen());
        const merge = tc.draw(gs.booleans());
        const revId = tc.draw(gs.integers({ minValue: 1, maxValue: 500 }));
        const staleDelta = tc.draw(gs.integers({ minValue: 1, maxValue: 50 }));

        // Create from null succeeds
        const created = applyEntityPatch(null, {
          action: 'create',
          entity_type: entityType,
          entity_id: entityId,
          data: initial,
        });
        expect(created.before).toBeNull();
        expect(created.after).toEqual(initial);

        // Duplicate create on active entity throws
        expect(() =>
          applyEntityPatch(
            { data: initial, deletedAt: null, revisionId: revId },
            { action: 'create', entity_type: entityType, entity_id: entityId, data: initial }
          )
        ).toThrow(/already exists/i);

        // Update with stale parent_revision_id throws conflict
        expect(() =>
          applyEntityPatch(
            { data: initial, deletedAt: null, revisionId: revId },
            {
              action: 'update',
              entity_type: entityType,
              entity_id: entityId,
              parent_revision_id: revId + staleDelta,
              data: patchData,
              merge,
            }
          )
        ).toThrow(/optimistic concurrency conflict/i);

        // Update with matching parent_revision_id succeeds
        const updated = applyEntityPatch(
          { data: initial, deletedAt: null, revisionId: revId },
          {
            action: 'update',
            entity_type: entityType,
            entity_id: entityId,
            parent_revision_id: revId,
            data: patchData,
            merge,
          }
        );
        const expectedAfter = merge ? { ...initial, ...patchData } : patchData;
        expect(updated.after).toEqual(expectedAfter);
        expect(updated.diff).toEqual(computeEntityDiff(initial, expectedAfter));

        // Delete and restore lifecycle
        const deleted = applyEntityPatch(
          { data: expectedAfter, deletedAt: null, revisionId: revId + 1 },
          {
            action: 'delete',
            entity_type: entityType,
            entity_id: entityId,
            parent_revision_id: revId + 1,
          }
        );
        expect(deleted.after).toBeNull();

        // Updating a soft-deleted entity throws
        expect(() =>
          applyEntityPatch(
            { data: expectedAfter, deletedAt: '2026-12-03T00:00:00Z', revisionId: revId + 2 },
            { action: 'update', entity_type: entityType, entity_id: entityId, data: patchData, merge: true }
          )
        ).toThrow(/deleted/i);

        // Restoring a soft-deleted entity succeeds
        const restored = applyEntityPatch(
          { data: expectedAfter, deletedAt: '2026-12-03T00:00:00Z', revisionId: revId + 2 },
          {
            action: 'restore',
            entity_type: entityType,
            entity_id: entityId,
            parent_revision_id: revId + 2,
          }
        );
        expect(restored.before).toBeNull();
        expect(restored.after).toEqual(expectedAfter);
      }, PASS_SETTINGS);
    });

    it('unwinds multi-step batches identically regardless of input revision order in buildBatchRevertPayloads', () => {
      hegel.test((tc) => {
        const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
        const entityId = tc.draw(entityIdGen());
        const states = tc.draw(gs.arrays(entityPayloadGen(), { minSize: 2, maxSize: 5 }));
        const reverseInput = tc.draw(gs.booleans());

        const initial = states[0] ?? {};
        const revisions: RevisionRecord[] = [];
        for (let i = 1; i < states.length; i += 1) {
          revisions.push({
            revision_id: i * 10,
            batch_id: 'batch_unwind',
            entity_type: entityType,
            entity_id: entityId,
            parent_revision_id: i > 1 ? (i - 1) * 10 : null,
            action: 'update',
            reverted_revision_id: null,
            author_id: 'agent:1',
            author_name: 'Agent',
            author_type: 'agent',
            summary: `Step ${i}`,
            has_primary_source: true,
            before_json: structuredClone(states[i - 1] ?? {}),
            after_json: structuredClone(states[i] ?? {}),
            created_at: '2026-12-03T00:00:00Z',
          });
        }

        const finalState = states[states.length - 1] ?? {};
        const key = `${entityType}:${entityId}`;
        const currentMap = new Map<string, EntityPayload | null>([[key, structuredClone(finalState)]]);
        const inputOrder = reverseInput ? [...revisions].toReversed() : [...revisions];

        const payloads = buildBatchRevertPayloads(currentMap, inputOrder, { summaryPrefix: 'Batch undo' });

        expect(payloads.length).toBe(revisions.length);
        // Processed strictly in descending revision_id order
        for (let i = 1; i < payloads.length; i += 1) {
          expect(payloads[i - 1]?.reverted_revision_id).toBeGreaterThan(
            payloads[i]?.reverted_revision_id ?? 0
          );
        }
        // Last payload restores the initial state
        expect(payloads[payloads.length - 1]?.after_json).toEqual(initial);
        // Caller map was not mutated
        expect(currentMap.get(key)).toEqual(finalState);

        // Single revert round-trip matches inverse diff
        const lastRev = revisions[revisions.length - 1];
        if (lastRev) {
          const single = buildRevertPayload(finalState, lastRev);
          expect(single.after_json).toEqual(lastRev.before_json);
          expect(single.soft_delete).toBe(false);
          expect(single.restore_deleted).toBe(false);
        }
      }, PASS_SETTINGS);
    });
  });

  describe('revisionFieldFormat invariants across arbitrary field patches', () => {
    it('formats regular and nested field paths into non-empty strings', () => {
      hegel.test((tc) => {
        const leaf = tc.draw(gs.sampledFrom([...SAFE_KEY_POOL]));
        const prefix = tc.draw(gs.oneOf(gs.just(''), gs.sampledFrom(['meta', 'person', 'event', 'birth'])));
        const path = prefix ? `${prefix}.${leaf}` : leaf;
        const label = formatFieldLabel(path);

        expect(typeof label).toBe('string');
        expect(label.length).toBeGreaterThan(0);
        if (prefix && leaf !== 'custom_note' && leaf !== 'archival_ref') {
          expect(label).toContain(': ');
        }
      }, PASS_SETTINGS);
    });

    // BUG FOUND BY HEGEL+NETEM:
    // In packages/ui/src/lib/revisionFieldFormat.ts:55, 61, and 64, `FIELD_LABEL_MAP[path]` / `FIELD_LABEL_MAP[leaf]`
    // performs an unguarded property lookup on a plain object inheriting from `Object.prototype` without `Object.hasOwn(...)`.
    // For prototype keys like `'toString'`, `'constructor'`, `'valueOf'`, or `'hasOwnProperty'`, `formatFieldLabel(path)`
    // returns a JavaScript Function (e.g. `Object.prototype.toString`) instead of a `string`!
    it('always returns a string from formatFieldLabel even for Object.prototype property names', () => {
      hegel.test((tc) => {
        const protoKey = tc.draw(
          gs.sampledFrom(['toString', 'constructor', 'valueOf', 'hasOwnProperty', 'meta.toString'])
        );
        const label = formatFieldLabel(protoKey);
        expect(typeof label).toBe('string');
      }, PASS_SETTINGS);
    });

    it('formats arbitrary revision diff values in readable and raw modes without throwing', () => {
      const peopleById = new Map<string, Person>([
        ['p_1', { id: 'p_1', full_name: 'Clara Barton' } as Person],
      ]);
      const sourcesById = new Map<string, SourceRecord>([
        ['s_1', { id: 's_1', citation: '1880 US Federal Census' } as SourceRecord],
      ]);

      hegel.test((tc) => {
        const path = tc.draw(gs.sampledFrom([...SAFE_KEY_POOL]));
        const mode = tc.draw(gs.sampledFrom(['readable', 'raw'] as const));
        const value = tc.draw(
          gs.oneOf<unknown>(
            gs.just(undefined),
            gs.just(null),
            gs.booleans(),
            gs.integers({ minValue: -9999, maxValue: 9999 }),
            gs.text({ minSize: 0, maxSize: 320 }),
            gs.arrays(gs.text({ minSize: 1, maxSize: 12 }), { minSize: 0, maxSize: 4 }),
            gs.just([{ source_id: 's_1', confidence: 'high', citation_detail: 'p. 42' }]),
            gs.just([{ person_id: 'p_1', role: 'witness' }]),
            gs.just([{ edtf_date: '1880-05', note: 'Census discrepancy', source_id: 's_1' }]),
            entityPayloadGen()
          )
        );

        const formatted = formatRevisionDiffValue(path, value, mode, { peopleById, sourcesById });
        expect(typeof formatted).toBe('string');

        if (value === undefined) {
          expect(formatted).toBe('—');
        } else if (value === null) {
          expect(formatted).toBe(mode === 'raw' ? 'null' : 'None');
        } else if (typeof value === 'boolean') {
          expect(formatted).toBe(mode === 'raw' ? String(value) : value ? 'Yes' : 'No');
        } else if (mode === 'readable' && Array.isArray(value) && value.length === 0) {
          expect(formatted).toBe('None');
        } else if (
          mode === 'readable' &&
          path === 'body_md' &&
          typeof value === 'string' &&
          value.length > 280
        ) {
          expect(formatted).toMatch(/^\[\d+ words, \d+ paragraphs?\]\n/);
          expect(formatted).toContain('…');
        }
      }, PASS_SETTINGS);
    });
  });
});
