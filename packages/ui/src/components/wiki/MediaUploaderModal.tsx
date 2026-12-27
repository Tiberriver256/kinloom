import type { ArchivalMediaKind } from '@kinloom/core';
import { useMachine } from '@xstate/react';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import { mediaUploadMachine } from '../../machines/mediaUploadMachine.js';
import overlayStyles from '../../styles/Overlays.module.css';
import { isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import { parseNaturalHistoricalDate } from './entityForms/personFormAssist.js';
import {
  deriveUploadDateNormalized,
  MediaUploadFormFields,
  MediaUploadStatusBanners,
  resolveMediaFooterHint,
} from './MediaUploaderParts.js';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface MediaUploaderModalProps {
  open: boolean;
  defaultPersonId?: string;
  defaultEventId?: string;
  allowAudioVideo?: boolean;
  initialFile?: File | null | undefined;
  initialCaption?: string | undefined;
  onClose: () => void;
  onUploaded?: (mediaId: string) => void;
}

function inferArchivalMediaKind(file: File | null | undefined): ArchivalMediaKind {
  if (!file) {
    return 'family_photo';
  }
  if (file.type.startsWith('video/')) {
    return 'video_story';
  }
  if (file.type.startsWith('audio/')) {
    return 'audio_oral_history';
  }
  if (file.type === 'application/pdf') {
    return 'document_scan';
  }
  return 'family_photo';
}

function deriveCaptionFromFilename(fileName: string): string {
  return fileName
    .replace(/\.[^.]+$/, '')
    .replaceAll(/[-_]+/g, ' ')
    .trim();
}

function getBusyStageLabel(snapshot: {
  matches: (state: 'hashingSha256' | 'uploading' | 'attaching') => boolean;
}): string {
  if (snapshot.matches('hashingSha256')) {
    return 'Preparing file for upload…';
  }
  if (snapshot.matches('uploading')) {
    return 'Uploading file to the family archive…';
  }
  if (snapshot.matches('attaching')) {
    return 'Saving photo to the archive…';
  }
  return '';
}

export const MediaUploaderModal: React.FC<MediaUploaderModalProps> = ({
  open,
  defaultPersonId,
  defaultEventId,
  allowAudioVideo = true,
  initialFile = null,
  initialCaption,
  onClose,
  onUploaded,
}) => {
  const { dataSource, bundle, peopleById, siteConfig, reloadArchive } = useArchiveData();
  const onboarding = useOptionalOnboarding();
  const recordOnboardingSignal = onboarding?.recordSignal;
  const dateFeedbackId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(() => initialFile ?? null);
  const [personId, setPersonId] = useState(defaultPersonId ?? '');
  const [kind, setKind] = useState<ArchivalMediaKind>(() => inferArchivalMediaKind(initialFile));
  const [caption, setCaption] = useState(() => {
    const trimmed = initialCaption?.trim();
    if (trimmed) {
      return trimmed;
    }
    return initialFile ? deriveCaptionFromFilename(initialFile.name) : '';
  });
  const [dateEdtf, setDateEdtf] = useState('');
  const [dateTouched, setDateTouched] = useState(false);
  const [summary, setSummary] = useState('Added family photo');

  const appliedInitialKeyRef = useRef<string | null>(
    initialFile ? `${initialFile.name}:${initialFile.size}:${initialCaption ?? ''}` : null
  );
  useEffect(() => {
    if (!open || !initialFile) {
      return;
    }
    const nextKey = `${initialFile.name}:${initialFile.size}:${initialCaption ?? ''}`;
    if (appliedInitialKeyRef.current === nextKey) {
      return;
    }
    appliedInitialKeyRef.current = nextKey;
    setSelectedFile(initialFile);
    setKind(inferArchivalMediaKind(initialFile));
    const trimmed = initialCaption?.trim();
    setCaption(trimmed || deriveCaptionFromFilename(initialFile.name));
  }, [open, initialFile, initialCaption]);

  const [snapshot, send, actorRef] = useMachine(mediaUploadMachine, {
    input: {
      dataSource,
      allowAudioVideo,
      maxUploadBytes: siteConfig.wiki?.maxUploadBytes,
    },
  });

  const callbacksRef = useRef({ reloadArchive, onUploaded, recordOnboardingSignal });
  useEffect(() => {
    callbacksRef.current = { reloadArchive, onUploaded, recordOnboardingSignal };
  }, [reloadArchive, onUploaded, recordOnboardingSignal]);

  useEffect(() => {
    let prevComplete = false;
    const subscription = actorRef.subscribe((state) => {
      const nowComplete = state.matches('complete') && Boolean(state.context.mediaId);
      if (nowComplete && !prevComplete && state.context.mediaId) {
        callbacksRef.current.recordOnboardingSignal?.('media_uploaded');
        callbacksRef.current.reloadArchive();
        callbacksRef.current.onUploaded?.(state.context.mediaId);
      }
      prevComplete = nowComplete;
    });
    return (): void => {
      subscription.unsubscribe();
    };
  }, [actorRef]);

  const isBusy = snapshot.hasTag('busy');

  const handleClose = useCallback((): void => {
    if (isBusy) {
      send({ type: 'CANCEL' });
    }
    onClose();
  }, [isBusy, send, onClose]);

  const dialogRef = useDialogFocusTrap({
    open,
    onClose: handleClose,
    initialFocusRef: closeBtnRef,
  });

  if (!open) {
    return null;
  }

  const targetPerson = personId ? peopleById.get(personId) : undefined;
  const targetIsLiving = Boolean(targetPerson?.is_living);
  const dateParsed = parseNaturalHistoricalDate(dateEdtf);
  const showDateInvalid = dateTouched && dateParsed.status === 'invalid';
  const showDateValid = dateParsed.status === 'valid' || dateParsed.status === 'suggestion';

  const handleFileSelect = (file: File | null): void => {
    setSelectedFile(file);
    if (file && !caption) {
      setCaption(file.name.replace(/\.[^.]+$/, '').replaceAll(/[-_]+/g, ' '));
    }
    if (file?.type.startsWith('video/')) {
      setKind('video_story');
    } else if (file?.type.startsWith('audio/')) {
      setKind('audio_oral_history');
    }
  };

  const handleStartUpload = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!selectedFile) {
      return;
    }
    if (dateParsed.status === 'invalid') {
      setDateTouched(true);
      return;
    }
    const normalizedDate = deriveUploadDateNormalized(dateParsed, dateEdtf);
    send({
      type: 'SELECT_FILE',
      file: selectedFile,
      targets: {
        personIds: personId ? [personId] : [],
        eventId: defaultEventId ?? null,
      },
      targetHasLiving: targetIsLiving,
      allowAudioVideo,
      metadata: {
        kind,
        caption: caption.trim() || selectedFile.name,
        summary: summary.trim() || `Upload ${selectedFile.name}`,
        dateEdtf: normalizedDate || undefined,
      },
    });
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop')}
      aria-label={KINLOOM_VOCABULARY.wiki.uploadDialogAria}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close media uploader"
        onClick={handleClose}
      />
      <div className={cx(wikiFormStyles, 'wiki-modal-card')}>
        <div className={cx(wikiFormStyles, 'wiki-modal-header')}>
          <h2>{KINLOOM_VOCABULARY.wiki.uploadDialogTitle}</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(wikiFormStyles, 'wiki-btn-ghost')}
            onClick={handleClose}
          >
            Close
          </button>
        </div>

        <form
          ref={formRef}
          noValidate
          className={cx(wikiFormStyles, 'wiki-edit-drawer-form')}
          onSubmit={handleStartUpload}
          onKeyDown={(e) => {
            if (isTextareaSubmitShortcut(e.nativeEvent) && selectedFile && !isBusy) {
              e.preventDefault();
              formRef.current?.requestSubmit();
            }
          }}
        >
          <div className={cx(wikiFormStyles, 'wiki-modal-body')}>
            <MediaUploadStatusBanners
              targetIsLiving={targetIsLiving}
              isBusy={isBusy}
              busyStageLabel={getBusyStageLabel(snapshot)}
              isRejected={snapshot.matches('rejectedInvalid')}
              rejectionMessage={snapshot.context.rejectionMessage}
              isRetryable={snapshot.matches('failedRetryable')}
              retryableError={snapshot.context.retryableError}
              isComplete={snapshot.matches('complete')}
              onCancel={() => {
                send({ type: 'CANCEL' });
              }}
              onReset={() => {
                send({ type: 'RESET' });
              }}
              onRetry={() => {
                send({ type: 'RETRY' });
              }}
              onUploadAnother={() => {
                setSelectedFile(null);
                setCaption('');
                setDateEdtf('');
                setDateTouched(false);
                send({ type: 'RESET' });
              }}
              onDone={onClose}
            />

            <MediaUploadFormFields
              allowAudioVideo={allowAudioVideo}
              isBusy={isBusy}
              selectedFile={selectedFile}
              kind={kind}
              personId={personId}
              people={bundle?.people ?? []}
              caption={caption}
              dateEdtf={dateEdtf}
              dateParsed={dateParsed}
              showDateValid={showDateValid}
              showDateInvalid={showDateInvalid}
              dateFeedbackId={dateFeedbackId}
              summary={summary}
              onFileSelect={handleFileSelect}
              onKindChange={setKind}
              onPersonChange={setPersonId}
              onCaptionChange={setCaption}
              onDateChange={setDateEdtf}
              onDateBlur={() => {
                setDateTouched(true);
              }}
              onSummaryChange={setSummary}
            />
          </div>

          <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
            <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint')} role="status" aria-live="polite">
              {resolveMediaFooterHint(isBusy, Boolean(selectedFile), showDateInvalid)}
            </span>
            <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
              <button type="button" className={cx(wikiFormStyles, 'wiki-btn-ghost')} onClick={handleClose}>
                Cancel
              </button>
              <button
                type="submit"
                className={cx(wikiChromeStyles, 'wiki-btn-primary')}
                disabled={!selectedFile || isBusy}
              >
                {isBusy ? 'Uploading…' : 'Upload Photo'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </dialog>
  );
};
