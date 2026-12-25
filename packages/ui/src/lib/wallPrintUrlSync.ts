import {
  ARCHIVAL_WALL_PRINT_PALETTES,
  ARCHIVAL_WALL_PRINT_PRESETS,
  ARCHIVAL_WALL_PRINT_SIZES,
  type ArchivalWallPrintPalette,
  type ArchivalWallPrintPreset,
  type ArchivalWallPrintSize,
  getArchivalWallPrintPresetMeta,
} from '@kinloom/core';

export const WALL_PRINT_OPEN_QUERY_PARAM = 'print';
export const WALL_PRINT_PRESET_QUERY_PARAM = 'preset';
export const WALL_PRINT_PALETTE_QUERY_PARAM = 'palette';
export const WALL_PRINT_SIZE_QUERY_PARAM = 'size';
export const WALL_PRINT_FOCAL_QUERY_PARAM = 'focal';
export const WALL_PRINT_PORTRAITS_QUERY_PARAM = 'portraits';
export const WALL_PRINT_EVENTS_QUERY_PARAM = 'events';

export const WALL_PRINT_QUERY_PARAMS = [
  WALL_PRINT_OPEN_QUERY_PARAM,
  WALL_PRINT_PRESET_QUERY_PARAM,
  WALL_PRINT_PALETTE_QUERY_PARAM,
  WALL_PRINT_SIZE_QUERY_PARAM,
  WALL_PRINT_FOCAL_QUERY_PARAM,
  WALL_PRINT_PORTRAITS_QUERY_PARAM,
  WALL_PRINT_EVENTS_QUERY_PARAM,
] as const;

export const DEFAULT_WALL_PRINT_PRESET: ArchivalWallPrintPreset = 'spacetime-tapestry';

const ALLOWED_PRESETS: ReadonlySet<string> = new Set(ARCHIVAL_WALL_PRINT_PRESETS.map((preset) => preset.id));
const ALLOWED_PALETTES: ReadonlySet<string> = new Set(
  ARCHIVAL_WALL_PRINT_PALETTES.map((palette) => palette.id)
);
const ALLOWED_SIZES: ReadonlySet<string> = new Set(Object.keys(ARCHIVAL_WALL_PRINT_SIZES));

export interface WallPrintConfig {
  readonly preset: ArchivalWallPrintPreset;
  readonly palette: ArchivalWallPrintPalette;
  readonly size: ArchivalWallPrintSize;
  readonly focalPersonId: string;
  readonly includePortraits: boolean;
  readonly includeEvents: boolean;
}

export function isWallPrintOpenInSearchParams(searchParams: URLSearchParams): boolean {
  return searchParams.get(WALL_PRINT_OPEN_QUERY_PARAM)?.trim() === '1';
}

export function parseWallPrintPresetParam(raw: string | null): ArchivalWallPrintPreset {
  const trimmed = raw?.trim();
  if (trimmed && ALLOWED_PRESETS.has(trimmed)) {
    return trimmed as ArchivalWallPrintPreset;
  }
  return DEFAULT_WALL_PRINT_PRESET;
}

export function parseWallPrintPaletteParam(
  raw: string | null,
  fallback: ArchivalWallPrintPalette
): ArchivalWallPrintPalette {
  const trimmed = raw?.trim();
  if (trimmed && ALLOWED_PALETTES.has(trimmed)) {
    return trimmed as ArchivalWallPrintPalette;
  }
  return fallback;
}

export function parseWallPrintSizeParam(
  raw: string | null,
  fallback: ArchivalWallPrintSize
): ArchivalWallPrintSize {
  const trimmed = raw?.trim();
  if (trimmed && ALLOWED_SIZES.has(trimmed)) {
    return trimmed as ArchivalWallPrintSize;
  }
  return fallback;
}

export function parseWallPrintBooleanParam(raw: string | null, fallback = true): boolean {
  const trimmed = raw?.trim();
  if (trimmed === '0') {
    return false;
  }
  if (trimmed === '1') {
    return true;
  }
  return fallback;
}

/**
 * Parses and validates all wall print modal parameters from URL search params.
 * Living or redacted person IDs are excluded by validating `focal` (and fallback
 * `initialFocalPersonId`) strictly against `eligibleFocalIds`.
 */
export function parseWallPrintConfigFromSearchParams(params: {
  readonly searchParams: URLSearchParams;
  readonly eligibleFocalIds: ReadonlySet<string>;
  readonly initialFocalPersonId?: string | null | undefined;
}): WallPrintConfig {
  const { searchParams, eligibleFocalIds, initialFocalPersonId } = params;
  const preset = parseWallPrintPresetParam(searchParams.get(WALL_PRINT_PRESET_QUERY_PARAM));
  const presetMeta = getArchivalWallPrintPresetMeta(preset);
  const palette = parseWallPrintPaletteParam(
    searchParams.get(WALL_PRINT_PALETTE_QUERY_PARAM),
    presetMeta.defaultPalette
  );
  const size = parseWallPrintSizeParam(
    searchParams.get(WALL_PRINT_SIZE_QUERY_PARAM),
    presetMeta.recommendedSize
  );

  let focalPersonId = '';
  if (searchParams.has(WALL_PRINT_FOCAL_QUERY_PARAM)) {
    const rawFocal = searchParams.get(WALL_PRINT_FOCAL_QUERY_PARAM)?.trim() ?? '';
    focalPersonId = rawFocal && eligibleFocalIds.has(rawFocal) ? rawFocal : '';
  } else if (initialFocalPersonId && eligibleFocalIds.has(initialFocalPersonId)) {
    focalPersonId = initialFocalPersonId;
  }

  const includePortraits = parseWallPrintBooleanParam(
    searchParams.get(WALL_PRINT_PORTRAITS_QUERY_PARAM),
    true
  );
  const includeEvents = parseWallPrintBooleanParam(searchParams.get(WALL_PRINT_EVENTS_QUERY_PARAM), true);

  return {
    preset,
    palette,
    size,
    focalPersonId,
    includePortraits,
    includeEvents,
  };
}

export function openWallPrintSearchParams(current: URLSearchParams): URLSearchParams {
  if (isWallPrintOpenInSearchParams(current)) {
    return current;
  }
  const next = new URLSearchParams(current);
  next.set(WALL_PRINT_OPEN_QUERY_PARAM, '1');
  return next;
}

export function clearWallPrintSearchParams(current: URLSearchParams): URLSearchParams {
  const hasAny = WALL_PRINT_QUERY_PARAMS.some((key) => current.has(key));
  if (!hasAny) {
    return current;
  }
  const next = new URLSearchParams(current);
  for (const key of WALL_PRINT_QUERY_PARAMS) {
    next.delete(key);
  }
  return next;
}

export function applyWallPrintConfigToSearchParams(
  current: URLSearchParams,
  config: WallPrintConfig
): URLSearchParams {
  const next = new URLSearchParams(current);
  const presetMeta = getArchivalWallPrintPresetMeta(config.preset);

  next.set(WALL_PRINT_OPEN_QUERY_PARAM, '1');

  if (config.preset !== DEFAULT_WALL_PRINT_PRESET) {
    next.set(WALL_PRINT_PRESET_QUERY_PARAM, config.preset);
  } else {
    next.delete(WALL_PRINT_PRESET_QUERY_PARAM);
  }

  if (config.palette !== presetMeta.defaultPalette) {
    next.set(WALL_PRINT_PALETTE_QUERY_PARAM, config.palette);
  } else {
    next.delete(WALL_PRINT_PALETTE_QUERY_PARAM);
  }

  if (config.size !== presetMeta.recommendedSize) {
    next.set(WALL_PRINT_SIZE_QUERY_PARAM, config.size);
  } else {
    next.delete(WALL_PRINT_SIZE_QUERY_PARAM);
  }

  const cleanFocal = config.focalPersonId.trim();
  if (cleanFocal) {
    next.set(WALL_PRINT_FOCAL_QUERY_PARAM, cleanFocal);
  } else {
    next.delete(WALL_PRINT_FOCAL_QUERY_PARAM);
  }

  if (!config.includePortraits) {
    next.set(WALL_PRINT_PORTRAITS_QUERY_PARAM, '0');
  } else {
    next.delete(WALL_PRINT_PORTRAITS_QUERY_PARAM);
  }

  if (!config.includeEvents) {
    next.set(WALL_PRINT_EVENTS_QUERY_PARAM, '0');
  } else {
    next.delete(WALL_PRINT_EVENTS_QUERY_PARAM);
  }

  return next.toString() === current.toString() ? current : next;
}

/**
 * Builds a clean, token-free relative deep-link path for sharing the current
 * archival wall print studio configuration via ShareInviteModal.
 */
export function buildWallPrintDeepLinkPath(
  pathname: string,
  currentSearch: string,
  config: WallPrintConfig
): string {
  const parsed = new URL(pathname || '/', 'https://kinloom.local');
  const currentParams = new URLSearchParams(
    currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch
  );
  currentParams.delete('token');
  currentParams.delete('og');
  const nextParams = applyWallPrintConfigToSearchParams(currentParams, config);
  const serialized = nextParams.toString();
  return serialized ? `${parsed.pathname}?${serialized}` : parsed.pathname;
}
