import {
  computeCenturySpans,
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  shortName,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintBranchPalette, PrintPerson } from './types.js';

interface PlacedLifespan {
  readonly person: PrintPerson;
  readonly track: number;
  readonly x1: number;
  readonly x2: number;
  readonly dispName: string;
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
  const plotLeft = 300;
  const plotRight = 3465;
  const plotWidth = plotRight - plotLeft;
  const yearSpanNum = Math.max(10, yearMax - yearMin);
  const pxPerYear = plotWidth / yearSpanNum;
  const yearToX = (y: number): number => plotLeft + (y - yearMin) * pxPerYear;

  const plotTop = 310;
  const plotBottom = 2145;

  const bandData: Array<{
    readonly branch: PrintBranchPalette;
    readonly placed: readonly PlacedLifespan[];
    readonly trackCount: number;
  }> = [];
  let totalTracks = 0;

  for (const branch of archive.branches) {
    const members = archive.people
      .filter((p) => p.branchKey === branch.key)
      .sort(
        (a, b) => (a.birthYear ?? yearMin) - (b.birthYear ?? yearMin) || a.fullName.localeCompare(b.fullName)
      );
    if (members.length === 0) {
      continue;
    }

    const tracks: number[] = [];
    const placed: PlacedLifespan[] = [];

    for (const p of members) {
      const bYr = p.birthYear ?? yearMin + Math.floor(yearSpanNum * 0.25);
      const dYr = Math.max(bYr, p.deathYear ?? bYr + 60);
      const x1 = yearToX(bYr);
      const x2 = Math.max(x1 + 14, yearToX(dYr));
      const dispName = shortName(p.fullName, 26);
      const labelText = `${dispName}  ${p.lifespanLabel}`;
      const portraitPad = p.portraitHref ? 34 : 0;
      const textWidth = labelText.length * 8.4 + 18;
      const occLeft = x1 - portraitPad - 8;
      const occRight = Math.max(x2 + 12, x1 + textWidth + 14);

      let chosen = -1;
      for (let t = 0; t < tracks.length; t += 1) {
        if ((tracks[t] as number) + 28 <= occLeft) {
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
      placed.push({ person: p, track: chosen, x1, x2, dispName });
    }

    const trackCount = Math.max(2, tracks.length);
    totalTracks += trackCount;
    bandData.push({ branch, placed, trackCount });
  }

  const bandGap = 24;
  const usableH = plotBottom - plotTop - bandGap * Math.max(0, bandData.length - 1);
  const trackStep = usableH / Math.max(1, totalTracks);

  let curY = plotTop;
  const pos = new Map<string, PlacedLifespan & { readonly y: number; readonly color: string }>();
  const bandFrames: Array<{
    readonly branch: PrintBranchPalette;
    readonly count: number;
    readonly yTop: number;
    readonly yBottom: number;
  }> = [];

  for (const bd of bandData) {
    const bh = bd.trackCount * trackStep;
    bandFrames.push({
      branch: bd.branch,
      count: bd.placed.length,
      yTop: curY,
      yBottom: curY + bh,
    });
    for (const item of bd.placed) {
      const y = curY + (item.track + 0.62) * trackStep;
      pos.set(item.person.id, { ...item, y, color: bd.branch.main });
    }
    curY += bh + bandGap;
  }

  // Decade grid lines
  const gridStep = yearSpanNum > 280 ? 10 : yearSpanNum > 120 ? 10 : 5;
  const labelEvery = yearSpanNum > 220 ? 20 : 10;
  const gridSvg: string[] = [];
  for (let yr = yearMin; yr <= yearMax; yr += gridStep) {
    const x = yearToX(yr);
    const isCentury = yr % 100 === 0;
    const isHalf = yr % 50 === 0;
    const showLabel = yr % labelEvery === 0 || yr === yearMax;
    gridSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isCentury ? '#8B7455' : isHalf ? '#B5A183' : '#D4C7B2'}" stroke-width="${isCentury ? 1.3 : isHalf ? 0.9 : 0.55}" ${!isHalf ? 'stroke-dasharray="2,4"' : ''} opacity="${isCentury ? 0.85 : 0.65}" />
      <line x1="${x.toFixed(1)}" y1="${plotTop - 36}" x2="${x.toFixed(1)}" y2="${plotTop - 26}" stroke="#1B2A41" stroke-width="${isHalf ? 1.5 : 0.9}" />
      <line x1="${x.toFixed(1)}" y1="${plotBottom + 10}" x2="${x.toFixed(1)}" y2="${plotBottom + 20}" stroke="#1B2A41" stroke-width="${isHalf ? 1.5 : 0.9}" />
      ${
        showLabel
          ? `<text x="${x.toFixed(1)}" y="${plotTop - 42}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14 : 12}" font-weight="${isCentury ? 600 : 400}" fill="#1B2A41">${yr}</text>
             <text x="${x.toFixed(1)}" y="${plotBottom + 38}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isCentury ? 14 : 12}" font-weight="${isCentury ? 600 : 400}" fill="#1B2A41">${yr}</text>`
          : ''
      }
    `);
  }

  const centurySvg = computeCenturySpans(yearMin, yearMax)
    .map((c) => {
      const mx = (yearToX(c.start) + yearToX(c.end)) / 2;
      return `
        <text x="${mx.toFixed(1)}" y="${plotTop - 64}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="15" font-weight="600" fill="#7A4612" letter-spacing="3">${esc(c.label)}</text>
        <text x="${mx.toFixed(1)}" y="${plotBottom + 62}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="15" font-weight="600" fill="#7A4612" letter-spacing="3">${esc(c.label)}</text>
      `;
    })
    .join('\n');

  const bandFrameSvg = bandFrames
    .map((bf) => {
      const midY = (bf.yTop + bf.yBottom) / 2;
      const shortTitle = shortName(bf.branch.label.replace(/\s+Line$/i, ''), 14).toUpperCase();
      return `
        <rect x="78" y="${bf.yTop.toFixed(1)}" width="${plotLeft - 88}" height="${(bf.yBottom - bf.yTop).toFixed(1)}" fill="${bf.branch.tint}" stroke="#C9B99B" stroke-width="0.8" />
        <line x1="78" y1="${bf.yTop.toFixed(1)}" x2="${plotRight}" y2="${bf.yTop.toFixed(1)}" stroke="#8B7455" stroke-width="1.1" />
        <line x1="78" y1="${bf.yBottom.toFixed(1)}" x2="${plotRight}" y2="${bf.yBottom.toFixed(1)}" stroke="#8B7455" stroke-width="1.1" />
        <text x="184" y="${(midY - 6).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="21" font-weight="600" fill="${bf.branch.main}" letter-spacing="1.8">${esc(shortTitle)}</text>
        <text x="184" y="${(midY + 20).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#7A654D">${bf.count} ${bf.count === 1 ? 'LIFE' : 'LIVES'}</text>
      `;
    })
    .join('\n');

  const dropLinesSvg: string[] = [];
  for (const [parentId, childId] of archive.parentChildEdges) {
    const pNode = pos.get(parentId) as NonNullable<ReturnType<typeof pos.get>>;
    const cNode = pos.get(childId) as NonNullable<ReturnType<typeof pos.get>>;
    const x = cNode.x1;
    const isDirect = cNode.person.isDirectLine && pNode.person.isDirectLine;
    dropLinesSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${pNode.y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${cNode.y.toFixed(1)}" stroke="${isDirect ? '#1B2A41' : '#8C7355'}" stroke-width="${isDirect ? 1.25 : 0.75}" stroke-dasharray="${isDirect ? 'none' : '2,3'}" opacity="${isDirect ? 0.42 : 0.28}" />
      <circle cx="${x.toFixed(1)}" cy="${pNode.y.toFixed(1)}" r="2.4" fill="${isDirect ? '#1B2A41' : '#8C7355'}" opacity="0.58" />
    `);
  }

  const marriageSvg: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NonNullable<ReturnType<typeof pos.get>>;
    const b = pos.get(bId) as NonNullable<ReturnType<typeof pos.get>>;
    const aBirth = a.person.birthYear ?? yearMin;
    const bBirth = b.person.birthYear ?? yearMin;
    const overlapStart = Math.max(aBirth, bBirth) + 22;
    const overlapEnd = Math.min(a.person.deathYear ?? yearMax, b.person.deathYear ?? yearMax);
    const yr = overlapEnd > overlapStart ? (overlapStart + overlapEnd) / 2 : Math.max(aBirth, bBirth) + 20;
    const x = Math.max(plotLeft, Math.min(plotRight, yearToX(yr)));
    const my = (a.y + b.y) / 2;
    marriageSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#B57A2B" stroke-width="0.9" stroke-dasharray="1.5,2.5" opacity="0.48" />
      <polygon points="${x.toFixed(1)},${(my - 4).toFixed(1)} ${(x + 4).toFixed(1)},${my.toFixed(1)} ${x.toFixed(1)},${(my + 4).toFixed(1)} ${(x - 4).toFixed(1)},${my.toFixed(1)}" fill="#FCF9F2" stroke="#B57A2B" stroke-width="1.1" opacity="0.88" />
    `);
  }

  const clipDefs: string[] = [];
  const barsSvg: string[] = [];
  for (const p of archive.people) {
    const item = pos.get(p.id) as NonNullable<ReturnType<typeof pos.get>>;
    const { x1, x2, y, color, dispName } = item;
    const isFocal = p.isFocal || p.isFocalSpouse;
    const barH = isFocal ? 9 : p.isDirectLine ? 6.5 : 5;
    const barW = Math.max(10, x2 - x1);

    let portraitSvg = '';
    if (p.portraitHref) {
      const pr = isFocal ? 16 : 13;
      const pcx = x1 - pr - 6;
      const pcy = y - 4;
      clipDefs.push(
        `<clipPath id="p2_clip_${esc(p.id)}"><circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${(pr - 1.5).toFixed(1)}" /></clipPath>`
      );
      portraitSvg = `
        <circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${pr}" fill="#FCF9F2" stroke="${isFocal ? '#B57A2B' : color}" stroke-width="${isFocal ? 2 : 1.3}" />
        <image href="${esc(p.portraitHref)}" x="${(pcx - pr + 1.5).toFixed(1)}" y="${(pcy - pr + 1.5).toFixed(1)}" width="${((pr - 1.5) * 2).toFixed(1)}" height="${((pr - 1.5) * 2).toFixed(1)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p2_clip_${esc(p.id)})" filter="url(#sepiaCameo2)" />
      `;
    }

    const leftApprox = p.birthApprox
      ? `<line x1="${(x1 - 14).toFixed(1)}" y1="${y.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="2" stroke-dasharray="2.5,2.5" />`
      : `<line x1="${x1.toFixed(1)}" y1="${(y - barH / 2 - 3.5).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(y + barH / 2 + 3.5).toFixed(1)}" stroke="${color}" stroke-width="1.6" />`;
    const rightApprox = p.deathApprox
      ? `<line x1="${x2.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x2 + 14).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="2" stroke-dasharray="2.5,2.5" />`
      : `<line x1="${x2.toFixed(1)}" y1="${(y - barH / 2 - 3.5).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(y + barH / 2 + 3.5).toFixed(1)}" stroke="${color}" stroke-width="1.6" />`;

    const labelY = y - barH / 2 - 7;
    barsSvg.push(`
      <g class="lifespan-bar" data-id="${esc(p.id)}">
        ${portraitSvg}
        ${leftApprox}
        ${rightApprox}
        <rect x="${x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${barW.toFixed(1)}" height="${barH}" fill="${isFocal ? '#B57A2B' : color}" rx="1" />
        ${isFocal ? `<rect x="${(x1 + 1.5).toFixed(1)}" y="${(y - 1.2).toFixed(1)}" width="${Math.max(4, barW - 3).toFixed(1)}" height="2.4" fill="#FCF9F2" opacity="0.65" />` : ''}
        <text x="${(x1 + 2).toFixed(1)}" y="${labelY.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${isFocal ? 16 : 14}" font-weight="${isFocal || p.isDirectLine ? 600 : 500}" fill="#1B2A41">${esc(dispName)} <tspan font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="400" fill="#6B5A45">${esc(p.lifespanLabel)}</tspan></text>
      </g>
    `);
  }

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <filter id="sepiaCameo2">
        <feColorMatrix type="matrix" values="0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="#FCF9F2" />
    <rect x="42" y="42" width="${W - 84}" height="${H - 84}" fill="none" stroke="#1B2A41" stroke-width="2.8" />
    <rect x="52" y="52" width="${W - 104}" height="${H - 104}" fill="none" stroke="#7A4612" stroke-width="1.0" />

    <g id="header">
      <text x="${W / 2}" y="106" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="500" fill="#7A4612" letter-spacing="4">KINLOOM ARCHIVAL PLATE II · AFTER JOSEPH PRIESTLEY (1765) · UNIFORM CHRONOLOGICAL SCALE</text>
      <text x="${W / 2}" y="168" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="54" font-weight="600" fill="#1B2A41" letter-spacing="1.8">A CHART OF BIOGRAPHY · ${esc(archive.title.toUpperCase())}</text>
      <text x="${W / 2}" y="206" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="21" fill="#4A3D2E">${esc(archive.subtitle)}</text>
    </g>

    <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${plotBottom - plotTop}" fill="#FCF9F2" stroke="#1B2A41" stroke-width="1.4" />
    <line x1="${plotLeft}" y1="${plotTop - 26}" x2="${plotRight}" y2="${plotTop - 26}" stroke="#1B2A41" stroke-width="1.2" />
    <line x1="${plotLeft}" y1="${plotBottom + 10}" x2="${plotRight}" y2="${plotBottom + 10}" stroke="#1B2A41" stroke-width="1.2" />

    <g id="grid">${gridSvg.join('\n')}</g>
    <g id="centuries">${centurySvg}</g>
    <g id="bands">${bandFrameSvg}</g>
    <g id="droplines">${dropLinesSvg.join('\n')}</g>
    <g id="marriages">${marriageSvg.join('\n')}</g>
    <g id="bars">${barsSvg.join('\n')}</g>

    <g id="colophon">
      <line x1="78" y1="2238" x2="3522" y2="2238" stroke="#1B2A41" stroke-width="1.2" />
      <text x="78" y="2274" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="1.4">COPPERPLATE KEY</text>
      <line x1="78" y1="2294" x2="78" y2="2308" stroke="#1B2A41" stroke-width="1.6" />
      <rect x="78" y="2298" width="44" height="6" fill="#1B2A41" />
      <line x1="122" y1="2294" x2="122" y2="2308" stroke="#1B2A41" stroke-width="1.6" />
      <text x="134" y="2306" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Exact dates</text>

      <line x1="255" y1="2301" x2="270" y2="2301" stroke="#7A4612" stroke-width="2" stroke-dasharray="2.5,2.5" />
      <rect x="270" y="2298" width="38" height="6" fill="#7A4612" />
      <line x1="308" y1="2301" x2="323" y2="2301" stroke="#7A4612" stroke-width="2" stroke-dasharray="2.5,2.5" />
      <text x="335" y="2306" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Approximate (c.) dates</text>

      <line x1="538" y1="2292" x2="538" y2="2310" stroke="#1B2A41" stroke-width="1.2" opacity="0.6" />
      <circle cx="538" cy="2292" r="2.5" fill="#1B2A41" />
      <text x="550" y="2306" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Parent → child birth drop-line</text>

      <polygon points="782,2296 787,2301 782,2306 777,2301" fill="#FCF9F2" stroke="#B57A2B" stroke-width="1.3" />
      <text x="796" y="2306" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">Marriage</text>

      <text x="${W / 2}" y="2284" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="17.5" font-weight="600" fill="#1B2A41">${esc(physicalSizeLabel)} · Scale ${yearMin}–${yearMax} (${yearMax - yearMin} Years)</text>
      <text x="${W / 2}" y="2310" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#5A4B3A">${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.portraitsCount} PORTRAITS · ${esc(yearSpan)}${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} LIVING REDACTED` : ''}</text>

      ${renderBuiltWithKinloomBadge({ x: 3290, y: 2262, dark: false, scale: 1.45 })}
    </g>
  </svg>`;
}
