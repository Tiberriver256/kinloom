/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import {
  ArchiveUiProvider,
  SINGLE_KEY_SHORTCUTS_STORAGE_KEY,
  useArchiveUi,
} from '../context/ArchiveUiContext.js';
import { PersonPage } from '../pages/PersonPage.js';
import { TreePage } from '../pages/TreePage.js';
import { ArchivalWallPrintModal, resolveArchivalAssetUrl } from './ArchivalWallPrintModal.js';
import {
  loadWallPrintFonts,
  openWallPrintPdfWindow,
  resetWallPrintFontCacheForTest,
} from './wallPrint/wallPrintExport.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

function createSpecWindowOpenImpl(targetWin: Window | null) {
  return (_url?: string | URL, _target?: string, features?: string): Window | null => {
    if (typeof features === 'string' && /\b(?:noopener|noreferrer)\b/i.test(features)) {
      return null;
    }
    return targetWin;
  };
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Mercer Archive',
    familyName: 'Mercer',
    gedcomSourceName: 'WALL_PRINT_TEST',
  },
  branches: [
    { id: 'mercer', label: 'Mercer Line', supportsDirectMode: true },
    { id: 'whitfield', label: 'Whitfield Line', supportsDirectMode: false },
  ],
});

function createTestBundle(includeLiving = true, includeMedia = false): ArchiveBundle {
  return compileArchive({
    siteConfig: SITE_CONFIG,
    mode: 'public',
    people: [
      {
        id: 'p_arthur',
        slug: 'arthur-mercer',
        full_name: 'Arthur Mercer',
        given_name: 'Arthur',
        surname: 'Mercer',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        branch: 'mercer',
        birth_edtf: '1780',
        death_edtf: '1850',
        portrait_url: includeMedia ? '/media/arthur.jpg' : null,
      },
      ...(includeLiving
        ? [
            {
              id: 'p_clara',
              slug: 'clara-whitfield',
              full_name: 'Clara Whitfield',
              given_name: 'Clara',
              surname: 'Whitfield',
              alt_names: [],
              sex: 'F',
              is_living: false,
              lineage_group: 'spouse',
              branch: 'whitfield',
              birth_edtf: '',
              death_edtf: '1856',
              portrait_url: includeMedia ? '/media/missing.jpg' : null,
            },
            {
              id: 'p_ben',
              slug: 'benjamin-mercer',
              full_name: 'Benjamin Mercer',
              given_name: 'Benjamin',
              surname: 'Mercer',
              alt_names: [],
              sex: 'M',
              is_living: false,
              lineage_group: 'descendant',
              branch: 'mercer',
              birth_edtf: '1812',
              death_edtf: '1888',
              portrait_url: null,
            },
            {
              id: 'p_living',
              slug: 'jordan-living',
              full_name: 'Jordan LivingHidden',
              given_name: 'Jordan',
              surname: 'LivingHidden',
              alt_names: [],
              sex: 'U',
              is_living: true,
              lineage_group: 'descendant',
              branch: 'mercer',
              birth_edtf: '1999',
              death_edtf: '',
              portrait_url: includeMedia ? '/media/secret.jpg' : null,
            },
          ]
        : []),
    ],
    places: [
      {
        id: 'pl_albany',
        slug: 'albany',
        name: 'Albany',
        full_name: 'Albany, New York',
        place_type: 'town',
        parent_id: null,
        lat: 42.65,
        lng: -73.75,
        photo_url: includeMedia ? '/media/albany.jpg' : null,
      },
      ...(includeLiving
        ? [
            {
              id: 'pl_cleveland',
              slug: 'cleveland',
              name: 'Cleveland',
              full_name: 'Cleveland, Ohio',
              place_type: 'town' as const,
              parent_id: null,
              lat: 41.5,
              lng: -81.69,
              photo_url: null,
            },
          ]
        : []),
    ],
    events: [
      {
        id: 'ev_1812',
        title: 'Albany Homestead',
        summary: 'Settled in Albany',
        scope: 'family',
        event_kind: 'residence_anchor',
        category: 'migration',
        edtf_date: '1812',
        place_id: 'pl_albany',
        participants: [{ person_id: 'p_arthur', role: 'principal' }],
        sources: [],
      },
    ],
    sources: [],
    kinship: includeLiving
      ? [
          { from: 'p_arthur', to: 'p_clara', relation: 'spouse' },
          { from: 'p_arthur', to: 'p_ben', relation: 'parent' },
          { from: 'p_clara', to: 'p_ben', relation: 'parent' },
        ]
      : [],
    narratives: [],
    media: [],
  }).bundle;
}

function LocationProbe({ onSearch }: { readonly onSearch: (search: string) => void }) {
  const loc = useLocation();
  useEffect(() => {
    onSearch(loc.search);
  }, [loc.search, onSearch]);
  return null;
}

function WallPrintShortcutHarness({
  bundle,
  onReady,
}: {
  readonly bundle: ArchiveBundle;
  readonly onReady: (setEnabled: (enabled: boolean) => void) => void;
}) {
  const { setSingleKeyShortcutsEnabled } = useArchiveUi();
  useEffect(() => {
    onReady(setSingleKeyShortcutsEnabled);
  }, [onReady, setSingleKeyShortcutsEnabled]);
  return <ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />;
}

describe('ArchivalWallPrintModal & TreePage integration', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    window.localStorage.removeItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY);
    vi.restoreAllMocks();
  });

  it('renders nothing when closed and renders dialog with live SVG preview, stats, and privacy badge when open', () => {
    const bundle = createTestBundle(true);
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ArchivalWallPrintModal open={false} bundle={bundle} familyName="Mercer" onClose={onClose} />
      );
    });
    expect(container.querySelector('dialog')).toBeNull();

    act(() => {
      root.render(
        <ArchivalWallPrintModal
          open
          bundle={bundle}
          familyName="Mercer"
          branches={SITE_CONFIG.branches}
          onClose={onClose}
        />
      );
    });

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(container.textContent).toContain('3 lives');
    expect(container.textContent).toContain('1 living redacted');
    expect(container.textContent).toContain('1:1 Print Scale');
    expect(container.textContent).toContain('4800 × 3000\u00A0px');

    const preview = container.querySelector('[data-testid="wall-print-svg-preview"]');
    expect(preview?.innerHTML).toContain('<svg');
    expect(preview?.innerHTML).toContain('Arthur Mercer');
    expect(preview?.innerHTML).not.toContain('Jordan LivingHidden');

    // Also render single-person bundle without familyName or living records
    const soloBundle = createTestBundle(false);
    act(() => {
      root.render(<ArchivalWallPrintModal open bundle={soloBundle} onClose={onClose} />);
    });
    expect(container.textContent).toContain('1 life');
    expect(container.textContent).toContain('1 generation');
    expect(container.textContent).toContain('1 place');
    expect(container.textContent).not.toContain('living redacted');
  });

  it('resolves archival asset URLs cleanly and inlines portraits and place photos as base64 data URIs', async () => {
    expect(resolveArchivalAssetUrl('data:image/png;base64,AA==')).toBe('data:image/png;base64,AA==');
    expect(resolveArchivalAssetUrl('https://cdn.example.org/p.jpg')).toBe('https://cdn.example.org/p.jpg');
    expect(resolveArchivalAssetUrl('/media/p.jpg', '/kinloom/')).toContain('/kinloom/media/p.jpg');
    expect(resolveArchivalAssetUrl('/media/p.jpg', '/')).toContain('/media/p.jpg');
    expect(resolveArchivalAssetUrl('media/p.jpg')).toContain('/media/p.jpg');

    const bundle = createTestBundle(true, true);
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('missing.jpg')) {
        return { ok: false, status: 404 } as Response;
      }
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer,
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(
        <ArchivalWallPrintModal
          open
          bundle={bundle}
          familyName="Mercer"
          baseUrl="/kinloom/"
          onClose={vi.fn()}
        />
      );
      await new Promise((r) => setTimeout(r, 40));
    });

    // Living person's portrait must NEVER be fetched
    const calledUrls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes('/kinloom/media/arthur.jpg'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('/kinloom/media/albany.jpg'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('secret.jpg'))).toBe(false);

    const previewHtml = container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML ?? '';
    expect(previewHtml).toContain('data:image/png;base64,');

    // Re-rendering with a different preset reuses the in-memory data-URI cache without refetching
    const callCountAfterOpen = fetchMock.mock.calls.length;
    const rollBtn = [...container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')][1];
    await act(async () => {
      rollBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(fetchMock.mock.calls.length).toBe(callCountAfterOpen);
    expect(container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML).toContain(
      'data:image/png;base64,'
    );

    vi.unstubAllGlobals();
  });

  it('switches across all 5 presets, 3 palettes, and 6 sheet sizes, pans/zooms via pointer and keyboard, and closes on Escape', () => {
    const bundle = createTestBundle(true);
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ArchivalWallPrintModal
          open
          bundle={bundle}
          familyName="Mercer"
          initialFocalPersonId="p_arthur"
          onClose={onClose}
        />
      );
    });

    const dialog = container.querySelector('dialog');
    const radios = [...container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')];
    expect(radios.length).toBe(5);

    const expectedPlates = [
      'Space–Time Tapestry',
      'Roll of Descent',
      'Chart of Biography',
      'Celestial Ahnentafel',
      'Braided Lithograph',
    ];

    for (let i = 0; i < radios.length; i += 1) {
      const btn = radios[i];
      act(() => {
        btn?.click();
      });
      expect(btn?.getAttribute('aria-checked')).toBe('true');
      expect(container.querySelector('h2')?.textContent).toBe(expectedPlates[i]);
      expect(container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML).toContain('<svg');
    }

    // Palette buttons sync with preset defaults and switch live between Parchment, Nocturne, and Blueprint
    const paletteBtns = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    expect(paletteBtns.length).toBe(3);
    expect(paletteBtns[0]?.textContent).toBe('Parchment');
    expect(paletteBtns[1]?.textContent).toBe('Nocturne');
    expect(paletteBtns[2]?.textContent).toBe('Blueprint');
    expect(paletteBtns[0]?.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      paletteBtns[2]?.click();
    });
    expect(paletteBtns[2]?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML).toContain('#0D2B45');

    // Selecting Celestial Ahnentafel auto-syncs palette to Nocturne
    act(() => {
      radios[3]?.click();
    });
    expect(paletteBtns[1]?.getAttribute('aria-pressed')).toBe('true');

    // WAI-ARIA keyboard arrow/Home/End navigation on role="radiogroup"
    const radioGroup = container.querySelector('[role="radiogroup"]');
    expect(radioGroup).not.toBeNull();
    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(container.querySelector('h2')?.textContent).toBe('Space–Time Tapestry');
    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelector('h2')?.textContent).toBe('Roll of Descent');
    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.querySelector('h2')?.textContent).toBe('Space–Time Tapestry');
    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(container.querySelector('h2')?.textContent).toBe('Braided Lithograph');
    act(() => {
      radioGroup?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(container.querySelector('h2')?.textContent).toBe('Braided Lithograph');

    // Interactive preview zoom & pointer/keyboard pan
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in preview"]');
    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom out preview"]');
    const resetZoomBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fit — Reset preview zoom"]'
    );
    const previewWrap = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-wrap"]');
    const previewFrame = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-frame"]');

    expect(resetZoomBtn?.textContent).toBe('Fit');
    expect(resetZoomBtn?.getAttribute('aria-label')).toBe('Fit — Reset preview zoom');
    expect(zoomOutBtn?.disabled).toBe(true);

    // Pointer down at 1x does not pan
    act(() => {
      previewWrap?.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 })
      );
    });
    expect(previewFrame?.style.transform).toBe('');

    act(() => {
      zoomInBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('150%');
    expect(resetZoomBtn?.getAttribute('aria-label')).toBe('150% — Reset preview zoom');
    expect(previewFrame?.style.transform).toContain('scale(1.5)');

    // Pointer drag-to-pan when zoomed
    act(() => {
      const downEvt = new MouseEvent('pointerdown', { bubbles: true, clientX: 120, clientY: 140 });
      Object.defineProperty(downEvt, 'pointerId', { value: 1 });
      previewWrap?.dispatchEvent(downEvt);
    });
    act(() => {
      const moveEvt = new MouseEvent('pointermove', { bubbles: true, clientX: 155, clientY: 115 });
      Object.defineProperty(moveEvt, 'pointerId', { value: 1 });
      previewWrap?.dispatchEvent(moveEvt);
    });
    expect(previewFrame?.style.transform).toContain('translate(35px, -25px)');
    act(() => {
      const upEvt = new MouseEvent('pointerup', { bubbles: true, clientX: 155, clientY: 115 });
      Object.defineProperty(upEvt, 'pointerId', { value: 1 });
      previewWrap?.dispatchEvent(upEvt);
    });

    // Keyboard +/-/0 and Arrow-key panning on dialog
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(previewFrame?.style.transform).toContain('translate(-13px, 23px)');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(previewFrame?.style.transform).toContain('translate(35px, -25px)');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(resetZoomBtn?.textContent).toBe('225%');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
    });
    expect(resetZoomBtn?.textContent).toBe('150%');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });
    expect(resetZoomBtn?.textContent).toBe('Fit');
    expect(previewFrame?.style.transform).toBe('');

    const selects = [...container.querySelectorAll<HTMLSelectElement>('select')];
    expect(selects.length).toBe(2);
    expect(selects[0]?.options.length).toBe(6);

    act(() => {
      const sizeSelect = selects[0];
      if (sizeSelect) {
        sizeSelect.value = '18x24';
        sizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const focalSelect = selects[1];
      if (focalSelect) {
        focalSelect.value = 'p_ben';
        focalSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(container.textContent).toContain('18″ × 24″ Gallery Frame');
    expect(container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML).toContain(
      'viewBox="0 0 1800 2400"'
    );

    const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes.length).toBe(2);
    for (const cb of checkboxes) {
      act(() => {
        cb.click();
      });
    }

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('triggers SVG download (with palette suffix when non-default), PNG export, and A2/inch Print PDF actions', async () => {
    await loadWallPrintFonts();
    const bundle = createTestBundle(true);
    const createObjectURL = vi.fn(() => 'blob:mock-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    act(() => {
      root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
    });

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const svgBtn = buttons.find((b) => b.textContent?.includes('Download SVG'));
    const pngBtn = buttons.find((b) => b.textContent?.includes('Print PNG'));
    const pdfBtn = buttons.find((b) => b.textContent?.includes('Print / PDF'));

    act(() => {
      svgBtn?.click();
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(anchorClickSpy).toHaveBeenCalled();
    expect(container.textContent).toContain('Downloaded kinloom-spacetime-tapestry-48x30.svg');

    // Switch to Blueprint palette + A2 sheet and verify palette-suffixed filename & metric @page rule
    const blueprintBtn = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
      (b) => b.textContent === 'Blueprint'
    );
    const sizeSelect = container.querySelector<HTMLSelectElement>('select');
    act(() => {
      blueprintBtn?.click();
      if (sizeSelect) {
        sizeSelect.value = 'a2';
        sizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    act(() => {
      svgBtn?.click();
    });
    expect(container.textContent).toContain('Downloaded kinloom-spacetime-tapestry-blueprint-a2.svg');

    const openSpy = vi.spyOn(window, 'open').mockImplementation(createSpecWindowOpenImpl(null));
    act(() => {
      pdfBtn?.click();
    });
    expect(container.textContent).toContain('Allow pop-ups');

    const callOrder: string[] = [];
    let openerValue: Window | null = window as Window | null;
    const mockPrintWin = {
      get opener(): Window | null {
        return openerValue;
      },
      set opener(value: Window | null) {
        openerValue = value;
        callOrder.push('opener=null');
      },
      closed: false,
      document: {
        open: vi.fn(() => {
          callOrder.push('document.open');
        }),
        write: vi.fn(() => {
          callOrder.push('document.write');
        }),
        close: vi.fn(() => {
          callOrder.push('document.close');
        }),
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    openSpy.mockImplementation(createSpecWindowOpenImpl(mockPrintWin as unknown as Window));
    act(() => {
      pdfBtn?.click();
    });
    expect(openSpy).toHaveBeenCalledWith('', '_blank');
    expect(mockPrintWin.opener).toBeNull();
    expect(callOrder.slice(0, 3)).toEqual(['opener=null', 'document.open', 'document.write']);
    expect(mockPrintWin.print).toHaveBeenCalledTimes(1);
    expect(mockPrintWin.document.write).toHaveBeenCalledWith(expect.stringContaining('420mm 594mm'));
    expect(container.textContent).toContain('Opened print dialog');

    // Reset back to default 48x30 Parchment for PNG export test cases
    const parchmentBtn = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
      (b) => b.textContent === 'Parchment'
    );
    act(() => {
      parchmentBtn?.click();
      if (sizeSelect) {
        sizeSelect.value = '48x30';
        sizeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    const origImage = globalThis.Image;
    const drawImage = vi.fn();
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png'], { type: 'image/png' }));
    });

    let pendingImgLoad: (() => void) | null = null;
    class MockDeferredImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        pendingImgLoad = () => this.onload?.();
      }
    }
    globalThis.Image = MockDeferredImage as unknown as typeof Image;

    act(() => {
      pngBtn?.click();
    });
    expect(pngBtn?.textContent).toBe('Print PNG');
    expect(pngBtn?.getAttribute('aria-busy')).toBe('true');
    expect(pngBtn?.disabled).toBe(true);
    expect(container.textContent).toContain('Rendering high-resolution PNG…');

    act(() => {
      pendingImgLoad?.();
    });
    expect(drawImage).toHaveBeenCalled();
    expect(pngBtn?.textContent).toBe('Print PNG');
    expect(pngBtn?.getAttribute('aria-busy')).toBeNull();
    expect(container.textContent).toContain('Downloaded kinloom-spacetime-tapestry-48x30.png');

    class MockSuccessImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        this.onload?.();
      }
    }
    globalThis.Image = MockSuccessImage as unknown as typeof Image;

    toBlobSpy.mockImplementationOnce((cb) => {
      cb(null);
    });
    act(() => {
      pngBtn?.click();
    });
    expect(container.textContent).toContain('Unable to encode PNG image.');

    ctxSpy.mockReturnValueOnce(null);
    act(() => {
      pngBtn?.click();
    });
    expect(container.textContent).toContain('Canvas rendering is unavailable');

    drawImage.mockImplementationOnce(() => {
      throw new Error('tainted canvas');
    });
    act(() => {
      pngBtn?.click();
    });
    expect(container.textContent).toContain('PNG export failed');

    class MockErrorImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        this.onerror?.();
      }
    }
    globalThis.Image = MockErrorImage as unknown as typeof Image;
    act(() => {
      pngBtn?.click();
    });
    expect(container.textContent).toContain('Unable to rasterize SVG to PNG.');

    globalThis.Image = origImage;
  });

  it('opens and closes ArchivalWallPrintModal from TreePage via the Wall Print toolbar button', async () => {
    const bundle = createTestBundle(true);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tree?surface=roll']}>
          <ArchiveProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const wallPrintBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Wall Print'
    );
    expect(wallPrintBtn).toBeDefined();

    act(() => {
      wallPrintBtn?.click();
    });
    await act(async () => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !container.querySelector('dialog')) {
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    });
    expect(container.querySelector('dialog')).not.toBeNull();
    expect(container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML).toContain('<svg');

    const closeBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('handles fetch network rejections and missing content-type headers gracefully', async () => {
    const bundle = createTestBundle(true, true);
    let callIdx = 0;
    const fetchMock = vi.fn(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        throw new Error('network offline');
      }
      return {
        ok: true,
        headers: new Headers(),
        arrayBuffer: async () => new Uint8Array([255, 216, 255]).buffer,
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
      await new Promise((r) => setTimeout(r, 40));
    });

    const previewHtml = container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML ?? '';
    expect(previewHtml).toContain('data:image/jpeg;base64,');
    vi.unstubAllGlobals();
  });

  it('embeds self-hosted WOFF2 fonts into SVG, PNG, and PDF exports while keeping live preview lightweight and awaiting document.fonts.ready', async () => {
    resetWallPrintFontCacheForTest();
    const loadedFonts = await loadWallPrintFonts();
    expect(loadedFonts.length).toBe(5);
    expect(loadedFonts.some((f) => f.family === 'Newsreader' && f.style === 'normal')).toBe(true);
    expect(loadedFonts.some((f) => f.family === 'Newsreader' && f.style === 'italic')).toBe(true);
    expect(loadedFonts.filter((f) => f.family === 'IBM Plex Mono').length).toBe(3);
    // Second call returns cached reference without re-decoding
    expect(await loadWallPrintFonts()).toBe(loadedFonts);
    // Verify decoded WOFF2 magic header ("wOF2")
    for (const face of loadedFonts) {
      expect(atob(face.woff2Base64).slice(0, 4)).toBe('wOF2');
    }

    const bundle = createTestBundle(true);
    let capturedSvgBlob: Blob | null = null;
    const createObjectURL = vi.fn((blob: Blob) => {
      if (blob.type.includes('svg')) {
        capturedSvgBlob = blob;
      }
      return 'blob:mock-font-url';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    // Start with cold cache to verify lazy preload on modal open + async export path
    resetWallPrintFontCacheForTest();
    await act(async () => {
      root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
      await new Promise((r) => setTimeout(r, 30));
    });

    // Live preview must NOT embed heavy base64 @font-face rules
    const previewHtml = container.querySelector('[data-testid="wall-print-svg-preview"]')?.innerHTML ?? '';
    expect(previewHtml).not.toContain('@font-face');
    expect(previewHtml).not.toContain('data:font/woff2');

    // 1. SVG export embeds Newsreader and IBM Plex Mono WOFF2 @font-face rules
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    const svgBtn = buttons.find((b) => b.textContent?.includes('Download SVG'));
    const pngBtn = buttons.find((b) => b.textContent?.includes('Print PNG'));

    await act(async () => {
      svgBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(capturedSvgBlob).not.toBeNull();
    const exportedSvgText = await (capturedSvgBlob as unknown as Blob).text();
    expect(exportedSvgText).toContain('<defs><style>@font-face{');
    expect(exportedSvgText).toContain("font-family:'Newsreader'");
    expect(exportedSvgText).toContain("font-family:'IBM Plex Mono'");
    expect(exportedSvgText).toContain('data:font/woff2;base64,');

    // 2. PNG rasterization receives the font-embedded SVG data URI
    const origImage = globalThis.Image;
    let capturedPngSvgSrc = '';
    class CaptureSrcImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(val: string) {
        capturedPngSvgSrc = val;
        this.onload?.();
      }
    }
    globalThis.Image = CaptureSrcImage as unknown as typeof Image;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png'], { type: 'image/png' }));
    });

    await act(async () => {
      pngBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const decodedPngSvg = decodeURIComponent(
      capturedPngSvgSrc.replace('data:image/svg+xml;charset=utf-8,', '')
    );
    expect(decodedPngSvg).toContain('@font-face{');
    expect(decodedPngSvg).toContain('data:font/woff2;base64,');
    globalThis.Image = origImage;

    // 3. PDF print window awaits printWin.document.fonts.ready before calling print()
    let resolveFontsReady: (() => void) | undefined;
    const fontsReadyPromise = new Promise<void>((resolve) => {
      resolveFontsReady = resolve;
    });
    let writtenHtml = '';
    const mockPrintWin = {
      opener: window as Window | null,
      closed: false,
      document: {
        open: vi.fn(),
        write: vi.fn((html: string) => {
          writtenHtml = html;
        }),
        close: vi.fn(),
        fonts: { ready: fontsReadyPromise },
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    vi.spyOn(window, 'open').mockImplementation(createSpecWindowOpenImpl(mockPrintWin as unknown as Window));

    const status = openWallPrintPdfWindow({
      preset: 'spacetime-tapestry',
      palette: 'parchment',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
      widthPx: 4800,
      heightPx: 3000,
      physicalSize: '48x30',
      physicalSizeLabel: '48″ × 30″ Gallery',
      stats: {
        peopleCount: 3,
        generationsCount: 2,
        placesCount: 2,
        spansCount: 1,
        eventsCount: 1,
        portraitsCount: 0,
        redactedCount: 1,
      },
    });
    expect(status).toContain('Opened print dialog');
    expect(mockPrintWin.opener).toBeNull();
    expect(writtenHtml).toContain('@font-face{');
    expect(writtenHtml).toContain('data:font/woff2;base64,');
    expect(mockPrintWin.print).not.toHaveBeenCalled();

    resolveFontsReady?.();
    await fontsReadyPromise;
    await new Promise((r) => setTimeout(r, 10));
    expect(mockPrintWin.print).toHaveBeenCalledTimes(1);

    // 4. PDF print window falls back after bounded timeout if document.fonts.ready never settles
    const hangingPrintWin = {
      opener: window as Window | null,
      closed: false,
      document: {
        open: vi.fn(),
        write: vi.fn(),
        close: vi.fn(),
        fonts: { ready: new Promise<void>(() => {}) },
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    vi.spyOn(window, 'open').mockImplementation(
      createSpecWindowOpenImpl(hangingPrintWin as unknown as Window)
    );
    openWallPrintPdfWindow(
      {
        preset: 'spacetime-tapestry',
        palette: 'parchment',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
        widthPx: 4800,
        heightPx: 3000,
        physicalSize: '48x30',
        physicalSizeLabel: '48″ × 30″ Gallery',
        stats: {
          peopleCount: 3,
          generationsCount: 2,
          placesCount: 2,
          spansCount: 1,
          eventsCount: 1,
          portraitsCount: 0,
          redactedCount: 1,
        },
      },
      { fontReadyTimeoutMs: 25 }
    );
    expect(hangingPrintWin.opener).toBeNull();
    expect(hangingPrintWin.print).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 50));
    expect(hangingPrintWin.print).toHaveBeenCalledTimes(1);

    // 5. PDF print window skips writing and printing if the tab is already closed
    const closedPrintWin = {
      opener: window as Window | null,
      closed: true,
      document: {
        open: vi.fn(),
        write: vi.fn(),
        close: vi.fn(),
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    vi.spyOn(window, 'open').mockImplementation(
      createSpecWindowOpenImpl(closedPrintWin as unknown as Window)
    );
    openWallPrintPdfWindow({
      preset: 'spacetime-tapestry',
      palette: 'parchment',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
      widthPx: 4800,
      heightPx: 3000,
      physicalSize: '48x30',
      physicalSizeLabel: '48″ × 30″ Gallery',
      stats: {
        peopleCount: 3,
        generationsCount: 2,
        placesCount: 2,
        spansCount: 1,
        eventsCount: 1,
        portraitsCount: 0,
        redactedCount: 1,
      },
    });
    expect(closedPrintWin.opener).toBeNull();
    expect(closedPrintWin.document.open).not.toHaveBeenCalled();
    expect(closedPrintWin.document.write).not.toHaveBeenCalled();
    expect(closedPrintWin.document.close).not.toHaveBeenCalled();
    expect(closedPrintWin.focus).not.toHaveBeenCalled();
    expect(closedPrintWin.print).not.toHaveBeenCalled();

    // 6. PDF print window skips print() if the tab closes while awaiting document.fonts.ready
    let resolveDelayedFonts: (() => void) | undefined;
    const delayedFontsPromise = new Promise<void>((resolve) => {
      resolveDelayedFonts = resolve;
    });
    const closedLaterPrintWin = {
      opener: window as Window | null,
      closed: false,
      document: {
        open: vi.fn(),
        write: vi.fn(),
        close: vi.fn(),
        fonts: { ready: delayedFontsPromise },
      },
      focus: vi.fn(),
      print: vi.fn(),
    };
    vi.spyOn(window, 'open').mockImplementation(
      createSpecWindowOpenImpl(closedLaterPrintWin as unknown as Window)
    );
    openWallPrintPdfWindow(
      {
        preset: 'spacetime-tapestry',
        palette: 'parchment',
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>',
        widthPx: 4800,
        heightPx: 3000,
        physicalSize: '48x30',
        physicalSizeLabel: '48″ × 30″ Gallery',
        stats: {
          peopleCount: 3,
          generationsCount: 2,
          placesCount: 2,
          spansCount: 1,
          eventsCount: 1,
          portraitsCount: 0,
          redactedCount: 1,
        },
      },
      { fontReadyTimeoutMs: 5000 }
    );
    closedLaterPrintWin.closed = true;
    resolveDelayedFonts?.();
    await delayedFontsPromise;
    await Promise.resolve();
    expect(closedLaterPrintWin.print).not.toHaveBeenCalled();
  });

  it('reveals CanvasPanControls when zoomed above 100%, pans by 48px within bounds, isolates pointerdown, and announces reset', () => {
    const bundle = createTestBundle(true);

    act(() => {
      root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
    });

    expect(container.querySelector('[role="group"][aria-label="Wall print pan controls"]')).toBeNull();

    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in preview"]');
    const resetZoomBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fit — Reset preview zoom"]'
    );
    const previewWrap = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-wrap"]');
    const previewFrame = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-frame"]');

    act(() => {
      zoomInBtn?.click();
    });
    expect(resetZoomBtn?.getAttribute('aria-label')).toBe('150% — Reset preview zoom');

    const panGroup = container.querySelector<HTMLDivElement>(
      '[role="group"][aria-label="Wall print pan controls"]'
    );
    expect(panGroup).not.toBeNull();

    const panUp = panGroup?.querySelector<HTMLButtonElement>('button[aria-label="Pan up"]');
    const panDown = panGroup?.querySelector<HTMLButtonElement>('button[aria-label="Pan down"]');
    const panLeft = panGroup?.querySelector<HTMLButtonElement>('button[aria-label="Pan left"]');
    const panRight = panGroup?.querySelector<HTMLButtonElement>('button[aria-label="Pan right"]');
    expect(panUp).not.toBeNull();
    expect(panDown).not.toBeNull();
    expect(panLeft).not.toBeNull();
    expect(panRight).not.toBeNull();

    const captureSpy = vi.fn();
    if (previewWrap) {
      previewWrap.setPointerCapture = captureSpy;
    }
    act(() => {
      const btnDown = new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 });
      Object.defineProperty(btnDown, 'pointerId', { value: 4 });
      panRight?.dispatchEvent(btnDown);
    });
    expect(captureSpy).not.toHaveBeenCalled();
    expect(previewWrap?.className).not.toContain('is-dragging');

    act(() => {
      panRight?.click();
    });
    expect(previewFrame?.style.transform).toContain('translate(48px)');

    act(() => {
      panDown?.click();
    });
    expect(previewFrame?.style.transform).toContain('translate(48px, 48px)');

    act(() => {
      panLeft?.click();
    });
    expect(previewFrame?.style.transform).toContain('translate(0px, 48px)');

    act(() => {
      panUp?.click();
    });
    expect(previewFrame?.style.transform).toContain('translate(0px)');

    for (let i = 0; i < 6; i += 1) {
      act(() => {
        panLeft?.click();
        panUp?.click();
      });
    }
    expect(previewFrame?.style.transform).toContain('translate(-190px, -190px)');

    act(() => {
      resetZoomBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('Fit');
    expect(previewFrame?.style.transform).toBe('');
    expect(container.querySelector('[role="group"][aria-label="Wall print pan controls"]')).toBeNull();
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toBe(
      'Preview zoom and pan reset.'
    );
  });

  it('does not intercept or preventDefault on Ctrl, Meta, or Alt key combinations while preserving Shift on symbol keys', () => {
    const bundle = createTestBundle(true);

    act(() => {
      root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
    });

    const dialog = container.querySelector('dialog');
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in preview"]');
    const resetZoomBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fit — Reset preview zoom"]'
    );
    const previewFrame = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-frame"]');

    act(() => {
      zoomInBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('150%');
    const initialTransform = previewFrame?.style.transform ?? '';
    expect(initialTransform).toContain('scale(1.5)');

    const modifiers: ReadonlyArray<Pick<KeyboardEventInit, 'ctrlKey' | 'metaKey' | 'altKey'>> = [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
    ];
    const keys = ['+', '=', '-', '_', '0', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

    for (const modifier of modifiers) {
      for (const key of keys) {
        const evt = new KeyboardEvent('keydown', { key, ...modifier, bubbles: true, cancelable: true });
        act(() => {
          dialog?.dispatchEvent(evt);
        });
        expect(evt.defaultPrevented).toBe(false);
        expect(resetZoomBtn?.textContent).toBe('150%');
        expect(previewFrame?.style.transform).toBe(initialTransform);
      }
    }

    // Shift alone on + and _ remains active when shortcuts are enabled (standalone render defaults to true)
    const shiftPlus = new KeyboardEvent('keydown', {
      key: '+',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      dialog?.dispatchEvent(shiftPlus);
    });
    expect(shiftPlus.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('225%');

    const shiftUnderscore = new KeyboardEvent('keydown', {
      key: '_',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      dialog?.dispatchEvent(shiftUnderscore);
    });
    expect(shiftUnderscore.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('150%');
  });

  it('gates single-key zoom shortcuts on ArchiveUiProvider singleKeyShortcutsEnabled while keeping toolbar zoom buttons and Arrow panning active', async () => {
    window.localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, 'false');
    const bundle = createTestBundle(true);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
    };

    let setShortcutsEnabled: ((enabled: boolean) => void) | null = null;

    await act(async () => {
      root.render(
        <ArchiveDataProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
          <ArchiveUiProvider>
            <WallPrintShortcutHarness
              bundle={bundle}
              onReady={(setter) => {
                setShortcutsEnabled = setter;
              }}
            />
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const dialog = container.querySelector('dialog');
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in preview"]');
    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom out preview"]');
    const resetZoomBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Fit — Reset preview zoom"]'
    );
    const previewFrame = container.querySelector<HTMLDivElement>('[class*="wall-print-preview-frame"]');

    // When disabled, +, =, -, _, and 0 do nothing and do not preventDefault
    for (const key of ['+', '=', '-', '_', '0']) {
      const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => {
        dialog?.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(false);
      expect(resetZoomBtn?.textContent).toBe('Fit');
    }

    // Toolbar zoom buttons still work when single-key shortcuts are disabled
    act(() => {
      zoomInBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('150%');
    expect(previewFrame?.style.transform).toContain('scale(1.5)');

    for (const key of ['+', '=', '-', '_', '0']) {
      const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => {
        dialog?.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(false);
      expect(resetZoomBtn?.textContent).toBe('150%');
    }

    // Unmodified Arrow-key panning still works when zoomed and single-key shortcuts are disabled
    const arrowRight = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    const arrowDown = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(arrowRight);
      dialog?.dispatchEvent(arrowDown);
    });
    expect(arrowRight.defaultPrevented).toBe(true);
    expect(arrowDown.defaultPrevented).toBe(true);
    expect(previewFrame?.style.transform).toContain('translate(48px, 48px)');

    const arrowLeft = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true });
    const arrowUp = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(arrowLeft);
      dialog?.dispatchEvent(arrowUp);
    });
    expect(arrowLeft.defaultPrevented).toBe(true);
    expect(arrowUp.defaultPrevented).toBe(true);
    expect(previewFrame?.style.transform).toContain('translate(0px)');

    act(() => {
      zoomOutBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('Fit');

    act(() => {
      zoomInBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('150%');

    act(() => {
      resetZoomBtn?.click();
    });
    expect(resetZoomBtn?.textContent).toBe('Fit');

    // Re-enabling singleKeyShortcutsEnabled restores +, =, -, _, and 0
    act(() => {
      setShortcutsEnabled?.(true);
    });

    const eqEvt = new KeyboardEvent('keydown', { key: '=', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(eqEvt);
    });
    expect(eqEvt.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('150%');

    const plusEvt = new KeyboardEvent('keydown', { key: '+', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(plusEvt);
    });
    expect(plusEvt.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('225%');

    const underscoreEvt = new KeyboardEvent('keydown', { key: '_', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(underscoreEvt);
    });
    expect(underscoreEvt.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('150%');

    const zeroEvt = new KeyboardEvent('keydown', { key: '0', bubbles: true, cancelable: true });
    act(() => {
      dialog?.dispatchEvent(zeroEvt);
    });
    expect(zeroEvt.defaultPrevented).toBe(true);
    expect(resetZoomBtn?.textContent).toBe('Fit');
  });

  it('restores exact poster settings from TreePage deep link, syncs changes via replace, and clears wall print params on close', async () => {
    const bundle = createTestBundle(true);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
    };

    let currentSearch = '';
    const handleSearch = (next: string): void => {
      currentSearch = next;
    };

    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={[
            '/tree?surface=fan&branch=mercer&print=1&preset=celestial-astrolabe&palette=nocturne&size=30x30',
          ]}
        >
          <ArchiveProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
            <LocationProbe onSearch={handleSearch} />
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('dialog')).not.toBeNull();
    });

    const dialog = container.querySelector('dialog');
    expect(dialog?.querySelector('h2')?.textContent).toBe('Celestial Ahnentafel');
    const paletteBtns = [...(dialog?.querySelectorAll<HTMLButtonElement>('button[aria-pressed]') ?? [])];
    expect(paletteBtns[1]?.getAttribute('aria-pressed')).toBe('true');
    const selects = [...(dialog?.querySelectorAll<HTMLSelectElement>('select') ?? [])];
    expect(selects[0]?.value).toBe('30x30');

    // Changing palette and unchecking events updates URL while preserving unrelated tree params
    act(() => {
      paletteBtns[2]?.click();
    });
    const checkboxes = [...(dialog?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])];
    act(() => {
      checkboxes[1]?.click();
    });
    expect(currentSearch).toContain('surface=fan');
    expect(currentSearch).toContain('branch=mercer');
    expect(currentSearch).toContain('print=1');
    expect(currentSearch).toContain('preset=celestial-astrolabe');
    expect(currentSearch).toContain('palette=blueprint');
    expect(currentSearch).toContain('events=0');

    // Closing removes all wall print params while keeping surface & branch intact
    const closeBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();
    const afterCloseParams = new URLSearchParams(currentSearch);
    expect(afterCloseParams.get('surface')).toBe('fan');
    expect(afterCloseParams.get('branch')).toBe('mercer');
    expect(afterCloseParams.has('print')).toBe(false);
    expect(afterCloseParams.has('preset')).toBe(false);
    expect(afterCloseParams.has('palette')).toBe(false);
    expect(afterCloseParams.has('events')).toBe(false);
  });

  it('opens from PersonPage deep link with portraits=0&events=0, rejects living focal IDs, and preserves unrelated params on close', async () => {
    const bundle = createTestBundle(true);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
    };

    let currentSearch = '';
    const handleSearch = (next: string): void => {
      currentSearch = next;
    };

    await act(async () => {
      root.render(
        <MemoryRouter
          key="person-deep-link"
          initialEntries={['/person/arthur-mercer?event=ev_1812&print=1&portraits=0&events=0']}
        >
          <ArchiveProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
            <LocationProbe onSearch={handleSearch} />
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('dialog')).not.toBeNull();
    });

    const dialog = container.querySelector('dialog');
    const checkboxes = [...(dialog?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])];
    expect(checkboxes[0]?.checked).toBe(false);
    expect(checkboxes[1]?.checked).toBe(false);
    const selects = [...(dialog?.querySelectorAll<HTMLSelectElement>('select') ?? [])];
    expect(selects[1]?.value).toBe('p_arthur');

    const closeBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();
    const afterCloseParams = new URLSearchParams(currentSearch);
    expect(afterCloseParams.get('event')).toBe('ev_1812');
    expect(afterCloseParams.has('print')).toBe(false);
    expect(afterCloseParams.has('portraits')).toBe(false);
    expect(afterCloseParams.has('events')).toBe(false);

    // Invalid preset/palette/size and living-person focal ID fall back safely without exposing living data
    await act(async () => {
      root.render(
        <MemoryRouter
          key="tree-invalid-fallback"
          initialEntries={['/tree?print=1&preset=bogus&palette=invalid&size=huge&focal=p_living']}
        >
          <ArchiveProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('dialog')).not.toBeNull();
    });
    const fallbackDialog = container.querySelector('dialog');
    expect(fallbackDialog?.querySelector('h2')?.textContent).toBe('Space–Time Tapestry');
    const fallbackSelects = [...(fallbackDialog?.querySelectorAll<HTMLSelectElement>('select') ?? [])];
    expect(fallbackSelects[0]?.value).toBe('48x30');
    expect(fallbackSelects[1]?.value).toBe('');
    expect(fallbackDialog?.textContent).not.toContain('Jordan LivingHidden');
  });

  it('shares rasterized PNG via Web Share Level 2, ignores AbortError silently, and falls back to PNG download when unsupported', async () => {
    await loadWallPrintFonts();
    const bundle = createTestBundle(true);

    const origShare = Object.getOwnPropertyDescriptor(navigator, 'share');
    const origCanShare = Object.getOwnPropertyDescriptor(navigator, 'canShare');
    const origImage = globalThis.Image;

    const createObjectURL = vi.fn(() => 'blob:mock-share-url');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => {
      cb(new Blob(['png-bytes'], { type: 'image/png' }));
    });
    class MockImmediateImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_val: string) {
        this.onload?.();
      }
    }
    globalThis.Image = MockImmediateImage as unknown as typeof Image;

    try {
      const shareMock = vi.fn().mockResolvedValue(undefined);
      const canShareMock = vi.fn().mockReturnValue(true);
      Object.defineProperty(navigator, 'share', {
        value: shareMock,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(navigator, 'canShare', {
        value: canShareMock,
        writable: true,
        configurable: true,
      });

      act(() => {
        root.render(<ArchivalWallPrintModal open bundle={bundle} familyName="Mercer" onClose={vi.fn()} />);
      });

      const shareImgBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('Share Poster Image')
      );
      expect(shareImgBtn).toBeDefined();

      // 1. Supported Web Share Level 2 invokes navigator.share({ files: [pngFile] })
      await act(async () => {
        shareImgBtn?.click();
      });
      await vi.waitFor(() => {
        expect(shareMock).toHaveBeenCalledTimes(1);
      });
      const sharedArg = shareMock.mock.calls[0]?.[0] as ShareData | undefined;
      expect(sharedArg?.files?.[0]).toBeInstanceOf(File);
      expect(sharedArg?.files?.[0]?.type).toBe('image/png');
      expect(sharedArg?.files?.[0]?.name).toBe('kinloom-spacetime-tapestry-48x30.png');
      expect(anchorClickSpy).not.toHaveBeenCalled();
      expect(container.textContent).toContain('Shared kinloom-spacetime-tapestry-48x30.png.');

      // 2. User cancellation (AbortError) clears status silently without downloading
      const abortErr = new Error('User cancelled');
      abortErr.name = 'AbortError';
      shareMock.mockRejectedValueOnce(abortErr);
      await act(async () => {
        shareImgBtn?.click();
      });
      await vi.waitFor(() => {
        expect(shareMock).toHaveBeenCalledTimes(2);
      });
      expect(anchorClickSpy).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain('unavailable');
      expect(container.textContent).not.toContain('Preparing poster image');

      // 3. Unsupported canShare falls back to downloading PNG and updates status
      canShareMock.mockReturnValue(false);
      await act(async () => {
        shareImgBtn?.click();
      });
      await vi.waitFor(() => {
        expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      });
      expect(container.textContent).toContain(
        'Native image sharing is unavailable here — downloaded kinloom-spacetime-tapestry-48x30.png.'
      );
    } finally {
      globalThis.Image = origImage;
      if (origShare) {
        Object.defineProperty(navigator, 'share', origShare);
      } else {
        Reflect.deleteProperty(navigator, 'share');
      }
      if (origCanShare) {
        Object.defineProperty(navigator, 'canShare', origCanShare);
      } else {
        Reflect.deleteProperty(navigator, 'canShare');
      }
    }
  });

  it('opens ShareInviteModal from Share Studio Link with deep-link URL, private invite minting, and living-person privacy checks', async () => {
    const privateBundle = compileArchive({
      siteConfig: SITE_CONFIG,
      mode: 'private',
      people: [
        {
          id: 'p_arthur',
          slug: 'arthur-mercer',
          full_name: 'Arthur Mercer',
          given_name: 'Arthur',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          branch: 'mercer',
          birth_edtf: '1780',
          death_edtf: '1850',
          portrait_url: null,
        },
        {
          id: 'p_living',
          slug: 'jordan-living',
          full_name: 'Jordan LivingHidden',
          given_name: 'Jordan',
          surname: 'LivingHidden',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'descendant',
          branch: 'mercer',
          birth_edtf: '1999',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
    }).bundle;

    const getOrCreatePersonalShareInvite = vi.fn(async (params?: { next?: string; label?: string }) => {
      const shareUrl = `https://archive.example.org/invite/inv_print_123?next=${encodeURIComponent(params?.next ?? '/')}`;
      return {
        invite: {
          token: 'inv_print_123',
          role: 'viewer' as const,
          label: 'Personal share link',
          created_by: 'u_1',
          created_at: '2026-01-01T00:00:00Z',
          expires_at: '2026-02-01T00:00:00Z',
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: shareUrl,
        share_url: shareUrl,
        reused: false,
      };
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: privateBundle, etag: null, notModified: false }),
      loadReadings: async () => ({ version: 1, documents: {}, event_page_map: {} }),
      getSession: async () => ({
        session: {
          authenticated: true,
          principal_kind: 'user',
          role: 'admin',
          user: {
            id: 'u_1',
            email: 'steward@example.org',
            display_name: 'Archive Steward',
            role: 'admin',
          },
          invite: null,
          access_scope: 'private',
        },
        capabilities: {
          canReadArchive: true,
          canEdit: true,
          canReview: true,
          canManageUsers: true,
          canCreateInvites: true,
          canUploadMedia: true,
          hasRevisionHistory: false,
          hasTalk: false,
          canManageSite: true,
        },
      }),
      getOrCreatePersonalShareInvite,
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/tree?print=1&palette=nocturne']}>
          <ArchiveProvider dataSource={dataSource} siteConfig={SITE_CONFIG} baseUrl="/">
            <TreePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('dialog')).not.toBeNull();
    });

    const shareLinkBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Share Studio Link')
    );
    expect(shareLinkBtn).toBeDefined();

    await act(async () => {
      shareLinkBtn?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="share-invite-modal"]')).not.toBeNull();
    });

    const shareModal = document.body.querySelector('[data-testid="share-invite-modal"]');
    expect(shareModal?.textContent).toContain('Share archival wall print');
    await vi.waitFor(() => {
      expect(getOrCreatePersonalShareInvite).toHaveBeenCalled();
    });
    const requestedNext = getOrCreatePersonalShareInvite.mock.calls[0]?.[0]?.next ?? '';
    expect(requestedNext).toContain('/tree?');
    expect(requestedNext).toContain('print=1');
    expect(requestedNext).toContain('palette=nocturne');
    expect(shareModal?.textContent).not.toContain('Jordan LivingHidden');
  });
});
