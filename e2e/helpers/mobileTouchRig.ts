import type { Browser, BrowserContext, CDPSession, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { waitForScrollSettled } from './deterministicWait.js';

export interface MobileTouchProfile {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
  readonly userAgent: string;
}

export const MOBILE_TOUCH_PROFILES = {
  iphone390: {
    name: '390x844-touch',
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  android412: {
    name: '412x915-touch',
    width: 412,
    height: 915,
    deviceScaleFactor: 3,
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  ipad820: {
    name: '820x1180-ipad-touch',
    width: 820,
    height: 1180,
    deviceScaleFactor: 2,
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  },
} as const satisfies Record<string, MobileTouchProfile>;

export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface SelectionDangerZone {
  readonly name: string;
  readonly rect: ViewportRect;
}

export interface TouchTargetViolation {
  readonly kind: 'too_small' | 'occluded' | 'clipped_by_header';
  readonly label: string;
  readonly tag: string;
  readonly selectorHint: string;
  readonly rect: ViewportRect;
  readonly detail: string;
}

export interface TouchTargetAuditResult {
  readonly checkedCount: number;
  readonly violations: readonly TouchTargetViolation[];
}

export interface RuntimeErrorCollectors {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedResponses: string[];
}

function requireDefined<T>(value: T | null | undefined, message: string): T {
  expect(value, message).not.toBeNull();
  expect(value, message).toBeDefined();
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

export function rectsIntersect(a: ViewportRect, b: ViewportRect, tolerancePx = 0.5): boolean {
  return (
    a.left < b.right - tolerancePx &&
    a.right > b.left + tolerancePx &&
    a.top < b.bottom - tolerancePx &&
    a.bottom > b.top + tolerancePx
  );
}

export async function createMobileTouchContext(
  browser: Browser,
  profile: MobileTouchProfile,
  colorScheme: 'dark' | 'light' = 'dark'
): Promise<BrowserContext> {
  return browser.newContext({
    viewport: { width: profile.width, height: profile.height },
    deviceScaleFactor: profile.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    colorScheme,
    userAgent: profile.userAgent,
    ignoreHTTPSErrors: true,
  });
}

export async function applyMobileTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((nextTheme) => {
    window.localStorage.setItem('kinloom-theme', nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    document.documentElement.style.colorScheme = nextTheme;
    window.dispatchEvent(new CustomEvent('kinloom-theme-change', { detail: nextTheme }));
  }, theme);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme')))
    .toBe(theme);
}

export function attachMobileRuntimeCollectors(page: Page): RuntimeErrorCollectors {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (
        text.includes('violates the following Content Security Policy directive') ||
        text.includes('Content Security Policy')
      ) {
        return;
      }
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() === 404 && !res.url().includes('favicon')) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  return { consoleErrors, pageErrors, failedResponses };
}

export async function dispatchTouchGesture(
  page: Page,
  params: {
    readonly startX: number;
    readonly startY: number;
    readonly endX: number;
    readonly endY: number;
    readonly steps?: number;
    readonly stepDelayMs?: number;
    readonly holdStartMs?: number;
  }
): Promise<void> {
  const { startX, startY, endX, endY, steps = 10, stepDelayMs = 14, holdStartMs = 0 } = params;
  const browserName = page.context().browser()?.browserType().name();
  if (browserName !== 'chromium') {
    await page.evaluate(
      async ({ sx, sy, ex, ey, totalSteps, delayMs, holdMs }) => {
        const target = document.elementFromPoint(Math.round(sx), Math.round(sy));
        if (!target) {
          throw new Error(`No hit element at (${Math.round(sx)}, ${Math.round(sy)}) for touch gesture`);
        }
        const dispatchPointer = (type: string, x: number, y: number, buttons: number): void => {
          const event = new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            clientX: Math.round(x),
            clientY: Math.round(y),
            button: buttons > 0 ? 0 : -1,
            buttons,
            width: 24,
            height: 24,
            pressure: buttons > 0 ? 0.6 : 0,
          });
          target.dispatchEvent(event);
        };
        dispatchPointer('pointerdown', sx, sy, 1);
        if (holdMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, holdMs));
        }
        for (let i = 1; i <= totalSteps; i += 1) {
          const t = i / totalSteps;
          dispatchPointer('pointermove', sx + (ex - sx) * t, sy + (ey - sy) * t, 1);
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }
        dispatchPointer('pointerup', ex, ey, 0);
      },
      {
        sx: startX,
        sy: startY,
        ex: endX,
        ey: endY,
        totalSteps: steps,
        delayMs: stepDelayMs,
        holdMs: holdStartMs,
      }
    );
    // Allow Lightbox's 320ms double-tap smart-zoom window to clear between consecutive synthetic swipes.
    // anti-flake-allow: 320ms double-tap gesture cooldown between synthetic swipes
    await page.waitForTimeout(320);
    return;
  }

  const cdp: CDPSession = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { id: 0, x: Math.round(startX), y: Math.round(startY), radiusX: 12, radiusY: 12, force: 0.6 },
      ],
    });
    if (holdStartMs > 0) {
      // anti-flake-allow: CDP synthetic touch gesture hold-start pacing
      await page.waitForTimeout(holdStartMs);
    }
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const x = Math.round(startX + (endX - startX) * t);
      const y = Math.round(startY + (endY - startY) * t);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ id: 0, x, y, radiusX: 12, radiusY: 12, force: 0.6 }],
      });
      if (stepDelayMs > 0) {
        // anti-flake-allow: CDP synthetic touch gesture step pacing
        await page.waitForTimeout(stepDelayMs);
      }
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    // Allow Chromium's post-swipe GestureProvider/TapSuppressionController window (300ms)
    // to clear before subsequent synthetic taps on another CDP session.
    // anti-flake-allow: Chromium 300ms TapSuppressionController gesture cooldown
    await page.waitForTimeout(320);
  } finally {
    await cdp.detach();
  }
}

export async function tapPointRaw(page: Page, x: number, y: number): Promise<void> {
  await page.touchscreen.tap(Math.round(x), Math.round(y));
}

export async function tapVisibleCenterRaw(
  page: Page,
  locator: Locator,
  label: string
): Promise<ViewportRect> {
  await expect(locator, `Expected "${label}" to be visible before tapping`).toBeVisible();
  const box = requireDefined(await locator.boundingBox(), `Expected visible bounding box for "${label}"`);
  const viewport = requireDefined(page.viewportSize(), 'Expected viewportSize to be configured');
  const rect: ViewportRect = {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
  expect(
    rect.top >= 0 && rect.bottom <= viewport.height && rect.left >= 0 && rect.right <= viewport.width,
    `Trigger "${label}" is not fully inside visible viewport (${viewport.width}x${viewport.height}): rect=${JSON.stringify(rect)}`
  ).toBe(true);
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const hitCheck = await locator.evaluate(
    (el, pt) => {
      const hit = document.elementFromPoint(pt.x, pt.y);
      const ok = Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el)));
      return {
        ok,
        hitDesc: hit
          ? `${hit.tagName.toLowerCase()}.${String(hit.className)}[${hit.textContent?.trim().slice(0, 30) ?? ''}]`
          : 'null',
      };
    },
    { x: cx, y: cy }
  );
  expect(
    hitCheck.ok,
    `Trigger "${label}" at (${Math.round(cx)},${Math.round(cy)}) is occluded by ${hitCheck.hitDesc}`
  ).toBe(true);
  await tapPointRaw(page, cx, cy);
  return rect;
}

/**
 * Creates a live DOM Selection across `phrase` inside `containerSelector` and triggers
 * selectionchange + touchend so mobile touch selection UI reacts identically to long-press selection.
 */
export async function selectTextPhraseOnTouch(
  page: Page,
  containerSelector: string,
  phrase: string
): Promise<ViewportRect> {
  const container = page.locator(containerSelector).first();
  await expect(container, `Expected selectable container "${containerSelector}" to be visible`).toBeVisible();
  await container.evaluate((el) => {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );

  const selRect = await container.evaluate((el, targetPhrase) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const segments: Array<{ readonly node: Text; readonly start: number; readonly end: number }> = [];
    let full = '';
    let node = walker.nextNode();
    while (node !== null) {
      const parentEl = node.parentElement;
      if (!parentEl?.closest('[data-discussion-ignore="true"]')) {
        const value = node.nodeValue ?? '';
        if (value.length > 0) {
          const start = full.length;
          full += value;
          segments.push({ node: node as Text, start, end: full.length });
        }
      }
      node = walker.nextNode();
    }
    const idx = full.indexOf(targetPhrase);
    if (idx === -1) {
      return null;
    }
    const endIdx = idx + targetPhrase.length;
    const startSeg = segments.find((s) => idx >= s.start && idx < s.end);
    const endSeg = segments.find((s) => endIdx > s.start && endIdx <= s.end);
    if (!startSeg || !endSeg) {
      return null;
    }
    const range = document.createRange();
    range.setStart(startSeg.node, idx - startSeg.start);
    range.setEnd(endSeg.node, endIdx - endSeg.start);
    let rect = range.getBoundingClientRect();
    if (rect.top < 110 || rect.bottom > window.innerHeight - 110) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      rect = range.getBoundingClientRect();
    }
    const sel = window.getSelection();
    if (!sel) {
      return null;
    }
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  }, phrase);

  return requireDefined(selRect, `Could not locate selectable phrase "${phrase}" in "${containerSelector}"`);
}

/**
 * Invariant 1 — Mobile OS Selection Safe-Zone Collision Detector.
 * Models Android Chrome / iOS Safari floating text callout above the selection,
 * touch teardrop handles below the selection, Chrome Android bottom Touch-to-Search bar,
 * and the sticky top header. Asserts ZERO overlap with all four danger zones,
 * full viewport containment, >= 44px touch buttons, and direct hit-testing via elementFromPoint.
 */
export async function assertSelectionActionBarSafeOnTouch(
  _page: Page,
  selRect: ViewportRect,
  actionBarLocator: Locator,
  label: string
): Promise<ViewportRect> {
  await expect(actionBarLocator, `Selection action bar did not appear for ${label}`).toBeVisible({
    timeout: 3000,
  });

  const metrics = await actionBarLocator.evaluate((barEl) => {
    const rect = barEl.getBoundingClientRect();
    const header = document.querySelector<HTMLElement>('header');
    let stickyHeaderBottom = 0;
    if (header && header.getAttribute('data-hidden') !== 'true') {
      const hr = header.getBoundingClientRect();
      if (hr.height > 0 && hr.bottom > 0) {
        stickyHeaderBottom = Math.max(0, hr.bottom);
      }
    }
    const buttons = [...barEl.querySelectorAll<HTMLElement>('button')].map((btn) => {
      const br = btn.getBoundingClientRect();
      const cx = br.left + br.width / 2;
      const cy = br.top + br.height / 2;
      const hitEl = document.elementFromPoint(cx, cy);
      const hitOk = Boolean(hitEl && (hitEl === btn || btn.contains(hitEl)));
      return {
        text: (btn.textContent ?? '').trim() || btn.getAttribute('aria-label') || 'button',
        width: br.width,
        height: br.height,
        hitOk,
        hitTag: hitEl ? `${hitEl.tagName.toLowerCase()}.${hitEl.className}` : 'null',
      };
    });
    return {
      barRect: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      stickyHeaderBottom,
      buttons,
    };
  });

  const { barRect, viewport, stickyHeaderBottom, buttons } = metrics;

  expect(
    barRect.left >= -0.5 &&
      barRect.right <= viewport.width + 0.5 &&
      barRect.top >= -0.5 &&
      barRect.bottom <= viewport.height + 0.5,
    `${label}: Selection action bar overflows viewport (${viewport.width}x${viewport.height}): ${JSON.stringify(barRect)}`
  ).toBe(true);

  const dangerZones: SelectionDangerZone[] = [
    {
      name: 'Android/iOS OS Floating Callout Zone (above selection)',
      rect: {
        left: Math.max(0, selRect.left - 40),
        right: Math.min(viewport.width, selRect.right + 40),
        top: Math.max(0, selRect.top - 72),
        bottom: selRect.top + 8,
        width: Math.min(viewport.width, selRect.right + 40) - Math.max(0, selRect.left - 40),
        height: selRect.top + 8 - Math.max(0, selRect.top - 72),
      },
    },
    {
      name: 'Touch Selection Teardrop Handles Zone (below selection)',
      rect: {
        left: Math.max(0, selRect.left - 24),
        right: Math.min(viewport.width, selRect.right + 24),
        top: selRect.bottom - 4,
        bottom: Math.min(viewport.height, selRect.bottom + 36),
        width: Math.min(viewport.width, selRect.right + 24) - Math.max(0, selRect.left - 24),
        height: Math.min(viewport.height, selRect.bottom + 36) - (selRect.bottom - 4),
      },
    },
    {
      name: 'Mobile Bottom Browser / Touch-to-Search Zone',
      rect: {
        left: 0,
        right: viewport.width,
        top: viewport.height - 76,
        bottom: viewport.height,
        width: viewport.width,
        height: 76,
      },
    },
  ];

  if (stickyHeaderBottom > 0) {
    dangerZones.push({
      name: 'Sticky Header Occlusion Zone',
      rect: {
        left: 0,
        right: viewport.width,
        top: 0,
        bottom: stickyHeaderBottom,
        width: viewport.width,
        height: stickyHeaderBottom,
      },
    });
  }

  for (const zone of dangerZones) {
    expect(
      rectsIntersect(barRect, zone.rect),
      `${label}: Selection action bar collides with ${zone.name}! bar=${JSON.stringify(barRect)} vs zone=${JSON.stringify(zone.rect)} (selection=${JSON.stringify(selRect)})`
    ).toBe(false);
  }

  expect(buttons.length, `${label}: Expected action buttons inside selection bar`).toBeGreaterThanOrEqual(2);
  for (const btn of buttons) {
    expect(
      btn.height,
      `${label}: Button "${btn.text}" height < 44px (${btn.height}px)`
    ).toBeGreaterThanOrEqual(43.5);
    expect(btn.hitOk, `${label}: Button "${btn.text}" occluded at center by ${btn.hitTag}`).toBe(true);
  }

  return barRect;
}

/**
 * Invariant 2 — In-Viewport Post-Tap Response Contract.
 * Taps a visible trigger via raw `touchscreen.tap(cx, cy)` without Playwright auto-scrolling,
 * then asserts that the resulting response element is rendered inside the current visible viewport
 * and hit-testable via `document.elementFromPoint` within `timeoutMs`.
 */
export async function tapAndAssertInViewportResponse(
  page: Page,
  triggerLocator: Locator,
  responseLocator: Locator,
  label: string,
  timeoutMs = 800
): Promise<ViewportRect> {
  await tapVisibleCenterRaw(page, triggerLocator, `${label} trigger`);

  await expect
    .poll(
      async () => {
        const count = await responseLocator.count();
        if (count === 0) {
          return { ok: false, detail: `${label}: response element did not mount` };
        }
        const probe = await responseLocator.first().evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const style = window.getComputedStyle(el);
          const visible =
            style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          const inViewport =
            rect.top >= -1 && rect.bottom <= vh + 1 && rect.left >= -1 && rect.right <= vw + 1;
          const cx = Math.min(vw - 2, Math.max(2, rect.left + rect.width / 2));
          const cy = Math.min(vh - 2, Math.max(2, rect.top + rect.height / 2));
          const hitEl = document.elementFromPoint(cx, cy);
          const hitOk = Boolean(hitEl && (hitEl === el || el.contains(hitEl) || hitEl.contains(el)));
          return {
            visible,
            inViewport,
            hitOk,
            rect: {
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              right: Math.round(rect.right),
              bottom: Math.round(rect.bottom),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            vw,
            vh,
            hitTag: hitEl ? `${hitEl.tagName.toLowerCase()}.${String(hitEl.className)}` : 'null',
          };
        });
        if (!probe.visible) {
          return {
            ok: false,
            detail: `${label}: response mounted but hidden (rect=${JSON.stringify(probe.rect)})`,
          };
        }
        if (!probe.inViewport) {
          return {
            ok: false,
            detail: `${label}: response rendered OFF-SCREEN outside viewport (${probe.vw}x${probe.vh}): rect=${JSON.stringify(probe.rect)}`,
          };
        }
        if (!probe.hitOk) {
          return {
            ok: false,
            detail: `${label}: response in viewport (${JSON.stringify(probe.rect)}) but occluded by ${probe.hitTag}`,
          };
        }
        return { ok: true, detail: 'ok' };
      },
      {
        timeout: timeoutMs,
        intervals: [50, 100, 150],
        message: `${label}: expected in-viewport post-tap response`,
      }
    )
    .toEqual({ ok: true, detail: 'ok' });

  const box = requireDefined(
    await responseLocator.first().boundingBox(),
    `${label}: missing bounding box for response element`
  );
  return {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

/**
 * Invariant 3 — Touch Hit-Target, Header-Clip & Occlusion Audit.
 * Audits every visible interactive control in the current viewport (or inside the active
 * top-layer modal `<dialog open>`). Enforces >= 44px touch targets with narrow documented
 * exemptions only for inline prose links / footnote superscripts / inline `<mark>` buttons /
 * inputs wrapped in a >= 44px `<label>`.
 */
export async function auditTouchTargetsInViewport(
  page: Page,
  options: {
    readonly routeLabel: string;
    readonly checkHeaderOverlapAtTop?: boolean;
  }
): Promise<TouchTargetAuditResult> {
  const { checkHeaderOverlapAtTop = false } = options;

  return page.evaluate((checkTopClip) => {
    const INTERACTIVE_SELECTOR =
      'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="menuitem"], [role="switch"]';
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const openModals = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')];
    const activeModal = openModals.length > 0 ? (openModals[openModals.length - 1] ?? null) : null;
    const scopeRoot: ParentNode = activeModal ?? document;

    const header = activeModal ? null : document.querySelector<HTMLElement>('header');
    let stickyHeaderBottom = 0;
    if (header && header.getAttribute('data-hidden') !== 'true') {
      const hr = header.getBoundingClientRect();
      if (hr.height > 0 && hr.bottom > 0 && hr.top <= 2) {
        stickyHeaderBottom = hr.bottom;
      }
    }
    let stickySubBarBottom = stickyHeaderBottom;
    if (!activeModal && window.scrollY > 12) {
      for (const stickyEl of document.querySelectorAll<HTMLElement>('[data-stuck="true"]')) {
        const sr = stickyEl.getBoundingClientRect();
        if (sr.height > 0 && sr.bottom > stickySubBarBottom && sr.top <= stickyHeaderBottom + 4) {
          stickySubBarBottom = sr.bottom;
        }
      }
    }
    let fixedBottomDockTop = vh;
    if (!activeModal) {
      for (const fixedEl of document.querySelectorAll<HTMLElement>('aside, footer, div[role="region"]')) {
        const fcs = window.getComputedStyle(fixedEl);
        if (fcs.position === 'fixed') {
          const fr = fixedEl.getBoundingClientRect();
          if (fr.height > 0 && fr.bottom >= vh - 8 && fr.top > vh * 0.55) {
            // Account for extended touch-scrub hit target immediately above fixed media docks
            fixedBottomDockTop = Math.min(fixedBottomDockTop, fr.top - 44);
          }
        }
      }
    }

    const isInlineProseExemption = (el: HTMLElement): boolean => {
      const tag = el.tagName.toUpperCase();
      const cls = typeof el.className === 'string' ? el.className : (el.getAttribute('class') ?? '');
      if (tag === 'A' && !el.closest('header, nav')) {
        const inProse = Boolean(el.closest('p, li, blockquote, dd, td, .archival-md'));
        const hasPillStyle =
          cls.includes('pill') || cls.includes('btn') || cls.includes('card') || cls.includes('tab');
        if (inProse && !hasPillStyle) {
          return true;
        }
      }
      if (el.closest('sup') || el.hasAttribute('data-footnote-ref')) {
        return true;
      }
      if (tag === 'BUTTON' && el.closest('mark')) {
        return true;
      }
      if (tag === 'INPUT') {
        const inputType = (el as HTMLInputElement).type;
        if (inputType === 'checkbox' || inputType === 'radio') {
          const parentLabel = el.closest('label');
          if (parentLabel) {
            const lr = parentLabel.getBoundingClientRect();
            if (lr.height >= 43.5) {
              return true;
            }
          }
        }
      }
      return false;
    };

    const isClippedHiddenByAncestor = (el: HTMLElement, rect: DOMRect): boolean => {
      let cur = el.parentElement;
      while (cur && cur !== document.body) {
        const cs = window.getComputedStyle(cur);
        if (
          cs.overflowX === 'hidden' ||
          cs.overflowX === 'clip' ||
          cs.overflowY === 'hidden' ||
          cs.overflowY === 'clip' ||
          cs.overflowX === 'auto' ||
          cs.overflowX === 'scroll'
        ) {
          const pr = cur.getBoundingClientRect();
          if (
            rect.right <= pr.left + 1 ||
            rect.left >= pr.right - 1 ||
            rect.bottom <= pr.top + 1 ||
            rect.top >= pr.bottom - 1
          ) {
            return true;
          }
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const violations: Array<{
      readonly kind: 'too_small' | 'occluded' | 'clipped_by_header';
      readonly label: string;
      readonly tag: string;
      readonly selectorHint: string;
      readonly rect: ViewportRect;
      readonly detail: string;
    }> = [];
    let checkedCount = 0;

    const nodes = [...scopeRoot.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)];
    for (const el of nodes) {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') {
        continue;
      }
      if (el.closest('[inert], [aria-hidden="true"]')) {
        continue;
      }
      const closedDetails = el.closest('details:not([open])');
      if (closedDetails && !el.closest('summary')) {
        continue;
      }
      const style = window.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) === 0 ||
        style.pointerEvents === 'none'
      ) {
        continue;
      }
      // Skip sr-only / skip-to-content offscreen links until focused, and SVG diagram nodes inside zoomable 2D canvases.
      const elClass = typeof el.className === 'string' ? el.className : (el.getAttribute('class') ?? '');
      if (elClass.includes('skip-to-content') || elClass.includes('visually-hidden')) {
        continue;
      }
      if (el.closest('svg.tree-canvas')) {
        continue;
      }

      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) {
        continue;
      }
      if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) {
        continue;
      }
      if (isClippedHiddenByAncestor(el, rect)) {
        continue;
      }

      // Skip elements partially scrolled above the top edge or behind sticky sub-bars during mid-page scroll
      const inHeader = Boolean(header?.contains(el));
      const inStickySubBar = Boolean(el.closest('[data-stuck="true"]'));
      const effectiveTopOcclusion = inStickySubBar ? stickyHeaderBottom : stickySubBarBottom;
      const partlyBehindStickyHeader =
        !inHeader && effectiveTopOcclusion > 0 && rect.top < effectiveTopOcclusion - 1;
      if ((partlyBehindStickyHeader || (!inHeader && rect.top < 0)) && window.scrollY > 12) {
        continue;
      }

      checkedCount += 1;
      const label =
        (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60) || el.tagName.toLowerCase();
      const selectorHint = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(el.className)
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .join('.')}`;
      const vRect: ViewportRect = {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      };

      if (
        checkTopClip &&
        !inHeader &&
        window.scrollY <= 4 &&
        stickyHeaderBottom > 0 &&
        rect.top < stickyHeaderBottom - 1
      ) {
        violations.push({
          kind: 'clipped_by_header',
          label,
          tag: el.tagName.toLowerCase(),
          selectorHint,
          rect: vRect,
          detail: `Top (${vRect.top}px) is clipped behind sticky header (bottom=${Math.round(stickyHeaderBottom)}px)`,
        });
      }

      const exempt = isInlineProseExemption(el);
      if (!exempt) {
        const minTarget = 43.5;
        if (rect.height < minTarget || rect.width < minTarget) {
          violations.push({
            kind: 'too_small',
            label,
            tag: el.tagName.toLowerCase(),
            selectorHint,
            rect: vRect,
            detail: `Touch target ${vRect.width}x${vRect.height}px < 44x44px`,
          });
        }
      }

      // Hit-test center point if center is inside viewport and not under sticky header / fixed bottom dock during scroll
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const underBottomDock = !inHeader && window.scrollY > 12 && cy >= fixedBottomDockTop;
      if (
        cx > 1 &&
        cx < vw - 1 &&
        cy > (inHeader ? 1 : stickyHeaderBottom + 1) &&
        cy < vh - 1 &&
        !underBottomDock
      ) {
        const hit = document.elementFromPoint(cx, cy);
        const parentLabel = el.closest('label');
        const hitOk = Boolean(
          hit &&
            (hit === el ||
              el.contains(hit) ||
              (parentLabel && (hit === parentLabel || parentLabel.contains(hit))))
        );
        if (!hitOk) {
          const hitDesc = hit
            ? `${hit.tagName.toLowerCase()}.${String(hit.className).split(/\s+/).slice(0, 2).join('.')}`
            : 'null';
          violations.push({
            kind: 'occluded',
            label,
            tag: el.tagName.toLowerCase(),
            selectorHint,
            rect: vRect,
            detail: `Center (${Math.round(cx)},${Math.round(cy)}) hit ${hitDesc} instead of control`,
          });
        }
      }
    }

    return { checkedCount, violations };
  }, checkHeaderOverlapAtTop);
}

/**
 * Invariant 4 — Discussion Mode Readable-Prose Coverage Check.
 * Verifies every visible biography heading, summary intro, collapsed preview, and timeline
 * prose block is selectable inside `[data-discussion-field]` AND exposes an unclipped, visible
 * `"Comment on section"` button even before expanding collapsed biographies.
 */
export async function assertDiscussionModeProseCoverage(page: Page): Promise<void> {
  const report = await page.evaluate(() => {
    const issues: string[] = [];

    const isClippedByOverflowAncestor = (el: HTMLElement): { clipped: boolean; detail: string } => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return { clipped: true, detail: 'zero dimensions' };
      }
      let cur = el.parentElement;
      while (cur && cur !== document.body) {
        const cs = window.getComputedStyle(cur);
        if (cs.overflowY === 'hidden' || cs.overflowY === 'clip') {
          const pr = cur.getBoundingClientRect();
          if (rect.bottom > pr.bottom + 1 || rect.top < pr.top - 1) {
            return {
              clipped: true,
              detail: `button bottom=${Math.round(rect.bottom)}px exceeds clipping container "${cur.className}" bottom=${Math.round(pr.bottom)}px`,
            };
          }
        }
        cur = cur.parentElement;
      }
      return { clipped: false, detail: '' };
    };

    const bioArticles = [...document.querySelectorAll<HTMLElement>('#person-biography article')];
    if (bioArticles.length === 0) {
      issues.push('No biography articles found inside #person-biography');
    }

    for (const [idx, article] of bioArticles.entries()) {
      const titleEl = article.querySelector<HTMLElement>('h3');
      if (titleEl && !titleEl.closest('[data-discussion-field]')) {
        issues.push(
          `Biography #${idx + 1} heading "${(titleEl.textContent ?? '').trim()}" is NOT inside [data-discussion-field] (cannot highlight title)`
        );
      }
      const summaryEl = article.querySelector<HTMLElement>('p[class*="person-biography-summary"]');
      if (summaryEl && !summaryEl.closest('[data-discussion-field]')) {
        issues.push(
          `Biography #${idx + 1} summary intro is NOT inside [data-discussion-field] (cannot highlight summary)`
        );
      }

      const commentButtons = [...article.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
        (b.textContent ?? '').includes('Comment on section')
      );
      if (commentButtons.length === 0) {
        issues.push(`Biography #${idx + 1} has NO "Comment on section" button`);
      } else {
        const unclipped = commentButtons.filter((btn) => !isClippedByOverflowAncestor(btn).clipped);
        const firstCommentBtn = commentButtons[0];
        if (unclipped.length === 0 && firstCommentBtn) {
          const firstClip = isClippedByOverflowAncestor(firstCommentBtn);
          issues.push(
            `Biography #${idx + 1} "Comment on section" button is CLIPPED while preview is collapsed (${firstClip.detail})`
          );
        }
      }
    }

    const timelineArticles = [...document.querySelectorAll<HTMLElement>('#person-timeline article')].slice(
      0,
      3
    );
    for (const [idx, article] of timelineArticles.entries()) {
      const hasField = Boolean(article.querySelector('[data-discussion-field]'));
      const commentBtn = [...article.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        (b.textContent ?? '').includes('Comment on section')
      );
      if (!hasField) {
        issues.push(`Timeline card #${idx + 1} lacks [data-discussion-field]`);
      }
      if (!commentBtn || isClippedByOverflowAncestor(commentBtn).clipped) {
        issues.push(`Timeline card #${idx + 1} lacks an unclipped "Comment on section" button`);
      }
    }

    return issues;
  });

  expect(report, `Discussion Mode prose coverage failures:\n${report.join('\n')}`).toEqual([]);
}

/**
 * Invariant 5 — Mobile Lightbox Touch Flow Audit.
 * Verifies:
 * 1) Immediate visible annotation button in mobile chrome when Discussion Mode is ON.
 * 2) Stage prev/next floating arrows do not overlap the main manuscript image on touch mobile.
 * 3) Bottom-sheet header bar responds to taps on the grab handle and left side (not only the "Details" word).
 * 4) Real CDP touch swipe wrap-around (1/N -> N/N -> 1/N -> 2/N) updates counter, loads image cleanly,
 *    scrolls the active filmstrip thumbnail into the visible strip viewport, and leaves zero stale
 *    focus/active highlight on thumbnail #1.
 * 5) Real CDP touch drag draws a photo region box without scrolling the underlying page and persists a note.
 */
export async function auditMobileLightboxTouchFlow(
  page: Page,
  options: {
    readonly annotationNote: string;
    readonly onCaptureScreenshot?: (name: string) => Promise<void>;
  }
): Promise<void> {
  const dialog = page.locator('dialog[open]').last();
  await expect(dialog, 'Expected Lightbox <dialog open> to be visible').toBeVisible();

  // 1) Immediate annotation affordance visible without expanding Details
  const annotateBtn = dialog
    .locator('header button, footer button, [data-testid="lightbox-mobile-annotate-btn"]')
    .filter({ hasText: /Annotate|Mark area|Pin note/i })
    .first();
  await expect(
    annotateBtn,
    'Expected immediate Annotate / Mark area button visible in mobile Lightbox chrome when Discussion Mode is ON (without opening Details)'
  ).toBeVisible({ timeout: 1500 });
  const annotateBox = requireDefined(
    await annotateBtn.boundingBox(),
    'Missing bounding box for mobile Lightbox Annotate button'
  );
  expect(annotateBox.height, 'Mobile Lightbox Annotate button < 44px').toBeGreaterThanOrEqual(43.5);

  // 2) Prev/Next floating arrows must NOT overlap the main image canvas on touch mobile
  const arrowOverlap = await dialog.evaluate((dlg) => {
    const img = dlg.querySelector<HTMLImageElement>('img[class*="archival-lightbox-image"]');
    if (!img) {
      return { overlapping: false, detail: 'no stage img' };
    }
    const imgRect = img.getBoundingClientRect();
    const navButtons = [...dlg.querySelectorAll<HTMLButtonElement>('button[class*="archival-lightbox-nav"]')];
    for (const btn of navButtons) {
      const style = window.getComputedStyle(btn);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) === 0
      ) {
        continue;
      }
      const br = btn.getBoundingClientRect();
      if (br.width <= 0 || br.height <= 0) {
        continue;
      }
      const intersects =
        br.left < imgRect.right - 1 &&
        br.right > imgRect.left + 1 &&
        br.top < imgRect.bottom - 1 &&
        br.bottom > imgRect.top + 1;
      if (intersects) {
        return {
          overlapping: true,
          detail: `Nav button "${btn.getAttribute('aria-label')}" (${Math.round(br.left)},${Math.round(br.top)},${Math.round(br.width)}x${Math.round(br.height)}) overlaps stage image (${Math.round(imgRect.left)},${Math.round(imgRect.top)},${Math.round(imgRect.width)}x${Math.round(imgRect.height)})`,
        };
      }
    }
    return { overlapping: false, detail: '' };
  });
  expect(
    arrowOverlap.overlapping,
    `Floating stage nav arrows overlap manuscript on mobile touch: ${arrowOverlap.detail}`
  ).toBe(false);

  // 3) Bottom-sheet header bar full-width tap responsiveness (grab handle top-center AND left title area)
  const mobileHandle = dialog.locator('button[class*="archival-lightbox-mobile-handle"]').first();
  await expect(mobileHandle, 'Expected mobile folio bottom-sheet handle button').toBeVisible();
  const handleBox = requireDefined(
    await mobileHandle.boundingBox(),
    'Missing bounding box for bottom-sheet handle'
  );
  expect(
    handleBox.height,
    `Bottom-sheet header row height ${handleBox.height}px < 48px`
  ).toBeGreaterThanOrEqual(47.5);
  const initialExpanded = await mobileHandle.getAttribute('aria-expanded');
  expect(initialExpanded).toBe('false');

  // Tap top-center grab handle pill (NOT the "Details" word on the right!)
  await tapPointRaw(page, handleBox.x + handleBox.width * 0.5, handleBox.y + 8);
  await expect(
    mobileHandle,
    'Tapping grab-handle pill at top-center of bottom-sheet header did not expand Details drawer'
  ).toHaveAttribute('aria-expanded', 'true', { timeout: 1000 });

  // Tap left side of header bar to collapse back
  const openHandleBox = requireDefined(
    await mobileHandle.boundingBox(),
    'Missing bounding box for open bottom-sheet handle'
  );
  await tapPointRaw(page, openHandleBox.x + 36, openHandleBox.y + openHandleBox.height * 0.5);
  await expect(
    mobileHandle,
    'Tapping left side of bottom-sheet header bar did not collapse Details drawer'
  ).toHaveAttribute('aria-expanded', 'false', { timeout: 1000 });

  // 4) Real CDP touch swipe wrap-around (1/N -> N/N -> 1/N -> 2/N) + Filmstrip Active-Sync + Clean image load
  const counterEl = dialog.locator('[class*="archival-lightbox-counter"]').first();
  const initialCounterText = ((await counterEl.textContent()) ?? '').trim();
  const match = requireDefined(
    /^(\d+)\s*\/\s*(\d+)$/.exec(initialCounterText),
    `Expected "1 / N" lightbox counter, got "${initialCounterText}"`
  );
  const totalItems = Number(match[2]);
  expect(
    totalItems,
    'Expected multi-item gallery (>= 8) to exercise filmstrip horizontal scrolling'
  ).toBeGreaterThanOrEqual(8);

  const stage = dialog.locator('[class*="archival-lightbox-stage"]').first();
  const stageBox = requireDefined(await stage.boundingBox(), 'Missing bounding box for lightbox stage');
  const midY = stageBox.y + stageBox.height * 0.5;

  const assertSlideCleanAndFilmstripSynced = async (
    expectedIndex: number,
    stepLabel: string
  ): Promise<void> => {
    await expect(counterEl, `${stepLabel}: counter mismatch`).toHaveText(
      `${expectedIndex + 1} / ${totalItems}`
    );

    // Wait for active image to load cleanly (no error status, naturalWidth > 0)
    await expect
      .poll(
        async () =>
          dialog.evaluate(() => {
            const errorFallback = document.querySelector('dialog[open] [data-image-status="error"]');
            const img = document.querySelector<HTMLImageElement>(
              'dialog[open] img[class*="archival-lightbox-image"]'
            );
            if (errorFallback) {
              return { ok: false, reason: 'rendered data-image-status="error"' };
            }
            if (!img) {
              return { ok: false, reason: 'missing stage img' };
            }
            const rect = img.getBoundingClientRect();
            const ok = img.complete && img.naturalWidth > 0 && rect.width >= 60 && rect.height >= 60;
            return {
              ok,
              reason: `complete=${img.complete} natural=${img.naturalWidth}x${img.naturalHeight} rect=${Math.round(rect.width)}x${Math.round(rect.height)}`,
            };
          }),
        { timeout: 4000, message: `${stepLabel}: stage image failed to load cleanly` }
      )
      .toMatchObject({ ok: true });

    // Assert filmstrip scrolled active thumbnail into visible strip viewport AND no stale focus/active on non-active thumb
    await expect
      .poll(
        async () =>
          dialog.evaluate((_dlg, idx) => {
            const nav = document.querySelector<HTMLElement>(
              'dialog[open] nav[class*="archival-lightbox-thumbs"]'
            );
            if (!nav) {
              return { ok: false, detail: 'missing filmstrip nav' };
            }
            const thumbs = [
              ...nav.querySelectorAll<HTMLButtonElement>('button[class*="archival-lightbox-thumb-btn"]'),
            ];
            const activeThumb = thumbs[idx];
            if (!activeThumb) {
              return { ok: false, detail: `missing thumb at index ${idx}` };
            }
            const navRect = nav.getBoundingClientRect();
            const thumbRect = activeThumb.getBoundingClientRect();
            const ariaCurrentOk = activeThumb.getAttribute('aria-current') === 'true';
            const inStripViewport =
              thumbRect.left >= navRect.left - 3 && thumbRect.right <= navRect.right + 3;
            const staleThumbs = thumbs
              .map((t, i) => ({
                index: i,
                ariaCurrent: t.getAttribute('aria-current'),
                isFocused: document.activeElement === t,
                focusVisible: t.matches(':focus-visible'),
              }))
              .filter((t) => t.index !== idx && (t.ariaCurrent === 'true' || t.isFocused || t.focusVisible));
            return {
              ok: ariaCurrentOk && inStripViewport && staleThumbs.length === 0,
              detail: `idx=${idx} ariaCurrent=${ariaCurrentOk} thumb=[${Math.round(thumbRect.left)},${Math.round(thumbRect.right)}] nav=[${Math.round(navRect.left)},${Math.round(navRect.right)}] scrollLeft=${Math.round(nav.scrollLeft)} stale=${JSON.stringify(staleThumbs)}`,
            };
          }, expectedIndex),
        { timeout: 2000, intervals: [80, 150, 250] }
      )
      .toMatchObject({ ok: true });
  };

  // Focus thumbnail #1 first (simulating a user tapping thumb #1 or opening from gallery) then swipe right to wrap 1 -> N!
  const firstThumb = dialog.locator('nav[class*="archival-lightbox-thumbs"] button').first();
  await tapVisibleCenterRaw(page, firstThumb, 'Thumbnail #1');
  await assertSlideCleanAndFilmstripSynced(0, 'Initial slide 1');

  // Swipe RIGHT (finger moves left -> right = previous = wrap to N)
  await dispatchTouchGesture(page, {
    startX: stageBox.x + stageBox.width * 0.2,
    startY: midY,
    endX: stageBox.x + stageBox.width * 0.82,
    endY: midY,
    steps: 10,
  });
  await assertSlideCleanAndFilmstripSynced(totalItems - 1, `Swipe wrap 1 -> ${totalItems}`);
  await options.onCaptureScreenshot?.('lightbox-swiped-last-slide');

  // Swipe LEFT (finger moves right -> left = next = wrap back to 1)
  await dispatchTouchGesture(page, {
    startX: stageBox.x + stageBox.width * 0.82,
    startY: midY,
    endX: stageBox.x + stageBox.width * 0.2,
    endY: midY,
    steps: 10,
  });
  await assertSlideCleanAndFilmstripSynced(0, `Swipe wrap ${totalItems} -> 1`);

  // Swipe LEFT again (1 -> 2)
  await dispatchTouchGesture(page, {
    startX: stageBox.x + stageBox.width * 0.82,
    startY: midY,
    endX: stageBox.x + stageBox.width * 0.2,
    endY: midY,
    steps: 10,
  });
  await assertSlideCleanAndFilmstripSynced(1, 'Swipe 1 -> 2');

  // 5) Draw a region box via real touch drag WITHOUT scrolling background page, then save photo note
  const bgScrollBefore = await page.evaluate(() => window.scrollY);
  await tapVisibleCenterRaw(page, annotateBtn, 'Mobile Lightbox Annotate button');

  const overlay = dialog.getByTestId('lightbox-region-overlay');
  await expect(overlay).toBeVisible();
  const overlayBox = requireDefined(
    await overlay.boundingBox(),
    'Missing bounding box for lightbox-region-overlay'
  );

  await dispatchTouchGesture(page, {
    startX: overlayBox.x + overlayBox.width * 0.24,
    startY: overlayBox.y + overlayBox.height * 0.24,
    endX: overlayBox.x + overlayBox.width * 0.68,
    endY: overlayBox.y + overlayBox.height * 0.62,
    steps: 12,
    stepDelayMs: 16,
  });

  const bgScrollAfter = await page.evaluate(() => window.scrollY);
  expect(bgScrollAfter, 'Drawing a photo region box via touch scrolled the background page!').toBe(
    bgScrollBefore
  );

  await expect(dialog.getByTestId('lightbox-region-draft-box')).toBeVisible({ timeout: 2000 });
  const photoTextarea = dialog.getByPlaceholder(/Who or what is shown/i);
  await expect(
    photoTextarea,
    'Expected photo annotation composer textarea to automatically become visible in viewport after touch-dragging a region box'
  ).toBeVisible({ timeout: 2000 });
  await options.onCaptureScreenshot?.('lightbox-region-drawn-composer');

  await photoTextarea.fill(options.annotationNote);
  const savePhotoBtn = dialog.getByRole('button', { name: 'Save Photo Note' });
  await savePhotoBtn.scrollIntoViewIfNeeded();
  await tapVisibleCenterRaw(page, savePhotoBtn, 'Save Photo Note button');

  await expect(dialog.getByRole('button', { name: 'Photo annotation 1' })).toBeVisible({ timeout: 3000 });
}

/**
 * Invariant 6 — Horizontal Overflow + Sticky Chrome Cleanliness on Touch Scroll.
 */
export async function assertCleanMobileScrollAndNoOverflow(page: Page, routeLabel: string): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow on ${routeLabel}: scrollWidth=${overflow.scrollWidth}, clientWidth=${overflow.clientWidth}`
  ).toBeLessThanOrEqual(overflow.clientWidth);

  const viewport = requireDefined(page.viewportSize(), 'Expected viewportSize to be configured');
  const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  if (maxScroll < 200) {
    return;
  }

  // Real touch scroll down then up
  await dispatchTouchGesture(page, {
    startX: viewport.width * 0.5,
    startY: viewport.height * 0.75,
    endX: viewport.width * 0.5,
    endY: viewport.height * 0.25,
    steps: 8,
  });
  await waitForScrollSettled(page);
  await dispatchTouchGesture(page, {
    startX: viewport.width * 0.5,
    startY: viewport.height * 0.3,
    endX: viewport.width * 0.5,
    endY: viewport.height * 0.78,
    steps: 8,
  });
  await waitForScrollSettled(page);

  const overflowAfterScroll = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflowAfterScroll.scrollWidth,
    `Horizontal overflow after touch scroll on ${routeLabel}`
  ).toBeLessThanOrEqual(overflowAfterScroll.clientWidth);
}
