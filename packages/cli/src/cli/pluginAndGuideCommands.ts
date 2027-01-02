import { resolveRecordCommand } from '../commands/records/registry.js';
import { type CliExitCode, EXIT_ERROR, EXIT_OK, EXIT_USAGE } from '../errors.js';
import type { CliIo } from '../io.js';
import type {
  DiscoverSiteCliPluginsResult,
  KinloomCliPlugin,
  KinloomCliPluginContext,
  ResolvedPluginCommands,
} from '../pluginTypes.js';
import { getCliPackageVersion, parseVersionInvocation } from '../version.js';
import { COMMAND_HELP, ROOT_HELP } from './builtinCatalog.js';
import { BOOK_PUBLISH_HELP } from './helpConstants.js';
import { type CliDispatchContext, normalizeExitCode } from './types.js';

export { COMMAND_HELP, getCliPackageVersion, ROOT_HELP };

export function tryHandleVersionInvocation(argv: readonly string[], io: CliIo): CliExitCode | undefined {
  const parsed = parseVersionInvocation(argv);
  if (!parsed.matched) {
    return undefined;
  }
  if (!parsed.ok) {
    io.stderr(
      `Unknown option '${parsed.invalidArg}' for --version. Run \`kinloom --version [--json]\` or \`kinloom --help\`.`
    );
    return EXIT_USAGE;
  }

  const version = getCliPackageVersion();
  if (parsed.asJson) {
    io.stdout(JSON.stringify({ version }));
  } else {
    io.stdout(version);
  }
  return EXIT_OK;
}

export interface LoadedSitePlugins {
  discovered: DiscoverSiteCliPluginsResult;
  merged: ResolvedPluginCommands;
}

export async function loadSitePlugins(
  cwd: string,
  io: CliIo,
  explicitPlugins?: readonly KinloomCliPlugin[]
): Promise<LoadedSitePlugins> {
  const { discoverSiteCliPlugins, resolvePluginCommands } = await import('../plugins.js');
  const discovered = await discoverSiteCliPlugins(cwd);
  const merged = resolvePluginCommands([...discovered.plugins, ...(explicitPlugins ?? [])]);
  for (const warning of discovered.warnings) {
    io.stderr(`Warning: ${warning}`);
  }
  return { discovered, merged };
}

export async function tryHandleHelpInvocation(
  argv: readonly string[],
  io: CliIo,
  mergedPlugins: ResolvedPluginCommands
): Promise<CliExitCode | undefined> {
  if (argv.length > 0 && argv[0] !== '-h' && argv[0] !== '--help' && argv[0] !== 'help') {
    return undefined;
  }

  const sub = argv[0] === 'help' ? argv[1] : undefined;
  if (!sub) {
    const { formatPluginCommandsHelp } = await import('../plugins.js');
    const pluginHelp = formatPluginCommandsHelp(mergedPlugins.plugins);
    io.stdout(pluginHelp ? `${ROOT_HELP}\n\n${pluginHelp}` : ROOT_HELP);
    return EXIT_OK;
  }
  if (COMMAND_HELP[sub]) {
    io.stdout(COMMAND_HELP[sub]);
    return EXIT_OK;
  }
  const recordSpec = resolveRecordCommand(sub);
  if (recordSpec) {
    const { renderRecordCommandHelp } = await import('../commands/records/help.js');
    io.stdout(renderRecordCommandHelp(recordSpec));
    return EXIT_OK;
  }
  const pluginCmd = mergedPlugins.commands.get(sub);
  if (pluginCmd) {
    io.stdout(pluginCmd.help);
    return EXIT_OK;
  }
  io.stderr(`Unknown command '${sub}'. Run \`kinloom --help\` for available commands.`);
  return EXIT_USAGE;
}

export async function tryDispatchRecordCommand(
  command: string,
  rest: readonly string[],
  ctx: CliDispatchContext
): Promise<CliExitCode | undefined> {
  if (command === 'records' && rest.length > 0 && rest[0] !== undefined && !rest[0].startsWith('-')) {
    try {
      const { runRecordCommand } = await import('../commands/records/dispatch.js');
      const result = await runRecordCommand('records', rest, {
        io: ctx.rawIo,
        fetchImpl: ctx.fetchImpl,
        cwd: ctx.cwd,
      });
      return normalizeExitCode(result.exitCode);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.io.stderr(`Error: ${message}`);
      return EXIT_ERROR;
    }
  }

  const recordSpec = resolveRecordCommand(command);
  if (!recordSpec) {
    return undefined;
  }
  try {
    const { runRecordCommand } = await import('../commands/records/dispatch.js');
    const result = await runRecordCommand(recordSpec.command, rest, {
      io: ctx.rawIo,
      fetchImpl: ctx.fetchImpl,
      cwd: ctx.cwd,
    });
    return normalizeExitCode(result.exitCode);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.io.stderr(`Error: ${message}`);
    return EXIT_ERROR;
  }
}

export async function tryHandleCommandHelpOrGuideFlag(
  command: string,
  rest: readonly string[],
  io: CliIo,
  mergedPlugins: ResolvedPluginCommands
): Promise<CliExitCode | undefined> {
  if (rest.includes('--guide')) {
    const { renderEmbeddedGuide, resolveEmbeddedGuide } = await import('../guides/index.js');
    const resolvedGuide = resolveEmbeddedGuide(command);
    if (resolvedGuide) {
      io.stdout(renderEmbeddedGuide(command));
      return EXIT_OK;
    }
    const help = COMMAND_HELP[command] ?? mergedPlugins.commands.get(command)?.help;
    if (help) {
      io.stdout(help);
      return EXIT_OK;
    }
    io.stderr(`No embedded guide found for '${command}'. Run \`kinloom guide\` to list available topics.`);
    return EXIT_USAGE;
  }

  if (rest.includes('-h') || rest.includes('--help')) {
    const help =
      COMMAND_HELP[command] ??
      mergedPlugins.commands.get(command)?.help ??
      (command === 'book' && rest[0] === 'publish' ? BOOK_PUBLISH_HELP : undefined);
    if (!help) {
      io.stderr(`Unknown command '${command}'. Run \`kinloom --help\` for available commands.`);
      return EXIT_USAGE;
    }
    io.stdout(help);
    return EXIT_OK;
  }

  return undefined;
}

export async function dispatchPluginOrUnknownCommand(
  command: string,
  rest: readonly string[],
  ctx: CliDispatchContext,
  loadedPlugins: LoadedSitePlugins
): Promise<CliExitCode> {
  const pluginCmd = loadedPlugins.merged.commands.get(command);
  if (pluginCmd) {
    const pluginCtx: KinloomCliPluginContext = {
      cwd: ctx.cwd,
      io: ctx.io,
      fetchImpl: ctx.fetchImpl,
      siteConfig: loadedPlugins.discovered.siteConfig,
    };
    return normalizeExitCode(await pluginCmd.run(rest, pluginCtx));
  }
  if (command === 'book' && rest[0] === 'publish') {
    const { runBookPublishSubcommand } = await import('../plugins/bookPublishingPublish.js');
    const pluginCtx: KinloomCliPluginContext = {
      cwd: ctx.cwd,
      io: ctx.io,
      fetchImpl: ctx.fetchImpl,
      siteConfig: loadedPlugins.discovered.siteConfig,
    };
    return normalizeExitCode(await runBookPublishSubcommand(rest.slice(1), pluginCtx));
  }
  ctx.io.stderr(`Unknown command '${command}'. Run \`kinloom --help\` for available commands.`);
  return EXIT_USAGE;
}
