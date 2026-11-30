import type { ArchivalWallPrintPalette, PrintBranchPalette } from './types.js';

export interface PrintPaletteBranchSwatch {
  readonly main: string;
  readonly soft: string;
  readonly light: string;
  readonly darkAccent: string;
  readonly tint: string;
}

export interface PrintPaletteTheme {
  readonly id: ArchivalWallPrintPalette;
  readonly dark: boolean;
  readonly editionNote: string;
  readonly sheetBg: string;
  readonly sheetAltBg: string;
  readonly vellumStops: readonly [string, string, string];
  readonly skyStops: readonly [string, string, string, string];
  readonly medallionStops: readonly [string, string];
  readonly plotBg: string;
  readonly cardBg: string;
  readonly cardHeroBg: string;
  readonly panelBg: string;
  readonly pillBg: string;
  readonly pillStroke: string;
  readonly matBg: string;
  readonly matBevelOuter: string;
  readonly matBevelInner: string;
  readonly ink: string;
  readonly inkStrong: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly accent: string;
  readonly accentSecondary: string;
  readonly gold: string;
  readonly goldBright: string;
  readonly goldPale: string;
  readonly rubric: string;
  readonly rubricFill: string;
  readonly ruleStrong: string;
  readonly ruleAccent: string;
  readonly ruleMuted: string;
  readonly ruleSubtle: string;
  readonly gridCentury: string;
  readonly gridHalf: string;
  readonly gridDecade: string;
  readonly eraEven: string;
  readonly eraOdd: string;
  readonly eraPeak: string;
  readonly eraPeakHalo: string;
  readonly halo: string;
  readonly plotHalo: string;
  readonly shadowColor: string;
  readonly shadowOpacity: number;
  readonly grainMatrix: string;
  readonly portraitFilterMatrix: string;
  readonly photoFilterMatrix: string;
  readonly mapWaterBg: string;
  readonly mapLakeFill: string;
  readonly mapLakeStroke: string;
  readonly mapRiverStroke: string;
  readonly mapLandFill: string;
  readonly mapLandStroke: string;
  readonly mapBorderStroke: string;
  readonly mapInsetLandFill: string;
  readonly bandEvenTint: string;
  readonly bandOddTint: string;
  readonly bandAccents: readonly string[];
  readonly branchSwatches: readonly PrintPaletteBranchSwatch[];
  readonly badgePrimary: string;
  readonly badgeAccent: string;
}

const PARCHMENT_THEME: PrintPaletteTheme = {
  id: 'parchment',
  dark: false,
  editionNote: 'Printed on Warm Rag',
  sheetBg: '#F5EFE2',
  sheetAltBg: '#FAF6EC',
  vellumStops: ['#FAF5E9', '#F5EFE2', '#EAE0CC'],
  skyStops: ['#FAF5E9', '#F5EFE2', '#EFE6D2', '#E5D9C0'],
  medallionStops: ['#FFFDF8', '#F2E9D6'],
  plotBg: '#FCF9F2',
  cardBg: '#FCF9F2',
  cardHeroBg: '#FFFDF8',
  panelBg: '#FAF5EA',
  pillBg: '#F6F0E3',
  pillStroke: '#DFD2BA',
  matBg: '#EFE7D6',
  matBevelOuter: '#7A6850',
  matBevelInner: '#C9B99B',
  ink: '#1B2A41',
  inkStrong: '#142136',
  inkSecondary: '#4A3D2E',
  inkMuted: '#5D4F41',
  accent: '#7A4612',
  accentSecondary: '#8C6D46',
  gold: '#B57A2B',
  goldBright: '#D89C56',
  goldPale: '#FBF3DF',
  rubric: '#7F231B',
  rubricFill: '#A62D22',
  ruleStrong: '#1B2A41',
  ruleAccent: '#7A4612',
  ruleMuted: '#B7A68D',
  ruleSubtle: '#D4C7B2',
  gridCentury: '#7A6347',
  gridHalf: '#B29C7D',
  gridDecade: '#D3C5AE',
  eraEven: '#EFE7D6',
  eraOdd: '#F8F3E8',
  eraPeak: '#D8B074',
  eraPeakHalo: '#F2DFD8',
  halo: '#F5EFE2',
  plotHalo: '#FCF9F2',
  shadowColor: '#1B2A41',
  shadowOpacity: 0.11,
  grainMatrix: '0 0 0 0 0.35  0 0 0 0 0.27  0 0 0 0 0.16  0 0 0 0.030 0',
  portraitFilterMatrix: '0.39 0.72 0.17 0 0.02  0.34 0.65 0.15 0 0.01  0.26 0.50 0.13 0 0  0 0 0 1 0',
  photoFilterMatrix: '0.95 0.08 0.02 0 0.01  0.05 0.90 0.03 0 0.005  0.02 0.06 0.78 0 0  0 0 0 1 0',
  mapWaterBg: '#EBF0F2',
  mapLakeFill: '#DCE6EC',
  mapLakeStroke: '#95AAB8',
  mapRiverStroke: '#8BA5B5',
  mapLandFill: '#F4EDE0',
  mapLandStroke: '#9F9078',
  mapBorderStroke: '#CBBFA5',
  mapInsetLandFill: '#EFE8D7',
  bandEvenTint: '#FBF7EE',
  bandOddTint: '#F5EFE2',
  bandAccents: ['#2B425B', '#6C4B2C', '#3B5849', '#8D521B', '#2B5343', '#1B2A41', '#7F231B', '#5A3B5E'],
  branchSwatches: [
    { main: '#1B2A41', soft: '#354D6E', light: '#DCE3EC', darkAccent: '#9CC0E8', tint: '#EDF1F6' },
    { main: '#7A4612', soft: '#A56A2E', light: '#EFE3D3', darkAccent: '#D89C56', tint: '#F6EFE6' },
    { main: '#355E4E', soft: '#55826F', light: '#DCE8E2', darkAccent: '#8BBFA8', tint: '#EDF4F0' },
    { main: '#5E3D5C', soft: '#825F80', light: '#E7DDE6', darkAccent: '#C79EC4', tint: '#F3EDF3' },
    { main: '#2C4C6B', soft: '#517394', light: '#DFE8F0', darkAccent: '#8AB8E0', tint: '#ECF2F7' },
    { main: '#7F3524', soft: '#A85643', light: '#F0DFDA', darkAccent: '#E09A88', tint: '#F7EFEA' },
  ],
  badgePrimary: '#1B2A41',
  badgeAccent: '#7A4612',
};

const NOCTURNE_THEME: PrintPaletteTheme = {
  id: 'nocturne',
  dark: true,
  editionNote: 'Nocturnal Indigo & Brass Edition',
  sheetBg: '#0E1728',
  sheetAltBg: '#101B2E',
  vellumStops: ['#1A2B45', '#121F34', '#0A1220'],
  skyStops: ['#223654', '#1B2A41', '#121E32', '#0A101C'],
  medallionStops: ['#1D304C', '#0C1524'],
  plotBg: '#132035',
  cardBg: '#182842',
  cardHeroBg: '#1F3354',
  panelBg: '#15233A',
  pillBg: '#16263E',
  pillStroke: '#354E73',
  matBg: '#0A1220',
  matBevelOuter: '#D89C56',
  matBevelInner: '#4F698E',
  ink: '#FCF9F2',
  inkStrong: '#FFFFFF',
  inkSecondary: '#D5DFEC',
  inkMuted: '#B6C7DD',
  accent: '#F6D191',
  accentSecondary: '#D89C56',
  gold: '#D89C56',
  goldBright: '#F6D191',
  goldPale: '#2B4063',
  rubric: '#F5A598',
  rubricFill: '#D46858',
  ruleStrong: '#D89C56',
  ruleAccent: '#F6D191',
  ruleMuted: '#465F82',
  ruleSubtle: '#2A3E5C',
  gridCentury: '#7894BA',
  gridHalf: '#4D678B',
  gridDecade: '#2B3E5B',
  eraEven: '#182944',
  eraOdd: '#14233A',
  eraPeak: '#D89C56',
  eraPeakHalo: '#1D293B',
  halo: '#0E1728',
  plotHalo: '#132035',
  shadowColor: '#040811',
  shadowOpacity: 0.42,
  grainMatrix: '0 0 0 0 0.85  0 0 0 0 0.82  0 0 0 0 0.74  0 0 0 0.022 0',
  portraitFilterMatrix: '0.44 0.66 0.16 0 0.04  0.39 0.60 0.15 0 0.03  0.32 0.50 0.18 0 0.04  0 0 0 1 0',
  photoFilterMatrix: '0.82 0.14 0.04 0 0.02  0.08 0.80 0.08 0 0.02  0.06 0.12 0.78 0 0.04  0 0 0 1 0',
  mapWaterBg: '#0C1626',
  mapLakeFill: '#101E33',
  mapLakeStroke: '#38557A',
  mapRiverStroke: '#577BA8',
  mapLandFill: '#1A2B45',
  mapLandStroke: '#557299',
  mapBorderStroke: '#324A6B',
  mapInsetLandFill: '#16253D',
  bandEvenTint: '#16253D',
  bandOddTint: '#121F34',
  bandAccents: ['#9CC0E8', '#F0B86E', '#8FD0B5', '#F6D191', '#82C9B5', '#B8D4F2', '#F5A598', '#D8AED5'],
  branchSwatches: [
    { main: '#9CC0E8', soft: '#78A3D4', light: '#243B5C', darkAccent: '#B8D4F2', tint: '#172740' },
    { main: '#F0B86E', soft: '#D89C56', light: '#3A2F24', darkAccent: '#F6D191', tint: '#1E2738' },
    { main: '#8FD0B5', soft: '#6BB596', light: '#1F3A36', darkAccent: '#A6DEC7', tint: '#162A36' },
    { main: '#D8AED5', soft: '#B88AB5', light: '#34283F', darkAccent: '#E6C4E3', tint: '#1D243B' },
    { main: '#88C4EA', soft: '#64A6D1', light: '#1F364F', darkAccent: '#A8D7F5', tint: '#162940' },
    { main: '#F2A999', soft: '#D48473', light: '#3B272B', darkAccent: '#F7BFB2', tint: '#202538' },
  ],
  badgePrimary: '#FCF9F2',
  badgeAccent: '#D89C56',
};

const BLUEPRINT_THEME: PrintPaletteTheme = {
  id: 'blueprint',
  dark: true,
  editionNote: 'Prussian Cyanotype Edition',
  sheetBg: '#0D2B45',
  sheetAltBg: '#0F304D',
  vellumStops: ['#16446B', '#0F3352', '#092035'],
  skyStops: ['#1C517C', '#143E63', '#0E2E4B', '#081B2E'],
  medallionStops: ['#1A4C77', '#0B253D'],
  plotBg: '#113555',
  cardBg: '#164268',
  cardHeroBg: '#1C4E7A',
  panelBg: '#133B5E',
  pillBg: '#143E63',
  pillStroke: '#467FA8',
  matBg: '#092035',
  matBevelOuter: '#DCEEFF',
  matBevelInner: '#5E9AC4',
  ink: '#F5FAFF',
  inkStrong: '#FFFFFF',
  inkSecondary: '#D6EBFA',
  inkMuted: '#B8DAF2',
  accent: '#F5CE85',
  accentSecondary: '#9AD4FF',
  gold: '#9AD4FF',
  goldBright: '#F5CE85',
  goldPale: '#235987',
  rubric: '#F9BE9B',
  rubricFill: '#DF8455',
  ruleStrong: '#DCEEFF',
  ruleAccent: '#9AD4FF',
  ruleMuted: '#538AB3',
  ruleSubtle: '#2C618A',
  gridCentury: '#8AC5EB',
  gridHalf: '#5590BA',
  gridDecade: '#2B5E85',
  eraEven: '#164268',
  eraOdd: '#12395B',
  eraPeak: '#8ED1FC',
  eraPeakHalo: '#184468',
  halo: '#0D2B45',
  plotHalo: '#113555',
  shadowColor: '#041322',
  shadowOpacity: 0.42,
  grainMatrix: '0 0 0 0 0.82  0 0 0 0 0.90  0 0 0 0 0.98  0 0 0 0.025 0',
  portraitFilterMatrix: '0.18 0.46 0.14 0 0.05  0.26 0.62 0.18 0 0.10  0.34 0.74 0.24 0 0.18  0 0 0 1 0',
  photoFilterMatrix: '0.22 0.48 0.14 0 0.05  0.30 0.64 0.18 0 0.10  0.38 0.76 0.24 0 0.18  0 0 0 1 0',
  mapWaterBg: '#0A2339',
  mapLakeFill: '#0E2D49',
  mapLakeStroke: '#4B86B0',
  mapRiverStroke: '#73B1DC',
  mapLandFill: '#17466E',
  mapLandStroke: '#6FA9D2',
  mapBorderStroke: '#3D759E',
  mapInsetLandFill: '#143E62',
  bandEvenTint: '#153F65',
  bandOddTint: '#113555',
  bandAccents: ['#F5FAFF', '#F5CE85', '#9AE6CE', '#9AD4FF', '#B4E8D8', '#DCEEFF', '#F9BE9B', '#E5C1F5'],
  branchSwatches: [
    { main: '#F5FAFF', soft: '#9AD4FF', light: '#235680', darkAccent: '#FFFFFF', tint: '#164268' },
    { main: '#F5CE85', soft: '#DFB364', light: '#384D63', darkAccent: '#FFE0A3', tint: '#194569' },
    { main: '#9AE6CE', soft: '#72C7AC', light: '#1E5262', darkAccent: '#BAEFE0', tint: '#154463' },
    { main: '#E5C1F5', soft: '#C29AD4', light: '#2E466E', darkAccent: '#F0D6FC', tint: '#1B426B' },
    { main: '#9AD4FF', soft: '#6EB5E8', light: '#1E4E78', darkAccent: '#C2E5FF', tint: '#16446E' },
    { main: '#F9BE9B', soft: '#DF9870', light: '#3A4663', darkAccent: '#FFD3BA', tint: '#1D4366' },
  ],
  badgePrimary: '#F5FAFF',
  badgeAccent: '#F5CE85',
};

const PALETTE_THEMES: Readonly<Record<ArchivalWallPrintPalette, PrintPaletteTheme>> = {
  parchment: PARCHMENT_THEME,
  nocturne: NOCTURNE_THEME,
  blueprint: BLUEPRINT_THEME,
};

export function getArchivalWallPrintPaletteTheme(palette: ArchivalWallPrintPalette): PrintPaletteTheme {
  return PALETTE_THEMES[palette];
}

export function resolveBranchPaletteForTheme(
  branch: PrintBranchPalette,
  branchIdx: number,
  theme: PrintPaletteTheme
): PrintBranchPalette {
  if (theme.id === 'parchment') {
    return branch;
  }
  const swatch = theme.branchSwatches[branchIdx % theme.branchSwatches.length] as PrintPaletteBranchSwatch;
  return {
    key: branch.key,
    label: branch.label,
    ...swatch,
  };
}

export function buildThemeBranchMap(
  branches: readonly PrintBranchPalette[],
  theme: PrintPaletteTheme
): {
  readonly branches: readonly PrintBranchPalette[];
  readonly branchByKey: ReadonlyMap<string, PrintBranchPalette>;
} {
  if (theme.id === 'parchment') {
    const map = new Map<string, PrintBranchPalette>();
    for (const b of branches) {
      map.set(b.key, b);
    }
    return { branches, branchByKey: map };
  }
  const adapted = branches.map((b, idx) => resolveBranchPaletteForTheme(b, idx, theme));
  const map = new Map<string, PrintBranchPalette>();
  for (const b of adapted) {
    map.set(b.key, b);
  }
  return { branches: adapted, branchByKey: map };
}
