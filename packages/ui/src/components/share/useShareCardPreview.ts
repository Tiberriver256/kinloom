import { useCallback, useEffect, useRef, useState } from 'react';
import { scheduleObjectUrlRevocation } from '../../browser/objectUrlRevocation.js';
import { canNativeSharePngFiles, triggerNativeShare, triggerObjectUrlDownload } from '../shareHelpers.js';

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
          void res.body?.cancel().catch(() => {});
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
        scheduleObjectUrlRevocation(createdObjectUrl);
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

export function useShareCardActions(params: {
  readonly cardPreview: ShareCardPreviewState;
  readonly filename: string;
  readonly nativeTitle: string;
  readonly announceStatus: (message: string | null) => void;
}): {
  readonly canSaveCardImage: boolean;
  readonly canShareCardImage: boolean;
  readonly isSharingCardImage: boolean;
  readonly handleSaveCardImage: () => void;
  readonly handleShareCardImage: () => void;
} {
  const { cardPreview, filename, nativeTitle, announceStatus } = params;
  const isMountedRef = useRef(true);
  const [isSharingCardImage, setIsSharingCardImage] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const canSaveCardImage =
    cardPreview.status === 'ready' && cardPreview.previewUrl !== null && cardPreview.blob !== null;
  const canShareCardImage = canSaveCardImage && canNativeSharePngFiles();

  const handleSaveCardImage = useCallback((): void => {
    if (!cardPreview.previewUrl) {
      return;
    }
    triggerObjectUrlDownload(cardPreview.previewUrl, filename);
    announceStatus('Card image saved.');
  }, [announceStatus, cardPreview.previewUrl, filename]);

  const handleShareCardImage = useCallback((): void => {
    if (!cardPreview.blob || isSharingCardImage) {
      return;
    }
    const pngFile = new File([cardPreview.blob], filename, { type: 'image/png' });
    setIsSharingCardImage(true);
    announceStatus(null);
    void triggerNativeShare({
      title: nativeTitle,
      files: [pngFile],
    })
      .then((outcome) => {
        if (!isMountedRef.current) {
          return;
        }
        if (outcome === 'shared') {
          announceStatus('Card image shared.');
        } else if (outcome === 'unsupported' && cardPreview.previewUrl) {
          triggerObjectUrlDownload(cardPreview.previewUrl, filename);
          announceStatus('Card image saved — ready to attach in your app.');
        }
      })
      .finally(() => {
        if (isMountedRef.current) {
          setIsSharingCardImage(false);
        }
      });
  }, [announceStatus, cardPreview.blob, cardPreview.previewUrl, filename, isSharingCardImage, nativeTitle]);

  return {
    canSaveCardImage,
    canShareCardImage,
    isSharingCardImage,
    handleSaveCardImage,
    handleShareCardImage,
  };
}
