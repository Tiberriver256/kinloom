#!/usr/bin/env node
/**
 * Rendered-PDF Layout Linter & Scorecard CLI for Kinloom Archival Books.
 *
 * Usage:
 *   node scripts/lint-book-layout.mjs --typ <path.typ> --pdf <path.pdf> [--root <dir>] [--trim quarto-8.5x11] [--out-json <file>] [--out-md <file>]
 *   node scripts/lint-book-layout.mjs --repo <archiveDir> --out <scratchDir> [--trim quarto-8.5x11] [--edition public|private] [--volume 1]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadLocalArchiveRepo } from '../packages/cli/dist/commands/dataFiles.js';
import { compileArchive, parseKinloomConfigYaml } from '../packages/core/dist/index.js';
import {
  analyzeRenderedPdfLayout,
  BOOK_TRIM_PRESETS,
  compileBookIr,
  computeTightenedOpenerBudgetScales,
  emitTypstVolumeFromIr,
  extractSpilledOpenerPersonIds,
  formatLayoutScorecardMarkdown,
  inspectPdfPrepress,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
} from '../packages/server/dist/index.js';

function findTypstBin(explicit) {
  const candidates = [
    explicit ?? '',
    process.env['KINLOOM_TYPST_BIN'] ?? '',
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
  const rootArgs = rootDir ? ['--root', rootDir] : [];
  try {
    const out = execFileSync(typstBin, ['eval', expr, '--in', typPath, ...rootArgs], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch {
    const out = execFileSync(
      typstBin,
      ['query', typPath, labelFallback, '--field', 'value', '--one', ...rootArgs],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }
    );
    return JSON.parse(out);
  }
}

function queryTypstIntrospection(typstBin, typPath, rootDir) {
  const rootArgs = rootDir ? ['--root', rootDir] : [];
  try {
    const out = execFileSync(
      typstBin,
      [
        'eval',
        '(pageMap: query(<kinloom-page-map>).first().value, layoutReport: query(<kinloom-layout-report>).first().value)',
        '--in',
        typPath,
        ...rootArgs,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      }
    );
    const parsed = JSON.parse(out);
    return {
      ...parseTypstPageMapEntries(parsed.pageMap),
      layoutReport: parsed.layoutReport ?? [],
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
    return {
      ...parseTypstPageMapEntries(rawMap),
      layoutReport: rawLayout,
    };
  }
}

function lintCompiledPdf({ typstBin, typPath, pdfPath, rootDir, trimPreset, expectedVolume }) {
  const layoutProbes = queryTypstExpression(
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
  const volumes = targetVolNum ? ir.volumes.filter((v) => v.volumeNumber === targetVolNum) : ir.volumes;

  const allScorecards = [];
  const mdChunks = [];

  for (const vol of volumes) {
    const base = `book-${trimPreset}-v${vol.volumeNumber}`;
    const typPath = path.join(outDir, `${base}.typ`);
    const pdfPath = path.join(outDir, `${base}.pdf`);

    const pass1Src = emitTypstVolumeFromIr(ir, vol, {
      trimPreset,
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      resolveMediaPath,
    });
    fs.writeFileSync(typPath, pass1Src, 'utf8');
    execFileSync(typstBin, ['compile', '--root', outDir, typPath, pdfPath], {
      stdio: 'pipe',
      maxBuffer: 64 * 1024 * 1024,
    });

    if (!values['no-pass2']) {
      let inspectedPages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(pdfPath))).pageCount;
      let introspected = queryTypstIntrospection(typstBin, typPath, outDir);
      let spilledIds = extractSpilledOpenerPersonIds(introspected.layoutReport);
      let openerBudgetScaleByPersonId;

      for (let healAttempt = 0; healAttempt < 2 && spilledIds.length > 0; healAttempt += 1) {
        openerBudgetScaleByPersonId = computeTightenedOpenerBudgetScales(
          spilledIds,
          openerBudgetScaleByPersonId
        );
        console.error(
          `[lint-book-layout] Self-healing ${spilledIds.length} spilled opener(s) on attempt ${healAttempt + 1}: ${JSON.stringify(openerBudgetScaleByPersonId)}`
        );
        const healedSrc = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          resolveMediaPath,
          openerBudgetScaleByPersonId,
        });
        fs.writeFileSync(typPath, healedSrc, 'utf8');
        execFileSync(typstBin, ['compile', '--root', outDir, typPath, pdfPath], {
          stdio: 'pipe',
          maxBuffer: 64 * 1024 * 1024,
        });
        inspectedPages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(pdfPath))).pageCount;
        introspected = queryTypstIntrospection(typstBin, typPath, outDir);
        spilledIds = extractSpilledOpenerPersonIds(introspected.layoutReport);
      }

      const norm = normalizeBookPageCount(inspectedPages);
      const pass2Src = emitTypstVolumeFromIr(ir, vol, {
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        actualPageCount: norm.finalPages,
        resolveMediaPath,
        resolvedChartFolios: introspected.chartFolios,
        resolvedPersonPages: introspected.personPages,
        padLedgerPages: norm.ledgerPages,
        padEvenVerso: norm.versoPad,
        openerBudgetScaleByPersonId,
      });
      fs.writeFileSync(typPath, pass2Src, 'utf8');
      execFileSync(typstBin, ['compile', '--root', outDir, typPath, pdfPath], {
        stdio: 'pipe',
        maxBuffer: 64 * 1024 * 1024,
      });
    }

    const sc = lintCompiledPdf({
      typstBin,
      typPath,
      pdfPath,
      rootDir: outDir,
      trimPreset,
      expectedVolume: vol,
    });
    allScorecards.push({ volumeNumber: vol.volumeNumber, volumeTitle: vol.volumeTitle, scorecard: sc });
    mdChunks.push(formatLayoutScorecardMarkdown(sc, `${vol.volumeTitle} (${trimPreset})`));
  }

  const combinedMd = mdChunks.join('\n\n');
  if (values['out-json']) fs.writeFileSync(values['out-json'], JSON.stringify(allScorecards, null, 2));
  if (values['out-md']) fs.writeFileSync(values['out-md'], `${combinedMd}\n`);
  console.log(combinedMd);

  if (values['fail-on-error'] && allScorecards.some((x) => !x.scorecard.passed)) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
