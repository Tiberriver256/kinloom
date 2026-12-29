import type React from 'react';
import { Suspense } from 'react';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import { lazyImport } from '../lazyImport.js';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

const LazyTopBarGuideMenuPanel = lazyImport(async () => {
  const module = await import('./TopBarGuideMenuPanel.js');
  return { default: module.TopBarGuideMenuPanel };
});

type OnboardingValue = NonNullable<ReturnType<typeof useOptionalOnboarding>>;

export interface TopBarGuideMenuProps {
  readonly onboarding: OnboardingValue;
  readonly guideMenuId: string;
  readonly guideOpen: boolean;
  readonly chapterPickerOpen: boolean;
  readonly completedChapterIds: ReadonlySet<string>;
  readonly guideMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly guideTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly guideDropdownRef: React.RefObject<HTMLDivElement | null>;
  readonly onToggleGuide: () => void;
  readonly onToggleChapterPicker: () => void;
  readonly onOpenGuideDialog: (chapterId?: string) => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
}

export const TopBarGuideMenu: React.FC<TopBarGuideMenuProps> = ({
  onboarding,
  guideMenuId,
  guideOpen,
  chapterPickerOpen,
  completedChapterIds,
  guideMenuRef,
  guideTriggerRef,
  guideDropdownRef,
  onToggleGuide,
  onToggleChapterPicker,
  onOpenGuideDialog,
  onOpenChecklist,
  onOpenShortcuts,
  onResetOnboarding,
}) => {
  const { totalCount, completedCount, chapters } = onboarding.tutorialCatalog;
  const hasIncompleteBadge = totalCount > 0 && completedCount < totalCount;
  const progressDescriptionId = `${guideMenuId}-tutorials-progress`;
  const chaptersUnit = totalCount === 1 ? 'chapter' : 'chapters';

  return (
    <div
      className={joinClasses(
        cx(wikiChromeStyles, 'topbar-account'),
        cx(topBarStyles, 'nav-pill-desktop-only topbar-guide-desktop-only')
      )}
      ref={guideMenuRef}
    >
      <button
        ref={guideTriggerRef}
        type="button"
        className={cx(topBarStyles, `topbar-utility-btn nav-guide-btn ${guideOpen ? 'active' : ''}`)}
        aria-haspopup="menu"
        aria-expanded={guideOpen}
        aria-controls={guideMenuId}
        aria-describedby={hasIncompleteBadge ? progressDescriptionId : undefined}
        onClick={onToggleGuide}
      >
        <span>Guide</span>
      </button>
      {totalCount > 0 && (
        <span id={progressDescriptionId} className="visually-hidden">
          {`${completedCount} of ${totalCount} ${chaptersUnit} completed`}
        </span>
      )}
      {guideOpen && (
        <Suspense fallback={null}>
          <LazyTopBarGuideMenuPanel
            guideMenuId={guideMenuId}
            progressDescriptionId={progressDescriptionId}
            totalCount={totalCount}
            completedCount={completedCount}
            chaptersUnit={chaptersUnit}
            chapters={chapters}
            chapterPickerOpen={chapterPickerOpen}
            completedChapterIds={completedChapterIds}
            guideDropdownRef={guideDropdownRef}
            onToggleChapterPicker={onToggleChapterPicker}
            onOpenGuideDialog={onOpenGuideDialog}
            onOpenChecklist={onOpenChecklist}
            onOpenShortcuts={onOpenShortcuts}
            onResetOnboarding={onResetOnboarding}
          />
        </Suspense>
      )}
    </div>
  );
};
