import { CliValidationError } from '../../../errors.js';
import { resolveSubcommandAlias } from '../runtime/args.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import { renderRootHelp } from './yearbooks/cliSpecs.js';
import { runCheck, runDirectory, runFulltext, runSearch, runUrls } from './yearbooks/commands.js';

const SUBCOMMAND_ALIASES: Readonly<Record<string, string>> = {
  dir: 'directory',
  index: 'directory',
  ft: 'fulltext',
  validate: 'check',
  url: 'urls',
};

export const runYearbooksCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderRootHelp()) };
    }
    const [rawSubcmd = '', ...rest] = args;
    const subcmd = resolveSubcommandAlias(rawSubcmd, SUBCOMMAND_ALIASES);
    switch (subcmd) {
      case 'directory':
        return await runDirectory(rest, ctx);
      case 'search':
        return await runSearch(rest, ctx);
      case 'fulltext':
        return await runFulltext(rest, ctx);
      case 'check':
        return runCheck(rest, ctx);
      case 'urls':
        return runUrls(rest, ctx);
      default:
        throw new CliValidationError(
          `No such command '${rawSubcmd}'. Run 'kinloom yearbooks --script-help'.`
        );
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx, { ignoreBrokenPipe: true });
  }
};
