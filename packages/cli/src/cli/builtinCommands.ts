import { buildRecordsCatalogJson, formatRecordsDiscoveryHelp } from '../commands/records/dispatch.js';
import { type CliExitCode, CliValidationError, EXIT_OK } from '../errors.js';
import {
  BUILTIN_CLI_COMMAND_SPECS,
  type BuiltInCliCommandMeta,
  type BuiltInCliCommandName,
  type BuiltInExecutableCommandName,
} from './builtinCatalog.js';
import { runGuideCommand } from './guideCommand.js';
import { type CliDispatchContext, normalizeExitCode } from './types.js';

export type BuiltInCommandHandler = (
  rest: readonly string[],
  ctx: CliDispatchContext
) => Promise<CliExitCode> | CliExitCode;

export interface BuiltInCliCommandDescriptor extends BuiltInCliCommandMeta {
  readonly run?: BuiltInCommandHandler;
}

export async function runRecordsCliCommand(
  rest: readonly string[],
  ctx: CliDispatchContext
): Promise<CliExitCode> {
  if (rest.length === 0 || rest[0] === '--help' || rest[0] === '-h') {
    ctx.io.stdout(formatRecordsDiscoveryHelp());
    return EXIT_OK;
  }
  if (rest.length === 1 && rest[0] === '--json') {
    ctx.io.stdout(JSON.stringify(buildRecordsCatalogJson(), null, 2));
    return EXIT_OK;
  }
  const first = rest[0];
  if (first !== undefined && !first.startsWith('-')) {
    const { runRecordCommand } = await import('../commands/records/dispatch.js');
    const result = await runRecordCommand(first, rest.slice(1), {
      io: ctx.rawIo,
      fetchImpl: ctx.fetchImpl,
      cwd: ctx.cwd,
    });
    return normalizeExitCode(result.exitCode);
  }
  throw new CliValidationError(
    `Unknown option '${first ?? ''}'. Run \`kinloom records --help\` for available commands.`
  );
}

const BUILTIN_COMMAND_HANDLERS: Readonly<Record<BuiltInExecutableCommandName, BuiltInCommandHandler>> = {
  doctor: async (rest, ctx) => (await import('./coreCommands.js')).runDoctor(rest, ctx),
  setup: async (rest, ctx) => (await import('./coreCommands.js')).runSetup(rest, ctx),
  init: async (rest, ctx) => (await import('./coreCommands.js')).runInit(rest, ctx),
  brandkit: async (rest, ctx) => (await import('./coreCommands.js')).runBrandkit(rest, ctx),
  'prerender-static': async (rest, ctx) => (await import('./coreCommands.js')).runPrerenderStatic(rest, ctx),
  'slice-gedcom': async (rest, ctx) => (await import('./coreCommands.js')).runSliceGedcom(rest, ctx),
  seed: async (rest, ctx) => (await import('./coreCommands.js')).runSeed(rest, ctx),
  'submit-batch': async (rest, ctx) => (await import('./coreCommands.js')).runSubmitBatch(rest, ctx),
  'export-yaml': async (rest, ctx) => (await import('./coreCommands.js')).runExportYaml(rest, ctx),
  'upload-media': async (rest, ctx) => (await import('./coreCommands.js')).runUploadMedia(rest, ctx),
  reconcile: async (rest, ctx) => (await import('./coreCommands.js')).runReconcile(rest, ctx),
  context: async (rest, ctx) => (await import('./contextCommand.js')).runContext(rest, ctx),
  query: async (rest, ctx) => (await import('./queryCommand.js')).runQuery(rest, ctx),
  integrate: async (rest, ctx) => (await import('./integrateCommand.js')).runIntegrate(rest, ctx),
  patch: async (rest, ctx) => (await import('./patchCommand.js')).runPatch(rest, ctx),
  audit: async (rest, ctx) => (await import('./auditCommand.js')).runAudit(rest, ctx),
  verify: async (rest, ctx) => (await import('./verifyCommand.js')).runVerify(rest, ctx),
  'verify-live': async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runVerifyLive(rest, ctx),
  media: async (rest, ctx) => (await import('./mediaCommand.js')).runMedia(rest, ctx),
  status: async (rest, ctx) => (await import('./statusCommand.js')).runStatus(rest, ctx),
  sync: async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runSync(rest, ctx),
  migrate: async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runMigrate(rest, ctx),
  'migration-gaps': async (rest, ctx) =>
    (await import('./migrationGapsCommand.js')).runMigrationGaps(rest, ctx),
  dates: async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runDates(rest, ctx),
  pronounce: async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runPronounce(rest, ctx),
  telemetry: async (rest, ctx) => (await import('./liveAndUtilityCommands.js')).runTelemetry(rest, ctx),
  screenshots: async (rest, ctx) => (await import('./screenshotsCommand.js')).runScreenshots(rest, ctx),
  'welcome-guide': async (rest, ctx) =>
    (await import('./welcomeGuideCommand.js')).runWelcomeGuideCli(rest, ctx),
  'style-audit': async (rest, ctx) => (await import('./styleAuditCommand.js')).runStyleAudit(rest, ctx),
  'design-audit': async (rest, ctx) => (await import('./designAuditCommand.js')).runDesignAudit(rest, ctx),
  stories: async (rest, ctx) => (await import('../commands/stories.js')).runStoriesCommand(rest, ctx),
  records: (rest, ctx) => runRecordsCliCommand(rest, ctx),
  guide: (rest, ctx) => runGuideCommand(rest, ctx),
};

function attachBuiltInHandler(spec: (typeof BUILTIN_CLI_COMMAND_SPECS)[number]): BuiltInCliCommandDescriptor {
  if (spec.name === 'help') {
    return spec;
  }
  return {
    ...spec,
    run: BUILTIN_COMMAND_HANDLERS[spec.name],
  };
}

export const BUILTIN_CLI_COMMANDS: readonly BuiltInCliCommandDescriptor[] =
  BUILTIN_CLI_COMMAND_SPECS.map(attachBuiltInHandler);

const BUILTIN_BY_NAME = new Map<string, BuiltInCliCommandDescriptor>(
  BUILTIN_CLI_COMMANDS.map((cmd) => [cmd.name, cmd])
);

export function resolveBuiltInCliCommand(name: string): BuiltInCliCommandDescriptor | undefined {
  return BUILTIN_BY_NAME.get(name.trim());
}

export async function dispatchBuiltInCliCommand(
  command: string,
  rest: readonly string[],
  ctx: CliDispatchContext
): Promise<CliExitCode | undefined> {
  const descriptor = BUILTIN_BY_NAME.get(command);
  if (!descriptor?.run) {
    return undefined;
  }
  return descriptor.run(rest, ctx);
}

export { COMMAND_HELP, CORE_CLI_COMMANDS, ROOT_HELP } from './builtinCatalog.js';
export type { BuiltInCliCommandMeta, BuiltInCliCommandName, BuiltInExecutableCommandName };
