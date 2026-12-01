import type { ArchiveEvent, Person, Place } from '../schemas/entities.js';

export type ArchivalWallPrintPreset =
  | 'spacetime-tapestry'
  | 'canterbury-roll'
  | 'priestley-biography'
  | 'celestial-astrolabe'
  | 'braided-lithograph';

export type ArchivalWallPrintSize = '18x24' | '24x36' | '36x24' | '30x30' | '48x30' | 'a2';

export type ArchivalWallPrintPalette = 'parchment' | 'nocturne' | 'blueprint';

export interface ArchivalWallPrintPaletteMeta {
  readonly id: ArchivalWallPrintPalette;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly darkTheme: boolean;
}

export interface ArchivalWallPrintPresetMeta {
  readonly id: ArchivalWallPrintPreset;
  readonly plateNumber: string;
  readonly title: string;
  readonly subtitle: string;
  readonly historicalInspiration: string;
  readonly recommendedSize: ArchivalWallPrintSize;
  readonly defaultPalette: ArchivalWallPrintPalette;
  readonly darkTheme: boolean;
}

export interface ArchivalWallPrintSizeSpec {
  readonly id: ArchivalWallPrintSize;
  readonly widthIn: number;
  readonly heightIn: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly label: string;
}

export const ARCHIVAL_WALL_PRINT_PALETTES: readonly ArchivalWallPrintPaletteMeta[] = [
  {
    id: 'parchment',
    label: 'Warm Rag Vellum',
    shortLabel: 'Parchment',
    description: 'Warm archival rag paper with deep iron-gall & burnished ochre inks',
    darkTheme: false,
  },
  {
    id: 'nocturne',
    label: 'Nocturnal Indigo & Brass',
    shortLabel: 'Nocturne',
    description: 'Midnight celestial observatory ground with ivory & gilded brass linework',
    darkTheme: true,
  },
  {
    id: 'blueprint',
    label: 'Prussian Cyanotype',
    shortLabel: 'Blueprint',
    description: '1842 Herschel ferric-ferrocyanide architectural blue with cotton-white & chalk-gold ink',
    darkTheme: true,
  },
];

export const ARCHIVAL_WALL_PRINT_SIZES: Readonly<Record<ArchivalWallPrintSize, ArchivalWallPrintSizeSpec>> = {
  '18x24': {
    id: '18x24',
    widthIn: 18,
    heightIn: 24,
    widthPx: 1800,
    heightPx: 2400,
    label: '18″ × 24″ Gallery Frame',
  },
  '24x36': {
    id: '24x36',
    widthIn: 24,
    heightIn: 36,
    widthPx: 2400,
    heightPx: 3600,
    label: '24″ × 36″ Vertical Roll',
  },
  '36x24': {
    id: '36x24',
    widthIn: 36,
    heightIn: 24,
    widthPx: 3600,
    heightPx: 2400,
    label: '36″ × 24″ Landscape Sheet',
  },
  '30x30': {
    id: '30x30',
    widthIn: 30,
    heightIn: 30,
    widthPx: 3000,
    heightPx: 3000,
    label: '30″ × 30″ Square Plate',
  },
  '48x30': {
    id: '48x30',
    widthIn: 48,
    heightIn: 30,
    widthPx: 4800,
    heightPx: 3000,
    label: '48″ × 30″ Panoramic Atlas',
  },
  a2: {
    id: 'a2',
    widthIn: 16.54,
    heightIn: 23.39,
    widthPx: 1654,
    heightPx: 2339,
    label: 'A2 Archival Sheet (420 × 594\u00A0mm)',
  },
};

export const ARCHIVAL_WALL_PRINT_PRESETS: readonly ArchivalWallPrintPresetMeta[] = [
  {
    id: 'spacetime-tapestry',
    plateNumber: 'V',
    title: 'Space–Time Tapestry',
    subtitle: 'Minard & Marey migration atlas with place bands, events, and photo frieze',
    historicalInspiration: 'After Minard (1869), Marey (1885) & Adams (1871)',
    recommendedSize: '48x30',
    defaultPalette: 'parchment',
    darkTheme: false,
  },
  {
    id: 'canterbury-roll',
    plateNumber: 'I',
    title: 'Roll of Descent',
    subtitle: 'Illuminated vertical pedigree scroll with medallion cameos and marginalia',
    historicalInspiration: 'After the fifteenth-century Canterbury Roll & UPenn Ms. Roll 1066',
    recommendedSize: '24x36',
    defaultPalette: 'parchment',
    darkTheme: false,
  },
  {
    id: 'priestley-biography',
    plateNumber: 'II',
    title: 'Chart of Biography',
    subtitle: 'Copperplate chronological lifespans grouped by family branch',
    historicalInspiration: 'After Joseph Priestley (1765)',
    recommendedSize: '36x24',
    defaultPalette: 'parchment',
    darkTheme: false,
  },
  {
    id: 'celestial-astrolabe',
    plateNumber: 'III',
    title: 'Celestial Ahnentafel',
    subtitle: 'Nocturnal indigo & brass orbital astrolabe centered on a focal union',
    historicalInspiration: 'After eighteenth-century German Ahnentafeln & Cellarius Celestial Atlases',
    recommendedSize: '30x30',
    defaultPalette: 'nocturne',
    darkTheme: true,
  },
  {
    id: 'braided-lithograph',
    plateNumber: 'IV',
    title: 'Braided Lithograph',
    subtitle: 'Left-to-right architectural warp-and-weft lineage with generational census',
    historicalInspiration: 'Kinloom Signature Architectural Loom Lithograph',
    recommendedSize: '36x24',
    defaultPalette: 'parchment',
    darkTheme: false,
  },
];

export interface ArchivalWallPrintOptions {
  readonly preset?: ArchivalWallPrintPreset | undefined;
  readonly size?: ArchivalWallPrintSize | undefined;
  readonly palette?: ArchivalWallPrintPalette | undefined;
  readonly focalPersonId?: string | undefined;
  readonly archiveTitle?: string | undefined;
  readonly archiveSubtitle?: string | undefined;
  readonly includePortraits?: boolean | undefined;
  readonly includeEvents?: boolean | undefined;
  readonly mediaBaseUrl?: string | undefined;
  readonly portraitDataUris?: Readonly<Record<string, string>> | undefined;
  readonly placePhotoDataUris?: Readonly<Record<string, string>> | undefined;
  readonly branchLabels?: Readonly<Record<string, string>> | undefined;
  readonly preparedArchive?: PreparedPrintArchive | undefined;
}

export interface ArchivalWallPrintStats {
  readonly peopleCount: number;
  readonly generationsCount: number;
  readonly placesCount: number;
  readonly spansCount: number;
  readonly eventsCount: number;
  readonly portraitsCount: number;
  readonly redactedCount: number;
}

export interface ArchivalWallPrintResult {
  readonly preset: ArchivalWallPrintPreset;
  readonly palette: ArchivalWallPrintPalette;
  readonly svg: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly physicalSize: ArchivalWallPrintSize;
  readonly physicalSizeLabel: string;
  readonly stats: ArchivalWallPrintStats;
}

export interface PrintBranchPalette {
  readonly key: string;
  readonly label: string;
  readonly main: string;
  readonly soft: string;
  readonly light: string;
  readonly darkAccent: string;
  readonly tint: string;
}

export interface PrintPerson {
  readonly raw: Person;
  readonly id: string;
  readonly fullName: string;
  readonly surname: string;
  readonly branchKey: string;
  readonly generation: number;
  readonly birthYear: number | null;
  readonly deathYear: number | null;
  readonly birthApprox: boolean;
  readonly deathApprox: boolean;
  readonly lifespanLabel: string;
  readonly parents: readonly string[];
  readonly children: readonly string[];
  readonly spouses: readonly string[];
  readonly portraitHref: string | null;
  readonly placeId: string | null;
  readonly placeName: string;
  readonly isFocal: boolean;
  readonly isFocalSpouse: boolean;
  readonly isDirectLine: boolean;
  readonly isDirectAncestor: boolean;
  readonly isDirectDescendant: boolean;
  readonly isSpouseAncestor: boolean;
}

export interface PrintPlaceBand {
  readonly id: string;
  readonly roman: string;
  readonly title: string;
  readonly subtitle: string;
  readonly centroid: { readonly lat: number; readonly lng: number } | null;
  readonly tint: string;
  readonly accent: string;
  readonly placeIds: ReadonlySet<string>;
}

export interface PrintTrajectorySegment {
  readonly bandId: string;
  readonly startYear: number;
  readonly endYear: number;
}

export interface PrintTrajectory {
  readonly person: PrintPerson;
  readonly segments: readonly PrintTrajectorySegment[];
  readonly spanCount: number;
}

export interface PrintMilestoneEvent {
  readonly event: ArchiveEvent;
  readonly id: string;
  readonly year: number;
  readonly shortTitle: string;
  readonly subtitle: string;
  readonly personId: string | null;
  readonly bandId: string;
  readonly emphasis: boolean;
}

export interface PrintPlaceFriezeItem {
  readonly placeId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly year: number;
  readonly dateLabel: string;
  readonly bandId: string;
  readonly photoHref: string;
}

export interface PreparedPrintArchive {
  readonly title: string;
  readonly subtitle: string;
  readonly people: readonly PrintPerson[];
  readonly byId: ReadonlyMap<string, PrintPerson>;
  readonly placesById: ReadonlyMap<string, Place>;
  readonly branches: readonly PrintBranchPalette[];
  readonly branchByKey: ReadonlyMap<string, PrintBranchPalette>;
  readonly spousePairs: readonly (readonly [string, string])[];
  readonly parentChildEdges: readonly (readonly [string, string])[];
  readonly focalPerson: PrintPerson | null;
  readonly focalSpouse: PrintPerson | null;
  readonly yearMin: number;
  readonly yearMax: number;
  readonly minBirth: number | null;
  readonly maxDeath: number | null;
  readonly generationsCount: number;
  readonly placeBands: readonly PrintPlaceBand[];
  readonly trajectories: ReadonlyMap<string, PrintTrajectory>;
  readonly migrationTransitions: number;
  readonly milestoneEvents: readonly PrintMilestoneEvent[];
  readonly placeFrieze: readonly PrintPlaceFriezeItem[];
  readonly marriageEvents: readonly { readonly year: number; readonly pair: readonly [string, string] }[];
  readonly stats: ArchivalWallPrintStats;
}
