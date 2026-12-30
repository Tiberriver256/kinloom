import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ConsumeShareIntakeResult } from '../../browser/shareIntakeStore.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import overlayStyles from '../../styles/Overlays.module.css';
import styles from './ShareTargetIntakeModal.module.css';

export interface ShareTargetIntakeModalProps {
  readonly open: boolean;
  readonly intakeResult: ConsumeShareIntakeResult | null;
  readonly loading?: boolean | undefined;
  readonly canUploadArchive: boolean;
  readonly isSignedInMember?: boolean | undefined;
  readonly needsSignIn: boolean;
  readonly onClose: () => void;
  readonly onRequestSignIn?: (() => void) | undefined;
  readonly onUploadToArchive: (file: File | null, caption: string) => void;
}

export function formatSharedFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

export function formatSharedFileKindLabel(file: File): string {
  const mime = file.type.toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    return 'JPEG Photo';
  }
  if (mime === 'image/png') {
    return 'PNG Photo';
  }
  if (mime === 'image/webp') {
    return 'WebP Photo';
  }
  if (mime === 'application/pdf') {
    return 'PDF Document';
  }
  if (mime.startsWith('video/')) {
    return 'Video';
  }
  if (mime.startsWith('audio/')) {
    return 'Audio';
  }
  return 'File';
}

function formatSharedFileBadge(file: File): string {
  const mime = file.type.toLowerCase();
  if (mime === 'application/pdf') {
    return 'PDF';
  }
  if (mime.startsWith('video/')) {
    return 'VID';
  }
  if (mime.startsWith('audio/')) {
    return 'AUD';
  }
  return 'FILE';
}

export function deriveInitialShareCaption(intakeResult: ConsumeShareIntakeResult | null): string {
  if (intakeResult?.status !== 'ready') {
    return '';
  }
  const title = intakeResult.payload.title.trim();
  if (title) {
    return title;
  }
  const text = intakeResult.payload.text.trim();
  if (text) {
    return text;
  }
  const firstFile = intakeResult.payload.files[0];
  if (firstFile) {
    return firstFile.name
      .replace(/\.[^.]+$/, '')
      .replaceAll(/[-_]+/g, ' ')
      .trim();
  }
  return '';
}

function getFallbackStatusMessage(result: ConsumeShareIntakeResult): string {
  switch (result.status) {
    case 'expired':
      return 'This shared item expired after five minutes and was cleared automatically. Share it again or choose the file directly.';
    case 'too_large':
      if (result.fileName && typeof result.fileSize === 'number') {
        return `${result.fileName} (${formatSharedFileSize(result.fileSize)}) exceeds this archive’s upload limit of ${formatSharedFileSize(result.maxUploadBytes)}.`;
      }
      return `The shared file exceeds this archive’s upload limit of ${formatSharedFileSize(result.maxUploadBytes)}.`;
    case 'server_fallback':
      return 'Your browser sent the share before the app service worker was active. Select the file directly in the uploader to continue.';
    case 'missing':
      return 'This shared handoff was already used or cleared. Share the file again or choose it directly.';
    case 'unavailable':
      return 'Temporary share storage is unavailable in this browser context. Choose the file directly in the uploader.';
    case 'ready':
      return '';
  }
}

interface ShareTargetReadyBodyProps {
  readonly primaryFile: File | null;
  readonly extraFileCount: number;
  readonly previewUrl: string | null;
  readonly caption: string;
  readonly captionInputId: string;
  readonly canUploadArchive: boolean;
  readonly isSignedInMember: boolean;
  readonly needsSignIn: boolean;
  readonly onCaptionChange: (value: string) => void;
  readonly onRequestSignIn?: (() => void) | undefined;
  readonly onUploadToArchive: (file: File | null, caption: string) => void;
}

const ShareTargetReadyBody: React.FC<ShareTargetReadyBodyProps> = ({
  primaryFile,
  extraFileCount,
  previewUrl,
  caption,
  captionInputId,
  canUploadArchive,
  isSignedInMember,
  needsSignIn,
  onCaptionChange,
  onRequestSignIn,
  onUploadToArchive,
}) => (
  <>
    {primaryFile && (
      <div className={cx(styles, 'share-intake-preview')}>
        <div className={cx(styles, 'share-intake-thumb')}>
          {previewUrl ? (
            <img
              src={previewUrl}
              alt={caption.trim() || primaryFile.name}
              className={cx(styles, 'share-intake-thumb-img')}
            />
          ) : (
            <span className={cx(styles, 'share-intake-thumb-badge')}>
              {formatSharedFileBadge(primaryFile)}
            </span>
          )}
        </div>
        <div className={cx(styles, 'share-intake-file-meta')}>
          <p className={cx(styles, 'share-intake-filename')}>{primaryFile.name}</p>
          <p className={cx(styles, 'share-intake-file-sub')}>
            {formatSharedFileKindLabel(primaryFile)} · {formatSharedFileSize(primaryFile.size)}
            {extraFileCount > 0 ? ` · +${extraFileCount} more` : ''}
          </p>
        </div>
      </div>
    )}

    {(canUploadArchive || needsSignIn) && (
      <div className={cx(styles, 'share-intake-field')}>
        <label htmlFor={captionInputId} className={cx(styles, 'share-intake-label')}>
          Caption
        </label>
        <input
          id={captionInputId}
          type="text"
          className={cx(styles, 'share-intake-input')}
          placeholder="Add a caption for this shared item…"
          value={caption}
          onChange={(e) => onCaptionChange(e.target.value)}
        />
      </div>
    )}

    {needsSignIn ? (
      <div className={cx(styles, 'share-intake-actions-section')}>
        <p className={cx(styles, 'share-intake-status')} role="status">
          Sign in as an archive editor to attach this shared file.
        </p>
        {onRequestSignIn && (
          <button type="button" className={cx(styles, 'share-intake-btn-primary')} onClick={onRequestSignIn}>
            <span className={cx(styles, 'share-intake-btn-label')}>Sign In to Upload</span>
            <span className={cx(styles, 'share-intake-btn-desc')}>
              Signing in reloads this page, so share or choose this file again after you sign in.
            </span>
          </button>
        )}
      </div>
    ) : !canUploadArchive ? (
      <div className={cx(styles, 'share-intake-actions-section')}>
        <p
          className={cx(styles, 'share-intake-status')}
          role="status"
          data-testid="share-intake-readonly-status"
        >
          {isSignedInMember
            ? 'Your account has read-only access to this archive. Ask an archive administrator for editor permissions to upload shared files.'
            : 'This archive is read-only and does not accept direct file uploads.'}
        </p>
      </div>
    ) : (
      <div className={cx(styles, 'share-intake-actions-section')}>
        <p className={cx(styles, 'share-intake-prompt')}>Where should this file go?</p>
        <button
          type="button"
          className={cx(styles, 'share-intake-btn-primary')}
          data-testid="share-intake-upload-archive"
          onClick={() => onUploadToArchive(primaryFile, caption.trim())}
        >
          <span className={cx(styles, 'share-intake-btn-label')}>Upload to Family Archive</span>
          <span className={cx(styles, 'share-intake-btn-desc')}>Attach to a person, event, or story</span>
        </button>
      </div>
    )}
  </>
);

export const ShareTargetIntakeModal: React.FC<ShareTargetIntakeModalProps> = ({
  open,
  intakeResult,
  loading = false,
  canUploadArchive,
  isSignedInMember = false,
  needsSignIn,
  onClose,
  onRequestSignIn,
  onUploadToArchive,
}) => {
  const titleId = useId();
  const captionInputId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogFocusTrap({
    open,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  const primaryFile = intakeResult?.status === 'ready' ? (intakeResult.payload.files[0] ?? null) : null;
  const extraFileCount =
    intakeResult?.status === 'ready' ? Math.max(0, intakeResult.payload.files.length - 1) : 0;

  const initialCaption = useMemo(() => deriveInitialShareCaption(intakeResult), [intakeResult]);
  const [captionOverride, setCaptionOverride] = useState<{
    readonly result: ConsumeShareIntakeResult | null;
    readonly value: string;
  } | null>(null);
  const caption = captionOverride?.result === intakeResult ? captionOverride.value : initialCaption;

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (
      !primaryFile?.type.startsWith('image/') ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function'
    ) {
      setPreviewUrl(null);
      return undefined;
    }
    const objectUrl = URL.createObjectURL(primaryFile);
    setPreviewUrl(objectUrl);
    return (): void => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [primaryFile]);

  if (!open) {
    return null;
  }

  const isReady = intakeResult?.status === 'ready';

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      aria-labelledby={titleId}
      className={cx(overlayStyles, 'lightbox-backdrop')}
      data-testid="share-target-intake-modal"
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close shared media modal"
        onClick={onClose}
      />
      <section className={cx(styles, 'share-intake-card')}>
        <div className={cx(styles, 'share-intake-header')}>
          <h2 id={titleId} className={cx(styles, 'share-intake-title')}>
            Shared with Kinloom
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(styles, 'share-intake-close')}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {loading && (
          <output aria-live="polite" className={cx(styles, 'share-intake-status')}>
            Preparing shared file…
          </output>
        )}

        {!loading && intakeResult && !isReady && (
          <>
            <p className={cx(styles, 'share-intake-status')} role="status">
              {getFallbackStatusMessage(intakeResult)}
            </p>
            {canUploadArchive && (
              <div className={cx(styles, 'share-intake-actions-section')}>
                <button
                  type="button"
                  className={cx(styles, 'share-intake-btn-primary')}
                  onClick={() => onUploadToArchive(null, '')}
                >
                  <span className={cx(styles, 'share-intake-btn-label')}>Upload to Family Archive</span>
                  <span className={cx(styles, 'share-intake-btn-desc')}>
                    Choose a file from your device instead
                  </span>
                </button>
              </div>
            )}
          </>
        )}

        {!loading && isReady && (
          <ShareTargetReadyBody
            primaryFile={primaryFile}
            extraFileCount={extraFileCount}
            previewUrl={previewUrl}
            caption={caption}
            captionInputId={captionInputId}
            canUploadArchive={canUploadArchive}
            isSignedInMember={isSignedInMember}
            needsSignIn={needsSignIn}
            onCaptionChange={(value) => setCaptionOverride({ result: intakeResult, value })}
            onRequestSignIn={onRequestSignIn}
            onUploadToArchive={onUploadToArchive}
          />
        )}

        <p className={cx(styles, 'share-intake-footer')}>
          Temporary handoff is cleared from browser storage as soon as this dialog opens. Closing or reloading
          discards this file.
        </p>
      </section>
    </dialog>
  );
};
