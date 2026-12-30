import {
  bindSignedIntFlags,
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export function parseOptionalMinKmFlag(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new CliValidationError('Option `--min-km` must be a non-negative finite number.');
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new CliValidationError('Option `--min-km` must be a non-negative finite number.');
  }
  return parsed;
}

export async function runMigrationGaps(
  rest: readonly string[],
  ctx: CliDispatchContext
): Promise<CliExitCode> {
  const { values } = safeParseArgs({
    args: bindSignedIntFlags(rest, ['--min-km']),
    allowPositionals: false,
    options: {
      dir: { type: 'string' },
      repo: { type: 'string' },
      'min-km': { type: 'string' },
      person: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (values.dir !== undefined && values.repo !== undefined) {
    throw new CliValidationError('Pass either `--dir` or `--repo`, not both.');
  }

  const minKm = parseOptionalMinKmFlag(values['min-km']);
  const personId = values.person;
  const { runMigrationGapsCommand } = await import('../commands/ops/migration-gaps.js');
  return runMeasuredRenderedCommand(
    ctx.io,
    {
      subcmd: 'migration-gaps',
      ...(personId !== undefined ? { personId } : {}),
    },
    () =>
      runMigrationGapsCommand({
        dir: values.dir ?? values.repo ?? ctx.cwd,
        minKm,
        personId,
        json: values.json,
      })
  );
}
