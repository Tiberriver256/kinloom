/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { THEME_CANVAS_COLORS, THEME_STORAGE_KEY, toThemeColorHex } from '../lib/themeModel.js';
import { applyThemeToDocument } from './useThemePreference.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Theme Chrome Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_CHROME_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

function installMatchMedia(initialDark: boolean): { setDark: (next: boolean) => void } {
  let isDark = initialDark;
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();
  const mql = {
    media: '(prefers-color-scheme: dark)',
    get matches() {
      return isDark;
    },
    onchange: null,
    addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
      if (typeof cb === 'function') {
        listeners.add(cb as (ev: MediaQueryListEvent) => void);
      }
    },
    removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
      if (typeof cb === 'function') {
        listeners.delete(cb as (ev: MediaQueryListEvent) => void);
      }
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(() => mql),
  });

  return {
    setDark(next: boolean) {
      isDark = next;
      const ev = { matches: next, media: '(prefers-color-scheme: dark)' } as MediaQueryListEvent;
      for (const cb of listeners) {
        cb(ev);
      }
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.colorScheme = '';
  document.head.querySelectorAll('meta[name="theme-color"], meta[name="color-scheme"]').forEach((el) => {
    el.remove();
  });
});

afterEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.colorScheme = '';
  vi.restoreAllMocks();
});

describe('useThemePreference OS chrome & theme-color synchronization', () => {
  it('maps resolved themes to exact canvas hexes and creates a theme-color meta tag when absent', () => {
    expect(toThemeColorHex('light')).toBe(THEME_CANVAS_COLORS.light);
    expect(toThemeColorHex('dark')).toBe(THEME_CANVAS_COLORS.dark);

    applyThemeToDocument('dark', false);
    expect(document.documentElement.style.colorScheme).toBe('dark');
    const createdMeta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(createdMeta?.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);

    applyThemeToDocument('light', true);
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(createdMeta?.getAttribute('content')).toBe(THEME_CANVAS_COLORS.light);
  });

  it('dynamically updates dual media theme-color metas when pinning light/dark and restores media defaults on system', () => {
    const media = installMatchMedia(false);

    const lightMeta = document.createElement('meta');
    lightMeta.setAttribute('name', 'theme-color');
    lightMeta.setAttribute('media', '(prefers-color-scheme: light)');
    lightMeta.setAttribute('content', THEME_CANVAS_COLORS.light);

    const darkMeta = document.createElement('meta');
    darkMeta.setAttribute('name', 'theme-color');
    darkMeta.setAttribute('media', '(prefers-color-scheme: dark)');
    darkMeta.setAttribute('content', THEME_CANVAS_COLORS.dark);

    const plainMeta = document.createElement('meta');
    plainMeta.setAttribute('name', 'theme-color');
    plainMeta.setAttribute('content', THEME_CANVAS_COLORS.light);

    document.head.append(lightMeta, darkMeta, plainMeta);

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(lightMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.light);
    expect(darkMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);
    expect(plainMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.light);

    // Pin dark on a light OS -> all theme-color metas switch to obsidian #171614 so mobile chrome matches
    const quickBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Switch to dark theme"]');
    act(() => {
      quickBtn?.click();
    });
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(lightMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);
    expect(darkMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);
    expect(plainMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);

    // Revert to system -> dual media metas restore light/dark canvas hexes; OS shift updates colorScheme & plain meta
    const revertBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to light theme"]'
    );
    act(() => {
      revertBtn?.click();
    });
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(lightMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.light);
    expect(darkMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);
    expect(plainMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.light);

    act(() => {
      media.setDark(true);
    });
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(plainMeta.getAttribute('content')).toBe(THEME_CANVAS_COLORS.dark);

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
