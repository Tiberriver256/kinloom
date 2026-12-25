import {
  type ClaimCompletionEmailDispatchInput,
  type ClaimDiscussionNotificationCooldownInput,
  type ClaimStoredResearchRequestInput,
  type CompleteStoredResearchRequestInput,
  type CreateStoredDiscussionThreadInput,
  DiscussionAnchorKindSchema,
  DiscussionAnchorSchema,
  DiscussionAuthorRoleSchema,
  type DiscussionEntityType,
  DiscussionEntityTypeSchema,
  type DiscussionLinkedSource,
  DiscussionLinkedSourceSchema,
  type DiscussionStore,
  DiscussionThreadKindSchema,
  DiscussionThreadNotFoundError,
  type DiscussionThreadStatus,
  DiscussionThreadStatusSchema,
  type InsertStoredDiscussionCommentInput,
  type ListDiscussionThreadsInWindowInput,
  type RecordCompletionEmailSentInput,
  type ReleaseCompletionEmailClaimInput,
  type ReleaseDiscussionNotificationCooldownInput,
  type ResearchQueueCounts,
  type SoftDeleteDiscussionCommentResult,
  type StoredDiscussionComment,
  type StoredDiscussionThread,
  type StoredDiscussionThreadWithComments,
} from '@kinloom/core';
import { z } from 'zod';
import type { D1Database, D1PreparedStatement, D1Result } from '../../types.js';
import { prepareD1Statement, withTransientD1Retry } from './sqlHelpers.js';

const LinkedSourcesArraySchema = z.array(DiscussionLinkedSourceSchema);

const RawStatusCountRowSchema = z.object({
  status: DiscussionThreadStatusSchema,
  cnt: z.number(),
});

const RawThreadRowSchema = z.object({
  thread_id: z.string(),
  entity_type: DiscussionEntityTypeSchema,
  entity_id: z.string(),
  revision_id: z.number().int().positive(),
  anchor_kind: DiscussionAnchorKindSchema,
  anchor_json: z.string(),
  thread_kind: DiscussionThreadKindSchema,
  status: DiscussionThreadStatusSchema,
  author_id: z.string(),
  author_key: z.string(),
  author_name: z.string(),
  notify_on_complete: z.number(),
  claimed_by_email: z.string().nullable(),
  claimed_by_name: z.string().nullable(),
  resolution_summary: z.string().nullable(),
  linked_sources_json: z.string(),
  completion_email_sent_at: z.string().nullable(),
  completion_email_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  completed_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
});

const RawCommentRowSchema = z.object({
  comment_id: z.string(),
  thread_id: z.string(),
  author_id: z.string(),
  author_key: z.string(),
  author_name: z.string(),
  author_role: DiscussionAuthorRoleSchema,
  body_md: z.string(),
  is_resolution: z.number(),
  created_at: z.string(),
  edited_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
});

const THREAD_SELECT_COLUMNS = `
  thread_id, entity_type, entity_id, revision_id, anchor_kind, anchor_json,
  thread_kind, status, author_id, author_key, author_name, notify_on_complete,
  claimed_by_email, claimed_by_name, resolution_summary, linked_sources_json,
  completion_email_sent_at, completion_email_id, created_at, updated_at,
  completed_at, deleted_at
`;

const COMMENT_SELECT_COLUMNS = `
  comment_id, thread_id, author_id, author_key, author_name, author_role,
  body_md, is_resolution, created_at, edited_at, deleted_at
`;

function mapThreadRow(raw: unknown): StoredDiscussionThread {
  const row = RawThreadRowSchema.parse(raw);
  const anchor = DiscussionAnchorSchema.parse(JSON.parse(row.anchor_json));
  let linkedSources: readonly DiscussionLinkedSource[] = [];
  if (row.linked_sources_json.trim().length > 0) {
    linkedSources = LinkedSourcesArraySchema.parse(JSON.parse(row.linked_sources_json));
  }
  return {
    thread_id: row.thread_id,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    revision_id: row.revision_id,
    anchor_kind: row.anchor_kind,
    anchor,
    thread_kind: row.thread_kind,
    status: row.status,
    author_id: row.author_id,
    author_key: row.author_key,
    author_name: row.author_name,
    notify_on_complete: row.notify_on_complete !== 0,
    claimed_by_email: row.claimed_by_email,
    claimed_by_name: row.claimed_by_name,
    resolution_summary: row.resolution_summary,
    linked_sources: linkedSources,
    completion_email_sent_at: row.completion_email_sent_at,
    completion_email_id: row.completion_email_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
    deleted_at: row.deleted_at,
  };
}

function mapCommentRow(raw: unknown): StoredDiscussionComment {
  const row = RawCommentRowSchema.parse(raw);
  return {
    comment_id: row.comment_id,
    thread_id: row.thread_id,
    author_id: row.author_id,
    author_key: row.author_key,
    author_name: row.author_name,
    author_role: row.author_role,
    body_md: row.body_md,
    is_resolution: row.is_resolution !== 0,
    created_at: row.created_at,
    edited_at: row.edited_at,
    deleted_at: row.deleted_at,
  };
}

/**
 * Cloudflare D1 implementation of {@link DiscussionStore} backed by
 * `discussion_threads`, `discussion_comments`, and their partial hot-path indexes.
 */
export class D1DiscussionStore implements DiscussionStore {
  readonly adapterKind = 'd1';

  constructor(private readonly db: D1Database) {}

  private async loadCommentsByThreadIds(
    threadIds: readonly string[]
  ): Promise<Map<string, StoredDiscussionComment[]>> {
    const byThread = new Map<string, StoredDiscussionComment[]>();
    if (threadIds.length === 0) {
      return byThread;
    }

    const chunkSize = 75;
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < threadIds.length; i += chunkSize) {
      const chunk = threadIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT ${COMMENT_SELECT_COLUMNS}
             FROM discussion_comments
             WHERE thread_id IN (${placeholders}) AND deleted_at IS NULL
             ORDER BY created_at ASC`
        ).bind(...chunk)
      );
    }

    const batchResults = await withTransientD1Retry(() => this.db.batch<unknown>(statements));
    for (const res of batchResults) {
      for (const raw of res.results) {
        const comment = mapCommentRow(raw);
        const list = byThread.get(comment.thread_id) ?? [];
        list.push(comment);
        byThread.set(comment.thread_id, list);
      }
    }

    return byThread;
  }

  private async hydrateThreads(
    threads: readonly StoredDiscussionThread[]
  ): Promise<StoredDiscussionThreadWithComments[]> {
    if (threads.length === 0) {
      return [];
    }
    const commentsByThread = await this.loadCommentsByThreadIds(threads.map((t) => t.thread_id));
    return threads.map((t) => ({
      ...t,
      comments: commentsByThread.get(t.thread_id) ?? [],
    }));
  }

  async listThreadsForEntity(
    entityType: DiscussionEntityType,
    entityId: string
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT ${THREAD_SELECT_COLUMNS}
           FROM discussion_threads
           WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL
           ORDER BY created_at ASC`
      )
        .bind(entityType, entityId)
        .all<unknown>()
    );
    const threads = res.results.map(mapThreadRow);
    return this.hydrateThreads(threads);
  }

  async listThreadsForEntities(
    entityType: DiscussionEntityType,
    entityIds: readonly string[]
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const uniqueIds = [...new Set(entityIds)];
    if (uniqueIds.length === 0) {
      return [];
    }

    const chunkSize = 75;
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < uniqueIds.length; i += chunkSize) {
      const chunk = uniqueIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      statements.push(
        prepareD1Statement(
          this.db,
          `SELECT ${THREAD_SELECT_COLUMNS}
             FROM discussion_threads
             WHERE entity_type = ? AND entity_id IN (${placeholders}) AND deleted_at IS NULL
             ORDER BY created_at ASC, thread_id ASC`
        ).bind(entityType, ...chunk)
      );
    }

    const batchResults = await withTransientD1Retry(() => this.db.batch<unknown>(statements));
    const threads: StoredDiscussionThread[] = [];
    for (const res of batchResults) {
      for (const raw of res.results) {
        threads.push(mapThreadRow(raw));
      }
    }

    if (statements.length > 1 && threads.length > 1) {
      threads.sort(
        (a, b) => a.created_at.localeCompare(b.created_at) || a.thread_id.localeCompare(b.thread_id)
      );
    }

    return this.hydrateThreads(threads);
  }

  private prepareSelectThreadStatements(threadId: string): [D1PreparedStatement, D1PreparedStatement] {
    const threadStmt = prepareD1Statement(
      this.db,
      `SELECT ${THREAD_SELECT_COLUMNS}
         FROM discussion_threads
         WHERE thread_id = ? AND deleted_at IS NULL`
    ).bind(threadId);
    const commentsStmt = prepareD1Statement(
      this.db,
      `SELECT ${COMMENT_SELECT_COLUMNS}
         FROM discussion_comments
         WHERE thread_id = ? AND deleted_at IS NULL
         ORDER BY created_at ASC`
    ).bind(threadId);
    return [threadStmt, commentsStmt];
  }

  private mapThreadBatchResults(
    threadRes: D1Result<unknown> | undefined,
    commentsRes: D1Result<unknown> | undefined
  ): StoredDiscussionThreadWithComments | null {
    const rawThread = threadRes?.results[0] ?? null;
    if (rawThread === null) {
      return null;
    }
    const thread = mapThreadRow(rawThread);
    return {
      ...thread,
      comments: (commentsRes?.results ?? []).map(mapCommentRow),
    };
  }

  async getThreadById(threadId: string): Promise<StoredDiscussionThreadWithComments | null> {
    const [threadStmt, commentsStmt] = this.prepareSelectThreadStatements(threadId);
    const results = await withTransientD1Retry(() => this.db.batch<unknown>([threadStmt, commentsStmt]));
    return this.mapThreadBatchResults(results[0], results[1]);
  }

  async getCommentById(commentId: string): Promise<StoredDiscussionComment | null> {
    const raw = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT ${COMMENT_SELECT_COLUMNS}
           FROM discussion_comments
           WHERE comment_id = ?`
      )
        .bind(commentId)
        .first<unknown>()
    );
    return raw !== null ? mapCommentRow(raw) : null;
  }

  async countRecentCommentsByAuthor(authorId: string, sinceIso: string): Promise<number> {
    const row = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT COUNT(*) AS cnt
           FROM discussion_comments
           WHERE author_id = ? AND created_at > ?`
      )
        .bind(authorId, sinceIso)
        .first<{ cnt?: unknown }>()
    );
    return Number(row?.cnt ?? 0);
  }

  async createThreadWithOpeningComment(
    input: CreateStoredDiscussionThreadInput
  ): Promise<StoredDiscussionThreadWithComments> {
    const insertThread = prepareD1Statement(
      this.db,
      `INSERT INTO discussion_threads (
         thread_id, entity_type, entity_id, revision_id, anchor_kind, anchor_json,
         thread_kind, status, author_id, author_key, author_name, notify_on_complete,
         linked_sources_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, '[]', ?, ?)`
    ).bind(
      input.thread_id,
      input.entity_type,
      input.entity_id,
      input.revision_id,
      input.anchor.kind,
      JSON.stringify(input.anchor),
      input.thread_kind,
      input.author_id,
      input.author_key,
      input.author_name,
      input.notify_on_complete ? 1 : 0,
      input.created_at,
      input.created_at
    );

    const insertOpening = prepareD1Statement(
      this.db,
      `INSERT INTO discussion_comments (
         comment_id, thread_id, author_id, author_key, author_name, author_role,
         body_md, is_resolution, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      input.opening_comment.comment_id,
      input.opening_comment.thread_id,
      input.opening_comment.author_id,
      input.opening_comment.author_key,
      input.opening_comment.author_name,
      input.opening_comment.author_role,
      input.opening_comment.body_md,
      input.opening_comment.is_resolution ? 1 : 0,
      input.opening_comment.created_at
    );

    await withTransientD1Retry(() => this.db.batch([insertThread, insertOpening]), {
      retryTransportErrors: false,
    });

    return {
      thread_id: input.thread_id,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      revision_id: input.revision_id,
      anchor_kind: input.anchor.kind,
      anchor: input.anchor,
      thread_kind: input.thread_kind,
      status: 'open',
      author_id: input.author_id,
      author_key: input.author_key,
      author_name: input.author_name,
      notify_on_complete: input.notify_on_complete,
      claimed_by_email: null,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      completion_email_id: null,
      created_at: input.created_at,
      updated_at: input.created_at,
      completed_at: null,
      deleted_at: null,
      comments: [
        {
          comment_id: input.opening_comment.comment_id,
          thread_id: input.opening_comment.thread_id,
          author_id: input.opening_comment.author_id,
          author_key: input.opening_comment.author_key,
          author_name: input.opening_comment.author_name,
          author_role: input.opening_comment.author_role,
          body_md: input.opening_comment.body_md,
          is_resolution: input.opening_comment.is_resolution,
          created_at: input.opening_comment.created_at,
          edited_at: null,
          deleted_at: null,
        },
      ],
    };
  }

  async insertComment(input: InsertStoredDiscussionCommentInput): Promise<StoredDiscussionComment> {
    const insertStmt = prepareD1Statement(
      this.db,
      `INSERT INTO discussion_comments (
         comment_id, thread_id, author_id, author_key, author_name, author_role,
         body_md, is_resolution, created_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM discussion_threads
         WHERE thread_id = ? AND deleted_at IS NULL
       )`
    ).bind(
      input.comment_id,
      input.thread_id,
      input.author_id,
      input.author_key,
      input.author_name,
      input.author_role,
      input.body_md,
      input.is_resolution ? 1 : 0,
      input.created_at,
      input.thread_id
    );

    const touchThreadStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_threads
         SET updated_at = ?
         WHERE thread_id = ? AND deleted_at IS NULL`
    ).bind(input.created_at, input.thread_id);

    const results = await withTransientD1Retry(() => this.db.batch([insertStmt, touchThreadStmt]), {
      retryTransportErrors: false,
    });

    if ((results[0]?.meta.changes ?? 0) === 0) {
      throw new DiscussionThreadNotFoundError(input.thread_id);
    }

    return {
      comment_id: input.comment_id,
      thread_id: input.thread_id,
      author_id: input.author_id,
      author_key: input.author_key,
      author_name: input.author_name,
      author_role: input.author_role,
      body_md: input.body_md,
      is_resolution: input.is_resolution,
      created_at: input.created_at,
      edited_at: null,
      deleted_at: null,
    };
  }

  async softDeleteComment(commentId: string, deletedAt: string): Promise<SoftDeleteDiscussionCommentResult> {
    const comment = await this.getCommentById(commentId);
    if (!comment || comment.deleted_at !== null) {
      return { deleted: false, threadDeleted: false };
    }

    const deleteCommentStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_comments
         SET deleted_at = ?
         WHERE comment_id = ? AND deleted_at IS NULL`
    ).bind(deletedAt, commentId);

    const deleteEmptyThreadStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_threads
         SET deleted_at = ?, updated_at = ?
         WHERE thread_id = ?
           AND deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM discussion_comments
             WHERE thread_id = ? AND deleted_at IS NULL
           )`
    ).bind(deletedAt, deletedAt, comment.thread_id, comment.thread_id);

    const touchRemainingThreadStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_threads
         SET updated_at = ?
         WHERE thread_id = ? AND deleted_at IS NULL`
    ).bind(deletedAt, comment.thread_id);

    const results = await withTransientD1Retry(
      () => this.db.batch([deleteCommentStmt, deleteEmptyThreadStmt, touchRemainingThreadStmt]),
      { retryTransportErrors: false }
    );

    const deleted = (results[0]?.meta.changes ?? 0) > 0;
    const threadDeleted = (results[1]?.meta.changes ?? 0) > 0;
    return { deleted, threadDeleted };
  }

  async countResearchRequestsByStatus(): Promise<ResearchQueueCounts> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT status, COUNT(*) AS cnt
           FROM discussion_threads
           WHERE deleted_at IS NULL
             AND thread_kind = 'research_request'
           GROUP BY status`
      ).all<unknown>()
    );

    let all = 0;
    let open = 0;
    let inProgress = 0;
    let answered = 0;

    for (const raw of res.results) {
      const row = RawStatusCountRowSchema.parse(raw);
      const count = Number(row.cnt);
      all += count;
      if (row.status === 'open') {
        open = count;
      } else if (row.status === 'in_progress') {
        inProgress = count;
      } else if (row.status === 'answered') {
        answered = count;
      }
    }

    return { all, open, in_progress: inProgress, answered };
  }

  async listResearchRequests(
    status?: DiscussionThreadStatus
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const res = await withTransientD1Retry(() => {
      if (status !== undefined) {
        return prepareD1Statement(
          this.db,
          `SELECT ${THREAD_SELECT_COLUMNS}
             FROM discussion_threads
             WHERE deleted_at IS NULL
               AND thread_kind = 'research_request'
               AND status = ?
             ORDER BY created_at DESC`
        )
          .bind(status)
          .all<unknown>();
      }
      return prepareD1Statement(
        this.db,
        `SELECT ${THREAD_SELECT_COLUMNS}
           FROM discussion_threads
           WHERE deleted_at IS NULL
             AND thread_kind = 'research_request'
           ORDER BY created_at DESC`
      ).all<unknown>();
    });

    const threads = res.results.map(mapThreadRow);
    return this.hydrateThreads(threads);
  }

  async claimResearchRequest(
    input: ClaimStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null> {
    const updateStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_threads
         SET status = 'in_progress',
             claimed_by_email = ?,
             claimed_by_name = ?,
             updated_at = ?
         WHERE thread_id = ?
           AND deleted_at IS NULL
           AND thread_kind = 'research_request'
           AND status = 'open'`
    ).bind(input.claimed_by_email, input.claimed_by_name, input.updated_at, input.thread_id);
    const [threadStmt, commentsStmt] = this.prepareSelectThreadStatements(input.thread_id);

    const results = await withTransientD1Retry(
      () => this.db.batch<unknown>([updateStmt, threadStmt, commentsStmt]),
      { retryTransportErrors: false }
    );

    if ((results[0]?.meta.changes ?? 0) === 0) {
      return null;
    }
    return this.mapThreadBatchResults(results[1], results[2]);
  }

  async completeResearchRequest(
    input: CompleteStoredResearchRequestInput
  ): Promise<StoredDiscussionThreadWithComments | null> {
    // Insert resolution comment before updating thread status so both share the exact open/in_progress guard atomically.
    const insertResolutionStmt = prepareD1Statement(
      this.db,
      `INSERT INTO discussion_comments (
         comment_id, thread_id, author_id, author_key, author_name, author_role,
         body_md, is_resolution, created_at
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, 1, ?
       WHERE EXISTS (
         SELECT 1 FROM discussion_threads
         WHERE thread_id = ?
           AND deleted_at IS NULL
           AND thread_kind = 'research_request'
           AND status IN ('open', 'in_progress')
       )`
    ).bind(
      input.resolution_comment.comment_id,
      input.resolution_comment.thread_id,
      input.resolution_comment.author_id,
      input.resolution_comment.author_key,
      input.resolution_comment.author_name,
      input.resolution_comment.author_role,
      input.resolution_comment.body_md,
      input.resolution_comment.created_at,
      input.thread_id
    );

    const updateThreadStmt = prepareD1Statement(
      this.db,
      `UPDATE discussion_threads
         SET status = 'answered',
             resolution_summary = ?,
             linked_sources_json = ?,
             completed_at = ?,
             updated_at = ?
         WHERE thread_id = ?
           AND deleted_at IS NULL
           AND thread_kind = 'research_request'
           AND status IN ('open', 'in_progress')`
    ).bind(
      input.resolution_summary,
      JSON.stringify(input.linked_sources),
      input.completed_at,
      input.completed_at,
      input.thread_id
    );

    const [threadStmt, commentsStmt] = this.prepareSelectThreadStatements(input.thread_id);

    const results = await withTransientD1Retry(
      () => this.db.batch<unknown>([insertResolutionStmt, updateThreadStmt, threadStmt, commentsStmt]),
      { retryTransportErrors: false }
    );

    if ((results[1]?.meta.changes ?? 0) === 0) {
      return null;
    }
    return this.mapThreadBatchResults(results[2], results[3]);
  }

  async claimCompletionEmailDispatch(input: ClaimCompletionEmailDispatchInput): Promise<boolean> {
    const res = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `UPDATE discussion_threads
             SET completion_email_id = ?
             WHERE thread_id = ?
               AND deleted_at IS NULL
               AND completion_email_sent_at IS NULL
               AND completion_email_id IS NULL`
        )
          .bind(input.claim_token, input.thread_id)
          .run(),
      { retryTransportErrors: false }
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async releaseCompletionEmailClaim(input: ReleaseCompletionEmailClaimInput): Promise<boolean> {
    const res = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `UPDATE discussion_threads
             SET completion_email_id = NULL
             WHERE thread_id = ?
               AND deleted_at IS NULL
               AND completion_email_sent_at IS NULL
               AND completion_email_id = ?`
        )
          .bind(input.thread_id, input.claim_token)
          .run(),
      { retryTransportErrors: false }
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async recordCompletionEmailSent(input: RecordCompletionEmailSentInput): Promise<boolean> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE discussion_threads
           SET completion_email_sent_at = ?,
               completion_email_id = ?
           WHERE thread_id = ?
             AND deleted_at IS NULL
             AND completion_email_sent_at IS NULL`
      )
        .bind(input.sent_at, input.email_id, input.thread_id)
        .run()
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async listThreadsInWindow(
    input: ListDiscussionThreadsInWindowInput
  ): Promise<readonly StoredDiscussionThreadWithComments[]> {
    const limit = Math.max(1, Math.min(500, Math.trunc(input.limit ?? 200)));
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT ${THREAD_SELECT_COLUMNS}
           FROM discussion_threads
           WHERE deleted_at IS NULL
             AND updated_at > ?
             AND updated_at <= ?
           ORDER BY updated_at DESC, thread_id ASC
           LIMIT ?`
      )
        .bind(input.from, input.to, limit)
        .all<unknown>()
    );
    const threads = res.results.map(mapThreadRow);
    return this.hydrateThreads(threads);
  }

  async claimNotificationCooldown(input: ClaimDiscussionNotificationCooldownInput): Promise<boolean> {
    const normalizedEmail = input.recipient_email.trim().toLowerCase();
    const res = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `INSERT INTO discussion_notification_cooldowns (thread_id, recipient_email, last_sent_at)
           VALUES (?, ?, ?)
           ON CONFLICT(thread_id, recipient_email) DO UPDATE SET last_sent_at = excluded.last_sent_at
           WHERE discussion_notification_cooldowns.last_sent_at <= ?`
        )
          .bind(input.thread_id, normalizedEmail, input.now_iso, input.cooldown_cutoff_iso)
          .run(),
      { retryTransportErrors: false }
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async releaseNotificationCooldown(input: ReleaseDiscussionNotificationCooldownInput): Promise<void> {
    const normalizedEmail = input.recipient_email.trim().toLowerCase();
    await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `DELETE FROM discussion_notification_cooldowns
             WHERE thread_id = ? AND recipient_email = ? AND last_sent_at = ?`
        )
          .bind(input.thread_id, normalizedEmail, input.sent_at)
          .run(),
      { retryTransportErrors: false }
    );
  }
}
