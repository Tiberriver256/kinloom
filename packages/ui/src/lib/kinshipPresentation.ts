import type { KinshipPathResult, Person } from '@kinloom/core';

export {
  extractPersonMonogramInitials,
  formatKinshipHeadline,
  formatKinshipPresentation,
  type KinshipNodeRole,
  type KinshipSummaryPresentation,
  type KinshipTopology,
  type KinshipTopologyNode,
  partitionKinshipTopology,
} from '@kinloom/core';

export interface LifespanBarGeometry {
  readonly startYear: number;
  readonly endYear: number;
  readonly leftPct: number;
  readonly widthPct: number;
}

export interface LifespanOverlapSparkline {
  readonly minYear: number;
  readonly maxYear: number;
  readonly personA: LifespanBarGeometry;
  readonly personB: LifespanBarGeometry;
  readonly overlap: {
    readonly startYear: number;
    readonly endYear: number;
    readonly durationYears: number;
    readonly leftPct: number;
    readonly widthPct: number;
  } | null;
}

/**
 * Computes normalized dual-bar coordinates for a compact lifespan overlap sparkline.
 */
export function computeLifespanOverlapSparkline(
  personA: Pick<Person, 'birth_year' | 'death_year' | 'is_living'>,
  personB: Pick<Person, 'birth_year' | 'death_year' | 'is_living'>,
  overlapYears: KinshipPathResult['overlapYears'],
  referenceYear = new Date().getUTCFullYear()
): LifespanOverlapSparkline | null {
  if (personA.birth_year === null || personB.birth_year === null) {
    return null;
  }

  const aStart = personA.birth_year;
  const bStart = personB.birth_year;
  const aEnd = Math.max(aStart, personA.death_year ?? (personA.is_living ? referenceYear : aStart + 72));
  const bEnd = Math.max(bStart, personB.death_year ?? (personB.is_living ? referenceYear : bStart + 72));

  const minYear = Math.min(aStart, bStart);
  const maxYear = Math.max(aEnd, bEnd);
  const span = Math.max(1, maxYear - minYear);

  const toBar = (startYear: number, endYear: number): LifespanBarGeometry => ({
    startYear,
    endYear,
    leftPct: Number((((startYear - minYear) / span) * 100).toFixed(2)),
    widthPct: Number(Math.max(2, (Math.max(1, endYear - startYear) / span) * 100).toFixed(2)),
  });

  return {
    minYear,
    maxYear,
    personA: toBar(aStart, aEnd),
    personB: toBar(bStart, bEnd),
    overlap: overlapYears
      ? {
          startYear: overlapYears.start,
          endYear: overlapYears.end,
          durationYears: overlapYears.durationYears,
          leftPct: Number((((overlapYears.start - minYear) / span) * 100).toFixed(2)),
          widthPct: Number(
            Math.max(2, (Math.max(1, overlapYears.end - overlapYears.start) / span) * 100).toFixed(2)
          ),
        }
      : null,
  };
}
