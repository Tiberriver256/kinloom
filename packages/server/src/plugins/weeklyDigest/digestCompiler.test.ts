import {
  type ArchiveBundle,
  asRevisionId,
  type KinloomServerPorts,
  type PluginDatabasePort,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createWeeklyDigestPlugin } from '../weeklyDigestPlugin.js';
import { tryLoadFreshPublicBundle } from './digestCompiler.js';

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
});
