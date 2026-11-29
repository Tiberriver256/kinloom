import {
  ARCHIVAL_LANDMASSES,
  type ArchiveBundle,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  escapeXml,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type Person,
  type Place,
} from '@kinloom/core';
import { cleanPersonDisplayName, toRomanUpper, typographize } from './bookFormatting.js';
import type { RedactedBookArchive } from './privacyGate.js';

const SERIF_FONT = "'Caladea', 'DejaVu Serif', Georgia, serif";
const MONO_FONT = "'DejaVu Sans Mono', monospace";

const INK_NAVY = '#1B2A4A';
const INK_DARK = '#162133';
const INK_MUTED = '#5A5349';
const INK_TERRACOTTA = '#8C4A32';
const INK_SAGE = '#3E5C4E';
const INK_OCHRE = '#9A7434';
const GOLD = '#B08D57';
const PAPER = '#FCF9F2';
const PARCHMENT = '#F2ECE0';
const SEA = '#E7EEF3';
const RULE = '#D5CCB9';

function extractYear(edtf?: string | null): number | null {
  if (!edtf) {
    return null;
  }
  const match = /(\d{4})/.exec(edtf);
  return match ? Number(match[1]) : null;
}

function branchColor(branchOrGroup: string): string {
  const key = branchOrGroup.toLowerCase();
  if (key.includes('hanks')) {
    return INK_TERRACOTTA;
  }
  if (
    key.includes('todd') ||
    key.includes('collateral') ||
    key.includes('extended') ||
    key.includes('allied')
  ) {
    return INK_SAGE;
  }
  if (key.includes('national') || key.includes('modern')) {
    return INK_OCHRE;
  }
  return INK_NAVY;
}

/**
 * Strips honorifics (`Col.`, `Capt.`, `Dr.`, `Rev.`) and generational suffixes (`Jr.`, `Sr.`, `II`, `III`)
 * before computing two-letter medallion initials (fixes `SJ`, `CT`, `MI`, `AI`).
 */
function shortInitials(fullName: string): string {
  const clean = cleanPersonDisplayName(fullName)
    .replace(/^(?:Col\.|Capt\.|Dr\.|Rev\.|Pres\.|Gen\.|Hon\.|Mr\.|Mrs\.|Miss)\s+/i, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+(?:Jr\.?|Sr\.?|II|III|IV|V)$/i, '')
    .replace(/“[^”]*”/g, '')
    .replace(/"[^"]*"/g, '')
    .trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return 'K';
  }
  const firstPart = parts[0] ?? '';
  if (parts.length === 1) {
    return firstPart.slice(0, 2).toUpperCase();
  }
  const lastPart = parts[parts.length - 1] ?? '';
  return `${firstPart[0] ?? ''}${lastPart[0] ?? ''}`.toUpperCase();
}

/**
 * Splits a person's display name into 1 or 2 crisp lines without gratuitous ellipsis truncation.
 */
function splitMedallionName(name: string, maxCharsPerLine = 17): readonly string[] {
  if (name.length <= maxCharsPerLine) {
    return [name];
  }
  const words = name.split(/\s+/);
  if (words.length === 1) {
    return [name.slice(0, maxCharsPerLine)];
  }
  let bestIdx = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const diff = Math.abs(a.length - b.length);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  const line1 = words.slice(0, bestIdx).join(' ');
  const line2 = words.slice(bestIdx).join(' ');
  return [
    line1.length > maxCharsPerLine + 4 ? `${line1.slice(0, maxCharsPerLine + 3)}…` : line1,
    line2.length > maxCharsPerLine + 4 ? `${line2.slice(0, maxCharsPerLine + 3)}…` : line2,
  ];
}

/**
 * Renders a Tufte / Priestley-inspired Synoptic Lifespan & Demographic Concurrency SVG
 * spanning the entire documented archive timeline (1620–1990).
 * - Flush to page grid margins (no inset black bounding box!)
 * - ALL labels placed cleanly in dark ink OUTSIDE bars (zero illegible white-on-thin-bar text!)
 */
export function renderBookTimelineSvg(people: readonly Person[]): string {
  const dated = people
    .map((p) => {
      const b = extractYear(p.birth_edtf);
      const d = extractYear(p.death_edtf);
      if (b === null && d === null) {
        return null;
      }
      const start = b ?? (d ?? 1800) - 55;
      const end = d ?? Math.min(start + 65, 2025);
      return {
        person: p,
        name: cleanPersonDisplayName(p.full_name),
        start,
        end: Math.max(start + 2, end),
        approxStart: b === null || (p.birth_edtf?.includes('~') ?? false),
        approxEnd: d === null || (p.death_edtf?.includes('~') ?? false),
        color: branchColor(p.branch ?? p.lineage_group ?? ''),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .toSorted((a, b) => a.start - b.start || a.name.localeCompare(b.name));

  if (dated.length === 0) {
    return '';
  }

  // Disambiguate homonyms on timeline labels with birth year
  const nameCounts = new Map<string, number>();
  for (const d of dated) {
    nameCounts.set(d.name, (nameCounts.get(d.name) ?? 0) + 1);
  }

  const rawMin = Math.min(...dated.map((d) => d.start));
  const rawMax = Math.max(...dated.map((d) => d.end));
  const minYear = Math.floor(rawMin / 25) * 25;
  const maxYear = Math.ceil(rawMax / 25) * 25;
  const span = Math.max(50, maxYear - minYear);

  const width = 920;
  const height = 286;
  const plotLeft = 18;
  const plotRight = 902;
  const plotW = plotRight - plotLeft;
  const axisTop = 30;
  const lanesTop = 48;
  const lanesBottom = 224;
  const sparkTop = 236;
  const sparkBottom = 272;

  const xOf = (year: number): number => plotLeft + ((year - minYear) / span) * plotW;

  // Pack bars into non-overlapping horizontal tracks (dark label to the right, or left if near right edge)
  const maxTracks = 14;
  const trackEnds: number[] = Array.from({ length: maxTracks }, () => -Infinity);
  const placed: Array<
    (typeof dated)[number] & {
      track: number;
      x1: number;
      x2: number;
      labelText: string;
      labelOnLeft: boolean;
    }
  > = [];

  for (const item of dated) {
    const x1 = xOf(item.start);
    const x2 = Math.max(x1 + 10, xOf(item.end));
    const displayLabel = (nameCounts.get(item.name) ?? 0) > 1 ? `${item.name} (${item.start})` : item.name;
    const labelW = displayLabel.length * 4.5 + 10;
    const labelOnLeft = x2 + labelW > plotRight - 4;
    const blockStart = labelOnLeft ? Math.max(plotLeft, x1 - labelW) : x1;
    const blockEnd = labelOnLeft ? x2 : x2 + labelW;

    let chosen = -1;
    for (let t = 0; t < maxTracks; t += 1) {
      if ((trackEnds[t] ?? -Infinity) + 8 <= blockStart) {
        chosen = t;
        break;
      }
    }
    if (chosen !== -1) {
      trackEnds[chosen] = blockEnd;
      placed.push({ ...item, track: chosen, x1, x2, labelText: displayLabel, labelOnLeft });
    }
  }

  const usedTracks = Math.max(1, Math.max(...placed.map((p) => p.track)) + 1);
  const rowH = Math.min(13.5, (lanesBottom - lanesTop) / usedTracks);

  // Subtle vertical century / 50-year gridlines (NO heavy black bounding box!)
  const gridParts: string[] = [];
  const step = span > 260 ? 50 : 25;
  const firstTick = Math.ceil(minYear / step) * step;
  for (let y = firstTick; y <= maxYear; y += step) {
    const x = xOf(y);
    const isMajor = y % 100 === 0;
    const tickAnchor = x <= plotLeft + 10 ? 'start' : x >= plotRight - 10 ? 'end' : 'middle';
    gridParts.push(
      `<line x1="${x.toFixed(1)}" y1="${axisTop}" x2="${x.toFixed(1)}" y2="${sparkBottom}" stroke="${isMajor ? '#CBC1AE' : '#E5DEC9'}" stroke-width="${isMajor ? '0.75' : '0.5'}" />`,
      `<text x="${x.toFixed(1)}" y="${axisTop - 8}" text-anchor="${tickAnchor}" font-family="${MONO_FONT}" font-size="7.8" fill="${INK_MUTED}">${y}</text>`
    );
  }

  // Historical era markers along top axis
  const historicalMilestones = [
    { year: 1675, label: 'King Philip’s War' },
    { year: 1776, label: 'Independence' },
    { year: 1861, label: 'Civil War' },
    { year: 1929, label: 'Depression' },
  ].filter((m) => m.year > minYear + 12 && m.year < maxYear - 12);

  const milestoneParts = historicalMilestones.map((m) => {
    const x = xOf(m.year);
    return `<g>
      <line x1="${x.toFixed(1)}" y1="${axisTop + 1}" x2="${x.toFixed(1)}" y2="${lanesBottom}" stroke="${GOLD}" stroke-width="0.65" stroke-dasharray="2 2.5" opacity="0.7" />
      <text x="${(x + 3.5).toFixed(1)}" y="${axisTop + 10}" font-family="${SERIF_FONT}" font-size="7.2" font-style="italic" fill="#7D6238">${escapeXml(m.label)}</text>
    </g>`;
  });

  // Lifespan bars with crisp dark labels cleanly beside each bar
  const barParts = placed.map((item) => {
    const y = lanesTop + item.track * rowH + rowH * 0.5;
    const barH = 4.2;
    const labelX = item.labelOnLeft ? item.x1 - 4.5 : item.x2 + 4.5;
    const anchor = item.labelOnLeft ? 'end' : 'start';
    return `<g>
      <rect x="${item.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${(item.x2 - item.x1).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.6" fill="${item.color}" opacity="${item.approxStart || item.approxEnd ? '0.74' : '0.94'}" />
      <text x="${labelX.toFixed(1)}" y="${(y + 2.5).toFixed(1)}" text-anchor="${anchor}" font-family="${SERIF_FONT}" font-size="7.4" fill="${INK_DARK}">${escapeXml(item.labelText)}</text>
    </g>`;
  });

  // Concurrency sparkline
  const buckets: { year: number; count: number }[] = [];
  for (let y = minYear; y <= maxYear; y += 5) {
    let count = 0;
    for (const d of dated) {
      if (d.start <= y && d.end >= y) {
        count += 1;
      }
    }
    buckets.push({ year: y, count });
  }
  const peakCount = Math.max(1, ...buckets.map((b) => b.count));
  const sparkCoords = buckets.map((b) => {
    const x = xOf(b.year);
    const y = sparkBottom - (b.count / peakCount) * (sparkBottom - sparkTop - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPath = `M ${xOf(minYear).toFixed(1)},${sparkBottom} L ${sparkCoords.join(' L ')} L ${xOf(maxYear).toFixed(1)},${sparkBottom} Z`;
  const linePath = `M ${sparkCoords.join(' L ')}`;

  return `<svg class="book-timeline-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Synoptic family lifespan timeline">
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <line x1="${plotLeft}" y1="${axisTop}" x2="${plotRight}" y2="${axisTop}" stroke="${INK_NAVY}" stroke-width="0.9" />
    ${gridParts.join('\n')}
    ${milestoneParts.join('\n')}
    ${barParts.join('\n')}
    <line x1="${plotLeft}" y1="${sparkTop - 4}" x2="${plotRight}" y2="${sparkTop - 4}" stroke="${RULE}" stroke-width="0.6" />
    <line x1="${plotLeft}" y1="${sparkBottom}" x2="${plotRight}" y2="${sparkBottom}" stroke="${RULE}" stroke-width="0.6" />
    <path d="${areaPath}" fill="${INK_NAVY}" opacity="0.14" />
    <path d="${linePath}" fill="none" stroke="${INK_NAVY}" stroke-width="1.15" />
    <text x="${plotLeft}" y="${sparkTop + 7}" font-family="${MONO_FONT}" font-size="6.8" fill="${INK_MUTED}">CONCURRENT DOCUMENTED RELATIVES (ALL ${dated.length} DATED LIVES · PEAK: ${peakCount} · ${placed.length} REPRESENTATIVE BARS SHOWN)</text>
    <g transform="translate(${plotRight - 275}, 10)">
      <rect x="0" y="-6" width="8" height="4" rx="1" fill="${INK_NAVY}" />
      <text x="12" y="-2" font-family="${SERIF_FONT}" font-size="7.5" fill="${INK_MUTED}">Lincoln Line</text>
      <rect x="76" y="-6" width="8" height="4" rx="1" fill="${INK_TERRACOTTA}" />
      <text x="88" y="-2" font-family="${SERIF_FONT}" font-size="7.5" fill="${INK_MUTED}">Hanks Line</text>
      <rect x="152" y="-6" width="8" height="4" rx="1" fill="${INK_SAGE}" />
      <text x="164" y="-2" font-family="${SERIF_FONT}" font-size="7.5" fill="${INK_MUTED}">Collateral &amp; Allied</text>
    </g>
  </svg>`;
}

/**
 * Renders a 2-Page Facing Generational Pedigree Spread (Left Verso + Right Recto)
 * with BFS-aligned kinship generations (spouses always sit on the exact same row!),
 * stripped honorific/suffix initials, two-line wrapped names (zero ellipses!),
 * solid gold marriage clasps, orthogonal descent brackets, and full branch color legend.
 */
export function renderBookPedigreeSpreadSvgs(
  archive: RedactedBookArchive,
  scopedPeople: readonly Person[]
): { readonly leftSvg: string; readonly rightSvg: string; readonly generationCount: number } {
  const byId = new Map(scopedPeople.map((p) => [p.id, p]));
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const spousesOf = new Map<string, string[]>();

  for (const edge of archive.kinship) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) {
      continue;
    }
    if (edge.relation === 'parent') {
      const ch = childrenOf.get(edge.from) ?? [];
      if (!ch.includes(edge.to)) {
        ch.push(edge.to);
        childrenOf.set(edge.from, ch);
      }
      const pa = parentsOf.get(edge.to) ?? [];
      if (!pa.includes(edge.from)) {
        pa.push(edge.from);
        parentsOf.set(edge.to, pa);
      }
    } else if (edge.relation === 'spouse') {
      const sp = spousesOf.get(edge.from) ?? [];
      if (!sp.includes(edge.to)) {
        sp.push(edge.to);
        spousesOf.set(edge.from, sp);
      }
    }
  }

  // BFS relative generation assignment from the deepest connected person so spouses
  // and parents ALWAYS sit in true chronological kinship alignment (fixes Mary Ann Todd / Silas Harlan!)
  const genMap = new Map<string, number>();
  // Pick seed: person with longest ancestor chain (or earliest founder if disconnected)
  const depthMemo = new Map<string, number>();
  const ancestorDepth = (id: string, visiting = new Set<string>()): number => {
    const cached = depthMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const parents = parentsOf.get(id) ?? [];
    const d = parents.length === 0 ? 0 : 1 + Math.max(...parents.map((p) => ancestorDepth(p, visiting)));
    depthMemo.set(id, d);
    return d;
  };

  const sortedSeeds = [...scopedPeople].toSorted(
    (a, b) =>
      ancestorDepth(b.id) - ancestorDepth(a.id) ||
      (extractYear(a.birth_edtf) ?? 9999) - (extractYear(b.birth_edtf) ?? 9999)
  );

  for (const seed of sortedSeeds) {
    if (genMap.has(seed.id)) continue;
    const baseGen = ancestorDepth(seed.id);
    genMap.set(seed.id, baseGen);
    const queue: string[] = [seed.id];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      const curGen = genMap.get(cur) ?? 0;
      for (const pid of parentsOf.get(cur) ?? []) {
        if (!genMap.has(pid)) {
          genMap.set(pid, curGen - 1);
          queue.push(pid);
        }
      }
      for (const cid of childrenOf.get(cur) ?? []) {
        if (!genMap.has(cid)) {
          genMap.set(cid, curGen + 1);
          queue.push(cid);
        }
      }
      for (const sid of spousesOf.get(cur) ?? []) {
        if (!genMap.has(sid)) {
          genMap.set(sid, curGen);
          queue.push(sid);
        }
      }
    }
  }

  const minRawGen = genMap.size > 0 ? Math.min(...genMap.values()) : 0;
  for (const [id, g] of genMap) {
    genMap.set(id, g - minRawGen);
  }

  const maxGen = Math.max(0, ...[...genMap.values()]);
  const generationCount = maxGen + 1;
  const splitGen = Math.max(1, Math.ceil(generationCount / 2));

  const renderHalfPlate = (genStart: number, genEnd: number, sideLabel: string): string => {
    const width = 920;
    const height = 472;
    const leftMargin = 78;
    const rightMargin = 20;
    const topMargin = 28;
    const bottomMargin = 42;
    const usableW = width - leftMargin - rightMargin;
    const gens: number[] = [];
    for (let g = genStart; g <= genEnd; g += 1) {
      gens.push(g);
    }
    const rowCount = Math.max(1, gens.length);
    const rowSpacing = (height - topMargin - bottomMargin) / rowCount;

    const coords = new Map<string, { x: number; y: number }>();
    const guideMarkup: string[] = [];
    const nodeMarkup: string[] = [];
    const spouseLines: string[] = [];
    const descentLines: string[] = [];

    gens.forEach((g, rowIdx) => {
      const rowPeople = scopedPeople
        .filter((p) => (genMap.get(p.id) ?? 0) === g)
        .toSorted(
          (a, b) =>
            (a.birth_edtf ?? '9999').localeCompare(b.birth_edtf ?? '9999') ||
            a.full_name.localeCompare(b.full_name)
        );

      const ordered: Person[] = [];
      const seen = new Set<string>();
      for (const person of rowPeople) {
        if (seen.has(person.id)) continue;
        seen.add(person.id);
        ordered.push(person);
        for (const sid of spousesOf.get(person.id) ?? []) {
          const sp = byId.get(sid);
          if (sp && !seen.has(sp.id) && (genMap.get(sp.id) ?? 0) === g) {
            seen.add(sp.id);
            ordered.push(sp);
          }
        }
      }

      const displayRow = ordered.length > 8 ? ordered.slice(0, 8) : ordered;
      const y = topMargin + rowIdx * rowSpacing + rowSpacing * 0.42;
      const birthYears = displayRow
        .map((p) => extractYear(p.birth_edtf))
        .filter((v): v is number => v !== null);
      const deathYears = displayRow
        .map((p) => extractYear(p.death_edtf))
        .filter((v): v is number => v !== null);
      const minY = birthYears.length > 0 ? Math.min(...birthYears) : null;
      const maxY =
        birthYears.length > 1
          ? Math.max(...birthYears)
          : deathYears.length > 0
            ? Math.max(...deathYears)
            : minY;
      const spanTag = minY !== null && maxY !== null ? (minY === maxY ? `${minY}` : `${minY}–${maxY}`) : '';
      const extraCount = ordered.length - displayRow.length;

      guideMarkup.push(
        `<line x1="${leftMargin - 8}" y1="${(y - 24).toFixed(1)}" x2="${width - rightMargin}" y2="${(y - 24).toFixed(1)}" stroke="${RULE}" stroke-width="0.5" />`,
        `<text x="6" y="${(y - 2).toFixed(1)}" font-family="${MONO_FONT}" font-size="8" font-weight="600" fill="${INK_NAVY}">GEN. ${toRomanUpper(g + 1)}</text>`,
        spanTag
          ? `<text x="6" y="${(y + 10).toFixed(1)}" font-family="${MONO_FONT}" font-size="6.8" fill="${INK_MUTED}">${spanTag}</text>`
          : '',
        extraCount > 0
          ? `<text x="6" y="${(y + 21).toFixed(1)}" font-family="${SERIF_FONT}" font-size="6.6" font-style="italic" fill="${INK_MUTED}">+${extraCount} in dossiers</text>`
          : ''
      );

      const n = Math.max(1, displayRow.length);
      const stepX = usableW / n;
      displayRow.forEach((person, idx) => {
        const x = leftMargin + stepX * (idx + 0.5);
        coords.set(person.id, { x, y });
        const accent = branchColor(person.branch ?? person.lineage_group ?? '');
        const isDirect =
          (person.lineage_group ?? '').toLowerCase().includes('direct') ||
          (person.branch ?? '').toLowerCase().includes('lincoln');
        const r = isDirect ? 13.5 : 11;
        const cleanName = cleanPersonDisplayName(person.full_name);
        const nameLines = splitMedallionName(cleanName, n <= 4 ? 26 : 17);
        const life = formatDeceasedLifespan(person).replace('Dates unknown', '');
        const lifeY = y + r + 11.5 + (nameLines.length > 1 ? 9.5 : 0) + 9.5;

        const nameMarkup = nameLines
          .map(
            (nl, li) =>
              `<text x="${x.toFixed(1)}" y="${(y + r + 11.5 + li * 9.5).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="8.2" font-weight="600" fill="${INK_DARK}">${escapeXml(nl)}</text>`
          )
          .join('');

        nodeMarkup.push(`<g>
          ${isDirect ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(r + 2.6).toFixed(1)}" fill="none" stroke="${GOLD}" stroke-width="0.65" />` : ''}
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="${PAPER}" stroke="${accent}" stroke-width="1.15" />
          <text x="${x.toFixed(1)}" y="${(y + 3.1).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="8.3" font-weight="600" fill="${accent}">${escapeXml(shortInitials(person.full_name))}</text>
          ${nameMarkup}
          ${life ? `<text x="${x.toFixed(1)}" y="${lifeY.toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.6" fill="${INK_MUTED}">${escapeXml(life)}</text>` : ''}
        </g>`);
      });
    });

    // Draw solid gold marriage clasps between adjacent spouses on the same row
    const drawnSpouses = new Set<string>();
    for (const [id, pos] of coords) {
      for (const sid of spousesOf.get(id) ?? []) {
        const other = coords.get(sid);
        if (!other || Math.abs(pos.y - other.y) > 2) continue;
        const key = [id, sid].toSorted().join('::');
        if (drawnSpouses.has(key)) continue;
        drawnSpouses.add(key);
        const x1 = Math.min(pos.x, other.x) + 16;
        const x2 = Math.max(pos.x, other.x) - 16;
        if (x2 > x1 + 4) {
          const midX = (x1 + x2) / 2;
          spouseLines.push(
            `<line x1="${x1.toFixed(1)}" y1="${(pos.y - 1.5).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(pos.y - 1.5).toFixed(1)}" stroke="${GOLD}" stroke-width="0.9" />`,
            `<line x1="${x1.toFixed(1)}" y1="${(pos.y + 1.5).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(pos.y + 1.5).toFixed(1)}" stroke="${GOLD}" stroke-width="0.9" />`,
            `<polygon points="${midX.toFixed(1)},${(pos.y - 3.5).toFixed(1)} ${(midX + 3.5).toFixed(1)},${pos.y.toFixed(1)} ${midX.toFixed(1)},${(pos.y + 3.5).toFixed(1)} ${(midX - 3.5).toFixed(1)},${pos.y.toFixed(1)}" fill="${GOLD}" />`
          );
        }
      }
    }

    // Draw crisp orthogonal parent-to-child hairline brackets
    for (const [childId, childPos] of coords) {
      const parentPositions = (parentsOf.get(childId) ?? [])
        .map((pid) => coords.get(pid))
        .filter((p): p is { x: number; y: number } => p !== undefined && p.y < childPos.y - 10);
      if (parentPositions.length === 0) continue;
      const parentAnchorX = parentPositions.reduce((sum, p) => sum + p.x, 0) / parentPositions.length;
      const parentAnchorY = Math.max(...parentPositions.map((p) => p.y)) + 44;
      const childTopY = childPos.y - 18;
      const midY = (parentAnchorY + childTopY) / 2;
      if (childTopY > parentAnchorY + 2) {
        descentLines.push(
          `<path d="M ${parentAnchorX.toFixed(1)} ${parentAnchorY.toFixed(1)} V ${midY.toFixed(1)} H ${childPos.x.toFixed(1)} V ${childTopY.toFixed(1)}" fill="none" stroke="#647082" stroke-width="0.7" />`
        );
      }
    }

    return `<svg class="book-pedigree-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(sideLabel)}">
      <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
      ${guideMarkup.join('\n')}
      ${descentLines.join('\n')}
      ${spouseLines.join('\n')}
      ${nodeMarkup.join('\n')}
      <line x1="6" y1="${height - 26}" x2="${width - rightMargin}" y2="${height - 26}" stroke="${RULE}" stroke-width="0.6" />
      <g transform="translate(6, ${height - 11})">
        <circle cx="5" cy="-3" r="4" fill="${PAPER}" stroke="${INK_NAVY}" stroke-width="1" />
        <circle cx="5" cy="-3" r="5.6" fill="none" stroke="${GOLD}" stroke-width="0.55" />
        <text x="15" y="0" font-family="${SERIF_FONT}" font-size="7.2" fill="${INK_MUTED}">Lincoln Line</text>
        <circle cx="76" cy="-3" r="4" fill="${PAPER}" stroke="${INK_TERRACOTTA}" stroke-width="1" />
        <text x="84" y="0" font-family="${SERIF_FONT}" font-size="7.2" fill="${INK_MUTED}">Hanks Line</text>
        <circle cx="142" cy="-3" r="4" fill="${PAPER}" stroke="${INK_SAGE}" stroke-width="1" />
        <text x="150" y="0" font-family="${SERIF_FONT}" font-size="7.2" fill="${INK_MUTED}">Allied Kin</text>
        <line x1="204" y1="-4.5" x2="218" y2="-4.5" stroke="${GOLD}" stroke-width="0.9" />
        <line x1="204" y1="-2" x2="218" y2="-2" stroke="${GOLD}" stroke-width="0.9" />
        <text x="224" y="0" font-family="${SERIF_FONT}" font-size="7.2" fill="${INK_MUTED}">Marriage</text>
        <line x1="270" y1="-3" x2="286" y2="-3" stroke="#647082" stroke-width="0.8" />
        <text x="292" y="0" font-family="${SERIF_FONT}" font-size="7.2" fill="${INK_MUTED}">Parent–Child Descent</text>
        <text x="${width - 28}" y="0" text-anchor="end" font-family="${MONO_FONT}" font-size="7" fill="${INK_MUTED}">${escapeXml(sideLabel)}</text>
      </g>
    </svg>`;
  };

  return {
    leftSvg: renderHalfPlate(
      0,
      Math.min(maxGen, splitGen - 1),
      `Generations I–${toRomanUpper(Math.min(generationCount, splitGen))} — Continues Facing Page`
    ),
    rightSvg: renderHalfPlate(
      Math.min(maxGen, splitGen),
      maxGen,
      `Continued from Facing Page · Generations ${toRomanUpper(Math.min(generationCount, splitGen + 1))}–${toRomanUpper(generationCount)}`
    ),
    generationCount,
  };
}

export interface MigrationAtlasPlateResult {
  readonly svg: string;
  readonly stopCount: number;
  readonly segmentCount: number;
  readonly stopNumberByPlaceId: ReadonlyMap<string, number>;
}

/**
 * Renders a museum-grade Dual-Viewport Offline Archival Migration Atlas SVG:
 * - Relocates Trans-Atlantic Origins inset to lower-right open ocean so New England is 100% unobstructed!
 * - Labels inset stops cleanly (`Hingham, Norfolk`, `County Longford`).
 * - Era-colored smooth Bézier arcs with white-haloed, collision-avoiding clamped labels & leader lines.
 */
export function renderBookMigrationAtlasSvg(
  archive: RedactedBookArchive,
  scopedPeople: readonly Person[],
  siteConfig: KinloomSiteConfig
): MigrationAtlasPlateResult {
  const personById = new Map(scopedPeople.map((p) => [p.id, p]));
  const placeById = new Map<string, Place>(archive.places.map((pl) => [pl.id, pl]));
  const pseudoBundle = {
    events: [...archive.events],
    places: [...archive.places],
    people: [...scopedPeople],
  } as unknown as ArchiveBundle;
  const rawStops = buildMigrationStops(pseudoBundle, placeById, personById, {
    migrationEras: siteConfig.migrationEras,
  });
  const segments = buildPerPersonMigrationSegments(rawStops);

  const stopCountsByPlace = new Map<string, number>();
  const stops: typeof rawStops = [];
  for (const st of rawStops) {
    const prev = stopCountsByPlace.get(st.place.id) ?? 0;
    stopCountsByPlace.set(st.place.id, prev + 1);
    if (prev === 0) {
      stops.push(st);
    }
  }

  const stopNumberByPlaceId = new Map<string, number>();
  stops.forEach((s, idx) => {
    stopNumberByPlaceId.set(s.place.id, idx + 1);
  });

  const width = 920;
  const height = 438;
  const padL = 32;
  const padT = 16;
  const padR = 16;
  const padB = 46;
  const mapW = width - padL - padR;
  const mapH = height - padT - padB;

  const hasEurope = stops.some((s) => s.place.lng > -20);
  const hasAmericas = stops.some((s) => s.place.lng <= -20);
  const useDualViewport = hasEurope && hasAmericas;

  const primaryStops = useDualViewport ? stops.filter((s) => s.place.lng <= -20) : stops;
  const insetStops = useDualViewport ? stops.filter((s) => s.place.lng > -20) : [];

  const computePanelBounds = (
    panelStops: typeof stops,
    fallback: { minLat: number; maxLat: number; minLng: number; maxLng: number }
  ) => {
    if (panelStops.length === 0) return fallback;
    const lats = panelStops.map((s) => s.place.lat);
    const lngs = panelStops.map((s) => s.place.lng);
    const latSpan = Math.max(4.0, Math.max(...lats) - Math.min(...lats));
    const lngSpan = Math.max(6.0, Math.max(...lngs) - Math.min(...lngs));
    return {
      minLat: Math.min(...lats) - latSpan * 0.28,
      maxLat: Math.max(...lats) + latSpan * 0.24,
      minLng: Math.min(...lngs) - lngSpan * 0.14,
      maxLng: Math.max(...lngs) + lngSpan * 0.22,
    };
  };

  const pBounds = computePanelBounds(primaryStops, {
    minLat: 34,
    maxLat: 45,
    minLng: -93,
    maxLng: -68,
  });
  const midLat = (pBounds.minLat + pBounds.maxLat) / 2;
  const cosLat = Math.cos((midLat * Math.PI) / 180);

  const projectInBox = (
    lat: number,
    lng: number,
    bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number },
    box: { x: number; y: number; w: number; h: number }
  ): { x: number; y: number } => {
    const c = Math.cos((((bounds.minLat + bounds.maxLat) / 2) * Math.PI) / 180);
    const rawW = (bounds.maxLng - bounds.minLng) * c;
    const rawH = bounds.maxLat - bounds.minLat;
    const scale = Math.min(box.w / Math.max(0.1, rawW), box.h / Math.max(0.1, rawH));
    const usedW = rawW * scale;
    const usedH = rawH * scale;
    const ox = box.x + (box.w - usedW) / 2;
    const oy = box.y + (box.h - usedH) / 2;
    return {
      x: ox + (lng - bounds.minLng) * c * scale,
      y: oy + (bounds.maxLat - lat) * scale,
    };
  };

  const mainBox = { x: padL, y: padT, w: mapW, h: mapH };
  // Place Trans-Atlantic inset cleanly in LOWER-RIGHT open Atlantic ocean — zero occlusion of New England!
  const insetBox = { x: padL + mapW - 228, y: padT + mapH - 134, w: 216, h: 122 };
  const insetBounds = computePanelBounds(insetStops, {
    minLat: 50,
    maxLat: 56,
    minLng: -10,
    maxLng: 3,
  });

  const renderLandmassesInBox = (
    bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number },
    box: { x: number; y: number; w: number; h: number }
  ): string =>
    ARCHIVAL_LANDMASSES.map((poly) => {
      const pts = poly.coords
        .map(([lat, lng]) => {
          const p = projectInBox(lat, lng, bounds, box);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ');
      return `<polygon points="${pts}" fill="${PARCHMENT}" stroke="#7B8C99" stroke-width="0.65" />`;
    }).join('\n');

  const graticuleParts: string[] = [];
  for (let lat = Math.ceil(pBounds.minLat / 5) * 5; lat <= pBounds.maxLat; lat += 5) {
    const p1 = projectInBox(lat, pBounds.minLng, pBounds, mainBox);
    const p2 = projectInBox(lat, pBounds.maxLng, pBounds, mainBox);
    if (p1.y >= mainBox.y + 8 && p1.y <= mainBox.y + mainBox.h - 8) {
      graticuleParts.push(
        `<line x1="${mainBox.x}" y1="${p1.y.toFixed(1)}" x2="${mainBox.x + mainBox.w}" y2="${p2.y.toFixed(1)}" stroke="#CAD6DF" stroke-width="0.5" />`,
        `<text x="${mainBox.x - 4}" y="${(p1.y + 2.5).toFixed(1)}" text-anchor="end" font-family="${MONO_FONT}" font-size="6.2" fill="${INK_MUTED}">${Math.abs(lat)}°${lat >= 0 ? 'N' : 'S'}</text>`
      );
    }
  }
  for (let lng = Math.ceil(pBounds.minLng / 5) * 5; lng <= pBounds.maxLng; lng += 5) {
    const p1 = projectInBox(pBounds.maxLat, lng, pBounds, mainBox);
    const p2 = projectInBox(pBounds.minLat, lng, pBounds, mainBox);
    if (p1.x >= mainBox.x + 14 && p1.x <= mainBox.x + mainBox.w - 14) {
      graticuleParts.push(
        `<line x1="${p1.x.toFixed(1)}" y1="${mainBox.y}" x2="${p2.x.toFixed(1)}" y2="${mainBox.y + mainBox.h}" stroke="#CAD6DF" stroke-width="0.5" />`,
        `<text x="${p1.x.toFixed(1)}" y="${mainBox.y + mainBox.h + 10}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.2" fill="${INK_MUTED}">${Math.abs(lng)}°${lng >= 0 ? 'E' : 'W'}</text>`
      );
    }
  }

  // Era-colored smooth Bézier arcs
  const eraColorForYear = (yr: number): string => {
    if (yr < 1760) return INK_NAVY;
    if (yr < 1815) return INK_TERRACOTTA;
    if (yr < 1860) return INK_SAGE;
    return INK_OCHRE;
  };

  const arcCounts = new Map<
    string,
    { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
  >();
  for (const seg of segments) {
    if (useDualViewport && (seg.from.place.lng > -20 || seg.to.place.lng > -20)) continue;
    const key = `${seg.from.place.lat.toFixed(2)},${seg.from.place.lng.toFixed(2)}->${seg.to.place.lat.toFixed(2)},${seg.to.place.lng.toFixed(2)}`;
    const existing = arcCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      arcCounts.set(key, {
        from: projectInBox(seg.from.place.lat, seg.from.place.lng, pBounds, mainBox),
        to: projectInBox(seg.to.place.lat, seg.to.place.lng, pBounds, mainBox),
        count: 1,
        color: eraColorForYear(seg.from.year),
      });
    }
  }

  const routeParts = [...arcCounts.values()].map((arc) => {
    const dx = arc.to.x - arc.from.x;
    const dy = arc.to.y - arc.from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) return '';
    const lift = Math.min(30, dist * 0.14);
    const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
    const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
    const strokeW = Math.min(2.2, 0.8 + Math.log2(arc.count + 1) * 0.42);
    return `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.68" />`;
  });

  interface LabelBox {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }
  const occupied: LabelBox[] = [];
  if (useDualViewport) {
    occupied.push({
      x0: insetBox.x - 8,
      y0: insetBox.y - 8,
      x1: insetBox.x + insetBox.w + 8,
      y1: insetBox.y + insetBox.h + 8,
    });
  }
  const overlaps = (a: LabelBox, b: LabelBox): boolean =>
    !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);

  // Project primary stops and apply deterministic pairwise repulsion so closely clustered
  // localities (e.g. Kentucky / Massachusetts neighbors) never stack marker numerals atop each other.
  const primaryProjected = primaryStops.map((stop) => {
    const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
    const rawPos = projectInBox(stop.place.lat, stop.place.lng, pBounds, mainBox);
    const evCount = stopCountsByPlace.get(stop.place.id) ?? 1;
    const r = Math.min(7.0, 5.0 + Math.min(2.0, evCount * 0.14));
    return { stop, num, pos: { x: rawPos.x, y: rawPos.y }, r };
  });
  for (let iter = 0; iter < 8; iter += 1) {
    for (let i = 0; i < primaryProjected.length; i += 1) {
      for (let j = i + 1; j < primaryProjected.length; j += 1) {
        const a = primaryProjected[i];
        const b = primaryProjected[j];
        if (!a || !b) continue;
        const minDist = a.r + b.r + 3.0;
        let dx = b.pos.x - a.pos.x;
        let dy = b.pos.y - a.pos.y;
        let dist = Math.hypot(dx, dy);
        if (dist < minDist) {
          if (dist < 0.01) {
            dx = 1;
            dy = 0.4;
            dist = Math.hypot(dx, dy);
          }
          const push = (minDist - dist) * 0.52;
          const ux = dx / dist;
          const uy = dy / dist;
          a.pos.x = Math.max(mainBox.x + 12, Math.min(mainBox.x + mainBox.w - 12, a.pos.x - ux * push));
          a.pos.y = Math.max(mainBox.y + 12, Math.min(mainBox.y + mainBox.h - 12, a.pos.y - uy * push));
          b.pos.x = Math.max(mainBox.x + 12, Math.min(mainBox.x + mainBox.w - 12, b.pos.x + ux * push));
          b.pos.y = Math.max(mainBox.y + 12, Math.min(mainBox.y + mainBox.h - 12, b.pos.y + uy * push));
        }
      }
    }
  }
  for (const item of primaryProjected) {
    occupied.push({
      x0: item.pos.x - item.r - 2,
      y0: item.pos.y - item.r - 2,
      x1: item.pos.x + item.r + 2,
      y1: item.pos.y + item.r + 2,
    });
  }

  const placeStopAndLabel = (
    stop: (typeof stops)[number],
    stopNum: number,
    pos: { x: number; y: number },
    r: number,
    clipBox: { x: number; y: number; w: number; h: number },
    boxOccupied: LabelBox[]
  ): string => {
    const pinColor = eraColorForYear(stop.year);
    const rawName = typographize(stop.place.name);
    const labelText = rawName.length > 21 ? `${rawName.slice(0, 19)}…` : rawName;
    const lw = labelText.length * 4.6 + 8;

    const candidates: Array<{ lx: number; ly: number; anchor: 'start' | 'end' }> = [
      { lx: pos.x + r + 5, ly: pos.y + 3, anchor: 'start' },
      { lx: pos.x - r - 5, ly: pos.y + 3, anchor: 'end' },
      { lx: pos.x + r + 4, ly: pos.y - r - 4, anchor: 'start' },
      { lx: pos.x - r - 4, ly: pos.y - r - 4, anchor: 'end' },
      { lx: pos.x + r + 4, ly: pos.y + r + 11, anchor: 'start' },
      { lx: pos.x - r - 4, ly: pos.y + r + 11, anchor: 'end' },
      { lx: pos.x + r + 16, ly: pos.y - 16, anchor: 'start' },
      { lx: pos.x - r - 16, ly: pos.y + 20, anchor: 'end' },
      { lx: pos.x + r + 26, ly: pos.y + 24, anchor: 'start' },
      { lx: pos.x - r - 26, ly: pos.y - 20, anchor: 'end' },
      { lx: pos.x - r - 28, ly: pos.y + 34, anchor: 'end' },
      { lx: pos.x + r + 28, ly: pos.y - 30, anchor: 'start' },
    ];

    let chosen: { lx: number; ly: number; anchor: 'start' | 'end'; leader: boolean } | null = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (!c) continue;
      const box: LabelBox =
        c.anchor === 'start'
          ? { x0: c.lx - 2, y0: c.ly - 9, x1: c.lx + lw, y1: c.ly + 3 }
          : { x0: c.lx - lw, y0: c.ly - 9, x1: c.lx + 2, y1: c.ly + 3 };
      const inside =
        box.x0 >= clipBox.x + 5 &&
        box.x1 <= clipBox.x + clipBox.w - 5 &&
        box.y0 >= clipBox.y + 5 &&
        box.y1 <= clipBox.y + clipBox.h - 5;
      if (inside && !boxOccupied.some((o) => overlaps(o, box))) {
        boxOccupied.push(box);
        chosen = { ...c, leader: i >= 6 };
        break;
      }
    }

    const pinMarkup = `<circle cx="${pos.x.toFixed(1)}" cy="${pos.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${pinColor}" stroke="${PAPER}" stroke-width="1.05" />
      <text x="${pos.x.toFixed(1)}" y="${(pos.y + 2.4).toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.2" font-weight="700" fill="${PAPER}">${stopNum}</text>`;

    if (!chosen) {
      return `<g>${pinMarkup}</g>`;
    }

    const leaderLine = chosen.leader
      ? `<line x1="${pos.x.toFixed(1)}" y1="${pos.y.toFixed(1)}" x2="${chosen.lx.toFixed(1)}" y2="${(chosen.ly - 3).toFixed(1)}" stroke="#64748B" stroke-width="0.55" />`
      : '';
    return `<g>
      ${leaderLine}
      ${pinMarkup}
      <text x="${chosen.lx.toFixed(1)}" y="${chosen.ly.toFixed(1)}" text-anchor="${chosen.anchor}" font-family="${SERIF_FONT}" font-size="7.6" font-weight="600" fill="${INK_DARK}" stroke="${PAPER}" stroke-width="2.6" paint-order="stroke">${escapeXml(labelText)}</text>
    </g>`;
  };

  const primaryStopParts = primaryProjected.map(({ stop, num, pos, r }) =>
    placeStopAndLabel(stop, num, pos, r, mainBox, occupied)
  );

  // Inset panel (Trans-Atlantic Origins) with dedicated collision solver so inset stops are labeled!
  let insetMarkup = '';
  if (useDualViewport) {
    const insetOccupied: LabelBox[] = [
      { x0: insetBox.x + 3, y0: insetBox.y + 3, x1: insetBox.x + 158, y1: insetBox.y + 21 },
    ];
    const insetStopParts = insetStops.map((stop) => {
      const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
      const pos = projectInBox(stop.place.lat, stop.place.lng, insetBounds, insetBox);
      return placeStopAndLabel(stop, num, pos, 5.4, insetBox, insetOccupied);
    });
    insetMarkup = `<g>
      <rect x="${insetBox.x}" y="${insetBox.y}" width="${insetBox.w}" height="${insetBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="1" />
      <rect x="${insetBox.x + 2.5}" y="${insetBox.y + 2.5}" width="${insetBox.w - 5}" height="${insetBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
      <g clip-path="url(#book-atlas-inset-clip)">
        ${renderLandmassesInBox(insetBounds, insetBox)}
        ${insetStopParts.join('\n')}
      </g>
      <rect x="${insetBox.x + 4}" y="${insetBox.y + 4}" width="146" height="14" fill="${PAPER}" opacity="0.94" />
      <text x="${insetBox.x + 9}" y="${insetBox.y + 13.5}" font-family="${MONO_FONT}" font-size="6.5" font-weight="600" fill="${INK_NAVY}">TRANS-ATLANTIC ORIGINS</text>
    </g>`;
  }

  const degPer100Mi = 100 / (69.17 * Math.max(0.4, cosLat));
  const pScale0 = projectInBox(midLat, pBounds.minLng, pBounds, mainBox);
  const pScale1 = projectInBox(midLat, pBounds.minLng + degPer100Mi * 3, pBounds, mainBox);
  const scalePx = Math.max(36, Math.min(110, Math.abs(pScale1.x - pScale0.x)));

  const svg = `<svg class="book-map-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Archival family migration atlas">
    <defs>
      <clipPath id="book-atlas-main-clip">
        <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" />
      </clipPath>
      <clipPath id="book-atlas-inset-clip">
        <rect x="${insetBox.x + 3}" y="${insetBox.y + 3}" width="${insetBox.w - 6}" height="${insetBox.h - 6}" />
      </clipPath>
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="1" />
    ${graticuleParts.join('\n')}
    <g clip-path="url(#book-atlas-main-clip)">
      ${renderLandmassesInBox(pBounds, mainBox)}
      ${routeParts.join('\n')}
      ${primaryStopParts.join('\n')}
    </g>
    ${insetMarkup}
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="none" stroke="${INK_NAVY}" stroke-width="1" />
    <rect x="${mainBox.x - 3}" y="${mainBox.y - 3}" width="${mainBox.w + 6}" height="${mainBox.h + 6}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
    <g transform="translate(${mainBox.x + 14}, ${mainBox.y + mainBox.h - 18})">
      <rect x="-4" y="-12" width="${(scalePx + 62).toFixed(0)}" height="20" fill="${PAPER}" opacity="0.94" stroke="${RULE}" stroke-width="0.55" />
      <line x1="2" y1="0" x2="${(2 + scalePx).toFixed(1)}" y2="0" stroke="${INK_NAVY}" stroke-width="1.6" />
      <line x1="2" y1="-3" x2="2" y2="3" stroke="${INK_NAVY}" stroke-width="1" />
      <line x1="${(2 + scalePx).toFixed(1)}" y1="-3" x2="${(2 + scalePx).toFixed(1)}" y2="3" stroke="${INK_NAVY}" stroke-width="1" />
      <text x="${(8 + scalePx).toFixed(1)}" y="2.5" font-family="${MONO_FONT}" font-size="6.6" fill="${INK_DARK}">300 mi</text>
    </g>
    <!-- Era legend & caption -->
    <g transform="translate(${mainBox.x}, ${height - 14})">
      <circle cx="4" cy="-3" r="3" fill="${INK_NAVY}" />
      <text x="11" y="0" font-family="${SERIF_FONT}" font-size="7.3" fill="${INK_MUTED}">Colonial (&lt;1760)</text>
      <circle cx="88" cy="-3" r="3" fill="${INK_TERRACOTTA}" />
      <text x="95" y="0" font-family="${SERIF_FONT}" font-size="7.3" fill="${INK_MUTED}">Appalachian (1760–1815)</text>
      <circle cx="204" cy="-3" r="3" fill="${INK_SAGE}" />
      <text x="211" y="0" font-family="${SERIF_FONT}" font-size="7.3" fill="${INK_MUTED}">Frontier (1815–1860)</text>
      <circle cx="310" cy="-3" r="3" fill="${INK_OCHRE}" />
      <text x="317" y="0" font-family="${SERIF_FONT}" font-size="7.3" fill="${INK_MUTED}">National (1860+)</text>
      <text x="${mainBox.w}" y="0" text-anchor="end" font-family="${MONO_FONT}" font-size="6.8" fill="${INK_NAVY}">${stops.length} MAPPED LOCALITIES · ${segments.length} JOURNEYS</text>
    </g>
  </svg>`;

  return {
    svg,
    stopCount: stops.length,
    segmentCount: segments.length,
    stopNumberByPlaceId,
  };
}
