import {
  bindSignedIntFlags,
  type CliDispatchContext,
  type CliExitCode,
  CliValidationError,
  parseOptionalNonNegativeIntFlag,
  runMeasuredRenderedCommand,
  safeParseArgs,
} from './researchOpsHelpers.js';

export async function runQuery(rest: readonly string[], ctx: CliDispatchContext): Promise<CliExitCode> {
  const { values, positionals } = safeParseArgs({
    args: bindSignedIntFlags(rest, ['--depth', '--limit']),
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

    const { parseQueryGrepFilesCsv, runQueryGrepCommand } = await import('../commands/ops/query/grep.js');
    const limit = parseOptionalNonNegativeIntFlag(values.limit, '--limit');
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
    return runMeasuredRenderedCommand(ctx.io, { subcmd: 'query --grep' }, () =>
      runQueryGrepCommand({
        repoDir: values.repo ?? ctx.cwd,
        pattern: grepPattern,
        ignoreCase: values['ignore-case'],
        files,
        limit,
        json: values.json,
      })
    );
  }

  if (values['ignore-case'] || values.files !== undefined || values.limit !== undefined) {
    throw new CliValidationError(
      'Options `-i`/`--ignore-case`, `--files`, and `--limit` are only supported with `--grep`.'
    );
  }

  const { parseQueryFieldsCsv, parseQueryTarget, runQueryCommand } = await import('../commands/ops/query.js');
  const target = parseQueryTarget(rawTarget);
  const depth = parseOptionalNonNegativeIntFlag(values.depth, '--depth');
  const fields = parseQueryFieldsCsv(values.fields);
  return runMeasuredRenderedCommand(ctx.io, { subcmd: `query ${target}` }, () =>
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
}
