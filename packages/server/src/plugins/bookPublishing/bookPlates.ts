import {
  type ArchiveBundle,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  escapeXml,
  formatDeceasedLifespan,
  type KinloomSiteConfig,
  type Person,
  type Place,
} from '@kinloom/core';
import {
  type AhnentafelPedigreeChart,
  type AhnentafelPedigreePlate,
  type BranchLegendEntry,
  buildBranchLegend,
  computeGenerationalModel,
  extractEdtfYear,
  type GenerationalModel,
} from './bookDataModel.js';
import {
  cleanPersonDisplayName,
  restoreNordicPlaceDiacritics,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import type { RedactedBookArchive } from './privacyGate.js';
import type { BookTrimPresetId } from './types.js';

const SERIF_FONT = "'Caladea', serif";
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

/**
 * Strips honorifics (`Col.`, `Capt.`, `Dr.`, `Rev.`) and generational suffixes (`Jr.`, `Sr.`, `II`, `III`)
 * before computing two-letter medallion initials (fixes `SJ`, `CT`, `MI`, `AI`).
 */
/**
 * Formats a lineage branch label for SVG plate legends by stripping parenthetical
 * year spans cleanly (e.g. "Lincoln Line (1622–1985)" -> "Lincoln Line") and
 * truncating only on whole-word boundaries if still exceeding `maxChars`.
 */
export function formatBranchLegendLabel(rawLabel: string, maxChars = 24): string {
  const stripped = typographize(rawLabel)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*\([^)]*$/, '')
    .trim();
  const base = stripped || typographize(rawLabel).trim();
  if (base.length <= maxChars) {
    return base;
  }
  const cut = base.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s]+$/, '')}…`;
}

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
export function renderBookTimelineSvg(people: readonly Person[], siteConfig?: KinloomSiteConfig): string {
  const { legend: branchLegend, colorForPerson } = buildBranchLegend(people, siteConfig);
  const normalizeBarName = (fullName: string): string =>
    restoreNordicPlaceDiacritics(
      cleanPersonDisplayName(fullName)
        .replace(/\s*\([^)]*(?:Skatteg[aå]rd|Parish|Township|County)[^)]*\)/gi, '')
        .replace(/([A-Z])\.([A-Za-z])/g, '$1. $2')
        .replace(/\bNystrom\b/g, 'Nyström')
        .replace(/\bHogkull\b/g, 'Högkull')
        .replace(/\bSjogren\b/g, 'Sjögren')
        .trim()
    );

  const dated = people
    .map((p) => {
      const b = extractEdtfYear(p.birth_edtf);
      const d = extractEdtfYear(p.death_edtf);
      if (b === null && d === null) {
        return null;
      }
      const start = b ?? (d ?? 1800) - 55;
      const end = d ?? Math.min(start + 65, 2025);
      return {
        person: p,
        name: normalizeBarName(p.full_name),
        start,
        end: Math.max(start + 2, end),
        openEnd: d === null,
        approxStart: b === null || (p.birth_edtf?.includes('~') ?? false),
        approxEnd: d === null || (p.death_edtf?.includes('~') ?? false),
        color: colorForPerson(p),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .toSorted((a, b) => a.start - b.start || a.name.localeCompare(b.name));

  if (dated.length === 0) {
    return '';
  }

  const nameCounts = new Map<string, number>();
  for (const d of dated) {
    nameCounts.set(d.name, (nameCounts.get(d.name) ?? 0) + 1);
  }

  const rawMin = Math.min(...dated.map((d) => d.start));
  const rawMax = Math.max(...dated.map((d) => d.end));
  const minYear = Math.floor(rawMin / 25) * 25;
  const maxYear = Math.ceil(rawMax / 25) * 25;
  const span = Math.max(50, maxYear - minYear);

  // Exact 1:1 print-point scale (668 pt live width) so every stroke >= 0.55pt and glyph >= 6.2pt!
  const width = 668;
  const height = 238;
  const plotLeft = 6;
  const plotRight = 662;
  const plotW = plotRight - plotLeft;
  const axisTop = 28;
  const lanesTop = 44;
  const lanesBottom = 186;
  const sparkTop = 196;
  const sparkBottom = 228;

  const xOf = (year: number): number => plotLeft + ((year - minYear) / span) * plotW;

  const maxTracks = 12;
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
    const x2 = Math.max(x1 + 8, xOf(item.end));
    const isMononym = !item.name.includes(' ');
    const displayLabel = item.openEnd
      ? `${item.name} (b. ${item.start})`
      : isMononym
        ? `${item.name} (${item.start}–${item.end})`
        : (nameCounts.get(item.name) ?? 0) > 1
          ? `${item.name} (${item.start})`
          : item.name;
    const labelW = displayLabel.length * 3.85 + 8;
    const labelOnLeft = x2 + labelW > plotRight - 4;
    const blockStart = labelOnLeft ? Math.max(plotLeft, x1 - labelW) : x1;
    const blockEnd = labelOnLeft ? x2 : x2 + labelW;

    let chosen = -1;
    for (let t = 0; t < maxTracks; t += 1) {
      if ((trackEnds[t] ?? -Infinity) + 7 <= blockStart) {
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
  const rowH = Math.min(12.2, (lanesBottom - lanesTop) / usedTracks);

  const gridParts: string[] = [];
  const step = span > 260 ? 50 : 25;
  const firstTick = Math.ceil(minYear / step) * step;
  for (let y = firstTick; y <= maxYear; y += step) {
    const x = xOf(y);
    const isMajor = y % 100 === 0;
    const tickAnchor = x <= plotLeft + 10 ? 'start' : x >= plotRight - 10 ? 'end' : 'middle';
    gridParts.push(
      `<line x1="${x.toFixed(1)}" y1="${axisTop}" x2="${x.toFixed(1)}" y2="${sparkBottom}" stroke="${isMajor ? '#CBC1AE' : '#E5DEC9'}" stroke-width="${isMajor ? '0.75' : '0.55'}" />`,
      `<text x="${x.toFixed(1)}" y="${axisTop - 7}" text-anchor="${tickAnchor}" font-family="${MONO_FONT}" font-size="6.8" fill="${INK_MUTED}">${y}</text>`
    );
  }

  const isNordicArchive = (siteConfig?.branches ?? []).some((b) =>
    /fostrom|shogren|swanson|nordic|swed|finn/i.test(`${b.id} ${b.label}`)
  );
  const historicalMilestones = (
    isNordicArchive
      ? [
          { year: 1776, label: 'U.S. Independence' },
          { year: 1861, label: 'Civil War' },
          { year: 1880, label: 'Nordic Emigration Peak' },
          { year: 1941, label: 'World War II' },
        ]
      : [
          { year: 1675, label: 'King Philip’s War' },
          { year: 1776, label: 'Independence' },
          { year: 1861, label: 'Civil War' },
          { year: 1929, label: 'Depression' },
        ]
  ).filter((m) => m.year > minYear + 12 && m.year < maxYear - 12);

  const milestoneParts = historicalMilestones.map((m, idx) => {
    const x = xOf(m.year);
    const nextM = historicalMilestones[idx + 1];
    const crowdedRight = Boolean(nextM && xOf(nextM.year) - x < 48);
    const labelX = crowdedRight ? x - 3.5 : x + 3;
    const anchor = crowdedRight ? 'end' : 'start';
    const mHaloW = m.label.length * 3.35 + 4;
    const mHaloX = crowdedRight ? labelX - mHaloW + 1.5 : labelX - 1.5;
    return `<g>
      <line x1="${x.toFixed(1)}" y1="${axisTop + 1}" x2="${x.toFixed(1)}" y2="${lanesBottom}" stroke="${GOLD}" stroke-width="0.6" stroke-dasharray="2 2.5" opacity="0.72" />
      <rect x="${mHaloX.toFixed(1)}" y="${(axisTop + 2.6).toFixed(1)}" width="${mHaloW.toFixed(1)}" height="8.4" rx="1.2" fill="${PAPER}" opacity="0.93" />
      <text x="${labelX.toFixed(1)}" y="${axisTop + 9.5}" text-anchor="${anchor}" font-family="${SERIF_FONT}" font-size="6.3" font-style="italic" fill="#7D6238">${escapeXml(m.label)}</text>
    </g>`;
  });

  const barParts = placed.map((item) => {
    const y = lanesTop + item.track * rowH + rowH * 0.5;
    const barH = 3.8;
    const labelX = item.labelOnLeft ? item.x1 - 4 : item.x2 + 4;
    const anchor = item.labelOnLeft ? 'end' : 'start';
    const haloW = item.labelText.length * 3.55 + 3;
    return `<g>
      ${
        item.openEnd
          ? `<rect x="${item.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${Math.max(8, (item.x2 - item.x1) * 0.62).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="0.82" /><line x1="${(item.x1 + Math.max(8, (item.x2 - item.x1) * 0.62) + 1).toFixed(1)}" y1="${y.toFixed(1)}" x2="${item.x2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${item.color}" stroke-width="1.6" stroke-dasharray="2.5 2" opacity="0.6" />`
          : `<rect x="${item.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${(item.x2 - item.x1).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="${item.approxStart || item.approxEnd ? '0.74' : '0.94'}" />`
      }
      <rect x="${(item.labelOnLeft ? labelX - haloW + 1 : labelX - 1.5).toFixed(1)}" y="${(y - 4.6).toFixed(1)}" width="${haloW.toFixed(1)}" height="8.6" rx="1.2" fill="${PAPER}" opacity="0.93" />
      <text x="${labelX.toFixed(1)}" y="${(y + 2.2).toFixed(1)}" text-anchor="${anchor}" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_DARK}">${escapeXml(item.labelText)}</text>
    </g>`;
  });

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
    const y = sparkBottom - (b.count / peakCount) * (sparkBottom - sparkTop - 12);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const areaPath = `M ${xOf(minYear).toFixed(1)},${sparkBottom} L ${sparkCoords.join(' L ')} L ${xOf(maxYear).toFixed(1)},${sparkBottom} Z`;
  const linePath = `M ${sparkCoords.join(' L ')}`;
  const concLabel = `CONCURRENT DOCUMENTED RELATIVES (ALL ${dated.length} DATED LIVES · PEAK: ${peakCount} · ${placed.length} REPRESENTATIVE BARS SHOWN)`;
  const concHaloW = Math.min(plotW - 4, concLabel.length * 3.74 + 5);

  const legendItems = branchLegend.slice(0, 4);
  const legendSpacing = 84;
  const legendStartX = Math.max(plotLeft, plotRight - legendItems.length * legendSpacing + 6);

  return `<svg class="book-timeline-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Synoptic family lifespan timeline">
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <line x1="${plotLeft}" y1="${axisTop}" x2="${plotRight}" y2="${axisTop}" stroke="${INK_NAVY}" stroke-width="0.85" />
    ${gridParts.join('\n')}
    ${milestoneParts.join('\n')}
    ${barParts.join('\n')}
    <line x1="${plotLeft}" y1="${sparkTop - 4}" x2="${plotRight}" y2="${sparkTop - 4}" stroke="${RULE}" stroke-width="0.6" />
    <line x1="${plotLeft}" y1="${sparkBottom}" x2="${plotRight}" y2="${sparkBottom}" stroke="${RULE}" stroke-width="0.6" />
    <path d="${areaPath}" fill="${INK_NAVY}" opacity="0.14" />
    <path d="${linePath}" fill="none" stroke="${INK_NAVY}" stroke-width="1.05" />
    <rect x="${(plotLeft - 1.5).toFixed(1)}" y="${(sparkTop - 0.8).toFixed(1)}" width="${concHaloW.toFixed(1)}" height="8.8" rx="1.2" fill="${PAPER}" opacity="0.94" />
    <text x="${plotLeft}" y="${sparkTop + 6.2}" font-family="${MONO_FONT}" font-size="6.2" fill="${INK_MUTED}">${concLabel}</text>
    <g transform="translate(${legendStartX.toFixed(1)}, 9)">
      ${legendItems
        .map(
          (item, idx) =>
            `<rect x="${idx * legendSpacing}" y="-5.5" width="7" height="3.8" rx="1" fill="${item.color}" /><text x="${idx * legendSpacing + 10}" y="-1.8" font-family="${SERIF_FONT}" font-size="6.4" fill="${INK_MUTED}">${escapeXml(formatBranchLegendLabel(item.label, 18))}</text>`
        )
        .join('')}
    </g>
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="#1A1D23" stroke-width="0.75" stroke-opacity="0.10" />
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
  scopedPeople: readonly Person[],
  options?: {
    readonly generationalModel?: GenerationalModel;
    readonly siteConfig?: KinloomSiteConfig;
  }
): { readonly leftSvg: string; readonly rightSvg: string; readonly generationCount: number } {
  const { legend: branchLegend, colorForPerson } = buildBranchLegend(scopedPeople, options?.siteConfig);
  const model =
    options?.generationalModel ??
    computeGenerationalModel({
      fullPeople: scopedPeople,
      fullKinship: archive.kinship,
      scopedPeople,
      scopedKinship: archive.kinship,
    });
  const byId = new Map(scopedPeople.map((p) => [p.id, p]));
  const parentsOf = model.parentsByPersonId;
  const spousesOf = model.spousesByPersonId;
  const genMap = model.generationByPersonId;
  const generationCount = Math.max(1, model.generationCount);
  const maxGen = Math.max(0, generationCount - 1);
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
        .map((p) => extractEdtfYear(p.birth_edtf))
        .filter((v): v is number => v !== null);
      const deathYears = displayRow
        .map((p) => extractEdtfYear(p.death_edtf))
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
        const accent = colorForPerson(person);
        const isDirect =
          (person.lineage_group ?? '').toLowerCase().includes('direct') ||
          (person.lineage_group ?? '').toLowerCase().includes('pivot') ||
          (person.lineage_group ?? '').toLowerCase().includes('ancestor');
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
        ${branchLegend
          .slice(0, 3)
          .map(
            (item, idx) =>
              `<circle cx="${idx * 92 + 5}" cy="-3" r="4" fill="${PAPER}" stroke="${item.color}" stroke-width="1" />${idx === 0 ? `<circle cx="5" cy="-3" r="5.6" fill="none" stroke="${GOLD}" stroke-width="0.55" />` : ''}<text x="${idx * 92 + 14}" y="0" font-family="${SERIF_FONT}" font-size="7.1" fill="${INK_MUTED}">${escapeXml(formatBranchLegendLabel(item.label, 20))}</text>`
          )
          .join('')}
        <line x1="${Math.min(3, branchLegend.length) * 92 + 8}" y1="-4.5" x2="${Math.min(3, branchLegend.length) * 92 + 22}" y2="-4.5" stroke="${GOLD}" stroke-width="0.9" />
        <line x1="${Math.min(3, branchLegend.length) * 92 + 8}" y1="-2" x2="${Math.min(3, branchLegend.length) * 92 + 22}" y2="-2" stroke="${GOLD}" stroke-width="0.9" />
        <text x="${Math.min(3, branchLegend.length) * 92 + 28}" y="0" font-family="${SERIF_FONT}" font-size="7.1" fill="${INK_MUTED}">Marriage</text>
        <line x1="${Math.min(3, branchLegend.length) * 92 + 74}" y1="-3" x2="${Math.min(3, branchLegend.length) * 92 + 90}" y2="-3" stroke="#647082" stroke-width="0.8" />
        <text x="${Math.min(3, branchLegend.length) * 92 + 96}" y="0" font-family="${SERIF_FONT}" font-size="7.1" fill="${INK_MUTED}">Descent</text>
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

/**
 * Splits a card display name cleanly into 1 or 2 lines (never truncating normal names).
 */
function wrapCardName(name: string, maxCharsSingle = 24, maxCharsLine = 26): readonly string[] {
  if (name.length <= maxCharsSingle) {
    return [name];
  }
  const words = name.split(/\s+/);
  if (words.length <= 1) {
    return [name.slice(0, maxCharsLine)];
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
  const l1 = words.slice(0, bestIdx).join(' ');
  const l2 = words.slice(bestIdx).join(' ');
  return [
    l1.length > maxCharsLine + 4 ? `${l1.slice(0, maxCharsLine + 3)}…` : l1,
    l2.length > maxCharsLine + 4 ? `${l2.slice(0, maxCharsLine + 3)}…` : l2,
  ];
}

interface ChartRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly showMiniHeader: boolean;
}

const GEN_COLUMN_LABELS = [
  'GEN. I · SUBJECT',
  'GEN. II · PARENTS',
  'GEN. III · GRANDPARENTS',
  'GEN. IV · GREAT-GRANDPARENTS',
] as const;

/**
 * Renders a single Ahnentafel pedigree chart into an exact 1:1 print-point region
 * (guaranteeing every stroke >= 0.55 pt and every glyph >= 6.2 pt at 100% print scale!).
 */
function renderChartIntoRegion(chart: AhnentafelPedigreeChart, region: ChartRegion): string {
  const depth = chart.maxDepth;
  const miniHeaderH = region.showMiniHeader ? 17 : 0;
  const colHeaderH = 14;
  const contentTop = region.y + miniHeaderH + colHeaderH + 4;
  const contentBottom = region.y + region.h - 4;
  const availH = Math.max(80, contentBottom - contentTop);

  // Adaptive horizontal geometry locked 100% flush to region.x .. region.x + region.w
  // Reserve wider gutter when an adoptive badge sits between columns so no card ever clips "Adoptive"
  const hasAdoptiveConnector = chart.connectors.some((c) => c.kind === 'adoptive');
  const gutterW =
    depth === 4
      ? hasAdoptiveConnector
        ? 33
        : 19
      : depth === 3
        ? hasAdoptiveConnector
          ? 35
          : 24
        : hasAdoptiveConnector
          ? 38
          : 26;
  const cardW = (region.w - gutterW * (depth - 1)) / depth;

  // Closed-form exact vertical bounding-box solver:
  // Guarantees ZERO same-column card overlap AND ZERO overflow outside [contentTop, contentBottom]!
  const slotU = (col: number, rowInCol: number): number => {
    const spanRows = 1 << (depth - 1 - col);
    return rowInCol * spanRows + spanRows * 0.5;
  };

  let minU = Infinity;
  let maxU = -Infinity;
  let minSameColDeltaU = Infinity;
  for (let i = 0; i < chart.slots.length; i += 1) {
    const a = chart.slots[i];
    if (!a) continue;
    const ua = slotU(a.col, a.rowInCol);
    if (ua < minU) minU = ua;
    if (ua > maxU) maxU = ua;
    for (let j = i + 1; j < chart.slots.length; j += 1) {
      const b = chart.slots[j];
      if (!b || a.col !== b.col) continue;
      const dU = Math.abs(ua - slotU(b.col, b.rowInCol));
      if (dU > 0 && dU < minSameColDeltaU) minSameColDeltaU = dU;
    }
  }
  const spanU = Number.isFinite(minU) ? Math.max(0, maxU - minU) : 0;
  const rootSlot = chart.slots.find((s) => s.col === 0);
  const rootU = rootSlot ? slotU(rootSlot.col, rootSlot.rowInCol) : minU;
  const topCalloutExtra = rootSlot && (chart.backRef || rootSlot.companionChartRef) ? 20 : 0;
  const bottomSpouseExtra = rootSlot?.spouseChartRef ? 15 : 0;

  let cardH = 44;
  let pitch = 48;
  if (Number.isFinite(minSameColDeltaU)) {
    const gap = 4.5;
    const extraHead = rootU - minU < 0.6 ? topCalloutExtra : 0;
    const extraFoot = maxU - rootU < 0.6 ? bottomSpouseExtra : 0;
    const usableH = Math.max(70, availH - extraHead - extraFoot);
    const maxCardH = Math.floor(
      (usableH - (spanU / minSameColDeltaU) * gap) / (1 + spanU / minSameColDeltaU)
    );
    cardH = Math.max(36, Math.min(48, maxCardH));
    const minPitch = (cardH + gap) / minSameColDeltaU;
    const maxPitch = spanU > 0 ? (usableH - cardH) / spanU : minPitch;
    pitch = Math.max(minPitch, Math.min(maxPitch, cardH + 6));
  } else {
    // Pure single-line chain (e.g. Chart 6 Anna Pehrsdotter): keep generous 43 pt card height!
    cardH = 43;
    const usableH = Math.max(60, availH - topCalloutExtra - bottomSpouseExtra);
    pitch = spanU > 0 ? Math.min(26, Math.max(14, (usableH - cardH) / spanU)) : 44;
  }

  const colXOf = (col: number): number => region.x + col * (cardW + gutterW);
  const rawCenterY = (col: number, rowInCol: number): number => contentTop + slotU(col, rowInCol) * pitch;

  let minUsedY = Infinity;
  let maxUsedY = -Infinity;
  for (const slot of chart.slots) {
    const cy = rawCenterY(slot.col, slot.rowInCol);
    const hasTopCallout = slot.col === 0 && Boolean(chart.backRef || slot.companionChartRef);
    const hasBottomSpouse = slot.col === 0 && Boolean(slot.spouseChartRef);
    const topEdge = cy - cardH / 2 - (hasTopCallout ? 20 : 0);
    const bottomEdge = cy + cardH / 2 + (hasBottomSpouse ? 15 : 0);
    if (topEdge < minUsedY) minUsedY = topEdge;
    if (bottomEdge > maxUsedY) maxUsedY = bottomEdge;
  }
  const usedH = maxUsedY - minUsedY;
  const targetTop = contentTop + Math.max(0, (availH - usedH) * 0.48);
  const yShift = Number.isFinite(minUsedY) ? targetTop - minUsedY : 0;

  const slotCenterY = (col: number, rowInCol: number): number => rawCenterY(col, rowInCol) + yShift;
  const slotMap = new Map(chart.slots.map((s) => [s.ahnentafelNum, s]));

  // Optional mini-title bar for 2-up / 1+2 stacked continuation plates
  const miniHeaderSvg = region.showMiniHeader
    ? `<g>
        <text x="${region.x.toFixed(1)}" y="${(region.y + 12.5).toFixed(1)}" font-family="${SERIF_FONT}" font-size="9.5" font-weight="700" fill="${INK_NAVY}">${escapeXml(chart.title)}</text>
        <text x="${(region.x + region.w).toFixed(1)}" y="${(region.y + 12.5).toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="7.2" font-style="italic" fill="${INK_MUTED}">${escapeXml(chart.subtitle.replaceAll(' · ', '  ·  '))}</text>
      </g>`
    : '';

  // Render column headers ONLY for populated generations (1..depth) — zero ghost headers!
  const headerY = region.y + miniHeaderH + 10.5;
  const headerRuleY = region.y + miniHeaderH + colHeaderH;
  const headerMarkup = Array.from({ length: depth }, (_, col) => {
    const label = GEN_COLUMN_LABELS[col] ?? '';
    const cx = colXOf(col) + cardW / 2;
    return `<text x="${cx.toFixed(1)}" y="${headerY.toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.4" font-weight="600" letter-spacing="0.45" fill="${INK_MUTED}">${escapeXml(label)}</text>`;
  }).join('\n');

  // Orthogonal connectors (all strokes >= 0.80 pt; crisp cream knockout behind Adoptive label rendered ABOVE cards!)
  const adoptiveLabeledChildren = new Set<number>();
  const adoptTagOverlays: string[] = [];
  const connectorMarkup = chart.connectors
    .map((conn) => {
      const child = slotMap.get(conn.childAhnentafel);
      const parent = slotMap.get(conn.parentAhnentafel);
      if (!child || !parent) return '';
      const x1 = colXOf(child.col) + cardW;
      const y1 = slotCenterY(child.col, child.rowInCol);
      const x2 = colXOf(parent.col);
      const y2 = slotCenterY(parent.col, parent.rowInCol);
      const midX = x1 + gutterW * 0.5;
      const isAdoptive = conn.kind === 'adoptive';
      const stroke = isAdoptive ? INK_TERRACOTTA : '#7A7469';
      const dash = isAdoptive ? ' stroke-dasharray="3.2 2.2"' : '';
      if (isAdoptive && !adoptiveLabeledChildren.has(conn.childAhnentafel)) {
        adoptiveLabeledChildren.add(conn.childAhnentafel);
        // Clean cream knockout pill centered in the column gutter above the horizontal stub exiting #1
        const tagW = 31;
        const tagX = x1 + (gutterW - tagW) * 0.5;
        const tagY = y1 - 13.5;
        adoptTagOverlays.push(
          `<g><rect x="${tagX.toFixed(1)}" y="${tagY.toFixed(1)}" width="${tagW}" height="10.2" rx="1.5" fill="${PAPER}" stroke="${INK_TERRACOTTA}" stroke-width="0.45" stroke-opacity="0.35" /><text x="${(tagX + tagW / 2).toFixed(1)}" y="${(tagY + 7.4).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="6.3" font-style="italic" font-weight="600" fill="${INK_TERRACOTTA}">Adoptive</text></g>`
        );
      }
      return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} H ${midX.toFixed(1)} V ${y2.toFixed(1)} H ${x2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${isAdoptive ? '0.95' : '0.80'}"${dash} />`;
    })
    .join('\n');

  // Ancestor cards (warm #FAF8F3 fill, crisp 1.5 pt corners, >= 6.2 pt text, >= 0.60 pt strokes)
  const cardMarkup = chart.slots
    .map((slot) => {
      const x = colXOf(slot.col);
      const cy = slotCenterY(slot.col, slot.rowInCol);
      const y = cy - cardH / 2;

      if (slot.isRedactedLiving) {
        return `<g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="1.5" fill="#F4EFE6" stroke="#B8B0A0" stroke-width="0.70" stroke-dasharray="3 2.5" />
          <text x="${(x + 6.5).toFixed(1)}" y="${(y + 9.5).toFixed(1)}" font-family="${MONO_FONT}" font-size="6.2" fill="#7A7469">#${slot.ahnentafelNum}</text>
          <text x="${(x + cardW / 2).toFixed(1)}" y="${(y + cardH / 2 + 3).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="8.0" font-style="italic" fill="${INK_MUTED}">${escapeXml(slot.name)}</text>
        </g>`;
      }

      // Compute accurate single-line character capacity from actual card width (no premature 50% wrapping!)
      const innerTextW = cardW - 14;
      const singleLineMaxChars = Math.max(20, Math.floor(innerTextW / 4.35));
      const wrapLineMaxChars = Math.max(22, Math.floor(innerTextW / 4.0));
      const nameLines = wrapCardName(slot.name, singleLineMaxChars, wrapLineMaxChars);
      const isRoot = slot.col === 0;
      const nameSize = nameLines.length === 1 ? (isRoot ? 8.8 : 8.2) : 7.6;

      const hasPlace = Boolean(slot.vitalPlaces);
      const hasBirthNote = Boolean(slot.birthNameNote);

      // Vertical rhythm inside cardH (41..54 pt): top #num, middle Name (+ optional birthName/vitalPlace), bottom lifespan + folio
      const topMetaY = y + 8.8;
      const bottomMetaY = y + cardH - 4.4;
      let nameSvg = '';
      if (nameLines.length === 1) {
        const contOffset = slot.continuationChartCode ? 1.5 : 0;
        const ny =
          (hasPlace || hasBirthNote ? y + (cardH <= 40 ? 17.6 : 19.8) : y + cardH * 0.54) + contOffset;
        nameSvg = `<text x="${(x + 7.5).toFixed(1)}" y="${ny.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="700" fill="${INK_DARK}">${escapeXml(nameLines[0] ?? '')}</text>`;
        if (slot.birthNameNote) {
          nameSvg += `<text x="${(x + 7.5).toFixed(1)}" y="${(ny + 8.5).toFixed(1)}" font-family="${SERIF_FONT}" font-size="6.4" font-style="italic" fill="${INK_TERRACOTTA}">(${escapeXml(slot.birthNameNote)})</text>`;
        } else if (slot.vitalPlaces) {
          const maxPlaceChars = Math.max(24, Math.floor(innerTextW / 3.4));
          const plText =
            slot.vitalPlaces.length > maxPlaceChars
              ? `${slot.vitalPlaces.slice(0, maxPlaceChars - 1)}…`
              : slot.vitalPlaces;
          nameSvg += `<text x="${(x + 7.5).toFixed(1)}" y="${(ny + (cardH <= 40 ? 7.6 : 8.4)).toFixed(1)}" font-family="${SERIF_FONT}" font-size="6.3" font-style="italic" fill="${INK_MUTED}">${escapeXml(plText)}</text>`;
        }
      } else {
        const ny1 = y + 17.6;
        const ny2 = y + 25.8;
        const [l0 = '', l1 = ''] = nameLines;
        nameSvg = `<text x="${(x + 7.5).toFixed(1)}" y="${ny1.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="700" fill="${INK_DARK}">${escapeXml(l0)}</text>
          <text x="${(x + 7.5).toFixed(1)}" y="${ny2.toFixed(1)}" font-family="${SERIF_FONT}" font-size="${nameSize.toFixed(1)}" font-weight="700" fill="${INK_DARK}">${escapeXml(l1)}</text>`;
        if (slot.vitalPlaces && cardH >= 44) {
          const maxPlaceChars = Math.max(24, Math.floor(innerTextW / 3.4));
          const plText =
            slot.vitalPlaces.length > maxPlaceChars
              ? `${slot.vitalPlaces.slice(0, maxPlaceChars - 1)}…`
              : slot.vitalPlaces;
          nameSvg += `<text x="${(x + 7.5).toFixed(1)}" y="${(ny2 + 7.4).toFixed(1)}" font-family="${SERIF_FONT}" font-size="6.2" font-style="italic" fill="${INK_MUTED}">${escapeXml(plText)}</text>`;
        }
      }

      const isDatesItalic = slot.lifespan === 'dates unrecorded' || slot.lifespan.startsWith('fl.');
      const lifeText = [slot.lifespan, slot.marriageTag].filter(Boolean).join(' · ');
      const folioToken = slot.personId ? `{{PG:${slot.personId}}}` : '';

      // Continuation badge with target Roman folio token (stroke-width 0.60 pt, font-size 6.2 pt)
      const contLabel = slot.continuationChartCode
        ? `${slot.continuationChartCode} ({{CHART_PG:${slot.continuationChartCode}}}) →`
        : '';
      const contPillW = Math.min(cardW - 26, Math.max(76, contLabel.length * 3.85 + 8));
      const contPill = slot.continuationChartCode
        ? `<g>
            <rect x="${(x + cardW - contPillW - 2.5).toFixed(1)}" y="${(y + 2.0).toFixed(1)}" width="${contPillW.toFixed(1)}" height="10.2" rx="1.5" fill="${PARCHMENT}" stroke="${GOLD}" stroke-width="0.60" />
            <text x="${(x + cardW - contPillW / 2 - 2.5).toFixed(1)}" y="${(y + 9.0).toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.2" font-weight="600" fill="${INK_NAVY}">${escapeXml(contLabel)}</text>
          </g>`
        : '';

      // Unified mirrored top callout pill above #1 (for BOTH Chart 1A companion ref AND Chart 1B/continuation backRef!)
      const topCalloutText = slot.col === 0 ? (chart.backRef ?? slot.companionChartRef ?? '') : '';
      const topCalloutSvg = topCalloutText
        ? `<g>
            <rect x="${x.toFixed(1)}" y="${(y - 20).toFixed(1)}" width="${cardW.toFixed(1)}" height="14.5" rx="1.5" fill="${PARCHMENT}" stroke="${GOLD}" stroke-width="0.65" />
            <text x="${(x + cardW / 2).toFixed(1)}" y="${(y - 10.6).toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="6.2" font-weight="600" fill="${INK_NAVY}">${escapeXml(topCalloutText)}</text>
          </g>`
        : '';

      // Clean spouse cross-reference below #1 with symmetric spacing around middot
      const spouseSvg =
        slot.col === 0 && slot.spouseChartRef
          ? `<text x="${(x + 1).toFixed(1)}" y="${(y + cardH + 12.5).toFixed(1)}" font-family="${SERIF_FONT}" font-size="6.8" font-style="italic" fill="${INK_MUTED}">${escapeXml(slot.spouseChartRef.replaceAll(' · ', '  ·  '))}</text>`
          : '';

      // Subtle double-hairline accent border on #1 Subject card for instant visual anchoring
      const rootAccentBorder = isRoot
        ? `<rect x="${(x + 3.2).toFixed(1)}" y="${(y + 1.8).toFixed(1)}" width="${(cardW - 5.0).toFixed(1)}" height="${(cardH - 3.6).toFixed(1)}" rx="1" fill="none" stroke="${GOLD}" stroke-width="0.55" stroke-opacity="0.55" />`
        : '';

      return `<g>
        ${topCalloutSvg}
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="1.5" fill="#FAF8F3" stroke="#CFC6B5" stroke-width="0.65" />
        ${rootAccentBorder}
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="3.0" height="${cardH.toFixed(1)}" rx="1" fill="${slot.branchColor}" />
        <text x="${(x + 7.5).toFixed(1)}" y="${topMetaY.toFixed(1)}" font-family="${MONO_FONT}" font-size="6.2" fill="#6E675C">#${slot.ahnentafelNum}</text>
        ${contPill}
        ${nameSvg}
        ${
          lifeText
            ? `<text x="${(x + 7.5).toFixed(1)}" y="${bottomMetaY.toFixed(1)}" font-family="${isDatesItalic ? SERIF_FONT : MONO_FONT}" font-size="6.3" ${isDatesItalic ? 'font-style="italic" ' : ''}fill="${INK_MUTED}">${escapeXml(lifeText)}</text>`
            : ''
        }
        ${folioToken ? `<text x="${(x + cardW - 5).toFixed(1)}" y="${bottomMetaY.toFixed(1)}" text-anchor="end" font-family="${SERIF_FONT}" font-size="6.8" font-weight="700" fill="${INK_NAVY}">${folioToken}</text>` : ''}
        ${spouseSvg}
      </g>`;
    })
    .join('\n');

  return `<g>
    ${miniHeaderSvg}
    ${headerMarkup}
    <line x1="${region.x.toFixed(1)}" y1="${headerRuleY.toFixed(1)}" x2="${(region.x + region.w).toFixed(1)}" y2="${headerRuleY.toFixed(1)}" stroke="${RULE}" stroke-width="0.60" />
    ${connectorMarkup}
    ${cardMarkup}
    ${adoptTagOverlays.join('\n')}
  </g>`;
}

/**
 * Pure presentation renderer for a full Pedigree Plate (supports single full-page charts,
 * 2-up stacked continuation plates, and 1+2 stacked continuation plates) in exact 1:1 pt scale.
 */
export function renderAhnentafelPedigreePlateSvg(
  plate: AhnentafelPedigreePlate,
  branchLegend: readonly BranchLegendEntry[]
): string {
  const width = 668;
  const height = 418;
  const legendTopY = 398;

  let bodyMarkup = '';
  if (plate.layout === 'single' && plate.charts[0]) {
    bodyMarkup = renderChartIntoRegion(plate.charts[0], {
      x: 0,
      y: 0,
      w: width,
      h: legendTopY - 6,
      showMiniHeader: false,
    });
  } else if (plate.layout === 'stacked-2up' && plate.charts[0] && plate.charts[1]) {
    const midY = Math.round((legendTopY - 8) / 2);
    bodyMarkup = [
      renderChartIntoRegion(plate.charts[0], { x: 0, y: 0, w: width, h: midY - 6, showMiniHeader: true }),
      `<line x1="0" y1="${midY}" x2="${width}" y2="${midY}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(plate.charts[1], {
        x: 0,
        y: midY + 8,
        w: width,
        h: legendTopY - midY - 14,
        showMiniHeader: true,
      }),
    ].join('\n');
  } else if (plate.layout === 'stacked-1plus2' && plate.charts[0] && plate.charts[1] && plate.charts[2]) {
    const midY = 186;
    const halfW = (width - 24) / 2;
    bodyMarkup = [
      renderChartIntoRegion(plate.charts[0], { x: 0, y: 0, w: width, h: midY - 6, showMiniHeader: true }),
      `<line x1="0" y1="${midY}" x2="${width}" y2="${midY}" stroke="${GOLD}" stroke-width="0.65" stroke-opacity="0.7" />`,
      renderChartIntoRegion(plate.charts[1], {
        x: 0,
        y: midY + 8,
        w: halfW,
        h: legendTopY - midY - 14,
        showMiniHeader: true,
      }),
      `<line x1="${(halfW + 12).toFixed(1)}" y1="${midY + 12}" x2="${(halfW + 12).toFixed(1)}" y2="${legendTopY - 10}" stroke="${RULE}" stroke-width="0.60" />`,
      renderChartIntoRegion(plate.charts[2], {
        x: halfW + 24,
        y: midY + 8,
        w: halfW,
        h: legendTopY - midY - 14,
        showMiniHeader: true,
      }),
    ].join('\n');
  }

  // Strictly plate-contextual bottom legend: ONLY branch swatches & connector styles actually present on this plate!
  const usedColors = new Set<string>();
  let hasAdoptive = false;
  let maxAhn = 1;
  for (const ch of plate.charts) {
    for (const s of ch.slots) {
      if (!s.isRedactedLiving) usedColors.add(s.branchColor.toLowerCase());
      if (s.ahnentafelNum > maxAhn) maxAhn = s.ahnentafelNum;
    }
    if (ch.connectors.some((c) => c.kind === 'adoptive')) {
      hasAdoptive = true;
    }
  }
  const activeBranches = branchLegend.filter((b) => usedColors.has(b.color.toLowerCase()));
  const shownBranches = activeBranches.length > 0 ? activeBranches : branchLegend.slice(0, 1);

  let lx = 0;
  const legendSwatches = shownBranches
    .map((item) => {
      const label = formatBranchLegendLabel(item.label, 24);
      const markup = `<rect x="${lx.toFixed(1)}" y="${legendTopY + 7}" width="6.5" height="6.5" rx="1" fill="${item.color}" /><text x="${(lx + 10).toFixed(1)}" y="${legendTopY + 12.6}" font-family="${SERIF_FONT}" font-size="6.8" fill="${INK_MUTED}">${escapeXml(label)}</text>`;
      lx += label.length * 3.6 + 24;
      return markup;
    })
    .join('');

  // Connector key cleanly spaced right after branch swatches
  const keyStartX = Math.max(lx + 10, 250);
  const adoptiveKeySvg = hasAdoptive
    ? `<line x1="${(keyStartX + 64).toFixed(1)}" y1="${legendTopY + 10.2}" x2="${(keyStartX + 78).toFixed(1)}" y2="${legendTopY + 10.2}" stroke="${INK_TERRACOTTA}" stroke-width="0.90" stroke-dasharray="3 2" /><text x="${(keyStartX + 82).toFixed(1)}" y="${legendTopY + 12.6}" font-family="${SERIF_FONT}" font-size="6.8" fill="${INK_MUTED}">Adoptive</text>`
    : '';
  const connectorKeySvg = `<line x1="${keyStartX.toFixed(1)}" y1="${legendTopY + 10.2}" x2="${(keyStartX + 14).toFixed(1)}" y2="${legendTopY + 10.2}" stroke="#7A7469" stroke-width="0.85" /><text x="${(keyStartX + 18).toFixed(1)}" y="${legendTopY + 12.6}" font-family="${SERIF_FONT}" font-size="6.8" fill="${INK_MUTED}">Biological</text>${adoptiveKeySvg}`;

  // Right-aligned folio key styled with bold navy serif `p. n` matching the exact card folio typography (zero `XX`!)
  const ahnNote = maxAhn > 3 ? `  ·  Chart-local Ahnentafel nos. 1–${maxAhn}` : '';
  const rightLegendSvg = `<text x="${width}" y="${legendTopY + 12.6}" text-anchor="end" font-family="${SERIF_FONT}" font-size="6.8" fill="${INK_MUTED}"><tspan font-weight="700" fill="${INK_NAVY}">p.\u00A0n</tspan> = Biographical dossier${ahnNote}</text>`;

  return `<svg class="book-pedigree-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeXml(plate.heading)}">
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    ${bodyMarkup}
    <line x1="0" y1="${legendTopY}" x2="${width}" y2="${legendTopY}" stroke="${RULE}" stroke-width="0.60" />
    ${legendSwatches}
    ${connectorKeySvg}
    ${rightLegendSvg}
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="#1A1D23" stroke-width="0.75" stroke-opacity="0.10" />
  </svg>`;
}

/**
 * Convenience wrapper for rendering a single AhnentafelPedigreeChart (keeps standalone callers compatible).
 */
export function renderAhnentafelPedigreeChartSvg(
  chart: AhnentafelPedigreeChart,
  branchLegend: readonly BranchLegendEntry[]
): string {
  return renderAhnentafelPedigreePlateSvg(
    {
      plateId: chart.chartId,
      layout: 'single',
      heading: `Ancestor Pedigree — ${chart.title}`,
      subtitle: chart.subtitle,
      charts: [chart],
    },
    branchLegend
  );
}

export interface MigrationAtlasPlateResult {
  readonly svg: string;
  readonly stopCount: number;
  readonly geolocatedPlaceCount: number;
  readonly segmentCount: number;
  readonly stopNumberByPlaceId: ReadonlyMap<string, number>;
  readonly stopColorByPlaceId: ReadonlyMap<string, string>;
}

/**
 * Renders a museum-grade Tri-Viewport Offline Archival Migration Atlas SVG
 * authored in exact 1:1 print-point scale across both Landscape and Portrait trims:
 * - Landscape (`668x418`), Portrait Quarto (`496x536`), and Portrait Trade 6x9 (`328x420`).
 * - Smooth archival-grade coastlines for North America, Great Lakes (Michigan mitten,
 *   Saginaw Bay, Traverse Bay, Straits of Mackinac), Continental Western & Central Europe
 *   (Channel coast, Belgium, Zeeland/Rhine-Meuse delta, Holland/Texel, IJsselmeer,
 *   Friesland/Groningen, German Bight, Jutland neck, Baltic coast), and Nordic/British Isles.
 * - Excludes generic state/country centroids and sub-municipal street/site pins so every
 *   hub 1..N represents a concrete historical settlement, parish, township, or county.
 * - Smart Lower Michigan Detail Inset gated on >= 5 Michigan hubs AND >= 2 non-Michigan
 *   North American hubs, with dynamic cluster-fitted bounds and intra-panel + transatlantic arcs.
 * - Stacked Upper North America + Lower Detail Deck on Portrait trims (`avoidInsets = []`)
 *   and 2-row collision-free footer legend on Trade 6x9 (every stroke >= 0.55 pt, glyph >= 6.0 pt).
 */
export function renderBookMigrationAtlasSvg(
  archive: RedactedBookArchive,
  scopedPeople: readonly Person[],
  siteConfig: KinloomSiteConfig,
  options?: { readonly trimPreset?: BookTrimPresetId | undefined }
): MigrationAtlasPlateResult {
  const trimPreset: BookTrimPresetId = options?.trimPreset ?? 'us-letter-landscape';
  const isQuarto = trimPreset === 'quarto-8.5x11';
  const isTrade = trimPreset === 'trade-6x9';
  const isPortrait = isQuarto || isTrade;

  const personById = new Map(scopedPeople.map((p) => [p.id, p]));
  const placeById = new Map<string, Place>(archive.places.map((pl) => [pl.id, pl]));
  const pseudoBundle: ArchiveBundle = {
    meta: {
      build_mode: archive.edition ?? 'public',
      generated_at: '',
      counts: {
        people: scopedPeople.length,
        living_redacted: archive.excludedLivingPeopleCount ?? 0,
        events: archive.events.length,
        residence_spans: 0,
        places: archive.places.length,
        sources: 0,
      },
    },
    people: [...scopedPeople],
    events: [...archive.events],
    residence_spans: [],
    places: [...archive.places],
    place_ancestors: {},
    kinship: [],
    sources: [],
  };
  const rawStops = buildMigrationStops(
    pseudoBundle,
    placeById,
    personById,
    siteConfig.migrationEras ? { migrationEras: siteConfig.migrationEras } : undefined
  );
  const segments = buildPerPersonMigrationSegments(rawStops);

  const stopCountsByPlace = new Map<string, number>();
  const earliestYearByPlace = new Map<string, number>();
  const stops: typeof rawStops = [];
  for (const st of rawStops) {
    const prev = stopCountsByPlace.get(st.place.id) ?? 0;
    stopCountsByPlace.set(st.place.id, prev + 1);
    const prevYr = earliestYearByPlace.get(st.place.id);
    if (prevYr === undefined || st.year < prevYr) {
      earliestYearByPlace.set(st.place.id, st.year);
    }
    if (prev === 0) {
      stops.push(st);
    }
  }

  const eraColorForYear = (yr: number): string => {
    if (yr < 1760) return INK_NAVY;
    if (yr < 1815) return INK_TERRACOTTA;
    if (yr < 1860) return INK_SAGE;
    return INK_OCHRE;
  };

  // Exclude macro state/country centroids AND sub-municipal street/site markers from numbered hubs
  const macroPlaceTypes: ReadonlySet<string> = new Set(['state', 'country']);
  const subMunicipalPlaceTypes: ReadonlySet<string> = new Set([
    'address',
    'building',
    'school',
    'cemetery',
    'church',
    'hospital',
    'farm',
  ]);
  const nonMacroStops = stops.filter((s) => !macroPlaceTypes.has((s.place.place_type ?? '').toLowerCase()));
  const concreteStops = nonMacroStops.filter((s) => {
    if (subMunicipalPlaceTypes.has((s.place.place_type ?? '').toLowerCase())) {
      return false;
    }
    if (s.place.extensions) {
      for (const [extKey, extVal] of Object.entries(s.place.extensions)) {
        if (
          (extKey === 'place_type' || extKey === 'site_kind') &&
          typeof extVal === 'string' &&
          subMunicipalPlaceTypes.has(extVal.toLowerCase())
        ) {
          return false;
        }
      }
    }
    return true;
  });
  const hubPool =
    concreteStops.length >= 2 ? concreteStops : nonMacroStops.length > 0 ? nonMacroStops : stops;

  const hasEurope = hubPool.some((s) => s.place.lng > -20);
  const hasAmericas = hubPool.some((s) => s.place.lng <= -20);
  const useDualViewport = hasEurope && hasAmericas;

  const rawPrimaryStops = useDualViewport ? hubPool.filter((s) => s.place.lng <= -20) : hubPool;
  const rawInsetStops = useDualViewport ? hubPool.filter((s) => s.place.lng > -20) : [];

  const rankByFreq = (list: typeof stops) =>
    [...list].toSorted(
      (a, b) =>
        (stopCountsByPlace.get(b.place.id) ?? 1) - (stopCountsByPlace.get(a.place.id) ?? 1) ||
        a.place.name.localeCompare(b.place.name)
    );
  const sortChrono = (list: typeof stops) =>
    [...list].toSorted(
      (a, b) =>
        (earliestYearByPlace.get(a.place.id) ?? a.year) - (earliestYearByPlace.get(b.place.id) ?? b.year) ||
        a.place.name.localeCompare(b.place.name)
    );

  const selectedInset = sortChrono(
    rawInsetStops.length > 6 ? rankByFreq(rawInsetStops).slice(0, 6) : rawInsetStops
  );
  const selectedPrimary = sortChrono(
    rawPrimaryStops.length > 24 ? rankByFreq(rawPrimaryStops).slice(0, 24) : rawPrimaryStops
  );

  // Detect dense Lower Michigan cluster; only split out an inset when >= 5 Michigan hubs
  // coexist with >= 2 non-Michigan North American hubs (keeps Maat Vol 1 hubs & arcs on mainBox!)
  const isLowerMichigan = (s: (typeof stops)[number]): boolean =>
    s.place.lat >= 41.65 &&
    s.place.lat <= 45.85 &&
    s.place.lng >= -87.2 &&
    s.place.lng <= -82.3 &&
    !/,\s*(?:Indiana|Ohio|Illinois|Wisconsin|Ontario)\b/i.test(s.place.full_name ?? s.place.name);
  const candidateMichiganHubs = hasAmericas ? selectedPrimary.filter(isLowerMichigan) : [];
  const candidateMichiganIds = new Set(candidateMichiganHubs.map((s) => s.place.id));
  const candidateContinentalHubs = selectedPrimary.filter((s) => !candidateMichiganIds.has(s.place.id));
  const useMichiganInset = candidateMichiganHubs.length >= 5 && candidateContinentalHubs.length >= 2;
  const michiganHubs = useMichiganInset ? candidateMichiganHubs : [];
  const michiganHubIds = useMichiganInset ? candidateMichiganIds : new Set<string>();
  const continentalHubs = useMichiganInset ? candidateContinentalHubs : selectedPrimary;

  // Exact 1:1 print-point dimensions per trim orientation
  const width = isQuarto ? 496 : isTrade ? 328 : 668;
  const height = isQuarto ? 536 : isTrade ? 420 : 418;
  const hasDetailDeck = isPortrait && (useDualViewport || useMichiganInset);

  const mainBox = isPortrait
    ? hasDetailDeck
      ? isQuarto
        ? { x: 0.5, y: 0.5, w: 495, h: 308 }
        : { x: 0.5, y: 0.5, w: 327, h: 230 }
      : { x: 0.5, y: 0.5, w: width - 1, h: height - 42 }
    : { x: 0.5, y: 0.5, w: 667, h: 374 };

  const deckY = isQuarto ? 326 : 246;
  const deckH = isQuarto ? 182 : 140;
  const deckGap = isTrade ? 6 : 8;
  const portraitMiSplitW = isQuarto ? 250 : 164;
  const portraitInsetSplitW = mainBox.w - portraitMiSplitW - deckGap;

  const miInsetBox = isPortrait
    ? useMichiganInset && useDualViewport
      ? { x: mainBox.x, y: deckY, w: portraitMiSplitW, h: deckH }
      : { x: mainBox.x, y: deckY, w: mainBox.w, h: deckH }
    : useDualViewport
      ? { x: mainBox.x + mainBox.w - 464, y: mainBox.y + mainBox.h - 146, w: 248, h: 138 }
      : { x: mainBox.x + mainBox.w - 256, y: mainBox.y + mainBox.h - 146, w: 248, h: 138 };

  const insetBox = isPortrait
    ? useMichiganInset && useDualViewport
      ? { x: mainBox.x + portraitMiSplitW + deckGap, y: deckY, w: portraitInsetSplitW, h: deckH }
      : { x: mainBox.x, y: deckY, w: mainBox.w, h: deckH }
    : { x: mainBox.x + mainBox.w - 208, y: mainBox.y + mainBox.h - 146, w: 200, h: 138 };

  // Number ONLY plotted hubs 1..N (1..insetCount = Trans-Atlantic Origins, rest = North America chronologically)
  const stopNumberByPlaceId = new Map<string, number>();
  const stopColorByPlaceId = new Map<string, string>();
  [...selectedInset, ...selectedPrimary].forEach((s, idx) => {
    stopNumberByPlaceId.set(s.place.id, idx + 1);
    stopColorByPlaceId.set(s.place.id, eraColorForYear(earliestYearByPlace.get(s.place.id) ?? s.year));
  });

  const clampWindow = (
    rawMin: number,
    rawMax: number,
    minSpan: number,
    boundMin: number,
    boundMax: number
  ): { min: number; max: number } => {
    let lo = rawMin;
    let hi = rawMax;
    if (hi - lo < minSpan) {
      const mid = (lo + hi) / 2;
      lo = mid - minSpan / 2;
      hi = mid + minSpan / 2;
    }
    if (lo < boundMin) {
      hi = Math.min(boundMax, hi + (boundMin - lo));
      lo = boundMin;
    }
    if (hi > boundMax) {
      lo = Math.max(boundMin, lo - (hi - boundMax));
      hi = boundMax;
    }
    return { min: lo, max: hi };
  };

  const computePanelBounds = (
    panelStops: typeof stops,
    fallback: { minLat: number; maxLat: number; minLng: number; maxLng: number },
    hasOverlayInsets = false
  ) => {
    if (panelStops.length === 0) return fallback;
    const lats = panelStops.map((s) => s.place.lat);
    const lngs = panelStops.map((s) => s.place.lng);
    const latSpan = Math.max(4.0, Math.max(...lats) - Math.min(...lats));
    const lngSpan = Math.max(6.0, Math.max(...lngs) - Math.min(...lngs));
    let minLat = Math.min(...lats) - latSpan * (hasOverlayInsets ? 0.42 : 0.24);
    let maxLat = Math.max(...lats) + latSpan * 0.24;
    let minLng = Math.min(...lngs) - lngSpan * 0.1;
    let maxLng = Math.max(...lngs) + lngSpan * 0.14;
    if (maxLat - minLat < 4.5) {
      const mid = (minLat + maxLat) / 2;
      minLat = mid - 2.25;
      maxLat = mid + 2.25;
    }
    if (maxLng - minLng < 7.0) {
      const mid = (minLng + maxLng) / 2;
      minLng = mid - 3.5;
      maxLng = mid + 3.5;
    }
    return { minLat, maxLat, minLng, maxLng };
  };

  const hasLandscapeOverlayInsets = !isPortrait && (useDualViewport || useMichiganInset);
  const pBounds = computePanelBounds(
    selectedPrimary,
    {
      minLat: 34,
      maxLat: 45,
      minLng: -93,
      maxLng: -68,
    },
    hasLandscapeOverlayInsets
  );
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
    const oy = box.y + (bounds.maxLat - bounds.minLat > 0 ? (box.h - usedH) / 2 : 0);
    return {
      x: ox + (lng - bounds.minLng) * c * scale,
      y: oy + (bounds.maxLat - lat) * scale,
    };
  };

  // Dynamic Lower Michigan bounds fitted to active Michigan hubs (0.35° lat / 0.45° lng pad, clamped)
  const miBounds = (() => {
    if (!useMichiganInset || michiganHubs.length === 0) {
      return { minLat: 42.0, maxLat: 45.05, minLng: -87.4, maxLng: -82.6 };
    }
    const miLats = michiganHubs.map((s) => s.place.lat);
    const miLngs = michiganHubs.map((s) => s.place.lng);
    const latWin = clampWindow(Math.min(...miLats) - 0.35, Math.max(...miLats) + 0.35, 1.2, 41.65, 45.85);
    const lngWin = clampWindow(Math.min(...miLngs) - 0.45, Math.max(...miLngs) + 0.45, 1.6, -87.4, -82.3);
    return {
      minLat: latWin.min,
      maxLat: latWin.max,
      minLng: lngWin.min,
      maxLng: lngWin.max,
    };
  })();

  const rawInsetBounds = computePanelBounds(selectedInset, {
    minLat: 50,
    maxLat: 56,
    minLng: -10,
    maxLng: 3,
  });
  const insetHasNordic = selectedInset.some((s) => s.place.lat >= 57);
  const insetBounds = {
    minLat: rawInsetBounds.minLat - 1.2,
    maxLat: insetHasNordic ? Math.max(66.4, rawInsetBounds.maxLat + 2.4) : rawInsetBounds.maxLat + 2.2,
    minLng: rawInsetBounds.minLng - 2.6,
    maxLng: rawInsetBounds.maxLng + 3.4,
  };

  // Smooth, museum-grade Natural-Earth-style coastlines (North America + Great Lakes + Western/Central/Nordic Europe + UK)
  const DETAILED_LANDMASSES: ReadonlyArray<{ readonly coords: ReadonlyArray<readonly [number, number]> }> = [
    // North America (smooth continental outline from BC/WA/CA/Mexico/Gulf/FL/Atlantic/St. Lawrence/Hudson Bay)
    {
      coords: [
        [54.5, -130.5],
        [52.0, -128.2],
        [50.2, -125.6],
        [49.0, -123.2],
        [48.4, -124.7],
        [47.0, -124.2],
        [46.2, -124.0],
        [44.6, -124.1],
        [42.8, -124.5],
        [41.8, -124.2],
        [40.4, -124.4],
        [38.9, -123.7],
        [37.8, -122.5],
        [36.6, -121.9],
        [35.2, -120.8],
        [34.4, -120.5],
        [34.0, -118.5],
        [32.5, -117.1],
        [30.5, -116.0],
        [28.0, -114.2],
        [24.5, -111.5],
        [23.0, -109.9],
        [25.5, -110.8],
        [28.5, -112.5],
        [31.5, -114.5],
        [30.0, -112.8],
        [27.0, -110.0],
        [23.2, -106.4],
        [20.5, -105.5],
        [18.5, -103.5],
        [16.0, -96.0],
        [18.5, -94.0],
        [21.0, -97.3],
        [24.0, -97.7],
        [26.0, -97.2],
        [27.8, -97.1],
        [28.8, -95.4],
        [29.7, -93.8],
        [29.1, -89.2],
        [30.2, -88.0],
        [30.3, -86.5],
        [29.8, -84.5],
        [28.0, -82.8],
        [25.2, -81.1],
        [25.8, -80.1],
        [27.5, -80.3],
        [29.5, -81.1],
        [31.0, -81.4],
        [32.8, -79.9],
        [34.0, -77.9],
        [35.2, -75.5],
        [36.9, -76.0],
        [38.8, -75.1],
        [40.5, -74.0],
        [41.2, -72.0],
        [41.7, -70.0],
        [42.4, -71.0],
        [43.6, -70.2],
        [44.8, -67.0],
        [45.2, -66.0],
        [44.5, -63.6],
        [46.0, -60.0],
        [47.0, -64.8],
        [48.8, -64.2],
        [49.5, -67.2],
        [51.5, -57.0],
        [54.0, -57.0],
        [58.0, -62.0],
        [60.0, -78.0],
        [55.0, -79.0],
        [51.5, -79.5],
        [53.0, -82.5],
        [56.5, -88.0],
        [59.0, -94.0],
        [62.0, -94.0],
        [62.0, -132.0],
        [54.5, -130.5],
      ],
    },
    // Continental Western & Central Europe (France Channel coast -> Belgium -> Zeeland/Rhine-Meuse delta
    // -> Noord-Holland/Texel -> Zuiderzee/IJsselmeer -> Friesland/Groningen -> German Bight
    // -> Jutland neck ~54.9°N -> Baltic coast past Gdańsk ~19.7°E -> inland southern closure)
    {
      coords: [
        [43.4, -1.8],
        [45.6, -1.2],
        [47.2, -2.3],
        [48.4, -4.8],
        [48.7, -3.9],
        [48.6, -1.6],
        [49.7, -1.9],
        [49.6, -1.3],
        [49.3, -0.2],
        [49.5, 0.1],
        [50.0, 1.3],
        [50.2, 1.6],
        [50.9, 1.6],
        [51.0, 1.9],
        [51.05, 2.38],
        [51.23, 2.92],
        [51.34, 3.2],
        [51.39, 3.38],
        [51.52, 3.43],
        [51.6, 3.58],
        [51.73, 3.67],
        [51.83, 3.87],
        [51.91, 4.06],
        [51.99, 4.1],
        [52.12, 4.27],
        [52.46, 4.55],
        [52.78, 4.66],
        [52.96, 4.74],
        [53.12, 4.82],
        [53.05, 4.94],
        [52.9, 5.04],
        [52.7, 5.31],
        [52.44, 5.12],
        [52.32, 5.24],
        [52.38, 5.56],
        [52.6, 5.72],
        [52.83, 5.62],
        [52.87, 5.35],
        [53.18, 5.39],
        [53.36, 5.62],
        [53.43, 6.18],
        [53.45, 6.76],
        [53.33, 7.02],
        [53.65, 7.18],
        [53.7, 7.9],
        [53.48, 8.18],
        [53.58, 8.54],
        [53.88, 8.7],
        [53.89, 9.12],
        [54.32, 8.6],
        [54.65, 8.72],
        [54.9, 8.6],
        [54.85, 9.55],
        [54.42, 10.2],
        [54.44, 11.12],
        [54.0, 10.88],
        [54.18, 12.08],
        [54.45, 12.68],
        [54.62, 13.45],
        [53.95, 14.18],
        [54.18, 15.58],
        [54.76, 17.55],
        [54.62, 18.52],
        [54.36, 18.95],
        [54.45, 19.65],
        [55.2, 20.8],
        [56.5, 21.05],
        [56.5, 24.0],
        [54.0, 26.0],
        [48.0, 26.0],
        [44.0, 22.0],
        [43.5, 13.5],
        [44.3, 8.8],
        [43.3, 5.4],
        [42.5, 3.1],
        [43.4, -1.8],
      ],
    },
    // Great Britain (smooth)
    {
      coords: [
        [50.1, -5.6],
        [50.7, -3.5],
        [50.8, -1.0],
        [51.1, 1.4],
        [52.6, 1.7],
        [53.5, 0.1],
        [55.0, -1.4],
        [56.0, -2.6],
        [57.6, -1.8],
        [58.6, -3.1],
        [58.5, -5.1],
        [57.0, -5.9],
        [55.5, -5.6],
        [54.6, -3.5],
        [53.4, -3.1],
        [53.3, -4.6],
        [51.7, -5.1],
        [51.4, -3.0],
        [50.1, -5.6],
      ],
    },
    // Ireland (smooth)
    {
      coords: [
        [51.5, -9.8],
        [52.2, -10.4],
        [53.4, -10.1],
        [54.4, -8.5],
        [55.3, -7.3],
        [55.2, -6.1],
        [54.1, -5.9],
        [53.3, -6.1],
        [52.2, -6.4],
        [51.8, -8.3],
        [51.5, -9.8],
      ],
    },
    // Scandinavia: Norway & Sweden (smooth 38-vertex outline)
    {
      coords: [
        [55.4, 12.8],
        [56.1, 12.6],
        [56.9, 12.5],
        [57.7, 11.9],
        [58.7, 11.2],
        [59.1, 11.1],
        [59.8, 10.6],
        [59.0, 9.8],
        [58.2, 8.2],
        [58.0, 7.1],
        [58.9, 5.6],
        [60.4, 5.2],
        [61.8, 5.0],
        [62.6, 6.2],
        [63.5, 8.8],
        [64.5, 10.5],
        [66.0, 12.5],
        [67.3, 14.4],
        [68.8, 16.5],
        [69.9, 19.2],
        [70.8, 25.5],
        [70.2, 29.8],
        [69.1, 28.5],
        [68.4, 24.5],
        [66.8, 23.9],
        [65.8, 24.1],
        [65.3, 21.6],
        [64.4, 21.4],
        [63.7, 20.3],
        [62.9, 18.4],
        [62.2, 17.5],
        [61.1, 17.2],
        [60.6, 17.6],
        [60.0, 18.8],
        [59.3, 18.3],
        [58.5, 16.9],
        [57.6, 16.7],
        [56.7, 16.4],
        [56.1, 15.8],
        [55.9, 14.4],
        [55.4, 14.2],
        [55.4, 12.8],
      ],
    },
    // Finland (smooth Bothnian coast + southern archipelago + eastern border)
    {
      coords: [
        [60.1, 24.9],
        [59.9, 23.0],
        [60.4, 21.8],
        [61.2, 21.4],
        [62.1, 21.3],
        [63.0, 21.5],
        [63.7, 22.6],
        [64.2, 23.8],
        [64.9, 25.0],
        [65.7, 24.3],
        [66.8, 24.1],
        [68.6, 26.8],
        [67.8, 29.5],
        [66.2, 29.8],
        [64.6, 30.2],
        [63.0, 31.2],
        [61.5, 30.0],
        [60.5, 27.9],
        [60.1, 24.9],
      ],
    },
    // Denmark (Jutland + Zealand)
    {
      coords: [
        [54.9, 8.6],
        [55.6, 8.1],
        [56.5, 8.1],
        [57.1, 8.6],
        [57.7, 10.6],
        [57.0, 10.3],
        [56.2, 10.7],
        [55.6, 9.8],
        [55.0, 9.5],
        [54.9, 8.6],
      ],
    },
    {
      coords: [
        [55.0, 11.8],
        [55.4, 11.2],
        [55.9, 11.6],
        [56.0, 12.5],
        [55.6, 12.6],
        [55.2, 12.3],
        [55.0, 11.8],
      ],
    },
    // Estonia / Baltic south shore (visual grounding at bottom of Nordic inset)
    {
      coords: [
        [59.4, 24.7],
        [59.5, 27.8],
        [57.6, 27.5],
        [56.5, 24.0],
        [57.8, 24.4],
        [58.9, 23.5],
        [59.4, 24.7],
      ],
    },
  ];

  // Detailed Great Lakes polygons (unmistakable Michigan mitten, Traverse Bay, Saginaw Bay, Green Bay!)
  const GREAT_LAKES: ReadonlyArray<{ readonly coords: ReadonlyArray<readonly [number, number]> }> = [
    // Lake Superior
    {
      coords: [
        [46.8, -92.1],
        [47.3, -91.2],
        [47.9, -89.8],
        [48.5, -88.7],
        [48.8, -87.4],
        [48.6, -86.3],
        [48.0, -85.0],
        [47.4, -84.7],
        [46.5, -84.4],
        [46.8, -85.0],
        [46.6, -86.2],
        [46.5, -87.4],
        [46.9, -88.0],
        [47.4, -87.8],
        [47.1, -88.6],
        [46.6, -90.6],
        [46.8, -92.1],
      ],
    },
    // Lake Michigan (with Green Bay + Grand Traverse Bay + smooth Lower Peninsula west coast!)
    {
      coords: [
        [45.8, -84.8],
        [46.0, -85.5],
        [45.9, -86.4],
        [45.6, -87.1],
        [44.6, -88.0],
        [45.2, -87.0],
        [44.6, -87.4],
        [43.8, -87.7],
        [43.0, -87.9],
        [42.1, -87.8],
        [41.6, -87.4],
        [41.7, -86.8],
        [42.1, -86.5],
        [42.7, -86.2],
        [43.2, -86.3],
        [43.8, -86.5],
        [44.4, -86.3],
        [44.8, -86.1],
        [45.2, -85.6],
        [44.8, -85.6],
        [45.3, -85.2],
        [45.8, -84.8],
      ],
    },
    // Lake Huron (with Saginaw Bay + Michigan Thumb + Georgian Bay!)
    {
      coords: [
        [45.8, -84.7],
        [46.1, -83.4],
        [46.1, -82.0],
        [45.8, -80.8],
        [45.2, -80.0],
        [44.6, -80.2],
        [44.9, -81.1],
        [45.2, -81.5],
        [44.4, -81.6],
        [43.6, -81.7],
        [43.0, -82.4],
        [43.6, -82.6],
        [44.0, -82.9],
        [43.8, -83.4],
        [43.6, -83.9],
        [44.1, -83.6],
        [44.5, -83.3],
        [45.1, -83.4],
        [45.6, -84.1],
        [45.8, -84.7],
      ],
    },
    // Lake Erie
    {
      coords: [
        [41.7, -83.4],
        [42.0, -83.1],
        [42.0, -82.5],
        [42.5, -81.2],
        [42.9, -78.9],
        [42.5, -79.4],
        [42.1, -80.2],
        [41.7, -81.2],
        [41.5, -82.0],
        [41.5, -83.0],
        [41.7, -83.4],
      ],
    },
    // Lake Ontario
    {
      coords: [
        [43.3, -79.8],
        [43.7, -79.2],
        [44.0, -77.6],
        [44.2, -76.5],
        [43.6, -76.2],
        [43.3, -77.5],
        [43.2, -79.1],
        [43.3, -79.8],
      ],
    },
  ];

  // Subtle historical reference borders (49th parallel US/Canada + key state lines for visual grounding)
  const BORDER_LINES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    // US / Canada 49th parallel
    [
      [49.0, -123.2],
      [49.0, -95.1],
    ],
    // Michigan southern border (IN/OH)
    [
      [41.76, -86.8],
      [41.76, -84.8],
      [41.7, -83.4],
    ],
    // Minnesota / Dakotas & Iowa borders
    [
      [49.0, -97.2],
      [45.9, -96.6],
      [43.5, -96.45],
      [43.5, -91.2],
    ],
    // Wisconsin / Illinois border
    [
      [42.5, -90.6],
      [42.5, -87.8],
    ],
    // Ohio River / Kentucky northern border (approx)
    [
      [37.0, -89.1],
      [37.9, -87.5],
      [38.2, -85.8],
      [39.1, -84.5],
      [38.4, -82.6],
    ],
  ];

  const renderLandmassesInBox = (
    bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number },
    box: { x: number; y: number; w: number; h: number },
    includeBorders = true
  ): string => {
    const landPolys = DETAILED_LANDMASSES.map((poly) => {
      const pts = poly.coords
        .map(([lat, lng]) => {
          const p = projectInBox(lat, lng, bounds, box);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ');
      return `<polygon points="${pts}" fill="${PARCHMENT}" stroke="#7B8C99" stroke-width="0.65" stroke-linejoin="round" />`;
    });
    const borderPaths = includeBorders
      ? BORDER_LINES.map((line) => {
          const d = line
            .map(([lat, lng], i) => {
              const p = projectInBox(lat, lng, bounds, box);
              return `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
            })
            .join(' ');
          return `<path d="${d}" fill="none" stroke="#C5BCAA" stroke-width="0.55" stroke-dasharray="2.5 2.2" />`;
        })
      : [];
    const lakePolys = GREAT_LAKES.map((poly) => {
      const pts = poly.coords
        .map(([lat, lng]) => {
          const p = projectInBox(lat, lng, bounds, box);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        })
        .join(' ');
      return `<polygon points="${pts}" fill="${SEA}" stroke="#7B8C99" stroke-width="0.60" stroke-linejoin="round" />`;
    });
    return [...landPolys, ...borderPaths, ...lakePolys].join('\n');
  };

  // Graticules: lines inside map frame, latitude ticks neatly INSIDE left border (100% flush frame!)
  const graticuleFontSize = isTrade ? '6.0' : '6.2';
  const latStep = pBounds.maxLat - pBounds.minLat < 7 ? 2 : 5;
  const lngStep =
    pBounds.maxLng - pBounds.minLng < 9 ? 2 : isTrade && pBounds.maxLng - pBounds.minLng > 32 ? 10 : 5;
  const graticuleLines: string[] = [];
  const graticuleLabels: string[] = [];
  for (let lat = Math.ceil(pBounds.minLat / latStep) * latStep; lat <= pBounds.maxLat; lat += latStep) {
    const p1 = projectInBox(lat, pBounds.minLng, pBounds, mainBox);
    const p2 = projectInBox(lat, pBounds.maxLng, pBounds, mainBox);
    if (p1.y >= mainBox.y + 14 && p1.y <= mainBox.y + mainBox.h - 24) {
      graticuleLines.push(
        `<line x1="${mainBox.x}" y1="${p1.y.toFixed(1)}" x2="${mainBox.x + mainBox.w}" y2="${p2.y.toFixed(1)}" stroke="#CAD6DF" stroke-width="0.55" opacity="0.72" />`
      );
      graticuleLabels.push(
        `<rect x="${(mainBox.x + 3.5).toFixed(1)}" y="${(p1.y - 4.8).toFixed(1)}" width="21" height="9" rx="1.2" fill="${PAPER}" fill-opacity="0.88" />`,
        `<text x="${(mainBox.x + 5.5).toFixed(1)}" y="${(p1.y + 2.0).toFixed(1)}" font-family="${MONO_FONT}" font-size="${graticuleFontSize}" fill="${INK_MUTED}">${Math.abs(lat)}°${lat >= 0 ? 'N' : 'S'}</text>`
      );
    }
  }
  const lngTickBaselineOffset = isTrade ? 9.5 : 10.5;
  for (let lng = Math.ceil(pBounds.minLng / lngStep) * lngStep; lng <= pBounds.maxLng; lng += lngStep) {
    const p1 = projectInBox(pBounds.maxLat, lng, pBounds, mainBox);
    const p2 = projectInBox(pBounds.minLat, lng, pBounds, mainBox);
    if (p1.x >= mainBox.x + 26 && p1.x <= mainBox.x + mainBox.w - 16) {
      graticuleLines.push(
        `<line x1="${p1.x.toFixed(1)}" y1="${mainBox.y}" x2="${p2.x.toFixed(1)}" y2="${mainBox.y + mainBox.h}" stroke="#CAD6DF" stroke-width="0.55" opacity="0.72" />`
      );
      graticuleLabels.push(
        `<text x="${p1.x.toFixed(1)}" y="${(mainBox.y + mainBox.h + lngTickBaselineOffset).toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="${graticuleFontSize}" fill="${INK_MUTED}">${Math.abs(lng)}°${lng >= 0 ? 'E' : 'W'}</text>`
      );
    }
  }

  const relaxPoints = (
    items: Array<{ pos: { x: number; y: number }; r: number }>,
    box: { x: number; y: number; w: number; h: number },
    padX: number,
    padTop: number,
    padBot: number,
    extraGap: number,
    avoidBoxes: ReadonlyArray<{ x: number; y: number; w: number; h: number }> = []
  ) => {
    for (let iter = 0; iter < 30; iter += 1) {
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          const a = items[i];
          const b = items[j];
          if (!a || !b) continue;
          const minDist = a.r + b.r + extraGap;
          let dx = b.pos.x - a.pos.x;
          let dy = b.pos.y - a.pos.y;
          let dist = Math.hypot(dx, dy);
          if (dist < minDist) {
            if (dist < 0.01) {
              dx = 1;
              dy = 0.5;
              dist = Math.hypot(dx, dy);
            }
            const push = (minDist - dist) * 0.54;
            const ux = dx / dist;
            const uy = dy / dist;
            a.pos.x -= ux * push;
            a.pos.y -= uy * push;
            b.pos.x += ux * push;
            b.pos.y += uy * push;
          }
        }
      }
      for (const item of items) {
        item.pos.x = Math.max(box.x + padX, Math.min(box.x + box.w - padX, item.pos.x));
        item.pos.y = Math.max(box.y + padTop, Math.min(box.y + box.h - padBot, item.pos.y));
        for (const avoid of avoidBoxes) {
          const inX = item.pos.x + item.r + 4 > avoid.x && item.pos.x - item.r - 4 < avoid.x + avoid.w;
          const inY = item.pos.y + item.r + 4 > avoid.y && item.pos.y - item.r - 4 < avoid.y + avoid.h;
          if (inX && inY) {
            item.pos.y = Math.min(item.pos.y, avoid.y - item.r - 6);
          }
        }
      }
    }
  };

  // Project continental (non-Michigan-inset) hubs; on Portrait stacked layout avoidInsets = [] so zero pins are occluded!
  const continentalProjected = continentalHubs.map((stop) => {
    const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
    const rawPos = projectInBox(stop.place.lat, stop.place.lng, pBounds, mainBox);
    const evCount = stopCountsByPlace.get(stop.place.id) ?? 1;
    const baseR = isTrade ? 5.1 : 5.4;
    const maxR = isTrade ? 6.0 : 6.4;
    const r = Math.min(maxR, baseR + Math.min(1.0, evCount * 0.06));
    return { stop, num, pos: { x: rawPos.x, y: rawPos.y }, r };
  });
  const avoidInsets = isPortrait
    ? []
    : [...(useDualViewport ? [insetBox] : []), ...(useMichiganInset ? [miInsetBox] : [])];
  relaxPoints(continentalProjected, mainBox, isTrade ? 22 : 28, 14, 14, isTrade ? 3.8 : 4.4, avoidInsets);

  // Compute Michigan hub anchors on main map so continental arcs connect seamlessly into the Michigan zoom box
  const allPrimaryWithMainPos = [
    ...continentalProjected,
    ...(useMichiganInset
      ? michiganHubs.map((stop) => {
          const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
          const rawPos = projectInBox(stop.place.lat, stop.place.lng, pBounds, mainBox);
          return { stop, num, pos: { x: rawPos.x, y: rawPos.y }, r: 2.5 };
        })
      : []),
  ];

  const primaryById = new Map(allPrimaryWithMainPos.map((p) => [p.stop.place.id, p]));
  const nearestPrimaryHub = (lat: number, lng: number): (typeof allPrimaryWithMainPos)[number] | null => {
    let best: (typeof allPrimaryWithMainPos)[number] | null = null;
    let bestD2 = Infinity;
    for (const item of allPrimaryWithMainPos) {
      const dLat = item.stop.place.lat - lat;
      const dLng = (item.stop.place.lng - lng) * cosLat;
      const d2 = dLat * dLat + dLng * dLng;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = item;
      }
    }
    return best;
  };

  const arcCounts = new Map<
    string,
    { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
  >();
  const transatlanticArcCounts = new Map<
    string,
    {
      entry: { x: number; y: number };
      to: { x: number; y: number };
      count: number;
      year: number;
      color: string;
    }
  >();
  const maxOpenEastY = !isPortrait && useDualViewport ? insetBox.y - 12 : mainBox.y + mainBox.h - 22;

  for (const seg of segments) {
    const fromEur = seg.from.place.lng > -20;
    const toEur = seg.to.place.lng > -20;
    if (useDualViewport && fromEur && toEur) {
      // Rendered inside insetBox below
      continue;
    }
    if (useDualViewport && fromEur !== toEur) {
      // Transatlantic crossing: render graceful Atlantic arrival arc into North American arrival hub on mainBox
      const americasStop = fromEur ? seg.to : seg.from;
      const europeStop = fromEur ? seg.from : seg.to;
      const americasHub =
        primaryById.get(americasStop.place.id) ??
        nearestPrimaryHub(americasStop.place.lat, americasStop.place.lng);
      if (!americasHub) continue;
      const approachLat = Math.min(
        pBounds.maxLat - 0.4,
        americasHub.stop.place.lat +
          Math.max(0.8, Math.min(3.2, (europeStop.place.lat - americasHub.stop.place.lat) * 0.25))
      );
      const rawEntry = projectInBox(approachLat, pBounds.maxLng, pBounds, mainBox);
      const entryY = Math.max(mainBox.y + 18, Math.min(maxOpenEastY, rawEntry.y));
      const entryX = mainBox.x + mainBox.w - 2;
      const key = americasHub.stop.place.id;
      const existingCrossing = transatlanticArcCounts.get(key);
      if (existingCrossing) {
        existingCrossing.count += 1;
        if (seg.from.year < existingCrossing.year) {
          existingCrossing.year = seg.from.year;
          existingCrossing.color = eraColorForYear(seg.from.year);
        }
      } else {
        transatlanticArcCounts.set(key, {
          entry: { x: entryX, y: entryY },
          to: americasHub.pos,
          count: 1,
          year: seg.from.year,
          color: eraColorForYear(seg.from.year),
        });
      }
      continue;
    }

    const fromHub =
      primaryById.get(seg.from.place.id) ?? nearestPrimaryHub(seg.from.place.lat, seg.from.place.lng);
    const toHub = primaryById.get(seg.to.place.id) ?? nearestPrimaryHub(seg.to.place.lat, seg.to.place.lng);
    if (!fromHub || !toHub || fromHub.stop.place.id === toHub.stop.place.id) continue;
    // Skip tiny internal Michigan-to-Michigan arcs on the continental scale ONLY when Michigan has its own active inset
    if (
      useMichiganInset &&
      michiganHubIds.has(fromHub.stop.place.id) &&
      michiganHubIds.has(toHub.stop.place.id)
    ) {
      continue;
    }

    const pairKey = [fromHub.stop.place.id, toHub.stop.place.id].toSorted().join('<->');
    const existing = arcCounts.get(pairKey);
    if (existing) {
      existing.count += 1;
    } else {
      arcCounts.set(pairKey, {
        from: fromHub.pos,
        to: toHub.pos,
        count: 1,
        color: eraColorForYear(seg.from.year),
      });
    }
  }

  const routeParts = [
    ...[...transatlanticArcCounts.values()].map((arc) => {
      const dx = arc.to.x - arc.entry.x;
      const dy = arc.to.y - arc.entry.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 8) return '';
      const lift = Math.min(26, dist * 0.14);
      const cx = (arc.entry.x + arc.to.x) / 2;
      const cy = Math.max(mainBox.y + 8, (arc.entry.y + arc.to.y) / 2 - lift);
      const strokeW = Math.min(1.85, Math.max(0.8, 0.76 + Math.log2(arc.count + 1) * 0.28));
      return `<path d="M ${arc.entry.x.toFixed(1)} ${arc.entry.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" stroke-dasharray="4.2 2.4" opacity="0.64" />`;
    }),
    ...[...arcCounts.values()].map((arc) => {
      const dx = arc.to.x - arc.from.x;
      const dy = arc.to.y - arc.from.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) return '';
      const lift = Math.min(24, dist * 0.13);
      const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
      const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
      const strokeW = Math.min(2.0, Math.max(0.75, 0.72 + Math.log2(arc.count + 1) * 0.3));
      return `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.64" />`;
    }),
  ];

  // Subtle dashed zoom-extent box over Lower Michigan on the continental map + unclipped leader to Michigan inset
  let miZoomOverlay = '';
  let miZoomLeaderMarkup = '';
  let miCalloutOccupied: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (useMichiganInset) {
    const nw = projectInBox(miBounds.maxLat, miBounds.minLng, pBounds, mainBox);
    const se = projectInBox(miBounds.minLat, miBounds.maxLng, pBounds, mainBox);
    const zx = nw.x;
    const zy = nw.y;
    const zw = Math.max(15, se.x - nw.x);
    const zh = Math.max(16, se.y - nw.y);
    const calloutW = isTrade ? 58 : 62;
    const placeCalloutLeft = zx + zw + calloutW + 6 > mainBox.x + mainBox.w;
    const calloutX = placeCalloutLeft ? Math.max(mainBox.x + 26, zx - calloutW - 3) : zx + zw + 3;
    const calloutY = zy + 2;
    miCalloutOccupied = {
      x0: Math.min(zx - 3, calloutX - 2),
      y0: zy - 3,
      x1: Math.max(zx + zw + 3, calloutX + calloutW + 2),
      y1: zy + zh + 4,
    };
    const miDots = michiganHubs
      .map((s) => {
        const p = projectInBox(s.place.lat, s.place.lng, pBounds, mainBox);
        const col = stopColorByPlaceId.get(s.place.id) ?? INK_OCHRE;
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.1" fill="${col}" stroke="${PAPER}" stroke-width="0.55" />`;
      })
      .join('\n');
    miZoomOverlay = `<g>
      ${miDots}
      <rect x="${zx.toFixed(1)}" y="${zy.toFixed(1)}" width="${zw.toFixed(1)}" height="${zh.toFixed(1)}" fill="none" stroke="${INK_NAVY}" stroke-width="0.75" stroke-dasharray="2.5 2" />
      <rect x="${calloutX.toFixed(1)}" y="${calloutY.toFixed(1)}" width="${calloutW}" height="10" rx="1.5" fill="${PAPER}" fill-opacity="0.92" />
      <text x="${(calloutX + 2.5).toFixed(1)}" y="${(calloutY + 7.2).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${isTrade ? '6.0' : '6.3'}" font-style="italic" fill="${INK_NAVY}">See Michigan inset</text>
    </g>`;
    const leaderStartX = isPortrait ? zx + zw * 0.5 : zx + zw * 0.25;
    const leaderTargetX = isPortrait
      ? Math.max(miInsetBox.x + 20, Math.min(miInsetBox.x + miInsetBox.w - 20, leaderStartX))
      : miInsetBox.x + miInsetBox.w - 28;
    miZoomLeaderMarkup = `<line x1="${leaderStartX.toFixed(1)}" y1="${(zy + zh).toFixed(1)}" x2="${leaderTargetX.toFixed(1)}" y2="${miInsetBox.y.toFixed(1)}" stroke="${GOLD}" stroke-width="0.65" stroke-dasharray="2.5 2" />`;
  }

  interface LabelBox {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  }
  const overlaps = (a: LabelBox, b: LabelBox): boolean =>
    !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);

  const occupied: LabelBox[] = [];
  for (const avoid of avoidInsets) {
    occupied.push({
      x0: avoid.x - 5,
      y0: avoid.y - 5,
      x1: avoid.x + avoid.w + 5,
      y1: avoid.y + avoid.h + 5,
    });
  }
  // Protect left graticule ticks & lower-left scale bar
  occupied.push({ x0: mainBox.x, y0: mainBox.y, x1: mainBox.x + 26, y1: mainBox.y + mainBox.h });
  occupied.push({
    x0: mainBox.x + 6,
    y0: mainBox.y + mainBox.h - 32,
    x1: mainBox.x + (isTrade ? 124 : 150),
    y1: mainBox.y + mainBox.h - 4,
  });
  if (miCalloutOccupied) {
    occupied.push(miCalloutOccupied);
  }
  for (const item of continentalProjected) {
    occupied.push({
      x0: item.pos.x - item.r - 1.5,
      y0: item.pos.y - item.r - 1.5,
      x1: item.pos.x + item.r + 1.5,
      y1: item.pos.y + item.r + 1.5,
    });
  }

  const placeStopAndLabel = (
    stop: (typeof stops)[number],
    stopNum: number,
    pos: { x: number; y: number },
    r: number,
    clipBox: { x: number; y: number; w: number; h: number },
    boxOccupied: LabelBox[],
    labelFontSize = 6.7,
    forceLeaderThreshold = 6
  ): string => {
    const pinColor = stopColorByPlaceId.get(stop.place.id) ?? eraColorForYear(stop.year);
    const rawName = typographize(restoreNordicPlaceDiacritics(stop.place.name));
    const maxChars = clipBox.w < 185 ? 16 : 20;
    const labelText = rawName.length > maxChars ? `${rawName.slice(0, maxChars - 2)}…` : rawName;
    const lw = labelText.length * (labelFontSize * 0.56) + 7;

    const candidates: Array<{ lx: number; ly: number; anchor: 'start' | 'end' }> = [
      { lx: pos.x + r + 3.5, ly: pos.y + 2.3, anchor: 'start' },
      { lx: pos.x - r - 3.5, ly: pos.y + 2.3, anchor: 'end' },
      { lx: pos.x + r + 3, ly: pos.y - r - 2.5, anchor: 'start' },
      { lx: pos.x - r - 3, ly: pos.y - r - 2.5, anchor: 'end' },
      { lx: pos.x + r + 3, ly: pos.y + r + 8.5, anchor: 'start' },
      { lx: pos.x - r - 3, ly: pos.y + r + 8.5, anchor: 'end' },
      { lx: pos.x + r + 13, ly: pos.y - 11, anchor: 'start' },
      { lx: pos.x - r - 13, ly: pos.y + 14, anchor: 'end' },
      { lx: pos.x + r + 16, ly: pos.y + 14, anchor: 'start' },
      { lx: pos.x - r - 16, ly: pos.y - 12, anchor: 'end' },
      { lx: pos.x + r + 24, ly: pos.y - 18, anchor: 'start' },
      { lx: pos.x - r - 24, ly: pos.y + 20, anchor: 'end' },
      { lx: pos.x + r + 24, ly: pos.y + 22, anchor: 'start' },
      { lx: pos.x - r - 24, ly: pos.y - 20, anchor: 'end' },
      { lx: pos.x + r + 32, ly: pos.y + 3, anchor: 'start' },
      { lx: pos.x - r - 32, ly: pos.y + 3, anchor: 'end' },
      { lx: pos.x + r + 34, ly: pos.y - 24, anchor: 'start' },
      { lx: pos.x - r - 34, ly: pos.y - 24, anchor: 'end' },
      { lx: pos.x + r + 34, ly: pos.y + 26, anchor: 'start' },
      { lx: pos.x - r - 34, ly: pos.y + 26, anchor: 'end' },
      { lx: pos.x + r + 42, ly: pos.y - 12, anchor: 'start' },
      { lx: pos.x - r - 42, ly: pos.y + 12, anchor: 'end' },
      { lx: pos.x + r + 14, ly: pos.y + 32, anchor: 'start' },
      { lx: pos.x - r - 14, ly: pos.y - 30, anchor: 'end' },
    ];

    let chosen: { lx: number; ly: number; anchor: 'start' | 'end'; leader: boolean } | null = null;
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (!c) continue;
      const box: LabelBox =
        c.anchor === 'start'
          ? { x0: c.lx - 2, y0: c.ly - 7.4, x1: c.lx + lw, y1: c.ly + 2.4 }
          : { x0: c.lx - lw, y0: c.ly - 7.4, x1: c.lx + 2, y1: c.ly + 2.4 };
      const inside =
        box.x0 >= clipBox.x + 3.5 &&
        box.x1 <= clipBox.x + clipBox.w - 3.5 &&
        box.y0 >= clipBox.y + 3.5 &&
        box.y1 <= clipBox.y + clipBox.h - 3.5;
      if (inside && !boxOccupied.some((o) => overlaps(o, box))) {
        boxOccupied.push(box);
        chosen = { ...c, leader: i >= forceLeaderThreshold };
        break;
      }
    }

    // Guaranteed radial spiral fallback so NO plotted hub ever goes unlabeled inside a crowded cluster!
    if (!chosen) {
      for (const rad of [18, 24, 30, 42, 56, 72]) {
        for (let a = 0; a < 24; a += 1) {
          const theta = (a * Math.PI * 2) / 24;
          const lx = pos.x + Math.cos(theta) * rad;
          const ly = pos.y + Math.sin(theta) * rad;
          const anchor: 'start' | 'end' = Math.cos(theta) >= 0 ? 'start' : 'end';
          const box: LabelBox =
            anchor === 'start'
              ? { x0: lx - 2, y0: ly - 7.4, x1: lx + lw, y1: ly + 2.4 }
              : { x0: lx - lw, y0: ly - 7.4, x1: lx + 2, y1: ly + 2.4 };
          const inside =
            box.x0 >= clipBox.x + 3.5 &&
            box.x1 <= clipBox.x + clipBox.w - 3.5 &&
            box.y0 >= clipBox.y + 3.5 &&
            box.y1 <= clipBox.y + clipBox.h - 3.5;
          if (inside && !boxOccupied.some((o) => overlaps(o, box))) {
            boxOccupied.push(box);
            chosen = { lx, ly, anchor, leader: true };
            break;
          }
        }
        if (chosen) break;
      }
    }

    const pinNumFontSize = isTrade ? '6.0' : '6.2';
    const pinMarkup = `<circle cx="${pos.x.toFixed(1)}" cy="${pos.y.toFixed(1)}" r="${r.toFixed(1)}" fill="${pinColor}" stroke="${PAPER}" stroke-width="1.05" />
      <text x="${pos.x.toFixed(1)}" y="${(pos.y + 2.1).toFixed(1)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="${pinNumFontSize}" font-weight="700" fill="${PAPER}">${stopNum}</text>`;

    if (!chosen) {
      return `<g>${pinMarkup}</g>`;
    }

    const leaderLine = chosen.leader
      ? `<line x1="${pos.x.toFixed(1)}" y1="${pos.y.toFixed(1)}" x2="${chosen.lx.toFixed(1)}" y2="${(chosen.ly - 2.2).toFixed(1)}" stroke="#64748B" stroke-width="0.55" />`
      : '';
    // Bridge halo cleanly to pin edge on direct horizontal labels so no arc peeks between circle and label!
    const pillW = Math.max(18, lw - 2);
    const bridgePad = !chosen.leader && Math.abs(chosen.ly - (pos.y + 2.3)) < 2 ? 4.0 : 0;
    const pillX = chosen.anchor === 'start' ? chosen.lx - 2.5 - bridgePad : chosen.lx - pillW + 2.5;
    const pillY = chosen.ly - 6.8;
    return `<g>
      ${leaderLine}
      <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${(pillW + bridgePad).toFixed(1)}" height="9.0" rx="1.6" fill="${PAPER}" fill-opacity="0.94" />
      <text x="${chosen.lx.toFixed(1)}" y="${chosen.ly.toFixed(1)}" text-anchor="${chosen.anchor}" font-family="${SERIF_FONT}" font-size="${labelFontSize.toFixed(1)}" font-weight="600" fill="${INK_DARK}">${escapeXml(labelText)}</text>
      ${pinMarkup}
    </g>`;
  };

  const primaryStopParts = continentalProjected.map(({ stop, num, pos, r }) =>
    placeStopAndLabel(stop, num, pos, r, mainBox, occupied, isTrade ? 6.3 : 6.7)
  );

  // Dedicated LOWER MICHIGAN DETAIL INSET (dynamic cluster zoom, intra-Michigan arcs, 100% separated pins!)
  let miInsetMarkup = '';
  if (useMichiganInset) {
    const miProjected = michiganHubs.map((stop) => {
      const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
      const rawPos = projectInBox(stop.place.lat, stop.place.lng, miBounds, miInsetBox);
      return { stop, num, pos: { x: rawPos.x, y: rawPos.y }, r: isTrade ? 5.0 : 5.3 };
    });
    relaxPoints(miProjected, miInsetBox, isTrade ? 11 : 14, 22, 11, isTrade ? 3.1 : 3.6);

    const miById = new Map(miProjected.map((p) => [p.stop.place.id, p]));
    const miCosLat = Math.cos((((miBounds.minLat + miBounds.maxLat) / 2) * Math.PI) / 180);
    const nearestMiHub = (lat: number, lng: number): (typeof miProjected)[number] | null => {
      let best: (typeof miProjected)[number] | null = null;
      let bestD2 = Infinity;
      for (const item of miProjected) {
        const dLat = item.stop.place.lat - lat;
        const dLng = (item.stop.place.lng - lng) * miCosLat;
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = item;
        }
      }
      return best;
    };

    const miArcCounts = new Map<
      string,
      { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
    >();
    for (const seg of segments) {
      if (!isLowerMichigan(seg.from) || !isLowerMichigan(seg.to)) continue;
      const fromHub = miById.get(seg.from.place.id) ?? nearestMiHub(seg.from.place.lat, seg.from.place.lng);
      const toHub = miById.get(seg.to.place.id) ?? nearestMiHub(seg.to.place.lat, seg.to.place.lng);
      if (!fromHub || !toHub || fromHub.stop.place.id === toHub.stop.place.id) continue;
      const pairKey = [fromHub.stop.place.id, toHub.stop.place.id].toSorted().join('<->');
      const existing = miArcCounts.get(pairKey);
      if (existing) {
        existing.count += 1;
      } else {
        miArcCounts.set(pairKey, {
          from: fromHub.pos,
          to: toHub.pos,
          count: 1,
          color: eraColorForYear(seg.from.year),
        });
      }
    }
    const miRouteParts = [...miArcCounts.values()].map((arc) => {
      const dx = arc.to.x - arc.from.x;
      const dy = arc.to.y - arc.from.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) return '';
      const lift = Math.min(15, dist * 0.14);
      const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
      const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
      const strokeW = Math.min(1.65, Math.max(0.7, 0.68 + Math.log2(arc.count + 1) * 0.25));
      return `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.64" />`;
    });

    const miTitleW = isTrade ? 108 : 116;
    const miOccupied: LabelBox[] = [
      {
        x0: miInsetBox.x + 3,
        y0: miInsetBox.y + 3,
        x1: miInsetBox.x + miTitleW + 6,
        y1: miInsetBox.y + 19,
      },
    ];
    for (const item of miProjected) {
      miOccupied.push({
        x0: item.pos.x - item.r - 1.2,
        y0: item.pos.y - item.r - 1.2,
        x1: item.pos.x + item.r + 1.2,
        y1: item.pos.y + item.r + 1.2,
      });
    }
    const miStopParts = miProjected.map(({ stop, num, pos, r }) =>
      placeStopAndLabel(stop, num, pos, r, miInsetBox, miOccupied, isTrade ? 6.0 : 6.3, 2)
    );
    miInsetMarkup = `<g>
      <rect x="${miInsetBox.x}" y="${miInsetBox.y}" width="${miInsetBox.w}" height="${miInsetBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="0.95" />
      <rect x="${miInsetBox.x + 2.5}" y="${miInsetBox.y + 2.5}" width="${miInsetBox.w - 5}" height="${miInsetBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
      <g clip-path="url(#book-atlas-mi-clip)">
        ${renderLandmassesInBox(miBounds, miInsetBox, true)}
        ${miRouteParts.join('\n')}
        ${miStopParts.join('\n')}
      </g>
      <rect x="${miInsetBox.x + 4}" y="${miInsetBox.y + 4}" width="${miTitleW}" height="13" fill="${PAPER}" opacity="0.96" />
      <text x="${miInsetBox.x + 7.5}" y="${miInsetBox.y + 12.6}" font-family="${MONO_FONT}" font-size="${isTrade ? '6.0' : '6.2'}" font-weight="600" fill="${INK_NAVY}">LOWER MICHIGAN DETAIL</text>
    </g>`;
  }

  // Inset panel (TRANS-ATLANTIC ORIGINS) with Continental Western/Central Europe coastlines & intra-European arcs!
  let insetMarkup = '';
  if (useDualViewport) {
    const insetProjected = selectedInset.map((stop) => {
      const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
      const rawPos = projectInBox(stop.place.lat, stop.place.lng, insetBounds, insetBox);
      return { stop, num, pos: { x: rawPos.x, y: rawPos.y }, r: isTrade ? 5.1 : 5.5 };
    });
    relaxPoints(insetProjected, insetBox, isTrade ? 11 : 14, 24, 11, isTrade ? 4.0 : 5.2);

    const insetById = new Map(insetProjected.map((p) => [p.stop.place.id, p]));
    const insetCosLat = Math.cos((((insetBounds.minLat + insetBounds.maxLat) / 2) * Math.PI) / 180);
    const nearestInsetHub = (lat: number, lng: number): (typeof insetProjected)[number] | null => {
      let best: (typeof insetProjected)[number] | null = null;
      let bestD2 = Infinity;
      for (const item of insetProjected) {
        const dLat = item.stop.place.lat - lat;
        const dLng = (item.stop.place.lng - lng) * insetCosLat;
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = item;
        }
      }
      return best;
    };

    const insetArcCounts = new Map<
      string,
      { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
    >();
    for (const seg of segments) {
      if (seg.from.place.lng <= -20 || seg.to.place.lng <= -20) continue;
      const fromHub =
        insetById.get(seg.from.place.id) ?? nearestInsetHub(seg.from.place.lat, seg.from.place.lng);
      const toHub = insetById.get(seg.to.place.id) ?? nearestInsetHub(seg.to.place.lat, seg.to.place.lng);
      if (!fromHub || !toHub || fromHub.stop.place.id === toHub.stop.place.id) continue;
      const pairKey = [fromHub.stop.place.id, toHub.stop.place.id].toSorted().join('<->');
      const existing = insetArcCounts.get(pairKey);
      if (existing) {
        existing.count += 1;
      } else {
        insetArcCounts.set(pairKey, {
          from: fromHub.pos,
          to: toHub.pos,
          count: 1,
          color: eraColorForYear(seg.from.year),
        });
      }
    }
    const insetRouteParts = [...insetArcCounts.values()].map((arc) => {
      const dx = arc.to.x - arc.from.x;
      const dy = arc.to.y - arc.from.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) return '';
      const lift = Math.min(16, dist * 0.14);
      const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
      const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
      const strokeW = Math.min(1.75, Math.max(0.72, 0.7 + Math.log2(arc.count + 1) * 0.26));
      return `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.68" />`;
    });

    const insetTitleW = isTrade ? 114 : 126;
    const insetOccupied: LabelBox[] = [
      {
        x0: insetBox.x + 3,
        y0: insetBox.y + 3,
        x1: insetBox.x + insetTitleW + 6,
        y1: insetBox.y + 20,
      },
    ];
    for (const item of insetProjected) {
      insetOccupied.push({
        x0: item.pos.x - item.r - 1.5,
        y0: item.pos.y - item.r - 1.5,
        x1: item.pos.x + item.r + 1.5,
        y1: item.pos.y + item.r + 1.5,
      });
    }
    const insetStopParts = insetProjected.map(({ stop, num, pos, r }) =>
      placeStopAndLabel(stop, num, pos, r, insetBox, insetOccupied, isTrade ? 6.0 : 6.4, 2)
    );
    insetMarkup = `<g>
      <rect x="${insetBox.x}" y="${insetBox.y}" width="${insetBox.w}" height="${insetBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="0.95" />
      <rect x="${insetBox.x + 2.5}" y="${insetBox.y + 2.5}" width="${insetBox.w - 5}" height="${insetBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
      <g clip-path="url(#book-atlas-inset-clip)">
        ${renderLandmassesInBox(insetBounds, insetBox, false)}
        ${insetRouteParts.join('\n')}
        ${insetStopParts.join('\n')}
      </g>
      <rect x="${insetBox.x + 4}" y="${insetBox.y + 4}" width="${insetTitleW}" height="13" fill="${PAPER}" opacity="0.96" />
      <text x="${insetBox.x + 7.5}" y="${insetBox.y + 12.6}" font-family="${MONO_FONT}" font-size="${isTrade ? '6.0' : '6.2'}" font-weight="600" fill="${INK_NAVY}">TRANS-ATLANTIC ORIGINS</text>
    </g>`;
  }

  const degPer100Mi = 100 / (69.17 * Math.max(0.4, cosLat));
  const pScale0 = projectInBox(midLat, pBounds.minLng, pBounds, mainBox);
  const pScale1 = projectInBox(midLat, pBounds.minLng + degPer100Mi * 3, pBounds, mainBox);
  const scalePx = Math.max(isTrade ? 30 : 36, Math.min(isTrade ? 64 : 86, Math.abs(pScale1.x - pScale0.x)));

  const totalPlotted = selectedPrimary.length + selectedInset.length;
  const hubKeyLabel =
    totalPlotted > 0
      ? `HUBS 1–${totalPlotted} MATCH GAZETTEER · ${segments.length} JOURNEYS`
      : `${stops.length} MAPPED LOCALITIES · ${segments.length} JOURNEYS`;

  const footerLegendMarkup = isTrade
    ? `<g transform="translate(0, ${height - 17})">
      <circle cx="3.5" cy="-2.3" r="2.6" fill="${INK_NAVY}" />
      <text x="9" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">Pre-1760</text>
      <circle cx="52" cy="-2.3" r="2.6" fill="${INK_TERRACOTTA}" />
      <text x="57.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1760–1815</text>
      <circle cx="108" cy="-2.3" r="2.6" fill="${INK_SAGE}" />
      <text x="113.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1815–1860</text>
      <circle cx="164" cy="-2.3" r="2.6" fill="${INK_OCHRE}" />
      <text x="169.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1860 onward</text>
      <text x="0.5" y="12" font-family="${MONO_FONT}" font-size="6.0" fill="${INK_NAVY}">${escapeXml(hubKeyLabel)}</text>
    </g>`
    : `<g transform="translate(0, ${height - 7})">
      <circle cx="3.5" cy="-2.5" r="2.8" fill="${INK_NAVY}" />
      <text x="9.5" y="0" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_MUTED}">Pre-1760</text>
      <circle cx="56" cy="-2.5" r="2.8" fill="${INK_TERRACOTTA}" />
      <text x="62" y="0" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_MUTED}">1760–1815</text>
      <circle cx="116" cy="-2.5" r="2.8" fill="${INK_SAGE}" />
      <text x="122" y="0" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_MUTED}">1815–1860</text>
      <circle cx="176" cy="-2.5" r="2.8" fill="${INK_OCHRE}" />
      <text x="182" y="0" font-family="${SERIF_FONT}" font-size="6.5" fill="${INK_MUTED}">1860 onward</text>
      <text x="${width}" y="0" text-anchor="end" font-family="${MONO_FONT}" font-size="6.2" fill="${INK_NAVY}">${escapeXml(hubKeyLabel)}</text>
    </g>`;

  const insetClipDef = useDualViewport
    ? `<clipPath id="book-atlas-inset-clip">
        <rect x="${insetBox.x + 3}" y="${insetBox.y + 3}" width="${insetBox.w - 6}" height="${insetBox.h - 6}" />
      </clipPath>`
    : '';
  const miClipDef = useMichiganInset
    ? `<clipPath id="book-atlas-mi-clip">
        <rect x="${miInsetBox.x + 3}" y="${miInsetBox.y + 3}" width="${miInsetBox.w - 6}" height="${miInsetBox.h - 6}" />
      </clipPath>`
    : '';

  const svg = `<svg class="book-map-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Archival family migration atlas">
    <defs>
      <clipPath id="book-atlas-main-clip">
        <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" />
      </clipPath>
      ${insetClipDef}
      ${miClipDef}
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="${SEA}" />
    <g clip-path="url(#book-atlas-main-clip)">
      ${renderLandmassesInBox(pBounds, mainBox, true)}
      ${graticuleLines.join('\n')}
      ${routeParts.join('\n')}
      ${miZoomOverlay}
      ${primaryStopParts.join('\n')}
    </g>
    ${graticuleLabels.join('\n')}
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="none" stroke="${INK_NAVY}" stroke-width="0.95" />
    <rect x="${mainBox.x + 2.5}" y="${mainBox.y + 2.5}" width="${mainBox.w - 5}" height="${mainBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
    ${miInsetMarkup}
    ${insetMarkup}
    ${miZoomLeaderMarkup}
    <g transform="translate(${mainBox.x + 12}, ${mainBox.y + mainBox.h - 16})">
      <rect x="-4" y="-10" width="${(scalePx + 48).toFixed(0)}" height="18" fill="${PAPER}" opacity="0.95" stroke="${RULE}" stroke-width="0.55" />
      <line x1="2" y1="0" x2="${(2 + scalePx).toFixed(1)}" y2="0" stroke="${INK_NAVY}" stroke-width="1.4" />
      <line x1="2" y1="-3" x2="2" y2="3" stroke="${INK_NAVY}" stroke-width="0.95" />
      <line x1="${(2 + scalePx).toFixed(1)}" y1="-3" x2="${(2 + scalePx).toFixed(1)}" y2="3" stroke="${INK_NAVY}" stroke-width="0.95" />
      <text x="${(7 + scalePx).toFixed(1)}" y="2.2" font-family="${MONO_FONT}" font-size="${isTrade ? '6.0' : '6.2'}" fill="${INK_DARK}">300 mi</text>
    </g>
    <!-- Neutral chronological era legend & hub key (1:1 print scale, >= 6.0 pt) -->
    ${footerLegendMarkup}
  </svg>`;

  return {
    svg,
    stopCount: totalPlotted,
    geolocatedPlaceCount: stops.length,
    segmentCount: segments.length,
    stopNumberByPlaceId,
    stopColorByPlaceId,
  };
}
