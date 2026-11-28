import path from 'node:path';
import type { DesignAuditTheme, DesignAuditUiState } from '../commands/ops/design-audit/types.js';
import { type CliExitCode, CliValidationError, EXIT_ERROR, EXIT_OK } from '../errors.js';
import { type CliDispatchContext, safeParseArgs, writeRenderedOutput } from './types.js';

const VALID_THEMES = new Set<DesignAuditTheme>(['light', 'dark', 'more-contrast']);
const VALID_STATES = new Set<DesignAuditUiState>([
  'ideal',
  'loading',
  'empty-first',
  'empty-cleared',
  'empty-zero',
  'partial',
  'error',
]);

function splitCsvFlags(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  return values
    .flatMap((v) => v.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseThemes(raw: string | undefined): DesignAuditTheme[] | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = splitCsvFlags([raw]);
  const out: DesignAuditTheme[] = [];
  for (const item of parsed) {
    if (!VALID_THEMES.has(item as DesignAuditTheme)) {
      throw new CliValidationError(`Unknown theme '${item}'. Expected one of: light, dark, more-contrast.`);
    }
    if (!out.includes(item as DesignAuditTheme)) {
      out.push(item as DesignAuditTheme);
    }
  }
  return out;
}

function parseUiStates(raw: string | undefined): DesignAuditUiState[] | undefined {
  if (!raw) {
    return undefined;
  }
  const parsed = splitCsvFlags([raw]);
  const out: DesignAuditUiState[] = [];
  for (const item of parsed) {
    if (!VALID_STATES.has(item as DesignAuditUiState)) {
      throw new CliValidationError(
        `Unknown UI state '${item}'. Expected one of: ideal, loading, empty-first, empty-cleared, empty-zero, partial, error.`
      );
    }
    if (!out.includes(item as DesignAuditUiState)) {
      out.push(item as DesignAuditUiState);
    }
  }
  return out;
}

function parseDesignAuditAuthHeaders(
  rawValues: readonly string[] | undefined
): Record<string, string> | undefined {
  if (!rawValues || rawValues.length === 0) {
    return undefined;
  }
  const headers: Record<string, string> = {};
  for (const raw of rawValues) {
    if (/[\r\n]/.test(raw)) {
      throw new CliValidationError('Option `--auth-header` must not contain CR or LF characters.');
    }
    const colonIdx = raw.indexOf(':');
    if (colonIdx <= 0) {
      throw new CliValidationError('Option `--auth-header` must be formatted as `Header-Name: value`.');
    }
    const name = raw.slice(0, colonIdx).trim();
    const value = raw.slice(colonIdx + 1).trim();
    if (!name || !value || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) {
      throw new CliValidationError('Option `--auth-header` has an invalid HTTP header name or empty value.');
    }
    headers[name] = value;
  }
  return headers;
}

export async function runDesignAudit(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const first = rest[0];
  const isSubcommand = first !== undefined && !first.startsWith('-');
  const subcommand = isSubcommand ? first : 'run';
  const subArgs = isSubcommand ? rest.slice(1) : rest;

  const [mod, { measureCommand }] = await Promise.all([
    import('../commands/ops/design-audit.js'),
    import('../commands/ops/telemetry.js'),
  ]);

  if (subcommand === 'archetypes') {
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        archetype: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
    const rendered = mod.formatArchetypesOutput(values.archetype, values.json);
    writeRenderedOutput(ctx.io, rendered);
    return EXIT_OK;
  }

  if (subcommand === 'standards') {
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        json: { type: 'boolean', default: false },
      },
    });
    const rendered = mod.formatStandardsOutput(values.json);
    writeRenderedOutput(ctx.io, rendered);
    return EXIT_OK;
  }

  if (subcommand === 'init') {
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        out: { type: 'string' },
        url: { type: 'string' },
        archetype: { type: 'string' },
        routes: { type: 'string', multiple: true },
        'auto-routes': { type: 'boolean', default: false },
        'auth-cookie': { type: 'string' },
        'auth-header': { type: 'string', multiple: true },
        'invite-token': { type: 'string' },
        repo: { type: 'string' },
        force: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    const outPath = path.resolve(ctx.cwd, values.out ?? 'design-audit.plan.json');
    const repoRoot = values.repo ? path.resolve(ctx.cwd, values.repo) : ctx.cwd;
    const arch = values.archetype ? mod.resolveDesignAuditArchetype(values.archetype).id : undefined;
    let routes: readonly string[] = splitCsvFlags(values.routes);
    let routeLabels: ReadonlyMap<string, string> | undefined;
    if (values['auto-routes'] && values.url) {
      if (values['auth-cookie']?.trim() && values['invite-token']?.trim()) {
        throw new CliValidationError('Specify either `--auth-cookie` or `--invite-token`, not both.');
      }
      const authHeaders = parseDesignAuditAuthHeaders(values['auth-header']);
      let authCookie = values['auth-cookie'];
      if (values['invite-token'] !== undefined) {
        if (/[\r\n]/.test(values['invite-token']) || !values['invite-token'].trim()) {
          throw new CliValidationError(
            'Option `--invite-token` must be a non-empty string without CR or LF characters.'
          );
        }
        const { redeemEphemeralInviteSession } = await import('../commands/ops/shared/ephemeralAuth.js');
        authCookie = await redeemEphemeralInviteSession({
          baseUrl: values.url,
          inviteToken: values['invite-token'].trim(),
          fetchImpl: ctx.fetchImpl,
        });
      }
      const auto = await mod.discoverDesignAuditAutoRoutes({
        baseUrl: values.url,
        explicitRoutes: routes.length > 0 ? routes : undefined,
        repoRoot,
        authCookie,
        authHeaders,
        fetchImpl: ctx.fetchImpl,
      });
      routes = auto.routes;
      if (auto.extensionRoutes.length > 0) {
        routeLabels = new Map(auto.extensionRoutes.map((entry) => [entry.route, entry.label]));
      }
    }
    const result = mod.initDesignAuditPlan({
      outPath,
      baseUrl: values.url,
      archetype: arch,
      routes: routes.length > 0 ? routes : undefined,
      routeLabels,
      repoRoot,
      force: values.force,
      json: values.json,
    });
    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
  }

  if (subcommand === 'css') {
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        bundle: { type: 'string' },
        repo: { type: 'string' },
        css: { type: 'string', multiple: true },
        tokens: { type: 'string', multiple: true },
        archetype: { type: 'string' },
        'fail-on-error': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    const arch = values.archetype ? mod.resolveDesignAuditArchetype(values.archetype).id : undefined;
    const res = mod.auditTokensAndCss({
      bundleDir: values.bundle ? path.resolve(ctx.cwd, values.bundle) : undefined,
      repoRoot: values.repo ? path.resolve(ctx.cwd, values.repo) : ctx.cwd,
      archetype: arch,
      cssPaths: splitCsvFlags(values.css),
      tokenPaths: splitCsvFlags(values.tokens),
      writeOutput: Boolean(values.bundle),
    });
    const rendered = values.json
      ? JSON.stringify(res, null, 2)
      : [
          `CSS & DTCG Token Audit (archetype: ${res.archetype})`,
          res.cssStats
            ? `Stats: ${res.cssStats.scannedCssFiles} CSS files, ${res.cssStats.scannedTokenFiles} DTCG files, ${res.cssStats.uniqueColors} unique colors, ${res.cssStats.uniqueFontSizes} unique font sizes, ${res.cssStats.importants} !important`
            : 'Stats: no CSS content scanned',
          `Findings: ${res.findings.length} (${res.findings.filter((f) => f.severity === 'error').length} errors, ${res.findings.filter((f) => f.severity === 'warning').length} warnings)`,
        ].join('\n');
    writeRenderedOutput(ctx.io, rendered);
    return values['fail-on-error'] && !res.ok ? EXIT_ERROR : EXIT_OK;
  }

  if (subcommand === 'sarif') {
    const { values } = safeParseArgs({
      args: subArgs,
      allowPositionals: false,
      options: {
        bundle: { type: 'string' },
        baseline: { type: 'string' },
        'fail-on-error': { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
    if (!values.bundle) {
      throw new CliValidationError(
        'Missing required option `--bundle <dir>` for `kinloom design-audit sarif`.'
      );
    }
    const summary = mod.emitSarifAndDossier({
      bundleDir: path.resolve(ctx.cwd, values.bundle),
      baselinePath: values.baseline ? path.resolve(ctx.cwd, values.baseline) : undefined,
    });
    const rendered = values.json
      ? JSON.stringify(summary, null, 2)
      : [
          `SARIF 2.1.0 emitted: ${summary.sarifPath}`,
          `Executive Dossier:   ${summary.dossierPath}`,
          `Findings: ${summary.totalFindings} total (${summary.blockingErrors} blocking errors, ${summary.warnings} warnings, ${summary.newBlockingRegressions} new regressions)`,
        ].join('\n');
    writeRenderedOutput(ctx.io, rendered);
    return values['fail-on-error'] && !summary.ok ? EXIT_ERROR : EXIT_OK;
  }

  if (subcommand !== 'run') {
    throw new CliValidationError(
      `Unknown design-audit subcommand '${subcommand}'. Expected one of: run, init, css, sarif, archetypes, standards.`
    );
  }

  const { values } = safeParseArgs({
    args: subArgs,
    allowPositionals: false,
    options: {
      url: { type: 'string' },
      plan: { type: 'string' },
      'out-dir': { type: 'string' },
      repo: { type: 'string' },
      archetype: { type: 'string' },
      routes: { type: 'string', multiple: true },
      themes: { type: 'string' },
      states: { type: 'string' },
      css: { type: 'string', multiple: true },
      tokens: { type: 'string', multiple: true },
      baseline: { type: 'string' },
      'auth-cookie': { type: 'string' },
      'auth-header': { type: 'string', multiple: true },
      'invite-token': { type: 'string' },
      'with-temp-auth': { type: 'boolean', default: false },
      'auto-routes': { type: 'boolean', default: false },
      'static-only': { type: 'boolean', default: false },
      'fail-on-error': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const authModeCount =
    Number(Boolean(values['with-temp-auth'])) +
    Number(Boolean(values['auth-cookie']?.trim())) +
    Number(Boolean(values['invite-token']?.trim()));
  if (authModeCount > 1) {
    throw new CliValidationError(
      'Specify at most one of `--auth-cookie`, `--invite-token`, or `--with-temp-auth`.'
    );
  }

  const arch = values.archetype ? mod.resolveDesignAuditArchetype(values.archetype).id : undefined;
  const routes = splitCsvFlags(values.routes);
  const authHeaders = parseDesignAuditAuthHeaders(values['auth-header']);

  const result = await measureCommand(
    {
      subcmd: 'design-audit',
      extractResultMeta: (res) => ({
        exitCode: res.ok ? EXIT_OK : EXIT_ERROR,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
      mod.runDesignAuditCommand({
        url: values.url,
        planPath: values.plan ? path.resolve(ctx.cwd, values.plan) : undefined,
        outDir: values['out-dir'] ? path.resolve(ctx.cwd, values['out-dir']) : undefined,
        repoRoot: values.repo ? path.resolve(ctx.cwd, values.repo) : ctx.cwd,
        archetype: arch,
        routes: routes.length > 0 ? routes : undefined,
        autoRoutes: values['auto-routes'],
        themes: parseThemes(values.themes),
        states: parseUiStates(values.states),
        cssPaths: splitCsvFlags(values.css),
        tokenPaths: splitCsvFlags(values.tokens),
        baselinePath: values.baseline ? path.resolve(ctx.cwd, values.baseline) : undefined,
        withTempAuth: values['with-temp-auth'],
        authCookie: values['auth-cookie'],
        inviteToken: values['invite-token'],
        authHeaders,
        fetchImpl: ctx.fetchImpl,
        execWrangler: ctx.execWrangler,
        staticOnly: values['static-only'],
        failOnError: values['fail-on-error'],
        json: values.json,
      })
  );

  writeRenderedOutput(ctx.io, result.rendered);
  return result.ok ? EXIT_OK : EXIT_ERROR;
}
