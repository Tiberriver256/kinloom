import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  deriveKinshipEdgeId,
  type EntityPatch,
  type EntityPayload,
  type EntityType,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Place,
  parseEntityPayload,
  parseEventsYaml,
  parseKinshipYaml,
  parseMediaYaml,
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
import {
  isPlainRecord,
  type LocalArchiveFiles,
  type SanitizedLocalEntry,
  SYNC_DEPENDENCY_ORDER,
  type SyncBaseSource,
  type SyncLocalPullUpdate,
  type SyncMergeFieldConflict,
} from './types.js';

function writeFileAtomicUtf8(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = randomBytes(6).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${suffix}`);
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const execFileAsync = promisify(execFile);

export const SYNC_BASE_RELATIVE_PATH = path.join('.kinloom', 'sync-base.json');

const SET_UNION_ARRAY_PATHS: ReadonlySet<string> = new Set([
  'person.alt_names',
  'media.person_ids',
  'media.event_ids',
  'media.source_ids',
  'narrative.source_ids',
  'narrative.media_ids',
  'narrative.person_ids',
  'narrative.place_ids',
  'narrative.event_ids',
  'place.alt_names',
]);

const KEYED_ARRAY_KEY_FNS: Readonly<Record<string, (item: unknown) => string>> = {
  'event.participants': (item) => {
    if (!isPlainRecord(item)) {
      return canonicalStringify(item);
    }
    const personId = typeof item['person_id'] === 'string' ? item['person_id'] : '';
    const role = typeof item['role'] === 'string' ? item['role'] : '';
    return `${personId}::${role}`;
  },
  'event.sources': (item) => {
    if (!isPlainRecord(item)) {
      return canonicalStringify(item);
    }
    const sourceId = typeof item['source_id'] === 'string' ? item['source_id'] : '';
    const page = typeof item['page'] === 'string' ? item['page'] : '';
    const locator = typeof item['locator'] === 'string' ? item['locator'] : '';
    return `${sourceId}::${page}::${locator}`;
  },
};

export interface ResolvedSyncBase {
  readonly source: SyncBaseSource;
  readonly gitRef: string | null;
  readonly headRevisionId: number | null;
  readonly byType: Readonly<Record<EntityType, ReadonlyMap<string, EntityPayload>>> | null;
}

export interface MergeEntity3WayResult {
  readonly merged: EntityPayload;
  readonly conflicts: SyncMergeFieldConflict[];
  readonly changedVsRemote: boolean;
  readonly changedVsLocal: boolean;
}

interface SyncBaseFileV1 {
  readonly schema: 1;
  readonly head_revision_id: number;
  readonly updated_at: string;
  readonly entities_by_type: Record<EntityType, Record<string, EntityPayload>>;
}

function deepClone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted((a, b) => a.localeCompare(b));
  const pairs: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${canonicalStringify(val)}`);
    }
  }
  return `{${pairs.join(',')}}`;
}

export function deepEqualCanonical(a: unknown, b: unknown): boolean {
  return canonicalStringify(a) === canonicalStringify(b);
}

/**
 * Normalizes optional default fields (empty arrays, empty extensions, default has_primary_source)
 * so benign YAML formatting differences never trigger false diffs or false merge conflicts.
 */
export function normalizeSyncEntityForMerge(entityType: EntityType, raw: EntityPayload): EntityPayload {
  const obj = deepClone(raw) as Record<string, unknown>;
  if (entityType !== 'kinship_edge' && obj['has_primary_source'] === undefined) {
    obj['has_primary_source'] = true;
  }

  for (const fullPath of SET_UNION_ARRAY_PATHS) {
    const dotIdx = fullPath.indexOf('.');
    const prefix = fullPath.slice(0, dotIdx);
    const field = fullPath.slice(dotIdx + 1);
    if (prefix === entityType) {
      const current = obj[field];
      if (current === undefined || current === null) {
        obj[field] = [];
      } else if (Array.isArray(current)) {
        const strings = current.filter((v): v is string => typeof v === 'string');
        if (strings.length === current.length) {
          obj[field] = [...new Set(strings)].toSorted((a, b) => a.localeCompare(b));
        }
      }
    }
  }

  if (entityType === 'event') {
    for (const field of ['participants', 'sources'] as const) {
      const keyFn = KEYED_ARRAY_KEY_FNS[`event.${field}`];
      const arr = obj[field];
      if (keyFn && Array.isArray(arr)) {
        const dedup = new Map<string, unknown>();
        for (const item of arr) {
          dedup.set(keyFn(item), item);
        }
        obj[field] = [...dedup.entries()].toSorted((a, b) => a[0].localeCompare(b[0])).map(([, v]) => v);
      }
    }
  }

  if (isPlainRecord(obj['extensions']) && Object.keys(obj['extensions']).length === 0) {
    delete obj['extensions'];
  }

  return obj as EntityPayload;
}

function mergeStringSet3Way(baseArr: unknown, localArr: unknown, remoteArr: unknown): string[] {
  const toStrings = (val: unknown): Set<string> => {
    if (!Array.isArray(val)) return new Set();
    return new Set(val.filter((v): v is string => typeof v === 'string'));
  };
  const baseSet = toStrings(baseArr);
  const localSet = toStrings(localArr);
  const remoteSet = toStrings(remoteArr);
  const result = new Set(baseSet);

  for (const item of localSet) {
    if (!baseSet.has(item)) result.add(item);
  }
  for (const item of remoteSet) {
    if (!baseSet.has(item)) result.add(item);
  }
  for (const item of baseSet) {
    if (!localSet.has(item) || !remoteSet.has(item)) {
      result.delete(item);
    }
  }

  return [...result].toSorted((a, b) => a.localeCompare(b));
}

function mergeKeyedArray3Way(
  baseArr: unknown,
  localArr: unknown,
  remoteArr: unknown,
  keyFn: (item: unknown) => string,
  pathPrefix: string,
  conflicts: SyncMergeFieldConflict[]
): unknown[] {
  const toMap = (val: unknown): Map<string, unknown> => {
    const map = new Map<string, unknown>();
    if (Array.isArray(val)) {
      for (const item of val) {
        map.set(keyFn(item), item);
      }
    }
    return map;
  };
  const baseMap = toMap(baseArr);
  const localMap = toMap(localArr);
  const remoteMap = toMap(remoteArr);
  const allKeys = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);
  const merged: unknown[] = [];

  for (const key of [...allKeys].toSorted((a, b) => a.localeCompare(b))) {
    const b = baseMap.get(key);
    const l = localMap.get(key);
    const r = remoteMap.get(key);
    if (deepEqualCanonical(l, r)) {
      if (l !== undefined) merged.push(deepClone(l));
    } else if (deepEqualCanonical(l, b)) {
      if (r !== undefined) merged.push(deepClone(r));
    } else if (deepEqualCanonical(r, b)) {
      if (l !== undefined) merged.push(deepClone(l));
    } else {
      conflicts.push({
        path: `${pathPrefix}[${key}]`,
        base: b ?? null,
        local: l ?? null,
        remote: r ?? null,
      });
    }
  }

  return merged;
}

export function mergeEntity3Way(
  entityType: EntityType,
  rawBase: EntityPayload | null,
  rawLocal: EntityPayload,
  rawRemote: EntityPayload
): MergeEntity3WayResult {
  const bNorm = rawBase ? normalizeSyncEntityForMerge(entityType, rawBase) : ({} as EntityPayload);
  const lNorm = normalizeSyncEntityForMerge(entityType, rawLocal);
  const rNorm = normalizeSyncEntityForMerge(entityType, rawRemote);
  const conflicts: SyncMergeFieldConflict[] = [];

  const mergeNode = (b: unknown, l: unknown, r: unknown, relPath: string): unknown => {
    if (deepEqualCanonical(l, r)) return deepClone(l);
    if (deepEqualCanonical(l, b)) return deepClone(r);
    if (deepEqualCanonical(r, b)) return deepClone(l);

    const fullPath = relPath ? `${entityType}.${relPath}` : entityType;

    // Privacy monotonicity: living always wins if either side marks living
    if (fullPath === 'person.is_living' && (l === true || r === true)) {
      return true;
    }

    if (SET_UNION_ARRAY_PATHS.has(fullPath) && (Array.isArray(l) || Array.isArray(r))) {
      return mergeStringSet3Way(b, l, r);
    }

    const keyedFn = KEYED_ARRAY_KEY_FNS[fullPath];
    if (keyedFn && (Array.isArray(l) || Array.isArray(r))) {
      return mergeKeyedArray3Way(b, l, r, keyedFn, fullPath, conflicts);
    }

    if (isPlainRecord(l) && isPlainRecord(r)) {
      const bObj = isPlainRecord(b) ? b : {};
      const keys = new Set([...Object.keys(bObj), ...Object.keys(l), ...Object.keys(r)]);
      const out: Record<string, unknown> = {};
      for (const key of [...keys].toSorted((a, bKey) => a.localeCompare(bKey))) {
        const nextPath = relPath ? `${relPath}.${key}` : key;
        const mergedChild = mergeNode(bObj[key], l[key], r[key], nextPath);
        if (mergedChild !== undefined) {
          out[key] = mergedChild;
        }
      }
      return out;
    }

    conflicts.push({
      path: fullPath,
      base: b ?? null,
      local: l ?? null,
      remote: r ?? null,
    });
    return deepClone(r);
  };

  const mergedRaw = mergeNode(bNorm, lNorm, rNorm, '') as EntityPayload;
  const merged = normalizeSyncEntityForMerge(entityType, mergedRaw);

  return {
    merged,
    conflicts,
    changedVsRemote: !deepEqualCanonical(merged, rNorm),
    changedVsLocal: !deepEqualCanonical(merged, lNorm),
  };
}

function emptyByTypeMap(): Record<EntityType, Map<string, EntityPayload>> {
  return {
    place: new Map(),
    source: new Map(),
    person: new Map(),
    event: new Map(),
    kinship_edge: new Map(),
    media: new Map(),
    narrative: new Map(),
  };
}

function readSyncBaseFile(repoDir: string): ResolvedSyncBase | null {
  const fullPath = path.join(repoDir, SYNC_BASE_RELATIVE_PATH);
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (!isPlainRecord(parsed) || parsed['schema'] !== 1 || !isPlainRecord(parsed['entities_by_type'])) {
      return null;
    }
    const rawMap = parsed['entities_by_type'] as Record<string, unknown>;
    const byType = emptyByTypeMap();
    for (const entityType of SYNC_DEPENDENCY_ORDER) {
      const typeBucket = rawMap[entityType];
      if (!isPlainRecord(typeBucket)) continue;
      for (const [id, payload] of Object.entries(typeBucket)) {
        if (isPlainRecord(payload)) {
          byType[entityType].set(id, payload as EntityPayload);
        }
      }
    }
    const headRevisionId =
      typeof parsed['head_revision_id'] === 'number' && Number.isFinite(parsed['head_revision_id'])
        ? parsed['head_revision_id']
        : null;
    return {
      source: 'sync-base',
      gitRef: null,
      headRevisionId,
      byType,
    };
  } catch {
    return null;
  }
}

async function runGitCommand(repoDir: string, args: readonly string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd: repoDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 15_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function resolveGitBaseRef(
  repoDir: string
): Promise<{ source: 'git-merge-base' | 'git-head'; ref: string } | null> {
  const inside = await runGitCommand(repoDir, ['rev-parse', '--is-inside-work-tree']);
  if (inside?.trim() !== 'true') {
    return null;
  }

  for (const upstream of ['@{u}', 'origin/main', 'origin/master']) {
    const mergeBase = await runGitCommand(repoDir, ['merge-base', 'HEAD', upstream]);
    const trimmed = mergeBase?.trim();
    if (trimmed) {
      return { source: 'git-merge-base', ref: trimmed };
    }
  }

  const head = await runGitCommand(repoDir, ['rev-parse', '--verify', 'HEAD']);
  const headTrimmed = head?.trim();
  if (headTrimmed) {
    return { source: 'git-head', ref: headTrimmed };
  }

  return null;
}

async function readGitFileText(repoDir: string, gitRef: string, relPath: string): Promise<string | null> {
  return runGitCommand(repoDir, ['show', `${gitRef}:${relPath}`]);
}

async function loadGitBaseArchive(
  repoDir: string,
  localArchive: LocalArchiveFiles,
  buildSanitized: (archive: LocalArchiveFiles) => {
    byType: Record<EntityType, SanitizedLocalEntry[]>;
  }
): Promise<ResolvedSyncBase | null> {
  const gitBase = await resolveGitBaseRef(repoDir);
  if (!gitBase) {
    return null;
  }

  const [peopleYaml, eventsYaml, placesYaml, sourcesYaml, kinshipYaml, mediaYaml, narrativesYaml] =
    await Promise.all([
      readGitFileText(repoDir, gitBase.ref, 'data/people.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/events.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/places.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/sources.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/kinship.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/media.yaml'),
      readGitFileText(repoDir, gitBase.ref, 'data/narratives.yaml'),
    ]);

  if (peopleYaml === null) {
    return null;
  }

  try {
    const baseArchive: LocalArchiveFiles = {
      siteConfig: localArchive.siteConfig,
      people: parsePeopleYaml(peopleYaml),
      events: eventsYaml !== null ? parseEventsYaml(eventsYaml) : [],
      places: placesYaml !== null ? parsePlacesYaml(placesYaml) : [],
      sources: sourcesYaml !== null ? parseSourcesYaml(sourcesYaml) : [],
      kinship: kinshipYaml !== null ? parseKinshipYaml(kinshipYaml) : [],
      media: mediaYaml !== null ? parseMediaYaml(mediaYaml) : [],
      narratives: narrativesYaml !== null ? parseNarrativesYaml(narrativesYaml) : [],
    };
    const sanitized = buildSanitized(baseArchive);
    const byType = emptyByTypeMap();
    for (const entityType of SYNC_DEPENDENCY_ORDER) {
      for (const entry of sanitized.byType[entityType]) {
        byType[entityType].set(entry.entity_id, entry.data);
      }
    }
    return {
      source: gitBase.source,
      gitRef: gitBase.ref,
      headRevisionId: null,
      byType,
    };
  } catch {
    return null;
  }
}

export async function resolveSyncBase(params: {
  repoDir: string;
  localArchive: LocalArchiveFiles;
  enabled: boolean;
  buildSanitized: (archive: LocalArchiveFiles) => {
    byType: Record<EntityType, SanitizedLocalEntry[]>;
  };
}): Promise<ResolvedSyncBase> {
  if (!params.enabled) {
    return { source: 'none', gitRef: null, headRevisionId: null, byType: null };
  }
  const fromFile = readSyncBaseFile(params.repoDir);
  if (fromFile) {
    return fromFile;
  }
  const fromGit = await loadGitBaseArchive(params.repoDir, params.localArchive, params.buildSanitized);
  if (fromGit) {
    return fromGit;
  }
  return { source: 'none', gitRef: null, headRevisionId: null, byType: null };
}

/**
 * Applies ONLY entity-level delta upserts/deletes back into local `data/*.yaml`,
 * preserving local living people and living-only media untouched.
 */
export function applyLocalDeltaUpdatesToArchive(params: {
  repoDir: string;
  localArchive: LocalArchiveFiles;
  pullUpdates: readonly SyncLocalPullUpdate[];
  pushedPatches: readonly EntityPatch[];
}): { updatedArchive: LocalArchiveFiles; writtenFiles: string[] } {
  const placesById = new Map<string, Place>(params.localArchive.places.map((item) => [item.id, item]));
  const sourcesById = new Map<string, SourceRecord>(
    params.localArchive.sources.map((item) => [item.id, item])
  );
  const peopleById = new Map<string, RawPerson>(params.localArchive.people.map((item) => [item.id, item]));
  const eventsById = new Map<string, RawEvent>(params.localArchive.events.map((item) => [item.id, item]));
  const kinshipById = new Map<string, KinshipEdge>(
    params.localArchive.kinship.map((edge) => [deriveKinshipEdgeId(edge), edge])
  );
  const mediaById = new Map<string, MediaItem>(params.localArchive.media.map((item) => [item.id, item]));
  const narrativesById = new Map<string, Narrative>(
    params.localArchive.narratives.map((item) => [item.id, item])
  );

  const dirtyTypes = new Set<EntityType>();

  const applyUpsert = (entityType: EntityType, entityId: string, data: EntityPayload): void => {
    dirtyTypes.add(entityType);
    switch (entityType) {
      case 'place':
        placesById.set(entityId, parseEntityPayload('place', data));
        break;
      case 'source':
        sourcesById.set(entityId, parseEntityPayload('source', data));
        break;
      case 'person':
        peopleById.set(entityId, parseEntityPayload('person', data));
        break;
      case 'event':
        eventsById.set(entityId, parseEntityPayload('event', data));
        break;
      case 'kinship_edge':
        kinshipById.set(entityId, parseEntityPayload('kinship_edge', data));
        break;
      case 'media':
        mediaById.set(entityId, parseEntityPayload('media', data));
        break;
      case 'narrative':
        narrativesById.set(entityId, parseEntityPayload('narrative', data));
        break;
    }
  };

  const applyDelete = (entityType: EntityType, entityId: string): void => {
    dirtyTypes.add(entityType);
    switch (entityType) {
      case 'place':
        placesById.delete(entityId);
        break;
      case 'source':
        sourcesById.delete(entityId);
        break;
      case 'person':
        peopleById.delete(entityId);
        break;
      case 'event':
        eventsById.delete(entityId);
        break;
      case 'kinship_edge':
        kinshipById.delete(entityId);
        break;
      case 'media':
        mediaById.delete(entityId);
        break;
      case 'narrative':
        narrativesById.delete(entityId);
        break;
    }
  };

  for (const update of params.pullUpdates) {
    if (update.action === 'delete') {
      applyDelete(update.entity_type, update.entity_id);
    } else if (update.data) {
      applyUpsert(update.entity_type, update.entity_id, update.data);
    }
  }

  for (const patch of params.pushedPatches) {
    if (patch.action === 'create' || patch.action === 'update') {
      // Only rewrite local YAML for pushed patches when they changed locally (e.g. auto-merged entities)
      const currentLocal =
        patch.entity_type === 'place'
          ? placesById.get(patch.entity_id)
          : patch.entity_type === 'source'
            ? sourcesById.get(patch.entity_id)
            : patch.entity_type === 'person'
              ? peopleById.get(patch.entity_id)
              : patch.entity_type === 'event'
                ? eventsById.get(patch.entity_id)
                : patch.entity_type === 'kinship_edge'
                  ? kinshipById.get(patch.entity_id)
                  : patch.entity_type === 'media'
                    ? mediaById.get(patch.entity_id)
                    : narrativesById.get(patch.entity_id);
      if (
        !currentLocal ||
        !deepEqualCanonical(
          normalizeSyncEntityForMerge(patch.entity_type, parseEntityPayload(patch.entity_type, currentLocal)),
          normalizeSyncEntityForMerge(patch.entity_type, patch.data)
        )
      ) {
        applyUpsert(patch.entity_type, patch.entity_id, patch.data);
      }
    } else if (patch.action === 'delete') {
      applyDelete(patch.entity_type, patch.entity_id);
    }
  }

  const updatedArchive: LocalArchiveFiles = {
    siteConfig: params.localArchive.siteConfig,
    places: [...placesById.values()],
    sources: [...sourcesById.values()],
    people: [...peopleById.values()],
    events: [...eventsById.values()],
    kinship: [...kinshipById.values()],
    media: [...mediaById.values()],
    narratives: [...narrativesById.values()],
  };

  const dataDir = path.join(params.repoDir, 'data');
  const writtenFiles: string[] = [];

  if (dirtyTypes.has('person')) {
    const filePath = path.join(dataDir, 'people.yaml');
    writeFileAtomicUtf8(filePath, serializePeopleYaml(updatedArchive.people, { sortById: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('place')) {
    const filePath = path.join(dataDir, 'places.yaml');
    writeFileAtomicUtf8(filePath, serializePlacesYaml(updatedArchive.places, { sortById: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('source')) {
    const filePath = path.join(dataDir, 'sources.yaml');
    writeFileAtomicUtf8(filePath, serializeSourcesYaml(updatedArchive.sources, { sortById: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('event')) {
    const filePath = path.join(dataDir, 'events.yaml');
    writeFileAtomicUtf8(filePath, serializeEventsYaml(updatedArchive.events, { sortById: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('kinship_edge')) {
    const filePath = path.join(dataDir, 'kinship.yaml');
    writeFileAtomicUtf8(filePath, serializeKinshipYaml(updatedArchive.kinship, { sortDeterministic: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('media')) {
    const filePath = path.join(dataDir, 'media.yaml');
    writeFileAtomicUtf8(filePath, serializeMediaYaml(updatedArchive.media, { sortById: true }));
    writtenFiles.push(filePath);
  }
  if (dirtyTypes.has('narrative')) {
    const filePath = path.join(dataDir, 'narratives.yaml');
    writeFileAtomicUtf8(filePath, serializeNarrativesYaml(updatedArchive.narratives, { sortById: true }));
    writtenFiles.push(filePath);
  }

  return { updatedArchive, writtenFiles };
}

export function writeSyncBaseFile(params: {
  repoDir: string;
  headRevisionId: number;
  sanitizedByType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
}): string {
  const entitiesByType = {
    place: {},
    source: {},
    person: {},
    event: {},
    kinship_edge: {},
    media: {},
    narrative: {},
  } as Record<EntityType, Record<string, EntityPayload>>;

  for (const entityType of SYNC_DEPENDENCY_ORDER) {
    const sorted = [...params.sanitizedByType[entityType]].toSorted((a, b) =>
      a.entity_id.localeCompare(b.entity_id)
    );
    for (const entry of sorted) {
      entitiesByType[entityType][entry.entity_id] = entry.data;
    }
  }

  const payload: SyncBaseFileV1 = {
    schema: 1,
    head_revision_id: params.headRevisionId,
    updated_at: new Date().toISOString(),
    entities_by_type: entitiesByType,
  };
  const fullPath = path.join(params.repoDir, SYNC_BASE_RELATIVE_PATH);
  writeFileAtomicUtf8(fullPath, `${JSON.stringify(payload, null, 2)}\n`);
  return fullPath;
}
