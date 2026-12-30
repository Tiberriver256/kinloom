import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  EXIT_ERROR,
  EXIT_OK,
  runMeasuredRenderedCommand,
  safeParseArgs,
  writeRenderedOutput,
} from './researchOpsHelpers.js';

export function extractRepoFlagFromArgs(args: readonly string[], fallbackCwd: string): string {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === '--repo' && next) {
      return path.resolve(next);
    }
    if (arg?.startsWith('--repo=')) {
      const value = arg.slice('--repo='.length);
      if (value.trim().length > 0) {
        return path.resolve(value);
      }
    }
  }
  return path.resolve(fallbackCwd);
}

export async function runVerify(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const t0 = performance.now();
  const wantsJson = rest.includes('--json');
  let repoDir = extractRepoFlagFromArgs(rest, ctx.cwd);

  try {
    const { values } = safeParseArgs({
      args: rest,
      allowPositionals: false,
      options: {
        repo: { type: 'string' },
        base: { type: 'string' },
        'allow-deletions': { type: 'boolean', default: false },
        'strict-hygiene': { type: 'boolean', default: false },
        'strict-pronunciation': { type: 'boolean', default: false },
        'strict-external-media': { type: 'boolean', default: false },
        'strict-tracked-media': { type: 'boolean', default: false },
        'strict-brandkit': { type: 'boolean', default: false },
        'strict-extension-css': { type: 'boolean', default: false },
        'strict-portrait-media': { type: 'boolean', default: false },
        strict: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    repoDir = path.resolve(values.repo ?? ctx.cwd);
    const { runVerifyCommand } = await import('../commands/ops/verify.js');
    return await runMeasuredRenderedCommand(
      ctx.io,
      {
        subcmd: 'verify',
        getExitCode: (res) => (res.ok ? EXIT_OK : EXIT_ERROR),
      },
      () =>
        runVerifyCommand({
          repoDir: values.repo ?? ctx.cwd,
          ...(values.base !== undefined ? { base: values.base } : {}),
          allowDeletions: values['allow-deletions'],
          strictHygiene: values['strict-hygiene'] || values.strict,
          strictPronunciation: values['strict-pronunciation'] || values.strict,
          strictExternalMedia: values['strict-external-media'] || values.strict,
          strictTrackedMedia: values['strict-tracked-media'] || values.strict,
          strictBrandkit: values['strict-brandkit'] || values.strict,
          strictExtensionCss: values['strict-extension-css'] || values.strict,
          strictPortraitMedia: values['strict-portrait-media'] || values.strict,
          json: values.json,
          ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
        })
    );
  } catch (err: unknown) {
    const [{ buildVerifyErrorReport, formatVerifyErrorText }, { ArchiveLoadError }] = await Promise.all([
      import('../commands/ops/verify/report.js'),
      import('../commands/dataFiles.js'),
    ]);
    const report = buildVerifyErrorReport(err, repoDir, performance.now() - t0);
    if (wantsJson) {
      writeRenderedOutput(ctx.io, `${JSON.stringify(report, null, 2)}\n`);
      return err instanceof CliValidationError ? err.exitCode : EXIT_ERROR;
    }
    if (err instanceof ArchiveLoadError) {
      ctx.io.stderr(formatVerifyErrorText(report));
      return EXIT_ERROR;
    }
    throw err;
  }
}
