import { type AdminDataSource, isInviteActive } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { KinloomFooter } from '../components/KinloomFooter.js';
import { OnboardingChecklistCard } from '../components/OnboardingChecklistCard.js';
import wikiPanelStyles from '../components/wiki/WikiPanels.module.css';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { cx } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';
import layoutStyles from '../styles/Layout.module.css';
import navStyles from './admin/AdminNavShell.module.css';
import { AdminBanner, AdminNavTabs, AdminUnauthorizedView } from './admin/AdminNavTabs.js';
import { AdminSettingsShell } from './admin/AdminSettingsShell.js';
import { AgentTokensSection } from './admin/AgentTokensSection.js';
import { InvitesSection } from './admin/InvitesSection.js';
import { MembersSection } from './admin/MembersSection.js';
import { useAdminAccessData } from './admin/useAdminAccessData.js';
import { useAdminNavigation } from './admin/useAdminNavigation.js';
import { useAdminSystemData } from './admin/useAdminSystemData.js';

export type AdminApiClient = AdminDataSource;

export interface AdminPageProps {
  adminClient?: AdminDataSource;
  extraSettingsPanels?: React.ReactNode;
}

export const AdminPage: React.FC<AdminPageProps> = ({ adminClient, extraSettingsPanels }) => {
  const { baseUrl, session, dataSource, adminDataSource, capabilities, authProviders } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const recordOnboardingSignal = onboarding?.recordSignal;
  const client: AdminDataSource | null = adminClient ?? adminDataSource ?? dataSource.admin ?? null;
  const emailConfigured = capabilities.canSendEmail ?? authProviders.magicLink;

  const [signInOpen, setSignInOpen] = useState(false);

  const nav = useAdminNavigation();
  const access = useAdminAccessData({
    client,
    canManageSite: capabilities.canManageSite,
    activeTab: nav.activeTab,
    baseUrl,
    emailConfigured,
    recordOnboardingSignal,
  });
  const system = useAdminSystemData({
    client,
    canManageSite: capabilities.canManageSite,
    activeTab: nav.activeTab,
    recordOnboardingSignal,
  });

  if (!capabilities.canManageSite) {
    const canSignIn = !session?.authenticated || session.principal_kind === 'invite_viewer';
    return (
      <AdminUnauthorizedView
        canSignIn={canSignIn}
        signInOpen={signInOpen}
        onOpenSignIn={() => setSignInOpen(true)}
        onCloseSignIn={() => setSignInOpen(false)}
      />
    );
  }

  const adminCount = access.users.filter((u) => u.role === 'admin').length;
  const currentAdminEmail = session?.email?.toLowerCase() ?? null;
  const nowIso = new Date().toISOString();
  const activeInviteCount = access.invites.filter((i) => isInviteActive(i, nowIso)).length;
  const activeTokenCount = access.tokens.filter((t) => !t.revoked_at).length;

  return (
    <div className={cx(layoutStyles, 'page-shell')}>
      <ExplorerTopBar />
      <main id="main-content" className={cx(layoutStyles, 'place-page')}>
        <AdminBanner
          userCount={access.users.length}
          activeInviteCount={activeInviteCount}
          activeTokenCount={activeTokenCount}
        />

        {access.error && (
          <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
            {access.error}
          </div>
        )}
        {access.loading && (
          <p className={cx(controlStyles, 'empty-ring-note')}>Loading administration records…</p>
        )}

        <OnboardingChecklistCard surface="admin" />

        <AdminNavTabs
          activeTab={nav.activeTab}
          isNavStuck={nav.isNavStuck}
          navSentinelRef={nav.navSentinelRef}
          navBarRef={nav.navBarRef}
          userCount={access.users.length}
          availableReleaseVersion={system.siteUpdates?.available_release?.version ?? null}
          pluginCount={system.pluginSettings.length}
          onSelectTab={nav.selectTab}
          onTabKeyDown={nav.handleTabKeyDown}
        />

        <div
          id="admin-panel-access"
          role="tabpanel"
          aria-labelledby="admin-tab-access"
          className={cx(navStyles, 'admin-tab-panel')}
          hidden={nav.activeTab !== 'access'}
        >
          <MembersSection
            users={access.users}
            adminCount={adminCount}
            currentAdminEmail={currentAdminEmail}
            busyKey={access.busyKey}
            pendingConfirm={access.pendingConfirm}
            onSetPendingConfirm={access.setPendingConfirm}
            onToggleRole={access.handleToggleRole}
            onUpdateRole={access.handleUpdateRole}
            canCreateUser={access.canCreateUser}
            emailConfigured={emailConfigured}
            newMemberEmail={access.newMemberEmail}
            newMemberName={access.newMemberName}
            newMemberRole={access.newMemberRole}
            sendWelcomeEmail={access.sendWelcomeEmail}
            memberNotice={access.memberNotice}
            onNewMemberEmailChange={access.setNewMemberEmail}
            onNewMemberNameChange={access.setNewMemberName}
            onNewMemberRoleChange={access.setNewMemberRole}
            onSendWelcomeEmailChange={access.setSendWelcomeEmail}
            onDismissMemberNotice={() => {
              access.setMemberNotice(null);
            }}
            onCreateUser={access.handleCreateUser}
          />

          <InvitesSection
            invites={access.invites}
            baseUrl={baseUrl}
            inviteLabel={access.inviteLabel}
            inviteDays={access.inviteDays}
            inviteRecipientEmail={access.inviteRecipientEmail}
            createdInviteUrl={access.createdInviteUrl}
            inviteNotice={access.inviteNotice}
            emailConfigured={emailConfigured}
            busyKey={access.busyKey}
            copiedKey={access.copiedKey}
            pendingConfirm={access.pendingConfirm}
            onInviteLabelChange={access.setInviteLabel}
            onInviteDaysChange={access.setInviteDays}
            onInviteRecipientEmailChange={access.setInviteRecipientEmail}
            onCreateInvite={access.handleCreateInvite}
            onSendInviteEmail={access.canSendInviteEmail ? access.handleSendInviteEmail : undefined}
            onDismissCreatedInvite={() => {
              access.setCreatedInviteUrl(null);
            }}
            onDismissInviteNotice={() => {
              access.setInviteNotice(null);
            }}
            onCopyText={access.copyText}
            onSetPendingConfirm={access.setPendingConfirm}
            onRevokeInvite={access.handleRevokeInvite}
          />

          <AgentTokensSection
            tokens={access.tokens}
            tokenLabel={access.tokenLabel}
            tokenScope={access.tokenScope}
            revealedSecret={access.revealedSecret}
            copiedSecret={access.copiedSecret}
            copiedKey={access.copiedKey}
            busyKey={access.busyKey}
            pendingConfirm={access.pendingConfirm}
            onTokenLabelChange={access.setTokenLabel}
            onTokenScopeChange={access.setTokenScope}
            onCreateToken={access.handleCreateToken}
            onCopyText={access.copyText}
            onCopySecret={access.handleCopySecret}
            onDismissSecret={() => {
              access.setRevealedSecret(null);
            }}
            onSetPendingConfirm={access.setPendingConfirm}
            onRevokeToken={access.handleRevokeToken}
          />
        </div>

        <AdminSettingsShell
          activeTab={nav.activeTab}
          diagnostics={system.diagnostics}
          diagnosticsLoading={system.diagnosticsLoading}
          diagnosticsError={system.diagnosticsError}
          diagnosticsSupported={system.diagnosticsSupported}
          onRefreshDiagnostics={system.loadDiagnostics}
          changelogs={system.changelogs}
          changelogsLoading={system.changelogsLoading}
          changelogsError={system.changelogsError}
          changelogsSupported={system.changelogsSupported}
          onRefreshChangelogs={system.loadChangelogs}
          changelogKindFilter={nav.changelogKindFilter}
          changelogModuleFilter={nav.changelogModuleFilter}
          changelogCategoryFilter={nav.changelogCategoryFilter}
          onChangelogKindChange={nav.handleChangelogKindChange}
          onChangelogModuleChange={nav.handleChangelogModuleChange}
          onChangelogCategoryChange={nav.handleChangelogCategoryChange}
          docs={system.docs}
          docsLoading={system.docsLoading}
          docsError={system.docsError}
          docsSupported={system.docsSupported}
          onRefreshDocs={system.loadDocs}
          docsSelectedId={nav.docsSelectedId}
          docsKindFilter={nav.docsKindFilter}
          docsQuery={nav.docsQuery}
          onDocsSelectId={nav.handleDocsSelectId}
          onDocsKindChange={nav.handleDocsKindChange}
          onDocsQueryChange={nav.handleDocsQueryChange}
          pluginSettings={system.pluginSettings}
          pluginSettingsLoading={system.pluginSettingsLoading}
          pluginSettingsError={system.pluginSettingsError}
          pluginSettingsSupported={system.pluginSettingsSupported}
          onRefreshPluginSettings={system.loadPluginSettings}
          onUpdatePluginSettings={system.handleUpdatePluginSettings}
          siteUpdates={system.siteUpdates}
          siteUpdatesLoading={system.siteUpdatesLoading}
          siteUpdatesError={system.siteUpdatesError}
          siteUpdatesSupported={system.siteUpdatesSupported}
          onCheckSiteUpdates={system.handleCheckSiteUpdates}
          onUpdateSiteUpdatePolicy={system.handleUpdateSiteUpdatePolicy}
          onApplySiteUpdate={system.handleApplySiteUpdate}
          onRollbackSiteUpdate={system.handleRollbackSiteUpdate}
          extraPanels={extraSettingsPanels}
        />
      </main>
      <KinloomFooter />
    </div>
  );
};
