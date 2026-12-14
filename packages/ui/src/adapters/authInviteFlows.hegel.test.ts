import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  type ArchiveCapabilities,
  type ArchiveSessionState,
  type AuthMemberRole,
  canAutoEnrollViaInvite,
  canCompleteAdminAuth,
  canCompleteMemberEditorAuth,
  createDefaultOnboardingSessionResponse,
  evaluateInviteStatus,
  isInviteActive,
  resolveCapabilities,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createActor, waitFor } from 'xstate';
import {
  type AuthSessionEvent,
  type AuthSessionSnapshot,
  type AuthUrlErrorState,
  authSessionMachine,
  deriveSessionFromAuthSnapshot,
} from '../machines/authSessionMachine.js';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  type NetemFaultStep,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError, HttpWikiDataSource } from './httpWikiDataSource.js';

const SETTINGS = { ...HEGEL_NETEM_SETTINGS, testCases: 35 } as const;

const ALL_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const FAILURE_FAULTS: readonly NetemFaultKind[] = [
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
];

const HTTP_ERROR_FAULTS: readonly NetemFaultKind[] = [
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
];

const SUCCESS_FAULTS: readonly NetemFaultKind[] = ['ok', 'delay_reorder', 'duplicate_replay'];

const ADMIN_CAPABILITIES: ArchiveCapabilities = {
  canEdit: true,
  canUploadMedia: true,
  hasRevisionHistory: true,
  hasTalk: true,
  canManageSite: true,
  canReadArchive: true,
  hasReadings: true,
  hasMediaChecklist: true,
};

const EDITOR_CAPABILITIES: ArchiveCapabilities = {
  canEdit: true,
  canUploadMedia: true,
  hasRevisionHistory: true,
  hasTalk: true,
  canManageSite: false,
  canReadArchive: true,
  hasReadings: true,
  hasMediaChecklist: false,
};

const INVITE_CAPABILITIES: ArchiveCapabilities = {
  canEdit: false,
  canUploadMedia: false,
  hasRevisionHistory: true,
  hasTalk: true,
  canManageSite: false,
  canReadArchive: true,
};

const ANON_CAPABILITIES: ArchiveCapabilities = {
  canEdit: false,
  canUploadMedia: false,
  hasRevisionHistory: false,
  hasTalk: false,
  canManageSite: false,
  canReadArchive: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function isHttpErrorFault(kind: NetemFaultKind): boolean {
  return kind.startsWith('http_');
}

function expectedHttpStatus(kind: NetemFaultKind): number {
  return Number(kind.slice(5));
}

function isSuccessFault(kind: NetemFaultKind): boolean {
  return kind === 'ok' || kind === 'delay_reorder' || kind === 'duplicate_replay';
}

function assertRejectedForFault(err: unknown, fault: NetemFaultStep): void {
  if (fault.kind === 'loss') {
    expect(err).toBeInstanceOf(TypeError);
    return;
  }
  if (fault.kind === 'timeout') {
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
    return;
  }
  if (isHttpErrorFault(fault.kind)) {
    expect(err).toBeInstanceOf(ApiClientError);
    const apiErr = err as ApiClientError;
    expect(apiErr.status).toBe(expectedHttpStatus(fault.kind));
    expect(apiErr.code.length).toBeGreaterThan(0);
    expect(apiErr.message.length).toBeGreaterThan(0);
    return;
  }
  if (fault.kind === 'corrupt_json') {
    expect(err).toBeInstanceOf(Error);
    return;
  }
  throw new Error(`Unexpected rejection for fault kind ${fault.kind}: ${String(err)}`);
}

function makeSessionPayload(kind: 'anonymous' | 'invite_viewer' | 'editor' | 'admin') {
  if (kind === 'admin') {
    return {
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        email: 'admin@kinloom.test',
        displayName: 'Archive Admin',
        role: 'admin' as const,
      },
      capabilities: ADMIN_CAPABILITIES,
      authProviders: { google: true, magicLink: true },
    };
  }
  if (kind === 'editor') {
    return {
      session: {
        authenticated: true,
        principal_kind: 'user' as const,
        email: 'editor@kinloom.test',
        displayName: 'Archive Editor',
        role: 'editor' as const,
      },
      capabilities: EDITOR_CAPABILITIES,
      authProviders: { google: true, magicLink: true },
    };
  }
  if (kind === 'invite_viewer') {
    return {
      session: {
        authenticated: false,
        principal_kind: 'invite_viewer' as const,
        role: 'viewer' as const,
        inviteLabel: 'Family Reunion Link',
      },
      capabilities: INVITE_CAPABILITIES,
      authProviders: { google: true, magicLink: true },
    };
  }
  return {
    session: {
      authenticated: false,
      principal_kind: 'anonymous' as const,
    },
    capabilities: ANON_CAPABILITIES,
    authProviders: { google: true, magicLink: true },
  };
}

function isStableAuthState(snapshot: AuthSessionSnapshot): boolean {
  return (
    snapshot.matches('anonymous') ||
    snapshot.matches('readOnlyInvite') ||
    snapshot.matches('awaitingMagicLinkClick') ||
    snapshot.matches({ authenticated: 'viewer' }) ||
    snapshot.matches({ authenticated: 'editor' }) ||
    snapshot.matches({ authenticated: 'admin' })
  );
}

function assertAuthSnapshotInvariants(snapshot: AuthSessionSnapshot): void {
  expect(isStableAuthState(snapshot)).toBe(true);
  expect(snapshot.hasTag('loading')).toBe(false);

  const derived = deriveSessionFromAuthSnapshot(snapshot);
  if (snapshot.matches({ authenticated: 'admin' })) {
    expect(snapshot.context.role).toBe('admin');
    expect(derived.session.authenticated).toBe(true);
    expect(derived.session.principal_kind).toBe('user');
    expect(derived.session.role).toBe('admin');
  } else if (snapshot.matches({ authenticated: 'editor' })) {
    expect(snapshot.context.role).toBe('editor');
    expect(derived.session.authenticated).toBe(true);
    expect(derived.session.principal_kind).toBe('user');
    expect(derived.session.role).toBe('editor');
  } else if (snapshot.matches('readOnlyInvite')) {
    expect(snapshot.context.role).toBeNull();
    expect(snapshot.context.pendingInviteToken).not.toBeNull();
    expect(derived.session.authenticated).toBe(false);
    expect(derived.session.principal_kind).toBe('invite_viewer');
    expect(derived.session.role).toBe('viewer');
  } else if (snapshot.matches('anonymous')) {
    expect(snapshot.context.role).toBeNull();
    expect(snapshot.context.pendingInviteToken).toBeNull();
    expect(derived.session.authenticated).toBe(false);
    expect(derived.session.principal_kind).toBe('anonymous');
  } else if (snapshot.matches('awaitingMagicLinkClick')) {
    expect(snapshot.context.magicLinkResendCount).toBeGreaterThanOrEqual(0);
    expect(derived.session.authenticated).toBe(false);
  }
}

const tokenGen = gs.text({ minSize: 1, maxSize: 32 });
const safePathGen = gs.sampledFrom(['/', '/tree', '/people/p_1', '/admin#invites', '/evidence?tab=1']);
const urlErrorGen: gs.PrintableGenerator<AuthUrlErrorState> = gs.record({
  code: gs.sampledFrom(['AUTH_EXPIRED', 'INVITE_REVOKED', 'OAUTH_DENIED', 'MAGIC_LINK_USED']),
  provider: gs.sampledFrom(['google', 'magic_link', 'invite', null] as const),
});

describe('HttpWikiDataSource auth, session, magic-link, and onboarding under netem', () => {
  it('handles getSession across all netem faults and respects AbortSignal cancellation', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(ALL_FAULTS));
      const sessionKind = tc.draw(gs.sampledFrom(['anonymous', 'invite_viewer', 'editor', 'admin'] as const));
      const preAbort = tc.draw(gs.booleans());
      const payload = makeSessionPayload(sessionKind);

      const handle = createHegelNetemFetch(
        async (input) => {
          expect(String(input)).toBe('https://wiki.test/api/auth/me');
          return jsonResponse(payload);
        },
        [fault]
      );

      const ds = new HttpWikiDataSource({
        apiBaseUrl: 'https://wiki.test/',
        fetchImpl: handle.fetch,
      });

      const controller = new AbortController();
      if (preAbort) {
        controller.abort();
      }

      try {
        const res = await ds.getSession({ signal: controller.signal });
        expect(preAbort).toBe(false);
        expect(isSuccessFault(fault.kind)).toBe(true);
        expect(res.session.principal_kind).toBe(payload.session.principal_kind);
        expect(res.session.authenticated).toBe(payload.session.authenticated);
        expect(res.capabilities.canEdit).toBe(payload.capabilities.canEdit);
        expect(res.authProviders).toEqual(payload.authProviders);
      } catch (err) {
        if (preAbort) {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as DOMException).name).toBe('AbortError');
        } else {
          expect(isSuccessFault(fault.kind)).toBe(false);
          assertRejectedForFault(err, fault);
        }
      }
    }, SETTINGS);
  });

  it('handles requestMagicLink payload serialization and all netem faults', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(ALL_FAULTS));
      const email = tc.draw(gs.emails());
      const next = tc.draw(gs.optional(safePathGen));
      const inviteToken = tc.draw(gs.optional(tokenGen));
      const sentFlag = tc.draw(gs.booleans());

      let capturedBody: Record<string, unknown> | null = null;
      const handle = createHegelNetemFetch(
        async (input, init) => {
          expect(String(input)).toBe('/api/auth/magic-link/request');
          expect(init?.method).toBe('POST');
          capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return jsonResponse({ sent: sentFlag });
        },
        [fault]
      );

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const opts: { next?: string; inviteToken?: string } = {};
      if (next !== undefined && next !== null) {
        opts.next = next;
      }
      if (inviteToken !== undefined && inviteToken !== null) {
        opts.inviteToken = inviteToken;
      }

      try {
        const res = await ds.requestMagicLink(email, opts);
        expect(isSuccessFault(fault.kind)).toBe(true);
        expect(res).toEqual({ sent: sentFlag });
        expect(capturedBody).toEqual({
          email,
          ...(next ? { next } : {}),
          ...(inviteToken ? { invite_token: inviteToken } : {}),
        });
      } catch (err) {
        expect(isSuccessFault(fault.kind)).toBe(false);
        assertRejectedForFault(err, fault);
      }
    }, SETTINGS);
  });

  it('handles logout across all netem faults and both 200/204 responses', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(ALL_FAULTS));
      const okStatus = tc.draw(gs.sampledFrom([200, 204] as const));

      const handle = createHegelNetemFetch(
        async (input, init) => {
          expect(String(input)).toBe('/api/auth/logout');
          expect(init?.method).toBe('POST');
          return new Response(null, { status: okStatus });
        },
        [fault]
      );

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      try {
        await ds.logout();
        // logout does not parse JSON body on 200/204, so corrupt_json (HTTP 200) also succeeds.
        expect(isSuccessFault(fault.kind) || fault.kind === 'corrupt_json').toBe(true);
      } catch (err) {
        expect(isSuccessFault(fault.kind) || fault.kind === 'corrupt_json').toBe(false);
        assertRejectedForFault(err, fault);
      }
    }, SETTINGS);
  });

  it('handles getOnboardingState and updateOnboardingState under netem fault schedules', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 2, maxSize: 2, allowedKinds: ALL_FAULTS }));
      const visibility = tc.draw(gs.sampledFrom(['open', 'collapsed', 'dismissed'] as const));
      const defaultOnboarding = createDefaultOnboardingSessionResponse();

      const handle = createHegelNetemFetch(async (input, init) => {
        expect(String(input)).toBe('/api/auth/me/onboarding');
        if (init?.method === 'PUT') {
          return jsonResponse({
            ...defaultOnboarding,
            state: { ...defaultOnboarding.state, checklist_visibility: visibility },
          });
        }
        return jsonResponse(defaultOnboarding);
      }, schedule);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const firstFault = schedule[0];
      const secondFault = schedule[1];
      if (!firstFault || !secondFault) {
        throw new Error('Expected 2-step schedule');
      }

      try {
        const res = await ds.getOnboardingState();
        expect(isSuccessFault(firstFault.kind)).toBe(true);
        expect(res.is_first_login).toBe(defaultOnboarding.is_first_login);
      } catch (err) {
        expect(isSuccessFault(firstFault.kind)).toBe(false);
        assertRejectedForFault(err, firstFault);
      }

      try {
        const updated = await ds.updateOnboardingState({ checklist_visibility: visibility });
        expect(isSuccessFault(secondFault.kind)).toBe(true);
        expect(updated.state.checklist_visibility).toBe(visibility);
      } catch (err) {
        expect(isSuccessFault(secondFault.kind)).toBe(false);
        assertRejectedForFault(err, secondFault);
      }
    }, SETTINGS);
  });

  it('settles concurrent getSession and requestMagicLink calls cleanly under delay_reorder and duplicate_replay', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 2, maxSize: 6, allowedKinds: ALL_FAULTS }));
      const email = tc.draw(gs.emails());
      const sessionPayload = makeSessionPayload('editor');

      const handle = createHegelNetemFetch(async (input) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse(sessionPayload);
        }
        if (url === '/api/auth/magic-link/request') {
          return jsonResponse({ sent: true });
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      const ops = schedule.map((_, idx) => (idx % 2 === 0 ? ds.getSession() : ds.requestMagicLink(email)));
      const settled = await Promise.allSettled(ops);

      expect(settled.length).toBe(schedule.length);
      expect(handle.callCount()).toBe(schedule.length);
      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        const outcome = settled[i];
        if (!step || !outcome) {
          continue;
        }
        if (isSuccessFault(step.kind)) {
          expect(outcome.status).toBe('fulfilled');
        } else {
          expect(outcome.status).toBe('rejected');
          if (outcome.status === 'rejected') {
            assertRejectedForFault(outcome.reason, step);
          }
        }
      }
    }, SETTINGS);
  });
});

describe('HttpWikiDataSource invite creation, preview, personal share, and revocation under netem', () => {
  it('handles previewInvite across all netem faults and arbitrary URL-encoded tokens', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(ALL_FAULTS));
      const token = tc.draw(tokenGen);
      const status = tc.draw(gs.sampledFrom(['active', 'expired', 'revoked', 'not_found'] as const));
      const label = tc.draw(gs.optional(gs.text({ minSize: 1, maxSize: 24 })));

      const handle = createHegelNetemFetch(
        async (input) => {
          expect(String(input)).toBe(`/api/auth/invite/${encodeURIComponent(token)}/preview`);
          return jsonResponse({
            status,
            label: label ?? null,
            expires_at: status === 'active' ? '2027-01-01T00:00:00Z' : null,
          });
        },
        [fault]
      );

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      try {
        const preview = await ds.previewInvite(token);
        expect(isSuccessFault(fault.kind)).toBe(true);
        expect(preview.status).toBe(status);
        expect(preview.label).toBe(label ?? null);
      } catch (err) {
        expect(isSuccessFault(fault.kind)).toBe(false);
        assertRejectedForFault(err, fault);
      }
    }, SETTINGS);
  });

  it('handles getOrCreatePersonalShareInvite under all netem faults', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(ALL_FAULTS));
      const next = tc.draw(gs.optional(safePathGen));
      const label = tc.draw(gs.optional(gs.text({ minSize: 1, maxSize: 24 })));

      const handle = createHegelNetemFetch(
        async (input, init) => {
          expect(String(input)).toBe('/api/invites/personal');
          expect(init?.method).toBe('POST');
          return jsonResponse({
            share_url: 'https://wiki.test/api/auth/invite/tok_personal_1',
            invite: {
              token: 'tok_personal_1',
              label: label ?? 'Personal share',
              created_by: 'editor@kinloom.test',
              created_at: '2026-12-01T00:00:00Z',
              expires_at: null,
              revoked_at: null,
              uses: 0,
              last_used_at: null,
            },
          });
        },
        [fault]
      );

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const payload: { next?: string; label?: string } = {};
      if (next !== undefined && next !== null) {
        payload.next = next;
      }
      if (label !== undefined && label !== null) {
        payload.label = label;
      }

      try {
        const res = await ds.getOrCreatePersonalShareInvite(payload);
        expect(isSuccessFault(fault.kind)).toBe(true);
        expect(res.share_url).toContain('tok_personal_1');
        expect(res.invite.token).toBe('tok_personal_1');
      } catch (err) {
        expect(isSuccessFault(fault.kind)).toBe(false);
        assertRejectedForFault(err, fault);
      }
    }, SETTINGS);
  });

  it('handles admin invite lifecycle (list, create, revoke) under netem schedules', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 3, maxSize: 3, allowedKinds: ALL_FAULTS }));
      const label = tc.draw(gs.text({ minSize: 1, maxSize: 28 }));
      const expiresInDays = tc.draw(gs.integers({ minValue: 1, maxValue: 365 }));
      const token = tc.draw(tokenGen);

      const inviteRecord = {
        token,
        label,
        created_by: 'admin@kinloom.test',
        created_at: '2026-12-01T00:00:00Z',
        expires_at: '2027-01-01T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      };

      const handle = createHegelNetemFetch(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url === '/api/admin/invites' && method === 'GET') {
          return jsonResponse({ invites: [inviteRecord] });
        }
        if (url === '/api/admin/invites' && method === 'POST') {
          return jsonResponse({
            invite: inviteRecord,
            invite_url: `https://wiki.test/api/auth/invite/${encodeURIComponent(token)}`,
          });
        }
        if (url === `/api/admin/invites/${encodeURIComponent(token)}` && method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const [fList, fCreate, fRevoke] = schedule;
      if (!fList || !fCreate || !fRevoke) {
        throw new Error('Expected 3-step schedule');
      }

      try {
        const list = await ds.admin.listInvites();
        expect(isSuccessFault(fList.kind)).toBe(true);
        expect(list.length).toBe(1);
        expect(list[0]?.token).toBe(token);
      } catch (err) {
        expect(isSuccessFault(fList.kind)).toBe(false);
        assertRejectedForFault(err, fList);
      }

      try {
        const created = await ds.admin.createInvite({ label, expires_in_days: expiresInDays });
        expect(isSuccessFault(fCreate.kind)).toBe(true);
        expect(created.invite.token).toBe(token);
        expect(created.invite_url).toContain(encodeURIComponent(token));
      } catch (err) {
        expect(isSuccessFault(fCreate.kind)).toBe(false);
        assertRejectedForFault(err, fCreate);
      }

      try {
        await ds.admin.revokeInvite(token);
        // DELETE does not parse JSON body on 200/204, so corrupt_json (HTTP 200) also succeeds.
        expect(isSuccessFault(fRevoke.kind) || fRevoke.kind === 'corrupt_json').toBe(true);
      } catch (err) {
        expect(isSuccessFault(fRevoke.kind) || fRevoke.kind === 'corrupt_json').toBe(false);
        assertRejectedForFault(err, fRevoke);
      }
    }, SETTINGS);
  });

  it('builds well-formed encoded URLs for Google sign-in and invite guest preview', () => {
    hegel.test((tc) => {
      const nextPath = tc.draw(gs.optional(safePathGen));
      const selectAccount = tc.draw(gs.booleans());
      const inviteToken = tc.draw(tokenGen);

      const ds = new HttpWikiDataSource({ apiBaseUrl: 'https://archive.kinloom.test/' });

      const googleUrlStr = ds.getGoogleSignInUrl(nextPath ?? undefined, {
        selectAccount,
        inviteToken,
      });
      const googleUrl = new URL(googleUrlStr);
      expect(googleUrl.pathname).toBe('/api/auth/google/start');
      expect(googleUrl.searchParams.get('invite_token')).toBe(inviteToken);
      if (nextPath) {
        expect(googleUrl.searchParams.get('next')).toBe(nextPath);
      } else {
        expect(googleUrl.searchParams.has('next')).toBe(false);
      }
      if (selectAccount) {
        expect(googleUrl.searchParams.get('select_account')).toBe('1');
      } else {
        expect(googleUrl.searchParams.has('select_account')).toBe(false);
      }

      const previewUrlStr = ds.getInviteGuestPreviewUrl(inviteToken, nextPath ?? undefined);
      const previewUrl = new URL(previewUrlStr);
      expect(previewUrl.pathname).toBe(`/api/auth/invite/${encodeURIComponent(inviteToken)}`);
      if (nextPath && nextPath !== '/') {
        expect(previewUrl.searchParams.get('next')).toBe(nextPath);
      } else {
        expect(previewUrl.searchParams.has('next')).toBe(false);
      }
    }, SETTINGS);
  });
});

describe('@kinloom/core authGuards and resolveCapabilities properties', () => {
  it('enforces role/enrollment separation and invite expiration/revocation precedence', () => {
    hegel.test((tc) => {
      const isMember = tc.draw(gs.booleans());
      const hasValidInvite = tc.draw(gs.booleans());
      const role = tc.draw(gs.sampledFrom(['admin', 'editor', 'viewer', null, undefined] as const));

      // Non-members can NEVER complete admin or member-editor auth.
      if (!isMember) {
        expect(canCompleteAdminAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(false);
        expect(canCompleteMemberEditorAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(false);
        expect(canAutoEnrollViaInvite(isMember, hasValidInvite)).toBe(hasValidInvite);
      } else {
        expect(canAutoEnrollViaInvite(isMember, hasValidInvite)).toBe(false);
        expect(canCompleteAdminAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(
          role === 'admin'
        );
        expect(canCompleteMemberEditorAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(
          role === 'editor'
        );
      }
      // Viewers never pass admin or editor auth guards.
      if (role === 'viewer') {
        expect(canCompleteAdminAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(false);
        expect(canCompleteMemberEditorAuth(isMember, role as AuthMemberRole | null | undefined)).toBe(false);
      }

      // Invite status precedence: missing > revoked > expired > active.
      const nowEpochSec = tc.draw(gs.integers({ minValue: 1_700_000_000, maxValue: 1_900_000_000 }));
      const deltaSec = tc.draw(gs.integers({ minValue: -100_000, maxValue: 100_000 }));
      const hasRevoked = tc.draw(gs.booleans());
      const hasExpiry = tc.draw(gs.booleans());
      const nowIso = new Date(nowEpochSec * 1000).toISOString();
      const expiresAt = hasExpiry ? new Date((nowEpochSec + deltaSec) * 1000).toISOString() : null;
      const revokedAt = hasRevoked ? new Date((nowEpochSec - 10) * 1000).toISOString() : null;

      expect(evaluateInviteStatus(null, nowIso)).toBe('missing');
      const status = evaluateInviteStatus({ revoked_at: revokedAt, expires_at: expiresAt }, nowIso);
      expect(isInviteActive({ revoked_at: revokedAt, expires_at: expiresAt }, nowIso)).toBe(
        status === 'active'
      );
      if (hasRevoked) {
        expect(status).toBe('revoked');
      } else if (hasExpiry && deltaSec <= 0) {
        expect(status).toBe('expired');
      } else {
        expect(status).toBe('active');
      }
    }, SETTINGS);
  });

  it('derives capabilities strictly from authenticated principal and role without escalation', () => {
    hegel.test((tc) => {
      const authenticated = tc.draw(gs.booleans());
      const principalKind = tc.draw(gs.sampledFrom(['anonymous', 'invite_viewer', 'user'] as const));
      const role = tc.draw(gs.sampledFrom(['admin', 'editor', 'viewer', undefined] as const));
      const allowTalk = tc.draw(gs.booleans());
      const hasRevisionHistory = tc.draw(gs.booleans());

      const session: Pick<ArchiveSessionState, 'authenticated' | 'principal_kind' | 'role'> = {
        authenticated,
        principal_kind: principalKind,
        ...(role !== undefined ? { role } : {}),
      };

      const caps = resolveCapabilities(session, { allowTalk, hasRevisionHistory });

      if (principalKind === 'anonymous' || principalKind === 'invite_viewer') {
        expect(caps.canEdit).toBe(false);
        expect(caps.canUploadMedia).toBe(false);
        expect(caps.canManageSite).toBe(false);
        expect(caps.canCreateInvites).toBe(false);
      } else if (authenticated && principalKind === 'user' && role === 'viewer') {
        expect(caps.canEdit).toBe(false);
        expect(caps.canUploadMedia).toBe(false);
        expect(caps.canManageSite).toBe(false);
        expect(caps.canCreateInvites).toBe(true);
      } else if (authenticated && principalKind === 'user' && role === 'admin') {
        expect(caps.canEdit).toBe(true);
        expect(caps.canUploadMedia).toBe(true);
        expect(caps.canManageSite).toBe(true);
        expect(caps.canCreateInvites).toBe(true);
      } else if (authenticated && principalKind === 'user' && role === 'editor') {
        expect(caps.canEdit).toBe(true);
        expect(caps.canUploadMedia).toBe(true);
        expect(caps.canManageSite).toBe(false);
        expect(caps.canCreateInvites).toBe(true);
      } else {
        expect(caps.canEdit).toBe(false);
        expect(caps.canManageSite).toBe(false);
        expect(caps.canCreateInvites).toBe(false);
      }
    }, SETTINGS);
  });
});

describe('authSessionMachine under arbitrary Hegel event sequences and netem fault injection', () => {
  it('never gets stuck in a loading state and preserves state/context invariants across arbitrary event sequences', async () => {
    await hegel.testAsync(async (tc) => {
      const initialKind = tc.draw(gs.sampledFrom(['anonymous', 'invite_viewer', 'editor', 'admin'] as const));
      const schedule = tc.draw(netemScheduleGen({ minSize: 2, maxSize: 10, allowedKinds: ALL_FAULTS }));
      const eventSpecs = tc.draw(
        gs.arrays(
          gs.record({
            kind: gs.sampledFrom([
              'REQUEST_MAGIC_LINK',
              'RESEND_MAGIC_LINK',
              'CANCEL_MAGIC_LINK',
              'SET_URL_ERROR',
              'CLEAR_AUTH_ERROR',
              'REFRESH_SESSION',
              'SIGN_OUT',
              'SYNC_EXPLICIT_SESSION',
            ] as const),
            email: gs.emails(),
            nextPath: gs.optional(safePathGen),
            urlError: gs.optional(urlErrorGen),
            serverRole: gs.sampledFrom(['anonymous', 'invite_viewer', 'editor', 'admin'] as const),
          }),
          { minSize: 1, maxSize: 10 }
        )
      );

      let currentServerKind: 'anonymous' | 'invite_viewer' | 'editor' | 'admin' = initialKind;
      const handle = createHegelNetemFetch(async (input, init) => {
        const url = String(input);
        if (url === '/api/auth/me') {
          return jsonResponse(makeSessionPayload(currentServerKind));
        }
        if (url === '/api/auth/magic-link/request' && init?.method === 'POST') {
          return jsonResponse({ sent: true });
        }
        if (url === '/api/auth/logout' && init?.method === 'POST') {
          currentServerKind = 'anonymous';
          return new Response(null, { status: 204 });
        }
        return new Response('Not found', { status: 404 });
      }, schedule);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const actor = createActor(authSessionMachine, { input: { dataSource: ds } });
      actor.start();

      try {
        let settled = await waitFor(actor, (s) => isStableAuthState(s), { timeout: 2000 });
        assertAuthSnapshotInvariants(settled);

        for (const spec of eventSpecs) {
          currentServerKind = spec.serverRole;
          let event: AuthSessionEvent;
          switch (spec.kind) {
            case 'REQUEST_MAGIC_LINK':
              event = { type: 'REQUEST_MAGIC_LINK', email: spec.email, nextPath: spec.nextPath ?? undefined };
              break;
            case 'RESEND_MAGIC_LINK':
              event = { type: 'RESEND_MAGIC_LINK', email: spec.email, nextPath: spec.nextPath ?? undefined };
              break;
            case 'CANCEL_MAGIC_LINK':
              event = { type: 'CANCEL_MAGIC_LINK' };
              break;
            case 'SET_URL_ERROR':
              event = { type: 'SET_URL_ERROR', urlError: spec.urlError ?? null };
              break;
            case 'CLEAR_AUTH_ERROR':
              event = { type: 'CLEAR_AUTH_ERROR' };
              break;
            case 'REFRESH_SESSION':
              event = { type: 'REFRESH_SESSION' };
              break;
            case 'SIGN_OUT':
              event = { type: 'SIGN_OUT' };
              break;
            case 'SYNC_EXPLICIT_SESSION':
              event = {
                type: 'SYNC_EXPLICIT_SESSION',
                session: makeSessionPayload(spec.serverRole).session,
              };
              break;
          }

          actor.send(event);
          settled = await waitFor(actor, (s) => isStableAuthState(s), { timeout: 2000 });
          assertAuthSnapshotInvariants(settled);
        }
      } finally {
        actor.stop();
      }
    }, SETTINGS);
  });

  it('recovers cleanly from magic-link netem faults and resets errors on CLEAR_AUTH_ERROR', async () => {
    await hegel.testAsync(async (tc) => {
      const startInvited = tc.draw(gs.booleans());
      const fault = tc.draw(netemFaultGen(FAILURE_FAULTS));
      const email = tc.draw(gs.emails());
      const nextPath = tc.draw(gs.optional(safePathGen));

      const handle = createHegelNetemFetch(async () => jsonResponse({ sent: true }), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const initialSession: ArchiveSessionState = startInvited
        ? makeSessionPayload('invite_viewer').session
        : makeSessionPayload('anonymous').session;

      const actor = createActor(authSessionMachine, {
        input: {
          hasExplicitSession: true,
          initialSession,
          dataSource: ds,
        },
      });
      actor.start();

      try {
        const expectedReturnState = startInvited ? 'readOnlyInvite' : 'anonymous';
        expect(actor.getSnapshot().matches(expectedReturnState)).toBe(true);

        actor.send({ type: 'REQUEST_MAGIC_LINK', email, nextPath: nextPath ?? undefined });
        const recovered = await waitFor(actor, (s) => isStableAuthState(s), { timeout: 2000 });

        expect(recovered.matches(expectedReturnState)).toBe(true);
        expect(recovered.context.authError).not.toBeNull();
        expect((recovered.context.authError ?? '').length).toBeGreaterThan(0);
        expect(recovered.context.authErrorDetail).toBeDefined();
        expect(recovered.context.magicLinkResendCount).toBe(0);

        actor.send({ type: 'CLEAR_AUTH_ERROR' });
        const cleared = actor.getSnapshot();
        expect(cleared.context.authError).toBeNull();
        expect(cleared.context.authErrorDetail).toBeNull();
        expect(cleared.context.urlError).toBeNull();
      } finally {
        actor.stop();
      }
    }, SETTINGS);
  });

  it('performs clean sign-out reset on success and recovers via re-hydration on logout netem failure', async () => {
    await hegel.testAsync(async (tc) => {
      const role = tc.draw(gs.sampledFrom(['admin', 'editor'] as const));
      const logoutFault = tc.draw(netemFaultGen(ALL_FAULTS));
      const rehydrateFault = tc.draw(netemFaultGen(ALL_FAULTS));

      const handle = createHegelNetemFetch(
        async (input, init) => {
          const url = String(input);
          if (url === '/api/auth/logout' && init?.method === 'POST') {
            return new Response(null, { status: 204 });
          }
          if (url === '/api/auth/me') {
            return jsonResponse(makeSessionPayload(role));
          }
          return new Response('Not found', { status: 404 });
        },
        [logoutFault, rehydrateFault]
      );

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const actor = createActor(authSessionMachine, {
        input: {
          hasExplicitSession: true,
          initialSession: makeSessionPayload(role).session,
          dataSource: ds,
        },
      });
      actor.start();

      try {
        expect(actor.getSnapshot().matches({ authenticated: role })).toBe(true);

        actor.send({ type: 'SIGN_OUT' });
        const settled = await waitFor(actor, (s) => isStableAuthState(s), { timeout: 2000 });
        assertAuthSnapshotInvariants(settled);

        const logoutSucceeded = isSuccessFault(logoutFault.kind) || logoutFault.kind === 'corrupt_json';
        if (logoutSucceeded) {
          expect(settled.matches('anonymous')).toBe(true);
          expect(settled.context.email).toBeNull();
          expect(settled.context.displayName).toBeNull();
          expect(settled.context.role).toBeNull();
          expect(settled.context.pendingInviteToken).toBeNull();
          expect(settled.context.inviteLabel).toBeNull();
          expect(settled.context.authError).toBeNull();
          expect(settled.context.serverCapabilities).toBeNull();
          const derived = deriveSessionFromAuthSnapshot(settled);
          expect(derived.session.principal_kind).toBe('anonymous');
          expect(derived.capabilities.canEdit).toBe(false);
          expect(derived.capabilities.canManageSite).toBe(false);
        } else {
          // Logout failed -> machine re-hydrated via /api/auth/me and must not stay stuck in signingOut.
          if (isSuccessFault(rehydrateFault.kind)) {
            expect(settled.matches({ authenticated: role })).toBe(true);
          } else {
            expect(settled.matches('anonymous')).toBe(true);
          }
        }
      } finally {
        actor.stop();
      }
    }, SETTINGS);
  });

  it('tracks magicLinkResendCount monotonically and resets cleanly on CANCEL_MAGIC_LINK or SET_URL_ERROR', async () => {
    await hegel.testAsync(async (tc) => {
      const resendCount = tc.draw(gs.integers({ minValue: 1, maxValue: 4 }));
      const cancelViaUrlError = tc.draw(gs.booleans());
      const startInvited = tc.draw(gs.booleans());
      const email = tc.draw(gs.emails());
      const urlError = tc.draw(urlErrorGen);
      const schedule = tc.draw(
        netemScheduleGen({ minSize: resendCount + 1, maxSize: resendCount + 1, allowedKinds: SUCCESS_FAULTS })
      );

      const handle = createHegelNetemFetch(async () => jsonResponse({ sent: true }), schedule);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const actor = createActor(authSessionMachine, {
        input: {
          hasExplicitSession: true,
          initialSession: startInvited
            ? makeSessionPayload('invite_viewer').session
            : makeSessionPayload('anonymous').session,
          dataSource: ds,
        },
      });
      actor.start();

      try {
        actor.send({ type: 'REQUEST_MAGIC_LINK', email });
        let snap = await waitFor(actor, (s) => s.matches('awaitingMagicLinkClick'), { timeout: 2000 });
        expect(snap.context.magicLinkResendCount).toBe(0);

        for (let i = 1; i <= resendCount; i += 1) {
          actor.send({ type: 'RESEND_MAGIC_LINK', email });
          snap = await waitFor(actor, (s) => s.matches('awaitingMagicLinkClick'), { timeout: 2000 });
          expect(snap.context.magicLinkResendCount).toBe(i);
        }

        if (cancelViaUrlError) {
          actor.send({ type: 'SET_URL_ERROR', urlError });
        } else {
          actor.send({ type: 'CANCEL_MAGIC_LINK' });
        }
        const after = actor.getSnapshot();
        expect(after.matches(startInvited ? 'readOnlyInvite' : 'anonymous')).toBe(true);
        expect(after.context.magicLinkResendCount).toBe(0);
        if (cancelViaUrlError) {
          expect(after.context.urlError).toEqual(urlError);
        }
      } finally {
        actor.stop();
      }
    }, SETTINGS);
  });
});

describe('bugs uncovered by Hegel + netem (tracked with it.fails)', () => {
  // BUG FOUND BY HEGEL+NETEM:
  // File: packages/ui/src/machines/authSession/actors.ts:15-25 (`hydrateOutcomeFromSession`)
  // Root cause: `const role: AuthMemberRole = session.role === 'admin' ? 'admin' : 'editor';`
  // silently escalates an authenticated user whose server role is `'viewer'`
  // (`{ authenticated: true, principal_kind: 'user', role: 'viewer' }`, explicitly accepted by
  // `parseSessionResponse` in `responseParsers.ts:212` and handled as read-only by
  // `resolveCapabilities` in `packages/core/src/machines/authGuards.ts:91`) into
  // `role: 'editor'`, placing `authSessionMachine` into `authenticated.editor` (with `canWrite`
  // tag) and causing `deriveSessionFromAuthSnapshot(snap, {})` to grant `canEdit: true`!
  it('does not escalate an authenticated viewer user to editor with write capabilities', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(SUCCESS_FAULTS));
      const email = tc.draw(gs.emails());
      const viewerRole = 'viewer' as const;

      const handle = createHegelNetemFetch(async () => {
        return jsonResponse({
          session: {
            authenticated: true,
            principal_kind: 'user',
            email,
            displayName: 'Read-Only Viewer',
            role: viewerRole,
          },
          capabilities: {
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: false,
          },
        });
      }, [fault]);

      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });
      const actor = createActor(authSessionMachine, { input: { dataSource: ds } });
      actor.start();

      try {
        const settled = await waitFor(actor, (s) => isStableAuthState(s), { timeout: 2000 });
        expect(settled.hasTag('canWrite')).toBe(false);
        const derived = deriveSessionFromAuthSnapshot(settled, { allowTalk: true, hasRevisionHistory: true });
        expect(derived.session.role).toBe('viewer');
        expect(derived.capabilities.canEdit).toBe(false);
      } finally {
        actor.stop();
      }
    }, SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // File: packages/ui/src/adapters/httpWikiDataSource.ts:114-123 (`HttpWikiDataSource.requestJson`)
  // Root cause: `const raw: unknown = await res.json();` at line 114 executes OUTSIDE the
  // `try { return parse(raw); } catch (err) { throw new ApiClientError(res.status, 'INVALID_API_RESPONSE', ...); }`
  // block. Under netem `corrupt_json` (HTTP 200 with truncated JSON, empty body, HTML proxy page,
  // or invalid bytes), callers receive a raw `SyntaxError` instead of `ApiClientError` with
  // `code: 'INVALID_API_RESPONSE'`.
  it('wraps corrupt_json HTTP 200 payloads from auth/invite endpoints in ApiClientError(INVALID_API_RESPONSE)', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json'] as const));
      const endpoint = tc.draw(gs.sampledFrom(['getSession', 'requestMagicLink', 'previewInvite'] as const));

      const handle = createHegelNetemFetch(async () => jsonResponse({ ok: true }), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      let caught: unknown;
      try {
        if (endpoint === 'getSession') {
          await ds.getSession();
        } else if (endpoint === 'requestMagicLink') {
          await ds.requestMagicLink('user@kinloom.test');
        } else {
          await ds.previewInvite('tok_123');
        }
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      expect((caught as ApiClientError).code).toBe('INVALID_API_RESPONSE');
    }, SETTINGS);
  });
});

// Keep HTTP_ERROR_FAULTS referenced for explicit HTTP error coverage test.
describe('HttpWikiDataSource HTTP error envelope preservation', () => {
  it('preserves status codes and structured error codes across 401/409/429/500/502/503 faults', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(HTTP_ERROR_FAULTS));
      const handle = createHegelNetemFetch(async () => jsonResponse({ ok: true }), [fault]);
      const ds = new HttpWikiDataSource({ fetchImpl: handle.fetch });

      let caught: unknown;
      try {
        await ds.getSession();
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ApiClientError);
      const apiErr = caught as ApiClientError;
      expect(apiErr.status).toBe(expectedHttpStatus(fault.kind));
      expect(apiErr.code).toBe(`HTTP_${expectedHttpStatus(fault.kind)}`);
    }, SETTINGS);
  });
});
