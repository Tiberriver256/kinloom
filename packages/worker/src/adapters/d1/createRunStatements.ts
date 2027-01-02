import {
  type AtomicMutationOp,
  type BatchId,
  type ChangeKind,
  parseEntityPayload,
  type RevisionAuthor,
} from '@kinloom/core';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  chunkJsonArray,
  chunkJsonArrayWithRanges,
  prepareD1Statement,
  resolveSlugForOp,
} from './sqlHelpers.js';

export interface RevisionResultEntry {
  readonly stmtIndex: number;
  readonly kind: 'create' | 'update' | 'single';
  readonly ops: readonly AtomicMutationOp[];
}

function resolveOpChangeKind(op: AtomicMutationOp, defaultChangeKind: ChangeKind | null): ChangeKind | null {
  return op.change_kind ?? defaultChangeKind;
}

function resolveOpIncludeInDigestInt(
  op: AtomicMutationOp,
  defaultIncludeInDigest: boolean | null
): number | null {
  const resolved = op.include_in_digest ?? defaultIncludeInDigest;
  if (resolved === null || resolved === undefined) {
    return null;
  }
  return resolved ? 1 : 0;
}

type PreparedCreateProjectionRow =
  | {
      readonly kind: 'entity';
      readonly row: readonly [string, string, string | null, string | null];
    }
  | {
      readonly kind: 'kinship';
      readonly row: readonly [string, string, string, string, string | null, string | null];
    };

function pushChunkCreateProjectionStatements(
  db: D1Database,
  params: {
    chunkProjectionRows: readonly PreparedCreateProjectionRow[];
    nowIso: string;
    statements: D1PreparedStatement[];
  }
): void {
  const { chunkProjectionRows, nowIso, statements } = params;
  const entityRows: unknown[] = [];
  const kinshipRows: unknown[] = [];
  for (const item of chunkProjectionRows) {
    if (item.kind === 'kinship') {
      kinshipRows.push(item.row);
    } else {
      entityRows.push(item.row);
    }
  }

  const revisionWindowSpan = chunkProjectionRows.length - 1;

  for (const rowsJson of chunkJsonArray(entityRows)) {
    statements.push(
      prepareD1Statement(
        db,
        `INSERT INTO entities (
             entity_type, entity_id, slug, data_json, current_revision_id,
             has_primary_source, deleted_at, updated_at
           )
           SELECT j.entity_type, j.entity_id, j.slug, r.after_json, r.revision_id,
                  r.has_primary_source, j.deleted_at, ?
           FROM (
             SELECT json_extract(value, '$[0]') AS entity_type,
                    json_extract(value, '$[1]') AS entity_id,
                    json_extract(value, '$[2]') AS slug,
                    json_extract(value, '$[3]') AS deleted_at
             FROM json_each(?)
           ) AS j
           CROSS JOIN revisions AS r
             ON r.entity_type = j.entity_type
            AND r.entity_id = j.entity_id
          WHERE r.revision_id BETWEEN (SELECT MAX(revision_id) FROM revisions) - ?
                                  AND (SELECT MAX(revision_id) FROM revisions)`
      ).bind(nowIso, rowsJson, revisionWindowSpan)
    );
  }

  for (const rowsJson of chunkJsonArray(kinshipRows)) {
    statements.push(
      prepareD1Statement(
        db,
        `INSERT INTO kinship_edges (
             edge_id, from_person_id, to_person_id, relation, family_xref,
             current_revision_id, deleted_at, updated_at
           )
           SELECT j.edge_id, j.from_person_id, j.to_person_id, j.relation, j.family_xref,
                  r.revision_id, j.deleted_at, ?
           FROM (
             SELECT json_extract(value, '$[0]') AS edge_id,
                    json_extract(value, '$[1]') AS from_person_id,
                    json_extract(value, '$[2]') AS to_person_id,
                    json_extract(value, '$[3]') AS relation,
                    json_extract(value, '$[4]') AS family_xref,
                    json_extract(value, '$[5]') AS deleted_at
             FROM json_each(?)
           ) AS j
           CROSS JOIN revisions AS r
             ON r.entity_type = 'kinship_edge'
            AND r.entity_id = j.edge_id
          WHERE r.revision_id BETWEEN (SELECT MAX(revision_id) FROM revisions) - ?
                                  AND (SELECT MAX(revision_id) FROM revisions)`
      ).bind(nowIso, rowsJson, revisionWindowSpan)
    );
  }
}

export function pushCreateRunStatements(
  db: D1Database,
  params: {
    ops: readonly AtomicMutationOp[];
    batchId: BatchId | null;
    author: RevisionAuthor;
    nowIso: string;
    statements: D1PreparedStatement[];
    revisionResultEntries: RevisionResultEntry[];
    defaultChangeKind?: ChangeKind | null;
    defaultIncludeInDigest?: boolean | null;
    includeChangesetColumns?: boolean;
  }
): void {
  const {
    ops,
    batchId,
    author,
    nowIso,
    statements,
    revisionResultEntries,
    defaultChangeKind = null,
    defaultIncludeInDigest = null,
    includeChangesetColumns = true,
  } = params;

  const [firstOp] = ops;
  if (!firstOp) {
    return;
  }
  const projectionRows = new Array<PreparedCreateProjectionRow>(ops.length);
  for (const [i, op] of ops.entries()) {
    const afterJson = op.after_json;
    if (!afterJson) {
      throw new Error(`Create ${op.entity_type} operation requires after_json.`);
    }
    const deletedAt = op.soft_delete === true ? nowIso : null;
    if (op.entity_type === 'kinship_edge') {
      const rec = afterJson as Record<string, unknown>;
      const fromVal = rec['from'];
      const toVal = rec['to'];
      const relVal = rec['relation'];
      const famVal = rec['family_xref'];
      if (
        typeof fromVal === 'string' &&
        fromVal.length > 0 &&
        typeof toVal === 'string' &&
        toVal.length > 0 &&
        (relVal === 'parent' || relVal === 'child' || relVal === 'spouse') &&
        (famVal === undefined || famVal === null || typeof famVal === 'string')
      ) {
        projectionRows[i] = {
          kind: 'kinship',
          row: [op.entity_id, fromVal, toVal, relVal, famVal ?? null, deletedAt],
        };
      } else {
        const edge = parseEntityPayload('kinship_edge', afterJson);
        projectionRows[i] = {
          kind: 'kinship',
          row: [op.entity_id, edge.from, edge.to, edge.relation, edge.family_xref ?? null, deletedAt],
        };
      }
    } else {
      projectionRows[i] = {
        kind: 'entity',
        row: [op.entity_type, op.entity_id, resolveSlugForOp(op).value, deletedAt],
      };
    }
  }

  const firstSummary = firstOp.summary;
  const firstPrimary = firstOp.has_primary_source;
  const firstChangeKind = resolveOpChangeKind(firstOp, defaultChangeKind);
  const firstIncludeInDigestInt = resolveOpIncludeInDigestInt(firstOp, defaultIncludeInDigest);
  const uniformMetadata = ops.every(
    (op) =>
      op.summary === firstSummary &&
      op.has_primary_source === firstPrimary &&
      op.before_json === null &&
      (op.reverted_revision_id ?? null) === null &&
      (!includeChangesetColumns ||
        (resolveOpChangeKind(op, defaultChangeKind) === firstChangeKind &&
          resolveOpIncludeInDigestInt(op, defaultIncludeInDigest) === firstIncludeInDigestInt))
  );

  if (uniformMetadata) {
    // Pass raw after_json objects (not pre-stringified strings) so chunkJsonArrayWithRanges
    // performs a single JSON.stringify with zero backslash escaping; SQLite json_extract()
    // returns compact JSON TEXT directly for object elements.
    const compactRows = ops.map((op) => [op.entity_type, op.entity_id, op.after_json]);
    const uniformPrimaryInt = firstPrimary ? 1 : 0;
    for (const chunk of chunkJsonArrayWithRanges(compactRows)) {
      const chunkOps = ops.slice(chunk.start, chunk.start + chunk.count);
      revisionResultEntries.push({
        stmtIndex: statements.length,
        kind: 'create',
        ops: chunkOps,
      });
      if (includeChangesetColumns) {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, change_kind, include_in_digest,
               before_json, after_json, created_at
             )
             SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NULL, 'create',
                    NULL, ?, ?, ?, ?, ?, ?, ?, NULL, json_extract(value, '$[2]'), ?
             FROM json_each(?)
             RETURNING revision_id`
          ).bind(
            batchId,
            author.author_id,
            author.author_name,
            author.author_type,
            firstSummary,
            uniformPrimaryInt,
            firstChangeKind,
            firstIncludeInDigestInt,
            nowIso,
            chunk.json
          )
        );
      } else {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, before_json, after_json, created_at
             )
             SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NULL, 'create',
                    NULL, ?, ?, ?, ?, ?, NULL, json_extract(value, '$[2]'), ?
             FROM json_each(?)
             RETURNING revision_id`
          ).bind(
            batchId,
            author.author_id,
            author.author_name,
            author.author_type,
            firstSummary,
            uniformPrimaryInt,
            nowIso,
            chunk.json
          )
        );
      }
      pushChunkCreateProjectionStatements(db, {
        chunkProjectionRows: projectionRows.slice(chunk.start, chunk.start + chunk.count),
        nowIso,
        statements,
      });
    }
  } else {
    const revisionRows = includeChangesetColumns
      ? ops.map((op) => [
          op.entity_type,
          op.entity_id,
          op.reverted_revision_id ?? null,
          op.summary,
          op.has_primary_source ? 1 : 0,
          resolveOpChangeKind(op, defaultChangeKind),
          resolveOpIncludeInDigestInt(op, defaultIncludeInDigest),
          op.before_json,
          op.after_json,
        ])
      : ops.map((op) => [
          op.entity_type,
          op.entity_id,
          op.reverted_revision_id ?? null,
          op.summary,
          op.has_primary_source ? 1 : 0,
          op.before_json,
          op.after_json,
        ]);
    for (const chunk of chunkJsonArrayWithRanges(revisionRows)) {
      const chunkOps = ops.slice(chunk.start, chunk.start + chunk.count);
      revisionResultEntries.push({
        stmtIndex: statements.length,
        kind: 'create',
        ops: chunkOps,
      });
      if (includeChangesetColumns) {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, change_kind, include_in_digest,
               before_json, after_json, created_at
             )
             SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NULL, 'create',
                    json_extract(value, '$[2]'), ?, ?, ?,
                    json_extract(value, '$[3]'), json_extract(value, '$[4]'),
                    json_extract(value, '$[5]'), json_extract(value, '$[6]'),
                    json_extract(value, '$[7]'), json_extract(value, '$[8]'), ?
             FROM json_each(?)
             RETURNING revision_id`
          ).bind(batchId, author.author_id, author.author_name, author.author_type, nowIso, chunk.json)
        );
      } else {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, before_json, after_json, created_at
             )
             SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NULL, 'create',
                    json_extract(value, '$[2]'), ?, ?, ?,
                    json_extract(value, '$[3]'), json_extract(value, '$[4]'),
                    json_extract(value, '$[5]'), json_extract(value, '$[6]'), ?
             FROM json_each(?)
             RETURNING revision_id`
          ).bind(batchId, author.author_id, author.author_name, author.author_type, nowIso, chunk.json)
        );
      }
      pushChunkCreateProjectionStatements(db, {
        chunkProjectionRows: projectionRows.slice(chunk.start, chunk.start + chunk.count),
        nowIso,
        statements,
      });
    }
  }
}

/**
 * Set-based optimistic-locked UPDATE run for non-kinship active entities.
 * Any missing, soft-deleted, or stale-revision entity yields `e.current_revision_id = NULL`,
 * triggering the `revisions` `parent_revision_id IS NOT NULL` CHECK constraint so `db.batch()`
 * rolls back atomically with identical conflict semantics to single-statement updates.
 */
function pushChunkEntityUpdateStatement(
  db: D1Database,
  chunkOps: readonly AtomicMutationOp[],
  nowIso: string,
  statements: D1PreparedStatement[]
): void {
  if (chunkOps.length === 0) {
    return;
  }
  const slugRows = chunkOps.map((op) => {
    const slugInfo = resolveSlugForOp(op);
    return [op.entity_type, op.entity_id, slugInfo.updateSlug ? 1 : 0, slugInfo.value];
  });
  statements.push(
    prepareD1Statement(
      db,
      `UPDATE entities
          SET slug = CASE WHEN j.update_slug = 1 THEN j.slug ELSE entities.slug END,
              data_json = r.after_json,
              current_revision_id = r.revision_id,
              has_primary_source = r.has_primary_source,
              deleted_at = NULL,
              updated_at = ?
         FROM revisions AS r
         JOIN (
           SELECT json_extract(value, '$[0]') AS entity_type,
                  json_extract(value, '$[1]') AS entity_id,
                  json_extract(value, '$[2]') AS update_slug,
                  json_extract(value, '$[3]') AS slug
           FROM json_each(?)
         ) AS j
           ON j.entity_type = r.entity_type
          AND j.entity_id = r.entity_id
        WHERE r.revision_id BETWEEN last_insert_rowid() - ? AND last_insert_rowid()
          AND entities.entity_type = r.entity_type
          AND entities.entity_id = r.entity_id`
    ).bind(nowIso, JSON.stringify(slugRows), chunkOps.length - 1)
  );
}

export function pushUpdateRunStatements(
  db: D1Database,
  params: {
    ops: readonly AtomicMutationOp[];
    batchId: BatchId | null;
    author: RevisionAuthor;
    nowIso: string;
    statements: D1PreparedStatement[];
    revisionResultEntries: RevisionResultEntry[];
    defaultChangeKind?: ChangeKind | null;
    defaultIncludeInDigest?: boolean | null;
    includeChangesetColumns?: boolean;
  }
): void {
  const {
    ops,
    batchId,
    author,
    nowIso,
    statements,
    revisionResultEntries,
    defaultChangeKind = null,
    defaultIncludeInDigest = null,
    includeChangesetColumns = true,
  } = params;

  const [firstOp] = ops;
  if (!firstOp) {
    return;
  }

  const firstSummary = firstOp.summary;
  const firstPrimary = firstOp.has_primary_source;
  const firstChangeKind = resolveOpChangeKind(firstOp, defaultChangeKind);
  const firstIncludeInDigestInt = resolveOpIncludeInDigestInt(firstOp, defaultIncludeInDigest);
  const uniformMetadata = ops.every(
    (op) =>
      op.summary === firstSummary &&
      op.has_primary_source === firstPrimary &&
      (op.reverted_revision_id ?? null) === null &&
      (!includeChangesetColumns ||
        (resolveOpChangeKind(op, defaultChangeKind) === firstChangeKind &&
          resolveOpIncludeInDigestInt(op, defaultIncludeInDigest) === firstIncludeInDigestInt))
  );

  if (uniformMetadata) {
    const compactRows = ops.map((op) => [
      op.entity_type,
      op.entity_id,
      op.expected_parent_revision_id,
      op.before_json,
      op.after_json,
    ]);
    const uniformPrimaryInt = firstPrimary ? 1 : 0;
    for (const chunk of chunkJsonArrayWithRanges(compactRows)) {
      const chunkOps = ops.slice(chunk.start, chunk.start + chunk.count);
      revisionResultEntries.push({
        stmtIndex: statements.length,
        kind: 'update',
        ops: chunkOps,
      });
      if (includeChangesetColumns) {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, change_kind, include_in_digest,
               before_json, after_json, created_at
             )
             SELECT ?, j.entity_type, j.entity_id, e.current_revision_id, 'update',
                    NULL, ?, ?, ?,
                    ?, ?, ?, ?, j.before_json, j.after_json, ?
             FROM (
               SELECT json_extract(value, '$[0]') AS entity_type,
                      json_extract(value, '$[1]') AS entity_id,
                      json_extract(value, '$[2]') AS expected_parent,
                      json_extract(value, '$[3]') AS before_json,
                      json_extract(value, '$[4]') AS after_json
               FROM json_each(?)
             ) AS j
             LEFT JOIN entities AS e
               ON e.entity_type = j.entity_type
              AND e.entity_id = j.entity_id
              AND e.current_revision_id = j.expected_parent
              AND e.deleted_at IS NULL
             RETURNING revision_id, parent_revision_id`
          ).bind(
            batchId,
            author.author_id,
            author.author_name,
            author.author_type,
            firstSummary,
            uniformPrimaryInt,
            firstChangeKind,
            firstIncludeInDigestInt,
            nowIso,
            chunk.json
          )
        );
      } else {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, before_json, after_json, created_at
             )
             SELECT ?, j.entity_type, j.entity_id, e.current_revision_id, 'update',
                    NULL, ?, ?, ?,
                    ?, ?, j.before_json, j.after_json, ?
             FROM (
               SELECT json_extract(value, '$[0]') AS entity_type,
                      json_extract(value, '$[1]') AS entity_id,
                      json_extract(value, '$[2]') AS expected_parent,
                      json_extract(value, '$[3]') AS before_json,
                      json_extract(value, '$[4]') AS after_json
               FROM json_each(?)
             ) AS j
             LEFT JOIN entities AS e
               ON e.entity_type = j.entity_type
              AND e.entity_id = j.entity_id
              AND e.current_revision_id = j.expected_parent
              AND e.deleted_at IS NULL
             RETURNING revision_id, parent_revision_id`
          ).bind(
            batchId,
            author.author_id,
            author.author_name,
            author.author_type,
            firstSummary,
            uniformPrimaryInt,
            nowIso,
            chunk.json
          )
        );
      }
      pushChunkEntityUpdateStatement(db, chunkOps, nowIso, statements);
    }
  } else {
    const revisionRows = includeChangesetColumns
      ? ops.map((op) => [
          op.entity_type,
          op.entity_id,
          op.expected_parent_revision_id,
          op.reverted_revision_id ?? null,
          op.summary,
          op.has_primary_source ? 1 : 0,
          resolveOpChangeKind(op, defaultChangeKind),
          resolveOpIncludeInDigestInt(op, defaultIncludeInDigest),
          op.before_json,
          op.after_json,
        ])
      : ops.map((op) => [
          op.entity_type,
          op.entity_id,
          op.expected_parent_revision_id,
          op.reverted_revision_id ?? null,
          op.summary,
          op.has_primary_source ? 1 : 0,
          op.before_json,
          op.after_json,
        ]);

    for (const chunk of chunkJsonArrayWithRanges(revisionRows)) {
      const chunkOps = ops.slice(chunk.start, chunk.start + chunk.count);
      revisionResultEntries.push({
        stmtIndex: statements.length,
        kind: 'update',
        ops: chunkOps,
      });
      if (includeChangesetColumns) {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, change_kind, include_in_digest,
               before_json, after_json, created_at
             )
             SELECT ?, j.entity_type, j.entity_id, e.current_revision_id, 'update',
                    j.reverted_revision_id, ?, ?, ?,
                    j.summary, j.has_primary_source, j.change_kind, j.include_in_digest,
                    j.before_json, j.after_json, ?
             FROM (
               SELECT json_extract(value, '$[0]') AS entity_type,
                      json_extract(value, '$[1]') AS entity_id,
                      json_extract(value, '$[2]') AS expected_parent,
                      json_extract(value, '$[3]') AS reverted_revision_id,
                      json_extract(value, '$[4]') AS summary,
                      json_extract(value, '$[5]') AS has_primary_source,
                      json_extract(value, '$[6]') AS change_kind,
                      json_extract(value, '$[7]') AS include_in_digest,
                      json_extract(value, '$[8]') AS before_json,
                      json_extract(value, '$[9]') AS after_json
               FROM json_each(?)
             ) AS j
             LEFT JOIN entities AS e
               ON e.entity_type = j.entity_type
              AND e.entity_id = j.entity_id
              AND e.current_revision_id = j.expected_parent
              AND e.deleted_at IS NULL
             RETURNING revision_id, parent_revision_id`
          ).bind(batchId, author.author_id, author.author_name, author.author_type, nowIso, chunk.json)
        );
      } else {
        statements.push(
          prepareD1Statement(
            db,
            `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, before_json, after_json, created_at
             )
             SELECT ?, j.entity_type, j.entity_id, e.current_revision_id, 'update',
                    j.reverted_revision_id, ?, ?, ?,
                    j.summary, j.has_primary_source, j.before_json, j.after_json, ?
             FROM (
               SELECT json_extract(value, '$[0]') AS entity_type,
                      json_extract(value, '$[1]') AS entity_id,
                      json_extract(value, '$[2]') AS expected_parent,
                      json_extract(value, '$[3]') AS reverted_revision_id,
                      json_extract(value, '$[4]') AS summary,
                      json_extract(value, '$[5]') AS has_primary_source,
                      json_extract(value, '$[6]') AS before_json,
                      json_extract(value, '$[7]') AS after_json
               FROM json_each(?)
             ) AS j
             LEFT JOIN entities AS e
               ON e.entity_type = j.entity_type
              AND e.entity_id = j.entity_id
              AND e.current_revision_id = j.expected_parent
              AND e.deleted_at IS NULL
             RETURNING revision_id, parent_revision_id`
          ).bind(batchId, author.author_id, author.author_name, author.author_type, nowIso, chunk.json)
        );
      }
      pushChunkEntityUpdateStatement(db, chunkOps, nowIso, statements);
    }
  }
}
