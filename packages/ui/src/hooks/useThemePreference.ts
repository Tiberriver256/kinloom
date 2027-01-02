import { useCallback, useSyncExternalStore } from 'react';
import {
  computeQuickTogglePreference,
  parseStoredThemePreference,
  type ResolvedTheme,
  resolveTheme,
  THEME_CANVAS_COLORS,
  THEME_STORAGE_KEY,
  type ThemePreference,
  toColorSchemeMetaContent,
  toThemeColorHex,
} from '../lib/themeModel.js';

const THEME_CHANGE_EVENT = 'kinloom-theme-change';
const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

function getDarkMediaQueryList(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  return window.matchMedia(DARK_MEDIA_QUERY);
}

export function readSystemPrefersDark(): boolean {
  return getDarkMediaQueryList()?.matches ?? false;
}

export function readStoredThemePreference(): ThemePreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
    if (stored !== null) {
      return 'system';
    }
  } catch {
    // Restricted storage falls back to any active DOM theme override.
  }
  return parseStoredThemePreference(document.documentElement.getAttribute('data-theme'));
}

export function readResolvedDarkMode(): boolean {
  if (typeof document !== 'undefined') {
    const domTheme = document.documentElement.getAttribute('data-theme');
    if (domTheme === 'dark' || domTheme === 'light') {
      return domTheme === 'dark';
    }
  }
  return readSystemPrefersDark();
}

function syncThemeColorMetas(preference: ThemePreference, resolvedTheme: ResolvedTheme): void {
  const activeHex = toThemeColorHex(resolvedTheme);
  const themeMetas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMetas.length === 0) {
    if (document.head) {
      const created = document.createElement('meta');
      created.setAttribute('name', 'theme-color');
      created.setAttribute('content', activeHex);
      document.head.append(created);
    }
    return;
  }
  for (const meta of themeMetas) {
    if (preference !== 'system') {
      meta.setAttribute('content', activeHex);
      continue;
    }
    const media = (meta.getAttribute('media') ?? '').toLowerCase();
    if (media.includes('prefers-color-scheme: dark')) {
      meta.setAttribute('content', THEME_CANVAS_COLORS.dark);
    } else if (media.includes('prefers-color-scheme: light')) {
      meta.setAttribute('content', THEME_CANVAS_COLORS.light);
    } else {
      meta.setAttribute('content', activeHex);
    }
  }
}

export function applyThemeToDocument(
  preference: ThemePreference,
  systemIsDark: boolean = readSystemPrefersDark()
): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  if (preference === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', preference);
  }
  const resolvedTheme = resolveTheme(preference, systemIsDark);
  root.style.colorScheme = resolvedTheme;

  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = toColorSchemeMetaContent(preference);
  }
  syncThemeColorMetas(preference, resolvedTheme);
}

function persistThemePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    }
  } catch {
    // Restricted storage contexts still apply the theme to the active document.
  }
}

function subscribeMediaQueryChange(
  mql: MediaQueryList | null,
  listener: (event: MediaQueryListEvent) => void
): () => void {
  if (!mql || typeof mql.addEventListener !== 'function') {
    return () => {};
  }
  mql.addEventListener('change', listener);
  return (): void => {
    mql.removeEventListener('change', listener);
  };
}

export function subscribeResolvedDarkMode(onChange: (isDark: boolean) => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  let lastValue = readResolvedDarkMode();
  const notify = (): void => {
    const nextValue = readResolvedDarkMode();
    if (nextValue !== lastValue) {
      lastValue = nextValue;
      onChange(nextValue);
    }
  };

  const unsubscribeMedia = subscribeMediaQueryChange(getDarkMediaQueryList(), notify);
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  window.addEventListener(THEME_CHANGE_EVENT, notify);
  return (): void => {
    unsubscribeMedia();
    observer.disconnect();
    window.removeEventListener(THEME_CHANGE_EVENT, notify);
  };
}

export interface ThemePreferenceState {
  readonly preference: ThemePreference;
  readonly resolvedTheme: ResolvedTheme;
  readonly systemTheme: ResolvedTheme;
  readonly isDark: boolean;
  readonly setPreference: (next: ThemePreference) => void;
  readonly toggleQuickTheme: () => void;
}

interface ThemeStoreSnapshot {
  readonly preference: ThemePreference;
  readonly systemIsDark: boolean;
}

const themeStoreListeners = new Set<() => void>();
let themeStoreSnapshot: ThemeStoreSnapshot | null = null;
let teardownThemeStoreListeners: (() => void) | null = null;
let lastAppliedKey: string | null = null;

function applyThemeIfChanged(preference: ThemePreference, systemIsDark: boolean): void {
  const key = `${preference}:${systemIsDark ? '1' : '0'}`;
  if (lastAppliedKey === key) {
    return;
  }
  lastAppliedKey = key;
  applyThemeToDocument(preference, systemIsDark);
}

function readThemeStoreSnapshot(): ThemeStoreSnapshot {
  if (themeStoreSnapshot !== null) {
    return themeStoreSnapshot;
  }
  themeStoreSnapshot = {
    preference: readStoredThemePreference(),
    systemIsDark: readSystemPrefersDark(),
  };
  return themeStoreSnapshot;
}

function updateThemeStoreSnapshot(nextPreference: ThemePreference, nextSystemIsDark: boolean): void {
  if (
    themeStoreSnapshot &&
    themeStoreSnapshot.preference === nextPreference &&
    themeStoreSnapshot.systemIsDark === nextSystemIsDark
  ) {
    return;
  }
  themeStoreSnapshot = {
    preference: nextPreference,
    systemIsDark: nextSystemIsDark,
  };
  for (const listener of themeStoreListeners) {
    listener();
  }
}

function subscribeThemeStore(listener: () => void): () => void {
  const isFirstSubscriber = themeStoreListeners.size === 0;
  themeStoreListeners.add(listener);
  if (isFirstSubscriber && typeof window !== 'undefined') {
    const initial: ThemeStoreSnapshot = {
      preference: readStoredThemePreference(),
      systemIsDark: readSystemPrefersDark(),
    };
    themeStoreSnapshot = initial;
    lastAppliedKey = null;
    applyThemeIfChanged(initial.preference, initial.systemIsDark);

    const onMediaChange = (event: MediaQueryListEvent): void => {
      const current = readThemeStoreSnapshot();
      applyThemeIfChanged(current.preference, event.matches);
      updateThemeStoreSnapshot(current.preference, event.matches);
    };
    const unsubscribeMedia = subscribeMediaQueryChange(getDarkMediaQueryList(), onMediaChange);

    const onStorage = (event: StorageEvent): void => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) {
        return;
      }
      const next = parseStoredThemePreference(event.newValue);
      const sysDark = readSystemPrefersDark();
      applyThemeIfChanged(next, sysDark);
      updateThemeStoreSnapshot(next, sysDark);
    };

    const onSameTabChange = (event: Event): void => {
      const detail = event instanceof CustomEvent ? event.detail : null;
      const next = parseStoredThemePreference(typeof detail === 'string' ? detail : null);
      const current = readThemeStoreSnapshot();
      updateThemeStoreSnapshot(next, current.systemIsDark);
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener(THEME_CHANGE_EVENT, onSameTabChange);
    teardownThemeStoreListeners = (): void => {
      unsubscribeMedia();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(THEME_CHANGE_EVENT, onSameTabChange);
    };
  }

  return (): void => {
    themeStoreListeners.delete(listener);
    if (themeStoreListeners.size === 0) {
      teardownThemeStoreListeners?.();
      teardownThemeStoreListeners = null;
      themeStoreSnapshot = null;
      lastAppliedKey = null;
    }
  };
}

const SERVER_THEME_SNAPSHOT: ThemeStoreSnapshot = {
  preference: 'system',
  systemIsDark: false,
};

function getServerThemeSnapshot(): ThemeStoreSnapshot {
  return SERVER_THEME_SNAPSHOT;
}

function setThemePreferenceAction(next: ThemePreference): void {
  const sysDark = readSystemPrefersDark();
  lastAppliedKey = `${next}:${sysDark ? '1' : '0'}`;
  applyThemeToDocument(next, sysDark);
  persistThemePreference(next);
  updateThemeStoreSnapshot(next, sysDark);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: next }));
  }
}

export function useThemePreference(): ThemePreferenceState {
  const { preference, systemIsDark } = useSyncExternalStore(
    subscribeThemeStore,
    readThemeStoreSnapshot,
    getServerThemeSnapshot
  );

  const toggleQuickTheme = useCallback(() => {
    const currentSystemIsDark = readSystemPrefersDark();
    const next = computeQuickTogglePreference(preference, currentSystemIsDark);
    setThemePreferenceAction(next);
  }, [preference]);

  const resolvedTheme = resolveTheme(preference, systemIsDark);
  const systemTheme: ResolvedTheme = systemIsDark ? 'dark' : 'light';

  return {
    preference,
    resolvedTheme,
    systemTheme,
    isDark: resolvedTheme === 'dark',
    setPreference: setThemePreferenceAction,
    toggleQuickTheme,
  };
}
