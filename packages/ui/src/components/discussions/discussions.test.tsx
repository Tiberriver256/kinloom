/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  DiscussionComment,
  DiscussionThread,
  KinloomSiteConfig,
  NormalizedRect,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import {
  buildDiscussionThreadUrl,
  clampSelectionPopoverPosition,
  type DiscussionsClient,
  resolveMobileDockedSelectionPlacement,
} from '../../lib/discussionModel.js';
import { PersonPage } from '../../pages/PersonPage.js';
import { PlacePage } from '../../pages/PlacePage.js';
import { resolveMediaRegionLightboxState } from '../../pages/person/usePersonPageState.js';
import { ArchivalLightbox } from '../ArchivalLightbox.js';
import { DiscussionComposerForm } from './DiscussionComposerForm.js';
import {
  AnnotatedTextRegion,
  DEFAULT_KEYBOARD_PHOTO_REGION,
  DiscussionMarginRail,
  DiscussionMobileSheet,
  DiscussionModeProvider,
  extractSelectionOffsetsInRegion,
  LightboxDiscussionDrawerSection,
  LightboxRegionAnnotator,
  RevisionSnapshotDialog,
  TextSelectionPopover,
  useDiscussionMode,
} from './index.js';
import { ThreadCommentRow } from './ThreadCommentRow.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_DISCUSSION_TEST',
  },
});

const TEST_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1882',
      death_edtf: '1964',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    },
    {
      id: 'per_thomas',
      slug: 'thomas-alder',
      full_name: 'Thomas Alder',
      given_name: 'Thomas',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1880',
      death_edtf: '1952',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    },
  ],
  places: [
    {
      id: 'plc_cedar',
      slug: 'cedar-falls',
      name: 'Cedar Falls',
      full_name: 'Cedar Falls, Iowa',
      place_type: 'town',
      lat: 42.5,
      lng: -92.4,
      parent_id: null,
    },
  ],
  events: [
    {
      id: 'ev_1906',
      title: 'Taught at Cedar Falls Conservatory',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1906',
      place_id: 'plc_cedar',
      participants: [{ person_id: 'per_clara', role: 'principal' }],
      summary: 'Clara led the evening piano studio on Main Street in Cedar Falls.',
      sources: [{ source_id: 'src_1910_dir', confidence: 'high' }],
    },
  ],
  sources: [
    {
      id: 'src_1910_dir',
      citation: '1910 Cedar Falls City Directory, p. 42.',
      source_type: 'directory',
    },
  ],
  narratives: [
    {
      id: 'nar_bio',
      slug: 'musical-years-in-cedar-falls',
      title: 'Musical Years in Cedar Falls',
      kind: 'biography',
      subject_person_id: 'per_clara',
      person_ids: ['per_clara', 'per_thomas'],
      place_ids: ['plc_cedar'],
      event_ids: [],
      source_ids: ['src_1910_dir'],
      body_md:
        'Clara Alder taught **piano** in [[place:plc_cedar]] alongside [[person:per_thomas]][^src_1910_dir]. She organized recitals for local families.',
    },
  ],
  media: [
    {
      id: 'med_porch',
      kind: 'family_photo',
      file: '/media/alder-porch.jpg',
      caption: 'Alder family porch portrait, 1908',
      date_edtf: '1908',
      person_ids: ['per_clara'],
    },
  ],
  kinship: [],
}).bundle;

const cleanups: Array<() => void> = [];

function setTextareaValue(el: HTMLTextAreaElement, val: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeInitialThreads(): DiscussionThread[] {
  return [
    {
      thread_id: 'thr_current',
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 7,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_bio',
        exact: 'taught piano in Cedar Falls',
        prefix: 'Clara Alder ',
        suffix: ' alongside Thomas Alder.',
        revision_id: 7,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_clara_rel',
      author_name: 'Clara Alder',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-15T12:00:00Z',
      updated_at: '2026-06-15T12:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_cur_1',
          thread_id: 'thr_current',
          author_key: 'usr_clara_rel',
          author_name: 'Clara Alder',
          author_role: 'viewer',
          body_md: 'My grandmother remembered her upright piano in the front parlor.',
          is_resolution: false,
          created_at: '2026-06-15T12:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
    {
      thread_id: 'thr_reanchored',
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 5,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'timeline.ev_1906',
        exact: 'evening piano studio on Main Street',
        prefix: 'Clara led the ',
        suffix: ' in Cedar Falls.',
        revision_id: 5,
      },
      thread_kind: 'research_request',
      status: 'answered',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: true,
      claimed_by_name: 'Archive Steward',
      resolution_summary: 'Verified at 214 Main Street in the 1910 directory.',
      linked_sources: [{ id: 'src_1910_dir', title: '1910 Cedar Falls City Directory', kind: 'source' }],
      completion_email_sent_at: '2026-06-14T10:00:00Z',
      created_at: '2026-06-10T12:00:00Z',
      updated_at: '2026-06-14T10:00:00Z',
      completed_at: '2026-06-14T10:00:00Z',
      comments: [
        {
          comment_id: 'cmt_re_1',
          thread_id: 'thr_reanchored',
          author_key: 'usr_thomas',
          author_name: 'Thomas Alder',
          author_role: 'viewer',
          body_md: 'Do we know the exact street address of her studio?',
          is_resolution: false,
          created_at: '2026-06-10T12:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
        {
          comment_id: 'cmt_re_2',
          thread_id: 'thr_reanchored',
          author_key: 'usr_steward',
          author_name: 'Archive Steward',
          author_role: 'admin',
          body_md: 'Verified at 214 Main Street in the 1910 directory.',
          is_resolution: true,
          created_at: '2026-06-14T10:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
    {
      thread_id: 'thr_outdated',
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 3,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_bio',
        exact: 'studied violin in Dubuque in 1899',
        prefix: 'Before Cedar Falls, she ',
        suffix: ' for two winters.',
        revision_id: 3,
      },
      thread_kind: 'research_request',
      status: 'open',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: true,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-08T12:00:00Z',
      updated_at: '2026-06-08T12:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_out_1',
          thread_id: 'thr_outdated',
          author_key: 'usr_thomas',
          author_name: 'Thomas Alder',
          author_role: 'viewer',
          body_md: 'Was Dubuque confirmed in any letter?',
          is_resolution: false,
          created_at: '2026-06-08T12:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
    {
      thread_id: 'thr_photo_1',
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 7,
      anchor_kind: 'media_region',
      anchor: {
        kind: 'media_region',
        media_id: 'med_porch',
        x: 0.15,
        y: 0.2,
        w: 0.25,
        h: 0.35,
        revision_id: 7,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-16T12:00:00Z',
      updated_at: '2026-06-16T12:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_ph_1',
          thread_id: 'thr_photo_1',
          author_key: 'usr_thomas',
          author_name: 'Thomas Alder',
          author_role: 'viewer',
          body_md: 'Clara is seated second from the left.',
          is_resolution: false,
          created_at: '2026-06-16T12:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
  ];
}

function createFakeDiscussionsClient(initialThreads: DiscussionThread[]): {
  readonly client: DiscussionsClient;
  readonly createThreadSpy: ReturnType<typeof vi.fn>;
  readonly addReplySpy: ReturnType<typeof vi.fn>;
  readonly deleteCommentSpy: ReturnType<typeof vi.fn>;
  readonly getRevisionSpy: ReturnType<typeof vi.fn>;
} {
  let threads = [...initialThreads];
  let seq = 100;

  const createThreadSpy = vi.fn(async (_et, _eid, input) => {
    seq += 1;
    const thread: DiscussionThread = {
      thread_id: `thr_new_${seq}`,
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 7,
      anchor_kind: input.anchor.kind,
      anchor: input.anchor,
      thread_kind: input.thread_kind,
      status: 'open',
      author_key: 'usr_clara_rel',
      author_name: 'Clara Alder',
      notify_on_complete: input.notify_on_complete,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-17T12:00:00Z',
      updated_at: '2026-06-17T12:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: `cmt_new_${seq}`,
          thread_id: `thr_new_${seq}`,
          author_key: 'usr_clara_rel',
          author_name: 'Clara Alder',
          author_role: 'viewer',
          body_md: input.body_md,
          is_resolution: false,
          created_at: '2026-06-17T12:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    };
    threads = [...threads, thread];
    return { thread };
  });

  const addReplySpy = vi.fn(async (threadId: string, input: { body_md: string }) => {
    seq += 1;
    const comment: DiscussionComment = {
      comment_id: `cmt_rep_${seq}`,
      thread_id: threadId,
      author_key: 'usr_clara_rel',
      author_name: 'Clara Alder',
      author_role: 'viewer',
      body_md: input.body_md,
      is_resolution: false,
      created_at: '2026-06-17T13:00:00Z',
      edited_at: null,
      deleted_at: null,
    };
    threads = threads.map((t) =>
      t.thread_id === threadId ? { ...t, comments: [...t.comments, comment] } : t
    );
    return { comment };
  });

  const deleteCommentSpy = vi.fn(async (commentId: string) => {
    const owner = threads.find((t) => t.comments.some((c) => c.comment_id === commentId));
    const threadDeleted = Boolean(owner && owner.comments.length <= 1);
    threads = threadDeleted
      ? threads.filter((t) => t.thread_id !== owner?.thread_id)
      : threads.map((t) => ({ ...t, comments: t.comments.filter((c) => c.comment_id !== commentId) }));
    return { deleted: true as const, thread_deleted: threadDeleted };
  });

  const getRevisionSpy = vi.fn(async (revisionId: number) => ({
    revision_id: revisionId,
    entity_type: 'person' as const,
    entity_id: 'per_clara',
    created_at: '2026-05-01T00:00:00Z',
    summary: 'Initial draft biography before verification',
    data: {
      body_md: 'Before Cedar Falls, she studied violin in Dubuque in 1899 for two winters.',
    },
  }));

  const client: DiscussionsClient = {
    isAvailable: true,
    listDiscussions: async () => ({
      entity_type: 'person',
      entity_id: 'per_clara',
      current_revision_id: 7,
      threads: [...threads],
    }),
    createThread: createThreadSpy,
    addReply: addReplySpy,
    deleteComment: deleteCommentSpy,
    getRevisionSnapshot: getRevisionSpy,
    getResearchRequestCounts: async () => ({
      counts: { all: 0, open: 0, in_progress: 0, answered: 0 },
    }),
    listResearchRequests: async () => ({
      items: [],
      counts: { all: 0, open: 0, in_progress: 0, answered: 0 },
    }),
    claimResearchRequest: async () => {
      throw new Error('unused');
    },
    completeResearchRequest: async () => {
      throw new Error('unused');
    },
    getPreferences: async () => ({ research_email_opt_out: false }),
    setPreferences: async (input) => input,
  };

  return { client, createThreadSpy, addReplySpy, deleteCommentSpy, getRevisionSpy };
}

function BadDiscussionModeConsumer(): null {
  useDiscussionMode();
  return null;
}

function DiscussionsClientCapture({
  outRef,
}: {
  readonly outRef: { current: ReturnType<typeof useDiscussionsClient> | null };
}): null {
  outRef.current = useDiscussionsClient();
  return null;
}

function DiscussionModeCapture({
  clientRef,
  modeRef,
}: {
  readonly clientRef: { current: ReturnType<typeof useDiscussionsClient> | null };
  readonly modeRef: { current: ReturnType<typeof useDiscussionMode> | null };
}): null {
  clientRef.current = useDiscussionsClient();
  modeRef.current = useDiscussionMode();
  return null;
}

function LocationProbe({ onChange }: { readonly onChange: (search: string) => void }): null {
  const loc = useLocation();
  useEffect(() => {
    onChange(loc.search);
  }, [loc.search, onChange]);
  return null;
}

function NavCapture({ outRef }: { readonly outRef: { current: ((to: string) => void) | null } }): null {
  const nav = useNavigate();
  outRef.current = (to: string) => {
    void nav(to);
  };
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('Discussion Mode UI on PersonPage', () => {
  it('renders ZERO discussion chrome in static demo mode (unavailable client)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    expect(container.querySelector('[aria-label="Family discussion controls"]')).toBeNull();
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    expect(container.querySelector('[aria-label="Family discussions margin"]')).toBeNull();
  });

  it('defaults to Reading Mode (0 marks, quiet callout bar, rail hidden), syncs URL on toggle, preserves inline citations, and supports keyboard commenting, reply, delete, and View Rev dialog with focus restoration', async () => {
    const { client, createThreadSpy, addReplySpy, deleteCommentSpy, getRevisionSpy } =
      createFakeDiscussionsClient(makeInitialThreads());
    let latestSearch = '';

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder?from=thomas-alder']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: false, hasTalk: true, hasRevisionHistory: true }}
          >
            <LocationProbe
              onChange={(search) => {
                latestSearch = search;
              }}
            />
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 35));
    });

    // Reading Mode default: 0 <mark> highlights, rail hidden, direct Discuss toggle button visible with active count
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    expect(container.querySelector('[aria-label="Family discussions margin"]')).toBeNull();
    expect(container.querySelector('[aria-label="Family discussion controls"]')).toBeNull();

    const toggleBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /^Discuss\b/.test(b.textContent?.trim() ?? '')
    )!;
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn.textContent).toContain('4');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');

    // Turn ON Discussion Mode -> preserves ?from=thomas-alder and adds ?discussion=1
    await act(async () => {
      toggleBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(latestSearch).toContain('from=thomas-alder');
    expect(latestSearch).toContain('discussion=1');
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

    // Highlights rendered in BOTH markdown biography and timeline event summary!
    const marks = [...container.querySelectorAll<HTMLElement>('mark[data-discussion-thread-id]')];
    expect(marks.some((m) => m.getAttribute('data-discussion-thread-id') === 'thr_current')).toBe(true);
    expect(marks.some((m) => m.getAttribute('data-discussion-thread-id') === 'thr_reanchored')).toBe(true);

    // Inline citation [1] inside ArchivalMarkdown MUST remain intact and clickable!
    const citationBtn = container.querySelector<HTMLButtonElement>(
      'button[data-citation-source-id="src_1910_dir"]'
    );
    expect(citationBtn).not.toBeNull();
    act(() => {
      citationBtn?.click();
    });
    expect(document.body.textContent).toContain('1910 Cedar Falls City Directory');
    // Close citation popover before moving on to discussion rail interactions
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });

    // Click a highlight mark button -> selects thread and updates URL & active state
    const highlightBtn = container.querySelector<HTMLButtonElement>(
      'mark[data-discussion-thread-id="thr_current"] button'
    )!;
    await act(async () => {
      highlightBtn.click();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(latestSearch).toContain('thread=thr_current');

    // Verify PR-style revision badges & resolution callout with linked source chip
    const rail = container.querySelector('[aria-label="Family discussions margin"]')!;
    expect(rail.textContent).toContain('Rev #7');
    expect(rail.textContent).toContain('Anchored · added on Rev #5');
    expect(rail.textContent).toContain('Outdated · from Rev #3');
    expect(rail.textContent).toContain('Quoted text changed since Rev #7 (1)');
    expect(rail.textContent).toContain('Resolution');
    expect(rail.textContent).toContain('1910 Cedar Falls City Directory');

    // Outdated thread: <details> reveals prefix/exact/suffix and View Rev #3 opens native <dialog>
    const detailsEl = rail.querySelector<HTMLDetailsElement>('details')!;
    expect(detailsEl.textContent).toContain('Before Cedar Falls, she');
    expect(detailsEl.textContent).toContain('studied violin in Dubuque in 1899');
    expect(detailsEl.textContent).toContain('for two winters.');

    const viewRevBtn = [...rail.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'View Rev #3'
    )!;
    viewRevBtn.focus();
    await act(async () => {
      viewRevBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(getRevisionSpy).toHaveBeenCalledWith(
      3,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );

    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Revision #3 Snapshot');
    expect(dialog?.textContent).toContain('Initial draft biography before verification');
    expect(dialog?.querySelector('mark')?.textContent).toBe('studied violin in Dubuque in 1899');

    // Escape closes dialog AND strictly restores focus to the triggering View Rev #3 button
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(document.activeElement).toBe(viewRevBtn);

    // Keyboard-only commenting: Comment on section -> switch to Research Request -> submit
    const commentSectionBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Comment on section:"]'
    )!;
    expect(commentSectionBtn.textContent?.trim()).toBe('Comment on section');
    act(() => {
      commentSectionBtn.click();
    });
    const draftArticle = container.querySelector('[aria-label="New discussion draft"]')!;
    const reqToggleBtn = [...draftArticle.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Research Request'
    )!;
    act(() => {
      reqToggleBtn.click();
    });
    expect(draftArticle.textContent).toContain('Notify me by email when answered');

    const draftTextarea = draftArticle.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setTextareaValue(draftTextarea, 'Could we verify her recital program from 1907?');
    });
    const submitDraftBtn = draftArticle.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      submitDraftBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(createThreadSpy).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Could we verify her recital program from 1907?');

    // Inline reply on thr_current
    const currentCard = container.querySelector<HTMLElement>('[data-thread-id="thr_current"]')!;
    const replyBtn = [...currentCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Reply'
    )!;
    act(() => {
      replyBtn.click();
    });
    act(() => {
      setTextareaValue(
        currentCard.querySelector<HTMLTextAreaElement>('textarea')!,
        'We still have her sheet music!'
      );
    });
    await act(async () => {
      currentCard.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(addReplySpy).toHaveBeenCalledWith('thr_current', { body_md: 'We still have her sheet music!' });

    // Inline delete confirmation (Cancel -> Delete -> Confirm Delete)
    const deleteBtn = [...currentCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete'
    )!;
    act(() => {
      deleteBtn.click();
    });
    expect(currentCard.textContent).toContain('Delete this comment permanently?');
    act(() => {
      [...currentCard.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Cancel')
        ?.click();
    });
    act(() => {
      [...currentCard.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Delete')
        ?.click();
    });
    await act(async () => {
      [...currentCard.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.trim() === 'Delete Comment')
        ?.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(deleteCommentSpy).toHaveBeenCalledWith('cmt_cur_1');

    // TextSelectionPopover: simulate selection inside annotated region
    const region = container.querySelector<HTMLElement>('[data-discussion-field="timeline.ev_1906"]')!;
    const textNode = [...region.querySelectorAll('*')]
      .flatMap((el) => [...el.childNodes])
      .find((n) => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').includes('Cedar Falls'));
    if (textNode) {
      const range = document.createRange();
      const idx = (textNode.nodeValue ?? '').indexOf('Cedar Falls');
      range.setStart(textNode, idx);
      range.setEnd(textNode, idx + 'Cedar Falls'.length);
      range.getBoundingClientRect = () => ({
        left: 140,
        top: 120,
        width: 80,
        height: 18,
        right: 220,
        bottom: 138,
        x: 140,
        y: 120,
        toJSON: () => ({}),
      });
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      act(() => {
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      const popover = container.querySelector('[role="toolbar"][aria-label="Annotate selected text"]');
      expect(popover).not.toBeNull();
      const addCommentBtn = [...(popover?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => b.textContent?.trim() === 'Add Comment'
      );
      act(() => {
        addCommentBtn?.click();
      });
      expect(container.querySelector('[aria-label="New discussion draft"]')).not.toBeNull();
    }

    // Turn OFF Discussion Mode -> clears discussion params while preserving ?from=thomas-alder
    await act(async () => {
      toggleBtn.click();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(latestSearch).toBe('?from=thomas-alder');
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    expect(container.querySelector('[aria-label="Family discussions margin"]')).toBeNull();
  });

  it('shows read-only invite_viewer guest pass UX without write controls', async () => {
    const { client } = createFakeDiscussionsClient(makeInitialThreads());

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: false,
              principal_kind: 'invite_viewer',
              role: 'viewer',
              inviteLabel: 'Reunion Guests',
            }}
            capabilities={{ canEdit: false, hasTalk: true, hasRevisionHistory: true }}
          >
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const rail = container.querySelector('[aria-label="Family discussions margin"]')!;
    expect(rail.textContent).toContain("You're viewing with a guest pass.");
    expect(rail.textContent).toContain('View Rev #3');
    // Zero dead write buttons for guest pass
    expect(
      [...container.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Comment on section')
    ).toBe(false);
    expect(
      [...rail.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'Reply' || b.textContent?.trim() === 'Delete'
      )
    ).toBe(false);
  });

  it('supports LightboxRegionAnnotator normalized 0..1 boxes, keyboard pin fallback, and pointer drag box creation', async () => {
    const { client, createThreadSpy } = createFakeDiscussionsClient(makeInitialThreads());
    let isDrawing = false;
    let draftRegion: NormalizedRect | null = null;

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const renderHarness = () => (
      <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={client}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'viewer',
            displayName: 'Clara Alder',
            email: 'clara@example.com',
          }}
          capabilities={{ canEdit: false, hasTalk: true }}
        >
          <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={7}>
            <ArchivalLightbox
              items={[
                {
                  id: 'med_porch',
                  url: '/media/alder-porch.jpg',
                  alt: 'Alder family porch portrait',
                  caption: 'Alder family porch portrait, 1908',
                  kind: 'record_scan',
                  zoomable: true,
                },
              ]}
              activeIndex={0}
              onClose={() => {}}
              onChangeIndex={() => {}}
              stageOverlayActive={isDrawing}
              renderStageOverlay={(activeItem) => (
                <LightboxRegionAnnotator
                  mediaId={activeItem.id}
                  isDrawing={isDrawing}
                  draftRegion={draftRegion}
                  onFinishDrawing={(region) => {
                    isDrawing = false;
                    draftRegion = region;
                    root.render(renderHarness());
                  }}
                />
              )}
              renderDrawerExtra={(activeItem) => (
                <LightboxDiscussionDrawerSection
                  mediaId={activeItem.id}
                  isDrawing={isDrawing}
                  draftRegion={draftRegion}
                  onStartDrawing={() => {
                    isDrawing = true;
                    draftRegion = null;
                    root.render(renderHarness());
                  }}
                  onCancelDrawing={() => {
                    isDrawing = false;
                    root.render(renderHarness());
                  }}
                  onPinKeyboardRegion={() => {
                    isDrawing = false;
                    draftRegion = DEFAULT_KEYBOARD_PHOTO_REGION;
                    root.render(renderHarness());
                  }}
                  onClearDraftRegion={() => {
                    draftRegion = null;
                    isDrawing = false;
                    root.render(renderHarness());
                  }}
                />
              )}
            />
          </DiscussionModeProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    await act(async () => {
      root.render(renderHarness());
      await new Promise((r) => setTimeout(r, 35));
    });

    // Normalized 0..1 box rendered in % coordinates
    const existingBox = container.querySelector<HTMLElement>('[data-region-thread-id="thr_photo_1"]')!;
    expect(existingBox.style.left).toBe('15%');
    expect(existingBox.style.top).toBe('20%');
    expect(existingBox.style.width).toBe('25%');
    expect(existingBox.style.height).toBe('35%');

    // Clicking pin #1 activates the box & drawer item
    const pinBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Photo annotation 1"]')!;
    act(() => {
      pinBtn.click();
    });
    expect(existingBox.getAttribute('data-region-active')).toBe('true');

    // Keyboard fallback: Mark center area (keyboard) -> centered { 0.25, 0.25, 0.5, 0.5 }
    const pinKeyboardBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Mark center area (keyboard)'
    )!;
    act(() => {
      pinKeyboardBtn.click();
    });
    const draftBox = container.querySelector<HTMLElement>('[data-testid="lightbox-region-draft-box"]')!;
    expect(draftBox.style.left).toBe('25%');
    expect(draftBox.style.width).toBe('50%');

    // Pointer drag box creation
    const markAreaBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Mark area on photo'
    )!;
    act(() => {
      markAreaBtn.click();
    });
    const overlay = container.querySelector<HTMLElement>('[data-testid="lightbox-region-overlay"]')!;
    overlay.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const dragRafQueue: FrameRequestCallback[] = [];
    const dragRafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      dragRafQueue.push(cb);
      return dragRafQueue.length;
    });
    try {
      act(() => {
        overlay.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 20, clientY: 10, pointerId: 1, bubbles: true })
        );
        overlay.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 80, clientY: 40, pointerId: 1, bubbles: true })
        );
        overlay.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 120, clientY: 60, pointerId: 1, bubbles: true })
        );
      });
      expect(dragRafSpy).toHaveBeenCalledTimes(1);
      act(() => {
        while (dragRafQueue.length > 0) {
          dragRafQueue.shift()?.(16);
        }
      });
      const liveDraftBox = container.querySelector<HTMLElement>('[data-testid="lightbox-region-draft-box"]')!;
      expect(liveDraftBox.style.width).toBe('50%');
      expect(liveDraftBox.style.height).toBe('50%');
      act(() => {
        overlay.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 120, clientY: 60, pointerId: 1, bubbles: true })
        );
      });
    } finally {
      dragRafSpy.mockRestore();
    }
    const draggedDraftBox = container.querySelector<HTMLElement>(
      '[data-testid="lightbox-region-draft-box"]'
    )!;
    expect(draggedDraftBox.style.left).toBe('10%');
    expect(draggedDraftBox.style.top).toBe('10%');
    expect(draggedDraftBox.style.width).toBe('50%');
    expect(draggedDraftBox.style.height).toBe('50%');

    // Save the dragged photo note
    const photoTextarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setTextareaValue(photoTextarea, 'Porch railing at the Cedar Falls house.');
    });
    const savePhotoBtn = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find(
      (b) => b.textContent?.trim() === 'Save Photo Note'
    )!;
    await act(async () => {
      savePhotoBtn.click();
      await new Promise((r) => setTimeout(r, 25));
    });

    expect(createThreadSpy).toHaveBeenCalledWith(
      'person',
      'per_clara',
      expect.objectContaining({
        anchor: expect.objectContaining({
          kind: 'media_region',
          media_id: 'med_porch',
          x: 0.1,
          y: 0.1,
          w: 0.5,
          h: 0.5,
        }),
        body_md: 'Porch railing at the Cedar Falls house.',
      })
    );

    // Hover/focus pin, click drawer photo thread item, and toggle cancel drawing
    act(() => {
      pinBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      pinBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      pinBtn.focus();
      pinBtn.blur();
      markAreaBtn.click();
    });
    const cancelDragBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Cancel area drag'
    )!;
    act(() => {
      cancelDragBtn.click();
    });
    const drawerThreadBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('#1 · Thomas Alder')
    )!;
    act(() => {
      drawerThreadBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      drawerThreadBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      drawerThreadBtn.click();
    });
  });

  it('supports deep-link ?discussion=1&thread=, TextSelectionPopover, RevisionSnapshotDialog native modal + backdrop + error states, and error recovery', async () => {
    const { client } = createFakeDiscussionsClient(makeInitialThreads());
    const nativeShowModal = vi.fn(function mockShowModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const nativeClose = vi.fn(function mockClose(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    // Mount directly with ?discussion=1&thread=thr_current
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1&thread=thr_current']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'admin',
              displayName: 'Archive Steward',
              email: 'steward@example.org',
            }}
            capabilities={{ canEdit: true, hasTalk: true, hasRevisionHistory: true }}
          >
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 35));
    });

    // Deep link opens Discussion Mode automatically
    expect(container.querySelector('[aria-label="Family discussions margin"]')).not.toBeNull();

    // Hover/focus and select thread chip button inside rail
    const threadKindBtn = container.querySelector<HTMLButtonElement>(
      '#discussion-thread-thr_current button[aria-pressed]'
    )!;
    act(() => {
      threadKindBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      threadKindBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      threadKindBtn.focus();
      threadKindBtn.blur();
      threadKindBtn.click();
    });

    // Exercise TextSelectionPopover with a DOM Range inside an annotated text region
    const bioRegion = container.querySelector<HTMLElement>('[data-discussion-field="narrative.nar_bio"]')!;
    const walker = document.createTreeWalker(bioRegion, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode()!;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, Math.min(11, textNode.textContent?.length ?? 0));
    range.getBoundingClientRect = () => ({
      left: 40,
      top: 120,
      width: 90,
      height: 18,
      right: 130,
      bottom: 138,
      x: 40,
      y: 120,
      toJSON: () => ({}),
    });
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const popover = container.querySelector('[aria-label="Annotate selected text"]');
    expect(popover).not.toBeNull();

    // Escape dismisses selection popover cleanly
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[aria-label="Annotate selected text"]')).toBeNull();

    // Re-open popover and click Add Comment -> opens draft composer
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const addCommentBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Annotate selected text"] button'),
    ].find((b) => b.textContent?.trim() === 'Add Comment')!;
    act(() => {
      addCommentBtn.click();
    });
    expect(container.querySelector('[aria-label="New discussion draft"]')).not.toBeNull();
    const cancelDraftBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[aria-label="New discussion draft"] button'),
    ].find((b) => b.textContent?.trim() === 'Cancel')!;
    act(() => {
      cancelDraftBtn.click();
    });
    expect(container.querySelector('[aria-label="New discussion draft"]')).toBeNull();

    // Test RevisionSnapshotDialog with native showModal/close + Close button + error state
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & {
      showModal?: () => void;
      close?: () => void;
    };
    const origShowModal = proto.showModal;
    const origClose = proto.close;
    proto.showModal = nativeShowModal;
    proto.close = nativeClose;
    try {
      const failingClient: DiscussionsClient = {
        ...client,
        getRevisionSnapshot: vi.fn(async () => {
          throw new Error('Revision archive temporarily unavailable');
        }),
      };
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
            <ArchiveProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              discussionsClient={failingClient}
              session={{
                authenticated: true,
                principal_kind: 'user',
                role: 'admin',
                displayName: 'Archive Steward',
                email: 'steward@example.org',
              }}
              capabilities={{ canEdit: true, hasTalk: true, hasRevisionHistory: true }}
            >
              <Routes>
                <Route path="/person/:slug" element={<PersonPage />} />
              </Routes>
            </ArchiveProvider>
          </MemoryRouter>
        );
        await new Promise((r) => setTimeout(r, 35));
      });
      const viewRevBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'View Rev #3'
      )!;
      await act(async () => {
        viewRevBtn.click();
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(nativeShowModal).toHaveBeenCalled();
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
      expect(dialog.textContent).toContain('Revision archive temporarily unavailable');

      // Click Close button
      const closeBtn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Close'
      )!;
      await act(async () => {
        closeBtn.click();
        await new Promise((r) => setTimeout(r, 15));
      });
      expect(nativeClose).toHaveBeenCalled();
      expect(document.querySelector('dialog[open]')).toBeNull();
    } finally {
      proto.showModal = origShowModal;
      proto.close = origClose;
    }

    // Toggle Discussion Mode OFF -> returns to Reading Mode with 0 marks
    const exitBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => /^Discuss\b/.test(b.textContent?.trim() ?? '') && b.getAttribute('aria-pressed') === 'true'
    )!;
    act(() => {
      exitBtn.click();
    });
    expect(container.querySelectorAll('mark[data-discussion-thread-id]').length).toBe(0);
    expect(container.querySelector('[aria-label="Family discussions margin"]')).toBeNull();
  });

  it('exercises RevisionSnapshotDialog backdrop light-dismiss, fallback text, and error branches; DiscussionModeContext whole_entity, partial reply delete, and submit errors; TextSelectionPopover Ask a Researcher & edge selections; and Lightbox guest/research error states', async () => {
    // 1. useDiscussionMode() throws outside provider
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const errBox = document.createElement('div');
    document.body.append(errBox);
    const errRoot = createRoot(errBox);
    expect(() => {
      act(() => {
        errRoot.render(<BadDiscussionModeConsumer />);
      });
    }).toThrow('useDiscussionMode must be used inside DiscussionModeProvider');
    act(() => errRoot.unmount());
    errBox.remove();
    errSpy.mockRestore();

    // 2. RevisionSnapshotDialog standalone: backdrop pointer light-dismiss, throwing showModal, non-matching quote, empty snapshot
    const onCloseSpy = vi.fn();
    const snapClient: DiscussionsClient = {
      ...createFakeDiscussionsClient([]).client,
      getRevisionSnapshot: vi
        .fn()
        .mockResolvedValueOnce({
          revision_id: 2,
          entity_type: 'person',
          entity_id: 'per_clara',
          created_at: '2026-04-01T00:00:00Z',
          summary: null,
          data: { body_md: 'Completely different archival paragraph.' },
        })
        .mockResolvedValueOnce({
          revision_id: 1,
          entity_type: 'person',
          entity_id: 'per_clara',
          created_at: '2026-03-01T00:00:00Z',
          summary: null,
          data: {},
        })
        .mockRejectedValueOnce('raw string failure'),
    };
    const dlgContainer = document.createElement('div');
    document.body.append(dlgContainer);
    const dlgRoot = createRoot(dlgContainer);
    cleanups.push(() => {
      act(() => dlgRoot.unmount());
      dlgContainer.remove();
    });

    const proto = HTMLDialogElement.prototype as HTMLDialogElement & {
      showModal?: () => void;
      close?: () => void;
    };
    const origShowModal = proto.showModal;
    proto.showModal = () => {
      throw new Error('showModal blocked');
    };
    try {
      const triggerBtn = document.createElement('button');
      document.body.append(triggerBtn);
      await act(async () => {
        dlgRoot.render(
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={snapClient}
          >
            <RevisionSnapshotDialog
              target={{
                revisionId: 2,
                anchor: {
                  kind: 'text_quote',
                  field: 'narrative.nar_bio',
                  exact: 'missing quote',
                  prefix: '',
                  suffix: '',
                  revision_id: 2,
                },
                triggerEl: triggerBtn,
              }}
              onClose={onCloseSpy}
            />
          </ArchiveProvider>
        );
        await new Promise((r) => setTimeout(r, 25));
      });
      const dlg = dlgContainer.querySelector<HTMLDialogElement>('dialog[open]')!;
      expect(dlg.textContent).toContain('Completely different archival paragraph.');
      expect(dlg.querySelector('mark')).toBeNull();
      dlg.getBoundingClientRect = () => ({
        left: 100,
        top: 100,
        width: 300,
        height: 200,
        right: 400,
        bottom: 300,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      });
      // Pointer down inside -> pointer up outside MUST NOT close
      act(() => {
        dlg.dispatchEvent(new PointerEvent('pointerdown', { clientX: 150, clientY: 150, bubbles: true }));
        dlg.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onCloseSpy).not.toHaveBeenCalled();
      // Pointer down outside -> pointer up outside light-dismisses
      act(() => {
        dlg.dispatchEvent(new PointerEvent('pointerdown', { clientX: 20, clientY: 20, bubbles: true }));
        dlg.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20, bubbles: true }));
      });
      expect(onCloseSpy).toHaveBeenCalledTimes(1);
      triggerBtn.remove();

      // Empty snapshot fallback + non-Error rejection message
      await act(async () => {
        dlgRoot.render(
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={snapClient}
          >
            <RevisionSnapshotDialog
              target={{ revisionId: 1, anchor: null, triggerEl: null }}
              onClose={onCloseSpy}
            />
          </ArchiveProvider>
        );
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(dlgContainer.textContent).toContain('No text snapshot available for this revision.');

      await act(async () => {
        dlgRoot.render(
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={snapClient}
          >
            <RevisionSnapshotDialog
              target={{ revisionId: 9, anchor: null, triggerEl: null }}
              onClose={onCloseSpy}
            />
          </ArchiveProvider>
        );
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(dlgContainer.textContent).toContain('Unable to load historical revision.');
    } finally {
      proto.showModal = origShowModal;
    }

    // 3. DiscussionModeContext + DiscussionMarginRail: whole_entity thread, outdated media_region View Rev,
    //    partial reply delete (thread_deleted: false), reply/draft error alerts, and Ask a Researcher selection popover
    const wholeAndMediaThreads: DiscussionThread[] = [
      ...makeInitialThreads(),
      {
        thread_id: 'thr_whole',
        entity_type: 'person',
        entity_id: 'per_clara',
        revision_id: 7,
        anchor_kind: 'whole_entity',
        anchor: { kind: 'whole_entity', revision_id: 7 },
        thread_kind: 'comment',
        status: 'open',
        author_key: 'usr_clara_rel',
        author_name: 'Clara Alder',
        notify_on_complete: false,
        claimed_by_name: null,
        resolution_summary: null,
        linked_sources: [],
        completion_email_sent_at: null,
        created_at: '2026-06-15T12:00:00Z',
        updated_at: '2026-06-15T12:00:00Z',
        completed_at: null,
        comments: [
          {
            comment_id: 'cmt_whole_1',
            thread_id: 'thr_whole',
            author_key: 'usr_clara_rel',
            author_name: 'Clara Alder',
            author_role: 'viewer',
            body_md: 'Opening note on whole record.',
            is_resolution: false,
            created_at: '2026-06-15T12:00:00Z',
            edited_at: null,
            deleted_at: null,
          },
          {
            comment_id: 'cmt_whole_2',
            thread_id: 'thr_whole',
            author_key: 'usr_clara_rel',
            author_name: 'Clara Alder',
            author_role: 'viewer',
            body_md: 'Second reply to delete individually.',
            is_resolution: false,
            created_at: '2026-06-15T13:00:00Z',
            edited_at: null,
            deleted_at: null,
          },
        ],
      },
    ];
    const baseFake = createFakeDiscussionsClient(wholeAndMediaThreads);
    let failNextCreate = true;
    let failNextReply = true;
    const edgeClient: DiscussionsClient = {
      ...baseFake.client,
      createThread: vi.fn(async (entityType, entityId, input) => {
        if (failNextCreate) {
          failNextCreate = false;
          throw new Error('Could not save draft right now');
        }
        return baseFake.client.createThread(entityType, entityId, input);
      }),
      addReply: vi.fn(async (threadId, input) => {
        if (failNextReply) {
          failNextReply = false;
          throw new Error('Reply network timeout');
        }
        return baseFake.client.addReply(threadId, input);
      }),
    };

    const pageContainer = document.createElement('div');
    document.body.append(pageContainer);
    const pageRoot = createRoot(pageContainer);
    cleanups.push(() => {
      act(() => pageRoot.unmount());
      pageContainer.remove();
    });

    await act(async () => {
      pageRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={edgeClient}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: false, hasTalk: true }}
          >
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 35));
    });

    // Hover highlight mark button to cover mouse enter/leave on AnnotatedTextRegion
    const markBtn = pageContainer.querySelector<HTMLButtonElement>('mark button')!;
    act(() => {
      markBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      markBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });

    // Partial reply delete (thread_deleted: false) + Cancel delete confirmation
    const wholeCard = pageContainer.querySelector<HTMLElement>('#discussion-thread-thr_whole')!;
    const deleteBtns = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Delete'
    );
    act(() => {
      deleteBtns[0]?.click();
    });
    const cancelDelBtn = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Cancel'
    )!;
    act(() => {
      cancelDelBtn.click();
    });
    // Now delete the second reply cleanly (leaves thread intact!)
    const deleteBtnsAfter = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Delete'
    );
    act(() => {
      deleteBtnsAfter[1]?.click();
    });
    const confirmDelBtn = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete Comment'
    )!;
    await act(async () => {
      confirmDelBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(wholeCard.textContent).not.toContain('Second reply to delete individually.');
    expect(wholeCard.textContent).toContain('Opening note on whole record.');

    // Reply error banner + Cancel reply form
    const replyOpenBtn = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Reply'
    )!;
    act(() => {
      replyOpenBtn.click();
    });
    const replyTa = wholeCard.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setTextareaValue(replyTa, 'Will fail once');
    });
    const postReplyBtn = [...wholeCard.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0]!;
    await act(async () => {
      postReplyBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(wholeCard.textContent).toContain('Reply network timeout');
    const cancelReplyBtn = [...wholeCard.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Cancel'
    )!;
    act(() => {
      cancelReplyBtn.click();
    });

    // TextSelectionPopover -> Ask a Researcher + Draft submit error alert
    const bioRegion = pageContainer.querySelector<HTMLElement>(
      '[data-discussion-field="narrative.nar_bio"]'
    )!;
    const tw = document.createTreeWalker(bioRegion, NodeFilter.SHOW_TEXT);
    const tn = tw.nextNode()!;
    const r2 = document.createRange();
    r2.setStart(tn, 0);
    r2.setEnd(tn, Math.min(11, tn.textContent?.length ?? 0));
    r2.getBoundingClientRect = () => ({
      left: 10,
      top: 10,
      width: 60,
      height: 16,
      right: 70,
      bottom: 26,
      x: 10,
      y: 10,
      toJSON: () => ({}),
    });
    const s2 = window.getSelection()!;
    s2.removeAllRanges();
    s2.addRange(r2);
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const askResBtn = [
      ...pageContainer.querySelectorAll<HTMLButtonElement>('[aria-label="Annotate selected text"] button'),
    ].find((b) => b.textContent?.trim() === 'Ask a Researcher')!;
    act(() => {
      askResBtn.click();
    });
    const draftCard = pageContainer.querySelector('[aria-label="New discussion draft"]')!;
    const draftTa = draftCard.querySelector<HTMLTextAreaElement>('textarea')!;
    const notifyCb = draftCard.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => {
      notifyCb.click();
      setTextareaValue(draftTa, 'Check census year');
    });
    const draftSubmit = draftCard.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      draftSubmit.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(draftCard.textContent).toContain('Could not save draft right now');

    // Empty AnnotatedTextRegion plain text mode (as="div" & empty text)
    const emptyBox = document.createElement('div');
    document.body.append(emptyBox);
    const emptyRoot = createRoot(emptyBox);
    cleanups.push(() => {
      act(() => emptyRoot.unmount());
      emptyBox.remove();
    });
    await act(async () => {
      emptyRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={edgeClient}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara">
              <AnnotatedTextRegion field="notes.empty" text="" sectionLabel="Notes" />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // 4. LightboxDiscussionDrawerSection: invite_viewer guest note + Research Request toggle + error alert + pointercancel
    const lbContainer = document.createElement('div');
    document.body.append(lbContainer);
    const lbRoot = createRoot(lbContainer);
    cleanups.push(() => {
      act(() => lbRoot.unmount());
      lbContainer.remove();
    });
    const failingPhotoClient: DiscussionsClient = {
      ...baseFake.client,
      createThread: vi.fn(async () => {
        throw new Error('Photo note failed');
      }),
    };
    await act(async () => {
      lbRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={failingPhotoClient}
            session={{ authenticated: false, principal_kind: 'invite_viewer', inviteLabel: 'Guest' }}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara">
              <LightboxDiscussionDrawerSection
                mediaId="med_porch"
                isDrawing={false}
                draftRegion={null}
                onStartDrawing={() => {}}
                onCancelDrawing={() => {}}
                onPinKeyboardRegion={() => {}}
                onClearDraftRegion={() => {}}
              />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(lbContainer.textContent).toContain('guest pass');

    await act(async () => {
      lbRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={failingPhotoClient}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara">
              <LightboxRegionAnnotator
                mediaId="med_porch"
                isDrawing
                draftRegion={DEFAULT_KEYBOARD_PHOTO_REGION}
                onFinishDrawing={() => {}}
              />
              <LightboxDiscussionDrawerSection
                mediaId="med_porch"
                isDrawing={false}
                draftRegion={DEFAULT_KEYBOARD_PHOTO_REGION}
                onStartDrawing={() => {}}
                onCancelDrawing={() => {}}
                onPinKeyboardRegion={() => {}}
                onClearDraftRegion={() => {}}
              />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 25));
    });
    const ov = lbContainer.querySelector<HTMLElement>('[data-testid="lightbox-region-overlay"]')!;
    ov.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    act(() => {
      ov.dispatchEvent(
        new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 3, bubbles: true })
      );
      ov.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 3, bubbles: true }));
    });
    const photoReqBtn = [...lbContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Research Request'
    )!;
    act(() => {
      photoReqBtn.click();
    });
    const photoNotifyCb = lbContainer.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const photoTa = lbContainer.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      photoNotifyCb.click();
      setTextareaValue(photoTa, 'Who is on the left?');
    });
    const savePhotoNoteBtn = lbContainer.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      savePhotoNoteBtn.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(lbContainer.textContent).toContain('Photo note failed');

    // 5. Direct unit coverage for extractSelectionOffsetsInRegion, DiscussionsClientContext defaults/errors,
    //    DiscussionModeContext list errors + selectThread auto-open + openMediaRegionDraft,
    //    and RevisionSnapshotDialog native Escape + non-native Close button fallback
    const regionDiv = document.createElement('div');
    regionDiv.innerHTML =
      '<p data-discussion-block="true">First block<sup data-discussion-ignore="true">[1]</sup> text</p><p data-discussion-block="true">Second block</p>';
    document.body.append(regionDiv);
    const firstP = regionDiv.querySelectorAll('p')[0]!;
    const secondP = regionDiv.querySelectorAll('p')[1]!;
    const blockRange = document.createRange();
    blockRange.setStart(firstP.firstChild!, 6);
    blockRange.setEnd(secondP.firstChild!, 6);
    const extractedCross = extractSelectionOffsetsInRegion(regionDiv, blockRange);
    expect(extractedCross?.fullText).toBe('First block text\nSecond block');
    expect(extractedCross?.startOffset).toBe(6);
    expect(extractedCross?.endOffset).toBe(23);

    // Element-node range boundaries + collapsed range returns null
    const elemRange = document.createRange();
    elemRange.setStart(firstP, 0);
    elemRange.setEnd(secondP, 1);
    expect(extractSelectionOffsetsInRegion(regionDiv, elemRange)).toBeNull();
    const collapsedRange = document.createRange();
    collapsedRange.setStart(firstP.firstChild!, 2);
    collapsedRange.setEnd(firstP.firstChild!, 2);
    expect(extractSelectionOffsetsInRegion(regionDiv, collapsedRange)).toBeNull();
    regionDiv.remove();

    // Default DiscussionsClientContext outside provider
    const capturedCtxRef: { current: ReturnType<typeof useDiscussionsClient> | null } = { current: null };
    const ctxBox = document.createElement('div');
    document.body.append(ctxBox);
    const ctxRoot = createRoot(ctxBox);
    cleanups.push(() => {
      act(() => ctxRoot.unmount());
      ctxBox.remove();
    });
    act(() => {
      ctxRoot.render(<DiscussionsClientCapture outRef={capturedCtxRef} />);
    });
    expect(capturedCtxRef.current).not.toBeNull();
    expect(await capturedCtxRef.current!.client.listDiscussions('person', 'per_1')).toBeNull();
    expect(await capturedCtxRef.current!.client.getResearchRequestCounts()).toBeNull();
    expect(await capturedCtxRef.current!.client.listResearchRequests()).toBeNull();
    expect(await capturedCtxRef.current!.client.getPreferences()).toBeNull();
    await expect(
      capturedCtxRef.current!.client.createThread('person', 'per_1', {
        anchor: { kind: 'whole_entity', revision_id: 1 },
        thread_kind: 'comment',
        body_md: 'x',
        notify_on_complete: false,
      })
    ).rejects.toThrow();
    await expect(capturedCtxRef.current!.client.addReply('t', { body_md: 'x' })).rejects.toThrow();
    await expect(capturedCtxRef.current!.client.deleteComment('c')).rejects.toThrow();
    await expect(capturedCtxRef.current!.client.getRevisionSnapshot(1)).rejects.toThrow();
    await expect(capturedCtxRef.current!.client.claimResearchRequest('t')).rejects.toThrow();
    await expect(
      capturedCtxRef.current!.client.completeResearchRequest('t', {
        resolution_summary: 'x',
        linked_sources: [],
        send_email: false,
      })
    ).rejects.toThrow();
    await expect(
      capturedCtxRef.current!.client.setPreferences({ research_email_opt_out: true })
    ).rejects.toThrow();
    await capturedCtxRef.current!.refreshOpenResearchCount();
    await capturedCtxRef.current!.refreshResearchPreferences();
    await capturedCtxRef.current!.updateResearchEmailOptOut(true);

    // DiscussionsClientProvider catching errors on refreshOpenResearchCount & refreshResearchPreferences
    const brokenClient: DiscussionsClient = {
      ...baseFake.client,
      listDiscussions: vi.fn(async () => {
        throw new Error('Failed to fetch discussions');
      }),
      getResearchRequestCounts: vi.fn(async () => {
        throw new Error('Queue counts error');
      }),
      listResearchRequests: vi.fn(async () => {
        throw new Error('Queue error');
      }),
      getPreferences: vi.fn(async () => {
        throw new Error('Prefs error');
      }),
    };
    const liveModeRef: { current: ReturnType<typeof useDiscussionMode> | null } = { current: null };
    await act(async () => {
      ctxRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={brokenClient}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara">
              <DiscussionModeCapture clientRef={capturedCtxRef} modeRef={liveModeRef} />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 25));
    });
    await act(async () => {
      await capturedCtxRef.current!.refreshOpenResearchCount();
      await capturedCtxRef.current!.refreshResearchPreferences();
    });
    expect(liveModeRef.current!.error).toBe('Failed to fetch discussions');
    act(() => {
      liveModeRef.current!.selectThread('thr_current');
      liveModeRef.current!.openMediaRegionDraft(
        'med_porch',
        DEFAULT_KEYBOARD_PHOTO_REGION,
        'research_request'
      );
      liveModeRef.current!.openSectionDraft('notes.missing', 'Missing Section', 'comment');
      liveModeRef.current!.clearDraft();
      liveModeRef.current!.selectThread(null);
    });
    expect(liveModeRef.current!.isDiscussionMode).toBe(true);

    // RevisionSnapshotDialog: native showModal+close on Escape, plus fallback Close button when dialog.close missing
    const dlgBox2 = document.createElement('div');
    document.body.append(dlgBox2);
    const dlgRoot2 = createRoot(dlgBox2);
    cleanups.push(() => {
      act(() => dlgRoot2.unmount());
      dlgBox2.remove();
    });
    const onClose2 = vi.fn();
    const okSnapClient: DiscussionsClient = {
      ...baseFake.client,
      getRevisionSnapshot: vi.fn(async () => ({
        revision_id: 4,
        entity_type: 'person' as const,
        entity_id: 'per_clara',
        created_at: '2026-05-01T00:00:00Z',
        summary: 'Summary',
        data: { body_md: 'Historical text here.' },
      })),
    };
    // Case A: no native close() -> Close button runs fallback path
    await act(async () => {
      dlgRoot2.render(
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={okSnapClient}
        >
          <RevisionSnapshotDialog
            target={{ revisionId: 4, anchor: null, triggerEl: null }}
            onClose={onClose2}
          />
        </ArchiveProvider>
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    const closeBtnFallback = [...dlgBox2.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Close'
    )!;
    act(() => {
      closeBtnFallback.click();
    });
    expect(onClose2).toHaveBeenCalledTimes(1);

    // Case B: native showModal + close -> Escape calls dialog.close() and finishClose()
    const origSM2 = proto.showModal;
    const origCl2 = proto.close;
    proto.showModal = function mockSM(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto.close = function mockCl(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
    try {
      await act(async () => {
        dlgRoot2.render(
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={okSnapClient}
          >
            <RevisionSnapshotDialog
              target={{ revisionId: 5, anchor: null, triggerEl: null }}
              onClose={onClose2}
            />
          </ArchiveProvider>
        );
        await new Promise((r) => setTimeout(r, 20));
      });
      const nativeDlg = dlgBox2.querySelector<HTMLDialogElement>('dialog[open]')!;
      act(() => {
        nativeDlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onClose2).toHaveBeenCalledTimes(2);
    } finally {
      proto.showModal = origSM2;
      proto.close = origCl2;
    }
  });

  it('hardens LightboxRegionAnnotator contain bounds, TextSelectionPopover top-bar inset and aside/sup ignoring, RevisionSnapshotDialog narrative markdown extraction, and entity_revisions badges', async () => {
    // 1. LightboxRegionAnnotator object-fit: contain measurement (landscape, portrait, fallback, ResizeObserver)
    const roCallbacks: Array<() => void> = [];
    const origRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      private readonly cb: () => void;
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver);
        roCallbacks.push(this.cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    const lbContainer = document.createElement('div');
    document.body.append(lbContainer);
    const lbRoot = createRoot(lbContainer);
    cleanups.push(() => {
      globalThis.ResizeObserver = origRO;
      act(() => lbRoot.unmount());
      lbContainer.remove();
    });

    const photoThread: DiscussionThread = {
      thread_id: 'thr_photo_rev',
      entity_type: 'person',
      entity_id: 'per_clara',
      revision_id: 2,
      anchor_kind: 'media_region',
      anchor: {
        kind: 'media_region',
        media_id: 'med_1',
        x: 0.2,
        y: 0.2,
        w: 0.4,
        h: 0.4,
        revision_id: 2,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_123456789012345678901234',
      author_name: 'Alex Garcia',
      notify_on_complete: false,
      completion_email_sent_at: null,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      created_at: '2026-06-01T00:00:00Z',
      updated_at: '2026-06-01T00:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_photo_rev',
          thread_id: 'thr_photo_rev',
          author_key: 'usr_123456789012345678901234',
          author_name: 'Alex Garcia',
          author_role: 'viewer',
          body_md: 'Unedited photo annotation',
          is_resolution: false,
          created_at: '2026-06-01T00:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    };
    const fakeLb = createFakeDiscussionsClient([photoThread]);
    fakeLb.client.listDiscussions = vi.fn(async () => ({
      entity_type: 'person' as const,
      entity_id: 'per_clara',
      current_revision_id: 9,
      entity_revisions: { 'media.med_1': 2 },
      threads: [photoThread],
    }));

    await act(async () => {
      lbRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={fakeLb.client}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={9}>
              <div style={{ position: 'relative' }}>
                <img src="/photo.jpg" alt="Historic portrait" />
                <LightboxRegionAnnotator
                  mediaId="med_1"
                  isDrawing={false}
                  draftRegion={null}
                  onFinishDrawing={() => {}}
                />
              </div>
              <DiscussionMarginRail />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Unedited photo should show Rev #2 (not falsely Anchored · added on Rev #2 even though page head is Rev #9)
    expect(lbContainer.textContent).toContain('Rev #2');
    expect(lbContainer.textContent).not.toContain('Anchored · added on Rev #2');

    const img = lbContainer.querySelector<HTMLImageElement>('img')!;
    const overlay = lbContainer.querySelector<HTMLDivElement>('[data-testid="lightbox-region-overlay"]')!;

    // Landscape image inside tall box (natRatio > boxRatio -> top/bottom letterboxing)
    Object.defineProperty(img, 'clientWidth', { configurable: true, value: 400 });
    Object.defineProperty(img, 'clientHeight', { configurable: true, value: 400 });
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 400 });
    act(() => {
      img.dispatchEvent(new Event('load'));
    });
    expect(overlay.style.width).toBe('400px');
    expect(overlay.style.height).toBe('200px');
    expect(overlay.style.top).toBe('100px');

    // Portrait image inside wide box (natRatio < boxRatio -> left/right pillarboxing)
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 400 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 800 });
    act(() => {
      for (const cb of roCallbacks) {
        cb();
      }
    });
    expect(overlay.style.width).toBe('200px');
    expect(overlay.style.height).toBe('400px');
    expect(overlay.style.left).toBe('100px');

    // Zero naturalWidth fallback uses box dimensions directly
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 0 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 0 });
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(overlay.style.width).toBe('400px');
    expect(overlay.style.height).toBe('400px');

    // 2. TextSelectionPopover ignores <aside> and <sup>, respects sticky <header> topInset, and clears on scroll-out
    const stickyHeader = document.createElement('header');
    stickyHeader.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1200,
        height: 60,
        right: 1200,
        bottom: 60,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.prepend(stickyHeader);
    cleanups.push(() => stickyHeader.remove());

    const region = document.createElement('div');
    region.setAttribute('data-discussion-field', 'narrative.nar_1');
    region.innerHTML =
      '<p data-discussion-block="true">Clara lived in Springfield<sup>[1]</sup> for decades.</p><aside>Marginalia citation note</aside>';
    document.body.append(region);
    cleanups.push(() => region.remove());

    const pText = region.querySelector('p')!.firstChild as Text;
    const selRange = document.createRange();
    selRange.setStart(pText, 0);
    selRange.setEnd(pText, 14);
    const extracted = extractSelectionOffsetsInRegion(region, selRange);
    expect(extracted?.fullText).toBe('Clara lived in Springfield for decades.');
    expect(extracted?.fullText).not.toContain('Marginalia');
    expect(extracted?.fullText).not.toContain('[1]');

    // Verify sticky topInset flips popover below selection when selection is near sticky topbar
    const coordsBelow = clampSelectionPopoverPosition(
      { left: 100, top: 72, width: 120, height: 20 },
      { width: 1200, height: 800 },
      { width: 296, height: 48 },
      10,
      68
    );
    expect(coordsBelow.placement).toBe('below');
    expect(coordsBelow.top).toBeGreaterThanOrEqual(68);

    // Mounted TextSelectionPopover respects sticky header, fires mousedown preventDefault, and clears when scrolled out of view
    const popHost = document.createElement('div');
    document.body.append(popHost);
    const popRoot = createRoot(popHost);
    cleanups.push(() => {
      act(() => popRoot.unmount());
      popHost.remove();
    });
    await act(async () => {
      popRoot.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={fakeLb.client}
            dataSource={{
              loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: null, notModified: false }),
              loadReadings: async () => null,
              getSession: async () => ({
                session: {
                  authenticated: true,
                  principal_kind: 'user',
                  email: 'viewer@example.com',
                  displayName: 'Alex Garcia',
                  role: 'viewer',
                },
                capabilities: {
                  canEdit: false,
                  canManageSite: false,
                  canUploadMedia: false,
                  hasRevisionHistory: true,
                  hasTalk: true,
                  isLiveWiki: true,
                },
              }),
            }}
          >
            <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={9}>
              <div data-discussion-field="narrative.nar_1">
                <p data-discussion-block="true">Springfield Illinois archival record</p>
              </div>
              <TextSelectionPopover />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    const popText = popHost.querySelector('p')!.firstChild as Text;
    const popRange = document.createRange();
    popRange.setStart(popText, 0);
    popRange.setEnd(popText, 11);
    popRange.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 120,
        width: 90,
        height: 20,
        right: 190,
        bottom: 140,
        x: 100,
        y: 120,
        toJSON: () => ({}),
      }) as DOMRect;
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(popRange);
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const toolbar = popHost.querySelector<HTMLElement>(
      '[role="toolbar"][aria-label="Annotate selected text"]'
    );
    expect(toolbar).not.toBeNull();
    const mdEvt = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => {
      toolbar!.dispatchEvent(mdEvt);
    });
    expect(mdEvt.defaultPrevented).toBe(true);

    // Scrolled above sticky header -> popover hides cleanly
    popRange.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 5,
        width: 90,
        height: 20,
        right: 190,
        bottom: 25,
        x: 100,
        y: 5,
        toJSON: () => ({}),
      }) as DOMRect;
    const scrollRafQueue: FrameRequestCallback[] = [];
    const scrollRafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      scrollRafQueue.push(cb);
      return scrollRafQueue.length;
    });
    try {
      act(() => {
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('scroll'));
      });
      expect(scrollRafSpy).toHaveBeenCalledTimes(1);
      act(() => {
        while (scrollRafQueue.length > 0) {
          scrollRafQueue.shift()?.(16);
        }
      });
    } finally {
      scrollRafSpy.mockRestore();
    }
    expect(popHost.querySelector('[role="toolbar"][aria-label="Annotate selected text"]')).toBeNull();

    // Zero-size range falls back to regionEl bounding rect; zero-height header falls back to margin 10; Escape dismisses
    stickyHeader.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1200,
        height: 0,
        right: 1200,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    const popRegion = popHost.querySelector<HTMLElement>('[data-discussion-field="narrative.nar_1"]')!;
    popRegion.getBoundingClientRect = () =>
      ({
        left: 80,
        top: 200,
        width: 300,
        height: 40,
        right: 380,
        bottom: 240,
        x: 80,
        y: 200,
        toJSON: () => ({}),
      }) as DOMRect;
    popRange.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        right: 0,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(popHost.querySelector('[role="toolbar"][aria-label="Annotate selected text"]')).not.toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(popHost.querySelector('[role="toolbar"][aria-label="Annotate selected text"]')).toBeNull();

    // Empty data-discussion-field attribute and missing header both fail closed without throwing
    stickyHeader.remove();
    popRegion.setAttribute('data-discussion-field', '');
    act(() => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(popHost.querySelector('[role="toolbar"][aria-label="Annotate selected text"]')).toBeNull();
    sel.removeAllRanges();

    // 3. RevisionSnapshotDialog strips raw narrative markdown footnote tokens when highlighting historical quotes
    const snapHost = document.createElement('div');
    document.body.append(snapHost);
    const snapRoot = createRoot(snapHost);
    cleanups.push(() => {
      act(() => snapRoot.unmount());
      snapHost.remove();
    });
    const narSnapClient: DiscussionsClient = {
      ...fakeLb.client,
      getRevisionSnapshot: vi.fn(async () => ({
        revision_id: 11,
        entity_type: 'narrative' as const,
        entity_id: 'nar_1',
        created_at: '2026-05-01T00:00:00Z',
        summary: 'Original narrative',
        data: {
          body_md: 'In May 1849, he received U.S. Patent No. 6,469.[^src_patent_1]',
        },
      })),
    };
    await act(async () => {
      snapRoot.render(
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={narSnapClient}
        >
          <RevisionSnapshotDialog
            target={{
              revisionId: 11,
              anchor: {
                kind: 'text_quote',
                field: 'narrative.nar_1',
                exact: 'U.S. Patent No. 6,469',
                prefix: 'received ',
                suffix: '.',
                revision_id: 11,
              },
              triggerEl: null,
            }}
            onClose={() => {}}
          />
        </ArchiveProvider>
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(snapHost.textContent).not.toContain('[^src_patent_1]');
    expect(snapHost.querySelector('mark')?.textContent).toBe('U.S. Patent No. 6,469');
  });

  it('places mobile docked selection bar clear of OS zones, opens DiscussionMobileSheet on compact viewports, and supports AnnotatedTextRegion heading/hideSectionButton', async () => {
    // 1. resolveMobileDockedSelectionPlacement across all 4 branches
    expect(
      resolveMobileDockedSelectionPlacement(
        { left: 40, top: 380, width: 120, height: 22 },
        { width: 390, height: 844 },
        104,
        118
      )
    ).toEqual({ dock: 'top', topPx: 108, bottomPx: null });
    expect(
      resolveMobileDockedSelectionPlacement(
        { left: 40, top: 140, width: 120, height: 22 },
        { width: 390, height: 844 },
        104,
        118
      )
    ).toEqual({ dock: 'bottom', topPx: null, bottomPx: 84 });
    // Tall selection spanning viewport: more space at bottom vs more space at top
    expect(
      resolveMobileDockedSelectionPlacement(
        { left: 40, top: 120, width: 120, height: 550 },
        { width: 390, height: 844 },
        104,
        118
      )
    ).toEqual({ dock: 'bottom', topPx: null, bottomPx: 84 });
    expect(
      resolveMobileDockedSelectionPlacement(
        { left: 40, top: 260, width: 120, height: 480 },
        { width: 390, height: 844 },
        104,
        118
      )
    ).toEqual({ dock: 'top', topPx: 108, bottomPx: null });

    // 2. Compact viewport (< 1024px) & coarse pointer: docked TextSelectionPopover + DiscussionMobileSheet
    const origMatchMedia = window.matchMedia;
    const origInnerWidth = window.innerWidth;
    const mqlListeners = new Set<EventListenerOrEventListenerObject>();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('max-width: 1023px') || query.includes('pointer: coarse'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
          mqlListeners.add(cb);
        },
        removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
          mqlListeners.delete(cb);
        },
        dispatchEvent: () => true,
      }) as unknown as MediaQueryList) as typeof window.matchMedia;

    const { client } = createFakeDiscussionsClient(makeInitialThreads());
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
      window.matchMedia = origMatchMedia;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
    });

    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
            <ArchiveProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              discussionsClient={client}
              session={{
                authenticated: true,
                principal_kind: 'user',
                role: 'editor',
                displayName: 'Alex Garcia',
                email: 'alex@example.com',
              }}
              capabilities={{ canEdit: true, hasTalk: true, hasRevisionHistory: true }}
            >
              <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={7}>
                <AnnotatedTextRegion
                  field="narrative.nar_1.title"
                  text="Clara Alder Biography Heading"
                  sectionLabel="Biography heading"
                  as="h3"
                  hideSectionButton
                />
                <AnnotatedTextRegion
                  field="timeline.ev_1906"
                  text="Clara taught piano in Cedar Falls for forty years."
                  sectionLabel="Piano career"
                />
                <TextSelectionPopover />
                <DiscussionMarginRail />
              </DiscussionModeProvider>
            </ArchiveProvider>
          </MemoryRouter>
        );
        await new Promise((r) => setTimeout(r, 30));
      });

      // Heading renders semantic <h3> without a duplicate Comment on section button
      const heading = container.querySelector('[data-discussion-field="narrative.nar_1.title"] h3');
      expect(heading?.textContent).toBe('Clara Alder Biography Heading');
      const sectionBtns = container.querySelectorAll<HTMLButtonElement>(
        'button[aria-label^="Comment on section:"]'
      );
      expect(sectionBtns).toHaveLength(1);

      // Tapping "Comment on section" on compact viewport opens DiscussionMobileSheet
      const triggerBtn = sectionBtns[0]!;
      triggerBtn.focus();
      act(() => {
        triggerBtn.click();
      });
      const sheet = container.querySelector<HTMLDialogElement>('[data-testid="discussion-mobile-sheet"]');
      expect(sheet).not.toBeNull();
      expect(sheet?.textContent).toContain('Add Family Comment');

      // Dismiss sheet via Escape restores focus to trigger
      act(() => {
        sheet?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        );
      });
      expect(container.querySelector('[data-testid="discussion-mobile-sheet"]')).toBeNull();
      expect(document.activeElement).toBe(triggerBtn);

      // Docked TextSelectionPopover renders on coarse/compact viewport and handles Dismiss & Ask a Researcher
      const region = container.querySelector<HTMLElement>('[data-discussion-field="timeline.ev_1906"]')!;
      const textNode = [...region.querySelectorAll('*'), region]
        .flatMap((el) => [...el.childNodes])
        .find((n) => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').includes('Cedar Falls'));
      expect(textNode).toBeDefined();
      const range = document.createRange();
      const idx = (textNode!.nodeValue ?? '').indexOf('Cedar Falls');
      range.setStart(textNode!, idx);
      range.setEnd(textNode!, idx + 'Cedar Falls'.length);
      range.getBoundingClientRect = () => ({
        left: 60,
        top: 380,
        width: 110,
        height: 22,
        right: 170,
        bottom: 402,
        x: 60,
        y: 380,
        toJSON: () => ({}),
      });
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      act(() => {
        document.dispatchEvent(new Event('selectionchange'));
      });

      const dockedBar = container.querySelector<HTMLElement>('[data-selection-dock]');
      expect(dockedBar).not.toBeNull();
      expect(dockedBar?.getAttribute('data-selection-dock')).toBe('top');
      expect(dockedBar?.textContent).toContain('Cedar Falls');

      const dismissBtn = dockedBar?.querySelector<HTMLButtonElement>(
        'button[aria-label="Dismiss selection actions"]'
      );
      act(() => {
        dismissBtn?.click();
      });
      expect(container.querySelector('[data-selection-dock]')).toBeNull();

      // Re-select and invoke Ask a Researcher even if selection clears between pointerdown and click
      sel?.removeAllRanges();
      sel?.addRange(range);
      act(() => {
        document.dispatchEvent(new Event('selectionchange'));
      });
      const askBtn = [
        ...(container.querySelectorAll<HTMLButtonElement>('[data-selection-dock] button') ?? []),
      ].find((b) => b.textContent?.trim() === 'Ask a Researcher')!;
      act(() => {
        askBtn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        sel?.removeAllRanges();
        askBtn.click();
      });
      const researchSheet = container.querySelector<HTMLDialogElement>(
        '[data-testid="discussion-mobile-sheet"]'
      );
      expect(researchSheet?.textContent).toContain('Ask a Researcher');

      // Close button dismisses cleanly
      const closeBtn = [...(researchSheet?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => b.textContent?.trim() === 'Close'
      )!;
      act(() => {
        closeBtn.click();
      });
      expect(container.querySelector('[data-testid="discussion-mobile-sheet"]')).toBeNull();

      // 3. Direct DiscussionMobileSheet backdrop pointer dismiss & thread title branch
      const onSheetClose = vi.fn();
      const backdropHost = document.createElement('div');
      document.body.append(backdropHost);
      const backdropRoot = createRoot(backdropHost);
      cleanups.push(() => {
        act(() => backdropRoot.unmount());
        backdropHost.remove();
      });
      const threadItem = {
        thread: makeInitialThreads()[0]!,
        textResolution: null,
        mediaResolution: null,
        isOutdated: false,
        targetRevisionId: 7,
      };
      act(() => {
        backdropRoot.render(
          <DiscussionMobileSheet
            draftAnchor={null}
            activeThread={threadItem}
            canContribute
            onClose={onSheetClose}
            renderDraftCard={() => <div>Draft</div>}
            renderThreadCard={() => <div>Thread Body</div>}
          />
        );
      });
      const directDialog = backdropHost.querySelector<HTMLDialogElement>(
        '[data-testid="discussion-mobile-sheet"]'
      )!;
      expect(directDialog.textContent).toContain('Family Discussion');
      directDialog.getBoundingClientRect = () => ({
        left: 0,
        top: 300,
        right: 390,
        bottom: 844,
        width: 390,
        height: 544,
        x: 0,
        y: 300,
        toJSON: () => ({}),
      });
      act(() => {
        directDialog.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 100, clientY: 50, bubbles: true })
        );
        directDialog.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 100, clientY: 50, bubbles: true })
        );
      });
      expect(onSheetClose).toHaveBeenCalledTimes(1);
    } finally {
      window.matchMedia = origMatchMedia;
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
    }
  });

  it('resolves opaque entity ID deep links on PersonPage and PlacePage via byId fallback', async () => {
    const { client } = createFakeDiscussionsClient(makeInitialThreads());
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/per_clara?discussion=1&thread=thr_current']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
              <Route path="/place/:slug" element={<PlacePage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(container.textContent).toContain('Clara Alder');
    expect(container.textContent).not.toContain('Person Not Found');

    const placeContainer = document.createElement('div');
    document.body.append(placeContainer);
    const placeRoot = createRoot(placeContainer);
    cleanups.push(() => {
      act(() => placeRoot.unmount());
      placeContainer.remove();
    });

    const firstPlace = TEST_BUNDLE.places[0]!;
    await act(async () => {
      placeRoot.render(
        <MemoryRouter initialEntries={[`/place/${firstPlace.id}?discussion=1&thread=thr_current`]}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
            <Routes>
              <Route path="/place/:slug" element={<PlacePage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(placeContainer.textContent).toContain(firstPlace.name);
  });

  it('auto-opens PersonMediaLightbox on media_region deep links, stays closed after dismiss, resolves bundle.media fallback, renders visual photo-anchor cards and missing-media fallbacks, and copies per-thread links from both rail and lightbox', async () => {
    const baseMedia = TEST_BUNDLE.media ?? [];
    const bundleWithExtraMedia: ArchiveBundle = {
      ...TEST_BUNDLE,
      media: [
        ...baseMedia,
        {
          id: 'med_other_archive',
          kind: 'family_photo',
          file: '/media/cedar-falls-picnic.jpg',
          caption: 'Cedar Falls Summer Picnic, 1912',
          date_edtf: '1912',
          person_ids: ['per_thomas'],
        },
      ],
    };

    const photoThreads: DiscussionThread[] = [
      ...makeInitialThreads(),
      {
        thread_id: 'thr_photo_bundle_only',
        entity_type: 'person',
        entity_id: 'per_clara',
        revision_id: 7,
        anchor_kind: 'media_region',
        anchor: {
          kind: 'media_region',
          media_id: 'med_other_archive',
          x: 0.4,
          y: 0.1,
          w: 0.3,
          h: 0.4,
          revision_id: 7,
        },
        thread_kind: 'research_request',
        status: 'open',
        author_key: 'usr_thomas',
        author_name: 'Thomas Alder',
        notify_on_complete: true,
        claimed_by_name: null,
        resolution_summary: null,
        linked_sources: [],
        completion_email_sent_at: null,
        created_at: '2026-06-16T13:00:00Z',
        updated_at: '2026-06-16T13:00:00Z',
        completed_at: null,
        comments: [
          {
            comment_id: 'cmt_ph_bundle',
            thread_id: 'thr_photo_bundle_only',
            author_key: 'usr_thomas',
            author_name: 'Thomas Alder',
            author_role: 'viewer',
            body_md: 'Is that Clara standing behind the picnic table?',
            is_resolution: false,
            created_at: '2026-06-16T13:00:00Z',
            edited_at: null,
            deleted_at: null,
          },
        ],
      },
      {
        thread_id: 'thr_photo_missing',
        entity_type: 'person',
        entity_id: 'per_clara',
        revision_id: 7,
        anchor_kind: 'media_region',
        anchor: {
          kind: 'media_region',
          media_id: 'med_redacted_999',
          x: 0.2,
          y: 0.3,
          w: 0.2,
          h: 0.2,
          revision_id: 7,
        },
        thread_kind: 'comment',
        status: 'open',
        author_key: 'usr_thomas',
        author_name: 'Thomas Alder',
        notify_on_complete: false,
        claimed_by_name: null,
        resolution_summary: null,
        linked_sources: [],
        completion_email_sent_at: null,
        created_at: '2026-06-16T14:00:00Z',
        updated_at: '2026-06-16T14:00:00Z',
        completed_at: null,
        comments: [
          {
            comment_id: 'cmt_ph_missing',
            thread_id: 'thr_photo_missing',
            author_key: 'usr_thomas',
            author_name: 'Thomas Alder',
            author_role: 'viewer',
            body_md: 'Note on a redacted photograph.',
            is_resolution: false,
            created_at: '2026-06-16T14:00:00Z',
            edited_at: null,
            deleted_at: null,
          },
        ],
      },
    ];

    // Pure helper checks: buildDiscussionThreadUrl & resolveMediaRegionLightboxState
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/per_living_42',
        search: '?from=thomas-alder',
        threadId: 'thr_photo_1',
        baseUrl: '/kinloom/',
        origin: 'https://alder.example.com',
      })
    ).toBe(
      'https://alder.example.com/kinloom/person/per_living_42?from=thomas-alder&discussion=1&thread=thr_photo_1'
    );
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/per_living_42',
        search: '',
        threadId: 'thr_photo_1',
        baseUrl: '///',
        origin: 'https://alder.example.com',
      })
    ).toBe('https://alder.example.com/person/per_living_42?discussion=1&thread=thr_photo_1');
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/per_living_42',
        search: '',
        threadId: 'thr_photo_1',
        baseUrl: '///kinloom/archive///',
        origin: 'https://alder.example.com',
      })
    ).toBe('https://alder.example.com/kinloom/archive/person/per_living_42?discussion=1&thread=thr_photo_1');
    // Strips private tokens/secrets, normalizes relative/absolute baseUrl, and redacts living slugs via opaquePersonId
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/alex-garcia',
        search: '?og=sig_secret&token=tok_123&invite=inv_abc&code=999&from=thomas-alder',
        threadId: 'thr_photo_1',
        baseUrl: './',
        origin: 'https://alder.example.com',
        opaquePersonId: 'per_living_42',
      })
    ).toBe(
      'https://alder.example.com/person/per_living_42?from=thomas-alder&discussion=1&thread=thr_photo_1'
    );
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/per_clara',
        search: '?auth_key=hidden&session=abc',
        threadId: 'thr_photo_1',
        baseUrl: 'https://alder.example.com/kinloom/',
        origin: 'https://alder.example.com',
      })
    ).toBe('https://alder.example.com/kinloom/person/per_clara?discussion=1&thread=thr_photo_1');
    expect(
      buildDiscussionThreadUrl({
        pathname: '/person/per_clara',
        search: '',
        threadId: 'thr_photo_1',
        baseUrl: '../outside',
        origin: 'https://alder.example.com',
      })
    ).toBe('https://alder.example.com/person/per_clara?discussion=1&thread=thr_photo_1');
    expect(resolveMediaRegionLightboxState(baseMedia, bundleWithExtraMedia.media, 'med_porch')).toEqual({
      kind: 'gallery',
      index: 0,
    });
    expect(
      resolveMediaRegionLightboxState(baseMedia, bundleWithExtraMedia.media, 'med_other_archive')
    ).toEqual({
      kind: 'single',
      media: expect.objectContaining({ id: 'med_other_archive' }),
    });
    expect(resolveMediaRegionLightboxState(baseMedia, bundleWithExtraMedia.media, 'med_nope')).toBeNull();

    const { client } = createFakeDiscussionsClient(photoThreads);
    const navRef: { current: ((to: string) => void) | null } = { current: null };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    const writeTextMock = vi.fn(async (_text: string) => undefined);
    const origClipboardDesc = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    try {
      // 1. Landing on ?discussion=1&thread=thr_photo_1 auto-opens PersonMediaLightbox on med_porch
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={['/person/per_clara?discussion=1&thread=thr_photo_1']}>
            <ArchiveProvider
              siteConfig={SITE_CONFIG}
              initialBundle={bundleWithExtraMedia}
              discussionsClient={client}
              session={{
                authenticated: true,
                principal_kind: 'user',
                role: 'viewer',
                displayName: 'Clara Alder',
                email: 'clara@example.com',
              }}
              capabilities={{ canEdit: false, hasTalk: true }}
            >
              <NavCapture outRef={navRef} />
              <Routes>
                <Route path="/person/:slug" element={<PersonPage />} />
              </Routes>
            </ArchiveProvider>
          </MemoryRouter>
        );
        await new Promise((r) => setTimeout(r, 40));
      });

      const openDialog = container.querySelector<HTMLDialogElement>('dialog');
      expect(openDialog).not.toBeNull();
      const activeRegionBox = container.querySelector<HTMLElement>('[data-region-thread-id="thr_photo_1"]');
      expect(activeRegionBox).not.toBeNull();
      expect(activeRegionBox?.getAttribute('data-region-active')).toBe('true');

      // 2. Copy link inside LightboxPhotoThreadList copies full URL with opaque route & announces confirmation
      const lightboxCopyBtn = openDialog?.querySelector<HTMLButtonElement>(
        '[data-testid="copy-thread-link-thr_photo_1"]'
      );
      expect(lightboxCopyBtn).not.toBeNull();
      await act(async () => {
        lightboxCopyBtn?.click();
        await new Promise((r) => setTimeout(r, 15));
      });
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining('/person/per_clara?discussion=1&thread=thr_photo_1')
      );
      expect(writeTextMock.mock.calls[0]?.[0]).not.toContain('clara-alder');
      expect(lightboxCopyBtn?.textContent).toContain('Copied');
      const liveRegion = container.querySelector<HTMLElement>('[aria-live="polite"][aria-atomic="true"]');
      expect(liveRegion?.textContent).toContain('Discussion link copied to clipboard.');

      // 3. Closing the lightbox keeps it closed while activeThreadId stays thr_photo_1
      const closeLightboxBtn = [...(openDialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
        (b) => b.textContent?.trim() === 'Close'
      );
      expect(closeLightboxBtn).not.toBeUndefined();
      await act(async () => {
        closeLightboxBtn?.click();
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(container.querySelector('dialog')).toBeNull();

      // 4. Margin rail shows visual photo-anchor cards (thumbnail + region box + caption + Open photo) and no raw coordinates
      const rail = container.querySelector<HTMLElement>('[aria-label="Family discussions margin"]')!;
      expect(rail.textContent).not.toContain('Photo area (');

      const photoCard = rail.querySelector<HTMLElement>(
        '[data-thread-id="thr_photo_1"] [data-testid="photo-anchor-card"]'
      )!;
      expect(photoCard).not.toBeNull();
      expect(photoCard.textContent).toContain('Alder family porch portrait, 1908');
      expect(photoCard.textContent).toContain('Open photo');
      const thumbImg = photoCard.querySelector<HTMLImageElement>('img');
      expect(thumbImg?.getAttribute('src')).toContain('/media/alder-porch.jpg');
      const miniRegion = photoCard.querySelector<HTMLElement>('[data-testid="photo-anchor-region-box"]')!;
      expect(miniRegion.style.left).toBe('15%');
      expect(miniRegion.style.top).toBe('20%');
      expect(miniRegion.style.width).toBe('25%');
      expect(miniRegion.style.height).toBe('35%');

      // Missing/redacted media renders clear fallback without broken <img> or raw coordinates
      const missingCard = rail.querySelector<HTMLElement>('[data-thread-id="thr_photo_missing"]')!;
      expect(missingCard.querySelector('[data-testid="photo-anchor-fallback"]')).not.toBeNull();
      expect(missingCard.textContent).toContain('Photo unavailable');
      expect(missingCard.querySelector('img')).toBeNull();

      // 5. Clicking the photo-anchor card in DiscussionMarginRail selects thread and opens PersonMediaLightbox
      await act(async () => {
        photoCard.click();
        await new Promise((r) => setTimeout(r, 25));
      });
      expect(container.querySelector('dialog')).not.toBeNull();
      expect(container.querySelector('[data-region-thread-id="thr_photo_1"]')).not.toBeNull();

      // Close again, then navigate to another media_region thread whose photo is only in bundle.media
      await act(async () => {
        [...container.querySelectorAll<HTMLButtonElement>('dialog button')]
          .find((b) => b.textContent?.trim() === 'Close')
          ?.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(container.querySelector('dialog')).toBeNull();

      await act(async () => {
        navRef.current?.('/person/per_clara?discussion=1&thread=thr_photo_bundle_only');
        await new Promise((r) => setTimeout(r, 35));
      });
      const fallbackDialog = container.querySelector<HTMLDialogElement>('dialog');
      expect(fallbackDialog).not.toBeNull();
      expect(fallbackDialog?.textContent).toContain('Cedar Falls Summer Picnic, 1912');
      const bundleRegionBox = fallbackDialog?.querySelector<HTMLElement>(
        '[data-region-thread-id="thr_photo_bundle_only"]'
      );
      expect(bundleRegionBox?.getAttribute('data-region-active')).toBe('true');

      // 6. Copy link in DiscussionMarginRail falls back to selectable URL input when clipboard fails
      const origExecCommand = document.execCommand;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: vi.fn(async () => {
            throw new Error('denied');
          }),
        },
      });
      document.execCommand = vi.fn(() => false);
      try {
        const railCopyBtn = rail.querySelector<HTMLButtonElement>(
          '[data-testid="copy-thread-link-thr_photo_bundle_only"]'
        )!;
        await act(async () => {
          railCopyBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
        const fallbackInput = rail.querySelector<HTMLInputElement>(
          '[data-thread-id="thr_photo_bundle_only"] input[aria-label="Direct thread link"]'
        );
        expect(fallbackInput).not.toBeNull();
        expect(fallbackInput?.value).toContain('/person/per_clara?discussion=1&thread=thr_photo_bundle_only');
        expect(liveRegion?.textContent).toContain('Clipboard unavailable.');
      } finally {
        document.execCommand = origExecCommand;
      }
    } finally {
      if (origClipboardDesc) {
        Object.defineProperty(navigator, 'clipboard', origClipboardDesc);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  });

  it('clamps malformed/NaN photo-anchor coordinates safely and omits Open photo button when lightbox handoff is unavailable', async () => {
    const malformedThread: DiscussionThread = {
      thread_id: 'thr_photo_malformed',
      entity_type: 'place',
      entity_id: 'plc_alder_farm',
      revision_id: 2,
      anchor_kind: 'media_region',
      anchor: {
        kind: 'media_region',
        media_id: 'med_porch',
        x: Number.NaN,
        y: Number.POSITIVE_INFINITY,
        w: -5,
        h: 99,
        revision_id: 2,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-16T15:00:00Z',
      updated_at: '2026-06-16T15:00:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_malformed',
          thread_id: 'thr_photo_malformed',
          author_key: 'usr_thomas',
          author_name: 'Thomas Alder',
          author_role: 'viewer',
          body_md: 'Malformed anchor payload test.',
          is_resolution: false,
          created_at: '2026-06-16T15:00:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    };

    const { client } = createFakeDiscussionsClient([malformedThread]);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/place/plc_alder_farm?discussion=1']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: false, hasTalk: true }}
          >
            <DiscussionModeProvider entityType="place" entityId="plc_alder_farm">
              <DiscussionMarginRail />
            </DiscussionModeProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 30));
    });

    const preview = container.querySelector<HTMLElement>('[data-testid="photo-anchor-preview"]');
    expect(preview).not.toBeNull();
    expect(container.querySelector('[data-testid="photo-anchor-card"]')).toBeNull();
    expect(preview?.textContent).not.toContain('Open photo');

    const regionBox = preview?.querySelector<HTMLElement>('[data-testid="photo-anchor-region-box"]');
    expect(regionBox).not.toBeNull();
    for (const prop of ['left', 'top', 'width', 'height'] as const) {
      const pct = Number.parseFloat(regionBox?.style[prop] ?? 'NaN');
      expect(Number.isFinite(pct)).toBe(true);
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThanOrEqual(100);
    }
  });

  it('opens, highlights, and scrolls to a deep-linked narrative discussion thread on PersonPage', async () => {
    const narThread: DiscussionThread = {
      thread_id: 'thr_nar_deep',
      entity_type: 'narrative',
      entity_id: 'nar_bio',
      revision_id: 4,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'body_md',
        exact: 'taught piano in Cedar Falls',
        prefix: 'Clara Alder ',
        suffix: ' alongside Thomas Alder.',
        revision_id: 4,
      },
      thread_kind: 'research_request',
      status: 'answered',
      author_name: 'Sidney Jones',
      author_key: 'usr_sidney',
      notify_on_complete: true,
      claimed_by_name: 'Zhang Wei',
      resolution_summary: 'Verified in Cedar Falls school ledger.',
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-02T12:00:00.000Z',
      updated_at: '2026-06-02T13:00:00.000Z',
      completed_at: '2026-06-02T13:00:00.000Z',
      comments: [
        {
          comment_id: 'cmt_nar_1',
          thread_id: 'thr_nar_deep',
          author_name: 'Sidney Jones',
          author_key: 'usr_sidney',
          author_role: 'viewer',
          body_md: 'Where is the Cedar Falls ledger held?',
          is_resolution: false,
          created_at: '2026-06-02T12:00:00.000Z',
          edited_at: null,
          deleted_at: null,
        },
        {
          comment_id: 'cmt_nar_2',
          thread_id: 'thr_nar_deep',
          author_name: 'Zhang Wei',
          author_key: 'usr_zhang',
          author_role: 'editor',
          body_md: 'Verified in Cedar Falls school ledger.',
          is_resolution: true,
          created_at: '2026-06-02T13:00:00.000Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    };

    const { client: baseClient } = createFakeDiscussionsClient([narThread]);
    const client = {
      ...baseClient,
      listDiscussions: vi.fn(async () => ({
        entity_type: 'person' as const,
        entity_id: 'per_clara',
        current_revision_id: 7,
        entity_revisions: { 'narrative.nar_bio': 4 },
        threads: [narThread],
      })),
    };

    const scrollSpy = vi.fn();
    const origScrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollSpy,
    });

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      if (origScrollDescriptor) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', origScrollDescriptor);
      } else {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
      }
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/person/clara-alder?discussion=1&thread=thr_nar_deep']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE} discussionsClient={client}>
            <Routes>
              <Route path="/person/:slug" element={<PersonPage />} />
            </Routes>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await new Promise((r) => setTimeout(r, 40));
    });

    // Deep-linked narrative thread card is active and scrolled into view
    const card = container.querySelector<HTMLElement>('#discussion-thread-thr_nar_deep');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Verified in Cedar Falls school ledger.');
    expect(card?.querySelector('button[aria-pressed="true"]')).not.toBeNull();
    expect(scrollSpy).toHaveBeenCalled();

    // Quoted text inside narrative.nar_bio is highlighted across inline nodes and marked active
    const bioRegion = container.querySelector<HTMLElement>('[data-discussion-field="narrative.nar_bio"]');
    expect(bioRegion).not.toBeNull();
    const activeMarks = [...(bioRegion?.querySelectorAll('button[aria-pressed="true"]') ?? [])];
    expect(activeMarks.length).toBeGreaterThan(0);
    expect(activeMarks.map((el) => el.textContent ?? '').join('')).toContain('taught piano');
  });

  it('DiscussionComposerForm handles uncontrolled toggles, blank/in-flight guards, non-Error fallback, resetBodyOnSuccess, and finally re-enable', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    let resolveSubmit: (() => void) | null = null;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSubmit = resolve;
        })
    );
    const onCancel = vi.fn();

    act(() => {
      root.render(
        <DiscussionComposerForm
          modeGroupLabel="Photo note type"
          textareaLabel="Photo annotation note"
          textareaPlaceholder="Who or what is shown in this marked area?"
          submitLabel="Save Photo Note"
          fallbackErrorMessage="Unable to save photo note."
          resetBodyOnSuccess
          onCancel={onCancel}
          onSubmit={onSubmit}
        />
      );
    });

    const form = container.querySelector<HTMLFormElement>('form')!;
    const commentBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Family Comment'
    )!;
    const requestBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Research Request'
    )!;
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    // Blank submission is ignored even when dispatched directly on the form
    act(() => {
      setTextareaValue(textarea, '   ');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();

    // Uncontrolled mode toggles Research Request -> Family Comment
    act(() => {
      requestBtn.click();
    });
    expect(requestBtn.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('input[type="checkbox"]')).not.toBeNull();

    act(() => {
      commentBtn.click();
    });
    expect(commentBtn.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();

    // In-flight submission disables controls, ignores duplicate submit, resets body & re-enables in finally
    act(() => {
      setTextareaValue(textarea, '  Porch railing detail  ');
    });
    act(() => {
      submitBtn.click();
    });
    expect(submitBtn.disabled).toBe(true);
    expect(submitBtn.textContent?.trim()).toBe('Saving…');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      threadKind: 'comment',
      bodyMd: 'Porch railing detail',
      notifyOnComplete: false,
    });

    await act(async () => {
      resolveSubmit?.();
    });
    expect(textarea.value).toBe('');
    expect(submitBtn.textContent?.trim()).toBe('Save Photo Note');

    // Non-Error rejection displays caller fallbackErrorMessage and re-enables controls
    onSubmit.mockRejectedValueOnce('network down');
    act(() => {
      setTextareaValue(textarea, 'Second attempt');
    });
    await act(async () => {
      submitBtn.click();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Unable to save photo note.');
    expect(submitBtn.disabled).toBe(false);
    expect(submitBtn.textContent?.trim()).toBe('Save Photo Note');

    // Opted-out notice and character counter near 4000-char limit in DiscussionComposerForm
    const optedOutClient: DiscussionsClient = {
      ...createFakeDiscussionsClient([]).client,
      getPreferences: async () => ({ research_email_opt_out: true }),
    };
    const optOutWrap = document.createElement('div');
    document.body.append(optOutWrap);
    const optOutRoot = createRoot(optOutWrap);
    cleanups.push(() => {
      act(() => optOutRoot.unmount());
      optOutWrap.remove();
    });
    await act(async () => {
      optOutRoot.render(
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={optedOutClient}
          session={{
            authenticated: true,
            principal_kind: 'user',
            role: 'editor',
            email: 'clara@example.com',
            displayName: 'Clara Alder',
          }}
        >
          <DiscussionComposerForm
            defaultThreadKind="research_request"
            modeGroupLabel="Type"
            textareaLabel="Question"
            textareaPlaceholder="Ask…"
            submitLabel="Send Research Request"
            fallbackErrorMessage="Failed"
            onCancel={() => {}}
            onSubmit={async () => {}}
          />
        </ArchiveProvider>
      );
      await Promise.resolve();
    });
    const optOutTa = optOutWrap.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setTextareaValue(optOutTa, 'q'.repeat(3650));
    });
    expect(optOutWrap.textContent).toContain('350 characters remaining');

    // ThreadCommentRow sole-comment & resolution delete prompts + ThreadReplySection answered placeholder
    const rowWrap = document.createElement('div');
    document.body.append(rowWrap);
    const rowRoot = createRoot(rowWrap);
    cleanups.push(() => {
      act(() => rowRoot.unmount());
      rowWrap.remove();
    });
    const sampleComment = {
      comment_id: 'c_res',
      thread_id: 't_1',
      author_key: 'user:clara@example.com',
      author_name: 'Clara',
      author_role: 'editor' as const,
      body_md: 'Found it.',
      is_resolution: true,
      created_at: '2026-11-24T12:00:00Z',
      edited_at: null,
      deleted_at: null,
    };
    act(() => {
      rowRoot.render(
        <ul>
          <ThreadCommentRow
            comment={sampleComment}
            linkedSources={[]}
            isSoleActiveComment={false}
            isResearchRequest={true}
            canDelete={true}
            confirmingDelete={true}
            deleting={false}
            onRequestDelete={() => {}}
            onCancelDelete={() => {}}
            onConfirmDelete={async () => {}}
          />
          <ThreadCommentRow
            comment={{ ...sampleComment, comment_id: 'c_sole', is_resolution: false }}
            linkedSources={[]}
            isSoleActiveComment={true}
            isResearchRequest={true}
            canDelete={true}
            confirmingDelete={true}
            deleting={false}
            onRequestDelete={() => {}}
            onCancelDelete={() => {}}
            onConfirmDelete={async () => {}}
          />
          <ThreadCommentRow
            comment={{ ...sampleComment, comment_id: 'c_sole_c', is_resolution: false }}
            linkedSources={[]}
            isSoleActiveComment={true}
            isResearchRequest={false}
            canDelete={true}
            confirmingDelete={true}
            deleting={false}
            onRequestDelete={() => {}}
            onCancelDelete={() => {}}
            onConfirmDelete={async () => {}}
          />
        </ul>
      );
    });
    expect(rowWrap.textContent).toContain('The request will stay marked Answered.');
    expect(rowWrap.textContent).toContain('Delete Request');
    expect(rowWrap.textContent).toContain('Delete Thread');
  });

  it('covers TextSelectionPopover mobile docked toolbar, truncated excerpts, Escape rAF cancel, and LightboxRegionAnnotator edge guards', async () => {
    const rafQueue: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    const origWidth = window.innerWidth;
    const origSelection = window.getSelection;
    const longText =
      'Clara Mercer documented the entire cedar mill inventory and shipping ledger across four winter seasons in 1898.';
    const onFinishDrawing = vi.fn();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const openDraftForAnchor = vi.fn();

    try {
      Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
      const hiddenHeader = document.createElement('header');
      hiddenHeader.setAttribute('data-hidden', 'true');
      host.appendChild(hiddenHeader);

      const fake1 = createFakeDiscussionsClient([]);
      act(() => {
        root.render(
          <MemoryRouter>
            <ArchiveProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              capabilities={{ canEdit: true, hasTalk: true }}
              discussionsClient={fake1.client}
            >
              <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={5}>
                <div data-discussion-field="narrative.nar_long">
                  <p data-discussion-block="true">{longText}</p>
                </div>
                <div data-discussion-field="">
                  <p>Empty field</p>
                </div>
                <TextSelectionPopover />
                <LightboxRegionAnnotator
                  mediaId="m_photo_1"
                  isDrawing={false}
                  draftRegion={null}
                  onFinishDrawing={onFinishDrawing}
                />
              </DiscussionModeProvider>
            </ArchiveProvider>
          </MemoryRouter>
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 25));
      });

      // Exercise extractSelectionOffsetsInRegion edges directly
      const region = host.querySelector<HTMLElement>('[data-discussion-field="narrative.nar_long"]')!;
      const emptyFieldRegion = host.querySelector<HTMLElement>('[data-discussion-field=""]')!;
      const textNode = region.querySelector('p')!.firstChild!;
      const outsideNode = document.createTextNode('outside');
      host.appendChild(outsideNode);

      // Range outside region returns null; Element-endpoint range falls back to range.toString()
      const outsideRange = document.createRange();
      outsideRange.setStart(outsideNode, 0);
      outsideRange.setEnd(outsideNode, 4);
      expect(extractSelectionOffsetsInRegion(region, outsideRange)).toBeNull();

      const elRange = document.createRange();
      elRange.selectNodeContents(region.querySelector('p')!);
      const extractedEl = extractSelectionOffsetsInRegion(region, elRange);
      expect(extractedEl?.startOffset).toBe(0);
      expect(extractedEl?.endOffset).toBe(longText.length);

      // Element-endpoint range with empty/missing text returns null
      const emptyToStringRange = {
        startContainer: region,
        endContainer: region,
        startOffset: 0,
        endOffset: 0,
        toString: () => '   ',
      } as unknown as Range;
      expect(extractSelectionOffsetsInRegion(region, emptyToStringRange)).toBeNull();

      const unmatchedToStringRange = {
        startContainer: region,
        endContainer: region,
        startOffset: 0,
        endOffset: 0,
        toString: () => 'not-present-anywhere',
      } as unknown as Range;
      expect(extractSelectionOffsetsInRegion(region, unmatchedToStringRange)).toBeNull();

      // Multi-block region inserts newline between data-discussion-block elements
      const multiBlockRegion = document.createElement('div');
      multiBlockRegion.innerHTML =
        '<p data-discussion-block="true">First line</p><p data-discussion-block="true">Second line</p>';
      host.appendChild(multiBlockRegion);
      const multiRange = document.createRange();
      multiRange.setStart(multiBlockRegion.querySelectorAll('p')[0]!.firstChild!, 0);
      multiRange.setEnd(multiBlockRegion.querySelectorAll('p')[1]!.firstChild!, 6);
      expect(extractSelectionOffsetsInRegion(multiBlockRegion, multiRange)?.fullText).toBe(
        'First line\nSecond line'
      );

      // Collapsed range inside text returns null
      const collapsedRange = document.createRange();
      collapsedRange.setStart(textNode, 5);
      collapsedRange.setEnd(textNode, 5);
      expect(extractSelectionOffsetsInRegion(region, collapsedRange)).toBeNull();

      // Mount active Discussion Mode harness to exercise docked mobile popover + LightboxRegionAnnotator guards
      const activeFake = createFakeDiscussionsClient([]);
      const activeHost = document.createElement('div');
      document.body.appendChild(activeHost);
      const activeRoot = createRoot(activeHost);
      try {
        await act(async () => {
          activeRoot.render(
            <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
              <ArchiveProvider
                siteConfig={SITE_CONFIG}
                initialBundle={TEST_BUNDLE}
                discussionsClient={activeFake.client}
                dataSource={{
                  loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: null, notModified: false }),
                  loadReadings: async () => null,
                  getSession: async () => ({
                    session: {
                      authenticated: true,
                      principal_kind: 'user',
                      email: 'viewer@example.com',
                      displayName: 'Alex Garcia',
                      role: 'viewer',
                    },
                    capabilities: {
                      canEdit: false,
                      canManageSite: false,
                      canUploadMedia: false,
                      hasRevisionHistory: true,
                      hasTalk: true,
                    },
                    authProviders: { google: false, magicLink: false },
                  }),
                }}
              >
                <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={5}>
                  <div data-discussion-field="narrative.nar_long">
                    <p data-discussion-block="true">{longText}</p>
                    <p data-discussion-block="true">Second block line.</p>
                  </div>
                  <div data-discussion-field="">
                    <p>No field name</p>
                  </div>
                  <TextSelectionPopover />
                  <LightboxRegionAnnotator
                    mediaId="m_photo_1"
                    isDrawing={true}
                    draftRegion={null}
                    onFinishDrawing={onFinishDrawing}
                  />
                </DiscussionModeProvider>
              </ArchiveProvider>
            </MemoryRouter>
          );
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 25));
        });

        const activeRegion = activeHost.querySelector<HTMLElement>(
          '[data-discussion-field="narrative.nar_long"]'
        )!;
        const p1 = activeRegion.querySelectorAll('p')[0]!;
        const fakeRange = {
          startContainer: p1.firstChild!,
          endContainer: p1.firstChild!,
          startOffset: 0,
          endOffset: longText.length,
          toString: () => longText,
          getBoundingClientRect: () => ({
            left: 20,
            top: 120,
            width: 300,
            height: 40,
            right: 320,
            bottom: 160,
            x: 20,
            y: 120,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        const removeAllRanges = vi.fn();
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => fakeRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;

        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        const dockedBar = activeHost.querySelector<HTMLElement>('[data-selection-dock]');
        expect(dockedBar).not.toBeNull();
        expect(dockedBar?.textContent).toContain('…');

        // Schedule scroll rAF then cancel via Escape
        act(() => {
          window.dispatchEvent(new Event('scroll'));
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        expect(cancelSpy).toHaveBeenCalled();
        expect(activeHost.querySelector('[data-selection-dock]')).toBeNull();

        // Re-open docked bar, exercise pointerdown/mousedown toolbar-interacting guard, and click Add Comment & Ask a Researcher
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        const reopenedDocked = activeHost.querySelector<HTMLElement>('[data-selection-dock]')!;
        const mdDocked = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        act(() => {
          reopenedDocked.dispatchEvent(mdDocked);
          reopenedDocked.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
          // mouseup while toolbarInteractingRef is true keeps bar mounted
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          reopenedDocked.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        });
        expect(mdDocked.defaultPrevented).toBe(true);
        const dockedCommentBtn = [...reopenedDocked.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          b.textContent?.includes('Add Comment')
        );
        act(() => {
          dockedCommentBtn?.click();
        });
        expect(removeAllRanges).toHaveBeenCalled();

        // Selection near bottom of compact viewport docks to top; Ask a Researcher works from docked bar
        const bottomRange = {
          startContainer: p1,
          endContainer: p1,
          startOffset: 0,
          endOffset: 1,
          toString: () => longText,
          getBoundingClientRect: () => ({
            left: 20,
            top: 660,
            width: 300,
            height: 40,
            right: 320,
            bottom: 700,
            x: 20,
            y: 660,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => bottomRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        const topDocked = activeHost.querySelector<HTMLElement>('[data-selection-dock="top"]');
        expect(topDocked).not.toBeNull();
        const dockedResearchBtn = [...(topDocked?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
          (b) => b.textContent?.includes('Ask a Researcher')
        );
        act(() => {
          dockedResearchBtn?.click();
        });

        // Wide desktop viewport with coarse pointer still uses docked mode; cross-region selection clears
        const origMm = window.matchMedia;
        Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
        window.matchMedia = vi.fn((q: string) => ({
          matches: q.includes('pointer: coarse'),
          media: q,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).not.toBeNull();
        // Wide desktop viewport with hover: none (coarse: false) still uses docked mode
        window.matchMedia = vi.fn((q: string) => ({
          matches: q.includes('hover: none'),
          media: q,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).not.toBeNull();
        window.matchMedia = origMm;

        // Cross-region selection (start in narrative.nar_long, end in empty field) clears popover
        const emptyP = activeHost.querySelector<HTMLElement>('[data-discussion-field=""] p')!;
        const crossRegionRange = {
          startContainer: p1.firstChild!,
          endContainer: emptyP.firstChild!,
          startOffset: 0,
          endOffset: 3,
          toString: () => 'cross',
          getBoundingClientRect: () => ({
            left: 10,
            top: 100,
            width: 50,
            height: 20,
            right: 60,
            bottom: 120,
            x: 10,
            y: 100,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => crossRegionRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).toBeNull();

        // Empty data-discussion-field ignores selection
        const emptyRange = {
          startContainer: emptyP.firstChild!,
          endContainer: emptyP.firstChild!,
          startOffset: 0,
          endOffset: 5,
          toString: () => 'No fi',
          getBoundingClientRect: () => ({
            left: 10,
            top: 100,
            width: 50,
            height: 20,
            right: 60,
            bottom: 120,
            x: 10,
            y: 100,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => emptyRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).toBeNull();
        expect(emptyFieldRegion).not.toBeNull();
        expect(openDraftForAnchor).not.toHaveBeenCalled();

        // Collapsed offsets inside field (extracted === null), whitespace-only selection (anchor === null), non-Escape keydown, and 0x0 viewport fallback
        const zeroLenRange = {
          startContainer: p1.firstChild!,
          endContainer: p1.firstChild!,
          startOffset: 3,
          endOffset: 3,
          toString: () => '',
          getBoundingClientRect: () => ({
            left: 10,
            top: 100,
            width: 10,
            height: 20,
            right: 20,
            bottom: 120,
            x: 10,
            y: 100,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => zeroLenRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).toBeNull();

        const spaceOnlyRange = {
          startContainer: p1.firstChild!,
          endContainer: p1.firstChild!,
          startOffset: 5,
          endOffset: 6,
          toString: () => ' ',
          getBoundingClientRect: () => ({
            left: 10,
            top: 100,
            width: 10,
            height: 20,
            right: 20,
            bottom: 120,
            x: 10,
            y: 100,
            toJSON: () => ({}),
          }),
        } as unknown as Range;
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => spaceOnlyRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        expect(activeHost.querySelector('[data-selection-dock]')).toBeNull();

        // Zero-dimension window falls back to 1024x768 cleanly
        const origH = window.innerHeight;
        Object.defineProperty(window, 'innerWidth', { value: 0, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 0, configurable: true });
        window.getSelection = (() => ({
          isCollapsed: false,
          rangeCount: 1,
          getRangeAt: () => fakeRange,
          removeAllRanges,
        })) as unknown as typeof window.getSelection;
        act(() => {
          document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        });
        Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });

        // LightboxRegionAnnotator edge guards: zero-size overlay, mismatched pointerId, pointercancel with pending rAF, and pointerup zero-rect fallback
        const overlay = activeHost.querySelector<HTMLElement>('[data-testid="lightbox-region-overlay"]')!;
        overlay.getBoundingClientRect = () => ({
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
          overlay.dispatchEvent(
            new PointerEvent('pointerdown', { clientX: 10, clientY: 10, pointerId: 1, bubbles: true })
          );
          overlay.dispatchEvent(
            new PointerEvent('pointermove', { clientX: 20, clientY: 20, pointerId: 1, bubbles: true })
          );
          overlay.dispatchEvent(
            new PointerEvent('pointerup', { clientX: 20, clientY: 20, pointerId: 1, bubbles: true })
          );
        });
        expect(onFinishDrawing).not.toHaveBeenCalled();

        overlay.getBoundingClientRect = () => ({
          left: 0,
          top: 0,
          width: 200,
          height: 100,
          right: 200,
          bottom: 100,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
        overlay.hasPointerCapture = () => true;
        overlay.releasePointerCapture = vi.fn();
        act(() => {
          overlay.dispatchEvent(
            new PointerEvent('pointerdown', { clientX: 20, clientY: 10, pointerId: 5, bubbles: true })
          );
          overlay.dispatchEvent(
            new PointerEvent('pointermove', { clientX: 90, clientY: 50, pointerId: 5, bubbles: true })
          );
          overlay.dispatchEvent(
            new PointerEvent('pointercancel', { clientX: 90, clientY: 50, pointerId: 5, bubbles: true })
          );
        });
        expect(activeHost.querySelector('[data-testid="lightbox-region-draft-box"]')).toBeNull();

        // Pointerup when overlay collapses to 0x0 falls back cleanly to liveDragRect
        act(() => {
          overlay.dispatchEvent(
            new PointerEvent('pointerdown', { clientX: 20, clientY: 10, pointerId: 6, bubbles: true })
          );
        });
        overlay.getBoundingClientRect = () => ({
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
          overlay.dispatchEvent(
            new PointerEvent('pointerup', { clientX: 90, clientY: 50, pointerId: 6, bubbles: true })
          );
        });
        expect(onFinishDrawing).toHaveBeenCalled();
        expect(overlay.releasePointerCapture).toHaveBeenCalledWith(6);
      } finally {
        act(() => {
          activeRoot.unmount();
        });
        activeHost.remove();
      }
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
      Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });
      window.getSelection = origSelection;
      rafSpy.mockRestore();
      cancelSpy.mockRestore();
    }
  });

  it('detects a pre-existing DOM selection immediately when TextSelectionPopover mounts after a lazy load', async () => {
    const origSelection = window.getSelection;
    const origWidth = window.innerWidth;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    const fake = createFakeDiscussionsClient([]);
    const renderTree = (mountPopover: boolean) => (
      <MemoryRouter initialEntries={['/person/clara-alder?discussion=1']}>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          discussionsClient={fake.client}
          dataSource={{
            loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: null, notModified: false }),
            loadReadings: async () => null,
            getSession: async () => ({
              session: {
                authenticated: true,
                principal_kind: 'user',
                email: 'alex@example.com',
                displayName: 'Alex Garcia',
                role: 'editor',
              },
              capabilities: {
                canEdit: true,
                canManageSite: false,
                canUploadMedia: true,
                hasRevisionHistory: true,
                hasTalk: true,
              },
              authProviders: { google: false, magicLink: false },
            }),
          }}
        >
          <DiscussionModeProvider entityType="person" entityId="per_clara" fallbackRevisionId={5}>
            <div data-discussion-field="narrative.nar_preexisting">
              <p data-discussion-block="true">Hardin County, Kentucky records from 1842.</p>
            </div>
            {mountPopover ? <TextSelectionPopover /> : null}
          </DiscussionModeProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    try {
      Object.defineProperty(window, 'innerWidth', { value: 412, configurable: true });
      await act(async () => {
        root.render(renderTree(false));
        await Promise.resolve();
      });

      const para = host.querySelector<HTMLElement>('[data-discussion-field="narrative.nar_preexisting"] p')!;
      const textNode = para.firstChild!;
      const fakeRange = {
        startContainer: textNode,
        endContainer: textNode,
        startOffset: 0,
        endOffset: 23,
        toString: () => 'Hardin County, Kentucky',
        getBoundingClientRect: () => ({
          left: 24,
          top: 220,
          width: 210,
          height: 22,
          right: 234,
          bottom: 242,
          x: 24,
          y: 220,
          toJSON: () => ({}),
        }),
      } as unknown as Range;
      window.getSelection = (() => ({
        isCollapsed: false,
        rangeCount: 1,
        getRangeAt: () => fakeRange,
        removeAllRanges: vi.fn(),
      })) as unknown as typeof window.getSelection;

      // Fire selectionchange BEFORE lazy TextSelectionPopover finishes mounting
      act(() => {
        document.dispatchEvent(new Event('selectionchange'));
      });
      expect(host.querySelector('[role="toolbar"][aria-label="Annotate selected text"]')).toBeNull();

      // Now mount TextSelectionPopover without firing another selectionchange event
      await act(async () => {
        root.render(renderTree(true));
        await Promise.resolve();
      });

      const toolbar = host.querySelector<HTMLElement>(
        '[role="toolbar"][aria-label="Annotate selected text"]'
      );
      expect(toolbar).not.toBeNull();
      expect(toolbar?.textContent).toContain('Hardin County, Kentucky');
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
      Object.defineProperty(window, 'innerWidth', { value: origWidth, configurable: true });
      window.getSelection = origSelection;
    }
  });
});
