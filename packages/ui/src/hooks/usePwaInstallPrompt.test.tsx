/** @vitest-environment jsdom */
import type React from 'react';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensurePwaInstallCapture, resetCapturedInstallState } from '../browser/pwaInstallCapture.js';
import {
  type BeforeInstallPromptEvent,
  detectIosSafari,
  detectStandaloneDisplayMode,
  type PwaInstallPromptState,
  usePwaInstallPrompt,
} from './usePwaInstallPrompt.js';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  resetCapturedInstallState();
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  resetCapturedInstallState();
  vi.restoreAllMocks();
});

interface HookHarnessProps {
  onState: (state: PwaInstallPromptState) => void;
}

const HookHarness: React.FC<HookHarnessProps> = ({ onState }) => {
  const state = usePwaInstallPrompt();
  useEffect(() => {
    onState(state);
  }, [onState, state]);
  return null;
};

function mountHook(): { getState: () => PwaInstallPromptState } {
  let latest: PwaInstallPromptState | null = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <HookHarness
        onState={(state) => {
          latest = state;
        }}
      />
    );
  });
  return {
    getState: () => {
      if (!latest) {
        throw new Error('Hook did not mount');
      }
      return latest;
    },
  };
}

describe('usePwaInstallPrompt and platform detectors', () => {
  it('detects standalone display mode via matchMedia or navigator.standalone', () => {
    expect(detectStandaloneDisplayMode(null, null)).toBe(false);
    expect(detectStandaloneDisplayMode(null, { standalone: true })).toBe(true);
    expect(
      detectStandaloneDisplayMode(
        {
          matchMedia: () => ({ matches: true }) as MediaQueryList,
        },
        null
      )
    ).toBe(true);
    expect(
      detectStandaloneDisplayMode(
        {
          matchMedia: () => ({ matches: false }) as MediaQueryList,
        },
        { standalone: false }
      )
    ).toBe(false);
  });

  it('detects iOS Safari and excludes non-Safari iOS browsers and desktop user agents', () => {
    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      })
    ).toBe(true);

    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
        platform: 'MacIntel',
        maxTouchPoints: 5,
      })
    ).toBe(true);

    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/123.0.0.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
      })
    ).toBe(false);

    expect(
      detectIosSafari({
        userAgent:
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
        platform: 'Linux x86_64',
        maxTouchPoints: 0,
      })
    ).toBe(false);
  });

  it('captures beforeinstallprompt, prompts installation, and hides on appinstalled', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    const { getState } = mountHook();
    expect(getState().installMode).toBe('hidden');
    expect(await getState().promptInstall()).toBe('unavailable');

    const promptSpy = vi.fn(async () => {});
    const installEvent = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
    Object.defineProperty(installEvent, 'prompt', { value: promptSpy });
    Object.defineProperty(installEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });

    act(() => {
      window.dispatchEvent(installEvent);
    });
    expect(installEvent.defaultPrevented).toBe(true);
    expect(getState().installMode).toBe('native');
    expect(getState().canPromptNative).toBe(true);

    let outcome: string | undefined;
    await act(async () => {
      outcome = await getState().promptInstall();
    });
    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('accepted');
    expect(getState().installMode).toBe('hidden');

    // Re-fire beforeinstallprompt and then fire appinstalled.
    const secondEvent = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
    Object.defineProperty(secondEvent, 'prompt', { value: vi.fn(async () => {}) });
    Object.defineProperty(secondEvent, 'userChoice', {
      value: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
    });
    act(() => {
      window.dispatchEvent(secondEvent);
    });
    expect(getState().installMode).toBe('native');

    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(getState().isStandalone).toBe(true);
    expect(getState().installMode).toBe('hidden');
  });

  it('shows ios mode on iOS Safari outside standalone mode and hides when standalone', () => {
    const originalUa = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
    });
    let standaloneMatches = false;
    let changeHandler: ((event: MediaQueryListEvent) => void) | null = null;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockImplementation(() => ({
        get matches() {
          return standaloneMatches;
        },
        addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
          changeHandler = cb;
        },
        removeEventListener: vi.fn(),
      })),
    });

    try {
      const { getState } = mountHook();
      expect(getState().isIosSafari).toBe(true);
      expect(getState().installMode).toBe('ios');

      standaloneMatches = true;
      act(() => {
        changeHandler?.({ matches: true } as MediaQueryListEvent);
      });
      expect(getState().isStandalone).toBe(true);
      expect(getState().installMode).toBe('hidden');
    } finally {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: originalUa,
      });
    }
  });

  it('consumes early beforeinstallprompt and appinstalled events captured before mount', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });

    ensurePwaInstallCapture();

    const earlyPrompt = new Event('beforeinstallprompt', { cancelable: true }) as BeforeInstallPromptEvent;
    Object.defineProperty(earlyPrompt, 'prompt', { value: vi.fn(async () => {}) });
    Object.defineProperty(earlyPrompt, 'userChoice', {
      value: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    });
    window.dispatchEvent(earlyPrompt);
    expect(earlyPrompt.defaultPrevented).toBe(true);

    const first = mountHook();
    expect(first.getState().installMode).toBe('native');
    expect(first.getState().canPromptNative).toBe(true);

    act(() => {
      root?.unmount();
    });
    root = null;
    container?.remove();
    container = null;

    window.dispatchEvent(new Event('appinstalled'));
    const second = mountHook();
    expect(second.getState().isStandalone).toBe(true);
    expect(second.getState().installMode).toBe('hidden');
  });
});
