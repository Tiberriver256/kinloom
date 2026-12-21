import { CliValidationError } from '../../../errors.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import { runAstia } from './fiArchives/astia.js';
import { renderRootHelp } from './fiArchives/cliSpecs.js';
import {
  runArchiveInspect,
  runArchivesSearch,
  runEvent,
  runHiski,
  runParishes,
  runUrl,
} from './fiArchives/commands.js';
import { runDigi } from './fiArchives/digi.js';
import { runEmigrants } from './fiArchives/emigrants.js';

export const runFiArchivesCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderRootHelp()) };
    }
    const [subcmd, ...rest] = args;
    switch (subcmd) {
      case 'parishes':
        return await runParishes(rest, ctx);
      case 'hiski':
        return await runHiski(rest, ctx);
      case 'event':
        return await runEvent(rest, ctx);
      case 'archives':
        return await runArchivesSearch(rest, ctx);
      case 'archive':
        return await runArchiveInspect(rest, ctx);
      case 'astia':
        return await runAstia(rest, ctx);
      case 'emigrants':
        return await runEmigrants(rest, ctx);
      case 'digi':
        return await runDigi(rest, ctx);
      case 'url':
        return runUrl(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${subcmd}'. Run 'kinloom fi-archives --script-help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx);
  }
};
