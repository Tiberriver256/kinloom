import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import {
  BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE,
  BOOK_PUBLISHING_BUILD_CHECK_ROUTE,
  BOOK_PUBLISHING_BUNDLE_ROUTE,
  BOOK_TRIM_PRESETS,
  compileBookIr,
  computeContinuationTailAdjustments,
  computeCoverDimensionsOffline,
  computeTightenedOpenerBudgetScales,
  type EpubResolvedMediaAsset,
  emitEpubFromBookIr,
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  extractSpilledOpenerColumns,
  INTERIOR_BLEED_IN,
  inchesToPoints,
  inspectPdfPrepress,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
  stampPdfPrepressBoxes,
} from '@kinloom/server';
import { safeParseArgs } from '../cli/types.js';
import { loadLocalArchiveRepo } from '../commands/dataFiles.js';
import { type CliExitCode, CliValidationError, EXIT_OK } from '../errors.js';
import type { KinloomCliPluginContext } from '../pluginTypes.js';
import { runTypstAsync } from './typstRunner.js';

export type TypstCompileFn = (params: {
  readonly typstBin: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly rootDir?: string | undefined;
}) => Promise<void>;

export type TypstIntrospectFn = (params: {
  readonly typstBin: string;
  readonly typPath: string;
  readonly rootDir?: string | undefined;
}) => Promise<{
  readonly chartFolios: Record<string, string>;
  readonly personPages: Record<string, number>;
  readonly layoutReport: unknown;
  readonly totalPages?: number | undefined;
}>;

export const defaultTypstCompile: TypstCompileFn = async ({ typstBin, inputPath, outputPath, rootDir }) => {
  const args = rootDir
    ? ['compile', '--root', rootDir, inputPath, outputPath]
    : ['compile', inputPath, outputPath];
  await runTypstAsync(typstBin, args, {
    maxBuffer: 64 * 1024 * 1024,
  });
};

async function queryTypstSingleLabelAsync(
  typstBin: string,
  typPath: string,
  label: string,
  extraArgs: readonly string[]
): Promise<unknown> {
  try {
    const { stdout } = await runTypstAsync(
      typstBin,
      ['query', typPath, label, '--field', 'value', '--one', ...extraArgs],
      { maxBuffer: 64 * 1024 * 1024 }
    );
    return JSON.parse(stdout);
  } catch {
    return [];
  }
}

export const defaultTypstIntrospect: TypstIntrospectFn = async ({ typstBin, typPath, rootDir }) => {
  const extraArgs = ['--input', 'kinloom-stub-images=true', ...(rootDir ? ['--root', rootDir] : [])];
  try {
    const { stdout } = await runTypstAsync(
      typstBin,
      [
        'eval',
        '(pageMap: query(<kinloom-page-map>).first().value, layoutReport: query(<kinloom-layout-report>).first().value, totalPages: query(<kinloom-layout-report>).first().location().page())',
        '--in',
        typPath,
        ...extraArgs,
      ],
      { maxBuffer: 64 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout) as {
      readonly pageMap?: unknown;
      readonly layoutReport?: unknown;
      readonly totalPages?: unknown;
    };
    const { chartFolios, personPages } = parseTypstPageMapEntries(parsed.pageMap);
    const totalPages =
      typeof parsed.totalPages === 'number' && parsed.totalPages > 0 ? parsed.totalPages : undefined;
    return { chartFolios, personPages, layoutReport: parsed.layoutReport ?? [], totalPages };
  } catch {
    // Strictly sequential fallback — never spawn two Typst processes concurrently.
    const rawPageMap = await queryTypstSingleLabelAsync(typstBin, typPath, '<kinloom-page-map>', extraArgs);
    const rawLayoutReport = await queryTypstSingleLabelAsync(
      typstBin,
      typPath,
      '<kinloom-layout-report>',
      extraArgs
    );
    const { chartFolios, personPages } = parseTypstPageMapEntries(rawPageMap);
    return { chartFolios, personPages, layoutReport: rawLayoutReport };
  }
};

function mimeForExtension(ext: string): string {
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'image/jpeg';
  }
}

export const PRINT_DPI_MAX_EDGE_PX = 1400;
export const PRINT_DPI_JPEG_QUALITY = 84;
export const PRINT_DPI_PNG_COMPRESSION = 8;

type SharpModuleFn = typeof import('sharp')['default'];

let cachedSharpFn: SharpModuleFn | null | undefined;

async function loadDefaultSharp(): Promise<SharpModuleFn | null> {
  if (cachedSharpFn !== undefined) return cachedSharpFn;
  try {
    const mod = await import('sharp');
    cachedSharpFn = mod.default;
    return cachedSharpFn;
  } catch {
    cachedSharpFn = null;
    return null;
  }
}

/**
 * Downscales large raster images to print-DPI dimensions (<= 1400px longest side, auto-EXIF
 * oriented, JPEG quality 84 / PNG compression 8) before staging into the Typst workdir.
 * Falls back cleanly to original bytes when sharp is unavailable or the image is SVG/tiny.
 */
export async function stageOptimizedPrintMediaBytes(
  rawBytes: Uint8Array,
  ext: string,
  sharpLoader: () => Promise<SharpModuleFn | null> = loadDefaultSharp
): Promise<{ readonly bytes: Uint8Array; readonly downscaled: boolean }> {
  const normExt = ext.toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(normExt)) {
    return { bytes: rawBytes, downscaled: false };
  }
  try {
    const sharpFn = await sharpLoader();
    if (!sharpFn) {
      return { bytes: rawBytes, downscaled: false };
    }
    const inputBuf = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const meta = await sharpFn(inputBuf, { limitInputPixels: false }).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    const needsRotate = (meta.orientation ?? 1) > 1;
    if (w > 0 && h > 0 && w <= PRINT_DPI_MAX_EDGE_PX && h <= PRINT_DPI_MAX_EDGE_PX && !needsRotate) {
      return { bytes: rawBytes, downscaled: false };
    }
    let pipeline = sharpFn(inputBuf, { limitInputPixels: false }).rotate().resize({
      width: PRINT_DPI_MAX_EDGE_PX,
      height: PRINT_DPI_MAX_EDGE_PX,
      fit: 'inside',
      withoutEnlargement: true,
    });
    if (normExt === '.png') {
      pipeline = pipeline.png({ compressionLevel: PRINT_DPI_PNG_COMPRESSION });
    } else if (normExt === '.webp') {
      pipeline = pipeline.webp({ quality: PRINT_DPI_JPEG_QUALITY });
    } else {
      pipeline = pipeline.jpeg({ quality: PRINT_DPI_JPEG_QUALITY });
    }
    const outBuf = await pipeline.toBuffer();
    return { bytes: new Uint8Array(outBuf), downscaled: true };
  } catch {
    return { bytes: rawBytes, downscaled: false };
  }
}

export interface RunBookPublishOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly nowIso?: (() => string) | undefined;
  readonly typstCompile?: TypstCompileFn | undefined;
  readonly typstIntrospect?: TypstIntrospectFn | undefined;
}

interface BuildCheckResponse {
  readonly needsRebuild: boolean;
  readonly reason: string;
  readonly currentContentHash: string;
  readonly publishedContentHash: string | null;
  readonly engineVersion: string;
  readonly edition?: 'public' | 'private' | undefined;
}

interface PublishArtifactUploadItem {
  readonly artifactId: string;
  readonly format: 'portrait-pdf' | 'landscape-pdf' | 'epub';
  readonly kind: 'interior' | 'cover' | 'epub';
  readonly volumeNumber: number;
  readonly totalVolumes: number;
  readonly volumeTitle: string;
  readonly filename: string;
  readonly contentType: string;
  readonly pageCount?: number;
  readonly contentBase64: string;
}

function readDictString(dict: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const val = dict[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function readBundleMetaStrings(raw: unknown): { readonly title: string; readonly familyName: string } {
  if (typeof raw === 'object' && raw !== null && 'meta' in raw) {
    const meta = (raw as { readonly meta?: unknown }).meta;
    if (typeof meta === 'object' && meta !== null) {
      const rec = meta as Record<string, unknown>;
      const title = readDictString(rec, 'site_title') ?? 'Family History Archive';
      const familyName = readDictString(rec, 'family_name') ?? 'Family';
      return { title, familyName };
    }
  }
  return { title: 'Family History Archive', familyName: 'Family' };
}

function defaultSiteConfigFromBundle(bundle: ArchiveBundle): KinloomSiteConfig {
  const { title, familyName } = readBundleMetaStrings(bundle);
  return parseKinloomConfig({
    site: {
      title,
      familyName,
      description: 'Archival family history book',
      gedcomSourceName: 'KINLOOM_ARCHIVE',
    },
    branches: [],
  });
}

export const BOOK_PUBLISH_HELP = `Usage: kinloom book publish [options]

Poll Kinloom Server for archive or Typst engine changes, compile Portrait PDF,
Landscape PDF, and EPUB 3.0 from the unified Book IR, and upload artifacts to R2.

Options:
  --site-url <url>     Target Kinloom server URL (or KINLOOM_SITE_URL)
  --token <secret>     Book CI Publish bearer token (or KINLOOM_BOOK_CI_TOKEN)
  --repo <dir>         Compile from a local archive repository instead of fetching from server
  --data <dir>         Override local data/ directory when using --repo
  --out <dir>          Output directory for compiled files (default: dist-book-publish)
  --typst-bin <path>   Typst binary path (default: typst or KINLOOM_TYPST_BIN)
  --formats <list>     Comma-separated formats: portrait-pdf,landscape-pdf,epub
  --edition <mode>     Book edition: public or private (defaults to server mode with --site-url, or public with --repo)
  --force              Rebuild and upload even if content hash is unchanged
  --json               Emit structured JSON summary
  -h, --help           Show this help message`;

function parseBundleAndSiteConfigResponse(raw: unknown): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition?: 'public' | 'private' | undefined;
} {
  if (typeof raw === 'object' && raw !== null && 'bundle' in raw) {
    const envelope = raw as {
      readonly bundle: ArchiveBundle;
      readonly siteConfig?: unknown;
      readonly edition?: unknown;
    };
    const siteConfig =
      envelope.siteConfig !== undefined
        ? parseKinloomConfig(envelope.siteConfig)
        : defaultSiteConfigFromBundle(envelope.bundle);
    const edition =
      envelope.edition === 'private' || envelope.edition === 'public' ? envelope.edition : undefined;
    return { bundle: envelope.bundle, siteConfig, edition };
  }
  const bundle = raw as ArchiveBundle;
  return { bundle, siteConfig: defaultSiteConfigFromBundle(bundle) };
}

export async function runBookPublishSubcommand(
  args: readonly string[],
  ctx: KinloomCliPluginContext,
  options: RunBookPublishOptions = {}
): Promise<CliExitCode> {
  if (args.includes('-h') || args.includes('--help')) {
    ctx.io.stdout(BOOK_PUBLISH_HELP);
    return EXIT_OK;
  }

  const { values } = safeParseArgs({
    args,
    allowPositionals: false,
    options: {
      'site-url': { type: 'string' },
      token: { type: 'string' },
      repo: { type: 'string' },
      data: { type: 'string' },
      out: { type: 'string' },
      'typst-bin': { type: 'string', default: 'typst' },
      formats: { type: 'string', default: 'portrait-pdf,landscape-pdf,epub' },
      force: { type: 'boolean', default: false },
      edition: { type: 'string', default: 'public' },
      json: { type: 'boolean', default: false },
    },
  });

  const env = options.env ?? process.env;
  const siteUrl = (values['site-url']?.trim() || readDictString(env, 'KINLOOM_SITE_URL') || '').replace(
    /\/+$/,
    ''
  );
  const token = values.token?.trim() || readDictString(env, 'KINLOOM_BOOK_CI_TOKEN') || '';
  const typstBin = values['typst-bin']?.trim() || readDictString(env, 'KINLOOM_TYPST_BIN') || 'typst';
  const useTwoPassRealTypst = options.typstCompile === undefined;
  const runTwoPassFlow = useTwoPassRealTypst || options.typstIntrospect !== undefined;
  const typstCompile = options.typstCompile ?? defaultTypstCompile;
  const typstIntrospect = options.typstIntrospect ?? defaultTypstIntrospect;
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const force = Boolean(values.force);
  const hasExplicitEdition = args.some((a) => a === '--edition' || a.startsWith('--edition='));
  let edition: 'public' | 'private' = values.edition === 'private' ? 'private' : 'public';
  const requestedFormats = new Set(
    (values.formats ?? 'portrait-pdf,landscape-pdf,epub')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  let expectedContentHash: string | null = null;
  let serverDeclaredEdition: 'public' | 'private' | undefined;
  if (siteUrl) {
    if (!token) {
      throw new CliValidationError(
        'Publishing to a live Kinloom server requires --token <bearer> or KINLOOM_BOOK_CI_TOKEN.'
      );
    }
    const checkRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_BUILD_CHECK_ROUTE}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!checkRes.ok) {
      throw new CliValidationError(
        `Build check failed with HTTP ${checkRes.status}: ${await checkRes.text()}`
      );
    }
    const check = (await checkRes.json()) as BuildCheckResponse;
    expectedContentHash = check.currentContentHash;
    if (check.edition === 'private' || check.edition === 'public') {
      serverDeclaredEdition = check.edition;
      if (!hasExplicitEdition) {
        edition = check.edition;
      } else if (edition === 'private' && check.edition === 'public') {
        throw new CliValidationError(
          'Refusing to compile a private-edition book for a public Kinloom archive site.'
        );
      }
    }
    if (!check.needsRebuild && !force) {
      if (values.json) {
        ctx.io.stdout(
          JSON.stringify({ skipped: true, reason: check.reason, contentHash: check.currentContentHash })
        );
      } else {
        ctx.io.stdout(
          `Books are already up to date (${check.currentContentHash.slice(0, 16)}). Skipping rebuild.`
        );
      }
      return EXIT_OK;
    }
  }

  const outDir = path.resolve(ctx.cwd, values.out?.trim() || 'dist-book-publish');
  await mkdir(outDir, { recursive: true });
  const mediaRootDir = outDir;

  let bundle: ArchiveBundle;
  let siteConfig: KinloomSiteConfig;
  let localRepoDir: string | null = null;

  if (values.repo?.trim() || !siteUrl) {
    const repoDir = path.resolve(ctx.cwd, values.repo?.trim() || '.');
    localRepoDir = repoDir;
    const dataDirOverride = values.data?.trim() ? path.resolve(ctx.cwd, values.data.trim()) : undefined;
    const loaded = await loadLocalArchiveRepo(repoDir, {
      dataDirOverride,
      requireConfig: true,
      requirePeopleFile: true,
    });
    if (!loaded.siteConfig) {
      throw new CliValidationError(`Missing kinloom.config.yaml in ${repoDir}.`);
    }
    siteConfig = loaded.siteConfig;
    const nowIso = options.nowIso ? options.nowIso() : new Date().toISOString();
    const compiled = compileArchive({
      people: loaded.people,
      events: loaded.events,
      places: loaded.places,
      sources: loaded.sources,
      kinship: loaded.kinship,
      media: loaded.media,
      narratives: loaded.narratives,
      siteConfig,
      mode: edition,
      generatedAt: nowIso,
      referenceYear: Number.parseInt(nowIso.slice(0, 4), 10) || 2026,
      maxRevisionId: 1,
    });
    bundle = compiled.bundle;
  } else {
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
    let bundleRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_BUNDLE_ROUTE}`, {
      method: 'GET',
      headers,
    });
    if (bundleRes.status === 404 || bundleRes.status === 405) {
      bundleRes = await fetchImpl(`${siteUrl}/api/bundle`, {
        method: 'GET',
        headers,
      });
    }
    if (!bundleRes.ok) {
      throw new CliValidationError(`Failed to fetch archive bundle (HTTP ${bundleRes.status}).`);
    }
    const parsedPayload = parseBundleAndSiteConfigResponse(await bundleRes.json());
    bundle = parsedPayload.bundle;
    siteConfig = parsedPayload.siteConfig;
    if (parsedPayload.edition) {
      if (!hasExplicitEdition && !serverDeclaredEdition) {
        edition = parsedPayload.edition;
      } else if (hasExplicitEdition && edition === 'private' && parsedPayload.edition === 'public') {
        throw new CliValidationError(
          'Refusing to compile a private-edition book for a public Kinloom archive site.'
        );
      }
    }

    // Stage any downloadable archive media files into mediaRootDir for Typst & EPUB embedding
    for (const item of bundle.media ?? []) {
      const fileRef = item.file?.trim();
      if (!fileRef?.startsWith('/')) continue;
      const ext = path.extname(fileRef).toLowerCase();
      if (!['.jpg', '.jpeg', '.png', '.gif', '.svg'].includes(ext)) continue;
      const safeRel = fileRef.replace(/^\/+/, '');
      if (safeRel.includes('..')) continue;
      try {
        const mediaRes = await fetchImpl(`${siteUrl}${fileRef}`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
        });
        if (mediaRes.ok) {
          const dest = path.join(mediaRootDir, safeRel);
          await mkdir(path.dirname(dest), { recursive: true });
          const rawBytes = new Uint8Array(await mediaRes.arrayBuffer());
          const staged = await stageOptimizedPrintMediaBytes(rawBytes, ext);
          await writeFile(dest, staged.bytes);
        }
      } catch {
        // Degrade gracefully when individual remote media files cannot be fetched.
      }
    }
  }

  if (localRepoDir) {
    const candidateMedia = existsSync(path.join(localRepoDir, 'public', 'media'))
      ? path.join(localRepoDir, 'public', 'media')
      : existsSync(path.join(localRepoDir, 'media'))
        ? path.join(localRepoDir, 'media')
        : null;
    if (candidateMedia && path.resolve(candidateMedia) !== path.resolve(path.join(outDir, 'media'))) {
      const stagedRels = new Set<string>();
      for (const item of bundle.media ?? []) {
        const fileRef = item.file?.trim();
        if (!fileRef?.startsWith('/')) continue;
        const safeRel = fileRef.replace(/^\/+/, '');
        if (safeRel.includes('..') || stagedRels.has(safeRel)) continue;
        const subRel = safeRel.startsWith('media/') ? safeRel.slice('media/'.length) : safeRel;
        const srcAbs = path.join(candidateMedia, subRel);
        if (!existsSync(srcAbs)) continue;
        const destAbs = path.join(outDir, safeRel);
        await mkdir(path.dirname(destAbs), { recursive: true });
        const rawBytes = new Uint8Array(await readFile(srcAbs));
        const staged = await stageOptimizedPrintMediaBytes(rawBytes, path.extname(srcAbs));
        await writeFile(destAbs, staged.bytes);
        stagedRels.add(safeRel);
      }
    }
  }
  const typstRootDir = outDir;

  const resolveLocalFileAbs = (mediaFile: string): string | null => {
    if (!mediaFile?.startsWith('/')) return null;
    const rel = mediaFile.replace(/^\/+/, '');
    if (rel.includes('..')) return null;
    const abs = path.join(typstRootDir, rel);
    if (!existsSync(abs)) return null;
    return abs;
  };

  const resolveMediaPath = (mediaFile: string): string | null => {
    const abs = resolveLocalFileAbs(mediaFile);
    if (!abs) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.gif', '.svg'].includes(ext)) return null;
    return `/${path.relative(typstRootDir, abs).replaceAll(path.sep, '/')}`;
  };

  const resolveMediaAsset = (mediaFile: string): EpubResolvedMediaAsset | null => {
    const abs = resolveLocalFileAbs(mediaFile);
    if (!abs) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg'].includes(ext)) return null;
    return {
      bytes: new Uint8Array(readFileSync(abs)),
      mediaType: mimeForExtension(ext),
    };
  };

  const nowIso = options.nowIso ? options.nowIso() : new Date().toISOString();
  const artifactsToUpload: PublishArtifactUploadItem[] = [];

  const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
  for (const m of bundle.media ?? []) {
    if (!m.file) continue;
    const abs = resolveLocalFileAbs(m.file);
    if (!abs) continue;
    const dims = parseImageBytesDimensions(new Uint8Array(readFileSync(abs)));
    if (dims) {
      imageDimensionsByFile[m.file] = { widthPx: dims.width, heightPx: dims.height };
    }
  }

  const ir = await compileBookIr({
    bundle,
    siteConfig,
    options: {
      edition,
      includeLiving: edition === 'private',
      allowLivingPortraits: false,
      generatedAtIso: nowIso,
      imageDimensionsByFile,
    },
  });

  const pdfTargets: Array<{
    readonly format: 'portrait-pdf' | 'landscape-pdf';
    readonly trimPreset: 'quarto-8.5x11' | 'us-letter-landscape';
    readonly slug: string;
  }> = [];
  if (requestedFormats.has('portrait-pdf')) {
    pdfTargets.push({ format: 'portrait-pdf', trimPreset: 'quarto-8.5x11', slug: 'portrait' });
  }
  if (requestedFormats.has('landscape-pdf')) {
    pdfTargets.push({ format: 'landscape-pdf', trimPreset: 'us-letter-landscape', slug: 'landscape' });
  }

  for (const target of pdfTargets) {
    for (const vol of ir.volumes) {
      const base = `book-${target.slug}-v${vol.volumeNumber}`;
      const typPath = path.join(outDir, `${base}.typ`);
      const pdfPath = path.join(outDir, `${base}.pdf`);

      const cliBinding = 'hardcover-casewrap-glossy' as const;
      const cliPaperStock = '80lb-coated-white-color' as const;
      const pass1Source = emitTypstVolumeFromIr(ir, vol, {
        trimPreset: target.trimPreset,
        binding: cliBinding,
        paperStock: cliPaperStock,
        resolveMediaPath,
        imageDimensionsByFile,
      });
      await writeFile(typPath, pass1Source, 'utf8');

      let pdfBytes: Buffer | undefined;
      let inspectedPages = 0;

      if (!useTwoPassRealTypst) {
        await typstCompile({
          typstBin,
          inputPath: typPath,
          outputPath: pdfPath,
          rootDir: typstRootDir,
        });
        pdfBytes = await readFile(pdfPath);
        inspectedPages = inspectPdfPrepress(new Uint8Array(pdfBytes)).pageCount;
      }

      if (
        runTwoPassFlow &&
        (useTwoPassRealTypst || inspectedPages > 0 || options.typstIntrospect !== undefined)
      ) {
        let introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir });
        if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
          inspectedPages = introspected.totalPages;
        }
        let spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
        let openerBudgetScaleByPersonId: Record<string, number> | undefined;
        let openerRailBudgetScaleByPersonId: Record<string, number> | undefined;

        for (
          let healAttempt = 0;
          healAttempt < 2 && (spilledCols.mainSpilledIds.length > 0 || spilledCols.railSpilledIds.length > 0);
          healAttempt += 1
        ) {
          if (spilledCols.mainSpilledIds.length > 0) {
            openerBudgetScaleByPersonId = computeTightenedOpenerBudgetScales(
              spilledCols.mainSpilledIds,
              openerBudgetScaleByPersonId
            );
          }
          if (spilledCols.railSpilledIds.length > 0) {
            openerRailBudgetScaleByPersonId = computeTightenedOpenerBudgetScales(
              spilledCols.railSpilledIds,
              openerRailBudgetScaleByPersonId
            );
          }
          const healedPass1Source = emitTypstVolumeFromIr(ir, vol, {
            trimPreset: target.trimPreset,
            binding: cliBinding,
            paperStock: cliPaperStock,
            resolveMediaPath,
            imageDimensionsByFile,
            openerBudgetScaleByPersonId,
            openerRailBudgetScaleByPersonId,
          });
          await writeFile(typPath, healedPass1Source, 'utf8');
          if (!useTwoPassRealTypst) {
            await typstCompile({
              typstBin,
              inputPath: typPath,
              outputPath: pdfPath,
              rootDir: typstRootDir,
            });
            pdfBytes = await readFile(pdfPath);
            inspectedPages = inspectPdfPrepress(new Uint8Array(pdfBytes)).pageCount;
          }
          introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir });
          if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
            inspectedPages = introspected.totalPages;
          }
          spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
        }

        const tailAdj = computeContinuationTailAdjustments(
          introspected.layoutReport,
          target.trimPreset,
          inspectedPages > 0 ? inspectedPages : vol.estimatedPages
        );
        const contColBreakIndexByPersonId =
          Object.keys(tailAdj.contColBreakIndexByPersonId).length > 0
            ? tailAdj.contColBreakIndexByPersonId
            : undefined;
        const promotedFullWidthExhibitFigNumsByPersonId =
          Object.keys(tailAdj.promotedFullWidthExhibitFigNumsByPersonId).length > 0
            ? tailAdj.promotedFullWidthExhibitFigNumsByPersonId
            : undefined;
        const contBalancedTailStartIndexByPersonId =
          Object.keys(tailAdj.contBalancedTailStartIndexByPersonId).length > 0
            ? tailAdj.contBalancedTailStartIndexByPersonId
            : undefined;
        const contSplitLastParagraphByPersonId =
          Object.keys(tailAdj.contSplitLastParagraphByPersonId).length > 0
            ? tailAdj.contSplitLastParagraphByPersonId
            : undefined;
        if (
          contColBreakIndexByPersonId ||
          promotedFullWidthExhibitFigNumsByPersonId ||
          contBalancedTailStartIndexByPersonId ||
          contSplitLastParagraphByPersonId
        ) {
          const balancedPass1Source = emitTypstVolumeFromIr(ir, vol, {
            trimPreset: target.trimPreset,
            binding: cliBinding,
            paperStock: cliPaperStock,
            resolveMediaPath,
            imageDimensionsByFile,
            openerBudgetScaleByPersonId,
            openerRailBudgetScaleByPersonId,
            contColBreakIndexByPersonId,
            promotedFullWidthExhibitFigNumsByPersonId,
            contBalancedTailStartIndexByPersonId,
            contSplitLastParagraphByPersonId,
          });
          await writeFile(typPath, balancedPass1Source, 'utf8');
          if (!useTwoPassRealTypst) {
            await typstCompile({
              typstBin,
              inputPath: typPath,
              outputPath: pdfPath,
              rootDir: typstRootDir,
            });
            pdfBytes = await readFile(pdfPath);
            inspectedPages = inspectPdfPrepress(new Uint8Array(pdfBytes)).pageCount;
          }
          introspected = await typstIntrospect({ typstBin, typPath, rootDir: typstRootDir });
          if (typeof introspected.totalPages === 'number' && introspected.totalPages > 0) {
            inspectedPages = introspected.totalPages;
          }
        }

        const normalized = normalizeBookPageCount(inspectedPages > 0 ? inspectedPages : vol.estimatedPages);
        const pass2Source = emitTypstVolumeFromIr(ir, vol, {
          trimPreset: target.trimPreset,
          binding: cliBinding,
          paperStock: cliPaperStock,
          actualPageCount: normalized.finalPages,
          resolveMediaPath,
          imageDimensionsByFile,
          resolvedChartFolios: introspected.chartFolios,
          resolvedPersonPages: introspected.personPages,
          padLedgerPages: normalized.ledgerPages,
          padEvenVerso: normalized.versoPad,
          openerBudgetScaleByPersonId,
          openerRailBudgetScaleByPersonId,
          contColBreakIndexByPersonId,
          promotedFullWidthExhibitFigNumsByPersonId,
          contBalancedTailStartIndexByPersonId,
          contSplitLastParagraphByPersonId,
        });
        await writeFile(typPath, pass2Source, 'utf8');
        await typstCompile({
          typstBin,
          inputPath: typPath,
          outputPath: pdfPath,
          rootDir: typstRootDir,
        });
        const rawPass2Bytes = new Uint8Array(await readFile(pdfPath));
        if (useTwoPassRealTypst) {
          const spec = BOOK_TRIM_PRESETS[target.trimPreset];
          const bleedPt = inchesToPoints(INTERIOR_BLEED_IN);
          const fullW = inchesToPoints(spec.trimWidthIn + 2 * INTERIOR_BLEED_IN);
          const fullH = inchesToPoints(spec.trimHeightIn + 2 * INTERIOR_BLEED_IN);
          const stampedBytes = stampPdfPrepressBoxes(
            rawPass2Bytes,
            { x0: 0, y0: 0, x1: fullW, y1: fullH },
            { x0: bleedPt, y0: bleedPt, x1: fullW - bleedPt, y1: fullH - bleedPt }
          );
          await writeFile(pdfPath, stampedBytes);
          pdfBytes = Buffer.from(stampedBytes);
          inspectedPages = inspectPdfPrepress(stampedBytes).pageCount;
        } else {
          pdfBytes = Buffer.from(rawPass2Bytes);
          inspectedPages = inspectPdfPrepress(rawPass2Bytes).pageCount;
        }
      }
      if (!pdfBytes) {
        pdfBytes = await readFile(pdfPath);
      }

      const finalPageCount = inspectedPages > 0 ? inspectedPages : vol.estimatedPages;

      artifactsToUpload.push({
        artifactId: `${target.slug}-v${vol.volumeNumber}-interior`,
        format: target.format,
        kind: 'interior',
        volumeNumber: vol.volumeNumber,
        totalVolumes: vol.totalVolumes,
        volumeTitle: vol.volumeTitle,
        filename: `${base}.pdf`,
        contentType: 'application/pdf',
        pageCount: finalPageCount,
        contentBase64: pdfBytes.toString('base64'),
      });

      const coverBase = `${base}-cover`;
      const coverTypPath = path.join(outDir, `${coverBase}.typ`);
      const coverPdfPath = path.join(outDir, `${coverBase}.pdf`);
      const coverSource = emitTypstCoverFromIr(ir, vol, {
        trimPreset: target.trimPreset,
        binding: cliBinding,
        paperStock: cliPaperStock,
        actualPageCount: finalPageCount,
      });
      await writeFile(coverTypPath, coverSource, 'utf8');
      await typstCompile({
        typstBin,
        inputPath: coverTypPath,
        outputPath: coverPdfPath,
        rootDir: typstRootDir,
      });
      let coverBytes = await readFile(coverPdfPath);
      if (useTwoPassRealTypst) {
        const cDims = computeCoverDimensionsOffline({
          trimPreset: target.trimPreset,
          binding: cliBinding,
          paperStock: cliPaperStock,
          interiorPageCount: Math.max(24, Math.min(800, finalPageCount)),
        });
        const wrapPt = inchesToPoints(cDims.wrapAllowanceIn);
        const stampedCover = stampPdfPrepressBoxes(
          new Uint8Array(coverBytes),
          { x0: 0, y0: 0, x1: cDims.totalWidthPt, y1: cDims.totalHeightPt },
          {
            x0: wrapPt,
            y0: wrapPt,
            x1: cDims.totalWidthPt - wrapPt,
            y1: cDims.totalHeightPt - wrapPt,
          }
        );
        await writeFile(coverPdfPath, stampedCover);
        coverBytes = Buffer.from(stampedCover);
      }
      artifactsToUpload.push({
        artifactId: `${target.slug}-v${vol.volumeNumber}-cover`,
        format: target.format,
        kind: 'cover',
        volumeNumber: vol.volumeNumber,
        totalVolumes: vol.totalVolumes,
        volumeTitle: vol.volumeTitle,
        filename: `${coverBase}.pdf`,
        contentType: 'application/pdf',
        pageCount: 1,
        contentBase64: coverBytes.toString('base64'),
      });
    }
  }

  if (requestedFormats.has('epub')) {
    const epub = emitEpubFromBookIr(ir, {
      resolveMediaAsset,
      deflateRaw: (buf) => new Uint8Array(zlib.deflateRawSync(buf)),
    });
    const epubPath = path.join(outDir, 'book.epub');
    await writeFile(epubPath, epub.bytes);
    artifactsToUpload.push({
      artifactId: 'epub-complete',
      format: 'epub',
      kind: 'epub',
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: ir.title,
      filename: 'book.epub',
      contentType: 'application/epub+zip',
      contentBase64: Buffer.from(epub.bytes).toString('base64'),
    });
  }

  const contentHash = expectedContentHash ?? ir.contentHash;
  if (siteUrl) {
    const publishRes = await fetchImpl(`${siteUrl}${BOOK_PUBLISHING_ARTIFACTS_PUBLISH_ROUTE}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        contentHash,
        edition: ir.edition,
        engineVersion: ir.engineVersion,
        irSchemaVersion: ir.schemaVersion,
        totalPeople: ir.stats.includedPeople,
        totalVolumes: ir.volumes.length,
        publishedBy: readDictString(env, 'GITHUB_ACTIONS') === 'true' ? 'github-actions' : 'kinloom-cli',
        artifacts: artifactsToUpload,
      }),
    });
    if (!publishRes.ok) {
      throw new CliValidationError(
        `Artifact upload failed with HTTP ${publishRes.status}: ${await publishRes.text()}`
      );
    }
  }

  const summary = {
    skipped: false,
    uploaded: Boolean(siteUrl),
    edition: ir.edition,
    contentHash,
    totalPeople: ir.stats.includedPeople,
    totalVolumes: ir.volumes.length,
    artifactCount: artifactsToUpload.length,
    outDir,
  };
  if (values.json) {
    ctx.io.stdout(JSON.stringify(summary, null, 2));
  } else {
    ctx.io.stdout(
      `Published ${summary.artifactCount} book artifact(s) across ${summary.totalVolumes} volume(s) (${summary.totalPeople} ancestors, hash=${contentHash.slice(0, 16)}).`
    );
  }
  return EXIT_OK;
}
