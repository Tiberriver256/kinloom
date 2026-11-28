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
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson } from './types.js';

function orderGenerationRow(archive: PreparedPrintArchive, gen: number): PrintPerson[] {
  const members = archive.people.filter((p) => p.generation === gen);
  const branchRank = new Map(archive.branches.map((b, i) => [b.key, i]));

  // Sort by branch, then direct line, then birth year, then name
  const baseSorted = [...members].sort((a, b) => {
    const ba = branchRank.get(a.branchKey) as number;
    const bb = branchRank.get(b.branchKey) as number;
    if (ba !== bb) {
      return ba - bb;
    }
    return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.fullName.localeCompare(b.fullName);
  });

  // Group spouses adjacent within the same generation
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

function wrapNoteLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  const lines: string[] = [];
  let current = words[0] as string;
  for (let i = 1; i < words.length; i += 1) {
    const w = words[i] as string;
    if (`${current} ${w}`.length <= maxChars) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      current = w;
      if (lines.length === maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        lines.push(rest.length > maxChars ? `${rest.slice(0, maxChars - 1).trimEnd()}…` : rest);
        return lines;
      }
    }
  }
  lines.push(current);
  return lines.slice(0, maxLines);
}

export function renderCanterburyRollSvg(archive: PreparedPrintArchive, physicalSizeLabel: string): string {
  const W = 2400;
  const H = 3600;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      dark: false,
      plateNumber: 'I',
      plateTitle: 'Roll of Descent',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const rollLeft = 450;
  const rollRight = 1950;
  const rollWidth = rollRight - rollLeft;
  const rollCenter = (rollLeft + rollRight) / 2;

  const gens = Math.max(1, archive.generationsCount);
  const topY = 460;
  const bottomY = 3210;
  const genStep = gens === 1 ? 0 : (bottomY - topY) / (gens - 1);

  const genBaseY = new Map<number, number>();
  const genEarliestYear = new Map<number, string>();
  const pos = new Map<
    string,
    { readonly x: number; readonly y: number; readonly r: number; readonly isFocal: boolean }
  >();

  for (let g = 1; g <= gens; g += 1) {
    const row = orderGenerationRow(archive, g);
    const baseY = gens === 1 ? (topY + bottomY) / 2 : topY + (g - 1) * genStep;
    genBaseY.set(g, baseY);

    const births = row.map((p) => p.birthYear).filter((y): y is number => y !== null);
    genEarliestYear.set(g, births.length > 0 ? String(Math.min(...births)) : `GEN ${romanNumeral(g)}`);

    const n = row.length;
    if (n === 0) {
      continue;
    }
    if (n === 1) {
      const only = row[0] as PrintPerson;
      const isFocal = only.isFocal || only.isFocalSpouse;
      pos.set(only.id, { x: rollCenter, y: baseY, r: isFocal ? 44 : 40, isFocal });
    } else if (n <= 3) {
      const span = Math.min(rollWidth - 440, (n - 1) * 290);
      const startX = rollCenter - span / 2;
      row.forEach((p, idx) => {
        const isFocal = p.isFocal || p.isFocalSpouse;
        pos.set(p.id, {
          x: startX + (idx * span) / (n - 1),
          y: baseY,
          r: isFocal ? 44 : 36,
          isFocal,
        });
      });
    } else if (n <= 7) {
      const margin = n <= 5 ? 180 : 70;
      const usable = rollWidth - margin * 2;
      row.forEach((p, idx) => {
        const isFocal = p.isFocal || p.isFocalSpouse;
        pos.set(p.id, {
          x: rollLeft + margin + (idx * usable) / (n - 1),
          y: baseY,
          r: isFocal ? 42 : p.portraitHref ? 34 : 30,
          isFocal,
        });
      });
    } else {
      const margin = 32;
      const usable = rollWidth - margin * 2;
      const stagger = Math.min(84, Math.max(46, genStep * 0.28));
      row.forEach((p, idx) => {
        const isFocal = p.isFocal || p.isFocalSpouse;
        const x = rollLeft + margin + (idx * usable) / (n - 1);
        const yOffset = idx % 2 === 0 ? -stagger : stagger;
        pos.set(p.id, {
          x,
          y: baseY + yOffset,
          r: isFocal ? 40 : p.portraitHref ? 29 : 25,
          isFocal,
        });
      });
    }
  }

  const clipDefs: string[] = [];
  for (const p of archive.people) {
    if (!p.portraitHref) {
      continue;
    }
    const pt = pos.get(p.id) as {
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly isFocal: boolean;
    };
    const rInner = Math.max(6, pt.r - 5);
    clipDefs.push(
      `<clipPath id="p1_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rInner.toFixed(1)}" /></clipPath>`
    );
  }

  const genGuides: string[] = [];
  for (let g = 1; g <= gens; g += 1) {
    const y = genBaseY.get(g) as number;
    const yrLabel = genEarliestYear.get(g) as string;
    genGuides.push(`
      <line x1="418" y1="${y.toFixed(1)}" x2="1982" y2="${y.toFixed(1)}" stroke="#C9B99B" stroke-width="0.7" stroke-dasharray="3,6" opacity="0.55" />
      <text x="410" y="${(y - 4).toFixed(1)}" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="500" fill="#8C6D46" letter-spacing="1.2">GEN ${romanNumeral(g)}</text>
      <text x="410" y="${(y + 13).toFixed(1)}" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#A08663">${esc(yrLabel)}</text>
      <text x="1990" y="${(y - 4).toFixed(1)}" text-anchor="start" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="500" fill="#8C6D46" letter-spacing="1.2">GEN ${romanNumeral(g)}</text>
      <text x="1990" y="${(y + 13).toFixed(1)}" text-anchor="start" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#A08663">${esc(yrLabel)}</text>
    `);
  }

  const spouseSvg: string[] = [];
  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as {
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly isFocal: boolean;
    };
    const b = pos.get(bId) as {
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly isFocal: boolean;
    };
    const isFocalPair = a.isFocal && b.isFocal;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    if (Math.abs(a.y - b.y) < 16) {
      spouseSvg.push(`
        <line x1="${a.x.toFixed(1)}" y1="${(a.y - 3).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(b.y - 3).toFixed(1)}" stroke="${isFocalPair ? '#B57A2B' : '#9B7544'}" stroke-width="${isFocalPair ? 2.2 : 1.4}" opacity="0.85" />
        <line x1="${a.x.toFixed(1)}" y1="${(a.y + 3).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(b.y + 3).toFixed(1)}" stroke="${isFocalPair ? '#B57A2B' : '#9B7544'}" stroke-width="${isFocalPair ? 2.2 : 1.4}" opacity="0.85" />
        <polygon points="${mx.toFixed(1)},${(my - 6).toFixed(1)} ${(mx + 6).toFixed(1)},${my.toFixed(1)} ${mx.toFixed(1)},${(my + 6).toFixed(1)} ${(mx - 6).toFixed(1)},${my.toFixed(1)}" fill="#FCF9F2" stroke="${isFocalPair ? '#B57A2B' : '#8C6239'}" stroke-width="1.5" />
      `);
    } else {
      const cy1 = Math.min(a.y, b.y) - 18;
      spouseSvg.push(
        `<path d="M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${cy1.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}" fill="none" stroke="#9B7544" stroke-width="1.6" stroke-dasharray="4,3" opacity="0.72" />`
      );
    }
  }

  const ribbonSvg: string[] = [];
  for (const child of archive.people) {
    if (child.parents.length === 0) {
      continue;
    }
    const cp = pos.get(child.id) as {
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly isFocal: boolean;
    };
    let sx: number;
    let sy: number;
    if (child.parents.length >= 2) {
      const p1 = pos.get(child.parents[0] as string) as {
        readonly x: number;
        readonly y: number;
        readonly r: number;
      };
      const p2 = pos.get(child.parents[1] as string) as {
        readonly x: number;
        readonly y: number;
        readonly r: number;
      };
      sx = (p1.x + p2.x) / 2;
      sy = (p1.y + p2.y) / 2 + 12;
    } else {
      const p1 = pos.get(child.parents[0] as string) as {
        readonly x: number;
        readonly y: number;
        readonly r: number;
      };
      sx = p1.x;
      sy = p1.y + p1.r;
    }
    const tx = cp.x;
    const ty = cp.y - cp.r;
    const dy = Math.max(40, ty - sy);
    const dPath = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${sx.toFixed(1)} ${(sy + dy * 0.48).toFixed(1)}, ${tx.toFixed(1)} ${(ty - dy * 0.48).toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`;
    const palette = archive.branchByKey.get(child.branchKey) as NonNullable<
      ReturnType<typeof archive.branchByKey.get>
    >;
    const outerW = child.isDirectLine ? 6.2 : 4.0;
    const innerW = child.isDirectLine ? 2.1 : 1.3;
    const opacity = child.isDirectLine ? 0.92 : 0.62;
    ribbonSvg.push(`
      <path d="${dPath}" fill="none" stroke="${palette.main}" stroke-width="${outerW}" stroke-linecap="round" opacity="${opacity}" />
      <path d="${dPath}" fill="none" stroke="#F5EFE2" stroke-width="${innerW}" stroke-linecap="round" opacity="${opacity}" />
    `);
  }

  const nodesSvg: string[] = [];
  for (const p of archive.people) {
    const pt = pos.get(p.id) as {
      readonly x: number;
      readonly y: number;
      readonly r: number;
      readonly isFocal: boolean;
    };
    const palette = archive.branchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof archive.branchByKey.get>
    >;
    const ringColor = pt.isFocal ? '#B57A2B' : palette.main;
    const rOuter = pt.r;
    const rMid = Math.max(6, pt.r - 4.5);

    const interior = p.portraitHref
      ? `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rMid.toFixed(1)}" fill="#E9DEC9" />
        <image href="${esc(p.portraitHref)}" x="${(pt.x - rMid).toFixed(1)}" y="${(pt.y - rMid).toFixed(1)}" width="${(rMid * 2).toFixed(1)}" height="${(rMid * 2).toFixed(1)}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p1_clip_${esc(p.id)})" filter="url(#sepiaCameo)" />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rMid.toFixed(1)}" fill="none" stroke="${ringColor}" stroke-width="1.2" opacity="0.85" />
      `
      : `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rMid.toFixed(1)}" fill="#FAF5EA" stroke="${palette.soft}" stroke-width="0.9" opacity="0.95" />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${Math.max(4, rMid - 3.5).toFixed(1)}" fill="none" stroke="${palette.soft}" stroke-width="0.5" stroke-dasharray="2,2" opacity="0.55" />
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + 5.5).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${rOuter >= 35 ? 16 : 13.5}" font-weight="600" fill="${palette.main}" letter-spacing="0.8">${esc(initials(p.fullName))}</text>
      `;

    const displayName = shortName(p.fullName, rOuter <= 30 ? 19 : 25);
    const labelY = pt.y + rOuter + 18;
    const datesY = labelY + 15;
    const pillW = Math.max(110, displayName.length * 7.8 + 16);

    nodesSvg.push(`
      <g class="person-node" data-id="${esc(p.id)}">
        ${pt.isFocal ? `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${(rOuter + 5.5).toFixed(1)}" fill="none" stroke="#B57A2B" stroke-width="1.2" stroke-dasharray="4,3" />` : ''}
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rOuter.toFixed(1)}" fill="#FCF9F2" stroke="${ringColor}" stroke-width="${pt.isFocal ? 3.2 : 2.2}" />
        ${interior}
        <rect x="${(pt.x - pillW / 2).toFixed(1)}" y="${(labelY - 13).toFixed(1)}" width="${pillW.toFixed(1)}" height="33" rx="4" fill="#F5EFE2" fill-opacity="0.92" />
        <text x="${pt.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${pt.isFocal ? 16 : 14}" font-weight="${pt.isFocal || p.isDirectLine ? 600 : 500}" fill="#1B2A41">${esc(displayName)}</text>
        <text x="${pt.x.toFixed(1)}" y="${datesY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="400" fill="#6B5A45">${esc(p.lifespanLabel)}</text>
      </g>
    `);
  }

  // Dynamic marginalia derived from the archive's real milestone events
  const leftNotes: string[] = [];
  const rightNotes: string[] = [];
  const marginaliaEvents = archive.milestoneEvents.slice(0, 10);
  marginaliaEvents.forEach((me, idx) => {
    const isLeft = idx % 2 === 0;
    const colIdx = Math.floor(idx / 2);
    const y = 460 + colIdx * 540;
    const x = isLeft ? 96 : 2304;
    const align = isLeft ? 'start' : 'end';
    const ruleX1 = isLeft ? x : x - 210;
    const ruleX2 = isLeft ? x + 210 : x;
    const lines = wrapNoteLines(`${me.shortTitle} — ${me.subtitle}`, 26, 4);
    const textLines = lines
      .map(
        (ln, i) =>
          `<text x="${x}" y="${y + 22 + i * 20}" text-anchor="${align}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="#4A3D2E">${esc(ln)}</text>`
      )
      .join('\n');
    const block = `
      <g class="marginalia">
        <line x1="${ruleX1}" y1="${y - 16}" x2="${ruleX2}" y2="${y - 16}" stroke="#B89B72" stroke-width="0.9" />
        <text x="${x}" y="${y}" text-anchor="${align}" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#8B3A2B" letter-spacing="0.9">${esc(me.year)} · ARCHIVAL NOTE</text>
        ${textLines}
      </g>
    `;
    if (isLeft) {
      leftNotes.push(block);
    } else {
      rightNotes.push(block);
    }
  });

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const privacyTag =
    archive.stats.redactedCount > 0
      ? ` · ${archive.stats.redactedCount} LIVING REDACTED`
      : ' · PUBLIC ARCHIVAL EDITION';

  const legendItems = archive.branches.slice(0, 4).map((b, idx) => {
    const x = idx % 2 === 0 ? 96 : 310;
    const y = idx < 2 ? 3432 : 3464;
    return `
      <line x1="${x}" y1="${y - 4}" x2="${x + 34}" y2="${y - 4}" stroke="${b.main}" stroke-width="5.5" stroke-linecap="round" />
      <line x1="${x}" y1="${y - 4}" x2="${x + 34}" y2="${y - 4}" stroke="#F5EFE2" stroke-width="1.8" stroke-linecap="round" />
      <text x="${x + 44}" y="${y}" font-family="${PRINT_SERIF_FONT}" font-size="15" fill="#1B2A41">${esc(shortName(b.label, 20))}</text>
    `;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <radialGradient id="vellumBg" cx="50%" cy="46%" r="68%">
        <stop offset="0%" stop-color="#FAF5E9" />
        <stop offset="72%" stop-color="#F5EFE2" />
        <stop offset="100%" stop-color="#EAE0CC" />
      </radialGradient>
      <filter id="sepiaCameo">
        <feColorMatrix type="matrix" values="0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0" />
      </filter>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="url(#vellumBg)" />
    <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="#1B2A41" stroke-width="2.6" />
    <rect x="56" y="56" width="${W - 112}" height="${H - 112}" fill="none" stroke="#7A4612" stroke-width="1.1" />
    <rect x="64" y="64" width="${W - 128}" height="${H - 128}" fill="none" stroke="#C9B99B" stroke-width="0.6" />

    ${[
      [56, 56],
      [W - 56, 56],
      [56, H - 56],
      [W - 56, H - 56],
    ]
      .map(
        ([cx, cy]) =>
          `<circle cx="${cx}" cy="${cy}" r="6" fill="#F5EFE2" stroke="#7A4612" stroke-width="1.2" /><circle cx="${cx}" cy="${cy}" r="2.2" fill="#1B2A41" />`
      )
      .join('')}

    <line x1="365" y1="365" x2="365" y2="3310" stroke="#C9B99B" stroke-width="0.9" opacity="0.7" />
    <line x1="2035" y1="365" x2="2035" y2="3310" stroke="#C9B99B" stroke-width="0.9" opacity="0.7" />

    <g id="header">
      <text x="${W / 2}" y="128" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="500" fill="#7A4612" letter-spacing="4.2">KINLOOM ARCHIVAL PLATE I · ROTULUS GENEALOGICUS · ${esc(yearSpan)}</text>
      <text x="${W / 2}" y="206" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="64" font-weight="600" fill="#1B2A41" letter-spacing="0.6">${esc(archive.title)}</text>
      <text x="${W / 2}" y="254" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="24" fill="#4A3D2E">${esc(archive.subtitle)}</text>
      <line x1="340" y1="296" x2="1165" y2="296" stroke="#7A4612" stroke-width="1.1" />
      <polygon points="1200,289 1208,296 1200,303 1192,296" fill="#7A4612" />
      <line x1="1235" y1="296" x2="2060" y2="296" stroke="#7A4612" stroke-width="1.1" />
      <text x="${W / 2}" y="330" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="13" fill="#6B5A45" letter-spacing="1.8">${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.portraitsCount} ARCHIVAL PORTRAITS${esc(privacyTag)}</text>
    </g>

    <g id="gen-guides">${genGuides.join('\n')}</g>
    <g id="marginalia-left">${leftNotes.join('\n')}</g>
    <g id="marginalia-right">${rightNotes.join('\n')}</g>
    <g id="ribbons">${ribbonSvg.join('\n')}</g>
    <g id="spouses">${spouseSvg.join('\n')}</g>
    <g id="nodes">${nodesSvg.join('\n')}</g>

    <g id="colophon">
      <line x1="96" y1="3360" x2="2304" y2="3360" stroke="#1B2A41" stroke-width="1.4" />
      <line x1="96" y1="3366" x2="2304" y2="3366" stroke="#7A4612" stroke-width="0.6" />
      <text x="96" y="3404" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="600" fill="#7A4612" letter-spacing="1.5">LINEAGE RIBBONS</text>
      ${legendItems.join('\n')}
      <text x="${W / 2}" y="3416" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="#1B2A41">Archival Wall Print · ${esc(physicalSizeLabel)}</text>
      <text x="${W / 2}" y="3444" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#5A4B3A">${archive.stats.peopleCount} DOCUMENTED LIVES · ${archive.stats.generationsCount} GENERATIONS · ${esc(yearSpan)}</text>
      <text x="${W / 2}" y="3468" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="#6B5A45">Inspired by the 15th-century Canterbury Roll &amp; UPenn Ms. Roll 1066</text>
      ${renderBuiltWithKinloomBadge({ x: 2058, y: 3412, dark: false, scale: 1.5 })}
    </g>
  </svg>`;
}
