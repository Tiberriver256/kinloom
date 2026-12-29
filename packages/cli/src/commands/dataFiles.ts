import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type ArchiveRawSnapshot,
  type BuildMode,
  type CompileArchiveInput,
  type EntityType,
  fastLocaleCompare,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type NarrativeEnrichment,
  type Place,
  parseEntityPayload,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativeEnrichmentsYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { ZodError } from 'zod';
import { CliValidationError } from '../errors.js';

export const ARCHIVE_YAML_FILE_NAMES = [
  'people.yaml',
  'events.yaml',
  'places.yaml',
  'sources.yaml',
  'kinship.yaml',
  'media.yaml',
  'narratives.yaml',
] as const;

export type ArchiveYamlFileName = (typeof ARCHIVE_YAML_FILE_NAMES)[number];

export interface LocalArchiveData {
  people: RawPerson[];
  events: RawEvent[];
  places: Place[];
  sources: SourceRecord[];
  kinship: KinshipEdge[];
  media: MediaItem[];
  narratives: Narrative[];
}

export interface LoadLocalArchiveRepoOptions {
  dataDirOverride?: string | undefined;
  requireConfig?: boolean;
  requirePeopleFile?: boolean;
  includeEnrichments?: boolean;
  includeYamlTexts?: boolean;
  includeParsedYaml?: boolean;
  allowAliasedParsedYaml?: boolean;
}

export interface LoadedLocalArchiveRepo extends LocalArchiveData {
  repoDir: string;
  dataDir: string;
  configPath: string;
  siteConfig: KinloomSiteConfig | null;
  enrichments: NarrativeEnrichment[];
  yamlTexts: Array<{ name: string; content: string }>;
  parsedYamlCollections?: ReadonlyMap<string, unknown>;
}

interface RawLocalArchiveTexts {
  configText: string | null;
  peopleText: string | null;
  eventsText: string | null;
  placesText: string | null;
  sourcesText: string | null;
  kinshipText: string | null;
  mediaText: string | null;
  narrativesText: string | null;
  enrichmentsText: string | null;
}

function readOptionalFileSync(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export interface ArchiveLoadIssue {
  readonly file: string;
  readonly kind: 'schema' | 'yaml_syntax' | 'load';
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

function formatArchiveLoadIssueLine(issue: ArchiveLoadIssue): string {
  const pathPart = issue.path ? ` [${issue.path}]` : '';
  return `${issue.file}${pathPart}: ${issue.message}`;
}

function formatArchiveLoadErrorMessage(file: string, issues: readonly ArchiveLoadIssue[]): string {
  const hasYamlSyntax = issues.some((issue) => issue.kind === 'yaml_syntax');
  const hasSchema = issues.some((issue) => issue.kind === 'schema');
  const headline =
    hasYamlSyntax && !hasSchema
      ? `YAML syntax error in ${file}`
      : hasSchema && !hasYamlSyntax
        ? `Schema validation failed in ${file} (${issues.length} issue${issues.length === 1 ? '' : 's'})`
        : `Archive load failed in ${file} (${issues.length} issue${issues.length === 1 ? '' : 's'})`;
  if (issues.length === 0) {
    return headline;
  }
  const preview = issues.slice(0, 20).map((issue) => `  - ${formatArchiveLoadIssueLine(issue)}`);
  if (issues.length > 20) {
    preview.push(`  ... and ${issues.length - 20} more issue(s).`);
  }
  return `${headline}:\n${preview.join('\n')}`;
}

export class ArchiveLoadError extends Error {
  readonly file: string;
  readonly issues: readonly ArchiveLoadIssue[];

  constructor(file: string, issues: readonly ArchiveLoadIssue[], cause?: unknown) {
    super(formatArchiveLoadErrorMessage(file, issues), cause !== undefined ? { cause } : undefined);
    this.name = 'ArchiveLoadError';
    this.file = file;
    this.issues = issues;
  }
}

function extractArchiveLoadIssues(file: string, err: unknown): ArchiveLoadIssue[] {
  if (err instanceof ZodError) {
    if (err.issues.length === 0) {
      return [{ file, kind: 'schema', path: '', code: 'schema', message: err.message }];
    }
    return err.issues.map((issue) => ({
      file,
      kind: 'schema',
      path: issue.path.map(String).join('.'),
      code: issue.code,
      message: issue.message,
    }));
  }
  if (err instanceof Error && (err.name === 'YAMLParseError' || /yaml/i.test(err.name))) {
    return [
      {
        file,
        kind: 'yaml_syntax',
        path: '',
        code: 'yaml_syntax',
        message: err.message,
      },
    ];
  }
  const message = err instanceof Error ? err.message : String(err);
  return [{ file, kind: 'load', path: '', code: 'load', message }];
}

function parseLocalArchiveTexts(
  texts: RawLocalArchiveTexts,
  options?: { includeParsedYaml?: boolean | undefined; allowAliasedParsedYaml?: boolean | undefined }
): LocalArchiveData & {
  siteConfig: KinloomSiteConfig | null;
  enrichments: NarrativeEnrichment[];
  parsedYamlCollections?: ReadonlyMap<string, unknown>;
} {
  const issues: ArchiveLoadIssue[] = [];
  let firstCause: unknown;
  const parsedYamlCollections = options?.includeParsedYaml ? new Map<string, unknown>() : undefined;
  const allowAliasedRaw = Boolean(options?.allowAliasedParsedYaml);

  const parseStep = <T>(file: string, text: string | null, parseFn: (raw: string) => T, fallback: T): T => {
    if (!text) {
      return fallback;
    }
    try {
      return parseFn(text);
    } catch (err: unknown) {
      if (firstCause === undefined) {
        firstCause = err;
      }
      issues.push(...extractArchiveLoadIssues(file, err));
      return fallback;
    }
  };

  const parseCollectionStep = <T>(
    file: string,
    baseName: string,
    text: string | null,
    parseFn: (
      raw: string,
      parseOpts?: {
        onRawParsed?: ((raw: unknown) => void) | undefined;
        allowAliasedRaw?: boolean | undefined;
      }
    ) => T,
    fallback: T
  ): T => {
    if (text === null) {
      return fallback;
    }
    if (!text) {
      parsedYamlCollections?.set(baseName, null);
      return fallback;
    }
    try {
      return parsedYamlCollections
        ? parseFn(text, {
            allowAliasedRaw,
            onRawParsed: (raw) => {
              parsedYamlCollections.set(baseName, raw);
            },
          })
        : parseFn(text);
    } catch (err: unknown) {
      if (firstCause === undefined) {
        firstCause = err;
      }
      issues.push(...extractArchiveLoadIssues(file, err));
      return fallback;
    }
  };

  const result = {
    siteConfig: parseStep('kinloom.config.yaml', texts.configText, parseKinloomConfigYaml, null),
    people: parseCollectionStep('data/people.yaml', 'people.yaml', texts.peopleText, parsePeopleYaml, []),
    events: parseCollectionStep('data/events.yaml', 'events.yaml', texts.eventsText, parseEventsYaml, []),
    places: parseCollectionStep('data/places.yaml', 'places.yaml', texts.placesText, parsePlacesYaml, []),
    sources: parseCollectionStep(
      'data/sources.yaml',
      'sources.yaml',
      texts.sourcesText,
      parseSourcesYaml,
      []
    ),
    kinship: parseStep('data/kinship.yaml', texts.kinshipText, parseKinshipYaml, []),
    media: parseCollectionStep('data/media.yaml', 'media.yaml', texts.mediaText, parseMediaYaml, []),
    narratives: parseCollectionStep(
      'data/narratives.yaml',
      'narratives.yaml',
      texts.narrativesText,
      parseNarrativesYaml,
      []
    ),
    enrichments: parseStep(
      'data/narrative_enrichments.yaml',
      texts.enrichmentsText,
      parseNarrativeEnrichmentsYaml,
      []
    ),
  };

  if (issues.length > 0) {
    throw new ArchiveLoadError(issues[0]?.file ?? 'data/', issues, firstCause);
  }
  return {
    ...result,
    ...(parsedYamlCollections ? { parsedYamlCollections } : {}),
  };
}

function resolveLocalArchiveRepoPaths(
  rawRepoDir: string | undefined,
  options: LoadLocalArchiveRepoOptions
): { repoDir: string; dataDir: string; configPath: string } {
  const repoDir = path.resolve(rawRepoDir?.trim() || process.cwd());
  const repoStat = fs.statSync(repoDir, { throwIfNoEntry: false });
  if (!repoStat?.isDirectory()) {
    throw new CliValidationError(`Repository directory does not exist: ${repoDir}`);
  }
  const dataDir = options.dataDirOverride
    ? path.resolve(options.dataDirOverride)
    : path.join(repoDir, 'data');
  const configPath = path.join(repoDir, 'kinloom.config.yaml');
  const dataStat = fs.statSync(dataDir, { throwIfNoEntry: false });
  if (!dataStat?.isDirectory()) {
    throw new CliValidationError(`Missing data/ directory at ${dataDir}.`);
  }
  return { repoDir, dataDir, configPath };
}

function buildKnownDataTextMap(texts: RawLocalArchiveTexts): Map<string, string> {
  const known = new Map<string, string>();
  if (texts.peopleText !== null) known.set('people.yaml', texts.peopleText);
  if (texts.eventsText !== null) known.set('events.yaml', texts.eventsText);
  if (texts.placesText !== null) known.set('places.yaml', texts.placesText);
  if (texts.sourcesText !== null) known.set('sources.yaml', texts.sourcesText);
  if (texts.kinshipText !== null) known.set('kinship.yaml', texts.kinshipText);
  if (texts.mediaText !== null) known.set('media.yaml', texts.mediaText);
  if (texts.narrativesText !== null) known.set('narratives.yaml', texts.narrativesText);
  if (texts.enrichmentsText !== null) known.set('narrative_enrichments.yaml', texts.enrichmentsText);
  return known;
}

export async function loadArchiveDataDir(dataDir: string): Promise<LocalArchiveData> {
  const files = new Set<string>(fs.readdirSync(dataDir));
  const readIfPresent = (name: string): string | null =>
    files.has(name) ? readOptionalFileSync(path.join(dataDir, name)) : null;

  const parsed = parseLocalArchiveTexts({
    configText: null,
    peopleText: readIfPresent('people.yaml'),
    eventsText: readIfPresent('events.yaml'),
    placesText: readIfPresent('places.yaml'),
    sourcesText: readIfPresent('sources.yaml'),
    kinshipText: readIfPresent('kinship.yaml'),
    mediaText: readIfPresent('media.yaml'),
    narrativesText: readIfPresent('narratives.yaml'),
    enrichmentsText: null,
  });

  return {
    people: parsed.people,
    events: parsed.events,
    places: parsed.places,
    sources: parsed.sources,
    kinship: parsed.kinship,
    media: parsed.media,
    narratives: parsed.narratives,
  };
}

export async function loadLocalArchiveRepo(
  rawRepoDir?: string,
  options: LoadLocalArchiveRepoOptions = {}
): Promise<LoadedLocalArchiveRepo> {
  return loadLocalArchiveRepoSync(rawRepoDir, options);
}

export function loadLocalArchiveRepoSync(
  rawRepoDir?: string,
  options: LoadLocalArchiveRepoOptions = {}
): LoadedLocalArchiveRepo {
  const { repoDir, dataDir, configPath } = resolveLocalArchiveRepoPaths(rawRepoDir, options);
  const configText = readOptionalFileSync(configPath);
  if (options.requireConfig !== false && configText === null) {
    throw new CliValidationError(`Missing kinloom.config.yaml at ${configPath}.`);
  }

  const dataEntries = fs.readdirSync(dataDir, { withFileTypes: true });
  const dataEntryNames = new Set<string>();
  const regularFileNames = new Set<string>();
  for (const entry of dataEntries) {
    dataEntryNames.add(entry.name);
    if (!entry.isDirectory()) {
      regularFileNames.add(entry.name);
    }
  }
  if (options.requirePeopleFile && !regularFileNames.has('people.yaml')) {
    throw new CliValidationError(`Missing ${path.join(dataDir, 'people.yaml')}.`);
  }

  const readDataFile = (name: string): string | null =>
    dataEntryNames.has(name) ? readOptionalFileSync(path.join(dataDir, name)) : null;

  const rawTexts: RawLocalArchiveTexts = {
    configText,
    peopleText: readDataFile('people.yaml'),
    eventsText: readDataFile('events.yaml'),
    placesText: readDataFile('places.yaml'),
    sourcesText: readDataFile('sources.yaml'),
    kinshipText: readDataFile('kinship.yaml'),
    mediaText: readDataFile('media.yaml'),
    narrativesText: readDataFile('narratives.yaml'),
    enrichmentsText: options.includeEnrichments ? readDataFile('narrative_enrichments.yaml') : null,
  };
  const parsed = parseLocalArchiveTexts(rawTexts, {
    includeParsedYaml: options.includeParsedYaml,
    allowAliasedParsedYaml: options.allowAliasedParsedYaml,
  });

  let yamlTexts: Array<{ name: string; content: string }> = [];
  if (options.includeYamlTexts) {
    const knownByFile = buildKnownDataTextMap(rawTexts);
    const yamlNames: string[] = [];
    for (let i = 0; i < dataEntries.length; i += 1) {
      const entry = dataEntries[i];
      if (entry === undefined) continue;
      if (entry.isFile() && (entry.name.endsWith('.yaml') || entry.name.endsWith('.yml'))) {
        yamlNames.push(entry.name);
      }
    }
    yamlNames.sort(fastLocaleCompare);
    yamlTexts = yamlNames.map((name) => ({
      name: `data/${name}`,
      content: knownByFile.get(name) ?? fs.readFileSync(path.join(dataDir, name), 'utf8'),
    }));
  }

  return {
    repoDir,
    dataDir,
    configPath,
    ...parsed,
    yamlTexts,
  };
}

export function serializeArchiveDataToYamlFiles(data: LocalArchiveData): Record<ArchiveYamlFileName, string> {
  return {
    'people.yaml': serializePeopleYaml(data.people, { sortById: true }),
    'events.yaml': serializeEventsYaml(data.events, { sortById: true }),
    'places.yaml': serializePlacesYaml(data.places, { sortById: true }),
    'sources.yaml': serializeSourcesYaml(data.sources, { sortById: true }),
    'kinship.yaml': serializeKinshipYaml(data.kinship, { sortDeterministic: true }),
    'media.yaml': serializeMediaYaml(data.media, { sortById: true }),
    'narratives.yaml': serializeNarrativesYaml(data.narratives, { sortById: true }),
  };
}

export async function writeArchiveDataDir(outDir: string, data: LocalArchiveData): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const files = serializeArchiveDataToYamlFiles(data);
  const written: string[] = [];
  for (const name of ARCHIVE_YAML_FILE_NAMES) {
    const filePath = path.join(outDir, name);
    await writeFile(filePath, files[name], 'utf8');
    written.push(filePath);
  }
  return written;
}

type SnapshotEntityType = Exclude<EntityType, 'kinship_edge'>;

export function snapshotToArchiveData(snapshot: ArchiveRawSnapshot): LocalArchiveData {
  const people: RawPerson[] = [];
  const events: RawEvent[] = [];
  const places: Place[] = [];
  const sources: SourceRecord[] = [];
  const media: MediaItem[] = [];
  const narratives: Narrative[] = [];

  const appendEntityByType: Readonly<Record<SnapshotEntityType, (raw: Record<string, unknown>) => void>> = {
    person: (raw) => {
      people.push(parseEntityPayload('person', raw));
    },
    event: (raw) => {
      events.push(parseEntityPayload('event', raw));
    },
    place: (raw) => {
      places.push(parseEntityPayload('place', raw));
    },
    source: (raw) => {
      sources.push(parseEntityPayload('source', raw));
    },
    media: (raw) => {
      media.push(parseEntityPayload('media', raw));
    },
    narrative: (raw) => {
      narratives.push(parseEntityPayload('narrative', raw));
    },
  };

  for (const row of snapshot.entities) {
    if (row.deleted_at !== null) {
      continue;
    }
    const rawWithCitation: Record<string, unknown> =
      row.data['has_primary_source'] === undefined && row.has_primary_source === false
        ? { ...row.data, has_primary_source: false }
        : row.data;
    appendEntityByType[row.entity_type](rawWithCitation);
  }

  const kinship: KinshipEdge[] = [];
  for (const row of snapshot.kinship) {
    if (row.deleted_at !== null) {
      continue;
    }
    kinship.push(parseEntityPayload('kinship_edge', row.edge));
  }

  return { people, events, places, sources, kinship, media, narratives };
}

export function serializeSnapshotToYamlFiles(
  snapshot: ArchiveRawSnapshot
): Record<ArchiveYamlFileName, string> {
  return serializeArchiveDataToYamlFiles(snapshotToArchiveData(snapshot));
}

export function snapshotToCompileInput(params: {
  snapshot: ArchiveRawSnapshot;
  siteConfig: KinloomSiteConfig;
  mode: BuildMode;
  generatedAt?: string;
  version?: string | undefined;
  includeEmptyNarratives?: boolean;
}): CompileArchiveInput {
  const data = snapshotToArchiveData(params.snapshot);
  return {
    people: data.people,
    events: data.events,
    places: data.places,
    sources: data.sources,
    kinship: data.kinship,
    media: data.media,
    ...(data.narratives.length > 0 || params.includeEmptyNarratives ? { narratives: data.narratives } : {}),
    siteConfig: params.siteConfig,
    mode: params.mode,
    generatedAt: params.generatedAt,
    version: params.version,
    maxRevisionId: params.snapshot.head_revision_id,
  };
}
