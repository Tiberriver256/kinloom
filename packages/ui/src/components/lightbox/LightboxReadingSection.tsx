import type { MediaCallout } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalLightbox.module.css';
import { CalloutCopyLinkButton } from './LightboxShareControls.js';

export type HandwritingLanguageTab = 'english' | 'original';

export interface LightboxReadingSectionProps {
  readonly itemId: string;
  readonly transcription?: string | undefined;
  readonly translation?: string | undefined;
  readonly callouts?: readonly MediaCallout[] | undefined;
  readonly activeCalloutIndex: number | null;
  readonly isZoomable: boolean;
  readonly shareIsLiving?: boolean | undefined;
  readonly onSelectCallout: (index: number, callout: MediaCallout) => void;
  readonly onResetZoom: () => void;
  readonly onCalloutLinkCopied?: ((calloutLabel: string) => void) | undefined;
}

function resolveDisplayedReadingText(
  transcription: string,
  translation: string,
  activeTab: HandwritingLanguageTab
): string {
  if (transcription && translation) {
    return activeTab === 'english' ? translation : transcription;
  }
  return translation || transcription;
}

const ReadingLanguageToggle: React.FC<{
  readonly activeTab: HandwritingLanguageTab;
  readonly onSelectTab: (tab: HandwritingLanguageTab) => void;
}> = ({ activeTab, onSelectTab }) => (
  <div
    className={cx(styles, 'archival-lightbox-reading-toggle')}
    role="group"
    aria-label="Choose reading language"
  >
    <button
      type="button"
      className={cx(
        styles,
        activeTab === 'english'
          ? 'archival-lightbox-reading-tab archival-lightbox-reading-tab-active'
          : 'archival-lightbox-reading-tab'
      )}
      aria-pressed={activeTab === 'english'}
      onClick={() => {
        onSelectTab('english');
      }}
    >
      English
    </button>
    <button
      type="button"
      className={cx(
        styles,
        activeTab === 'original'
          ? 'archival-lightbox-reading-tab archival-lightbox-reading-tab-active'
          : 'archival-lightbox-reading-tab'
      )}
      aria-pressed={activeTab === 'original'}
      onClick={() => {
        onSelectTab('original');
      }}
    >
      Original
    </button>
  </div>
);

const ReadingCalloutList: React.FC<{
  readonly itemId: string;
  readonly callouts: readonly MediaCallout[];
  readonly activeCalloutIndex: number | null;
  readonly isZoomable: boolean;
  readonly shareIsLiving?: boolean | undefined;
  readonly onSelectCallout: (index: number, callout: MediaCallout) => void;
  readonly onResetZoom: () => void;
  readonly onCalloutLinkCopied?: ((calloutLabel: string) => void) | undefined;
}> = ({
  itemId,
  callouts,
  activeCalloutIndex,
  isZoomable,
  shareIsLiving = false,
  onSelectCallout,
  onResetZoom,
  onCalloutLinkCopied,
}) => {
  const activeCallout = activeCalloutIndex !== null ? (callouts[activeCalloutIndex] ?? null) : null;
  return (
    <div className={cx(styles, 'archival-lightbox-callouts')}>
      <div className={cx(styles, 'archival-lightbox-drawer-label')}>Highlights on this page</div>
      <ul className={cx(styles, 'archival-lightbox-callout-list')}>
        {callouts.map((callout, index) => {
          const isSelected = activeCalloutIndex === index;
          const calloutKey = callout.id ?? `${callout.label}:${callout.bbox.join(',')}`;
          return (
            <li key={calloutKey} className={cx(styles, 'archival-lightbox-callout-row')}>
              <button
                type="button"
                className={cx(
                  styles,
                  isSelected
                    ? 'archival-lightbox-callout-btn archival-lightbox-callout-btn-active'
                    : 'archival-lightbox-callout-btn'
                )}
                aria-pressed={isSelected}
                onClick={() => {
                  if (isZoomable) {
                    onSelectCallout(index, callout);
                  }
                }}
              >
                <span className={cx(styles, 'archival-lightbox-callout-index')} aria-hidden="true">
                  {index + 1}
                </span>
                <span className={cx(styles, 'archival-lightbox-callout-label')}>{callout.label}</span>
              </button>
              <CalloutCopyLinkButton
                itemId={itemId}
                callout={callout}
                index={index}
                isLiving={shareIsLiving}
                onCopied={onCalloutLinkCopied}
              />
            </li>
          );
        })}
      </ul>

      {activeCallout?.note && (
        <p className={cx(styles, 'archival-lightbox-callout-note')} data-testid="lightbox-callout-note">
          {activeCallout.note}
        </p>
      )}

      {isZoomable && (
        <button
          type="button"
          className={cx(styles, 'archival-lightbox-btn archival-lightbox-callout-reset')}
          onClick={onResetZoom}
        >
          Full page (Reset zoom)
        </button>
      )}
    </div>
  );
};

export const LightboxReadingSection: React.FC<LightboxReadingSectionProps> = ({
  itemId,
  transcription,
  translation,
  callouts,
  activeCalloutIndex,
  isZoomable,
  shareIsLiving = false,
  onSelectCallout,
  onResetZoom,
  onCalloutLinkCopied,
}) => {
  const headingId = useId();
  const [languageState, setLanguageState] = useState<{
    readonly itemId: string;
    readonly tab: HandwritingLanguageTab;
  }>({ itemId, tab: 'english' });

  const trimmedTranscription = transcription?.trim() ?? '';
  const trimmedTranslation = translation?.trim() ?? '';
  const hasCallouts = Boolean(callouts && callouts.length > 0);
  if (!trimmedTranscription && !trimmedTranslation && !hasCallouts) {
    return null;
  }

  const activeTab: HandwritingLanguageTab = languageState.itemId === itemId ? languageState.tab : 'english';
  const displayedText = resolveDisplayedReadingText(trimmedTranscription, trimmedTranslation, activeTab);

  return (
    <section
      className={cx(styles, 'archival-lightbox-reading')}
      aria-labelledby={headingId}
      data-testid="lightbox-reading-panel"
    >
      <div className={cx(styles, 'archival-lightbox-reading-header')}>
        <h4 id={headingId} className={cx(styles, 'archival-lightbox-reading-heading')}>
          Read the Handwriting
        </h4>
        {trimmedTranscription && trimmedTranslation && (
          <ReadingLanguageToggle
            activeTab={activeTab}
            onSelectTab={(tab) => {
              setLanguageState({ itemId, tab });
            }}
          />
        )}
      </div>

      {displayedText && (
        <div className={cx(styles, 'archival-lightbox-reading-card')}>
          <p className={cx(styles, 'archival-lightbox-reading-text')}>{displayedText}</p>
        </div>
      )}

      {hasCallouts && callouts && (
        <ReadingCalloutList
          itemId={itemId}
          callouts={callouts}
          activeCalloutIndex={activeCalloutIndex}
          isZoomable={isZoomable}
          shareIsLiving={shareIsLiving}
          onSelectCallout={onSelectCallout}
          onResetZoom={onResetZoom}
          onCalloutLinkCopied={onCalloutLinkCopied}
        />
      )}
    </section>
  );
};
