import fs from 'node:fs';
import path from 'node:path';
import { serializeNarrativesYaml } from '@kinloom/core';
import { CliValidationError } from '../../../../errors.js';
import { getBooleanOption, getStringOption, parseCommandArgsOrHelp } from '../../runtime/args.js';
import { atomicWriteFileSync } from '../../runtime/cache.js';
import { resolveUserPathFromContext } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import {
  collectArchiveLexiconHints,
  hasNonEmptyAudioFile,
  loadArchiveForNarrativeAudio,
  loadImportMetaMap,
  type NarrativeBatchManifest,
  type NarrativeBatchManifestItem,
  narrativeMarkdownToSpokenScript,
  parseBatchSlice,
  readSingleImportMeta,
  selectNarrativeCandidates,
  withNarrativeAudioExtension,
} from './batchPrep.js';
import { BATCH_PARSE_SPEC, renderBatchHelp } from './batchSpec.js';
import { buildSynthChunks } from './script.js';
import {
  prepareNarrativeSynthesisRuntime,
  resolveNarrativeTtsConfig,
  synthesizeNarrativeToMp3,
  validateVoiceCloneRefPairs,
} from './ttsConfig.js';

export {
  collectArchiveLexiconHints,
  type NarrativeBatchManifest,
  type NarrativeBatchManifestItem,
  narrativeMarkdownToSpokenScript,
  parseBatchSlice,
};

export async function runBatch(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, BATCH_PARSE_SPEC, renderBatchHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const repoDir = resolveUserPathFromContext(getStringOption(parsed, 'repo') ?? '.', ctx);
  const archive = loadArchiveForNarrativeAudio(repoDir);
  const { allNarratives, livingIds, lexiconHints, narrativesPath } = archive;

  const kindFilter = getStringOption(parsed, 'kind') ?? 'biography';
  const force = getBooleanOption(parsed, 'force');
  const resume = getBooleanOption(parsed, 'resume');
  const rawSlice = getStringOption(parsed, 'slice');
  const sliceRange = rawSlice !== undefined ? parseBatchSlice(rawSlice) : undefined;
  const dryRun = getBooleanOption(parsed, 'dryRun');
  const jsonOutput = getBooleanOption(parsed, 'json');
  const exportManifestArg = getStringOption(parsed, 'exportManifest');
  const importDirArg = getStringOption(parsed, 'importDir');
  const updateYaml = getBooleanOption(parsed, 'updateYaml') || Boolean(importDirArg);

  const ttsConfig = resolveNarrativeTtsConfig(parsed, ctx.env);
  validateVoiceCloneRefPairs(ttsConfig);
  const { backend, model, voice, notesVoice, phonemeMode, sectionPause, notesPause } = ttsConfig;
  const outDirArg = getStringOption(parsed, 'outDir');
  const outDir = outDirArg ? resolveUserPathFromContext(outDirArg, ctx) : path.join(repoDir, 'media');

  const { candidates, livingSkipped, alreadyHasAudio } = selectNarrativeCandidates({
    allNarratives,
    livingIds,
    kindFilter,
    force,
  });

  const totalCandidates = candidates.length;
  const selectedCandidates = sliceRange ? candidates.slice(sliceRange.start, sliceRange.end) : candidates;
  const shouldSkipExisting = resume || !force;
  const sliceMeta = rawSlice !== undefined ? { slice: rawSlice, total_candidates: totalCandidates } : {};

  const manifestItems: NarrativeBatchManifestItem[] = selectedCandidates.map((narrative) => {
    const slug = narrative.slug || narrative.id;
    const script = narrativeMarkdownToSpokenScript(narrative.body_md, narrative.title);
    const chunks = buildSynthChunks({
      rawText: script,
      backend,
      namesMap: lexiconHints,
      phonemeMode,
      voice,
      notesVoice,
      sectionPause,
      notesPause,
    });
    const fileName = `audio-${slug}.mp3`;
    return {
      id: narrative.id,
      slug,
      title: narrative.title,
      target_file: `media/${fileName}`,
      public_url: `/media/${fileName}`,
      script,
      chunks,
    };
  });

  if (exportManifestArg) {
    const skippedExistingIds: string[] = [];
    const exportItems = resume
      ? manifestItems.filter((item) => {
          const destPath = path.join(outDir, `audio-${item.slug}.mp3`);
          if (hasNonEmptyAudioFile(destPath)) {
            skippedExistingIds.push(item.id);
            return false;
          }
          return true;
        })
      : manifestItems;

    const manifestPath = resolveUserPathFromContext(exportManifestArg, ctx);
    const manifest: NarrativeBatchManifest = {
      version: 1,
      kind: 'kinloom-narrative-audio-manifest',
      generated_at: new Date(ctx.nowMs()).toISOString(),
      backend,
      model,
      voice,
      notes_voice: notesVoice,
      phoneme_mode: phonemeMode,
      section_pause: sectionPause,
      notes_pause: notesPause,
      living_skipped: livingSkipped,
      narratives: exportItems,
    };
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    const summary = {
      ok: true,
      mode: 'export_manifest',
      manifest_path: manifestPath,
      narratives: exportItems.length,
      already_has_audio: alreadyHasAudio,
      living_skipped: livingSkipped,
      ...(resume ? { resume: true, skipped_existing: skippedExistingIds.length } : {}),
      ...sliceMeta,
    };
    const bytesOut = jsonOutput
      ? emitJsonStdout(ctx.io, summary)
      : emitStdout(
          ctx.io,
          `Exported narrative audio manifest: ${manifestPath} (${exportItems.length} narratives, ${alreadyHasAudio} skipped with audio, ${livingSkipped} living excluded)`
        );
    return { exitCode: 0, bytesOut };
  }

  if (importDirArg) {
    const importDir = resolveUserPathFromContext(importDirArg, ctx);
    try {
      if (!fs.statSync(importDir).isDirectory()) {
        throw new CliValidationError(`Import directory does not exist: ${importDir}`);
      }
    } catch (err: unknown) {
      if (err instanceof CliValidationError) {
        throw err;
      }
      throw new CliValidationError(`Import directory does not exist: ${importDir}`);
    }
    fs.mkdirSync(outDir, { recursive: true });
    const bulkMeta = loadImportMetaMap(importDir);
    const updatesById = new Map<
      string,
      {
        readonly publicUrl: string;
        readonly durationSeconds?: number | undefined;
        readonly editorNotesStartSeconds?: number | undefined;
        readonly storyVoice: string;
        readonly notesVoice: string;
      }
    >();
    const importedIds: string[] = [];
    const missingIds: string[] = [];
    const skippedExistingIds: string[] = [];

    for (const item of manifestItems) {
      const destPath = path.join(outDir, `audio-${item.slug}.mp3`);
      if (resume && hasNonEmptyAudioFile(destPath)) {
        skippedExistingIds.push(item.id);
        continue;
      }
      const candidateFiles = [`audio-${item.slug}.mp3`, `${item.slug}.mp3`, `${item.id}.mp3`];
      const srcPath = candidateFiles
        .map((name) => path.join(importDir, name))
        .find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
      if (!srcPath) {
        missingIds.push(item.id);
        continue;
      }
      fs.copyFileSync(srcPath, destPath);
      const meta =
        bulkMeta.get(item.id) ?? bulkMeta.get(item.slug) ?? readSingleImportMeta(importDir, item.slug);
      updatesById.set(item.id, {
        publicUrl: item.public_url,
        durationSeconds: meta?.duration_seconds,
        editorNotesStartSeconds: meta?.editor_notes_start_seconds,
        storyVoice: meta?.story_voice ?? voice,
        notesVoice: meta?.notes_voice ?? notesVoice,
      });
      importedIds.push(item.id);
    }

    if (updateYaml && updatesById.size > 0) {
      const updatedNarratives = allNarratives.map((n) => {
        const update = updatesById.get(n.id);
        return update ? withNarrativeAudioExtension(n, update) : n;
      });
      atomicWriteFileSync(narrativesPath, serializeNarrativesYaml(updatedNarratives));
    }

    const summary = {
      ok: true,
      mode: 'import_dir',
      imported: importedIds.length,
      missing: missingIds.length,
      yaml_updated: updateYaml && updatesById.size > 0,
      living_skipped: livingSkipped,
      imported_ids: importedIds,
      missing_ids: missingIds,
      ...(resume
        ? {
            resume: true,
            skipped_existing: skippedExistingIds.length,
            skipped_existing_ids: skippedExistingIds,
          }
        : {}),
      ...sliceMeta,
    };
    const bytesOut = jsonOutput
      ? emitJsonStdout(ctx.io, summary)
      : emitStdout(
          ctx.io,
          `Imported ${importedIds.length} narrative audio file(s) into ${outDir} (${missingIds.length} missing, ${livingSkipped} living excluded)`
        );
    return { exitCode: 0, bytesOut };
  }

  if (dryRun) {
    const plan = manifestItems.map((item) => {
      const destPath = path.join(outDir, `audio-${item.slug}.mp3`);
      return {
        id: item.id,
        slug: item.slug,
        title: item.title,
        target: destPath,
        chunks: item.chunks.length,
        status: shouldSkipExisting && hasNonEmptyAudioFile(destPath) ? 'skipped_existing' : 'planned',
      };
    });
    const summary = {
      ok: true,
      mode: 'dry_run',
      backend,
      model,
      phoneme_mode: phonemeMode,
      already_has_audio: alreadyHasAudio,
      living_skipped: livingSkipped,
      ...(resume ? { resume: true } : {}),
      ...sliceMeta,
      items: plan,
    };
    const bytesOut = jsonOutput
      ? emitJsonStdout(ctx.io, summary)
      : emitStdout(
          ctx.io,
          [
            `Narrative Audio Batch (dry-run) [${backend} · ${model}]`,
            `  Candidates: ${plan.length} | Already have audio: ${alreadyHasAudio} | Living excluded: ${livingSkipped}`,
            ...plan.map((p) => `  - ${p.id} (${p.slug}): ${p.chunks} chunks -> ${p.status}`),
          ].join('\n')
        );
    return { exitCode: 0, bytesOut };
  }

  const pendingItems: NarrativeBatchManifestItem[] = [];
  const skippedExistingIds: string[] = [];
  for (const item of manifestItems) {
    const destPath = path.join(outDir, `audio-${item.slug}.mp3`);
    if (shouldSkipExisting && hasNonEmptyAudioFile(destPath)) {
      skippedExistingIds.push(item.id);
      continue;
    }
    pendingItems.push(item);
  }

  const synthesizedIds: string[] = [];
  const updatesById = new Map<
    string,
    {
      readonly publicUrl: string;
      readonly durationSeconds: number;
      readonly editorNotesStartSeconds?: number | undefined;
      readonly storyVoice: string;
      readonly notesVoice: string;
    }
  >();

  if (pendingItems.length > 0) {
    const runtime = prepareNarrativeSynthesisRuntime(ttsConfig, ctx);
    for (const item of pendingItems) {
      const destPath = path.join(outDir, `audio-${item.slug}.mp3`);
      const synthesis = await synthesizeNarrativeToMp3({
        config: ttsConfig,
        runtime,
        chunks: item.chunks,
        namesMap: lexiconHints,
        outPath: destPath,
        ctx,
      });

      const totalSec = synthesis.combinedPcm.length / 2 / synthesis.sampleRate;
      synthesizedIds.push(item.id);
      updatesById.set(item.id, {
        publicUrl: item.public_url,
        durationSeconds: totalSec,
        editorNotesStartSeconds: synthesis.notesStartSec,
        storyVoice: voice,
        notesVoice,
      });
    }
  }

  if (updateYaml && updatesById.size > 0) {
    const updatedNarratives = allNarratives.map((n) => {
      const update = updatesById.get(n.id);
      return update ? withNarrativeAudioExtension(n, update) : n;
    });
    atomicWriteFileSync(narrativesPath, serializeNarrativesYaml(updatedNarratives));
  }

  const summary = {
    ok: true,
    mode: 'batch_synth',
    backend,
    model,
    synthesized: synthesizedIds.length,
    skipped_existing: skippedExistingIds.length,
    already_has_audio: alreadyHasAudio,
    living_skipped: livingSkipped,
    yaml_updated: updateYaml && updatesById.size > 0,
    synthesized_ids: synthesizedIds,
    skipped_existing_ids: skippedExistingIds,
    ...(resume ? { resume: true } : {}),
    ...sliceMeta,
  };
  const bytesOut = jsonOutput
    ? emitJsonStdout(ctx.io, summary)
    : emitStdout(
        ctx.io,
        `Synthesized ${synthesizedIds.length} narrative(s) [${backend} · ${model}] (${skippedExistingIds.length} skipped existing, ${livingSkipped} living excluded)`
      );
  return { exitCode: 0, bytesOut };
}
