import type React from 'react';
import { Link } from 'react-router-dom';
import { preloadRouteChunk } from '../../browser/routePreload.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { isPluginNavRouteActive } from '../../lib/pluginNav.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { PluginSlot, type useKinloomPlugins } from '../../plugins/PluginContext.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { CaretDownIcon } from './TopBarIcons.js';

export type VisiblePluginNavRoute = ReturnType<typeof useKinloomPlugins>['routes'][number];

const NavPillLink: React.FC<{
  readonly to: string;
  readonly label: string;
  readonly active: boolean;
  readonly desktopOnly?: boolean;
}> = ({ to, label, active, desktopOnly = false }) => {
  const handleIntent = (): void => {
    preloadRouteChunk(to);
  };
  return (
    <Link
      to={to}
      data-label={label}
      className={cx(
        topBarStyles,
        `nav-pill${desktopOnly ? ' nav-pill-desktop-only' : ''} ${active ? 'active' : ''}`
      )}
      aria-current={active ? 'page' : undefined}
      onPointerDown={handleIntent}
      onMouseEnter={handleIntent}
      onFocus={handleIntent}
    >
      {label}
    </Link>
  );
};

interface MoreMenuEntry {
  readonly key: string;
  readonly to: string;
  readonly label: string;
  readonly active: boolean;
  readonly badgeCount?: number | undefined;
  readonly icon?: React.ReactNode;
}

function buildMoreMenuEntries(
  pathname: string,
  navPluginRoutes: readonly VisiblePluginNavRoute[],
  canViewRevisions: boolean,
  canViewResearchQueue: boolean,
  openResearchCount: number | null
): readonly MoreMenuEntry[] {
  const entries: MoreMenuEntry[] = [];
  entries.push({
    key: 'kinship',
    to: '/kinship',
    label: KINLOOM_VOCABULARY.nav.kinship,
    active: pathname === '/kinship',
  });
  for (const route of navPluginRoutes) {
    entries.push({
      key: `more:${route.pluginId}:${route.path}`,
      to: route.path,
      label: route.navLabel ?? route.path,
      active: isPluginNavRouteActive(route, pathname),
      icon: route.navIcon,
    });
  }
  if (canViewResearchQueue) {
    entries.push({
      key: 'research',
      to: '/research',
      label: KINLOOM_VOCABULARY.nav.researchQueue,
      active: pathname === '/research',
      ...(openResearchCount !== null && openResearchCount > 0 ? { badgeCount: openResearchCount } : {}),
    });
  }
  if (canViewRevisions) {
    entries.push({
      key: 'changes',
      to: '/changes',
      label: KINLOOM_VOCABULARY.nav.recentChanges,
      active: pathname === '/changes',
    });
  }
  return entries;
}

const MoreMenuLink: React.FC<{
  readonly entry: MoreMenuEntry;
  readonly onCloseMore: () => void;
}> = ({ entry, onCloseMore }) => {
  const handleIntent = (): void => {
    preloadRouteChunk(entry.to);
  };
  return (
    <li>
      <Link
        to={entry.to}
        className={joinClasses(cx(wikiChromeStyles, 'topbar-account-item'), entry.active ? 'active' : '')}
        aria-current={entry.active ? 'page' : undefined}
        onPointerDown={handleIntent}
        onMouseEnter={handleIntent}
        onFocus={handleIntent}
        onClick={onCloseMore}
      >
        {entry.icon && (
          <span className={cx(topBarStyles, 'nav-pill-icon')} aria-hidden="true">
            {entry.icon}
          </span>
        )}
        <span>{entry.label}</span>
        {entry.badgeCount !== undefined && entry.badgeCount > 0 && (
          <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>{entry.badgeCount}</span>
        )}
      </Link>
    </li>
  );
};

const TopBarMoreMenu: React.FC<{
  readonly pathname: string;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly canViewRevisions?: boolean;
  readonly canViewResearchQueue?: boolean;
  readonly openResearchCount?: number | null;
  readonly moreOpen: boolean;
  readonly moreMenuId: string;
  readonly moreMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly moreTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly moreDropdownRef: React.RefObject<HTMLDivElement | null>;
  readonly onToggleMore: () => void;
  readonly onCloseMore: () => void;
}> = ({
  pathname,
  navPluginRoutes,
  canViewRevisions = false,
  canViewResearchQueue = false,
  openResearchCount = null,
  moreOpen,
  moreMenuId,
  moreMenuRef,
  moreTriggerRef,
  moreDropdownRef,
  onToggleMore,
  onCloseMore,
}) => {
  const entries = buildMoreMenuEntries(
    pathname,
    navPluginRoutes,
    canViewRevisions,
    canViewResearchQueue,
    openResearchCount
  );
  const isMoreNavActive = entries.some((entry) => entry.active);

  return (
    <div className={cx(topBarStyles, 'topbar-more-wrap nav-pill-desktop-only')} ref={moreMenuRef}>
      <button
        ref={moreTriggerRef}
        type="button"
        className={cx(topBarStyles, `nav-pill nav-more-btn ${isMoreNavActive || moreOpen ? 'active' : ''}`)}
        aria-expanded={moreOpen}
        aria-controls={moreMenuId}
        aria-label="More archive sections"
        onClick={onToggleMore}
      >
        <span>More</span>
        <CaretDownIcon className={cx(topBarStyles, 'topbar-more-caret')} />
      </button>
      {moreOpen && (
        <div
          id={moreMenuId}
          ref={moreDropdownRef}
          className={joinClasses(
            cx(wikiChromeStyles, 'topbar-account-menu'),
            cx(topBarStyles, 'topbar-disclosure-panel topbar-more-menu')
          )}
          role="region"
          aria-label="More archive sections"
        >
          <ul className={cx(topBarStyles, 'topbar-disclosure-list')}>
            {entries.map((entry) => (
              <MoreMenuLink key={entry.key} entry={entry} onCloseMore={onCloseMore} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export interface TopBarPrimaryNavProps {
  readonly siteTitle: string;
  readonly pathname: string;
  readonly isCompactDesktop?: boolean;
  readonly canViewRevisions?: boolean;
  readonly canViewResearchQueue?: boolean;
  readonly openResearchCount?: number | null;
  readonly navLinksRef: React.RefObject<HTMLElement | null>;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly moreOpen: boolean;
  readonly moreMenuId: string;
  readonly moreMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly moreTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly moreDropdownRef: React.RefObject<HTMLDivElement | null>;
  readonly onToggleMore: () => void;
  readonly onCloseMore: () => void;
}

export const TopBarPrimaryNav: React.FC<TopBarPrimaryNavProps> = ({
  siteTitle,
  pathname,
  isCompactDesktop = false,
  canViewRevisions = false,
  canViewResearchQueue = false,
  openResearchCount = null,
  navLinksRef,
  navPluginRoutes,
  moreOpen,
  moreMenuId,
  moreMenuRef,
  moreTriggerRef,
  moreDropdownRef,
  onToggleMore,
  onCloseMore,
}) => {
  const showMoreMenu = isCompactDesktop || navPluginRoutes.length > 0;
  return (
    <div className={cx(topBarStyles, 'topbar-left')}>
      <Link to="/" className={cx(topBarStyles, 'brand-link')}>
        {siteTitle}
      </Link>

      <nav ref={navLinksRef} className={cx(topBarStyles, 'nav-links')} aria-label="Primary">
        <NavPillLink
          to="/"
          label={KINLOOM_VOCABULARY.nav.people}
          active={pathname === '/' || pathname.startsWith('/person/')}
        />
        <NavPillLink
          to="/places"
          label={KINLOOM_VOCABULARY.nav.places}
          active={pathname === '/places' || pathname.startsWith('/place/')}
        />
        <NavPillLink
          to="/evidence"
          label={KINLOOM_VOCABULARY.nav.evidence}
          active={pathname === '/evidence' || pathname.startsWith('/evidence/')}
          desktopOnly
        />
        <span className={cx(topBarStyles, 'nav-divider nav-pill-desktop-only')} aria-hidden="true" />

        <NavPillLink to="/time" label={KINLOOM_VOCABULARY.nav.time} active={pathname === '/time'} />
        <NavPillLink to="/tree" label={KINLOOM_VOCABULARY.nav.tree} active={pathname === '/tree'} />
        <NavPillLink to="/map" label={KINLOOM_VOCABULARY.nav.map} active={pathname === '/map'} />

        {showMoreMenu ? (
          <TopBarMoreMenu
            pathname={pathname}
            navPluginRoutes={navPluginRoutes}
            canViewRevisions={canViewRevisions}
            canViewResearchQueue={canViewResearchQueue}
            openResearchCount={openResearchCount}
            moreOpen={moreOpen}
            moreMenuId={moreMenuId}
            moreMenuRef={moreMenuRef}
            moreTriggerRef={moreTriggerRef}
            moreDropdownRef={moreDropdownRef}
            onToggleMore={onToggleMore}
            onCloseMore={onCloseMore}
          />
        ) : (
          <NavPillLink
            to="/kinship"
            label={KINLOOM_VOCABULARY.nav.kinship}
            active={pathname === '/kinship'}
            desktopOnly
          />
        )}
        {canViewResearchQueue && !showMoreMenu && (
          <Link
            to="/research"
            data-label={KINLOOM_VOCABULARY.nav.researchQueue}
            className={cx(
              topBarStyles,
              `nav-pill nav-pill-desktop-only ${pathname === '/research' ? 'active' : ''}`
            )}
            aria-current={pathname === '/research' ? 'page' : undefined}
          >
            <span>{KINLOOM_VOCABULARY.nav.researchQueue}</span>
            {openResearchCount !== null && openResearchCount > 0 && (
              <span className={cx(wikiChromeStyles, 'wiki-role-chip')} style={{ marginLeft: 6 }}>
                {openResearchCount}
              </span>
            )}
          </Link>
        )}
        <PluginSlot name="topBarNav" className={cx(topBarStyles, 'topbar-nav-plugin-slot')} />
      </nav>
    </div>
  );
};
