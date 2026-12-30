import {
  UI_BOOK_DOWNLOAD_FORMATS,
  type UiBookCachedRender,
  type UiBookCompileProgressStage,
  type UiBookCompileResponse,
  type UiBookDownloadFormat,
  type UiBookMemberStatusResponse,
  type UiBookVolumePlan,
  type UiBookVolumePlanEntry,
} from '../../lib/bookPublishingModel.js';

export type VolumeArtifactLookup = (
  volNumber: number
) => { readonly artifacts: UiBookCompileResponse['artifacts']; readonly pageCount: number | null } | null;

export function formatFileSizeKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 KB';
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatElapsedTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function getFormatMeta(format: UiBookDownloadFormat) {
  return UI_BOOK_DOWNLOAD_FORMATS.find((f) => f.id === format) ?? UI_BOOK_DOWNLOAD_FORMATS[0];
}

export function inferCachedFormat(cached: UiBookCachedRender): UiBookDownloadFormat {
  if (cached.format) {
    return cached.format;
  }
  if (cached.artifacts.epub_url) {
    return 'epub';
  }
  return cached.spec.trimPreset === 'us-letter-landscape' ? 'landscape-pdf' : 'portrait-pdf';
}

export function resolveAvailableFormats(
  status: UiBookMemberStatusResponse,
  canCompile: boolean
): (typeof UI_BOOK_DOWNLOAD_FORMATS)[number][] {
  return UI_BOOK_DOWNLOAD_FORMATS.filter((fmt) => {
    if (!canCompile) {
      if (status.cached_renders_by_format) {
        return Boolean(status.cached_renders_by_format[fmt.id]);
      }
      return Boolean(status.cached_render && inferCachedFormat(status.cached_render) === fmt.id);
    }
    if (fmt.id === 'epub') {
      return status.epub_available !== false || Boolean(status.cached_renders_by_format?.epub);
    }
    return status.pdf_available || Boolean(status.cached_renders_by_format?.[fmt.id]);
  });
}

export function resolveVolumePlanForFormat(
  status: UiBookMemberStatusResponse | null,
  formatId: UiBookDownloadFormat,
  branchId: string
): UiBookVolumePlan | null {
  if (!status) {
    return null;
  }
  const byFmt = status.volume_plans_by_format?.[formatId]?.[branchId];
  if (byFmt) {
    return byFmt;
  }
  if (formatId === 'epub') {
    return null;
  }
  const byBranch = status.volume_plans_by_branch?.[branchId];
  if (byBranch) {
    return byBranch;
  }
  return branchId === '' ? (status.volume_plan ?? null) : null;
}

export function formatEditionBadgeLabel(
  status: UiBookMemberStatusResponse,
  formatId: UiBookDownloadFormat,
  branchId: string
): string {
  const plan = resolveVolumePlanForFormat(status, formatId, branchId);
  if (plan?.is_multi_volume && plan.total_volumes > 1) {
    return `${plan.total_volumes} volumes`;
  }
  if (formatId === 'epub') {
    return 'Single e-book';
  }
  return '1 volume';
}

export function shouldRefreshVolumePlanOnError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { readonly code?: unknown }).code ?? '')
      : '';
  if (code === 'INVALID_VOLUME_NUMBER' || code === 'BOOK_TOO_LARGE') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /out of range|single-request PDF render limit/i.test(msg);
}

export function formatBatchCompileLabel(params: {
  readonly compiling: boolean;
  readonly activeVolumeNumber: number | null;
  readonly totalVolumes: number;
  readonly remainingCount: number;
  readonly readyCount: number;
  readonly shortLabel: string;
  readonly isUpToDate?: boolean | undefined;
}): string {
  if (params.compiling) {
    return params.activeVolumeNumber !== null
      ? `Generating Volume ${params.activeVolumeNumber} of ${params.totalVolumes}…`
      : `Generating ${params.shortLabel} Set…`;
  }
  if (params.remainingCount === 0) {
    return params.isUpToDate ? 'Refresh Download Links' : `Rebuild All ${params.totalVolumes} Volumes`;
  }
  if (params.readyCount > 0) {
    const noun = params.remainingCount === 1 ? 'Volume' : 'Volumes';
    return `Generate Remaining ${params.remainingCount} ${noun}`;
  }
  return `Generate All ${params.totalVolumes} Volumes`;
}

export function formatVolumeCompileLabel(
  vol: UiBookVolumePlanEntry,
  isEpub: boolean,
  isActiveVolume: boolean
): string {
  const unit = isEpub ? `Volume ${vol.volume_number}` : `Vol. ${vol.roman_numeral}`;
  return isActiveVolume ? `Generating ${unit}…` : `Generate ${unit}`;
}

export function resolveInitialMemberFormat(res: UiBookMemberStatusResponse): UiBookDownloadFormat {
  if (!res.pdf_available && res.epub_available) {
    return 'epub';
  }
  if (res.cached_renders_by_format?.['portrait-pdf']) {
    return 'portrait-pdf';
  }
  if (res.cached_render) {
    return inferCachedFormat(res.cached_render);
  }
  return 'portrait-pdf';
}

export const PDF_PROGRESS_STEPS: readonly {
  readonly stage: UiBookCompileProgressStage;
  readonly label: string;
}[] = [
  { stage: 'checking_cache', label: 'Checking archive' },
  { stage: 'preparing_media', label: 'Photos & scans' },
  { stage: 'typesetting', label: 'Typesetting' },
  { stage: 'rendering_interior', label: 'Interior PDF' },
  { stage: 'rendering_cover', label: 'Cover PDF' },
  { stage: 'saving', label: 'Finalizing' },
];

export const EPUB_PROGRESS_STEPS: readonly {
  readonly stage: UiBookCompileProgressStage;
  readonly label: string;
}[] = [
  { stage: 'checking_cache', label: 'Checking archive' },
  { stage: 'preparing_media', label: 'Photos & scans' },
  { stage: 'typesetting', label: 'Building EPUB' },
  { stage: 'saving', label: 'Finalizing' },
];

/**
 * Returns true only when the browser reliably renders multi-page PDFs inside a same-origin
 * `<iframe>` modal. Android Chrome reports `navigator.pdfViewerEnabled === false` (its native
 * PDF viewer only activates on top-level tab navigations), and iOS/iPadOS WebKit freezes
 * embedded multi-page PDF iframes on page 1. On those browsers, book read actions link directly
 * to a new tab (`target="_blank"`) so one tap opens the OS/browser native PDF reader cleanly.
 */
export function supportsInlineBookPdfModal(): boolean {
  if (typeof navigator === 'undefined') {
    return true;
  }
  if (navigator.pdfViewerEnabled === false) {
    return false;
  }
  const ua = navigator.userAgent ?? '';
  if (/iPhone|iPad|iPod/i.test(ua)) {
    return false;
  }
  if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) {
    return false;
  }
  return true;
}
