import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { cx } from '../lib/cx.js';
import { buildMediaDownloadHref, sanitizeAudioFilenameStem } from '../lib/narrativeAudioDownload.js';
import audioPluginStyles from '../plugins/narrativeAudioPlugin.module.css';
import controlStyles from '../styles/Controls.module.css';
import { ArchivalImage, resolveAssetUrl } from './Atoms.js';
import mediaGalleryStyles from './MediaGallery.module.css';

export function supportsInlinePdfViewer(): boolean {
  return !(typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === false);
}

const PdfDownloadIcon: React.FC = () => (
  <svg
    className={cx(audioPluginStyles, 'narrative-audio-download-icon')}
    width="14"
    height="14"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M8 2.5v7.5" />
    <path d="M4.75 7.25 8 10.5l3.25-3.25" />
    <path d="M2.75 13h10.5" />
  </svg>
);

export interface ArchivalPdfViewerProps {
  readonly media: MediaItem;
  readonly src: string;
  readonly effectiveBase: string | undefined;
  readonly imageAlt: string;
  readonly variant: 'preview' | 'full';
  readonly className: string | undefined;
}

const PdfActionLinks: React.FC<{
  readonly src: string;
  readonly downloadHref: string;
  readonly pdfFilename: string;
  readonly openLinkClass: string;
}> = ({ src, downloadHref, pdfFilename, openLinkClass }) => (
  <>
    <a
      href={src}
      target="_blank"
      rel="noreferrer"
      className={openLinkClass}
      data-testid="media-player-pdf-open-link"
    >
      Open PDF in new tab ↗
    </a>
    {downloadHref && (
      <a
        href={downloadHref}
        download={pdfFilename}
        className={cx(controlStyles, 'cta-btn-secondary')}
        data-testid="media-player-pdf-download-link"
      >
        <PdfDownloadIcon />
        <span>Download PDF</span>
      </a>
    )}
  </>
);

const PdfFallbackCard: React.FC<{
  readonly media: MediaItem;
  readonly src: string;
  readonly thumbSrc: string | undefined;
  readonly imageAlt: string;
  readonly downloadHref: string;
  readonly pdfFilename: string;
  readonly className: string | undefined;
}> = ({ media, src, thumbSrc, imageAlt, downloadHref, pdfFilename, className }) => (
  <div
    className={cx(mediaGalleryStyles, className ?? 'media-player-shell media-player-pdf')}
    data-testid="media-player-pdf-fallback"
  >
    <div className={cx(mediaGalleryStyles, 'media-player-pdf-card')}>
      {thumbSrc ? (
        <div className={cx(mediaGalleryStyles, 'media-player-pdf-card-thumb')}>
          <ArchivalImage
            src={thumbSrc}
            alt={imageAlt}
            loading="eager"
            frameStyle={{ width: '100%' }}
            fallbackCaption={media.caption}
            className={cx(mediaGalleryStyles, 'media-player-pdf-thumb-img')}
          />
        </div>
      ) : (
        <div className={cx(mediaGalleryStyles, 'media-player-pdf-badge')} aria-hidden="true">
          <span className={cx(mediaGalleryStyles, 'media-audio-glyph')}>PDF</span>
          <span className={cx(mediaGalleryStyles, 'media-audio-label')}>Archival Document</span>
        </div>
      )}
      {media.caption && <p className={cx(mediaGalleryStyles, 'media-player-pdf-caption')}>{media.caption}</p>}
      <p className={cx(mediaGalleryStyles, 'media-player-pdf-note')}>
        Inline PDF preview is unavailable in this browser. Open or download the document to read it.
      </p>
      <div className={cx(mediaGalleryStyles, 'media-player-pdf-actions')}>
        <PdfActionLinks
          src={src}
          downloadHref={downloadHref}
          pdfFilename={pdfFilename}
          openLinkClass={cx(controlStyles, 'cta-btn-primary')}
        />
      </div>
    </div>
  </div>
);

export const ArchivalPdfViewer: React.FC<ArchivalPdfViewerProps> = ({
  media,
  src,
  effectiveBase,
  imageAlt,
  variant,
  className,
}) => {
  if (variant === 'preview') {
    return (
      <div className={cx(mediaGalleryStyles, className ?? 'media-player-preview media-player-pdf-preview')}>
        <span className={cx(mediaGalleryStyles, 'media-audio-glyph')} aria-hidden="true">
          PDF
        </span>
        <span className={cx(mediaGalleryStyles, 'media-audio-label')}>Archival Document</span>
      </div>
    );
  }

  const pdfStem =
    sanitizeAudioFilenameStem(media.caption) || sanitizeAudioFilenameStem(media.id) || 'document';
  const pdfFilename = `${pdfStem}.pdf`;
  const downloadHref = buildMediaDownloadHref(src, pdfFilename);
  const documentTitle = media.caption || 'Archival PDF document';

  if (!supportsInlinePdfViewer()) {
    const thumbSrc = media.thumb_file ? resolveAssetUrl(media.thumb_file, effectiveBase) : undefined;
    return (
      <PdfFallbackCard
        media={media}
        src={src}
        thumbSrc={thumbSrc}
        imageAlt={imageAlt}
        downloadHref={downloadHref}
        pdfFilename={pdfFilename}
        className={className}
      />
    );
  }

  return (
    <div className={cx(mediaGalleryStyles, className ?? 'media-player-shell media-player-pdf')}>
      <object
        data={src}
        type="application/pdf"
        aria-label={documentTitle}
        className={cx(mediaGalleryStyles, 'media-player-pdf-frame')}
      >
        <p className={cx(mediaGalleryStyles, 'media-player-pdf-note')}>
          Inline PDF preview is unavailable in this browser. Open or download the document below to read it.
        </p>
      </object>
      <div className={cx(mediaGalleryStyles, 'media-player-meta')}>
        <PdfActionLinks
          src={src}
          downloadHref={downloadHref}
          pdfFilename={pdfFilename}
          openLinkClass={cx(controlStyles, 'cta-btn-secondary')}
        />
      </div>
    </div>
  );
};
