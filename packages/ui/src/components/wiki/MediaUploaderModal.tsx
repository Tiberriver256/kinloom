import type { ArchivalMediaKind } from '@kinloom/core';
import { useMachine } from '@xstate/react';
import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import { mediaUploadMachine } from '../../machines/mediaUploadMachine.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import { isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import { parseNaturalHistoricalDate } from './entityForms/personFormAssist.js';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface MediaUploaderModalProps {
  open: boolean;
  defaultPersonId?: string;
  defaultEventId?: string;
  allowAudioVideo?: boolean;
  onClose: () => void;
  onUploaded?: (mediaId: string) => void;
}

export const MediaUploaderModal: React.FC<MediaUploaderModalProps> = ({
  open,
  defaultPersonId,
  defaultEventId,
  allowAudioVideo = true,
  onClose,
  onUploaded,
}) => {
  const { dataSource, bundle, peopleById, siteConfig, reloadArchive } = useArchiveData();
  const dateFeedbackId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [personId, setPersonId] = useState(defaultPersonId ?? '');
  const [kind, setKind] = useState<ArchivalMediaKind>('family_photo');
  const [caption, setCaption] = useState('');
  const [dateEdtf, setDateEdtf] = useState('');
  const [dateTouched, setDateTouched] = useState(false);
  const [summary, setSummary] = useState('Added family photo');

  const [snapshot, send, actorRef] = useMachine(mediaUploadMachine, {
    input: {
      dataSource,
      allowAudioVideo,
      maxUploadBytes: siteConfig.wiki?.maxUploadBytes,
    },
  });

  const callbacksRef = useRef({ reloadArchive, onUploaded });
  useEffect(() => {
    callbacksRef.current = { reloadArchive, onUploaded };
  }, [reloadArchive, onUploaded]);

  useEffect(() => {
    let prevComplete = false;
    const subscription = actorRef.subscribe((state) => {
      const nowComplete = state.matches('complete') && Boolean(state.context.mediaId);
      if (nowComplete && !prevComplete && state.context.mediaId) {
        callbacksRef.current.reloadArchive();
        callbacksRef.current.onUploaded?.(state.context.mediaId);
      }
      prevComplete = nowComplete;
    });
    return (): void => {
      subscription.unsubscribe();
    };
  }, [actorRef]);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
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
  const isComplete = snapshot.matches('complete');
  const isRejected = snapshot.matches('rejectedInvalid');
  const isRetryable = snapshot.matches('failedRetryable');
  const dateParsed = parseNaturalHistoricalDate(dateEdtf);
  const showDateInvalid = dateTouched && dateParsed.status === 'invalid';
  const showDateValid = dateParsed.status === 'valid' || dateParsed.status === 'suggestion';

  const acceptAttr = allowAudioVideo
    ? 'image/jpeg,image/png,image/webp,application/pdf,video/mp4,video/webm,audio/mpeg,audio/mp4,audio/ogg,audio/wav'
    : 'image/jpeg,image/png,image/webp,application/pdf';

  const handleStartUpload = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!selectedFile) {
      return;
    }
    if (dateParsed.status === 'invalid') {
      setDateTouched(true);
      return;
    }
    const normalizedDate =
      dateParsed.status === 'valid' || dateParsed.status === 'suggestion'
        ? dateParsed.normalized
        : dateEdtf.trim();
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
            {targetIsLiving && (
              <div className={cx(wikiPanelStyles, 'wiki-status-banner is-warning')} role="alert">
                <p>
                  <strong>{KINLOOM_VOCABULARY.wiki.livingPrivacyRuleTitle}</strong> Portraits and photographs
                  cannot be attached to living people. Choose a deceased ancestor or historical record
                  instead.
                </p>
              </div>
            )}

            {isBusy && (
              <output className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} aria-live="polite">
                <p>
                  {snapshot.matches('hashingSha256') && 'Preparing file for upload…'}
                  {snapshot.matches('uploading') && 'Uploading file to the family archive…'}
                  {snapshot.matches('attaching') && 'Saving photo to the archive…'}
                </p>
                <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
                  <button
                    type="button"
                    className={cx(controlStyles, 'pill-btn')}
                    onClick={() => {
                      send({ type: 'CANCEL' });
                    }}
                  >
                    Cancel Upload
                  </button>
                </div>
              </output>
            )}

            {isRejected && (
              <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
                <p>
                  <strong>Upload blocked:</strong>{' '}
                  {snapshot.context.rejectionMessage ?? 'File failed archival upload validation.'}
                </p>
                <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
                  <button
                    type="button"
                    className={cx(controlStyles, 'pill-btn')}
                    onClick={() => {
                      send({ type: 'RESET' });
                    }}
                  >
                    Choose Another File
                  </button>
                </div>
              </div>
            )}

            {isRetryable && (
              <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
                <div>
                  <strong>Upload interrupted:</strong> {snapshot.context.retryableError}
                </div>
                <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
                  <button
                    type="button"
                    className={cx(controlStyles, 'pill-btn active')}
                    onClick={() => {
                      send({ type: 'RETRY' });
                    }}
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    className={cx(controlStyles, 'pill-btn')}
                    onClick={() => {
                      send({ type: 'CANCEL' });
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {isComplete && (
              <output className={cx(wikiPanelStyles, 'wiki-status-banner is-success')} aria-live="polite">
                <div>Uploaded and attached media to the archive.</div>
                <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
                  <button
                    type="button"
                    className={cx(controlStyles, 'pill-btn')}
                    onClick={() => {
                      setSelectedFile(null);
                      setCaption('');
                      setDateEdtf('');
                      setDateTouched(false);
                      send({ type: 'RESET' });
                    }}
                  >
                    Upload Another
                  </button>
                  <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onClose}>
                    Done
                  </button>
                </div>
              </output>
            )}

            <div className={cx(wikiFormStyles, 'wiki-edit-form')}>
              <label className={cx(wikiFormStyles, 'wiki-field')}>
                <span className={cx(wikiFormStyles, 'wiki-field-label')}>
                  Choose a photo, document{allowAudioVideo ? ', or video' : ''}
                </span>
                <input
                  type="file"
                  accept={acceptAttr}
                  className={cx(wikiFormStyles, 'wiki-input')}
                  disabled={isBusy}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setSelectedFile(file);
                    if (file && !caption) {
                      setCaption(file.name.replace(/\.[^.]+$/, '').replaceAll(/[-_]+/g, ' '));
                    }
                    if (file?.type.startsWith('video/')) {
                      setKind('video_story');
                    } else if (file?.type.startsWith('audio/')) {
                      setKind('audio_oral_history');
                    }
                  }}
                />
              </label>

              <div className={cx(wikiFormStyles, 'wiki-field-grid')}>
                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>Type of item</span>
                  <select
                    className={cx(wikiFormStyles, 'wiki-input')}
                    value={kind}
                    disabled={isBusy}
                    onChange={(e) => {
                      setKind(e.target.value as ArchivalMediaKind);
                    }}
                  >
                    <option value="portrait">{MEDIA_KIND_LABELS.portrait}</option>
                    <option value="family_photo">{MEDIA_KIND_LABELS.family_photo}</option>
                    <option value="record_scan">{MEDIA_KIND_LABELS.record_scan}</option>
                    <option value="headstone">{MEDIA_KIND_LABELS.headstone}</option>
                    <option value="document_scan">{MEDIA_KIND_LABELS.document_scan}</option>
                    <option value="milestone">{MEDIA_KIND_LABELS.milestone}</option>
                    {allowAudioVideo && <option value="video_story">{MEDIA_KIND_LABELS.video_story}</option>}
                    {allowAudioVideo && (
                      <option value="audio_oral_history">{MEDIA_KIND_LABELS.audio_oral_history}</option>
                    )}
                  </select>
                </label>

                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>
                    Who is in this photo? (deceased only)
                  </span>
                  <select
                    className={cx(wikiFormStyles, 'wiki-input')}
                    value={personId}
                    disabled={isBusy}
                    onChange={(e) => {
                      setPersonId(e.target.value);
                    }}
                  >
                    <option value="">General archive media</option>
                    {(bundle?.people ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                        {p.is_living ? ' (Living — blocked)' : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <label className={cx(wikiFormStyles, 'wiki-field wiki-field-full')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>Caption</span>
                  <input
                    type="text"
                    className={cx(wikiFormStyles, 'wiki-input')}
                    placeholder="Describe who or what is shown…"
                    enterKeyHint="next"
                    value={caption}
                    disabled={isBusy}
                    onChange={(e) => {
                      setCaption(e.target.value);
                    }}
                  />
                </label>

                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>Approximate date (optional)</span>
                  <input
                    type="text"
                    className={cx(wikiFormStyles, 'wiki-input')}
                    placeholder="e.g. 1918 or 1945-06"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="next"
                    aria-invalid={showDateInvalid ? 'true' : undefined}
                    aria-describedby={showDateValid || showDateInvalid ? dateFeedbackId : undefined}
                    value={dateEdtf}
                    disabled={isBusy}
                    onChange={(e) => {
                      setDateEdtf(e.target.value);
                    }}
                    onBlur={() => {
                      setDateTouched(true);
                    }}
                  />
                  {showDateValid && (
                    <span id={dateFeedbackId} className={cx(wikiFormStyles, 'wiki-date-feedback is-valid')}>
                      ✓ {dateParsed.humanLabel}
                    </span>
                  )}
                  {showDateInvalid && (
                    <span
                      id={dateFeedbackId}
                      className={cx(wikiFormStyles, 'wiki-date-feedback is-invalid')}
                      role="alert"
                    >
                      {dateParsed.hint}
                    </span>
                  )}
                </label>

                <label className={cx(wikiFormStyles, 'wiki-field')}>
                  <span className={cx(wikiFormStyles, 'wiki-field-label')}>Short note</span>
                  <input
                    type="text"
                    className={cx(wikiFormStyles, 'wiki-input')}
                    enterKeyHint="done"
                    value={summary}
                    disabled={isBusy}
                    onChange={(e) => {
                      setSummary(e.target.value);
                    }}
                  />
                </label>
              </div>
            </div>
          </div>

          <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
            <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint')} role="status" aria-live="polite">
              {isBusy
                ? 'Uploading to archive…'
                : !selectedFile
                  ? 'Select a photo or document file to upload.'
                  : showDateInvalid
                    ? 'Enter a valid approximate date (e.g. 1918 or June 1945).'
                    : '✓ Ready to upload'}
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
