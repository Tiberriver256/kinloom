import type React from 'react';
import { Suspense, useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { useNativeModalDialog } from '../hooks/useNativeModalDialog.js';
import { cx } from '../lib/cx.js';
import type { OnboardingChecklistViewModel, ResolvedOnboardingStep } from '../lib/onboardingModel.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { lazyImport } from './lazyImport.js';
import styles from './OnboardingChecklistCard.module.css';

const LazySignInModal = lazyImport(async () => {
  const module = await import('./wiki/SignInModal.js');
  return { default: module.SignInModal };
});

export interface OnboardingChecklistDrawerProps {
  /** Optional callback triggered when an invite_viewer clicks the retention sign-in link. */
  readonly onRequestSignIn?: (() => void) | undefined;
}

type OnboardingContextValue = NonNullable<ReturnType<typeof useOptionalOnboarding>>['onboardingContext'];

export const ONBOARDING_ROLE_COPY = {
  viewer: {
    shortLabel: KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist,
    roleLabel: 'Reader',
    eyebrow: `${KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist} · Reader`,
    heading: 'Explore this family archive',
    summary: 'Follow these steps to trace relatives, read cited stories, and map migrations.',
  },
  editor: {
    shortLabel: KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist,
    roleLabel: 'Contributor',
    eyebrow: `${KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist} · Contributor`,
    heading: 'Make your first archival contribution',
    summary: 'Add records, verify source citations, upload scans, and inspect revision history.',
  },
  admin: {
    shortLabel: KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist,
    roleLabel: 'Admin',
    eyebrow: `${KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist} · Admin`,
    heading: 'Verify your Kinloom archive',
    summary: 'Check diagnostics, confirm initial records, create a family invite, and review plugins.',
  },
} as const;

export type OnboardingRoleCopyEntry = (typeof ONBOARDING_ROLE_COPY)[keyof typeof ONBOARDING_ROLE_COPY];

const OnboardingStepAction: React.FC<{
  readonly item: ResolvedOnboardingStep;
  readonly onboardingContext: OnboardingContextValue;
  readonly openGuide: (chapterId?: string) => void;
  readonly onCollapse: () => void;
}> = ({ item, onboardingContext, openGuide, onCollapse }) => {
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
          onCollapse();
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
          onCollapse();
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
  readonly item: ResolvedOnboardingStep;
  readonly index: number;
  readonly onboardingContext: OnboardingContextValue;
  readonly completeStep: (stepId: string) => void;
  readonly openGuide: (chapterId?: string) => void;
  readonly onCollapse: () => void;
}> = ({ item, index, onboardingContext, completeStep, openGuide, onCollapse }) => {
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
          <h3 className={cx(styles, 'onboarding-step-title')}>{item.step.title}</h3>
          <p className={cx(styles, 'onboarding-step-description')}>{item.step.description}</p>
          <div className={cx(styles, 'onboarding-step-actions')}>
            <OnboardingStepAction
              item={item}
              onboardingContext={onboardingContext}
              openGuide={openGuide}
              onCollapse={onCollapse}
            />
          </div>
        </div>
      </div>
    </li>
  );
};

const ExpandedChecklistBody: React.FC<{
  readonly copy: OnboardingRoleCopyEntry;
  readonly checklist: OnboardingChecklistViewModel;
  readonly onboardingContext: OnboardingContextValue;
  readonly showOverflowPlugins: boolean;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggleOverflow: () => void;
  readonly onCloseClick: () => void;
  readonly onCollapse: () => void;
  readonly onDismiss: () => void;
  readonly onResetProgress: () => void;
  readonly completeStep: (stepId: string) => void;
  readonly openGuide: (chapterId?: string) => void;
  readonly onRequestSignIn?: (() => void) | undefined;
}> = ({
  copy,
  checklist,
  onboardingContext,
  showOverflowPlugins,
  closeBtnRef,
  onToggleOverflow,
  onCloseClick,
  onCollapse,
  onDismiss,
  onResetProgress,
  completeStep,
  openGuide,
  onRequestSignIn,
}) => (
  <>
    <div className={cx(styles, 'onboarding-drawer-header')}>
      <div className={cx(styles, 'onboarding-drawer-top-row')}>
        <div className={cx(styles, 'onboarding-title-group')}>
          <span className={cx(styles, 'onboarding-eyebrow')}>{copy.eyebrow}</span>
          <h2 id="onboarding-checklist-heading" className={cx(styles, 'onboarding-heading')}>
            {copy.heading}
          </h2>
        </div>

        <button
          ref={closeBtnRef}
          type="button"
          className={cx(styles, 'onboarding-drawer-close-btn')}
          aria-expanded={true}
          onClick={onCloseClick}
        >
          <span>Collapse</span>
          <span className="kl-kbd" aria-hidden="true">
            Esc
          </span>
        </button>
      </div>

      <div className={cx(styles, 'onboarding-drawer-sub-row')}>
        <p className={cx(styles, 'onboarding-summary')}>{copy.summary}</p>
        <button type="button" className={cx(styles, 'onboarding-drawer-dismiss-btn')} onClick={onDismiss}>
          Dismiss checklist
        </button>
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
    </div>

    <div className={cx(styles, 'onboarding-drawer-scroll')}>
      {checklist.allResolved && (
        <div className={cx(styles, 'onboarding-complete-banner')} role="status">
          You’ve completed every getting-started step. You can dismiss this card or reopen it anytime from the
          Guide or Archive menu.{' '}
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
            onCollapse={onCollapse}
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
                  onCollapse={onCollapse}
                />
              ))}
            </ol>
          )}
        </div>
      )}

      {checklist.showInviteRetentionNote && (
        <div className={cx(styles, 'onboarding-footer-note')}>
          <span>
            Have family photos or corrections to share? Ask an archive administrator for contributor access,
            or sign in with an editor account.
          </span>
          {onRequestSignIn && (
            <button type="button" className={cx(styles, 'onboarding-ctrl-btn')} onClick={onRequestSignIn}>
              Sign in to edit
            </button>
          )}
        </div>
      )}
    </div>
  </>
);

export const OnboardingChecklistDrawer: React.FC<OnboardingChecklistDrawerProps> = ({ onRequestSignIn }) => {
  const onboarding = useOptionalOnboarding();
  const { session } = useArchiveData();
  const [showOverflowPlugins, setShowOverflowPlugins] = useState(false);
  const [internalSignInOpen, setInternalSignInOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const isOpen = Boolean(
    onboarding && onboarding.checklist.totalCount > 0 && onboarding.state.checklist_visibility === 'open'
  );
  const isDialogOpen = isOpen && !internalSignInOpen;

  const handleCollapse = useCallback(() => {
    onboarding?.setChecklistVisibility('collapsed');
  }, [onboarding]);

  const handleCloseClick = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.close === 'function' && dialog.open) {
        try {
          dialog.close();
          return;
        } catch {
          // Fall through to synthetic close event in non-modal environments.
        }
      }
      dialog.removeAttribute('open');
      dialog.dispatchEvent(new Event('close'));
      return;
    }
    handleCollapse();
  }, [handleCollapse]);

  useNativeModalDialog({
    dialogRef,
    isOpen: isDialogOpen,
    onClose: handleCollapse,
    deferClosedBy: true,
    initialFocusRef: closeBtnRef,
    preventScroll: true,
    reopenKey: internalSignInOpen,
  });

  const isInviteViewer = session?.principal_kind === 'invite_viewer';
  const effectiveOnRequestSignIn = onRequestSignIn
    ? () => {
        handleCollapse();
        onRequestSignIn();
      }
    : isInviteViewer
      ? () => setInternalSignInOpen(true)
      : undefined;

  if (!onboarding || !isOpen) {
    return null;
  }

  const copy = ONBOARDING_ROLE_COPY[onboarding.role];

  return (
    <>
      {isDialogOpen && (
        <dialog
          ref={dialogRef}
          id="onboarding-checklist"
          aria-labelledby="onboarding-checklist-heading"
          data-testid="onboarding-checklist-card"
          className={cx(styles, 'onboarding-drawer-dialog')}
        >
          <ExpandedChecklistBody
            copy={copy}
            checklist={onboarding.checklist}
            onboardingContext={onboarding.onboardingContext}
            showOverflowPlugins={showOverflowPlugins}
            closeBtnRef={closeBtnRef}
            onToggleOverflow={() => {
              setShowOverflowPlugins((open) => !open);
            }}
            onCloseClick={handleCloseClick}
            onCollapse={handleCollapse}
            onDismiss={onboarding.dismissChecklist}
            onResetProgress={onboarding.resetProgress}
            completeStep={onboarding.completeStep}
            openGuide={onboarding.openGuide}
            onRequestSignIn={effectiveOnRequestSignIn}
          />
        </dialog>
      )}

      {!onRequestSignIn && isInviteViewer && internalSignInOpen && (
        <Suspense fallback={null}>
          <LazySignInModal
            open={internalSignInOpen}
            inviteLabel={session?.inviteLabel ?? undefined}
            onClose={() => setInternalSignInOpen(false)}
          />
        </Suspense>
      )}
    </>
  );
};
