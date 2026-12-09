import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { EntityType, ParsedChangeMetadata } from '@kinloom/core';
import { assertNoSummaryMessageConflict, resolveChangesetMetadataOrThrow } from '../../cli/changesetArgs.js';
import { CliValidationError } from '../../errors.js';
import { withEphemeralD1Auth } from './shared/ephemeralAuth.js';
import {
  detectSyncMediaLayout,
  findMissingRemoteMedia,
  resolveMediaUploadTarget,
  uploadMediaTargets,
} from './sync/media.js';
import {
  applyLocalDeltaUpdatesToArchive,
  refineCleanGitBaseAgainstRemote,
  resolveSyncBase,
  writeSyncBaseFile,
} from './sync/merge.js';
import {
  buildSanitizedLocalEntries,
  computeSyncPlan,
  indexRemoteSnapshot,
  loadLocalArchive,
} from './sync/planner.js';
import {
  fetchRemoteSnapshot,
  isRetryableSyncConflictError,
  purgeCompiledBundleAndRecompile,
  submitPatchChunks,
  verifyLiveEndpoints,
} from './sync/remoteClient.js';
import { formatSyncReport } from './sync/report.js';
import {
  type MediaUploadTarget,
  SYNC_DEPENDENCY_ORDER,
  type SyncCleanupSummary,
  type SyncCoAuthorSummary,
  type SyncCommandOptions,
  type SyncCommandResult,
  type SyncExecutionContext,
  type SyncLiveVerificationSummary,
  type SyncMergeConflict,
  type SyncPlan,
  type SyncRecompileSummary,
  type SyncSubmittedBatch,
} from './sync/types.js';
import {
  DEFAULT_BACKUP_TOKEN_LABEL,
  defaultWranglerExecutor,
  loadWranglerBindings,
  resolveWranglerBin,
  SYNC_TEMP_TOKEN_ID_PREFIX,
  SYNC_TEMP_TOKEN_LABEL,
} from './sync/wrangler.js';

export { SYNC_HELP } from './help.js';
export {
  applyLocalDeltaUpdatesToArchive,
  mergeEntity3Way,
  normalizedEntitiesEqual,
  normalizeSyncEntityForMerge,
  resolveSyncBase,
  SYNC_BASE_RELATIVE_PATH,
  writeSyncBaseFile,
} from './sync/merge.js';
export {
  buildSanitizedLocalEntries,
  computeSyncPlan,
  indexRemoteSnapshot,
  normalizeSyncEntityType,
  parseDeleteTargets,
  parseEntityTypeList,
} from './sync/planner.js';
export { formatSyncReport } from './sync/report.js';
export {
  type RemoteEntityEntry,
  type SanitizedLocalEntry,
  SYNC_DEPENDENCY_ORDER,
  type SyncChangedSample,
  type SyncCleanupSummary,
  type SyncCommandOptions,
  type SyncCommandResult,
  type SyncDeleteTarget,
  type SyncLiveVerificationFailure,
  type SyncLiveVerificationSummary,
  type SyncPlan,
  type SyncRecompileSummary,
  type SyncSubmittedBatch,
  type SyncTypeCounts,
  type WranglerBindings,
  type WranglerExecOptions,
  type WranglerExecutor,
} from './sync/types.js';
export {
  buildTempTokenCleanupSql,
  buildTempTokenInsertSql,
  generateTempToken,
  loadWranglerBindings,
  sqlLiteral,
  stripJsoncCommentsAndTrailingCommas,
} from './sync/wrangler.js';

const DEFAULT_CHUNK_SIZE = 25;
const DEFAULT_UPLOAD_CONCURRENCY = 6;

function generateSyncBatchGroupId(): string {
  const stamp = new Date()
    .toISOString()
    .replaceAll(/[^0-9]/g, '')
    .slice(0, 14);
  return `sync-grp-${stamp}-${randomBytes(4).toString('hex')}`;
}

export async function runSyncCommand(options: SyncCommandOptions = {}): Promise<SyncCommandResult> {
  const repoDir = path.resolve(options.repoDir?.trim() || process.cwd());
  const selectedTypes: EntityType[] =
    options.types && options.types.length > 0
      ? SYNC_DEPENDENCY_ORDER.filter((t) => options.types?.includes(t))
      : [...SYNC_DEPENDENCY_ORDER];
  const concurrency = options.concurrency ?? DEFAULT_UPLOAD_CONCURRENCY;
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const dryRun = Boolean(options.dryRun);
  const verifyLive = Boolean(options.verifyLive);
  const includeLiving = Boolean(options.includeLiving);
  const allowDeletes = Boolean(options.allowDeletes);
  const threeWay = options.threeWay !== false;
  const pullRemoteUpdates = options.pull !== false;
  const maxRetries = options.maxRetries ?? 4;
  const syncMissingMedia = Boolean(options.syncMissingMedia);
  const uploadMediaPaths = options.uploadMediaPaths ?? [];
  const explicitDeletes = options.explicitDeletes ?? [];
  const backupTokenLabel = options.backupTokenLabel?.trim() || DEFAULT_BACKUP_TOKEN_LABEL;

  if (!Number.isInteger(concurrency) || concurrency <= 0) {
    throw new CliValidationError('Option `--concurrency` must be a positive integer.');
  }
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new CliValidationError('Option `--chunk-size` must be a positive integer.');
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new CliValidationError('Option `--max-retries` must be a non-negative integer.');
  }

  // Two-tier changeset validation BEFORE ephemeral D1 auth or any HTTP call:
  // 1) Always validate any supplied changeset flags immediately.
  // 2) When dryRun is false, require -m or --kind + --title.
  // 3) When dryRun is true with no changeset flags, allow read-only diff inspection with change_kind: null.
  assertNoSummaryMessageConflict(options.message, options.summary);
  const hasSuppliedChangesetFlags =
    options.kind !== undefined ||
    options.title !== undefined ||
    options.notes !== undefined ||
    options.message !== undefined ||
    options.summary !== undefined;

  let resolvedChangeset: ParsedChangeMetadata | null = null;
  if (hasSuppliedChangesetFlags || !dryRun) {
    resolvedChangeset = resolveChangesetMetadataOrThrow({
      kind: options.kind,
      title: options.title,
      notes: options.notes,
      message: options.message,
      summary: options.summary,
      noDigest: options.noDigest,
    });
  }

  const batchGroupId = resolvedChangeset !== null ? generateSyncBatchGroupId() : null;

  const bindings = loadWranglerBindings(repoDir, options.siteUrl);
  const wranglerBin = resolveWranglerBin(repoDir, options.wranglerBin);
  const mediaLayout = detectSyncMediaLayout(repoDir);
  const ctx: SyncExecutionContext = {
    repoDir,
    mediaLayout,
    bindings,
    wranglerBin,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    execWrangler: options.execWrangler ?? defaultWranglerExecutor,
    backupTokenLabel,
  };

  const local = await loadLocalArchive(repoDir);
  const sanitizedLocal = buildSanitizedLocalEntries(local);

  const { value: baseReport, cleanup: ephemeralCleanup } = await withEphemeralD1Auth(
    {
      repoDir,
      urlOverride: options.siteUrl,
      wranglerBin,
      execWrangler: ctx.execWrangler,
      agentTokenScopes: ['read_backup', 'write_batch'],
      tokenIdPrefix: SYNC_TEMP_TOKEN_ID_PREFIX,
      tokenLabel: SYNC_TEMP_TOKEN_LABEL,
      createdBy: 'kinloom sync',
      backupTokenLabel,
      verifyBackupBefore: false,
      verifyBackupAfter: true,
    },
    async (auth) => {
      const readToken = auth.agentTokens.read_backup?.rawToken;
      const writeToken = auth.agentTokens.write_batch?.rawToken;
      if (!readToken || !writeToken) {
        throw new Error('Ephemeral D1 auth did not mint required read_backup and write_batch tokens.');
      }

      const mediaUploadTargetsMap = new Map<string, MediaUploadTarget>();
      for (const rawMediaPath of uploadMediaPaths) {
        const target = resolveMediaUploadTarget(repoDir, mediaLayout, rawMediaPath);
        mediaUploadTargetsMap.set(target.r2Key, target);
      }

      // Overlap local sync-base resolution, remote snapshot fetch, and optional remote media audit.
      const [resolvedBaseInitial, remoteSnapInitial, missingRes] = await Promise.all([
        resolveSyncBase({
          repoDir,
          localArchive: local,
          sanitizedLocal,
          enabled: threeWay,
          buildSanitized: buildSanitizedLocalEntries,
        }),
        fetchRemoteSnapshot(ctx, readToken),
        syncMissingMedia
          ? findMissingRemoteMedia(ctx, writeToken, sanitizedLocal.byType.media, {
              siteConfig: local.siteConfig,
              people: sanitizedLocal.byType.person,
              places: sanitizedLocal.byType.place,
              events: sanitizedLocal.byType.event,
              narratives: sanitizedLocal.byType.narrative,
              livingIds: sanitizedLocal.livingIds,
            })
          : Promise.resolve(null),
      ]);
      const remoteByTypeInitial = indexRemoteSnapshot(remoteSnapInitial.snapshot);
      const resolvedBase = await refineCleanGitBaseAgainstRemote({
        repoDir,
        resolvedBase: resolvedBaseInitial,
        localArchive: local,
        sanitizedLocal,
        remoteByType: remoteByTypeInitial,
        selectedTypes,
        buildSanitized: buildSanitizedLocalEntries,
      });
      const baseByType = resolvedBase.byType;

      let checkedRemoteMediaCount = 0;
      let missingRemoteMediaKeys: string[] = [];
      let driftedRemoteMediaKeys: string[] = [];
      if (missingRes) {
        checkedRemoteMediaCount = missingRes.checkedCount;
        missingRemoteMediaKeys = missingRes.missing.map((item) => item.r2Key);
        driftedRemoteMediaKeys = missingRes.drifted.map((item) => item.r2Key);
        for (const item of [...missingRes.missing, ...missingRes.drifted]) {
          mediaUploadTargetsMap.set(item.r2Key, item);
        }
      }
      const mediaUploadTargets = [...mediaUploadTargetsMap.values()];
      let uploadedKeys: string[] = [];

      let remoteSnap = remoteSnapInitial;
      let plan: SyncPlan = computeSyncPlan({
        selectedTypes,
        localByType: sanitizedLocal.byType,
        remoteByType: remoteByTypeInitial,
        baseByType,
        includeLiving,
        allowDeletes,
        explicitDeletes,
      });

      const remoteHeadBefore = remoteSnap.headRevisionId;
      const remoteEtagBefore = remoteSnap.etag;
      const batchesSubmitted: SyncSubmittedBatch[] = [];
      let recompile: SyncRecompileSummary | null = null;
      let liveVerification: SyncLiveVerificationSummary | null = null;
      let retriesOnConflict = 0;
      let writtenLocalFiles: string[] = [];
      let syncBasePath: string | null = null;
      const allPushedPatches: typeof plan.patches = [];

      if (!dryRun && plan.conflicts.length === 0) {
        if (mediaUploadTargets.length > 0) {
          uploadedKeys = await uploadMediaTargets(ctx, mediaUploadTargets, concurrency);
        }

        let attempt = 0;
        while (true) {
          if (plan.conflicts.length > 0) {
            break;
          }
          if (plan.patches.length > 0 && resolvedChangeset !== null && batchGroupId !== null) {
            try {
              const submitted = await submitPatchChunks({
                ctx,
                writeToken,
                batchLabel: local.siteConfig.site.familyName,
                batchGroupId,
                changeKind: resolvedChangeset.change_kind,
                title: resolvedChangeset.title,
                notes: resolvedChangeset.notes,
                includeInDigest: resolvedChangeset.include_in_digest,
                summary: resolvedChangeset.summary,
                patches: plan.patches,
                chunkSize,
              });
              batchesSubmitted.push(...submitted);
              allPushedPatches.push(...plan.patches);
              break;
            } catch (err: unknown) {
              if (baseByType !== null && attempt < maxRetries && isRetryableSyncConflictError(err)) {
                attempt += 1;
                retriesOnConflict += 1;
                remoteSnap = await fetchRemoteSnapshot(ctx, readToken);
                plan = computeSyncPlan({
                  selectedTypes,
                  localByType: sanitizedLocal.byType,
                  remoteByType: indexRemoteSnapshot(remoteSnap.snapshot),
                  baseByType,
                  includeLiving,
                  allowDeletes,
                  explicitDeletes,
                });
                continue;
              }
              throw err;
            }
          }
          break;
        }

        if (plan.conflicts.length === 0) {
          if (batchesSubmitted.length > 0) {
            recompile = await purgeCompiledBundleAndRecompile(ctx, writeToken);
          }

          if (verifyLive) {
            const expectedRevision =
              batchesSubmitted[batchesSubmitted.length - 1]?.head_revision_id ?? remoteSnap.headRevisionId;
            liveVerification = await verifyLiveEndpoints({
              ctx,
              writeToken,
              expectedRevision,
              uploadedKeys,
              concurrency,
            });
          }

          if (baseByType !== null) {
            let postSyncArchive = local;
            if (pullRemoteUpdates && (plan.localUpdatesToPull.length > 0 || allPushedPatches.length > 0)) {
              const deltaResult = applyLocalDeltaUpdatesToArchive({
                repoDir,
                localArchive: local,
                pullUpdates: plan.localUpdatesToPull,
                pushedPatches: allPushedPatches,
              });
              postSyncArchive = deltaResult.updatedArchive;
              writtenLocalFiles = deltaResult.writtenFiles;
            }
            const postSanitized =
              postSyncArchive === local ? sanitizedLocal : buildSanitizedLocalEntries(postSyncArchive);
            const postHeadRev =
              batchesSubmitted[batchesSubmitted.length - 1]?.head_revision_id ?? remoteSnap.headRevisionId;
            syncBasePath = writeSyncBaseFile({
              repoDir,
              headRevisionId: postHeadRev,
              sanitizedByType: postSanitized.byType,
            });
          }
        }
      }

      const coAuthor: SyncCoAuthorSummary = {
        enabled: baseByType !== null,
        baseSource: resolvedBase.source,
        gitRef: resolvedBase.gitRef,
        autoMergedEntities: plan.autoMergedEntities,
        pulledUpdates: plan.localUpdatesToPull.length,
        writtenLocalFiles,
        retriesOnConflict,
        syncBasePath,
      };
      const conflicts: SyncMergeConflict[] = plan.conflicts;

      const report: Omit<SyncCommandResult, 'rendered'> = {
        repoDir,
        baseUrl: bindings.baseUrl,
        dbName: bindings.dbName,
        r2Bucket: bindings.r2Bucket,
        dryRun,
        change_kind: resolvedChangeset?.change_kind ?? null,
        title: resolvedChangeset?.title ?? null,
        notes: resolvedChangeset?.notes ?? null,
        include_in_digest:
          resolvedChangeset !== null ? resolvedChangeset.include_in_digest : options.noDigest ? false : null,
        batch_group_id: batchGroupId,
        selectedTypes,
        remoteHeadBefore,
        remoteEtagBefore,
        countsByType: plan.countsByType,
        skippedDeletes: plan.skippedDeletes,
        skippedDeletesByType: plan.skippedDeletesByType,
        totalPatches: plan.patches.length,
        chunkSize,
        plannedBatches: Math.ceil(plan.patches.length / chunkSize),
        changedSamples: plan.changedSamples,
        filteredOutLivingMedia: sanitizedLocal.filteredOutMediaCount,
        media: {
          checkedRemoteCount: checkedRemoteMediaCount,
          missingKeys: missingRemoteMediaKeys,
          driftedKeys: driftedRemoteMediaKeys,
          plannedUploads: mediaUploadTargets.map((t) => t.r2Key),
          uploadedKeys,
          concurrency,
        },
        batchesSubmitted,
        recompile,
        liveVerification,
        cleanup: null,
        coAuthor,
        conflicts,
      };
      return report;
    }
  );

  const cleanupResult: SyncCleanupSummary = {
    deletedTokenIds: [...ephemeralCleanup.deletedTokenIds],
    remainingTmpCount: ephemeralCleanup.remainingTmpCount,
    backupTokenLabel: ephemeralCleanup.backupTokenLabel,
    backupCount: ephemeralCleanup.backupCountAfter,
  };
  baseReport.cleanup = cleanupResult;

  const rendered = options.json ? `${JSON.stringify(baseReport, null, 2)}\n` : formatSyncReport(baseReport);

  return {
    ...baseReport,
    rendered,
  };
}
