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

function deg2rad(d: number): number {
  return (d * Math.PI) / 180;
}

interface OrbitalNodePos {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly deg: number;
  readonly ring: number;
  readonly isFocal: boolean;
  readonly labelMode: 'focal' | 'radial' | 'tangent-top' | 'tangent-bottom';
}

export function renderCelestialAstrolabeSvg(
  archive: PreparedPrintArchive,
  physicalSizeLabel: string
): string {
  const W = 3000;
  const H = 3000;
  const CX = 1500;
  const CY = 1500;

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      dark: true,
      plateNumber: 'III',
      plateTitle: 'Celestial Ahnentafel',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const focal = archive.focalPerson as PrintPerson;
  const focalSpouse = archive.focalSpouse;
  const pivotGen = focal.generation;

  const pos = new Map<string, OrbitalNodePos>();
  const placedIds = new Set<string>();

  if (focalSpouse) {
    pos.set(focal.id, {
      x: CX - 64,
      y: CY - 10,
      r: 52,
      deg: -180,
      ring: 0,
      isFocal: true,
      labelMode: 'focal',
    });
    pos.set(focalSpouse.id, {
      x: CX + 64,
      y: CY - 10,
      r: 52,
      deg: 0,
      ring: 0,
      isFocal: true,
      labelMode: 'focal',
    });
    placedIds.add(focal.id);
    placedIds.add(focalSpouse.id);
  } else {
    pos.set(focal.id, { x: CX, y: CY - 10, r: 56, deg: -90, ring: 0, isFocal: true, labelMode: 'focal' });
    placedIds.add(focal.id);
  }

  // Group remaining people by generational offset from pivotGen:
  // <= 0 (same generation & ancestors) go to the NORTH arc (-205° to +25°)
  // > 0 (descendants) go to the SOUTH arc (140° to 40°)
  const northByStep = new Map<number, PrintPerson[]>();
  const southByStep = new Map<number, PrintPerson[]>();
  const branchRank = new Map(archive.branches.map((b, i) => [b.key, i]));

  for (const p of archive.people) {
    if (placedIds.has(p.id)) {
      continue;
    }
    const delta = p.generation - pivotGen;
    if (delta <= 0) {
      const step = Math.abs(delta);
      const list = northByStep.get(step) ?? [];
      list.push(p);
      northByStep.set(step, list);
    } else {
      const list = southByStep.get(delta) ?? [];
      list.push(p);
      southByStep.set(delta, list);
    }
  }

  const sortRing = (list: PrintPerson[]): PrintPerson[] =>
    [...list].sort((a, b) => {
      const ba = branchRank.get(a.branchKey) as number;
      const bb = branchRank.get(b.branchKey) as number;
      if (ba !== bb) {
        return ba - bb;
      }
      return (a.birthYear ?? 9999) - (b.birthYear ?? 9999) || a.fullName.localeCompare(b.fullName);
    });

  const northSteps = [...northByStep.keys()].sort((a, b) => a - b);
  const southSteps = [...southByStep.keys()].sort((a, b) => a - b);
  const orbitalRadii = new Set<number>([185]);

  const minR = 320;
  const maxR = 1280;

  northSteps.forEach((step, idx) => {
    const members = sortRing(northByStep.get(step) as PrintPerson[]);
    const n = members.length;
    const radius =
      northSteps.length === 1 ? 560 : Math.round(minR + (idx * (maxR - minR)) / (northSteps.length - 1));
    orbitalRadii.add(radius);

    const spread = n === 1 ? 0 : Math.min(220, Math.max(24, n * 24));
    const startDeg = -90 - spread / 2;
    const endDeg = -90 + spread / 2;
    const labelMode: OrbitalNodePos['labelMode'] =
      idx === northSteps.length - 1 && n <= 3 ? 'tangent-top' : 'radial';

    members.forEach((p, mIdx) => {
      const deg = n === 1 ? -90 : startDeg + (mIdx * (endDeg - startDeg)) / (n - 1);
      const rad = deg2rad(deg);
      pos.set(p.id, {
        x: CX + radius * Math.cos(rad),
        y: CY + radius * Math.sin(rad),
        r: p.portraitHref ? 24 : 15,
        deg,
        ring: radius,
        isFocal: false,
        labelMode,
      });
      placedIds.add(p.id);
    });
  });

  const southMinR = 420;
  const southMaxR = 1080;
  southSteps.forEach((step, idx) => {
    const members = sortRing(southByStep.get(step) as PrintPerson[]);
    const n = members.length;
    const radius =
      southSteps.length === 1
        ? 540
        : Math.round(southMinR + (idx * (southMaxR - southMinR)) / (southSteps.length - 1));
    orbitalRadii.add(radius);

    const spread = n === 1 ? 0 : Math.min(110, Math.max(24, n * 20));
    const startDeg = 90 + spread / 2;
    const endDeg = 90 - spread / 2;
    const labelMode: OrbitalNodePos['labelMode'] =
      idx === southSteps.length - 1 && n === 1 ? 'tangent-bottom' : 'radial';

    members.forEach((p, mIdx) => {
      const deg = n === 1 ? 90 : startDeg + (mIdx * (endDeg - startDeg)) / (n - 1);
      const rad = deg2rad(deg);
      pos.set(p.id, {
        x: CX + radius * Math.cos(rad),
        y: CY + radius * Math.sin(rad),
        r: p.portraitHref ? 24 : 15,
        deg,
        ring: radius,
        isFocal: false,
        labelMode,
      });
      placedIds.add(p.id);
    });
  });

  // Deterministic starfield seeded from archive stats
  const stars: string[] = [];
  let seed = 18650415 + archive.people.length * 7919;
  const rand = (): number => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < 220; i += 1) {
    const sx = rand() * W;
    const sy = rand() * H;
    const dist = Math.hypot(sx - CX, sy - CY);
    const sr = rand() < 0.14 ? 1.8 : 0.9;
    const op = dist > 1380 ? 0.35 + rand() * 0.45 : 0.08 + rand() * 0.16;
    stars.push(
      `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${sr}" fill="#FCF9F2" opacity="${op.toFixed(2)}" />`
    );
  }

  const eclipticTicks: string[] = [];
  for (let d = 0; d < 360; d += 1) {
    const rad = deg2rad(d);
    const isMajor = d % 15 === 0;
    const isMid = d % 5 === 0;
    const r1 = 1365;
    const r2 = isMajor ? 1404 : isMid ? 1390 : 1378;
    const x1 = CX + r1 * Math.cos(rad);
    const y1 = CY + r1 * Math.sin(rad);
    const x2 = CX + r2 * Math.cos(rad);
    const y2 = CY + r2 * Math.sin(rad);
    eclipticTicks.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#D89C56" stroke-width="${isMajor ? 1.8 : isMid ? 1.0 : 0.55}" opacity="${isMajor ? 0.9 : 0.5}" />`
    );
    if (d % 30 === 0) {
      const tx = CX + 1424 * Math.cos(rad);
      const ty = CY + 1424 * Math.sin(rad);
      const labelDeg = (d + 90) % 360;
      eclipticTicks.push(
        `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#D89C56" opacity="0.82">${labelDeg}°</text>`
      );
    }
  }

  const ringsSvg = [...orbitalRadii]
    .sort((a, b) => a - b)
    .map(
      (r, idx) =>
        `<circle cx="${CX}" cy="${CY}" r="${r}" fill="none" stroke="#D89C56" stroke-width="${idx === 0 ? 1.8 : 0.75}" stroke-dasharray="${idx === 0 ? 'none' : '3,6'}" opacity="${idx === 0 ? 0.8 : 0.32}" />`
    )
    .join('\n');

  const sectorRays = [34, 146, -90, 90]
    .map((deg) => {
      const rad = deg2rad(deg);
      const x1 = CX + 185 * Math.cos(rad);
      const y1 = CY + 185 * Math.sin(rad);
      const x2 = CX + 1365 * Math.cos(rad);
      const y2 = CY + 1365 * Math.sin(rad);
      return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#D89C56" stroke-width="0.9" stroke-dasharray="6,8" opacity="0.28" />`;
    })
    .join('\n');

  const arcsSvg: string[] = [];
  for (const [parentId, childId] of archive.parentChildEdges) {
    const a = pos.get(parentId) as OrbitalNodePos;
    const b = pos.get(childId) as OrbitalNodePos;
    const parent = archive.byId.get(parentId);
    const child = archive.byId.get(childId);
    const isDirect = Boolean(parent?.isDirectLine && child?.isDirectLine);
    const isSpouseSide = Boolean(child?.isSpouseAncestor);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const qx = mx + (CX - mx) * 0.14;
    const qy = my + (CY - my) * 0.14;
    const stroke = isDirect ? '#D89C56' : isSpouseSide ? '#C98A55' : '#7FA3C7';
    arcsSvg.push(
      `<path d="M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${isDirect ? 2.6 : 1.15}" opacity="${isDirect ? 0.85 : 0.34}" />`
    );
  }

  for (const [aId, bId] of archive.spousePairs) {
    const a = pos.get(aId) as OrbitalNodePos;
    const b = pos.get(bId) as OrbitalNodePos;
    if (a.isFocal && b.isFocal) {
      continue;
    }
    arcsSvg.push(
      `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#F2D09B" stroke-width="1.2" stroke-dasharray="2.5,3" opacity="0.55" />`
    );
  }

  const clipDefs: string[] = [];
  const nodesSvg: string[] = [];
  for (const p of archive.people) {
    const pt = pos.get(p.id) as OrbitalNodePos;
    const accent = (
      archive.branchByKey.get(p.branchKey) as NonNullable<ReturnType<typeof archive.branchByKey.get>>
    ).darkAccent;

    if (pt.isFocal) {
      const rIn = pt.r - 4;
      let inner: string;
      if (p.portraitHref) {
        clipDefs.push(
          `<clipPath id="p3_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn}" /></clipPath>`
        );
        inner = `<image href="${esc(p.portraitHref)}" x="${(pt.x - rIn).toFixed(1)}" y="${(pt.y - rIn).toFixed(1)}" width="${rIn * 2}" height="${rIn * 2}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p3_clip_${esc(p.id)})" />`;
      } else {
        inner = `<text x="${pt.x.toFixed(1)}" y="${(pt.y + 8).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="24" font-weight="600" fill="#FCF9F2">${esc(initials(p.fullName))}</text>`;
      }
      nodesSvg.push(`
        <g class="astrolabe-focal" data-id="${esc(p.id)}">
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r + 4}" fill="none" stroke="#D89C56" stroke-width="1.2" stroke-dasharray="3,2" />
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r}" fill="#142033" stroke="#D89C56" stroke-width="2.6" />
          ${inner}
          <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn}" fill="none" stroke="#F5EFE2" stroke-width="0.9" opacity="0.6" />
        </g>
      `);
      continue;
    }

    let nodeMark: string;
    if (p.portraitHref) {
      const rIn = pt.r - 3;
      clipDefs.push(
        `<clipPath id="p3_clip_${esc(p.id)}"><circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${rIn}" /></clipPath>`
      );
      nodeMark = `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r}" fill="#111B2B" stroke="#D89C56" stroke-width="2" />
        <image href="${esc(p.portraitHref)}" x="${(pt.x - rIn).toFixed(1)}" y="${(pt.y - rIn).toFixed(1)}" width="${rIn * 2}" height="${rIn * 2}" preserveAspectRatio="xMidYMin slice" clip-path="url(#p3_clip_${esc(p.id)})" />
      `;
    } else {
      nodeMark = `
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pt.r}" fill="#132033" stroke="${accent}" stroke-width="1.6" />
        <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${(pt.r - 4.5).toFixed(1)}" fill="none" stroke="#D89C56" stroke-width="0.7" opacity="0.65" />
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + 4).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="9.5" font-weight="600" fill="#FCF9F2">${esc(initials(p.fullName))}</text>
      `;
    }

    const displayName = shortName(p.fullName, 20);
    let labelSvg: string;
    if (pt.labelMode === 'radial') {
      const a = ((((pt.deg + 180) % 360) + 360) % 360) - 180;
      const onLeft = a > 90 || a < -90;
      const rot = onLeft ? a + 180 : a;
      const anchor = onLeft ? 'end' : 'start';
      const offset = onLeft ? -(pt.r + 10) : pt.r + 10;
      labelSvg = `
        <g transform="translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${rot.toFixed(2)})">
          <text x="${offset.toFixed(1)}" y="-2" text-anchor="${anchor}" font-family="${PRINT_SERIF_FONT}" font-size="15" font-weight="${p.isDirectLine ? 600 : 500}" fill="#FCF9F2">${esc(displayName)}</text>
          <text x="${offset.toFixed(1)}" y="14" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#D89C56" opacity="0.92">${esc(p.lifespanLabel)}</text>
        </g>
      `;
    } else if (pt.labelMode === 'tangent-bottom') {
      labelSvg = `
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + pt.r + 24).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="16.5" font-weight="600" fill="#FCF9F2">${esc(p.fullName)}</text>
        <text x="${pt.x.toFixed(1)}" y="${(pt.y + pt.r + 42).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#D89C56">${esc(p.lifespanLabel)} · GEN ${romanNumeral(p.generation)}</text>
      `;
    } else {
      const isLeft = pt.deg < -90;
      const tx = isLeft ? pt.x - pt.r - 14 : pt.x + pt.r + 14;
      const anchor = isLeft ? 'end' : 'start';
      labelSvg = `
        <text x="${tx.toFixed(1)}" y="${(pt.y - 2).toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_SERIF_FONT}" font-size="15.5" font-weight="600" fill="#FCF9F2">${esc(displayName)}</text>
        <text x="${tx.toFixed(1)}" y="${(pt.y + 14).toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#D89C56">${esc(p.lifespanLabel)}</text>
      `;
    }

    nodesSvg.push(`
      <g class="astrolabe-node" data-id="${esc(p.id)}">
        ${nodeMark}
        ${labelSvg}
      </g>
    `);
  }

  const focalLabel = focalSpouse
    ? `${shortName(focal.fullName, 18)} & ${shortName(focalSpouse.fullName, 18)}`
    : shortName(focal.fullName, 30);
  const focalDates = focalSpouse
    ? `${focal.lifespanLabel} · ${focalSpouse.lifespanLabel}`
    : focal.lifespanLabel;

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const keyRows = archive.branches.slice(0, 4).map((b, idx) => {
    const y = 74 + idx * 34;
    return `
      <line x1="0" y1="${y - 5}" x2="36" y2="${y - 5}" stroke="${b.darkAccent}" stroke-width="${idx === 0 ? 2.8 : 1.8}" />
      <circle cx="18" cy="${y - 5}" r="3.2" fill="#0F1726" stroke="${b.darkAccent}" stroke-width="1.4" />
      <text x="48" y="${y}" font-family="${PRINT_SERIF_FONT}" font-size="16" fill="#FCF9F2">${esc(shortName(b.label, 26))}</text>
    `;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs>
      <radialGradient id="indigoSky" cx="50%" cy="50%" r="70%">
        <stop offset="0%" stop-color="#1F314D" />
        <stop offset="52%" stop-color="#16243A" />
        <stop offset="100%" stop-color="#0D1523" />
      </radialGradient>
      <radialGradient id="sunCore" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#D89C56" stop-opacity="0.22" />
        <stop offset="70%" stop-color="#D89C56" stop-opacity="0.06" />
        <stop offset="100%" stop-color="#D89C56" stop-opacity="0" />
      </radialGradient>
      ${clipDefs.join('\n')}
    </defs>

    <rect width="${W}" height="${H}" fill="url(#indigoSky)" />
    <g id="starfield">${stars.join('\n')}</g>
    <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="none" stroke="#D89C56" stroke-width="2.2" opacity="0.85" />
    <rect x="56" y="56" width="${W - 112}" height="${H - 112}" fill="none" stroke="#FCF9F2" stroke-width="0.7" opacity="0.35" />
    <circle cx="${CX}" cy="${CY}" r="240" fill="url(#sunCore)" />
    <circle cx="${CX}" cy="${CY}" r="1445" fill="none" stroke="#D89C56" stroke-width="1.2" opacity="0.4" />
    <circle cx="${CX}" cy="${CY}" r="1406" fill="none" stroke="#D89C56" stroke-width="1.8" opacity="0.85" />
    <circle cx="${CX}" cy="${CY}" r="1365" fill="none" stroke="#D89C56" stroke-width="1.2" opacity="0.75" />
    <g id="ecliptic-ticks">${eclipticTicks.join('\n')}</g>

    <text x="${CX}" y="82" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="#D89C56" letter-spacing="4">NORTH · ANCESTORS</text>
    <text x="${CX}" y="${H - 72}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="#D89C56" letter-spacing="4">SOUTH · DESCENDANTS</text>

    <g id="orbital-rings">${ringsSvg}</g>
    <g id="sector-rays">${sectorRays}</g>
    <g id="kinship-arcs">${arcsSvg.join('\n')}</g>

    <circle cx="${CX}" cy="${CY}" r="185" fill="#101B2C" fill-opacity="0.82" stroke="#D89C56" stroke-width="2.2" />
    <circle cx="${CX}" cy="${CY}" r="176" fill="none" stroke="#FCF9F2" stroke-width="0.6" opacity="0.45" />
    ${
      focalSpouse
        ? `<line x1="${CX - 12}" y1="${CY - 10}" x2="${CX + 12}" y2="${CY - 10}" stroke="#D89C56" stroke-width="2.2" />
           <polygon points="${CX},${CY - 17} ${CX + 7},${CY - 10} ${CX},${CY - 3} ${CX - 7},${CY - 10}" fill="#101B2C" stroke="#D89C56" stroke-width="1.6" />`
        : ''
    }
    <text x="${CX}" y="${CY - 96}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12" font-weight="500" fill="#D89C56" letter-spacing="2.4">${focalSpouse ? 'FOCAL UNION' : 'FOCAL PIVOT'}</text>
    <text x="${CX}" y="${CY + 72}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="#FCF9F2">${esc(focalLabel)}</text>
    <text x="${CX}" y="${CY + 94}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#D89C56">${esc(focalDates)}</text>
    <text x="${CX}" y="${CY + 116}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14" fill="#B8C7D9">Generation ${romanNumeral(pivotGen)} Pivot</text>

    <g id="nodes">${nodesSvg.join('\n')}</g>

    <g id="cartouche-tl" transform="translate(88, 92)">
      <text x="0" y="24" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="500" fill="#D89C56" letter-spacing="3.2">KINLOOM PLATE III</text>
      <text x="0" y="76" font-family="${PRINT_SERIF_FONT}" font-size="48" font-weight="600" fill="#FCF9F2">Celestial</text>
      <text x="0" y="128" font-family="${PRINT_SERIF_FONT}" font-size="48" font-weight="600" fill="#FCF9F2">Ahnentafel</text>
      <line x1="0" y1="148" x2="290" y2="148" stroke="#D89C56" stroke-width="1.2" />
      <text x="0" y="178" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="20" fill="#C9D4E3">${esc(shortName(archive.title, 28))}</text>
      <text x="0" y="212" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#90A8C3">${esc(yearSpan.toUpperCase())}</text>
    </g>

    <g id="cartouche-tr" transform="translate(2912, 92)">
      <text x="0" y="24" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="500" fill="#D89C56" letter-spacing="3">ARCHIVE CATALOG</text>
      <text x="0" y="64" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-size="28" font-weight="600" fill="#FCF9F2">${archive.stats.peopleCount} Documented ${archive.stats.peopleCount === 1 ? 'Life' : 'Lives'}</text>
      <line x1="-290" y1="84" x2="0" y2="84" stroke="#D89C56" stroke-width="1.2" />
      <text x="0" y="114" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="#C9D4E3">${archive.stats.generationsCount} GENERATIONS · ${archive.stats.placesCount} PLACES</text>
      <text x="0" y="138" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="#C9D4E3">${archive.stats.portraitsCount} PORTRAIT CAMEOS</text>
      ${archive.stats.redactedCount > 0 ? `<text x="0" y="162" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" fill="#C9D4E3">${archive.stats.redactedCount} LIVING RECORD${archive.stats.redactedCount === 1 ? '' : 'S'} REDACTED</text>` : ''}
      <text x="0" y="196" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="15.5" fill="#90A8C3">After 18th-c. German Ahnentafeln</text>
      <text x="0" y="218" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="15.5" fill="#90A8C3">&amp; Cellarius Celestial Atlases</text>
    </g>

    <g id="cartouche-bl" transform="translate(88, 2670)">
      <text x="0" y="24" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#D89C56" letter-spacing="2.8">ORBITAL KEY</text>
      <line x1="0" y1="40" x2="310" y2="40" stroke="#D89C56" stroke-width="1.1" />
      ${keyRows.join('\n')}
      <text x="0" y="220" font-family="${PRINT_MONO_FONT}" font-size="12" fill="#90A8C3">NORTH ARC: ANCESTORS · SOUTH ARC: DESCENDANTS</text>
    </g>

    <g id="cartouche-br" transform="translate(2912, 2670)">
      <text x="0" y="24" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="#D89C56" letter-spacing="2.8">PRINT SPECIFICATION</text>
      <line x1="-310" y1="40" x2="0" y2="40" stroke="#D89C56" stroke-width="1.1" />
      <text x="0" y="72" text-anchor="end" font-family="${PRINT_SERIF_FONT}" font-size="20" font-weight="600" fill="#FCF9F2">${esc(physicalSizeLabel)}</text>
      <text x="0" y="98" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="12.5" fill="#C9D4E3">VECTOR ARCHIVAL EDITION · 3000 × 3000 PX</text>
      <g transform="translate(-300, 122)">
        <rect x="0" y="0" width="100" height="7" fill="#D89C56" />
        <rect x="100" y="0" width="100" height="7" fill="none" stroke="#D89C56" stroke-width="1.2" />
        <rect x="200" y="0" width="100" height="7" fill="#D89C56" />
        <text x="0" y="24" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#D89C56">0"</text>
        <text x="100" y="24" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#D89C56">1"</text>
        <text x="200" y="24" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#D89C56">2"</text>
        <text x="300" y="24" text-anchor="end" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="#D89C56">3" AT 1:1</text>
      </g>
      ${renderBuiltWithKinloomBadge({ x: -196, y: 178, dark: true, scale: 1.5 })}
    </g>
  </svg>`;
}
