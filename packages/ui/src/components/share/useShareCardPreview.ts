import { useCallback, useEffect, useState } from 'react';

export type ShareCardPreviewStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ShareCardPreviewState {
  readonly status: ShareCardPreviewStatus;
  readonly previewUrl: string | null;
  readonly blob: Blob | null;
  readonly markError: () => void;
}

interface FetchedCardRecord {
  readonly path: string;
  readonly status: 'ready' | 'error';
  readonly previewUrl: string | null;
  readonly blob: Blob | null;
}

/**
 * Fetches the server-rendered `/og/*.png` archival card using the viewer's existing
 * same-origin session (no `?og=` preview key required). Returns a blob + object URL
 * for inline preview, one-tap download, and native file sharing, and collapses cleanly
 * on network failure or non-image responses.
 */
export function useShareCardPreview(params: {
  readonly open: boolean;
  readonly ogImagePath: string | null;
}): ShareCardPreviewState {
  const { open, ogImagePath } = params;
  const [record, setRecord] = useState<FetchedCardRecord | null>(null);

  useEffect(() => {
    if (!open || !ogImagePath || typeof fetch !== 'function') {
      return undefined;
    }

    let cancelled = false;
    let createdObjectUrl: string | null = null;
    const controller = new AbortController();

    const loadCard = async (): Promise<void> => {
      try {
        const res = await fetch(ogImagePath, {
          credentials: 'same-origin',
          headers: { accept: 'image/png' },
          signal: controller.signal,
        });
        const contentType = (res.headers.get('content-type') ?? '').trim().toLowerCase();
        if (!res.ok || !contentType.startsWith('image/png')) {
          if (!cancelled) {
            setRecord({ path: ogImagePath, status: 'error', previewUrl: null, blob: null });
          }
          return;
        }
        const blob = await res.blob();
        if (cancelled) {
          return;
        }
        if (blob.size === 0 || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
          setRecord({ path: ogImagePath, status: 'error', previewUrl: null, blob: null });
          return;
        }
        createdObjectUrl = URL.createObjectURL(blob);
        setRecord({
          path: ogImagePath,
          status: 'ready',
          previewUrl: createdObjectUrl,
          blob,
        });
      } catch {
        if (!cancelled) {
          setRecord({ path: ogImagePath, status: 'error', previewUrl: null, blob: null });
        }
      }
    };

    void loadCard();

    return (): void => {
      cancelled = true;
      controller.abort();
      if (createdObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(createdObjectUrl);
      }
      setRecord(null);
    };
  }, [ogImagePath, open]);

  const markError = useCallback(() => {
    if (!ogImagePath) {
      return;
    }
    setRecord({ path: ogImagePath, status: 'error', previewUrl: null, blob: null });
  }, [ogImagePath]);

  if (!open || !ogImagePath) {
    return { status: 'idle', previewUrl: null, blob: null, markError };
  }

  if (!record || record.path !== ogImagePath) {
    return { status: 'loading', previewUrl: null, blob: null, markError };
  }

  return {
    status: record.status,
    previewUrl: record.previewUrl,
    blob: record.blob,
    markError,
  };
}
