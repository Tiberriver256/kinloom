import type React from 'react';
import { Suspense, useCallback, useContext, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { ShellOnboardingDrawerContext, useOptionalOnboarding } from '../context/OnboardingContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../lib/cx.js';
import type { OnboardingChecklistViewModel, ResolvedOnboardingStep } from '../lib/onboardingModel.js';
import overlayStyles from '../styles/Overlays.module.css';
import { lazyImport } from './lazyImport.js';
import styles from './OnboardingChecklistCard.module.css';

const LazySignInModal = lazyImport(async () => {
  const module = await import('./wiki/SignInModal.js');
  return { default: module.SignInModal };
});

export interface OnboardingChecklistCardProps {
  /** Which page surface hosts this checklist so admin steps appear on /admin and viewer/editor steps on /. */
  readonly surface: 'index' | 'admin';
  /** Optional callback triggered when an invite_viewer clicks the retention sign-in link. */
  readonly onRequestSignIn?: () => void;
}

export interface OnboardingChecklistDrawerProps {
  /** Optional callback triggered when an invite_viewer clicks the retention sign-in link. */
  readonly onRequestSignIn?: (() => void) | undefined;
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
  if (onboarding.state.checklist_visibility === 'dismissed') {
    return false;
  }
  if (surface === 'admin') {
    return onboarding.role === 'admin';
  }
  return onboarding.role === 'viewer' || onboarding.role === 'editor';
}

const OnboardingStepAction: React.FC<{
  item: ResolvedOnboardingStep;
  onboardingContext: OnboardingContextValue;
  openGuide: (chapterId?: string) => void;
  onCollapse: () => void;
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
  onCollapse: () => void;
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

const CollapsedChecklistStrip: React.FC<{
  copy: RoleCopyEntry;
  completedCount: number;
  totalCount: number;
  headingId: string;
  isExpanded: boolean;
  onOpen: () => void;
  onDismiss: () => void;
}> = ({ copy, completedCount, totalCount, headingId, isExpanded, onOpen, onDismiss }) => (
  <div className={cx(styles, 'onboarding-collapsed-strip')}>
    <span id={headingId} className={cx(styles, 'onboarding-collapsed-label')}>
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
        aria-expanded={isExpanded}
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
  closeBtnRef: React.RefObject<HTMLButtonElement | null>;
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
  closeBtnRef,
  onToggleOverflow,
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
          onClick={onCollapse}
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
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const isOpen = Boolean(
    onboarding && onboarding.checklist.totalCount > 0 && onboarding.state.checklist_visibility === 'open'
  );

  const handleCollapse = useCallback(() => {
    onboarding?.setChecklistVisibility('collapsed');
  }, [onboarding]);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    open: isOpen,
    onClose: handleCollapse,
    initialFocusRef: closeBtnRef,
  });

  const isInviteViewer = session?.principal_kind === 'invite_viewer';
  const effectiveOnRequestSignIn =
    onRequestSignIn ?? (isInviteViewer ? () => setInternalSignInOpen(true) : undefined);

  if (!onboarding || !isOpen) {
    return null;
  }

  const copy = ROLE_COPY[onboarding.role];

  return (
    <>
      <div
        ref={dialogRef}
        id="onboarding-checklist"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-checklist-heading"
        data-testid="onboarding-checklist-card"
        className={joinClasses(
          cx(overlayStyles, 'drawer-backdrop'),
          cx(styles, 'onboarding-drawer-backdrop')
        )}
      >
        <button
          type="button"
          tabIndex={-1}
          className={cx(overlayStyles, 'lightbox-backdrop-close')}
          aria-label="Close checklist"
          onClick={handleCollapse}
        />
        <aside
          className={joinClasses(cx(overlayStyles, 'drawer-panel'), cx(styles, 'onboarding-drawer-panel'))}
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
            onCollapse={handleCollapse}
            onDismiss={onboarding.dismissChecklist}
            onResetProgress={onboarding.resetProgress}
            completeStep={onboarding.completeStep}
            openGuide={onboarding.openGuide}
            onRequestSignIn={effectiveOnRequestSignIn}
          />
          <output className={'visually-hidden'} aria-live="polite">
            {onboarding.lastAnnouncement}
          </output>
        </aside>
      </div>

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

export const OnboardingChecklistCard: React.FC<OnboardingChecklistCardProps> = ({
  surface,
  onRequestSignIn,
}) => {
  const onboarding = useOptionalOnboarding();
  const hasShellDrawer = useContext(ShellOnboardingDrawerContext);

  const isVisible = isChecklistVisible(onboarding, surface);

  if (!onboarding || !isVisible) {
    return null;
  }

  const copy = ROLE_COPY[onboarding.role];
  const isOpen = onboarding.state.checklist_visibility === 'open';
  const showInlineStrip = surface === 'admin' || !isOpen;

  return (
    <>
      {showInlineStrip && (
        <section
          id={isOpen ? undefined : 'onboarding-checklist'}
          tabIndex={isOpen ? undefined : -1}
          aria-labelledby={isOpen ? 'onboarding-checklist-strip-heading' : 'onboarding-checklist-heading'}
          className={cx(styles, 'onboarding-card is-collapsed')}
          data-testid={isOpen ? 'onboarding-checklist-strip' : 'onboarding-checklist-card'}
        >
          <CollapsedChecklistStrip
            copy={copy}
            completedCount={onboarding.checklist.completedCount}
            totalCount={onboarding.checklist.totalCount}
            headingId={isOpen ? 'onboarding-checklist-strip-heading' : 'onboarding-checklist-heading'}
            isExpanded={isOpen}
            onOpen={() => {
              onboarding.setChecklistVisibility('open');
            }}
            onDismiss={onboarding.dismissChecklist}
          />
          {!isOpen && (
            <output className={'visually-hidden'} aria-live="polite">
              {onboarding.lastAnnouncement}
            </output>
          )}
        </section>
      )}

      {isOpen && !hasShellDrawer && <OnboardingChecklistDrawer onRequestSignIn={onRequestSignIn} />}
    </>
  );
};
