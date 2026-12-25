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
import { useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import { copyToClipboard } from '../../components/shareHelpers.js';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import type { AdminSectionTabId } from './AdminSettingsShell.js';
import type { AdminConfirmState } from './adminHelpers.js';

export interface UseAdminAccessDataOptions {
  readonly client: AdminDataSource | null;
  readonly canManageSite: boolean;
  readonly activeTab: AdminSectionTabId;
  readonly recordOnboardingSignal: OnboardingContextValue['recordSignal'] | undefined;
}

const EMPTY_USERS: readonly UserRecord[] = [];
const EMPTY_INVITES: readonly InviteRecord[] = [];
const EMPTY_TOKENS: readonly PublicAgentTokenRecord[] = [];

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

  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteDays, setInviteDays] = useState('30');
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);

  const [tokenLabel, setTokenLabel] = useState('');
  const [tokenScope, setTokenScope] = useState<AgentTokenScope>('write_batch');
  const [revealedSecret, setRevealedSecret] = useState<CreatedAgentTokenResponse | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const {
    message: statusAnnouncement,
    announce: announceStatus,
    clear: clearStatus,
  } = useStatusAnnouncement();
  const { message: errorAnnouncement, announce: announceError, clear: clearError } = useStatusAnnouncement();

  const copyTimerRef = useRef<number | null>(null);
  const secretCopyTimerRef = useRef<number | null>(null);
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
      if (nextError) {
        announceError(nextError);
      } else {
        clearError();
      }
    },
    [announceError, canManageSite, clearError, client]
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
        if (secretCopyTimerRef.current !== null) {
          window.clearTimeout(secretCopyTimerRef.current);
          secretCopyTimerRef.current = null;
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
      clearStatus();
      clearError();
      return;
    }
    loadedKeyRef.current = { client, canManageSite };
    announceStatus('Loading administration records…');
    clearError();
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
      clearStatus();
      if (inv.some((item) => !item.revoked_at)) {
        recordOnboardingSignal?.('admin_invite_created');
      }
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      loadedKeyRef.current = null;
      const message = err instanceof Error ? err.message : String(err);
      clearStatus();
      announceError(message);
      setSnapshot((prev) => {
        const base =
          prev.ownerClient === client && prev.ownerCanManage === canManageSite
            ? prev
            : emptyAccessSnapshot(client, canManageSite);
        return { ...base, loading: false, error: message };
      });
    }
  }, [announceError, announceStatus, canManageSite, clearError, clearStatus, client, recordOnboardingSignal]);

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
    void navigator.clipboard
      ?.writeText(revealedSecret.plaintext_secret)
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        setCopiedSecret(true);
        if (typeof window !== 'undefined') {
          if (secretCopyTimerRef.current !== null) {
            window.clearTimeout(secretCopyTimerRef.current);
          }
          secretCopyTimerRef.current = window.setTimeout(() => {
            secretCopyTimerRef.current = null;
            if (mountedRef.current) {
              setCopiedSecret(false);
            }
          }, 2200);
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          setCopiedSecret(false);
        }
      });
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
    if (!client?.createUser || !newMemberEmail.trim() || !newMemberName.trim()) {
      return;
    }
    setBusyKey('create_user');
    setAccessError(null);
    try {
      const created = await client.createUser({
        email: newMemberEmail.trim(),
        display_name: newMemberName.trim(),
        role: newMemberRole,
      });
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? { ...prev, users: [...prev.users.filter((u) => u.email !== created.email), created] }
          : prev
      );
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
    try {
      const parsedDays = Number(inviteDays);
      const res = await client.createInvite({
        label: inviteLabel.trim(),
        ...(Number.isFinite(parsedDays) && parsedDays > 0 ? { expires_in_days: parsedDays } : {}),
      });
      setCreatedInviteUrl(res.invite_url);
      setInviteLabel('');
      setSnapshot((prev) =>
        prev.ownerClient === client && prev.ownerCanManage === canManageSite
          ? { ...prev, invites: [res.invite, ...prev.invites] }
          : prev
      );
      recordOnboardingSignal?.('admin_invite_created');
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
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
      setCopiedSecret(false);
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
    statusAnnouncement,
    errorAnnouncement,
    busyKey,
    pendingConfirm,
    setPendingConfirm,
    copiedKey,
    inviteLabel,
    setInviteLabel,
    inviteDays,
    setInviteDays,
    createdInviteUrl,
    setCreatedInviteUrl,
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
    canCreateUser: Boolean(client?.createUser),
    copyText,
    handleCopySecret,
    handleToggleRole,
    handleUpdateRole,
    handleCreateUser,
    handleCreateInvite,
    handleRevokeInvite,
    handleCreateToken,
    handleRevokeToken,
  };
}
