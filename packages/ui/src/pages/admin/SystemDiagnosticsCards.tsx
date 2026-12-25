import type { AdminDiagnosticsReport } from '@kinloom/core';
import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import {
  type ClientEnvironmentSnapshot,
  formatBytesCompact,
  type GitHubBugReportLinkResult,
  parseClientUserAgent,
} from '../../lib/adminDiagnostics.js';
import { cx, joinClasses } from '../../lib/cx.js';
import type { KinloomUiPlugin } from '../../plugins/types.js';
import { KINLOOM_UI_VERSION } from '../../version.js';
import { formatTabularIsoDate, middleTruncateIdentifier } from './adminHelpers.js';
import diagStyles from './SystemDiagnosticsSection.module.css';

export type CopyFeedbackState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export function collectClientEnvironment(): ClientEnvironmentSnapshot {
  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const { browser, os } = parseClientUserAgent(userAgent);
  const width = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 0;
  const height =
    typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 0;
  const dpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
      ? Math.round(window.devicePixelRatio * 100) / 100
      : 1;

  return {
    ui_version: KINLOOM_UI_VERSION,
    browser_summary: browser,
    os_summary: os,
    viewport: `${width}x${height}`,
    device_pixel_ratio: dpr,
    origin_mode: 'omitted',
  };
}

export function summarizeUiPluginHooks(plugin: KinloomUiPlugin): string[] {
  const hooks: string[] = [];
  if (plugin.provider) {
    hooks.push('provider');
  }
  if (plugin.slots) {
    for (const [slotName, renderer] of Object.entries(plugin.slots)) {
      if (renderer) {
        hooks.push(`slot:${slotName}`);
      }
    }
  }
  if (plugin.mediaRenderers && plugin.mediaRenderers.length > 0) {
    hooks.push('mediaRenderers');
  }
  if (plugin.entityEditForms && Object.keys(plugin.entityEditForms).length > 0) {
    hooks.push('entityEditForms');
  }
  if (plugin.entityCreateForms && Object.keys(plugin.entityCreateForms).length > 0) {
    hooks.push('entityCreateForms');
  }
  return hooks;
}

function getCopyStatusClass(kind: CopyFeedbackState['kind']): string {
  if (kind === 'success') {
    return 'diag-copy-status is-visible is-success';
  }
  if (kind === 'error') {
    return 'diag-copy-status is-visible is-error';
  }
  return 'diag-copy-status';
}

export interface SystemDiagnosticsActionsProps {
  readonly report: AdminDiagnosticsReport | null;
  readonly loading: boolean;
  readonly copyFeedback: CopyFeedbackState;
  readonly bugReportLink: GitHubBugReportLinkResult | null;
  readonly onCopyMarkdown: () => Promise<void>;
  readonly onRefresh: () => Promise<void>;
}

export const SystemDiagnosticsActions: React.FC<SystemDiagnosticsActionsProps> = ({
  report,
  loading,
  copyFeedback,
  bugReportLink,
  onCopyMarkdown,
  onRefresh,
}) => {
  const isCopied = copyFeedback.kind === 'success';
  return (
    <div className={cx(diagStyles, 'diag-actions')}>
      <span className={cx(diagStyles, 'diag-copy-wrap')}>
        <button
          type="button"
          className={joinClasses(
            cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm'),
            cx(diagStyles, 'diag-copy-btn')
          )}
          disabled={!report}
          data-copied={isCopied ? '' : undefined}
          data-failed={copyFeedback.kind === 'error' ? '' : undefined}
          onClick={() => {
            void onCopyMarkdown();
          }}
        >
          <svg
            className={cx(diagStyles, 'diag-copy-icon')}
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={isCopied ? '1.8' : '1.5'}
            aria-hidden="true"
          >
            {isCopied ? (
              <path d="M3.5 8.5 6.5 11.5 12.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <>
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M10.5 5.5V3.5A1 1 0 0 0 9.5 2.5h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
              </>
            )}
          </svg>
          <span>Copy Diagnostics for GitHub Issue</span>
        </button>
        <span role="status" className={cx(diagStyles, getCopyStatusClass(copyFeedback.kind))}>
          {copyFeedback.kind === 'idle' ? '' : copyFeedback.message}
        </span>
      </span>
      {bugReportLink && (
        <a
          href={bugReportLink.url}
          target="_blank"
          rel="noopener noreferrer"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        >
          Open GitHub Bug Report
        </a>
      )}
      <button
        type="button"
        className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
        disabled={loading}
        onClick={() => {
          void onRefresh();
        }}
      >
        {loading ? 'Refreshing…' : 'Refresh Diagnostics'}
      </button>
    </div>
  );
};

const VersionsProvenanceCard: React.FC<{
  readonly report: AdminDiagnosticsReport;
  readonly clientEnv: ClientEnvironmentSnapshot;
  readonly copiedSha: boolean;
  readonly onCopyCommitSha: (sha: string) => void;
}> = ({ report, clientEnv, copiedSha, onCopyCommitSha }) => {
  const commitSha = report.versions.build_commit_sha;
  const copyShaLabel = copiedSha ? 'Copied' : 'Copy';
  const buildTimestamp = report.versions.build_timestamp
    ? formatTabularIsoDate(report.versions.build_timestamp, false)
    : 'n/a';
  const migrationLevel = report.versions.schema_migration_level
    ? middleTruncateIdentifier(report.versions.schema_migration_level, 14, 10)
    : 'n/a';

  return (
    <div className={cx(diagStyles, 'diag-card')}>
      <div className={cx(diagStyles, 'diag-card-head')}>
        <h3 className={cx(diagStyles, 'diag-card-title')}>Versions &amp; Build Provenance</h3>
        <a href="#admin-changelogs" className={cx(diagStyles, 'diag-changelog-link')}>
          View changelogs →
        </a>
      </div>
      <dl className={cx(diagStyles, 'diag-dl')}>
        <dt>UI version</dt>
        <dd translate="no">{clientEnv.ui_version}</dd>
        <dt>Server version</dt>
        <dd translate="no">{report.versions.server_version}</dd>
        <dt>Core version</dt>
        <dd translate="no">{report.versions.core_version}</dd>
        <dt>Worker version</dt>
        <dd translate="no">{report.versions.worker_version ?? 'n/a'}</dd>
        <dt>Build commit</dt>
        <dd translate="no" title={commitSha ?? undefined}>
          {commitSha ? (
            <span className={cx(diagStyles, 'diag-dd-copy-row')}>
              <span>{middleTruncateIdentifier(commitSha, 10, 6)}</span>
              <button
                type="button"
                className={cx(diagStyles, 'diag-inline-copy')}
                aria-label={buildAccessibleName(copyShaLabel, 'full build commit SHA')}
                onClick={() => {
                  onCopyCommitSha(commitSha);
                }}
              >
                {copyShaLabel}
              </button>
            </span>
          ) : (
            'n/a'
          )}
        </dd>
        <dt>Build timestamp</dt>
        <dd translate="no">{buildTimestamp}</dd>
        <dt>Schema migration</dt>
        <dd translate="no" title={report.versions.schema_migration_level ?? undefined}>
          {migrationLevel}
        </dd>
      </dl>
    </div>
  );
};

const RuntimeBackendsCard: React.FC<{ readonly report: AdminDiagnosticsReport }> = ({ report }) => {
  const oauthLabel = report.runtime.adapters.auth_provider_configured
    ? (report.runtime.adapters.auth_provider_id ?? 'configured')
    : 'not configured';
  return (
    <div className={cx(diagStyles, 'diag-card')}>
      <h3 className={cx(diagStyles, 'diag-card-title')}>Runtime &amp; Storage Backends</h3>
      <dl className={cx(diagStyles, 'diag-dl')}>
        <dt>Platform</dt>
        <dd translate="no">{report.runtime.platform}</dd>
        <dt>Node version</dt>
        <dd translate="no">{report.runtime.node_version ?? 'n/a'}</dd>
        <dt>Compat date</dt>
        <dd translate="no">{report.runtime.workers_compatibility_date ?? 'n/a'}</dd>
        <dt>Repository</dt>
        <dd translate="no">{report.runtime.adapters.repository}</dd>
        <dt>Bundle cache</dt>
        <dd translate="no">{report.runtime.adapters.bundle_cache}</dd>
        <dt>Media store</dt>
        <dd translate="no">{report.runtime.adapters.media_store}</dd>
        <dt>Email sender</dt>
        <dd translate="no">{report.runtime.adapters.email_sender}</dd>
        <dt>OAuth provider</dt>
        <dd translate="no">{oauthLabel}</dd>
        <dt>Pronunciation TTS</dt>
        <dd translate="no">{report.runtime.adapters.pronunciation_generator}</dd>
        <dt>Lexicon store</dt>
        <dd translate="no">{report.runtime.adapters.pronunciation_lexicon_store}</dd>
      </dl>
    </div>
  );
};

function enabledLabel(flag: boolean): string {
  return flag ? 'enabled' : 'disabled';
}

const ConfigFlagsCard: React.FC<{ readonly report: AdminDiagnosticsReport }> = ({ report }) => (
  <div className={cx(diagStyles, 'diag-card')}>
    <h3 className={cx(diagStyles, 'diag-card-title')}>Redacted Configuration Flags</h3>
    <dl className={cx(diagStyles, 'diag-dl')}>
      <dt>Archive mode</dt>
      <dd>{report.config.mode}</dd>
      <dt>Read-only demo</dt>
      <dd>{enabledLabel(report.config.read_only_demo)}</dd>
      <dt>Google OAuth</dt>
      <dd>{enabledLabel(report.config.auth_methods.google_oauth)}</dd>
      <dt>Observability</dt>
      <dd>{enabledLabel(report.config.observability.enabled)}</dd>
      <dt>Server-Timing</dt>
      <dd>{enabledLabel(report.config.observability.server_timing)}</dd>
      <dt>Security telemetry</dt>
      <dd>{enabledLabel(report.config.observability.security_telemetry)}</dd>
      <dt>Web Analytics</dt>
      <dd>{enabledLabel(report.config.observability.web_analytics)}</dd>
      <dt>Living cutoff</dt>
      <dd>{`${report.config.privacy.living_cutoff_years}\u00A0years`}</dd>
      <dt>Max upload</dt>
      <dd translate="no">{formatBytesCompact(report.config.wiki.max_upload_bytes).replace(' ', '\u00A0')}</dd>
    </dl>
  </div>
);

const ArchiveCountsCard: React.FC<{ readonly report: AdminDiagnosticsReport }> = ({ report }) => (
  <div className={cx(diagStyles, 'diag-card')}>
    <h3 className={cx(diagStyles, 'diag-card-title')}>Archive Counts (Aggregate Only)</h3>
    <dl className={cx(diagStyles, 'diag-dl')}>
      <dt>Head revision</dt>
      <dd translate="no">r{report.archive.head_revision_id}</dd>
      <dt>Bundle cache</dt>
      <dd translate="no">{report.archive.bundle_cache_status}</dd>
      <dt>People (deceased)</dt>
      <dd translate="no">{report.archive.counts.people_deceased.toLocaleString('en-US')}</dd>
      <dt>People (living)</dt>
      <dd translate="no">{report.archive.counts.people_living.toLocaleString('en-US')}</dd>
      <dt>Events</dt>
      <dd translate="no">{report.archive.counts.events.toLocaleString('en-US')}</dd>
      <dt>Places</dt>
      <dd translate="no">{report.archive.counts.places.toLocaleString('en-US')}</dd>
      <dt>Sources</dt>
      <dd translate="no">{report.archive.counts.sources.toLocaleString('en-US')}</dd>
      <dt>Media</dt>
      <dd translate="no">{report.archive.counts.media.toLocaleString('en-US')}</dd>
      <dt>Narratives</dt>
      <dd translate="no">{report.archive.counts.narratives.toLocaleString('en-US')}</dd>
    </dl>
  </div>
);

export interface SystemDiagnosticsSummaryCardsProps {
  readonly report: AdminDiagnosticsReport;
  readonly clientEnv: ClientEnvironmentSnapshot;
  readonly copiedSha: boolean;
  readonly onCopyCommitSha: (sha: string) => void;
}

export const SystemDiagnosticsSummaryCards: React.FC<SystemDiagnosticsSummaryCardsProps> = ({
  report,
  clientEnv,
  copiedSha,
  onCopyCommitSha,
}) => (
  <div className={cx(diagStyles, 'diag-grid')}>
    <VersionsProvenanceCard
      report={report}
      clientEnv={clientEnv}
      copiedSha={copiedSha}
      onCopyCommitSha={onCopyCommitSha}
    />
    <RuntimeBackendsCard report={report} />
    <ConfigFlagsCard report={report} />
    <ArchiveCountsCard report={report} />
  </div>
);
