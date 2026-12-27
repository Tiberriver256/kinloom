import path from 'node:path';
import {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  EXIT_ERROR,
  EXIT_OK,
  parseOptionalStrictIntFlag,
  requireStringFlag,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runMedia(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const sub = rest[0];
  if (sub === 'audit') {
    const subArgs = rest.slice(1);
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        repo: { type: 'string' },
        strict: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    const { runMediaAuditCommand } = await import('../commands/ops/media-audit.js');
    return runMeasuredRenderedCommand(
      ctx.io,
      {
        subcmd: values.strict ? 'media audit --strict' : 'media audit',
        getExitCode: (res) => ((values.strict ? res.strictOk : res.ok) ? EXIT_OK : EXIT_ERROR),
      },
      () =>
        runMediaAuditCommand({
          repoDir: values.repo ?? ctx.cwd,
          strict: values.strict,
          json: values.json,
        })
    );
  }

  if (sub === 'dedupe') {
    const subArgs = rest.slice(1);
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        repo: { type: 'string' },
        prefer: { type: 'string', multiple: true },
        apply: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    const { runMediaDedupeCommand } = await import('../commands/ops/media-dedupe.js');
    return runMeasuredRenderedCommand(
      ctx.io,
      { subcmd: values.apply ? 'media dedupe --apply' : 'media dedupe' },
      () =>
        runMediaDedupeCommand({
          repoDir: values.repo ?? ctx.cwd,
          preferIds: values.prefer,
          apply: values.apply,
          json: values.json,
        })
    );
  }

  if (sub === 'optimize') {
    const subArgs = rest.slice(1);
    const { values, positionals } = safeParseArgs({
      args: subArgs,
      allowPositionals: true,
      options: {
        'out-dir': { type: 'string' },
        'max-dim': { type: 'string' },
        quality: { type: 'string' },
        'dedup-dir': { type: 'string' },
        concurrency: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    const outDirRaw = requireStringFlag(values['out-dir'], '--out-dir');
    const maxDim = parseOptionalStrictIntFlag(values['max-dim'], '--max-dim');
    const quality = parseOptionalStrictIntFlag(values.quality, '--quality');
    const concurrency = parseOptionalStrictIntFlag(values.concurrency, '--concurrency');
    const resolveFromCwd = (raw: string): string => (path.isAbsolute(raw) ? raw : path.resolve(ctx.cwd, raw));

    const { runMediaOptimizeCommand } = await import('../commands/ops/media-optimize.js');
    return runMeasuredRenderedCommand(ctx.io, { subcmd: 'media optimize' }, () =>
      runMediaOptimizeCommand({
        inputs: positionals.map(resolveFromCwd),
        outDir: resolveFromCwd(outDirRaw),
        maxDim,
        quality,
        dedupDir: values['dedup-dir'] ? resolveFromCwd(values['dedup-dir']) : undefined,
        concurrency,
        json: values.json,
      })
    );
  }

  throw new CliValidationError(
    sub
      ? `Unknown media subcommand '${sub}'. Expected \`audit\`, \`dedupe\`, or \`optimize\`.`
      : 'Missing media subcommand. Expected `audit`, `dedupe`, or `optimize` (usage: `kinloom media audit ...`, `kinloom media dedupe ...`, or `kinloom media optimize <input...> --out-dir <dir>`).'
  );
}
