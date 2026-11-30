/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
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
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

describe('GlobalSearchModal command-bar input & keycap craft', () => {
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
      setter?.call(input, 'Lincoln');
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
});
