import type { Person, Place, Pronunciation, PronunciationCoverage } from '@kinloom/core';
import { resolvePersonPronunciation, resolvePlacePronunciation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  isNonMousePointerType,
  isWithinPointerWindow,
  RECENT_POINTER_DOWN_WINDOW_MS,
  RECENT_TOUCH_WINDOW_MS,
  supportsFinePointerHover,
} from '../browser/pointerModality.js';
import { useOptionalArchiveData } from '../context/ArchiveDataContext.js';
import { type ClosePopoverOptions, usePopoverFocusBridge } from '../hooks/usePopoverFocusBridge.js';
import { cx } from '../lib/cx.js';
import markdownStyles from './ArchivalMarkdown.module.css';
import {
  computeCitationPopoverPosition,
  measureStickyHeaderBottom,
  type PopoverCoordinates,
} from './CitationPopover.js';
import { hasPronunciationContent, PronunciationBadge } from './PronunciationBadge.js';
import pronunciationBadgeStyles from './PronunciationBadge.module.css';

const POPOVER_CLOSE_DELAY_MS = 150;
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export type InlineEntityMentionProps = (
  | {
      kind: 'person';
      person: Person;
      place?: undefined | undefined;
    }
  | {
      kind: 'place';
      place: Place;
      person?: undefined | undefined;
    }
) & {
  displayText: string;
  baseUrl?: string | undefined;
  pronunciations?: Readonly<Record<string, Pronunciation>> | undefined;
};

function formatPlaceTypeLabel(placeType?: string | null): string {
  if (!placeType) {
    return 'Place';
  }
  return placeType.replaceAll('_', ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatPersonDates(person: Person): string {
  const birth = person.birth_edtf?.trim() || (person.birth_year ? String(person.birth_year) : '?');
  const death =
    person.death_edtf?.trim() ||
    (person.death_year ? String(person.death_year) : person.is_living ? 'Living' : '?');
  return `${birth} — ${death}`;
}

interface ResolvedEntityMention {
  isLivingPerson: boolean;
  href: string;
  entityTitle: string;
  kindBadgeLabel: string;
  metaText: string;
  pronunciation: Pronunciation | null;
  pronunciationLabel: string;
  pronunciationCoverage: PronunciationCoverage | undefined;
  pronunciationMatchedPart: string | undefined;
  showPronunciation: boolean;
}

function resolveEntityMention(
  props: InlineEntityMentionProps,
  lexicon: Readonly<Record<string, Pronunciation>> | undefined
): ResolvedEntityMention {
  if (props.kind === 'person') {
    const isLivingPerson = props.person.is_living || props.person.full_name === 'Living';
    const personPronunciation = !isLivingPerson ? resolvePersonPronunciation(props.person, lexicon) : null;
    const coverage = personPronunciation?.coverage;
    const matchedPart = personPronunciation?.matchedPart;
    const pronunciationLabel =
      coverage && coverage !== 'full'
        ? matchedPart || props.person.surname || props.person.full_name
        : props.person.full_name;
    return {
      isLivingPerson,
      href: `/person/${props.person.slug}`,
      entityTitle: props.person.full_name,
      kindBadgeLabel: 'Person',
      metaText: formatPersonDates(props.person),
      pronunciation: personPronunciation,
      pronunciationLabel,
      pronunciationCoverage: coverage,
      pronunciationMatchedPart: matchedPart,
      showPronunciation: hasPronunciationContent(personPronunciation),
    };
  }
  const placePronunciation = resolvePlacePronunciation(props.place, lexicon);
  const placeLabel = formatPlaceTypeLabel(props.place.place_type);
  return {
    isLivingPerson: false,
    href: `/place/${props.place.slug}`,
    entityTitle: props.place.full_name,
    kindBadgeLabel: placeLabel,
    metaText: placeLabel,
    pronunciation: placePronunciation,
    pronunciationLabel: props.place.name,
    pronunciationCoverage: undefined,
    pronunciationMatchedPart: undefined,
    showPronunciation: hasPronunciationContent(placePronunciation),
  };
}

function useEntityMentionPopover(
  anchorRef: React.RefObject<HTMLAnchorElement | null>,
  popoverRef: React.RefObject<HTMLDialogElement | null>
) {
  const closeTimerRef = useRef<number | null>(null);
  const lastTouchAtRef = useRef<number>(0);
  const lastPointerDownAtRef = useRef<number>(0);
  const [openMode, setOpenMode] = useState<'closed' | 'hover' | 'focus'>('closed');
  const [coords, setCoords] = useState<PopoverCoordinates>({
    top: 0,
    left: 0,
    placement: 'below',
    maxWidth: 320,
  });

  const isOpen = openMode !== 'closed';
  const canUseHoverPreview = useCallback(
    () =>
      supportsFinePointerHover() && !isWithinPointerWindow(lastTouchAtRef.current, RECENT_TOUCH_WINDOW_MS),
    []
  );

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const dismissPopover = useCallback(() => {
    clearCloseTimer();
    setOpenMode('closed');
  }, [clearCloseTimer]);

  const { closePopover, isRestoringFocus } = usePopoverFocusBridge({
    isOpen,
    anchorRef,
    popoverRef,
    onDismiss: dismissPopover,
  });

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpenMode('closed');
    }, POPOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const reposition = useCallback(() => {
    if (!anchorRef.current) {
      return;
    }
    const anchorRect = anchorRef.current.getBoundingClientRect();
    const popRect = popoverRef.current?.getBoundingClientRect();
    setCoords(
      computeCitationPopoverPosition({
        anchorRect,
        popoverSize: {
          width: popRect?.width ?? 300,
          height: popRect?.height ?? 160,
        },
        viewport: {
          width: window.innerWidth || 1024,
          height: window.innerHeight || 768,
        },
        headerBottom: measureStickyHeaderBottom(),
      })
    );
  }, [anchorRef, popoverRef]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  useIsoLayoutEffect(() => {
    if (isOpen) {
      reposition();
    }
  }, [isOpen, reposition]);

  const handleOutsidePointerDown = useEffectEvent((event: Event): void => {
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    if (anchorRef.current?.contains(target) || popoverRef.current?.contains(target)) {
      return;
    }
    closePopover({ restoreFocus: false });
  });

  const handleViewportChange = useEffectEvent((): void => {
    reposition();
  });

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    let rafId: number | null = null;
    const onOutsidePointerDown = (event: Event): void => {
      handleOutsidePointerDown(event);
    };
    const onViewportChange = (): void => {
      if (rafId !== null) {
        return;
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        handleViewportChange();
      });
    };
    document.addEventListener('pointerdown', onOutsidePointerDown);
    document.addEventListener('mousedown', onOutsidePointerDown);
    window.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
    window.addEventListener('resize', onViewportChange, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      document.removeEventListener('pointerdown', onOutsidePointerDown);
      document.removeEventListener('mousedown', onOutsidePointerDown);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [isOpen]);

  const handleTouchInteraction = useCallback(() => {
    lastTouchAtRef.current = Date.now();
  }, []);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    const now = Date.now();
    lastPointerDownAtRef.current = now;
    if (isNonMousePointerType(event.pointerType)) {
      lastTouchAtRef.current = now;
    }
  }, []);

  const handlePointerEnter = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (isNonMousePointerType(event.pointerType)) {
      lastTouchAtRef.current = Date.now();
    }
  }, []);

  const handlePointerCancel = useCallback(() => {
    lastPointerDownAtRef.current = 0;
  }, []);

  const handleMouseEnter = useCallback(() => {
    if (!canUseHoverPreview()) {
      return;
    }
    clearCloseTimer();
    setOpenMode('hover');
  }, [canUseHoverPreview, clearCloseTimer]);

  const handleMouseLeave = useCallback(() => {
    if (!canUseHoverPreview()) {
      return;
    }
    scheduleClose();
  }, [canUseHoverPreview, scheduleClose]);

  const handleFocus = useCallback(() => {
    if (isRestoringFocus()) {
      return;
    }
    const now = Date.now();
    if (
      isWithinPointerWindow(lastTouchAtRef.current, RECENT_TOUCH_WINDOW_MS, now) ||
      isWithinPointerWindow(lastPointerDownAtRef.current, RECENT_POINTER_DOWN_WINDOW_MS, now)
    ) {
      return;
    }
    clearCloseTimer();
    setOpenMode('focus');
  }, [clearCloseTimer, isRestoringFocus]);

  const handleBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      lastPointerDownAtRef.current = 0;
      const related = event.relatedTarget;
      const staysInside =
        related instanceof Node &&
        (popoverRef.current?.contains(related) || anchorRef.current?.contains(related));
      if (!staysInside) {
        setOpenMode((prev) => (prev === 'focus' ? 'closed' : prev));
      }
    },
    [anchorRef, popoverRef]
  );

  const handleAnchorClick = useCallback(() => {
    lastPointerDownAtRef.current = 0;
    closePopover({ restoreFocus: false });
  }, [closePopover]);

  return {
    isOpen,
    coords,
    closePopover,
    handleTouchInteraction,
    handlePointerDown,
    handlePointerEnter,
    handlePointerCancel,
    handleMouseEnter,
    handleMouseLeave,
    handleFocus,
    handleBlur,
    handleAnchorClick,
  };
}

const RouterAwareLink: React.FC<{
  inRouter: boolean;
  href: string;
  anchorRef?: React.RefObject<HTMLAnchorElement | null>;
  className: string;
  ariaDescribedBy?: string | undefined;
  onPointerEnter?: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel?: () => void;
  onTouchStart?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onFocus?: () => void;
  onBlur?: (event: React.FocusEvent<HTMLElement>) => void;
  onClick: () => void;
  children: React.ReactNode;
}> = ({
  inRouter,
  href,
  anchorRef,
  className,
  ariaDescribedBy,
  onPointerEnter,
  onPointerDown,
  onPointerCancel,
  onTouchStart,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onClick,
  children,
}) => {
  const shared = {
    ref: anchorRef,
    className,
    'aria-describedby': ariaDescribedBy,
    onPointerEnter,
    onPointerDown,
    onPointerCancel,
    onTouchStart,
    onMouseEnter,
    onMouseLeave,
    onFocus,
    onBlur,
    onClick,
  };
  return inRouter ? (
    <Link to={href} {...shared}>
      {children}
    </Link>
  ) : (
    <a href={href} {...shared}>
      {children}
    </a>
  );
};

const EntityMentionPopover: React.FC<{
  kind: 'person' | 'place';
  popoverId: string;
  popoverRef: React.RefObject<HTMLDialogElement | null>;
  coords: PopoverCoordinates;
  resolved: ResolvedEntityMention;
  baseUrl?: string | undefined;
  inRouter: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onBlur: (event: React.FocusEvent<HTMLElement>) => void;
  onClose: (options?: ClosePopoverOptions) => void;
}> = ({
  kind,
  popoverId,
  popoverRef,
  coords,
  resolved,
  baseUrl,
  inRouter,
  onMouseEnter,
  onMouseLeave,
  onBlur,
  onClose,
}) => {
  const dialog = (
    <dialog
      ref={(el) => {
        if (el) {
          el.setAttribute('role', 'dialog');
        }
        popoverRef.current = el;
      }}
      open
      id={popoverId}
      aria-label={`${resolved.entityTitle} preview`}
      className={cx(markdownStyles, `citation-popover entity-popover is-${coords.placement} print-hide`)}
      style={{
        top: coords.top,
        left: coords.left,
        maxWidth: coords.maxWidth,
        margin: 0,
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onBlur={onBlur}
    >
      <div className={cx(markdownStyles, 'citation-popover-header')}>
        <div className={cx(markdownStyles, 'citation-popover-header-meta')}>
          <span className={cx(pronunciationBadgeStyles, `entity-popover-kind is-${kind}`)}>
            {resolved.kindBadgeLabel}
          </span>
        </div>
        <button
          type="button"
          className={cx(markdownStyles, 'citation-popover-close')}
          aria-label={`Close ${resolved.entityTitle} preview`}
          onClick={() => {
            onClose({ restoreFocus: true });
          }}
        >
          ×
        </button>
      </div>

      <div className={cx(pronunciationBadgeStyles, 'entity-popover-title')}>{resolved.entityTitle}</div>

      <div className={cx(markdownStyles, 'citation-popover-meta')}>
        <span>{resolved.metaText}</span>
      </div>

      {resolved.showPronunciation && (
        <div className={cx(pronunciationBadgeStyles, 'entity-popover-pronunciation')}>
          <PronunciationBadge
            pronunciation={resolved.pronunciation}
            label={resolved.pronunciationLabel}
            coverage={resolved.pronunciationCoverage}
            matchedPart={resolved.pronunciationMatchedPart}
            baseUrl={baseUrl}
            compact
          />
        </div>
      )}

      <div className={cx(markdownStyles, 'citation-popover-footer')}>
        <RouterAwareLink
          inRouter={inRouter}
          href={resolved.href}
          className={cx(pronunciationBadgeStyles, 'entity-popover-profile-link')}
          onClick={() => {
            onClose({ restoreFocus: false });
          }}
        >
          View profile →
        </RouterAwareLink>
      </div>
    </dialog>
  );

  return typeof document !== 'undefined' && document.body ? createPortal(dialog, document.body) : dialog;
};

export const InlineEntityMention: React.FC<InlineEntityMentionProps> = (props) => {
  const { kind, displayText, baseUrl, pronunciations: pronunciationsProp } = props;
  const archiveData = useOptionalArchiveData();
  const lexicon = pronunciationsProp ?? archiveData?.pronunciations;
  const inRouter = useInRouterContext();
  const popoverId = useId();
  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  const popoverRef = useRef<HTMLDialogElement | null>(null);

  const resolved = resolveEntityMention(props, lexicon);
  const popover = useEntityMentionPopover(anchorRef, popoverRef);

  if (resolved.isLivingPerson) {
    return <span>Living</span>;
  }

  return (
    <span className={cx(pronunciationBadgeStyles, `inline-entity-mention is-${kind}`)}>
      <RouterAwareLink
        inRouter={inRouter}
        href={resolved.href}
        anchorRef={anchorRef}
        className={`inline-entity-link is-${kind}${popover.isOpen ? ' is-active' : ''}`}
        ariaDescribedBy={popover.isOpen ? popoverId : undefined}
        onPointerEnter={popover.handlePointerEnter}
        onPointerDown={popover.handlePointerDown}
        onPointerCancel={popover.handlePointerCancel}
        onTouchStart={popover.handleTouchInteraction}
        onMouseEnter={popover.handleMouseEnter}
        onMouseLeave={popover.handleMouseLeave}
        onFocus={popover.handleFocus}
        onBlur={popover.handleBlur}
        onClick={popover.handleAnchorClick}
      >
        {displayText}
      </RouterAwareLink>
      {popover.isOpen && (
        <EntityMentionPopover
          kind={kind}
          popoverId={popoverId}
          popoverRef={popoverRef}
          coords={popover.coords}
          resolved={resolved}
          baseUrl={baseUrl}
          inRouter={inRouter}
          onMouseEnter={popover.handleMouseEnter}
          onMouseLeave={popover.handleMouseLeave}
          onBlur={popover.handleBlur}
          onClose={popover.closePopover}
        />
      )}
    </span>
  );
};
