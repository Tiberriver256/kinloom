import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { type CliExitCode, CliValidationError, EXIT_ERROR, EXIT_OK } from '../errors.js';
import { parsePackageTargetFlags, resolveSinglePackageTarget } from './packageTargetArgs.js';
import { type CliDispatchContext, requireStringFlag, safeParseArgs, writeRenderedOutput } from './types.js';

function bindSignedStatusLimit(args: readonly string[]): string[] {
  const bound: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const next = args[index + 1];
    if (arg === '--limit' && next !== undefined && /^-?\d+$/.test(next)) {
      bound.push(`--limit=${next}`);
      index += 1;
      continue;
    }
    bound.push(arg);
  }
  return bound;
}

function parseStatusLimit(value: string | undefined): number {
  if (value === undefined) {
    return 8;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliValidationError('Option `--limit` must be an integer greater than or equal to 0.');
  }
  return Number.parseInt(trimmed, 10);
}

function parseStatusFilter(value: string | undefined): 'pending' | 'staged' | 'done_live' | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed === 'pending' || trimmed === 'staged' || trimmed === 'done_live') {
    return trimmed;
  }
  throw new CliValidationError('Option `--filter` must be `pending`, `staged`, or `done_live`.');
}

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
  const [{ runContextCommand }, { measureCommand }] = await Promise.all([
    import('../commands/ops/context.js'),
    import('../commands/ops/telemetry.js'),
  ]);
  const result = await measureCommand(
    {
      subcmd: values.audit ? 'context --audit' : 'context',
      personId,
      extractResultMeta: (res) => ({
        personId,
        exitCode: EXIT_OK,
        bytesOut: res.bytesOut,
      }),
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
  writeRenderedOutput(ctx.io, result.rendered);
  return EXIT_OK;
}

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

  if (!useBatch) {
    const resolved = resolveSinglePackageTarget(target);
    if (!resolved.personId) {
      throw new CliValidationError(
        'Missing target person_id. Pass `<person_id>`, `--person <person_id>`, `--package <dir>`, or `--all-staged` (example: `kinloom integrate <person_id> --dry-run`).'
      );
    }
    const personId = resolved.personId;
    const [{ runIntegrateCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/shared/integrateEngine/execute.js'),
      import('../commands/ops/telemetry.js'),
    ]);
    const result = await measureCommand(
      {
        subcmd: values['dry-run'] ? 'integrate --dry-run' : 'integrate',
        personId,
        extractResultMeta: (res) => ({
          personId,
          exitCode: EXIT_OK,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
        runIntegrateCommand({
          repoDir: values.repo ?? ctx.cwd,
          personId,
          packageDir: resolved.packageDir,
          dryRun: values['dry-run'],
          json: values.json,
        })
    );
    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
  }

  const [{ runIntegrateBatchCommand }, { measureCommand }] = await Promise.all([
    import('../commands/ops/integrate-batch.js'),
    import('../commands/ops/telemetry.js'),
  ]);
  const result = await measureCommand(
    {
      subcmd: values['dry-run'] ? 'integrate --dry-run' : 'integrate',
      personId: null,
      extractResultMeta: (res) => ({
        personId: null,
        exitCode: EXIT_OK,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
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
  writeRenderedOutput(ctx.io, result.rendered);
  return EXIT_OK;
}

export async function runAudit(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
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
      json: { type: 'boolean', default: false },
      strict: { type: 'boolean', default: false },
      'all-staged': { type: 'boolean', default: false },
      'pending-only': { type: 'boolean', default: false },
    },
  });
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
    },
    ctx.cwd
  );

  const [auditMod, batchMod, integrateBatchMod, { measureCommand }] = await Promise.all([
    import('../commands/ops/audit.js'),
    import('../commands/ops/audit-overlaps.js'),
    import('../commands/ops/integrate-batch.js'),
    import('../commands/ops/telemetry.js'),
  ]);
  const { runAuditCommand } = auditMod;
  const { runAuditBatchCommand, listStagedAuditPersonIds } = batchMod;
  const { classifyStagedPackages } = integrateBatchMod;

  let batchIds = values['all-staged']
    ? listStagedAuditPersonIds(target.effectiveRepoDir)
    : target.positionalIds;
  let skippedAlreadyIntegrated: string[] | undefined;
  let skippedDrifted: string[] | undefined;
  if (values['all-staged'] && !values['pending-only'] && batchIds.length === 0) {
    throw new CliValidationError('No staged packages with patch.json were found under research/people/.');
  }
  if (values['all-staged'] && values['pending-only']) {
    const classified = await classifyStagedPackages(target.effectiveRepoDir, batchIds);
    batchIds = classified.pending;
    skippedAlreadyIntegrated = classified.alreadyIntegrated;
    skippedDrifted = classified.alreadyIntegratedDrifted;
  }

  const useBatch = values['all-staged'] || batchIds.length > 1;
  if (useBatch && target.packageDir) {
    throw new CliValidationError('`--package` / `--package-dir` applies to a single person audit only.');
  }

  if (!useBatch) {
    const resolved = resolveSinglePackageTarget(target);
    const personId = requireStringFlag(resolved.personId, '--person');
    const result = await measureCommand(
      {
        subcmd: 'audit',
        personId,
        extractResultMeta: (res) => ({
          personId,
          exitCode: (values.strict ? res.strictOk : res.ok) ? EXIT_OK : EXIT_ERROR,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
        runAuditCommand({
          repoDir: target.effectiveRepoDir,
          personId,
          packageDir: resolved.packageDir,
          json: values.json,
          ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
        })
    );
    writeRenderedOutput(ctx.io, result.rendered);
    return (values.strict ? result.strictOk : result.ok) ? EXIT_OK : EXIT_ERROR;
  }

  const result = await measureCommand(
    {
      subcmd: 'audit',
      personId: null,
      extractResultMeta: (res) => ({
        personId: null,
        exitCode: (values.strict ? res.strictOk : res.ok) ? EXIT_OK : EXIT_ERROR,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
      runAuditBatchCommand({
        repoDir: target.effectiveRepoDir,
        personIds: batchIds,
        json: values.json,
        pendingOnly: values['pending-only'],
        skippedAlreadyIntegrated,
        skippedDrifted,
        ...(ctx.plugins ? { plugins: ctx.plugins } : {}),
      })
  );
  writeRenderedOutput(ctx.io, result.rendered);
  return (values.strict ? result.strictOk : result.ok) ? EXIT_OK : EXIT_ERROR;
}

function parseOptionalStrictIntFlag(
  value: string | undefined,
  flagName: '--max-dim' | '--quality' | '--concurrency'
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new CliValidationError(`Option \`${flagName}\` must be an integer.`);
  }
  return Number.parseInt(trimmed, 10);
}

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
    const [{ runMediaAuditCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/media-audit.js'),
      import('../commands/ops/telemetry.js'),
    ]);
    const result = await measureCommand(
      {
        subcmd: values.strict ? 'media audit --strict' : 'media audit',
        extractResultMeta: (res) => ({
          exitCode: (values.strict ? res.strictOk : res.ok) ? EXIT_OK : EXIT_ERROR,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
        runMediaAuditCommand({
          repoDir: values.repo ?? ctx.cwd,
          strict: values.strict,
          json: values.json,
        })
    );
    writeRenderedOutput(ctx.io, result.rendered);
    return (values.strict ? result.strictOk : result.ok) ? EXIT_OK : EXIT_ERROR;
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
    const [{ runMediaDedupeCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/media-dedupe.js'),
      import('../commands/ops/telemetry.js'),
    ]);
    const result = await measureCommand(
      {
        subcmd: values.apply ? 'media dedupe --apply' : 'media dedupe',
        extractResultMeta: (res) => ({
          exitCode: EXIT_OK,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
        runMediaDedupeCommand({
          repoDir: values.repo ?? ctx.cwd,
          preferIds: values.prefer,
          apply: values.apply,
          json: values.json,
        })
    );
    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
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

    const [{ runMediaOptimizeCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/media-optimize.js'),
      import('../commands/ops/telemetry.js'),
    ]);
    const result = await measureCommand(
      {
        subcmd: 'media optimize',
        extractResultMeta: (res) => ({
          exitCode: EXIT_OK,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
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
    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
  }

  throw new CliValidationError(
    sub
      ? `Unknown media subcommand '${sub}'. Expected \`audit\`, \`dedupe\`, or \`optimize\`.`
      : 'Missing media subcommand. Expected `audit`, `dedupe`, or `optimize` (usage: `kinloom media audit ...`, `kinloom media dedupe ...`, or `kinloom media optimize <input...> --out-dir <dir>`).'
  );
}

function extractRepoFlagFromArgs(args: readonly string[], fallbackCwd: string): string {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--repo' && args[i + 1]) {
      return path.resolve(args[i + 1] as string);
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
    const [{ runVerifyCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/verify.js'),
      import('../commands/ops/telemetry.js'),
    ]);
    const result = await measureCommand(
      {
        subcmd: 'verify',
        extractResultMeta: (res) => ({
          exitCode: res.ok ? EXIT_OK : EXIT_ERROR,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      () =>
        runVerifyCommand({
          repoDir: values.repo ?? ctx.cwd,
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
    writeRenderedOutput(ctx.io, result.rendered);
    return result.ok ? EXIT_OK : EXIT_ERROR;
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

export async function runStatus(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values } = safeParseArgs({
    args: bindSignedStatusLimit(rest),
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
  const limit = parseStatusLimit(values.limit);
  const filter = parseStatusFilter(values.filter);
  const [{ parseStatusSort, runStatusCommand }, { measureCommand }] = await Promise.all([
    import('../commands/ops/status.js'),
    import('../commands/ops/telemetry.js'),
  ]);
  const sort = parseStatusSort(values.sort);
  const result = await measureCommand(
    {
      subcmd: 'status',
      extractResultMeta: (res) => ({
        exitCode: EXIT_OK,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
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
  writeRenderedOutput(ctx.io, result.rendered);
  return EXIT_OK;
}

function bindSignedQueryArgs(args: readonly string[]): string[] {
  const bound: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const next = args[index + 1];
    if ((arg === '--depth' || arg === '--limit') && next !== undefined && /^-?\d+$/.test(next)) {
      bound.push(`${arg}=${next}`);
      index += 1;
      continue;
    }
    bound.push(arg);
  }
  return bound;
}

function parseQueryNonNegativeInt(
  value: string | undefined,
  flagName: '--depth' | '--limit'
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliValidationError(`Option \`${flagName}\` must be a non-negative integer.`);
  }
  return Number.parseInt(trimmed, 10);
}

export async function runQuery(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values, positionals } = safeParseArgs({
    args: bindSignedQueryArgs(rest),
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      grep: { type: 'string' },
      'ignore-case': { type: 'boolean', short: 'i', default: false },
      files: { type: 'string' },
      limit: { type: 'string' },
      deceased: { type: 'boolean', default: false },
      living: { type: 'boolean', default: false },
      'include-living': { type: 'boolean' },
      'exclude-living': { type: 'boolean', default: false },
      'descendants-of': { type: 'string' },
      'ancestors-of': { type: 'string' },
      depth: { type: 'string' },
      match: { type: 'string' },
      kind: { type: 'string' },
      missing: { type: 'string' },
      person: { type: 'string' },
      fields: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  if (positionals.length > 1) {
    throw new CliValidationError(
      `Unexpected positional arguments: ${positionals.slice(1).join(', ')}. Expected at most one query target.`
    );
  }

  const rawTarget = positionals[0];

  if (values.grep !== undefined) {
    if (
      values.deceased ||
      values.living ||
      values['descendants-of'] !== undefined ||
      values['ancestors-of'] !== undefined ||
      values.depth !== undefined ||
      values.match !== undefined ||
      values.kind !== undefined ||
      values.missing !== undefined ||
      values.person !== undefined ||
      values.fields !== undefined
    ) {
      throw new CliValidationError(
        'Entity query options (`--deceased`, `--living`, `--descendants-of`, `--ancestors-of`, `--depth`, `--match`, `--kind`, `--missing`, `--person`, `--fields`) cannot be combined with `--grep`.'
      );
    }

    const [{ parseQueryGrepFilesCsv, runQueryGrepCommand }, { measureCommand }] = await Promise.all([
      import('../commands/ops/query/grep.js'),
      import('../commands/ops/telemetry.js'),
    ]);

    const limit = parseQueryNonNegativeInt(values.limit, '--limit');
    let files = parseQueryGrepFilesCsv(values.files);

    if (rawTarget !== undefined) {
      const { parseQueryTarget } = await import('../commands/ops/query.js');
      const target = parseQueryTarget(rawTarget);
      if (target === 'schema') {
        throw new CliValidationError('Cannot combine `kinloom query schema` with `--grep`.');
      }
      if (files !== undefined) {
        throw new CliValidationError(
          `Cannot combine positional target \`${target}\` with \`--files\` when using \`--grep\`.`
        );
      }
      files = [`data/${target}.yaml`];
    }

    const grepPattern = values.grep;
    const result = await measureCommand(
      {
        subcmd: 'query --grep',
        extractResultMeta: (res) => ({
          exitCode: EXIT_OK,
          bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
        }),
      },
      async () =>
        runQueryGrepCommand({
          repoDir: values.repo ?? ctx.cwd,
          pattern: grepPattern,
          ignoreCase: values['ignore-case'],
          files,
          limit,
          json: values.json,
        })
    );
    writeRenderedOutput(ctx.io, result.rendered);
    return EXIT_OK;
  }

  if (values['ignore-case'] || values.files !== undefined || values.limit !== undefined) {
    throw new CliValidationError(
      'Options `-i`/`--ignore-case`, `--files`, and `--limit` are only supported with `--grep`.'
    );
  }

  const [{ parseQueryFieldsCsv, parseQueryTarget, runQueryCommand }, { measureCommand }] = await Promise.all([
    import('../commands/ops/query.js'),
    import('../commands/ops/telemetry.js'),
  ]);
  const target = parseQueryTarget(rawTarget);
  const depth = parseQueryNonNegativeInt(values.depth, '--depth');
  const fields = parseQueryFieldsCsv(values.fields);
  const result = await measureCommand(
    {
      subcmd: `query ${target}`,
      extractResultMeta: (res) => ({
        exitCode: EXIT_OK,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
      runQueryCommand({
        target,
        repoDir: values.repo ?? ctx.cwd,
        deceased: values.deceased,
        living: values.living,
        includeLiving: values['exclude-living'] ? false : values['include-living'],
        descendantsOf: values['descendants-of'],
        ancestorsOf: values['ancestors-of'],
        depth,
        match: values.match,
        kind: values.kind,
        missing: values.missing,
        person: values.person,
        fields,
        json: values.json,
      })
  );
  writeRenderedOutput(ctx.io, result.rendered);
  return EXIT_OK;
}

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
  const readStdin =
    ctx.stdin === undefined
      ? undefined
      : typeof ctx.stdin === 'string'
        ? () => ctx.stdin as string
        : ctx.stdin;

  const [{ runPatchCommand }, { measureCommand }] = await Promise.all([
    import('../commands/ops/patch.js'),
    import('../commands/ops/telemetry.js'),
  ]);

  const result = await measureCommand(
    {
      subcmd: values['dry-run'] ? 'patch --dry-run' : 'patch',
      extractResultMeta: (res) => ({
        exitCode: EXIT_OK,
        bytesOut: Buffer.byteLength(res.rendered, 'utf8'),
      }),
    },
    () =>
      runPatchCommand({
        repoDir: values.repo ?? ctx.cwd,
        patchFile,
        ...(readStdin !== undefined ? { readStdin } : {}),
        dryRun: values['dry-run'],
        allowLiving: values['allow-living'],
        json: values.json,
      })
  );
  writeRenderedOutput(ctx.io, result.rendered);
  return EXIT_OK;
}
