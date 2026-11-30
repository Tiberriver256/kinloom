import type { ArchiveBundle } from '../schemas/entities.js';
import { preparePrintArchive } from './preparePrintArchive.js';
import { renderBraidedLithographSvg } from './renderBraidedLithograph.js';
import { renderCanterburyRollSvg } from './renderCanterburyRoll.js';
import { renderCelestialAstrolabeSvg } from './renderCelestialAstrolabe.js';
import { renderPriestleyChartSvg } from './renderPriestleyChart.js';
import { renderSpacetimeTapestrySvg } from './renderSpacetimeTapestry.js';
import { resolveOutputDimensions } from './svgHelpers.js';
import type {
  ArchivalWallPrintOptions,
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

function applyRequestedOutputDimensions(svg: string, widthPx: number, heightPx: number): string {
  return svg
    .replace(/\bwidth="[^"]+"/, `width="${widthPx}"`)
    .replace(/\bheight="[^"]+"/, `height="${heightPx}"`);
}

export function renderArchivalWallPrint(
  bundle: ArchiveBundle,
  options: ArchivalWallPrintOptions = {}
): ArchivalWallPrintResult {
  const preset: ArchivalWallPrintPreset = options.preset ?? 'spacetime-tapestry';
  const defaultSize = DEFAULT_SIZE_BY_PRESET[preset];
  const { physicalSize, physicalSizeLabel, widthPx, heightPx } = resolveOutputDimensions(
    options.size,
    defaultSize
  );

  const prepared = options.preparedArchive ?? preparePrintArchive(bundle, options);

  let rawSvg: string;
  switch (preset) {
    case 'canterbury-roll':
      rawSvg = renderCanterburyRollSvg(prepared, physicalSizeLabel);
      break;
    case 'priestley-biography':
      rawSvg = renderPriestleyChartSvg(prepared, physicalSizeLabel);
      break;
    case 'celestial-astrolabe':
      rawSvg = renderCelestialAstrolabeSvg(prepared, physicalSizeLabel);
      break;
    case 'braided-lithograph':
      rawSvg = renderBraidedLithographSvg(prepared, physicalSizeLabel);
      break;
    default:
      rawSvg = renderSpacetimeTapestrySvg(prepared, physicalSizeLabel);
      break;
  }

  const svg =
    physicalSize === defaultSize ? rawSvg : applyRequestedOutputDimensions(rawSvg, widthPx, heightPx);

  return {
    preset,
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
