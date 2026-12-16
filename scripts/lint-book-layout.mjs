#!/usr/bin/env node
/**
 * Rendered-PDF Layout Linter & Scorecard CLI for Kinloom Archival Books.
 *
 * Runs strictly one serialized, memory-capped (`MemoryMax=3G`) Typst process at a time.
 * Defaults to geometry-identical `--input kinloom-stub-images=true` so layout linting
 * never decodes hundreds of megabytes of full-resolution archival scans into RAM.
 *
 * Usage:
 *   node scripts/lint-book-layout.mjs --typ <path.typ> --pdf <path.pdf> [--root <dir>] [--trim quarto-8.5x11] [--out-json <file>] [--out-md <file>]
 *   node scripts/lint-book-layout.mjs --repo <archiveDir> --out <scratchDir> [--trim quarto-8.5x11] [--edition public|private] [--volume 1] [--chapter 1] [--sample-dossiers 6] [--full-media] [--pages 13-18]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadLocalArchiveRepo } from '../packages/cli/dist/commands/dataFiles.js';
import { runTypstSync } from '../packages/cli/dist/plugins/typstRunner.js';
import { compileArchive, parseKinloomConfigYaml } from '../packages/core/dist/index.js';
import {
  analyzeRenderedPdfLayout,
  BOOK_TRIM_PRESETS,
  compileBookIr,
  computeContinuationTailAdjustments,
  computeTightenedOpenerBudgetScales,
  emitTypstVolumeFromIr,
  extractSpilledOpenerColumns,
  formatLayoutScorecardMarkdown,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
} from '../packages/server/dist/index.js';

function findTypstBin(explicit) {
  const candidates = [
    explicit ?? '',
    process.env.KINLOOM_TYPST_BIN ?? '',
    'typst',
    path.join(os.homedir(), '.local', 'bin', 'typst'),
    '/usr/local/bin/typst',
  ];
  for (const cand of candidates) {
    if (!cand) continue;
    try {
      execFileSync(cand, ['--version'], { stdio: 'ignore' });
      return cand;
    } catch {
      // try next
    }
  }
  throw new Error('Typst CLI not found. Pass --typst-bin or install Typst 0.15.1 in ~/.local/bin/typst.');
}

function queryTypstExpression(typstBin, typPath, rootDir, expr, labelFallback) {
  const extraArgs = ['--input', 'kinloom-stub-images=true', ...(rootDir ? ['--root', rootDir] : [])];
  try {
    const out = runTypstSync(typstBin, ['eval', expr, '--in', typPath, ...extraArgs]);
    return JSON.parse(out);
  } catch {
    const out = runTypstSync(typstBin, [
      'query',
      typPath,
      labelFallback,
      '--field',
      'value',
      '--one',
      ...extraArgs,
    ]);
    return JSON.parse(out);
  }
}

function queryTypstIntrospection(typstBin, typPath, rootDir) {
  const extraArgs = ['--input', 'kinloom-stub-images=true', ...(rootDir ? ['--root', rootDir] : [])];
  try {
    const out = runTypstSync(typstBin, [
      'eval',
      '(pageMap: query(<kinloom-page-map>).first().value, layoutReport: query(<kinloom-layout-report>).first().value, totalPages: query(<kinloom-layout-report>).first().location().page())',
      '--in',
      typPath,
      ...extraArgs,
    ]);
    const parsed = JSON.parse(out);
    return {
      ...parseTypstPageMapEntries(parsed.pageMap),
      layoutReport: parsed.layoutReport ?? [],
      totalPages: typeof parsed.totalPages === 'number' ? parsed.totalPages : 0,
    };
  } catch {
    const rawMap = queryTypstExpression(
      typstBin,
      typPath,
      rootDir,
      'query(<kinloom-page-map>).first().value',
      '<kinloom-page-map>'
    );
    const rawLayout = queryTypstExpression(
      typstBin,
      typPath,
      rootDir,
      'query(<kinloom-layout-report>).first().value',
      '<kinloom-layout-report>'
    );
    const maxPhys = Array.isArray(rawLayout)
      ? rawLayout.reduce(
          (acc, el) => (typeof el?.physPage === 'number' ? Math.max(acc, el.physPage) : acc),
          0
        )
      : 0;
    return {
      ...parseTypstPageMapEntries(rawMap),
      layoutReport: rawLayout,
      totalPages: maxPhys,
    };
  }
}

function compileTypstPdf({ typstBin, typPath, pdfPath, rootDir, fullMedia, pages }) {
  const args = ['compile'];
  if (!fullMedia) {
    args.push('--input', 'kinloom-stub-images=true');
  }
  if (pages) {
    args.push('--pages', pages);
  }
  if (rootDir) {
    args.push('--root', rootDir);
  }
  args.push(typPath, pdfPath);
  runTypstSync(typstBin, args);
}

function lintCompiledPdf({
  typstBin,
  typPath,
  pdfPath,
  rootDir,
  trimPreset,
  expectedVolume,
  precomputedLayoutProbes,
}) {
  const layoutProbes =
    precomputedLayoutProbes ??
    queryTypstExpression(
      typstBin,
      typPath,
      rootDir,
      'query(<kinloom-layout-report>).first().value',
      '<kinloom-layout-report>'
    );
  const bboxLayoutXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  return analyzeRenderedPdfLayout({
    bboxLayoutXml,
    layoutProbes,
    trimPreset,
    expectedVolume,
  });
}

function sliceVolumeForSampling(vol, chapterNumber, sampleDossiers) {
  let chapters = vol.chapters;
  if (chapterNumber !== null) {
    chapters = chapters.filter((ch) => ch.number === chapterNumber);
  }
  if (sampleDossiers !== null && sampleDossiers > 0) {
    let remaining = sampleDossiers;
    const sampled = [];
    for (const ch of chapters) {
      if (remaining <= 0) break;
      const take = ch.people.slice(0, remaining);
      if (take.length > 0) {
        sampled.push({ ...ch, people: take });
        remaining -= take.length;
      }
    }
    chapters = sampled;
  }
  return {
    ...vol,
    chapters,
    // Omit massive full-archive back-matter when sampling a subset of chapters/dossiers
    ...(chapterNumber !== null || (sampleDossiers !== null && sampleDossiers > 0)
      ? { galleryPlates: [], photoPlates: [], indexEntries: [] }
      : {}),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      typ: { type: 'string' },
      pdf: { type: 'string' },
      root: { type: 'string' },
      repo: { type: 'string' },
      out: { type: 'string' },
      trim: { type: 'string', default: 'quarto-8.5x11' },
      edition: { type: 'string', default: 'public' },
      volume: { type: 'string' },
      chapter: { type: 'string' },
      'sample-dossiers': { type: 'string' },
      pages: { type: 'string' },
      'full-media': { type: 'boolean', default: false },
      'typst-bin': { type: 'string' },
      'out-json': { type: 'string' },
      'out-md': { type: 'string' },
      'no-pass2': { type: 'boolean', default: false },
      'fail-on-error': { type: 'boolean', default: false },
    },
  });

  const trimPreset = values.trim;
  if (!(trimPreset in BOOK_TRIM_PRESETS)) {
    throw new Error(`Unknown trim preset: ${trimPreset}`);
  }
  const typstBin = findTypstBin(values['typst-bin']);

  if (values.typ && values.pdf) {
    const sc = lintCompiledPdf({
      typstBin,
      typPath: path.resolve(values.typ),
      pdfPath: path.resolve(values.pdf),
      rootDir: values.root ? path.resolve(values.root) : path.dirname(path.resolve(values.typ)),
      trimPreset,
    });
    const md = formatLayoutScorecardMarkdown(sc, path.basename(values.pdf));
    if (values['out-json']) fs.writeFileSync(values['out-json'], JSON.stringify(sc, null, 2));
    if (values['out-md']) fs.writeFileSync(values['out-md'], `${md}\n`);
    console.log(md);
    if (values['fail-on-error'] && !sc.passed) process.exit(1);
    return;
  }

  if (!values.repo) {
    throw new Error('Provide either --typ + --pdf or --repo <archiveDir> --out <scratchDir>.');
  }

  const repoDir = path.resolve(values.repo);
  const outDir = path.resolve(values.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-lint-')));
  fs.mkdirSync(outDir, { recursive: true });

  const mediaCandidate = fs.existsSync(path.join(repoDir, 'public', 'media'))
    ? path.join(repoDir, 'public', 'media')
    : fs.existsSync(path.join(repoDir, 'media'))
      ? path.join(repoDir, 'media')
      : null;
  const mediaLink = path.join(outDir, 'media');
  if (mediaCandidate && !fs.existsSync(mediaLink)) {
    fs.symlinkSync(mediaCandidate, mediaLink);
  }

  const loaded = await loadLocalArchiveRepo(repoDir, {
    requireConfig: false,
    requirePeopleFile: true,
  });
  let siteConfig = loaded.siteConfig;
  if (!siteConfig) {
    const fallbackConfigPath = path.join(repoDir, 'data', 'kinloom.config.yaml');
    if (!fs.existsSync(fallbackConfigPath)) {
      throw new Error(`Missing kinloom.config.yaml in ${repoDir} or ${fallbackConfigPath}`);
    }
    siteConfig = parseKinloomConfigYaml(fs.readFileSync(fallbackConfigPath, 'utf8'));
  }
  const edition = values.edition === 'private' ? 'private' : 'public';
  const nowIso = '2026-12-13T00:00:00.000Z';
  const { bundle } = compileArchive({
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
    referenceYear: 2026,
    maxRevisionId: 1,
  });

  const resolveMediaPath = (mediaFile) => {
    if (!mediaFile?.startsWith('/')) return null;
    const rel = mediaFile.replace(/^\/+/, '');
    const abs = path.join(outDir, rel);
    if (!fs.existsSync(abs)) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!['.jpg', '.jpeg', '.png', '.gif', '.svg'].includes(ext)) return null;
    return `/${rel}`;
  };

  const imageDimensionsByFile = {};
  for (const m of bundle.media ?? []) {
    if (!m.file) continue;
    const rel = m.file.replace(/^\/+/, '');
    const abs = path.join(outDir, rel);
    if (!fs.existsSync(abs)) continue;
    const dims = parseImageBytesDimensions(new Uint8Array(fs.readFileSync(abs)));
    if (dims) imageDimensionsByFile[m.file] = { widthPx: dims.width, heightPx: dims.height };
  }

  const ir = await compileBookIr({
    bundle,
    siteConfig,
    options: {
      edition,
      includeLiving: edition === 'private',
      allowLivingPortraits: edition === 'private',
      generatedAtIso: nowIso,
      imageDimensionsByFile,
    },
  });

  const targetVolNum = values.volume ? Number.parseInt(values.volume, 10) : null;
  const targetChapterNum = values.chapter ? Number.parseInt(values.chapter, 10) : null;
  const sampleDossiers = values['sample-dossiers'] ? Number.parseInt(values['sample-dossiers'], 10) : null;
  const isSampled = targetChapterNum !== null || (sampleDossiers !== null && sampleDossiers > 0);
  const effectiveIr = isSampled ? { ...ir, gazetteer: [], endnotes: [] } : ir;
  const volumes = (
    targetVolNum ? effectiveIr.volumes.filter((v) => v.volumeNumber === targetVolNum) : effectiveIr.volumes
  ).map((v) => (isSampled ? sliceVolumeForSampling(v, targetChapterNum, sampleDossiers) : v));

  const allScorecards = [];
  const mdChunks = [];

  for (const vol of volumes) {
    const base = `book-${trimPreset}-v${vol.volumeNumber}`;
    const typPath = path.join(outDir, `${base}.typ`);
    const pdfPath = path.join(outDir, `${base}.pdf`);

    const pass1Src = emitTypstVolumeFromIr(effectiveIr, vol, {
      trimPreset,
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      resolveMediaPath,
      imageDimensionsByFile,
    });
    fs.writeFileSync(typPath, pass1Src, 'utf8');

    let precomputedLayoutProbes;

    if (values['no-pass2']) {
      compileTypstPdf({
        typstBin,
        typPath,
        pdfPath,
        rootDir: outDir,
        fullMedia: values['full-media'],
        pages: values.pages,
      });
    } else {
      let introspected = queryTypstIntrospection(typstBin, typPath, outDir);
      let inspectedPages = introspected.totalPages;
      let spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
      let openerBudgetScaleByPersonId;
      let openerRailBudgetScaleByPersonId;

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
        console.error(
          `[lint-book-layout] Self-healing spilled opener(s) on attempt ${healAttempt + 1}: main=${JSON.stringify(openerBudgetScaleByPersonId ?? {})} rail=${JSON.stringify(openerRailBudgetScaleByPersonId ?? {})}`
        );
        const healedSrc = emitTypstVolumeFromIr(effectiveIr, vol, {
          trimPreset,
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          resolveMediaPath,
          imageDimensionsByFile,
          openerBudgetScaleByPersonId,
          openerRailBudgetScaleByPersonId,
        });
        fs.writeFileSync(typPath, healedSrc, 'utf8');
        introspected = queryTypstIntrospection(typstBin, typPath, outDir);
        inspectedPages = introspected.totalPages;
        spilledCols = extractSpilledOpenerColumns(introspected.layoutReport);
      }

      const tailAdj = computeContinuationTailAdjustments(
        introspected.layoutReport,
        trimPreset,
        inspectedPages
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
      const totalTailAdjustments =
        Object.keys(tailAdj.contColBreakIndexByPersonId).length +
        Object.keys(tailAdj.promotedFullWidthExhibitFigNumsByPersonId).length +
        Object.keys(tailAdj.contBalancedTailStartIndexByPersonId).length +
        Object.keys(tailAdj.contSplitLastParagraphByPersonId).length;
      if (totalTailAdjustments > 0) {
        console.error(
          `[lint-book-layout] Balancing ${totalTailAdjustments} partial final 2-column continuation tail(s).`
        );
        const balancedSrc = emitTypstVolumeFromIr(effectiveIr, vol, {
          trimPreset,
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          resolveMediaPath,
          imageDimensionsByFile,
          openerBudgetScaleByPersonId,
          openerRailBudgetScaleByPersonId,
          contColBreakIndexByPersonId,
          promotedFullWidthExhibitFigNumsByPersonId,
          contBalancedTailStartIndexByPersonId,
          contSplitLastParagraphByPersonId,
        });
        fs.writeFileSync(typPath, balancedSrc, 'utf8');
        introspected = queryTypstIntrospection(typstBin, typPath, outDir);
        inspectedPages = introspected.totalPages;
      }

      const norm = normalizeBookPageCount(inspectedPages);
      const pass2Src = emitTypstVolumeFromIr(effectiveIr, vol, {
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        actualPageCount: norm.finalPages,
        resolveMediaPath,
        imageDimensionsByFile,
        resolvedChartFolios: introspected.chartFolios,
        resolvedPersonPages: introspected.personPages,
        padLedgerPages: norm.ledgerPages,
        padEvenVerso: norm.versoPad,
        openerBudgetScaleByPersonId,
        openerRailBudgetScaleByPersonId,
        contColBreakIndexByPersonId,
        promotedFullWidthExhibitFigNumsByPersonId,
        contBalancedTailStartIndexByPersonId,
        contSplitLastParagraphByPersonId,
      });
      fs.writeFileSync(typPath, pass2Src, 'utf8');
      compileTypstPdf({
        typstBin,
        typPath,
        pdfPath,
        rootDir: outDir,
        fullMedia: values['full-media'],
        pages: values.pages,
      });
      // Always extract layout probes from the final Pass-2 `.typ` (never reuse Pass-1 probes,
      // because Pass-2 folio injection and trailing verso padding can shift page boundaries).
      precomputedLayoutProbes = undefined;
    }

    if (values.pages) {
      console.error(
        `[lint-book-layout] Exported page subset ${values.pages} to ${pdfPath}; skipping full-book lint.`
      );
      continue;
    }

    const sc = lintCompiledPdf({
      typstBin,
      typPath,
      pdfPath,
      rootDir: outDir,
      trimPreset,
      expectedVolume: vol,
      precomputedLayoutProbes,
    });
    allScorecards.push({ volumeNumber: vol.volumeNumber, volumeTitle: vol.volumeTitle, scorecard: sc });
    mdChunks.push(formatLayoutScorecardMarkdown(sc, `${vol.volumeTitle} (${trimPreset})`));
  }

  if (allScorecards.length > 0) {
    const combinedMd = mdChunks.join('\n\n');
    if (values['out-json']) fs.writeFileSync(values['out-json'], JSON.stringify(allScorecards, null, 2));
    if (values['out-md']) fs.writeFileSync(values['out-md'], `${combinedMd}\n`);
    console.log(combinedMd);

    if (values['fail-on-error'] && allScorecards.some((x) => !x.scorecard.passed)) {
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
