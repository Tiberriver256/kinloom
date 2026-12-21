import { CliValidationError } from '../../../errors.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitStdout, type RecordCommandOutcome, type RecordHandler } from '../runtime/types.js';
import {
  collectArchiveLexiconHints,
  type NarrativeBatchManifest,
  type NarrativeBatchManifestItem,
  narrativeMarkdownToSpokenScript,
  parseBatchSlice,
  runBatch,
} from './narrativeAudio/batch.js';
import { renderRootHelp } from './narrativeAudio/cliSpecs.js';
import { runCheck, runExtract, runList, runSynth, runTranscribe } from './narrativeAudio/commands.js';
import {
  type AudioQaFileResult,
  type AudioQaSummary,
  type AudioQaThresholds,
  probeAudioFile,
  runQa,
} from './narrativeAudio/qa.js';
import {
  buildScriptNamesMap,
  runScaffold,
  type ScaffoldedNarrativeItem,
  type ScaffoldSummary,
} from './narrativeAudio/scaffold.js';

export {
  applyNames,
  buildChirpNotesChunks,
  buildChirpPronunciations,
  CHIRP_MAX_BYTES,
  CHIRP_MAX_NOTES_PER_CHUNK,
  type ChirpPronunciation,
  CLOUD_TTS_API,
  DEFAULT_BACKEND,
  DEFAULT_LANGUAGE,
  DEFAULT_OPENAI_SPEECH_MODEL,
  DEFAULT_TEXT_MODEL,
  DEFAULT_TTS_MODEL,
  ensureSentenceEnding,
  formatYamlSnippet,
  GEMINI_API_BASE,
  intToWords,
  type NarrativeRecord,
  NOTES_MARKER,
  ordinal,
  resolveChirpVoice,
  speakDates,
  speakNumbers,
  splitScript,
  splitToByteLimit,
  stripWavHeader,
  type WavStripResult,
} from './narrativeAudio/script.js';
export {
  CHIRP_NOTES_WARN_COUNT,
  CHIRP_SENTENCE_ERROR_BYTES,
  CHIRP_SENTENCE_WARN_BYTES,
  findNonEnUsChirpIpaSymbols,
  lintNarrativeScript,
  NON_EN_US_CHIRP_IPA_SYMBOLS,
  type ScriptLintResult,
} from './narrativeAudio/scriptLint.js';
export { loadNarratives } from './narrativeAudio/synthesis.js';
export {
  type AudioQaFileResult,
  type AudioQaSummary,
  type AudioQaThresholds,
  buildScriptNamesMap,
  collectArchiveLexiconHints,
  type NarrativeBatchManifest,
  type NarrativeBatchManifestItem,
  narrativeMarkdownToSpokenScript,
  parseBatchSlice,
  probeAudioFile,
  type ScaffoldedNarrativeItem,
  type ScaffoldSummary,
};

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
