import {
  type CliDispatchContext,
  type CliExitCode,
  requireStringFlag,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runContext(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values, positionals } = safeParseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      person: { type: 'string' },
      repo: { type: 'string' },
      'ancestry-dir': { type: 'string' },
      'include-family': { type: 'boolean', default: false },
      full: { type: 'boolean', default: false },
      audit: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const personId = requireStringFlag(values.person ?? positionals[0], '--person');
  const { runContextCommand } = await import('../commands/ops/context.js');
  return runMeasuredRenderedCommand(
    ctx.io,
    {
      subcmd: values.audit ? 'context --audit' : 'context',
      personId,
      getBytesOut: (res) => res.bytesOut,
    },
    () =>
      runContextCommand({
        repoDir: values.repo ?? ctx.cwd,
        personId,
        ancestryDir: values['ancestry-dir'],
        includeFamily: values['include-family'] || values.full,
        full: values.full,
        audit: values.audit,
        json: values.json,
      })
  );
}
