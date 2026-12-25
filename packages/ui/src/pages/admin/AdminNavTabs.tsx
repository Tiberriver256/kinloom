import type React from 'react';
import { Suspense } from 'react';
import { Link } from 'react-router-dom';
import atomStyles from '../../components/Atoms.module.css';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { KinloomFooter } from '../../components/KinloomFooter.js';
import { lazyImport } from '../../components/lazyImport.js';
import { useStickySubbarOffset } from '../../hooks/useStickySubbarOffset.js';
import { cx } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import navStyles from './AdminNavShell.module.css';
import type { AdminSectionTabId } from './AdminSettingsShell.js';
import { ADMIN_TABS } from './useAdminNavigation.js';

const LazySignInModal = lazyImport(async () => {
  const module = await import('../../components/wiki/SignInModal.js');
  return { default: module.SignInModal };
});

export interface AdminBannerProps {
  readonly userCount: number;
  readonly activeInviteCount: number;
  readonly activeTokenCount: number;
}

export const AdminBanner: React.FC<AdminBannerProps> = ({
  userCount,
  activeInviteCount,
  activeTokenCount,
}) => (
  <section className={cx(layoutStyles, 'wire-banner')} style={{ marginBottom: 18 }}>
    <div>
      <h1>Site Administration</h1>
      <p>
        Manage enrolled family members, create read-only invite links, and issue access tokens for research
        helpers or archive backups.
      </p>
    </div>
    <div className={`${cx(atomStyles, 'folio-metrics')} ${cx(navStyles, 'admin-folio-num')}`}>
      <div>
        <strong translate="no">{userCount}</strong> {userCount === 1 ? 'enrolled member' : 'enrolled members'}
      </div>
      <div>
        <strong translate="no">{activeInviteCount}</strong>{' '}
        {activeInviteCount === 1 ? 'active invite' : 'active invites'}
      </div>
      <div>
        <strong translate="no">{activeTokenCount}</strong>{' '}
        {activeTokenCount === 1 ? 'active access token' : 'active access tokens'}
      </div>
    </div>
  </section>
);

export interface AdminUnauthorizedViewProps {
  readonly canSignIn: boolean;
  readonly signInOpen: boolean;
  readonly onOpenSignIn: () => void;
  readonly onCloseSignIn: () => void;
}

export const AdminUnauthorizedView: React.FC<AdminUnauthorizedViewProps> = ({
  canSignIn,
  signInOpen,
  onOpenSignIn,
  onCloseSignIn,
}) => (
  <div className={cx(layoutStyles, 'page-shell')}>
    <ExplorerTopBar />
    <main id="main-content" className={cx(layoutStyles, 'place-page')}>
      <section className="kl-stack">
        <h1>Site Administration</h1>
        <p className={cx(controlStyles, 'empty-ring-note')}>
          Administrator permissions are required to manage members, invite links, and access tokens.
        </p>
        <div className="kl-cluster">
          {canSignIn && (
            <button type="button" className={cx(controlStyles, 'cta-btn-primary')} onClick={onOpenSignIn}>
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
    {signInOpen && (
      <Suspense fallback={null}>
        <LazySignInModal open={signInOpen} onClose={onCloseSignIn} />
      </Suspense>
    )}
  </div>
);

function getTabBadge(
  tabId: AdminSectionTabId,
  userCount: number,
  availableReleaseVersion: string | null,
  pluginCount: number
): string | null {
  if (tabId === 'access') {
    return String(userCount);
  }
  if (tabId === 'updates' && availableReleaseVersion) {
    return `v${availableReleaseVersion}`;
  }
  if (tabId === 'plugins' && pluginCount > 0) {
    return String(pluginCount);
  }
  return null;
}

export interface AdminNavTabsProps {
  readonly activeTab: AdminSectionTabId;
  readonly isNavStuck: boolean;
  readonly navSentinelRef: React.RefObject<HTMLDivElement | null>;
  readonly navBarRef: React.RefObject<HTMLDivElement | null>;
  readonly userCount: number;
  readonly availableReleaseVersion: string | null;
  readonly pluginCount: number;
  readonly onSelectTab: (nextTab: AdminSectionTabId) => void;
  readonly onTabKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) => void;
}

export const AdminNavTabs: React.FC<AdminNavTabsProps> = ({
  activeTab,
  isNavStuck,
  navSentinelRef,
  navBarRef,
  userCount,
  availableReleaseVersion,
  pluginCount,
  onSelectTab,
  onTabKeyDown,
}) => {
  useStickySubbarOffset(navBarRef);

  return (
    <>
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
          const badge = getTabBadge(tab.id, userCount, availableReleaseVersion, pluginCount);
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
                onSelectTab(tab.id);
              }}
              onKeyDown={(e) => {
                onTabKeyDown(e, idx);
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
    </>
  );
};
