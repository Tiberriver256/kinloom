import type React from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalLightbox.module.css';
import {
  type LightboxLocationPreview,
  MINIMAP_VIEWBOX_HEIGHT,
  MINIMAP_VIEWBOX_WIDTH,
} from './lightboxFolioContext.js';

export interface LightboxLocationMiniMapProps {
  readonly location: LightboxLocationPreview;
  readonly onNavigate?: (() => void) | undefined;
}

// Coarse equirectangular landmass outlines projected to 240x120 for offline orientation.
const LANDMASS_PATHS: readonly string[] = [
  // North America
  'M18 18 L52 14 L76 22 L82 32 L68 42 L61 48 L52 50 L46 43 L34 38 L24 28 Z',
  // Greenland
  'M83 9 L99 8 L96 20 L84 21 Z',
  // South America
  'M66 56 L82 60 L89 74 L82 91 L74 103 L69 96 L65 76 L62 63 Z',
  // Europe
  'M114 19 L136 16 L146 25 L140 35 L125 36 L115 32 Z',
  // Africa
  'M111 40 L132 39 L146 49 L152 63 L143 85 L133 90 L125 76 L118 60 L109 50 Z',
  // Asia
  'M144 17 L186 15 L212 24 L206 39 L194 49 L176 52 L162 46 L148 39 Z',
  // Australia
  'M195 72 L216 71 L221 86 L208 93 L194 87 Z',
];

const LATITUDE_LINES: readonly number[] = [20, 40, 60, 80, 100];
const LONGITUDE_LINES: readonly number[] = [40, 80, 120, 160, 200];

const DrawerLink: React.FC<{
  readonly to: string;
  readonly className: string;
  readonly onNavigate?: (() => void) | undefined;
  readonly children: React.ReactNode;
}> = ({ to, className, onNavigate, children }) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={to} className={className} onClick={onNavigate}>
        {children}
      </Link>
    );
  }
  return (
    <a href={to} className={className} onClick={onNavigate}>
      {children}
    </a>
  );
};

export const LightboxLocationMiniMap: React.FC<LightboxLocationMiniMapProps> = ({ location, onNavigate }) => (
  <div className={cx(styles, 'archival-lightbox-drawer-section')} data-testid="lightbox-location-minimap">
    <div className={cx(styles, 'archival-lightbox-drawer-label')}>Location</div>
    <div className={cx(styles, 'archival-lightbox-minimap-card')}>
      <svg
        className={cx(styles, 'archival-lightbox-minimap-svg')}
        viewBox={`0 0 ${MINIMAP_VIEWBOX_WIDTH} ${MINIMAP_VIEWBOX_HEIGHT}`}
        role="img"
        aria-label={location.ariaLabel}
        focusable="false"
      >
        <title>{location.ariaLabel}</title>
        <rect
          x="0"
          y="0"
          width={MINIMAP_VIEWBOX_WIDTH}
          height={MINIMAP_VIEWBOX_HEIGHT}
          className={cx(styles, 'archival-lightbox-minimap-bg')}
        />
        {LATITUDE_LINES.map((y) => (
          <line
            key={`lat-${y}`}
            x1="0"
            y1={y}
            x2={MINIMAP_VIEWBOX_WIDTH}
            y2={y}
            className={cx(
              styles,
              y === 60 ? 'archival-lightbox-minimap-axis' : 'archival-lightbox-minimap-grid'
            )}
          />
        ))}
        {LONGITUDE_LINES.map((x) => (
          <line
            key={`lng-${x}`}
            x1={x}
            y1="0"
            x2={x}
            y2={MINIMAP_VIEWBOX_HEIGHT}
            className={cx(
              styles,
              x === 120 ? 'archival-lightbox-minimap-axis' : 'archival-lightbox-minimap-grid'
            )}
          />
        ))}
        {LANDMASS_PATHS.map((d) => (
          <path key={d} d={d} className={cx(styles, 'archival-lightbox-minimap-land')} />
        ))}
        <line
          x1={location.point.x}
          y1="0"
          x2={location.point.x}
          y2={MINIMAP_VIEWBOX_HEIGHT}
          className={cx(styles, 'archival-lightbox-minimap-crosshair')}
        />
        <line
          x1="0"
          y1={location.point.y}
          x2={MINIMAP_VIEWBOX_WIDTH}
          y2={location.point.y}
          className={cx(styles, 'archival-lightbox-minimap-crosshair')}
        />
        <circle
          cx={location.point.x}
          cy={location.point.y}
          r="9"
          className={cx(styles, 'archival-lightbox-minimap-halo')}
        />
        <circle
          cx={location.point.x}
          cy={location.point.y}
          r="4"
          className={cx(styles, 'archival-lightbox-minimap-pin')}
        />
      </svg>

      <div className={cx(styles, 'archival-lightbox-minimap-meta')}>
        <div className={cx(styles, 'archival-lightbox-minimap-place')}>
          {location.placePath ? (
            <DrawerLink
              to={location.placePath}
              className={cx(styles, 'archival-lightbox-minimap-place-link')}
              onNavigate={onNavigate}
            >
              {location.name}
            </DrawerLink>
          ) : (
            <span className={cx(styles, 'archival-lightbox-minimap-place-name')}>{location.name}</span>
          )}
          {location.regionLabel && (
            <span className={cx(styles, 'archival-lightbox-minimap-region')}>{location.regionLabel}</span>
          )}
        </div>
        <div className={cx(styles, 'archival-lightbox-minimap-footer')}>
          <span className={cx(styles, 'archival-lightbox-minimap-coords')}>{location.formattedCoords}</span>
          <DrawerLink
            to={location.mapPath}
            className={cx(styles, 'archival-lightbox-minimap-map-link')}
            onNavigate={onNavigate}
          >
            Open on Map
          </DrawerLink>
        </div>
      </div>
    </div>
  </div>
);
