import type React from 'react';
import { Link } from 'react-router-dom';
import type { ArchiveCapabilities } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { isPluginNavRouteActive } from '../../lib/pluginNav.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import type { VisiblePluginNavRoute } from './TopBarPrimaryNav.js';

export const AccountMobileNavItems: React.FC<{
  readonly pathname: string;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly onOpenSources: () => void;
  readonly onCloseAccount: () => void;
}> = ({ pathname, navPluginRoutes, onOpenSources, onCloseAccount }) => {
  const isEvidenceActive = pathname === '/evidence' || pathname.startsWith('/evidence/');
  return (
    <>
      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenSources}>
          {KINLOOM_VOCABULARY.nav.sourceReader}
        </button>
      </li>

      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <Link
          to="/evidence"
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-item'),
            isEvidenceActive ? 'active' : ''
          )}
          aria-current={isEvidenceActive ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.evidenceFull}
        </Link>
      </li>

      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <Link
          to="/kinship"
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-item'),
            pathname === '/kinship' ? 'active' : ''
          )}
          aria-current={pathname === '/kinship' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.kinshipFull}
        </Link>
      </li>

      {navPluginRoutes.map((route) => {
        const isActive = isPluginNavRouteActive(route, pathname);
        return (
          <li
            key={`mobile:${route.pluginId}:${route.path}`}
            className={cx(topBarStyles, 'topbar-account-item-mobile-only')}
          >
            <Link
              to={route.path}
              className={joinClasses(cx(wikiChromeStyles, 'topbar-account-item'), isActive ? 'active' : '')}
              aria-current={isActive ? 'page' : undefined}
              onClick={onCloseAccount}
            >
              {route.navIcon && (
                <span className={cx(topBarStyles, 'nav-pill-icon')} aria-hidden="true">
                  {route.navIcon}
                </span>
              )}
              <span>{route.navLabel}</span>
            </Link>
          </li>
        );
      })}

      <PluginSlot name="topBarMobileMenu" as="fragment" />
    </>
  );
};

export const MobileGuideMenuSection: React.FC<{
  readonly onOpenGuide: () => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
}> = ({ onOpenGuide, onOpenChecklist, onOpenShortcuts, onResetOnboarding }) => (
  <li className={cx(topBarStyles, 'topbar-account-item-mobile-only topbar-mobile-guide-li')}>
    <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
    <div className={cx(wikiChromeStyles, 'topbar-menu-group')} role="group" aria-label="Guide and help">
      <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
        Guide
      </div>
      <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenGuide}>
        {KINLOOM_VOCABULARY.onboarding.archiveGuide}
      </button>
      <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenChecklist}>
        {KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist}
      </button>
      <button
        type="button"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          cx(topBarStyles, 'topbar-shortcuts-item')
        )}
        onClick={onOpenShortcuts}
      >
        Keyboard Shortcuts
      </button>
      <details className={cx(topBarStyles, 'topbar-quiet-reset')}>
        <summary className={cx(topBarStyles, 'topbar-quiet-reset-summary')}>Reset progress</summary>
        <button
          type="button"
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-item'),
            cx(topBarStyles, 'topbar-quiet-secondary-item')
          )}
          onClick={onResetOnboarding}
        >
          Reset Tutorial &amp; Onboarding Progress
        </button>
      </details>
    </div>
  </li>
);

export const AccountAdminLinks: React.FC<{
  readonly pathname: string;
  readonly isSignedInMember: boolean;
  readonly capabilities: ArchiveCapabilities;
  readonly canViewResearchQueue: boolean;
  readonly openResearchCount: number | null;
  readonly onCloseAccount: () => void;
}> = ({
  pathname,
  isSignedInMember,
  capabilities,
  canViewResearchQueue,
  openResearchCount,
  onCloseAccount,
}) => (
  <>
    {canViewResearchQueue && (
      <li>
        <Link
          to="/research"
          className={cx(
            wikiChromeStyles,
            `topbar-account-item topbar-shortcut-switch ${pathname === '/research' ? 'active' : ''}`
          )}
          aria-current={pathname === '/research' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          <span>{KINLOOM_VOCABULARY.nav.researchQueue}</span>
          {openResearchCount !== null && openResearchCount > 0 && (
            <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>{openResearchCount}</span>
          )}
        </Link>
      </li>
    )}

    {isSignedInMember && capabilities.hasRevisionHistory && (
      <li>
        <Link
          to="/changes"
          className={cx(wikiChromeStyles, `topbar-account-item ${pathname === '/changes' ? 'active' : ''}`)}
          aria-current={pathname === '/changes' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.recentChanges}
        </Link>
      </li>
    )}

    {isSignedInMember && capabilities.canManageSite && (
      <li>
        <Link
          to="/admin"
          className={cx(wikiChromeStyles, `topbar-account-item ${pathname === '/admin' ? 'active' : ''}`)}
          aria-current={pathname === '/admin' ? 'page' : undefined}
          onClick={onCloseAccount}
        >
          {KINLOOM_VOCABULARY.nav.siteSettings}
        </Link>
      </li>
    )}
  </>
);
