import type {
  ArchiveBundle,
  LineageRouteMode,
  MigrationEraConfig,
  MigrationStop,
  Person,
  Place,
} from '@kinloom/core';
import { buildMigrationStops } from '@kinloom/core';
import { getResolvedThemeColorTokens } from '../../lib/tokens.js';
import { parseMapSearchParams } from './mapOverlayData.js';

export function buildStageColorMap(
  migrationEras: readonly MigrationEraConfig[],
  isDark: boolean
): Map<string, string> {
  const eraPalette = getResolvedThemeColorTokens(isDark).eraPalette;
  const map = new Map<string, string>();
  migrationEras.forEach((era, idx) => {
    map.set(era.id, !isDark && era.color ? era.color : (eraPalette[idx % eraPalette.length] ?? '#666'));
  });
  return map;
}

export function buildStageLabelMap(migrationEras: readonly MigrationEraConfig[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const era of migrationEras) {
    map.set(era.id, era.label);
  }
  return map;
}

export function selectMapPeople(bundle: ArchiveBundle | null): Person[] {
  if (!bundle) {
    return [];
  }
  return bundle.people
    .filter((person) => !person.is_living || person.full_name !== 'Living')
    .filter((person) => (person.event_count || 0) >= 2)
    .toSorted(
      (a, b) => (b.event_count || 0) - (a.event_count || 0) || a.full_name.localeCompare(b.full_name)
    );
}

export function countStopsByEra(stops: readonly MigrationStop[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const stop of stops) {
    counts.set(stop.lineageStage, (counts.get(stop.lineageStage) ?? 0) + 1);
  }
  return counts;
}

export interface ResolvedMapUrlState {
  readonly personId: string;
  readonly eraId: string;
  readonly mode: LineageRouteMode;
  readonly stopId: string | null;
  readonly stepIndex: number;
}

export function resolveExternalMapUrlState(params: {
  readonly bundle: ArchiveBundle;
  readonly searchParams: URLSearchParams;
  readonly validEraIds: ReadonlySet<string>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly placesBySlug: ReadonlyMap<string, Place>;
  readonly migrationEras: readonly MigrationEraConfig[];
}): ResolvedMapUrlState {
  const { bundle, searchParams, validEraIds, placesById, peopleById, placesBySlug, migrationEras } = params;
  const parsed = parseMapSearchParams(searchParams);

  let personId = 'all';
  if (parsed.person) {
    const matchPerson = bundle.people.find(
      (p) =>
        (p.slug === parsed.person || p.id === parsed.person) && (!p.is_living || p.full_name !== 'Living')
    );
    if (matchPerson) {
      personId = matchPerson.id;
    }
  }

  const eraId = parsed.era && validEraIds.has(parsed.era) ? parsed.era : 'all';
  const mode: LineageRouteMode = parsed.mode;

  const personStops = buildMigrationStops(bundle, placesById, peopleById, {
    personIdFilter: personId === 'all' ? null : personId,
    migrationEras,
  });
  const scopedStops = eraId === 'all' ? personStops : personStops.filter((s) => s.lineageStage === eraId);

  let stopId: string | null = null;
  let stepIndex = -1;

  if (parsed.stop) {
    const stopIdx = scopedStops.findIndex((s) => s.id === parsed.stop);
    if (stopIdx >= 0) {
      stopId = scopedStops[stopIdx]?.id ?? null;
      if (parsed.year !== null) {
        stepIndex = stopIdx;
      }
    }
  } else if (parsed.year !== null && scopedStops.length > 0) {
    let bestIdx = 0;
    for (const [idx, s] of scopedStops.entries()) {
      if (s.year <= parsed.year) {
        bestIdx = idx;
      }
    }
    stepIndex = bestIdx;
    stopId = scopedStops[bestIdx]?.id ?? null;
  } else if (parsed.place) {
    const targetPlace = placesBySlug.get(parsed.place);
    if (targetPlace) {
      stopId = scopedStops.find((s) => s.place.id === targetPlace.id)?.id ?? null;
    }
  } else if (personId !== 'all' || eraId !== 'all') {
    stopId = scopedStops[0]?.id ?? null;
  }

  return { personId, eraId, mode, stopId, stepIndex };
}
