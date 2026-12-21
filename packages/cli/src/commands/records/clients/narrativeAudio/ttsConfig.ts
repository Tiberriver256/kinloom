import { CliValidationError } from '../../../../errors.js';
import {
  DEFAULT_OPENAI_SPEECH_MODEL,
  loadVoiceCloneReference,
  normalizeSpeechEndpointUrl,
  type PhonemeMode,
  parsePhonemeMode,
  type VoiceCloneReference,
} from '../../../ops/shared/audio/index.js';
import {
  getNumberOption,
  getStringOption,
  type OptionSpec,
  type ParsedCommandArgs,
} from '../../runtime/args.js';
import { resolveUserPathFromContext } from '../../runtime/primitives.js';
import { type RecordCommandContext, RecordRuntimeError } from '../../runtime/types.js';
import { synthesizeWithOpenAiSpeech } from './openaiSynthesis.js';
import {
  DEFAULT_BACKEND,
  DEFAULT_LANGUAGE,
  DEFAULT_TTS_MODEL,
  type NamesHintMap,
  type SynthChunk,
  type TtsBackend,
} from './script.js';
import {
  encodePcmToMp3,
  findExecutableOnPath,
  type SynthesisOutcome,
  synthesizeWithChirp,
  synthesizeWithGemini,
} from './synthesis.js';

export const NARRATIVE_TTS_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'backend',
    kind: 'string',
    flags: ['--backend'],
    metavar: 'chirp3-hd|gemini|openai-speech',
    help: 'TTS backend: chirp3-hd, gemini, or openai-speech (defaults to openai-speech when --endpoint is set, otherwise chirp3-hd).',
  },
  {
    key: 'endpoint',
    kind: 'string',
    flags: ['--endpoint'],
    metavar: 'URL',
    help: 'Base URL for --backend openai-speech (or KINLOOM_TTS_ENDPOINT / NARRATIVE_AUDIO_ENDPOINT).',
  },
  {
    key: 'apiKey',
    kind: 'string',
    flags: ['--api-key'],
    metavar: 'SECRET',
    help: 'Optional Bearer API key for --backend openai-speech (or OPENAI_SPEECH_API_KEY).',
  },
  {
    key: 'model',
    kind: 'string',
    flags: ['--model'],
    default: DEFAULT_TTS_MODEL,
    metavar: 'MODEL',
    help: `TTS model (default: ${DEFAULT_OPENAI_SPEECH_MODEL} for openai-speech, ${DEFAULT_TTS_MODEL} for gemini).`,
  },
  {
    key: 'voice',
    kind: 'string',
    flags: ['--voice'],
    default: 'Charon',
    metavar: 'VOICE',
    help: 'Story voice (default: Charon).',
  },
  {
    key: 'notesVoice',
    kind: 'string',
    flags: ['--notes-voice'],
    default: 'Kore',
    metavar: 'VOICE',
    help: "Editor's notes voice (default: Kore).",
  },
  {
    key: 'phonemeMode',
    kind: 'string',
    flags: ['--phoneme-mode'],
    metavar: 'ipa|arpabet|plain',
    help: 'Phoneme formatting for pronunciation hints: ipa, arpabet, or plain (default: ipa for openai-speech).',
  },
  {
    key: 'storyRefAudio',
    kind: 'string',
    flags: ['--story-ref-audio'],
    metavar: 'PATH',
    help: 'Reference audio clip for story voice cloning (openai-speech).',
  },
  {
    key: 'storyRefText',
    kind: 'string',
    flags: ['--story-ref-text'],
    metavar: 'TEXT',
    help: 'Transcript of --story-ref-audio.',
  },
  {
    key: 'notesRefAudio',
    kind: 'string',
    flags: ['--notes-ref-audio'],
    metavar: 'PATH',
    help: "Reference audio clip for editor's notes voice cloning (openai-speech).",
  },
  {
    key: 'notesRefText',
    kind: 'string',
    flags: ['--notes-ref-text'],
    metavar: 'TEXT',
    help: 'Transcript of --notes-ref-audio.',
  },
  {
    key: 'sectionPause',
    kind: 'number',
    flags: ['--section-pause'],
    default: 0.8,
    min: 0,
    metavar: 'SECONDS',
    help: 'Silence between story sections in seconds (default: 0.8).',
  },
  {
    key: 'notesPause',
    kind: 'number',
    flags: ['--notes-pause'],
    default: 2.0,
    min: 0,
    metavar: 'SECONDS',
    help: "Silence before Editor's notes in seconds (default: 2.0).",
  },
  {
    key: 'bitrate',
    kind: 'string',
    flags: ['--bitrate'],
    default: '96k',
    metavar: 'RATE',
    help: 'MP3 bitrate passed to ffmpeg (default: 96k).',
  },
  {
    key: 'languageCode',
    kind: 'string',
    flags: ['--language-code'],
    metavar: 'BCP47',
    help: 'BCP-47 language code for chirp3-hd voices (default: en-US).',
  },
  {
    key: 'gcpProject',
    kind: 'string',
    flags: ['--gcp-project'],
    metavar: 'PROJECT',
    help: 'GCP project ID for chirp3-hd billing quota header.',
  },
  {
    key: 'keyFile',
    kind: 'string',
    flags: ['--key-file'],
    metavar: 'PATH',
    help: 'File containing the API key.',
  },
];

export interface ResolvedNarrativeTtsConfig {
  readonly backend: TtsBackend;
  readonly endpointRaw: string;
  readonly apiKey?: string | undefined;
  readonly model: string;
  readonly voice: string;
  readonly notesVoice: string;
  readonly phonemeMode?: PhonemeMode | undefined;
  readonly storyRefAudio?: string | undefined;
  readonly storyRefText?: string | undefined;
  readonly notesRefAudio?: string | undefined;
  readonly notesRefText?: string | undefined;
  readonly sectionPause: number;
  readonly notesPause: number;
  readonly bitrate: string;
  readonly languageCode: string;
  readonly gcpProject?: string | undefined;
  readonly keyFile?: string | undefined;
}

export interface NarrativeSynthesisRuntime {
  readonly endpointUrl: string;
  readonly storyRef?: VoiceCloneReference | undefined;
  readonly notesRef?: VoiceCloneReference | undefined;
}

export function resolveNarrativeTtsConfig(
  parsed: ParsedCommandArgs,
  env: NodeJS.ProcessEnv
): ResolvedNarrativeTtsConfig {
  const endpointRaw = (
    getStringOption(parsed, 'endpoint') ??
    env['KINLOOM_TTS_ENDPOINT'] ??
    env['NARRATIVE_AUDIO_ENDPOINT'] ??
    ''
  ).trim();

  const rawBackend = (
    getStringOption(parsed, 'backend') ??
    env['NARRATIVE_AUDIO_BACKEND'] ??
    (endpointRaw ? 'openai-speech' : DEFAULT_BACKEND)
  )
    .trim()
    .toLowerCase();
  if (rawBackend !== 'chirp3-hd' && rawBackend !== 'gemini' && rawBackend !== 'openai-speech') {
    throw new CliValidationError(
      `Invalid --backend '${rawBackend}': choose from chirp3-hd, gemini, openai-speech.`
    );
  }
  const backend: TtsBackend = rawBackend;

  const model = parsed.provided.has('model')
    ? (getStringOption(parsed, 'model') ?? DEFAULT_TTS_MODEL)
    : backend === 'openai-speech'
      ? DEFAULT_OPENAI_SPEECH_MODEL
      : DEFAULT_TTS_MODEL;

  const rawPhonemeMode = getStringOption(parsed, 'phonemeMode');
  const phonemeMode: PhonemeMode | undefined =
    rawPhonemeMode !== undefined
      ? parsePhonemeMode(rawPhonemeMode)
      : backend === 'openai-speech'
        ? 'ipa'
        : undefined;

  const languageCode = (
    getStringOption(parsed, 'languageCode') ??
    env['NARRATIVE_AUDIO_LANGUAGE'] ??
    DEFAULT_LANGUAGE
  ).trim();

  return {
    backend,
    endpointRaw,
    apiKey: getStringOption(parsed, 'apiKey') ?? env['OPENAI_SPEECH_API_KEY'],
    model,
    voice: getStringOption(parsed, 'voice') ?? 'Charon',
    notesVoice: getStringOption(parsed, 'notesVoice') ?? 'Kore',
    phonemeMode,
    storyRefAudio: getStringOption(parsed, 'storyRefAudio'),
    storyRefText: getStringOption(parsed, 'storyRefText'),
    notesRefAudio: getStringOption(parsed, 'notesRefAudio'),
    notesRefText: getStringOption(parsed, 'notesRefText'),
    sectionPause: getNumberOption(parsed, 'sectionPause') ?? 0.8,
    notesPause: getNumberOption(parsed, 'notesPause') ?? 2.0,
    bitrate: getStringOption(parsed, 'bitrate') ?? '96k',
    languageCode,
    gcpProject: getStringOption(parsed, 'gcpProject'),
    keyFile: getStringOption(parsed, 'keyFile'),
  };
}

export function validateVoiceCloneRefPairs(
  config: Pick<
    ResolvedNarrativeTtsConfig,
    'storyRefAudio' | 'storyRefText' | 'notesRefAudio' | 'notesRefText'
  >
): void {
  if ((config.storyRefAudio || config.storyRefText) && (!config.storyRefAudio || !config.storyRefText)) {
    throw new CliValidationError('Pass both --story-ref-audio and --story-ref-text together.');
  }
  if ((config.notesRefAudio || config.notesRefText) && (!config.notesRefAudio || !config.notesRefText)) {
    throw new CliValidationError('Pass both --notes-ref-audio and --notes-ref-text together.');
  }
}

export function prepareNarrativeSynthesisRuntime(
  config: ResolvedNarrativeTtsConfig,
  ctx: RecordCommandContext
): NarrativeSynthesisRuntime {
  const endpointUrl =
    config.backend === 'openai-speech' ? normalizeSpeechEndpointUrl(config.endpointRaw) : '';
  let storyRef: VoiceCloneReference | undefined;
  let notesRef: VoiceCloneReference | undefined;
  if (config.storyRefAudio && config.storyRefText) {
    storyRef = loadVoiceCloneReference(
      resolveUserPathFromContext(config.storyRefAudio, ctx),
      config.storyRefText
    );
  }
  if (config.notesRefAudio && config.notesRefText) {
    notesRef = loadVoiceCloneReference(
      resolveUserPathFromContext(config.notesRefAudio, ctx),
      config.notesRefText
    );
  }
  if (ctx.execFileImpl === undefined && findExecutableOnPath('ffmpeg', ctx.env) === null) {
    throw new RecordRuntimeError('ffmpeg not found on PATH');
  }
  return { endpointUrl, storyRef, notesRef };
}

export async function synthesizeNarrativeToMp3(options: {
  readonly config: ResolvedNarrativeTtsConfig;
  readonly runtime: NarrativeSynthesisRuntime;
  readonly chunks: readonly SynthChunk[];
  readonly namesMap: NamesHintMap;
  readonly outPath: string;
  readonly ctx: RecordCommandContext;
}): Promise<SynthesisOutcome> {
  const { config, runtime, chunks, namesMap, outPath, ctx } = options;
  const synthesis =
    config.backend === 'openai-speech'
      ? await synthesizeWithOpenAiSpeech({
          chunks,
          endpoint: runtime.endpointUrl,
          model: config.model,
          apiKey: config.apiKey,
          storyRef: runtime.storyRef,
          notesRef: runtime.notesRef,
          ctx,
        })
      : config.backend === 'chirp3-hd'
        ? await synthesizeWithChirp({
            chunks,
            namesMap,
            languageCode: config.languageCode,
            gcpProject: config.gcpProject,
            keyFile: config.keyFile,
            ctx,
          })
        : await synthesizeWithGemini({
            chunks,
            model: config.model,
            keyFile: config.keyFile,
            ctx,
          });

  await encodePcmToMp3({
    pcm: synthesis.combinedPcm,
    sampleRate: synthesis.sampleRate,
    bitrate: config.bitrate,
    outPath,
    ctx,
  });

  return synthesis;
}
