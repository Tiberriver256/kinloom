import type React from 'react';
import type { useOptionalOnboarding } from '../../context/OnboardingContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import topBarStyles from '../ExplorerTopBar.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';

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
      )}
    </div>
  );
};
