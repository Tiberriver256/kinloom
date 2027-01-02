import {
  type AtomicMutationOp,
  type AtomicMutationStore,
  asRevisionId,
  type BatchId,
  type ChangeKind,
  type CommitMutationsResult,
  computeEntityDiff,
  type EntityReadStore,
  type OptimisticConflictError,
  parseEntityPayload,
  type RevisionAuthor,
  type RevisionBatchInput,
  type RevisionId,
  type RevisionRecord,
  type StoredEntityRow,
  type StoredKinshipRow,
} from '@kinloom/core';
import { KinloomHttpError } from '@kinloom/server';
import type { D1Database, D1PreparedStatement } from '../../types.js';
import {
  pushCreateRunStatements,
  pushUpdateRunStatements,
  type RevisionResultEntry,
} from './createRunStatements.js';
import {
  buildInsertMediaUrlReferenceStatements,
  extractMediaUrlReferencesFromOperations,
  MEDIA_URL_REFERENCES_INIT_META_SQL,
} from './mediaUrlReferences.js';
import {
  buildSyncPersonNarrativeLinksStatements,
  PERSON_NARRATIVE_LINKS_INIT_META_SQL,
} from './personNarrativeLinks.js';
import {
  buildSyncPersonPrivacyIndexStatements,
  PERSON_PRIVACY_INDEX_INIT_META_SQL,
} from './personPrivacyIndex.js';
import {
  buildSyncPortraitMediaLinksStatements,
  PORTRAIT_MEDIA_LINKS_INIT_META_SQL,
} from './portraitMediaLinks.js';
import {
  buildSyncReadingSourceLinksStatements,
  isReadingSourceLinkEntityType,
  READING_SOURCE_LINKS_INIT_META_SQL,
} from './readingSourceLinks.js';
import {
  parseDbAuthorNameRow,
  parseDbReturningRevisionIdRow,
  parseDbReturningRevisionPairRow,
} from './rowMappers.js';
import { getD1SchemaCapability, setD1SchemaCapability } from './schemaCapabilities.js';
import {
  buildCommittedRevisionRecord,
  entityCompositeKey,
  isDuplicateRevisionBatchError,
  isInvalidChangeKindCheckError,
  isMissingChangesetSchemaError,
  isMissingMediaUrlReferencesSchemaError,
  isMissingPersonNarrativeLinksSchemaError,
  isMissingPersonPrivacyIndexSchemaError,
  isMissingPortraitMediaLinksSchemaError,
  isMissingReadingSourceLinksSchemaError,
  isSqliteConstraintError,
  prepareD1Statement,
  resolveSlugForOp,
  rowToEntityPayload,
  withTransientD1Retry,
} from './sqlHelpers.js';

function isBulkEligibleEntityUpdateOp(op: AtomicMutationOp): boolean {
  return (
    op.action === 'update' &&
    op.entity_type !== 'kinship_edge' &&
    op.expected_parent_revision_id !== null &&
    op.after_json !== null &&
    op.soft_delete !== true
  );
}

interface CommitAtomicMutationsParams {
  batch_id: BatchId | null;
  author: RevisionAuthor;
  nowIso: string;
  operations: readonly AtomicMutationOp[];
  batchMetadata?: RevisionBatchInput;
}

export class D1AtomicMutationStore implements AtomicMutationStore {
  constructor(
    private readonly db: D1Database,
    private readonly readStore: Pick<EntityReadStore, 'getHeadRevisionId' | 'getEntity'> & {
      getEntitiesBatch: NonNullable<EntityReadStore['getEntitiesBatch']>;
      notifyCommittedMutations?: (
        operations: readonly AtomicMutationOp[],
        headRevisionId: RevisionId
      ) => void;
    }
  ) {}

  async commitAtomicMutations(params: CommitAtomicMutationsParams): Promise<CommitMutationsResult> {
    if (params.operations.length === 0) {
      return {
        kind: 'committed',
        head_revision_id: await this.readStore.getHeadRevisionId(),
        revisions: [],
      };
    }

    const includeChangesetColumns = getD1SchemaCapability(this.db, 'changesetSchema') !== false;
    const includeMediaUrlReferences = getD1SchemaCapability(this.db, 'mediaUrlReferencesTable') !== false;
    const includePortraitMediaLinks = getD1SchemaCapability(this.db, 'portraitMediaLinksTable') !== false;
    const includeReadingSourceLinks = getD1SchemaCapability(this.db, 'readingSourceLinksTable') !== false;
    const includePersonNarrativeLinks = getD1SchemaCapability(this.db, 'personNarrativeLinksTable') !== false;
    const includePersonPrivacyIndex = getD1SchemaCapability(this.db, 'personPrivacyIndexTable') !== false;
    return this.executeCommitBatch(
      params,
      includeChangesetColumns,
      includeMediaUrlReferences,
      includePortraitMediaLinks,
      includeReadingSourceLinks,
      includePersonNarrativeLinks,
      includePersonPrivacyIndex
    );
  }

  private async executeCommitBatch(
    params: CommitAtomicMutationsParams,
    includeChangesetColumns: boolean,
    includeMediaUrlReferences: boolean,
    includePortraitMediaLinks: boolean,
    includeReadingSourceLinks: boolean,
    includePersonNarrativeLinks: boolean,
    includePersonPrivacyIndex: boolean
  ): Promise<CommitMutationsResult> {
    const statements: D1PreparedStatement[] = [];
    const revisionResultEntries: RevisionResultEntry[] = [];
    const mutatedInBatch = new Set<string>();
    const ops = params.operations;
    const defaultChangeKind = params.batchMetadata?.change_kind ?? null;
    const defaultIncludeInDigest = params.batchMetadata?.include_in_digest ?? null;

    const hasPersonEntityOp = ops.some((op) => op.entity_type === 'person');
    const hasTrackedMediaEntityOp =
      hasPersonEntityOp || ops.some((op) => op.entity_type === 'media' || op.entity_type === 'event');
    const hasMediaEntityOp = ops.some((op) => op.entity_type === 'media');
    const hasReadingSourceLinkEntityOp = ops.some((op) => isReadingSourceLinkEntityType(op.entity_type));
    const hasNarrativeEntityOp = ops.some((op) => op.entity_type === 'narrative');

    // Seed backfill watermark before inserting any new person/media/event/narrative rows so fresh archives
    // start with backfill_complete = 1 while pre-populated archives start with 0.
    if (
      includeMediaUrlReferences &&
      hasTrackedMediaEntityOp &&
      getD1SchemaCapability(this.db, 'mediaUrlReferencesMetaSeeded') !== true &&
      getD1SchemaCapability(this.db, 'mediaUrlReferences') !== true
    ) {
      statements.push(prepareD1Statement(this.db, MEDIA_URL_REFERENCES_INIT_META_SQL).bind(params.nowIso));
    }
    if (
      includePortraitMediaLinks &&
      hasMediaEntityOp &&
      getD1SchemaCapability(this.db, 'portraitMediaLinksMetaSeeded') !== true &&
      getD1SchemaCapability(this.db, 'portraitMediaLinks') !== true
    ) {
      statements.push(prepareD1Statement(this.db, PORTRAIT_MEDIA_LINKS_INIT_META_SQL).bind(params.nowIso));
    }
    if (
      includeReadingSourceLinks &&
      hasReadingSourceLinkEntityOp &&
      getD1SchemaCapability(this.db, 'readingSourceLinksMetaSeeded') !== true &&
      getD1SchemaCapability(this.db, 'readingSourceLinks') !== true
    ) {
      statements.push(prepareD1Statement(this.db, READING_SOURCE_LINKS_INIT_META_SQL).bind(params.nowIso));
    }
    if (
      includePersonNarrativeLinks &&
      hasNarrativeEntityOp &&
      getD1SchemaCapability(this.db, 'personNarrativeLinksMetaSeeded') !== true &&
      getD1SchemaCapability(this.db, 'personNarrativeLinks') !== true
    ) {
      statements.push(prepareD1Statement(this.db, PERSON_NARRATIVE_LINKS_INIT_META_SQL).bind(params.nowIso));
    }
    if (
      includePersonPrivacyIndex &&
      hasPersonEntityOp &&
      getD1SchemaCapability(this.db, 'personPrivacyIndexMetaSeeded') !== true &&
      getD1SchemaCapability(this.db, 'personPrivacyIndex') !== true
    ) {
      statements.push(prepareD1Statement(this.db, PERSON_PRIVACY_INDEX_INIT_META_SQL).bind(params.nowIso));
    }

    if (includeChangesetColumns && params.batch_id !== null && params.batchMetadata !== undefined) {
      statements.push(
        prepareD1Statement(
          this.db,
          `INSERT INTO revision_batches (
             batch_id, batch_group_id, change_kind, title, notes,
             include_in_digest, revision_count, author_id, author_name, author_type,
             reverted_at, updated_at, updated_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`
        ).bind(
          params.batch_id,
          params.batchMetadata.batch_group_id ?? null,
          params.batchMetadata.change_kind,
          params.batchMetadata.title,
          params.batchMetadata.notes ?? null,
          params.batchMetadata.include_in_digest ? 1 : 0,
          ops.length,
          params.author.author_id,
          params.author.author_name,
          params.author.author_type,
          params.nowIso
        )
      );
    }

    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i];
      if (!op) {
        continue;
      }
      const key = entityCompositeKey(op.entity_type, op.entity_id);

      if (op.action === 'create') {
        let runEnd = i;
        while (runEnd < ops.length) {
          const runOp = ops[runEnd];
          if (runOp?.action !== 'create') {
            break;
          }
          mutatedInBatch.add(entityCompositeKey(runOp.entity_type, runOp.entity_id));
          runEnd += 1;
        }
        pushCreateRunStatements(this.db, {
          ops: ops.slice(i, runEnd),
          batchId: params.batch_id,
          author: params.author,
          nowIso: params.nowIso,
          statements,
          revisionResultEntries,
          defaultChangeKind,
          defaultIncludeInDigest,
          includeChangesetColumns,
        });
        i = runEnd - 1;
        continue;
      }

      if (isBulkEligibleEntityUpdateOp(op) && !mutatedInBatch.has(key)) {
        const seenInUpdateRun = new Set<string>();
        let runEnd = i;
        while (runEnd < ops.length) {
          const candidate = ops[runEnd];
          if (!candidate || !isBulkEligibleEntityUpdateOp(candidate)) {
            break;
          }
          const candidateKey = entityCompositeKey(candidate.entity_type, candidate.entity_id);
          if (mutatedInBatch.has(candidateKey) || seenInUpdateRun.has(candidateKey)) {
            break;
          }
          seenInUpdateRun.add(candidateKey);
          runEnd += 1;
        }
        if (runEnd - i >= 2) {
          for (const k of seenInUpdateRun) {
            mutatedInBatch.add(k);
          }
          pushUpdateRunStatements(this.db, {
            ops: ops.slice(i, runEnd),
            batchId: params.batch_id,
            author: params.author,
            nowIso: params.nowIso,
            statements,
            revisionResultEntries,
            defaultChangeKind,
            defaultIncludeInDigest,
            includeChangesetColumns,
          });
          i = runEnd - 1;
          continue;
        }
      }

      const alreadyMutatedInBatch = mutatedInBatch.has(key);

      if (op.expected_parent_revision_id === null && !alreadyMutatedInBatch) {
        return this.buildConflictForOp(op, params.nowIso);
      }

      const singleAfterJsonStr = op.after_json !== null ? JSON.stringify(op.after_json) : null;
      const revStmt = this.buildRevisionInsertStatement({
        op,
        batchId: params.batch_id,
        author: params.author,
        nowIso: params.nowIso,
        alreadyMutatedInBatch,
        defaultChangeKind,
        defaultIncludeInDigest,
        includeChangesetColumns,
        preSerializedAfterJson: singleAfterJsonStr,
      });
      revisionResultEntries.push({
        stmtIndex: statements.length,
        kind: 'single',
        ops: [op],
      });
      statements.push(revStmt);

      statements.push(this.buildEntityMutationStatement(op, params.nowIso, singleAfterJsonStr));
      mutatedInBatch.add(key);
    }

    if (includeMediaUrlReferences) {
      const mediaUrlRefs = extractMediaUrlReferencesFromOperations(ops);
      if (mediaUrlRefs.length > 0) {
        statements.push(...buildInsertMediaUrlReferenceStatements(this.db, mediaUrlRefs));
      }
    }
    if (includePortraitMediaLinks && hasMediaEntityOp) {
      statements.push(...buildSyncPortraitMediaLinksStatements(this.db, ops));
    }
    if (includeReadingSourceLinks && hasReadingSourceLinkEntityOp) {
      statements.push(...buildSyncReadingSourceLinksStatements(this.db, ops));
    }
    if (includePersonNarrativeLinks && hasNarrativeEntityOp) {
      statements.push(...buildSyncPersonNarrativeLinksStatements(this.db, ops));
    }
    if (includePersonPrivacyIndex && hasPersonEntityOp) {
      statements.push(...buildSyncPersonPrivacyIndexStatements(this.db, ops, params.nowIso));
    }

    try {
      const results = await withTransientD1Retry(() => this.db.batch(statements));
      const committedRevisions: RevisionRecord[] = [];
      for (const entry of revisionResultEntries) {
        const rawRows = results[entry.stmtIndex]?.results ?? [];
        if (entry.kind === 'create') {
          const revRows = rawRows.map(parseDbReturningRevisionIdRow);
          if (revRows.length !== entry.ops.length) {
            throw new Error(
              `D1 create revision insert returned ${revRows.length} rows for ${entry.ops.length} operations.`
            );
          }
          // RETURNING order is unspecified; AUTOINCREMENT revision_id follows insertion order.
          const sortedIds = revRows.toSorted((a, b) => a.revision_id - b.revision_id);
          for (const [j, sortedId] of sortedIds.entries()) {
            const entryOp = entry.ops[j];
            if (!entryOp) {
              continue;
            }
            committedRevisions.push(
              buildCommittedRevisionRecord({
                revisionId: sortedId.revision_id,
                parentRevisionId: null,
                op: entryOp,
                batchId: params.batch_id,
                author: params.author,
                nowIso: params.nowIso,
                defaultChangeKind,
                defaultIncludeInDigest,
              })
            );
          }
        } else if (entry.kind === 'update') {
          const revRows = rawRows.map(parseDbReturningRevisionPairRow);
          if (revRows.length !== entry.ops.length) {
            throw new Error(
              `D1 update revision insert returned ${revRows.length} rows for ${entry.ops.length} operations.`
            );
          }
          const sortedRows = revRows.toSorted((a, b) => a.revision_id - b.revision_id);
          for (const [j, sortedRow] of sortedRows.entries()) {
            const entryOp = entry.ops[j];
            if (!entryOp) {
              continue;
            }
            committedRevisions.push(
              buildCommittedRevisionRecord({
                revisionId: sortedRow.revision_id,
                parentRevisionId: sortedRow.parent_revision_id,
                op: entryOp,
                batchId: params.batch_id,
                author: params.author,
                nowIso: params.nowIso,
                defaultChangeKind,
                defaultIncludeInDigest,
              })
            );
          }
        } else {
          const firstRow = rawRows[0];
          if (!firstRow) {
            throw new Error('D1 revision insert did not return the inserted revision row.');
          }
          const revRow = parseDbReturningRevisionPairRow(firstRow);
          const singleOp = entry.ops[0];
          if (!singleOp) {
            throw new Error('Missing operation for single revision entry.');
          }
          committedRevisions.push(
            buildCommittedRevisionRecord({
              revisionId: revRow.revision_id,
              parentRevisionId: revRow.parent_revision_id,
              op: singleOp,
              batchId: params.batch_id,
              author: params.author,
              nowIso: params.nowIso,
              defaultChangeKind,
              defaultIncludeInDigest,
            })
          );
        }
      }
      if (committedRevisions.length !== ops.length) {
        throw new Error(
          `D1 batch returned ${committedRevisions.length} revisions for ${ops.length} operations.`
        );
      }
      const lastRevision = committedRevisions[committedRevisions.length - 1];
      if (!lastRevision) {
        throw new Error('D1 batch returned no committed revisions.');
      }
      if (includeChangesetColumns) {
        setD1SchemaCapability(this.db, 'changesetSchema', true);
      }
      if (includeMediaUrlReferences && hasTrackedMediaEntityOp) {
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', true);
        setD1SchemaCapability(this.db, 'mediaUrlReferencesMetaSeeded', true);
      }
      if (includePortraitMediaLinks && hasMediaEntityOp) {
        setD1SchemaCapability(this.db, 'portraitMediaLinksTable', true);
        setD1SchemaCapability(this.db, 'portraitMediaLinksMetaSeeded', true);
      }
      if (includeReadingSourceLinks && hasReadingSourceLinkEntityOp) {
        setD1SchemaCapability(this.db, 'readingSourceLinksTable', true);
        setD1SchemaCapability(this.db, 'readingSourceLinksMetaSeeded', true);
      }
      if (includePersonNarrativeLinks && hasNarrativeEntityOp) {
        setD1SchemaCapability(this.db, 'personNarrativeLinksTable', true);
        setD1SchemaCapability(this.db, 'personNarrativeLinksMetaSeeded', true);
      }
      if (includePersonPrivacyIndex && hasPersonEntityOp) {
        setD1SchemaCapability(this.db, 'personPrivacyIndexTable', true);
        setD1SchemaCapability(this.db, 'personPrivacyIndexMetaSeeded', true);
      }
      const headRevisionId = asRevisionId(lastRevision.revision_id);
      this.readStore.notifyCommittedMutations?.(ops, headRevisionId);
      return {
        kind: 'committed',
        head_revision_id: headRevisionId,
        revisions: committedRevisions,
      };
    } catch (error) {
      if (includeChangesetColumns && isMissingChangesetSchemaError(error)) {
        setD1SchemaCapability(this.db, 'changesetSchema', false);
        return this.executeCommitBatch(
          params,
          false,
          includeMediaUrlReferences,
          includePortraitMediaLinks,
          includeReadingSourceLinks,
          includePersonNarrativeLinks,
          includePersonPrivacyIndex
        );
      }
      if (includeMediaUrlReferences && isMissingMediaUrlReferencesSchemaError(error)) {
        setD1SchemaCapability(this.db, 'mediaUrlReferencesTable', false);
        if (includePersonPrivacyIndex) {
          setD1SchemaCapability(this.db, 'personPrivacyIndexTable', false);
        }
        return this.executeCommitBatch(
          params,
          includeChangesetColumns,
          false,
          includePortraitMediaLinks,
          includeReadingSourceLinks,
          includePersonNarrativeLinks,
          false
        );
      }
      if (includePortraitMediaLinks && isMissingPortraitMediaLinksSchemaError(error)) {
        setD1SchemaCapability(this.db, 'portraitMediaLinksTable', false);
        return this.executeCommitBatch(
          params,
          includeChangesetColumns,
          includeMediaUrlReferences,
          false,
          includeReadingSourceLinks,
          includePersonNarrativeLinks,
          includePersonPrivacyIndex
        );
      }
      if (includeReadingSourceLinks && isMissingReadingSourceLinksSchemaError(error)) {
        setD1SchemaCapability(this.db, 'readingSourceLinksTable', false);
        return this.executeCommitBatch(
          params,
          includeChangesetColumns,
          includeMediaUrlReferences,
          includePortraitMediaLinks,
          false,
          includePersonNarrativeLinks,
          includePersonPrivacyIndex
        );
      }
      if (includePersonNarrativeLinks && isMissingPersonNarrativeLinksSchemaError(error)) {
        setD1SchemaCapability(this.db, 'personNarrativeLinksTable', false);
        return this.executeCommitBatch(
          params,
          includeChangesetColumns,
          includeMediaUrlReferences,
          includePortraitMediaLinks,
          includeReadingSourceLinks,
          false,
          includePersonPrivacyIndex
        );
      }
      if (includePersonPrivacyIndex && isMissingPersonPrivacyIndexSchemaError(error)) {
        setD1SchemaCapability(this.db, 'personPrivacyIndexTable', false);
        return this.executeCommitBatch(
          params,
          includeChangesetColumns,
          includeMediaUrlReferences,
          includePortraitMediaLinks,
          includeReadingSourceLinks,
          includePersonNarrativeLinks,
          false
        );
      }
      if (isDuplicateRevisionBatchError(error)) {
        throw new KinloomHttpError(
          409,
          'DUPLICATE_BATCH_ID',
          `Batch '${params.batch_id ?? ''}' has already been submitted.`
        );
      }
      if (isInvalidChangeKindCheckError(error)) {
        throw new KinloomHttpError(
          400,
          'VALIDATION_ERROR',
          'Invalid change_kind. Expected one of: addition, story, research, fix, chore.'
        );
      }
      if (!isSqliteConstraintError(error)) {
        throw error;
      }
      return this.resolveConstraintConflict(params.operations, params.nowIso, error);
    }
  }

  private buildRevisionInsertStatement(params: {
    op: AtomicMutationOp;
    batchId: BatchId | null;
    author: RevisionAuthor;
    nowIso: string;
    alreadyMutatedInBatch: boolean;
    defaultChangeKind: ChangeKind | null;
    defaultIncludeInDigest: boolean | null;
    includeChangesetColumns: boolean;
    preSerializedAfterJson?: string | null;
  }): D1PreparedStatement {
    const {
      op,
      batchId,
      author,
      nowIso,
      alreadyMutatedInBatch,
      defaultChangeKind,
      defaultIncludeInDigest,
      includeChangesetColumns,
      preSerializedAfterJson,
    } = params;
    const beforeJson = op.before_json !== null ? JSON.stringify(op.before_json) : null;
    const afterJson =
      preSerializedAfterJson !== undefined
        ? preSerializedAfterJson
        : op.after_json !== null
          ? JSON.stringify(op.after_json)
          : null;
    const hasPrimary = op.has_primary_source ? 1 : 0;
    const revertedRevId = op.reverted_revision_id ?? null;
    const changeKind = op.change_kind ?? defaultChangeKind ?? null;
    const resolvedIncludeInDigest = op.include_in_digest ?? defaultIncludeInDigest ?? null;
    const includeInDigestInt = resolvedIncludeInDigest === null ? null : resolvedIncludeInDigest ? 1 : 0;

    const lockWhere = this.buildLockWhereClause(op, alreadyMutatedInBatch);

    if (op.action === 'restore') {
      // Guard restore atomically through the action CHECK constraint so stale or active rows roll back DB.batch().
      if (includeChangesetColumns) {
        return prepareD1Statement(
          this.db,
          `INSERT INTO revisions (
               batch_id, entity_type, entity_id, parent_revision_id, action,
               reverted_revision_id, author_id, author_name, author_type,
               summary, has_primary_source, change_kind, include_in_digest,
               before_json, after_json, created_at
             ) VALUES (
               ?, ?, ?,
               (SELECT current_revision_id FROM ${lockWhere.table} WHERE ${lockWhere.sql}),
               CASE
                 WHEN EXISTS (SELECT 1 FROM ${lockWhere.table} WHERE ${lockWhere.sql}) THEN 'restore'
                 ELSE 'invalid_restore_lock'
               END,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             )
             RETURNING revision_id, parent_revision_id`
        ).bind(
          batchId,
          op.entity_type,
          op.entity_id,
          ...lockWhere.bindings,
          ...lockWhere.bindings,
          revertedRevId,
          author.author_id,
          author.author_name,
          author.author_type,
          op.summary,
          hasPrimary,
          changeKind,
          includeInDigestInt,
          beforeJson,
          afterJson,
          nowIso
        );
      }

      return prepareD1Statement(
        this.db,
        `INSERT INTO revisions (
             batch_id, entity_type, entity_id, parent_revision_id, action,
             reverted_revision_id, author_id, author_name, author_type,
             summary, has_primary_source, before_json, after_json, created_at
           ) VALUES (
             ?, ?, ?,
             (SELECT current_revision_id FROM ${lockWhere.table} WHERE ${lockWhere.sql}),
             CASE
               WHEN EXISTS (SELECT 1 FROM ${lockWhere.table} WHERE ${lockWhere.sql}) THEN 'restore'
               ELSE 'invalid_restore_lock'
             END,
             ?, ?, ?, ?, ?, ?, ?, ?, ?
           )
           RETURNING revision_id, parent_revision_id`
      ).bind(
        batchId,
        op.entity_type,
        op.entity_id,
        ...lockWhere.bindings,
        ...lockWhere.bindings,
        revertedRevId,
        author.author_id,
        author.author_name,
        author.author_type,
        op.summary,
        hasPrimary,
        beforeJson,
        afterJson,
        nowIso
      );
    }

    if (includeChangesetColumns) {
      return prepareD1Statement(
        this.db,
        `INSERT INTO revisions (
             batch_id, entity_type, entity_id, parent_revision_id, action,
             reverted_revision_id, author_id, author_name, author_type,
             summary, has_primary_source, change_kind, include_in_digest,
             before_json, after_json, created_at
           ) VALUES (
             ?, ?, ?,
             (SELECT current_revision_id FROM ${lockWhere.table} WHERE ${lockWhere.sql}),
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           )
           RETURNING revision_id, parent_revision_id`
      ).bind(
        batchId,
        op.entity_type,
        op.entity_id,
        ...lockWhere.bindings,
        op.action,
        revertedRevId,
        author.author_id,
        author.author_name,
        author.author_type,
        op.summary,
        hasPrimary,
        changeKind,
        includeInDigestInt,
        beforeJson,
        afterJson,
        nowIso
      );
    }

    return prepareD1Statement(
      this.db,
      `INSERT INTO revisions (
           batch_id, entity_type, entity_id, parent_revision_id, action,
           reverted_revision_id, author_id, author_name, author_type,
           summary, has_primary_source, before_json, after_json, created_at
         ) VALUES (
           ?, ?, ?,
           (SELECT current_revision_id FROM ${lockWhere.table} WHERE ${lockWhere.sql}),
           ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         )
         RETURNING revision_id, parent_revision_id`
    ).bind(
      batchId,
      op.entity_type,
      op.entity_id,
      ...lockWhere.bindings,
      op.action,
      revertedRevId,
      author.author_id,
      author.author_name,
      author.author_type,
      op.summary,
      hasPrimary,
      beforeJson,
      afterJson,
      nowIso
    );
  }

  private buildLockWhereClause(
    op: AtomicMutationOp,
    alreadyMutatedInBatch: boolean
  ): { table: 'entities' | 'kinship_edges'; sql: string; bindings: unknown[] } {
    const conditions: string[] = [];
    const bindings: unknown[] = [];

    if (op.entity_type === 'kinship_edge') {
      conditions.push('edge_id = ?');
      bindings.push(op.entity_id);
    } else {
      conditions.push('entity_type = ?', 'entity_id = ?');
      bindings.push(op.entity_type, op.entity_id);
    }

    if (op.expected_parent_revision_id !== null) {
      conditions.push('current_revision_id = ?');
      bindings.push(op.expected_parent_revision_id);
    } else if (!alreadyMutatedInBatch) {
      conditions.push('1 = 0');
    }

    if (op.action === 'update' || op.action === 'delete') {
      conditions.push('deleted_at IS NULL');
    } else if (op.action === 'restore') {
      conditions.push('deleted_at IS NOT NULL');
    }

    return {
      table: op.entity_type === 'kinship_edge' ? 'kinship_edges' : 'entities',
      sql: conditions.join(' AND '),
      bindings,
    };
  }

  private buildEntityMutationStatement(
    op: AtomicMutationOp,
    nowIso: string,
    preSerializedAfterJson?: string | null
  ): D1PreparedStatement {
    const isSoftDelete = op.soft_delete === true || op.action === 'delete' || op.after_json === null;
    const deletedAt = isSoftDelete ? nowIso : null;

    if (op.entity_type === 'kinship_edge') {
      if (op.after_json !== null) {
        const edge = parseEntityPayload('kinship_edge', op.after_json);
        return prepareD1Statement(
          this.db,
          `UPDATE kinship_edges
             SET from_person_id = ?, to_person_id = ?, relation = ?, family_xref = ?,
                 current_revision_id = last_insert_rowid(), deleted_at = ?, updated_at = ?
             WHERE edge_id = ?`
        ).bind(edge.from, edge.to, edge.relation, edge.family_xref ?? null, deletedAt, nowIso, op.entity_id);
      }

      return prepareD1Statement(
        this.db,
        `UPDATE kinship_edges
           SET current_revision_id = last_insert_rowid(), deleted_at = ?, updated_at = ?
           WHERE edge_id = ?`
      ).bind(deletedAt, nowIso, op.entity_id);
    }

    const hasPrimary = op.has_primary_source ? 1 : 0;

    if (op.after_json !== null) {
      const afterJsonStr = preSerializedAfterJson ?? JSON.stringify(op.after_json);
      const slugInfo = resolveSlugForOp(op);
      if (slugInfo.updateSlug) {
        return prepareD1Statement(
          this.db,
          `UPDATE entities
             SET slug = ?, data_json = ?, current_revision_id = last_insert_rowid(),
                 has_primary_source = ?, deleted_at = ?, updated_at = ?
             WHERE entity_type = ? AND entity_id = ?`
        ).bind(slugInfo.value, afterJsonStr, hasPrimary, deletedAt, nowIso, op.entity_type, op.entity_id);
      }

      return prepareD1Statement(
        this.db,
        `UPDATE entities
           SET data_json = ?, current_revision_id = last_insert_rowid(),
               has_primary_source = ?, deleted_at = ?, updated_at = ?
           WHERE entity_type = ? AND entity_id = ?`
      ).bind(afterJsonStr, hasPrimary, deletedAt, nowIso, op.entity_type, op.entity_id);
    }

    return prepareD1Statement(
      this.db,
      `UPDATE entities
         SET current_revision_id = last_insert_rowid(),
             has_primary_source = ?, deleted_at = ?, updated_at = ?
         WHERE entity_type = ? AND entity_id = ?`
    ).bind(hasPrimary, deletedAt, nowIso, op.entity_type, op.entity_id);
  }

  private async resolveConstraintConflict(
    operations: readonly AtomicMutationOp[],
    nowIso: string,
    originalError: unknown
  ): Promise<OptimisticConflictError> {
    const existingByKey = await this.readStore.getEntitiesBatch(
      operations.map((op) => ({ entityType: op.entity_type, entityId: op.entity_id }))
    );
    const seenInBatch = new Set<string>();

    for (const op of operations) {
      const key = entityCompositeKey(op.entity_type, op.entity_id);
      const alreadySeen = seenInBatch.has(key);
      const existing = existingByKey.get(key) ?? null;

      if (op.action === 'create') {
        if (existing !== null || alreadySeen) {
          return this.buildConflictFromExisting(op, existing, nowIso);
        }
        seenInBatch.add(key);
        continue;
      }

      if (alreadySeen && op.expected_parent_revision_id === null) {
        continue;
      }

      if (existing === null) {
        return this.buildConflictFromExisting(op, null, nowIso);
      }

      if (
        op.expected_parent_revision_id === null ||
        existing.current_revision_id !== op.expected_parent_revision_id
      ) {
        return this.buildConflictFromExisting(op, existing, nowIso);
      }

      if ((op.action === 'update' || op.action === 'delete') && existing.deleted_at !== null) {
        return this.buildConflictFromExisting(op, existing, nowIso);
      }

      if (op.action === 'restore' && existing.deleted_at === null) {
        return this.buildConflictFromExisting(op, existing, nowIso);
      }

      seenInBatch.add(key);
    }

    const fallbackOp = operations[0];
    if (fallbackOp) {
      const existing = await this.readStore.getEntity(fallbackOp.entity_type, fallbackOp.entity_id);
      return this.buildConflictFromExisting(fallbackOp, existing, nowIso);
    }
    throw originalError;
  }

  private async buildConflictForOp(op: AtomicMutationOp, nowIso: string): Promise<OptimisticConflictError> {
    const existing = await this.readStore.getEntity(op.entity_type, op.entity_id);
    return this.buildConflictFromExisting(op, existing, nowIso);
  }

  private async buildConflictFromExisting(
    op: AtomicMutationOp,
    existing: StoredEntityRow | StoredKinshipRow | null,
    nowIso: string
  ): Promise<OptimisticConflictError> {
    if (existing === null) {
      return {
        kind: 'conflict',
        entity_type: op.entity_type,
        entity_id: op.entity_id,
        expected_parent_revision_id: op.expected_parent_revision_id,
        server_revision_id: asRevisionId(0),
        server_entity: null,
        server_deleted_at: null,
        last_author_name: 'None',
        last_updated_at: nowIso,
        diff: computeEntityDiff(null, op.after_json),
      };
    }

    const lastRevRaw = await withTransientD1Retry(() =>
      prepareD1Statement(
        this.db,
        `SELECT author_name
           FROM revisions
           WHERE entity_type = ? AND entity_id = ?
           ORDER BY revision_id DESC
           LIMIT 1`
      )
        .bind(op.entity_type, op.entity_id)
        .first<unknown>()
    );
    const lastRev = lastRevRaw !== null ? parseDbAuthorNameRow(lastRevRaw) : null;

    const serverEntity = existing.deleted_at === null ? rowToEntityPayload(existing) : null;
    return {
      kind: 'conflict',
      entity_type: op.entity_type,
      entity_id: op.entity_id,
      expected_parent_revision_id: op.expected_parent_revision_id,
      server_revision_id: existing.current_revision_id,
      server_entity: serverEntity,
      server_deleted_at: existing.deleted_at,
      last_author_name: lastRev?.author_name ?? 'Unknown editor',
      last_updated_at: existing.updated_at,
      diff: computeEntityDiff(serverEntity, op.after_json),
    };
  }
}
