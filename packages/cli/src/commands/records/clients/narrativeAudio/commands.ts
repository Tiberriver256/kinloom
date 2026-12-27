import fs from 'node:fs';
import path from 'node:path';
import { getBooleanOption, getStringOption, parseCommandArgsOrHelp } from '../../runtime/args.js';
import { resolveUserPathFromContext } from '../../runtime/primitives.js';
import {
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import {
  CHECK_PARSE_SPEC,
  EXTRACT_PARSE_SPEC,
  LIST_PARSE_SPEC,
  renderCheckHelp,
  renderExtractHelp,
  renderListHelp,
  renderSynthHelp,
  renderTranscribeHelp,
  SYNTH_PARSE_SPEC,
  TRANSCRIBE_PARSE_SPEC,
} from './cliSpecs.js';
import {
  buildSynthChunks,
  countWords,
  DEFAULT_TEXT_MODEL,
  defaultMp3Path,
  defaultTranscriptPath,
  formatDryRunPlan,
  formatYamlSnippet,
} from './script.js';
import { lintNarrativeScript } from './scriptLint.js';
import { loadNarratives, readNamesJson, requireExistingFile, transcribeAudioFile } from './synthesis.js';
import {
  prepareNarrativeSynthesisRuntime,
  resolveNarrativeTtsConfig,
  synthesizeNarrativeToMp3,
  validateVoiceCloneRefPairs,
} from './ttsConfig.js';

export function runList(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, LIST_PARSE_SPEC, renderListHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const yamlPath = requireExistingFile(parsed.positionals[0] ?? '', 'narratives YAML', ctx);
  const kind = getStringOption(parsed, 'kind') ?? 'biography';
  const rows = loadNarratives(yamlPath)
    .filter((n) => !kind || n.kind === kind)
    .map((n) => ({
      words: countWords(n.body_md ?? ''),
      id: n.id,
      title: n.title ?? '',
    }))
    .sort((a, b) => a.words - b.words || a.id.localeCompare(b.id));

  if (rows.length === 0) {
    return { exitCode: 0, bytesOut: 0 };
  }
  const rendered = rows.map((r) => `${String(r.words).padStart(6)}  ${r.id}  ${r.title}`).join('\n');
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, rendered) };
}

export function runExtract(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, EXTRACT_PARSE_SPEC, renderExtractHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const yamlPath = requireExistingFile(parsed.positionals[0] ?? '', 'narratives YAML', ctx);
  const narrativeId = parsed.positionals[1];
  const found = loadNarratives(yamlPath).find((n) => n.id === narrativeId);
  if (!found) {
    throw new RecordRuntimeError(`no narrative with id ${narrativeId}`);
  }
  const output = `SLUG: ${found.slug ?? narrativeId}\nTITLE: ${found.title ?? ''}\n\n${found.body_md ?? ''}`;
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, output) };
}

export function runCheck(argv: readonly string[], ctx: RecordCommandContext): RecordCommandOutcome {
  const argResult = parseCommandArgsOrHelp(argv, CHECK_PARSE_SPEC, renderCheckHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const scriptArg = parsed.positionals[0] ?? '';
  const scriptPath = requireExistingFile(scriptArg, 'script file', ctx);
  const namesArg = getStringOption(parsed, 'names');
  const namesMap = namesArg ? readNamesJson(requireExistingFile(namesArg, 'names file', ctx)) : undefined;

  const text = fs.readFileSync(scriptPath, 'utf8');
  const result = lintNarrativeScript(scriptArg, text, namesMap);

  const lines: string[] = [
    `${result.sections.length} story sections, ${result.notes.length} notes, ${result.wordCount} words`,
    ...result.warnings.map((w) => `WARN: ${w}`),
    ...result.problems,
  ];
  if (result.problems.length > 0) {
    return { exitCode: 1, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
  }
  lines.push('ok');
  return { exitCode: 0, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}

export async function runSynth(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, SYNTH_PARSE_SPEC, renderSynthHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const scriptPath = requireExistingFile(parsed.positionals[0] ?? '', 'script file', ctx);
  const namesArg = getStringOption(parsed, 'names');
  const namesMap = namesArg ? readNamesJson(requireExistingFile(namesArg, 'names file', ctx)) : {};

  const ttsConfig = resolveNarrativeTtsConfig(parsed, ctx.env);
  validateVoiceCloneRefPairs(ttsConfig);
  const {
    backend,
    endpointRaw,
    model,
    voice,
    notesVoice,
    phonemeMode,
    sectionPause,
    notesPause,
    languageCode,
  } = ttsConfig;
  const outArg = getStringOption(parsed, 'out');
  const dryRun = getBooleanOption(parsed, 'dryRun');

  const rawText = fs.readFileSync(scriptPath, 'utf8');
  const chunks = buildSynthChunks({
    rawText,
    backend,
    namesMap,
    phonemeMode,
    voice,
    notesVoice,
    sectionPause,
    notesPause,
  });

  if (dryRun) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatDryRunPlan({
          chunks,
          backend,
          languageCode,
          model,
          namesMap,
          endpoint: endpointRaw || undefined,
          phonemeMode,
        })
      ),
    };
  }

  const runtime = prepareNarrativeSynthesisRuntime(ttsConfig, ctx);
  const outPath = outArg ? resolveUserPathFromContext(outArg, ctx) : defaultMp3Path(scriptPath);
  const synthesis = await synthesizeNarrativeToMp3({
    config: ttsConfig,
    runtime,
    chunks,
    namesMap,
    outPath,
    ctx,
  });

  const totalSec = synthesis.combinedPcm.length / 2 / synthesis.sampleRate;
  const summaryLine = `wrote ${outPath} (${totalSec.toFixed(1)}s / ${(totalSec / 60).toFixed(1)} min, ${backend}, ${synthesis.usageStr})`;
  const snippet = formatYamlSnippet({
    fileName: path.basename(outPath),
    durationSeconds: totalSec,
    editorNotesStartSeconds: synthesis.notesStartSec,
    storyVoice: voice,
    notesVoice,
  });

  const bytesOut = emitStdout(ctx.io, `${summaryLine}\n\n${snippet}`);
  return { exitCode: 0, bytesOut };
}

export async function runTranscribe(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, TRANSCRIBE_PARSE_SPEC, renderTranscribeHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const audioPath = requireExistingFile(parsed.positionals[0] ?? '', 'audio file', ctx);
  const model = getStringOption(parsed, 'model') ?? DEFAULT_TEXT_MODEL;
  const keyFile = getStringOption(parsed, 'keyFile');
  const outArg = getStringOption(parsed, 'out');

  const text = await transcribeAudioFile({ audioPath, model, keyFile, ctx });
  const outPath = outArg ? resolveUserPathFromContext(outArg, ctx) : defaultTranscriptPath(audioPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, text, 'utf8');

  const bytesOut = emitStdout(ctx.io, text);
  ctx.io.stderr(`\nwrote ${outPath}`);
  return { exitCode: 0, bytesOut };
}
