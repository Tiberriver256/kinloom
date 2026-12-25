/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPTICAL_PLAY_TRIANGLE_POINTS, PronunciationBadge } from './PronunciationBadge.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  while (roots.length > 0) {
    const entry = roots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  vi.restoreAllMocks();
});

describe('PronunciationBadge optical play icon, translate="no" guards & playback toggle', () => {
  it('shifts the play triangle +16.67% rightward so its centroid aligns at (12, 12), marks phonetic/IPA/language tokens translate="no", and swaps to stop icon while playing', () => {
    const coords = OPTICAL_PLAY_TRIANGLE_POINTS.trim()
      .split(/\s+/)
      .map((n) => Number.parseFloat(n));
    expect(coords).toEqual([8, 5, 20, 12, 8, 19]);
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = coords;
    const width = Math.max(x1, x2, x3) - Math.min(x1, x2, x3);
    const geometricCenterMinX = (24 - width) / 2;
    const shiftRatio = (Math.min(x1, x2, x3) - geometricCenterMinX) / width;
    expect(shiftRatio).toBeCloseTo(1 / 6, 4);
    expect((x1 + x2 + x3) / 3).toBe(12);
    expect((y1 + y2 + y3) / 3).toBe(12);

    let endedCb: (() => void) | undefined;
    class MockAudio {
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      addEventListener(ev: string, cb: () => void): void {
        if (ev === 'ended') {
          endedCb = cb;
        }
      }
    }
    vi.stubGlobal('Audio', MockAudio);

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push({ root, container });

    act(() => {
      root.render(
        <PronunciationBadge
          pronunciation={{
            phonetic: 'LIN-kun',
            ipa: '/ˈlɪŋ.kən/',
            language: 'en-US',
            audio_url: '/audio/lincoln.mp3',
          }}
          label="Abraham Lincoln"
        />
      );
    });

    // Phonetic respelling, IPA transcription, and BCP-47 language tag are protected from browser auto-translation
    const nonTranslatableTexts = [...container.querySelectorAll('[translate="no"]')].map((el) =>
      el.textContent?.trim()
    );
    expect(nonTranslatableTexts).toEqual(['LIN-kun', 'en-US', '/ˈlɪŋ.kən/']);

    const playBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Abraham Lincoln"]'
    );
    expect(playBtn?.querySelector('polygon')?.getAttribute('points')).toBe('8 5 20 12 8 19');
    expect(playBtn?.querySelector('rect')).toBeNull();

    act(() => {
      playBtn?.click();
    });
    expect(playBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(playBtn?.querySelector('rect')).not.toBeNull();
    expect(playBtn?.querySelector('polygon')).toBeNull();

    act(() => {
      endedCb?.();
    });
    expect(playBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(playBtn?.querySelector('polygon')?.getAttribute('points')).toBe('8 5 20 12 8 19');
  });

  it('omits hover-only title fallback on .pronunciation-guide and echoes primaryGuide at the top of expanded PronunciationDetailsPanel', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push({ root, container });

    act(() => {
      root.render(
        <PronunciationBadge
          pronunciation={{
            phonetic: 'AY-bruh-ham LING-kun',
            ipa: '/ˈeɪ.bɹə.hæm ˈlɪŋ.kən/',
            language: 'en-US',
            source_label: 'Wiktionary (English IPA)',
            source_url: 'https://en.wiktionary.org/wiki/Abraham_Lincoln',
          }}
          label="Abraham Lincoln"
        />
      );
    });

    const inlineGuide = container.querySelector<HTMLElement>('.pronunciation-guide');
    expect(inlineGuide?.textContent).toBe('AY-bruh-ham LING-kun');
    expect(inlineGuide?.getAttribute('title')).toBeNull();
    expect(container.querySelector('.pronunciation-details-guide')).toBeNull();

    const detailsToggle = container.querySelector<HTMLButtonElement>('.pronunciation-details-toggle');
    expect(detailsToggle).not.toBeNull();

    act(() => {
      detailsToggle?.click();
    });

    const detailsPanel = container.querySelector<HTMLElement>('.pronunciation-details-panel');
    expect(detailsPanel?.getAttribute('data-open')).toBe('true');

    const echoedGuide = detailsPanel?.querySelector<HTMLElement>('.pronunciation-details-guide');
    expect(echoedGuide?.textContent).toBe('AY-bruh-ham LING-kun');
    expect(echoedGuide?.getAttribute('translate')).toBe('no');
    expect(detailsPanel?.firstElementChild).toBe(echoedGuide);
    expect(detailsPanel?.querySelector('.pronunciation-ipa')?.textContent).toBe('/ˈeɪ.bɹə.hæm ˈlɪŋ.kən/');
    expect(detailsPanel?.querySelector('a.pronunciation-source-link')?.textContent).toBe(
      'Wiktionary (English IPA)'
    );
  });
});
