import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import imageStyles from './ArchivalImage.module.css';
import { resolveAssetUrl } from './formatters.js';

export type ArchivalImageStatus =
  | { readonly kind: 'empty' }
  | { readonly kind: 'loading'; readonly src: string }
  | { readonly kind: 'loaded'; readonly src: string }
  | { readonly kind: 'error'; readonly src: string };

type LoadOutcome =
  | { readonly kind: 'loaded'; readonly src: string }
  | { readonly kind: 'error'; readonly src: string };

function resolveImageStatus(resolvedSrc: string, outcome: LoadOutcome | null): ArchivalImageStatus {
  if (!resolvedSrc) {
    return { kind: 'empty' };
  }
  if (outcome && outcome.src === resolvedSrc) {
    return outcome;
  }
  return { kind: 'loading', src: resolvedSrc };
}

function resolveArchivalImageSrc(src: string | null | undefined, baseUrl: string | undefined): string {
  return baseUrl !== undefined ? resolveAssetUrl(src, baseUrl) : (src?.trim() ?? '');
}

export function useArchivalImageStatus(resolvedSrc: string): {
  readonly status: ArchivalImageStatus;
  readonly imgRef: React.RefObject<HTMLImageElement | null>;
  readonly markLoaded: () => void;
  readonly markError: () => void;
} {
  const [prevSrc, setPrevSrc] = useState(resolvedSrc);
  const [outcome, setOutcome] = useState<LoadOutcome | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  if (resolvedSrc !== prevSrc) {
    setPrevSrc(resolvedSrc);
    setOutcome(null);
  }

  const status = resolveImageStatus(resolvedSrc, outcome);

  useEffect(() => {
    if (!resolvedSrc) {
      return;
    }
    const el = imgRef.current;
    if (!el?.complete) {
      return;
    }
    const nextKind = el.naturalWidth > 0 ? 'loaded' : 'error';
    setOutcome((cur) =>
      cur?.kind === nextKind && cur.src === resolvedSrc ? cur : { kind: nextKind, src: resolvedSrc }
    );
  }, [resolvedSrc]);

  const markLoaded = (): void => {
    if (resolvedSrc) {
      setOutcome({ kind: 'loaded', src: resolvedSrc });
    }
  };

  const markError = (): void => {
    if (resolvedSrc) {
      setOutcome({ kind: 'error', src: resolvedSrc });
    }
  };

  return { status, imgRef, markLoaded, markError };
}

export interface ArchivalImageProps {
  readonly src: string | null | undefined;
  readonly alt: string;
  readonly baseUrl?: string;
  readonly frameClassName?: string;
  readonly frameStyle?: React.CSSProperties;
  readonly className?: string;
  readonly style?: React.CSSProperties;
  readonly loading?: 'eager' | 'lazy';
  readonly decoding?: 'async' | 'sync' | 'auto';
  readonly fetchPriority?: 'high' | 'low';
  readonly draggable?: boolean;
  readonly width?: number | string;
  readonly height?: number | string;
  readonly sizes?: string;
  readonly allowOverflow?: boolean;
  readonly hideLoadingGlyph?: boolean;
  readonly fallbackCaption?: string;
  readonly fallbackCompact?: boolean;
  readonly fallback?: React.ReactNode;
  readonly onLoad?: React.ReactEventHandler<HTMLImageElement>;
  readonly onError?: React.ReactEventHandler<HTMLImageElement>;
}

const ArchivalPlateGlyph: React.FC<{ readonly compact?: boolean }> = ({ compact = false }) => (
  <svg
    className={cx(imageStyles, 'archival-image-fallback-glyph')}
    width={compact ? 18 : 26}
    height={compact ? 18 : 26}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="16" rx="1.5" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M4.5 18l5.2-5.2a1.2 1.2 0 0 1 1.7 0l2.6 2.6 2-2a1.2 1.2 0 0 1 1.7 0L20 15.8" />
  </svg>
);

interface ArchivalImageFallbackProps {
  readonly statusKind: 'empty' | 'error';
  readonly alt: string;
  readonly frameClassName?: string | undefined;
  readonly frameStyle?: React.CSSProperties | undefined;
  readonly fallbackCaption?: string | undefined;
  readonly fallbackCompact: boolean;
  readonly fallback?: React.ReactNode;
}

const ArchivalImageFallback: React.FC<ArchivalImageFallbackProps> = ({
  statusKind,
  alt,
  frameClassName,
  frameStyle,
  fallbackCaption,
  fallbackCompact,
  fallback,
}) => {
  if (fallback !== undefined) {
    return <>{fallback}</>;
  }
  const labelText = fallbackCaption || 'Archival image unavailable';
  const fallbackClass = joinClasses(
    cx(imageStyles, fallbackCompact ? 'archival-image-fallback is-compact' : 'archival-image-fallback'),
    frameClassName
  );
  const content = (
    <>
      <ArchivalPlateGlyph compact={fallbackCompact} />
      {!fallbackCompact && (
        <span className={cx(imageStyles, 'archival-image-fallback-label')}>{labelText}</span>
      )}
    </>
  );

  if (alt) {
    return (
      <span
        className={fallbackClass}
        style={frameStyle}
        data-image-status={statusKind}
        role="img"
        aria-label={alt}
      >
        {content}
      </span>
    );
  }
  return (
    <span className={fallbackClass} style={frameStyle} data-image-status={statusKind} aria-hidden="true">
      {content}
    </span>
  );
};

export const ArchivalImage: React.FC<ArchivalImageProps> = ({
  src,
  alt,
  baseUrl,
  frameClassName,
  frameStyle,
  className,
  style,
  loading = 'lazy',
  decoding = 'async',
  fetchPriority,
  draggable,
  width,
  height,
  sizes,
  allowOverflow = false,
  hideLoadingGlyph = false,
  fallbackCaption,
  fallbackCompact = false,
  fallback,
  onLoad,
  onError,
}) => {
  const resolvedSrc = resolveArchivalImageSrc(src, baseUrl);
  const { status, imgRef, markLoaded, markError } = useArchivalImageStatus(resolvedSrc);

  if (status.kind === 'empty' || status.kind === 'error') {
    return (
      <ArchivalImageFallback
        statusKind={status.kind}
        alt={alt}
        frameClassName={frameClassName}
        frameStyle={frameStyle}
        fallbackCaption={fallbackCaption}
        fallbackCompact={fallbackCompact}
        fallback={fallback}
      />
    );
  }

  // Never combine fetchPriority="high" with loading="lazy".
  const effectiveLoading: 'eager' | 'lazy' = fetchPriority === 'high' ? 'eager' : loading;
  const frameModifiers = [
    'archival-image-frame',
    allowOverflow ? 'is-overflow-visible' : '',
    hideLoadingGlyph ? 'is-seamless-load' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const frameClass = joinClasses(cx(imageStyles, frameModifiers), frameClassName);
  const imgClass = joinClasses(
    cx(imageStyles, status.kind === 'loaded' ? 'archival-image-el is-loaded' : 'archival-image-el'),
    className
  );

  return (
    <span className={frameClass} style={frameStyle} data-image-status={status.kind}>
      {status.kind === 'loading' && !hideLoadingGlyph && (
        <span className={cx(imageStyles, 'archival-image-loading-underlay')} aria-hidden="true">
          <ArchivalPlateGlyph compact={fallbackCompact} />
        </span>
      )}
      <img
        ref={imgRef}
        src={status.src}
        alt={alt}
        loading={effectiveLoading}
        decoding={decoding}
        fetchPriority={fetchPriority}
        draggable={draggable}
        width={width}
        height={height}
        sizes={sizes}
        style={style}
        className={imgClass}
        onLoad={(event) => {
          markLoaded();
          onLoad?.(event);
        }}
        onError={(event) => {
          markError();
          onError?.(event);
        }}
      />
    </span>
  );
};
