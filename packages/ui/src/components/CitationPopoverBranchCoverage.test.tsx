import type { MediaItem, SourceRecord } from '@kinloom/core';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CitationPopover,
  computeCitationPopoverPosition,
  measureDesktopMarginaliaLane,
  measureStickyHeaderBottom,
} from './CitationPopover.js';

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function makeSource(overrides: Partial<SourceRecord> = {}): SourceRecord {
  return {
    id: 'src-1',
    title: '1880 US Federal Census',
    citation: '1880 US Federal Census, Roll 12, Sheet 4A',
    type: 'census',
    repository: 'National Archives',
    url: 'https://archives.example/census-1880',
    ...overrides,
  } as unknown as SourceRecord;
}

function makeMedia(): MediaItem {
  return {
    id: 'm1',
    caption: 'Census Schedule Page 4',
    file: '/media/census.jpg',
  } as unknown as MediaItem;
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  host?.remove();
  host = null;
  document.body.innerHTML = '';
  document.documentElement.style.removeProperty('--topbar-height');
  delete document.documentElement.dataset['topbarHidden'];
});

describe('CitationPopover geometry and behavioral branch coverage', () => {
  it('measures sticky header height from DOM header or CSS variable fallback', () => {
    expect(measureStickyHeaderBottom()).toBe(0);

    document.documentElement.style.setProperty('--topbar-height', '64px');
    expect(measureStickyHeaderBottom()).toBe(64);

    const header = document.createElement('header');
    header.className = 'topbar';
    header.getBoundingClientRect = () => ({
      top: 0,
      bottom: 72,
      left: 0,
      right: 1200,
      width: 1200,
      height: 72,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    document.body.appendChild(header);
    expect(measureStickyHeaderBottom()).toBe(72);

    // When ExplorerTopBar manages data-topbar-hidden, avoid querying <header> elements altogether
    const querySpy = vi.spyOn(document, 'querySelectorAll');
    document.documentElement.dataset['topbarHidden'] = 'true';
    expect(measureStickyHeaderBottom()).toBe(0);
    expect(querySpy).not.toHaveBeenCalled();

    document.documentElement.dataset['topbarHidden'] = 'false';
    document.documentElement.style.setProperty('--topbar-height', '60px');
    expect(measureStickyHeaderBottom()).toBe(60);
    expect(querySpy).not.toHaveBeenCalled();
    querySpy.mockRestore();
  });

  it('measures desktop marginalia lane from rail or prose container', () => {
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true });
    const narrowAnchor = document.createElement('span');
    expect(measureDesktopMarginaliaLane(narrowAnchor)).toBeNull();

    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
    const row = document.createElement('div');
    row.className = 'folio-marginalia-row';
    const rail = document.createElement('aside');
    rail.className = 'folio-marginalia-rail';
    rail.getBoundingClientRect = () => ({
      top: 0,
      bottom: 500,
      left: 950,
      right: 1300,
      width: 350,
      height: 500,
      x: 950,
      y: 0,
      toJSON: () => ({}),
    });
    const anchorInRow = document.createElement('button');
    row.appendChild(anchorInRow);
    row.appendChild(rail);
    document.body.appendChild(row);
    expect(measureDesktopMarginaliaLane(anchorInRow)?.left).toBe(950);

    const prose = document.createElement('div');
    prose.className = 'archival-markdown';
    prose.getBoundingClientRect = () => ({
      top: 0,
      bottom: 500,
      left: 100,
      right: 800,
      width: 700,
      height: 500,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    const anchorInProse = document.createElement('button');
    prose.appendChild(anchorInProse);
    document.body.appendChild(prose);
    expect(measureDesktopMarginaliaLane(anchorInProse)?.left).toBe(816);
  });

  it('computes popover positions for marginalia lane, right lane, below, above, and clamped 360px viewports', () => {
    const marginalia = computeCitationPopoverPosition({
      anchorRect: { top: 200, bottom: 220, left: 400, right: 420, width: 20 },
      popoverSize: { width: 300, height: 180 },
      viewport: { width: 1400, height: 900 },
      marginaliaLane: { left: 960, right: 1300, width: 340 },
    });
    expect(marginalia.placement).toBe('marginalia');

    const rightLane = computeCitationPopoverPosition({
      anchorRect: { top: 200, bottom: 220, left: 400, right: 420, width: 20 },
      popoverSize: { width: 300, height: 180 },
      viewport: { width: 1400, height: 900 },
      preferRightLane: true,
    });
    expect(rightLane.placement).toBe('marginalia');

    const below = computeCitationPopoverPosition({
      anchorRect: { top: 100, bottom: 120, left: 200, right: 220, width: 20 },
      popoverSize: { width: 0, height: 0 },
      viewport: { width: 700, height: 800 },
    });
    expect(below.placement).toBe('below');

    const above = computeCitationPopoverPosition({
      anchorRect: { top: 680, bottom: 700, left: 200, right: 220, width: 20 },
      popoverSize: { width: 300, height: 220 },
      viewport: { width: 700, height: 740 },
    });
    expect(above.placement).toBe('above');

    const clampedBelow360 = computeCitationPopoverPosition({
      anchorRect: { top: 70, bottom: 90, left: 4, right: 24, width: 20 },
      popoverSize: { width: 340, height: 240 },
      viewport: { width: 360, height: 300 },
    });
    expect(clampedBelow360.placement).toBe('below');
    expect(clampedBelow360.left).toBeGreaterThanOrEqual(12);
    expect(clampedBelow360.left + clampedBelow360.maxWidth).toBeLessThanOrEqual(348);

    const clampedAbove360 = computeCitationPopoverPosition({
      anchorRect: { top: 210, bottom: 230, left: 336, right: 356, width: 20 },
      popoverSize: { width: 340, height: 240 },
      viewport: { width: 360, height: 300 },
    });
    expect(clampedAbove360.placement).toBe('above');
    expect(clampedAbove360.left).toBeGreaterThanOrEqual(12);
    expect(clampedAbove360.top).toBeGreaterThanOrEqual(12);

    const centeredMobile390 = computeCitationPopoverPosition({
      anchorRect: { top: 120, bottom: 140, left: 18, right: 34, width: 16 },
      popoverSize: { width: 340, height: 180 },
      viewport: { width: 390, height: 844 },
    });
    expect(centeredMobile390.left).toBe(25);
  });

  it('renders media preview button, static media figure, error fallback, zero-dimension window fallback, and inspect action', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    const popoverRef = createRef<HTMLDivElement | null>();
    const onClose = vi.fn();
    const onOpenMedia = vi.fn();
    const onInspectSource = vi.fn();

    act(() => {
      root?.render(
        <CitationPopover
          id="pop-1"
          footnoteNumber={1}
          source={makeSource({ url: 'http:///' })}
          media={makeMedia()}
          mediaUrl="/media/census.jpg"
          anchorEl={anchor}
          popoverRef={popoverRef}
          onMouseEnter={vi.fn()}
          onMouseLeave={vi.fn()}
          onBlur={vi.fn()}
          onClose={onClose}
          onOpenMedia={onOpenMedia}
          onInspectSource={onInspectSource}
        />
      );
    });
    expect(document.body.textContent).toContain('External archive');

    const openMediaBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label*="Open full archival scan"]'
    );
    act(() => {
      openMediaBtn?.click();
    });
    expect(onClose).toHaveBeenCalled();
    expect(onOpenMedia).toHaveBeenCalled();

    const inspectBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Inspect full source')
    );
    act(() => {
      inspectBtn?.click();
    });
    expect(onInspectSource).toHaveBeenCalledWith('src-1');

    const img = document.querySelector<HTMLImageElement>('img[alt="Census Schedule Page 4"]');
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(document.querySelector('img[alt="Census Schedule Page 4"]')).toBeNull();

    Object.defineProperty(window, 'innerWidth', { value: 0, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 0, configurable: true });
    const detachedRef = createRef<HTMLDivElement | null>();
    act(() => {
      root?.render(
        <CitationPopover
          id="pop-1"
          footnoteNumber={2}
          source={makeSource({ url: 'javascript:alert(1)' })}
          media={makeMedia()}
          mediaUrl="/media/census-2.jpg"
          anchorEl={anchor}
          popoverRef={detachedRef}
          onMouseEnter={vi.fn()}
          onMouseLeave={vi.fn()}
          onBlur={vi.fn()}
          onClose={onClose}
        />
      );
    });
    const figureImg = document.querySelector<HTMLImageElement>('figure img[alt="Census Schedule Page 4"]');
    expect(figureImg).not.toBeNull();
    act(() => {
      figureImg?.dispatchEvent(new Event('load'));
      figureImg?.dispatchEvent(new Event('error'));
    });
    expect(document.querySelector('a')).toBeNull();
  });
});
