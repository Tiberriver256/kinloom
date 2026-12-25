import type { Person, Pronunciation } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { OPTICAL_PLAY_TRIANGLE_POINTS } from '../../components/PronunciationBadge.js';
import { PronunciationDetailsPanel } from '../../components/pronunciation/PronunciationDetailsPanel.js';
import {
  derivePronunciationViewModel,
  hasPronunciationContent,
} from '../../components/pronunciation/pronunciationBadgeHelpers.js';
import { usePronunciationPlayback } from '../../components/pronunciation/usePronunciationPlayback.js';
import { useNativeModalDialog } from '../../hooks/useNativeModalDialog.js';
import { cx } from '../../lib/cx.js';
import personStyles from '../PersonPage.module.css';

export interface ResolvedHeaderPronunciation extends Pronunciation {
  readonly coverage?: 'full' | 'partial' | 'surname';
  readonly matchedPart?: string;
}

export interface PersonBottomSheetDialogProps {
  readonly id?: string | undefined;
  readonly open: boolean;
  readonly title: string;
  readonly ariaLabel: string;
  readonly returnFocusRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}

export const PersonBottomSheetDialog: React.FC<PersonBottomSheetDialogProps> = ({
  id,
  open,
  title,
  ariaLabel,
  returnFocusRef,
  onClose,
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useNativeModalDialog({
    dialogRef,
    isOpen: open,
    onClose,
    deferClosedBy: true,
    returnFocusRef,
    preventScroll: true,
    getInitialFocusTarget: (dialog) => dialog.querySelector<HTMLElement>('a[href], button:not(:disabled)'),
  });

  if (!open) {
    return null;
  }

  return (
    <dialog
      id={id}
      ref={dialogRef}
      className={cx(personStyles, 'person-bottom-sheet print-hide')}
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={titleId}
    >
      <div className={cx(personStyles, 'person-bottom-sheet-handle')} aria-hidden="true" />
      <div className={cx(personStyles, 'person-bottom-sheet-head')}>
        <h2 id={titleId} className={cx(personStyles, 'person-bottom-sheet-title')}>
          {title}
        </h2>
        <button
          type="button"
          className={cx(personStyles, 'person-bottom-sheet-close')}
          aria-label={`Close ${title}`}
          onClick={onClose}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className={cx(personStyles, 'person-bottom-sheet-body')}>{children}</div>
    </dialog>
  );
};

export interface PersonExploreSheetProps {
  readonly id: string;
  readonly open: boolean;
  readonly person: Person;
  readonly routePlaceCount: number;
  readonly showWallPrint: boolean;
  readonly returnFocusRef: React.RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly onOpenWallPrint?: (() => void) | undefined;
}

export const PersonExploreSheet: React.FC<PersonExploreSheetProps> = ({
  id,
  open,
  person,
  routePlaceCount,
  showWallPrint,
  returnFocusRef,
  onClose,
  onOpenWallPrint,
}) => (
  <PersonBottomSheetDialog
    id={id}
    open={open}
    title="Explore Record"
    ariaLabel={`Explore ${person.full_name}`}
    returnFocusRef={returnFocusRef}
    onClose={onClose}
  >
    <nav aria-label={`Explore ${person.full_name} links`} className={cx(personStyles, 'person-sheet-list')}>
      <Link
        to={`/tree?focus=${person.slug}`}
        className={cx(personStyles, 'person-sheet-item')}
        onClick={onClose}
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
          <path d="M12 3v6M5 21v-4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4M12 9v6" />
          <circle cx="12" cy="5" r="2" />
        </svg>
        <span>In Tree</span>
      </Link>
      <Link
        to={`/kinship?from=${person.slug}`}
        className={cx(personStyles, 'person-sheet-item')}
        onClick={onClose}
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
          <circle cx="6" cy="6" r="3" />
          <circle cx="18" cy="18" r="3" />
          <path d="M8.5 8.5l7 7" />
        </svg>
        <span>Trace Kinship</span>
      </Link>
      {routePlaceCount > 1 && (
        <Link
          to={`/map?person=${person.slug}`}
          className={cx(personStyles, 'person-sheet-item')}
          onClick={onClose}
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
            <path d="M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10z" />
            <circle cx="12" cy="11" r="2" />
          </svg>
          <span>Their route</span>
          <span className={cx(personStyles, 'person-sheet-meta')}>({routePlaceCount} places)</span>
        </Link>
      )}
      {showWallPrint && onOpenWallPrint && (
        <button
          type="button"
          className={cx(personStyles, 'person-sheet-item')}
          onClick={() => {
            onClose();
            onOpenWallPrint();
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
            <rect x="4" y="4" width="16" height="16" rx="2" />
            <path d="M8 9h8M8 13h8M8 17h5" />
          </svg>
          <span>Wall Print</span>
        </button>
      )}
    </nav>
  </PersonBottomSheetDialog>
);

export interface PersonPronunciationPopoverProps {
  readonly id: string;
  readonly open: boolean;
  readonly person: Person;
  readonly effectivePronunciation: ResolvedHeaderPronunciation | null;
  readonly canEdit: boolean;
  readonly baseUrl?: string | undefined;
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
  readonly onEditPronunciation: () => void;
}

interface PronunciationPopoverCloseButtonProps {
  readonly onDismiss: () => void;
}

const PronunciationPopoverCloseButton: React.FC<PronunciationPopoverCloseButtonProps> = ({ onDismiss }) => (
  <button
    type="button"
    className={cx(personStyles, 'person-pron-close-btn')}
    aria-label="Close pronunciation"
    onClick={onDismiss}
  >
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  </button>
);

interface PronunciationPopoverBodyProps {
  readonly detailsId: string;
  readonly detailsOpen: boolean;
  readonly badgeLabel: string;
  readonly playing: boolean;
  readonly vm: ReturnType<typeof derivePronunciationViewModel>;
  readonly footNote: string;
  readonly canEdit: boolean;
  readonly onTogglePlay: React.MouseEventHandler<HTMLButtonElement>;
  readonly onToggleDetails: () => void;
  readonly onSelectVariant: (nextIdx: number | null) => void;
  readonly onDismiss: () => void;
  readonly onEdit: () => void;
}

interface PronunciationPopoverFooterProps {
  readonly detailsId: string;
  readonly detailsOpen: boolean;
  readonly hasDetails: boolean;
  readonly footNote: string;
  readonly canEdit: boolean;
  readonly onToggleDetails: () => void;
  readonly onEdit: () => void;
}

const PronunciationPopoverFooter: React.FC<PronunciationPopoverFooterProps> = ({
  detailsId,
  detailsOpen,
  hasDetails,
  footNote,
  canEdit,
  onToggleDetails,
  onEdit,
}) => {
  if (!hasDetails && !canEdit) {
    return null;
  }
  return (
    <div className={cx(personStyles, 'person-pron-popover-foot')}>
      {hasDetails ? (
        <button
          type="button"
          className={cx(personStyles, `person-pron-details-btn${detailsOpen ? ' is-open' : ''}`)}
          aria-expanded={detailsOpen}
          aria-controls={detailsId}
          onClick={onToggleDetails}
        >
          <span>Details</span>
          <span aria-hidden="true">{detailsOpen ? '▾' : '▸'}</span>
        </button>
      ) : (
        <span className={cx(personStyles, 'person-pron-source-note')}>
          {footNote || 'Archival pronunciation guide'}
        </span>
      )}
      {canEdit && (
        <button type="button" className={cx(personStyles, 'person-pron-edit-btn')} onClick={onEdit}>
          Edit Pronunciation
        </button>
      )}
    </div>
  );
};

const PronunciationPopoverBody: React.FC<PronunciationPopoverBodyProps> = ({
  detailsId,
  detailsOpen,
  badgeLabel,
  playing,
  vm,
  footNote,
  canEdit,
  onTogglePlay,
  onToggleDetails,
  onSelectVariant,
  onDismiss,
  onEdit,
}) => {
  const guideLabel = vm.effectivePrefix
    ? `${vm.effectivePrefix}: ${vm.primaryGuide || badgeLabel}`
    : vm.primaryGuide || badgeLabel;
  const playBtnClass = playing ? 'person-pron-play-btn is-playing' : 'person-pron-play-btn';

  return (
    <>
      <div className={cx(personStyles, 'person-pron-popover-top')}>
        <button
          type="button"
          className={cx(personStyles, playBtnClass)}
          aria-label={`Listen to pronunciation of ${badgeLabel}`}
          aria-pressed={playing}
          onClick={onTogglePlay}
        >
          <span className={cx(personStyles, 'person-pron-play-cap')}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {playing ? (
                <rect x="7.5" y="7.5" width="9" height="9" rx="1.2" />
              ) : (
                <polygon points={OPTICAL_PLAY_TRIANGLE_POINTS} />
              )}
            </svg>
          </span>
        </button>

        <div className={cx(personStyles, 'person-pron-respelling-wrap')}>
          <span className={cx(personStyles, 'person-pron-respelling-text')} translate="no">
            {guideLabel}
          </span>
          <span className={cx(personStyles, 'person-pron-respelling-meta')}>
            {vm.language && (
              <>
                <span className={cx(personStyles, 'person-pron-lang-tag')} translate="no">
                  {vm.language}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className={cx(personStyles, 'person-pron-source-note')}>
              {footNote || 'Spoken name guide'}
            </span>
          </span>
        </div>

        <PronunciationPopoverCloseButton onDismiss={onDismiss} />
      </div>

      {vm.hasDetails && (
        <PronunciationDetailsPanel
          detailsId={detailsId}
          detailsOpen={detailsOpen}
          primaryGuide={vm.primaryGuide}
          secondaryIpa={vm.secondaryIpa}
          note={vm.note}
          sourceLabel={vm.sourceLabel}
          safeSourceUrl={vm.safeSourceUrl}
          variants={vm.variants}
          effectiveVariantIdx={vm.effectiveVariantIdx}
          primaryVariantLabel={vm.primaryVariantLabel}
          onSelectVariant={onSelectVariant}
        />
      )}

      <PronunciationPopoverFooter
        detailsId={detailsId}
        detailsOpen={detailsOpen}
        hasDetails={vm.hasDetails}
        footNote={footNote}
        canEdit={canEdit}
        onToggleDetails={onToggleDetails}
        onEdit={onEdit}
      />
    </>
  );
};

function resolvePopoverBadgeLabel(
  person: Person,
  effectivePronunciation: ResolvedHeaderPronunciation | null
): string {
  if (!effectivePronunciation || effectivePronunciation.coverage === 'full') {
    return person.full_name;
  }
  return effectivePronunciation.matchedPart || person.surname || person.full_name;
}

export const PersonPronunciationPopover: React.FC<PersonPronunciationPopoverProps> = ({
  id,
  open,
  person,
  effectivePronunciation,
  canEdit,
  baseUrl,
  triggerRef,
  onClose,
  onEditPronunciation,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const detailsId = useId();
  const [interactionState, setInteractionState] = useState<{
    readonly pronunciation: ResolvedHeaderPronunciation | null;
    readonly selectedVariantIdx: number | null;
    readonly detailsOpen: boolean;
  }>({
    pronunciation: effectivePronunciation,
    selectedVariantIdx: null,
    detailsOpen: false,
  });

  const isCurrentPron = interactionState.pronunciation === effectivePronunciation;
  const selectedVariantIdx = isCurrentPron ? interactionState.selectedVariantIdx : null;
  const detailsOpen = isCurrentPron ? interactionState.detailsOpen : false;
  const badgeLabel = resolvePopoverBadgeLabel(person, effectivePronunciation);

  const vm = derivePronunciationViewModel({
    pronunciation: effectivePronunciation,
    selectedVariantIdx,
    detailsOpen,
    playing: false,
    compact: false,
    iconOnly: false,
    coverage: effectivePronunciation?.coverage,
    matchedPart: effectivePronunciation?.matchedPart,
  });

  const { playing, handleTogglePlay } = usePronunciationPlayback({
    activeEntry: vm.activeEntry,
    effectiveVariantIdx: vm.effectiveVariantIdx,
    pronunciation: effectivePronunciation,
    baseUrl,
    label: badgeLabel,
  });

  const handleEscapeKey = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      triggerRef.current?.focus({ preventScroll: true });
    }
  });

  const handleOutsidePointerDown = useEffectEvent((event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (cardRef.current?.contains(target) || triggerRef.current?.contains(target)) {
      return;
    }
    onClose();
  });

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    document.addEventListener('keydown', handleEscapeKey);
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return (): void => {
      document.removeEventListener('keydown', handleEscapeKey);
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const hasContent = Boolean(
    effectivePronunciation && hasPronunciationContent(effectivePronunciation) && vm.activeEntry
  );
  const footNote = vm.sourceLabel || vm.note || (vm.effectivePrefix ? `${vm.effectivePrefix} guide` : '');
  const handleDismiss = (): void => {
    onClose();
    triggerRef.current?.focus({ preventScroll: true });
  };
  const handleEdit = (): void => {
    onClose();
    onEditPronunciation();
  };

  return (
    <div className={cx(personStyles, 'person-pron-popover-wrap print-hide')}>
      <div
        id={id}
        ref={cardRef}
        className={cx(personStyles, 'person-pron-popover-card')}
        role="region"
        aria-label={`Pronunciation for ${person.full_name}`}
        data-coverage={effectivePronunciation?.coverage}
      >
        {hasContent ? (
          <PronunciationPopoverBody
            detailsId={detailsId}
            detailsOpen={detailsOpen}
            badgeLabel={badgeLabel}
            playing={playing}
            vm={vm}
            footNote={footNote}
            canEdit={canEdit}
            onTogglePlay={handleTogglePlay}
            onToggleDetails={() => {
              setInteractionState((prev) => ({
                pronunciation: effectivePronunciation,
                selectedVariantIdx:
                  prev.pronunciation === effectivePronunciation ? prev.selectedVariantIdx : null,
                detailsOpen: prev.pronunciation === effectivePronunciation ? !prev.detailsOpen : true,
              }));
            }}
            onSelectVariant={(nextIdx) => {
              setInteractionState((prev) => ({
                pronunciation: effectivePronunciation,
                selectedVariantIdx: nextIdx,
                detailsOpen: prev.pronunciation === effectivePronunciation ? prev.detailsOpen : false,
              }));
            }}
            onDismiss={handleDismiss}
            onEdit={handleEdit}
          />
        ) : (
          <div className={cx(personStyles, 'person-pron-popover-top')}>
            <div className={cx(personStyles, 'person-pron-respelling-wrap')}>
              <span className={cx(personStyles, 'person-pron-respelling-text')}>
                No pronunciation guide yet
              </span>
              {canEdit && (
                <button
                  type="button"
                  className={cx(personStyles, 'person-pron-edit-btn is-inline')}
                  onClick={handleEdit}
                >
                  Add Pronunciation
                </button>
              )}
            </div>
            <PronunciationPopoverCloseButton onDismiss={handleDismiss} />
          </div>
        )}
      </div>
    </div>
  );
};
