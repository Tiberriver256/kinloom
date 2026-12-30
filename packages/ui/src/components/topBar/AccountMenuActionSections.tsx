import type { Person } from '@kinloom/core';
import type React from 'react';
import { useMemo, useState } from 'react';
import type { ArchiveSession } from '../../context/ArchiveDataContext.js';
import { useOptionalViewerPerspective } from '../../context/ViewerPerspectiveContext.js';
import type { PwaInstallMode } from '../../hooks/usePwaInstallPrompt.js';
import { cx } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import perspectiveStyles from './AccountMenuActionSections.module.css';
import { CalendarIcon, InstallAppIcon, PodcastIcon, ShareIcon } from './TopBarIcons.js';

const MAX_VISIBLE_PERSPECTIVE_OPTIONS = 25;
const EMPTY_PERSPECTIVE_PEOPLE: readonly Person[] = [];

function matchesPerspectiveQuery(person: Person, query: string): boolean {
  if (!query) {
    return true;
  }
  if (person.full_name.toLowerCase().includes(query)) {
    return true;
  }
  if (person.alt_names.some((alt) => alt.toLowerCase().includes(query))) {
    return true;
  }
  return !person.is_living && person.birth_year !== null && String(person.birth_year).includes(query);
}

function formatPerspectiveYears(person: Person): string | null {
  if (person.is_living || (person.birth_year === null && person.death_year === null)) {
    return null;
  }
  return `${person.birth_year ?? '?'}–${person.death_year ?? '?'}`;
}

export const AccountViewerPerspectiveSection: React.FC<{
  readonly onCloseAccount: () => void;
}> = ({ onCloseAccount }) => {
  const perspective = useOptionalViewerPerspective();
  const [filterText, setFilterText] = useState('');

  const selectablePeople = perspective?.selectablePeople ?? EMPTY_PERSPECTIVE_PEOPLE;
  const normalizedQuery = filterText.trim().toLowerCase();
  const matchedPeople = useMemo(
    () => selectablePeople.filter((person) => matchesPerspectiveQuery(person, normalizedQuery)),
    [selectablePeople, normalizedQuery]
  );

  if (!perspective || selectablePeople.length === 0) {
    return null;
  }

  const visiblePeople = matchedPeople.slice(0, MAX_VISIBLE_PERSPECTIVE_OPTIONS);
  const hiddenCount = Math.max(0, matchedPeople.length - visiblePeople.length);

  return (
    <li>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <details
        className={cx(perspectiveStyles, 'topbar-perspective-details')}
        data-testid="account-menu-viewer-perspective"
      >
        <summary className={cx(perspectiveStyles, 'topbar-perspective-summary')}>
          <span className={cx(perspectiveStyles, 'topbar-perspective-summary-label')}>
            {perspective.viewerPerson ? (
              <>
                View as:{' '}
                <span className={cx(perspectiveStyles, 'topbar-perspective-summary-badge')}>
                  {perspective.viewerPerson.full_name}
                </span>
              </>
            ) : (
              'View archive as…'
            )}
          </span>
          <span className={cx(perspectiveStyles, 'topbar-perspective-chevron')} aria-hidden="true">
            ▸
          </span>
        </summary>

        <div className={cx(perspectiveStyles, 'topbar-perspective-panel')}>
          {perspective.viewerPerson && (
            <div className={cx(perspectiveStyles, 'topbar-perspective-active-row')}>
              <span>Active perspective</span>
              <button
                type="button"
                className={cx(perspectiveStyles, 'topbar-perspective-reset-btn')}
                data-testid="viewer-perspective-reset"
                onClick={() => {
                  perspective.clearViewerPerson();
                  setFilterText('');
                }}
              >
                Reset
              </button>
            </div>
          )}

          <input
            type="search"
            spellCheck={false}
            className={cx(perspectiveStyles, 'topbar-perspective-input')}
            placeholder="Filter relatives…"
            aria-label="Filter relatives for archive perspective"
            value={filterText}
            onChange={(e) => {
              setFilterText(e.target.value);
            }}
          />

          {visiblePeople.length === 0 ? (
            <p className={cx(perspectiveStyles, 'topbar-perspective-empty')}>No matching relatives.</p>
          ) : (
            <ul
              className={cx(perspectiveStyles, 'topbar-perspective-list')}
              aria-label="Select archive perspective person"
            >
              {visiblePeople.map((person) => {
                const isSelected = perspective.viewerPersonId === person.id;
                const years = formatPerspectiveYears(person);
                return (
                  <li key={person.id}>
                    <button
                      type="button"
                      className={cx(
                        perspectiveStyles,
                        `topbar-perspective-option${isSelected ? ' is-active' : ''}`
                      )}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => {
                        perspective.setViewerPersonId(person.id);
                        setFilterText('');
                        onCloseAccount();
                      }}
                    >
                      <span>{person.full_name}</span>
                      {years && (
                        <span className={cx(perspectiveStyles, 'topbar-perspective-option-years')}>
                          {years}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {hiddenCount > 0 && (
            <p className={cx(perspectiveStyles, 'topbar-perspective-more-hint')}>
              Enter a name to narrow {hiddenCount} more relatives.
            </p>
          )}
        </div>
      </details>
    </li>
  );
};

export const AccountMenuHeader: React.FC<{
  readonly isSignedInMember: boolean;
  readonly isInviteViewer: boolean;
  readonly memberLabel: string;
  readonly session: ArchiveSession | null;
}> = ({ isSignedInMember, isInviteViewer, memberLabel, session }) => {
  if (isSignedInMember) {
    return (
      <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
        <strong>{memberLabel}</strong>
        <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>
          {session?.role === 'admin' ? 'Admin' : session?.role === 'viewer' ? 'Viewer' : 'Editor'}
        </span>
      </div>
    );
  }
  if (isInviteViewer) {
    return (
      <div className={cx(wikiChromeStyles, 'topbar-account-menu-header')}>
        <strong>{session?.inviteLabel ? `Invite: ${session.inviteLabel}` : 'Family Invite'}</strong>
        <span className={cx(wikiChromeStyles, 'wiki-role-chip')}>Viewer</span>
      </div>
    );
  }
  return null;
};

export const AccountShareAndSignInItems: React.FC<{
  readonly isSignedInMember: boolean;
  readonly canShowTopBarShare: boolean;
  readonly canInviteFamily?: boolean | undefined;
  readonly isShareableSubpage: boolean;
  readonly showInviteSignIn: boolean;
  readonly onCloseAccount: () => void;
  readonly onOpenShareModal: (mode: 'archive' | 'page') => void;
  readonly onTopBarShare: () => void;
  readonly onOpenSignIn: () => void;
}> = ({
  isSignedInMember,
  canShowTopBarShare,
  canInviteFamily = true,
  isShareableSubpage,
  showInviteSignIn,
  onCloseAccount,
  onOpenShareModal,
  onTopBarShare,
  onOpenSignIn,
}) => (
  <>
    {isSignedInMember && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-invite-family"
          onClick={() => {
            onCloseAccount();
            onOpenShareModal('archive');
          }}
        >
          <ShareIcon size={15} strokeWidth={1.6} />
          <span>{canInviteFamily ? 'Invite Family' : 'Share Archive'}</span>
        </button>
      </li>
    )}
    {isSignedInMember && isShareableSubpage && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-share-page"
          onClick={() => {
            onCloseAccount();
            onOpenShareModal('page');
          }}
        >
          <ShareIcon size={15} strokeWidth={1.6} />
          <span>Share This Page</span>
        </button>
      </li>
    )}
    {!isSignedInMember && canShowTopBarShare && (
      <li className={cx(topBarStyles, 'topbar-account-item-mobile-only')}>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="archive-menu-share"
          onClick={onTopBarShare}
        >
          {isShareableSubpage ? 'Share This Page' : 'Share Archive'}
        </button>
      </li>
    )}
    {showInviteSignIn && (
      <li>
        <button type="button" className={cx(wikiChromeStyles, 'topbar-account-item')} onClick={onOpenSignIn}>
          Sign in for lasting access
        </button>
      </li>
    )}
  </>
);

export const AccountSubscribeItems: React.FC<{
  readonly calendarMenuLabel: string;
  readonly onCloseAccount: () => void;
  readonly onOpenCalendarModal?: (() => void) | undefined;
  readonly onOpenPodcastModal?: (() => void) | undefined;
}> = ({ calendarMenuLabel, onCloseAccount, onOpenCalendarModal, onOpenPodcastModal }) => (
  <>
    {onOpenCalendarModal && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-subscribe-calendar"
          onClick={() => {
            onCloseAccount();
            onOpenCalendarModal();
          }}
        >
          <CalendarIcon size={15} strokeWidth={1.6} />
          <span>{calendarMenuLabel}</span>
        </button>
      </li>
    )}

    {onOpenPodcastModal && (
      <li>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'topbar-account-item')}
          data-testid="account-menu-subscribe-podcast"
          onClick={() => {
            onCloseAccount();
            onOpenPodcastModal();
          }}
        >
          <PodcastIcon size={15} strokeWidth={1.6} />
          <span>Subscribe to Podcast</span>
        </button>
      </li>
    )}

    <AccountViewerPerspectiveSection onCloseAccount={onCloseAccount} />
  </>
);

export const AccountInstallAppItem: React.FC<{
  readonly installMode?: PwaInstallMode | undefined;
  readonly onCloseAccount: () => void;
  readonly onInstallApp?: (() => void) | undefined;
}> = ({ installMode = 'hidden', onCloseAccount, onInstallApp }) => {
  if (installMode === 'hidden' || !onInstallApp) {
    return null;
  }
  const label = installMode === 'ios' ? 'Add to Home Screen' : 'Install App';
  return (
    <li>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'topbar-account-item')}
        data-testid="account-menu-install-app"
        onClick={() => {
          onCloseAccount();
          onInstallApp();
        }}
      >
        <InstallAppIcon size={15} strokeWidth={1.6} />
        <span>{label}</span>
      </button>
    </li>
  );
};

export const AccountSignOutItem: React.FC<{
  readonly isSignedInMember: boolean;
  readonly hasLogout: boolean;
  readonly signingOut: boolean;
  readonly onLogout: () => void;
}> = ({ isSignedInMember, hasLogout, signingOut, onLogout }) => {
  if (!isSignedInMember || !hasLogout) {
    return null;
  }
  return (
    <li className={cx(topBarStyles, 'topbar-disclosure-danger-item')}>
      <button
        type="button"
        className={cx(wikiChromeStyles, 'topbar-account-item is-danger')}
        disabled={signingOut}
        onClick={onLogout}
      >
        {signingOut ? 'Signing out…' : 'Sign Out'}
      </button>
    </li>
  );
};
