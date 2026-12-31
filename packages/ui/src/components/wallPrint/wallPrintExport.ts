import type { ArchiveBundle, EmbeddedWallPrintFontFace } from '@kinloom/core';
import {
  ARCHIVAL_WALL_PRINT_SIZES,
  embedWallPrintFontsInSvg,
  getArchivalWallPrintPaletteTheme,
  type renderArchivalWallPrint,
} from '@kinloom/core';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

export const REDACTED_NAME_RE = /^(?:living(?:\s+person)?|redacted|private(?:\s+person)?)$/i;

export type WallPrintRenderResult = ReturnType<typeof renderArchivalWallPrint>;

const DEFAULT_PDF_FONT_READY_TIMEOUT_MS = 2500;

let cachedWallPrintFonts: readonly EmbeddedWallPrintFontFace[] | null = null;
let pendingWallPrintFontLoad: Promise<readonly EmbeddedWallPrintFontFace[]> | null = null;

function hexToBase64(hex: string): string {
  const byteLength = hex.length >>> 1;
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Lazily loads and caches the subsetted SIL OFL-1.1 WOFF2 font faces for wall print exports.
 * Loaded on demand via dynamic import so zero font bytes enter the initial JS bundle.
 */
export async function loadWallPrintFonts(): Promise<readonly EmbeddedWallPrintFontFace[]> {
  if (cachedWallPrintFonts) {
    return cachedWallPrintFonts;
  }
  if (!pendingWallPrintFontLoad) {
    pendingWallPrintFontLoad = import('./wallPrintFontData.js')
      .then((mod) => {
        const faces: EmbeddedWallPrintFontFace[] = mod.WALL_PRINT_FONT_HEX_ENTRIES.map((entry) => ({
          family: entry.family,
          weight: entry.weight,
          style: entry.style,
          woff2Base64: hexToBase64(entry.woff2Hex),
        }));
        cachedWallPrintFonts = faces;
        return faces;
      })
      .catch((err: unknown) => {
        pendingWallPrintFontLoad = null;
        throw err;
      });
  }
  return pendingWallPrintFontLoad;
}

export function preloadWallPrintFonts(): void {
  void loadWallPrintFonts().catch(() => {});
}

export function withWallPrintEmbeddedSvg(svg: string, onReady: (embeddedSvg: string) => void): void {
  if (cachedWallPrintFonts) {
    onReady(embedWallPrintFontsInSvg(svg, cachedWallPrintFonts));
    return;
  }
  void loadWallPrintFonts().then(
    (fonts) => {
      onReady(embedWallPrintFontsInSvg(svg, fonts));
    },
    () => {
      onReady(svg);
    }
  );
}

/** @internal Reset lazy font cache between unit tests. */
export function resetWallPrintFontCacheForTest(): void {
  cachedWallPrintFonts = null;
  pendingWallPrintFontLoad = null;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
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
      void response.body?.cancel().catch(() => {});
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

function collectMediaAssetEntries(
  bundle: ArchiveBundle,
  baseUrl?: string
): {
  portraitEntries: Array<readonly [string, string]>;
  placeEntries: Array<readonly [string, string]>;
  uniqueUrls: string[];
} {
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

  return { portraitEntries, placeEntries, uniqueUrls: [...uniqueUrlSet] };
}

export function useWallPrintMediaInlining(params: {
  open: boolean;
  includePortraits: boolean;
  bundle: ArchiveBundle;
  baseUrl?: string | undefined;
}): {
  portraitDataUris: Record<string, string>;
  placePhotoDataUris: Record<string, string>;
  inliningMedia: boolean;
} {
  const { open, includePortraits, bundle, baseUrl } = params;
  const [mediaStore] = useState<ArchivalMediaStore>(() => createArchivalMediaStore());
  const mediaStoreVersion = useSyncExternalStore(
    mediaStore.subscribe,
    mediaStore.getSnapshot,
    mediaStore.getSnapshot
  );

  const mediaAssetEntries = useMemo(() => {
    if (!open || !includePortraits) {
      return { portraitEntries: [], placeEntries: [], uniqueUrls: [] };
    }
    return collectMediaAssetEntries(bundle, baseUrl);
  }, [open, includePortraits, bundle, baseUrl]);

  useEffect(() => {
    if (mediaAssetEntries.uniqueUrls.length > 0) {
      mediaStore.requestUrls(mediaAssetEntries.uniqueUrls);
    }
  }, [mediaAssetEntries.uniqueUrls, mediaStore]);

  return useMemo(() => {
    void mediaStoreVersion;
    const portraitDataUris: Record<string, string> = {};
    for (const [id, url] of mediaAssetEntries.portraitEntries) {
      const uri = mediaStore.cache.get(url);
      if (uri) {
        portraitDataUris[id] = uri;
      }
    }
    const placePhotoDataUris: Record<string, string> = {};
    for (const [id, url] of mediaAssetEntries.placeEntries) {
      const uri = mediaStore.cache.get(url);
      if (uri) {
        placePhotoDataUris[id] = uri;
      }
    }
    const inliningMedia = mediaAssetEntries.uniqueUrls.some((url) => mediaStore.pending.has(url));
    return { portraitDataUris, placePhotoDataUris, inliningMedia };
  }, [mediaAssetEntries, mediaStore, mediaStoreVersion]);
}

export function rasterizeSvgToPng(params: {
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

function triggerPrintAfterFontsReady(printWin: Window, timeoutMs: number): void {
  if (printWin.closed) {
    return;
  }
  const fontsReady = printWin.document.fonts?.ready;
  if (!fontsReady || typeof fontsReady.then !== 'function') {
    printWin.print();
    return;
  }
  let settled = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const finish = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
    if (printWin.closed) {
      return;
    }
    printWin.print();
  };
  timerId = setTimeout(finish, timeoutMs);
  void fontsReady.then(finish, finish);
}

export function openWallPrintPdfWindow(
  printResult: WallPrintRenderResult,
  options?: { readonly fontReadyTimeoutMs?: number }
): string {
  const sizeSpec = ARCHIVAL_WALL_PRINT_SIZES[printResult.physicalSize];
  const themeSpec = getArchivalWallPrintPaletteTheme(printResult.palette);
  const printWin = window.open('', '_blank');
  if (!printWin) {
    return 'Allow pop-ups to open the print-ready PDF window.';
  }
  printWin.opener = null;
  const pageSizeRule =
    printResult.physicalSize === 'a2' ? '420mm 594mm' : `${sizeSpec.widthIn}in ${sizeSpec.heightIn}in`;
  const timeoutMs = options?.fontReadyTimeoutMs ?? DEFAULT_PDF_FONT_READY_TIMEOUT_MS;

  withWallPrintEmbeddedSvg(printResult.svg, (embeddedSvg) => {
    if (printWin.closed) {
      return;
    }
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
<body>${embeddedSvg}</body>
</html>`;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();
    triggerPrintAfterFontsReady(printWin, timeoutMs);
  });

  return `Opening print window for ${printResult.physicalSizeLabel}…`;
}
