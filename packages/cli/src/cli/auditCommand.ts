import { parsePackageTargetFlags, resolveSinglePackageTarget } from './packageTargetArgs.js';
import {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  EXIT_ERROR,
  EXIT_OK,
  requireStringFlag,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runAudit(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values, positionals } = safeParseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      person: { type: 'string' },
      'person-id': { type: 'string' },
      repo: { type: 'string' },
      package: { type: 'string' },
      'package-dir': { type: 'string' },
      patch: { type: 'string' },
      json: { type: 'boolean', default: false },
      strict: { type: 'boolean', default: false },
      'all-staged': { type: 'boolean', default: false },
      'pending-only': { type: 'boolean', default: false },
    },
  });
  const target = parsePackageTargetFlags(
    {
      positionals,
      person: values.person,
      personId: values['person-id'],
      repo: values.repo,
      package: values.package,
      packageDir: values['package-dir'],
      patch: values.patch,
      allStaged: values['all-staged'],
      pendingOnly: values['pending-only'],
    },
    ctx.cwd
  );

  let batchIds = target.positionalIds;
  let skippedAlreadyIntegrated: string[] | undefined;
  let skippedDrifted: string[] | undefined;
  if (values['all-staged']) {
    const { listStagedAuditPersonIds } = await import('../commands/ops/audit-overlaps.js');
    batchIds = listStagedAuditPersonIds(target.effectiveRepoDir);
    if (!values['pending-only'] && batchIds.length === 0) {
      throw new CliValidationError('No staged packages with patch.json were found under research/people/.');
    }
    if (values['pending-only']) {
      const { classifyStagedPackages } = await import('../commands/ops/integrate-batch.js');
      const classified = await classifyStagedPackages(target.effectiveRepoDir, batchIds);
      batchIds = classified.pending;
      skippedAlreadyIntegrated = classified.alreadyIntegrated;
      skippedDrifted = classified.alreadyIntegratedDrifted;
    }
  }

  const useBatch = values['all-staged'] || batchIds.length > 1;
  if (useBatch && target.packageDir) {
    throw new CliValidationError('`--package` / `--package-dir` applies to a single person audit only.');
  }

  const getExitCode = (res: { ok: boolean; strictOk: boolean }): CliExitCode =>
    (values.strict ? res.strictOk : res.ok) ? EXIT_OK : EXIT_ERROR;

  if (!useBatch) {
    const resolved = resolveSinglePackageTarget(target);
    const personId = requireStringFlag(resolved.personId, '--person');
    const { runAuditCommand } = await import('../commands/ops/audit.js');
    return runMeasuredRenderedCommand(ctx.io, { subcmd: 'audit', personId, getExitCode }, () =>
      runAuditCommand({
        repoDir: target.effectiveRepoDir,
        personId,
        packageDir: resolved.packageDir,
        json: values.json,
        ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
      })
    );
  }

  const { runAuditBatchCommand } = await import('../commands/ops/audit-overlaps.js');
  return runMeasuredRenderedCommand(ctx.io, { subcmd: 'audit', personId: null, getExitCode }, () =>
    runAuditBatchCommand({
      repoDir: target.effectiveRepoDir,
      personIds: batchIds,
      json: values.json,
      pendingOnly: values['pending-only'],
      skippedAlreadyIntegrated,
      skippedDrifted,
      ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
    })
  );
}
