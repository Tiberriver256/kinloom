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
  type RemoteEntityEntry,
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

const SET_UNION_FIELDS_BY_TYPE: Readonly<Record<EntityType, readonly string[]>> = {
  place: ['alt_names'],
  source: [],
  person: ['alt_names'],
  event: [],
  kinship_edge: [],
  media: ['person_ids', 'event_ids', 'source_ids'],
  narrative: ['source_ids', 'media_ids', 'person_ids', 'place_ids', 'event_ids'],
};

const SET_UNION_FIELD_SETS_BY_TYPE: Readonly<Record<EntityType, ReadonlySet<string>>> = {
  place: new Set(SET_UNION_FIELDS_BY_TYPE.place),
  source: new Set(SET_UNION_FIELDS_BY_TYPE.source),
  person: new Set(SET_UNION_FIELDS_BY_TYPE.person),
  event: new Set(SET_UNION_FIELDS_BY_TYPE.event),
  kinship_edge: new Set(SET_UNION_FIELDS_BY_TYPE.kinship_edge),
  media: new Set(SET_UNION_FIELDS_BY_TYPE.media),
  narrative: new Set(SET_UNION_FIELDS_BY_TYPE.narrative),
};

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
  readonly dirtyDataFilesCount?: number | undefined;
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
  if (a === b) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  const aIsArr = Array.isArray(a);
  const bIsArr = Array.isArray(b);
  if (aIsArr !== bIsArr) {
    return false;
  }
  if (aIsArr) {
    const arrA = a as unknown[];
    const arrB = b as unknown[];
    if (arrA.length !== arrB.length) {
      return false;
    }
    for (let i = 0; i < arrA.length; i += 1) {
      if (!deepEqualCanonical(arrA[i], arrB[i])) {
        return false;
      }
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  let definedCountA = 0;
  for (const key of Object.keys(recA)) {
    const va = recA[key];
    if (va === undefined) {
      continue;
    }
    definedCountA += 1;
    const vb = recB[key];
    if (vb === undefined || !deepEqualCanonical(va, vb)) {
      return false;
    }
  }
  let definedCountB = 0;
  for (const key of Object.keys(recB)) {
    if (recB[key] !== undefined) {
      definedCountB += 1;
    }
  }
  return definedCountA === definedCountB;
}

function isEmptyEffectiveRecord(value: unknown): boolean {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (value[key] !== undefined) {
      return false;
    }
  }
  return true;
}

function isAllStringArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    if (typeof value[i] !== 'string') {
      return false;
    }
  }
  return true;
}

function normalizedStringSetEqual(a: unknown, b: unknown): boolean {
  const normA = a === undefined || a === null ? [] : a;
  const normB = b === undefined || b === null ? [] : b;
  if (normA === normB) {
    return true;
  }
  if (!isAllStringArray(normA) || !isAllStringArray(normB)) {
    return deepEqualCanonical(normA, normB);
  }
  if (normA.length === 0 && normB.length === 0) {
    return true;
  }
  if (normA.length === 1 && normB.length === 1) {
    return normA[0] === normB[0];
  }
  const setA = new Set(normA);
  const setB = new Set(normB);
  if (setA.size !== setB.size) {
    return false;
  }
  for (const item of setA) {
    if (!setB.has(item)) {
      return false;
    }
  }
  return true;
}

function normalizedKeyedArrayEqual(a: unknown, b: unknown, keyFn: (item: unknown) => string): boolean {
  if (a === b) {
    return true;
  }
  if (!Array.isArray(a) || !Array.isArray(b)) {
    return deepEqualCanonical(a, b);
  }
  if (a.length === 0 && b.length === 0) {
    return true;
  }
  if (a.length === 1 && b.length === 1) {
    return deepEqualCanonical(a[0], b[0]);
  }
  const mapA = new Map<string, unknown>();
  for (const item of a) {
    mapA.set(keyFn(item), item);
  }
  const mapB = new Map<string, unknown>();
  for (const item of b) {
    mapB.set(keyFn(item), item);
  }
  if (mapA.size !== mapB.size) {
    return false;
  }
  for (const [key, valA] of mapA) {
    if (!mapB.has(key) || !deepEqualCanonical(valA, mapB.get(key))) {
      return false;
    }
  }
  return true;
}

/**
 * Zero-allocation structural equality under the exact normalization rules of
 * `normalizeSyncEntityForMerge`, avoiding deep clones and stringification on unchanged entities.
 */
export function normalizedEntitiesEqual(entityType: EntityType, a: EntityPayload, b: EntityPayload): boolean {
  if (a === b) {
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;

  if (entityType !== 'kinship_edge') {
    const hpsA = recA['has_primary_source'] === undefined ? true : recA['has_primary_source'];
    const hpsB = recB['has_primary_source'] === undefined ? true : recB['has_primary_source'];
    if (!deepEqualCanonical(hpsA, hpsB)) {
      return false;
    }
  }

  const extA = recA['extensions'];
  const extB = recB['extensions'];
  const effExtA = extA === undefined || isEmptyEffectiveRecord(extA) ? undefined : extA;
  const effExtB = extB === undefined || isEmptyEffectiveRecord(extB) ? undefined : extB;
  if (!deepEqualCanonical(effExtA, effExtB)) {
    return false;
  }

  const setUnionFields = SET_UNION_FIELDS_BY_TYPE[entityType];
  const setUnionSet = SET_UNION_FIELD_SETS_BY_TYPE[entityType];
  for (let i = 0; i < setUnionFields.length; i += 1) {
    const field = setUnionFields[i] as string;
    if (!normalizedStringSetEqual(recA[field], recB[field])) {
      return false;
    }
  }

  const isEvent = entityType === 'event';
  if (isEvent) {
    const participantsFn = KEYED_ARRAY_KEY_FNS['event.participants'];
    const sourcesFn = KEYED_ARRAY_KEY_FNS['event.sources'];
    if (
      participantsFn &&
      !normalizedKeyedArrayEqual(recA['participants'], recB['participants'], participantsFn)
    ) {
      return false;
    }
    if (sourcesFn && !normalizedKeyedArrayEqual(recA['sources'], recB['sources'], sourcesFn)) {
      return false;
    }
  }

  let regularCountA = 0;
  for (const key of Object.keys(recA)) {
    if (
      key === 'extensions' ||
      (key === 'has_primary_source' && entityType !== 'kinship_edge') ||
      setUnionSet.has(key) ||
      (isEvent && (key === 'participants' || key === 'sources'))
    ) {
      continue;
    }
    const va = recA[key];
    if (va === undefined) {
      continue;
    }
    regularCountA += 1;
    const vb = recB[key];
    if (vb === undefined || !deepEqualCanonical(va, vb)) {
      return false;
    }
  }

  let regularCountB = 0;
  for (const key of Object.keys(recB)) {
    if (
      key === 'extensions' ||
      (key === 'has_primary_source' && entityType !== 'kinship_edge') ||
      setUnionSet.has(key) ||
      (isEvent && (key === 'participants' || key === 'sources'))
    ) {
      continue;
    }
    if (recB[key] !== undefined) {
      regularCountB += 1;
    }
  }

  return regularCountA === regularCountB;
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

  for (const field of SET_UNION_FIELDS_BY_TYPE[entityType]) {
    const current = obj[field];
    if (current === undefined || current === null) {
      obj[field] = [];
    } else if (isAllStringArray(current)) {
      obj[field] = [...new Set(current)].toSorted((a, b) => a.localeCompare(b));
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
    const fullPath = relPath ? `${entityType}.${relPath}` : entityType;

    // Privacy monotonicity: living always wins if either side marks living
    if (fullPath === 'person.is_living' && (l === true || r === true)) {
      return true;
    }

    if (deepEqualCanonical(l, r)) return deepClone(l);
    if (deepEqualCanonical(l, b)) return deepClone(r);
    if (deepEqualCanonical(r, b)) return deepClone(l);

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
  if (entityType === 'person' && (lNorm['is_living'] === true || rNorm['is_living'] === true)) {
    mergedRaw['is_living'] = true;
  }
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
  const [revInfo, refsOutput] = await Promise.all([
    runGitCommand(repoDir, ['rev-parse', '--is-inside-work-tree', 'HEAD', '--symbolic-full-name', 'HEAD']),
    runGitCommand(repoDir, [
      'for-each-ref',
      '--format=%(refname)\t%(objectname)\t%(upstream)',
      'refs/heads',
      'refs/remotes',
    ]),
  ]);
  if (!revInfo) {
    return null;
  }
  const revLines = revInfo
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (revLines[0] !== 'true' || !revLines[1]) {
    return null;
  }
  const headSha = revLines[1];
  const headRefName = revLines[2] ?? 'HEAD';

  const refObjects = new Map<string, string>();
  let upstreamRef = '';
  if (refsOutput) {
    for (const line of refsOutput.split(/\r?\n/)) {
      if (!line) continue;
      const [refName, objSha, upRef] = line.split('\t');
      if (refName && objSha) {
        refObjects.set(refName, objSha);
      }
      if (refName === headRefName && upRef) {
        upstreamRef = upRef;
      }
    }
  }

  const candidates: Array<{ ref: string; sha: string }> = [];
  if (upstreamRef) {
    candidates.push({ ref: upstreamRef, sha: refObjects.get(upstreamRef) ?? '' });
  }
  const originMainSha = refObjects.get('refs/remotes/origin/main');
  if (originMainSha) {
    candidates.push({ ref: 'refs/remotes/origin/main', sha: originMainSha });
  }
  const originMasterSha = refObjects.get('refs/remotes/origin/master');
  if (originMasterSha) {
    candidates.push({ ref: 'refs/remotes/origin/master', sha: originMasterSha });
  }

  for (const candidate of candidates) {
    if (candidate.sha && candidate.sha === headSha) {
      return { source: 'git-merge-base', ref: headSha };
    }
    const mergeBase = await runGitCommand(repoDir, ['merge-base', 'HEAD', candidate.ref]);
    const trimmed = mergeBase?.trim();
    if (trimmed) {
      return { source: 'git-merge-base', ref: trimmed };
    }
  }

  return { source: 'git-head', ref: headSha };
}

async function readGitFileText(repoDir: string, gitRef: string, relPath: string): Promise<string | null> {
  return runGitCommand(repoDir, ['show', `${gitRef}:${relPath}`]);
}

function parseGitPathLines(output: string | null): Set<string> {
  const result = new Set<string>();
  if (!output) {
    return result;
  }
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      result.add(trimmed);
    }
  }
  return result;
}

async function loadGitArchiveAtRef(
  repoDir: string,
  gitRef: string,
  localArchive: LocalArchiveFiles,
  buildSanitized: (archive: LocalArchiveFiles) => {
    byType: Record<EntityType, SanitizedLocalEntry[]>;
  },
  sanitizedLocal?: {
    byType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  }
): Promise<{ byType: Record<EntityType, Map<string, EntityPayload>>; dirtyCount: number } | null> {
  // Probe which data/*.yaml files exist in gitRef and which differ from the working tree
  // so unchanged YAML files skip `git show`, YAML parsing, and redundant re-sanitization.
  const [treeOutput, diffOutput] = await Promise.all([
    runGitCommand(repoDir, ['ls-tree', '--name-only', gitRef, '--', 'data/']),
    runGitCommand(repoDir, ['diff', '--name-only', gitRef, '--', 'data/']),
  ]);

  const treeFiles = parseGitPathLines(treeOutput);
  if (!treeFiles.has('data/people.yaml')) {
    return null;
  }
  const dirtyFiles = parseGitPathLines(diffOutput);

  const shouldFetch = (relPath: string): boolean => treeFiles.has(relPath) && dirtyFiles.has(relPath);
  const [peopleYaml, eventsYaml, placesYaml, sourcesYaml, kinshipYaml, mediaYaml, narrativesYaml] =
    await Promise.all([
      shouldFetch('data/people.yaml') ? readGitFileText(repoDir, gitRef, 'data/people.yaml') : null,
      shouldFetch('data/events.yaml') ? readGitFileText(repoDir, gitRef, 'data/events.yaml') : null,
      shouldFetch('data/places.yaml') ? readGitFileText(repoDir, gitRef, 'data/places.yaml') : null,
      shouldFetch('data/sources.yaml') ? readGitFileText(repoDir, gitRef, 'data/sources.yaml') : null,
      shouldFetch('data/kinship.yaml') ? readGitFileText(repoDir, gitRef, 'data/kinship.yaml') : null,
      shouldFetch('data/media.yaml') ? readGitFileText(repoDir, gitRef, 'data/media.yaml') : null,
      shouldFetch('data/narratives.yaml') ? readGitFileText(repoDir, gitRef, 'data/narratives.yaml') : null,
    ]);

  if (shouldFetch('data/people.yaml') && peopleYaml === null) {
    return null;
  }

  try {
    const peopleChanged = dirtyFiles.has('data/people.yaml');
    const eventsChanged = !treeFiles.has('data/events.yaml') || dirtyFiles.has('data/events.yaml');
    const mediaChanged = !treeFiles.has('data/media.yaml') || dirtyFiles.has('data/media.yaml');
    const placesChanged = !treeFiles.has('data/places.yaml') || dirtyFiles.has('data/places.yaml');
    const sourcesChanged = !treeFiles.has('data/sources.yaml') || dirtyFiles.has('data/sources.yaml');
    const kinshipChanged = !treeFiles.has('data/kinship.yaml') || dirtyFiles.has('data/kinship.yaml');
    const narrativesChanged =
      !treeFiles.has('data/narratives.yaml') || dirtyFiles.has('data/narratives.yaml');

    const basePeople = peopleChanged ? parsePeopleYaml(peopleYaml as string) : localArchive.people;
    const baseEvents = !treeFiles.has('data/events.yaml')
      ? []
      : eventsYaml !== null
        ? parseEventsYaml(eventsYaml)
        : localArchive.events;
    const basePlaces = !treeFiles.has('data/places.yaml')
      ? []
      : placesYaml !== null
        ? parsePlacesYaml(placesYaml)
        : localArchive.places;
    const baseSources = !treeFiles.has('data/sources.yaml')
      ? []
      : sourcesYaml !== null
        ? parseSourcesYaml(sourcesYaml)
        : localArchive.sources;
    const baseKinship = !treeFiles.has('data/kinship.yaml')
      ? []
      : kinshipYaml !== null
        ? parseKinshipYaml(kinshipYaml)
        : localArchive.kinship;
    const baseMedia = !treeFiles.has('data/media.yaml')
      ? []
      : mediaYaml !== null
        ? parseMediaYaml(mediaYaml)
        : localArchive.media;
    const baseNarratives = !treeFiles.has('data/narratives.yaml')
      ? []
      : narrativesYaml !== null
        ? parseNarrativesYaml(narrativesYaml)
        : localArchive.narratives;

    const byType = emptyByTypeMap();
    if (sanitizedLocal) {
      // Reuse already-sanitized local entries for completely unchanged collections.
      // `event` and `media` privacy sanitization depends on `people` (and `media` depends on `events`),
      // so re-sanitize the privacy-coupled group whenever any upstream file in that group changed.
      const needPrivacyGroup = peopleChanged || eventsChanged || mediaChanged;
      const needAnySanitize =
        needPrivacyGroup || placesChanged || sourcesChanged || kinshipChanged || narrativesChanged;

      const reusableTypes = new Set<EntityType>();
      if (!needPrivacyGroup) {
        reusableTypes.add('person');
        reusableTypes.add('event');
        reusableTypes.add('media');
      }
      if (!placesChanged) reusableTypes.add('place');
      if (!sourcesChanged) reusableTypes.add('source');
      if (!kinshipChanged) reusableTypes.add('kinship_edge');
      if (!narrativesChanged) reusableTypes.add('narrative');

      for (const entityType of reusableTypes) {
        for (const entry of sanitizedLocal.byType[entityType]) {
          byType[entityType].set(entry.entity_id, entry.data);
        }
      }

      if (needAnySanitize) {
        const subsetSanitized = buildSanitized({
          siteConfig: localArchive.siteConfig,
          people: needPrivacyGroup ? basePeople : [],
          events: needPrivacyGroup ? baseEvents : [],
          media: needPrivacyGroup ? baseMedia : [],
          places: placesChanged ? basePlaces : [],
          sources: sourcesChanged ? baseSources : [],
          kinship: kinshipChanged ? baseKinship : [],
          narratives: narrativesChanged ? baseNarratives : [],
        });
        for (const entityType of SYNC_DEPENDENCY_ORDER) {
          if (reusableTypes.has(entityType)) continue;
          for (const entry of subsetSanitized.byType[entityType]) {
            byType[entityType].set(entry.entity_id, entry.data);
          }
        }
      }
    } else {
      const sanitized = buildSanitized({
        siteConfig: localArchive.siteConfig,
        people: basePeople,
        events: baseEvents,
        places: basePlaces,
        sources: baseSources,
        kinship: baseKinship,
        media: baseMedia,
        narratives: baseNarratives,
      });
      for (const entityType of SYNC_DEPENDENCY_ORDER) {
        for (const entry of sanitized.byType[entityType]) {
          byType[entityType].set(entry.entity_id, entry.data);
        }
      }
    }

    return { byType, dirtyCount: dirtyFiles.size };
  } catch {
    return null;
  }
}

async function loadGitBaseArchive(
  repoDir: string,
  localArchive: LocalArchiveFiles,
  buildSanitized: (archive: LocalArchiveFiles) => {
    byType: Record<EntityType, SanitizedLocalEntry[]>;
  },
  sanitizedLocal?: {
    byType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  }
): Promise<ResolvedSyncBase | null> {
  const gitBase = await resolveGitBaseRef(repoDir);
  if (!gitBase) {
    return null;
  }
  const loaded = await loadGitArchiveAtRef(
    repoDir,
    gitBase.ref,
    localArchive,
    buildSanitized,
    sanitizedLocal
  );
  if (!loaded) {
    return null;
  }
  return {
    source: gitBase.source,
    gitRef: gitBase.ref,
    headRevisionId: null,
    byType: loaded.byType,
    dirtyDataFilesCount: loaded.dirtyCount,
  };
}

function countNormalizedEntityDiffs(
  candidateByType: Readonly<Record<EntityType, ReadonlyMap<string, EntityPayload>>>,
  remoteByType: Readonly<Record<EntityType, ReadonlyMap<string, RemoteEntityEntry>>>,
  selectedTypes: readonly EntityType[]
): number {
  let diffs = 0;
  for (const entityType of selectedTypes) {
    const candMap = candidateByType[entityType] ?? new Map<string, EntityPayload>();
    const remoteMap = remoteByType[entityType] ?? new Map<string, RemoteEntityEntry>();
    for (const [id, candData] of candMap.entries()) {
      if (entityType === 'person' && candData['is_living'] === true) {
        continue;
      }
      const remoteEntry = remoteMap.get(id);
      if (!remoteEntry) {
        diffs += 1;
      } else if (
        !(entityType === 'person' && remoteEntry.data['is_living'] === true) &&
        !normalizedEntitiesEqual(entityType, candData, remoteEntry.data)
      ) {
        diffs += 1;
      }
    }
    for (const [id, remoteEntry] of remoteMap.entries()) {
      if (entityType === 'person' && remoteEntry.data['is_living'] === true) {
        continue;
      }
      if (!candMap.has(id)) {
        diffs += 1;
      }
    }
  }
  return diffs;
}

/**
 * When `.kinloom/sync-base.json` does not exist yet and the working tree is clean against
 * `git-merge-base`/`git-head` (e.g., user ran `git commit && git push` before `kinloom sync`),
 * walking back recent `data/` commits finds the true pre-commit ancestor closest to live D1
 * so committed local work is pushed rather than reverted by the older remote snapshot.
 */
export async function refineCleanGitBaseAgainstRemote(params: {
  repoDir: string;
  resolvedBase: ResolvedSyncBase;
  localArchive: LocalArchiveFiles;
  sanitizedLocal: {
    byType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  };
  remoteByType: Readonly<Record<EntityType, ReadonlyMap<string, RemoteEntityEntry>>>;
  selectedTypes: readonly EntityType[];
  buildSanitized: (archive: LocalArchiveFiles) => {
    byType: Record<EntityType, SanitizedLocalEntry[]>;
  };
}): Promise<ResolvedSyncBase> {
  const { resolvedBase } = params;
  if (
    (resolvedBase.source !== 'git-merge-base' && resolvedBase.source !== 'git-head') ||
    resolvedBase.dirtyDataFilesCount !== 0 ||
    !resolvedBase.gitRef ||
    !resolvedBase.byType
  ) {
    return resolvedBase;
  }

  const headDist = countNormalizedEntityDiffs(resolvedBase.byType, params.remoteByType, params.selectedTypes);
  if (headDist === 0) {
    return resolvedBase;
  }

  // Gather up to 5 recent ancestor commits before commits touching `data/`
  const logOut = await runGitCommand(params.repoDir, [
    'log',
    '-n',
    '5',
    '--first-parent',
    '--format=%P',
    resolvedBase.gitRef,
    '--',
    'data/',
  ]);
  if (!logOut) {
    return resolvedBase;
  }
  const candidateRefs: string[] = [];
  const seen = new Set<string>([resolvedBase.gitRef]);
  for (const line of logOut.split(/\r?\n/)) {
    const firstParent = line.trim().split(/\s+/)[0];
    if (firstParent && !seen.has(firstParent)) {
      seen.add(firstParent);
      candidateRefs.push(firstParent);
    }
  }

  let bestDist = headDist;
  let bestRef = resolvedBase.gitRef;
  let bestByType = resolvedBase.byType;

  for (const candRef of candidateRefs) {
    const loaded = await loadGitArchiveAtRef(
      params.repoDir,
      candRef,
      params.localArchive,
      params.buildSanitized,
      params.sanitizedLocal
    );
    if (!loaded) {
      continue;
    }
    const candDist = countNormalizedEntityDiffs(loaded.byType, params.remoteByType, params.selectedTypes);
    if (candDist < bestDist) {
      bestDist = candDist;
      bestRef = candRef;
      bestByType = loaded.byType;
      if (candDist === 0) {
        break;
      }
    } else {
      // Distance stopped improving; earlier commits are further from remote
      break;
    }
  }

  if (bestDist < headDist) {
    return {
      source: resolvedBase.source,
      gitRef: bestRef,
      headRevisionId: null,
      byType: bestByType,
      dirtyDataFilesCount: 1,
    };
  }

  return resolvedBase;
}

export async function resolveSyncBase(params: {
  repoDir: string;
  localArchive: LocalArchiveFiles;
  sanitizedLocal?: {
    byType: Readonly<Record<EntityType, readonly SanitizedLocalEntry[]>>;
  };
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
  const fromGit = await loadGitBaseArchive(
    params.repoDir,
    params.localArchive,
    params.buildSanitized,
    params.sanitizedLocal
  );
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
        !normalizedEntitiesEqual(
          patch.entity_type,
          parseEntityPayload(patch.entity_type, currentLocal),
          patch.data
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
  writeFileAtomicUtf8(fullPath, `${JSON.stringify(payload)}\n`);
  return fullPath;
}
