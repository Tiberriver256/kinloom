/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveDataSource,
  KinloomSiteConfig,
  RevisionRecord,
  TalkComment,
} from '@kinloom/core';
import { compileArchive, createDefaultOnboardingSessionResponse, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { useOnboarding } from '../../context/OnboardingContext.js';
import { focusFirstAvailableTarget, useFocusTransition } from '../../hooks/keyboardNav.js';
import { RecentChangesPage } from '../../pages/RecentChangesPage.js';
import { TutorialModal } from '../tutorials/TutorialModal.js';
import { CreateEntityModal } from './CreateEntityModal.js';
import { EntityEditDrawer } from './EntityEditDrawer.js';
import { EntityCitationFieldset } from './entityForms/EntityEditDrawerSections.js';
import { InlineConfirmAction } from './InlineConfirmAction.js';
import { RevisionHistoryPanel } from './RevisionHistoryPanel.js';
import { TalkPanel } from './TalkPanel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.scrollTo = () => {};

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label}`);
  }
  return value;
}

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Focus Transition Archive',
    familyName: 'Garcia Family',
    gedcomSourceName: 'FOCUS_TRANSITION_TEST',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [
    {
      id: 'p_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1880-03-14',
      death_edtf: '1952-08-20',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [
    {
      id: 'src_1880',
      citation: '1880 Census Register',
      source_type: 'census',
    },
  ],
  kinship: [],
});

function renderDom(element: React.ReactElement): {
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

function findButton(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === text);
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeRevision(overrides: Partial<RevisionRecord> = {}): RevisionRecord {
  return {
    revision_id: 10,
    batch_id: null,
    entity_type: 'person',
    entity_id: 'p_alex',
    parent_revision_id: 9,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'steward@example.org',
    author_name: 'Steward Alex',
    author_type: 'human',
    summary: 'Updated birth year',
    has_primary_source: true,
    before_json: { full_name: 'Alex Garcia', birth_edtf: '1880' },
    after_json: { full_name: 'Alex Garcia', birth_edtf: '1880-03-14' },
    created_at: '2026-06-01T12:00:00Z',
    ...overrides,
  };
}

async function renderDomAsync(element: React.ReactElement): Promise<{
  container: HTMLDivElement;
  unmount: () => void;
}> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
    await Promise.resolve();
    await Promise.resolve();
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

const ADMIN_SESSION_RESPONSE = {
  session: {
    authenticated: true as const,
    principal_kind: 'user' as const,
    role: 'admin' as const,
    email: 'steward@example.org',
    displayName: 'Steward Alex',
  },
  capabilities: {
    canEdit: true,
    canUploadMedia: true,
    hasRevisionHistory: true,
    hasTalk: true,
    canManageSite: true,
  },
  authProviders: { google: false, magicLink: true },
};

const FocusTransitionHarness: React.FC = () => {
  const [shown, setShown] = useState(false);
  const targetRef = useRef<HTMLButtonElement | null>(null);
  const { requestFocus, clearPendingFocus } = useFocusTransition();
  return (
    <div>
      <button
        type="button"
        onClick={() => {
          requestFocus([targetRef]);
          setShown(true);
        }}
      >
        Reveal
      </button>
      <button
        type="button"
        onClick={() => {
          requestFocus([targetRef]);
          clearPendingFocus();
          setShown(true);
        }}
      >
        Reveal Without Focus
      </button>
      {shown && (
        <button ref={targetRef} type="button">
          Revealed Target
        </button>
      )}
    </div>
  );
};

const StandaloneConfirmHarness: React.FC<{ readonly onConfirmSpy: () => void }> = ({ onConfirmSpy }) => {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const statusRef = useRef<HTMLOutputElement | null>(null);
  return (
    <div>
      {done && (
        <output ref={statusRef} tabIndex={-1}>
          Action completed
        </output>
      )}
      <InlineConfirmAction
        open={open}
        triggerLabel="Delete Entry"
        confirmLabel="Confirm Delete"
        message="Delete this entry?"
        fallbackFocusTargets={[statusRef]}
        onOpen={() => setOpen(true)}
        onCancel={() => setOpen(false)}
        onConfirm={() => {
          onConfirmSpy();
          setOpen(false);
          setDone(true);
        }}
      />
    </div>
  );
};

const OpenTutorialTrigger: React.FC = () => {
  const { openTutorial } = useOnboarding();
  return (
    <button
      type="button"
      onClick={() => {
        openTutorial({ chapterId: 'core-navigation-search' });
      }}
    >
      Open Guide
    </button>
  );
};

describe('useFocusTransition and InlineConfirmAction primitives', () => {
  it('resolves ordered candidates, skips disabled/disconnected targets, and supports clearPendingFocus', () => {
    const detached = document.createElement('button');
    const disabledBtn = document.createElement('button');
    disabledBtn.disabled = true;
    const ariaDisabledBtn = document.createElement('button');
    ariaDisabledBtn.setAttribute('aria-disabled', 'true');
    const validBtn = document.createElement('button');
    document.body.append(disabledBtn, ariaDisabledBtn, validBtn);

    expect(focusFirstAvailableTarget([null, undefined, detached, disabledBtn, ariaDisabledBtn])).toBe(false);
    expect(focusFirstAvailableTarget([detached, disabledBtn, ariaDisabledBtn, () => validBtn])).toBe(true);
    expect(document.activeElement).toBe(validBtn);

    disabledBtn.remove();
    ariaDisabledBtn.remove();
    validBtn.remove();

    const { container, unmount } = renderDom(<FocusTransitionHarness />);
    const revealWithoutBtn = must(findButton(container, 'Reveal Without Focus'));
    act(() => {
      revealWithoutBtn.focus();
      revealWithoutBtn.click();
    });
    expect(document.activeElement).toBe(revealWithoutBtn);
    unmount();

    const second = renderDom(<FocusTransitionHarness />);
    const revealBtn = must(findButton(second.container, 'Reveal'));
    act(() => {
      revealBtn.focus();
      revealBtn.click();
    });
    expect(document.activeElement).toBe(must(findButton(second.container, 'Revealed Target')));
    second.unmount();
  });

  it('manages focus for standalone InlineConfirmAction on open, Cancel, Escape, and Confirm', () => {
    const onConfirmSpy = vi.fn();
    const { container, unmount } = renderDom(<StandaloneConfirmHarness onConfirmSpy={onConfirmSpy} />);

    const trigger = must(findButton(container, 'Delete Entry'));
    act(() => {
      trigger.focus();
      trigger.click();
    });
    const cancelBtn = must(findButton(container, 'Cancel'));
    expect(document.activeElement).toBe(cancelBtn);

    act(() => {
      cancelBtn.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Delete Entry')));

    act(() => {
      must(findButton(container, 'Delete Entry')).click();
    });
    const banner = must(container.querySelector<HTMLDivElement>('[role="alert"]'));
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));
    act(() => {
      banner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Delete Entry')));

    act(() => {
      must(findButton(container, 'Delete Entry')).click();
    });
    act(() => {
      must(findButton(container, 'Confirm Delete')).click();
    });
    expect(onConfirmSpy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(must(container.querySelector('output')));
    unmount();
  });
});

describe('Inline revert workflows with InlineConfirmAction', () => {
  it('preserves focus in RevisionHistoryPanel on Undo / Revert, Cancel, Escape, and Confirm Revert', async () => {
    const rev = makeRevision({ revision_id: 11 });
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r11"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
      listRevisions: async () => ({ items: [rev], next_cursor: null }),
      revertRevision: async () => ({
        entity: must(TEST_BUNDLE.people[0]),
        revision: makeRevision({ revision_id: 12, action: 'revert', reverted_revision_id: 11 }),
        etag: '"r12"',
      }),
    };

    const { container, unmount } = await renderDomAsync(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
        <RevisionHistoryPanel entityType="person" entityId="p_alex" initialRevisions={[rev]} />
      </ArchiveProvider>
    );

    const trigger = must(findButton(container, 'Undo / Revert'));
    act(() => {
      trigger.focus();
      trigger.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));

    act(() => {
      must(findButton(container, 'Cancel')).click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Undo / Revert')));

    act(() => {
      must(findButton(container, 'Undo / Revert')).click();
    });
    const alertBanner = must(container.querySelector<HTMLDivElement>('[role="alert"]'));
    act(() => {
      alertBanner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Undo / Revert')));

    act(() => {
      must(findButton(container, 'Undo / Revert')).click();
    });
    await act(async () => {
      must(findButton(container, 'Confirm Revert')).click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const statusBanner = must(container.querySelector<HTMLOutputElement>('output'));
    expect(statusBanner.textContent).toContain('Reverted r11');
    expect(document.activeElement).toBe(statusBanner);
    unmount();
  });

  it('preserves focus in RecentChangesPage for both RevisionBatchGroupCard and RevisionFeedItem', async () => {
    const batchRev = makeRevision({ revision_id: 21, batch_id: 'batch_abc', summary: 'Batch change' });
    const standaloneRev = makeRevision({ revision_id: 22, batch_id: null, summary: 'Standalone change' });
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r22"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
      revertBatch: async () => ({
        revisions: [makeRevision({ revision_id: 23, action: 'revert' })],
        etag: '"r23"',
      }),
      revertRevision: async () => ({
        entity: must(TEST_BUNDLE.people[0]),
        revision: makeRevision({ revision_id: 24, action: 'revert', reverted_revision_id: 22 }),
        etag: '"r24"',
      }),
    };

    const { container, unmount } = await renderDomAsync(
      <MemoryRouter initialEntries={['/changes']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
          <RecentChangesPage initialRevisions={[batchRev, standaloneRev]} />
        </ArchiveProvider>
      </MemoryRouter>
    );

    // 1. Batch revert trigger -> Cancel -> restore trigger -> Confirm Batch Revert -> status banner
    const batchTrigger = must(findButton(container, 'Revert Entire Batch'));
    act(() => {
      batchTrigger.focus();
      batchTrigger.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));

    act(() => {
      must(findButton(container, 'Cancel')).click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Revert Entire Batch')));

    act(() => {
      must(findButton(container, 'Revert Entire Batch')).click();
    });
    await act(async () => {
      must(findButton(container, 'Confirm Batch Revert')).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(must(container.querySelector('output')));

    // 2. Standalone revision Revert -> Cancel -> restore trigger -> Confirm Revert -> status banner
    const revButtons = [...container.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Revert'
    );
    const standaloneTrigger = must(revButtons.at(-1));
    act(() => {
      standaloneTrigger.focus();
      standaloneTrigger.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));

    act(() => {
      must(findButton(container, 'Cancel')).click();
    });
    const restoredButtons = [...container.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Revert'
    );
    expect(document.activeElement).toBe(must(restoredButtons.at(-1)));

    act(() => {
      must(restoredButtons.at(-1)).click();
    });
    await act(async () => {
      must(findButton(container, 'Confirm Revert')).click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(must(container.querySelector('output')));
    unmount();
  });
});

describe('Form disclosure and discard confirmation focus transitions', () => {
  it('moves focus to the checked citation radio when Change expands EntityCitationFieldset', () => {
    const { container, unmount } = renderDom(
      <EntityCitationFieldset
        entityId="p_alex"
        citationMode="familyMemory"
        sourceIds={[]}
        availableSources={[{ id: 'src_1880', citation: '1880 Census Register' }]}
        isBusy={false}
        collapseMinorEdit
        onChangeMode={() => {}}
        onChangeSourceId={() => {}}
      />
    );

    const changeBtn = must(findButton(container, 'Change'));
    act(() => {
      changeBtn.focus();
      changeBtn.click();
    });

    const checkedRadio = must(container.querySelector<HTMLInputElement>('input[type="radio"]:checked'));
    expect(document.activeElement).toBe(checkedRadio);
    unmount();
  });

  it('moves focus to Keep Editing and back to Cancel in EntityEditDrawer', async () => {
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
    };

    const { container, unmount } = await renderDomAsync(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
        <EntityEditDrawer
          open
          entityType="person"
          entityId="p_alex"
          revisionId={1}
          initialData={must(TEST_BUNDLE.people[0])}
          title="Alex Garcia"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const firstTextInput = must(container.querySelector<HTMLInputElement>('input[type="text"]'));
    act(() => {
      setInputValue(firstTextInput, 'Alex M. Garcia');
    });

    const cancelBtn = must(findButton(container, 'Cancel'));
    act(() => {
      cancelBtn.focus();
      cancelBtn.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Keep Editing')));

    act(() => {
      must(findButton(container, 'Keep Editing')).click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));
    unmount();
  });

  it('moves focus to Keep Editing and back to Cancel in CreateEntityModal', async () => {
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
    };

    const { container, unmount } = await renderDomAsync(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
        <CreateEntityModal open defaultKind="person" onClose={() => {}} />
      </ArchiveProvider>
    );

    const firstTextInput = must(container.querySelector<HTMLInputElement>('input[type="text"]'));
    act(() => {
      setInputValue(firstTextInput, 'Sidney Jones');
    });

    const cancelBtn = must(findButton(container, 'Cancel'));
    act(() => {
      cancelBtn.focus();
      cancelBtn.click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Keep Editing')));

    act(() => {
      must(findButton(container, 'Keep Editing')).click();
    });
    expect(document.activeElement).toBe(must(findButton(container, 'Cancel')));
    unmount();
  });
});

describe('TalkPanel focus handoff and StatusAnnouncer live region', () => {
  it('focuses textarea on post and adjacent Delete / textarea / heading on delete with polite announcements', async () => {
    let nextId = 100;
    const initialComments: TalkComment[] = [
      {
        comment_id: 1,
        entity_type: 'person',
        entity_id: 'p_alex',
        author_id: 'steward@example.org',
        author_name: 'Steward Alex',
        body_md: 'First family note',
        created_at: '2026-06-01T10:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
      {
        comment_id: 2,
        entity_type: 'person',
        entity_id: 'p_alex',
        author_id: 'steward@example.org',
        author_name: 'Steward Alex',
        body_md: 'Second family note',
        created_at: '2026-06-02T10:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ];

    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
      postTalkComment: async (entityType, entityId, bodyMd) => ({
        comment_id: ++nextId,
        entity_type: entityType,
        entity_id: entityId,
        author_id: 'steward@example.org',
        author_name: 'Steward Alex',
        body_md: bodyMd,
        created_at: '2026-06-03T10:00:00Z',
        edited_at: null,
        deleted_at: null,
      }),
      deleteTalkComment: async () => {},
    };

    const { container, unmount } = await renderDomAsync(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
        <TalkPanel
          entityType="person"
          entityId="p_alex"
          entityTitle="Alex Garcia"
          initialComments={initialComments}
        />
      </ArchiveProvider>
    );

    const statusRegion = must(container.querySelector<HTMLDivElement>('[role="status"]'));
    const textarea = must(container.querySelector<HTMLTextAreaElement>('#talk-input-p_alex'));

    // Post a third note -> focus returns to textarea and live region updates
    act(() => {
      setInputValue(textarea, 'Third family note');
    });
    const postBtn = must(findButton(container, 'Post Note'));
    await act(async () => {
      postBtn.focus();
      postBtn.click();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(textarea);
    expect(statusRegion.textContent).toContain('Family note posted');
    expect(statusRegion.textContent).toContain('3 notes');

    // Delete first note -> focus moves to next remaining Delete button (comment 2)
    let deleteBtns = [...container.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Delete'
    );
    expect(deleteBtns).toHaveLength(3);
    await act(async () => {
      must(deleteBtns[0]).focus();
      must(deleteBtns[0]).click();
      await Promise.resolve();
    });
    deleteBtns = [...container.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Delete'
    );
    expect(deleteBtns).toHaveLength(2);
    expect(document.activeElement).toBe(deleteBtns[0]);
    expect(statusRegion.textContent).toContain('Family note deleted');
    expect(statusRegion.textContent).toContain('2 notes remaining');

    // Delete last note -> focus moves to previous Delete button (the only remaining one)
    await act(async () => {
      must(deleteBtns[1]).focus();
      must(deleteBtns[1]).click();
      await Promise.resolve();
    });
    deleteBtns = [...container.querySelectorAll('button')].filter(
      (btn) => btn.textContent?.trim() === 'Delete'
    );
    expect(deleteBtns).toHaveLength(1);
    expect(document.activeElement).toBe(deleteBtns[0]);
    expect(statusRegion.textContent).toContain('1 note remaining');

    // Delete final note -> focus falls back to textarea
    await act(async () => {
      must(deleteBtns[0]).focus();
      must(deleteBtns[0]).click();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(textarea);
    expect(statusRegion.textContent).toContain('0 notes remaining');
    unmount();
  });

  it('falls back to the panel heading when deleting the last note without a post form', async () => {
    const initialComments: TalkComment[] = [
      {
        comment_id: 7,
        entity_type: 'person',
        entity_id: 'p_alex',
        author_id: 'steward@example.org',
        author_name: 'Steward Alex',
        body_md: 'Only note',
        created_at: '2026-06-01T10:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ];
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
      deleteTalkComment: async () => {},
    };

    const { container, unmount } = await renderDomAsync(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
        <TalkPanel entityType="person" entityId="p_alex" initialComments={initialComments} />
      </ArchiveProvider>
    );

    await act(async () => {
      must(findButton(container, 'Delete')).click();
      await Promise.resolve();
    });
    const heading = must(container.querySelector<HTMLHeadingElement>('h2[tabindex="-1"]'));
    expect(document.activeElement).toBe(heading);
    unmount();
  });
});

describe('TutorialModal focus handoff and StatusAnnouncer live region', () => {
  it('keeps shellRef focused on open, updates StatusAnnouncer on buttons & arrow keys, and focuses heading on chapter switch or disabled Previous step', async () => {
    const mockDataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      getSession: async () => ADMIN_SESSION_RESPONSE,
      getOnboardingState: async () => createDefaultOnboardingSessionResponse(),
      updateOnboardingState: async () => createDefaultOnboardingSessionResponse(),
    };

    const { container, unmount } = await renderDomAsync(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} dataSource={mockDataSource}>
          <OpenTutorialTrigger />
          <TutorialModal />
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await act(async () => {
      must(findButton(container, 'Open Guide')).click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const modal = must(container.querySelector<HTMLDialogElement>('[data-testid="tutorial-modal"]'));
    const shell = must(modal.querySelector<HTMLDivElement>('[tabindex="-1"]'));
    const statusRegion = must(modal.querySelector<HTMLDivElement>('[role="status"]'));

    // Initial open keeps focus on shellRef and does not interrupt with an initial announcement
    expect(document.activeElement).toBe(shell);
    expect(statusRegion.textContent).toBe('');

    // Advance via Next step button -> announces step 2 without jarring focus jump
    const nextBtn = must(findButton(modal, 'Next step'));
    act(() => {
      nextBtn.focus();
      nextBtn.click();
    });
    expect(statusRegion.textContent).toContain('(2 of');

    // Step back to index 0 via Previous step -> Previous step disables, focus moves to heading
    const prevBtn = must(findButton(modal, 'Previous step'));
    act(() => {
      prevBtn.focus();
      prevBtn.click();
    });
    expect(prevBtn.disabled).toBe(true);
    const activeHeading =
      modal.querySelector('h4[tabindex="-1"]') ?? modal.querySelector('h3[tabindex="-1"]');
    expect(document.activeElement).toBe(must(activeHeading));
    expect(statusRegion.textContent).toContain('(1 of');

    // Navigate with ArrowRight and ArrowLeft -> updates StatusAnnouncer
    act(() => {
      modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(statusRegion.textContent).toContain('(2 of');

    const prevBtnAfterArrow = must(findButton(modal, 'Previous step'));
    act(() => {
      prevBtnAfterArrow.focus();
      modal.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(statusRegion.textContent).toContain('(1 of');
    const headingAfterArrow =
      modal.querySelector('h4[tabindex="-1"]') ?? modal.querySelector('h3[tabindex="-1"]');
    expect(document.activeElement).toBe(must(headingAfterArrow));

    // Switch chapter via rail click -> focuses heading and announces new chapter
    const railButtons = [
      ...modal.querySelectorAll<HTMLButtonElement>('nav[aria-label="Tutorial chapters"] button'),
    ];
    const otherChapterBtn = must(railButtons.find((btn) => btn.getAttribute('aria-current') !== 'true'));
    act(() => {
      otherChapterBtn.focus();
      otherChapterBtn.click();
    });
    const nextChapterHeading =
      modal.querySelector('h4[tabindex="-1"]') ?? modal.querySelector('h3[tabindex="-1"]');
    expect(document.activeElement).toBe(must(nextChapterHeading));
    expect(statusRegion.textContent).toContain('(1 of');

    unmount();
  });
});
