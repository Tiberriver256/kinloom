/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AdminDataSource,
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
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpWikiDataSource } from '../adapters/httpWikiDataSource.js';
import { createStaticArchiveDataSource } from '../adapters/staticDemoDataSource.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { useOnboarding } from '../context/OnboardingContext.js';
import { KinloomApp } from '../KinloomApp.js';
import { AdminPage } from '../pages/AdminPage.js';
import { EvidencePage } from '../pages/EvidencePage.js';
import { IndexPage } from '../pages/IndexPage.js';
import { TimePage } from '../pages/TimePage.js';
import { TreePage } from '../pages/TreePage.js';
import { createNarrativeAudioPlugin } from '../plugins/narrativeAudioPlugin.js';
import type { KinloomOnboardingContext, KinloomUiPlugin } from '../plugins/types.js';
import {
  resolveDynamicPluginOnboardingSteps,
  validateAndCompileUiPlugins,
} from '../plugins/validatePlugins.js';
import { ExplorerTopBar } from './ExplorerTopBar.js';
import { KeyboardShortcutsDialog } from './GuideOverlays.js';
import { TutorialModal } from './tutorials/TutorialModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Heritage Archive',
    familyName: 'Synthetic Family',
    gedcomSourceName: 'ONBOARDING_UI_TEST',
  },
});

const EMPTY_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
}).bundle;

function createSeededBundle(withNarratedAudio = false): ArchiveBundle {
  return compileArchive({
    siteConfig: SITE_CONFIG,
    mode: 'public',
    people: [
      {
        id: 'p_arthur',
        slug: 'arthur-hale',
        full_name: 'Arthur Hale',
        given_name: 'Arthur',
        surname: 'Hale',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1848',
        death_edtf: '1918',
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
        id: 'ev_1880',
        title: '1880 Residence',
        summary: '1880 Springfield residence',
        scope: 'personal',
        event_kind: 'residence_anchor',
        edtf_date: '1880',
        place_id: 'pl_springfield',
        participants: [{ person_id: 'p_arthur', role: 'primary' }],
        sources: [],
      },
    ],
    sources: [],
    kinship: [],
    narratives: withNarratedAudio
      ? [
          {
            id: 'nar_arthur',
            slug: 'arthur-story',
            title: 'Arthur Hale Biography',
            kind: 'biography',
            subject_person_id: 'p_arthur',
            person_ids: ['p_arthur'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            body_md: 'A synthetic biography.',
            extensions: {
              narrative_audio: {
                file: 'audio/arthur.mp3',
                duration_seconds: 95,
              },
            },
          },
        ]
      : [],
  }).bundle;
}

const LauncherRegistrar: React.FC<{ readonly onLaunch: (chapterId?: string) => void }> = ({ onLaunch }) => {
  const { registerTutorialLauncher } = useOnboarding();
  useEffect(() => registerTutorialLauncher(onLaunch), [registerTutorialLauncher, onLaunch]);
  return null;
};

const OnboardingChecklistCountProbe: React.FC = () => {
  const { checklist } = useOnboarding();
  return <span data-testid="onboarding-checklist-total">{checklist.totalCount}</span>;
};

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

describe('UI plugin onboarding seam validation and Narrative Audio reference step', () => {
  it('validates static onboardingSteps fail-fast with RangeError on invalid shapes, core: spoofing, duplicates, and unsafe routes', () => {
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-prefix',
          name: 'Bad Prefix',
          onboardingSteps: [{ id: 'core:spoof', title: 'Spoof', description: 'Cannot use core:' }],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'dup-a',
          name: 'Dup A',
          onboardingSteps: [{ id: 'shared:step', title: 'A', description: 'Desc A' }],
        },
        {
          id: 'dup-b',
          name: 'Dup B',
          onboardingSteps: [{ id: 'shared:step', title: 'B', description: 'Desc B' }],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-route',
          name: 'Bad Route',
          onboardingSteps: [
            {
              id: 'bad-route:step',
              title: 'Unsafe',
              description: 'Unsafe route',
              targetRoute: 'javascript:alert(1)',
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-action',
          name: 'Bad Action',
          onboardingSteps: [
            {
              id: 'bad-action:step',
              title: 'Unsafe Action',
              description: 'Unsafe route action',
              action: { kind: 'route', to: '//evil.example', label: 'Go' },
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-empty-roles',
          name: 'Empty Roles',
          onboardingSteps: [
            {
              id: 'bad-empty-roles:step',
              title: 'Empty roles',
              description: 'Roles cannot be empty',
              roles: [],
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-tutorial',
          name: 'Bad Tutorial',
          onboardingSteps: [
            {
              id: 'bad-tutorial:step',
              title: 'Bad tut',
              description: 'Blank chapter',
              action: { kind: 'tutorial', chapterId: '  ', label: 'Watch' },
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'bad-label',
          name: 'Bad Label',
          onboardingSteps: [
            {
              id: 'bad-label:step',
              title: 'Bad label',
              description: 'Blank label',
              action: { kind: 'callback', label: ' ', onActivate: () => {} },
            },
          ],
        },
      ])
    ).toThrow(RangeError);

    const compiled = validateAndCompileUiPlugins([
      {
        id: 'plugin-z',
        name: 'Plugin Z',
        onboardingSteps: [
          {
            id: 'plugin-z:second',
            title: 'Second',
            description: 'Order 210',
            order: 210,
            targetRoute: '/z',
          },
        ],
      },
      {
        id: 'plugin-a',
        name: 'Plugin A',
        onboardingSteps: [
          {
            id: 'plugin-a:first',
            title: 'First',
            description: 'Order 150',
            order: 150,
            targetRoute: '/a',
          },
        ],
      },
    ]);
    expect(compiled.onboardingSteps.map((s) => s.id)).toEqual(['plugin-a:first', 'plugin-z:second']);
  });

  it('fault-isolates dynamic getOnboardingSteps and resolves Narrative Audio step only when narrated biographies exist', () => {
    const audioPlugin = createNarrativeAudioPlugin();
    const throwingPlugin: KinloomUiPlugin = {
      id: 'broken-dynamic',
      name: 'Broken Dynamic',
      getOnboardingSteps() {
        throw new Error('dynamic failure');
      },
    };
    const spoofPlugin: KinloomUiPlugin = {
      id: 'spoof-dynamic',
      name: 'Spoof Dynamic',
      getOnboardingSteps() {
        return [{ id: 'core:fake', title: 'Fake', description: 'Blocked' }];
      },
    };

    const baseCtx: KinloomOnboardingContext = {
      bundle: createSeededBundle(false),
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
      completedStepIds: new Set(),
    };

    expect(
      resolveDynamicPluginOnboardingSteps([audioPlugin, throwingPlugin, spoofPlugin], new Set(), baseCtx)
    ).toEqual([]);

    const withAudio = resolveDynamicPluginOnboardingSteps(
      [audioPlugin, throwingPlugin, spoofPlugin],
      new Set(),
      { ...baseCtx, bundle: createSeededBundle(true) }
    );
    expect(withAudio).toHaveLength(1);
    expect(withAudio[0]?.id).toBe('kinloom-narrative-audio:listen-biography');
    expect(withAudio[0]?.action).toEqual({
      kind: 'route',
      to: '/person/arthur-hale',
      label: 'Listen on Arthur Hale',
    });
  });
});

async function waitForLazyText(root: ParentNode, expectedText: string, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!(root.textContent ?? '').includes(expectedText) && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  return (root.textContent ?? '').includes(expectedText);
}

describe('OnboardingChecklistCard, Guide menu, persistence, and contextual empty states', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('renders viewer checklist, persists dismissal in localStorage, reopens via Guide menu, opens shortcuts/guide dialogs, and resets progress', async () => {
    const callbackSpy = vi.fn();
    const extraPlugins: KinloomUiPlugin[] = [
      {
        id: 'plugin-extra',
        name: 'Extra Guides',
        onboardingSteps: [
          {
            id: 'plugin-extra:one',
            title: 'Extra Guide 1',
            description: 'First extra step',
            targetRoute: '/places',
          },
          {
            id: 'plugin-extra:two',
            title: 'Extra Guide 2',
            description: 'Overflow extra step',
            action: { kind: 'callback', label: 'Run callback', onActivate: callbackSpy },
          },
        ],
      },
    ];

    const firstMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        plugins={extraPlugins}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/']}
      />
    );

    // Fresh landing on / renders the synchronous frontispiece Getting Started Checklist trigger without an inline strip
    const initialTrigger = firstMount.container.querySelector<HTMLButtonElement>(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(initialTrigger).toBeTruthy();
    expect(initialTrigger?.textContent).toBe('Getting Started Checklist');
    expect(firstMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(await waitForLazyText(firstMount.container, 'Guide')).toBe(true);
    expect(initialTrigger?.textContent).toBe('Getting Started Checklist');
    expect(findButtonByText(firstMount.container, 'Guide')).toBeTruthy();
    await act(async () => {
      initialTrigger?.click();
    });
    expect(await waitForLazyText(firstMount.container, 'Explore this family archive')).toBe(true);
    const card = firstMount.container.querySelector('[data-testid="onboarding-checklist-card"]');
    expect(card?.textContent).toContain('Getting Started Checklist · Reader');
    expect(card?.textContent).toContain('Explore this family archive');
    expect(card?.textContent).toContain('0 of 6 steps completed');
    expect(firstMount.container.querySelector('[data-testid="onboarding-live-region"]')?.textContent).toBe(
      'Getting Started checklist expanded.'
    );
    expect(findButtonByText(firstMount.container, 'Guide')).toBeTruthy();

    // Overflow plugin step is collapsed under "More plugin guides (+1)"
    const moreBtn = findButtonByText(firstMount.container, 'More plugin guides (+1)');
    expect(moreBtn).toBeTruthy();
    await act(async () => {
      moreBtn?.click();
    });
    expect(firstMount.container.textContent).toContain('Extra Guide 2');

    const cbBtn = findButtonByText(firstMount.container, 'Run callback');
    await act(async () => {
      cbBtn?.click();
    });
    expect(callbackSpy).toHaveBeenCalledTimes(1);

    // Mark a step complete
    const checkBtn = findButtonByText(firstMount.container, 'Mark "Explore the family tree" as completed');
    await act(async () => {
      checkBtn?.click();
    });
    expect(firstMount.container.textContent).toContain('1 of 6 steps completed');

    // Collapse closes the drawer while keeping the frontispiece trigger updated and announces via persistent live region
    await act(async () => {
      findButtonByText(firstMount.container, 'Collapse')?.click();
    });
    expect(firstMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    const triggerAfterCollapse = firstMount.container.querySelector<HTMLButtonElement>(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(triggerAfterCollapse).toBeTruthy();
    expect(triggerAfterCollapse?.textContent).toBe('Getting Started Checklist');
    expect(firstMount.container.textContent).not.toContain('Explore this family archive');
    expect(firstMount.container.querySelector('[data-testid="onboarding-live-region"]')?.textContent).toBe(
      'Getting Started checklist collapsed.'
    );
    expect(findButtonByText(firstMount.container, 'Guide')).toBeTruthy();
    await act(async () => {
      triggerAfterCollapse?.click();
    });
    expect(
      firstMount.container.querySelector('[data-testid="onboarding-checklist-card"]')?.textContent
    ).toContain('Explore this family archive');
    await act(async () => {
      findButtonByText(firstMount.container, 'Dismiss checklist')?.click();
    });
    expect(firstMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(firstMount.container.querySelector('[data-testid="frontispiece-guide-trigger"]')).toBeNull();
    expect(firstMount.container.querySelector('[data-testid="onboarding-live-region"]')?.textContent).toBe(
      'Getting Started checklist dismissed.'
    );
    await firstMount.unmount();

    const secondMount = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        plugins={extraPlugins}
        session={{ authenticated: false, principal_kind: 'anonymous' }}
        initialEntries={['/']}
      />
    );
    expect(secondMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(secondMount.container.querySelector('[data-testid="frontispiece-guide-trigger"]')).toBeNull();

    // Open Guide dropdown in ExplorerTopBar and navigate with ArrowDown + Escape
    const guideBtn = findButtonByText(secondMount.container, 'Guide');
    expect(guideBtn).toBeTruthy();
    await act(async () => {
      guideBtn?.click();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(secondMount.container.querySelector('[role="menu"][aria-label="Guide and help"]')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(secondMount.container.querySelector('[role="menu"][aria-label="Guide and help"]')).toBeNull();
    expect(document.activeElement).toBe(guideBtn);

    // Reopen checklist via Guide menu (expands directly to full checklist)
    await act(async () => {
      guideBtn?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Getting Started Checklist')?.click();
    });
    const reopenedCard = secondMount.container.querySelector('[data-testid="onboarding-checklist-card"]');
    expect(reopenedCard).toBeTruthy();
    expect(reopenedCard?.textContent).toContain('Explore this family archive');

    // Topbar Guide trigger stays persistent while inline checklist is open
    expect(findButtonByText(secondMount.container, 'Guide')).toBeTruthy();

    // Collapse closes the drawer while keeping the frontispiece trigger visible, then reopen via Guide menu
    await act(async () => {
      findButtonByText(secondMount.container, 'Collapse')?.click();
    });
    expect(secondMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    const recollapsedTrigger = secondMount.container.querySelector(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(recollapsedTrigger).toBeTruthy();
    expect(recollapsedTrigger?.textContent).toBe('Getting Started Checklist');
    expect(secondMount.container.textContent).not.toContain('Explore this family archive');
    expect(secondMount.container.querySelector('[data-testid="onboarding-live-region"]')?.textContent).toBe(
      'Getting Started checklist collapsed.'
    );
    await act(async () => {
      findButtonByText(secondMount.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Getting Started Checklist')?.click();
    });
    expect(
      secondMount.container.querySelector('[data-testid="onboarding-checklist-card"]')?.textContent
    ).toContain('Explore this family archive');

    // Open Keyboard Shortcuts dialog directly via persistent Guide menu while checklist is open
    await act(async () => {
      findButtonByText(secondMount.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Keyboard Shortcuts')?.click();
    });
    expect(await waitForLazyText(secondMount.container, 'Open global archive search')).toBe(true);
    await act(async () => {
      findButtonByText(secondMount.container, 'Close')?.click();
    });

    // Open Archive Guide modal via Guide menu and mark chapter complete
    await act(async () => {
      findButtonByText(secondMount.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Archive Guide')?.click();
    });
    expect(await waitForLazyText(secondMount.container, 'Kinloom Archive Guide')).toBe(true);
    await act(async () => {
      findButtonByText(secondMount.container, 'Next step')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Mark chapter complete')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Close')?.click();
    });

    // Reset Tutorial & Onboarding Progress clears completed steps and keeps checklist open
    await act(async () => {
      findButtonByText(secondMount.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(secondMount.container, 'Reset Tutorial & Onboarding Progress')?.click();
    });
    expect(
      secondMount.container.querySelector('[data-testid="onboarding-checklist-card"]')?.textContent
    ).toContain('0 of 6 steps completed');
    await secondMount.unmount();
  });

  it('delegates Guide open to a #53 registered tutorial launcher and syncs authenticated user progress via ArchiveDataSource', async () => {
    const launcherSpy = vi.fn();
    let storedResponse: OnboardingSessionResponse = {
      ...createDefaultOnboardingSessionResponse(),
      is_first_login: true,
      should_auto_open_tutorial_modal: true,
    };

    const updateSpy = vi.fn(async (patch: UpdateOnboardingStateRequest) => {
      storedResponse = {
        ...storedResponse,
        state: {
          ...storedResponse.state,
          checklist_visibility: patch.dismiss_checklist
            ? 'dismissed'
            : (patch.checklist_visibility ?? storedResponse.state.checklist_visibility),
          completed_step_ids: [
            ...new Set([...storedResponse.state.completed_step_ids, ...(patch.complete_step_ids ?? [])]),
          ],
        },
      };
      return storedResponse;
    });

    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: createSeededBundle(false), etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getOnboardingState: async () => storedResponse,
      updateOnboardingState: updateSpy,
    };

    const mounted = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        dataSource={dataSource}
        initialBundle={createSeededBundle(false)}
        session={{
          authenticated: true,
          principal_kind: 'user',
          email: 'editor@archive.example',
          displayName: 'Archive Editor',
          role: 'editor',
        }}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
      >
        <MemoryRouter initialEntries={['/']}>
          <LauncherRegistrar onLaunch={launcherSpy} />
          <ExplorerTopBar />
          <IndexPage />
          <KeyboardShortcutsDialog />
          <TutorialModal />
        </MemoryRouter>
      </ArchiveProvider>
    );

    const editorTrigger = mounted.container.querySelector<HTMLButtonElement>(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(editorTrigger).toBeTruthy();
    expect(editorTrigger?.textContent).toBe('Getting Started Checklist');
    expect(mounted.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(mounted.container.textContent).not.toContain('Make your first archival contribution');
    await act(async () => {
      editorTrigger?.click();
      await Promise.resolve();
    });
    expect(await waitForLazyText(mounted.container, 'Make your first archival contribution')).toBe(true);
    expect(
      mounted.container.querySelector('[data-testid="onboarding-checklist-card"]')?.textContent
    ).toContain('Getting Started Checklist · Contributor');

    // Topbar Guide stays visible while Contributor checklist drawer is open
    expect(findButtonByText(mounted.container, 'Guide')).toBeTruthy();
    await act(async () => {
      findButtonByText(mounted.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(mounted.container, 'Archive Guide')?.click();
    });
    expect(launcherSpy).toHaveBeenCalledTimes(1);

    // Collapse closes the drawer while keeping the frontispiece Getting Started Checklist trigger visible
    await act(async () => {
      findButtonByText(mounted.container, 'Collapse')?.click();
      await Promise.resolve();
    });
    expect(mounted.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    const editorRecollapsed = mounted.container.querySelector('[data-testid="frontispiece-guide-trigger"]');
    expect(editorRecollapsed).toBeTruthy();
    expect(editorRecollapsed?.textContent).toBe('Getting Started Checklist');
    expect(mounted.container.textContent).not.toContain('Make your first archival contribution');
    expect(mounted.container.querySelector('[data-testid="onboarding-live-region"]')?.textContent).toBe(
      'Getting Started checklist collapsed.'
    );
    expect(findButtonByText(mounted.container, 'Guide')).toBeTruthy();
    await act(async () => {
      findButtonByText(mounted.container, 'Guide')?.click();
    });
    await act(async () => {
      findButtonByText(mounted.container, 'Getting Started Checklist')?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain('Make your first archival contribution');

    await act(async () => {
      findButtonByText(mounted.container, 'Mark "Inspect revision history" as completed')?.click();
      await Promise.resolve();
    });
    expect(updateSpy).toHaveBeenCalledWith({ checklist_visibility: 'collapsed' });
    expect(updateSpy).toHaveBeenCalledWith({ checklist_visibility: 'open' });
    expect(updateSpy).toHaveBeenCalledWith({ complete_step_ids: ['core:editor:review-changes'] });
    await mounted.unmount();
  });

  it('shows frontispiece trigger for invite_viewer, announces dismiss via persistent live region, and skips checklist model when dismissed', async () => {
    const inviteMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        session={{
          authenticated: true,
          principal_kind: 'invite_viewer',
          inviteLabel: 'Shared by Clara Alder',
          role: 'viewer',
        }}
      >
        <MemoryRouter initialEntries={['/']}>
          <IndexPage />
          <OnboardingChecklistCountProbe />
        </MemoryRouter>
      </ArchiveProvider>
    );

    const trigger = inviteMount.container.querySelector<HTMLButtonElement>(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(trigger).toBeTruthy();
    expect(trigger?.textContent).toBe('Getting Started Checklist');
    expect(inviteMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();

    await act(async () => {
      trigger?.click();
    });
    expect(await waitForLazyText(inviteMount.container, 'Explore this family archive')).toBe(true);
    await act(async () => {
      findButtonByText(inviteMount.container, 'Dismiss checklist')?.click();
    });
    expect(inviteMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(inviteMount.container.querySelector('[data-testid="frontispiece-guide-trigger"]')).toBeNull();
    const liveRegion = inviteMount.container.querySelector('[data-testid="onboarding-live-region"]');
    expect(liveRegion?.tagName).toBe('OUTPUT');
    expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
    expect(liveRegion?.textContent).toBe('Getting Started checklist dismissed.');
    await inviteMount.unmount();

    // Remounting with dismissed state persisted in localStorage skips mounting checklist and keeps model unloaded
    const dismissedMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        session={{
          authenticated: true,
          principal_kind: 'invite_viewer',
          inviteLabel: 'Shared by Clara Alder',
          role: 'viewer',
        }}
      >
        <MemoryRouter initialEntries={['/']}>
          <IndexPage />
          <OnboardingChecklistCountProbe />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(dismissedMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(dismissedMount.container.querySelector('[data-testid="frontispiece-guide-trigger"]')).toBeNull();
    expect(
      dismissedMount.container.querySelector('[data-testid="onboarding-checklist-total"]')?.textContent
    ).toBe('0');
    await dismissedMount.unmount();
  });

  it('keeps the live region mounted across repeated identical announcements and hides admin checklist chrome on IndexPage', async () => {
    const viewerMount = await mountComponent(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={createSeededBundle(false)}>
        <MemoryRouter initialEntries={['/']}>
          <IndexPage />
        </MemoryRouter>
      </ArchiveProvider>
    );

    const liveRegionBefore = viewerMount.container.querySelector('[data-testid="onboarding-live-region"]');
    expect(liveRegionBefore?.tagName).toBe('OUTPUT');
    expect(liveRegionBefore?.getAttribute('aria-live')).toBe('polite');
    expect(liveRegionBefore?.textContent).toBe('');

    const viewerTrigger = viewerMount.container.querySelector<HTMLButtonElement>(
      '[data-testid="frontispiece-guide-trigger"]'
    );
    expect(viewerTrigger).toBeTruthy();
    expect(viewerTrigger?.textContent).toBe('Getting Started Checklist');
    expect(viewerMount.container.textContent).not.toContain('Getting Started Checklist · Admin');
    expect(viewerMount.container.textContent).not.toContain('Verify your Kinloom archive');

    await act(async () => {
      viewerTrigger?.click();
    });
    expect(await waitForLazyText(viewerMount.container, 'Explore this family archive')).toBe(true);

    const stepButtons = Array.from(
      viewerMount.container.querySelectorAll<HTMLButtonElement>('button')
    ).filter((btn) => (btn.getAttribute('aria-label') ?? '').startsWith('Mark "'));
    expect(stepButtons.length).toBeGreaterThanOrEqual(2);

    await act(async () => {
      stepButtons[0]?.click();
    });
    const liveRegionAfterFirst = viewerMount.container.querySelector(
      '[data-testid="onboarding-live-region"]'
    );
    const firstChildSpan = liveRegionAfterFirst?.firstElementChild;
    expect(liveRegionAfterFirst).toBe(liveRegionBefore);
    expect(liveRegionAfterFirst?.textContent).toBe('Onboarding step marked complete.');
    expect(firstChildSpan?.tagName).toBe('SPAN');

    await act(async () => {
      stepButtons[1]?.click();
    });
    const liveRegionAfterSecond = viewerMount.container.querySelector(
      '[data-testid="onboarding-live-region"]'
    );
    const secondChildSpan = liveRegionAfterSecond?.firstElementChild;
    expect(liveRegionAfterSecond).toBe(liveRegionBefore);
    expect(liveRegionAfterSecond?.textContent).toBe('Onboarding step marked complete.');
    expect(secondChildSpan?.tagName).toBe('SPAN');
    expect(secondChildSpan).not.toBe(firstChildSpan);
    await viewerMount.unmount();

    const adminOnIndexMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        session={{
          authenticated: true,
          principal_kind: 'user',
          email: 'admin@archive.example',
          displayName: 'Archive Admin',
          role: 'admin',
        }}
        capabilities={{ canEdit: true, canManageSite: true, hasRevisionHistory: true }}
      >
        <MemoryRouter initialEntries={['/']}>
          <IndexPage />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(adminOnIndexMount.container.querySelector('[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(
      adminOnIndexMount.container.querySelector('[data-testid="frontispiece-guide-trigger"]')
    ).toBeNull();
    expect(adminOnIndexMount.container.textContent).not.toContain('Getting Started Checklist');
    await adminOnIndexMount.unmount();
  });

  it('renders contextual empty states with role-appropriate CTAs on IndexPage, TreePage, TimePage, EvidencePage, and AdminPage', async () => {
    const adminClient: AdminDataSource = {
      listUsers: async () => [],
      updateUserRole: async (email, input) => ({
        email,
        display_name: 'Admin',
        role: input.role,
        added_by: 'bootstrap',
        added_at: '2026-11-27T00:00:00.000Z',
        last_login_at: '2026-11-27T00:00:00.000Z',
      }),
      listInvites: async () => [],
      createInvite: async ({ label }) => ({
        invite: {
          token: 'inv_1',
          label,
          created_by: 'admin@archive.example',
          created_at: '2026-11-27T00:00:00.000Z',
          expires_at: null,
          revoked_at: null,
          uses: 0,
          last_used_at: null,
        },
        invite_url: 'https://archive.example/invite/inv_1',
      }),
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async ({ label, scope }) => ({
        token_id: 'tok_1',
        label,
        scope,
        plaintext_secret: 'secret_1',
      }),
      revokeAgentToken: async () => {},
    };

    const adminSession = {
      authenticated: true,
      principal_kind: 'user' as const,
      email: 'admin@archive.example',
      displayName: 'Archive Admin',
      role: 'admin' as const,
    };
    const adminCaps = { canEdit: true, canManageSite: true, hasRevisionHistory: true };

    // IndexPage empty archive
    const indexMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={EMPTY_BUNDLE}
        session={adminSession}
        capabilities={adminCaps}
      >
        <MemoryRouter initialEntries={['/']}>
          <IndexPage />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(indexMount.container.textContent).toContain('Start your family archive');
    expect(findButtonByText(indexMount.container, '+ Add first person')).toBeTruthy();
    expect(indexMount.container.textContent).toContain('Open archive settings');
    await indexMount.unmount();

    // TreePage empty archive
    const treeMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={EMPTY_BUNDLE}
        session={adminSession}
        capabilities={adminCaps}
      >
        <MemoryRouter initialEntries={['/tree']}>
          <TreePage />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(treeMount.container.textContent).toContain('Your family tree is ready for its first branch');
    expect(findButtonByText(treeMount.container, '+ Add first person')).toBeTruthy();
    expect(findButtonByText(treeMount.container, 'Watch Tree tutorial')).toBeTruthy();
    await treeMount.unmount();

    // TimePage empty archive
    const timeMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={EMPTY_BUNDLE}
        session={adminSession}
        capabilities={adminCaps}
      >
        <MemoryRouter initialEntries={['/time']}>
          <TimePage />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(timeMount.container.textContent).toContain('No dated milestones recorded yet');
    expect(timeMount.container.textContent).toContain('Add a person or milestone');
    await timeMount.unmount();

    // EvidencePage empty sources & media tabs
    const evidenceMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={EMPTY_BUNDLE}
        session={adminSession}
        capabilities={adminCaps}
      >
        <MemoryRouter initialEntries={['/evidence?tab=citations']}>
          <EvidencePage />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(evidenceMount.container.textContent).toContain('No sources have been cataloged yet.');
    expect(evidenceMount.container.textContent).toContain('Add a source on a record');
    const mediaTabBtn = [...evidenceMount.container.querySelectorAll('[role="tab"]')].find((el) =>
      el.textContent?.includes('Photos & Documents')
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      mediaTabBtn?.click();
    });
    expect(evidenceMount.container.textContent).toContain('No archival scans or photographs yet');
    expect(evidenceMount.container.textContent).toContain('Upload scan from a profile');
    await evidenceMount.unmount();

    // AdminPage renders Admin Setup checklist plus contextual empty states for Invites & Tokens
    const adminMount = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={EMPTY_BUNDLE}
        session={adminSession}
        capabilities={adminCaps}
      >
        <MemoryRouter initialEntries={['/admin']}>
          <AdminPage adminClient={adminClient} />
        </MemoryRouter>
      </ArchiveProvider>
    );
    expect(adminMount.container.textContent).toContain('Getting Started Checklist');
    expect(adminMount.container.textContent).toContain('Admin');
    expect(findButtonByText(adminMount.container, 'Guide')).toBeTruthy();
    await act(async () => {
      findButtonByText(adminMount.container, 'Open')?.click();
    });
    expect(adminMount.container.textContent).toContain('Getting Started Checklist · Admin');
    expect(adminMount.container.textContent).toContain('Verify your Kinloom archive');
    expect(findButtonByText(adminMount.container, 'Guide')).toBeTruthy();
    expect(adminMount.container.textContent).toContain('No family invite links yet');
    expect(adminMount.container.textContent).toContain('No access tokens yet');
    await adminMount.unmount();
  });

  it('renders expanded checklist in a modal slide-over drawer with focus trapping, Escape/backdrop close, and focus restoration', async () => {
    const adminClient: AdminDataSource = {
      listUsers: async () => [],
      updateUserRole: async () => {
        throw new Error('unused');
      },
      listInvites: async () => [],
      createInvite: async () => {
        throw new Error('unused');
      },
      revokeInvite: async () => {},
      listAgentTokens: async () => [],
      createAgentToken: async () => {
        throw new Error('unused');
      },
      revokeAgentToken: async () => {},
    };

    const mounted = await mountComponent(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={createSeededBundle(false)}
        session={{
          authenticated: true,
          principal_kind: 'user',
          email: 'admin@archive.example',
          displayName: 'Archive Admin',
          role: 'admin',
        }}
        capabilities={{ canEdit: true, canManageSite: true, hasRevisionHistory: true }}
      >
        <MemoryRouter initialEntries={['/admin']}>
          <AdminPage adminClient={adminClient} />
        </MemoryRouter>
      </ArchiveProvider>
    );

    const openBtn = findButtonByText(mounted.container, 'Open Getting Started Checklist');
    expect(openBtn).toBeTruthy();
    openBtn?.focus();

    await act(async () => {
      openBtn?.click();
    });

    const drawer = mounted.container.querySelector<HTMLDialogElement>(
      'dialog[data-testid="onboarding-checklist-card"]'
    );
    expect(drawer).not.toBeNull();
    expect(drawer?.tagName).toBe('DIALOG');
    expect(drawer?.hasAttribute('open')).toBe(true);
    expect(drawer?.getAttribute('aria-labelledby')).toBe('onboarding-checklist-heading');
    // Single persistent live region in OnboardingProvider (no duplicate output inside drawer or strip)
    expect(mounted.container.querySelectorAll('output[aria-live="polite"]')).toHaveLength(1);
    // Inline collapsed strip stays mounted on /admin so AdminNavTabs has 0px vertical shift
    expect(mounted.container.querySelector('[data-testid="onboarding-checklist-strip"]')).not.toBeNull();

    // Initial focus moves inside the drawer to the Collapse button
    const collapseBtn = findButtonByText(mounted.container, 'Collapse');
    expect(document.activeElement).toBe(collapseBtn);

    // Native dialog cancel event (Escape) collapses the drawer and restores focus to the trigger
    await act(async () => {
      drawer?.dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(mounted.container.querySelector('dialog[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(document.activeElement).toBe(openBtn);

    // Reopen and verify Escape keydown closes and restores focus
    await act(async () => {
      openBtn?.click();
    });
    const reopenedDrawer = mounted.container.querySelector<HTMLDialogElement>(
      'dialog[data-testid="onboarding-checklist-card"]'
    );
    expect(reopenedDrawer).not.toBeNull();
    await act(async () => {
      reopenedDrawer?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    expect(mounted.container.querySelector('dialog[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(document.activeElement).toBe(openBtn);

    // Reopen and close via Collapse button, restoring focus to the opening trigger
    await act(async () => {
      openBtn?.click();
    });
    const collapseBtnSecond = findButtonByText(mounted.container, 'Collapse');
    expect(collapseBtnSecond).toBeTruthy();
    await act(async () => {
      collapseBtnSecond?.click();
    });
    expect(mounted.container.querySelector('dialog[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(document.activeElement).toBe(openBtn);

    // Reopen and verify outside backdrop pointer click closes while inside click does not dismiss
    await act(async () => {
      openBtn?.click();
    });
    const backdropDrawer = mounted.container.querySelector<HTMLDialogElement>(
      'dialog[data-testid="onboarding-checklist-card"]'
    );
    expect(backdropDrawer).not.toBeNull();
    if (backdropDrawer) {
      backdropDrawer.getBoundingClientRect = () =>
        ({
          left: 600,
          top: 0,
          right: 1040,
          bottom: 800,
          width: 440,
          height: 800,
          x: 600,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
    }
    const PointerEvt = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    await act(async () => {
      backdropDrawer?.dispatchEvent(
        new PointerEvt('pointerdown', { bubbles: true, clientX: 700, clientY: 200 })
      );
      backdropDrawer?.dispatchEvent(
        new PointerEvt('pointerup', { bubbles: true, clientX: 700, clientY: 200 })
      );
    });
    expect(mounted.container.querySelector('dialog[data-testid="onboarding-checklist-card"]')).not.toBeNull();

    await act(async () => {
      backdropDrawer?.dispatchEvent(
        new PointerEvt('pointerdown', { bubbles: true, clientX: 40, clientY: 200 })
      );
      backdropDrawer?.dispatchEvent(
        new PointerEvt('pointerup', { bubbles: true, clientX: 40, clientY: 200 })
      );
    });
    expect(mounted.container.querySelector('dialog[data-testid="onboarding-checklist-card"]')).toBeNull();
    expect(document.activeElement).toBe(openBtn);

    await mounted.unmount();
  });

  it('supports getOnboardingState and updateOnboardingState on HttpWikiDataSource and StaticDemoDataSource', async () => {
    const staticDs = createStaticArchiveDataSource('/');
    const staticResp = await staticDs.getOnboardingState?.();
    expect(staticResp?.is_first_login).toBe(false);

    const expected = createDefaultOnboardingSessionResponse();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            ...expected,
            state: { ...expected.state, completed_step_ids: ['core:viewer:open-tree'] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(expected), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const httpDs = createHttpWikiDataSource({ fetchImpl: fetchMock as typeof fetch });
    const fetched = await httpDs.getOnboardingState();
    expect(fetched.is_first_login).toBe(false);
    const patched = await httpDs.updateOnboardingState({ complete_step_ids: ['core:viewer:open-tree'] });
    expect(patched.state.completed_step_ids).toEqual(['core:viewer:open-tree']);
  });

  it('hides the drawer Esc keycap on narrow and coarse-pointer viewports and expands the mobile drawer to 100vw', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const checklistCss = readFileSync(resolve(here, 'OnboardingChecklistCard.module.css'), 'utf8');

    expect(checklistCss).toMatch(
      /@media \(max-width:\s*768px\)\s*\{[\s\S]*?\.onboarding-drawer-dialog\s*\{[^}]*width:\s*100vw;[^}]*max-width:\s*100vw;[^}]*border-left:\s*none;/
    );
    expect(checklistCss).toMatch(
      /@media \(max-width:\s*768px\)\s*\{[\s\S]*?\.onboarding-drawer-close-btn :global\(\.kl-kbd\)\s*\{\s*display:\s*none;\s*\}/
    );
    expect(checklistCss).toMatch(
      /@media \(pointer:\s*coarse\)\s*\{[\s\S]*?\.onboarding-drawer-close-btn :global\(\.kl-kbd\)\s*\{\s*display:\s*none;\s*\}/
    );
    expect(checklistCss).toMatch(
      /@media \(max-width:\s*480px\)\s*\{[\s\S]*?\.onboarding-collapsed-role,\s*\.onboarding-collapsed-role-sep\s*\{\s*display:\s*none;\s*\}/
    );
  });

  it('renders unified chapters badge in TopBarGuideMenu and viewport-aware Chapter 1 and Chapter 3 copy in TutorialModal', async () => {
    const originalWidth = window.innerWidth;
    const originalMatchMedia = window.matchMedia;
    let activeWidth = 390;
    let coarsePointer = true;

    const mockMatchMedia = (query: string): MediaQueryList => {
      let matches = false;
      if (query.includes('max-width: 639px')) {
        matches = activeWidth <= 639;
      } else if (query.includes('max-width: 1023px')) {
        matches = activeWidth <= 1023;
      } else if (query.includes('min-width: 1024px') && query.includes('max-width: 1279px')) {
        matches = activeWidth >= 1024 && activeWidth <= 1279;
      } else if (query.includes('pointer: coarse')) {
        matches = coarsePointer;
      }
      return {
        matches,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      };
    };

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: activeWidth,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: mockMatchMedia,
    });

    try {
      // Mobile (390px + coarse pointer)
      const mobileMount = await mountComponent(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={createSeededBundle(false)}
          session={{ authenticated: false, principal_kind: 'anonymous' }}
          initialEntries={['/']}
        />
      );
      expect(await waitForLazyText(mobileMount.container, 'Guide')).toBe(true);
      await act(async () => {
        findButtonByText(mobileMount.container, 'Guide')?.click();
      });
      const guideMenu = mobileMount.container.querySelector('[role="menu"][aria-label="Guide and help"]');
      expect(guideMenu?.textContent).toContain('0/4 chapters');
      await act(async () => {
        findButtonByText(mobileMount.container, 'Archive Guide')?.click();
      });
      expect(await waitForLazyText(mobileMount.container, 'Switch across primary archival views')).toBe(true);
      expect(mobileMount.container.textContent).toContain(
        'Use the top bar to switch between People, Places, Time, Tree, and Map. Open Archive menu for Evidence & Sources and Kinship Finder.'
      );
      await act(async () => {
        findButtonByText(mobileMount.container, 'Next step')?.click();
      });
      expect(mobileMount.container.textContent).toContain('Select the Search button in the top bar');
      expect(mobileMount.container.textContent).toContain('Select Close');
      expect(mobileMount.container.textContent).not.toContain('Cmd/Ctrl+K');
      // Chapter 3 on < 640px mobile references Options
      await act(async () => {
        [...mobileMount.container.querySelectorAll('button')]
          .find((btn) => btn.textContent?.includes('Exploring the Family Tree'))
          ?.click();
      });
      await act(async () => {
        findButtonByText(mobileMount.container, 'Next step')?.click();
      });
      expect(mobileMount.container.textContent).toContain('Open Options for Find person');
      await mobileMount.unmount();

      // Signed-in member on mobile (390px) sees Account menu instead of Archive menu
      const signedInMobileMount = await mountComponent(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={createSeededBundle(false)}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'member@archive.example',
            displayName: 'Archive Member',
            role: 'editor',
          }}
          initialEntries={['/']}
        />
      );
      expect(await waitForLazyText(signedInMobileMount.container, 'Guide')).toBe(true);
      await act(async () => {
        findButtonByText(signedInMobileMount.container, 'Guide')?.click();
      });
      await act(async () => {
        findButtonByText(signedInMobileMount.container, 'Archive Guide')?.click();
      });
      expect(
        await waitForLazyText(signedInMobileMount.container, 'Switch across primary archival views')
      ).toBe(true);
      expect(signedInMobileMount.container.textContent).toContain('Open Account menu for Evidence & Sources');
      expect(signedInMobileMount.container.textContent).not.toContain('Open Archive menu');
      await signedInMobileMount.unmount();

      // Compact desktop (1024px + fine pointer)
      activeWidth = 1024;
      coarsePointer = false;
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: activeWidth,
      });
      const compactMount = await mountComponent(
        <KinloomApp
          siteConfig={SITE_CONFIG}
          initialBundle={createSeededBundle(false)}
          session={{ authenticated: false, principal_kind: 'anonymous' }}
          initialEntries={['/']}
        />
      );
      await act(async () => {
        findButtonByText(compactMount.container, 'Guide')?.click();
      });
      await act(async () => {
        findButtonByText(compactMount.container, 'Archive Guide')?.click();
      });
      expect(await waitForLazyText(compactMount.container, 'Switch across primary archival views')).toBe(
        true
      );
      expect(compactMount.container.textContent).toContain('Open More to reach Kinship.');
      // Chapter 3 on >= 640px desktop references inline Family Tree toolbar controls instead of Options
      await act(async () => {
        [...compactMount.container.querySelectorAll('button')]
          .find((btn) => btn.textContent?.includes('Exploring the Family Tree'))
          ?.click();
      });
      await act(async () => {
        findButtonByText(compactMount.container, 'Next step')?.click();
      });
      expect(compactMount.container.textContent).toContain('directly in the Family Tree toolbar');
      expect(compactMount.container.textContent).not.toContain('Open Options');
      await compactMount.unmount();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });
});
