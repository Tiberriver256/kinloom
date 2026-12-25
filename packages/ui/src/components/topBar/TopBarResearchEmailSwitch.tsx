import type React from 'react';
import { cx } from '../../lib/cx.js';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

export interface TopBarResearchEmailSwitchProps {
  readonly researchEmailOptOut: boolean | null;
  readonly discussionReplyEmailOptOut?: boolean | null | undefined;
  readonly researchRequestAlertOptOut?: boolean | null | undefined;
  readonly canManageResearchAlerts?: boolean | undefined;
  readonly loading: boolean;
  readonly onToggle: () => void;
  readonly onToggleReplyAlerts?: (() => void) | undefined;
  readonly onToggleResearchRequestAlerts?: (() => void) | undefined;
}

interface NotificationSwitchRowProps {
  readonly label: string;
  readonly enabled: boolean;
  readonly loading: boolean;
  readonly onClick: () => void;
}

const NotificationSwitchRow: React.FC<NotificationSwitchRowProps> = ({
  label,
  enabled,
  loading,
  onClick,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={enabled}
    disabled={loading}
    className={cx(wikiChromeStyles, `topbar-account-item topbar-shortcut-switch ${enabled ? 'active' : ''}`)}
    onClick={onClick}
  >
    <span>{label}</span>
    <span className={cx(wikiChromeStyles, 'topbar-shortcut-switch-state')} aria-hidden="true">
      {loading ? '…' : enabled ? 'On' : 'Off'}
    </span>
  </button>
);

export const TopBarResearchEmailSwitch: React.FC<TopBarResearchEmailSwitchProps> = ({
  researchEmailOptOut,
  discussionReplyEmailOptOut = null,
  researchRequestAlertOptOut = null,
  canManageResearchAlerts = false,
  loading,
  onToggle,
  onToggleReplyAlerts,
  onToggleResearchRequestAlerts,
}) => (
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
      <NotificationSwitchRow
        label="Research email notifications"
        enabled={!researchEmailOptOut}
        loading={loading}
        onClick={onToggle}
      />
      {onToggleReplyAlerts && (
        <NotificationSwitchRow
          label="Discussion reply alerts"
          enabled={!discussionReplyEmailOptOut}
          loading={loading}
          onClick={onToggleReplyAlerts}
        />
      )}
      {canManageResearchAlerts && onToggleResearchRequestAlerts && (
        <NotificationSwitchRow
          label="New research request alerts"
          enabled={!researchRequestAlertOptOut}
          loading={loading}
          onClick={onToggleResearchRequestAlerts}
        />
      )}
    </div>
  </li>
);
