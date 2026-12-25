import type {
  AccessControlStore,
  AgentTokenRecord,
  EntityType,
  InviteRecord,
  MagicLinkRecord,
  Sha256Hex,
  TalkComment,
  TalkCommentStore,
  UserEmailPreferencesPatch,
  UserRecord,
  UserRole,
} from '@kinloom/core';
import type { D1Database } from '../../types.js';
import {
  mapAgentTokenRow,
  mapInviteRow,
  mapMagicLinkRow,
  mapTalkRow,
  mapUserRow,
  parseDbAgentTokenRow,
  parseDbCountRow,
  parseDbInviteRow,
  parseDbMagicLinkRow,
  parseDbTalkRow,
  parseDbUserRow,
} from './rowMappers.js';
import { getD1SchemaCapability, setD1SchemaCapability } from './schemaCapabilities.js';
import { extractErrorMessages, prepareD1Statement, withTransientD1Retry } from './sqlHelpers.js';

function isMissingMagicLinkNextPathColumnError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      (lower.includes('no such column') || lower.includes('has no column named')) &&
      lower.includes('next_path')
    );
  });
}

function isMissingUserOptionalColumnError(error: unknown): boolean {
  return extractErrorMessages(error).some((text) => {
    const lower = text.toLowerCase();
    return (
      (lower.includes('no such column') || lower.includes('has no column named')) &&
      (lower.includes('calendar_token_nonce') ||
        lower.includes('podcast_token_nonce') ||
        lower.includes('research_email_opt_out') ||
        lower.includes('discussion_reply_email_opt_out') ||
        lower.includes('research_request_alert_opt_out'))
    );
  });
}

export class D1AccessAndTalkStore implements AccessControlStore, TalkCommentStore {
  constructor(private readonly db: D1Database) {}

  async listTalkComments(entityType: EntityType, entityId: string): Promise<readonly TalkComment[]> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT comment_id, entity_type, entity_id, author_id, author_name,
                  body_md, created_at, edited_at, deleted_at
           FROM talk_comments
           WHERE entity_type = ? AND entity_id = ? AND deleted_at IS NULL
           ORDER BY comment_id ASC`
      )
        .bind(entityType, entityId)
        .all<unknown>()
    );
    return res.results.map((rawRow) => mapTalkRow(parseDbTalkRow(rawRow)));
  }

  async insertTalkComment(input: {
    entity_type: EntityType;
    entity_id: string;
    author_id: string;
    author_name: string;
    body_md: string;
    created_at: string;
  }): Promise<TalkComment> {
    const rawRow = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `INSERT INTO talk_comments (
               entity_type, entity_id, author_id, author_name, body_md, created_at
             ) VALUES (?, ?, ?, ?, ?, ?)
             RETURNING comment_id, entity_type, entity_id, author_id, author_name,
                       body_md, created_at, edited_at, deleted_at`
        )
          .bind(
            input.entity_type,
            input.entity_id,
            input.author_id,
            input.author_name,
            input.body_md,
            input.created_at
          )
          .first<unknown>(),
      { retryTransportErrors: false }
    );

    if (rawRow === null) {
      throw new Error('Failed to insert talk comment.');
    }
    return mapTalkRow(parseDbTalkRow(rawRow));
  }

  async softDeleteTalkComment(commentId: number, deletedAt: string): Promise<boolean> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE talk_comments
           SET deleted_at = ?
           WHERE comment_id = ? AND deleted_at IS NULL`
      )
        .bind(deletedAt, commentId)
        .run()
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async getUser(email: string): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    let rawRow: unknown;
    try {
      rawRow = await withTransientD1Retry(() =>
        prepareD1Statement(
          this.db,
          `SELECT email, display_name, role, added_by, added_at, last_login_at,
                  calendar_token_nonce, podcast_token_nonce, research_email_opt_out,
                  discussion_reply_email_opt_out, research_request_alert_opt_out
             FROM users
             WHERE email = ?`
        )
          .bind(normalized)
          .first<unknown>()
      );
    } catch (error) {
      if (!isMissingUserOptionalColumnError(error)) {
        throw error;
      }
      try {
        rawRow = await withTransientD1Retry(() =>
          prepareD1Statement(
            this.db,
            `SELECT email, display_name, role, added_by, added_at, last_login_at,
                    calendar_token_nonce, podcast_token_nonce, research_email_opt_out
               FROM users
               WHERE email = ?`
          )
            .bind(normalized)
            .first<unknown>()
        );
      } catch (midError) {
        if (!isMissingUserOptionalColumnError(midError)) {
          throw midError;
        }
        try {
          rawRow = await withTransientD1Retry(() =>
            prepareD1Statement(
              this.db,
              `SELECT email, display_name, role, added_by, added_at, last_login_at,
                      calendar_token_nonce, podcast_token_nonce
                 FROM users
                 WHERE email = ?`
            )
              .bind(normalized)
              .first<unknown>()
          );
        } catch (innerError) {
          if (!isMissingUserOptionalColumnError(innerError)) {
            throw innerError;
          }
          rawRow = await withTransientD1Retry(() =>
            prepareD1Statement(
              this.db,
              `SELECT email, display_name, role, added_by, added_at, last_login_at
                 FROM users
                 WHERE email = ?`
            )
              .bind(normalized)
              .first<unknown>()
          );
        }
      }
    }
    return rawRow !== null ? mapUserRow(parseDbUserRow(rawRow)) : null;
  }

  async listUsers(): Promise<readonly UserRecord[]> {
    let res: { results: unknown[] };
    try {
      res = await withTransientD1Retry(() =>
        prepareD1Statement(
          this.db,
          `SELECT email, display_name, role, added_by, added_at, last_login_at,
                  research_email_opt_out, discussion_reply_email_opt_out, research_request_alert_opt_out
             FROM users
             ORDER BY email ASC`
        ).all<unknown>()
      );
    } catch (error) {
      if (!isMissingUserOptionalColumnError(error)) {
        throw error;
      }
      res = await withTransientD1Retry(() =>
        prepareD1Statement(
          this.db,
          `SELECT email, display_name, role, added_by, added_at, last_login_at
             FROM users
             ORDER BY email ASC`
        ).all<unknown>()
      );
    }
    return res.results.map((rawRow) => mapUserRow(parseDbUserRow(rawRow)));
  }

  async upsertUser(user: UserRecord): Promise<UserRecord> {
    const normalizedEmail = user.email.trim().toLowerCase();
    const rawRow = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `INSERT INTO users (email, display_name, role, added_by, added_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(email) DO UPDATE SET
             display_name = excluded.display_name,
             role = excluded.role,
             added_by = excluded.added_by,
             added_at = excluded.added_at,
             last_login_at = excluded.last_login_at
           RETURNING email, display_name, role, added_by, added_at, last_login_at`
      )
        .bind(normalizedEmail, user.display_name, user.role, user.added_by, user.added_at, user.last_login_at)
        .first<unknown>()
    );

    if (rawRow === null) {
      throw new Error(`Failed to upsert user '${normalizedEmail}'.`);
    }
    return mapUserRow(parseDbUserRow(rawRow));
  }

  async updateUserRole(email: string, role: UserRole): Promise<UserRecord | null> {
    const normalized = email.trim().toLowerCase();
    const rawRow = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE users
           SET role = ?
           WHERE email = ?
           RETURNING email, display_name, role, added_by, added_at, last_login_at`
      )
        .bind(role, normalized)
        .first<unknown>()
    );
    return rawRow !== null ? mapUserRow(parseDbUserRow(rawRow)) : null;
  }

  async deleteUser(email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(this.db, 'DELETE FROM users WHERE email = ?').bind(normalized).run()
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async touchUserLogin(email: string, atIso: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    await withTransientD1Retry(() =>
      prepareD1Statement(this.db, 'UPDATE users SET last_login_at = ? WHERE email = ?')
        .bind(atIso, normalized)
        .run()
    );
  }

  async bumpUserCalendarTokenNonce(email: string): Promise<number | null> {
    const normalized = email.trim().toLowerCase();
    const row = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE users
           SET calendar_token_nonce = COALESCE(calendar_token_nonce, 1) + 1
           WHERE email = ?
           RETURNING calendar_token_nonce`
      )
        .bind(normalized)
        .first<{ calendar_token_nonce?: unknown }>()
    );
    if (row === null || typeof row.calendar_token_nonce !== 'number') {
      return null;
    }
    return row.calendar_token_nonce;
  }

  async bumpUserPodcastTokenNonce(email: string): Promise<number | null> {
    const normalized = email.trim().toLowerCase();
    const row = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE users
           SET podcast_token_nonce = COALESCE(podcast_token_nonce, 1) + 1
           WHERE email = ?
           RETURNING podcast_token_nonce`
      )
        .bind(normalized)
        .first<{ podcast_token_nonce?: unknown }>()
    );
    if (row === null || typeof row.podcast_token_nonce !== 'number') {
      return null;
    }
    return row.podcast_token_nonce;
  }

  async setUserResearchEmailOptOut(email: string, optOut: boolean): Promise<boolean> {
    const normalized = email.trim().toLowerCase();
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `UPDATE users
           SET research_email_opt_out = ?
           WHERE email = ?`
      )
        .bind(optOut ? 1 : 0, normalized)
        .run()
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async setUserDiscussionEmailPreferences(email: string, patch: UserEmailPreferencesPatch): Promise<boolean> {
    const assignments: string[] = [];
    const values: (number | string)[] = [];
    if (patch.research_email_opt_out !== undefined) {
      assignments.push('research_email_opt_out = ?');
      values.push(patch.research_email_opt_out ? 1 : 0);
    }
    if (patch.discussion_reply_email_opt_out !== undefined) {
      assignments.push('discussion_reply_email_opt_out = ?');
      values.push(patch.discussion_reply_email_opt_out ? 1 : 0);
    }
    if (patch.research_request_alert_opt_out !== undefined) {
      assignments.push('research_request_alert_opt_out = ?');
      values.push(patch.research_request_alert_opt_out ? 1 : 0);
    }
    if (assignments.length === 0) {
      return false;
    }
    const normalized = email.trim().toLowerCase();
    values.push(normalized);
    try {
      const res = await withTransientD1Retry(() =>
        prepareD1Statement(
          this.db,
          `UPDATE users
             SET ${assignments.join(', ')}
             WHERE email = ?`
        )
          .bind(...values)
          .run()
      );
      return (res.meta.changes ?? 0) > 0;
    } catch (error) {
      if (!isMissingUserOptionalColumnError(error)) {
        throw error;
      }
      if (patch.research_email_opt_out !== undefined) {
        try {
          return await this.setUserResearchEmailOptOut(normalized, patch.research_email_opt_out);
        } catch (fallbackError) {
          if (!isMissingUserOptionalColumnError(fallbackError)) {
            throw fallbackError;
          }
          return false;
        }
      }
      return false;
    }
  }

  async getInvite(token: string): Promise<InviteRecord | null> {
    const rawRow = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT token, label, created_by, created_at, expires_at, revoked_at, uses, last_used_at
           FROM invites
           WHERE token = ?`
      )
        .bind(token)
        .first<unknown>()
    );
    return rawRow !== null ? mapInviteRow(parseDbInviteRow(rawRow)) : null;
  }

  async listInvites(): Promise<readonly InviteRecord[]> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT token, label, created_by, created_at, expires_at, revoked_at, uses, last_used_at
           FROM invites
           ORDER BY created_at DESC`
      ).all<unknown>()
    );
    return res.results.map((rawRow) => mapInviteRow(parseDbInviteRow(rawRow)));
  }

  async createInvite(invite: InviteRecord): Promise<InviteRecord> {
    const rawRow = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `INSERT INTO invites (
               token, label, created_by, created_at, expires_at, revoked_at, uses, last_used_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             RETURNING token, label, created_by, created_at, expires_at, revoked_at, uses, last_used_at`
        )
          .bind(
            invite.token,
            invite.label,
            invite.created_by,
            invite.created_at,
            invite.expires_at,
            invite.revoked_at,
            invite.uses,
            invite.last_used_at
          )
          .first<unknown>(),
      { retryTransportErrors: false }
    );

    if (rawRow === null) {
      throw new Error(`Failed to create invite '${invite.token}'.`);
    }
    return mapInviteRow(parseDbInviteRow(rawRow));
  }

  async recordInviteUse(token: string, atIso: string): Promise<void> {
    await withTransientD1Retry(
      () =>
        prepareD1Statement(this.db, 'UPDATE invites SET uses = uses + 1, last_used_at = ? WHERE token = ?')
          .bind(atIso, token)
          .run(),
      { retryTransportErrors: false }
    );
  }

  async revokeInvite(token: string, atIso: string): Promise<boolean> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(this.db, 'UPDATE invites SET revoked_at = ? WHERE token = ? AND revoked_at IS NULL')
        .bind(atIso, token)
        .run()
    );
    return (res.meta.changes ?? 0) > 0;
  }

  async insertMagicLink(record: MagicLinkRecord): Promise<void> {
    const normalizedEmail = record.email.trim().toLowerCase();
    const nextPath = record.next_path ?? null;
    const runLegacyInsert = () =>
      withTransientD1Retry(
        () =>
          prepareD1Statement(
            this.db,
            `INSERT INTO magic_links (token_hash, email, invite_token, expires_at, used_at)
               VALUES (?, ?, ?, ?, ?)`
          )
            .bind(record.token_hash, normalizedEmail, record.invite_token, record.expires_at, record.used_at)
            .run(),
        { retryTransportErrors: false }
      );

    const hasNextPath = getD1SchemaCapability(this.db, 'magicLinksNextPath');
    if (hasNextPath === false) {
      await runLegacyInsert();
      return;
    }

    try {
      await withTransientD1Retry(
        () =>
          prepareD1Statement(
            this.db,
            `INSERT INTO magic_links (token_hash, email, invite_token, next_path, expires_at, used_at)
               VALUES (?, ?, ?, ?, ?, ?)`
          )
            .bind(
              record.token_hash,
              normalizedEmail,
              record.invite_token,
              nextPath,
              record.expires_at,
              record.used_at
            )
            .run(),
        { retryTransportErrors: false }
      );
      if (hasNextPath === undefined) {
        setD1SchemaCapability(this.db, 'magicLinksNextPath', true);
      }
    } catch (error) {
      if (!isMissingMagicLinkNextPathColumnError(error)) {
        throw error;
      }
      setD1SchemaCapability(this.db, 'magicLinksNextPath', false);
      await runLegacyInsert();
    }
  }

  async getMagicLink(tokenHash: Sha256Hex): Promise<MagicLinkRecord | null> {
    const runLegacySelect = () =>
      withTransientD1Retry(() =>
        prepareD1Statement(
          this.db,
          `SELECT token_hash, email, invite_token, expires_at, used_at
             FROM magic_links
             WHERE token_hash = ?`
        )
          .bind(tokenHash)
          .first<unknown>()
      );

    const hasNextPath = getD1SchemaCapability(this.db, 'magicLinksNextPath');
    let rawRow: unknown;
    if (hasNextPath === false) {
      rawRow = await runLegacySelect();
    } else {
      try {
        rawRow = await withTransientD1Retry(() =>
          prepareD1Statement(
            this.db,
            `SELECT token_hash, email, invite_token, next_path, expires_at, used_at
               FROM magic_links
               WHERE token_hash = ?`
          )
            .bind(tokenHash)
            .first<unknown>()
        );
        if (hasNextPath === undefined) {
          setD1SchemaCapability(this.db, 'magicLinksNextPath', true);
        }
      } catch (error) {
        if (!isMissingMagicLinkNextPathColumnError(error)) {
          throw error;
        }
        setD1SchemaCapability(this.db, 'magicLinksNextPath', false);
        rawRow = await runLegacySelect();
      }
    }
    return rawRow !== null ? mapMagicLinkRow(parseDbMagicLinkRow(rawRow)) : null;
  }

  async countRecentMagicLinks(email: string, sinceIso: string): Promise<number> {
    const normalized = email.trim().toLowerCase();
    const rawRow = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT COUNT(*) AS count
           FROM magic_links
           WHERE email = ? AND expires_at > ?`
      )
        .bind(normalized, sinceIso)
        .first<unknown>()
    );
    const row = rawRow !== null ? parseDbCountRow(rawRow) : null;
    return row?.count ?? 0;
  }

  async consumeMagicLink(tokenHash: Sha256Hex, nowIso: string): Promise<MagicLinkRecord | null> {
    // Single atomic UPDATE prevents replay races across concurrent verification requests.
    const runLegacyConsume = () =>
      withTransientD1Retry(
        () =>
          prepareD1Statement(
            this.db,
            `UPDATE magic_links
               SET used_at = ?
               WHERE token_hash = ?
                 AND used_at IS NULL
                 AND expires_at > ?
               RETURNING token_hash, email, invite_token, expires_at, used_at`
          )
            .bind(nowIso, tokenHash, nowIso)
            .first<unknown>(),
        { retryTransportErrors: false }
      );

    const hasNextPath = getD1SchemaCapability(this.db, 'magicLinksNextPath');
    let rawRow: unknown;
    if (hasNextPath === false) {
      rawRow = await runLegacyConsume();
    } else {
      try {
        rawRow = await withTransientD1Retry(
          () =>
            prepareD1Statement(
              this.db,
              `UPDATE magic_links
                 SET used_at = ?
                 WHERE token_hash = ?
                   AND used_at IS NULL
                   AND expires_at > ?
                 RETURNING token_hash, email, invite_token, next_path, expires_at, used_at`
            )
              .bind(nowIso, tokenHash, nowIso)
              .first<unknown>(),
          { retryTransportErrors: false }
        );
        if (hasNextPath === undefined) {
          setD1SchemaCapability(this.db, 'magicLinksNextPath', true);
        }
      } catch (error) {
        if (!isMissingMagicLinkNextPathColumnError(error)) {
          throw error;
        }
        setD1SchemaCapability(this.db, 'magicLinksNextPath', false);
        rawRow = await runLegacyConsume();
      }
    }
    return rawRow !== null ? mapMagicLinkRow(parseDbMagicLinkRow(rawRow)) : null;
  }

  async findActiveAgentTokenByHash(tokenHash: Sha256Hex): Promise<AgentTokenRecord | null> {
    const rawRow = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT token_id, token_hash, label, scope, created_by, created_at, revoked_at
           FROM agent_tokens
           WHERE token_hash = ? AND revoked_at IS NULL`
      )
        .bind(tokenHash)
        .first<unknown>()
    );
    return rawRow !== null ? mapAgentTokenRow(parseDbAgentTokenRow(rawRow)) : null;
  }

  async listAgentTokens(): Promise<readonly AgentTokenRecord[]> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT token_id, token_hash, label, scope, created_by, created_at, revoked_at
           FROM agent_tokens
           ORDER BY created_at DESC`
      ).all<unknown>()
    );
    return res.results.map((rawRow) => mapAgentTokenRow(parseDbAgentTokenRow(rawRow)));
  }

  async createAgentToken(record: AgentTokenRecord): Promise<AgentTokenRecord> {
    const rawRow = await withTransientD1Retry(
      () =>
        prepareD1Statement(
          this.db,
          `INSERT INTO agent_tokens (
               token_id, token_hash, label, scope, created_by, created_at, revoked_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)
             RETURNING token_id, token_hash, label, scope, created_by, created_at, revoked_at`
        )
          .bind(
            record.token_id,
            record.token_hash,
            record.label,
            record.scope,
            record.created_by,
            record.created_at,
            record.revoked_at
          )
          .first<unknown>(),
      { retryTransportErrors: false }
    );

    if (rawRow === null) {
      throw new Error(`Failed to create agent token '${record.token_id}'.`);
    }
    return mapAgentTokenRow(parseDbAgentTokenRow(rawRow));
  }

  async revokeAgentToken(tokenId: string, atIso: string): Promise<boolean> {
    const res = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        'UPDATE agent_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at IS NULL'
      )
        .bind(atIso, tokenId)
        .run()
    );
    return (res.meta.changes ?? 0) > 0;
  }
}
