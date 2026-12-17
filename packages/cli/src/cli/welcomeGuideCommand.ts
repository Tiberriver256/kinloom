import path from 'node:path';
import { type CliExitCode, EXIT_ERROR, EXIT_OK } from '../errors.js';
import {
  type CliDispatchContext,
  parseOptionalPositiveInt,
  safeParseArgs,
  writeRenderedOutput,
} from './types.js';

export const WELCOME_GUIDE_HELP = `Usage: kinloom welcome-guide [options]

Generate and verify a self-contained, offline-shareable Family Welcome Guide
(single-file HTML and printable PDF) with live annotated screenshots.

Options:
  --repo <dir>         Archive repository directory (default: .)
  --dist <dir>         Built SPA dist directory (default: <repo>/dist)
  --out <dir>          Output directory (default: dist-welcome-guide)
  --person <slug>      Deceased ancestor slug to showcase in Step 4 (rejects living people)
  --site-url <url>     Display archive URL printed in the guide header
  --steward <name>     Steward contact name printed in the help footer
  --keep-screenshots   Also save individual annotated step PNGs under <out>/screenshots/
  --no-books           Skip the Family Book screen in Step 5
  --timeout-ms <ms>    Per-step Playwright wait timeout in milliseconds (default: 15000)
  --check              Verify every step, control, console log, and privacy guard (fail non-zero on drift)
  --json               Output structured JSON report
  -h, --help           Show this help message`;

export async function runWelcomeGuideCli(
  rest: readonly string[],
  ctx: CliDispatchContext
): Promise<CliExitCode> {
  const { values } = safeParseArgs({
    args: rest,
    allowPositionals: false,
    options: {
      repo: { type: 'string' },
      dist: { type: 'string' },
      out: { type: 'string' },
      person: { type: 'string' },
      'site-url': { type: 'string' },
      steward: { type: 'string' },
      'keep-screenshots': { type: 'boolean', default: false },
      'no-books': { type: 'boolean', default: false },
      'timeout-ms': { type: 'string' },
      check: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const repoDir = values.repo ? path.resolve(ctx.cwd, values.repo) : ctx.cwd;
  const distDir = values.dist ? path.resolve(ctx.cwd, values.dist) : undefined;
  const outDir = values.out ? path.resolve(ctx.cwd, values.out) : path.resolve(ctx.cwd, 'dist-welcome-guide');
  const timeoutMs = parseOptionalPositiveInt(values['timeout-ms'], '--timeout-ms');

  const { runWelcomeGuideCommand } = await import('../commands/welcomeGuide/welcomeGuideCommand.js');
  const result = await runWelcomeGuideCommand({
    repoDir,
    distDir,
    outDir,
    personSlug: values.person,
    siteUrl: values['site-url'],
    steward: values.steward,
    keepScreenshots: values['keep-screenshots'],
    includeBooks: !values['no-books'],
    check: values.check,
    timeoutMs,
    browserFactory: ctx.welcomeGuideBrowserFactory,
  });

  if (values.json) {
    ctx.io.stdout(JSON.stringify(result.report, null, 2));
  } else {
    writeRenderedOutput(ctx.io, result.rendered);
  }
  return result.ok ? EXIT_OK : EXIT_ERROR;
}
