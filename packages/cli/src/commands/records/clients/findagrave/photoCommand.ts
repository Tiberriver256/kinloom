import fs from 'node:fs';
import path from 'node:path';
import { CliValidationError } from '../../../../errors.js';
import {
  getBooleanOption,
  getNumberOption,
  getStringOption,
  parseCommandArgsOrHelp,
} from '../../runtime/args.js';
import { atomicWriteFileSync, withAdvisoryLock } from '../../runtime/cache.js';
import {
  atomicCopyFileSync,
  isPlainRecord,
  resolveSafeChildPath,
  runWithConcurrency,
} from '../../runtime/primitives.js';
import {
  emitJsonStdout,
  emitStdout,
  type RecordCommandContext,
  type RecordCommandOutcome,
  RecordRuntimeError,
} from '../../runtime/types.js';
import { PHOTO_PARSE_SPEC, renderPhotoHelp } from './cliSpecs.js';
import {
  fmtCemetery,
  getCacheRoot,
  type JsonRecord,
  memorialUrl,
  type PhotoSavedItem,
  photoBytesAccepted,
  primaryName,
  resolveCacheTtlHours,
  safePhotoFilename,
  sanitizePrefix,
  validateEntityId,
  validatePhotoUrl,
} from './domain.js';
import {
  fetchPhotoBytes,
  loadOrFetchMemorialsWithHits,
  photoCacheFresh,
  storePhotoCache,
} from './transport.js';

const PHOTO_DOWNLOAD_CONCURRENCY = 4;

type PhotoDownloadOutcome =
  | {
      readonly kind: 'saved';
      readonly item: PhotoSavedItem;
      readonly dest: string;
      readonly fromCache: boolean;
    }
  | { readonly kind: 'rejected'; readonly errorMessage: string }
  | { readonly kind: 'missing' };

export async function runPhoto(
  argv: readonly string[],
  ctx: RecordCommandContext
): Promise<RecordCommandOutcome> {
  const argResult = parseCommandArgsOrHelp(argv, PHOTO_PARSE_SPEC, renderPhotoHelp, ctx);
  if (!argResult.ok) {
    return argResult.outcome;
  }
  const { parsed } = argResult;

  const rawOut = getStringOption(parsed, 'out') ?? '.';
  if (rawOut.includes('\0')) {
    throw new CliValidationError(`Invalid --out path: '${rawOut}'`);
  }
  if (!path.isAbsolute(rawOut) && rawOut.split(/[\\/]/).includes('..')) {
    throw new RecordRuntimeError(`Unsafe output directory containing '..': ${rawOut}`);
  }
  const outDir = path.isAbsolute(rawOut) ? rawOut : path.resolve(ctx.cwd, rawOut);

  const cleanId = validateEntityId(parsed.positionals[0] ?? '', 'memorial id');
  const stemPrefix = sanitizePrefix(getStringOption(parsed, 'prefix'));
  const photoType = getStringOption(parsed, 'photoType');
  const allTypes = getBooleanOption(parsed, 'allTypes');
  const saveMetadata = getBooleanOption(parsed, 'saveMetadata');
  const refresh = getBooleanOption(parsed, 'refresh');
  const asJson = getBooleanOption(parsed, 'asJson');
  const ttlHours = resolveCacheTtlHours(getNumberOption(parsed, 'cacheTtlHours'), ctx.env);
  const cacheRoot = getCacheRoot(ctx.env);

  const { memorials, allHit: memorialCacheHit } = await loadOrFetchMemorialsWithHits(ctx, [cleanId], {
    cacheRoot,
    ttlHours,
    refresh,
  });

  if (memorials.length === 0) {
    ctx.io.stderr(`No memorial found with id ${cleanId}`);
    return { exitCode: 1, bytesOut: 0 };
  }

  const memorial = memorials[0];
  if (!memorial) throw new Error(`No memorial found for ${cleanId}`);
  const photosObj = isPlainRecord(memorial['photos']) ? memorial['photos'] : {};
  let photoList = (Array.isArray(photosObj['photos']) ? photosObj['photos'] : []).filter(
    (p): p is JsonRecord => isPlainRecord(p)
  );
  if (photoType && !allTypes) {
    photoList = photoList.filter((p) => p['type'] === photoType);
  }

  if (photoList.length === 0) {
    if (asJson) {
      const bytesOut = emitJsonStdout(ctx.io, {
        memorial_id: cleanId,
        files: [],
        cache_hit: memorialCacheHit,
      });
      return { exitCode: 0, bytesOut, cacheHit: memorialCacheHit };
    }
    const bytesOut = emitStdout(ctx.io, 'No photos found.');
    return { exitCode: 0, bytesOut, cacheHit: memorialCacheHit };
  }

  fs.mkdirSync(outDir, { recursive: true });
  const photosCacheDir = path.join(cacheRoot, 'photos', cleanId);

  const outcomes = await runWithConcurrency(
    photoList,
    PHOTO_DOWNLOAD_CONCURRENCY,
    async (item): Promise<PhotoDownloadOutcome> => {
      const url = validatePhotoUrl(typeof item['path'] === 'string' ? item['path'] : '');
      const cacheFilename = safePhotoFilename(item['id'], url);
      const cachedPath = resolveSafeChildPath(photosCacheDir, cacheFilename);
      const dest = resolveSafeChildPath(outDir, `${stemPrefix}${cacheFilename}`);

      let fromCache = false;
      let size = 0;

      if (!refresh && photoCacheFresh(cachedPath, ttlHours, ctx.nowMs)) {
        fromCache = true;
        atomicCopyFileSync(cachedPath, dest);
        size = fs.statSync(dest).size;
      } else {
        const lockPath = resolveSafeChildPath(
          path.join(cacheRoot, '_locks'),
          `photo_${cleanId}_${cacheFilename}.lock`
        );
        let rejectedMessage: string | undefined;
        await withAdvisoryLock(
          lockPath,
          async () => {
            if (!refresh && photoCacheFresh(cachedPath, ttlHours, ctx.nowMs)) {
              fromCache = true;
              return;
            }
            const { content, contentType } = await fetchPhotoBytes(ctx, url);
            if (!photoBytesAccepted(content, contentType)) {
              const photoLabel = item['id'] !== null && item['id'] !== undefined ? String(item['id']) : url;
              rejectedMessage = `Rejected non-image body for photo ${photoLabel}`;
              return;
            }
            storePhotoCache(cachedPath, content, contentType);
          },
          { nowMs: ctx.nowMs, sleepFn: ctx.sleepFn }
        );
        if (rejectedMessage !== undefined) {
          return { kind: 'rejected', errorMessage: rejectedMessage };
        }
        if (!fs.existsSync(cachedPath)) {
          return { kind: 'missing' };
        }
        atomicCopyFileSync(cachedPath, dest);
        size = fs.statSync(dest).size;
      }

      return {
        kind: 'saved',
        dest,
        fromCache,
        item: {
          id: item['id'] ?? null,
          type: item['type'] ?? null,
          caption: item['caption'] ?? null,
          url,
          file: path.basename(dest),
          bytes: size,
          cache_hit: fromCache,
        },
      };
    }
  );

  const savedItems: PhotoSavedItem[] = [];
  const fileHits: boolean[] = [];
  let rejected = false;
  let bytesOut = 0;

  for (const outcome of outcomes) {
    if (outcome.kind === 'rejected') {
      rejected = true;
      ctx.io.stderr(outcome.errorMessage);
      continue;
    }
    if (outcome.kind === 'missing') {
      continue;
    }
    if (!asJson) {
      const suffixNote = outcome.fromCache ? ', cached' : '';
      bytesOut += emitStdout(ctx.io, `${outcome.dest} (${outcome.item.bytes} bytes${suffixNote})`);
    }
    fileHits.push(outcome.fromCache);
    savedItems.push(outcome.item);
  }

  let metadataPath: string | undefined;
  if (saveMetadata) {
    const metaPath = resolveSafeChildPath(outDir, `${stemPrefix}${cleanId}.metadata.json`);
    const metaPayload = {
      memorial_id: String(memorial['id'] ?? ''),
      name: primaryName(memorial),
      url: memorialUrl(String(memorial['id'] ?? '')),
      cemetery: fmtCemetery(memorial['cemetery']),
      plot: memorial['plot'] ?? null,
      photos: savedItems.map((item) => ({
        id: item.id,
        type: item.type,
        caption: item.caption,
        url: item.url,
        file: item.file,
      })),
    };
    atomicWriteFileSync(metaPath, `${JSON.stringify(metaPayload, null, 2)}\n`);
    metadataPath = metaPath;
    if (!asJson) {
      bytesOut += emitStdout(ctx.io, `${metaPath} (metadata)`);
    }
  }

  const cacheHit =
    memorialCacheHit && !rejected && fileHits.every(Boolean) && fileHits.length === photoList.length;

  if (asJson) {
    const payload: JsonRecord = {
      memorial_id: cleanId,
      files: savedItems,
      cache_hit: cacheHit,
    };
    if (metadataPath !== undefined) {
      payload['metadata_file'] = metadataPath;
    }
    bytesOut += emitJsonStdout(ctx.io, payload);
  }

  if (rejected) {
    return { exitCode: 1, bytesOut, cacheHit };
  }
  return { exitCode: 0, bytesOut, cacheHit };
}
