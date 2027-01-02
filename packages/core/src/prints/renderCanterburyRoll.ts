import { fastLocaleCompare } from '../fastCompare.js';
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
  typographicQuotes,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintMilestoneEvent, PrintPerson } from './types.js';

interface NodePlacement {
  readonly id: string;
  readonly person: PrintPerson;
  x: number;
  readonly y: number;
  readonly r: number;
  readonly isFocal: boolean;
  readonly generation: number;
  readonly subTier: number;
  pillBottom: number;
}

interface SpouseCluster {
  members: PrintPerson[];
  readonly primaryBranchOrder: number;
  readonly earliestBirth: number;
}

const ROLL_LEFT = 442;
const ROLL_RIGHT = 1958;
const ROLL_WIDTH = ROLL_RIGHT - ROLL_LEFT;
const ROLL_CENTER = (ROLL_LEFT + ROLL_RIGHT) / 2;
const MAX_NODES_PER_SUBTIER = 11;

const ABBREV_PERIOD_RE =
  /\b(?:St|Jr|Sr|Dr|Capt|Col|Gen|Gov|Rev|Hon|Mr|Mrs|Ms|Co|Mass|Ky|Ill|Va|Pa|Vt|Ind|Jan|Feb|Mar|Apr|Aug|Sept|Oct|Nov|Dec)\.$/i;
const DANGLING_STOPWORD_RE =
  /\s+(?:on|in|at|to|of|by|for|with|from|into|under|before|after|between|during|through|and|or|the|a|an)$/i;

/**
 * Compute a symmetric branch display order that places the primary (index 0)
 * lineage near the visual center, flanked symmetrically by allied branches.
 */
function buildSymmetricBranchRank(archive: PreparedPrintArchive): Map<string, number> {
  const keys = archive.branches.map((b) => b.key);
  if (keys.length <= 2) {
    return new Map(keys.map((k, i) => [k, i]));
  }
  const left: string[] = [];
  const right: string[] = [];
  for (let i = 1; i < keys.length; i += 1) {
    const k = keys[i] as string;
    if (i % 2 === 1) {
      left.unshift(k);
    } else {
      right.push(k);
    }
  }
  const ordered = [...left, keys[0] as string, ...right];
  return new Map(ordered.map((k, i) => [k, i]));
}

function compareByBranchBirthName(
  a: PrintPerson,
  b: PrintPerson,
  branchRank: ReadonlyMap<string, number>
): number {
  const ba = branchRank.get(a.branchKey) as number;
  const bb = branchRank.get(b.branchKey) as number;
  if (ba !== bb) {
    return ba - bb;
  }
  return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || fastLocaleCompare(a.fullName, b.fullName);
}

/**
 * Group same-generation spouses into contiguous family clusters so married
 * couples sit side-by-side on the exact same horizontal generation line.
 * When a person has multiple spouses in the same generation, place that hub
 * person in the center between their spouses so both marriage clasps are short.
 */
function buildSpouseClusters(
  members: readonly PrintPerson[],
  byId: ReadonlyMap<string, PrintPerson>,
  branchRank: ReadonlyMap<string, number>
): SpouseCluster[] {
  const memberSet = new Set(members.map((m) => m.id));
  const visited = new Set<string>();
  const clusters: SpouseCluster[] = [];

  const sortedSeed = [...members].sort((a, b) => compareByBranchBirthName(a, b, branchRank));

  for (const seed of sortedSeed) {
    if (visited.has(seed.id)) {
      continue;
    }
    const compIds: string[] = [];
    const queue: string[] = [seed.id];
    visited.add(seed.id);
    let head = 0;
    while (head < queue.length) {
      const curId = queue[head] as string;
      head += 1;
      compIds.push(curId);
      const cur = byId.get(curId) as PrintPerson;
      for (const spId of cur.spouses) {
        if (memberSet.has(spId) && !visited.has(spId)) {
          visited.add(spId);
          queue.push(spId);
        }
      }
    }

    const compPeople = compIds.map((id) => byId.get(id) as PrintPerson);
    let orderedMembers: PrintPerson[];
    if (compPeople.length <= 2) {
      orderedMembers = [...compPeople].sort((a, b) => compareByBranchBirthName(a, b, branchRank));
    } else {
      const compSet = new Set(compIds);
      const degree = (p: PrintPerson): number => p.spouses.filter((s) => compSet.has(s)).length;
      const byDeg = [...compPeople].sort(
        (a, b) => degree(b) - degree(a) || (a.birthYear ?? 9999) - (b.birthYear ?? 9999)
      );
      const hub = byDeg[0] as PrintPerson;
      const others = byDeg.slice(1).sort((a, b) => compareByBranchBirthName(a, b, branchRank));
      const half = Math.ceil(others.length / 2);
      orderedMembers = [...others.slice(0, half), hub, ...others.slice(half)];
    }

    const primaryBranchOrder = Math.min(...orderedMembers.map((m) => branchRank.get(m.branchKey) as number));
    const earliestBirth = Math.min(...orderedMembers.map((m) => m.birthYear ?? 9999));
    clusters.push({ members: orderedMembers, primaryBranchOrder, earliestBirth });
  }

  clusters.sort(
    (a, b) =>
      a.primaryBranchOrder - b.primaryBranchOrder ||
      a.earliestBirth - b.earliestBirth ||
      fastLocaleCompare((a.members[0] as PrintPerson).fullName, (b.members[0] as PrintPerson).fullName)
  );
  return clusters;
}

function avgOrderOf(ids: readonly string[], xOrder: ReadonlyMap<string, number>): number | null {
  let sum = 0;
  let count = 0;
  for (const id of ids) {
    const val = xOrder.get(id);
    if (val !== undefined) {
      sum += val;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

function personBarycenter(
  p: PrintPerson,
  primary: 'parents' | 'children',
  xOrder: ReadonlyMap<string, number>
): number | null {
  const first = primary === 'parents' ? avgOrderOf(p.parents, xOrder) : avgOrderOf(p.children, xOrder);
  if (first !== null) {
    return first;
  }
  return primary === 'parents' ? avgOrderOf(p.children, xOrder) : avgOrderOf(p.parents, xOrder);
}

/**
 * Multi-pass barycenter ordering across all generations.
 * Keeps spouses grouped in contiguous clusters, flips internal couple order
 * when doing so eliminates parent/child edge crossings, and minimizes crossings.
 */
function computeBarycenterGenerationOrder(
  archive: PreparedPrintArchive,
  gens: number
): Map<number, SpouseCluster[]> {
  const branchRank = buildSymmetricBranchRank(archive);
  const clustersByGen = new Map<number, SpouseCluster[]>();
  const xOrder = new Map<string, number>();

  const updateRowOrderValues = (g: number): void => {
    const clusters = clustersByGen.get(g) as SpouseCluster[];
    const flat = clusters.flatMap((c) => c.members);
    const n = flat.length;
    flat.forEach((p, idx) => {
      xOrder.set(p.id, n <= 1 ? 0.5 : idx / (n - 1));
    });
  };

  for (let g = 1; g <= gens; g += 1) {
    const members = archive.people.filter((p) => p.generation === g);
    clustersByGen.set(g, buildSpouseClusters(members, archive.byId, branchRank));
    updateRowOrderValues(g);
  }

  const sweepGeneration = (g: number, primary: 'parents' | 'children'): void => {
    const clusters = clustersByGen.get(g) as SpouseCluster[];
    if (clusters.length === 0) {
      return;
    }

    for (const cluster of clusters) {
      if (cluster.members.length >= 2) {
        const first = cluster.members[0] as PrintPerson;
        const last = cluster.members[cluster.members.length - 1] as PrintPerson;
        const leftPull = personBarycenter(first, primary, xOrder);
        const rightPull = personBarycenter(last, primary, xOrder);
        if (leftPull !== null && rightPull !== null && leftPull > rightPull + 0.01) {
          cluster.members = [...cluster.members].reverse();
        }
      }
    }

    const scored = clusters.map((cluster, origIdx) => {
      const pulls: number[] = [];
      for (const m of cluster.members) {
        const b = personBarycenter(m, primary, xOrder);
        if (b !== null) {
          pulls.push(b);
        }
      }
      const fallback = avgOrderOf(
        cluster.members.map((m) => m.id),
        xOrder
      ) as number;
      const bary = pulls.length > 0 ? pulls.reduce((s, v) => s + v, 0) / pulls.length : fallback;
      return { cluster, bary, origIdx };
    });

    scored.sort((a, b) => a.bary - b.bary || a.origIdx - b.origIdx);
    clustersByGen.set(
      g,
      scored.map((s) => s.cluster)
    );
    updateRowOrderValues(g);
  };

  for (let pass = 0; pass < 6; pass += 1) {
    for (let g = 2; g <= gens; g += 1) {
      sweepGeneration(g, 'parents');
    }
    for (let g = gens - 1; g >= 1; g -= 1) {
      sweepGeneration(g, 'children');
    }
  }

  return clustersByGen;
}

/**
 * Splits an overcrowded generation (>11 people) into 2–3 balanced horizontal
 * sub-tiers while keeping every married SpouseCluster intact on the same line
 * and anchoring any focal cluster onto sub-tier 0 (the primary GEN ruler line).
 */
function partitionClustersIntoSubTiers(clusters: readonly SpouseCluster[]): PrintPerson[][] {
  const totalPeople = clusters.reduce((sum, c) => sum + c.members.length, 0);
  if (totalPeople <= MAX_NODES_PER_SUBTIER || clusters.length <= 1) {
    return [clusters.flatMap((c) => c.members)];
  }
  const tierCount = Math.min(clusters.length, Math.ceil(totalPeople / MAX_NODES_PER_SUBTIER));
  const tiers: PrintPerson[][] = Array.from({ length: tierCount }, () => []);

  const focalClusterIdx = clusters.findIndex((c) => c.members.some((m) => m.isFocal || m.isFocalSpouse));
  const phase = focalClusterIdx >= 0 ? focalClusterIdx % tierCount : 0;

  clusters.forEach((cluster, idx) => {
    const t = (idx - phase + tierCount * 4) % tierCount;
    (tiers[t] as PrintPerson[]).push(...cluster.members);
  });

  return tiers.filter((t) => t.length > 0);
}

function computeNodeRadius(person: PrintPerson, subRowSize: number, multiTierArchive: boolean): number {
  const isFocal = person.isFocal || person.isFocalSpouse;
  if (isFocal) {
    if (multiTierArchive) {
      return subRowSize >= 9 ? 38 : 44;
    }
    return subRowSize >= 10 ? 44 : 52;
  }
  if (subRowSize <= 3) {
    return multiTierArchive ? 34 : 40;
  }
  if (subRowSize <= 7) {
    return multiTierArchive ? (person.portraitHref ? 33 : 30) : person.portraitHref ? 38 : 35;
  }
  if (subRowSize <= 11) {
    return multiTierArchive ? (person.portraitHref ? 30 : 28) : person.portraitHref ? 35 : 33;
  }
  return Math.max(24, Math.floor((ROLL_WIDTH / subRowSize) * 0.28));
}

function areSameGenSpouses(a: PrintPerson, b: PrintPerson): boolean {
  return a.spouses.includes(b.id);
}

/**
 * Project desired X coordinates onto non-overlapping positions within
 * [minX, maxX] while honoring exact pairwise minimum distances and keeping
 * the row balanced rather than drifting toward one wall.
 */
function projectNonOverlappingX(
  targets: readonly number[],
  radii: readonly number[],
  minGaps: readonly number[]
): number[] {
  const n = targets.length;
  const firstR = radii[0] as number;
  const lastR = radii[n - 1] as number;
  const minX = ROLL_LEFT + firstR + 6;
  const maxX = ROLL_RIGHT - lastR - 6;

  if (n === 1) {
    return [Math.max(minX, Math.min(maxX, targets[0] as number))];
  }

  const totalMinSpan = minGaps.reduce((s, g) => s + g, 0);
  const availSpan = maxX - minX;
  const scale = totalMinSpan > availSpan ? availSpan / totalMinSpan : 1;
  const gaps = minGaps.map((g) => g * scale);

  const ltr = [...targets];
  ltr[0] = Math.max(minX, Math.min(maxX, ltr[0] as number));
  for (let i = 1; i < n; i += 1) {
    const req = (ltr[i - 1] as number) + (gaps[i - 1] as number);
    ltr[i] = Math.max(req, ltr[i] as number);
  }
  if ((ltr[n - 1] as number) > maxX) {
    ltr[n - 1] = maxX;
    for (let i = n - 2; i >= 0; i -= 1) {
      const lim = (ltr[i + 1] as number) - (gaps[i] as number);
      if ((ltr[i] as number) > lim) {
        ltr[i] = lim;
      }
    }
  }

  const rtl = [...targets];
  rtl[n - 1] = Math.max(minX, Math.min(maxX, rtl[n - 1] as number));
  for (let i = n - 2; i >= 0; i -= 1) {
    const lim = (rtl[i + 1] as number) - (gaps[i] as number);
    rtl[i] = Math.min(lim, rtl[i] as number);
  }
  if ((rtl[0] as number) < minX) {
    rtl[0] = minX;
    for (let i = 1; i < n; i += 1) {
      const req = (rtl[i - 1] as number) + (gaps[i - 1] as number);
      if ((rtl[i] as number) < req) {
        rtl[i] = req;
      }
    }
  }

  return ltr.map((v, i) => (v + (rtl[i] as number)) / 2);
}

/**
 * Compute parent-centered, symmetric horizontal X positions for all generations
 * and sub-tiers.
 */
function layoutGenerations(
  archive: PreparedPrintArchive,
  gens: number,
  rawTopY: number,
  rawBottomY: number
): {
  readonly pos: Map<string, NodePlacement>;
  readonly genBaseY: Map<number, number>;
  readonly genEarliestYear: Map<number, string>;
  readonly subTiersByGen: Map<number, PrintPerson[][]>;
  readonly effectiveTopY: number;
  readonly effectiveBottomY: number;
} {
  const clustersByGen = computeBarycenterGenerationOrder(archive, gens);
  const subTiersByGen = new Map<number, PrintPerson[][]>();
  let totalIntraSteps = 0;
  for (let g = 1; g <= gens; g += 1) {
    const tiers = partitionClustersIntoSubTiers(clustersByGen.get(g) as SpouseCluster[]);
    subTiersByGen.set(g, tiers);
    totalIntraSteps += Math.max(0, tiers.length - 1);
  }

  const multiTierArchive = totalIntraSteps > 0;
  const interGenSteps = Math.max(0, gens - 1);
  const fullSpan = rawBottomY - rawTopY;

  const maxSpan = !multiTierArchive && interGenSteps > 0 ? Math.min(fullSpan, interGenSteps * 680) : fullSpan;
  const midScrollY = (rawTopY + rawBottomY) / 2;
  const effectiveTopY = interGenSteps === 0 ? midScrollY : midScrollY - maxSpan / 2;
  const effectiveBottomY = interGenSteps === 0 ? midScrollY : midScrollY + maxSpan / 2;

  const intraWeight = 1.04;
  const interWeight = multiTierArchive ? 1.44 : 1.0;
  const totalWeight = totalIntraSteps * intraWeight + interGenSteps * interWeight;
  const unitY = totalWeight > 0 ? (effectiveBottomY - effectiveTopY) / totalWeight : 0;
  const subTierStep = unitY * intraWeight;
  const interGenGap = unitY * interWeight;

  const genBaseY = new Map<number, number>();
  const genEarliestYear = new Map<number, string>();
  const pos = new Map<string, NodePlacement>();

  const computeRowGaps = (row: readonly PrintPerson[], radii: readonly number[]): number[] => {
    const n = row.length;
    const gaps: number[] = [];
    for (let i = 0; i < n - 1; i += 1) {
      const a = row[i] as PrintPerson;
      const b = row[i + 1] as PrintPerson;
      const rA = radii[i] as number;
      const rB = radii[i + 1] as number;
      const married = areSameGenSpouses(a, b);
      const pad = married
        ? n >= 10
          ? 44
          : n >= 8
            ? 54
            : 70
        : n >= 10
          ? 56
          : n >= 8
            ? 72
            : n <= 3
              ? 160
              : 100;
      gaps.push(rA + rB + pad);
    }
    return gaps;
  };

  let cursorY = effectiveTopY;
  for (let g = 1; g <= gens; g += 1) {
    const tiers = subTiersByGen.get(g) as PrintPerson[][];
    const allGenPeople = tiers.flat();
    genBaseY.set(g, cursorY);

    const births = allGenPeople.map((p) => p.birthYear).filter((y): y is number => y !== null);
    genEarliestYear.set(g, births.length > 0 ? String(Math.min(...births)) : `GEN ${romanNumeral(g)}`);

    tiers.forEach((row, tIdx) => {
      const tierY = cursorY + tIdx * subTierStep;
      const n = row.length;
      if (n === 0) {
        return;
      }

      const radii = row.map((p) => computeNodeRadius(p, n, multiTierArchive));
      const minGaps = computeRowGaps(row, radii);

      const maxAvailSpan = ROLL_WIDTH - (radii[0] as number) - (radii[n - 1] as number) - 16;
      const defaultSpan =
        tiers.length > 1 && n >= 4
          ? maxAvailSpan * 0.94
          : Math.min(maxAvailSpan, minGaps.reduce((s, gap) => s + gap, 0) * (n <= 4 ? 1.15 : 1.05));
      const defaultStart = ROLL_CENTER - defaultSpan / 2;
      const defaultTargets = row.map((_, idx) =>
        n === 1 ? ROLL_CENTER : defaultStart + (idx * defaultSpan) / (n - 1)
      );

      const rawTargets: (number | null)[] = row.map((p) => {
        const parentXs = p.parents.map((pid) => pos.get(pid)?.x).filter((x): x is number => x !== undefined);
        return parentXs.length > 0 ? parentXs.reduce((s, v) => s + v, 0) / parentXs.length : null;
      });

      for (let i = 0; i < n; i += 1) {
        if (rawTargets[i] !== null) {
          continue;
        }
        const cur = row[i] as PrintPerson;
        if (i > 0 && rawTargets[i - 1] !== null && areSameGenSpouses(cur, row[i - 1] as PrintPerson)) {
          rawTargets[i] = (rawTargets[i - 1] as number) + (minGaps[i - 1] as number);
        } else if (
          i < n - 1 &&
          rawTargets[i + 1] !== null &&
          areSameGenSpouses(cur, row[i + 1] as PrintPerson)
        ) {
          rawTargets[i] = (rawTargets[i + 1] as number) - (minGaps[i] as number);
        }
      }

      const targets = rawTargets.map((t, i) => t ?? (defaultTargets[i] as number));
      let i = 0;
      while (i < n) {
        let j = i;
        while (j + 1 < n && Math.abs((targets[j + 1] as number) - (targets[i] as number)) < 1) {
          j += 1;
        }
        if (j > i) {
          const center = targets[i] as number;
          let groupSpan = 0;
          for (let k = i; k < j; k += 1) {
            groupSpan += minGaps[k] as number;
          }
          let cursor = center - groupSpan / 2;
          for (let k = i; k <= j; k += 1) {
            targets[k] = cursor;
            if (k < j) {
              cursor += minGaps[k] as number;
            }
          }
        }
        i = j + 1;
      }

      const xs = projectNonOverlappingX(targets, radii, minGaps);
      row.forEach((p, idx) => {
        const r = radii[idx] as number;
        pos.set(p.id, {
          id: p.id,
          person: p,
          x: xs[idx] as number,
          y: tierY,
          r,
          isFocal: p.isFocal || p.isFocalSpouse,
          generation: g,
          subTier: tIdx,
          pillBottom: tierY + r + 48,
        });
      });
    });

    cursorY += Math.max(0, tiers.length - 1) * subTierStep + interGenGap;
  }

  for (let g = gens - 1; g >= 1; g -= 1) {
    const tiers = subTiersByGen.get(g) as PrintPerson[][];
    for (const row of tiers) {
      const n = row.length;
      if (n === 0 || n >= 9) {
        continue;
      }
      const radii = row.map((p) => (pos.get(p.id) as NodePlacement).r);
      const minGaps = computeRowGaps(row, radii);
      const refinedTargets = row.map((p) => {
        const curX = (pos.get(p.id) as NodePlacement).x;
        const childXs = p.children.map((cid) => pos.get(cid)?.x).filter((x): x is number => x !== undefined);
        const parentXs = p.parents.map((pid) => pos.get(pid)?.x).filter((x): x is number => x !== undefined);
        if (childXs.length > 0 && parentXs.length > 0) {
          const cAvg = childXs.reduce((s, v) => s + v, 0) / childXs.length;
          const pAvg = parentXs.reduce((s, v) => s + v, 0) / parentXs.length;
          return pAvg * 0.55 + cAvg * 0.45;
        }
        if (childXs.length > 0) {
          return childXs.reduce((s, v) => s + v, 0) / childXs.length;
        }
        return curX;
      });

      for (let i = 0; i < n - 1; i += 1) {
        if (areSameGenSpouses(row[i] as PrintPerson, row[i + 1] as PrintPerson)) {
          const mid = ((refinedTargets[i] as number) + (refinedTargets[i + 1] as number)) / 2;
          const halfGap = (minGaps[i] as number) / 2;
          refinedTargets[i] = mid - halfGap;
          refinedTargets[i + 1] = mid + halfGap;
        }
      }

      const xs = projectNonOverlappingX(refinedTargets, radii, minGaps);
      row.forEach((p, idx) => {
        const node = pos.get(p.id) as NodePlacement;
        node.x = xs[idx] as number;
      });
    }
  }

  return { pos, genBaseY, genEarliestYear, subTiersByGen, effectiveTopY, effectiveBottomY };
}

/**
 * Split a person's display name into 1 or 2 crisp balanced lines so names never
 * collide horizontally in dense generations and never truncate prematurely.
 */
function formatPersonNameLines(fullName: string, maxPillWidth: number, fontSize: number): string[] {
  const charW = fontSize * 0.52;
  const maxCharsPerLine = Math.max(9, Math.floor((maxPillWidth - 16) / charW));
  const trimmed = typographicQuotes(fullName.trim());

  if (trimmed.length <= maxCharsPerLine) {
    return [trimmed];
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    let bestSplit = 1;
    let bestScore = Infinity;
    for (let i = 1; i < words.length; i += 1) {
      const l1 = words.slice(0, i).join(' ');
      const l2 = words.slice(i).join(' ');
      const score = Math.max(l1.length, l2.length) + Math.abs(l1.length - l2.length) * 0.25;
      if (score < bestScore) {
        bestScore = score;
        bestSplit = i;
      }
    }
    const line1 = words.slice(0, bestSplit).join(' ');
    const line2 = words.slice(bestSplit).join(' ');
    return [shortName(line1, maxCharsPerLine + 1), shortName(line2, maxCharsPerLine + 1)];
  }

  return [shortName(trimmed, maxCharsPerLine)];
}

/**
 * Word-wrap scholarly marginalia text cleanly across up to maxLines lines.
 * Never chops mid-word, strips trailing dangling prepositions on overflow, and
 * never appends a four-dot ellipsis after abbreviations (e.g. "Jr." -> "Jr…").
 */
function wrapChronicleLines(text: string, maxChars: number, maxLines: number): string[] {
  const strippedMd = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)_([^_]+)_(?=\s|[.,;:!?]|$)/g, '$1$2')
    .replace(/\*/g, '');
  const cleanText = typographicQuotes(strippedMd.replace(/\s+/g, ' ').trim());
  const words = cleanText.split(' ');
  const lines: string[] = [];
  let current = words[0] as string;

  for (let i = 1; i < words.length; i += 1) {
    const w = words[i] as string;
    if (`${current} ${w}`.length <= maxChars) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      current = w;
      if (lines.length === maxLines) {
        const lastWords = (lines[maxLines - 1] as string).split(' ');
        while (lastWords.length > 1 && `${lastWords.join(' ')}…`.length > maxChars + 1) {
          lastWords.pop();
        }
        let candidate = lastWords
          .join(' ')
          .replace(/[,;:\-–—]+$/, '')
          .trimEnd();
        const endsCleanSentence = /[.!?]$/.test(candidate) && !ABBREV_PERIOD_RE.test(candidate);
        if (endsCleanSentence) {
          lines[maxLines - 1] = candidate;
        } else {
          if (lastWords.length > 2) {
            candidate = candidate.replace(DANGLING_STOPWORD_RE, '').trimEnd();
          }
          candidate = candidate.replace(/[,;:\-–—.]+$/, '').trimEnd();
          lines[maxLines - 1] = `${candidate}…`;
        }
        return lines;
      }
    }
  }
  lines.push(current);
  return lines;
}

function buildMarginaliaChronicle(
  me: PrintMilestoneEvent,
  archive: PreparedPrintArchive
): { readonly eyebrow: string; readonly lines: string[] } {
  const place = me.event.place_id ? archive.placesById.get(me.event.place_id) : undefined;
  const rawPlace = typographicQuotes(place?.name.trim() ?? '');
  const placeTag = rawPlace
    ? rawPlace.length > 20
      ? `${rawPlace.slice(0, 19).trimEnd()}…`
      : rawPlace
    : 'CHRONICLE';
  const eyebrow = `${me.year} · ${placeTag.toUpperCase()}`;

  const rawSummary = me.event.summary.trim();
  const bodySource = rawSummary.length >= 24 ? rawSummary : me.event.title.trim();
  const lines = wrapChronicleLines(bodySource, 27, 6);
  return { eyebrow, lines };
}

function renderCornerFleuron(
  cx: number,
  cy: number,
  flipX: number,
  flipY: number,
  theme: PrintPaletteTheme
): string {
  return `<g transform="translate(${cx}, ${cy}) scale(${flipX}, ${flipY})">
    <path d="M 8.4 0 C 13 0, 16 4, 21 8" fill="none" stroke="${theme.ruleMuted}" stroke-width="0.9" stroke-linecap="round" />
    <path d="M 0 8.4 C 0 13, 4 16, 8 21" fill="none" stroke="${theme.ruleMuted}" stroke-width="0.9" stroke-linecap="round" />
    <path d="M 0 -8.4 L 3.4 -3.4 L 8.4 0 L 3.4 3.4 L 0 8.4 L -3.4 3.4 L -8.4 0 L -3.4 -3.4 Z" fill="${theme.sheetBg}" stroke="${theme.accent}" stroke-width="1.15" />
    <circle cx="0" cy="0" r="2.0" fill="${theme.accent}" />
  </g>`;
}

function renderFocalFoliateHalo(cx: number, cy: number, rOuter: number, theme: PrintPaletteTheme): string {
  const rHalo = rOuter + 8.5;
  const petals: string[] = [];
  const count = 20;
  for (let i = 0; i < count; i += 1) {
    const angle = ((i + 0.5) * Math.PI * 2) / count;
    const px = cx + Math.cos(angle) * rHalo;
    const py = cy + Math.sin(angle) * rHalo;
    petals.push(
      `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${i % 2 === 0 ? 1.8 : 1.1}" fill="${theme.gold}" opacity="${i % 2 === 0 ? 0.9 : 0.65}" />`
    );
  }
  return `
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(rHalo + 3.5).toFixed(1)}" fill="${theme.goldPale}" opacity="${theme.dark ? 0.22 : 0.28}" />
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rHalo.toFixed(1)}" fill="none" stroke="${theme.goldBright}" stroke-width="0.95" opacity="0.8" />
    <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(rOuter + 4.2).toFixed(1)}" fill="none" stroke="${theme.gold}" stroke-width="1.15" stroke-dasharray="3,3" opacity="0.9" />
    ${petals.join('')}
  `;
}

export function renderCanterburyRollSvg(
  archive: PreparedPrintArchive,
  physicalSizeLabel: string,
  theme?: PrintPaletteTheme
): string {
  const W = 2400;
  const H = 3600;
  const activeTheme = theme ?? getArchivalWallPrintPaletteTheme('parchment');

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      palette: activeTheme.id,
      plateNumber: 'I',
      plateTitle: 'Roll of Descent',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { branches: themedBranches, branchByKey: themedBranchByKey } = buildThemeBranchMap(
    archive.branches,
    activeTheme
  );

  const gens = Math.max(1, archive.generationsCount);
  const topY = 445;
  const bottomY = 3215;
  const { pos, genBaseY, genEarliestYear, subTiersByGen, effectiveTopY, effectiveBottomY } =
    layoutGenerations(archive, gens, topY, bottomY);

  const multiTierArchive = [...subTiersByGen.values()].some((tiers) => tiers.length > 1);

  const slotWidthById = new Map<string, number>();
  for (let g = 1; g <= gens; g += 1) {
    const tiers = subTiersByGen.get(g) as PrintPerson[][];
    for (const row of tiers) {
      for (let i = 0; i < row.length; i += 1) {
        const cur = pos.get((row[i] as PrintPerson).id) as NodePlacement;
        const leftDist =
          i > 0
            ? cur.x - (pos.get((row[i - 1] as PrintPerson).id) as NodePlacement).x
            : (cur.x - ROLL_LEFT) * 2;
        const rightDist =
          i < row.length - 1
            ? (pos.get((row[i + 1] as PrintPerson).id) as NodePlacement).x - cur.x
            : (ROLL_RIGHT - cur.x) * 2;
        slotWidthById.set(cur.id, Math.min(leftDist, rightDist));
      }
    }
  }

  const nodeLabelMeta = new Map<
    string,
    {
      readonly fontSize: number;
      readonly dateFontSize: number;
      readonly nameLines: string[];
      readonly pillW: number;
      readonly pillTop: number;
      readonly pillH: number;
      readonly firstLabelY: number;
      readonly lineStep: number;
      readonly datesY: number;
    }
  >();

  for (const p of archive.people) {
    const pt = pos.get(p.id) as NodePlacement;
    const slotW = slotWidthById.get(p.id) as number;
    const maxPillW = Math.min(200, Math.max(76, slotW - 8));
    const baseFontSize = pt.isFocal ? (multiTierArchive ? 14.6 : 16) : pt.r >= 36 ? 14.2 : 13.0;
    const fontSize = maxPillW < 96 ? 11.4 : maxPillW < 114 ? Math.min(baseFontSize, 12.4) : baseFontSize;
    const dateFontSize = maxPillW < 96 ? 9.8 : 11.2;
    const nameLines = formatPersonNameLines(p.fullName, maxPillW, fontSize);
    const longestNameChars = Math.max(...nameLines.map((l) => l.length));
    const estNameW = longestNameChars * (fontSize * 0.53) + 18;
    const estDateW = p.lifespanLabel.length * (dateFontSize * 0.62) + 18;
    const pillW = Math.min(maxPillW, Math.max(Math.min(88, maxPillW), estNameW, estDateW));

    const lineStep = pt.isFocal && !multiTierArchive ? 17.5 : fontSize * 1.12;
    const labelLead = pt.isFocal ? (multiTierArchive ? 23.0 : 32.0) : multiTierArchive ? 17.5 : 21.0;
    const firstLabelY = pt.y + pt.r + labelLead;
    const datesY = firstLabelY + (nameLines.length - 1) * lineStep + (pt.isFocal ? 15.5 : 14.8);
    const pillTop = firstLabelY - fontSize * 0.74 - 6.0;
    const pillH = datesY - pillTop + 6.5;
    pt.pillBottom = pillTop + pillH;

    nodeLabelMeta.set(p.id, {
      fontSize,
      dateFontSize,
      nameLines,
      pillW,
      pillTop,
      pillH,
      firstLabelY,
      lineStep,
      datesY,
    });
  }

  const clipDefs: string[] = [];
  for (const p of archive.people) {
    if (!p.portraitHref) {
      continue;
    }
    const pt = pos.get(p.id) as NodePlacement;
    const rInner = Math.max(5, pt.r - (pt.isFocal ? 6.2 : 5.4));
    clipDefs.push(
      `<clipPath id="p1_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rInner.toFixed(1)}" /></clipPath>`
    );
  }

  const vellumTextHalo = `paint-order="stroke fill" stroke="${activeTheme.halo}" stroke-width="3.4" stroke-linejoin="round"`;

  const genGuides: string[] = [];
  for (let g = 1; g <= gens; g += 1) {
    const y = genBaseY.get(g) as number;
    const yrLabel = genEarliestYear.get(g) as string;
    const tiers = subTiersByGen.get(g) as PrintPerson[][];
    const subGuides = tiers
      .slice(1)
      .map((_, idx) => {
        const firstOnSub = pos.get((tiers[idx + 1] as PrintPerson[])[0]?.id ?? '');
        return firstOnSub
          ? `<line x1="436" y1="${firstOnSub.y.toFixed(1)}" x2="1964" y2="${firstOnSub.y.toFixed(1)}" stroke="${activeTheme.ruleSubtle}" stroke-width="0.55" stroke-dasharray="2,8" opacity="0.45" />`
          : '';
      })
      .join('');
    genGuides.push(`
      <line x1="422" y1="${y.toFixed(1)}" x2="1978" y2="${y.toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.7" stroke-dasharray="3,6" opacity="0.52" />
      ${subGuides}
      <text x="414" y="${(y - 4.5).toFixed(1)}" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="500" fill="${activeTheme.accentSecondary}" letter-spacing="1.1" ${vellumTextHalo}>GEN ${romanNumeral(g)}</text>
      <text x="414" y="${(y + 12.0).toFixed(1)}" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="11" fill="${activeTheme.inkMuted}" ${TNUM_ATTR} ${vellumTextHalo}>${esc(yrLabel)}</text>
      <text x="1986" y="${(y - 4.5).toFixed(1)}" text-anchor="start" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="500" fill="${activeTheme.accentSecondary}" letter-spacing="1.1" ${vellumTextHalo}>GEN ${romanNumeral(g)}</text>
      <text x="1986" y="${(y + 12.0).toFixed(1)}" text-anchor="start" font-family="${PRINT_MONO_FONT}" font-size="11" fill="${activeTheme.inkMuted}" ${TNUM_ATTR} ${vellumTextHalo}>${esc(yrLabel)}</text>
    `);
  }

  const spouseBarBounds = (
    left: NodePlacement,
    right: NodePlacement
  ): { readonly x1: number; readonly x2: number; readonly claspX: number } => {
    const x1 = left.x + left.r + (left.isFocal ? 8.8 : 1.2);
    const x2 = right.x - right.r - (right.isFocal ? 8.8 : 1.2);
    return { x1, x2, claspX: (x1 + x2) / 2 };
  };

  const spouseSvg: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NodePlacement;
    const b = pos.get(bId) as NodePlacement;
    const left = a.x <= b.x ? a : b;
    const right = a.x <= b.x ? b : a;
    const isFocalPair = left.isFocal && right.isFocal;
    const mx = (left.x + right.x) / 2;
    const my = (left.y + right.y) / 2;

    if (Math.abs(left.y - right.y) < 12) {
      const { x1, x2, claspX } = spouseBarBounds(left, right);
      const barStroke = isFocalPair ? activeTheme.gold : activeTheme.accentSecondary;
      const barW = isFocalPair ? 2.4 : 1.5;
      const clasp = isFocalPair
        ? `
          <polygon points="${claspX.toFixed(1)},${(my - 9).toFixed(1)} ${(claspX + 9).toFixed(1)},${my.toFixed(1)} ${claspX.toFixed(1)},${(my + 9).toFixed(1)} ${(claspX - 9).toFixed(1)},${my.toFixed(1)}" fill="${activeTheme.cardBg}" stroke="${activeTheme.gold}" stroke-width="2" />
          <polygon points="${claspX.toFixed(1)},${(my - 4).toFixed(1)} ${(claspX + 4).toFixed(1)},${my.toFixed(1)} ${claspX.toFixed(1)},${(my + 4).toFixed(1)} ${(claspX - 4).toFixed(1)},${my.toFixed(1)}" fill="${activeTheme.gold}" />
        `
        : `<polygon points="${claspX.toFixed(1)},${(my - 6).toFixed(1)} ${(claspX + 6).toFixed(1)},${my.toFixed(1)} ${claspX.toFixed(1)},${(my + 6).toFixed(1)} ${(claspX - 6).toFixed(1)},${my.toFixed(1)}" fill="${activeTheme.cardBg}" stroke="${activeTheme.accentSecondary}" stroke-width="1.5" />`;

      spouseSvg.push(`
        <line x1="${x1.toFixed(1)}" y1="${(my - 3.2).toFixed(1)}" x2="${Math.max(x1, x2).toFixed(1)}" y2="${(my - 3.2).toFixed(1)}" stroke="${barStroke}" stroke-width="${barW}" opacity="0.9" />
        <line x1="${x1.toFixed(1)}" y1="${(my + 3.2).toFixed(1)}" x2="${Math.max(x1, x2).toFixed(1)}" y2="${(my + 3.2).toFixed(1)}" stroke="${barStroke}" stroke-width="${barW}" opacity="0.9" />
        ${clasp}
      `);
    } else {
      const cy1 = Math.min(left.y, right.y) - 22;
      spouseSvg.push(
        `<path d="M ${left.x.toFixed(1)} ${left.y.toFixed(1)} Q ${mx.toFixed(1)} ${cy1.toFixed(1)} ${right.x.toFixed(1)} ${right.y.toFixed(1)}" fill="none" stroke="${activeTheme.accentSecondary}" stroke-width="1.6" stroke-dasharray="4,3" opacity="0.72" />`
      );
    }
  }

  const sortedChildren = [...archive.people]
    .filter((p) => p.parents.length > 0)
    .sort((a, b) => Number(a.isDirectLine) - Number(b.isDirectLine));

  const ribbonSvg: string[] = [];
  for (const child of sortedChildren) {
    const cp = pos.get(child.id) as NodePlacement;
    let sx: number;
    let sy: number;
    let parentClearY: number;
    let isSingleParent = false;

    if (child.parents.length >= 2) {
      const p1 = pos.get(child.parents[0] as string) as NodePlacement;
      const p2 = pos.get(child.parents[1] as string) as NodePlacement;
      const leftP = p1.x <= p2.x ? p1 : p2;
      const rightP = p1.x <= p2.x ? p2 : p1;
      if (Math.abs(leftP.y - rightP.y) < 12) {
        sx = spouseBarBounds(leftP, rightP).claspX;
        const isFocalParentPair = p1.isFocal && p2.isFocal;
        sy = (p1.y + p2.y) / 2 + (isFocalParentPair ? 9 : 6);
        parentClearY = Math.max(p1.pillBottom, p2.pillBottom) + 8;
      } else {
        const lowerP = p1.y >= p2.y ? p1 : p2;
        sx = lowerP.x;
        sy = lowerP.pillBottom + 1.0;
        parentClearY = sy + 8;
        isSingleParent = true;
      }
    } else {
      const p1 = pos.get(child.parents[0] as string) as NodePlacement;
      sx = p1.x;
      sy = p1.pillBottom + 1.0;
      parentClearY = sy + 8;
      isSingleParent = true;
    }

    const tx = cp.x;
    const ty = cp.y - cp.r - (cp.isFocal ? 9.0 : 2.3);
    const stemY = Math.min(ty - 26, Math.max(sy + 12, parentClearY));
    const dropSpan = Math.max(12, ty - stemY);
    const c1y = stemY + dropSpan * 0.56;
    const c2y = ty - dropSpan * 0.56;
    const dPath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${sx.toFixed(1)} ${stemY.toFixed(1)} C ${sx.toFixed(1)} ${c1y.toFixed(1)}, ${tx.toFixed(1)} ${c2y.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;

    const palette = themedBranchByKey.get(child.branchKey) as NonNullable<
      ReturnType<typeof themedBranchByKey.get>
    >;
    const outerW = child.isDirectLine ? 6.2 : multiTierArchive ? 3.8 : 4.4;
    const innerW = child.isDirectLine ? 2.0 : multiTierArchive ? 1.3 : 1.5;
    const opacity = child.isDirectLine ? 0.94 : multiTierArchive ? 0.62 : 0.72;
    const beadR = child.isDirectLine ? 3.2 : 2.3;

    const denseRoll = archive.people.length > 400;
    const txFixed = tx.toFixed(1);
    const tyFixed = ty.toFixed(1);
    if (denseRoll) {
      ribbonSvg.push(
        `<path class="cr-rb" d="${dPath}" stroke="${palette.main}" stroke-width="${outerW}" opacity="${opacity}"/>` +
          (isSingleParent
            ? `<circle class="cr-bd" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="2.5" stroke="${palette.main}" stroke-width="1.2" opacity="${opacity}"/>`
            : '') +
          `<circle class="cr-bd" cx="${txFixed}" cy="${tyFixed}" r="${beadR}" stroke="${palette.main}" opacity="${opacity}"/>`
      );
    } else {
      const rId = `cr_r${ribbonSvg.length}`;
      ribbonSvg.push(
        `<path id="${rId}" class="cr-rb" d="${dPath}" stroke="${activeTheme.halo}" stroke-width="${(outerW + 2.8).toFixed(1)}" opacity="0.78"/>` +
          `<use href="#${rId}" class="cr-rb" stroke="${palette.main}" stroke-width="${outerW}" opacity="${opacity}"/>` +
          `<use href="#${rId}" class="cr-rb" stroke="${activeTheme.vellumStops[0]}" stroke-width="${innerW}" opacity="${child.isDirectLine ? 0.92 : 0.78}"/>` +
          (isSingleParent
            ? `<circle class="cr-bd" cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="2.5" stroke="${palette.main}" stroke-width="1.2" opacity="${opacity}"/>`
            : '') +
          `<circle class="cr-bd" cx="${txFixed}" cy="${tyFixed}" r="${beadR}" stroke="${palette.main}" opacity="${opacity}"/>`
      );
    }
  }

  const nodesSvg: string[] = [];
  for (const p of archive.people) {
    const pt = pos.get(p.id) as NodePlacement;
    const meta = nodeLabelMeta.get(p.id) as NonNullable<ReturnType<typeof nodeLabelMeta.get>>;
    const palette = themedBranchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof themedBranchByKey.get>
    >;
    const ringColor = pt.isFocal ? activeTheme.gold : palette.main;
    const rOuter = pt.r;
    const rFillet = Math.max(6, pt.r - (pt.isFocal ? 4.4 : 3.6));
    const rInner = Math.max(5, pt.r - (pt.isFocal ? 6.2 : 5.4));
    const monoSize = pt.isFocal ? (rOuter >= 44 ? 20 : 17) : rOuter >= 34 ? 15.5 : 13.5;
    const xStr = pt.x.toFixed(1);
    const yStr = pt.y.toFixed(1);

    const interior = p.portraitHref
      ? `<circle cx="${xStr}" cy="${yStr}" r="${rInner.toFixed(1)}" fill="${activeTheme.panelBg}"/>` +
        `<image href="${esc(p.portraitHref)}" x="${(pt.x - rInner).toFixed(1)}" y="${(pt.y - rInner).toFixed(1)}" width="${(rInner * 2).toFixed(1)}" height="${(rInner * 2).toFixed(1)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p1_clip_${esc(p.id)})" filter="url(#sepiaCameo)"/>` +
        `<circle cx="${xStr}" cy="${yStr}" r="${rInner.toFixed(1)}" fill="none" stroke="${activeTheme.ink}" stroke-width="1.2" opacity="0.22"/>` +
        `<circle cx="${xStr}" cy="${yStr}" r="${rFillet.toFixed(1)}" fill="none" stroke="${pt.isFocal ? activeTheme.goldBright : activeTheme.ruleMuted}" stroke-width="0.95" opacity="0.92"/>`
      : `<circle cx="${xStr}" cy="${yStr}" r="${rFillet.toFixed(1)}" fill="${activeTheme.panelBg}" stroke="${pt.isFocal ? activeTheme.goldBright : palette.soft}" stroke-width="0.95" opacity="0.96"/>` +
        `<circle cx="${xStr}" cy="${yStr}" r="${Math.max(4, rFillet - 3.6).toFixed(1)}" fill="none" stroke="${pt.isFocal ? activeTheme.gold : palette.soft}" stroke-width="0.55" stroke-dasharray="2,2" opacity="0.58"/>` +
        `<text class="cr-in" x="${xStr}" dx="0.3" y="${(pt.y + monoSize * 0.34).toFixed(1)}" font-size="${monoSize}" fill="${pt.isFocal ? activeTheme.accent : palette.main}">${esc(initials(p.fullName))}</text>`;

    const nameClass = pt.isFocal || p.isDirectLine ? 'cr-nm cr-b' : 'cr-nm cr-m';
    const nameFs = meta.fontSize.toFixed(1);
    const nameSvg = meta.nameLines
      .map(
        (ln, i) =>
          `<text class="${nameClass}" x="${xStr}" y="${(meta.firstLabelY + i * meta.lineStep).toFixed(1)}" font-size="${nameFs}">${esc(ln)}</text>`
      )
      .join('');

    nodesSvg.push(
      `<g class="person-node" data-id="${esc(p.id)}">` +
        (pt.isFocal ? renderFocalFoliateHalo(pt.x, pt.y, rOuter, activeTheme) : '') +
        `<circle cx="${xStr}" cy="${yStr}" r="${rOuter.toFixed(1)}" fill="${activeTheme.cardBg}" stroke="${ringColor}" stroke-width="${pt.isFocal ? 3.4 : 2.3}"/>` +
        interior +
        `<rect class="cr-pl" x="${(pt.x - meta.pillW / 2).toFixed(1)}" y="${meta.pillTop.toFixed(1)}" width="${meta.pillW.toFixed(1)}" height="${meta.pillH.toFixed(1)}" rx="5"/>` +
        nameSvg +
        `<text class="cr-dt" x="${xStr}" y="${meta.datesY.toFixed(1)}" font-size="${meta.dateFontSize.toFixed(1)}">${esc(p.lifespanLabel)}</text>` +
        `</g>`
    );
  }

  let sparseScrollFinials = '';
  if (effectiveTopY > 620) {
    const topOrnY = effectiveTopY - 110;
    const botOrnY = effectiveBottomY + 150;
    sparseScrollFinials = `
      <g opacity="0.65">
        <line x1="${ROLL_CENTER - 220}" y1="${topOrnY.toFixed(1)}" x2="${ROLL_CENTER - 18}" y2="${topOrnY.toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
        <polygon points="${ROLL_CENTER},${(topOrnY - 5).toFixed(1)} ${ROLL_CENTER + 5},${topOrnY.toFixed(1)} ${ROLL_CENTER},${(topOrnY + 5).toFixed(1)} ${ROLL_CENTER - 5},${topOrnY.toFixed(1)}" fill="none" stroke="${activeTheme.accent}" stroke-width="1.1" />
        <line x1="${ROLL_CENTER + 18}" y1="${topOrnY.toFixed(1)}" x2="${ROLL_CENTER + 220}" y2="${topOrnY.toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
        <line x1="${ROLL_CENTER - 220}" y1="${botOrnY.toFixed(1)}" x2="${ROLL_CENTER - 18}" y2="${botOrnY.toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
        <polygon points="${ROLL_CENTER},${(botOrnY - 5).toFixed(1)} ${ROLL_CENTER + 5},${botOrnY.toFixed(1)} ${ROLL_CENTER},${(botOrnY + 5).toFixed(1)} ${ROLL_CENTER - 5},${botOrnY.toFixed(1)}" fill="none" stroke="${activeTheme.accent}" stroke-width="1.1" />
        <line x1="${ROLL_CENTER + 18}" y1="${botOrnY.toFixed(1)}" x2="${ROLL_CENTER + 220}" y2="${botOrnY.toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
      </g>
    `;
  }

  const leftNotes: string[] = [];
  const rightNotes: string[] = [];
  const marginaliaEvents = archive.milestoneEvents.slice(0, 10);
  const leftItems = marginaliaEvents.filter((_, i) => i % 2 === 0);
  const rightItems = marginaliaEvents.filter((_, i) => i % 2 === 1);
  const yearRange = Math.max(1, archive.yearMax - archive.yearMin);

  const renderMarginColumn = (items: readonly PrintMilestoneEvent[], isLeft: boolean): string[] => {
    const out: string[] = [];
    const count = items.length;
    if (count === 0) {
      return out;
    }
    const colTop = Math.max(455, effectiveTopY + (isLeft ? 0 : 140));
    const colBottom = Math.min(3020, effectiveBottomY + 40);
    const minNoteGap = 204;

    const ys = items.map((me, colIdx) => {
      const yearFrac = Math.max(0, Math.min(1, (me.year - archive.yearMin) / yearRange));
      const rankFrac = count <= 1 ? 0 : colIdx / (count - 1);
      const blendedFrac = rankFrac * 0.58 + yearFrac * 0.42;
      return colTop + blendedFrac * Math.max(0, colBottom - colTop);
    });

    for (let i = 1; i < count; i += 1) {
      ys[i] = Math.max(ys[i] as number, (ys[i - 1] as number) + minNoteGap);
    }
    const maxNoteY = 3105;
    if ((ys[count - 1] as number) > maxNoteY) {
      ys[count - 1] = maxNoteY;
      for (let i = count - 2; i >= 0; i -= 1) {
        ys[i] = Math.max(430, Math.min(ys[i] as number, (ys[i + 1] as number) - minNoteGap));
      }
    }

    items.forEach((me, colIdx) => {
      const { eyebrow, lines } = buildMarginaliaChronicle(me, archive);
      const y = ys[colIdx] as number;

      const x = isLeft ? 96 : 2304;
      const align = isLeft ? 'start' : 'end';
      const ruleX1 = isLeft ? x : x - 220;
      const ruleX2 = isLeft ? x + 220 : x;
      const dotX = isLeft ? x + 3.5 : x - 3.5;
      const eyebrowX = isLeft ? x + 13.0 : x - 13.5;

      const textLines = lines
        .map(
          (ln, i) =>
            `<text x="${x}" y="${(y + 22 + i * 19.5).toFixed(1)}" text-anchor="${align}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14" fill="${activeTheme.inkSecondary}" ${vellumTextHalo}>${esc(ln)}</text>`
        )
        .join('\n');

      out.push(`
        <g class="marginalia">
          <line x1="${ruleX1}" y1="${(y - 16).toFixed(1)}" x2="${ruleX2}" y2="${(y - 16).toFixed(1)}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
          <polygon points="${dotX},${(y - 7.6).toFixed(1)} ${dotX + 3.5},${(y - 4.1).toFixed(1)} ${dotX},${(y - 0.6).toFixed(1)} ${dotX - 3.5},${(y - 4.1).toFixed(1)}" fill="${activeTheme.rubric}" />
          <text x="${eyebrowX}" y="${y.toFixed(1)}" text-anchor="${align}" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="${activeTheme.rubric}" letter-spacing="0.85" ${TNUM_ATTR} ${vellumTextHalo}>${esc(eyebrow)}</text>
          ${textLines}
        </g>
      `);
    });
    return out;
  };

  leftNotes.push(...renderMarginColumn(leftItems, true));
  rightNotes.push(...renderMarginColumn(rightItems, false));

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const privacyTag =
    archive.stats.redactedCount > 0
      ? ` · ${archive.stats.redactedCount} LIVING REDACTED`
      : ' · PUBLIC ARCHIVAL EDITION';

  const visibleBranches = themedBranches.slice(0, 6);
  const legendCols = visibleBranches.length <= 4 ? 2 : 3;
  const legendColStep = legendCols === 2 ? 220 : 200;
  const legendItems = visibleBranches.map((b, idx) => {
    const col = idx % legendCols;
    const row = Math.floor(idx / legendCols);
    const x = 96 + col * legendColStep;
    const y = 3450 + row * 32;
    return `
      <line x1="${x}" y1="${(y - 4.8).toFixed(1)}" x2="${x + 34}" y2="${(y - 4.8).toFixed(1)}" stroke="${b.main}" stroke-width="5.6" stroke-linecap="round" />
      <line x1="${x}" y1="${(y - 4.8).toFixed(1)}" x2="${x + 34}" y2="${(y - 4.8).toFixed(1)}" stroke="${activeTheme.vellumStops[0]}" stroke-width="1.9" stroke-linecap="round" />
      <text x="${x + 44}" y="${y}" font-family="${PRINT_SERIF_FONT}" font-size="14.5" fill="${activeTheme.ink}">${esc(shortName(b.label, 19))}</text>
    `;
  });

  const headerTitleSize = Math.min(
    64,
    Math.max(36, Math.floor(1960 / Math.max(1, archive.title.length * 0.56)))
  );

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <style><![CDATA[
        .cr-nm{font-family:${PRINT_SERIF_FONT};text-anchor:middle;fill:${activeTheme.ink};paint-order:stroke fill;stroke:${activeTheme.pillBg};stroke-width:2.4;stroke-linejoin:round}
        .cr-b{font-weight:600}
        .cr-m{font-weight:500}
        .cr-dt{font-family:${PRINT_MONO_FONT};text-anchor:middle;font-weight:400;fill:${activeTheme.inkMuted};font-variant-numeric:tabular-nums}
        .cr-in{font-family:${PRINT_SERIF_FONT};text-anchor:middle;font-weight:600;letter-spacing:.6px}
        .cr-pl{fill:${activeTheme.pillBg};fill-opacity:.97;stroke:${activeTheme.pillStroke};stroke-width:.7}
        .cr-rb{fill:none;stroke-linecap:round}
        .cr-bd{fill:${activeTheme.cardBg};stroke-width:1.3}
      ]]></style>
      <radialGradient id="vellumBg" cx="50%" cy="46%" r="68%">
        <stop offset="0%" stop-color="${activeTheme.vellumStops[0]}" />
        <stop offset="72%" stop-color="${activeTheme.vellumStops[1]}" />
        <stop offset="100%" stop-color="${activeTheme.vellumStops[2]}" />
      </radialGradient>
      <filter id="paperGrain" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="3" stitchTiles="stitch" result="noise" />
        <feColorMatrix type="matrix" values="${activeTheme.grainMatrix}" in="noise" result="coloredNoise" />
        <feComposite in="coloredNoise" in2="SourceGraphic" operator="over" />
      </filter>
      <filter id="sepiaCameo">
        <feColorMatrix type="matrix" values="${activeTheme.portraitFilterMatrix}" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="url(#vellumBg)" />
    <rect width="${W}" height="${H}" fill="transparent" filter="url(#paperGrain)" opacity="0.88" />

    <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="${activeTheme.ruleStrong}" stroke-width="2.6" />
    <rect x="56" y="56" width="${W - 112}" height="${H - 112}" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.1" />
    <rect x="64" y="64" width="${W - 128}" height="${H - 128}" fill="none" stroke="${activeTheme.ruleMuted}" stroke-width="0.6" />

    ${renderCornerFleuron(56, 56, 1, 1, activeTheme)}
    ${renderCornerFleuron(W - 56, 56, -1, 1, activeTheme)}
    ${renderCornerFleuron(56, H - 56, 1, -1, activeTheme)}
    ${renderCornerFleuron(W - 56, H - 56, -1, -1, activeTheme)}

    <line x1="348" y1="365" x2="348" y2="3320" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" opacity="0.72" />
    <line x1="2052" y1="365" x2="2052" y2="3320" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" opacity="0.72" />

    <g id="header">
      <text x="${W / 2}" dx="2.1" y="128" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="500" fill="${activeTheme.accent}" letter-spacing="4.2" ${TNUM_ATTR}>KINLOOM ARCHIVAL PLATE I · ROTULUS GENEALOGICUS · ${esc(yearSpan)}</text>
      <text x="${W / 2}" y="206" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${headerTitleSize}" font-weight="600" fill="${activeTheme.ink}" letter-spacing="0.6">${esc(archive.title)}</text>
      <text x="${W / 2}" y="254" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="24" fill="${activeTheme.inkSecondary}">${esc(archive.subtitle)}</text>
      <line x1="348" y1="300" x2="1174" y2="300" stroke="${activeTheme.ruleAccent}" stroke-width="1.1" />
      <polygon points="1200,293.5 1207.5,300 1200,306.5 1192.5,300" fill="${activeTheme.accent}" />
      <line x1="1226" y1="300" x2="2052" y2="300" stroke="${activeTheme.ruleAccent}" stroke-width="1.1" />
      <text x="${W / 2}" dx="0.9" y="335" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13" fill="${activeTheme.inkMuted}" letter-spacing="1.8" ${TNUM_ATTR}>${archive.stats.peopleCount} ${archive.stats.peopleCount === 1 ? 'DOCUMENTED LIFE' : 'DOCUMENTED LIVES'} · ${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'ARCHIVAL PORTRAIT' : 'ARCHIVAL PORTRAITS'}${esc(privacyTag)}</text>
    </g>

    ${sparseScrollFinials}
    <g id="gen-guides">${genGuides.join('\n')}</g>
    <g id="marginalia-left">${leftNotes.join('\n')}</g>
    <g id="marginalia-right">${rightNotes.join('\n')}</g>
    <g id="ribbons">${ribbonSvg.join('\n')}</g>
    <g id="spouses">${spouseSvg.join('\n')}</g>
    <g id="nodes" paint-order="stroke fill">${nodesSvg.join('\n')}</g>

    <g id="colophon">
      <line x1="96" y1="3360" x2="2304" y2="3360" stroke="${activeTheme.ruleStrong}" stroke-width="1.4" />
      <line x1="96" y1="3366" x2="2304" y2="3366" stroke="${activeTheme.ruleAccent}" stroke-width="0.6" />
      <text x="96" y="3420" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="${activeTheme.accent}" letter-spacing="1.5">LINEAGE RIBBONS</text>
      ${legendItems.join('\n')}
      <text x="${W / 2}" y="3426" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="${activeTheme.ink}">Archival Wall Print · ${esc(physicalSizeLabel)}</text>
      <text x="${W / 2}" y="3454" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${archive.stats.peopleCount} ${archive.stats.peopleCount === 1 ? 'DOCUMENTED LIFE' : 'DOCUMENTED LIVES'} · ${archive.stats.generationsCount} ${archive.stats.generationsCount === 1 ? 'GENERATION' : 'GENERATIONS'} · ${esc(yearSpan)}</text>
      <text x="${W / 2}" y="3480" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="${activeTheme.inkMuted}">Inspired by the fifteenth-century Canterbury Roll &amp; UPenn Ms. Roll 1066</text>
      ${renderBuiltWithKinloomBadge({ x: 2158, y: 3431, palette: activeTheme.id, scale: 1.5 })}
    </g>
  </svg>`;
}
