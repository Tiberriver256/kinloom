/** @vitest-environment jsdom */
import type {
  AdminDataSource,
  ArchiveBundle,
  ArchiveDataSource,
  InviteRecord,
  KinloomSiteConfig,
  UserRecord,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { AdminPage } from '../AdminPage.js';
import { InvitesSection } from './InvitesSection.js';
import { MembersSection } from './MembersSection.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'ADMIN_EMAIL_TEST',
  },
});

const { bundle: privateBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

function mount(element: React.ReactNode): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => {
    root.render(element);
  });
  return container;
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Admin onboarding welcome & invite emails', () => {
  it('MembersSection renders Send welcome email checkbox only when email is configured and toggles it', () => {
    const onSendWelcomeEmailChange = vi.fn();
    const container = mount(
      <MembersSection
        users={[]}
        adminCount={1}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={null}
        onSetPendingConfirm={vi.fn()}
        onToggleRole={vi.fn(async () => {})}
        canCreateUser={true}
        emailConfigured={true}
        newMemberEmail="clara@alder.example.com"
        newMemberName="Clara Alder"
        newMemberRole="viewer"
        sendWelcomeEmail={true}
        onNewMemberEmailChange={vi.fn()}
        onNewMemberNameChange={vi.fn()}
        onNewMemberRoleChange={vi.fn()}
        onSendWelcomeEmailChange={onSendWelcomeEmailChange}
        onCreateUser={vi.fn(async () => {})}
      />
    );

    const checkbox = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.checked).toBe(true);
    expect(container.textContent).toContain('Send welcome email');

    act(() => {
      checkbox?.click();
    });
    expect(onSendWelcomeEmailChange).toHaveBeenCalledWith(false);

    const unconfiguredContainer = mount(
      <MembersSection
        users={[]}
        adminCount={1}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={null}
        onSetPendingConfirm={vi.fn()}
        onToggleRole={vi.fn(async () => {})}
        canCreateUser={true}
        emailConfigured={false}
        newMemberEmail=""
        newMemberName=""
        newMemberRole="viewer"
        sendWelcomeEmail={true}
        onNewMemberEmailChange={vi.fn()}
        onNewMemberNameChange={vi.fn()}
        onNewMemberRoleChange={vi.fn()}
        onSendWelcomeEmailChange={vi.fn()}
        onCreateUser={vi.fn(async () => {})}
      />
    );
    expect(unconfiguredContainer.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('InvitesSection shows optional recipient email and per-row Send Email only when configured', async () => {
    const onSendInviteEmail = vi.fn().mockResolvedValue(true);
    const activeInvite: InviteRecord = {
      token: 'inv_active_1',
      label: 'Aunt Ruth',
      created_by: 'admin@alder.example.com',
      created_at: '2026-06-01T00:00:00Z',
      expires_at: '2099-06-01T00:00:00Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    };
    const revokedInvite: InviteRecord = {
      ...activeInvite,
      token: 'inv_revoked_2',
      label: 'Old Pass',
      revoked_at: '2026-06-02T00:00:00Z',
    };

    const container = mount(
      <InvitesSection
        invites={[activeInvite, revokedInvite]}
        inviteLabel="Cousin Thomas"
        inviteDays="30"
        inviteRecipientEmail=""
        createdInviteUrl={null}
        emailConfigured={true}
        busyKey={null}
        copiedKey={null}
        pendingConfirm={null}
        onInviteLabelChange={vi.fn()}
        onInviteDaysChange={vi.fn()}
        onInviteRecipientEmailChange={vi.fn()}
        onCreateInvite={vi.fn(async () => {})}
        onSendInviteEmail={onSendInviteEmail}
        onDismissCreatedInvite={vi.fn()}
        onCopyText={vi.fn()}
        onSetPendingConfirm={vi.fn()}
        onRevokeInvite={vi.fn(async () => {})}
      />
    );

    expect(container.textContent).toContain('Recipient email (optional)');

    // Active row has Email Link…, revoked row does not
    const sendButtons = [...container.querySelectorAll('button')].filter(
      (b) => b.textContent?.trim() === 'Email Link…'
    );
    expect(sendButtons.length).toBe(1);

    act(() => {
      sendButtons[0]?.click();
    });

    const rowForm = container.querySelector<HTMLFormElement>('td form');
    expect(rowForm).not.toBeNull();
    const rowEmailInput = rowForm?.querySelector<HTMLInputElement>('input[type="email"]');
    const rowNoteInput = rowForm?.querySelector<HTMLInputElement>('input[type="text"]');
    act(() => {
      if (rowEmailInput) setInputValue(rowEmailInput, 'ruth@alder.example.com');
      if (rowNoteInput) setInputValue(rowNoteInput, 'Hope you enjoy these photos.');
    });
    await act(async () => {
      rowForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(onSendInviteEmail).toHaveBeenCalledWith(
      'inv_active_1',
      'ruth@alder.example.com',
      'Hope you enjoy these photos.'
    );

    // Unconfigured hides recipient email input and Send Email action
    const unconfiguredContainer = mount(
      <InvitesSection
        invites={[activeInvite]}
        inviteLabel=""
        inviteDays="30"
        createdInviteUrl={null}
        emailConfigured={false}
        busyKey={null}
        copiedKey={null}
        pendingConfirm={null}
        onInviteLabelChange={vi.fn()}
        onInviteDaysChange={vi.fn()}
        onCreateInvite={vi.fn(async () => {})}
        onDismissCreatedInvite={vi.fn()}
        onCopyText={vi.fn()}
        onSetPendingConfirm={vi.fn()}
        onRevokeInvite={vi.fn(async () => {})}
      />
    );
    expect(unconfiguredContainer.textContent).not.toContain('Recipient email (optional)');
    const unconfiguredSendButtons = [...unconfiguredContainer.querySelectorAll('button')].filter(
      (b) => b.textContent?.trim() === 'Email Link…'
    );
    expect(unconfiguredSendButtons.length).toBe(0);
  });

  it('MembersSection requires inline confirmation before promoting a user to Administrator via button or role select', async () => {
    const onSetPendingConfirm = vi.fn();
    const onUpdateRole = vi.fn(async () => {});
    const onToggleRole = vi.fn(async () => {});
    const editorUser: UserRecord = {
      email: 'editor@alder.example.com',
      display_name: 'Elena Alder',
      role: 'editor',
      added_at: '2026-06-01T00:00:00Z',
      added_by: 'admin@alder.example.com',
      last_login_at: null,
    };

    const container = mount(
      <MembersSection
        users={[editorUser]}
        adminCount={1}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={null}
        onSetPendingConfirm={onSetPendingConfirm}
        onToggleRole={onToggleRole}
        onUpdateRole={onUpdateRole}
      />
    );

    const promoteBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Promote to Admin'
    );
    act(() => {
      promoteBtn?.click();
    });
    expect(onSetPendingConfirm).toHaveBeenCalledWith({ kind: 'promote', email: 'editor@alder.example.com' });
    expect(onUpdateRole).not.toHaveBeenCalled();
    expect(onToggleRole).not.toHaveBeenCalled();

    onSetPendingConfirm.mockClear();
    const roleSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Role for Elena Alder"]'
    );
    expect(roleSelect).not.toBeNull();
    act(() => {
      if (roleSelect) {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(roleSelect, 'admin');
        roleSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(onSetPendingConfirm).toHaveBeenCalledWith({ kind: 'promote', email: 'editor@alder.example.com' });
    expect(onUpdateRole).not.toHaveBeenCalled();

    // Confirming promotion invokes onUpdateRole with 'admin'; canceling clears pendingConfirm
    const confirmContainer = mount(
      <MembersSection
        users={[editorUser]}
        adminCount={1}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={{ kind: 'promote', email: 'editor@alder.example.com' }}
        onSetPendingConfirm={onSetPendingConfirm}
        onToggleRole={onToggleRole}
        onUpdateRole={onUpdateRole}
      />
    );
    expect(confirmContainer.textContent).toContain('Promote Elena Alder to Administrator?');
    const cancelBtn = [...confirmContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Cancel'
    );
    act(() => {
      cancelBtn?.click();
    });
    expect(onSetPendingConfirm).toHaveBeenLastCalledWith(null);

    const confirmPromoteBtn = [...confirmContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Promote to Administrator'
    );
    await act(async () => {
      confirmPromoteBtn?.click();
    });
    expect(onUpdateRole).toHaveBeenCalledWith(editorUser, 'admin');

    // Without onUpdateRole, confirm falls back to onToggleRole
    const fallbackContainer = mount(
      <MembersSection
        users={[editorUser]}
        adminCount={1}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={{ kind: 'promote', email: 'editor@alder.example.com' }}
        onSetPendingConfirm={onSetPendingConfirm}
        onToggleRole={onToggleRole}
      />
    );
    const fallbackConfirmBtn = [...fallbackContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Promote to Administrator'
    );
    await act(async () => {
      fallbackConfirmBtn?.click();
    });
    expect(onToggleRole).toHaveBeenCalledWith(editorUser);

    // Selecting editor -> viewer updates immediately; admin -> viewer prompts demote confirmation; viewer button promotes immediately
    onUpdateRole.mockClear();
    onSetPendingConfirm.mockClear();
    onToggleRole.mockClear();
    const viewerUser: UserRecord = {
      ...editorUser,
      email: 'viewer@alder.example.com',
      display_name: 'Victor Alder',
      role: 'viewer',
    };
    const secondAdmin: UserRecord = {
      ...editorUser,
      email: 'co-admin@alder.example.com',
      display_name: 'Clara Alder',
      role: 'admin',
    };
    const multiContainer = mount(
      <MembersSection
        users={[viewerUser, editorUser, secondAdmin]}
        adminCount={2}
        currentAdminEmail="admin@alder.example.com"
        busyKey={null}
        pendingConfirm={{ kind: 'demote', email: 'co-admin@alder.example.com', targetRole: 'viewer' }}
        onSetPendingConfirm={onSetPendingConfirm}
        onToggleRole={onToggleRole}
        onUpdateRole={onUpdateRole}
      />
    );
    const editorSelect = multiContainer.querySelector<HTMLSelectElement>(
      'select[aria-label="Role for Elena Alder"]'
    );
    act(() => {
      if (editorSelect) {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
          editorSelect,
          'viewer'
        );
        editorSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(onUpdateRole).toHaveBeenCalledWith(editorUser, 'viewer');

    const adminSelect = multiContainer.querySelector<HTMLSelectElement>(
      'select[aria-label="Role for Clara Alder"]'
    );
    act(() => {
      if (adminSelect) {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
          adminSelect,
          'viewer'
        );
        adminSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(onSetPendingConfirm).toHaveBeenCalledWith({
      kind: 'demote',
      email: 'co-admin@alder.example.com',
      targetRole: 'viewer',
    });

    const promoteToEditorBtn = [...multiContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Promote to Editor'
    );
    act(() => {
      promoteToEditorBtn?.click();
    });
    expect(onToggleRole).toHaveBeenCalledWith(viewerUser);

    expect(multiContainer.textContent).toContain(
      'Immediately removes admin, editing, and invite-creation access on their next request.'
    );
    const confirmDemoteViewerBtn = [...multiContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Confirm Demote'
    );
    await act(async () => {
      confirmDemoteViewerBtn?.click();
    });
    expect(onUpdateRole).toHaveBeenCalledWith(secondAdmin, 'viewer');
  });

  it('AdminPage keeps created member and invite intact and shows non-blocking warning banner when email delivery fails', async () => {
    const existingUsers: UserRecord[] = [
      {
        email: 'admin@alder.example.com',
        display_name: 'Admin Alder',
        role: 'admin',
        added_at: '2026-01-01T00:00:00Z',
        added_by: 'system',
        last_login_at: null,
      },
    ];
    const existingInvites: InviteRecord[] = [];

    const adminDataSource: AdminDataSource = {
      listUsers: vi.fn(async () => [...existingUsers]),
      createUser: vi.fn(async (input) => {
        const user: UserRecord = {
          email: input.email,
          display_name: input.display_name ?? input.email,
          role: input.role,
          added_at: '2026-06-01T00:00:00Z',
          added_by: 'admin@alder.example.com',
          last_login_at: null,
        };
        existingUsers.push(user);
        return user;
      }),
      createUserWithDelivery: vi.fn(async (input) => {
        const user: UserRecord = {
          email: input.email,
          display_name: input.display_name ?? input.email,
          role: input.role,
          added_at: '2026-06-01T00:00:00Z',
          added_by: 'admin@alder.example.com',
          last_login_at: null,
        };
        existingUsers.push(user);
        return {
          user,
          email_sent: false,
          email_error: 'SMTP connection timed out',
        };
      }),
      updateUserRole: vi.fn(async (email, input) => ({
        email,
        display_name: input.display_name ?? email,
        role: input.role,
        added_at: '2026-06-01T00:00:00Z',
        added_by: 'admin@alder.example.com',
        last_login_at: null,
      })),
      listInvites: vi.fn(async () => [...existingInvites]),
      createInvite: vi.fn(async (input) => {
        const invite: InviteRecord = {
          token: 'inv_warn_1',
          label: input.label,
          created_by: 'admin@alder.example.com',
          created_at: '2026-06-01T00:00:00Z',
          expires_at: '2099-06-01T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        };
        existingInvites.push(invite);
        return {
          invite,
          invite_url: 'https://alder.example.com/invite/inv_warn_1',
          email_sent: false,
          email_error: 'Provider rejected recipient',
        };
      }),
      sendInviteEmail: vi.fn(async (_token, input) => ({
        email_sent: true,
        recipient_email: input.recipient_email,
      })),
      revokeInvite: vi.fn(async () => {}),
      listAgentTokens: vi.fn(async () => []),
      createAgentToken: vi.fn(async () => {
        throw new Error('not used');
      }),
      revokeAgentToken: vi.fn(async () => {}),
    };

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      admin: adminDataSource,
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
        <MemoryRouter initialEntries={['/admin/access']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={privateBundle}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'admin@alder.example.com',
              displayName: 'Admin Alder',
              role: 'admin',
            }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
              canSendEmail: true,
            }}
          >
            <AdminPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // Add member with welcome email failing -> member stays in table + warning banner shown
    const membersSection = container.querySelector('section[aria-labelledby="admin-members-heading"]');
    const memberEmail = membersSection?.querySelector<HTMLInputElement>('input[type="email"]');
    const memberName = membersSection?.querySelector<HTMLInputElement>('input[type="text"]');
    const memberForm = membersSection?.querySelector('form');
    act(() => {
      if (memberEmail) setInputValue(memberEmail, 'helen@alder.example.com');
      if (memberName) setInputValue(memberName, 'Helen Alder');
    });
    await act(async () => {
      memberForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(membersSection?.textContent).toContain('helen@alder.example.com');
    expect(membersSection?.textContent).toContain('SMTP connection timed out');

    // Create invite with recipient email failing -> invite stays in list + warning banner shown
    const invitesSection = container.querySelector('section[aria-labelledby="admin-invites-heading"]');
    const inviteLabel = invitesSection?.querySelector<HTMLInputElement>('input[placeholder*="Reunion"]');
    const inviteRecipient = invitesSection?.querySelector<HTMLInputElement>('input[type="email"]');
    const inviteForm = invitesSection?.querySelector('form');
    act(() => {
      if (inviteLabel) setInputValue(inviteLabel, 'Uncle Arthur');
      if (inviteRecipient) setInputValue(inviteRecipient, 'arthur@alder.example.com');
    });
    await act(async () => {
      inviteForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(invitesSection?.textContent).toContain('Uncle Arthur');
    expect(invitesSection?.textContent).toContain('Provider rejected recipient');
  });

  it('InvitesSection renders Expired badge and hides Copy Link, Share, and Send Email on expired non-revoked rows', () => {
    const originalShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      writable: true,
      value: vi.fn(async () => {}),
    });
    cleanups.push(() => {
      if (originalShare) {
        Object.defineProperty(navigator, 'share', originalShare);
      } else {
        Reflect.deleteProperty(navigator, 'share');
      }
    });

    const activeInvite: InviteRecord = {
      token: 'inv_active_row',
      label: 'Spring Reunion Pass',
      created_by: 'admin@alder.example.com',
      created_at: '2026-06-01T00:00:00Z',
      expires_at: '2099-06-01T00:00:00Z',
      revoked_at: null,
      uses: 1,
      last_used_at: null,
    };
    const expiredInvite: InviteRecord = {
      token: 'inv_expired_row',
      label: 'Winter Reunion Pass',
      created_by: 'admin@alder.example.com',
      created_at: '2020-01-01T00:00:00Z',
      expires_at: '2020-02-01T00:00:00Z',
      revoked_at: null,
      uses: 2,
      last_used_at: null,
    };
    const revokedAndExpiredInvite: InviteRecord = {
      token: 'inv_revoked_expired_row',
      label: 'Archived Reunion Pass',
      created_by: 'admin@alder.example.com',
      created_at: '2020-01-01T00:00:00Z',
      expires_at: '2020-02-01T00:00:00Z',
      revoked_at: '2020-01-15T00:00:00Z',
      uses: 0,
      last_used_at: null,
    };

    const container = mount(
      <InvitesSection
        invites={[activeInvite, expiredInvite, revokedAndExpiredInvite]}
        inviteLabel=""
        inviteDays="30"
        createdInviteUrl={null}
        emailConfigured={true}
        busyKey={null}
        copiedKey={null}
        pendingConfirm={null}
        onInviteLabelChange={vi.fn()}
        onInviteDaysChange={vi.fn()}
        onCreateInvite={vi.fn(async () => {})}
        onSendInviteEmail={vi.fn(async () => true)}
        onDismissCreatedInvite={vi.fn()}
        onCopyText={vi.fn()}
        onSetPendingConfirm={vi.fn()}
        onRevokeInvite={vi.fn(async () => {})}
      />
    );

    const rows = [...container.querySelectorAll('tbody tr')];
    expect(rows.length).toBe(3);

    const getRowButtons = (row: Element | undefined): string[] =>
      row ? [...row.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '') : [];
    const getStatusBadgeText = (row: Element | undefined): string =>
      row?.querySelectorAll('td')[1]?.textContent?.trim() ?? '';

    // Active row shows Active badge and all sharing/revoke actions
    expect(getStatusBadgeText(rows[0])).toBe('Active');
    expect(getRowButtons(rows[0])).toEqual(['Share', 'Email Link…', 'Copy Link', 'Revoke']);

    // Expired non-revoked row shows Expired badge and omits Share, Email Link…, and Copy Link while keeping Revoke
    expect(getStatusBadgeText(rows[1])).toBe('Expired');
    const expiredButtons = getRowButtons(rows[1]);
    expect(expiredButtons).not.toContain('Copy Link');
    expect(expiredButtons).not.toContain('Share');
    expect(expiredButtons).not.toContain('Email Link…');
    expect(expiredButtons).toContain('Revoke');

    // Revoked takes precedence over expired and renders no actions
    expect(getStatusBadgeText(rows[2])).toBe('Revoked');
    expect(getRowButtons(rows[2])).toEqual([]);
  });
});
