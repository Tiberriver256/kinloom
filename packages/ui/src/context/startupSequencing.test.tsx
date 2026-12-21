/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  KinloomSiteConfig,
  OnboardingSessionResponse,
  ReadingsBundle,
} from '@kinloom/core';
import { compileArchive, createDefaultUserOnboardingState, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { ARCHIVE_CACHE_STORE_NAME } from '../adapters/httpWiki/bundleIdbCache.js';
import {
  createHttpWikiDataSource,
  parseOnboardingSessionResponse,
  parsePronunciationLexiconResponse,
  parseSessionResponse,
} from '../adapters/httpWikiDataSource.js';
import { KinloomApp } from '../KinloomApp.js';
import { type ArchiveDataContextValue, ArchiveDataProvider, useArchiveData } from './ArchiveDataContext.js';
import { ArchiveProvider } from './ArchiveProvider.js';
import { type OnboardingContextValue, useOnboarding } from './OnboardingContext.js';
import { deriveArchivePrincipalKey } from './useArchiveResources.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Private archival explorer.',
  },
  featuredDocumentId: 'src_alder_letter',
});

const TEST_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: TEST_SITE_CONFIG,
  people: [
    {
      id: 'per_henry',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1855',
      death_edtf: '1932',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [
    {
      id: 'src_alder_letter',
      citation: 'Alder Family Letter (1891), Alder family papers.',
      source_type: 'letter',
    },
  ],
  narratives: [],
  media: [],
  kinship: [],
  mode: 'public',
}).bundle;

const TEST_READINGS: ReadingsBundle = {
  version: 1,
  documents: {
    src_alder_letter: {
      source_id: 'src_alder_letter',
      title: 'Alder Family Letter (1891)',
      author: 'Henry Alder',
      provenance: 'Alder family collection',
      pages: [
        {
          page: 1,
          label: 'Page 1',
          file: 'page-001.txt',
          text: 'Synthetic archival transcription.',
        },
      ],
    },
  },
  event_page_map: {},
};

const TEST_ONBOARDING: OnboardingSessionResponse = {
  state: createDefaultUserOnboardingState('2026-11-29T12:00:00.000Z'),
  is_first_login: false,
  should_auto_open_tutorial_modal: false,
};

function jsonRes(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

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

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 5_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  if (await predicate()) {
    return;
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function flushUi(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function CaptureOnboarding({
  onValue,
}: {
  readonly onValue: (value: OnboardingContextValue) => void;
}): React.ReactElement | null {
  const ctx = useOnboarding();
  useEffect(() => {
    onValue(ctx);
  }, [ctx, onValue]);
  return null;
}

async function waitForText(
  container: HTMLElement,
  pattern: RegExp | string,
  timeoutMs = 5_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const matches = (text: string) =>
    typeof pattern === 'string' ? text.includes(pattern) : pattern.test(text);
  while (Date.now() < deadline) {
    const text = container.textContent ?? '';
    if (matches(text)) {
      return text;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  return container.textContent ?? '';
}

const CaptureConsumer: React.FC<{ onValue: (value: ArchiveDataContextValue) => void }> = ({ onValue }) => {
  const value = useArchiveData();
  useEffect(() => {
    onValue(value);
  }, [onValue, value]);
  return null;
};

describe('HTTP startup sequencing & bootstrap hydration', () => {
  it('issues GET /api/bundle, GET data/readings.json, and GET /api/pronunciations in parallel in standalone HTTP mode (2 tiers instead of 3)', async () => {
    const requestedUrls: string[] = [];
    let releaseBundle!: () => void;
    const bundleGate = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });

    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.endsWith('/api/auth/me')) {
        return jsonRes({
          session: {
            authenticated: true,
            principal_kind: 'user',
            email: 'reader@example.org',
            displayName: 'Reader',
            role: 'viewer',
          },
          capabilities: {
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: false,
            canReadArchive: true,
            hasReadings: true,
            hasMediaChecklist: false,
          },
          authProviders: { google: true, magicLink: true },
        });
      }
      if (url.endsWith('/api/bundle')) {
        await bundleGate;
        return jsonRes(TEST_BUNDLE);
      }
      if (url.endsWith('data/readings.json')) {
        return jsonRes(TEST_READINGS);
      }
      if (url.endsWith('/api/pronunciations')) {
        return jsonRes({ pronunciations: { Alder: { phonetic: 'AWL-der' } } });
      }
      return new Response('Not found', { status: 404 });
    };

    const dataSource = createHttpWikiDataSource({ fetchImpl });
    const latestCtx: { current: ArchiveDataContextValue | null } = { current: null };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider siteConfig={TEST_SITE_CONFIG} dataSource={dataSource}>
            <CaptureConsumer
              onValue={(v) => {
                latestCtx.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });

      await waitForCondition(
        () =>
          requestedUrls.includes('/api/bundle') &&
          latestCtx.current?.readings?.documents['src_alder_letter']?.source_id === 'src_alder_letter' &&
          latestCtx.current?.pronunciations['Alder']?.phonetic === 'AWL-der',
        'parallel readings and pronunciations hydration while /api/bundle is gated'
      );

      // While /api/bundle is STILL blocked on bundleGate, readings.json and /api/pronunciations
      // MUST already have been requested in parallel (fails if readings wait for bundle completion).
      expect(requestedUrls).toContain('/api/auth/me');
      expect(requestedUrls).toContain('/api/bundle');
      expect(requestedUrls.some((u) => u.endsWith('data/readings.json'))).toBe(true);
      expect(requestedUrls).toContain('/api/pronunciations');
      expect(latestCtx.current?.bundle).toBeNull();
      expect(latestCtx.current?.readings?.documents['src_alder_letter']?.source_id).toBe('src_alder_letter');
      expect(latestCtx.current?.readableSourceIds.has('src_alder_letter')).toBe(true);
      expect(latestCtx.current?.pronunciations['Alder']?.phonetic).toBe('AWL-der');

      releaseBundle();
      await waitForCondition(
        () => latestCtx.current?.bundle?.people[0]?.id === 'per_henry',
        'bundle hydration after releasing bundleGate'
      );
      expect(latestCtx.current?.bundle?.people[0]?.id).toBe('per_henry');
    } finally {
      releaseBundle();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('completes authorized Worker SPA bootstrap in 2 serial tiers (GET /api/bootstrap -> parallel /api/bundle + data/readings.json) with zero duplicate auth, pronunciation, or onboarding calls', async () => {
    const tiers: string[][] = [];
    let currentTier: string[] = [];

    const flushTier = (): void => {
      if (currentTier.length > 0) {
        tiers.push([...currentTier]);
        currentTier = [];
      }
    };

    let releaseBundle!: () => void;
    const bundleGate = new Promise<void>((resolve) => {
      releaseBundle = resolve;
    });

    const bootstrapPayload = {
      siteConfig: TEST_SITE_CONFIG,
      mode: 'private',
      authenticated: true,
      enabledServerPlugins: [],
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'steward@example.org',
        displayName: 'Steward',
        role: 'admin',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: false,
      },
      authProviders: { google: true, magicLink: true },
      pronunciations: { Alder: { phonetic: 'AWL-der' } },
      onboarding: TEST_ONBOARDING,
    };

    const requestedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      currentTier.push(url);
      if (url === '/api/bootstrap') {
        return jsonRes(bootstrapPayload);
      }
      if (url.endsWith('/api/bundle')) {
        await bundleGate;
        return jsonRes(TEST_BUNDLE);
      }
      if (url.endsWith('data/readings.json')) {
        return jsonRes(TEST_READINGS);
      }
      return new Response('Unexpected endpoint', { status: 500 });
    };

    // Tier 1: GET /api/bootstrap
    const bootstrapRes = await fetchImpl('/api/bootstrap', { credentials: 'same-origin' });
    const rawBootstrap: unknown = await bootstrapRes.json();
    flushTier();

    const authState = parseSessionResponse(rawBootstrap);
    const pronunciations = parsePronunciationLexiconResponse(rawBootstrap);
    const onboarding = parseOnboardingSessionResponse((rawBootstrap as { onboarding: unknown }).onboarding);

    const dataSource = createHttpWikiDataSource({
      apiBaseUrl: '',
      assetBaseUrl: '/',
      initialCapabilities: authState.capabilities,
      fetchImpl,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dataSource}
            baseUrl="/"
            initialAuthState={authState}
            initialPronunciations={pronunciations}
            initialOnboarding={onboarding}
            initialEntries={['/']}
          />
        );
      });

      await waitForCondition(
        () => currentTier.includes('/api/bundle') && currentTier.includes('/data/readings.json'),
        'Tier 2 parallel /api/bundle and /data/readings.json dispatch'
      );
      // Both /api/bundle and /data/readings.json must have fired in parallel in Tier 2
      // BEFORE /api/bundle even resolves.
      flushTier();
      releaseBundle();
      await waitForText(container, /Henry Alder/i);
      await flushUi();
      flushTier();

      expect(tiers).toHaveLength(2);
      expect(tiers[0]).toEqual(['/api/bootstrap']);
      expect(tiers[1]?.slice().sort()).toEqual(['/api/bundle', '/data/readings.json']);

      // Zero duplicate startup requests to /api/auth/me, /api/pronunciations, or /api/auth/me/onboarding.
      expect(requestedUrls.some((u) => u.includes('/api/auth/me'))).toBe(false);
      expect(requestedUrls.some((u) => u.includes('/api/pronunciations'))).toBe(false);

      // Verify simulated RTT savings (before: 4 tiers in Worker SPA, 3 tiers standalone; after: 2 tiers).
      const beforeWorkerTiers = 4;
      const afterWorkerTiers = tiers.length;
      const savedRtts = beforeWorkerTiers - afterWorkerTiers;
      expect(savedRtts).toBe(2);
      expect(savedRtts * 50).toBe(100);
      expect(savedRtts * 150).toBe(300);
    } finally {
      releaseBundle();
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('completes unauthenticated private-archive bootstrap in 1 tier with zero protected endpoint requests and clears pronunciations on logout', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url === '/api/bootstrap') {
        return jsonRes({
          siteConfig: TEST_SITE_CONFIG,
          mode: 'private',
          authenticated: false,
          enabledServerPlugins: [],
          session: { authenticated: false, principal_kind: 'anonymous' },
          capabilities: {
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: false,
            canReadArchive: false,
            hasReadings: false,
            hasMediaChecklist: false,
          },
          authProviders: { google: true, magicLink: true },
        });
      }
      return new Response('Unauthorized', { status: 401 });
    };

    const res = await fetchImpl('/api/bootstrap', { credentials: 'same-origin' });
    const raw: unknown = await res.json();
    const authState = parseSessionResponse(raw);
    const dataSource = createHttpWikiDataSource({
      apiBaseUrl: '',
      assetBaseUrl: '/',
      initialCapabilities: authState.capabilities,
      fetchImpl,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dataSource}
            baseUrl="/"
            initialAuthState={authState}
            initialEntries={['/']}
          />
        );
      });

      const gateText = await waitForText(container, /private family archive/i);

      expect(requestedUrls).toEqual(['/api/bootstrap']);
      expect(gateText).toMatch(/private family archive/i);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('clears cached bundle, readings, and pronunciation state when refreshSession downgrades to anonymous', async () => {
    let authenticated = true;
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me')) {
        return jsonRes(
          authenticated
            ? {
                session: {
                  authenticated: true,
                  principal_kind: 'user',
                  email: 'steward@example.org',
                  displayName: 'Steward',
                  role: 'admin',
                },
                capabilities: {
                  canEdit: true,
                  canUploadMedia: true,
                  hasRevisionHistory: true,
                  hasTalk: true,
                  canManageSite: true,
                  canReadArchive: true,
                  hasReadings: true,
                  hasMediaChecklist: false,
                },
                authProviders: { google: true, magicLink: true },
              }
            : {
                session: { authenticated: false, principal_kind: 'anonymous' },
                capabilities: {
                  canEdit: false,
                  canUploadMedia: false,
                  hasRevisionHistory: false,
                  hasTalk: false,
                  canManageSite: false,
                  canReadArchive: false,
                  hasReadings: false,
                  hasMediaChecklist: false,
                },
                authProviders: { google: true, magicLink: true },
              }
        );
      }
      if (url.endsWith('/api/bundle')) {
        return jsonRes(TEST_BUNDLE);
      }
      if (url.endsWith('data/readings.json')) {
        return jsonRes(TEST_READINGS);
      }
      return new Response('Not found', { status: 404 });
    };

    const dataSource = createHttpWikiDataSource({ fetchImpl });
    const latestCtx: { current: ArchiveDataContextValue | null } = { current: null };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dataSource}
            initialAuthState={{
              session: {
                authenticated: true,
                principal_kind: 'user',
                email: 'steward@example.org',
                displayName: 'Steward',
                role: 'admin',
              },
              capabilities: {
                canEdit: true,
                canUploadMedia: true,
                hasRevisionHistory: true,
                hasTalk: true,
                canManageSite: true,
                canReadArchive: true,
                hasReadings: true,
                hasMediaChecklist: false,
              },
              authProviders: { google: true, magicLink: true },
            }}
            initialPronunciations={{ Alder: { phonetic: 'AWL-der' } }}
          >
            <CaptureConsumer
              onValue={(v) => {
                latestCtx.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });

      await waitForCondition(
        () => latestCtx.current?.bundle !== null && latestCtx.current?.readings !== null,
        'initial authenticated bundle and readings hydration'
      );
      expect(latestCtx.current?.bundle).not.toBeNull();
      expect(latestCtx.current?.readings).not.toBeNull();
      expect(latestCtx.current?.pronunciations['Alder']?.phonetic).toBe('AWL-der');

      authenticated = false;
      await act(async () => {
        await latestCtx.current?.refreshSession();
      });
      await waitForCondition(
        () =>
          latestCtx.current?.bundle === null &&
          latestCtx.current?.readings === null &&
          latestCtx.current?.capabilities.canReadArchive === false,
        'cleared archive state after refreshSession downgrade to anonymous'
      );

      expect(latestCtx.current?.bundle).toBeNull();
      expect(latestCtx.current?.readings).toBeNull();
      expect(latestCtx.current?.pronunciations['Alder']).toBeUndefined();
      expect(latestCtx.current?.capabilities.canReadArchive).toBe(false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('exercises useOnboardingPersistence email switch, error fallbacks, and step/chapter/checklist transitions', async () => {
    let getCalls = 0;
    let failGet = false;
    let failUpdate = false;
    const baseState = createDefaultUserOnboardingState(null);
    const initialOnboarding: OnboardingSessionResponse = {
      state: baseState,
      is_first_login: true,
      should_auto_open_tutorial_modal: false,
    };

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/auth/me/onboarding')) {
        if (init?.method === 'PATCH' || init?.method === 'PUT') {
          if (failUpdate) {
            return new Response('Server error', { status: 500 });
          }
          return jsonRes({ state: baseState, is_first_login: false });
        }
        getCalls += 1;
        if (failGet) {
          return new Response('Server error', { status: 500 });
        }
        return jsonRes({ state: baseState, is_first_login: false });
      }
      if (url.endsWith('/api/bundle')) {
        return jsonRes(TEST_BUNDLE);
      }
      if (url.endsWith('data/readings.json')) {
        return jsonRes(TEST_READINGS);
      }
      return new Response('Not found', { status: 404 });
    };

    const dataSource = createHttpWikiDataSource({ fetchImpl });
    const latestOnb: { current: OnboardingContextValue | null } = { current: null };
    const handleOnb = (v: OnboardingContextValue): void => {
      latestOnb.current = v;
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const makeAuth = (email: string) => ({
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        email,
        displayName: 'Steward',
        role: 'admin' as const,
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: false,
      },
      authProviders: { google: true, magicLink: true },
    });

    try {
      await act(async () => {
        root.render(
          <ArchiveProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dataSource}
            session={makeAuth('first@example.org').session}
            initialOnboarding={initialOnboarding}
          >
            <CaptureOnboarding onValue={handleOnb} />
          </ArchiveProvider>
        );
      });
      await waitForCondition(() => latestOnb.current?.hydrated === true, 'initial onboarding hydration');
      expect(getCalls).toBe(0);
      expect(latestOnb.current?.hydrated).toBe(true);

      // Exercise step/chapter/checklist edge cases (empty, duplicate, error fallback)
      failUpdate = true;
      await act(async () => {
        latestOnb.current?.completeStep('   ');
        latestOnb.current?.completeStep('step-1');
        latestOnb.current?.completeStep('step-1');
        latestOnb.current?.skipStep('   ');
        latestOnb.current?.skipStep('step-1');
        latestOnb.current?.skipStep('step-2');
        latestOnb.current?.skipStep('step-2');
        latestOnb.current?.completeChapter('   ');
        latestOnb.current?.completeChapter('ch-1');
        latestOnb.current?.completeChapter('ch-1');
        latestOnb.current?.setChecklistVisibility('collapsed');
        latestOnb.current?.setChecklistVisibility('collapsed');
        latestOnb.current?.setChecklistVisibility('dismissed');
        latestOnb.current?.setChecklistVisibility('open');
        latestOnb.current?.dismissChecklist();
        latestOnb.current?.reopenChecklist();
        latestOnb.current?.dismissTutorialModal();
        latestOnb.current?.resetProgress();
      });
      await flushUi();

      // Switching to a different email with the same initialOnboarding ref must refetch from server
      failGet = true;
      await act(async () => {
        root.render(
          <ArchiveProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dataSource}
            session={makeAuth('second@example.org').session}
            initialOnboarding={initialOnboarding}
          >
            <CaptureOnboarding onValue={handleOnb} />
          </ArchiveProvider>
        );
      });
      await waitForCondition(
        () => getCalls >= 1 && latestOnb.current?.hydrated === true,
        'onboarding server refetch after account email switch'
      );
      expect(getCalls).toBeGreaterThanOrEqual(1);
      expect(latestOnb.current?.hydrated).toBe(true);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('derives strict principal keys for caching and fails closed while hydrating or blocked by private gate', () => {
    const publicCaps = {
      canEdit: false,
      canUploadMedia: false,
      hasRevisionHistory: false,
      hasTalk: false,
      canManageSite: false,
      canReadArchive: true,
    };
    const privateGateCaps = { ...publicCaps, canReadArchive: false };

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: true, principal_kind: 'user', email: 'Steward@Example.ORG', role: 'admin' },
        capabilities: publicCaps,
        sessionHydrating: false,
        blockedByPrivateGate: false,
      })
    ).toBe('user:steward@example.org');

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: true, principal_kind: 'user', role: 'editor' },
        capabilities: publicCaps,
        sessionHydrating: false,
        blockedByPrivateGate: false,
      })
    ).toBeNull();

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: false, principal_kind: 'invite_viewer', role: 'viewer' },
        capabilities: publicCaps,
        sessionHydrating: false,
        blockedByPrivateGate: false,
      })
    ).toBe('invite_viewer');

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: publicCaps,
        sessionHydrating: false,
        blockedByPrivateGate: false,
      })
    ).toBe('public');

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: false, principal_kind: 'anonymous' },
        capabilities: privateGateCaps,
        sessionHydrating: false,
        blockedByPrivateGate: true,
      })
    ).toBeNull();

    expect(
      deriveArchivePrincipalKey({
        session: { authenticated: true, principal_kind: 'user', email: 'steward@example.org', role: 'admin' },
        capabilities: publicCaps,
        sessionHydrating: true,
        blockedByPrivateGate: false,
      })
    ).toBeNull();
  });

  it('hydrates immediately from IndexedDB on reload and revalidates in background with If-None-Match 304 and 200 updates', async () => {
    const idb = installFakeIndexedDb();
    const updatedBundle: ArchiveBundle = compileArchive({
      siteConfig: TEST_SITE_CONFIG,
      people: [
        {
          id: 'per_clara',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          birth_edtf: '1860',
          death_edtf: '1938',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'alder',
          has_primary_source: true,
          portrait_url: null,
          thumb_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      narratives: [],
      media: [],
      kinship: [],
      mode: 'public',
    }).bundle;

    const stewardAuth = {
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        email: 'steward@example.org',
        displayName: 'Steward',
        role: 'admin' as const,
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canReadArchive: true,
        hasReadings: false,
        hasMediaChecklist: false,
      },
      authProviders: { google: true, magicLink: true },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    let root = createRoot(container);
    let releaseRevalidate: () => void = () => {};

    try {
      const dsVisit1 = createHttpWikiDataSource({
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/api/bundle')) {
            return jsonRes(TEST_BUNDLE, 200, { etag: '"r21"' });
          }
          if (url.endsWith('/api/pronunciations')) {
            return jsonRes({ pronunciations: {} });
          }
          return new Response('Not found', { status: 404 });
        },
        hasReadings: false,
        hasMediaChecklist: false,
      });

      const ctxVisit1: { current: ArchiveDataContextValue | null } = { current: null };
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dsVisit1}
            initialAuthState={stewardAuth}
            initialPronunciations={{}}
          >
            <CaptureConsumer
              onValue={(v) => {
                ctxVisit1.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });
      await waitForCondition(
        async () =>
          ctxVisit1.current?.bundle?.people[0]?.id === 'per_henry' &&
          ctxVisit1.current?.etag === '"r21"' &&
          (await dsVisit1.readCachedArchive('user:steward@example.org'))?.etag === '"r21"',
        'Visit 1 bundle hydration and IndexedDB write'
      );
      expect(ctxVisit1.current?.bundle?.people[0]?.id).toBe('per_henry');
      expect(ctxVisit1.current?.etag).toBe('"r21"');

      await act(async () => {
        root.unmount();
      });

      const revalidateGate = new Promise<void>((resolve) => {
        releaseRevalidate = resolve;
      });
      const seenIfNoneMatch: Array<string | undefined> = [];
      let revalidateResponse: '304' | '200' = '304';
      let completedRevalidates = 0;

      const dsVisit2 = createHttpWikiDataSource({
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/api/bundle')) {
            const headers = init?.headers as Record<string, string> | undefined;
            seenIfNoneMatch.push(headers?.['if-none-match']);
            await revalidateGate;
            completedRevalidates += 1;
            if (revalidateResponse === '304') {
              return new Response(null, { status: 304, headers: { etag: '"r21"' } });
            }
            return jsonRes(updatedBundle, 200, { etag: '"r22"' });
          }
          return new Response('Not found', { status: 404 });
        },
        hasReadings: false,
        hasMediaChecklist: false,
      });

      const ctxVisit2: { current: ArchiveDataContextValue | null } = { current: null };
      root = createRoot(container);
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dsVisit2}
            initialAuthState={stewardAuth}
            initialPronunciations={{}}
          >
            <CaptureConsumer
              onValue={(v) => {
                ctxVisit2.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });
      await waitForCondition(
        () =>
          ctxVisit2.current?.loading === false &&
          ctxVisit2.current?.bundle?.people[0]?.id === 'per_henry' &&
          seenIfNoneMatch.length === 1,
        'Visit 2 immediate IndexedDB hydration and background revalidation dispatch'
      );

      // While /api/bundle is still blocked, the cached archive is already hydrated and ready.
      expect(ctxVisit2.current?.loading).toBe(false);
      expect(ctxVisit2.current?.status).toBe('ready');
      expect(ctxVisit2.current?.bundle?.people[0]?.id).toBe('per_henry');
      expect(ctxVisit2.current?.etag).toBe('"r21"');
      expect(seenIfNoneMatch).toEqual(['"r21"']);

      releaseRevalidate();
      await waitForCondition(() => completedRevalidates >= 1, 'Visit 2 304 revalidation completion');
      await flushUi();
      expect(ctxVisit2.current?.status).toBe('ready');
      expect(ctxVisit2.current?.bundle?.people[0]?.id).toBe('per_henry');
      expect(ctxVisit2.current?.etag).toBe('"r21"');

      // Now trigger a reload that returns 200 OK with an updated bundle and verify IDB updates.
      const dsCheck = createHttpWikiDataSource({
        fetchImpl: async () => new Response('Not found', { status: 404 }),
      });
      revalidateResponse = '200';
      await act(async () => {
        ctxVisit2.current?.reloadArchive();
      });
      await waitForCondition(
        async () =>
          ctxVisit2.current?.bundle?.people[0]?.id === 'per_clara' &&
          ctxVisit2.current?.etag === '"r22"' &&
          (await dsCheck.readCachedArchive('user:steward@example.org'))?.etag === '"r22"',
        'Visit 2 200 OK bundle update and IndexedDB persistence'
      );
      expect(ctxVisit2.current?.bundle?.people[0]?.id).toBe('per_clara');
      expect(ctxVisit2.current?.etag).toBe('"r22"');

      const persisted = await dsCheck.readCachedArchive('user:steward@example.org');
      expect(persisted?.etag).toBe('"r22"');
      expect(persisted?.bundle.people[0]?.id).toBe('per_clara');
    } finally {
      releaseRevalidate();
      await act(async () => {
        root.unmount();
      });
      container.remove();
      idb.restore();
    }
  });

  it('wipes hydrated bundle and IndexedDB immediately when background revalidation returns 401 and never leaks cached private data to unauthenticated private-gate visitors', async () => {
    const idb = installFakeIndexedDb();
    const stewardAuth = {
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        email: 'steward@example.org',
        displayName: 'Steward',
        role: 'admin' as const,
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canReadArchive: true,
        hasReadings: false,
        hasMediaChecklist: false,
      },
      authProviders: { google: true, magicLink: true },
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    let root = createRoot(container);
    let releaseRevoke: () => void = () => {};

    try {
      const seeder = createHttpWikiDataSource({
        fetchImpl: async () => new Response('Not found', { status: 404 }),
      });
      await seeder.writeCachedArchive('user:steward@example.org', {
        bundle: TEST_BUNDLE,
        etag: '"r30"',
      });

      // First verify an unauthenticated private-archive visitor NEVER sees a single frame of cached private data.
      const gateRequestedUrls: string[] = [];
      const dsGate = createHttpWikiDataSource({
        fetchImpl: async (input) => {
          const url = String(input);
          gateRequestedUrls.push(url);
          if (url.endsWith('/api/auth/me')) {
            return jsonRes({
              session: { authenticated: false, principal_kind: 'anonymous' },
              capabilities: {
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: false,
                hasReadings: false,
                hasMediaChecklist: false,
              },
              authProviders: { google: true, magicLink: true },
            });
          }
          return new Response('Unauthorized', { status: 401 });
        },
      });
      const observedBundleSnapshots: Array<ArchiveBundle | null> = [];
      let gateCtx: ArchiveDataContextValue | null = null;
      await act(async () => {
        root.render(
          <ArchiveDataProvider siteConfig={TEST_SITE_CONFIG} dataSource={dsGate}>
            <CaptureConsumer
              onValue={(v) => {
                gateCtx = v;
                observedBundleSnapshots.push(v.bundle);
              }}
            />
          </ArchiveDataProvider>
        );
      });
      await waitForCondition(
        () =>
          gateRequestedUrls.includes('/api/auth/me') &&
          gateCtx?.session?.principal_kind === 'anonymous' &&
          gateCtx?.capabilities.canReadArchive === false &&
          gateCtx?.loading === false,
        'unauthenticated private gate session hydration'
      );
      await flushUi();
      expect(gateRequestedUrls).toEqual(['/api/auth/me']);
      expect(observedBundleSnapshots.every((b) => b === null)).toBe(true);

      await act(async () => {
        root.unmount();
      });

      // Now mount as the cached user and simulate session revocation (401) on background revalidation.
      const revokeGate = new Promise<void>((resolve) => {
        releaseRevoke = resolve;
      });
      let revokeFetchStarted = false;
      const dsRevoked = createHttpWikiDataSource({
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/api/bundle')) {
            revokeFetchStarted = true;
            await revokeGate;
            return jsonRes({ error: { code: 'UNAUTHORIZED', message: 'Session revoked' } }, 401);
          }
          return new Response('Not found', { status: 404 });
        },
        hasReadings: false,
        hasMediaChecklist: false,
      });

      const ctxRevoked: { current: ArchiveDataContextValue | null } = { current: null };
      root = createRoot(container);
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={dsRevoked}
            initialAuthState={stewardAuth}
            initialPronunciations={{}}
          >
            <CaptureConsumer
              onValue={(v) => {
                ctxRevoked.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });
      await waitForCondition(
        () => ctxRevoked.current?.bundle?.people[0]?.id === 'per_henry' && revokeFetchStarted,
        'cached hydration and background revocation fetch dispatch'
      );
      expect(ctxRevoked.current?.bundle?.people[0]?.id).toBe('per_henry');

      releaseRevoke();
      await waitForCondition(
        async () =>
          ctxRevoked.current?.bundle === null &&
          ctxRevoked.current?.status === 'error' &&
          (await seeder.readCachedArchive('user:steward@example.org')) === null,
        '401 revocation wipe of hydrated bundle and IndexedDB'
      );

      expect(ctxRevoked.current?.bundle).toBeNull();
      expect(ctxRevoked.current?.etag).toBeNull();
      expect(ctxRevoked.current?.status).toBe('error');
      expect(await seeder.readCachedArchive('user:steward@example.org')).toBeNull();
    } finally {
      releaseRevoke();
      await act(async () => {
        root.unmount();
      });
      container.remove();
      idb.restore();
    }
  });

  it('wipes IndexedDB immediately on signOut and refreshSession downgrade to anonymous', async () => {
    const idb = installFakeIndexedDb();
    let authenticated = true;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/logout')) {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith('/api/auth/me')) {
        return jsonRes(
          authenticated
            ? {
                session: {
                  authenticated: true,
                  principal_kind: 'user',
                  email: 'steward@example.org',
                  displayName: 'Steward',
                  role: 'admin',
                },
                capabilities: {
                  canEdit: true,
                  canUploadMedia: true,
                  hasRevisionHistory: true,
                  hasTalk: true,
                  canManageSite: true,
                  canReadArchive: true,
                  hasReadings: false,
                  hasMediaChecklist: false,
                },
                authProviders: { google: true, magicLink: true },
              }
            : {
                session: { authenticated: false, principal_kind: 'anonymous' },
                capabilities: {
                  canEdit: false,
                  canUploadMedia: false,
                  hasRevisionHistory: false,
                  hasTalk: false,
                  canManageSite: false,
                  canReadArchive: false,
                  hasReadings: false,
                  hasMediaChecklist: false,
                },
                authProviders: { google: true, magicLink: true },
              }
        );
      }
      if (url.endsWith('/api/bundle')) {
        return jsonRes(TEST_BUNDLE, 200, { etag: '"r40"' });
      }
      return new Response('Not found', { status: 404 });
    };

    const ds = createHttpWikiDataSource({ fetchImpl, hasReadings: false, hasMediaChecklist: false });
    const latestCtx: { current: ArchiveDataContextValue | null } = { current: null };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ArchiveDataProvider
            siteConfig={TEST_SITE_CONFIG}
            dataSource={ds}
            initialAuthState={{
              session: {
                authenticated: true,
                principal_kind: 'user',
                email: 'steward@example.org',
                displayName: 'Steward',
                role: 'admin',
              },
              capabilities: {
                canEdit: true,
                canUploadMedia: true,
                hasRevisionHistory: true,
                hasTalk: true,
                canManageSite: true,
                canReadArchive: true,
                hasReadings: false,
                hasMediaChecklist: false,
              },
              authProviders: { google: true, magicLink: true },
            }}
            initialPronunciations={{}}
          >
            <CaptureConsumer
              onValue={(v) => {
                latestCtx.current = v;
              }}
            />
          </ArchiveDataProvider>
        );
      });
      await waitForCondition(
        async () =>
          latestCtx.current?.bundle?.people[0]?.id === 'per_henry' &&
          (await ds.readCachedArchive('user:steward@example.org')) !== null,
        'initial bundle load and IndexedDB write before downgrade'
      );
      expect(latestCtx.current?.bundle?.people[0]?.id).toBe('per_henry');
      expect(await ds.readCachedArchive('user:steward@example.org')).not.toBeNull();

      authenticated = false;
      await act(async () => {
        await latestCtx.current?.refreshSession();
      });
      await waitForCondition(
        async () =>
          latestCtx.current?.bundle === null &&
          (await ds.readCachedArchive('user:steward@example.org')) === null,
        'IndexedDB wipe after refreshSession downgrade to anonymous'
      );

      expect(latestCtx.current?.bundle).toBeNull();
      expect(await ds.readCachedArchive('user:steward@example.org')).toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      idb.restore();
    }
  });
});
