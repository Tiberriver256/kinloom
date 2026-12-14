import { type BookPublishedChapterOutlineEntry, isSafeSameOriginRelativePath } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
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
import type { BookPdfReaderSelection } from './BookPdfReaderModal.js';
import styles from './BookPublishing.module.css';

export interface PrebuiltBookEditionsSectionProps {
  readonly prebuilt: UiBookPrebuiltResponse;
  readonly archiveTitle?: string | undefined;
  readonly onReadPdf?: ((selection: BookPdfReaderSelection) => void) | undefined;
}

interface VolumeArtifactGroup {
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly interior?: UiBookPrebuiltArtifact;
  readonly cover?: UiBookPrebuiltArtifact;
  readonly epub?: UiBookPrebuiltArtifact;
}

const ROMAN_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'] as const;

function toVolumeNumeral(volumeNumber: number): string {
  return ROMAN_NUMERALS[volumeNumber - 1] ?? String(volumeNumber);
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

const BookCoverMat: React.FC<{
  readonly coverPreviewUrl?: string | undefined;
  readonly title: string;
  readonly editionLabel: string;
  readonly volumeNumber: number;
  readonly format: UiBookDownloadFormat;
  readonly pageCount?: number | undefined;
}> = ({ coverPreviewUrl, title, editionLabel, volumeNumber, format, pageCount }) => {
  const [imageFailed, setImageFailed] = useState(false);
  const safeUrl =
    !imageFailed && isSafeSameOriginRelativePath(coverPreviewUrl) ? coverPreviewUrl.trim() : null;
  const matClass =
    format === 'landscape-pdf' ? 'bp-cover-mat bp-cover-mat-landscape' : 'bp-cover-mat bp-cover-mat-portrait';

  return (
    <div className={cx(styles, 'bp-cover-column')}>
      <div className={cx(styles, matClass)} data-testid={`member-prebuilt-cover-${format}-v${volumeNumber}`}>
        {safeUrl ? (
          <img
            src={safeUrl}
            alt={`${title} cover preview`}
            className={cx(styles, 'bp-cover-img')}
            loading="lazy"
            onError={() => {
              setImageFailed(true);
            }}
          />
        ) : (
          <div className={cx(styles, 'bp-cover-typographic')} data-testid="member-prebuilt-cover-fallback">
            <span className={cx(styles, 'bp-cover-kicker')}>Archival Monograph</span>
            <div className={cx(styles, 'bp-cover-title-block')}>
              <span className={cx(styles, 'bp-cover-title')}>{title}</span>
              <span className={cx(styles, 'bp-cover-rule')} aria-hidden="true" />
              <span className={cx(styles, 'bp-cover-edition')}>{editionLabel}</span>
            </div>
            <span className={cx(styles, 'bp-cover-vol')}>Vol. {toVolumeNumeral(volumeNumber)}</span>
          </div>
        )}
      </div>
      {pageCount !== undefined && <p className={cx(styles, 'bp-cover-pages')}>{pageCount} pages</p>}
    </div>
  );
};

const BookChapterOutline: React.FC<{
  readonly chapters: readonly BookPublishedChapterOutlineEntry[];
}> = ({ chapters }) => {
  if (chapters.length === 0) {
    return null;
  }
  return (
    <details className={cx(styles, 'bp-chapters-details')} open data-testid="member-prebuilt-chapters">
      <summary className={cx(styles, 'bp-chapters-summary')}>Chapters ({chapters.length})</summary>
      <ol className={cx(styles, 'bp-chapters-list')}>
        {chapters.map((ch, idx) => (
          <li key={`${ch.title}-${ch.startPage ?? 'unpaged'}`} className={cx(styles, 'bp-chapters-item')}>
            <span>
              {idx + 1}. {ch.title}
              {ch.startPage !== undefined ? ` (p. ${ch.startPage})` : ''}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
};

const PrebuiltPdfEditionCard: React.FC<{
  readonly vol: VolumeArtifactGroup;
  readonly formatId: 'portrait-pdf' | 'landscape-pdf';
  readonly formatLabel: string;
  readonly formatDescription: string;
  readonly editionLabel: string;
  readonly archiveTitle?: string | undefined;
  readonly onReadPdf?: ((selection: BookPdfReaderSelection) => void) | undefined;
}> = ({ vol, formatId, formatLabel, formatDescription, editionLabel, archiveTitle, onReadPdf }) => {
  const coverPreviewUrl = vol.cover?.coverPreviewUrl ?? vol.interior?.coverPreviewUrl;
  const chapters = vol.interior?.chapterSummaries ?? vol.cover?.chapterSummaries ?? [];
  const coverTitle = archiveTitle || vol.volumeTitle;

  const openInteriorReader = (): void => {
    if (!vol.interior || !onReadPdf) {
      return;
    }
    onReadPdf({
      url: vol.interior.downloadUrl,
      filename: vol.interior.filename,
      title: vol.volumeTitle,
      subtitle:
        vol.interior.pageCount !== undefined
          ? `${formatLabel} · ${vol.interior.pageCount} pages`
          : formatLabel,
    });
  };

  const openCoverReader = (): void => {
    if (!vol.cover || !onReadPdf) {
      return;
    }
    onReadPdf({
      url: vol.cover.downloadUrl,
      filename: vol.cover.filename,
      title: `${vol.volumeTitle} — Wraparound Cover`,
      subtitle: formatLabel,
    });
  };

  return (
    <article
      className={cx(styles, 'bp-showcase-card')}
      data-testid={`member-prebuilt-card-${formatId}-v${vol.volumeNumber}`}
    >
      <BookCoverMat
        coverPreviewUrl={coverPreviewUrl}
        title={coverTitle}
        editionLabel={editionLabel}
        volumeNumber={vol.volumeNumber}
        format={formatId}
        pageCount={vol.interior?.pageCount}
      />

      <div className={cx(styles, 'bp-showcase-details')}>
        <div>
          {vol.totalVolumes > 1 && (
            <span className={cx(styles, 'bp-kpi-label')}>
              Volume {vol.volumeNumber} of {vol.totalVolumes}
            </span>
          )}
          <h3 className={cx(styles, 'bp-showcase-title')}>{vol.volumeTitle}</h3>
          <p className={cx(styles, 'bp-showcase-desc')}>{formatDescription}</p>
        </div>

        <BookChapterOutline chapters={chapters} />

        <div className={cx(styles, 'bp-actions-row')}>
          {vol.interior && onReadPdf && (
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-primary')}
              data-testid={`member-prebuilt-read-${vol.interior.artifactId}`}
              onClick={openInteriorReader}
            >
              Read in browser
            </button>
          )}
          {vol.interior && (
            <a
              href={vol.interior.downloadUrl}
              download={vol.interior.filename}
              className={cx(wikiChromeStyles, onReadPdf ? 'wiki-btn-secondary' : 'wiki-btn-primary')}
              data-testid={`member-prebuilt-download-${vol.interior.artifactId}`}
            >
              Download Interior ({formatBookByteSize(vol.interior.byteLength)})
            </a>
          )}
          {vol.cover && onReadPdf && (
            <button
              type="button"
              className={cx(styles, 'bp-subtle-btn')}
              data-testid={`member-prebuilt-read-${vol.cover.artifactId}`}
              onClick={openCoverReader}
            >
              Preview Cover
            </button>
          )}
          {vol.cover && (
            <a
              href={vol.cover.downloadUrl}
              download={vol.cover.filename}
              className={cx(styles, 'bp-subtle-link')}
              data-testid={`member-prebuilt-download-${vol.cover.artifactId}`}
            >
              Download Cover ({formatBookByteSize(vol.cover.byteLength)})
            </a>
          )}
        </div>
      </div>
    </article>
  );
};

const PrebuiltEpubEditionRow: React.FC<{
  readonly vol: VolumeArtifactGroup;
  readonly formatDescription: string;
  readonly archiveTitle?: string | undefined;
}> = ({ vol, formatDescription, archiveTitle }) => {
  const epub = vol.epub;
  if (!epub) {
    return null;
  }
  const thumbTitle = archiveTitle || vol.volumeTitle;

  return (
    <article
      className={cx(styles, 'bp-epub-card')}
      data-testid={`member-prebuilt-card-epub-v${vol.volumeNumber}`}
    >
      <div className={cx(styles, 'bp-epub-info')}>
        <div className={cx(styles, 'bp-epub-thumb')} aria-hidden="true">
          <span className={cx(styles, 'bp-epub-thumb-title')}>{thumbTitle}</span>
          <span className={cx(styles, 'bp-epub-thumb-rule')} />
          <span className={cx(styles, 'bp-epub-thumb-tag')}>EPUB</span>
        </div>
        <div className={cx(styles, 'bp-epub-copy')}>
          <h3 className={cx(styles, 'bp-epub-title')}>{vol.volumeTitle} — Reflowable Edition</h3>
          <p className={cx(styles, 'bp-epub-desc')}>{formatDescription}</p>
        </div>
      </div>
      <div className={cx(styles, 'bp-epub-action')}>
        <a
          href={epub.downloadUrl}
          download={epub.filename}
          className={cx(wikiChromeStyles, 'wiki-btn-primary')}
          data-testid={`member-prebuilt-download-${epub.artifactId}`}
        >
          Download Kindle EPUB ({formatBookByteSize(epub.byteLength)})
        </a>
      </div>
    </article>
  );
};

/**
 * Read-only member showcase surface for pre-built Typst/EPUB editions stored in R2.
 * Members can preview cover art, inspect chapter outlines, read PDFs inline in the browser,
 * or download any pre-built volume or format directly, with zero member-triggered build controls.
 */
export const PrebuiltBookEditionsSection: React.FC<PrebuiltBookEditionsSectionProps> = ({
  prebuilt,
  archiveTitle,
  onReadPdf,
}) => {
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

  const editionLabel =
    manifest.edition === 'private' ? 'Private Family Edition' : 'Living relatives redacted';

  return (
    <div data-testid="member-book-prebuilt-section" className={cx(styles, 'bp-showcase-root')}>
      <div className={cx(styles, 'bp-kpi-grid')}>
        <div className={cx(styles, 'bp-kpi-card bp-status-card')}>
          <div>
            <span className={cx(styles, 'bp-kpi-label')}>Edition Status</span>
            <span className={cx(styles, 'bp-kpi-value')} data-testid="member-prebuilt-sync-status">
              {prebuilt.isUpToDate ? 'Up to Date' : 'Update Scheduled'}
            </span>
          </div>
          <span className={cx(styles, 'bp-kpi-meta')}>
            Published {formatBookTimestampLabel(manifest.publishedAt)} · #
            {formatShortHash(manifest.contentHash)}
          </span>
        </div>
        <div className={cx(styles, 'bp-kpi-card bp-status-card')}>
          <div>
            <span className={cx(styles, 'bp-kpi-label')}>Archive Coverage</span>
            <span className={cx(styles, 'bp-kpi-value')}>
              {manifest.totalPeople} {manifest.totalPeople === 1 ? 'Ancestor' : 'Ancestors'}
            </span>
          </div>
          <span className={cx(styles, 'bp-kpi-meta')}>
            {manifest.totalVolumes} {manifest.totalVolumes === 1 ? 'volume' : 'volumes'} · {editionLabel}
          </span>
        </div>
      </div>

      {UI_BOOK_DOWNLOAD_FORMATS.map((fmt) => {
        const groups = groupFormatArtifacts(manifest.artifacts, fmt.id);
        if (groups.length === 0) {
          return null;
        }
        return (
          <section
            key={fmt.id}
            className={cx(styles, 'bp-format-section')}
            aria-labelledby={`member-prebuilt-heading-${fmt.id}`}
            data-testid={`member-prebuilt-format-${fmt.id}`}
          >
            <h2 id={`member-prebuilt-heading-${fmt.id}`} className={cx(styles, 'bp-format-heading')}>
              {fmt.label}
            </h2>
            <div className={cx(styles, 'bp-format-cards')}>
              {groups.map((vol) =>
                fmt.id === 'epub' ? (
                  <PrebuiltEpubEditionRow
                    key={`${fmt.id}-v${vol.volumeNumber}`}
                    vol={vol}
                    formatDescription={fmt.description}
                    archiveTitle={archiveTitle}
                  />
                ) : (
                  <PrebuiltPdfEditionCard
                    key={`${fmt.id}-v${vol.volumeNumber}`}
                    vol={vol}
                    formatId={fmt.id}
                    formatLabel={fmt.label}
                    formatDescription={fmt.description}
                    editionLabel={editionLabel}
                    archiveTitle={archiveTitle}
                    onReadPdf={onReadPdf}
                  />
                )
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
};
