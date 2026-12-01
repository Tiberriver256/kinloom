import { buildThemeBranchMap, getArchivalWallPrintPaletteTheme, type PrintPaletteTheme } from './palettes.js';
import {
  esc,
  formatYearSpan,
  initials,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  romanNumeral,
  shortName,
  TNUM_ATTR,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson } from './types.js';

function deg2rad(d: number): number {
  return (d * Math.PI) / 180;
}

interface OrbitalNodePos {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly deg: number;
  readonly ring: number;
  readonly ringIdx: number;
  readonly hemisphere: 'focal' | 'north' | 'south';
  readonly isFocal: boolean;
  readonly labelMode: 'focal' | 'radial' | 'tangent-side' | 'tangent-bottom';
}

interface RingBucket {
  readonly members: readonly PrintPerson[];
}

export interface AstrolabeRenderSpec {
  readonly outWidthPx?: number;
  readonly outHeightPx?: number;
  readonly platePxPerInch?: number;
}

/**
 * Wraps an archive title cleanly onto 1–2 balanced lines at word boundaries.
 * Never abbreviates words into initials.
 */
function wrapArchiveTitle(title: string, maxSingleLine = 24): readonly string[] {
  const cleaned = title.trim();
  const words = cleaned.split(/\s+/);
  if (cleaned.length <= maxSingleLine || words.length < 2) {
    return [cleaned];
  }
  const target = cleaned.length / 2;
  let bestSplit = 1;
  let bestDiff = Infinity;
  let acc = 0;
  for (let i = 0; i < words.length - 1; i += 1) {
    acc += (words[i] as string).length + (i > 0 ? 1 : 0);
    const diff = Math.abs(acc - target);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestSplit = i + 1;
    }
  }
  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

/**
 * Splits an overcrowded generation into concentric sub-rings weighted proportionally
 * to orbital radius so inner rings near r=316px never pack radial labels too tightly.
 */
function splitIntoRadiusWeightedRings(
  members: readonly PrintPerson[],
  maxArcDeg: number,
  estStartRadius: number,
  estRadialStep: number,
  minLinearArcPx: number,
  minAngularGapDeg: number
): readonly RingBucket[] {
  const total = members.length;
  if (total === 0) {
    return [];
  }
  const capAtRing = (ringOffset: number): number => {
    const r = Math.min(1160, estStartRadius + ringOffset * estRadialStep);
    const degPerNodeByArc = (minLinearArcPx / r) * (180 / Math.PI);
    const reqDeg = Math.max(minAngularGapDeg, degPerNodeByArc);
    return Math.max(3, Math.floor(maxArcDeg / reqDeg) + 1);
  };

  let ringCount = 1;
  let capSum = capAtRing(0);
  while (capSum < total && ringCount < 8) {
    capSum += capAtRing(ringCount);
    ringCount += 1;
  }

  if (ringCount === 1) {
    return [{ members }];
  }

  const caps = Array.from({ length: ringCount }, (_, i) => capAtRing(i));
  const totalCap = caps.reduce((s, c) => s + c, 0);
  const quotas = caps.map((c) => Math.max(1, Math.round((total * c) / totalCap)));

  while (quotas.reduce((s, q) => s + q, 0) > total) {
    let maxIdx = 0;
    for (let i = 1; i < quotas.length; i += 1) {
      if ((quotas[i] as number) > (quotas[maxIdx] as number)) {
        maxIdx = i;
      }
    }
    quotas[maxIdx] = (quotas[maxIdx] as number) - 1;
  }
  while (quotas.reduce((s, q) => s + q, 0) < total) {
    quotas[quotas.length - 1] = (quotas[quotas.length - 1] as number) + 1;
  }

  const buckets: PrintPerson[][] = Array.from({ length: ringCount }, () => []);
  let cursor = 0;
  for (const p of members) {
    let guard = 0;
    while (
      (buckets[cursor % ringCount] as PrintPerson[]).length >= (quotas[cursor % ringCount] as number) &&
      guard < ringCount
    ) {
      cursor += 1;
      guard += 1;
    }
    (buckets[cursor % ringCount] as PrintPerson[]).push(p);
    cursor += 1;
  }

  return buckets.filter((b) => b.length > 0).map((b) => ({ members: b }));
}

/**
 * Computes density-weighted orbital radii so inner radial-label rings receive
 * generous radial clearance while sparse outer zenith rings pack gracefully.
 */
function computeWeightedRadii(
  rings: readonly RingBucket[],
  minR: number,
  maxR: number,
  singleR: number
): readonly number[] {
  const k = rings.length;
  if (k <= 1) {
    return k === 1 ? [singleR] : [];
  }
  const weights: number[] = [];
  let totalWeight = 0;
  for (let i = 0; i < k - 1; i += 1) {
    const isSparseOuter = i >= k - 2 && (rings[i] as RingBucket).members.length <= 3;
    const w = isSparseOuter ? 0.72 : i === 0 ? 1.12 : 1.0;
    weights.push(w);
    totalWeight += w;
  }
  const radii: number[] = [minR];
  let acc = 0;
  for (let i = 0; i < k - 1; i += 1) {
    acc += weights[i] as number;
    radii.push(Math.round(minR + (acc / totalWeight) * (maxR - minR)));
  }
  return radii;
}

/**
 * Relaxes monotonically increasing angles within [minDeg, maxDeg] while
 * strictly enforcing a minimum angular separation between adjacent nodes.
 */
function relaxMonotonicAngles(
  targets: readonly number[],
  minDeg: number,
  maxDeg: number,
  minGap: number
): readonly number[] {
  const n = targets.length;
  const effectiveGap = Math.min(minGap, (maxDeg - minDeg) / (n - 1));
  const out = targets.map((a) => Math.max(minDeg, Math.min(maxDeg, a)));

  for (let i = 1; i < n; i += 1) {
    out[i] = Math.max(out[i] as number, (out[i - 1] as number) + effectiveGap);
  }
  const overflow = Math.max(0, (out[n - 1] as number) - maxDeg);
  for (let i = n - 1; i >= 0; i -= 1) {
    out[i] = Math.max(minDeg, (out[i] as number) - overflow);
  }
  for (let i = 1; i < n; i += 1) {
    out[i] = Math.max(out[i] as number, (out[i - 1] as number) + effectiveGap);
  }
  return out;
}

function findFocalMarriageYear(
  archive: PreparedPrintArchive,
  focalId: string,
  spouseId: string
): number | null {
  for (const evt of archive.marriageEvents) {
    const [a, b] = evt.pair;
    if ((a === focalId && b === spouseId) || (a === spouseId && b === focalId)) {
      return evt.year;
    }
  }
  return null;
}

export function renderCelestialAstrolabeSvg(
  archive: PreparedPrintArchive,
  physicalSizeLabel: string,
  theme?: PrintPaletteTheme,
  renderSpec?: AstrolabeRenderSpec
): string {
  const W = 3000;
  const H = 3000;
  const CX = 1500;
  const CY = 1500;
  const MEDALLION_R = 210;
  const INNER_ECLIPTIC_R = 1334;
  const activeTheme = theme ?? getArchivalWallPrintPaletteTheme('nocturne');
  const outWidthPx = renderSpec?.outWidthPx ?? W;
  const outHeightPx = renderSpec?.outHeightPx ?? H;
  const platePxPerInch = renderSpec?.platePxPerInch ?? 100;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      palette: activeTheme.id,
      plateNumber: 'III',
      plateTitle: 'Celestial Ahnentafel',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { branches: themedBranches, branchByKey: themedBranchByKey } = buildThemeBranchMap(
    archive.branches,
    activeTheme
  );

  const focal = archive.focalPerson as PrintPerson;
  const focalSpouse = archive.focalSpouse;
  const pivotGen = focal.generation;

  const pos = new Map<string, OrbitalNodePos>();
  const placedIds = new Set<string>();

  if (focalSpouse) {
    pos.set(focal.id, {
      x: CX - 74,
      y: CY - 24,
      r: 54,
      deg: -180,
      ring: 0,
      ringIdx: -1,
      hemisphere: 'focal',
      isFocal: true,
      labelMode: 'focal',
    });
    pos.set(focalSpouse.id, {
      x: CX + 74,
      y: CY - 24,
      r: 54,
      deg: 0,
      ring: 0,
      ringIdx: -1,
      hemisphere: 'focal',
      isFocal: true,
      labelMode: 'focal',
    });
    placedIds.add(focal.id);
    placedIds.add(focalSpouse.id);
  } else {
    pos.set(focal.id, {
      x: CX,
      y: CY - 24,
      r: 62,
      deg: -90,
      ring: 0,
      ringIdx: -1,
      hemisphere: 'focal',
      isFocal: true,
      labelMode: 'focal',
    });
    placedIds.add(focal.id);
  }

  const northByStep = new Map<number, PrintPerson[]>();
  const southByStep = new Map<number, PrintPerson[]>();
  const branchRank = new Map(archive.branches.map((b, i) => [b.key, i]));

  for (const p of archive.people) {
    if (placedIds.has(p.id)) {
      continue;
    }
    const delta = p.generation - pivotGen;
    if (delta <= 0) {
      const step = Math.abs(delta);
      const list = northByStep.get(step) ?? [];
      list.push(p);
      northByStep.set(step, list);
    } else {
      const list = southByStep.get(delta) ?? [];
      list.push(p);
      southByStep.set(delta, list);
    }
  }

  const sortRing = (list: PrintPerson[]): PrintPerson[] =>
    [...list].sort((a, b) => {
      const ba = branchRank.get(a.branchKey) as number;
      const bb = branchRank.get(b.branchKey) as number;
      if (ba !== bb) {
        return ba - bb;
      }
      return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.fullName.localeCompare(b.fullName);
    });

  const northSteps = [...northByStep.keys()].sort((a, b) => a - b);
  const southSteps = [...southByStep.keys()].sort((a, b) => a - b);

  const northRings: RingBucket[] = [];
  for (const step of northSteps) {
    const sorted = sortRing(northByStep.get(step) as PrintPerson[]);
    const estStartR = Math.min(1100, 320 + northRings.length * 145);
    northRings.push(...splitIntoRadiusWeightedRings(sorted, 208, estStartR, 145, 62, 8.8));
  }

  const southRings: RingBucket[] = [];
  for (const step of southSteps) {
    const sorted = sortRing(southByStep.get(step) as PrintPerson[]);
    const estStartR = Math.min(1100, 325 + southRings.length * 148);
    southRings.push(...splitIntoRadiusWeightedRings(sorted, 146, estStartR, 148, 66, 8.2));
  }

  const orbitalRadii = new Set<number>();

  const computeConnectedAngle = (
    p: PrintPerson,
    hemisphere: 'north' | 'south',
    fallbackDeg: number
  ): number => {
    const neighborIds = hemisphere === 'north' ? [...p.children, ...p.spouses] : [...p.parents, ...p.spouses];
    const placedAngles: number[] = [];
    for (const nid of neighborIds) {
      const npos = pos.get(nid);
      if (!npos || npos.isFocal) {
        continue;
      }
      if (hemisphere === 'north' && npos.deg <= 15) {
        placedAngles.push(npos.deg);
      } else if (hemisphere === 'south' && npos.deg >= 15 && npos.deg <= 165) {
        placedAngles.push(npos.deg);
      }
    }
    if (placedAngles.length === 0) {
      return fallbackDeg;
    }
    const avg = placedAngles.reduce((sum, a) => sum + a, 0) / placedAngles.length;
    return fallbackDeg * 0.72 + avg * 0.28;
  };

  const northOuterSparse =
    northRings.length > 0 && (northRings[northRings.length - 1] as RingBucket).members.length <= 3;
  const maxNorthR = northOuterSparse ? 1195 : 1155;
  const northRadii = computeWeightedRadii(northRings, 312, maxNorthR, 580);
  const northMaxNodeRByIdx: number[] = [];

  northRings.forEach((ring, idx) => {
    const members = ring.members;
    const n = members.length;
    const radius = northRadii[idx] as number;
    orbitalRadii.add(radius);

    const denseRing = n >= 12 || northRings.length >= 5;
    const portraitR = denseRing ? 20 : 25;
    const plainR = denseRing ? 13.5 : 16;
    let maxNodeR = plainR;
    for (const m of members) {
      if (m.portraitHref) {
        maxNodeR = portraitR;
        break;
      }
    }
    northMaxNodeRByIdx.push(maxNodeR);

    const candidateTangent = radius >= 1020 && n <= 3;
    const minGap = candidateTangent ? 16 : radius < 520 ? 11.2 : radius < 720 ? 9.4 : 8.0;
    const targetGap = candidateTangent ? 22 : n >= 14 ? 13 : 21;
    const spread = n === 1 ? 0 : Math.min(206, Math.max(26, (n - 1) * targetGap));
    const phase = n >= 4 ? (idx % 2 === 0 ? -4.0 : 4.0) : 0;
    const startDeg = -90 - spread / 2 + phase;
    const endDeg = -90 + spread / 2 + phase;

    const rawTargets = members.map((p, mIdx) => {
      const uniform = n === 1 ? -90 : startDeg + (mIdx * (endDeg - startDeg)) / (n - 1);
      return computeConnectedAngle(p, 'north', uniform);
    });
    const finalAngles = n === 1 ? [-90] : relaxMonotonicAngles(rawTargets, -193, 13, minGap);

    members.forEach((p, mIdx) => {
      const deg = finalAngles[mIdx] as number;
      const rad = deg2rad(deg);
      const useTangentSide = candidateTangent && deg >= -135 && deg <= -45;
      pos.set(p.id, {
        x: CX + radius * Math.cos(rad),
        y: CY + radius * Math.sin(rad),
        r: p.portraitHref ? portraitR : plainR,
        deg,
        ring: radius,
        ringIdx: idx,
        hemisphere: 'north',
        isFocal: false,
        labelMode: useTangentSide ? 'tangent-side' : 'radial',
      });
      placedIds.add(p.id);
    });
  });

  const southOuterSingle =
    southRings.length > 0 && (southRings[southRings.length - 1] as RingBucket).members.length === 1;
  const maxSouthR = southOuterSingle ? 1185 : 1155;
  const southRadii = computeWeightedRadii(southRings, 316, maxSouthR, 560);
  const southMaxNodeRByIdx: number[] = [];

  southRings.forEach((ring, idx) => {
    const members = ring.members;
    const n = members.length;
    const radius = southRadii[idx] as number;
    orbitalRadii.add(radius);

    const denseRing = n >= 12 || southRings.length >= 4;
    const portraitR = denseRing ? 20 : 25;
    const plainR = denseRing ? 13.5 : 16;
    let maxNodeR = plainR;
    for (const m of members) {
      if (m.portraitHref) {
        maxNodeR = portraitR;
        break;
      }
    }
    southMaxNodeRByIdx.push(maxNodeR);

    const minGap = radius < 480 ? 11.4 : radius < 680 ? 9.4 : 7.8;
    const targetGap = n >= 12 ? 12.2 : radius < 650 ? 22 : 25;
    const spread = n === 1 ? 0 : Math.min(144, Math.max(28, (n - 1) * targetGap));
    const phase = n >= 4 && southRings.length >= 3 ? (idx % 2 === 0 ? -3.4 : 3.4) : 0;
    const leftDeg = 90 + spread / 2 + phase;
    const rightDeg = 90 - spread / 2 + phase;

    const rawMirrored = members.map((p, mIdx) => {
      const uniformDeg = n === 1 ? 90 : leftDeg + (mIdx * (rightDeg - leftDeg)) / (n - 1);
      const nudgedDeg = computeConnectedAngle(p, 'south', uniformDeg);
      return 180 - nudgedDeg;
    });
    const relaxedMirrored = n === 1 ? [90] : relaxMonotonicAngles(rawMirrored, 17, 163, minGap);

    const labelMode: OrbitalNodePos['labelMode'] =
      idx === southRings.length - 1 && n === 1 ? 'tangent-bottom' : 'radial';

    members.forEach((p, mIdx) => {
      const deg = 180 - (relaxedMirrored[mIdx] as number);
      const rad = deg2rad(deg);
      pos.set(p.id, {
        x: CX + radius * Math.cos(rad),
        y: CY + radius * Math.sin(rad),
        r: p.portraitHref ? portraitR : plainR,
        deg,
        ring: radius,
        ringIdx: idx,
        hemisphere: 'south',
        isFocal: false,
        labelMode,
      });
      placedIds.add(p.id);
    });
  });

  const isDarkSky = activeTheme.dark;
  const starGold = isDarkSky ? activeTheme.goldBright : activeTheme.gold;
  const starPrimary = isDarkSky ? activeTheme.ink : activeTheme.accentSecondary;

  const stars: string[] = [];
  let seed = 18650415 + archive.people.length * 7919;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < 320; i += 1) {
    const sx = rand() * W;
    const sy = rand() * H;
    const dist = Math.hypot(sx - CX, sy - CY);
    const mag = rand();
    const isOuter = dist > 1390;
    const opScale = isDarkSky ? 1 : 0.45;
    if (isOuter && mag > 0.94) {
      const arm = 6 + rand() * 5;
      const op = (0.5 + rand() * 0.35) * opScale;
      stars.push(
        `<path d="M ${sx.toFixed(1)} ${(sy - arm).toFixed(1)} Q ${sx.toFixed(1)} ${sy.toFixed(1)} ${(sx + arm).toFixed(1)} ${sy.toFixed(1)} Q ${sx.toFixed(1)} ${sy.toFixed(1)} ${sx.toFixed(1)} ${(sy + arm).toFixed(1)} Q ${sx.toFixed(1)} ${sy.toFixed(1)} ${(sx - arm).toFixed(1)} ${sy.toFixed(1)} Q ${sx.toFixed(1)} ${sy.toFixed(1)} ${sx.toFixed(1)} ${(sy - arm).toFixed(1)} Z" fill="${starGold}" opacity="${op.toFixed(2)}" />`
      );
    } else {
      const sr = mag < 0.14 ? 1.85 : mag < 0.45 ? 1.15 : 0.75;
      const op = (isOuter ? 0.34 + rand() * 0.48 : 0.08 + rand() * 0.17) * opScale;
      const fill = mag < 0.22 ? starGold : starPrimary;
      stars.push(
        `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${sr}" fill="${fill}" opacity="${op.toFixed(2)}" />`
      );
    }
  }

  const brassMajor = isDarkSky ? activeTheme.goldBright : activeTheme.accent;
  const brassMid = isDarkSky ? activeTheme.gold : activeTheme.gold;

  const eclipticTicks: string[] = [];
  for (let d = 0; d < 360; d += 1) {
    const rad = deg2rad(d);
    const isMajor = d % 15 === 0;
    const isMid = d % 5 === 0;
    const r1 = 1344.5;
    const r2 = isMajor ? 1383.2 : isMid ? 1368 : 1355;
    const x1 = CX + r1 * Math.cos(rad);
    const y1 = CY + r1 * Math.sin(rad);
    const x2 = CX + r2 * Math.cos(rad);
    const y2 = CY + r2 * Math.sin(rad);
    eclipticTicks.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isMajor ? brassMajor : brassMid}" stroke-width="${isMajor ? 1.9 : isMid ? 1.15 : 0.7}" opacity="${isMajor ? 0.95 : isMid ? 0.72 : 0.48}" />`
    );
    if (d % 30 === 0 && d % 90 !== 0) {
      const tx = CX + 1401 * Math.cos(rad);
      const ty = CY + 1401 * Math.sin(rad);
      const labelDeg = (d + 90) % 360;
      const rot = d < 180 ? d - 90 : d + 90;
      eclipticTicks.push(
        `<text transform="translate(${tx.toFixed(1)}, ${ty.toFixed(1)}) rotate(${rot})" x="0" y="4.5" dx="1.5" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="500" fill="${brassMajor}" opacity="0.9" ${TNUM_ATTR}>${labelDeg}°</text>`
      );
    }
  }

  const meridianRays = [0, 1, 2, 4, 5, 6, 7, 8, 10, 11]
    .map((idx) => {
      const rad = deg2rad(idx * 30);
      const x1 = CX + MEDALLION_R * Math.cos(rad);
      const y1 = CY + MEDALLION_R * Math.sin(rad);
      const x2 = CX + INNER_ECLIPTIC_R * Math.cos(rad);
      const y2 = CY + INNER_ECLIPTIC_R * Math.sin(rad);
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${activeTheme.inkMuted}" stroke-width="0.65" stroke-dasharray="4,10" opacity="${isDarkSky ? 0.16 : 0.22}" />`;
    })
    .join('\n');

  const sortedOrbitalRadii = [...orbitalRadii].sort((a, b) => a - b);
  const outerOrbitalR = sortedOrbitalRadii[sortedOrbitalRadii.length - 1] ?? 0;

  const sparseCelestialCircles =
    sortedOrbitalRadii.length <= 2
      ? [380, 820, 1120]
          .filter((refR) => sortedOrbitalRadii.every((r) => Math.abs(r - refR) >= 90))
          .map(
            (refR) =>
              `<circle cx="${CX}" cy="${CY}" r="${refR}" fill="none" stroke="${activeTheme.inkMuted}" stroke-width="0.65" stroke-dasharray="2,9" opacity="0.22" />`
          )
          .join('\n')
      : '';

  const ringsSvg = sortedOrbitalRadii
    .map(
      (r) =>
        `<circle cx="${CX}" cy="${CY}" r="${r}" fill="none" stroke="${brassMid}" stroke-width="${r === outerOrbitalR ? 0.9 : 0.75}" stroke-dasharray="2.5,7.5" opacity="${r === outerOrbitalR ? 0.44 : 0.3}" />`
    )
    .join('\n');

  const sectorRays = [15, 165, -90, 90]
    .map((deg) => {
      const rad = deg2rad(deg);
      const isAxis = deg === -90 || deg === 90;
      const x1 = CX + MEDALLION_R * Math.cos(rad);
      const y1 = CY + MEDALLION_R * Math.sin(rad);
      const x2 = CX + INNER_ECLIPTIC_R * Math.cos(rad);
      const y2 = CY + INNER_ECLIPTIC_R * Math.sin(rad);
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${brassMid}" stroke-width="1.0" stroke-dasharray="6,8" opacity="${isAxis ? 0.24 : 0.34}" />`;
    })
    .join('\n');

  const medallionTicks = Array.from({ length: 24 }, (_, idx) => {
    const rad = deg2rad(idx * 15);
    const isCard = idx % 6 === 0;
    const r1 = isCard ? MEDALLION_R - 11 : MEDALLION_R - 6.5;
    const r2 = MEDALLION_R - 1.3;
    const x1 = CX + r1 * Math.cos(rad);
    const y1 = CY + r1 * Math.sin(rad);
    const x2 = CX + r2 * Math.cos(rad);
    const y2 = CY + r2 * Math.sin(rad);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${brassMajor}" stroke-width="${isCard ? 1.5 : 0.8}" opacity="${isCard ? 0.85 : 0.45}" />`;
  }).join('\n');

  const arcsSvg: string[] = [];
  for (const [parentId, childId] of archive.parentChildEdges) {
    const a = pos.get(parentId) as OrbitalNodePos;
    const b = pos.get(childId) as OrbitalNodePos;
    const parent = archive.byId.get(parentId);
    const child = archive.byId.get(childId);
    const isDirect = Boolean(parent?.isDirectLine && child?.isDirectLine);
    const isSpouseSide = Boolean(child?.isSpouseAncestor);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const qx = mx + (CX - mx) * 0.14;
    const qy = my + (CY - my) * 0.14;
    const dPath = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    if (isDirect) {
      arcsSvg.push(
        `<path d="${dPath}" fill="none" stroke="${brassMajor}" stroke-width="5.5" opacity="${isDarkSky ? 0.16 : 0.22}" />`
      );
      arcsSvg.push(`<path d="${dPath}" fill="none" stroke="${brassMid}" stroke-width="2.6" opacity="0.9" />`);
    } else {
      const stroke = isSpouseSide ? activeTheme.accentSecondary : activeTheme.inkMuted;
      arcsSvg.push(
        `<path d="${dPath}" fill="none" stroke="${stroke}" stroke-width="${isSpouseSide ? 1.5 : 1.15}" opacity="${isSpouseSide ? 0.56 : 0.34}" />`
      );
    }
  }

  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as OrbitalNodePos;
    const b = pos.get(bId) as OrbitalNodePos;
    if (a.isFocal && b.isFocal) {
      continue;
    }
    arcsSvg.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${brassMajor}" stroke-width="1.2" stroke-dasharray="3,3" opacity="0.58" />`
    );
  }

  const clipDefs: string[] = [];
  const nodesSvg: string[] = [];
  const haloFill = isDarkSky ? activeTheme.plotHalo : activeTheme.halo;
  const labelHalo = `paint-order="stroke fill" stroke="${haloFill}" stroke-width="5.2" stroke-linejoin="round"`;
  const portraitFilterAttr = activeTheme.id === 'nocturne' ? '' : ' filter="url(#astrolabePortrait)"';

  const getRadialClearancePx = (pt: OrbitalNodePos, pad: number): number => {
    if (pt.hemisphere === 'north') {
      const nextR = northRadii[pt.ringIdx + 1];
      const nextNodeR = northMaxNodeRByIdx[pt.ringIdx + 1] ?? 16;
      const outerBound = nextR !== undefined ? nextR - nextNodeR - 10 : INNER_ECLIPTIC_R - 14;
      return Math.max(58, outerBound - pt.ring - pt.r - pad);
    }
    if (pt.hemisphere === 'south') {
      const nextR = southRadii[pt.ringIdx + 1];
      const nextNodeR = southMaxNodeRByIdx[pt.ringIdx + 1] ?? 16;
      const outerBound = nextR !== undefined ? nextR - nextNodeR - 10 : INNER_ECLIPTIC_R - 14;
      return Math.max(58, outerBound - pt.ring - pt.r - pad);
    }
    return 140;
  };

  for (const p of archive.people) {
    const pt = pos.get(p.id) as OrbitalNodePos;
    const branchPal = themedBranchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof themedBranchByKey.get>
    >;
    const accent = isDarkSky ? branchPal.darkAccent : branchPal.main;

    if (pt.isFocal) {
      const rIn = pt.r - 4;
      let inner: string;
      if (p.portraitHref) {
        clipDefs.push(
          `<clipPath id="p3_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn}" /></clipPath>`
        );
        inner = `<image href="${esc(p.portraitHref)}" x="${(pt.x - rIn).toFixed(1)}" y="${(pt.y - rIn).toFixed(1)}" width="${rIn * 2}" height="${rIn * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#p3_clip_${esc(p.id)})"${portraitFilterAttr} />`;
      } else {
        inner = `<text x="${pt.x.toFixed(1)}" dx="0.4" y="${(pt.y + 8.6).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="25" font-weight="600" fill="${activeTheme.ink}" letter-spacing="0.6">${esc(initials(p.fullName))}</text>`;
      }
      nodesSvg.push(`
        <g class="astrolabe-focal" data-id="${esc(p.id)}">
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r + 4.5}" fill="none" stroke="${brassMajor}" stroke-width="1.15" stroke-dasharray="3,2.5" opacity="0.85" />
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r}" fill="${activeTheme.cardBg}" stroke="${brassMid}" stroke-width="2.6" />
          ${inner}
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn}" fill="none" stroke="${activeTheme.ink}" stroke-width="0.9" opacity="0.55" />
        </g>
      `);
      continue;
    }

    let nodeMark: string;
    if (p.portraitHref) {
      const rIn = pt.r - 3.2;
      clipDefs.push(
        `<clipPath id="p3_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn.toFixed(1)}" /></clipPath>`
      );
      nodeMark = `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${(pt.r + 2.2).toFixed(1)}" fill="none" stroke="${brassMajor}" stroke-width="0.8" opacity="0.55" />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r.toFixed(1)}" fill="${activeTheme.cardBg}" stroke="${brassMid}" stroke-width="2.1" />
        <image href="${esc(p.portraitHref)}" x="${(pt.x - rIn).toFixed(1)}" y="${(pt.y - rIn).toFixed(1)}" width="${(rIn * 2).toFixed(1)}" height="${(rIn * 2).toFixed(1)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#p3_clip_${esc(p.id)})"${portraitFilterAttr} />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn.toFixed(1)}" fill="none" stroke="${activeTheme.ink}" stroke-width="0.7" opacity="0.45" />
      `;
    } else {
      const monoSz = pt.r <= 14 ? 9.0 : 10.0;
      nodeMark = `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r.toFixed(1)}" fill="${activeTheme.cardBg}" stroke="${accent}" stroke-width="1.75" />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${(pt.r - 4.0).toFixed(1)}" fill="none" stroke="${brassMid}" stroke-width="0.7" opacity="0.7" />
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + monoSz * 0.35).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${monoSz.toFixed(1)}" font-weight="600" fill="${activeTheme.ink}">${esc(initials(p.fullName))}</text>
      `;
    }

    let labelSvg: string;
    if (pt.labelMode === 'radial') {
      const a = ((((pt.deg + 180) % 360) + 360) % 360) - 180;
      const onLeft = a > 90 || a < -90;
      const rot = onLeft ? a + 180 : a;
      const anchor = onLeft ? 'end' : 'start';
      const pad = p.portraitHref ? 10 : 8;
      const availPx = getRadialClearancePx(pt, pad);
      const baseNameSize = p.isDirectLine ? 14.0 : 13.2;
      const nameSize =
        availPx < 88
          ? 10.6
          : availPx < 112
            ? 11.6
            : availPx < 135
              ? Math.min(baseNameSize, 12.6)
              : baseNameSize;
      const dateSize = availPx < 88 ? 9.2 : availPx < 112 ? 10.0 : 11.0;
      const maxNameChars = Math.min(20, Math.max(8, Math.floor(availPx / (nameSize * 0.56))));
      const displayName = shortName(p.fullName, maxNameChars);
      const offset = onLeft ? -(pt.r + pad) : pt.r + pad;
      labelSvg = `
        <g transform="translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${rot.toFixed(2)})">
          <text x="${offset.toFixed(1)}" y="-2" text-anchor="${anchor}" font-family="${PRINT_SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="${p.isDirectLine ? 600 : 500}" fill="${p.isDirectLine ? activeTheme.ink : activeTheme.inkSecondary}" ${labelHalo}>${esc(displayName)}</text>
          <text x="${offset.toFixed(1)}" y="${(dateSize + 1.4).toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="${dateSize.toFixed(1)}" fill="${brassMajor}" opacity="0.94" ${TNUM_ATTR} ${labelHalo}>${esc(p.lifespanLabel)}</text>
        </g>
      `;
    } else if (pt.labelMode === 'tangent-bottom') {
      const displayName = shortName(p.fullName, 26);
      labelSvg = `
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + pt.r + 25).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="16.5" font-weight="600" fill="${activeTheme.ink}" ${labelHalo}>${esc(displayName)}</text>
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + pt.r + 44).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.2" fill="${brassMajor}" ${TNUM_ATTR} ${labelHalo}>${esc(p.lifespanLabel)} · GEN ${romanNumeral(p.generation)}</text>
      `;
    } else {
      const displayName = shortName(p.fullName, 22);
      const isLeft = pt.deg < -91;
      const tx = isLeft ? pt.x - pt.r - 15 : pt.x + pt.r + 15;
      const anchor = isLeft ? 'end' : 'start';
      labelSvg = `
        <text x="${tx.toFixed(1)}" y="${(pt.y - 2).toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_SERIF_FONT}" font-size="15.5" font-weight="600" fill="${activeTheme.ink}" ${labelHalo}>${esc(displayName)}</text>
        <text x="${tx.toFixed(1)}" y="${(pt.y + 14.5).toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="12.0" fill="${brassMajor}" ${TNUM_ATTR} ${labelHalo}>${esc(p.lifespanLabel)}</text>
      `;
    }

    nodesSvg.push(`
      <g class="astrolabe-node" data-id="${esc(p.id)}">
        ${nodeMark}
        ${labelSvg}
      </g>
    `);
  }

  const focalMarriageYear = focalSpouse ? findFocalMarriageYear(archive, focal.id, focalSpouse.id) : null;
  const focalHeading = focalSpouse
    ? focalMarriageYear !== null
      ? `FOCAL UNION · ${focalMarriageYear}`
      : 'FOCAL UNION'
    : 'FOCAL PIVOT';

  const singleLineFocalUnion = focalSpouse
    ? `${shortName(focal.fullName, 20)} & ${shortName(focalSpouse.fullName, 20)}`
    : shortName(focal.fullName, 28);
  const focalNeedsTwoLines = Boolean(focalSpouse && singleLineFocalUnion.length > 29);
  const focalDates = focalSpouse
    ? `${focal.lifespanLabel} · ${focalSpouse.lifespanLabel}`
    : focal.lifespanLabel;

  const focalMedallionTextSvg = focalNeedsTwoLines
    ? `
      <text x="${CX}" y="${CY + 62}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="17" font-weight="600" fill="${activeTheme.ink}">${esc(shortName(focal.fullName, 31))} &amp;</text>
      <text x="${CX}" y="${CY + 83}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="17" font-weight="600" fill="${activeTheme.ink}">${esc(shortName((focalSpouse as PrintPerson).fullName, 32))}</text>
      <text x="${CX}" y="${CY + 106}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12" fill="${brassMajor}" ${TNUM_ATTR}>${esc(focalDates)}</text>
      <text x="${CX}" y="${CY + 129}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14" fill="${activeTheme.inkMuted}">Generation ${romanNumeral(pivotGen)} Pivot</text>
    `
    : `
      <text x="${CX}" y="${CY + 72}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="19" font-weight="600" fill="${activeTheme.ink}">${esc(singleLineFocalUnion)}</text>
      <text x="${CX}" y="${CY + 98}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="${brassMajor}" ${TNUM_ATTR}>${esc(focalDates)}</text>
      <text x="${CX}" y="${CY + 124}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="${activeTheme.inkMuted}">Generation ${romanNumeral(pivotGen)} Pivot</text>
    `;

  const titleLines = wrapArchiveTitle(archive.title, 24);
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="0" y="${184 + idx * 27}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="21" fill="${activeTheme.inkSecondary}">${esc(line)}</text>`
    )
    .join('\n      ');
  const yearSpanY = 184 + titleLines.length * 27 + 6;
  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);

  const keyRows = themedBranches.slice(0, 4).map((b, idx) => {
    const y = 74 + idx * 34;
    const strokeColor = idx === 0 ? brassMid : isDarkSky ? b.darkAccent : b.main;
    return `
      <line x1="0" y1="${y - 5}" x2="36" y2="${y - 5}" stroke="${strokeColor}" stroke-width="${idx === 0 ? 2.8 : 1.8}" />
      <circle cx="18" cy="${y - 5}" r="3.2" fill="${activeTheme.sheetBg}" stroke="${strokeColor}" stroke-width="1.4" />
      <text x="48" y="${y}" font-family="${PRINT_SERIF_FONT}" font-size="16" fill="${activeTheme.ink}">${esc(shortName(b.label, 28))}</text>
    `;
  });

  // Dynamic 1:1 physical print scale bar (accurate on every output size)
  const scaleInches = Math.max(1, Math.min(3, Math.floor(306 / platePxPerInch)));
  const barTotalW = scaleInches * platePxPerInch;
  const scaleSegments: string[] = [];
  for (let i = 0; i < scaleInches; i += 1) {
    const sx = i * platePxPerInch;
    if (i % 2 === 0) {
      scaleSegments.push(
        `<rect x="${sx.toFixed(1)}" y="0" width="${platePxPerInch.toFixed(1)}" height="7" fill="${brassMid}" />`
      );
    } else {
      scaleSegments.push(
        `<rect x="${sx.toFixed(1)}" y="0.6" width="${platePxPerInch.toFixed(1)}" height="5.8" fill="none" stroke="${brassMid}" stroke-width="1.2" />`
      );
    }
  }
  for (let i = 0; i <= scaleInches; i += 1) {
    const tx = i * platePxPerInch;
    const anchor = i === 0 ? 'start' : i === scaleInches ? 'end' : 'middle';
    const lbl = i === scaleInches ? `${i}" AT 1:1` : `${i}"`;
    scaleSegments.push(
      `<line x1="${tx.toFixed(1)}" y1="7" x2="${tx.toFixed(1)}" y2="10.5" stroke="${brassMid}" stroke-width="1" />`,
      `<text x="${tx.toFixed(1)}" y="22.5" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="11" fill="${brassMajor}" ${TNUM_ATTR}>${lbl}</text>`
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <radialGradient id="indigoSky" cx="50%" cy="50%" r="72%">
        <stop offset="0%" stop-color="${activeTheme.skyStops[0]}" />
        <stop offset="38%" stop-color="${activeTheme.skyStops[1]}" />
        <stop offset="74%" stop-color="${activeTheme.skyStops[2]}" />
        <stop offset="100%" stop-color="${activeTheme.skyStops[3]}" />
      </radialGradient>
      <radialGradient id="sunCore" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${brassMajor}" stop-opacity="0.24" />
        <stop offset="52%" stop-color="${brassMid}" stop-opacity="0.09" />
        <stop offset="100%" stop-color="${brassMid}" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="medallionBg" cx="50%" cy="42%" r="60%">
        <stop offset="0%" stop-color="${activeTheme.medallionStops[0]}" />
        <stop offset="100%" stop-color="${activeTheme.medallionStops[1]}" />
      </radialGradient>
      ${
        activeTheme.id !== 'nocturne'
          ? `<filter id="astrolabePortrait"><feColorMatrix type="matrix" values="${activeTheme.portraitFilterMatrix}" /></filter>`
          : ''
      }
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="url(#indigoSky)" />
    <g id="starfield">${stars.join('\n')}</g>

    <rect x="38" y="38" width="${W - 76}" height="${H - 76}" fill="none" stroke="${brassMid}" stroke-width="2.2" opacity="0.88" />
    <rect x="50" y="50" width="${W - 100}" height="${H - 100}" fill="none" stroke="${brassMajor}" stroke-width="0.75" opacity="0.4" />

    <circle cx="${CX}" cy="${CY}" r="280" fill="url(#sunCore)" />

    <g id="ecliptic-ticks">${eclipticTicks.join('\n')}</g>
    <circle cx="${CX}" cy="${CY}" r="1418" fill="none" stroke="${brassMid}" stroke-width="1.2" opacity="0.48" />
    <circle cx="${CX}" cy="${CY}" r="1384" fill="none" stroke="${brassMid}" stroke-width="2.0" opacity="0.88" />
    <circle cx="${CX}" cy="${CY}" r="1344" fill="none" stroke="${brassMid}" stroke-width="1.4" opacity="0.78" />
    <circle cx="${CX}" cy="${CY}" r="${INNER_ECLIPTIC_R}" fill="none" stroke="${brassMajor}" stroke-width="0.6" opacity="0.35" />

    <g id="cardinal-cartouches">
      <polygon points="${CX - 188},66 ${CX - 183},61 ${CX - 178},66 ${CX - 183},71" fill="${brassMid}" opacity="0.88" />
      <text x="${CX + 2}" y="71" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="${brassMajor}" letter-spacing="4">NORTH · ANCESTRAL ROOTS</text>
      <polygon points="${CX + 178},66 ${CX + 183},61 ${CX + 188},66 ${CX + 183},71" fill="${brassMid}" opacity="0.88" />

      <polygon points="${CX - 154},${H - 66} ${CX - 149},${H - 71} ${CX - 144},${H - 66} ${CX - 149},${H - 61}" fill="${brassMid}" opacity="0.88" />
      <text x="${CX + 2}" y="${H - 61}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="${brassMajor}" letter-spacing="4">SOUTH · DESCENDANTS</text>
      <polygon points="${CX + 144},${H - 66} ${CX + 149},${H - 71} ${CX + 154},${H - 66} ${CX + 149},${H - 61}" fill="${brassMid}" opacity="0.88" />

      <text x="71" y="${CY}" dx="2" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="${brassMajor}" letter-spacing="4" transform="rotate(-90, 71, ${CY})">WEST</text>
      <text x="${W - 71}" y="${CY}" dx="2" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="${brassMajor}" letter-spacing="4" transform="rotate(90, ${W - 71}, ${CY})">EAST</text>
    </g>

    <g id="meridian-rays">${meridianRays}</g>
    <g id="orbital-rings">
      ${sparseCelestialCircles}
      ${ringsSvg}
    </g>
    <g id="sector-rays">${sectorRays}</g>
    <g id="kinship-arcs">${arcsSvg.join('\n')}</g>

    <g id="focal-medallion">
      <circle cx="${CX}" cy="${CY}" r="${MEDALLION_R + 12}" fill="none" stroke="${brassMajor}" stroke-width="0.9" stroke-dasharray="4,5" opacity="0.45" />
      <circle cx="${CX}" cy="${CY}" r="${MEDALLION_R}" fill="url(#medallionBg)" fill-opacity="0.94" stroke="${brassMid}" stroke-width="2.6" />
      <circle cx="${CX}" cy="${CY}" r="${MEDALLION_R - 11}" fill="none" stroke="${brassMajor}" stroke-width="0.7" opacity="0.5" />
      ${medallionTicks}
      ${
        focalSpouse
          ? `<line x1="${CX - 20}" y1="${CY - 24}" x2="${CX + 20}" y2="${CY - 24}" stroke="${brassMid}" stroke-width="2.2" />
             <polygon points="${CX},${CY - 30.5} ${CX + 6.5},${CY - 24} ${CX},${CY - 17.5} ${CX - 6.5},${CY - 24}" fill="${activeTheme.cardBg}" stroke="${brassMajor}" stroke-width="1.5" />`
          : ''
      }
      <text x="${CX}" y="${CY - 118}" dx="1.4" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="${brassMajor}" letter-spacing="2.8" ${TNUM_ATTR}>${esc(focalHeading)}</text>
      ${focalMedallionTextSvg}
    </g>

    <g id="nodes">${nodesSvg.join('\n')}</g>

    <g id="cartouche-tl" transform="translate(88, 92)">
      <text x="0" y="24" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="500" fill="${brassMid}" letter-spacing="3.2">KINLOOM PLATE III</text>
      <text x="0" y="76" font-family="${PRINT_SERIF_FONT}" font-size="48" font-weight="600" fill="${activeTheme.ink}">Celestial</text>
      <text x="0" y="134" font-family="${PRINT_SERIF_FONT}" font-size="48" font-weight="600" fill="${activeTheme.ink}">Ahnentafel</text>
      <line x1="0" y1="154" x2="268" y2="154" stroke="${brassMid}" stroke-width="1.2" />
      ${titleSvg}
      <text x="0" y="${yearSpanY}" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="${activeTheme.inkMuted}" letter-spacing="1.2" ${TNUM_ATTR}>${esc(yearSpan.toUpperCase())}</text>
    </g>

    <g id="cartouche-tr" transform="translate(2912, 92)">
      <text x="0" y="24" dx="3.2" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="500" fill="${brassMid}" letter-spacing="3.2">ARCHIVE CATALOG</text>
      <text x="0" y="64" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-size="28" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${archive.stats.peopleCount} Documented ${archive.stats.peopleCount === 1 ? 'Life' : 'Lives'}</text>
      <line x1="-268" y1="84" x2="0" y2="84" stroke="${brassMid}" stroke-width="1.2" />
      <text x="0" y="114" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${archive.stats.generationsCount} ${archive.stats.generationsCount === 1 ? 'GENERATION' : 'GENERATIONS'} · ${archive.stats.placesCount} ${archive.stats.placesCount === 1 ? 'PLACE' : 'PLACES'}</text>
      <text x="0" y="138" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'PORTRAIT CAMEO' : 'PORTRAIT CAMEOS'}</text>
      ${archive.stats.redactedCount > 0 ? `<text x="0" y="162" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${archive.stats.redactedCount} LIVING RECORD${archive.stats.redactedCount === 1 ? '' : 'S'} REDACTED</text>` : ''}
      <text x="0" y="196" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="15.5" fill="${activeTheme.inkMuted}">After eighteenth-century German Ahnentafeln</text>
      <text x="0" y="218" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="15.5" fill="${activeTheme.inkMuted}">&amp; Cellarius Celestial Atlases</text>
    </g>

    <g id="cartouche-bl" transform="translate(88, 2670)">
      <text x="0" y="24" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${brassMid}" letter-spacing="2.8">ORBITAL KEY</text>
      <line x1="0" y1="40" x2="316" y2="40" stroke="${brassMid}" stroke-width="1.1" />
      ${keyRows.join('\n')}
      <text x="0" y="220" font-family="${PRINT_MONO_FONT}" font-size="12" fill="${activeTheme.inkMuted}">NORTH ARC: ANCESTORS · SOUTH ARC: DESCENDANTS</text>
    </g>

    <g id="cartouche-br" transform="translate(2912, 2670)">
      <text x="0" y="24" dx="2.8" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${brassMid}" letter-spacing="2.8">PRINT SPECIFICATION</text>
      <line x1="-316" y1="40" x2="0" y2="40" stroke="${brassMid}" stroke-width="1.1" />
      <text x="0" y="72" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-size="20" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${esc(physicalSizeLabel)}</text>
      <text x="0" y="98" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>VECTOR ARCHIVAL EDITION · ${outWidthPx} × ${outHeightPx} PX</text>
      <g transform="translate(${(-barTotalW).toFixed(1)}, 122)">
        ${scaleSegments.join('\n')}
      </g>
      ${renderBuiltWithKinloomBadge({ x: -142, y: 182, palette: activeTheme.id, scale: 1.5 })}
    </g>
  </svg>`;
}
