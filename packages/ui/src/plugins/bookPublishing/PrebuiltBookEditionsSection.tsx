import type React from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import {
  formatShortHash,
  type UiBookPrebuiltArtifact,
  type UiBookPrebuiltResponse,
} from '../../lib/bookBackendModel.js';
import {
  formatBookByteSize,
  formatBookTimestampLabel,
  UI_BOOK_DOWNLOAD_FORMATS,
  type UiBookDownloadFormat,
} from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';

export interface PrebuiltBookEditionsSectionProps {
  readonly prebuilt: UiBookPrebuiltResponse;
}

interface VolumeArtifactGroup {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly interior?: UiBookPrebuiltArtifact;
  readonly cover?: UiBookPrebuiltArtifact;
  readonly epub?: UiBookPrebuiltArtifact;
}

function groupFormatArtifacts(
  artifacts: readonly UiBookPrebuiltArtifact[],
  format: UiBookDownloadFormat
): VolumeArtifactGroup[] {
  const matching = artifacts.filter((a) => a.format === format);
  const byVol = new Map<number, VolumeArtifactGroup>();
  for (const item of matching) {
    const existing = byVol.get(item.volumeNumber) ?? {
      volumeNumber: item.volumeNumber,
      totalVolumes: item.totalVolumes,
      volumeTitle: item.volumeTitle,
    };
    byVol.set(item.volumeNumber, {
      ...existing,
      ...(item.kind === 'interior' ? { interior: item } : {}),
      ...(item.kind === 'cover' ? { cover: item } : {}),
      ...(item.kind === 'epub' ? { epub: item } : {}),
    });
  }
  return [...byVol.values()].sort((a, b) => a.volumeNumber - b.volumeNumber);
}

/**
 * Read-only member download surface for pre-built Typst/EPUB editions stored in R2.
 * Members can download any pre-built volume or format directly, with zero member-triggered
 * build or rebuild controls (builds are scheduled automatically or triggered by Site Admins).
 */
export const PrebuiltBookEditionsSection: React.FC<PrebuiltBookEditionsSectionProps> = ({ prebuilt }) => {
  const manifest = prebuilt.manifest;

  if (!manifest || manifest.artifacts.length === 0) {
    return (
      <div
        className={cx(wikiPanelStyles, 'wiki-status-banner')}
        role="status"
        data-testid="member-book-prebuilt-pending"
      >
        <p>
          Pre-built family book editions have not been published yet. Editions are built automatically on
          schedule when archive content changes, or a site administrator can trigger a build in Site
          Administration.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="member-book-prebuilt-section">
      <div className={cx(styles, 'bp-kpi-grid')}>
        <div className={cx(styles, 'bp-kpi-card')}>
          <span className={cx(styles, 'bp-kpi-label')}>Edition Status</span>
          <span className={cx(styles, 'bp-kpi-value')} data-testid="member-prebuilt-sync-status">
            {prebuilt.isUpToDate ? 'Up to Date' : 'Update Scheduled'}
          </span>
          <span className={cx(styles, 'bp-kpi-meta')}>
            Published {formatBookTimestampLabel(manifest.publishedAt)} · #
            {formatShortHash(manifest.contentHash)}
          </span>
        </div>
        <div className={cx(styles, 'bp-kpi-card')}>
          <span className={cx(styles, 'bp-kpi-label')}>Archive Coverage</span>
          <span className={cx(styles, 'bp-kpi-value')}>
            {manifest.totalPeople} {manifest.totalPeople === 1 ? 'Ancestor' : 'Ancestors'}
          </span>
          <span className={cx(styles, 'bp-kpi-meta')}>
            {manifest.totalVolumes} {manifest.totalVolumes === 1 ? 'volume' : 'volumes'} · Living relatives
            redacted
          </span>
        </div>
      </div>

      {UI_BOOK_DOWNLOAD_FORMATS.map((fmt) => {
        const groups = groupFormatArtifacts(manifest.artifacts, fmt.id);
        if (groups.length === 0) {
          return null;
        }
        return (
          <fieldset
            key={fmt.id}
            className={cx(styles, 'bp-fieldset')}
            data-testid={`member-prebuilt-format-${fmt.id}`}
          >
            <legend className={cx(styles, 'bp-legend')}>{fmt.label}</legend>
            <p className={cx(styles, 'bp-subtitle')}>{fmt.description}</p>
            <div className={cx(styles, 'bp-grid')}>
              {groups.map((vol) => (
                <div
                  key={`${fmt.id}-v${vol.volumeNumber}`}
                  className={cx(styles, 'bp-kpi-card')}
                  data-testid={`member-prebuilt-card-${fmt.id}-v${vol.volumeNumber}`}
                >
                  <span className={cx(styles, 'bp-kpi-label')}>
                    {vol.totalVolumes > 1
                      ? `Volume ${vol.volumeNumber} of ${vol.totalVolumes}`
                      : fmt.shortLabel}
                  </span>
                  <span className={cx(styles, 'bp-kpi-value')}>{vol.volumeTitle}</span>
                  {vol.interior?.pageCount !== undefined && (
                    <span className={cx(styles, 'bp-kpi-meta')}>{vol.interior.pageCount} pages</span>
                  )}
                  <div className={cx(styles, 'bp-actions-row')}>
                    {vol.interior && (
                      <a
                        href={vol.interior.downloadUrl}
                        download={vol.interior.filename}
                        className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                        data-testid={`member-prebuilt-download-${vol.interior.artifactId}`}
                      >
                        Download Interior ({formatBookByteSize(vol.interior.byteLength)})
                      </a>
                    )}
                    {vol.cover && (
                      <a
                        href={vol.cover.downloadUrl}
                        download={vol.cover.filename}
                        className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                        data-testid={`member-prebuilt-download-${vol.cover.artifactId}`}
                      >
                        Download Cover ({formatBookByteSize(vol.cover.byteLength)})
                      </a>
                    )}
                    {vol.epub && (
                      <a
                        href={vol.epub.downloadUrl}
                        download={vol.epub.filename}
                        className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                        data-testid={`member-prebuilt-download-${vol.epub.artifactId}`}
                      >
                        Download Kindle EPUB ({formatBookByteSize(vol.epub.byteLength)})
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
};
