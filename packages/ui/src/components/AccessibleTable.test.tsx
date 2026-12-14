/** @vitest-environment jsdom */

import fs from 'node:fs';
import path from 'node:path';
import type {
  AdminDiagnosticsReport,
  AdminSiteUpdatesResponse,
  ArchiveBundle,
  BookBackendSetupReport,
  InviteRecord,
  MediaItem,
  PublicAgentTokenRecord,
  RevisionRecord,
  UserRecord,
} from '@kinloom/core';
import { asRevisionId, compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPublishingClient } from '../adapters/bookPublishingClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { buildAccessibleName, hasVisibleLabelInName } from '../lib/accessibleName.js';
import { AgentTokensSection } from '../pages/admin/AgentTokensSection.js';
import { InvitesSection } from '../pages/admin/InvitesSection.js';
import { MembersSection } from '../pages/admin/MembersSection.js';
import { SiteUpdatesCheckpointsCard } from '../pages/admin/SiteUpdatesCheckpointsCard.js';
import { buildKeyedRecentErrors, SystemDiagnosticsTables } from '../pages/admin/SystemDiagnosticsTables.js';
import { EvidenceMediaGrid } from '../pages/evidence/EvidenceMediaChecklist.js';
import { RevisionMainColumn } from '../pages/recentChanges/RevisionFeedParts.js';
import { BookPublishingBackendSection } from '../plugins/bookPublishing/BookPublishingBackendSection.js';
import { BookPublishingProvider } from '../plugins/bookPublishing/BookPublishingContext.js';
import { OpenFinancePlatformsFieldset } from '../plugins/openFinance/OpenFinanceAdminSections.js';
import { OpenFinanceCostItemsFieldset } from '../plugins/openFinance/OpenFinanceCostItemsFieldset.js';
import { AccessibleTable } from './AccessibleTable.js';
import { RevisionDiffView } from './wiki/RevisionDiffView.js';
import { CheckStatusBadge } from './wiki/WikiBadges.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeContainer: HTMLDivElement | null = null;
let activeRoot: Root | null = null;

async function mount(node: React.ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
    });
  }
  activeContainer?.remove();
  activeContainer = null;
  activeRoot = null;
});

function resolveTableAccessibleName(table: HTMLTableElement, root: ParentNode): string {
  const captionText = table.querySelector('caption')?.textContent?.trim();
  if (captionText) {
    return captionText;
  }
  const labelledBy = table.getAttribute('aria-labelledby');
  if (labelledBy) {
    return labelledBy
      .split(/\s+/)
      .map((id) => root.querySelector(`#${id}`)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
  }
  return table.getAttribute('aria-label')?.trim() ?? '';
}

const TEST_SITE_CONFIG = parseKinloomConfig({
  site: { title: 'Synthetic Accessibility Archive', familyName: 'Alder', gedcomSourceName: 'A11Y_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: TEST_SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const CustomRow: React.FC = () => (
  <tr>
    <td>Custom</td>
  </tr>
);

describe('AccessibleTable primitive', () => {
  it('renders a keyboard-focusable scroll region and visually hidden caption by default', async () => {
    const container = await mount(
      <AccessibleTable caption="Sample archival ledger" wrapperClassName="wrap" tableClassName="tbl">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Row A</th>
            <td>42</td>
          </tr>
        </tbody>
      </AccessibleTable>
    );

    const region = container.querySelector<HTMLDivElement>('[role="region"]');
    expect(region).not.toBeNull();
    expect(region?.getAttribute('tabindex')).toBe('0');
    expect(region?.getAttribute('aria-label')).toBe('Sample archival ledger');
    expect(region?.className).toBe('wrap');

    const table = container.querySelector<HTMLTableElement>('table');
    expect(table).not.toBeNull();
    expect(table?.getAttribute('role')).toBeNull();
    const caption = table?.querySelector('caption');
    expect(caption?.textContent).toBe('Sample archival ledger');
    expect(caption?.className).toContain('visually-hidden');
  });

  it('supports visible captions and explicit ariaLabelledBy binding', async () => {
    const container = await mount(
      <div>
        <h2 id="ledger-title">Archive Ledger</h2>
        <AccessibleTable ariaLabelledBy="ledger-title" caption="Detailed view" captionVisible>
          <tbody>
            <tr>
              <td>Entry</td>
            </tr>
          </tbody>
        </AccessibleTable>
      </div>
    );

    const region = container.querySelector<HTMLDivElement>('[role="region"]');
    const table = container.querySelector<HTMLTableElement>('table');
    const caption = table?.querySelector('caption');

    expect(region?.getAttribute('aria-labelledby')).toBe('ledger-title');
    expect(table?.getAttribute('aria-labelledby')).toBe('ledger-title');
    expect(caption?.className).not.toContain('visually-hidden');
  });

  it('adds explicit ARIA table roles in stacked mode including Fragment rows and rowheaders', async () => {
    const container = await mount(
      <AccessibleTable caption="Stacked responsive table" stacked>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Value</th>
          </tr>
        </thead>
        <tbody>
          <Fragment key="pair">
            <tr>
              <th scope="row">Birth date</th>
              <td>1880-06-10</td>
            </tr>
            <tr>
              <td colSpan={2}>Detail note</td>
            </tr>
          </Fragment>
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>1</td>
          </tr>
        </tfoot>
      </AccessibleTable>
    );

    const table = container.querySelector('table');
    expect(table?.getAttribute('role')).toBe('table');
    expect(container.querySelectorAll('[role="rowgroup"]').length).toBe(3);
    expect(container.querySelectorAll('[role="row"]').length).toBe(4);
    expect(container.querySelectorAll('[role="columnheader"]').length).toBe(2);
    expect(container.querySelectorAll('[role="rowheader"]').length).toBe(2);
    expect(container.querySelectorAll('[role="cell"]').length).toBe(3);
  });

  it('passes through non-element, custom component, and colgroup children untouched in stacked mode', async () => {
    const container = await mount(
      <AccessibleTable caption="Edge case table" stacked>
        <colgroup>
          <col />
        </colgroup>
        {false}
        <tbody>
          <CustomRow />
        </tbody>
      </AccessibleTable>
    );

    expect(container.querySelector('colgroup')).not.toBeNull();
    expect(container.querySelector('tbody')?.getAttribute('role')).toBe('rowgroup');
    expect(container.querySelector('td')?.textContent).toBe('Custom');
  });
});

describe('Nine audited tables expose programmatic accessible names', () => {
  it('names all three tables in SystemDiagnosticsTables via aria-labelledby', async () => {
    const report: AdminDiagnosticsReport = {
      generated_at: '2026-12-10T00:00:00Z',
      versions: {
        core_version: '0.156.0',
        server_version: '0.156.0',
        worker_version: '0.156.0',
        build_commit_sha: 'abc1234',
        build_timestamp: '2026-12-10T00:00:00Z',
        schema_migration_level: '0013_latest.sql',
      },
      runtime: {
        platform: 'cloudflare-workers',
        node_version: null,
        workers_compatibility_date: '2026-08-06',
        adapters: {
          repository: 'd1',
          bundle_cache: 'r2',
          media_store: 'r2',
          email_sender: 'cloudflare-email',
          auth_provider_configured: true,
          auth_provider_id: 'google',
          pronunciation_generator: 'none',
          pronunciation_lexicon_store: 'd1',
        },
      },
      config: {
        mode: 'private',
        read_only_demo: false,
        auth_methods: {
          google_oauth: true,
          magic_link: true,
          invite_links: true,
          agent_tokens: true,
        },
        observability: {
          enabled: true,
          server_timing: true,
          security_telemetry: true,
          web_analytics: false,
        },
        wiki: {
          allow_talk: true,
          allow_watchlists: false,
          max_upload_bytes: 15_728_640,
        },
        privacy: {
          living_cutoff_years: 101,
          private_mode_shows_birth_year: true,
          strip_living_portraits: true,
          strip_living_residence_spans: true,
          mark_gedcom_living_confidential: true,
        },
      },
      archive: {
        head_revision_id: 9,
        bundle_cache_status: 'hit',
        counts: {
          people_deceased: 10,
          people_living: 2,
          events: 8,
          places: 3,
          sources: 4,
          media: 2,
          narratives: 1,
        },
      },
      health_checks: [{ name: 'repository', status: 'pass', latency_ms: 4.2, detail: 'Connected' }],
      plugins: [
        {
          id: 'open-finance',
          name: 'Open Finance',
          version: '0.156.0',
          surface: 'server',
          status: 'active',
          route_count: 2,
          hooks: ['onInit'],
          detail: null,
        },
      ],
      recent_errors: [
        {
          timestamp: '2026-12-10T00:00:00Z',
          route: '/api/v1/revisions',
          status: 500,
          error_code: 'INTERNAL',
        },
      ],
    };

    const container = await mount(
      <SystemDiagnosticsTables
        report={report}
        mergedPlugins={report.plugins}
        keyedRecentErrors={buildKeyedRecentErrors(report.recent_errors)}
        markdownBundle="# Diagnostics"
      />
    );

    const tables = Array.from(container.querySelectorAll('table'));
    expect(tables).toHaveLength(3);
    expect(tables.map((t) => resolveTableAccessibleName(t, container))).toEqual([
      'Live Health Checks',
      'Installed Plugins (1)',
      'Recent Errors (1)',
    ]);
  });

  it('names MembersSection, InvitesSection, AgentTokensSection, and SiteUpdatesCheckpointsCard tables', async () => {
    const users: UserRecord[] = [
      {
        email: 'steward@example.org',
        display_name: 'Sidney Jones',
        role: 'admin',
        added_by: 'system',
        added_at: '2026-01-01T00:00:00Z',
        last_login_at: '2026-06-01T00:00:00Z',
      },
    ];
    const invites: InviteRecord[] = [
      {
        token: 'inv_synthetic_1234567890',
        label: 'Reunion cousins',
        created_by: 'steward@example.org',
        created_at: '2026-01-01T00:00:00Z',
        expires_at: '2026-12-31T00:00:00Z',
        revoked_at: null,
        uses: 2,
        last_used_at: null,
      },
    ];
    const tokens: PublicAgentTokenRecord[] = [
      {
        token_id: 'tok_synthetic_1234567890',
        label: 'Nightly Backup',
        scope: 'read_backup',
        created_by: 'steward@example.org',
        created_at: '2026-01-01T00:00:00Z',
        revoked_at: null,
      },
    ];
    const updates: AdminSiteUpdatesResponse = {
      current_version: '0.156.0',
      deployment_mode: 'live_server',
      supports_live_apply: true,
      github_writeback_required: false,
      release_feed_origin: 'https://api.github.com',
      last_checked_at: '2026-12-10T00:00:00Z',
      available_release: null,
      policy: {
        mode: 'manual',
        channel: 'stable',
        auto_backup_before_update: true,
        auto_rollback_on_health_failure: true,
        maintenance_window_utc: '03:00',
        updated_at: '2026-01-01T00:00:00Z',
        updated_by: 'steward@example.org',
      },
      preflight_checks: [],
      recent_runs: [],
      pending_migrations: [],
      checkpoints: [
        {
          checkpoint_id: 'chk_synthetic_001',
          created_at: '2026-01-01T00:00:00Z',
          created_by: 'steward@example.org',
          from_version: '0.155.0',
          target_version: '0.156.0',
          head_revision_id: 42,
          entity_count: 100,
          schema_migration_level: '0013_latest.sql',
          backup_ref: 'r2://backups/chk_001.json',
          d1_bookmark: null,
          note: null,
        },
      ],
    };

    const container = await mount(
      <div>
        <MembersSection
          users={users}
          adminCount={1}
          currentAdminEmail="steward@example.org"
          busyKey={null}
          pendingConfirm={null}
          onSetPendingConfirm={() => {}}
          onToggleRole={async () => {}}
        />
        <InvitesSection
          invites={invites}
          inviteLabel=""
          inviteDays="14"
          createdInviteUrl={null}
          busyKey={null}
          copiedKey={null}
          pendingConfirm={null}
          onInviteLabelChange={() => {}}
          onInviteDaysChange={() => {}}
          onCreateInvite={async () => {}}
          onDismissCreatedInvite={() => {}}
          onCopyText={() => {}}
          onSetPendingConfirm={() => {}}
          onRevokeInvite={async () => {}}
        />
        <AgentTokensSection
          tokens={tokens}
          tokenLabel=""
          tokenScope="read_backup"
          revealedSecret={null}
          copiedSecret={false}
          busyKey={null}
          pendingConfirm={null}
          onTokenLabelChange={() => {}}
          onTokenScopeChange={() => {}}
          onCreateToken={async () => {}}
          onCopySecret={() => {}}
          onDismissSecret={() => {}}
          onSetPendingConfirm={() => {}}
          onRevokeToken={async () => {}}
        />
        <SiteUpdatesCheckpointsCard
          updates={updates}
          busyAction={null}
          copiedIdKey={null}
          pendingRollbackId="chk_synthetic_001"
          restoreDataSnapshot={false}
          onCopyIdentifier={() => {}}
          onStartRollback={() => {}}
          onCancelRollback={() => {}}
          onRestoreDataSnapshotChange={() => {}}
          onConfirmRollback={async () => {}}
        />
      </div>
    );

    const tables = Array.from(container.querySelectorAll('table'));
    expect(tables).toHaveLength(4);
    expect(tables.map((t) => resolveTableAccessibleName(t, container))).toEqual([
      'Enrolled Family Members',
      'Family Invite Links',
      'Scoped AI Agent & Backup Tokens',
      'Safety Checkpoints & Rollback',
    ]);
    // Verify Fragment-wrapped rollback confirmation row preserves ARIA row/cell roles
    const checkpointTable = tables[3];
    expect(checkpointTable?.querySelectorAll('[role="row"]').length).toBe(3);
  });

  it('names EvidenceMediaGrid table and RevisionDiffView table with visually hidden captions', async () => {
    const media: MediaItem[] = [
      {
        id: 'med_1',
        kind: 'portrait',
        file: 'media/portrait.jpg',
        caption: 'Sidney Jones studio portrait',
        date_edtf: '1890',
        person_id: 'per_1',
        person_name: 'Sidney Jones',
        person_slug: 'sidney-jones',
      },
    ];

    const container = await mount(
      <MemoryRouter>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={TEST_BUNDLE}>
          <EvidenceMediaGrid
            displayedMedia={media}
            totalFilteredCount={1}
            viewMode="table"
            onLoadMoreMedia={() => {}}
            onOpenMediaItem={() => {}}
          />
          <RevisionDiffView
            before={{ full_name: 'Sidney Jones', birth_edtf: '1855' }}
            after={{ full_name: 'Sidney A. Jones', birth_edtf: '1855-03-14' }}
            beforeLabel="Before"
            afterLabel="After"
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const tables = Array.from(container.querySelectorAll('table'));
    expect(tables).toHaveLength(2);
    expect(resolveTableAccessibleName(tables[0]!, container)).toBe('Archival photographs and document scans');
    expect(resolveTableAccessibleName(tables[1]!, container)).toBe(
      'Field differences between Before and After'
    );

    const diffTable = tables[1]!;
    expect(diffTable.getAttribute('role')).toBe('table');
    expect(diffTable.querySelector('thead')?.getAttribute('role')).toBe('rowgroup');
    expect(diffTable.querySelector('tbody')?.getAttribute('role')).toBe('rowgroup');
    expect(diffTable.querySelectorAll('[role="columnheader"]').length).toBe(3);
    expect(diffTable.querySelectorAll('[role="rowheader"]').length).toBe(2);
    expect(diffTable.querySelectorAll('[role="cell"]').length).toBe(4);
  });

  it('keeps WikiPanels.module.css diff thead visually hidden via clip-path instead of display: none', () => {
    const cssPath = path.resolve(import.meta.dirname, 'wiki/WikiPanels.module.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    const containerBlock = css.slice(css.indexOf('@container (max-width: 560px)'));
    const mediaBlock = css.slice(css.indexOf('@media (max-width: 640px)'));

    expect(containerBlock).not.toMatch(/\.wiki-diff-table\s+thead\s*\{[^}]*display\s*:\s*none/i);
    expect(mediaBlock).not.toMatch(/\.wiki-diff-table\s+thead\s*\{[^}]*display\s*:\s*none/i);
    expect(containerBlock).toMatch(/\.wiki-diff-table\s+thead\s*\{[^}]*clip-path\s*:\s*inset\(50%\)/i);
    expect(mediaBlock).toMatch(/\.wiki-diff-table\s+thead\s*\{[^}]*clip-path\s*:\s*inset\(50%\)/i);
  });
});

describe('RecentChanges standalone vs batched heading hierarchy', () => {
  const sampleRev: RevisionRecord = {
    revision_id: asRevisionId(10),
    batch_id: null,
    entity_type: 'person',
    entity_id: 'per_sidney',
    parent_revision_id: null,
    reverted_revision_id: null,
    action: 'update',
    summary: 'Updated birth date from census record',
    author_type: 'human',
    author_id: 'alex@example.com',
    author_name: 'Alex Garcia',
    created_at: '2026-12-01T10:00:00Z',
    has_primary_source: true,
    before_json: { birth_edtf: '1855' },
    after_json: { birth_edtf: '1855-03-14' },
  };

  it('renders h2 for standalone revisions and h3 for batched revisions', async () => {
    const container = await mount(
      <MemoryRouter>
        <div data-testid="standalone">
          <RevisionMainColumn
            rev={sampleRev}
            standalone
            headline="Updated Sidney Jones"
            headlineHref="/person/sidney-jones"
            showReviewStamp={false}
            canClearDirectReview={false}
            busyKey={null}
          />
        </div>
        <div data-testid="batched">
          <RevisionMainColumn
            rev={sampleRev}
            standalone={false}
            headline="Updated Sidney Jones"
            headlineHref="/person/sidney-jones"
            showReviewStamp={false}
            canClearDirectReview={false}
            busyKey={null}
          />
        </div>
      </MemoryRouter>
    );

    const standaloneRoot = container.querySelector('[data-testid="standalone"]');
    const batchedRoot = container.querySelector('[data-testid="batched"]');

    expect(standaloneRoot?.querySelector('h2')?.textContent).toBe('Updated Sidney Jones');
    expect(standaloneRoot?.querySelector('h3')).toBeNull();
    expect(batchedRoot?.querySelector('h3')?.textContent).toBe('Updated Sidney Jones');
    expect(batchedRoot?.querySelector('h2')).toBeNull();
  });
});

describe('Open Finance repeated controls expose unique Label-in-Name accessible names', () => {
  it('disambiguates repeated controls in OpenFinancePlatformsFieldset and CostItemDraftCard', async () => {
    const container = await mount(
      <div>
        <OpenFinancePlatformsFieldset
          idPrefix="of-test"
          platforms={[
            {
              platform: 'github_sponsors',
              urlOrHandle: 'https://github.com/sponsors/alder',
              label: 'Sponsor on GitHub',
              description: '',
              enabled: true,
            },
            {
              platform: 'ko_fi',
              urlOrHandle: 'https://ko-fi.com/alder',
              label: 'Support on Ko-fi',
              description: '',
              enabled: true,
            },
          ]}
          primaryPlatform="github_sponsors"
          availablePlatformsToAdd={[]}
          platformToAdd="open_collective"
          fieldErrors={{}}
          onSelectPrimary={() => {}}
          onUpdatePlatform={() => {}}
          onMovePlatform={() => {}}
          onRemovePlatform={() => {}}
          onSelectPlatformToAdd={() => {}}
          onAddPlatform={() => {}}
        />
        <OpenFinanceCostItemsFieldset
          idPrefix="of-test"
          costItems={[
            {
              id: 'cost-1',
              label: 'Cloudflare Workers',
              category: 'hosting',
              cadence: 'monthly',
              amountText: '5.00',
              vendor: 'Cloudflare',
              notes: '',
              receiptUrl: '',
              incurredDate: '',
              active: true,
            },
            {
              id: 'cost-2',
              label: 'Domain Renewal',
              category: 'domain',
              cadence: 'annual',
              amountText: '12.00',
              vendor: 'Registrar',
              notes: '',
              receiptUrl: '',
              incurredDate: '',
              active: true,
            },
          ]}
          currency="USD"
          previewTotals={{
            recurring_monthly_direct_cents: 500,
            recurring_annual_direct_cents: 1200,
            monthly_operating_cents: 600,
            annual_operating_cents: 7200,
            one_time_cents: 0,
            first_year_total_cents: 7200,
            active_item_count: 2,
          }}
          fieldErrors={{}}
          onUpdateCostItem={() => {}}
          onRemoveCostItem={() => {}}
          onAddCostItem={() => {}}
        />
      </div>
    );

    const expectedPlatformControls: Array<[string, string]> = [
      ['Primary CTA', 'GitHub Sponsors'],
      ['Enabled', 'GitHub Sponsors'],
      ['Move Up', 'GitHub Sponsors'],
      ['Move Down', 'GitHub Sponsors'],
      ['Remove', 'GitHub Sponsors'],
      ['Primary CTA', 'Ko-fi'],
      ['Enabled', 'Ko-fi'],
      ['Move Up', 'Ko-fi'],
      ['Move Down', 'Ko-fi'],
      ['Remove', 'Ko-fi'],
    ];

    for (const [visibleLabel, contextName] of expectedPlatformControls) {
      const expected = buildAccessibleName(visibleLabel, contextName);
      expect(hasVisibleLabelInName(visibleLabel, expected)).toBe(true);
      const matches = container.querySelectorAll(`[aria-label="${expected}"]`);
      expect(matches).toHaveLength(1);
    }

    const expectedCostControls: Array<[string, string]> = [
      ['Active', 'Cloudflare Workers'],
      ['Remove Item', 'Cloudflare Workers'],
      ['Active', 'Domain Renewal'],
      ['Remove Item', 'Domain Renewal'],
    ];

    for (const [visibleLabel, contextName] of expectedCostControls) {
      const expected = buildAccessibleName(visibleLabel, contextName);
      expect(hasVisibleLabelInName(visibleLabel, expected)).toBe(true);
      const matches = container.querySelectorAll(`[aria-label="${expected}"]`);
      expect(matches).toHaveLength(1);
    }
  });
});

describe('CheckStatusBadge and BackendSetupChecklist accessibility', () => {
  it('renders decorative glyphs with aria-hidden="true" and explicit Pass/Warning/Fail labels', async () => {
    const container = await mount(
      <div>
        <CheckStatusBadge status="pass" />
        <CheckStatusBadge status="warn" />
        <CheckStatusBadge status="fail" />
        <CheckStatusBadge status="pass" label="Ready" />
      </div>
    );

    const badges = Array.from(container.querySelectorAll(':scope > div > span'));
    expect(badges).toHaveLength(4);

    const expected: Array<[string, string]> = [
      ['✓', 'Pass'],
      ['!', 'Warning'],
      ['✕', 'Fail'],
      ['✓', 'Ready'],
    ];
    badges.forEach((badge, idx) => {
      const [glyph, label] = expected[idx]!;
      const hiddenGlyph = badge.querySelector('[aria-hidden="true"]');
      expect(hiddenGlyph?.textContent).toBe(glyph);
      const textSpan = badge.querySelector('span:not([aria-hidden="true"])');
      expect(textSpan?.textContent).toBe(label);
    });
  });

  it('uses CheckStatusBadge for pass, warn, and fail checks in BackendSetupChecklist', async () => {
    const setup: BookBackendSetupReport = {
      backendId: 'github-actions',
      backendKind: 'github-actions',
      ready: false,
      summary: '1 failure and 1 warning detected.',
      checkedAt: '2026-12-10T00:00:00Z',
      checks: [
        { id: 'wf', label: 'Workflow YAML', status: 'pass', detail: 'Present' },
        { id: 'ver', label: 'Version sync', status: 'warn', detail: 'Drift detected' },
        { id: 'tok', label: 'CI token', status: 'fail', detail: 'Missing secret' },
      ],
    };

    const client: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => {
        throw new Error('unused');
      }),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getBackendSetup: vi.fn(async () => setup),
    };

    const container = await mount(
      <BookPublishingProvider client={client}>
        <BookPublishingBackendSection idPrefix="bp-a11y" />
      </BookPublishingProvider>
    );

    const checks: Array<[string, string, string]> = [
      ['wf', '✓', 'Pass'],
      ['ver', '!', 'Warning'],
      ['tok', '✕', 'Fail'],
    ];

    for (const [id, glyph, statusText] of checks) {
      const li = container.querySelector(`[data-testid="bp-setup-check-${id}"]`);
      expect(li).not.toBeNull();
      expect(li?.querySelector('[aria-hidden="true"]')?.textContent).toBe(glyph);
      expect(li?.textContent).toContain(statusText);
    }
  });
});
