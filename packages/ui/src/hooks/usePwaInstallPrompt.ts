import { useCallback, useEffect, useState } from 'react';
import {
  type CapturedBeforeInstallPromptEvent,
  clearCapturedInstallPrompt,
  getCapturedInstallPrompt,
  isCapturedAppInstalled,
} from '../browser/pwaInstallCapture.js';

export type BeforeInstallPromptEvent = CapturedBeforeInstallPromptEvent;

export type PwaInstallMode = 'native' | 'ios' | 'hidden';
export type PwaInstallPromptOutcome = 'accepted' | 'dismissed' | 'unavailable';

export interface PwaInstallPromptState {
  readonly installMode: PwaInstallMode;
  readonly isStandalone: boolean;
  readonly isIosSafari: boolean;
  readonly canPromptNative: boolean;
  readonly promptInstall: () => Promise<PwaInstallPromptOutcome>;
}

interface NavigatorWithStandalone {
  readonly standalone?: boolean;
  readonly userAgent?: string;
}

export function detectStandaloneDisplayMode(
  win: Pick<Window, 'matchMedia'> | null = typeof window !== 'undefined' ? window : null,
  nav: NavigatorWithStandalone | null = typeof navigator !== 'undefined'
    ? (navigator as NavigatorWithStandalone)
    : null
): boolean {
  if (nav?.standalone === true) {
    return true;
  }
  if (!win || typeof win.matchMedia !== 'function') {
    return false;
  }
  try {
    return win.matchMedia('(display-mode: standalone)').matches;
  } catch {
    return false;
  }
}

export function detectIosSafari(
  nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | null = typeof navigator !== 'undefined'
    ? navigator
    : null
): boolean {
  if (!nav) {
    return false;
  }
  const ua = nav.userAgent ?? '';
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) ||
    (nav.platform === 'MacIntel' && typeof nav.maxTouchPoints === 'number' && nav.maxTouchPoints > 1);
  if (!isIosDevice) {
    return false;
  }
  const isSafari = /Safari/i.test(ua);
  const isOtherIosBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
  return isSafari && !isOtherIosBrowser;
}

/**
 * Captures Chromium's `beforeinstallprompt`, tracks standalone mode and iOS Safari,
 * and exposes an unobtrusive install action for the Account/Archive menu.
 */
export function usePwaInstallPrompt(): PwaInstallPromptState {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() =>
    getCapturedInstallPrompt()
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(
    () => detectStandaloneDisplayMode() || isCapturedAppInstalled()
  );
  const [isIosSafari] = useState<boolean>(() => detectIosSafari());

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleBeforeInstallPrompt = (event: Event): void => {
      const promptEvent = event as BeforeInstallPromptEvent;
      if (typeof promptEvent.prompt !== 'function') {
        return;
      }
      promptEvent.preventDefault();
      setDeferredPrompt(promptEvent);
    };

    const handleAppInstalled = (): void => {
      clearCapturedInstallPrompt();
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    let mediaQuery: MediaQueryList | null = null;
    const handleDisplayModeChange = (event: MediaQueryListEvent): void => {
      setIsStandalone(event.matches || detectStandaloneDisplayMode());
    };

    if (typeof window.matchMedia === 'function') {
      try {
        mediaQuery = window.matchMedia('(display-mode: standalone)');
        if (typeof mediaQuery.addEventListener === 'function') {
          mediaQuery.addEventListener('change', handleDisplayModeChange);
        }
      } catch {
        mediaQuery = null;
      }
    }

    return (): void => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleDisplayModeChange);
      }
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<PwaInstallPromptOutcome> => {
    if (!deferredPrompt) {
      return 'unavailable';
    }
    const activePrompt = deferredPrompt;
    clearCapturedInstallPrompt();
    setDeferredPrompt(null);
    try {
      await activePrompt.prompt();
      const choice = await activePrompt.userChoice;
      return choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
    } catch {
      return 'unavailable';
    }
  }, [deferredPrompt]);

  const canPromptNative = !isStandalone && deferredPrompt !== null;
  const installMode: PwaInstallMode = isStandalone
    ? 'hidden'
    : canPromptNative
      ? 'native'
      : isIosSafari
        ? 'ios'
        : 'hidden';

  return {
    installMode,
    isStandalone,
    isIosSafari,
    canPromptNative,
    promptInstall,
  };
}
