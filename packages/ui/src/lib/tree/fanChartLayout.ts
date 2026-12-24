import type { KinshipEdge, Person } from '@kinloom/core';
import { formatCardLifespan, isRedactedLivingPlaceholder, sortPeopleChronologically } from './types.js';

export type FanQuadrant =
  | 'center'
  | 'paternal-paternal'
  | 'paternal-maternal'
  | 'maternal-paternal'
  | 'maternal-maternal';

export interface FanWedge {
  /** Ahnentafel number (1 = focal, 2 = father/parent1, 3 = mother/parent2, etc.) */
  readonly ahnentafel: number;
  /** Generation ring: 0 = center focal person, 1 = parents, 2 = grandparents, ... */
  readonly gen: number;
  /** Zero-based index within the generation ring (0 .. 2^gen - 1) */
  readonly slotIndex: number;
  readonly person: Person | null;
  readonly quadrant: FanQuadrant;
  readonly startAngleDeg: number;
  readonly endAngleDeg: number;
  readonly midAngleDeg: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly labelRotationDeg: number;
  readonly textOrientation: 'tangential' | 'radial';
  readonly displayName: string;
  readonly secondaryName: string | null;
  readonly lifespanLabel: string;
  readonly fontSize: number;
  readonly ancestorPathIds: readonly string[];
}

export interface FanChartModel {
  readonly focalPerson: Person | null;
  readonly maxGenerations: number;
  readonly populatedDepth: number;
  readonly wedges: readonly FanWedge[];
  readonly spouses: readonly Person[];
  readonly children: readonly Person[];
  readonly documentedAncestorCount: number;
  readonly totalSlots: number;
  readonly outerRadius: number;
  readonly viewBox: {
    readonly minX: number;
    readonly minY: number;
    readonly width: number;
    readonly height: number;
  };
}

export const FAN_MIN_GENERATIONS = 3;
export const FAN_MAX_GENERATIONS = 5;
export const FAN_DEFAULT_GENERATIONS = 5;

const FAN_SWEEP_DEG = 210;
const FAN_START_DEG = -90 - FAN_SWEEP_DEG / 2; // -195 deg (lower-left)
const FAN_RING_RADII: readonly (readonly [number, number])[] = [
  [0, 84], // Gen 0: center hub
  [90, 180], // Gen 1: parents (2 wedges)
  [184, 278], // Gen 2: grandparents (4 wedges)
  [282, 380], // Gen 3: great-grandparents (8 wedges)
  [384, 492], // Gen 4: 2x great-grandparents (16 wedges)
  [496, 616], // Gen 5: 3x great-grandparents (32 wedges)
];

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function polarToCartesian(radius: number, angleDeg: number): { readonly x: number; readonly y: number } {
  const rad = degToRad(angleDeg);
  return {
    x: Number((radius * Math.cos(rad)).toFixed(2)),
    y: Number((radius * Math.sin(rad)).toFixed(2)),
  };
}

function describeAnnularWedgePath(
  innerRadius: number,
  outerRadius: number,
  startAngleDeg: number,
  endAngleDeg: number
): string {
  const padDeg = Math.min(0.45, (endAngleDeg - startAngleDeg) * 0.04);
  const a0 = startAngleDeg + padDeg;
  const a1 = endAngleDeg - padDeg;
  const largeArc = a1 - a0 > 180 ? 1 : 0;

  const p0 = polarToCartesian(outerRadius, a0);
  const p1 = polarToCartesian(outerRadius, a1);
  const p2 = polarToCartesian(innerRadius, a1);
  const p3 = polarToCartesian(innerRadius, a0);

  return [
    `M ${p0.x} ${p0.y}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${p1.x} ${p1.y}`,
    `L ${p2.x} ${p2.y}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${p3.x} ${p3.y}`,
    'Z',
  ].join(' ');
}

function resolveQuadrant(gen: number, slotIndex: number): FanQuadrant {
  if (gen === 0) {
    return 'center';
  }
  const totalSlots = 1 << gen;
  const ratio = slotIndex / totalSlots;
  if (gen === 1) {
    return slotIndex === 0 ? 'paternal-paternal' : 'maternal-maternal';
  }
  if (ratio < 0.25) {
    return 'paternal-paternal';
  }
  if (ratio < 0.5) {
    return 'paternal-maternal';
  }
  if (ratio < 0.75) {
    return 'maternal-paternal';
  }
  return 'maternal-maternal';
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function formatWedgeText(
  person: Person,
  gen: number
): {
  readonly displayName: string;
  readonly secondaryName: string | null;
  readonly lifespanLabel: string;
  readonly fontSize: number;
} {
  const lifespan = formatCardLifespan(person);
  const fullName = person.full_name.trim();

  if (gen === 0) {
    return {
      displayName: truncateText(fullName, 22),
      secondaryName: null,
      lifespanLabel: lifespan,
      fontSize: 14,
    };
  }
  if (gen === 1) {
    return {
      displayName: truncateText(fullName, 26),
      secondaryName: null,
      lifespanLabel: lifespan,
      fontSize: 13.5,
    };
  }
  if (gen === 2) {
    return {
      displayName: truncateText(fullName, 24),
      secondaryName: null,
      lifespanLabel: lifespan,
      fontSize: 12.5,
    };
  }
  if (gen === 3) {
    const parts = fullName.split(/\s+/);
    if (parts.length >= 2 && fullName.length > 15) {
      const surname = parts[parts.length - 1] ?? '';
      const given = parts.slice(0, -1).join(' ');
      return {
        displayName: truncateText(given, 14),
        secondaryName: truncateText(surname, 14),
        lifespanLabel: lifespan,
        fontSize: 11,
      };
    }
    return {
      displayName: truncateText(fullName, 16),
      secondaryName: null,
      lifespanLabel: lifespan,
      fontSize: 11,
    };
  }
  if (gen === 4) {
    return {
      displayName: truncateText(fullName, 17),
      secondaryName: null,
      lifespanLabel: lifespan === 'Dates unrecorded' ? '' : lifespan,
      fontSize: 10.5,
    };
  }
  // Gen 5 (32 wedges, radial text)
  return {
    displayName: truncateText(fullName, 18),
    secondaryName: null,
    lifespanLabel: '',
    fontSize: 9.5,
  };
}

function buildKinshipLookups(
  people: readonly Person[],
  kinship: readonly KinshipEdge[]
): {
  readonly peopleById: Map<string, Person>;
  readonly parentMap: Map<string, string[]>;
  readonly childMap: Map<string, string[]>;
  readonly spouseMap: Map<string, string[]>;
} {
  const peopleById = new Map<string, Person>();
  for (const person of people) {
    if (!isRedactedLivingPlaceholder(person)) {
      peopleById.set(person.id, person);
    }
  }

  const parentMap = new Map<string, string[]>();
  const childMap = new Map<string, string[]>();
  const spouseMap = new Map<string, string[]>();

  const pushUnique = (map: Map<string, string[]>, key: string, val: string): void => {
    const arr = map.get(key);
    if (arr) {
      if (!arr.includes(val)) {
        arr.push(val);
      }
    } else {
      map.set(key, [val]);
    }
  };

  for (const edge of kinship) {
    if (!peopleById.has(edge.from) || !peopleById.has(edge.to)) {
      continue;
    }
    if (edge.relation === 'parent') {
      pushUnique(childMap, edge.from, edge.to);
      pushUnique(parentMap, edge.to, edge.from);
    } else if (edge.relation === 'child') {
      pushUnique(childMap, edge.to, edge.from);
      pushUnique(parentMap, edge.from, edge.to);
    } else if (edge.relation === 'spouse') {
      pushUnique(spouseMap, edge.from, edge.to);
      pushUnique(spouseMap, edge.to, edge.from);
    }
  }

  return { peopleById, parentMap, childMap, spouseMap };
}

function orderParentsForFan(
  child: Person,
  parentIds: readonly string[],
  peopleById: ReadonlyMap<string, Person>
): readonly [Person | null, Person | null] {
  const parents = parentIds.map((id) => peopleById.get(id)).filter((p): p is Person => Boolean(p));

  if (parents.length === 0) {
    return [null, null];
  }
  if (parents.length === 1) {
    return [parents[0] ?? null, null];
  }

  const childSurname = (child.surname || '').trim().toLowerCase();
  const [pA, pB] = parents;
  if (!pA || !pB) {
    return [pA ?? null, pB ?? null];
  }

  // Prefer matching surname (typically paternal line) on left (slot 2k)
  const aMatches = childSurname.length > 0 && (pA.surname || '').trim().toLowerCase() === childSurname;
  const bMatches = childSurname.length > 0 && (pB.surname || '').trim().toLowerCase() === childSurname;
  if (aMatches && !bMatches) {
    return [pA, pB];
  }
  if (bMatches && !aMatches) {
    return [pB, pA];
  }

  // Fallback deterministic order by id
  return pA.id.localeCompare(pB.id) <= 0 ? [pA, pB] : [pB, pA];
}

function computeAncestorRichness(
  personId: string,
  parentMap: ReadonlyMap<string, readonly string[]>,
  maxGen = 5
): { readonly depth: number; readonly count: number } {
  const seen = new Set<string>([personId]);
  let frontier: string[] = [personId];
  let depth = 0;
  let count = 0;
  for (let gen = 1; gen <= maxGen; gen += 1) {
    const nextFrontier: string[] = [];
    for (const id of frontier) {
      const parents = parentMap.get(id) ?? [];
      for (const pid of parents) {
        if (!seen.has(pid)) {
          seen.add(pid);
          nextFrontier.push(pid);
          count += 1;
        }
      }
    }
    if (nextFrontier.length === 0) {
      break;
    }
    depth = gen;
    frontier = nextFrontier;
  }
  return { depth, count };
}

/**
 * Picks a rich default focal person for the Fan Chart when none is explicitly chosen:
 * prefers a person with the richest documented ancestor fan (total documented ancestors
 * across up to 5 generations, both parents known, and multi-generation depth).
 */
export function resolveDefaultFanFocalPerson(params: {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly preferredPersonId?: string | null;
}): Person | null {
  const { people, kinship, preferredPersonId } = params;
  const { peopleById, parentMap } = buildKinshipLookups(people, kinship);

  if (preferredPersonId) {
    const preferred = peopleById.get(preferredPersonId);
    if (preferred) {
      return preferred;
    }
  }

  let bestPerson: Person | null = null;
  let bestScore = -1;

  for (const person of peopleById.values()) {
    const { depth, count } = computeAncestorRichness(person.id, parentMap, FAN_MAX_GENERATIONS);
    const parentCount = Math.min(2, parentMap.get(person.id)?.length ?? 0);
    const isDirect =
      person.lineage_group === 'descendant' ||
      person.lineage_group === 'ancestor' ||
      person.lineage_group === 'pivot_ancestor'
        ? 1
        : 0;
    const score = count * 40 + depth * 55 + parentCount * 20 + isDirect * 5;
    if (
      score > bestScore ||
      (score === bestScore && bestPerson && (person.birth_year ?? 0) > (bestPerson.birth_year ?? 0))
    ) {
      bestScore = score;
      bestPerson = person;
    }
  }

  return bestPerson;
}

export function buildFanChartModel(params: {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly focalPersonId: string | null;
  readonly maxGenerations?: number;
}): FanChartModel {
  const { people, kinship, focalPersonId } = params;
  const clampedMaxGen = Math.max(
    FAN_MIN_GENERATIONS,
    Math.min(FAN_MAX_GENERATIONS, params.maxGenerations ?? FAN_DEFAULT_GENERATIONS)
  );
  const { peopleById, parentMap, childMap, spouseMap } = buildKinshipLookups(people, kinship);

  const focalPerson =
    (focalPersonId ? peopleById.get(focalPersonId) : null) ??
    resolveDefaultFanFocalPerson({ people, kinship });

  if (!focalPerson) {
    return {
      focalPerson: null,
      maxGenerations: clampedMaxGen,
      populatedDepth: 0,
      wedges: [],
      spouses: [],
      children: [],
      documentedAncestorCount: 0,
      totalSlots: 0,
      outerRadius: 380,
      viewBox: { minX: -400, minY: -400, width: 800, height: 520 },
    };
  }

  const slotPerson = new Map<number, Person>();
  const slotPathIds = new Map<number, readonly string[]>();
  slotPerson.set(1, focalPerson);
  slotPathIds.set(1, [focalPerson.id]);

  let populatedDepth = 0;
  let documentedAncestorCount = 0;

  for (let gen = 0; gen < clampedMaxGen; gen += 1) {
    const startIdx = 1 << gen;
    const endIdx = (1 << (gen + 1)) - 1;
    for (let ahn = startIdx; ahn <= endIdx; ahn += 1) {
      const person = slotPerson.get(ahn);
      if (!person) {
        continue;
      }
      const parentIds = parentMap.get(person.id) ?? [];
      if (parentIds.length === 0) {
        continue;
      }
      const pathSoFar = slotPathIds.get(ahn) ?? [person.id];
      const [fatherOrP1, motherOrP2] = orderParentsForFan(person, parentIds, peopleById);
      if (fatherOrP1 && !pathSoFar.includes(fatherOrP1.id)) {
        slotPerson.set(ahn * 2, fatherOrP1);
        slotPathIds.set(ahn * 2, [...pathSoFar, fatherOrP1.id]);
        documentedAncestorCount += 1;
        populatedDepth = Math.max(populatedDepth, gen + 1);
      }
      if (motherOrP2 && !pathSoFar.includes(motherOrP2.id)) {
        slotPerson.set(ahn * 2 + 1, motherOrP2);
        slotPathIds.set(ahn * 2 + 1, [...pathSoFar, motherOrP2.id]);
        documentedAncestorCount += 1;
        populatedDepth = Math.max(populatedDepth, gen + 1);
      }
    }
  }

  const effectiveRings = Math.max(FAN_MIN_GENERATIONS, Math.min(clampedMaxGen, Math.max(populatedDepth, 3)));
  const wedges: FanWedge[] = [];

  for (let gen = 1; gen <= effectiveRings; gen += 1) {
    const count = 1 << gen;
    const stepDeg = FAN_SWEEP_DEG / count;
    const ringBounds = FAN_RING_RADII[gen] ?? [496, 616];
    const innerRadius = ringBounds[0];
    const outerRadius = ringBounds[1];
    const midRadius = (innerRadius + outerRadius) / 2;
    const textOrientation: 'tangential' | 'radial' = gen <= 3 ? 'tangential' : 'radial';

    for (let slotIndex = 0; slotIndex < count; slotIndex += 1) {
      const ahnentafel = count + slotIndex;
      const startAngleDeg = FAN_START_DEG + slotIndex * stepDeg;
      const endAngleDeg = startAngleDeg + stepDeg;
      const midAngleDeg = (startAngleDeg + endAngleDeg) / 2;
      const person = slotPerson.get(ahnentafel) ?? null;
      const quadrant = resolveQuadrant(gen, slotIndex);
      const pathD = describeAnnularWedgePath(innerRadius, outerRadius, startAngleDeg, endAngleDeg);
      const pt = polarToCartesian(midRadius, midAngleDeg);

      let labelRotationDeg = 0;
      if (textOrientation === 'tangential') {
        labelRotationDeg = midAngleDeg + 90;
      } else {
        // Radial text: keep upright on both left and right halves
        labelRotationDeg = midAngleDeg < -90 ? midAngleDeg + 180 : midAngleDeg;
      }

      const formatted = person
        ? formatWedgeText(person, gen)
        : { displayName: '', secondaryName: null, lifespanLabel: '', fontSize: 10 };

      wedges.push({
        ahnentafel,
        gen,
        slotIndex,
        person,
        quadrant,
        startAngleDeg,
        endAngleDeg,
        midAngleDeg,
        innerRadius,
        outerRadius,
        pathD,
        labelX: pt.x,
        labelY: pt.y,
        labelRotationDeg: Number(labelRotationDeg.toFixed(2)),
        textOrientation,
        displayName: formatted.displayName,
        secondaryName: formatted.secondaryName,
        lifespanLabel: formatted.lifespanLabel,
        fontSize: formatted.fontSize,
        ancestorPathIds: slotPathIds.get(ahnentafel) ?? [],
      });
    }
  }

  const spouses = (spouseMap.get(focalPerson.id) ?? [])
    .map((id) => peopleById.get(id))
    .filter((p): p is Person => Boolean(p))
    .sort(sortPeopleChronologically);

  const children = (childMap.get(focalPerson.id) ?? [])
    .map((id) => peopleById.get(id))
    .filter((p): p is Person => Boolean(p))
    .sort(sortPeopleChronologically);

  const outerRadius = (FAN_RING_RADII[effectiveRings] ?? [496, 616])[1];
  const pad = 28;
  const minX = -(outerRadius + pad);
  const minY = -(outerRadius + pad);
  const width = (outerRadius + pad) * 2;
  // Bottom extent: sin(15 deg) ~= 0.2588 -> outerRadius * 0.26 + center hub clearance
  const bottomY = Math.max(118, Math.ceil(outerRadius * Math.sin(degToRad(15)) + pad));
  const height = bottomY - minY;

  return {
    focalPerson,
    maxGenerations: effectiveRings,
    populatedDepth,
    wedges,
    spouses,
    children,
    documentedAncestorCount,
    totalSlots: (1 << (effectiveRings + 1)) - 2,
    outerRadius,
    viewBox: { minX, minY, width, height },
  };
}
