import type React from 'react';
import { Link } from 'react-router-dom';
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
}> = ({ to, label, active, desktopOnly = false }) => (
  <Link
    to={to}
    data-label={label}
    className={cx(
      topBarStyles,
      `nav-pill${desktopOnly ? ' nav-pill-desktop-only' : ''} ${active ? 'active' : ''}`
    )}
    aria-current={active ? 'page' : undefined}
  >
    {label}
  </Link>
);

const TopBarMoreMenu: React.FC<{
  readonly pathname: string;
  readonly navPluginRoutes: readonly VisiblePluginNavRoute[];
  readonly canViewRevisions?: boolean;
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
  moreOpen,
  moreMenuId,
  moreMenuRef,
  moreTriggerRef,
  moreDropdownRef,
  onToggleMore,
  onCloseMore,
}) => {
  const isMoreNavActive =
    pathname === '/kinship' ||
    pathname === '/changes' ||
    navPluginRoutes.some((route) => isPluginNavRouteActive(route, pathname));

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
            <li>
              <Link
                to="/kinship"
                className={joinClasses(
                  cx(wikiChromeStyles, 'topbar-account-item'),
                  pathname === '/kinship' ? 'active' : ''
                )}
                aria-current={pathname === '/kinship' ? 'page' : undefined}
                onClick={onCloseMore}
              >
                {KINLOOM_VOCABULARY.nav.kinship}
              </Link>
            </li>
            {navPluginRoutes.map((route) => {
              const isActive = isPluginNavRouteActive(route, pathname);
              return (
                <li key={`more:${route.pluginId}:${route.path}`}>
                  <Link
                    to={route.path}
                    className={joinClasses(
                      cx(wikiChromeStyles, 'topbar-account-item'),
                      isActive ? 'active' : ''
                    )}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={onCloseMore}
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
            {canViewRevisions && (
              <li>
                <Link
                  to="/changes"
                  className={joinClasses(
                    cx(wikiChromeStyles, 'topbar-account-item'),
                    pathname === '/changes' ? 'active' : ''
                  )}
                  aria-current={pathname === '/changes' ? 'page' : undefined}
                  onClick={onCloseMore}
                >
                  {KINLOOM_VOCABULARY.nav.recentChanges}
                </Link>
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
};

export interface TopBarPrimaryNavProps {
  readonly siteTitle: string;
  readonly pathname: string;
  readonly canViewRevisions?: boolean;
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
  canViewRevisions = false,
  navLinksRef,
  navPluginRoutes,
  moreOpen,
  moreMenuId,
  moreMenuRef,
  moreTriggerRef,
  moreDropdownRef,
  onToggleMore,
  onCloseMore,
}) => (
  <div className={cx(topBarStyles, 'topbar-left')}>
    <Link to="/" className={cx(topBarStyles, 'brand-link')} title={siteTitle}>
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
        active={pathname === '/evidence'}
        desktopOnly
      />

      <span className={cx(topBarStyles, 'nav-divider nav-pill-desktop-only')} aria-hidden="true" />

      <NavPillLink to="/time" label={KINLOOM_VOCABULARY.nav.time} active={pathname === '/time'} />
      <NavPillLink to="/tree" label={KINLOOM_VOCABULARY.nav.tree} active={pathname === '/tree'} />
      <NavPillLink to="/map" label={KINLOOM_VOCABULARY.nav.map} active={pathname === '/map'} />

      {navPluginRoutes.length > 0 ? (
        <TopBarMoreMenu
          pathname={pathname}
          navPluginRoutes={navPluginRoutes}
          canViewRevisions={canViewRevisions}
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
      <PluginSlot name="topBarNav" className={cx(topBarStyles, 'topbar-nav-plugin-slot')} />
    </nav>
  </div>
);
