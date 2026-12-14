/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatAudioScrubValueText, formatSpokenDurationSeconds } from '../lib/formatDuration.js';
import { AudioScrubBar, type AudioScrubBarProps } from './AudioScrubBar.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function mockPointerCapture(el: HTMLElement): Set<number> {
  const captured = new Set<number>();
  el.setPointerCapture = (id: number) => {
    captured.add(id);
  };
  el.hasPointerCapture = (id: number) => captured.has(id);
  el.releasePointerCapture = (id: number) => {
    captured.delete(id);
  };
  return captured;
}

function mockBoundingRect(el: HTMLElement, width: number, left = 0): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left,
    top: 0,
    width,
    height: 44,
    right: left + width,
    bottom: 44,
    x: left,
    y: 0,
    toJSON: () => ({}),
  });
}

describe('formatSpokenDurationSeconds', () => {
  it('returns null for null, undefined, negative, and non-finite inputs', () => {
    expect(formatSpokenDurationSeconds(null)).toBeNull();
    expect(formatSpokenDurationSeconds(undefined)).toBeNull();
    expect(formatSpokenDurationSeconds(-1)).toBeNull();
    expect(formatSpokenDurationSeconds(Number.NaN)).toBeNull();
    expect(formatSpokenDurationSeconds(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('formats singular and plural seconds, minutes, and hours', () => {
    expect(formatSpokenDurationSeconds(0)).toBe('0 seconds');
    expect(formatSpokenDurationSeconds(1)).toBe('1 second');
    expect(formatSpokenDurationSeconds(9)).toBe('9 seconds');
    expect(formatSpokenDurationSeconds(60)).toBe('1 minute');
    expect(formatSpokenDurationSeconds(61)).toBe('1 minute 1 second');
    expect(formatSpokenDurationSeconds(84)).toBe('1 minute 24 seconds');
    expect(formatSpokenDurationSeconds(120)).toBe('2 minutes');
    expect(formatSpokenDurationSeconds(225)).toBe('3 minutes 45 seconds');
    expect(formatSpokenDurationSeconds(3600)).toBe('1 hour');
    expect(formatSpokenDurationSeconds(3605)).toBe('1 hour 5 seconds');
    expect(formatSpokenDurationSeconds(3725)).toBe('1 hour 2 minutes 5 seconds');
    expect(formatSpokenDurationSeconds(5400)).toBe('1 hour 30 minutes');
    expect(formatSpokenDurationSeconds(7261)).toBe('2 hours 1 minute 1 second');
  });

  it('rounds fractional seconds consistently with formatDurationSeconds', () => {
    expect(formatSpokenDurationSeconds(0.4)).toBe('0 seconds');
    expect(formatSpokenDurationSeconds(0.6)).toBe('1 second');
    expect(formatSpokenDurationSeconds(59.6)).toBe('1 minute');
  });
});

describe('formatAudioScrubValueText', () => {
  it('announces Duration unavailable when total is zero, negative, or non-finite', () => {
    expect(formatAudioScrubValueText({ value: 0, total: 0 })).toBe('Duration unavailable');
    expect(formatAudioScrubValueText({ value: 10, total: -5 })).toBe('Duration unavailable');
    expect(formatAudioScrubValueText({ value: 10, total: Number.NaN })).toBe('Duration unavailable');
    expect(
      formatAudioScrubValueText({
        value: 10,
        total: 0,
        sectionContext: "Editor's notes",
      })
    ).toBe('Duration unavailable');
  });

  it('formats second inputs with rounding, clamping, and optional section context', () => {
    expect(formatAudioScrubValueText({ value: 0, total: 9 })).toBe('0 seconds of 9 seconds');
    expect(formatAudioScrubValueText({ value: 84.4, total: 225.2 })).toBe(
      '1 minute 24 seconds of 3 minutes 45 seconds'
    );
    expect(formatAudioScrubValueText({ value: 3725, total: 5400 })).toBe(
      '1 hour 2 minutes 5 seconds of 1 hour 30 minutes'
    );
    expect(formatAudioScrubValueText({ value: -15, total: 90 })).toBe('0 seconds of 1 minute 30 seconds');
    expect(formatAudioScrubValueText({ value: 150, total: 90 })).toBe(
      '1 minute 30 seconds of 1 minute 30 seconds'
    );
    expect(formatAudioScrubValueText({ value: Number.NaN, total: 90 })).toBe(
      '0 seconds of 1 minute 30 seconds'
    );
    expect(
      formatAudioScrubValueText({
        value: 95,
        total: 120,
        sectionContext: "Editor's notes",
      })
    ).toBe("1 minute 35 seconds of 2 minutes, Editor's notes");
    expect(
      formatAudioScrubValueText({
        value: 95,
        total: 120,
        sectionContext: '   ',
      })
    ).toBe('1 minute 35 seconds of 2 minutes');
  });

  it('floors millisecond inputs to whole seconds to match formatStoryClockMs', () => {
    expect(
      formatAudioScrubValueText({
        value: 84900,
        total: 225900,
        unit: 'milliseconds',
      })
    ).toBe('1 minute 24 seconds of 3 minutes 45 seconds');
    expect(
      formatAudioScrubValueText({
        value: 0,
        total: 9000,
        unit: 'milliseconds',
      })
    ).toBe('0 seconds of 9 seconds');
    expect(
      formatAudioScrubValueText({
        value: 15000,
        total: 9000,
        unit: 'milliseconds',
      })
    ).toBe('9 seconds of 9 seconds');
  });
});

describe('AudioScrubBar', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  function renderScrubBar(props: AudioScrubBarProps): HTMLDivElement {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(<AudioScrubBar {...props} />);
    });
    return container;
  }

  it('renders native range input with aria-label, spoken aria-valuetext, and custom track', () => {
    const onSeek = vi.fn();
    const dom = renderScrubBar({
      ariaLabel: 'Seek story narration',
      value: 84,
      duration: 225,
      unit: 'seconds',
      sectionContext: "Editor's notes",
      className: 'custom-wrap',
      inputClassName: 'custom-input',
      track: <div data-testid="custom-track" aria-hidden="true" />,
      onSeek,
    });

    const wrap = dom.querySelector<HTMLDivElement>('.custom-wrap');
    const input = dom.querySelector<HTMLInputElement>('input[type="range"]');
    expect(wrap).not.toBeNull();
    expect(dom.querySelector('[data-testid="custom-track"]')).not.toBeNull();
    expect(input).not.toBeNull();
    expect(input?.className).toBe('custom-input');
    expect(input?.getAttribute('aria-label')).toBe('Seek story narration');
    expect(input?.getAttribute('aria-valuetext')).toBe(
      "1 minute 24 seconds of 3 minutes 45 seconds, Editor's notes"
    );
    expect(input?.min).toBe('0');
    expect(input?.max).toBe('225');
    expect(input?.step).toBe('1');
    expect(input?.value).toBe('84');
    expect(input?.disabled).toBe(false);

    // Keyboard / native range input seeking via change event
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(input, '120');
      input?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onSeek).toHaveBeenCalledWith(120);
  });

  it('supports millisecond mode and pointer-capture scrubbing including off-axis moves', () => {
    const onSeek = vi.fn();
    const dom = renderScrubBar({
      ariaLabel: 'Seek documentary timeline',
      value: 4500,
      duration: 9000,
      unit: 'milliseconds',
      step: 100,
      className: 'doc-wrap',
      onSeek,
    });

    const input = dom.querySelector<HTMLInputElement>('input[type="range"]');
    const wrap = input?.parentElement as HTMLElement;
    expect(input?.getAttribute('aria-valuetext')).toBe('4 seconds of 9 seconds');
    expect(input?.step).toBe('100');

    mockBoundingRect(wrap, 200, 100);
    const captured = mockPointerCapture(wrap);

    // Secondary mouse button is ignored
    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 1,
          pointerType: 'mouse',
          button: 2,
          clientX: 200,
        })
      );
    });
    expect(onSeek).not.toHaveBeenCalled();
    expect(captured.size).toBe(0);

    // Primary pointer down at 25% -> 2250ms
    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 2,
          pointerType: 'touch',
          button: 0,
          clientX: 150,
        })
      );
    });
    expect(onSeek).toHaveBeenLastCalledWith(2250);
    expect(captured.has(2)).toBe(true);

    // Off-axis move at 75% -> 6750ms; mismatched pointerId is ignored
    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 99,
          clientX: 100,
        })
      );
      wrap.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 2,
          clientX: 250,
          clientY: -180,
        })
      );
    });
    expect(onSeek).toHaveBeenLastCalledWith(6750);

    // Release pointer on pointerup and ignore unmatched pointerup
    act(() => {
      wrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 99 }));
    });
    expect(captured.has(2)).toBe(true);
    act(() => {
      wrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2 }));
    });
    expect(captured.has(2)).toBe(false);

    // Cancel pointer releases capture cleanly
    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 3,
          button: 0,
          clientX: 300,
        })
      );
      wrap.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 3 }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(9000);
    expect(captured.size).toBe(0);
  });

  it('disables scrubbing and announces Duration unavailable when duration is zero or unavailable', () => {
    const onSeek = vi.fn();
    const dom = renderScrubBar({
      ariaLabel: 'Seek oral history',
      value: 0,
      duration: 0,
      onSeek,
    });

    const input = dom.querySelector<HTMLInputElement>('input[type="range"]');
    const wrap = input?.parentElement as HTMLElement;
    expect(input?.disabled).toBe(true);
    expect(input?.getAttribute('aria-valuetext')).toBe('Duration unavailable');

    mockBoundingRect(wrap, 200, 0);
    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 1,
          button: 0,
          clientX: 100,
        })
      );
    });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it('ignores pointer scrub when element width is zero or disabled prop is true', () => {
    const onSeek = vi.fn();
    const dom = renderScrubBar({
      ariaLabel: 'Seek recording',
      value: 10,
      duration: 60,
      onSeek,
    });
    const input = dom.querySelector<HTMLInputElement>('input[type="range"]');
    const wrap = input?.parentElement as HTMLElement;
    mockBoundingRect(wrap, 0, 0);

    act(() => {
      wrap.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          pointerId: 1,
          button: 0,
          clientX: 50,
        })
      );
    });
    expect(onSeek).not.toHaveBeenCalled();

    act(() => {
      root?.render(
        <AudioScrubBar ariaLabel="Seek recording" value={10} duration={60} disabled onSeek={onSeek} />
      );
    });
    expect(input?.disabled).toBe(true);
    expect(input?.getAttribute('aria-valuetext')).toBe('10 seconds of 1 minute');
  });
});
