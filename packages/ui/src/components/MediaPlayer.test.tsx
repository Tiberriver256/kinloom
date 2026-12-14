/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, MediaItem } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import type { KinloomUiPlugin } from '../plugins/types.js';
import {
  formatAudioTimecode,
  formatDurationSeconds,
  isAudioMedia,
  isPdfMedia,
  isVideoMedia,
  MediaPlayer,
  supportsInlinePdfViewer,
} from './MediaPlayer.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Media Test Archive',
    familyName: 'Archive',
    gedcomSourceName: 'MEDIA_TEST',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

describe('MediaPlayer and archival audio ergonomics', () => {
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

  function renderMedia(
    media: MediaItem,
    props: {
      readonly variant?: 'preview' | 'full';
      readonly baseUrl?: string;
      readonly className?: string;
      readonly plugins?: readonly KinloomUiPlugin[];
    } = {}
  ): HTMLDivElement {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} plugins={props.plugins ?? []}>
          <MediaPlayer
            media={media}
            variant={props.variant}
            baseUrl={props.baseUrl}
            className={props.className}
          />
        </ArchiveProvider>
      );
    });
    return container;
  }

  it('classifies media kinds by kind, MIME type, and file extension and formats timecodes cleanly', () => {
    expect(formatDurationSeconds(null)).toBeNull();
    expect(formatDurationSeconds(undefined)).toBeNull();
    expect(formatDurationSeconds(-1)).toBeNull();
    expect(formatDurationSeconds(Number.NaN)).toBeNull();
    expect(formatDurationSeconds(0)).toBe('0:00');
    expect(formatDurationSeconds(95)).toBe('1:35');

    expect(formatAudioTimecode(null)).toBe('00:00');
    expect(formatAudioTimecode(-5)).toBe('00:00');
    expect(formatAudioTimecode(84)).toBe('01:24');
    expect(formatAudioTimecode(258)).toBe('04:18');

    expect(
      isVideoMedia({ id: 'v1', kind: 'family_photo', file: '/clip.webm?token=1', caption: 'Clip' })
    ).toBe(true);
    expect(
      isVideoMedia({ id: 'v2', kind: 'family_photo', file: '/clip', mime_type: 'video/mp4', caption: 'Clip' })
    ).toBe(true);
    expect(isAudioMedia({ id: 'a1', kind: 'document_scan', file: '/voice.wav', caption: 'Voice' })).toBe(
      true
    );
    expect(
      isAudioMedia({
        id: 'a2',
        kind: 'document_scan',
        file: '/voice',
        mime_type: 'audio/ogg',
        caption: 'Voice',
      })
    ).toBe(true);
    expect(isPdfMedia({ id: 'p1', kind: 'document_scan', file: '/deed.pdf', caption: 'Deed' })).toBe(true);
    expect(
      isPdfMedia({
        id: 'p2',
        kind: 'document_scan',
        file: '/deed',
        mime_type: 'application/pdf',
        caption: 'Deed',
      })
    ).toBe(true);
  });

  it('plays, pauses, cycles speed, downloads, and tracks off-axis pointer scrubbing on oral history audio', async () => {
    const audioItem: MediaItem = {
      id: 'm_oral_1',
      kind: 'audio_oral_history',
      file: '/media/herndon-1866.wav',
      mime_type: 'audio/wav',
      duration_seconds: 120,
      transcript_url: '/media/herndon-1866.txt',
      caption: 'Herndon 1866 Interview',
    };

    const dom = renderMedia(audioItem, { variant: 'full' });
    const audioEl = dom.querySelector('audio');
    expect(audioEl).not.toBeNull();

    const playBtn = dom.querySelector<HTMLButtonElement>('button[aria-label="Play Herndon 1866 Interview"]');
    expect(playBtn).not.toBeNull();
    const playPoly = playBtn?.querySelector('polygon');
    expect(playPoly?.getAttribute('points')).toBe('5,2.8 14,8 5,13.2');
    expect(dom.textContent).toContain('00:00\u00A0/\u00A002:00');

    // Download and transcript links
    const downloadLink = dom.querySelector<HTMLAnchorElement>('[data-testid="media-player-download-link"]');
    expect(downloadLink?.getAttribute('href')).toContain('download=1');
    expect(downloadLink?.textContent).toContain('Download WAV');
    expect(dom.textContent).toContain('Read transcript');

    if (audioEl) {
      const playSpy = vi.spyOn(audioEl, 'play').mockResolvedValue(undefined);
      const pauseSpy = vi.spyOn(audioEl, 'pause').mockImplementation(() => {});

      await act(async () => {
        playBtn?.click();
      });
      expect(playSpy).toHaveBeenCalledTimes(1);
      expect(playBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(playBtn?.querySelector('[data-icon="pause"]')).not.toBeNull();

      // Cycle playback speed 1x -> 1.25x -> 1.5x -> 1x
      const speedBtn = dom.querySelector<HTMLButtonElement>('button[aria-label^="Playback speed"]');
      expect(speedBtn?.textContent).toBe('1×');
      act(() => {
        speedBtn?.click();
      });
      expect(speedBtn?.textContent).toBe('1.25×');
      expect(audioEl.playbackRate).toBe(1.25);
      act(() => {
        speedBtn?.click();
      });
      expect(speedBtn?.textContent).toBe('1.5×');
      act(() => {
        speedBtn?.click();
      });
      expect(speedBtn?.textContent).toBe('1×');

      // Off-axis pointer capture scrub (drifting vertically to clientY = -140 still tracks clientX!)
      const scrubInput = dom.querySelector<HTMLInputElement>('input[type="range"]');
      const scrubWrap = scrubInput?.parentElement as HTMLElement | null;
      expect(scrubWrap).not.toBeNull();
      expect(scrubInput?.getAttribute('aria-valuetext')).toBe('0 seconds of 2 minutes');
      if (scrubWrap) {
        vi.spyOn(scrubWrap, 'getBoundingClientRect').mockReturnValue({
          left: 100,
          top: 200,
          width: 200,
          height: 44,
          right: 300,
          bottom: 244,
          x: 100,
          y: 200,
          toJSON: () => ({}),
        });
        const capturedIds = new Set<number>();
        scrubWrap.setPointerCapture = (id: number) => {
          capturedIds.add(id);
        };
        scrubWrap.hasPointerCapture = (id: number) => capturedIds.has(id);
        scrubWrap.releasePointerCapture = (id: number) => {
          capturedIds.delete(id);
        };

        // Ignore secondary mouse button
        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 7,
              pointerType: 'mouse',
              button: 2,
              clientX: 200,
              clientY: 220,
            })
          );
        });
        expect(audioEl.currentTime).toBe(0);

        // Primary pointer down at 25% -> 30s, then off-axis move at 75% (clientY = -140!) -> 90s
        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 1,
              pointerType: 'touch',
              button: 0,
              clientX: 150,
              clientY: 220,
            })
          );
        });
        expect(audioEl.currentTime).toBe(30);
        expect(dom.textContent).toContain('00:30\u00A0/\u00A002:00');

        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 1,
              pointerType: 'touch',
              clientX: 250,
              clientY: -140,
            })
          );
        });
        expect(audioEl.currentTime).toBe(90);
        expect(dom.textContent).toContain('01:30\u00A0/\u00A002:00');

        // Unrelated pointerId is ignored
        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 99,
              clientX: 100,
            })
          );
        });
        expect(audioEl.currentTime).toBe(90);

        act(() => {
          scrubWrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
        });
        expect(capturedIds.has(1)).toBe(false);

        // Pointer cancel branch + zero-width rect branch
        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, button: 0, clientX: 200 })
          );
          scrubWrap.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 2 }));
        });

        vi.spyOn(scrubWrap, 'getBoundingClientRect').mockReturnValue({
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        act(() => {
          scrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, button: 0, clientX: 50 })
          );
        });
      }

      // Range input keyboard/change event
      if (scrubInput) {
        const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        act(() => {
          valueSetter?.call(scrubInput, '45');
          scrubInput.dispatchEvent(new Event('change', { bubbles: true }));
        });
        expect(audioEl.currentTime).toBe(45);
        expect(scrubInput.getAttribute('aria-valuetext')).toBe('45 seconds of 2 minutes');
      }

      // Media events: loadedmetadata, timeupdate, pause, play, ended, error
      Object.defineProperty(audioEl, 'duration', { configurable: true, value: 150 });
      Object.defineProperty(audioEl, 'currentTime', { configurable: true, writable: true, value: 65 });
      act(() => {
        audioEl.dispatchEvent(new Event('loadedmetadata'));
        audioEl.dispatchEvent(new Event('timeupdate'));
      });
      expect(dom.textContent).toContain('01:05\u00A0/\u00A002:30');
      expect(scrubInput?.getAttribute('aria-valuetext')).toBe('1 minute 5 seconds of 2 minutes 30 seconds');

      act(() => {
        playBtn?.click();
      });
      expect(pauseSpy).toHaveBeenCalledTimes(1);

      // Rejected play() gracefully resets playing state
      playSpy.mockRejectedValueOnce(new Error('blocked'));
      await act(async () => {
        playBtn?.click();
      });
      expect(playBtn?.getAttribute('aria-pressed')).toBe('false');

      act(() => {
        audioEl.dispatchEvent(new Event('play'));
      });
      expect(playBtn?.getAttribute('aria-pressed')).toBe('true');

      act(() => {
        audioEl.dispatchEvent(new Event('pause'));
      });
      expect(playBtn?.getAttribute('aria-pressed')).toBe('false');

      act(() => {
        audioEl.dispatchEvent(new Event('play'));
        audioEl.dispatchEvent(new Event('ended'));
      });
      expect(playBtn?.getAttribute('aria-pressed')).toBe('false');

      act(() => {
        audioEl.dispatchEvent(new Event('error'));
      });
      expect(dom.querySelector('[role="alert"]')?.textContent).toContain(
        'Oral history audio could not be loaded.'
      );
    }
  });

  it('renders preview and full variants across audio without duration, video, PDF, and image items', () => {
    // 1. Audio preview + zero-duration audio full
    const zeroDurAudio: MediaItem = {
      id: 'm_aud_0',
      kind: 'audio_oral_history',
      file: '/media/short.mp3',
      caption: '',
    };
    const previewAudioDom = renderMedia(zeroDurAudio, { variant: 'preview' });
    expect(previewAudioDom.textContent).toContain('Oral History');
    act(() => root?.unmount());

    const fullZeroAudioDom = renderMedia(zeroDurAudio, { variant: 'full', className: 'custom-audio' });
    const scrubInput = fullZeroAudioDom.querySelector<HTMLInputElement>('input[type="range"]');
    expect(scrubInput?.disabled).toBe(true);
    expect(scrubInput?.getAttribute('aria-valuetext')).toBe('Duration unavailable');
    act(() => root?.unmount());

    // 2. Video preview with poster (with and without duration)
    const videoWithPoster: MediaItem = {
      id: 'm_vid_p',
      kind: 'video_story',
      file: '/media/film.mp4',
      poster_url: '/media/poster.jpg',
      caption: 'Family Reel',
    };
    const videoPreviewDom = renderMedia(videoWithPoster, { variant: 'preview' });
    expect(videoPreviewDom.textContent).toContain('Video');
    act(() => root?.unmount());

    // 3. PDF preview & full
    const pdfMedia: MediaItem = {
      id: 'm_pdf_1',
      kind: 'document_scan',
      file: '/media/will-1850.pdf',
      caption: 'Probate Will',
    };
    const pdfPreviewDom = renderMedia(pdfMedia, { variant: 'preview' });
    expect(pdfPreviewDom.textContent).toContain('Archival Document');
    act(() => root?.unmount());

    const pdfFullDom = renderMedia(pdfMedia, { variant: 'full' });
    expect(pdfFullDom.querySelector('object')?.getAttribute('aria-label')).toBe('Probate Will');
    act(() => root?.unmount());

    // 4. Image preview with thumb_file & full
    const imgMedia: MediaItem = {
      id: 'm_img_1',
      kind: 'family_photo',
      file: '/media/portrait.jpg',
      thumb_file: '/media/portrait-thumb.jpg',
      caption: 'Studio Portrait',
    };
    const imgPreviewDom = renderMedia(imgMedia, { variant: 'preview' });
    expect(imgPreviewDom.querySelector('img')?.getAttribute('src')).toBe('/media/portrait-thumb.jpg');
    act(() => root?.unmount());

    const imgFullDom = renderMedia(imgMedia, { variant: 'full' });
    expect(imgFullDom.querySelector('img')?.getAttribute('src')).toBe('/media/portrait.jpg');
  });

  it('renders a same-origin PDF object when navigator.pdfViewerEnabled is true and a dignified archival card with zero object or iframe when false', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'pdfViewerEnabled');
    const ownDescriptor = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');

    const setPdfViewerEnabled = (value: boolean | undefined) => {
      if (value === undefined) {
        Object.defineProperty(navigator, 'pdfViewerEnabled', {
          configurable: true,
          value: undefined,
        });
      } else {
        Object.defineProperty(navigator, 'pdfViewerEnabled', {
          configurable: true,
          value,
        });
      }
    };

    const pdfMedia: MediaItem = {
      id: 'm_pdf_deed',
      kind: 'document_scan',
      file: '/media/deed-1884.pdf',
      mime_type: 'application/pdf',
      caption: 'County Land Deed 1884',
    };

    try {
      // 1. Desktop browser with built-in PDF viewer enabled
      setPdfViewerEnabled(true);
      expect(supportsInlinePdfViewer()).toBe(true);
      const desktopDom = renderMedia(pdfMedia, { variant: 'full' });
      const pdfObject = desktopDom.querySelector('object');
      expect(pdfObject).not.toBeNull();
      expect(pdfObject?.getAttribute('data')).toBe('/media/deed-1884.pdf');
      expect(pdfObject?.getAttribute('type')).toBe('application/pdf');
      expect(pdfObject?.getAttribute('aria-label')).toBe('County Land Deed 1884');
      expect(desktopDom.querySelector('iframe')).toBeNull();
      expect(desktopDom.querySelector('[data-testid="media-player-pdf-fallback"]')).toBeNull();

      const desktopOpenLink = desktopDom.querySelector<HTMLAnchorElement>(
        '[data-testid="media-player-pdf-open-link"]'
      );
      expect(desktopOpenLink?.getAttribute('href')).toBe('/media/deed-1884.pdf');
      expect(desktopOpenLink?.getAttribute('target')).toBe('_blank');
      expect(desktopOpenLink?.textContent).toBe('Open PDF in new tab ↗');

      const desktopDownloadLink = desktopDom.querySelector<HTMLAnchorElement>(
        '[data-testid="media-player-pdf-download-link"]'
      );
      expect(desktopDownloadLink?.getAttribute('href')).toBe(
        '/media/deed-1884.pdf?download=1&filename=county-land-deed-1884.pdf'
      );
      expect(desktopDownloadLink?.getAttribute('download')).toBe('county-land-deed-1884.pdf');
      expect(desktopDownloadLink?.textContent).toContain('Download PDF');
      act(() => root?.unmount());

      // 2. Undefined pdfViewerEnabled (jsdom / legacy desktop) keeps inline PDF object
      setPdfViewerEnabled(undefined);
      expect(supportsInlinePdfViewer()).toBe(true);
      const untitledPdf: MediaItem = {
        id: '---',
        kind: 'document_scan',
        file: '/sources/census-1900.pdf',
        mime_type: 'application/pdf',
        caption: '',
      };
      const defaultDom = renderMedia(untitledPdf, { variant: 'full' });
      const defaultObject = defaultDom.querySelector('object');
      expect(defaultObject).not.toBeNull();
      expect(defaultObject?.getAttribute('data')).toBe('/sources/census-1900.pdf');
      expect(defaultObject?.getAttribute('type')).toBe('application/pdf');
      expect(defaultObject?.getAttribute('aria-label')).toBe('Archival PDF document');
      expect(defaultDom.querySelector('iframe')).toBeNull();
      expect(
        defaultDom
          .querySelector<HTMLAnchorElement>('[data-testid="media-player-pdf-download-link"]')
          ?.getAttribute('download')
      ).toBe('document.pdf');
      act(() => root?.unmount());

      // 3. Mobile browser (navigator.pdfViewerEnabled === false) without thumb_file:
      // renders archival PDF card with zero object/iframe and working open + download actions
      setPdfViewerEnabled(false);
      expect(supportsInlinePdfViewer()).toBe(false);
      const mobileBadgeDom = renderMedia(pdfMedia, { variant: 'full' });
      expect(mobileBadgeDom.querySelector('object')).toBeNull();
      expect(mobileBadgeDom.querySelector('iframe')).toBeNull();
      const fallbackCard = mobileBadgeDom.querySelector('[data-testid="media-player-pdf-fallback"]');
      expect(fallbackCard).not.toBeNull();
      expect(fallbackCard?.textContent).toContain('PDF');
      expect(fallbackCard?.textContent).toContain('Archival Document');
      expect(fallbackCard?.textContent).toContain('County Land Deed 1884');
      expect(fallbackCard?.querySelector('img')).toBeNull();

      const mobileOpenLink = mobileBadgeDom.querySelector<HTMLAnchorElement>(
        '[data-testid="media-player-pdf-open-link"]'
      );
      expect(mobileOpenLink?.getAttribute('href')).toBe('/media/deed-1884.pdf');
      expect(mobileOpenLink?.getAttribute('target')).toBe('_blank');
      expect(mobileOpenLink?.textContent).toBe('Open PDF in new tab ↗');

      const mobileDownloadLink = mobileBadgeDom.querySelector<HTMLAnchorElement>(
        '[data-testid="media-player-pdf-download-link"]'
      );
      expect(mobileDownloadLink?.getAttribute('href')).toBe(
        '/media/deed-1884.pdf?download=1&filename=county-land-deed-1884.pdf'
      );
      expect(mobileDownloadLink?.getAttribute('download')).toBe('county-land-deed-1884.pdf');
      expect(mobileDownloadLink?.textContent).toContain('Download PDF');
      act(() => root?.unmount());

      // 4. Mobile browser with thumb_file renders preview image instead of generic badge, still zero object/iframe
      const pdfWithThumb: MediaItem = {
        ...pdfMedia,
        id: 'm_pdf_thumb',
        thumb_file: '/media/deed-1884-thumb.jpg',
      };
      const mobileThumbDom = renderMedia(pdfWithThumb, { variant: 'full' });
      expect(mobileThumbDom.querySelector('object')).toBeNull();
      expect(mobileThumbDom.querySelector('iframe')).toBeNull();
      expect(mobileThumbDom.querySelector('[data-testid="media-player-pdf-fallback"]')).not.toBeNull();
      expect(mobileThumbDom.querySelector('img')?.getAttribute('src')).toBe('/media/deed-1884-thumb.jpg');
      expect(
        mobileThumbDom
          .querySelector<HTMLAnchorElement>('[data-testid="media-player-pdf-open-link"]')
          ?.getAttribute('href')
      ).toBe('/media/deed-1884.pdf');
      expect(
        mobileThumbDom
          .querySelector<HTMLAnchorElement>('[data-testid="media-player-pdf-download-link"]')
          ?.getAttribute('href')
      ).toBe('/media/deed-1884.pdf?download=1&filename=county-land-deed-1884.pdf');
    } finally {
      if (ownDescriptor) {
        Object.defineProperty(navigator, 'pdfViewerEnabled', ownDescriptor);
      } else {
        Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
        if (originalDescriptor) {
          Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', originalDescriptor);
        }
      }
    }
  });
});
