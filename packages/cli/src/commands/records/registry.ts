import type { RecordHandler } from './runtime/types.js';

export type RecordCommandCategory =
  'federal-general' | 'state-archives' | 'international' | 'directories-guides' | 'media-ocr';

export interface RecordCommandCategoryInfo {
  readonly id: RecordCommandCategory;
  readonly heading: string;
}

export const RECORD_COMMAND_CATEGORIES: readonly RecordCommandCategoryInfo[] = [
  { id: 'federal-general', heading: 'Federal & general record archives' },
  { id: 'state-archives', heading: 'State archives' },
  { id: 'international', heading: 'International archives' },
  { id: 'directories-guides', heading: 'Research directories & guides' },
  { id: 'media-ocr', heading: 'Media, scan prep & OCR' },
];

export interface BaseRecordCommandSpec {
  readonly command: string;
  readonly aliases: readonly string[];
  readonly category: RecordCommandCategory;
  readonly summary: string;
  readonly interactiveAuth?: boolean;
}

export interface NativeRecordCommandSpec extends BaseRecordCommandSpec {
  readonly kind: 'native';
  readonly loadHandler: () => Promise<RecordHandler>;
}

export interface GuideOnlyCommandSpec extends BaseRecordCommandSpec {
  readonly kind: 'guide-only';
}

export type RecordCommandSpec = NativeRecordCommandSpec | GuideOnlyCommandSpec;

export const RECORD_COMMAND_SPECS: readonly RecordCommandSpec[] = [
  // Federal & general record archives (16)
  {
    kind: 'native',
    command: 'nara',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/nara.js').then((mod) => mod.runNaraCommand),
    summary:
      'Search, inspect, and download National Archives Catalog, 1950 Census, and AAD/NUMIDENT records (NARA)',
  },
  {
    kind: 'native',
    command: 'archive-org',
    aliases: ['ia'],
    category: 'federal-general',
    loadHandler: () => import('./clients/archive-org.js').then((mod) => mod.runArchiveOrgCommand),
    summary: 'Search, grep cached OCR, and fetch pages from Internet Archive',
  },
  {
    kind: 'native',
    command: 'chronam',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/chronam.js').then((mod) => mod.runChronamCommand),
    summary:
      'Search Library of Congress Chronicling America newspapers, Sanborn maps, prints, and digital collections',
  },
  {
    kind: 'native',
    command: 'hathi',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/hathi.js').then((mod) => mod.runHathiCommand),
    summary: 'Look up books, volumes, and rights in HathiTrust Digital Library',
  },
  {
    kind: 'native',
    command: 'findagrave',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/findagrave.js').then((mod) => mod.runFindagraveCommand),
    summary: 'Search Find a Grave memorials, cemeteries, places, and gravestone photos',
  },
  {
    kind: 'native',
    command: 'gnis',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/gnis.js').then((mod) => mod.runGnisCommand),
    summary: 'Look up historical and current U.S. place names in USGS GNIS',
  },
  {
    kind: 'native',
    command: 'wikitree',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/wikitree.js').then((mod) => mod.runWikitreeCommand),
    summary: 'Search and read public WikiTree profiles, ancestors, and biographies',
  },
  {
    kind: 'native',
    command: 'persi',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/persi.js').then((mod) => mod.runPersiCommand),
    summary: 'Search ACPL Periodical Source Index (PERSI) genealogy articles',
  },
  {
    kind: 'native',
    command: 'yearbooks',
    aliases: ['yb'],
    category: 'federal-general',
    loadHandler: () => import('./clients/yearbooks.js').then((mod) => mod.runYearbooksCommand),
    summary: 'Search open-access U.S. & Canadian school yearbooks and run GPS conflation checks',
  },
  {
    kind: 'native',
    command: 'books',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/books.js').then((mod) => mod.runBooksCommand),
    summary: 'Search Internet Archive digitized books, run search-inside OCR queries, and read leaf OCR text',
  },
  {
    kind: 'native',
    command: 'military',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/military.js').then((mod) => mod.runMilitaryCommand),
    summary:
      'Search VA Nationwide Gravesite Locator, BIRLS Death File, NARA AAD military files, and DANFS ship histories',
  },
  {
    kind: 'native',
    command: 'obituaries',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/obituaries.js').then((mod) => mod.runObituariesCommand),
    summary: 'Inspect open public memorial URLs and search open historical obituary texts',
  },
  {
    kind: 'native',
    command: 'wikimedia',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/wikimedia.js').then((mod) => mod.runWikimediaCommand),
    summary: 'Search Wikimedia Commons historical media files, extmetadata, and license verification',
  },
  {
    kind: 'native',
    command: 'dpla',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/dpla.js').then((mod) => mod.runDplaCommand),
    summary: 'Search Digital Public Library of America (DPLA) items across U.S. partner hubs and archives',
  },
  {
    kind: 'native',
    command: 'nps-nrhp',
    aliases: [],
    category: 'federal-general',
    loadHandler: () => import('./clients/nps-nrhp.js').then((mod) => mod.runNpsNrhpCommand),
    summary: 'Search National Park Service National Register of Historic Places (NRHP) properties',
  },
  {
    kind: 'native',
    command: 'familysearch',
    aliases: ['fs'],
    category: 'federal-general',
    interactiveAuth: true,
    loadHandler: () => import('./clients/familysearch.js').then((mod) => mod.runFamilySearchCommand),
    summary: 'Read-only FamilySearch Tree, sources, memories, records, and catalog lookup',
  },

  // State archives (22)
  {
    kind: 'native',
    command: 'ca-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/ca-archives.js').then((mod) => mod.runCaArchivesCommand),
    summary: 'Search California archives (OAC, Calisphere, State Archives, CDNC, MJC Digital Collections)',
  },
  {
    kind: 'native',
    command: 'calvin-banner',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/calvin-banner.js').then((mod) => mod.runCalvinBannerCommand),
    summary: 'Match Calvin University Heritage Hall "The Banner" obituary and marriage index PDFs',
  },
  {
    kind: 'native',
    command: 'de-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/de-archives.js').then((mod) => mod.runDeArchivesCommand),
    summary: 'Search Delaware Public Archives SydneyPlus portal and colonial deed/probate guides',
  },
  {
    kind: 'native',
    command: 'digital-commonwealth',
    aliases: [],
    category: 'state-archives',
    loadHandler: () =>
      import('./clients/digital-commonwealth.js').then((mod) => mod.runDigitalCommonwealthCommand),
    summary: 'Search Digital Commonwealth (Massachusetts) historical collections and items',
  },
  {
    kind: 'native',
    command: 'grpl',
    aliases: [],
    category: 'state-archives',
    interactiveAuth: true,
    loadHandler: () => import('./clients/grpl.js').then((mod) => mod.runGrplCommand),
    summary:
      'Search, inspect, and download Grand Rapids Public Library Digital Collections (digital.grpl.org)',
  },
  {
    kind: 'native',
    command: 'hi-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/hi-archives.js').then((mod) => mod.runHiArchivesCommand),
    summary: 'Search UH Manoa eVols DSpace repository and Digital Archives of Hawaii',
  },
  {
    kind: 'native',
    command: 'in-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/in-archives.js').then((mod) => mod.runInArchivesCommand),
    summary: 'Search Indiana Archives and Records Administration (IARA) digital catalog and indexes',
  },
  {
    kind: 'native',
    command: 'ky-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/ky-archives.js').then((mod) => mod.runKyArchivesCommand),
    summary: 'Search Kentucky Historical Society, KDLA, and Land Office patents',
  },
  {
    kind: 'native',
    command: 'michiganology',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/michiganology.js').then((mod) => mod.runMichiganologyCommand),
    summary: 'Search Library of Michigan and Michiganology digital collections',
  },
  {
    kind: 'native',
    command: 'mn-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/mn-archives.js').then((mod) => mod.runMnArchivesCommand),
    summary: 'Search Minnesota Historical Society People Records and Digital Newspaper Hub',
  },
  {
    kind: 'native',
    command: 'mo-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/mo-archives.js').then((mod) => mod.runMoArchivesCommand),
    summary:
      'Search Missouri State Archives death certificates, vital abstracts, and SHSMO Digital Collections',
  },
  {
    kind: 'native',
    command: 'nh-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/nh-archives.js').then((mod) => mod.runNhArchivesCommand),
    summary: 'Search New Hampshire Historical Society catalog and vital/deed research guides',
  },
  {
    kind: 'native',
    command: 'nj-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/nj-archives.js').then((mod) => mod.runNjArchivesCommand),
    summary: 'Search New Jersey State Archives databases and Monmouth OPRS census',
  },
  {
    kind: 'native',
    command: 'ny-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/ny-archives.js').then((mod) => mod.runNyArchivesCommand),
    summary: 'Search New York State Archives Digital Collections and NYS Historic Newspapers',
  },
  {
    kind: 'native',
    command: 'oh-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/oh-archives.js').then((mod) => mod.runOhArchivesCommand),
    summary: 'Search Ohio Memory CONTENTdm collections and Rutherford B. Hayes Ohio Obituary Index',
  },
  {
    kind: 'native',
    command: 'ok-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/ok-archives.js').then((mod) => mod.runOkArchivesCommand),
    summary: 'Search Gateway to Oklahoma History (OpenSearch/OAI-PMH) and OK2Explore vital indexes',
  },
  {
    kind: 'native',
    command: 'texas-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/texas-archives.js').then((mod) => mod.runTexasArchivesCommand),
    summary: 'Search Portal to Texas History, TSLAC, and Texas GLO land grants',
  },
  {
    kind: 'native',
    command: 'va-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/va-archives.js').then((mod) => mod.runVaArchivesCommand),
    summary: 'Search Library of Virginia Chancery Records Index and Primo catalog',
  },
  {
    kind: 'native',
    command: 'vt-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/vt-archives.js').then((mod) => mod.runVtArchivesCommand),
    summary: 'Search Vermont State Archives Preservica records and Vermont Historical Society collections',
  },
  {
    kind: 'native',
    command: 'wa-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/wa-archives.js').then((mod) => mod.runWaArchivesCommand),
    summary: 'Search Washington State Digital Archives vital, census, naturalization, and land records',
  },
  {
    kind: 'native',
    command: 'wmgs',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/wmgs.js').then((mod) => mod.runWmgsCommand),
    summary: 'Search Western Michigan Genealogical Society (WMGS), KDL, MIGenWeb Kent, and Oakland archives',
  },
  {
    kind: 'native',
    command: 'wv-archives',
    aliases: [],
    category: 'state-archives',
    loadHandler: () => import('./clients/wv-archives.js').then((mod) => mod.runWvArchivesCommand),
    summary: 'Search West Virginia Vital Research Records (births, deaths, marriages)',
  },

  // International archives (6)
  {
    kind: 'native',
    command: 'fi-archives',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/fi-archives.js').then((mod) => mod.runFiArchivesCommand),
    summary: 'Search Finnish HisKi parish registers, Digihakemisto, Astia scans, Emigrant Register, and Digi',
  },
  {
    kind: 'native',
    command: 'nl-archives',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/nl-archives.js').then((mod) => mod.runNlArchivesCommand),
    summary:
      'Search Dutch regional and national archives (Zeeuws Archief, Stadsarchief Rotterdam, Nationaal Archief OAI-PMH)',
  },
  {
    kind: 'native',
    command: 'no-archives',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/no-archives.js').then((mod) => mod.runNoArchivesCommand),
    summary: 'Search National Library of Norway (Nasjonalbiblioteket) and Digitalarkivet person records',
  },
  {
    kind: 'native',
    command: 'openarchieven',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/openarchieven.js').then((mod) => mod.runOpenarchievenCommand),
    summary: 'Search Dutch/Belgian civil, parish, Rotterdam passenger, and KB Delpher newspaper/OCR records',
  },
  {
    kind: 'native',
    command: 'se-archives',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/se-archives.js').then((mod) => mod.runSeArchivesCommand),
    summary:
      'Search Swedish National Archives (Riksarkivet) records, IIIF scans, and KB historical newspapers',
  },
  {
    kind: 'native',
    command: 'uk-archives',
    aliases: [],
    category: 'international',
    loadHandler: () => import('./clients/uk-archives.js').then((mod) => mod.runUkArchivesCommand),
    summary:
      'Search UK National Archives Discovery, FreeREG, FreeBMD, Norfolk Record Office, and Lincolnshire',
  },

  // Research directories & guides (2)
  {
    kind: 'guide-only',
    command: 'blm-glo',
    aliases: [],
    category: 'directories-guides',
    summary: 'Research guide for BLM General Land Office federal land patents',
  },
  {
    kind: 'guide-only',
    command: 'cyndis-list',
    aliases: [],
    category: 'directories-guides',
    summary: "Research guide for Cyndi's List county and topic genealogy directories",
  },

  // Media, scan prep & OCR (4)
  {
    kind: 'native',
    command: 'narrative-audio',
    aliases: [],
    category: 'media-ocr',
    loadHandler: () => import('./clients/narrative-audio.js').then((mod) => mod.runNarrativeAudioCommand),
    summary: 'Turn Kinloom narratives into narrated MP3 audio (Chirp 3: HD or Gemini TTS)',
  },
  {
    kind: 'native',
    command: 'prep-scan',
    aliases: [],
    category: 'media-ocr',
    loadHandler: () => import('./clients/prep-scan.js').then((mod) => mod.runPrepScanCommand),
    summary: 'Report scan size, join page images, build previews, crops, strips, and PDF pages',
  },
  {
    kind: 'native',
    command: 'ocr',
    aliases: [],
    category: 'media-ocr',
    loadHandler: () => import('./clients/ocr.js').then((mod) => mod.runOcrCommand),
    summary: 'Run SHA-256 cached OCR for printed (tesseract) or cursive scans',
  },
  {
    kind: 'native',
    command: 'pdf-grep',
    aliases: [],
    category: 'media-ocr',
    loadHandler: () => import('./clients/pdf-grep.js').then((mod) => mod.runPdfGrepCommand),
    summary: 'Download or read PDFs with SHA-256 disk caching and grep extracted pdftotext output',
  },
];

const SPEC_BY_NAME = new Map<string, RecordCommandSpec>();
const ALIAS_MAP: Record<string, string> = {};

for (const spec of RECORD_COMMAND_SPECS) {
  SPEC_BY_NAME.set(spec.command, spec);
  for (const alias of spec.aliases) {
    SPEC_BY_NAME.set(alias, spec);
    ALIAS_MAP[alias] = spec.command;
  }
}

export const RECORD_COMMAND_ALIASES: Readonly<Record<string, string>> = Object.freeze(ALIAS_MAP);

export function resolveRecordCommand(name: string): RecordCommandSpec | undefined {
  return SPEC_BY_NAME.get(name.trim());
}

export function isRecordCommand(name: string): boolean {
  return SPEC_BY_NAME.has(name.trim());
}
