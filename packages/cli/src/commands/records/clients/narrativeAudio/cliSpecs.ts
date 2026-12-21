import { type CommandParseSpec, formatCommandUsage, type OptionSpec } from '../../runtime/args.js';
import { DEFAULT_TEXT_MODEL } from './script.js';
import { NARRATIVE_TTS_OPTIONS } from './ttsConfig.js';

const LIST_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'kind',
    kind: 'string',
    flags: ['--kind'],
    default: 'biography',
    metavar: 'KIND',
    help: 'Filter narratives by kind (default: biography; empty string lists all).',
  },
];

export const LIST_PARSE_SPEC: CommandParseSpec = {
  options: LIST_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'narratives_yaml',
};

export const EXTRACT_PARSE_SPEC: CommandParseSpec = {
  options: [],
  allowPositionals: true,
  minPositionals: 2,
  maxPositionals: 2,
  positionalLabel: 'narratives_yaml narrative_id',
};

const CHECK_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'names',
    kind: 'string',
    flags: ['--names'],
    metavar: 'PATH',
    help: 'IPA names JSON file.',
  },
];

export const CHECK_PARSE_SPEC: CommandParseSpec = {
  options: CHECK_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'script',
};

const SYNTH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'names',
    kind: 'string',
    flags: ['--names'],
    metavar: 'PATH',
    help: 'IPA names JSON file.',
  },
  {
    key: 'out',
    kind: 'string',
    flags: ['-o', '--out'],
    metavar: 'PATH',
    help: 'Output .mp3 path (default: next to script).',
  },
  ...NARRATIVE_TTS_OPTIONS,
  {
    key: 'dryRun',
    kind: 'boolean',
    flags: ['--dry-run'],
    help: 'Print the exact payload/text each request would send without calling APIs.',
  },
];

export const SYNTH_PARSE_SPEC: CommandParseSpec = {
  options: SYNTH_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'script',
};

export { BATCH_PARSE_SPEC, renderBatchHelp } from './batchSpec.js';

const TRANSCRIBE_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'model',
    kind: 'string',
    flags: ['--model'],
    default: DEFAULT_TEXT_MODEL,
    metavar: 'MODEL',
    help: `Gemini text/multimodal model (default: ${DEFAULT_TEXT_MODEL}).`,
  },
  {
    key: 'keyFile',
    kind: 'string',
    flags: ['--key-file'],
    metavar: 'PATH',
    help: 'File containing the Gemini API key.',
  },
  {
    key: 'out',
    kind: 'string',
    flags: ['-o', '--out'],
    metavar: 'PATH',
    help: 'Output .md path (default: next to audio).',
  },
];

export const TRANSCRIBE_PARSE_SPEC: CommandParseSpec = {
  options: TRANSCRIBE_OPTIONS,
  allowPositionals: true,
  minPositionals: 1,
  maxPositionals: 1,
  positionalLabel: 'audio',
};

export function renderRootHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio <command> [options]',
    summary:
      'Narrate Kinloom narrative biographies with Chirp 3: HD, Gemini TTS, or OpenAI-compatible GPU TTS.',
    subcommands: [
      { name: 'list', summary: 'List narratives (word count, id, title), shortest first.' },
      { name: 'extract', summary: 'Print one narrative slug, title, and body_md.' },
      {
        name: 'scaffold',
        summary:
          'Generate deterministic .script.txt and lexicon-populated .names.json files from archive YAML.',
      },
      { name: 'check', summary: 'Lint a spoken script (and optional names file).' },
      { name: 'synth', summary: "Synthesize SCRIPT to MP3 (story voice, then editor's notes voice)." },
      {
        name: 'batch',
        summary:
          'Batch-narrate missing deceased biographies (--resume, --slice), export manifest, or import MP3s.',
      },
      { name: 'qa', summary: 'Verify MP3/WAV streams, duration bounds, and silence/clipping via ffprobe.' },
      { name: 'transcribe', summary: 'Verbatim, timestamped transcript that flags audio glitches.' },
    ],
  });
}

export function renderListHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio list <narratives_yaml> [options]',
    summary: 'List narratives (word count, id, title), shortest first.',
    options: LIST_OPTIONS,
  });
}

export function renderExtractHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio extract <narratives_yaml> <narrative_id>',
    summary: "Print one narrative's slug, title and body_md (input for the script writer).",
  });
}

export function renderCheckHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio check <script> [options]',
    summary: 'Lint a spoken script (and names file) before paying for synthesis.',
    options: CHECK_OPTIONS,
  });
}

export function renderSynthHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio synth <script> [options]',
    summary: "Synthesize SCRIPT to MP3 (story voice, then editor's notes voice).",
    options: SYNTH_OPTIONS,
  });
}

export function renderTranscribeHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio transcribe <audio> [options]',
    summary: 'Verbatim, timestamped transcript that flags glitches (paid; for QA).',
    options: TRANSCRIBE_OPTIONS,
  });
}
