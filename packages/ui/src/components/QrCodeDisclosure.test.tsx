// @vitest-environment jsdom
import { generateQrCodeMatrix, QR_DEFAULT_QUIET_ZONE_MODULES, QR_MAX_UTF8_BYTES } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QrCodeDisclosure } from './QrCodeDisclosure.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('QrCodeDisclosure', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders collapsed by default and expands a declarative SVG with 4-module quiet zone on click', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const url = 'https://archive.example.org/api/calendar/milestones.ics?token=v1.abc';

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url={url}
          ariaLabel="QR code for personal calendar subscription link"
          isSensitiveToken={true}
        />
      );
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    expect(toggle).not.toBeNull();
    expect(toggle?.textContent).toContain('Show QR Code');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-testid="qr-code-panel"]')).toBeNull();

    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    expect(toggle?.textContent).toContain('Hide QR Code');
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');

    const panel = container.querySelector('[data-testid="qr-code-panel"]');
    expect(panel).not.toBeNull();
    expect(toggle?.getAttribute('aria-controls')).toBe(panel?.id);

    const svg = panel?.querySelector<SVGSVGElement>('svg[role="img"]');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('aria-label')).toBe('QR code for personal calendar subscription link');
    expect(svg?.getAttribute('shape-rendering')).toBe('crispEdges');

    const matrix = generateQrCodeMatrix(url);
    const expectedTotal = matrix.size + QR_DEFAULT_QUIET_ZONE_MODULES * 2;
    expect(svg?.getAttribute('viewBox')).toBe(`0 0 ${expectedTotal} ${expectedTotal}`);

    const rect = svg?.querySelector('rect');
    expect(rect?.getAttribute('fill')).toBe('#FFFFFF');
    expect(rect?.getAttribute('width')).toBe(String(expectedTotal));
    expect(rect?.getAttribute('height')).toBe(String(expectedTotal));

    const paths = svg?.querySelectorAll('path');
    expect(paths?.length).toBe(1);
    expect(paths?.[0]?.getAttribute('fill')).toBe('#1B2A4A');
    expect(paths?.[0]?.getAttribute('d')).toContain(`M${QR_DEFAULT_QUIET_ZONE_MODULES} `);

    const privacyNote = panel?.querySelector('[data-testid="qr-privacy-note"]');
    expect(privacyNote?.textContent).toContain('Keep this QR code private');

    // Collapse back
    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.textContent).toContain('Show QR Code');
    expect(container.querySelector('[data-testid="qr-code-panel"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('omits privacy notice when isSensitiveToken is false and updates SVG when url changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url="https://archive.example.org/person/sidney-jones"
          ariaLabel="QR code for archive link"
          isSensitiveToken={false}
        />
      );
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="qr-privacy-note"]')).toBeNull();
    const firstPath = container.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(firstPath).toBeTruthy();

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url="https://archive.example.org/person/clara-jones"
          ariaLabel="QR code for archive link"
          isSensitiveToken={false}
        />
      );
    });

    const secondPath = container.querySelector('svg[role="img"] path')?.getAttribute('d');
    expect(secondPath).toBeTruthy();
    expect(secondPath).not.toBe(firstPath);

    await act(async () => {
      root.unmount();
    });
  });

  it('disables the toggle button and hides the panel while disabled is true', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url="https://archive.example.org/person/sidney-jones"
          disabled={true}
          ariaLabel="QR code for archive link"
        />
      );
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    expect(toggle?.disabled).toBe(true);
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-testid="qr-code-panel"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('renders a clean fallback message without throwing when url exceeds QR_MAX_UTF8_BYTES', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const oversizedUrl = `https://archive.example.org/share?p=${'a'.repeat(QR_MAX_UTF8_BYTES + 20)}`;

    await act(async () => {
      root.render(<QrCodeDisclosure url={oversizedUrl} ariaLabel="QR code for archive link" />);
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    const fallback = container.querySelector('[data-testid="qr-fallback-notice"]');
    expect(fallback?.textContent).toContain('too long for a QR code');
    expect(container.querySelector('svg[role="img"]')).toBeNull();
    expect(container.querySelector('[data-testid="qr-download-svg-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="qr-download-png-btn"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });

  it('downloads SVG and PNG locally via Blob and revokes object URLs without network requests', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const url = 'https://archive.example.org/api/podcast/feed.xml?token=v1.tok';

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-qr-test');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const fillRectCalls: Array<readonly [number, number, number, number]> = [];
    const mockCtx = {
      fillStyle: '',
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        fillRectCalls.push([x, y, w, h]);
      }),
    };
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(mockCtx as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => {
      callback(new Blob(['png-bytes'], { type: type ?? 'image/png' }));
    });

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url={url}
          ariaLabel="QR code for personal podcast subscription link"
          downloadFilename="kinloom-podcast-feed-qr"
        />
      );
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    // Download SVG
    const svgBtn = container.querySelector<HTMLButtonElement>('[data-testid="qr-download-svg-btn"]');
    await act(async () => {
      svgBtn?.click();
    });

    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    const svgBlobArg = createObjectUrlSpy.mock.calls[0]?.[0];
    expect(svgBlobArg).toBeInstanceOf(Blob);
    expect((svgBlobArg as Blob).type).toContain('image/svg+xml');
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:local-qr-test');

    // Download PNG
    const pngBtn = container.querySelector<HTMLButtonElement>('[data-testid="qr-download-png-btn"]');
    await act(async () => {
      pngBtn?.click();
    });

    expect(getContextSpy).toHaveBeenCalledWith('2d');
    expect(fillRectCalls.length).toBeGreaterThan(10);
    // Verify integer pixel coordinates on every drawn rect
    for (const [x, y, w, h] of fillRectCalls) {
      expect(Number.isInteger(x)).toBe(true);
      expect(Number.isInteger(y)).toBe(true);
      expect(Number.isInteger(w)).toBe(true);
      expect(Number.isInteger(h)).toBe(true);
    }
    expect(toBlobSpy).toHaveBeenCalledWith(expect.any(Function), 'image/png');
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(anchorClickSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });

  it('shows a link-not-ready notice for empty urls and tolerates missing canvas 2d context on PNG export', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<QrCodeDisclosure url="   " ariaLabel="QR code for empty link" />);
    });

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="qr-code-toggle"]');
    await act(async () => {
      toggle?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="qr-fallback-notice"]')?.textContent).toBe(
      'This link is not ready yet.'
    );

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:unused');

    await act(async () => {
      root.render(
        <QrCodeDisclosure
          url="https://archive.example.org/person/sidney-jones"
          ariaLabel="QR code for archive link"
        />
      );
    });

    const pngBtn = container.querySelector<HTMLButtonElement>('[data-testid="qr-download-png-btn"]');
    await act(async () => {
      pngBtn?.click();
    });
    expect(createObjectUrlSpy).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });
});
