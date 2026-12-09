import type {
  ArchiveCapabilities,
  EntityDiffSummary,
  EntityPayload,
  EntityType,
  FieldDiff,
  OptimisticConflictError,
} from '@kinloom/core';
import { asRevisionId } from '@kinloom/core';

export {
  ApiClientError,
  normalizeAssetBase,
  parseErrorEnvelope,
  stripTrailingSlash,
} from './apiError.js';

export interface HttpWikiDataSourceOptions {
  /** Base origin or path prefix, defaults to '' (same-origin). */
  apiBaseUrl?: string;
  /** Optional static asset base URL for readings.json fallback. */
  assetBaseUrl?: string;
  /** Optional explicit manifest/capability gate for /data/readings.json fetches. */
  hasReadings?: boolean;
  /** Optional explicit manifest/capability gate for /data/media-checklist.json fetches. */
  hasMediaChecklist?: boolean;
  /** Optional pre-hydrated capabilities from GET /api/bootstrap. */
  initialCapabilities?: ArchiveCapabilities | undefined;
  fetchImpl?: typeof fetch;
}

const VALID_ENTITY_TYPES = new Set<string>([
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseEntityDiffSummary(raw: unknown): EntityDiffSummary {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid conflict diff summary');
  }
  if (!Array.isArray(raw['fields'])) {
    throw new Error('Invalid conflict diff.fields');
  }
  const fields: FieldDiff[] = raw['fields'].map((entry) => {
    if (!isPlainObject(entry) || typeof entry['path'] !== 'string') {
      throw new Error('Invalid conflict diff field entry');
    }
    const kind = entry['kind'];
    if (kind !== 'added' && kind !== 'removed' && kind !== 'changed') {
      throw new Error('Invalid conflict diff field kind');
    }
    return {
      path: entry['path'],
      kind,
      ...(Object.hasOwn(entry, 'before') ? { before: entry['before'] } : {}),
      ...(Object.hasOwn(entry, 'after') ? { after: entry['after'] } : {}),
    };
  });
  const addedCount = raw['addedCount'];
  const removedCount = raw['removedCount'];
  const changedCount = raw['changedCount'];
  const hasChanges = raw['hasChanges'];
  if (
    typeof addedCount !== 'number' ||
    !Number.isInteger(addedCount) ||
    addedCount < 0 ||
    typeof removedCount !== 'number' ||
    !Number.isInteger(removedCount) ||
    removedCount < 0 ||
    typeof changedCount !== 'number' ||
    !Number.isInteger(changedCount) ||
    changedCount < 0 ||
    typeof hasChanges !== 'boolean'
  ) {
    throw new Error('Invalid conflict diff counts');
  }
  return { fields, addedCount, removedCount, changedCount, hasChanges };
}

export function normalizeConflict(details: unknown): OptimisticConflictError {
  if (!isPlainObject(details)) {
    throw new Error('Invalid optimistic conflict details');
  }
  const kind = details['kind'] === undefined ? 'conflict' : details['kind'];
  if (kind !== 'conflict') {
    throw new Error('Invalid conflict kind');
  }
  const entityType = details['entity_type'];
  if (typeof entityType !== 'string' || !VALID_ENTITY_TYPES.has(entityType)) {
    throw new Error('Invalid conflict entity_type');
  }
  const entityId = details['entity_id'];
  if (typeof entityId !== 'string' || entityId.length < 1) {
    throw new Error('Invalid conflict entity_id');
  }
  const expectedParent = details['expected_parent_revision_id'];
  if (
    expectedParent !== null &&
    (typeof expectedParent !== 'number' || !Number.isInteger(expectedParent) || expectedParent <= 0)
  ) {
    throw new Error('Invalid conflict expected_parent_revision_id');
  }
  const serverRev = details['server_revision_id'];
  if (typeof serverRev !== 'number' || !Number.isInteger(serverRev) || serverRev <= 0) {
    throw new Error('Invalid conflict server_revision_id');
  }
  const serverEntity = details['server_entity'];
  if (serverEntity !== null && !isPlainObject(serverEntity)) {
    throw new Error('Invalid conflict server_entity');
  }
  const serverDeletedAt = details['server_deleted_at'];
  if (serverDeletedAt !== null && typeof serverDeletedAt !== 'string') {
    throw new Error('Invalid conflict server_deleted_at');
  }
  const lastAuthorName = details['last_author_name'];
  const lastUpdatedAt = details['last_updated_at'];
  if (typeof lastAuthorName !== 'string' || typeof lastUpdatedAt !== 'string') {
    throw new Error('Invalid conflict author or timestamp');
  }
  const diff = parseEntityDiffSummary(details['diff']);
  return {
    kind: 'conflict',
    entity_type: entityType as EntityType,
    entity_id: entityId,
    expected_parent_revision_id: expectedParent === null ? null : asRevisionId(expectedParent),
    server_revision_id: asRevisionId(serverRev),
    server_entity: serverEntity as EntityPayload | null,
    server_deleted_at: serverDeletedAt,
    last_author_name: lastAuthorName,
    last_updated_at: lastUpdatedAt,
    diff,
  };
}
