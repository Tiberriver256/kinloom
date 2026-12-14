/** @vitest-environment jsdom */
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import type {
  ArchiveBundle,
  ArchiveSessionState,
  ArchiveCapabilities as CoreArchiveCapabilities,
  KinloomSiteConfig,
  ReadingsBundle,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig, resolveCapabilities } from '@kinloom/core';
import type React from 'react';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultStep,
  netemFaultGen,
  netemScheduleGen,
} from '../adapters/hegelNetem.test.js';
import { createHttpWikiDataSource } from '../adapters/httpWikiDataSource.js';
import { type ArchiveDataContextValue, ArchiveDataProvider, useArchiveData } from './ArchiveDataContext.js';
import {
  type ArchiveCapabilities,
  type ArchiveSession,
  DEFAULT_ARCHIVE_CAPABILITIES,
  normalizeBaseUrl,
  normalizeCapabilities,
  normalizeSessionProp,
  wrapLegacyLoader,
} from './archiveDataHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const FAST_REACT_SETTINGS = { ...HEGEL_NETEM_SETTINGS, testCases: 25 } as const;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    description: 'Property-tested archive context.',
  },
});

function makeVersionedBundle(version: number): ArchiveBundle {
  return compileArchive({
    siteConfig: TEST_SITE_CONFIG,
    people: [
      {
        id: `per_v${version}`,
        slug: `ancestor-v${version}`,
        full_name: `Ancestor V${version}`,
        given_name: 'Ancestor',
        surname: `V${version}`,
        alt_names: [],
        sex: 'M',
        birth_edtf: String(1800 + version),
        death_edtf: String(1870 + version),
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
}

function makeReadingsBundle(docId = 'src_diary'): ReadingsBundle {
  return {
    version: 1,
    documents: {
      [docId]: {
        source_id: docId,
        title: 'Family Diary',
        author: 'Henry Alder',
        provenance: 'Alder family collection',
        pages: [
          {
            page: 1,
            label: 'Page 1',
            file: 'page-001.txt',
            text: 'A bright winter morning.',
          },
        ],
      },
    },
    event_page_map: {},
  };
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

async function flushUi(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }
}

function CaptureConsumer({
  onValue,
}: {
  onValue: (value: ArchiveDataContextValue) => void;
}): React.ReactElement {
  const ctx = useArchiveData();
  useLayoutEffect(() => {
    onValue(ctx);
  }, [ctx, onValue]);
  return <div data-status={ctx.status}>{ctx.bundle?.people[0]?.id ?? 'none'}</div>;
}

describe('archiveDataHelpers pure Hegel properties', () => {
  it('normalizeBaseUrl always yields a non-empty trailing-slash URL and is idempotent', () => {
    hegel.test(
      (tc) => {
        const segmentGen = gs.text({ minSize: 0, maxSize: 10 });
        const raw = tc.draw(
          gs.oneOf(
            gs.sampledFrom([undefined, '', '/'] as const),
            segmentGen,
            gs.arrays(segmentGen, { minSize: 1, maxSize: 3 }).map((parts) => `/${parts.join('/')}`),
            gs.arrays(segmentGen, { minSize: 1, maxSize: 3 }).map((parts) => `/${parts.join('/')}/`)
          )
        );
        const normalized = normalizeBaseUrl(raw);
        expect(normalized.length).toBeGreaterThanOrEqual(1);
        expect(normalized.endsWith('/')).toBe(true);
        expect(normalizeBaseUrl(normalized)).toBe(normalized);
        if (raw && raw.length > 0) {
          expect(normalized).toBe(raw.endsWith('/') ? raw : `${raw}/`);
        }
      },
      { ...HEGEL_NETEM_SETTINGS, testCases: 50 }
    );
  });

  it('normalizeSessionProp deterministically infers principal_kind and preserves optional fields', () => {
    hegel.test(
      (tc) => {
        const isNullish = tc.draw(gs.booleans());
        if (isNullish) {
          const empty = tc.draw(gs.sampledFrom([null, undefined] as const));
          expect(normalizeSessionProp(empty)).toBeNull();
          return;
        }
        const authenticated = tc.draw(gs.booleans());
        const principal_kind = tc.draw(
          gs.sampledFrom([undefined, 'anonymous', 'invite_viewer', 'user'] as const)
        );
        const role = tc.draw(gs.sampledFrom([undefined, 'admin', 'editor', 'viewer'] as const));
        const email = tc.draw(gs.sampledFrom([undefined, 'member@example.test'] as const));
        const displayName = tc.draw(gs.sampledFrom([undefined, 'Alder Member'] as const));
        const inviteLabel = tc.draw(gs.sampledFrom([undefined, 'Cousin Invite'] as const));

        const input: ArchiveSession = {
          authenticated,
          ...(principal_kind !== undefined ? { principal_kind } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(email !== undefined ? { email } : {}),
          ...(displayName !== undefined ? { displayName } : {}),
          ...(inviteLabel !== undefined ? { inviteLabel } : {}),
        };

        const result = normalizeSessionProp(input);
        expect(result).not.toBeNull();
        if (!result) {
          return;
        }
        expect(result.authenticated).toBe(authenticated);
        const expectedKind: ArchiveSessionState['principal_kind'] =
          principal_kind ?? (authenticated ? 'user' : role === 'viewer' ? 'invite_viewer' : 'anonymous');
        expect(result.principal_kind).toBe(expectedKind);
        expect('email' in result).toBe(email !== undefined);
        expect('displayName' in result).toBe(displayName !== undefined);
        expect('role' in result).toBe(role !== undefined);
        expect('inviteLabel' in result).toBe(inviteLabel !== undefined);
        if (email !== undefined) {
          expect(result.email).toBe(email);
        }
        if (displayName !== undefined) {
          expect(result.displayName).toBe(displayName);
        }
        if (role !== undefined) {
          expect(result.role).toBe(role);
        }
        if (inviteLabel !== undefined) {
          expect(result.inviteLabel).toBe(inviteLabel);
        }
      },
      { ...HEGEL_NETEM_SETTINGS, testCases: 50 }
    );
  });

  it('normalizeCapabilities defaults missing flags to false and delegates to resolveCapabilities when undefined', () => {
    hegel.test(
      (tc) => {
        const optBool = gs.sampledFrom([undefined, true, false] as const);
        const hasSession = tc.draw(gs.booleans());
        const session: ArchiveSessionState | null = hasSession
          ? {
              authenticated: tc.draw(gs.booleans()),
              principal_kind: tc.draw(gs.sampledFrom(['anonymous', 'invite_viewer', 'user'] as const)),
              role: tc.draw(gs.sampledFrom(['admin', 'editor', 'viewer'] as const)),
            }
          : null;

        const hasCaps = tc.draw(gs.booleans());
        if (!hasCaps) {
          const expected: CoreArchiveCapabilities = session
            ? resolveCapabilities(session)
            : DEFAULT_ARCHIVE_CAPABILITIES;
          expect(normalizeCapabilities(undefined, session)).toEqual(expected);
          return;
        }

        const canEdit = tc.draw(optBool);
        const canUploadMedia = tc.draw(optBool);
        const hasRevisionHistory = tc.draw(optBool);
        const hasTalk = tc.draw(optBool);
        const canManageSite = tc.draw(optBool);
        const canReadArchive = tc.draw(optBool);
        const hasReadings = tc.draw(optBool);
        const hasMediaChecklist = tc.draw(optBool);

        const caps: Partial<ArchiveCapabilities> = {
          ...(canEdit !== undefined ? { canEdit } : {}),
          ...(canUploadMedia !== undefined ? { canUploadMedia } : {}),
          ...(hasRevisionHistory !== undefined ? { hasRevisionHistory } : {}),
          ...(hasTalk !== undefined ? { hasTalk } : {}),
          ...(canManageSite !== undefined ? { canManageSite } : {}),
          ...(canReadArchive !== undefined ? { canReadArchive } : {}),
          ...(hasReadings !== undefined ? { hasReadings } : {}),
          ...(hasMediaChecklist !== undefined ? { hasMediaChecklist } : {}),
        };

        const normalized = normalizeCapabilities(caps, session);
        expect(normalized.canEdit).toBe(canEdit ?? false);
        expect(normalized.canUploadMedia).toBe(canUploadMedia ?? false);
        expect(normalized.hasRevisionHistory).toBe(hasRevisionHistory ?? false);
        expect(normalized.hasTalk).toBe(hasTalk ?? false);
        expect(normalized.canManageSite).toBe(canManageSite ?? false);
        expect('canReadArchive' in normalized).toBe(canReadArchive !== undefined);
        expect('hasReadings' in normalized).toBe(hasReadings !== undefined);
        expect('hasMediaChecklist' in normalized).toBe(hasMediaChecklist !== undefined);
      },
      { ...HEGEL_NETEM_SETTINGS, testCases: 50 }
    );
  });

  it('wrapLegacyLoader wraps archive/readings and conditionally exposes loadMediaChecklist', async () => {
    await hegel.testAsync(
      async (tc) => {
        const version = tc.draw(gs.integers({ minValue: 1, maxValue: 20 }));
        const includeChecklist = tc.draw(gs.booleans());
        const bundle = makeVersionedBundle(version);
        const readings = tc.draw(gs.booleans()) ? makeReadingsBundle(`src_${version}`) : null;

        const wrapped = wrapLegacyLoader({
          loadArchive: async () => bundle,
          loadReadings: async () => readings,
          ...(includeChecklist ? { loadMediaChecklist: async () => [] } : {}),
        });

        const loaded = await wrapped.loadArchive();
        expect(loaded).toEqual({ bundle, etag: null, notModified: false });
        expect(await wrapped.loadReadings()).toEqual(readings);
        expect(typeof wrapped.loadMediaChecklist === 'function').toBe(includeChecklist);
        if (wrapped.loadMediaChecklist) {
          expect(await wrapped.loadMediaChecklist()).toEqual([]);
        }
      },
      { ...HEGEL_NETEM_SETTINGS, testCases: 25 }
    );
  });
});

describe('ArchiveDataContext / ArchiveDataProvider netem concurrency properties', () => {
  it('out-of-order delay_reorder across overlapping reloadArchive calls never overwrites newer state with an older response', async () => {
    await hegel.testAsync(async (tc) => {
      const extraReloads = tc.draw(gs.integers({ minValue: 1, maxValue: 3 }));
      const firstDelay = tc.draw(gs.integers({ minValue: 2, maxValue: 4 }));
      const midSchedule = tc.draw(
        netemScheduleGen({
          minSize: Math.max(1, extraReloads - 1),
          maxSize: Math.max(1, extraReloads - 1),
          allowedKinds: ['delay_reorder', 'ok'],
        })
      );
      const lastDelay = tc.draw(gs.integers({ minValue: 0, maxValue: 1 }));

      const schedule: NetemFaultStep[] = [
        { kind: 'delay_reorder', delayTicks: firstDelay, retryAfterSec: 0, corruptVariant: 0 },
        ...midSchedule.slice(0, Math.max(0, extraReloads - 1)),
        { kind: 'delay_reorder', delayTicks: lastDelay, retryAfterSec: 0, corruptVariant: 0 },
      ];

      let dispatchedBundleSeq = 0;
      const netem = createHegelNetemFetch(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/api/bundle')) {
          const seqHeader =
            init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)
              ? (init.headers as Record<string, string>)['x-test-req-seq']
              : undefined;
          const version = Number(seqHeader ?? '0');
          return jsonResponse(makeVersionedBundle(version), 200, { etag: `"v${version}"` });
        }
        if (url.endsWith('/api/pronunciations')) {
          return jsonResponse({ pronunciations: {} });
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      // Stamp each /api/bundle request with its dispatch sequence BEFORE netem delays reorder delivery.
      const sequencedFetch: typeof fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/api/bundle')) {
          dispatchedBundleSeq += 1;
          const seq = String(dispatchedBundleSeq);
          const mergedHeaders: Record<string, string> = {
            ...(init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)
              ? (init.headers as Record<string, string>)
              : {}),
            'x-test-req-seq': seq,
          };
          return netem.fetch(input, { ...init, headers: mergedHeaders });
        }
        return netem.fetch(input, init);
      };

      const dataSource = createHttpWikiDataSource({
        fetchImpl: sequencedFetch,
        hasReadings: false,
        hasMediaChecklist: false,
      });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider
              siteConfig={TEST_SITE_CONFIG}
              dataSource={dataSource}
              session={{ authenticated: false, principal_kind: 'anonymous' }}
              capabilities={{
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: true,
                hasReadings: false,
                hasMediaChecklist: false,
              }}
            >
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        for (let wait = 0; wait < 20 && !latestCtxBox.current; wait += 1) {
          await act(async () => {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 0);
            });
          });
        }

        // Trigger overlapping reloadArchive calls while the slower initial request is still mid-flight.
        for (let i = 0; i < extraReloads; i += 1) {
          await act(async () => {
            latestCtxBox.current?.reloadArchive();
          });
        }

        await flushUi(14);

        expect(latestCtxBox.current).not.toBeNull();
        expect(dispatchedBundleSeq).toBe(extraReloads + 1);
        expect(latestCtxBox.current?.loading).toBe(false);
        expect(latestCtxBox.current?.error).toBeNull();
        expect(latestCtxBox.current?.status).toBe('ready');
        expect(latestCtxBox.current?.etag).toBe(`"v${dispatchedBundleSeq}"`);
        expect(latestCtxBox.current?.bundle?.people[0]?.id).toBe(`per_v${dispatchedBundleSeq}`);
        expect(latestCtxBox.current?.peopleById.has(`per_v${dispatchedBundleSeq}`)).toBe(true);
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });

  it('mid-flight unmount under delay_reorder and timeout produces no uncaught errors or unhandled rejections', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 2,
          maxSize: 5,
          allowedKinds: ['delay_reorder', 'timeout', 'loss'],
        })
      );
      const ticksBeforeUnmount = tc.draw(gs.integers({ minValue: 0, maxValue: 2 }));
      const triggerReloadBeforeUnmount = tc.draw(gs.booleans());

      const unhandledRejections: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandledRejections.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      const netem = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/api/auth/me')) {
          return jsonResponse({
            session: {
              authenticated: true,
              principal_kind: 'user',
              email: 'editor@example.test',
              displayName: 'Editor',
              role: 'editor',
            },
            capabilities: {
              canEdit: true,
              canUploadMedia: true,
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
          return jsonResponse(makeVersionedBundle(1), 200, { etag: '"v1"' });
        }
        if (url.endsWith('/data/readings.json')) {
          return jsonResponse(makeReadingsBundle());
        }
        if (url.endsWith('/api/pronunciations')) {
          return jsonResponse({ pronunciations: {} });
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      const dataSource = createHttpWikiDataSource({ fetchImpl: netem.fetch });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider siteConfig={TEST_SITE_CONFIG} dataSource={dataSource}>
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        if (triggerReloadBeforeUnmount) {
          await act(async () => {
            latestCtxBox.current?.reloadArchive();
          });
        }

        if (ticksBeforeUnmount > 0) {
          await flushUi(ticksBeforeUnmount);
        }

        await act(async () => {
          root.unmount();
        });

        // Drain all remaining delayed/aborted promises after unmount.
        await flushUi(10);

        expect(unhandledRejections).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });

  it('recovers from loss, http_401, http_500, http_503, and corrupt_json into a subsequent ok reloadArchive', async () => {
    await hegel.testAsync(async (tc) => {
      const failureSteps = tc.draw(
        netemScheduleGen({
          minSize: 1,
          maxSize: 3,
          allowedKinds: ['loss', 'http_401', 'http_500', 'http_503', 'corrupt_json'],
        })
      );
      const okStep: NetemFaultStep = {
        ...tc.draw(netemFaultGen(['ok'])),
        delayTicks: 0,
      };
      const schedule: NetemFaultStep[] = [
        ...failureSteps.map((step) => ({ ...step, delayTicks: Math.min(step.delayTicks, 1) })),
        okStep,
        okStep,
      ];

      const netem = createHegelNetemFetch(async () => {
        return jsonResponse(makeVersionedBundle(42), 200, { etag: '"v42"' });
      }, schedule);

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/api/bundle')) {
          return netem.fetch(input, init);
        }
        if (url.endsWith('/api/pronunciations')) {
          return jsonResponse({ pronunciations: {} });
        }
        return new Response('Not found', { status: 404 });
      };

      const dataSource = createHttpWikiDataSource({
        fetchImpl,
        hasReadings: false,
        hasMediaChecklist: false,
      });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider
              siteConfig={TEST_SITE_CONFIG}
              dataSource={dataSource}
              session={{ authenticated: false, principal_kind: 'anonymous' }}
              capabilities={{
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: true,
                hasReadings: false,
                hasMediaChecklist: false,
              }}
            >
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        for (let i = 0; i < failureSteps.length; i += 1) {
          await flushUi(5);
          expect(latestCtxBox.current?.loading).toBe(false);
          expect(latestCtxBox.current?.error).not.toBeNull();
          expect(latestCtxBox.current?.status).toBe('error');
          expect(latestCtxBox.current?.bundle).toBeNull();

          await act(async () => {
            latestCtxBox.current?.reloadArchive();
          });
        }

        await flushUi(6);
        expect(latestCtxBox.current?.loading).toBe(false);
        expect(latestCtxBox.current?.error).toBeNull();
        expect(latestCtxBox.current?.status).toBe('ready');
        expect(latestCtxBox.current?.etag).toBe('"v42"');
        expect(latestCtxBox.current?.bundle?.people[0]?.id).toBe('per_v42');
        expect(latestCtxBox.current?.peopleById.has('per_v42')).toBe(true);
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });

  it('ensureReadings recovers from loss, http_500, http_503, and corrupt_json on a subsequent retry', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['loss', 'http_500', 'http_503', 'corrupt_json']));
      const readingsNetem = createHegelNetemFetch(
        async () => jsonResponse(makeReadingsBundle('src_recovered')),
        [
          { ...fault, delayTicks: Math.min(fault.delayTicks, 1) },
          { kind: 'ok', delayTicks: 0, retryAfterSec: 0, corruptVariant: 0 },
        ]
      );

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/data/readings.json')) {
          return readingsNetem.fetch(input, init);
        }
        return new Response('Not found', { status: 404 });
      };

      const dataSource = createHttpWikiDataSource({ fetchImpl, hasReadings: true, hasMediaChecklist: false });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider
              siteConfig={TEST_SITE_CONFIG}
              dataSource={dataSource}
              initialBundle={makeVersionedBundle(1)}
              session={{ authenticated: false, principal_kind: 'anonymous' }}
              capabilities={{
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: true,
                hasReadings: true,
                hasMediaChecklist: false,
              }}
            >
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        await flushUi(5);
        expect(latestCtxBox.current?.readingsLoading).toBe(false);
        expect(latestCtxBox.current?.readingsError).not.toBeNull();
        expect(latestCtxBox.current?.readings).toBeNull();

        await act(async () => {
          latestCtxBox.current?.ensureReadings();
        });
        await flushUi(5);

        expect(latestCtxBox.current?.readingsLoading).toBe(false);
        expect(latestCtxBox.current?.readingsError).toBeNull();
        expect(latestCtxBox.current?.readings?.documents['src_recovered']?.source_id).toBe('src_recovered');
        expect(latestCtxBox.current?.readableSourceIds.has('src_recovered')).toBe(true);
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });

  it('private-gate invariant under netem: anonymous + canReadArchive=false never fetches bundle, readings, or pronunciations even across reloadArchive calls', async () => {
    await hegel.testAsync(async (tc) => {
      const authFault = tc.draw(netemFaultGen(['ok', 'delay_reorder']));
      const reloadAttempts = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }));
      const hasReadings = tc.draw(gs.booleans());
      const hasMediaChecklist = tc.draw(gs.booleans());
      const requestedUrls: string[] = [];

      const netem = createHegelNetemFetch(
        async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          requestedUrls.push(url);
          if (url.endsWith('/api/auth/me')) {
            return jsonResponse({
              session: { authenticated: false, principal_kind: 'anonymous' },
              capabilities: {
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: false,
                hasReadings,
                hasMediaChecklist,
              },
              authProviders: { google: true, magicLink: true },
            });
          }
          return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, 401);
        },
        [authFault]
      );

      const dataSource = createHttpWikiDataSource({ fetchImpl: netem.fetch });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider siteConfig={TEST_SITE_CONFIG} dataSource={dataSource}>
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        await flushUi(10);

        for (let i = 0; i < reloadAttempts; i += 1) {
          await act(async () => {
            latestCtxBox.current?.reloadArchive();
          });
          await flushUi(3);
        }

        expect(latestCtxBox.current?.loading).toBe(false);
        expect(latestCtxBox.current?.error).toBeNull();
        expect(latestCtxBox.current?.bundle).toBeNull();
        expect(latestCtxBox.current?.capabilities.canReadArchive).toBe(false);
        expect(requestedUrls).toEqual(['/api/auth/me']);
        expect(requestedUrls.some((u) => u.includes('/api/bundle'))).toBe(false);
        expect(requestedUrls.some((u) => u.includes('readings.json'))).toBe(false);
        expect(requestedUrls.some((u) => u.includes('media-checklist.json'))).toBe(false);
        expect(requestedUrls.some((u) => u.includes('/api/pronunciations'))).toBe(false);
      } finally {
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // File: packages/ui/src/context/ArchiveDataContext.tsx:226-244 (ensureReadings) & :166-173 (clearCachedArchiveState)
  // Shrunk counterexample: readingsDelay = 2 (delay_reorder, delayTicks: 2)
  // Root cause: ensureReadings() invokes resolvedDataSource.loadReadings().then(setReadings) with no
  // cancellation token or session generation guard. When refreshSession() downgrades the session from
  // authenticated user to anonymous private gate and calls clearCachedArchiveState(), an in-flight
  // loadReadings() promise from the prior session still resolves afterward and repopulates `readings`
  // (and derived `readableSourceIds` / `featuredDocumentId`) with private document content.
  it('in-flight delayed loadReadings never repopulates readings after refreshSession downgrades to anonymous private gate', async () => {
    await hegel.testAsync(async (tc) => {
      const readingsDelay = tc.draw(gs.integers({ minValue: 2, maxValue: 4 }));
      let authenticated = true;
      let releaseReadings!: () => void;
      const readingsGate = new Promise<void>((resolve) => {
        releaseReadings = resolve;
      });

      const readingsNetem = createHegelNetemFetch(async () => {
        await readingsGate;
        return jsonResponse(makeReadingsBundle('src_private_diary'));
      }, [{ kind: 'delay_reorder', delayTicks: readingsDelay, retryAfterSec: 0, corruptVariant: 0 }]);

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/data/readings.json')) {
          return readingsNetem.fetch(input, init);
        }
        if (url.endsWith('/api/auth/me')) {
          if (authenticated) {
            return jsonResponse({
              session: {
                authenticated: true,
                principal_kind: 'user',
                email: 'member@example.test',
                displayName: 'Member',
                role: 'viewer',
              },
              capabilities: {
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: true,
                hasReadings: true,
                hasMediaChecklist: false,
              },
              authProviders: { google: true, magicLink: true },
            });
          }
          return jsonResponse({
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
        if (url.endsWith('/api/bundle')) {
          return jsonResponse(makeVersionedBundle(7), 200, { etag: '"v7"' });
        }
        if (url.endsWith('/api/pronunciations')) {
          return jsonResponse({ pronunciations: {} });
        }
        return new Response('Not found', { status: 404 });
      };

      const dataSource = createHttpWikiDataSource({ fetchImpl });

      const latestCtxBox: { current: ArchiveDataContextValue | null } = { current: null };
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      try {
        await act(async () => {
          root.render(
            <ArchiveDataProvider siteConfig={TEST_SITE_CONFIG} dataSource={dataSource}>
              <CaptureConsumer
                onValue={(v) => {
                  latestCtxBox.current = v;
                }}
              />
            </ArchiveDataProvider>
          );
        });

        // Wait for /api/auth/me + /api/bundle to finish and start /data/readings.json (still delayed).
        await flushUi(2);
        expect(latestCtxBox.current?.bundle?.people[0]?.id).toBe('per_v7');
        expect(readingsNetem.callCount()).toBe(1);
        expect(latestCtxBox.current?.readings).toBeNull();

        // Downgrade session to anonymous private gate while /data/readings.json is still mid-flight.
        authenticated = false;
        await act(async () => {
          await latestCtxBox.current?.refreshSession();
        });

        // Release and let the delayed /data/readings.json response arrive.
        releaseReadings();
        await flushUi(12);

        expect(latestCtxBox.current?.session?.principal_kind).toBe('anonymous');
        expect(latestCtxBox.current?.bundle).toBeNull();
        expect(latestCtxBox.current?.readings).toBeNull();
      } finally {
        releaseReadings();
        await act(async () => {
          root.unmount();
        });
        container.remove();
      }
    }, FAST_REACT_SETTINGS);
  });
});
