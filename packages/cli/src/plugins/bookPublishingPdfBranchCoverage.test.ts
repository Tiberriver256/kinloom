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
  it('renders interior and cover PDFs via injected browserFactory and supports override cover dimensions', async () => {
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

    const renderer = createPlaywrightPdfRenderer({
      browserFactory: vi.fn().mockResolvedValue(browserHandle),
    });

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
    expect(pageCloseMock).toHaveBeenCalledTimes(3);
    expect(browserCloseMock).toHaveBeenCalledTimes(3);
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

    // Both specifiers fail -> helpful error message
    const failingRenderer = createPlaywrightPdfRenderer({
      importer: vi.fn().mockRejectedValue(new Error('MODULE_NOT_FOUND')),
    });
    await expect(failingRenderer.renderInterior(makeDoc())).rejects.toThrow(
      /Playwright PDF rendering requires optional `playwright-core`/
    );
  });
});
