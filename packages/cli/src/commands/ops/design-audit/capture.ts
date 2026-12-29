import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runWithConcurrency } from '../../records/runtime/primitives.js';
import { classifyDiscoveredNavLinks, type DiscoveredNavLink } from '../shared/routeDiscovery.js';
import { resolveDesignAuditArchetype } from './archetypes.js';
import type {
  DesignAuditCaptureRecord,
  DesignAuditClippedTextSample,
  DesignAuditFocusIssue,
  DesignAuditManifest,
  DesignAuditPlan,
  DesignAuditTelemetry,
  DesignAuditTheme,
  DesignAuditUiState,
} from './types.js';

export interface DesignAuditBrowserPage {
  emulateMedia?: (opts: {
    colorScheme?: 'light' | 'dark' | 'no-preference';
    contrast?: 'more' | 'no-preference';
    reducedMotion?: 'reduce' | 'no-preference';
  }) => Promise<void>;
  route?: (
    pattern: string,
    handler: (route: {
      fulfill: (opts: { status: number; contentType: string; body: string }) => Promise<void>;
      continue: () => Promise<void>;
    }) => Promise<void>
  ) => Promise<void>;
  goto: (url: string, opts?: { waitUntil?: string; timeout?: number | undefined }) => Promise<unknown>;
  waitForTimeout?: (ms: number) => Promise<void>;
  screenshot: (opts: {
    path: string;
    fullPage?: boolean | undefined;
    animations?: 'disabled' | 'allow' | undefined;
    caret?: 'hide' | 'initial';
  }) => Promise<unknown>;
  evaluate: <T = unknown>(fn: string | ((...args: never[]) => T)) => Promise<T>;
  addStyleTag?: (opts: { content: string }) => Promise<unknown>;
  keyboard?: { press: (key: string) => Promise<void> };
  close?: () => Promise<void>;
}

export interface DesignAuditCookieSpec {
  readonly name: string;
  readonly value: string;
  readonly url: string;
}

export interface DesignAuditBrowserContext {
  addCookies?: (cookies: readonly DesignAuditCookieSpec[]) => Promise<void>;
  newPage: () => Promise<DesignAuditBrowserPage>;
  close: () => Promise<void>;
}

export interface DesignAuditBrowser {
  newContext: (opts: {
    viewport: { width: number; height: number };
    deviceScaleFactor?: number;
    colorScheme?: 'light' | 'dark' | 'no-preference';
    contrast?: 'more' | 'no-preference';
    reducedMotion?: 'reduce' | 'no-preference';
    extraHTTPHeaders?: Readonly<Record<string, string>>;
  }) => Promise<DesignAuditBrowserContext>;
  close: () => Promise<void>;
}

export type DesignAuditBrowserFactory = () => Promise<DesignAuditBrowser>;

interface PlaywrightLauncherModule {
  readonly chromium: {
    launch: (opts: { headless: boolean }) => Promise<DesignAuditBrowser>;
  };
}

interface RawTelemetryWithStylesheets extends DesignAuditTelemetry {
  stylesheets?: ReadonlyArray<{ readonly href: string; readonly cssText: string }>;
  navLinks?: readonly DiscoveredNavLink[];
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function slugifyRoute(value: string): string {
  return value.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9_-]+/g, '_') || 'root';
}

const FREEZE_TIMELINES_EXPR = `(() => {
  let count = 0;
  for (const anim of document.getAnimations ? document.getAnimations() : []) {
    const timelineName = anim.timeline && anim.timeline.constructor ? anim.timeline.constructor.name : '';
    if (timelineName && timelineName !== 'DocumentTimeline') {
      anim.pause();
      count += 1;
    }
  }
  return count;
})()`;

const COLLECT_TELEMETRY_EXPR = `(() => {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const docOverflowX = Math.max(0, document.documentElement.scrollWidth - vw);
  const rectAreaInFold = (el) => {
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    const x1 = Math.max(0, r.left);
    const y1 = Math.max(0, r.top);
    const x2 = Math.min(vw, r.right);
    const y2 = Math.min(vh, r.bottom);
    return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  };
  const mainEl = document.querySelector('main, [role="main"]');
  const chromeEls = [...document.querySelectorAll('header, nav, [role="banner"], [role="navigation"]')];
  const mainArea = rectAreaInFold(mainEl);
  const chromeArea = chromeEls.reduce((acc, el) => acc + rectAreaInFold(el), 0);
  const foldArea = vw * vh || 1;
  const aboveFoldContentYieldRatio = mainArea > 0 ? Number((mainArea / Math.max(1, mainArea + chromeArea)).toFixed(4)) : 0;
  const resolveOpaqueBg = (el) => {
    let bg = getComputedStyle(el).backgroundColor;
    let cur = el.parentElement;
    while ((bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') && cur) {
      bg = getComputedStyle(cur).backgroundColor;
      cur = cur.parentElement;
    }
    return bg || 'rgb(255, 255, 255)';
  };
  let firstContentY = null;
  let firstContentSelector = null;
  const primaryRoot = mainEl || document.body;
  if (primaryRoot) {
    const primaryCandidates = [
      ...primaryRoot.querySelectorAll(
        'article, [role="article"], [data-primary-content], [class*="card"], section, table, h1, h2'
      ),
    ];
    for (const el of primaryCandidates) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || cs.visibility === 'hidden' || cs.display === 'none') {
        continue;
      }
      const topY = Math.round(r.top);
      if (firstContentY === null || topY < firstContentY) {
        firstContentY = topY;
        const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/)[0] : '';
        firstContentSelector = el.tagName.toLowerCase() + cls;
      }
    }
    if (firstContentY === null && mainEl) {
      const mr = mainEl.getBoundingClientRect();
      if (mr.width > 0 && mr.height > 0) {
        firstContentY = Math.round(mr.top);
        firstContentSelector = mainEl.tagName.toLowerCase();
      }
    }
  }
  const interactives = [...document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])')]
    .map((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 80),
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        visible: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none',
        touchAction: cs.touchAction,
        pointerEvents: cs.pointerEvents,
      };
    })
    .filter((item) => item.visible);
  const textSamples = [...document.querySelectorAll('h1, h2, h3, p, li, a, button, label, td, th')]
    .slice(0, 120)
    .map((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().slice(0, 80),
        fontSizePx: parseFloat(cs.fontSize) || 16,
        fontWeight: parseInt(cs.fontWeight, 10) || 400,
        fontStyle: cs.fontStyle,
        lineHeight: cs.lineHeight,
        textDecorationLine: cs.textDecorationLine,
        textTransform: cs.textTransform,
        fontFamily: cs.fontFamily,
        color: cs.color,
        backgroundColor: resolveOpaqueBg(el),
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      };
    })
    .filter((s) => s.text.length > 0 && s.rect[2] > 0 && s.rect[3] > 0);
  const displayTextSamples = [];
  for (const el of document.querySelectorAll('h1, h2, h3, h4, blockquote, p, span, div, a, [class*="display"], [class*="hero"], [class*="title"]')) {
    if (displayTextSamples.length >= 40) break;
    const cs = getComputedStyle(el);
    const fontSizePx = parseFloat(cs.fontSize) || 0;
    if (fontSizePx < 24 || cs.visibility === 'hidden' || cs.display === 'none') continue;
    const hasDirectText = [...el.childNodes].some((node) => node.nodeType === 3 && (node.textContent || '').trim().length > 0);
    if (!hasDirectText && !/^H[1-4]$/.test(el.tagName)) continue;
    const text = (el.innerText || '').trim().slice(0, 80);
    const r = el.getBoundingClientRect();
    if (!text || r.width <= 0 || r.height <= 0) continue;
    displayTextSamples.push({
      tag: el.tagName.toLowerCase(),
      text,
      fontSizePx,
      fontWeight: parseInt(cs.fontWeight, 10) || 400,
      color: cs.color,
      backgroundColor: resolveOpaqueBg(el),
      rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
    });
  }
  const h1 = document.querySelector('h1');
  const title = document.title || '';
  const viewportMeta = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || '';
  const stylesheets = [];
  for (const sheet of document.styleSheets) {
    try {
      const cssText = [...sheet.cssRules].map((rule) => rule.cssText).join('\\n');
      if (cssText.trim()) stylesheets.push({ href: sheet.href || 'inline', cssText });
    } catch {}
  }
  const navLinksCount = [...document.querySelectorAll('header a, nav a')].length;
  const navLinks = [...document.querySelectorAll('header a[href], nav a[href], footer a[href]')].map((a) => ({
    href: a.getAttribute('href') || '',
    text: (a.textContent || '').trim(),
  }));
  const h1Rect = h1 ? h1.getBoundingClientRect() : null;
  const h1Truncated = h1 ? h1.scrollWidth > h1.clientWidth + 2 : false;
  return {
    viewport: vw + 'x' + vh,
    docOverflowX,
    aboveFoldMainRatio: Number((mainArea / foldArea).toFixed(4)),
    aboveFoldChromeRatio: Number((chromeArea / foldArea).toFixed(4)),
    aboveFoldContentYieldRatio,
    firstContentY,
    firstContentSelector,
    navLinkCount: navLinksCount,
    title,
    h1Text: h1 ? h1.innerText.trim() : '',
    h1Truncated,
    h1Rect: h1Rect ? [Math.round(h1Rect.x), Math.round(h1Rect.y), Math.round(h1Rect.width), Math.round(h1Rect.height)] : null,
    viewportMeta,
    interactives,
    textSamples,
    displayTextSamples,
    stylesheets,
    navLinks,
  };
})()`;

const RUNNING_ANIMS_EXPR = `(() => {
  return document.getAnimations ? document.getAnimations().filter((a) => a.playState === 'running').length : 0;
})()`;

const TEXT_SPACING_CLIP_EXPR = `(() => {
  const clipped = [];
  for (const el of document.querySelectorAll('h1, h2, h3, p, button, a, label')) {
    const cs = getComputedStyle(el);
    if ((cs.overflow === 'hidden' || cs.overflowY === 'hidden') && el.scrollHeight > el.clientHeight + 4) {
      const r = el.getBoundingClientRect();
      clipped.push({
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || '').trim().slice(0, 60),
        rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
      });
    }
  }
  return clipped.slice(0, 25);
})()`;

export function isPlaywrightLauncher(value: unknown): value is PlaywrightLauncherModule {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const rec = value as { chromium?: { launch?: unknown } };
  return typeof rec.chromium?.launch === 'function';
}

async function defaultBrowserFactory(): Promise<DesignAuditBrowser> {
  const candidates = ['playwright-core', 'playwright'];
  for (const modName of candidates) {
    try {
      const loaded: unknown = await import(modName);
      if (isPlaywrightLauncher(loaded)) {
        return await loaded.chromium.launch({ headless: true });
      }
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'Playwright is not installed (install playwright-core or playwright for live browser audits).'
  );
}

async function configureUiStateRoute(
  page: DesignAuditBrowserPage,
  apiInterceptPattern: string | undefined,
  partialPayload: Record<string, unknown> | undefined,
  uiState: DesignAuditUiState,
  loadingDelayMs = 1500
): Promise<void> {
  if (!page.route || !apiInterceptPattern || uiState === 'ideal') {
    return;
  }
  await page.route(apiInterceptPattern, async (route) => {
    if (uiState === 'loading') {
      await new Promise((r) => setTimeout(r, loadingDelayMs));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }
    if (uiState === 'empty-first' || uiState === 'empty-cleared' || uiState === 'empty-zero') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [], results: [], total: 0 }),
      });
      return;
    }
    if (uiState === 'partial') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(partialPayload ?? { items: [{ id: 'partial-1', title: 'Sparse Record' }] }),
      });
      return;
    }
    if (uiState === 'error') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated server failure for UI Stack audit' }),
      });
      return;
    }
    await route.continue();
  });
}

const COLLECT_FOCUS_OVERLAYS_EXPR = `(() => {
  const overlays = [];
  for (const candidate of document.querySelectorAll('*')) {
    const pos = getComputedStyle(candidate).position;
    if (pos === 'fixed' || pos === 'sticky') {
      overlays.push(candidate);
    }
  }
  globalThis.__kinloomDesignAuditFocusOverlays = overlays;
  return overlays.length;
})()`;

const CHECK_ACTIVE_FOCUS_OCCLUSION_EXPR = `(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const occluders = [];
  const cached = globalThis.__kinloomDesignAuditFocusOverlays;
  if (Array.isArray(cached)) {
    for (const candidate of cached) {
      if (candidate === el || candidate.contains(el)) continue;
      if (candidate.isConnected === false) continue;
      const cr = candidate.getBoundingClientRect();
      if (cr.right - cr.left <= 0 || cr.bottom - cr.top <= 0) continue;
      const overlapX = Math.max(0, Math.min(r.right, cr.right) - Math.max(r.left, cr.left));
      const overlapY = Math.max(0, Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top));
      if (overlapX > 2 && overlapY > 2) {
        occluders.push(candidate.tagName.toLowerCase());
      }
    }
  } else {
    for (const candidate of document.querySelectorAll('*')) {
      const pos = getComputedStyle(candidate).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      if (candidate === el || candidate.contains(el)) continue;
      const cr = candidate.getBoundingClientRect();
      if (cr.right - cr.left <= 0 || cr.bottom - cr.top <= 0) continue;
      const overlapX = Math.max(0, Math.min(r.right, cr.right) - Math.max(r.left, cr.left));
      const overlapY = Math.max(0, Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top));
      if (overlapX > 2 && overlapY > 2) {
        occluders.push(candidate.tagName.toLowerCase());
      }
    }
  }
  return {
    tag: el.tagName.toLowerCase(),
    text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 60),
    rect: [r.left, r.top, r.right, r.bottom],
    outlineStyle: cs.outlineStyle,
    boxShadow: cs.boxShadow,
    occluders,
  };
})()`;

const CLEAR_FOCUS_OVERLAYS_EXPR = `(() => {
  delete globalThis.__kinloomDesignAuditFocusOverlays;
})()`;

export async function auditFocusOcclusion(page: DesignAuditBrowserPage): Promise<DesignAuditFocusIssue[]> {
  if (!page.keyboard) {
    return [];
  }
  const issues: DesignAuditFocusIssue[] = [];

  await page.evaluate<number>(COLLECT_FOCUS_OVERLAYS_EXPR);
  try {
    for (let step = 0; step < 10; step += 1) {
      await page.keyboard.press('Tab');
      const active = await page.evaluate<{
        tag: string;
        text: string;
        rect: [number, number, number, number];
        outlineStyle: string;
        boxShadow: string;
        occluders?: string[];
      } | null>(CHECK_ACTIVE_FOCUS_OCCLUSION_EXPR);
      if (!active) {
        continue;
      }
      for (const occluder of active.occluders ?? []) {
        issues.push({
          type: 'focus-occluded',
          target: active.text || active.tag,
          rect: [
            Math.round(active.rect[0]),
            Math.round(active.rect[1]),
            Math.round(active.rect[2]),
            Math.round(active.rect[3]),
          ],
          occluder,
        });
      }
      if (active.outlineStyle === 'none' && (!active.boxShadow || active.boxShadow === 'none')) {
        issues.push({
          type: 'focus-missing-indicator',
          target: active.text || active.tag,
          rect: [
            Math.round(active.rect[0]),
            Math.round(active.rect[1]),
            Math.round(active.rect[2]),
            Math.round(active.rect[3]),
          ],
        });
      }
    }
  } finally {
    await page.evaluate(CLEAR_FOCUS_OVERLAYS_EXPR).catch(() => undefined);
  }
  return issues;
}

export function parseDesignAuditCookieSpecs(
  cookieHeader: string,
  baseUrl: string
): readonly DesignAuditCookieSpec[] {
  if (/[\r\n]/.test(cookieHeader)) {
    throw new Error('Auth cookie must not contain CR or LF characters.');
  }
  const originUrl = new URL(baseUrl).origin;
  const specs: DesignAuditCookieSpec[] = [];
  for (const pair of cookieHeader.split(';')) {
    const trimmed = pair.trim();
    if (!trimmed) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      throw new Error('Auth cookie entries must be formatted as `name=value`.');
    }
    const name = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (name) {
      specs.push({ name, value, url: originUrl });
    }
  }
  return specs;
}

const DEFAULT_DESIGN_AUDIT_CONCURRENCY = 4;

interface DesignAuditContextKeyOptions {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor?: number | undefined;
  readonly colorScheme: 'light' | 'dark';
  readonly contrast: 'more' | 'no-preference';
  readonly reducedMotion: 'reduce' | 'no-preference';
}

type DesignAuditCaptureTask =
  | {
      readonly kind: 'standard';
      readonly routeCfg: DesignAuditPlan['routes'][number];
      readonly viewport: { readonly width: number; readonly height: number };
      readonly theme: DesignAuditTheme;
      readonly uiState: DesignAuditUiState;
    }
  | {
      readonly kind: 'reduced-motion';
      readonly routeCfg: DesignAuditPlan['routes'][number];
    };

interface ExecutedCaptureCell {
  readonly record: DesignAuditCaptureRecord;
  readonly stylesheets: ReadonlyArray<{ readonly href: string; readonly cssText: string }>;
  readonly navLinks?: readonly DiscoveredNavLink[] | undefined;
}

async function openAuthenticatedContext(
  browser: DesignAuditBrowser,
  contextOpts: DesignAuditContextKeyOptions,
  auth: {
    readonly extraHTTPHeaders?: Readonly<Record<string, string>> | undefined;
    readonly cookieSpecs: readonly DesignAuditCookieSpec[];
  }
): Promise<DesignAuditBrowserContext> {
  const context = await browser.newContext({
    viewport: { width: contextOpts.width, height: contextOpts.height },
    colorScheme: contextOpts.colorScheme,
    contrast: contextOpts.contrast,
    reducedMotion: contextOpts.reducedMotion,
    ...(contextOpts.deviceScaleFactor !== undefined
      ? { deviceScaleFactor: contextOpts.deviceScaleFactor }
      : {}),
    ...(auth.extraHTTPHeaders ? { extraHTTPHeaders: auth.extraHTTPHeaders } : {}),
  });
  if (auth.cookieSpecs.length > 0 && context.addCookies) {
    await context.addCookies(auth.cookieSpecs);
  }
  return context;
}

function buildRouteCaptureTasks(
  routeCfg: DesignAuditPlan['routes'][number],
  themes: readonly DesignAuditTheme[]
): DesignAuditCaptureTask[] {
  const arch = resolveDesignAuditArchetype(routeCfg.archetype);
  const states: readonly DesignAuditUiState[] = routeCfg.uiStates ?? ['ideal'];
  const tasks: DesignAuditCaptureTask[] = [];
  for (const vp of arch.viewports) {
    for (const theme of themes) {
      for (const uiState of states) {
        if (uiState !== 'ideal' && vp.width !== 360 && vp.width !== 1440) {
          continue;
        }
        tasks.push({
          kind: 'standard',
          routeCfg,
          viewport: { width: vp.width, height: vp.height },
          theme,
          uiState,
        });
      }
      if (vp.width === 1440 && theme === 'light') {
        tasks.push({
          kind: 'reduced-motion',
          routeCfg,
        });
      }
    }
  }
  return tasks;
}

export async function runDesignAuditCaptureMatrix(options: {
  readonly plan: DesignAuditPlan;
  readonly bundleDir: string;
  readonly browserFactory?: DesignAuditBrowserFactory | undefined;
  readonly loadingDelayMs?: number | undefined;
  readonly authCookie?: string | undefined;
  readonly authHeaders?: Readonly<Record<string, string>> | undefined;
  readonly autoDiscoverPluginRoutes?: boolean | undefined;
  readonly concurrency?: number | undefined;
}): Promise<DesignAuditManifest> {
  const { plan, bundleDir } = options;
  const shotsDir = path.join(bundleDir, 'screenshots');
  const domDir = path.join(bundleDir, 'dom');
  const cssDir = path.join(bundleDir, 'css');
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.mkdirSync(domDir, { recursive: true });
  fs.mkdirSync(cssDir, { recursive: true });

  const trimmedCookie = options.authCookie?.trim() || undefined;
  const cookieSpecs = trimmedCookie ? parseDesignAuditCookieSpecs(trimmedCookie, plan.baseUrl) : [];
  const mergedHeaders: Record<string, string> = { ...(options.authHeaders ?? {}) };
  if (trimmedCookie) {
    mergedHeaders['Cookie'] = trimmedCookie;
  }
  const authContextConfig = {
    extraHTTPHeaders: Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined,
    cookieSpecs,
  };

  const concurrency = Math.max(
    1,
    Math.min(16, Math.floor(options.concurrency ?? DEFAULT_DESIGN_AUDIT_CONCURRENCY))
  );
  const themes: readonly DesignAuditTheme[] = plan.themes ?? ['light', 'dark'];
  const browser = await (options.browserFactory ?? defaultBrowserFactory)();
  const contextPool = new Map<string, Promise<DesignAuditBrowserContext>>();

  const getPooledContext = (ctxOpts: DesignAuditContextKeyOptions): Promise<DesignAuditBrowserContext> => {
    const key = `${ctxOpts.width}x${ctxOpts.height}|dsf=${ctxOpts.deviceScaleFactor ?? 'default'}|cs=${ctxOpts.colorScheme}|ct=${ctxOpts.contrast}|rm=${ctxOpts.reducedMotion}`;
    let pending = contextPool.get(key);
    if (!pending) {
      pending = openAuthenticatedContext(browser, ctxOpts, authContextConfig);
      contextPool.set(key, pending);
    }
    return pending;
  };

  const executeTask = async (task: DesignAuditCaptureTask): Promise<ExecutedCaptureCell> => {
    if (task.kind === 'reduced-motion') {
      const { routeCfg } = task;
      const rmCtx = await getPooledContext({
        width: 1440,
        height: 900,
        colorScheme: 'light',
        contrast: 'no-preference',
        reducedMotion: 'reduce',
      });
      const rmPage = await rmCtx.newPage();
      try {
        if (rmPage.emulateMedia) {
          await rmPage.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
        }
        await rmPage.goto(new URL(routeCfg.path, plan.baseUrl).toString(), {
          waitUntil: 'networkidle',
          timeout: 20_000,
        });
        const runningSpatialAnims = await rmPage.evaluate<number>(RUNNING_ANIMS_EXPR);
        const rmBase = `${slugifyRoute(routeCfg.path)}__1440x900__light__reduced-motion`;
        const rmShot = path.join(shotsDir, `${rmBase}.png`);
        await rmPage.screenshot({ path: rmShot, fullPage: false, caret: 'hide' });
        return {
          record: {
            id: rmBase,
            route: routeCfg.path,
            archetype: routeCfg.archetype,
            viewport: '1440x900',
            theme: 'light',
            uiState: 'reduced-motion',
            runningAnimationsUnderReducedMotion: runningSpatialAnims,
            screenshotUri: path.relative(bundleDir, rmShot),
            screenshotSha256: sha256File(rmShot),
          },
          stylesheets: [],
        };
      } finally {
        await rmPage.close?.().catch(() => undefined);
      }
    }

    const { routeCfg, viewport: vp, theme, uiState } = task;
    const context = await getPooledContext({
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      colorScheme: theme === 'dark' ? 'dark' : 'light',
      contrast: theme === 'more-contrast' ? 'more' : 'no-preference',
      reducedMotion: 'no-preference',
    });
    const page = await context.newPage();
    try {
      if (page.emulateMedia) {
        await page.emulateMedia({
          colorScheme: theme === 'dark' ? 'dark' : 'light',
          contrast: theme === 'more-contrast' ? 'more' : 'no-preference',
          reducedMotion: 'no-preference',
        });
      }
      await configureUiStateRoute(
        page,
        routeCfg.apiInterceptPattern,
        routeCfg.partialPayload,
        uiState,
        options.loadingDelayMs
      );
      const targetUrl = new URL(routeCfg.path, plan.baseUrl).toString();
      try {
        await page.goto(targetUrl, {
          waitUntil: uiState === 'loading' ? 'domcontentloaded' : 'networkidle',
          timeout: 20_000,
        });
      } catch {
        await page.waitForTimeout?.(400);
      }
      if (uiState === 'loading') {
        await page.waitForTimeout?.(300);
      }
      await page
        .evaluate(
          `(() => { try { window.localStorage?.removeItem('kinloom-theme'); } catch {} const root = document.documentElement; if (root && root.hasAttribute('data-theme')) { root.setAttribute('data-theme', '${theme === 'dark' ? 'dark' : 'light'}'); } })()`
        )
        .catch(() => undefined);

      const baseName = `${slugifyRoute(routeCfg.path)}__${vp.width}x${vp.height}__${theme}__${uiState}`;
      const shotPath = path.join(shotsDir, `${baseName}.png`);
      await page.evaluate(FREEZE_TIMELINES_EXPR).catch(() => 0);
      await page.screenshot({
        path: shotPath,
        fullPage: false,
        animations: 'disabled',
        caret: 'hide',
      });

      const rawTelemetry = await page.evaluate<RawTelemetryWithStylesheets>(COLLECT_TELEMETRY_EXPR);
      const { stylesheets = [], navLinks, ...telemetryBase } = rawTelemetry;

      let focusIssues: DesignAuditFocusIssue[] = [];
      let textSpacingClipped: DesignAuditClippedTextSample[] = [];
      if (uiState === 'ideal' && (vp.width === 360 || vp.width === 1440)) {
        focusIssues = await auditFocusOcclusion(page);
        if (page.addStyleTag) {
          await page.addStyleTag({
            content:
              '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }',
          });
        }
        textSpacingClipped = await page.evaluate<DesignAuditClippedTextSample[]>(TEXT_SPACING_CLIP_EXPR);
      }

      const telemetryPath = path.join(domDir, `${baseName}.telemetry.json`);
      fs.writeFileSync(
        telemetryPath,
        JSON.stringify({ ...telemetryBase, focusIssues, textSpacingClipped }, null, 2)
      );

      return {
        record: {
          id: baseName,
          route: routeCfg.path,
          archetype: routeCfg.archetype,
          viewport: `${vp.width}x${vp.height}`,
          theme,
          uiState,
          screenshotUri: path.relative(bundleDir, shotPath),
          screenshotSha256: sha256File(shotPath),
          telemetryUri: path.relative(bundleDir, telemetryPath),
        },
        stylesheets,
        navLinks,
      };
    } finally {
      await page.close?.().catch(() => undefined);
    }
  };

  const captures: DesignAuditCaptureRecord[] = [];
  const cssExtracted = new Map<string, string>();
  const routeQueue = [...plan.routes];
  const seenRoutePaths = new Set(routeQueue.map((r) => r.path));
  const tasks: DesignAuditCaptureTask[] = [];
  for (const routeCfg of routeQueue) {
    tasks.push(...buildRouteCaptureTasks(routeCfg, themes));
  }

  try {
    const preExecuted = new Map<number, ExecutedCaptureCell>();

    if (options.autoDiscoverPluginRoutes) {
      const rootTaskIdx = tasks.findIndex((t) => t.kind === 'standard' && t.routeCfg.path === '/');
      const rootTask = rootTaskIdx !== -1 ? tasks[rootTaskIdx] : undefined;
      if (rootTask) {
        const rootCell = await executeTask(rootTask);
        preExecuted.set(rootTaskIdx, rootCell);
        if (Array.isArray(rootCell.navLinks) && rootCell.navLinks.length > 0) {
          const { pluginRoutes } = classifyDiscoveredNavLinks(rootCell.navLinks, plan.baseUrl);
          for (const discovered of pluginRoutes) {
            if (!seenRoutePaths.has(discovered.route)) {
              seenRoutePaths.add(discovered.route);
              const discoveredCfg: DesignAuditPlan['routes'][number] = {
                path: discovered.route,
                archetype: rootTask.routeCfg.archetype,
                ...(rootTask.routeCfg.uiStates ? { uiStates: rootTask.routeCfg.uiStates } : {}),
              };
              tasks.push(...buildRouteCaptureTasks(discoveredCfg, themes));
            }
          }
        }
      }
    }

    const pendingIndices: number[] = [];
    for (let idx = 0; idx < tasks.length; idx += 1) {
      if (!preExecuted.has(idx)) {
        pendingIndices.push(idx);
      }
    }

    const executedPending = await runWithConcurrency(
      pendingIndices,
      concurrency,
      async (taskIdx): Promise<ExecutedCaptureCell | undefined> => {
        const task = tasks[taskIdx];
        return task ? executeTask(task) : undefined;
      }
    );

    const allCells = new Array<ExecutedCaptureCell>(tasks.length);
    for (const [idx, cell] of preExecuted.entries()) {
      allCells[idx] = cell;
    }
    for (let i = 0; i < pendingIndices.length; i += 1) {
      const taskIdx = pendingIndices[i];
      const cell = executedPending[i];
      if (taskIdx !== undefined && cell) {
        allCells[taskIdx] = cell;
      }
    }

    for (const cell of allCells) {
      if (!cell) continue;
      captures.push(cell.record);
      for (const sheet of cell.stylesheets) {
        cssExtracted.set(sheet.href, sheet.cssText);
      }
    }
  } finally {
    const openContexts = await Promise.allSettled([...contextPool.values()]);
    await Promise.allSettled(
      openContexts.map((res) => (res.status === 'fulfilled' ? res.value.close() : Promise.resolve()))
    );
    await browser.close();
  }

  let cssIdx = 0;
  const cssFiles: string[] = [];
  for (const [href, cssText] of cssExtracted.entries()) {
    const out = path.join(cssDir, `sheet-${cssIdx++}.css`);
    fs.writeFileSync(out, `/* source: ${href} */\n${cssText}`, 'utf8');
    cssFiles.push(path.relative(bundleDir, out));
  }

  const manifest: DesignAuditManifest = {
    runId: plan.runId,
    sealedAtUtc: new Date().toISOString(),
    baseUrl: plan.baseUrl,
    mode: plan.mode,
    deterministicRuntime: true,
    coverage: 'full',
    captureCount: captures.length,
    cssFiles,
    captures,
  };
  fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}
