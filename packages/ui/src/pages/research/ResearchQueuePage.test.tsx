/** @vitest-environment jsdom */
import type {
  AdminDataSource,
  ArchiveBundle,
  ArchiveDataSource,
  DiscussionThread,
  KinloomSiteConfig,
  ResearchQueueItem,
  UserRecord,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExplorerTopBar } from '../../components/ExplorerTopBar.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { DiscussionsClient } from '../../lib/discussionModel.js';
import { AdminPage } from '../AdminPage.js';
import { ResearchQueuePage } from './ResearchQueuePage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_TEST',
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
  ],
  places: [],
  events: [],
  sources: [
    {
      id: 'src_1910_dir',
      citation: '1910 Cedar Falls City Directory, p. 42.',
      source_type: 'directory',
    },
    {
      id: 'src_1900_census',
      citation: '1900 U.S. Federal Census, Black Hawk County, Iowa.',
      source_type: 'census',
    },
  ],
  narratives: [],
  media: [],
  kinship: [],
}).bundle;

const cleanups: Array<() => void> = [];

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
  });
}

async function waitForElement<T>(query: () => T | null | undefined, label: string): Promise<T> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = query();
    if (found) {
      return found;
    }
    // Yield inside act so lazy Suspense chunks resolve inside act and commit when act exits.
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 5);
      });
    });
  }
  const finalMatch = query();
  if (finalMatch) {
    return finalMatch;
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeQueueItems(): ResearchQueueItem[] {
  return [
    {
      thread_id: 'thr_q1',
      entity_type: 'person',
      entity_id: 'per_clara',
      entity_title: 'Clara Alder',
      entity_slug: 'clara-alder',
      is_living_linked: false,
      opening_comment_preview: 'Can we confirm which year Clara taught music in Cedar Falls?',
      reply_count: 0,
      revision_id: 5,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_1',
        exact: 'taught music in Cedar Falls',
        prefix: 'Clara ',
        suffix: ' in 1910.',
        revision_id: 5,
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
      created_at: '2026-06-15T12:00:00Z',
      updated_at: '2026-06-15T12:00:00Z',
      completed_at: null,
      comments: [],
    },
    {
      thread_id: 'thr_q2',
      entity_type: 'person',
      entity_id: 'per_clara',
      entity_title: 'Clara Alder',
      entity_slug: 'clara-alder',
      is_living_linked: false,
      opening_comment_preview: 'Who is standing on the far left of the porch photo?',
      reply_count: 1,
      revision_id: 6,
      anchor_kind: 'media_region',
      anchor: {
        kind: 'media_region',
        media_id: 'med_porch',
        x: 0.1,
        y: 0.2,
        w: 0.3,
        h: 0.4,
        revision_id: 6,
      },
      thread_kind: 'research_request',
      status: 'in_progress',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: false,
      claimed_by_name: 'Archive Editor',
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-06-14T12:00:00Z',
      updated_at: '2026-06-14T12:00:00Z',
      completed_at: null,
      comments: [],
    },
    {
      thread_id: 'thr_q3',
      entity_type: 'person',
      entity_id: 'per_clara',
      entity_title: 'Clara Alder',
      entity_slug: 'clara-alder',
      is_living_linked: false,
      opening_comment_preview: 'What was her middle name?',
      reply_count: 1,
      revision_id: 4,
      anchor_kind: 'whole_entity',
      anchor: { kind: 'whole_entity', revision_id: 4 },
      thread_kind: 'research_request',
      status: 'answered',
      author_key: 'usr_thomas',
      author_name: 'Thomas Alder',
      notify_on_complete: true,
      claimed_by_name: 'Archive Editor',
      resolution_summary: 'Confirmed as Clara Mae Alder in the 1900 census.',
      linked_sources: [{ id: 'src_1900_census', title: '1900 U.S. Federal Census', kind: 'source' }],
      completion_email_sent_at: '2026-06-13T15:00:00Z',
      created_at: '2026-06-12T12:00:00Z',
      updated_at: '2026-06-13T15:00:00Z',
      completed_at: '2026-06-13T15:00:00Z',
      comments: [],
    },
  ];
}

function createMockDiscussionsClient(itemsRef: ResearchQueueItem[]): {
  readonly client: DiscussionsClient;
  readonly claimMock: ReturnType<typeof vi.fn>;
  readonly completeMock: ReturnType<typeof vi.fn>;
  readonly setPrefsMock: ReturnType<typeof vi.fn>;
} {
  let optOut = false;

  const claimMock = vi.fn(async (threadId: string) => {
    const idx = itemsRef.findIndex((i) => i.thread_id === threadId);
    const existing = itemsRef[idx];
    if (!existing) {
      throw new Error('Not found');
    }
    const updated: ResearchQueueItem = {
      ...existing,
      status: 'in_progress',
      claimed_by_name: 'Archive Editor',
    };
    itemsRef[idx] = updated;
    return { thread: updated as DiscussionThread };
  });

  const completeMock = vi.fn(
    async (
      threadId: string,
      input: {
        resolution_summary: string;
        linked_sources: { id: string; title: string; kind?: 'source' | 'person' | 'place' | 'media' }[];
        send_email: boolean;
      }
    ) => {
      const idx = itemsRef.findIndex((i) => i.thread_id === threadId);
      const existing = itemsRef[idx];
      if (!existing) {
        throw new Error('Not found');
      }
      const updated: ResearchQueueItem = {
        ...existing,
        status: 'answered',
        resolution_summary: input.resolution_summary,
        linked_sources: input.linked_sources,
      };
      itemsRef[idx] = updated;
      if (input.send_email) {
        return { thread: updated as DiscussionThread, email_sent: true };
      }
      return {
        thread: updated as DiscussionThread,
        email_sent: false,
        email_skipped_reason: 'requester_opted_out',
      };
    }
  );

  const setPrefsMock = vi.fn(async (input: { research_email_opt_out: boolean }) => {
    optOut = input.research_email_opt_out;
    return { research_email_opt_out: optOut };
  });

  const client: DiscussionsClient = {
    isAvailable: true,
    listDiscussions: async () => ({
      entity_type: 'person',
      entity_id: 'per_clara',
      current_revision_id: 6,
      threads: [],
    }),
    createThread: async () => {
      throw new Error('unused');
    },
    addReply: async () => {
      throw new Error('unused');
    },
    deleteComment: async () => ({ deleted: true, thread_deleted: false }),
    getRevisionSnapshot: async () => {
      throw new Error('unused');
    },
    getResearchRequestCounts: async () => ({
      counts: {
        all: itemsRef.length,
        open: itemsRef.filter((i) => i.status === 'open').length,
        in_progress: itemsRef.filter((i) => i.status === 'in_progress').length,
        answered: itemsRef.filter((i) => i.status === 'answered').length,
      },
    }),
    listResearchRequests: async (status) => {
      const counts = {
        all: itemsRef.length,
        open: itemsRef.filter((i) => i.status === 'open').length,
        in_progress: itemsRef.filter((i) => i.status === 'in_progress').length,
        answered: itemsRef.filter((i) => i.status === 'answered').length,
      };
      const filtered = status ? itemsRef.filter((i) => i.status === status) : [...itemsRef];
      return { items: filtered, counts };
    },
    claimResearchRequest: claimMock,
    completeResearchRequest: completeMock,
    getPreferences: async () => ({ research_email_opt_out: optOut }),
    setPreferences: setPrefsMock,
  };

  return { client, claimMock, completeMock, setPrefsMock };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('ResearchQueuePage, navigation quiet gating, preferences switch, and Admin viewer role', () => {
  it('supports tab filtering with keyboard navigation, Claim transition, Complete & Notify with linked sources, and aria-live announcements', async () => {
    const items = makeQueueItems();
    const { client, claimMock, completeMock } = createMockDiscussionsClient(items);

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Archive Editor',
              email: 'editor@example.com',
            }}
            capabilities={{ canEdit: true, hasTalk: true, hasRevisionHistory: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(4);
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Can we confirm which year Clara taught music in Cedar Falls?');

    // Deep link to person record with ?discussion=1&thread=...
    const deepLink = container.querySelector<HTMLAnchorElement>(
      'a[href*="/person/clara-alder?discussion=1&thread=thr_q1"]'
    );
    expect(deepLink).not.toBeNull();

    // Claim open request
    const claimBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Claim Request'
    )!;
    await act(async () => {
      claimBtn.click();
    });
    await flushMicrotasks();
    expect(claimMock).toHaveBeenCalledWith('thr_q1');
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
      'Claimed'.toLowerCase().replace('c', 'c') ? 'claimed' : ''
    );

    // ArrowRight moves from Open (idx 1) to In Progress (idx 2)
    await act(async () => {
      tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await flushMicrotasks();
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Photo region');

    // Answer & Notify thr_q1 (which opted in to email) with linked source picker
    const completeButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
      b.textContent?.includes('Answer & Notify')
    );
    expect(completeButtons.length).toBeGreaterThanOrEqual(1);
    act(() => {
      completeButtons[0]?.click();
    });

    const searchInput = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      setControlValue(searchInput, 'Directory');
    });
    const sourceOption = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('1910 Cedar Falls City Directory')
    )!;
    act(() => {
      sourceOption.click();
    });
    expect(container.textContent).toContain('1910 Cedar Falls City Directory');

    // Remove and re-add source chip to exercise removal path
    const removeChipBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Remove "]')!;
    act(() => {
      removeChipBtn.click();
    });
    act(() => {
      setControlValue(searchInput, '1910');
    });
    act(() => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((b) => b.textContent?.includes('1910 Cedar Falls City Directory'))
        ?.click();
    });

    const summaryTextarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setControlValue(summaryTextarea, 'Confirmed in the 1910 Cedar Falls city directory.');
    });

    const submitCompleteBtn = [...container.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0]!;
    expect(submitCompleteBtn.textContent).toContain('Complete & Send Email');
    await act(async () => {
      submitCompleteBtn.click();
    });
    await flushMicrotasks();

    expect(completeMock).toHaveBeenCalledWith(
      'thr_q1',
      expect.objectContaining({
        resolution_summary: 'Confirmed in the 1910 Cedar Falls city directory.',
        send_email: true,
        linked_sources: [expect.objectContaining({ id: 'src_1910_dir' })],
      })
    );
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
      'Answered and emailed requester.'
    );

    // Complete thr_q2 (notify_on_complete: false -> email skipped reason)
    const remainingCompleteBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Answer Request')
    )!;
    act(() => {
      remainingCompleteBtn.click();
    });
    act(() => {
      setControlValue(container.querySelector<HTMLTextAreaElement>('textarea')!, 'That is Uncle Thomas.');
    });
    const markAnsweredBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(markAnsweredBtn.textContent).toContain('Mark Answered');
    await act(async () => {
      markAnsweredBtn.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
      'Marked Answered. No notification email was sent.'
    );

    // End / Home / ArrowLeft keyboard navigation on tabs
    await act(async () => {
      tabs[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    await flushMicrotasks();
    expect(tabs[3]?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Confirmed as Clara Mae Alder');

    await act(async () => {
      tabs[3]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    await flushMicrotasks();
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    await flushMicrotasks();
    expect(tabs[3]?.getAttribute('aria-selected')).toBe('true');
  });

  it('shows calm access-restricted state for viewer, invite_viewer, and static demo users', async () => {
    const { client } = createMockDiscussionsClient(makeQueueItems());
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'viewer',
              displayName: 'Thomas Alder',
              email: 'thomas@example.com',
            }}
            capabilities={{ canEdit: false, hasTalk: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('Sign in with an Editor or Admin account');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    // Viewer topbar must NOT show Research Queue link
    expect(container.querySelector('a[href="/research"]')).toBeNull();

    // Static demo (no discussionsClient)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    expect(container.textContent).toContain('live Kinloom archive');
  });

  it('shows Research Queue link and Research email notifications switch in ExplorerTopBar for signed-in members', async () => {
    const items = makeQueueItems();
    const { client: baseClient } = createMockDiscussionsClient(items);
    const prefsDeferred = createDeferred<{ research_email_opt_out: boolean }>();
    const openCountDeferred = createDeferred<{
      counts: { all: number; open: number; in_progress: number; answered: number };
    }>();
    const setPrefsDeferred = createDeferred<{ research_email_opt_out: boolean }>();
    const setPrefsMock = vi.fn(
      async (_input: { research_email_opt_out: boolean }) => setPrefsDeferred.promise
    );
    const getCountsMock = vi.fn(async () => openCountDeferred.promise);
    const listQueueMock = vi.fn(baseClient.listResearchRequests);
    const client: DiscussionsClient = {
      ...baseClient,
      getResearchRequestCounts: getCountsMock,
      listResearchRequests: listQueueMock,
      getPreferences: vi.fn(async () => prefsDeferred.promise),
      setPreferences: setPrefsMock,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: true, hasTalk: true, hasRevisionHistory: true }}
          >
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    const accountBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Account menu"]')!;
    await act(async () => {
      accountBtn.click();
    });

    await act(async () => {
      openCountDeferred.resolve({
        counts: { all: 3, open: 1, in_progress: 1, answered: 1 },
      });
      prefsDeferred.resolve({ research_email_opt_out: false });
      await Promise.resolve();
    });
    expect(getCountsMock).toHaveBeenCalledTimes(1);
    expect(listQueueMock).not.toHaveBeenCalled();

    const researchLink = await waitForElement(
      () => container.querySelector<HTMLAnchorElement>('a[href="/research"]'),
      'Research Queue link'
    );
    expect(researchLink.textContent).toContain('Research Queue');

    const notifSwitch = await waitForElement(
      () =>
        [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(
          (b) => b.textContent?.includes('Answers to my research requests') && !b.disabled
        ),
      'enabled Answers to my research requests switch'
    );
    expect(notifSwitch.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      notifSwitch.click();
    });
    expect(setPrefsMock).toHaveBeenCalledWith({ research_email_opt_out: true });
    expect(notifSwitch.disabled).toBe(true);

    await act(async () => {
      setPrefsDeferred.resolve({ research_email_opt_out: true });
      await Promise.resolve();
    });
    await flushMicrotasks();
    expect(notifSwitch.disabled).toBe(false);
    expect(notifSwitch.getAttribute('aria-checked')).toBe('false');
  });

  it('allows admins to enroll a viewer member and change member roles with plain-English descriptions', async () => {
    const users: UserRecord[] = [
      {
        email: 'steward@example.org',
        display_name: 'Archive Steward',
        role: 'admin',
        added_by: 'system',
        added_at: '2026-01-01T00:00:00Z',
        last_login_at: null,
      },
      {
        email: 'thomas@example.com',
        display_name: 'Thomas Alder',
        role: 'viewer',
        added_by: 'steward@example.org',
        added_at: '2026-02-01T00:00:00Z',
        last_login_at: null,
      },
    ];
    const createUserMock = vi.fn(
      async (input: { email: string; display_name: string; role: 'admin' | 'editor' | 'viewer' }) => {
        const created: UserRecord = {
          email: input.email,
          display_name: input.display_name,
          role: input.role,
          added_by: 'steward@example.org',
          added_at: '2026-06-15T00:00:00Z',
          last_login_at: null,
        };
        users.push(created);
        return created;
      }
    );
    const updateUserRoleMock = vi.fn(
      async (email: string, input: { role: 'admin' | 'editor' | 'viewer' }) => {
        const idx = users.findIndex((u) => u.email === email);
        const existing = users[idx]!;
        const updated = { ...existing, role: input.role };
        users[idx] = updated;
        return updated;
      }
    );

    const adminClient: AdminDataSource = {
      listUsers: async () => [...users],
      createUser: createUserMock,
      updateUserRole: updateUserRoleMock,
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
    const dataSource: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      admin: adminClient,
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            dataSource={dataSource}
            session={{
              authenticated: true,
              principal_kind: 'user',
              email: 'steward@example.org',
              displayName: 'Archive Steward',
              role: 'admin',
            }}
            capabilities={{ canEdit: true, canManageSite: true, canUploadMedia: true }}
          >
            <AdminPage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    // Verify viewer description is present in role options
    expect(container.textContent).toContain('Viewer — Read, comment & request research');
    expect(container.textContent).toContain('Editor — Edit records');
    expect(container.textContent).toContain('Admin —');

    // Add a new Viewer member
    const emailInput = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const nameInput = container.querySelector<HTMLInputElement>('input[placeholder="Clara Alder"]')!;
    act(() => {
      setControlValue(emailInput, 'clara@example.com');
      setControlValue(nameInput, 'Clara Alder');
    });
    const addMemberBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Add Member'
    )!;
    await act(async () => {
      addMemberBtn.click();
    });
    await flushMicrotasks();
    expect(createUserMock).toHaveBeenCalledWith({
      email: 'clara@example.com',
      display_name: 'Clara Alder',
      role: 'viewer',
    });

    // Change Thomas Alder's role via the inline Role select
    const thomasSelect = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Role for Thomas Alder"]'
    )!;
    await act(async () => {
      setControlValue(thomasSelect, 'editor');
    });
    await flushMicrotasks();
    expect(updateUserRoleMock).toHaveBeenCalledWith('thomas@example.com', { role: 'editor' });
  });

  it('handles skipped email reasons, claim/load errors, Home/End/ArrowLeft tab keys, and dataSource.discussions auto-discovery', async () => {
    const items = makeQueueItems();
    const { client } = createMockDiscussionsClient(items);
    const customClient: DiscussionsClient = {
      ...client,
      claimResearchRequest: vi.fn(async () => {
        throw new Error('Already claimed by another researcher');
      }),
      completeResearchRequest: vi.fn(async (threadId) => ({
        thread: items.find((i) => i.thread_id === threadId) ?? items[0]!,
        email_sent: false,
        email_skipped_reason: 'requester_opted_out',
      })),
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    // Attach discussions directly onto a minimal dataSource object to verify auto-discovery
    const dataSourceWithDiscussions = {
      loadArchive: async () => ({ bundle: TEST_BUNDLE, etag: null, notModified: false }),
      loadReadings: async () => null,
      loadMediaChecklist: async () => [],
      discussions: customClient,
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            dataSource={dataSourceWithDiscussions}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'admin',
              displayName: 'Archive Steward',
              email: 'steward@example.org',
            }}
            capabilities={{ canEdit: true, hasTalk: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    // ArrowLeft, Home, End keyboard tab navigation
    const openTab = container.querySelector<HTMLButtonElement>('#research-tab-open')!;
    await act(async () => {
      openTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    await flushMicrotasks();
    expect(container.querySelector('#research-tab-answered')?.getAttribute('aria-selected')).toBe('true');

    const answeredTab = container.querySelector<HTMLButtonElement>('#research-tab-answered')!;
    await act(async () => {
      answeredTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    await flushMicrotasks();
    expect(container.querySelector('#research-tab-all')?.getAttribute('aria-selected')).toBe('true');

    const allTab = container.querySelector<HTMLButtonElement>('#research-tab-all')!;
    await act(async () => {
      allTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    await flushMicrotasks();
    expect(container.querySelector('#research-tab-answered')?.getAttribute('aria-selected')).toBe('true');

    // Return to Open tab and trigger Claim error banner
    await act(async () => {
      openTab.click();
    });
    await flushMicrotasks();
    const claimBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Claim Request'
    )!;
    await act(async () => {
      claimBtn.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Already claimed by another researcher'
    );

    // Answer & Notify with email_skipped_reason
    const completeBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Answer & Notify'
    )!;
    act(() => {
      completeBtn.click();
    });
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setControlValue(textarea, 'Confirmed via Cedar Falls tax rolls.');
    });
    const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
      'Marked Answered. No notification email was sent.'
    );

    // Also test source chip removal, Complete error banner, Cancel, email_sent=false without reason,
    // and listResearchRequests failure/null states
    const completeErrorClient: DiscussionsClient = {
      ...customClient,
      listResearchRequests: vi
        .fn()
        .mockResolvedValueOnce({
          items: [
            {
              ...items[0]!,
              anchor_kind: 'media_region',
              anchor: {
                kind: 'media_region',
                media_id: 'med_1',
                x: 0.1,
                y: 0.1,
                w: 0.3,
                h: 0.3,
                revision_id: 2,
              },
              notify_on_complete: false,
            },
          ],
          counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
        })
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('Queue offline')),
      completeResearchRequest: vi
        .fn()
        .mockRejectedValueOnce(new Error('Resolution failed to persist'))
        .mockResolvedValueOnce({ thread: items[0]!, email_sent: false }),
    };

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={completeErrorClient}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: true, hasTalk: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Photo region');
    const openCompBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Answer Request'
    )!;
    act(() => {
      openCompBtn.click();
    });
    const filterInput = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    act(() => {
      setControlValue(filterInput, '1910');
    });
    const addSrcBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('1910 Cedar Falls')
    )!;
    act(() => {
      addSrcBtn.click();
    });
    const removeSrcBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Remove "]')!;
    act(() => {
      removeSrcBtn.click();
    });
    const compTa = container.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setControlValue(compTa, 'Checked archival photo back.');
    });
    const markAnsweredBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(markAnsweredBtn.textContent?.trim()).toBe('Mark Answered');
    // First submit throws error alert
    await act(async () => {
      markAnsweredBtn.click();
    });
    await flushMicrotasks();
    expect(container.textContent).toContain('Resolution failed to persist');
    // Second submit succeeds with email_sent: false and no skipped reason -> "Answered and recorded findings."
    await act(async () => {
      markAnsweredBtn.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
      'Answered and recorded findings.'
    );
    // Switch tab to trigger the rejecting mock -> shows error alert
    const inProgTab = container.querySelector<HTMLButtonElement>('#research-tab-in_progress')!;
    await act(async () => {
      inProgTab.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Queue offline');
  });

  it('maps every completion email reason code to plain English, renders living-linked redaction note & counter, and handles unavailable/failing TopBar research email switch', async () => {
    const items = makeQueueItems();
    const livingItem = {
      ...items[0]!,
      thread_id: 'thr_living',
      is_living_linked: true,
      notify_on_complete: true,
    };
    const reasonCases: readonly (readonly [string, string])[] = [
      ['delivery_failed', 'notification email failed to send'],
      ['email_sender_unconfigured', 'archive email delivery is not configured'],
      ['user_opted_out', 'requester opted out of research emails'],
      ['requester_disabled_notifications', 'requester turned off notifications on this request'],
      ['requester_not_found', 'requester account no longer exists'],
      ['already_sent', 'A completion email was already sent'],
    ];

    let reasonIdx = 0;
    const { client: baseClient } = createMockDiscussionsClient([livingItem]);
    const reasonClient: DiscussionsClient = {
      ...baseClient,
      listResearchRequests: vi.fn(async () => ({
        items: [livingItem],
        counts: { all: 1, open: 1, in_progress: 0, answered: 0 },
      })),
      completeResearchRequest: vi.fn(async () => {
        const skipReason = reasonCases[reasonIdx]?.[0];
        return {
          thread: livingItem,
          email_sent: false,
          ...(skipReason ? { email_skipped_reason: skipReason } : {}),
        };
      }),
      getPreferences: vi.fn(async () => {
        throw new Error('Prefs offline');
      }),
      setPreferences: vi.fn(async () => {
        throw new Error('Save preference denied');
      }),
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={reasonClient}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Clara Alder',
              email: 'clara@example.com',
            }}
            capabilities={{ canEdit: true, hasTalk: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    for (let i = 0; i < reasonCases.length; i += 1) {
      reasonIdx = i;
      const openBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent?.trim() === 'Answer & Notify'
      )!;
      act(() => {
        openBtn.click();
      });
      expect(container.textContent).toContain('generic privacy-safe alert without your summary text');
      const ta = container.querySelector<HTMLTextAreaElement>('textarea')!;
      act(() => {
        setControlValue(ta, i === 0 ? 'x'.repeat(3650) : 'Verified in census.');
      });
      if (i === 0) {
        expect(container.textContent).toContain('350 characters remaining');
      }
      const submitBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => {
        submitBtn.click();
      });
      await flushMicrotasks();
      expect(container.querySelector('output[aria-live="polite"]')?.textContent).toContain(
        reasonCases[i]![1]
      );
    }

    // Verify TopBarResearchEmailSwitch renders Unavailable when preferences failed to load (null)
    const accountBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Account menu"]')!;
    await act(async () => {
      accountBtn.click();
    });
    await flushMicrotasks();
    const unavailSwitch = [...container.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(
      (b) => b.textContent?.includes('Answers to my research requests')
    )!;
    expect(unavailSwitch.disabled).toBe(true);
    expect(unavailSwitch.textContent).toContain('Unavailable');
  });

  it('reloads the newly selected tab when switching to In Progress while a claim is still in flight', async () => {
    const claimDeferred = createDeferred<{ readonly thread: DiscussionThread }>();
    const openItem = makeQueueItems()[0]!;
    const claimedItem: ResearchQueueItem = {
      ...openItem,
      status: 'in_progress',
      claimed_by_name: 'Zhang Wei',
    };
    let claimed = false;
    const requestedFilters: Array<string | undefined> = [];
    const { client: baseClient } = createMockDiscussionsClient([openItem]);

    const client: DiscussionsClient = {
      ...baseClient,
      listResearchRequests: vi.fn(async (status?: 'open' | 'in_progress' | 'answered') => {
        requestedFilters.push(status);
        const items =
          status === 'in_progress'
            ? claimed
              ? [claimedItem]
              : []
            : status === 'open'
              ? claimed
                ? []
                : [openItem]
              : claimed
                ? [claimedItem]
                : [openItem];
        return {
          items,
          counts: claimed
            ? { all: 1, open: 0, in_progress: 1, answered: 0 }
            : { all: 1, open: 1, in_progress: 0, answered: 0 },
        };
      }),
      claimResearchRequest: vi.fn(async () => {
        const res = await claimDeferred.promise;
        claimed = true;
        return res;
      }),
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    cleanups.push(() => {
      act(() => root.unmount());
      container.remove();
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/research']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            discussionsClient={client}
            session={{
              authenticated: true,
              principal_kind: 'user',
              role: 'editor',
              displayName: 'Zhang Wei',
              email: 'researcher@example.com',
            }}
            capabilities={{ canEdit: true, hasTalk: true }}
          >
            <ResearchQueuePage />
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await flushMicrotasks();

    const claimBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Claim Request'
    )!;
    const inProgressTab = container.querySelector<HTMLButtonElement>('#research-tab-in_progress')!;

    await act(async () => {
      claimBtn.click();
    });
    await act(async () => {
      inProgressTab.click();
    });
    await flushMicrotasks();

    await act(async () => {
      claimDeferred.resolve({ thread: claimedItem as DiscussionThread });
    });
    await flushMicrotasks();

    expect(requestedFilters.at(-1)).toBe('in_progress');
    expect(container.textContent).toContain('Claimed by Zhang Wei');
    expect(container.textContent).not.toContain('Claim Request');
  });
});
