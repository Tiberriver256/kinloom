import fs from 'node:fs';
import path from 'node:path';
import { CliValidationError } from '../../../../errors.js';
import {
  formatCommandUsage,
  getBooleanOption,
  getNumberOption,
  getStringOption,
  type ParsedCommandArgs,
} from '../../runtime/args.js';
import { atomicWriteFileSync, sha256Hex } from '../../runtime/cache.js';
import { resolveUserPathFromContext } from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
} from '../../runtime/types.js';
import { DOWNLOAD_OPTIONS, DOWNLOAD_SPEC, parseFamilySearchArgs } from './commandArgs.js';
import {
  isFatalDownloadBatchError,
  resolveAuthenticatedTransport,
  withTransportSession,
} from './commandRuntime.js';
import {
  buildFilmFrameViewerUrl,
  buildFilmViewerUrl,
  extractDasFrameIdentityFromName,
  type ParsedMemoryDownloadTarget,
  parseMemoryDownloadTarget,
  resolveDownloadFrameIdentity,
  resolveDownloadTargetsWithImages,
  resolveDownloadTargetWithImage,
} from './dasFilm.js';
import { buildDownloadOutputFilename, checkDownloadExtensionMismatch } from './rateLimitAndBinary.js';
import { redactFamilySearchSecrets } from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE,
  FamilySearchError,
  type FamilySearchOverrides,
  type FamilySearchResolveMode,
  type FamilySearchTransport,
  type FsDownloadBatchItem,
  type FsDownloadBatchResult,
  type FsDownloadResult,
} from './types.js';

interface ResolvedDownloadRequestTarget {
  readonly rawTarget: string;
  readonly target: string;
  readonly parsed: ParsedMemoryDownloadTarget;
}

type DownloadDestination =
  | { readonly kind: 'file'; readonly outputPath: string }
  | { readonly kind: 'dir'; readonly outDirPath: string };

function resolveDownloadRequestTargets(parsed: ParsedCommandArgs): {
  readonly targets: readonly ResolvedDownloadRequestTarget[];
  readonly offset: number | undefined;
} {
  const arkRaw = getStringOption(parsed, 'ark');
  const arkFlag = arkRaw?.trim() || undefined;
  const dgsRaw = getStringOption(parsed, 'dgs');
  const dgsFlag = dgsRaw?.trim() || undefined;
  const memoryRaw = getStringOption(parsed, 'memory');
  const memoryFlag = memoryRaw?.trim() || undefined;
  const positionalFirst = parsed.positionals[0]?.trim() || undefined;
  const hasPositionals = parsed.positionals.length > 0;

  if (arkRaw !== undefined && dgsRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with '--dgs' ('${dgsRaw}'). Pass either '--ark <ARK_OR_URL>' or '--dgs <DGS> --image <N>'.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && memoryRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with '--memory' ('${memoryRaw}'). Pass either '--ark <ARK_OR_URL>' or '--memory <ID_OR_URL>'.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--ark' ('${arkRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--ark <ARK_OR_URL>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && dgsRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--memory' ('${memoryRaw}') with '--dgs' ('${dgsRaw}'). Pass either '--memory <ID_OR_URL>' or '--dgs <DGS> --image <N>'.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--memory' ('${memoryRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--memory <ID_OR_URL>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && hasPositionals) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--dgs' ('${dgsRaw}') with positional download target '${positionalFirst ?? ''}'. Pass either '--dgs <DGS> --image <N>' or positional targets.`,
      { exitCode: 2 }
    );
  }
  if (arkRaw !== undefined && !arkFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--ark' value '${arkRaw}'. Expected a FamilySearch ARK (for example, ark:/61903/3:1:... or 3:1:...) or ARK URL.`,
      { exitCode: 2 }
    );
  }
  if (memoryRaw !== undefined && !memoryFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--memory' value '${memoryRaw}'. Expected a FamilySearch memory ID (for example, 12345678), memory:<ID>, memory ARK (ark:/61903/3:2:*), or memory URL.`,
      { exitCode: 2 }
    );
  }
  if (dgsRaw !== undefined && !dgsFlag) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--dgs' value '${dgsRaw}'. Expected a DGS film number (for example, 009999999 or 005165796_002_M9SC-D2K).`,
      { exitCode: 2 }
    );
  }

  const image = getNumberOption(parsed, 'image');
  const imagesRaw = getStringOption(parsed, 'images');
  const offset = getNumberOption(parsed, 'offset');

  if (image !== undefined && imagesRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--image' with '--images'. Pass '--image <N>' for a single frame or '--images <SPEC>' (for example, 10,12,15-18) for multiple frames.`,
      { exitCode: 2 }
    );
  }

  let targets: readonly ResolvedDownloadRequestTarget[];

  if (imagesRaw !== undefined) {
    if (arkFlag !== undefined || memoryFlag !== undefined || parsed.positionals.length > 1) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--images' is only supported for a single bare DGS target (for example, '--dgs 009999999 --images 10,12,15-18' or 'dgs:009999999 --images 10..15').`,
        { exitCode: 2 }
      );
    }
    const baseDgsTarget =
      dgsFlag !== undefined ? (/^dgs:/i.test(dgsFlag) ? dgsFlag : `dgs:${dgsFlag}`) : positionalFirst;
    if (!baseDgsTarget) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--images' requires a bare DGS target (for example, '--dgs 009999999 --images 10,12,15-18').`,
        { exitCode: 2 }
      );
    }
    const expanded = resolveDownloadTargetsWithImages(
      baseDgsTarget,
      imagesRaw,
      FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE
    );
    targets = expanded.map((item) => ({
      rawTarget: item.target,
      target: item.target,
      parsed: item.parsed,
    }));
  } else if (parsed.positionals.length > 1) {
    if (image !== undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--image' is only supported for a single bare DGS target (for example, 'dgs:009999999 --image 5').`,
        { exitCode: 2 }
      );
    }
    if (parsed.positionals.length > FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Too many download targets (${parsed.positionals.length}). Maximum download batch size is ${FAMILYSEARCH_MAX_DOWNLOAD_BATCH_SIZE}.`,
        { exitCode: 2 }
      );
    }
    targets = parsed.positionals.map((raw) => {
      const trimmed = raw.trim();
      return {
        rawTarget: trimmed,
        target: trimmed,
        parsed: parseMemoryDownloadTarget(raw),
      };
    });
  } else {
    const rawTarget =
      arkFlag !== undefined
        ? arkFlag
        : memoryFlag !== undefined
          ? memoryFlag
          : dgsFlag !== undefined
            ? /^dgs:/i.test(dgsFlag)
              ? dgsFlag
              : `dgs:${dgsFlag}`
            : positionalFirst;
    if (!rawTarget) {
      throw new CliValidationError(
        'Missing required memory ID, ARK, URL, --ark <ARK_OR_URL>, --memory <ID_OR_URL>, or --dgs <DGS> target (expected at least 1 target, got 0).'
      );
    }
    const resolved = resolveDownloadTargetWithImage(rawTarget, image);
    if (
      arkFlag !== undefined &&
      resolved.parsed.kind !== 'record_image_ark' &&
      resolved.parsed.kind !== 'memory_ark' &&
      resolved.parsed.kind !== 'artifact_url'
    ) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--ark' expects a FamilySearch ARK (for example, ark:/61903/3:1:..., bare 3:1:..., ark:/61903/3:2:...) or FamilySearch URL, not '${arkFlag}'. Pass memory IDs with '--memory' or DGS locators with '--dgs'.`,
        { exitCode: 2 }
      );
    }
    if (
      memoryFlag !== undefined &&
      resolved.parsed.kind !== 'memory_id' &&
      resolved.parsed.kind !== 'memory_ark' &&
      resolved.parsed.kind !== 'artifact_url'
    ) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--memory' expects a memory ID, memory ARK (ark:/61903/3:2:*), or memory URL, not '${memoryFlag}'. Pass record image ARKs, DAS APIDs, or DGS locators positionally or with '--dgs'.`,
        { exitCode: 2 }
      );
    }
    targets = [{ rawTarget, target: resolved.target, parsed: resolved.parsed }];
  }

  if (offset !== undefined && offset !== 0) {
    if (targets.length > 1) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--offset' is only supported for a single historical record image ARK (ark:/61903/3:1:*).`,
        { exitCode: 2 }
      );
    }
    if (targets[0]?.parsed.kind !== 'record_image_ark') {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--offset' is only supported for historical record image ARKs (ark:/61903/3:1:*).`,
        { exitCode: 2 }
      );
    }
  }

  return { targets, offset };
}

function resolveDownloadDestination(
  parsed: ParsedCommandArgs,
  targetCount: number,
  ctx: RecordCommandContext
): DownloadDestination {
  const outFlag = getStringOption(parsed, 'out');
  const outputAlias = getStringOption(parsed, 'output');
  if (outFlag !== undefined && outputAlias !== undefined && outFlag !== outputAlias) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Conflicting output paths: '--out' ('${outFlag}') and '--output' ('${outputAlias}') must match when both are provided.`,
      { exitCode: 2 }
    );
  }
  const outRaw = outFlag ?? outputAlias;
  const outDirRaw = getStringOption(parsed, 'outDir');

  if (outRaw !== undefined && outDirRaw !== undefined) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Cannot combine '--out' with '--out-dir'. Pass '--out <PATH>' for a single file or '--out-dir <DIR>' for a directory destination.`,
      { exitCode: 2 }
    );
  }
  if (outDirRaw !== undefined && outDirRaw.trim().length === 0) {
    throw new FamilySearchError(
      'INVALID_ARGUMENT',
      `Invalid '--out-dir' value '${outDirRaw}'. Directory path cannot be empty.`,
      { exitCode: 2 }
    );
  }

  if (targetCount > 1) {
    if (outRaw !== undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Option '--out' cannot be used with multiple download targets (${targetCount}). Pass '--out-dir <DIR>' instead.`,
        { exitCode: 2 }
      );
    }
    if (outDirRaw === undefined) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Missing required option '--out-dir <DIR>' for multi-target download (${targetCount} targets).`,
        { exitCode: 2 }
      );
    }
  } else if (outRaw === undefined && outDirRaw === undefined) {
    throw new CliValidationError("Missing required option '--out' (or '--out-dir').");
  }

  if (outDirRaw !== undefined) {
    const outDirPath = resolveUserPathFromContext(outDirRaw.trim(), ctx);
    const existingStat = fs.statSync(outDirPath, { throwIfNoEntry: false });
    if (existingStat && !existingStat.isDirectory()) {
      throw new FamilySearchError(
        'INVALID_ARGUMENT',
        `Output directory '${outDirPath}' already exists and is not a directory.`,
        { exitCode: 2 }
      );
    }
    return { kind: 'dir', outDirPath };
  }

  return { kind: 'file', outputPath: resolveUserPathFromContext(outRaw as string, ctx) };
}

async function downloadAndWriteTarget(options: {
  readonly transport: FamilySearchTransport;
  readonly entry: ResolvedDownloadRequestTarget;
  readonly destination: DownloadDestination;
  readonly offset?: number | undefined;
  readonly usedNames?: Set<string> | undefined;
}): Promise<FsDownloadResult> {
  const { transport, entry, destination, offset, usedNames } = options;
  const fallbackFrameIdentity =
    entry.parsed.kind === 'das_frame_locator'
      ? {
          dgs_number: entry.parsed.dgsNumber,
          image_number: extractDasFrameIdentityFromName(entry.parsed.frameName).image_number,
        }
      : undefined;

  const downloaded = await transport.downloadMemory(
    entry.target,
    offset !== undefined ? { offset } : undefined
  );
  if (downloaded.bytes.length === 0) {
    throw new FamilySearchError('IMAGE_UNAVAILABLE', `Download returned 0 bytes for '${entry.rawTarget}'.`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
    });
  }

  const resolvedIdentity = resolveDownloadFrameIdentity(downloaded, fallbackFrameIdentity);
  const outputPath =
    destination.kind === 'file'
      ? destination.outputPath
      : path.join(
          destination.outDirPath,
          buildDownloadOutputFilename({
            parsedTarget: entry.parsed,
            resolvedIdentity,
            ark: downloaded.ark,
            contentType: downloaded.contentType,
            urlHash:
              entry.parsed.kind === 'artifact_url' ? sha256Hex(entry.parsed.url).slice(0, 12) : undefined,
            usedNames,
          })
        );

  atomicWriteFileSync(outputPath, downloaded.bytes);
  const writtenStat = fs.statSync(outputPath, { throwIfNoEntry: false });
  if (!writtenStat?.isFile() || writtenStat.size !== downloaded.bytes.length) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Download did not materialize expected file at '${outputPath}'.`,
      { exitCode: 1, requiresInteractiveHuman: false }
    );
  }

  const extensionCheck = checkDownloadExtensionMismatch(downloaded.contentType, outputPath);
  const actualExt = path.extname(outputPath).toLowerCase();
  const extensionWarning =
    extensionCheck.extension_mismatch && extensionCheck.suggested_extension
      ? actualExt
        ? `content type '${downloaded.contentType}' does not match output extension '${actualExt}' (suggested extension: ${extensionCheck.suggested_extension}).`
        : `output path '${outputPath}' has no file extension for content type '${downloaded.contentType}' (suggested extension: ${extensionCheck.suggested_extension}; rename to '${outputPath}${extensionCheck.suggested_extension}' if needed).`
      : undefined;
  const webOrigin = FAMILYSEARCH_ENDPOINTS[transport.env].webOrigin;
  const viewerUrl = downloaded.ark
    ? `${webOrigin}/${downloaded.ark}`
    : resolvedIdentity.dgs_number && resolvedIdentity.image_number !== null
      ? buildFilmFrameViewerUrl(transport.env, resolvedIdentity.dgs_number, resolvedIdentity.image_number)
      : resolvedIdentity.dgs_number
        ? buildFilmViewerUrl(transport.env, resolvedIdentity.dgs_number)
        : null;

  return {
    ok: true,
    source_url: downloaded.sourceUrl,
    path: outputPath,
    output_path: outputPath,
    bytes: downloaded.bytes.length,
    sha256: sha256Hex(downloaded.bytes),
    content_type: downloaded.contentType,
    extension_mismatch: extensionCheck.extension_mismatch,
    suggested_extension: extensionCheck.suggested_extension,
    ...(extensionWarning ? { warning: extensionWarning } : {}),
    ark: downloaded.ark,
    dgs_number: resolvedIdentity.dgs_number,
    image_number: resolvedIdentity.image_number,
    viewer_url: viewerUrl,
    transport: transport.mode,
  };
}

export async function runDownloadSubcommand(
  argv: readonly string[],
  ctx: RecordCommandContext,
  overrides: FamilySearchOverrides | undefined,
  trackSecret: (secret: string | undefined) => void
): Promise<RecordCommandOutcome> {
  const parsed = parseFamilySearchArgs(argv, DOWNLOAD_SPEC);
  if (parsed.helpRequested) {
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        formatCommandUsage({
          usage:
            'kinloom familysearch download [<TARGET...> | --ark <ARK_OR_URL> | --memory <ID_OR_URL> | --dgs <DGS>] (--out <PATH> | --out-dir <DIR>) [--image N | --images SPEC] [--offset N] [--concurrency 1-4] [--continue-on-error|--no-continue-on-error] [--mode auto|oauth|browser] [--cdp-url URL|auto] [--json]',
          summary:
            'Download one or up to 25 memory artifacts, viewable historical record scans (ark:/61903/3:1:*), or DAS film frames from allowlisted FamilySearch hosts atomically.',
          options: DOWNLOAD_OPTIONS,
          notes: [
            'Supported targets:',
            '  Memory IDs (e.g. 123456789, memory:123456789, or --memory 123456789), /memories/memory/<ID> or /platform/memories/memories/<ID> URLs (positional or via --memory <URL>), memory ARKs (ark:/61903/3:2:*, bare 3:2:*, or --ark <ARK_OR_URL>), and allowlisted artifact URLs.',
            '  Viewable historical record image ARKs (ark:/61903/3:1:*, bare 3:1:*, https://www.familysearch.org/ark:/61903/3:1:*, or --ark <ARK_OR_URL>), verified against FamilySearch accessControl rights; partner-restricted or non-downloadable scans fail cleanly with IMAGE_RESTRICTED or IMAGE_UNAVAILABLE.',
            '  DAS film frame locators (dgs:<DGS>.<FRAME>, dgs:<DGS>:<FRAME>, bare dgs:<DGS> --image <N>, --dgs <DGS> --image <N>, or --dgs <DGS> --images <SPEC>, e.g. --dgs 009999999 --images 10,12,15-18 --out-dir ./frames or --dgs 009999999 --images 10..15 --out-dir ./frames) or DAS APIDs (TH-...) returned by `kinloom familysearch film`.',
            '  Pass --offset <±N> (for example, --offset 1 for a facing ledger page or --offset -1 for the preceding page) with a single 3:1 image ARK to resolve and download an adjacent frame on the same film.',
            'Batch downloads (2..25 targets):',
            '  Supply multiple positional targets or `--dgs <DGS> --images <SPEC>` with `--out-dir <DIR>` (created recursively if needed). Writes deterministic, collision-free filenames (`dgs-<DGS>-img-<NNNN>.<ext>`, `ark-<id>.<ext>`, `memory-<id>.<ext>`), shares one transport session with bounded concurrency (`--concurrency 1-4`, default 2), and aborts immediately on SESSION_EXPIRED, ANTI_BOT_CHALLENGE, or BROWSER_UNAVAILABLE.',
            'JSON output shapes (--json):',
            '  Single target (1 target, --out or --out-dir): includes resolved path (and output_path), bytes, sha256, content_type, source_url, ark, dgs_number, image_number, viewer_url, extension_mismatch, suggested_extension, warning?, and transport. Note: the DGS field is named dgs_number (not dgs) and the 1-indexed frame field is image_number; for raw DGS/APID downloads, ark is null when FamilySearch /das/v2/ frame metadata omits a 3:1:* ARK.',
            '  Batch mode (2..25 targets, --out-dir): { ok, batch: true, out_dir, requested, succeeded, failed, results: [{ target, ok: true, result } | { target, ok: false, error_code, message }] }',
          ],
        })
      ),
    };
  }

  const { targets, offset } = resolveDownloadRequestTargets(parsed);
  const destination = resolveDownloadDestination(parsed, targets.length, ctx);
  const continueOnError = getBooleanOption(parsed, 'continueOnError');
  const concurrency = getNumberOption(parsed, 'concurrency') as number;
  const mode = getStringOption(parsed, 'mode') as FamilySearchResolveMode;
  const cdpUrl = getStringOption(parsed, 'cdpUrl');
  const asJson = getBooleanOption(parsed, 'asJson');
  const transport = resolveAuthenticatedTransport({
    requestedMode: mode,
    cdpUrl,
    ctx,
    overrides,
    trackSecret,
  });

  if (targets.length === 1) {
    const singleEntry = targets[0] as ResolvedDownloadRequestTarget;
    if (destination.kind === 'dir') {
      fs.mkdirSync(destination.outDirPath, { recursive: true });
    }
    const result = await downloadAndWriteTarget({
      transport,
      entry: singleEntry,
      destination,
      offset,
    });

    if (asJson) {
      return { exitCode: 0, bytesOut: emitJsonStdout(ctx.io, result) };
    }
    const dgsLine = result.dgs_number
      ? `\nDGS: ${result.dgs_number}${result.image_number !== null ? ` (image #${result.image_number})` : ''}`
      : '';
    const mismatchLine = result.warning ? `\nWarning: ${result.warning}` : '';
    return {
      exitCode: 0,
      bytesOut: emitStdout(
        ctx.io,
        `Downloaded ${result.bytes} bytes (${result.content_type}) to ${result.output_path}\nSHA-256: ${result.sha256}${dgsLine}${mismatchLine}`
      ),
    };
  }

  const dirDestination = destination as Extract<DownloadDestination, { readonly kind: 'dir' }>;
  const batchItems: (FsDownloadBatchItem | undefined)[] = new Array(targets.length);
  const usedNames = new Set<string>();
  const workerCount = continueOnError ? Math.min(concurrency, targets.length) : 1;
  let nextIndex = 0;
  let fatalError: unknown;

  await withTransportSession(transport, async () => {
    fs.mkdirSync(dirDestination.outDirPath, { recursive: true });
    const runWorker = async (): Promise<void> => {
      while (fatalError === undefined) {
        const currentIndex = nextIndex;
        if (currentIndex >= targets.length) {
          return;
        }
        nextIndex += 1;
        const entry = targets[currentIndex] as ResolvedDownloadRequestTarget;
        try {
          const result = await downloadAndWriteTarget({
            transport,
            entry,
            destination: dirDestination,
            usedNames,
          });
          batchItems[currentIndex] = { target: entry.target, ok: true, result };
        } catch (err: unknown) {
          if (!continueOnError || isFatalDownloadBatchError(err)) {
            if (fatalError === undefined) {
              fatalError = err;
            }
            return;
          }
          const rawMessage = err instanceof Error ? err.message : String(err);
          batchItems[currentIndex] = {
            target: entry.target,
            ok: false,
            error_code: err instanceof FamilySearchError ? err.errorCode : 'UNKNOWN_ERROR',
            message: redactFamilySearchSecrets(rawMessage),
          };
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  });

  if (fatalError !== undefined) {
    throw fatalError;
  }

  const finalResults = batchItems.filter((item): item is FsDownloadBatchItem => item !== undefined);
  const succeeded = finalResults.filter((item) => item.ok).length;
  const failed = finalResults.length - succeeded;
  const batchResult: FsDownloadBatchResult = {
    ok: succeeded > 0,
    batch: true,
    out_dir: dirDestination.outDirPath,
    requested: targets.length,
    succeeded,
    failed,
    results: finalResults,
  };
  const exitCode = batchResult.ok ? 0 : 1;

  if (asJson) {
    return { exitCode, bytesOut: emitJsonStdout(ctx.io, batchResult) };
  }

  const lines: string[] = [
    `Download batch: ${succeeded}/${batchResult.requested} succeeded (${failed} failed) -> ${dirDestination.outDirPath}`,
  ];
  for (const item of finalResults) {
    if (item.ok) {
      lines.push(
        `- ${item.target}: ${item.result.bytes} bytes (${item.result.content_type}) -> ${item.result.output_path}`
      );
    } else {
      lines.push(`- ${item.target}: ERROR [${item.error_code}] ${item.message}`);
    }
  }
  return { exitCode, bytesOut: emitStdout(ctx.io, lines.join('\n')) };
}
