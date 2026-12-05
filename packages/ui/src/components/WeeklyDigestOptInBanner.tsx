import { useState } from 'react';

export interface WeeklyDigestOptInBannerProps {
  readonly enabled: boolean;
  readonly subscribed: boolean;
  readonly suppressed?: boolean;
  readonly onToggleSubscription: (nextSubscribed: boolean) => Promise<void> | void;
}

/**
 * Calm opt-in banner for signed-in family members (shown only when `weeklyDigestEnabled` is true).
 */
export function WeeklyDigestOptInBanner({
  enabled,
  subscribed,
  suppressed = false,
  onToggleSubscription,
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
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '12px 16px',
        borderRadius: 'var(--radius-md, 4px)',
        background: 'var(--surface-linen, #eae1ce)',
      }}
    >
      <p style={{ margin: 0 }}>
        {suppressed
          ? 'Weekly emails are paused for your address because a previous delivery bounced.'
          : subscribed
            ? 'You are subscribed to the calm weekly family updates email.'
            : 'Get a calm weekly email when new family stories or photos are added.'}
      </p>
      {!suppressed ? (
        <button
          type="button"
          onClick={() => void handleToggle()}
          disabled={busy}
          style={{ minHeight: 'var(--control-height-touch, 44px)', padding: '0 14px' }}
        >
          {subscribed ? 'Unsubscribe' : 'Subscribe to Weekly Updates'}
        </button>
      ) : null}
    </aside>
  );
}
