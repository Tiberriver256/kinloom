import type { ArchiveBundle, ArchiveEvent, Person, Place } from '@kinloom/core';
import { buildPersonThumbMap } from '@kinloom/core';
import { useEffect, useMemo } from 'react';
import { recordRecentlyViewed } from '../../browser/recentlyViewed.js';
import {
  buildPlaceOccupancySummary,
  collectPlaceLocalRecords,
  collectRecordDecades,
  filterLocalRecordsByDecade,
  type PlaceScopeMode,
  resolveMatchingPlaceIds,
} from './placeViewModel.js';

export function hasPlaceMarginaliaData(place: Place, scopeLocalRecords: readonly ArchiveEvent[]): boolean {
  if (place.sources && place.sources.length > 0) {
    return true;
  }
  return scopeLocalRecords.some(
    (ev) =>
      ev.sources.length > 0 ||
      (ev.alternate_dates?.length ?? 0) > 0 ||
      (ev.alternate_places?.length ?? 0) > 0 ||
      (ev.fact_conflicts?.length ?? 0) > 0
  );
}

export function useRecordPlaceRecentlyViewed(place: Place | undefined): void {
  useEffect(() => {
    if (!place) {
      return;
    }
    recordRecentlyViewed({
      kind: 'place',
      slug: place.slug,
      label: place.name,
      meta: place.full_name !== place.name ? place.full_name : undefined,
    });
  }, [place]);
}

export function usePlacePageData(options: {
  readonly bundle: ArchiveBundle | null;
  readonly place: Place | undefined;
  readonly scopeMode: PlaceScopeMode;
  readonly decadeFilter: string;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly peopleById: ReadonlyMap<string, Person>;
}) {
  const { bundle, place, scopeMode, decadeFilter, placesById, peopleById } = options;

  const matchingPlaceIds = useMemo(
    () =>
      bundle && place ? resolveMatchingPlaceIds(bundle, place, scopeMode, placesById) : new Set<string>(),
    [bundle, place, scopeMode, placesById]
  );

  const ancestorIds = useMemo(
    () => (bundle && place ? new Set<string>(bundle.place_ancestors[place.id] || []) : new Set<string>()),
    [bundle, place]
  );

  const occupancyRows = useMemo(
    () =>
      bundle && place
        ? buildPlaceOccupancySummary(bundle, matchingPlaceIds, peopleById)
        : { rows: [], minYear: 1800, maxYear: 2000 },
    [bundle, place, matchingPlaceIds, peopleById]
  );

  const personThumbMap = useMemo(
    () => (bundle ? buildPersonThumbMap(bundle) : new Map<string, string>()),
    [bundle]
  );

  const scopeLocalRecords = useMemo(
    () => (bundle && place ? collectPlaceLocalRecords(bundle, matchingPlaceIds) : []),
    [bundle, place, matchingPlaceIds]
  );

  const recordDecades = useMemo(() => collectRecordDecades(scopeLocalRecords), [scopeLocalRecords]);

  const effectiveDecadeFilter =
    decadeFilter !== 'all' && recordDecades.some((d) => String(d) === decadeFilter) ? decadeFilter : 'all';

  const localRecords = useMemo(
    () => filterLocalRecordsByDecade(scopeLocalRecords, effectiveDecadeFilter),
    [scopeLocalRecords, effectiveDecadeFilter]
  );

  return {
    ancestorIds,
    occupancyRows,
    personThumbMap,
    scopeLocalRecords,
    recordDecades,
    effectiveDecadeFilter,
    localRecords,
  };
}
