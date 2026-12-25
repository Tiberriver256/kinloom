/** @vitest-environment jsdom */
import type React from 'react';
import { act, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverlayBoundsPx } from '../lib/lightboxModel.js';
import { useContainedImageBounds } from './useContainedImageBounds.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface ImgGeometry {
  clientWidth: number;
  clientHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  offsetLeft?: number;
  offsetTop?: number;
  offsetParent?: HTMLElement | null;
}

function setImgGeometry(img: HTMLImageElement, geom: ImgGeometry): void {
  Object.defineProperties(img, {
    clientWidth: { configurable: true, value: geom.clientWidth },
    clientHeight: { configurable: true, value: geom.clientHeight },
    naturalWidth: { configurable: true, value: geom.naturalWidth },
    naturalHeight: { configurable: true, value: geom.naturalHeight },
    offsetLeft: { configurable: true, value: geom.offsetLeft ?? 0 },
    offsetTop: { configurable: true, value: geom.offsetTop ?? 0 },
    offsetParent: { configurable: true, value: geom.offsetParent ?? img.parentElement },
  });
}

interface HarnessProps {
  readonly mediaId: string;
  readonly enabled?: boolean;
  readonly includeImg?: boolean;
  readonly detachParent?: boolean;
  readonly latestBoundsRef?: React.RefObject<OverlayBoundsPx | null>;
  readonly imgGeometry?: ImgGeometry;
}

const Harness: React.FC<HarnessProps> = ({
  mediaId,
  enabled,
  includeImg = true,
  detachParent = false,
  latestBoundsRef,
  imgGeometry,
}) => {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const bounds = useContainedImageBounds(overlayRef, mediaId, enabled);

  useEffect(() => {
    if (latestBoundsRef) {
      latestBoundsRef.current = bounds;
    }
  }, [bounds, latestBoundsRef]);

  if (detachParent) {
    return (
      <div
        ref={(el) => {
          if (el) {
            Object.defineProperty(el, 'parentElement', { configurable: true, value: null });
          }
          overlayRef.current = el;
        }}
        data-testid="overlay"
        data-bounds={bounds ? JSON.stringify(bounds) : 'null'}
      />
    );
  }

  return (
    <div data-testid="wrapper" style={{ position: 'relative' }}>
      {includeImg && (
        <img
          src="/photo.jpg"
          alt="Archival test"
          ref={(el) => {
            if (el && imgGeometry) {
              setImgGeometry(el, imgGeometry);
            }
          }}
        />
      )}
      <div ref={overlayRef} data-testid="overlay" data-bounds={bounds ? JSON.stringify(bounds) : 'null'} />
    </div>
  );
};

interface MockResizeObserverRecord {
  readonly observed: Element[];
  readonly disconnect: ReturnType<typeof vi.fn<() => void>>;
  readonly trigger: () => void;
}

function installMockResizeObserver(): {
  records: MockResizeObserverRecord[];
  restore: () => void;
} {
  const original = globalThis.ResizeObserver;
  const records: MockResizeObserverRecord[] = [];

  class MockResizeObserver {
    private readonly cb: ResizeObserverCallback;
    private readonly record: MockResizeObserverRecord;

    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
      const observed: Element[] = [];
      const disconnect = vi.fn<() => void>();
      this.record = {
        observed,
        disconnect,
        trigger: () => this.cb([], this as unknown as ResizeObserver),
      };
      records.push(this.record);
    }

    observe(target: Element): void {
      this.record.observed.push(target);
    }

    unobserve(): void {}

    disconnect(): void {
      this.record.disconnect();
    }
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  return {
    records,
    restore: () => {
      globalThis.ResizeObserver = original;
    },
  };
}

describe('useContainedImageBounds', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
    vi.restoreAllMocks();
  });

  function mount(element: React.ReactElement): {
    container: HTMLDivElement;
    rerender: (next: React.ReactElement) => void;
    unmount: () => void;
  } {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const unmount = (): void => {
      act(() => {
        root.unmount();
      });
      container.remove();
    };
    cleanups.push(unmount);
    act(() => {
      root.render(element);
    });
    return {
      container,
      rerender: (next: React.ReactElement) => {
        act(() => {
          root.render(next);
        });
      },
      unmount,
    };
  }

  it('measures contained image bounds on initial sync and observes wrapper and image', () => {
    const ro = installMockResizeObserver();
    cleanups.push(ro.restore);

    const { container } = mount(
      <Harness
        mediaId="med_1"
        imgGeometry={{
          clientWidth: 200,
          clientHeight: 200,
          naturalWidth: 400,
          naturalHeight: 200,
        }}
      />
    );

    const overlay = container.querySelector<HTMLDivElement>('[data-testid="overlay"]');
    const wrapper = container.querySelector<HTMLDivElement>('[data-testid="wrapper"]');
    const img = container.querySelector<HTMLImageElement>('img');

    expect(overlay?.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 50, width: 200, height: 100 })
    );
    expect(ro.records).toHaveLength(1);
    expect(ro.records[0]?.observed).toEqual([wrapper, img]);
  });

  it('suppresses updates smaller than 0.5px and applies updates >= 0.5px', () => {
    const ro = installMockResizeObserver();
    cleanups.push(ro.restore);
    const latestBoundsRef: React.RefObject<OverlayBoundsPx | null> = { current: null };

    const { container } = mount(
      <Harness
        mediaId="med_1"
        latestBoundsRef={latestBoundsRef}
        imgGeometry={{
          clientWidth: 200,
          clientHeight: 200,
          naturalWidth: 400,
          naturalHeight: 200,
        }}
      />
    );

    const img = container.querySelector<HTMLImageElement>('img')!;
    const overlay = container.querySelector<HTMLDivElement>('[data-testid="overlay"]')!;
    const initialBounds = latestBoundsRef.current;
    expect(initialBounds).toEqual({ left: 0, top: 50, width: 200, height: 100 });

    // Sub-0.5px drift should keep the exact previous bounds reference and values
    setImgGeometry(img, {
      clientWidth: 200.4,
      clientHeight: 200,
      naturalWidth: 400,
      naturalHeight: 200,
      offsetLeft: 0.4,
      offsetTop: 0.2,
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(latestBoundsRef.current).toBe(initialBounds);
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 50, width: 200, height: 100 })
    );

    // >= 0.5px change should update bounds
    setImgGeometry(img, {
      clientWidth: 200,
      clientHeight: 200,
      naturalWidth: 400,
      naturalHeight: 200,
      offsetLeft: 1,
      offsetTop: 0,
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(latestBoundsRef.current).toEqual({ left: 1, top: 50, width: 200, height: 100 });
  });

  it('updates bounds on img load, window resize, ResizeObserver, and mediaId change', () => {
    const ro = installMockResizeObserver();
    cleanups.push(ro.restore);

    const { container, rerender } = mount(
      <Harness
        mediaId="med_1"
        imgGeometry={{
          clientWidth: 200,
          clientHeight: 200,
          naturalWidth: 0,
          naturalHeight: 0,
        }}
      />
    );

    const img = container.querySelector<HTMLImageElement>('img')!;
    const overlay = container.querySelector<HTMLDivElement>('[data-testid="overlay"]')!;
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 0, width: 200, height: 200 })
    );

    // load event with landscape natural dimensions
    setImgGeometry(img, {
      clientWidth: 200,
      clientHeight: 200,
      naturalWidth: 400,
      naturalHeight: 200,
    });
    act(() => {
      img.dispatchEvent(new Event('load'));
    });
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 50, width: 200, height: 100 })
    );

    // window resize with portrait natural dimensions
    setImgGeometry(img, {
      clientWidth: 200,
      clientHeight: 200,
      naturalWidth: 200,
      naturalHeight: 400,
    });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 50, top: 0, width: 100, height: 200 })
    );

    // ResizeObserver callback
    setImgGeometry(img, {
      clientWidth: 300,
      clientHeight: 150,
      naturalWidth: 300,
      naturalHeight: 150,
    });
    act(() => {
      ro.records[0]?.trigger();
    });
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 0, width: 300, height: 150 })
    );

    // mediaId change re-runs effect and disconnects prior observer
    rerender(
      <Harness
        mediaId="med_2"
        imgGeometry={{
          clientWidth: 100,
          clientHeight: 100,
          naturalWidth: 100,
          naturalHeight: 100,
        }}
      />
    );
    expect(ro.records[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(ro.records).toHaveLength(2);
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 0, width: 100, height: 100 })
    );
  });

  it('resets bounds to null and disconnects observers when enabled toggles false, then re-syncs when true', () => {
    const ro = installMockResizeObserver();
    cleanups.push(ro.restore);

    const geom: ImgGeometry = {
      clientWidth: 200,
      clientHeight: 200,
      naturalWidth: 400,
      naturalHeight: 200,
    };
    const { container, rerender } = mount(<Harness mediaId="med_1" enabled imgGeometry={geom} />);

    const overlay = container.querySelector<HTMLDivElement>('[data-testid="overlay"]')!;
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 50, width: 200, height: 100 })
    );

    rerender(<Harness mediaId="med_1" enabled={false} imgGeometry={geom} />);
    expect(overlay.getAttribute('data-bounds')).toBe('null');
    expect(ro.records[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(ro.records).toHaveLength(1);

    rerender(<Harness mediaId="med_1" enabled imgGeometry={geom} />);
    expect(overlay.getAttribute('data-bounds')).toBe(
      JSON.stringify({ left: 0, top: 50, width: 200, height: 100 })
    );
    expect(ro.records).toHaveLength(2);
  });

  it('removes load and resize listeners and disconnects ResizeObserver on unmount', () => {
    const ro = installMockResizeObserver();
    cleanups.push(ro.restore);
    const removeWindowSpy = vi.spyOn(window, 'removeEventListener');

    const { container, unmount } = mount(
      <Harness
        mediaId="med_1"
        imgGeometry={{
          clientWidth: 200,
          clientHeight: 200,
          naturalWidth: 200,
          naturalHeight: 200,
        }}
      />
    );

    const img = container.querySelector<HTMLImageElement>('img')!;
    const removeImgSpy = vi.spyOn(img, 'removeEventListener');

    unmount();

    expect(removeImgSpy).toHaveBeenCalledWith('load', expect.any(Function));
    expect(removeWindowSpy).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(ro.records[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it('degrades safely when ResizeObserver is undefined, parent wrapper is missing, or img is absent', () => {
    // 1. Missing img with ResizeObserver present observes only wrapper and keeps bounds null
    const ro = installMockResizeObserver();
    const mountedNoImg = mount(<Harness mediaId="med_1" includeImg={false} />);
    const noImgWrapper = mountedNoImg.container.querySelector<HTMLDivElement>('[data-testid="wrapper"]');
    expect(
      mountedNoImg.container
        .querySelector<HTMLDivElement>('[data-testid="overlay"]')
        ?.getAttribute('data-bounds')
    ).toBe('null');
    expect(ro.records[0]?.observed).toEqual([noImgWrapper]);
    ro.restore();

    const origRO = globalThis.ResizeObserver;
    // @ts-expect-error testing runtime environment without ResizeObserver
    globalThis.ResizeObserver = undefined;
    cleanups.push(() => {
      globalThis.ResizeObserver = origRO;
    });

    // 2. ResizeObserver undefined with valid image still measures bounds
    const mountedNoRO = mount(
      <Harness
        mediaId="med_1"
        imgGeometry={{
          clientWidth: 160,
          clientHeight: 160,
          naturalWidth: 320,
          naturalHeight: 160,
        }}
      />
    );
    expect(
      mountedNoRO.container
        .querySelector<HTMLDivElement>('[data-testid="overlay"]')
        ?.getAttribute('data-bounds')
    ).toBe(JSON.stringify({ left: 0, top: 40, width: 160, height: 80 }));

    // 3. Missing parentElement returns null without throwing
    const mountedNoParent = mount(<Harness mediaId="med_1" detachParent />);
    expect(
      mountedNoParent.container
        .querySelector<HTMLDivElement>('[data-testid="overlay"]')
        ?.getAttribute('data-bounds')
    ).toBe('null');
  });
});
