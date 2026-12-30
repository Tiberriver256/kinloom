import type { ArchivalMediaKind, Person } from '@kinloom/core';
import { CHANGE_TITLE_MAX_LENGTH } from '@kinloom/core/changesets';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY, MEDIA_KIND_LABELS } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { Select } from '../Select.js';
import type { ParsedHistoricalDate } from './entityForms/personFormAssist.js';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export function getMediaAcceptAttr(allowAudioVideo: boolean): string {
  return allowAudioVideo
    ? 'image/jpeg,image/png,image/webp,application/pdf,video/mp4,video/webm,audio/mpeg,audio/mp4,audio/ogg,audio/wav'
    : 'image/jpeg,image/png,image/webp,application/pdf';
}

export function resolveMediaFooterHint(isBusy: boolean, hasFile: boolean, showDateInvalid: boolean): string {
  if (isBusy) {
    return 'Uploading to archive…';
  }
  if (!hasFile) {
    return 'Select a photo or document file to upload.';
  }
  if (showDateInvalid) {
    return 'Enter a valid approximate date (e.g. 1918 or June 1945).';
  }
  return '✓ Ready to upload';
}

export function deriveUploadDateNormalized(parsed: ParsedHistoricalDate, rawDate: string): string {
  return parsed.status === 'valid' || parsed.status === 'suggestion' ? parsed.normalized : rawDate.trim();
}

export interface MediaUploadStatusBannersProps {
  readonly targetIsLiving: boolean;
  readonly isBusy: boolean;
  readonly busyStageLabel: string;
  readonly isRejected: boolean;
  readonly rejectionMessage?: string | null | undefined;
  readonly isRetryable: boolean;
  readonly retryableError?: string | null | undefined;
  readonly isComplete: boolean;
  readonly onCancel: () => void;
  readonly onReset: () => void;
  readonly onRetry: () => void;
  readonly onUploadAnother: () => void;
  readonly onDone: () => void;
}

export const MediaUploadStatusBanners: React.FC<MediaUploadStatusBannersProps> = ({
  targetIsLiving,
  isBusy,
  busyStageLabel,
  isRejected,
  rejectionMessage,
  isRetryable,
  retryableError,
  isComplete,
  onCancel,
  onReset,
  onRetry,
  onUploadAnother,
  onDone,
}) => (
  <>
    {targetIsLiving && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-warning')} role="alert">
        <p>
          <strong>{KINLOOM_VOCABULARY.wiki.livingPrivacyRuleTitle}</strong> Media files cannot be attached to
          living people in this archive configuration. Choose a deceased ancestor or general archive media
          instead.
        </p>
      </div>
    )}

    {isBusy && (
      <output className={cx(wikiPanelStyles, 'wiki-status-banner is-info')} aria-live="polite">
        <p>{busyStageLabel}</p>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onCancel}>
            Cancel Upload
          </button>
        </div>
      </output>
    )}

    {isRejected && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
        <p>
          <strong>Upload blocked:</strong> {rejectionMessage ?? 'File failed archival upload validation.'}
        </p>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onReset}>
            Choose Another File
          </button>
        </div>
      </div>
    )}

    {isRetryable && (
      <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
        <div>
          <strong>Upload interrupted:</strong> {retryableError}
        </div>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onRetry}>
            Retry
          </button>
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    )}

    {isComplete && (
      <output className={cx(wikiPanelStyles, 'wiki-status-banner is-success')} aria-live="polite">
        <div>Uploaded and attached media to the archive.</div>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onUploadAnother}>
            Upload Another
          </button>
          <button type="button" className={cx(controlStyles, 'pill-btn active')} onClick={onDone}>
            Done
          </button>
        </div>
      </output>
    )}
  </>
);

export interface MediaUploadFormFieldsProps {
  readonly allowAudioVideo: boolean;
  readonly livingUploadsBlocked?: boolean | undefined;
  readonly isBusy: boolean;
  readonly selectedFile?: File | null | undefined;
  readonly kind: ArchivalMediaKind;
  readonly personId: string;
  readonly people: readonly Person[];
  readonly caption: string;
  readonly dateEdtf: string;
  readonly dateParsed: ParsedHistoricalDate;
  readonly showDateValid: boolean;
  readonly showDateInvalid: boolean;
  readonly dateFeedbackId: string;
  readonly summary: string;
  readonly onFileSelect: (file: File | null) => void;
  readonly onKindChange: (kind: ArchivalMediaKind) => void;
  readonly onPersonChange: (personId: string) => void;
  readonly onCaptionChange: (caption: string) => void;
  readonly onDateChange: (dateEdtf: string) => void;
  readonly onDateBlur: () => void;
  readonly onSummaryChange: (summary: string) => void;
}

export const MediaUploadFormFields: React.FC<MediaUploadFormFieldsProps> = ({
  allowAudioVideo,
  livingUploadsBlocked = true,
  isBusy,
  selectedFile = null,
  kind,
  personId,
  people,
  caption,
  dateEdtf,
  dateParsed,
  showDateValid,
  showDateInvalid,
  dateFeedbackId,
  summary,
  onFileSelect,
  onKindChange,
  onPersonChange,
  onCaptionChange,
  onDateChange,
  onDateBlur,
  onSummaryChange,
}) => (
  <div className={cx(wikiFormStyles, 'wiki-edit-form')}>
    <label className={cx(wikiFormStyles, 'wiki-field')}>
      <span className={cx(wikiFormStyles, 'wiki-field-label')}>
        Choose a photo, document{allowAudioVideo ? ', audio, or video' : ''}
      </span>
      <input
        type="file"
        accept={getMediaAcceptAttr(allowAudioVideo)}
        className={cx(wikiFormStyles, 'wiki-input')}
        disabled={isBusy}
        onChange={(e) => {
          onFileSelect(e.target.files?.[0] ?? null);
        }}
      />
      <span className={cx(wikiFormStyles, 'wiki-field-helper')}>
        JPEG, PNG, WebP (up to 15 MB; EXIF/GPS stripped automatically), PDF (up to 25 MB)
        {allowAudioVideo ? ', MP4/WebM/MP3/M4A/OGG/WAV (up to 100 MB)' : ''}. Metadata in PDFs and audio/video
        files is not stripped.
      </span>
      {selectedFile && (
        <span className={cx(wikiFormStyles, 'wiki-relative-hint')} data-testid="media-uploader-selected-file">
          Attached file: <strong>{selectedFile.name}</strong> (
          {Math.max(1, Math.round(selectedFile.size / 1024))} KB)
        </span>
      )}
    </label>

    <div className={cx(wikiFormStyles, 'wiki-field-grid')}>
      <label className={cx(wikiFormStyles, 'wiki-field')}>
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>Type of item</span>
        <Select
          value={kind}
          disabled={isBusy}
          onChange={(e) => {
            onKindChange(e.target.value as ArchivalMediaKind);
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
        </Select>
      </label>

      <label className={cx(wikiFormStyles, 'wiki-field')}>
        <span className={cx(wikiFormStyles, 'wiki-field-label')}>
          Who is in this item?{livingUploadsBlocked ? ' (deceased only)' : ''}
        </span>
        <Select
          value={personId}
          disabled={isBusy}
          onChange={(e) => {
            onPersonChange(e.target.value);
          }}
        >
          <option value="">General archive media</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
              {p.is_living && livingUploadsBlocked ? ' (Living — blocked)' : ''}
            </option>
          ))}
        </Select>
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
            onCaptionChange(e.target.value);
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
            onDateChange(e.target.value);
          }}
          onBlur={onDateBlur}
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
          maxLength={CHANGE_TITLE_MAX_LENGTH}
          enterKeyHint="done"
          value={summary}
          disabled={isBusy}
          onChange={(e) => {
            onSummaryChange(e.target.value);
          }}
        />
      </label>
    </div>
  </div>
);
