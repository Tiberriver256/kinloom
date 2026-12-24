import type { MigrationStop } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatArchivalProse, formatGeographicCoordinates } from '../../lib/timeFormatting.js';
import { KINLOOM_COLOR_TOKENS } from '../../lib/tokens.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import mapStyles from '../MapPage.module.css';

export interface MapStopPopoverCardProps {
  readonly cardRef: React.RefObject<HTMLDivElement | null>;
  readonly selectedStop: MigrationStop;
  readonly cardSide: 'left' | 'right';
  readonly drawerExpanded: boolean;
  readonly stageColorMap: ReadonlyMap<string, string>;
  readonly stageLabelMap: ReadonlyMap<string, string>;
  readonly onToggleDrawer: () => void;
  readonly onCloseStop: () => void;
}

export const MapStopPopoverCard: React.FC<MapStopPopoverCardProps> = ({
  cardRef,
  selectedStop,
  cardSide,
  drawerExpanded,
  stageColorMap,
  stageLabelMap,
  onToggleDrawer,
  onCloseStop,
}) => (
  <section
    ref={cardRef}
    className={joinClasses(
      cx(canvasSurfaceStyles, 'tree-popover'),
      cx(mapStyles, 'map-stop-popover'),
      'map-overlay',
      cardSide === 'left' ? ' is-left' : '',
      drawerExpanded ? ' is-expanded' : ''
    )}
    aria-label="Selected stop details"
  >
    <div className={cx(mapStyles, 'map-stop-header')}>
      <div className={cx(mapStyles, 'map-stop-meta')}>
        <span
          className={cx(mapStyles, 'map-stop-eyebrow')}
          style={{
            color: stageColorMap.get(selectedStop.lineageStage) ?? KINLOOM_COLOR_TOKENS.archivalIndigo,
          }}
        >
          <span>{selectedStop.displayDate}</span>
          {stageLabelMap.has(selectedStop.lineageStage) && (
            <span className={cx(mapStyles, 'map-stop-stage')}>
              {stageLabelMap.get(selectedStop.lineageStage)}
            </span>
          )}
        </span>
        <h2 className={cx(mapStyles, 'map-stop-title')}>{selectedStop.place.full_name}</h2>
      </div>
      <div className={cx(mapStyles, 'map-stop-header-actions')}>
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(canvasSurfaceStyles, 'map-bordered-btn'),
            cx(mapStyles, 'map-drawer-toggle')
          )}
          aria-expanded={drawerExpanded}
          onClick={onToggleDrawer}
        >
          {drawerExpanded ? 'Hide ▾' : 'Details ▴'}
        </button>
        <button
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(canvasSurfaceStyles, 'map-bordered-btn'),
            cx(mapStyles, 'map-close-btn')
          )}
          onClick={onCloseStop}
          aria-label="Close stop details"
        >
          ✕
        </button>
      </div>
    </div>

    <div className={'map-stop-details'}>
      <p className={cx(mapStyles, 'map-stop-summary')}>{formatArchivalProse(selectedStop.title)}</p>
      <div className={cx(mapStyles, 'map-stop-coords')} translate="no">
        {formatGeographicCoordinates(selectedStop.place.lat, selectedStop.place.lng, 'dms')} ·{' '}
        {formatGeographicCoordinates(selectedStop.place.lat, selectedStop.place.lng, 'decimal')}
      </div>
      <div className={cx(mapStyles, 'map-stop-links')}>
        <Link
          to={`/place/${selectedStop.place.slug}`}
          className={joinClasses(
            cx(controlStyles, 'pill-btn active'),
            cx(canvasSurfaceStyles, 'map-bordered-btn'),
            cx(mapStyles, 'map-stop-link')
          )}
        >
          {KINLOOM_VOCABULARY.map.placeProfileCta}
        </Link>
        {selectedStop.personSlugs.slice(0, 2).map((personSlug, index) => (
          <Link
            key={personSlug}
            to={`/person/${personSlug}?event=${selectedStop.eventId}`}
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(canvasSurfaceStyles, 'map-bordered-btn'),
              cx(mapStyles, 'map-stop-link')
            )}
          >
            {selectedStop.personNames[index]} →
          </Link>
        ))}
      </div>
    </div>
  </section>
);
