import type React from 'react';
import { cx } from '../../lib/cx.js';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

export interface TopBarResearchEmailSwitchProps {
  readonly researchEmailOptOut: boolean | null;
  readonly loading: boolean;
  readonly onToggle: () => void;
}

export const TopBarResearchEmailSwitch: React.FC<TopBarResearchEmailSwitchProps> = ({
  researchEmailOptOut,
  loading,
  onToggle,
}) => {
  const emailsEnabled = !(researchEmailOptOut ?? false);
  return (
    <li>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div
        className={cx(wikiChromeStyles, 'topbar-menu-group')}
        role="group"
        aria-label="Notification preferences"
      >
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Notifications
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={emailsEnabled}
          disabled={loading}
          className={cx(
            wikiChromeStyles,
            `topbar-account-item topbar-shortcut-switch ${emailsEnabled ? 'active' : ''}`
          )}
          onClick={onToggle}
        >
          <span>Research email notifications</span>
          <span className={cx(wikiChromeStyles, 'topbar-shortcut-switch-state')} aria-hidden="true">
            {loading ? '…' : emailsEnabled ? 'On' : 'Off'}
          </span>
        </button>
      </div>
    </li>
  );
};
