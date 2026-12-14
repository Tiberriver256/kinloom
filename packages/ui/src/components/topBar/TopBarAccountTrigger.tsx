import type React from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import { initialsOf } from '../atoms/formatters.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { CaretDownIcon, MenuToggleIcon } from './TopBarIcons.js';

export interface ActiveOverflowNavSectionInfo {
  readonly id: string;
  readonly label: string;
  readonly inDesktopAccountMenu: boolean;
}

export interface TopBarAccountTriggerProps {
  readonly isSignedInMember: boolean;
  readonly memberLabel: string;
  readonly accountOpen: boolean;
  readonly disclosureMenuId: string;
  readonly activeOverflowSection: ActiveOverflowNavSectionInfo | null;
  readonly accountTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggle: (event: React.MouseEvent<HTMLButtonElement>) => void;
  readonly onPreload?: (() => void) | undefined;
}

export const TopBarAccountTrigger: React.FC<TopBarAccountTriggerProps> = ({
  isSignedInMember,
  memberLabel,
  accountOpen,
  disclosureMenuId,
  activeOverflowSection,
  accountTriggerRef,
  onToggle,
  onPreload,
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
        onMouseEnter={onPreload}
        onFocus={onPreload}
        onClick={onToggle}
      >
        <span className={cx(wikiChromeStyles, 'topbar-account-avatar')} aria-hidden="true">
          {initialsOf(memberLabel)}
        </span>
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
      onMouseEnter={onPreload}
      onFocus={onPreload}
      onClick={onToggle}
    >
      <MenuToggleIcon open={accountOpen} />
    </button>
  );
};
