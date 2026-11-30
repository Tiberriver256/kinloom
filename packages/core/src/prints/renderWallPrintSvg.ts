import type { ArchiveBundle } from '../schemas/entities.js';
import { getArchivalWallPrintPaletteTheme, type PrintPaletteTheme } from './palettes.js';
import { preparePrintArchive } from './preparePrintArchive.js';
import { renderBraidedLithographSvg } from './renderBraidedLithograph.js';
import { renderCanterburyRollSvg } from './renderCanterburyRoll.js';
import { renderCelestialAstrolabeSvg } from './renderCelestialAstrolabe.js';
import { renderPriestleyChartSvg } from './renderPriestleyChart.js';
import { renderSpacetimeTapestrySvg } from './renderSpacetimeTapestry.js';
import { esc, PRINT_MONO_FONT, resolveOutputDimensions, TNUM_ATTR } from './svgHelpers.js';
import type {
  ArchivalWallPrintOptions,
  ArchivalWallPrintPalette,
  ArchivalWallPrintPreset,
  ArchivalWallPrintPresetMeta,
  ArchivalWallPrintResult,
  ArchivalWallPrintSize,
} from './types.js';
import { ARCHIVAL_WALL_PRINT_PRESETS } from './types.js';

const DEFAULT_SIZE_BY_PRESET: Readonly<Record<ArchivalWallPrintPreset, ArchivalWallPrintSize>> = {
  'spacetime-tapestry': '48x30',
  'canterbury-roll': '24x36',
  'priestley-biography': '36x24',
  'celestial-astrolabe': '30x30',
  'braided-lithograph': '36x24',
};

const NATIVE_PLATE_DIMENSIONS: Readonly<
  Record<ArchivalWallPrintPreset, { readonly plateW: number; readonly plateH: number }>
> = {
  'spacetime-tapestry': { plateW: 4800, plateH: 3000 },
  'canterbury-roll': { plateW: 2400, plateH: 3600 },
  'priestley-biography': { plateW: 3600, plateH: 2400 },
  'celestial-astrolabe': { plateW: 3000, plateH: 3000 },
  'braided-lithograph': { plateW: 3600, plateH: 2400 },
};

interface SheetMountPlan {
  readonly sameAspect: boolean;
  readonly openX: number;
  readonly openY: number;
  readonly openW: number;
  readonly openH: number;
  readonly plateScale: number;
  readonly platePxPerInch: number;
}

function computeSheetMountPlan(
  plateW: number,
  plateH: number,
  sheetW: number,
  sheetH: number,
  widthIn: number
): SheetMountPlan {
  const sameAspect = Math.abs(sheetW / sheetH - plateW / plateH) < 0.008;
  if (sameAspect) {
    const plateScale = sheetW / plateW;
    return {
      sameAspect: true,
      openX: 0,
      openY: 0,
      openW: sheetW,
      openH: sheetH,
      plateScale,
      platePxPerInch: plateW / widthIn,
    };
  }

  const minMatPad = Math.round(Math.min(sheetW, sheetH) * 0.044);
  const availW = sheetW - minMatPad * 2;
  const availH = sheetH - minMatPad * 2.08;
  const plateScale = Math.min(availW / plateW, availH / plateH);
  const openW = plateW * plateScale;
  const openH = plateH * plateScale;
  const openX = (sheetW - openW) / 2;
  const extraH = sheetH - openH;
  // Classical museum passe-partout optical balance: 44% top margin, 56% bottom margin
  const openY = Math.max(minMatPad, extraH * 0.44);
  const sheetPxPerInch = sheetW / widthIn;

  return {
    sameAspect: false,
    openX,
    openY,
    openW,
    openH,
    plateScale,
    platePxPerInch: sheetPxPerInch / plateScale,
  };
}

function applySameAspectOutputDimensions(svg: string, widthPx: number, heightPx: number): string {
  return svg
    .replace(/\bwidth="[^"]+"/, `width="${widthPx}"`)
    .replace(/\bheight="[^"]+"/, `height="${heightPx}"`);
}

function extractInnerSvgBody(svg: string): string {
  return svg.replace(/^\s*<svg\b[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
}

function composePassePartoutSheetSvg(options: {
  readonly rawPlateSvg: string;
  readonly plateW: number;
  readonly plateH: number;
  readonly sheetW: number;
  readonly sheetH: number;
  readonly plan: SheetMountPlan;
  readonly theme: PrintPaletteTheme;
  readonly presetMeta: ArchivalWallPrintPresetMeta;
  readonly archiveTitle: string;
  readonly physicalSizeLabel: string;
}): string {
  const {
    rawPlateSvg,
    plateW,
    plateH,
    sheetW,
    sheetH,
    plan,
    theme,
    presetMeta,
    archiveTitle,
    physicalSizeLabel,
  } = options;
  const innerBody = extractInnerSvgBody(rawPlateSvg);
  const { openX, openY, openW, openH } = plan;

  const bottomSpace = sheetH - 36 - (openY + openH + 10);
  const matInscription =
    bottomSpace >= 76
      ? `<text x="${(sheetW / 2).toFixed(1)}" dx="1.8" y="${(openY + openH + 10 + bottomSpace * 0.56).toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${Math.max(11, Math.min(15, Math.round(Math.min(sheetW, sheetH) * 0.0052)))}" font-weight="500" fill="${theme.inkMuted}" letter-spacing="3.2" opacity="0.82" ${TNUM_ATTR}>PLATE ${esc(presetMeta.plateNumber)} · ${esc(archiveTitle.toUpperCase())} · ${esc(physicalSizeLabel.toUpperCase())}</text>`
      : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheetW} ${sheetH}" width="${sheetW}" height="${sheetH}">
  <defs>
    <filter id="sheetMatGrain" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.68" numOctaves="3" stitchTiles="stitch" result="noise" />
      <feColorMatrix type="matrix" values="${theme.grainMatrix}" in="noise" result="coloredNoise" />
      <feComposite in="coloredNoise" in2="SourceGraphic" operator="over" />
    </filter>
  </defs>
  <rect width="${sheetW}" height="${sheetH}" fill="${theme.matBg}" />
  <rect width="${sheetW}" height="${sheetH}" fill="transparent" filter="url(#sheetMatGrain)" opacity="0.72" />
  <rect x="26" y="26" width="${sheetW - 52}" height="${sheetH - 52}" fill="none" stroke="${theme.ruleStrong}" stroke-width="2.2" opacity="0.84" />
  <rect x="36" y="36" width="${sheetW - 72}" height="${sheetH - 72}" fill="none" stroke="${theme.matBevelOuter}" stroke-width="0.95" opacity="0.68" />
  <rect x="${(openX - 10).toFixed(1)}" y="${(openY - 10).toFixed(1)}" width="${(openW + 20).toFixed(1)}" height="${(openH + 20).toFixed(1)}" fill="${theme.cardBg}" fill-opacity="0.34" stroke="${theme.matBevelOuter}" stroke-width="1.6" />
  <rect x="${(openX - 3.5).toFixed(1)}" y="${(openY - 3.5).toFixed(1)}" width="${(openW + 7).toFixed(1)}" height="${(openH + 7).toFixed(1)}" fill="none" stroke="${theme.matBevelInner}" stroke-width="0.9" />
  <svg x="${openX.toFixed(1)}" y="${openY.toFixed(1)}" width="${openW.toFixed(1)}" height="${openH.toFixed(1)}" viewBox="0 0 ${plateW} ${plateH}">
    ${innerBody}
  </svg>
  ${matInscription}
</svg>`;
}

export function renderArchivalWallPrint(
  bundle: ArchiveBundle,
  options: ArchivalWallPrintOptions = {}
): ArchivalWallPrintResult {
  const preset: ArchivalWallPrintPreset = options.preset ?? 'spacetime-tapestry';
  const presetMeta = getArchivalWallPrintPresetMeta(preset);
  const palette: ArchivalWallPrintPalette = options.palette ?? presetMeta.defaultPalette;
  const theme = getArchivalWallPrintPaletteTheme(palette);

  const defaultSize = DEFAULT_SIZE_BY_PRESET[preset];
  const { physicalSize, physicalSizeLabel, widthIn, widthPx, heightPx } = resolveOutputDimensions(
    options.size,
    defaultSize
  );
  const { plateW, plateH } = NATIVE_PLATE_DIMENSIONS[preset];
  const plan = computeSheetMountPlan(plateW, plateH, widthPx, heightPx, widthIn);

  const prepared = options.preparedArchive ?? preparePrintArchive(bundle, options);

  let rawSvg: string;
  switch (preset) {
    case 'canterbury-roll':
      rawSvg = renderCanterburyRollSvg(prepared, physicalSizeLabel, theme);
      break;
    case 'priestley-biography':
      rawSvg = renderPriestleyChartSvg(prepared, physicalSizeLabel, theme);
      break;
    case 'celestial-astrolabe':
      rawSvg = renderCelestialAstrolabeSvg(prepared, physicalSizeLabel, theme, {
        outWidthPx: widthPx,
        outHeightPx: heightPx,
        platePxPerInch: plan.platePxPerInch,
      });
      break;
    case 'braided-lithograph':
      rawSvg = renderBraidedLithographSvg(prepared, physicalSizeLabel, theme, plan.platePxPerInch);
      break;
    default:
      rawSvg = renderSpacetimeTapestrySvg(prepared, physicalSizeLabel, theme, plan.platePxPerInch);
      break;
  }

  let svg: string;
  if (plan.sameAspect) {
    svg =
      widthPx === plateW && heightPx === plateH
        ? rawSvg
        : applySameAspectOutputDimensions(rawSvg, widthPx, heightPx);
  } else {
    svg = composePassePartoutSheetSvg({
      rawPlateSvg: rawSvg,
      plateW,
      plateH,
      sheetW: widthPx,
      sheetH: heightPx,
      plan,
      theme,
      presetMeta,
      archiveTitle: prepared.title,
      physicalSizeLabel,
    });
  }

  return {
    preset,
    palette,
    svg,
    widthPx,
    heightPx,
    physicalSize,
    physicalSizeLabel,
    stats: prepared.stats,
  };
}

export function getArchivalWallPrintPresetMeta(preset: ArchivalWallPrintPreset): ArchivalWallPrintPresetMeta {
  return ARCHIVAL_WALL_PRINT_PRESETS.find((p) => p.id === preset) as ArchivalWallPrintPresetMeta;
}
