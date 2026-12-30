import type { Person } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../lib/cx.js';
import type { LifespanOverlapSparkline } from '../../lib/kinshipPresentation.js';
import kinshipStyles from '../KinshipPage.module.css';

export interface KinshipOverlapSparklineSvgProps {
  readonly sparkline: LifespanOverlapSparkline;
  readonly personAName: string;
  readonly personBName: string;
  readonly personA?: Pick<Person, 'death_year' | 'is_living'>;
  readonly personB?: Pick<Person, 'death_year' | 'is_living'>;
}

function formatSparklineEndYear(endYear: number, person?: Pick<Person, 'death_year' | 'is_living'>): string {
  if (!person || person.death_year !== null) {
    return String(endYear);
  }
  return person.is_living ? 'Living' : `est. ${endYear}`;
}

export const KinshipOverlapSparklineSvg: React.FC<KinshipOverlapSparklineSvgProps> = ({
  sparkline,
  personAName,
  personBName,
  personA,
  personB,
}) => {
  const viewW = 240;
  const viewH = 34;
  const toX = (pct: number): number => Number(((pct / 100) * viewW).toFixed(2));
  const aX = toX(sparkline.personA.leftPct);
  const aW = Math.max(4, toX(sparkline.personA.widthPct));
  const bX = toX(sparkline.personB.leftPct);
  const bW = Math.max(4, toX(sparkline.personB.widthPct));
  const overlapX = sparkline.overlap ? toX(sparkline.overlap.leftPct) : 0;
  const overlapW = sparkline.overlap ? Math.max(3, toX(sparkline.overlap.widthPct)) : 0;
  const endLabelA = formatSparklineEndYear(sparkline.personA.endYear, personA);
  const endLabelB = formatSparklineEndYear(sparkline.personB.endYear, personB);
  const ariaLabel = sparkline.overlap
    ? `Lifespan bars for ${personAName} (${sparkline.personA.startYear}–${endLabelA}) and ${personBName} (${sparkline.personB.startYear}–${endLabelB}), overlapping ${sparkline.overlap.startYear}–${sparkline.overlap.endYear}`
    : `Lifespan bars for ${personAName} (${sparkline.personA.startYear}–${endLabelA}) and ${personBName} (${sparkline.personB.startYear}–${endLabelB}) with no overlap`;

  return (
    <div className={cx(kinshipStyles, 'kinship-overlap-timeline')}>
      <div className={cx(kinshipStyles, 'kinship-overlap-legend')}>
        <span className={cx(kinshipStyles, 'kinship-overlap-legend-item')}>
          <span className={cx(kinshipStyles, 'kinship-overlap-swatch is-a')} aria-hidden="true" />
          <span className={cx(kinshipStyles, 'kinship-overlap-legend-name')}>{personAName}</span>
          <span className={cx(kinshipStyles, 'kinship-overlap-legend-years')}>
            {sparkline.personA.startYear}–{endLabelA}
          </span>
        </span>
        <span className={cx(kinshipStyles, 'kinship-overlap-legend-item')}>
          <span className={cx(kinshipStyles, 'kinship-overlap-swatch is-b')} aria-hidden="true" />
          <span className={cx(kinshipStyles, 'kinship-overlap-legend-name')}>{personBName}</span>
          <span className={cx(kinshipStyles, 'kinship-overlap-legend-years')}>
            {sparkline.personB.startYear}–{endLabelB}
          </span>
        </span>
      </div>
      <svg
        className={cx(kinshipStyles, 'kinship-overlap-sparkline')}
        viewBox={`0 0 ${viewW} ${viewH}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
      >
        <line
          x1={0}
          y1={17}
          x2={viewW}
          y2={17}
          stroke="var(--border-decorative)"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {sparkline.overlap && (
          <g>
            <rect
              x={overlapX}
              y={2}
              width={overlapW}
              height={viewH - 4}
              fill="var(--accent-primary)"
              fillOpacity="0.36"
            />
            <line
              x1={overlapX}
              y1={2}
              x2={overlapX}
              y2={viewH - 2}
              stroke="var(--accent-primary)"
              strokeWidth="1.2"
              vectorEffect="non-scaling-stroke"
            />
            <line
              x1={overlapX + overlapW}
              y1={2}
              x2={overlapX + overlapW}
              y2={viewH - 2}
              stroke="var(--accent-primary)"
              strokeWidth="1.2"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        )}
        <rect x={aX} y={6} width={aW} height={7} rx={2} fill="var(--surface-header)" fillOpacity="0.88" />
        <rect x={bX} y={21} width={bW} height={7} rx={2} fill="var(--accent-secondary)" fillOpacity="0.88" />
      </svg>
      <div className={cx(kinshipStyles, 'kinship-overlap-axis')} aria-hidden="true">
        <span>{sparkline.minYear}</span>
        {sparkline.overlap && (
          <span className={cx(kinshipStyles, 'kinship-overlap-axis-shared')}>
            Overlap {sparkline.overlap.startYear}–{sparkline.overlap.endYear}
          </span>
        )}
        <span>{sparkline.maxYear}</span>
      </div>
    </div>
  );
};
