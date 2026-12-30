/** @vitest-environment jsdom */
import type {
  ArchiveBundle,
  ArchiveDataSource,
  InspectedPersonPronunciationToken,
  KinloomSiteConfig,
  ReadingsBundle,
  RevisionRecord,
  StewardReviewStamp,
  TalkComment,
} from '@kinloom/core';
import { asRevisionId, compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceInspectorDrawer } from '../../components/SourceInspectorDrawer.js';
import { SourceReaderDrawer } from '../../components/SourceReaderDrawer.js';
import { ConflictMergeDialog } from '../../components/wiki/ConflictMergeDialog.js';
import { CreateEntityModal } from '../../components/wiki/CreateEntityModal.js';
import { EntityEditDrawer } from '../../components/wiki/EntityEditDrawer.js';
import {
  EntityDangerZone,
  EntityDrawerStatusBanners,
} from '../../components/wiki/entityForms/EntityDrawerChrome.js';
import { MediaUploaderModal } from '../../components/wiki/MediaUploaderModal.js';
import type { SharedTokenDraft } from '../../components/wiki/pronunciation/pronunciationDraft.js';
import { SharedTokenPronunciationEditor } from '../../components/wiki/pronunciation/SharedTokenPronunciationEditor.js';
import { RevisionHistoryPanel } from '../../components/wiki/RevisionHistoryPanel.js';
import { TalkPanel } from '../../components/wiki/TalkPanel.js';
import { CitationBadge, ConflictBadge, formatAgentAuthorLabel } from '../../components/wiki/WikiBadges.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { useArchiveUi } from '../../context/ArchiveUiContext.js';
import { RecentChangesPage } from '../RecentChangesPage.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Stewardship Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_STEWARDSHIP',
  },
  readings: {
    featuredDocumentId: 'src_plain',
  },
});

const { bundle: BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  places: [
    {
      id: 'pl_hud',
      slug: 'hudsonville',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
    },
  ],
  sources: [
    {
      id: 'src_plain',
      citation: 'Ottawa County General Directory',
      source_type: 'vital',
      url: 'http:///',
      has_primary_source: true,
    },
    {
      id: 'src_deed',
      citation: 'Ottawa Liber 14, Folio 22',
      source_type: 'land',
      url: 'https://archives.example.org/deed/22',
      has_primary_source: true,
    },
  ],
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
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'descendant_spouse',
      birth_edtf: '1858',
      death_edtf: '1938',
      portrait_url: null,
    },
    {
      id: 'per_child',
      slug: 'samuel-alder',
      full_name: 'Samuel Alder',
      given_name: 'Samuel',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'descendant',
      birth_edtf: '1882',
      death_edtf: '1950',
      portrait_url: null,
    },
    {
      id: 'per_redacted',
      slug: 'living-alder',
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
  events: [
    {
      id: 'evt_undated',
      title: 'Homestead Timber Clearing',
      summary: 'Cleared forty acres.',
      event_kind: 'point_event',
      scope: 'family',
      edtf_date: '',
      place_id: 'pl_hud',
      participants: [
        { person_id: 'per_henry', role: 'head' },
        { person_id: 'per_henry', role: 'witness' },
        { person_id: 'per_redacted', role: 'child' },
      ],
      sources: [{ source_id: 'src_plain', confidence: 'medium' }],
    },
  ],
  kinship: [
    { from: 'per_henry', to: 'per_clara', relation: 'spouse' },
    { from: 'per_henry', to: 'per_child', relation: 'parent' },
  ],
});

const DrawerTrigger: React.FC = () => {
  const { openSourceInspector, openSourceReader } = useArchiveUi();
  return (
    <div>
      <button
        type="button"
        data-testid="open-inspector"
        onClick={() => {
          openSourceInspector({ sourceId: 'src_plain', eventId: 'evt_undated', confidence: 'medium' });
        }}
      >
        Inspect
      </button>
      <button
        type="button"
        data-testid="open-reader-default"
        onClick={() => {
          openSourceReader({ sourceId: '', highlightQuery: 'Warranty' });
        }}
      >
        Read Default
      </button>
      <button
        type="button"
        data-testid="open-reader-unknown"
        onClick={() => {
          openSourceReader({ sourceId: 'src_unknown', eventId: 'evt_undated' });
        }}
      >
        Read Unknown
      </button>
    </div>
  );
};

const TokenHarness: React.FC = () => {
  const [draft, setDraft] = useState<SharedTokenDraft | null>({
    term: 'Alder',
    displayText: 'Alder',
    phonetic: 'AWL-der',
    ipa: '/ˈɔːl.dər/',
    language: 'en-US',
    region: '',
    note: '',
    source_label: '',
    source_url: '',
  });
  const tokens: InspectedPersonPronunciationToken[] = [
    {
      kind: 'token',
      role: 'surname',
      text: 'Alder',
      lexiconKey: 'alder',
      entry: {
        phonetic: 'AWL-der',
        source_url: 'https://en.wiktionary.org/wiki/Alder',
      },
    },
  ];
  return (
    <SharedTokenPronunciationEditor
      idPrefix="tok-test"
      tokens={tokens}
      composed={{ phonetic: 'AWL-der' }}
      previewLabel="Henry Alder"
      isBusy={false}
      activeTokenDraft={draft}
      sharedSaveStatus="error"
      sharedSaveMessage="Lexicon save failed"
      onToggleToken={() => {}}
      onUpdateDraft={setDraft}
      onSaveSharedToken={async () => {}}
      onCancelSharedToken={() => {}}
    />
  );
};

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function setFieldValue(
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string
): void {
  const proto =
    input instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.restoreAllMocks();
});

function makeRevision(overrides: Partial<RevisionRecord> & { revision_id: number }): RevisionRecord {
  return {
    batch_id: null,
    entity_type: 'person',
    entity_id: 'per_henry',
    parent_revision_id: 1,
    action: 'update',
    reverted_revision_id: null,
    author_id: 'steward@example.test',
    author_name: 'Clara Alder',
    author_type: 'human',
    summary: 'Updated homestead notes',
    has_primary_source: true,
    before_json: { full_name: 'Henry Alder', birth_edtf: '1855' },
    after_json: { full_name: 'Henry Alder', birth_edtf: '1855-03-14' },
    created_at: '2026-11-24T14:20:00.000Z',
    ...overrides,
  };
}

describe('RecentChanges stewardship, SourceInspector/Reader drawers, and Wiki form edge behaviors', () => {
  it('covers RecentChangesPage pagination, steward review/clear stamps, error recovery, single-item batches, and +N touched summary', async () => {
    const stamp: StewardReviewStamp = {
      target_kind: 'revision',
      target_id: '50',
      reviewer_id: 'steward@example.test',
      reviewer_name: 'Clara Alder',
      reviewed_at: '2026-11-25T09:15:00.000Z',
      note: 'Verified against township register',
    };
    const batchStamp: StewardReviewStamp = {
      target_kind: 'batch',
      target_id: 'batch_single',
      reviewer_id: 'steward@example.test',
      reviewer_name: 'Clara Alder',
      reviewed_at: '2026-11-25T09:20:00.000Z',
      note: null,
    };

    const batchManyRevs: RevisionRecord[] = Array.from({ length: 8 }, (_, idx) =>
      makeRevision({
        revision_id: 100 + idx,
        batch_id: 'batch_1880_ottawa_census_import_long_hash_0123456789abcdef',
        entity_type: 'event',
        entity_id: `evt_missing_${idx}`,
        author_type: 'agent',
        author_name: 'agent:census_ai_gedcom',
        summary: `Imported household line ${idx + 1}`,
      })
    );
    const singleBatchRev = makeRevision({
      revision_id: 90,
      batch_id: 'batch_single',
      author_type: 'agent',
      author_name: 'kinloom_cli_sync_deadbeef',
    });
    const standaloneRev = makeRevision({ revision_id: 50 });

    let pageCalls = 0;
    let failLoadMore = true;
    let failReviews = false;
    let failReverts = true;

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      listRevisions: async (params) => {
        pageCalls += 1;
        if (params?.cursor) {
          if (failLoadMore) {
            failLoadMore = false;
            return Promise.reject('Pagination temporarily unavailable');
          }
          const page2: {
            items: readonly RevisionRecord[];
            next_cursor: ReturnType<typeof asRevisionId> | null;
            total?: number;
          } = {
            items: [standaloneRev, makeRevision({ revision_id: 49, summary: 'Older archival entry' })],
            next_cursor: null,
            total: 11,
          };
          return page2;
        }
        const page1: {
          items: readonly RevisionRecord[];
          next_cursor: ReturnType<typeof asRevisionId> | null;
          total?: number;
        } = {
          items: [standaloneRev, singleBatchRev, ...batchManyRevs],
          next_cursor: asRevisionId(50),
          total: 25,
        };
        return page1;
      },
      revertRevision: async () => {
        if (failReverts) return Promise.reject('Single revert failed');
        return {
          entity: BUNDLE.people[0] as unknown as Record<string, unknown>,
          revision: makeRevision({ revision_id: 201 }),
          etag: '"r201"',
        };
      },
      revertBatch: async () => {
        if (failReverts) return Promise.reject('Batch revert failed');
        return {
          revisions: [makeRevision({ revision_id: 202 })],
          etag: '"r202"',
        };
      },
      markRevisionReviewed: async () => {
        if (failReviews) return Promise.reject('Review stamp error');
        return { review: stamp };
      },
      clearRevisionReview: async () => {
        if (failReviews) return Promise.reject('Clear stamp error');
      },
      markBatchReviewed: async () => {
        if (failReviews) return Promise.reject('Batch review error');
        return { review: batchStamp };
      },
      clearBatchReview: async () => {
        if (failReviews) return Promise.reject('Clear batch review error');
      },
    };

    const c = mountEl(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={SITE_CONFIG}
          initialBundle={BUNDLE}
          dataSource={ds}
          capabilities={{
            canEdit: true,
            canUploadMedia: true,
            hasRevisionHistory: true,
            hasTalk: true,
            canManageSite: true,
          }}
        >
          <RecentChangesPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();

    expect(pageCalls).toBe(1);
    expect(c.textContent).toContain('Showing 10 of 25 changes');
    expect(c.textContent).toContain('+4 more');
    expect(c.textContent).toContain('Hide 1 individual record change');

    const hideOneBtn = [...c.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Hide 1 individual record change')
    );
    act(() => {
      hideOneBtn?.click();
    });
    expect(c.textContent).toContain('Show 1 individual record change');

    const singleBatchRevertBtn = [
      ...c.querySelectorAll<HTMLButtonElement>('section[data-batch-id="batch_single"] button'),
    ].find((b) => b.textContent?.includes('Revert Batch (1 change)'));
    act(() => {
      singleBatchRevertBtn?.click();
    });
    expect(c.textContent).toContain('Revert all 1 change in this batch?');
    const confirmBatchRevertBtn = [
      ...c.querySelectorAll<HTMLButtonElement>('section[data-batch-id="batch_single"] button'),
    ].find((b) => b.textContent === 'Revert 1 change');
    await act(async () => {
      confirmBatchRevertBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Batch revert failed');

    const standaloneRevertBtn = [
      ...c.querySelectorAll<HTMLButtonElement>('article[data-entity-ref="person/per_henry"] button'),
    ].find((b) => b.textContent === 'Revert');
    act(() => {
      standaloneRevertBtn?.click();
    });
    const confirmStandaloneRevertBtn = [
      ...c.querySelectorAll<HTMLButtonElement>('article[data-entity-ref="person/per_henry"] button'),
    ].find((b) => b.textContent === 'Revert r50');
    await act(async () => {
      confirmStandaloneRevertBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Single revert failed');
    failReverts = false;

    const loadMoreBtn = [...c.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Load older changes')
    );
    await act(async () => {
      loadMoreBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Pagination temporarily unavailable');

    await act(async () => {
      loadMoreBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Older archival entry');

    const markBtns = [...c.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Mark as Reviewed'
    );
    await act(async () => {
      markBtns[0]?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Marked revision r50 as reviewed.');

    failReviews = true;
    const clearRevBtn = c.querySelector<HTMLButtonElement>('button[aria-label*="for revision 50"]');
    await act(async () => {
      clearRevBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Clear stamp error');

    failReviews = false;
    await act(async () => {
      clearRevBtn?.click();
    });
    await flushUi();

    const markBatchBtn = [
      ...c.querySelectorAll<HTMLButtonElement>('section[data-batch-id="batch_single"] button'),
    ].find((b) => b.textContent?.trim() === 'Mark as Reviewed');
    await act(async () => {
      markBatchBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Marked research batch as reviewed');

    failReviews = true;
    const clearBatchBtn = c.querySelector<HTMLButtonElement>('button[aria-label*="for batch batch_single"]');
    await act(async () => {
      clearBatchBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Clear batch review error');

    failReviews = false;
    await act(async () => {
      clearBatchBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Cleared steward review stamp on research batch.');

    failReviews = true;
    const markAfterClear = [
      ...c.querySelectorAll<HTMLButtonElement>('section[data-batch-id="batch_single"] button'),
    ].find((b) => b.textContent?.trim() === 'Mark as Reviewed');
    await act(async () => {
      markAfterClear?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Batch review error');

    const standaloneMarkAfterReload = [
      ...c.querySelectorAll<HTMLButtonElement>('article[data-entity-ref="person/per_henry"] button'),
    ].find((b) => b.textContent?.trim() === 'Mark as Reviewed');
    await act(async () => {
      standaloneMarkAfterReload?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Review stamp error');

    const noTotalDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      listRevisions: async () => ({
        items: [standaloneRev],
        next_cursor: asRevisionId(49),
      }),
    };
    const cNoTotal = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={noTotalDs}>
          <RecentChangesPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    expect(cNoTotal.textContent).toContain('older revisions available');

    const loadErrDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      listRevisions: async () => Promise.reject('Initial feed failure'),
    };
    const cLoadErr = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={loadErrDs}>
          <RecentChangesPage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    expect(cLoadErr.textContent).toContain('Initial feed failure');
  });

  it('covers ConflictMergeDialog, WikiBadges, EntityDrawerChrome, RevisionHistoryPanel, and TalkPanel edge states', async () => {
    expect(formatAgentAuthorLabel('')).toBe('');
    expect(formatAgentAuthorLabel('kinloom_cli_sync_deadbeef')).toBe('Archive sync');
    expect(formatAgentAuthorLabel('agent:census_ai_gedcom')).toBe('Census AI GEDCOM');

    let stayCount = 0;
    let leaveCount = 0;
    let deletedSummary = '';
    const chromeEl = mountEl(
      <div>
        <CitationBadge sourceIds={['src_plain']} className="extra-cite" />
        <ConflictBadge className="extra-conflict" />
        <ConflictMergeDialog
          conflict={{
            latestRevisionId: 9,
            latestSnapshot: { full_name: 'Henry Alder' },
            lastAuthorName: '',
            lastUpdatedAt: '',
          }}
          localDraft={{ full_name: 'Henry M. Alder' }}
          onAcceptServer={() => {}}
          onRebaseAndRetry={() => {}}
          onRebaseToEdit={() => {}}
          onDiscardDraft={() => {}}
        />
        <ConflictMergeDialog
          conflict={{
            latestRevisionId: 10,
            latestSnapshot: {},
            lastAuthorName: 'Clara Alder',
            lastUpdatedAt: '2026-11-24T14:20:00Z',
            serverDeletedAt: '2026-11-24T14:20:00Z',
          }}
          localDraft={{ full_name: 'Henry M. Alder' }}
          onAcceptServer={() => {}}
          onRebaseAndRetry={() => {}}
          onRebaseToEdit={() => {}}
          onDiscardDraft={() => {
            leaveCount += 1;
          }}
        />
        <EntityDrawerStatusBanners
          syncingRevision={false}
          isSaving={false}
          isConflict={false}
          conflict={null}
          draft={{}}
          isNetworkError={true}
          networkError="Temporary network error"
          validationErrors={[]}
          onAcceptServer={() => {}}
          onRebaseAndRetry={() => {}}
          onRebaseToEdit={() => {}}
          onDiscardDraft={() => {}}
          onRetrySave={() => {
            stayCount += 1;
          }}
          onReturnToEdit={() => {}}
        />
        <EntityDangerZone
          confirmOpen={true}
          summary="  Duplicate entry  "
          busy={false}
          error="Previous delete failed"
          onOpenConfirm={() => {}}
          onCancelConfirm={() => {}}
          onSummaryChange={(val) => {
            deletedSummary = val;
          }}
          onConfirmDelete={() => {}}
        />
      </div>
    );
    expect(chromeEl.textContent).toContain('Updated by another editor');
    expect(chromeEl.textContent).toContain('Record Removed · Server at r10');
    expect(chromeEl.textContent).toContain('Another editor removed this record');

    const retryBtn = [...chromeEl.querySelectorAll('button')].find((b) => b.textContent === 'Retry Save');
    const discardBtn = [...chromeEl.querySelectorAll('button')].find(
      (b) => b.textContent === 'Discard Draft'
    );
    act(() => {
      retryBtn?.click();
      discardBtn?.click();
    });
    expect(stayCount).toBe(1);
    expect(leaveCount).toBe(1);

    const confirmRemoveBtn = [...chromeEl.querySelectorAll('button')].find(
      (b) => b.textContent === 'Remove from Archive'
    );
    act(() => {
      confirmRemoveBtn?.click();
    });
    expect(deletedSummary).toBe('Duplicate entry');

    const dangerInput = chromeEl.querySelector<HTMLInputElement>(
      'input[aria-label="Reason for removing record"]'
    )!;
    act(() => {
      dangerInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(deletedSummary).toBe('Duplicate entry');

    let revLoadCount = 0;
    const revDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      listRevisions: async () => {
        revLoadCount += 1;
        if (revLoadCount === 1) {
          return Promise.reject('Revision service offline');
        }
        return {
          items: [
            makeRevision({
              revision_id: 12,
              parent_revision_id: 11,
              batch_id: 'batch_1880_import_roll_99999999999999',
            }),
            makeRevision({
              revision_id: 11,
              parent_revision_id: null,
              action: 'create',
              before_json: null,
            }),
          ],
          next_cursor: null,
        };
      },
      revertRevision: async () => Promise.reject('Revert blocked by lock'),
    };

    const errHist = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={revDs}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
      >
        <RevisionHistoryPanel entityType="person" entityId="per_henry" />
      </ArchiveProvider>
    );
    await flushUi();
    expect(errHist.textContent).toContain('Revision service offline');

    const okHist = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={revDs}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
      >
        <RevisionHistoryPanel entityType="person" entityId="per_henry" />
      </ArchiveProvider>
    );
    await flushUi();
    expect(okHist.textContent).toContain('r11');
    const toggleDiffBtn = [...okHist.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Hide Diff')
    );
    act(() => {
      toggleDiffBtn?.click();
    });
    const viewDiffBtns = [...okHist.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('View Diff')
    );
    act(() => {
      viewDiffBtns[1]?.click();
    });
    expect(okHist.textContent).toContain('Hide Diff');

    const undoBtn = [...okHist.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Revert');
    act(() => {
      undoBtn?.click();
    });
    const confirmRevBtn = [...okHist.querySelectorAll('button')].find((b) => b.textContent === 'Revert r12');
    await act(async () => {
      confirmRevBtn?.click();
    });
    await flushUi();
    expect(okHist.textContent).toContain('Revert blocked by lock');

    const talkDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      listTalkComments: async () => Promise.reject('Talk feed unavailable'),
      postTalkComment: async () => Promise.reject('Post failed'),
      deleteTalkComment: async () => Promise.reject('Delete denied'),
    };
    const talkLoadErr = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={talkDs}
        session={{ authenticated: true, principal_kind: 'user', email: 'a@b.c', role: 'admin' }}
        capabilities={{ canEdit: true, hasTalk: true }}
      >
        <TalkPanel entityType="person" entityId="per_henry" />
      </ArchiveProvider>
    );
    await flushUi();
    expect(talkLoadErr.textContent).toContain('Talk feed unavailable');

    const talkTa = talkLoadErr.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      talkTa.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })
      );
    });
    setFieldValue(talkTa, 'Follow-up note');
    expect(talkLoadErr.textContent).not.toContain('Talk feed unavailable');
    await act(async () => {
      talkLoadErr
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();
    expect(talkLoadErr.textContent).toContain('Post failed');

    const talkDelErr = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={talkDs}
        session={{ authenticated: true, principal_kind: 'user', email: 'a@b.c', role: 'admin' }}
        capabilities={{ canEdit: true, hasTalk: true }}
      >
        <TalkPanel
          entityType="person"
          entityId="per_henry"
          initialComments={[
            {
              comment_id: 7,
              entity_type: 'person',
              entity_id: 'per_henry',
              author_id: 'a@b.c',
              author_name: 'Clara',
              body_md: 'Note',
              created_at: '2026-11-24T12:00:00Z',
              edited_at: null,
              deleted_at: null,
            } satisfies TalkComment,
          ]}
        />
      </ArchiveProvider>
    );
    const delBtn = [...talkDelErr.querySelectorAll('button')].find((b) => b.textContent === 'Delete');
    act(() => {
      delBtn?.click();
    });
    const confirmTalkDelBtn = [...talkDelErr.querySelectorAll('button')].find(
      (b) => b.textContent === 'Delete Note'
    );
    await act(async () => {
      confirmTalkDelBtn?.click();
    });
    await flushUi();
    expect(talkDelErr.textContent).toContain('Delete denied');
  });

  it('covers SourceInspectorDrawer and SourceReaderDrawer clipboard/tablist/fallback/cited-by edge branches', async () => {
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:sources'),
      writable: true,
      configurable: true,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });

    const readingsWithDocs: ReadingsBundle = {
      version: 1,
      event_page_map: {
        evt_undated: { src_deed: 1, src_plain: 1, src_zeeland: 1 },
      },
      documents: {
        src_deed: {
          source_id: 'src_deed',
          title: 'Ottawa County Deed Book',
          author: 'Register of Deeds',
          provenance: 'Ottawa County Clerk Archive',
          pdf_url: '/docs/deed-22.pdf',
          pages: [
            { page: 1, label: 'Folio 22', file: 'deed-p1.md', text: 'Warranty deed transfer.' },
            { page: 2, label: 'Folio 23', file: 'deed-p2.md', text: 'Witness signatures.' },
          ],
        },
        src_plain: {
          source_id: 'src_plain',
          title: 'Ottawa Township Ledger',
          author: 'Township Clerk',
          provenance: 'Ottawa Township Hall',
          pages: [{ page: 1, label: 'Page 1', file: 'ledger-p1.md', text: 'Henry Alder homestead entry.' }],
        },
        src_zeeland: {
          source_id: 'src_zeeland',
          title: 'Zeeland Church Register',
          author: 'Consistory Clerk',
          provenance: 'Zeeland Consistory Vault',
          pdf_url: '/docs/zeeland.pdf',
          pdf_size_bytes: 204800,
          pages: [{ page: 1, label: 'Roll 1', file: 'zeeland-p1.md', text: 'Baptismal roll.' }],
        },
      },
    };

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => readingsWithDocs,
    };

    // Mount WITHOUT MemoryRouter to cover non-router <a> fallback in citedByLinks
    const cNoRouter = mountEl(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
        <DrawerTrigger />
        <SourceReaderDrawer />
      </ArchiveProvider>
    );
    await flushUi();
    act(() => {
      cNoRouter.querySelector<HTMLButtonElement>('[data-testid="open-reader-unknown"]')?.click();
    });
    await flushUi();
    await flushUi();
    const fallbackCiteAnchor = cNoRouter.querySelector<HTMLAnchorElement>('nav[aria-label="Cited by"] a');
    expect(fallbackCiteAnchor?.getAttribute('href')).toContain('/person/henry-alder');
    act(() => {
      fallbackCiteAnchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    const c = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
          <DrawerTrigger />
          <SourceInspectorDrawer />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    act(() => {
      c.querySelector<HTMLButtonElement>('[data-testid="open-inspector"]')?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Collection-level citation only.');

    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const copyCiteBtn = [...c.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Copy Citation')
    );
    act(() => {
      copyCiteBtn?.click();
    });

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.reject(new Error('Clipboard blocked'))) },
      configurable: true,
    });
    await act(async () => {
      copyCiteBtn?.click();
    });
    await flushUi();

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.resolve()) },
      configurable: true,
    });
    await act(async () => {
      copyCiteBtn?.click();
      copyCiteBtn?.click();
    });

    act(() => {
      c.querySelector<HTMLButtonElement>('[data-testid="open-reader-unknown"]')?.click();
    });
    await flushUi();
    await flushUi();
    expect(c.textContent).toContain('Henry Alder — Homestead Timber Clearing');
    expect(c.textContent).not.toContain('Living — Homestead Timber Clearing');

    const allSourcesBtn = [...c.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('All Sources (.txt)')
    );
    act(() => {
      allSourcesBtn?.click();
    });

    const searchInput = c.querySelector<HTMLInputElement>('input[type="search"]')!;
    const pageSelect = c.querySelector<HTMLSelectElement>('select[aria-label="Select transcription page"]')!;
    act(() => {
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      pageSelect.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    const tablist = c.querySelector<HTMLElement>('[role="tablist"][aria-label="Source collections"]')!;
    const firstTab = tablist.querySelector<HTMLButtonElement>('[role="tab"]')!;
    act(() => {
      firstTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await flushUi();
    const deedTab = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Ottawa County Deed Book')
    );
    act(() => {
      deedTab?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Download PDF');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });

    const zeelandTab = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
      b.textContent?.includes('Zeeland Church Register')
    );
    act(() => {
      zeelandTab?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Download PDF (200 KB)');

    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(() => Promise.reject(new Error('Denied'))) },
      configurable: true,
    });
    const copyAllBtn = [...c.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Copy All Text')
    );
    await act(async () => {
      copyAllBtn?.click();
      copyAllBtn?.click();
    });
    await flushUi();
    expect(c.textContent).toContain('Copy blocked; use Download Text');
    Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });

    const errorReadingsDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => Promise.reject('Transcriptions unavailable'),
    };
    const cErr = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={errorReadingsDs}>
          <DrawerTrigger />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    await flushUi();
    act(() => {
      cErr.querySelector<HTMLButtonElement>('[data-testid="open-reader-default"]')?.click();
    });
    await flushUi();
    expect(cErr.textContent).toContain('Error loading transcriptions:');

    const emptyReadingsDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => ({ version: 1, event_page_map: {}, documents: {} }),
    };
    const cEmpty = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={emptyReadingsDs}>
          <DrawerTrigger />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    act(() => {
      cEmpty.querySelector<HTMLButtonElement>('[data-testid="open-reader-default"]')?.click();
    });
    await flushUi();
    await flushUi();
    expect(cEmpty.querySelector('dialog')).not.toBeNull();

    const nullReadingsDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };
    const cNull = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={nullReadingsDs}>
          <DrawerTrigger />
          <SourceReaderDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    act(() => {
      cNull.querySelector<HTMLButtonElement>('[data-testid="open-reader-default"]')?.click();
    });
    await flushUi();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(cNull.querySelector('dialog')).not.toBeNull();
  });

  it('covers MediaUploaderModal, CreateEntityModal, EntityEditDrawer, editRegistry, and SharedTokenPronunciationEditor edge branches', async () => {
    const slowUploadDs: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      uploadMedia: async () => new Promise(() => {}),
      createEntity: async (_t, body) => ({
        entity: body.data,
        revision: makeRevision({ revision_id: 30 }),
        etag: '"r30"',
      }),
      updateEntity: async (_t, _id, body) => ({
        ok: true as const,
        entity: body.data,
        revision: makeRevision({ revision_id: 31 }),
        etag: '"r31"',
      }),
    };

    const closedMount = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
          <MediaUploaderModal open={false} onClose={() => {}} />
          <CreateEntityModal open={false} onClose={() => {}} />
          <EntityEditDrawer
            open={false}
            entityType="person"
            entityId="per_henry"
            revisionId={1}
            initialData={BUNDLE.people[0] as unknown as Record<string, unknown>}
            onClose={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(
      closedMount.querySelectorAll(':scope > :not([data-testid="onboarding-live-region"])')
    ).toHaveLength(0);

    let uploaderClosed = 0;
    const uploaderEl = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
          <MediaUploaderModal
            open
            allowAudioVideo={false}
            defaultEventId="evt_undated"
            onClose={() => {
              uploaderClosed += 1;
            }}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    act(() => {
      uploaderEl
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const fileInput = uploaderEl.querySelector<HTMLInputElement>('input[type="file"]')!;
    const photoFile = new File(['bytes'], 'deed_scan.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [photoFile], configurable: true });
    act(() => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const upInputs = [...uploaderEl.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    setFieldValue(upInputs[0]!, '');
    setFieldValue(upInputs[2]!, '');
    act(() => {
      upInputs[0]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
      );
    });
    await flushUi();
    const closeUpBtn = [...uploaderEl.querySelectorAll('button')].find((b) => b.textContent === 'Close');
    act(() => {
      closeUpBtn?.click();
    });
    expect(uploaderClosed).toBe(1);

    for (const rel of ['spouse', 'child'] as const) {
      const relModal = mountEl(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
            <CreateEntityModal
              open
              relativeContext={{
                anchorPersonId: 'per_henry',
                anchorPersonName: 'Henry Alder',
                relation: rel,
              }}
              onClose={() => {}}
            />
          </ArchiveProvider>
        </MemoryRouter>
      );
      await flushUi();
      const linkTab = [...relModal.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
        b.textContent?.includes('Link existing')
      );
      act(() => {
        linkTab?.click();
      });
      act(() => {
        relModal
          .querySelector('form')
          ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(relModal.textContent).toContain('Choose an existing person to link.');
    }

    const placeCreateErr = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
          <CreateEntityModal open defaultKind="place" onClose={() => {}} />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const pcInputs = [...placeCreateErr.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    setFieldValue(pcInputs[0]!, 'Harbor');
    setFieldValue(pcInputs[2]!, '99');
    setFieldValue(pcInputs.at(-1)!, 'Added harbor');
    act(() => {
      placeCreateErr
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(placeCreateErr.textContent).toContain('Latitude must be between -90 and 90');

    const placeEditEl = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
          <EntityEditDrawer
            open
            entityType="place"
            entityId="pl_hud"
            revisionId={1}
            hasPrimarySource={false}
            initialData={BUNDLE.places[0] as unknown as Record<string, unknown>}
            onClose={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const peInputs = [...placeEditEl.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const peLng = peInputs[3]!;
    setFieldValue(peLng, '999');
    act(() => {
      peLng.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(placeEditEl.textContent).toContain('Longitude must be between -180 and 180');
    setFieldValue(peLng, '-85.86');
    const radios = [...placeEditEl.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    act(() => {
      radios[0]?.click();
    });
    await flushUi();
    const srcSelect = placeEditEl.querySelector<HTMLSelectElement>('select')!;
    setFieldValue(srcSelect, 'src_plain');
    setFieldValue(srcSelect, '');
    setFieldValue(peInputs.at(-1)!, 'Verified source status');
    await act(async () => {
      placeEditEl
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();

    const personEditEl = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={slowUploadDs}>
          <EntityEditDrawer
            open
            entityType="person"
            entityId="per_henry"
            revisionId={1}
            initialData={BUNDLE.people[0] as unknown as Record<string, unknown>}
            onClose={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();
    const perInputs = [...personEditEl.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const birthIn = perInputs[3]!;
    const deathIn = perInputs[4]!;
    setFieldValue(deathIn, 'bad-date');
    act(() => {
      deathIn.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      personEditEl
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(personEditEl.textContent).toContain('Check the date format');

    setFieldValue(birthIn, '1900');
    setFieldValue(deathIn, '1850');
    act(() => {
      personEditEl
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(personEditEl.textContent).toContain('1850');

    const livingRadios = [...personEditEl.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    act(() => {
      livingRadios[1]?.click();
    });
    setFieldValue(birthIn, 'about 1980');
    await act(async () => {
      personEditEl
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();

    const tokEl = mountEl(<TokenHarness />);
    expect(tokEl.querySelector('a')?.textContent).toBe('Source');
    expect(tokEl.querySelector('[role="alert"]')?.textContent).toBe('Lexicon save failed');
    setFieldValue(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-phonetic')!, 'AHL-der');
    setFieldValue(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-ipa')!, '/ˈɑːl.dər/');
    setFieldValue(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-lang')!, 'nl');
    setFieldValue(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-note')!, 'Dutch vowel');
    setFieldValue(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-source-label')!, 'Wiktionary');
    setFieldValue(
      tokEl.querySelector<HTMLInputElement>('#tok-test-shared-source-url')!,
      'https://en.wiktionary.org/wiki/alder'
    );
    expect(tokEl.querySelector<HTMLInputElement>('#tok-test-shared-source-label')?.value).toBe('Wiktionary');
  });

  it('covers create/delete revert copy, TalkPanel viewer/static/counter states, MediaUploader dynamic file kinds & private living allowance, and pronunciation clear/text-only outcomes', async () => {
    // 1. RevisionHistoryPanel create, delete, and older update revert prompts
    const histEl = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={{
          loadArchive: async () => ({ bundle: BUNDLE, etag: '"r3"', notModified: false }),
          loadReadings: async () => null,
          revertRevision: async (id) => ({
            revision: makeRevision({ revision_id: 99, reverted_revision_id: id, action: 'revert' }),
            etag: '"r99"',
          }),
        }}
        capabilities={{ canEdit: true, hasRevisionHistory: true }}
      >
        <RevisionHistoryPanel
          entityType="person"
          entityId="per_henry"
          initialRevisions={[
            makeRevision({
              revision_id: 30,
              action: 'delete',
              before_json: { full_name: 'Henry' },
              after_json: null,
            }),
            makeRevision({
              revision_id: 29,
              action: 'update',
              before_json: { full_name: 'H' },
              after_json: { full_name: 'Henry' },
            }),
            makeRevision({
              revision_id: 28,
              action: 'create',
              before_json: null,
              after_json: { full_name: 'H' },
            }),
          ]}
        />
      </ArchiveProvider>
    );
    const revButtons = [...histEl.querySelectorAll('button')].filter((b) => b.textContent === 'Revert');
    act(() => {
      revButtons[0]?.click();
    });
    expect(histEl.textContent).toContain('Restore Record');
    act(() => {
      revButtons[1]?.click();
    });
    expect(histEl.textContent).toContain('overwrites all newer edits since then');
    act(() => {
      revButtons[2]?.click();
    });
    expect(histEl.textContent).toContain('Hide Record');

    // 2. TalkPanel static archive, viewer role, and character counter near limit
    const talkStatic = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={{
          loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
          loadReadings: async () => null,
        }}
        capabilities={{ canEdit: false, hasTalk: true }}
      >
        <TalkPanel entityType="person" entityId="per_henry" initialComments={[]} />
      </ArchiveProvider>
    );
    expect(talkStatic.textContent).toContain('Family notes are read-only in this archive.');

    const talkViewer = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={{
          loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
          loadReadings: async () => null,
          postTalkComment: async () => {
            throw new Error('forbidden');
          },
        }}
        session={{ authenticated: true, principal_kind: 'user', role: 'viewer', email: 'v@example.com' }}
        capabilities={{ canEdit: false, hasTalk: true }}
      >
        <TalkPanel entityType="person" entityId="per_henry" initialComments={[]} />
      </ArchiveProvider>
    );
    expect(talkViewer.textContent).toContain('Only Editors and Administrators can add Family Notes.');

    const talkUnauth = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={{
          loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
          loadReadings: async () => null,
          postTalkComment: async () => {
            throw new Error('auth required');
          },
        }}
        capabilities={{ canEdit: false, hasTalk: true }}
      >
        <TalkPanel entityType="person" entityId="per_henry" initialComments={[]} />
      </ArchiveProvider>
    );
    expect(talkUnauth.textContent).toContain(
      'Sign in with an Editor or Administrator account to add Family Notes.'
    );

    const talkEditor = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        dataSource={{
          loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
          loadReadings: async () => null,
          postTalkComment: async () => ({
            comment_id: 1,
            entity_type: 'person',
            entity_id: 'per_henry',
            author_id: 'e@example.com',
            author_name: 'Editor',
            body_md: 'ok',
            created_at: '2026-11-24T12:00:00Z',
            edited_at: null,
            deleted_at: null,
          }),
          deleteTalkComment: async () => {
            throw new Error('delete denied');
          },
        }}
        session={{ authenticated: true, principal_kind: 'user', role: 'editor', email: 'e@example.com' }}
        capabilities={{ canEdit: true, hasTalk: true }}
      >
        <TalkPanel
          entityType="person"
          entityId="per_henry"
          initialComments={[
            {
              comment_id: 99,
              entity_type: 'person',
              entity_id: 'per_henry',
              author_id: 'e@example.com',
              author_name: 'Editor',
              body_md: 'Keep this note',
              created_at: '2026-11-24T12:00:00Z',
              edited_at: null,
              deleted_at: null,
            },
          ]}
        />
      </ArchiveProvider>
    );
    const talkTa = talkEditor.querySelector<HTMLTextAreaElement>('textarea')!;
    setFieldValue(talkTa, 'a'.repeat(7300));
    expect(talkEditor.textContent).toContain('700 characters remaining');
    const delBtn = [...talkEditor.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete'
    );
    act(() => {
      delBtn?.click();
    });
    expect(talkEditor.textContent).toContain('Delete this note permanently? It cannot be restored.');
    const cancelDelBtn = [...talkEditor.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Cancel'
    );
    act(() => {
      cancelDelBtn?.click();
    });
    expect(talkEditor.textContent).not.toContain('Delete this note permanently?');
    const delBtnAgain = [...talkEditor.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete'
    );
    act(() => {
      delBtnAgain?.click();
    });
    const confirmDelBtn = [...talkEditor.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Delete Note'
    );
    await act(async () => {
      confirmDelBtn?.click();
    });
    expect(talkEditor.textContent).toContain('delete denied');

    // 3. MediaUploaderModal dynamic button labels (PDF, video, audio) & private stripLivingPortraits: false
    const privateAllowLivingConfig: KinloomSiteConfig = {
      ...SITE_CONFIG,
      privacy: {
        ...SITE_CONFIG.privacy,
        stripLivingPortraits: false,
        privateModeShowsBirthDate: true,
      },
    };
    const livingBundle: ArchiveBundle = {
      ...BUNDLE,
      meta: { ...BUNDLE.meta, build_mode: 'private' },
      people: [
        ...BUNDLE.people,
        {
          ...BUNDLE.people[0]!,
          id: 'per_living_1',
          slug: 'living-alder',
          full_name: 'Living Alder',
          given_name: 'Living',
          surname: 'Alder',
          is_living: true,
        },
      ],
    };
    const pdfFile = new File([new Uint8Array(64)], 'deed.pdf', { type: 'application/pdf' });
    const videoFile = new File([new Uint8Array(64)], 'story.mp4', { type: 'video/mp4' });
    const audioFile = new File([new Uint8Array(64)], 'oral.mp3', { type: 'audio/mpeg' });

    const pdfUploader = mountEl(
      <ArchiveProvider
        siteConfig={privateAllowLivingConfig}
        initialBundle={livingBundle}
        capabilities={{ canEdit: true, canUploadMedia: true }}
      >
        <MediaUploaderModal open defaultPersonId="per_living_1" initialFile={pdfFile} onClose={() => {}} />
      </ArchiveProvider>
    );
    expect(pdfUploader.textContent).toContain('Upload Document');
    expect(pdfUploader.textContent).not.toContain('Media files cannot be attached to living people');
    expect(pdfUploader.textContent).toContain('Metadata in PDFs and audio/video files is not stripped.');

    const videoUploader = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        capabilities={{ canEdit: true, canUploadMedia: true }}
      >
        <MediaUploaderModal open initialFile={videoFile} onClose={() => {}} />
      </ArchiveProvider>
    );
    expect(videoUploader.textContent).toContain('Upload Video');

    const audioUploader = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={BUNDLE}
        capabilities={{ canEdit: true, canUploadMedia: true }}
      >
        <MediaUploaderModal open initialFile={audioFile} onClose={() => {}} />
      </ArchiveProvider>
    );
    expect(audioUploader.textContent).toContain('Upload Audio');

    // 4. CreateEntityModal kinship_edge & public-mode subtitle + privateModeShowsBirthDate helper
    const kinshipModal = mountEl(
      <ArchiveProvider
        siteConfig={SITE_CONFIG}
        initialBundle={{ ...BUNDLE, meta: { ...BUNDLE.meta, build_mode: 'public' } }}
        capabilities={{ canEdit: true }}
      >
        <CreateEntityModal open defaultKind="kinship_edge" onClose={() => {}} />
      </ArchiveProvider>
    );
    expect(kinshipModal.textContent).toContain('Adds a live family link immediately for all public visitors');

    // 5. ConflictMergeDialog inside Router when serverDeletedAt is set without author
    const conflictRouterEl = mountEl(
      <MemoryRouter>
        <ConflictMergeDialog
          conflict={{
            latestRevisionId: 12,
            latestSnapshot: {},
            lastAuthorName: '',
            lastUpdatedAt: '',
            serverDeletedAt: '2026-11-24T12:00:00Z',
          }}
          localDraft={{ full_name: 'Draft' }}
          onAcceptServer={() => {}}
          onRebaseAndRetry={() => {}}
          onRebaseToEdit={() => {}}
          onDiscardDraft={() => {}}
        />
      </MemoryRouter>
    );
    expect(conflictRouterEl.textContent).toContain('Removed by another editor');
    expect(conflictRouterEl.querySelector('a[href="/changes"]')).not.toBeNull();
  });
});
