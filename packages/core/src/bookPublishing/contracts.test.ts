import { describe, expect, it } from 'vitest';
import type { ArchiveBundle } from '../schemas/index.js';
import { computeBookContentHash } from './contentHash.js';
import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_PUBLISHED_ARTIFACT_FORMATS,
  BOOK_PUBLISHED_ARTIFACT_KINDS,
  BOOK_TYPST_ENGINE_VERSION,
  BookBackendScheduleUpdateSchema,
  BookPublishedManifestSchema,
  EPUB_COVER_HEIGHT_PX,
  EPUB_COVER_WIDTH_PX,
  EPUB_DEFAULT_MAX_BYTES,
  EPUB_IMAGE_MAX_BYTES,
  EPUB_IMAGE_MAX_EDGE_PX,
  EPUB_KINDLE_HARD_CAP_BYTES,
  EPUB_TARGET_BYTES,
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
    expect(BOOK_TYPST_ENGINE_VERSION).toBe('2.3.4');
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

  it('exports canonical Kindle-safe EPUB byte budgets and preserves backward compatibility for published manifests', () => {
    expect(EPUB_KINDLE_HARD_CAP_BYTES).toBe(50_000_000);
    expect(EPUB_DEFAULT_MAX_BYTES).toBe(45 * 1024 * 1024);
    expect(EPUB_TARGET_BYTES).toBe(42 * 1024 * 1024);
    expect(EPUB_TARGET_BYTES).toBeLessThan(EPUB_DEFAULT_MAX_BYTES);
    expect(EPUB_DEFAULT_MAX_BYTES).toBeLessThan(EPUB_KINDLE_HARD_CAP_BYTES);
    expect(EPUB_COVER_WIDTH_PX).toBe(1000);
    expect(EPUB_COVER_HEIGHT_PX).toBe(1600);
    expect(EPUB_IMAGE_MAX_EDGE_PX).toBe(1200);
    expect(EPUB_IMAGE_MAX_BYTES).toBe(1_572_864);
    expect(BOOK_PUBLISHED_ARTIFACT_FORMATS).toContain('epub-bundle');
    expect(BOOK_PUBLISHED_ARTIFACT_KINDS).toContain('epub-bundle');

    // Legacy R2 manifest containing only PDFs and a single monolithic EPUB parses unchanged.
    const legacyManifest = BookPublishedManifestSchema.parse({
      contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      engineVersion: BOOK_TYPST_ENGINE_VERSION,
      irSchemaVersion: BOOK_IR_SCHEMA_VERSION,
      edition: 'public',
      publishedAt: '2026-12-19T00:00:00Z',
      publishedBy: 'github-actions',
      backendKind: 'github-actions',
      totalPeople: 42,
      totalVolumes: 2,
      artifacts: [
        {
          artifactId: 'portrait-pdf-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Volume I',
          filename: 'book-portrait-v1.pdf',
          contentType: 'application/pdf',
          byteLength: 18_400_000,
          pageCount: 210,
          sha256: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          r2Key: 'plugins/book-publishing/prebuilt/abc/book-portrait-v1.pdf',
        },
        {
          artifactId: 'epub-complete',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'The Example Family Archive',
          filename: 'book.epub',
          contentType: 'application/epub+zip',
          byteLength: 31_000_000,
          sha256: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          r2Key: 'plugins/book-publishing/prebuilt/abc/book.epub',
        },
      ],
    });
    expect(legacyManifest.artifacts).toHaveLength(2);
    expect(legacyManifest.epubTotalVolumes).toBeUndefined();

    // Multi-volume EPUB + single-file `.zip` box-set manifest parses with additive metadata.
    const multiVolManifest = BookPublishedManifestSchema.parse({
      ...legacyManifest,
      epubTotalVolumes: 2,
      artifacts: [
        ...legacyManifest.artifacts,
        {
          artifactId: 'epub-vol-1',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'The Example Family Archive — Volume 1 of 2',
          filename: 'example-family-vol-01.epub',
          contentType: 'application/epub+zip',
          byteLength: 38_000_000,
          kindleCompatible: true,
          sha256: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
          r2Key: 'plugins/book-publishing/prebuilt/abc/example-family-vol-01.epub',
        },
        {
          artifactId: 'epub-bundle-zip',
          format: 'epub-bundle',
          kind: 'epub-bundle',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Complete EPUB Box Set (2 Volumes)',
          filename: 'example-family-epub-volumes.zip',
          contentType: 'application/zip',
          byteLength: 74_500_000,
          epubVolumeCount: 2,
          kindleCompatible: true,
          sha256: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
          r2Key: 'plugins/book-publishing/prebuilt/abc/example-family-epub-volumes.zip',
        },
      ],
    });
    expect(multiVolManifest.epubTotalVolumes).toBe(2);
    expect(multiVolManifest.artifacts[3]?.format).toBe('epub-bundle');
    expect(multiVolManifest.artifacts[3]?.kind).toBe('epub-bundle');
    expect(multiVolManifest.artifacts[3]?.epubVolumeCount).toBe(2);
    expect(multiVolManifest.artifacts[3]?.kindleCompatible).toBe(true);
  });
});
