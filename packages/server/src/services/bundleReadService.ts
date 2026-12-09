import {
  type ArchiveRawSnapshot,
  type BundleCache,
  type CachedBundleObject,
  type Clock,
  type EntityPayload,
  type EntityReadStore,
  type EntityType,
  type ExtractedSnapshotCollections,
  extractCollectionsFromSnapshot,
  filterMediaForPrivacy,
  type KinloomSiteConfig,
  parseEntityPayload,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionId,
  type RevisionLogStore,
  type RevisionQuery,
  type RevisionRecord,
  redactSingleRawPerson,
  resolveEffectiveLiving,
  type StoredEntityRow,
  sanitizeRawEventForWrite,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
  storedRecordToEntityPayload,
  toEntityPayload,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';

export interface BundleReadServiceDeps {
  repository: EntityReadStore & RevisionLogStore;
  bundleCache: BundleCache;
  clock: Clock;
  siteConfig: KinloomSiteConfig;
}

export type GetBundleResult =
  | { status: 'not_modified'; etag: string }
  | { status: 'hit'; object: CachedBundleObject };

export type ExportYamlResult =
  | { status: 'not_modified'; etag: string; head_revision_id: RevisionId }
  | {
      status: 'ok';
      etag: string;
      head_revision_id: RevisionId;
      exported_at: string;
      files: Record<string, string>;
    };

export type ExportSnapshotResult =
  | { status: 'not_modified'; etag: string; head_revision_id: RevisionId }
  | {
      status: 'ok';
      etag: string;
      head_revision_id: RevisionId;
      exported_at: string;
      snapshot: ArchiveRawSnapshot;
    };

function parseRevisionFromEtag(etag: string): number | null {
  const match = /^"?r(\d+)(?:-[a-f0-9]+)?"?$/i.exec(etag.trim());
  if (!match) {
    return null;
  }
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

export interface BundleReadTelemetry {
  now(): number;
  recordSpan(span: 'd1' | 'r2' | 'bundle', durationMs: number): void;
  setCacheStatus(status: 'hit' | 'miss' | 'not_modified' | 'bypass'): void;
  setBundleRevision(revision: number | null): void;
}

async function timeServiceSpan<T>(
  telemetry: BundleReadTelemetry | undefined,
  span: 'd1' | 'r2' | 'bundle',
  fn: () => Promise<T>
): Promise<T> {
  if (!telemetry) {
    return fn();
  }
  const start = telemetry.now();
  try {
    return await fn();
  } finally {
    const elapsed = telemetry.now() - start;
    telemetry.recordSpan(span, Math.max(0, elapsed));
  }
}

export class BundleReadService {
  private readonly repository: EntityReadStore & RevisionLogStore;
  private readonly bundleCache: BundleCache;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;

  constructor(deps: BundleReadServiceDeps) {
    this.repository = deps.repository;
    this.bundleCache = deps.bundleCache;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
  }

  async getBundle(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<GetBundleResult> {
    const { telemetry } = params;
    const [headRev, cached] = await Promise.all([
      timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId()),
      timeServiceSpan(telemetry, 'r2', () => this.bundleCache.getCached(params.ifNoneMatch)),
    ]);

    if (cached.status === 'not_modified') {
      const cachedRev = parseRevisionFromEtag(cached.etag);
      if (cachedRev !== null && cachedRev >= headRev) {
        telemetry?.setCacheStatus('not_modified');
        telemetry?.setBundleRevision(cachedRev);
        return cached;
      }
    } else if (cached.status === 'hit') {
      if (cached.object.revision_id >= headRev) {
        telemetry?.setCacheStatus('hit');
        telemetry?.setBundleRevision(cached.object.revision_id);
        return cached;
      }
      if (typeof cached.object.body !== 'string') {
        await cached.object.body.cancel().catch(() => undefined);
      }
    }

    telemetry?.setCacheStatus('miss');
    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    const rebuilt = await timeServiceSpan(telemetry, 'r2', () => this.bundleCache.rebuildAndStore(snapshot));
    telemetry?.setBundleRevision(rebuilt.revision_id);
    if (matchesIfNoneMatch(params.ifNoneMatch, rebuilt.etag)) {
      telemetry?.setCacheStatus('not_modified');
      return { status: 'not_modified', etag: rebuilt.etag };
    }
    return { status: 'hit', object: rebuilt };
  }

  async getEntity(params: { entityType: EntityType; entityId: string }): Promise<{
    entity: EntityPayload;
    current_revision_id: RevisionId;
    has_primary_source: boolean;
    deleted_at: string | null;
    updated_at: string;
  }> {
    const row = await this.repository.getEntity(params.entityType, params.entityId);
    if (!row) {
      throw new KinloomHttpError(
        404,
        'NOT_FOUND',
        `Entity ${params.entityType}/${params.entityId} was not found.`
      );
    }

    if ('edge' in row) {
      return {
        entity: storedRecordToEntityPayload(row),
        current_revision_id: row.current_revision_id,
        has_primary_source: true,
        deleted_at: row.deleted_at,
        updated_at: row.updated_at,
      };
    }

    const redactedEntity = await this.redactEntityForRead(row.entity_type, row.data);
    return {
      entity: redactedEntity,
      current_revision_id: row.current_revision_id,
      has_primary_source: row.has_primary_source,
      deleted_at: row.deleted_at,
      updated_at: row.updated_at,
    };
  }

  async listRevisions(query: RevisionQuery): Promise<{
    items: readonly RevisionRecord[];
    next_cursor: RevisionId | null;
    batches: Record<string, RevisionBatchMeta>;
  }> {
    const limit = query.limit === undefined ? 50 : Math.min(200, Math.max(1, query.limit));
    const listed = await this.repository.listRevisions({
      ...query,
      limit,
    });

    const batchIds: string[] = [];
    const seen = new Set<string>();
    for (const item of listed.items) {
      if (item.batch_id && !seen.has(item.batch_id)) {
        seen.add(item.batch_id);
        batchIds.push(item.batch_id);
      }
    }

    const batches: Record<string, RevisionBatchMeta> = {};
    if (batchIds.length > 0 && this.repository.listRevisionBatchesByIds) {
      const metaMap = await this.repository.listRevisionBatchesByIds(batchIds);
      for (const [batchId, meta] of metaMap.entries()) {
        batches[batchId] = meta;
      }
    }

    return {
      items: listed.items,
      next_cursor: listed.next_cursor,
      batches,
    };
  }

  async exportYaml(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<ExportYamlResult> {
    const { telemetry } = params;
    const headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
    const etag = `"r${headRev}"`;
    if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
      telemetry?.setCacheStatus('not_modified');
      telemetry?.setBundleRevision(headRev);
      return { status: 'not_modified', etag, head_revision_id: headRev };
    }

    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    telemetry?.setCacheStatus('bypass');
    telemetry?.setBundleRevision(snapshot.head_revision_id);
    const collections = extractCollectionsFromSnapshot(snapshot);
    const { redactedPeople, redactedEvents, redactedMedia } = this.applyExportPrivacy(collections);

    const files: Record<string, string> = {
      'people.yaml': serializePeopleYaml(redactedPeople, { sortById: true }),
      'events.yaml': serializeEventsYaml(redactedEvents, { sortById: true }),
      'places.yaml': serializePlacesYaml(collections.places, { sortById: true }),
      'sources.yaml': serializeSourcesYaml(collections.sources, { sortById: true }),
      'kinship.yaml': serializeKinshipYaml(collections.kinship, { sortDeterministic: true }),
      'media.yaml': serializeMediaYaml(redactedMedia, { sortById: true }),
      'narratives.yaml': serializeNarrativesYaml(collections.narratives, { sortById: true }),
    };

    const actualEtag = `"r${snapshot.head_revision_id}"`;
    return {
      status: 'ok',
      etag: actualEtag,
      head_revision_id: snapshot.head_revision_id,
      exported_at: this.clock.nowIso(),
      files,
    };
  }

  async exportSnapshot(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<ExportSnapshotResult> {
    const { telemetry } = params;
    if (params.ifNoneMatch !== null) {
      const headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
      const etag = `"r${headRev}"`;
      if (matchesIfNoneMatch(params.ifNoneMatch, etag)) {
        telemetry?.setCacheStatus('not_modified');
        telemetry?.setBundleRevision(headRev);
        return { status: 'not_modified', etag, head_revision_id: headRev };
      }
    }

    const snapshot = await timeServiceSpan(telemetry, 'd1', () => this.repository.loadActiveSnapshot());
    telemetry?.setCacheStatus('bypass');
    telemetry?.setBundleRevision(snapshot.head_revision_id);

    // Pass 1: redact people to compute effective living IDs and person metadata map.
    const referenceYear = this.clock.currentYear();
    const livingIds = new Set<string>();
    const peopleById = new Map<string, RawPerson>();
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'person') {
        continue;
      }
      const parsed = parseEntityPayload('person', row.data);
      if (resolveEffectiveLiving(parsed, this.siteConfig.privacy, referenceYear)) {
        livingIds.add(parsed.id);
      }
      const redacted = redactSingleRawPerson(parsed, 'private', {
        privacy: this.siteConfig.privacy,
        referenceYear,
      });
      peopleById.set(redacted.id, redacted);
    }

    // Pass 2: redact only events with a living participant (or malformed participants) and track
    // living-participant event IDs for media privacy filtering.
    const livingEventIds = new Set<string>();
    const redactedEventsById = new Map<string, RawEvent>();
    for (const row of snapshot.entities) {
      if (row.entity_type !== 'event') {
        continue;
      }
      const rawParticipants = row.data['participants'];
      if (Array.isArray(rawParticipants)) {
        let hasLivingParticipant = false;
        let allParticipantsValid = true;
        for (let i = 0; i < rawParticipants.length; i += 1) {
          const pt = rawParticipants[i];
          if (
            typeof pt !== 'object' ||
            pt === null ||
            typeof (pt as { person_id?: unknown }).person_id !== 'string'
          ) {
            allParticipantsValid = false;
            break;
          }
          if (livingIds.has((pt as { person_id: string }).person_id)) {
            hasLivingParticipant = true;
          }
        }
        if (allParticipantsValid && !hasLivingParticipant) {
          continue;
        }
      }
      const parsed = parseEntityPayload('event', row.data);
      const sanitized = sanitizeRawEventForWrite(parsed, livingIds, this.siteConfig.privacy);
      redactedEventsById.set(sanitized.id, sanitized);
      if (sanitized.participants.some((pt) => livingIds.has(pt.person_id))) {
        livingEventIds.add(sanitized.id);
      }
    }

    // Pass 3: assemble redacted snapshot entities with zero redundant Zod-parsing or deep-cloning
    // for untouched place, source, narrative, event, and privacy-safe media rows.
    const stripLivingPortraits = this.siteConfig.privacy.stripLivingPortraits;
    const redactedEntities: StoredEntityRow[] = [];
    for (const row of snapshot.entities) {
      if (row.entity_type === 'person') {
        const redacted = peopleById.get(row.entity_id);
        if (redacted) {
          redactedEntities.push({
            ...row,
            data: toEntityPayload(redacted),
          });
        }
      } else if (row.entity_type === 'event') {
        const redacted = redactedEventsById.get(row.entity_id);
        if (redacted) {
          redactedEntities.push({
            ...row,
            data: toEntityPayload(redacted),
          });
        } else {
          redactedEntities.push(row);
        }
      } else if (row.entity_type === 'media') {
        const data = row.data;
        const legacyPersonId = data['person_id'];
        const rawPersonIds = data['person_ids'];
        if (
          (legacyPersonId !== undefined && legacyPersonId !== null && legacyPersonId !== '') ||
          (rawPersonIds !== undefined && !Array.isArray(rawPersonIds))
        ) {
          const parsedMedia = parseEntityPayload('media', data);
          const eventsForMedia = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
          if (parsedMedia.event_id && livingEventIds.has(parsedMedia.event_id)) {
            const livingEv = redactedEventsById.get(parsedMedia.event_id);
            if (livingEv) {
              eventsForMedia.set(livingEv.id, { id: livingEv.id, participants: livingEv.participants });
            }
          }
          const filtered = filterMediaForPrivacy([parsedMedia], peopleById, eventsForMedia, {
            cloneInputs: false,
            stripLivingPortraits,
          });
          const allowed = filtered[0];
          if (allowed) {
            redactedEntities.push({
              ...row,
              data: toEntityPayload(allowed),
            });
          }
          continue;
        }
        let blocked = false;
        if (Array.isArray(rawPersonIds)) {
          for (let i = 0; i < rawPersonIds.length; i += 1) {
            const pid = rawPersonIds[i];
            if (typeof pid !== 'string') {
              blocked = true;
              break;
            }
            const person = peopleById.get(pid);
            if (!person || (stripLivingPortraits && person.is_living)) {
              blocked = true;
              break;
            }
          }
        }
        if (blocked) {
          continue;
        }
        const eventId = data['event_id'];
        if (stripLivingPortraits && typeof eventId === 'string' && livingEventIds.has(eventId)) {
          continue;
        }
        redactedEntities.push(row);
      } else {
        redactedEntities.push(row);
      }
    }

    const actualEtag = `"r${snapshot.head_revision_id}"`;
    return {
      status: 'ok',
      etag: actualEtag,
      head_revision_id: snapshot.head_revision_id,
      exported_at: this.clock.nowIso(),
      snapshot: {
        head_revision_id: snapshot.head_revision_id,
        entities: redactedEntities,
        kinship: snapshot.kinship,
      },
    };
  }

  private async redactEntityForRead(
    entityType: Exclude<EntityType, 'kinship_edge'>,
    rawData: EntityPayload
  ): Promise<EntityPayload> {
    if (entityType === 'person') {
      const parsed = parseEntityPayload('person', rawData);
      const redacted = redactSingleRawPerson(parsed, 'private', {
        privacy: this.siteConfig.privacy,
        referenceYear: this.clock.currentYear(),
      });
      return toEntityPayload(redacted);
    }
    if (entityType === 'event') {
      const parsed = parseEntityPayload('event', rawData);
      const livingIds = await this.repository.getLivingPersonIds();
      const sanitized = sanitizeRawEventForWrite(parsed, livingIds, this.siteConfig.privacy);
      return toEntityPayload(sanitized);
    }
    return structuredClone(rawData);
  }

  private applyExportPrivacy(
    collections: Pick<ExtractedSnapshotCollections, 'people' | 'events' | 'media'>
  ): {
    redactedPeople: RawPerson[];
    redactedEvents: RawEvent[];
    redactedMedia: ExtractedSnapshotCollections['media'];
  } {
    const referenceYear = this.clock.currentYear();
    const livingIds = new Set<string>();
    const redactedPeople = collections.people.map((person) => {
      if (resolveEffectiveLiving(person, this.siteConfig.privacy, referenceYear)) {
        livingIds.add(person.id);
      }
      return redactSingleRawPerson(person, 'private', {
        privacy: this.siteConfig.privacy,
        referenceYear,
      });
    });

    const redactedEvents = collections.events.map((event) =>
      sanitizeRawEventForWrite(event, livingIds, this.siteConfig.privacy)
    );

    const peopleById = new Map(redactedPeople.map((p) => [p.id, p]));
    const eventsById = new Map(redactedEvents.map((e) => [e.id, { id: e.id, participants: e.participants }]));
    const redactedMedia = filterMediaForPrivacy(collections.media, peopleById, eventsById, {
      stripLivingPortraits: this.siteConfig.privacy.stripLivingPortraits,
    });

    return { redactedPeople, redactedEvents, redactedMedia };
  }
}
