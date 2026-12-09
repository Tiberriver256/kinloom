import type React from 'react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionalArchiveUi } from '../context/ArchiveUiContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { cx } from '../lib/cx.js';
import type { OnboardingChecklistViewModel, ResolvedOnboardingStep } from '../lib/onboardingModel.js';
import styles from './OnboardingChecklistCard.module.css';

export interface OnboardingChecklistCardProps {
  /** Which page surface hosts this checklist so admin steps appear on /admin and viewer/editor steps on /. */
  readonly surface: 'index' | 'admin';
  /** Optional callback triggered when an invite_viewer clicks the retention sign-in link. */
  readonly onRequestSignIn?: () => void;
}

type OnboardingContextValue = NonNullable<ReturnType<typeof useOptionalOnboarding>>['onboardingContext'];

const ROLE_COPY = {
  viewer: {
    shortLabel: 'Reader guide',
    eyebrow: 'Getting Started · Reader Guide',
    heading: 'Explore this family archive',
    summary: 'Follow these steps to trace relatives, read cited stories, and map migrations.',
  },
  editor: {
    shortLabel: 'Contributor guide',
    eyebrow: 'Getting Started · Contributor Guide',
    heading: 'Make your first archival contribution',
    summary: 'Add records, verify source citations, upload scans, and inspect revision history.',
  },
  admin: {
    shortLabel: 'Admin setup',
    eyebrow: 'Getting Started · Admin Setup',
    heading: 'Verify your Kinloom archive',
    summary: 'Check diagnostics, confirm initial records, create a family invite, and review plugins.',
  },
} as const;

type RoleCopyEntry = (typeof ROLE_COPY)[keyof typeof ROLE_COPY];

function isChecklistVisible(
  onboarding: ReturnType<typeof useOptionalOnboarding>,
  surface: 'index' | 'admin'
): boolean {
  if (!onboarding || onboarding.checklist.totalCount <= 0) {
    return false;
  }
  if (surface === 'admin') {
    return onboarding.role === 'admin' && onboarding.state.checklist_visibility !== 'dismissed';
  }
  return (
    (onboarding.role === 'viewer' || onboarding.role === 'editor') &&
    onboarding.state.checklist_visibility === 'open'
  );
}

const OnboardingStepAction: React.FC<{
  item: ResolvedOnboardingStep;
  onboardingContext: OnboardingContextValue;
  openGuide: (chapterId?: string) => void;
}> = ({ item, onboardingContext, openGuide }) => {
  if (item.status === 'completed') {
    return <span className={cx(styles, 'onboarding-status-pill')}>Done</span>;
  }
  const action = item.resolvedAction;
  if (!action) {
    return null;
  }
  if (action.kind === 'route') {
    return (
      <Link
        to={action.to}
        className={cx(styles, 'onboarding-action-link')}
        onClick={() => {
          if (action.to.startsWith('/admin#')) {
            const targetId = action.to.slice('/admin#'.length);
            document.getElementById(targetId)?.scrollIntoView?.({ block: 'start' });
          }
        }}
      >
        {action.label}
      </Link>
    );
  }
  if (action.kind === 'tutorial') {
    return (
      <button
        type="button"
        className={cx(styles, 'onboarding-action-link')}
        onClick={() => {
          openGuide(action.chapterId);
        }}
      >
        {action.label}
      </button>
    );
  }
  if (action.kind === 'callback') {
    return (
      <button
        type="button"
        className={cx(styles, 'onboarding-action-link')}
        onClick={() => {
          action.onActivate(onboardingContext);
        }}
      >
        {action.label}
      </button>
    );
  }
  return null;
};

const OnboardingStepRow: React.FC<{
  item: ResolvedOnboardingStep;
  index: number;
  onboardingContext: OnboardingContextValue;
  completeStep: (stepId: string) => void;
  openGuide: (chapterId?: string) => void;
}> = ({ item, index, onboardingContext, completeStep, openGuide }) => {
  const isDone = item.status === 'completed';
  const isSkipped = item.status === 'skipped';

  return (
    <li
      className={cx(
        styles,
        `onboarding-step-item${isDone ? ' is-completed' : ''}${isSkipped ? ' is-skipped' : ''}`
      )}
    >
      <div className={cx(styles, 'onboarding-step-main')}>
        <button
          type="button"
          className={cx(styles, `onboarding-step-check${isDone ? ' is-done' : ''}`)}
          aria-label={isDone ? `${item.step.title} completed` : `Mark "${item.step.title}" as completed`}
          aria-pressed={isDone}
          disabled={isDone}
          onClick={() => {
            completeStep(item.step.id);
          }}
        >
          {isDone ? '✓' : String(index + 1)}
        </button>
        <div className={cx(styles, 'onboarding-step-copy')}>
          <h4 className={cx(styles, 'onboarding-step-title')}>{item.step.title}</h4>
          <p className={cx(styles, 'onboarding-step-description')}>{item.step.description}</p>
        </div>
      </div>

      <div className={cx(styles, 'onboarding-step-actions')}>
        <OnboardingStepAction item={item} onboardingContext={onboardingContext} openGuide={openGuide} />
      </div>
    </li>
  );
};

const CollapsedChecklistStrip: React.FC<{
  copy: RoleCopyEntry;
  completedCount: number;
  totalCount: number;
  onOpen: () => void;
  onDismiss: () => void;
}> = ({ copy, completedCount, totalCount, onOpen, onDismiss }) => (
  <div className={cx(styles, 'onboarding-collapsed-strip')}>
    <span id="onboarding-checklist-heading" className={cx(styles, 'onboarding-collapsed-label')}>
      <span className={cx(styles, 'onboarding-collapsed-title')}>{copy.shortLabel}</span>
      <span aria-hidden="true" className={cx(styles, 'onboarding-collapsed-sep')}>
        ·
      </span>
      <span className={cx(styles, 'onboarding-collapsed-count')}>
        {completedCount}/{totalCount}
      </span>
    </span>

    <div className={cx(styles, 'onboarding-collapsed-actions')}>
      <button
        type="button"
        className={cx(styles, 'onboarding-strip-btn onboarding-strip-open')}
        aria-expanded={false}
        aria-label={`Open ${copy.shortLabel}`}
        onClick={onOpen}
      >
        Open
      </button>
      <button
        type="button"
        className={cx(styles, 'onboarding-strip-btn')}
        aria-label={`Dismiss ${copy.shortLabel}`}
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  </div>
);

const ExpandedChecklistBody: React.FC<{
  copy: RoleCopyEntry;
  checklist: OnboardingChecklistViewModel;
  onboardingContext: OnboardingContextValue;
  showOverflowPlugins: boolean;
  onToggleOverflow: () => void;
  onCollapse: () => void;
  onDismiss: () => void;
  onResetProgress: () => void;
  completeStep: (stepId: string) => void;
  openGuide: (chapterId?: string) => void;
  onRequestSignIn?: (() => void) | undefined;
}> = ({
  copy,
  checklist,
  onboardingContext,
  showOverflowPlugins,
  onToggleOverflow,
  onCollapse,
  onDismiss,
  onResetProgress,
  completeStep,
  openGuide,
  onRequestSignIn,
}) => (
  <>
    <div className={cx(styles, 'onboarding-header')}>
      <div className={cx(styles, 'onboarding-title-group')}>
        <span className={cx(styles, 'onboarding-eyebrow')}>{copy.eyebrow}</span>
        <h3 id="onboarding-checklist-heading" className={cx(styles, 'onboarding-heading')}>
          {copy.heading}
        </h3>
        <p className={cx(styles, 'onboarding-summary')}>{copy.summary}</p>
      </div>

      <div className={cx(styles, 'onboarding-header-actions')}>
        <button
          type="button"
          className={cx(styles, 'onboarding-ctrl-btn')}
          aria-expanded={true}
          onClick={onCollapse}
        >
          Collapse
        </button>
        <button type="button" className={cx(styles, 'onboarding-ctrl-btn')} onClick={onDismiss}>
          Dismiss checklist
        </button>
      </div>
    </div>

    <div className={cx(styles, 'onboarding-progress-row')}>
      <progress
        className={cx(styles, 'onboarding-progress-bar')}
        max={checklist.totalCount}
        value={checklist.resolvedCount}
        aria-label={`${checklist.completedCount} of ${checklist.totalCount} steps completed`}
      />
      <span className={cx(styles, 'onboarding-progress-label')}>
        {checklist.completedCount} of {checklist.totalCount} steps completed
      </span>
    </div>

    {checklist.allResolved && (
      <div className={cx(styles, 'onboarding-complete-banner')} role="status">
        You’ve completed every getting-started step. You can dismiss this card or reopen it anytime from the
        Guide menu.{' '}
        <button
          type="button"
          className={cx(styles, 'onboarding-ctrl-btn')}
          style={{ marginLeft: 8 }}
          onClick={onResetProgress}
        >
          Reset progress
        </button>
      </div>
    )}

    <ol className={cx(styles, 'onboarding-step-list')}>
      {checklist.primaryItems.map((item, idx) => (
        <OnboardingStepRow
          key={item.step.id}
          item={item}
          index={idx}
          onboardingContext={onboardingContext}
          completeStep={completeStep}
          openGuide={openGuide}
        />
      ))}
    </ol>

    {checklist.overflowPluginItems.length > 0 && (
      <div className={cx(styles, 'onboarding-overflow-wrap')}>
        <button
          type="button"
          className={cx(styles, 'onboarding-ctrl-btn')}
          aria-expanded={showOverflowPlugins}
          onClick={onToggleOverflow}
        >
          {showOverflowPlugins
            ? 'Hide extra plugin guides'
            : `More plugin guides (+${checklist.overflowPluginItems.length})`}
        </button>
        {showOverflowPlugins && (
          <ol className={cx(styles, 'onboarding-step-list')}>
            {checklist.overflowPluginItems.map((item, idx) => (
              <OnboardingStepRow
                key={item.step.id}
                item={item}
                index={checklist.primaryItems.length + idx}
                onboardingContext={onboardingContext}
                completeStep={completeStep}
                openGuide={openGuide}
              />
            ))}
          </ol>
        )}
      </div>
    )}

    {checklist.showInviteRetentionNote && (
      <div className={cx(styles, 'onboarding-footer-note')}>
        <span>
          Have family photos or corrections to share? Ask an archive administrator for contributor access, or
          sign in with an editor account.
        </span>
        {onRequestSignIn && (
          <button type="button" className={cx(styles, 'onboarding-ctrl-btn')} onClick={onRequestSignIn}>
            Sign in to edit
          </button>
        )}
      </div>
    )}
  </>
);

export const OnboardingChecklistCard: React.FC<OnboardingChecklistCardProps> = ({
  surface,
  onRequestSignIn,
}) => {
  const onboarding = useOptionalOnboarding();
  const archiveUi = useOptionalArchiveUi();
  const setInlineGuideBannerVisible = archiveUi?.setInlineGuideBannerVisible;
  const [showOverflowPlugins, setShowOverflowPlugins] = useState(false);

  const isVisible = isChecklistVisible(onboarding, surface);

  useEffect(() => {
    if (!setInlineGuideBannerVisible) {
      return undefined;
    }
    setInlineGuideBannerVisible(isVisible);
    return (): void => {
      setInlineGuideBannerVisible(false);
    };
  }, [setInlineGuideBannerVisible, isVisible]);

  if (!onboarding || !isVisible) {
    return null;
  }

  const copy = ROLE_COPY[onboarding.role];
  const isCollapsed = onboarding.state.checklist_visibility === 'collapsed';

  return (
    <section
      id="onboarding-checklist"
      tabIndex={-1}
      aria-labelledby="onboarding-checklist-heading"
      className={cx(styles, `onboarding-card${isCollapsed ? ' is-collapsed' : ''}`)}
      data-testid="onboarding-checklist-card"
    >
      {isCollapsed ? (
        <CollapsedChecklistStrip
          copy={copy}
          completedCount={onboarding.checklist.completedCount}
          totalCount={onboarding.checklist.totalCount}
          onOpen={() => {
            onboarding.setChecklistVisibility('open');
          }}
          onDismiss={onboarding.dismissChecklist}
        />
      ) : (
        <ExpandedChecklistBody
          copy={copy}
          checklist={onboarding.checklist}
          onboardingContext={onboarding.onboardingContext}
          showOverflowPlugins={showOverflowPlugins}
          onToggleOverflow={() => {
            setShowOverflowPlugins((open) => !open);
          }}
          onCollapse={() => {
            onboarding.setChecklistVisibility('collapsed');
          }}
          onDismiss={onboarding.dismissChecklist}
          onResetProgress={onboarding.resetProgress}
          completeStep={onboarding.completeStep}
          openGuide={onboarding.openGuide}
          onRequestSignIn={onRequestSignIn}
        />
      )}

      <output className={'visually-hidden'} aria-live="polite">
        {onboarding.lastAnnouncement}
      </output>
    </section>
  );
};
