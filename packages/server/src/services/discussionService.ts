import {
  type AccessControlStore,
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
  type DiscussionThreadStatus,
  type EmailSender,
  type EntityReadStore,
  type KinloomSiteConfig,
  type RawEvent,
  type ResearchQueueItem,
  resolveBrandSpec,
  resolveSeoCanonicalOrigin,
  type StoredDiscussionComment,
  type StoredDiscussionThreadWithComments,
  type StoredEntityRow,
  safeParseEntityPayload,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { deriveUserActorKey } from '../actorKey.js';
import { randomBase64Url } from '../crypto.js';
import { KinloomHttpError } from '../errors.js';
import {
  buildDiscussionOptOutUrl,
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
}

export interface ListEntityDiscussionsResult {
  readonly entity_type: DiscussionEntityType;
  readonly entity_id: string;
  readonly current_revision_id: number;
  readonly entity_revisions?: Readonly<Record<string, number>> | undefined;
  readonly threads: readonly DiscussionThread[];
}

export interface ResearchQueueCounts {
  readonly all: number;
  readonly open: number;
  readonly in_progress: number;
  readonly answered: number;
}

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
}

const DEFAULT_WRITE_RATE_LIMIT_MAX = 30;
const DEFAULT_WRITE_RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_PREVIEW_LENGTH = 400;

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
    return { title, slug: rawSlug };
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
  private readonly writeTimestampsByUser = new Map<string, number[]>();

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
  }

  private get stripLivingPortraits(): boolean {
    return this.mode === 'public' || this.siteConfig.privacy.stripLivingPortraits;
  }

  private enforceWriteRateLimit(email: string): void {
    const key = email.trim().toLowerCase();
    const nowMs = this.clock.now().getTime();
    const cutoff = nowMs - this.writeRateLimitWindowMs;
    const recent = (this.writeTimestampsByUser.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.writeRateLimitMax) {
      this.writeTimestampsByUser.set(key, recent);
      throw new KinloomHttpError(
        429,
        'RATE_LIMITED',
        'Too many discussion posts in a short period. Please wait a moment before trying again.'
      );
    }
    recent.push(nowMs);
    this.writeTimestampsByUser.set(key, recent);
  }

  private async loadActiveEntityRow(
    entityType: DiscussionEntityType,
    entityId: string
  ): Promise<StoredEntityRow | null> {
    const record = await this.repository.getEntity(entityType, entityId);
    if (!record || 'edge' in record || record.deleted_at !== null) {
      return null;
    }
    return record;
  }

  /**
   * Evaluates whether an entity, its anchor, or any linked sources reference a living person.
   * Fails closed (returns `true`) on malformed `media` or `event` payloads.
   */
  async isEntityLivingLinked(params: {
    readonly entityType: DiscussionEntityType;
    readonly entityId: string;
    readonly entityRow?: StoredEntityRow | null | undefined;
    readonly anchor?: DiscussionAnchor | undefined;
    readonly linkedSources?: readonly DiscussionLinkedSource[] | undefined;
    readonly livingIds?: ReadonlySet<string> | undefined;
  }): Promise<boolean> {
    const livingIds = params.livingIds ?? (await this.repository.getLivingPersonIds());
    const row =
      params.entityRow !== undefined
        ? params.entityRow
        : await this.loadActiveEntityRow(params.entityType, params.entityId);

    if (params.entityType === 'person') {
      if (livingIds.has(params.entityId)) {
        return true;
      }
      if (row && row.data['is_living'] === true) {
        return true;
      }
    }

    if (row && (await this.isRowLinkedToLiving(params.entityType, row, livingIds))) {
      return true;
    }

    if (params.anchor?.kind === 'media_region') {
      const mediaRow =
        params.entityType === 'media' && params.anchor.media_id === params.entityId
          ? row
          : await this.loadActiveEntityRow('media', params.anchor.media_id);
      if (mediaRow && (await this.isRowLinkedToLiving('media', mediaRow, livingIds))) {
        return true;
      }
    }

    for (const source of params.linkedSources ?? []) {
      if (livingIds.has(source.id)) {
        return true;
      }
      if (source.kind === 'person') {
        const linkedPerson = await this.loadActiveEntityRow('person', source.id);
        if (linkedPerson && linkedPerson.data['is_living'] === true) {
          return true;
        }
      } else if (source.kind === 'media') {
        const linkedMedia = await this.loadActiveEntityRow('media', source.id);
        if (linkedMedia && (await this.isRowLinkedToLiving('media', linkedMedia, livingIds))) {
          return true;
        }
      }
    }

    return false;
  }

  private async isRowLinkedToLiving(
    entityType: DiscussionEntityType,
    row: StoredEntityRow,
    livingIds: ReadonlySet<string>
  ): Promise<boolean> {
    const data = row.data;

    if (entityType === 'person') {
      return livingIds.has(row.entity_id) || data['is_living'] === true;
    }

    if (entityType === 'event') {
      const parsed = safeParseEntityPayload('event', data);
      if (!parsed.success) {
        return true;
      }
      return parsed.data.participants.some((pt) => livingIds.has(pt.person_id));
    }

    if (entityType === 'media') {
      const parsed = safeParseEntityPayload('media', data);
      if (!parsed.success) {
        return true;
      }
      let eventsById: Map<string, Pick<RawEvent, 'id' | 'participants'>> | undefined;
      if (parsed.data.event_id) {
        const eventRow = await this.loadActiveEntityRow('event', parsed.data.event_id);
        if (eventRow) {
          const parsedEvent = safeParseEntityPayload('event', eventRow.data);
          if (!parsedEvent.success) {
            return true;
          }
          eventsById = new Map([
            [parsedEvent.data.id, { id: parsedEvent.data.id, participants: parsedEvent.data.participants }],
          ]);
        }
      }
      const check = validateMediaForPrivacy(parsed.data, livingIds, eventsById);
      return !check.ok;
    }

    if (entityType === 'narrative') {
      if (data['living_redacted'] === true) {
        return true;
      }
      const subjectId = data['subject_person_id'];
      if (typeof subjectId === 'string' && livingIds.has(subjectId)) {
        return true;
      }
      const personIds = data['person_ids'];
      if (Array.isArray(personIds) && personIds.some((id) => typeof id === 'string' && livingIds.has(id))) {
        return true;
      }
      const eventIds = data['event_ids'];
      if (Array.isArray(eventIds)) {
        for (const evId of eventIds) {
          if (typeof evId !== 'string') {
            continue;
          }
          const evRow = await this.loadActiveEntityRow('event', evId);
          if (evRow && (await this.isRowLinkedToLiving('event', evRow, livingIds))) {
            return true;
          }
        }
      }
      return false;
    }

    // place / source: check any optional person references in payload or extensions
    const singlePersonId = data['person_id'];
    if (typeof singlePersonId === 'string' && livingIds.has(singlePersonId)) {
      return true;
    }
    const arrayPersonIds = data['person_ids'];
    if (
      Array.isArray(arrayPersonIds) &&
      arrayPersonIds.some((id) => typeof id === 'string' && livingIds.has(id))
    ) {
      return true;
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
        const narrativeId = anchor.field.slice('narrative.'.length).trim();
        if (narrativeId.length > 0 && (parentEntityType !== 'narrative' || parentEntityId !== narrativeId)) {
          return { entityType: 'narrative', entityId: narrativeId, key: `narrative.${narrativeId}` };
        }
      } else if (anchor.field.startsWith('timeline.')) {
        const eventId = anchor.field.slice('timeline.'.length).trim();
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

    if (params.entityType === 'media' && this.stripLivingPortraits) {
      const isLivingMedia = await this.isEntityLivingLinked({
        entityType: 'media',
        entityId: params.entityId,
        entityRow: row,
      });
      if (isLivingMedia) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Entity media/${params.entityId} was not found.`);
      }
    }

    if (this.mode === 'public' && params.principal.kind === 'anonymous') {
      const isLiving = await this.isEntityLivingLinked({
        entityType: params.entityType,
        entityId: params.entityId,
        entityRow: row,
      });
      if (isLiving) {
        throw new KinloomHttpError(
          404,
          'NOT_FOUND',
          `Entity ${params.entityType}/${params.entityId} was not found.`
        );
      }
    }

    const storedThreads = await this.discussionStore.listThreadsForEntity(params.entityType, params.entityId);
    let currentRevisionId = row.current_revision_id;
    const entityRevisions: Record<string, number> = {};
    const seenSubEntities = new Set<string>();
    for (const thread of storedThreads) {
      const subRef = this.resolveReferencedAnchorEntity(params.entityType, params.entityId, thread.anchor);
      if (!subRef) {
        continue;
      }
      if (seenSubEntities.has(subRef.key)) {
        continue;
      }
      seenSubEntities.add(subRef.key);
      const subRow = await this.loadActiveEntityRow(subRef.entityType, subRef.entityId);
      if (subRow) {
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
      threads: storedThreads.map(toPublicThread),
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
  }): Promise<DiscussionThread> {
    const user = requireSignedInUser(
      params.principal,
      'Read-only invite sessions cannot create discussions. Sign in to participate.'
    );
    this.enforceWriteRateLimit(user.email);

    const parsed = CreateDiscussionThreadInputSchema.parse(params.input);
    const row = await this.loadActiveEntityRow(params.entityType, params.entityId);
    if (!row) {
      throw new KinloomHttpError(
        404,
        'NOT_FOUND',
        `Entity ${params.entityType}/${params.entityId} was not found.`
      );
    }

    if (params.entityType === 'media' && this.stripLivingPortraits) {
      const isLivingMedia = await this.isEntityLivingLinked({
        entityType: 'media',
        entityId: params.entityId,
        entityRow: row,
      });
      if (isLivingMedia) {
        throw new KinloomHttpError(404, 'NOT_FOUND', `Entity media/${params.entityId} was not found.`);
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
  }): Promise<DiscussionComment> {
    const user = requireSignedInUser(
      params.principal,
      'Read-only invite sessions cannot reply to discussions. Sign in to participate.'
    );
    this.enforceWriteRateLimit(user.email);

    const parsed = CreateDiscussionReplyInputSchema.parse(params.input);
    const thread = await this.discussionStore.getThreadById(params.threadId);
    if (!thread || thread.deleted_at !== null) {
      throw new KinloomHttpError(404, 'NOT_FOUND', `Discussion thread '${params.threadId}' was not found.`);
    }

    const nowIso = this.clock.nowIso();
    const authorEmail = user.email.trim().toLowerCase();
    const authorKey = await deriveUserActorKey(authorEmail);
    const commentId = `cmt_${randomBase64Url(12)}`;

    const inserted = await this.discussionStore.insertComment({
      comment_id: commentId,
      thread_id: thread.thread_id,
      author_id: authorEmail,
      author_key: authorKey,
      author_name: user.display_name,
      author_role: user.role,
      body_md: parsed.body_md,
      is_resolution: false,
      created_at: nowIso,
    });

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

    const allRequests = await this.discussionStore.listResearchRequests();
    const counts = {
      all: allRequests.length,
      open: 0,
      in_progress: 0,
      answered: 0,
    };
    for (const req of allRequests) {
      if (req.status === 'open') {
        counts.open += 1;
      } else if (req.status === 'in_progress') {
        counts.in_progress += 1;
      } else if (req.status === 'answered') {
        counts.answered += 1;
      }
    }

    const filtered = params.status ? allRequests.filter((req) => req.status === params.status) : allRequests;
    const livingIds = await this.repository.getLivingPersonIds();

    const items: ResearchQueueItem[] = [];
    for (const stored of filtered) {
      const entityRow = await this.loadActiveEntityRow(stored.entity_type, stored.entity_id);
      const isLivingLinked = await this.isEntityLivingLinked({
        entityType: stored.entity_type,
        entityId: stored.entity_id,
        entityRow,
        anchor: stored.anchor,
        linkedSources: stored.linked_sources,
        livingIds,
      });
      const displayMeta = extractEntityDisplayMeta(
        stored.entity_type,
        stored.entity_id,
        entityRow,
        isLivingLinked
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
      throw new KinloomHttpError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Research request '${params.threadId}' is no longer open.`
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
        throw new KinloomHttpError(404, 'NOT_FOUND', `Research request '${params.threadId}' was not found.`);
      }
      completedThread = saved;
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
    if (requesterUser?.research_email_opt_out === true) {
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

    const canonicalOrigin = this.resolveCanonicalOrigin(params.requestOrigin);
    const entityRow = await this.loadActiveEntityRow(completedThread.entity_type, completedThread.entity_id);
    const isLivingLinked = await this.isEntityLivingLinked({
      entityType: completedThread.entity_type,
      entityId: completedThread.entity_id,
      entityRow,
      anchor: completedThread.anchor,
      linkedSources: completedThread.linked_sources,
    });
    const displayMeta = extractEntityDisplayMeta(
      completedThread.entity_type,
      completedThread.entity_id,
      entityRow,
      isLivingLinked
    );

    const optOutToken = await signDiscussionOptOutToken({
      email: completedThread.author_id,
      canonicalOrigin,
      issuedAtUnix: Math.floor(this.clock.now().getTime() / 1000),
      sessionSecret: this.sessionSecret,
    });
    const unsubscribeUrl = buildDiscussionOptOutUrl(canonicalOrigin, optOutToken);

    const rendered = renderResearchCompletionEmail({
      siteOrigin: canonicalOrigin,
      siteTitle: this.siteConfig.site.title,
      archiveMode: this.mode,
      recipientName: completedThread.author_name,
      researcherName: user.display_name,
      entityType: completedThread.entity_type,
      entityId: completedThread.entity_id,
      entitySlug: displayMeta.slug,
      entityTitle: displayMeta.title,
      threadId: completedThread.thread_id,
      anchor: completedThread.anchor,
      resolutionSummary: completedThread.resolution_summary ?? parsed.resolution_summary,
      linkedSources: completedThread.linked_sources,
      isLivingLinked,
      unsubscribeUrl,
    });

    try {
      const sendResult = await this.emailSender.sendEmail({
        to: completedThread.author_id,
        from: '',
        fromName: this.siteConfig.site.title,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: rendered.headers,
        idempotencyKey: rendered.idempotencyKey,
      });

      const sentAt = this.clock.nowIso();
      await this.discussionStore.recordCompletionEmailSent({
        thread_id: completedThread.thread_id,
        sent_at: sentAt,
        email_id: sendResult.messageId ?? null,
      });

      const refreshed = (await this.discussionStore.getThreadById(completedThread.thread_id)) ?? {
        ...completedThread,
        completion_email_sent_at: sentAt,
        completion_email_id: sendResult.messageId ?? null,
      };
      return {
        thread: toPublicThread(refreshed),
        email_sent: true,
      };
    } catch {
      return {
        thread: toPublicThread(completedThread),
        email_sent: false,
        email_skipped_reason: 'delivery_failed',
      };
    }
  }

  /**
   * Verifies a signed HMAC-SHA256 one-click opt-out token and sets `users.research_email_opt_out = 1`.
   * Fails closed with HTTP 400 on malformed, tampered, wrong-origin, or expired tokens.
   */
  async applyEmailOptOutToken(params: {
    readonly token: string;
    readonly requestOrigin: string;
  }): Promise<{ readonly opted_out: true }> {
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

    if (this.repository.setUserResearchEmailOptOut) {
      await this.repository.setUserResearchEmailOptOut(verified.claims.email, true);
    } else {
      const existing = await this.repository.getUser(verified.claims.email);
      if (existing) {
        await this.repository.upsertUser({ ...existing, research_email_opt_out: true });
      }
    }

    return { opted_out: true };
  }

  /**
   * Reads the signed-in user's research email opt-out preference.
   */
  async getUserPreferences(principal: CallerPrincipal): Promise<DiscussionUserPreferences> {
    const user = requireSignedInUser(
      principal,
      'Email notification preferences require a signed-in user account.'
    );
    const stored = await this.repository.getUser(user.email);
    return {
      research_email_opt_out: Boolean(stored?.research_email_opt_out),
    };
  }

  /**
   * Updates the signed-in user's own `research_email_opt_out` preference.
   */
  async updateUserPreferences(params: {
    readonly principal: CallerPrincipal;
    readonly researchEmailOptOut: boolean;
  }): Promise<DiscussionUserPreferences> {
    const user = requireSignedInUser(
      params.principal,
      'Email notification preferences require a signed-in user account.'
    );

    if (this.repository.setUserResearchEmailOptOut) {
      await this.repository.setUserResearchEmailOptOut(user.email, params.researchEmailOptOut);
    } else {
      const existing = await this.repository.getUser(user.email);
      if (existing) {
        await this.repository.upsertUser({
          ...existing,
          research_email_opt_out: params.researchEmailOptOut,
        });
      }
    }

    return {
      research_email_opt_out: params.researchEmailOptOut,
    };
  }

  private resolveCanonicalOrigin(requestOrigin: string): string {
    const canonicalUrl = resolveBrandSpec(this.siteConfig).canonicalUrl;
    return resolveSeoCanonicalOrigin(canonicalUrl, requestOrigin) ?? requestOrigin;
  }
}
