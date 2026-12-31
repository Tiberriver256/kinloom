import {
  type ArchiveBundle,
  asRevisionId,
  type KinloomServerPorts,
  KinloomSiteConfigSchema,
  type PluginDatabasePort,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createWeeklyDigestPlugin } from '../weeklyDigestPlugin.js';
import { compileLiveDigest, createDigestRevisionCache, tryLoadFreshPublicBundle } from './digestCompiler.js';
import { InMemoryWeeklyDigestStore } from './store.js';

describe('tryLoadFreshPublicBundle', () => {
  it('ignores stream cancel rejections on revision mismatch', async () => {
    const body = {
      cancel: vi.fn().mockRejectedValue(new Error('stream already closed')),
    } as unknown as ReadableStream<Uint8Array>;

    const bundleCache = {
      getCached: vi.fn().mockResolvedValue({
        status: 'hit',
        object: {
          revision_id: asRevisionId(1),
          etag: '"etag-old"',
          body,
        },
      }),
      rebuildAndStore: vi.fn(),
    } as unknown as NonNullable<KinloomServerPorts['bundleCache']>;

    const result = await tryLoadFreshPublicBundle(bundleCache, asRevisionId(2));
    expect(result).toBeNull();
    expect(body.cancel).toHaveBeenCalledTimes(1);
  });

  it('ignores stream cancel rejections when parsedBundle is already present', async () => {
    const body = {
      cancel: vi.fn().mockRejectedValue(new Error('stream already closed')),
    } as unknown as ReadableStream<Uint8Array>;
    const publicBundle = {
      meta: { build_mode: 'public' },
      people: [],
      events: [],
      places: [],
      sources: [],
    } as unknown as ArchiveBundle;

    const bundleCache = {
      getCached: vi.fn().mockResolvedValue({
        status: 'hit',
        object: {
          revision_id: asRevisionId(1),
          etag: '"etag-1"',
          body,
          parsedBundle: publicBundle,
        },
      }),
      rebuildAndStore: vi.fn(),
    } as unknown as NonNullable<KinloomServerPorts['bundleCache']>;

    const result = await tryLoadFreshPublicBundle(bundleCache, asRevisionId(1));
    expect(result).toEqual({
      revisionId: asRevisionId(1),
      bundle: publicBundle,
    });
    expect(body.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('createWeeklyDigestPlugin store resolution', () => {
  it('instantiates SqlWeeklyDigestStore when pluginDb is provided without storeOverride', async () => {
    const plugin = createWeeklyDigestPlugin();
    const batch = vi.fn().mockResolvedValue([]);
    const pluginDb = {
      query: vi.fn().mockResolvedValue([]),
      first: vi.fn().mockResolvedValue(null),
      run: vi.fn().mockResolvedValue({ changes: 1 }),
      batch,
    } as unknown as PluginDatabasePort;

    await plugin.onUserDeleted?.({
      email: 'alex@example.com',
      deletedAt: '2026-04-08T00:00:00.000Z',
      pluginDb,
    });

    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('shares DigestRevisionCache entries across distinct per-request repository wrappers via getCacheIdentity()', async () => {
    const siteConfig = KinloomSiteConfigSchema.parse({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_GEDCOM',
      },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
      },
    });
    const basePorts = createInMemoryServerPorts(siteConfig, {
      initialIso: '2026-06-15T12:00:00.000Z',
    });
    const sharedIdentity = { id: 'shared-d1-db' };
    let loadCalls = 0;

    const wrapRepository = () => ({
      ...basePorts.repository,
      getCacheIdentity: () => sharedIdentity,
      loadActiveSnapshot: async () => {
        loadCalls += 1;
        return basePorts.repository.loadActiveSnapshot();
      },
      ...(basePorts.repository.loadActiveEntitiesByTypes
        ? {
            loadActiveEntitiesByTypes: async (
              ...args: Parameters<NonNullable<typeof basePorts.repository.loadActiveEntitiesByTypes>>
            ) => {
              loadCalls += 1;
              return basePorts.repository.loadActiveEntitiesByTypes!(...args);
            },
          }
        : {}),
    });

    const cache = createDigestRevisionCache();
    const store = new InMemoryWeeklyDigestStore();
    const deps = { cache, settingsOptions: {} };
    const params = {
      windowStart: '2026-06-08T00:00:00.000Z',
      windowEnd: '2026-06-15T00:00:00.000Z',
      triggerKind: 'manual' as const,
    };

    // First wrapper populates the quiet-week cache keyed by sharedIdentity.
    await compileLiveDigest(
      deps,
      { ...basePorts, repository: wrapRepository() },
      siteConfig,
      'public',
      store,
      params
    );
    const callsAfterFirst = loadCalls;
    expect(callsAfterFirst).toBeGreaterThan(0);

    // Distinct wrapper with the same getCacheIdentity() hits the shared WeakMap cache with zero extra entity scans.
    await compileLiveDigest(
      deps,
      { ...basePorts, repository: wrapRepository() },
      siteConfig,
      'public',
      store,
      params
    );
    expect(loadCalls).toBe(callsAfterFirst);
  });
});
