import {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runPatch(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values, positionals } = safeParseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      file: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'allow-living': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 1) {
    throw new CliValidationError(
      'Too many positional arguments. Pass a single `<file-or-stdin>` path (or `-` for stdin).'
    );
  }
  if (values.file !== undefined && positionals[0] !== undefined) {
    throw new CliValidationError(
      'Specify either a positional `<file-or-stdin>` argument or `--file`, not both.'
    );
  }

  const patchFile = values.file ?? positionals[0] ?? '-';
  const stdinInput = ctx.stdin;
  const readStdin =
    stdinInput === undefined ? undefined : typeof stdinInput === 'string' ? () => stdinInput : stdinInput;

  const { runPatchCommand } = await import('../commands/ops/patch.js');
  return runMeasuredRenderedCommand(ctx.io, { subcmd: values['dry-run'] ? 'patch --dry-run' : 'patch' }, () =>
    runPatchCommand({
      repoDir: values.repo ?? ctx.cwd,
      patchFile,
      ...(readStdin !== undefined ? { readStdin } : {}),
      dryRun: values['dry-run'],
      allowLiving: values['allow-living'],
      json: values.json,
    })
  );
}
