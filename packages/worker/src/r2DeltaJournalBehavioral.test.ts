import {
  type ArchiveBundle,
  type ArchiveRawSnapshot,
  asRevisionId,
  type RevisionRecord,
  toEntityPayload,
} from '@kinloom/core';
import { BundleReadService, FixedClock, readStreamToBytes } from '@kinloom/server';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '@kinloom/server/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  coalesceDeltaMutations,
  computeSiteConfigHash,
  R2IncrementalPatchBundleCache,
  stringifyArchiveBundleFast,
  stringifyArchiveBundleJson,
  stringifyArchiveBundleWithBytes,
  utf8ByteLengthFast,
} from './adapters/r2BundleCache.js';
import type { R2Bucket, R2Object, R2ObjectBody, R2PutOptions } from './types.js';

interface MemoryR2Entry {
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  customMetadata?: Record<string, string>;
}

function createMemoryR2Bucket(): {
  bucket: R2Bucket;
  entries: Map<string, MemoryR2Entry>;
  cloneColdView(): R2Bucket;
} {
  const entries = new Map<string, MemoryR2Entry>();
  let etagCounter = 0;

  const makeView = (): R2Bucket => ({
    async head(key: string): Promise<R2Object | null> {
      const e = entries.get(key);
      if (!e) {
        return null;
      }
      return {
        key,
        size: e.bytes.byteLength,
        etag: e.etag,
        uploaded: e.uploaded,
        ...(e.customMetadata !== undefined ? { customMetadata: e.customMetadata } : {}),
      };
    },
    async get(key: string): Promise<R2ObjectBody | null> {
      const e = entries.get(key);
      if (!e) {
        return null;
      }
      const bytes = e.bytes;
      return {
        key,
        size: bytes.byteLength,
        etag: e.etag,
        uploaded: e.uploaded,
        ...(e.customMetadata !== undefined ? { customMetadata: e.customMetadata } : {}),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        bodyUsed: false,
        async arrayBuffer() {
          return bytes.slice().buffer;
        },
        async text() {
          return new TextDecoder().decode(bytes);
        },
      };
    },
    async put(key: string, value, options?: R2PutOptions): Promise<R2Object | null> {
      const existing = entries.get(key);
      const cond = options?.onlyIf;
      if (cond && !(cond instanceof Headers)) {
        if (cond.etagMatches !== undefined && existing?.etag !== cond.etagMatches) {
          return null;
        }
        if (cond.etagDoesNotMatch === '*' && existing !== undefined) {
          return null;
        }
      }
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(0);
      etagCounter += 1;
      const entry: MemoryR2Entry = {
        bytes,
        etag: `mem-etag-${etagCounter}`,
        uploaded: new Date('2026-11-27T12:00:00.000Z'),
        ...(options?.customMetadata !== undefined ? { customMetadata: options.customMetadata } : {}),
      };
      entries.set(key, entry);
      return {
        key,
        size: bytes.byteLength,
        etag: entry.etag,
        uploaded: entry.uploaded,
        ...(entry.customMetadata !== undefined ? { customMetadata: entry.customMetadata } : {}),
      };
    },
    async delete(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        entries.delete(k);
      }
    },
  });

  return {
    bucket: makeView(),
    entries,
    cloneColdView: () => makeView(),
  };
}

describe('R2IncrementalPatchBundleCache delta journal & coalescing behavioral suite', () => {
  it('computes exact UTF-8 byte lengths across ASCII, 2-byte, 3-byte, and surrogate-pair Astral code points', () => {
    for (const sample of ['', 'Alder 1850', 'é—ˈal.dər', '📜 Alder–Mercer Folio 𝌆']) {
      expect(utf8ByteLengthFast(sample)).toBe(new TextEncoder().encode(sample).byteLength);
    }
  });

  it('replays coalesced delta journals across cold isolates, compacts at cap, and self-heals on missing or corrupted base', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-11-27T12:00:00.000Z');
    const mem = createMemoryR2Bucket();

    const warmCache = new R2IncrementalPatchBundleCache({
      bucket: mem.bucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 128, // Exercise delta journal on compact synthetic archive
      maxDeltaMutations: 3,
    });

    const p1 = createSyntheticHistoricalPerson({
      id: 'per_alder_1',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
    });
    const initialSnapshot: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: p1.id,
          slug: p1.slug,
          data: toEntityPayload(p1),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    };

    const built = await warmCache.rebuildAndStore(initialSnapshot);
    expect(built.revision_id).toBe(asRevisionId(1));
    expect(mem.entries.has('compiled/archive.json.base')).toBe(true);

    // 1. Apply two sequential updates to per_alder_1 + create & delete ephemeral per_mercer_temp (coalescing!)
    const p1Updated = { ...p1, full_name: 'Arthur W. Alder' };
    const pTemp = createSyntheticHistoricalPerson({
      id: 'per_mercer_temp',
      slug: 'temp-mercer',
      full_name: 'Temp Mercer',
    });
    const rev2: RevisionRecord = {
      revision_id: asRevisionId(2),
      batch_id: null,
      entity_type: 'person',
      entity_id: p1.id,
      parent_revision_id: 1,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'editor@example.test',
      author_name: 'Editor Alder',
      author_type: 'human',
      summary: 'Update Arthur middle initial',
      has_primary_source: true,
      before_json: toEntityPayload(p1),
      after_json: toEntityPayload(p1Updated),
      created_at: clock.nowIso(),
    };
    const rev3CreateTemp: RevisionRecord = {
      ...rev2,
      revision_id: asRevisionId(3),
      entity_id: pTemp.id,
      parent_revision_id: null,
      action: 'create',
      summary: 'Create ephemeral Mercer',
      before_json: null,
      after_json: toEntityPayload(pTemp),
    };
    const rev4DeleteTemp: RevisionRecord = {
      ...rev2,
      revision_id: asRevisionId(4),
      entity_id: pTemp.id,
      parent_revision_id: 3,
      action: 'delete',
      summary: 'Delete ephemeral Mercer',
      before_json: toEntityPayload(pTemp),
      after_json: null,
    };

    expect(coalesceDeltaMutations([rev3CreateTemp], [rev4DeleteTemp])).toHaveLength(1);

    const deltaApplied = await warmCache.tryApplyMutationsFromMemo([rev2, rev3CreateTemp, rev4DeleteTemp]);
    expect(deltaApplied?.revision_id).toBe(asRevisionId(4));

    // 2. Cold isolate (no in-memory memo) replays `.base` + delta journal accurately and supports 304 ETag
    const coldBucket = mem.cloneColdView();
    const coldCache = new R2IncrementalPatchBundleCache({
      bucket: coldBucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
      maxDeltaMutations: 3,
    });

    const coldNotMod = await coldCache.getCached(deltaApplied?.etag ?? null);
    expect(coldNotMod).toEqual({ status: 'not_modified', etag: deltaApplied?.etag });

    const coldHit = await coldCache.getCached(null);
    expect(coldHit.status).toBe('hit');
    if (coldHit.status === 'hit') {
      expect(coldHit.object.revision_id).toBe(asRevisionId(4));
      const decoded = JSON.parse(
        new TextDecoder().decode(await readStreamToBytes(coldHit.object.body as ReadableStream<Uint8Array>))
      ) as ArchiveBundle;
      expect(decoded.meta.max_revision_id).toBe(4);
      expect(decoded.people.map((p) => p.full_name)).toEqual(['Arthur W. Alder']);
    }

    // 3. Exceeding maxDeltaMutations=3 compacts full snapshot into `.base` and resets delta mutations
    const extraPeopleMutations: RevisionRecord[] = [1, 2, 3, 4].map((idx) => {
      const pExtra = createSyntheticHistoricalPerson({
        id: `per_alder_extra_${idx}`,
        slug: `extra-alder-${idx}`,
        full_name: `Extra Alder ${idx}`,
      });
      return {
        ...rev2,
        revision_id: asRevisionId(4 + idx),
        entity_id: pExtra.id,
        parent_revision_id: null,
        action: 'create' as const,
        before_json: null,
        after_json: toEntityPayload(pExtra),
      };
    });
    const compacted = await coldCache.tryApplyMutationsFromMemo(extraPeopleMutations);
    expect(compacted?.revision_id).toBe(asRevisionId(8));

    const verifyCompactedCold = new R2IncrementalPatchBundleCache({
      bucket: mem.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    const afterCompactionHit = await verifyCompactedCold.getCached(null);
    expect(afterCompactionHit.status).toBe('hit');
    if (afterCompactionHit.status === 'hit') {
      const payload =
        afterCompactionHit.object.parsedBundle ??
        (JSON.parse(await new Response(afterCompactionHit.object.body).text()) as {
          people: unknown[];
        });
      expect(payload.people).toHaveLength(1 + extraPeopleMutations.length);
    }

    // 4. Corrupted delta JSON or missing `.base` returns `{ status: 'miss' }` so read service self-heals
    const currentHead = mem.entries.get('compiled/archive.json');
    if (currentHead) {
      mem.entries.set('compiled/archive.json', {
        ...currentHead,
        bytes: new TextEncoder().encode('{invalid-json'),
      });
    }
    const corruptedCache = new R2IncrementalPatchBundleCache({
      bucket: mem.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    expect((await corruptedCache.getCached(null)).status).toBe('miss');

    await mem.bucket.delete('compiled/archive.json.base');
    const missingBaseCache = new R2IncrementalPatchBundleCache({
      bucket: mem.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    expect((await missingBaseCache.getCached(null)).status).toBe('miss');
  });

  it('handles inline-to-delta threshold crossing, maxDeltaBytes compaction, concurrent ETag conflicts, and fresher-revision wins', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-11-27T12:00:00.000Z');
    const mem = createMemoryR2Bucket();

    const p1 = createSyntheticHistoricalPerson({
      id: 'per_alder_inline',
      slug: 'arthur-alder-inline',
      full_name: 'Arthur Alder',
    });
    const baseSnap: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: p1.id,
          slug: p1.slug,
          data: toEntityPayload(p1),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    };

    // Start just above initial serialized size so rev 1 stays inline, then rev 2 crosses deltaThresholdBytes
    const probeCache = new R2IncrementalPatchBundleCache({
      bucket: mem.bucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 1_000_000,
    });
    const initialBuilt = await probeCache.rebuildAndStore(baseSnap);
    const threshold = initialBuilt.byteLength + 20;

    const mem2 = createMemoryR2Bucket();
    const crossingCache = new R2IncrementalPatchBundleCache({
      bucket: mem2.bucket,
      siteConfig,
      clock,
      deltaThresholdBytes: threshold,
      maxDeltaBytes: 120, // force maxDeltaBytes compaction on next delta write
    });
    await crossingCache.rebuildAndStore(baseSnap);
    expect(mem2.entries.has('compiled/archive.json.base')).toBe(false);

    const p2 = createSyntheticHistoricalPerson({
      id: 'per_mercer_cross',
      slug: 'clara-mercer-cross',
      full_name: 'Clara Mercer of Ottawa County',
    });
    const rev2: RevisionRecord = {
      revision_id: asRevisionId(2),
      batch_id: null,
      entity_type: 'person',
      entity_id: p2.id,
      parent_revision_id: null,
      action: 'create',
      reverted_revision_id: null,
      author_id: 'editor@example.test',
      author_name: 'Editor Alder',
      author_type: 'human',
      summary: 'Cross delta threshold from inline memo',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload(p2),
      created_at: clock.nowIso(),
    };

    const crossed = await crossingCache.tryApplyMutationsFromMemo([rev2]);
    expect(crossed?.revision_id).toBe(asRevisionId(2));
    expect(mem2.entries.has('compiled/archive.json.base')).toBe(true);

    // Next mutation exceeds maxDeltaBytes=120 -> compacts into .base
    const p2b = { ...p2, full_name: 'Clara E. Mercer of Ottawa County' };
    const rev3: RevisionRecord = {
      ...rev2,
      revision_id: asRevisionId(3),
      parent_revision_id: 2,
      action: 'update',
      before_json: toEntityPayload(p2),
      after_json: toEntityPayload(p2b),
    };
    const compactedByBytes = await crossingCache.tryApplyMutationsFromMemo([rev3]);
    expect(compactedByBytes?.revision_id).toBe(asRevisionId(3));

    // Cold-isolate delta append (Win #5) succeeds cleanly when R2 ETag matches, warming the delta memo at rev 4
    const conflictDeltaCache = new R2IncrementalPatchBundleCache({
      bucket: mem2.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    const rev4: RevisionRecord = {
      ...rev3,
      revision_id: asRevisionId(4),
      parent_revision_id: 3,
      before_json: toEntityPayload(p2b),
      after_json: toEntityPayload({ ...p2b, full_name: 'Clara Mercer IV' }),
    };
    const appendedCold = await conflictDeltaCache.tryApplyMutationsFromMemo([rev4]);
    expect(appendedCold?.revision_id).toBe(asRevisionId(4));
    await conflictDeltaCache.getCached(null); // warm delta memo at rev 4 (1 mutation)

    // Concurrent ETag conflict during warm delta memo write returns null cleanly and evicts stale memo
    const headEntry = mem2.entries.get('compiled/archive.json')!;
    mem2.entries.set('compiled/archive.json', { ...headEntry, etag: 'concurrent-writer-etag' });
    const rev5: RevisionRecord = {
      ...rev4,
      revision_id: asRevisionId(5),
      parent_revision_id: 4,
      before_json: toEntityPayload({ ...p2b, full_name: 'Clara Mercer IV' }),
      after_json: toEntityPayload({ ...p2b, full_name: 'Clara Mercer V' }),
    };
    expect(await conflictDeltaCache.tryApplyMutationsFromMemo([rev5])).toBeNull();

    // Concurrent ETag conflict during cold-isolate delta append returns null cleanly
    const coldBucket = mem2.cloneColdView();
    const originalPut = coldBucket.put.bind(coldBucket);
    coldBucket.put = async (key, value, options) => {
      if (key === 'compiled/archive.json') {
        const cur = mem2.entries.get(key)!;
        mem2.entries.set(key, { ...cur, etag: 'raced-between-get-and-put' });
      }
      return originalPut(key, value, options);
    };
    const coldConflictCache = new R2IncrementalPatchBundleCache({
      bucket: coldBucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    expect(await coldConflictCache.tryApplyMutationsFromMemo([rev5])).toBeNull();

    // Concurrent ETag conflict during inline write returns null cleanly
    const memInline = createMemoryR2Bucket();
    const inlineCache = new R2IncrementalPatchBundleCache({
      bucket: memInline.bucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 1_000_000,
    });
    const inlineRev1 = await inlineCache.rebuildAndStore(baseSnap);
    const inlineHead = memInline.entries.get('compiled/archive.json')!;
    memInline.entries.set('compiled/archive.json', { ...inlineHead, etag: 'concurrent-inline-etag' });
    expect(await inlineCache.tryApplyMutationsFromMemo([rev2])).toBeNull();

    // Direct applyMutationsAndStore + stale storeBundle yielding to fresher revision in R2
    const appliedRev2 = await inlineCache.applyMutationsAndStore(inlineRev1.parsedBundle!, [rev2]);
    expect(appliedRev2.revision_id).toBe(asRevisionId(2));

    const staleCache = new R2IncrementalPatchBundleCache({
      bucket: memInline.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 1_000_000,
    });
    const yieldedToFresher = await staleCache.rebuildAndStore(baseSnap); // rev 1 < rev 2 in R2
    expect(yieldedToFresher.revision_id).toBe(asRevisionId(2));

    // stringifyArchiveBundleJson matches stringifyArchiveBundleWithBytes exactly across cold & warm bundles
    const bundleObj = appliedRev2.parsedBundle!;
    const withBytes = stringifyArchiveBundleWithBytes(bundleObj);
    const jsonOnly = stringifyArchiveBundleJson(bundleObj);
    expect(jsonOnly).toBe(withBytes.json);
    expect(withBytes.bytes).toBe(new TextEncoder().encode(withBytes.json).byteLength);

    // Stale isolate in delta mode must NOT clobber active .base when R2 already has a fresher revision
    const memRace = createMemoryR2Bucket();
    const freshDeltaCache = new R2IncrementalPatchBundleCache({
      bucket: memRace.bucket,
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    const rev1Built = await freshDeltaCache.rebuildAndStore(baseSnap);
    await freshDeltaCache.applyMutationsAndStore(rev1Built.parsedBundle!, [rev2]);
    const activeBaseBefore = memRace.entries.get('compiled/archive.json.base')!;
    expect(activeBaseBefore).toBeDefined();

    const staleDeltaCache = new R2IncrementalPatchBundleCache({
      bucket: memRace.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    const raceResult = await staleDeltaCache.rebuildAndStore(baseSnap); // stale rev 1 vs active rev 2
    expect(raceResult.revision_id).toBe(asRevisionId(2));
    // Active .base ETag and contents remain completely untouched
    expect(memRace.entries.get('compiled/archive.json.base')?.etag).toBe(activeBaseBefore.etag);

    const coldVerifyAfterRace = new R2IncrementalPatchBundleCache({
      bucket: memRace.cloneColdView(),
      siteConfig,
      clock,
      deltaThresholdBytes: 128,
    });
    const hitAfterRace = await coldVerifyAfterRace.getCached(null);
    expect(hitAfterRace.status).toBe('hit');
    if (hitAfterRace.status === 'hit') {
      expect(hitAfterRace.object.revision_id).toBe(asRevisionId(2));
    }
  });

  it('streams byte-for-byte JSON with exact UTF-8 byteLength across patched reads, Unicode, optional fields, ETag/revision checks, and privacy modes', async () => {
    const siteConfig = {
      ...createSyntheticSiteConfig(),
      pronunciations: {
        Alder: { phonetic: 'AWL-der', ipa: 'ˈɔːldər', language: 'en-US' },
        Mercer: { phonetic: 'MER-ser', ipa: 'ˈmɜːrsər', language: 'en-US' },
      },
    };
    const clock = new FixedClock('2026-11-28T08:00:00.000Z');
    const mem = createMemoryR2Bucket();

    const privateCache = new R2IncrementalPatchBundleCache({
      bucket: mem.bucket,
      siteConfig,
      clock,
      mode: 'private',
      key: 'compiled/private.json',
      deltaThresholdBytes: 128,
      maxDeltaMutations: 20,
    });
    const publicCache = new R2IncrementalPatchBundleCache({
      bucket: mem.bucket,
      siteConfig,
      clock,
      mode: 'public',
      key: 'compiled/public.json',
      deltaThresholdBytes: 128,
      maxDeltaMutations: 20,
    });

    const pDeceased = createSyntheticHistoricalPerson({
      id: 'per_alder_unicode',
      slug: 'rene-alder',
      full_name: 'René Alder — 📜 𝌆',
    });
    const pLiving = {
      ...createSyntheticHistoricalPerson({
        id: 'per_living_1',
        slug: 'elena-alder',
        full_name: 'Elena Alder',
      }),
      is_living: true,
      birth_edtf: '1992-04-15',
      death_edtf: '',
    };

    const initialSnapshot: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: pDeceased.id,
          slug: pDeceased.slug,
          data: toEntityPayload(pDeceased),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'person',
          entity_id: pLiving.id,
          slug: pLiving.slug,
          data: toEntityPayload(pLiving),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    };

    await privateCache.rebuildAndStore(initialSnapshot);
    await publicCache.rebuildAndStore(initialSnapshot);

    // Patch René with additional multi-byte UTF-8 characters on both private & public warm memos
    const pDeceasedV2 = {
      ...pDeceased,
      full_name: 'René Émile Alder — Folio 📜 𝌆',
    };
    const rev2: RevisionRecord = {
      revision_id: asRevisionId(2),
      batch_id: null,
      entity_type: 'person',
      entity_id: pDeceased.id,
      parent_revision_id: 1,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'editor@example.test',
      author_name: 'Editor Alder',
      author_type: 'human',
      summary: 'Update Unicode name',
      has_primary_source: true,
      before_json: toEntityPayload(pDeceased),
      after_json: toEntityPayload(pDeceasedV2),
      created_at: clock.nowIso(),
    };

    const privApplied = await privateCache.tryApplyMutationsFromMemo([rev2]);
    const pubApplied = await publicCache.tryApplyMutationsFromMemo([rev2]);
    expect(privApplied?.revision_id).toBe(asRevisionId(2));
    expect(pubApplied?.revision_id).toBe(asRevisionId(2));

    // Warm-memo read on private cache: byte-for-byte parity with JSON.stringify & exact UTF-8 byteLength
    const privRead = await privateCache.getCached(null);
    expect(privRead.status).toBe('hit');
    if (privRead.status === 'hit') {
      const streamedBytes = await readStreamToBytes(privRead.object.body as ReadableStream<Uint8Array>);
      const streamedText = new TextDecoder().decode(streamedBytes);
      const expectedJson = JSON.stringify(privRead.object.parsedBundle);
      const expectedBytes = new TextEncoder().encode(expectedJson);

      expect(streamedText).toBe(expectedJson);
      expect(privRead.object.byteLength).toBe(expectedBytes.byteLength);
      expect(streamedBytes.byteLength).toBe(expectedBytes.byteLength);
      expect(stringifyArchiveBundleJson(privRead.object.parsedBundle!)).toBe(expectedJson);
      expect(stringifyArchiveBundleFast(privRead.object.parsedBundle!)).toBe(expectedJson);
      expect(stringifyArchiveBundleWithBytes(privRead.object.parsedBundle!)).toEqual({
        json: expectedJson,
        bytes: expectedBytes.byteLength,
      });

      // Private mode keeps living person's name
      expect(privRead.object.parsedBundle?.people.find((p) => p.id === pLiving.id)?.full_name).toBe(
        'Elena Alder'
      );
      // Matching ETag returns 304 not_modified; stale ETag returns hit
      expect(await privateCache.getCached(privRead.object.etag)).toEqual({
        status: 'not_modified',
        etag: privRead.object.etag,
      });
    }

    // Warm-memo read on public cache: privacy boundary preserved & exact byte parity
    const pubRead = await publicCache.getCached(null);
    expect(pubRead.status).toBe('hit');
    if (pubRead.status === 'hit') {
      const streamedBytes = await readStreamToBytes(pubRead.object.body as ReadableStream<Uint8Array>);
      const streamedText = new TextDecoder().decode(streamedBytes);
      const expectedJson = JSON.stringify(pubRead.object.parsedBundle);
      const expectedBytes = new TextEncoder().encode(expectedJson);

      expect(streamedText).toBe(expectedJson);
      expect(pubRead.object.byteLength).toBe(expectedBytes.byteLength);
      expect(pubRead.object.parsedBundle?.people.find((p) => p.id === pLiving.id)?.full_name).not.toBe(
        'Elena Alder'
      );
    }

    // Patch creating and then deleting a narrative exercises narratives: undefined -> [item] -> []
    const rev3CreateNar: RevisionRecord = {
      ...rev2,
      revision_id: asRevisionId(3),
      entity_type: 'narrative',
      entity_id: 'nar_unicode_1',
      parent_revision_id: null,
      action: 'create',
      summary: 'Add Unicode narrative',
      before_json: null,
      after_json: toEntityPayload({
        id: 'nar_unicode_1',
        slug: 'cedar-memoir',
        title: 'Cedar Valley — Memoir 📜',
        body_md: 'Notes on René Alder (ˈɔːldər) 𝌆.',
        person_ids: [pDeceased.id],
        event_ids: [],
        source_ids: [],
      }),
    };
    const rev4DeleteNar: RevisionRecord = {
      ...rev3CreateNar,
      revision_id: asRevisionId(4),
      parent_revision_id: 3,
      action: 'delete',
      summary: 'Delete narrative leaving empty array',
      before_json: rev3CreateNar.after_json,
      after_json: null,
    };

    await privateCache.tryApplyMutationsFromMemo([rev3CreateNar]);
    const rev3Read = await privateCache.getCached(null);
    expect(rev3Read.status).toBe('hit');
    if (rev3Read.status === 'hit') {
      const bytes = await readStreamToBytes(rev3Read.object.body as ReadableStream<Uint8Array>);
      const expectedJson = JSON.stringify(rev3Read.object.parsedBundle);
      expect(new TextDecoder().decode(bytes)).toBe(expectedJson);
      expect(rev3Read.object.byteLength).toBe(new TextEncoder().encode(expectedJson).byteLength);
      expect(rev3Read.object.parsedBundle?.narratives?.map((n) => n.id)).toEqual(['nar_unicode_1']);
    }

    await privateCache.tryApplyMutationsFromMemo([rev4DeleteNar]);
    const rev4Read = await privateCache.getCached(null);
    expect(rev4Read.status).toBe('hit');
    if (rev4Read.status === 'hit') {
      const bytes = await readStreamToBytes(rev4Read.object.body as ReadableStream<Uint8Array>);
      const expectedJson = JSON.stringify(rev4Read.object.parsedBundle);
      expect(new TextDecoder().decode(bytes)).toBe(expectedJson);
      expect(rev4Read.object.byteLength).toBe(new TextEncoder().encode(expectedJson).byteLength);
      expect(rev4Read.object.parsedBundle?.narratives).toEqual([]);
    }

    // Revision invalidation: external R2 update invalidates stale warm memo
    const existingPrivateEntry = mem.entries.get('compiled/private.json')!;
    mem.entries.set('compiled/private.json', {
      ...existingPrivateEntry,
      etag: 'external-rev-99-etag',
      customMetadata: {
        ...existingPrivateEntry.customMetadata,
        revision: '99',
        etag: '"r99-external"',
      },
    });
    const staleMemoRead = await privateCache.getCached(null);
    // R2 head revision 99 != memo revision 4 -> falls back to R2 get() & delta replay
    expect(staleMemoRead.status).toBe('hit');
    if (staleMemoRead.status === 'hit') {
      expect(staleMemoRead.object.revision_id).toBe(asRevisionId(99));
    }
  });

  it('covers stringifyArchiveBundleJson, stringifyArchiveBundleWithBytes, and stringifyArchiveBundleFast across cache orders and edge-case fields', () => {
    const encoder = new TextEncoder();
    const personA = createSyntheticHistoricalPerson({
      id: 'per_cache_a',
      slug: 'cache-a',
      full_name: 'René Cache Alder',
    });
    const personB = createSyntheticHistoricalPerson({
      id: 'per_cache_b',
      slug: 'cache-b',
      full_name: 'Elena Cache Alder',
    });

    // 1. Cold bundle -> stringifyArchiveBundleJson first (populates json, byteLength null),
    // then stringifyArchiveBundleWithBytes (computes byteLength from cached json)
    const coldBundle1 = {
      meta: {
        schema_version: 1,
        generated_at: '2026-12-01T00:00:00.000Z',
        revision_id: 1,
        counts: {
          people: 2,
          events: 0,
          places: 0,
          sources: 0,
          kinship: 0,
          media: 0,
          narratives: 0,
          living_redacted: 0,
        },
      },
      people: [personA, personB],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: undefined,
      place_ancestors: { pl_1: ['pl_0'] },
      pronunciations: { Alder: { phonetic: 'AWL-der' } },
      customFlag: true,
    } as unknown as ArchiveBundle;

    const json1 = stringifyArchiveBundleJson(coldBundle1);
    expect(json1).toBe(JSON.stringify(coldBundle1));
    expect(stringifyArchiveBundleFast(coldBundle1)).toBe(json1);
    const withBytes1 = stringifyArchiveBundleWithBytes(coldBundle1);
    expect(withBytes1.json).toBe(json1);
    expect(withBytes1.bytes).toBe(encoder.encode(json1).byteLength);

    // 2. Fresh bundle -> stringifyArchiveBundleWithBytes first (populates json + byteLength),
    // then stringifyArchiveBundleJson (hits cached json), including non-object/undefined array elements
    const coldBundle2 = {
      ...coldBundle1,
      people: [personA, 'synthetic-tag', undefined, null],
      events: [],
      place_ancestors: { pl_2: ['pl_1'] },
      customCount: 42,
    } as unknown as ArchiveBundle;
    const withBytes2 = stringifyArchiveBundleWithBytes(coldBundle2);
    expect(withBytes2.json).toBe(JSON.stringify(coldBundle2));
    expect(withBytes2.bytes).toBe(encoder.encode(withBytes2.json).byteLength);
    expect(stringifyArchiveBundleJson(coldBundle2)).toBe(withBytes2.json);
  });

  it('isolates inline and delta-journal R2 caches across private and public build modes and rejects legacy objects missing build_mode', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-11-27T12:00:00.000Z');
    const privateHash = computeSiteConfigHash(siteConfig, 'private');
    const publicHash = computeSiteConfigHash(siteConfig, 'public');
    expect(publicHash).not.toBe(privateHash);

    const livingPerson = createSyntheticLivingPerson({
      id: 'per_living_canary',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    });
    const historicalPerson = createSyntheticHistoricalPerson({
      id: 'per_hist_1',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
    });
    const snapshot: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: livingPerson.id,
          slug: livingPerson.slug,
          data: toEntityPayload(livingPerson),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'person',
          entity_id: historicalPerson.id,
          slug: historicalPerson.slug,
          data: toEntityPayload(historicalPerson),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    };

    // 1. Inline path: private -> public -> private mode switches
    const memInline = createMemoryR2Bucket();
    const privateInline = new R2IncrementalPatchBundleCache({
      bucket: memInline.bucket,
      siteConfig,
      clock,
      mode: 'private',
      deltaThresholdBytes: 1_000_000,
    });
    const privBuilt = await privateInline.rebuildAndStore(snapshot);
    expect(privBuilt.parsedBundle?.meta.build_mode).toBe('private');
    expect(privBuilt.parsedBundle?.people.find((p) => p.id === livingPerson.id)?.full_name).toBe(
      'Sidney Jones'
    );
    expect(memInline.entries.get('compiled/archive.json')?.customMetadata?.['build_mode']).toBe('private');

    // Cold public-mode cache must miss both unconditional and If-None-Match reads against private cache
    const publicInline = new R2IncrementalPatchBundleCache({
      bucket: memInline.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 1_000_000,
    });
    expect(await publicInline.getCached(privBuilt.etag)).toEqual({ status: 'miss' });
    expect(await publicInline.getCached(null)).toEqual({ status: 'miss' });

    const pubBuilt = await publicInline.rebuildAndStore(snapshot);
    expect(publicInline.rebuildCount).toBe(1);
    expect(pubBuilt.etag).not.toBe(privBuilt.etag);
    expect(pubBuilt.parsedBundle?.meta.build_mode).toBe('public');
    expect(pubBuilt.parsedBundle?.people.find((p) => p.id === livingPerson.id)?.full_name).not.toBe(
      'Sidney Jones'
    );
    expect(memInline.entries.get('compiled/archive.json')?.customMetadata?.['build_mode']).toBe('public');

    // Switching back from public -> private must also miss and rebuild unredacted bundle
    const privateAgain = new R2IncrementalPatchBundleCache({
      bucket: memInline.cloneColdView(),
      siteConfig,
      clock,
      mode: 'private',
      deltaThresholdBytes: 1_000_000,
    });
    expect(await privateAgain.getCached(pubBuilt.etag)).toEqual({ status: 'miss' });
    expect(await privateAgain.getCached(null)).toEqual({ status: 'miss' });

    // Legacy R2 object missing build_mode metadata must be treated as a cache miss
    const currentInlineEntry = memInline.entries.get('compiled/archive.json')!;
    memInline.entries.set('compiled/archive.json', {
      ...currentInlineEntry,
      customMetadata: {
        revision: '1',
        config_hash: publicHash,
        etag: pubBuilt.etag,
        generated_at: clock.nowIso(),
      },
    });
    const legacyCheckPublic = new R2IncrementalPatchBundleCache({
      bucket: memInline.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 1_000_000,
    });
    expect(await legacyCheckPublic.getCached(pubBuilt.etag)).toEqual({ status: 'miss' });
    expect(await legacyCheckPublic.getCached(null)).toEqual({ status: 'miss' });

    // 2. Delta-journal (.base) path: private -> public mode switch
    const memDelta = createMemoryR2Bucket();
    const privateDelta = new R2IncrementalPatchBundleCache({
      bucket: memDelta.bucket,
      siteConfig,
      clock,
      mode: 'private',
      deltaThresholdBytes: 128,
    });
    const privDeltaBuilt = await privateDelta.rebuildAndStore(snapshot);
    expect(memDelta.entries.get('compiled/archive.json')?.customMetadata?.['build_mode']).toBe('private');
    expect(memDelta.entries.get('compiled/archive.json.base')?.customMetadata?.['build_mode']).toBe(
      'private'
    );

    const publicDelta = new R2IncrementalPatchBundleCache({
      bucket: memDelta.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 128,
    });
    expect(await publicDelta.getCached(privDeltaBuilt.etag)).toEqual({ status: 'miss' });
    expect(await publicDelta.getCached(null)).toEqual({ status: 'miss' });

    // Even if private mode had a higher revision, public storeBundle must overwrite rather than yield
    const higherPrivSnapshot: ArchiveRawSnapshot = {
      ...snapshot,
      head_revision_id: asRevisionId(5),
    };
    await privateDelta.rebuildAndStore(higherPrivSnapshot);
    const pubDeltaBuilt = await publicDelta.rebuildAndStore(snapshot);
    expect(pubDeltaBuilt.revision_id).toBe(asRevisionId(1));
    expect(pubDeltaBuilt.parsedBundle?.meta.build_mode).toBe('public');
    expect(pubDeltaBuilt.parsedBundle?.people.find((p) => p.id === livingPerson.id)?.full_name).not.toBe(
      'Sidney Jones'
    );
    expect(memDelta.entries.get('compiled/archive.json')?.customMetadata?.['build_mode']).toBe('public');
    expect(memDelta.entries.get('compiled/archive.json.base')?.customMetadata?.['build_mode']).toBe('public');

    // Cold public read after rebuild hits and serves redacted public bundle from .base
    const coldPublicDelta = new R2IncrementalPatchBundleCache({
      bucket: memDelta.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 128,
    });
    const coldPublicHit = await coldPublicDelta.getCached(null);
    expect(coldPublicHit.status).toBe('hit');
    if (coldPublicHit.status === 'hit') {
      const payload =
        coldPublicHit.object.parsedBundle ??
        (JSON.parse(await new Response(coldPublicHit.object.body).text()) as {
          meta: { build_mode: string };
          people: Array<{ id: string; full_name: string }>;
        });
      expect(payload.meta.build_mode).toBe('public');
      expect(payload.people.find((p) => p.id === livingPerson.id)?.full_name).not.toBe('Sidney Jones');
    }

    // Mismatched .base metadata (private .base under public head) must return miss
    const baseEntry = memDelta.entries.get('compiled/archive.json.base')!;
    memDelta.entries.set('compiled/archive.json.base', {
      ...baseEntry,
      customMetadata: {
        revision: '1',
        config_hash: privateHash,
        build_mode: 'private',
      },
    });
    const mismatchedBaseCache = new R2IncrementalPatchBundleCache({
      bucket: memDelta.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 128,
    });
    expect(await mismatchedBaseCache.getCached(null)).toEqual({ status: 'miss' });

    // Mismatched .base payload build_mode under matching public metadata must also return miss
    const privSerialized = stringifyArchiveBundleJson(privBuilt.parsedBundle!);
    memDelta.entries.set('compiled/archive.json.base', {
      ...baseEntry,
      bytes: new TextEncoder().encode(privSerialized),
      customMetadata: {
        revision: '1',
        config_hash: publicHash,
        build_mode: 'public',
      },
    });
    const spoofedBasePayloadCache = new R2IncrementalPatchBundleCache({
      bucket: memDelta.cloneColdView(),
      siteConfig,
      clock,
      mode: 'public',
      deltaThresholdBytes: 128,
    });
    expect(await spoofedBasePayloadCache.getCached(null)).toEqual({ status: 'miss' });
  });

  it('never serves stale elementJsonCache entries across incremental patches modifying event_count, media_count, place_ancestors, or redacted fields', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock('2026-12-09T00:00:00.000Z');
    const mem = createMemoryR2Bucket();
    const cache = new R2IncrementalPatchBundleCache({
      bucket: mem.bucket,
      siteConfig,
      clock,
      mode: 'public',
      key: 'compiled/staleness.json',
      deltaThresholdBytes: 128,
    });

    const pArthur = createSyntheticHistoricalPerson({
      id: 'per_stale_arthur',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
    });
    const pHenry = createSyntheticHistoricalPerson({
      id: 'per_stale_henry',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
    });
    const plcRoot = {
      id: 'plc_stale_root',
      slug: 'root-state',
      name: 'Root State',
      full_name: 'Root State',
      place_type: 'state' as const,
      parent_id: null,
      lat: 40.0,
      lng: -83.0,
    };
    const plcAlt = {
      id: 'plc_stale_alt',
      slug: 'alt-county',
      name: 'Alt County',
      full_name: 'Alt County, Root State',
      place_type: 'county' as const,
      parent_id: plcRoot.id,
      lat: 40.2,
      lng: -83.2,
    };
    const plcTown = {
      id: 'plc_stale_town',
      slug: 'cedar-town',
      name: 'Cedar Town',
      full_name: 'Cedar Town, Root State',
      place_type: 'town' as const,
      parent_id: plcRoot.id,
      lat: 40.1,
      lng: -83.1,
    };
    const evtInitial = {
      id: 'evt_stale_1',
      title: 'Henry Alder met Arthur Alder',
      scope: 'personal' as const,
      event_kind: 'point_event' as const,
      category: 'life_milestone' as const,
      edtf_date: '1905-06-10',
      place_id: plcTown.id,
      summary: 'Henry Alder visited Arthur Alder in Cedar Town.',
      severity_rank: 3,
      participants: [
        { person_id: pArthur.id, role: 'host' },
        { person_id: pHenry.id, role: 'visitor' },
      ],
      sources: [],
    };
    const srcInitial = {
      id: 'src_stale_1',
      source_type: 'letter' as const,
      citation: 'Correspondence of Henry Alder, 1905',
      author: 'Henry Alder',
    };
    const narInitial = {
      id: 'nar_stale_1',
      slug: 'henry-visit',
      title: 'Henry Alder visit',
      summary: 'Notes about Henry Alder.',
      body_md: 'Henry Alder visited Cedar Town.',
      subject_person_id: pHenry.id,
      person_ids: [pHenry.id, pArthur.id],
      place_ids: [plcTown.id],
      event_ids: [evtInitial.id],
      source_ids: [srcInitial.id],
    };

    const snapshot: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: pArthur.id,
          slug: pArthur.slug,
          data: toEntityPayload(pArthur),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'person',
          entity_id: pHenry.id,
          slug: pHenry.slug,
          data: toEntityPayload(pHenry),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'place',
          entity_id: plcRoot.id,
          slug: plcRoot.slug,
          data: toEntityPayload(plcRoot),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'place',
          entity_id: plcAlt.id,
          slug: plcAlt.slug,
          data: toEntityPayload(plcAlt),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'place',
          entity_id: plcTown.id,
          slug: plcTown.slug,
          data: toEntityPayload(plcTown),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'event',
          entity_id: evtInitial.id,
          slug: null,
          data: toEntityPayload(evtInitial),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'source',
          entity_id: srcInitial.id,
          slug: null,
          data: toEntityPayload(srcInitial),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        {
          entity_type: 'narrative',
          entity_id: narInitial.id,
          slug: narInitial.slug,
          data: toEntityPayload(narInitial),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    };

    const assertWarmCacheParity = async (): Promise<ArchiveBundle> => {
      const read = await cache.getCached(null);
      expect(read.status).toBe('hit');
      if (read.status !== 'hit' || !read.object.parsedBundle) {
        throw new Error('Expected warm-memo cache hit with parsedBundle');
      }
      const streamedBytes = await readStreamToBytes(read.object.body as ReadableStream<Uint8Array>);
      const streamedText = new TextDecoder().decode(streamedBytes);
      const expectedJson = JSON.stringify(read.object.parsedBundle);
      const expectedBytes = new TextEncoder().encode(expectedJson);

      expect(streamedText).toBe(expectedJson);
      expect(read.object.byteLength).toBe(expectedBytes.byteLength);
      expect(stringifyArchiveBundleJson(read.object.parsedBundle)).toBe(expectedJson);
      expect(stringifyArchiveBundleWithBytes(read.object.parsedBundle)).toEqual({
        json: expectedJson,
        bytes: expectedBytes.byteLength,
      });
      return JSON.parse(streamedText) as ArchiveBundle;
    };

    // Seed and warm elementJsonCache with rev 1
    await cache.rebuildAndStore(snapshot);
    const rev1Bundle = await assertWarmCacheParity();
    expect(rev1Bundle.people.find((p) => p.id === pArthur.id)?.event_count).toBe(1);
    expect(rev1Bundle.people.find((p) => p.id === pArthur.id)?.media_count).toBe(0);
    expect(rev1Bundle.place_ancestors[plcTown.id]).toEqual([plcTown.id, plcRoot.id]);

    const baseRev = {
      batch_id: null,
      reverted_revision_id: null,
      author_id: 'editor@example.test',
      author_name: 'Editor Alder',
      author_type: 'human' as const,
      created_at: clock.nowIso(),
      has_primary_source: true,
    };

    // Rev 2: Add event for Arthur -> updates cached person's event_count
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(2),
        entity_type: 'event',
        entity_id: 'evt_stale_2',
        parent_revision_id: null,
        action: 'create',
        summary: 'Add second event for Arthur',
        before_json: null,
        after_json: toEntityPayload({
          id: 'evt_stale_2',
          title: 'Arthur Alder census',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'life_milestone',
          edtf_date: '1910-04-15',
          place_id: plcTown.id,
          summary: 'Listed in 1910 census.',
          severity_rank: 3,
          participants: [{ person_id: pArthur.id, role: 'subject' }],
          sources: [],
        }),
      },
    ]);
    const rev2Bundle = await assertWarmCacheParity();
    expect(rev2Bundle.people.find((p) => p.id === pArthur.id)?.event_count).toBe(2);

    // Rev 3: Add portrait media for Arthur -> updates cached person's media_count & portrait_url
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(3),
        entity_type: 'media',
        entity_id: 'med_stale_arthur',
        parent_revision_id: null,
        action: 'create',
        summary: 'Add portrait for Arthur',
        before_json: null,
        after_json: toEntityPayload({
          id: 'med_stale_arthur',
          kind: 'portrait',
          file: '/media/arthur-stale.jpg',
          caption: 'Arthur Alder portrait',
          person_id: pArthur.id,
          person_ids: [pArthur.id],
        }),
      },
    ]);
    const rev3Bundle = await assertWarmCacheParity();
    expect(rev3Bundle.people.find((p) => p.id === pArthur.id)?.media_count).toBe(1);
    expect(rev3Bundle.people.find((p) => p.id === pArthur.id)?.portrait_url).toBe('/media/arthur-stale.jpg');

    // Rev 4: Reparent plcTown under plcAlt -> updates bundle.place_ancestors
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(4),
        entity_type: 'place',
        entity_id: plcTown.id,
        parent_revision_id: 1,
        action: 'update',
        summary: 'Reparent Cedar Town under Alt County',
        before_json: toEntityPayload(plcTown),
        after_json: toEntityPayload({ ...plcTown, parent_id: plcAlt.id }),
      },
    ]);
    const rev4Bundle = await assertWarmCacheParity();
    expect(rev4Bundle.place_ancestors[plcTown.id]).toEqual([plcTown.id, plcAlt.id, plcRoot.id]);

    // Rev 5: Transition Henry Alder to living in public mode -> redacts cached event, narrative, and source
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(5),
        entity_type: 'person',
        entity_id: pHenry.id,
        parent_revision_id: 1,
        action: 'update',
        summary: 'Mark Henry living',
        before_json: toEntityPayload(pHenry),
        after_json: toEntityPayload({
          ...pHenry,
          is_living: true,
          birth_edtf: '1988-05-09',
          death_edtf: '',
        }),
      },
    ]);
    const rev5Bundle = await assertWarmCacheParity();
    expect(rev5Bundle.people.find((p) => p.id === pHenry.id)?.full_name).toBe('Living');
    expect(rev5Bundle.events.find((e) => e.id === evtInitial.id)?.title).not.toContain('Henry Alder');
    expect(rev5Bundle.narratives?.find((n) => n.id === narInitial.id)?.body_md).not.toContain('Henry Alder');
    expect(rev5Bundle.sources.find((s) => s.id === srcInitial.id)?.citation).not.toContain('Henry Alder');
  });

  it('reuses unchanged UTF-8 block Uint8Array chunks by reference across updates, start/middle/end inserts & deletes, back-to-back writes, and cold replay', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const clock = new FixedClock(new Date('2026-12-01T12:00:00.000Z'));
    const { bucket, cloneColdView } = createMemoryR2Bucket();
    const cache = new R2IncrementalPatchBundleCache({
      bucket,
      siteConfig,
      clock,
      mode: 'private',
      deltaThresholdBytes: 1024,
    });

    const person = createSyntheticHistoricalPerson({
      id: 'per_block_1',
      slug: 'sidney-alder',
      given_name: 'Sidney',
      surname: 'Alder',
      full_name: 'Sidney Alder',
    });

    const makeEvent = (id: string, edtfDate: string, summary: string) => ({
      id,
      title: `Event ${id}`,
      scope: 'personal' as const,
      event_kind: 'point_event' as const,
      category: 'life_milestone' as const,
      edtf_date: edtfDate,
      summary,
      severity_rank: 3,
      participants: [{ person_id: person.id, role: 'subject' as const }],
      sources: [],
    });

    // 260 events -> 5 blocks (64, 64, 64, 64, 4) with multi-byte UTF-8 characters
    const initialEvents = Array.from({ length: 260 }, (_, idx) => {
      const year = 1810 + Math.floor(idx / 2);
      const month = String((idx % 12) + 1).padStart(2, '0');
      const day = String((idx % 28) + 1).padStart(2, '0');
      const id = `evt_blk_${String(idx + 1).padStart(4, '0')}`;
      return makeEvent(id, `${year}-${month}-${day}`, `Archival entry #${idx + 1} — café /ˈɔːldər/ 📜`);
    });

    const snapshot: ArchiveRawSnapshot = {
      head_revision_id: asRevisionId(1),
      entities: [
        {
          entity_type: 'person',
          entity_id: person.id,
          slug: person.slug,
          data: toEntityPayload(person),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
        ...initialEvents.map((ev) => ({
          entity_type: 'event' as const,
          entity_id: ev.id,
          slug: null,
          data: toEntityPayload(ev),
          current_revision_id: asRevisionId(1),
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        })),
      ],
      kinship: [],
    };

    const readChunksAndAssertParity = async (
      targetCache: R2IncrementalPatchBundleCache
    ): Promise<{ chunks: Uint8Array[]; largeChunks: Uint8Array[]; bundle: ArchiveBundle }> => {
      const hit = await targetCache.getCached(null);
      expect(hit.status).toBe('hit');
      if (hit.status !== 'hit' || !hit.object.parsedBundle || typeof hit.object.body === 'string') {
        throw new Error('Expected ReadableStream cache hit with parsedBundle');
      }
      const chunks: Uint8Array[] = [];
      const reader = hit.object.body.getReader();
      let totalBytes = 0;
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          break;
        }
        chunks.push(next.value);
        totalBytes += next.value.byteLength;
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const decoded = new TextDecoder().decode(combined);
      const expectedJson = JSON.stringify(hit.object.parsedBundle);
      const expectedBytes = new TextEncoder().encode(expectedJson);

      expect(decoded).toBe(expectedJson);
      expect(totalBytes).toBe(expectedBytes.byteLength);
      expect(hit.object.byteLength).toBe(expectedBytes.byteLength);
      expect(stringifyArchiveBundleJson(hit.object.parsedBundle)).toBe(expectedJson);
      expect(stringifyArchiveBundleWithBytes(hit.object.parsedBundle)).toEqual({
        json: expectedJson,
        bytes: expectedBytes.byteLength,
      });

      // Filter for actual event block chunks (> 500 bytes, excluding delimiters/key prefixes/small collections)
      const largeChunks = chunks.filter((c) => c.byteLength > 500);
      return { chunks, largeChunks, bundle: hit.object.parsedBundle };
    };

    const baseRev = {
      batch_id: null,
      reverted_revision_id: null,
      author_id: 'editor@example.com',
      author_name: 'Editor Alder',
      author_type: 'human' as const,
      created_at: clock.nowIso(),
      has_primary_source: true,
    };

    // Seed rev 1 and warm block chunk cache
    await cache.rebuildAndStore(snapshot);
    const rev1 = await readChunksAndAssertParity(cache);
    // 260 events in 64-element blocks -> 5 large event blocks (not 1 monolithic buffer and not 260 per-element chunks)
    expect(rev1.largeChunks.length).toBeGreaterThanOrEqual(5);
    expect(rev1.chunks.length).toBeLessThan(80);
    const rev1LargeSet = new Set(rev1.largeChunks);

    // Rev 2: Update 1 event in block 1 (index ~70) -> at least 4 of 5 event blocks reused strictly by reference (===)
    const targetEvent = initialEvents[70];
    if (!targetEvent) {
      throw new Error('Expected target event at index 70');
    }
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(2),
        entity_type: 'event',
        entity_id: targetEvent.id,
        parent_revision_id: asRevisionId(1),
        action: 'update',
        summary: 'Update single event in block 1',
        before_json: toEntityPayload(targetEvent),
        after_json: toEntityPayload({ ...targetEvent, summary: 'Updated single event — résumé ✓' }),
      },
    ]);
    const rev2 = await readChunksAndAssertParity(cache);
    const reusedAfterUpdate = rev2.largeChunks.filter((c) => rev1LargeSet.has(c));
    expect(reusedAfterUpdate.length).toBeGreaterThanOrEqual(4);
    expect(rev2.largeChunks.length - reusedAfterUpdate.length).toBe(1);

    // Rev 3: Insert at array start (earliest date 1800-01-01) -> all 5 prior blocks reused by reference
    const startEvent = makeEvent('evt_blk_start', '1800-01-01', 'Earliest event at start');
    const rev2LargeSet = new Set(rev2.largeChunks);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(3),
        entity_type: 'event',
        entity_id: startEvent.id,
        parent_revision_id: null,
        action: 'create',
        summary: 'Insert event at start',
        before_json: null,
        after_json: toEntityPayload(startEvent),
      },
    ]);
    const rev3 = await readChunksAndAssertParity(cache);
    expect(rev3.bundle.events[0]?.id).toBe(startEvent.id);
    const reusedAfterStartInsert = rev3.largeChunks.filter((c) => rev2LargeSet.has(c));
    expect(reusedAfterStartInsert.length).toBeGreaterThanOrEqual(4);

    // Rev 4: Delete at array start
    const rev3LargeSet = new Set(rev3.largeChunks);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(4),
        entity_type: 'event',
        entity_id: startEvent.id,
        parent_revision_id: asRevisionId(3),
        action: 'delete',
        summary: 'Delete event at start',
        before_json: toEntityPayload(startEvent),
        after_json: null,
      },
    ]);
    const rev4 = await readChunksAndAssertParity(cache);
    expect(rev4.bundle.events[0]?.id).not.toBe(startEvent.id);
    expect(rev4.largeChunks.filter((c) => rev3LargeSet.has(c)).length).toBeGreaterThanOrEqual(4);

    // Rev 5: Insert in array middle (1875-06-15) -> unchanged prefix and suffix blocks reused
    const midEvent = makeEvent('evt_blk_mid', '1875-06-15', 'Middle event insertion');
    const rev4LargeSet = new Set(rev4.largeChunks);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(5),
        entity_type: 'event',
        entity_id: midEvent.id,
        parent_revision_id: null,
        action: 'create',
        summary: 'Insert event in middle',
        before_json: null,
        after_json: toEntityPayload(midEvent),
      },
    ]);
    const rev5 = await readChunksAndAssertParity(cache);
    expect(rev5.largeChunks.filter((c) => rev4LargeSet.has(c)).length).toBeGreaterThanOrEqual(3);

    // Rev 6: Delete in array middle
    const rev5LargeSet = new Set(rev5.largeChunks);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(6),
        entity_type: 'event',
        entity_id: midEvent.id,
        parent_revision_id: asRevisionId(5),
        action: 'delete',
        summary: 'Delete event in middle',
        before_json: toEntityPayload(midEvent),
        after_json: null,
      },
    ]);
    const rev6 = await readChunksAndAssertParity(cache);
    expect(rev6.largeChunks.filter((c) => rev5LargeSet.has(c)).length).toBeGreaterThanOrEqual(3);

    // Rev 7 & 8: Back-to-back writes (insert at end + update another event) without intermediate read
    const endEvent = makeEvent('evt_blk_end', '1999-12-31', 'Latest event at end');
    const rev6LargeSet = new Set(rev6.largeChunks);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(7),
        entity_type: 'event',
        entity_id: endEvent.id,
        parent_revision_id: null,
        action: 'create',
        summary: 'Insert event at end',
        before_json: null,
        after_json: toEntityPayload(endEvent),
      },
    ]);
    await cache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(8),
        entity_type: 'event',
        entity_id: endEvent.id,
        parent_revision_id: asRevisionId(7),
        action: 'delete',
        summary: 'Delete event at end',
        before_json: toEntityPayload(endEvent),
        after_json: null,
      },
    ]);
    const rev8 = await readChunksAndAssertParity(cache);
    expect(rev8.largeChunks.filter((c) => rev6LargeSet.has(c)).length).toBeGreaterThanOrEqual(4);

    // Cold isolate delta-journal replay populates block chunks and reuses them on subsequent write
    const coldCache = new R2IncrementalPatchBundleCache({
      bucket: cloneColdView(),
      siteConfig,
      clock,
      mode: 'private',
      deltaThresholdBytes: 1024,
    });
    const coldRev8 = await readChunksAndAssertParity(coldCache);
    expect(coldRev8.largeChunks.length).toBeGreaterThanOrEqual(5);
    const coldRev8LargeSet = new Set(coldRev8.largeChunks);

    const endEvent2 = makeEvent('evt_blk_end_2', '1999-12-30', 'Post-cold-replay event');
    await coldCache.tryApplyMutationsFromMemo([
      {
        ...baseRev,
        revision_id: asRevisionId(9),
        entity_type: 'event',
        entity_id: endEvent2.id,
        parent_revision_id: null,
        action: 'create',
        summary: 'Insert event after cold replay',
        before_json: null,
        after_json: toEntityPayload(endEvent2),
      },
    ]);
    const coldRev9 = await readChunksAndAssertParity(coldCache);
    expect(coldRev9.largeChunks.filter((c) => coldRev8LargeSet.has(c)).length).toBeGreaterThanOrEqual(4);
  });

  it('BundleReadService.getBundle skips R2 head() on warm memo hits and 304s, falls back on stale memo, preserves standalone getCached head(), and keeps cold reads parallel', async () => {
    const { bucket, cloneColdView } = createMemoryR2Bucket();
    const headSpy = vi.spyOn(bucket, 'head');
    const getSpy = vi.spyOn(bucket, 'get');
    const clock = new FixedClock(new Date('2026-12-08T15:00:00.000Z'));
    const siteConfig = createSyntheticSiteConfig();

    const p1 = createSyntheticHistoricalPerson({
      id: 'per_warm_1',
      slug: 'warm-person-1',
      full_name: 'Warm Person One',
    });
    const makeSnap = (revId: ReturnType<typeof asRevisionId>, person: typeof p1): ArchiveRawSnapshot => ({
      head_revision_id: revId,
      entities: [
        {
          entity_type: 'person',
          entity_id: person.id,
          slug: person.slug,
          data: toEntityPayload(person),
          current_revision_id: revId,
          has_primary_source: true,
          deleted_at: null,
          updated_at: clock.nowIso(),
        },
      ],
      kinship: [],
    });
    const snapshot = makeSnap(asRevisionId(10), p1);

    const cache = new R2IncrementalPatchBundleCache({
      bucket,
      siteConfig,
      clock,
      mode: 'private',
    });
    expect(cache.hasWarmMemo()).toBe(false);
    const stored = await cache.rebuildAndStore(snapshot);
    expect(cache.hasWarmMemo()).toBe(true);

    let currentHeadRev = asRevisionId(10);
    const mockRepo = {
      getHeadRevisionId: vi.fn(async () => currentHeadRev),
      loadActiveSnapshot: vi.fn(async () => ({ ...snapshot, head_revision_id: currentHeadRev })),
    };
    const readService = new BundleReadService({
      repository: mockRepo as unknown as ConstructorParameters<typeof BundleReadService>[0]['repository'],
      bundleCache: cache,
      clock,
      siteConfig,
      mode: 'private',
    });

    // 1. Warm hit when memo.revision >= headRev: ZERO R2 head() and ZERO R2 get() calls
    headSpy.mockClear();
    getSpy.mockClear();
    const warmHit = await readService.getBundle({ ifNoneMatch: null });
    expect(warmHit.status).toBe('hit');
    if (warmHit.status === 'hit') {
      expect(warmHit.object.revision_id).toBe(10);
      expect(warmHit.object.etag).toBe(stored.etag);
      const text = new TextDecoder().decode(
        typeof warmHit.object.body === 'string'
          ? new TextEncoder().encode(warmHit.object.body)
          : await readStreamToBytes(warmHit.object.body)
      );
      const parsed = JSON.parse(text) as ArchiveBundle;
      expect(parsed.meta.build_mode).toBe('private');
      expect(parsed.people[0]?.id).toBe(p1.id);
    }
    expect(headSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();

    // 2. Warm 304 not_modified when ifNoneMatch matches memo.etag: ZERO R2 head() calls
    headSpy.mockClear();
    getSpy.mockClear();
    const warm304 = await readService.getBundle({ ifNoneMatch: stored.etag });
    expect(warm304).toEqual({ status: 'not_modified', etag: stored.etag });
    expect(headSpy).not.toHaveBeenCalled();
    expect(getSpy).not.toHaveBeenCalled();

    // 3. Standalone getCached(ifNoneMatch) still verifies metadata via bucket.head(key)
    headSpy.mockClear();
    const standalone = await cache.getCached(stored.etag);
    expect(standalone).toEqual({ status: 'not_modified', etag: stored.etag });
    expect(headSpy).toHaveBeenCalledTimes(1);

    // 4. Stale warm memo (another isolate wrote rev 11 to R2 & D1): falls back to R2 getCached
    const peerCache = new R2IncrementalPatchBundleCache({
      bucket: cloneColdView(),
      siteConfig,
      clock,
      mode: 'private',
    });
    const p1Updated = { ...p1, given_name: 'Updated Peer' };
    const peerStored = await peerCache.rebuildAndStore(makeSnap(asRevisionId(11), p1Updated));
    currentHeadRev = asRevisionId(11);
    headSpy.mockClear();
    getSpy.mockClear();
    const afterStale = await readService.getBundle({ ifNoneMatch: null });
    expect(afterStale.status).toBe('hit');
    if (afterStale.status === 'hit') {
      expect(afterStale.object.revision_id).toBe(11);
      expect(afterStale.object.etag).toBe(peerStored.etag);
      if (typeof afterStale.object.body !== 'string') {
        await afterStale.object.body.cancel();
      }
    }
    expect(headSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).toHaveBeenCalledTimes(1);

    // 5. Cold isolate (hasWarmMemo() === false) executes D1 headRev and R2 getCached in parallel
    const coldBucket = cloneColdView();
    const coldCache = new R2IncrementalPatchBundleCache({
      bucket: coldBucket,
      siteConfig,
      clock,
      mode: 'private',
    });
    expect(coldCache.hasWarmMemo()).toBe(false);

    let resolveD1!: (rev: ReturnType<typeof asRevisionId>) => void;
    let r2StartedBeforeD1Resolved = false;
    const origColdGet = coldBucket.get.bind(coldBucket);
    vi.spyOn(coldBucket, 'get').mockImplementation(async (key) => {
      r2StartedBeforeD1Resolved = true;
      resolveD1(asRevisionId(11));
      return origColdGet(key);
    });
    const coldRepo = {
      getHeadRevisionId: vi.fn(
        () =>
          new Promise<ReturnType<typeof asRevisionId>>((resolve) => {
            resolveD1 = resolve;
          })
      ),
      loadActiveSnapshot: vi.fn(async () => snapshot),
    };
    const coldReadService = new BundleReadService({
      repository: coldRepo as unknown as ConstructorParameters<typeof BundleReadService>[0]['repository'],
      bundleCache: coldCache,
      clock,
      siteConfig,
      mode: 'private',
    });

    const coldRes = await coldReadService.getBundle({ ifNoneMatch: null });
    expect(r2StartedBeforeD1Resolved).toBe(true);
    expect(coldRes.status).toBe('hit');
    if (coldRes.status === 'hit' && typeof coldRes.object.body !== 'string') {
      await coldRes.object.body.cancel();
    }

    // 6. Rollback/ahead protection: memo.revision > expectedRevisionId must miss (no stale ahead hit)
    expect(cache.getCachedFromMemo(null, asRevisionId(9))).toEqual({ status: 'miss' });

    // 7. Cross-mode isolation: warm 'private' memo must never satisfy a 'public' cache on the same bucket
    const publicCacheSameBucket = new R2IncrementalPatchBundleCache({
      bucket,
      siteConfig,
      clock,
      mode: 'public',
    });
    expect(publicCacheSameBucket.hasWarmMemo()).toBe(false);
    expect(publicCacheSameBucket.getCachedFromMemo(null, asRevisionId(11))).toEqual({ status: 'miss' });

    // 8. Metadata-only headCached() verifies R2 object via bucket.head() with zero bucket.get() calls
    headSpy.mockClear();
    getSpy.mockClear();
    const headHit = await cache.headCached();
    expect(headHit.status).toBe('hit');
    if (headHit.status === 'hit') {
      expect(headHit.metadata.revision_id).toBe(11);
      expect(headHit.metadata.etag).toBe(peerStored.etag);
      expect(headHit.metadata.byteLength).toBeGreaterThan(0);
    }
    expect(headSpy).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();

    // Cross-mode headCached() misses cleanly without downloading body
    expect(await publicCacheSameBucket.headCached()).toEqual({ status: 'miss' });
    expect(getSpy).not.toHaveBeenCalled();

    // Empty bucket headCached() misses cleanly
    const emptyMem = createMemoryR2Bucket();
    const emptyCache = new R2IncrementalPatchBundleCache({
      bucket: emptyMem.bucket,
      siteConfig,
      clock,
      mode: 'private',
    });
    expect(await emptyCache.headCached()).toEqual({ status: 'miss' });
  });
});
