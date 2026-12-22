import { asBatchId, asRevisionId, type RevisionBatchMeta, type RevisionRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { KinloomHttpError } from '../errors.js';
import {
  assertValidDigestChangeKind,
  buildRevisionPageEnvelope,
  buildStandaloneRevisionDigestOverrideMeta,
  buildStewardReviewStamp,
  isProjectedPersonLiving,
  mergeRevisionBatchDigestMetadata,
  prepareSlugBatchLookup,
  standaloneRevisionOverrideBatchId,
} from './entityStoreHelpers.js';

function makeBatchMeta(overrides: Partial<RevisionBatchMeta> = {}): RevisionBatchMeta {
  return {
    batch_id: asBatchId('batch_001'),
    batch_group_id: null,
    change_kind: 'research',
    title: 'Initial research batch',
    notes: 'Original notes',
    include_in_digest: true,
    revision_count: 3,
    author_id: 'steward@example.org',
    author_name: 'Alex Garcia',
    author_type: 'human',
    reverted_at: null,
    updated_at: '2026-01-01T00:00:00Z',
    updated_by: 'steward@example.org',
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRevisionRecord(overrides: Partial<RevisionRecord> = {}): RevisionRecord {
  return {
    revision_id: asRevisionId(42),
    batch_id: null,
    entity_type: 'person',
    entity_id: 'per_001',
    parent_revision_id: asRevisionId(41),
    action: 'update',
    reverted_revision_id: null,
    author_id: 'steward@example.org',
    author_name: 'Alex Garcia',
    author_type: 'human',
    summary: 'Updated biography details',
    has_primary_source: true,
    change_kind: null,
    include_in_digest: null,
    before_json: null,
    after_json: null,
    created_at: '2026-02-01T12:00:00Z',
    ...overrides,
  };
}

describe('entityStoreHelpers', () => {
  describe('assertValidDigestChangeKind', () => {
    it('allows undefined and all valid ChangeKind values', () => {
      expect(() => assertValidDigestChangeKind(undefined)).not.toThrow();
      for (const kind of ['addition', 'story', 'research', 'fix', 'chore'] as const) {
        expect(() => assertValidDigestChangeKind(kind)).not.toThrow();
      }
    });

    it('throws KinloomHttpError(400, VALIDATION_ERROR) for invalid values', () => {
      for (const invalid of ['bogus', '', null, 123, true, {}]) {
        let caught: unknown;
        try {
          assertValidDigestChangeKind(invalid);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(KinloomHttpError);
        const httpErr = caught as KinloomHttpError;
        expect(httpErr.status).toBe(400);
        expect(httpErr.code).toBe('VALIDATION_ERROR');
        expect(httpErr.message).toBe(
          'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
        );
      }
    });
  });

  describe('mergeRevisionBatchDigestMetadata', () => {
    it('merges full and partial patches without mutating the existing metadata', () => {
      const existing = makeBatchMeta({
        change_kind: 'research',
        title: 'Old title',
        include_in_digest: true,
      });

      const fullMerged = mergeRevisionBatchDigestMetadata(
        existing,
        {
          change_kind: 'story',
          title: 'New title',
          include_in_digest: false,
        },
        'editor@example.org',
        '2026-03-01T09:00:00Z'
      );

      expect(fullMerged).toEqual({
        ...existing,
        change_kind: 'story',
        title: 'New title',
        include_in_digest: false,
        updated_at: '2026-03-01T09:00:00Z',
        updated_by: 'editor@example.org',
      });
      expect(existing.change_kind).toBe('research');
      expect(existing.title).toBe('Old title');
      expect(existing.include_in_digest).toBe(true);

      const partialMerged = mergeRevisionBatchDigestMetadata(
        existing,
        {},
        'editor@example.org',
        '2026-03-02T09:00:00Z'
      );
      expect(partialMerged).toEqual({
        ...existing,
        updated_at: '2026-03-02T09:00:00Z',
        updated_by: 'editor@example.org',
      });
    });
  });

  describe('standaloneRevisionOverrideBatchId & buildStandaloneRevisionDigestOverrideMeta', () => {
    it('formats standalone override batch IDs as rev_<revisionId>', () => {
      expect(standaloneRevisionOverrideBatchId(asRevisionId(7))).toBe('rev_7');
    });

    it('follows the 5-way change_kind fallback, 120-char summary slice, and 4-way include_in_digest fallback', () => {
      const longSummary = `${'A'.repeat(135)} trailing`;
      const rev = makeRevisionRecord({
        revision_id: asRevisionId(12),
        entity_type: 'person',
        action: 'create',
        summary: longSummary,
        change_kind: null,
        include_in_digest: null,
        created_at: '2026-02-10T10:00:00Z',
      });

      // Fallback 4 (inferLegacyChangeKind -> 'addition') + defaultIncludeInDigest('addition') -> true
      const inferred = buildStandaloneRevisionDigestOverrideMeta({
        revisionId: asRevisionId(12),
        revision: rev,
        existingOverride: null,
        patch: {},
        actorId: 'steward@example.org',
        updatedAt: '2026-02-11T10:00:00Z',
      });
      expect(inferred).toEqual({
        batch_id: 'rev_12',
        batch_group_id: null,
        change_kind: 'addition',
        title: 'A'.repeat(120),
        notes: null,
        include_in_digest: true,
        revision_count: 1,
        author_id: 'steward@example.org',
        author_name: 'Alex Garcia',
        author_type: 'human',
        reverted_at: null,
        updated_at: '2026-02-11T10:00:00Z',
        updated_by: 'steward@example.org',
        created_at: '2026-02-10T10:00:00Z',
      });

      // Fallback 3 (revision.change_kind & revision.include_in_digest)
      const fromRevision = buildStandaloneRevisionDigestOverrideMeta({
        revisionId: asRevisionId(12),
        revision: makeRevisionRecord({
          revision_id: asRevisionId(12),
          change_kind: 'story',
          include_in_digest: false,
          summary: 'Short summary',
        }),
        patch: {},
        actorId: 'steward@example.org',
        updatedAt: '2026-02-11T10:00:00Z',
      });
      expect(fromRevision.change_kind).toBe('story');
      expect(fromRevision.title).toBe('Short summary');
      expect(fromRevision.include_in_digest).toBe(false);

      // Fallback 2 (existingOverride) preserves created_at and reverted_at
      const existingOverride = makeBatchMeta({
        batch_id: asBatchId('rev_12'),
        change_kind: 'research',
        title: 'Existing override title',
        include_in_digest: false,
        reverted_at: '2026-02-10T15:00:00Z',
        created_at: '2026-02-09T08:00:00Z',
      });
      const fromExisting = buildStandaloneRevisionDigestOverrideMeta({
        revisionId: asRevisionId(12),
        revision: rev,
        existingOverride,
        patch: {},
        actorId: 'editor@example.org',
        updatedAt: '2026-02-12T10:00:00Z',
      });
      expect(fromExisting.change_kind).toBe('research');
      expect(fromExisting.title).toBe('Existing override title');
      expect(fromExisting.include_in_digest).toBe(false);
      expect(fromExisting.reverted_at).toBe('2026-02-10T15:00:00Z');
      expect(fromExisting.created_at).toBe('2026-02-09T08:00:00Z');

      // Fallback 1 (explicit patch wins over existingOverride)
      const fromPatch = buildStandaloneRevisionDigestOverrideMeta({
        revisionId: asRevisionId(12),
        revision: rev,
        existingOverride,
        patch: {
          change_kind: 'fix',
          title: 'Patched title',
          include_in_digest: true,
        },
        actorId: 'editor@example.org',
        updatedAt: '2026-02-13T10:00:00Z',
      });
      expect(fromPatch.change_kind).toBe('fix');
      expect(fromPatch.title).toBe('Patched title');
      expect(fromPatch.include_in_digest).toBe(true);
    });
  });

  describe('isProjectedPersonLiving', () => {
    it('evaluates JSON record maps and D1 scalar rows consistently across null and non-string EDTF fields', () => {
      // Explicit living flag (boolean or SQLite 1/0)
      expect(
        isProjectedPersonLiving({ is_living: true, birth_edtf: '1850', death_edtf: '1920' }, undefined, 2026)
      ).toBe(true);
      expect(
        isProjectedPersonLiving({ is_living: 1, birth_edtf: null, death_edtf: null }, undefined, 2026)
      ).toBe(true);
      expect(
        isProjectedPersonLiving({ is_living: 0, birth_edtf: null, death_edtf: null }, undefined, 2026)
      ).toBe(false);

      // Numeric birth_edtf (D1 json_extract numeric coercion) within living cutoff window
      expect(
        isProjectedPersonLiving({ is_living: 0, birth_edtf: 1995, death_edtf: null }, undefined, 2026)
      ).toBe(true);
      // Numeric birth_edtf with numeric death_edtf -> deceased
      expect(
        isProjectedPersonLiving({ is_living: 0, birth_edtf: 1995, death_edtf: 2020 }, undefined, 2026)
      ).toBe(false);

      // Non-string / non-finite EDTF values normalize to '' without throwing
      expect(
        isProjectedPersonLiving(
          { is_living: false, birth_edtf: { year: 1995 }, death_edtf: true },
          undefined,
          2026
        )
      ).toBe(false);
      expect(
        isProjectedPersonLiving(
          { is_living: undefined, birth_edtf: Number.NaN, death_edtf: Number.POSITIVE_INFINITY },
          undefined,
          2026
        )
      ).toBe(false);

      // Respects custom privacyConfig cutoff
      expect(
        isProjectedPersonLiving(
          { is_living: false, birth_edtf: '1930', death_edtf: '' },
          { livingCutoffYears: 100 },
          2026
        )
      ).toBe(true);
      expect(
        isProjectedPersonLiving(
          { is_living: false, birth_edtf: '1930', death_edtf: '' },
          { livingCutoffYears: 80 },
          2026
        )
      ).toBe(false);
    });
  });

  describe('prepareSlugBatchLookup', () => {
    it('returns an empty map and empty key list for empty input', () => {
      const prepared = prepareSlugBatchLookup([]);
      expect(prepared.result.size).toBe(0);
      expect(prepared.uniqueKeys).toEqual([]);
    });

    it('deduplicates keys by composite key, seeds result with null, and preserves first-seen order', () => {
      const prepared = prepareSlugBatchLookup([
        { entityType: 'person', slugOrId: 'sidney-jones' },
        { entityType: 'place', slugOrId: 'sidney-jones' },
        { entityType: 'person', slugOrId: 'sidney-jones' },
        { entityType: 'narrative', slugOrId: 'family-story' },
        { entityType: 'place', slugOrId: 'sidney-jones' },
      ]);

      expect(prepared.uniqueKeys).toEqual([
        { entityType: 'person', slugOrId: 'sidney-jones' },
        { entityType: 'place', slugOrId: 'sidney-jones' },
        { entityType: 'narrative', slugOrId: 'family-story' },
      ]);
      expect(Array.from(prepared.result.entries())).toEqual([
        ['person:sidney-jones', null],
        ['place:sidney-jones', null],
        ['narrative:family-story', null],
      ]);
    });
  });

  describe('buildRevisionPageEnvelope', () => {
    const rev1 = makeRevisionRecord({ revision_id: asRevisionId(10) });
    const rev2 = makeRevisionRecord({ revision_id: asRevisionId(9) });
    const rev3 = makeRevisionRecord({ revision_id: asRevisionId(8) });

    it('returns null next_cursor for empty, under-limit, and exact-limit pages', () => {
      expect(buildRevisionPageEnvelope([], 2)).toEqual({ items: [], next_cursor: null });
      expect(buildRevisionPageEnvelope([rev1], 2)).toEqual({ items: [rev1], next_cursor: null });
      expect(buildRevisionPageEnvelope([rev1, rev2], 2)).toEqual({
        items: [rev1, rev2],
        next_cursor: null,
      });
    });

    it('slices to limit and computes next_cursor when more than limit rows exist', () => {
      expect(buildRevisionPageEnvelope([rev1, rev2, rev3], 2)).toEqual({
        items: [rev1, rev2],
        next_cursor: asRevisionId(9),
      });
    });

    it('returns empty items and null next_cursor when limit is 0', () => {
      expect(buildRevisionPageEnvelope([rev1], 0)).toEqual({
        items: [],
        next_cursor: null,
      });
    });

    it('maps only sliced rows when a row mapper is provided', () => {
      const mappedIds: number[] = [];
      const page = buildRevisionPageEnvelope([{ id: 10 }, { id: 9 }, { id: 8 }], 2, (raw) => {
        mappedIds.push(raw.id);
        return makeRevisionRecord({ revision_id: asRevisionId(raw.id) });
      });

      expect(mappedIds).toEqual([10, 9]);
      expect(page.items.map((item) => item.revision_id)).toEqual([asRevisionId(10), asRevisionId(9)]);
      expect(page.next_cursor).toBe(asRevisionId(9));
    });
  });

  describe('buildStewardReviewStamp', () => {
    it('constructs the exact 6-field StewardReviewStamp with string and null notes', () => {
      const withNote = buildStewardReviewStamp({
        target_kind: 'revision',
        target_id: '42',
        reviewer_id: 'steward@example.org',
        reviewer_name: 'Alex Garcia',
        note: 'Verified against census record',
        reviewed_at: '2026-03-10T12:00:00Z',
      });
      expect(withNote).toEqual({
        target_kind: 'revision',
        target_id: '42',
        reviewer_id: 'steward@example.org',
        reviewer_name: 'Alex Garcia',
        note: 'Verified against census record',
        reviewed_at: '2026-03-10T12:00:00Z',
      });
      expect(Object.keys(withNote)).toHaveLength(6);

      const withoutNote = buildStewardReviewStamp({
        target_kind: 'batch',
        target_id: 'batch_001',
        reviewer_id: 'steward@example.org',
        reviewer_name: 'Alex Garcia',
        note: null,
        reviewed_at: '2026-03-10T12:05:00Z',
      });
      expect(withoutNote.note).toBeNull();
      expect(Object.keys(withoutNote)).toHaveLength(6);
    });
  });
});
