import type {
  ArchivalWallPrintPalette,
  ArchivalWallPrintPreset,
  ArchivalWallPrintSize,
  ArchiveBundle,
  BranchConfig,
} from '@kinloom/core';
import {
  ARCHIVAL_WALL_PRINT_PALETTES,
  ARCHIVAL_WALL_PRINT_PRESETS,
  ARCHIVAL_WALL_PRINT_SIZES,
  getArchivalWallPrintPaletteTheme,
  getArchivalWallPrintPresetMeta,
  preparePrintArchive,
  renderArchivalWallPrint,
} from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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

const SIZE_OPTIONS: readonly ArchivalWallPrintSize[] = ['48x30', '18x24', '24x36', '36x24', '30x30', 'a2'];
const EMPTY_BRANCHES: readonly BranchConfig[] = [];
const ZOOM_STEPS: readonly number[] = [1, 1.5, 2.25, 3.25];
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

async function loadImageAsDataUri(url: string): Promise<string | null> {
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

interface ArchivalMediaStore {
  readonly cache: Map<string, string>;
  readonly pending: Set<string>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => number;
  readonly requestUrls: (urls: readonly string[]) => void;
}

function createArchivalMediaStore(): ArchivalMediaStore {
  const cache = new Map<string, string>();
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;

  const notify = (): void => {
    version += 1;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    cache,
    pending,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot(): number {
      return version;
    },
    requestUrls(urls: readonly string[]): void {
      const toLoad = urls.filter((url) => !cache.has(url) && !pending.has(url));
      if (toLoad.length === 0) {
        return;
      }
      for (const url of toLoad) {
        pending.add(url);
      }
      notify();
      void Promise.all(
        toLoad.map(async (url) => {
          const dataUri = await loadImageAsDataUri(url);
          if (dataUri) {
            cache.set(url, dataUri);
          }
          pending.delete(url);
        })
      ).then(() => {
        notify();
      });
    },
  };
}

function rasterizeSvgToPng(params: {
  readonly svg: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly filename: string;
  readonly onFinish: (status: string) => void;
}): void {
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(params.svg)}`;
  const img = new Image();

  img.onload = (): void => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = params.widthPx;
      canvas.height = params.heightPx;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        params.onFinish('Canvas rendering is unavailable in this browser.');
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((pngBlob) => {
        if (pngBlob) {
          triggerBlobDownload(pngBlob, params.filename);
          params.onFinish(`Downloaded ${params.filename} (${canvas.width} × ${canvas.height}\u00A0px).`);
        } else {
          params.onFinish('Unable to encode PNG image.');
        }
      }, 'image/png');
    } catch {
      params.onFinish('PNG export failed due to browser image security restrictions.');
    }
  };

  img.onerror = (): void => {
    params.onFinish('Unable to rasterize SVG to PNG.');
  };

  img.src = svgDataUrl;
}

export const ArchivalWallPrintModal: React.FC<ArchivalWallPrintModalProps> = ({
  open,
  bundle,
  familyName,
  baseUrl,
  branches = EMPTY_BRANCHES,
  initialFocalPersonId = null,
  onClose,
}) => {
  const titleId = useId();
  const sizeSelectId = useId();
  const focalSelectId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const presetBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [mediaStore] = useState<ArchivalMediaStore>(() => createArchivalMediaStore());
  const dragOriginRef = useRef<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly originPanX: number;
    readonly originPanY: number;
  } | null>(null);

  const [preset, setPreset] = useState<ArchivalWallPrintPreset>('spacetime-tapestry');
  const [palette, setPalette] = useState<ArchivalWallPrintPalette>('parchment');
  const [size, setSize] = useState<ArchivalWallPrintSize>('48x30');
  const [focalPersonId, setFocalPersonId] = useState<string>(initialFocalPersonId ?? '');
  const [includePortraits, setIncludePortraits] = useState<boolean>(true);
  const [includeEvents, setIncludeEvents] = useState<boolean>(true);
  const [exportStatus, setExportStatus] = useState<string>('');
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const mediaStoreVersion = useSyncExternalStore(
    mediaStore.subscribe,
    mediaStore.getSnapshot,
    mediaStore.getSnapshot
  );
  const [zoomIndex, setZoomIndex] = useState<number>(0);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  const dialogRef = useDialogFocusTrap({
    open,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  const [prevOpen, setPrevOpen] = useState(open);
  const [prevInitialFocalPersonId, setPrevInitialFocalPersonId] = useState(initialFocalPersonId);
  if (open !== prevOpen || initialFocalPersonId !== prevInitialFocalPersonId) {
    setPrevOpen(open);
    setPrevInitialFocalPersonId(initialFocalPersonId);
    if (open) {
      setExportStatus('');
      setZoomIndex(0);
      setPan({ x: 0, y: 0 });
      if (initialFocalPersonId) {
        setFocalPersonId(initialFocalPersonId);
      }
    }
  }

  const mediaAssetEntries = useMemo(() => {
    if (!open || !includePortraits) {
      return {
        portraitEntries: [] as Array<readonly [string, string]>,
        placeEntries: [] as Array<readonly [string, string]>,
        uniqueUrls: [] as string[],
      };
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

    const uniqueUrlSet = new Set<string>();
    for (const [, url] of portraitEntries) uniqueUrlSet.add(url);
    for (const [, url] of placeEntries) uniqueUrlSet.add(url);

    return {
      portraitEntries,
      placeEntries,
      uniqueUrls: [...uniqueUrlSet],
    };
  }, [open, includePortraits, bundle.people, bundle.places, baseUrl]);

  useEffect(() => {
    if (mediaAssetEntries.uniqueUrls.length === 0) {
      return;
    }
    mediaStore.requestUrls(mediaAssetEntries.uniqueUrls);
  }, [mediaAssetEntries.uniqueUrls, mediaStore]);

  const { portraitDataUris, placePhotoDataUris, inliningMedia } = useMemo(() => {
    void mediaStoreVersion;
    const nextPortraits: Record<string, string> = {};
    for (const [id, url] of mediaAssetEntries.portraitEntries) {
      const uri = mediaStore.cache.get(url);
      if (uri) {
        nextPortraits[id] = uri;
      }
    }
    const nextPlaces: Record<string, string> = {};
    for (const [id, url] of mediaAssetEntries.placeEntries) {
      const uri = mediaStore.cache.get(url);
      if (uri) {
        nextPlaces[id] = uri;
      }
    }
    const pendingAny = mediaAssetEntries.uniqueUrls.some((url) => mediaStore.pending.has(url));
    return {
      portraitDataUris: nextPortraits,
      placePhotoDataUris: nextPlaces,
      inliningMedia: pendingAny,
    };
  }, [mediaAssetEntries, mediaStore, mediaStoreVersion]);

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

  const preparedArchive = useMemo(() => {
    if (!open) {
      return null;
    }
    return preparePrintArchive(bundle, {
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
    focalPersonId,
    familyName,
    includePortraits,
    includeEvents,
    baseUrl,
    portraitDataUris,
    placePhotoDataUris,
    branchLabels,
  ]);

  const printResult = useMemo(() => {
    if (!open || !preparedArchive) {
      return null;
    }
    return renderArchivalWallPrint(bundle, {
      preset,
      palette,
      size,
      preparedArchive,
    });
  }, [open, bundle, preset, palette, size, preparedArchive]);

  const handleSelectPreset = useCallback((nextPreset: ArchivalWallPrintPreset): void => {
    const meta = getArchivalWallPrintPresetMeta(nextPreset);
    setPreset(nextPreset);
    setSize(meta.recommendedSize);
    setPalette(meta.defaultPalette);
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
    setExportStatus('');
  }, []);

  const handlePresetKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      const currentIdx = ARCHIVAL_WALL_PRINT_PRESETS.findIndex((p) => p.id === preset);
      if (currentIdx < 0) {
        return;
      }
      let nextIdx = -1;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        nextIdx = (currentIdx + 1) % ARCHIVAL_WALL_PRINT_PRESETS.length;
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        nextIdx = (currentIdx - 1 + ARCHIVAL_WALL_PRINT_PRESETS.length) % ARCHIVAL_WALL_PRINT_PRESETS.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = ARCHIVAL_WALL_PRINT_PRESETS.length - 1;
      }
      if (nextIdx >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const target = ARCHIVAL_WALL_PRINT_PRESETS[nextIdx];
        if (target) {
          handleSelectPreset(target.id);
          presetBtnRefs.current[nextIdx]?.focus();
        }
      }
    },
    [preset, handleSelectPreset]
  );

  const handleZoomOut = useCallback((): void => {
    const next = Math.max(0, zoomIndex - 1);
    setZoomIndex(next);
    if (next === 0) {
      setPan({ x: 0, y: 0 });
    }
  }, [zoomIndex]);

  const handleZoomIn = useCallback((): void => {
    setZoomIndex((prev) => Math.min(ZOOM_STEPS.length - 1, prev + 1));
  }, []);

  const handleResetZoom = useCallback((): void => {
    setZoomIndex(0);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleDialogKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDialogElement>): void => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('select, input, [role="radiogroup"]')) {
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        handleZoomOut();
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        handleResetZoom();
        return;
      }
      if (zoom <= 1) {
        return;
      }
      const step = 48;
      const maxOffset = 380 * (zoom - 1);
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPan((prev) => ({ x: Math.max(-maxOffset, prev.x - step), y: prev.y }));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPan((prev) => ({ x: Math.min(maxOffset, prev.x + step), y: prev.y }));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setPan((prev) => ({ x: prev.x, y: Math.max(-maxOffset, prev.y - step) }));
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setPan((prev) => ({ x: prev.x, y: Math.min(maxOffset, prev.y + step) }));
      }
    },
    [zoom, handleZoomIn, handleZoomOut, handleResetZoom]
  );

  const handlePreviewPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (zoom <= 1) {
        return;
      }
      e.currentTarget.setPointerCapture?.(e.pointerId);
      dragOriginRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originPanX: pan.x,
        originPanY: pan.y,
      };
      setIsDragging(true);
    },
    [zoom, pan.x, pan.y]
  );

  const handlePreviewPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) {
        return;
      }
      const maxOffset = 380 * (zoom - 1);
      const nextX = Math.max(
        -maxOffset,
        Math.min(maxOffset, origin.originPanX + (e.clientX - origin.startX))
      );
      const nextY = Math.max(
        -maxOffset,
        Math.min(maxOffset, origin.originPanY + (e.clientY - origin.startY))
      );
      setPan({ x: nextX, y: nextY });
    },
    [zoom]
  );

  const handlePreviewPointerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    if (dragOriginRef.current?.pointerId === e.pointerId) {
      dragOriginRef.current = null;
      setIsDragging(false);
    }
  }, []);

  const buildExportFilename = useCallback(
    (ext: 'svg' | 'png'): string => {
      if (!printResult) {
        return `kinloom-wall-print.${ext}`;
      }
      const paletteSuffix =
        printResult.palette === activePresetMeta.defaultPalette ? '' : `-${printResult.palette}`;
      return `kinloom-${printResult.preset}${paletteSuffix}-${printResult.physicalSize}.${ext}`;
    },
    [printResult, activePresetMeta.defaultPalette]
  );

  const handleDownloadSvg = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const blob = new Blob([printResult.svg], { type: 'image/svg+xml;charset=utf-8' });
    const filename = buildExportFilename('svg');
    triggerBlobDownload(blob, filename);
    setExportStatus(`Downloaded ${filename} (${printResult.physicalSizeLabel}).`);
  }, [printResult, buildExportFilename]);

  const handleDownloadPng = useCallback((): void => {
    if (!printResult || exportingPng) {
      return;
    }
    setExportingPng(true);
    setExportStatus('Rendering high-resolution PNG…');

    rasterizeSvgToPng({
      svg: printResult.svg,
      widthPx: printResult.widthPx,
      heightPx: printResult.heightPx,
      filename: buildExportFilename('png'),
      onFinish: (status) => {
        setExportingPng(false);
        setExportStatus(status);
      },
    });
  }, [printResult, exportingPng, buildExportFilename]);

  const handlePrintPdf = useCallback((): void => {
    if (!printResult) {
      return;
    }
    const sizeSpec = ARCHIVAL_WALL_PRINT_SIZES[printResult.physicalSize];
    const themeSpec = getArchivalWallPrintPaletteTheme(printResult.palette);
    const printWin = window.open('', '_blank', 'noopener,noreferrer');
    if (!printWin) {
      setExportStatus('Allow pop-ups to open the print-ready PDF window.');
      return;
    }
    const pageSizeRule =
      printResult.physicalSize === 'a2' ? '420mm 594mm' : `${sizeSpec.widthIn}in ${sizeSpec.heightIn}in`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Kinloom Archival Wall Print — ${printResult.preset} (${printResult.palette})</title>
<style>
@page { size: ${pageSizeRule}; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html, body { width: 100%; height: 100%; background: ${themeSpec.matBg}; display: flex; align-items: center; justify-content: center; }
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

  const previewTransform =
    zoom > 1 ? `translate(${pan.x.toFixed(1)}px, ${pan.y.toFixed(1)}px) scale(${zoom})` : undefined;

  return (
    <dialog
      ref={dialogRef}
      open
      className={`${cx(overlayStyles, 'lightbox-backdrop')} ${cx(styles, 'wall-print-backdrop')}`}
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={handleDialogKeyDown}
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
              Archival Wall Prints
              <span className={cx(styles, 'wall-print-eyebrow-inspiration')}>
                {' '}
                · {activePresetMeta.historicalInspiration}
              </span>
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
                onKeyDown={handlePresetKeyDown}
              >
                {ARCHIVAL_WALL_PRINT_PRESETS.map((item, idx) => {
                  const isActive = item.id === preset;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        presetBtnRefs.current[idx] = el;
                      }}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      tabIndex={isActive ? 0 : -1}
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

            <fieldset className={cx(styles, 'wall-print-palette-fieldset')}>
              <legend className={cx(styles, 'wall-print-field-label')}>Edition Palette</legend>
              <div className={cx(styles, 'wall-print-palette-grid')}>
                {ARCHIVAL_WALL_PRINT_PALETTES.map((pal) => {
                  const isActive = pal.id === palette;
                  const palTheme = getArchivalWallPrintPaletteTheme(pal.id);
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      aria-pressed={isActive}
                      title={pal.description}
                      className={cx(styles, `wall-print-palette-btn${isActive ? ' is-active' : ''}`)}
                      onClick={() => {
                        setPalette(pal.id);
                        setExportStatus('');
                      }}
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 14 14"
                        aria-hidden="true"
                        className={cx(styles, 'wall-print-palette-swatch')}
                      >
                        <circle
                          cx="7"
                          cy="7"
                          r="6"
                          fill={palTheme.plotBg}
                          stroke={palTheme.ruleStrong}
                          strokeWidth="1.2"
                        />
                        <circle cx="7" cy="7" r="2.6" fill={palTheme.accent} />
                      </svg>
                      <span>{pal.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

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
                  setExportStatus('');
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
                  setExportStatus('');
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
                <span className={cx(styles, 'wall-print-stats-secondary')}>
                  <span aria-hidden="true">·</span>{' '}
                  <span>
                    {printResult.stats.generationsCount}{' '}
                    {printResult.stats.generationsCount === 1 ? 'generation' : 'generations'}
                  </span>{' '}
                  <span aria-hidden="true">·</span>{' '}
                  <span>
                    {printResult.stats.placesCount} {printResult.stats.placesCount === 1 ? 'place' : 'places'}
                  </span>
                </span>
                {printResult.stats.redactedCount > 0 && (
                  <span className={cx(styles, 'wall-print-privacy-badge')}>
                    {printResult.stats.redactedCount} living redacted
                  </span>
                )}
              </div>

              <div className={cx(styles, 'wall-print-stage-meta')}>
                <span className={cx(styles, 'wall-print-scale-badge')}>
                  1:1 Print Scale · {printResult.physicalSizeLabel}
                </span>
                <fieldset className={cx(styles, 'wall-print-zoom-group')} aria-label="Preview zoom">
                  <button
                    type="button"
                    className={cx(styles, 'wall-print-zoom-btn')}
                    aria-label="Zoom out preview"
                    disabled={zoomIndex === 0}
                    onClick={handleZoomOut}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className={cx(styles, 'wall-print-zoom-readout')}
                    aria-label="Reset preview zoom"
                    disabled={zoomIndex === 0 && pan.x === 0 && pan.y === 0}
                    onClick={handleResetZoom}
                  >
                    {zoom === 1 ? 'Fit' : `${Math.round(zoom * 100)}%`}
                  </button>
                  <button
                    type="button"
                    className={cx(styles, 'wall-print-zoom-btn')}
                    aria-label="Zoom in preview"
                    disabled={zoomIndex >= ZOOM_STEPS.length - 1}
                    onClick={handleZoomIn}
                  >
                    +
                  </button>
                </fieldset>
              </div>
            </div>

            <div
              className={cx(
                styles,
                `wall-print-preview-wrap${zoom > 1 ? ' is-zoomed' : ''}${isDragging ? ' is-dragging' : ''}`
              )}
              onPointerDown={handlePreviewPointerDown}
              onPointerMove={handlePreviewPointerMove}
              onPointerUp={handlePreviewPointerEnd}
              onPointerCancel={handlePreviewPointerEnd}
            >
              <div
                className={cx(styles, 'wall-print-preview-frame')}
                style={previewTransform ? { transform: previewTransform } : undefined}
              >
                <div
                  className={cx(styles, 'wall-print-svg-preview', 'wall-print-preview-svg')}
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
                : `Ready to export ${printResult.physicalSizeLabel} (${printResult.widthPx} × ${printResult.heightPx}\u00A0px).`)}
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
              aria-busy={exportingPng || undefined}
              onClick={handleDownloadPng}
            >
              Download Print PNG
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
