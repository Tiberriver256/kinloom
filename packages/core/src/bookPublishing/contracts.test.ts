import { describe, expect, it } from 'vitest';
import type { ArchiveBundle } from '../schemas/index.js';
import { computeBookContentHash } from './contentHash.js';
import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  BookBackendScheduleUpdateSchema,
  evaluateBookBackendChangeCheck,
} from './contracts.js';

function makeMinimalBundle(overrides: Record<string, unknown> = {}): ArchiveBundle {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-09T00:00:00Z',
    site: {
      title: 'Test Family Archive',
      familyName: 'Test',
      mode: 'public',
    },
    people: {},
    events: {},
    places: {},
    sources: {},
    media: {},
    narratives: {},
    kinship: {
      parentsByPerson: {},
      childrenByPerson: {},
      spousesByPerson: {},
    },
    ...overrides,
  } as unknown as ArchiveBundle;
}

describe('bookPublishing contracts & deterministic content hashing', () => {
  it('computes identical SHA-256 content hashes regardless of volatile generatedAt timestamps or key order', async () => {
    const a = makeMinimalBundle({
      generatedAt: '2026-01-01T00:00:00Z',
      people: {
        p1: { id: 'p1', name: { given: 'Ada', surname: 'Lovelace' }, living: false },
      } as unknown as ArchiveBundle['people'],
    });
    const b = makeMinimalBundle({
      generatedAt: '2026-12-09T12:00:00Z',
      people: {
        p1: { living: false, id: 'p1', name: { surname: 'Lovelace', given: 'Ada' } },
      } as unknown as ArchiveBundle['people'],
    });

    const hashA = await computeBookContentHash(a, { edition: 'public' });
    const hashB = await computeBookContentHash(b, { edition: 'public' });

    expect(hashA).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });

  it('changes content hash whenever archive data, edition, or engine version changes', async () => {
    const base = makeMinimalBundle();
    const hBase = await computeBookContentHash(base, { edition: 'public' });
    const hPrivate = await computeBookContentHash(base, { edition: 'private' });
    const hEngine = await computeBookContentHash(base, {
      edition: 'public',
      engineVersion: '2.1.0',
    });
    const hChanged = await computeBookContentHash(
      makeMinimalBundle({
        people: {
          p1: { id: 'p1', name: { given: 'Grace', surname: 'Hopper' }, living: false },
        } as unknown as ArchiveBundle['people'],
      }),
      { edition: 'public' }
    );

    expect(new Set([hBase, hPrivate, hEngine, hChanged]).size).toBe(4);
  });

  it('evaluates change checks accurately for never-published, content drift, engine drift, forced, and up-to-date states', () => {
    const baseCtx = {
      currentContentHash: 'sha256:aaa',
      publishedContentHash: 'sha256:aaa',
      engineVersion: BOOK_TYPST_ENGINE_VERSION,
      publishedEngineVersion: BOOK_TYPST_ENGINE_VERSION,
      nowIso: '2026-12-09T12:00:00Z',
    };

    expect(evaluateBookBackendChangeCheck(baseCtx)).toMatchObject({
      needsRebuild: false,
      reason: 'up_to_date',
    });
    expect(evaluateBookBackendChangeCheck(baseCtx, true)).toMatchObject({
      needsRebuild: true,
      reason: 'forced',
    });
    expect(evaluateBookBackendChangeCheck({ ...baseCtx, publishedContentHash: null })).toMatchObject({
      needsRebuild: true,
      reason: 'never_published',
    });
    expect(evaluateBookBackendChangeCheck({ ...baseCtx, publishedContentHash: 'sha256:bbb' })).toMatchObject({
      needsRebuild: true,
      reason: 'content_changed',
    });
    expect(evaluateBookBackendChangeCheck({ ...baseCtx, publishedEngineVersion: '1.0.0' })).toMatchObject({
      needsRebuild: true,
      reason: 'engine_updated',
    });
    expect(evaluateBookBackendChangeCheck({ ...baseCtx, publishedEngineVersion: '2.2.0' })).toMatchObject({
      needsRebuild: true,
      reason: 'engine_updated',
    });
    expect(BOOK_TYPST_ENGINE_VERSION).toBe('2.3.0');
    expect(BOOK_IR_SCHEMA_VERSION).toBe('2.1.0');
  });

  it('validates 5-field POSIX cron expressions strictly in schedule updates', () => {
    expect(BookBackendScheduleUpdateSchema.parse({ enabled: true, cron: '0 6 * * *' })).toMatchObject({
      enabled: true,
      cron: '0 6 * * *',
      timezone: 'UTC',
    });

    expect(() => BookBackendScheduleUpdateSchema.parse({ enabled: true, cron: '0 6 * *' })).toThrow();
    expect(() =>
      BookBackendScheduleUpdateSchema.parse({ enabled: true, cron: '0 6 * * * ; rm -rf /' })
    ).toThrow();
  });
});
