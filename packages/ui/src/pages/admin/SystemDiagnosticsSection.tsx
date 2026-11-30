import type { AdminDiagnosticsReport } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../../components/shareHelpers.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import {
  buildGitHubBugReportUrl,
  type ClientEnvironmentSnapshot,
  formatBytesCompact,
  formatDiagnosticsMarkdown,
  mergePluginDiagnostics,
  parseClientUserAgent,
  type UiPluginDiagnosticInput,
} from '../../lib/adminDiagnostics.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import type { KinloomUiPlugin } from '../../plugins/types.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import { KINLOOM_UI_VERSION } from '../../version.js';
import { formatTabularIsoDate, middleTruncateIdentifier } from './adminHelpers.js';
import diagStyles from './SystemDiagnosticsSection.module.css';

export interface SystemDiagnosticsSectionProps {
  readonly report: AdminDiagnosticsReport | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly maxIssueUrlLength?: number;
}

type CopyFeedbackState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

function collectClientEnvironment(): ClientEnvironmentSnapshot {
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

function summarizeUiPluginHooks(plugin: KinloomUiPlugin): string[] {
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

function formatLatencyLabel(ms: number): string {
  const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  return `${safe.toFixed(1)}\u00A0ms`;
}

export const SystemDiagnosticsSection: React.FC<SystemDiagnosticsSectionProps> = ({
  report,
  loading,
  error,
  supported,
  onRefresh,
  maxIssueUrlLength,
}) => {
  const { plugins: uiPlugins } = useKinloomPlugins();
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedbackState>({ kind: 'idle' });
  const [copiedSha, setCopiedSha] = useState<boolean>(false);
  const lastAnnouncementRef = useRef<string>('');
  const resetTimerRef = useRef<number | null>(null);
  const shaTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (typeof window !== 'undefined') {
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current);
          resetTimerRef.current = null;
        }
        if (shaTimerRef.current !== null) {
          window.clearTimeout(shaTimerRef.current);
          shaTimerRef.current = null;
        }
      }
    };
  }, []);

  const clientEnv = useMemo<ClientEnvironmentSnapshot>(() => collectClientEnvironment(), []);

  const uiPluginInputs = useMemo<readonly UiPluginDiagnosticInput[]>(
    () =>
      uiPlugins.map((plugin) => ({
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        status: plugin.status,
        routeCount: plugin.routes?.length ?? 0,
        hooks: summarizeUiPluginHooks(plugin),
      })),
    [uiPlugins]
  );

  const mergedPlugins = useMemo(
    () => mergePluginDiagnostics(report?.plugins ?? [], uiPluginInputs),
    [report, uiPluginInputs]
  );

  const keyedRecentErrors = useMemo(() => {
    const seen = new Map<string, number>();
    return (report?.recent_errors ?? []).map((item) => {
      const baseKey = `${item.timestamp}:${item.route}:${item.status}:${item.error_code}`;
      const count = (seen.get(baseKey) ?? 0) + 1;
      seen.set(baseKey, count);
      return { key: `${baseKey}#${count}`, item };
    });
  }, [report]);

  const markdownBundle = useMemo(
    () =>
      report
        ? formatDiagnosticsMarkdown({
            report,
            client: clientEnv,
            mergedPlugins,
          })
        : '',
    [report, clientEnv, mergedPlugins]
  );

  const bugReportLink = useMemo(
    () =>
      report
        ? buildGitHubBugReportUrl({
            report,
            client: clientEnv,
            markdown: markdownBundle,
            maxUrlLength: maxIssueUrlLength,
          })
        : null,
    [report, clientEnv, markdownBundle, maxIssueUrlLength]
  );

  const announceCopy = (ok: boolean): void => {
    if (!mountedRef.current) {
      return;
    }
    if (resetTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(resetTimerRef.current);
    }
    const baseMessage = ok ? 'Copied' : 'Copy failed';
    // Append a no-break space on repeated identical announcements so VoiceOver announces repeat clicks.
    const message = lastAnnouncementRef.current === baseMessage ? `${baseMessage}\u00A0` : baseMessage;
    lastAnnouncementRef.current = message;
    setCopyFeedback(ok ? { kind: 'success', message } : { kind: 'error', message });
    if (typeof window !== 'undefined') {
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        if (mountedRef.current) {
          setCopyFeedback({ kind: 'idle' });
        }
      }, 2500);
    }
  };

  const handleCopyMarkdown = async (): Promise<void> => {
    if (!markdownBundle) {
      return;
    }
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) {
      announceCopy(false);
      return;
    }
    try {
      await clipboard.writeText(markdownBundle);
      announceCopy(true);
    } catch {
      announceCopy(false);
    }
  };

  const handleCopyCommitSha = (sha: string): void => {
    void copyToClipboard(sha).then((ok) => {
      if (!mountedRef.current || !ok) {
        return;
      }
      setCopiedSha(true);
      if (typeof window !== 'undefined') {
        if (shaTimerRef.current !== null) {
          window.clearTimeout(shaTimerRef.current);
        }
        shaTimerRef.current = window.setTimeout(() => {
          shaTimerRef.current = null;
          if (mountedRef.current) {
            setCopiedSha(false);
          }
        }, 2000);
      }
    });
  };

  const isCopied = copyFeedback.kind === 'success';

  return (
    <section
      id="diagnostics"
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(diagStyles, 'diag-section'))}
      aria-labelledby="admin-system-diagnostics-heading"
      data-testid="admin-system-diagnostics"
    >
      <div className={cx(diagStyles, 'diag-header')}>
        <div className={cx(diagStyles, 'diag-header-copy')}>
          <h2 id="admin-system-diagnostics-heading" className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Core Application Settings &amp; Diagnostics
          </h2>
          <p className={cx(diagStyles, 'diag-subtitle')}>
            Strictly redacted runtime versions, storage health, configuration flags, and installed plugins for
            troubleshooting and GitHub bug reports. Zero secrets, tokens, emails, or living-person records are
            included.
          </p>
        </div>
        {supported && (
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
                  void handleCopyMarkdown();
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
              <span
                role="status"
                className={cx(
                  diagStyles,
                  copyFeedback.kind === 'success'
                    ? 'diag-copy-status is-visible is-success'
                    : copyFeedback.kind === 'error'
                      ? 'diag-copy-status is-visible is-error'
                      : 'diag-copy-status'
                )}
              >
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
        )}
      </div>

      {!supported && (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          System diagnostics endpoint is not provided by the active admin data source.
        </p>
      )}

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>Could not load system diagnostics: {error}</p>
        </div>
      )}

      {supported && loading && !report && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading system diagnostics…</p>
      )}

      {bugReportLink && !bugReportLink.diagnosticsIncludedInUrl && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} role="note">
          <p>
            The diagnostics bundle is too long to pre-fill in the GitHub URL. Click{' '}
            <strong>Copy Diagnostics for GitHub Issue</strong> first, then paste it into the GitHub issue
            form.
          </p>
        </div>
      )}

      {report && (
        <>
          <div className={cx(diagStyles, 'diag-grid')}>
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
                <dd translate="no" title={report.versions.build_commit_sha ?? undefined}>
                  {report.versions.build_commit_sha ? (
                    <span className={cx(diagStyles, 'diag-dd-copy-row')}>
                      <span>{middleTruncateIdentifier(report.versions.build_commit_sha, 10, 6)}</span>
                      <button
                        type="button"
                        className={cx(diagStyles, 'diag-inline-copy')}
                        aria-label="Copy full build commit SHA"
                        onClick={() => {
                          if (report.versions.build_commit_sha) {
                            handleCopyCommitSha(report.versions.build_commit_sha);
                          }
                        }}
                      >
                        {copiedSha ? 'Copied' : 'Copy'}
                      </button>
                    </span>
                  ) : (
                    'n/a'
                  )}
                </dd>
                <dt>Build timestamp</dt>
                <dd translate="no">
                  {report.versions.build_timestamp
                    ? formatTabularIsoDate(report.versions.build_timestamp, false)
                    : 'n/a'}
                </dd>
                <dt>Schema migration</dt>
                <dd translate="no" title={report.versions.schema_migration_level ?? undefined}>
                  {report.versions.schema_migration_level
                    ? middleTruncateIdentifier(report.versions.schema_migration_level, 14, 10)
                    : 'n/a'}
                </dd>
              </dl>
            </div>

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
                <dd translate="no">
                  {report.runtime.adapters.auth_provider_configured
                    ? (report.runtime.adapters.auth_provider_id ?? 'configured')
                    : 'not configured'}
                </dd>
                <dt>Pronunciation TTS</dt>
                <dd translate="no">{report.runtime.adapters.pronunciation_generator}</dd>
                <dt>Lexicon store</dt>
                <dd translate="no">{report.runtime.adapters.pronunciation_lexicon_store}</dd>
              </dl>
            </div>

            <div className={cx(diagStyles, 'diag-card')}>
              <h3 className={cx(diagStyles, 'diag-card-title')}>Redacted Configuration Flags</h3>
              <dl className={cx(diagStyles, 'diag-dl')}>
                <dt>Archive mode</dt>
                <dd>{report.config.mode}</dd>
                <dt>Read-only demo</dt>
                <dd>{report.config.read_only_demo ? 'enabled' : 'disabled'}</dd>
                <dt>Google OAuth</dt>
                <dd>{report.config.auth_methods.google_oauth ? 'enabled' : 'disabled'}</dd>
                <dt>Observability</dt>
                <dd>{report.config.observability.enabled ? 'enabled' : 'disabled'}</dd>
                <dt>Server-Timing</dt>
                <dd>{report.config.observability.server_timing ? 'enabled' : 'disabled'}</dd>
                <dt>Security telemetry</dt>
                <dd>{report.config.observability.security_telemetry ? 'enabled' : 'disabled'}</dd>
                <dt>Web Analytics</dt>
                <dd>{report.config.observability.web_analytics ? 'enabled' : 'disabled'}</dd>
                <dt>Living cutoff</dt>
                <dd>{`${report.config.privacy.living_cutoff_years}\u00A0years`}</dd>
                <dt>Max upload</dt>
                <dd translate="no">
                  {formatBytesCompact(report.config.wiki.max_upload_bytes).replace(' ', '\u00A0')}
                </dd>
              </dl>
            </div>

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
          </div>

          <div className={cx(diagStyles, 'diag-subsection')}>
            <h3 id="diag-health-heading" className={cx(diagStyles, 'diag-subsection-title')}>
              Live Health Checks
            </h3>
            <div
              // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
              tabIndex={0}
              role="region"
              aria-labelledby="diag-health-heading"
              className={cx(diagStyles, 'diag-table-wrapper')}
            >
              <table className={cx(diagStyles, 'diag-table')}>
                <thead>
                  <tr>
                    <th scope="col">Check</th>
                    <th scope="col">Status</th>
                    <th scope="col" className={cx(diagStyles, 'diag-table-num')}>
                      Latency
                    </th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {report.health_checks.map((check) => (
                    <tr key={check.name}>
                      <th scope="row" className={cx(diagStyles, 'diag-mono diag-nowrap')} translate="no">
                        {check.name}
                      </th>
                      <td data-label="Status">
                        <span
                          className={cx(diagStyles, `diag-status-pill is-${check.status}`)}
                          translate="no"
                        >
                          {check.status}
                        </span>
                      </td>
                      <td data-label="Latency" className={cx(diagStyles, 'diag-table-num')} translate="no">
                        {formatLatencyLabel(check.latency_ms)}
                      </td>
                      <td data-label="Detail">{check.detail ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className={cx(diagStyles, 'diag-subsection')}>
            <h3 id="diag-plugins-heading" className={cx(diagStyles, 'diag-subsection-title')}>
              Installed Plugins ({mergedPlugins.length})
            </h3>
            {mergedPlugins.length === 0 ? (
              <p className={cx(controlStyles, 'empty-ring-note')}>
                No server or UI plugins are currently registered.
              </p>
            ) : (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
                tabIndex={0}
                role="region"
                aria-labelledby="diag-plugins-heading"
                className={cx(diagStyles, 'diag-table-wrapper')}
              >
                <table className={cx(diagStyles, 'diag-table')}>
                  <thead>
                    <tr>
                      <th scope="col">Plugin</th>
                      <th scope="col">ID</th>
                      <th scope="col">Surface</th>
                      <th scope="col">Version</th>
                      <th scope="col">Status</th>
                      <th scope="col" className={cx(diagStyles, 'diag-table-num')}>
                        Routes
                      </th>
                      <th scope="col">Hooks &amp; Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mergedPlugins.map((plugin) => (
                      <tr key={`${plugin.surface}:${plugin.id}`}>
                        <th scope="row" className={cx(diagStyles, 'diag-nowrap')}>
                          {plugin.name}
                        </th>
                        <td
                          data-label="ID"
                          className={cx(diagStyles, 'diag-mono diag-nowrap')}
                          translate="no"
                        >
                          {plugin.id}
                        </td>
                        <td
                          data-label="Surface"
                          className={cx(diagStyles, 'diag-mono diag-nowrap')}
                          translate="no"
                        >
                          {plugin.surface}
                        </td>
                        <td
                          data-label="Version"
                          className={cx(diagStyles, 'diag-mono diag-nowrap')}
                          translate="no"
                        >
                          {plugin.version}
                        </td>
                        <td data-label="Status">
                          <span
                            className={cx(diagStyles, `diag-status-pill is-${plugin.status}`)}
                            translate="no"
                          >
                            {plugin.status}
                          </span>
                        </td>
                        <td data-label="Routes" className={cx(diagStyles, 'diag-table-num')} translate="no">
                          {plugin.route_count}
                        </td>
                        <td
                          data-label="Hooks & Detail"
                          className={joinClasses(
                            cx(diagStyles, 'diag-mono'),
                            cx(diagStyles, 'diag-detail-col')
                          )}
                        >
                          {plugin.hooks.length > 0 ? plugin.hooks.join(', ') : 'none'}
                          {plugin.detail ? ` · ${plugin.detail}` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={cx(diagStyles, 'diag-subsection')}>
            <h3 id="diag-errors-heading" className={cx(diagStyles, 'diag-subsection-title')}>
              Recent Errors ({report.recent_errors.length})
            </h3>
            {report.recent_errors.length === 0 ? (
              <p className={cx(controlStyles, 'empty-ring-note')}>
                No server errors recorded in this runtime process.
              </p>
            ) : (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard-scrollable responsive table region per WCAG
                tabIndex={0}
                role="region"
                aria-labelledby="diag-errors-heading"
                className={cx(diagStyles, 'diag-table-wrapper')}
              >
                <table className={cx(diagStyles, 'diag-table')}>
                  <thead>
                    <tr>
                      <th scope="col">Timestamp</th>
                      <th scope="col">Route Template</th>
                      <th scope="col" className={cx(diagStyles, 'diag-table-num')}>
                        HTTP Status
                      </th>
                      <th scope="col">Error Code</th>
                    </tr>
                  </thead>
                  <tbody>
                    {keyedRecentErrors.map(({ key, item }) => (
                      <tr key={key}>
                        <th scope="row" className={cx(diagStyles, 'diag-mono diag-nowrap')} translate="no">
                          <time dateTime={item.timestamp} title={item.timestamp}>
                            {formatTabularIsoDate(item.timestamp, true)}
                          </time>
                        </th>
                        <td
                          data-label="Route Template"
                          className={cx(diagStyles, 'diag-mono diag-nowrap')}
                          translate="no"
                        >
                          {item.route}
                        </td>
                        <td
                          data-label="HTTP Status"
                          className={cx(diagStyles, 'diag-table-num')}
                          translate="no"
                        >
                          {item.status}
                        </td>
                        <td
                          data-label="Error Code"
                          className={cx(diagStyles, 'diag-mono diag-nowrap')}
                          translate="no"
                        >
                          {item.error_code}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <details className={cx(diagStyles, 'diag-preview')}>
            <summary>Preview Redacted GitHub Diagnostics Markdown</summary>
            <pre translate="no">
              <code>{markdownBundle}</code>
            </pre>
          </details>
        </>
      )}
    </section>
  );
};
