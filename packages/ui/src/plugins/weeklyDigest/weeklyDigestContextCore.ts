import { createContext, useContext } from 'react';
import type { WeeklyDigestClient, WeeklyDigestSubscriptionState } from '../../adapters/weeklyDigestClient.js';

export const WEEKLY_DIGEST_SERVER_PLUGIN_ID = 'kinloom-weekly-digest';

export interface WeeklyDigestContextValue {
  readonly client: WeeklyDigestClient;
  readonly subscription: WeeklyDigestSubscriptionState | null;
  readonly subscriptionLoaded: boolean;
  readonly subscriptionLoading: boolean;
  readonly subscriptionBusy: boolean;
  readonly subscriptionStatusMessage: string | null;
  readonly subscriptionError: string | null;
  readonly bannerDismissed: boolean;
  readonly dismissBanner: () => void;
  readonly refreshSubscription: () => Promise<void>;
  readonly toggleSubscription: (nextSubscribed: boolean) => Promise<void>;
}

export const WeeklyDigestContext = createContext<WeeklyDigestContextValue | null>(null);

export function useOptionalWeeklyDigestContext(): WeeklyDigestContextValue | null {
  return useContext(WeeklyDigestContext);
}

export function useWeeklyDigestContext(): WeeklyDigestContextValue {
  const ctx = useContext(WeeklyDigestContext);
  if (!ctx) {
    throw new Error('useWeeklyDigestContext must be used inside WeeklyDigestProvider.');
  }
  return ctx;
}
