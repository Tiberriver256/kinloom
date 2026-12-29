import type { Place } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useHorizontalScrollFade } from '../hooks/useHorizontalScrollFade.js';
import { cx as cls, joinClasses } from '../lib/cx.js';
import { formatGeographicCoordinates } from '../lib/timeFormatting.js';
import surveyMapStyles from './LocalSurveyMap.module.css';
import {
  SurveyEdgeBadge,
  SurveyGridAndRings,
  SurveyMapChrome,
  SurveyNeighborMarker,
} from './surveyMap/SurveyMapSvgLayers.js';
import { SURVEY_NBSP, useSurveyMapDimensions, useSurveyMapLayout } from './surveyMap/surveyMapHelpers.js';

export interface LocalSurveyMapProps {
  center: Place;
  allPlaces: Place[];
  scopeMode?: 'exact' | 'radius15' | 'county';
  compact?: boolean;
  excludeIds?: Set<string>;
}

const LocalSurveyMapComponent: React.FC<LocalSurveyMapProps> = ({
  center,
  allPlaces,
  scopeMode = 'radius15',
  compact = false,
  excludeIds,
}) => {
  const navigate = useNavigate();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const { isNarrow, measuredWidth } = useSurveyMapDimensions(wrapRef, compact);
  const {
    metrics,
    markers,
    edgeBadgeLayouts,
    radiusPx,
    scaleBarPx,
    centerPlacement,
    labelPlacement,
    interactiveMarkerIds,
    nearbyLinks,
    totalNeighborCount,
    scopeLabel,
  } = useSurveyMapLayout({
    center,
    allPlaces,
    scopeMode,
    compact,
    isNarrow,
    measuredWidth,
    excludeIds,
  });

  const nearbyStripRef = useRef<HTMLElement | null>(null);
  const nearbyStripKey = `${center.id}:${scopeMode}:${nearbyLinks.length}`;
  const prevNearbyStripKeyRef = useRef<string>(nearbyStripKey);
  useHorizontalScrollFade(nearbyStripRef, nearbyStripKey);

  useEffect(() => {
    if (prevNearbyStripKeyRef.current === nearbyStripKey) {
      return;
    }
    prevNearbyStripKeyRef.current = nearbyStripKey;
    if (nearbyStripRef.current && nearbyStripKey) {
      nearbyStripRef.current.scrollLeft = 0;
    }
  }, [nearbyStripKey]);

  const navigatePlace = useCallback(
    (slug: string) => {
      void navigate(`/place/${slug}`);
    },
    [navigate]
  );

  const svgAriaLabel =
    totalNeighborCount > 0
      ? `Survey map centered on ${center.full_name} with ${totalNeighborCount} nearby archived ${totalNeighborCount === 1 ? 'place' : 'places'}`
      : `Survey map centered on ${center.full_name}`;

  return (
    <div ref={wrapRef} className={cls(surveyMapStyles, 'local-survey-wrap')}>
      <svg
        className={joinClasses('local-survey-svg', cls(surveyMapStyles, 'local-survey-svg'))}
        viewBox={`0 0 ${metrics.width} ${metrics.height}`}
        width="100%"
        role="group"
        aria-label={svgAriaLabel}
      >
        <SurveyGridAndRings
          width={metrics.width}
          height={metrics.height}
          cx={metrics.cx}
          cy={metrics.cy}
          compact={compact}
          isNarrow={isNarrow}
          scopeMode={scopeMode}
          radiusPx={radiusPx}
          markers={markers}
        />

        {markers.map((m) => (
          <SurveyNeighborMarker
            key={m.place.id}
            marker={m}
            lbl={labelPlacement.get(m.place.id)}
            isInteractive={interactiveMarkerIds.has(m.place.id)}
            compact={compact}
            hitRadius={metrics.hitRadius}
            neighborFontSize={metrics.neighborFontSize}
            onNavigatePlace={navigatePlace}
          />
        ))}

        {edgeBadgeLayouts.map((badge) => (
          <SurveyEdgeBadge
            key={`edge-${badge.indicator.place.id}`}
            badge={badge}
            hitRadius={metrics.hitRadius}
            edgeBadgeFontSize={metrics.edgeBadgeFontSize}
            onNavigatePlace={navigatePlace}
          />
        ))}

        <SurveyMapChrome
          width={metrics.width}
          height={metrics.height}
          cx={metrics.cx}
          cy={metrics.cy}
          compact={compact}
          centerName={center.name}
          centerPlacement={centerPlacement}
          centerFontSize={metrics.centerFontSize}
          scaleBarPx={scaleBarPx}
          scaleMiles={metrics.scaleMiles}
          scaleBarFontSize={metrics.scaleBarFontSize}
          compassFontSize={metrics.compassFontSize}
        />
      </svg>

      <div className={cls(surveyMapStyles, 'local-survey-caption')}>
        <span>{scopeLabel}</span>
        {!compact && (
          <span
            className={cls(surveyMapStyles, 'local-survey-coords')}
            title="Geographic coordinates"
            translate="no"
          >
            {formatGeographicCoordinates(center.lat, center.lng, 'dms')}
          </span>
        )}
      </div>

      {!compact && nearbyLinks.length > 0 && (
        <nav
          ref={nearbyStripRef}
          className={cls(surveyMapStyles, 'local-survey-nearby-strip')}
          aria-label={`Nearby places around ${center.name}`}
        >
          <span className={cls(surveyMapStyles, 'local-survey-nearby-label')}>Nearby:</span>
          {nearbyLinks.map((m) => (
            <Link
              key={m.place.id}
              to={`/place/${m.place.slug}`}
              className={cls(surveyMapStyles, 'local-survey-nearby-link')}
            >
              {m.place.name} ({m.distanceMiles}
              {SURVEY_NBSP}mi)
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
};

export const LocalSurveyMap = memo(LocalSurveyMapComponent);
LocalSurveyMap.displayName = 'LocalSurveyMap';
