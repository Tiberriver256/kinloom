/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveDataSource,
  EntityPayload,
  KinloomSiteConfig,
  Person,
  Place,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHttpWikiDataSource } from '../adapters/httpWikiDataSource.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { PersonPage } from '../pages/PersonPage.js';
import { PlacePage } from '../pages/PlacePage.js';
import { ArchivalMarkdown } from './ArchivalMarkdown.js';
import { InlineEntityMention } from './InlineEntityMention.js';
import { PronunciationBadge } from './PronunciationBadge.js';
import { EntityEditDrawer } from './wiki/EntityEditDrawer.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Mercer Synthetic Archive',
    familyName: 'Mercer Family',
    gedcomSourceName: 'MERCER_TEST',
  },
});

function renderIntoDom(element: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function buildTestBundle(): ArchiveBundle {
  const { bundle } = compileArchive({
    siteConfig: TEST_SITE_CONFIG,
    mode: 'public',
    people: [
      {
        id: 'per_thomas',
        slug: 'thomas-mercer',
        full_name: 'Thomas Mercer',
        given_name: 'Thomas',
        surname: 'Mercer',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1842-05-10',
        death_edtf: '1911-08-19',
        portrait_url: null,
        pronunciation: {
          phonetic: 'MER-ser',
          ipa: '/ˈmɜːr.sər/',
          language: 'en-US',
          audio_url: '/audio/per_thomas.mp3',
          note: 'Stress on first syllable',
        },
      },
      {
        id: 'per_hannah',
        slug: 'hannah-mercer',
        full_name: 'Hannah Mercer',
        given_name: 'Hannah',
        surname: 'Mercer',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1846-09-02',
        death_edtf: '1920-01-15',
        portrait_url: null,
        pronunciation: {
          phonetic: 'HAN-uh MER-ser',
          language: 'en-US',
          audio_url: '/audio/per_hannah.mp3',
        },
      },
      {
        id: 'per_living',
        slug: 'living-relative',
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'descendant',
        birth_edtf: '',
        death_edtf: '',
        portrait_url: null,
      },
    ],
    places: [
      {
        id: 'plc_leiden',
        slug: 'leiden',
        name: 'Leiden',
        full_name: 'Leiden, South Holland',
        place_type: 'town',
        parent_id: null,
        lat: 52.16,
        lng: 4.49,
        pronunciation: {
          phonetic: 'LAY-den',
          ipa: '/ˈlɛi.də(n)/',
          language: 'nl',
          audio_url: '/audio/plc_leiden.mp3',
        },
      },
      {
        id: 'plc_oxford_twp',
        slug: 'oxford-township',
        name: 'Oxford Township',
        full_name: 'Oxford Township, Massachusetts',
        place_type: 'county',
        parent_id: null,
        lat: 42.12,
        lng: -71.86,
      },
      {
        id: 'plc_oxford',
        slug: 'oxford',
        name: 'Oxford',
        full_name: 'Oxford, Massachusetts',
        place_type: 'town',
        parent_id: null,
        lat: 42.11,
        lng: -71.87,
      },
    ],
    events: [],
    sources: [],
    kinship: [],
    narratives: [
      {
        id: 'nar_thomas_bio',
        slug: 'thomas-mercer-bio',
        kind: 'biography',
        subject_person_id: 'per_thomas',
        title: 'Early Years in Leiden',
        body_md:
          'Thomas Mercer sailed from [[place:plc_leiden|Leiden]] with Hannah Mercer before settling in Oxford Township.',
        person_ids: ['per_thomas', 'per_hannah'],
        place_ids: ['plc_leiden', 'plc_oxford_twp', 'plc_oxford'],
        event_ids: [],
        source_ids: [],
      },
    ],
  });
  return bundle;
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('PronunciationBadge playback and fallback', () => {
  it('plays resolved audio_url via HTML Audio, stops prior clip, and toggles active state', () => {
    const createdAudios: {
      src: string;
      play: ReturnType<typeof vi.fn>;
      pause: ReturnType<typeof vi.fn>;
      listeners: Map<string, () => void>;
    }[] = [];

    class MockAudio {
      src: string;
      currentTime = 0;
      listeners = new Map<string, () => void>();
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();

      constructor(src: string) {
        this.src = src;
        createdAudios.push(this);
      }

      addEventListener(event: string, cb: () => void): void {
        this.listeners.set(event, cb);
      }
    }

    vi.stubGlobal('Audio', MockAudio);

    const { container, unmount } = renderIntoDom(
      <div>
        <PronunciationBadge
          pronunciation={{
            phonetic: 'LAY-den',
            ipa: '/ˈlɛi.də(n)/',
            language: 'nl',
            audio_url: '/audio/plc_leiden.mp3',
          }}
          label="Leiden"
          baseUrl="/archive/"
        />
        <PronunciationBadge
          pronunciation={{
            phonetic: 'MER-ser',
            audio_url: '/audio/per_thomas.mp3',
          }}
          label="Thomas Mercer"
          baseUrl="/archive/"
          compact
        />
      </div>
    );

    const leidenBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Leiden"]'
    );
    const thomasBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Thomas Mercer"]'
    );
    expect(leidenBtn).not.toBeNull();
    expect(thomasBtn).not.toBeNull();
    expect(container.textContent).toContain('LAY-den');
    expect(container.textContent).toContain('/ˈlɛi.də(n)/');
    expect(container.textContent).toContain('nl');

    act(() => {
      leidenBtn!.click();
    });

    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0]?.src).toBe('/archive/audio/plc_leiden.mp3');
    expect(createdAudios[0]?.play).toHaveBeenCalledTimes(1);
    expect(leidenBtn!.getAttribute('aria-pressed')).toBe('true');

    // Playing a second badge stops the first audio clip
    act(() => {
      thomasBtn!.click();
    });

    expect(createdAudios[0]?.pause).toHaveBeenCalledTimes(1);
    expect(leidenBtn!.getAttribute('aria-pressed')).toBe('false');
    expect(createdAudios).toHaveLength(2);
    expect(createdAudios[1]?.src).toBe('/archive/audio/per_thomas.mp3');
    expect(thomasBtn!.getAttribute('aria-pressed')).toBe('true');

    // Trigger ended event resets playing state
    act(() => {
      createdAudios[1]?.listeners.get('ended')?.();
    });
    expect(thomasBtn!.getAttribute('aria-pressed')).toBe('false');

    unmount();
  });

  it('falls back to window.speechSynthesis using natural label instead of ALL-CAPS phonetic respellings', () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    class MockUtterance {
      text: string;
      lang = '';
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { speak, cancel },
    });
    vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);

    const { container, unmount } = renderIntoDom(
      <div>
        <PronunciationBadge pronunciation={{ phonetic: 'KRAH-koof', language: 'pl' }} label="Kraków" />
        <PronunciationBadge pronunciation={{ phonetic: 'HOOS', ipa: '/ɣus/', language: 'nl' }} label="Goes" />
        <PronunciationBadge
          pronunciation={{ phonetic: 'MAIR-ee AN MER-ser', language: 'en-US' }}
          label="Mary Ann Mercer"
        />
      </div>
    );

    const krakowBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Kraków"]'
    );
    const goesBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Goes"]'
    );
    const maryBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Mary Ann Mercer"]'
    );
    expect(krakowBtn).not.toBeNull();
    expect(goesBtn).not.toBeNull();
    expect(maryBtn).not.toBeNull();

    // Polish: speaks native label "Kraków", NOT English respelling "KRAH-koof"
    act(() => {
      krakowBtn!.click();
    });
    expect(speak).toHaveBeenCalledTimes(1);
    const plUtterance = speak.mock.calls[0]?.[0] as MockUtterance;
    expect(plUtterance.text).toBe('Kraków');
    expect(plUtterance.lang).toBe('pl');
    expect(krakowBtn!.getAttribute('aria-pressed')).toBe('true');

    act(() => {
      plUtterance.onend?.();
    });
    expect(krakowBtn!.getAttribute('aria-pressed')).toBe('false');

    // Dutch: speaks native label "Goes", NOT English respelling "HOOS"
    act(() => {
      goesBtn!.click();
    });
    expect(speak).toHaveBeenCalledTimes(2);
    const nlUtterance = speak.mock.calls[1]?.[0] as MockUtterance;
    expect(nlUtterance.text).toBe('Goes');
    expect(nlUtterance.lang).toBe('nl');

    // English: speaks natural label "Mary Ann Mercer" so browser TTS never spells ALL-CAPS tokens letter by letter
    act(() => {
      maryBtn!.click();
    });
    expect(speak).toHaveBeenCalledTimes(3);
    const enUtterance = speak.mock.calls[2]?.[0] as MockUtterance;
    expect(enUtterance.text).toBe('Mary Ann Mercer');
    expect(enUtterance.lang).toBe('en-US');

    unmount();
  });

  it('plays composed token_audio_urls via Web Audio gapless concatenation for same-origin clips and falls back to sequential Audio for cross-origin or decode failures', async () => {
    vi.useFakeTimers();
    try {
      const createdSources: Array<{
        buffer: AudioBuffer | null;
        start: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
        connect: ReturnType<typeof vi.fn>;
        onended: (() => void) | null;
      }> = [];
      const closeSpy = vi.fn(async () => {});
      let decodeShouldFail = false;

      class MockAudioBuffer {
        readonly numberOfChannels: number;
        readonly length: number;
        readonly sampleRate: number;
        private readonly channels: Float32Array[];

        constructor(numberOfChannels: number, length: number, sampleRate: number) {
          this.numberOfChannels = numberOfChannels;
          this.length = length;
          this.sampleRate = sampleRate;
          this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
        }

        getChannelData(channel: number): Float32Array {
          return this.channels[channel] ?? new Float32Array();
        }
      }

      class MockAudioContext {
        state = 'suspended';
        sampleRate = 1000;
        destination = {};
        resume = vi.fn(async () => {
          this.state = 'running';
        });
        close = closeSpy;
        createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
          return new MockAudioBuffer(channels, length, sampleRate) as unknown as AudioBuffer;
        }
        async decodeAudioData(data: ArrayBuffer): Promise<AudioBuffer> {
          if (decodeShouldFail) {
            throw new Error('decode failed');
          }
          const view = new Uint8Array(data);
          const buf = new MockAudioBuffer(1, 10, 1000);
          buf.getChannelData(0).fill(view[0] ?? 1);
          return buf as unknown as AudioBuffer;
        }
        createBufferSource(): AudioBufferSourceNode {
          const node = {
            buffer: null as AudioBuffer | null,
            start: vi.fn(),
            stop: vi.fn(),
            connect: vi.fn(),
            onended: null as (() => void) | null,
          };
          createdSources.push(node);
          return node as unknown as AudioBufferSourceNode;
        }
      }

      const fetchSpy = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        const marker = url.includes('mary') ? 1 : url.includes('ann') ? 2 : 3;
        return new Response(new Uint8Array([marker]), { status: 200 });
      });

      const createdAudios: Array<{
        src: string;
        play: ReturnType<typeof vi.fn>;
        pause: ReturnType<typeof vi.fn>;
        listeners: Map<string, () => void>;
      }> = [];
      class MockAudio {
        src: string;
        currentTime = 0;
        listeners = new Map<string, () => void>();
        play = vi.fn(() => Promise.resolve());
        pause = vi.fn();
        constructor(src: string) {
          this.src = src;
          createdAudios.push(this);
        }
        addEventListener(event: string, cb: () => void): void {
          this.listeners.set(event, cb);
        }
      }

      vi.stubGlobal('AudioContext', MockAudioContext);
      vi.stubGlobal('fetch', fetchSpy);
      vi.stubGlobal('Audio', MockAudio);

      const { container, unmount } = renderIntoDom(
        <div>
          <PronunciationBadge
            pronunciation={{
              phonetic: 'MAIR-ee AN MER-ser',
              language: 'en-US',
              coverage: 'full',
              resolvedFrom: 'composed',
              token_audio_urls: [
                '/media/pronunciation-mary.wav',
                '/media/pronunciation-ann.wav',
                '/media/pronunciation-mercer.wav',
              ],
            }}
            label="Mary Ann Mercer"
            baseUrl="/"
          />
          <PronunciationBadge
            pronunciation={{
              phonetic: 'HEN-drik MER-ser',
              language: 'nl',
              coverage: 'full',
              resolvedFrom: 'composed',
              token_audio_urls: [
                '/media/pronunciation-hendrik.wav',
                'https://commons.wikimedia.org/wiki/Special:FilePath/Nl-mercer.ogg',
              ],
            }}
            label="Hendrik Mercer"
            baseUrl="/"
          />
        </div>
      );

      const maryBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Listen to pronunciation of Mary Ann Mercer"]'
      );
      const hendrikBtn = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Listen to pronunciation of Hendrik Mercer"]'
      );

      // 1. Same-origin clips concatenate via Web Audio API with 70ms silence gaps (70 samples at 1000 Hz)
      await act(async () => {
        maryBtn!.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(createdSources).toHaveLength(1);
      expect(createdSources[0]?.start).toHaveBeenCalledWith(0);
      // 3 clips * 10 samples + 2 gaps * 70 samples = 170 samples
      expect(createdSources[0]?.buffer?.length).toBe(170);
      expect(maryBtn!.getAttribute('aria-pressed')).toBe('true');

      act(() => {
        createdSources[0]?.onended?.();
      });
      expect(maryBtn!.getAttribute('aria-pressed')).toBe('false');
      expect(closeSpy).toHaveBeenCalled();

      // 2. Cross-origin clip skips fetch/Web Audio and plays sequentially via HTML Audio
      act(() => {
        hendrikBtn!.click();
      });
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(createdAudios).toHaveLength(1);
      expect(createdAudios[0]?.src).toBe('/media/pronunciation-hendrik.wav');
      expect(hendrikBtn!.getAttribute('aria-pressed')).toBe('true');

      act(() => {
        createdAudios[0]?.listeners.get('ended')?.();
        vi.advanceTimersByTime(65);
      });
      expect(createdAudios).toHaveLength(2);
      expect(createdAudios[1]?.src).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Nl-mercer.ogg');
      act(() => {
        createdAudios[1]?.listeners.get('ended')?.();
      });
      expect(hendrikBtn!.getAttribute('aria-pressed')).toBe('false');

      // 3. When Web Audio decode fails on same-origin clips, transparently fall back to sequential HTML Audio
      decodeShouldFail = true;
      await act(async () => {
        maryBtn!.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(createdAudios).toHaveLength(3);
      expect(createdAudios[2]?.src).toBe('/media/pronunciation-mary.wav');

      // Clicking stop while playing cancels cleanly
      act(() => {
        maryBtn!.click();
      });
      expect(createdAudios[2]?.pause).toHaveBeenCalledTimes(1);
      expect(maryBtn!.getAttribute('aria-pressed')).toBe('false');

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('displays source attribution and switches/plays variants on non-compact badges without cluttering compact badges', () => {
    const createdAudios: { src: string; play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn> }[] =
      [];
    class MockAudio {
      src: string;
      currentTime = 0;
      play = vi.fn(() => Promise.resolve());
      pause = vi.fn();
      constructor(src: string) {
        this.src = src;
        createdAudios.push(this);
      }
      addEventListener(): void {}
    }
    vi.stubGlobal('Audio', MockAudio);

    const multiVariant = {
      phonetic: 'ZAY-lahnt',
      ipa: '/ˈzeː.lɑnt/',
      language: 'nl',
      region: 'Netherlands',
      audio_url: '/audio/zeeland-nl.wav',
      source_label: 'Wiktionary (Dutch IPA)',
      source_url: 'https://en.wiktionary.org/wiki/Zeeland',
      variants: [
        {
          label: 'West Michigan',
          phonetic: 'ZEE-lund',
          ipa: '/ˈziː.lənd/',
          language: 'en-US',
          audio_url: '/audio/zeeland-mi.wav',
          source_label: 'Family oral tradition',
        },
      ],
    };

    const { container, unmount } = renderIntoDom(
      <div>
        <div data-testid="full-badge">
          <PronunciationBadge pronunciation={multiVariant} label="Zeeland" baseUrl="/" />
        </div>
        <div data-testid="compact-badge">
          <PronunciationBadge pronunciation={multiVariant} label="Zeeland" baseUrl="/" compact />
        </div>
      </div>
    );

    const fullBadge = container.querySelector('[data-testid="full-badge"]')!;
    const compactBadge = container.querySelector('[data-testid="compact-badge"]')!;

    expect(fullBadge.textContent).toContain('ZAY-lahnt');
    expect(fullBadge.querySelector('a.pronunciation-source-link')?.getAttribute('href')).toBe(
      'https://en.wiktionary.org/wiki/Zeeland'
    );
    expect(fullBadge.querySelector('a.pronunciation-source-link')?.textContent).toBe(
      'Wiktionary (Dutch IPA)'
    );

    // Compact badge omits source links and variant buttons
    expect(compactBadge.querySelector('.pronunciation-variants')).toBeNull();
    expect(compactBadge.querySelector('.pronunciation-source')).toBeNull();

    // Switch to the West Michigan variant and play its clip
    const miVariantBtn = Array.from(
      fullBadge.querySelectorAll<HTMLButtonElement>('button.pronunciation-variant-btn')
    ).find((b) => b.textContent?.trim() === 'West Michigan');
    expect(miVariantBtn).toBeDefined();

    act(() => {
      miVariantBtn!.click();
    });
    expect(fullBadge.textContent).toContain('ZEE-lund');
    expect(fullBadge.textContent).toContain('/ˈziː.lənd/');
    expect(fullBadge.textContent).toContain('Family oral tradition');

    const playBtn = fullBadge.querySelector<HTMLButtonElement>('button.pronunciation-play-btn');
    act(() => {
      playBtn!.click();
    });
    expect(createdAudios).toHaveLength(1);
    expect(createdAudios[0]?.src).toBe('/audio/zeeland-mi.wav');

    // Pronunciation details disclosure starts collapsed and toggles open for IPA, source, and variants (#109)
    const detailsToggle = fullBadge.querySelector<HTMLButtonElement>('button.pronunciation-details-toggle');
    expect(detailsToggle).not.toBeNull();
    expect(detailsToggle?.textContent).toContain('Pronunciation details');
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('false');
    const detailsPanelId = detailsToggle?.getAttribute('aria-controls');
    const detailsPanel = detailsPanelId
      ? fullBadge.querySelector<HTMLElement>(`#${CSS.escape(detailsPanelId)}`)
      : null;
    expect(detailsPanel).not.toBeNull();
    expect(detailsPanel?.getAttribute('data-open')).toBe('false');

    act(() => {
      detailsToggle?.click();
    });
    expect(detailsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(detailsPanel?.getAttribute('data-open')).toBe('true');

    unmount();
  });
});

describe('PersonPage and PlacePage pronunciation mounting & living-person redaction', () => {
  it('renders PronunciationBadge on deceased PersonPage and PlacePage, and redacts for living person', () => {
    const bundle = buildTestBundle();
    // Inject a pronunciation onto the living record to assert UI never renders it
    const livingPerson = bundle.people.find((p) => p.id === 'per_living');
    if (livingPerson) {
      livingPerson.pronunciation = {
        phonetic: 'SHOULD-NOT-SHOW',
        audio_url: '/audio/living.mp3',
      };
    }

    const deceasedRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/thomas-mercer']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const deceasedSpeaker = deceasedRender.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pronunciation for Thomas Mercer"]'
    );
    expect(deceasedSpeaker).not.toBeNull();
    act(() => {
      deceasedSpeaker!.click();
    });
    expect(
      deceasedRender.container.querySelector('button[aria-label="Listen to pronunciation of Thomas Mercer"]')
    ).not.toBeNull();
    // Biography should also render inline entity mentions from PersonPage props
    expect(
      deceasedRender.container.querySelector('a.inline-entity-link[href="/place/leiden"]')
    ).not.toBeNull();
    expect(
      deceasedRender.container.querySelector('a.inline-entity-link[href="/person/hannah-mercer"]')
    ).not.toBeNull();
    deceasedRender.unmount();

    const livingRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/living-relative']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(livingRender.container.textContent).not.toContain('SHOULD-NOT-SHOW');
    expect(livingRender.container.querySelector('.pronunciation-badge')).toBeNull();
    livingRender.unmount();

    const placeRender = renderIntoDom(
      <MemoryRouter initialEntries={['/place/leiden']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle}>
          <Routes>
            <Route path="/place/:slug" element={<PlacePage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(
      placeRender.container.querySelector('button[aria-label="Listen to pronunciation of Leiden"]')
    ).not.toBeNull();
    expect(placeRender.container.textContent).toContain('LAY-den');
    placeRender.unmount();
  });

  it('renders compositional full-name pronunciation without prefix clutter and labels surname-only fallbacks as Surname:', () => {
    const composedConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Mercer Compositional Archive',
        familyName: 'Mercer Family',
        gedcomSourceName: 'MERCER_COMP',
      },
      pronunciations: {
        Thomas: {
          phonetic: 'TOM-us',
          ipa: '/ˈtɒm.əs/',
          language: 'en-US',
          source_label: 'Wiktionary (English IPA)',
        },
        Mercer: {
          phonetic: 'MER-ser',
          ipa: '/ˈmɜːr.sər/',
          language: 'en-US',
          source_label: 'Wiktionary (English IPA)',
        },
      },
    });
    const { bundle } = compileArchive({
      siteConfig: composedConfig,
      mode: 'public',
      people: [
        {
          id: 'per_thomas',
          slug: 'thomas-mercer',
          full_name: 'Thomas Mercer',
          given_name: 'Thomas',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1842',
          death_edtf: '1911',
          portrait_url: null,
        },
        {
          id: 'per_barnabas',
          slug: 'barnabas-mercer',
          full_name: 'Barnabas Mercer',
          given_name: 'Barnabas',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1815',
          death_edtf: '1888',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
    });

    // Full-name compositional match: no single-word prefix clutter, full respelling shown
    const fullRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/thomas-mercer']}>
        <ArchiveProvider siteConfig={composedConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    const fullSpeaker = fullRender.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pronunciation for Thomas Mercer"]'
    );
    expect(fullSpeaker).not.toBeNull();
    act(() => {
      fullSpeaker!.click();
    });
    const fullPopover = fullRender.container.querySelector(
      '[role="region"][aria-label="Pronunciation for Thomas Mercer"]'
    );
    expect(fullPopover?.getAttribute('data-coverage')).toBe('full');
    expect(fullPopover?.textContent).toContain('TOM-us MER-ser');
    expect(fullPopover?.textContent).not.toContain('Surname:');
    const fullDetailsBtn = [...(fullPopover?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('Details')
    );
    act(() => {
      fullDetailsBtn?.click();
    });
    expect(fullPopover?.textContent).toContain('/ˈtɒm.əs ˈmɜːr.sər/');
    fullRender.unmount();

    // Surname-only fallback: clearly labeled with canonical "Surname:" prefix
    const surnameRender = renderIntoDom(
      <MemoryRouter initialEntries={['/person/barnabas-mercer']}>
        <ArchiveProvider siteConfig={composedConfig} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    const surnameSpeaker = surnameRender.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pronunciation for Barnabas Mercer"]'
    );
    expect(surnameSpeaker).not.toBeNull();
    act(() => {
      surnameSpeaker!.click();
    });
    const surnamePopover = surnameRender.container.querySelector(
      '[role="region"][aria-label="Pronunciation for Barnabas Mercer"]'
    );
    expect(surnamePopover?.getAttribute('data-coverage')).toBe('surname');
    expect(surnamePopover?.textContent).toContain('Surname: MER-ser');
    surnameRender.unmount();
  });
});

describe('EntityEditDrawer pronunciation editing and audio generation', () => {
  it('edits pronunciation fields, generates audio via POST /api/pronunciation/generate, and cleans empty pronunciation on save', async () => {
    const bundle = buildTestBundle();
    const savedSnapshots: EntityPayload[] = [];

    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ audio_url: '/audio/generated-leiden.mp3' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
    );
    const httpAdapter = createHttpWikiDataSource({ fetchImpl: fetchMock });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => null,
      generatePronunciationAudio: (input, options) => httpAdapter.generatePronunciationAudio(input, options),
      updateEntity: async (_type, _id, input) => {
        savedSnapshots.push(input.data);
        return {
          ok: true,
          entity: input.data,
          revision: {
            revision_id: 2,
            entity_type: 'place',
            entity_id: 'plc_leiden',
            parent_revision_id: 1,
            reverted_revision_id: null,
            batch_id: null,
            action: 'update',
            author_id: 'editor@example.com',
            author_name: 'Editor',
            author_type: 'human',
            summary: input.summary,
            has_primary_source: input.has_primary_source,
            before_json: null,
            after_json: input.data,
            created_at: '2026-11-26T10:00:00Z',
          },
          etag: '"r2"',
        };
      },
    };

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle} dataSource={dataSource}>
        <EntityEditDrawer
          open
          entityType="place"
          entityId="plc_leiden"
          revisionId={1}
          initialData={{
            id: 'plc_leiden',
            slug: 'leiden',
            name: 'Leiden',
            full_name: 'Leiden, South Holland',
            place_type: 'town',
            parent_id: null,
            lat: 52.16,
            lng: 4.49,
            pronunciation: null,
          }}
          title="Leiden, South Holland"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const phoneticInput = container.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. MER-ser or LAY-den"]'
    );
    const ipaInput = container.querySelector<HTMLInputElement>('input[placeholder="e.g. /ˈmɜːr.sər/"]');
    const langInput = container.querySelector<HTMLInputElement>('input[placeholder="e.g. nl, pl, en-US"]');
    expect(phoneticInput).not.toBeNull();
    expect(ipaInput).not.toBeNull();
    expect(langInput).not.toBeNull();

    act(() => {
      setNativeInputValue(phoneticInput!, 'LAY-den');
    });
    act(() => {
      setNativeInputValue(ipaInput!, '/ˈlɛi.də(n)/');
    });
    act(() => {
      setNativeInputValue(langInput!, 'nl');
    });

    // Live preview badge appears
    expect(container.querySelector('.wiki-pronunciation-preview .pronunciation-badge')).not.toBeNull();

    const genBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Generate Audio')
    );
    expect(genBtn).toBeDefined();

    await act(async () => {
      genBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/pronunciation/generate');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      entity_type: 'place',
      entity_id: 'plc_leiden',
      text: 'Leiden',
      phonetic: 'LAY-den',
      ipa: '/ˈlɛi.də(n)/',
      language: 'nl',
    });

    expect(container.textContent).toContain('Regenerate Audio');
    expect(container.textContent).toContain('Pronunciation audio generated');

    // Now clear all pronunciation fields and submit to verify empty pronunciation cleans to null
    const summaryInput = container.querySelector<HTMLInputElement>('.wiki-record-change-input');
    act(() => {
      setNativeInputValue(phoneticInput!, '');
    });
    act(() => {
      setNativeInputValue(ipaInput!, '');
    });
    act(() => {
      setNativeInputValue(langInput!, '');
    });
    act(() => {
      setNativeInputValue(summaryInput!, 'Updated pronunciation guide');
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(container.querySelector('.wiki-error-list')?.textContent ?? null).toBeNull();
    expect(savedSnapshots).toHaveLength(1);
    // audio_url was still set from Generate Audio, so only audio_url remains without empty strings
    expect(savedSnapshots[0]?.['pronunciation']).toEqual({
      audio_url: '/audio/generated-leiden.mp3',
    });

    unmount();

    // Also verify clearing all pronunciation fields (with no audio_url) saves pronunciation: null
    const emptySaveSnapshots: EntityPayload[] = [];
    const emptyDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => null,
      updateEntity: async (_type, _id, input) => {
        emptySaveSnapshots.push(input.data);
        return {
          ok: true,
          entity: input.data,
          revision: {
            revision_id: 3,
            entity_type: 'place',
            entity_id: 'plc_oxford',
            parent_revision_id: 1,
            reverted_revision_id: null,
            batch_id: null,
            action: 'update',
            author_id: 'editor@example.com',
            author_name: 'Editor',
            author_type: 'human',
            summary: input.summary,
            has_primary_source: input.has_primary_source,
            before_json: null,
            after_json: input.data,
            created_at: '2026-11-26T10:05:00Z',
          },
          etag: '"r3"',
        };
      },
    };

    const secondRender = renderIntoDom(
      <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle} dataSource={emptyDataSource}>
        <EntityEditDrawer
          open
          entityType="place"
          entityId="plc_oxford"
          revisionId={1}
          initialData={{
            id: 'plc_oxford',
            slug: 'oxford',
            name: 'Oxford',
            full_name: 'Oxford, Massachusetts',
            place_type: 'town',
            parent_id: null,
            lat: 42.11,
            lng: -71.87,
            pronunciation: { phonetic: 'OX-ferd' },
          }}
          title="Oxford, Massachusetts"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const oxfordPhonetic = secondRender.container.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. MER-ser or LAY-den"]'
    );
    const oxfordSummary = secondRender.container.querySelector<HTMLInputElement>('.wiki-record-change-input');
    act(() => {
      setNativeInputValue(oxfordPhonetic!, '   ');
      setNativeInputValue(oxfordSummary!, 'Cleared phonetic pronunciation');
    });

    const oxfordForm = secondRender.container.querySelector('form')!;
    await act(async () => {
      oxfordForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    expect(emptySaveSnapshots).toHaveLength(1);
    expect(emptySaveSnapshots[0]?.['pronunciation']).toBeNull();
    secondRender.unmount();
  });

  it('edits shared surname pronunciation via PUT /api/pronunciations/:term and updates ArchiveDataContext live', async () => {
    const sharedSiteConfig: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Mercer Synthetic Archive',
        familyName: 'Mercer Family',
        gedcomSourceName: 'MERCER_TEST',
      },
      pronunciations: {
        Mercer: {
          phonetic: 'MER-ser',
          ipa: '/ˈmɜːr.sər/',
          language: 'en-US',
        },
      },
    });
    const bundle = buildTestBundle();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/pronunciations/Mercer' && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            term: 'Mercer',
            pronunciation: {
              phonetic: 'MUR-ser',
              ipa: '/ˈmɜːr.sər/',
              language: 'en-US',
              audio_url: '/audio/shared-mercer.mp3',
            },
            pronunciations: {
              Mercer: {
                phonetic: 'MUR-ser',
                ipa: '/ˈmɜːr.sər/',
                language: 'en-US',
                audio_url: '/audio/shared-mercer.mp3',
              },
            },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }
        );
      }
      return new Response(JSON.stringify({ pronunciations: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const httpAdapter = createHttpWikiDataSource({ fetchImpl: fetchMock });
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => null,
      loadPronunciations: (opts) => httpAdapter.loadPronunciations(opts),
      upsertPronunciationTerm: (term, entry, opts) => httpAdapter.upsertPronunciationTerm(term, entry, opts),
    };

    // biome-ignore lint/correctness/noComponentHookFactories: isolated test probe component
    const LexiconProbe: React.FC = () => {
      const { pronunciations } = useArchiveData();
      return (
        <div data-testid="lexicon-probe">
          {pronunciations['Mercer']?.phonetic ?? 'none'}|{pronunciations['Mercer']?.audio_url ?? ''}
        </div>
      );
    };

    const { container, unmount } = renderIntoDom(
      <ArchiveProvider siteConfig={sharedSiteConfig} initialBundle={bundle} dataSource={dataSource}>
        <LexiconProbe />
        <EntityEditDrawer
          open
          entityType="person"
          entityId="per_thomas"
          revisionId={1}
          initialData={{
            id: 'per_thomas',
            slug: 'thomas-mercer',
            full_name: 'Thomas Mercer',
            given_name: 'Thomas',
            surname: 'Mercer',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'pivot_ancestor',
            birth_edtf: '1842-05-10',
            death_edtf: '1911-08-19',
            portrait_url: null,
            pronunciation: null,
          }}
          title="Thomas Mercer"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    expect(container.textContent).toContain('Override for this person only (optional)');
    expect(container.querySelector('[data-testid="lexicon-probe"]')?.textContent).toBe('MER-ser|');

    const editSharedBtn = container.querySelector<HTMLButtonElement>(
      'button[data-pronunciation-token="Mercer"]'
    );
    expect(editSharedBtn).not.toBeNull();

    act(() => {
      editSharedBtn!.click();
    });

    const sharedEditor = container.querySelector('.wiki-pronunciation-shared-editor');
    expect(sharedEditor).not.toBeNull();

    const sharedPhoneticInput = sharedEditor!.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. DAN-yuhl or MER-ser"]'
    );
    expect(sharedPhoneticInput).not.toBeNull();
    expect(sharedPhoneticInput!.value).toBe('MER-ser');

    act(() => {
      setNativeInputValue(sharedPhoneticInput!, 'MUR-ser');
    });

    const saveSharedBtn = Array.from(sharedEditor!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save for all Mercer records'
    );
    expect(saveSharedBtn).toBeDefined();

    await act(async () => {
      saveSharedBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const putCall = fetchMock.mock.calls.find(
      ([url, init]) => url === '/api/pronunciations/Mercer' && init?.method === 'PUT'
    );
    expect(putCall).toBeDefined();
    expect(putCall![1]?.credentials).toBe('same-origin');
    expect(JSON.parse(String(putCall![1]?.body))).toEqual({
      phonetic: 'MUR-ser',
      ipa: '/ˈmɜːr.sər/',
      language: 'en-US',
    });

    // Context and breakdown card both update live without reload
    expect(container.querySelector('[data-testid="lexicon-probe"]')?.textContent).toBe(
      'MUR-ser|/audio/shared-mercer.mp3'
    );
    expect(container.querySelector('.wiki-pronunciation-part-shared')?.textContent).toContain('MUR-ser');
    expect(container.textContent).toContain(
      'Saved shared pronunciation and generated audio for "Mercer" across the archive.'
    );

    unmount();
  });
});

describe('ArchivalMarkdown inline entity mentions and hover popovers', () => {
  it('supports explicit [[place:...]]/[[person:...]], auto-linking, hover popover, Escape close, and inline audio playback', () => {
    const bundle = buildTestBundle();
    const peopleById = new Map<string, Person>(bundle.people.map((p) => [p.id, p]));
    const placesById = new Map<string, Place>(bundle.places.map((p) => [p.id, p]));

    const playMock = vi.fn(() => Promise.resolve());
    class MockAudio {
      src: string;
      currentTime = 0;
      play = playMock;
      pause = vi.fn();
      constructor(src: string) {
        this.src = src;
      }
      addEventListener(): void {}
    }
    vi.stubGlobal('Audio', MockAudio);

    const markdown = [
      'Thomas Mercer lived in [[place:plc_leiden|old Leiden]] with [[person:per_hannah]] and [[person:per_living]].',
      '',
      'Later Hannah Mercer moved from Oxford Township to Oxford Township, then visited Oxford and Leiden.',
    ].join('\n');

    const { container, unmount } = renderIntoDom(
      <MemoryRouter>
        <ArchivalMarkdown
          markdown={markdown}
          subjectPersonId="per_thomas"
          peopleById={peopleById}
          placesById={placesById}
          linkedPersonIds={['per_thomas', 'per_hannah', 'per_living']}
          linkedPlaceIds={['plc_oxford_twp', 'plc_oxford']}
          baseUrl="/"
        />
      </MemoryRouter>
    );

    // Subject person (Thomas Mercer) is NOT auto-highlighted
    const allEntityLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.inline-entity-link'));
    expect(allEntityLinks.some((a) => a.textContent === 'Thomas Mercer')).toBe(false);

    // Living person explicit syntax is redacted to plain 'Living'
    expect(allEntityLinks.some((a) => a.getAttribute('href')?.includes('living'))).toBe(false);
    expect(container.textContent).toContain('Living');

    // Explicit [[place:plc_leiden|old Leiden]] and [[person:per_hannah]]
    const explicitLeiden = allEntityLinks.find((a) => a.textContent === 'old Leiden');
    expect(explicitLeiden?.getAttribute('href')).toBe('/place/leiden');

    // Second paragraph: longest match first (Oxford Township before Oxford), first occurrence per paragraph
    const oxfordTwpLinks = allEntityLinks.filter((a) => a.textContent === 'Oxford Township');
    expect(oxfordTwpLinks).toHaveLength(1);
    expect(oxfordTwpLinks[0]?.getAttribute('href')).toBe('/place/oxford-township');

    const oxfordLinks = allEntityLinks.filter((a) => a.textContent === 'Oxford');
    expect(oxfordLinks).toHaveLength(1);
    expect(oxfordLinks[0]?.getAttribute('href')).toBe('/place/oxford');

    // Leiden has pronunciation so it auto-links in paragraph 2 even though not in linkedPlaceIds
    const autoLeiden = allEntityLinks.find((a) => a.textContent === 'Leiden');
    expect(autoLeiden?.getAttribute('href')).toBe('/place/leiden');

    // Body biography prose must NOT inject inline circular speaker buttons (#109)
    expect(container.querySelector('.inline-entity-pronunciation')).toBeNull();

    // Hovering / focusing an entity link opens the hover popover card with pronunciation playback
    act(() => {
      explicitLeiden!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });

    const popover = document.body.querySelector<HTMLDivElement>('.entity-popover[role="dialog"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain('Leiden, South Holland');
    expect(popover!.textContent).toContain('Town');
    expect(popover!.textContent).toContain('LAY-den');
    expect(popover!.querySelector('a[href="/place/leiden"]')?.textContent).toContain('View profile');

    const popoverPlayBtn = popover!.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Leiden"]'
    );
    expect(popoverPlayBtn).not.toBeNull();
    act(() => {
      popoverPlayBtn!.click();
    });
    expect(playMock).toHaveBeenCalledTimes(1);

    // Escape closes the popover
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('.entity-popover')).toBeNull();

    unmount();
  });

  it('bridges keyboard Tab, Shift+Tab, PronunciationBadge audio button, Escape, and close button focus restoration for EntityMentionPopover', () => {
    const bundle = buildTestBundle();
    const peopleById = new Map<string, Person>(bundle.people.map((p) => [p.id, p]));
    const placesById = new Map<string, Place>(bundle.places.map((p) => [p.id, p]));

    const playMock = vi.fn(() => Promise.resolve());
    class MockAudio {
      src: string;
      currentTime = 0;
      play = playMock;
      pause = vi.fn();
      constructor(src: string) {
        this.src = src;
      }
      addEventListener(): void {}
    }
    vi.stubGlobal('Audio', MockAudio);

    const { container, unmount } = renderIntoDom(
      <MemoryRouter>
        <div>
          <ArchivalMarkdown
            markdown="Sailed from [[place:plc_leiden|Leiden]] with [[person:per_hannah|Hannah Mercer]]."
            subjectPersonId="per_thomas"
            peopleById={peopleById}
            placesById={placesById}
            linkedPersonIds={['per_thomas', 'per_hannah']}
            linkedPlaceIds={['plc_leiden']}
            baseUrl="/"
          />
          <a href="#after-bio" data-testid="after-bio-link">
            After biography
          </a>
        </div>
      </MemoryRouter>
    );

    const leidenLink = container.querySelector<HTMLAnchorElement>(
      'a.inline-entity-link[href="/place/leiden"]'
    )!;
    const hannahLink = container.querySelector<HTMLAnchorElement>(
      'a.inline-entity-link[href="/person/hannah-mercer"]'
    )!;
    expect(leidenLink).not.toBeNull();
    expect(hannahLink).not.toBeNull();

    // 1. Focusing inline entity link opens EntityMentionPopover without stealing focus
    act(() => {
      leidenLink.focus();
    });
    const popover = document.body.querySelector<HTMLElement>('.entity-popover[role="dialog"]');
    expect(popover).not.toBeNull();
    expect(document.activeElement).toBe(leidenLink);

    // 2. Pressing Tab moves focus into the popover close button, and popover exposes play button + profile link
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const closeBtn = popover!.querySelector<HTMLButtonElement>('.citation-popover-close')!;
    const playBtn = popover!.querySelector<HTMLButtonElement>(
      'button[aria-label="Listen to pronunciation of Leiden"]'
    )!;
    const profileLink = popover!.querySelector<HTMLAnchorElement>('a.entity-popover-profile-link')!;
    expect(document.activeElement).toBe(closeBtn);
    expect(playBtn).not.toBeNull();
    expect(profileLink).not.toBeNull();

    // 3. Focusing PronunciationBadge play button keeps popover open and plays audio
    act(() => {
      playBtn.focus();
      playBtn.click();
    });
    expect(playMock).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('.entity-popover')).not.toBeNull();

    // 4. Shift+Tab from first control returns focus to inline entity link
    act(() => {
      closeBtn.focus();
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement).toBe(leidenLink);
    expect(document.body.querySelector('.entity-popover')).not.toBeNull();

    // 5. Tab past last control (View profile link) closes Leiden popover and moves focus to next prose link (Hannah)
    act(() => {
      profileLink.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(hannahLink);

    // 6. Close button restores focus to Hannah link without re-opening
    const hannahPopover = document.body.querySelector<HTMLElement>('.entity-popover[role="dialog"]');
    expect(hannahPopover?.getAttribute('aria-label')).toBe('Hannah Mercer preview');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const hannahCloseBtn = hannahPopover!.querySelector<HTMLButtonElement>('.citation-popover-close')!;
    expect(document.activeElement).toBe(hannahCloseBtn);
    act(() => {
      hannahCloseBtn.click();
    });
    expect(document.body.querySelector('.entity-popover')).toBeNull();
    expect(document.activeElement).toBe(hannahLink);

    // 7. Re-open Leiden popover via focus, Tab inside, press Escape -> closes and restores focus without re-opening
    act(() => {
      leidenLink.focus();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(
      document.body.querySelector<HTMLButtonElement>('.entity-popover .citation-popover-close')
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('.entity-popover')).toBeNull();
    expect(document.activeElement).toBe(leidenLink);

    // 8. Activating View profile link closes popover without forcing focus back to entity link
    act(() => {
      hannahLink.focus();
    });
    const hannahProfileLink = document.body.querySelector<HTMLAnchorElement>(
      '.entity-popover a.entity-popover-profile-link'
    )!;
    act(() => {
      hannahProfileLink.focus();
      hannahProfileLink.click();
    });
    expect(document.body.querySelector('.entity-popover')).toBeNull();
    expect(document.activeElement).not.toBe(hannahLink);

    unmount();
  });
});

describe('Live-lexicon partial-update merge regression (PersonPage + EntityEditDrawer + InlineEntityMention)', () => {
  it('immediately updates PersonPage heading badge and inline mentions with zero stale fields when shared surname lexicon is edited', async () => {
    const configWithSharedSurname: KinloomSiteConfig = parseKinloomConfig({
      site: {
        title: 'Mercer Synthetic Archive',
        familyName: 'Mercer Family',
        gedcomSourceName: 'MERCER_LIVE_TEST',
      },
      pronunciations: {
        Mercer: {
          phonetic: 'MER-ser-OLD',
          ipa: '/ˈmɜːr.sər.old/',
          language: 'nl',
        },
      },
    });

    // Compile archive from raw people that have NO personal pronunciation override
    const { bundle } = compileArchive({
      siteConfig: configWithSharedSurname,
      mode: 'private',
      people: [
        {
          id: 'per_thomas',
          slug: 'thomas-mercer',
          full_name: 'Thomas Mercer',
          given_name: 'Thomas',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1842-05-10',
          death_edtf: '1911-08-19',
          portrait_url: null,
        },
        {
          id: 'per_hannah',
          slug: 'hannah-mercer',
          full_name: 'Hannah Mercer',
          given_name: 'Hannah',
          surname: 'Mercer',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'pivot_ancestor',
          birth_edtf: '1846-09-02',
          death_edtf: '1920-01-15',
          portrait_url: null,
        },
      ],
      places: [],
      events: [],
      sources: [],
      kinship: [],
      narratives: [
        {
          id: 'nar_thomas',
          slug: 'thomas-bio',
          kind: 'biography',
          subject_person_id: 'per_thomas',
          title: 'Thomas Mercer',
          body_md: 'Thomas worked alongside [[person:per_hannah|Hannah Mercer]].',
          person_ids: ['per_thomas', 'per_hannah'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        },
      ],
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/pronunciations/Mercer' && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            term: 'Mercer',
            pronunciation: {
              phonetic: 'MUR-ser-NEW',
              ipa: '/ˈmɜːr.sər.new/',
              language: 'en-US',
              note: 'Updated family pronunciation note',
              source_label: 'Family oral tradition',
              audio_url: '/media/pronunciation-new.wav',
            },
            pronunciations: {
              Mercer: {
                phonetic: 'MUR-ser-NEW',
                ipa: '/ˈmɜːr.sər.new/',
                language: 'en-US',
                note: 'Updated family pronunciation note',
                source_label: 'Family oral tradition',
                audio_url: '/media/pronunciation-new.wav',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/pronunciations') {
        return new Response(
          JSON.stringify({
            pronunciations: configWithSharedSurname.pronunciations,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });
    const httpAdapter = createHttpWikiDataSource({ fetchImpl: fetchMock });
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: null, notModified: false }),
      loadReadings: async () => null,
      loadPronunciations: (opts) => httpAdapter.loadPronunciations(opts),
      upsertPronunciationTerm: (term, entry, opts) => httpAdapter.upsertPronunciationTerm(term, entry, opts),
    };

    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/person/thomas-mercer']}>
        <ArchiveProvider
          siteConfig={configWithSharedSurname}
          initialBundle={bundle}
          dataSource={dataSource}
          capabilities={{ canEdit: true }}
        >
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const speakerBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Pronunciation for Thomas Mercer"]'
    );
    expect(speakerBtn).not.toBeNull();
    act(() => {
      speakerBtn!.click();
    });
    const initialPopover = container.querySelector(
      '[role="region"][aria-label="Pronunciation for Thomas Mercer"]'
    )!;
    expect(initialPopover.textContent).toContain('MER-ser-OLD');

    // Open Edit drawer via the Edit Pronunciation button inside the popover
    const editBtn = [...initialPopover.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Edit Pronunciation')
    );
    expect(editBtn).not.toBeUndefined();
    await act(async () => {
      editBtn!.click();
    });

    let editSharedBtn: HTMLButtonElement | null = null;
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      editSharedBtn = container.querySelector<HTMLButtonElement>('button[data-pronunciation-token="Mercer"]');
      expect(editSharedBtn).not.toBeNull();
    });
    act(() => {
      editSharedBtn!.click();
    });

    const sharedEditor = container.querySelector('.wiki-pronunciation-shared-editor')!;
    const phoneticInput = sharedEditor.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. DAN-yuhl or MER-ser"]'
    )!;
    const ipaInput = sharedEditor.querySelector<HTMLInputElement>('input[placeholder="e.g. /ˈdæn.jəl/"]')!;
    const langInput = sharedEditor.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. en-US, nl, pl"]'
    )!;
    const noteInput = sharedEditor.querySelector<HTMLInputElement>(
      'input[placeholder="e.g. Stress on first syllable"]'
    )!;

    act(() => {
      setNativeInputValue(phoneticInput, 'MUR-ser-NEW');
      setNativeInputValue(ipaInput, '/ˈmɜːr.sər.new/');
      setNativeInputValue(langInput, 'en-US');
      setNativeInputValue(noteInput, 'Updated family pronunciation note');
    });

    const saveSharedBtn = Array.from(sharedEditor.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Save for all Mercer records'
    )!;

    await act(async () => {
      saveSharedBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Reopen pronunciation popover and verify it shows NEW phonetic, NEW IPA, NEW language, NEW note, and ZERO old fields
    act(() => {
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Pronunciation for Thomas Mercer"]')!
        .click();
    });
    const updatedPopover = container.querySelector(
      '[role="region"][aria-label="Pronunciation for Thomas Mercer"]'
    )!;
    const updatedDetailsBtn = [...updatedPopover.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Details')
    );
    act(() => {
      updatedDetailsBtn?.click();
    });
    expect(updatedPopover.textContent).toContain('MUR-ser-NEW');
    expect(updatedPopover.textContent).toContain('/ˈmɜːr.sər.new/');
    expect(updatedPopover.textContent).toContain('en-US');
    expect(updatedPopover.textContent).toContain('Updated family pronunciation note');
    expect(updatedPopover.textContent).toContain('Family oral tradition');
    expect(updatedPopover.textContent).not.toContain('MER-ser-OLD');
    expect(updatedPopover.textContent).not.toContain('/ˈmɜːr.sər.old/');

    // Hover Hannah Mercer's inline mention and verify its popover ALSO shows the NEW live pronunciation
    const hannahLink = container.querySelector<HTMLAnchorElement>(
      'a.inline-entity-link[href="/person/hannah-mercer"]'
    );
    expect(hannahLink).not.toBeNull();
    act(() => {
      hannahLink!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const popover = document.body.querySelector<HTMLDivElement>('.entity-popover[role="dialog"]');
    expect(popover).not.toBeNull();
    expect(popover!.textContent).toContain('MUR-ser-NEW');
    expect(popover!.textContent).not.toContain('MER-ser-OLD');

    unmount();
  });

  it('suppresses InlineEntityMention synthetic hover and focus popovers during touch while keeping desktop hover and pointerdown outside dismiss', () => {
    vi.useFakeTimers();
    try {
      const bundle = buildTestBundle();
      const thomas = bundle.people.find((p) => p.id === 'per_thomas');
      expect(thomas).toBeDefined();
      if (!thomas) {
        return;
      }

      const { container, unmount } = renderIntoDom(
        <MemoryRouter>
          <ArchivalMarkdown
            markdown="Remembering [[person:per_thomas|Thomas Mercer]] in town."
            peopleById={new Map([[thomas.id, thomas]])}
          />
        </MemoryRouter>
      );

      const mentionLink = container.querySelector<HTMLAnchorElement>('a.inline-entity-link');
      expect(mentionLink).not.toBeNull();
      if (!mentionLink) {
        unmount();
        return;
      }

      // Mobile touch tap: touchstart -> synthetic mouseover/focus must NOT mount entity popover before click
      act(() => {
        mentionLink.dispatchEvent(new Event('touchstart', { bubbles: true }));
        mentionLink.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        mentionLink.focus();
      });
      expect(document.body.querySelector('.entity-popover')).toBeNull();

      // Advance past touch window -> desktop mouse hover still opens popover and outside pointerdown closes it
      act(() => {
        vi.advanceTimersByTime(800);
        mentionLink.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(document.body.querySelector('.entity-popover')?.getAttribute('aria-label')).toBe(
        'Thomas Mercer preview'
      );
      act(() => {
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      expect(document.body.querySelector('.entity-popover')).toBeNull();

      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces InlineEntityMention scroll/resize repositioning via rAF, cancels on unmount, and handles touch pointer events and typeless places', () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn((query: string) => ({
      matches: query.includes('hover: hover') || query.includes('pointer: fine'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;

    try {
      const typelessPlace: Place = {
        id: 'plc_bare',
        slug: 'bare-parish',
        name: 'Bare Parish',
        full_name: 'Bare Parish, County Cork',
        place_type: '' as unknown as Place['place_type'],
        parent_id: null,
        lat: 0,
        lng: 0,
      };
      const { container, unmount } = renderIntoDom(
        <InlineEntityMention kind="place" place={typelessPlace} displayText="Bare Parish" />
      );
      const link = container.querySelector<HTMLAnchorElement>('a.inline-entity-link')!;
      expect(link).not.toBeNull();

      // Hover opens popover on fine-pointer desktop and formats empty place_type as "Place"
      act(() => {
        link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      const popover = document.body.querySelector<HTMLElement>('.entity-popover');
      expect(popover?.textContent).toContain('Place');

      // Burst of scroll + resize schedules only one rAF and flushes cleanly
      rafSpy.mockClear();
      act(() => {
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(rafSpy).toHaveBeenCalledTimes(1);
      act(() => {
        rafQueue.shift()?.(16);
      });

      // Pointerdown inside popover keeps it open; zero-dimension window falls back cleanly
      act(() => {
        popover?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
      expect(document.body.querySelector('.entity-popover')).not.toBeNull();

      const origW = window.innerWidth;
      const origH = window.innerHeight;
      Object.defineProperty(window, 'innerWidth', { value: 0, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: 0, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('resize'));
        rafQueue.shift()?.(32);
      });
      Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
      Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });

      // Touch pointerenter / pointerdown / pointercancel and mouse pointerdown suppress focus-triggered popover open
      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      unmount();
      expect(cancelSpy).toHaveBeenCalled();

      const second = renderIntoDom(
        <InlineEntityMention kind="place" place={typelessPlace} displayText="Bare Parish" />
      );
      const secondLink = second.container.querySelector<HTMLAnchorElement>('a.inline-entity-link')!;
      act(() => {
        const mouseEnter = new MouseEvent('pointerover', { bubbles: true });
        Object.defineProperty(mouseEnter, 'pointerType', { value: 'mouse' });
        secondLink.dispatchEvent(mouseEnter);
        const mouseDown = new MouseEvent('pointerdown', { bubbles: true });
        Object.defineProperty(mouseDown, 'pointerType', { value: 'mouse' });
        secondLink.dispatchEvent(mouseDown);
        secondLink.focus();
        secondLink.dispatchEvent(new Event('pointercancel', { bubbles: true }));

        const enterEvt = new MouseEvent('pointerover', { bubbles: true });
        Object.defineProperty(enterEvt, 'pointerType', { value: 'touch' });
        secondLink.dispatchEvent(enterEvt);
        const downEvt = new MouseEvent('pointerdown', { bubbles: true });
        Object.defineProperty(downEvt, 'pointerType', { value: 'touch' });
        secondLink.dispatchEvent(downEvt);
        secondLink.focus();
        secondLink.dispatchEvent(new Event('pointercancel', { bubbles: true }));
      });
      expect(document.body.querySelector('.entity-popover')).toBeNull();
      second.unmount();

      // Person mention with partial token pronunciation and empty surname falls back cleanly; blur staying inside keeps popover open
      const noSurnamePerson: Person = {
        id: 'per_mononym',
        slug: 'mononym',
        full_name: 'Mary Jones',
        given_name: 'Mary',
        surname: '',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '',
        death_edtf: '',
        birth_year: null,
        death_year: null,
        portrait_url: null,
        event_count: 0,
        primary_place_id: null,
      };
      const third = renderIntoDom(
        <InlineEntityMention
          kind="person"
          person={noSurnamePerson}
          displayText="Mary Jones"
          pronunciations={{ mary: { ipa: 'ˈmɛəri' } }}
        />
      );
      const thirdLink = third.container.querySelector<HTMLAnchorElement>('a.inline-entity-link')!;
      act(() => {
        thirdLink.focus();
      });
      const thirdPopover = document.body.querySelector<HTMLElement>('.entity-popover');
      expect(thirdPopover?.textContent).toContain('? — ?');
      const closeBtn = thirdPopover?.querySelector<HTMLButtonElement>('button');
      act(() => {
        thirdLink.dispatchEvent(
          new FocusEvent('focusout', { bubbles: true, relatedTarget: closeBtn ?? null })
        );
      });
      expect(document.body.querySelector('.entity-popover')).not.toBeNull();
      third.unmount();
    } finally {
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
      window.matchMedia = origMatchMedia;
    }
  });
});
