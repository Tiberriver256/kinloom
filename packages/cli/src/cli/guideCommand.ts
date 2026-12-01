import { spawnSync } from 'node:child_process';
import { type CliExitCode, CliValidationError, EXIT_OK, EXIT_USAGE } from '../errors.js';
import {
  EMBEDDED_GUIDES,
  type EmbeddedGuide,
  formatGuidesCatalog,
  GUIDE_CATEGORIES,
  type GuideCategory,
  resolveEmbeddedGuide,
  STANDARDS_GUIDES,
} from '../guides/index.js';
import {
  diffLocalGuide,
  ensureEditableLocalGuide,
  exportGuidesToDirectory,
  hasLocalGuideOverride,
  resolveGuideWithLocalOverride,
} from '../guides/localOverrides.js';
import { type CliDispatchContext, safeParseArgs } from './types.js';

const VALID_CATEGORIES = new Set<string>(GUIDE_CATEGORIES.map((c) => c.id));

function parseGuideCategory(raw: string): GuideCategory {
  const normalized = raw.trim().toLowerCase();
  if (!VALID_CATEGORIES.has(normalized)) {
    throw new CliValidationError(
      `Unknown guide category '${raw}'. Expected one of: ${GUIDE_CATEGORIES.map((c) => c.id).join(', ')}.`
    );
  }
  return normalized as GuideCategory;
}

function handleListSubcommand(args: readonly string[], ctx: CliDispatchContext): CliExitCode {
  const { values } = safeParseArgs({
    args,
    allowPositionals: false,
    options: {
      category: { type: 'string' },
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const category = values.category ? parseGuideCategory(values.category) : undefined;
  const overridesDir = values.dir;

  if (values.json) {
    const items = EMBEDDED_GUIDES.filter((g) => !category || g.category === category).map((g) => ({
      id: g.id,
      command: g.command,
      category: g.category,
      summary: g.summary,
      aliases: g.aliases ?? [],
      subguides: g.subguides ? Object.keys(g.subguides) : [],
      editedLocally: hasLocalGuideOverride(g.command, ctx.cwd, overridesDir),
    }));
    ctx.io.stdout(JSON.stringify({ guides: items }, null, 2));
    return EXIT_OK;
  }

  ctx.io.stdout(
    formatGuidesCatalog({
      isEditedLocally: (command) => hasLocalGuideOverride(command, ctx.cwd, overridesDir),
      ...(category !== undefined ? { category } : {}),
    })
  );
  return EXIT_OK;
}

function handleExportSubcommand(args: readonly string[], ctx: CliDispatchContext): CliExitCode {
  const { values, positionals } = safeParseArgs({
    args,
    allowPositionals: true,
    options: {
      standards: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      out: { type: 'string' },
      force: { type: 'boolean', default: false },
      'no-style-config': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const selected: EmbeddedGuide[] = [];
  const seen = new Set<string>();
  const addGuide = (guide: EmbeddedGuide): void => {
    if (!seen.has(guide.id)) {
      seen.add(guide.id);
      selected.push(guide);
    }
  };

  if (values.all) {
    for (const guide of EMBEDDED_GUIDES) {
      addGuide(guide);
    }
  }
  if (values.standards) {
    for (const guide of STANDARDS_GUIDES) {
      addGuide(guide);
    }
  }
  for (const topic of positionals) {
    const resolved = resolveEmbeddedGuide(topic);
    if (!resolved) {
      ctx.io.stderr(`Unknown guide topic '${topic}'. Run \`kinloom guide\` to list all available guides.`);
      return EXIT_USAGE;
    }
    addGuide(resolved.guide);
  }

  if (selected.length === 0) {
    throw new CliValidationError(
      'Specify a guide topic, `--standards`, or `--all`. Example: `kinloom guide export --standards`.'
    );
  }

  const includeStyleConfig = (values.standards || values.all) && !values['no-style-config'];
  const result = exportGuidesToDirectory({
    guides: selected,
    cwd: ctx.cwd,
    ...(values.out !== undefined ? { outDir: values.out } : {}),
    force: values.force,
    includeStyleConfig,
  });

  if (values.json) {
    ctx.io.stdout(JSON.stringify(result, null, 2));
    return EXIT_OK;
  }

  const lines: string[] = [
    `Exported ${result.written.length} file(s) to ${result.outDir} (${result.skipped.length} skipped).`,
  ];
  for (const file of result.written) {
    lines.push(`  wrote:   ${file}`);
  }
  for (const file of result.skipped) {
    lines.push(`  skipped: ${file} (already exists; pass --force to overwrite)`);
  }
  lines.push('');
  lines.push(
    'Edit any exported Markdown file locally. `kinloom guide <topic>` reads your local override first.'
  );
  ctx.io.stdout(lines.join('\n'));
  return EXIT_OK;
}

function handleEditSubcommand(args: readonly string[], ctx: CliDispatchContext): CliExitCode {
  const { values, positionals } = safeParseArgs({
    args,
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      'print-path': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });

  const topic = positionals[0];
  if (positionals.length !== 1 || !topic) {
    throw new CliValidationError('Usage: kinloom guide edit <topic> [--out <dir>] [--print-path]');
  }
  if (!resolveEmbeddedGuide(topic)) {
    ctx.io.stderr(`Unknown guide topic '${topic}'. Run \`kinloom guide\` to list all available guides.`);
    return EXIT_USAGE;
  }

  const ensured = ensureEditableLocalGuide(topic, ctx.cwd, values.out);

  if (values.json) {
    ctx.io.stdout(JSON.stringify(ensured, null, 2));
    return EXIT_OK;
  }
  if (values['print-path']) {
    ctx.io.stdout(ensured.localPath);
    return EXIT_OK;
  }

  const editor = process.env['VISUAL']?.trim() || process.env['EDITOR']?.trim();
  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (editor && isInteractive) {
    const [cmd, ...editorArgs] = editor.split(/\s+/);
    if (cmd) {
      spawnSync(cmd, [...editorArgs, ensured.localPath], { stdio: 'inherit' });
    }
  }

  const action = ensured.created ? 'Created editable guide' : 'Editable guide ready';
  ctx.io.stdout(
    `${action}: ${ensured.localPath}\nRun \`kinloom guide ${topic}\` to read your customized version, or \`kinloom guide diff ${topic}\` to compare against the bundled default.`
  );
  return EXIT_OK;
}

function handleDiffSubcommand(args: readonly string[], ctx: CliDispatchContext): CliExitCode {
  const { values, positionals } = safeParseArgs({
    args,
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });

  const topic = positionals[0];
  if (positionals.length !== 1 || !topic) {
    throw new CliValidationError('Usage: kinloom guide diff <topic> [--dir <path>] [--json]');
  }
  if (!resolveEmbeddedGuide(topic)) {
    ctx.io.stderr(`Unknown guide topic '${topic}'. Run \`kinloom guide\` to list all available guides.`);
    return EXIT_USAGE;
  }

  const diff = diffLocalGuide(topic, ctx.cwd, values.dir);
  if (values.json) {
    ctx.io.stdout(JSON.stringify(diff, null, 2));
    return EXIT_OK;
  }

  if (diff.status === 'missing') {
    ctx.io.stdout(
      `No local override found at ${diff.localPath}.\nRun \`kinloom guide edit ${topic}\` to create an editable copy.`
    );
    return EXIT_OK;
  }
  if (diff.status === 'identical') {
    ctx.io.stdout(`Local override at ${diff.localPath} matches the bundled default (0 changed lines).`);
    return EXIT_OK;
  }

  const lines = [
    `Local override at ${diff.localPath} differs from the bundled default (+${diff.addedLines} / -${diff.removedLines} lines):`,
    ...diff.preview,
  ];
  ctx.io.stdout(lines.join('\n'));
  return EXIT_OK;
}

export function runGuideCommand(rest: readonly string[], ctx: CliDispatchContext): CliExitCode {
  if (rest.length === 0) {
    ctx.io.stdout(
      formatGuidesCatalog({
        isEditedLocally: (command) => hasLocalGuideOverride(command, ctx.cwd),
      })
    );
    return EXIT_OK;
  }

  const first = rest[0];
  if (first === 'list') {
    return handleListSubcommand(rest.slice(1), ctx);
  }
  if (first === 'export' || first === 'init') {
    return handleExportSubcommand(rest.slice(1), ctx);
  }
  if (first === 'edit') {
    return handleEditSubcommand(rest.slice(1), ctx);
  }
  if (first === 'diff') {
    return handleDiffSubcommand(rest.slice(1), ctx);
  }

  const { values, positionals } = safeParseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      builtin: { type: 'boolean', default: false },
      dir: { type: 'string' },
    },
  });

  const topic = positionals[0];
  if (positionals.length !== 1 || !topic) {
    throw new CliValidationError('Usage: kinloom guide [list | export | edit | diff | <topic>] [options]');
  }

  const resolved = resolveGuideWithLocalOverride(topic, ctx.cwd, {
    builtin: values.builtin,
    ...(values.dir !== undefined ? { overridesDir: values.dir } : {}),
  });
  if (!resolved) {
    ctx.io.stderr(`Unknown guide topic '${topic}'. Run \`kinloom guide\` to list all available guides.`);
    return EXIT_USAGE;
  }

  ctx.io.stdout(resolved.content);
  return EXIT_OK;
}
