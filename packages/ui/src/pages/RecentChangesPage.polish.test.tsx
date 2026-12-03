/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig, RevisionRecord } from '@kinloom/core';
import { asRevisionId, compileArchive, deriveKinshipEdgeId, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { SourceCitationTag } from '../components/atoms/SourceCitationTag.js';
import { SourceInspectorDrawer } from '../components/SourceInspectorDrawer.js';
import { RevisionDiffView } from '../components/wiki/RevisionDiffView.js';
import { RevisionHistoryPanel } from '../components/wiki/RevisionHistoryPanel.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { EvidencePage } from './EvidencePage.js';
import { RecentChangesPage } from './RecentChangesPage.js';
import { formatRevisionHeadline } from './recentChanges/fieldReportFormatter.js';
import { buildEntityLinkMap } from './recentChanges/recentChangesViewModel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Track 05 Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_T05',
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
      id: 'src_deed',
      citation: 'Ottawa County Liber 14, Folio 22',
      source_type: 'land',
      url: 'https://archives.example.org/deed/22',
      has_primary_source: true,
    },
    {
      id: 'src_bible',
      citation: 'Alder Family Bible Register',
      source_type: 'vital',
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
      id: 'per_samuel',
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
  ],
  events: [
    {
      id: 'evt_cited',
      title: '1880 Homestead Deed',
      summary: 'Recorded parcel purchase.',
      event_kind: 'point_event',
      scope: 'family',
      edtf_date: '1880-06-10',
      place_id: 'pl_hud',
      participants: [{ person_id: 'per_henry', role: 'buyer' }],
      sources: [{ source_id: 'src_deed', confidence: 'high' }],
    },
    {
      id: 'evt_uncited',
      title: 'Uncited Orchard Clearing',
      summary: 'Oral recollection without document.',
      event_kind: 'point_event',
      scope: 'family',
      edtf_date: '1885',
      place_id: 'pl_hud',
      participants: [{ person_id: 'per_henry', role: 'subject' }],
      sources: [],
    },
  ],
  kinship: [{ from: 'per_henry', to: 'per_samuel', relation: 'parent' }],
  media: [
    {
      id: 'med_portrait',
      kind: 'portrait',
      file: 'media/henry-portrait.jpg',
      caption: 'Henry Alder Studio Portrait',
      person_ids: ['per_henry'],
    },
    {
      id: 'med_scan',
      kind: 'document_scan',
      file: 'media/deed-scan.jpg',
      caption: 'Ottawa Deed Scan',
      person_ids: ['per_henry'],
    },
  ],
});

const LocationProbe: React.FC = () => {
  const location = useLocation();
  return <output data-testid="router-location">{`${location.pathname}${location.search}`}</output>;
};

const OpenInspectorTrigger: React.FC = () => {
  const { openSourceInspector } = useArchiveUi();
  return (
    <button
      type="button"
      data-testid="trigger-inspector"
      onClick={() => {
        openSourceInspector({ sourceId: 'src_deed', eventId: 'evt_cited', confidence: 'high' });
      }}
    >
      Inspect Deed
    </button>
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

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('Track 05 polish behaviors: URL sync, kinship readability, diff resolution, and EDTF citations', () => {
  it('formats kinship_edge headlines in plain English and resolves scalar entity IDs in readable diffs', async () => {
    const linkMap = buildEntityLinkMap(BUNDLE);
    const activeEdgeId = deriveKinshipEdgeId({
      from: 'per_henry',
      to: 'per_samuel',
      relation: 'parent',
    });

    const createKinRev: RevisionRecord = {
      revision_id: asRevisionId(1),
      batch_id: null,
      entity_type: 'kinship_edge',
      entity_id: activeEdgeId,
      parent_revision_id: null,
      action: 'create',
      reverted_revision_id: null,
      author_id: 'steward@example.test',
      author_name: 'Archive Steward',
      author_type: 'human',
      summary: 'Linked father and son',
      has_primary_source: true,
      before_json: null,
      after_json: { from: 'per_henry', to: 'per_samuel', relation: 'parent' },
      created_at: '2026-11-28T10:00:00Z',
    };
    expect(formatRevisionHeadline(createKinRev, linkMap)).toBe(
      'Added family link: Henry Alder → Samuel Alder (parent)'
    );

    const deletedKinRev: RevisionRecord = {
      ...createKinRev,
      revision_id: asRevisionId(2),
      entity_id: 'kin_deleted_edge_hash',
      action: 'delete',
      before_json: { from: 'per_henry', to: 'per_samuel', relation: 'parent' },
      after_json: null,
    };
    expect(formatRevisionHeadline(deletedKinRev, linkMap)).toBe(
      'Removed family link: Henry Alder → Samuel Alder (parent)'
    );

    const nullPayloadKinRev: RevisionRecord = {
      ...deletedKinRev,
      revision_id: asRevisionId(3),
      entity_id: 'kin_99',
      before_json: null,
      after_json: null,
    };
    expect(formatRevisionHeadline(nullPayloadKinRev, linkMap)).toBe(
      'Removed family link: family link (kin_99)'
    );

    const peopleById = new Map(BUNDLE.people.map((p) => [p.id, p]));
    const sourcesById = new Map(BUNDLE.sources.map((s) => [s.id, s]));
    const diffEl = mountEl(
      <RevisionDiffView
        before={null}
        after={{ from: 'per_henry', to: 'per_samuel', source_id: 'src_deed' }}
        peopleById={peopleById}
        sourcesById={sourcesById}
      />
    );
    expect(diffEl.textContent).toContain('Henry Alder');
    expect(diffEl.textContent).toContain('Samuel Alder');
    expect(diffEl.textContent).toContain('Ottawa County Liber 14, Folio 22');

    const rawToggle = [...diffEl.querySelectorAll('button')].find((b) => b.textContent === 'Raw JSON');
    act(() => {
      rawToggle?.click();
    });
    expect(diffEl.textContent).toContain('per_henry');
    expect(diffEl.textContent).toContain('src_deed');

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };
    const histEl = mountEl(
      <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
        <RevisionHistoryPanel
          entityType="kinship_edge"
          entityId={activeEdgeId}
          initialRevisions={[createKinRev]}
        />
      </ArchiveProvider>
    );
    await flushUi();
    expect(histEl.textContent).toContain('Henry Alder');
    expect(histEl.textContent).toContain('Samuel Alder');
  });

  it('hides folio metrics when RecentChangesPage has zero revisions', async () => {
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };

    const el = mountEl(
      <MemoryRouter initialEntries={['/changes']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
          <Routes>
            <Route path="/changes" element={<RecentChangesPage initialRevisions={[]} />} />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    expect(el.querySelector('[class*="changes-folio-metrics"]')).toBeNull();
    expect(el.textContent).not.toContain('0 changes shown');
    expect(el.textContent).toContain('No archival changes have been recorded yet.');
  });

  it('synchronizes RecentChangesPage author and unreviewed filters bidirectionally with URL search params', async () => {
    const humanRev: RevisionRecord = {
      revision_id: asRevisionId(10),
      batch_id: null,
      entity_type: 'person',
      entity_id: 'per_henry',
      parent_revision_id: null,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'steward@example.test',
      author_name: 'Archive Steward',
      author_type: 'human',
      summary: 'Reviewed family note',
      has_primary_source: true,
      before_json: { birth_edtf: '1855' },
      after_json: { birth_edtf: '1855-03-14' },
      created_at: '2026-11-28T10:00:00Z',
      review: {
        target_kind: 'revision',
        target_id: '10',
        reviewer_id: 'steward@example.test',
        reviewer_name: 'Archive Steward',
        note: null,
        reviewed_at: '2026-11-28T11:00:00Z',
      },
    };
    const agentRev: RevisionRecord = {
      revision_id: asRevisionId(11),
      batch_id: 'batch_agent_1',
      entity_type: 'kinship_edge',
      entity_id: 'kin_unmapped_1',
      parent_revision_id: null,
      action: 'delete',
      reverted_revision_id: null,
      author_id: 'agent:census',
      author_name: 'agent:census_sync',
      author_type: 'agent',
      summary: 'Pruned duplicate link',
      has_primary_source: false,
      before_json: { from: 'per_henry', to: 'per_samuel', relation: 'parent' },
      after_json: null,
      created_at: '2026-11-28T12:00:00Z',
    };

    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };

    const el = mountEl(
      <MemoryRouter initialEntries={['/changes?author=agent&unreviewed=1']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
          <Routes>
            <Route
              path="/changes"
              element={
                <>
                  <RecentChangesPage initialRevisions={[humanRev, agentRev]} />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    const agentTab = [...el.querySelectorAll('[role="tab"]')].find((t) =>
      t.textContent?.includes('Research Agents')
    );
    expect(agentTab?.getAttribute('aria-selected')).toBe('true');
    const reviewBtn = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Needs review'));
    expect(reviewBtn?.getAttribute('aria-pressed')).toBe('true');

    const allTab = [...el.querySelectorAll('[role="tab"]')].find((t) =>
      t.textContent?.includes('All Authors')
    ) as HTMLButtonElement | undefined;
    act(() => {
      allTab?.click();
    });
    expect(el.querySelector('[data-testid="router-location"]')?.textContent).toBe('/changes?unreviewed=1');

    act(() => {
      (reviewBtn as HTMLButtonElement | undefined)?.click();
    });
    expect(el.querySelector('[data-testid="router-location"]')?.textContent).toBe('/changes');
    const deletedHeadlineLink = [...el.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('Removed family link: Henry Alder → Samuel Alder (parent)')
    );
    expect(deletedHeadlineLink?.getAttribute('href')).toBe('/person/henry-alder');
  });

  it('synchronizes EvidencePage tabs, media kind/query filters, and SourceInspectorDrawer deep-links', async () => {
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };

    const el = mountEl(
      <MemoryRouter initialEntries={['/evidence?tab=media&kind=portrait&media=NoMatchFilter']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
          <Routes>
            <Route
              path="/evidence"
              element={
                <>
                  <OpenInspectorTrigger />
                  <EvidencePage />
                  <SourceInspectorDrawer />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await flushUi();

    const mediaSearch = el.querySelector<HTMLInputElement>('input[type="search"]');
    expect(mediaSearch?.value).toBe('NoMatchFilter');

    const clearFiltersBtn = [...el.querySelectorAll('button')].find(
      (b) => b.textContent?.trim() === 'Clear filters'
    );
    act(() => {
      clearFiltersBtn?.click();
    });
    expect(el.querySelector('[data-testid="router-location"]')?.textContent).toBe('/evidence?tab=media');

    const portraitCard = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Henry Alder Studio Portrait')
    );
    act(() => {
      portraitCard?.click();
    });
    expect(el.querySelector('dialog[aria-label*="Henry Alder Studio Portrait"]')).not.toBeNull();
    const closeLightboxBtn = [...el.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) =>
      b.textContent?.includes('Close')
    );
    expect(closeLightboxBtn?.textContent).not.toContain('[');
    expect(closeLightboxBtn?.textContent).not.toContain(']');
    expect(closeLightboxBtn?.textContent).toContain('Close');
    act(() => {
      closeLightboxBtn?.click();
    });

    act(() => {
      (el.querySelector('[data-testid="trigger-inspector"]') as HTMLButtonElement | null)?.click();
    });
    await flushUi();

    const viewInEvidenceLink = [...el.querySelectorAll('a')].find((a) =>
      a.textContent?.includes('View in Evidence & Sources')
    );
    act(() => {
      viewInEvidenceLink?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
      );
    });
    await flushUi();

    expect(el.querySelector('[data-testid="router-location"]')?.textContent).toBe(
      '/evidence?tab=citations&source=src_deed'
    );
    const citationsTab = [...el.querySelectorAll('[role="tab"]')].find((t) =>
      t.textContent?.includes('Sources & Citations')
    );
    expect(citationsTab?.getAttribute('aria-selected')).toBe('true');
  });

  it('formats EDTF alternateDates into human-readable prose inside SourceCitationTag', () => {
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle: BUNDLE, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
    };
    const sourcesById = new Map(BUNDLE.sources.map((s) => [s.id, s]));

    const el = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE} dataSource={ds}>
          <SourceCitationTag
            sources={[{ source_id: 'src_deed', confidence: 'high' }]}
            alternateDates={[{ edtf_date: '1781~', source_id: 'src_bible', note: 'Family Bible entry' }]}
            alternatePlaces={[
              { place_name: 'Georgetown Township', source_id: 'src_bible', note: 'Register' },
            ]}
            sourcesById={sourcesById}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const toggleBtn = el.querySelector('button');
    act(() => {
      toggleBtn?.click();
    });
    expect(el.textContent).toContain('c. 1781');
    expect(el.textContent).not.toContain('1781~');
    expect(el.textContent).toContain('Georgetown Township');
  });
});
