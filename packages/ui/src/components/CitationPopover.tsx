import type { MediaItem, SourceRecord } from '@kinloom/core';
import { buildLibrarianCitation } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ClosePopoverOptions } from '../hooks/usePopoverFocusBridge.js';
import { cx, joinClasses } from '../lib/cx.js';
import citationStyles from '../styles/Citations.module.css';
import markdownStyles from './ArchivalMarkdown.module.css';
import { ArchivalImage } from './Atoms.js';
import inspectorStyles from './SourceInspectorDrawer.module.css';
import { getSyncedTopbarHeightPx } from './topBar/useTopBarBehavior.js';

const SAFE_EXTERNAL_URL_RE = /^https?:\/\//i;
const DESKTOP_MARGINALIA_BREAKPOINT = 1024;
const MIN_MARGINALIA_LANE_WIDTH = 220;

export interface PopoverAnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
}

export interface PopoverLaneRect {
  left: number;
  right: number;
  width: number;
}

export interface PopoverCoordinates {
  top: number;
  left: number;
  placement: 'above' | 'below' | 'marginalia';
  maxWidth: number;
}

export function measureStickyHeaderBottom(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return 0;
  }
  const root = document.documentElement;
  const topbarHidden = root.dataset['topbarHidden'];
  if (topbarHidden === 'true') {
    return 0;
  }
  if (topbarHidden === 'false') {
    const inlineVal = Number.parseFloat(root.style.getPropertyValue('--topbar-height'));
    if (Number.isFinite(inlineVal) && inlineVal > 0) {
      return Math.ceil(inlineVal);
    }
    const syncedHeight = getSyncedTopbarHeightPx();
    if (syncedHeight !== null && syncedHeight > 0) {
      return Math.ceil(syncedHeight);
    }
    const cssVar = window.getComputedStyle(root).getPropertyValue('--topbar-height').trim();
    const parsed = Number.parseFloat(cssVar);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
    return 0;
  }
  const headers = document.querySelectorAll<HTMLElement>('header');
  for (const header of headers) {
    const style = window.getComputedStyle(header);
    const rect = header.getBoundingClientRect();
    const isStickyOrFixed = style.position === 'sticky' || style.position === 'fixed';
    const isTopbarClass = typeof header.className === 'string' && header.className.includes('topbar');
    if ((isStickyOrFixed || isTopbarClass) && rect.bottom > 0 && rect.top <= 4) {
      return Math.ceil(rect.bottom);
    }
  }
  const inlineVal = Number.parseFloat(root.style.getPropertyValue('--topbar-height'));
  if (Number.isFinite(inlineVal) && inlineVal > 0) {
    return Math.ceil(inlineVal);
  }
  const cssVar = window.getComputedStyle(root).getPropertyValue('--topbar-height').trim();
  const parsed = Number.parseFloat(cssVar);
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.ceil(parsed);
  }
  return 0;
}

export function measureDesktopMarginaliaLane(anchorEl: HTMLElement): PopoverLaneRect | null {
  if (typeof window === 'undefined' || window.innerWidth < DESKTOP_MARGINALIA_BREAKPOINT) {
    return null;
  }
  const viewportWidth = window.innerWidth;
  const margin = 12;

  const row = anchorEl.closest<HTMLElement>('[class*="folio-marginalia-row"]');
  if (row) {
    const rail = row.querySelector<HTMLElement>(
      '[class*="folio-marginalia-rail"], [class*="folio-marginalia-rail-empty"]'
    );
    if (rail) {
      const rect = rail.getBoundingClientRect();
      if (rect.width >= 180 && rect.left < viewportWidth - margin) {
        return {
          left: rect.left,
          right: Math.min(rect.right, viewportWidth - margin),
          width: Math.min(rect.width, viewportWidth - margin - rect.left),
        };
      }
    }
  }

  const proseContainer = anchorEl.closest<HTMLElement>(
    '[class*="folio-marginalia-main"], [class*="person-biography-entry"], [class*="archival-markdown"]'
  );
  if (proseContainer) {
    const rect = proseContainer.getBoundingClientRect();
    const laneLeft = rect.right + 16;
    const laneWidth = viewportWidth - margin - laneLeft;
    if (rect.width > 0 && laneWidth >= MIN_MARGINALIA_LANE_WIDTH) {
      return {
        left: laneLeft,
        right: viewportWidth - margin,
        width: laneWidth,
      };
    }
  }

  return null;
}

export function computeCitationPopoverPosition(params: {
  anchorRect: PopoverAnchorRect;
  popoverSize: { width: number; height: number };
  viewport: { width: number; height: number };
  margin?: number;
  gap?: number;
  headerBottom?: number;
  marginaliaLane?: PopoverLaneRect | null;
  preferRightLane?: boolean;
}): PopoverCoordinates {
  const margin = params.margin ?? 12;
  const gap = params.gap ?? 8;
  const headerBottom = Math.max(0, params.headerBottom ?? 0);
  const minTop = Math.max(margin, Math.ceil(headerBottom) + margin);

  const availableWidth = Math.max(180, params.viewport.width - margin * 2);
  const maxWidth = Math.min(340, availableWidth);
  const effectiveWidth = Math.min(
    params.popoverSize.width > 0 ? Math.ceil(params.popoverSize.width) : maxWidth,
    maxWidth
  );
  const effectiveHeight = params.popoverSize.height > 0 ? Math.ceil(params.popoverSize.height) : 200;
  const maxLeft = Math.max(margin, Math.floor(params.viewport.width - effectiveWidth - margin));
  const maxTop = Math.max(minTop, Math.floor(params.viewport.height - effectiveHeight - margin));

  if (params.viewport.width >= DESKTOP_MARGINALIA_BREAKPOINT) {
    const lane = params.marginaliaLane;
    if (lane && params.viewport.width - lane.left - margin >= MIN_MARGINALIA_LANE_WIDTH) {
      const laneMaxWidth = Math.min(maxWidth, Math.max(220, params.viewport.width - lane.left - margin));
      const laneEffectiveWidth = Math.min(effectiveWidth, laneMaxWidth);
      const laneMaxLeft = Math.max(margin, Math.floor(params.viewport.width - laneEffectiveWidth - margin));
      const left = Math.round(Math.max(margin, Math.min(lane.left, laneMaxLeft)));
      const rawTop = params.anchorRect.top - 8;
      const top = Math.round(Math.max(minTop, Math.min(rawTop, maxTop)));
      return {
        top,
        left,
        placement: 'marginalia',
        maxWidth: Math.floor(laneMaxWidth),
      };
    }

    if (params.preferRightLane) {
      const rightLaneLeft = Math.max(margin, Math.floor(params.viewport.width - effectiveWidth - margin));
      if (rightLaneLeft >= params.anchorRect.right + 16) {
        const rawTop = params.anchorRect.top - 8;
        const top = Math.round(Math.max(minTop, Math.min(rawTop, maxTop)));
        return {
          top,
          left: Math.round(rightLaneLeft),
          placement: 'marginalia',
          maxWidth: Math.floor(maxWidth),
        };
      }
    }
  }

  // Center horizontally on narrow mobile viewports (<= 480px); otherwise clamp near anchor
  const idealLeft =
    params.viewport.width <= 480
      ? (params.viewport.width - effectiveWidth) / 2
      : params.anchorRect.left + params.anchorRect.width / 2 - effectiveWidth / 2;
  const left = Math.max(margin, Math.min(Math.round(idealLeft), maxLeft));

  // Vertical flip-before-shift: prefer below when it fits; flip above if below clips and above fits; else pick roomier side and clamp
  const spaceBelow = params.viewport.height - params.anchorRect.bottom - gap - margin;
  const spaceAbove = params.anchorRect.top - gap - minTop;

  let placement: 'above' | 'below';
  let rawTop: number;
  if (spaceBelow >= effectiveHeight) {
    placement = 'below';
    rawTop = params.anchorRect.bottom + gap;
  } else if (spaceAbove >= effectiveHeight) {
    placement = 'above';
    rawTop = params.anchorRect.top - gap - effectiveHeight;
  } else if (spaceBelow >= spaceAbove) {
    placement = 'below';
    rawTop = params.anchorRect.bottom + gap;
  } else {
    placement = 'above';
    rawTop = params.anchorRect.top - gap - effectiveHeight;
  }

  const top = Math.max(minTop, Math.min(Math.round(rawTop), maxTop));

  return {
    top,
    left,
    placement,
    maxWidth: Math.floor(maxWidth),
  };
}

export interface CitationPopoverProps {
  id: string;
  footnoteNumber: number;
  source: SourceRecord;
  media: MediaItem | null;
  mediaUrl: string | null;
  anchorEl: HTMLElement;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onBlur: (event: React.FocusEvent<HTMLElement>) => void;
  onClose: (options?: ClosePopoverOptions) => void;
  onInspectSource?: ((sourceId: string) => void) | undefined;
  onOpenMedia?: ((media: MediaItem) => void) | undefined;
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function measurePopoverCoords(anchorEl: HTMLElement, popoverEl: HTMLElement | null): PopoverCoordinates {
  const popRect = popoverEl?.getBoundingClientRect();
  return computeCitationPopoverPosition({
    anchorRect: anchorEl.getBoundingClientRect(),
    popoverSize: {
      width: popRect?.width ?? 340,
      height: popRect?.height ?? 200,
    },
    viewport: {
      width: typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024,
      height: typeof window !== 'undefined' ? window.innerHeight || 768 : 768,
    },
    headerBottom: measureStickyHeaderBottom(),
    marginaliaLane: measureDesktopMarginaliaLane(anchorEl),
    preferRightLane: true,
  });
}

function isAnchorScrolledOut(anchorEl: HTMLElement): boolean {
  const rect = anchorEl.getBoundingClientRect();
  const viewportHeight = window.innerHeight || 768;
  return (rect.width > 0 || rect.height > 0) && (rect.bottom < 0 || rect.top > viewportHeight);
}

const INITIAL_POPOVER_COORDS: PopoverCoordinates = {
  top: 0,
  left: 0,
  placement: 'below',
  maxWidth: 340,
};

function areCoordsEqual(a: PopoverCoordinates, b: PopoverCoordinates): boolean {
  return a.top === b.top && a.left === b.left && a.placement === b.placement && a.maxWidth === b.maxWidth;
}

function useCitationPopoverPosition(params: {
  anchorEl: HTMLElement;
  popoverRef: React.RefObject<HTMLDivElement | null>;
  onClose: (options?: ClosePopoverOptions) => void;
  layoutKey: string;
}): { coords: PopoverCoordinates; reposition: () => void } {
  const { anchorEl, popoverRef, onClose, layoutKey } = params;
  const [coords, setCoords] = useState<PopoverCoordinates>(INITIAL_POPOVER_COORDS);

  const reposition = useCallback(() => {
    const next = measurePopoverCoords(anchorEl, popoverRef.current);
    setCoords((prev) => (areCoordsEqual(prev, next) ? prev : next));
  }, [anchorEl, popoverRef]);

  useIsoLayoutEffect(() => {
    reposition();
  }, [reposition, layoutKey]);

  useEffect(() => {
    let rafId: number | null = null;
    let checkScrollOut = false;

    const flush = (): void => {
      rafId = null;
      const shouldCheckOut = checkScrollOut;
      checkScrollOut = false;
      if (shouldCheckOut && isAnchorScrolledOut(anchorEl)) {
        onClose({ restoreFocus: false });
        return;
      }
      reposition();
    };

    const schedule = (fromScroll: boolean): void => {
      if (fromScroll) {
        checkScrollOut = true;
      }
      if (rafId !== null) {
        return;
      }
      rafId = window.requestAnimationFrame(flush);
    };

    const handleScroll = (): void => {
      schedule(true);
    };
    const handleResize = (): void => {
      schedule(false);
    };

    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [anchorEl, onClose, reposition]);

  return { coords, reposition };
}

const CitationPopoverMeta: React.FC<{
  repository: string | null | undefined;
  safeExternalUrl: string | null;
  urlHost: string | null | undefined;
}> = ({ repository, safeExternalUrl, urlHost }) => {
  if (!repository && !safeExternalUrl) {
    return null;
  }
  return (
    <div className={cx(markdownStyles, 'citation-popover-meta')}>
      {repository && <span>{repository}</span>}
      {safeExternalUrl && (
        <a
          href={safeExternalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={joinClasses(
            cx(markdownStyles, 'citation-popover-ext-link'),
            cx(inspectorStyles, 'citation-popover-ext-anchor')
          )}
          translate="no"
        >
          {urlHost || 'External archive'} ↗
        </a>
      )}
    </div>
  );
};

const CitationPopoverMedia: React.FC<{
  media: MediaItem;
  trimmedMediaUrl: string;
  onOpenMedia?: ((media: MediaItem) => void) | undefined;
  onClose: (options?: ClosePopoverOptions) => void;
  onLoad: () => void;
  onError: () => void;
}> = ({ media, trimmedMediaUrl, onOpenMedia, onClose, onLoad, onError }) => {
  const image = (
    <ArchivalImage
      src={trimmedMediaUrl}
      alt={media.caption}
      frameClassName={cx(markdownStyles, 'citation-popover-media-image-frame')}
      className={cx(markdownStyles, 'citation-popover-media-img')}
      frameStyle={{ width: '100%' }}
      loading="eager"
      fallback={null}
      onLoad={onLoad}
      onError={onError}
    />
  );

  return (
    <div className={cx(markdownStyles, 'citation-popover-media-wrap')}>
      {onOpenMedia ? (
        <button
          type="button"
          className={joinClasses(
            cx(markdownStyles, 'citation-popover-media-btn'),
            cx(inspectorStyles, 'citation-popover-media-trigger')
          )}
          aria-label={`Open full archival scan: ${media.caption}`}
          onClick={() => {
            onClose({ restoreFocus: false });
            onOpenMedia(media);
          }}
        >
          <span className={cx(markdownStyles, 'citation-popover-media-frame')}>{image}</span>
          <span className={cx(markdownStyles, 'citation-popover-media-caption')}>{media.caption}</span>
        </button>
      ) : (
        <figure className={cx(markdownStyles, 'citation-popover-media-figure')}>
          <div className={cx(markdownStyles, 'citation-popover-media-frame')}>{image}</div>
          <figcaption className={cx(markdownStyles, 'citation-popover-media-caption')}>
            {media.caption}
          </figcaption>
        </figure>
      )}
    </div>
  );
};

export const CitationPopover: React.FC<CitationPopoverProps> = ({
  id,
  footnoteNumber,
  source,
  media,
  mediaUrl,
  anchorEl,
  popoverRef,
  onMouseEnter,
  onMouseLeave,
  onBlur,
  onClose,
  onInspectSource,
  onOpenMedia,
}) => {
  const [failedMediaUrl, setFailedMediaUrl] = useState<string | null>(null);
  const imageFailed = failedMediaUrl !== null && failedMediaUrl === mediaUrl;
  const { coords, reposition } = useCitationPopoverPosition({
    anchorEl,
    popoverRef,
    onClose,
    layoutKey: `${source.id}:${mediaUrl ?? ''}:${String(imageFailed)}`,
  });

  const citation = buildLibrarianCitation(source);
  const safeExternalUrl = citation.url && SAFE_EXTERNAL_URL_RE.test(citation.url) ? citation.url : null;
  const trimmedMediaUrl = mediaUrl?.trim() || null;
  const showMediaPreview = Boolean(media && trimmedMediaUrl && !imageFailed);

  const card = (
    <dialog
      ref={(el) => {
        if (el) {
          el.setAttribute('role', 'dialog');
        }
        (popoverRef as React.RefObject<HTMLElement | null>).current = el;
      }}
      open
      id={id}
      aria-label={`Source citation ${footnoteNumber}`}
      className={joinClasses(
        cx(markdownStyles, `citation-popover is-${coords.placement} print-hide`),
        cx(inspectorStyles, 'citation-popover-surface')
      )}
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
          <span className={cx(markdownStyles, 'citation-popover-num')} translate="no">
            [{footnoteNumber}]
          </span>
          <span className={cx(citationStyles, `evidence-tier-badge tier-${citation.tier}`)}>
            {citation.tierLabel}
          </span>
        </div>
        <button
          type="button"
          className={joinClasses(
            cx(markdownStyles, 'citation-popover-close'),
            cx(inspectorStyles, 'citation-popover-close-btn')
          )}
          aria-label="Close citation preview"
          onClick={() => {
            onClose({ restoreFocus: true });
          }}
        >
          ×
        </button>
      </div>

      <p className={cx(markdownStyles, 'citation-popover-body')}>{citation.title}</p>

      <CitationPopoverMeta
        repository={citation.repository}
        safeExternalUrl={safeExternalUrl}
        urlHost={citation.urlHost}
      />

      {showMediaPreview && media && trimmedMediaUrl && (
        <CitationPopoverMedia
          media={media}
          trimmedMediaUrl={trimmedMediaUrl}
          onOpenMedia={onOpenMedia}
          onClose={onClose}
          onLoad={reposition}
          onError={() => {
            setFailedMediaUrl(mediaUrl);
          }}
        />
      )}

      {onInspectSource && (
        <div className={cx(markdownStyles, 'citation-popover-footer')}>
          <button
            type="button"
            className={joinClasses(
              cx(markdownStyles, 'citation-popover-inspect-btn'),
              cx(inspectorStyles, 'citation-popover-inspect-action')
            )}
            onClick={() => {
              onClose({ restoreFocus: false });
              onInspectSource(source.id);
            }}
          >
            Inspect full source
          </button>
        </div>
      )}
    </dialog>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(card, document.body);
  }
  return card;
};
