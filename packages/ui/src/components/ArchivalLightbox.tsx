import type React from 'react';
import { useCallback, useId, useRef, useState } from 'react';
import { cx } from '../lib/cx.js';
import {
  clampLightboxPan,
  LIGHTBOX_MIN_ZOOM,
  type LightboxPanOffset,
  resolveLightboxSwipeDirection,
  stepLightboxIndex,
  stepLightboxZoom,
} from '../lib/lightboxModel.js';
import styles from './ArchivalLightbox.module.css';
import {
  type ArchivalLightboxItem,
  dispatchLightboxKeyDown,
  LightboxFooter,
  LightboxHeader,
  LightboxStage,
  resolveLightboxTextMeta,
} from './lightbox/LightboxParts.js';
import {
  useLightboxDismiss,
  useLightboxModalSync,
  useLightboxScrollLock,
} from './lightbox/useLightboxDialog.js';

export type { ArchivalLightboxItem };

export interface ArchivalLightboxProps {
  readonly items: readonly ArchivalLightboxItem[];
  readonly activeIndex: number | null;
  readonly onClose: () => void;
  readonly onChangeIndex: (nextIndex: number) => void;
  readonly thumbnailsAriaLabel?: string;
}

interface DragState {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
  readonly originPan: LightboxPanOffset;
}

interface SwipeState {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
}

const ZERO_PAN: LightboxPanOffset = { x: 0, y: 0 };

interface LightboxTransformState {
  readonly itemId: string | null;
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
}

function useLightboxTransform(activeItemId: string | null, stageRef: React.RefObject<HTMLDivElement | null>) {
  const [transform, setTransform] = useState<LightboxTransformState>({
    itemId: null,
    zoom: LIGHTBOX_MIN_ZOOM,
    pan: ZERO_PAN,
  });

  const zoom = transform.itemId === activeItemId ? transform.zoom : LIGHTBOX_MIN_ZOOM;
  const pan = transform.itemId === activeItemId ? transform.pan : ZERO_PAN;

  const measureStageSpan = useCallback((): number => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 ? Math.max(rect.width, rect.height) : 420;
  }, [stageRef]);

  const applyZoom = useCallback(
    (nextZoom: number) => {
      const span = measureStageSpan();
      setTransform((prev) => {
        const basePan = prev.itemId === activeItemId ? prev.pan : ZERO_PAN;
        return { itemId: activeItemId, zoom: nextZoom, pan: clampLightboxPan(basePan, nextZoom, span) };
      });
    },
    [activeItemId, measureStageSpan]
  );

  const applyPan = useCallback(
    (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => {
      const span = measureStageSpan();
      setTransform((prev) => {
        const currentZoom = prev.itemId === activeItemId ? prev.zoom : LIGHTBOX_MIN_ZOOM;
        const currentPan = prev.itemId === activeItemId ? prev.pan : ZERO_PAN;
        return {
          itemId: activeItemId,
          zoom: currentZoom,
          pan: clampLightboxPan(updater(currentPan), currentZoom, span),
        };
      });
    },
    [activeItemId, measureStageSpan]
  );

  return { zoom, pan, applyZoom, applyPan };
}

function useLightboxGestures(params: {
  zoom: number;
  pan: LightboxPanOffset;
  totalItems: number;
  applyPan: (updater: (currentPan: LightboxPanOffset) => LightboxPanOffset) => void;
  handlePrev: () => void;
  handleNext: () => void;
}) {
  const { zoom, pan, totalItems, applyPan, handlePrev, handleNext } = params;
  const dragRef = useRef<DragState | null>(null);
  const swipeRef = useRef<SwipeState | null>(null);
  const [isPanning, setIsPanning] = useState(false);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement | null)?.closest('button')) {
      return;
    }
    if (zoom <= LIGHTBOX_MIN_ZOOM) {
      if (totalItems > 1) {
        swipeRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
      }
      return;
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originPan: pan,
    };
    setIsPanning(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }
    applyPan(() => ({
      x: drag.originPan.x + (event.clientX - drag.startX),
      y: drag.originPan.y + (event.clientY - drag.startY),
    }));
  };

  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current !== null && dragRef.current.pointerId === event.pointerId) {
      dragRef.current = null;
      setIsPanning(false);
    }
    const activeSwipe = swipeRef.current;
    if (activeSwipe === null || activeSwipe.pointerId !== event.pointerId) {
      return;
    }
    swipeRef.current = null;
    if (event.type === 'pointercancel') {
      return;
    }
    const direction = resolveLightboxSwipeDirection(
      event.clientX - activeSwipe.startX,
      event.clientY - activeSwipe.startY
    );
    if (direction === 'next') {
      handleNext();
    } else if (direction === 'prev') {
      handlePrev();
    }
  };

  return { isPanning, onPointerDown, onPointerMove, onPointerEnd };
}

function getActiveItem(
  items: readonly ArchivalLightboxItem[],
  activeIndex: number | null
): ArchivalLightboxItem | null {
  if (activeIndex === null || activeIndex < 0 || activeIndex >= items.length) {
    return null;
  }
  return items[activeIndex] ?? null;
}

/**
 * Accessible top-layer archival image lightbox built on the native `<dialog>` element
 * with 1×–4× zoom, pointer/keyboard pan, multi-photo keyboard & swipe navigation, and light-dismiss support.
 */
export const ArchivalLightbox: React.FC<ArchivalLightboxProps> = ({
  items,
  activeIndex,
  onClose,
  onChangeIndex,
  thumbnailsAriaLabel = 'Archival photo thumbnails',
}) => {
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const activeItem = getActiveItem(items, activeIndex);
  const isOpen = activeItem !== null;
  const { zoom, pan, applyZoom, applyPan } = useLightboxTransform(activeItem?.id ?? null, stageRef);

  useLightboxScrollLock(isOpen);
  useLightboxModalSync(dialogRef, closeButtonRef, isOpen);
  useLightboxDismiss(dialogRef, isOpen, onClose);

  const handleCloseButton = (): void => {
    const dialog = dialogRef.current;
    if (dialog && typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
      return;
    }
    onClose();
  };

  const handlePrev = useCallback(() => {
    if (activeIndex !== null && items.length > 1) {
      onChangeIndex(stepLightboxIndex(activeIndex, items.length, 'prev'));
    }
  }, [activeIndex, items.length, onChangeIndex]);

  const handleNext = useCallback(() => {
    if (activeIndex !== null && items.length > 1) {
      onChangeIndex(stepLightboxIndex(activeIndex, items.length, 'next'));
    }
  }, [activeIndex, items.length, onChangeIndex]);

  const gestures = useLightboxGestures({
    zoom,
    pan,
    totalItems: items.length,
    applyPan,
    handlePrev,
    handleNext,
  });

  if (!activeItem || activeIndex === null) {
    return null;
  }

  const { headerTitle, distinctFooterCaption, imageAlt } = resolveLightboxTextMeta(activeItem);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className={cx(styles, 'archival-lightbox-dialog')}
      onKeyDown={(event) => {
        dispatchLightboxKeyDown({
          event,
          dialog: dialogRef.current,
          zoom,
          onClose,
          applyZoom,
          applyPan,
          handlePrev,
          handleNext,
        });
      }}
    >
      <LightboxHeader
        headingId={headingId}
        headerTitle={headerTitle}
        activeIndex={activeIndex}
        totalItems={items.length}
        zoom={zoom}
        pan={pan}
        closeButtonRef={closeButtonRef}
        onZoomOut={() => {
          applyZoom(stepLightboxZoom(zoom, 'out'));
        }}
        onZoomIn={() => {
          applyZoom(stepLightboxZoom(zoom, 'in'));
        }}
        onReset={() => {
          applyZoom(LIGHTBOX_MIN_ZOOM);
        }}
        onClose={handleCloseButton}
      />

      <LightboxStage
        stageRef={stageRef}
        activeItem={activeItem}
        headerTitle={headerTitle}
        imageAlt={imageAlt}
        hasMultipleItems={items.length > 1}
        zoom={zoom}
        pan={pan}
        isPanning={gestures.isPanning}
        onWheelZoom={(direction) => {
          applyZoom(stepLightboxZoom(zoom, direction));
        }}
        onPointerDown={gestures.onPointerDown}
        onPointerMove={gestures.onPointerMove}
        onPointerEnd={gestures.onPointerEnd}
        onPrev={handlePrev}
        onNext={handleNext}
      />

      <LightboxFooter
        items={items}
        activeIndex={activeIndex}
        distinctFooterCaption={distinctFooterCaption}
        meta={activeItem.meta}
        thumbnailsAriaLabel={thumbnailsAriaLabel}
        onChangeIndex={onChangeIndex}
      />
    </dialog>
  );
};
