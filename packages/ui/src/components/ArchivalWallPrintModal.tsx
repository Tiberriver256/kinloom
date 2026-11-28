import type {
  ArchivalWallPrintPreset,
  ArchivalWallPrintSize,
  ArchiveBundle,
  BranchConfig,
} from '@kinloom/core';
import {
  ARCHIVAL_WALL_PRINT_PRESETS,
  ARCHIVAL_WALL_PRINT_SIZES,
  getArchivalWallPrintPresetMeta,
  renderArchivalWallPrint,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import overlayStyles from '../styles/Overlays.module.css';
import styles from './ArchivalWallPrintModal.module.css';

export interface ArchivalWallPrintModalProps {
  readonly open: boolean;
  readonly bundle: ArchiveBundle;
  readonly familyName?: string;
  readonly baseUrl?: string;
  readonly branches?: readonly BranchConfig[];
  readonly initialFocalPersonId?: string | null;
  readonly onClose: () => void;
}

const SIZE_OPTIONS: readonly ArchivalWallPrintSize[] = ['48x30', '24x36', '36x24', '30x30'];
const REDACTED_NAME_RE = /^(?:living(?:\s+person)?|redacted|private(?:\s+person)?)$/i;

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function resolveArchivalAssetUrl(rawUrl: string, baseUrl?: string): string {
  const trimmed = rawUrl.trim();
  if (/^(?:data:|blob:|https?:)/i.test(trimmed)) {
    return trimmed;
  }
  const pageBase = document.baseURI || window.location.href;
  if (baseUrl && baseUrl.trim().length > 0) {
    const cleanBase = baseUrl.trim().replace(/\/+$/, '');
    const rel = trimmed.replace(/^\/+/, '');
    const joined = cleanBase.length > 0 ? `${cleanBase}/${rel}` : `/${rel}`;
    return new URL(joined, pageBase).href;
  }
  return new URL(trimmed, pageBase).href;
}

async function fetchImageAsDataUri(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      return null;
    }
    const rawType = response.headers.get('content-type');
    const contentType = rawType ? (rawType.split(';')[0] as string).trim() : 'image/jpeg';
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return `data:${contentType};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

export const ArchivalWallPrintModal: React.FC<ArchivalWallPrintModalProps> = ({
  open,
  bundle,
  familyName,
  baseUrl,
  branches = [],
  initialFocalPersonId = null,
  onClose,
}) => {
  const titleId = useId();
  const sizeSelectId = useId();
  const focalSelectId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const mediaCacheRef = useRef<Map<string, string>>(new Map());

  const [preset, setPreset] = useState<ArchivalWallPrintPreset>('spacetime-tapestry');
  const [size, setSize] = useState<ArchivalWallPrintSize>('48x30');
  const [focalPersonId, setFocalPersonId] = useState<string>(initialFocalPersonId ?? '');
  const [includePortraits, setIncludePortraits] = useState<boolean>(true);
  const [includeEvents, setIncludeEvents] = useState<boolean>(true);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const [portraitDataUris, setPortraitDataUris] = useState<Readonly<Record<string, string>>>({});
  const [placePhotoDataUris, setPlacePhotoDataUris] = useState<Readonly<Record<string, string>>>({});
  const [inliningMedia, setInliningMedia] = useState<boolean>(false);

  const dialogRef = useDialogFocusTrap({
    open,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    setExportStatus('');
    if (initialFocalPersonId) {
      setFocalPersonId(initialFocalPersonId);
    }
  }, [open, initialFocalPersonId]);

  // Inline all archival portrait & place photo URLs into base64 data URIs so
  // live preview, standalone SVG downloads, canvas PNG rasterization, and PDF print
  // render every photograph crisply without cross-origin or blob-SVG blocking.
  useEffect(() => {
    if (!open || !includePortraits) {
      return;
    }

    const portraitEntries: Array<readonly [string, string]> = [];
    for (const p of bundle.people) {
      if (p.is_living || REDACTED_NAME_RE.test(p.full_name.trim())) {
        continue;
      }
      const rawUrl = p.portrait_url ?? p.thumb_url;
      if (rawUrl && rawUrl.trim().length > 0 && !rawUrl.trim().startsWith('data:')) {
        portraitEntries.push([p.id, resolveArchivalAssetUrl(rawUrl, baseUrl)]);
      }
    }

    const placeEntries: Array<readonly [string, string]> = [];
    for (const pl of bundle.places) {
      if (pl.photo_url && pl.photo_url.trim().length > 0 && !pl.photo_url.trim().startsWith('data:')) {
        placeEntries.push([pl.id, resolveArchivalAssetUrl(pl.photo_url, baseUrl)]);
      }
    }

    if (portraitEntries.length === 0 && placeEntries.length === 0) {
      return;
    }

    const uniqueUrls = new Set<string>();
    for (const [, url] of portraitEntries) uniqueUrls.add(url);
    for (const [, url] of placeEntries) uniqueUrls.add(url);

    const cache = mediaCacheRef.current;
    const uncachedUrls = [...uniqueUrls].filter((url) => !cache.has(url));

    const applyFromCache = (): void => {
      const nextPortraits: Record<string, string> = {};
      for (const [id, url] of portraitEntries) {
        const uri = cache.get(url);
        if (uri) {
          nextPortraits[id] = uri;
        }
      }
      const nextPlaces: Record<string, string> = {};
      for (const [id, url] of placeEntries) {
        const uri = cache.get(url);
        if (uri) {
          nextPlaces[id] = uri;
        }
      }
      setPortraitDataUris(nextPortraits);
      setPlacePhotoDataUris(nextPlaces);
    };

    if (uncachedUrls.length === 0) {
      applyFromCache();
      return;
    }

    let cancelled = false;
    setInliningMedia(true);

    void Promise.all(
      uncachedUrls.map(async (url) => {
        const dataUri = await fetchImageAsDataUri(url);
        if (dataUri) {
          cache.set(url, dataUri);
        }
      })
    ).then(() => {
      if (cancelled) {
        return;
      }
      applyFromCache();
      setInliningMedia(false);
    });

    return () => {
      cancelled = true;
    };
  }, [open, includePortraits, bundle.people, bundle.places, baseUrl]);

  const branchLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of branches) {
      map[b.id.toLowerCase()] = b.label;
    }
    return map;
  }, [branches]);

  const eligibleFocalOptions = useMemo(() => {
    return bundle.people
      .filter((p) => !p.is_living && !REDACTED_NAME_RE.test(p.full_name.trim()))
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }, [bundle.people]);

  const activePresetMeta = useMemo(() => getArchivalWallPrintPresetMeta(preset), [preset]);

  const printResult = useMemo(() => {
    if (!open) {
      return null;
    }
    return renderArchivalWallPrint(bundle, {
      preset,
      size,
      focalPersonId: focalPersonId || undefined,
      archiveTitle: familyName ? `The ${familyName} Archive` : undefined,
      includePortraits,
      includeEvents,
      mediaBaseUrl: baseUrl,
      portraitDataUris,
      placePhotoDataUris,
      branchLabels,
    });
  }, [
    open,
    bundle,
    preset,
    size,
    focalPersonId,
    familyName,
    includePortraits,
    includeEvents,
    baseUrl,
    portraitDataUris,
    placePhotoDataUris,
    branchLabels,
  ]);

  const handleSelectPreset = useCallback((nextPreset: ArchivalWallPrintPreset): void => {
    setPreset(nextPreset);
    setSize(getArchivalWallPrintPresetMeta(nextPreset).recommendedSize);
    setExportStatus('');
  }, []);

  const handleDownloadSvg = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const blob = new Blob([printResult.svg], { type: 'image/svg+xml;charset=utf-8' });
    const filename = `kinloom-${printResult.preset}-${printResult.physicalSize}.svg`;
    triggerBlobDownload(blob, filename);
    setExportStatus(`Downloaded ${filename} (${printResult.physicalSizeLabel}).`);
  }, [printResult]);

  const handleDownloadPng = useCallback((): void => {
    if (!printResult || exportingPng) {
      return;
    }
    setExportingPng(true);
    setExportStatus('Rendering high-resolution PNG…');

    const svgBlob = new Blob([printResult.svg], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    const img = new Image();

    img.onload = (): void => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = printResult.widthPx;
        canvas.height = printResult.heightPx;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          setExportStatus('Canvas rendering is unavailable in this browser.');
          setExportingPng(false);
          URL.revokeObjectURL(svgUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const filename = `kinloom-${printResult.preset}-${printResult.physicalSize}.png`;
        canvas.toBlob((pngBlob) => {
          URL.revokeObjectURL(svgUrl);
          setExportingPng(false);
          if (pngBlob) {
            triggerBlobDownload(pngBlob, filename);
            setExportStatus(`Downloaded ${filename} (${canvas.width} × ${canvas.height} px).`);
          } else {
            setExportStatus('Unable to encode PNG image.');
          }
        }, 'image/png');
      } catch {
        URL.revokeObjectURL(svgUrl);
        setExportingPng(false);
        setExportStatus('PNG export failed due to browser image security restrictions.');
      }
    };

    img.onerror = (): void => {
      URL.revokeObjectURL(svgUrl);
      setExportingPng(false);
      setExportStatus('Unable to rasterize SVG to PNG.');
    };

    img.src = svgUrl;
  }, [printResult, exportingPng]);

  const handlePrintPdf = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const sizeSpec = ARCHIVAL_WALL_PRINT_SIZES[printResult.physicalSize];
    const printWin = window.open('', '_blank', 'noopener,noreferrer');
    if (!printWin) {
      setExportStatus('Allow pop-ups to open the print-ready PDF window.');
      return;
    }
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Kinloom Archival Wall Print — ${printResult.preset}</title>
<style>
@page { size: ${sizeSpec.widthIn}in ${sizeSpec.heightIn}in; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
svg { width: 100%; height: auto; max-width: 100vw; max-height: 100vh; display: block; }
</style>
</head>
<body>${printResult.svg}</body>
</html>`;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();
    printWin.print();
    setExportStatus(`Opened print dialog for ${printResult.physicalSizeLabel}.`);
  }, [printResult]);

  if (!open || !printResult) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      open
      className={cx(overlayStyles, 'lightbox-backdrop')}
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close archival wall prints dialog"
        onClick={onClose}
      />

      <div className={cx(styles, 'wall-print-card')}>
        <div className={cx(styles, 'wall-print-header')}>
          <div className={cx(styles, 'wall-print-header-copy')}>
            <span className={cx(styles, 'wall-print-eyebrow')}>
              Archival Wall Prints · {activePresetMeta.historicalInspiration}
            </span>
            <h2 id={titleId} className={cx(styles, 'wall-print-title')}>
              {activePresetMeta.title}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(styles, 'wall-print-close-btn')}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className={cx(styles, 'wall-print-body')}>
          <aside className={cx(styles, 'wall-print-sidebar')} aria-label="Wall print options">
            <div>
              <p className={cx(styles, 'wall-print-section-label')}>Exhibition Plate</p>
              <div
                className={cx(styles, 'wall-print-presets')}
                role="radiogroup"
                aria-label="Archival wall print presets"
              >
                {ARCHIVAL_WALL_PRINT_PRESETS.map((item) => {
                  const isActive = item.id === preset;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      className={cx(styles, `wall-print-preset-btn${isActive ? ' is-active' : ''}`)}
                      onClick={() => {
                        handleSelectPreset(item.id);
                      }}
                    >
                      <span className={cx(styles, 'wall-print-preset-top')}>
                        <span className={cx(styles, 'wall-print-preset-name')}>{item.title}</span>
                        <span className={cx(styles, 'wall-print-preset-plate')}>
                          Plate {item.plateNumber}
                        </span>
                      </span>
                      <span className={cx(styles, 'wall-print-preset-sub')}>{item.subtitle}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={cx(styles, 'wall-print-field')}>
              <label htmlFor={sizeSelectId} className={cx(styles, 'wall-print-field-label')}>
                Physical Poster Size
              </label>
              <select
                id={sizeSelectId}
                className={cx(styles, 'wall-print-select')}
                value={size}
                onChange={(e) => {
                  setSize(e.target.value as ArchivalWallPrintSize);
                }}
              >
                {SIZE_OPTIONS.map((key) => {
                  const spec = ARCHIVAL_WALL_PRINT_SIZES[key];
                  return (
                    <option key={key} value={key}>
                      {spec.label}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className={cx(styles, 'wall-print-field')}>
              <label htmlFor={focalSelectId} className={cx(styles, 'wall-print-field-label')}>
                Focal Person
              </label>
              <select
                id={focalSelectId}
                className={cx(styles, 'wall-print-select')}
                value={focalPersonId}
                onChange={(e) => {
                  setFocalPersonId(e.target.value);
                }}
              >
                <option value="">Auto (Central Lineage Figure)</option>
                {eligibleFocalOptions.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name}
                    {person.birth_year ? ` (${person.birth_year})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className={cx(styles, 'wall-print-toggles')}>
              <label className={cx(styles, 'wall-print-toggle-row')}>
                <input
                  type="checkbox"
                  checked={includePortraits}
                  onChange={(e) => {
                    setIncludePortraits(e.target.checked);
                  }}
                />
                <span>Include archival portraits &amp; place views</span>
              </label>
              <label className={cx(styles, 'wall-print-toggle-row')}>
                <input
                  type="checkbox"
                  checked={includeEvents}
                  onChange={(e) => {
                    setIncludeEvents(e.target.checked);
                  }}
                />
                <span>Include milestone event annotations</span>
              </label>
            </div>
          </aside>

          <section className={cx(styles, 'wall-print-stage')} aria-label="Wall print preview">
            <div className={cx(styles, 'wall-print-stats-bar')}>
              <div className={cx(styles, 'wall-print-stats-list')}>
                <span>
                  {printResult.stats.peopleCount} {printResult.stats.peopleCount === 1 ? 'life' : 'lives'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {printResult.stats.generationsCount}{' '}
                  {printResult.stats.generationsCount === 1 ? 'generation' : 'generations'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {printResult.stats.placesCount} {printResult.stats.placesCount === 1 ? 'place' : 'places'}
                </span>
                {printResult.stats.redactedCount > 0 && (
                  <span className={cx(styles, 'wall-print-privacy-badge')}>
                    {printResult.stats.redactedCount} living redacted
                  </span>
                )}
              </div>
              <span className={cx(styles, 'wall-print-scale-badge')}>
                1:1 Print Scale · {printResult.physicalSizeLabel}
              </span>
            </div>

            <div className={cx(styles, 'wall-print-preview-wrap')}>
              <div className={cx(styles, 'wall-print-preview-frame')}>
                <div
                  className={cx(styles, 'wall-print-preview-svg')}
                  data-testid="wall-print-svg-preview"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: pure deterministic SVG generated by @kinloom/core with XML escaping
                  dangerouslySetInnerHTML={{ __html: printResult.svg }}
                />
              </div>
            </div>
          </section>
        </div>

        <div className={cx(styles, 'wall-print-footer')}>
          <output className={cx(styles, 'wall-print-status')} aria-live="polite">
            {exportStatus ||
              (inliningMedia
                ? 'Embedding archival portraits & place photographs…'
                : `Ready to export ${printResult.physicalSizeLabel} (${printResult.widthPx} × ${printResult.heightPx} px).`)}
          </output>
          <div className={cx(styles, 'wall-print-actions')}>
            <button
              type="button"
              className={cx(styles, 'wall-print-action-primary')}
              onClick={handleDownloadSvg}
            >
              Download SVG
            </button>
            <button
              type="button"
              className={cx(styles, 'wall-print-action-secondary')}
              disabled={exportingPng}
              onClick={handleDownloadPng}
            >
              {exportingPng ? 'Rendering PNG…' : 'Download Print PNG'}
            </button>
            <button
              type="button"
              className={cx(styles, 'wall-print-action-secondary')}
              onClick={handlePrintPdf}
            >
              Print / Save PDF
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
};
