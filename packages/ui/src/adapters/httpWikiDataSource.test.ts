import { asBatchId, asRevisionId } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { ARCHIVE_CACHE_STORE_NAME } from './httpWiki/bundleIdbCache.js';
import { normalizeConflict } from './httpWiki/httpClient.js';
import { HttpWikiDataSource } from './httpWikiDataSource.js';

function installFakeIndexedDb(): { restore: () => void; stores: Map<string, Map<string, unknown>> } {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const stores = new Map<string, Map<string, unknown>>();
  const factory: IDBFactory = {
    cmp: (first: unknown, second: unknown): number =>
      first === second ? 0 : String(first) < String(second) ? -1 : 1,
    databases: async (): Promise<IDBDatabaseInfo[]> => [],
    deleteDatabase: (): IDBOpenDBRequest => ({}) as IDBOpenDBRequest,
    open: (): IDBOpenDBRequest => {
      const req = {
        result: undefined as unknown,
        onupgradeneeded: null as ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null,
        onsuccess: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onerror: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onblocked: null as ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null,
      } as IDBOpenDBRequest;
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (name: string) => stores.has(name) } as DOMStringList,
          onversionchange: null,
          createObjectStore: (name: string) => {
            if (!stores.has(name)) {
              stores.set(name, new Map());
            }
            return {} as IDBObjectStore;
          },
          close: () => {},
          transaction: (storeName: string) => {
            const tx = {
              oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
              onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
              onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
              objectStore: (name: string) => {
                const backing = stores.get(name)!;
                return {
                  get: (key: IDBValidKey) => {
                    const getReq = {
                      result: undefined as unknown,
                      onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                      onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                    } as IDBRequest;
                    queueMicrotask(() => {
                      const found = backing.get(String(key));
                      Object.assign(getReq, {
                        result: found === undefined ? undefined : structuredClone(found),
                      });
                      getReq.onsuccess?.call(getReq, new Event('success'));
                      tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                    });
                    return getReq;
                  },
                  put: (value: unknown) => {
                    const putReq = {
                      result: undefined as unknown,
                      onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                      onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                    } as IDBRequest;
                    queueMicrotask(() => {
                      if (typeof value === 'object' && value !== null && 'key' in value) {
                        backing.set(String(value.key), structuredClone(value));
                      }
                      putReq.onsuccess?.call(putReq, new Event('success'));
                      tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                    });
                    return putReq;
                  },
                  clear: () => {
                    const clearReq = {
                      result: undefined as unknown,
                      onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                      onerror: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                    } as IDBRequest;
                    queueMicrotask(() => {
                      backing.clear();
                      clearReq.onsuccess?.call(clearReq, new Event('success'));
                      tx.oncomplete?.call(tx as IDBTransaction, new Event('complete'));
                    });
                    return clearReq;
                  },
                } as IDBObjectStore;
              },
            };
            if (!stores.has(storeName)) {
              throw new Error(`Missing store ${storeName}`);
            }
            return tx as IDBTransaction;
          },
        } as IDBDatabase;
        Object.assign(req, { result: db });
        if (!stores.has(ARCHIVE_CACHE_STORE_NAME)) {
          req.onupgradeneeded?.call(req, new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        req.onsuccess?.call(req, new Event('success'));
      });
      return req;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: factory,
  });

  return {
    stores,
    restore: () => {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'indexedDB');
      }
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('HttpWikiDataSource', () => {
  it('sends If-None-Match on repeat loadArchive and returns cached bundle on 304', async () => {
    const requests: RequestInit[] = [];
    const bundlePayload = {
      meta: {
        build_mode: 'private',
        generated_at: '2026-11-24T00:00:00Z',
        max_revision_id: 7,
        counts: {
          people: 0,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    const ds = new HttpWikiDataSource({
      fetchImpl: async (_url, init) => {
        requests.push(init ?? {});
        if (requests.length === 1) {
          return jsonResponse(bundlePayload, 200, { etag: '"r7"' });
        }
        return new Response(null, { status: 304, headers: { etag: '"r7"' } });
      },
    });

    const first = await ds.loadArchive();
    expect(first.notModified).toBe(false);
    expect(first.etag).toBe('"r7"');

    const second = await ds.loadArchive();
    expect(second.notModified).toBe(true);
    expect(second.bundle.meta.max_revision_id).toBe(7);
    const headers = requests[1]?.headers as Record<string, string>;
    expect(headers['if-none-match']).toBe('"r7"');
  });

  it('maps HTTP 409 Conflict envelope into structured { ok: false, conflict }', async () => {
    const ds = new HttpWikiDataSource({
      fetchImpl: async () =>
        jsonResponse(
          {
            error: {
              code: 'OPTIMISTIC_CONFLICT',
              message: 'Entity person/p_1 was modified by another editor.',
              details: {
                kind: 'conflict',
                entity_type: 'person',
                entity_id: 'p_1',
                expected_parent_revision_id: 3,
                server_revision_id: 4,
                server_entity: { id: 'p_1', full_name: 'Clara Barton' },
                server_deleted_at: null,
                last_author_name: 'Jane Editor',
                last_updated_at: '2026-11-24T12:00:00Z',
                diff: {
                  fields: [
                    {
                      path: 'full_name',
                      kind: 'changed',
                      before: 'Clara Barton',
                      after: 'Clarissa Barton',
                    },
                  ],
                  addedCount: 0,
                  removedCount: 0,
                  changedCount: 1,
                  hasChanges: true,
                },
              },
            },
          },
          409
        ),
    });

    const res = await ds.updateEntity('person', 'p_1', {
      data: { id: 'p_1', full_name: 'Clarissa Barton' },
      expected_parent_revision_id: asRevisionId(3),
      summary: 'Update full name',
      has_primary_source: true,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.conflict.server_revision_id).toBe(4);
      expect(res.conflict.last_author_name).toBe('Jane Editor');
    }
  });

  it('supports revisions, batch revert, talk, uploadMedia AbortSignal, and admin endpoints', async () => {
    const calls: { url: string; method: string; hasSignal: boolean; headers: Headers }[] = [];
    const ds = new HttpWikiDataSource({
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ url, method, hasSignal: Boolean(init?.signal), headers: new Headers(init?.headers) });
        if (url === '/api/auth/me') {
          return jsonResponse({
            session: { authenticated: true, principal_kind: 'user', role: 'admin', email: 'a@example.com' },
            capabilities: {
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
            },
          });
        }
        if (url.startsWith('/api/batches/batch_1/revert')) {
          return jsonResponse({ revisions: [], etag: '"r9"' }, 201);
        }
        if (url === '/api/media/upload') {
          return jsonResponse({
            media: { id: 'm1', kind: 'portrait', file: '/media/abc.jpg', caption: 'Portrait' },
            url: '/media/abc.jpg',
            revision: {
              revision_id: 10,
              batch_id: null,
              entity_type: 'media',
              entity_id: 'm1',
              parent_revision_id: null,
              action: 'create',
              reverted_revision_id: null,
              author_id: 'a@example.com',
              author_name: 'Admin',
              author_type: 'human',
              summary: 'Upload portrait',
              has_primary_source: true,
              before_json: null,
              after_json: { id: 'm1' },
              created_at: '2026-11-24T00:00:00Z',
            },
            etag: '"r10"',
          });
        }
        if (url === '/api/admin/agent-tokens' && method === 'POST') {
          return jsonResponse(
            {
              token_id: 'tok_1',
              label: 'Research CLI',
              scope: 'write_batch',
              plaintext_secret: 'klm_secret_once',
            },
            201
          );
        }
        return jsonResponse({ ok: true });
      },
    });

    const sessionRes = await ds.getSession();
    expect(sessionRes.session.role).toBe('admin');

    const batchRes = await ds.revertBatch(asBatchId('batch_1'), 'Undo research wave');
    expect(batchRes.etag).toBe('"r9"');

    const controller = new AbortController();
    const form = new FormData();
    const uploadRes = await ds.uploadMedia(form, { signal: controller.signal });
    expect(uploadRes.url).toBe('/media/abc.jpg');
    const uploadCall = calls.find((c) => c.url === '/api/media/upload');
    expect(uploadCall?.hasSignal).toBe(true);
    expect(uploadCall?.headers.get('X-Kinloom-Changeset-Version')).toBe('1');

    const tokenRes = await ds.admin.createAgentToken({ label: 'Research CLI', scope: 'write_batch' });
    expect(tokenRes.plaintext_secret).toBe('klm_secret_once');
  });

  it('supports loadPronunciations, upsertPronunciationTerm, generatePronunciationAudio, and rejects malformed JSON envelopes', async () => {
    const requests: Array<{ url: string; method: string; credentials?: RequestCredentials }> = [];
    let notFoundPronunciations = false;
    let corruptSession = false;

    const ds = new HttpWikiDataSource({
      apiBaseUrl: 'https://archive.example.test',
      fetchImpl: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        requests.push({
          url,
          method,
          ...(init?.credentials !== undefined ? { credentials: init.credentials } : {}),
        });

        if (url.endsWith('/api/pronunciations') && method === 'GET') {
          if (notFoundPronunciations) {
            return new Response('Not found', { status: 404 });
          }
          return jsonResponse({
            pronunciations: {
              Alder: { phonetic: 'AWL-der', ipa: '/ˈɔːl.dər/', language: 'en-US' },
            },
          });
        }
        if (url.endsWith('/api/pronunciations/Alder') && method === 'PUT') {
          return jsonResponse({
            term: 'Alder',
            pronunciation: { phonetic: 'AHL-der', ipa: '/ˈɑːl.dər/' },
            pronunciations: {
              Alder: { phonetic: 'AHL-der', ipa: '/ˈɑːl.dər/' },
            },
          });
        }
        if (url.endsWith('/api/pronunciation/generate') && method === 'POST') {
          return jsonResponse({
            audio_url: '/media/audio/alder.mp3',
            content_type: 'audio/mpeg',
            size_bytes: 1234,
          });
        }
        if (url.endsWith('/api/auth/me') && corruptSession) {
          return jsonResponse({ session: 'not-an-object' });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const loaded = await ds.loadPronunciations();
    expect(loaded?.['Alder']?.phonetic).toBe('AWL-der');
    expect(requests[0]).toEqual({
      url: 'https://archive.example.test/api/pronunciations',
      method: 'GET',
      credentials: 'same-origin',
    });

    notFoundPronunciations = true;
    expect(await ds.loadPronunciations()).toBeUndefined();

    const upserted = await ds.upsertPronunciationTerm('Alder', {
      phonetic: 'AHL-der',
      ipa: '/ˈɑːl.dər/',
    });
    expect(upserted.pronunciations['Alder']?.phonetic).toBe('AHL-der');

    const generated = await ds.generatePronunciationAudio({
      entity_type: 'person',
      entity_id: 'per_1',
      text: 'Alder',
      phonetic: 'AHL-der',
    });
    expect(generated.audio_url).toBe('/media/audio/alder.mp3');

    corruptSession = true;
    await expect(ds.getSession()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });
  });

  it('rejects malformed archive bundles, malformed revisions, and invalid media checklist items with INVALID_API_RESPONSE', async () => {
    let mode: 'bad-bundle' | 'bad-rev-type' | 'bad-rev-action' | 'bad-rev-author' | 'bad-checklist' =
      'bad-bundle';

    const ds = new HttpWikiDataSource({
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === '/api/bundle') {
          return jsonResponse({
            meta: {
              build_mode: 'public',
              generated_at: '2026-11-24T00:00:00Z',
              counts: {
                people: 0,
                living_redacted: 0,
                events: 0,
                residence_spans: 0,
                places: 0,
                sources: 0,
              },
            },
            // Missing required top-level bundle arrays
          });
        }
        if (url.startsWith('/api/revisions')) {
          const baseRev = {
            revision_id: 11,
            batch_id: null,
            entity_type: 'person',
            entity_id: 'per_1',
            parent_revision_id: null,
            action: 'update',
            reverted_revision_id: null,
            author_id: 'editor@example.test',
            author_name: 'Editor',
            author_type: 'human',
            summary: 'Edit',
            has_primary_source: true,
            before_json: null,
            after_json: { id: 'per_1' },
            created_at: '2026-11-24T00:00:00Z',
          };
          const badRev =
            mode === 'bad-rev-type'
              ? { ...baseRev, entity_type: 'unknown_entity' }
              : mode === 'bad-rev-action'
                ? { ...baseRev, action: 'obliterate' }
                : { ...baseRev, author_type: 'mystery_bot' };
          return jsonResponse({ items: [badRev], next_cursor: null });
        }
        if (url.endsWith('data/media-checklist.json')) {
          return jsonResponse({ items: [{ id: 'bad_item', title: 'Missing required fields' }] });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    await expect(ds.loadArchive()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });

    mode = 'bad-rev-type';
    await expect(ds.listRevisions()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });

    mode = 'bad-rev-action';
    await expect(ds.listRevisions()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });

    mode = 'bad-rev-author';
    await expect(ds.listRevisions()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });

    mode = 'bad-checklist';
    await expect(ds.loadMediaChecklist()).rejects.toMatchObject({
      name: 'ApiClientError',
      code: 'INVALID_API_RESPONSE',
    });
  });

  it('skips /data/readings.json and /data/media-checklist.json fetches when capabilities or options disable them', async () => {
    const requestedUrls: string[] = [];
    const ds = new HttpWikiDataSource({
      fetchImpl: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === '/api/auth/me') {
          return jsonResponse({
            session: { authenticated: true, principal_kind: 'user', role: 'viewer', email: 'v@example.com' },
            capabilities: {
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: true,
              hasTalk: false,
              canManageSite: false,
              canReadArchive: true,
              hasReadings: false,
              hasMediaChecklist: false,
            },
          });
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const sessionRes = await ds.getSession();
    expect(sessionRes.capabilities.canReadArchive).toBe(true);
    expect(sessionRes.capabilities.hasReadings).toBe(false);
    expect(sessionRes.capabilities.hasMediaChecklist).toBe(false);

    expect(await ds.loadReadings()).toBeNull();
    expect(await ds.loadMediaChecklist()).toEqual([]);
    expect(requestedUrls).toEqual(['/api/auth/me']);

    const explicitOptDs = new HttpWikiDataSource({
      hasReadings: false,
      hasMediaChecklist: false,
      fetchImpl: async (input) => {
        requestedUrls.push(String(input));
        return new Response('Not found', { status: 404 });
      },
    });
    expect(await explicitOptDs.loadReadings()).toBeNull();
    expect(await explicitOptDs.loadMediaChecklist()).toEqual([]);
    expect(requestedUrls).toEqual(['/api/auth/me']);
  });

  it('validates all malformed optimistic conflict envelopes in normalizeConflict', () => {
    const validBase = {
      kind: 'conflict',
      entity_type: 'person',
      entity_id: 'p_1',
      expected_parent_revision_id: 2,
      server_revision_id: 3,
      server_entity: { id: 'p_1' },
      server_deleted_at: null,
      last_author_name: 'Editor',
      last_updated_at: '2026-12-01T00:00:00Z',
      diff: {
        fields: [{ path: 'full_name', kind: 'added', after: 'Ada' }],
        addedCount: 1,
        removedCount: 0,
        changedCount: 0,
        hasChanges: true,
      },
    };

    expect(normalizeConflict({ ...validBase, kind: undefined, expected_parent_revision_id: null }).kind).toBe(
      'conflict'
    );
    expect(() => normalizeConflict(null)).toThrow('Invalid optimistic conflict details');
    expect(() => normalizeConflict({ ...validBase, kind: 'other' })).toThrow('Invalid conflict kind');
    expect(() => normalizeConflict({ ...validBase, entity_type: 'bogus' })).toThrow(
      'Invalid conflict entity_type'
    );
    expect(() => normalizeConflict({ ...validBase, entity_id: '' })).toThrow('Invalid conflict entity_id');
    expect(() => normalizeConflict({ ...validBase, expected_parent_revision_id: 0 })).toThrow(
      'Invalid conflict expected_parent_revision_id'
    );
    expect(() => normalizeConflict({ ...validBase, server_revision_id: -1 })).toThrow(
      'Invalid conflict server_revision_id'
    );
    expect(() => normalizeConflict({ ...validBase, server_entity: 'not-object' })).toThrow(
      'Invalid conflict server_entity'
    );
    expect(() => normalizeConflict({ ...validBase, server_deleted_at: 123 })).toThrow(
      'Invalid conflict server_deleted_at'
    );
    expect(() => normalizeConflict({ ...validBase, last_author_name: 42 })).toThrow(
      'Invalid conflict author or timestamp'
    );
    expect(() => normalizeConflict({ ...validBase, diff: null })).toThrow('Invalid conflict diff summary');
    expect(() => normalizeConflict({ ...validBase, diff: { ...validBase.diff, fields: 'bad' } })).toThrow(
      'Invalid conflict diff.fields'
    );
    expect(() => normalizeConflict({ ...validBase, diff: { ...validBase.diff, fields: [null] } })).toThrow(
      'Invalid conflict diff field entry'
    );
    expect(() =>
      normalizeConflict({ ...validBase, diff: { ...validBase.diff, fields: [{ path: 'a', kind: 'bogus' }] } })
    ).toThrow('Invalid conflict diff field kind');
    expect(() => normalizeConflict({ ...validBase, diff: { ...validBase.diff, addedCount: -1 } })).toThrow(
      'Invalid conflict diff counts'
    );
  });

  it('seeds 304 Not Modified from IndexedDB across fresh instances, isolates principals, and wipes on 401 and logout', async () => {
    const idb = installFakeIndexedDb();
    const bundleV15 = {
      meta: {
        build_mode: 'private',
        generated_at: '2026-11-24T00:00:00Z',
        max_revision_id: 15,
        counts: {
          people: 0,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };

    try {
      const ds1 = new HttpWikiDataSource({
        apiBaseUrl: 'https://archive.example.test',
        fetchImpl: async () => jsonResponse(bundleV15, 200, { etag: '"r15"' }),
      });
      const loaded = await ds1.loadArchive();
      await ds1.writeCachedArchive('user:alice@example.org', {
        bundle: loaded.bundle,
        etag: loaded.etag,
      });

      const seenIfNoneMatch: Array<string | undefined> = [];
      let nextStatus: 304 | 401 = 304;
      const ds2 = new HttpWikiDataSource({
        apiBaseUrl: 'https://archive.example.test',
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/api/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          const headers = init?.headers as Record<string, string> | undefined;
          seenIfNoneMatch.push(headers?.['if-none-match']);
          if (nextStatus === 401) {
            return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }, 401);
          }
          return new Response(null, { status: 304, headers: { etag: '"r15"' } });
        },
      });

      expect(await ds2.readCachedArchive('user:bob@example.org')).toBeNull();
      const seeded = await ds2.readCachedArchive('user:alice@example.org');
      expect(seeded?.etag).toBe('"r15"');
      expect(seeded?.bundle.meta.max_revision_id).toBe(15);

      const revalidated = await ds2.loadArchive({ ifNoneMatch: '"r15"' });
      expect(revalidated.notModified).toBe(true);
      expect(revalidated.etag).toBe('"r15"');
      expect(revalidated.bundle.meta.max_revision_id).toBe(15);
      expect(seenIfNoneMatch).toEqual(['"r15"']);

      nextStatus = 401;
      await expect(ds2.loadArchive({ ifNoneMatch: '"r15"' })).rejects.toMatchObject({
        name: 'ApiClientError',
        status: 401,
      });
      await vi.waitFor(async () => {
        expect(await ds2.readCachedArchive('user:alice@example.org')).toBeNull();
      });

      await ds2.writeCachedArchive('user:alice@example.org', {
        bundle: loaded.bundle,
        etag: '"r15"',
      });
      expect(await ds2.readCachedArchive('user:alice@example.org')).not.toBeNull();

      await ds2.logout();
      await vi.waitFor(async () => {
        expect(await ds2.readCachedArchive('user:alice@example.org')).toBeNull();
      });
    } finally {
      idb.restore();
    }
  });

  it('recovers unconditionally when a 304 arrives without a seeded in-memory bundle', async () => {
    const bundleV22 = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-11-24T00:00:00Z',
        max_revision_id: 22,
        counts: {
          people: 0,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
        },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };
    const seenHeaders: Array<string | undefined> = [];
    const ds = new HttpWikiDataSource({
      fetchImpl: async (_input, init) => {
        const headers = init?.headers as Record<string, string> | undefined;
        seenHeaders.push(headers?.['if-none-match']);
        if (seenHeaders.length === 1) {
          return new Response(null, { status: 304, headers: { etag: '"r22"' } });
        }
        return jsonResponse(bundleV22, 200, { etag: '"r22"' });
      },
    });

    const result = await ds.loadArchive({ ifNoneMatch: '"r22"' });
    expect(result.notModified).toBe(false);
    expect(result.etag).toBe('"r22"');
    expect(result.bundle.meta.max_revision_id).toBe(22);
    expect(seenHeaders).toEqual(['"r22"', undefined]);
  });

  it('parses all 15 InvitePreviewDestinationKind values in previewInvite and drops invalid payloads', async () => {
    const allKinds = [
      'person',
      'place',
      'tree',
      'map',
      'kinship',
      'stories',
      'story',
      'recipes',
      'recipe',
      'book',
      'podcast',
      'time',
      'evidence',
      'places',
      'media',
    ] as const;

    for (const kind of allKinds) {
      const ds = new HttpWikiDataSource({
        fetchImpl: async () =>
          jsonResponse({
            status: 'active',
            label: 'Shared by Clara Alder',
            expires_at: '2026-12-31T00:00:00Z',
            destination: { kind, title: `Preview for ${kind}` },
          }),
      });
      const preview = await ds.previewInvite('tok_valid', { next: `/${kind}` });
      expect(preview.destination).toEqual({ kind, title: `Preview for ${kind}` });
    }

    const unknownKindDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        jsonResponse({
          status: 'active',
          label: null,
          expires_at: null,
          destination: { kind: 'unknown_kind', title: 'Should drop' },
        }),
    });
    expect((await unknownKindDs.previewInvite('tok_valid')).destination).toBeNull();

    const blankTitleDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        jsonResponse({
          status: 'active',
          label: null,
          expires_at: null,
          destination: { kind: 'evidence', title: '   ' },
        }),
    });
    expect((await blankTitleDs.previewInvite('tok_valid')).destination).toBeNull();
  });

  it('retains trimmed description and relative /og/ imageUrl in previewInvite while dropping blank or external URLs', async () => {
    const validDs = new HttpWikiDataSource({
      fetchImpl: async () =>
        jsonResponse({
          status: 'active',
          label: 'Shared by Clara Alder',
          expires_at: '2026-12-31T00:00:00Z',
          destination: {
            kind: 'story',
            title: '  Harvest Summer at Miller Creek  ',
            description: '  Fourteen relatives gathered at the stone farmhouse after harvest.  ',
            imageUrl: '  /og/story/harvest-summer.png?og=v1.abc123  ',
          },
        }),
    });
    const validPreview = await validDs.previewInvite('tok_valid', { next: '/stories/harvest-summer' });
    expect(validPreview.destination).toEqual({
      kind: 'story',
      title: 'Harvest Summer at Miller Creek',
      description: 'Fourteen relatives gathered at the stone farmhouse after harvest.',
      imageUrl: '/og/story/harvest-summer.png?og=v1.abc123',
    });

    const unsafeUrls = [
      'https://evil.example.com/og/person/per_arthur.png',
      '/og/../api/auth/logout',
      '/og/story/../../secret.png',
      '/og/./story/test.png',
      '/og/story\\..\\secret.png',
      '/og//evil.example.com/card.png',
    ];
    for (const unsafeImageUrl of unsafeUrls) {
      const unsafeUrlDs = new HttpWikiDataSource({
        fetchImpl: async () =>
          jsonResponse({
            status: 'active',
            label: null,
            expires_at: null,
            destination: {
              kind: 'person',
              title: 'Arthur Alder',
              description: '   ',
              imageUrl: unsafeImageUrl,
            },
          }),
      });
      const unsafePreview = await unsafeUrlDs.previewInvite('tok_valid', { next: '/person/arthur-alder' });
      expect(unsafePreview.destination).toEqual({
        kind: 'person',
        title: 'Arthur Alder',
      });
    }
  });

  it('fetches and sanitizes signed ?og= previews via previewOgDestination', async () => {
    const requestedUrls: string[] = [];
    const ds = new HttpWikiDataSource({
      fetchImpl: async (input) => {
        requestedUrls.push(String(input));
        return jsonResponse({
          destination: {
            kind: 'person',
            title: 'Arthur Alder (1898–1974)',
            description: 'Shipwright in Portland, Oregon.',
            imageUrl: '/og/person/per_arthur.png?og=v1.signedkey123',
          },
        });
      },
    });

    const preview = await ds.previewOgDestination({
      path: '/person/arthur-alder',
      og: 'v1.signedkey123',
    });
    expect(requestedUrls).toEqual(['/api/og/preview?path=%2Fperson%2Farthur-alder&og=v1.signedkey123']);
    expect(preview).toEqual({
      destination: {
        kind: 'person',
        title: 'Arthur Alder (1898–1974)',
        description: 'Shipwright in Portland, Oregon.',
        imageUrl: '/og/person/per_arthur.png?og=v1.signedkey123',
      },
    });

    const nullDs = new HttpWikiDataSource({
      fetchImpl: async () => jsonResponse({ destination: null }),
    });
    expect(await nullDs.previewOgDestination({ path: '/person/living', og: 'v1.bad' })).toEqual({
      destination: null,
    });

    const badShapeDs = new HttpWikiDataSource({
      fetchImpl: async () => jsonResponse({ ok: true }),
    });
    await expect(
      badShapeDs.previewOgDestination({ path: '/person/arthur-alder', og: 'v1.signedkey123' })
    ).rejects.toThrow('Invalid OG preview response');
  });
});
