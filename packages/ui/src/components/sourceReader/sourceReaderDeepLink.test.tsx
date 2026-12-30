import { type ArchiveBundle, parseKinloomConfigYaml, type ReadingsBundle } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KinloomApp } from '../../KinloomApp.js';
import {
  applySourceReaderParams,
  applySourceReaderPathSearch,
  areSourceReaderRequestsEqual,
  buildSourceReaderCanonicalPath,
} from '../../lib/sourceReaderUrl.js';
import { renderHighlightedText } from './SourceReaderStage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TEST_SITE_CONFIG = parseKinloomConfigYaml(`site:
  title: Jones Family Archive
  familyName: Jones
  gedcomSourceName: JONES_ARCHIVE
`);

const TEST_BUNDLE: ArchiveBundle = {
  meta: {
    version: '1',
    build_mode: 'public',
    generated_at: '2026-01-01T00:00:00Z',
    counts: {
      people: 1,
      living_redacted: 0,
      events: 1,
      residence_spans: 0,
      places: 0,
      sources: 1,
      media: 0,
      narratives: 0,
    },
  },
  people: [
    {
      id: 'p_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'core',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      portrait_url: null,
      birth_year: 1809,
      death_year: 1865,
      event_count: 1,
      primary_place_id: null,
    },
  ],
  events: [
    {
      id: 'evt_census_1850',
      title: '1850 Federal Census',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1850-08-29',
      display_date: 'Aug 29, 1850',
      year: 1850,
      time_min: 1850,
      time_max: 1850,
      place_id: null,
      summary: 'Enumerated in Springfield.',
      participants: [{ person_id: 'p_alex', role: 'subject' }],
      sources: [{ source_id: 'src_census_1850', citation_detail: 'Sheet 129A', confidence: 'high' }],
    },
  ],
  residence_spans: [],
  places: [],
  place_ancestors: {},
  kinship: [],
  sources: [
    {
      id: 'src_census_1850',
      source_type: 'census',
      citation: '1850 U.S. Federal Census — Springfield, NARA M432 Roll 127',
    },
  ],
  media: [],
  narratives: [],
};

const TEST_READINGS: ReadingsBundle = {
  version: 1,
  documents: {
    src_census_1850: {
      source_id: 'src_census_1850',
      title: '1850 U.S. Federal Census — Springfield',
      author: 'U.S. Bureau of the Census',
      provenance: 'NARA M432, Roll 127 (public domain).',
      pages: [
        {
          page: 1,
          label: 'Sheet 129A — Family 375',
          file: 'p1.txt',
          image_url: '/media/scan-129a.jpg',
          text: 'Dwelling 375: Alex Garcia, Age 41, Carpenter.',
        },
        {
          page: 2,
          label: 'Sheet 129B — Notes',
          file: 'p2.txt',
          text: 'Enumerator notes mentioning Springfield courthouse.',
        },
      ],
    },
  },
  event_page_map: {
    evt_census_1850: {
      src_census_1850: 1,
    },
  },
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  vi.restoreAllMocks();
});

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      window.setTimeout(resolve, 25);
    });
  });
}

async function waitForSelector<T extends Element>(
  rootEl: ParentNode,
  selector: string,
  timeoutMs = 2000
): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const found = rootEl.querySelector<T>(selector);
    if (found) {
      return found;
    }
    await flushUi();
  }
  return rootEl.querySelector<T>(selector);
}

describe('sourceReaderUrl pure helpers', () => {
  it('builds canonical shareable reader paths with encoded source IDs and query params', () => {
    expect(
      buildSourceReaderCanonicalPath({
        sourceId: 'src_census_1850',
        page: 2,
        highlightQuery: 'Springfield',
      })
    ).toBe('/evidence/src_census_1850?page=2&q=Springfield');
    expect(
      buildSourceReaderCanonicalPath({
        sourceId: 'src:census:1850',
        page: 1,
      })
    ).toBe('/evidence/src%3Acensus%3A1850?page=1');
  });

  it('preserves unrelated query params when applying or clearing reader params', () => {
    const added = applySourceReaderParams('?tab=citations&source=src_census_1850', {
      sourceId: 'src_census_1850',
      page: 1,
      highlightQuery: 'Springfield',
    });
    expect(added).toBe('?tab=citations&source=src_census_1850&read=src_census_1850&page=1&q=Springfield');

    const strippedOptional = applySourceReaderParams(added, {
      sourceId: 'src_census_1850',
    });
    expect(strippedOptional).toBe('?tab=citations&source=src_census_1850&read=src_census_1850');

    const cleared = applySourceReaderParams(added, null);
    expect(cleared).toBe('?tab=citations&source=src_census_1850');
    expect(applySourceReaderParams('?read=src_census_1850&page=2', null)).toBe('');

    const pathWithParams = applySourceReaderPathSearch('?read=old&tab=citations&page=9&q=old', {
      sourceId: 'src_census_1850',
      page: 2,
      highlightQuery: 'Springfield',
    });
    expect(pathWithParams).toBe('?tab=citations&page=2&q=Springfield');
    expect(
      applySourceReaderPathSearch('?read=old&page=2&q=Springfield', {
        sourceId: 'src_census_1850',
      })
    ).toBe('');
    expect(applySourceReaderPathSearch('?read=old&page=2&q=Springfield', null)).toBe('');

    const baseReq = { sourceId: 'src_census_1850', page: 2, eventId: 'evt_1', highlightQuery: 'Springfield' };
    expect(areSourceReaderRequestsEqual(null, null)).toBe(true);
    expect(areSourceReaderRequestsEqual(baseReq, null)).toBe(false);
    expect(areSourceReaderRequestsEqual(null, baseReq)).toBe(false);
    expect(
      areSourceReaderRequestsEqual(baseReq, {
        ...baseReq,
        highlightQuery: '  Springfield  ',
      })
    ).toBe(true);
    expect(areSourceReaderRequestsEqual(baseReq, { ...baseReq, eventId: 'evt_2' })).toBe(false);
    expect(areSourceReaderRequestsEqual(baseReq, { sourceId: 'src_census_1850', page: 2 })).toBe(false);
  });
});

describe('SourceReaderDrawer URL deep links and toolbar share actions', () => {
  it('restores document, page, and search highlight from /evidence?read=...&page=...&q=... and copies canonical link with live-region announcement', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={TEST_READINGS}
          initialEntries={['/evidence?read=src_census_1850&page=2&q=Springfield']}
        />
      );
    });
    const dialog = await waitForSelector<HTMLDialogElement>(container, 'dialog[open]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('1850 U.S. Federal Census — Springfield');
    expect(dialog?.textContent).toContain('Enumerator notes mentioning');

    const searchInput = dialog?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput?.value).toBe('Springfield');

    const copyBtn = dialog?.querySelector<HTMLButtonElement>('[data-testid="source-reader-copy-link-btn"]');
    expect(copyBtn).not.toBeNull();

    await act(async () => {
      copyBtn?.click();
    });
    await flushUi();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedUrl = writeText.mock.calls[0]?.[0] as string;
    expect(copiedUrl).toContain('/evidence/src_census_1850?page=2&q=Springfield');
    expect(copyBtn?.textContent).toContain('Link copied');

    const liveStatus = Array.from(dialog?.querySelectorAll('[role="status"]') ?? [])
      .map((el) => el.textContent ?? '')
      .join(' ');
    expect(liveStatus).toContain('Page link copied to clipboard');

    const shareBtn = dialog?.querySelector<HTMLButtonElement>('[data-testid="share-page-btn"]');
    expect(shareBtn).not.toBeNull();
  });

  it('does not auto-open SourceReaderDrawer for /evidence?tab=citations&source=<id>', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={TEST_READINGS}
          initialEntries={['/evidence?tab=citations&source=src_census_1850']}
        />
      );
    });
    await flushUi();

    expect(container.querySelector('dialog[open]')).toBeNull();
  });

  it('loads /evidence/<sourceId> directly on EvidencePage without NotFoundPage and transitions cleanly back to /evidence on close', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={TEST_READINGS}
          initialEntries={[
            '/evidence/src_census_1850?tab=citations&source=src_census_1850&page=2&q=Springfield',
          ]}
        />
      );
    });
    const dialog = await waitForSelector<HTMLDialogElement>(container, 'dialog[open]');
    expect(dialog).not.toBeNull();
    expect(container.textContent).not.toContain('Page not found');
    expect(document.title).toContain('Evidence');
    const primaryEvidenceLink = container.querySelector<HTMLAnchorElement>(
      'nav[aria-label="Primary"] a[href="/evidence"]'
    );
    expect(primaryEvidenceLink?.getAttribute('aria-current')).toBe('page');
    expect(dialog?.textContent).toContain('1850 U.S. Federal Census — Springfield');
    expect(dialog?.textContent).toContain('Enumerator notes mentioning');

    const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label*="Close"]');
    expect(closeBtn).not.toBeNull();

    await act(async () => {
      closeBtn?.click();
    });
    await flushUi();
    await flushUi();

    expect(container.querySelector('dialog[open]')).toBeNull();
    expect(container.textContent).not.toContain('Page not found');
  });

  it('supports encoded source IDs on /evidence/:sourceId and overlay ?read= on /person/:slug', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const baseDoc = TEST_READINGS.documents['src_census_1850'];
    if (!baseDoc) {
      throw new Error('Missing base reading document fixture');
    }
    const encodedReadings: ReadingsBundle = {
      version: 1,
      documents: {
        'src:census:1850': {
          ...baseDoc,
          source_id: 'src:census:1850',
        },
      },
      event_page_map: {},
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={encodedReadings}
          initialEntries={['/evidence/src%3Acensus%3A1850?page=2']}
        />
      );
    });
    const dialog = await waitForSelector<HTMLDialogElement>(container, 'dialog[open]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Enumerator notes mentioning');

    const copyBtn = dialog?.querySelector<HTMLButtonElement>('[data-testid="source-reader-copy-link-btn"]');
    await act(async () => {
      copyBtn?.click();
    });
    await flushUi();
    expect(writeText.mock.calls[0]?.[0]).toContain('/evidence/src%3Acensus%3A1850?page=2');

    // Unmount and verify overlay ?read= on /person/:slug still works and copies canonical /evidence/<id>
    act(() => {
      root?.unmount();
    });
    root = createRoot(container);
    writeText.mockClear();

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={TEST_READINGS}
          initialEntries={['/person/alex-garcia?read=src_census_1850&page=2']}
        />
      );
    });
    const overlayDialog = await waitForSelector<HTMLDialogElement>(container, 'dialog[open]');
    expect(overlayDialog).not.toBeNull();
    const personHeading = await waitForSelector<HTMLHeadingElement>(container, 'main h1');
    expect(personHeading?.textContent).toContain('Alex Garcia');

    const overlayCopyBtn = overlayDialog?.querySelector<HTMLButtonElement>(
      '[data-testid="source-reader-copy-link-btn"]'
    );
    await act(async () => {
      overlayCopyBtn?.click();
    });
    await flushUi();
    expect(writeText.mock.calls[0]?.[0]).toContain('/evidence/src_census_1850?page=2');

    // Closing overlay drawer on /person/:slug keeps the user on PersonPage without reopening
    const overlayCloseBtn = overlayDialog?.querySelector<HTMLButtonElement>('button[aria-label*="Close"]');
    await act(async () => {
      overlayCloseBtn?.click();
    });
    await flushUi();
    expect(container.querySelector('dialog[open]')).toBeNull();
    expect(container.querySelector('main h1')?.textContent).toContain('Alex Garcia');
  });

  it('highlights case-insensitively with regex metacharacters in renderHighlightedText and preserves typed queries in SourceReaderDrawer', async () => {
    const noMatch = renderHighlightedText('Plain archival note', 'missing', 'transcript-mark');
    expect(noMatch).toBe('Plain archival note');

    const containerEl = document.createElement('div');
    document.body.appendChild(containerEl);
    const r = createRoot(containerEl);
    try {
      act(() => {
        r.render(
          <pre>
            {renderHighlightedText('Filed at St. Louis (1850) and ST. LOUIS.', 'st. louis', 'hl-mark')}
          </pre>
        );
      });
      const marks = [...containerEl.querySelectorAll('mark.hl-mark')].map((m) => m.textContent);
      expect(marks).toEqual(['St. Louis', 'ST. LOUIS']);
    } finally {
      act(() => r.unmount());
      containerEl.remove();
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <KinloomApp
          siteConfig={TEST_SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={TEST_READINGS}
          initialEntries={['/evidence/src_census_1850?page=2']}
        />
      );
    });
    const dialog = await waitForSelector<HTMLDialogElement>(container, 'dialog[open]');
    const searchInput = dialog?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    for (const partial of ['S', 'Sp', 'Spr', 'Spri', 'Springfield']) {
      await act(async () => {
        nativeSetter?.call(searchInput, partial);
        searchInput?.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    expect(searchInput?.value).toBe('Springfield');
    const highlighted = [...(dialog?.querySelectorAll('mark') ?? [])].map((m) => m.textContent);
    expect(highlighted).toContain('Springfield');
  });
});
