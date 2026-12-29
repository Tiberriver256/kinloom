import type React from 'react';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

type OnboardingValue = NonNullable<ReturnType<typeof useOptionalOnboarding>>;

export interface TopBarGuideMenuPanelProps {
  readonly guideMenuId: string;
  readonly progressDescriptionId: string;
  readonly totalCount: number;
  readonly completedCount: number;
  readonly chaptersUnit: string;
  readonly chapters: OnboardingValue['tutorialCatalog']['chapters'];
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
  guideMenuId,
  progressDescriptionId,
  totalCount,
  completedCount,
  chaptersUnit,
  chapters,
  chapterPickerOpen,
  completedChapterIds,
  guideDropdownRef,
  onToggleChapterPicker,
  onOpenGuideDialog,
  onOpenChecklist,
  onOpenShortcuts,
  onResetOnboarding,
}) => (
  <div
    id={guideMenuId}
    ref={guideDropdownRef}
    role="menu"
    aria-label="Guide and help"
    className={joinClasses(
      cx(wikiChromeStyles, 'topbar-account-menu'),
      cx(topBarStyles, 'topbar-disclosure-panel topbar-guide-menu-panel')
    )}
  >
    <button
      type="button"
      role="menuitem"
      aria-describedby={totalCount > 0 ? progressDescriptionId : undefined}
      className={cx(wikiChromeStyles, 'topbar-account-item')}
      onClick={() => {
        onOpenGuideDialog();
      }}
    >
      <span>{KINLOOM_VOCABULARY.onboarding.archiveGuide}</span>
      {totalCount > 0 && (
        <span className={cx(topBarStyles, 'topbar-guide-badge')} aria-hidden="true">
          {completedCount}/{totalCount} {chaptersUnit}
        </span>
      )}
    </button>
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
      {KINLOOM_VOCABULARY.onboarding.gettingStartedChecklist}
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
