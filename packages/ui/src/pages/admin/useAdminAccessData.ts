import type {
  AdminDataSource,
  AgentTokenScope,
  CreatedAgentTokenResponse,
  InviteRecord,
  PublicAgentTokenRecord,
  UserRecord,
  UserRole,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../../components/shareHelpers.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import type { AdminSectionTabId } from './AdminSettingsShell.js';
import { type AdminConfirmState, buildInviteUrl } from './adminHelpers.js';

export interface AdminEmailNotice {
  readonly tone: 'success' | 'warning';
  readonly message: string;
}

export interface UseAdminAccessDataOptions {
  readonly client: AdminDataSource | null;
  readonly canManageSite: boolean;
  readonly activeTab: AdminSectionTabId;
  readonly baseUrl?: string | undefined;
  readonly emailConfigured?: boolean | undefined;
  readonly recordOnboardingSignal: OnboardingContextValue['recordSignal'] | undefined;
}

const EMPTY_USERS: readonly UserRecord[] = [];
const EMPTY_INVITES: readonly InviteRecord[] = [];
const EMPTY_TOKENS: readonly PublicAgentTokenRecord[] = [];
const COPIED_SECRET_KEY = 'agent_token_secret';

interface AccessDataSnapshot {
  readonly ownerClient: AdminDataSource | null;
  readonly ownerCanManage: boolean;
  readonly users: readonly UserRecord[];
  readonly invites: readonly InviteRecord[];
  readonly tokens: readonly PublicAgentTokenRecord[];
  readonly loading: boolean;
  readonly error: string | null;
}

function emptyAccessSnapshot(
  ownerClient: AdminDataSource | null,
  ownerCanManage: boolean,
  loading = false
): AccessDataSnapshot {
  return {
    ownerClient,
    ownerCanManage,
    users: EMPTY_USERS,
    invites: EMPTY_INVITES,
    tokens: EMPTY_TOKENS,
    loading,
    error: null,
  };
}

export function useAdminAccessData({
  client,
  canManageSite,
  activeTab,
  baseUrl,
  emailConfigured = false,
  recordOnboardingSignal,
}: UseAdminAccessDataOptions) {
  const [snapshot, setSnapshot] = useState<AccessDataSnapshot>(() =>
    emptyAccessSnapshot(client, canManageSite, Boolean(client && canManageSite && activeTab === 'access'))
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<AdminConfirmState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<UserRole>('viewer');
  const [sendWelcomeEmail, setSendWelcomeEmail] = useState(true);
  const [memberNotice, setMemberNotice] = useState<AdminEmailNotice | null>(null);

  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteDays, setInviteDays] = useState('30');
  const [inviteRecipientEmail, setInviteRecipientEmail] = useState('');
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);
  const [inviteNotice, setInviteNotice] = useState<AdminEmailNotice | null>(null);

  const [tokenLabel, setTokenLabel] = useState('');
  const [tokenScope, setTokenScope] = useState<AgentTokenScope>('write_batch');
  const [revealedSecret, setRevealedSecret] = useState<CreatedAgentTokenResponse | null>(null);
  const copiedSecret = copiedKey === COPIED_SECRET_KEY;

  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const requestSeqRef = useRef<number>(0);
  const loadedKeyRef = useRef<{ client: AdminDataSource; canManageSite: boolean } | null>(null);
  const prevContextRef = useRef<{ client: AdminDataSource | null; canManageSite: boolean }>({
    client,
    canManageSite,
  });

  const activeSnapshot =
    snapshot.ownerClient === client && snapshot.ownerCanManage === canManageSite
      ? snapshot
      : emptyAccessSnapshot(client, canManageSite);

  const setAccessError = useCallback(
    (nextError: string | null): void => {
      setSnapshot((prev) => {
        const base =
          prev.ownerClient === client && prev.ownerCanManage === canManageSite
            ? prev
            : emptyAccessSnapshot(client, canManageSite);
        return { ...base, error: nextError };
      });
    },
    [client, canManageSite]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      if (typeof window !== 'undefined') {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
          copyTimerRef.current = null;
        }
      }
    };
  }, []);

  const loadAll = useCallback(async (): Promise<void> => {
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    if (!client || !canManageSite) {
      loadedKeyRef.current = null;
      setSnapshot(emptyAccessSnapshot(client, canManageSite, false));
      return;
    }
    loadedKeyRef.current = { client, canManageSite };
    setSnapshot((prev) => {
      const base =
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? prev
          : emptyAccessSnapshot(client, canManageSite);
      return { ...base, loading: true, error: null };
    });
    try {
      const [u, inv, tok] = await Promise.all([
        client.listUsers(),
        client.listInvites(),
        client.listAgentTokens(),
      ]);
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setSnapshot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        users: u,
        invites: inv,
        tokens: tok,
        loading: false,
        error: null,
      });
      if (inv.some((item) => !item.revoked_at)) {
        recordOnboardingSignal?.('admin_invite_created');
      }
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      loadedKeyRef.current = null;
      const message = err instanceof Error ? err.message : String(err);
      setSnapshot((prev) => {
        const base =
          prev.ownerClient === client && prev.ownerCanManage === canManageSite
            ? prev
            : emptyAccessSnapshot(client, canManageSite);
        return { ...base, loading: false, error: message };
      });
    }
  }, [client, canManageSite, recordOnboardingSignal]);

  useEffect(() => {
    if (prevContextRef.current.client !== client || prevContextRef.current.canManageSite !== canManageSite) {
      prevContextRef.current = { client, canManageSite };
      requestSeqRef.current += 1;
      loadedKeyRef.current = null;
    }
    if (!client || !canManageSite) {
      loadedKeyRef.current = null;
      return;
    }
    if (activeTab !== 'access') {
      return;
    }
    if (
      loadedKeyRef.current &&
      loadedKeyRef.current.client === client &&
      loadedKeyRef.current.canManageSite === canManageSite
    ) {
      return;
    }
    void loadAll();
  }, [activeTab, canManageSite, client, loadAll]);

  const copyText = (key: string, text: string): void => {
    void copyToClipboard(text).then((ok) => {
      if (!mountedRef.current) {
        return;
      }
      if (!ok) {
        setCopiedKey(null);
        return;
      }
      setCopiedKey(key);
      if (typeof window === 'undefined') {
        return;
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) {
          setCopiedKey((current) => (current === key ? null : current));
        }
      }, 2000);
    });
  };

  const handleCopySecret = (): void => {
    if (!revealedSecret) {
      return;
    }
    copyText(COPIED_SECRET_KEY, revealedSecret.plaintext_secret);
  };

  const handleUpdateRole = async (user: UserRecord, nextRole: UserRole): Promise<void> => {
    if (!client || nextRole === user.role) {
      return;
    }
    setBusyKey(`role:${user.email}`);
    setPendingConfirm(null);
    setAccessError(null);
    try {
      const updated = await client.updateUserRole(user.email, { role: nextRole });
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? { ...prev, users: prev.users.map((u) => (u.email === updated.email ? updated : u)) }
          : prev
      );
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleRole = async (user: UserRecord): Promise<void> => {
    const nextRole: UserRole = user.role === 'admin' ? 'editor' : user.role === 'viewer' ? 'editor' : 'admin';
    await handleUpdateRole(user, nextRole);
  };

  const handleCreateUser = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (
      (!client?.createUser && !client?.createUserWithDelivery) ||
      !newMemberEmail.trim() ||
      !newMemberName.trim()
    ) {
      return;
    }
    setBusyKey('create_user');
    setAccessError(null);
    setMemberNotice(null);
    const shouldSendWelcome = emailConfigured && sendWelcomeEmail;
    try {
      let created: UserRecord;
      let emailSent = false;
      let emailError: string | undefined;
      if (client.createUserWithDelivery) {
        const result = await client.createUserWithDelivery({
          email: newMemberEmail.trim(),
          display_name: newMemberName.trim(),
          role: newMemberRole,
          ...(shouldSendWelcome ? { send_welcome_email: true } : {}),
        });
        created = result.user;
        emailSent = result.email_sent;
        emailError = result.email_error;
      } else if (client.createUser) {
        created = await client.createUser({
          email: newMemberEmail.trim(),
          display_name: newMemberName.trim(),
          role: newMemberRole,
          ...(shouldSendWelcome ? { send_welcome_email: true } : {}),
        });
      } else {
        return;
      }
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? { ...prev, users: [...prev.users.filter((u) => u.email !== created.email), created] }
          : prev
      );
      if (shouldSendWelcome && client.createUserWithDelivery) {
        if (emailSent) {
          setMemberNotice({
            tone: 'success',
            message: `Enrolled ${created.display_name} and sent a welcome email to ${created.email}.`,
          });
        } else {
          setMemberNotice({
            tone: 'warning',
            message:
              emailError ??
              `Enrolled ${created.display_name}, but the welcome email could not be delivered. Share the sign-in link directly.`,
          });
        }
      }
      setNewMemberEmail('');
      setNewMemberName('');
      setNewMemberRole('viewer');
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!client || !inviteLabel.trim()) {
      return;
    }
    setBusyKey('create_invite');
    setAccessError(null);
    setInviteNotice(null);
    const trimmedRecipient = emailConfigured ? inviteRecipientEmail.trim() : '';
    try {
      const parsedDays = Number(inviteDays);
      const res = await client.createInvite({
        label: inviteLabel.trim(),
        ...(Number.isFinite(parsedDays) && parsedDays > 0 ? { expires_in_days: parsedDays } : {}),
        ...(trimmedRecipient ? { recipient_email: trimmedRecipient } : {}),
      });
      setCreatedInviteUrl(buildInviteUrl(res.invite.token, baseUrl));
      setInviteLabel('');
      setInviteRecipientEmail('');
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? { ...prev, invites: [res.invite, ...prev.invites] }
          : prev
      );
      if (trimmedRecipient) {
        if (res.email_sent) {
          setInviteNotice({
            tone: 'success',
            message: `Invite link created and emailed to ${trimmedRecipient}.`,
          });
        } else {
          setInviteNotice({
            tone: 'warning',
            message:
              res.email_error ??
              'Invite link was created, but the email could not be delivered. Copy the invite link below to share it.',
          });
        }
      }
      recordOnboardingSignal?.('admin_invite_created');
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendInviteEmail = async (
    token: string,
    recipientEmail: string,
    personalNote?: string
  ): Promise<boolean> => {
    if (!client?.sendInviteEmail || !recipientEmail.trim()) {
      return false;
    }
    setBusyKey(`send_invite:${token}`);
    setAccessError(null);
    setInviteNotice(null);
    try {
      const trimmedNote = personalNote?.trim();
      const res = await client.sendInviteEmail(token, {
        recipient_email: recipientEmail.trim(),
        ...(trimmedNote ? { personal_note: trimmedNote } : {}),
      });
      setInviteNotice({
        tone: 'success',
        message: `Invite email sent to ${res.recipient_email}.`,
      });
      return true;
    } catch (err) {
      setInviteNotice({
        tone: 'warning',
        message:
          err instanceof Error
            ? err.message
            : 'We could not send the invite email right now. Copy the invite link or try again.',
      });
      return false;
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeInvite = async (token: string): Promise<void> => {
    if (!client) {
      return;
    }
    setBusyKey(`revoke_invite:${token}`);
    setPendingConfirm(null);
    setAccessError(null);
    try {
      await client.revokeInvite(token);
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? {
              ...prev,
              invites: prev.invites.map((inv) =>
                inv.token === token ? { ...inv, revoked_at: new Date().toISOString() } : inv
              ),
            }
          : prev
      );
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateToken = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!client || !tokenLabel.trim()) {
      return;
    }
    setBusyKey('create_token');
    setAccessError(null);
    try {
      const created = await client.createAgentToken({
        label: tokenLabel.trim(),
        scope: tokenScope,
      });
      setRevealedSecret(created);
      setCopiedKey((current) => (current === COPIED_SECRET_KEY ? null : current));
      setTokenLabel('');
      recordOnboardingSignal?.('admin_settings_or_token_saved');
      await loadAll();
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeToken = async (tokenId: string): Promise<void> => {
    if (!client) {
      return;
    }
    setBusyKey(`revoke_token:${tokenId}`);
    setPendingConfirm(null);
    setAccessError(null);
    try {
      await client.revokeAgentToken(tokenId);
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? {
              ...prev,
              tokens: prev.tokens.map((t) =>
                t.token_id === tokenId ? { ...t, revoked_at: new Date().toISOString() } : t
              ),
            }
          : prev
      );
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return {
    users: activeSnapshot.users,
    invites: activeSnapshot.invites,
    tokens: activeSnapshot.tokens,
    loading: activeSnapshot.loading,
    error: activeSnapshot.error,
    busyKey,
    pendingConfirm,
    setPendingConfirm,
    copiedKey,
    inviteLabel,
    setInviteLabel,
    inviteDays,
    setInviteDays,
    inviteRecipientEmail,
    setInviteRecipientEmail,
    createdInviteUrl,
    setCreatedInviteUrl,
    inviteNotice,
    setInviteNotice,
    tokenLabel,
    setTokenLabel,
    tokenScope,
    setTokenScope,
    revealedSecret,
    setRevealedSecret,
    copiedSecret,
    newMemberEmail,
    setNewMemberEmail,
    newMemberName,
    setNewMemberName,
    newMemberRole,
    setNewMemberRole,
    sendWelcomeEmail,
    setSendWelcomeEmail,
    memberNotice,
    setMemberNotice,
    canCreateUser: Boolean(client?.createUser || client?.createUserWithDelivery),
    canSendInviteEmail: Boolean(emailConfigured && client?.sendInviteEmail),
    copyText,
    handleCopySecret,
    handleToggleRole,
    handleUpdateRole,
    handleCreateUser,
    handleCreateInvite,
    handleSendInviteEmail,
    handleRevokeInvite,
    handleCreateToken,
    handleRevokeToken,
  };
}
