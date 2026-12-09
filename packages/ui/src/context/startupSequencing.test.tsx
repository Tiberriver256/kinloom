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

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function flushUi(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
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
  timeoutMs = 2000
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

      await flushUi(6);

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
      await flushUi(6);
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

      await flushUi(6);
      // Both /api/bundle and /data/readings.json must have fired in parallel in Tier 2
      // BEFORE /api/bundle even resolves.
      flushTier();
      releaseBundle();
      await flushUi(8);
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

      await flushUi(6);
      expect(latestCtx.current?.bundle).not.toBeNull();
      expect(latestCtx.current?.readings).not.toBeNull();
      expect(latestCtx.current?.pronunciations['Alder']?.phonetic).toBe('AWL-der');

      authenticated = false;
      await act(async () => {
        await latestCtx.current?.refreshSession();
      });
      await flushUi(6);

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
      await flushUi(4);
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
      await flushUi(4);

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
      await flushUi(4);
      expect(getCalls).toBeGreaterThanOrEqual(1);
      expect(latestOnb.current?.hydrated).toBe(true);
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
