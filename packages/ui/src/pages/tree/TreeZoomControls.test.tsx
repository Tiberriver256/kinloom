/** @vitest-environment jsdom */
import { act, Profiler, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as accessibleNameMod from '../../lib/accessibleName.js';
import { TreeZoomControls } from './TreeZoomControls.js';
import type { ViewportSnapshot } from './useTreeViewportTransform.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeCleanup: (() => void) | null = null;

afterEach(() => {
  activeCleanup?.();
  activeCleanup = null;
});

interface ParentRerenderHarnessProps {
  readonly getViewportSnapshot: () => ViewportSnapshot;
  readonly subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFit: () => void;
  readonly onResetZoom: () => void;
}

function ParentRerenderHarness({
  getViewportSnapshot,
  subscribeTransform,
  onZoomIn,
  onZoomOut,
  onFit,
  onResetZoom,
}: ParentRerenderHarnessProps) {
  const [tick, setTick] = useState(0);
  return (
    <div data-tick={tick}>
      <button
        type="button"
        className="rerender-parent-btn"
        onClick={() => {
          setTick((n) => n + 1);
        }}
      >
        Rerender parent
      </button>
      <TreeZoomControls
        getViewportSnapshot={getViewportSnapshot}
        subscribeTransform={subscribeTransform}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onFit={onFit}
        onResetZoom={onResetZoom}
      />
    </div>
  );
}

describe('TreeZoomControls useSyncExternalStore zoom readout and memoization', () => {
  it('renders initial rounded zoom, skips sub-1% re-renders, and isolates zoom updates to the readout leaf', () => {
    let currentSnapshot: ViewportSnapshot = {
      pan: { x: 0, y: 0 },
      zoom: 0.874,
      viewportWidth: 1200,
      viewportHeight: 760,
    };
    const listeners = new Set<(snapshot: ViewportSnapshot) => void>();
    const getViewportSnapshot = vi.fn(() => currentSnapshot);
    const subscribeTransform = vi.fn((listener: (snapshot: ViewportSnapshot) => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    });
    const accessibleNameSpy = vi.spyOn(accessibleNameMod, 'buildAccessibleName');

    let subtreeCommitCount = 0;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    try {
      act(() => {
        root.render(
          <Profiler
            id="tree-zoom-controls"
            onRender={() => {
              subtreeCommitCount += 1;
            }}
          >
            <TreeZoomControls
              getViewportSnapshot={getViewportSnapshot}
              subscribeTransform={subscribeTransform}
              onZoomIn={vi.fn()}
              onZoomOut={vi.fn()}
              onFit={vi.fn()}
              onResetZoom={vi.fn()}
            />
          </Profiler>
        );
      });

      expect(subtreeCommitCount).toBe(1);
      expect(listeners.size).toBe(1);
      const countControlsRenders = (): number =>
        accessibleNameSpy.mock.calls.filter(
          ([label, context]) => label === '1:1' && context === 'Reset zoom to 100%'
        ).length;
      expect(countControlsRenders()).toBe(1);

      const readout = container.querySelector<HTMLOutputElement>('output.tree-zoom-readout');
      expect(readout).not.toBeNull();
      expect(readout?.getAttribute('aria-live')).toBe('polite');
      expect(readout?.textContent).toBe('87%');
      expect(readout?.getAttribute('aria-label')).toBe('Zoom 87%');

      // Emit sub-1% change (87.4% -> 87.2%): rounds to same 87%, Object.is skips even leaf re-render
      act(() => {
        currentSnapshot = { ...currentSnapshot, zoom: 0.872 };
        for (const listener of listeners) {
          listener(currentSnapshot);
        }
      });
      expect(subtreeCommitCount).toBe(1);
      expect(countControlsRenders()).toBe(1);

      // Emit 30 zoom frames increasing by 1% each frame
      for (let pct = 88; pct <= 117; pct += 1) {
        act(() => {
          currentSnapshot = { ...currentSnapshot, zoom: pct / 100 };
          for (const listener of listeners) {
            listener(currentSnapshot);
          }
        });
      }

      // TreeZoomControls buttons must record zero re-renders; only TreeZoomReadout updates
      expect(countControlsRenders()).toBe(1);
      expect(readout?.textContent).toBe('117%');
      expect(readout?.getAttribute('aria-label')).toBe('Zoom 117%');

      // Unmount unsubscribes cleanly
      act(() => {
        root.unmount();
      });
      expect(listeners.size).toBe(0);
      activeCleanup = () => {
        container.remove();
      };
    } finally {
      accessibleNameSpy.mockRestore();
    }
  });

  it('skips re-rendering when parent re-renders with stable props', () => {
    const snapshot: ViewportSnapshot = {
      pan: { x: 0, y: 0 },
      zoom: 1,
      viewportWidth: 1200,
      viewportHeight: 760,
    };
    const getViewportSnapshot = vi.fn(() => snapshot);
    const subscribeTransform = vi.fn(() => () => {});
    const onZoomIn = vi.fn();
    const onZoomOut = vi.fn();
    const onFit = vi.fn();
    const onResetZoom = vi.fn();
    const accessibleNameSpy = vi.spyOn(accessibleNameMod, 'buildAccessibleName');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    activeCleanup = () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };

    try {
      act(() => {
        root.render(
          <ParentRerenderHarness
            getViewportSnapshot={getViewportSnapshot}
            subscribeTransform={subscribeTransform}
            onZoomIn={onZoomIn}
            onZoomOut={onZoomOut}
            onFit={onFit}
            onResetZoom={onResetZoom}
          />
        );
      });

      const initialCalls = accessibleNameSpy.mock.calls.filter(
        ([label, context]) => label === '1:1' && context === 'Reset zoom to 100%'
      ).length;
      expect(initialCalls).toBe(1);

      const rerenderBtn = container.querySelector<HTMLButtonElement>('.rerender-parent-btn');
      act(() => {
        rerenderBtn?.click();
        rerenderBtn?.click();
        rerenderBtn?.click();
      });
      expect(container.querySelector('[data-tick="3"]')).not.toBeNull();

      const afterCalls = accessibleNameSpy.mock.calls.filter(
        ([label, context]) => label === '1:1' && context === 'Reset zoom to 100%'
      ).length;
      expect(afterCalls).toBe(1);
    } finally {
      accessibleNameSpy.mockRestore();
    }
  });

  it('uses the 100% server snapshot during SSR without reading viewport refs', () => {
    const getViewportSnapshot = vi.fn(() => {
      throw new Error('getViewportSnapshot should not run during SSR');
    });
    const subscribeTransform = vi.fn(() => () => {});
    const markup = renderToStaticMarkup(
      <TreeZoomControls
        getViewportSnapshot={getViewportSnapshot}
        subscribeTransform={subscribeTransform}
        onZoomIn={vi.fn()}
        onZoomOut={vi.fn()}
        onFit={vi.fn()}
        onResetZoom={vi.fn()}
      />
    );
    expect(getViewportSnapshot).not.toHaveBeenCalled();
    expect(markup).toContain('aria-label="Zoom 100%"');
    expect(markup).toContain('>100%</output>');
  });
});
