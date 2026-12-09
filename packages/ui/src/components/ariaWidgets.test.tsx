/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  KinloomSiteConfig,
  MediaItem,
  MigrationStop,
  ReadingDocument,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, createRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPublishingClient } from '../adapters/bookPublishingClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { handleTablistKeyDown, type RovingOrientation, useRovingTabIndex } from '../hooks/keyboardNav.js';
import type {
  UiBookCompileResponse,
  UiBookMemberStatusResponse,
  UiBookStatusResponse,
} from '../lib/bookPublishingModel.js';
import { EvidencePage } from '../pages/EvidencePage.js';
import { EvidenceMediaLightbox, EvidenceMediaTab } from '../pages/evidence/EvidenceMediaTab.js';
import { MapStopDrawerAndDock } from '../pages/map/MapStopDrawerAndDock.js';
import { BookDownloadPage } from '../plugins/bookPublishing/BookDownloadPage.js';
import { BookPublishingProvider } from '../plugins/bookPublishing/BookPublishingContext.js';
import { BookPublishingSpecFieldset } from '../plugins/bookPublishing/BookPublishingReadinessSection.js';
import { computeLivePrepressMetrics } from '../plugins/bookPublishing/prepressPreview.js';
import { StatusAnnouncer } from './StatusAnnouncer.js';
import { SourceReaderToolbar } from './sourceReader/SourceReaderToolbar.js';
import { TogglePillGroup } from './TogglePillGroup.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeContainer: HTMLDivElement | null = null;
let activeRoot: Root | null = null;

async function mount(
  node: React.ReactNode
): Promise<{ container: HTMLDivElement; rerender: (next: React.ReactNode) => Promise<void> }> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return {
    container,
    rerender: async (next: React.ReactNode) => {
      await act(async () => {
        root.render(next);
      });
      await act(async () => {
        await Promise.resolve();
      });
    },
  };
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
    });
  }
  activeContainer?.remove();
  activeRoot = null;
  activeContainer = null;
});

function pressKey(target: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

const RovingHarness: React.FC<{
  readonly items: readonly string[];
  readonly initialActive: string;
  readonly orientation?: RovingOrientation;
  readonly disabledIds?: readonly string[];
  readonly disabled?: boolean;
  readonly onSelectSpy?: (next: string) => void;
}> = ({ items, initialActive, orientation, disabledIds = [], disabled = false, onSelectSpy }) => {
  const [active, setActive] = useState(initialActive);
  const { getTabIndex, setItemRef, onKeyDown } = useRovingTabIndex({
    items,
    activeId: active,
    onSelect: (next) => {
      setActive(next);
      onSelectSpy?.(next);
    },
    orientation,
    isDisabled: disabledIds.length > 0 ? (item) => disabledIds.includes(item) : undefined,
    disabled,
  });

  return (
    <div role="tablist" onKeyDown={onKeyDown}>
      {items.map((item) => (
        <button
          key={item}
          ref={setItemRef(item)}
          type="button"
          role="tab"
          data-item={item}
          tabIndex={getTabIndex(item)}
          aria-selected={active === item}
          disabled={disabled || disabledIds.includes(item)}
          onClick={() => setActive(item)}
        >
          {item}
        </button>
      ))}
    </div>
  );
};

describe('useRovingTabIndex', () => {
  it('navigates horizontally with ArrowRight, ArrowLeft, Home, and End while wrapping and moving focus', async () => {
    const onSelectSpy = vi.fn();
    const { container } = await mount(
      <RovingHarness
        items={['a', 'b', 'c']}
        initialActive="a"
        orientation="horizontal"
        onSelectSpy={onSelectSpy}
      />
    );

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((el) => el.tabIndex)).toEqual([0, -1, -1]);

    tabs[0]?.focus();
    await act(async () => {
      pressKey(tabs[0]!, 'ArrowRight');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('b');
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs.map((el) => el.tabIndex)).toEqual([-1, 0, -1]);

    // Vertical arrow should be ignored when orientation is horizontal
    await act(async () => {
      const ev = pressKey(tabs[1]!, 'ArrowDown');
      expect(ev.defaultPrevented).toBe(false);
    });
    expect(onSelectSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      pressKey(tabs[1]!, 'End');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('c');
    expect(document.activeElement).toBe(tabs[2]);

    await act(async () => {
      pressKey(tabs[2]!, 'ArrowRight');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('a');
    expect(document.activeElement).toBe(tabs[0]);

    await act(async () => {
      pressKey(tabs[0]!, 'ArrowLeft');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('c');
    expect(document.activeElement).toBe(tabs[2]);

    await act(async () => {
      pressKey(tabs[2]!, 'Home');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('a');
    expect(document.activeElement).toBe(tabs[0]);
  });

  it('supports vertical and both orientations, skips disabled items, and falls back to first enabled item', async () => {
    const onSelectSpy = vi.fn();
    const { container } = await mount(
      <RovingHarness
        items={['first', 'second', 'third', 'fourth']}
        initialActive="second"
        orientation="vertical"
        disabledIds={['first', 'third']}
        onSelectSpy={onSelectSpy}
      />
    );

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((el) => el.tabIndex)).toEqual([-1, 0, -1, -1]);

    // ArrowDown skips disabled 'third' -> 'fourth'
    await act(async () => {
      pressKey(tabs[1]!, 'ArrowDown');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('fourth');
    expect(document.activeElement).toBe(tabs[3]);

    // Home skips disabled 'first' -> 'second'
    await act(async () => {
      pressKey(tabs[3]!, 'Home');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('second');
    expect(document.activeElement).toBe(tabs[1]);

    // End resolves to 'fourth'
    await act(async () => {
      pressKey(tabs[1]!, 'End');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('fourth');

    // ArrowUp skips disabled 'third' -> 'second'
    await act(async () => {
      pressKey(tabs[3]!, 'ArrowUp');
    });
    expect(onSelectSpy).toHaveBeenLastCalledWith('second');

    // Unhandled key does nothing
    await act(async () => {
      const ev = pressKey(tabs[1]!, 'Tab');
      expect(ev.defaultPrevented).toBe(false);
    });
  });

  it('handles disabled group, all-disabled items, empty items, and missing activeId fallback', async () => {
    const onSelectSpy = vi.fn();
    const { container, rerender } = await mount(
      <RovingHarness
        items={['x', 'y']}
        initialActive="missing"
        orientation="both"
        disabled={true}
        onSelectSpy={onSelectSpy}
      />
    );
    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    // Missing activeId falls back to first enabled item
    expect(tabs[0]?.tabIndex).toBe(0);
    expect(tabs[1]?.tabIndex).toBe(-1);

    await act(async () => {
      pressKey(tabs[0]!, 'ArrowRight');
    });
    expect(onSelectSpy).not.toHaveBeenCalled();

    // All items disabled -> all tabIndex -1 and keydown is no-op
    await rerender(
      <RovingHarness
        items={['x', 'y']}
        initialActive="x"
        orientation="both"
        disabledIds={['x', 'y']}
        onSelectSpy={onSelectSpy}
      />
    );
    const allDisabledTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(allDisabledTabs.map((el) => el.tabIndex)).toEqual([-1, -1]);
    await act(async () => {
      pressKey(allDisabledTabs[0]!, 'Home');
      pressKey(allDisabledTabs[0]!, 'End');
      pressKey(allDisabledTabs[0]!, 'ArrowRight');
    });
    expect(onSelectSpy).not.toHaveBeenCalled();

    // Empty items list
    await rerender(<RovingHarness items={[]} initialActive="" onSelectSpy={onSelectSpy} />);
    const emptyList = container.querySelector<HTMLElement>('[role="tablist"]')!;
    await act(async () => {
      pressKey(emptyList, 'ArrowRight');
    });
    expect(onSelectSpy).not.toHaveBeenCalled();
  });
});

describe('TogglePillGroup', () => {
  it('renders role=group with aria-label, aria-pressed states, and pill-btn/active classes', async () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLDivElement>();
    const { container } = await mount(
      <TogglePillGroup
        containerRef={ref}
        className="custom-group"
        ariaLabel="Sample filter"
        value="b"
        onChange={onChange}
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
          { value: 'c', label: 'Gamma', disabled: true },
        ]}
      />
    );

    const group = container.querySelector<HTMLDivElement>('[role="group"]');
    expect(group).toBeTruthy();
    expect(ref.current).toBe(group);
    expect(group?.getAttribute('aria-label')).toBe('Sample filter');
    expect(group?.className).toContain('custom-group');

    const buttons = Array.from(group!.querySelectorAll<HTMLButtonElement>('button[type="button"]'));
    expect(buttons).toHaveLength(3);
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[0]?.className).toContain('pill-btn');
    expect(buttons[0]?.className).not.toContain('active');
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[1]?.className).toContain('pill-btn');
    expect(buttons[1]?.className).toContain('active');
    expect(buttons[2]?.disabled).toBe(true);

    await act(async () => {
      buttons[0]?.click();
    });
    expect(onChange).toHaveBeenCalledWith('a');
  });
});

describe('StatusAnnouncer', () => {
  it('mounts persistently with visually-hidden, role=status, aria-live=polite, and aria-atomic=true', async () => {
    const { container, rerender } = await mount(<StatusAnnouncer message="" />);

    const region = container.querySelector<HTMLDivElement>('[role="status"]');
    expect(region).toBeTruthy();
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.getAttribute('aria-atomic')).toBe('true');
    expect(region?.className).toContain('visually-hidden');
    expect(region?.textContent).toBe('');

    await rerender(
      <StatusAnnouncer message="1880, Boston, Origin" politeness="assertive" className="extra" />
    );
    expect(region?.getAttribute('aria-live')).toBe('assertive');
    expect(region?.className).toContain('extra');
    expect(region?.textContent).toBe('1880, Boston, Origin');
  });
});

describe('Surface 1: SourceReaderToolbar view-mode pills', () => {
  it('exposes aria-pressed on view-mode toggle pills via TogglePillGroup', async () => {
    const onChangeViewMode = vi.fn();
    const doc: ReadingDocument = {
      source_id: 'src_1',
      title: 'Ledger 1875',
      author: 'County Clerk',
      provenance: 'Synthetic Archive',
      pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', image_url: 'p1.jpg', text: 'Sample text.' }],
    };

    const { container } = await mount(
      <SourceReaderToolbar
        currentDoc={doc}
        safeIdx={0}
        hasScan={true}
        effectiveMode="split"
        searchTerm=""
        mobileSearchOpen={false}
        matchingPageIndices={[]}
        onChangePageIdx={vi.fn()}
        onChangeViewMode={onChangeViewMode}
        onChangeSearchTerm={vi.fn()}
        onChangeMobileSearchOpen={vi.fn()}
      />
    );

    const group = container.querySelector<HTMLDivElement>('[role="group"][aria-label="Document view mode"]');
    expect(group).toBeTruthy();
    const buttons = Array.from(group!.querySelectorAll<HTMLButtonElement>('button[type="button"]'));
    expect(buttons.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Transcript', 'false'],
      ['Side-by-Side', 'true'],
      ['Original Scan', 'false'],
    ]);

    await act(async () => {
      buttons[2]?.click();
    });
    expect(onChangeViewMode).toHaveBeenCalledWith('scan');
  });

  it('handles pager navigation, mobile search toggle, search matching, and match-page pills in SourceReaderToolbar', async () => {
    const onChangePageIdx = vi.fn();
    const onChangeSearchTerm = vi.fn();
    const onChangeMobileSearchOpen = vi.fn();
    const doc: ReadingDocument = {
      source_id: 'src_doc_2',
      title: 'Synthetic Diary',
      author: 'Sidney Jones',
      provenance: 'Synthetic Archive',
      pages: [
        { page: 1, label: 'Page 1', file: 'p1.txt', text: 'First page alpha.' },
        { page: 2, label: 'Page 2', file: 'p2.txt', text: 'Second page beta.' },
        { page: 3, label: 'Page 3', file: 'p3.txt', text: 'Third page beta.' },
      ],
    };

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    try {
      const { container, rerender } = await mount(
        <SourceReaderToolbar
          currentDoc={doc}
          safeIdx={1}
          hasScan={false}
          effectiveMode="text"
          searchTerm="beta"
          mobileSearchOpen={false}
          matchingPageIndices={[1, 2]}
          onChangePageIdx={onChangePageIdx}
          onChangeViewMode={vi.fn()}
          onChangeSearchTerm={onChangeSearchTerm}
          onChangeMobileSearchOpen={onChangeMobileSearchOpen}
        />
      );

      // Prev & Next buttons invoke functional updaters
      const prevBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Previous page"]')!;
      const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!;
      await act(async () => {
        prevBtn.click();
        nextBtn.click();
      });
      const prevUpdater = onChangePageIdx.mock.calls[0]?.[0] as (i: number) => number;
      const nextUpdater = onChangePageIdx.mock.calls[1]?.[0] as (i: number) => number;
      expect(prevUpdater(1)).toBe(0);
      expect(nextUpdater(1)).toBe(2);

      // Select page dropdown
      const select = container.querySelector<HTMLSelectElement>(
        'select[aria-label="Select transcription page"]'
      )!;
      await act(async () => {
        select.value = '2';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(onChangePageIdx).toHaveBeenCalledWith(2);

      // Match page pill click (plural "2 matching pages:")
      expect(container.textContent).toContain('2 matching pages:');
      const matchBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
        b.textContent?.includes('p.')
      );
      expect(matchBtns.length).toBe(2);
      await act(async () => {
        matchBtns[1]?.click();
      });
      expect(onChangePageIdx).toHaveBeenCalledWith(2);

      // Toggle search button closes when searchTerm is non-empty, then opens with empty searchTerm
      const toggleBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Toggle document search"]'
      )!;
      await act(async () => {
        toggleBtn.click();
      });
      expect(onChangeMobileSearchOpen).toHaveBeenLastCalledWith(false);

      await rerender(
        <SourceReaderToolbar
          currentDoc={doc}
          safeIdx={0}
          hasScan={false}
          effectiveMode="text"
          searchTerm=""
          mobileSearchOpen={false}
          matchingPageIndices={[0]}
          onChangePageIdx={onChangePageIdx}
          onChangeViewMode={vi.fn()}
          onChangeSearchTerm={onChangeSearchTerm}
          onChangeMobileSearchOpen={onChangeMobileSearchOpen}
        />
      );
      await act(async () => {
        toggleBtn.click();
      });
      expect(onChangeMobileSearchOpen).toHaveBeenLastCalledWith(true);

      // Search input onChange: matching term, non-matching term, and empty term
      const searchInput = container.querySelector<HTMLInputElement>(
        'input[aria-label="Search within archival transcript"]'
      )!;
      const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setNativeValue.call(searchInput, 'beta');
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onChangeSearchTerm).toHaveBeenCalledWith('beta');
      expect(onChangePageIdx).toHaveBeenCalledWith(1);

      await act(async () => {
        setNativeValue.call(searchInput, 'zzzz-no-match');
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onChangeSearchTerm).toHaveBeenCalledWith('zzzz-no-match');

      // Single matching page singular wording
      await rerender(
        <SourceReaderToolbar
          currentDoc={doc}
          safeIdx={0}
          hasScan={false}
          effectiveMode="text"
          searchTerm="alpha"
          mobileSearchOpen={true}
          matchingPageIndices={[0]}
          onChangePageIdx={onChangePageIdx}
          onChangeViewMode={vi.fn()}
          onChangeSearchTerm={onChangeSearchTerm}
          onChangeMobileSearchOpen={onChangeMobileSearchOpen}
        />
      );
      expect(container.textContent).toContain('1 matching page:');
    } finally {
      rafSpy.mockRestore();
    }
  });
});

describe('Surface 2: EvidencePage tabpanel linkage and EvidenceMediaTab filter pills', () => {
  it('links every role=tab in EvidenceTabBar to the EvidencePage role=tabpanel via aria-controls', async () => {
    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Synthetic Evidence Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ARIA_TEST',
      },
    });
    const { bundle }: { bundle: ArchiveBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });

    const { container } = await mount(
      <MemoryRouter initialEntries={['/evidence']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const panel = container.querySelector<HTMLDivElement>('[role="tabpanel"]');
    expect(panel).toBeTruthy();
    const panelId = panel?.getAttribute('id');
    expect(panelId).toBeTruthy();

    const tabs = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'));
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    for (const tab of tabs) {
      expect(tab.getAttribute('aria-controls')).toBe(panelId);
    }
  });

  it('exposes aria-pressed on EvidenceMediaTab category filter pills', async () => {
    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Synthetic Evidence Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ARIA_TEST',
      },
    });
    const { bundle }: { bundle: ArchiveBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });
    const onMediaKindFilterChange = vi.fn();
    const media: MediaItem[] = [
      {
        id: 'm1',
        file: 'portrait.jpg',
        kind: 'portrait',
        caption: 'Synthetic portrait',
        source_id: null,
        person_id: null,
      },
      {
        id: 'm2',
        file: 'scan.jpg',
        kind: 'document_scan',
        caption: 'Synthetic scan',
        source_id: null,
        person_id: null,
      },
    ];

    const { container } = await mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaTab
            allMedia={media}
            filteredMedia={media}
            mediaLimit={36}
            mediaKindFilter="portrait"
            mediaQuery=""
            mediaCountsByKind={{ portrait: 1, document_scan: 1 }}
            mediaChecklist={[]}
            missingChecklistItems={[]}
            onMediaQueryChange={vi.fn()}
            onMediaKindFilterChange={onMediaKindFilterChange}
            onClearMediaFilters={vi.fn()}
            onLoadMoreMedia={vi.fn()}
            onOpenMediaItem={vi.fn()}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const group = container.querySelector<HTMLDivElement>(
      '[role="group"][aria-label="Filter photos and documents by category"]'
    );
    expect(group).toBeTruthy();
    const buttons = Array.from(group!.querySelectorAll<HTMLButtonElement>('button[type="button"]'));
    expect(buttons.length).toBe(3);
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[2]?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      buttons[2]?.click();
    });
    expect(onMediaKindFilterChange).toHaveBeenCalledWith('document_scan');
  });

  it('toggles EvidenceMediaTab view modes, handles empty state, and renders EvidenceMediaLightbox image and audio items', async () => {
    const siteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Synthetic Evidence Archive',
        familyName: 'Alder Family',
        gedcomSourceName: 'ARIA_TEST',
      },
    });
    const { bundle }: { bundle: ArchiveBundle } = compileArchive({
      siteConfig,
      mode: 'private',
      people: [],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });
    const onMediaQueryChange = vi.fn();
    const imgItem: MediaItem = {
      id: 'm_img',
      file: 'portrait.jpg',
      kind: 'portrait',
      caption: 'Synthetic portrait',
      source_id: null,
      person_id: 'p1',
      person_slug: 'sidney-jones',
      person_name: '',
      date_edtf: '1905',
      provenance: 'Alder Collection',
    };
    const audioItem: MediaItem = {
      id: 'm_aud',
      file: 'recording.mp3',
      thumb_file: 'recording-thumb.jpg',
      kind: 'audio_oral_history',
      caption: 'Synthetic oral history',
      source_id: null,
      person_id: null,
    };

    const { container, rerender } = await mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaTab
            allMedia={[imgItem, audioItem]}
            filteredMedia={[imgItem, audioItem]}
            mediaLimit={36}
            mediaKindFilter="all"
            mediaQuery=""
            mediaCountsByKind={{ portrait: 1, audio: 1 }}
            mediaChecklist={[]}
            missingChecklistItems={[]}
            onMediaQueryChange={onMediaQueryChange}
            onMediaKindFilterChange={vi.fn()}
            onClearMediaFilters={vi.fn()}
            onLoadMoreMedia={vi.fn()}
            onOpenMediaItem={vi.fn()}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const viewBtns = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[aria-label="Gallery view mode"] button')
    );
    expect(viewBtns.length).toBe(2);
    await act(async () => {
      viewBtns[1]?.click();
    });
    expect(viewBtns[1]?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      viewBtns[0]?.click();
    });
    expect(viewBtns[0]?.getAttribute('aria-pressed')).toBe('true');

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setNativeValue.call(searchInput, 'portrait');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onMediaQueryChange).toHaveBeenCalledWith('portrait');

    // Empty filtered state
    await rerender(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaTab
            allMedia={[]}
            filteredMedia={[]}
            mediaLimit={36}
            mediaKindFilter="all"
            mediaQuery=""
            mediaCountsByKind={{}}
            mediaChecklist={[]}
            missingChecklistItems={[]}
            onMediaQueryChange={onMediaQueryChange}
            onMediaKindFilterChange={vi.fn()}
            onClearMediaFilters={vi.fn()}
            onLoadMoreMedia={vi.fn()}
            onOpenMediaItem={vi.fn()}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(container.querySelector('[aria-label="Gallery view mode"]')).toBeNull();

    // EvidenceMediaLightbox: closed -> image -> audio (standalone not in navMedia) -> close
    const onSetLightboxItem = vi.fn();
    await rerender(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaLightbox
            lightboxItem={null}
            navMedia={[imgItem, audioItem]}
            onSetLightboxItem={onSetLightboxItem}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    await rerender(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaLightbox
            lightboxItem={imgItem}
            navMedia={[imgItem, audioItem]}
            onSetLightboxItem={onSetLightboxItem}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(document.body.textContent).toContain('Open Person →');
    const nextLightBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Next image"]');
    if (nextLightBtn) {
      await act(async () => {
        nextLightBtn.click();
      });
      expect(onSetLightboxItem).toHaveBeenCalledWith(audioItem);
    }

    await rerender(
      <MemoryRouter>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidenceMediaLightbox
            lightboxItem={audioItem}
            navMedia={[]}
            onSetLightboxItem={onSetLightboxItem}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const closeBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Close lightbox"]');
    if (closeBtn) {
      await act(async () => {
        closeBtn.click();
      });
      expect(onSetLightboxItem).toHaveBeenCalledWith(null);
    }
  });
});

describe('Surface 3: BookPublishing LivePrepressPreviewCard and BookDownloadPage BookFormatSelector', () => {
  it('supports roving tabindex, keyboard navigation, and tabpanel linkage in LivePrepressPreviewCard', async () => {
    const status: UiBookStatusResponse = {
      plugin_id: 'kinloom-book-publishing',
      active_publisher: 'lulu',
      publisher_provider: 'lulu',
      environment: 'sandbox',
      lulu_credentials_configured: false,
      pdf_renderer: 'deterministic-pdf',
      branches: [],
      jobs: [],
      defaults: {
        trim_preset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paper_stock: '80lb-coated-white-color',
        shipping_level: 'mail',
        contact_email: 'steward@example.org',
      },
      readiness: {
        included_people: 24,
        excluded_living_people: 2,
        included_media: 12,
        excluded_living_media: 0,
        estimated_pages: 96,
        spine_width_in: 0.5,
        allow_spine_text: true,
        provider_sku: '1100X0850.FC.PRE.CW.080CW444.GXX',
        review_flags_detected: 0,
      },
    };
    const specForm = {
      title: 'Alder Family History',
      subtitle: '',
      dedication: '',
      trimPreset: 'us-letter-landscape' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      branchId: '',
      edition: 'public' as const,
      confirmPrivateLiving: false,
      acknowledgeReviewFlags: false,
    };
    const livePrepress = computeLivePrepressMetrics({
      trimPreset: specForm.trimPreset,
      binding: specForm.binding,
      paperStock: specForm.paperStock,
      edition: specForm.edition,
      includeLiving: false,
      branchId: specForm.branchId,
      status,
    });

    const { container } = await mount(
      <BookPublishingSpecFieldset
        idPrefix="bp-test"
        status={status}
        specForm={specForm}
        livePrepress={livePrepress}
        compiled={null}
        compiling={false}
        isCachedRenderUpToDate={false}
        archiveContentChanged={false}
        onUpdateSpec={vi.fn()}
        onCompile={vi.fn()}
      />
    );

    const spreadTab = container.querySelector<HTMLButtonElement>('[data-testid="bp-preview-tab-spread"]')!;
    const coverTab = container.querySelector<HTMLButtonElement>('[data-testid="bp-preview-tab-cover"]')!;
    const panel = container.querySelector<HTMLDivElement>('[role="tabpanel"]')!;

    expect(panel).toBeTruthy();
    expect(panel.id).toBeTruthy();
    expect(spreadTab.tabIndex).toBe(0);
    expect(coverTab.tabIndex).toBe(-1);
    expect(spreadTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(coverTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(spreadTab.id);

    spreadTab.focus();
    await act(async () => {
      pressKey(spreadTab, 'ArrowRight');
    });
    expect(document.activeElement).toBe(coverTab);
    expect(coverTab.getAttribute('aria-selected')).toBe('true');
    expect(coverTab.tabIndex).toBe(0);
    expect(spreadTab.tabIndex).toBe(-1);
    expect(panel.getAttribute('aria-labelledby')).toBe(coverTab.id);

    await act(async () => {
      pressKey(coverTab, 'Home');
    });
    expect(document.activeElement).toBe(spreadTab);
    expect(spreadTab.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      pressKey(spreadTab, 'End');
    });
    expect(document.activeElement).toBe(coverTab);
    expect(coverTab.getAttribute('aria-selected')).toBe('true');
  });

  it('supports roving tabindex and arrow/Home/End keys in BookFormatSelector while respecting compiling', async () => {
    let resolveCompile: ((res: UiBookCompileResponse) => void) | null = null;
    const memberStatus: UiBookMemberStatusResponse = {
      plugin_id: 'kinloom-book-publishing',
      pdf_available: true,
      branches: [],
      readiness: {
        included_people: 24,
        excluded_living_people: 2,
        included_media: 12,
        excluded_living_media: 0,
        estimated_pages: 96,
      },
      content_changed: true,
      cached_render: null,
    };
    const client: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => {
        throw new Error('unused');
      }),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getMemberStatus: vi.fn(async () => memberStatus),
      compileMemberBook: vi.fn(
        () =>
          new Promise<UiBookCompileResponse>((resolve) => {
            resolveCompile = resolve;
          })
      ),
    };

    const { container } = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const group = container.querySelector<HTMLDivElement>('[data-testid="member-book-format-group"]')!;
    const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios.length).toBeGreaterThanOrEqual(2);
    expect(radios[0]?.tabIndex).toBe(0);
    expect(radios[1]?.tabIndex).toBe(-1);

    radios[0]?.focus();
    await act(async () => {
      pressKey(radios[0]!, 'ArrowDown');
    });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]?.getAttribute('aria-checked')).toBe('true');
    expect(radios[1]?.tabIndex).toBe(0);
    expect(radios[0]?.tabIndex).toBe(-1);

    await act(async () => {
      pressKey(radios[1]!, 'Home');
    });
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]?.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      pressKey(radios[0]!, 'End');
    });
    expect(document.activeElement).toBe(radios.at(-1));
    expect(radios.at(-1)?.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      pressKey(radios.at(-1)!, 'ArrowUp');
    });
    expect(radios.at(-2)?.getAttribute('aria-checked')).toBe('true');

    // Start compiling -> radios become disabled and keyboard navigation is blocked
    const compileBtn = container.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-btn"]')!;
    await act(async () => {
      compileBtn.click();
    });
    const checkedBefore = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true');
    expect(radios[0]?.disabled).toBe(true);

    await act(async () => {
      pressKey(group, 'ArrowRight');
    });
    const checkedAfter = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true');
    expect(checkedAfter).toBe(checkedBefore);

    // Clean up pending promise
    await act(async () => {
      resolveCompile?.({
        cached: false,
        content_hash: 'h1',
        compiled_at: '2026-12-06T00:00:00.000Z',
        renderer: 'deterministic-pdf',
        report: {
          title: 'Archive',
          subtitle: '',
          edition: 'public',
          colophonNotice: '',
          counts: {
            includedPeople: 24,
            excludedLivingPeople: 2,
            includedMedia: 12,
            excludedLivingMedia: 0,
            rawContentPages: 96,
            paddingPages: 0,
            finalPageCount: 96,
          },
          coverDimensions: {
            totalWidthIn: 22.5,
            totalHeightIn: 8.75,
            spineWidthIn: 0.5,
            allowSpineText: true,
            providerSku: 'SKU',
          },
          warnings: [],
        },
        artifacts: {
          interior_pdf_url: '/a',
          cover_pdf_url: '/b',
          interior_bytes: 1000,
          cover_bytes: 500,
          expires_at: '2026-12-06T02:00:00.000Z',
        },
      });
    });
  });

  it('covers BookDownloadPage cached-only formats, EPUB download artifacts, and multi-volume badges', async () => {
    const baseClient = (
      memberStatus: UiBookMemberStatusResponse,
      allowCompile = true
    ): BookPublishingClient => ({
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => {
        throw new Error('unused');
      }),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getMemberStatus: vi.fn(async () => memberStatus),
      ...(allowCompile
        ? {
            compileMemberBook: vi.fn(async () => {
              throw new Error('unused');
            }),
          }
        : {}),
    });

    const sampleReport = {
      title: 'Alder Archive',
      subtitle: '',
      edition: 'public' as const,
      colophonNotice: '',
      counts: {
        includedPeople: 10,
        excludedLivingPeople: 0,
        includedMedia: 4,
        excludedLivingMedia: 0,
        rawContentPages: 40,
        paddingPages: 0,
        finalPageCount: 40,
      },
      coverDimensions: {
        totalWidthIn: 22.5,
        totalHeightIn: 8.75,
        spineWidthIn: 0.5,
        allowSpineText: true,
        providerSku: 'SKU',
      },
      warnings: [],
    };

    const sampleSpec = {
      title: 'Alder Archive',
      subtitle: '',
      dedication: '',
      trimPreset: 'quarto-8.5x11' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    };

    // 1. Read-only cached EPUB inferred from epub_url (no format field) with >1MB file size
    const epubCachedStatus: UiBookMemberStatusResponse = {
      plugin_id: 'kinloom-book-publishing',
      pdf_available: false,
      epub_available: true,
      branches: [],
      readiness: {
        included_people: 10,
        excluded_living_people: 0,
        included_media: 4,
        excluded_living_media: 0,
        estimated_pages: 40,
      },
      content_changed: false,
      cached_render: {
        content_hash: 'h_epub',
        compiled_at: '2026-12-06T00:00:00.000Z',
        renderer: 'epub',
        up_to_date: true,
        report: sampleReport,
        spec: sampleSpec,
        artifacts: {
          interior_pdf_url: '',
          cover_pdf_url: '',
          epub_url: '/downloads/alder.epub',
          epub_bytes: 2 * 1024 * 1024,
          interior_bytes: 0,
          cover_bytes: 0,
          expires_at: '2026-12-06T02:00:00.000Z',
        },
      },
    };

    const { container, rerender } = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={baseClient(epubCachedStatus, false)}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      await Promise.resolve();
    });
    const epubRadio = container.querySelector<HTMLButtonElement>('[data-testid="member-book-format-epub"]');
    if (epubRadio) {
      await act(async () => {
        epubRadio.click();
      });
    }
    expect(container.querySelector('[data-testid="member-book-download-epub"]')?.textContent).toContain(
      '2.0 MB'
    );

    // 2. Multi-volume plan with cached_renders_by_format & portrait/landscape PDFs
    const multiVolStatus: UiBookMemberStatusResponse = {
      plugin_id: 'kinloom-book-publishing',
      pdf_available: true,
      epub_available: true,
      branches: [{ id: 'alder', label: 'Alder Branch' }],
      readiness: {
        included_people: 30,
        excluded_living_people: 1,
        included_media: 12,
        excluded_living_media: 0,
        estimated_pages: 320,
      },
      content_changed: false,
      cached_render: null,
      volume_plans_by_format: {
        'portrait-pdf': {
          '': {
            is_multi_volume: true,
            total_volumes: 2,
            total_people_count: 30,
            total_estimated_pages: 320,
            max_volume_pages: 200,
            volumes: [
              {
                volume_number: 1,
                total_volumes: 2,
                roman_numeral: 'I',
                volume_key: 'vol-1',
                title: 'Volume I',
                subtitle: 'Origins',
                people_count: 15,
                cited_sources_count: 8,
                media_count: 6,
                estimated_pages: 160,
                segments: [],
              },
              {
                volume_number: 2,
                total_volumes: 2,
                roman_numeral: 'II',
                volume_key: 'vol-2',
                title: 'Volume II',
                subtitle: 'Migration',
                people_count: 15,
                cited_sources_count: 8,
                media_count: 6,
                estimated_pages: 160,
                segments: [],
              },
            ],
          },
        },
      },
      cached_renders_by_format: {
        'portrait-pdf': {
          format: 'portrait-pdf',
          content_hash: 'h_port',
          compiled_at: '2026-12-06T00:00:00.000Z',
          renderer: 'deterministic-pdf',
          up_to_date: true,
          report: sampleReport,
          spec: sampleSpec,
          artifacts: {
            interior_pdf_url: '/downloads/portrait.pdf',
            cover_pdf_url: '/downloads/portrait-cover.pdf',
            interior_bytes: 0,
            cover_bytes: 1500,
            expires_at: '2026-12-06T02:00:00.000Z',
          },
        },
      },
    };

    await rerender(
      <MemoryRouter>
        <BookPublishingProvider client={baseClient(multiVolStatus)}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(container.textContent).toContain('2 volumes');
  });
});

describe('Surface 4: MapStopPopoverCard and MapStopDrawerAndDock StatusAnnouncer', () => {
  const stopOne: MigrationStop = {
    id: 'stop_1',
    eventId: 'evt_1',
    year: 1880,
    displayDate: '1880',
    title: 'Settled in Oakridge',
    lineageStage: 'origin',
    place: {
      id: 'pl_1',
      slug: 'oakridge-ohio',
      name: 'Oakridge',
      full_name: 'Oakridge, Ohio',
      place_type: 'town',
      parent_id: null,
      lat: 40.0,
      lng: -83.0,
    },
    personSlugs: ['sidney-jones'],
    personNames: ['Sidney Jones'],
  };

  const stopTwo: MigrationStop = {
    id: 'stop_2',
    eventId: 'evt_2',
    year: 1895,
    displayDate: '1895',
    title: 'Moved to Riverbend',
    lineageStage: 'migration',
    place: {
      id: 'pl_2',
      slug: 'riverbend-illinois',
      name: 'Riverbend',
      full_name: 'Riverbend, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 41.5,
      lng: -88.0,
    },
    personSlugs: ['sidney-jones'],
    personNames: ['Sidney Jones'],
  };

  const baseProps = {
    dockRef: createRef<HTMLDivElement>(),
    cardRef: createRef<HTMLDivElement>(),
    cardSide: 'right' as const,
    drawerExpanded: false,
    stops: [stopOne, stopTwo],
    stopIds: [stopOne.id, stopTwo.id],
    stepIndex: 0,
    journey: { stepIndex: 0, playing: false, selectedStopId: null as string | null },
    selectedPersonId: 'all',
    selectedEraId: 'all',
    yearSpanLabel: '1880–1895',
    metricLabel: '2 stops',
    stageColorMap: new Map([
      ['origin', '#1f3a60'],
      ['migration', '#7a3e2e'],
    ]),
    stageLabelMap: new Map([
      ['origin', 'Origin'],
      ['migration', 'Westward Migration'],
    ]),
    onToggleDrawer: vi.fn(),
    onCloseStop: vi.fn(),
    onClearFilters: vi.fn(),
    onApplyJourney: vi.fn(),
    onResetAllStops: vi.fn(),
  };

  it('mounts StatusAnnouncer unconditionally, omits aria-live on popover card, announces manual selection, and suppresses playback ticks', async () => {
    const { container, rerender } = await mount(
      <MemoryRouter>
        <MapStopDrawerAndDock {...baseProps} selectedStop={null} playing={false} />
      </MemoryRouter>
    );

    // Mounted even when no stop is selected
    const statusRegion = container.querySelector<HTMLDivElement>('[role="status"]');
    expect(statusRegion).toBeTruthy();
    expect(statusRegion?.getAttribute('aria-live')).toBe('polite');
    expect(statusRegion?.getAttribute('aria-atomic')).toBe('true');
    expect(statusRegion?.className).toContain('visually-hidden');
    expect(statusRegion?.textContent).toBe('');

    // Manual stop selection announces concise summary, popover card has no aria-live
    await rerender(
      <MemoryRouter>
        <MapStopDrawerAndDock {...baseProps} selectedStop={stopOne} playing={false} />
      </MemoryRouter>
    );
    const popover = container.querySelector<HTMLElement>('section[aria-label="Selected stop details"]');
    expect(popover).toBeTruthy();
    expect(popover?.getAttribute('aria-live')).toBeNull();
    expect(statusRegion?.textContent).toBe('1880, Oakridge, Ohio, Origin');

    // Playback active suppresses per-tick announcements across stop changes
    await rerender(
      <MemoryRouter>
        <MapStopDrawerAndDock {...baseProps} selectedStop={stopOne} playing={true} />
      </MemoryRouter>
    );
    expect(statusRegion?.textContent).toBe('');

    await rerender(
      <MemoryRouter>
        <MapStopDrawerAndDock {...baseProps} selectedStop={stopTwo} playing={true} />
      </MemoryRouter>
    );
    expect(statusRegion?.textContent).toBe('');

    // Pausing announces the current stop once
    await rerender(
      <MemoryRouter>
        <MapStopDrawerAndDock {...baseProps} selectedStop={stopTwo} playing={false} />
      </MemoryRouter>
    );
    expect(statusRegion?.textContent).toBe('1895, Riverbend, Illinois, Westward Migration');
  });

  it('covers handleTablistKeyDown across empty lists, ArrowLeft/ArrowRight/Home/End, and unhandled keys', async () => {
    const onSelect = vi.fn();

    const { container, rerender } = await mount(<LegacyTablist items={[]} active="a" onSelect={onSelect} />);
    const tablist = container.querySelector<HTMLElement>('[role="tablist"]')!;
    pressKey(tablist, 'ArrowRight');
    expect(onSelect).not.toHaveBeenCalled();

    await rerender(<LegacyTablist items={['a', 'b', 'c']} active="a" onSelect={onSelect} />);
    pressKey(tablist, 'Escape');
    expect(onSelect).not.toHaveBeenCalled();

    pressKey(tablist, 'ArrowLeft');
    expect(onSelect).toHaveBeenLastCalledWith('c');

    pressKey(tablist, 'ArrowRight');
    expect(onSelect).toHaveBeenLastCalledWith('b');

    pressKey(tablist, 'End');
    expect(onSelect).toHaveBeenLastCalledWith('c');

    pressKey(tablist, 'Home');
    expect(onSelect).toHaveBeenLastCalledWith('a');
  });
});

function LegacyTablist({
  items,
  active,
  onSelect,
}: {
  items: readonly string[];
  active: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      role="tablist"
      onKeyDown={(e) => {
        handleTablistKeyDown(e, items, active, onSelect);
      }}
    >
      {items.map((item) => (
        <button key={item} type="button" role="tab" aria-selected={item === active}>
          {item}
        </button>
      ))}
    </div>
  );
}
