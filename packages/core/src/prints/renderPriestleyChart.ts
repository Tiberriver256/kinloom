import { buildThemeBranchMap, getArchivalWallPrintPaletteTheme, type PrintPaletteTheme } from './palettes.js';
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

const MARRIAGE_CELL_Y = 64;
const MARRIAGE_INV_CELL_Y = 1 / MARRIAGE_CELL_Y;
const MARRIAGE_GRID_ROWS = 36;

function clampGridRow(raw: number): number {
  return Math.max(0, Math.min(MARRIAGE_GRID_ROWS - 1, raw));
}

class MinTrackTree {
  private cap = 8;
  private tree = new Float64Array(16).fill(Infinity);
  count = 0;

  private grow(): void {
    const oldCap = this.cap;
    const newCap = oldCap * 2;
    const next = new Float64Array(newCap * 2).fill(Infinity);
    for (let i = 0; i < this.count; i += 1) {
      next[newCap + i] = this.tree[oldCap + i] as number;
    }
    for (let i = newCap - 1; i >= 1; i -= 1) {
      const l = next[i * 2] as number;
      const r = next[i * 2 + 1] as number;
      next[i] = Math.min(l, r);
    }
    this.cap = newCap;
    this.tree = next;
  }

  findFirstAtMost(limit: number): number {
    const tree = this.tree;
    if ((tree[1] as number) > limit) {
      return -1;
    }
    let idx = 1;
    const cap = this.cap;
    while (idx < cap) {
      const left = idx * 2;
      idx = (tree[left] as number) <= limit ? left : left + 1;
    }
    return idx - cap;
  }

  set(track: number, endX: number): void {
    if (track >= this.cap) {
      this.grow();
    }
    if (track >= this.count) {
      this.count = track + 1;
    }
    const tree = this.tree;
    let idx = this.cap + track;
    tree[idx] = endX;
    idx >>= 1;
    while (idx >= 1) {
      const l = tree[idx * 2] as number;
      const r = tree[idx * 2 + 1] as number;
      const m = Math.min(l, r);
      if (tree[idx] === m) {
        break;
      }
      tree[idx] = m;
      idx >>= 1;
    }
  }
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
  const bandBounds: Array<{ readonly start: number; readonly end: number }> = [];

  let cursor = yearMin;
  while (cursor < yearMax) {
    const nextAligned = Math.floor(cursor / step + 1) * step;
    const end = Math.min(yearMax, nextAligned);
    bandBounds.push({ start: cursor, end });
    cursor = end;
  }

  const bandCount = bandBounds.length;
  const personYearsArr = new Float64Array(bandCount);
  const bandTicks: Int32Array[] = new Array(bandCount);
  for (let bi = 0; bi < bandCount; bi += 1) {
    const bnd = bandBounds[bi] as { readonly start: number; readonly end: number };
    const tickCount = Math.floor((bnd.end - bnd.start) / 5) + 1;
    bandTicks[bi] = new Int32Array(tickCount + 1);
  }

  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i] as readonly [number, number];
    const b = iv[0];
    const d = iv[1];
    for (let bi = 0; bi < bandCount; bi += 1) {
      const bnd = bandBounds[bi] as { readonly start: number; readonly end: number };
      const ovStart = Math.max(b, bnd.start);
      const ovEnd = Math.min(d, bnd.end);
      if (ovEnd >= ovStart) {
        personYearsArr[bi] = (personYearsArr[bi] as number) + Math.max(1, ovEnd - ovStart);
        const loTick = Math.ceil((ovStart - bnd.start) / 5);
        const hiTick = Math.floor((ovEnd - bnd.start) / 5);
        if (loTick <= hiTick) {
          const diff = bandTicks[bi] as Int32Array;
          diff[loTick] = (diff[loTick] as number) + 1;
          diff[hiTick + 1] = (diff[hiTick + 1] as number) - 1;
        }
      }
    }
  }

  const rawBands: Array<{
    readonly start: number;
    readonly end: number;
    readonly peakConcurrent: number;
    readonly personYears: number;
  }> = [];

  for (let bi = 0; bi < bandCount; bi += 1) {
    const bnd = bandBounds[bi] as { readonly start: number; readonly end: number };
    const diff = bandTicks[bi] as Int32Array;
    let peak = 0;
    let running = 0;
    for (let ti = 0; ti < diff.length - 1; ti += 1) {
      running += diff[ti] as number;
      if (running > peak) {
        peak = running;
      }
    }
    rawBands.push({
      start: bnd.start,
      end: bnd.end,
      peakConcurrent: peak,
      personYears: personYearsArr[bi] as number,
    });
  }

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

export function renderPriestleyChartSvg(
  archive: PreparedPrintArchive,
  physicalSizeLabel: string,
  theme?: PrintPaletteTheme
): string {
  const W = 3600;
  const H = 2400;
  const activeTheme = theme ?? getArchivalWallPrintPaletteTheme('parchment');

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      palette: activeTheme.id,
      plateNumber: 'II',
      plateTitle: 'Chart of Biography',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { branches: themedBranches } = buildThemeBranchMap(archive.branches, activeTheme);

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

  const membersByBranch = new Map<string, PrintPerson[]>(themedBranches.map((b) => [b.key, []]));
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

  for (const branch of themedBranches) {
    const estBirth = (p: PrintPerson): number =>
      p.birthYear ??
      (p.deathYear !== null ? Math.max(yearMin, p.deathYear - 35) : yearMin + Math.floor(yearSpanNum * 0.25));
    const members = (membersByBranch.get(branch.key) ?? []).sort(
      (a, b) => estBirth(a) - estBirth(b) || a.fullName.localeCompare(b.fullName)
    );

    const trackTree = new MinTrackTree();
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
      const bYr = estBirth(p);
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

      let chosen = trackTree.findFirstAtMost(occLeft - minTrackHorizGap);
      if (chosen === -1) {
        chosen = trackTree.count;
      }
      trackTree.set(chosen, occRight);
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

    const trackCount = Math.max(2, trackTree.count);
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

  const eras = computeHistoricalEras(yearMin, yearMax, allIntervals);
  const eraSvg = eras
    .map((era, idx) => {
      const x1 = yearToX(era.start);
      const x2 = yearToX(era.end);
      const w = x2 - x1;
      const mx = (x1 + x2) / 2;
      const fill = era.isPeak
        ? activeTheme.eraPeak
        : idx % 2 === 0
          ? activeTheme.eraEven
          : activeTheme.eraOdd;
      const opacity = era.isPeak ? (activeTheme.dark ? 0.14 : 0.17) : idx % 2 === 0 ? 0.42 : 0.22;
      const eraCaption = era.isPeak
        ? w < 145
          ? `PEAK · ${era.start}–${era.end}`
          : `PEAK ERA · ${era.start}–${era.end}`
        : `${era.start}–${era.end}`;
      return `
        <rect x="${x1.toFixed(1)}" y="${plotTop}" width="${w.toFixed(1)}" height="${plotBottom - plotTop}" fill="${fill}" opacity="${opacity}" />
        ${
          era.isPeak
            ? `<rect x="${x1.toFixed(1)}" y="${(plotTop - 23.3).toFixed(1)}" width="${w.toFixed(1)}" height="22.6" fill="${activeTheme.eraPeak}" opacity="0.22" />
               <line x1="${x1.toFixed(1)}" y1="${(plotTop - 23.3).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(plotTop - 0.7).toFixed(1)}" stroke="${activeTheme.gold}" stroke-width="0.85" opacity="0.55" />
               <line x1="${x2.toFixed(1)}" y1="${(plotTop - 23.3).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(plotTop - 0.7).toFixed(1)}" stroke="${activeTheme.gold}" stroke-width="0.85" opacity="0.55" />`
            : ''
        }
        ${w >= 54 ? `<text x="${mx.toFixed(1)}" dx="0.6" y="${(era.isPeak ? plotTop - 7.9 : plotTop - 8.3).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${era.isPeak ? 11.2 : 10.5}" font-weight="${era.isPeak ? 600 : 500}" fill="${era.isPeak ? activeTheme.accent : activeTheme.inkMuted}" letter-spacing="1.1" ${TNUM_ATTR}>${esc(eraCaption)}</text>` : ''}
      `;
    })
    .join('\n');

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
      <line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isCentury ? activeTheme.gridCentury : isHalf ? activeTheme.gridHalf : activeTheme.gridDecade}" stroke-width="${isCentury ? 1.4 : isHalf ? 0.9 : 0.55}" ${!isHalf ? 'stroke-dasharray="2,4"' : ''} opacity="${isCentury ? 0.85 : 0.62}" />
      <line x1="${x.toFixed(1)}" y1="${(plotTop - 24 - tickH).toFixed(1)}" x2="${x.toFixed(1)}" y2="${plotTop - 24}" stroke="${activeTheme.ink}" stroke-width="${isCentury ? 1.75 : isHalf ? 1.3 : 0.85}" />
      <line x1="${x.toFixed(1)}" y1="${plotBottom + 8}" x2="${x.toFixed(1)}" y2="${(plotBottom + 8 + tickH).toFixed(1)}" stroke="${activeTheme.ink}" stroke-width="${isCentury ? 1.75 : isHalf ? 1.3 : 0.85}" />
      ${
        showLabel
          ? `<text x="${x.toFixed(1)}" y="${(plotTop - 43.0).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14.5 : 12.5}" font-weight="${isCentury ? 600 : 400}" fill="${isCentury ? activeTheme.ink : activeTheme.inkSecondary}" ${TNUM_ATTR}>${yr}</text>
             <text x="${x.toFixed(1)}" y="${(plotBottom + 38.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14.5 : 12.5}" font-weight="${isCentury ? 600 : 400}" fill="${isCentury ? activeTheme.ink : activeTheme.inkSecondary}" ${TNUM_ATTR}>${yr}</text>`
          : ''
      }
    `);
  }

  const centuries = computeCenturySpans(yearMin, yearMax);
  const centurySvg = centuries
    .map((c, idx) => {
      const x1 = yearToX(c.start);
      const x2 = yearToX(c.end);
      const w = x2 - x1;
      const mx = (x1 + x2) / 2;
      const divider =
        idx > 0
          ? `<line x1="${x1.toFixed(1)}" y1="${plotTop - 88}" x2="${x1.toFixed(1)}" y2="${plotTop - 60}" stroke="${activeTheme.ruleAccent}" stroke-width="1.05" opacity="0.72" />
             <line x1="${x1.toFixed(1)}" y1="${plotBottom + 48}" x2="${x1.toFixed(1)}" y2="${plotBottom + 76}" stroke="${activeTheme.ruleAccent}" stroke-width="1.05" opacity="0.72" />`
          : '';
      const label = w < 140 ? c.label.replace(' CENTURY', ' C.') : c.label;
      return `
        ${divider}
        ${
          w >= 56
            ? `<text x="${mx.toFixed(1)}" dx="1.6" y="${(plotTop - 68.4).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${w < 110 ? 13.5 : 16}" font-weight="700" fill="${activeTheme.accent}" letter-spacing="${w < 110 ? 1.8 : 3.4}">${esc(label)}</text>
               <text x="${mx.toFixed(1)}" dx="1.6" y="${(plotBottom + 67.6).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${w < 110 ? 13.5 : 16}" font-weight="700" fill="${activeTheme.accent}" letter-spacing="${w < 110 ? 1.8 : 3.4}">${esc(label)}</text>`
            : ''
        }
      `;
    })
    .join('\n');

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
          <text x="${bandCenterX.toFixed(1)}" y="${(midY + 13.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${subFontSize}" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${esc(subtitleText)}</text>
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
          <text x="${bandCenterX.toFixed(1)}" y="${subY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${subFontSize}" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${esc(subtitleText)}</text>
        `;
      }

      return `
        <rect x="${bandBoxX}" y="${bf.yTop.toFixed(1)}" width="${bandBoxW}" height="${bh.toFixed(1)}" fill="${bf.branch.tint}" stroke="${activeTheme.ruleMuted}" stroke-width="0.9" />
        <rect x="${bandBoxX}" y="${bf.yTop.toFixed(1)}" width="5" height="${bh.toFixed(1)}" fill="${bf.branch.main}" />
        <line x1="${bandBoxX}" y1="${bf.yTop.toFixed(1)}" x2="${plotRight}" y2="${bf.yTop.toFixed(1)}" stroke="${activeTheme.gridCentury}" stroke-width="1.15" />
        <line x1="${bandBoxX}" y1="${bf.yBottom.toFixed(1)}" x2="${plotRight}" y2="${bf.yBottom.toFixed(1)}" stroke="${activeTheme.gridCentury}" stroke-width="1.15" />
        ${headerInterior}
      `;
    })
    .join('\n');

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
    const strokeCol = isDirect ? activeTheme.ink : activeTheme.gridCentury;
    dropLinesSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${pEdgeY.toFixed(1)}" x2="${x.toFixed(1)}" y2="${cEdgeY.toFixed(1)}" stroke="${strokeCol}" stroke-width="${isDirect ? 1.15 : 0.8}" stroke-dasharray="${isDirect ? 'none' : '2.5,3'}" opacity="${isDirect ? 0.36 : 0.24}" />
      <circle cx="${x.toFixed(1)}" cy="${pEdgeY.toFixed(1)}" r="${isDirect ? 2.1 : 1.7}" fill="${strokeCol}" stroke="${activeTheme.plotBg}" stroke-width="0.85" opacity="${isDirect ? 0.84 : 0.66}" />
    `);
  }

  // Chronologically accurate marriage year inference (from shared children when marriage event unrecorded)
  // and bar-anchored twin clasps when spouses span distant non-adjacent bands.
  const marriageYearByPair = new Map<string, number>();
  for (const ev of archive.marriageEvents) {
    const [p1, p2] = ev.pair;
    marriageYearByPair.set(p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`, ev.year);
  }
  type PositionedNode = NonNullable<ReturnType<typeof pos.get>>;
  interface MarriageRowIndex {
    readonly nodes: PositionedNode[];
    readonly maxRight: Float64Array;
  }
  const marriageRows: (MarriageRowIndex | undefined)[] =
    archive.spousePairs.length > 0 ? new Array<MarriageRowIndex | undefined>(MARRIAGE_GRID_ROWS) : [];
  if (archive.spousePairs.length > 0) {
    const rawRows = new Array<PositionedNode[] | undefined>(MARRIAGE_GRID_ROWS);
    for (const node of pos.values()) {
      const cy = clampGridRow(Math.floor(node.y * MARRIAGE_INV_CELL_Y));
      const row = rawRows[cy];
      if (row === undefined) {
        rawRows[cy] = [node];
      } else {
        row.push(node);
      }
    }
    for (let cy = 0; cy < MARRIAGE_GRID_ROWS; cy += 1) {
      const row = rawRows[cy];
      if (row === undefined) continue;
      row.sort((a, b) => a.spanLeft - b.spanLeft);
      const maxRight = new Float64Array(row.length);
      let runningMax = -Infinity;
      for (let i = 0; i < row.length; i += 1) {
        const sr = (row[i] as PositionedNode).spanRight;
        if (sr > runningMax) runningMax = sr;
        maxRight[i] = runningMax;
      }
      marriageRows[cy] = { nodes: row, maxRight };
    }
  }
  const boxPadTop = 22 * denseScale;

  const marriageSvg: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NonNullable<ReturnType<typeof pos.get>>;
    const b = pos.get(bId) as NonNullable<ReturnType<typeof pos.get>>;
    const knownYear = marriageYearByPair.get(aId < bId ? `${aId}|${bId}` : `${bId}|${aId}`);
    const aBirth = a.person.birthYear ?? yearMin;
    const bBirth = b.person.birthYear ?? yearMin;
    const overlapEnd = Math.min(a.person.deathYear ?? yearMax, b.person.deathYear ?? yearMax);

    const sharedChildBirths = a.person.children
      .filter((cid) => b.person.children.includes(cid))
      .map((cid) => archive.byId.get(cid)?.birthYear ?? null)
      .filter((cy): cy is number => cy !== null);
    const earliestChildBirth = sharedChildBirths.length > 0 ? Math.min(...sharedChildBirths) : null;
    const minUnionYear = Math.max(aBirth, bBirth) + 17;

    const yr =
      knownYear ??
      (earliestChildBirth !== null
        ? Math.max(minUnionYear, Math.min(overlapEnd, earliestChildBirth - 1))
        : Math.min(overlapEnd, Math.max(aBirth, bBirth) + 23));

    const x = Math.max(plotLeft + 8, Math.min(plotRight - 8, yearToX(yr)));
    const topNode = a.y <= b.y ? a : b;
    const botNode = a.y <= b.y ? b : a;
    const yStart = topNode.y + topNode.barH / 2 + 1;
    const yEnd = botNode.y - botNode.barH / 2 - 1;
    const spanDy = yEnd - yStart;
    const dR = Math.max(4.2, 5.5 * denseScale);

    if (spanDy > 175) {
      const rSmall = Math.max(3.6, dR * 0.82);
      const topDy = yStart + rSmall + 2.5;
      const botDy = yEnd - rSmall - 2.5;
      marriageSvg.push(`
        <line x1="${x.toFixed(1)}" y1="${yStart.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yEnd.toFixed(1)}" stroke="${activeTheme.gold}" stroke-width="0.95" stroke-dasharray="2,3.5" opacity="0.34" />
        <polygon points="${x.toFixed(1)},${(topDy - rSmall).toFixed(1)} ${(x + rSmall).toFixed(1)},${topDy.toFixed(1)} ${x.toFixed(1)},${(topDy + rSmall).toFixed(1)} ${(x - rSmall).toFixed(1)},${topDy.toFixed(1)}" fill="${activeTheme.plotBg}" stroke="${activeTheme.gold}" stroke-width="1.2" />
        <circle cx="${x.toFixed(1)}" cy="${topDy.toFixed(1)}" r="1.2" fill="${activeTheme.gold}" />
        <polygon points="${x.toFixed(1)},${(botDy - rSmall).toFixed(1)} ${(x + rSmall).toFixed(1)},${botDy.toFixed(1)} ${x.toFixed(1)},${(botDy + rSmall).toFixed(1)} ${(x - rSmall).toFixed(1)},${botDy.toFixed(1)}" fill="${activeTheme.plotBg}" stroke="${activeTheme.gold}" stroke-width="1.2" />
        <circle cx="${x.toFixed(1)}" cy="${botDy.toFixed(1)}" r="1.2" fill="${activeTheme.gold}" />
      `);
    } else {
      const midY = (yStart + yEnd) / 2;
      const lo = Math.min(midY, yStart + 7);
      const hi = Math.max(midY, yEnd - 7);

      const nearbyVerticals: Array<readonly [number, number]> = [];
      const minY = yStart - 30;
      const maxY = yEnd + 30;
      const minCy = clampGridRow(Math.floor(minY * MARRIAGE_INV_CELL_Y));
      const maxCy = clampGridRow(Math.floor(maxY * MARRIAGE_INV_CELL_Y));
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const rowIndex = marriageRows[cy];
        if (rowIndex === undefined) continue;
        const { nodes, maxRight } = rowIndex;
        let loIdx = 0;
        let hiIdx = nodes.length - 1;
        let lastLe = -1;
        while (loIdx <= hiIdx) {
          const mid = (loIdx + hiIdx) >> 1;
          if ((nodes[mid] as PositionedNode).spanLeft <= x) {
            lastLe = mid;
            loIdx = mid + 1;
          } else {
            hiIdx = mid - 1;
          }
        }
        for (let k = lastLe; k >= 0; k -= 1) {
          if ((maxRight[k] as number) < x) break;
          const node = nodes[k] as PositionedNode;
          if (x <= node.spanRight && node.y >= minY && node.y <= maxY) {
            nearbyVerticals.push([node.y - node.barH / 2 - boxPadTop, node.y + node.barH / 2 + 5]);
          }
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

      marriageSvg.push(`
        <line x1="${x.toFixed(1)}" y1="${yStart.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yEnd.toFixed(1)}" stroke="${activeTheme.gold}" stroke-width="1.0" stroke-dasharray="2,2.5" opacity="0.52" />
        <polygon points="${x.toFixed(1)},${(my - dR).toFixed(1)} ${(x + dR).toFixed(1)},${my.toFixed(1)} ${x.toFixed(1)},${(my + dR).toFixed(1)} ${(x - dR).toFixed(1)},${my.toFixed(1)}" fill="${activeTheme.plotBg}" stroke="${activeTheme.gold}" stroke-width="1.3" />
        <circle cx="${x.toFixed(1)}" cy="${my.toFixed(1)}" r="1.4" fill="${activeTheme.gold}" />
      `);
    }
  }

  const clipDefs: string[] = [];
  const barsSvg: string[] = [];
  for (const p of archive.people) {
    const item = pos.get(p.id) as NonNullable<ReturnType<typeof pos.get>>;
    const { x1, x2, y, barH, innerStep, color, dispName, labelX, cameoRadius } = item;
    const isFocal = p.isFocal || p.isFocalSpouse;
    const barW = Math.max(12, x2 - x1);
    const barColor = isFocal ? activeTheme.gold : color;
    const capColor = isFocal ? (activeTheme.dark ? activeTheme.goldBright : '#6E420D') : color;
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
        <circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${(pr + 1.3).toFixed(1)}" fill="${activeTheme.plotBg}" />
        <circle cx="${cameoCx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${pr.toFixed(1)}" fill="${activeTheme.sheetAltBg}" stroke="${activeTheme.gold}" stroke-width="${isFocal ? 2.0 : 1.4}" />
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
        <rect x="${x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" fill="${barColor}" rx="1.2" ${isFocal ? `stroke="${capColor}" stroke-width="0.85"` : ''} />
        ${
          isFocal
            ? `<rect x="${(x1 + 1.5).toFixed(1)}" y="${(y - barH * 0.14).toFixed(1)}" width="${Math.max(4, barW - 3).toFixed(1)}" height="${(barH * 0.28).toFixed(1)}" fill="${activeTheme.plotBg}" opacity="0.88" />`
            : `<line x1="${(x1 + 1).toFixed(1)}" y1="${(y - barH / 2 + 1.0).toFixed(1)}" x2="${(x1 + barW - 1).toFixed(1)}" y2="${(y - barH / 2 + 1.0).toFixed(1)}" stroke="#FFFFFF" stroke-width="0.9" opacity="0.26" />`
        }
        ${leftEnd}
        ${rightEnd}
        <text x="${labelX.toFixed(1)}" y="${labelY.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="${isFocal || p.isDirectLine ? 600 : 500}" fill="${activeTheme.ink}" paint-order="stroke fill" stroke="${activeTheme.plotHalo}" stroke-width="4.2" stroke-linejoin="round">${esc(dispName)} <tspan dx="3.2" font-family="${PRINT_MONO_FONT}" font-size="${dateSize.toFixed(1)}" font-weight="400" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${esc(p.lifespanLabel)}</tspan></text>
      </g>
    `);
  }

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const fullTitle = `A CHART OF BIOGRAPHY · ${archive.title.toUpperCase()}`;
  const titleFontSize = Math.min(54, Math.max(32, Math.floor(3320 / Math.max(1, fullTitle.length * 0.62))));
  const focalCapKey = activeTheme.dark ? activeTheme.goldBright : '#6E420D';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <filter id="paperGrain2" x="0%" y="0%" width="100%" height="100%">
        <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="3" stitchTiles="stitch" result="noise" />
        <feColorMatrix type="matrix" values="${activeTheme.grainMatrix}" in="noise" result="coloredNoise" />
        <feComposite in="coloredNoise" in2="SourceGraphic" operator="over" />
      </filter>
      <filter id="sepiaCameo2">
        <feColorMatrix type="matrix" values="${activeTheme.portraitFilterMatrix}" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="${activeTheme.sheetAltBg}" />
    <rect width="${W}" height="${H}" fill="transparent" filter="url(#paperGrain2)" />

    <rect x="38" y="38" width="${W - 76}" height="${H - 76}" fill="none" stroke="${activeTheme.ruleStrong}" stroke-width="3.0" />
    <rect x="48" y="48" width="${W - 96}" height="${H - 96}" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.0" />
    <rect x="54" y="54" width="${W - 108}" height="${H - 108}" fill="none" stroke="${activeTheme.ruleMuted}" stroke-width="0.6" />
    <rect x="48" y="48" width="12" height="12" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.0" />
    <rect x="${W - 60}" y="48" width="12" height="12" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.0" />
    <rect x="48" y="${H - 60}" width="12" height="12" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.0" />
    <rect x="${W - 60}" y="${H - 60}" width="12" height="12" fill="none" stroke="${activeTheme.ruleAccent}" stroke-width="1.0" />

    <g id="header">
      <text x="${W / 2}" dx="2.1" y="96" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="500" fill="${activeTheme.accent}" letter-spacing="4.2">KINLOOM ARCHIVAL PLATE II · AFTER JOSEPH PRIESTLEY (1765) · UNIFORM CHRONOLOGICAL SCALE</text>
      <text x="${W / 2}" dx="1.0" y="156" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${titleFontSize}" font-weight="600" fill="${activeTheme.ink}" letter-spacing="2.0">${esc(fullTitle)}</text>
      <text x="${W / 2}" y="194" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="21" fill="${activeTheme.inkSecondary}">${esc(archive.subtitle)}</text>
    </g>

    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="${activeTheme.plotBg}" />
    <line x1="${plotLeft}" y1="${plotTop - 92}" x2="${plotRight}" y2="${plotTop - 92}" stroke="${activeTheme.ruleStrong}" stroke-width="1.2" />
    <line x1="${plotLeft}" y1="${plotTop - 88}" x2="${plotRight}" y2="${plotTop - 88}" stroke="${activeTheme.ruleAccent}" stroke-width="0.7" />
    <line x1="${plotLeft}" y1="${plotTop - 60}" x2="${plotRight}" y2="${plotTop - 60}" stroke="${activeTheme.ruleAccent}" stroke-width="0.8" />
    <line x1="${plotLeft}" y1="${plotTop - 24}" x2="${plotRight}" y2="${plotTop - 24}" stroke="${activeTheme.ruleStrong}" stroke-width="1.3" />

    <line x1="${plotLeft}" y1="${plotBottom + 8}" x2="${plotRight}" y2="${plotBottom + 8}" stroke="${activeTheme.ruleStrong}" stroke-width="1.3" />
    <line x1="${plotLeft}" y1="${plotBottom + 48}" x2="${plotRight}" y2="${plotBottom + 48}" stroke="${activeTheme.ruleAccent}" stroke-width="0.8" />
    <line x1="${plotLeft}" y1="${plotBottom + 76}" x2="${plotRight}" y2="${plotBottom + 76}" stroke="${activeTheme.ruleAccent}" stroke-width="0.7" />
    <line x1="${plotLeft}" y1="${plotBottom + 80}" x2="${plotRight}" y2="${plotBottom + 80}" stroke="${activeTheme.ruleStrong}" stroke-width="1.2" />

    <g id="eras">${eraSvg}</g>
    <g id="grid">${gridSvg.join('\n')}</g>
    <g id="centuries">${centurySvg}</g>
    <g id="bands">${bandFrameSvg}</g>
    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="none" stroke="${activeTheme.ruleStrong}" stroke-width="1.5" />
    <g id="droplines">${dropLinesSvg.join('\n')}</g>
    <g id="marriages">${marriageSvg.join('\n')}</g>
    <g id="bars">${barsSvg.join('\n')}</g>

    <g id="colophon">
      <line x1="72" y1="2236" x2="3528" y2="2236" stroke="${activeTheme.ruleStrong}" stroke-width="1.3" />
      <line x1="72" y1="2240" x2="3528" y2="2240" stroke="${activeTheme.ruleMuted}" stroke-width="0.7" />
      <text x="72" y="2274" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="${activeTheme.accent}" letter-spacing="1.6">COPPERPLATE KEY</text>

      <rect x="72" y="2301" width="44" height="8" fill="${activeTheme.ink}" rx="1" />
      <line x1="72" y1="2296" x2="72" y2="2314" stroke="${activeTheme.ink}" stroke-width="2.0" />
      <line x1="116" y1="2296" x2="116" y2="2314" stroke="${activeTheme.ink}" stroke-width="2.0" />
      <text x="128" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Exact dates</text>

      <circle cx="238.15" cy="2305" r="1.05" fill="${activeTheme.accent}" opacity="0.78" />
      <line x1="253.6" y1="2305" x2="241.6" y2="2305" stroke="${activeTheme.accent}" stroke-width="2.0" stroke-dasharray="2.4,2.4" />
      <rect x="256" y="2301" width="38" height="8" fill="${activeTheme.accent}" rx="1" />
      <line x1="296.4" y1="2305" x2="308.4" y2="2305" stroke="${activeTheme.accent}" stroke-width="2.0" stroke-dasharray="2.4,2.4" />
      <circle cx="311.85" cy="2305" r="1.05" fill="${activeTheme.accent}" opacity="0.78" />
      <text x="324" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Approximate (c.) dates</text>

      <rect x="518" y="2300.2" width="44" height="9.5" fill="${activeTheme.gold}" stroke="${focalCapKey}" stroke-width="0.9" rx="1" />
      <rect x="519.5" y="2303.7" width="41" height="2.4" fill="${activeTheme.plotBg}" opacity="0.88" />
      <line x1="518" y1="2296" x2="518" y2="2314" stroke="${focalCapKey}" stroke-width="2.0" />
      <line x1="562" y1="2296" x2="562" y2="2314" stroke="${focalCapKey}" stroke-width="2.0" />
      <text x="574" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Focal union</text>

      <line x1="688" y1="2297" x2="688" y2="2313" stroke="${activeTheme.ink}" stroke-width="1.15" opacity="0.55" />
      <circle cx="688" cy="2297" r="2.5" fill="${activeTheme.ink}" stroke="${activeTheme.sheetAltBg}" stroke-width="0.85" />
      <text x="700" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Parent → child drop-line</text>

      <polygon points="898,2299.5 903.5,2305 898,2310.5 892.5,2305" fill="${activeTheme.sheetAltBg}" stroke="${activeTheme.gold}" stroke-width="1.35" />
      <circle cx="898" cy="2305" r="1.5" fill="${activeTheme.gold}" />
      <text x="912" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Marriage</text>

      <circle cx="1016" cy="2305" r="8.5" fill="${activeTheme.eraEven}" stroke="${activeTheme.gold}" stroke-width="1.5" />
      <circle cx="1016" cy="2305" r="6.5" fill="none" stroke="${activeTheme.ink}" stroke-width="0.6" opacity="0.55" />
      <text x="1032" y="2310" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="${activeTheme.ink}">Portrait cameo</text>

      <text x="${W / 2}" y="2284" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="17.5" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${esc(physicalSizeLabel)} · Scale ${yearMin}–${yearMax} (${yearMax - yearMin} Years)</text>
      <text x="${W / 2}" y="2310" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="${activeTheme.inkSecondary}" ${TNUM_ATTR}>${archive.stats.peopleCount} ${archive.stats.peopleCount === 1 ? 'DOCUMENTED LIFE' : 'DOCUMENTED LIVES'} · ${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'PORTRAIT' : 'PORTRAITS'} · ${esc(yearSpan)}${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} LIVING REDACTED` : ''}</text>

      ${renderBuiltWithKinloomBadge({ x: 3380, y: 2270, palette: activeTheme.id, scale: 1.45 })}
    </g>
  </svg>`;
}
