import { parsePackageTargetFlags, resolveSinglePackageTarget } from './packageTargetArgs.js';
import {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runIntegrate(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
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
      'all-staged': { type: 'boolean', default: false },
      'pending-only': { type: 'boolean', default: false },
      'mark-integrated': { type: 'boolean', default: false },
      'reconcile-receipts': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const markIntegrated = Boolean(values['mark-integrated'] || values['reconcile-receipts']);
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
      markIntegrated,
    },
    ctx.cwd
  );

  const useBatch = Boolean(values['all-staged']) || target.positionalIds.length > 1;
  if (useBatch && target.packageDir) {
    throw new CliValidationError('`--package` / `--package-dir` applies to a single person integrate only.');
  }

  const subcmd = values['dry-run'] ? 'integrate --dry-run' : 'integrate';
  if (!useBatch) {
    const resolved = resolveSinglePackageTarget(target);
    if (!resolved.personId) {
      throw new CliValidationError(
        'Missing target person_id. Pass `<person_id>`, `--person <person_id>`, `--package <dir>`, or `--all-staged` (example: `kinloom integrate <person_id> --dry-run`).'
      );
    }
    const personId = resolved.personId;
    const { runIntegrateCommand } = await import('../commands/ops/shared/integrateEngine/execute.js');
    return runMeasuredRenderedCommand(ctx.io, { subcmd, personId }, () =>
      runIntegrateCommand({
        repoDir: values.repo ?? ctx.cwd,
        personId,
        packageDir: resolved.packageDir,
        dryRun: values['dry-run'],
        json: values.json,
      })
    );
  }

  const { runIntegrateBatchCommand } = await import('../commands/ops/integrate-batch.js');
  return runMeasuredRenderedCommand(ctx.io, { subcmd, personId: null }, () =>
    runIntegrateBatchCommand({
      repoDir: values.repo ?? ctx.cwd,
      personIds: values['all-staged'] ? undefined : target.positionalIds,
      allStaged: values['all-staged'],
      pendingOnly: values['pending-only'],
      markIntegrated,
      dryRun: values['dry-run'],
      json: values.json,
    })
  );
}
