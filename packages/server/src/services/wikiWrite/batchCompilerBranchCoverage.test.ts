import {
  asRevisionId,
  type BatchSubmission,
  type KinloomSiteConfig,
  type StoredEntityRecord,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { KinloomHttpError } from '../../errors.js';
import { type BatchCompilerDeps, compileBatchSubmissionOps } from './batchCompiler.js';
import type { WikiCommitPipeline } from './commitPipeline.js';

const SITE_CONFIG: KinloomSiteConfig = {
  site: {
    title: 'Test',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_GEDCOM',
    baseUrl: 'https://example.com',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
} as unknown as KinloomSiteConfig;

function makeDeps(
  entities: Record<string, StoredEntityRecord | null> = {},
  withPrefetch = false
): BatchCompilerDeps {
  const repo = {
    getEntity: vi.fn(async (type: string, id: string) => entities[`${type}:${id}`] ?? null),
    getEntitiesBatch: vi.fn(async (keys: Array<{ entityType: string; entityId: string }>) => {
      const m = new Map<string, StoredEntityRecord | null>();
      for (const k of keys) {
        m.set(`${k.entityType}:${k.entityId}`, entities[`${k.entityType}:${k.entityId}`] ?? null);
      }
      return m;
    }),
    getLivingPersonIds: vi.fn(async () => new Set<string>()),
    getHeadRevisionId: vi.fn(async () => asRevisionId(5)),
    ...(withPrefetch
      ? {
          prefetchWriteContext: vi.fn(async (keys: Array<{ entityType: string; entityId: string }>) => {
            const m = new Map<string, StoredEntityRecord | null>();
            for (const k of keys) {
              m.set(`${k.entityType}:${k.entityId}`, entities[`${k.entityType}:${k.entityId}`] ?? null);
            }
            return {
              livingPersonIds: new Set<string>(),
              headRevisionId: asRevisionId(5),
              entities: m,
            };
          }),
        }
      : {}),
  };

  const commitPipeline = {
    buildConflictHttpError: vi.fn(
      async () => new KinloomHttpError(409, 'OPTIMISTIC_CONFLICT', 'Stale parent')
    ),
  } as unknown as WikiCommitPipeline;

  return {
    repository: repo as unknown as BatchCompilerDeps['repository'],
    clock: {
      now: () => new Date('2026-11-28T00:00:00Z'),
      nowIso: () => '2026-11-28T00:00:00Z',
      currentYear: () => 2026,
    },
    siteConfig: SITE_CONFIG,
    commitPipeline,
  };
}

const VALID_PLACE = {
  id: 'pl1',
  slug: 'drenthe',
  name: 'Drenthe',
  full_name: 'Drenthe, Netherlands',
  place_type: 'state',
  parent_id: '',
  lat: 52.8,
  lng: 6.6,
};

describe('batchCompiler behavioral branch coverage', () => {
  it('handles create -> update -> delete -> restore lifecycle within a single batch and via prefetchWriteContext', async () => {
    const deps = makeDeps({}, true);
    const submission: BatchSubmission = {
      batch_id: 'batch-1',
      author_type: 'agent',
      summary: 'addition: Full lifecycle test',
      has_primary_source: true,
      patches: [
        {
          action: 'create',
          entity_type: 'place',
          entity_id: 'pl1',
          data: VALID_PLACE,
          summary: 'Create place',
        },
        {
          action: 'update',
          entity_type: 'place',
          entity_id: 'pl1',
          data: { name: 'Drenthe Province' },
          merge: true,
        },
        { action: 'delete', entity_type: 'place', entity_id: 'pl1' },
        { action: 'restore', entity_type: 'place', entity_id: 'pl1', data: { name: 'Drenthe Restored' } },
      ],
    };

    const compiled = await compileBatchSubmissionOps(deps, submission);
    expect(compiled.operations).toHaveLength(4);
    expect(compiled.operations.map((o) => o.action)).toEqual(['create', 'update', 'delete', 'restore']);
  });

  it('rejects invalid lifecycle transitions, optimistic parent revision conflicts, and malformed submissions', async () => {
    const activeRow: StoredEntityRecord = {
      entity_type: 'place',
      entity_id: 'pl1',
      slug: 'drenthe',
      data: VALID_PLACE,
      current_revision_id: asRevisionId(3),
      has_primary_source: true,
      deleted_at: null,
      updated_at: '2026-11-28T00:00:00Z',
    };
    const deletedRow: StoredEntityRecord = {
      ...activeRow,
      entity_id: 'pl-del',
      deleted_at: '2026-11-27T00:00:00Z',
    };

    const deps = makeDeps({
      'place:pl1': activeRow,
      'place:pl-del': deletedRow,
    });

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b2',
        author_type: 'agent',
        summary: 'addition: Duplicate create check',
        has_primary_source: true,
        patches: [{ action: 'create', entity_type: 'place', entity_id: 'pl1', data: VALID_PLACE }],
      })
    ).rejects.toThrow(/already exists/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b3',
        author_type: 'agent',
        summary: 'fix: Update missing place',
        has_primary_source: true,
        patches: [
          { action: 'update', entity_type: 'place', entity_id: 'missing', data: VALID_PLACE, merge: false },
        ],
      })
    ).rejects.toThrow(/was not found/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b4',
        author_type: 'agent',
        summary: 'fix: Update deleted place',
        has_primary_source: true,
        patches: [
          { action: 'update', entity_type: 'place', entity_id: 'pl-del', data: VALID_PLACE, merge: true },
        ],
      })
    ).rejects.toThrow(/soft-deleted/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b5',
        author_type: 'agent',
        summary: 'fix: Stale parent revision',
        has_primary_source: true,
        patches: [
          {
            action: 'update',
            entity_type: 'place',
            entity_id: 'pl1',
            parent_revision_id: 1,
            data: { name: 'Stale' },
            merge: true,
          },
        ],
      })
    ).rejects.toThrow(/Stale parent/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b6',
        author_type: 'agent',
        summary: 'chore: Delete missing place',
        has_primary_source: true,
        patches: [{ action: 'delete', entity_type: 'place', entity_id: 'missing' }],
      })
    ).rejects.toThrow(/was not found/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b7',
        author_type: 'agent',
        summary: 'chore: Delete already deleted place',
        has_primary_source: true,
        patches: [{ action: 'delete', entity_type: 'place', entity_id: 'pl-del' }],
      })
    ).rejects.toThrow(/already soft-deleted/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b8',
        author_type: 'agent',
        summary: 'fix: Restore missing place',
        has_primary_source: true,
        patches: [{ action: 'restore', entity_type: 'place', entity_id: 'missing' }],
      })
    ).rejects.toThrow(/was not found/);

    await expect(
      compileBatchSubmissionOps(deps, {
        batch_id: 'b9',
        author_type: 'agent',
        summary: 'fix: Restore active place',
        has_primary_source: true,
        patches: [{ action: 'restore', entity_type: 'place', entity_id: 'pl1' }],
      })
    ).rejects.toThrow(/not soft-deleted/);

    await expect(
      compileBatchSubmissionOps(deps, { batch_id: '', summary: 'x', patches: [] } as never)
    ).rejects.toThrow();
  });
});
