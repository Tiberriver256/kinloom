import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildRevertPayload, computeEntityDiff } from './revisions.js';
import {
  AgentTokenScopeSchema,
  ApiErrorEnvelopeSchema,
  BatchSubmissionSchema,
  deriveKinshipEdgeId,
  ENTITY_SCHEMA_BY_TYPE,
  EntityWriteInputSchema,
  OptimisticConflictErrorSchema,
  parseEntityPayload,
  RevisionRecordSchema,
} from './schemas/revisions.js';

describe('revision diff and revert engine', () => {
  it('computes nested field diffs across added, removed, and changed keys', () => {
    const before = {
      id: 'per_1',
      full_name: 'Arthur Alder',
      birth_edtf: '1850',
      meta: { verified: false, note: 'draft' },
    };
    const after = {
      id: 'per_1',
      full_name: 'Arthur W. Alder',
      death_edtf: '1922',
      meta: { verified: true, note: 'draft' },
    };

    const diff = computeEntityDiff(before, after);
    expect(diff.hasChanges).toBe(true);
    expect(diff.addedCount).toBe(1);
    expect(diff.removedCount).toBe(1);
    expect(diff.changedCount).toBe(2);
    expect(diff.fields.map((f) => `${f.kind}:${f.path}`)).toEqual([
      'removed:birth_edtf',
      'added:death_edtf',
      'changed:full_name',
      'changed:meta.verified',
    ]);
  });

  it('validates typed entity payloads, kinship edge IDs, and Phase 3 API schemas', () => {
    expect(Object.keys(ENTITY_SCHEMA_BY_TYPE).toSorted()).toEqual([
      'event',
      'kinship_edge',
      'media',
      'narrative',
      'person',
      'place',
      'source',
    ]);

    const parsedSource = parseEntityPayload('source', {
      id: 'src_1',
      citation: '1880 Census',
      source_type: 'census',
    });
    expect(parsedSource.citation).toBe('1880 Census');
    expect(() => parseEntityPayload('place', { id: 'plc_bad', lat: 999 })).toThrow();

    expect(deriveKinshipEdgeId({ from: 'per_a', relation: 'parent', to: 'per_b' })).toBe(
      'per_a:parent:per_b'
    );

    expect(AgentTokenScopeSchema.parse('write_batch')).toBe('write_batch');
    expect(AgentTokenScopeSchema.parse('read_backup')).toBe('read_backup');
    expect(() => AgentTokenScopeSchema.parse('admin')).toThrow();

    const conflict = OptimisticConflictErrorSchema.parse({
      entity_type: 'person',
      entity_id: 'per_1',
      expected_parent_revision_id: 4,
      server_revision_id: 5,
      server_entity: { id: 'per_1' },
      server_deleted_at: null,
      last_author_name: 'Editor',
      last_updated_at: '2026-11-24T00:00:00Z',
      diff: { fields: [], addedCount: 0, removedCount: 0, changedCount: 0, hasChanges: false },
    });
    expect(conflict.kind).toBe('conflict');

    const envelope = ApiErrorEnvelopeSchema.parse({
      error: { code: 'OPTIMISTIC_CONFLICT', message: 'Conflict detected', details: conflict },
    });
    expect(envelope.error.code).toBe('OPTIMISTIC_CONFLICT');

    const writeInput = EntityWriteInputSchema.parse({
      data: { id: 'per_1' },
      expected_parent_revision_id: 5,
      summary: '  Update birth year  ',
      has_primary_source: true,
    });
    expect(writeInput.summary).toBe('Update birth year');
    expect(() =>
      EntityWriteInputSchema.parse({
        data: {},
        summary: '  x ',
        has_primary_source: false,
      })
    ).toThrow();
  });

  it('builds Wikipedia-style non-destructive revert payloads and validates batch submissions', () => {
    const rev2 = RevisionRecordSchema.parse({
      revision_id: 11,
      batch_id: 'batch_001',
      entity_type: 'person',
      entity_id: 'per_1',
      parent_revision_id: 10,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'agent_token_1',
      author_name: 'Research Agent',
      author_type: 'agent',
      summary: 'Add death year from burial record',
      has_primary_source: true,
      before_json: { id: 'per_1', birth_edtf: '1851' },
      after_json: { id: 'per_1', birth_edtf: '1851', death_edtf: '1922' },
      created_at: '2026-11-24T12:01:00Z',
    });

    const singleRevert = buildRevertPayload(rev2.after_json, rev2);
    expect(singleRevert.action).toBe('revert');
    expect(singleRevert.reverted_revision_id).toBe(11);
    expect(singleRevert.after_json).toEqual({ id: 'per_1', birth_edtf: '1851' });

    const validBatch = BatchSubmissionSchema.parse({
      batch_id: 'batch_002',
      summary: 'Attach census records',
      patches: [
        {
          action: 'update',
          entity_type: 'person',
          entity_id: 'per_1',
          data: { birth_edtf: '1850-03-14' },
        },
      ],
    });
    expect(validBatch.author_type).toBe('agent');
    expect(validBatch.patches).toHaveLength(1);
  });

  it('property: reverting an update revision restores exact original snapshot', async () => {
    const payloadArb = fc.dictionary(
      fc.stringMatching(/^[a-z][a-z_]{1,9}$/),
      fc.oneof(fc.string({ maxLength: 20 }), fc.integer({ min: 0, max: 3000 }), fc.boolean()),
      { minKeys: 1, maxKeys: 6 }
    );

    await fc.assert(
      fc.property(payloadArb, payloadArb, (initial, patchData) => {
        const merged = { ...structuredClone(initial), ...structuredClone(patchData) };
        const rev = RevisionRecordSchema.parse({
          revision_id: 42,
          entity_type: 'person',
          entity_id: 'per_prop',
          action: 'update',
          author_id: 'editor@example.com',
          author_name: 'Editor',
          author_type: 'human',
          summary: 'Property edit',
          has_primary_source: true,
          before_json: initial,
          after_json: merged,
          created_at: '2026-11-24T00:00:00Z',
        });
        const reverted = buildRevertPayload(merged, rev);
        expect(reverted.after_json).toEqual(initial);
      }),
      { numRuns: 60 }
    );
  });
});
