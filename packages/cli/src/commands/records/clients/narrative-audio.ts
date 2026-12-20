import { CliValidationError } from '../../../errors.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import { runBatch } from './narrativeAudio/batch.js';
import { renderRootHelp } from './narrativeAudio/cliSpecs.js';
import { runCheck, runExtract, runList, runSynth, runTranscribe } from './narrativeAudio/commands.js';
import { runQa } from './narrativeAudio/qa.js';
import { runScaffold } from './narrativeAudio/scaffold.js';

export const runNarrativeAudioCommand: RecordHandler = async (args, ctx): Promise<RecordCommandOutcome> => {
  try {
    if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
      return { exitCode: 0, bytesOut: emitStdout(ctx.io, renderRootHelp()) };
    }
    if (args.includes('--all-missing')) {
      const stripped = args.filter(
        (token, idx) => token !== '--all-missing' && !(idx === 0 && token === 'synth')
      );
      return await runBatch(stripped, ctx);
    }
    const [subcmd, ...rest] = args;
    switch (subcmd) {
      case 'list':
        return runList(rest, ctx);
      case 'extract':
        return runExtract(rest, ctx);
      case 'scaffold':
        return runScaffold(rest, ctx);
      case 'check':
        return runCheck(rest, ctx);
      case 'synth':
        return await runSynth(rest, ctx);
      case 'batch':
        return await runBatch(rest, ctx);
      case 'qa':
        return await runQa(rest, ctx);
      case 'transcribe':
        return await runTranscribe(rest, ctx);
      default:
        throw new CliValidationError(`No such command '${subcmd}'. Run 'kinloom narrative-audio --help'.`);
    }
  } catch (err: unknown) {
    return handleRecordCommandError(err, ctx);
  }
};
