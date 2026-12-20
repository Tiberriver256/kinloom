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
import type { AdminConfirmState } from './adminHelpers.js';

export interface UseAdminAccessDataOptions {
  readonly client: AdminDataSource | null;
  readonly canManageSite: boolean;
  readonly activeTab?: AdminSectionTabId;
  readonly recordOnboardingSignal: OnboardingContextValue['recordSignal'] | undefined;
}

export function useAdminAccessData({
  client,
  canManageSite,
  activeTab = 'access',
  recordOnboardingSignal,
}: UseAdminAccessDataOptions) {
  const [users, setUsers] = useState<readonly UserRecord[]>([]);
  const [invites, setInvites] = useState<readonly InviteRecord[]>([]);
  const [tokens, setTokens] = useState<readonly PublicAgentTokenRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(Boolean(client && canManageSite && activeTab === 'access'));
  const [error, setError] = useState<string | null>(null);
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

  const copyTimerRef = useRef<number | null>(null);
  const secretCopyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const loadedKeyRef = useRef<{ client: AdminDataSource; canManageSite: boolean } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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
    if (!client || !canManageSite) {
      loadedKeyRef.current = null;
      setLoading(false);
      return;
    }
    loadedKeyRef.current = { client, canManageSite };
    setLoading(true);
    setError(null);
    try {
      const [u, inv, tok] = await Promise.all([
        client.listUsers(),
        client.listInvites(),
        client.listAgentTokens(),
      ]);
      setUsers(u);
      setInvites(inv);
      setTokens(tok);
      if (inv.some((item) => !item.revoked_at)) {
        recordOnboardingSignal?.('admin_invite_created');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [client, canManageSite, recordOnboardingSignal]);

  useEffect(() => {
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
    setError(null);
    try {
      const updated = await client.updateUserRole(user.email, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.email === updated.email ? updated : u)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
    setError(null);
    try {
      const created = await client.createUser({
        email: newMemberEmail.trim(),
        display_name: newMemberName.trim(),
        role: newMemberRole,
      });
      setUsers((prev) => [...prev.filter((u) => u.email !== created.email), created]);
      setNewMemberEmail('');
      setNewMemberName('');
      setNewMemberRole('viewer');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
    setError(null);
    try {
      const parsedDays = Number(inviteDays);
      const res = await client.createInvite({
        label: inviteLabel.trim(),
        ...(Number.isFinite(parsedDays) && parsedDays > 0 ? { expires_in_days: parsedDays } : {}),
      });
      setCreatedInviteUrl(res.invite_url);
      setInviteLabel('');
      setInvites((prev) => [res.invite, ...prev]);
      recordOnboardingSignal?.('admin_invite_created');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
    setError(null);
    try {
      await client.revokeInvite(token);
      setInvites((prev) =>
        prev.map((inv) => (inv.token === token ? { ...inv, revoked_at: new Date().toISOString() } : inv))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
    setError(null);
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
      setError(err instanceof Error ? err.message : String(err));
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
    setError(null);
    try {
      await client.revokeAgentToken(tokenId);
      setTokens((prev) =>
        prev.map((t) => (t.token_id === tokenId ? { ...t, revoked_at: new Date().toISOString() } : t))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return {
    users,
    invites,
    tokens,
    loading,
    error,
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
