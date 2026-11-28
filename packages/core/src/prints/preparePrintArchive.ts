import type { ArchiveBundle, ArchiveEvent, Person, Place } from '../schemas/entities.js';
import { formatBranchTitle, formatLifespan, formatYearSpan, romanNumeral } from './svgHelpers.js';
import type {
  ArchivalWallPrintOptions,
  PreparedPrintArchive,
  PrintBranchPalette,
  PrintMilestoneEvent,
  PrintPerson,
  PrintPlaceBand,
  PrintPlaceFriezeItem,
  PrintTrajectory,
  PrintTrajectorySegment,
} from './types.js';

const BRANCH_SWATCHES: readonly Omit<PrintBranchPalette, 'key' | 'label'>[] = [
  { main: '#1B2A41', soft: '#354D6E', light: '#DCE3EC', darkAccent: '#9CC0E8', tint: '#EDF1F6' },
  { main: '#7A4612', soft: '#A56A2E', light: '#EFE3D3', darkAccent: '#D89C56', tint: '#F6EFE6' },
  { main: '#355E4E', soft: '#55826F', light: '#DCE8E2', darkAccent: '#8BBFA8', tint: '#EDF4F0' },
  { main: '#5E3D5C', soft: '#825F80', light: '#E7DDE6', darkAccent: '#C79EC4', tint: '#F3EDF3' },
  { main: '#2C4C6B', soft: '#517394', light: '#DFE8F0', darkAccent: '#8AB8E0', tint: '#ECF2F7' },
  { main: '#7F3524', soft: '#A85643', light: '#F0DFDA', darkAccent: '#E09A88', tint: '#F7EFEA' },
];

const BAND_ACCENTS = [
  '#2B425B',
  '#6C4B2C',
  '#3B5849',
  '#8D521B',
  '#2B5343',
  '#1B2A41',
  '#7F231B',
  '#5A3B5E',
] as const;

const APPROX_RE = /[~?]/;
const REDACTED_NAME_RE = /^(?:living(?:\s+person)?|redacted|private(?:\s+person)?)$/i;

function isExcludedLivingPerson(person: Person): boolean {
  if (person.is_living) {
    return true;
  }
  return REDACTED_NAME_RE.test(person.full_name.trim());
}

function resolveMediaHref(
  rawUrl: string | null | undefined,
  overrideUri: string | undefined,
  mediaBaseUrl: string | undefined
): string | null {
  if (overrideUri && overrideUri.trim().length > 0) {
    return overrideUri.trim();
  }
  if (!rawUrl) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return null;
  }
  if (/^(?:data:|https?:|blob:|\/)/i.test(trimmed)) {
    return trimmed;
  }
  if (mediaBaseUrl && mediaBaseUrl.trim().length > 0) {
    const base = mediaBaseUrl.replace(/\/+$/, '');
    const rel = trimmed.replace(/^\/+/, '');
    return `${base}/${rel}`;
  }
  return trimmed;
}

function computeGenerations(
  people: readonly Person[],
  parentsOf: ReadonlyMap<string, ReadonlySet<string>>,
  childrenOf: ReadonlyMap<string, ReadonlySet<string>>,
  spousesOf: ReadonlyMap<string, ReadonlySet<string>>
): Map<string, number> {
  const gen = new Map<string, number>();
  if (people.length === 0) {
    return gen;
  }

  const byBirth = [...people].sort(
    (a, b) => (a.birth_year ?? 9999) - (b.birth_year ?? 9999) || a.id.localeCompare(b.id)
  );
  const visitedComponents: Array<Map<string, number>> = [];

  for (const seed of byBirth) {
    if (gen.has(seed.id)) {
      continue;
    }
    const comp = new Map<string, number>();
    comp.set(seed.id, 0);
    const queue: string[] = [seed.id];
    let head = 0;

    while (head < queue.length) {
      const current = queue[head] as string;
      head += 1;
      const g = comp.get(current) as number;
      for (const sp of spousesOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(sp)) {
          comp.set(sp, g);
          queue.push(sp);
        }
      }
      for (const ch of childrenOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(ch)) {
          comp.set(ch, g + 1);
          queue.push(ch);
        }
      }
      for (const pa of parentsOf.get(current) as ReadonlySet<string>) {
        if (!comp.has(pa)) {
          comp.set(pa, g - 1);
          queue.push(pa);
        }
      }
    }

    let minG = Infinity;
    for (const v of comp.values()) {
      if (v < minG) {
        minG = v;
      }
    }
    const normalized = new Map<string, number>();
    for (const [id, v] of comp.entries()) {
      const shifted = v - minG + 1;
      normalized.set(id, shifted);
      gen.set(id, shifted);
    }
    visitedComponents.push(normalized);
  }

  if (visitedComponents.length > 1) {
    const primary = visitedComponents[0] as Map<string, number>;
    {
      const primaryBirths: Array<{ readonly yr: number; readonly g: number }> = [];
      for (const p of people) {
        const g = primary.get(p.id);
        if (g !== undefined && p.birth_year !== null) {
          primaryBirths.push({ yr: p.birth_year, g });
        }
      }
      const anchor = primaryBirths.sort((a, b) => a.yr - b.yr)[0];
      if (anchor) {
        for (let i = 1; i < visitedComponents.length; i += 1) {
          const comp = visitedComponents[i] as Map<string, number>;
          const compBirths = people
            .filter((p) => comp.has(p.id) && p.birth_year !== null)
            .map((p) => ({ yr: p.birth_year as number, g: comp.get(p.id) as number }))
            .sort((a, b) => a.yr - b.yr);
          const firstComp = compBirths[0];
          if (firstComp) {
            const targetGen = Math.max(1, Math.round((firstComp.yr - anchor.yr) / 30) + anchor.g);
            const delta = targetGen - firstComp.g;
            if (delta !== 0) {
              for (const [id, v] of comp.entries()) {
                gen.set(id, Math.max(1, v + delta));
              }
            }
          }
        }
      }
    }
  }

  return gen;
}

function collectAncestors(startId: string, parentsOf: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const result = new Set<string>();
  const stack: string[] = [startId];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const pa of parentsOf.get(cur) as ReadonlySet<string>) {
      if (!result.has(pa)) {
        result.add(pa);
        stack.push(pa);
      }
    }
  }
  return result;
}

function collectDescendants(
  startId: string,
  childrenOf: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> {
  const result = new Set<string>();
  const stack: string[] = [startId];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const ch of childrenOf.get(cur) as ReadonlySet<string>) {
      if (!result.has(ch)) {
        result.add(ch);
        stack.push(ch);
      }
    }
  }
  return result;
}

function pickFocalPersonId(
  people: readonly Person[],
  requestedId: string | undefined,
  parentsOf: ReadonlyMap<string, ReadonlySet<string>>,
  childrenOf: ReadonlyMap<string, ReadonlySet<string>>,
  spousesOf: ReadonlyMap<string, ReadonlySet<string>>
): string | null {
  if (people.length === 0) {
    return null;
  }
  if (requestedId && people.some((p) => p.id === requestedId)) {
    return requestedId;
  }

  let bestId = (people[0] as Person).id;
  let bestScore = -Infinity;

  for (const p of people) {
    const anc = collectAncestors(p.id, parentsOf).size;
    const desc = collectDescendants(p.id, childrenOf).size;
    const spouseCount = (spousesOf.get(p.id) as ReadonlySet<string>).size;
    const hasBoth = anc > 0 && desc > 0 ? 40 : 0;
    const bridgeScore = Math.min(anc, desc) * 6;
    const portraitBonus = p.portrait_url || p.thumb_url ? 8 : 0;
    const score =
      hasBoth +
      bridgeScore +
      anc * 1.5 +
      desc * 2 +
      spouseCount * 5 +
      Math.min(20, p.event_count) +
      portraitBonus;
    if (score > bestScore || (score === bestScore && bestId !== null && p.id < bestId)) {
      bestScore = score;
      bestId = p.id;
    }
  }
  return bestId;
}

function buildPlaceBands(
  bundle: ArchiveBundle,
  people: readonly PrintPerson[],
  placesById: ReadonlyMap<string, Place>,
  validEvents: readonly ArchiveEvent[]
): {
  readonly placeBands: readonly PrintPlaceBand[];
  readonly placeToBandId: (placeId: string | null) => string;
} {
  const ancestorMap = bundle.place_ancestors;

  const resolveRegionPlace = (placeId: string): Place | null => {
    const place = placesById.get(placeId);
    if (!place) {
      return null;
    }
    if (place.place_type === 'state' || place.place_type === 'country') {
      return place;
    }
    const ancIds = ancestorMap[placeId] ?? [];
    for (const aid of ancIds) {
      const anc = placesById.get(aid);
      if (anc && anc.place_type === 'state') {
        return anc;
      }
    }
    let cursor: Place | undefined = place;
    let guard = 0;
    while (cursor?.parent_id && guard < 10) {
      guard += 1;
      const parent = placesById.get(cursor.parent_id);
      if (!parent) {
        break;
      }
      if (parent.place_type === 'state') {
        return parent;
      }
      cursor = parent;
    }
    for (const aid of ancIds) {
      const anc = placesById.get(aid);
      if (anc && anc.place_type === 'country') {
        return anc;
      }
    }
    return place;
  };

  interface BandAccumulator {
    readonly key: string;
    readonly title: string;
    readonly placeIds: Set<string>;
    readonly subNames: Set<string>;
    readonly lats: number[];
    readonly lngs: number[];
    earliestYear: number;
    weight: number;
  }

  const accumulators = new Map<string, BandAccumulator>();
  const ensureBand = (placeId: string, yearHint: number | null, weightInc: number): void => {
    const place = placesById.get(placeId);
    if (!place) {
      return;
    }
    const region = resolveRegionPlace(placeId) as Place;
    let acc = accumulators.get(region.id);
    if (!acc) {
      acc = {
        key: region.id,
        title: region.name.toUpperCase(),
        placeIds: new Set<string>([region.id]),
        subNames: new Set<string>(),
        lats: [],
        lngs: [],
        earliestYear: yearHint ?? 9999,
        weight: 0,
      };
      accumulators.set(region.id, acc);
    }
    acc.placeIds.add(placeId);
    if (place.id !== region.id && place.place_type !== 'country') {
      acc.subNames.add(place.name);
    }
    if (Number.isFinite(place.lat) && Number.isFinite(place.lng) && (place.lat !== 0 || place.lng !== 0)) {
      acc.lats.push(place.lat);
      acc.lngs.push(place.lng);
    }
    if (yearHint !== null && yearHint < acc.earliestYear) {
      acc.earliestYear = yearHint;
    }
    acc.weight += weightInc;
  };

  const validPersonIds = new Set(people.map((p) => p.id));
  for (const p of people) {
    if (p.placeId) {
      ensureBand(p.placeId, p.birthYear, 2);
    }
  }
  for (const span of bundle.residence_spans) {
    if (!validPersonIds.has(span.person_id)) {
      continue;
    }
    ensureBand(span.place_id, span.start_year, 3);
  }
  for (const evt of validEvents) {
    if (evt.place_id) {
      ensureBand(evt.place_id, evt.year, 1);
    }
  }

  if (accumulators.size === 0) {
    const fallbackBand: PrintPlaceBand = {
      id: 'band_primary',
      roman: 'I',
      title: 'ARCHIVAL HOMELAND',
      subtitle: 'Documented residences',
      centroid: null,
      tint: '#FBF7EE',
      accent: BAND_ACCENTS[0],
      placeIds: new Set<string>(),
    };
    return {
      placeBands: [fallbackBand],
      placeToBandId: () => fallbackBand.id,
    };
  }

  const allBands = [...accumulators.values()];
  const MAX_BANDS = 8;
  let kept: BandAccumulator[];
  let overflow: BandAccumulator[] = [];

  if (allBands.length > MAX_BANDS) {
    const byWeight = [...allBands].sort((a, b) => b.weight - a.weight || a.earliestYear - b.earliestYear);
    kept = byWeight.slice(0, MAX_BANDS - 1);
    overflow = byWeight.slice(MAX_BANDS - 1);
  } else {
    kept = allBands;
  }

  kept.sort(
    (a, b) => a.earliestYear - b.earliestYear || b.weight - a.weight || a.title.localeCompare(b.title)
  );

  if (overflow.length > 0) {
    const mergedOverflow: BandAccumulator = {
      key: 'band_other_regions',
      title: 'OTHER REGIONS',
      placeIds: new Set<string>(),
      subNames: new Set<string>(),
      lats: [],
      lngs: [],
      earliestYear: Math.min(...overflow.map((o) => o.earliestYear)),
      weight: overflow.reduce((s, o) => s + o.weight, 0),
    };
    for (const o of overflow) {
      for (const pid of o.placeIds) {
        mergedOverflow.placeIds.add(pid);
      }
      mergedOverflow.subNames.add(formatBranchTitle(o.title.toLowerCase()));
      mergedOverflow.lats.push(...o.lats);
      mergedOverflow.lngs.push(...o.lngs);
    }
    kept.push(mergedOverflow);
  }

  const placeBands: PrintPlaceBand[] = kept.map((acc, idx) => {
    const subList = [...acc.subNames].slice(0, 3);
    const centroid =
      acc.lats.length > 0 && acc.lngs.length > 0
        ? {
            lat: acc.lats.reduce((a, b) => a + b, 0) / acc.lats.length,
            lng: acc.lngs.reduce((a, b) => a + b, 0) / acc.lngs.length,
          }
        : null;
    return {
      id: `band_${idx + 1}`,
      roman: romanNumeral(idx + 1),
      title: acc.title,
      subtitle: subList.length > 0 ? subList.join(' · ') : formatBranchTitle(acc.title.toLowerCase()),
      centroid,
      tint: idx % 2 === 0 ? '#FBF7EE' : '#F5EFE2',
      accent: BAND_ACCENTS[idx % BAND_ACCENTS.length] as string,
      placeIds: acc.placeIds,
    };
  });

  const placeLookup = new Map<string, string>();
  for (const band of placeBands) {
    for (const pid of band.placeIds) {
      placeLookup.set(pid, band.id);
    }
  }
  const defaultBandId = (placeBands[0] as PrintPlaceBand).id;

  const placeToBandId = (placeId: string | null): string => {
    if (!placeId) {
      return defaultBandId;
    }
    const direct = placeLookup.get(placeId);
    if (direct) {
      return direct;
    }
    const region = resolveRegionPlace(placeId);
    if (region) {
      const viaRegion = placeLookup.get(region.id);
      if (viaRegion) {
        return viaRegion;
      }
    }
    return defaultBandId;
  };

  return { placeBands, placeToBandId };
}

function buildTrajectories(
  bundle: ArchiveBundle,
  people: readonly PrintPerson[],
  validEvents: readonly ArchiveEvent[],
  placeToBandId: (placeId: string | null) => string,
  fallbackStartYear: number
): {
  readonly trajectories: Map<string, PrintTrajectory>;
  readonly spansUsed: number;
  readonly migrationTransitions: number;
} {
  const validIds = new Set(people.map((p) => p.id));
  const spansByPerson = new Map<string, Array<{ readonly place_id: string; readonly start_year: number }>>();
  let spansUsed = 0;

  for (const span of bundle.residence_spans) {
    if (!validIds.has(span.person_id) || span.start_year === null) {
      continue;
    }
    const list = spansByPerson.get(span.person_id) ?? [];
    list.push({ place_id: span.place_id, start_year: span.start_year });
    spansByPerson.set(span.person_id, list);
    spansUsed += 1;
  }

  const eventsByPerson = new Map<string, ArchiveEvent[]>();
  for (const evt of validEvents) {
    if (evt.year === null || !evt.place_id) {
      continue;
    }
    for (const part of evt.participants) {
      if (!validIds.has(part.person_id)) {
        continue;
      }
      const list = eventsByPerson.get(part.person_id) ?? [];
      list.push(evt);
      eventsByPerson.set(part.person_id, list);
    }
  }

  const trajectories = new Map<string, PrintTrajectory>();
  let migrationTransitions = 0;

  for (const p of people) {
    const bYr = p.birthYear ?? fallbackStartYear;
    const dYr = Math.max(bYr, p.deathYear ?? bYr + 60);
    const primaryBand = placeToBandId(p.placeId);
    const spans = [...(spansByPerson.get(p.id) ?? [])].sort((a, b) => a.start_year - b.start_year);
    const pEvents = [...(eventsByPerson.get(p.id) ?? [])]
      .filter((e) => e.year !== null && e.year >= bYr - 1 && e.year <= dYr + 1)
      .sort((a, b) => (a.year ?? 0) - (b.year ?? 0));

    const anchors: Array<{ readonly year: number; readonly band: string; readonly prio: number }> = [];
    for (const s of spans) {
      anchors.push({
        year: Math.max(bYr, Math.min(dYr, s.start_year)),
        band: placeToBandId(s.place_id),
        prio: 3,
      });
    }

    for (const e of pEvents) {
      if (e.year === null || !e.place_id) {
        continue;
      }
      const isPrincipal = e.participants.some((pt) => pt.person_id === p.id && pt.role === 'principal');
      const isMove =
        e.category === 'migration' || e.category === 'homestead' || e.event_kind === 'residence_anchor';
      if (isMove && isPrincipal) {
        anchors.push({
          year: Math.max(bYr, Math.min(dYr, e.year)),
          band: placeToBandId(e.place_id),
          prio: 2,
        });
      }
    }

    anchors.sort((a, b) => a.year - b.year || b.prio - a.prio);
    const dedup: Array<{ readonly year: number; readonly band: string; readonly prio: number }> = [];
    for (const a of anchors) {
      const prev = dedup[dedup.length - 1];
      if (!prev) {
        dedup.push(a);
      } else if (Math.abs(a.year - prev.year) < 1) {
        if (a.prio > prev.prio) {
          dedup[dedup.length - 1] = a;
        }
      } else {
        dedup.push(a);
      }
    }

    const rawSegs: Array<{ bandId: string; startYear: number; endYear: number }> = [];
    if (dedup.length === 0) {
      rawSegs.push({ bandId: primaryBand, startYear: bYr, endYear: dYr });
    } else {
      const first = dedup[0] as { readonly year: number; readonly band: string; readonly prio: number };
      if (first.year > bYr) {
        rawSegs.push({ bandId: first.band, startYear: bYr, endYear: first.year });
      }
      for (let i = 0; i < dedup.length; i += 1) {
        const cur = dedup[i] as { readonly year: number; readonly band: string; readonly prio: number };
        const next = dedup[i + 1];
        const endY = next ? next.year : dYr;
        rawSegs.push({ bandId: cur.band, startYear: cur.year, endYear: Math.max(cur.year, endY) });
      }
    }

    const merged: PrintTrajectorySegment[] = [];
    for (const seg of rawSegs) {
      const prev = merged[merged.length - 1];
      if (prev && prev.bandId === seg.bandId) {
        merged[merged.length - 1] = {
          bandId: prev.bandId,
          startYear: prev.startYear,
          endYear: Math.max(prev.endYear, seg.endYear),
        };
      } else {
        merged.push({ bandId: seg.bandId, startYear: seg.startYear, endYear: seg.endYear });
      }
    }

    if (merged.length > 0) {
      merged[0] = { ...(merged[0] as PrintTrajectorySegment), startYear: bYr };
      merged[merged.length - 1] = { ...(merged[merged.length - 1] as PrintTrajectorySegment), endYear: dYr };
    }

    migrationTransitions += Math.max(0, merged.length - 1);
    trajectories.set(p.id, { person: p, segments: merged, spanCount: spans.length });
  }

  return { trajectories, spansUsed, migrationTransitions };
}

function selectMilestoneEvents(
  validEvents: readonly ArchiveEvent[],
  byId: ReadonlyMap<string, PrintPerson>,
  placesById: ReadonlyMap<string, Place>,
  placeToBandId: (placeId: string | null) => string,
  focalPersonId: string | null,
  yearMin: number,
  yearMax: number
): readonly PrintMilestoneEvent[] {
  const candidates = validEvents.filter((e) => e.year !== null && e.title.trim().length > 0);
  if (candidates.length === 0) {
    return [];
  }

  const scored = candidates.map((evt) => {
    let score = 0;
    if (evt.scope === 'national' || evt.scope === 'global') {
      score += 25;
    } else if (evt.scope === 'family') {
      score += 18;
    }
    if (evt.category === 'migration' || evt.category === 'family_milestone') {
      score += 22;
    }
    if (evt.severity_rank !== null && evt.severity_rank !== undefined) {
      score += Math.min(20, evt.severity_rank * 4);
    }
    const principal = evt.participants.find((pt) => pt.role === 'principal' && byId.has(pt.person_id));
    if (principal && focalPersonId && principal.person_id === focalPersonId) {
      score += 24;
    }
    if (evt.place_id) {
      score += 6;
    }
    return { evt, score, principalId: principal?.person_id ?? null };
  });

  scored.sort((a, b) => b.score - a.score || (a.evt.year ?? 0) - (b.evt.year ?? 0));

  const maxEvents = 12;
  const minGapYears = Math.max(4, Math.floor((yearMax - yearMin) / (maxEvents * 1.6)));
  const picked: Array<(typeof scored)[number]> = [];

  for (const cand of scored) {
    if (picked.length >= maxEvents) {
      break;
    }
    const yr = cand.evt.year ?? 0;
    if (picked.some((p) => Math.abs((p.evt.year ?? 0) - yr) < minGapYears)) {
      continue;
    }
    picked.push(cand);
  }

  picked.sort((a, b) => (a.evt.year ?? 0) - (b.evt.year ?? 0));

  return picked.map(({ evt, principalId }) => {
    const place = evt.place_id ? placesById.get(evt.place_id) : null;
    const person = principalId ? byId.get(principalId) : null;
    const shortTitle = evt.title.length > 28 ? `${evt.title.slice(0, 27).trimEnd()}…` : evt.title.trim();
    const rawSub = place?.name ?? person?.fullName ?? evt.display_date;
    const subtitle = rawSub.length > 32 ? `${rawSub.slice(0, 31).trimEnd()}…` : rawSub;
    const emphasis =
      evt.scope === 'national' ||
      (focalPersonId !== null && principalId === focalPersonId) ||
      (evt.severity_rank !== null && evt.severity_rank !== undefined && evt.severity_rank >= 4);
    return {
      event: evt,
      id: evt.id,
      year: evt.year ?? yearMin,
      shortTitle,
      subtitle,
      personId: principalId,
      bandId: placeToBandId(evt.place_id ?? person?.placeId ?? null),
      emphasis,
    };
  });
}

function buildPlaceFrieze(
  bundle: ArchiveBundle,
  validEvents: readonly ArchiveEvent[],
  placeToBandId: (placeId: string | null) => string,
  options: ArchivalWallPrintOptions
): readonly PrintPlaceFriezeItem[] {
  if (options.includePortraits === false) {
    return [];
  }
  const earliestYearByPlace = new Map<string, number>();
  for (const span of bundle.residence_spans) {
    if (span.start_year === null) {
      continue;
    }
    const prev = earliestYearByPlace.get(span.place_id);
    if (prev === undefined || span.start_year < prev) {
      earliestYearByPlace.set(span.place_id, span.start_year);
    }
  }
  for (const evt of validEvents) {
    if (!evt.place_id || evt.year === null) {
      continue;
    }
    const prev = earliestYearByPlace.get(evt.place_id);
    if (prev === undefined || evt.year < prev) {
      earliestYearByPlace.set(evt.place_id, evt.year);
    }
  }

  const items: PrintPlaceFriezeItem[] = [];
  for (const place of bundle.places) {
    const href = resolveMediaHref(
      place.photo_url,
      options.placePhotoDataUris?.[place.id],
      options.mediaBaseUrl
    );
    if (!href) {
      continue;
    }
    const yr = earliestYearByPlace.get(place.id) ?? 1850;
    const title = place.photo_caption?.trim()
      ? place.photo_caption.trim().slice(0, 28)
      : place.name.slice(0, 28);
    items.push({
      placeId: place.id,
      title,
      subtitle: place.full_name.slice(0, 32),
      year: yr,
      dateLabel: String(yr),
      bandId: placeToBandId(place.id),
      photoHref: href,
    });
  }

  items.sort((a, b) => a.year - b.year || a.title.localeCompare(b.title));
  return items.slice(0, 8);
}

export function preparePrintArchive(
  bundle: ArchiveBundle,
  options: ArchivalWallPrintOptions = {}
): PreparedPrintArchive {
  const includePortraits = options.includePortraits !== false;
  const includeEvents = options.includeEvents !== false;

  // Strict privacy filter: NEVER include living or redacted people anywhere in wall prints
  const eligiblePeople = bundle.people.filter((p) => !isExcludedLivingPerson(p));
  const excludedIds = new Set(bundle.people.filter((p) => isExcludedLivingPerson(p)).map((p) => p.id));
  const redactedCount = Math.max(excludedIds.size, bundle.meta.counts.living_redacted);

  const eligibleIdSet = new Set(eligiblePeople.map((p) => p.id));
  const placesById = new Map<string, Place>(bundle.places.map((pl) => [pl.id, pl]));

  // Kinship adjacency strictly over eligible (non-living) people
  const parentsOf = new Map<string, Set<string>>();
  const childrenOf = new Map<string, Set<string>>();
  const spousesOf = new Map<string, Set<string>>();
  for (const p of eligiblePeople) {
    parentsOf.set(p.id, new Set<string>());
    childrenOf.set(p.id, new Set<string>());
    spousesOf.set(p.id, new Set<string>());
  }

  for (const edge of bundle.kinship) {
    if (!eligibleIdSet.has(edge.from) || !eligibleIdSet.has(edge.to)) {
      continue;
    }
    if (edge.relation === 'parent') {
      (childrenOf.get(edge.from) as Set<string>).add(edge.to);
      (parentsOf.get(edge.to) as Set<string>).add(edge.from);
    } else if (edge.relation === 'child') {
      (parentsOf.get(edge.from) as Set<string>).add(edge.to);
      (childrenOf.get(edge.to) as Set<string>).add(edge.from);
    } else {
      (spousesOf.get(edge.from) as Set<string>).add(edge.to);
      (spousesOf.get(edge.to) as Set<string>).add(edge.from);
    }
  }

  // Filter events: exclude any event that mentions an excluded living person
  const validEvents = bundle.events.filter((evt) => {
    if (evt.participants.some((pt) => excludedIds.has(pt.person_id))) {
      return false;
    }
    return true;
  });

  const generations = computeGenerations(eligiblePeople, parentsOf, childrenOf, spousesOf);
  const focalPersonId = pickFocalPersonId(
    eligiblePeople,
    options.focalPersonId,
    parentsOf,
    childrenOf,
    spousesOf
  );

  // Pick focal spouse (prefer spouse with most shared children)
  let focalSpouseId: string | null = null;
  if (focalPersonId) {
    const focalSpouses = [...(spousesOf.get(focalPersonId) as Set<string>)];
    const focalKids = childrenOf.get(focalPersonId) as Set<string>;
    focalSpouses.sort((a, b) => {
      const aShared = [...(childrenOf.get(a) as Set<string>)].filter((k) => focalKids.has(k)).length;
      const bShared = [...(childrenOf.get(b) as Set<string>)].filter((k) => focalKids.has(k)).length;
      return bShared - aShared || a.localeCompare(b);
    });
    focalSpouseId = focalSpouses[0] ?? null;
  }

  const directAncestors = focalPersonId ? collectAncestors(focalPersonId, parentsOf) : new Set<string>();
  const directDescendants = focalPersonId ? collectDescendants(focalPersonId, childrenOf) : new Set<string>();
  const spouseAncestors = focalSpouseId ? collectAncestors(focalSpouseId, parentsOf) : new Set<string>();

  // Build dynamic family branches
  const rawBranchCounts = new Map<string, number>();
  const rawBranchOfPerson = new Map<string, string>();
  for (const p of eligiblePeople) {
    const key = (p.branch?.trim() || p.surname.trim().toLowerCase() || 'family').toLowerCase();
    rawBranchOfPerson.set(p.id, key);
    rawBranchCounts.set(key, (rawBranchCounts.get(key) ?? 0) + 1);
  }

  const focalBranchKey = focalPersonId ? (rawBranchOfPerson.get(focalPersonId) as string) : null;
  const focalSpouseBranchKey = focalSpouseId ? (rawBranchOfPerson.get(focalSpouseId) as string) : null;

  const sortedBranchKeys = [...rawBranchCounts.entries()]
    .sort((a, b) => {
      if (a[0] === focalBranchKey) return -1;
      if (b[0] === focalBranchKey) return 1;
      if (a[0] === focalSpouseBranchKey) return -1;
      if (b[0] === focalSpouseBranchKey) return 1;
      return b[1] - a[1] || a[0].localeCompare(b[0]);
    })
    .map(([k]) => k);

  const MAX_BRANCHES = BRANCH_SWATCHES.length;
  const keptBranchKeys =
    sortedBranchKeys.length > MAX_BRANCHES
      ? [...sortedBranchKeys.slice(0, MAX_BRANCHES - 1), 'allied']
      : sortedBranchKeys.length > 0
        ? sortedBranchKeys
        : ['family'];
  const keptBranchSet = new Set(keptBranchKeys);

  const branches: PrintBranchPalette[] = keptBranchKeys.map((key, idx) => {
    const swatch = BRANCH_SWATCHES[idx % BRANCH_SWATCHES.length] as Omit<PrintBranchPalette, 'key' | 'label'>;
    const label =
      options.branchLabels?.[key] ?? (key === 'allied' ? 'Allied Lines' : `${formatBranchTitle(key)} Line`);
    return {
      key,
      label,
      main: swatch.main,
      soft: swatch.soft,
      light: swatch.light,
      darkAccent: swatch.darkAccent,
      tint: swatch.tint,
    };
  });
  const branchByKey = new Map<string, PrintBranchPalette>(branches.map((b) => [b.key, b]));

  let portraitsCount = 0;
  const people: PrintPerson[] = eligiblePeople.map((raw) => {
    const rawBranch = rawBranchOfPerson.get(raw.id) as string;
    const branchKey = keptBranchSet.has(rawBranch) ? rawBranch : 'allied';
    const birthApprox = APPROX_RE.test(raw.birth_edtf);
    const deathApprox = APPROX_RE.test(raw.death_edtf);
    const portraitHref = includePortraits
      ? resolveMediaHref(
          raw.portrait_url ?? raw.thumb_url,
          options.portraitDataUris?.[raw.id],
          options.mediaBaseUrl
        )
      : null;
    if (portraitHref) {
      portraitsCount += 1;
    }
    const place = raw.primary_place_id ? placesById.get(raw.primary_place_id) : null;
    return {
      raw,
      id: raw.id,
      fullName: raw.full_name,
      surname: raw.surname,
      branchKey,
      generation: generations.get(raw.id) as number,
      birthYear: raw.birth_year,
      deathYear: raw.death_year,
      birthApprox,
      deathApprox,
      lifespanLabel: formatLifespan(raw.birth_year, raw.death_year, birthApprox, deathApprox),
      parents: [...(parentsOf.get(raw.id) as Set<string>)],
      children: [...(childrenOf.get(raw.id) as Set<string>)],
      spouses: [...(spousesOf.get(raw.id) as Set<string>)],
      portraitHref,
      placeId: raw.primary_place_id,
      placeName: place?.name ?? '',
      isFocal: raw.id === focalPersonId,
      isFocalSpouse: raw.id === focalSpouseId,
      isDirectLine: raw.id === focalPersonId || directAncestors.has(raw.id) || directDescendants.has(raw.id),
      isDirectAncestor: directAncestors.has(raw.id),
      isDirectDescendant: directDescendants.has(raw.id),
      isSpouseAncestor: spouseAncestors.has(raw.id) || raw.id === focalSpouseId,
    };
  });

  const byId = new Map<string, PrintPerson>(people.map((p) => [p.id, p]));

  // Deduplicated edges
  const spousePairs: Array<readonly [string, string]> = [];
  const seenSpouse = new Set<string>();
  const parentChildEdges: Array<readonly [string, string]> = [];
  for (const p of people) {
    for (const sp of p.spouses) {
      const key = p.id < sp ? `${p.id}|${sp}` : `${sp}|${p.id}`;
      if (!seenSpouse.has(key)) {
        seenSpouse.add(key);
        spousePairs.push([p.id, sp]);
      }
    }
    for (const ch of p.children) {
      parentChildEdges.push([p.id, ch]);
    }
  }

  const birthYears = people.map((p) => p.birthYear).filter((y): y is number => y !== null);
  const deathYears = people.map((p) => p.deathYear).filter((y): y is number => y !== null);
  const allYears = [...birthYears, ...deathYears];
  const minBirth = birthYears.length > 0 ? Math.min(...birthYears) : null;
  const maxDeath =
    deathYears.length > 0 ? Math.max(...deathYears) : allYears.length > 0 ? Math.max(...allYears) : null;

  const rawMinYear = allYears.length > 0 ? Math.min(...allYears) : 1800;
  const rawMaxYear = allYears.length > 0 ? Math.max(...allYears) : rawMinYear + 100;
  const yearMin = Math.floor((rawMinYear - 5) / 10) * 10;
  const yearMax = Math.max(yearMin + 40, Math.ceil((rawMaxYear + 10) / 10) * 10);

  const generationsCount = people.length > 0 ? Math.max(...people.map((p) => p.generation)) : 0;

  const { placeBands, placeToBandId } = buildPlaceBands(bundle, people, placesById, validEvents);
  const { trajectories, spansUsed, migrationTransitions } = buildTrajectories(
    bundle,
    people,
    validEvents,
    placeToBandId,
    rawMinYear
  );

  const milestoneEvents = includeEvents
    ? selectMilestoneEvents(validEvents, byId, placesById, placeToBandId, focalPersonId, yearMin, yearMax)
    : [];

  const placeFrieze = buildPlaceFrieze(bundle, validEvents, placeToBandId, options);

  // Extract documented marriage events for clasps
  const marriageEvents: Array<{ readonly year: number; readonly pair: readonly [string, string] }> = [];
  const seenMarriageKey = new Set<string>();
  for (const evt of validEvents) {
    if (evt.category !== 'family_milestone' || evt.year === null) {
      continue;
    }
    const principals = evt.participants
      .filter((pt) => pt.role === 'principal' && byId.has(pt.person_id))
      .map((pt) => pt.person_id);
    if (principals.length >= 2) {
      const a = principals[0] as string;
      const b = principals[1] as string;
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (!seenMarriageKey.has(key)) {
        seenMarriageKey.add(key);
        marriageEvents.push({ year: evt.year, pair: [a, b] });
      }
    }
  }

  const focalPerson = focalPersonId ? (byId.get(focalPersonId) as PrintPerson) : null;
  const focalSpouse = focalSpouseId ? (byId.get(focalSpouseId) as PrintPerson) : null;

  const defaultTitle =
    focalPerson &&
    focalSpouse &&
    focalPerson.surname &&
    focalSpouse.surname &&
    focalPerson.surname !== focalSpouse.surname
      ? `The ${focalPerson.surname} & ${focalSpouse.surname} Archive`
      : focalPerson?.surname
        ? `The ${focalPerson.surname} Family Archive`
        : 'Family Archival Wall Print';

  const defaultSubtitle = `${people.length} Documented ${people.length === 1 ? 'Life' : 'Lives'} · ${generationsCount} ${generationsCount === 1 ? 'Generation' : 'Generations'} (${formatYearSpan(minBirth, maxDeath)})`;

  return {
    title: options.archiveTitle?.trim() || defaultTitle,
    subtitle: options.archiveSubtitle?.trim() || defaultSubtitle,
    people,
    byId,
    placesById,
    branches,
    branchByKey,
    spousePairs,
    parentChildEdges,
    focalPerson,
    focalSpouse,
    yearMin,
    yearMax,
    minBirth,
    maxDeath,
    generationsCount,
    placeBands,
    trajectories,
    migrationTransitions,
    milestoneEvents,
    placeFrieze,
    marriageEvents,
    stats: {
      peopleCount: people.length,
      generationsCount,
      placesCount: placesById.size,
      spansCount: spansUsed,
      eventsCount: validEvents.length,
      portraitsCount,
      redactedCount,
    },
  };
}
