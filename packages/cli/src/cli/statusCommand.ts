import {
  bindSignedIntFlags,
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  parseOptionalNonNegativeIntFlag,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export function parseStatusFilter(value: string | undefined): 'pending' | 'staged' | 'done_live' | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === 'pending' || trimmed === 'staged' || trimmed === 'done_live') {
    return trimmed;
  }
  throw new CliValidationError('Option `--filter` must be `pending`, `staged`, or `done_live`.');
}

export async function runStatus(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values } = safeParseArgs({
    args: bindSignedIntFlags(rest, ['--limit']),
    allowPositionals: false,
    options: {
      repo: { type: 'string' },
      limit: { type: 'string' },
      filter: { type: 'string' },
      sort: { type: 'string' },
      'end-of-line': { type: 'boolean', default: false },
      'missing-biography': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const limit =
    parseOptionalNonNegativeIntFlag(
      values.limit,
      '--limit',
      'Option `--limit` must be an integer greater than or equal to 0.'
    ) ?? 8;
  const filter = parseStatusFilter(values.filter);
  const { parseStatusSort, runStatusCommand } = await import('../commands/ops/status.js');
  const sort = parseStatusSort(values.sort);
  return runMeasuredRenderedCommand(ctx.io, { subcmd: 'status' }, () =>
    runStatusCommand({
      repoDir: values.repo ?? ctx.cwd,
      json: values.json,
      limit,
      filter,
      sort,
      endOfLine: values['end-of-line'],
      missingBiography: values['missing-biography'],
    })
  );
}
