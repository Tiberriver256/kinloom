import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  asRevisionId,
  createDefaultOnboardingSessionResponse,
  type EntityType,
  type RevisionQuery,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError, HttpWikiDataSource } from './httpWikiDataSource.js';
import { StaticDemoDataSource } from './staticDemoDataSource.js';

const SETTINGS = { ...HEGEL_NETEM_SETTINGS, testCases: 35 } as const;

const NON_CORRUPT_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const ENTITY_TYPES: readonly EntityType[] = [
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
];

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function makeMinimalArchiveBundle(
  overrides: { maxRevisionId?: number; people?: Array<{ id: string; full_name: string }> } = {}
) {
  const people = (overrides.people ?? []).map((p) => ({
    id: p.id,
    slug: p.id.toLowerCase(),
    full_name: p.full_name,
    given_name: 'Archive',
    surname: 'Person',
    birth_year: 1880,
    death_year: 1955,
    is_living: false,
    event_count: 0,
    primary_place_id: 'pl_1',
  }));
  return {
    meta: {
      build_mode: 'private' as const,
      generated_at: '2026-12-03T00:00:00Z',
      max_revision_id: overrides.maxRevisionId ?? 1,
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
      },
    },
    people,
    events: [],
    residence_spans: [],
    places: [],
    place_ancestors: {},
    kinship: [],
    sources: [],
  };
}

function makeValidSessionPayload() {
  return {
    session: {
      authenticated: true,
      principal_kind: 'user',
      role: 'editor',
      email: 'editor@example.test',
      displayName: 'Editor',
    },
    capabilities: {
      canEdit: true,
      canUploadMedia: true,
      hasRevisionHistory: true,
      hasTalk: true,
      canManageSite: false,
      canReadArchive: true,
      hasReadings: true,
      hasMediaChecklist: true,
    },
    authProviders: {
      google: true,
      magicLink: true,
    },
  };
}

function makeValidOnboardingPayload() {
  return createDefaultOnboardingSessionResponse();
}

function makeValidEntityGetPayload(entityId: string) {
  return {
    entity: { id: entityId, full_name: `Person ${entityId}` },
    current_revision_id: 4,
    has_primary_source: true,
    deleted_at: null,
    updated_at: '2026-12-03T00:00:00Z',
  };
}

function makeValidRevisionListPayload(entityType: EntityType, entityId: string) {
  return {
    items: [
      {
        revision_id: 4,
        batch_id: null,
        entity_type: entityType,
        entity_id: entityId,
        parent_revision_id: 3,
        action: 'update',
        reverted_revision_id: null,
        author_id: 'editor@example.test',
        author_name: 'Editor',
        author_type: 'human',
        summary: 'Verified birth record',
        has_primary_source: true,
        before_json: null,
        after_json: { id: entityId },
        created_at: '2026-12-03T00:00:00Z',
      },
    ],
    next_cursor: null,
  };
}

function makeValidReadingsPayload() {
  return {
    generated_at: '2026-12-03T00:00:00Z',
    chapters: [],
  };
}

function makeValidTalkCommentsPayload(entityType: EntityType, entityId: string) {
  return {
    comments: [
      {
        comment_id: 1,
        entity_type: entityType,
        entity_id: entityId,
        author_id: 'editor@example.test',
        author_name: 'Editor',
        body_md: 'Cross-checked census record.',
        created_at: '2026-12-03T00:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ],
  };
}

function makeValidPronunciationsPayload() {
  return {
    pronunciations: {
      Kinloom: { phonetic: 'KIN-loom', ipa: '/ˈkɪn.luːm/' },
    },
  };
}

function makeValidInvitePreviewPayload() {
  return {
    status: 'active',
    label: 'Family Invite',
    expires_at: '2027-01-01T00:00:00Z',
  };
}

function makeHealthyWikiBaseFetch(entityId = 'p_1', entityType: EntityType = 'person') {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.endsWith('/api/bundle')) {
      return jsonResponse(makeMinimalArchiveBundle({ maxRevisionId: 12 }), 200, { etag: '"r12"' });
    }
    if (url.endsWith('/api/auth/me')) {
      return jsonResponse(makeValidSessionPayload());
    }
    if (url.endsWith('/api/auth/me/onboarding')) {
      return jsonResponse(makeValidOnboardingPayload());
    }
    if (url.includes('/api/entities/')) {
      return jsonResponse(makeValidEntityGetPayload(entityId));
    }
    if (url.includes('/api/revisions')) {
      return jsonResponse(makeValidRevisionListPayload(entityType, entityId));
    }
    if (url.includes('/api/talk/')) {
      return jsonResponse(makeValidTalkCommentsPayload(entityType, entityId));
    }
    if (url.endsWith('/api/pronunciations')) {
      return jsonResponse(makeValidPronunciationsPayload());
    }
    if (url.includes('/api/auth/invite/') && url.endsWith('/preview')) {
      return jsonResponse(makeValidInvitePreviewPayload());
    }
    if (url.endsWith('data/readings.json')) {
      return jsonResponse(makeValidReadingsPayload());
    }
    if (url.endsWith('data/media-checklist.json')) {
      return jsonResponse({ items: [] });
    }
    return new Response('Not found', { status: 404 });
  };
}

function assertExpectedFaultOutcome(kind: NetemFaultKind, err: unknown): void {
  if (kind === 'loss') {
    expect(err).toBeInstanceOf(TypeError);
    return;
  }
  if (kind === 'timeout') {
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    return;
  }
  if (kind.startsWith('http_')) {
    const expectedStatus = Number(kind.slice(5));
    expect(err).toBeInstanceOf(ApiClientError);
    const apiErr = err as ApiClientError;
    expect(apiErr.status).toBe(expectedStatus);
    expect(apiErr.code.length).toBeGreaterThan(0);
    return;
  }
  throw new Error(`Unexpected error for fault kind ${kind}: ${String(err)}`);
}

const safeIdGen = gs.text({
  minSize: 1,
  maxSize: 24,
  alphabet: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-',
});

const arbitraryIdGen = gs.text({
  minSize: 1,
  maxSize: 32,
});

describe('HttpWikiDataSource Hegel + netem property tests', () => {
  it('propagates HTTP status codes and transport faults deterministically across read endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 1,
          maxSize: 6,
          allowedKinds: NON_CORRUPT_FAULTS,
        })
      );
      const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
      const entityId = tc.draw(safeIdGen);
      const token = tc.draw(safeIdGen);

      const handle = createHegelNetemFetch(makeHealthyWikiBaseFetch(entityId, entityType), schedule);
      const ds = new HttpWikiDataSource({
        apiBaseUrl: 'https://wiki.example.test',
        assetBaseUrl: 'https://wiki.example.test/',
        fetchImpl: handle.fetch,
      });

      const endpoints: Array<() => Promise<unknown>> = [
        () => ds.loadArchive(),
        () => ds.getSession(),
        () => ds.getOnboardingState(),
        () => ds.getEntity(entityType, entityId),
        () => ds.listRevisions({ entity_type: entityType, entity_id: entityId, limit: 10 }),
        () => ds.listTalkComments(entityType, entityId),
        () => ds.loadPronunciations(),
        () => ds.previewInvite(token),
        () => ds.loadReadings(),
      ];

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        if (!step) {
          continue;
        }
        const endpointIdx = tc.draw(gs.integers({ minValue: 0, maxValue: endpoints.length - 1 }));
        const call = endpoints[endpointIdx];
        if (!call) {
          continue;
        }
        try {
          const result = await call();
          expect(['ok', 'delay_reorder', 'duplicate_replay']).toContain(step.kind);
          expect(result).toBeDefined();
        } catch (err) {
          expect(err).not.toBeInstanceOf(SyntaxError);
          assertExpectedFaultOutcome(step.kind, err);
        }
      }

      expect(handle.callCount()).toBe(schedule.length);
    }, SETTINGS);
  });

  it('converts non-2xx HTML gateway error pages (500/502/503) into ApiClientError without leaking SyntaxError', async () => {
    await hegel.testAsync(async (tc) => {
      const status = tc.draw(gs.sampledFrom([401, 403, 409, 429, 500, 502, 503, 504] as const));
      const htmlBody = tc.draw(
        gs.sampledFrom([
          '<html><body><h1>502 Bad Gateway</h1></body></html>',
          '<!doctype html><html><body>Service Unavailable</body></html>',
          'Upstream connect error or disconnect/reset before headers',
          '',
        ])
      );
      const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
      const entityId = tc.draw(safeIdGen);

      const ds = new HttpWikiDataSource({
        fetchImpl: async () =>
          new Response(htmlBody, {
            status,
            statusText: `Fault ${status}`,
            headers: { 'content-type': 'text/html' },
          }),
      });

      for (const invoke of [
        () => ds.loadArchive(),
        () => ds.getSession(),
        () => ds.getEntity(entityType, entityId),
        () => ds.listRevisions({ entity_id: entityId }),
        () => ds.loadReadings(),
        () => ds.loadPronunciations(),
        () => ds.previewInvite(entityId),
      ]) {
        let caught: unknown;
        try {
          await invoke();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(ApiClientError);
        expect(caught).not.toBeInstanceOf(SyntaxError);
        const apiErr = caught as ApiClientError;
        expect(apiErr.status).toBe(status);
        expect(apiErr.code).toBe(`HTTP_${status}`);
      }
    }, SETTINGS);
  });

  it('preserves cached archive bundle and ETag across transient netem faults and 304 Not Modified', async () => {
    await hegel.testAsync(async (tc) => {
      const faultSchedule = tc.draw(
        netemScheduleGen({
          minSize: 1,
          maxSize: 5,
          allowedKinds: ['loss', 'timeout', 'http_500', 'http_502', 'http_503', 'http_429'],
        })
      );
      const revId = tc.draw(gs.integers({ minValue: 1, maxValue: 5000 }));
      const etag = `"r${revId}"`;

      let baseCall = 0;
      const seenIfNoneMatch: Array<string | undefined> = [];

      const fullSchedule = [
        { kind: 'ok' as const, delayTicks: 0, retryAfterSec: 0, corruptVariant: 0 as const },
        ...faultSchedule,
        { kind: 'ok' as const, delayTicks: 0, retryAfterSec: 0, corruptVariant: 0 as const },
      ];

      const handle = createHegelNetemFetch(async (_input, init) => {
        baseCall += 1;
        const headers = init?.headers as Record<string, string> | undefined;
        seenIfNoneMatch.push(headers?.['if-none-match']);
        if (baseCall === 1) {
          return jsonResponse(makeMinimalArchiveBundle({ maxRevisionId: revId }), 200, { etag });
        }
        return new Response(null, { status: 304, headers: { etag } });
      }, fullSchedule);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      const initial = await ds.loadArchive();
      expect(initial.notModified).toBe(false);
      expect(initial.etag).toBe(etag);
      expect(initial.bundle.meta.max_revision_id).toBe(revId);

      for (const step of faultSchedule) {
        let caught: unknown;
        try {
          await ds.loadArchive();
        } catch (err) {
          caught = err;
        }
        assertExpectedFaultOutcome(step.kind, caught);
      }

      const afterFaults = await ds.loadArchive();
      expect(afterFaults.notModified).toBe(true);
      expect(afterFaults.etag).toBe(etag);
      expect(afterFaults.bundle.meta.max_revision_id).toBe(revId);
      expect(seenIfNoneMatch[seenIfNoneMatch.length - 1]).toBe(etag);
    }, SETTINGS);
  });

  it('honors AbortSignal (pre-aborted and in-flight) across signal-accepting read endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const preAborted = tc.draw(gs.booleans());
      const delayTicks = tc.draw(gs.integers({ minValue: 1, maxValue: 4 }));
      const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
      const entityId = tc.draw(safeIdGen);
      const endpointKind = tc.draw(
        gs.sampledFrom(['session', 'onboarding', 'entity', 'pronunciations', 'invite'] as const)
      );

      const handle = createHegelNetemFetch(makeHealthyWikiBaseFetch(entityId, entityType), [
        { kind: 'delay_reorder', delayTicks, retryAfterSec: 0, corruptVariant: 0 },
      ]);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const controller = new AbortController();

      if (preAborted) {
        controller.abort();
      } else {
        setTimeout(() => controller.abort(), 0);
      }

      const invoke = (): Promise<unknown> => {
        switch (endpointKind) {
          case 'session':
            return ds.getSession({ signal: controller.signal });
          case 'onboarding':
            return ds.getOnboardingState({ signal: controller.signal });
          case 'entity':
            return ds.getEntity(entityType, entityId, { signal: controller.signal });
          case 'pronunciations':
            return ds.loadPronunciations({ signal: controller.signal });
          case 'invite':
            return ds.previewInvite(entityId, { signal: controller.signal });
        }
      };

      let caught: unknown;
      try {
        await invoke();
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(DOMException);
      expect((caught as DOMException).name).toBe('AbortError');
    }, SETTINGS);
  });

  it('rejects malformed 200 JSON shapes with ApiClientError(INVALID_API_RESPONSE)', async () => {
    await hegel.testAsync(async (tc) => {
      const malformedPayload = tc.draw(
        gs.sampledFrom<unknown>([
          null,
          42,
          'unexpected-string',
          true,
          [],
          {},
          { session: 'bad', capabilities: null },
          { items: 'not-an-array' },
          { entity: 123, current_revision_id: 'NaN' },
          { status: 'bogus_status' },
          { comments: [{ comment_id: 'bad' }] },
        ])
      );
      const endpointKind = tc.draw(
        gs.sampledFrom([
          'loadArchive',
          'getSession',
          'getOnboardingState',
          'getEntity',
          'listRevisions',
          'listTalkComments',
          'previewInvite',
          'loadMediaChecklist',
        ] as const)
      );

      const ds = new HttpWikiDataSource({
        fetchImpl: async () => jsonResponse(malformedPayload, 200),
      });

      const invoke = (): Promise<unknown> => {
        switch (endpointKind) {
          case 'loadArchive':
            return ds.loadArchive();
          case 'getSession':
            return ds.getSession();
          case 'getOnboardingState':
            return ds.getOnboardingState();
          case 'getEntity':
            return ds.getEntity('person', 'p_1');
          case 'listRevisions':
            return ds.listRevisions();
          case 'listTalkComments':
            return ds.listTalkComments('person', 'p_1');
          case 'previewInvite':
            return ds.previewInvite('tok_1');
          case 'loadMediaChecklist':
            return ds.loadMediaChecklist();
        }
      };

      let caught: unknown;
      try {
        await invoke();
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      const apiErr = caught as ApiClientError;
      expect(apiErr.status).toBe(200);
      expect(apiErr.code).toBe('INVALID_API_RESPONSE');
    }, SETTINGS);
  });

  it('safely URL-encodes arbitrary entity IDs, revision queries, and invite tokens', async () => {
    await hegel.testAsync(async (tc) => {
      const entityType = tc.draw(gs.sampledFrom([...ENTITY_TYPES]));
      const entityId = tc.draw(arbitraryIdGen);
      const token = tc.draw(arbitraryIdGen);
      const nextPath = tc.draw(arbitraryIdGen);
      const limit = tc.draw(gs.integers({ minValue: 1, maxValue: 200 }));
      const cursor = tc.draw(gs.integers({ minValue: 0, maxValue: 10000 }));

      const seenUrls: string[] = [];
      const ds = new HttpWikiDataSource({
        apiBaseUrl: 'https://wiki.example.test/',
        fetchImpl: async (input) => {
          const url = String(input);
          seenUrls.push(url);
          if (url.includes('/api/entities/')) {
            return jsonResponse(makeValidEntityGetPayload(entityId));
          }
          if (url.includes('/api/revisions')) {
            return jsonResponse(makeValidRevisionListPayload(entityType, entityId));
          }
          return jsonResponse(makeValidInvitePreviewPayload());
        },
      });

      const entityRes = await ds.getEntity(entityType, entityId);
      expect(entityRes.current_revision_id).toBe(4);
      expect(seenUrls[0]).toBe(
        `https://wiki.example.test/api/entities/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`
      );

      const query: RevisionQuery = {
        entity_type: entityType,
        entity_id: entityId,
        cursor: asRevisionId(cursor),
        limit,
      };
      const revRes = await ds.listRevisions(query);
      expect(revRes.items).toHaveLength(1);
      const parsedRevUrl = new URL(seenUrls[1] ?? '');
      expect(parsedRevUrl.pathname).toBe('/api/revisions');
      expect(parsedRevUrl.searchParams.get('entity_type')).toBe(entityType);
      expect(parsedRevUrl.searchParams.get('entity_id')).toBe(entityId);
      expect(parsedRevUrl.searchParams.get('cursor')).toBe(String(cursor));
      expect(parsedRevUrl.searchParams.get('limit')).toBe(String(limit));

      const previewRes = await ds.previewInvite(token);
      expect(previewRes.status).toBe('active');
      expect(seenUrls[2]).toBe(
        `https://wiki.example.test/api/auth/invite/${encodeURIComponent(token)}/preview`
      );

      const googleUrl = ds.getGoogleSignInUrl(nextPath, { selectAccount: true, inviteToken: token });
      const parsedGoogle = new URL(googleUrl);
      expect(parsedGoogle.pathname).toBe('/api/auth/google/start');
      expect(parsedGoogle.searchParams.get('next')).toBe(nextPath);
      expect(parsedGoogle.searchParams.get('select_account')).toBe('1');
      expect(parsedGoogle.searchParams.get('invite_token')).toBe(token);

      const guestUrl = ds.getInviteGuestPreviewUrl(token, nextPath);
      expect(
        guestUrl.startsWith(`https://wiki.example.test/api/auth/invite/${encodeURIComponent(token)}`)
      ).toBe(true);
    }, SETTINGS);
  });

  it('degrades loadMediaChecklist to [] on network loss, timeout, and HTTP error faults', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(
        netemFaultGen([
          'loss',
          'timeout',
          'http_401',
          'http_409',
          'http_429',
          'http_500',
          'http_502',
          'http_503',
        ])
      );
      const handle = createHegelNetemFetch(makeHealthyWikiBaseFetch(), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      const items = await ds.loadMediaChecklist();
      expect(items).toEqual([]);
    }, SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // HttpWikiDataSource.requestJson (packages/ui/src/adapters/httpWikiDataSource.ts:114),
  // loadArchive (:154), loadReadings (:191), loadMediaChecklist (:218), updateEntity (:331),
  // uploadMedia (:481), and loadPronunciations (:563) call `await res.json()` outside any
  // try/catch block. When netem injects `corrupt_json` (HTTP 200 with truncated JSON,
  // empty body, or an HTML 502 proxy error page), a raw `SyntaxError` leaks to callers
  // instead of `ApiClientError(200, 'INVALID_API_RESPONSE', ...)`.
  it('BUG: wraps corrupt_json / HTML 200 responses as ApiClientError without leaking raw SyntaxError', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const endpointKind = tc.draw(
        gs.sampledFrom([
          'loadArchive',
          'getSession',
          'getEntity',
          'listRevisions',
          'loadReadings',
          'loadMediaChecklist',
          'loadPronunciations',
        ] as const)
      );

      const handle = createHegelNetemFetch(makeHealthyWikiBaseFetch(), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      let caught: unknown;
      try {
        switch (endpointKind) {
          case 'loadArchive':
            await ds.loadArchive();
            break;
          case 'getSession':
            await ds.getSession();
            break;
          case 'getEntity':
            await ds.getEntity('person', 'p_1');
            break;
          case 'listRevisions':
            await ds.listRevisions();
            break;
          case 'loadReadings':
            await ds.loadReadings();
            break;
          case 'loadMediaChecklist':
            await ds.loadMediaChecklist();
            break;
          case 'loadPronunciations':
            await ds.loadPronunciations();
            break;
        }
      } catch (err) {
        caught = err;
      }

      expect(caught).not.toBeInstanceOf(SyntaxError);
      expect(caught).toBeInstanceOf(ApiClientError);
      expect((caught as ApiClientError).code).toBe('INVALID_API_RESPONSE');
    }, SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // HttpWikiDataSource.updateEntity (packages/ui/src/adapters/httpWikiDataSource.ts:323-326)
  // assumes every HTTP 409 carries a valid OptimisticConflictErrorSchema in `err.details`.
  // When netem injects `http_409` (a generic 409 JSON envelope without `error.details`),
  // `normalizeConflict(err.details)` throws an unhandled `ZodError` instead of `ApiClientError`.
  it('BUG: updateEntity handles non-conflict HTTP 409 envelopes as ApiClientError instead of raw ZodError', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['http_409']));
      const entityId = tc.draw(safeIdGen);
      const handle = createHegelNetemFetch(makeHealthyWikiBaseFetch(entityId), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      let caught: unknown;
      try {
        await ds.updateEntity('person', entityId, {
          data: { id: entityId, full_name: 'Updated Name' },
          expected_parent_revision_id: asRevisionId(1),
          summary: 'Edit name',
          has_primary_source: true,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      expect((caught as ApiClientError).status).toBe(409);
    }, SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // HttpWikiDataSource.loadReadings (packages/ui/src/adapters/httpWikiDataSource.ts:196-197)
  // and loadPronunciations (:563-564) call schema/response parsers without catching parse errors
  // into `ApiClientError(res.status, 'INVALID_API_RESPONSE', ...)`, leaking raw ZodError/Error
  // unlike requestJson (:115-123), loadArchive (:157-166), and loadMediaChecklist (:230-239).
  it('BUG: loadReadings and loadPronunciations wrap malformed 200 payloads as ApiClientError(INVALID_API_RESPONSE)', async () => {
    await hegel.testAsync(async (tc) => {
      const badBody = tc.draw(
        gs.sampledFrom<unknown>([{}, { chapters: 'invalid' }, { pronunciations: 123 }])
      );
      const endpoint = tc.draw(gs.sampledFrom(['loadReadings', 'loadPronunciations'] as const));
      const ds = new HttpWikiDataSource({
        fetchImpl: async () => jsonResponse(badBody, 200),
      });

      let caught: unknown;
      try {
        if (endpoint === 'loadReadings') {
          await ds.loadReadings();
        } else {
          await ds.loadPronunciations();
        }
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      expect((caught as ApiClientError).code).toBe('INVALID_API_RESPONSE');
    }, SETTINGS);
  });
});

describe('StaticDemoDataSource Hegel + netem property tests', () => {
  it('returns fresh, read-only anonymous session and default onboarding state under concurrent calls', async () => {
    await hegel.testAsync(async (tc) => {
      const concurrency = tc.draw(gs.integers({ minValue: 2, maxValue: 10 }));
      const basePath = tc.draw(gs.sampledFrom(['/', '/demo', '/demo/', 'https://demo.example.test/archive']));
      const ds = new StaticDemoDataSource(basePath, async () => new Response('unused', { status: 404 }));

      const sessions = await Promise.all(Array.from({ length: concurrency }, () => ds.getSession()));
      const onboardings = await Promise.all(
        Array.from({ length: concurrency }, () => ds.getOnboardingState())
      );

      for (const s of sessions) {
        expect(s.session).toEqual({ authenticated: false, principal_kind: 'anonymous' });
        expect(s.capabilities).toEqual({
          canEdit: false,
          canUploadMedia: false,
          hasRevisionHistory: false,
          hasTalk: false,
          canManageSite: false,
          canCreateInvites: false,
        });
      }

      // Mutating a returned session/capabilities copy must not leak into subsequent calls.
      const first = sessions[0];
      if (first) {
        first.session.authenticated = true;
        first.capabilities.canEdit = true;
      }
      const fresh = await ds.getSession();
      expect(fresh.session.authenticated).toBe(false);
      expect(fresh.capabilities.canEdit).toBe(false);

      expect(onboardings).toHaveLength(concurrency);
      for (const ob of onboardings) {
        expect(ob).toBeDefined();
      }
    }, SETTINGS);
  });

  it('handles arbitrary Hegel-generated entity IDs, base URLs, and concurrent netem schedules cleanly', async () => {
    await hegel.testAsync(async (tc) => {
      const peopleIds = tc.draw(gs.arrays(safeIdGen, { minSize: 0, maxSize: 6 }));
      const uniqueIds = [...new Set(peopleIds)];
      const baseUrl = tc.draw(gs.sampledFrom(['/', '/kinloom', '/kinloom/', 'https://static.example.test']));
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 2,
          maxSize: 6,
          allowedKinds: NON_CORRUPT_FAULTS,
        })
      );

      const bundlePayload = makeMinimalArchiveBundle({
        maxRevisionId: uniqueIds.length,
        people: uniqueIds.map((id) => ({ id, full_name: `Archive Person ${id}` })),
      });

      const handle = createHegelNetemFetch(async (input) => {
        const url = String(input);
        if (url.endsWith('data/archive.json')) {
          return jsonResponse(bundlePayload, 200, { etag: `"static-${uniqueIds.length}"` });
        }
        if (url.endsWith('data/readings.json')) {
          return jsonResponse(makeValidReadingsPayload(), 200);
        }
        if (url.endsWith('data/media-checklist.json')) {
          return jsonResponse({ items: [] }, 200);
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      globalThis.__KINLOOM_ARCHIVE_PROMISE__ = null;
      const ds = new StaticDemoDataSource(baseUrl, handle.fetch);

      // Run concurrent calls against netem schedule (delay_reorder, loss, timeout, HTTP errors, replays)
      const results = await Promise.allSettled([
        ds.loadArchive(),
        ds.loadReadings(),
        ds.loadMediaChecklist(),
        ds.getSession(),
      ]);

      // getSession never hits the network and must always fulfill.
      expect(results[3]?.status).toBe('fulfilled');

      // loadMediaChecklist degrades to [] on network/HTTP faults, so it must always fulfill here.
      expect(results[2]?.status).toBe('fulfilled');
      if (results[2]?.status === 'fulfilled') {
        expect(results[2].value).toEqual([]);
      }

      // loadArchive either fulfills with all generated entity IDs intact or rejects cleanly (no SyntaxError).
      if (results[0]?.status === 'fulfilled') {
        const loadedIds = results[0].value.bundle.people.map((p) => p.id);
        expect(loadedIds).toEqual(uniqueIds);
        expect(results[0].value.notModified).toBe(false);
      } else if (results[0]?.status === 'rejected') {
        expect(results[0].reason).not.toBeInstanceOf(SyntaxError);
        expect(results[0].reason).toBeInstanceOf(Error);
      }

      // loadReadings either fulfills with valid ReadingsBundle/null or rejects cleanly.
      if (results[1]?.status === 'rejected') {
        expect(results[1].reason).not.toBeInstanceOf(SyntaxError);
        expect(results[1].reason).toBeInstanceOf(Error);
      }
    }, SETTINGS);
  });

  it('consumes preloaded __KINLOOM_ARCHIVE_PROMISE__ once and falls back to fetch on failure or non-OK', async () => {
    await hegel.testAsync(async (tc) => {
      const preloadMode = tc.draw(gs.sampledFrom(['ok', 'http_500', 'rejected'] as const));
      const personId = tc.draw(safeIdGen);
      const preloadBundle = makeMinimalArchiveBundle({
        maxRevisionId: 99,
        people: [{ id: personId, full_name: `Preloaded ${personId}` }],
      });
      const fallbackBundle = makeMinimalArchiveBundle({
        maxRevisionId: 100,
        people: [{ id: `${personId}_fb`, full_name: `Fallback ${personId}` }],
      });

      if (preloadMode === 'ok') {
        globalThis.__KINLOOM_ARCHIVE_PROMISE__ = Promise.resolve(jsonResponse(preloadBundle, 200));
      } else if (preloadMode === 'http_500') {
        globalThis.__KINLOOM_ARCHIVE_PROMISE__ = Promise.resolve(new Response('Error', { status: 500 }));
      } else {
        const rejected = Promise.reject(new TypeError('Preload network failure'));
        // Avoid unhandled rejection warning before StaticDemoDataSource awaits it.
        rejected.catch(() => {});
        globalThis.__KINLOOM_ARCHIVE_PROMISE__ = rejected;
      }

      let fetchCalls = 0;
      const ds = new StaticDemoDataSource('/demo/', async () => {
        fetchCalls += 1;
        return jsonResponse(fallbackBundle, 200);
      });

      const first = await ds.loadArchive();
      expect(globalThis.__KINLOOM_ARCHIVE_PROMISE__).toBeNull();

      if (preloadMode === 'ok') {
        expect(fetchCalls).toBe(0);
        expect(first.bundle.meta.max_revision_id).toBe(99);
        expect(first.bundle.people[0]?.id).toBe(personId);
      } else {
        expect(fetchCalls).toBe(1);
        expect(first.bundle.meta.max_revision_id).toBe(100);
        expect(first.bundle.people[0]?.id).toBe(`${personId}_fb`);
      }

      // Second call must always hit fetchImpl because the preload promise was cleared.
      const second = await ds.loadArchive();
      expect(second.bundle.meta.max_revision_id).toBe(100);
      expect(fetchCalls).toBe(preloadMode === 'ok' ? 1 : 2);
    }, SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // StaticDemoDataSource.loadMediaChecklist (packages/ui/src/adapters/staticDemoDataSource.ts:122)
  // catches fetch failures (:116) and non-OK responses (:119) to return `[]`, but calls
  // `await res.json()` outside try/catch. Under netem `corrupt_json` (e.g. a static host SPA
  // returning HTTP 200 HTML index.html or truncated JSON), a raw `SyntaxError` leaks instead
  // of degrading gracefully or throwing a domain validation error.
  it('BUG: StaticDemoDataSource.loadMediaChecklist does not leak raw SyntaxError on corrupt_json / HTML 200 fallback', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const handle = createHegelNetemFetch(async () => jsonResponse({ items: [] }), [fault]);
      const ds = new StaticDemoDataSource('/demo/', handle.fetch);

      let caught: unknown;
      try {
        const items = await ds.loadMediaChecklist();
        expect(Array.isArray(items)).toBe(true);
      } catch (err) {
        caught = err;
      }

      if (caught !== undefined) {
        expect(caught).not.toBeInstanceOf(SyntaxError);
      }
    }, SETTINGS);
  });
});
