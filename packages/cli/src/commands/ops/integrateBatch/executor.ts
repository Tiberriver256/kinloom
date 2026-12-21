import path from 'node:path';
import { CliValidationError } from '../../../errors.js';
import { loadLocalArchiveRepoSync } from '../../dataFiles.js';
import { compileAndAuditMergedArchive } from '../shared/bundlePrivacy.js';
import {
  type PreparedIntegrateSingle,
  prepareIntegrateSingle,
  serializeIntegrateYamlFile,
} from '../shared/integrateEngine/execute.js';
import { stagePlannedScans } from '../shared/integrateEngine/media.js';
import { writeFileAtomic } from '../shared/integrateEngine/primitives.js';
import {
  buildIntegrationReceiptForPackage,
  writeIntegrationReceipt,
} from '../shared/integrateEngine/receipts.js';
import {
  INTEGRATE_YAML_FILES,
  type IntegrateCommandResult,
  type IntegrateExecutionOverlay,
  type IntegrateYamlFileName,
} from '../shared/integrateEngine/types.js';
import { captureBatchSnapshot, restoreBatchSnapshot } from './snapshot.js';
import type { IntegrateBatchItemResult } from './types.js';

export interface BatchExecutionOutput {
  results: IntegrateBatchItemResult[];
  wouldWriteSet: Set<string>;
  writtenSet: Set<string>;
}

export async function executeBatchTargets(
  repoDir: string,
  targetIds: readonly string[],
  dryRun: boolean
): Promise<BatchExecutionOutput> {
  const results: IntegrateBatchItemResult[] = [];
  const wouldWriteSet = new Set<string>();
  const writtenSet = new Set<string>();

  if (targetIds.length === 0) {
    return { results, wouldWriteSet, writtenSet };
  }

  let currentRepo = loadLocalArchiveRepoSync(repoDir, {
    requireConfig: true,
    requirePeopleFile: true,
    includeEnrichments: true,
  });
  const siteConfig = currentRepo.siteConfig;
  if (!siteConfig) {
    throw new CliValidationError(`Missing kinloom.config.yaml under ${repoDir}.`);
  }

  const virtualStagedScans = new Map<string, string>();
  const overlay: IntegrateExecutionOverlay = { virtualStagedScans };
  const modifiedYamlFiles = new Set<IntegrateYamlFileName>();
  const preparedPackages: PreparedIntegrateSingle[] = [];

  for (let i = 0; i < targetIds.length; i += 1) {
    const personId = targetIds[i];
    if (personId === undefined) continue;
    try {
      const prepared = prepareIntegrateSingle(
        {
          repoDir,
          personId,
          dryRun,
          json: false,
          preloadedRepo: currentRepo,
          skipValidation: true,
        },
        overlay
      );
      for (const scan of prepared.plannedScans) {
        if (!scan.alreadyIdentical) {
          virtualStagedScans.set(scan.destPath, scan.sha256);
        }
      }
      currentRepo = prepared.updatedRepo;
      for (const file of prepared.wouldWriteFiles) {
        modifiedYamlFiles.add(file);
        wouldWriteSet.add(path.join(prepared.realDataDir, file));
      }
      preparedPackages.push(prepared);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      const message = dryRun
        ? `Batch integrate dry-run failed on '${personId}' (package ${i + 1}/${targetIds.length}): ${detail}`
        : `Batch integrate failed on '${personId}' (package ${i + 1}/${targetIds.length}): ${detail}. Rollback succeeded: 0 YAML file(s) restored, 0 newly staged media file(s) removed.`;
      if (err instanceof CliValidationError) {
        throw new CliValidationError(message, err.issues);
      }
      throw new Error(message, { cause: err });
    }
  }

  let finalValidation: IntegrateCommandResult['validation'];
  try {
    const { privateResult, publicResult, livingLeaks } = compileAndAuditMergedArchive(
      {
        people: currentRepo.people,
        events: currentRepo.events,
        places: currentRepo.places,
        sources: currentRepo.sources,
        kinship: currentRepo.kinship,
        media: currentRepo.media,
        narratives: currentRepo.narratives,
        ...(currentRepo.enrichments.length > 0 ? { enrichments: currentRepo.enrichments } : {}),
        siteConfig,
      },
      { skipBundleRevalidation: true }
    );
    finalValidation = {
      privateCounts: privateResult.bundle.meta.counts,
      publicCounts: publicResult.bundle.meta.counts,
      privateReviewFlags: privateResult.reviewFlags.length,
      publicReviewFlags: publicResult.reviewFlags.length,
      livingLeaks,
    };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    const message = dryRun
      ? `Batch integrate dry-run failed during final compile/privacy audit (${targetIds.length} package(s)): ${detail}`
      : `Batch integrate failed during final compile/privacy audit (${targetIds.length} package(s)): ${detail}. No live YAML, scan, or receipt files were written.`;
    if (err instanceof CliValidationError) {
      throw new CliValidationError(message, err.issues);
    }
    throw new Error(message, { cause: err });
  }

  if (dryRun) {
    for (const prepared of preparedPackages) {
      const stagedScans = stagePlannedScans(prepared.plannedScans, true);
      const single = prepared.buildResult({
        stagedScans,
        writtenYamlFiles: [],
        validation: finalValidation,
      });
      const { rendered: _rendered, ...item } = single;
      results.push(item);
    }
    return { results, wouldWriteSet, writtenSet };
  }

  const snapshot = captureBatchSnapshot(repoDir, targetIds);
  const realDataDir = path.join(repoDir, 'data');
  try {
    for (const file of INTEGRATE_YAML_FILES) {
      if (!modifiedYamlFiles.has(file)) {
        continue;
      }
      const content = serializeIntegrateYamlFile(file, currentRepo);
      const fullPath = path.join(realDataDir, file);
      writeFileAtomic(fullPath, content);
      writtenSet.add(fullPath);
    }

    for (const prepared of preparedPackages) {
      const stagedScans = stagePlannedScans(prepared.plannedScans, false);
      const receipt = buildIntegrationReceiptForPackage(prepared.packageDir, prepared.personId);
      writeIntegrationReceipt(prepared.packageDir, receipt);
      const single = prepared.buildResult({
        stagedScans,
        writtenYamlFiles: prepared.wouldWriteFiles.map((file) => path.join(realDataDir, file)),
        validation: finalValidation,
      });
      const { rendered: _rendered, ...item } = single;
      results.push(item);
    }
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    let rollbackNote: string;
    try {
      const stats = restoreBatchSnapshot(snapshot);
      const mediaNote =
        stats.restoredMediaFiles > 0
          ? `${stats.removedMediaFiles} newly staged media file(s) removed and ${stats.restoredMediaFiles} overwritten media file(s) restored`
          : `${stats.removedMediaFiles} newly staged media file(s) removed`;
      rollbackNote = `Rollback succeeded: ${stats.restoredYamlFiles} YAML file(s) restored, ${mediaNote}.`;
    } catch (rollbackErr: unknown) {
      const rollbackDetail = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
      rollbackNote = `Rollback FAILED: ${rollbackDetail}.`;
    }
    const message = `Batch integrate failed during final flush (${targetIds.length} package(s)): ${detail}. ${rollbackNote}`;
    if (err instanceof CliValidationError) {
      throw new CliValidationError(message, err.issues);
    }
    throw new Error(message, { cause: err });
  }

  return { results, wouldWriteSet, writtenSet };
}
