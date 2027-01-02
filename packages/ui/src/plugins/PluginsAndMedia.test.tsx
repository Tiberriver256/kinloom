/** @vitest-environment jsdom */
import type { ArchiveBundle, KinloomSiteConfig, MediaItem } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { MediaPlayer } from '../components/MediaPlayer.js';
import { CreateEntityModal } from '../components/wiki/CreateEntityModal.js';
import { EntityEditDrawer } from '../components/wiki/EntityEditDrawer.js';
import type {
  EntityCreateFieldProps,
  EntityEditFieldProps,
} from '../components/wiki/entityForms/fieldTypes.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { useNarrativeAudio } from '../context/NarrativeAudioContext.js';
import {
  createPluginBridgeKey,
  createPluginBridgeStore,
  usePluginBridgeValue,
  usePublishPluginBridge,
} from '../context/pluginBridge.js';
import { KinloomApp } from '../KinloomApp.js';
import { createBookPublishingPlugin } from './bookPublishingPlugin.js';
import { createNarrativeAudioPlugin } from './narrativeAudioPlugin.js';
import { createObservabilityStatsPlugin } from './observabilityStatsPlugin.js';
import { createOpenFinancePlugin } from './openFinancePlugin.js';
import { createRecipesUiPlugin } from './recipesPlugin.js';
import { createStoriesUiPlugin } from './storiesPlugin.js';
import type { KinloomUiPlugin } from './types.js';
import { validateAndCompileUiPlugins } from './validatePlugins.js';
import { createWebMcpPlugin } from './webMcpPlugin.js';
import { createWeeklyDigestPlugin } from './weeklyDigestPlugin.js';

const PluginSourceEditFields: React.FC<EntityEditFieldProps> = ({ draft, updateField }) => (
  <label>
    <span>Plugin Source Citation</span>
    <input
      data-testid="plugin-edit-source-input"
      type="text"
      value={typeof draft['citation'] === 'string' ? draft['citation'] : ''}
      onChange={(e) => {
        updateField('citation', e.target.value);
      }}
    />
  </label>
);

const PluginPlaceCreateFields: React.FC<EntityCreateFieldProps> = () => (
  <div data-testid="plugin-create-place-fields">Plugin place form</div>
);

const PluginDummyRoutePage: React.FC = () => <div>Custom</div>;

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Plugin Test Archive',
    familyName: 'Test Family',
    gedcomSourceName: 'PLUGIN_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'public',
  people: [
    {
      id: 'p_ada',
      slug: 'ada-lovelace',
      full_name: 'Ada Lovelace',
      given_name: 'Ada',
      surname: 'Lovelace',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1815-12-10',
      death_edtf: '1852-11-27',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
});

async function waitForSelector<T extends Element>(
  container: HTMLElement,
  selector: string,
  timeoutMs = 3000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = container.querySelector<T>(selector);
    if (found) {
      return found;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  const finalFound = container.querySelector<T>(selector);
  if (finalFound) {
    return finalFound;
  }
  throw new Error(`Timed out waiting for selector "${selector}"`);
}

describe('KinloomUiPlugin seam and MediaPlayer', () => {
  it('mounts custom plugin routes, nav links, and indexHero slot cleanly', async () => {
    // biome-ignore lint/correctness/noComponentHookFactories: isolated test page component
    const CustomStoryPage = () => <main data-testid="custom-story">Interactive Video Essay</main>;
    const storyPlugin: KinloomUiPlugin = {
      id: 'story-plugin',
      name: 'Story Plugin',
      routes: [
        {
          path: '/stories/essay',
          navLabel: 'Stories',
          component: CustomStoryPage,
        },
      ],
      slots: {
        indexHero: ({ siteConfig: cfg }) => (
          <section data-testid="hero-slot">Featured Story for {cfg.site.familyName}</section>
        ),
      },
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    // 1. Index renders plugin nav link + indexHero slot
    await act(async () => {
      root.render(
        <KinloomApp
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[storyPlugin]}
          initialEntries={['/']}
        />
      );
    });

    const heroSlot = await waitForSelector(container, '[data-testid="hero-slot"]');
    expect(heroSlot.textContent).toBe('Featured Story for Test Family');
    const topLevelItems = container.querySelectorAll(
      '.nav-links > a, .nav-links > .topbar-more-wrap > button'
    );
    expect(topLevelItems.length).toBeLessThanOrEqual(7);
    const moreBtn = container.querySelector<HTMLButtonElement>('button[aria-label="More archive sections"]');
    expect(moreBtn).not.toBeNull();
    act(() => {
      moreBtn?.click();
    });
    const moreLinks = [...container.querySelectorAll('.topbar-more-menu a')].map((a) => a.textContent);
    expect(moreLinks).toContain('Stories');

    // 2. Navigating directly to custom plugin route renders CustomStoryPage
    await act(async () => {
      root.render(
        <KinloomApp
          key="story-route"
          siteConfig={siteConfig}
          initialBundle={testBundle}
          initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
          plugins={[storyPlugin]}
          initialEntries={['/stories/essay']}
        />
      );
    });

    const customStory = await waitForSelector(container, '[data-testid="custom-story"]');
    expect(customStory.textContent).toBe('Interactive Video Essay');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders native HTML5 video with poster & captions, audio, and allows plugin mediaRenderer override', async () => {
    const videoMedia: MediaItem = {
      id: 'med_vid_1',
      kind: 'video_story',
      file: '/media/story.mp4',
      caption: 'Homestead Oral Story',
      mime_type: 'video/mp4',
      duration_seconds: 125,
      poster_url: '/media/story-poster.jpg',
      transcript_url: '/media/story.vtt',
    };
    const audioMedia: MediaItem = {
      id: 'med_aud_1',
      kind: 'audio_oral_history',
      file: '/media/interview.mp3',
      caption: 'Oral History Recording',
      mime_type: 'audio/mpeg',
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle}>
          <MediaPlayer media={videoMedia} variant="full" />
          <MediaPlayer media={audioMedia} variant="full" />
        </ArchiveProvider>
      );
    });

    const videoEl = container.querySelector('video');
    expect(videoEl).not.toBeNull();
    expect(videoEl?.getAttribute('poster')).toBe('/media/story-poster.jpg');
    expect(videoEl?.querySelector('track[kind="captions"]')?.getAttribute('src')).toBe('/media/story.vtt');
    expect(container.querySelector('audio')).not.toBeNull();

    // Custom plugin mediaRenderer takes precedence over native video player
    const customPlayerPlugin: KinloomUiPlugin = {
      id: 'custom-player',
      name: 'Custom Video Player',
      mediaRenderers: [
        {
          match: (m) => m.kind === 'video_story',
          render: ({ media, src }) => (
            <div data-testid="custom-video-player">
              Custom Player: {media.caption} ({src})
            </div>
          ),
        },
      ],
    };

    await act(async () => {
      root.render(
        <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={[customPlayerPlugin]}>
          <MediaPlayer media={videoMedia} variant="full" />
        </ArchiveProvider>
      );
    });

    expect(container.querySelector('[data-testid="custom-video-player"]')?.textContent).toBe(
      'Custom Player: Homestead Oral Story (/media/story.mp4)'
    );
    expect(container.querySelector('video')).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('allows a plugin to register custom entityEditForms and entityCreateForms', async () => {
    const customFormPlugin: KinloomUiPlugin = {
      id: 'custom-entity-forms',
      name: 'Custom Entity Forms',
      entityEditForms: {
        source: {
          Fields: PluginSourceEditFields,
        },
      },
      entityCreateForms: {
        place: {
          kind: 'place',
          tabLabel: 'Custom Place',
          Fields: PluginPlaceCreateFields,
          validateAndBuild: () => ({
            ok: true,
            entityId: 'plc_plugin_custom',
            payload: { id: 'plc_plugin_custom', name: 'Plugin Place' },
          }),
        },
      },
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={[customFormPlugin]}>
          <EntityEditDrawer
            open
            entityType="source"
            entityId="src_custom"
            revisionId={1}
            initialData={{ id: 'src_custom', citation: 'Parish Roll 1840' }}
            title="Parish Roll"
            onClose={() => {}}
          />
          <CreateEntityModal open defaultKind="place" onClose={() => {}} />
        </ArchiveProvider>
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const editInput = container.querySelector<HTMLInputElement>('[data-testid="plugin-edit-source-input"]');
    expect(editInput?.value).toBe('Parish Roll 1840');
    expect(container.querySelector('[data-testid="plugin-create-place-fields"]')?.textContent).toBe(
      'Plugin place form'
    );
    expect(container.textContent).toContain('Custom Place');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('rejects invalid JSON primitives and arrays in JsonFallbackEditFields without mutating draft', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle}>
          <EntityEditDrawer
            open
            entityType="source"
            entityId="src_fallback"
            revisionId={1}
            initialData={{ id: 'src_fallback', citation: 'Original Register' }}
            title="Fallback Source"
            onClose={() => {}}
          />
        </ArchiveProvider>
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea.wiki-mono');
    expect(textarea).not.toBeNull();
    const setTextareaValue = (val: string): void => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, val);
      textarea?.dispatchEvent(new Event('input', { bubbles: true }));
    };

    for (const invalidJson of ['123', '"abc"', '[]']) {
      act(() => {
        setTextareaValue(invalidJson);
      });
      expect(textarea?.getAttribute('aria-invalid')).toBe('true');
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain('JSON object');
    }

    // Valid object JSON clears validation error cleanly
    act(() => {
      setTextareaValue('{"id":"src_fallback","citation":"Updated Register"}');
    });
    expect(textarea?.getAttribute('aria-invalid')).toBe('false');
    expect(container.querySelector('[role="alert"]')).toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('throws RangeError on empty/duplicate UI plugin IDs, duplicate or reserved routes, and duplicate form overrides', () => {
    const basePlaceCreateForm = {
      kind: 'place' as const,
      tabLabel: 'Custom Place',
      Fields: PluginPlaceCreateFields,
      validateAndBuild: () => ({
        ok: true as const,
        entityId: 'plc_1',
        payload: { id: 'plc_1', name: 'One' },
      }),
    };

    expect(() => validateAndCompileUiPlugins([{ id: '   ', name: 'Blank' }])).toThrow(RangeError);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'dup-ui', name: 'First' },
        { id: ' dup-ui ', name: 'Second' },
      ])
    ).toThrow(RangeError);

    // Reserved built-in routes (exact & parameterized structural collision)
    for (const reservedPath of ['/', '/people', '/person/:slug', '/person/:id', '/places', '/admin']) {
      expect(() =>
        validateAndCompileUiPlugins([
          {
            id: `reserved-${reservedPath}`,
            name: 'Reserved',
            routes: [{ path: reservedPath, component: PluginDummyRoutePage }],
          },
        ])
      ).toThrow(RangeError);
    }

    // Duplicate plugin route path across two plugins
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'route-a', name: 'A', routes: [{ path: '/stories/', component: PluginDummyRoutePage }] },
        { id: 'route-b', name: 'B', routes: [{ path: '/stories', component: PluginDummyRoutePage }] },
      ])
    ).toThrow(RangeError);

    // Duplicate entityEditForms override for same EntityType
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'edit-a', name: 'A', entityEditForms: { source: { Fields: PluginSourceEditFields } } },
        { id: 'edit-b', name: 'B', entityEditForms: { source: { Fields: PluginSourceEditFields } } },
      ])
    ).toThrow(RangeError);

    // Duplicate entityCreateForms override for same EntityType
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'create-a', name: 'A', entityCreateForms: { place: basePlaceCreateForm } },
        { id: 'create-b', name: 'B', entityCreateForms: { place: basePlaceCreateForm } },
      ])
    ).toThrow(RangeError);
  });

  it('does not unmount or remount children when built-in plugins load asynchronously or refresh', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    let mountCount = 0;
    let unmountCount = 0;

    // biome-ignore lint/correctness/noComponentHookFactories: isolated test probe inside regression test
    const ChildStateProbe: React.FC = () => {
      const [count, setCount] = useState(0);
      const audio = useNarrativeAudio();
      useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return (
        <div>
          <span data-testid="probe-count">{count}</span>
          <span data-testid="probe-audio">{audio ? 'ready' : 'none'}</span>
          <button
            type="button"
            data-testid="probe-inc"
            onClick={() => {
              setCount((c) => c + 1);
            }}
          >
            Increment
          </button>
        </div>
      );
    };

    const buildPluginSet = (): readonly KinloomUiPlugin[] => [
      createNarrativeAudioPlugin(),
      createStoriesUiPlugin({ staticStories: [] }),
      createObservabilityStatsPlugin({ enabled: true }),
      createOpenFinancePlugin({ enabled: true }),
      createRecipesUiPlugin({ enabled: true }),
      createBookPublishingPlugin({ enabled: true }),
      createWeeklyDigestPlugin({ enabled: true }),
      createWebMcpPlugin({ enabled: true }),
    ];

    try {
      await act(async () => {
        root.render(
          <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={[]}>
            <ChildStateProbe />
          </ArchiveProvider>
        );
      });

      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(container.querySelector('[data-testid="probe-audio"]')?.textContent).toBe('none');

      act(() => {
        container.querySelector<HTMLButtonElement>('[data-testid="probe-inc"]')?.click();
      });
      expect(container.querySelector('[data-testid="probe-count"]')?.textContent).toBe('1');

      await act(async () => {
        root.render(
          <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={buildPluginSet()}>
            <ChildStateProbe />
          </ArchiveProvider>
        );
      });

      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(container.querySelector('[data-testid="probe-count"]')?.textContent).toBe('1');
      expect(container.querySelector('[data-testid="probe-audio"]')?.textContent).toBe('ready');

      await act(async () => {
        root.render(
          <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={buildPluginSet()}>
            <ChildStateProbe />
          </ArchiveProvider>
        );
      });

      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(container.querySelector('[data-testid="probe-count"]')?.textContent).toBe('1');
      expect(container.querySelector('[data-testid="probe-audio"]')?.textContent).toBe('ready');

      // Removing all plugins clears bridged state without unmounting children
      await act(async () => {
        root.render(
          <ArchiveProvider siteConfig={siteConfig} initialBundle={testBundle} plugins={[]}>
            <ChildStateProbe />
          </ArchiveProvider>
        );
      });

      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(container.querySelector('[data-testid="probe-count"]')?.textContent).toBe('1');
      expect(container.querySelector('[data-testid="probe-audio"]')?.textContent).toBe('none');

      // Custom third-party plugin.provider still wraps children for full API compatibility
      // biome-ignore lint/correctness/noComponentHookFactories: isolated custom provider fixture
      const CustomWrapperProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
        <div data-testid="custom-plugin-wrapper">{children}</div>
      );
      await act(async () => {
        root.render(
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            plugins={[{ id: 'custom-provider-plugin', name: 'Custom', provider: CustomWrapperProvider }]}
          >
            <span data-testid="wrapped-child">Wrapped</span>
          </ArchiveProvider>
        );
      });
      expect(
        container.querySelector('[data-testid="custom-plugin-wrapper"] [data-testid="wrapped-child"]')
          ?.textContent
      ).toBe('Wrapped');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('exercises pluginBridge store owner guards, listener cleanup, and fallback outside provider', () => {
    const store = createPluginBridgeStore();
    const key = createPluginBridgeKey<string>('test-bridge', 'fallback');
    const ownerA = Symbol('owner-a');
    const ownerB = Symbol('owner-b');
    let notifications = 0;

    expect(store.get(key)).toBe('fallback');
    expect(store.has(key)).toBe(false);

    // Clear on missing key is a no-op
    store.clear(key, ownerA);
    const unsub1 = store.subscribe(key, () => {
      notifications += 1;
    });
    const unsub2 = store.subscribe(key, () => {
      notifications += 1;
    });

    store.seed(key, ownerA, 'seeded');
    // Second seed while present is ignored
    store.seed(key, ownerB, 'ignored');
    expect(store.get(key)).toBe('seeded');

    // Publishing identical owner+value does not notify
    store.publish(key, ownerA, 'seeded');
    expect(notifications).toBe(0);

    // Publishing new value notifies both listeners
    store.publish(key, ownerA, 'updated');
    expect(notifications).toBe(2);

    // Mismatched owner clear is ignored
    store.clear(key, ownerB);
    expect(store.get(key)).toBe('updated');

    // Matching owner clear deletes entry and notifies
    store.clear(key, ownerA);
    expect(store.get(key)).toBe('fallback');
    expect(notifications).toBe(4);

    // Unsubscribing cleans up listener set and tolerates duplicate unsubscribe
    unsub1();
    unsub2();
    unsub2();

    // Hooks tolerate rendering outside PluginBridgeContext
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    // biome-ignore lint/correctness/noComponentHookFactories: isolated test probe
    const StandaloneBridgeProbe: React.FC = () => {
      usePublishPluginBridge(key, 'outside');
      const val = usePluginBridgeValue(key);
      const disabledVal = usePluginBridgeValue(key, false);
      return <span data-testid="standalone-bridge">{`${val}|${disabledVal}`}</span>;
    };
    try {
      act(() => {
        root.render(<StandaloneBridgeProbe />);
      });
      expect(host.querySelector('[data-testid="standalone-bridge"]')?.textContent).toBe('fallback|fallback');
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });
});
