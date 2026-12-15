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

  it('matches the reference canonicalizeValue + JSON.stringify SHA-256 digest byte-for-byte across edge cases', async () => {
    const encoder = new TextEncoder();
    function referenceCanonicalize(value: unknown): unknown {
      if (value === null || value === undefined) {
        return null;
      }
      if (Array.isArray(value)) {
        return value.map((item) => referenceCanonicalize(item));
      }
      if (typeof value === 'object') {
        const entries = Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        const out: Record<string, unknown> = {};
        for (const [k, v] of entries) {
          out[k] = referenceCanonicalize(v);
        }
        return out;
      }
      return value;
    }
    async function referenceHash(
      bundle: ArchiveBundle,
      options: {
        edition?: 'public' | 'private';
        engineVersion?: string;
        irSchemaVersion?: string;
        title?: string;
        subtitle?: string;
        dedication?: string;
      } = {}
    ): Promise<string> {
      const payload = referenceCanonicalize({
        irSchemaVersion: options.irSchemaVersion ?? BOOK_IR_SCHEMA_VERSION,
        engineVersion: options.engineVersion ?? BOOK_TYPST_ENGINE_VERSION,
        edition: options.edition ?? 'public',
        title: options.title ?? null,
        subtitle: options.subtitle ?? null,
        dedication: options.dedication ?? null,
        people: bundle.people,
        events: bundle.events,
        places: bundle.places,
        sources: bundle.sources,
        media: bundle.media,
        narratives: bundle.narratives,
        kinship: bundle.kinship,
      });
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(payload)));
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      return `sha256:${hex}`;
    }

    const complexBundle = makeMinimalBundle({
      people: {
        p_zeta: {
          zKey: 'last',
          aKey: 'first',
          omitted: undefined,
          nullable: null,
          numbers: [0, -0, 42, -3.14, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
          flags: [true, false, null, undefined],
          escapes: 'Line 1\nLine 2\t"quoted" \\backslash\\ \b\f\r \u0000\u001f café — 日本語',
          nested: {
            'key"with\\quote': { inner: [1, undefined, { b: 2, a: 1, skip: undefined }] },
            '': 'empty-key',
          },
        },
        p_alpha: {
          id: 'p_alpha',
          emptyObj: {},
          emptyArr: [],
        },
      } as unknown as ArchiveBundle['people'],
      narratives: {
        n1: {
          title: 'Story "A" \\ Section 1',
          body: 'Paragraph 1\r\nParagraph 2 — synthetic fixture for Sidney Jones.',
          tags: ['alpha', undefined, null, 'beta'],
        },
      } as unknown as ArchiveBundle['narratives'],
    });

    const reorderedBundle = makeMinimalBundle({
      people: {
        p_alpha: {
          emptyArr: [],
          emptyObj: {},
          id: 'p_alpha',
        },
        p_zeta: {
          nested: {
            '': 'empty-key',
            'key"with\\quote': { inner: [1, undefined, { a: 1, b: 2 }] },
          },
          escapes: 'Line 1\nLine 2\t"quoted" \\backslash\\ \b\f\r \u0000\u001f café — 日本語',
          flags: [true, false, null, undefined],
          numbers: [0, -0, 42, -3.14, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
          nullable: null,
          aKey: 'first',
          zKey: 'last',
        },
      } as unknown as ArchiveBundle['people'],
      narratives: {
        n1: {
          tags: ['alpha', undefined, null, 'beta'],
          body: 'Paragraph 1\r\nParagraph 2 — synthetic fixture for Sidney Jones.',
          title: 'Story "A" \\ Section 1',
        },
      } as unknown as ArchiveBundle['narratives'],
    });

    const opts = {
      edition: 'private' as const,
      title: 'Alder "Heritage" — Vol. 1',
      subtitle: 'Line A\nLine B',
      dedication: 'For future generations',
    };

    const actual = await computeBookContentHash(complexBundle, opts);
    const expected = await referenceHash(complexBundle, opts);
    const actualReordered = await computeBookContentHash(reorderedBundle, opts);

    expect(actual).toBe(expected);
    expect(actualReordered).toBe(expected);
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
    expect(evaluateBookBackendChangeCheck({ ...baseCtx, publishedEngineVersion: '2.3.0' })).toMatchObject({
      needsRebuild: true,
      reason: 'engine_updated',
    });
    expect(BOOK_TYPST_ENGINE_VERSION).toBe('2.3.1');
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
