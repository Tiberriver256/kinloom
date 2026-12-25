import {
  type ArchiveRawSnapshot,
  asRevisionId,
  type BundleCache,
  buildCompiledPrivacyContext,
  type CachedBundleObject,
  type Clock,
  type EntityLookupKey,
  type EntityPayload,
  type EntityReadStore,
  type EntityType,
  type ExtractedSnapshotCollections,
  entityLookupCompositeKey,
  extractCollectionsFromSnapshot,
  filterMediaForPrivacy,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type MediaItem,
  type Place,
  parseEntityPayload,
  type RawEvent,
  type RawPerson,
  type RevisionBatchMeta,
  type RevisionId,
  type RevisionLogStore,
  type RevisionQuery,
  type RevisionRecord,
  redactSingleNarrative,
  redactSingleRawPerson,
  redactSingleSource,
  resolveEffectiveLiving,
  type StoredEntityRow,
  safeParseEntityPayload,
  sanitizeRawEventForWrite,
  scrubLivingNames,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
  storedRecordToEntityPayload,
  toEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { matchesIfNoneMatch } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';

export interface BundleReadServiceDeps {
  repository: EntityReadStore & RevisionLogStore;
  bundleCache: BundleCache;
  clock: Clock;
  siteConfig: KinloomSiteConfig;
  mode?: 'private' | 'public';
}

export type GetBundleResult =
  { status: 'not_modified'; etag: string } | { status: 'hit'; object: CachedBundleObject };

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

interface LivingPrivacyContext {
  readonly livingIds: ReadonlySet<string>;
  readonly livingPattern: RegExp | null;
  readonly unlinkedTextPattern: RegExp | null;
  readonly sourceLivingPattern: RegExp | null;
}

function scrubPlaceLivingNames(place: Place, pattern: RegExp | null): Place {
  const copy = structuredClone(place);
  if (!pattern) {
    return copy;
  }
  if (copy.summary) {
    copy.summary = scrubLivingNames(copy.summary, pattern);
  }
  if (copy.photo_caption) {
    copy.photo_caption = scrubLivingNames(copy.photo_caption, pattern);
  }
  return copy;
}

function scrubMediaLivingNames(media: MediaItem, pattern: RegExp | null): MediaItem {
  if (!pattern) {
    return media;
  }
  const copy = structuredClone(media);
  if (copy.caption) {
    copy.caption = scrubLivingNames(copy.caption, pattern);
  }
  if (copy.provenance) {
    copy.provenance = scrubLivingNames(copy.provenance, pattern);
  }
  if (copy.transcription) {
    copy.transcription = scrubLivingNames(copy.transcription, pattern);
  }
  if (copy.translation) {
    copy.translation = scrubLivingNames(copy.translation, pattern);
  }
  if (copy.callouts) {
    for (const callout of copy.callouts) {
      callout.label = scrubLivingNames(callout.label, pattern);
      if (callout.note) {
        callout.note = scrubLivingNames(callout.note, pattern);
      }
    }
  }
  return copy;
}

function payloadLinksLivingNarrative(payload: EntityPayload | null, livingIds: ReadonlySet<string>): boolean {
  if (payload === null) {
    return false;
  }
  const parsed = safeParseEntityPayload('narrative', payload);
  if (!parsed.success) {
    return true;
  }
  if (parsed.data.subject_person_id && livingIds.has(parsed.data.subject_person_id)) {
    return true;
  }
  return parsed.data.person_ids.some((pid) => livingIds.has(pid));
}

function payloadLinksLivingEvent(payload: EntityPayload | null, livingIds: ReadonlySet<string>): boolean {
  if (payload === null) {
    return false;
  }
  const parsed = safeParseEntityPayload('event', payload);
  if (!parsed.success) {
    return true;
  }
  return parsed.data.participants.some((pt) => livingIds.has(pt.person_id));
}

export class BundleReadService {
  private readonly repository: EntityReadStore & RevisionLogStore;
  private readonly bundleCache: BundleCache;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly mode: 'private' | 'public';

  constructor(deps: BundleReadServiceDeps) {
    this.repository = deps.repository;
    this.bundleCache = deps.bundleCache;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.mode = deps.mode ?? 'private';
  }

  private get stripLivingPortraits(): boolean {
    return this.mode === 'public' || this.siteConfig.privacy.stripLivingPortraits;
  }

  private async loadLivingPrivacyContext(): Promise<LivingPrivacyContext> {
    if (this.mode !== 'public') {
      return {
        livingIds: await this.repository.getLivingPersonIds(),
        livingPattern: null,
        unlinkedTextPattern: null,
        sourceLivingPattern: null,
      };
    }

    const [repoLivingIds, loaded] = await Promise.all([
      this.repository.getLivingPersonIds(),
      typeof this.repository.loadActiveEntitiesByTypes === 'function'
        ? this.repository.loadActiveEntitiesByTypes(['person'])
        : this.repository.loadActiveSnapshot(),
    ]);

    const people: RawPerson[] = [];
    for (const row of loaded.entities) {
      if (row.entity_type !== 'person') {
        continue;
      }
      const parsed = safeParseEntityPayload('person', row.data);
      if (parsed.success) {
        people.push(parsed.data);
      }
    }

    const compiled = buildCompiledPrivacyContext(people, 'public', {
      privacy: this.siteConfig.privacy,
      referenceYear: this.clock.currentYear(),
    });

    let livingIds: ReadonlySet<string> = repoLivingIds;
    if (compiled.livingIds.size > 0) {
      const merged = new Set<string>(repoLivingIds);
      for (const id of compiled.livingIds) {
        merged.add(id);
      }
      livingIds = merged;
    }

    return {
      livingIds,
      livingPattern: compiled.livingPattern,
      unlinkedTextPattern: compiled.unlinkedEventTextPattern,
      sourceLivingPattern: compiled.sourceLivingPattern,
    };
  }

  private redactEventForRead(event: RawEvent, privacyCtx: LivingPrivacyContext): RawEvent {
    const sanitized = sanitizeRawEventForWrite(event, privacyCtx.livingIds, this.siteConfig.privacy);
    if (this.mode !== 'public') {
      return sanitized;
    }

    const hasLivingParticipant = sanitized.participants.some((pt) => privacyCtx.livingIds.has(pt.person_id));
    const textPattern = hasLivingParticipant ? privacyCtx.livingPattern : privacyCtx.unlinkedTextPattern;

    if (textPattern) {
      if (sanitized.title) {
        sanitized.title = scrubLivingNames(sanitized.title, textPattern);
      }
      if (!hasLivingParticipant && sanitized.summary) {
        sanitized.summary = scrubLivingNames(sanitized.summary, textPattern);
      }
      if (hasLivingParticipant) {
        if (sanitized.alternate_dates) {
          for (const alt of sanitized.alternate_dates) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
        if (sanitized.alternate_places) {
          for (const alt of sanitized.alternate_places) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
        if (sanitized.fact_conflicts) {
          for (const alt of sanitized.fact_conflicts) {
            if (alt.note) {
              alt.note = scrubLivingNames(alt.note, textPattern);
            }
          }
        }
      }
    }

    if (!hasLivingParticipant && privacyCtx.sourceLivingPattern) {
      for (const src of sanitized.sources) {
        if (src.citation_detail) {
          src.citation_detail = scrubLivingNames(src.citation_detail, privacyCtx.sourceLivingPattern);
        }
        if (src.scan_title) {
          src.scan_title = scrubLivingNames(src.scan_title, privacyCtx.sourceLivingPattern);
        }
      }
    }

    return sanitized;
  }

  async getBundle(params: {
    ifNoneMatch: string | null;
    telemetry?: BundleReadTelemetry | undefined;
  }): Promise<GetBundleResult> {
    const { telemetry } = params;
    let headRev: RevisionId;
    let cached:
      | { status: 'not_modified'; etag: string }
      | { status: 'hit'; object: CachedBundleObject }
      | { status: 'miss' };

    if (this.bundleCache.hasWarmMemo?.() && this.bundleCache.getCachedFromMemo) {
      headRev = await timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId());
      const memoResult = this.bundleCache.getCachedFromMemo(params.ifNoneMatch, headRev);
      if (memoResult.status !== 'miss') {
        cached = memoResult;
      } else {
        cached = await timeServiceSpan(telemetry, 'r2', () => this.bundleCache.getCached(params.ifNoneMatch));
      }
    } else {
      [headRev, cached] = await Promise.all([
        timeServiceSpan(telemetry, 'd1', () => this.repository.getHeadRevisionId()),
        timeServiceSpan(telemetry, 'r2', () => this.bundleCache.getCached(params.ifNoneMatch)),
      ]);
    }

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

  /**
   * Reads a single entity record with living-person privacy pre-filtering applied against current
   * effective living status using `this.mode` (`'private'` or `'public'`). Living-linked `media`
   * entities fail closed with `404 NOT_FOUND` when portrait stripping is enabled, and living-only
   * `narrative` entities fail closed with `404 NOT_FOUND` in `'public'` mode. In `'public'` mode,
   * `narrative`, `place`, `source`, `event`, and `media` text fields are also scrubbed of living names.
   */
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

  /**
   * Lists revision records with `before_json`/`after_json` payloads pre-filtered against current
   * effective living status using `this.mode` (`'private'` or `'public'`). In `'private'` mode,
   * `person`, `event`, and `media` payloads are redacted. In `'public'` mode, `narrative`, `place`,
   * and `source` payloads plus revision and batch summaries are also redacted/scrubbed. Malformed
   * legacy payloads fail closed by stripping or scrubbing sensitive fields.
   */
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
    let needsLivingRedaction = false;
    const mediaEventIds: string[] = [];
    for (const item of listed.items) {
      if (item.batch_id && !seen.has(item.batch_id)) {
        seen.add(item.batch_id);
        batchIds.push(item.batch_id);
      }
      if (
        this.mode === 'public' ||
        item.entity_type === 'person' ||
        item.entity_type === 'event' ||
        item.entity_type === 'media'
      ) {
        needsLivingRedaction = true;
        if (item.entity_type === 'media') {
          for (const payload of [item.before_json, item.after_json]) {
            const eventId = payload?.['event_id'];
            if (typeof eventId === 'string' && eventId.length > 0) {
              mediaEventIds.push(eventId);
            }
          }
        }
      }
    }

    const [metaMap, privacyCtx, mediaEventsById] = await Promise.all([
      batchIds.length > 0 && this.repository.listRevisionBatchesByIds
        ? this.repository.listRevisionBatchesByIds(batchIds)
        : Promise.resolve(null),
      needsLivingRedaction ? this.loadLivingPrivacyContext() : Promise.resolve(null),
      mediaEventIds.length > 0 && this.stripLivingPortraits
        ? this.loadEventsForMediaIds(mediaEventIds)
        : Promise.resolve(new Map<string, Pick<RawEvent, 'id' | 'participants'>>()),
    ]);

    const batches: Record<string, RevisionBatchMeta> = {};
    if (metaMap) {
      const batchPattern = this.mode === 'public' ? (privacyCtx?.unlinkedTextPattern ?? null) : null;
      for (const [batchId, meta] of metaMap.entries()) {
        if (batchPattern) {
          const nextTitle = scrubLivingNames(meta.title, batchPattern);
          const nextNotes = meta.notes !== null ? scrubLivingNames(meta.notes, batchPattern) : null;
          batches[batchId] =
            nextTitle === meta.title && nextNotes === meta.notes
              ? meta
              : { ...meta, title: nextTitle, notes: nextNotes };
        } else {
          batches[batchId] = meta;
        }
      }
    }

    const items =
      needsLivingRedaction && privacyCtx
        ? this.redactRevisionItems(listed.items, privacyCtx, mediaEventsById)
        : listed.items;

    return {
      items,
      next_cursor: listed.next_cursor,
      batches,
    };
  }

  /**
   * Reads a single historical revision snapshot (`after_json`) with living-person privacy
   * redaction applied against current effective living status using `this.mode`.
   * Fails closed with `404 NOT_FOUND` when the revision is missing, has no `after_json`,
   * is a living-linked `media` snapshot under portrait stripping, or is a living-only
   * `narrative` snapshot in `'public'` mode.
   */
  async getRevisionSnapshot(revisionId: RevisionId): Promise<{
    readonly revision_id: RevisionId;
    readonly entity_type: EntityType;
    readonly entity_id: string;
    readonly created_at: string;
    readonly summary: string;
    readonly data: EntityPayload;
  }> {
    const rev = await this.repository.getRevisionById(revisionId);
    if (!rev || rev.after_json === null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Revision ${revisionId} was not found.`);
    }

    let data: EntityPayload = rev.after_json;
    let summary = rev.summary;
    const needsRedaction =
      this.mode === 'public' ||
      rev.entity_type === 'person' ||
      rev.entity_type === 'event' ||
      rev.entity_type === 'media';

    if (needsRedaction) {
      const eventIds: string[] = [];
      if (rev.entity_type === 'media') {
        const eventId = rev.after_json['event_id'];
        if (typeof eventId === 'string' && eventId.length > 0) {
          eventIds.push(eventId);
        }
      }
      const [privacyCtx, mediaEventsById] = await Promise.all([
        this.loadLivingPrivacyContext(),
        eventIds.length > 0 && this.stripLivingPortraits
          ? this.loadEventsForMediaIds(eventIds)
          : Promise.resolve(new Map<string, Pick<RawEvent, 'id' | 'participants'>>()),
      ]);

      if (rev.entity_type !== 'kinship_edge') {
        const redacted = this.redactRevisionPayload(
          rev.entity_type,
          rev.entity_id,
          rev.after_json,
          privacyCtx,
          mediaEventsById,
          this.clock.currentYear()
        );
        if (
          redacted === null ||
          ((rev.entity_type === 'media' || rev.entity_type === 'narrative') && redacted['redacted'] === true)
        ) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Revision ${revisionId} was not found.`);
        }
        data = redacted;
      }

      if (this.mode === 'public') {
        const isLivingLinked =
          (rev.entity_type === 'person' && privacyCtx.livingIds.has(rev.entity_id)) ||
          (rev.entity_type === 'event' && payloadLinksLivingEvent(rev.after_json, privacyCtx.livingIds)) ||
          (rev.entity_type === 'narrative' &&
            payloadLinksLivingNarrative(rev.after_json, privacyCtx.livingIds));
        const summaryPattern = isLivingLinked ? privacyCtx.livingPattern : privacyCtx.unlinkedTextPattern;
        summary = scrubLivingNames(rev.summary, summaryPattern);
      }
    }

    return {
      revision_id: asRevisionId(rev.revision_id),
      entity_type: rev.entity_type,
      entity_id: rev.entity_id,
      created_at: rev.created_at,
      summary,
      data,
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

  private async loadEventsForMediaIds(
    eventIds: readonly string[]
  ): Promise<Map<string, Pick<RawEvent, 'id' | 'participants'>>> {
    const uniqueIds = [...new Set(eventIds.filter((id) => id.length > 0))];
    const eventsById = new Map<string, Pick<RawEvent, 'id' | 'participants'>>();
    if (uniqueIds.length === 0) {
      return eventsById;
    }

    if (this.repository.getEntitiesBatch) {
      const keys: EntityLookupKey[] = uniqueIds.map((entityId) => ({ entityType: 'event', entityId }));
      const rows = await this.repository.getEntitiesBatch(keys);
      for (const eventId of uniqueIds) {
        const row = rows.get(entityLookupCompositeKey('event', eventId));
        if (row && !('edge' in row)) {
          const parsed = safeParseEntityPayload('event', row.data);
          if (parsed.success) {
            eventsById.set(parsed.data.id, { id: parsed.data.id, participants: parsed.data.participants });
          }
        }
      }
      return eventsById;
    }

    const rows = await Promise.all(uniqueIds.map((id) => this.repository.getEntity('event', id)));
    for (const row of rows) {
      if (row && !('edge' in row)) {
        const parsed = safeParseEntityPayload('event', row.data);
        if (parsed.success) {
          eventsById.set(parsed.data.id, { id: parsed.data.id, participants: parsed.data.participants });
        }
      }
    }
    return eventsById;
  }

  private redactRevisionItems(
    items: readonly RevisionRecord[],
    privacyCtx: LivingPrivacyContext,
    mediaEventsById: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>
  ): RevisionRecord[] {
    const referenceYear = this.clock.currentYear();
    return items.map((item) => {
      const shouldRedactPayload =
        item.entity_type === 'person' ||
        item.entity_type === 'event' ||
        item.entity_type === 'media' ||
        (this.mode === 'public' &&
          (item.entity_type === 'narrative' ||
            item.entity_type === 'place' ||
            item.entity_type === 'source'));

      const nextBefore =
        shouldRedactPayload && item.entity_type !== 'kinship_edge'
          ? this.redactRevisionPayload(
              item.entity_type,
              item.entity_id,
              item.before_json,
              privacyCtx,
              mediaEventsById,
              referenceYear
            )
          : item.before_json;
      const nextAfter =
        shouldRedactPayload && item.entity_type !== 'kinship_edge'
          ? this.redactRevisionPayload(
              item.entity_type,
              item.entity_id,
              item.after_json,
              privacyCtx,
              mediaEventsById,
              referenceYear
            )
          : item.after_json;

      let nextSummary = item.summary;
      if (this.mode === 'public') {
        const isLivingLinked =
          (item.entity_type === 'person' && privacyCtx.livingIds.has(item.entity_id)) ||
          (item.entity_type === 'event' &&
            (payloadLinksLivingEvent(item.before_json, privacyCtx.livingIds) ||
              payloadLinksLivingEvent(item.after_json, privacyCtx.livingIds))) ||
          (item.entity_type === 'narrative' &&
            (payloadLinksLivingNarrative(item.before_json, privacyCtx.livingIds) ||
              payloadLinksLivingNarrative(item.after_json, privacyCtx.livingIds))) ||
          (item.entity_type === 'media' &&
            (nextBefore?.['redacted'] === true || nextAfter?.['redacted'] === true));
        const summaryPattern = isLivingLinked ? privacyCtx.livingPattern : privacyCtx.unlinkedTextPattern;
        nextSummary = scrubLivingNames(item.summary, summaryPattern);
      }

      if (nextBefore === item.before_json && nextAfter === item.after_json && nextSummary === item.summary) {
        return item;
      }
      return {
        ...item,
        summary: nextSummary,
        before_json: nextBefore,
        after_json: nextAfter,
      };
    });
  }

  private redactRevisionPayload(
    entityType: Exclude<EntityType, 'kinship_edge'>,
    entityId: string,
    payload: EntityPayload | null,
    privacyCtx: LivingPrivacyContext,
    mediaEventsById: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>,
    referenceYear: number
  ): EntityPayload | null {
    if (payload === null) {
      return null;
    }

    const { livingIds, livingPattern, unlinkedTextPattern, sourceLivingPattern } = privacyCtx;

    if (entityType === 'person') {
      const parsed = safeParseEntityPayload('person', payload);
      const isCurrentlyLiving = livingIds.has(entityId) || (parsed.success && livingIds.has(parsed.data.id));
      if (parsed.success) {
        const candidate =
          isCurrentlyLiving && !parsed.data.is_living ? { ...parsed.data, is_living: true } : parsed.data;
        const redacted = redactSingleRawPerson(candidate, this.mode, {
          privacy: this.siteConfig.privacy,
          referenceYear,
        });
        return toEntityPayload(redacted);
      }
      // Fail closed on malformed legacy person payloads by omitting sensitive fields.
      const safeCopy: EntityPayload = structuredClone(payload);
      if (this.mode === 'public') {
        safeCopy['full_name'] = 'Living';
        safeCopy['given_name'] = 'Living';
        safeCopy['surname'] = '';
        safeCopy['alt_names'] = [];
        safeCopy['death_edtf'] = '';
      }
      safeCopy['birth_edtf'] = '';
      safeCopy['portrait_url'] = null;
      safeCopy['thumb_url'] = null;
      delete safeCopy['pronunciation'];
      return safeCopy;
    }

    if (entityType === 'event') {
      const parsed = safeParseEntityPayload('event', payload);
      if (parsed.success) {
        return toEntityPayload(this.redactEventForRead(parsed.data, privacyCtx));
      }
      // Fail closed on malformed legacy event payloads by omitting sensitive fields.
      const safeCopy: EntityPayload = structuredClone(payload);
      if (this.mode === 'public' && typeof safeCopy['title'] === 'string') {
        safeCopy['title'] = scrubLivingNames(safeCopy['title'], livingPattern);
      }
      safeCopy['edtf_date'] = '';
      safeCopy['place_id'] = null;
      safeCopy['summary'] = 'Living relative record (location and exact date omitted).';
      delete safeCopy['photo_url'];
      delete safeCopy['photo_placeholder_caption'];
      if (Array.isArray(safeCopy['sources'])) {
        safeCopy['sources'] = [];
      }
      return safeCopy;
    }

    if (entityType === 'media') {
      if (!this.stripLivingPortraits) {
        return payload;
      }
      const parsed = safeParseEntityPayload('media', payload);
      if (parsed.success) {
        const check = validateMediaForPrivacy(parsed.data, livingIds, mediaEventsById);
        if (check.ok) {
          if (this.mode === 'public' && unlinkedTextPattern) {
            return toEntityPayload(scrubMediaLivingNames(parsed.data, unlinkedTextPattern));
          }
          return payload;
        }
      }
      // Fail closed for living-linked or malformed media revision payloads.
      const redactedMedia: EntityPayload = { redacted: true };
      if (typeof payload['id'] === 'string') {
        redactedMedia['id'] = payload['id'];
      }
      if (typeof payload['kind'] === 'string') {
        redactedMedia['kind'] = payload['kind'];
      }
      return redactedMedia;
    }

    if (this.mode !== 'public') {
      return payload;
    }

    if (entityType === 'narrative') {
      const parsed = safeParseEntityPayload('narrative', payload);
      if (parsed.success) {
        if (isLivingOnlyNarrative(parsed.data, livingIds)) {
          const redactedNarrative: EntityPayload = { redacted: true, living_redacted: true };
          if (typeof payload['id'] === 'string') {
            redactedNarrative['id'] = payload['id'];
          }
          if (typeof payload['kind'] === 'string') {
            redactedNarrative['kind'] = payload['kind'];
          }
          return redactedNarrative;
        }
        const redacted = redactSingleNarrative(parsed.data, livingIds, livingPattern, 'public', {
          clone: true,
          unlinkedLivingPattern: unlinkedTextPattern,
        });
        return toEntityPayload(redacted);
      }
      // Fail closed on malformed legacy narrative payloads in public mode.
      const safeCopy: EntityPayload = structuredClone(payload);
      delete safeCopy['subject_person_id'];
      safeCopy['person_ids'] = Array.isArray(safeCopy['person_ids'])
        ? safeCopy['person_ids'].filter(
            (pid): pid is string => typeof pid === 'string' && !livingIds.has(pid)
          )
        : [];
      safeCopy['title'] =
        typeof safeCopy['title'] === 'string' ? scrubLivingNames(safeCopy['title'], livingPattern) : 'Living';
      delete safeCopy['summary'];
      safeCopy['body_md'] = '';
      safeCopy['living_redacted'] = true;
      return safeCopy;
    }

    if (entityType === 'place') {
      const parsed = safeParseEntityPayload('place', payload);
      if (parsed.success) {
        return toEntityPayload(scrubPlaceLivingNames(parsed.data, unlinkedTextPattern));
      }
      // Fail closed on malformed legacy place payloads in public mode.
      const safeCopy: EntityPayload = structuredClone(payload);
      const placePattern = unlinkedTextPattern ?? livingPattern;
      if (typeof safeCopy['summary'] === 'string') {
        safeCopy['summary'] = scrubLivingNames(safeCopy['summary'], placePattern);
      } else if (safeCopy['summary'] !== undefined) {
        delete safeCopy['summary'];
      }
      if (typeof safeCopy['photo_caption'] === 'string') {
        safeCopy['photo_caption'] = scrubLivingNames(safeCopy['photo_caption'], placePattern);
      } else if (safeCopy['photo_caption'] !== undefined) {
        delete safeCopy['photo_caption'];
      }
      return safeCopy;
    }

    // entityType === 'source'
    const parsed = safeParseEntityPayload('source', payload);
    if (parsed.success) {
      const redacted = redactSingleSource(parsed.data, sourceLivingPattern, 'public', { clone: true });
      return toEntityPayload(redacted);
    }
    // Fail closed on malformed legacy source payloads in public mode.
    const safeCopy: EntityPayload = structuredClone(payload);
    const sourcePattern = sourceLivingPattern ?? livingPattern;
    for (const field of ['citation', 'author', 'publisher', 'repository'] as const) {
      if (typeof safeCopy[field] === 'string') {
        safeCopy[field] = scrubLivingNames(safeCopy[field], sourcePattern);
      } else if (safeCopy[field] !== undefined && safeCopy[field] !== null) {
        delete safeCopy[field];
      }
    }
    return safeCopy;
  }

  private async redactEntityForRead(
    entityType: Exclude<EntityType, 'kinship_edge'>,
    rawData: EntityPayload
  ): Promise<EntityPayload> {
    if (entityType === 'person') {
      const parsed = parseEntityPayload('person', rawData);
      const redacted = redactSingleRawPerson(parsed, this.mode, {
        privacy: this.siteConfig.privacy,
        referenceYear: this.clock.currentYear(),
      });
      return toEntityPayload(redacted);
    }
    if (entityType === 'event') {
      const parsed = parseEntityPayload('event', rawData);
      const privacyCtx = await this.loadLivingPrivacyContext();
      return toEntityPayload(this.redactEventForRead(parsed, privacyCtx));
    }
    if (entityType === 'media') {
      const parsed = parseEntityPayload('media', rawData);
      let privacyCtx: LivingPrivacyContext | null = null;
      if (this.stripLivingPortraits) {
        privacyCtx = await this.loadLivingPrivacyContext();
        const eventsById = parsed.event_id ? await this.loadEventsForMediaIds([parsed.event_id]) : undefined;
        const check = validateMediaForPrivacy(parsed, privacyCtx.livingIds, eventsById);
        if (!check.ok) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Entity media/${parsed.id} was not found.`);
        }
      }
      if (this.mode === 'public') {
        const ctx = privacyCtx ?? (await this.loadLivingPrivacyContext());
        return toEntityPayload(scrubMediaLivingNames(parsed, ctx.unlinkedTextPattern));
      }
      return toEntityPayload(parsed);
    }
    if (this.mode !== 'public') {
      return structuredClone(rawData);
    }
    const privacyCtx = await this.loadLivingPrivacyContext();
    if (entityType === 'narrative') {
      const parsed = parseEntityPayload('narrative', rawData);
      if (isLivingOnlyNarrative(parsed, privacyCtx.livingIds)) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Entity narrative/${parsed.id} was not found.`);
      }
      const redacted = redactSingleNarrative(
        parsed,
        privacyCtx.livingIds,
        privacyCtx.livingPattern,
        'public',
        {
          clone: true,
          unlinkedLivingPattern: privacyCtx.unlinkedTextPattern,
        }
      );
      return toEntityPayload(redacted);
    }
    if (entityType === 'place') {
      const parsed = parseEntityPayload('place', rawData);
      return toEntityPayload(scrubPlaceLivingNames(parsed, privacyCtx.unlinkedTextPattern));
    }
    // entityType === 'source'
    const parsed = parseEntityPayload('source', rawData);
    const redacted = redactSingleSource(parsed, privacyCtx.sourceLivingPattern, 'public', { clone: true });
    return toEntityPayload(redacted);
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
