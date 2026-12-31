import { asRevisionId, getPublicPwaAssetSpec, KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import {
  base64UrlDecodeString,
  bytesToStream,
  hmacSignBase64Url,
  hmacVerifyBase64Url,
  matchesIfNoneMatch,
  readBodyToString,
  sha256Bytes,
} from '../crypto.js';
import { createPublicPwaRouteHandler, normalizePublicPwaAssetResponse } from '../http/routes/pwaRoutes.js';
import { issueOAuthAccessToken, verifyOAuthAccessToken } from '../plugins/mcpServer/mcpOAuth.js';
import {
  createRecipesRuntimeContext,
  isMissingRecipesTableError,
} from '../plugins/recipes/runtimeContext.js';
import { compileLivingNamePatternFromStore, type LivingNamePatternStore } from './livingPrivacy.js';
import { invalidatePluginSettingsReadCache } from './pluginSettingsCache.js';

describe('server perf fixes: caches, crypto key bounds, and PWA body cancellation', () => {
  it('shares compiled living-name patterns across per-request repository wrappers via getCacheIdentity()', async () => {
    const siteConfig = KinloomSiteConfigSchema.parse({
      site: {
        title: 'Synthetic Family Archive',
        familyName: 'Garcia',
        gedcomSourceName: 'SYNTHETIC_GEDCOM',
      },
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    });
    const sharedDbIdentity = { db: 'd1-living-cache' };
    let batchCalls = 0;

    const makeWrapper = (): LivingNamePatternStore => ({
      getCacheIdentity: () => sharedDbIdentity,
      getHeadRevisionId: async () => asRevisionId(7),
      getLivingPersonIds: async () => new Set(['per_living_1']),
      getEntity: async () => null,
      getEntitiesBatch: async () => {
        batchCalls += 1;
        return new Map([
          [
            'person:per_living_1',
            {
              entity_type: 'person',
              entity_id: 'per_living_1',
              slug: 'alex-garcia',
              current_revision_id: asRevisionId(7),
              has_primary_source: false,
              deleted_at: null,
              updated_at: '2026-06-15T12:00:00.000Z',
              data: {
                id: 'per_living_1',
                slug: 'alex-garcia',
                full_name: 'Alex Garcia',
                given_name: 'Alex',
                surname: 'Garcia',
                alt_names: [],
                sex: 'U',
                is_living: true,
                lineage_group: 'extended',
                birth_edtf: '1990',
                death_edtf: '',
                portrait_url: null,
              },
            },
          ],
        ]);
      },
    });

    const p1 = await compileLivingNamePatternFromStore(makeWrapper(), siteConfig, 2026);
    const p2 = await compileLivingNamePatternFromStore(makeWrapper(), siteConfig, 2026);
    expect(p1).not.toBeNull();
    expect(p2).toBe(p1);
    expect(batchCalls).toBe(1);

    // Evicts oldest entry past MAX_LIVING_PATTERN_ENTRIES_PER_STORE (16) and resets on headRevisionId bump
    const stableStore = makeWrapper();
    for (let yr = 2027; yr <= 2044; yr += 1) {
      await compileLivingNamePatternFromStore(stableStore, siteConfig, yr);
    }
    const bumpedRevStore: LivingNamePatternStore = {
      getCacheIdentity: () => sharedDbIdentity,
      getHeadRevisionId: async () => asRevisionId(8),
      getLivingPersonIds: async () => new Set(['per_deleted', 'per_malformed']),
      getEntity: async () => null,
      getEntitiesBatch: async () =>
        new Map([
          [
            'person:per_deleted',
            {
              entity_type: 'person',
              entity_id: 'per_deleted',
              slug: 'deleted',
              current_revision_id: asRevisionId(8),
              has_primary_source: false,
              deleted_at: '2026-06-15T12:00:00.000Z',
              updated_at: '2026-06-15T12:00:00.000Z',
              data: {},
            },
          ],
          [
            'person:per_malformed',
            {
              entity_type: 'person',
              entity_id: 'per_malformed',
              slug: 'malformed',
              current_revision_id: asRevisionId(8),
              has_primary_source: false,
              deleted_at: null,
              updated_at: '2026-06-15T12:00:00.000Z',
              data: { invalid: true },
            },
          ],
        ]),
    };
    expect(await compileLivingNamePatternFromStore(bumpedRevStore, siteConfig, 2026)).toBeNull();
    // Second call hits cached null pattern cleanly
    expect(await compileLivingNamePatternFromStore(bumpedRevStore, siteConfig, 2026)).toBeNull();

    // Fallback when getEntitiesBatch and getCacheIdentity are absent, including malformed rows
    const noIdentityStore: LivingNamePatternStore = {
      getHeadRevisionId: async () => asRevisionId(1),
      getLivingPersonIds: async () => new Set(['per_missing']),
      getEntity: async () => null,
    };
    expect(await compileLivingNamePatternFromStore(noIdentityStore, siteConfig, 2026)).toBeNull();
    const getEntityOnlyStore: LivingNamePatternStore = {
      getCacheIdentity: () => null as unknown as object,
      getHeadRevisionId: async () => asRevisionId(0),
      getEntity: async (_type, id) => {
        if (id === 'per_bad') {
          return {
            entity_type: 'person',
            entity_id: 'per_bad',
            slug: 'bad',
            current_revision_id: asRevisionId(1),
            has_primary_source: false,
            deleted_at: null,
            updated_at: '2026-06-15T12:00:00.000Z',
            data: { invalid: true },
          };
        }
        return {
          entity_type: 'person',
          entity_id: 'per_living_2',
          slug: 'zhang-wei',
          current_revision_id: asRevisionId(1),
          has_primary_source: false,
          deleted_at: null,
          updated_at: '2026-06-15T12:00:00.000Z',
          data: {
            id: 'per_living_2',
            slug: 'zhang-wei',
            full_name: 'Zhang Wei',
            given_name: 'Zhang',
            surname: 'Wei',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'extended',
            birth_edtf: '1992',
            death_edtf: '',
            portrait_url: null,
          },
        };
      },
    };
    const fallbackPattern = await compileLivingNamePatternFromStore(
      getEntityOnlyStore,
      siteConfig,
      2026,
      new Set(['per_bad', 'per_living_2'])
    );
    expect(fallbackPattern?.test('Zhang Wei')).toBe(true);
    expect(await compileLivingNamePatternFromStore(getEntityOnlyStore, siteConfig, 2026)).toBeNull();
  });

  it('caches HMAC keys in crypto.ts and mcpOAuth.ts, evicts past 32 keys, and clears rejected promises', async () => {
    const importSpy = vi.spyOn(crypto.subtle, 'importKey');
    try {
      const cryptoSecret = 'server-hmac-cache-secret-0123456789';
      const sig = await hmacSignBase64Url(cryptoSecret, 'payload-a');
      expect(await hmacVerifyBase64Url(cryptoSecret, 'payload-a', sig)).toBe(true);
      expect(importSpy).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 34; i += 1) {
        await hmacSignBase64Url(`server-hmac-evict-${i}`, 'payload');
      }

      importSpy.mockRejectedValueOnce(new Error('transient hmac import failure'));
      await expect(hmacSignBase64Url('server-hmac-transient-fail', 'payload')).rejects.toThrow(
        /transient hmac import failure/
      );
      const recoveredSig = await hmacSignBase64Url('server-hmac-transient-fail', 'payload');
      expect(await hmacVerifyBase64Url('server-hmac-transient-fail', 'payload', recoveredSig)).toBe(true);

      // mcpOAuth HMAC key cache
      importSpy.mockClear();
      const oauthSecret = 'mcp-oauth-cache-secret-0123456789';
      const issued = await issueOAuthAccessToken(
        {
          iss: 'https://archive.example.org',
          sub: 'alex@example.com',
          name: 'Alex Garcia',
          aud: 'https://archive.example.org/mcp',
        },
        oauthSecret
      );
      const verified = await verifyOAuthAccessToken(
        issued.accessToken,
        'https://archive.example.org',
        'https://archive.example.org/mcp',
        oauthSecret
      );
      expect(verified?.sub).toBe('alex@example.com');
      expect(importSpy).toHaveBeenCalledTimes(1);

      for (let i = 0; i < 34; i += 1) {
        await issueOAuthAccessToken(
          {
            iss: 'https://archive.example.org',
            sub: 'alex@example.com',
            name: 'Alex Garcia',
            aud: 'https://archive.example.org/mcp',
          },
          `mcp-oauth-evict-${i}`
        );
      }

      importSpy.mockRejectedValueOnce(new Error('transient oauth hmac import failure'));
      await expect(
        issueOAuthAccessToken(
          {
            iss: 'https://archive.example.org',
            sub: 'alex@example.com',
            name: 'Alex Garcia',
            aud: 'https://archive.example.org/mcp',
          },
          'mcp-oauth-transient-fail'
        )
      ).rejects.toThrow(/transient oauth hmac import failure/);
      const recoveredToken = await issueOAuthAccessToken(
        {
          iss: 'https://archive.example.org',
          sub: 'alex@example.com',
          name: 'Alex Garcia',
          aud: 'https://archive.example.org/mcp',
        },
        'mcp-oauth-transient-fail'
      );
      expect(recoveredToken.accessToken).toMatch(/^klm_oauth_/);
    } finally {
      importSpy.mockRestore();
    }
  });

  it('cancels dropped response bodies in normalizePublicPwaAssetResponse (HEAD/304) and invalid asset fallback', async () => {
    const manifestSpec = getPublicPwaAssetSpec('/site.webmanifest');
    expect(manifestSpec).not.toBeNull();

    let headCancelled = false;
    const headBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"name":"Archive"}'));
      },
      cancel() {
        headCancelled = true;
      },
    });
    const headRes = normalizePublicPwaAssetResponse(
      new Response(headBody, { status: 200, headers: { 'content-type': 'application/json' } }),
      manifestSpec!,
      true
    );
    expect(headRes.body).toBeNull();
    expect(headCancelled).toBe(true);

    let notModifiedCancelled = false;
    const fake304 = {
      status: 304,
      statusText: 'Not Modified',
      headers: new Headers(),
      body: {
        cancel: vi.fn(async () => {
          notModifiedCancelled = true;
        }),
      },
    } as unknown as Response;
    const res304 = normalizePublicPwaAssetResponse(fake304, manifestSpec!, false);
    expect(res304.status).toBe(304);
    expect(notModifiedCancelled).toBe(true);

    let fallbackCancelled = false;
    const siteConfig = KinloomSiteConfigSchema.parse({
      site: { title: 'Archive', familyName: 'Jones', gedcomSourceName: 'SYNTHETIC' },
    });
    const handler = createPublicPwaRouteHandler({
      siteConfig,
      assetHandler: {
        fetch: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('<html>SPA</html>'));
              },
              cancel() {
                fallbackCancelled = true;
              },
            }),
            { status: 200, headers: { 'content-type': 'text/html' } }
          ),
      },
    });
    const fallbackRes = await handler({
      request: new Request('https://archive.example.org/site.webmanifest'),
      pathname: '/site.webmanifest',
      method: 'GET',
    });
    expect(fallbackRes?.status).toBe(200);
    expect(fallbackCancelled).toBe(true);
  });

  it('caches recipes runtime settings within TTL and invalidates immediately on epoch bump or cachedSettings update', async () => {
    const siteConfig = KinloomSiteConfigSchema.parse({
      site: { title: 'Archive', familyName: 'Jones', gedcomSourceName: 'SYNTHETIC' },
    });
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-06-15T12:00:00.000Z' });
    const getSettingsSpy = vi.spyOn(ports.pluginSettingsStore, 'getSettings');

    const runtime = createRecipesRuntimeContext();
    const s1 = await runtime.resolveRuntimeSettings(ports);
    const s2 = await runtime.resolveRuntimeSettings(ports);
    expect(s1).toEqual(s2);
    expect(getSettingsSpy).toHaveBeenCalledTimes(1);

    // Epoch invalidation triggers a fresh read immediately
    await ports.pluginSettingsStore.savePluginSettings({
      pluginId: runtime.pluginId,
      values: { create_edit_min_role: 'admin' },
      secretMutations: [],
      updatedBy: 'steward@example.org',
      updatedAt: '2026-06-15T12:00:01.000Z',
    });
    invalidatePluginSettingsReadCache(ports.pluginSettingsStore, runtime.pluginId);
    const s3 = await runtime.resolveRuntimeSettings(ports);
    expect(s3.create_edit_min_role).toBe('admin');
    expect(getSettingsSpy).toHaveBeenCalledTimes(2);

    // Assigning runtime.cachedSettings (as onSettingsUpdated does) also invalidates the read cache
    runtime.cachedSettings = { ...runtime.initialSettings, show_home_widget: false };
    const s4 = await runtime.resolveRuntimeSettings(ports);
    expect(s4.create_edit_min_role).toBe('admin');
    expect(getSettingsSpy).toHaveBeenCalledTimes(3);
    // Warm hit returns cached non-null stored settings
    const s5 = await runtime.resolveRuntimeSettings(ports);
    expect(s5.create_edit_min_role).toBe('admin');
    expect(getSettingsSpy).toHaveBeenCalledTimes(3);

    // Without pluginSettingsStore returns cachedSettings directly
    const { pluginSettingsStore: _omittedSettingsStore, ...portsWithoutSettingsStore } = ports;
    const noStoreSettings = await runtime.resolveRuntimeSettings(portsWithoutSettingsStore);
    expect(noStoreSettings.show_home_widget).toBe(false);

    // Missing-table helper covers Error, Error.cause (Error and string), and bare string
    expect(
      isMissingRecipesTableError(
        new Error('outer', { cause: new Error('no such table: plugin_recipes_items') })
      )
    ).toBe(true);
    expect(
      isMissingRecipesTableError(new Error('outer', { cause: 'no such table: plugin_recipes_photos' }))
    ).toBe(true);
    expect(isMissingRecipesTableError('no such table: plugin_recipes_stars')).toBe(true);
    expect(isMissingRecipesTableError(12345)).toBe(false);

    // Crypto helper edge branches
    expect(await readBodyToString('plain-text')).toBe('plain-text');
    expect(await readBodyToString(bytesToStream(new TextEncoder().encode('stream-text')))).toBe(
      'stream-text'
    );
    expect(matchesIfNoneMatch(null, '"abc"')).toBe(false);
    expect(matchesIfNoneMatch('*', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('W/"abc", "def"', '"abc"')).toBe(true);
    expect(matchesIfNoneMatch('"other"', '"abc"')).toBe(false);
    expect(base64UrlDecodeString('!!!invalid!!!')).toBeNull();
    expect(await hmacVerifyBase64Url('secret', 'payload', '!!!invalid!!!')).toBe(false);
    const bytes = new Uint8Array([1, 2, 3]);
    expect((await sha256Bytes(bytes)).byteLength).toBe(32);
    expect((await sha256Bytes(bytes.buffer)).byteLength).toBe(32);
  });
});
