import type { TutorialTargetAction } from '@kinloom/core';
import type React from 'react';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx } from '../../lib/cx.js';
import {
  formatTutorialDuration,
  type ResolvedTutorialCatalog,
  type TutorialMediaDisplayMode,
} from '../../lib/tutorialModel.js';
import type { CompiledKinloomTutorialChapter } from '../../plugins/validatePlugins.js';
import { TutorialMediaStage } from './TutorialMediaStage.js';
import styles from './TutorialModal.module.css';

export interface TutorialModalHeaderProps {
  readonly titleId: string;
  readonly descId: string;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly activeChapterIndex: number;
  readonly activeChapterTitle: string;
  readonly mobileRailOpen: boolean;
  readonly onClose: () => void;
  readonly onToggleMobileRail: () => void;
}

export const TutorialModalHeader: React.FC<TutorialModalHeaderProps> = ({
  titleId,
  descId,
  completedCount,
  totalCount,
  activeChapterIndex,
  activeChapterTitle,
  mobileRailOpen,
  onClose,
  onToggleMobileRail,
}) => (
  <>
    <header className={cx(styles, 'tutorial-header')}>
      <div className={cx(styles, 'tutorial-header-top')}>
        <div className={cx(styles, 'tutorial-header-meta')}>
          <span className={cx(styles, 'tutorial-eyebrow')}>
            Archive Orientation · {completedCount} of {totalCount} complete
          </span>
          <h2 id={titleId} className={cx(styles, 'tutorial-title')}>
            Kinloom Archive Guide
          </h2>
        </div>
        <button type="button" className={cx(styles, 'tutorial-close-btn')} onClick={onClose}>
          Close
        </button>
      </div>
      <p id={descId} className={cx(styles, 'tutorial-desc')}>
        Calm, step-by-step orientation for reading family records, tracing places, and tending the archive.
        Reopen anytime from the Guide or Archive menu.
      </p>
    </header>

    <div className={cx(styles, 'tutorial-mobile-picker-bar')}>
      <button
        type="button"
        className={cx(styles, 'tutorial-mobile-picker-btn')}
        aria-expanded={mobileRailOpen}
        aria-label={buildAccessibleName(
          [
            `Chapter ${activeChapterIndex + 1} of ${totalCount}`,
            mobileRailOpen ? 'Hide chapters' : 'All chapters',
          ],
          activeChapterTitle
        )}
        onClick={onToggleMobileRail}
      >
        <span className={cx(styles, 'tutorial-mobile-picker-current')}>
          Chapter {activeChapterIndex + 1} of {totalCount}
        </span>
        <span>
          {mobileRailOpen ? 'Hide chapters' : 'All chapters'}{' '}
          <span aria-hidden="true">{mobileRailOpen ? '▴' : '▾'}</span>
        </span>
      </button>
    </div>
  </>
);

interface TutorialChapterRailItemProps {
  readonly chapter: CompiledKinloomTutorialChapter;
  readonly flatIndex: number;
  readonly isActive: boolean;
  readonly isDone: boolean;
  readonly onRegisterButton: (flatIndex: number, el: HTMLButtonElement | null) => void;
  readonly onSelectChapter: (chapterId: string) => void;
  readonly onRailKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, flatIndex: number) => void;
}

const TutorialChapterRailItem: React.FC<TutorialChapterRailItemProps> = ({
  chapter,
  flatIndex,
  isActive,
  isDone,
  onRegisterButton,
  onSelectChapter,
  onRailKeyDown,
}) => {
  const duration = formatTutorialDuration(chapter.estimatedSeconds);
  return (
    <li>
      <button
        ref={(el) => {
          onRegisterButton(flatIndex, el);
        }}
        type="button"
        className={cx(styles, `tutorial-rail-btn${isActive ? ' is-active' : ''}`)}
        aria-current={isActive ? 'true' : undefined}
        onClick={() => {
          onSelectChapter(chapter.id);
        }}
        onKeyDown={(event) => {
          onRailKeyDown(event, flatIndex);
        }}
      >
        <span className={cx(styles, 'tutorial-rail-btn-top')}>
          <span className={cx(styles, 'tutorial-rail-btn-title')}>{chapter.title}</span>
          {isDone && <span className={cx(styles, 'tutorial-done-badge')}>✓ Done</span>}
        </span>
        <span className={cx(styles, 'tutorial-rail-btn-meta')}>
          <span>
            {chapter.steps.length} {chapter.steps.length === 1 ? 'step' : 'steps'}
          </span>
          {duration && <span>{duration}</span>}
        </span>
      </button>
    </li>
  );
};

export interface TutorialChapterRailProps {
  readonly catalog: ResolvedTutorialCatalog;
  readonly activeChapterId: string;
  readonly completedSet: ReadonlySet<string>;
  readonly mobileRailOpen: boolean;
  readonly onRegisterButton: (flatIndex: number, el: HTMLButtonElement | null) => void;
  readonly onSelectChapter: (chapterId: string) => void;
  readonly onRailKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, flatIndex: number) => void;
}

export const TutorialChapterRail: React.FC<TutorialChapterRailProps> = ({
  catalog,
  activeChapterId,
  completedSet,
  mobileRailOpen,
  onRegisterButton,
  onSelectChapter,
  onRailKeyDown,
}) => (
  <nav
    aria-label="Tutorial chapters"
    className={cx(styles, `tutorial-rail${mobileRailOpen ? ' is-mobile-open' : ''}`)}
  >
    <div>
      <p className={cx(styles, 'tutorial-rail-group-label')}>Core Archive Guide</p>
      <ul className={cx(styles, 'tutorial-rail-list')}>
        {catalog.coreChapters.map((chapter, idx) => (
          <TutorialChapterRailItem
            key={chapter.id}
            chapter={chapter}
            flatIndex={idx}
            isActive={chapter.id === activeChapterId}
            isDone={completedSet.has(chapter.id)}
            onRegisterButton={onRegisterButton}
            onSelectChapter={onSelectChapter}
            onRailKeyDown={onRailKeyDown}
          />
        ))}
      </ul>
    </div>

    {catalog.pluginChapters.length > 0 && (
      <div>
        <p className={cx(styles, 'tutorial-rail-group-label')}>Installed Plugins</p>
        <ul className={cx(styles, 'tutorial-rail-list')}>
          {catalog.pluginChapters.map((chapter, idx) => (
            <TutorialChapterRailItem
              key={chapter.id}
              chapter={chapter}
              flatIndex={catalog.coreChapters.length + idx}
              isActive={chapter.id === activeChapterId}
              isDone={completedSet.has(chapter.id)}
              onRegisterButton={onRegisterButton}
              onSelectChapter={onSelectChapter}
              onRailKeyDown={onRailKeyDown}
            />
          ))}
        </ul>
      </div>
    )}
  </nav>
);

export interface TutorialStepStageProps {
  readonly stageRef: React.RefObject<HTMLElement | null>;
  readonly activeChapter: CompiledKinloomTutorialChapter;
  readonly activeStep: CompiledKinloomTutorialChapter['steps'][number];
  readonly clampedStepIndex: number;
  readonly isChapterComplete: boolean;
  readonly baseUrl: string;
  readonly mediaBaseUrl: string | undefined;
  readonly reducedMotionOverride?: boolean | undefined;
  readonly effectiveMediaKind: TutorialMediaDisplayMode['kind'];
  readonly showTranscriptOpenByDefault: boolean;
  readonly onStageModeKindChange: (kind: TutorialMediaDisplayMode['kind']) => void;
}

export const TutorialStepStage: React.FC<TutorialStepStageProps> = ({
  stageRef,
  activeChapter,
  activeStep,
  clampedStepIndex,
  isChapterComplete,
  baseUrl,
  mediaBaseUrl,
  reducedMotionOverride,
  effectiveMediaKind,
  showTranscriptOpenByDefault,
  onStageModeKindChange,
}) => (
  <section ref={stageRef} className={cx(styles, 'tutorial-stage')} aria-label={activeChapter.title}>
    <div className={cx(styles, 'tutorial-stage-header')}>
      <div className={cx(styles, 'tutorial-stage-kicker-row')}>
        <span className={cx(styles, 'tutorial-source-pill')}>
          {activeChapter.source === 'core' ? 'Core' : (activeChapter.pluginName ?? 'Plugin')}
        </span>
        <span className={cx(styles, 'tutorial-step-counter')}>
          Step {clampedStepIndex + 1} of {activeChapter.steps.length}
        </span>
        {isChapterComplete && <span className={cx(styles, 'tutorial-done-badge')}>✓ Completed</span>}
      </div>
      <h3 className={cx(styles, 'tutorial-chapter-heading')}>{activeChapter.title}</h3>
      <p className={cx(styles, 'tutorial-chapter-summary')}>{activeChapter.summary}</p>
    </div>

    <TutorialMediaStage
      step={activeStep}
      baseUrl={baseUrl}
      mediaBaseUrl={mediaBaseUrl}
      reducedMotionOverride={reducedMotionOverride}
      onModeKindChange={onStageModeKindChange}
    />

    {effectiveMediaKind !== 'card-only' && (
      <>
        <h4 className={cx(styles, 'tutorial-step-title')}>{activeStep.title}</h4>
        <p className={cx(styles, 'tutorial-step-instructions')}>{activeStep.instructions}</p>
        {activeStep.highlights && activeStep.highlights.length > 0 && (
          <ul className={cx(styles, 'tutorial-highlights')}>
            {activeStep.highlights.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}

        <details
          key={`${activeChapter.id}:${activeStep.id}:${showTranscriptOpenByDefault ? 'open' : 'closed'}`}
          open={showTranscriptOpenByDefault}
          className={cx(styles, 'tutorial-transcript')}
        >
          <summary className={cx(styles, 'tutorial-transcript-summary')}>Read full transcript</summary>
          <p className={cx(styles, 'tutorial-transcript-body')}>{activeStep.transcript}</p>
        </details>
      </>
    )}
  </section>
);

export interface TutorialModalFooterProps {
  readonly clampedStepIndex: number;
  readonly isLastStep: boolean;
  readonly isChapterComplete: boolean;
  readonly hasNextIncompleteChapter: boolean;
  readonly targetRoute: string | undefined;
  readonly targetAction: TutorialTargetAction | undefined;
  readonly targetRouteLabel: string | undefined;
  readonly showFirstLoginControls: boolean;
  readonly suppressAutoOpenChecked: boolean;
  readonly onPrevStep: () => void;
  readonly onNextStep: () => void;
  readonly onTryItNow: () => void;
  readonly onCompleteChapter: () => void;
  readonly onSuppressAutoOpenChange: (checked: boolean) => void;
  readonly onSkipToChecklist: () => void;
}

export const TutorialModalFooter: React.FC<TutorialModalFooterProps> = ({
  clampedStepIndex,
  isLastStep,
  isChapterComplete,
  hasNextIncompleteChapter,
  targetRoute,
  targetAction,
  targetRouteLabel,
  showFirstLoginControls,
  suppressAutoOpenChecked,
  onPrevStep,
  onNextStep,
  onTryItNow,
  onCompleteChapter,
  onSuppressAutoOpenChange,
  onSkipToChecklist,
}) => {
  const isSearchAction = targetAction === 'open-search';
  const showTryItNow = isSearchAction || Boolean(targetRoute);
  const tryItNowLabel = isSearchAction
    ? (targetRouteLabel ?? 'Open Global Search')
    : (targetRouteLabel ?? targetRoute ?? '');
  const finalStepLabel = isChapterComplete
    ? hasNextIncompleteChapter
      ? 'Next incomplete chapter'
      : 'Close guide'
    : 'Mark chapter complete';

  return (
    <footer className={cx(styles, 'tutorial-footer')}>
      <div className={cx(styles, 'tutorial-footer-actions')}>
        <div className={cx(styles, 'tutorial-footer-group')}>
          <button
            type="button"
            className={cx(styles, 'tutorial-btn')}
            disabled={clampedStepIndex === 0}
            onClick={onPrevStep}
          >
            Previous step
          </button>
          {showTryItNow && (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-try')}
              onClick={onTryItNow}
            >
              {isSearchAction && (
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="m21 21-4.35-4.35" />
                </svg>
              )}
              <span>Try it now: {tryItNowLabel}</span>
            </button>
          )}
        </div>

        <div className={cx(styles, 'tutorial-footer-group')}>
          {!isLastStep ? (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-primary')}
              onClick={onNextStep}
            >
              Next step
            </button>
          ) : (
            <button
              type="button"
              className={cx(styles, 'tutorial-btn tutorial-btn-primary')}
              onClick={onCompleteChapter}
            >
              {finalStepLabel}
            </button>
          )}
        </div>
      </div>

      {showFirstLoginControls && (
        <div className={cx(styles, 'tutorial-first-login-bar')}>
          <label className={cx(styles, 'tutorial-suppress-label')}>
            <input
              type="checkbox"
              checked={suppressAutoOpenChecked}
              onChange={(event) => {
                onSuppressAutoOpenChange(event.target.checked);
              }}
            />
            <span>Don’t show automatically on sign-in</span>
          </label>
          <button type="button" className={cx(styles, 'tutorial-skip-link-btn')} onClick={onSkipToChecklist}>
            Skip to my setup checklist
          </button>
        </div>
      )}
    </footer>
  );
};
