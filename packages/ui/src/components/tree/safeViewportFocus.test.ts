/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeMinimalSafeViewportDelta,
  measureSafeViewportInsets,
  prefersReducedMotion,
} from './safeViewportFocus.js';

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('safeViewportFocus', () => {
  it('measures safe insets excluding toolbar, topbar, zoom controls, minimap, and desktop right-docked drawer', () => {
    const topbar = document.createElement('header');
    topbar.className = 'topbar';
    topbar.getBoundingClientRect = () => makeDomRect(0, 0, 1280, 52);
    document.body.append(topbar);

    const container = document.createElement('main');
    container.getBoundingClientRect = () => makeDomRect(0, 48, 1280, 752);

    const toolbar = document.createElement('div');
    toolbar.className = 'tree-toolbar-shell';
    toolbar.getBoundingClientRect = () => makeDomRect(16, 60, 1248, 48);

    const controls = document.createElement('div');
    controls.className = 'tree-controls';
    controls.getBoundingClientRect = () => makeDomRect(1200, 500, 64, 220);

    const minimap = document.createElement('aside');
    minimap.className = 'tree-minimap';
    minimap.getBoundingClientRect = () => makeDomRect(16, 640, 180, 140);

    const drawer = document.createElement('aside');
    drawer.className = 'tree-focus-drawer';
    drawer.getBoundingClientRect = () => makeDomRect(820, 116, 320, 440);

    container.append(toolbar, controls, minimap, drawer);
    document.body.append(container);

    const withoutDrawer = measureSafeViewportInsets({
      container,
      viewportWidth: 1280,
      viewportHeight: 752,
      includeDrawer: false,
    });
    expect(withoutDrawer.top).toBe(72); // (60+48 - 48) + 12 = 72
    expect(withoutDrawer.right).toBe(138); // default 138 > (1280-1200+12=92)
    expect(withoutDrawer.bottom).toBe(174); // 140 + 34

    const withDrawer = measureSafeViewportInsets({
      container,
      viewportWidth: 1280,
      viewportHeight: 752,
      includeDrawer: true,
    });
    expect(withDrawer.right).toBe(472); // (1280 - 820) + 12 = 472
    expect(withDrawer.bottom).toBe(174);
  });

  it('excludes mobile bottom-sheet TreeFocusDrawer from bottom inset and handles collapsed minimap fallback', () => {
    const container = document.createElement('main');
    container.getBoundingClientRect = () => makeDomRect(0, 48, 390, 796);

    const minimap = document.createElement('aside');
    minimap.className = 'tree-minimap is-collapsed';
    minimap.getBoundingClientRect = () => makeDomRect(0, 0, 0, 0);

    const drawer = document.createElement('aside');
    drawer.className = 'tree-focus-drawer';
    drawer.getBoundingClientRect = () => makeDomRect(0, 520, 390, 324);

    container.append(minimap, drawer);
    document.body.append(container);

    const insets = measureSafeViewportInsets({
      container,
      viewportWidth: 390,
      viewportHeight: 796,
      includeDrawer: true,
    });
    // Container bottom is 48 + 796 = 844; drawer top is 520 -> 844 - 520 + 12 = 336
    expect(insets.bottom).toBe(336);
    expect(insets.right).toBe(58);
  });

  it('handles null container and fallback element measurements cleanly', () => {
    const insets = measureSafeViewportInsets({
      container: null,
      viewportWidth: 1000,
      viewportHeight: 700,
      includeDrawer: true,
    });
    expect(insets).toEqual({
      top: 68,
      right: 138,
      bottom: 28,
      left: 20,
      viewportWidth: 1000,
      viewportHeight: 700,
    });
  });

  it('computes zero delta when target is completely inside safe viewport and minimal delta when outside', () => {
    const insets = {
      top: 80,
      right: 140,
      bottom: 120,
      left: 20,
      viewportWidth: 1280,
      viewportHeight: 800,
    };

    // Completely inside [20..1140] x [80..680]
    expect(computeMinimalSafeViewportDelta({ left: 200, top: 200, right: 380, bottom: 260 }, insets)).toEqual(
      { dx: 0, dy: 0 }
    );

    // Clipped behind top toolbar and left edge
    expect(computeMinimalSafeViewportDelta({ left: 5, top: 40, right: 185, bottom: 100 }, insets)).toEqual({
      dx: 15,
      dy: 40,
    });

    // Clipped behind right drawer/controls and bottom minimap
    expect(
      computeMinimalSafeViewportDelta({ left: 1020, top: 640, right: 1200, bottom: 710 }, insets)
    ).toEqual({ dx: -60, dy: -30 });

    // Oversized target centers inside safe rectangle
    expect(computeMinimalSafeViewportDelta({ left: 0, top: 0, right: 1300, bottom: 700 }, insets)).toEqual({
      dx: -70,
      dy: 30,
    });

    // Collapsed/inverted safe rectangle falls back to viewport center
    const collapsed = {
      top: 450,
      right: 700,
      bottom: 450,
      left: 700,
      viewportWidth: 1200,
      viewportHeight: 800,
    };
    expect(
      computeMinimalSafeViewportDelta({ left: 100, top: 100, right: 200, bottom: 200 }, collapsed)
    ).toEqual({ dx: 450, dy: 250 });
  });

  it('detects prefers-reduced-motion safely', () => {
    const origMatchMedia = window.matchMedia;
    try {
      window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
      expect(prefersReducedMotion()).toBe(true);
      window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
      expect(prefersReducedMotion()).toBe(false);
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
