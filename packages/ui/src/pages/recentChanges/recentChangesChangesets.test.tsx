/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveDataSource,
  KinloomSiteConfig,
  RevisionBatchMeta,
  RevisionQuery,
  RevisionRecord,
} from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { CHANGE_KIND_LABELS, CHANGE_KINDS } from '@kinloom/core/changesets';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpWikiDataSource } from '../../adapters/httpWikiDataSource.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { RecentChangesPage } from '../RecentChangesPage.js';
import { ChangeKindBadge } from './ChangeKindBadge.js';
import { groupRevisionsByBatch } from './recentChangesViewModel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Changeset Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_CHANGESETS',
  },
});

const { bundle: BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  places: [],
  sources: [],
  people: [
    {
      id: 'per_henry',
      slug: 'henry-alder',
      full_name: 'Henry Alder',
      given_name: 'Henry',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1855-03-14',
      death_edtf: '1932-11-02',
      portrait_url: null,
    },
  ],
  events: [],
  kinship: [],
});

let mountedContainer: HTMLDivElement | null = null;
let mountedRoot: Root | null = null;

afterEach(() => {
  if (mountedRoot) {
    act(() => {
      mountedRoot?.unmount();
    });
    mountedRoot = null;
  }
  if (mountedContainer) {
    mountedContainer.remove();
    mountedContainer = null;
  }
});

function makeRevision(overrides: Partial<RevisionRecord> & { revision_id: number }): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'person',
    entity_id: 'per_henry',
    parent_revision_id: null,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'editor@example.com',
    author_name: 'Micah',
    author_type: 'human',
    summary: 'Updated Henry Alder birth year',
    has_primary_source: true,
    before_json: null,
    after_json: { id: 'per_henry', full_name: 'Henry Alder' },
    created_at: '2026-12-04T15:00:00Z',
    ...overrides,
  };
}

function makeBatchMeta(overrides: Partial<RevisionBatchMeta> & { batch_id: string }): RevisionBatchMeta {
  return {
    batch_group_id: null,
    change_kind: 'research',
    title: 'Imported 1880 Ottawa County census records',
    notes: null,
    include_in_digest: true,
    revision_count: 1,
    author_id: 'agent:census',
    author_name: 'Census Assistant',
    author_type: 'agent',
    reverted_at: null,
    updated_at: null,
    updated_by: null,
    created_at: '2026-12-04T15:00:00Z',
    ...overrides,
  };
}

async function mountPage(dataSource: ArchiveDataSource, initialEntry = '/changes'): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mountedContainer = container;
  const root = createRoot(container);
  mountedRoot = root;

  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ArchiveProvider siteConfig={SITE_CONFIG} dataSource={dataSource}>
          <RecentChangesPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
  });

  await act(async () => {
    await Promise.resolve();
  });

  return container;
}

function makeBaseDataSource(
  listRevisions: NonNullable<ArchiveDataSource['listRevisions']>
): ArchiveDataSource {
  return {
    loadArchive: async () => ({ bundle: BUNDLE, etag: '"etag-1"', notModified: false }),
    loadReadings: async () => null,
    getSession: async () => ({
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'admin@example.com',
        displayName: 'Admin',
        role: 'admin',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
      },
    }),
    listRevisions,
    revertBatch: async () => ({ revisions: [], etag: '"etag-2"' }),
  };
}

describe('P1.6 Recent Changes Feed & Chunk Grouping', () => {
  it('renders ChangeKindBadge with plain-English labels and decorative icons for all 5 kinds', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    mountedContainer = container;
    const root = createRoot(container);
    mountedRoot = root;

    act(() => {
      root.render(
        <div>
          {CHANGE_KINDS.map((kind) => (
            <ChangeKindBadge key={kind} kind={kind} />
          ))}
        </div>
      );
    });

    for (const kind of CHANGE_KINDS) {
      expect(container.textContent).toContain(CHANGE_KIND_LABELS[kind]);
    }
    const icons = container.querySelectorAll('svg[aria-hidden="true"]');
    expect(icons.length).toBe(CHANGE_KINDS.length);
    expect(container.textContent?.toLowerCase()).not.toContain('weekly email');
    expect(container.textContent?.toLowerCase()).not.toContain('digest');
  });

  it('groups sibling chunks sharing batch_group_id into one unified card with combined revision_count, batchMeta.title, notes, and updated revert copy', async () => {
    const rev1 = makeRevision({
      revision_id: 103,
      batch_id: 'sync_chunk_2',
      author_type: 'agent',
      author_name: 'Census Assistant',
      summary: 'research: Added 1880 household note',
    });
    const rev2 = makeRevision({
      revision_id: 102,
      batch_id: 'sync_chunk_1',
      author_type: 'agent',
      author_name: 'Census Assistant',
      summary: 'research: Added 1880 birth record',
    });
    const rev3 = makeRevision({
      revision_id: 101,
      batch_id: 'sync_chunk_1',
      author_type: 'agent',
      author_name: 'Census Assistant',
      summary: 'research: Added 1880 residence record',
    });

    const batches: Record<string, RevisionBatchMeta> = {
      sync_chunk_1: makeBatchMeta({
        batch_id: 'sync_chunk_1',
        batch_group_id: 'sync_run_ottawa_1880',
        change_kind: 'research',
        title: 'Import 1880 Ottawa County census',
        notes: 'Verified against NARA microfilm roll 599.',
        revision_count: 100,
      }),
      sync_chunk_2: makeBatchMeta({
        batch_id: 'sync_chunk_2',
        batch_group_id: 'sync_run_ottawa_1880',
        change_kind: 'research',
        title: 'Import 1880 Ottawa County census',
        notes: 'Verified against NARA microfilm roll 599.',
        revision_count: 100,
      }),
    };

    // Unit check on view model grouping
    const groups = groupRevisionsByBatch([rev1, rev2, rev3], batches);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.totalRevisionCount).toBe(200);
    expect(groups[0]?.chunkBatchIds).toEqual(['sync_chunk_2', 'sync_chunk_1']);
    expect(groups[0]?.batchMeta?.title).toBe('Import 1880 Ottawa County census');
    expect(groups[0]?.batchMeta?.notes).toBe('Verified against NARA microfilm roll 599.');

    const ds = makeBaseDataSource(async () => ({
      items: [rev1, rev2, rev3],
      next_cursor: null,
      batches,
    }));

    const container = await mountPage(ds);

    const headings = Array.from(container.querySelectorAll('h2')).map((el) => el.textContent?.trim());
    expect(headings).toEqual(['Import 1880 Ottawa County census']);
    expect(container.textContent).toContain('Research & Source');
    expect(container.textContent).toContain('Showing 3 of 200 changes');
    expect(container.textContent).toContain('Verified against NARA microfilm roll 599.');

    // Click Revert Batch and verify updated confirmation copy
    const revertBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.trim().startsWith('Revert Batch (200 changes)')
    );
    expect(revertBtn).toBeTruthy();

    await act(async () => {
      revertBtn?.click();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Revert all 200 changes in this batch?');
    expect(alert?.textContent).toContain('overwrites any newer edits');

    // Confirming batch revert acts on BOTH sibling chunk IDs in the batch_group_id
    const revertedBatchIds: string[] = [];
    const reviewedBatchIds: string[] = [];
    const clearedBatchIds: string[] = [];
    const dsMulti: ArchiveDataSource = {
      ...ds,
      markBatchReviewed: async (batchId) => {
        reviewedBatchIds.push(batchId);
        return {
          review: {
            target_kind: 'batch',
            target_id: batchId,
            reviewer_id: 'steward@example.com',
            reviewer_name: 'Steward One',
            note: null,
            reviewed_at: '2026-12-05T11:00:00Z',
          },
        };
      },
      clearBatchReview: async (batchId) => {
        clearedBatchIds.push(batchId);
        return { cleared: true };
      },
      revertBatch: async (batchId) => {
        revertedBatchIds.push(batchId);
        return {
          reverted_batch_id: batchId,
          revisions: [rev1],
          head_revision_id: 999,
          etag: '"r999"',
        };
      },
    };
    await act(async () => {
      mountedRoot?.unmount();
    });
    mountedRoot = null;
    mountedContainer?.remove();
    mountedContainer = null;

    const multiEl = await mountPage(dsMulti);
    const markBtn = Array.from(multiEl.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Mark as Reviewed'
    );
    await act(async () => {
      markBtn?.click();
      await Promise.resolve();
    });
    expect(reviewedBatchIds).toEqual(['sync_chunk_2', 'sync_chunk_1']);
    expect(multiEl.textContent).toContain('Marked all 2 chunks in this batch as reviewed by Steward One.');

    const clearBtn = multiEl.querySelector<HTMLButtonElement>('button[aria-label^="Clear review stamp"]');
    expect(clearBtn?.textContent?.trim()).toBe('Clear review');
    await act(async () => {
      clearBtn?.click();
      await Promise.resolve();
    });
    expect(clearedBatchIds).toEqual(['sync_chunk_2', 'sync_chunk_1']);

    const revertMultiBtn = Array.from(multiEl.querySelectorAll('button')).find((b) =>
      b.textContent?.trim().startsWith('Revert Batch')
    );
    await act(async () => {
      revertMultiBtn?.click();
    });
    const confirmMultiBtn = Array.from(multiEl.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Revert 200 changes'
    );
    await act(async () => {
      confirmMultiBtn?.click();
      await Promise.resolve();
    });
    expect(revertedBatchIds).toEqual(['sync_chunk_2', 'sync_chunk_1']);
  });

  it('renders muted Reverted badge when reverted_at is set and falls back to legacy formatter without batchMeta', async () => {
    const revertedRev = makeRevision({
      revision_id: 202,
      batch_id: 'batch_reverted_1',
      author_type: 'human',
      summary: 'fix: Typo correction',
    });
    const legacyRev = makeRevision({
      revision_id: 201,
      batch_id: 'batch_legacy_pre0011',
      author_type: 'agent',
      summary: 'Legacy research batch entry',
    });

    const ds = makeBaseDataSource(async () => ({
      items: [revertedRev, legacyRev],
      next_cursor: null,
      batches: {
        batch_reverted_1: makeBatchMeta({
          batch_id: 'batch_reverted_1',
          change_kind: 'fix',
          title: 'Corrected 1880 spelling error',
          revision_count: 1,
          reverted_at: '2026-12-05T10:00:00Z',
        }),
      },
    }));

    const container = await mountPage(ds);

    const revertedSection = container.querySelector('[data-batch-id="batch_reverted_1"]');
    expect(revertedSection?.textContent).toContain('Corrected 1880 spelling error');
    expect(revertedSection?.textContent).toContain('Correction');
    expect(revertedSection?.textContent).toContain('Reverted');
    // Already-reverted batch should not offer Revert Batch
    const revertedSectionButtons = Array.from(revertedSection?.querySelectorAll('button') ?? []).map((b) =>
      b.textContent?.trim()
    );
    expect(revertedSectionButtons.some((label) => label?.startsWith('Revert Batch'))).toBe(false);

    // Legacy batch without batchMeta falls back to formatBatchReportSummary headline
    const legacySection = container.querySelector('[data-batch-id="batch_legacy_pre0011"]');
    expect(legacySection?.querySelector('h2')?.textContent).toContain('Research Field Report');
    expect(legacySection?.textContent).not.toContain('Reverted');
  });

  it('filters out chore updates with Hide maintenance chip and forwards kind/from/to URL params', async () => {
    const storyRev = makeRevision({
      revision_id: 302,
      batch_id: 'batch_story_1',
      entity_type: 'narrative',
      action: 'create',
      summary: 'story: Added homestead memoir',
    });
    const choreRev = makeRevision({
      revision_id: 301,
      batch_id: 'batch_chore_1',
      author_type: 'system_seed',
      summary: 'chore: Normalized citation keys',
    });

    const receivedQueries: RevisionQuery[] = [];
    const ds = makeBaseDataSource(async (query) => {
      receivedQueries.push(query);
      return {
        items: [storyRev, choreRev],
        next_cursor: null,
        batches: {
          batch_story_1: makeBatchMeta({
            batch_id: 'batch_story_1',
            change_kind: 'story',
            title: 'Added homestead memoir',
            revision_count: 1,
          }),
          batch_chore_1: makeBatchMeta({
            batch_id: 'batch_chore_1',
            change_kind: 'chore',
            title: 'Normalized citation keys',
            include_in_digest: false,
            revision_count: 1,
          }),
        },
      };
    });

    const container = await mountPage(ds, '/changes?from=2026-11-01&to=2026-12-05');

    expect(receivedQueries[0]).toMatchObject({
      from: '2026-11-01',
      to: '2026-12-05',
      limit: 100,
    });
    expect(container.textContent).toContain('Added homestead memoir');
    expect(container.textContent).toContain('Normalized citation keys');

    // Toggle "Hide minor cleanup & reverts"
    const hideMaintBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === 'Hide minor cleanup & reverts'
    );
    expect(hideMaintBtn).toBeTruthy();
    expect(hideMaintBtn?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      hideMaintBtn?.click();
    });

    expect(hideMaintBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Added homestead memoir');
    expect(container.textContent).not.toContain('Normalized citation keys');

    // Verify kind alias URL param forwarding
    const kindQueries: RevisionQuery[] = [];
    const dsAlias = makeBaseDataSource(async (query) => {
      kindQueries.push(query);
      return { items: [], next_cursor: null };
    });

    await act(async () => {
      mountedRoot?.unmount();
    });
    mountedRoot = null;
    mountedContainer?.remove();
    mountedContainer = null;

    await mountPage(dsAlias, '/changes?kind=story&from=2026-11-01&to=2026-11-30');
    expect(kindQueries[0]).toMatchObject({
      change_kind: 'story',
      from: '2026-11-01',
      to: '2026-11-30',
      limit: 100,
    });
  });

  it('serializes change_kind, from, to and parses batches metadata in HttpWikiDataSource.listRevisions', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toContain('change_kind=research');
      expect(url).toContain('from=2026-11-01');
      expect(url).toContain('to=2026-11-30');
      return new Response(
        JSON.stringify({
          items: [
            makeRevision({
              revision_id: 401,
              batch_id: 'batch_http_1',
              change_kind: 'research',
              include_in_digest: true,
            }),
          ],
          next_cursor: null,
          total: 1,
          batches: {
            batch_http_1: {
              batch_id: 'batch_http_1',
              batch_group_id: 'grp_http_1',
              change_kind: 'research',
              title: 'Added 1900 census citation',
              notes: 'Verified roll 12.',
              include_in_digest: 1,
              revision_count: 14,
              author_id: 'agent:1',
              author_name: 'Research Bot',
              author_type: 'agent',
              reverted_at: null,
              updated_at: null,
              updated_by: null,
              created_at: '2026-12-04T12:00:00Z',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const client = new HttpWikiDataSource({
      fetchImpl: fetchMock,
    });

    const result = await client.listRevisions({
      change_kind: 'research',
      from: '2026-11-01',
      to: '2026-11-30',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.change_kind).toBe('research');
    expect(result.batches?.['batch_http_1']?.title).toBe('Added 1900 census citation');
    expect(result.batches?.['batch_http_1']?.batch_group_id).toBe('grp_http_1');
    expect(result.batches?.['batch_http_1']?.revision_count).toBe(14);
    expect(result.batches?.['batch_http_1']?.include_in_digest).toBe(true);
  });
});
