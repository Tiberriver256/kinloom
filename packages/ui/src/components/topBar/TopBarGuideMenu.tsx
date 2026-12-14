import type React from 'react';
import { useEffect } from 'react';
import type { OnboardingContextValue } from '../../context/onboardingContextCore.js';
import { cx, joinClasses } from '../../lib/cx.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import { TopBarGuideTrigger } from './TopBarGuideTrigger.js';

export interface TopBarGuideMenuPanelProps {
  readonly onboarding: OnboardingContextValue;
  readonly guideMenuId: string;
  readonly chapterPickerOpen: boolean;
  readonly completedChapterIds: ReadonlySet<string>;
  readonly guideDropdownRef: React.RefObject<HTMLDivElement | null>;
  readonly onToggleChapterPicker: () => void;
  readonly onOpenGuideDialog: (chapterId?: string) => void;
  readonly onOpenChecklist: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onResetOnboarding: () => void;
}

export const TopBarGuideMenuPanel: React.FC<TopBarGuideMenuPanelProps> = ({
  onboarding,
  guideMenuId,
  chapterPickerOpen,
  completedChapterIds,
  guideDropdownRef,
  onToggleChapterPicker,
  onOpenGuideDialog,
  onOpenChecklist,
  onOpenShortcuts,
  onResetOnboarding,
}) => {
  const { totalCount, completedCount, chapters } = onboarding.tutorialCatalog;
  const tutorialsProgressId = `${guideMenuId}-tutorials-progress`;

  useEffect(() => {
    const dropdown = guideDropdownRef.current;
    if (!dropdown || dropdown.contains(document.activeElement)) {
      return;
    }
    dropdown.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
  }, [guideDropdownRef]);

  return (
    <div
      id={guideMenuId}
      ref={guideDropdownRef}
      role="menu"
      aria-label="Guide and help"
      className={joinClasses(
        cx(wikiChromeStyles, 'topbar-account-menu'),
        cx(topBarStyles, 'topbar-disclosure-panel')
      )}
    >
      <button
        type="button"
        role="menuitem"
        aria-describedby={totalCount > 0 ? tutorialsProgressId : undefined}
        className={cx(wikiChromeStyles, 'topbar-account-item')}
        onClick={() => {
          onOpenGuideDialog();
        }}
      >
        <span>Interactive Tutorials</span>
        {totalCount > 0 && (
          <span className={cx(topBarStyles, 'topbar-guide-badge')} aria-hidden="true">
            {completedCount}/{totalCount}
          </span>
        )}
      </button>
      {totalCount > 0 && (
        <span id={tutorialsProgressId} className="visually-hidden">
          {`${completedCount} of ${totalCount} chapters completed`}
        </span>
      )}
      {chapters.length > 0 && (
        <>
          <button
            type="button"
            role="menuitem"
            aria-expanded={chapterPickerOpen}
            className={cx(wikiChromeStyles, 'topbar-account-item')}
            onClick={onToggleChapterPicker}
          >
            <span>Jump to chapter…</span>
            <span aria-hidden="true">{chapterPickerOpen ? '▴' : '▾'}</span>
          </button>
          {chapterPickerOpen && (
            <div
              className={cx(topBarStyles, 'topbar-guide-chapter-list')}
              role="group"
              aria-label="Tutorial chapters"
            >
              {chapters.map((chapter) => (
                <button
                  key={chapter.id}
                  type="button"
                  role="menuitem"
                  className={cx(wikiChromeStyles, 'topbar-account-item')}
                  onClick={() => {
                    onOpenGuideDialog(chapter.id);
                  }}
                >
                  <span>{chapter.title}</span>
                  {completedChapterIds.has(chapter.id) && (
                    <>
                      <span className={cx(topBarStyles, 'topbar-guide-badge')} aria-hidden="true">
                        ✓
                      </span>
                      <span className="visually-hidden"> (completed)</span>
                    </>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <button
        type="button"
        role="menuitem"
        className={cx(wikiChromeStyles, 'topbar-account-item')}
        onClick={onOpenChecklist}
      >
        Getting Started Checklist
      </button>
      <button
        type="button"
        role="menuitem"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          cx(topBarStyles, 'topbar-shortcuts-item')
        )}
        onClick={onOpenShortcuts}
      >
        Keyboard Shortcuts
      </button>
      <hr className={cx(wikiChromeStyles, 'topbar-account-divider')} style={{ border: 0 }} />
      <button
        type="button"
        role="menuitem"
        className={joinClasses(
          cx(wikiChromeStyles, 'topbar-account-item'),
          cx(topBarStyles, 'topbar-quiet-secondary-item')
        )}
        onClick={onResetOnboarding}
      >
        Reset Tutorial &amp; Onboarding Progress
      </button>
    </div>
  );
};

export interface TopBarGuideMenuProps extends TopBarGuideMenuPanelProps {
  readonly guideOpen: boolean;
  readonly guideMenuRef: React.RefObject<HTMLDivElement | null>;
  readonly guideTriggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onToggleGuide: () => void;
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
}) => (
  <TopBarGuideTrigger
    guideMenuId={guideMenuId}
    guideOpen={guideOpen}
    totalCount={onboarding.tutorialCatalog.totalCount}
    completedCount={onboarding.tutorialCatalog.completedCount}
    guideMenuRef={guideMenuRef}
    guideTriggerRef={guideTriggerRef}
    onToggleGuide={onToggleGuide}
    guideMenuPanelNode={
      guideOpen ? (
        <TopBarGuideMenuPanel
          onboarding={onboarding}
          guideMenuId={guideMenuId}
          chapterPickerOpen={chapterPickerOpen}
          completedChapterIds={completedChapterIds}
          guideDropdownRef={guideDropdownRef}
          onToggleChapterPicker={onToggleChapterPicker}
          onOpenGuideDialog={onOpenGuideDialog}
          onOpenChecklist={onOpenChecklist}
          onOpenShortcuts={onOpenShortcuts}
          onResetOnboarding={onResetOnboarding}
        />
      ) : null
    }
  />
);
