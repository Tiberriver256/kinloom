import {
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  romanNumeral,
  shortName,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson } from './types.js';

function orderColumnMembers(archive: PreparedPrintArchive, gen: number): PrintPerson[] {
  const members = archive.people.filter((p) => p.generation === gen);
  const branchRank = new Map(archive.branches.map((b, i) => [b.key, i]));
  const baseSorted = [...members].sort((a, b) => {
    const ba = branchRank.get(a.branchKey) as number;
    const bb = branchRank.get(b.branchKey) as number;
    if (ba !== bb) {
      return ba - bb;
    }
    return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.fullName.localeCompare(b.fullName);
  });

  const placed = new Set<string>();
  const ordered: PrintPerson[] = [];
  const memberSet = new Set(members.map((m) => m.id));
  for (const p of baseSorted) {
    if (placed.has(p.id)) {
      continue;
    }
    ordered.push(p);
    placed.add(p.id);
    for (const spId of p.spouses) {
      if (memberSet.has(spId) && !placed.has(spId)) {
        ordered.push(archive.byId.get(spId) as PrintPerson);
        placed.add(spId);
      }
    }
  }
  return ordered;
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
  const colLeft = 225;
  const colRight = 3375;
  const colStep = gens === 1 ? 0 : (colRight - colLeft) / (gens - 1);
  const cardW = Math.min(256, Math.max(175, gens === 1 ? 256 : colStep * 0.72));
  const topY = 250;
  const bottomY = 2215;

  const genCounts: number[] = [];
  const genYears: string[] = [];
  const pos = new Map<
    string,
    {
      readonly cx: number;
      readonly cy: number;
      readonly w: number;
      readonly h: number;
      readonly isFocal: boolean;
    }
  >();

  const pivotGen = archive.focalPerson?.generation ?? Math.ceil(gens / 2);

  for (let g = 1; g <= gens; g += 1) {
    const sorted = orderColumnMembers(archive, g);
    genCounts.push(sorted.length);
    const births = sorted.map((p) => p.birthYear).filter((y): y is number => y !== null);
    genYears.push(births.length > 0 ? String(Math.min(...births)) : `GEN ${romanNumeral(g)}`);

    const cx = gens === 1 ? W / 2 : colLeft + (g - 1) * colStep;
    const n = sorted.length;
    if (n === 0) {
      continue;
    }

    // Reserve lower-right area for title block on rightmost columns
    const inTitleBlockCols = cx + cardW / 2 > 2430;
    const maxAvailBottom = inTitleBlockCols ? 1530 : bottomY - 50;
    const minAvailTop = topY + 60;
    const availH = maxAvailBottom - minAvailTop;

    const desiredSpan = Math.min(availH, Math.max(0, (n - 1) * 140));
    const yMin = n === 1 ? minAvailTop + availH * 0.42 : minAvailTop + (availH - desiredSpan) / 2;
    const yMax = n === 1 ? yMin : yMin + desiredSpan;

    sorted.forEach((p, idx) => {
      const cy = n === 1 ? yMin : yMin + (idx * (yMax - yMin)) / (n - 1);
      const isFocal = p.isFocal || p.isFocalSpouse;
      const cardH = isFocal ? 88 : p.portraitHref ? 74 : 62;
      pos.set(p.id, { cx, cy, w: cardW, h: cardH, isFocal });
    });
  }

  const colGuides: string[] = [];
  for (let g = 1; g <= gens; g += 1) {
    const cx = gens === 1 ? W / 2 : colLeft + (g - 1) * colStep;
    const guideBottom = cx + cardW / 2 > 2430 ? 1560 : 2265;
    const cnt = genCounts[g - 1] as number;
    colGuides.push(`
      <line x1="${cx.toFixed(1)}" y1="196" x2="${cx.toFixed(1)}" y2="${guideBottom}" stroke="#D6C9B4" stroke-width="0.9" stroke-dasharray="3,6" opacity="0.7" />
      <text x="${cx.toFixed(1)}" y="148" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#7A4612" letter-spacing="2">GEN ${romanNumeral(g)}</text>
      <text x="${cx.toFixed(1)}" y="170" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#6B5A45">${esc(genYears[g - 1] as string)} · ${cnt} ${cnt === 1 ? 'LIFE' : 'LIVES'}</text>
      <line x1="${(cx - 46).toFixed(1)}" y1="182" x2="${(cx + 46).toFixed(1)}" y2="182" stroke="#1B2A41" stroke-width="1.3" />
    `);
  }

  const threadsCollateral: string[] = [];
  const threadsSpouse: string[] = [];
  const threadsDirect: string[] = [];

  for (const [parentId, childId] of archive.parentChildEdges) {
    const a = pos.get(parentId) as NonNullable<ReturnType<typeof pos.get>>;
    const b = pos.get(childId) as NonNullable<ReturnType<typeof pos.get>>;
    const parent = archive.byId.get(parentId) as PrintPerson;
    const child = archive.byId.get(childId) as PrintPerson;
    const x1 = a.cx + a.w / 2;
    const y1 = a.cy;
    const x2 = b.cx - b.w / 2;
    const y2 = b.cy;
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.52);
    const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

    if (parent.isDirectLine && child.isDirectLine) {
      threadsDirect.push(`
        <path d="${d}" fill="none" stroke="#1B2A41" stroke-width="6.8" stroke-linecap="round" opacity="0.92" />
        <path d="${d}" fill="none" stroke="#537299" stroke-width="1.6" stroke-linecap="round" opacity="0.85" />
      `);
    } else if (parent.isSpouseAncestor && (child.isSpouseAncestor || child.isDirectDescendant)) {
      threadsSpouse.push(`
        <path d="${d}" fill="none" stroke="#7A4612" stroke-width="4.2" stroke-linecap="round" opacity="0.82" />
        <path d="${d}" fill="none" stroke="#D89C56" stroke-width="1.1" stroke-linecap="round" opacity="0.8" />
      `);
    } else {
      const palette = archive.branchByKey.get(child.branchKey) as NonNullable<
        ReturnType<typeof archive.branchByKey.get>
      >;
      threadsCollateral.push(
        `<path d="${d}" fill="none" stroke="${palette.soft}" stroke-width="1.9" stroke-linecap="round" opacity="0.50" />`
      );
    }
  }

  const spouseClasps: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as NonNullable<ReturnType<typeof pos.get>>;
    const b = pos.get(bId) as NonNullable<ReturnType<typeof pos.get>>;
    if (Math.abs(a.cx - b.cx) >= 10) {
      continue;
    }
    const isFocal = a.isFocal && b.isFocal;
    const topNode = a.cy < b.cy ? a : b;
    const botNode = a.cy < b.cy ? b : a;
    const y1 = topNode.cy + topNode.h / 2;
    const y2 = botNode.cy - botNode.h / 2;
    if (y2 > y1 + 4) {
      const x = a.cx;
      const my = (y1 + y2) / 2;
      spouseClasps.push(`
        <line x1="${(x - 3).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x - 3).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isFocal ? '#B57A2B' : '#9B7544'}" stroke-width="${isFocal ? 2.2 : 1.3}" />
        <line x1="${(x + 3).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x + 3).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isFocal ? '#B57A2B' : '#9B7544'}" stroke-width="${isFocal ? 2.2 : 1.3}" />
        <polygon points="${x.toFixed(1)},${(my - 5).toFixed(1)} ${(x + 5).toFixed(1)},${my.toFixed(1)} ${x.toFixed(1)},${(my + 5).toFixed(1)} ${(x - 5).toFixed(1)},${my.toFixed(1)}" fill="#F5EFE2" stroke="${isFocal ? '#B57A2B' : '#8C6239'}" stroke-width="1.4" />
      `);
    }
  }

  const clipDefs: string[] = [];
  const cardsSvg: string[] = [];
  for (const p of archive.people) {
    const pt = pos.get(p.id) as NonNullable<ReturnType<typeof pos.get>>;
    const palette = archive.branchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof archive.branchByKey.get>
    >;
    const x = pt.cx - pt.w / 2;
    const y = pt.cy - pt.h / 2;
    const borderCol = pt.isFocal ? '#B57A2B' : p.isDirectLine ? '#1B2A41' : palette.soft;
    const fillCol = pt.isFocal ? '#FFFDF8' : '#FCF9F2';

    let leftVisual: string;
    let textLeftX: number;
    if (p.portraitHref) {
      const pr = pt.isFocal ? 30 : 23;
      const pcx = x + pr + 10;
      const pcy = pt.cy;
      clipDefs.push(
        `<clipPath id="p4_clip_${esc(p.id)}"><circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${(pr - 2).toFixed(1)}" /></clipPath>`
      );
      leftVisual = `
        <circle cx="${pcx.toFixed(1)}" cy="${pcy.toFixed(1)}" r="${pr}" fill="#EAE0CC" stroke="${borderCol}" stroke-width="${pt.isFocal ? 2.2 : 1.5}" />
        <image href="${esc(p.portraitHref)}" x="${(pcx - pr + 2).toFixed(1)}" y="${(pcy - pr + 2).toFixed(1)}" width="${((pr - 2) * 2).toFixed(1)}" height="${((pr - 2) * 2).toFixed(1)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p4_clip_${esc(p.id)})" filter="url(#sepiaCameo4)" />
      `;
      textLeftX = pcx + pr + 10;
    } else {
      leftVisual = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="5" height="${pt.h}" fill="${palette.main}" />`;
      textLeftX = x + 15;
    }

    const availChars = p.portraitHref ? 17 : 23;
    const displayName = shortName(p.fullName, availChars);
    const placeShort = (p.placeName.split(',')[0] ?? '').slice(0, 19);

    cardsSvg.push(`
      <g class="loom-card" data-id="${esc(p.id)}">
        <rect x="${(x + 2).toFixed(1)}" y="${(y + 3).toFixed(1)}" width="${pt.w.toFixed(1)}" height="${pt.h}" rx="3" fill="#1B2A41" opacity="0.06" />
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pt.w.toFixed(1)}" height="${pt.h}" rx="3" fill="${fillCol}" stroke="${borderCol}" stroke-width="${pt.isFocal ? 2.4 : p.isDirectLine ? 1.5 : 1.0}" />
        ${leftVisual}
        <text x="${textLeftX.toFixed(1)}" y="${(pt.cy - (placeShort ? 10 : 4)).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${pt.isFocal ? 16 : 14}" font-weight="${pt.isFocal || p.isDirectLine ? 600 : 500}" fill="#1B2A41">${esc(displayName)}</text>
        <text x="${textLeftX.toFixed(1)}" y="${(pt.cy + (placeShort ? 8 : 14)).toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="500" fill="${palette.main}">${esc(p.lifespanLabel)}</text>
        ${placeShort ? `<text x="${textLeftX.toFixed(1)}" y="${(pt.cy + 24).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12" fill="#6B5A45">${esc(placeShort)}</text>` : ''}
      </g>
    `);
  }

  const maxGenCount = Math.max(1, ...genCounts);
  const barStep = Math.min(42, Math.floor(420 / Math.max(1, genCounts.length)));
  const barW = Math.max(12, Math.min(26, barStep - 8));
  const barChartSvg = genCounts
    .slice(0, 12)
    .map((cnt, idx) => {
      const bx = idx * barStep;
      const bh = Math.round((cnt / maxGenCount) * 76);
      const by = 84 - bh;
      const isPivot = idx + 1 === pivotGen;
      return `
        <rect x="${bx}" y="${by}" width="${barW}" height="${bh}" fill="${isPivot ? '#7A4612' : '#1B2A41'}" opacity="${isPivot ? 0.92 : 0.78}" />
        <text x="${bx + barW / 2}" y="${by - 6}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11" font-weight="600" fill="#1B2A41">${cnt}</text>
        <text x="${bx + barW / 2}" y="102" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="10.5" fill="#6B5A45">${romanNumeral(idx + 1)}</text>
      `;
    })
    .join('\n');

  const rulerTicks: string[] = [];
  for (let i = 0; i <= 20; i += 1) {
    const rx = i * 25;
    const isInch = i % 4 === 0;
    const isHalf = i % 2 === 0;
    const th = isInch ? 14 : isHalf ? 9 : 5;
    rulerTicks.push(
      `<line x1="${rx}" y1="0" x2="${rx}" y2="${th}" stroke="#1B2A41" stroke-width="${isInch ? 1.5 : 0.9}" />`
    );
    if (isInch) {
      rulerTicks.push(
        `<text x="${rx}" y="28" text-anchor="${i === 0 ? 'start' : i === 20 ? 'end' : 'middle'}" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#1B2A41">${i / 4}"</text>`
      );
    }
  }

  const branchLegendRows = archive.branches.slice(0, 4).map((b, idx) => {
    const y = 44 + idx * 35;
    return `
      <line x1="0" y1="${y}" x2="54" y2="${y}" stroke="${b.main}" stroke-width="${idx === 0 ? 6.2 : idx === 1 ? 4.0 : 2.2}" stroke-linecap="round" />
      <text x="68" y="${y + 5}" font-family="${PRINT_SERIF_FONT}" font-size="16" font-weight="${idx === 0 ? 600 : 400}" fill="#1B2A41">${esc(shortName(b.label, 28))}</text>
    `;
  });

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <filter id="sepiaCameo4">
        <feColorMatrix type="matrix" values="0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="#F5EFE2" />
    <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="#1B2A41" stroke-width="2.6" />
    <rect x="54" y="54" width="${W - 108}" height="${H - 108}" fill="none" stroke="#7A4612" stroke-width="0.9" />

    <text x="92" y="96" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="#7A4612" letter-spacing="3.5">KINLOOM SIGNATURE PLATE IV · BRAIDED ARCHITECTURAL LOOM LITHOGRAPH</text>
    <text x="3508" y="96" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="500" fill="#1B2A41" letter-spacing="2">CHRONOLOGICAL FLOW ${esc(yearSpan)} · ${esc(physicalSizeLabel.toUpperCase())}</text>
    <line x1="92" y1="112" x2="3508" y2="112" stroke="#1B2A41" stroke-width="1.2" />

    <g id="column-guides">${colGuides.join('\n')}</g>
    <g id="threads-collateral">${threadsCollateral.join('\n')}</g>
    <g id="threads-spouse">${threadsSpouse.join('\n')}</g>
    <g id="threads-direct">${threadsDirect.join('\n')}</g>
    <g id="spouse-clasps">${spouseClasps.join('\n')}</g>
    <g id="cards">${cardsSvg.join('\n')}</g>

    <g id="title-block" transform="translate(2470, 1615)">
      <rect x="0" y="0" width="1038" height="685" fill="#FCF9F2" stroke="#1B2A41" stroke-width="2.2" />
      <rect x="8" y="8" width="1022" height="669" fill="none" stroke="#7A4612" stroke-width="0.8" />
      <text x="36" y="54" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#7A4612" letter-spacing="3">ARCHIVAL GENEALOGY LITHOGRAPH · NO. 04</text>
      <text x="36" y="114" font-family="${PRINT_SERIF_FONT}" font-size="44" font-weight="600" fill="#1B2A41">${esc(shortName(archive.title, 34))}</text>
      <text x="36" y="162" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="19.5" fill="#4A3D2E">${esc(archive.subtitle)}</text>
      <line x1="36" y1="194" x2="1002" y2="194" stroke="#1B2A41" stroke-width="1.2" />

      <g transform="translate(36, 226)">
        <text x="0" y="14" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">THREAD WEIGHTS</text>
        ${branchLegendRows.join('\n')}
      </g>

      <line x1="486" y1="212" x2="486" y2="438" stroke="#C9B99B" stroke-width="1" />

      <g transform="translate(524, 226)">
        <text x="0" y="14" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">LIVES PER GENERATION (TOTAL ${archive.stats.peopleCount})</text>
        <g transform="translate(14, 56)">${barChartSvg}</g>
      </g>

      <line x1="36" y1="456" x2="1002" y2="456" stroke="#1B2A41" stroke-width="1.2" />

      <g transform="translate(36, 488)">
        <text x="0" y="12" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="2">PRINT SIZING RULER (1:1 AT ${esc(physicalSizeLabel.toUpperCase())})</text>
        <g transform="translate(0, 26)">
          <line x1="0" y1="0" x2="500" y2="0" stroke="#1B2A41" stroke-width="1.5" />
          ${rulerTicks.join('\n')}
        </g>
        <text x="0" y="96" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#5A4B3A">${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.portraitsCount} PORTRAITS${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} LIVING REDACTED` : ''}</text>
        <text x="0" y="122" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="#6B5A45">Kinloom Architectural Braided Lineage · Printed on Warm Rag</text>
      </g>

      ${renderBuiltWithKinloomBadge({ x: 786, y: 540, dark: false, scale: 1.6 })}
    </g>
  </svg>`;
}
