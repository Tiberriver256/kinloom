import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { cx } from '../../lib/cx.js';
import { useWeeklyDigestContext } from './weeklyDigestContextCore.js';

export const TopBarWeeklyDigestSwitch: React.FC = () => {
  const {
    subscription,
    subscriptionLoaded,
    subscriptionLoading,
    subscriptionBusy,
    subscriptionStatusMessage,
    subscriptionError,
    toggleSubscription,
  } = useWeeklyDigestContext();

  if (!subscriptionLoaded || !subscription?.enabled) {
    return null;
  }

  const busy = subscriptionLoading || subscriptionBusy;

  return (
    <li data-testid="account-menu-weekly-digest">
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <div
        className={cx(wikiChromeStyles, 'topbar-menu-group')}
        role="group"
        aria-label="Weekly family updates"
      >
        <div className={cx(wikiChromeStyles, 'topbar-theme-group-label')} aria-hidden="true">
          Weekly Updates
        </div>
        {subscription.suppressed ? (
          <p className={cx(wikiChromeStyles, 'topbar-account-item')} role="status">
            Weekly emails are paused because a previous email bounced or was marked as spam.
          </p>
        ) : (
          <button
            type="button"
            role="switch"
            aria-checked={subscription.subscribed}
            disabled={busy}
            data-testid="account-menu-weekly-digest-switch"
            className={cx(
              wikiChromeStyles,
              `topbar-account-item topbar-shortcut-switch ${subscription.subscribed ? 'active' : ''}`
            )}
            onClick={() => {
              void toggleSubscription(!subscription.subscribed);
            }}
          >
            <span>Weekly family updates</span>
            <span className={cx(wikiChromeStyles, 'topbar-shortcut-switch-state')} aria-hidden="true">
              {busy ? '…' : subscription.subscribed ? 'On' : 'Off'}
            </span>
          </button>
        )}
        {subscriptionStatusMessage && (
          <p role="status" aria-live="polite" className={cx(wikiChromeStyles, 'topbar-theme-group-label')}>
            {subscriptionStatusMessage}
          </p>
        )}
        {subscriptionError && (
          <p role="alert" className={cx(wikiChromeStyles, 'topbar-theme-group-label')}>
            {subscriptionError}
          </p>
        )}
      </div>
    </li>
  );
};
