import type { AdminDiagnosticsReport } from '@kinloom/core';
import type React from 'react';
import type { mergePluginDiagnostics } from '../../lib/adminDiagnostics.js';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import { formatHealthCheckStatus, formatPluginRuntimeStatus } from './adminCopy.js';
import { formatTabularIsoDate } from './adminHelpers.js';
import diagStyles from './SystemDiagnosticsSection.module.css';

type MergedPluginDiagnostic = ReturnType<typeof mergePluginDiagnostics>[number];

function formatLatencyLabel(ms: number): string {
  const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  return `${safe.toFixed(1)}\u00A0ms`;
}

export interface KeyedRecentError {
  readonly key: string;
  readonly item: AdminDiagnosticsReport['recent_errors'][number];
}

export function buildKeyedRecentErrors(
  recentErrors: AdminDiagnosticsReport['recent_errors']
): readonly KeyedRecentError[] {
  const seen = new Map<string, number>();
  return recentErrors.map((item) => {
    const baseKey = `${item.timestamp}:${item.route}:${item.status}:${item.error_code}`;
    const count = (seen.get(baseKey) ?? 0) + 1;
    seen.set(baseKey, count);
    return { key: `${baseKey}#${count}`, item };
  });
}

export interface SystemDiagnosticsTablesProps {
  readonly report: AdminDiagnosticsReport;
  readonly mergedPlugins: readonly MergedPluginDiagnostic[];
  readonly keyedRecentErrors: readonly KeyedRecentError[];
  readonly markdownBundle: string;
}

export const SystemDiagnosticsTables: React.FC<SystemDiagnosticsTablesProps> = ({
  report,
  mergedPlugins,
  keyedRecentErrors,
  markdownBundle,
}) => (
  <>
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
                  <span className={cx(diagStyles, `diag-status-pill is-${check.status}`)}>
                    {formatHealthCheckStatus(check.status)}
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
                  <td data-label="ID" className={cx(diagStyles, 'diag-mono diag-nowrap')} translate="no">
                    {plugin.id}
                  </td>
                  <td data-label="Surface" className={cx(diagStyles, 'diag-mono diag-nowrap')} translate="no">
                    {plugin.surface}
                  </td>
                  <td data-label="Version" className={cx(diagStyles, 'diag-mono diag-nowrap')} translate="no">
                    {plugin.version}
                  </td>
                  <td data-label="Status">
                    <span className={cx(diagStyles, `diag-status-pill is-${plugin.status}`)}>
                      {formatPluginRuntimeStatus(plugin.status)}
                    </span>
                  </td>
                  <td data-label="Routes" className={cx(diagStyles, 'diag-table-num')} translate="no">
                    {plugin.route_count}
                  </td>
                  <td
                    data-label="Hooks & Detail"
                    className={joinClasses(cx(diagStyles, 'diag-mono'), cx(diagStyles, 'diag-detail-col'))}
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
                  <td data-label="HTTP Status" className={cx(diagStyles, 'diag-table-num')} translate="no">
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
);
