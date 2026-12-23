import type React from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import { initialsOf } from '../Atoms.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { CaretDownIcon, MenuToggleIcon } from './TopBarIcons.js';
import type { ActiveOverflowNavSection } from './topBarRouteContext.js';

export interface TopBarAccountTriggerProps {
  readonly isSignedInMember: boolean;
  readonly memberLabel: string;
  readonly accountOpen: boolean;
  readonly disclosureMenuId: string;
  readonly activeOverflowSection: ActiveOverflowNavSection | null;
  readonly accountTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export const TopBarAccountTrigger: React.FC<TopBarAccountTriggerProps> = ({
  isSignedInMember,
  memberLabel,
  accountOpen,
  disclosureMenuId,
  activeOverflowSection,
  accountTriggerRef,
  onToggle,
}) => {
  const ariaDescription = activeOverflowSection
    ? `Current section: ${activeOverflowSection.label}`
    : undefined;

  if (isSignedInMember) {
    return (
      <button
        ref={accountTriggerRef}
        type="button"
        className={joinClasses(
          cx(wikiChromeStyles, `topbar-account-btn ${accountOpen ? 'is-open' : ''}`),
          activeOverflowSection ? cx(topBarStyles, 'topbar-menu-active-mobile') : '',
          activeOverflowSection?.inDesktopAccountMenu ? cx(topBarStyles, 'topbar-menu-active-desktop') : ''
        )}
        aria-expanded={accountOpen}
        aria-controls={disclosureMenuId}
        aria-label={`Account menu for ${memberLabel}`}
        aria-description={ariaDescription}
        data-active-section={activeOverflowSection?.label}
        title={
          activeOverflowSection
            ? `Account menu (${activeOverflowSection.label})`
            : `Account menu for ${memberLabel}`
        }
        onClick={onToggle}
      >
        <span
          className={cx(wikiChromeStyles, 'topbar-account-avatar')}
          data-initials={initialsOf(memberLabel)}
          aria-hidden="true"
        />
        <span className={cx(wikiChromeStyles, 'topbar-account-name')}>{memberLabel}</span>
        <CaretDownIcon className={cx(wikiChromeStyles, 'topbar-account-caret')} />
      </button>
    );
  }

  return (
    <button
      ref={accountTriggerRef}
      type="button"
      className={cx(
        topBarStyles,
        `topbar-mobile-icon-btn ${accountOpen ? 'is-open' : ''} ${activeOverflowSection ? 'topbar-menu-active-mobile' : ''}`
      )}
      aria-expanded={accountOpen}
      aria-controls={disclosureMenuId}
      aria-label="Archive menu"
      aria-description={ariaDescription}
      data-active-section={activeOverflowSection?.label}
      title={activeOverflowSection ? `Archive menu (${activeOverflowSection.label})` : 'Archive menu'}
      onClick={onToggle}
    >
      <MenuToggleIcon open={accountOpen} />
    </button>
  );
};
