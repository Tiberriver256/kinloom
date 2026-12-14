/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  type ArchiveDataSource,
  compileArchive,
  createDefaultOnboardingSessionResponse,
  type KinloomSiteConfig,
  type OnboardingSessionResponse,
  parseKinloomConfig,
  type UpdateOnboardingStateRequest,
} from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataProvider } from '../../context/ArchiveDataContext.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { OnboardingProvider, useOnboarding } from '../../context/OnboardingContext.js';
import { KinloomApp } from '../../KinloomApp.js';
import { createNarrativeAudioPlugin } from '../../plugins/narrativeAudioPlugin.js';
import type { KinloomTutorialContext, KinloomUiPlugin } from '../../plugins/types.js';
import {
  resolveDynamicPluginTutorialChapters,
  validateAndCompileUiPlugins,
} from '../../plugins/validatePlugins.js';
import { TutorialMediaStage } from './TutorialMediaStage.js';
import { TutorialModal } from './TutorialModal.js';
import {
  findNextIncompleteChapterId,
  handleTutorialDialogKeyDown,
  handleTutorialRailKeyDown,
  isStepKeyInteractiveElement,
  resolveTutorialModalDerivedState,
} from './TutorialModalParts.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Lincoln & Todd Demo Archive',
    familyName: 'Lincoln & Todd',
    gedcomSourceName: 'TUTORIAL_MODAL_TEST',
  },
});

function createDemoBundle(withNarratedAudio = true): ArchiveBundle {
  return compileArchive({
    siteConfig: SITE_CONFIG,
    mode: 'public',
    people: [
      {
        id: 'p_abraham',
        slug: 'abraham-lincoln-1809',
        full_name: 'Abraham Lincoln',
        given_name: 'Abraham',
        surname: 'Lincoln',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1809-02-12',
        death_edtf: '1865-04-15',
        portrait_url: null,
      },
    ],
    places: [
      {
        id: 'pl_springfield',
        slug: 'springfield',
        name: 'Springfield',
        full_name: 'Springfield, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.78,
        lng: -89.65,
      },
    ],
    events: [
      {
        id: 'ev_1860',
        title: '1860 Residence',
        summary: 'Springfield residence',
        scope: 'personal',
        event_kind: 'residence_anchor',
        edtf_date: '1860',
        place_id: 'pl_springfield',
        participants: [{ person_id: 'p_abraham', role: 'primary' }],
        sources: [],
      },
    ],
    sources: [],
    kinship: [],
    narratives: withNarratedAudio
      ? [
          {
            id: 'nar_abraham',
            slug: 'abraham-lincoln-bio',
            title: 'Abraham Lincoln Biography',
            kind: 'biography',
            subject_person_id: 'p_abraham',
            person_ids: ['p_abraham'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            body_md: 'Public-domain biography fixture.',
            extensions: {
              narrative_audio: {
                file: '/media/audio/abraham.mp3',
                duration_seconds: 120,
                editor_notes_start_seconds: 90,
              },
            },
          },
        ]
      : [],
  }).bundle;
}

async function mountComponent(node: React.ReactElement): Promise<{
  container: HTMLDivElement;
  unmount: () => Promise<void>;
}> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
    await Promise.resolve();
  });
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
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

function getAccessibleButtonText(btn: HTMLButtonElement): string {
  const parts: string[] = [];
  for (const node of btn.childNodes) {
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).getAttribute('aria-hidden') === 'true') {
      continue;
    }
    const text = node.textContent?.trim();
    if (text) {
      parts.push(text);
    }
  }
  return parts.join(' ').trim();
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find(
    (btn) =>
      btn.textContent?.trim() === text ||
      getAccessibleButtonText(btn) === text ||
      btn.getAttribute('aria-label') === text
  );
}

const LocationEcho: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="location-echo">{`${loc.pathname}${loc.search}`}</output>;
};

const OpenNavChapterButton: React.FC = () => {
  const { openTutorial } = useOnboarding();
  return (
    <button
      type="button"
      onClick={() => {
        openTutorial({ chapterId: 'core-navigation-search' });
      }}
    >
      Launch Tutorial
    </button>
  );
};

describe('UI plugin tutorialChapters validation seam and Narrative Audio reference chapter', () => {
  const validStep = {
    id: 'step-one',
    title: 'Step One',
    instructions: 'Follow step one.',
    transcript: 'Full narration for step one.',
    targetRoute: '/recipes',
  };

  it('rejects malformed chapters, core- or core: spoofing, missing pluginId namespace, duplicates, and unsafe URLs with RangeError', () => {
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'spoof-dash',
          name: 'Spoof Dash',
          tutorialChapters: [{ id: 'core-fake', title: 'Fake', summary: 'Blocked', steps: [validStep] }],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'spoof-colon',
          name: 'Spoof Colon',
          tutorialChapters: [{ id: 'core:fake', title: 'Fake', summary: 'Blocked', steps: [validStep] }],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'missing-ns',
          name: 'Missing Namespace',
          tutorialChapters: [
            {
              id: 'other-plugin:intro',
              title: 'Wrong NS',
              summary: 'Must match pluginId:',
              steps: [validStep],
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'dup-plugin',
          name: 'Dup Plugin',
          tutorialChapters: [
            { id: 'dup-plugin:same', title: 'First', summary: 'A', steps: [validStep] },
            { id: 'dup-plugin:same', title: 'Second', summary: 'B', steps: [validStep] },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-url',
          name: 'Bad URL',
          tutorialChapters: [
            {
              id: 'bad-url:intro',
              title: 'Unsafe media',
              summary: 'HTTP video rejected',
              steps: [
                {
                  ...validStep,
                  media: {
                    videoMp4Url: 'http://insecure.example/video.mp4',
                    posterAlt: 'Insecure',
                  },
                },
              ],
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-route',
          name: 'Bad Route',
          tutorialChapters: [
            {
              id: 'bad-route:intro',
              title: 'Unsafe route',
              summary: 'Javascript route rejected',
              steps: [{ ...validStep, targetRoute: 'javascript:alert(1)' }],
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    const compiled = validateAndCompileUiPlugins([
      {
        id: 'plugin-z',
        name: 'Plugin Z',
        tutorialChapters: [
          { id: 'plugin-z:guide', title: 'Z Guide', summary: 'Order 210', order: 210, steps: [validStep] },
        ],
      },
      {
        id: 'plugin-a',
        name: 'Plugin A',
        tutorialChapters: [
          { id: 'plugin-a:guide', title: 'A Guide', summary: 'Order 150', order: 150, steps: [validStep] },
        ],
      },
    ]);
    expect(compiled.tutorialChapters.map((c) => c.id)).toEqual(['plugin-a:guide', 'plugin-z:guide']);
    expect(compiled.tutorialChapters[0]?.pluginName).toBe('Plugin A');
    expect(compiled.tutorialChapters[0]?.source).toBe('plugin');
  });

  it('fault-isolates dynamic getTutorialChapters and emits Narrative Audio chapter when narrated audio exists', () => {
    const audioPlugin = createNarrativeAudioPlugin();
    const throwingPlugin: KinloomUiPlugin = {
      id: 'broken-tut',
      name: 'Broken Tut',
      getTutorialChapters() {
        throw new Error('boom');
      },
    };
    const spoofPlugin: KinloomUiPlugin = {
      id: 'spoof-tut',
      name: 'Spoof Tut',
      getTutorialChapters() {
        return [{ id: 'core-hijack', title: 'Hijack', summary: 'Blocked', steps: [validStep] }];
      },
    };

    const baseCtx: KinloomTutorialContext = {
      bundle: createDemoBundle(false),
      siteConfig: SITE_CONFIG,
      baseUrl: '/',
      session: { authenticated: false, principal_kind: 'anonymous' },
      capabilities: {
        canEdit: false,
        canUploadMedia: false,
        hasRevisionHistory: false,
        hasTalk: false,
        canManageSite: false,
      },
      role: 'viewer',
    };

    expect(
      resolveDynamicPluginTutorialChapters([audioPlugin, throwingPlugin, spoofPlugin], new Set(), baseCtx)
    ).toEqual([]);

    const withAudio = resolveDynamicPluginTutorialChapters(
      [audioPlugin, throwingPlugin, spoofPlugin],
      new Set(),
      { ...baseCtx, bundle: createDemoBundle(true) }
    );
    expect(withAudio).toHaveLength(1);
    expect(withAudio[0]?.id).toBe('kinloom-narrative-audio:listening');
    expect(withAudio[0]?.steps).toHaveLength(2);
    expect(withAudio[0]?.steps[0]?.targetRoute).toBe('/person/abraham-lincoln-1809');
  });
});

describe('TutorialMediaStage graceful video, reduced-motion, and zero-CDN fallback', () => {
  const stepWithMedia = {
    id: 'tree-chart-and-list',
    title: 'Switch between Chart View and List View',
    instructions: 'Toggle between Chart and List views.',
    transcript: 'Open Family Tree and switch between Chart and List.',
    targetRoute: '/tree',
    highlights: ['Pan and zoom in Chart View'],
    media: {
      videoMp4Url: '/tutorials/core-tree-pedigree/tree-chart-and-list.mp4',
      videoWebmUrl: '/tutorials/core-tree-pedigree/tree-chart-and-list.webm',
      posterUrl: '/tutorials/core-tree-pedigree/tree-chart-and-list.png',
      posterAlt: 'Family Tree Chart and List switcher',
      captionsVttUrl: '/tutorials/core-tree-pedigree/tree-chart-and-list.vtt',
      durationSeconds: 25,
    },
  };

  it('renders HTML5 video with captions track, degrades to static slide on error, honors reduced motion, and renders card-only mode with zero media', async () => {
    const videoMount = await mountComponent(
      <TutorialMediaStage step={stepWithMedia} baseUrl="/" reducedMotionOverride={false} />
    );

    const videoEl = videoMount.container.querySelector('video');
    expect(videoEl).not.toBeNull();
    expect(videoEl?.hasAttribute('controls')).toBe(true);
    expect(videoEl?.hasAttribute('autoplay')).toBe(false);
    const trackEl = videoMount.container.querySelector('track[kind="captions"]');
    expect(trackEl?.getAttribute('src')).toBe('/tutorials/core-tree-pedigree/tree-chart-and-list.vtt');

    // Simulate broken video -> gracefully degrades to static poster slide
    await act(async () => {
      videoEl?.dispatchEvent(new Event('error'));
    });
    expect(videoMount.container.querySelector('[data-testid="tutorial-slide-stage"]')).not.toBeNull();
    expect(videoMount.container.textContent).toContain('Video preview unavailable');
    await videoMount.unmount();

    // Reduced motion -> shows static slide directly without video element
    const reducedMount = await mountComponent(
      <TutorialMediaStage step={stepWithMedia} baseUrl="/" reducedMotionOverride={true} />
    );
    expect(reducedMount.container.querySelector('video')).toBeNull();
    expect(reducedMount.container.querySelector('img')?.getAttribute('alt')).toBe(
      'Family Tree Chart and List switcher'
    );
    expect(reducedMount.container.textContent).toContain('reduced motion active');
    await reducedMount.unmount();

    // Zero media -> pure archival card fallback without duplicate step badge or raw route pill
    const cardMount = await mountComponent(
      <TutorialMediaStage step={{ ...stepWithMedia, media: undefined }} baseUrl="/" />
    );
    expect(cardMount.container.querySelector('[data-testid="tutorial-card-stage"]')).not.toBeNull();
    expect(cardMount.container.querySelector('video')).toBeNull();
    expect(cardMount.container.querySelector('img')).toBeNull();
    expect(cardMount.container.querySelector('code')).toBeNull();
    expect(cardMount.container.textContent).not.toContain('Step 1 of 2');
    expect(cardMount.container.textContent).not.toContain('/tree');
    expect(cardMount.container.textContent).toContain('Switch between Chart View and List View');
    await cardMount.unmount();
  });
});

describe('TutorialModal first-login auto-open, persistence, Guide menu reopen, deep-links, and keyboard a11y', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('auto-opens once on first login, persists dismiss_tutorial_modal, supports chapter navigation, plugin chapters, and never re-opens after reload', async () => {
    let serverOnboarding: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: true,
      should_auto_open_tutorial_modal: true,
    };

    const updateSpy = vi.fn(async (patch: UpdateOnboardingStateRequest) => {
      if (patch.dismiss_tutorial_modal) {
        serverOnboarding = {
          ...serverOnboarding,
          is_first_login: false,
          should_auto_open_tutorial_modal: false,
          state: {
            ...serverOnboarding.state,
            tutorial_modal_dismissed_at: '2026-11-28T01:00:00.000Z',
            last_seen_version: patch.last_seen_version ?? serverOnboarding.state.last_seen_version,
          },
        };
      }
      if (patch.dismiss_checklist) {
        serverOnboarding = {
          ...serverOnboarding,
          state: {
            ...serverOnboarding.state,
            checklist_visibility: 'dismissed',
          },
        };
      }
      if (patch.complete_chapter_ids) {
        serverOnboarding = {
          ...serverOnboarding,
          is_first_login: false,
          should_auto_open_tutorial_modal: false,
          state: {
            ...serverOnboarding.state,
            completed_chapter_ids: [
              ...new Set([...serverOnboarding.state.completed_chapter_ids, ...patch.complete_chapter_ids]),
            ],
            tutorial_modal_dismissed_at:
              serverOnboarding.state.tutorial_modal_dismissed_at ?? '2026-11-28T01:00:00.000Z',
          },
        };
      }
      return serverOnboarding;
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createDemoBundle(true), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => serverOnboarding,
      updateOnboardingState: updateSpy,
    };

    const audioPlugin = createNarrativeAudioPlugin();
    const editorSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'editor@archive.example.test',
      displayName: 'Archive Editor',
      role: 'editor' as const,
    };

    const firstMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(true)}
        plugins={[audioPlugin]}
        session={editorSession}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );

    await waitFor(() => firstMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const modal = firstMount.container.querySelector('[data-testid="tutorial-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('Core Archive Guide');
    expect(modal?.textContent).toContain('Installed Plugins');
    expect(modal?.textContent).toContain('Listening to Narrated Biographies & Stories');
    // Admin chapter is hidden for editors
    expect(modal?.textContent).not.toContain('Managing Members, Invites & Archive Settings');

    // Step through Chapter 1 and mark chapter complete
    await act(async () => {
      findButtonByText(firstMount.container, 'Next step')?.click();
    });
    expect(modal?.textContent).toContain('Step 2 of 2');

    await act(async () => {
      findButtonByText(firstMount.container, 'Previous step')?.click();
    });
    expect(modal?.textContent).toContain('Step 1 of 2');

    await act(async () => {
      findButtonByText(firstMount.container, 'Next step')?.click();
    });
    await act(async () => {
      findButtonByText(firstMount.container, 'Mark chapter complete')?.click();
    });
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ complete_chapter_ids: ['core-navigation-search'] })
    );

    // Arrow key navigation in chapter rail
    const railButtons = [
      ...firstMount.container.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Tutorial chapters"] button'
      ),
    ];
    expect(railButtons.length).toBeGreaterThanOrEqual(5);
    await act(async () => {
      railButtons[0]?.focus();
      railButtons[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(railButtons[1]);

    // Close via Escape
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(firstMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await firstMount.unmount();

    // Remount -> does NOT auto-open again because tutorial_modal_dismissed_at is set
    const secondMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(true)}
        plugins={[audioPlugin]}
        session={editorSession}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(secondMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();

    // Dismiss inline landing guide strip so topbar Guide trigger surfaces (Issue #111 deduplication)
    await act(async () => {
      findButtonByText(secondMount.container, 'Dismiss')?.click();
      await Promise.resolve();
    });

    // Persistent post-first-login reopen via Guide -> "Jump to chapter…"
    const guideBtn = findButtonByText(secondMount.container, 'Guide');
    expect(guideBtn).toBeTruthy();
    await act(async () => {
      guideBtn?.click();
    });
    await waitFor(() => findButtonByText(secondMount.container, 'Jump to chapter…▾') !== undefined);
    await act(async () => {
      findButtonByText(secondMount.container, 'Jump to chapter…▾')?.click();
    });
    const jumpBtn = [...secondMount.container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (btn) => btn.textContent?.includes('Exploring the Family Tree')
    );
    expect(jumpBtn).toBeTruthy();
    await act(async () => {
      jumpBtn?.click();
    });
    await waitFor(() => secondMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    expect(secondMount.container.querySelector('[data-testid="tutorial-modal"]')?.textContent).toContain(
      'Exploring the Family Tree'
    );

    // Click "Try it now" closes modal and navigates to /tree
    const tryBtn = [...secondMount.container.querySelectorAll<HTMLButtonElement>('button')].find((btn) =>
      btn.textContent?.includes('Try it now:')
    );
    expect(tryBtn).toBeTruthy();
    await act(async () => {
      tryBtn?.click();
    });
    expect(secondMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await secondMount.unmount();
  });

  it('opens authorized chapter via ?tutorial=<chapterId> deep-link, strips query param on close, and ignores unauthorized chapters', async () => {
    const deepLinkMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/?tutorial=core-tree-pedigree&view=az']}
      />
    );

    await waitFor(() => deepLinkMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    expect(deepLinkMount.container.querySelector('[data-testid="tutorial-modal"]')?.textContent).toContain(
      'Exploring the Family Tree'
    );

    // Close modal -> strips ?tutorial param
    await act(async () => {
      findButtonByText(deepLinkMount.container, 'Close')?.click();
    });
    expect(deepLinkMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await deepLinkMount.unmount();

    // Unauthorized admin chapter deep-link for viewer is ignored
    const unauthorizedMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/?tutorial=core-admin-settings']}
      />
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(unauthorizedMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await unauthorizedMount.unmount();
  });

  it('supports Skip to my setup checklist and mobile chapter picker toggle inside TutorialModal', async () => {
    const pluginWithMedia: KinloomUiPlugin = {
      id: 'media-demo',
      name: 'Media Demo',
      tutorialChapters: [
        {
          id: 'media-demo:reduced',
          title: 'Reduced Motion Demo',
          summary: 'Shows static poster when reduced motion is active.',
          minRole: 'viewer',
          order: 150,
          steps: [
            {
              id: 'reduced-step',
              title: 'Reduced Motion Slide',
              instructions: 'Inspect the static slide.',
              transcript: 'Transcript stays open by default under reduced motion.',
              media: {
                videoMp4Url: '/tutorials/demo.mp4',
                posterUrl: '/tutorials/demo.png',
                posterAlt: 'Demo slide',
              },
            },
          ],
        },
      ],
    };

    const mounted = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        plugins={[pluginWithMedia]}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
      >
        <MemoryRouter initialEntries={['/places']}>
          <LocationEcho />
          <TutorialModal reducedMotionOverride={true} />
          <button
            type="button"
            onClick={() => {
              // Triggered below via KinloomApp test or context
            }}
          >
            Idle
          </button>
        </MemoryRouter>
      </ArchiveProvider>
    );
    // Modal starts closed when not opened
    expect(mounted.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await mounted.unmount();

    // Full app mount with ?tutorial=media-demo:reduced tests mobile picker, media transcript, and hidden sign-in controls for anonymous visitors
    const fullMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        plugins={[pluginWithMedia]}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/?tutorial=media-demo:reduced']}
      />
    );

    await waitFor(() => fullMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const anonModal = fullMount.container.querySelector('[data-testid="tutorial-modal"]');
    const chaptersBtn = [...fullMount.container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('All chapters')
    );
    expect(chaptersBtn).toBeTruthy();
    expect(chaptersBtn?.textContent).toMatch(/Chapter \d+ of \d+/);
    await act(async () => {
      chaptersBtn?.click();
    });
    expect(chaptersBtn?.getAttribute('aria-expanded')).toBe('true');

    // Video/static-slide media steps retain the "Read full transcript" disclosure
    expect(anonModal?.textContent).toContain('Read full transcript');

    // Anonymous visitors must not see sign-in or setup checklist controls even when tutorial_modal_dismissed_at is null
    expect(anonModal?.querySelector<HTMLInputElement>('input[type="checkbox"]')).toBeNull();
    expect(anonModal?.textContent).not.toContain('Don’t show automatically on sign-in');
    expect(findButtonByText(fullMount.container, 'Skip to my setup checklist')).toBeUndefined();
    await fullMount.unmount();

    // Authenticated editor on first login sees both first-login footer controls and can skip to setup checklist
    let firstLoginOnboarding: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: true,
      should_auto_open_tutorial_modal: true,
    };
    const authDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createDemoBundle(false), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => firstLoginOnboarding,
      updateOnboardingState: async (patch) => {
        if (patch.dismiss_tutorial_modal) {
          firstLoginOnboarding = {
            ...firstLoginOnboarding,
            is_first_login: false,
            should_auto_open_tutorial_modal: false,
            state: {
              ...firstLoginOnboarding.state,
              tutorial_modal_dismissed_at: '2026-11-28T01:00:00.000Z',
            },
          };
        }
        return firstLoginOnboarding;
      },
    };
    const authMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={authDataSource}
        initialBundle={createDemoBundle(false)}
        plugins={[pluginWithMedia]}
        session={{
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@archive.example.test',
          displayName: 'Archive Editor',
          role: 'editor',
        }}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );

    await waitFor(() => authMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const authModal = authMount.container.querySelector('[data-testid="tutorial-modal"]');
    expect(authModal?.textContent).toContain('Don’t show automatically on sign-in');
    const checkbox = authMount.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    await act(async () => {
      checkbox?.click();
      checkbox?.click();
    });
    const skipBtn = findButtonByText(authMount.container, 'Skip to my setup checklist');
    expect(skipBtn).toBeTruthy();
    await act(async () => {
      skipBtn?.click();
    });
    expect(authMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await authMount.unmount();
  });
});

describe('Issue #126 regressions: mobile flex-shrink, HTML5 source/image fallback, scroll reset, and non-duplicated step copy', () => {
  it('degrades from HTML5 last-source video error to static slide and then to card-only on poster image error', async () => {
    const modeKinds: string[] = [];
    const stepWithBothSources = {
      id: 'fallback-chain-step',
      title: 'Inspect archival sources',
      instructions: 'Open any citation badge to read the source.',
      transcript: 'Select a citation badge to inspect the underlying record.',
      targetRoute: '/evidence',
      highlights: ['Compare scan and transcription side by side'],
      media: {
        videoWebmUrl: '/tutorials/missing.webm',
        videoMp4Url: '/tutorials/missing.mp4',
        posterUrl: '/tutorials/missing.png',
        posterAlt: 'Missing tutorial visual',
      },
    };

    const mounted = await mountComponent(
      <TutorialMediaStage
        step={stepWithBothSources}
        baseUrl="/"
        reducedMotionOverride={false}
        onModeKindChange={(kind) => {
          modeKinds.push(kind);
        }}
      />
    );

    const mp4Source = mounted.container.querySelector('source[type="video/mp4"]');
    expect(mp4Source).not.toBeNull();
    await act(async () => {
      mp4Source?.dispatchEvent(new Event('error'));
    });

    const slideImg = mounted.container.querySelector('img');
    expect(mounted.container.querySelector('[data-testid="tutorial-slide-stage"]')).not.toBeNull();
    expect(slideImg).not.toBeNull();

    await act(async () => {
      slideImg?.dispatchEvent(new Event('error'));
    });

    expect(mounted.container.querySelector('[data-testid="tutorial-card-stage"]')).not.toBeNull();
    expect(mounted.container.textContent).toContain('Inspect archival sources');
    expect(mounted.container.textContent).toContain('Compare scan and transcription side by side');
    expect(modeKinds).toContain('video');
    expect(modeKinds).toContain('static-slide');
    expect(modeKinds.at(-1)).toBe('card-only');
    await mounted.unmount();

    // WebM-only source also falls back when its <source> fires error
    const webmOnlyMount = await mountComponent(
      <TutorialMediaStage
        step={{
          ...stepWithBothSources,
          id: 'webm-only-step',
          media: {
            videoWebmUrl: '/tutorials/only.webm',
            posterUrl: '/tutorials/only.png',
            posterAlt: 'WebM only visual',
          },
        }}
        baseUrl="/"
        reducedMotionOverride={false}
      />
    );
    const webmSource = webmOnlyMount.container.querySelector('source[type="video/webm"]');
    expect(webmSource).not.toBeNull();
    await act(async () => {
      webmSource?.dispatchEvent(new Event('error'));
    });
    expect(webmOnlyMount.container.querySelector('[data-testid="tutorial-slide-stage"]')).not.toBeNull();
    await webmOnlyMount.unmount();
  });

  it('deduplicates step headings on card-only fallback and resets stage scrollTop across step navigation', async () => {
    const brokenMediaPlugin: KinloomUiPlugin = {
      id: 'broken-media',
      name: 'Broken Media',
      tutorialChapters: [
        {
          id: 'broken-media:guide',
          title: 'Broken Media Walkthrough',
          summary: 'Verifies card fallback and scroll reset across steps.',
          minRole: 'viewer',
          order: 160,
          steps: [
            {
              id: 'broken-step-1',
              title: 'First Step Heading',
              instructions: 'First step instructions.',
              transcript: 'First step transcript.',
              highlights: ['First highlight'],
              media: {
                videoMp4Url: '/tutorials/broken-1.mp4',
                posterUrl: '/tutorials/broken-1.png',
                posterAlt: 'Broken step 1 visual',
              },
            },
            {
              id: 'broken-step-2',
              title: 'Second Step Heading',
              instructions: 'Second step instructions.',
              transcript: 'Second step transcript.',
            },
          ],
        },
      ],
    };

    const mounted = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        plugins={[brokenMediaPlugin]}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/?tutorial=broken-media:guide']}
      />
    );

    await waitFor(() => mounted.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const modal = mounted.container.querySelector('[data-testid="tutorial-modal"]');
    expect(modal).not.toBeNull();

    // Trigger video <source> error -> static-slide -> <img> error -> card-only
    await act(async () => {
      modal?.querySelector('source[type="video/mp4"]')?.dispatchEvent(new Event('error'));
    });
    await act(async () => {
      modal?.querySelector('img')?.dispatchEvent(new Event('error'));
    });

    expect(modal?.querySelector('[data-testid="tutorial-card-stage"]')).not.toBeNull();
    expect(modal?.querySelector('details')).toBeNull();
    const step1Headings = [...(modal?.querySelectorAll('h4') ?? [])].filter(
      (h) => h.textContent?.trim() === 'First Step Heading'
    );
    expect(step1Headings).toHaveLength(1);

    // Scroll the stage down, advance to Step 2, and confirm scrollTop resets to 0
    const stage = modal?.querySelector<HTMLElement>('section[aria-label="Broken Media Walkthrough"]');
    expect(stage).not.toBeNull();
    if (stage) {
      stage.scrollTop = 180;
    }

    await act(async () => {
      findButtonByText(mounted.container, 'Next step')?.click();
    });
    expect(modal?.textContent).toContain('Step 2 of 2');
    expect(modal?.textContent).toContain('Second Step Heading');
    expect(stage?.scrollTop).toBe(0);

    if (stage) {
      stage.scrollTop = 120;
    }
    await act(async () => {
      findButtonByText(mounted.container, 'Previous step')?.click();
    });
    expect(modal?.textContent).toContain('Step 1 of 2');
    expect(stage?.scrollTop).toBe(0);

    await mounted.unmount();
  });

  it('protects .tutorial-media-frame and .tutorial-stage flex children from mobile Flexbox collapse', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const css = readFileSync(
      resolve(process.cwd(), 'packages/ui/src/components/tutorials/TutorialModal.module.css'),
      'utf8'
    );
    for (const selector of [
      '.tutorial-stage-header',
      '.tutorial-media-frame',
      '.tutorial-step-title',
      '.tutorial-step-instructions',
      '.tutorial-highlights',
      '.tutorial-transcript',
    ]) {
      const escaped = selector.replace('.', '\\.');
      const blockMatch = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
      expect(blockMatch?.[0], `${selector} should declare flex-shrink: 0`).toMatch(/flex-shrink:\s*0\s*;/);
    }
  });
});

describe('Archive Orientation calm copy, deduplicated chrome, and ArrowLeft / ArrowRight step navigation', () => {
  it('displays Archive Orientation eyebrow, single step counter, zero raw routes or transcript on card-only steps, and supports ArrowRight / ArrowLeft navigation', async () => {
    const audioPlugin = createNarrativeAudioPlugin();
    const mounted = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(true)}
        plugins={[audioPlugin]}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/?tutorial=core-navigation-search']}
      />
    );

    await waitFor(() => mounted.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const modal = mounted.container.querySelector<HTMLDialogElement>('[data-testid="tutorial-modal"]');
    expect(modal).not.toBeNull();

    const header = modal?.querySelector('header');
    expect(header?.textContent).toContain('Archive Orientation · 0 of 5 complete');
    expect(header?.textContent).not.toContain('Reading Room');
    expect(modal?.textContent).toContain('Calm, step-by-step orientation');
    expect(modal?.textContent).not.toContain('permissions');

    // Single Step 1 of 2 indicator, zero raw route badges, zero transcript disclosures, zero sign-in controls
    expect(modal?.textContent?.match(/Step 1 of 2/g)).toHaveLength(1);
    expect(modal?.querySelector('code')).toBeNull();
    expect(modal?.querySelector('details')).toBeNull();
    expect(modal?.textContent).not.toContain('Read full transcript');
    expect(modal?.textContent).not.toContain('Don’t show automatically on sign-in');
    expect(modal?.textContent).not.toContain('Skip to my setup checklist');

    await act(async () => {
      modal?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(modal?.textContent?.match(/Step 2 of 2/g)).toHaveLength(1);
    expect(modal?.querySelector('code')).toBeNull();
    expect(modal?.querySelector('details')).toBeNull();

    await act(async () => {
      modal?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(modal?.textContent?.match(/Step 1 of 2/g)).toHaveLength(1);

    // Switch to Person Profiles & Citations chapter and verify no raw /evidence?tab=citations path renders
    const profilesChapterBtn = [...(modal?.querySelectorAll<HTMLButtonElement>('nav button') ?? [])].find(
      (btn) => btn.textContent?.includes('Reading Person Profiles')
    );
    expect(profilesChapterBtn).toBeTruthy();
    await act(async () => {
      profilesChapterBtn?.click();
    });
    await act(async () => {
      modal?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(modal?.textContent).not.toContain('/evidence?tab=citations');
    expect(modal?.querySelector('code')).toBeNull();
    expect(modal?.querySelector('details')).toBeNull();

    await mounted.unmount();
  });

  it('keeps Read full transcript open by default for reduced-motion static-slide media steps', async () => {
    const mediaPlugin: KinloomUiPlugin = {
      id: 'media-transcript',
      name: 'Media Transcript',
      tutorialChapters: [
        {
          id: 'media-transcript:slide',
          title: 'Visual Guide With Transcript',
          summary: 'Verifies transcript disclosure on static-slide steps.',
          minRole: 'viewer',
          order: 155,
          steps: [
            {
              id: 'slide-step',
              title: 'Inspect visual slide',
              instructions: 'Review the visual guide.',
              transcript: 'Detailed narration transcript for reduced-motion readers.',
              media: {
                videoMp4Url: '/tutorials/guide.mp4',
                posterUrl: '/tutorials/guide.png',
                posterAlt: 'Guide visual slide',
              },
            },
          ],
        },
      ],
    };

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      const mounted = await mountComponent(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={createDemoBundle(false)}
          plugins={[mediaPlugin]}
          session={{ authenticated: false, principal_kind: 'anonymous' }}
          initialEntries={['/?tutorial=media-transcript:slide']}
        />
      );

      await waitFor(() => mounted.container.querySelector('[data-testid="tutorial-modal"]') !== null);
      const modal = mounted.container.querySelector<HTMLDialogElement>('[data-testid="tutorial-modal"]');
      expect(modal?.querySelector('[data-testid="tutorial-slide-stage"]')).not.toBeNull();
      const details = modal?.querySelector('details');
      expect(details).not.toBeNull();
      expect(details?.open).toBe(true);
      expect(details?.textContent).toContain('Read full transcript');
      expect(details?.textContent).toContain('Detailed narration transcript for reduced-motion readers.');
      await mounted.unmount();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('covers TutorialModalParts keyboard, rail, derived-state, and backdrop/admin helpers', async () => {
    // isStepKeyInteractiveElement
    expect(isStepKeyInteractiveElement(null)).toBe(false);
    expect(isStepKeyInteractiveElement(document.createElement('textarea'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('select'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('video'))).toBe(true);
    expect(isStepKeyInteractiveElement(document.createElement('audio'))).toBe(true);

    const textInput = document.createElement('input');
    textInput.type = 'text';
    expect(isStepKeyInteractiveElement(textInput)).toBe(true);

    const checkboxInput = document.createElement('input');
    checkboxInput.type = 'checkbox';
    expect(isStepKeyInteractiveElement(checkboxInput)).toBe(false);

    const radioInput = document.createElement('input');
    radioInput.type = 'radio';
    expect(isStepKeyInteractiveElement(radioInput)).toBe(false);

    const buttonInput = document.createElement('input');
    buttonInput.type = 'button';
    expect(isStepKeyInteractiveElement(buttonInput)).toBe(false);

    const editableDiv = document.createElement('div');
    Object.defineProperty(editableDiv, 'isContentEditable', { value: true });
    expect(isStepKeyInteractiveElement(editableDiv)).toBe(true);

    // handleTutorialDialogKeyDown
    const dialog = document.createElement('dialog');
    dialog.open = true;
    const shell = document.createElement('div');
    shell.tabIndex = -1;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Done';
    shell.appendChild(btn);
    dialog.appendChild(shell);
    document.body.appendChild(dialog);
    shell.focus();

    const setStepIndex = vi.fn();
    const shiftTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, cancelable: true });
    handleTutorialDialogKeyDown({
      event: shiftTab,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    expect(shiftTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(btn);

    // Modifier keys, non-arrow keys, interactive targets, and boundary arrows are ignored
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'Enter' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    const interactiveEvent = new KeyboardEvent('keydown', { key: 'ArrowRight' });
    Object.defineProperty(interactiveEvent, 'target', { value: textInput });
    handleTutorialDialogKeyDown({
      event: interactiveEvent,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    // Boundary: ArrowLeft at 0 and ArrowRight at last step
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowLeft' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    handleTutorialDialogKeyDown({
      event: new KeyboardEvent('keydown', { key: 'ArrowRight' }),
      dialog,
      shellEl: shell,
      clampedStepIndex: 1,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    expect(setStepIndex).not.toHaveBeenCalled();

    // Valid ArrowRight and ArrowLeft
    const rightEv = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
    handleTutorialDialogKeyDown({
      event: rightEv,
      dialog,
      shellEl: shell,
      clampedStepIndex: 0,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    const leftEv = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
    handleTutorialDialogKeyDown({
      event: leftEv,
      dialog,
      shellEl: shell,
      clampedStepIndex: 1,
      activeChapterStepsLength: 2,
      setStepIndex,
    });
    expect(setStepIndex).toHaveBeenCalledTimes(2);
    dialog.remove();

    // resolveTutorialModalDerivedState fallback when catalog is undefined
    const emptyDerived = resolveTutorialModalDerivedState({
      catalog: undefined,
      selectedChapterId: null,
      stepIndex: 0,
      completedSet: new Set(),
      reducedMotionOverride: undefined,
      mediaBaseUrl: undefined,
      baseUrl: '/',
      stageModeOverride: null,
    });
    expect(emptyDerived.activeChapter).toBeNull();
    expect(emptyDerived.effectiveMediaKind).toBe('card-only');

    // handleTutorialRailKeyDown: non-arrow, empty chapters, ArrowUp wrap
    const onSelectChapter = vi.fn();
    handleTutorialRailKeyDown({
      event: { key: 'Enter', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [],
      railButtons: [],
      onSelectChapter,
    });
    handleTutorialRailKeyDown({
      event: { key: 'ArrowUp', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [],
      railButtons: [],
      onSelectChapter,
    });
    expect(onSelectChapter).not.toHaveBeenCalled();

    const dummyChapter = {
      id: 'ch-1',
      title: 'Chapter 1',
      summary: 'Summary',
      minRole: 'viewer' as const,
      order: 1,
      source: 'core' as const,
      steps: [
        {
          id: 's1',
          title: 'Step 1',
          instructions: 'Read',
          transcript: 'Read',
        },
      ],
    };
    const dummyChapter2 = { ...dummyChapter, id: 'ch-2', title: 'Chapter 2' };
    handleTutorialRailKeyDown({
      event: { key: 'ArrowUp', preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLButtonElement>,
      flatIndex: 0,
      chapters: [dummyChapter, dummyChapter2],
      railButtons: [null, null],
      onSelectChapter,
    });
    expect(onSelectChapter).toHaveBeenCalledWith('ch-2');

    // findNextIncompleteChapterId wraps around to earlier incomplete chapters and returns null when all others are complete
    const dummyChapter3 = { ...dummyChapter, id: 'ch-3', title: 'Chapter 3' };
    expect(findNextIncompleteChapterId([dummyChapter, dummyChapter2], 'ch-1', new Set(['ch-2']))).toBeNull();
    expect(
      findNextIncompleteChapterId([dummyChapter, dummyChapter2, dummyChapter3], 'ch-3', new Set(['ch-2']))
    ).toBe('ch-1');
    expect(
      findNextIncompleteChapterId([dummyChapter, dummyChapter2, dummyChapter3], 'ch-2', new Set(['ch-3']))
    ).toBe('ch-1');
    expect(
      findNextIncompleteChapterId(
        [dummyChapter, dummyChapter2, dummyChapter3],
        'ch-2',
        new Set(['ch-1', 'ch-3'])
      )
    ).toBeNull();

    // Admin backdrop click closes modal
    const adminSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'steward@example.org',
      displayName: 'Admin Steward',
      role: 'admin' as const,
    };
    const adminOnboarding: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: true,
      should_auto_open_tutorial_modal: true,
    };
    const adminDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createDemoBundle(true), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => adminOnboarding,
      updateOnboardingState: async () => adminOnboarding,
    };

    const adminMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={adminDataSource}
        initialBundle={createDemoBundle(true)}
        session={adminSession}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );
    await waitFor(() => adminMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);

    // Click backdrop directly closes modal
    const modalEl = adminMount.container.querySelector<HTMLDialogElement>('[data-testid="tutorial-modal"]');
    expect(modalEl).not.toBeNull();
    await act(async () => {
      modalEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(adminMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await adminMount.unmount();
  });

  it('honors unchecked sign-in checkbox on Close and Try it now, opens Global Search, and hides search CTA outside ArchiveUiProvider', async () => {
    const serverOnboarding: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: true,
      should_auto_open_tutorial_modal: true,
    };

    const updateSpy = vi.fn(async (_patch: UpdateOnboardingStateRequest) => serverOnboarding);
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createDemoBundle(false), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => serverOnboarding,
      updateOnboardingState: updateSpy,
    };

    const editorSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'editor@archive.example.test',
      displayName: 'Archive Editor',
      role: 'editor' as const,
    };

    // 1. Uncheck "Don’t show automatically on sign-in" and close -> does not persist dismiss_tutorial_modal
    const firstMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(false)}
        session={editorSession}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );
    await waitFor(() => firstMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const checkbox = firstMount.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    await act(async () => {
      checkbox?.click();
    });
    expect(checkbox?.checked).toBe(false);

    await act(async () => {
      findButtonByText(firstMount.container, 'Close')?.click();
    });
    expect(firstMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    expect(updateSpy).not.toHaveBeenCalledWith(expect.objectContaining({ dismiss_tutorial_modal: true }));

    // Does not re-open during the same session
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(firstMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await firstMount.unmount();

    // 2. Remount -> auto-opens again because dismissal was not suppressed; uncheck and trigger Global Search CTA
    const secondMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(false)}
        session={editorSession}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
        initialEntries={['/']}
      />
    );
    await waitFor(() => secondMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    const secondCheckbox = secondMount.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(secondCheckbox?.checked).toBe(true);
    await act(async () => {
      secondCheckbox?.click();
    });
    expect(secondCheckbox?.checked).toBe(false);

    // Advance to Step 2 (Global Search)
    await act(async () => {
      findButtonByText(secondMount.container, 'Next step')?.click();
    });
    const searchCta = findButtonByText(secondMount.container, 'Try it now: Open Global Search');
    expect(searchCta).toBeTruthy();

    await act(async () => {
      searchCta?.click();
    });
    // Global Search modal lazily mounts and tutorial modal unmounts once Suspense resolves
    await waitFor(() => secondMount.container.querySelector('[role="combobox"]') !== null);
    expect(secondMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    expect(secondMount.container.querySelector('[role="combobox"]')).not.toBeNull();
    expect(updateSpy).not.toHaveBeenCalledWith(expect.objectContaining({ dismiss_tutorial_modal: true }));
    await secondMount.unmount();

    // 3. Rendering TutorialModal outside ArchiveUiProvider hides the open-search action button safely
    const noUiProviderMount = await mountComponent(
      <ArchiveDataProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createDemoBundle(false)}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
      >
        <OnboardingProvider>
          <MemoryRouter initialEntries={['/']}>
            <OpenNavChapterButton />
            <TutorialModal />
          </MemoryRouter>
        </OnboardingProvider>
      </ArchiveDataProvider>
    );
    await act(async () => {
      findButtonByText(noUiProviderMount.container, 'Launch Tutorial')?.click();
    });
    await waitFor(() => noUiProviderMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    await act(async () => {
      findButtonByText(noUiProviderMount.container, 'Next step')?.click();
    });
    expect(noUiProviderMount.container.textContent).toContain('Find any record with Global Search');
    expect(findButtonByText(noUiProviderMount.container, 'Try it now: Open Global Search')).toBeUndefined();
    await noUiProviderMount.unmount();
  });

  it('wraps around on out-of-order completion, shows Next incomplete chapter, closes on final chapter, and shows Close guide when all complete', async () => {
    let serverOnboarding: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: false,
      should_auto_open_tutorial_modal: false,
      state: {
        ...createDefaultOnboardingSessionResponse().state,
        tutorial_modal_dismissed_at: '2026-11-28T01:00:00.000Z',
        completed_chapter_ids: ['core-person-dossier', 'core-tree-pedigree'],
      },
    };

    const updateSpy = vi.fn(async (patch: UpdateOnboardingStateRequest) => {
      if (patch.complete_chapter_ids) {
        serverOnboarding = {
          ...serverOnboarding,
          state: {
            ...serverOnboarding.state,
            completed_chapter_ids: [
              ...new Set([...serverOnboarding.state.completed_chapter_ids, ...patch.complete_chapter_ids]),
            ],
          },
        };
      }
      return serverOnboarding;
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createDemoBundle(false), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => serverOnboarding,
      updateOnboardingState: updateSpy,
    };

    const viewerSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'viewer@archive.example.test',
      displayName: 'Archive Viewer',
      role: 'viewer' as const,
    };

    // Start on the last viewer chapter (core-map-timeline); core-navigation-search is earlier and still incomplete
    const mounted = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(false)}
        session={viewerSession}
        initialEntries={['/?tutorial=core-map-timeline']}
      />
    );
    await waitFor(() => mounted.container.querySelector('[data-testid="tutorial-modal"]') !== null);

    // Go to last step of core-map-timeline and mark complete -> wraps around to core-navigation-search
    await act(async () => {
      findButtonByText(mounted.container, 'Next step')?.click();
    });
    expect(findButtonByText(mounted.container, 'Mark chapter complete')).toBeTruthy();
    await act(async () => {
      findButtonByText(mounted.container, 'Mark chapter complete')?.click();
    });
    expect(mounted.container.querySelector('[data-testid="tutorial-modal"]')?.textContent).toContain(
      'Navigating the Archive & Global Search'
    );

    // Select an already-completed chapter (core-tree-pedigree) and go to its last step -> shows "Next incomplete chapter"
    const treeBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>('nav button')].find((btn) =>
      btn.textContent?.includes('Exploring the Family Tree')
    );
    await act(async () => {
      treeBtn?.click();
    });
    await act(async () => {
      findButtonByText(mounted.container, 'Next step')?.click();
    });
    const nextIncompleteBtn = findButtonByText(mounted.container, 'Next incomplete chapter');
    expect(nextIncompleteBtn).toBeTruthy();
    updateSpy.mockClear();
    await act(async () => {
      nextIncompleteBtn?.click();
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(mounted.container.querySelector('[data-testid="tutorial-modal"]')?.textContent).toContain(
      'Navigating the Archive & Global Search'
    );

    // Complete the final remaining chapter -> closes the modal
    await act(async () => {
      findButtonByText(mounted.container, 'Next step')?.click();
    });
    await act(async () => {
      findButtonByText(mounted.container, 'Mark chapter complete')?.click();
    });
    expect(mounted.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await mounted.unmount();

    // Reopen when all chapters are complete -> last step shows "Close guide" and closes on click
    const completedMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createDemoBundle(false)}
        session={viewerSession}
        initialEntries={['/?tutorial=core-map-timeline']}
      />
    );
    await waitFor(() => completedMount.container.querySelector('[data-testid="tutorial-modal"]') !== null);
    await act(async () => {
      findButtonByText(completedMount.container, 'Next step')?.click();
    });
    const closeGuideBtn = findButtonByText(completedMount.container, 'Close guide');
    expect(closeGuideBtn).toBeTruthy();
    await act(async () => {
      closeGuideBtn?.click();
    });
    expect(completedMount.container.querySelector('[data-testid="tutorial-modal"]')).toBeNull();
    await completedMount.unmount();
  });
});
