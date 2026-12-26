import path from 'node:path';
import type { StyleAuditProfile, StyleAuditResult } from '../commands/ops/shared/styleAuditCore.js';
import { type CliExitCode, CliValidationError, EXIT_ERROR, EXIT_OK } from '../errors.js';
import { type CliDispatchContext, safeParseArgs, writeRenderedOutput } from './types.js';

const VALID_PROFILES = new Set<StyleAuditProfile>(['all', 'docs', 'biography']);

export const STYLE_AUDIT_HELP = `Usage: kinloom style-audit [paths...] [options]
       kinloom style-audit init-vale [options]

Audit Markdown documentation and YAML biography prose against Kinloom's editorial,
technical writing, GPS 3-layer genealogy terminology, and inclusive language rules.

Subcommands:
  init-vale                Scaffold .vale.ini, .vale/styles/Kinloom/*.yml, and Kinloom vocabularies

Arguments:
  paths...                 Optional file or directory paths to scan (defaults to active docs and YAML narratives)

Options:
  --paths <path>           File or directory path to scan (repeatable or comma-separated)
  --profile <mode>         Rule profile: all, docs, or biography (default: all)
  --check-links            Verify relative Markdown links and #heading-anchor targets
  --check-emails           Verify Markdown emails use synthetic domains (example.com, archive.example, etc.)
  --include-quotes         Audit quote-exempt rules (archival dates, inclusive language, terminology) inside verbatim quotes and blockquotes
  --config <path>          Path to custom style-audit JSON config (default: .kinloom/style-audit.json)
  --repo <dir>             Repository root directory (default: current working directory)
  --json                   Emit structured JSON report
  --sarif                  Emit OASIS SARIF 2.1.0 JSON report
  --report-only            Exit 0 even when findings are reported
  -h, --help               Show this help message

init-vale Options:
  --out <dir>              Target directory for Vale configuration files (default: current working directory)
  --force                  Overwrite existing Vale configuration files
  --json                   Emit structured JSON summary
  -h, --help               Show this help message`;

function splitCsvFlags(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  return values
    .flatMap((v) => v.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseProfile(raw: string | undefined): StyleAuditProfile | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (!VALID_PROFILES.has(normalized as StyleAuditProfile)) {
    throw new CliValidationError(`Invalid --profile '${raw}'. Expected one of: all, docs, biography.`);
  }
  return normalized as StyleAuditProfile;
}

export async function runStyleAudit(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  if (rest[0] === '-h' || rest[0] === '--help') {
    writeRenderedOutput(ctx.io, STYLE_AUDIT_HELP);
    return EXIT_OK;
  }

  const [mod, { measureCommand }] = await Promise.all([
    import('../commands/ops/shared/styleAuditCore.js'),
    import('../commands/ops/telemetry.js'),
  ]);

  if (rest[0] === 'init-vale') {
    const subArgs = rest.slice(1);
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        out: { type: 'string' },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });

    if (values.help) {
      writeRenderedOutput(ctx.io, STYLE_AUDIT_HELP);
      return EXIT_OK;
    }

    const targetDir = path.resolve(ctx.cwd, values.out ?? '.');
    const result = await measureCommand(
      {
        subcmd: 'style-audit init-vale',
        extractResultMeta: (res) => ({
          exitCode: EXIT_OK,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      async () => {
        const initRes = mod.initValeConfig(targetDir, { force: values.force });
        const rendered = values.json
          ? JSON.stringify(initRes, null, 2)
          : [
              `Vale configuration initialized in ${initRes.outDir}`,
              `Written (${initRes.written.length}): ${initRes.written.length > 0 ? initRes.written.join(', ') : 'none'}`,
              ...(initRes.skipped.length > 0
                ? [
                    `Skipped (${initRes.skipped.length}, use --force to overwrite): ${initRes.skipped.join(', ')}`,
                  ]
                : []),
            ].join('\n');
        return { initRes, rendered };
      }
    );

    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
  }

  const { values, positionals } = safeParseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      paths: { type: 'string', multiple: true },
      profile: { type: 'string' },
      'check-links': { type: 'boolean', default: false },
      'check-emails': { type: 'boolean', default: false },
      'include-quotes': { type: 'boolean', default: false },
      config: { type: 'string' },
      repo: { type: 'string' },
      json: { type: 'boolean', default: false },
      sarif: { type: 'boolean', default: false },
      'report-only': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    writeRenderedOutput(ctx.io, STYLE_AUDIT_HELP);
    return EXIT_OK;
  }

  if (values.json && values.sarif) {
    throw new CliValidationError('Specify either `--json` or `--sarif`, not both.');
  }

  const profile = parseProfile(values.profile);
  const rootDir = values.repo ? path.resolve(ctx.cwd, values.repo) : ctx.cwd;
  const combinedPaths = [...positionals, ...splitCsvFlags(values.paths)];

  const result = await measureCommand(
    {
      subcmd: 'style-audit',
      extractResultMeta: (res) => ({
        exitCode: res.exitCode,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    async () => {
      let auditRes: StyleAuditResult;
      try {
        auditRes = mod.runStyleAuditEngine({
          rootDir,
          paths: combinedPaths.length > 0 ? combinedPaths : undefined,
          profile,
          checkLinks: values['check-links'],
          checkEmails: values['check-emails'],
          includeQuotes: values['include-quotes'] || undefined,
          configPath: values.config,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        throw new CliValidationError(message);
      }

      const rendered = values.sarif
        ? JSON.stringify(mod.buildStyleAuditSarif(auditRes), null, 2)
        : values.json
          ? JSON.stringify(auditRes, null, 2)
          : mod.formatStyleAuditHuman(auditRes, values['report-only']);

      const exitCode: CliExitCode = auditRes.ok || values['report-only'] ? EXIT_OK : EXIT_ERROR;
      return { auditRes, rendered, exitCode };
    }
  );

  writeRenderedOutput(ctx.io, result.rendered);
  return result.exitCode;
}
