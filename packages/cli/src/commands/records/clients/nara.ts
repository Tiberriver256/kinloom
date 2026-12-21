import { CliValidationError } from '../../../errors.js';
import { resolveSubcommandAlias } from '../runtime/args.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import { runAad } from './nara/aad.js';
import { runDownload, runGet, runSearch, runUrl } from './nara/catalogCommands.js';
import { runCensus1950, runCensus1950Image } from './nara/censusCommands.js';
import { renderRootHelp, SUBCOMMAND_ALIASES } from './nara/cliSpecs.js';
import type { NaraBrowserOverrides } from './nara/types.js';

export function createNaraCommand(overrides: NaraBrowserOverrides = {}): RecordHandler {
  return async (args, ctx): Promise<RecordCommandOutcome> => {
    try {
      if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
        return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderRootHelp()) };
      }
      const [rawSubcmd = '', ...rest] = args;
      const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
      switch (subcmd) {
        case 'url':
          return runUrl(rest, ctx);
        case 'search':
          return await runSearch(rest, ctx, overrides);
        case 'get':
          return await runGet(rest, ctx, overrides);
        case 'download':
          return await runDownload(rest, ctx, overrides);
        case 'census1950':
          return await runCensus1950(rest, ctx);
        case 'census1950-image':
          return await runCensus1950Image(rest, ctx);
        case 'aad':
          return await runAad(rest, ctx);
        default:
          throw new CliValidationError(`No such command '${rawSubcmd}'. Run 'kinloom nara --script-help'.`);
      }
    } catch (err: unknown) {
      return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
    }
  };
}

export const runNaraCommand: RecordHandler = createNaraCommand();
