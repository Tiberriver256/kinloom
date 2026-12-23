import type React from 'react';
import { WeeklyDigestOptInBanner } from '../../components/WeeklyDigestOptInBanner.js';
import { useWeeklyDigestContext } from './weeklyDigestContextCore.js';

/**
 * Connected home-page `indexWidgets` banner for signed-in family members.
 * Renders nothing when the server plugin is disabled, unavailable, or dismissed.
 */
export const WeeklyDigestIndexBanner: React.FC = () => {
  const {
    subscription,
    subscriptionLoaded,
    subscriptionStatusMessage,
    subscriptionError,
    bannerDismissed,
    dismissBanner,
    toggleSubscription,
  } = useWeeklyDigestContext();

  if (!subscriptionLoaded || !subscription?.enabled || bannerDismissed) {
    return null;
  }

  return (
    <WeeklyDigestOptInBanner
      enabled={subscription.enabled}
      subscribed={subscription.subscribed}
      suppressed={subscription.suppressed}
      statusMessage={subscriptionStatusMessage}
      errorMessage={subscriptionError}
      onToggleSubscription={toggleSubscription}
      onDismiss={dismissBanner}
    />
  );
};
