import type { CompiledBookDocument, CoverDimensionsResult } from '@kinloom/server';
import { describe, expect, it, vi } from 'vitest';
import { createPlaywrightPdfRenderer, type PlaywrightPdfBrowserHandle } from './bookPublishingPdf.js';

function makeDoc(): CompiledBookDocument {
  return {
    interiorHtml: '<html><body>Interior</body></html>',
    coverHtml: '<html><body>Cover</body></html>',
    report: {
      interiorGeometry: {
        bleedWidthIn: 11.25,
        bleedHeightIn: 8.75,
      },
      coverDimensions: {
        totalWidthIn: 23.5,
        totalHeightIn: 9.25,
        spineWidthIn: 0.5,
        allowSpineText: true,
        providerSku: 'SKU-1',
      },
    },
  } as unknown as CompiledBookDocument;
}

describe('createPlaywrightPdfRenderer', () => {
  it('reuses one lazy browser across interior and cover renders and closes it once on renderer.close()', async () => {
    const pdfMock = vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4'));
    const setContentMock = vi.fn().mockResolvedValue(undefined);
    const pageCloseMock = vi.fn().mockResolvedValue(undefined);
    const browserCloseMock = vi.fn().mockResolvedValue(undefined);

    const browserHandle: PlaywrightPdfBrowserHandle = {
      newPage: vi.fn().mockResolvedValue({
        setContent: setContentMock,
        pdf: pdfMock,
        close: pageCloseMock,
      }),
      close: browserCloseMock,
    };

    const browserFactory = vi.fn().mockResolvedValue(browserHandle);
    const renderer = createPlaywrightPdfRenderer({ browserFactory });

    expect(renderer.adapterKind).toBe('playwright-chromium');
    const interior = await renderer.renderInterior(makeDoc());
    expect(interior).toBeInstanceOf(Uint8Array);
    expect(pdfMock).toHaveBeenCalledWith(expect.objectContaining({ width: '11.25in', height: '8.75in' }));

    const coverDefault = await renderer.renderCover(makeDoc());
    expect(coverDefault.byteLength).toBeGreaterThan(0);
    expect(pdfMock).toHaveBeenLastCalledWith(expect.objectContaining({ width: '23.5in', height: '9.25in' }));

    const overrideDims = {
      totalWidthIn: 24,
      totalHeightIn: 10,
      spineWidthIn: 0.75,
      allowSpineText: true,
      providerSku: 'SKU-2',
    } as CoverDimensionsResult;
    await renderer.renderCover(makeDoc(), overrideDims);
    expect(pdfMock).toHaveBeenLastCalledWith(expect.objectContaining({ width: '24in', height: '10in' }));
    expect(browserFactory).toHaveBeenCalledTimes(1);
    expect(pageCloseMock).toHaveBeenCalledTimes(3);
    expect(browserCloseMock).toHaveBeenCalledTimes(0);

    await renderer.close?.();
    await renderer.close?.();
    expect(browserCloseMock).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent Promise.all renders and isolates each document in its own context', async () => {
    const createdContexts: Array<{ readonly id: number; readonly closed: boolean }> = [];
    const pageCloseMock = vi.fn().mockResolvedValue(undefined);
    const contextCloseMock = vi.fn().mockResolvedValue(undefined);
    const browserCloseMock = vi.fn().mockResolvedValue(undefined);
    const fallbackNewPageMock = vi.fn();

    let resolveLaunch: ((handle: PlaywrightPdfBrowserHandle) => void) | undefined;
    const browserFactory = vi.fn(
      () =>
        new Promise<PlaywrightPdfBrowserHandle>((resolve) => {
          resolveLaunch = resolve;
        })
    );

    const renderer = createPlaywrightPdfRenderer({ browserFactory });
    const doc = makeDoc();

    const rendersPromise = Promise.all([renderer.renderInterior(doc), renderer.renderCover(doc)]);
    expect(browserFactory).toHaveBeenCalledTimes(1);

    resolveLaunch?.({
      newPage: fallbackNewPageMock,
      newContext: vi.fn(async () => {
        const entry = { id: createdContexts.length + 1, closed: false };
        createdContexts.push(entry);
        return {
          newPage: vi.fn().mockResolvedValue({
            setContent: vi.fn().mockResolvedValue(undefined),
            pdf: vi.fn().mockResolvedValue(Buffer.from(`%PDF-${entry.id}`)),
            close: pageCloseMock,
          }),
          close: async () => {
            entry.closed = true;
            await contextCloseMock();
          },
        };
      }),
      isConnected: () => true,
      close: browserCloseMock,
    });

    const [interiorBytes, coverBytes] = await rendersPromise;
    expect(interiorBytes.byteLength).toBeGreaterThan(0);
    expect(coverBytes.byteLength).toBeGreaterThan(0);
    expect(browserFactory).toHaveBeenCalledTimes(1);
    expect(fallbackNewPageMock).not.toHaveBeenCalled();
    expect(createdContexts).toHaveLength(2);
    expect(createdContexts.every((ctx) => ctx.closed)).toBe(true);
    expect(pageCloseMock).toHaveBeenCalledTimes(2);
    expect(contextCloseMock).toHaveBeenCalledTimes(2);
    expect(browserCloseMock).toHaveBeenCalledTimes(0);

    await renderer.close?.();
    expect(browserCloseMock).toHaveBeenCalledTimes(1);
  });

  it('clears cached launch promise on failure so subsequent renders retry', async () => {
    const browserCloseMock = vi.fn().mockResolvedValue(undefined);
    const browserFactory = vi
      .fn<() => Promise<PlaywrightPdfBrowserHandle>>()
      .mockRejectedValueOnce(new Error('transient launch failure'))
      .mockResolvedValueOnce({
        newPage: vi.fn().mockResolvedValue({
          setContent: vi.fn().mockResolvedValue(undefined),
          pdf: vi.fn().mockResolvedValue(Buffer.from('%PDF-retry')),
          close: vi.fn().mockResolvedValue(undefined),
        }),
        close: browserCloseMock,
      });

    const renderer = createPlaywrightPdfRenderer({ browserFactory });
    await expect(renderer.renderInterior(makeDoc())).rejects.toThrow(/transient launch failure/);

    const retryBytes = await renderer.renderInterior(makeDoc());
    expect(new TextDecoder().decode(retryBytes)).toBe('%PDF-retry');
    expect(browserFactory).toHaveBeenCalledTimes(2);

    await renderer.close?.();
    expect(browserCloseMock).toHaveBeenCalledTimes(1);
  });

  it('relaunches the browser when isConnected() returns false', async () => {
    let firstConnected = true;
    const firstCloseMock = vi.fn().mockResolvedValue(undefined);
    const secondCloseMock = vi.fn().mockResolvedValue(undefined);

    const makeBrowser = (
      tag: string,
      isConnected: () => boolean,
      close: () => Promise<void>
    ): PlaywrightPdfBrowserHandle => ({
      newPage: vi.fn().mockResolvedValue({
        setContent: vi.fn().mockResolvedValue(undefined),
        pdf: vi.fn().mockResolvedValue(Buffer.from(tag)),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      isConnected,
      close,
    });

    const browserFactory = vi
      .fn<() => Promise<PlaywrightPdfBrowserHandle>>()
      .mockResolvedValueOnce(makeBrowser('%PDF-1', () => firstConnected, firstCloseMock))
      .mockResolvedValueOnce(makeBrowser('%PDF-2', () => true, secondCloseMock));

    const renderer = createPlaywrightPdfRenderer({ browserFactory });
    const firstBytes = await renderer.renderInterior(makeDoc());
    expect(new TextDecoder().decode(firstBytes)).toBe('%PDF-1');

    firstConnected = false;
    const secondBytes = await renderer.renderCover(makeDoc());
    expect(new TextDecoder().decode(secondBytes)).toBe('%PDF-2');
    expect(browserFactory).toHaveBeenCalledTimes(2);
    expect(firstCloseMock).toHaveBeenCalledTimes(1);
    expect(secondCloseMock).toHaveBeenCalledTimes(0);

    await renderer.close?.();
    expect(secondCloseMock).toHaveBeenCalledTimes(1);
  });

  it('awaits an in-flight browser launch inside close() so no orphan browser remains', async () => {
    const browserCloseMock = vi.fn().mockResolvedValue(undefined);
    let resolveLaunch: ((handle: PlaywrightPdfBrowserHandle) => void) | undefined;
    const browserFactory = vi.fn(
      () =>
        new Promise<PlaywrightPdfBrowserHandle>((resolve) => {
          resolveLaunch = resolve;
        })
    );

    const renderer = createPlaywrightPdfRenderer({ browserFactory });
    const renderPromise = renderer.renderInterior(makeDoc());
    const closePromise = renderer.close?.();

    resolveLaunch?.({
      newPage: vi.fn().mockResolvedValue({
        setContent: vi.fn().mockResolvedValue(undefined),
        pdf: vi.fn().mockResolvedValue(Buffer.from('%PDF-inflight')),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      close: browserCloseMock,
    });

    await expect(renderPromise).rejects.toThrow(/Playwright PDF renderer has been closed/);
    await closePromise;
    expect(browserFactory).toHaveBeenCalledTimes(1);
    expect(browserCloseMock).toHaveBeenCalledTimes(1);

    // Subsequent renders after close() reject without launching another browser
    await expect(renderer.renderCover(makeDoc())).rejects.toThrow(/Playwright PDF renderer has been closed/);
    expect(browserFactory).toHaveBeenCalledTimes(1);

    // close() before any launch is a safe no-op and prevents later launches
    const idleFactory = vi.fn();
    const idleRenderer = createPlaywrightPdfRenderer({ browserFactory: idleFactory });
    await idleRenderer.close?.();
    await expect(idleRenderer.renderInterior(makeDoc())).rejects.toThrow(
      /Playwright PDF renderer has been closed/
    );
    expect(idleFactory).not.toHaveBeenCalled();

    // close() after a rejected launch is also a safe no-op
    let rejectLaunch: ((err: Error) => void) | undefined;
    const failingRenderer = createPlaywrightPdfRenderer({
      browserFactory: () =>
        new Promise<PlaywrightPdfBrowserHandle>((_resolve, reject) => {
          rejectLaunch = reject;
        }),
    });
    const failedRender = failingRenderer.renderInterior(makeDoc()).catch(() => {});
    const safeClose = failingRenderer.close?.();
    rejectLaunch?.(new Error('launch aborted'));
    await Promise.all([failedRender, safeClose]);
  });

  it('never relaunches when a render races with close() and isConnected() flips to false', async () => {
    let connected = true;
    const browserCloseMock = vi.fn(async () => {
      connected = false;
    });

    const browserFactory = vi.fn<() => Promise<PlaywrightPdfBrowserHandle>>().mockResolvedValue({
      newPage: vi.fn().mockResolvedValue({
        setContent: vi.fn().mockResolvedValue(undefined),
        pdf: vi.fn().mockResolvedValue(Buffer.from('%PDF-connected')),
        close: vi.fn().mockResolvedValue(undefined),
      }),
      isConnected: () => connected,
      close: browserCloseMock,
    });

    const renderer = createPlaywrightPdfRenderer({ browserFactory });
    await renderer.renderInterior(makeDoc());
    expect(browserFactory).toHaveBeenCalledTimes(1);

    // Start a render that awaits the cached browser promise while close() tears it down
    // and flips isConnected() to false before the render resumes.
    const racingRender = renderer.renderCover(makeDoc());
    connected = false;
    const closePromise = renderer.close?.();

    await expect(racingRender).rejects.toThrow(/Playwright PDF renderer has been closed/);
    await closePromise;
    expect(browserFactory).toHaveBeenCalledTimes(1);
    expect(browserCloseMock).toHaveBeenCalledTimes(1);
  });

  it('falls back across playwright-core and playwright importers and throws a clear error when neither is available', async () => {
    const pageCloseErr = vi.fn().mockRejectedValue(new Error('close page fail'));
    const browserCloseErr = vi.fn().mockRejectedValue(new Error('close browser fail'));
    const browserHandle: PlaywrightPdfBrowserHandle = {
      newPage: vi.fn().mockResolvedValue({
        setContent: vi.fn().mockResolvedValue(undefined),
        pdf: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
        close: pageCloseErr,
      }),
      close: browserCloseErr,
    };

    // First specifier returns invalid module shape; second specifier succeeds
    const importerFallback = vi.fn(async (specifier: 'playwright-core' | 'playwright') => {
      if (specifier === 'playwright-core') {
        return { chromium: null };
      }
      return {
        chromium: {
          launch: vi.fn().mockResolvedValue(browserHandle),
        },
      };
    });

    const renderer = createPlaywrightPdfRenderer({ importer: importerFallback });
    const bytes = await renderer.renderInterior(makeDoc());
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(importerFallback).toHaveBeenCalledWith('playwright-core');
    expect(importerFallback).toHaveBeenCalledWith('playwright');
    await renderer.close?.();
    expect(browserCloseErr).toHaveBeenCalledTimes(1);

    // Both specifiers fail -> helpful error message
    const failingRenderer = createPlaywrightPdfRenderer({
      importer: vi.fn().mockRejectedValue(new Error('MODULE_NOT_FOUND')),
    });
    await expect(failingRenderer.renderInterior(makeDoc())).rejects.toThrow(
      /Playwright PDF rendering requires optional `playwright-core`/
    );
  });
});
