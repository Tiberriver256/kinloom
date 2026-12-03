import type {
  AdminChangelogsResponse,
  AdminDataSource,
  AdminDiagnosticsReport,
  AdminDocsResponse,
  AdminSiteUpdatesResponse,
  AgentTokenScope,
  ApplySiteUpdateRequest,
  CreatedAgentTokenResponse,
  InviteRecord,
  PluginSettingsSnapshot,
  PluginSettingsUpdateRequest,
  PublicAgentTokenRecord,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  UpdateSiteUpdatePolicyRequest,
  UserRecord,
  UserRole,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import atomStyles from '../components/Atoms.module.css';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { OnboardingChecklistCard } from '../components/OnboardingChecklistCard.js';
import { copyToClipboard } from '../components/shareHelpers.js';
import { SignInModal } from '../components/wiki/SignInModal.js';
import wikiPanelStyles from '../components/wiki/WikiPanels.module.css';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { scrollBehaviorForMotion } from '../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import type { ChangelogCategoryFilter, ChangelogKindFilter } from '../lib/adminChangelogsModel.js';
import type { AdminDocsKindFilter } from '../lib/adminDocsModel.js';
import { cx } from '../lib/cx.js';
import { useKinloomPlugins } from '../plugins/PluginContext.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import navStyles from './admin/AdminNavShell.module.css';
import { type AdminSectionTabId, AdminSettingsShell } from './admin/AdminSettingsShell.js';
import { AgentTokensSection } from './admin/AgentTokensSection.js';
import type { AdminConfirmState } from './admin/adminHelpers.js';
import { FirstRunChecklist } from './admin/FirstRunChecklist.js';
import { InvitesSection } from './admin/InvitesSection.js';
import { MembersSection } from './admin/MembersSection.js';

export type AdminApiClient = AdminDataSource;

export interface AdminPageProps {
  adminClient?: AdminDataSource;
  extraSettingsPanels?: React.ReactNode;
}

const ADMIN_TABS: readonly { readonly id: AdminSectionTabId; readonly label: string }[] = [
  { id: 'access', label: 'People & Access' },
  { id: 'updates', label: 'Updates & Backups' },
  { id: 'plugins', label: 'Plugins & Publishing' },
  { id: 'system', label: 'Diagnostics & Docs' },
];

function resolveHashTab(hash: string): AdminSectionTabId | null {
  const cleanHash = hash.replace(/^#/, '').toLowerCase();
  if (!cleanHash) {
    return null;
  }
  if (cleanHash === 'updates' || cleanHash === 'site-updates') {
    return 'updates';
  }
  if (cleanHash === 'plugin-settings' || cleanHash === 'plugins') {
    return 'plugins';
  }
  if (
    cleanHash === 'diagnostics' ||
    cleanHash === 'docs' ||
    cleanHash === 'admin-docs' ||
    cleanHash === 'changelogs' ||
    cleanHash === 'admin-changelogs'
  ) {
    return 'system';
  }
  if (cleanHash === 'invites' || cleanHash === 'agent-tokens') {
    return 'access';
  }
  return null;
}

function resolveAdminTabFromLocation(searchTab: string | null, hash: string): AdminSectionTabId {
  const hashTab = resolveHashTab(hash);
  if (hashTab) {
    return hashTab;
  }
  if (
    searchTab === 'access' ||
    searchTab === 'updates' ||
    searchTab === 'plugins' ||
    searchTab === 'system'
  ) {
    return searchTab;
  }
  return 'access';
}

function parseDocsKindParam(raw: string | null): AdminDocsKindFilter {
  return raw === 'core' || raw === 'plugin' ? raw : 'all';
}

function parseChangelogKindParam(raw: string | null): ChangelogKindFilter {
  return raw === 'module' || raw === 'plugin' ? raw : 'all';
}

function parseChangelogCategoryParam(raw: string | null): ChangelogCategoryFilter {
  if (raw === 'added' || raw === 'changed' || raw === 'fixed' || raw === 'security' || raw === 'breaking') {
    return raw;
  }
  return 'all';
}

export const AdminPage: React.FC<AdminPageProps> = ({ adminClient, extraSettingsPanels }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);

  const activeTab = resolveAdminTabFromLocation(searchParams.get('tab'), location.hash);
  const docsSelectedId = searchParams.get('doc');
  const docsKindFilter = parseDocsKindParam(searchParams.get('docsKind'));
  const docsQuery = searchParams.get('docsQ') ?? '';
  const changelogKindFilter = parseChangelogKindParam(searchParams.get('clKind'));
  const changelogModuleFilter = searchParams.get('clMod') ?? 'all';
  const changelogCategoryFilter = parseChangelogCategoryParam(searchParams.get('clCat'));

  const updateUrlParams = useCallback(
    (
      mutator: (params: URLSearchParams) => void,
      options: { readonly replace?: boolean; readonly clearHash?: boolean } = {}
    ) => {
      const next = new URLSearchParams(location.search);
      mutator(next);
      const nextSearch = next.toString();
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
          hash: options.clearHash ? '' : location.hash,
        },
        { replace: options.replace ?? true }
      );
    },
    [location.hash, location.pathname, location.search, navigate]
  );

  const navSentinelRef = useRef<HTMLDivElement | null>(null);
  const navBarRef = useRef<HTMLDivElement | null>(null);
  const [isNavStuck, setIsNavStuck] = useState(false);

  useHorizontalScrollFade(navBarRef, `admin-tabs:${activeTab}`);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    let pendingFrame = false;
    let rafId: number | null = null;

    const updateStuck = (): void => {
      pendingFrame = false;
      rafId = null;
      const sentinel = navSentinelRef.current;
      const navBar = navBarRef.current;
      if (!sentinel || !navBar) {
        return;
      }
      const computedTop =
        typeof window.getComputedStyle === 'function'
          ? Number.parseFloat(window.getComputedStyle(navBar).top)
          : 0;
      const stickyTop = Number.isFinite(computedTop) ? computedTop : 0;
      const nextStuck = window.scrollY > 0 && sentinel.getBoundingClientRect().top <= stickyTop + 2;
      setIsNavStuck((current) => (current === nextStuck ? current : nextStuck));
    };

    const scheduleUpdate = (): void => {
      if (pendingFrame) {
        return;
      }
      pendingFrame = true;
      const id = window.requestAnimationFrame(updateStuck);
      if (pendingFrame) {
        rafId = id;
      }
    };

    updateStuck();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, []);

  const selectTab = useCallback(
    (nextTab: AdminSectionTabId) => {
      if (nextTab === activeTab && !location.hash) {
        const currentParam = searchParams.get('tab');
        if (currentParam === nextTab || (nextTab === 'access' && currentParam === null)) {
          return;
        }
      }
      updateUrlParams(
        (params) => {
          if (nextTab === 'access') {
            params.delete('tab');
          } else {
            params.set('tab', nextTab);
          }
        },
        { replace: true, clearHash: true }
      );
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        const scrollToTabTop = (): void => {
          const sentinel = navSentinelRef.current;
          const navBar = navBarRef.current;
          if (!sentinel || !navBar) {
            return;
          }
          const computedTop =
            typeof window.getComputedStyle === 'function'
              ? Number.parseFloat(window.getComputedStyle(navBar).top)
              : 0;
          const stickyTop = Number.isFinite(computedTop) ? computedTop : 0;
          const rootTopbarVar =
            typeof document !== 'undefined' && typeof window.getComputedStyle === 'function'
              ? Number.parseFloat(
                  window.getComputedStyle(document.documentElement).getPropertyValue('--topbar-height')
                )
              : Number.NaN;
          const headerEl =
            typeof document !== 'undefined' ? document.querySelector<HTMLElement>('header') : null;
          const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 0;
          const fullTopbarHeight = Math.max(
            stickyTop,
            Number.isFinite(rootTopbarVar) ? rootTopbarVar : 0,
            Number.isFinite(headerHeight) ? headerHeight : 0
          );
          const sentinelTop = sentinel.getBoundingClientRect().top;
          if (sentinelTop < fullTopbarHeight) {
            const sentinelAbsTop = sentinelTop + window.scrollY;
            const targetScrollY =
              sentinelAbsTop <= fullTopbarHeight + 220
                ? 0
                : Math.max(0, Math.round(sentinelAbsTop - fullTopbarHeight));
            window.scrollTo({ top: targetScrollY, behavior: scrollBehaviorForMotion() });
          }
        };
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(scrollToTabTop);
        } else {
          scrollToTabTop();
        }
      }
    },
    [activeTab, location.hash, searchParams, updateUrlParams]
  );

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const navBar = navBarRef.current;
    const activeBtn = document.getElementById(`admin-tab-${activeTab}`);
    if (!navBar || !activeBtn) {
      return;
    }
    const maxScrollLeft = navBar.scrollWidth - navBar.clientWidth;
    if (maxScrollLeft <= 0) {
      return;
    }
    const navRect = navBar.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    const edgeBuffer = Math.min(32, navBar.clientWidth * 0.12);
    if (btnRect.left >= navRect.left + edgeBuffer && btnRect.right <= navRect.right - edgeBuffer) {
      return;
    }
    const btnCenterOffset = navBar.scrollLeft + (btnRect.left - navRect.left) + btnRect.width / 2;
    const targetLeft = Math.max(
      0,
      Math.min(maxScrollLeft, Math.round(btnCenterOffset - navBar.clientWidth / 2))
    );
    if (typeof navBar.scrollTo === 'function') {
      navBar.scrollTo({ left: targetLeft, behavior: 'auto' });
    } else {
      navBar.scrollLeft = targetLeft;
    }
  }, [activeTab]);

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
      let nextTab: (typeof ADMIN_TABS)[number] | undefined;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        nextTab = ADMIN_TABS[(currentIndex + 1) % ADMIN_TABS.length];
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        nextTab = ADMIN_TABS[(currentIndex - 1 + ADMIN_TABS.length) % ADMIN_TABS.length];
      } else if (event.key === 'Home') {
        event.preventDefault();
        nextTab = ADMIN_TABS[0];
      } else if (event.key === 'End') {
        event.preventDefault();
        nextTab = ADMIN_TABS[ADMIN_TABS.length - 1];
      }
      if (nextTab) {
        selectTab(nextTab.id);
        if (typeof document !== 'undefined') {
          document.getElementById(`admin-tab-${nextTab.id}`)?.focus();
        }
      }
    },
    [selectTab]
  );

  const { session, dataSource, adminDataSource, capabilities } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const recordOnboardingSignal = onboarding?.recordSignal;
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();
  const client: AdminDataSource | null = adminClient ?? adminDataSource ?? dataSource.admin ?? null;

  const [users, setUsers] = useState<readonly UserRecord[]>([]);
  const [invites, setInvites] = useState<readonly InviteRecord[]>([]);
  const [tokens, setTokens] = useState<readonly PublicAgentTokenRecord[]>([]);
  const [diagnostics, setDiagnostics] = useState<AdminDiagnosticsReport | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState<boolean>(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [changelogs, setChangelogs] = useState<AdminChangelogsResponse | null>(null);
  const [changelogsLoading, setChangelogsLoading] = useState<boolean>(false);
  const [changelogsError, setChangelogsError] = useState<string | null>(null);
  const [docs, setDocs] = useState<AdminDocsResponse | null>(null);
  const [docsLoading, setDocsLoading] = useState<boolean>(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [pluginSettings, setPluginSettings] = useState<readonly PluginSettingsSnapshot[]>([]);
  const [pluginSettingsLoading, setPluginSettingsLoading] = useState<boolean>(false);
  const [pluginSettingsError, setPluginSettingsError] = useState<string | null>(null);
  const [siteUpdates, setSiteUpdates] = useState<AdminSiteUpdatesResponse | null>(null);
  const [siteUpdatesLoading, setSiteUpdatesLoading] = useState<boolean>(false);
  const [siteUpdatesError, setSiteUpdatesError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(client && capabilities.canManageSite));
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<AdminConfirmState | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const secretCopyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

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

  const [inviteLabel, setInviteLabel] = useState('');
  const [inviteDays, setInviteDays] = useState('30');
  const [createdInviteUrl, setCreatedInviteUrl] = useState<string | null>(null);

  const [tokenLabel, setTokenLabel] = useState('');
  const [tokenScope, setTokenScope] = useState<AgentTokenScope>('write_batch');
  const [revealedSecret, setRevealedSecret] = useState<CreatedAgentTokenResponse | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [signInOpen, setSignInOpen] = useState(false);

  const diagnosticsSupported = Boolean(client?.getSystemDiagnostics);
  const changelogsSupported = Boolean(client?.getChangelogs);
  const docsSupported = Boolean(client?.getAdminDocs);
  const pluginSettingsSupported = Boolean(client?.getPluginSettings && client?.updatePluginSettings);
  const siteUpdatesSupported = Boolean(
    client?.getSiteUpdates &&
      client?.checkSiteUpdates &&
      client?.updateSiteUpdatePolicy &&
      client?.applySiteUpdate &&
      client?.rollbackSiteUpdate
  );

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    if (!client?.getSystemDiagnostics || !capabilities.canManageSite) {
      setDiagnostics(null);
      setDiagnosticsLoading(false);
      setDiagnosticsError(null);
      return;
    }
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    try {
      const report = await client.getSystemDiagnostics();
      setDiagnostics(report);
      if (
        report &&
        report.health_checks.length > 0 &&
        report.health_checks.every((check) => check.status === 'pass')
      ) {
        recordOnboardingSignal?.('admin_diagnostics_healthy');
      }
    } catch (err) {
      setDiagnosticsError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagnosticsLoading(false);
    }
  }, [client, capabilities.canManageSite, recordOnboardingSignal]);

  const loadChangelogs = useCallback(async (): Promise<void> => {
    if (!client?.getChangelogs || !capabilities.canManageSite) {
      setChangelogs(null);
      setChangelogsLoading(false);
      setChangelogsError(null);
      return;
    }
    setChangelogsLoading(true);
    setChangelogsError(null);
    try {
      const data = await client.getChangelogs();
      setChangelogs(data);
    } catch (err) {
      setChangelogsError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangelogsLoading(false);
    }
  }, [client, capabilities.canManageSite]);

  const loadDocs = useCallback(async (): Promise<void> => {
    if (!client?.getAdminDocs || !capabilities.canManageSite) {
      setDocs(null);
      setDocsLoading(false);
      setDocsError(null);
      return;
    }
    setDocsLoading(true);
    setDocsError(null);
    try {
      const data = await client.getAdminDocs();
      setDocs(data);
    } catch (err) {
      setDocsError(err instanceof Error ? err.message : String(err));
    } finally {
      setDocsLoading(false);
    }
  }, [client, capabilities.canManageSite]);

  const loadPluginSettings = useCallback(async (): Promise<void> => {
    if (!client?.getPluginSettings || !capabilities.canManageSite) {
      setPluginSettings([]);
      setPluginSettingsLoading(false);
      setPluginSettingsError(null);
      return;
    }
    setPluginSettingsLoading(true);
    setPluginSettingsError(null);
    try {
      const list = await client.getPluginSettings();
      setPluginSettings(list);
    } catch (err) {
      setPluginSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setPluginSettingsLoading(false);
    }
  }, [client, capabilities.canManageSite]);

  const handleUpdatePluginSettings = useCallback(
    async (pluginId: string, input: PluginSettingsUpdateRequest): Promise<PluginSettingsSnapshot> => {
      if (!client?.updatePluginSettings) {
        throw new Error('The active admin data source does not support plugin settings updates.');
      }
      const updated = await client.updatePluginSettings(pluginId, input);
      setPluginSettings((prev) =>
        prev.map((item) => (item.plugin_id === updated.plugin_id ? updated : item))
      );
      notifyPluginSettingsUpdated({
        pluginId: updated.plugin_id,
        snapshot: updated,
        source: 'plugin-settings-section',
      });
      onboarding?.recordSignal('admin_settings_or_token_saved');
      void loadDiagnostics();
      void loadChangelogs();
      return updated;
    },
    [client, notifyPluginSettingsUpdated, onboarding, loadDiagnostics, loadChangelogs]
  );

  useEffect(() => {
    return subscribePluginSettings('*', (evt) => {
      if (evt.source === 'plugin-panel') {
        void loadPluginSettings();
        void loadDiagnostics();
      }
    });
  }, [subscribePluginSettings, loadPluginSettings, loadDiagnostics]);

  const loadSiteUpdates = useCallback(async (): Promise<void> => {
    if (!client?.getSiteUpdates || !capabilities.canManageSite) {
      setSiteUpdates(null);
      setSiteUpdatesLoading(false);
      setSiteUpdatesError(null);
      return;
    }
    setSiteUpdatesLoading(true);
    setSiteUpdatesError(null);
    try {
      const status = await client.getSiteUpdates();
      setSiteUpdates(status);
    } catch (err) {
      setSiteUpdatesError(err instanceof Error ? err.message : String(err));
    } finally {
      setSiteUpdatesLoading(false);
    }
  }, [client, capabilities.canManageSite]);

  const handleCheckSiteUpdates = useCallback(async (): Promise<void> => {
    if (!client?.checkSiteUpdates) return;
    const status = await client.checkSiteUpdates();
    setSiteUpdates(status);
  }, [client]);

  const handleUpdateSiteUpdatePolicy = useCallback(
    async (input: UpdateSiteUpdatePolicyRequest): Promise<void> => {
      if (!client?.updateSiteUpdatePolicy) return;
      const status = await client.updateSiteUpdatePolicy(input);
      setSiteUpdates(status);
    },
    [client]
  );

  const handleApplySiteUpdate = useCallback(
    async (input: ApplySiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.applySiteUpdate) {
        throw new Error('The active admin data source does not support site updates.');
      }
      const result = await client.applySiteUpdate(input);
      setSiteUpdates(result.status);
      void loadDiagnostics();
      return result;
    },
    [client, loadDiagnostics]
  );

  const handleRollbackSiteUpdate = useCallback(
    async (input: RollbackSiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.rollbackSiteUpdate) {
        throw new Error('The active admin data source does not support site rollbacks.');
      }
      const result = await client.rollbackSiteUpdate(input);
      setSiteUpdates(result.status);
      void loadDiagnostics();
      return result;
    },
    [client, loadDiagnostics]
  );

  const scheduleCopyReset = (key: string): void => {
    if (!mountedRef.current || typeof window === 'undefined') {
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
  };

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
      scheduleCopyReset(key);
    });
  };

  const loadAll = useCallback(async (): Promise<void> => {
    if (!client || !capabilities.canManageSite) {
      setLoading(false);
      return;
    }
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
  }, [client, capabilities.canManageSite, recordOnboardingSignal]);

  useEffect(() => {
    void loadAll();
    void loadDiagnostics();
    void loadChangelogs();
    void loadDocs();
    void loadPluginSettings();
    void loadSiteUpdates();
  }, [loadAll, loadDiagnostics, loadChangelogs, loadDocs, loadPluginSettings, loadSiteUpdates]);

  const handleToggleRole = async (user: UserRecord): Promise<void> => {
    if (!client) {
      return;
    }
    const nextRole: UserRole = user.role === 'admin' ? 'editor' : 'admin';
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
      onboarding?.recordSignal('admin_invite_created');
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
      onboarding?.recordSignal('admin_settings_or_token_saved');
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

  const handleDocsSelectId = useCallback(
    (nextId: string | null) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextId) {
            params.set('doc', nextId);
          } else {
            params.delete('doc');
          }
        },
        { replace: true, clearHash: true }
      );
    },
    [updateUrlParams]
  );

  const handleDocsKindChange = useCallback(
    (nextKind: AdminDocsKindFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextKind === 'all') {
            params.delete('docsKind');
          } else {
            params.set('docsKind', nextKind);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleDocsQueryChange = useCallback(
    (nextQuery: string) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextQuery.trim()) {
            params.set('docsQ', nextQuery);
          } else {
            params.delete('docsQ');
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogKindChange = useCallback(
    (nextKind: ChangelogKindFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextKind === 'all') {
            params.delete('clKind');
          } else {
            params.set('clKind', nextKind);
          }
          params.delete('clMod');
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogModuleChange = useCallback(
    (nextMod: string) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (!nextMod || nextMod === 'all') {
            params.delete('clMod');
          } else {
            params.set('clMod', nextMod);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const handleChangelogCategoryChange = useCallback(
    (nextCat: ChangelogCategoryFilter) => {
      updateUrlParams(
        (params) => {
          params.set('tab', 'system');
          if (nextCat === 'all') {
            params.delete('clCat');
          } else {
            params.set('clCat', nextCat);
          }
        },
        { replace: true }
      );
    },
    [updateUrlParams]
  );

  const adminCount = users.filter((u) => u.role === 'admin').length;
  const currentAdminEmail = session?.email?.toLowerCase() ?? null;
  const activeInviteCount = invites.filter((i) => !i.revoked_at).length;
  const activeTokenCount = tokens.filter((t) => !t.revoked_at).length;
  const onboardingChecklistVisible = Boolean(
    onboarding &&
      onboarding.role === 'admin' &&
      onboarding.state.checklist_visibility !== 'dismissed' &&
      onboarding.checklist.totalCount > 0
  );

  if (!capabilities.canManageSite) {
    const canSignIn = !session?.authenticated || session.principal_kind === 'invite_viewer';
    return (
      <div className={cx(layoutStyles, 'page-shell')}>
        <ExplorerTopBar />
        <main id="main-content" className={cx(layoutStyles, 'place-page')}>
          <section className="kl-stack">
            <h1>Site Administration</h1>
            <p className={cx(controlStyles, 'empty-ring-note')}>
              Administrator permissions are required to manage members, invite links, and agent tokens.
            </p>
            <div className="kl-cluster">
              {canSignIn && (
                <button
                  type="button"
                  className={cx(controlStyles, 'cta-btn-primary')}
                  onClick={() => {
                    setSignInOpen(true);
                  }}
                >
                  Sign in
                </button>
              )}
              <Link to="/" className={cx(controlStyles, 'pill-btn')}>
                Return to archive
              </Link>
            </div>
          </section>
        </main>
        <KinloomFooter />
        <SignInModal
          open={signInOpen}
          onClose={() => {
            setSignInOpen(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main id="main-content" className={cx(layoutStyles, 'place-page')}>
        <section className={cx(layoutStyles, 'wire-banner')} style={{ marginBottom: 18 }}>
          <div>
            <h1>Site Administration</h1>
            <p>
              Manage enrolled family members, create read-only invite links, and issue access keys for
              research helpers or archive backups.
            </p>
          </div>
          <div className={`${cx(atomStyles, 'folio-metrics')} ${cx(navStyles, 'admin-folio-num')}`}>
            <div>
              <strong translate="no">{users.length}</strong>{' '}
              {users.length === 1 ? 'enrolled member' : 'enrolled members'}
            </div>
            <div>
              <strong translate="no">{activeInviteCount}</strong>{' '}
              {activeInviteCount === 1 ? 'active invite' : 'active invites'}
            </div>
            <div>
              <strong translate="no">{activeTokenCount}</strong>{' '}
              {activeTokenCount === 1 ? 'active agent token' : 'active agent tokens'}
            </div>
          </div>
        </section>

        {error && (
          <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
            {error}
          </div>
        )}
        {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading administration records…</p>}

        <div
          ref={navSentinelRef}
          className={cx(navStyles, 'admin-nav-sentinel')}
          data-sticky-subbar-sentinel="true"
          aria-hidden="true"
        />
        <div
          ref={navBarRef}
          className={cx(navStyles, 'admin-nav-bar')}
          role="tablist"
          aria-label="Site administration sections"
          data-testid="admin-nav-tabs"
          data-stuck={isNavStuck ? 'true' : 'false'}
        >
          {ADMIN_TABS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            const badge =
              tab.id === 'access'
                ? String(users.length)
                : tab.id === 'updates' && siteUpdates?.available_release
                  ? `v${siteUpdates.available_release.version}`
                  : tab.id === 'plugins' && pluginSettings.length > 0
                    ? String(pluginSettings.length)
                    : null;
            return (
              <button
                key={tab.id}
                id={`admin-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`admin-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                className={cx(navStyles, selected ? 'admin-nav-tab is-active' : 'admin-nav-tab')}
                onClick={() => {
                  selectTab(tab.id);
                }}
                onKeyDown={(e) => {
                  handleTabKeyDown(e, idx);
                }}
              >
                <span>{tab.label}</span>
                {badge && (
                  <span
                    translate="no"
                    className={cx(
                      navStyles,
                      tab.id === 'updates' ? 'admin-nav-badge is-highlight' : 'admin-nav-badge'
                    )}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div
          id="admin-panel-access"
          role="tabpanel"
          aria-labelledby="admin-tab-access"
          className={cx(navStyles, 'admin-tab-panel')}
          hidden={activeTab !== 'access'}
        >
          <OnboardingChecklistCard surface="admin" />

          {!onboardingChecklistVisible && (
            <FirstRunChecklist
              hasInvites={invites.length > 0}
              hasAdditionalMembers={users.length > 1}
              onSelectTab={selectTab}
            />
          )}

          <MembersSection
            users={users}
            adminCount={adminCount}
            currentAdminEmail={currentAdminEmail}
            busyKey={busyKey}
            pendingConfirm={pendingConfirm}
            onSetPendingConfirm={setPendingConfirm}
            onToggleRole={handleToggleRole}
          />

          <InvitesSection
            invites={invites}
            inviteLabel={inviteLabel}
            inviteDays={inviteDays}
            createdInviteUrl={createdInviteUrl}
            busyKey={busyKey}
            copiedKey={copiedKey}
            pendingConfirm={pendingConfirm}
            onInviteLabelChange={setInviteLabel}
            onInviteDaysChange={setInviteDays}
            onCreateInvite={handleCreateInvite}
            onDismissCreatedInvite={() => {
              setCreatedInviteUrl(null);
            }}
            onCopyText={copyText}
            onSetPendingConfirm={setPendingConfirm}
            onRevokeInvite={handleRevokeInvite}
          />

          <AgentTokensSection
            tokens={tokens}
            tokenLabel={tokenLabel}
            tokenScope={tokenScope}
            revealedSecret={revealedSecret}
            copiedSecret={copiedSecret}
            copiedKey={copiedKey}
            busyKey={busyKey}
            pendingConfirm={pendingConfirm}
            onTokenLabelChange={setTokenLabel}
            onTokenScopeChange={setTokenScope}
            onCreateToken={handleCreateToken}
            onCopyText={copyText}
            onCopySecret={() => {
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
            }}
            onDismissSecret={() => {
              setRevealedSecret(null);
            }}
            onSetPendingConfirm={setPendingConfirm}
            onRevokeToken={handleRevokeToken}
          />
        </div>

        <AdminSettingsShell
          activeTab={activeTab}
          diagnostics={diagnostics}
          diagnosticsLoading={diagnosticsLoading}
          diagnosticsError={diagnosticsError}
          diagnosticsSupported={diagnosticsSupported}
          onRefreshDiagnostics={loadDiagnostics}
          changelogs={changelogs}
          changelogsLoading={changelogsLoading}
          changelogsError={changelogsError}
          changelogsSupported={changelogsSupported}
          onRefreshChangelogs={loadChangelogs}
          changelogKindFilter={changelogKindFilter}
          changelogModuleFilter={changelogModuleFilter}
          changelogCategoryFilter={changelogCategoryFilter}
          onChangelogKindChange={handleChangelogKindChange}
          onChangelogModuleChange={handleChangelogModuleChange}
          onChangelogCategoryChange={handleChangelogCategoryChange}
          docs={docs}
          docsLoading={docsLoading}
          docsError={docsError}
          docsSupported={docsSupported}
          onRefreshDocs={loadDocs}
          docsSelectedId={docsSelectedId}
          docsKindFilter={docsKindFilter}
          docsQuery={docsQuery}
          onDocsSelectId={handleDocsSelectId}
          onDocsKindChange={handleDocsKindChange}
          onDocsQueryChange={handleDocsQueryChange}
          pluginSettings={pluginSettings}
          pluginSettingsLoading={pluginSettingsLoading}
          pluginSettingsError={pluginSettingsError}
          pluginSettingsSupported={pluginSettingsSupported}
          onRefreshPluginSettings={loadPluginSettings}
          onUpdatePluginSettings={handleUpdatePluginSettings}
          siteUpdates={siteUpdates}
          siteUpdatesLoading={siteUpdatesLoading}
          siteUpdatesError={siteUpdatesError}
          siteUpdatesSupported={siteUpdatesSupported}
          onCheckSiteUpdates={handleCheckSiteUpdates}
          onUpdateSiteUpdatePolicy={handleUpdateSiteUpdatePolicy}
          onApplySiteUpdate={handleApplySiteUpdate}
          onRollbackSiteUpdate={handleRollbackSiteUpdate}
          extraPanels={extraSettingsPanels}
        />
      </main>
      <KinloomFooter />
    </div>
  );
};
