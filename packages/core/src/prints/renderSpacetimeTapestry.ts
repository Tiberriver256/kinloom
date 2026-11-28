import type { Place } from '../schemas/entities.js';
import {
  computeCenturySpans,
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  type RectBox,
  rectsOverlap,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  shortName,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson, PrintPlaceBand } from './types.js';

interface BandSegmentItem {
  readonly personId: string;
  readonly person: PrintPerson;
  readonly segIndex: number;
  readonly isSig: boolean;
  readonly isHero: boolean;
  readonly hasPortrait: boolean;
  readonly dispName: string;
  readonly startYear: number;
  readonly endYear: number;
  readonly x1: number;
  readonly x2: number;
  readonly occLeft: number;
  readonly occRight: number;
  lane: number;
  y: number;
}

interface BandFrame extends PrintPlaceBand {
  readonly items: readonly BandSegmentItem[];
  readonly laneCount: number;
  readonly peopleCount: number;
  readonly yTop: number;
  readonly yBottom: number;
}

function buildDynamicCorridorMapSvg(
  archive: PreparedPrintArchive,
  mapBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
  bandFrames: readonly BandFrame[]
): { readonly mapSvg: string; readonly leadersSvg: string } {
  const { x: mx, y: my, w: mw, h: mh } = mapBox;
  const geoPlaces: Place[] = [...archive.placesById.values()].filter(
    (pl) => Number.isFinite(pl.lat) && Number.isFinite(pl.lng) && (pl.lat !== 0 || pl.lng !== 0)
  );

  if (geoPlaces.length === 0) {
    return {
      mapSvg: `
        <g>
          <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="#EFE8D7" stroke="#9C8D76" stroke-width="1.4" />
          <text x="${(mx + mw / 2).toFixed(1)}" y="${(my + mh / 2 - 8).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="#4B3E31">Geographic Corridor Atlas</text>
          <text x="${(mx + mw / 2).toFixed(1)}" y="${(my + mh / 2 + 18).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#6E5D4B">Add coordinates to places to plot migration arcs</text>
        </g>
      `,
      leadersSvg: '',
    };
  }

  const lats = geoPlaces.map((p) => p.lat);
  const lngs = geoPlaces.map((p) => p.lng);
  const rawLatMin = Math.min(...lats);
  const rawLatMax = Math.max(...lats);
  const rawLngMin = Math.min(...lngs);
  const rawLngMax = Math.max(...lngs);
  const padLat = Math.max(1.8, (rawLatMax - rawLatMin) * 0.18);
  const padLng = Math.max(2.4, (rawLngMax - rawLngMin) * 0.18);
  const latMin = rawLatMin - padLat;
  const latMax = rawLatMax + padLat;
  const lngMin = rawLngMin - padLng;
  const lngMax = rawLngMax + padLng;

  const proj = (lat: number, lng: number): readonly [number, number] => [
    mx + ((lng - lngMin) / Math.max(0.1, lngMax - lngMin)) * mw,
    my + ((latMax - lat) / Math.max(0.1, latMax - latMin)) * mh,
  ];

  // Graticule grid
  const graticule: string[] = [];
  for (let i = 1; i <= 5; i += 1) {
    const gy = my + (mh * i) / 6;
    const gx = mx + (mw * i) / 6;
    graticule.push(
      `<line x1="${mx}" y1="${gy.toFixed(1)}" x2="${mx + mw}" y2="${gy.toFixed(1)}" stroke="#C8C1B2" stroke-width="0.6" stroke-dasharray="2,4" opacity="0.65" />`,
      `<line x1="${gx.toFixed(1)}" y1="${my}" x2="${gx.toFixed(1)}" y2="${my + mh}" stroke="#C8C1B2" stroke-width="0.6" stroke-dasharray="2,4" opacity="0.65" />`
    );
  }

  // Dynamic migration arcs between sequential bands visited by people
  const bandById = new Map(bandFrames.map((bf) => [bf.id, bf]));
  const seenHops = new Set<string>();
  const hopsSvg: string[] = [];
  for (const tr of archive.trajectories.values()) {
    for (let i = 1; i < tr.segments.length; i += 1) {
      const prevSeg = tr.segments[i - 1];
      const curSeg = tr.segments[i];
      if (!prevSeg || !curSeg || prevSeg.bandId === curSeg.bandId) {
        continue;
      }
      const key = `${prevSeg.bandId}->${curSeg.bandId}`;
      if (seenHops.has(key)) {
        continue;
      }
      seenHops.add(key);
      const b1 = bandById.get(prevSeg.bandId);
      const b2 = bandById.get(curSeg.bandId);
      if (!b1?.centroid || !b2?.centroid) {
        continue;
      }
      const [x1, y1] = proj(b1.centroid.lat, b1.centroid.lng);
      const [x2, y2] = proj(b2.centroid.lat, b2.centroid.lng);
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 - 14;
      const isHero = tr.person.isFocal || tr.person.isFocalSpouse;
      hopsSvg.push(
        `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" fill="none" stroke="${isHero ? '#7F231B' : '#1B2A41'}" stroke-width="${isHero ? 2.4 : 1.4}" ${isHero ? '' : 'stroke-dasharray="3.5,2.5"'} opacity="${isHero ? 0.9 : 0.7}" />`
      );
    }
  }

  const pinsSvg = geoPlaces.slice(0, 60).map((pl) => {
    const [px, py] = proj(pl.lat, pl.lng);
    const isSpecific = pl.place_type !== 'country' && pl.place_type !== 'state';
    return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${isSpecific ? 3.2 : 2.2}" fill="${isSpecific ? '#9A5B1A' : '#584B3C'}" stroke="#FCF9F2" stroke-width="1" />`;
  });

  // Label each band centroid on the map
  const labelsSvg = bandFrames
    .filter(
      (bf): bf is BandFrame & { readonly centroid: { readonly lat: number; readonly lng: number } } =>
        bf.centroid !== null
    )
    .map((bf) => {
      const [px, py] = proj(bf.centroid.lat, bf.centroid.lng);
      const clampedX = Math.max(mx + 26, Math.min(mx + mw - 26, px));
      const clampedY = Math.max(my + 18, Math.min(my + mh - 14, py - 8));
      return `
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="4.4" fill="${bf.accent}" stroke="#FCF9F2" stroke-width="1.3" />
        <text x="${clampedX.toFixed(1)}" y="${clampedY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="9.5" font-weight="600" fill="#2A241E" stroke="#F8F3E8" stroke-width="2.4" paint-order="stroke">${esc(bf.roman)} · ${esc(shortName(bf.title, 12))}</text>
      `;
    })
    .join('\n');

  const leadersSvg = bandFrames
    .filter(
      (bf): bf is BandFrame & { readonly centroid: { readonly lat: number; readonly lng: number } } =>
        bf.centroid !== null
    )
    .map((bf) => {
      const [cx, cy] = proj(bf.centroid.lat, bf.centroid.lng);
      const targetX = mx + mw + 18;
      const targetY = (bf.yTop + bf.yBottom) / 2;
      const midX = mx + mw + 6;
      return `<path d="M${cx.toFixed(1)},${cy.toFixed(1)} C${(mx + mw + 4).toFixed(1)},${cy.toFixed(1)} ${midX.toFixed(1)},${targetY.toFixed(1)} ${targetX.toFixed(1)},${targetY.toFixed(1)}" fill="none" stroke="${bf.accent}" stroke-width="1.05" stroke-dasharray="3,3" opacity="0.48" />`;
    })
    .join('\n');

  return {
    mapSvg: `
      <g>
        <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="#EBF0F2" stroke="#9C8D76" stroke-width="1.4" />
        <clipPath id="p5MapClip"><rect x="${mx}" y="${my}" width="${mw}" height="${mh}" /></clipPath>
        <g clip-path="url(#p5MapClip)">
          <rect x="${mx + 6}" y="${my + 6}" width="${mw - 12}" height="${mh - 12}" rx="3" fill="#F4EDE0" stroke="#C8BBA4" stroke-width="0.9" />
          ${graticule.join('\n')}
          ${hopsSvg.join('\n')}
          ${pinsSvg.join('\n')}
          ${labelsSvg}
        </g>
        <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="none" stroke="#8C7B63" stroke-width="1.4" />
      </g>
    `,
    leadersSvg,
  };
}

export function renderSpacetimeTapestrySvg(archive: PreparedPrintArchive, physicalSizeLabel: string): string {
  const W = 4800;
  const H = 3000;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      dark: false,
      plateNumber: 'V',
      plateTitle: 'Space–Time Tapestry',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { yearMin, yearMax } = archive;
  const plotLeft = 740;
  const plotRight = 4660;
  const plotWidth = plotRight - plotLeft;
  const yearSpanNum = Math.max(10, yearMax - yearMin);
  const pxPerYear = plotWidth / yearSpanNum;
  const yearToX = (y: number): number => plotLeft + (y - yearMin) * pxPerYear;

  const hasFrieze = archive.placeFrieze.length > 0;
  const plotTop = 355;
  const plotBottom = hasFrieze ? 2345 : 2740;
  const totalPlotH = plotBottom - plotTop;

  // Choose signature segment (longest duration) for each person's primary label & portrait
  const signatureSegIndex = new Map<string, number>();
  for (const [pid, tr] of archive.trajectories.entries()) {
    let bestIdx = 0;
    let bestDur = -1;
    tr.segments.forEach((seg, idx) => {
      const dur = seg.endYear - seg.startYear;
      if (dur > bestDur) {
        bestDur = dur;
        bestIdx = idx;
      }
    });
    signatureSegIndex.set(pid, bestIdx);
  }

  const bandSegMap = new Map<string, BandSegmentItem[]>(archive.placeBands.map((b) => [b.id, []]));
  const bandUniquePeople = new Map<string, Set<string>>(
    archive.placeBands.map((b) => [b.id, new Set<string>()])
  );

  for (const [pid, tr] of archive.trajectories.entries()) {
    const p = tr.person;
    const sigIdx = signatureSegIndex.get(pid) as number;
    const dispName = shortName(p.fullName, 25);
    const hasPortrait = Boolean(p.portraitHref);
    const isHero = p.isFocal || p.isFocalSpouse;
    const estLabelW =
      dispName.length * 9.2 + p.lifespanLabel.length * 8.4 + 34 + (hasPortrait ? (isHero ? 56 : 44) : 0);

    tr.segments.forEach((seg, idx) => {
      const x1 = yearToX(seg.startYear);
      const x2 = Math.max(x1 + 14, yearToX(seg.endYear));
      const isSig = idx === sigIdx;
      const occLeft = x1 - (isSig && hasPortrait ? (isHero ? 26 : 20) : 8);
      const occRight = isSig ? Math.max(x2 + 12, x1 + estLabelW + 18) : x2 + 12;

      bandUniquePeople.get(seg.bandId)?.add(pid);
      bandSegMap.get(seg.bandId)?.push({
        personId: pid,
        person: p,
        segIndex: idx,
        isSig,
        isHero,
        hasPortrait,
        dispName,
        startYear: seg.startYear,
        endYear: seg.endYear,
        x1,
        x2,
        occLeft,
        occRight,
        lane: 0,
        y: plotTop,
      });
    });
  }

  const bandLayouts: Array<
    PrintPlaceBand & {
      readonly items: BandSegmentItem[];
      readonly laneCount: number;
      readonly peopleCount: number;
    }
  > = [];
  let totalLanes = 0;

  for (const b of archive.placeBands) {
    const items = bandSegMap.get(b.id) as BandSegmentItem[];
    items.sort((a, b2) => a.occLeft - b2.occLeft || a.occRight - b2.occRight);
    const laneEnds: number[] = [];
    for (const item of items) {
      let chosen = -1;
      for (let l = 0; l < laneEnds.length; l += 1) {
        if ((laneEnds[l] as number) + 34 <= item.occLeft) {
          chosen = l;
          break;
        }
      }
      if (chosen === -1) {
        chosen = laneEnds.length;
        laneEnds.push(item.occRight);
      } else {
        laneEnds[chosen] = item.occRight;
      }
      item.lane = chosen;
    }
    const laneCount = Math.max(3, laneEnds.length);
    totalLanes += laneCount;
    bandLayouts.push({
      ...b,
      items,
      laneCount,
      peopleCount: (bandUniquePeople.get(b.id) as Set<string>).size,
    });
  }

  const bandGap = 14;
  const usableH = totalPlotH - bandGap * Math.max(0, bandLayouts.length - 1);
  const laneStep = usableH / Math.max(1, totalLanes);

  let curY = plotTop;
  const bandFrames: BandFrame[] = [];
  const segCoordsByPerson = new Map<string, BandSegmentItem[]>();

  for (const bl of bandLayouts) {
    const bh = bl.laneCount * laneStep;
    bandFrames.push({ ...bl, yTop: curY, yBottom: curY + bh });
    for (const item of bl.items) {
      item.y = curY + (item.lane + 0.58) * laneStep;
      const list = segCoordsByPerson.get(item.personId) ?? [];
      list[item.segIndex] = item;
      segCoordsByPerson.set(item.personId, list);
    }
    curY += bh + bandGap;
  }

  const getPersonYAtYear = (pid: string, yr: number): number => {
    const segs = segCoordsByPerson.get(pid) as BandSegmentItem[];
    for (const s of segs) {
      if (yr >= s.startYear && yr <= s.endYear) {
        return s.y;
      }
    }
    let best = segs[0] as BandSegmentItem;
    let bestDist = Infinity;
    for (const s of segs) {
      const dist = Math.min(Math.abs(yr - s.startYear), Math.abs(yr - s.endYear));
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    return best.y;
  };

  const centurySvg = computeCenturySpans(yearMin, yearMax)
    .map((c) => {
      const x1 = yearToX(c.start);
      const x2 = yearToX(c.end);
      const mx = (x1 + x2) / 2;
      return `
        <line x1="${x1.toFixed(1)}" y1="242" x2="${x1.toFixed(1)}" y2="274" stroke="#B7A78E" stroke-width="1.2" />
        <text x="${mx.toFixed(1)}" y="264" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="16" font-weight="600" fill="#463A2E" letter-spacing="3.2">${esc(c.label)}</text>
      `;
    })
    .join('\n');

  const gridStep = yearSpanNum > 280 ? 10 : yearSpanNum > 100 ? 10 : 5;
  const gridLines: string[] = [];
  for (let yr = yearMin; yr <= yearMax; yr += gridStep) {
    const x = yearToX(yr);
    const isCentury = yr % 100 === 0;
    const isHalf = yr % 50 === 0;
    gridLines.push(`
      <line x1="${x.toFixed(1)}" y1="${isCentury ? 274 : 332}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isCentury ? '#B7A78E' : isHalf ? '#CEC2AC' : '#DFD5C3'}" stroke-width="${isCentury ? 1.4 : isHalf ? 1.0 : 0.7}" stroke-dasharray="${isCentury ? '' : '3,4'}" />
      <text x="${x.toFixed(1)}" y="328" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isHalf ? 14 : 12}" font-weight="${isHalf ? '600' : '400'}" fill="${isHalf ? '#3A3026' : '#7D6E5C'}">${yr}</text>
    `);
  }

  const bandBgSvg = bandFrames
    .map((bf) => {
      const midY = (bf.yTop + bf.yBottom) / 2;
      return `
        <rect x="${plotLeft}" y="${bf.yTop.toFixed(1)}" width="${plotWidth}" height="${(bf.yBottom - bf.yTop).toFixed(1)}" fill="${bf.tint}" opacity="0.72" />
        <line x1="${plotLeft}" y1="${bf.yTop.toFixed(1)}" x2="${plotRight}" y2="${bf.yTop.toFixed(1)}" stroke="#CFC3AE" stroke-width="1.1" />
        <line x1="${plotLeft}" y1="${bf.yBottom.toFixed(1)}" x2="${plotRight}" y2="${bf.yBottom.toFixed(1)}" stroke="#CFC3AE" stroke-width="1.1" />
        <g>
          <rect x="448" y="${bf.yTop.toFixed(1)}" width="276" height="${(bf.yBottom - bf.yTop).toFixed(1)}" rx="3" fill="#FAF6EC" stroke="#C8BBA4" stroke-width="1.2" />
          <rect x="448" y="${bf.yTop.toFixed(1)}" width="6" height="${(bf.yBottom - bf.yTop).toFixed(1)}" rx="2" fill="${bf.accent}" />
          <text x="464" y="${(midY - 18).toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="${bf.accent}" letter-spacing="1.6">BAND ${esc(bf.roman)} · ${bf.peopleCount} ${bf.peopleCount === 1 ? 'LIFE' : 'LIVES'}</text>
          <text x="464" y="${(midY + 4).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="#1E2530" letter-spacing="0.3">${esc(shortName(bf.title, 20))}</text>
          <text x="464" y="${(midY + 24).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="#635547">${esc(shortName(bf.subtitle, 28))}</text>
        </g>
      `;
    })
    .join('\n');

  // Kinship stitches & marriage clasps
  const kinshipSvg: string[] = [];
  for (const child of archive.people) {
    if (child.parents.length === 0 || child.birthYear === null) {
      continue;
    }
    const cx = yearToX(child.birthYear);
    const cy = getPersonYAtYear(child.id, child.birthYear);
    let bestParent: { readonly pid: string; readonly py: number } | null = null;
    let bestDy = Infinity;
    for (const pid of child.parents) {
      const py = getPersonYAtYear(pid, child.birthYear);
      const dy = Math.abs(py - cy);
      if (dy < bestDy) {
        bestDy = dy;
        bestParent = { pid, py };
      }
    }
    if (bestParent && bestDy > 6) {
      const pObj = archive.byId.get(bestParent.pid) as PrintPerson;
      const col = (
        archive.branchByKey.get(pObj.branchKey) as NonNullable<ReturnType<typeof archive.branchByKey.get>>
      ).soft;
      kinshipSvg.push(
        `<line x1="${cx.toFixed(1)}" y1="${bestParent.py.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${col}" stroke-width="1.05" stroke-dasharray="2.5,3.5" opacity="0.42" />`
      );
    }
  }

  for (const me of archive.marriageEvents) {
    const [aId, bId] = me.pair;
    const x = yearToX(me.year);
    const y1 = getPersonYAtYear(aId, me.year);
    const y2 = getPersonYAtYear(bId, me.year);
    const midY = (y1 + y2) / 2;
    const isHero =
      (archive.byId.get(aId)?.isFocal || archive.byId.get(aId)?.isFocalSpouse) &&
      (archive.byId.get(bId)?.isFocal || archive.byId.get(bId)?.isFocalSpouse);
    kinshipSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isHero ? '#9A5B1A' : '#B58952'}" stroke-width="${isHero ? 2.2 : 1.25}" opacity="${isHero ? 0.85 : 0.55}" />
      <polygon points="${x.toFixed(1)},${(midY - 5.5).toFixed(1)} ${(x + 4.5).toFixed(1)},${midY.toFixed(1)} ${x.toFixed(1)},${(midY + 5.5).toFixed(1)} ${(x - 4.5).toFixed(1)},${midY.toFixed(1)}" fill="#D89C56" stroke="#7A4612" stroke-width="1" />
    `);
  }

  // First pass: portrait cameos
  interface PortraitBox extends RectBox {
    readonly personId: string;
    readonly cx: number;
    readonly cy: number;
    readonly pr: number;
  }
  const portraitRects: PortraitBox[] = [];
  const portraitInfoByPerson = new Map<string, PortraitBox>();
  for (const p of archive.people) {
    if (!p.portraitHref) {
      continue;
    }
    const segs = segCoordsByPerson.get(p.id) as BandSegmentItem[];
    const sig = segs.find((s) => s.isSig) ?? (segs[0] as BandSegmentItem);
    const isHero = p.isFocal || p.isFocalSpouse;
    const pr = isHero ? 20 : 15;
    const cx = sig.x1 + pr + 5;
    const cy = sig.y;
    const rect: PortraitBox = {
      personId: p.id,
      left: cx - pr - 5,
      right: cx + pr + 5,
      top: cy - pr - 5,
      bottom: cy + pr + 5,
      cx,
      cy,
      pr,
    };
    portraitRects.push(rect);
    portraitInfoByPerson.set(p.id, rect);
  }

  // Second pass: trajectories + collision-checked labels
  const occupiedLabelRects: RectBox[] = [...portraitRects];
  const trajectoryPathsSvg: string[] = [];
  const personLabelsSvg: string[] = [];
  const portraitClipDefs: string[] = [];

  for (const p of archive.people) {
    const segs = segCoordsByPerson.get(p.id) as BandSegmentItem[];
    const bc = archive.branchByKey.get(p.branchKey) as NonNullable<
      ReturnType<typeof archive.branchByKey.get>
    >;

    let d = '';
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i] as BandSegmentItem;
      const hasPrev = i > 0;
      const hasNext = i < segs.length - 1;
      const curvePad = 14;
      const sx1 = hasPrev ? Math.min(s.x2, s.x1 + curvePad) : s.x1;
      const sx2 = hasNext ? Math.max(sx1, s.x2 - curvePad) : s.x2;
      if (i === 0) {
        d += `M${sx1.toFixed(1)},${s.y.toFixed(1)} L${sx2.toFixed(1)},${s.y.toFixed(1)}`;
      } else {
        const prev = segs[i - 1] as BandSegmentItem;
        const px2 = Math.max(prev.x1, prev.x2 - curvePad);
        const mx = (px2 + sx1) / 2;
        d += ` C${mx.toFixed(1)},${prev.y.toFixed(1)} ${mx.toFixed(1)},${s.y.toFixed(1)} ${sx1.toFixed(1)},${s.y.toFixed(1)} L${sx2.toFixed(1)},${s.y.toFixed(1)}`;
      }
    }

    if (p.isFocal) {
      trajectoryPathsSvg.push(`
        <path d="${d}" fill="none" stroke="#D89C56" stroke-width="11" stroke-linecap="round" opacity="0.22" />
        <path d="${d}" fill="none" stroke="#1B2A41" stroke-width="6.2" stroke-linecap="round" />
        <path d="${d}" fill="none" stroke="#E2B26B" stroke-width="2.1" stroke-linecap="round" />
      `);
    } else if (p.isFocalSpouse) {
      trajectoryPathsSvg.push(`
        <path d="${d}" fill="none" stroke="#D89C56" stroke-width="8.5" stroke-linecap="round" opacity="0.20" />
        <path d="${d}" fill="none" stroke="#7A4612" stroke-width="4.8" stroke-linecap="round" />
        <path d="${d}" fill="none" stroke="#E5B97A" stroke-width="1.6" stroke-linecap="round" />
      `);
    } else {
      const sw = p.isDirectLine ? 3.2 : 2.1;
      trajectoryPathsSvg.push(
        `<path d="${d}" fill="none" stroke="${bc.main}" stroke-width="${sw}" stroke-linecap="round" opacity="${p.isDirectLine ? 0.9 : 0.72}" />`
      );
    }

    const firstS = segs[0] as BandSegmentItem;
    const lastS = segs[segs.length - 1] as BandSegmentItem;
    trajectoryPathsSvg.push(`
        <circle cx="${firstS.x1.toFixed(1)}" cy="${firstS.y.toFixed(1)}" r="${p.isFocal ? 5.5 : p.isDirectLine ? 3.8 : 3.0}" fill="#FCF9F2" stroke="${bc.main}" stroke-width="${p.isFocal ? 2.4 : 1.6}" />
        <line x1="${lastS.x2.toFixed(1)}" y1="${(lastS.y - (p.isFocal ? 8 : 5)).toFixed(1)}" x2="${lastS.x2.toFixed(1)}" y2="${(lastS.y + (p.isFocal ? 8 : 5)).toFixed(1)}" stroke="${bc.main}" stroke-width="${p.isFocal ? 2.4 : 1.5}" />
      `);

    const sig = segs.find((s) => s.isSig) ?? (segs[0] as BandSegmentItem);
    const pInfo = portraitInfoByPerson.get(p.id);
    let portraitSvg = '';
    if (pInfo && p.portraitHref) {
      const clipId = `p5_clip_${esc(p.id)}`;
      portraitClipDefs.push(
        `<clipPath id="${clipId}"><circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${pInfo.pr}" /></clipPath>`
      );
      portraitSvg = `
        <g data-qa-portrait="${esc(p.id)}">
          ${p.isFocal || p.isFocalSpouse ? `<circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${pInfo.pr + 4}" fill="none" stroke="#C58B42" stroke-width="1.6" />` : ''}
          <circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${pInfo.pr + 1.6}" fill="#FCF9F2" stroke="${p.isFocal ? '#1B2A41' : bc.main}" stroke-width="${p.isFocal || p.isFocalSpouse ? 2.2 : 1.5}" />
          <image href="${esc(p.portraitHref)}" x="${(pInfo.cx - pInfo.pr).toFixed(1)}" y="${(pInfo.cy - pInfo.pr).toFixed(1)}" width="${pInfo.pr * 2}" height="${pInfo.pr * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMin slice" filter="url(#sepiaWarm)" />
        </g>
      `;
    }

    let textX = pInfo ? pInfo.cx + pInfo.pr + 9 : sig.x1 + 8;
    const textY = sig.y - (p.isFocal ? 9 : 6.5);
    const nameSize = p.isFocal ? 18.5 : p.isFocalSpouse ? 17 : p.isDirectLine ? 15.8 : 15;
    const dateSize = p.isFocal ? 14.2 : 13.8;
    const pillW = sig.dispName.length * (nameSize * 0.54) + p.lifespanLabel.length * (dateSize * 0.62) + 22;
    const pillH = nameSize + 5;

    for (let pass = 0; pass < 3; pass += 1) {
      const cand: RectBox = {
        left: textX - 4,
        right: textX + pillW + 4,
        top: textY - nameSize - 1,
        bottom: textY + 5,
      };
      const hitP = portraitRects.find((pr) => pr.personId !== p.id && rectsOverlap(cand, pr, 4));
      if (hitP) {
        textX = hitP.right + 10;
      } else {
        break;
      }
    }

    occupiedLabelRects.push({
      left: textX - 4,
      right: textX + pillW + 4,
      top: textY - nameSize - 2,
      bottom: textY + 5,
    });

    personLabelsSvg.push(`
      <g data-id="${esc(p.id)}" data-qa-label="person">
        <rect x="${(textX - 4).toFixed(1)}" y="${(textY - nameSize + 1).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}" rx="3" fill="#FCF9F2" fill-opacity="0.88" />
        <text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${nameSize}" font-weight="${p.isFocal || p.isFocalSpouse || p.isDirectLine ? '600' : '500'}" fill="${p.isFocal ? '#142136' : bc.main}">${esc(sig.dispName)}<tspan dx="7" font-family="${PRINT_MONO_FONT}" font-size="${dateSize}" font-weight="400" fill="#635547">${esc(p.lifespanLabel)}</tspan></text>
        ${portraitSvg}
      </g>
    `);
  }

  // Collision-free milestone event callout pins
  const eventCalloutsSvg: string[] = [];
  for (const me of archive.milestoneEvents) {
    const ex = yearToX(me.year);
    const bf = bandFrames.find((b) => b.id === me.bandId) ?? (bandFrames[0] as BandFrame);
    const pinY = me.personId ? getPersonYAtYear(me.personId, me.year) : (bf.yTop + bf.yBottom) / 2;

    const cardW = Math.max(me.shortTitle.length * 8.6 + 56, me.subtitle.length * 7.6 + 24, 195);
    const cardH = 44;

    const candidates: Array<readonly [number, number]> = [];
    for (const dyMag of [38, 62, 92, 128]) {
      for (const sgn of [-1, 1]) {
        candidates.push([14, sgn * dyMag]);
        candidates.push([-cardW - 14, sgn * dyMag]);
        candidates.push([-cardW / 2, sgn * dyMag]);
        candidates.push([90, sgn * dyMag]);
        candidates.push([-cardW - 90, sgn * dyMag]);
      }
    }

    let chosenRect: RectBox | null = null;
    for (const [dx, dy] of candidates) {
      const cx = Math.max(plotLeft + 8, Math.min(plotRight - cardW - 8, ex + dx));
      const cy = Math.max(plotTop + 8, Math.min(plotBottom - cardH - 8, pinY + dy - cardH / 2));
      const cand: RectBox = { left: cx, right: cx + cardW, top: cy, bottom: cy + cardH };
      if (!occupiedLabelRects.some((r) => rectsOverlap(cand, r, 6))) {
        chosenRect = cand;
        break;
      }
    }
    if (!chosenRect) {
      const cx = Math.max(plotLeft + 8, Math.min(plotRight - cardW - 8, ex + 14));
      const cy = Math.max(plotTop + 8, Math.min(plotBottom - cardH - 8, pinY - cardH - 18));
      chosenRect = { left: cx, right: cx + cardW, top: cy, bottom: cy + cardH };
    }
    occupiedLabelRects.push(chosenRect);

    const anchorX = ex < chosenRect.left ? chosenRect.left : Math.min(ex, chosenRect.right);
    const anchorY =
      pinY < chosenRect.top
        ? chosenRect.top
        : pinY > chosenRect.bottom
          ? chosenRect.bottom
          : (chosenRect.top + chosenRect.bottom) / 2;
    const pinColor = me.emphasis ? '#7F231B' : '#9A5B1A';
    const pinFill = me.emphasis ? '#A62D22' : '#D89C56';

    eventCalloutsSvg.push(`
      <g data-qa-label="event" data-event-id="${esc(me.id)}">
        <line x1="${ex.toFixed(1)}" y1="${pinY.toFixed(1)}" x2="${anchorX.toFixed(1)}" y2="${anchorY.toFixed(1)}" stroke="${pinColor}" stroke-width="1.35" stroke-dasharray="2.5,2.5" opacity="0.85" />
        <polygon points="${ex.toFixed(1)},${(pinY - 8).toFixed(1)} ${(ex + 6.5).toFixed(1)},${pinY.toFixed(1)} ${ex.toFixed(1)},${(pinY + 8).toFixed(1)} ${(ex - 6.5).toFixed(1)},${pinY.toFixed(1)}" fill="${pinFill}" stroke="#FCF9F2" stroke-width="1.5" />
        <rect x="${chosenRect.left.toFixed(1)}" y="${chosenRect.top.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="3" fill="#FFFDF8" stroke="${pinColor}" stroke-width="1.25" filter="url(#softShadow)" />
        <rect x="${chosenRect.left.toFixed(1)}" y="${chosenRect.top.toFixed(1)}" width="4" height="${cardH.toFixed(1)}" rx="1.5" fill="${pinColor}" />
        <text x="${(chosenRect.left + 11).toFixed(1)}" y="${(chosenRect.top + 18).toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="${pinColor}">${me.year} <tspan font-family="${PRINT_SERIF_FONT}" font-size="14.8" font-weight="600" fill="#1F242D">· ${esc(me.shortTitle)}</tspan></text>
        <text x="${(chosenRect.left + 11).toFixed(1)}" y="${(chosenRect.top + 35).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.2" fill="#5D4F41">${esc(me.subtitle)}</text>
      </g>
    `);
  }

  const mapBox = { x: 96, y: 392, w: 334, h: 480 };
  const { mapSvg, leadersSvg } = buildDynamicCorridorMapSvg(archive, mapBox, bandFrames);

  const legendBranchRows = archive.branches.slice(0, 4).map((b, idx) => {
    const y = 176 + idx * 36;
    return `
      <line x1="18" y1="${y}" x2="86" y2="${y}" stroke="${b.main}" stroke-width="3.2" stroke-linecap="round" />
      <text x="98" y="${y + 5}" font-family="${PRINT_SERIF_FONT}" font-size="15" font-weight="600" fill="${b.main}">${esc(shortName(b.label, 22))}</text>
    `;
  });

  const focalName = archive.focalPerson ? shortName(archive.focalPerson.fullName, 22) : 'Focal Lineage';
  const focalSpouseName = archive.focalSpouse
    ? shortName(archive.focalSpouse.fullName, 22)
    : 'Allied Lineage';

  const leftLegendSvg = `
    <text x="96" y="378" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#4B3E31" letter-spacing="2">CARTOGRAPHIC CORRIDOR MAP</text>
    ${mapSvg}
    <text x="96" y="894" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#635547">${archive.stats.placesCount} archival places projected from real coordinates</text>
    <text x="96" y="912" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#635547">with ${archive.migrationTransitions} cross-corridor migration arcs.</text>

    <g transform="translate(96, 944)">
      <rect x="0" y="0" width="334" height="620" rx="4" fill="#FAF5EA" stroke="#C8BBA4" stroke-width="1.2" />
      <text x="18" y="30" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="#4B3E31" letter-spacing="2">TAPESTRY KEY &amp; THREADS</text>
      <line x1="18" y1="42" x2="316" y2="42" stroke="#D4C7B2" stroke-width="1" />

      <line x1="18" y1="74" x2="86" y2="74" stroke="#1B2A41" stroke-width="6" stroke-linecap="round" />
      <line x1="18" y1="74" x2="86" y2="74" stroke="#E2B26B" stroke-width="2" stroke-linecap="round" />
      <text x="98" y="71" font-family="${PRINT_SERIF_FONT}" font-size="15.5" font-weight="600" fill="#1B2A41">${esc(focalName)}</text>
      <text x="98" y="89" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="#665848">Primary gilded focal thread</text>

      <line x1="18" y1="126" x2="86" y2="126" stroke="#7A4612" stroke-width="4.8" stroke-linecap="round" />
      <line x1="18" y1="126" x2="86" y2="126" stroke="#E5B97A" stroke-width="1.6" stroke-linecap="round" />
      <text x="98" y="123" font-family="${PRINT_SERIF_FONT}" font-size="15.5" font-weight="600" fill="#7A4612">${esc(focalSpouseName)}</text>
      <text x="98" y="141" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="#665848">Paired focal union thread</text>

      ${legendBranchRows.join('\n')}

      <line x1="18" y1="314" x2="316" y2="314" stroke="#D4C7B2" stroke-width="1" />
      <path d="M18,342 C44,342 58,370 86,370" fill="none" stroke="#1B2A41" stroke-width="2.6" />
      <text x="98" y="353" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="#2A241E">Geographic Migration Curve</text>
      <text x="98" y="371" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#665848">Smooth Bézier shift between bands</text>

      <line x1="52" y1="398" x2="52" y2="434" stroke="#354D6E" stroke-width="1.4" stroke-dasharray="2.5,3.5" />
      <circle cx="52" cy="434" r="3.5" fill="#FCF9F2" stroke="#1B2A41" stroke-width="1.5" />
      <text x="98" y="413" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="#2A241E">Parent–Child Birth Stitch</text>
      <text x="98" y="431" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#665848">Drops vertically at child's birth year</text>

      <line x1="52" y1="458" x2="52" y2="494" stroke="#9A5B1A" stroke-width="1.8" />
      <polygon points="52,470 57,476 52,482 47,476" fill="#D89C56" stroke="#7A4612" stroke-width="1" />
      <text x="98" y="473" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="#2A241E">Spouse Marriage Clasp</text>
      <text x="98" y="491" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#665848">Gilded diamond at documented union</text>

      <polygon points="52,518 59,526 52,534 45,526" fill="#A62D22" stroke="#FCF9F2" stroke-width="1.3" />
      <text x="98" y="524" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="#7F231B">Historical Milestone Pin</text>
      <text x="98" y="542" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#665848">${archive.milestoneEvents.length} turning points pinned</text>

      <circle cx="52" cy="578" r="15" fill="#E8DEC9" stroke="#1B2A41" stroke-width="1.8" />
      <circle cx="52" cy="578" r="19" fill="none" stroke="#C58B42" stroke-width="1.2" />
      <text x="98" y="576" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="#2A241E">Archival Portrait Cameo</text>
      <text x="98" y="594" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#665848">${archive.stats.portraitsCount} primary photographs embedded</text>
    </g>

    <g transform="translate(96, 1594)">
      <rect x="0" y="0" width="334" height="751" rx="4" fill="#FAF5EA" stroke="#C8BBA4" stroke-width="1.2" />
      <text x="18" y="30" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="#4B3E31" letter-spacing="2">ARCHIVE INVENTORY</text>
      <line x1="18" y1="42" x2="316" y2="42" stroke="#D4C7B2" stroke-width="1" />
      ${[
        [
          String(archive.stats.peopleCount),
          'DOCUMENTED LIVES',
          `${archive.stats.generationsCount} generations${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} redacted` : ''}`,
        ],
        [
          String(archive.stats.placesCount),
          'HISTORICAL PLACES',
          `${archive.placeBands.length} geographic corridors`,
        ],
        [String(archive.stats.spansCount), 'RESIDENCE SPANS', 'Documented domiciles plotted'],
        [String(archive.migrationTransitions), 'MIGRATION ARCS', 'Cross-corridor Bézier curves'],
        [
          String(archive.stats.eventsCount),
          'ARCHIVAL EVENTS',
          `${archive.milestoneEvents.length} milestones pinned`,
        ],
        [
          `${archive.stats.portraitsCount} + ${archive.placeFrieze.length}`,
          'PRIMARY PHOTOGRAPHS',
          `${archive.stats.portraitsCount} portraits · ${archive.placeFrieze.length} place views`,
        ],
      ]
        .map(
          ([num, lbl, sub], idx) => `
          <g transform="translate(18, ${62 + idx * 82})">
            <text x="0" y="26" font-family="${PRINT_SERIF_FONT}" font-size="28" font-weight="600" fill="#1B2A41">${esc(num)}</text>
            <text x="92" y="14" font-family="${PRINT_MONO_FONT}" font-size="11.2" font-weight="600" fill="#7A4612" letter-spacing="0.9">${esc(lbl)}</text>
            <text x="92" y="33" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="#5D4F41">${esc(sub)}</text>
            ${idx < 5 ? '<line x1="0" y1="54" x2="298" y2="54" stroke="#E4DAC7" stroke-width="1" />' : ''}
          </g>
        `
        )
        .join('\n')}
      <line x1="18" y1="564" x2="316" y2="564" stroke="#D4C7B2" stroke-width="1" />
      <text x="18" y="590" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="#4B3E31" letter-spacing="1.6">VISUAL DESIGN LINEAGE</text>
      <text x="18" y="616" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">Synthesizing Charles Joseph Minard's</text>
      <text x="18" y="635" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">Carte Figurative (1869), E.J. Marey's</text>
      <text x="18" y="654" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">Graphical Train Schedule (1885), and</text>
      <text x="18" y="673" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">Sebastian Adams' Synchronological</text>
      <text x="18" y="692" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">Chart (1871) in Kinloom's warp-and-</text>
      <text x="18" y="711" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="#5D4F41">weft archival cartographic language.</text>
    </g>
  `;

  // Bottom Archival Place Photograph Frieze (rendered dynamically when place photos exist)
  let friezeSectionSvg = '';
  if (hasFrieze) {
    const friezeLeft = 96;
    const friezeRight = 4660;
    const friezeW = friezeRight - friezeLeft;
    const cardGap = 24;
    const cardCount = archive.placeFrieze.length;
    const photoCardW = Math.min(550, (friezeW - cardGap * Math.max(0, cardCount - 1)) / cardCount);
    const totalFriezeW = photoCardW * cardCount + cardGap * Math.max(0, cardCount - 1);
    const startX = friezeLeft + (friezeW - totalFriezeW) / 2;
    const photoTop = 2436;
    const photoImgH = 248;
    const photoCardH = 342;

    const cards = archive.placeFrieze
      .map((sp, i) => {
        const cx = startX + i * (photoCardW + cardGap);
        const clipId = `p5_place_clip_${i}`;
        const cardMidX = cx + photoCardW / 2;
        const targetX = Math.max(plotLeft, Math.min(plotRight, yearToX(sp.year)));
        const targetY = plotBottom;
        return `
          <path d="M${cardMidX.toFixed(1)},${photoTop} C${cardMidX.toFixed(1)},${photoTop - 42} ${targetX.toFixed(1)},${targetY + 42} ${targetX.toFixed(1)},${targetY}" fill="none" stroke="#9A5B1A" stroke-width="1.25" stroke-dasharray="3,3" opacity="0.68" />
          <circle cx="${targetX.toFixed(1)}" cy="${targetY}" r="3.8" fill="#9A5B1A" stroke="#FCF9F2" stroke-width="1.2" />
          <g>
            <clipPath id="${clipId}"><rect x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" rx="2" /></clipPath>
            <rect x="${cx.toFixed(1)}" y="${photoTop}" width="${photoCardW.toFixed(1)}" height="${photoCardH}" rx="3" fill="#FCF9F2" stroke="#9B8B73" stroke-width="1.4" filter="url(#softShadow)" />
            <rect x="${(cx + 5).toFixed(1)}" y="${photoTop + 5}" width="${(photoCardW - 10).toFixed(1)}" height="${photoCardH - 10}" rx="2" fill="none" stroke="#D5C8B2" stroke-width="0.9" />
            <image href="${esc(sp.photoHref)}" x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice" filter="url(#sepiaPhoto)" />
            <rect x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" fill="none" stroke="#8C7B63" stroke-width="1" />
            <rect x="${(cx + 20).toFixed(1)}" y="${photoTop + 20}" width="${(sp.dateLabel.length * 8.6 + 18).toFixed(1)}" height="24" rx="2" fill="#1B2A41" fill-opacity="0.88" />
            <text x="${(cx + 29).toFixed(1)}" y="${photoTop + 36}" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="#F4EAD7" letter-spacing="0.8">${esc(sp.dateLabel)}</text>
            <text x="${cardMidX.toFixed(1)}" y="${photoTop + photoImgH + 38}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="#1E2530">${esc(sp.title)}</text>
            <text x="${cardMidX.toFixed(1)}" y="${photoTop + photoImgH + 60}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14" fill="#635547">${esc(sp.subtitle)}</text>
          </g>
        `;
      })
      .join('\n');

    friezeSectionSvg = `
      <g>
        <text x="96" y="2414" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#4B3E31" letter-spacing="2.4">ARCHIVAL PLACE GALLERY · CHRONOLOGICAL LANDMARKS</text>
        <line x1="650" y1="2410" x2="4660" y2="2410" stroke="#D1C4AE" stroke-width="1" />
        ${cards}
      </g>
    `;
  }

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="sepiaWarm">
      <feColorMatrix type="matrix" values="0.92 0.10 0.03 0 0.02  0.06 0.86 0.04 0 0.01  0.03 0.08 0.72 0 0  0 0 0 1 0" />
    </filter>
    <filter id="sepiaPhoto">
      <feColorMatrix type="matrix" values="0.95 0.08 0.02 0 0.01  0.05 0.90 0.03 0 0.005  0.02 0.06 0.78 0 0  0 0 0 1 0" />
    </filter>
    <filter id="softShadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#2D241B" flood-opacity="0.12" />
    </filter>
    ${portraitClipDefs.join('\n')}
  </defs>

  <rect x="0" y="0" width="${W}" height="${H}" fill="#F5EFE2" />
  <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="#FCF9F2" stroke="#7A6850" stroke-width="2.4" />
  <rect x="56" y="56" width="${W - 112}" height="${H - 112}" fill="none" stroke="#B7A68D" stroke-width="1.1" />

  ${[
    [56, 56, 1, 1],
    [W - 56, 56, -1, 1],
    [56, H - 56, 1, -1],
    [W - 56, H - 56, -1, -1],
  ]
    .map(
      ([cx, cy, sx, sy]) => `
      <g transform="translate(${cx},${cy}) scale(${sx},${sy})">
        <path d="M0,26 L0,0 L26,0" fill="none" stroke="#7A6850" stroke-width="2.4" />
        <rect x="5" y="5" width="7" height="7" fill="#9A5B1A" opacity="0.7" />
      </g>
    `
    )
    .join('\n')}

  <g>
    <rect x="96" y="88" width="334" height="114" rx="3" fill="#FAF5EA" stroke="#C8BBA4" stroke-width="1.2" />
    <text x="116" y="118" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#7F231B" letter-spacing="2.2">PLATE V · WALL TAPESTRY</text>
    <text x="116" y="146" font-family="${PRINT_SERIF_FONT}" font-size="20" font-weight="600" fill="#1B2A41">Space–Time Kinship Atlas</text>
    <text x="116" y="172" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#635547">${esc(physicalSizeLabel.toUpperCase())}</text>
    <text x="116" y="191" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="#635547">After Minard (1869), Marey (1885) &amp; Adams (1871)</text>

    <text x="${W / 2}" y="112" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="#8C6B48" letter-spacing="4.8">KINLOOM ARCHIVAL ATLAS · HISTORICAL EXHIBITION SERIES</text>
    <text x="${W / 2}" y="170" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="52" font-weight="600" fill="#1B2A41" letter-spacing="2">${esc(archive.title.toUpperCase())} · SPACE–TIME TAPESTRY</text>
    <text x="${W / 2}" y="208" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="22.5" fill="#5A4B3C">${esc(archive.subtitle)}</text>

    <rect x="4326" y="88" width="334" height="114" rx="3" fill="#FAF5EA" stroke="#C8BBA4" stroke-width="1.2" />
    <text x="4346" y="118" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#1B2A41" letter-spacing="1.8">VERIFIED ARCHIVAL CORPUS</text>
    <text x="4346" y="146" font-family="${PRINT_SERIF_FONT}" font-size="18.5" font-weight="600" fill="#2A241E">${archive.stats.peopleCount} Lives · ${archive.stats.placesCount} Places · ${archive.stats.spansCount} Spans</text>
    <text x="4346" y="172" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#635547">${archive.stats.eventsCount} EVENTS · ${archive.stats.portraitsCount} PORTRAITS</text>
    <text x="4346" y="191" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="#7F231B">${archive.stats.redactedCount > 0 ? `${archive.stats.redactedCount} Living Record${archive.stats.redactedCount === 1 ? '' : 's'} Redacted for Privacy` : 'Public Privacy-Filtered Edition'}</text>

    <line x1="96" y1="226" x2="4660" y2="226" stroke="#B7A68D" stroke-width="1.4" />
  </g>

  <g>
    <rect x="${plotLeft}" y="242" width="${plotWidth}" height="32" fill="#F2EBD9" stroke="#C8BBA4" stroke-width="1" />
    <rect x="${plotLeft}" y="274" width="${plotWidth}" height="30" fill="#FAF6EC" stroke="#C8BBA4" stroke-width="1" />
    ${centurySvg}
    ${gridLines.join('\n')}
  </g>

  <g>
    ${bandBgSvg}
    ${leadersSvg}
    ${leftLegendSvg}
  </g>

  <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${totalPlotH}" fill="none" stroke="#8C7B63" stroke-width="1.6" />

  <g>${kinshipSvg.join('\n')}</g>
  <g>${trajectoryPathsSvg.join('\n')}</g>
  <g>${personLabelsSvg.join('\n')}</g>
  <g>${eventCalloutsSvg.join('\n')}</g>
  ${friezeSectionSvg}

  <g>
    <line x1="96" y1="2814" x2="4660" y2="2814" stroke="#B7A68D" stroke-width="1.3" />
    <text x="96" y="2850" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#3A3026" letter-spacing="1.4">COLOPHON · ${esc(archive.title.toUpperCase())}</text>
    <text x="96" y="2876" font-family="${PRINT_SERIF_FONT}" font-size="15.5" fill="#5D4F41">Generated from ${archive.stats.peopleCount} documented lives, ${archive.stats.placesCount} places, ${archive.stats.spansCount} residence spans, ${archive.migrationTransitions} migrations, and ${archive.milestoneEvents.length} pinned milestones (${esc(yearSpan)}).${archive.stats.redactedCount > 0 ? ` ${archive.stats.redactedCount} living record${archive.stats.redactedCount === 1 ? '' : 's'} redacted.` : ''}</text>

    <g transform="translate(2160, 2834)">
      <line x1="0" y1="18" x2="400" y2="18" stroke="#6E5D4B" stroke-width="1.5" />
      ${[0, 100, 200, 300, 400]
        .map(
          (tx, idx) => `
          <line x1="${tx}" y1="10" x2="${tx}" y2="26" stroke="#6E5D4B" stroke-width="1.4" />
          <text x="${tx}" y="42" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#6E5D4B">${idx}"</text>
        `
        )
        .join('\n')}
      <text x="200" y="6" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="#4B3E31" letter-spacing="1.6">1:1 PRINT SCALE · ${esc(physicalSizeLabel.toUpperCase())}</text>
    </g>

    ${renderBuiltWithKinloomBadge({ x: 4410, y: 2834, dark: false, scale: 1.25 })}
  </g>
</svg>`;
}
