import type React from 'react';
import { useId, useRef, useState } from 'react';
import { useOptionalDiscussionMode } from '../../components/discussions/DiscussionModeContext.js';
import type { WikiEntityTab } from '../../components/wiki/WikiActionBar.js';
import { cx } from '../../lib/cx.js';
import personStyles from '../PersonPage.module.css';
import { PersonBottomSheetDialog } from './PersonHeaderSheets.js';
import type { PersonWikiCapabilities } from './PersonPageSections.js';

export interface PersonActionStripProps {
  readonly capabilities: PersonWikiCapabilities;
  readonly wikiTab: WikiEntityTab;
  readonly entityLabel: string;
  readonly isLiving: boolean;
  readonly isRedactedPerson: boolean;
  readonly mediaCount: number;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
  readonly onUploadMedia: () => void;
  readonly onExportGedcom?: (() => void) | undefined;
}

interface PersonActionPrimaryGroupProps {
  readonly viewingSubPanel: boolean;
  readonly canDiscuss: boolean;
  readonly isDiscussionMode: boolean;
  readonly threadCount: number;
  readonly onToggleDiscussionMode?: (() => void) | undefined;
  readonly canEdit: boolean;
  readonly canUploadPhoto: boolean;
  readonly mediaCount: number;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
  readonly onUploadMedia: () => void;
}

const PersonActionPrimaryGroup: React.FC<PersonActionPrimaryGroupProps> = ({
  viewingSubPanel,
  canDiscuss,
  isDiscussionMode,
  threadCount,
  onToggleDiscussionMode,
  canEdit,
  canUploadPhoto,
  mediaCount,
  onSelectTab,
  onUploadMedia,
}) => {
  if (viewingSubPanel) {
    return (
      <div className={cx(personStyles, 'person-action-primary-group is-subpanel-back')}>
        <button
          type="button"
          className={cx(personStyles, 'person-action-btn is-back')}
          onClick={() => {
            onSelectTab('read');
          }}
        >
          <span className={cx(personStyles, 'person-action-btn-cap')}>← Back to Profile</span>
        </button>
      </div>
    );
  }

  return (
    <div className={cx(personStyles, 'person-action-primary-group')}>
      {canDiscuss && onToggleDiscussionMode && (
        <button
          type="button"
          className={cx(personStyles, 'person-action-btn is-discuss')}
          aria-pressed={isDiscussionMode}
          onClick={onToggleDiscussionMode}
        >
          <span className={cx(personStyles, 'person-action-btn-cap')}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            <span>Discuss</span>
            {threadCount > 0 && (
              <>
                {' '}
                <span className={cx(personStyles, 'person-discuss-badge')}>{threadCount}</span>
              </>
            )}
          </span>
        </button>
      )}

      {canEdit && (
        <button
          type="button"
          className={cx(personStyles, 'person-action-btn is-edit')}
          onClick={() => {
            onSelectTab('edit');
          }}
        >
          <span className={cx(personStyles, 'person-action-btn-cap')}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" />
            </svg>
            <span>Edit</span>
          </span>
        </button>
      )}

      {canUploadPhoto && mediaCount === 0 && (
        <button
          type="button"
          className={cx(personStyles, 'person-action-btn is-desktop-only')}
          onClick={onUploadMedia}
        >
          <span className={cx(personStyles, 'person-action-btn-cap')}>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M8 3.2v9.6M3.2 8h9.6" />
            </svg>
            <span>Add Photo</span>
          </span>
        </button>
      )}
    </div>
  );
};

interface PersonDesktopSecondaryGroupProps {
  readonly wikiTab: WikiEntityTab;
  readonly hasTalk: boolean;
  readonly hasHistory: boolean;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
}

const PersonDesktopSecondaryGroup: React.FC<PersonDesktopSecondaryGroupProps> = ({
  wikiTab,
  hasTalk,
  hasHistory,
  onSelectTab,
}) => (
  <div className={cx(personStyles, 'person-action-secondary-desktop')}>
    {hasTalk && (
      <button
        type="button"
        aria-pressed={wikiTab === 'talk'}
        className={cx(personStyles, `person-action-secondary-btn${wikiTab === 'talk' ? ' is-active' : ''}`)}
        onClick={() => {
          onSelectTab(wikiTab === 'talk' ? 'read' : 'talk');
        }}
      >
        Family Notes
      </button>
    )}
    {hasHistory && (
      <button
        type="button"
        aria-pressed={wikiTab === 'history'}
        className={cx(
          personStyles,
          `person-action-secondary-btn${wikiTab === 'history' ? ' is-active' : ''}`
        )}
        onClick={() => {
          onSelectTab(wikiTab === 'history' ? 'read' : 'history');
        }}
      >
        History
      </button>
    )}
  </div>
);

interface PersonMoreActionsSheetProps {
  readonly id: string;
  readonly open: boolean;
  readonly canDiscuss: boolean;
  readonly isDiscussionMode: boolean;
  readonly threadCount: number;
  readonly onToggleDiscussionMode?: (() => void) | undefined;
  readonly canEdit: boolean;
  readonly canUploadPhoto: boolean;
  readonly hasTalk: boolean;
  readonly hasHistory: boolean;
  readonly canExportGedcom: boolean;
  readonly returnFocusRef: React.RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly onSelectTab: (nextTab: WikiEntityTab) => void;
  readonly onUploadMedia: () => void;
  readonly onExportGedcom?: (() => void) | undefined;
}

const PersonMoreActionsSheet: React.FC<PersonMoreActionsSheetProps> = ({
  id,
  open,
  canDiscuss,
  isDiscussionMode,
  threadCount,
  onToggleDiscussionMode,
  canEdit,
  canUploadPhoto,
  hasTalk,
  hasHistory,
  canExportGedcom,
  returnFocusRef,
  onClose,
  onSelectTab,
  onUploadMedia,
  onExportGedcom,
}) => (
  <PersonBottomSheetDialog
    id={id}
    open={open}
    title={canEdit ? 'More Actions' : 'Record Details'}
    ariaLabel="More actions"
    returnFocusRef={returnFocusRef}
    onClose={onClose}
  >
    <div className={cx(personStyles, 'person-sheet-list')}>
      {canDiscuss && onToggleDiscussionMode && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          aria-pressed={isDiscussionMode}
          onClick={() => {
            onClose();
            onToggleDiscussionMode();
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span>{isDiscussionMode ? 'Hide Discussions' : 'Discuss'}</span>
          {threadCount > 0 && <span className={cx(personStyles, 'person-sheet-meta')}>{threadCount}</span>}
        </button>
      )}
      {canEdit && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onSelectTab('edit');
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5z" />
          </svg>
          <span>Edit</span>
        </button>
      )}
      {canUploadPhoto && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onUploadMedia();
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <rect x="2" y="3.5" width="12" height="9.5" rx="1.5" />
            <circle cx="8" cy="8.25" r="2.25" />
            <path d="M5.5 3.5l1-1.5h3l1 1.5" />
          </svg>
          <span>Add Photo</span>
        </button>
      )}
      {hasTalk && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onSelectTab('talk');
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6h16M4 12h16M4 18h10" />
          </svg>
          <span>Family Notes</span>
        </button>
      )}
      {hasHistory && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onSelectTab('history');
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          <span>History</span>
        </button>
      )}
      {canExportGedcom && onExportGedcom && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onExportGedcom();
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
          </svg>
          <span>Export GEDCOM</span>
        </button>
      )}
    </div>
  </PersonBottomSheetDialog>
);

interface DerivedActionStripState {
  readonly canDiscuss: boolean;
  readonly isDiscussionMode: boolean;
  readonly threadCount: number;
  readonly canUploadPhoto: boolean;
  readonly canExportGedcom: boolean;
  readonly shouldRender: boolean;
  readonly viewingSubPanel: boolean;
  readonly hasOverflowActions: boolean;
  readonly regionAriaLabel: string;
}

function derivePersonActionStripState(
  props: PersonActionStripProps,
  discussion: ReturnType<typeof useOptionalDiscussionMode>
): DerivedActionStripState {
  const canDiscuss = Boolean(discussion?.isAvailable);
  const isDiscussionMode = Boolean(discussion?.isAvailable && discussion.isDiscussionMode);
  const threadCount = discussion?.isAvailable ? discussion.counts.totalThreads : 0;
  const effectiveIsLiving =
    props.isLiving || props.isRedactedPerson || props.entityLabel.trim().toLowerCase() === 'living';
  const canUploadPhoto = Boolean(props.capabilities.canUploadMedia && !effectiveIsLiving);
  const canExportGedcom = Boolean(!effectiveIsLiving && props.onExportGedcom);
  const hasContributorSurface =
    props.capabilities.canEdit ||
    props.capabilities.hasRevisionHistory ||
    props.capabilities.hasTalk ||
    canUploadPhoto;
  const viewingSubPanel = props.wikiTab === 'history' || props.wikiTab === 'talk';
  const shouldRender = canDiscuss || hasContributorSurface;
  const hasOverflowActions =
    shouldRender ||
    canUploadPhoto ||
    props.capabilities.hasTalk ||
    props.capabilities.hasRevisionHistory ||
    (canDiscuss && canExportGedcom);
  const safeEntityLabel = effectiveIsLiving ? 'page' : props.entityLabel;
  const regionAriaLabel = hasContributorSurface
    ? `Contribute to ${safeEntityLabel}`
    : `Actions for ${safeEntityLabel}`;

  return {
    canDiscuss,
    isDiscussionMode,
    threadCount,
    canUploadPhoto,
    canExportGedcom,
    shouldRender,
    viewingSubPanel,
    hasOverflowActions,
    regionAriaLabel,
  };
}

export const PersonActionStrip: React.FC<PersonActionStripProps> = (props) => {
  const { capabilities, wikiTab, mediaCount, onSelectTab, onUploadMedia, onExportGedcom } = props;
  const discussion = useOptionalDiscussionMode();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreSheetId = useId();
  const state = derivePersonActionStripState(props, discussion);

  if (!state.shouldRender) {
    return null;
  }

  const showOverflow = !state.viewingSubPanel && state.hasOverflowActions;

  return (
    <>
      <div
        className={cx(personStyles, 'person-action-strip print-hide')}
        role="region"
        aria-label={state.regionAriaLabel}
      >
        <PersonActionPrimaryGroup
          viewingSubPanel={state.viewingSubPanel}
          canDiscuss={state.canDiscuss}
          isDiscussionMode={state.isDiscussionMode}
          threadCount={state.threadCount}
          onToggleDiscussionMode={discussion?.toggleDiscussionMode}
          canEdit={capabilities.canEdit}
          canUploadPhoto={state.canUploadPhoto}
          mediaCount={mediaCount}
          onSelectTab={onSelectTab}
          onUploadMedia={onUploadMedia}
        />

        <PersonDesktopSecondaryGroup
          wikiTab={wikiTab}
          hasTalk={capabilities.hasTalk}
          hasHistory={capabilities.hasRevisionHistory}
          onSelectTab={onSelectTab}
        />

        {showOverflow && (
          <button
            ref={moreTriggerRef}
            type="button"
            className={cx(
              personStyles,
              `person-action-btn is-overflow${state.isDiscussionMode ? ' is-discussion-active' : ''}`
            )}
            aria-label="More actions"
            aria-expanded={moreOpen}
            aria-controls={moreSheetId}
            onClick={() => {
              setMoreOpen((open) => !open);
            }}
          >
            <span className={cx(personStyles, 'person-action-btn-cap')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </span>
          </button>
        )}
      </div>

      {showOverflow && (
        <PersonMoreActionsSheet
          id={moreSheetId}
          open={moreOpen}
          canDiscuss={state.canDiscuss}
          isDiscussionMode={state.isDiscussionMode}
          threadCount={state.threadCount}
          onToggleDiscussionMode={discussion?.toggleDiscussionMode}
          canEdit={capabilities.canEdit}
          canUploadPhoto={state.canUploadPhoto}
          hasTalk={capabilities.hasTalk}
          hasHistory={capabilities.hasRevisionHistory}
          canExportGedcom={state.canExportGedcom}
          returnFocusRef={moreTriggerRef}
          onClose={() => {
            setMoreOpen(false);
          }}
          onSelectTab={onSelectTab}
          onUploadMedia={onUploadMedia}
          onExportGedcom={onExportGedcom}
        />
      )}
    </>
  );
};
