import {
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  romanNumeral,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson } from './types.js';

interface NodePos {
  readonly cx: number;
  readonly cy: number;
  readonly w: number;
  readonly h: number;
  readonly isFocal: boolean;
}

interface SpouseUnit {
  readonly members: readonly PrintPerson[];
  readonly branchRank: number;
  readonly key: string;
}

function wrapTextLines(text: string, maxChars: number): string[] {
  const cleaned = text.trim();
  const words = cleaned.split(/\s+/);
  if (cleaned.length <= maxChars || words.length < 2) {
    return [cleaned];
  }

  let bestSplit = 1;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const l1 = words.slice(0, i).join(' ');
    const l2 = words.slice(i).join(' ');
    const overflow = Math.max(0, l1.length - maxChars) + Math.max(0, l2.length - maxChars);
    const score = overflow * 100 + Math.abs(l1.length - l2.length);
    if (score < bestScore) {
      bestScore = score;
      bestSplit = i;
    }
  }
  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

function buildSpouseUnits(
  archive: PreparedPrintArchive,
  gen: number,
  branchRank: ReadonlyMap<string, number>
): SpouseUnit[] {
  const members = archive.people.filter((p) => p.generation === gen);
  const memberSet = new Set(members.map((m) => m.id));
  const baseSorted = [...members].sort((a, b) => {
    const ba = branchRank.get(a.branchKey) as number;
    const bb = branchRank.get(b.branchKey) as number;
    if (ba !== bb) {
      return ba - bb;
    }
    return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.fullName.localeCompare(b.fullName);
  });

  const visited = new Set<string>();
  const units: SpouseUnit[] = [];

  for (const seed of baseSorted) {
    if (visited.has(seed.id)) {
      continue;
    }
    const comp: PrintPerson[] = [];
    const queue: PrintPerson[] = [seed];
    visited.add(seed.id);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head] as PrintPerson;
      head += 1;
      comp.push(cur);
      for (const spId of cur.spouses) {
        if (memberSet.has(spId) && !visited.has(spId)) {
          visited.add(spId);
          queue.push(archive.byId.get(spId) as PrintPerson);
        }
      }
    }

    // Place highest-degree hub at the midpoint so multi-spouse vertical clasps never cross a card
    const byDeg = [...comp].sort(
      (a, b) =>
        b.spouses.filter((id) => memberSet.has(id)).length -
        a.spouses.filter((id) => memberSet.has(id)).length
    );
    const hub = byDeg[0] as PrintPerson;
    const others = byDeg.slice(1);
    const mid = Math.floor(others.length / 2);
    const ordered = [...others.slice(0, mid), hub, ...others.slice(mid)];

    const minRank = Math.min(...ordered.map((p) => branchRank.get(p.branchKey) as number));
    units.push({
      members: ordered,
      branchRank: minRank,
      key: (ordered[0] as PrintPerson).id,
    });
  }

  return units;
}

function computeNeighborRank(
  members: readonly PrintPerson[],
  dir: 'parents' | 'children',
  rankOf: ReadonlyMap<string, number>
): number | null {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const p of members) {
    const neighbors = dir === 'parents' ? p.parents : p.children;
    for (const nId of neighbors) {
      const r = rankOf.get(nId);
      if (r !== undefined) {
        const w = p.isDirectLine ? 1.8 : 1.0;
        weightedSum += r * w;
        totalWeight += w;
      }
    }
  }
  return totalWeight > 0 ? weightedSum / totalWeight : null;
}

function smoothUnitOrdering(unitsByGen: Map<number, SpouseUnit[]>, gens: number): void {
  const rankOf = new Map<string, number>();

  const refreshRanks = (): void => {
    for (let g = 1; g <= gens; g += 1) {
      const units = unitsByGen.get(g) as SpouseUnit[];
      const flat = units.flatMap((u) => u.members);
      const denom = Math.max(1, flat.length - 1);
      flat.forEach((p, idx) => {
        rankOf.set(p.id, flat.length === 1 ? 0.5 : idx / denom);
      });
    }
  };

  refreshRanks();

  const sweepColumn = (g: number, dir: 'parents' | 'children'): void => {
    const units = unitsByGen.get(g) as SpouseUnit[];
    if (units.length <= 1) {
      return;
    }
    const scored = units.map((u) => {
      const curRank = u.members.reduce((acc, p) => acc + (rankOf.get(p.id) as number), 0) / u.members.length;
      const bc = computeNeighborRank(u.members, dir, rankOf);
      return { unit: u, score: bc ?? curRank };
    });
    scored.sort((a, b) => a.score - b.score || a.unit.branchRank - b.unit.branchRank);
    unitsByGen.set(
      g,
      scored.map((s) => s.unit)
    );
    refreshRanks();
  };

  for (let sweep = 0; sweep < 3; sweep += 1) {
    for (let g = 2; g <= gens; g += 1) {
      sweepColumn(g, 'parents');
    }
    for (let g = gens - 1; g >= 1; g -= 1) {
      sweepColumn(g, 'children');
    }
  }
}

function layoutColumnVertical(
  units: readonly SpouseUnit[],
  minTop: number,
  maxBottom: number,
  targetCenterByUnit: ReadonlyMap<string, number> | null
): Map<string, { readonly cy: number; readonly h: number }> {
  const result = new Map<string, { readonly cy: number; readonly h: number }>();
  const flat = units.flatMap((u) => u.members);
  const availH = maxBottom - minTop;
  const rawHeights = flat.map((p) => (p.isFocal || p.isFocalSpouse ? 110 : 94));
  const rawTotalH = rawHeights.reduce((a, b) => a + b, 0);
  const scale = Math.min(1, (availH - Math.max(0, flat.length - 1) * 16) / Math.max(1, rawTotalH));

  const heightOf = new Map<string, number>();
  flat.forEach((p, idx) => {
    heightOf.set(p.id, Math.round((rawHeights[idx] as number) * scale));
  });

  const spouseGap = Math.round(30 * scale);
  const unitInfos = units.map((u) => {
    const memberH = u.members.reduce((sum, p) => sum + (heightOf.get(p.id) as number), 0);
    const totalH = memberH + Math.max(0, u.members.length - 1) * spouseGap;
    return { unit: u, totalH };
  });

  const sumUnitH = unitInfos.reduce((sum, u) => sum + u.totalH, 0);
  const unitCount = unitInfos.length;
  const maxUnitGap = unitCount > 1 ? Math.max(26, (availH - sumUnitH) / (unitCount - 1)) : 0;
  const interUnitGap = unitCount > 1 ? Math.min(maxUnitGap, Math.max(46, availH * 0.14)) : 0;

  const centers: number[] = [];
  const totalSpan = sumUnitH + Math.max(0, unitCount - 1) * interUnitGap;
  let cursor = minTop + (availH - totalSpan) / 2;

  for (const info of unitInfos) {
    const balancedCenter = cursor + info.totalH / 2;
    cursor += info.totalH + interUnitGap;
    const target = targetCenterByUnit?.get(info.unit.key);
    centers.push(target !== undefined ? target * 0.68 + balancedCenter * 0.32 : balancedCenter);
  }

  if (targetCenterByUnit) {
    const minSep = Math.min(maxUnitGap, 38);
    for (let i = 0; i < unitCount; i += 1) {
      const half = (unitInfos[i] as { readonly totalH: number }).totalH / 2;
      const prev =
        i === 0
          ? minTop + half
          : (centers[i - 1] as number) +
            (unitInfos[i - 1] as { readonly totalH: number }).totalH / 2 +
            minSep +
            half;
      centers[i] = Math.max(centers[i] as number, prev);
    }
    for (let i = unitCount - 1; i >= 0; i -= 1) {
      const half = (unitInfos[i] as { readonly totalH: number }).totalH / 2;
      const next =
        i === unitCount - 1
          ? maxBottom - half
          : (centers[i + 1] as number) -
            (unitInfos[i + 1] as { readonly totalH: number }).totalH / 2 -
            minSep -
            half;
      centers[i] = Math.min(centers[i] as number, next);
    }
  }

  unitInfos.forEach((info, idx) => {
    const center = centers[idx] as number;
    let yCursor = center - info.totalH / 2;
    for (const p of info.unit.members) {
      const h = heightOf.get(p.id) as number;
      result.set(p.id, { cy: yCursor + h / 2, h });
      yCursor += h + spouseGap;
    }
  });

  return result;
}

export function renderBraidedLithographSvg(archive: PreparedPrintArchive, physicalSizeLabel: string): string {
  const W = 3600;
  const H = 2400;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      dark: false,
      plateNumber: 'IV',
      plateTitle: 'Braided Lithograph',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const gens = Math.max(1, archive.generationsCount);
  const colLeft = 222;
  const colRight = 3378;
  const colStep = gens === 1 ? 0 : (colRight - colLeft) / (gens - 1);
  const baseCardW = Math.min(255, Math.max(185, gens === 1 ? 255 : colStep * 0.73));
  const focalCardW = Math.min(270, baseCardW + 15);
  const topY = 212;
  const bottomY = 2285;
  const titleBlockX = 2514;
  const titleBlockY = 1600;
  const titleBlockW = 994;
  const titleBlockH = 702;

  const branchRank = new Map(archive.branches.map((b, i) => [b.key, i]));
  const unitsByGen = new Map<number, SpouseUnit[]>();
  const genCounts: number[] = [];
  const genYears: string[] = [];

  for (let g = 1; g <= gens; g += 1) {
    const units = buildSpouseUnits(archive, g, branchRank);
    unitsByGen.set(g, units);
    const flat = units.flatMap((u) => u.members);
    genCounts.push(flat.length);
    const births = flat.map((p) => p.birthYear).filter((y): y is number => y !== null);
    genYears.push(births.length > 0 ? String(Math.min(...births)) : `GEN ${romanNumeral(g)}`);
  }

  smoothUnitOrdering(unitsByGen, gens);

  let anchorGen = 1;
  let maxCount = -1;
  for (let g = 1; g <= gens; g += 1) {
    const cnt = genCounts[g - 1] as number;
    if (cnt > maxCount) {
      maxCount = cnt;
      anchorGen = g;
    }
  }

  const colBounds = (g: number): { readonly cx: number; readonly maxBottom: number } => {
    const cx = gens === 1 ? W / 2 : colLeft + (g - 1) * colStep;
    const inTitleCols = cx + baseCardW / 2 > titleBlockX - 28;
    return { cx, maxBottom: inTitleCols ? titleBlockY - 48 : bottomY };
  };

  const pos = new Map<string, NodePos>();

  const assignGenPos = (g: number, targetCenters: ReadonlyMap<string, number> | null): void => {
    const units = unitsByGen.get(g) as SpouseUnit[];
    const { cx, maxBottom } = colBounds(g);
    const vertical = layoutColumnVertical(units, topY, maxBottom, targetCenters);
    for (const u of units) {
      for (const p of u.members) {
        const v = vertical.get(p.id) as { readonly cy: number; readonly h: number };
        const isFocal = p.isFocal || p.isFocalSpouse;
        pos.set(p.id, {
          cx,
          cy: v.cy,
          w: isFocal ? focalCardW : baseCardW,
          h: v.h,
          isFocal,
        });
      }
    }
  };

  const targetCentersFromPos = (
    units: readonly SpouseUnit[],
    dir: 'parents' | 'children'
  ): Map<string, number> => {
    const map = new Map<string, number>();
    for (const u of units) {
      let weightedSum = 0;
      let totalW = 0;
      for (const p of u.members) {
        const neighbors = dir === 'parents' ? p.parents : p.children;
        for (const nId of neighbors) {
          const np = pos.get(nId);
          if (np) {
            const w = p.isDirectLine ? 1.8 : 1.0;
            weightedSum += np.cy * w;
            totalW += w;
          }
        }
      }
      if (totalW > 0) {
        map.set(u.key, weightedSum / totalW);
      }
    }
    return map;
  };

  assignGenPos(anchorGen, null);
  for (let g = anchorGen - 1; g >= 1; g -= 1) {
    assignGenPos(g, targetCentersFromPos(unitsByGen.get(g) as SpouseUnit[], 'children'));
  }
  for (let g = anchorGen + 1; g <= gens; g += 1) {
    assignGenPos(g, targetCentersFromPos(unitsByGen.get(g) as SpouseUnit[], 'parents'));
  }

  const pivotGen = archive.focalPerson?.generation ?? Math.ceil(gens / 2);

  // Architectural column guides & Roman generation headers (dx compensates trailing letter-spacing)
  const colGuides: string[] = [];
  for (let g = 1; g <= gens; g += 1) {
    const { cx, maxBottom } = colBounds(g);
    const guideBottom = Math.min(2305, maxBottom + 18);
    const cnt = genCounts[g - 1] as number;
    const isPivotCol = g === pivotGen;
    colGuides.push(`
      <line x1="${cx.toFixed(1)}" y1="194" x2="${cx.toFixed(1)}" y2="${guideBottom.toFixed(1)}" stroke="${isPivotCol ? '#C9B18B' : '#D9CDB8'}" stroke-width="${isPivotCol ? 1.15 : 0.85}" stroke-dasharray="3,6" opacity="0.78" />
      <text x="${cx.toFixed(1)}" y="146" dx="1.1" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="${isPivotCol ? '#8C5319' : '#7A4612'}" letter-spacing="2.2">GEN ${romanNumeral(g)}</text>
      <text x="${cx.toFixed(1)}" y="168" dx="0.25" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#5D4E3D" letter-spacing="0.5">${esc(genYears[g - 1] as string)} · ${cnt} ${cnt === 1 ? 'LIFE' : 'LIVES'}</text>
      <line x1="${(cx - 58).toFixed(1)}" y1="180" x2="${(cx + 58).toFixed(1)}" y2="180" stroke="${isPivotCol ? '#B57A2B' : '#1B2A41'}" stroke-width="${isPivotCol ? 1.8 : 1.25}" shape-rendering="crispEdges" />
    `);
  }

  // Sculptural Minard-grade braided warp & weft cubic Bézier threads with crisp vellum halo crossings
  const threadsCollateral: string[] = [];
  const threadsSpouse: string[] = [];
  const threadsDirect: string[] = [];

  for (const [parentId, childId] of archive.parentChildEdges) {
    const a = pos.get(parentId) as NodePos;
    const b = pos.get(childId) as NodePos;
    const parent = archive.byId.get(parentId) as PrintPerson;
    const child = archive.byId.get(childId) as PrintPerson;

    const x1 = a.cx + a.w / 2 - 1.5;
    const y1 = a.cy;
    const x2 = b.cx - b.w / 2 + 1.5;
    const y2 = b.cy;
    // Route edges crossing into title-block columns cleanly through the architectural gutter center
    const crossesGutter = x2 > titleBlockX - 20 && x1 < titleBlockX;
    const xMid = crossesGutter ? Math.min((x1 + x2) / 2, (x1 + titleBlockX) / 2 - 10) : (x1 + x2) / 2;
    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${xMid.toFixed(1)} ${y1.toFixed(1)}, ${xMid.toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

    if (parent.isDirectLine && child.isDirectLine) {
      threadsDirect.push(`
        <path d="${d}" fill="none" stroke="#F5EFE2" stroke-width="12.0" stroke-linecap="butt" opacity="0.98" />
        <path d="${d}" fill="none" stroke="#1B2A41" stroke-width="7.2" stroke-linecap="butt" opacity="0.95" />
        <path d="${d}" fill="none" stroke="#D89C56" stroke-width="1.8" stroke-linecap="butt" opacity="0.92" />
      `);
    } else if (parent.isSpouseAncestor && (child.isSpouseAncestor || child.isDirectDescendant)) {
      threadsSpouse.push(`
        <path d="${d}" fill="none" stroke="#F5EFE2" stroke-width="8.6" stroke-linecap="butt" opacity="0.96" />
        <path d="${d}" fill="none" stroke="#7A4612" stroke-width="4.6" stroke-linecap="butt" opacity="0.86" />
        <path d="${d}" fill="none" stroke="#DFAB64" stroke-width="1.25" stroke-linecap="butt" opacity="0.88" />
      `);
    } else {
      const palette = archive.branchByKey.get(child.branchKey) as NonNullable<
        ReturnType<typeof archive.branchByKey.get>
      >;
      threadsCollateral.push(`
        <path d="${d}" fill="none" stroke="#F5EFE2" stroke-width="5.2" stroke-linecap="butt" opacity="0.92" />
        <path d="${d}" fill="none" stroke="${palette.soft}" stroke-width="2.2" stroke-linecap="butt" opacity="0.62" />
      `);
    }
  }

  // Vertical double-gold marriage clasps between strictly adjacent spouses
  const spouseClasps: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NodePos;
    const b = pos.get(bId) as NodePos;
    const isFocalUnion = a.isFocal && b.isFocal;
    const topNode = a.cy < b.cy ? a : b;
    const botNode = a.cy < b.cy ? b : a;
    const y1 = topNode.cy + topNode.h / 2;
    const y2 = botNode.cy - botNode.h / 2;
    if (Math.abs(a.cx - b.cx) < 10 && y2 > y1 + 4) {
      const x = a.cx;
      const my = (y1 + y2) / 2;
      const strokeCol = isFocalUnion ? '#B57A2B' : '#9B7544';
      const railOffset = isFocalUnion ? 3.0 : 2.6;
      const sw = isFocalUnion ? 1.85 : 1.35;
      const dSize = isFocalUnion ? 6.2 : 5.2;
      const dStroke = isFocalUnion ? 1.65 : 1.35;
      spouseClasps.push(`
        <line x1="${(x - railOffset).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x - railOffset).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${strokeCol}" stroke-width="${sw}" />
        <line x1="${(x + railOffset).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x + railOffset).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${strokeCol}" stroke-width="${sw}" />
        <polygon points="${x.toFixed(1)},${(my - dSize).toFixed(1)} ${(x + dSize).toFixed(1)},${my.toFixed(1)} ${x.toFixed(1)},${(my + dSize).toFixed(1)} ${(x - dSize).toFixed(1)},${my.toFixed(1)}" fill="${isFocalUnion ? '#FFFDF8' : '#F5EFE2'}" stroke="${strokeCol}" stroke-width="${dStroke}" />
      `);
    }
  }

  // Museum-grade archival cards with rounded-corner branch bar, circular sepia portraits, full wrapped names
  const clipDefs: string[] = [];
  const cardsSvg: string[] = [];

  for (const p of archive.people) {
    const pt = pos.get(p.id) as NodePos;
    const palette = archive.branchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof archive.branchByKey.get>
    >;
    const x = pt.cx - pt.w / 2;
    const y = pt.cy - pt.h / 2;
    const borderCol = pt.isFocal ? '#B57A2B' : p.isDirectLine ? '#1B2A41' : palette.soft;
    const borderSw = pt.isFocal ? 2.2 : p.isDirectLine ? 1.5 : 1.0;
    const fillCol = pt.isFocal ? '#FFFDF8' : '#FCF9F2';

    // Symmetric double-gilded frame on focal cards; flush rounded-left branch bar seated cleanly inside border
    const barSvg = pt.isFocal
      ? `<rect x="${(x + 5).toFixed(1)}" y="${(y + 5).toFixed(1)}" width="${(pt.w - 10).toFixed(1)}" height="${pt.h - 10}" rx="1.5" fill="none" stroke="#DFBF88" stroke-width="0.95" />`
      : `<path d="M ${(x + 3.8).toFixed(1)} ${y.toFixed(1)} L ${(x + 3).toFixed(1)} ${y.toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${x.toFixed(1)} ${(y + 3).toFixed(1)} L ${x.toFixed(1)} ${(y + pt.h - 3).toFixed(1)} Q ${x.toFixed(1)} ${(y + pt.h).toFixed(1)} ${(x + 3).toFixed(1)} ${(y + pt.h).toFixed(1)} L ${(x + 3.8).toFixed(1)} ${(y + pt.h).toFixed(1)} Z" fill="${palette.main}" />`;

    let portraitSvg = '';
    let textLeftX = x + 16;
    let maxNameChars = pt.isFocal ? 24 : 25;

    if (p.portraitHref) {
      const pr = pt.isFocal ? 30 : 26;
      const imgR = pr - (pt.isFocal ? 3.2 : 2.6);
      const pcx = x + (pt.isFocal ? 16 : 14) + pr;
      const pcy = pt.cy;
      clipDefs.push(
        `<clipPath id="p4_clip_${esc(p.id)}"><circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${imgR.toFixed(1)}" /></clipPath>`
      );
      portraitSvg = `
        <circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${pr}" fill="#EAE0CC" stroke="${pt.isFocal ? '#B57A2B' : '#C28B41'}" stroke-width="${pt.isFocal ? 2.4 : 1.75}" />
        <image href="${esc(p.portraitHref)}" x="${(pcx - imgR).toFixed(1)}" y="${(pcy - imgR).toFixed(1)}" width="${(imgR * 2).toFixed(1)}" height="${(imgR * 2).toFixed(1)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p4_clip_${esc(p.id)})" filter="url(#sepiaCameo4)" />
        <circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${imgR.toFixed(1)}" fill="none" stroke="#1B2A41" stroke-width="0.75" opacity="0.42" />
      `;
      textLeftX = pcx + pr + 11;
      maxNameChars = pt.isFocal ? 18 : 17;
    }

    const nameLines = wrapTextLines(p.fullName, maxNameChars);
    const placeShort = (p.placeName.split(',')[0] ?? '').slice(0, p.portraitHref ? 20 : 26);
    const multi = nameLines.length - 1;
    const focalBoost = pt.isFocal ? 1 : 0;
    const nameFontSize = 16.5 + focalBoost * 1.5 - multi;
    const dateFontSize = 12 + focalBoost * 0.5;
    const placeFontSize = 12.5 + focalBoost * 0.5;
    const lineStep = 16.2 + focalBoost * 1.5;
    const dateGap = 17.5 + focalBoost * 1.5;
    const placeGap = 15.0 + focalBoost;
    const capH = nameFontSize * 0.72;
    const descH = placeShort ? placeFontSize * 0.22 : dateFontSize * 0.12;
    const blockH = capH + multi * lineStep + dateGap + (placeShort ? placeGap : 0) + descH;
    const l1Y = pt.cy - blockH / 2 + capH;
    const dateY = l1Y + multi * lineStep + dateGap;
    const placeY = dateY + placeGap;
    const nameWeight = pt.isFocal || p.isDirectLine ? 600 : 500;
    const nameMarkup = nameLines
      .map(
        (line, idx) =>
          `<text x="${textLeftX.toFixed(1)}" y="${(l1Y + idx * lineStep).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${nameFontSize}" font-weight="${nameWeight}" fill="#1B2A41">${esc(line)}</text>`
      )
      .join('\n');

    cardsSvg.push(`
      <g class="loom-card" data-id="${esc(p.id)}">
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pt.w.toFixed(1)}" height="${pt.h}" rx="3" fill="${fillCol}" stroke="none" filter="url(#cardShadow4)" />
        ${barSvg}
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pt.w.toFixed(1)}" height="${pt.h}" rx="3" fill="none" stroke="${borderCol}" stroke-width="${borderSw}" />
        ${portraitSvg}
        ${nameMarkup}
        <text x="${textLeftX.toFixed(1)}" y="${dateY.toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="${dateFontSize}" font-weight="500" fill="${palette.main}">${esc(p.lifespanLabel)}</text>
        ${placeShort ? `<text x="${textLeftX.toFixed(1)}" y="${placeY.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${placeFontSize}" fill="#6B5A45">${esc(placeShort)}</text>` : ''}
      </g>
    `);
  }

  // Swiss/Beaux-Arts Title Block: Lives per Generation bar chart aligned flush to panel margins
  const maxGenCount = Math.max(1, ...genCounts);
  const visibleCounts = genCounts.slice(0, 12);
  const chartAvailW = titleBlockW - 36 - 472;
  const barW = Math.max(14, Math.min(30, Math.floor(chartAvailW / Math.max(1, visibleCounts.length)) - 14));
  const barStep =
    visibleCounts.length > 1 ? Math.min(52, (chartAvailW - barW) / (visibleCounts.length - 1)) : barW;
  const barChartSvg = visibleCounts
    .map((cnt, idx) => {
      const bx = idx * barStep;
      const bh = Math.max(4, Math.round((cnt / maxGenCount) * 78));
      const by = 86 - bh;
      const isPivot = idx + 1 === pivotGen;
      const cxBar = bx + barW / 2;
      return `
        <rect x="${bx.toFixed(1)}" y="${by}" width="${barW}" height="${bh}" fill="${isPivot ? '#8C5319' : '#1B2A41'}" opacity="${isPivot ? 0.94 : 0.84}" />
        <text x="${cxBar.toFixed(1)}" y="${by - 6}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="${isPivot ? '#8C5319' : '#1B2A41'}">${cnt}</text>
        <text x="${cxBar.toFixed(1)}" y="104" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="10.5" font-weight="${isPivot ? 600 : 500}" fill="${isPivot ? '#8C5319' : '#6B5A45'}">${romanNumeral(idx + 1)}</text>
      `;
    })
    .join('\n');
  const chartBaseW = visibleCounts.length > 1 ? (visibleCounts.length - 1) * barStep + barW : barW;

  // Accurate 0"–5" 1:1 physical print sizing ruler (100px = 1" at 3600×2400)
  const rulerTicks: string[] = [];
  for (let i = 0; i <= 20; i += 1) {
    const rx = i * 25;
    const isInch = i % 4 === 0;
    const isHalf = i % 2 === 0;
    const th = isInch ? 15 : isHalf ? 10 : 5.5;
    rulerTicks.push(
      `<line x1="${rx}" y1="0" x2="${rx}" y2="${th}" stroke="#1B2A41" stroke-width="${isInch ? 1.6 : 0.9}" shape-rendering="crispEdges" />`
    );
    if (isInch) {
      rulerTicks.push(
        `<text x="${rx}" y="29" text-anchor="${i === 0 ? 'start' : i === 20 ? 'end' : 'middle'}" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="500" fill="#1B2A41">${i / 4}"</text>`
      );
    }
  }

  // Weighted thread legend reflecting actual double-ink weave + marriage clasp key (exact 0..54 edge alignment)
  const branchLegendRows = archive.branches.slice(0, 4).map((b, idx) => {
    const y = 40 + idx * 33;
    const lineMarkup =
      idx === 0
        ? `
          <line x1="3.5" y1="${y}" x2="50.5" y2="${y}" stroke="#1B2A41" stroke-width="7.0" stroke-linecap="round" />
          <line x1="3.5" y1="${y}" x2="50.5" y2="${y}" stroke="#D89C56" stroke-width="1.8" stroke-linecap="round" />
        `
        : idx === 1
          ? `
            <line x1="2.25" y1="${y}" x2="51.75" y2="${y}" stroke="#7A4612" stroke-width="4.5" stroke-linecap="round" />
            <line x1="2.25" y1="${y}" x2="51.75" y2="${y}" stroke="#DFAB64" stroke-width="1.2" stroke-linecap="round" />
          `
          : `<line x1="1.2" y1="${y}" x2="52.8" y2="${y}" stroke="${b.soft}" stroke-width="2.4" stroke-linecap="round" />`;
    return `
      ${lineMarkup}
      <text x="68" y="${y + 5}" font-family="${PRINT_SERIF_FONT}" font-size="15.5" font-weight="${idx === 0 ? 600 : 400}" fill="#1B2A41">${esc(b.label)}</text>
    `;
  });
  const claspLegendY = 40 + branchLegendRows.length * 33;
  const marriageLegendRow = `
    <line x1="0" y1="${claspLegendY - 2.6}" x2="54" y2="${claspLegendY - 2.6}" stroke="#B57A2B" stroke-width="1.35" />
    <line x1="0" y1="${claspLegendY + 2.6}" x2="54" y2="${claspLegendY + 2.6}" stroke="#B57A2B" stroke-width="1.35" />
    <polygon points="27,${claspLegendY - 5.2} 32.2,${claspLegendY} 27,${claspLegendY + 5.2} 21.8,${claspLegendY}" fill="#FCF9F2" stroke="#B57A2B" stroke-width="1.35" />
    <text x="68" y="${claspLegendY + 5}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="15" fill="#5D4E3D">Documented Marriage Union</text>
  `;

  const titleLines = wrapTextLines(archive.title, 34);
  const titleExtra = titleLines.length - 1;
  const titleFontSize = 44 - titleExtra * 6;
  const titleBaseY = 112 - titleExtra * 12;
  const subtitleY = 160 + titleExtra * 22;
  const titleRuleY = 190 + titleExtra * 16;
  const titleMarkup = titleLines
    .map(
      (line, idx) =>
        `<text x="36" y="${titleBaseY + idx * 44}" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="600" fill="#1B2A41">${esc(line)}</text>`
    )
    .join('\n');

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <filter id="paperGrain4" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.68" numOctaves="3" stitchTiles="stitch" result="noise" />
        <feColorMatrix type="matrix" values="0 0 0 0 0.34  0 0 0 0 0.26  0 0 0 0 0.16  0 0 0 0.024 0" in="noise" result="coloredNoise" />
        <feComposite in="coloredNoise" in2="SourceGraphic" operator="over" />
      </filter>
      <filter id="sepiaCameo4">
        <feColorMatrix type="matrix" values="0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0" />
      </filter>
      <filter id="cardShadow4" x="-8%" y="-12%" width="116%" height="132%">
        <feDropShadow dx="0" dy="2.5" stdDeviation="3.2" flood-color="#1B2A41" flood-opacity="0.11" />
      </filter>
      <filter id="titleShadow4" x="-4%" y="-4%" width="108%" height="112%">
        <feDropShadow dx="0" dy="4" stdDeviation="6" flood-color="#1B2A41" flood-opacity="0.09" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="#F5EFE2" />
    <rect width="${W}" height="${H}" fill="transparent" filter="url(#paperGrain4)" />
    <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="#1B2A41" stroke-width="2.6" shape-rendering="crispEdges" />
    <rect x="54" y="54" width="${W - 108}" height="${H - 108}" fill="none" stroke="#7A4612" stroke-width="0.95" shape-rendering="crispEdges" />

    <text x="92" y="96" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="#7A4612" letter-spacing="3.5">KINLOOM SIGNATURE PLATE IV · BRAIDED ARCHITECTURAL LOOM LITHOGRAPH</text>
    <text x="3508" y="96" dx="2" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="500" fill="#1B2A41" letter-spacing="2">CHRONOLOGICAL FLOW ${esc(yearSpan)} · ${esc(physicalSizeLabel.toUpperCase())}</text>
    <line x1="92" y1="112" x2="3508" y2="112" stroke="#1B2A41" stroke-width="1.2" shape-rendering="crispEdges" />

    <g id="column-guides">${colGuides.join('\n')}</g>
    <g id="threads-collateral">${threadsCollateral.join('\n')}</g>
    <g id="threads-spouse">${threadsSpouse.join('\n')}</g>
    <g id="threads-direct">${threadsDirect.join('\n')}</g>
    <g id="spouse-clasps">${spouseClasps.join('\n')}</g>
    <g id="cards">${cardsSvg.join('\n')}</g>

    <g id="title-block" transform="translate(${titleBlockX}, ${titleBlockY})">
      <rect x="0" y="0" width="${titleBlockW}" height="${titleBlockH}" fill="#FCF9F2" stroke="#1B2A41" stroke-width="2.2" filter="url(#titleShadow4)" />
      <rect x="8" y="8" width="${titleBlockW - 16}" height="${titleBlockH - 16}" fill="none" stroke="#B57A2B" stroke-width="0.9" shape-rendering="crispEdges" />
      <path d="M 16 26 L 16 16 L 26 16 M ${titleBlockW - 26} 16 L ${titleBlockW - 16} 16 L ${titleBlockW - 16} 26 M 16 ${titleBlockH - 26} L 16 ${titleBlockH - 16} L 26 ${titleBlockH - 16} M ${titleBlockW - 26} ${titleBlockH - 16} L ${titleBlockW - 16} ${titleBlockH - 16} L ${titleBlockW - 16} ${titleBlockH - 26}" fill="none" stroke="#1B2A41" stroke-width="1.2" shape-rendering="crispEdges" />

      <text x="36" y="52" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#7A4612" letter-spacing="3">ARCHIVAL GENEALOGY LITHOGRAPH · NO. 04</text>
      ${titleMarkup}
      <text x="36" y="${subtitleY}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="19" fill="#4A3D2E">${esc(archive.subtitle)}</text>
      <line x1="36" y1="${titleRuleY}" x2="${titleBlockW - 36}" y2="${titleRuleY}" stroke="#1B2A41" stroke-width="1.2" shape-rendering="crispEdges" />

      <g transform="translate(36, ${titleRuleY + 30})">
        <text x="0" y="14" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">THREAD WEIGHTS</text>
        ${branchLegendRows.join('\n')}
        ${marriageLegendRow}
      </g>

      <line x1="436" y1="${titleRuleY + 18}" x2="436" y2="452" stroke="#C9B99B" stroke-width="1" shape-rendering="crispEdges" />

      <g transform="translate(472, ${titleRuleY + 30})">
        <text x="0" y="14" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">LIVES PER GENERATION (TOTAL ${archive.stats.peopleCount})</text>
        <g transform="translate(0, 56)">
          ${barChartSvg}
          <line x1="-2" y1="86.5" x2="${(chartBaseW + 2).toFixed(1)}" y2="86.5" stroke="#B5A486" stroke-width="1.2" shape-rendering="crispEdges" />
        </g>
      </g>

      <line x1="36" y1="470" x2="${titleBlockW - 36}" y2="470" stroke="#1B2A41" stroke-width="1.2" shape-rendering="crispEdges" />

      <g transform="translate(36, 504)">
        <text x="0" y="12" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">PRINT SIZING RULER (1:1 AT ${esc(physicalSizeLabel.toUpperCase())})</text>
        <g transform="translate(0, 28)">
          <line x1="-0.8" y1="0" x2="500.8" y2="0" stroke="#1B2A41" stroke-width="1.6" shape-rendering="crispEdges" />
          ${rulerTicks.join('\n')}
        </g>
        <text x="0" y="108" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#5A4B3A" letter-spacing="0.4">${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.portraitsCount} PORTRAITS${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} LIVING REDACTED` : ''}</text>
        <text x="0" y="134" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="#6B5A45">Kinloom Architectural Braided Lineage · Printed on Warm Rag</text>
      </g>

      ${renderBuiltWithKinloomBadge({ x: 810, y: 556, dark: false, scale: 1.65 })}
    </g>
  </svg>`;
}
