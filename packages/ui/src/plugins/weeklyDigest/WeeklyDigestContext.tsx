import type React from 'react';
import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WeeklyDigestClient, WeeklyDigestSubscriptionState } from '../../adapters/weeklyDigestClient.js';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { bindBridgedPluginProvider } from '../../context/pluginBridge.js';
import { useKinloomPlugins } from '../PluginContext.js';
import {
  WEEKLY_DIGEST_BRIDGE_KEY,
  WEEKLY_DIGEST_SERVER_PLUGIN_ID,
  WeeklyDigestContext,
  type WeeklyDigestContextValue,
} from './weeklyDigestContextCore.js';

export interface WeeklyDigestProviderProps {
  readonly client: WeeklyDigestClient;
  readonly children?: React.ReactNode;
}

function getBannerDismissStorageKey(email: string): string {
  return `kinloom:weekly-digest:banner-dismissed:${email.trim().toLowerCase()}`;
}

function readBannerDismissed(email: string | null): boolean {
  if (!email || typeof window === 'undefined') {
    return false;
  }
  try {
    return window.sessionStorage.getItem(getBannerDismissStorageKey(email)) === '1';
  } catch {
    return false;
  }
}

function writeBannerDismissed(email: string | null): void {
  if (!email || typeof window === 'undefined') {
    return;
  }
  try {
    window.sessionStorage.setItem(getBannerDismissStorageKey(email), '1');
  } catch {
    // Ignore storage failures in restricted browser environments.
  }
}

export const WeeklyDigestProvider: React.FC<WeeklyDigestProviderProps> = ({ client, children }) => {
  const archiveData = useOptionalArchiveData();
  const { subscribePluginSettings } = useKinloomPlugins();

  const session = archiveData?.session ?? null;
  const signedInEmail =
    session?.authenticated && session.principal_kind === 'user' && session.email
      ? session.email.trim().toLowerCase()
      : null;

  const [subscription, setSubscription] = useState<WeeklyDigestSubscriptionState | null>(null);
  const [subscriptionLoaded, setSubscriptionLoaded] = useState(false);
  const [subscriptionLoading, setSubscriptionLoading] = useState(false);
  const [subscriptionBusy, setSubscriptionBusy] = useState(false);
  const [subscriptionStatusMessage, setSubscriptionStatusMessage] = useState<string | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  const [dismissedForEmail, setDismissedForEmail] = useState<string | null>(null);

  const requestSeqRef = useRef(0);

  const loadSubscription = useCallback(
    async (email: string | null, signal?: AbortSignal): Promise<void> => {
      const seq = ++requestSeqRef.current;
      if (!email) {
        setSubscription(null);
        setSubscriptionLoaded(false);
        setSubscriptionLoading(false);
        setSubscriptionError(null);
        setSubscriptionStatusMessage(null);
        return;
      }
      setSubscriptionLoading(true);
      setSubscriptionError(null);
      try {
        const state = await client.getSubscription(signal ? { signal } : undefined);
        if (requestSeqRef.current !== seq) {
          return;
        }
        setSubscription(state);
        setSubscriptionLoaded(true);
      } catch (err) {
        if (requestSeqRef.current !== seq || signal?.aborted) {
          return;
        }
        setSubscription(null);
        setSubscriptionLoaded(true);
        setSubscriptionError(err instanceof Error ? err.message : 'Unable to load weekly email preference.');
      } finally {
        if (requestSeqRef.current === seq) {
          setSubscriptionLoading(false);
        }
      }
    },
    [client]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSubscription(signedInEmail, controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadSubscription, signedInEmail]);

  useEffect(() => {
    return subscribePluginSettings(WEEKLY_DIGEST_SERVER_PLUGIN_ID, () => {
      void loadSubscription(signedInEmail);
    });
  }, [subscribePluginSettings, loadSubscription, signedInEmail]);

  const refreshSubscription = useCallback(async (): Promise<void> => {
    await loadSubscription(signedInEmail);
  }, [loadSubscription, signedInEmail]);

  const toggleSubscription = useCallback(
    async (nextSubscribed: boolean): Promise<void> => {
      if (!signedInEmail || subscriptionBusy) {
        return;
      }
      setSubscriptionBusy(true);
      setSubscriptionError(null);
      setSubscriptionStatusMessage(null);
      try {
        const updated = await client.setSubscription({
          subscribed: nextSubscribed,
          consentSource: 'self_opt_in',
        });
        setSubscription((prev) => ({
          ...updated,
          enabled: prev?.enabled ?? updated.enabled,
        }));
        setSubscriptionStatusMessage(
          updated.subscribed
            ? 'Subscribed to Weekly Family Updates.'
            : 'Unsubscribed from Weekly Family Updates.'
        );
      } catch (err) {
        setSubscriptionError(
          err instanceof Error ? err.message : 'Could not update your weekly email preference.'
        );
      } finally {
        setSubscriptionBusy(false);
      }
    },
    [client, signedInEmail, subscriptionBusy]
  );

  const dismissBanner = useCallback((): void => {
    writeBannerDismissed(signedInEmail);
    setDismissedForEmail(signedInEmail);
  }, [signedInEmail]);

  const bannerDismissed =
    signedInEmail !== null && (dismissedForEmail === signedInEmail || readBannerDismissed(signedInEmail));

  const value = useMemo<WeeklyDigestContextValue>(
    () => ({
      client,
      subscription,
      subscriptionLoaded,
      subscriptionLoading,
      subscriptionBusy,
      subscriptionStatusMessage,
      subscriptionError,
      bannerDismissed,
      dismissBanner,
      refreshSubscription,
      toggleSubscription,
    }),
    [
      client,
      subscription,
      subscriptionLoaded,
      subscriptionLoading,
      subscriptionBusy,
      subscriptionStatusMessage,
      subscriptionError,
      bannerDismissed,
      dismissBanner,
      refreshSubscription,
      toggleSubscription,
    ]
  );

  return <WeeklyDigestContext.Provider value={value}>{children}</WeeklyDigestContext.Provider>;
};

export function bindWeeklyDigestProvider(
  config: Omit<WeeklyDigestProviderProps, 'children'>
): React.ComponentType<{ children: React.ReactNode }> {
  return bindBridgedPluginProvider({
    renderProvider: (children) => createElement(WeeklyDigestProvider, config, children),
    context: WeeklyDigestContext,
    bridgeKey: WEEKLY_DIGEST_BRIDGE_KEY,
  });
}
