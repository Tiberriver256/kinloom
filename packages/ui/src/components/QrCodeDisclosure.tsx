import {
  generateQrCodeMatrix,
  QR_DEFAULT_QUIET_ZONE_MODULES,
  QR_MAX_UTF8_BYTES,
  type QrCodeMatrix,
  renderQrCodeSvg,
} from '@kinloom/core';
import type React from 'react';
import { useId, useMemo, useState } from 'react';
import { cx } from '../lib/cx.js';
import styles from './QrCodeDisclosure.module.css';

const TEXT_ENCODER = new TextEncoder();
const QR_DARK_COLOR = '#1B2A4A';
const QR_LIGHT_COLOR = '#FFFFFF';
const QR_PNG_TARGET_PX = 512;
const QR_PNG_MIN_MODULE_PX = 6;

type EncodedQrResult =
  | {
      readonly status: 'ready';
      readonly matrix: QrCodeMatrix;
      readonly totalModules: number;
      readonly pathData: string;
    }
  | { readonly status: 'too-long' }
  | { readonly status: 'empty' };

function buildQrPathData(matrix: QrCodeMatrix, quietZone: number): string {
  const segments: string[] = [];
  for (let r = 0; r < matrix.size; r += 1) {
    let c = 0;
    while (c < matrix.size) {
      if ((matrix.modules[r * matrix.size + c] ?? 0) === 1) {
        const startCol = c;
        while (c < matrix.size && (matrix.modules[r * matrix.size + c] ?? 0) === 1) {
          c += 1;
        }
        const runWidth = c - startCol;
        segments.push(`M${startCol + quietZone} ${r + quietZone}h${runWidth}v1h-${runWidth}Z`);
      } else {
        c += 1;
      }
    }
  }
  return segments.join('');
}

function encodeQrUrl(url: string): EncodedQrResult {
  const trimmed = url.trim();
  if (trimmed.length === 0) {
    return { status: 'empty' };
  }
  if (TEXT_ENCODER.encode(trimmed).length > QR_MAX_UTF8_BYTES) {
    return { status: 'too-long' };
  }
  try {
    const matrix = generateQrCodeMatrix(trimmed);
    const totalModules = matrix.size + QR_DEFAULT_QUIET_ZONE_MODULES * 2;
    const pathData = buildQrPathData(matrix, QR_DEFAULT_QUIET_ZONE_MODULES);
    return { status: 'ready', matrix, totalModules, pathData };
  } catch (err) {
    if (err instanceof RangeError) {
      return { status: 'too-long' };
    }
    throw err;
  }
}

function renderQrMatrixToCanvas(matrix: QrCodeMatrix, quietZone: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const totalModules = matrix.size + quietZone * 2;
  const scale = Math.max(QR_PNG_MIN_MODULE_PX, Math.ceil(QR_PNG_TARGET_PX / totalModules));
  const dimension = totalModules * scale;

  const canvas = document.createElement('canvas');
  canvas.width = dimension;
  canvas.height = dimension;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }

  ctx.fillStyle = QR_LIGHT_COLOR;
  ctx.fillRect(0, 0, dimension, dimension);
  ctx.fillStyle = QR_DARK_COLOR;

  for (let r = 0; r < matrix.size; r += 1) {
    let c = 0;
    while (c < matrix.size) {
      if ((matrix.modules[r * matrix.size + c] ?? 0) === 1) {
        const startCol = c;
        while (c < matrix.size && (matrix.modules[r * matrix.size + c] ?? 0) === 1) {
          c += 1;
        }
        ctx.fillRect((startCol + quietZone) * scale, (r + quietZone) * scale, (c - startCol) * scale, scale);
      } else {
        c += 1;
      }
    }
  }
  return canvas;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const ChevronIcon: React.FC<{ readonly expanded: boolean }> = ({ expanded }) => (
  <svg
    className={cx(styles, `qr-chevron ${expanded ? 'is-expanded' : ''}`)}
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 6l4 4 4-4" />
  </svg>
);

export interface QrCodeDisclosureProps {
  readonly url: string;
  readonly disabled?: boolean | undefined;
  readonly isSensitiveToken?: boolean | undefined;
  readonly ariaLabel: string;
  readonly downloadFilename?: string | undefined;
  readonly scanHint?: string | undefined;
}

export const QrCodeDisclosure: React.FC<QrCodeDisclosureProps> = ({
  url,
  disabled = false,
  isSensitiveToken = false,
  ariaLabel,
  downloadFilename = 'kinloom-qr-code',
  scanHint = 'Scan with your phone camera to open this link.',
}) => {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const isOpen = expanded && !disabled;

  const qrResult = useMemo<EncodedQrResult | null>(() => {
    if (!isOpen) {
      return null;
    }
    return encodeQrUrl(url);
  }, [isOpen, url]);

  const handleDownloadSvg = (): void => {
    if (!qrResult || qrResult.status !== 'ready') {
      return;
    }
    const svgText = renderQrCodeSvg(url.trim(), {
      quietZoneModules: QR_DEFAULT_QUIET_ZONE_MODULES,
      darkColor: QR_DARK_COLOR,
      lightColor: QR_LIGHT_COLOR,
    });
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    triggerBlobDownload(blob, `${downloadFilename}.svg`);
  };

  const handleDownloadPng = (): void => {
    if (!qrResult || qrResult.status !== 'ready') {
      return;
    }
    const canvas = renderQrMatrixToCanvas(qrResult.matrix, QR_DEFAULT_QUIET_ZONE_MODULES);
    if (!canvas || typeof canvas.toBlob !== 'function') {
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) {
        triggerBlobDownload(blob, `${downloadFilename}.png`);
      }
    }, 'image/png');
  };

  return (
    <div className={cx(styles, 'qr-disclosure')} data-testid="qr-code-disclosure">
      <button
        type="button"
        className={cx(styles, 'qr-toggle-btn')}
        aria-expanded={isOpen}
        aria-controls={panelId}
        disabled={disabled}
        data-testid="qr-code-toggle"
        onClick={() => {
          setExpanded((prev) => !prev);
        }}
      >
        <ChevronIcon expanded={isOpen} />
        <span>{isOpen ? 'Hide QR Code' : 'Show QR Code'}</span>
      </button>

      {isOpen && qrResult && (
        <div id={panelId} className={cx(styles, 'qr-panel')} data-testid="qr-code-panel">
          {qrResult.status === 'ready' ? (
            <>
              <div className={cx(styles, 'qr-frame')}>
                <svg
                  role="img"
                  aria-label={ariaLabel}
                  viewBox={`0 0 ${qrResult.totalModules} ${qrResult.totalModules}`}
                  shapeRendering="crispEdges"
                  className={cx(styles, 'qr-svg')}
                >
                  <rect width={qrResult.totalModules} height={qrResult.totalModules} fill={QR_LIGHT_COLOR} />
                  <path d={qrResult.pathData} fill={QR_DARK_COLOR} />
                </svg>
              </div>
              <div className={cx(styles, 'qr-details')}>
                <p className={cx(styles, 'qr-hint')}>{scanHint}</p>
                {isSensitiveToken && (
                  <p className={cx(styles, 'qr-privacy-note')} data-testid="qr-privacy-note">
                    Keep this QR code private and do not share it publicly.
                  </p>
                )}
                <div className={cx(styles, 'qr-download-row')}>
                  <button
                    type="button"
                    className={cx(styles, 'qr-download-btn')}
                    data-testid="qr-download-svg-btn"
                    onClick={handleDownloadSvg}
                  >
                    Download SVG
                  </button>
                  <button
                    type="button"
                    className={cx(styles, 'qr-download-btn')}
                    data-testid="qr-download-png-btn"
                    onClick={handleDownloadPng}
                  >
                    Download PNG
                  </button>
                </div>
              </div>
            </>
          ) : (
            <p className={cx(styles, 'qr-fallback')} data-testid="qr-fallback-notice">
              This link is too long for a QR code. Copy the link instead.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
