import type React from 'react';
import { useContext } from 'react';
import { ShellOnboardingDrawerContext, useOptionalOnboarding } from '../context/OnboardingContext.js';
import { cx } from '../lib/cx.js';
import styles from './OnboardingChecklistCard.module.css';
import {
  ONBOARDING_ROLE_COPY,
  OnboardingChecklistDrawer,
  type OnboardingChecklistDrawerProps,
  type OnboardingRoleCopyEntry,
} from './OnboardingChecklistDrawer.js';

export { OnboardingChecklistDrawer, type OnboardingChecklistDrawerProps };

export interface OnboardingChecklistCardProps {
  /** Which page surface hosts this checklist so admin steps appear on /admin and viewer/editor steps on /. */
  readonly surface: 'index' | 'admin';
  /** Optional callback triggered when an invite_viewer clicks the retention sign-in link. */
  readonly onRequestSignIn?: () => void;
}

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

const CollapsedChecklistStrip: React.FC<{
  readonly copy: OnboardingRoleCopyEntry;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly headingId: string;
  readonly isExpanded: boolean;
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}> = ({ copy, completedCount, totalCount, headingId, isExpanded, onOpen, onDismiss }) => (
  <div className={cx(styles, 'onboarding-collapsed-strip')}>
    <span id={headingId} className={cx(styles, 'onboarding-collapsed-label')}>
      <span className={cx(styles, 'onboarding-collapsed-title')}>{copy.shortLabel}</span>
      <span
        aria-hidden="true"
        className={cx(styles, 'onboarding-collapsed-sep onboarding-collapsed-role-sep')}
      >
        ·
      </span>
      <span className={cx(styles, 'onboarding-collapsed-role')}>{copy.roleLabel}</span>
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

  const copy = ONBOARDING_ROLE_COPY[onboarding.role];
  const isOpen = onboarding.state.checklist_visibility === 'open';

  return (
    <>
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
      </section>

      {isOpen && !hasShellDrawer && <OnboardingChecklistDrawer onRequestSignIn={onRequestSignIn} />}
    </>
  );
};
