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
      expect(episodeModal?.querySelector('h2')?.textContent).toBe('Share episode');
      expect(episodeModal?.textContent).toContain('Send a direct link so family can listen to this episode.');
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

      const copyMessageBtn = Array.from(episodeModal?.querySelectorAll('button') ?? []).find((b) =>
        b.textContent?.includes('Copy Message')
      );
      await act(async () => {
        copyMessageBtn?.click();
        await Promise.resolve();
      });
      expect(episodeModal?.querySelector('[role="status"]')?.textContent).toContain('Message copied');

      const closeEpisodeModalBtn = episodeModal?.querySelector<HTMLButtonElement>(
        'button[aria-label="Close share dialog"]'
      );
      await act(async () => {
        closeEpisodeModalBtn?.click();
      });
      expect(document.querySelector('[data-testid="share-invite-modal"]')).toBeNull();

      // Duplicate page-level share button is omitted from the compact header
      expect(container.querySelector('[data-testid="podcast-page-share-btn"]')).toBeNull();

      // Subscribe button keeps compact visible text with accessible label and opens SubscribePodcastModal
      const subscribeBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-page-subscribe-btn"]'
      );
      expect(subscribeBtn?.textContent?.trim()).toBe('Subscribe');
      expect(subscribeBtn?.getAttribute('aria-label')).toBe('Subscribe to Podcast');
      await act(async () => {
        subscribeBtn?.click();
      });
      await waitForCondition(
        () => document.querySelector('[data-testid="subscribe-podcast-modal"]') !== null
      );
      expect(document.querySelector('[data-testid="subscribe-podcast-modal"]')).not.toBeNull();
      expect(container.textContent).toContain(
        '1 narrated narrative episode listed here (subscribe via RSS for all episodes, including documentaries).'
      );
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

  it('omits 0-episode count in header and wires Sign In to Subscribe for invite viewers on private archives', async () => {
    const emptyPrivateBundle: ArchiveBundle = {
      ...testBundle,
      meta: {
        ...testBundle.meta,
        build_mode: 'private',
      },
      narratives: [],
    };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <KinloomApp
            siteConfig={siteConfig}
            initialBundle={emptyPrivateBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            dataSource={{
              async loadArchive() {
                return { bundle: emptyPrivateBundle, etag: null, notModified: false };
              },
              async loadReadings() {
                return null;
              },
              getPodcastToken: vi.fn(),
            }}
            session={{
              authenticated: true,
              principal_kind: 'invite_viewer',
              inviteLabel: 'Reunion',
              role: 'viewer',
            }}
            initialEntries={['/podcast']}
          />
        );
      });

      expect(container.textContent).toContain('No narrated narrative episodes are available yet.');
      expect(container.textContent).not.toContain('0 narrated narrative');

      const subscribeBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-page-subscribe-btn"]'
      );
      await act(async () => {
        subscribeBtn?.click();
      });
      await waitForCondition(
        () => document.querySelector('[data-testid="podcast-signin-required"]') !== null
      );
      const signInBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="podcast-signin-required"] button'
      );
      expect(signInBtn?.textContent?.trim()).toBe('Sign In to Subscribe');
      await act(async () => {
        signInBtn?.click();
      });
      await waitForCondition(
        () => document.querySelector('dialog[aria-label="Sign in to family archive"]') !== null
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
