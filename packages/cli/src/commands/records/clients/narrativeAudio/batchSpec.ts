import { type CommandParseSpec, formatCommandUsage, type OptionSpec } from '../../runtime/args.js';
import { NARRATIVE_TTS_OPTIONS } from './ttsConfig.js';

export const BATCH_OPTIONS: readonly OptionSpec[] = [
  {
    key: 'repo',
    kind: 'string',
    flags: ['--repo'],
    metavar: 'DIR',
    help: 'Archive repository root (default: current working directory).',
  },
  {
    key: 'kind',
    kind: 'string',
    flags: ['--kind'],
    default: 'biography',
    metavar: 'KIND',
    help: 'Filter narratives by kind (default: biography; empty string includes all non-living).',
  },
  ...NARRATIVE_TTS_OPTIONS,
  {
    key: 'outDir',
    kind: 'string',
    flags: ['--out-dir'],
    metavar: 'DIR',
    help: 'Output media directory (default: <repo>/media).',
  },
  {
    key: 'exportManifest',
    kind: 'string',
    flags: ['--export-manifest'],
    metavar: 'PATH',
    help: 'Export privacy-filtered batch JSON manifest for offline/Colab rendering.',
  },
  {
    key: 'importDir',
    kind: 'string',
    flags: ['--import-dir'],
    metavar: 'DIR',
    help: 'Import rendered MP3s and metadata JSON into media/ and update data/narratives.yaml.',
  },
  {
    key: 'updateYaml',
    kind: 'boolean',
    flags: ['--update-yaml'],
    help: 'Write extensions.narrative_audio into data/narratives.yaml after live synthesis.',
  },
  {
    key: 'resume',
    kind: 'boolean',
    flags: ['--resume'],
    help: 'Skip narratives whose non-empty target MP3 already exists on disk (idempotent re-runs).',
  },
  {
    key: 'slice',
    kind: 'string',
    flags: ['--slice'],
    metavar: 'START:END',
    help: 'Process only a 0-based half-open slice of candidate narratives (e.g. 0:10, 10:, :5).',
  },
  {
    key: 'force',
    kind: 'boolean',
    flags: ['--force'],
    help: 'Include narratives that already have audio and overwrite existing MP3 files.',
  },
  {
    key: 'dryRun',
    kind: 'boolean',
    flags: ['--dry-run'],
    help: 'Preview planned narratives without calling TTS APIs or writing audio files.',
  },
  {
    key: 'json',
    kind: 'boolean',
    flags: ['--json'],
    help: 'Emit structured JSON output.',
  },
];

export const BATCH_PARSE_SPEC: CommandParseSpec = {
  options: BATCH_OPTIONS,
  allowPositionals: false,
};

export function renderBatchHelp(): string {
  return formatCommandUsage({
    usage: 'kinloom narrative-audio batch [options]',
    summary:
      'Batch-narrate deceased biographies missing audio, export a Colab manifest, or import rendered MP3s.',
    options: BATCH_OPTIONS,
  });
}
