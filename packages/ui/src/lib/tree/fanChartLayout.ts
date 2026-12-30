import type { KinshipEdge, Person } from '@kinloom/core';
import {
  FAN_DEFAULT_GENERATIONS,
  FAN_MAX_GENERATIONS,
  FAN_MAX_PROPORTIONAL_GENERATIONS,
  FAN_MIN_GENERATIONS,
  resolveDefaultFanFocalPerson,
} from './fanFocalPerson.js';
import { buildKinshipAdjacencyMaps } from './generationInference.js';
import {
  type FanLayoutMode,
  formatCardLifespan,
  isRedactedLivingPlaceholder,
  sortPeopleChronologically,
} from './types.js';

export {
  FAN_DEFAULT_GENERATIONS,
  FAN_MAX_GENERATIONS,
  FAN_MAX_PROPORTIONAL_GENERATIONS,
  FAN_MIN_GENERATIONS,
  type FanLayoutMode,
  resolveDefaultFanFocalPerson,
};

export const FAN_MIN_VISIBLE_ARC_HEIGHT_PX = 9;
const FAN_MIN_TANGENTIAL_CHORD_PX = 20;

export type FanQuadrant =
  'center' | 'paternal-paternal' | 'paternal-maternal' | 'maternal-paternal' | 'maternal-maternal';

export interface FanWedge {
  /** Ahnentafel number (1 = focal, 2 = father/parent1, 3 = mother/parent2, etc.) */
  readonly ahnentafel: number;
  /** Generation ring: 0 = center focal person, 1 = parents, 2 = grandparents, ... */
  readonly gen: number;
  /** Zero-based index within the generation ring */
  readonly slotIndex: number;
  readonly person: Person | null;
  readonly quadrant: FanQuadrant;
  readonly startAngleDeg: number;
  readonly endAngleDeg: number;
  readonly midAngleDeg: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly innerChordPx: number;
  readonly midArcPx: number;
  readonly radialSpanPx: number;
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
  readonly layoutMode: FanLayoutMode;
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

const FAN_SWEEP_DEG = 210;
const FAN_START_DEG = -90 - FAN_SWEEP_DEG / 2; // -195 deg (lower-left)
const FAN_RING_GAP_PX = 4;
const FAN_BASE_RING_RADII: readonly (readonly [number, number])[] = [
  [0, 84], // Gen 0: center hub
  [90, 180], // Gen 1: parents
  [184, 278], // Gen 2: grandparents
  [282, 380], // Gen 3: great-grandparents
  [384, 492], // Gen 4: 2x great-grandparents
  [496, 616], // Gen 5: 3x great-grandparents
];

export function getFanRingRadii(gen: number): readonly [number, number] {
  const clampedGen = Math.max(0, Math.floor(gen));
  const preset = FAN_BASE_RING_RADII[clampedGen];
  if (preset) {
    return preset;
  }
  let inner = 496;
  let outer = 616;
  for (let g = FAN_BASE_RING_RADII.length; g <= clampedGen; g += 1) {
    const thickness = Math.max(96, 120 - (g - 5) * 4);
    inner = outer + FAN_RING_GAP_PX;
    outer = inner + thickness;
  }
  return [inner, outer];
}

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

export function computeWedgeInnerChordPx(innerRadius: number, sweepDeg: number): number {
  const clampedHalfRad = Math.min(degToRad(Math.max(0, sweepDeg)) / 2, Math.PI * 0.45);
  return Number((2 * innerRadius * Math.tan(clampedHalfRad)).toFixed(2));
}

export function computeProjectedWedgeArcHeightPx(
  wedge: Pick<FanWedge, 'innerChordPx' | 'radialSpanPx' | 'textOrientation'>,
  scale: number
): number {
  const safeScale = Math.max(0, scale);
  const baseHeight = wedge.textOrientation === 'radial' ? wedge.innerChordPx : wedge.radialSpanPx;
  return baseHeight * safeScale;
}

export function shouldRenderFanWedgeLabel(
  wedge: Pick<FanWedge, 'innerChordPx' | 'radialSpanPx' | 'textOrientation' | 'displayName'>,
  scale: number
): boolean {
  if (!wedge.displayName) {
    return false;
  }
  const safeScale = Math.max(0, scale);
  if (
    wedge.textOrientation === 'tangential' &&
    wedge.innerChordPx * safeScale < FAN_MIN_TANGENTIAL_CHORD_PX
  ) {
    return false;
  }
  return computeProjectedWedgeArcHeightPx(wedge, safeScale) >= FAN_MIN_VISIBLE_ARC_HEIGHT_PX;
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

function resolveQuadrantFromAhnentafel(gen: number, ahnentafel: number): FanQuadrant {
  if (gen <= 1) {
    return ahnentafel === 2 ? 'paternal-paternal' : 'maternal-maternal';
  }
  let top = ahnentafel;
  while (top >= 8) {
    top = Math.floor(top / 2);
  }
  if (top === 4) {
    return 'paternal-paternal';
  }
  if (top === 5) {
    return 'paternal-maternal';
  }
  if (top === 6) {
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

function resolveBaseFontSize(gen: number): number {
  if (gen <= 1) {
    return 13.5;
  }
  if (gen === 2) {
    return 12.5;
  }
  if (gen === 3) {
    return 11;
  }
  if (gen === 4) {
    return 10.5;
  }
  if (gen <= 6) {
    return 9.5;
  }
  return 9;
}

function formatWedgeTextForGeometry(params: {
  readonly person: Person;
  readonly gen: number;
  readonly textOrientation: 'tangential' | 'radial';
  readonly innerChordPx: number;
  readonly radialSpanPx: number;
  readonly layoutMode: FanLayoutMode;
}): {
  readonly displayName: string;
  readonly secondaryName: string | null;
  readonly lifespanLabel: string;
  readonly fontSize: number;
} {
  const { person, gen, textOrientation, innerChordPx, radialSpanPx, layoutMode } = params;
  const lifespan = formatCardLifespan(person);
  const fullName = person.full_name.trim();
  const baseFont = resolveBaseFontSize(gen);

  if (textOrientation === 'tangential') {
    const availWidth = Math.max(24, innerChordPx * 0.88 - 8);
    const availHeight = Math.max(20, radialSpanPx - 12);
    const fontSize = Math.max(9.5, Math.min(baseFont, availWidth / 7));
    const maxChars = Math.max(4, Math.floor(availWidth / (fontSize * 0.56)));
    const dateFontSize = Math.max(8.5, fontSize - 2.5);
    const dateFitsWidth = lifespan.length * dateFontSize * 0.55 <= availWidth;

    if (fullName.length > maxChars) {
      const parts = fullName.split(/\s+/);
      if (parts.length >= 2 && availHeight >= fontSize * 3) {
        const surname = parts[parts.length - 1] as string;
        const given = parts.slice(0, -1).join(' ');
        const showDates = dateFitsWidth && availHeight >= fontSize * 3.8;
        return {
          displayName: truncateText(given, maxChars),
          secondaryName: truncateText(surname, maxChars),
          lifespanLabel: showDates ? lifespan : '',
          fontSize: Number(fontSize.toFixed(1)),
        };
      }
    }

    const showDates = dateFitsWidth && availHeight >= fontSize * 2.4;
    return {
      displayName: truncateText(fullName, maxChars),
      secondaryName: null,
      lifespanLabel: showDates ? lifespan : '',
      fontSize: Number(fontSize.toFixed(1)),
    };
  }

  // Radial orientation: text runs along radialSpanPx, bounded perpendicularly by innerChordPx.
  const availLength = Math.max(28, radialSpanPx - 14);
  const fontSize = Number(Math.max(8, Math.min(baseFont, Math.max(8, (innerChordPx - 3) * 0.62))).toFixed(1));
  const maxChars = Math.max(4, Math.floor(availLength / (fontSize * 0.55)));
  const canShowDates =
    lifespan !== 'Dates unrecorded' &&
    innerChordPx >= (layoutMode === 'proportional' ? 28 : 26) &&
    (layoutMode === 'proportional' || gen <= 4);

  return {
    displayName: truncateText(fullName, maxChars),
    secondaryName: null,
    lifespanLabel: canShowDates ? truncateText(lifespan, Math.max(9, maxChars)) : '',
    fontSize,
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

  const { parentMap, childMap, spouseMap } = buildKinshipAdjacencyMaps(kinship, peopleById);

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
    return [parents[0] as Person, null];
  }

  const pA = parents[0] as Person;
  const pB = parents[1] as Person;
  const childSurname = child.surname.trim().toLowerCase();

  // Prefer matching surname (typically paternal line) on left (slot 2k)
  const aMatches = childSurname.length > 0 && pA.surname.trim().toLowerCase() === childSurname;
  const bMatches = childSurname.length > 0 && pB.surname.trim().toLowerCase() === childSurname;
  if (aMatches && !bMatches) {
    return [pA, pB];
  }
  if (bMatches && !aMatches) {
    return [pB, pA];
  }

  // Fallback deterministic order by id
  return pA.id.localeCompare(pB.id) <= 0 ? [pA, pB] : [pB, pA];
}

interface ProportionalTreeNode {
  readonly ahnentafel: number;
  readonly gen: number;
  readonly person: Person;
  readonly ancestorPathIds: readonly string[];
  readonly children: ProportionalTreeNode[];
  weight: number;
}

function buildProportionalTree(params: {
  readonly focalPerson: Person;
  readonly maxGen: number;
  readonly peopleById: ReadonlyMap<string, Person>;
  readonly parentMap: ReadonlyMap<string, readonly string[]>;
}): {
  readonly root: ProportionalTreeNode;
  readonly documentedAncestorCount: number;
  readonly populatedDepth: number;
} {
  const { focalPerson, maxGen, peopleById, parentMap } = params;
  let documentedAncestorCount = 0;
  let populatedDepth = 0;

  const expand = (
    person: Person,
    ahnentafel: number,
    gen: number,
    pathIds: readonly string[]
  ): ProportionalTreeNode => {
    const node: ProportionalTreeNode = {
      ahnentafel,
      gen,
      person,
      ancestorPathIds: pathIds,
      children: [],
      weight: 0,
    };

    if (gen < maxGen) {
      const parentIds = parentMap.get(person.id) ?? [];
      if (parentIds.length > 0) {
        const [fatherOrP1, motherOrP2] = orderParentsForFan(person, parentIds, peopleById);
        if (fatherOrP1 && !pathIds.includes(fatherOrP1.id)) {
          documentedAncestorCount += 1;
          populatedDepth = Math.max(populatedDepth, gen + 1);
          node.children.push(expand(fatherOrP1, ahnentafel * 2, gen + 1, [...pathIds, fatherOrP1.id]));
        }
        if (motherOrP2 && !pathIds.includes(motherOrP2.id)) {
          documentedAncestorCount += 1;
          populatedDepth = Math.max(populatedDepth, gen + 1);
          node.children.push(expand(motherOrP2, ahnentafel * 2 + 1, gen + 1, [...pathIds, motherOrP2.id]));
        }
      }
    }

    if (node.children.length > 0) {
      let sumWeight = 0;
      for (const child of node.children) {
        sumWeight += child.weight;
      }
      node.weight = sumWeight;
    } else {
      const [innerR, outerR] = getFanRingRadii(Math.max(1, gen));
      const midR = (innerR + outerR) / 2;
      node.weight = 1 / midR;
    }

    return node;
  };

  const root = expand(focalPerson, 1, 0, [focalPerson.id]);
  return { root, documentedAncestorCount, populatedDepth };
}

function buildWedgeGeometry(params: {
  readonly ahnentafel: number;
  readonly gen: number;
  readonly slotIndex: number;
  readonly person: Person | null;
  readonly startAngleDeg: number;
  readonly endAngleDeg: number;
  readonly ancestorPathIds: readonly string[];
  readonly layoutMode: FanLayoutMode;
}): FanWedge {
  const { ahnentafel, gen, slotIndex, person, startAngleDeg, endAngleDeg, ancestorPathIds, layoutMode } =
    params;
  const [innerRadius, outerRadius] = getFanRingRadii(gen);
  const midRadius = (innerRadius + outerRadius) / 2;
  const sweepDeg = endAngleDeg - startAngleDeg;
  const midAngleDeg = (startAngleDeg + endAngleDeg) / 2;
  const radialSpanPx = outerRadius - innerRadius;
  const innerChordPx = computeWedgeInnerChordPx(innerRadius, sweepDeg);
  const midArcPx = Number((midRadius * degToRad(sweepDeg)).toFixed(2));
  const textOrientation: 'tangential' | 'radial' =
    gen <= 3 || (layoutMode === 'proportional' && innerChordPx >= radialSpanPx * 1.25)
      ? 'tangential'
      : 'radial';

  const pt = polarToCartesian(midRadius, midAngleDeg);
  const labelRotationDeg =
    textOrientation === 'tangential' ? midAngleDeg + 90 : midAngleDeg < -90 ? midAngleDeg + 180 : midAngleDeg;

  const formatted = person
    ? formatWedgeTextForGeometry({
        person,
        gen,
        textOrientation,
        innerChordPx,
        radialSpanPx,
        layoutMode,
      })
    : { displayName: '', secondaryName: null, lifespanLabel: '', fontSize: 10 };

  return {
    ahnentafel,
    gen,
    slotIndex,
    person,
    quadrant: resolveQuadrantFromAhnentafel(gen, ahnentafel),
    startAngleDeg: Number(startAngleDeg.toFixed(3)),
    endAngleDeg: Number(endAngleDeg.toFixed(3)),
    midAngleDeg: Number(midAngleDeg.toFixed(3)),
    innerRadius,
    outerRadius,
    innerChordPx,
    midArcPx,
    radialSpanPx,
    pathD: describeAnnularWedgePath(innerRadius, outerRadius, startAngleDeg, endAngleDeg),
    labelX: pt.x,
    labelY: pt.y,
    labelRotationDeg: Number(labelRotationDeg.toFixed(2)),
    textOrientation,
    displayName: formatted.displayName,
    secondaryName: formatted.secondaryName,
    lifespanLabel: formatted.lifespanLabel,
    fontSize: formatted.fontSize,
    ancestorPathIds,
  };
}

export function buildFanChartModel(params: {
  readonly people: readonly Person[];
  readonly kinship: readonly KinshipEdge[];
  readonly focalPersonId: string | null;
  readonly maxGenerations?: number;
  readonly layoutMode?: FanLayoutMode;
}): FanChartModel {
  const { people, kinship, focalPersonId } = params;
  const layoutMode: FanLayoutMode = params.layoutMode ?? 'ahnentafel';
  const maxAllowedGen =
    layoutMode === 'proportional' ? FAN_MAX_PROPORTIONAL_GENERATIONS : FAN_MAX_GENERATIONS;
  const clampedMaxGen = Math.max(
    FAN_MIN_GENERATIONS,
    Math.min(maxAllowedGen, params.maxGenerations ?? FAN_DEFAULT_GENERATIONS)
  );
  const { peopleById, parentMap, childMap, spouseMap } = buildKinshipLookups(people, kinship);

  const focalPerson =
    (focalPersonId ? peopleById.get(focalPersonId) : null) ??
    resolveDefaultFanFocalPerson({ people, kinship });

  if (!focalPerson) {
    return {
      focalPerson: null,
      layoutMode,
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

  let populatedDepth = 0;
  let documentedAncestorCount = 0;
  let effectiveRings = FAN_MIN_GENERATIONS;
  let totalSlots = 0;
  const wedges: FanWedge[] = [];

  if (layoutMode === 'proportional') {
    const built = buildProportionalTree({
      focalPerson,
      maxGen: clampedMaxGen,
      peopleById,
      parentMap,
    });
    populatedDepth = built.populatedDepth;
    documentedAncestorCount = built.documentedAncestorCount;
    effectiveRings = Math.max(
      FAN_MIN_GENERATIONS,
      Math.min(clampedMaxGen, Math.max(populatedDepth, FAN_MIN_GENERATIONS))
    );

    const slotCounters = new Map<number, number>();
    const allocateArcs = (
      children: readonly ProportionalTreeNode[],
      arcStartDeg: number,
      arcEndDeg: number
    ): void => {
      if (children.length === 0) {
        return;
      }
      let totalWeight = 0;
      for (const child of children) {
        totalWeight += child.weight;
      }
      const sweep = arcEndDeg - arcStartDeg;
      let cursor = arcStartDeg;
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i] as ProportionalTreeNode;
        const nextCursor =
          i === children.length - 1 ? arcEndDeg : cursor + sweep * (child.weight / totalWeight);
        const slotIndex = slotCounters.get(child.gen) ?? 0;
        slotCounters.set(child.gen, slotIndex + 1);
        wedges.push(
          buildWedgeGeometry({
            ahnentafel: child.ahnentafel,
            gen: child.gen,
            slotIndex,
            person: child.person,
            startAngleDeg: cursor,
            endAngleDeg: nextCursor,
            ancestorPathIds: child.ancestorPathIds,
            layoutMode,
          })
        );
        allocateArcs(child.children, cursor, nextCursor);
        cursor = nextCursor;
      }
    };

    allocateArcs(built.root.children, FAN_START_DEG, FAN_START_DEG + FAN_SWEEP_DEG);
    wedges.sort((a, b) => (a.gen !== b.gen ? a.gen - b.gen : a.startAngleDeg - b.startAngleDeg));
    totalSlots = wedges.length;
  } else {
    const slotPerson = new Map<number, Person>();
    const slotPathIds = new Map<number, readonly string[]>();
    slotPerson.set(1, focalPerson);
    slotPathIds.set(1, [focalPerson.id]);

    for (let gen = 0; gen < clampedMaxGen; gen += 1) {
      const startIdx = 2 ** gen;
      const endIdx = 2 ** (gen + 1) - 1;
      for (let ahn = startIdx; ahn <= endIdx; ahn += 1) {
        const person = slotPerson.get(ahn);
        if (!person) {
          continue;
        }
        const parentIds = parentMap.get(person.id) ?? [];
        if (parentIds.length === 0) {
          continue;
        }
        const pathSoFar = slotPathIds.get(ahn) as readonly string[];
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

    effectiveRings = Math.max(
      FAN_MIN_GENERATIONS,
      Math.min(clampedMaxGen, Math.max(populatedDepth, FAN_MIN_GENERATIONS))
    );

    for (let gen = 1; gen <= effectiveRings; gen += 1) {
      const count = 2 ** gen;
      const stepDeg = FAN_SWEEP_DEG / count;
      for (let slotIndex = 0; slotIndex < count; slotIndex += 1) {
        const ahnentafel = count + slotIndex;
        const startAngleDeg = FAN_START_DEG + slotIndex * stepDeg;
        const endAngleDeg = startAngleDeg + stepDeg;
        wedges.push(
          buildWedgeGeometry({
            ahnentafel,
            gen,
            slotIndex,
            person: slotPerson.get(ahnentafel) ?? null,
            startAngleDeg,
            endAngleDeg,
            ancestorPathIds: slotPathIds.get(ahnentafel) ?? [],
            layoutMode,
          })
        );
      }
    }
    totalSlots = 2 ** (effectiveRings + 1) - 2;
  }

  const spouses = (spouseMap.get(focalPerson.id) ?? [])
    .map((id) => peopleById.get(id))
    .filter((p): p is Person => Boolean(p))
    .sort(sortPeopleChronologically);

  const children = (childMap.get(focalPerson.id) ?? [])
    .map((id) => peopleById.get(id))
    .filter((p): p is Person => Boolean(p))
    .sort(sortPeopleChronologically);

  const [, outerRadius] = getFanRingRadii(effectiveRings);
  const pad = 28;
  const minX = -(outerRadius + pad);
  const minY = -(outerRadius + pad);
  const width = (outerRadius + pad) * 2;
  // Bottom extent: sin(15 deg) ~= 0.2588 -> outerRadius * 0.26 + center hub clearance
  const bottomY = Math.max(118, Math.ceil(outerRadius * Math.sin(degToRad(15)) + pad));
  const height = bottomY - minY;

  return {
    focalPerson,
    layoutMode,
    maxGenerations: effectiveRings,
    populatedDepth,
    wedges,
    spouses,
    children,
    documentedAncestorCount,
    totalSlots,
    outerRadius,
    viewBox: { minX, minY, width, height },
  };
}
