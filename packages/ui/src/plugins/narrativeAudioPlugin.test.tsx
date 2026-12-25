/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig, Narrative } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { KinloomApp } from '../KinloomApp.js';
import {
  buildNarrativeAudioDownload,
  createNarrativeAudioPlugin,
  extractAudioExtension,
  readNarrativeAudioMeta,
  resolveNarrativeAudioKind,
  resolveNarrativeAudioLabels,
  sanitizeAudioFilenameStem,
} from './narrativeAudioPlugin.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Audio Plugin Archive',
    familyName: 'Mercer Family',
    gedcomSourceName: 'AUDIO_PLUGIN_TEST',
  },
});

const narratedBio: Narrative = {
  id: 'nar_mercer_bio',
  slug: 'thomas-mercer-biography',
  kind: 'biography',
  subject_person_id: 'p_thomas',
  title: 'Miller and Surveyor on Mercer Creek',
  summary: 'From a 1774 gristmill patent to an 1811 probate inventory.',
  body_md: 'Thomas Mercer settled on Mercer Creek before 1774.',
  date_edtf: '1742/1811',
  person_ids: ['p_thomas'],
  place_ids: [],
  event_ids: [],
  source_ids: [],
  extensions: {
    narrative_audio: {
      file: '/media/audio/thomas-mercer.mp3',
      duration_seconds: 342,
      editor_notes_start_seconds: 274,
      story_voice: 'Charon',
      notes_voice: 'Kore',
    },
  },
};

const plainBio: Narrative = {
  id: 'nar_hannah_bio',
  slug: 'hannah-mercer-biography',
  kind: 'biography',
  subject_person_id: 'p_hannah',
  title: 'Hannah Caldwell Mercer',
  body_md: 'Hannah managed the Mercer household after 1811.',
  person_ids: ['p_hannah'],
  place_ids: [],
  event_ids: [],
  source_ids: [],
};

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_thomas',
      slug: 'thomas-mercer',
      full_name: 'Thomas Mercer',
      given_name: 'Thomas',
      surname: 'Mercer',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1742',
      death_edtf: '1811',
      portrait_url: null,
    },
    {
      id: 'p_hannah',
      slug: 'hannah-mercer',
      full_name: 'Hannah Caldwell Mercer',
      given_name: 'Hannah',
      surname: 'Mercer',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1748',
      death_edtf: '1824',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [narratedBio, plainBio],
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('createNarrativeAudioPlugin (Idea 1 + Idea 4)', () => {
  it('validates narrative_audio metadata cleanly', () => {
    expect(readNarrativeAudioMeta(narratedBio)).toEqual({
      file: '/media/audio/thomas-mercer.mp3',
      duration_seconds: 342,
      editor_notes_start_seconds: 274,
      story_voice: 'Charon',
      notes_voice: 'Kore',
    });
    expect(readNarrativeAudioMeta(plainBio)).toBeNull();
  });

  it('mounts inline margin bar on PersonPage and persists dock across route navigation', async () => {
    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/person/thomas-mercer']}
        />
      );
    });

    await waitForCondition(
      () => container.querySelector('[data-testid="narrative-audio-margin-bar"]') !== null
    );

    const marginBar = container.querySelector('[data-testid="narrative-audio-margin-bar"]');
    expect(marginBar).not.toBeNull();
    expect(marginBar?.textContent).toContain('Listen to Biography');
    expect(marginBar?.textContent).not.toContain('Charon');
    expect(marginBar?.textContent).toContain("Editor's notes 4:34");

    const downloadLink = marginBar?.querySelector<HTMLAnchorElement>(
      '[data-testid="narrative-audio-download-link"]'
    );
    expect(downloadLink?.getAttribute('href')).toBe(
      '/media/audio/thomas-mercer.mp3?download=1&filename=thomas-mercer-biography.mp3'
    );
    expect(downloadLink?.getAttribute('download')).toBe('thomas-mercer-biography.mp3');
    expect(downloadLink?.getAttribute('aria-label')).toBe(
      'Download MP3 for Miller and Surveyor on Mercer Creek'
    );
    expect(downloadLink?.textContent).toBe('Download MP3');
    expect(downloadLink?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

    expect(container.querySelector('[data-testid="narrative-audio-dock"]')).toBeNull();

    const playBtn = marginBar?.querySelector<HTMLButtonElement>('.narrative-audio-play-btn');
    expect(playBtn).not.toBeNull();
    expect(playBtn?.querySelector('polygon')?.getAttribute('points')).toBe('5,2.8 14,8 5,13.2');
    await act(async () => {
      playBtn?.click();
    });

    const dock = container.querySelector('[data-testid="narrative-audio-dock"]');
    expect(dock).not.toBeNull();
    expect(dock?.textContent).toContain('Thomas Mercer');
    expect(dock?.textContent).toContain('Miller and Surveyor on Mercer Creek');
    expect(dock?.textContent).toContain('Biography Narration');
    expect(dock?.textContent).not.toContain('Charon');

    const dockDownloadLink = dock?.querySelector<HTMLAnchorElement>(
      '[data-testid="narrative-audio-dock-download-link"]'
    );
    expect(dockDownloadLink?.getAttribute('href')).toBe(
      '/media/audio/thomas-mercer.mp3?download=1&filename=thomas-mercer-biography.mp3'
    );
    expect(dockDownloadLink?.getAttribute('download')).toBe('thomas-mercer-biography.mp3');
    expect(dockDownloadLink?.getAttribute('aria-label')).toBe(
      'Download MP3 for Miller and Surveyor on Mercer Creek'
    );

    const jumpBtn = marginBar?.querySelector<HTMLButtonElement>('.narrative-audio-jump-btn');
    await act(async () => {
      jumpBtn?.click();
    });
    expect(marginBar?.textContent).toContain("Editor's Notes");
    expect(marginBar?.textContent).not.toContain('Kore');
    expect(dock?.textContent).toContain("Editor's Notes");
    expect(dock?.textContent).not.toContain('Kore');

    const speedBtn = marginBar?.querySelector<HTMLButtonElement>('.narrative-audio-pill');
    await act(async () => {
      speedBtn?.click();
    });
    expect(speedBtn?.textContent).toBe('1.25×');
    expect(dock?.textContent).toContain('1.25×');

    const placesLink = [...container.querySelectorAll<HTMLAnchorElement>('.nav-links a')].find(
      (a) => a.getAttribute('href') === '/places'
    );
    expect(placesLink).not.toBeNull();
    await act(async () => {
      placesLink?.click();
    });
    await waitForCondition(
      () =>
        container.querySelector('[data-testid="narrative-audio-margin-bar"]') === null &&
        container.querySelector('.archive-loading-shell') === null
    );
    expect(container.querySelector('[data-testid="narrative-audio-margin-bar"]')).toBeNull();
    expect(container.querySelector('[data-testid="narrative-audio-dock"]')).not.toBeNull();

    const dismissBtn = container.querySelector<HTMLButtonElement>('.narrative-audio-dock-dismiss');
    await act(async () => {
      dismissBtn?.click();
    });
    expect(container.querySelector('[data-testid="narrative-audio-dock"]')).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('omits the margin bar for biographies without narrative_audio extensions', async () => {
    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/person/hannah-mercer']}
        />
      );
    });

    await waitForCondition(
      () =>
        container.querySelector('.archive-loading-shell') === null &&
        (container.textContent?.includes('Hannah Caldwell Mercer') ?? false)
    );

    expect(container.textContent).toContain('Hannah Caldwell Mercer');
    expect(container.querySelector('[data-testid="narrative-audio-margin-bar"]')).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders kind-specific labels, optical play/pause SVGs, off-axis pointer scrubbers, and surfaces audio onError alerts', async () => {
    const familyStory: Narrative = {
      id: 'nar_story',
      slug: 'mercer-creek-flood',
      kind: 'family_story',
      title: 'The 1798 Creek Flood',
      body_md: 'Shared story of the Mercer household.',
      person_ids: ['p_thomas', 'p_hannah'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        narrative_audio: {
          file: '/media/audio/flood-story.mp3',
          duration_seconds: 180,
          editor_notes_start_seconds: 120,
          story_voice: 'Aoede',
          notes_voice: 'Kore',
        },
      },
    };
    const researchNote: Narrative = {
      id: 'nar_note',
      slug: 'mercer-deed-proof',
      kind: 'research_note',
      title: 'Proof Summary for 1774 Patent',
      body_md: 'Deed analysis.',
      person_ids: ['p_thomas'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        narrative_audio: {
          file: '/media/audio/deed-proof.mp3',
          duration_seconds: 95,
          story_voice: 'Charon',
        },
      },
    };
    const customLabelMemoir: Narrative = {
      id: 'nar_memoir',
      slug: 'hannah-memoir',
      kind: 'memoir',
      title: 'Winter Journals',
      body_md: 'Memoir excerpt.',
      person_ids: ['p_thomas'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        narrative_audio: {
          file: '/media/audio/memoir.mp3',
          duration_seconds: 120,
          story_voice: 'Leda',
          label: 'Proof Summary',
        },
      },
    };

    expect(resolveNarrativeAudioKind({ ...plainBio, kind: undefined }, testBundle.people[1])).toBe(
      'biography'
    );
    expect(
      resolveNarrativeAudioKind(
        { ...familyStory, kind: undefined, subject_person_id: undefined },
        testBundle.people[0]
      )
    ).toBe('family_story');
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'biography' })).toEqual({
      marginLabel: 'Listen to Biography',
      dockLabel: 'Biography Narration',
      returnLabel: '↩ Biography',
    });
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'family_story' })).toEqual({
      marginLabel: 'Listen to Story',
      dockLabel: 'Story Narration',
      returnLabel: '↩ Story',
    });
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'research_note' })).toEqual({
      marginLabel: 'Listen to Research Note',
      dockLabel: 'Research Note Narration',
      returnLabel: '↩ Note',
    });
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'memoir' })).toEqual({
      marginLabel: 'Listen to Memoir',
      dockLabel: 'Memoir Narration',
      returnLabel: '↩ Memoir',
    });
    expect(resolveNarrativeAudioLabels({ narrativeKind: 'memoir', customLabel: 'Proof Summary' })).toEqual({
      marginLabel: 'Listen to Proof Summary',
      dockLabel: 'Proof Summary Narration',
      returnLabel: '↩ Proof Summary',
    });
    expect(readNarrativeAudioMeta(customLabelMemoir)?.label).toBe('Proof Summary');

    const { bundle: multiKindBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [
        {
          id: 'p_thomas',
          slug: 'thomas-mercer',
          full_name: 'Thomas Mercer',
          given_name: 'Thomas',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1742',
          death_edtf: '1811',
          portrait_url: null,
        },
        {
          id: 'p_hannah',
          slug: 'hannah-mercer',
          full_name: 'Hannah Caldwell Mercer',
          given_name: 'Hannah',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1748',
          death_edtf: '1824',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [narratedBio, familyStory, researchNote, customLabelMemoir],
    });

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={multiKindBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/person/thomas-mercer']}
        />
      );
    });

    await waitForCondition(
      () => container.querySelectorAll('[data-testid="narrative-audio-margin-bar"]').length >= 4
    );

    const bars = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid="narrative-audio-margin-bar"]')
    );
    const barTexts = bars.map((b) => b.textContent ?? '');
    expect(barTexts.some((t) => t.includes('Listen to Biography') && !t.includes('Charon'))).toBe(true);
    expect(barTexts.some((t) => t.includes('Listen to Story') && !t.includes('Aoede'))).toBe(true);
    expect(barTexts.some((t) => t.includes('Listen to Research Note') && !t.includes('Charon'))).toBe(true);
    expect(barTexts.some((t) => t.includes('Listen to Proof Summary') && !t.includes('Leda'))).toBe(true);

    const storyBar = bars.find((b) => (b.textContent ?? '').includes('Listen to Story'));
    const storyPlayBtn = storyBar?.querySelector<HTMLButtonElement>('.narrative-audio-play-btn');
    await act(async () => {
      storyPlayBtn?.click();
    });
    const dock = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
    expect(dock?.textContent).toContain('Story Narration');
    expect(dock?.textContent).not.toContain('Aoede');
    expect(storyPlayBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(storyPlayBtn?.querySelector('[data-icon="pause"]')).not.toBeNull();

    // Simulate audio load failure (<audio onError>) -> resets isPlaying=false and shows role="alert" in bar and dock
    const audioEl = container.querySelector<HTMLAudioElement>('audio');
    expect(audioEl).not.toBeNull();
    await act(async () => {
      audioEl?.dispatchEvent(new Event('error'));
    });
    expect(storyPlayBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(storyPlayBtn?.querySelector('[data-icon="play"]')).not.toBeNull();
    const inlineAlert = storyBar?.querySelector('[data-testid="narrative-audio-error"]');
    expect(inlineAlert?.getAttribute('role')).toBe('alert');
    expect(inlineAlert?.textContent).toContain('Audio narration could not be loaded');
    const dockAlert = dock?.querySelector('[data-testid="narrative-audio-dock-error"]');
    expect(dockAlert?.getAttribute('role')).toBe('alert');

    // Retrying playback clears the error state
    await act(async () => {
      storyPlayBtn?.click();
    });
    expect(storyBar?.querySelector('[data-testid="narrative-audio-error"]')).toBeNull();
    expect(dock?.querySelector('[data-testid="narrative-audio-dock-error"]')).toBeNull();

    if (audioEl) {
      Object.defineProperty(audioEl, 'duration', { configurable: true, value: 185 });
      Object.defineProperty(audioEl, 'currentTime', { configurable: true, writable: true, value: 42 });
      await act(async () => {
        audioEl.dispatchEvent(new Event('loadedmetadata'));
        audioEl.dispatchEvent(new Event('canplay'));
        audioEl.dispatchEvent(new Event('timeupdate'));
      });

      // Off-axis pointer-capture scrubbing on Margin Bar & Dock progress bar
      const marginScrubWrap = storyBar?.querySelector<HTMLElement>('.narrative-audio-scrub-wrap');
      if (marginScrubWrap) {
        vi.spyOn(marginScrubWrap, 'getBoundingClientRect').mockReturnValue({
          left: 0,
          top: 0,
          width: 185,
          height: 44,
          right: 185,
          bottom: 44,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        const captured = new Set<number>();
        marginScrubWrap.setPointerCapture = (id: number) => captured.add(id);
        marginScrubWrap.hasPointerCapture = (id: number) => captured.has(id);
        marginScrubWrap.releasePointerCapture = (id: number) => captured.delete(id);

        await act(async () => {
          marginScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 4,
              pointerType: 'mouse',
              button: 2,
              clientX: 90,
            })
          );
          marginScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 5,
              pointerType: 'touch',
              button: 0,
              clientX: 60,
            })
          );
          marginScrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 5,
              pointerType: 'touch',
              clientX: 130,
              clientY: -120,
            })
          );
          marginScrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 99,
              clientX: 10,
            })
          );
          marginScrubWrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 5 }));
          marginScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 6, button: 0, clientX: 80 })
          );
          marginScrubWrap.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 6 }));
        });
        expect(audioEl.currentTime).toBe(80);
        const marginRange = marginScrubWrap.querySelector<HTMLInputElement>('input[type="range"]');
        expect(marginRange?.getAttribute('aria-valuetext')).toBe(
          '1 minute 20 seconds of 3 minutes 5 seconds'
        );
      }

      const dockScrubWrap = dock?.querySelector<HTMLElement>('.narrative-audio-dock-progress-wrap');
      if (dockScrubWrap) {
        vi.spyOn(dockScrubWrap, 'getBoundingClientRect').mockReturnValue({
          left: 0,
          top: 0,
          width: 185,
          height: 24,
          right: 185,
          bottom: 24,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        const dockCaptured = new Set<number>();
        dockScrubWrap.setPointerCapture = (id: number) => dockCaptured.add(id);
        dockScrubWrap.hasPointerCapture = (id: number) => dockCaptured.has(id);
        dockScrubWrap.releasePointerCapture = (id: number) => dockCaptured.delete(id);

        await act(async () => {
          dockScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 8,
              pointerType: 'mouse',
              button: 2,
              clientX: 50,
            })
          );
          dockScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', {
              bubbles: true,
              pointerId: 9,
              pointerType: 'touch',
              button: 0,
              clientX: 50,
            })
          );
          dockScrubWrap.dispatchEvent(
            new PointerEvent('pointermove', {
              bubbles: true,
              pointerId: 9,
              clientX: 140,
              clientY: -200,
            })
          );
          dockScrubWrap.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9 }));
          dockScrubWrap.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, pointerId: 10, button: 0, clientX: 95 })
          );
          dockScrubWrap.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 10 }));
        });
        expect(audioEl.currentTime).toBe(95);

        const dockRange = dockScrubWrap.querySelector<HTMLInputElement>('input[type="range"]');
        if (dockRange) {
          expect(dockRange.getAttribute('aria-valuetext')).toBe('1 minute 35 seconds of 3 minutes 5 seconds');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          await act(async () => {
            setter?.call(dockRange, '35');
            dockRange.dispatchEvent(new Event('change', { bubbles: true }));
          });
          expect(audioEl.currentTime).toBe(35);
          expect(dockRange.getAttribute('aria-valuetext')).toBe('35 seconds of 3 minutes 5 seconds');
        }
      }

      const dockPlayBtn = dock?.querySelector<HTMLButtonElement>('.narrative-audio-dock-play');
      const dockSkipBtns = Array.from(
        dock?.querySelectorAll<HTMLButtonElement>('.narrative-audio-skip-btn') ?? []
      );
      expect(dockSkipBtns).toHaveLength(2);
      await act(async () => {
        dockSkipBtns[0]?.click();
        dockSkipBtns[1]?.click();
        dockPlayBtn?.click();
        dockPlayBtn?.click();
      });
      await act(async () => {
        audioEl.dispatchEvent(new Event('ended'));
      });
      expect(storyPlayBtn?.getAttribute('aria-pressed')).toBe('false');
    }

    const bioBar = bars.find((b) => (b.textContent ?? '').includes('Listen to Biography'));
    const bioJumpBtn = bioBar?.querySelector<HTMLButtonElement>('.narrative-audio-jump-btn');
    await act(async () => {
      bioJumpBtn?.click();
    });
    expect(dock?.textContent).toContain("Editor's Notes");
    expect(dock?.textContent).not.toContain('Kore');
    const bioRange = bioBar?.querySelector<HTMLInputElement>('input[type="range"]');
    const dockNotesRange = dock?.querySelector<HTMLInputElement>('input[type="range"]');
    expect(bioRange?.getAttribute('aria-valuetext')).toContain("Editor's notes");
    expect(dockNotesRange?.getAttribute('aria-valuetext')).toContain("Editor's notes");

    vi.restoreAllMocks();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('builds deterministic download filenames, preserves extensions, and scopes ?download=1 strictly to /media/ URLs', () => {
    expect(
      buildNarrativeAudioDownload({
        src: '/media/audio/thomas-mercer.mp3',
        narrativeSlug: 'thomas-mercer-biography',
        narrativeTitle: 'Miller and Surveyor on Mercer Creek',
        narrativeKind: 'biography',
        personSlug: 'thomas-mercer',
      })
    ).toEqual({
      href: '/media/audio/thomas-mercer.mp3?download=1&filename=thomas-mercer-biography.mp3',
      filename: 'thomas-mercer-biography.mp3',
      extension: 'mp3',
      formatLabel: 'MP3',
    });

    expect(
      buildNarrativeAudioDownload({
        src: '/media/audio/thomas-mercer.wav?v=2#t=10',
        narrativeSlug: null,
        narrativeTitle: 'Miller and Surveyor',
        narrativeKind: 'biography',
        personSlug: 'thomas-mercer',
      })
    ).toEqual({
      href: '/media/audio/thomas-mercer.wav?v=2&download=1&filename=thomas-mercer-biography.wav#t=10',
      filename: 'thomas-mercer-biography.wav',
      extension: 'wav',
      formatLabel: 'WAV',
    });

    expect(
      buildNarrativeAudioDownload({
        src: 'https://archive.example.test/media/abc123.ogg',
        narrativeSlug: null,
        narrativeTitle: 'Biography',
        narrativeKind: 'biography',
        personSlug: 'thomas-mercer-biography',
      })
    ).toEqual({
      href: 'https://archive.example.test/media/abc123.ogg?download=1&filename=thomas-mercer-biography.ogg',
      filename: 'thomas-mercer-biography.ogg',
      extension: 'ogg',
      formatLabel: 'OGG',
    });

    expect(
      buildNarrativeAudioDownload({
        src: '/demo/audio/mercer-creek.m4a',
        narrativeSlug: null,
        narrativeTitle: 'Éclair & Creek: 1798 Flood!',
        narrativeKind: 'family_story',
        personSlug: 'thomas-mercer',
      })
    ).toEqual({
      href: '/demo/audio/mercer-creek.m4a',
      filename: 'eclair-creek-1798-flood.m4a',
      extension: 'm4a',
      formatLabel: 'M4A',
    });

    expect(
      buildNarrativeAudioDownload({
        src: 'https://cdn.example.test/static/story.mp3',
        narrativeSlug: 'creek-story',
        narrativeTitle: 'Creek Story',
        narrativeKind: 'family_story',
      }).href
    ).toBe('https://cdn.example.test/static/story.mp3');

    expect(
      buildNarrativeAudioDownload({
        src: 'data:audio/mpeg;base64,AA==',
        narrativeSlug: null,
        narrativeTitle: '!!!',
        narrativeKind: 'family_story',
        personSlug: 'hannah-mercer',
      })
    ).toEqual({
      href: 'data:audio/mpeg;base64,AA==',
      filename: 'hannah-mercer.mp3',
      extension: 'mp3',
      formatLabel: 'MP3',
    });

    expect(
      buildNarrativeAudioDownload({
        src: '',
        narrativeSlug: '',
        narrativeTitle: '   ',
        narrativeKind: 'memoir',
        personSlug: null,
      })
    ).toEqual({
      href: '',
      filename: 'narrative-audio.mp3',
      extension: 'mp3',
      formatLabel: 'MP3',
    });

    expect(extractAudioExtension('/media/audio/unknown.bin')).toBe('mp3');
    expect(extractAudioExtension('/media/audio/noext')).toBe('mp3');
    expect(sanitizeAudioFilenameStem('a'.repeat(120))).toBe('a'.repeat(80));
    expect(sanitizeAudioFilenameStem(undefined)).toBe('');
  });

  it('renders format-aware download links for both family stories and static demo tracks with mobile-safe CSS rules', async () => {
    const wavStory: Narrative = {
      id: 'nar_wav_story',
      slug: 'mercer-mill-flood',
      kind: 'family_story',
      title: 'The Mercer Mill Flood',
      body_md: 'Shared story of the mill flood.',
      person_ids: ['p_thomas', 'p_hannah'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        narrative_audio: {
          file: '/media/audio/mill-flood.wav',
          duration_seconds: 120,
          story_voice: 'Aoede',
        },
      },
    };
    const staticDemoBio: Narrative = {
      id: 'nar_static_bio',
      slug: 'thomas-mercer-static',
      kind: 'biography',
      subject_person_id: 'p_thomas',
      title: 'Static Demo Recording',
      body_md: 'Static demo audio track.',
      person_ids: ['p_thomas'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      extensions: {
        narrative_audio: {
          file: '/audio/thomas-mercer-demo.m4a',
          duration_seconds: 90,
          story_voice: 'Charon',
        },
      },
    };

    const { bundle: downloadBundle } = compileArchive({
      siteConfig,
      mode: 'public',
      people: [
        {
          id: 'p_thomas',
          slug: 'thomas-mercer',
          full_name: 'Thomas Mercer',
          given_name: 'Thomas',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1742',
          death_edtf: '1811',
          portrait_url: null,
        },
        {
          id: 'p_hannah',
          slug: 'hannah-mercer',
          full_name: 'Hannah Caldwell Mercer',
          given_name: 'Hannah',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1748',
          death_edtf: '1824',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [staticDemoBio, wavStory],
    });

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={downloadBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[plugin]}
          initialEntries={['/person/thomas-mercer']}
        />
      );
    });

    await waitForCondition(
      () => container.querySelectorAll('[data-testid="narrative-audio-download-link"]').length >= 2
    );

    const downloadLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('[data-testid="narrative-audio-download-link"]')
    );
    const staticLink = downloadLinks.find((a) => a.getAttribute('download') === 'thomas-mercer-static.m4a');
    expect(staticLink?.getAttribute('href')).toBe('/audio/thomas-mercer-demo.m4a');
    expect(staticLink?.getAttribute('aria-label')).toBe('Download M4A for Static Demo Recording');
    expect(staticLink?.textContent).toBe('Download M4A');

    const wavLink = downloadLinks.find((a) => a.getAttribute('download') === 'mercer-mill-flood.wav');
    expect(wavLink?.getAttribute('href')).toBe(
      '/media/audio/mill-flood.wav?download=1&filename=mercer-mill-flood.wav'
    );
    expect(wavLink?.getAttribute('aria-label')).toBe('Download WAV for The Mercer Mill Flood');
    expect(wavLink?.textContent).toBe('Download WAV');

    const pluginsDir = dirname(fileURLToPath(import.meta.url));
    const cssPath = resolve(pluginsDir, 'narrativeAudioPlugin.module.css');
    const css = readFileSync(cssPath, 'utf8');
    const mediaCss = readFileSync(resolve(pluginsDir, '../components/mediaDownload.module.css'), 'utf8');
    expect(css).toContain('flex-wrap: wrap;');
    expect(mediaCss).toContain('@media (pointer: coarse), (max-width: 768px)');
    expect(css).toContain('.narrative-audio-dock-download');
    expect(css).toMatch(/\.narrative-audio-bar-top\s*\{[^}]*flex-wrap:\s*wrap;/);
    expect(mediaCss).toMatch(/\.narrative-audio-pill\s*\{[^}]*flex-shrink:\s*0;/);

    const max480Start = css.indexOf('@media (max-width: 480px)');
    const max420Start = css.indexOf('@media (max-width: 420px)');
    const reducedMotionStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(max480Start).toBeGreaterThan(-1);
    expect(max420Start).toBeGreaterThan(max480Start);
    expect(reducedMotionStart).toBeGreaterThan(max420Start);

    const max480Block = css.slice(max480Start, max420Start);
    expect(max480Block).toContain('.narrative-audio-voice-label');
    expect(max480Block).toContain('white-space: normal;');

    const max420Block = css.slice(max420Start, reducedMotionStart);
    expect(max420Block).not.toContain('flex-wrap: nowrap');

    const mediaMax420Start = mediaCss.indexOf('@media (max-width: 420px)');
    const mediaCoarseStart = mediaCss.indexOf('@media (pointer: coarse)');
    expect(mediaMax420Start).toBeGreaterThan(-1);
    expect(mediaCoarseStart).toBeGreaterThan(mediaMax420Start);
    expect(mediaCss.slice(mediaMax420Start, mediaCoarseStart)).not.toContain('flex-wrap: nowrap');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('defines WCAG 2.2 AA focus-visible, chrome-bar contrast, and scroll-padding-bottom CSS rules', () => {
    const pluginsDir = dirname(fileURLToPath(import.meta.url));
    const dockCss = readFileSync(resolve(pluginsDir, 'narrativeAudioPlugin.module.css'), 'utf8');
    const overlaysCss = readFileSync(resolve(pluginsDir, '../styles/Overlays.module.css'), 'utf8');
    const baseCss = readFileSync(resolve(pluginsDir, '../styles/base.css'), 'utf8');

    // SC 2.4.7: Dock seek bar focus-visible indicator
    expect(dockCss).toMatch(
      /\.narrative-audio-dock-progress-wrap:has\(\.narrative-audio-scrub-input:focus-visible\)\s*\{[^}]*outline:\s*2px solid var\(--text-chrome-bar\);[^}]*outline-offset:\s*-2px;/
    );

    // SC 1.4.3: Dark-mode readable dock error text using --text-chrome-bar
    expect(dockCss).toMatch(/\.narrative-audio-dock-error\s*\{[^}]*color:\s*var\(--text-chrome-bar\);/);
    expect(dockCss).not.toMatch(/\.narrative-audio-dock-error\s*\{[^}]*color:\s*var\(--text-inverse\);/);

    // SC 1.4.11: High-contrast chrome focus ring on dock link + unclipped title buffer
    expect(dockCss).toMatch(
      /\.narrative-audio-dock-link:focus-visible[\s\S]*?outline:\s*2px solid var\(--text-chrome-bar\);[^}]*outline-offset:\s*2px;/
    );
    expect(dockCss).toMatch(/\.narrative-audio-dock-title\s*\{[^}]*padding:\s*4px;[^}]*margin:\s*-4px;/);

    // SC 1.4.11: High-contrast chrome focus ring on scan-lightbox-header controls
    expect(overlaysCss).toMatch(
      /\.scan-lightbox-header :is\(button, a, \[tabindex\]\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--text-chrome-bar\);[^}]*outline-offset:\s*2px;/
    );

    // SC 2.4.11: Viewport scroll-padding-bottom bound to --audio-dock-clearance
    expect(baseCss).toMatch(/html\s*\{[^}]*scroll-padding-bottom:\s*var\(--audio-dock-clearance,\s*0px\);/);
  });

  it('syncs --audio-dock-clearance on documentElement with dock lifecycle and ResizeObserver', async () => {
    const rootEl = document.documentElement;
    rootEl.style.removeProperty('--audio-dock-clearance');

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    const originalResizeObserver = globalThis.ResizeObserver;
    const originalMatchMedia = window.matchMedia;

    try {
      // 1. Fallback clearance when ResizeObserver is unavailable (desktop & mobile)
      Reflect.deleteProperty(globalThis, 'ResizeObserver');

      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            plugins={[plugin]}
            initialEntries={['/person/thomas-mercer']}
          />
        );
      });

      await waitForCondition(
        () => container.querySelector('[data-testid="narrative-audio-margin-bar"]') !== null
      );
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('');

      const playBtn = container.querySelector<HTMLButtonElement>('.narrative-audio-play-btn');
      await act(async () => {
        playBtn?.click();
      });
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('68px');

      const dismissBtn = container.querySelector<HTMLButtonElement>('.narrative-audio-dock-dismiss');
      await act(async () => {
        dismissBtn?.click();
      });
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('');

      // Mobile fallback clearance
      window.matchMedia = vi.fn().mockReturnValue({
        matches: true,
        media: '(max-width: 768px)',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      });

      await act(async () => {
        playBtn?.click();
      });
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe(
        'calc(104px + env(safe-area-inset-bottom, 0px))'
      );

      const mobileDismissBtn = container.querySelector<HTMLButtonElement>('.narrative-audio-dock-dismiss');
      await act(async () => {
        mobileDismissBtn?.click();
      });
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('');

      // 2. Live ResizeObserver height + 12px buffer and cleanup on unmount
      let observedCallback: ResizeObserverCallback | null = null;
      const disconnectSpy = vi.fn();
      const observeSpy = vi.fn();

      class MockResizeObserver {
        constructor(cb: ResizeObserverCallback) {
          observedCallback = cb;
        }
        observe = observeSpy;
        unobserve = vi.fn();
        disconnect = disconnectSpy;
      }

      globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

      await act(async () => {
        playBtn?.click();
      });
      expect(observeSpy).toHaveBeenCalledTimes(1);

      const dockEl = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
      expect(dockEl).not.toBeNull();
      await act(async () => {
        observedCallback?.(
          [
            {
              target: dockEl as Element,
              borderBoxSize: [{ blockSize: 73.2, inlineSize: 1200 }],
              contentRect: { height: 73.2 } as DOMRectReadOnly,
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver
        );
      });
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('86px');

      act(() => {
        root.unmount();
      });
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(rootEl.style.getPropertyValue('--audio-dock-clearance')).toBe('');
    } finally {
      if (originalResizeObserver === undefined) {
        Reflect.deleteProperty(globalThis, 'ResizeObserver');
      } else {
        globalThis.ResizeObserver = originalResizeObserver;
      }
      window.matchMedia = originalMatchMedia;
      rootEl.style.removeProperty('--audio-dock-clearance');
      container.remove();
    }
  });

  it('shares timestamped episode links from MarginBarControls and DockPlaybackControls and hydrates ?audio= and ?t= on route load', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      // 1. Hydrate ?audio=thomas-mercer-biography&t=135 on route load: cues track at 135s without auto-playing
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            plugins={[plugin]}
            initialEntries={['/person/thomas-mercer?audio=thomas-mercer-biography&t=135']}
          />
        );
      });

      await waitForCondition(() => container.querySelector('[data-testid="narrative-audio-dock"]') !== null);
      const dockEl = container.querySelector<HTMLElement>('[data-testid="narrative-audio-dock"]');
      expect(dockEl?.textContent).toContain('2:15');
      const dockPlayBtn = dockEl?.querySelector<HTMLButtonElement>('.narrative-audio-dock-play');
      expect(dockPlayBtn?.getAttribute('aria-pressed')).toBe('false');

      // 2. Clicking share in MarginBarControls opens ShareInviteModal with ?audio=thomas-mercer-biography&t=135
      const marginShareBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="narrative-audio-share-btn"]'
      );
      expect(marginShareBtn).not.toBeNull();
      await act(async () => {
        marginShareBtn?.click();
      });
      await waitForCondition(() => document.querySelector('[data-testid="share-invite-modal"]') !== null);
      const marginModal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(marginModal?.querySelector('[data-testid="share-audio-preview"]')).not.toBeNull();
      expect(
        marginModal?.querySelector<HTMLInputElement>('[data-testid="share-audio-timestamp-toggle"]')?.checked
      ).toBe(true);
      const marginCopyBtn = marginModal?.querySelector<HTMLButtonElement>(
        '[data-testid="share-copy-link-btn"]'
      );
      await act(async () => {
        marginCopyBtn?.click();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const marginUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(marginUrl).toContain('audio=thomas-mercer-biography');
      expect(marginUrl).toContain('t=135');
      expect(marginUrl).not.toContain('token=');
      await act(async () => {
        marginModal?.querySelector<HTMLButtonElement>('button[aria-label="Close share dialog"]')?.click();
      });

      // 3. Clicking share in DockPlaybackControls opens ShareInviteModal with ?audio=thomas-mercer-biography&t=135
      const dockShareBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="narrative-audio-dock-share-btn"]'
      );
      expect(dockShareBtn).not.toBeNull();
      await act(async () => {
        dockShareBtn?.click();
      });
      await waitForCondition(() => document.querySelector('[data-testid="share-invite-modal"]') !== null);
      const dockModal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      const dockCopyBtn = dockModal?.querySelector<HTMLButtonElement>('[data-testid="share-copy-link-btn"]');
      await act(async () => {
        dockCopyBtn?.click();
      });
      expect(writeText).toHaveBeenCalledTimes(2);
      const dockUrl = String(writeText.mock.calls[1]?.[0] ?? '');
      expect(dockUrl).toContain('audio=thomas-mercer-biography');
      expect(dockUrl).toContain('t=135');
      expect(dockUrl).not.toContain('token=');
      await act(async () => {
        dockModal?.querySelector<HTMLButtonElement>('button[aria-label="Close share dialog"]')?.click();
      });

      // 4. NotAllowedError from audio.play() resets playing state cleanly without showing playback error
      const audioEl = container.querySelector<HTMLAudioElement>('audio');
      expect(audioEl).not.toBeNull();
      const notAllowed = new Error('Autoplay blocked');
      notAllowed.name = 'NotAllowedError';
      if (audioEl) {
        audioEl.play = vi.fn().mockRejectedValue(notAllowed);
      }
      await act(async () => {
        dockPlayBtn?.click();
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="narrative-audio-dock-error"]')).toBeNull();
      expect(dockPlayBtn?.getAttribute('aria-pressed')).toBe('false');
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('ignores invalid ?audio= parameters silently without opening the dock or showing errors', async () => {
    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            plugins={[plugin]}
            initialEntries={['/person/thomas-mercer?audio=nonexistent-slug&t=notanumber']}
          />
        );
      });

      await waitForCondition(
        () => container.querySelector('[data-testid="narrative-audio-margin-bar"]') !== null
      );
      expect(container.querySelector('[data-testid="narrative-audio-dock"]')).toBeNull();
      expect(container.querySelector('[data-testid="narrative-audio-error"]')).toBeNull();
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('omits compact-hidden dock Share and Podcast buttons when viewport matches <= 480px', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('480px') || query.includes('768px'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            plugins={[plugin]}
            initialEntries={['/person/thomas-mercer?audio=thomas-mercer-biography&t=12']}
          />
        );
      });

      await waitForCondition(() => container.querySelector('[data-testid="narrative-audio-dock"]') !== null);
      expect(container.querySelector('[data-testid="narrative-audio-dock-share-btn"]')).toBeNull();
      expect(container.querySelector('[data-testid="narrative-audio-dock-podcast-btn"]')).toBeNull();
      expect(container.querySelector('[data-testid="narrative-audio-share-btn"]')).not.toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
