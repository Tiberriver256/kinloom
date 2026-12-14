/** @vitest-environment jsdom */
import {
  type AdminDataSource,
  type ArchiveBundle,
  type ArchiveDataSource,
  compileArchive,
  createDefaultOnboardingSessionResponse,
  type EntityPayload,
  type KinloomSiteConfig,
  type OnboardingSessionResponse,
  parseKinloomConfig,
  type RevisionRecord,
  type UpdateOnboardingStateRequest,
} from '@kinloom/core';
import type React from 'react';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { type OnboardingContextValue, useOnboarding } from '../context/OnboardingContext.js';
import { KinloomApp } from '../KinloomApp.js';
import { AdminPage } from '../pages/AdminPage.js';
import { IndexPage } from '../pages/IndexPage.js';
import { createNarrativeAudioPlugin } from '../plugins/narrativeAudioPlugin.js';
import { CreateEntityModal } from './wiki/CreateEntityModal.js';
import { EntityEditDrawer } from './wiki/EntityEditDrawer.js';
import { MediaUploaderModal } from './wiki/MediaUploaderModal.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Synthetic Heritage Archive',
    familyName: 'Synthetic Family',
    gedcomSourceName: 'ONBOARDING_HOOKS_TEST',
  },
});

const SEEDED_BUNDLE: ArchiveBundle = compileArchive({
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
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [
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
  ],
}).bundle;

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
  }
}

async function mountComponent(node: React.ReactElement): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
    await new Promise((r) => setTimeout(r, 20));
  });
  cleanups.push(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const OnboardingObserver: React.FC<{
  readonly onUpdate: (value: OnboardingContextValue) => void;
}> = ({ onUpdate }) => {
  const onboarding = useOnboarding();
  useLayoutEffect(() => {
    onUpdate(onboarding);
  }, [onboarding, onUpdate]);
  return null;
};

function createEditorOnboardingHarness(overrides: Partial<ArchiveDataSource> = {}): {
  dataSource: ArchiveDataSource;
  patches: UpdateOnboardingStateRequest[];
  initialOnboarding: OnboardingSessionResponse;
} {
  const patches: UpdateOnboardingStateRequest[] = [];
  const base = createDefaultOnboardingSessionResponse();
  const initialOnboarding: OnboardingSessionResponse = {
    ...base,
    is_first_login: false,
    state: {
      ...base.state,
      checklist_visibility: 'open',
    },
  };
  const dataSource: ArchiveDataSource = {
    loadArchive: async () => ({ bundle: SEEDED_BUNDLE, etag: '"r1"', notModified: false }),
    loadReadings: async () => null,
    getOnboardingState: async () => initialOnboarding,
    updateOnboardingState: async (patch) => {
      patches.push(patch);
      return {
        ...initialOnboarding,
        state: {
          ...initialOnboarding.state,
          completed_step_ids: [
            ...new Set([...initialOnboarding.state.completed_step_ids, ...(patch.complete_step_ids ?? [])]),
          ],
        },
      };
    },
    ...overrides,
  };
  return { dataSource, patches, initialOnboarding };
}

function makeRevision(
  overrides: Partial<RevisionRecord> & Pick<RevisionRecord, 'revision_id' | 'entity_id' | 'summary'>
): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'person',
    parent_revision_id: null,
    action: 'create',
    reverted_revision_id: null,
    author_id: 'editor@example.com',
    author_name: 'Archive Editor',
    author_type: 'human',
    has_primary_source: false,
    before_json: null,
    after_json: null,
    created_at: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

describe('Direct onboarding hooks, narrative audio controls, admin checklist consolidation, and viewer sign-in', () => {
  it('CreateEntityModal records entity_saved and completes core:editor:first-person-or-edit for editors', async () => {
    const observer: { current: OnboardingContextValue | null } = { current: null };
    const { dataSource, patches, initialOnboarding } = createEditorOnboardingHarness({
      createEntity: async (_type, input) => ({
        entity: input.data,
        etag: '"r10"',
        revision: makeRevision({
          revision_id: 10,
          entity_id: 'p_clara',
          summary: input.summary,
        }),
      }),
    });

    const onClose = vi.fn();
    const container = await mountComponent(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SEEDED_BUNDLE}
          dataSource={dataSource}
          initialOnboarding={initialOnboarding}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'editor@example.com',
            displayName: 'Archive Editor',
            role: 'editor',
          }}
          capabilities={{ canEdit: true, canManageSite: false, canUploadMedia: true }}
        >
          <OnboardingObserver
            onUpdate={(v) => {
              observer.current = v;
            }}
          />
          <CreateEntityModal open onClose={onClose} />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const givenInput = container.querySelector<HTMLInputElement>(
      'input[name="given_name"], #create-given-name'
    );
    const surnameInput = container.querySelector<HTMLInputElement>('input[name="surname"], #create-surname');
    const textInputs = [...container.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const targetGiven = givenInput ?? textInputs[0];
    const targetSurname = surnameInput ?? textInputs[1];
    expect(targetGiven).toBeTruthy();
    expect(targetSurname).toBeTruthy();

    await act(async () => {
      if (targetGiven) setNativeInputValue(targetGiven, 'Clara');
      if (targetSurname) setNativeInputValue(targetSurname, 'Hale');
    });

    const form = container.querySelector('form');
    expect(form).toBeTruthy();
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(observer.current?.state.completed_step_ids).toContain('core:editor:first-person-or-edit');
    expect(patches.some((p) => p.complete_step_ids?.includes('core:editor:first-person-or-edit'))).toBe(true);
  });

  it('EntityEditDrawer records entity_saved and completes core:editor:first-person-or-edit on save', async () => {
    const observer: { current: OnboardingContextValue | null } = { current: null };
    const initialPerson: EntityPayload = {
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
    };

    const updateEntitySpy = vi.fn<NonNullable<ArchiveDataSource['updateEntity']>>(
      async (_type, _id, input) => ({
        ok: true as const,
        etag: '"r2"',
        entity: input.data,
        revision: makeRevision({
          revision_id: 2,
          entity_id: 'p_arthur',
          parent_revision_id: 1,
          action: 'update',
          summary: input.summary,
        }),
      })
    );

    const { dataSource, patches, initialOnboarding } = createEditorOnboardingHarness({
      updateEntity: updateEntitySpy,
    });

    const container = await mountComponent(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SEEDED_BUNDLE}
          dataSource={dataSource}
          initialOnboarding={initialOnboarding}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'editor@example.com',
            displayName: 'Archive Editor',
            role: 'editor',
          }}
          capabilities={{ canEdit: true, canManageSite: false, canUploadMedia: true }}
        >
          <OnboardingObserver
            onUpdate={(v) => {
              observer.current = v;
            }}
          />
          <EntityEditDrawer
            open
            entityType="person"
            entityId="p_arthur"
            revisionId={1}
            initialData={initialPerson}
            hasPrimarySource={false}
            title="Arthur Hale"
            onClose={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const givenInput = [...container.querySelectorAll<HTMLInputElement>('input')].find(
      (i) => i.value === 'Arthur'
    );
    expect(givenInput).toBeTruthy();

    await act(async () => {
      if (givenInput) setNativeInputValue(givenInput, 'Arthur James');
    });

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    await act(async () => {
      radios[1]?.click();
    });

    const textInputs = [...container.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const summaryInput = textInputs.find((inp) => inp.placeholder.includes('Corrected')) ?? textInputs.at(-1);
    expect(summaryInput).toBeTruthy();
    await act(async () => {
      if (summaryInput) setNativeInputValue(summaryInput, 'Updated given name');
    });

    const form = container.querySelector('form');
    expect(form).toBeTruthy();
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 40));
    });

    expect(updateEntitySpy).toHaveBeenCalledTimes(1);

    await waitForCondition(() =>
      Boolean(observer.current?.state.completed_step_ids.includes('core:editor:first-person-or-edit'))
    );
    expect(observer.current?.state.completed_step_ids).toContain('core:editor:first-person-or-edit');
    expect(patches.some((p) => p.complete_step_ids?.includes('core:editor:first-person-or-edit'))).toBe(true);
  });

  it('MediaUploaderModal records media_uploaded and completes core:editor:upload-scan on completion', async () => {
    const observer: { current: OnboardingContextValue | null } = { current: null };
    const { dataSource, patches, initialOnboarding } = createEditorOnboardingHarness({
      uploadMedia: async () => ({
        media: {
          id: 'm_scan_1',
          kind: 'family_photo',
          file: 'media/m_scan_1.png',
          r2_key: 'media/m_scan_1.png',
          mime_type: 'image/png',
          byte_size: 16,
          sha256: 'abc123',
          caption: 'Family portrait',
          alt_text: null,
          date_edtf: null,
          place_id: null,
          person_ids: ['p_arthur'],
          event_id: null,
          source_id: null,
          width: null,
          height: null,
          duration_ms: null,
          uploaded_by: 'editor@example.com',
          uploaded_at: '2026-06-01T00:00:00Z',
        },
        url: '/media/m_scan_1.png',
        etag: '"r11"',
        revision: makeRevision({
          revision_id: 11,
          entity_type: 'media',
          entity_id: 'm_scan_1',
          summary: 'Upload family portrait',
        }),
      }),
    });

    const container = await mountComponent(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SEEDED_BUNDLE}
          dataSource={dataSource}
          initialOnboarding={initialOnboarding}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'editor@example.com',
            displayName: 'Archive Editor',
            role: 'editor',
          }}
          capabilities={{ canEdit: true, canManageSite: false, canUploadMedia: true }}
        >
          <OnboardingObserver
            onUpdate={(v) => {
              observer.current = v;
            }}
          />
          <MediaUploaderModal open defaultPersonId="p_arthur" onClose={() => {}} />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(fileInput).toBeTruthy();
    const fakeFile = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'family-portrait.png', {
      type: 'image/png',
    });

    await act(async () => {
      if (fileInput) {
        Object.defineProperty(fileInput, 'files', {
          configurable: true,
          value: [fakeFile],
        });
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 20));
    });

    const form = container.querySelector('form');
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(observer.current?.state.completed_step_ids).toContain('core:editor:upload-scan');
    expect(patches.some((p) => p.complete_step_ids?.includes('core:editor:upload-scan'))).toBe(true);
  });

  it('NarrativeAudioMarginBar shows visible Listen/Pause label and completes listen-biography on play and dock resume', async () => {
    const plugin = createNarrativeAudioPlugin();
    const container = await mountComponent(
      <KinloomApp
        siteConfig={SITE_CONFIG}
        initialBundle={SEEDED_BUNDLE}
        plugins={[plugin]}
        initialEntries={['/person/arthur-hale']}
      />
    );

    await waitForCondition(
      () => container.querySelector('[data-testid="narrative-audio-margin-bar"]') !== null
    );

    const marginBar = container.querySelector('[data-testid="narrative-audio-margin-bar"]');
    expect(marginBar).not.toBeNull();
    const playBtn = marginBar?.querySelector<HTMLButtonElement>('.narrative-audio-play-btn');
    expect(playBtn).not.toBeNull();
    expect(playBtn?.textContent?.trim()).toBe('Listen');
    expect(playBtn?.getAttribute('aria-label')).toBe('Listen to Arthur Hale Biography');

    await act(async () => {
      playBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(playBtn?.textContent?.trim()).toBe('Pause');
    expect(playBtn?.getAttribute('aria-label')).toBe('Pause Arthur Hale Biography');

    const storageKey = `kinloom.onboarding.v1:${window.location.origin || 'default'}`;
    expect(window.localStorage.getItem(storageKey)).toContain('kinloom-narrative-audio:listen-biography');

    // Pause in dock, reset onboarding progress, then resume in dock and verify dock completes the step
    const dockPlayBtn = container.querySelector<HTMLButtonElement>('.narrative-audio-dock-play');
    expect(dockPlayBtn).not.toBeNull();
    await act(async () => {
      dockPlayBtn?.click(); // pauses
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(playBtn?.textContent?.trim()).toBe('Listen');

    const guideBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Guide');
    await act(async () => {
      guideBtn?.click();
    });
    await waitForCondition(() =>
      [...container.querySelectorAll('[role="menuitem"]')].some((b) =>
        b.textContent?.includes('Reset Tutorial')
      )
    );
    const resetItem = [...container.querySelectorAll('[role="menuitem"]')].find((b) =>
      b.textContent?.includes('Reset Tutorial')
    ) as HTMLElement | undefined;
    await act(async () => {
      resetItem?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(window.localStorage.getItem(storageKey)).not.toContain('kinloom-narrative-audio:listen-biography');

    await act(async () => {
      dockPlayBtn?.click(); // resumes playback from dock
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(window.localStorage.getItem(storageKey)).toContain('kinloom-narrative-audio:listen-biography');
  });

  it('AdminPage renders OnboardingChecklistCard above AdminNavTabs across non-Access tabs, hides cleanly on dismiss without FirstRunChecklist, and refocuses on reopen', async () => {
    const adminClient: AdminDataSource = {
      listUsers: async () => [
        {
          email: 'admin@example.com',
          display_name: 'Site Admin',
          role: 'admin',
          added_by: 'system',
          added_at: '2026-01-01T00:00:00Z',
          last_login_at: '2026-06-01T00:00:00Z',
        },
      ],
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

    const base = createDefaultOnboardingSessionResponse();
    const initialOnboarding: OnboardingSessionResponse = {
      ...base,
      is_first_login: false,
      state: {
        ...base.state,
        checklist_visibility: 'open',
      },
    };

    const container = await mountComponent(
      <MemoryRouter initialEntries={['/admin?tab=updates']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SEEDED_BUNDLE}
          initialOnboarding={initialOnboarding}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'admin@example.com',
            displayName: 'Site Admin',
            role: 'admin',
          }}
          capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
        >
          <AdminPage adminClient={adminClient} />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // Checklist is visible above AdminNavTabs even on ?tab=updates
    const checklistEl = container.querySelector<HTMLElement>('#onboarding-checklist');
    const tablistEl = container.querySelector<HTMLElement>('[role="tablist"]');
    expect(checklistEl).not.toBeNull();
    expect(tablistEl).not.toBeNull();
    expect(checklistEl?.closest('#admin-panel-access')).toBeNull();
    if (checklistEl && tablistEl) {
      expect(Boolean(checklistEl.compareDocumentPosition(tablistEl) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
        true
      );
    }

    // Dismissing hides it cleanly with no legacy FirstRunChecklist / slice-gedcom copy
    const dismissBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Dismiss checklist'
    );
    expect(dismissBtn).toBeTruthy();
    await act(async () => {
      dismissBtn?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(container.querySelector('#onboarding-checklist')).toBeNull();
    expect(container.textContent).not.toContain('npx kinloom slice-gedcom');

    // Reopening from Guide menu on /admin?tab=updates shows, scrolls to, and focuses #onboarding-checklist
    const scrollIntoViewSpy = vi.fn();
    const originalScrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollIntoView'
    );
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewSpy,
    });
    try {
      const guideBtn = [...container.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === 'Guide'
      );
      expect(guideBtn).toBeTruthy();
      await act(async () => {
        guideBtn?.click();
      });
      const reopenItem = [...container.querySelectorAll('[role="menuitem"]')].find((b) =>
        b.textContent?.includes('Getting Started Checklist')
      ) as HTMLElement | undefined;
      expect(reopenItem).toBeTruthy();
      await act(async () => {
        reopenItem?.click();
        await new Promise((r) => setTimeout(r, 80));
      });
      const reopened = container.querySelector<HTMLElement>('#onboarding-checklist');
      expect(reopened).not.toBeNull();
      expect(scrollIntoViewSpy).toHaveBeenCalled();
      expect(document.activeElement).toBe(reopened);
    } finally {
      if (originalScrollIntoViewDescriptor) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoViewDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      }
    }
  });

  it('IndexPage shows Sign in to edit for an invite_viewer with two completed steps and opens SignInModal', async () => {
    const storageKey = `kinloom.onboarding.v1:${window.location.origin || 'default'}`;
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        schema_version: 1,
        checklist_visibility: 'open',
        completed_step_ids: ['core:viewer:open-tree', 'core:viewer:read-dossier'],
        skipped_step_ids: [],
        completed_chapter_ids: [],
        tutorial_modal_dismissed_at: null,
        checklist_dismissed_at: null,
        last_seen_version: null,
        updated_at: null,
      })
    );

    const container = await mountComponent(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={SEEDED_BUNDLE}
          session={{
            authenticated: true,
            principal_kind: 'invite_viewer',
            role: 'viewer',
            inviteLabel: 'Family Reunion Link',
          }}
          capabilities={{ canEdit: false, canManageSite: false, canUploadMedia: false }}
        >
          <IndexPage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    await waitForCondition(
      () => container.querySelector('[data-testid="onboarding-checklist-card"]') !== null
    );

    const checklist = container.querySelector('[data-testid="onboarding-checklist-card"]');
    expect(checklist).not.toBeNull();
    expect(checklist?.textContent).toContain('Have family photos or corrections to share?');

    const signInBtn = [...(checklist?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Sign in to edit'
    );
    expect(signInBtn).toBeTruthy();

    await act(async () => {
      signInBtn?.click();
    });

    await waitForCondition(() => container.querySelector('dialog[open]') !== null);

    const dialog = container.querySelector('dialog[open]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Family Reunion Link');
  });
});
