import { type ArchiveBundle, type KinloomSiteConfig, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KinloomApp } from '../KinloomApp.js';
import { createNarrativeAudioPlugin } from '../plugins/narrativeAudioPlugin.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    subtitle: 'Narrated biographies and family stories',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
  },
});

const testBundle: ArchiveBundle = {
  meta: {
    generated_at: '2026-04-01T00:00:00Z',
    build_mode: 'public',
    counts: {
      people: 2,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
      media: 0,
      narratives: 2,
    },
  },
  people: [
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1875',
      death_edtf: '1952',
      birth_year: 1875,
      death_year: 1952,
      portrait_url: null,
      event_count: 0,
      is_living: false,
      lineage_group: 'alder',
      primary_place_id: null,
    },
    {
      id: 'per_living',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1992',
      death_edtf: '',
      birth_year: 1992,
      death_year: null,
      portrait_url: null,
      event_count: 0,
      is_living: true,
      lineage_group: 'alder',
      primary_place_id: null,
    },
  ],
  places: [],
  sources: [],
  events: [],
  media: [],
  residence_spans: [],
  place_ancestors: {},
  kinship: [],
  narratives: [
    {
      id: 'nar_clara_bio',
      slug: 'clara-alder-biography',
      title: 'Life of Clara Alder',
      kind: 'biography',
      subject_person_id: 'per_clara',
      person_ids: ['per_clara'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Clara Alder grew up in Oregon and taught music.',
      updated_at: '2026-03-10T10:00:00Z',
      extensions: {
        narrative_audio: {
          file: '/media/audio/clara.mp3',
          duration_seconds: 185,
          editor_notes_start_seconds: 140,
        },
      },
    },
    {
      id: 'nar_living_bio',
      slug: 'sidney-jones-story',
      title: 'Sidney Jones Private Story',
      kind: 'biography',
      subject_person_id: 'per_living',
      person_ids: ['per_living'],
      place_ids: [],
      event_ids: [],
      source_ids: [],
      body_md: 'Living person private narration.',
      updated_at: '2026-03-11T10:00:00Z',
      extensions: {
        narrative_audio: {
          file: '/media/audio/sidney.mp3',
          duration_seconds: 95,
        },
      },
    },
  ],
};

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

describe('PodcastPage (/podcast)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('lists eligible non-living episodes, supports playback, episode sharing, and opens SubscribePodcastModal', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const originalClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const plugin = createNarrativeAudioPlugin();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            plugins={[plugin]}
            initialEntries={['/podcast']}
          />
        );
      });

      await waitForCondition(
        () => container.querySelector('[data-testid="podcast-episode-clara-alder-biography"]') !== null
      );

      // Living-linked narrative must be strictly excluded
      expect(container.querySelector('[data-testid="podcast-episode-sidney-jones-story"]')).toBeNull();
      expect(container.textContent).not.toContain('Sidney Jones');
      expect(container.textContent).toContain('Life of Clara Alder');

      // Play episode starts playback in the persistent dock
      const playBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-play-clara-alder-biography"]'
      );
      expect(playBtn).not.toBeNull();
      await act(async () => {
        playBtn?.click();
      });
      await waitForCondition(() => container.querySelector('[data-testid="narrative-audio-dock"]') !== null);
      expect(playBtn?.getAttribute('aria-pressed')).toBe('true');

      // Share episode opens ShareInviteModal with episode preview and copies deep-link without ?token=
      const shareEpisodeBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-share-clara-alder-biography"]'
      );
      await act(async () => {
        shareEpisodeBtn?.click();
      });
      await waitForCondition(() => document.querySelector('[data-testid="share-invite-modal"]') !== null);
      const episodeModal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      expect(episodeModal?.querySelector('[data-testid="share-audio-preview"]')?.textContent).toContain(
        'Life of Clara Alder'
      );
      const copyEpisodeBtn = episodeModal?.querySelector<HTMLButtonElement>(
        '[data-testid="share-copy-link-btn"]'
      );
      await act(async () => {
        copyEpisodeBtn?.click();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      const episodeUrl = String(writeText.mock.calls[0]?.[0] ?? '');
      expect(episodeUrl).toContain('/person/clara-alder');
      expect(episodeUrl).toContain('audio=clara-alder-biography');
      expect(episodeUrl).not.toContain('token=');

      const closeEpisodeModalBtn = episodeModal?.querySelector<HTMLButtonElement>(
        'button[aria-label="Close share dialog"]'
      );
      await act(async () => {
        closeEpisodeModalBtn?.click();
      });
      expect(document.querySelector('[data-testid="share-invite-modal"]')).toBeNull();

      // Share Podcast Page opens ShareInviteModal for /podcast without any ?token=
      const sharePageBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-page-share-btn"]'
      );
      await act(async () => {
        sharePageBtn?.click();
      });
      await waitForCondition(() => document.querySelector('[data-testid="share-invite-modal"]') !== null);
      const podcastModal = document.querySelector<HTMLElement>('[data-testid="share-invite-modal"]');
      const copyPodcastBtn = podcastModal?.querySelector<HTMLButtonElement>(
        '[data-testid="share-copy-link-btn"]'
      );
      await act(async () => {
        copyPodcastBtn?.click();
      });
      expect(writeText).toHaveBeenCalledTimes(2);
      const podcastUrl = String(writeText.mock.calls[1]?.[0] ?? '');
      expect(podcastUrl).toMatch(/\/podcast$/);
      expect(podcastUrl).not.toContain('token=');

      const closePodcastModalBtn = podcastModal?.querySelector<HTMLButtonElement>(
        'button[aria-label="Close share dialog"]'
      );
      await act(async () => {
        closePodcastModalBtn?.click();
      });

      // Subscribe to Podcast opens SubscribePodcastModal
      const subscribeBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-page-subscribe-btn"]'
      );
      await act(async () => {
        subscribeBtn?.click();
      });
      await waitForCondition(
        () => document.querySelector('[data-testid="subscribe-podcast-modal"]') !== null
      );
      expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')).not.toBeNull();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: originalClipboard,
      });
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
