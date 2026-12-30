/** @vitest-environment jsdom */
import type {
  AdminDataSource,
  AdminSiteUpdatesResponse,
  ArchiveBundle,
  ArchiveDataSource,
  InviteRecord,
  KinloomSiteConfig,
  PublicAgentTokenRecord,
  SiteUpdateMutationResponse,
  UserRecord,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { KinloomPluginProvider } from '../plugins/PluginContext.js';
import { AdminPage } from './AdminPage.js';
import { AdminSettingsShell } from './admin/AdminSettingsShell.js';
import {
  buildInviteUrl,
  formatTabularIsoDate,
  formatTokenScopeLabel,
  middleTruncateIdentifier,
} from './admin/adminHelpers.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Admin Archive',
    familyName: 'Vance Family',
    gedcomSourceName: 'ADMIN_SEAM_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const cleanups: Array<() => void> = [];

function setNativeValue(el: HTMLInputElement | HTMLSelectElement, val: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('AdminPage AdminDataSource capability seam & full Access/Updates lifecycle', () => {
  it('operates via a plain ArchiveDataSource.admin without HttpWikiDataSource inheritance and covers pure adminHelpers', async () => {
    expect(formatTokenScopeLabel('read_backup')).toBe('Read-only backup');
    expect(formatTokenScopeLabel('write_batch')).toBe('Read & batch write');
    expect(formatTabularIsoDate('2026-06-01')).toBe('2026-06-01');
    expect(formatTabularIsoDate('not-a-date')).toBe('not-a-date');
    expect(formatTabularIsoDate('2026-06-01T08:05:00Z', true)).toBe('2026-06-01 · 08:05\u00A0UTC');
    expect(middleTruncateIdentifier('short_tok')).toBe('short_tok');
    expect(middleTruncateIdentifier('very_long_opaque_identifier_123456')).toBe('very_long_op\u2026123456');
    expect(buildInviteUrl('tok_1')).toContain('/invite/tok_1');
    expect(buildInviteUrl('tok_1', '/archive/')).toBe(`${window.location.origin}/archive/invite/tok_1`);
    expect(buildInviteUrl('tok/a+b c', '/archive')).toBe(
      `${window.location.origin}/archive/invite/tok%2Fa%2Bb%20c`
    );
    vi.stubGlobal('window', undefined);
    expect(buildInviteUrl('tok_ssr')).toBe('/invite/tok_ssr');
    expect(buildInviteUrl('tok_ssr', '/')).toBe('/invite/tok_ssr');
    expect(buildInviteUrl('tok_ssr', '/archive/')).toBe('/archive/invite/tok_ssr');
    expect(buildInviteUrl('tok/a+b', '/archive/')).toBe('/archive/invite/tok%2Fa%2Bb');
    vi.unstubAllGlobals();

    const users: UserRecord[] = [
      {
        email: 'admin@example.com',
        display_name: 'Site Admin',
        role: 'admin',
        added_by: 'system',
        added_at: '2026-01-01T00:00:00Z',
        last_login_at: '2026-06-01T00:00:00Z',
      },
      {
        email: 'co-admin@example.com',
        display_name: 'Co Admin',
        role: 'admin',
        added_by: 'admin@example.com',
        added_at: '2026-01-02T00:00:00Z',
        last_login_at: null,
      },
      {
        email: 'editor@example.com',
        display_name: 'Archive Editor',
        role: 'editor',
        added_by: 'admin@example.com',
        added_at: '2026-02-01T00:00:00Z',
        last_login_at: '2026-06-02T00:00:00Z',
      },
    ];
    let failRoleUpdate = false;
    const roleUpdates: Array<{ email: string; role: string }> = [];

    const customAdmin: AdminDataSource = {
      listUsers: async () => [...users],
      updateUserRole: async (email, input) => {
        if (failRoleUpdate) throw 'Role update failed';
        roleUpdates.push({ email, role: input.role });
        const idx = users.findIndex((u) => u.email === email);
        const existing = users[idx];
        if (!existing) throw new Error('User not found');
        const updated = { ...existing, role: input.role };
        users[idx] = updated;
        return updated;
      },
      listInvites: async () => [],
      createInvite: async () => {
        throw new Error('unused');
      },
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async () => {
        throw new Error('unused');
      },
      revokeAgentToken: async () => {},
    };

    const plainDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: testBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      admin: customAdmin,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            dataSource={plainDataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(container.textContent).toContain('Archive Editor');
    expect(container.textContent).toContain('Site Admin');

    const promoteBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Promote to Admin')
    );
    act(() => {
      promoteBtn?.click();
    });
    expect(container.textContent).toContain('Promote Archive Editor to Administrator?');
    const confirmPromoteBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Promote to Administrator'
    );
    await act(async () => {
      confirmPromoteBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(roleUpdates).toEqual([{ email: 'editor@example.com', role: 'admin' }]);

    // Demote enabled Co Admin -> Cancel -> Demote -> Confirm Demote (error path)
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => !b.disabled && b.textContent?.includes('Demote to Editor'))
        ?.click();
    });
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent === 'Cancel')
        ?.click();
    });
    failRoleUpdate = true;
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => !b.disabled && b.textContent?.includes('Demote to Editor'))
        ?.click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent === 'Confirm Demote')
        ?.click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Role update failed');
  });

  it('exercises Invite & Agent Token creation, copy/share/dismiss feedback, cancel/confirm revocations, and API errors', async () => {
    vi.useFakeTimers();
    let shouldFailClip = false;
    const writeText = vi.fn(async () => {
      if (shouldFailClip) throw new Error('clipboard denied');
    });
    const shareSpy = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareSpy });

    const invites: InviteRecord[] = [
      {
        token: 'inv_no_expiry_long_token_123456',
        label: 'Permanent Family Link',
        created_by: 'admin@example.com',
        expires_at: null,
        revoked_at: null,
        uses: 4,
        last_used_at: null,
        created_at: '2026-06-01T00:00:00Z',
      },
    ];
    const tokens: PublicAgentTokenRecord[] = [
      {
        token_id: 'tok_write_existing_123456',
        label: 'Existing Research CLI',
        scope: 'write_batch',
        created_by: 'admin@example.com',
        revoked_at: null,
        created_at: '2026-06-01T00:00:00Z',
      },
    ];
    let failMutations = false;

    const adminClient: AdminDataSource = {
      listUsers: async () => [
        {
          email: 'admin@example.com',
          display_name: 'Site Admin',
          role: 'admin',
          added_by: 'system',
          added_at: '2026-01-01T00:00:00Z',
          last_login_at: '2026-06-01T00:00:00Z',
        },
      ],
      updateUserRole: async () => {
        throw new Error('unused');
      },
      listInvites: async () => [...invites],
      createInvite: async (input) => {
        if (failMutations) throw new Error('Invite creation failed');
        const rec: InviteRecord = {
          token: 'inv_created_9876543210abcdef',
          label: input.label,
          created_by: 'admin@example.com',
          expires_at: '2026-12-31T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
          created_at: '2026-06-03T00:00:00Z',
        };
        invites.unshift(rec);
        return {
          invite: rec,
          invite_url: 'https://archive.example.test/invite/inv_created_9876543210abcdef',
        };
      },
      revokeInvite: async (tok) => {
        if (failMutations) throw 'Invite revoke failed';
        const item = invites.find((i) => i.token === tok);
        if (item) {
          (item as { revoked_at: string | null }).revoked_at = '2026-06-04T00:00:00Z';
        }
      },
      listAgentTokens: async () => [...tokens],
      createAgentToken: async (input) => {
        if (failMutations) throw 'Token creation failed';
        const rec: PublicAgentTokenRecord = {
          token_id: 'tok_backup_9876543210abcdef',
          label: input.label,
          scope: input.scope,
          created_by: 'admin@example.com',
          revoked_at: null,
          created_at: '2026-06-03T00:00:00Z',
        };
        tokens.push(rec);
        return {
          token_id: rec.token_id,
          label: rec.label,
          scope: rec.scope,
          plaintext_secret: 'kl_secret_backup_once_value',
        };
      },
      revokeAgentToken: async (id) => {
        if (failMutations) throw new Error('Token revoke failed');
        const item = tokens.find((t) => t.token_id === id);
        if (item) {
          (item as { revoked_at: string | null }).revoked_at = '2026-06-04T00:00:00Z';
        }
      },
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminPage adminClient={adminClient} />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('1 enrolled member');
    expect(container.textContent).toContain('1 active invite');
    expect(container.textContent).toContain('1 active access token');
    expect(container.textContent).toContain('Read & batch write');
    expect(container.textContent).toContain('No expiry');

    const shareBtn = [...container.querySelectorAll<HTMLButtonElement>('#invites button')].find(
      (b) => b.textContent === 'Share'
    );
    await act(async () => {
      shareBtn?.click();
      await Promise.resolve();
    });
    expect(shareSpy).toHaveBeenCalledTimes(1);

    const copyRowBtn = [...container.querySelectorAll<HTMLButtonElement>('#invites button')].find(
      (b) => b.textContent?.trim() === 'Copy Link'
    );
    await act(async () => {
      copyRowBtn?.click();
      await Promise.resolve();
    });
    expect(copyRowBtn?.textContent?.trim()).toBe('Copied');
    await act(async () => {
      copyRowBtn?.click();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(copyRowBtn?.textContent?.trim()).toBe('Copy Link');

    const inviteInput = container.querySelector<HTMLInputElement>('#invites input[type="text"]')!;
    const daysInput = container.querySelector<HTMLInputElement>('#invites input[inputmode="numeric"]')!;
    act(() => {
      setNativeValue(inviteInput, 'Reunion Link');
      setNativeValue(daysInput, '14');
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('#invites form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const copyCreatedBtn = [...container.querySelectorAll<HTMLButtonElement>('#invites button')].find(
      (b) => b.textContent?.trim() === 'Copy Invite Link'
    )!;
    await act(async () => {
      copyCreatedBtn.click();
      await Promise.resolve();
    });
    expect(copyCreatedBtn.textContent?.trim()).toBe('Copied');

    shouldFailClip = true;
    await act(async () => {
      copyCreatedBtn.click();
      await Promise.resolve();
    });
    shouldFailClip = false;

    const dismissInviteBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('#invites output button'),
    ].find((b) => b.textContent === 'Dismiss')!;
    act(() => {
      dismissInviteBtn.click();
    });
    expect(container.querySelector('#invites output')).toBeNull();

    const firstRevokeInvite = [...container.querySelectorAll<HTMLButtonElement>('#invites button')].find(
      (b) => b.textContent === 'Revoke'
    )!;
    act(() => {
      firstRevokeInvite.click();
    });
    expect(container.textContent).toContain(
      'Immediately blocks new uses and active guest sessions for this link.'
    );
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#invites button')]
        .find((b) => b.textContent === 'Cancel')!
        .click();
    });
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#invites button')]
        .find((b) => b.textContent === 'Revoke')!
        .click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#invites button')]
        .find((b) => b.textContent === 'Confirm Revoke')!
        .click();
      await Promise.resolve();
    });
    expect(container.querySelector('#invites')?.textContent).toContain('Revoked');

    const tokenInput = container.querySelector<HTMLInputElement>('#agent-tokens input[type="text"]')!;
    const scopeSelect = container.querySelector<HTMLSelectElement>('#agent-tokens select')!;
    act(() => {
      setNativeValue(tokenInput, 'Nightly Backup Key');
      setNativeValue(scopeSelect, 'read_backup');
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('#agent-tokens form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Read-only backup');

    const copySecretBtn = [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')].find(
      (b) => b.textContent?.trim() === 'Copy Secret'
    )!;
    await act(async () => {
      copySecretBtn.click();
      await Promise.resolve();
    });
    expect(copySecretBtn.textContent?.trim()).toBe('Copied');
    await act(async () => {
      copySecretBtn.click();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(2300);
    });
    expect(copySecretBtn.textContent?.trim()).toBe('Copy Secret');

    shouldFailClip = true;
    await act(async () => {
      copySecretBtn.click();
      await Promise.resolve();
    });
    expect(copySecretBtn.textContent?.trim()).toBe('Copy Secret');

    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens [role="alert"] button')]
        .find((b) => b.textContent === 'Dismiss')!
        .click();
    });

    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Revoke')!
        .click();
    });
    expect(container.textContent).toContain('Permanently invalidates this token');
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Cancel')!
        .click();
    });
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Revoke')!
        .click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Confirm Revoke')!
        .click();
      await Promise.resolve();
    });
    expect(container.querySelector('#agent-tokens')?.textContent).toContain('Revoked');

    failMutations = true;
    act(() => {
      setNativeValue(inviteInput, 'Failing Invite');
      setNativeValue(daysInput, '0');
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('#invites form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Invite creation failed');

    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#invites button')]
        .find((b) => b.textContent === 'Revoke')
        ?.click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#invites button')]
        .find((b) => b.textContent === 'Confirm Revoke')
        ?.click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Invite revoke failed');

    act(() => {
      setNativeValue(tokenInput, 'Failing Token');
    });
    await act(async () => {
      container
        .querySelector<HTMLFormElement>('#agent-tokens form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Token creation failed');

    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Revoke')
        ?.click();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#agent-tokens button')]
        .find((b) => b.textContent === 'Confirm Revoke')
        ?.click();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('Token revoke failed');
  });

  it('covers non-admin editor/anon gates, URL filter param variants, SiteUpdates wiring & errors, and untabbed AdminSettingsShell', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            session={{ authenticated: false, principal_kind: 'anonymous' }}
            capabilities={{ canEdit: false, canManageSite: false, canUploadMedia: false }}
          >
            <AdminPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    const signInBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Sign in'
    );
    expect(signInBtn).toBeDefined();
    act(() => {
      signInBtn?.click();
    });
    const signInDeadline = Date.now() + 2000;
    while (!document.querySelector('dialog[open]') && Date.now() < signInDeadline) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
    }
    expect(document.querySelector('dialog[open]')).not.toBeNull();
    const closeBtn = [...document.querySelectorAll<HTMLButtonElement>('dialog[open] button')].find(
      (b) => /close|cancel/i.test(b.textContent ?? '') || b.getAttribute('aria-label')?.includes('Close')
    );
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn?.click();
    });
    expect(document.querySelector('dialog[open]')).toBeNull();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              email: 'ed@example.com',
              displayName: 'Editor',
            }}
            capabilities={{ canEdit: true, canManageSite: false, canUploadMedia: false }}
          >
            <AdminPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    expect(
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'Sign in')
    ).toBeUndefined();

    const updatesPayload: AdminSiteUpdatesResponse = {
      current_version: '0.99.1',
      deployment_mode: 'live_server',
      supports_live_apply: true,
      github_writeback_required: false,
      release_feed_origin: 'https://api.github.com',
      last_checked_at: '2026-11-29T12:00:00Z',
      available_release: {
        version: '0.99.2',
        tag: 'v0.99.2',
        published_at: '2026-11-29T11:00:00Z',
        bump_kind: 'patch',
        summary: 'Patch update',
        highlights: [],
        sha256: 'a1ba67a130459e662b49538193e8c2e2cdf4f19ec11af902db8fd658a4b1eed0',
        provenance_url: null,
        release_url: 'https://github.com/Tiberriver256/kinloom/releases/tag/v0.99.2',
        requires_migrations: [],
        breaking_notes: null,
      },
      policy: {
        mode: 'patch_only',
        channel: 'stable',
        auto_backup_before_update: true,
        auto_rollback_on_health_failure: true,
        maintenance_window_utc: null,
        updated_at: null,
        updated_by: null,
      },
      preflight_checks: [],
      checkpoints: [
        {
          checkpoint_id: 'chk_1',
          created_at: '2026-11-28T10:00:00Z',
          created_by: 'admin@example.com',
          from_version: '0.99.0',
          target_version: '0.99.1',
          head_revision_id: 1,
          entity_count: 2,
          schema_migration_level: '0010.sql',
          backup_ref: 'r2://b',
          d1_bookmark: null,
          note: null,
        },
      ],
      recent_runs: [],
      pending_migrations: [],
    };
    const mutRes: SiteUpdateMutationResponse = {
      run: {
        run_id: 'r1',
        kind: 'apply',
        status: 'succeeded',
        from_version: '0.99.1',
        to_version: '0.99.2',
        triggered_by: 'admin@example.com',
        trigger_source: 'admin_panel',
        started_at: '2026-11-29T12:00:00Z',
        completed_at: '2026-11-29T12:00:01Z',
        checkpoint_id: 'chk_1',
        error_message: null,
        steps: [],
      },
      status: updatesPayload,
    };

    let failLoads = true;
    const rollbackCalls: Array<{ checkpoint_id: string; restore_data_snapshot: boolean }> = [];
    const fullClient: AdminDataSource = {
      listUsers: async () => {
        if (failLoads) throw 'users string err';
        return [];
      },
      updateUserRole: async () => {
        throw new Error('unused');
      },
      listInvites: async () => [],
      createInvite: async () => {
        throw new Error('unused');
      },
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async () => {
        throw new Error('unused');
      },
      revokeAgentToken: async () => {},
      getSystemDiagnostics: async () => {
        throw 'diag string err';
      },
      getChangelogs: async () => {
        throw 'changelogs string err';
      },
      getAdminDocs: async () => {
        throw 'docs string err';
      },
      getPluginSettings: async () => {
        throw 'plugins string err';
      },
      updatePluginSettings: async () => {
        throw new Error('unused');
      },
      getSiteUpdates: async () => {
        if (failLoads) throw 'updates string err';
        return updatesPayload;
      },
      checkSiteUpdates: async () => updatesPayload,
      updateSiteUpdatePolicy: async () => updatesPayload,
      applySiteUpdate: async () => mutRes,
      rollbackSiteUpdate: async (input) => {
        rollbackCalls.push(input);
        return mutRes;
      },
    };

    for (const entry of [
      '/admin?tab=system&docsKind=plugin&clKind=plugin&clCat=changed',
      '/admin?tab=system&clCat=fixed',
      '/admin?tab=system&clCat=security',
      '/admin?tab=system&clCat=breaking',
    ]) {
      await act(async () => {
        root.render(
          <MemoryRouter key={entry} initialEntries={[entry]}>
            <ArchiveProvider
              siteConfig={siteConfig}
              initialBundle={testBundle}
              session={{
                authenticated: true,
                principal_kind: 'user',
                email: 'admin@example.com',
                displayName: 'Site Admin',
                role: 'admin',
              }}
              capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
            >
              <KinloomPluginProvider plugins={[]}>
                <AdminPage adminClient={fullClient} />
              </KinloomPluginProvider>
            </ArchiveProvider>
          </MemoryRouter>
        );
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(container.textContent).toContain('diag string err');
    expect(container.textContent).toContain('changelogs string err');
    expect(container.textContent).toContain('docs string err');
    expect(container.textContent).not.toContain('users string err');

    for (const [tabId, expectedErr] of [
      ['#admin-tab-access', 'users string err'],
      ['#admin-tab-plugins', 'plugins string err'],
      ['#admin-tab-updates', 'updates string err'],
    ] as const) {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(tabId)?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.textContent).toContain(expectedErr);
    }

    failLoads = false;
    await act(async () => {
      root.render(
        <MemoryRouter key="updates-ok" initialEntries={['/admin?tab=updates']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <KinloomPluginProvider plugins={[]}>
              <AdminPage adminClient={fullClient} />
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('#admin-tab-updates')?.textContent).toContain('v0.99.2');
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Check for Updates')
        ?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Save Update Policy')
        ?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button')]
        .find((b) => b.textContent === 'Update to v0.99.2')
        ?.click();
      await Promise.resolve();
    });
    const startRestoreBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button'),
    ].find((b) => b.textContent === 'Restore v0.99.0');
    expect(startRestoreBtn).toBeDefined();
    act(() => {
      startRestoreBtn!.click();
    });
    expect(container.textContent).toContain('Restore Kinloom to v0.99.0?');
    const confirmRestoreBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('#admin-panel-updates button'),
    ].find((b) => b.textContent === 'Restore v0.99.0');
    expect(confirmRestoreBtn).toBeDefined();
    await act(async () => {
      confirmRestoreBtn!.click();
      await Promise.resolve();
    });
    expect(rollbackCalls).toEqual([{ checkpoint_id: 'chk_1', restore_data_snapshot: false }]);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle}>
            <KinloomPluginProvider plugins={[]}>
              <AdminSettingsShell
                diagnostics={null}
                diagnosticsLoading={false}
                diagnosticsError={null}
                diagnosticsSupported={false}
                onRefreshDiagnostics={async () => {}}
                docsSupported={true}
                changelogsSupported={true}
              />
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    await act(async () => {
      for (const btn of container.querySelectorAll<HTMLButtonElement>('button')) {
        if (btn.textContent === 'Refresh') {
          btn.click();
        }
      }
      await Promise.resolve();
    });
    expect(container.querySelector('[role="tabpanel"]')).toBeNull();
  });

  it('displays and copies the /invite/:token landing URL in the banner even when createInvite returns /api/auth/invite/:token', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText },
    });
    cleanups.push(() => {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    });

    const createdToken = 'inv_landing_9876543210abcdef';
    const invites: InviteRecord[] = [];
    const adminClient: AdminDataSource = {
      listUsers: async () => [
        {
          email: 'admin@example.com',
          display_name: 'Site Admin',
          role: 'admin',
          added_by: 'system',
          added_at: '2026-01-01T00:00:00Z',
          last_login_at: '2026-06-01T00:00:00Z',
        },
      ],
      updateUserRole: async () => {
        throw new Error('unused');
      },
      listInvites: async () => [...invites],
      createInvite: async (input) => {
        const rec: InviteRecord = {
          token: createdToken,
          label: input.label,
          created_by: 'admin@example.com',
          expires_at: '2099-12-31T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
          created_at: '2026-06-03T00:00:00Z',
        };
        invites.unshift(rec);
        return {
          invite: rec,
          invite_url: `https://archive.example.test/api/auth/invite/${createdToken}`,
        };
      },
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async () => {
        throw new Error('unused');
      },
      revokeAgentToken: async () => {},
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminPage adminClient={adminClient} />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const inviteInput = container.querySelector<HTMLInputElement>('#invites input[type="text"]');
    const inviteForm = container.querySelector<HTMLFormElement>('#invites form');
    expect(inviteInput).not.toBeNull();
    expect(inviteForm).not.toBeNull();
    act(() => {
      if (inviteInput) {
        setNativeValue(inviteInput, 'Landing Gate Link');
      }
    });
    await act(async () => {
      inviteForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const expectedUrl = buildInviteUrl(createdToken);
    const bannerCode = container.querySelector<HTMLElement>('#invites output code');
    expect(bannerCode).not.toBeNull();
    expect(bannerCode?.getAttribute('title')).toBe(expectedUrl);
    expect(bannerCode?.getAttribute('title')).not.toContain('/api/auth/invite/');
    expect(bannerCode?.textContent).toContain('/invite/');

    const copyCreatedBtn = [...container.querySelectorAll<HTMLButtonElement>('#invites output button')].find(
      (b) => b.textContent?.trim() === 'Copy Invite Link'
    );
    expect(copyCreatedBtn).toBeDefined();
    await act(async () => {
      copyCreatedBtn?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(expectedUrl);
  });

  it('excludes expired non-revoked invites from AdminBanner active count and preserves subpath baseUrl in invite URLs', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      writable: true,
      value: { writeText },
    });

    const expiredInvite: InviteRecord = {
      token: 'inv_expired_banner_test',
      label: 'Past Reunion Link',
      created_by: 'admin@example.com',
      expires_at: '2020-01-01T00:00:00Z',
      revoked_at: null,
      uses: 3,
      last_used_at: null,
      created_at: '2019-12-01T00:00:00Z',
    };
    const invites: InviteRecord[] = [expiredInvite];
    const createdToken = 'inv_subpath_token_123456';

    const adminClient: AdminDataSource = {
      listUsers: async () => [
        {
          email: 'admin@example.com',
          display_name: 'Site Admin',
          role: 'admin',
          added_by: 'system',
          added_at: '2026-01-01T00:00:00Z',
          last_login_at: '2026-06-01T00:00:00Z',
        },
      ],
      updateUserRole: async () => {
        throw new Error('unused');
      },
      listInvites: async () => [...invites],
      createInvite: async (input) => {
        const rec: InviteRecord = {
          token: createdToken,
          label: input.label,
          created_by: 'admin@example.com',
          expires_at: '2099-12-31T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
          created_at: '2026-06-03T00:00:00Z',
        };
        invites.unshift(rec);
        return {
          invite: rec,
          invite_url: `https://archive.example.test/api/auth/invite/${createdToken}`,
        };
      },
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async () => {
        throw new Error('unused');
      },
      revokeAgentToken: async () => {},
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            baseUrl="/archive/"
            initialBundle={testBundle}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@example.com',
              displayName: 'Site Admin',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminPage adminClient={adminClient} />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Expired non-revoked invite must not be counted as active in AdminBanner
    expect(container.textContent).toContain('0 active invites');
    expect(container.textContent).not.toContain('1 active invite');
    expect(container.querySelector('#invites tbody')?.textContent).toContain('Expired');

    // Creating a new active invite under baseUrl="/archive/" updates banner count and preserves subpath
    const inviteInput = container.querySelector<HTMLInputElement>('#invites input[type="text"]');
    const inviteForm = container.querySelector<HTMLFormElement>('#invites form');
    act(() => {
      if (inviteInput) {
        setNativeValue(inviteInput, 'Subpath Family Link');
      }
    });
    await act(async () => {
      inviteForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('1 active invite');
    const expectedSubpathUrl = buildInviteUrl(createdToken, '/archive/');
    expect(expectedSubpathUrl).toContain('/archive/invite/inv_subpath_token_123456');

    const bannerCode = container.querySelector<HTMLElement>('#invites output code');
    expect(bannerCode?.getAttribute('title')).toBe(expectedSubpathUrl);

    const copyRowBtn = [...container.querySelectorAll<HTMLButtonElement>('#invites tbody button')].find(
      (b) => b.textContent?.trim() === 'Copy Link'
    );
    expect(copyRowBtn).toBeDefined();
    await act(async () => {
      copyRowBtn?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(expectedSubpathUrl);
  });
});
