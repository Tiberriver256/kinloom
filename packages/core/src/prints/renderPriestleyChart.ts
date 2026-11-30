import {
  computeCenturySpans,
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  shortName,
  shortTitle,
  TNUM_ATTR,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintBranchPalette, PrintPerson } from './types.js';

interface PlacedLifespan {
  readonly person: PrintPerson;
  readonly track: number;
  readonly x1: number;
  readonly x2: number;
  readonly dispName: string;
  readonly labelX: number;
  readonly labelRight: number;
  readonly cameoRadius: number;
}

interface EraBand {
  readonly start: number;
  readonly end: number;
  readonly peakConcurrent: number;
  readonly isPeak: boolean;
}

function cleanBranchTitle(rawLabel: string): string {
  return rawLabel
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+(?:Line|Branch)$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function wrapBranchTitle(title: string): readonly string[] {
  if (title.length <= 12) {
    return [title];
  }
  const parts = title.split(' ');
  const ampPos = parts.indexOf('&');
  const splitAt = ampPos > 0 ? ampPos + 1 : Math.ceil(parts.length / 2);
  return [parts.slice(0, splitAt).join(' '), parts.slice(splitAt).join(' ')].filter(Boolean);
}

function computeHistoricalEras(
  yearMin: number,
  yearMax: number,
  intervals: readonly (readonly [number, number])[]
): readonly EraBand[] {
  const span = Math.max(10, yearMax - yearMin);
  const step = span >= 180 ? 50 : 25;
  const rawBands: Array<{
    readonly start: number;
    readonly end: number;
    readonly peakConcurrent: number;
    readonly personYears: number;
  }> = [];

  let cursor = yearMin;
  while (cursor < yearMax) {
    const nextAligned = Math.floor(cursor / step + 1) * step;
    const end = Math.min(yearMax, nextAligned);
    let peak = 0;
    for (let yr = cursor; yr <= end; yr += 5) {
      let count = 0;
      for (const [b, d] of intervals) {
        if (b <= yr && d >= yr) {
          count += 1;
        }
      }
      peak = Math.max(peak, count);
    }
    let personYears = 0;
    for (const [b, d] of intervals) {
      const ovStart = Math.max(cursor, b);
      const ovEnd = Math.min(end, d);
      if (ovEnd >= ovStart) {
        personYears += Math.max(1, ovEnd - ovStart);
      }
    }
    rawBands.push({ start: cursor, end, peakConcurrent: peak, personYears });
    cursor = end;
  }

  // Select at most one true PEAK ERA (breaking concurrency ties by total person-years)
  let peakIdx = -1;
  let bestPeak = 1;
  let bestPersonYears = -1;
  rawBands.forEach((band, idx) => {
    if (
      band.peakConcurrent > bestPeak ||
      (band.peakConcurrent === bestPeak && bestPeak > 1 && band.personYears > bestPersonYears)
    ) {
      bestPeak = band.peakConcurrent;
      bestPersonYears = band.personYears;
      peakIdx = idx;
    }
  });

  return rawBands.map((band, idx) => ({
    start: band.start,
    end: band.end,
    peakConcurrent: band.peakConcurrent,
    isPeak: idx === peakIdx,
  }));
}

export function renderPriestleyChartSvg(archive: PreparedPrintArchive, physicalSizeLabel: string): string {
  const W = 3600;
  const H = 2400;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      dark: false,
      plateNumber: 'II',
      plateTitle: 'Chart of Biography',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { yearMin, yearMax } = archive;
  const plotLeft = 336;
  const plotRight = 3476;
  const plotWidth = plotRight - plotLeft;
  const yearSpanNum = Math.max(10, yearMax - yearMin);
  const pxPerYear = plotWidth / yearSpanNum;
  const yearToX = (y: number): number => plotLeft + (y - yearMin) * pxPerYear;

  const plotTop = 326;
  const plotBottom = 2134;

  const isDenseArchive = archive.people.length > 80;
  const estScale = isDenseArchive ? 0.68 : archive.people.length > 45 ? 0.88 : 1.0;
  const maxDispLen = isDenseArchive ? 22 : 28;
  const minTrackHorizGap = isDenseArchive ? 18 : 26;

  // Single-pass O(N) bucketing by branchKey
  const membersByBranch = new Map<string, PrintPerson[]>(archive.branches.map((b) => [b.key, []]));
  for (const p of archive.people) {
    membersByBranch.get(p.branchKey)?.push(p);
  }

  const allIntervals: Array<readonly [number, number]> = [];
  const bandData: Array<{
    readonly branch: PrintBranchPalette;
    readonly placed: readonly PlacedLifespan[];
    readonly trackCount: number;
    readonly minYear: number | null;
    readonly maxYear: number | null;
  }> = [];
  let totalTracks = 0;

  for (const branch of archive.branches) {
    const members = (membersByBranch.get(branch.key) ?? []).sort(
      (a, b) => (a.birthYear ?? yearMin) - (b.birthYear ?? yearMin) || a.fullName.localeCompare(b.fullName)
    );

    const tracks: number[] = [];
    const placed: PlacedLifespan[] = [];
    let bandMin: number | null = null;
    let bandMax: number | null = null;

    for (const p of members) {
      if (p.birthYear !== null) {
        bandMin = bandMin === null ? p.birthYear : Math.min(bandMin, p.birthYear);
      }
      if (p.deathYear !== null) {
        bandMax = bandMax === null ? p.deathYear : Math.max(bandMax, p.deathYear);
      }
      const bYr = p.birthYear ?? yearMin + Math.floor(yearSpanNum * 0.25);
      const dYr = Math.max(bYr, p.deathYear ?? bYr + 60);
      allIntervals.push([bYr, dYr]);

      const rawX1 = yearToX(bYr);
      const x1 = Math.max(plotLeft + 4, Math.min(plotRight - 20, rawX1));
      const x2 = Math.min(plotRight - 4, Math.max(x1 + 14, yearToX(dYr)));
      const isFocal = p.isFocal || p.isFocalSpouse;
      const dispName = shortName(p.fullName, maxDispLen);
      const cameoRadius = p.portraitHref ? (isFocal ? 18 : p.isDirectLine ? 15.5 : 14) : 0;
      const effCameoR = cameoRadius * estScale;
      const estCameoCx = p.portraitHref ? Math.max(plotLeft + effCameoR + 4, x1 - effCameoR - 6.5) : null;

      const nameWidth = dispName.length * ((isFocal ? 9.6 : 8.8) * estScale);
      const dateWidth = p.lifespanLabel.length * (7.5 * estScale) + 8;
      const textWidth = nameWidth + dateWidth + 14;

      const startPad = p.portraitHref ? 5 : p.birthApprox ? 2 : 4;
      const minStartLabelX =
        estCameoCx !== null ? Math.max(x1 + startPad, estCameoCx + effCameoR + 7) : x1 + startPad;
      const labelX = Math.min(minStartLabelX, Math.max(plotLeft + 6, plotRight - textWidth - 8));

      const barLeftEdge = p.birthApprox ? Math.max(plotLeft + 2, x1 - 18) : x1 - 3;
      const barRightEdge = p.deathApprox ? Math.min(plotRight - 2, x2 + 18) : x2 + 4;
      const cameoLeftEdge = estCameoCx !== null ? estCameoCx - effCameoR - 5 : barLeftEdge;

      const occLeft = Math.min(barLeftEdge, labelX, cameoLeftEdge) - 4;
      const occRight = Math.max(barRightEdge, labelX + textWidth) + 10;

      let chosen = -1;
      for (let t = 0; t < tracks.length; t += 1) {
        if ((tracks[t] as number) + minTrackHorizGap <= occLeft) {
          chosen = t;
          break;
        }
      }
      if (chosen === -1) {
        chosen = tracks.length;
        tracks.push(occRight);
      } else {
        tracks[chosen] = occRight;
      }
      placed.push({
        person: p,
        track: chosen,
        x1,
        x2,
        dispName,
        labelX,
        labelRight: labelX + textWidth,
        cameoRadius,
      });
    }

    const trackCount = Math.max(2, tracks.length);
    totalTracks += trackCount;
    bandData.push({ branch, placed, trackCount, minYear: bandMin, maxYear: bandMax });
  }

  const bandGap = isDenseArchive ? 16 : 22;
  const usableH = plotBottom - plotTop - bandGap * Math.max(0, bandData.length - 1);
  const trackStep = usableH / Math.max(1, totalTracks);

  let minInnerStep = Infinity;
  for (const bd of bandData) {
    const bh = bd.trackCount * trackStep;
    const padV = bh < 64 ? 10 : 18;
    minInnerStep = Math.min(minInnerStep, (bh - padV) / bd.trackCount);
  }
  const denseScale = Math.min(1, Math.max(0.56, (minInnerStep - 3.6) / 29.5));

  let curY = plotTop;
  const pos = new Map<
    string,
    PlacedLifespan & {
      readonly y: number;
      readonly barH: number;
      readonly innerStep: number;
      readonly color: string;
      readonly spanLeft: number;
      readonly spanRight: number;
    }
  >();
  const bandFrames: Array<{
    readonly branch: PrintBranchPalette;
    readonly count: number;
    readonly minYear: number | null;
    readonly maxYear: number | null;
    readonly yTop: number;
    readonly yBottom: number;
  }> = [];

  for (const bd of bandData) {
    const bh = bd.trackCount * trackStep;
    const padTop = bh < 64 ? 6 : 11;
    const padBottom = bh < 64 ? 4 : 8;
    const innerStep = (bh - padTop - padBottom) / bd.trackCount;
    bandFrames.push({
      branch: bd.branch,
      count: bd.placed.length,
      minYear: bd.minYear,
      maxYear: bd.maxYear,
      yTop: curY,
      yBottom: curY + bh,
    });
    for (const item of bd.placed) {
      const y = curY + padTop + (item.track + 0.68) * innerStep;
      const isFocal = item.person.isFocal || item.person.isFocalSpouse;
      const barH = (isFocal ? 9.0 : item.person.isDirectLine ? 7.6 : 6.6) * denseScale;
      pos.set(item.person.id, {
        ...item,
        y,
        barH,
        innerStep,
        color: bd.branch.main,
        spanLeft: Math.min(item.x1, item.labelX) - 10,
        spanRight: Math.max(item.x2, item.labelRight) + 10,
      });
    }
    curY += bh + bandGap;
  }

  // Generalized historical era washes derived from archive timeline & peak concurrency
  const eras = computeHistoricalEras(yearMin, yearMax, allIntervals);
  const eraSvg = eras
    .map((era, idx) => {
      const x1 = yearToX(era.start);
      const x2 = yearToX(era.end);
      const w = x2 - x1;
      const mx = (x1 + x2) / 2;
      const fill = era.isPeak ? '#D8B074' : idx % 2 === 0 ? '#EFE7D6' : '#F8F3E8';
      const opacity = era.isPeak ? 0.17 : idx % 2 === 0 ? 0.42 : 0.22;
      const eraCaption = era.isPeak
        ? w < 145
          ? `PEAK · ${era.start}–${era.end}`
          : `PEAK ERA · ${era.start}–${era.end}`
        : `${era.start}–${era.end}`;
      return `
        <rect x="${x1.toFixed(1)}" y="${plotTop}" width="${w.toFixed(1)}" height="${plotBottom - plotTop}" fill="${fill}" opacity="${opacity}" />
        ${
          era.isPeak
            ? `<rect x="${x1.toFixed(1)}" y="${(plotTop - 23.3).toFixed(1)}" width="${w.toFixed(1)}" height="22.6" fill="#D8B074" opacity="0.22" />
               <line x1="${x1.toFixed(1)}" y1="${(plotTop - 23.3).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(plotTop - 0.7).toFixed(1)}" stroke="#B57A2B" stroke-width="0.85" opacity="0.55" />
               <line x1="${x2.toFixed(1)}" y1="${(plotTop - 23.3).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(plotTop - 0.7).toFixed(1)}" stroke="#B57A2B" stroke-width="0.85" opacity="0.55" />`
            : ''
        }
        ${w >= 54 ? `<text x="${mx.toFixed(1)}" dx="0.6" y="${(era.isPeak ? plotTop - 7.9 : plotTop - 8.3).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${era.isPeak ? 11.2 : 10.5}" font-weight="${era.isPeak ? 600 : 500}" fill="${era.isPeak ? '#7A4612' : '#7A654D'}" letter-spacing="1.1" ${TNUM_ATTR}>${esc(eraCaption)}</text>` : ''}
      `;
    })
    .join('\n');

  // Decade & half-decade grid lines + engraved tick rulers (top and bottom)
  const gridStep = yearSpanNum > 140 ? 10 : 5;
  const labelEvery = yearSpanNum > 220 ? 20 : 10;
  const gridSvg: string[] = [];
  for (let yr = yearMin; yr <= yearMax; yr += gridStep) {
    const x = yearToX(yr);
    const isCentury = yr % 100 === 0;
    const isHalf = yr % 50 === 0;
    const showLabel =
      yr === yearMax
        ? yearMax % labelEvery === 0 ||
          (yearMax - Math.floor(yearMax / labelEvery) * labelEvery) * pxPerYear >= 38
        : yr % labelEvery === 0;
    const tickH = isCentury ? 12 : isHalf ? 8.5 : 5.5;
    gridSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isCentury ? '#7A6347' : isHalf ? '#B29C7D' : '#D3C5AE'}" stroke-width="${isCentury ? 1.4 : isHalf ? 0.9 : 0.55}" ${!isHalf ? 'stroke-dasharray="2,4"' : ''} opacity="${isCentury ? 0.85 : 0.62}" />
      <line x1="${x.toFixed(1)}" y1="${(plotTop - 24 - tickH).toFixed(1)}" x2="${x.toFixed(1)}" y2="${plotTop - 24}" stroke="#1B2A41" stroke-width="${isCentury ? 1.75 : isHalf ? 1.3 : 0.85}" />
      <line x1="${x.toFixed(1)}" y1="${plotBottom + 8}" x2="${x.toFixed(1)}" y2="${(plotBottom + 8 + tickH).toFixed(1)}" stroke="#1B2A41" stroke-width="${isCentury ? 1.75 : isHalf ? 1.3 : 0.85}" />
      ${
        showLabel
          ? `<text x="${x.toFixed(1)}" y="${(plotTop - 43.0).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14.5 : 12.5}" font-weight="${isCentury ? 600 : 400}" fill="${isCentury ? '#1B2A41' : '#3E352B'}" ${TNUM_ATTR}>${yr}</text>
             <text x="${x.toFixed(1)}" y="${(plotBottom + 38.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14.5 : 12.5}" font-weight="${isCentury ? 600 : 400}" fill="${isCentury ? '#1B2A41' : '#3E352B'}" ${TNUM_ATTR}>${yr}</text>`
          : ''
      }
    `);
  }

  // Double-engraved century headers (top and bottom) with vertical dividers terminated cleanly at inner rules
  const centuries = computeCenturySpans(yearMin, yearMax);
  const centurySvg = centuries
    .map((c, idx) => {
      const x1 = yearToX(c.start);
      const x2 = yearToX(c.end);
      const w = x2 - x1;
      const mx = (x1 + x2) / 2;
      const divider =
        idx > 0
          ? `<line x1="${x1.toFixed(1)}" y1="${plotTop - 88}" x2="${x1.toFixed(1)}" y2="${plotTop - 60}" stroke="#7A4612" stroke-width="1.05" opacity="0.72" />
             <line x1="${x1.toFixed(1)}" y1="${plotBottom + 48}" x2="${x1.toFixed(1)}" y2="${plotBottom + 76}" stroke="#7A4612" stroke-width="1.05" opacity="0.72" />`
          : '';
      const label = w < 140 ? c.label.replace(' CENTURY', ' C.') : c.label;
      return `
        ${divider}
        ${
          w >= 56
            ? `<text x="${mx.toFixed(1)}" dx="1.6" y="${(plotTop - 68.4).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${w < 110 ? 13.5 : 16}" font-weight="700" fill="#7A4612" letter-spacing="${w < 110 ? 1.8 : 3.4}">${esc(label)}</text>
               <text x="${mx.toFixed(1)}" dx="1.6" y="${(plotBottom + 67.6).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${w < 110 ? 13.5 : 16}" font-weight="700" fill="#7A4612" letter-spacing="${w < 110 ? 1.8 : 3.4}">${esc(label)}</text>`
            : ''
        }
      `;
    })
    .join('\n');

  // Left band headers: adaptive vertical density so even 2-track bands never overflow
  const bandBoxX = 72;
  const bandBoxW = plotLeft - bandBoxX - 14;
  const bandCenterX = bandBoxX + bandBoxW / 2;
  const bandFrameSvg = bandFrames
    .map((bf) => {
      const bh = bf.yBottom - bf.yTop;
      const midY = (bf.yTop + bf.yBottom) / 2;
      const cleanTitle = cleanBranchTitle(bf.branch.label);
      const compactBand = bh < 88;
      const ultraCompactBand = bh < 56;
      const titleLines = compactBand ? [shortTitle(cleanTitle, 18)] : wrapBranchTitle(cleanTitle);
      const lifeLabel = compactBand
        ? `${bf.count} ${bf.count === 1 ? 'Life' : 'Lives'}`
        : `${bf.count} Documented ${bf.count === 1 ? 'Life' : 'Lives'}`;
      const bandSpan = formatYearSpan(bf.minYear, bf.maxYear);
      const subtitleText =
        bf.minYear !== null || bf.maxYear !== null ? `${lifeLabel} · ${bandSpan}` : lifeLabel;

      const titleFontSize = ultraCompactBand ? 15.0 : compactBand ? 17.5 : 21.0;
      const subFontSize = ultraCompactBand ? 11.2 : compactBand ? 12.2 : 13.5;

      let headerInterior: string;
      if (ultraCompactBand) {
        headerInterior = `
          <text x="${bandCenterX.toFixed(1)}" dx="0.8" y="${(midY - 2.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="700" fill="${bf.branch.main}" letter-spacing="1.5">${esc(titleLines[0] as string)}</text>
          <text x="${bandCenterX.toFixed(1)}" y="${(midY + 13.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${subFontSize}" fill="#4E4032" ${TNUM_ATTR}>${esc(subtitleText)}</text>
        `;
      } else {
        const lineStep = compactBand ? 20 : 25;
        const titleStartY = titleLines.length === 2 ? midY - 21 : compactBand ? midY - 7 : midY - 10;
        const titleBlock = titleLines
          .map(
            (line, li) =>
              `<text x="${bandCenterX.toFixed(1)}" dx="1.0" y="${(titleStartY + li * lineStep).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="700" fill="${bf.branch.main}" letter-spacing="2.0">${esc(line)}</text>`
          )
          .join('\n');
        const ruleY = titleLines.length === 2 ? midY + 12 : midY + 3;
        const subY = ruleY + (compactBand ? 15 : 19);
        headerInterior = `
          ${titleBlock}
          <line x1="${(bandCenterX - 32).toFixed(1)}" y1="${ruleY.toFixed(1)}" x2="${(bandCenterX + 32).toFixed(1)}" y2="${ruleY.toFixed(1)}" stroke="${bf.branch.main}" stroke-width="0.9" opacity="0.48" />
          <text x="${bandCenterX.toFixed(1)}" y="${subY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${subFontSize}" fill="#4E4032" ${TNUM_ATTR}>${esc(subtitleText)}</text>
        `;
      }

      return `
        <rect x="${bandBoxX}" y="${bf.yTop.toFixed(1)}" width="${bandBoxW}" height="${bh.toFixed(1)}" fill="${bf.branch.tint}" stroke="#C5B393" stroke-width="0.9" />
        <rect x="${bandBoxX}" y="${bf.yTop.toFixed(1)}" width="5" height="${bh.toFixed(1)}" fill="${bf.branch.main}" />
        <line x1="${bandBoxX}" y1="${bf.yTop.toFixed(1)}" x2="${plotRight}" y2="${bf.yTop.toFixed(1)}" stroke="#8B7455" stroke-width="1.15" />
        <line x1="${bandBoxX}" y1="${bf.yBottom.toFixed(1)}" x2="${plotRight}" y2="${bf.yBottom.toFixed(1)}" stroke="#8B7455" stroke-width="1.15" />
        ${headerInterior}
      `;
    })
    .join('\n');

  // Delicate vertical hairline parent-to-child birth drop-lines anchored cleanly at bar edges
  const dropLinesSvg: string[] = [];
  for (const [parentId, childId] of archive.parentChildEdges) {
    const pNode = pos.get(parentId) as NonNullable<ReturnType<typeof pos.get>>;
    const cNode = pos.get(childId) as NonNullable<ReturnType<typeof pos.get>>;
    const x = cNode.x1;
    const isDirect = cNode.person.isDirectLine && pNode.person.isDirectLine;
    const dir = cNode.y >= pNode.y ? 1 : -1;
    const capExt = Math.min(4.0, 3.8 * denseScale);
    const pEdgeY = pNode.y + dir * (pNode.barH / 2);
    const cEdgeY = cNode.y - dir * (cNode.barH / 2 + (cNode.person.birthApprox ? 1.0 : capExt + 0.4));
    dropLinesSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${pEdgeY.toFixed(1)}" x2="${x.toFixed(1)}" y2="${cEdgeY.toFixed(1)}" stroke="${isDirect ? '#1B2A41' : '#8C7355'}" stroke-width="${isDirect ? 1.15 : 0.8}" stroke-dasharray="${isDirect ? 'none' : '2.5,3'}" opacity="${isDirect ? 0.34 : 0.22}" />
      <circle cx="${x.toFixed(1)}" cy="${pEdgeY.toFixed(1)}" r="${isDirect ? 2.1 : 1.7}" fill="${isDirect ? '#1B2A41' : '#8C7355'}" stroke="#FCF9F2" stroke-width="0.85" opacity="${isDirect ? 0.82 : 0.64}" />
    `);
  }

  // Gilded diamond marriage markers positioned cleanly between spouses' bars with pre-filtered X-overlap nudging
  const marriageYearByPair = new Map<string, number>();
  for (const ev of archive.marriageEvents) {
    const [p1, p2] = ev.pair;
    marriageYearByPair.set(p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`, ev.year);
  }
  const allPlacedNodes = [...pos.values()];
  const boxPadTop = 22 * denseScale;

  const marriageSvg: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NonNullable<ReturnType<typeof pos.get>>;
    const b = pos.get(bId) as NonNullable<ReturnType<typeof pos.get>>;
    const knownYear = marriageYearByPair.get(aId < bId ? `${aId}|${bId}` : `${bId}|${aId}`);
    const aBirth = a.person.birthYear ?? yearMin;
    const bBirth = b.person.birthYear ?? yearMin;
    const overlapStart = Math.max(aBirth, bBirth) + 22;
    const overlapEnd = Math.min(a.person.deathYear ?? yearMax, b.person.deathYear ?? yearMax);
    const yr =
      knownYear ??
      (overlapEnd > overlapStart ? (overlapStart + overlapEnd) / 2 : Math.max(aBirth, bBirth) + 20);
    const x = Math.max(plotLeft + 8, Math.min(plotRight - 8, yearToX(yr)));
    const topNode = a.y <= b.y ? a : b;
    const botNode = a.y <= b.y ? b : a;
    const yStart = topNode.y + topNode.barH / 2 + 1;
    const yEnd = botNode.y - botNode.barH / 2 - 1;
    const midY = (yStart + yEnd) / 2;
    const lo = Math.min(midY, yStart + 7);
    const hi = Math.max(midY, yEnd - 7);

    const nearbyVerticals: Array<readonly [number, number]> = [];
    for (const node of allPlacedNodes) {
      if (x >= node.spanLeft && x <= node.spanRight && node.y >= yStart - 30 && node.y <= yEnd + 30) {
        nearbyVerticals.push([node.y - node.barH / 2 - boxPadTop, node.y + node.barH / 2 + 5]);
      }
    }

    let my = midY;
    if (nearbyVerticals.length > 0) {
      let bestClearance = -1;
      for (const offset of [0, -12, 12, -24, 24]) {
        const candY = Math.max(lo, Math.min(hi, midY + offset));
        let minDist = 999;
        for (const [boxTop, boxBot] of nearbyVerticals) {
          const dist = candY < boxTop ? boxTop - candY : candY > boxBot ? candY - boxBot : 0;
          if (dist < minDist) {
            minDist = dist;
          }
        }
        if (minDist > bestClearance) {
          bestClearance = minDist;
          my = candY;
        }
      }
    }

    const dR = Math.max(4.2, 5.5 * denseScale);
    marriageSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${yStart.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yEnd.toFixed(1)}" stroke="#B57A2B" stroke-width="1.0" stroke-dasharray="2,2.5" opacity="0.50" />
      <polygon points="${x.toFixed(1)},${(my - dR).toFixed(1)} ${(x + dR).toFixed(1)},${my.toFixed(1)} ${x.toFixed(1)},${(my + dR).toFixed(1)} ${(x - dR).toFixed(1)},${my.toFixed(1)}" fill="#FCF9F2" stroke="#B57A2B" stroke-width="1.3" />
      <circle cx="${x.toFixed(1)}" cy="${my.toFixed(1)}" r="1.4" fill="#B57A2B" />
    `);
  }

  // Sculptural engraved lifespan bars, sepia portrait cameos, and crisp stock-haloed typography
  const clipDefs: string[] = [];
  const barsSvg: string[] = [];
  for (const p of archive.people) {
    const item = pos.get(p.id) as NonNullable<ReturnType<typeof pos.get>>;
    const { x1, x2, y, barH, innerStep, color, dispName, labelX, cameoRadius } = item;
    const isFocal = p.isFocal || p.isFocalSpouse;
    const barW = Math.max(12, x2 - x1);
    const barColor = isFocal ? '#A66A1E' : color;
    const capColor = isFocal ? '#6E420D' : color;
    const capExt = Math.min(4.0, 3.8 * denseScale);
    const capSw = Math.max(1.4, 2.0 * denseScale);

    let portraitSvg = '';
    if (p.portraitHref && cameoRadius > 0) {
      const pr = Math.max(6.5, Math.min(cameoRadius * denseScale, innerStep * 0.42));
      const cameoCx = Math.max(plotLeft + pr + 4, x1 - pr - 6.5);
      const pcy = y;
      const innerR = Math.max(4, pr - 1.9);
      clipDefs.push(
        `<clipPath id="p2_clip_${esc(p.id)}"><circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${innerR.toFixed(1)}" /></clipPath>`
      );
      portraitSvg = `
        <circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${(pr + 1.3).toFixed(1)}" fill="#FCF9F2" />
        <circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${pr.toFixed(1)}" fill="#FAF6EC" stroke="#B57A2B" stroke-width="${isFocal ? 2.0 : 1.4}" />
        <image href="${esc(p.portraitHref)}" x="${(cameoCx - innerR).toFixed(1)}" y="${(pcy - innerR).toFixed(1)}" width="${(innerR * 2).toFixed(1)}" height="${(innerR * 2).toFixed(1)}" preserveAspectRatio="xMidYMid slice" clip-path="url(#p2_clip_${esc(p.id)})" filter="url(#sepiaCameo2)" />
        <circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${innerR.toFixed(1)}" fill="none" stroke="${capColor}" stroke-width="0.55" opacity="0.55" />
      `;
    }

    const approxLeftX2 = Math.max(plotLeft + 4, x1 - 14.4 * denseScale);
    const approxRightX2 = Math.min(plotRight - 4, x2 + 14.4 * denseScale);
    const leftEnd = p.birthApprox
      ? `<line x1="${(x1 - 2.2).toFixed(1)}" y1="${y.toFixed(1)}" x2="${approxLeftX2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${capColor}" stroke-width="${capSw.toFixed(1)}" stroke-dasharray="2.2,2.2" />
         <circle cx="${Math.max(plotLeft + 2.5, approxLeftX2 - 3.2).toFixed(1)}" cy="${y.toFixed(1)}" r="1.0" fill="${capColor}" opacity="0.78" />`
      : `<line x1="${x1.toFixed(1)}" y1="${(y - barH / 2 - capExt).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(y + barH / 2 + capExt).toFixed(1)}" stroke="${capColor}" stroke-width="${capSw.toFixed(1)}" />`;
    const rightEnd = p.deathApprox
      ? `<line x1="${(x2 + 2.2).toFixed(1)}" y1="${y.toFixed(1)}" x2="${approxRightX2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${capColor}" stroke-width="${capSw.toFixed(1)}" stroke-dasharray="2.2,2.2" />
         <circle cx="${Math.min(plotRight - 2.5, approxRightX2 + 3.2).toFixed(1)}" cy="${y.toFixed(1)}" r="1.0" fill="${capColor}" opacity="0.78" />`
      : `<line x1="${x2.toFixed(1)}" y1="${(y - barH / 2 - capExt).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(y + barH / 2 + capExt).toFixed(1)}" stroke="${capColor}" stroke-width="${capSw.toFixed(1)}" />`;

    const nameSize = Math.max(9.8, (isFocal ? 16.8 : p.isDirectLine ? 15.6 : 14.8) * denseScale);
    const dateSize = Math.max(8.8, 12.4 * denseScale);
    const labelGap = Math.max(3.6, 9.2 * denseScale);
    const labelY = y - barH / 2 - labelGap;

    barsSvg.push(`
      <g class="lifespan-bar" data-id="${esc(p.id)}">
        ${portraitSvg}
        <rect x="${x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${barColor}" rx="1.2" ${isFocal ? 'stroke="#6E420D" stroke-width="0.85"' : ''} />
        ${
          isFocal
            ? `<rect x="${(x1 + 1.5).toFixed(1)}" y="${(y - barH * 0.14).toFixed(1)}" width="${Math.max(4, barW - 3).toFixed(1)}" height="${(barH * 0.28).toFixed(1)}" fill="#FBF3DF" opacity="0.88" />`
            : `<line x1="${(x1 + 1).toFixed(1)}" y1="${(y - barH / 2 + 1.0).toFixed(1)}" x2="${(x1 + barW - 1).toFixed(1)}" y2="${(y - barH / 2 + 1.0).toFixed(1)}" stroke="#FFFFFF" stroke-width="0.9" opacity="0.26" />`
        }
        ${leftEnd}
        ${rightEnd}
        <text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="${isFocal || p.isDirectLine ? 600 : 500}" fill="#1B2A41" paint-order="stroke fill" stroke="#FCF9F2" stroke-width="4.2" stroke-linejoin="round">${esc(dispName)} <tspan dx="3.2" font-family="${PRINT_MONO_FONT}" font-size="${dateSize.toFixed(1)}" font-weight="400" fill="#5E4D3B" ${TNUM_ATTR}>${esc(p.lifespanLabel)}</tspan></text>
      </g>
    `);
  }

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const fullTitle = `A CHART OF BIOGRAPHY · ${archive.title.toUpperCase()}`;
  const titleFontSize = Math.min(54, Math.max(32, Math.floor(3320 / Math.max(1, fullTitle.length * 0.62))));

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <filter id="paperGrain2" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="3" stitchTiles="stitch" result="noise" />
        <feColorMatrix type="matrix" values="0 0 0 0 0.30  0 0 0 0 0.24  0 0 0 0 0.16  0 0 0 0.022 0" in="noise" result="coloredNoise" />
        <feComposite in="coloredNoise" in2="SourceGraphic" operator="over" />
      </filter>
      <filter id="sepiaCameo2">
        <feColorMatrix type="matrix" values="0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="#FAF6EC" />
    <rect width="${W}" height="${H}" fill="transparent" filter="url(#paperGrain2)" />

    <rect x="38" y="38" width="${W - 76}" height="${H - 76}" fill="none" stroke="#1B2A41" stroke-width="3.0" />
    <rect x="48" y="48" width="${W - 96}" height="${H - 96}" fill="none" stroke="#7A4612" stroke-width="1.0" />
    <rect x="54" y="54" width="${W - 108}" height="${H - 108}" fill="none" stroke="#C9B99B" stroke-width="0.6" />
    <rect x="48" y="48" width="12" height="12" fill="none" stroke="#7A4612" stroke-width="1.0" />
    <rect x="${W - 60}" y="48" width="12" height="12" fill="none" stroke="#7A4612" stroke-width="1.0" />
    <rect x="48" y="${H - 60}" width="12" height="12" fill="none" stroke="#7A4612" stroke-width="1.0" />
    <rect x="${W - 60}" y="${H - 60}" width="12" height="12" fill="none" stroke="#7A4612" stroke-width="1.0" />

    <g id="header">
      <text x="${W / 2}" dx="2.1" y="96" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="500" fill="#7A4612" letter-spacing="4.2">KINLOOM ARCHIVAL PLATE II · AFTER JOSEPH PRIESTLEY (1765) · UNIFORM CHRONOLOGICAL SCALE</text>
      <text x="${W / 2}" dx="1.0" y="156" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="600" fill="#1B2A41" letter-spacing="2.0">${esc(fullTitle)}</text>
      <text x="${W / 2}" y="194" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="21" fill="#4A3D2E">${esc(archive.subtitle)}</text>
    </g>

    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="#FCF9F2" />
    <line x1="${plotLeft}" y1="${plotTop - 92}" x2="${plotRight}" y2="${plotTop - 92}" stroke="#1B2A41" stroke-width="1.2" />
    <line x1="${plotLeft}" y1="${plotTop - 88}" x2="${plotRight}" y2="${plotTop - 88}" stroke="#7A4612" stroke-width="0.7" />
    <line x1="${plotLeft}" y1="${plotTop - 60}" x2="${plotRight}" y2="${plotTop - 60}" stroke="#7A4612" stroke-width="0.8" />
    <line x1="${plotLeft}" y1="${plotTop - 24}" x2="${plotRight}" y2="${plotTop - 24}" stroke="#1B2A41" stroke-width="1.3" />

    <line x1="${plotLeft}" y1="${plotBottom + 8}" x2="${plotRight}" y2="${plotBottom + 8}" stroke="#1B2A41" stroke-width="1.3" />
    <line x1="${plotLeft}" y1="${plotBottom + 48}" x2="${plotRight}" y2="${plotBottom + 48}" stroke="#7A4612" stroke-width="0.8" />
    <line x1="${plotLeft}" y1="${plotBottom + 76}" x2="${plotRight}" y2="${plotBottom + 76}" stroke="#7A4612" stroke-width="0.7" />
    <line x1="${plotLeft}" y1="${plotBottom + 80}" x2="${plotRight}" y2="${plotBottom + 80}" stroke="#1B2A41" stroke-width="1.2" />

    <g id="eras">${eraSvg}</g>
    <g id="grid">${gridSvg.join('\n')}</g>
    <g id="centuries">${centurySvg}</g>
    <g id="bands">${bandFrameSvg}</g>
    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="none" stroke="#1B2A41" stroke-width="1.5" />
    <g id="droplines">${dropLinesSvg.join('\n')}</g>
    <g id="marriages">${marriageSvg.join('\n')}</g>
    <g id="bars">${barsSvg.join('\n')}</g>

    <g id="colophon">
      <line x1="72" y1="2236" x2="3528" y2="2236" stroke="#1B2A41" stroke-width="1.3" />
      <line x1="72" y1="2240" x2="3528" y2="2240" stroke="#C9B99B" stroke-width="0.7" />
      <text x="72" y="2274" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="1.6">COPPERPLATE KEY</text>

      <rect x="72" y="2301" width="44" height="8" fill="#1B2A41" rx="1" />
      <line x1="72" y1="2296" x2="72" y2="2314" stroke="#1B2A41" stroke-width="2.0" />
      <line x1="116" y1="2296" x2="116" y2="2314" stroke="#1B2A41" stroke-width="2.0" />
      <text x="128" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Exact dates</text>

      <circle cx="238.15" cy="2305" r="1.05" fill="#7A4612" opacity="0.78" />
      <line x1="253.6" y1="2305" x2="241.6" y2="2305" stroke="#7A4612" stroke-width="2.0" stroke-dasharray="2.4,2.4" />
      <rect x="256" y="2301" width="38" height="8" fill="#7A4612" rx="1" />
      <line x1="296.4" y1="2305" x2="308.4" y2="2305" stroke="#7A4612" stroke-width="2.0" stroke-dasharray="2.4,2.4" />
      <circle cx="311.85" cy="2305" r="1.05" fill="#7A4612" opacity="0.78" />
      <text x="324" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Approximate (c.) dates</text>

      <rect x="518" y="2300.2" width="44" height="9.5" fill="#A66A1E" stroke="#6E420D" stroke-width="0.9" rx="1" />
      <rect x="519.5" y="2303.7" width="41" height="2.4" fill="#FBF3DF" opacity="0.88" />
      <line x1="518" y1="2296" x2="518" y2="2314" stroke="#6E420D" stroke-width="2.0" />
      <line x1="562" y1="2296" x2="562" y2="2314" stroke="#6E420D" stroke-width="2.0" />
      <text x="574" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Focal union</text>

      <line x1="688" y1="2297" x2="688" y2="2313" stroke="#1B2A41" stroke-width="1.15" opacity="0.55" />
      <circle cx="688" cy="2297" r="2.5" fill="#1B2A41" stroke="#FAF6EC" stroke-width="0.85" />
      <text x="700" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Parent → child drop-line</text>

      <polygon points="898,2299.5 903.5,2305 898,2310.5 892.5,2305" fill="#FAF6EC" stroke="#B57A2B" stroke-width="1.35" />
      <circle cx="898" cy="2305" r="1.5" fill="#B57A2B" />
      <text x="912" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Marriage</text>

      <circle cx="1016" cy="2305" r="8.5" fill="#EFE7D6" stroke="#B57A2B" stroke-width="1.5" />
      <circle cx="1016" cy="2305" r="6.5" fill="none" stroke="#1B2A41" stroke-width="0.6" opacity="0.55" />
      <text x="1032" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Portrait cameo</text>

      <text x="${W / 2}" y="2284" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="17.5" font-weight="600" fill="#1B2A41" ${TNUM_ATTR}>${esc(physicalSizeLabel)} · Scale ${yearMin}–${yearMax} (${yearMax - yearMin} Years)</text>
      <text x="${W / 2}" y="2310" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#5A4B3A" ${TNUM_ATTR}>${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.portraitsCount} PORTRAITS · ${esc(yearSpan)}${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} LIVING REDACTED` : ''}</text>

      ${renderBuiltWithKinloomBadge({ x: 3380, y: 2270, dark: false, scale: 1.45 })}
    </g>
  </svg>`;
}
