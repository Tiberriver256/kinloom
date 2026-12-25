import {
  type AccessControlStore,
  buildLivingTextGuard,
  type CallerPrincipal,
  type Clock,
  type CompleteResearchRequestInput,
  CompleteResearchRequestInputSchema,
  type CreateDiscussionReplyInput,
  CreateDiscussionReplyInputSchema,
  type CreateDiscussionThreadInput,
  CreateDiscussionThreadInputSchema,
  type DiscussionAnchor,
  type DiscussionComment,
  type DiscussionEntityType,
  type DiscussionLinkedSource,
  type DiscussionStore,
  type DiscussionThread,
  DiscussionThreadNotFoundError,
  type DiscussionThreadStatus,
  type EmailSender,
  type EntityReadStore,
  entityLookupCompositeKey,
  extractCollectionsFromEntityRows,
  type KinloomSiteConfig,
  type LinkedNarrativeMetadataRow,
  type LivingTextGuard,
  type RawEvent,
  type ResearchQueueCounts,
  type ResearchQueueItem,
  resolveBrandSpec,
  resolveEffectiveLiving,
  resolveSeoCanonicalOrigin,
  type StoredDiscussionComment,
  type StoredDiscussionThreadWithComments,
  type StoredEntityRow,
  safeParseEntityPayload,
  type UserEmailPreferencesPatch,
  type UserRecord,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { deriveUserActorKey } from '../actorKey.js';
import { randomBase64Url } from '../crypto.js';
import { isValidBareEmailAddress } from '../email/archivalEmailPrimitives.js';
import { KinloomHttpError } from '../errors.js';
import { loadActiveFeedEntities, resolveFeedReferenceYear } from './feedHelpers.js';
import {
  buildDiscussionOptOutUrl,
  type DiscussionEmailCategory,
  renderDiscussionReplyEmail,
  renderNewResearchRequestEmail,
  renderResearchCompletionEmail,
  signDiscussionOptOutToken,
  verifyDiscussionOptOutToken,
} from './researchCompletionEmail.js';

export interface DiscussionServiceDeps {
  readonly repository: EntityReadStore & AccessControlStore;
  readonly discussionStore: DiscussionStore;
  readonly emailSender: EmailSender;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly sessionSecret: string;
  readonly previousSessionSecret?: string | undefined;
  readonly mode?: 'private' | 'public' | undefined;
  readonly writeRateLimitMaxPerWindow?: number | undefined;
  readonly writeRateLimitWindowMs?: number | undefined;
  readonly replyAlertCooldownMs?: number | undefined;
  readonly researchRequestAlertCooldownMs?: number | undefined;
  readonly maxAlertRecipientsPerEvent?: number | undefined;
}

export interface ListEntityDiscussionsResult {
  readonly entity_type: DiscussionEntityType;
  readonly entity_id: string;
  readonly current_revision_id: number;
  readonly entity_revisions?: Readonly<Record<string, number>> | undefined;
  readonly threads: readonly DiscussionThread[];
}

export type { ResearchQueueCounts };

export interface ListResearchQueueResult {
  readonly items: readonly ResearchQueueItem[];
  readonly counts: ResearchQueueCounts;
}

export interface CompleteResearchRequestResult {
  readonly thread: DiscussionThread;
  readonly email_sent: boolean;
  readonly email_skipped_reason?: string;
}

export interface DiscussionUserPreferences {
  readonly research_email_opt_out: boolean;
  readonly discussion_reply_email_opt_out: boolean;
  readonly research_request_alert_opt_out: boolean;
}

const DEFAULT_WRITE_RATE_LIMIT_MAX = 30;
const DEFAULT_WRITE_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_REPLY_ALERT_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_RESEARCH_REQUEST_ALERT_COOLDOWN_MS = 5 * 60_000;
const DEFAULT_MAX_ALERT_RECIPIENTS_PER_EVENT = 50;
const RESEARCH_REQUEST_ALERT_COOLDOWN_KEY = 'alert:research_request_new';
const DEFAULT_FALLBACK_ARCHIVE_ORIGIN = 'https://archive.example.org';
const MAX_PREVIEW_LENGTH = 400;
const UNTYPED_SOURCE_CANDIDATE_KINDS = ['person', 'media', 'place', 'source'] as const;

type DiscussionEntityKey = {
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
};

type EntityRowCache = Map<string, StoredEntityRow | null>;
type RowLivingCache = Map<string, boolean>;

function toPublicComment(stored: StoredDiscussionComment): DiscussionComment {
  return {
    comment_id: stored.comment_id,
    thread_id: stored.thread_id,
    author_key: stored.author_key,
    author_name: stored.author_name,
    author_role: stored.author_role,
    body_md: stored.body_md,
    is_resolution: stored.is_resolution,
    created_at: stored.created_at,
    edited_at: stored.edited_at,
    deleted_at: stored.deleted_at,
  };
}

function toPublicThread(stored: StoredDiscussionThreadWithComments): DiscussionThread {
  return {
    thread_id: stored.thread_id,
    entity_type: stored.entity_type,
    entity_id: stored.entity_id,
    revision_id: stored.revision_id,
    anchor_kind: stored.anchor_kind,
    anchor: stored.anchor,
    thread_kind: stored.thread_kind,
    status: stored.status,
    author_key: stored.author_key,
    author_name: stored.author_name,
    notify_on_complete: stored.notify_on_complete,
    claimed_by_name: stored.claimed_by_name,
    resolution_summary: stored.resolution_summary,
    linked_sources: [...stored.linked_sources],
    completion_email_sent_at: stored.completion_email_sent_at,
    created_at: stored.created_at,
    updated_at: stored.updated_at,
    completed_at: stored.completed_at,
    comments: stored.comments.filter((c) => c.deleted_at === null).map(toPublicComment),
  };
}

function extractEntityDisplayMeta(
  entityType: DiscussionEntityType,
  entityId: string,
  row: StoredEntityRow | null,
  isLivingLinked: boolean
): { readonly title: string; readonly slug: string } {
  if (!row) {
    return { title: entityId, slug: entityId };
  }
  const data = row.data;
  const rawSlug =
    typeof row.slug === 'string' && row.slug.trim().length > 0
      ? row.slug.trim()
      : typeof data['slug'] === 'string' && data['slug'].trim().length > 0
        ? data['slug'].trim()
        : entityId;

  if (entityType === 'person') {
    const fullName =
      typeof data['full_name'] === 'string' && data['full_name'].trim().length > 0
        ? data['full_name'].trim()
        : entityId;
    return {
      title: isLivingLinked ? 'Living relative' : fullName,
      slug: isLivingLinked ? entityId : rawSlug,
    };
  }
  if (entityType === 'place') {
    const name =
      (typeof data['full_name'] === 'string' && data['full_name'].trim()) ||
      (typeof data['name'] === 'string' && data['name'].trim()) ||
      entityId;
    return { title: name, slug: rawSlug };
  }
  if (entityType === 'narrative') {
    const title =
      typeof data['title'] === 'string' && data['title'].trim().length > 0 ? data['title'].trim() : entityId;
    return { title, slug: entityId };
  }
  if (entityType === 'event') {
    const title =
      typeof data['title'] === 'string' && data['title'].trim().length > 0 ? data['title'].trim() : entityId;
    return { title, slug: entityId };
  }
  if (entityType === 'media') {
    const caption =
      typeof data['caption'] === 'string' && data['caption'].trim().length > 0
        ? data['caption'].trim()
        : entityId;
    return { title: caption, slug: entityId };
  }
  const citation =
    typeof data['citation'] === 'string' && data['citation'].trim().length > 0
      ? data['citation'].trim()
      : entityId;
  return { title: citation.slice(0, 240), slug: entityId };
}

function buildOpeningPreview(comments: readonly StoredDiscussionComment[]): string {
  const active = comments.filter((c) => c.deleted_at === null);
  const opening = active[0]?.body_md.trim() ?? '';
  if (opening.length <= MAX_PREVIEW_LENGTH) {
    return opening;
  }
  return `${opening.slice(0, MAX_PREVIEW_LENGTH - 3)}...`;
}

function requireSignedInUser(
  principal: CallerPrincipal,
  message: string
): Extract<CallerPrincipal, { kind: 'user' }> {
  if (principal.kind === 'anonymous') {
    throw new KinloomHttpError(401, 'UNAUTHORIZED', 'Authentication is required.');
  }
  if (principal.kind !== 'user') {
    throw new KinloomHttpError(403, 'FORBIDDEN', message);
  }
  return principal;
}

function requireEditorOrAdmin(
  principal: CallerPrincipal,
  message: string
): Extract<CallerPrincipal, { kind: 'user' }> {
  const user = requireSignedInUser(principal, message);
  if (user.role !== 'editor' && user.role !== 'admin') {
    throw new KinloomHttpError(403, 'FORBIDDEN', message);
  }
  return user;
}

export class DiscussionService {
  private readonly repository: EntityReadStore & AccessControlStore;
  private readonly discussionStore: DiscussionStore;
  private readonly emailSender: EmailSender;
  private readonly clock: Clock;
  private readonly siteConfig: KinloomSiteConfig;
  private readonly sessionSecret: string;
  private readonly previousSessionSecret?: string | undefined;
  private readonly mode: 'private' | 'public';
  private readonly writeRateLimitMax: number;
  private readonly writeRateLimitWindowMs: number;
  private readonly replyAlertCooldownMs: number;
  private readonly researchRequestAlertCooldownMs: number;
  private readonly maxAlertRecipientsPerEvent: number;
  private readonly fallbackNotificationCooldowns = new Map<string, string>();

  constructor(deps: DiscussionServiceDeps) {
    this.repository = deps.repository;
    this.discussionStore = deps.discussionStore;
    this.emailSender = deps.emailSender;
    this.clock = deps.clock;
    this.siteConfig = deps.siteConfig;
    this.sessionSecret = deps.sessionSecret;
    this.previousSessionSecret = deps.previousSessionSecret;
    this.mode = deps.mode ?? 'private';
    this.writeRateLimitMax = deps.writeRateLimitMaxPerWindow ?? DEFAULT_WRITE_RATE_LIMIT_MAX;
    this.writeRateLimitWindowMs = deps.writeRateLimitWindowMs ?? DEFAULT_WRITE_RATE_LIMIT_WINDOW_MS;
    this.replyAlertCooldownMs = deps.replyAlertCooldownMs ?? DEFAULT_REPLY_ALERT_COOLDOWN_MS;
    this.researchRequestAlertCooldownMs =
      deps.researchRequestAlertCooldownMs ?? DEFAULT_RESEARCH_REQUEST_ALERT_COOLDOWN_MS;
    this.maxAlertRecipientsPerEvent =
      deps.maxAlertRecipientsPerEvent ?? DEFAULT_MAX_ALERT_RECIPIENTS_PER_EVENT;
  }

  private get stripLivingPortraits(): boolean {
    return this.mode === 'public' || this.siteConfig.privacy.stripLivingPortraits;
  }

  private async enforceWriteRateLimit(email: string): Promise<void> {
    const key = email.trim().toLowerCase();
    const sinceIso = new Date(this.clock.now().getTime() - this.writeRateLimitWindowMs).toISOString();
    const recentCount = await this.discussionStore.countRecentCommentsByAuthor(key, sinceIso);
    if (recentCount >= this.writeRateLimitMax) {
      throw new KinloomHttpError(
        429,
        'RATE_LIMITED',
        'Too many discussion posts in a short period. Please wait a moment before trying again.'
      );
    }
  }

  private async loadEntityRowIncludingDeleted(
    entityType: DiscussionEntityType,
    entityId: string,
    rowCache?: EntityRowCache
  ): Promise<StoredEntityRow | null> {
    if (rowCache) {
      const composite = entityLookupCompositeKey(entityType, entityId);
      if (rowCache.has(composite)) {
        return rowCache.get(composite) ?? null;
      }
      const record = await this.repository.getEntity(entityType, entityId);
      const row = record && !('edge' in record) ? record : null;
      rowCache.set(composite, row);
      return row;
    }
    const record = await this.repository.getEntity(entityType, entityId);
    if (!record || 'edge' in record) {
      return null;
    }
    return record;
  }

  private async fetchEntityRowsIntoCache(
    keys: readonly DiscussionEntityKey[],
    rowCache: EntityRowCache
  ): Promise<void> {
    const missing: Array<{
      readonly entityType: DiscussionEntityType;
      readonly entityId: string;
      readonly composite: string;
    }> = [];
    const seen = new Set<string>();
    for (const key of keys) {
      const composite = entityLookupCompositeKey(key.entityType, key.entityId);
      if (rowCache.has(composite) || seen.has(composite)) {
        continue;
      }
      seen.add(composite);
      missing.push({ entityType: key.entityType, entityId: key.entityId, composite });
    }
    if (missing.length === 0) {
      return;
    }

    if (this.repository.getEntitiesBatch) {
      const batchMap = await this.repository.getEntitiesBatch(
        missing.map((item) => ({ entityType: item.entityType, entityId: item.entityId }))
      );
      for (const item of missing) {
        const record = batchMap.get(item.composite) ?? null;
        rowCache.set(item.composite, record && !('edge' in record) ? record : null);
      }
      return;
    }

    const loaded = await Promise.all(
      missing.map((item) => this.loadEntityRowIncludingDeleted(item.entityType, item.entityId))
    );
    for (let i = 0; i < missing.length; i += 1) {
      const item = missing[i];
      if (item) {
        rowCache.set(item.composite, loaded[i] ?? null);
      }
    }
  }

  private collectTransitiveEventKeysFromRow(
    entityType: DiscussionEntityType,
    row: StoredEntityRow,
    includeNarratives: boolean,
    out: DiscussionEntityKey[]
  ): void {
    if (entityType === 'media') {
      const parsed = safeParseEntityPayload('media', row.data);
      if (parsed.success && parsed.data.event_id) {
        out.push({ entityType: 'event', entityId: parsed.data.event_id });
      }
      return;
    }
    if (includeNarratives && entityType === 'narrative') {
      if (row.data['living_redacted'] === true) {
        return;
      }
      const eventIds = row.data['event_ids'];
      if (Array.isArray(eventIds)) {
        for (const evId of eventIds) {
          if (typeof evId === 'string') {
            out.push({ entityType: 'event', entityId: evId });
          }
        }
      }
    }
  }

  private collectTransitivePersonKeysFromRow(
    entityType: DiscussionEntityType,
    row: StoredEntityRow,
    livingIds: ReadonlySet<string>,
    includeAllKinds: boolean,
    out: DiscussionEntityKey[]
  ): void {
    const addPerson = (personId: string): void => {
      if (!livingIds.has(personId)) {
        out.push({ entityType: 'person', entityId: personId });
      }
    };

    if (entityType === 'media') {
      const parsed = safeParseEntityPayload('media', row.data);
      if (!parsed.success) {
        return;
      }
      if (parsed.data.person_id) {
        addPerson(parsed.data.person_id);
      }
      for (const pid of parsed.data.person_ids ?? []) {
        addPerson(pid);
      }
      return;
    }

    if (entityType === 'event') {
      const parsed = safeParseEntityPayload('event', row.data);
      if (!parsed.success) {
        return;
      }
      for (const participant of parsed.data.participants) {
        addPerson(participant.person_id);
      }
      return;
    }

    if (!includeAllKinds) {
      return;
    }

    if (entityType === 'narrative') {
      if (row.data['living_redacted'] === true) {
        return;
      }
      const subjectId = row.data['subject_person_id'];
      if (typeof subjectId === 'string' && subjectId.trim().length > 0) {
        addPerson(subjectId);
      }
      const personIds = row.data['person_ids'];
      if (Array.isArray(personIds)) {
        for (const id of personIds) {
          if (typeof id === 'string') {
            addPerson(id);
          }
        }
      }
      return;
    }

    if (entityType === 'place' || entityType === 'source') {
      const singlePersonId = row.data['person_id'];
      if (typeof singlePersonId === 'string' && singlePersonId.trim().length > 0) {
        addPerson(singlePersonId);
      }
      const arrayPersonIds = row.data['person_ids'];
      if (Array.isArray(arrayPersonIds)) {
        for (const id of arrayPersonIds) {
          if (typeof id === 'string') {
            addPerson(id);
          }
        }
      }
    }
  }

  private async prefetchTransitiveRows(
    wave1Items: ReadonlyArray<{ readonly entityType: DiscussionEntityType; readonly row: StoredEntityRow }>,
    livingIds: ReadonlySet<string>,
    rowCache: EntityRowCache,
    includeAllKinds: boolean,
    extraPersonKeys?: readonly DiscussionEntityKey[]
  ): Promise<void> {
    // Wave 2: transitive event references from loaded media (and narrative in public anonymous mode) rows
    const eventKeys: DiscussionEntityKey[] = [];
    for (const item of wave1Items) {
      this.collectTransitiveEventKeysFromRow(item.entityType, item.row, includeAllKinds, eventKeys);
    }
    if (eventKeys.length > 0) {
      await this.fetchEntityRowsIntoCache(eventKeys, rowCache);
    }

    // Wave 3: transitive person rows referenced by Wave 1 and Wave 2 rows not in livingIds or cached
    const personKeys: DiscussionEntityKey[] = extraPersonKeys ? [...extraPersonKeys] : [];
    for (const item of wave1Items) {
      this.collectTransitivePersonKeysFromRow(
        item.entityType,
        item.row,
        livingIds,
        includeAllKinds,
        personKeys
      );
    }
    const seenEvents = new Set<string>();
    for (const evKey of eventKeys) {
      const composite = entityLookupCompositeKey('event', evKey.entityId);
      if (seenEvents.has(composite)) {
        continue;
      }
      seenEvents.add(composite);
      const evRow = rowCache.get(composite);
      if (evRow) {
        this.collectTransitivePersonKeysFromRow('event', evRow, livingIds, true, personKeys);
      }
    }
    if (personKeys.length > 0) {
      await this.fetchEntityRowsIntoCache(personKeys, rowCache);
    }
  }

  private async loadActiveEntityRow(
    entityType: DiscussionEntityType,
    entityId: string,
    rowCache?: EntityRowCache
  ): Promise<StoredEntityRow | null> {
    const row = await this.loadEntityRowIncludingDeleted(entityType, entityId, rowCache);
    if (!row || row.deleted_at !== null) {
      return null;
    }
    return row;
  }

  private mapLinkedNarrativeMetadataToRow(item: LinkedNarrativeMetadataRow): StoredEntityRow {
    return {
      entity_type: 'narrative',
      entity_id: item.entity_id,
      slug: item.slug,
      data: {
        id: item.entity_id,
        ...(item.slug !== null ? { slug: item.slug } : {}),
        ...(item.subject_person_id !== null ? { subject_person_id: item.subject_person_id } : {}),
        person_ids: [...item.person_ids],
        event_ids: [...item.event_ids],
        living_redacted: item.living_redacted,
      },
      current_revision_id: item.current_revision_id,
      has_primary_source: item.has_primary_source,
      deleted_at: item.deleted_at,
      updated_at: item.updated_at,
    };
  }

  private async loadLinkedNarrativeRowsForPerson(personId: string): Promise<readonly StoredEntityRow[]> {
    if (this.repository.listLinkedNarrativesForPerson) {
      const linked = await this.repository.listLinkedNarrativesForPerson(personId);
      return linked
        .filter((item) => item.deleted_at === null)
        .map((item) => this.mapLinkedNarrativeMetadataToRow(item));
    }

    let narrativeRows: readonly StoredEntityRow[];
    if (this.repository.loadActiveEntitiesByTypes) {
      const loaded = await this.repository.loadActiveEntitiesByTypes(['narrative']);
      narrativeRows = loaded.entities.filter((e) => e.entity_type === 'narrative' && e.deleted_at === null);
    } else {
      const snapshot = await this.repository.loadActiveSnapshot();
      narrativeRows = snapshot.entities.filter((e) => e.entity_type === 'narrative' && e.deleted_at === null);
    }

    return narrativeRows.filter((narRow) => {
      const data = narRow.data;
      if (typeof data['subject_person_id'] === 'string' && data['subject_person_id'].trim() === personId) {
        return true;
      }
      if (Array.isArray(data['person_ids'])) {
        return data['person_ids'].some((pid) => typeof pid === 'string' && pid.trim() === personId);
      }
      return false;
    });
  }

  private async resolveNarrativeTargetPerson(
    row: StoredEntityRow,
    rowCache?: EntityRowCache
  ): Promise<{ readonly personId: string; readonly slug: string } | null> {
    const data = row.data;
    const candidateIds: string[] = [];
    const seen = new Set<string>();

    const addCandidate = (value: unknown): void => {
      if (typeof value !== 'string') {
        return;
      }
      const trimmed = value.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) {
        return;
      }
      seen.add(trimmed);
      candidateIds.push(trimmed);
    };

    addCandidate(data['subject_person_id']);
    if (Array.isArray(data['person_ids'])) {
      for (const personId of data['person_ids']) {
        addCandidate(personId);
      }
    }

    for (const personId of candidateIds) {
      const personRow = await this.loadActiveEntityRow('person', personId, rowCache);
      if (!personRow) {
        continue;
      }
      const personSlug =
        typeof personRow.slug === 'string' && personRow.slug.trim().length > 0
          ? personRow.slug.trim()
          : typeof personRow.data['slug'] === 'string' && personRow.data['slug'].trim().length > 0
            ? personRow.data['slug'].trim()
            : personRow.entity_id;
      return { personId: personRow.entity_id, slug: personSlug };
    }

    return null;
  }

  private async resolveEntityDisplayMeta(
    entityType: DiscussionEntityType,
    entityId: string,
    row: StoredEntityRow | null,
    isLivingLinked: boolean,
    rowCache?: EntityRowCache
  ): Promise<{
    readonly title: string;
    readonly slug: string;
    readonly targetPersonId?: string | undefined;
  }> {
    const baseMeta = extractEntityDisplayMeta(entityType, entityId, row, isLivingLinked);
    if (entityType !== 'narrative' || !row) {
      return baseMeta;
    }

    const targetPerson = await this.resolveNarrativeTargetPerson(row, rowCache);
    if (!targetPerson) {
      return { title: baseMeta.title, slug: entityId };
    }

    return {
      title: baseMeta.title,
      slug: isLivingLinked ? targetPerson.personId : targetPerson.slug,
      targetPersonId: targetPerson.personId,
    };
  }

  private isPersonRowLiving(row: StoredEntityRow, livingIds: ReadonlySet<string>): boolean {
    if (livingIds.has(row.entity_id) || row.data['is_living'] === true) {
      return true;
    }
    const parsed = safeParseEntityPayload('person', row.data);
    if (!parsed.success) {
      return true;
    }
    return resolveEffectiveLiving(parsed.data, this.siteConfig.privacy, this.clock.currentYear());
  }

  private async isPersonIdLiving(
    personId: string,
    livingIds: ReadonlySet<string>,
    rowCache?: EntityRowCache,
    rowLivingCache?: RowLivingCache
  ): Promise<boolean> {
    if (livingIds.has(personId)) {
      return true;
    }
    const cacheKey = rowLivingCache ? entityLookupCompositeKey('person', personId) : undefined;
    if (rowLivingCache && cacheKey !== undefined) {
      const cached = rowLivingCache.get(cacheKey);
      if (cached !== undefined) {
        return cached;
      }
    }
    const personRow = await this.loadEntityRowIncludingDeleted('person', personId, rowCache);
    const result = !personRow ? true : this.isPersonRowLiving(personRow, livingIds);
    if (rowLivingCache && cacheKey !== undefined) {
      rowLivingCache.set(cacheKey, result);
    }
    return result;
  }

  private async isThreadReferencesLivingLinked(params: {
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly anchor?: DiscussionAnchor | undefined;
    readonly linkedSources?: readonly DiscussionLinkedSource[] | undefined;
    readonly livingIds: ReadonlySet<string>;
    readonly rowCache?: EntityRowCache | undefined;
    readonly rowLivingCache?: RowLivingCache | undefined;
  }): Promise<boolean> {
    const { livingIds, rowCache, rowLivingCache } = params;

    if (params.anchor) {
      const subRef = this.resolveReferencedAnchorEntity(params.entityType, params.entityId, params.anchor);
      if (subRef) {
        const subRow = await this.loadEntityRowIncludingDeleted(subRef.entityType, subRef.entityId, rowCache);
        if (
          !subRow ||
          (await this.isRowLinkedToLiving(subRef.entityType, subRow, livingIds, rowCache, rowLivingCache))
        ) {
          return true;
        }
      }
    }

    for (const source of params.linkedSources ?? []) {
      if (livingIds.has(source.id)) {
        return true;
      }
      if (source.kind !== undefined) {
        const linkedRow = await this.loadEntityRowIncludingDeleted(source.kind, source.id, rowCache);
        if (
          !linkedRow ||
          (await this.isRowLinkedToLiving(source.kind, linkedRow, livingIds, rowCache, rowLivingCache))
        ) {
          return true;
        }
      } else {
        let foundAny = false;
        for (const candidateKind of UNTYPED_SOURCE_CANDIDATE_KINDS) {
          const linkedRow = await this.loadEntityRowIncludingDeleted(candidateKind, source.id, rowCache);
          if (!linkedRow) {
            continue;
          }
          foundAny = true;
          if (await this.isRowLinkedToLiving(candidateKind, linkedRow, livingIds, rowCache, rowLivingCache)) {
            return true;
          }
        }
        if (!foundAny) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Evaluates whether an entity, its anchor, or any linked sources reference a living person.
   * Fails closed (returns `true`) on soft-deleted living records, missing referenced records,
   * or malformed payloads.
   */
  async isEntityLivingLinked(params: {
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly entityRow?: StoredEntityRow | null | undefined;
    readonly anchor?: DiscussionAnchor | undefined;
    readonly linkedSources?: readonly DiscussionLinkedSource[] | undefined;
    readonly livingIds?: ReadonlySet<string> | undefined;
    readonly rowCache?: EntityRowCache | undefined;
    readonly rowLivingCache?: RowLivingCache | undefined;
  }): Promise<boolean> {
    const livingIds = params.livingIds ?? (await this.repository.getLivingPersonIds());

    if (params.entityType === 'person' && livingIds.has(params.entityId)) {
      return true;
    }

    const row =
      params.entityRow ??
      (await this.loadEntityRowIncludingDeleted(params.entityType, params.entityId, params.rowCache));
    if (!row) {
      return true;
    }

    if (
      await this.isRowLinkedToLiving(
        params.entityType,
        row,
        livingIds,
        params.rowCache,
        params.rowLivingCache
      )
    ) {
      return true;
    }

    return this.isThreadReferencesLivingLinked({
      entityType: params.entityType,
      entityId: params.entityId,
      anchor: params.anchor,
      linkedSources: params.linkedSources,
      livingIds,
      rowCache: params.rowCache,
      rowLivingCache: params.rowLivingCache,
    });
  }

  private async isRowLinkedToLiving(
    entityType: DiscussionEntityType,
    row: StoredEntityRow,
    livingIds: ReadonlySet<string>,
    rowCache?: EntityRowCache,
    rowLivingCache?: RowLivingCache
  ): Promise<boolean> {
    const cacheKey = rowLivingCache ? entityLookupCompositeKey(entityType, row.entity_id) : undefined;
    if (rowLivingCache && cacheKey !== undefined) {
      const cached = rowLivingCache.get(cacheKey);
      if (cached !== undefined) {
        return cached;
      }
    }
    const result = await this.computeIsRowLinkedToLiving(
      entityType,
      row,
      livingIds,
      rowCache,
      rowLivingCache
    );
    if (rowLivingCache && cacheKey !== undefined) {
      rowLivingCache.set(cacheKey, result);
    }
    return result;
  }

  private async computeIsRowLinkedToLiving(
    entityType: DiscussionEntityType,
    row: StoredEntityRow,
    livingIds: ReadonlySet<string>,
    rowCache?: EntityRowCache,
    rowLivingCache?: RowLivingCache
  ): Promise<boolean> {
    const data = row.data;

    if (entityType === 'person') {
      return this.isPersonRowLiving(row, livingIds);
    }

    if (entityType === 'event') {
      const parsed = safeParseEntityPayload('event', data);
      if (!parsed.success) {
        return true;
      }
      for (const participant of parsed.data.participants) {
        if (await this.isPersonIdLiving(participant.person_id, livingIds, rowCache, rowLivingCache)) {
          return true;
        }
      }
      return false;
    }

    if (entityType === 'media') {
      const parsed = safeParseEntityPayload('media', data);
      if (!parsed.success) {
        return true;
      }
      let eventsById: Map<string, Pick<RawEvent, 'id' | 'participants'>> | undefined;
      let eventParticipants: readonly { readonly person_id: string }[] = [];
      if (parsed.data.event_id) {
        const eventRow = await this.loadEntityRowIncludingDeleted('event', parsed.data.event_id, rowCache);
        if (!eventRow) {
          return true;
        }
        const parsedEvent = safeParseEntityPayload('event', eventRow.data);
        if (!parsedEvent.success) {
          return true;
        }
        eventParticipants = parsedEvent.data.participants;
        eventsById = new Map([
          [parsedEvent.data.id, { id: parsedEvent.data.id, participants: parsedEvent.data.participants }],
        ]);
      }
      const check = validateMediaForPrivacy(parsed.data, livingIds, eventsById);
      if (!check.ok) {
        return true;
      }
      const referencedPersonIds = new Set<string>();
      if (parsed.data.person_id) {
        referencedPersonIds.add(parsed.data.person_id);
      }
      for (const pid of parsed.data.person_ids ?? []) {
        referencedPersonIds.add(pid);
      }
      for (const participant of eventParticipants) {
        referencedPersonIds.add(participant.person_id);
      }
      for (const pid of referencedPersonIds) {
        if (await this.isPersonIdLiving(pid, livingIds, rowCache, rowLivingCache)) {
          return true;
        }
      }
      return false;
    }

    if (entityType === 'narrative') {
      if (data['living_redacted'] === true) {
        return true;
      }
      const subjectId = data['subject_person_id'];
      if (typeof subjectId === 'string' && subjectId.trim().length > 0) {
        if (await this.isPersonIdLiving(subjectId, livingIds, rowCache, rowLivingCache)) {
          return true;
        }
      }
      const personIds = data['person_ids'];
      if (Array.isArray(personIds)) {
        for (const id of personIds) {
          if (
            typeof id === 'string' &&
            (await this.isPersonIdLiving(id, livingIds, rowCache, rowLivingCache))
          ) {
            return true;
          }
        }
      }
      const eventIds = data['event_ids'];
      if (Array.isArray(eventIds)) {
        for (const evId of eventIds) {
          if (typeof evId !== 'string') {
            continue;
          }
          const evRow = await this.loadEntityRowIncludingDeleted('event', evId, rowCache);
          if (
            !evRow ||
            (await this.isRowLinkedToLiving('event', evRow, livingIds, rowCache, rowLivingCache))
          ) {
            return true;
          }
        }
      }
      return false;
    }

    // place / source: check any optional person references in payload or extensions
    const singlePersonId = data['person_id'];
    if (typeof singlePersonId === 'string' && singlePersonId.trim().length > 0) {
      if (await this.isPersonIdLiving(singlePersonId, livingIds, rowCache, rowLivingCache)) {
        return true;
      }
    }
    const arrayPersonIds = data['person_ids'];
    if (Array.isArray(arrayPersonIds)) {
      for (const id of arrayPersonIds) {
        if (
          typeof id === 'string' &&
          (await this.isPersonIdLiving(id, livingIds, rowCache, rowLivingCache))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private async isThreadTargetingLivingMedia(
    thread: StoredDiscussionThreadWithComments,
    livingIds: ReadonlySet<string>,
    rowCache?: EntityRowCache,
    rowLivingCache?: RowLivingCache
  ): Promise<boolean> {
    if (thread.anchor.kind === 'media_region') {
      const mediaRow = await this.loadEntityRowIncludingDeleted('media', thread.anchor.media_id, rowCache);
      if (
        !mediaRow ||
        (await this.isRowLinkedToLiving('media', mediaRow, livingIds, rowCache, rowLivingCache))
      ) {
        return true;
      }
    }
    for (const source of thread.linked_sources) {
      if (source.kind === 'media') {
        const mediaRow = await this.loadEntityRowIncludingDeleted('media', source.id, rowCache);
        if (
          !mediaRow ||
          (await this.isRowLinkedToLiving('media', mediaRow, livingIds, rowCache, rowLivingCache))
        ) {
          return true;
        }
      } else if (source.kind === undefined) {
        const mediaRow = await this.loadEntityRowIncludingDeleted('media', source.id, rowCache);
        if (
          mediaRow &&
          (await this.isRowLinkedToLiving('media', mediaRow, livingIds, rowCache, rowLivingCache))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private resolveReferencedAnchorEntity(
    parentEntityType: DiscussionEntityType,
    parentEntityId: string,
    anchor: DiscussionAnchor
  ): { readonly entityType: DiscussionEntityType; readonly entityId: string; readonly key: string } | null {
    if (anchor.kind === 'text_quote') {
      if (anchor.field.startsWith('narrative.')) {
        const narrativeId = anchor.field.slice('narrative.'.length).split('.', 1)[0]?.trim() ?? '';
        if (narrativeId.length > 0 && (parentEntityType !== 'narrative' || parentEntityId !== narrativeId)) {
          return { entityType: 'narrative', entityId: narrativeId, key: `narrative.${narrativeId}` };
        }
      } else if (anchor.field.startsWith('timeline.')) {
        const eventId = anchor.field.slice('timeline.'.length).split('.', 1)[0]?.trim() ?? '';
        if (eventId.length > 0 && (parentEntityType !== 'event' || parentEntityId !== eventId)) {
          return { entityType: 'event', entityId: eventId, key: `timeline.${eventId}` };
        }
      }
      return null;
    }
    if (anchor.kind === 'media_region') {
      const mediaId = anchor.media_id.trim();
      if (mediaId.length > 0 && (parentEntityType !== 'media' || parentEntityId !== mediaId)) {
        return { entityType: 'media', entityId: mediaId, key: `media.${mediaId}` };
      }
    }
    return null;
  }

  /**
   * Lists active discussion threads for one entity after verifying entity existence
   * and enforcing living-person privacy access rules consistent with `GET /api/entities/:type/:id`.
   */
  async listEntityDiscussions(params: {
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly principal: CallerPrincipal;
  }): Promise<ListEntityDiscussionsResult> {
    const row = await this.loadActiveEntityRow(params.entityType, params.entityId);
    if (!row) {
      throw new KinloomHttpError(
        404,
        'NOT_FOUND',
        `Entity ${params.entityType}/${params.entityId} was not found.`
      );
    }

    const rowCache: EntityRowCache = new Map([
      [entityLookupCompositeKey(params.entityType, params.entityId), row],
    ]);
    const rowLivingCache: RowLivingCache = new Map();

    const isPublicAnonymous = this.mode === 'public' && params.principal.kind === 'anonymous';
    const livingIds =
      isPublicAnonymous || this.stripLivingPortraits ? await this.repository.getLivingPersonIds() : undefined;

    // Evaluate parent entity living-person privacy at most once per request.
    if (livingIds && (isPublicAnonymous || (params.entityType === 'media' && this.stripLivingPortraits))) {
      await this.prefetchTransitiveRows([{ entityType: params.entityType, row }], livingIds, rowCache, true);
      const isParentLiving =
        (params.entityType === 'person' && livingIds.has(params.entityId)) ||
        (await this.isRowLinkedToLiving(params.entityType, row, livingIds, rowCache, rowLivingCache));
      if (isParentLiving) {
        throw new KinloomHttpError(
          404,
          'NOT_FOUND',
          `Entity ${params.entityType}/${params.entityId} was not found.`
        );
      }
    }

    // Include threads attached directly to narratives whose subject/linked person is this person
    // so /person/<slug>?discussion=1&thread=<id> deep links render and highlight narrative threads.
    let storedThreads: readonly StoredDiscussionThreadWithComments[];
    let linkedNarratives: readonly StoredEntityRow[] = [];
    if (params.entityType === 'person') {
      [storedThreads, linkedNarratives] = await Promise.all([
        this.discussionStore.listThreadsForEntity(params.entityType, params.entityId),
        this.loadLinkedNarrativeRowsForPerson(params.entityId),
      ]);
    } else {
      storedThreads = await this.discussionStore.listThreadsForEntity(params.entityType, params.entityId);
    }

    let narrativeThreadGroups: Array<{
      readonly narRow: StoredEntityRow;
      readonly threads: readonly StoredDiscussionThreadWithComments[];
    }> = [];
    if (params.entityType === 'person') {
      for (const narRow of linkedNarratives) {
        rowCache.set(entityLookupCompositeKey('narrative', narRow.entity_id), narRow);
      }

      let eligibleNarratives = linkedNarratives;
      if (linkedNarratives.length > 0 && isPublicAnonymous && livingIds) {
        await this.prefetchTransitiveRows(
          linkedNarratives.map((narRow) => ({ entityType: 'narrative' as const, row: narRow })),
          livingIds,
          rowCache,
          true
        );
        const filtered: StoredEntityRow[] = [];
        for (const narRow of linkedNarratives) {
          if (!(await this.isRowLinkedToLiving('narrative', narRow, livingIds, rowCache, rowLivingCache))) {
            filtered.push(narRow);
          }
        }
        eligibleNarratives = filtered;
      }

      if (eligibleNarratives.length > 0) {
        if (this.discussionStore.listThreadsForEntities) {
          const allNarrativeThreads = await this.discussionStore.listThreadsForEntities(
            'narrative',
            eligibleNarratives.map((narRow) => narRow.entity_id)
          );
          const threadsByNarrativeId = new Map<string, StoredDiscussionThreadWithComments[]>();
          for (const thread of allNarrativeThreads) {
            const existing = threadsByNarrativeId.get(thread.entity_id);
            if (existing) {
              existing.push(thread);
            } else {
              threadsByNarrativeId.set(thread.entity_id, [thread]);
            }
          }
          narrativeThreadGroups = eligibleNarratives.map((narRow) => ({
            narRow,
            threads: threadsByNarrativeId.get(narRow.entity_id) ?? [],
          }));
        } else {
          narrativeThreadGroups = await Promise.all(
            eligibleNarratives.map(async (narRow) => ({
              narRow,
              threads: await this.discussionStore.listThreadsForEntity('narrative', narRow.entity_id),
            }))
          );
        }
      }
    }

    const allCandidateThreads: StoredDiscussionThreadWithComments[] = [...storedThreads];
    for (const group of narrativeThreadGroups) {
      for (const thread of group.threads) {
        allCandidateThreads.push(thread);
      }
    }

    if (allCandidateThreads.length === 0) {
      return {
        entity_type: params.entityType,
        entity_id: params.entityId,
        current_revision_id: row.current_revision_id,
        threads: [],
      };
    }

    // Wave 1: unique anchored sub-entities, typed linked sources, and untyped linked sources.
    const wave1Keys: DiscussionEntityKey[] = [];
    for (const thread of allCandidateThreads) {
      const subRef = this.resolveReferencedAnchorEntity(thread.entity_type, thread.entity_id, thread.anchor);
      if (subRef) {
        wave1Keys.push({ entityType: subRef.entityType, entityId: subRef.entityId });
      }
      if (isPublicAnonymous && livingIds) {
        for (const source of thread.linked_sources) {
          if (livingIds.has(source.id)) {
            continue;
          }
          if (source.kind !== undefined) {
            wave1Keys.push({ entityType: source.kind, entityId: source.id });
          } else {
            for (const candidateKind of UNTYPED_SOURCE_CANDIDATE_KINDS) {
              wave1Keys.push({ entityType: candidateKind, entityId: source.id });
            }
          }
        }
      } else if (this.stripLivingPortraits && livingIds) {
        if (thread.anchor.kind === 'media_region') {
          wave1Keys.push({ entityType: 'media', entityId: thread.anchor.media_id });
        }
        for (const source of thread.linked_sources) {
          if (source.kind === 'media' || source.kind === undefined) {
            wave1Keys.push({ entityType: 'media', entityId: source.id });
          }
        }
      }
    }

    if (wave1Keys.length > 0) {
      await this.fetchEntityRowsIntoCache(wave1Keys, rowCache);
    }

    // Waves 2 & 3: transitive events (media/narrative) and transitive persons not in livingIds or cached.
    if (livingIds && (isPublicAnonymous || this.stripLivingPortraits) && wave1Keys.length > 0) {
      const resolvedWave1: Array<{
        readonly entityType: DiscussionEntityType;
        readonly row: StoredEntityRow;
      }> = [];
      const seenWave1 = new Set<string>();
      for (const key of wave1Keys) {
        const composite = entityLookupCompositeKey(key.entityType, key.entityId);
        if (seenWave1.has(composite)) {
          continue;
        }
        seenWave1.add(composite);
        const cachedRow = rowCache.get(composite);
        if (cachedRow) {
          resolvedWave1.push({ entityType: key.entityType, row: cachedRow });
        }
      }
      if (resolvedWave1.length > 0) {
        await this.prefetchTransitiveRows(resolvedWave1, livingIds, rowCache, isPublicAnonymous);
      }
    }

    const visibleThreads: StoredDiscussionThreadWithComments[] = [];
    const seenThreadIds = new Set<string>();
    for (const thread of storedThreads) {
      if (isPublicAnonymous && livingIds) {
        const isLivingThread = await this.isThreadReferencesLivingLinked({
          entityType: params.entityType,
          entityId: params.entityId,
          anchor: thread.anchor,
          linkedSources: thread.linked_sources,
          livingIds,
          rowCache,
          rowLivingCache,
        });
        if (isLivingThread) {
          continue;
        }
      } else if (this.stripLivingPortraits && livingIds) {
        if (await this.isThreadTargetingLivingMedia(thread, livingIds, rowCache, rowLivingCache)) {
          continue;
        }
      }
      seenThreadIds.add(thread.thread_id);
      visibleThreads.push(thread);
    }

    let currentRevisionId = row.current_revision_id;
    const entityRevisions: Record<string, number> = {};
    const seenSubEntities = new Set<string>();

    if (params.entityType === 'person') {
      for (const { narRow, threads: narThreads } of narrativeThreadGroups) {
        let addedAny = false;
        for (const thread of narThreads) {
          if (seenThreadIds.has(thread.thread_id)) {
            continue;
          }
          if (isPublicAnonymous && livingIds) {
            const isLivingThread = await this.isThreadReferencesLivingLinked({
              entityType: 'narrative',
              entityId: narRow.entity_id,
              anchor: thread.anchor,
              linkedSources: thread.linked_sources,
              livingIds,
              rowCache,
              rowLivingCache,
            });
            if (isLivingThread) {
              continue;
            }
          } else if (this.stripLivingPortraits && livingIds) {
            if (await this.isThreadTargetingLivingMedia(thread, livingIds, rowCache, rowLivingCache)) {
              continue;
            }
          }
          seenThreadIds.add(thread.thread_id);
          visibleThreads.push(thread);
          addedAny = true;
        }
        if (addedAny) {
          const narRevKey = `narrative.${narRow.entity_id}`;
          seenSubEntities.add(narRevKey);
          entityRevisions[narRevKey] = narRow.current_revision_id;
          if (narRow.current_revision_id > currentRevisionId) {
            currentRevisionId = narRow.current_revision_id;
          }
        }
      }
      if (visibleThreads.length > 1) {
        visibleThreads.sort(
          (a, b) => a.created_at.localeCompare(b.created_at) || a.thread_id.localeCompare(b.thread_id)
        );
      }
    }

    // Compute entity_revisions and current_revision_id directly from cached rows with zero extra queries.
    for (const thread of visibleThreads) {
      const subRef = this.resolveReferencedAnchorEntity(thread.entity_type, thread.entity_id, thread.anchor);
      if (!subRef) {
        continue;
      }
      if (seenSubEntities.has(subRef.key)) {
        continue;
      }
      seenSubEntities.add(subRef.key);
      const cachedSubRow = rowCache.get(entityLookupCompositeKey(subRef.entityType, subRef.entityId)) ?? null;
      const subRow = cachedSubRow && cachedSubRow.deleted_at === null ? cachedSubRow : null;
      if (subRow) {
        if (isPublicAnonymous && livingIds) {
          if (
            await this.isRowLinkedToLiving(subRef.entityType, subRow, livingIds, rowCache, rowLivingCache)
          ) {
            continue;
          }
        } else if (this.stripLivingPortraits && livingIds && subRef.entityType === 'media') {
          if (await this.isRowLinkedToLiving('media', subRow, livingIds, rowCache, rowLivingCache)) {
            continue;
          }
        }
        entityRevisions[subRef.key] = subRow.current_revision_id;
        if (subRow.current_revision_id > currentRevisionId) {
          currentRevisionId = subRow.current_revision_id;
        }
      }
    }

    return {
      entity_type: params.entityType,
      entity_id: params.entityId,
      current_revision_id: currentRevisionId,
      ...(Object.keys(entityRevisions).length > 0 ? { entity_revisions: entityRevisions } : {}),
      threads: visibleThreads.map(toPublicThread),
    };
  }

  /**
   * Creates an anchored discussion thread and its opening comment atomically.
   * Allowed for signed-in `viewer`, `editor`, and `admin` members only.
   */
  async createThread(params: {
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly input: CreateDiscussionThreadInput;
    readonly principal: CallerPrincipal;
    readonly requestOrigin?: string | undefined;
    readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  }): Promise<DiscussionThread> {
    const user = requireSignedInUser(
      params.principal,
      'Read-only invite sessions cannot create discussions. Sign in to participate.'
    );
    await this.enforceWriteRateLimit(user.email);

    const parsed = CreateDiscussionThreadInputSchema.parse(params.input);
    const row = await this.loadActiveEntityRow(params.entityType, params.entityId);
    if (!row) {
      throw new KinloomHttpError(
        404,
        'NOT_FOUND',
        `Entity ${params.entityType}/${params.entityId} was not found.`
      );
    }

    if (this.stripLivingPortraits) {
      if (params.entityType === 'media') {
        const isLivingMedia = await this.isEntityLivingLinked({
          entityType: 'media',
          entityId: params.entityId,
          entityRow: row,
        });
        if (isLivingMedia) {
          throw new KinloomHttpError(404, 'NOT_FOUND', `Entity media/${params.entityId} was not found.`);
        }
      }
      if (
        parsed.anchor.kind === 'media_region' &&
        (params.entityType !== 'media' || parsed.anchor.media_id !== params.entityId)
      ) {
        const isLivingAnchoredMedia = await this.isEntityLivingLinked({
          entityType: 'media',
          entityId: parsed.anchor.media_id,
        });
        if (isLivingAnchoredMedia) {
          throw new KinloomHttpError(
            404,
            'NOT_FOUND',
            `Entity media/${parsed.anchor.media_id} was not found.`
          );
        }
      }
    }

    const subRef = this.resolveReferencedAnchorEntity(params.entityType, params.entityId, parsed.anchor);
    const subRow = subRef ? await this.loadActiveEntityRow(subRef.entityType, subRef.entityId) : null;
    const boundRevisionId = subRow
      ? subRow.current_revision_id
      : parsed.anchor.revision_id <= row.current_revision_id
        ? parsed.anchor.revision_id
        : row.current_revision_id;
    const boundAnchor: DiscussionAnchor = {
      ...parsed.anchor,
      revision_id: boundRevisionId,
    };

    const nowIso = this.clock.nowIso();
    const authorEmail = user.email.trim().toLowerCase();
    const authorKey = await deriveUserActorKey(authorEmail);
    const threadId = `thr_${randomBase64Url(12)}`;
    const commentId = `cmt_${randomBase64Url(12)}`;

    const created = await this.discussionStore.createThreadWithOpeningComment({
      thread_id: threadId,
      entity_type: params.entityType,
      entity_id: params.entityId,
      revision_id: boundRevisionId,
      anchor: boundAnchor,
      thread_kind: parsed.thread_kind,
      author_id: authorEmail,
      author_key: authorKey,
      author_name: user.display_name,
      notify_on_complete: parsed.thread_kind === 'research_request' ? parsed.notify_on_complete : false,
      created_at: nowIso,
      opening_comment: {
        comment_id: commentId,
        thread_id: threadId,
        author_id: authorEmail,
        author_key: authorKey,
        author_name: user.display_name,
        author_role: user.role,
        body_md: parsed.body_md,
        is_resolution: false,
        created_at: nowIso,
      },
    });

    if (created.thread_kind === 'research_request') {
      await this.scheduleBackgroundAlert(
        () => this.dispatchNewResearchRequestAlerts(created, params.requestOrigin),
        params.waitUntil
      );
    }

    return toPublicThread(created);
  }

  /**
   * Appends a reply to an active (non-deleted) discussion thread.
   * Allowed for signed-in `viewer`, `editor`, and `admin` members only.
   */
  async addReply(params: {
    readonly threadId: string;
    readonly input: CreateDiscussionReplyInput;
    readonly principal: CallerPrincipal;
    readonly requestOrigin?: string | undefined;
    readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
  }): Promise<DiscussionComment> {
    const user = requireSignedInUser(
      params.principal,
      'Read-only invite sessions cannot reply to discussions. Sign in to participate.'
    );
    await this.enforceWriteRateLimit(user.email);

    const parsed = CreateDiscussionReplyInputSchema.parse(params.input);

    const nowIso = this.clock.nowIso();
    const authorEmail = user.email.trim().toLowerCase();
    const authorKey = await deriveUserActorKey(authorEmail);
    const commentId = `cmt_${randomBase64Url(12)}`;

    let inserted: StoredDiscussionComment;
    try {
      inserted = await this.discussionStore.insertComment({
        comment_id: commentId,
        thread_id: params.threadId,
        author_id: authorEmail,
        author_key: authorKey,
        author_name: user.display_name,
        author_role: user.role,
        body_md: parsed.body_md,
        is_resolution: false,
        created_at: nowIso,
      });
    } catch (error) {
      if (error instanceof DiscussionThreadNotFoundError) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Discussion thread '${params.threadId}' was not found.`);
      }
      throw error;
    }

    await this.scheduleBackgroundAlert(
      () => this.dispatchReplyAlerts(inserted, params.requestOrigin),
      params.waitUntil
    );

    return toPublicComment(inserted);
  }

  /**
   * Soft-deletes a discussion comment. Permitted only for the comment author or an archive admin.
   * When deleting the sole remaining active comment on a thread, the parent thread is also
   * soft-deleted cleanly.
   */
  async deleteComment(params: {
    readonly commentId: string;
    readonly principal: CallerPrincipal;
  }): Promise<{ readonly deleted: true; readonly thread_deleted: boolean }> {
    const user = requireSignedInUser(
      params.principal,
      'Only the comment author or an archive administrator may delete comments.'
    );

    const existing = await this.discussionStore.getCommentById(params.commentId);
    if (!existing || existing.deleted_at !== null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Comment '${params.commentId}' was not found.`);
    }

    const isAdmin = user.role === 'admin';
    const isAuthor = existing.author_id.trim().toLowerCase() === user.email.trim().toLowerCase();
    if (!isAdmin && !isAuthor) {
      throw new KinloomHttpError(
        403,
        'FORBIDDEN',
        'Only the comment author or an archive administrator may delete this comment.'
      );
    }

    const result = await this.discussionStore.softDeleteComment(params.commentId, this.clock.nowIso());
    if (!result.deleted) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Comment '${params.commentId}' was not found.`);
    }
    return { deleted: true, thread_deleted: result.threadDeleted };
  }

  /**
   * Returns aggregated status counts for the Researcher Queue without hydrating
   * threads, comments, or entities. Restricted to `editor` and `admin`.
   */
  async getResearchRequestCounts(principal: CallerPrincipal): Promise<ResearchQueueCounts> {
    requireEditorOrAdmin(principal, 'Researcher queue access requires editor or administrator privileges.');
    return this.discussionStore.countResearchRequestsByStatus();
  }

  /**
   * Lists Researcher Queue items ordered newest-first, enriched with entity metadata,
   * living-link status, opening preview, and queue status counts.
   * Restricted to `editor` and `admin`.
   */
  async listResearchRequests(params: {
    readonly status?: DiscussionThreadStatus | undefined;
    readonly principal: CallerPrincipal;
  }): Promise<ListResearchQueueResult> {
    requireEditorOrAdmin(
      params.principal,
      'Researcher queue access requires editor or administrator privileges.'
    );

    let filtered: readonly StoredDiscussionThreadWithComments[];
    let counts: ResearchQueueCounts;
    if (params.status === undefined) {
      filtered = await this.discussionStore.listResearchRequests();
      let open = 0;
      let inProgress = 0;
      let answered = 0;
      for (const req of filtered) {
        if (req.status === 'open') {
          open += 1;
        } else if (req.status === 'in_progress') {
          inProgress += 1;
        } else if (req.status === 'answered') {
          answered += 1;
        }
      }
      counts = { all: filtered.length, open, in_progress: inProgress, answered };
    } else {
      [filtered, counts] = await Promise.all([
        this.discussionStore.listResearchRequests(params.status),
        this.discussionStore.countResearchRequestsByStatus(),
      ]);
    }
    if (filtered.length === 0) {
      return { items: [], counts };
    }

    const livingIds = await this.repository.getLivingPersonIds();
    const rowCache: EntityRowCache = new Map();
    const rowLivingCache: RowLivingCache = new Map();

    // Wave 1: target entities, anchor sub-entities, and linked sources (including all 4 candidate kinds for untyped sources).
    const wave1Keys: DiscussionEntityKey[] = [];
    for (const stored of filtered) {
      wave1Keys.push({ entityType: stored.entity_type, entityId: stored.entity_id });
      const subRef = this.resolveReferencedAnchorEntity(stored.entity_type, stored.entity_id, stored.anchor);
      if (subRef) {
        wave1Keys.push({ entityType: subRef.entityType, entityId: subRef.entityId });
      }
      for (const source of stored.linked_sources) {
        if (livingIds.has(source.id)) {
          continue;
        }
        if (source.kind !== undefined) {
          wave1Keys.push({ entityType: source.kind, entityId: source.id });
        } else {
          for (const candidateKind of UNTYPED_SOURCE_CANDIDATE_KINDS) {
            wave1Keys.push({ entityType: candidateKind, entityId: source.id });
          }
        }
      }
    }

    await this.fetchEntityRowsIntoCache(wave1Keys, rowCache);

    // Waves 2 & 3: transitive referenced events and persons (plus narrative display target persons).
    const resolvedWave1: Array<{
      readonly entityType: DiscussionEntityType;
      readonly row: StoredEntityRow;
    }> = [];
    const seenWave1 = new Set<string>();
    const narrativeDisplayPersonKeys: DiscussionEntityKey[] = [];
    for (const key of wave1Keys) {
      const composite = entityLookupCompositeKey(key.entityType, key.entityId);
      if (seenWave1.has(composite)) {
        continue;
      }
      seenWave1.add(composite);
      const cachedRow = rowCache.get(composite);
      if (cachedRow) {
        resolvedWave1.push({ entityType: key.entityType, row: cachedRow });
      }
    }
    for (const stored of filtered) {
      if (stored.entity_type !== 'narrative') {
        continue;
      }
      const narRow = rowCache.get(entityLookupCompositeKey('narrative', stored.entity_id));
      if (!narRow || narRow.deleted_at !== null) {
        continue;
      }
      const subjectId = narRow.data['subject_person_id'];
      if (typeof subjectId === 'string' && subjectId.trim().length > 0) {
        narrativeDisplayPersonKeys.push({ entityType: 'person', entityId: subjectId.trim() });
      }
      const personIds = narRow.data['person_ids'];
      if (Array.isArray(personIds)) {
        for (const pid of personIds) {
          if (typeof pid === 'string' && pid.trim().length > 0) {
            narrativeDisplayPersonKeys.push({ entityType: 'person', entityId: pid.trim() });
          }
        }
      }
    }

    if (resolvedWave1.length > 0 || narrativeDisplayPersonKeys.length > 0) {
      await this.prefetchTransitiveRows(resolvedWave1, livingIds, rowCache, true, narrativeDisplayPersonKeys);
    }

    const items: ResearchQueueItem[] = [];
    for (const stored of filtered) {
      const entityRow = await this.loadActiveEntityRow(stored.entity_type, stored.entity_id, rowCache);
      const isLivingLinked = await this.isEntityLivingLinked({
        entityType: stored.entity_type,
        entityId: stored.entity_id,
        entityRow,
        anchor: stored.anchor,
        linkedSources: stored.linked_sources,
        livingIds,
        rowCache,
        rowLivingCache,
      });
      const displayMeta = await this.resolveEntityDisplayMeta(
        stored.entity_type,
        stored.entity_id,
        entityRow,
        isLivingLinked,
        rowCache
      );
      const publicThread = toPublicThread(stored);
      items.push({
        ...publicThread,
        entity_title: displayMeta.title,
        entity_slug: displayMeta.slug,
        is_living_linked: isLivingLinked,
        opening_comment_preview: buildOpeningPreview(stored.comments),
        reply_count: Math.max(0, publicThread.comments.length - 1),
      });
    }

    return { items, counts };
  }

  /**
   * Claims an open research request (`open` -> `in_progress`). Idempotent when already
   * claimed by the same researcher; rejects `409` if already answered/resolved/declined
   * or claimed by another researcher.
   */
  async claimResearchRequest(params: {
    readonly threadId: string;
    readonly principal: CallerPrincipal;
  }): Promise<DiscussionThread> {
    const user = requireEditorOrAdmin(
      params.principal,
      'Claiming research requests requires editor or administrator privileges.'
    );

    const existing = await this.discussionStore.getThreadById(params.threadId);
    if (!existing || existing.deleted_at !== null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Research request '${params.threadId}' was not found.`);
    }
    if (existing.thread_kind !== 'research_request') {
      throw new KinloomHttpError(
        400,
        'VALIDATION_ERROR',
        `Thread '${params.threadId}' is not a research request.`
      );
    }

    const callerEmail = user.email.trim().toLowerCase();
    if (existing.status === 'in_progress') {
      if (existing.claimed_by_email?.trim().toLowerCase() === callerEmail) {
        return toPublicThread(existing);
      }
      throw new KinloomHttpError(
        409,
        'ALREADY_CLAIMED',
        `Research request '${params.threadId}' is already claimed by another researcher.`
      );
    }

    if (existing.status !== 'open') {
      throw new KinloomHttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Research request '${params.threadId}' cannot be claimed in status '${existing.status}'.`
      );
    }

    const updated = await this.discussionStore.claimResearchRequest({
      thread_id: existing.thread_id,
      claimed_by_email: callerEmail,
      claimed_by_name: user.display_name,
      updated_at: this.clock.nowIso(),
    });
    if (!updated) {
      const latest = await this.discussionStore.getThreadById(params.threadId);
      if (!latest || latest.deleted_at !== null) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Research request '${params.threadId}' was not found.`);
      }
      if (latest.status === 'in_progress') {
        if (latest.claimed_by_email?.trim().toLowerCase() === callerEmail) {
          return toPublicThread(latest);
        }
        throw new KinloomHttpError(
          409,
          'ALREADY_CLAIMED',
          `Research request '${params.threadId}' is already claimed by another researcher.`
        );
      }
      throw new KinloomHttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Research request '${params.threadId}' cannot be claimed in status '${latest.status}'.`
      );
    }

    return toPublicThread(updated);
  }

  /**
   * Completes a research request: persists `resolution_summary` + `linked_sources`, inserts an
   * `is_resolution = true` reply, sets `status = 'answered'`, and idempotently dispatches
   * the Resend/transactional completion email with living-person redaction and signed opt-out.
   */
  async completeResearchRequest(params: {
    readonly threadId: string;
    readonly input: CompleteResearchRequestInput;
    readonly principal: CallerPrincipal;
    readonly requestOrigin: string;
  }): Promise<CompleteResearchRequestResult> {
    const user = requireEditorOrAdmin(
      params.principal,
      'Completing research requests requires editor or administrator privileges.'
    );
    const parsed = CompleteResearchRequestInputSchema.parse(params.input);

    const existing = await this.discussionStore.getThreadById(params.threadId);
    if (!existing || existing.deleted_at !== null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Research request '${params.threadId}' was not found.`);
    }
    if (existing.thread_kind !== 'research_request') {
      throw new KinloomHttpError(
        400,
        'VALIDATION_ERROR',
        `Thread '${params.threadId}' is not a research request.`
      );
    }
    if (existing.status === 'resolved' || existing.status === 'declined') {
      throw new KinloomHttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Research request '${params.threadId}' cannot be completed in status '${existing.status}'.`
      );
    }

    let completedThread = existing;
    if (existing.status !== 'answered') {
      const nowIso = this.clock.nowIso();
      const authorEmail = user.email.trim().toLowerCase();
      const authorKey = await deriveUserActorKey(authorEmail);
      const commentId = `cmt_${randomBase64Url(12)}`;

      const saved = await this.discussionStore.completeResearchRequest({
        thread_id: existing.thread_id,
        resolution_summary: parsed.resolution_summary,
        linked_sources: parsed.linked_sources,
        resolution_comment: {
          comment_id: commentId,
          thread_id: existing.thread_id,
          author_id: authorEmail,
          author_key: authorKey,
          author_name: user.display_name,
          author_role: user.role,
          body_md: parsed.resolution_summary,
          is_resolution: true,
          created_at: nowIso,
        },
        completed_at: nowIso,
      });
      if (!saved) {
        const latest = await this.discussionStore.getThreadById(params.threadId);
        if (!latest || latest.deleted_at !== null) {
          throw new KinloomHttpError(
            404,
            'NOT_FOUND',
            `Research request '${params.threadId}' was not found.`
          );
        }
        if (latest.status !== 'answered') {
          throw new KinloomHttpError(
            409,
            'INVALID_STATUS_TRANSITION',
            `Research request '${params.threadId}' cannot be completed in status '${latest.status}'.`
          );
        }
        completedThread = latest;
      } else {
        completedThread = saved;
      }
    }

    if (completedThread.completion_email_sent_at !== null) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'already_sent',
      };
    }
    if (!parsed.send_email) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'disabled_by_request',
      };
    }
    if (!completedThread.notify_on_complete) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'requester_disabled_notifications',
      };
    }

    const requesterUser = await this.repository.getUser(completedThread.author_id);
    if (!requesterUser) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'requester_not_found',
      };
    }
    if (requesterUser.research_email_opt_out === true) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'user_opted_out',
      };
    }

    if (!this.emailSender.sendEmail || this.emailSender.configured === false) {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'email_sender_unconfigured',
      };
    }

    const claimToken = `sending:${randomBase64Url(12)}`;
    const claimedDispatch = await this.discussionStore.claimCompletionEmailDispatch({
      thread_id: completedThread.thread_id,
      claim_token: claimToken,
    });
    if (!claimedDispatch) {
      const latest = (await this.discussionStore.getThreadById(completedThread.thread_id)) ?? completedThread;
      return {
        thread: toPublicThread(latest),
        email_sent: false,
        email_skipped_reason: latest.completion_email_sent_at !== null ? 'already_sent' : 'already_sending',
      };
    }

    const canonicalOrigin = this.resolveCanonicalOrigin(params.requestOrigin);
    const entityRow = await this.loadActiveEntityRow(completedThread.entity_type, completedThread.entity_id);
    const isLivingLinked = await this.isEntityLivingLinked({
      entityType: completedThread.entity_type,
      entityId: completedThread.entity_id,
      entityRow,
      anchor: completedThread.anchor,
      linkedSources: completedThread.linked_sources,
    });
    const displayMeta = await this.resolveEntityDisplayMeta(
      completedThread.entity_type,
      completedThread.entity_id,
      entityRow,
      isLivingLinked
    );

    const completedAtMs = completedThread.completed_at
      ? Date.parse(completedThread.completed_at)
      : Number.NaN;
    const issuedAtUnix = Number.isFinite(completedAtMs)
      ? Math.floor(completedAtMs / 1000)
      : Math.floor(this.clock.now().getTime() / 1000);

    const resolutionComment = [...completedThread.comments]
      .reverse()
      .find((comment) => comment.is_resolution && comment.deleted_at === null);
    const researcherName = resolutionComment?.author_name ?? user.display_name;

    const optOutToken = await signDiscussionOptOutToken({
      email: completedThread.author_id,
      canonicalOrigin,
      issuedAtUnix,
      sessionSecret: this.sessionSecret,
    });
    const unsubscribeUrl = buildDiscussionOptOutUrl(canonicalOrigin, optOutToken);

    const rendered = renderResearchCompletionEmail({
      siteOrigin: canonicalOrigin,
      siteTitle: this.siteConfig.site.title,
      archiveMode: this.mode,
      recipientName: completedThread.author_name,
      researcherName,
      entityType: completedThread.entity_type,
      entityId: completedThread.entity_id,
      entitySlug: displayMeta.slug,
      targetPersonId: displayMeta.targetPersonId,
      entityTitle: displayMeta.title,
      threadId: completedThread.thread_id,
      anchor: completedThread.anchor,
      resolutionSummary: completedThread.resolution_summary ?? parsed.resolution_summary,
      linkedSources: completedThread.linked_sources,
      isLivingLinked,
      unsubscribeUrl,
    });

    let sendResult: { messageId?: string };
    try {
      sendResult = await this.emailSender.sendEmail({
        to: completedThread.author_id,
        from: '',
        fromName: this.siteConfig.site.title,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: rendered.headers,
        idempotencyKey: rendered.idempotencyKey,
      });
    } catch {
      await this.discussionStore.releaseCompletionEmailClaim({
        thread_id: completedThread.thread_id,
        claim_token: claimToken,
      });
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'delivery_failed',
      };
    }

    const sentAt = this.clock.nowIso();
    try {
      await this.discussionStore.recordCompletionEmailSent({
        thread_id: completedThread.thread_id,
        sent_at: sentAt,
        email_id: sendResult.messageId ?? null,
      });
    } catch {
      // Preserve the `sending:...` sentinel if recording fails after sendEmail succeeded so retries cannot duplicate email.
    }

    const refreshed = (await this.discussionStore.getThreadById(completedThread.thread_id)) ?? {
      ...completedThread,
      completion_email_sent_at: sentAt,
      completion_email_id: sendResult.messageId ?? null,
    };
    return {
      thread: toPublicThread(refreshed),
      email_sent: true,
    };
  }

  /**
   * Verifies a signed HMAC-SHA256 one-click opt-out token and sets the matching email
   * opt-out preference for the token's category.
   * Fails closed with HTTP 400 on malformed, tampered, wrong-origin, or expired tokens.
   */
  async applyEmailOptOutToken(params: {
    readonly token: string;
    readonly requestOrigin: string;
  }): Promise<{ readonly opted_out: true; readonly category: DiscussionEmailCategory }> {
    const canonicalOrigin = this.resolveCanonicalOrigin(params.requestOrigin);
    const verified = await verifyDiscussionOptOutToken({
      token: params.token,
      expectedOrigin: canonicalOrigin,
      sessionSecret: this.sessionSecret,
      previousSessionSecret: this.previousSessionSecret,
      nowUnixSeconds: Math.floor(this.clock.now().getTime() / 1000),
    });

    if (!verified.ok) {
      throw new KinloomHttpError(
        400,
        'INVALID_OPT_OUT_TOKEN',
        'This email preference link is invalid or has expired.'
      );
    }

    const patch: UserEmailPreferencesPatch =
      verified.claims.category === 'discussion_reply'
        ? { discussion_reply_email_opt_out: true }
        : verified.claims.category === 'research_request_alert'
          ? { research_request_alert_opt_out: true }
          : { research_email_opt_out: true };

    await this.persistUserEmailPreferences(verified.claims.email, patch);

    return { opted_out: true, category: verified.claims.category };
  }

  /**
   * Reads the signed-in user's discussion and research email opt-out preferences.
   */
  async getUserPreferences(principal: CallerPrincipal): Promise<DiscussionUserPreferences> {
    const user = requireSignedInUser(
      principal,
      'Email notification preferences require a signed-in user account.'
    );
    const stored = await this.repository.getUser(user.email);
    return {
      research_email_opt_out: Boolean(stored?.research_email_opt_out),
      discussion_reply_email_opt_out: Boolean(stored?.discussion_reply_email_opt_out),
      research_request_alert_opt_out: Boolean(stored?.research_request_alert_opt_out),
    };
  }

  /**
   * Updates one or more of the signed-in user's discussion email opt-out preferences.
   */
  async updateUserPreferences(params: {
    readonly principal: CallerPrincipal;
    readonly researchEmailOptOut?: boolean | undefined;
    readonly discussionReplyEmailOptOut?: boolean | undefined;
    readonly researchRequestAlertOptOut?: boolean | undefined;
  }): Promise<DiscussionUserPreferences> {
    const user = requireSignedInUser(
      params.principal,
      'Email notification preferences require a signed-in user account.'
    );

    const patch: UserEmailPreferencesPatch = {
      ...(params.researchEmailOptOut !== undefined
        ? { research_email_opt_out: params.researchEmailOptOut }
        : {}),
      ...(params.discussionReplyEmailOptOut !== undefined
        ? { discussion_reply_email_opt_out: params.discussionReplyEmailOptOut }
        : {}),
      ...(params.researchRequestAlertOptOut !== undefined
        ? { research_request_alert_opt_out: params.researchRequestAlertOptOut }
        : {}),
    };

    await this.persistUserEmailPreferences(user.email, patch);
    const stored = await this.repository.getUser(user.email);

    return {
      research_email_opt_out:
        params.researchEmailOptOut !== undefined
          ? params.researchEmailOptOut
          : Boolean(stored?.research_email_opt_out),
      discussion_reply_email_opt_out:
        params.discussionReplyEmailOptOut !== undefined
          ? params.discussionReplyEmailOptOut
          : Boolean(stored?.discussion_reply_email_opt_out),
      research_request_alert_opt_out:
        params.researchRequestAlertOptOut !== undefined
          ? params.researchRequestAlertOptOut
          : Boolean(stored?.research_request_alert_opt_out),
    };
  }

  private async persistUserEmailPreferences(email: string, patch: UserEmailPreferencesPatch): Promise<void> {
    if (this.repository.setUserDiscussionEmailPreferences) {
      await this.repository.setUserDiscussionEmailPreferences(email, patch);
      return;
    }
    if (
      patch.research_email_opt_out !== undefined &&
      patch.discussion_reply_email_opt_out === undefined &&
      patch.research_request_alert_opt_out === undefined &&
      this.repository.setUserResearchEmailOptOut
    ) {
      await this.repository.setUserResearchEmailOptOut(email, patch.research_email_opt_out);
      return;
    }
    const existing = await this.repository.getUser(email);
    if (existing) {
      await this.repository.upsertUser({
        ...existing,
        ...(patch.research_email_opt_out !== undefined
          ? { research_email_opt_out: patch.research_email_opt_out }
          : {}),
        ...(patch.discussion_reply_email_opt_out !== undefined
          ? { discussion_reply_email_opt_out: patch.discussion_reply_email_opt_out }
          : {}),
        ...(patch.research_request_alert_opt_out !== undefined
          ? { research_request_alert_opt_out: patch.research_request_alert_opt_out }
          : {}),
      });
    }
  }

  private async claimReplyCooldown(
    threadId: string,
    recipientEmail: string,
    nowIso: string,
    cutoffIso: string
  ): Promise<boolean> {
    if (this.discussionStore.claimNotificationCooldown) {
      return this.discussionStore.claimNotificationCooldown({
        thread_id: threadId,
        recipient_email: recipientEmail,
        now_iso: nowIso,
        cooldown_cutoff_iso: cutoffIso,
      });
    }
    const key = `${threadId}\0${recipientEmail}`;
    const existing = this.fallbackNotificationCooldowns.get(key);
    if (existing !== undefined && existing > cutoffIso) {
      return false;
    }
    this.fallbackNotificationCooldowns.set(key, nowIso);
    return true;
  }

  private async releaseReplyCooldown(
    threadId: string,
    recipientEmail: string,
    sentAt: string
  ): Promise<void> {
    if (this.discussionStore.releaseNotificationCooldown) {
      await this.discussionStore.releaseNotificationCooldown({
        thread_id: threadId,
        recipient_email: recipientEmail,
        sent_at: sentAt,
      });
      return;
    }
    const key = `${threadId}\0${recipientEmail}`;
    if (this.fallbackNotificationCooldowns.get(key) === sentAt) {
      this.fallbackNotificationCooldowns.delete(key);
    }
  }

  private async scheduleBackgroundAlert(
    task: () => Promise<void>,
    waitUntil?: (promise: Promise<unknown>) => void
  ): Promise<void> {
    const run = (async () => {
      try {
        await task();
      } catch {
        // Decouple thread/reply persistence from email delivery errors.
      }
    })();
    if (waitUntil) {
      waitUntil(run);
      return;
    }
    await run;
  }

  private async buildLivingTextGuardForAlerts(): Promise<LivingTextGuard> {
    const loaded = await loadActiveFeedEntities(this.repository, ['person']);
    const collections = extractCollectionsFromEntityRows(loaded.entities, ['person']);
    const referenceYear = resolveFeedReferenceYear(this.siteConfig, this.clock);
    return buildLivingTextGuard({
      rawPeople: collections.people,
      privacy: this.siteConfig.privacy,
      referenceYear,
    });
  }

  private async shouldRedactAlertForLivingText(params: {
    readonly isLivingLinked: boolean;
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly fields: readonly string[];
  }): Promise<boolean> {
    if (params.isLivingLinked) {
      return true;
    }
    try {
      const livingGuard = await this.buildLivingTextGuardForAlerts();
      const matchOptions =
        params.entityType === 'person'
          ? { touchedDeceasedPersonIds: new Set<string>([params.entityId]) }
          : undefined;
      for (const field of params.fields) {
        if (field.trim().length > 0 && livingGuard.matches(field, matchOptions)) {
          return true;
        }
      }
      return false;
    } catch {
      // Fail closed if LivingTextGuard cannot be constructed.
      return true;
    }
  }

  private async dispatchNewResearchRequestAlerts(
    thread: StoredDiscussionThreadWithComments,
    requestOrigin?: string
  ): Promise<void> {
    if (!this.emailSender.sendEmail || this.emailSender.configured === false) {
      return;
    }

    const users = await this.repository.listUsers();
    const authorEmail = thread.author_id.trim().toLowerCase();
    const seenRecipients = new Set<string>();
    const eligibleRecipients: Array<{ readonly email: string; readonly displayName: string }> = [];

    for (const user of users) {
      if (user.role !== 'editor' && user.role !== 'admin') {
        continue;
      }
      const normalizedEmail = user.email.trim().toLowerCase();
      if (
        normalizedEmail === authorEmail ||
        seenRecipients.has(normalizedEmail) ||
        !isValidBareEmailAddress(normalizedEmail)
      ) {
        continue;
      }
      seenRecipients.add(normalizedEmail);
      if (user.research_request_alert_opt_out === true) {
        continue;
      }
      eligibleRecipients.push({ email: normalizedEmail, displayName: user.display_name });
      if (eligibleRecipients.length >= this.maxAlertRecipientsPerEvent) {
        break;
      }
    }

    if (eligibleRecipients.length === 0) {
      return;
    }

    const canonicalOrigin = this.resolveCanonicalOrigin(requestOrigin);
    const entityRow = await this.loadActiveEntityRow(thread.entity_type, thread.entity_id);
    const isLivingLinked = await this.isEntityLivingLinked({
      entityType: thread.entity_type,
      entityId: thread.entity_id,
      entityRow,
      anchor: thread.anchor,
      linkedSources: thread.linked_sources,
    });
    const displayMeta = await this.resolveEntityDisplayMeta(
      thread.entity_type,
      thread.entity_id,
      entityRow,
      isLivingLinked
    );

    const nowDate = this.clock.now();
    const nowIso = nowDate.toISOString();
    const cooldownCutoffIso = new Date(nowDate.getTime() - this.researchRequestAlertCooldownMs).toISOString();
    const createdMs = Date.parse(thread.created_at);
    const issuedAtUnix = Number.isFinite(createdMs)
      ? Math.floor(createdMs / 1000)
      : Math.floor(nowDate.getTime() / 1000);
    const openingBodyMd = thread.comments[0]?.body_md ?? '';
    const shouldRedactForLiving = await this.shouldRedactAlertForLivingText({
      isLivingLinked,
      entityType: thread.entity_type,
      entityId: thread.entity_id,
      fields: [
        openingBodyMd,
        thread.anchor.kind === 'text_quote' ? thread.anchor.exact : '',
        displayMeta.title,
        thread.author_name,
      ],
    });

    for (const recipient of eligibleRecipients) {
      let claimed = false;
      try {
        if (this.researchRequestAlertCooldownMs > 0) {
          claimed = await this.claimReplyCooldown(
            RESEARCH_REQUEST_ALERT_COOLDOWN_KEY,
            recipient.email,
            nowIso,
            cooldownCutoffIso
          );
          if (!claimed) {
            continue;
          }
        }

        const recipientKey = await deriveUserActorKey(recipient.email);
        const optOutToken = await signDiscussionOptOutToken({
          email: recipient.email,
          canonicalOrigin,
          issuedAtUnix,
          sessionSecret: this.sessionSecret,
          category: 'research_request_alert',
        });
        const unsubscribeUrl = buildDiscussionOptOutUrl(canonicalOrigin, optOutToken);
        const rendered = renderNewResearchRequestEmail({
          siteOrigin: canonicalOrigin,
          siteTitle: this.siteConfig.site.title,
          archiveMode: this.mode,
          recipientName: recipient.displayName,
          recipientKey,
          requesterName: thread.author_name,
          entityType: thread.entity_type,
          entityId: thread.entity_id,
          entitySlug: displayMeta.slug,
          targetPersonId: displayMeta.targetPersonId,
          entityTitle: displayMeta.title,
          threadId: thread.thread_id,
          anchor: thread.anchor,
          openingBodyMd,
          isLivingLinked: shouldRedactForLiving,
          unsubscribeUrl,
        });

        await this.emailSender.sendEmail({
          to: recipient.email,
          from: '',
          fromName: this.siteConfig.site.title,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          headers: rendered.headers,
          idempotencyKey: rendered.idempotencyKey,
        });
      } catch {
        if (claimed) {
          try {
            await this.releaseReplyCooldown(RESEARCH_REQUEST_ALERT_COOLDOWN_KEY, recipient.email, nowIso);
          } catch {
            // Best-effort cooldown release.
          }
        }
        // Isolate per-recipient delivery failures so other recipients still receive alerts.
      }
    }
  }

  private async dispatchReplyAlerts(
    insertedComment: StoredDiscussionComment,
    requestOrigin?: string
  ): Promise<void> {
    if (!this.emailSender.sendEmail || this.emailSender.configured === false) {
      return;
    }

    const thread = await this.discussionStore.getThreadById(insertedComment.thread_id);
    if (!thread || thread.deleted_at !== null) {
      return;
    }

    const replyAuthorEmail = insertedComment.author_id.trim().toLowerCase();
    const candidateEmails = new Set<string>();
    const starterEmail = thread.author_id.trim().toLowerCase();
    if (starterEmail !== replyAuthorEmail && isValidBareEmailAddress(starterEmail)) {
      candidateEmails.add(starterEmail);
    }
    for (const comment of thread.comments) {
      if (comment.deleted_at !== null || comment.comment_id === insertedComment.comment_id) {
        continue;
      }
      const participantEmail = comment.author_id.trim().toLowerCase();
      if (participantEmail !== replyAuthorEmail && isValidBareEmailAddress(participantEmail)) {
        candidateEmails.add(participantEmail);
      }
    }

    if (candidateEmails.size === 0) {
      return;
    }

    // Batch-load all active users once instead of N+1 sequential getUser() queries.
    const users = await this.repository.listUsers();
    const usersByEmail = new Map<string, UserRecord>();
    for (const user of users) {
      usersByEmail.set(user.email.trim().toLowerCase(), user);
    }

    const eligibleRecipients: Array<{ readonly email: string; readonly displayName: string }> = [];
    for (const email of candidateEmails) {
      const user = usersByEmail.get(email);
      if (!user) {
        continue;
      }
      if (user.discussion_reply_email_opt_out === true) {
        continue;
      }
      eligibleRecipients.push({ email, displayName: user.display_name });
      if (eligibleRecipients.length >= this.maxAlertRecipientsPerEvent) {
        break;
      }
    }

    if (eligibleRecipients.length === 0) {
      return;
    }

    const canonicalOrigin = this.resolveCanonicalOrigin(requestOrigin);
    const entityRow = await this.loadActiveEntityRow(thread.entity_type, thread.entity_id);
    const isLivingLinked = await this.isEntityLivingLinked({
      entityType: thread.entity_type,
      entityId: thread.entity_id,
      entityRow,
      anchor: thread.anchor,
      linkedSources: thread.linked_sources,
    });
    const displayMeta = await this.resolveEntityDisplayMeta(
      thread.entity_type,
      thread.entity_id,
      entityRow,
      isLivingLinked
    );
    const shouldRedactForLiving = await this.shouldRedactAlertForLivingText({
      isLivingLinked,
      entityType: thread.entity_type,
      entityId: thread.entity_id,
      fields: [
        insertedComment.body_md,
        thread.anchor.kind === 'text_quote' ? thread.anchor.exact : '',
        displayMeta.title,
        insertedComment.author_name,
      ],
    });

    const nowDate = this.clock.now();
    const nowIso = nowDate.toISOString();
    const cutoffIso = new Date(nowDate.getTime() - this.replyAlertCooldownMs).toISOString();
    const issuedAtUnix = Math.floor(nowDate.getTime() / 1000);

    for (const recipient of eligibleRecipients) {
      let claimed = false;
      try {
        claimed = await this.claimReplyCooldown(thread.thread_id, recipient.email, nowIso, cutoffIso);
        if (!claimed) {
          continue;
        }

        const recipientKey = await deriveUserActorKey(recipient.email);
        const optOutToken = await signDiscussionOptOutToken({
          email: recipient.email,
          canonicalOrigin,
          issuedAtUnix,
          sessionSecret: this.sessionSecret,
          category: 'discussion_reply',
        });
        const unsubscribeUrl = buildDiscussionOptOutUrl(canonicalOrigin, optOutToken);
        const rendered = renderDiscussionReplyEmail({
          siteOrigin: canonicalOrigin,
          siteTitle: this.siteConfig.site.title,
          archiveMode: this.mode,
          recipientName: recipient.displayName,
          recipientKey,
          replyAuthorName: insertedComment.author_name,
          entityType: thread.entity_type,
          entityId: thread.entity_id,
          entitySlug: displayMeta.slug,
          targetPersonId: displayMeta.targetPersonId,
          entityTitle: displayMeta.title,
          threadId: thread.thread_id,
          commentId: insertedComment.comment_id,
          anchor: thread.anchor,
          replyBodyMd: insertedComment.body_md,
          isLivingLinked: shouldRedactForLiving,
          unsubscribeUrl,
        });

        await this.emailSender.sendEmail({
          to: recipient.email,
          from: '',
          fromName: this.siteConfig.site.title,
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          headers: rendered.headers,
          idempotencyKey: rendered.idempotencyKey,
        });
      } catch {
        if (claimed) {
          try {
            await this.releaseReplyCooldown(thread.thread_id, recipient.email, nowIso);
          } catch {
            // Best-effort cooldown release.
          }
        }
      }
    }
  }

  private resolveCanonicalOrigin(requestOrigin?: string): string {
    const fallbackOrigin = requestOrigin?.trim() || DEFAULT_FALLBACK_ARCHIVE_ORIGIN;
    const canonicalUrl = resolveBrandSpec(this.siteConfig).canonicalUrl;
    return resolveSeoCanonicalOrigin(canonicalUrl, fallbackOrigin) ?? fallbackOrigin;
  }
}
