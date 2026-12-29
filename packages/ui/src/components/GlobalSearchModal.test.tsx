/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { GlobalSearchModal } from './GlobalSearchModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Search Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_SEARCH_TEST',
  },
});

const { bundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1821-12-25',
      death_edtf: '1912-04-12',
      portrait_url: null,
    },
    {
      id: 'p_stephen',
      slug: 'stephen-alder',
      full_name: 'Stephen... Alder',
      given_name: 'Stephen',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1774-08-18',
      death_edtf: '1862-03-21',
      portrait_url: null,
    },
    {
      id: 'p_david',
      slug: 'david-alder',
      full_name: 'David Alder',
      given_name: 'David',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1808-08-15',
      death_edtf: '1888-03-19',
      portrait_url: null,
    },
    {
      id: 'p_ab_smith',
      slug: 'a-b-smith',
      full_name: 'A B Smith',
      given_name: 'A B',
      surname: 'Smith',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'extended',
      birth_edtf: '1850',
      death_edtf: '1920',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GlobalSearchModal command-bar input, keyboard scroll, & zero-results recovery', () => {
  it('enforces spellCheck=false, autoComplete=off, translate=no keycaps, non-breaking Cmd+K chord, and instant clear button', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider siteConfig={siteConfig} initialBundle={bundle} initialReadings={null}>
            <ArchiveUiProvider>
              <GlobalSearchModal />
            </ArchiveUiProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });

    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
    expect(input).not.toBeNull();
    expect(input?.getAttribute('spellcheck')).toBe('false');
    expect(input?.getAttribute('autocomplete')).toBe('off');
    expect(input?.getAttribute('autocorrect')).toBe('off');
    expect(input?.getAttribute('autocapitalize')).toBe('none');

    const kbds = [...container.querySelectorAll('kbd')];
    expect(kbds[0]?.textContent).toBe('Esc');
    expect(kbds.every((kbd) => kbd.getAttribute('translate') === 'no')).toBe(true);
    expect(kbds.some((kbd) => kbd.textContent === '⌘\u00A0K')).toBe(true);

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, 'Alder');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const clearBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
    expect(clearBtn).not.toBeNull();
    act(() => {
      clearBtn?.click();
    });
    expect(input?.value).toBe('');
    expect(document.activeElement).toBe(input);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('scrolls active listbox option into view on ArrowDown/ArrowUp, normalizes ASCII ellipsis, and offers zero-results recovery chips without dead shortcuts', () => {
    const scrollIntoViewSpy = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewSpy,
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider siteConfig={siteConfig} initialBundle={bundle} initialReadings={null}>
            <ArchiveUiProvider>
              <GlobalSearchModal />
            </ArchiveUiProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });

    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    act(() => {
      setter?.call(input, 'Alder');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.length).toBe(3);
    expect(container.textContent).toContain('Stephen… Alder');
    expect(container.textContent).not.toContain('Stephen... Alder');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(options[1]?.getAttribute('aria-selected')).toBe('true');
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });

    scrollIntoViewSpy.mockClear();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' });

    // Zero-results state trims echoed query, hides irrelevant navigate/jump hints, and recovers via suggested chip
    act(() => {
      setter?.call(input, '   zzzzmissing1899   ');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('“zzzzmissing1899”');
    expect(container.textContent).toContain('Check the spelling');
    expect(container.textContent).not.toContain('navigate ·');

    const suggestedChip = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Clara Alder'
    );
    expect(suggestedChip).toBeDefined();
    act(() => {
      suggestedChip?.click();
    });
    expect(input?.value).toBe('Clara Alder');
    expect(container.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(1);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('matches multi-space multi-initial queries ("A  B") and highlights <mark> on multi-initial matches', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider siteConfig={siteConfig} initialBundle={bundle} initialReadings={null}>
            <ArchiveUiProvider>
              <GlobalSearchModal />
            </ArchiveUiProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });

    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    act(() => {
      setter?.call(input, 'A  B');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.length).toBe(1);
    expect(options[0]?.textContent).toContain('A B Smith');
    const marks = [...(options[0]?.querySelectorAll('mark') ?? [])];
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks[0]?.textContent).toBe('A B');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps desktop global-search-backdrop horizontally centered rather than inheriting lightbox-backdrop column alignment', () => {
    const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), './GlobalSearchModal.module.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(/dialog:global\(\.global-search-backdrop\)\s*\{[^}]*flex-direction:\s*row;/);
    expect(css).toMatch(/dialog:global\(\.global-search-backdrop\)::before/);
  });

  it('highlights multi-term queries with regex metacharacters and resets active index when query changes', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveDataProvider siteConfig={siteConfig} initialBundle={bundle} initialReadings={null}>
            <ArchiveUiProvider>
              <GlobalSearchModal />
            </ArchiveUiProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });

    const input = container.querySelector<HTMLInputElement>('input[role="combobox"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    act(() => {
      setter?.call(input, 'Alder');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(container.querySelectorAll('[role="option"]')[1]?.getAttribute('aria-selected')).toBe('true');

    act(() => {
      setter?.call(input, 'Clara Alder');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.length).toBe(1);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    const marks = [...(options[0]?.querySelectorAll('mark') ?? [])].map((m) => m.textContent);
    expect(marks).toContain('Clara');
    expect(marks).toContain('Alder');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
