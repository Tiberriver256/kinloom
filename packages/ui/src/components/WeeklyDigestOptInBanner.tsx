import { useState } from 'react';
import { cx } from '../lib/cx.js';
import styles from './WeeklyDigestOptInBanner.module.css';

export interface WeeklyDigestOptInBannerProps {
  readonly enabled: boolean;
  readonly subscribed: boolean;
  readonly suppressed?: boolean;
  readonly statusMessage?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onToggleSubscription: (nextSubscribed: boolean) => Promise<void> | void;
  readonly onDismiss?: (() => void) | undefined;
}

/**
 * Calm opt-in banner for signed-in family members (shown only when `weeklyDigestEnabled` is true).
 */
export function WeeklyDigestOptInBanner({
  enabled,
  subscribed,
  suppressed = false,
  statusMessage = null,
  errorMessage = null,
  onToggleSubscription,
  onDismiss,
}: WeeklyDigestOptInBannerProps) {
  const [busy, setBusy] = useState(false);

  if (!enabled) {
    return null;
  }

  async function handleToggle() {
    setBusy(true);
    try {
      await onToggleSubscription(!subscribed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside
      aria-label="Weekly family email preference"
      className={cx(styles, 'digest-banner')}
      data-testid="weekly-digest-opt-in-banner"
    >
      <div className={cx(styles, 'digest-banner-copy')}>
        <p className={cx(styles, 'digest-banner-text')}>
          {suppressed
            ? 'Weekly emails are paused for your address because a previous email bounced or was marked as spam.'
            : subscribed
              ? 'You are subscribed to the calm weekly family updates email.'
              : 'Get a calm weekly email when new family stories or photos are added.'}
        </p>
        {statusMessage && (
          <p role="status" aria-live="polite" className={cx(styles, 'digest-banner-status')}>
            {statusMessage}
          </p>
        )}
        {errorMessage && (
          <p role="alert" className={cx(styles, 'digest-banner-status')}>
            {errorMessage}
          </p>
        )}
      </div>
      <div className={cx(styles, 'digest-banner-actions')}>
        {!suppressed ? (
          <button
            type="button"
            className={cx(styles, 'digest-btn')}
            onClick={() => void handleToggle()}
            disabled={busy}
          >
            {subscribed ? 'Unsubscribe' : 'Subscribe to Weekly Updates'}
          </button>
        ) : null}
        {onDismiss && (
          <button
            type="button"
            className={cx(styles, 'digest-btn')}
            aria-label="Dismiss weekly updates banner"
            onClick={onDismiss}
          >
            Dismiss
          </button>
        )}
      </div>
    </aside>
  );
}
