import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildHeadlessEnv, resolveScreenshotChromiumPath } from '../ops/screenshots/browser.js';
import { annotateScreenshotBuffer, DEFAULT_ANNOTATION_ACCENT } from './annotateScreenshot.js';
import {
  type PreparedWelcomeArchive,
  preparePublicWelcomeArchive,
  startWelcomeGuideLoopbackServer,
  type WelcomeGuideLoopbackServer,
} from './loopbackServer.js';
import {
  renderWelcomeGuideHtml,
  sanitizeDisplayUrl,
  validateOfflineAndPrivacySafety,
  validateWelcomeGuideUrl,
} from './renderWelcomeGuide.js';
import type {
  AnnotatedCalloutTarget,
  BoundingBox,
  CapturedScreenArtifact,
  CapturedStepArtifact,
  WelcomeGuideAction,
  WelcomeGuideReport,
  WelcomeGuideScreenSpec,
  WelcomeGuideStepFailure,
  WelcomeGuideStepSpec,
  WelcomeGuideTargetLocator,
} from './types.js';
import {
  EXPECTED_WELCOME_GUIDE_PDF_PAGES,
  resolveWelcomeGuideCopy,
  selectWelcomeGuideSteps,
} from './welcomeGuideSpec.js';

export interface WelcomeGuideLocatorHandle {
  waitFor(options?: { readonly state?: 'visible' | 'attached'; readonly timeout?: number }): Promise<void>;
  scrollIntoViewIfNeeded(options?: { readonly timeout?: number }): Promise<void>;
  fill(value: string, options?: { readonly timeout?: number }): Promise<void>;
  click(options?: { readonly timeout?: number }): Promise<void>;
  boundingBox(options?: { readonly timeout?: number }): Promise<BoundingBox | null>;
  isVisible(): Promise<boolean>;
  count(): Promise<number>;
  nth(index: number): WelcomeGuideLocatorHandle;
  first(): WelcomeGuideLocatorHandle;
}

export interface WelcomeGuidePageHandle {
  goto(
    url: string,
    options?: { readonly waitUntil?: 'load' | 'domcontentloaded' | 'networkidle'; readonly timeout?: number }
  ): Promise<unknown>;
  setContent(
    html: string,
    options?: { readonly waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }
  ): Promise<void>;
  getByRole(role: string, options?: { readonly name?: string | RegExp }): WelcomeGuideLocatorHandle;
  locator(selector: string, options?: { readonly hasText?: string | RegExp }): WelcomeGuideLocatorHandle;
  screenshot(options?: { readonly type?: 'png'; readonly fullPage?: boolean }): Promise<Buffer | Uint8Array>;
  pdf(options?: {
    readonly format?: string;
    readonly printBackground?: boolean;
    readonly preferCSSPageSize?: boolean;
  }): Promise<Buffer | Uint8Array>;
  evaluate<T>(fn: string | (() => T | Promise<T>)): Promise<T>;
  on(event: 'console', handler: (msg: { type(): string; text(): string }) => void): void;
  on(event: 'pageerror', handler: (err: Error) => void): void;
  route?(
    url: string,
    handler: (route: {
      request(): { url(): string; resourceType(): string };
      continue(): Promise<void>;
      fulfill(response: { status: number; contentType?: string; body: string }): Promise<void>;
    }) => Promise<void>
  ): Promise<void>;
  close(): Promise<void>;
}

export interface WelcomeGuideContextHandle {
  newPage(): Promise<WelcomeGuidePageHandle>;
  close(): Promise<void>;
}

export interface WelcomeGuideBrowserHandle {
  newContext(options?: {
    readonly viewport?: { readonly width: number; readonly height: number };
    readonly deviceScaleFactor?: number;
    readonly colorScheme?: 'light' | 'dark';
  }): Promise<WelcomeGuideContextHandle>;
  close(): Promise<void>;
}

export type WelcomeGuideBrowserFactory = () => Promise<WelcomeGuideBrowserHandle>;

interface MinimalPlaywrightLauncher {
  readonly chromium: {
    executablePath?(): string;
    launch(options?: {
      readonly headless?: boolean;
      readonly executablePath?: string | undefined;
      readonly args?: readonly string[];
      readonly env?: Record<string, string> | undefined;
    }): Promise<WelcomeGuideBrowserHandle>;
  };
}

function isPlaywrightLauncher(value: unknown): value is MinimalPlaywrightLauncher {
  if (typeof value !== 'object' || value === null || !('chromium' in value)) {
    return false;
  }
  const chromium = (value as { chromium?: unknown }).chromium;
  return (
    typeof chromium === 'object' &&
    chromium !== null &&
    'launch' in chromium &&
    typeof (chromium as { launch?: unknown }).launch === 'function'
  );
}

const CHROMIUM_BASE_ARGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-dev-shm-usage',
] as const;

const CHROMIUM_SYSTEM_ARGS = ['--password-store=basic', '--ozone-platform=headless'] as const;

export async function defaultWelcomeGuideBrowserFactory(
  importer: (specifier: 'playwright-core' | 'playwright' | '@playwright/test') => Promise<unknown> = (name) =>
    import(name)
): Promise<WelcomeGuideBrowserHandle> {
  const candidates = ['playwright-core', 'playwright', '@playwright/test'] as const;
  for (const specifier of candidates) {
    try {
      const mod = await importer(specifier);
      if (isPlaywrightLauncher(mod)) {
        const bundledPath =
          typeof mod.chromium.executablePath === 'function' ? mod.chromium.executablePath() : undefined;
        const resolved = resolveScreenshotChromiumPath({
          env: process.env,
          playwrightExecutablePath: bundledPath,
        });
        const args = resolved.isSystemBinary
          ? [...CHROMIUM_BASE_ARGS, ...CHROMIUM_SYSTEM_ARGS]
          : [...CHROMIUM_BASE_ARGS];
        return await mod.chromium.launch({
          headless: true,
          ...(resolved.executablePath ? { executablePath: resolved.executablePath } : {}),
          args,
          env: buildHeadlessEnv(process.env),
        });
      }
    } catch {
      // Try next Playwright package candidate.
    }
  }
  throw new Error(
    'Generating the Account Sign-Up Guide requires optional `playwright-core`, `playwright`, or `@playwright/test` with Chromium installed.'
  );
}

/**
 * Counts pages in a generated PDF buffer without spawning external binaries.
 */
export function countPdfPages(pdfBytes: Uint8Array | Buffer): number {
  const text = Buffer.from(pdfBytes).toString('latin1');
  if (!text.startsWith('%PDF-')) {
    return 0;
  }
  const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

const ignoreCloseError = (): void => {};

export function resolveLocator(
  page: WelcomeGuidePageHandle,
  target: WelcomeGuideTargetLocator
): WelcomeGuideLocatorHandle {
  const base =
    target.kind === 'role'
      ? page.getByRole(target.role, { name: target.name })
      : page.locator(target.selector, target.hasText !== undefined ? { hasText: target.hasText } : undefined);
  return target.index !== undefined ? base.nth(target.index) : base.first();
}

async function performAction(
  page: WelcomeGuidePageHandle,
  action: WelcomeGuideAction,
  timeoutMs: number
): Promise<void> {
  const loc = resolveLocator(page, action.locator);
  switch (action.kind) {
    case 'fill':
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.fill(action.value, { timeout: timeoutMs });
      return;
    case 'click':
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.click({ timeout: timeoutMs });
      return;
    case 'waitFor':
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      return;
    case 'scrollIntoView':
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      await loc.scrollIntoViewIfNeeded({ timeout: timeoutMs });
      return;
  }
}

async function settleLayout(page: WelcomeGuidePageHandle): Promise<void> {
  await page.evaluate(
    '(async () => { if (document.fonts && document.fonts.ready) { await document.fonts.ready; } await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()'
  );
}

async function captureAndAnnotateScreen(params: {
  readonly browser: WelcomeGuideBrowserHandle;
  readonly server: WelcomeGuideLoopbackServer;
  readonly step: WelcomeGuideStepSpec;
  readonly screen: WelcomeGuideScreenSpec;
  readonly outDir: string;
  readonly keepScreenshots: boolean;
  readonly timeoutMs: number;
  readonly consoleErrors: string[];
}): Promise<CapturedScreenArtifact> {
  const { browser, server, screen, outDir, keepScreenshots, timeoutMs, consoleErrors } = params;

  const context = await browser.newContext({
    viewport: { width: screen.viewport.width, height: screen.viewport.height },
    deviceScaleFactor: screen.viewport.deviceScaleFactor,
    colorScheme: 'light',
  });
  const page = await context.newPage();

  try {
    if (typeof page.route === 'function') {
      await page.route('**/*', async (route) => {
        const req = route.request();
        const url = req.url();
        if (url.startsWith(server.origin) || url.startsWith('data:') || url.startsWith('blob:')) {
          await route.continue();
          return;
        }
        const contentType = req.resourceType() === 'stylesheet' ? 'text/css; charset=utf-8' : 'text/plain';
        await route.fulfill({ status: 200, contentType, body: '' });
      });
    }

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(`[${screen.id}] console.error: ${msg.text()}`);
      }
    });
    page.on('pageerror', (err) => {
      consoleErrors.push(`[${screen.id}] pageerror: ${err.message}`);
    });

    await page.goto(`${server.origin}${screen.route}`, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });
    await resolveLocator(page, screen.waitFor).waitFor({ state: 'visible', timeout: timeoutMs });

    for (const action of screen.actions ?? []) {
      await performAction(page, action, timeoutMs);
    }

    await settleLayout(page);

    const measuredTargets: AnnotatedCalloutTarget[] = [];
    for (const callout of screen.callouts) {
      const loc = resolveLocator(page, callout.locator);
      const count = await loc.count();
      if (count === 0) {
        if (callout.optional) {
          continue;
        }
        throw new Error(`Missing required UI control for callout ${callout.number} ("${callout.label}").`);
      }
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      const box = await loc.boundingBox({ timeout: timeoutMs });
      if (!box) {
        throw new Error(`Could not measure bounding box for callout ${callout.number} ("${callout.label}").`);
      }
      measuredTargets.push({
        number: callout.number,
        label: callout.label,
        detail: callout.detail,
        box,
        preferredQuadrant: callout.preferredQuadrant,
      });
    }

    const rawShot = await page.screenshot({ type: 'png', fullPage: false });
    const rawBuffer = Buffer.isBuffer(rawShot) ? rawShot : Buffer.from(rawShot);
    const annotated = await annotateScreenshotBuffer(rawBuffer, measuredTargets, {
      viewport: screen.viewport,
      accentColor: DEFAULT_ANNOTATION_ACCENT,
    });

    let screenshotPath: string | undefined;
    if (keepScreenshots) {
      const shotsDir = path.join(outDir, 'screenshots');
      await mkdir(shotsDir, { recursive: true });
      screenshotPath = path.join(shotsDir, `${screen.id}.png`);
      await writeFile(screenshotPath, annotated.pngBuffer);
    }

    return {
      id: screen.id,
      caption: screen.caption,
      route: screen.route,
      imageDataUri: `data:image/png;base64,${annotated.pngBuffer.toString('base64')}`,
      imageMimeType: 'image/png',
      imageWidth: annotated.width,
      imageHeight: annotated.height,
      ...(screenshotPath ? { screenshotPath } : {}),
      callouts: measuredTargets.map((item) => ({
        number: item.number,
        label: item.label,
        detail: item.detail,
        box: item.box,
      })),
    };
  } finally {
    await page.close().catch(ignoreCloseError);
    await context.close().catch(ignoreCloseError);
  }
}

export interface WelcomeGuideCommandOptions {
  readonly repoDir: string;
  readonly distDir?: string | undefined;
  readonly outDir: string;
  readonly siteUrl?: string | undefined;
  readonly inviteUrl?: string | undefined;
  readonly noQr?: boolean | undefined;
  readonly steward?: string | undefined;
  readonly keepScreenshots?: boolean | undefined;
  readonly check?: boolean | undefined;
  readonly expectedPdfPages?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly steps?: readonly WelcomeGuideStepSpec[] | undefined;
  readonly browserFactory?: WelcomeGuideBrowserFactory | undefined;
  readonly prepareArchive?: ((repoDir: string) => PreparedWelcomeArchive) | undefined;
}

export interface WelcomeGuideCommandResult {
  readonly ok: boolean;
  readonly report: WelcomeGuideReport;
  readonly rendered: string;
}

export function formatWelcomeGuideSummary(report: WelcomeGuideReport): string {
  const lines = [
    `Family Account Sign-Up Guide: ${report.ok ? 'PASS' : 'FAIL'}`,
    `  Archive: ${report.archiveTitle}`,
    `  Steps verified: ${report.stepsVerified}/${report.stepsTotal} (${report.screensVerified} annotated screenshots)`,
    `  Console errors: ${report.consoleErrors.length}`,
    `  Living-person leaks: ${report.livingLeaks.length}`,
  ];
  if (report.htmlPath) {
    lines.push(`  HTML: ${report.htmlPath} (${Math.round(report.htmlBytes / 1024)} KB)`);
  }
  if (report.pdfPath) {
    lines.push(
      `  PDF:  ${report.pdfPath} (${report.pdfPages} pages, ${Math.round(report.pdfBytes / 1024)} KB)`
    );
  }
  if (report.failedSteps.length > 0) {
    lines.push('  Failures:');
    for (const failure of report.failedSteps) {
      lines.push(`    - Step ${failure.stepNumber} [${failure.screenId}]: ${failure.reason}`);
    }
  }
  if (report.consoleErrors.length > 0) {
    lines.push('  Console errors:');
    for (const err of report.consoleErrors) {
      lines.push(`    - ${err}`);
    }
  }
  if (report.livingLeaks.length > 0) {
    lines.push(`  Living-person leaks: ${report.livingLeaks.join(', ')}`);
  }
  return lines.join('\n');
}

function resolveDefaultDistDir(repoDir: string): string {
  const directDist = path.join(repoDir, 'dist');
  if (fs.existsSync(path.join(directDist, 'index.html'))) {
    return directDist;
  }
  const demoDist = path.join(repoDir, 'examples', 'demo', 'dist');
  if (fs.existsSync(path.join(demoDist, 'index.html'))) {
    return demoDist;
  }
  return directDist;
}

/**
 * Runs the self-verifying 2-page Account Sign-Up Guide generator end-to-end:
 * loads local config and living-person leak blocklist, captures and annotates
 * live sign-up screenshots via headless Chromium, builds a 100% offline HTML file
 * and 2-page printable Letter PDF, and fails closed on any UI drift, console error,
 * living-person leak, or page-count mismatch.
 */
export async function runWelcomeGuideCommand(
  options: WelcomeGuideCommandOptions
): Promise<WelcomeGuideCommandResult> {
  const repoDir = path.resolve(options.repoDir);
  const distDir = options.distDir ? path.resolve(options.distDir) : resolveDefaultDistDir(repoDir);
  const outDir = path.resolve(options.outDir);
  const timeoutMs = options.timeoutMs ?? 15_000;
  const keepScreenshots = Boolean(options.keepScreenshots);
  const steps = options.steps ?? selectWelcomeGuideSteps();
  const expectedPdfPages =
    options.expectedPdfPages ?? (options.steps ? undefined : EXPECTED_WELCOME_GUIDE_PDF_PAGES);

  const archive = (options.prepareArchive ?? preparePublicWelcomeArchive)(repoDir);
  const archiveTitle = archive.siteConfig.site.title;
  const validatedSiteUrl =
    options.siteUrl !== undefined
      ? validateWelcomeGuideUrl(options.siteUrl, '--site-url')
      : sanitizeDisplayUrl(archive.siteConfig.site.canonicalUrl);
  const validatedInviteUrl =
    options.inviteUrl !== undefined ? validateWelcomeGuideUrl(options.inviteUrl, '--invite-url') : null;
  const includeQr = !options.noQr;
  const siteUrl = validatedSiteUrl;
  const steward = options.steward?.trim() || null;

  await mkdir(outDir, { recursive: true });

  const server = await startWelcomeGuideLoopbackServer({
    distDir,
    archive,
  });
  const launchBrowser = options.browserFactory ?? (() => defaultWelcomeGuideBrowserFactory());
  let browser: WelcomeGuideBrowserHandle | undefined;

  const capturedSteps: CapturedStepArtifact[] = [];
  const failedSteps: WelcomeGuideStepFailure[] = [];
  const consoleErrors: string[] = [];
  const livingLeaks: string[] = [];
  let htmlPath: string | null = null;
  let pdfPath: string | null = null;
  let pdfPages = 0;
  let pdfBytes = 0;
  let htmlBytes = 0;

  try {
    browser = await launchBrowser();

    for (const step of steps) {
      const capturedScreens: CapturedScreenArtifact[] = [];
      let stepOk = true;
      for (const screen of step.screens) {
        try {
          const captured = await captureAndAnnotateScreen({
            browser,
            server,
            step,
            screen,
            outDir,
            keepScreenshots,
            timeoutMs,
            consoleErrors,
          });
          capturedScreens.push(captured);
        } catch (err: unknown) {
          stepOk = false;
          failedSteps.push({
            stepNumber: step.stepNumber,
            stepId: step.id,
            screenId: screen.id,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (stepOk && capturedScreens.length > 0) {
        capturedSteps.push({
          stepNumber: step.stepNumber,
          badgeLabel: step.badgeLabel,
          id: step.id,
          title: step.title,
          summary: resolveWelcomeGuideCopy(step.summary, archiveTitle),
          ...(step.pageBreakBefore ? { pageBreakBefore: true } : {}),
          screens: capturedScreens,
        });
      }
    }

    if (capturedSteps.length > 0) {
      const html = renderWelcomeGuideHtml({
        archiveTitle,
        familyName: archive.siteConfig.site.familyName,
        siteUrl,
        inviteUrl: validatedInviteUrl,
        includeQr,
        steward,
        steps: capturedSteps,
      });

      const safety = validateOfflineAndPrivacySafety(html, archive.livingNames);
      for (const leak of safety.livingLeaks) {
        livingLeaks.push(leak);
      }
      for (const violation of safety.violations) {
        failedSteps.push({
          stepNumber: 0,
          stepId: 'offline-safety',
          screenId: 'family-welcome-guide.html',
          reason: violation,
        });
      }

      if (safety.livingLeaks.length === 0) {
        htmlPath = path.join(outDir, 'family-welcome-guide.html');
        await writeFile(htmlPath, html, 'utf8');
        htmlBytes = Buffer.byteLength(html, 'utf8');

        const pdfContext = await browser.newContext({
          viewport: { width: 816, height: 1056 },
          deviceScaleFactor: 2,
          colorScheme: 'light',
        });
        const pdfPage = await pdfContext.newPage();
        try {
          await pdfPage.setContent(html, { waitUntil: 'load' });
          const rawPdf = await pdfPage.pdf({
            format: 'Letter',
            printBackground: true,
            preferCSSPageSize: true,
          });
          const pdfBuffer = Buffer.isBuffer(rawPdf) ? rawPdf : Buffer.from(rawPdf);
          pdfPages = countPdfPages(pdfBuffer);
          pdfBytes = pdfBuffer.byteLength;
          if (pdfPages < 1 || pdfBytes === 0) {
            failedSteps.push({
              stepNumber: 0,
              stepId: 'pdf-output',
              screenId: 'family-welcome-guide.pdf',
              reason: `Generated PDF failed integrity check (${pdfPages} pages, ${pdfBytes} bytes).`,
            });
          } else {
            pdfPath = path.join(outDir, 'family-welcome-guide.pdf');
            await writeFile(pdfPath, pdfBuffer);
            if (expectedPdfPages !== undefined && pdfPages !== expectedPdfPages) {
              failedSteps.push({
                stepNumber: 0,
                stepId: 'pdf-output',
                screenId: 'family-welcome-guide.pdf',
                reason: `Expected ${expectedPdfPages} PDF pages, generated ${pdfPages}.`,
              });
            }
          }
        } finally {
          await pdfPage.close().catch(ignoreCloseError);
          await pdfContext.close().catch(ignoreCloseError);
        }
      }
    }
  } finally {
    await browser?.close().catch(ignoreCloseError);
    await server.close().catch(ignoreCloseError);
  }

  const screensVerified = capturedSteps.reduce((acc, s) => acc + s.screens.length, 0);
  const ok =
    failedSteps.length === 0 &&
    consoleErrors.length === 0 &&
    livingLeaks.length === 0 &&
    capturedSteps.length === steps.length &&
    htmlPath !== null &&
    pdfPath !== null;

  const inviteUrlEmbedded = htmlPath !== null && validatedInviteUrl !== null;
  const qrCodeEmbedded = htmlPath !== null && includeQr && (validatedInviteUrl !== null || siteUrl !== null);

  const reportPath = path.join(outDir, 'welcome-guide-report.json');
  const report: WelcomeGuideReport = {
    ok,
    archiveTitle,
    siteUrl,
    inviteUrlEmbedded,
    qrCodeEmbedded,
    steward,
    stepsTotal: steps.length,
    stepsVerified: capturedSteps.length,
    screensVerified,
    failedSteps,
    consoleErrors,
    livingLeaks,
    htmlPath,
    pdfPath,
    reportPath,
    pdfPages,
    pdfBytes,
    htmlBytes,
  };

  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  return {
    ok,
    report,
    rendered: formatWelcomeGuideSummary(report),
  };
}
