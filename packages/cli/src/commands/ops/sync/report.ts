import { SYNC_DEPENDENCY_ORDER, type SyncCommandResult } from './types.js';

export function formatSyncReport(report: Omit<SyncCommandResult, 'rendered'>): string {
  const lines: string[] = [
    `Archive: ${report.baseUrl}`,
    `Mode: ${report.dryRun ? 'DRY RUN (no remote D1/R2 mutations)' : 'LIVE SYNC'}`,
    ...(report.change_kind !== null
      ? [
          `Changeset: [${report.change_kind}] ${report.title ?? ''} (digest=${report.include_in_digest ? 'yes' : 'no'}${report.batch_group_id ? `, group=${report.batch_group_id}` : ''})`,
        ]
      : []),
    `Bindings: D1=${report.dbName}, R2=${report.r2Bucket}`,
    `Remote head before sync: r${report.remoteHeadBefore} (etag=${report.remoteEtagBefore ?? 'none'})`,
    `Entity diff by type (${report.selectedTypes.join(', ')}):`,
  ];

  for (const type of SYNC_DEPENDENCY_ORDER) {
    const c = report.countsByType[type];
    if (!c) {
      continue;
    }
    const parts = [
      `local=${c.local}`,
      `remote=${c.remote}`,
      `create=${c.create}`,
      `update=${c.update}`,
      `delete=${c.delete}`,
      `unchanged=${c.unchanged}`,
    ];
    if (c.skippedLiving > 0) {
      parts.push(`skipped_living=${c.skippedLiving}`);
    }
    const skippedDel = report.skippedDeletesByType[type] ?? 0;
    if (skippedDel > 0) {
      parts.push(`skipped_deletes=${skippedDel}`);
    }
    lines.push(`  - ${type}: ${parts.join(', ')}`);
  }

  lines.push(
    `Planned patches: ${report.totalPatches} (chunk_size=${report.chunkSize}, planned_batches=${report.plannedBatches})`
  );

  if (report.skippedDeletes > 0) {
    const breakdown = SYNC_DEPENDENCY_ORDER.map((type) => {
      const count = report.skippedDeletesByType[type] ?? 0;
      return count > 0 ? `${type}=${count}` : null;
    })
      .filter((entry): entry is string => entry !== null)
      .join(', ');
    lines.push(
      `WARNING: Skipped ${report.skippedDeletes} remote-only entity delete(s)${breakdown ? ` (${breakdown})` : ''} because --allow-deletes was not set. Re-run with --allow-deletes or --delete <type>:<id> to remove stale rows from live D1.`
    );
  }

  if (report.changedSamples.length > 0) {
    lines.push('Sample planned changes:');
    for (const sample of report.changedSamples) {
      const fields = sample.changedFields?.length ? ` [${sample.changedFields.join(', ')}]` : '';
      lines.push(`  - ${sample.action} ${sample.entity_type}:${sample.entity_id}${fields}`);
    }
  }

  if (report.media.checkedRemoteCount > 0 || report.media.plannedUploads.length > 0) {
    const driftSummary =
      report.media.driftedKeys.length > 0
        ? `, missing=${report.media.missingKeys.length}, drifted=${report.media.driftedKeys.length}`
        : '';
    lines.push(
      `Media R2 sync: checked=${report.media.checkedRemoteCount}${driftSummary}, planned_uploads=${report.media.plannedUploads.length}, uploaded=${report.media.uploadedKeys.length}, concurrency=${report.media.concurrency}`
    );
    if (report.media.driftedKeys.length > 0) {
      lines.push(`  Drifted local media queued for R2 overwrite: ${report.media.driftedKeys.join(', ')}`);
    }
  }

  if (report.coAuthor?.enabled) {
    const ca = report.coAuthor;
    const baseLabel = ca.gitRef ? `${ca.baseSource} (${ca.gitRef.slice(0, 8)})` : ca.baseSource;
    lines.push(
      `Co-author 3-way sync: base=${baseLabel}, auto_merged=${ca.autoMergedEntities}, pulled_peer_updates=${ca.pulledUpdates}, retries=${ca.retriesOnConflict}`
    );
    if (ca.writtenLocalFiles.length > 0) {
      lines.push(`  Updated local YAML files: ${ca.writtenLocalFiles.length}`);
    }
  }

  if (report.conflicts && report.conflicts.length > 0) {
    lines.push(`CONFLICTS DETECTED (${report.conflicts.length}) — no remote patches were committed:`);
    for (const conflict of report.conflicts) {
      const paths = conflict.fields.map((f) => f.path).join(', ');
      lines.push(`  - [${conflict.reason}] ${conflict.entity_type}:${conflict.entity_id} (${paths})`);
    }
  }

  if (report.batchesSubmitted.length > 0) {
    lines.push(`Batches submitted: ${report.batchesSubmitted.length}`);
    const last = report.batchesSubmitted[report.batchesSubmitted.length - 1];
    if (last) {
      lines.push(`Last batch: ${last.batch_id} -> r${last.head_revision_id} (${last.etag})`);
    }
  }

  if (report.recompile) {
    lines.push(
      `Recompiled live /api/bundle: HTTP ${report.recompile.httpStatus}, ETag=${report.recompile.etag ?? 'none'}, max_revision_id=${report.recompile.maxRevisionId}`
    );
  }

  if (report.liveVerification) {
    const lv = report.liveVerification;
    lines.push(
      `Live verification [${lv.ok ? 'PASS' : 'FAIL'}]: bundle=HTTP ${lv.bundleStatus ?? 'error'} (rev=${lv.bundleRevision ?? 'none'}, expected=${lv.expectedRevision ?? 'none'}), media=${lv.mediaChecked - lv.mediaFailed}/${lv.mediaChecked} ok`
    );
    for (const failure of lv.failures) {
      lines.push(`  VERIFY FAIL [${failure.target}] ${failure.url}: ${failure.reason}`);
    }
  }

  if (report.cleanup) {
    lines.push(
      `Token cleanup: deleted ${report.cleanup.deletedTokenIds.length} temp token(s), verified ${report.cleanup.remainingTmpCount} remaining; active '${report.cleanup.backupTokenLabel}' count=${report.cleanup.backupCount}`
    );
  }

  return `${lines.join('\n')}\n`;
}
