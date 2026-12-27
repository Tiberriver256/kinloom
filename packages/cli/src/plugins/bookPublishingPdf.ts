import type { CompiledBookDocument, CoverDimensionsResult, PdfRendererPort } from '@kinloom/server';

export interface PlaywrightPdfPageHandle {
  setContent(
    html: string,
    options?: { readonly waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }
  ): Promise<void>;
  pdf(options: {
    readonly preferCSSPageSize: boolean;
    readonly printBackground: boolean;
    readonly width: string;
    readonly height: string;
    readonly margin: {
      readonly top: string;
      readonly right: string;
      readonly bottom: string;
      readonly left: string;
    };
  }): Promise<Uint8Array | Buffer>;
  close(): Promise<void>;
}

export interface PlaywrightPdfContextHandle {
  newPage(): Promise<PlaywrightPdfPageHandle>;
  close(): Promise<void>;
}

export interface PlaywrightPdfBrowserHandle {
  newPage(): Promise<PlaywrightPdfPageHandle>;
  newContext?(): Promise<PlaywrightPdfContextHandle>;
  isConnected?(): boolean;
  close(): Promise<void>;
}

export type PlaywrightPdfBrowserFactory = () => Promise<PlaywrightPdfBrowserHandle>;

interface MinimalPlaywrightModule {
  readonly chromium: {
    launch(options: { readonly headless: boolean }): Promise<PlaywrightPdfBrowserHandle>;
  };
}

function isMinimalPlaywrightModule(value: unknown): value is MinimalPlaywrightModule {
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

async function defaultLaunchPlaywrightBrowser(
  importer: (specifier: 'playwright-core' | 'playwright') => Promise<unknown> = (name) => import(name)
): Promise<PlaywrightPdfBrowserHandle> {
  for (const specifier of ['playwright-core', 'playwright'] as const) {
    try {
      const mod = await importer(specifier);
      if (isMinimalPlaywrightModule(mod)) {
        return await mod.chromium.launch({ headless: true });
      }
    } catch {
      // Try next candidate Playwright package.
    }
  }
  throw new Error(
    'Playwright PDF rendering requires optional `playwright-core` (or `playwright`). Use `--renderer deterministic` for browser-free PDF generation.'
  );
}

export interface PlaywrightPdfRendererOptions {
  readonly browserFactory?: PlaywrightPdfBrowserFactory | undefined;
  readonly importer?: (specifier: 'playwright-core' | 'playwright') => Promise<unknown>;
}

const RENDERER_CLOSED_ERROR = 'Playwright PDF renderer has been closed.';

async function closeSafely(handle: { close(): Promise<void> } | undefined): Promise<void> {
  if (!handle) {
    return;
  }
  try {
    await handle.close();
  } catch {
    // Best-effort cleanup; ignore teardown errors.
  }
}

/**
 * Node CLI Playwright Chromium PDF renderer adapter implementing PdfRendererPort.
 * Shares one lazy Chromium browser instance across concurrent and sequential renders,
 * isolates each document in its own context or page, and releases the browser via close().
 * Accepts an injectable browserFactory so unit tests stay 100% hermetic without launching Chromium.
 */
export function createPlaywrightPdfRenderer(options: PlaywrightPdfRendererOptions = {}): PdfRendererPort {
  const launchBrowser = options.browserFactory ?? (() => defaultLaunchPlaywrightBrowser(options.importer));
  let sharedBrowserPromise: Promise<PlaywrightPdfBrowserHandle> | null = null;
  let closed = false;
  let closePromise: Promise<void> | null = null;

  function startBrowserLaunch(): Promise<PlaywrightPdfBrowserHandle> {
    const launchPromise = (async () => {
      const browser = await launchBrowser();
      if (closed) {
        await closeSafely(browser);
        throw new Error(RENDERER_CLOSED_ERROR);
      }
      return browser;
    })();
    sharedBrowserPromise = launchPromise;
    void launchPromise.catch(() => {
      if (sharedBrowserPromise === launchPromise) {
        sharedBrowserPromise = null;
      }
    });
    return launchPromise;
  }

  async function getBrowser(allowRelaunch = true): Promise<PlaywrightPdfBrowserHandle> {
    if (closed) {
      throw new Error(RENDERER_CLOSED_ERROR);
    }
    const currentPromise = sharedBrowserPromise ?? startBrowserLaunch();
    const browser = await currentPromise;
    if (closed) {
      throw new Error(RENDERER_CLOSED_ERROR);
    }
    if (allowRelaunch && browser.isConnected && !browser.isConnected()) {
      if (sharedBrowserPromise === currentPromise) {
        startBrowserLaunch();
      }
      await closeSafely(browser);
      return getBrowser(false);
    }
    return browser;
  }

  async function renderHtml(html: string, widthIn: number, heightIn: number): Promise<Uint8Array> {
    const browser = await getBrowser();
    let context: PlaywrightPdfContextHandle | undefined;
    let page: PlaywrightPdfPageHandle | undefined;
    try {
      if (browser.newContext) {
        context = await browser.newContext();
        page = await context.newPage();
      } else {
        page = await browser.newPage();
      }
      await page.setContent(html, { waitUntil: 'load' });
      const raw = await page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        width: `${widthIn}in`,
        height: `${heightIn}in`,
        margin: { top: '0in', right: '0in', bottom: '0in', left: '0in' },
      });
      return new Uint8Array(raw);
    } finally {
      await closeSafely(page);
      await closeSafely(context);
    }
  }

  async function close(): Promise<void> {
    if (closePromise) {
      return closePromise;
    }
    closed = true;
    const pending = sharedBrowserPromise;
    sharedBrowserPromise = null;
    closePromise = (async () => {
      if (!pending) {
        return;
      }
      try {
        const browser = await pending;
        await closeSafely(browser);
      } catch {
        // Launch failed or was aborted after close(); nothing left to close.
      }
    })();
    return closePromise;
  }

  return {
    adapterKind: 'playwright-chromium',
    async renderInterior(doc: CompiledBookDocument): Promise<Uint8Array> {
      const geom = doc.report.interiorGeometry;
      return renderHtml(doc.interiorHtml, geom.bleedWidthIn, geom.bleedHeightIn);
    },
    async renderCover(
      doc: CompiledBookDocument,
      overrideCoverDimensions?: CoverDimensionsResult
    ): Promise<Uint8Array> {
      const dims = overrideCoverDimensions ?? doc.report.coverDimensions;
      return renderHtml(doc.coverHtml, dims.totalWidthIn, dims.totalHeightIn);
    },
    close,
  };
}
