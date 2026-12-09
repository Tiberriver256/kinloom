import { escapeXml, type KinloomSiteConfig, type Person } from '@kinloom/core';
import { buildBranchLegend, extractEdtfYear } from './bookDataModel.js';
import { cleanPersonDisplayName, restoreNordicPlaceDiacritics, typographize } from './bookFormatting.js';
import type { BookTrimPresetId } from './types.js';

const SERIF_FONT = "'Caladea', serif";
const MONO_FONT = "'DejaVu Sans Mono', monospace";

const INK_NAVY = '#1B2A4A';
const INK_DARK = '#162133';
const INK_MUTED = '#5A5349';
const GOLD = '#B08D57';
const PAPER = '#FCF9F2';
const RULE = '#D5CCB9';

export interface BookTimelineSvgOptions {
  readonly trimPreset?: BookTrimPresetId | undefined;
}

export interface BookTimelineProfile {
  readonly width: number;
  readonly height: number;
  readonly axisTop: number;
  readonly lanesTop: number;
  readonly lanesBottom: number;
  readonly maxTracks: number;
  readonly maxRowHeight: number;
  readonly sparkTop: number;
  readonly sparkBottom: number;
}

const BOOK_TIMELINE_PROFILES: Readonly<Record<BookTrimPresetId, BookTimelineProfile>> = {
  'quarto-8.5x11': {
    width: 500,
    height: 308,
    axisTop: 28,
    lanesTop: 44,
    lanesBottom: 254,
    maxTracks: 19,
    maxRowHeight: 14.5,
    sparkTop: 266,
    sparkBottom: 298,
  },
  'trade-6x9': {
    width: 330,
    height: 224,
    axisTop: 34,
    lanesTop: 48,
    lanesBottom: 176,
    maxTracks: 12,
    maxRowHeight: 12.8,
    sparkTop: 186,
    sparkBottom: 214,
  },
  'us-letter-landscape': {
    width: 668,
    height: 238,
    axisTop: 28,
    lanesTop: 44,
    lanesBottom: 186,
    maxTracks: 12,
    maxRowHeight: 12.2,
    sparkTop: 196,
    sparkBottom: 228,
  },
  'a4-landscape': {
    width: 718,
    height: 220,
    axisTop: 28,
    lanesTop: 44,
    lanesBottom: 168,
    maxTracks: 12,
    maxRowHeight: 11.8,
    sparkTop: 178,
    sparkBottom: 210,
  },
  'photo-10x8-landscape': {
    width: 598,
    height: 200,
    axisTop: 28,
    lanesTop: 44,
    lanesBottom: 150,
    maxTracks: 10,
    maxRowHeight: 11.5,
    sparkTop: 160,
    sparkBottom: 190,
  },
  'small-9x7-landscape': {
    width: 526,
    height: 184,
    axisTop: 26,
    lanesTop: 40,
    lanesBottom: 140,
    maxTracks: 10,
    maxRowHeight: 11.0,
    sparkTop: 150,
    sparkBottom: 176,
  },
};

/**
 * Resolves the trim-adaptive milestone sample count for the Family Overview & Synoptic Timeline page
 * so every trim renders a complete rectangular milestone grid at ~75–84% page fill with zero overflow.
 */
export function resolveOverviewMilestoneCount(trimPreset?: BookTrimPresetId): number {
  switch (trimPreset) {
    case 'quarto-8.5x11':
      return 12;
    case 'trade-6x9':
      return 8;
    case 'small-9x7-landscape':
      return 6;
    default:
      return 9;
  }
}

/**
 * Formats a lineage branch label for timeline legends by stripping parenthetical year spans
 * cleanly (e.g. "Lincoln Line (1622–1985)" -> "Lincoln Line") and truncating on word boundaries.
 */
function formatTimelineBranchLegendLabel(rawLabel: string, maxChars = 18): string {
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

function truncateLabelToWidth(label: string, maxChars: number): string {
  if (label.length <= maxChars) {
    return label;
  }
  const safeMax = Math.max(8, maxChars - 1);
  const cut = label.slice(0, safeMax);
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(safeMax * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s(]+$/, '')}…`;
}

/**
 * Renders a Tufte / Priestley-inspired Synoptic Lifespan & Demographic Concurrency SVG
 * at native 1:1 print-point `viewBox` dimensions for the requested book trim preset:
 * - Flush to page grid margins (no inset black bounding box)
 * - Native 1:1 point scale across all 6 trim presets so strokes stay >= 0.55pt and glyphs >= 6.2pt
 * - All labels placed cleanly in dark ink outside bars with optical lane centering (`lanesStart`)
 */
export function renderBookTimelineSvg(
  people: readonly Person[],
  siteConfig?: KinloomSiteConfig,
  options?: BookTimelineSvgOptions
): string {
  const trimPreset: BookTrimPresetId = options?.trimPreset ?? 'us-letter-landscape';
  const profile = BOOK_TIMELINE_PROFILES[trimPreset];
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

  const { width, height, axisTop, lanesTop, lanesBottom, maxTracks, maxRowHeight, sparkTop, sparkBottom } =
    profile;
  const isNarrowCanvas = width <= 380;
  const plotLeft = 6;
  const plotRight = width - 6;
  const plotW = plotRight - plotLeft;

  const xOf = (year: number): number => plotLeft + ((year - minYear) / span) * plotW;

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
    const rawDisplayLabel = item.openEnd
      ? `${item.name} (b. ${item.start})`
      : isMononym
        ? `${item.name} (${item.start}–${item.end})`
        : (nameCounts.get(item.name) ?? 0) > 1
          ? `${item.name} (${item.start})`
          : item.name;

    const rawLabelW = rawDisplayLabel.length * 3.85 + 8;
    const rightRoom = plotRight - 4 - x2;
    const leftRoom = x1 - plotLeft;

    let displayLabel = rawDisplayLabel;
    let labelOnLeft = x2 + rawLabelW > plotRight - 4;
    if (rightRoom < rawLabelW && leftRoom < rawLabelW) {
      labelOnLeft = leftRoom > rightRoom;
      const availPt = Math.max(40, labelOnLeft ? leftRoom : rightRoom);
      const maxLabelChars = Math.max(10, Math.floor((availPt - 8) / 3.85));
      displayLabel = truncateLabelToWidth(rawDisplayLabel, maxLabelChars);
    }

    const labelW = displayLabel.length * 3.85 + 8;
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

  const lanesSpan = lanesBottom - lanesTop;
  const usedTracks = Math.max(1, Math.max(...placed.map((p) => p.track)) + 1);
  const rowH = Math.min(maxRowHeight, lanesSpan / usedTracks);
  const usedH = usedTracks * rowH;
  const lanesStart = lanesTop + Math.max(0, Math.round((lanesSpan - usedH) * 0.42));

  const gridParts: string[] = [];
  const step = isNarrowCanvas ? (span > 175 ? 50 : 25) : span > 260 ? 50 : 25;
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
    const mHaloX = Math.max(plotLeft, crowdedRight ? labelX - mHaloW + 1.5 : labelX - 1.5);
    return `<g>
      <line x1="${x.toFixed(1)}" y1="${axisTop + 1}" x2="${x.toFixed(1)}" y2="${lanesBottom}" stroke="${GOLD}" stroke-width="0.6" stroke-dasharray="2 2.5" opacity="0.72" />
      <rect x="${mHaloX.toFixed(1)}" y="${(axisTop + 2.6).toFixed(1)}" width="${mHaloW.toFixed(1)}" height="8.4" rx="1.2" fill="${PAPER}" opacity="0.93" />
      <text x="${labelX.toFixed(1)}" y="${axisTop + 9.5}" text-anchor="${anchor}" font-family="${SERIF_FONT}" font-size="6.3" font-style="italic" fill="#7D6238">${escapeXml(m.label)}</text>
    </g>`;
  });

  const barParts = placed.map((item) => {
    const y = lanesStart + item.track * rowH + rowH * 0.5;
    const barH = 3.8;
    const labelX = item.labelOnLeft ? item.x1 - 4 : item.x2 + 4;
    const anchor = item.labelOnLeft ? 'end' : 'start';
    const haloW = item.labelText.length * 3.55 + 3;
    const haloX = Math.max(1, item.labelOnLeft ? labelX - haloW + 1 : labelX - 1.5);
    return `<g>
      ${
        item.openEnd
          ? `<rect x="${item.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${Math.max(8, (item.x2 - item.x1) * 0.62).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="0.82" /><line x1="${(item.x1 + Math.max(8, (item.x2 - item.x1) * 0.62) + 1).toFixed(1)}" y1="${y.toFixed(1)}" x2="${item.x2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${item.color}" stroke-width="1.6" stroke-dasharray="2.5 2" opacity="0.6" />`
          : `<rect x="${item.x1.toFixed(1)}" y="${(y - barH / 2).toFixed(1)}" width="${(item.x2 - item.x1).toFixed(1)}" height="${barH.toFixed(1)}" rx="1.4" fill="${item.color}" opacity="${item.approxStart || item.approxEnd ? '0.74' : '0.94'}" />`
      }
      <rect x="${haloX.toFixed(1)}" y="${(y - 4.6).toFixed(1)}" width="${haloW.toFixed(1)}" height="8.6" rx="1.2" fill="${PAPER}" opacity="0.93" />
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
  const concLabel = isNarrowCanvas
    ? `CONCURRENT LIVES (${dated.length} DATED · PEAK: ${peakCount} · ${placed.length} SHOWN)`
    : `CONCURRENT DOCUMENTED RELATIVES (ALL ${dated.length} DATED LIVES · PEAK: ${peakCount} · ${placed.length} REPRESENTATIVE BARS SHOWN)`;
  const concHaloW = Math.min(plotW - 4, concLabel.length * 3.74 + 5);

  const legendItems = branchLegend.slice(0, 4);
  const legendSpacing = isNarrowCanvas ? 77 : 84;
  const legendMaxChars = isNarrowCanvas ? 13 : 18;
  const legendStartX = Math.max(plotLeft, plotRight - legendItems.length * legendSpacing + 6);
  const legendY = isNarrowCanvas ? 11 : 9;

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
    <g transform="translate(${legendStartX.toFixed(1)}, ${legendY})">
      ${legendItems
        .map(
          (item, idx) =>
            `<rect x="${idx * legendSpacing}" y="-5.5" width="7" height="3.8" rx="1" fill="${item.color}" /><text x="${idx * legendSpacing + 10}" y="-1.8" font-family="${SERIF_FONT}" font-size="6.4" fill="${INK_MUTED}">${escapeXml(formatTimelineBranchLegendLabel(item.label, legendMaxChars))}</text>`
        )
        .join('')}
    </g>
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="#1A1D23" stroke-width="0.75" stroke-opacity="0.10" />
  </svg>`;
}
