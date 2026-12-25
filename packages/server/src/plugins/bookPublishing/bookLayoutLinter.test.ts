import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrNarrativeBlock,
  type BookIrPersonDossier,
  type BookIrVolume,
  compileArchive,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  type SourceRecord,
} from '@kinloom/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildSyntheticArchetypeFixture } from '../../testing/syntheticArchetypeFixture.js';
import { runTypstBoundedSync } from '../../testing/typstTestRunner.js';
import {
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  sanitizeNarrativeProseJargon,
  stripRawArchivalJargon,
} from './bookArchivalText.js';
import { splitArchivalPlateCaption } from './bookBackMatter.js';
import { formatEvidenceExplainedSource } from './bookCitations.js';
import { parseImageBytesDimensions } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { formatInlineProofCaption, renderMarkdownBlocksWithProofs } from './bookMarkdownProofs.js';
import { formatDisplayRegisterNumber } from './bookPersonFormatting.js';
import { formatArchivalDate } from './bookTypography.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import { computeTrimLiveTextArea, normalizeBookPageCount } from './geometry.js';
import {
  analyzeRenderedPdfLayout,
  computeBalancedContinuationBreaks,
  computeContinuationTailAdjustments,
  computeTightenedOpenerBudgetScales,
  extractSpilledOpenerColumns,
  extractSpilledOpenerPersonIds,
  formatLayoutScorecardMarkdown,
  type LayoutScorecard,
  parsePdftotextBboxLayout,
  parseTypstLayoutProbes,
} from './layoutLinter.js';
import { inspectPdfPrepress } from './pdfEngine.js';
import { BOOK_TRIM_PRESET_IDS, type BookTrimPresetId } from './types.js';
import {
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  parseTypstPageMapEntries,
  resolveVolumeDisplayTitle,
  splitParagraphBlockForBudget,
} from './typstEmitter.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const DEMO_ROOT = path.join(REPO_ROOT, 'examples/demo');
const DEMO_DATA_DIR = path.join(DEMO_ROOT, 'data');
const DEMO_PUBLIC_DIR = path.join(DEMO_ROOT, 'public');
const GENERATED_AT_ISO = '2026-12-13T00:00:00.000Z';

function findOptionalBinary(candidates: readonly string[]): string | null {
  for (const bin of candidates) {
    if (!bin) continue;
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

const TYPST_BIN = findOptionalBinary([
  process.env['KINLOOM_TYPST_BIN'] ?? '',
  'typst',
  path.join(os.homedir(), '.local', 'bin', 'typst'),
  '/usr/local/bin/typst',
]);

function hasPdftotext(): boolean {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const HAS_REAL_LAYOUT_TOOLCHAIN = Boolean(TYPST_BIN) && hasPdftotext();

function queryTypstReport(
  typstBin: string,
  typPath: string,
  rootDir: string,
  expr: string,
  label: string,
  stubImages = true
): unknown {
  const inputArgs = stubImages ? ['--input', 'kinloom-stub-images=true'] : [];
  try {
    const out = runTypstBoundedSync(typstBin, [
      'eval',
      expr,
      '--in',
      typPath,
      ...inputArgs,
      '--root',
      rootDir,
    ]);
    return JSON.parse(out);
  } catch {
    const out = runTypstBoundedSync(typstBin, [
      'query',
      typPath,
      label,
      '--field',
      'value',
      '--one',
      ...inputArgs,
      '--root',
      rootDir,
    ]);
    return JSON.parse(out);
  }
}

function compileAndLintTypstVolume(params: {
  readonly typSource: string;
  readonly trimPreset: BookTrimPresetId;
  readonly expectedVolume?: BookIrVolume | undefined;
  readonly mediaSourceDir?: string | undefined;
  readonly extraFiles?: Readonly<Record<string, Uint8Array>> | undefined;
  readonly stubImages?: boolean | undefined;
}): LayoutScorecard {
  if (!TYPST_BIN) {
    throw new Error('Typst binary is required to run rendered-PDF layout linting.');
  }
  const useStubImages = params.stubImages ?? Boolean(params.mediaSourceDir);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-layout-lint-'));
  try {
    if (params.mediaSourceDir && fs.existsSync(params.mediaSourceDir)) {
      fs.symlinkSync(params.mediaSourceDir, path.join(tmpDir, 'media'));
    }
    if (params.extraFiles) {
      for (const [relPath, bytes] of Object.entries(params.extraFiles)) {
        const dest = path.join(tmpDir, relPath.replace(/^\/+/, ''));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, bytes);
      }
    }
    const typPath = path.join(tmpDir, 'book.typ');
    const pdfPath = path.join(tmpDir, 'book.pdf');
    fs.writeFileSync(typPath, params.typSource, 'utf8');
    const compileArgs = [
      'compile',
      ...(useStubImages ? ['--input', 'kinloom-stub-images=true'] : []),
      '--root',
      tmpDir,
      typPath,
      pdfPath,
    ];
    runTypstBoundedSync(TYPST_BIN, compileArgs);
    const layoutProbes = queryTypstReport(
      TYPST_BIN,
      typPath,
      tmpDir,
      'query(<kinloom-layout-report>).first().value',
      '<kinloom-layout-report>',
      useStubImages
    );
    const bboxLayoutXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    return analyzeRenderedPdfLayout({
      bboxLayoutXml,
      layoutProbes,
      trimPreset: params.trimPreset,
      expectedVolume: params.expectedVolume,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const SYNTHETIC_VOCAB = [
  'harbor',
  'township',
  'parish',
  'ledger',
  'homestead',
  'orchard',
  'millpond',
  'cemetery',
  'courthouse',
  'register',
  'almanac',
  'merchant',
  'surveyor',
  'blacksmith',
  'schoolhouse',
  'granary',
  'meadow',
  'valley',
  'creek',
  'crossing',
  'deed',
  'probate',
  'inventory',
  'chronicle',
  'steamboat',
  'turnpike',
  'ferryman',
  'carpenter',
  'prairie',
  'timberland',
  'settlement',
  'congregation',
  'municipal',
  'county',
  'boundary',
  'milestone',
  'correspondence',
  'archive',
  'documentary',
  'provenance',
];

const COMPOUND_NON_ENGLISH_WORDS = [
  'Kirchenbuchführung',
  'Standesamtsregister',
  'Landwirtschaftsgesellschaft',
  'Östergötland',
  'Södermanlands',
  'Bürgermeisteramt',
  'Västergötland',
  'Gemeindeverwaltung',
];

function buildSyntheticSentence(
  seed: number,
  wordCount: number,
  opts?: { readonly nonEnglish?: boolean; readonly footnoteStorm?: boolean }
): string {
  const words: string[] = [];
  let state = (Math.imul(seed, 2654435761) ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < wordCount; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    if (opts?.nonEnglish && i % 7 === 3) {
      words.push(COMPOUND_NON_ENGLISH_WORDS[state % COMPOUND_NON_ENGLISH_WORDS.length] ?? 'Kirchenbuch');
    } else {
      words.push(SYNTHETIC_VOCAB[state % SYNTHETIC_VOCAB.length] ?? 'archive');
    }
  }
  const first = words[0] ?? 'Archive';
  words[0] = first.slice(0, 1).toUpperCase() + first.slice(1);
  let sentence = `${words.join(' ')}.`;
  if (opts?.footnoteStorm) {
    const base = (seed % 10) + 1;
    sentence = sentence.replace(/\.$/, `.[${base},${base + 1},${base + 2},${base + 3},${base + 4}]`);
  }
  return sentence;
}

function buildSyntheticParagraph(
  seed: number,
  targetWords: number,
  opts?: { readonly nonEnglish?: boolean; readonly footnoteStorm?: boolean; readonly marker?: string }
): string {
  const sentences: string[] = [];
  let remaining = targetWords;
  let sIdx = 0;
  while (remaining > 0) {
    const chunk = Math.min(remaining, 16 + ((seed + sIdx * 7) % 10));
    sentences.push(buildSyntheticSentence(seed * 997 + sIdx * 131 + remaining * 17, chunk, opts));
    remaining -= chunk;
    sIdx += 1;
  }
  const prefix = opts?.marker ? `${opts.marker} ` : '';
  return `${prefix}${sentences.join(' ')}`;
}

// 1x1 solid PNG valid bytes for synthetic portraits and tall/wide exhibits
function makeSyntheticPng(width: number, height: number): Uint8Array {
  // Minimal valid SVG is rendered cleanly by Typst too; use SVG via bytes or valid PNG via minimal uncompressed zlib.
  // Actually Typst supports `.svg` in `resolveMediaPath`! Generating crisp SVG exhibits with exact aspect ratios is deterministic and tiny.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#DDD4C3" stroke="#8A6B3E" stroke-width="6"/><text x="50%" y="50%" text-anchor="middle" font-size="24" fill="#1B2A4A">${width}x${height}</text></svg>`;
  return new TextEncoder().encode(svg);
}

interface AdversarialScenarioConfig {
  readonly seed: number;
  readonly style:
    | 'wall-of-text-900'
    | 'long-4x350'
    | 'micro-30x1'
    | 'footnote-storm'
    | 'mixed-adversarial'
    | 'exhibit-quote-event-gauntlet';
  readonly childCount: number;
  readonly spouseCount: number;
  readonly eventCount: number;
  readonly includePortrait: boolean;
  readonly includeExhibits: boolean;
  readonly includeBlockquotes: boolean;
  readonly includeConsecutiveHeadings: boolean;
  readonly nonEnglish: boolean;
}

function buildAdversarialSyntheticBundle(cfg: AdversarialScenarioConfig): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly extraFiles: Record<string, Uint8Array>;
} {
  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  const events: ArchiveEvent[] = [];
  const media: MediaItem[] = [];
  const extraFiles: Record<string, Uint8Array> = {};
  const sources: SourceRecord[] = [];

  for (let s = 1; s <= 18; s += 1) {
    sources.push({
      id: `src-${s}`,
      citation: `Synthetic Archival Register Volume ${s}, Cedar County Court Records, Folio ${100 + s}`,
      author: `Cedar County Clerk`,
      source_type: 'vital_record',
    } as unknown as SourceRecord);
  }

  const places: Place[] = [
    {
      id: 'pl-cedar',
      name: 'Cedar Valley, Cedar County, Iowa',
      lat: 42.12,
      lng: -92.34,
      summary: 'Synthetic agricultural valley settlement documented in county registers.',
    } as unknown as Place,
    {
      id: 'pl-oak',
      name: 'Oak Ridge, Mercer County, Illinois',
      lat: 41.21,
      lng: -90.75,
      summary: 'Synthetic prairie market town and township seat.',
    } as unknown as Place,
  ];

  const subjectId = 'per_subject_01';
  people.push({
    id: subjectId,
    slug: subjectId,
    full_name: 'Sidney Evelyn Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    birth_edtf: '1884-02-03',
    death_edtf: '1976-06-20',
    is_living: false,
    lineage_group: 'ancestor',
    primary_place_id: 'pl-cedar',
  } as unknown as Person);

  // Parents
  for (let p = 1; p <= 2; p += 1) {
    const pid = `per_parent_${p}`;
    people.push({
      id: pid,
      slug: pid,
      full_name: p === 1 ? 'Arthur William Jones' : 'Martha Helen Garcia',
      given_name: p === 1 ? 'Arthur' : 'Martha',
      surname: p === 1 ? 'Jones' : 'Garcia',
      alt_names: [],
      sex: p === 1 ? 'M' : 'F',
      birth_edtf: `${1855 + p}-05-12`,
      death_edtf: `${1930 + p}-09-14`,
      is_living: false,
      lineage_group: 'ancestor',
      primary_place_id: 'pl-cedar',
    } as unknown as Person);
    kinship.push({
      id: `kin_par_${p}`,
      parent_id: pid,
      child_id: subjectId,
      relation: 'parent',
    } as unknown as KinshipEdge);
  }

  // Spouses
  for (let sp = 1; sp <= cfg.spouseCount; sp += 1) {
    const spId = `per_spouse_${sp}`;
    people.push({
      id: spId,
      slug: spId,
      full_name: `Alex Thomas Morgan ${sp}`,
      given_name: 'Alex',
      surname: 'Morgan',
      alt_names: [],
      sex: 'M',
      birth_edtf: `${1880 + sp}-04-10`,
      death_edtf: `${1945 + sp * 8}-11-01`,
      is_living: false,
      lineage_group: 'allied',
      primary_place_id: 'pl-oak',
    } as unknown as Person);
    kinship.push({
      id: `kin_sp_${sp}`,
      person_a_id: subjectId,
      person_b_id: spId,
      relation: 'spouse',
      start_edtf: `${1904 + sp * 10}-06-15`,
    } as unknown as KinshipEdge);
  }

  // Children (up to 16)
  for (let c = 1; c <= cfg.childCount; c += 1) {
    const cid = `per_child_${String(c).padStart(2, '0')}`;
    people.push({
      id: cid,
      slug: cid,
      full_name: `Jordan Child${c} Morgan`,
      given_name: `Jordan`,
      surname: 'Morgan',
      alt_names: [],
      sex: c % 2 === 0 ? 'F' : 'M',
      birth_edtf: `${1905 + c}-03-${String((c % 25) + 1).padStart(2, '0')}`,
      death_edtf: `${1978 + (c % 20)}-08-10`,
      is_living: false,
      lineage_group: 'shared_kin',
      primary_place_id: 'pl-cedar',
    } as unknown as Person);
    kinship.push({
      id: `kin_ch_${c}`,
      parent_id: subjectId,
      child_id: cid,
      relation: 'parent',
    } as unknown as KinshipEdge);
  }

  if (cfg.includePortrait) {
    extraFiles['/media/portrait-sidney.svg'] = makeSyntheticPng(320, 400);
    media.push({
      id: 'med-portrait-sidney',
      kind: 'portrait',
      person_id: subjectId,
      file: '/media/portrait-sidney.svg',
      caption: 'Studio portrait of Sidney Evelyn Jones in Cedar Valley, circa 1924',
      date_edtf: '1924',
    } as unknown as MediaItem);
  }

  if (cfg.includeExhibits) {
    extraFiles['/media/exhibit-wide.svg'] = makeSyntheticPng(600, 320);
    extraFiles['/media/exhibit-tall.svg'] = makeSyntheticPng(260, 440);
    media.push(
      {
        id: 'med-ex-wide',
        kind: 'document',
        person_id: subjectId,
        file: '/media/exhibit-wide.svg',
        caption: 'Cedar County register extract showing township parcel boundaries and household roster.',
        date_edtf: '1910',
        source_id: 'src-1',
      } as unknown as MediaItem,
      {
        id: 'med-ex-tall',
        kind: 'document',
        person_id: subjectId,
        file: '/media/exhibit-tall.svg',
        caption: 'Tall archival parish column scan documenting confirmation and family residence entries.',
        date_edtf: '1918',
        source_id: 'src-2',
      } as unknown as MediaItem
    );
    if (cfg.style === 'exhibit-quote-event-gauntlet') {
      extraFiles['/media/exhibit-wide-2.svg'] = makeSyntheticPng(640, 290);
      extraFiles['/media/exhibit-tall-2.svg'] = makeSyntheticPng(240, 460);
      media.push(
        {
          id: 'med-ex-wide-2',
          kind: 'document',
          person_id: subjectId,
          file: '/media/exhibit-wide-2.svg',
          caption: 'Wide county probate ledger sheet listing homestead divisions and executor bonds.',
          date_edtf: '1926',
          source_id: 'src-3',
        } as unknown as MediaItem,
        {
          id: 'med-ex-tall-2',
          kind: 'document',
          person_id: subjectId,
          file: '/media/exhibit-tall-2.svg',
          caption: 'Tall cemetery monument survey record for the Cedar Valley family burial plot.',
          date_edtf: '1934',
          source_id: 'src-4',
        } as unknown as MediaItem
      );
    }
  }

  // Construct adversarial narrative body
  const mdBlocks: string[] = [];
  const fnOpts = { nonEnglish: cfg.nonEnglish, footnoteStorm: cfg.style === 'footnote-storm' };

  if (cfg.style === 'wall-of-text-900') {
    mdBlocks.push('## Early Years and Regional Settlement');
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 1, 210, { ...fnOpts, marker: 'Alpha opening narrative:' })
    );
    mdBlocks.push('## Extended Archival Chronicle');
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 2, 900, { ...fnOpts, marker: 'Beta massive paragraph:' })
    );
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 3, 240, { ...fnOpts, marker: 'Gamma closing chronicle:' })
    );
  } else if (cfg.style === 'long-4x350') {
    mdBlocks.push('## Pioneer Heritage in Cedar County');
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 10, 190, { ...fnOpts, marker: 'Opening heritage section:' })
    );
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 11, 180, { ...fnOpts, marker: 'Second opener paragraph:' })
    );
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 12, 175, { ...fnOpts, marker: 'Third opener paragraph:' })
    );
    mdBlocks.push('## Childhood, Schooling, and Community Ties');
    for (let i = 0; i < 4; i += 1) {
      if (i === 2) mdBlocks.push('## Midcentury Relocation and Later Decades');
      mdBlocks.push(
        buildSyntheticParagraph(cfg.seed + 20 + i * 7, 340, {
          ...fnOpts,
          footnoteStorm: true,
          marker: `Continuation chapter ${i + 1}:`,
        })
      );
    }
    mdBlocks.push(
      buildSyntheticParagraph(cfg.seed + 99, 160, { ...fnOpts, marker: 'Final testament summary:' })
    );
  } else if (cfg.style === 'micro-30x1') {
    mdBlocks.push('## Chronological Register Notes');
    for (let i = 0; i < 30; i += 1) {
      if (i > 0 && i % 10 === 0) {
        mdBlocks.push(`## Decade Segment ${i / 10}`);
      }
      mdBlocks.push(
        buildSyntheticParagraph(cfg.seed + 200 + i, 22, { ...fnOpts, marker: `Entry ${i + 1}:` })
      );
    }
  } else if (cfg.style === 'exhibit-quote-event-gauntlet') {
    // Long scholarly citations with slash chains and 64-char hashes to exercise breakable endnotes and token wrapping
    for (let s = 1; s <= 12; s += 1) {
      sources[s - 1] = {
        id: `src-${s}`,
        citation:
          `Cedar County Archival Register Series ${s}, Catalog 1202017/1202021/1202023/1202125/1202008/1202127/1202011/1202143 ` +
          `(digest 4481b1c4cbd3b3dcca9b8157da050571f3307cd4a2ce6a26a80cd2a5752929c1): ` +
          `${'Detailed documentary provenance transcript confirming land tenure, household rolls, and probate witnesses across Cedar Valley townships. '.repeat(s % 3 === 0 ? 14 : 3)}`,
        author: 'Cedar County Clerk',
        source_type: 'vital_record',
      } as unknown as SourceRecord;
    }

    mdBlocks.push('## Opening Homestead Record');
    mdBlocks.push(
      `${buildSyntheticParagraph(cfg.seed + 501, 185, fnOpts)} They remained married for thirty-eight years, two months, and twenty-five days.`
    );
    mdBlocks.push(
      `${buildSyntheticParagraph(cfg.seed + 502, 195, fnOpts)} Both branches shared great-grandfather Arthur Jones and great-great-grandfather Thomas Jones.`
    );
    mdBlocks.push('## Consecutive Subheading One');
    mdBlocks.push('## Consecutive Subheading Two');
    mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 503, 55, fnOpts)}`);
    mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 504, 60, fnOpts)}`);
    for (let i = 0; i < 6; i += 1) {
      if (i === 2) {
        mdBlocks.push('## Mid-Century Probate Transition');
        mdBlocks.push('## Estate Settlement & Deeds');
      }
      const suffix =
        i === 5
          ? ' Repository audit metadata confirms `archive_record_id` and `portrait_url` remain `null`.'
          : '';
      mdBlocks.push(
        `${buildSyntheticParagraph(cfg.seed + 510 + i * 13, 250, {
          ...fnOpts,
          footnoteStorm: true,
        })}${suffix}`
      );
      if (i === 1 || i === 4) {
        mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 550 + i, 52, fnOpts)}`);
        mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 560 + i, 48, fnOpts)}`);
      }
    }
  } else {
    // footnote-storm or mixed-adversarial
    mdBlocks.push('## Primary Archival Record');
    mdBlocks.push(buildSyntheticParagraph(cfg.seed + 301, 200, { ...fnOpts, footnoteStorm: true }));
    mdBlocks.push(buildSyntheticParagraph(cfg.seed + 302, 220, { ...fnOpts, footnoteStorm: true }));
    if (cfg.includeConsecutiveHeadings) {
      mdBlocks.push('## Consecutive Section Header Alpha');
      mdBlocks.push('## Consecutive Subheader Beta');
    }
    if (cfg.includeBlockquotes) {
      mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 303, 65, fnOpts)}`);
    }
    for (let i = 0; i < 5; i += 1) {
      if (i % 2 === 1) mdBlocks.push(`## Documentary Phase ${i}`);
      mdBlocks.push(
        buildSyntheticParagraph(cfg.seed + 310 + i * 11, 260, {
          ...fnOpts,
          footnoteStorm: true,
        })
      );
      if (cfg.includeBlockquotes && i === 2) {
        mdBlocks.push(`> ${buildSyntheticParagraph(cfg.seed + 390, 55, fnOpts)}`);
      }
    }
  }

  const narratives: Narrative[] = [
    {
      id: 'nar-subject',
      slug: 'nar-subject',
      subject_person_id: subjectId,
      person_ids: [subjectId],
      event_ids: [],
      place_ids: ['pl-cedar', 'pl-oak'],
      media_ids: cfg.includeExhibits
        ? cfg.style === 'exhibit-quote-event-gauntlet'
          ? ['med-ex-wide', 'med-ex-tall', 'med-ex-wide-2', 'med-ex-tall-2']
          : ['med-ex-wide', 'med-ex-tall']
        : [],
      source_ids: sources.map((s) => s.id),
      tags: [],
      title: 'Biographical Chronicle of Sidney Evelyn Jones',
      body_md: mdBlocks.join('\n\n'),
    } as unknown as Narrative,
  ];

  for (let e = 0; e < cfg.eventCount; e += 1) {
    const yr = 1884 + Math.min(90, Math.floor((e * 90) / Math.max(1, cfg.eventCount)));
    events.push({
      id: `ev-subj-${e + 1}`,
      participants: [{ person_id: subjectId, role: 'subject' }],
      scope: 'personal',
      event_kind: 'point_event',
      category: e === 0 ? 'birth' : e === cfg.eventCount - 1 ? 'death' : 'residence',
      title:
        e === 0
          ? 'Birth of Sidney Evelyn Jones'
          : e === cfg.eventCount - 1
            ? 'Death of Sidney Evelyn Jones'
            : `Documented Census & Township Register Entry #${e + 1}`,
      edtf_date: `${yr}-04-15`,
      place_id: e % 2 === 0 ? 'pl-cedar' : 'pl-oak',
      sources: [{ source_id: `src-${(e % 12) + 1}`, confidence: e % 3 === 0 ? 'medium' : 'high' }],
    } as unknown as ArchiveEvent);
  }

  const siteConfig = {
    site: {
      title: 'Cedar Valley Synthetic Family Archive',
      subtitle: 'Adversarial Layout Stress Monograph',
      description: 'Synthetic test archive for Typst book layout invariants',
      base_url: 'https://archive.example.com',
      mode: 'public',
    },
    branches: [{ id: 'main', label: 'Jones-Morgan Synthetic Line' }],
    lineageSections: [
      {
        id: 'sec_main',
        title: 'Jones & Morgan Generations',
        branchId: 'main',
        lineageGroups: ['ancestor', 'shared_kin', 'allied'],
      },
    ],
  } as unknown as KinloomSiteConfig;

  const bundle: ArchiveBundle = {
    schemaVersion: 1,
    generatedAt: GENERATED_AT_ISO,
    people,
    events,
    places,
    sources,
    media,
    narratives,
    kinship,
    residence_spans: [],
  } as unknown as ArchiveBundle;

  return { bundle, siteConfig, extraFiles };
}

function loadDemoArchive() {
  const readYaml = (file: string) => fs.readFileSync(path.join(DEMO_DATA_DIR, file), 'utf8');
  const siteConfig = parseKinloomConfigYaml(readYaml('kinloom.config.yaml'));
  const rawPeople = parsePeopleYaml(readYaml('people.yaml'));
  const rawPlaces = parsePlacesYaml(readYaml('places.yaml'));
  const rawSources = parseSourcesYaml(readYaml('sources.yaml'));
  const rawKinship = parseKinshipYaml(readYaml('kinship.yaml'));
  const rawEvents = parseEventsYaml(readYaml('events.yaml'));
  const rawMedia = parseMediaYaml(readYaml('media.yaml'));
  const rawNarratives = parseNarrativesYaml(readYaml('narratives.yaml'));
  const referenceYear = siteConfig.privacy.referenceYear ?? 2026;

  const { bundle } = compileArchive({
    people: rawPeople,
    events: rawEvents,
    places: rawPlaces,
    sources: rawSources,
    kinship: rawKinship,
    media: rawMedia,
    narratives: rawNarratives,
    siteConfig,
    mode: 'public',
    version: '0.2.0-test',
    generatedAt: GENERATED_AT_ISO,
    referenceYear,
  });

  const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
  for (const item of rawMedia) {
    if (!item.file?.startsWith('/media/')) continue;
    const abs = path.join(DEMO_PUBLIC_DIR, item.file.slice(1));
    if (!fs.existsSync(abs)) continue;
    const dims = parseImageBytesDimensions(new Uint8Array(fs.readFileSync(abs)));
    if (dims) imageDimensionsByFile[item.file] = { widthPx: dims.width, heightPx: dims.height };
  }

  return { siteConfig, bundle, referenceYear, imageDimensionsByFile };
}

describe('Rendered-PDF Layout Linter Unit Contracts', () => {
  it('parses pdftotext -bbox-layout XML and Typst layout probes cleanly', () => {
    const xml = `<!DOCTYPE html><html><body><doc>
      <page width="630.0" height="810.0">
        <flow><block><line xMin="72.0" yMin="75.0" xMax="300.0" yMax="87.0">
          <word xMin="72.0" yMin="75.0" xMax="120.0" yMax="87.0">Hello&amp;amp;</word>
          <word xMin="124.0" yMin="75.0" xMax="180.0" yMax="87.0">&#65;&#x42;</word>
        </line></block></flow>
      </page>
    </doc></body></html>`;
    const pages = parsePdftotextBboxLayout(xml);
    expect(pages.length).toBe(1);
    expect(pages[0]?.lines[0]?.words[0]?.text).toBe('Hello&amp;');
    expect(pages[0]?.lines[0]?.words[1]?.text).toBe('AB');

    expect(parseTypstLayoutProbes(null)).toEqual([]);
    const probes = parseTypstLayoutProbes([
      null,
      { val: { kind: 'unknown-kind' }, physPage: 1 },
      {
        val: { kind: 'dossier-opener-start', id: 'p1', name: 'Sidney' },
        physPage: 2,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
    ]);
    expect(probes.length).toBe(1);
    expect(probes[0]?.kind).toBe('dossier-opener-start');
  });

  it('flags OPENER_SPILL, SPARSE_INTERMEDIATE_PAGE, ORPHAN_PROSE_PAGE, STRANDED_HEADING, EMPTY_CONTINUED_PAGE, MARGIN_BLEED, BBOX_OVERLAP, and TEXT_CONSERVATION defects', () => {
    // Craft a synthetic 5-page bbox XML demonstrating every violation class
    const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]) =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
        .map(
          (w, i) =>
            `<word xMin="${x1 + i * 35}" yMin="${y1}" xMax="${x1 + i * 35 + 30}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;

    const xml = `<doc>
      <page width="630" height="810">
        ${mkLine(72, 74, 290, 86, ['Sidney', 'Jones', 'opened', 'homestead', 'ledger', 'here'])}
        ${mkLine(230, 120, 260, 132, ['CrossingRail'])}
        ${mkLine(72, 74, 290, 86, ['Sidney', 'Jones', 'opened', 'homestead', 'ledger', 'here'])}
      </page>
      <page width="630" height="810">
        ${mkLine(72, 74, 250, 86, ['Spilled', 'opener', 'tail'])}
      </page>
      <page width="630" height="810">
        ${mkLine(72, 42, 300, 52, ['SIDNEY', '(CONTINUED)'])}
        ${mkLine(72, 74, 300, 86, ['Sidney', '(continued)'])}
        ${mkLine(72, 100, 290, 112, ['Short', 'sparse', 'intermediate', 'prose', 'line'])}
        ${mkLine(72, 700, 290, 712, ['STRANDED', 'HEAD'])}
      </page>
      <page width="630" height="810">
        ${mkLine(72, 42, 300, 52, ['SIDNEY', '(CONTINUED)'])}
        ${mkLine(72, 74, 300, 86, ['Sidney', '(continued)'])}
      </page>
      <page width="630" height="810">
        ${mkLine(10, 74, 625, 86, ['BleedWord'])}
        ${mkLine(72, 110, 250, 122, ['Final', 'orphan', 'prose'])}
      </page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p1', name: 'Sidney Jones' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 72,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p1' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 200 },
      { val: { kind: 'dossier-opener-main-end', id: 'p1' }, physPage: 2, bodyPage: 2, xPt: 250, yPt: 120 },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p1', cols: 2 },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 72,
      },
      { val: { kind: 'subheading', text: 'STRANDED HEAD' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 700 },
      { val: { kind: 'dossier-cont-prose-end', id: 'p1' }, physPage: 5, bodyPage: 5, xPt: 72, yPt: 122 },
      { val: { kind: 'dossier-end', id: 'p1' }, physPage: 5, bodyPage: 5, xPt: 72, yPt: 122 },
    ];

    const expectedVolume = {
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'Test',
      yearSpan: '1884–1976',
      personRangeLabel: 'Sidney Jones',
      personCount: 1,
      estimatedPages: 5,
      chapters: [
        {
          number: 1,
          title: 'Chapter I',
          people: [
            {
              id: 'p1',
              displayName: 'Sidney Jones',
              lifespan: '1884–1976',
              biographyParagraphs: [
                'Sidney Jones opened homestead ledger here with complete historical documentation.',
                'Completely missing paragraph that was dropped during typesetting and must trigger conservation.',
              ],
              narrativeBlocks: [
                {
                  kind: 'paragraph',
                  plainText: 'Sidney Jones opened homestead ledger here',
                  runs: [{ kind: 'text', text: 'Sidney Jones opened homestead ledger here' }],
                },
                {
                  kind: 'paragraph',
                  plainText:
                    'Completely missing paragraph that was dropped during typesetting and must trigger conservation.',
                  runs: [],
                },
              ],
              events: [],
              parentNames: [],
              spouseNames: [],
              childNames: [],
            },
          ],
        },
      ],
      photoPlates: [],
    } as unknown as BookIrVolume;

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume,
    });

    const codes = new Set(sc.violations.map((v) => v.code));
    expect(codes.has('OPENER_SPILL')).toBe(true);
    expect(codes.has('SPARSE_INTERMEDIATE_PAGE')).toBe(true);
    expect(codes.has('ORPHAN_PROSE_PAGE')).toBe(true);
    expect(codes.has('STRANDED_HEADING')).toBe(true);
    expect(codes.has('EMPTY_CONTINUED_PAGE')).toBe(true);
    expect(codes.has('MARGIN_BLEED')).toBe(true);
    expect(codes.has('BBOX_OVERLAP')).toBe(true);
    expect(codes.has('TEXT_CONSERVATION_MISSING')).toBe(true);
    expect(codes.has('TEXT_CONSERVATION_DUPLICATE')).toBe(true);
    expect(sc.passed).toBe(false);

    const md = formatLayoutScorecardMarkdown(sc, 'Synthetic Failure Matrix');
    expect(md).toContain('FAIL');
    expect(md).toContain('OPENER_SPILL');
  });

  it('extracts spilled opener person IDs and computes step-wise tightened Pass-2 scales (0.84 -> 0.72 -> 0.65)', () => {
    const probes = [
      { val: { kind: 'dossier-opener-start', id: 'p_ok', name: 'Alex Garcia' }, physPage: 5, bodyPage: 1 },
      { val: { kind: 'dossier-opener-rail-end', id: 'p_ok' }, physPage: 5, bodyPage: 1 },
      { val: { kind: 'dossier-opener-main-end', id: 'p_ok' }, physPage: 5, bodyPage: 1 },
      {
        val: { kind: 'dossier-opener-start', id: 'p_spill', name: 'Sidney Jones' },
        physPage: 6,
        bodyPage: 2,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p_spill' }, physPage: 6, bodyPage: 2 },
      { val: { kind: 'dossier-opener-main-end', id: 'p_spill' }, physPage: 7, bodyPage: 3 },
    ];
    const spilled = extractSpilledOpenerPersonIds(probes);
    expect(spilled).toEqual(['p_spill']);

    const pass1Heal = computeTightenedOpenerBudgetScales(spilled);
    expect(pass1Heal).toEqual({ p_spill: 0.84 });

    const pass2Retry = computeTightenedOpenerBudgetScales(spilled, pass1Heal);
    expect(pass2Retry).toEqual({ p_spill: 0.72 });

    const floorStep = computeTightenedOpenerBudgetScales(spilled, pass2Retry);
    expect(floorStep).toEqual({ p_spill: 0.65 });
  });

  it('computes balanced Pass-2 #colbreak() indices for lopsided final 2-column continuation tails while respecting sticky headings and exhibits', () => {
    const probes = [
      // Dossier 1: multi-page 2-col continuation ending with col1 ~430pt full and col2 empty on page 4.
      // Item 2 is a sticky subheading at y=280; item 3 is its following paragraph at y=300 (must NOT break between 2 and 3).
      // Breaking at item 2 (y=280, linearY=222 vs endS=430 -> col1=222, col2=208) is optimal.
      {
        val: { kind: 'dossier-opener-start', id: 'p_bal', name: 'Sidney Jones' },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_bal', cols: 2 },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal', idx: 0, sticky: false, isFloat: false },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal', idx: 1, sticky: false, isFloat: false },
        physPage: 4,
        bodyPage: 4,
        xPt: 72,
        yPt: 150,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal', idx: 2, sticky: true, isFloat: false },
        physPage: 4,
        bodyPage: 4,
        xPt: 72,
        yPt: 280,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal', idx: 3, sticky: false, isFloat: false },
        physPage: 4,
        bodyPage: 4,
        xPt: 72,
        yPt: 300,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_bal' }, physPage: 4, bodyPage: 4, xPt: 72, yPt: 488 },
      { val: { kind: 'dossier-cont-prose-end', id: 'p_bal' }, physPage: 4, bodyPage: 4, xPt: 72, yPt: 488 },
      { val: { kind: 'dossier-end', id: 'p_bal' }, physPage: 4, bodyPage: 4, xPt: 72, yPt: 600 },
      // Dossier 2: final page carries a floating exhibit -> must skip balancing
      {
        val: { kind: 'dossier-opener-start', id: 'p_ex', name: 'Alex Garcia' },
        physPage: 5,
        bodyPage: 5,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_ex', cols: 2 },
        physPage: 6,
        bodyPage: 6,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'cont-item', id: 'p_ex', idx: 0, sticky: false, isFloat: false },
        physPage: 6,
        bodyPage: 6,
        xPt: 72,
        yPt: 58,
      },
      {
        val: { kind: 'cont-item', id: 'p_ex', idx: 1, sticky: false, isFloat: false },
        physPage: 7,
        bodyPage: 7,
        xPt: 72,
        yPt: 260,
      },
      {
        val: { kind: 'exhibit', figNum: 1, variant: 'continuation' },
        physPage: 7,
        bodyPage: 7,
        xPt: 320,
        yPt: 60,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_ex' }, physPage: 7, bodyPage: 7, xPt: 72, yPt: 460 },
      { val: { kind: 'dossier-cont-prose-end', id: 'p_ex' }, physPage: 7, bodyPage: 7, xPt: 72, yPt: 460 },
      { val: { kind: 'dossier-end', id: 'p_ex' }, physPage: 7, bodyPage: 7, xPt: 72, yPt: 480 },
    ];

    expect(computeBalancedContinuationBreaks(probes, 'quarto-8.5x11', 120)).toEqual({ p_bal: 2 });
    expect(computeBalancedContinuationBreaks(probes, 'trade-6x9', 120)).toEqual({});

    // Never insert a Pass-2 column break immediately after a sticky subheading
    const stickyOnlyProbes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_sticky', name: 'William Mercer' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_sticky', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'cont-item', id: 'p_sticky', idx: 0, sticky: false, isFloat: false },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'cont-item', id: 'p_sticky', idx: 1, sticky: true, isFloat: false },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_sticky', idx: 2, sticky: false, isFloat: false },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 98,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_sticky' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 460 },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_sticky' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 470,
      },
      { val: { kind: 'dossier-end', id: 'p_sticky' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 520 },
    ];
    expect(computeBalancedContinuationBreaks(stickyOnlyProbes, 'quarto-8.5x11', 120)).toEqual({});

    // Never insert a Pass-2 #colbreak() that strands 4-11 lines (~52pt) in Column 1 beside 43 lines (~448pt) in Column 2
    const lopsidedTailProbes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_lop', name: 'Clara Mercer' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_lop', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'cont-item', id: 'p_lop', idx: 0, sticky: false, isFloat: false },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'cont-item', id: 'p_lop', idx: 1, sticky: false, isFloat: false },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 60,
      },
      {
        val: { kind: 'cont-item', id: 'p_lop', idx: 2, sticky: false, isFloat: false },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 112,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_lop' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 560 },
      { val: { kind: 'dossier-cont-prose-end', id: 'p_lop' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 565 },
      { val: { kind: 'dossier-end', id: 'p_lop' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 580 },
    ];
    expect(computeBalancedContinuationBreaks(lopsidedTailProbes, 'quarto-8.5x11', 120)).toEqual({});
  });

  it('flags TITLE_LEADING_PUNCTUATION, TITLE_LINE_COLLISION, ORPHANED_COLUMN_HEADING, COLUMN_IMBALANCE, and OPENER_UNDERFILL_WASTE', () => {
    const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]) =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
        .map(
          (w, i) =>
            `<word xMin="${x1 + i * 24}" yMin="${y1}" xMax="${x1 + i * 24 + 20}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;

    const col2Prose = Array.from({ length: 14 }, (_, idx) =>
      mkLine(333, 68 + idx * 12, 565, 79 + idx * 12, ['Continuation', 'body', 'line', String(idx + 1)])
    ).join('\n');

    const xml = `<doc>
      <page width="630" height="810">
        ${mkLine(180, 316, 440, 350, ['Alder', 'Family', 'Archive'])}
        ${mkLine(200, 339, 420, 373, ['—', 'Volume', 'I', 'of', 'III'])}
      </page>
      <page width="630" height="810">
        ${mkLine(250, 74, 540, 86, ['William', 'Mercer', 'opener', 'line', 'one'])}
        ${mkLine(250, 90, 540, 102, ['William', 'Mercer', 'opener', 'line', 'two'])}
        ${mkLine(250, 106, 540, 118, ['William', 'Mercer', 'opener', 'line', 'three'])}
        ${mkLine(250, 122, 540, 134, ['William', 'Mercer', 'opener', 'line', 'four'])}
      </page>
      <page width="630" height="810">
        ${mkLine(72, 68, 266, 76, ['WIDOWHOOD', 'IN', 'PLEASANT', 'TOWNSHIP', 'AND', 'THE'])}
        ${mkLine(72, 76, 237, 85, ['MICHIGAN', 'MIGRATION', 'LINK', '(1880-1906)'])}
        ${col2Prose}
        ${mkLine(72, 490, 210, 499, ['CHRONOLOGICAL', 'LIFE', 'EVENTS'])}
        ${mkLine(72, 504, 110, 512, ['1828'])}
      </page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_defect', name: 'William Mercer' },
        physPage: 2,
        bodyPage: 1,
        xPt: 72,
        yPt: 69,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_defect' },
        physPage: 2,
        bodyPage: 1,
        xPt: 72,
        yPt: 220,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_defect' },
        physPage: 2,
        bodyPage: 1,
        xPt: 250,
        yPt: 134,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_defect', cols: 2 },
        physPage: 3,
        bodyPage: 2,
        xPt: 72,
        yPt: 69.5,
      },
      {
        val: {
          kind: 'subheading',
          text: 'WIDOWHOOD IN PLEASANT TOWNSHIP AND THE MICHIGAN MIGRATION LINK (1880-1906)',
        },
        physPage: 3,
        bodyPage: 2,
        xPt: 72,
        yPt: 69.5,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_defect' },
        physPage: 3,
        bodyPage: 2,
        xPt: 72,
        yPt: 492,
      },
      { val: { kind: 'dossier-events-start', id: 'p_defect' }, physPage: 3, bodyPage: 2, xPt: 72, yPt: 492 },
      { val: { kind: 'dossier-events-end', id: 'p_defect' }, physPage: 3, bodyPage: 2, xPt: 72, yPt: 560 },
      { val: { kind: 'dossier-end', id: 'p_defect' }, physPage: 3, bodyPage: 2, xPt: 72, yPt: 560 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });

    const codes = new Set(sc.violations.map((v) => v.code));
    expect(codes.has('TITLE_LEADING_PUNCTUATION')).toBe(true);
    expect(codes.has('TITLE_LINE_COLLISION')).toBe(true);
    expect(codes.has('ORPHANED_COLUMN_HEADING')).toBe(true);
    expect(codes.has('COLUMN_IMBALANCE')).toBe(true);
    expect(codes.has('OPENER_UNDERFILL_WASTE')).toBe(true);
    expect(sc.titleLeadingPunctuation).toBe(1);
    expect(sc.titleLineCollisions).toBe(1);
    expect(sc.orphanedColumnHeadings).toBe(1);
    expect(sc.columnImbalances).toBe(1);
    expect(sc.openerUnderfillWastes).toBe(1);
    expect(sc.passed).toBe(false);
  });

  it('flags BROKEN_CROSS_REF_PUNCTUATION, catches OPENER_UNDERFILL_WASTE even when the continuation page carries an exhibit, and separates rail vs main opener spills', () => {
    const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]) =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
        .map(
          (w, i) =>
            `<word xMin="${x1 + i * 24}" yMin="${y1}" xMax="${x1 + i * 24 + 20}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;

    // Page 1: frontispiece with broken cross-ref punctuation (`· .`, `see p. .`, and empty `()`)
    const p1Lines = [
      mkLine(120, 480, 420, 492, ['PIDs', 'AA11-BBB)', '·', '.']),
      mkLine(120, 500, 420, 512, ['Cross', 'reference', 'see', 'p.', '.']),
      mkLine(120, 520, 420, 532, ['Descendant', 'link', '()']),
    ];
    // Page 2: opener ending at y=266 (~30% filled, >65% void) while Page 3 has BOTH an exhibit AND 12 prose lines
    const p2Lines = Array.from({ length: 12 }, (_, idx) =>
      mkLine(260, 100 + idx * 14, 540, 112 + idx * 14, ['Opener', 'narrative', `line${idx}`])
    );
    const p3Lines = [
      mkLine(72, 100, 290, 112, ['FIG.', '3', 'Archival', 'scan']),
      ...Array.from({ length: 12 }, (_, idx) =>
        mkLine(72, 260 + idx * 14, 300, 272 + idx * 14, ['Continuation', 'narrative', 'prose', `line${idx}`])
      ),
    ];

    const xml = `<doc>
      <page width="630" height="810">${p1Lines.join('')}</page>
      <page width="630" height="810">${p2Lines.join('')}</page>
      <page width="630" height="810">${p3Lines.join('')}</page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_ex_underfill', name: 'Rachel Mercer' },
        physPage: 2,
        bodyPage: 1,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_ex_underfill' },
        physPage: 2,
        bodyPage: 1,
        xPt: 72,
        yPt: 400,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_ex_underfill' },
        physPage: 2,
        bodyPage: 1,
        xPt: 260,
        yPt: 270,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_ex_underfill', cols: 2 },
        physPage: 3,
        bodyPage: 2,
        xPt: 72,
        yPt: 90,
      },
      {
        val: { kind: 'exhibit', figNum: 3, variant: 'continuation' },
        physPage: 3,
        bodyPage: 2,
        xPt: 72,
        yPt: 100,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_ex_underfill' },
        physPage: 3,
        bodyPage: 2,
        xPt: 300,
        yPt: 440,
      },
      { val: { kind: 'dossier-end', id: 'p_ex_underfill' }, physPage: 3, bodyPage: 2, xPt: 300, yPt: 450 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      actualPageCount: 24,
    });

    expect(sc.brokenCrossRefPunctuation).toBe(3);
    expect(sc.openerUnderfillWastes).toBe(1);
    expect(
      sc.violations.some((v) => v.code === 'OPENER_UNDERFILL_WASTE' && v.ownerId === 'p_ex_underfill')
    ).toBe(true);
    expect(sc.ruleCoverage['OPENER_UNDERFILL_WASTE']).toEqual({ evaluated: 1, skipped: 0 });
    expect(sc.ruleCoverage['BROKEN_CROSS_REF_PUNCTUATION']).toEqual({ evaluated: 3, skipped: 0 });
    expect(sc.ruleCoverage['COLUMN_IMBALANCE']).toEqual({ evaluated: 1, skipped: 0 });
    expect(sc.ruleCoverage['TEXT_CONSERVATION']).toEqual({ evaluated: 0, skipped: 1 });
    const md = formatLayoutScorecardMarkdown(sc);
    expect(md).toContain('Broken cross-reference punctuation | 3');
    expect(md).toContain('#### Rule Evaluation Coverage');
    expect(md).toContain('| `OPENER_UNDERFILL_WASTE` | 1 | 0 |');

    const spillProbes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_rail_only', name: 'Rail Only' },
        physPage: 4,
        bodyPage: 1,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_rail_only' },
        physPage: 5,
        bodyPage: 2,
        xPt: 72,
        yPt: 140,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_rail_only' },
        physPage: 4,
        bodyPage: 1,
        xPt: 260,
        yPt: 620,
      },
      {
        val: { kind: 'dossier-opener-start', id: 'p_main_only', name: 'Main Only' },
        physPage: 6,
        bodyPage: 3,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_main_only' },
        physPage: 6,
        bodyPage: 3,
        xPt: 72,
        yPt: 580,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_main_only' },
        physPage: 7,
        bodyPage: 4,
        xPt: 260,
        yPt: 140,
      },
    ];
    expect(extractSpilledOpenerColumns(spillProbes)).toEqual({
      railSpilledIds: ['p_rail_only'],
      mainSpilledIds: ['p_main_only'],
    });
  });

  it('detects GUTTER_BLEED, HYPHEN_LADDER (warning & error), LOOSE_JUSTIFIED_LINE, COLUMN_WIDOW_LINE, FIGURE_ORDER_VIOLATION, and TABLE_ORPHAN_ROW', () => {
    const mkLine = (
      xMin: number,
      yMin: number,
      yMax: number,
      words: ReadonlyArray<{ readonly xMin: number; readonly xMax: number; readonly text: string }>
    ): string => {
      const xMax = Math.max(...words.map((w) => w.xMax));
      const wordXml = words
        .map(
          (w) =>
            `<word xMin="${w.xMin}" yMin="${yMin}" xMax="${w.xMax}" yMax="${yMax}">${w.text
              .replaceAll('&', '&amp;')
              .replaceAll('<', '&lt;')
              .replaceAll('>', '&gt;')}</word>`
        )
        .join('');
      return `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${wordXml}</line>`;
    };

    // quarto-8.5x11: pageWidth=630pt, height=810pt; recto (p.1, p.3): left=72, right=572.04, midX=322.02, col1Right=310.5, col2Left=333.54
    // verso (p.2, p.4): left=57.96, right=558, midX=307.98, col1Right=296.46, col2Left=319.5
    const page1OpenerLines = [
      // Main column starts around x=240..572
      mkLine(245, 90, 101, [
        { xMin: 245, xMax: 320, text: 'Opening' },
        { xMin: 323, xMax: 420, text: 'biographical' },
        { xMin: 423, xMax: 500, text: 'chronicle' },
        { xMin: 503, xMax: 571, text: '(See Fig. 1–3.)' },
      ]),
      // Caption Fig. 2 BEFORE Fig. 1 -> FIGURE_ORDER_VIOLATION (out-of-order + missing Fig. 3!)
      mkLine(245, 120, 129, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '2' },
      ]),
      mkLine(245, 160, 169, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '1' },
      ]),
      // Last full-width prose line on opener so p.2 top line is a widow continuation
      mkLine(245, 680, 691, [
        { xMin: 245, xMax: 340, text: 'Continued' },
        { xMin: 343, xMax: 440, text: 'paragraph' },
        { xMin: 443, xMax: 570, text: 'wrapping.' },
      ]),
    ].join('');

    // Page 2 (verso, 2-col continuation): left=57.96, col1Right=296.46, col2Left=319.5, right=558
    const page2ContLines = [
      // Col 1 top line: lone widow line from page 1 followed by indented next paragraph -> COLUMN_WIDOW_LINE
      mkLine(58, 80, 91, [
        { xMin: 58, xMax: 110, text: 'widow' },
        { xMin: 113, xMax: 165, text: 'tail.' },
      ]),
      // Indented new paragraph with 4 consecutive soft-hyphenated lines -> HYPHEN_LADDER (error)
      mkLine(70, 96, 107, [
        { xMin: 70, xMax: 130, text: 'First' },
        { xMin: 133, xMax: 210, text: 'justified' },
        { xMin: 213, xMax: 295, text: 'govern\u00AD' },
      ]),
      mkLine(58, 110, 121, [
        { xMin: 58, xMax: 120, text: 'mental' },
        { xMin: 123, xMax: 210, text: 'records' },
        { xMin: 213, xMax: 295, text: 'estab\u00AD' },
      ]),
      mkLine(58, 124, 135, [
        { xMin: 58, xMax: 120, text: 'lished' },
        { xMin: 123, xMax: 210, text: 'township' },
        { xMin: 213, xMax: 295, text: 'bound\u00AD' },
      ]),
      mkLine(58, 138, 149, [
        { xMin: 58, xMax: 120, text: 'aries' },
        { xMin: 123, xMax: 210, text: 'across' },
        { xMin: 213, xMax: 295, text: 'deed-' },
      ]),
      // Col 1 word bleeding past col1Right (296.46 + 3.5 = 299.96) -> GUTTER_BLEED
      mkLine(58, 154, 165, [
        { xMin: 58, xMax: 150, text: 'Unbroken' },
        { xMin: 153, xMax: 306, text: 'Supercalifragilistic' },
      ]),
      // Col 1 loose justified line (gap = 26pt -> error!)
      mkLine(58, 170, 181, [
        { xMin: 58, xMax: 120, text: 'Severe' },
        { xMin: 146, xMax: 210, text: 'river' },
        { xMin: 213, xMax: 295, text: 'gap' },
      ]),
      // Col 1 loose justified line (gap = 20pt -> warning!)
      mkLine(58, 186, 197, [
        { xMin: 58, xMax: 120, text: 'Mild' },
        { xMin: 140, xMax: 210, text: 'river' },
        { xMin: 213, xMax: 295, text: 'gap' },
      ]),
      // Last full-width line in Col 1 so Col 2 top line triggers COLUMN_WIDOW_LINE too
      mkLine(58, 660, 671, [
        { xMin: 58, xMax: 140, text: 'Bottom' },
        { xMin: 143, xMax: 220, text: 'column' },
        { xMin: 223, xMax: 295, text: 'line' },
      ]),
      // Col 2 top line: lone widow line followed by 3 consecutive hyphenated lines (warning!)
      mkLine(320, 80, 91, [{ xMin: 320, xMax: 380, text: 'end.' }]),
      mkLine(332, 96, 107, [
        { xMin: 332, xMax: 420, text: 'Three' },
        { xMin: 423, xMax: 490, text: 'stacked' },
        { xMin: 493, xMax: 556, text: 'hy\u00AD' },
      ]),
      mkLine(320, 110, 121, [
        { xMin: 320, xMax: 410, text: 'phenated' },
        { xMin: 413, xMax: 490, text: 'column' },
        { xMin: 493, xMax: 556, text: 'en\u00AD' },
      ]),
      mkLine(320, 124, 135, [
        { xMin: 320, xMax: 410, text: 'tries' },
        { xMin: 413, xMax: 490, text: 'right' },
        { xMin: 493, xMax: 556, text: 'un\u00AD' },
      ]),
      // Short final line with wide gap -> must NOT trigger LOOSE_JUSTIFIED_LINE
      mkLine(320, 140, 151, [
        { xMin: 320, xMax: 360, text: 'Short' },
        { xMin: 385, xMax: 420, text: 'end.' },
      ]),
      // Chronological Life Events table starts at bottom of p.2 with 1 lone orphan row -> TABLE_ORPHAN_ROW
      mkLine(58, 690, 698, [
        { xMin: 58, xMax: 120, text: 'CHRONOLOGICAL' },
        { xMin: 124, xMax: 145, text: 'LIFE' },
        { xMin: 149, xMax: 185, text: 'EVENTS' },
      ]),
      mkLine(58, 704, 714, [
        { xMin: 58, xMax: 90, text: '1828' },
        { xMin: 130, xMax: 240, text: 'Birth event' },
        { xMin: 510, xMax: 556, text: 'CONFIRMED' },
      ]),
    ].join('');

    // Page 3 (recto): Events continuation missing repeated header AND leaving 1 lone orphan row -> 2 TABLE_ORPHAN_ROW errors!
    const page3EventsLines = [
      mkLine(72, 90, 100, [
        { xMin: 72, xMax: 105, text: '1906' },
        { xMin: 140, xMax: 260, text: 'Death event' },
        { xMin: 520, xMax: 570, text: 'CONFIRMED' },
      ]),
    ].join('');

    // Page 4 (verso): Second dossier with "(continued)" events table having 1 lone row (no confidence pills -> date fallback)
    const page4ContEventsLines = [
      mkLine(58, 90, 98, [
        { xMin: 58, xMax: 120, text: 'CHRONOLOGICAL' },
        { xMin: 124, xMax: 145, text: 'LIFE' },
        { xMin: 149, xMax: 185, text: 'EVENTS' },
        { xMin: 189, xMax: 240, text: '(CONTINUED)' },
      ]),
      mkLine(58, 106, 116, [
        { xMin: 58, xMax: 90, text: '1908' },
        { xMin: 130, xMax: 240, text: 'Solo continued row' },
      ]),
    ].join('');

    const xml = `<doc>
      <page width="630" height="810">${page1OpenerLines}</page>
      <page width="630" height="810">${page2ContLines}</page>
      <page width="630" height="810">${page3EventsLines}</page>
      <page width="630" height="810">${page4ContEventsLines}</page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p1', name: 'Dossier One' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p1' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 400 },
      { val: { kind: 'dossier-opener-main-end', id: 'p1' }, physPage: 1, bodyPage: 1, xPt: 245, yPt: 700 },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p1', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 75,
      },
      { val: { kind: 'dossier-cont-prose-end', id: 'p1' }, physPage: 2, bodyPage: 2, xPt: 58, yPt: 685 },
      { val: { kind: 'dossier-events-start', id: 'p1' }, physPage: 2, bodyPage: 2, xPt: 58, yPt: 688 },
      { val: { kind: 'dossier-events-end', id: 'p1' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 110 },
      { val: { kind: 'dossier-end', id: 'p1' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 115 },
      {
        val: { kind: 'dossier-opener-start', id: 'p2', name: 'Dossier Two' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 200,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p2' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 300 },
      { val: { kind: 'dossier-opener-main-end', id: 'p2' }, physPage: 3, bodyPage: 3, xPt: 245, yPt: 300 },
      { val: { kind: 'exhibit', figNum: 2 }, physPage: 4, bodyPage: 4, xPt: 58, yPt: 70 },
      { val: { kind: 'dossier-events-start', id: 'p2' }, physPage: 4, bodyPage: 4, xPt: 58, yPt: 88 },
      { val: { kind: 'dossier-events-end', id: 'p2' }, physPage: 4, bodyPage: 4, xPt: 58, yPt: 130 },
      { val: { kind: 'dossier-end', id: 'p2' }, physPage: 4, bodyPage: 4, xPt: 58, yPt: 135 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });

    expect(sc.gutterBleeds).toBe(1);
    expect(sc.hyphenLadders).toBe(2);
    expect(sc.violations.filter((v) => v.code === 'HYPHEN_LADDER' && v.severity === 'error')).toHaveLength(1);
    expect(sc.violations.filter((v) => v.code === 'HYPHEN_LADDER' && v.severity === 'warning')).toHaveLength(
      1
    );
    expect(sc.looseJustifiedLines).toBe(2);
    expect(
      sc.violations.filter((v) => v.code === 'LOOSE_JUSTIFIED_LINE' && v.severity === 'error')
    ).toHaveLength(1);
    expect(
      sc.violations.filter((v) => v.code === 'LOOSE_JUSTIFIED_LINE' && v.severity === 'warning')
    ).toHaveLength(1);
    expect(sc.columnWidowLines).toBe(2);
    expect(sc.figureOrderViolations).toBe(4); // p1: Fig 2 first, Fig 1 out-of-order, Fig 3 missing; p2: probe Fig 2 without Fig 1
    expect(sc.tableOrphanRows).toBe(4); // p1: 1-row start orphan, missing repeated header, 1-row end orphan; p2: 1-row (continued) orphan
    const md = formatLayoutScorecardMarkdown(sc, 'All 5 Typesetting Classes');
    expect(md).toContain('| Gutter bleeds | 1 |');
    expect(md).toContain('| Hyphen ladders | 2 |');
    expect(md).toContain('| Loose justified lines | 2 |');
    expect(md).toContain('| Column widow lines | 2 |');
    expect(md).toContain('| Figure order violations | 4 |');
    expect(md).toContain('| Table orphan rows | 4 |');
  });

  it('keeps superscript citation clusters in the horizontal word stream so multi-citation lines do not trigger false LOOSE_JUSTIFIED_LINE hits while genuine >= 22pt rivers still fail', () => {
    const mkCustomLine = (
      xMin: number,
      yMin: number,
      yMax: number,
      words: ReadonlyArray<{
        readonly xMin: number;
        readonly yMin?: number;
        readonly xMax: number;
        readonly yMax?: number;
        readonly text: string;
      }>
    ): string => {
      const xMax = Math.max(...words.map((w) => w.xMax));
      const wordXml = words
        .map(
          (w) =>
            `<word xMin="${w.xMin}" yMin="${w.yMin ?? yMin}" xMax="${w.xMax}" yMax="${w.yMax ?? yMax}">${w.text}</word>`
        )
        .join('');
      return `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${wordXml}</line>`;
    };

    const page1Lines = [
      // Same-line multi-citation superscript cluster: deleting "67–68,71,73" creates a fake 34.8pt gap!
      mkCustomLine(245, 90, 101, [
        { xMin: 245, xMax: 310, text: 'Recorded' },
        { xMin: 313, xMax: 350, text: 'with' },
        { xMin: 353, xMax: 410, text: 'parents.' },
        { xMin: 410.7, yMin: 88.2, xMax: 443.1, yMax: 94.6, text: '67–68,71,73' },
        { xMin: 445.5, xMax: 472, text: '(See' },
        { xMin: 474.5, xMax: 500, text: 'Fig.' },
        { xMin: 502.5, xMax: 518, text: '2.)' },
        { xMin: 520.8, xMax: 571, text: 'records' },
      ]),
      // Poppler-split superscript line overlapping vertically with the prose line below
      mkCustomLine(245, 106, 117, [
        { xMin: 245, xMax: 310, text: 'Attested' },
        { xMin: 312.5, xMax: 358, text: 'before' },
        { xMin: 360.5, xMax: 405, text: 'court.' },
        { xMin: 440.2, xMax: 492, text: 'Verified' },
        { xMin: 494.6, xMax: 571, text: 'transcript' },
      ]),
      mkCustomLine(405.8, 104.2, 110.6, [
        { xMin: 405.8, yMin: 104.2, xMax: 437.8, yMax: 110.6, text: '12–15,19,21' },
      ]),
      // Genuine 22.5pt justified river (warning)
      mkCustomLine(245, 122, 133, [
        { xMin: 245, xMax: 320, text: 'Genuine' },
        { xMin: 342.5, xMax: 445, text: 'justified' },
        { xMin: 448, xMax: 571, text: 'river' },
      ]),
      // Genuine 26pt justified river (error)
      mkCustomLine(245, 138, 149, [
        { xMin: 245, xMax: 320, text: 'Severe' },
        { xMin: 346, xMax: 445, text: 'stretched' },
        { xMin: 448, xMax: 571, text: 'spacing' },
      ]),
    ].join('');

    const xml = `<doc><page width="630" height="810">${page1Lines}</page></doc>`;
    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_sup', name: 'Sidney Jones' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p_sup' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 400 },
      { val: { kind: 'dossier-opener-main-end', id: 'p_sup' }, physPage: 1, bodyPage: 1, xPt: 245, yPt: 400 },
      { val: { kind: 'dossier-end', id: 'p_sup' }, physPage: 1, bodyPage: 1, xPt: 245, yPt: 420 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });

    const loose = sc.violations.filter((v) => v.code === 'LOOSE_JUSTIFIED_LINE');
    expect(loose).toHaveLength(2);
    expect(loose.some((v) => v.message.includes('parents.'))).toBe(false);
    expect(loose.some((v) => v.message.includes('court.'))).toBe(false);
    expect(loose.filter((v) => v.severity === 'warning')).toHaveLength(1);
    expect(loose.filter((v) => v.severity === 'error')).toHaveLength(1);
  });

  it('ignores wrapped mixed-case body lines starting with "Fig. 2.)" while flagging uppercase "FIG. 3" before "FIG. 2"', () => {
    const mkLine = (
      xMin: number,
      yMin: number,
      yMax: number,
      words: ReadonlyArray<{ readonly xMin: number; readonly xMax: number; readonly text: string }>
    ): string => {
      const xMax = Math.max(...words.map((w) => w.xMax));
      const wordXml = words
        .map((w) => `<word xMin="${w.xMin}" yMin="${yMin}" xMax="${w.xMax}" yMax="${yMax}">${w.text}</word>`)
        .join('');
      return `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${wordXml}</line>`;
    };

    const page1CleanWrap = [
      mkLine(245, 90, 101, [
        { xMin: 245, xMax: 330, text: 'Township' },
        { xMin: 333, xMax: 420, text: 'survey' },
        { xMin: 423, xMax: 520, text: 'plat' },
        { xMin: 523, xMax: 565, text: '(See' },
      ]),
      mkLine(245, 104, 115, [
        { xMin: 245, xMax: 270, text: 'Fig.' },
        { xMin: 273, xMax: 295, text: '2.)' },
        { xMin: 298, xMax: 390, text: 'recorded' },
        { xMin: 393, xMax: 480, text: 'earlier.' },
      ]),
      mkLine(245, 140, 149, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '1' },
      ]),
      mkLine(245, 220, 229, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '2' },
      ]),
    ].join('');

    const page2OutOfOrder = [
      mkLine(245, 120, 129, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '1' },
      ]),
      mkLine(245, 200, 209, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '3' },
      ]),
      mkLine(245, 280, 289, [
        { xMin: 245, xMax: 270, text: 'FIG.' },
        { xMin: 273, xMax: 282, text: '2' },
      ]),
    ].join('');

    const xml = `<doc>
      <page width="630" height="810">${page1CleanWrap}</page>
      <page width="630" height="810">${page2OutOfOrder}</page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_wrap', name: 'Alex Garcia' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p_wrap' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 300 },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_wrap' },
        physPage: 1,
        bodyPage: 1,
        xPt: 245,
        yPt: 300,
      },
      { val: { kind: 'dossier-end', id: 'p_wrap' }, physPage: 1, bodyPage: 1, xPt: 245, yPt: 310 },
      {
        val: { kind: 'dossier-opener-start', id: 'p_bad_order', name: 'Sidney Jones' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_bad_order' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 320,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_bad_order' },
        physPage: 2,
        bodyPage: 2,
        xPt: 245,
        yPt: 320,
      },
      { val: { kind: 'dossier-end', id: 'p_bad_order' }, physPage: 2, bodyPage: 2, xPt: 245, yPt: 330 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });

    const figViolations = sc.violations.filter((v) => v.code === 'FIGURE_ORDER_VIOLATION');
    expect(figViolations.filter((v) => v.ownerId === 'p_wrap')).toEqual([]);
    expect(figViolations.filter((v) => v.ownerId === 'p_bad_order')).toHaveLength(1);
    expect(figViolations[0]?.measured).toEqual({ observedFigNum: 2, expectedFigNum: 4 });
  });

  it('calibrates SPARSE_INTERMEDIATE_PAGE to 72% for 2-column exhibit-packed continuation pages while keeping 78% for pure-prose pages', () => {
    const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]): string =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
        .map(
          (w, i) =>
            `<word xMin="${x1 + i * 32}" yMin="${y1}" xMax="${x1 + i * 32 + 28}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;

    // quarto-8.5x11: contentTopPt = 69.48, contentBottomPt = 733.32, contentHeightPt = 663.84.
    // yMax = 578.0 -> verticalFillRatio = 0.766 (76.6%); yMax = 534.0 -> verticalFillRatio = 0.700 (70.0%).
    const page1Opener = mkLine(245, 90, 500, 101, ['Opening', 'biography', 'for', 'Zhang', 'Wei.']);
    const page2PureProse766 = [
      mkLine(58, 90, 260, 101, ['Pure', 'prose', 'column', 'one', 'top']),
      mkLine(58, 567, 260, 578, ['Pure', 'prose', 'column', 'one', 'bottom']),
      mkLine(330, 90, 530, 101, ['Pure', 'prose', 'column', 'two', 'top']),
      mkLine(330, 567, 530, 578, ['Pure', 'prose', 'column', 'two', 'bottom']),
    ].join('');
    const page3ExhibitsBothCols766 = [
      mkLine(72, 240, 140, 249, ['FIG.', '1']),
      mkLine(72, 567, 290, 578, ['Left', 'column', 'caption', 'line', 'end']),
      mkLine(340, 240, 408, 249, ['FIG.', '2']),
      mkLine(340, 567, 550, 578, ['Right', 'column', 'caption', 'line', 'end']),
    ].join('');
    const page4ExhibitsBothCols700 = [
      mkLine(58, 220, 126, 229, ['FIG.', '3']),
      mkLine(58, 523, 270, 534, ['Left', 'column', 'exhibit', 'too', 'short']),
      mkLine(330, 220, 398, 229, ['FIG.', '4']),
      mkLine(330, 523, 530, 534, ['Right', 'column', 'exhibit', 'too', 'short']),
    ].join('');
    const page5ExhibitsSingleCol766 = [
      mkLine(72, 240, 140, 249, ['FIG.', '5']),
      mkLine(72, 400, 140, 409, ['FIG.', '6']),
      mkLine(72, 567, 290, 578, ['Only', 'left', 'column', 'has', 'text']),
    ].join('');
    const page6Final = mkLine(58, 90, 270, 101, ['Final', 'continuation', 'tail', 'lines', 'here.']);

    const xml = `<doc>
      <page width="630" height="810">${page1Opener}</page>
      <page width="630" height="810">${page2PureProse766}</page>
      <page width="630" height="810">${page3ExhibitsBothCols766}</page>
      <page width="630" height="810">${page4ExhibitsBothCols700}</page>
      <page width="630" height="810">${page5ExhibitsSingleCol766}</page>
      <page width="630" height="810">${page6Final}</page>
    </doc>`;

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_ex_fill', name: 'Zhang Wei' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'p_ex_fill' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 300,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'p_ex_fill' },
        physPage: 1,
        bodyPage: 1,
        xPt: 245,
        yPt: 300,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_ex_fill', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 72,
      },
      { val: { kind: 'exhibit', figNum: 1 }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 100 },
      { val: { kind: 'exhibit', figNum: 2 }, physPage: 3, bodyPage: 3, xPt: 340, yPt: 100 },
      { val: { kind: 'exhibit', figNum: 3 }, physPage: 4, bodyPage: 4, xPt: 58, yPt: 100 },
      { val: { kind: 'exhibit', figNum: 4 }, physPage: 4, bodyPage: 4, xPt: 330, yPt: 100 },
      { val: { kind: 'exhibit', figNum: 5 }, physPage: 5, bodyPage: 5, xPt: 72, yPt: 100 },
      { val: { kind: 'exhibit', figNum: 6 }, physPage: 5, bodyPage: 5, xPt: 72, yPt: 300 },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_ex_fill' },
        physPage: 6,
        bodyPage: 6,
        xPt: 58,
        yPt: 110,
      },
      { val: { kind: 'dossier-end', id: 'p_ex_fill' }, physPage: 6, bodyPage: 6, xPt: 58, yPt: 120 },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });

    const sparsePages = sc.violations
      .filter((v) => v.code === 'SPARSE_INTERMEDIATE_PAGE')
      .map((v) => v.physicalPage);
    expect(sparsePages).toEqual([2, 4, 5]);
    const page3Metric = sc.pages.find((p) => p.physicalPage === 3);
    expect(page3Metric?.verticalFillRatio).toBeCloseTo(0.766, 3);
  });

  it('separates multi-volume display titles cleanly without leading em-dash across print and EPUB', () => {
    const baseIr = {
      schemaVersion: BOOK_IR_SCHEMA_VERSION,
      engineVersion: BOOK_TYPST_ENGINE_VERSION,
      contentHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      title: 'Alder Family Archive',
      subtitle: 'A Documented Genealogy of the Alder Line',
      familyName: 'Alder',
      edition: 'public',
      editionYear: '2026',
      generatedAt: GENERATED_AT_ISO,
      privacyNotice: 'Public Archival Edition. Living individuals are omitted.',
      stats: {
        includedPeople: 0,
        excludedLivingPeople: 0,
        includedEvents: 0,
        includedPlaces: 0,
        includedSources: 0,
        includedMedia: 0,
        excludedLivingMedia: 0,
      },
      volumes: [],
      gazetteer: [],
      endnotes: [],
    } as unknown as BookIntermediateRepresentation;

    const mkVol = (overrides: Partial<BookIrVolume>): BookIrVolume =>
      ({
        volumeNumber: 1,
        totalVolumes: 3,
        volumeTitle: 'Alder Family Archive — Volume I of III',
        yearSpan: '1828–1906',
        personRangeLabel: 'William Mercer',
        chapters: [],
        photoPlates: [],
        estimatedPages: 24,
        personCount: 0,
        ...overrides,
      }) as BookIrVolume;

    expect(resolveVolumeDisplayTitle(baseIr, mkVol({}))).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: 'Volume I of III',
    });
    expect(
      resolveVolumeDisplayTitle(baseIr, mkVol({ totalVolumes: 1, volumeTitle: 'Alder Family Archive' }))
    ).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: null,
    });
    expect(
      resolveVolumeDisplayTitle(
        baseIr,
        mkVol({
          volumeNumber: 4,
          totalVolumes: 4,
          isContinuationVolume: true,
          volumeTitle: 'Alder Family Archive — Volume IV (2026 Continuation)',
        })
      )
    ).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: 'Volume IV (2026 Continuation)',
    });
    expect(
      resolveVolumeDisplayTitle(
        baseIr,
        mkVol({ volumeNumber: 1, totalVolumes: 2, volumeTitle: 'Volume I — Colonial & Prairie Generations' })
      )
    ).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: 'Volume I · Colonial & Prairie Generations',
    });
    expect(
      resolveVolumeDisplayTitle(
        baseIr,
        mkVol({ volumeNumber: 2, totalVolumes: 3, volumeTitle: 'Alder Family Archive' })
      )
    ).toEqual({
      mainTitle: 'Alder Family Archive',
      volumeSubtitle: 'Volume II of III',
    });
    expect(
      resolveVolumeDisplayTitle(
        baseIr,
        mkVol({ volumeNumber: 2, totalVolumes: 3, volumeTitle: 'Custom Chronicle — Volume II of III' })
      )
    ).toEqual({
      mainTitle: 'Custom Chronicle',
      volumeSubtitle: 'Volume II of III',
    });
    expect(
      resolveVolumeDisplayTitle(
        baseIr,
        mkVol({
          volumeNumber: 3,
          totalVolumes: 3,
          isContinuationVolume: true,
          volumeTitle: 'Standalone Archive Title',
        })
      )
    ).toEqual({
      mainTitle: 'Standalone Archive Title',
      volumeSubtitle: 'Volume III (2026 Continuation)',
    });

    const dashTitleCover = emitTypstCoverFromIr(
      { ...baseIr, title: 'Alder Family Chronicle — Collected Papers' },
      mkVol({ totalVolumes: 1, volumeTitle: 'Alder Family Chronicle — Collected Papers' }),
      { trimPreset: 'quarto-8.5x11', actualPageCount: 24 }
    );
    expect(dashTitleCover).not.toMatch(/\\\s+[—–-]/);

    const multiVolSliceIr: BookIntermediateRepresentation = {
      ...baseIr,
      volumes: [mkVol({})],
    };
    const epub = emitEpubFromBookIr(multiVolSliceIr);
    const epubText = new TextDecoder().decode(epub.bytes);
    expect(epubText).toContain('<h1>Alder Family Archive</h1>');
    expect(epubText).toContain('<p class="volume-subtitle">Volume I of III</p>');
    expect(epubText).not.toContain('<h1>Alder Family Archive — Volume I of III</h1>');
  });

  it('converts Markdown inline backtick spans cleanly without leaking raw backticks into prose', () => {
    const blocks = renderMarkdownBlocksWithProofs(
      'Ledger entry marked `Serial No. U 295` at `901 Cedar Street`.'
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.html).toContain('<code>Serial No. U 295</code>');
    expect(blocks[0]?.html).not.toContain('`');
    expect(blocks[0]?.plainText).toBe('Ledger entry marked Serial No. U 295 at 901 Cedar Street.');
  });

  it('strips IO_-prefixed archive UUIDs cleanly from inline exhibit provenance lines after soft-wrapping', async () => {
    const { bundle, siteConfig } = buildAdversarialSyntheticBundle({
      seed: 42,
      style: 'mixed-adversarial',
      childCount: 0,
      spouseCount: 0,
      eventCount: 1,
      includePortrait: false,
      includeExhibits: true,
      includeBlockquotes: false,
      includeConsecutiveHeadings: false,
      nonEnglish: false,
    });
    const patchedBundle: ArchiveBundle = {
      ...bundle,
      media: (bundle.media ?? []).map((m) => ({
        ...m,
        provenance: 'State Historical Archive / Digital Collection IO_12345678-1234-1234-1234-1234567890ab',
      })),
    };
    const ir = await compileBookIr({
      bundle: patchedBundle,
      siteConfig,
      options: { generatedAtIso: GENERATED_AT_ISO },
    });
    const exhibits = ir.volumes.flatMap((v) =>
      v.chapters.flatMap((c) => c.people.flatMap((d) => d.inlineExhibits ?? []))
    );
    expect(exhibits.length).toBeGreaterThan(0);
    for (const ex of exhibits) {
      expect(ex.provenanceLine).not.toContain('IO_');
      expect(ex.provenanceLine).not.toContain('12345678');
      expect(ex.provenanceLine).toContain('State Historical Archive');
    }
  });

  it('preserves Oxford-comma series and street-number addresses when splitting archival plate captions', () => {
    const oxford = splitArchivalPlateCaption(
      'The Observatory, Main Hall, and Administration Building at the Regional College campus in 1962 during the autumn term.'
    );
    expect(oxford.title).toContain('Administration Building');
    expect(oxford.context).not.toMatch(/^And\b/);

    const address = splitArchivalPlateCaption(
      'Brick seminary classroom and dormitory building nearing completion at 1619 Maple Avenue in Riverbend on 26 September 1929 where students gathered.'
    );
    expect(address.title).not.toMatch(/\b1619$/);
    expect(address.context).not.toMatch(/^Maple Avenue/);

    // Force fallback 88-char truncation right on a street number (no prepositional boundary) so the trailing street-number guard triggers
    const longAddress = splitArchivalPlateCaption(
      'Historical institutional brick classroom dormitory administration headquarters facade 1619 Maple Avenue campus quadrangle photograph'
    );
    expect(longAddress.title).not.toMatch(/\b1619$/);
    expect(longAddress.context).toMatch(/^1619 Maple Avenue/);

    // Multi-word institution name after preposition must never be sliced mid-title
    const institution = splitArchivalPlateCaption(
      'The Observatory, Main Hall, and Administration Building at the Northern Coastal Maritime Academy north of Cedar Harbor in 1972 during the spring term.'
    );
    expect(institution.title).toBe('The Observatory, Main Hall, and Administration Building');
    expect(institution.context).toMatch(/^At the Northern Coastal Maritime Academy/);
  });

  it('formats ISO 8601-2 EDTF open-start and open-end date intervals cleanly', () => {
    expect(formatArchivalDate('/1863-05-20')).toBe('Before 20 May 1863');
    expect(formatArchivalDate('../1863-05-20')).toBe('Before 20 May 1863');
    expect(formatArchivalDate('1880-06/')).toBe('After June 1880');
    expect(formatArchivalDate('1880-06/..')).toBe('After June 1880');
  });

  it('never splits opener paragraphs on single-letter initials or common genealogical abbreviations and titles', () => {
    const mkPara = (text: string): BookIrNarrativeBlock => ({
      kind: 'paragraph',
      plainText: text,
      runs: [{ kind: 'text', text }],
    });

    // Exact Assistant Marshal J. R. initial pattern (100% synthetic surname): must split at prior sentence end, NEVER after J. or R.
    const leadInitial =
      'The federal land patent and township survey record were filed in Cedar Valley during the spring of 1879.';
    const initialText = `${leadInitial} When Assistant Marshal J. R. Mercer enumerated the township in June 1880, he listed every household member in sequence. Subsequent deeds confirm the family remained on the farm for three decades.`;
    const idxAfterJ = initialText.indexOf('J.') + 3;
    const idxAfterR = initialText.indexOf('R.') + 3;

    const splitNearJ = splitParagraphBlockForBudget(mkPara(initialText), idxAfterJ);
    expect(splitNearJ).not.toBeNull();
    expect(splitNearJ?.[0].plainText).toBe(leadInitial);
    expect(splitNearJ?.[1].plainText.startsWith('When Assistant Marshal J. R. Mercer')).toBe(true);

    const splitNearR = splitParagraphBlockForBudget(mkPara(initialText), idxAfterR);
    expect(splitNearR).not.toBeNull();
    expect(splitNearR?.[0].plainText).toBe(leadInitial);
    expect(splitNearR?.[1].plainText.startsWith('When Assistant Marshal J. R. Mercer')).toBe(true);

    // Exhaustive sweep of common titles, initials, military ranks, months, and genealogical abbreviations
    const abbrevs = [
      'A.',
      'E. D.',
      'Mr.',
      'Mrs.',
      'Ms.',
      'Dr.',
      'Rev.',
      'Hon.',
      'Jr.',
      'Sr.',
      'St.',
      'Mt.',
      'Ft.',
      'Wm.',
      'Thos.',
      'Chas.',
      'Geo.',
      'Jas.',
      'Jno.',
      'Robt.',
      'Edw.',
      'Benj.',
      'U.S.',
      'U.S.A.',
      'U.S.S.',
      'c.',
      'ca.',
      'b.',
      'd.',
      'm.',
      'p.',
      'pp.',
      'Vol.',
      'No.',
      'Fig.',
      'Co.',
      'Twp.',
      'Dist.',
      'Capt.',
      'Col.',
      'Lt.',
      'Sgt.',
      'Cpl.',
      'Pfc.',
      'Pvt.',
      'Maj.',
      'Gen.',
      'Jan.',
      'Feb.',
      'Mar.',
      'Apr.',
      'Aug.',
      'Sept.',
      'Oct.',
      'Nov.',
      'Dec.',
      'W.P.A.',
      'W.D.',
    ];
    for (const abbr of abbrevs) {
      const leadSentence =
        'Earlier parish registers establish the settlement along the eastern ridge before 1870.';
      const body = `${leadSentence} Later county transcripts note ${abbr} Mercer among the witnesses on the docket. Closing probate inventories list the same acreage in 1899.`;
      const budgetJustPastAbbr = leadSentence.length + ` Later county transcripts note ${abbr} `.length + 2;
      const split = splitParagraphBlockForBudget(mkPara(body), budgetJustPastAbbr);
      expect(split, `Split failed for abbreviation "${abbr}"`).not.toBeNull();
      expect(split?.[0].plainText, `Opener splitter erroneously broke on abbreviation "${abbr}"`).toBe(
        leadSentence
      );
    }

    // Even in word-boundary fallback (no prior sentence end), never leave a dangling initial or title at the end of head
    const noPriorSentence =
      'Throughout the lengthy township assessment survey compiled by county clerks in the autumn of 1880 when Assistant Marshal J. R. Mercer inspected the northern quarter section and recorded every taxable parcel along the river bend without interruption for the annual register';
    const budgetRightAfterR = noPriorSentence.indexOf('R.') + 3;
    const fallbackSplit = splitParagraphBlockForBudget(mkPara(noPriorSentence), budgetRightAfterR);
    expect(fallbackSplit).not.toBeNull();
    expect(fallbackSplit?.[0].plainText.endsWith('R.')).toBe(false);
    expect(fallbackSplit?.[0].plainText.endsWith('J.')).toBe(false);
  });
  it('unblinds COLUMN_IMBALANCE on exhibit continuation pages, catches Quick Finder orphan rows, unbalanced index-final pages, and CAPTION_RAW_JARGON', () => {
    const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]) =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
        .map(
          (w, i) =>
            `<word xMin="${x1 + i * 26}" yMin="${y1}" xMax="${x1 + i * 26 + 22}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;

    // Page 2 (verso): Exhibit continuation with 98.5% left column vs 0.0% right column -> MUST FAIL COLUMN_IMBALANCE
    const blankRightColLines = Array.from({ length: 18 }, (_, i) =>
      mkLine(60, 72 + i * 32, 280, 84 + i * 32, ['Column', 'one', 'exhibit', `line${i}`])
    ).join('\n');

    // Page 3 (recto): Exhibit continuation with 98.6% left vs 43.7% right -> MUST FAIL COLUMN_IMBALANCE
    const lopsidedLeft = Array.from({ length: 18 }, (_, i) =>
      mkLine(72, 72 + i * 33, 290, 84 + i * 33, ['Tall', 'left', 'prose', `r${i}`])
    ).join('\n');
    const lopsidedRight = Array.from({ length: 9 }, (_, i) =>
      mkLine(330, 72 + i * 29, 550, 84 + i * 29, ['Short', 'right', 'prose', `c${i}`])
    ).join('\n');

    // Page 4 (verso): Exhibit-balanced 2-column continuation (left prose + right exhibit probe & caption) -> MUST PASS
    const balancedLeft = Array.from({ length: 12 }, (_, i) =>
      mkLine(60, 72 + i * 24, 280, 84 + i * 24, ['Balanced', 'left', 'prose', `b${i}`])
    ).join('\n');
    const balancedRightCaption = [
      mkLine(325, 290, 540, 302, ['FIG.', '2', 'Riverbend', 'deed']),
      mkLine(325, 308, 540, 320, ['County', 'recorder', 'book', 'folio', 'twelve.']),
    ].join('\n');

    // Page 5-6: Modern Family Quick Finder with 1-row orphan spill on Page 6 -> MUST FAIL TABLE_ORPHAN_ROW
    const qfPage1 = [
      mkLine(72, 80, 300, 92, ['MODERN', 'FAMILY', 'QUICK', 'FINDER']),
      mkLine(72, 120, 540, 132, ['Sidney', 'Jones', 'Vol.', 'I', '·', '1']),
      mkLine(72, 140, 540, 152, ['Clara', 'Vance', 'Vol.', 'I', '·', '1a']),
    ].join('\n');
    const qfPage2Orphan = [
      mkLine(60, 110, 540, 122, ['Alex', 'Garcia', 'Grandchild', 'Vol.', 'III', '·', '42']),
    ].join('\n');

    // Page 7: Unbalanced index-final (5 entries in Col 1, 0 in Col 2) -> MUST FAIL COLUMN_IMBALANCE
    const unbalancedIndex = Array.from({ length: 5 }, (_, i) =>
      mkLine(72, 110 + i * 16, 260, 122 + i * 16, [`Mercer,`, `Hollis${i}`, '12'])
    ).join('\n');

    // Page 8: Raw internal archive/API jargon on a body page -> MUST FAIL CAPTION_RAW_JARGON
    const jargonPage = [
      mkLine(60, 110, 520, 122, ['Census', 'FamilySearch', 'ark:/61903/1:1:ABCD-123']),
      mkLine(60, 130, 520, 142, ['Scanned', 'aineistoId', '90210', 'fileId', '7741']),
      mkLine(60, 150, 520, 162, ['Record', 'byte-identical', 'PIDs', 'K1AB-23C']),
      mkLine(60, 170, 520, 182, ['Hypothesis', 'staged', 'as', 'an', 'unproven', 'link']),
    ].join('\n');

    // Page 9: Endnotes page containing ark:/ -> MUST BE SKIPPED (exempted) by CAPTION_RAW_JARGON
    const endnotesPage = mkLine(72, 110, 520, 122, ['1.', 'Archival', 'citation', 'ark:/61903/1:1:XYZ-999']);

    const xml = `<doc>
      <page width="630" height="810">${mkLine(72, 80, 480, 92, ['Sidney', 'Jones', 'Opener'])}</page>
      <page width="630" height="810">${blankRightColLines}</page>
      <page width="630" height="810">${lopsidedLeft}\n${lopsidedRight}</page>
      <page width="630" height="810">${balancedLeft}\n${balancedRightCaption}</page>
      <page width="630" height="810">${qfPage1}</page>
      <page width="630" height="810">${qfPage2Orphan}</page>
      <page width="630" height="810">${unbalancedIndex}</page>
      <page width="630" height="810">${jargonPage}</page>
      <page width="630" height="810">${endnotesPage}</page>
    </doc>`;

    const probes = [
      // Dossier 1: p.1 opener, p.2 exhibit blank-right, p.3 exhibit lopsided, p.4 exhibit balanced
      {
        val: { kind: 'dossier-opener-start', id: 'p_ex', name: 'Sidney Jones' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 72,
      },
      { val: { kind: 'dossier-opener-rail-end', id: 'p_ex' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 500 },
      { val: { kind: 'dossier-opener-main-end', id: 'p_ex' }, physPage: 1, bodyPage: 1, xPt: 260, yPt: 500 },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_ex', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 60,
        yPt: 72,
      },
      {
        val: { kind: 'exhibit', figNum: 1, variant: 'continuation' },
        physPage: 2,
        bodyPage: 2,
        xPt: 60,
        yPt: 90,
      },
      {
        val: { kind: 'exhibit', figNum: 2, variant: 'continuation' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 90,
      },
      {
        val: { kind: 'exhibit', figNum: 3, variant: 'continuation' },
        physPage: 4,
        bodyPage: 4,
        xPt: 325,
        yPt: 72,
      },
      { val: { kind: 'dossier-cont-prose-end', id: 'p_ex' }, physPage: 4, bodyPage: 4, xPt: 325, yPt: 340 },
      { val: { kind: 'dossier-end', id: 'p_ex' }, physPage: 4, bodyPage: 4, xPt: 325, yPt: 350 },
      // Quick Finder spanning p.5..p.6
      {
        val: { kind: 'page-section', section: 'quick-finder', id: 'sec-quick-finder' },
        physPage: 5,
        bodyPage: 5,
        xPt: 72,
        yPt: 72,
      },
      {
        val: { kind: 'page-section', section: 'quick-finder-end', id: 'sec-quick-finder-end' },
        physPage: 6,
        bodyPage: 6,
        xPt: 60,
        yPt: 130,
      },
      // Unbalanced index-final on p.7 (followed by plates on p.8 so p.7 stays index-final)
      {
        val: { kind: 'page-section', section: 'index', cols: 2, pageIdx: 0, totalPages: 1 },
        physPage: 7,
        bodyPage: 7,
        xPt: 72,
        yPt: 72,
      },
      {
        val: { kind: 'page-section', section: 'plates', id: 'sec-plates' },
        physPage: 8,
        bodyPage: 8,
        xPt: 60,
        yPt: 72,
      },
      // Endnotes on p.9
      {
        val: { kind: 'page-section', section: 'endnotes', cols: 2, pageIdx: 0, totalPages: 1 },
        physPage: 9,
        bodyPage: 9,
        xPt: 72,
        yPt: 72,
      },
    ];

    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      actualPageCount: 24,
    });

    const colImbalPages = sc.violations
      .filter((v) => v.code === 'COLUMN_IMBALANCE')
      .map((v) => v.physicalPage);
    // p.2 (98.5%/0%), p.3 (98.6%/43.7%), and p.7 (index-final empty col 2) MUST fail; p.4 (exhibit-balanced) MUST pass!
    expect(colImbalPages).toContain(2);
    expect(colImbalPages).toContain(3);
    expect(colImbalPages).toContain(7);
    expect(colImbalPages).not.toContain(4);
    expect(sc.ruleCoverage['COLUMN_IMBALANCE']).toEqual({ evaluated: 4, skipped: 0 });

    // Quick Finder 1-row orphan on p.6 MUST fail TABLE_ORPHAN_ROW
    expect(
      sc.violations.some(
        (v) =>
          v.code === 'TABLE_ORPHAN_ROW' &&
          v.physicalPage === 6 &&
          v.measured['reason'] === 'quick-finder-single-orphan-row'
      )
    ).toBe(true);

    // Raw jargon on p.8 MUST fail CAPTION_RAW_JARGON, while endnotes p.9 is cleanly skipped
    const jargonViolations = sc.violations.filter((v) => v.code === 'CAPTION_RAW_JARGON');
    expect(jargonViolations.length).toBe(4);
    expect(jargonViolations.every((v) => v.physicalPage === 8)).toBe(true);
    expect(sc.captionRawJargon).toBe(4);
    expect(sc.ruleCoverage['CAPTION_RAW_JARGON']).toEqual({ evaluated: 8, skipped: 1 });
  });

  it('strips # from printed and EPUB register numbers, keeps person headings pure human names, and validates clean running-header registers', () => {
    expect(formatDisplayRegisterNumber('#F-5')).toBe('F-5');
    expect(formatDisplayRegisterNumber('S-15')).toBe('S-15');
    expect(formatDisplayRegisterNumber('under #3')).toBe('under 3');
    expect(formatDisplayRegisterNumber('')).toBe('');

    const vol: BookIrVolume = {
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'The Vance Chronicle',
      yearSpan: '1806–2026',
      personRangeLabel: 'Clara Vance – Alex Garcia',
      photoPlates: [],
      galleryPlates: [],
      indexEntries: [],
      estimatedPages: 12,
      personCount: 2,
      chapters: [
        {
          id: 'ch-1',
          number: 1,
          romanNumeral: 'I',
          title: 'Vance Branch',
          subtitle: 'Ancestral line',
          errataEntries: [
            {
              personId: 'per_clara',
              registerNumber: 'F-5',
              priorVolumeNumber: 1,
              priorEditionYear: 2024,
              displayName: 'Clara Vance',
              changes: ['Verified 1806 baptismal entry'],
            },
          ],
          people: [
            {
              id: 'per_clara',
              dossierNumber: 1,
              registerNumber: 'F-5',
              entryKind: 'full_dossier',
              displayName: 'Clara Vance',
              sortName: 'Vance, Clara',
              lifespan: '1806–1882',
              birthYear: 1806,
              deathYear: 1882,
              generationRoman: 'II',
              birthDateLabel: '1806',
              biographyParagraphs: ['Clara Vance settled in Riverbend Township in 1834.'],
              narrativeBlocks: [
                {
                  kind: 'paragraph',
                  plainText: 'Clara Vance settled in Riverbend Township in 1834.',
                  runs: [{ kind: 'text', text: 'Clara Vance settled in Riverbend Township in 1834.' }],
                  dropCap: true,
                },
              ],
              events: [],
              media: [],
              citationIndices: [],
              estimatedLines: 12,
              parentNames: [],
              spouseNames: [],
              childNames: [],
            },
            {
              id: 'per_alex',
              dossierNumber: 2,
              registerNumber: '2a',
              entryKind: 'living_minimal',
              displayName: 'Alex Garcia',
              sortName: 'Garcia, Alex',
              lifespan: 'Living',
              birthYear: null,
              deathYear: null,
              biographyParagraphs: [],
              events: [],
              media: [],
              citationIndices: [],
              estimatedLines: 6,
              parentNames: [],
              spouseNames: [],
              childNames: [],
              kinship: {
                parents: [],
                spouses: [
                  {
                    personId: 'per_sp',
                    displayName: 'Sidney Jones',
                    lifespan: 'Living',
                    inScope: true,
                    registerNumber: '2',
                  },
                ],
                children: [
                  {
                    personId: 'per_ch',
                    displayName: 'Zhang Wei',
                    lifespan: 'Living',
                    inScope: false,
                    registerNumber: '5',
                  },
                ],
                siblings: [],
              },
            },
          ],
        },
      ],
      quickFinder: {
        heading: 'Modern Family Quick Finder',
        subtitle: 'Immediate family directory',
        focalCoupleLabel: 'Clara Vance',
        focalPersonId: 'per_clara',
        groups: [
          {
            heading: 'Immediate Family',
            entries: [
              {
                personId: 'per_clara',
                displayName: 'Clara Vance',
                relationLabel: 'Ancestor',
                lifespan: '1806–1882',
                registerNumber: 'F-5',
                volumeNumber: 1,
              },
              {
                personId: 'per_ch',
                displayName: 'Zhang Wei',
                relationLabel: 'Descendant',
                lifespan: 'Living',
                registerNumber: 'under #2',
                volumeNumber: 1,
                isLiving: true,
              },
            ],
          },
        ],
      },
    };

    const ir: BookIntermediateRepresentation = {
      schemaVersion: BOOK_IR_SCHEMA_VERSION,
      engineVersion: BOOK_TYPST_ENGINE_VERSION,
      contentHash: 'sha256:0123456789abcdef',
      title: 'The Vance Chronicle',
      subtitle: 'A family history chronicle',
      familyName: 'Vance',
      edition: 'private',
      generatedAt: '2026-10-01T00:00:00Z',
      privacyNotice: 'Private family edition.',
      stats: {
        includedPeople: 2,
        includedLivingPeople: 1,
        excludedLivingPeople: 0,
        includedEvents: 0,
        includedPlaces: 0,
        includedSources: 0,
        includedMedia: 0,
        excludedLivingMedia: 0,
      },
      volumes: [vol],
      quickFinder: vol.quickFinder,
      gazetteer: [],
      endnotes: [],
    };

    const typSrc = emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' });
    // Dossier heading is pure human name; register lives in right-hand metadata and running header without `#`
    expect(typSrc).toContain('heading(level: 2, outlined: true)[Clara Vance]');
    expect(typSrc).not.toContain('heading(level: 2, outlined: true)[\\#F-5');
    expect(typSrc).not.toContain('heading(level: 2, outlined: true)[F-5');
    expect(typSrc).toContain('#set-reg("F-5")');
    expect(typSrc).toContain('[F-5] · #emph[Generation II · 1806\u2060–\u20601882]');
    expect(typSrc).toContain('Vol.\u00A0I · F-5');
    expect(typSrc).toContain('Vol.\u00A0I · under 2');
    expect(typSrc).not.toContain('\\#F-5');
    expect(typSrc).not.toContain('\\#2a');
    expect(typSrc).not.toContain('under \\#2');

    const epub = emitEpubFromBookIr(ir);
    const epubText = Buffer.from(epub.bytes).toString('utf8');
    expect(epubText).toContain('<h2>Clara Vance</h2>');
    expect(epubText).toContain('<p class="lifespan">F-5 · Generation II · 1806–1882</p>');
    expect(epubText).toContain('Vol. I · F-5');
    expect(epubText).toContain('Vol. I · under 2');
    expect(epubText).toContain('<h2>Alex Garcia <span class="mono">(2a · Living)</span></h2>');
    expect(epubText).toContain('Sidney Jones (Living) (2)');
    expect(epubText).toContain('Zhang Wei (Living) [5]');
    expect(epubText).not.toMatch(/#(?:F-5|2a|2|5)\b/);

    // Linter running-header check: clean `F-5` passes; missing or `#F-5` fails RUNNING_HEADER_REGISTER_MISSING
    const mkLine = (y1: number, y2: number, words: readonly string[]) =>
      `<line xMin="72" yMin="${y1}" xMax="540" yMax="${y2}">${words
        .map(
          (w, i) => `<word xMin="${72 + i * 45}" yMin="${y1}" xMax="${110 + i * 45}" yMax="${y2}">${w}</word>`
        )
        .join('')}</line>`;
    const openerProbes = [
      {
        val: { kind: 'dossier-opener-start', id: 'per_clara', name: 'Clara Vance', register: 'F-5' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'per_clara' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 400,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'per_clara' },
        physPage: 1,
        bodyPage: 1,
        xPt: 250,
        yPt: 400,
      },
      { val: { kind: 'dossier-end', id: 'per_clara' }, physPage: 1, bodyPage: 1, xPt: 250, yPt: 410 },
    ];
    const cleanHdrXml = `<doc><page width="630" height="810">${mkLine(30, 42, ['VANCE', 'BRANCH', 'F-5'])}${mkLine(90, 108, ['Clara', 'Vance', 'settled', 'in', 'Riverbend', 'Township', 'in', '1834.'])}</page></doc>`;
    const cleanCard = analyzeRenderedPdfLayout({
      bboxLayoutXml: cleanHdrXml,
      layoutProbes: openerProbes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume: vol,
    });
    expect(cleanCard.violations.some((v) => v.code === 'RUNNING_HEADER_REGISTER_MISSING')).toBe(false);

    const hashHdrXml = `<doc><page width="630" height="810">${mkLine(30, 42, ['VANCE', 'BRANCH', '#F-5'])}${mkLine(90, 108, ['Clara', 'Vance', 'settled', 'in', 'Riverbend', 'Township', 'in', '1834.'])}</page></doc>`;
    const hashCard = analyzeRenderedPdfLayout({
      bboxLayoutXml: hashHdrXml,
      layoutProbes: openerProbes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume: vol,
    });
    expect(hashCard.violations.some((v) => v.code === 'RUNNING_HEADER_REGISTER_MISSING')).toBe(true);
  });

  it('sanitizes raw archival jargon, normalizes typographic quotes, prevents mid-name Wm. truncation, adapts print subtitle, and picks volume-scoped frontispiece', async () => {
    // 1. Caption & provenance sanitizer
    const dirtyCap =
      '1880 U.S. Census (FamilySearch ark:/61903/1:1:ABCD-123; aineistoId 4412, fileId 9901, byte-identical match to film, PIDs K1AB-23C and K9XY-88Z) listing "Bramwell" farm laborer Wm. Penn. Staged as an unproven working lead.';
    const cleanCap = formatInlineProofCaption(dirtyCap, 320);
    expect(cleanCap).not.toMatch(/ark:\/|aineistoId|fileId|byte-identical|\bPIDs?\b|staged as an unproven/i);
    expect(cleanCap).toContain('“Bramwell”');
    expect(cleanCap).not.toContain('()');
    expect(cleanCap).toContain('Wm. Penn');

    // Never slices mid-name at "Wm." without ellipsis when near character limit
    const wmTruncationInput =
      '1870 Federal Census of Riverbend Township, Kent County, Michigan enumerating the household of farm laborer Wm. Penn and spouse Clara Penn alongside five children living near the mill pond road';
    const wmFormatted = formatInlineProofCaption(wmTruncationInput, 118);
    expect(wmFormatted).not.toMatch(/laborer Wm\.$/);
    expect(wmFormatted.endsWith('…')).toBe(true);

    // Strip raw jargon from provenance too
    const cleanProv = cleanArchivalProvenance(
      "National Archives ('Series M9'), FamilySearch ark:/61903/1:1:ZXCV-999, PID L123-456, fileId 882"
    );
    expect(cleanProv).not.toMatch(/ark:\/|PID|fileId/i);
    expect(cleanProv).toContain('‘Series M9’');
    expect(stripRawArchivalJargon('(ark:/12345/abc)')).toBe('');
    expect(cleanArchivalCaptionText("Portrait of 'Clara' (aineistoId 1234)")).toBe('Portrait of ‘Clara’');

    // 2. Print subtitle adaptation + volume-scoped frontispiece + preserved endnote URLs
    const tinyPngUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP48/MTAAXcAugik9sRAAAAAElFTkSuQmCC';
    const siteConfig = parseKinloomConfigYaml(
      [
        'site:',
        '  title: Bramwell Family Archive',
        '  familyName: Bramwell',
        '  description: An interactive family history explorer for the Bramwell lineage',
        '  gedcomSourceName: BRAMWELL_ARCHIVE',
        'branches:',
        '  - id: early',
        '    label: Early Branch',
        '    surnames: [Bramwell]',
        '  - id: later',
        '    label: Later Branch',
        '    surnames: [Mercer]',
      ].join('\n')
    );
    const earlyFillers = Array.from({ length: 24 }, (_, idx) => ({
      id: `p_early_${idx + 1}`,
      slug: `p-early-${idx + 1}`,
      full_name: `Early${idx + 1} Bramwell`,
      given_name: `Early${idx + 1}`,
      surname: 'Bramwell',
      alt_names: [],
      sex: 'M' as const,
      birth_edtf: String(1782 + idx),
      death_edtf: String(1856 + idx),
      is_living: false,
      branch: 'early',
      lineage_group: 'early',
      portrait_url: null,
    }));
    const laterFillers = Array.from({ length: 24 }, (_, idx) => ({
      id: `p_later_${idx + 1}`,
      slug: `p-later-${idx + 1}`,
      full_name: `Later${idx + 1} Mercer`,
      given_name: `Later${idx + 1}`,
      surname: 'Mercer',
      alt_names: [],
      sex: 'M' as const,
      birth_edtf: String(1882 + idx),
      death_edtf: String(1954 + idx),
      is_living: false,
      branch: 'later',
      lineage_group: 'later',
      portrait_url: null,
    }));
    const compiled = compileArchive({
      people: [
        {
          id: 'p_early',
          slug: 'p-early',
          full_name: 'Arthur Bramwell',
          given_name: 'Arthur',
          surname: 'Bramwell',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1780',
          death_edtf: '1855',
          is_living: false,
          branch: 'early',
          lineage_group: 'early',
          portrait_url: null,
        },
        ...earlyFillers,
        {
          id: 'p_later',
          slug: 'p-later',
          full_name: 'Hollis Mercer',
          given_name: 'Hollis',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1880',
          death_edtf: '1952',
          is_living: false,
          branch: 'later',
          lineage_group: 'later',
          portrait_url: null,
        },
        ...laterFillers,
      ],
      events: [],
      places: [],
      sources: [
        {
          id: 'src_ark',
          citation: '1850 U.S. Census, Riverbend Township, Kent County, Michigan, ark:/61903/1:1:SYNTH-001.',
          source_type: 'census',
          url: 'https://familysearch.org/ark:/61903/1:1:SYNTH-001',
        },
      ],
      media: [
        {
          id: 'm_early_fp',
          kind: 'portrait',
          person_id: 'p_early',
          file: tinyPngUri,
          caption: 'Arthur Bramwell studio portrait (PID K1AB-23C)',
        },
        {
          id: 'm_later_fp',
          kind: 'portrait',
          person_id: 'p_later',
          file: tinyPngUri,
          caption: 'Hollis Mercer studio portrait (aineistoId 404)',
        },
      ],
      narratives: [
        {
          id: 'nar_early',
          slug: 'nar-early',
          title: 'Biography',
          kind: 'biography',
          person_ids: ['p_early'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md: 'Arthur Bramwell settled Riverbend Township in 1836.[^src_ark]',
        },
        ...[...earlyFillers, ...laterFillers].map((fp, idx) => ({
          id: `nar_fill_${idx}`,
          slug: `nar-fill-${idx}`,
          title: 'Biography',
          kind: 'biography' as const,
          person_ids: [fp.id],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md:
            `${fp.full_name} farmed along Riverbend Township and appeared in county tax assessments, school board minutes, and census rolls across the late nineteenth century. `.repeat(
              18
            ),
        })),
      ],
      kinship: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-15T00:00:00Z',
      referenceYear: 2026,
      maxRevisionId: 1,
    });

    const ir = await compileBookIr({
      bundle: compiled.bundle,
      siteConfig,
      options: {
        edition: 'public',
        targetPagesPerVolume: 1,
        maxPagesPerVolume: 1,
      },
    });
    // Print subtitle replaces web "family history explorer" with "family history chronicle"
    expect(ir.subtitle).toContain('family history chronicle');
    expect(ir.subtitle.toLowerCase()).not.toContain('explorer');

    // Formal endnotes preserve the full archival ark:/ URL intact
    expect(ir.endnotes.length).toBeGreaterThan(0);
    expect(ir.endnotes[0]?.formattedText ?? '').toContain('ark:/61903/1:1:SYNTH-001');

    // Multi-volume frontispiece prefers each volume's own eligible photo & sanitizes captions
    expect(ir.volumes.length).toBeGreaterThanOrEqual(2);
    for (const vol of ir.volumes) {
      const volPersonIds = new Set(vol.chapters.flatMap((ch) => ch.people.map((p) => p.id)));
      expect(vol.frontispiece).toBeDefined();
      if (volPersonIds.has('p_later') && !volPersonIds.has('p_early')) {
        expect(vol.frontispiece?.mediaId).toBe('m_later_fp');
      }
      expect(vol.frontispiece?.caption ?? '').not.toMatch(/PID|aineistoId/i);
    }
    // Multi-volume preface signposts final volume endnotes
    expect(ir.preface?.conventionsBody).toContain(
      'Numbered endnotes for all volumes appear in the Endnotes section at the back of Volume'
    );
  });

  it('enforces real Typst + Poppler availability when running under CI', () => {
    if (process.env['CI'] === 'true') {
      expect(HAS_REAL_LAYOUT_TOOLCHAIN).toBe(true);
    }
  });
});

describe.skipIf(!HAS_REAL_LAYOUT_TOOLCHAIN)(
  'Rendered-PDF Property-Based & Differential Layout Invariants (Typst 0.15.1 + Poppler)',
  () => {
    it('enforces zero opener spill, >=78% intermediate fill, and 100% text conservation across adversarial archetypes and ALL 6 trim presets', async () => {
      const archetypes: readonly AdversarialScenarioConfig[] = [
        {
          seed: 101,
          style: 'long-4x350',
          childCount: 11,
          spouseCount: 1,
          eventCount: 22,
          includePortrait: true,
          includeExhibits: true,
          includeBlockquotes: false,
          includeConsecutiveHeadings: false,
          nonEnglish: false,
        },
        {
          seed: 202,
          style: 'wall-of-text-900',
          childCount: 16,
          spouseCount: 2,
          eventCount: 45,
          includePortrait: true,
          includeExhibits: true,
          includeBlockquotes: true,
          includeConsecutiveHeadings: true,
          nonEnglish: true,
        },
        {
          seed: 303,
          style: 'micro-30x1',
          childCount: 4,
          spouseCount: 1,
          eventCount: 0,
          includePortrait: true,
          includeExhibits: false,
          includeBlockquotes: false,
          includeConsecutiveHeadings: false,
          nonEnglish: false,
        },
        {
          seed: 404,
          style: 'footnote-storm',
          childCount: 8,
          spouseCount: 2,
          eventCount: 14,
          includePortrait: true,
          includeExhibits: true,
          includeBlockquotes: true,
          includeConsecutiveHeadings: true,
          nonEnglish: true,
        },
      ];

      for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
        // Run primary 4x350-word + wall-of-text across EVERY trim preset, and micro/footnote-storm on portrait + narrow + landscape
        const selected =
          trimPreset === 'quarto-8.5x11' || trimPreset === 'trade-6x9' || trimPreset === 'us-letter-landscape'
            ? archetypes
            : archetypes.slice(0, 2);

        for (const cfg of selected) {
          const { bundle, siteConfig, extraFiles } = buildAdversarialSyntheticBundle(cfg);
          const ir = await compileBookIr({
            bundle,
            siteConfig,
            options: { generatedAtIso: GENERATED_AT_ISO },
          });
          const vol = ir.volumes[0];
          expect(vol).toBeDefined();
          if (!vol) continue;

          const typSource = emitTypstVolumeFromIr(ir, vol, {
            trimPreset,
            resolveMediaPath: (file) => (extraFiles[file] ? file : null),
          });
          const sc = compileAndLintTypstVolume({
            typSource,
            trimPreset,
            expectedVolume: vol,
            extraFiles,
          });

          expect(
            sc.violations.filter((v) => v.severity === 'error'),
            `${trimPreset} / ${cfg.style} failed:\n${formatLayoutScorecardMarkdown(sc, `${trimPreset} ${cfg.style}`)}`
          ).toEqual([]);
          expect(sc.openerSpills).toBe(0);
          expect(sc.sparseIntermediatePages).toBe(0);
          expect(sc.orphanProsePages).toBe(0);
          expect(sc.emptyContinuedPages).toBe(0);
          expect(sc.strandedHeadings).toBe(0);
          expect(sc.marginBleeds).toBe(0);
          expect(sc.bboxOverlaps).toBe(0);
          expect(sc.textConservationOk).toBe(true);
        }
      }
    }, 180_000);

    it('passes the mixed tall/wide exhibit, consecutive blockquote/subheading, 40-event table, and long-endnote gauntlet across quarto-8.5x11, narrow trade-6x9, and us-letter-landscape', async () => {
      const trims: readonly BookTrimPresetId[] = ['quarto-8.5x11', 'trade-6x9', 'us-letter-landscape'];
      for (const trimPreset of trims) {
        const { bundle, siteConfig, extraFiles } = buildAdversarialSyntheticBundle({
          seed: 909,
          style: 'exhibit-quote-event-gauntlet',
          childCount: 12,
          spouseCount: 2,
          eventCount: 40,
          includePortrait: true,
          includeExhibits: true,
          includeBlockquotes: true,
          includeConsecutiveHeadings: true,
          nonEnglish: true,
        });
        const ir = await compileBookIr({
          bundle,
          siteConfig,
          options: { generatedAtIso: GENERATED_AT_ISO },
        });
        const vol = ir.volumes[0];
        expect(vol).toBeDefined();
        if (!vol) continue;

        const typSource = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          resolveMediaPath: (file) => (extraFiles[file] ? file : null),
        });
        const sc = compileAndLintTypstVolume({
          typSource,
          trimPreset,
          expectedVolume: vol,
          extraFiles,
        });

        expect(
          sc.violations.filter((v) => v.severity === 'error'),
          `Gauntlet (${trimPreset}) failed:\n${formatLayoutScorecardMarkdown(sc, `Gauntlet ${trimPreset}`)}`
        ).toEqual([]);
        expect(sc.openerSpills).toBe(0);
        expect(sc.sparseIntermediatePages).toBe(0);
        expect(sc.marginBleeds).toBe(0);
        expect(sc.bboxOverlaps).toBe(0);
        expect(sc.textConservationOk).toBe(true);
        if (sc.minIntermediateFillRatio !== null) {
          expect(sc.minIntermediateFillRatio).toBeGreaterThanOrEqual(0.78);
        }
      }
    }, 180_000);

    it('satisfies seeded fast-check property invariants across randomized synthetic biographies and trims', async () => {
      const arbConfig = fc.record({
        seed: fc.integer({ min: 1, max: 9999 }),
        style: fc.constantFrom<AdversarialScenarioConfig['style']>(
          'long-4x350',
          'wall-of-text-900',
          'micro-30x1',
          'footnote-storm',
          'mixed-adversarial'
        ),
        trimPreset: fc.constantFrom<BookTrimPresetId>(...BOOK_TRIM_PRESET_IDS),
        childCount: fc.integer({ min: 0, max: 16 }),
        spouseCount: fc.integer({ min: 0, max: 2 }),
        eventCount: fc.constantFrom(0, 6, 18, 40),
        includePortrait: fc.boolean(),
        includeExhibits: fc.boolean(),
        includeBlockquotes: fc.boolean(),
        includeConsecutiveHeadings: fc.boolean(),
        nonEnglish: fc.boolean(),
      });

      await fc.assert(
        fc.property(arbConfig, async ({ trimPreset, ...cfg }) => {
          const { bundle, siteConfig, extraFiles } = buildAdversarialSyntheticBundle(cfg);
          const ir = await compileBookIr({
            bundle,
            siteConfig,
            options: { generatedAtIso: GENERATED_AT_ISO },
          });
          const vol = ir.volumes[0];
          if (!vol) throw new Error('Expected at least 1 volume');

          const typSource = emitTypstVolumeFromIr(ir, vol, {
            trimPreset,
            resolveMediaPath: (file) => (extraFiles[file] ? file : null),
          });
          const sc = compileAndLintTypstVolume({
            typSource,
            trimPreset,
            expectedVolume: vol,
            extraFiles,
          });
          expect(
            sc.violations.filter((v) => v.severity === 'error'),
            `Seed ${cfg.seed} (${trimPreset} / ${cfg.style}) failed:\n${formatLayoutScorecardMarkdown(sc)}`
          ).toEqual([]);
        }),
        { numRuns: 8, seed: 20261213, endOnFailure: true }
      );
    }, 180_000);

    it('passes differential monotonicity, Pass-1 vs Pass-2 convergence, and stub-vs-real image geometry parity on compact synthetic fixtures plus Demo quarto smoke check', async () => {
      // 1. Compact synthetic fixture differential monotonicity across 4 trims + Pass 1 vs Pass 2 convergence (fast, <180 MB RAM)
      const {
        bundle: synthBundle,
        siteConfig: synthConfig,
        extraFiles: synthFiles,
      } = buildAdversarialSyntheticBundle({
        seed: 4242,
        style: 'long-4x350',
        childCount: 8,
        spouseCount: 1,
        eventCount: 20,
        includePortrait: true,
        includeExhibits: true,
        includeBlockquotes: true,
        includeConsecutiveHeadings: true,
        nonEnglish: false,
      });
      const synthDims: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {};
      for (const [file, bytes] of Object.entries(synthFiles)) {
        const parsed = parseImageBytesDimensions(bytes);
        if (parsed) {
          synthDims[file] = { widthPx: parsed.width, heightPx: parsed.height };
        } else {
          const text = Buffer.from(bytes).toString('utf8');
          const mW = /\bwidth="(\d+)"/.exec(text);
          const mH = /\bheight="(\d+)"/.exec(text);
          if (mW?.[1] && mH?.[1]) {
            synthDims[file] = { widthPx: Number(mW[1]), heightPx: Number(mH[1]) };
          }
        }
      }
      const synthIr = await compileBookIr({
        bundle: synthBundle,
        siteConfig: synthConfig,
        options: {
          generatedAtIso: GENERATED_AT_ISO,
          imageDimensionsByFile: synthDims,
        },
      });
      const synthVol = synthIr.volumes[0];
      expect(synthVol).toBeDefined();
      if (!synthVol) return;

      const resolveSynthMedia = (file: string) => (synthFiles[file] ? file : null);
      const trims: readonly BookTrimPresetId[] = [
        'trade-6x9',
        'small-9x7-landscape',
        'quarto-8.5x11',
        'us-letter-landscape',
      ];
      const resultsByTrim: Array<{
        readonly trimPreset: BookTrimPresetId;
        readonly areaSqIn: number;
        readonly scorecard: LayoutScorecard;
      }> = [];

      for (const trimPreset of trims) {
        const typ1 = emitTypstVolumeFromIr(synthIr, synthVol, {
          trimPreset,
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          resolveMediaPath: resolveSynthMedia,
          imageDimensionsByFile: synthDims,
        });
        const sc1 = compileAndLintTypstVolume({
          typSource: typ1,
          trimPreset,
          expectedVolume: synthVol,
          extraFiles: synthFiles,
          stubImages: true,
        });
        expect(
          sc1.violations,
          `Synthetic differential (${trimPreset}) failed layout lint:\n${formatLayoutScorecardMarkdown(sc1, `Synth ${trimPreset}`)}`
        ).toEqual([]);
        expect(sc1.textConservationOk).toBe(true);
        resultsByTrim.push({
          trimPreset,
          areaSqIn: computeTrimLiveTextArea(trimPreset).liveAreaSqIn,
          scorecard: sc1,
        });
      }

      // Differential monotonicity: smallest printable area (trade-6x9) should never have fewer pages than largest (quarto)
      const tradePages = resultsByTrim.find((r) => r.trimPreset === 'trade-6x9')?.scorecard.totalPages ?? 0;
      const quartoPages =
        resultsByTrim.find((r) => r.trimPreset === 'quarto-8.5x11')?.scorecard.totalPages ?? 0;
      expect(tradePages).toBeGreaterThanOrEqual(quartoPages);

      // 2. Stub-image vs real-image exact layout geometry parity + Pass-1 vs Pass-2 convergence on compact fixture
      if (TYPST_BIN) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-diff-p1p2-'));
        try {
          for (const [relPath, bytes] of Object.entries(synthFiles)) {
            const dest = path.join(tmpDir, relPath.replace(/^\/+/, ''));
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, bytes);
          }
          const p1Typ = path.join(tmpDir, 'p1.typ');
          fs.writeFileSync(
            p1Typ,
            emitTypstVolumeFromIr(synthIr, synthVol, {
              trimPreset: 'quarto-8.5x11',
              resolveMediaPath: resolveSynthMedia,
              imageDimensionsByFile: synthDims,
            }),
            'utf8'
          );
          const stubReport = queryTypstReport(
            TYPST_BIN,
            p1Typ,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            true
          );
          const realReport = queryTypstReport(
            TYPST_BIN,
            p1Typ,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          expect(stubReport).toEqual(realReport);

          const rawIntro1 = queryTypstReport(
            TYPST_BIN,
            p1Typ,
            tmpDir,
            '(pageMap: query(<kinloom-page-map>).first().value, totalPages: query(<kinloom-layout-report>).first().location().page())',
            '<kinloom-page-map>',
            true
          ) as { readonly pageMap?: unknown; readonly totalPages?: number };
          const map1 = parseTypstPageMapEntries(rawIntro1.pageMap);
          const norm = normalizeBookPageCount(rawIntro1.totalPages ?? synthVol.estimatedPages);

          const p2Typ = path.join(tmpDir, 'p2.typ');
          const p2Pdf = path.join(tmpDir, 'p2.pdf');
          fs.writeFileSync(
            p2Typ,
            emitTypstVolumeFromIr(synthIr, synthVol, {
              trimPreset: 'quarto-8.5x11',
              actualPageCount: norm.finalPages,
              resolveMediaPath: resolveSynthMedia,
              imageDimensionsByFile: synthDims,
              resolvedChartFolios: map1.chartFolios,
              resolvedPersonPages: map1.personPages,
              padLedgerPages: norm.ledgerPages,
              padEvenVerso: norm.versoPad,
            }),
            'utf8'
          );
          runTypstBoundedSync(TYPST_BIN, [
            'compile',
            '--input',
            'kinloom-stub-images=true',
            '--root',
            tmpDir,
            p2Typ,
            p2Pdf,
          ]);
          const rawP2Pages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(p2Pdf))).pageCount;
          expect(rawP2Pages).toBe(norm.finalPages);

          const rawMap2 = queryTypstReport(
            TYPST_BIN,
            p2Typ,
            tmpDir,
            'query(<kinloom-page-map>).first().value',
            '<kinloom-page-map>',
            true
          );
          const map2 = parseTypstPageMapEntries(rawMap2);
          expect(map2.personPages).toEqual(map1.personPages);
          expect(map2.chartFolios).toEqual(map1.chartFolios);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }

      // 3. Single-trim public Demo archive smoke check using zero-decode image stubs (~300 MB RAM)
      const { siteConfig, bundle, referenceYear, imageDimensionsByFile } = loadDemoArchive();
      const ir = await compileBookIr({
        bundle,
        siteConfig,
        options: {
          edition: 'public',
          includeLiving: false,
          allowLivingPortraits: false,
          generatedAtIso: GENERATED_AT_ISO,
          referenceYear,
          imageDimensionsByFile,
        },
      });
      const vol = ir.volumes[0];
      expect(vol).toBeDefined();
      if (!vol) return;
      const resolveDemoMediaPath = (url: string) => {
        if (!url.startsWith('/media/')) return null;
        const rel = url.slice(1);
        return fs.existsSync(path.join(DEMO_PUBLIC_DIR, rel)) ? `/${rel}` : null;
      };
      const demoTyp = emitTypstVolumeFromIr(ir, vol, {
        trimPreset: 'quarto-8.5x11',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        resolveMediaPath: resolveDemoMediaPath,
        imageDimensionsByFile,
      });
      const demoSc = compileAndLintTypstVolume({
        typSource: demoTyp,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: vol,
        mediaSourceDir: path.join(DEMO_PUBLIC_DIR, 'media'),
        stubImages: true,
      });
      expect(
        demoSc.violations,
        `Demo archive (quarto-8.5x11) failed layout lint:\n${formatLayoutScorecardMarkdown(demoSc, 'Demo quarto-8.5x11')}`
      ).toEqual([]);
      expect(demoSc.textConservationOk).toBe(true);
    }, 180_000);

    it('enforces zero opener spill and Tier 2 privacy across Prototype v2 stress Archetypes A–D on quarto-8.5x11 and trade-6x9', async () => {
      if (!TYPST_BIN) return;
      const { siteConfig, bundle, livingNames, livingSecretStrings } = buildSyntheticArchetypeFixture();
      const extraFiles: Record<string, Uint8Array> = {
        '/media/thomas-portrait.svg': makeSyntheticPng(240, 300),
      };
      const resolveFixtureMedia = (file: string): string | null =>
        file === '/media/thomas-portrait.svg' ? '/media/thomas-portrait.svg' : null;
      const dims = { '/media/thomas-portrait.svg': { widthPx: 240, heightPx: 300 } };

      for (const edition of ['public', 'private'] as const) {
        const ir = await compileBookIr({
          bundle,
          siteConfig,
          options: {
            edition,
            includeLiving: edition === 'private',
            allowLivingPortraits: false,
            generatedAtIso: GENERATED_AT_ISO,
            referenceYear: 2026,
            imageDimensionsByFile: dims,
          },
        });
        const vol = ir.volumes[0];
        expect(vol).toBeDefined();
        if (!vol) continue;

        for (const trimPreset of ['quarto-8.5x11', 'trade-6x9'] as const) {
          const typSource = emitTypstVolumeFromIr(ir, vol, {
            trimPreset,
            binding: 'hardcover-casewrap-glossy',
            paperStock: '80lb-coated-white-color',
            resolveMediaPath: resolveFixtureMedia,
            imageDimensionsByFile: dims,
          });

          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-v2-arch-'));
          try {
            const mediaDest = path.join(tmpDir, 'media', 'thomas-portrait.svg');
            fs.mkdirSync(path.dirname(mediaDest), { recursive: true });
            fs.writeFileSync(mediaDest, extraFiles['/media/thomas-portrait.svg']!);
            const typPath = path.join(tmpDir, 'book.typ');
            const pdfPath = path.join(tmpDir, 'book.pdf');
            fs.writeFileSync(typPath, typSource, 'utf8');
            runTypstBoundedSync(TYPST_BIN, ['compile', '--root', tmpDir, typPath, pdfPath]);

            const layoutProbes = queryTypstReport(
              TYPST_BIN,
              typPath,
              tmpDir,
              'query(<kinloom-layout-report>).first().value',
              '<kinloom-layout-report>',
              false
            );
            const bboxLayoutXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
              encoding: 'utf8',
              maxBuffer: 64 * 1024 * 1024,
            });
            const plainPdfText = execFileSync('pdftotext', [pdfPath, '-'], {
              encoding: 'utf8',
              maxBuffer: 64 * 1024 * 1024,
            });

            const sc = analyzeRenderedPdfLayout({
              bboxLayoutXml,
              layoutProbes,
              trimPreset,
              expectedVolume: vol,
            });
            expect(
              sc.openerSpills,
              `Opener spill on ${edition} ${trimPreset}:\n${formatLayoutScorecardMarkdown(sc, `${edition} ${trimPreset}`)}`
            ).toBe(0);
            expect(
              sc.errorCount,
              `Layout errors on ${edition} ${trimPreset}:\n${formatLayoutScorecardMarkdown(sc, `${edition} ${trimPreset}`)}`
            ).toBe(0);

            if (edition === 'public') {
              for (const ln of livingNames) {
                expect(plainPdfText).not.toContain(ln);
              }
              expect(plainPdfText).not.toContain('Living Family Connections');
            } else {
              const compactPdfText = plainPdfText.replace(/\s+/g, '');
              expect(plainPdfText).toContain('Living Family Connections');
              expect(compactPdfText).toContain('PARENTS-IN-LAW(2-HOP)');
              expect(compactPdfText).toContain('GRANDPARENTS(2-HOP)');
              expect(plainPdfText).toContain('b. 1948');
              for (const secret of livingSecretStrings) {
                expect(plainPdfText).not.toContain(secret);
              }
            }
          } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          }
        }
      }
    }, 180_000);

    it('renders multi-volume title pages without leading em-dash or descender collision and balances subheading continuations across portrait and landscape', () => {
      if (!TYPST_BIN) return;
      const makeLongPara = (lead: string, sentences: number): string => {
        const parts = [lead];
        for (let i = 1; i <= sentences; i += 1) {
          parts.push(
            `County probate dockets and township tax rolls from District ${i} document steady parcel stewardship, annual grain harvests, and recorded quitclaim deeds filed at the courthouse during the autumn term of 18${60 + (i % 35)}.`
          );
        }
        return parts.join(' ');
      };

      const shortP1 =
        'William Mercer was born in 1828 in Pleasant Township, Wayne County, Ohio, where his parents cleared timberland along the creek valley and established a modest farmstead near the county road.';
      const shortP2 =
        'Following his marriage in 1851 to Clara Vance, the household expanded across two adjoining forty-acre parcels recorded on the township plat map and verified in decennial federal census schedules.';
      const medHeading = 'AGRICULTURAL TENURE AND TOWNSHIP SERVICE IN WAYNE COUNTY (1852–1879)';
      const medPara = makeLongPara(
        'Across three decades in Pleasant Township, William Mercer maintained continuous title to the northwest quarter-section and served several terms as road supervisor and school district clerk.',
        8
      );
      const longOpenerPara = makeLongPara(
        'Clara Vance Mercer managed the homestead accounts and township correspondence after 1851, maintaining careful ledger entries across thirty harvests.',
        14
      );
      const finalHeading = 'WIDOWHOOD IN PLEASANT TOWNSHIP AND THE MICHIGAN MIGRATION LINK (1880–1906)';
      const finalPara = makeLongPara(
        'During the final quarter-century of the household record, estate settlements, rural mail route directories, and county court ledgers traced the gradual westward relocation of adult children toward southern Michigan.',
        9
      );

      const mkBlocks = (middlePara: string) => [
        {
          kind: 'paragraph' as const,
          plainText: shortP1,
          runs: [{ kind: 'text' as const, text: shortP1 }],
          dropCap: true,
        },
        { kind: 'paragraph' as const, plainText: shortP2, runs: [{ kind: 'text' as const, text: shortP2 }] },
        {
          kind: 'heading' as const,
          plainText: medHeading,
          runs: [{ kind: 'text' as const, text: medHeading }],
        },
        {
          kind: 'paragraph' as const,
          plainText: middlePara,
          runs: [{ kind: 'text' as const, text: middlePara }],
        },
        {
          kind: 'heading' as const,
          plainText: finalHeading,
          runs: [{ kind: 'text' as const, text: finalHeading }],
        },
        {
          kind: 'paragraph' as const,
          plainText: finalPara,
          runs: [{ kind: 'text' as const, text: finalPara }],
        },
      ];

      const events = [
        {
          id: 'ev1',
          dateLabel: '1828',
          sortYear: 1828,
          kind: 'Birth',
          titleLabel: 'Birth in Pleasant Township',
          placeLabel: 'Pleasant Township, Ohio',
          confidence: 'confirmed' as const,
          citationIndices: [1],
        },
        {
          id: 'ev2',
          dateLabel: '14 Oct 1851',
          sortYear: 1851,
          kind: 'Marriage',
          titleLabel: 'Marriage to Clara Vance',
          placeLabel: 'Wayne County, Ohio',
          confidence: 'confirmed' as const,
          citationIndices: [2],
        },
        {
          id: 'ev3',
          dateLabel: '1860',
          sortYear: 1860,
          kind: 'Census',
          titleLabel: 'Federal Census Household Enumerated',
          placeLabel: 'Pleasant Township, Ohio',
          confidence: 'confirmed' as const,
          citationIndices: [3],
        },
        {
          id: 'ev4',
          dateLabel: '1906',
          sortYear: 1906,
          kind: 'Death',
          titleLabel: 'Estate Probate & Burial Register',
          placeLabel: 'Pleasant Township, Ohio',
          confidence: 'confirmed' as const,
          citationIndices: [4],
        },
      ];

      const blocksF3 = mkBlocks(medPara);
      const blocksF4 = mkBlocks(longOpenerPara);

      const buildSynthIr = (totalVolumes: number): BookIntermediateRepresentation => {
        const volume: BookIrVolume = {
          volumeNumber: 1,
          totalVolumes,
          volumeTitle: totalVolumes > 1 ? 'Alder Family Archive — Volume I of III' : 'Alder Family Archive',
          yearSpan: '1828–1906',
          personRangeLabel: 'William Mercer — Clara Vance Mercer',
          registerRangeLabel: '#F-3 – #F-4',
          chapters: [
            {
              id: 'ch-1',
              number: 1,
              romanNumeral: 'I',
              title: 'Generation I · Frontier Founders',
              subtitle: 'Pleasant Township and northern migration lines',
              people: [
                {
                  id: 'p-mercer',
                  displayName: 'William Mercer',
                  sortName: 'Mercer, William',
                  registerNumber: 'F-3',
                  dossierNumber: 1,
                  generationRoman: 'I',
                  lifespan: '1828–1906',
                  birthYear: 1828,
                  deathYear: 1906,
                  birthDateLabel: '1828',
                  birthPlace: 'Pleasant Township, Wayne County, Ohio',
                  deathDateLabel: '1906',
                  deathPlace: 'Pleasant Township, Wayne County, Ohio',
                  parentNames: ['Thomas Mercer', 'Hannah Reed'],
                  spouseNames: ['Clara Vance (m. 1851)'],
                  childNames: ['Arthur Mercer', 'Eleanor Mercer'],
                  biographyParagraphs: blocksF3.map((b) =>
                    b.kind === 'heading' ? `**${b.plainText}**` : b.plainText
                  ),
                  narrativeBlocks: blocksF3,
                  events,
                  media: [],
                  citationIndices: [1, 2, 3, 4],
                  estimatedLines: 90,
                  entryKind: 'full_dossier',
                },
                {
                  id: 'p-clara',
                  displayName: 'Clara Vance Mercer',
                  sortName: 'Mercer, Clara Vance',
                  registerNumber: 'F-4',
                  dossierNumber: 2,
                  generationRoman: 'I',
                  lifespan: '1831–1906',
                  birthYear: 1831,
                  deathYear: 1906,
                  birthDateLabel: '1831',
                  birthPlace: 'Pleasant Township, Wayne County, Ohio',
                  deathDateLabel: '1906',
                  deathPlace: 'Pleasant Township, Wayne County, Ohio',
                  parentNames: ['Joseph Vance', 'Martha Cole'],
                  spouseNames: ['William Mercer (m. 1851)'],
                  childNames: ['Arthur Mercer', 'Eleanor Mercer'],
                  biographyParagraphs: blocksF4.map((b) =>
                    b.kind === 'heading' ? `**${b.plainText}**` : b.plainText
                  ),
                  narrativeBlocks: blocksF4,
                  events,
                  media: [],
                  citationIndices: [1, 2, 3, 4],
                  estimatedLines: 110,
                  entryKind: 'full_dossier',
                },
              ],
            },
          ],
          photoPlates: [],
          galleryPlates: [],
          indexEntries: [],
          estimatedPages: 24,
          personCount: 2,
        };

        return {
          schemaVersion: BOOK_IR_SCHEMA_VERSION,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          contentHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
          title: 'Alder Family Archive',
          subtitle: 'A Documented Genealogy and Archival Chronicle of the Alder and Mercer Families',
          familyName: 'Alder',
          edition: 'public',
          editionLabel: 'Public Archival Edition',
          editionYear: '2026',
          compiledDateLabel: '2026-12-15',
          generatedAt: GENERATED_AT_ISO,
          privacyNotice: 'Public Archival Edition. Living individuals are omitted.',
          stats: {
            includedPeople: 2,
            excludedLivingPeople: 0,
            includedEvents: events.length * 2,
            includedPlaces: 2,
            includedSources: 4,
            includedMedia: 0,
            excludedLivingMedia: 0,
          },
          volumes: [volume],
          gazetteer: [],
          endnotes: [
            { index: 1, sourceId: 'src-1', title: 'Wayne County Birth Register, Vol. A, p. 14.' },
            { index: 2, sourceId: 'src-2', title: 'Wayne County Marriage Ledger, 1851, p. 88.' },
            { index: 3, sourceId: 'src-3', title: 'U.S. Federal Census, Pleasant Township, Ohio, 1860.' },
            { index: 4, sourceId: 'src-4', title: 'Wayne County Probate Docket 412, 1906.' },
          ],
        };
      };

      const multiIr = buildSynthIr(3);
      const multiVol = multiIr.volumes[0]!;

      for (const trimPreset of ['quarto-8.5x11', 'us-letter-landscape'] as const) {
        const typSource = emitTypstVolumeFromIr(multiIr, multiVol, { trimPreset });
        const coverTyp = emitTypstCoverFromIr(multiIr, multiVol, { trimPreset, actualPageCount: 24 });
        expect(coverTyp).toContain('Volume I of III');

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-bugfix-repro-'));
        try {
          const typPath = path.join(tmpDir, 'book.typ');
          const pdfPath = path.join(tmpDir, 'book.pdf');
          const coverTypPath = path.join(tmpDir, 'cover.typ');
          const coverPdfPath = path.join(tmpDir, 'cover.pdf');
          fs.writeFileSync(typPath, typSource, 'utf8');
          fs.writeFileSync(coverTypPath, coverTyp, 'utf8');
          runTypstBoundedSync(TYPST_BIN, ['compile', '--root', tmpDir, typPath, pdfPath]);
          runTypstBoundedSync(TYPST_BIN, ['compile', '--root', tmpDir, coverTypPath, coverPdfPath]);

          const coverText = execFileSync('pdftotext', [coverPdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 8 * 1024 * 1024,
          });
          expect(coverText).toContain('Alder Family Archive');
          expect(coverText).toContain('Volume I of III');
          expect(coverText).not.toMatch(/^\s*[—–-]\s*Volume/m);

          const layoutProbes = queryTypstReport(
            TYPST_BIN,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxLayoutXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const pages = parsePdftotextBboxLayout(bboxLayoutXml);

          const titlePage = pages[2];
          expect(titlePage).toBeDefined();
          const titleLine = titlePage?.lines.find((l) => l.text.includes('Alder Family Archive'));
          const volLine = titlePage?.lines.find((l) => l.text.includes('Volume I of III'));
          expect(titleLine).toBeDefined();
          expect(volLine).toBeDefined();
          expect(titleLine?.text).not.toContain('Volume');
          expect(volLine?.text.trim()).toBe('Volume I of III');
          expect((volLine?.yMin ?? 0) - (titleLine?.yMax ?? 0)).toBeGreaterThanOrEqual(5);

          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml,
            layoutProbes,
            trimPreset,
            expectedVolume: multiVol,
          });
          expect(
            sc.errorCount,
            `Layout errors on ${trimPreset}:\n${formatLayoutScorecardMarkdown(sc, trimPreset)}`
          ).toBe(0);
          expect(sc.openerSpills).toBe(0);
          expect(sc.openerUnderfillWastes).toBe(0);
          expect(sc.orphanedColumnHeadings).toBe(0);
          expect(sc.columnImbalances).toBe(0);
          expect(sc.titleLeadingPunctuation).toBe(0);
          expect(sc.titleLineCollisions).toBe(0);
          expect(sc.textConservationOk).toBe(true);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }

      const singleIr = buildSynthIr(1);
      const singleVol = singleIr.volumes[0]!;
      const singleTyp = emitTypstVolumeFromIr(singleIr, singleVol, { trimPreset: 'quarto-8.5x11' });
      const singleSc = compileAndLintTypstVolume({
        typSource: singleTyp,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: singleVol,
        stubImages: false,
      });
      expect(singleSc.passed).toBe(true);
      expect(singleTyp).not.toContain('Volume I of');
      expect(singleTyp).toContain('costs: (hyphenation: 250%, runt: 200%, widow: 250%, orphan: 200%)');
    }, 120_000);

    it('sweeps every single preset in BOOK_TRIM_PRESET_IDS with zero layout errors', () => {
      if (!TYPST_BIN) return;
      const makePara = (lead: string, n: number): string => {
        const parts = [lead];
        for (let i = 1; i <= n; i += 1) {
          parts.push(
            `County probate dockets and township tax rolls from District ${i} document steady parcel stewardship, annual grain harvests, and recorded quitclaim deeds filed during autumn 18${60 + (i % 35)}.`
          );
        }
        return parts.join(' ');
      };
      const blocks = [
        {
          kind: 'paragraph' as const,
          plainText:
            'William Mercer was born in 1828 in Pleasant Township, Wayne County, Ohio, where his parents established a timberland farmstead.',
          runs: [
            {
              kind: 'text' as const,
              text: 'William Mercer was born in 1828 in Pleasant Township, Wayne County, Ohio, where his parents established a timberland farmstead.',
            },
          ],
          dropCap: true,
        },
        {
          kind: 'heading' as const,
          plainText: 'AGRICULTURAL TENURE AND TOWNSHIP SERVICE (1852–1879)',
          runs: [{ kind: 'text' as const, text: 'AGRICULTURAL TENURE AND TOWNSHIP SERVICE (1852–1879)' }],
        },
        {
          kind: 'paragraph' as const,
          plainText: makePara(
            'Across three decades in Pleasant Township, William Mercer maintained title.',
            7
          ),
          runs: [
            {
              kind: 'text' as const,
              text: makePara(
                'Across three decades in Pleasant Township, William Mercer maintained title.',
                7
              ),
            },
          ],
        },
      ];
      const events = [
        {
          id: 'ev1',
          dateLabel: '1828',
          sortYear: 1828,
          kind: 'Birth',
          titleLabel: 'Birth in Pleasant Township',
          placeLabel: 'Pleasant Township, Ohio',
          confidenceTier: 'confirmed' as const,
          confidenceLabel: 'Confirmed' as const,
          citationIndices: [1],
        },
        {
          id: 'ev2',
          dateLabel: '14 Oct 1851',
          sortYear: 1851,
          kind: 'Marriage',
          titleLabel: 'Marriage to Clara Vance',
          placeLabel: 'Wayne County, Ohio',
          confidenceTier: 'confirmed' as const,
          confidenceLabel: 'Confirmed' as const,
          citationIndices: [1],
        },
        {
          id: 'ev3',
          dateLabel: '1906',
          sortYear: 1906,
          kind: 'Death',
          titleLabel: 'Estate Probate in Wayne County',
          placeLabel: 'Pleasant Township, Ohio',
          confidenceTier: 'confirmed' as const,
          confidenceLabel: 'Confirmed' as const,
          citationIndices: [1],
        },
      ];
      const vol: BookIrVolume = {
        volumeNumber: 1,
        totalVolumes: 1,
        volumeTitle: 'Alder Family Archive',
        yearSpan: '1828–1906',
        personRangeLabel: 'William Mercer',
        registerRangeLabel: '#1',
        chapters: [
          {
            id: 'ch-1',
            number: 1,
            romanNumeral: 'I',
            title: 'Generation I · Frontier Founders',
            subtitle: 'Pleasant Township records',
            people: [
              {
                id: 'p-mercer-all-trims',
                displayName: 'William Mercer',
                sortName: 'Mercer, William',
                registerNumber: '1',
                dossierNumber: 1,
                generationRoman: 'I',
                lifespan: '1828–1906',
                birthYear: 1828,
                deathYear: 1906,
                birthDateLabel: '1828',
                birthPlace: 'Pleasant Township, Wayne County, Ohio',
                deathDateLabel: '1906',
                deathPlace: 'Pleasant Township, Wayne County, Ohio',
                parentNames: ['Thomas Mercer', 'Hannah Reed'],
                spouseNames: ['Clara Vance (m. 1851)'],
                childNames: ['Arthur Mercer'],
                biographyParagraphs: blocks.map((b) =>
                  b.kind === 'heading' ? `**${b.plainText}**` : b.plainText
                ),
                narrativeBlocks: blocks,
                events,
                media: [],
                citationIndices: [1],
                estimatedLines: 60,
                entryKind: 'full_dossier',
              },
            ],
          },
        ],
        photoPlates: [],
        galleryPlates: [],
        indexEntries: [],
        estimatedPages: 24,
        personCount: 1,
      };
      const ir: BookIntermediateRepresentation = {
        schemaVersion: BOOK_IR_SCHEMA_VERSION,
        engineVersion: BOOK_TYPST_ENGINE_VERSION,
        contentHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
        title: 'Alder Family Archive',
        subtitle: 'A Documented Genealogy of the Alder Line',
        familyName: 'Alder',
        edition: 'public',
        editionLabel: 'Public Archival Edition',
        editionYear: '2026',
        compiledDateLabel: '2026-12-15',
        generatedAt: GENERATED_AT_ISO,
        privacyNotice: 'Public Archival Edition. Living individuals are omitted.',
        stats: {
          includedPeople: 1,
          excludedLivingPeople: 0,
          includedEvents: events.length,
          includedPlaces: 1,
          includedSources: 1,
          includedMedia: 0,
          excludedLivingMedia: 0,
        },
        volumes: [vol],
        gazetteer: [],
        endnotes: [{ index: 1, sourceId: 'src-1', title: 'Wayne County Probate Docket 412, 1906.' }],
      };

      expect(BOOK_TRIM_PRESET_IDS.length).toBe(6);
      for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
        const typSource = emitTypstVolumeFromIr(ir, vol, { trimPreset });
        const sc = compileAndLintTypstVolume({
          typSource,
          trimPreset,
          expectedVolume: vol,
          stubImages: false,
        });
        expect(
          sc.errorCount,
          `Trim sweep failed on ${trimPreset}:\n${formatLayoutScorecardMarkdown(sc, trimPreset)}`
        ).toBe(0);
        expect(sc.gutterBleeds).toBe(0);
        expect(sc.tableOrphanRows).toBe(0);
        expect(sc.figureOrderViolations).toBe(0);
        expect(sc.textConservationOk).toBe(true);
      }
    }, 180_000);

    it('emits monotonic Fig. 1..N captions with zero orphan citations across rail, opener-main, continuation, demoted-rail, and unresolved exhibits', async () => {
      // Scenario A: rail exhibit + opener-main panoramic cited in paragraph 2 (AFTER a continuation scan cited in paragraph 1) + continuation exhibits
      const mediaFiles: Record<string, Uint8Array> = {
        '/media/synth-fig-rail.svg': makeSyntheticPng(700, 900),
        '/media/synth-fig-p1.svg': makeSyntheticPng(900, 1200),
        '/media/synth-fig-pan.svg': makeSyntheticPng(1600, 420),
        '/media/synth-fig-c2.svg': makeSyntheticPng(1200, 800),
        '/media/synth-fig-c3.svg': makeSyntheticPng(1200, 850),
      };
      const imageDimensionsByFile: Record<string, { readonly widthPx: number; readonly heightPx: number }> = {
        '/media/synth-fig-rail.svg': { widthPx: 700, heightPx: 900 },
        '/media/synth-fig-p1.svg': { widthPx: 900, heightPx: 1200 },
        '/media/synth-fig-pan.svg': { widthPx: 1600, heightPx: 420 },
        '/media/synth-fig-c2.svg': { widthPx: 1200, heightPx: 800 },
        '/media/synth-fig-c3.svg': { widthPx: 1200, heightPx: 850 },
        '/media/synth-fig-missing.webp': { widthPx: 1000, heightPx: 700 },
      };

      const bundleA: ArchiveBundle = {
        schemaVersion: 1,
        generatedAt: GENERATED_AT_ISO,
        people: [
          {
            id: 'p_fig_order',
            slug: 'p-fig-order',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M',
            birth_edtf: '1842-03-14',
            death_edtf: '1918-11-02',
            is_living: false,
            lineage_group: 'ancestor',
            primary_place_id: 'pl-cedar',
          },
        ],
        places: [
          {
            id: 'pl-cedar',
            name: 'Cedar Valley, Cedar County, Iowa',
            lat: 42.12,
            lng: -92.34,
            summary: 'Synthetic agricultural township.',
          },
        ],
        sources: [
          {
            id: 'src-rail',
            citation: 'Cedar County Cemetery Register, Lot 14.',
            source_type: 'vital_record',
          },
          { id: 'src-p1', citation: 'Cedar County Deed Book A, p. 42.', source_type: 'land_record' },
          { id: 'src-pan', citation: '1880 Federal Census, Cedar Township, ED 12.', source_type: 'census' },
          { id: 'src-c2', citation: 'Cedar County Probate Docket 88.', source_type: 'probate' },
          { id: 'src-c3', citation: 'Mercer County Plat Atlas, 1895.', source_type: 'map' },
        ],
        events: [
          {
            id: 'ev-1',
            kind: 'birth',
            date_edtf: '1842-03-14',
            place_id: 'pl-cedar',
            description: 'Born in Cedar Valley.',
            participants: [{ person_id: 'p_fig_order', role: 'principal' }],
            sources: [{ source_id: 'src-p1' }],
          },
        ],
        kinship: [],
        residence_spans: [],
        media: [
          {
            id: 'm-rail',
            kind: 'headstone',
            person_id: 'p_fig_order',
            source_id: 'src-rail',
            file: '/media/synth-fig-rail.svg',
            caption: 'Granite headstone of Sidney Jones in Cedar Valley Cemetery.',
          },
          {
            id: 'm-p1',
            kind: 'document_scan',
            person_id: 'p_fig_order',
            source_id: 'src-p1',
            file: '/media/synth-fig-p1.svg',
            caption: 'Recorded warranty deed from Cedar County Book A.',
          },
          {
            id: 'm-pan',
            kind: 'record_scan',
            person_id: 'p_fig_order',
            source_id: 'src-pan',
            file: '/media/synth-fig-pan.svg',
            caption: 'Panoramic 1880 federal census schedule entry for Sidney Jones.',
          },
          {
            id: 'm-c2',
            kind: 'record_scan',
            person_id: 'p_fig_order',
            source_id: 'src-c2',
            file: '/media/synth-fig-c2.svg',
            caption: 'Estate settlement ledger from Probate Docket 88.',
          },
          {
            id: 'm-c3',
            kind: 'document_scan',
            person_id: 'p_fig_order',
            source_id: 'src-c3',
            file: '/media/synth-fig-c3.svg',
            caption: 'Township section plat map showing the Jones homestead.',
          },
        ],
        narratives: [
          {
            id: 'nar-fig-order',
            slug: 'nar-fig-order',
            subject_person_id: 'p_fig_order',
            person_ids: ['p_fig_order'],
            event_ids: [],
            place_ids: ['pl-cedar'],
            media_ids: ['m-rail', 'm-p1', 'm-pan', 'm-c2', 'm-c3'],
            source_ids: ['src-rail', 'src-p1', 'src-pan', 'src-c2', 'src-c3'],
            tags: [],
            title: 'Biographical Chronicle',
            body_md: [
              `${buildSyntheticParagraph(701, 55)} [^src-rail]`,
              `${buildSyntheticParagraph(702, 55)} [^src-p1]`,
              `${buildSyntheticParagraph(703, 55)} [^src-pan]`,
              `${buildSyntheticParagraph(704, 140)}`,
              `${buildSyntheticParagraph(705, 110)} [^src-c2]`,
              `${buildSyntheticParagraph(706, 110)}`,
              `${buildSyntheticParagraph(707, 110)} [^src-c3]`,
              `${buildSyntheticParagraph(708, 110)}`,
            ].join('\n\n'),
          },
        ],
      } as unknown as ArchiveBundle;

      const siteConfig: KinloomSiteConfig = {
        site: {
          title: 'Synthetic Figure Order Monograph',
          subtitle: 'Figure Sequence Verification',
          description: 'Synthetic test archive',
          base_url: 'https://archive.example.com',
          mode: 'public',
        },
        branches: [{ id: 'main', label: 'Main Line' }],
      } as unknown as KinloomSiteConfig;

      const irA = await compileBookIr({
        bundle: bundleA,
        siteConfig,
        options: { generatedAtIso: GENERATED_AT_ISO, imageDimensionsByFile },
      });
      const volA = irA.volumes[0]!;
      const dossierA = volA.chapters[0]?.people[0];
      expect(dossierA?.inlineExhibits?.length).toBeGreaterThanOrEqual(4);

      const resolveSynth = (f: string) => (f in mediaFiles ? f : null);
      const typA = emitTypstVolumeFromIr(irA, volA, {
        trimPreset: 'quarto-8.5x11',
        resolveMediaPath: resolveSynth,
        imageDimensionsByFile,
      });
      const scA = compileAndLintTypstVolume({
        typSource: typA,
        trimPreset: 'quarto-8.5x11',
        expectedVolume: volA,
        extraFiles: mediaFiles,
        stubImages: true,
      });
      expect(
        scA.violations.filter((v) => v.code === 'FIGURE_ORDER_VIOLATION'),
        `Scenario A figure-order violations:\n${formatLayoutScorecardMarkdown(scA, 'FigOrderA')}`
      ).toEqual([]);
      expect(scA.figureOrderViolations).toBe(0);

      // Scenario B: unresolved (.webp / missing) exhibit + rail-demoted exhibit must leave 0 orphan "(See Fig. N)" citations and monotonic Fig. 1..K
      const bundleB: ArchiveBundle = {
        ...bundleA,
        people: [
          ...bundleA.people,
          ...Array.from({ length: 10 }, (_, idx) => ({
            id: `p_child_${idx + 1}`,
            slug: `p-child-${idx + 1}`,
            full_name: `Child Member ${idx + 1} Jones`,
            given_name: `Child ${idx + 1}`,
            surname: 'Jones',
            alt_names: [],
            sex: idx % 2 === 0 ? 'F' : 'M',
            birth_edtf: `${1866 + idx * 2}`,
            death_edtf: `${1935 + idx}`,
            is_living: false,
            lineage_group: 'ancestor',
            primary_place_id: 'pl-cedar',
          })),
        ],
        kinship: Array.from({ length: 10 }, (_, idx) => ({
          id: `kin_c_${idx + 1}`,
          kind: 'parent_child',
          parent_id: 'p_fig_order',
          child_id: `p_child_${idx + 1}`,
        })),
        media: [
          {
            id: 'm-rail',
            kind: 'headstone',
            person_id: 'p_fig_order',
            source_id: 'src-rail',
            file: '/media/synth-fig-rail.svg',
            caption: 'Granite headstone of Sidney Jones in Cedar Valley Cemetery.',
          },
          {
            id: 'm-missing-webp',
            kind: 'document_scan',
            person_id: 'p_fig_order',
            source_id: 'src-p1',
            file: '/media/synth-fig-missing.webp',
            caption: 'Unresolved WebP deed scan omitted by raster resolver.',
          },
          {
            id: 'm-pan',
            kind: 'record_scan',
            person_id: 'p_fig_order',
            source_id: 'src-pan',
            file: '/media/synth-fig-pan.svg',
            caption: 'Panoramic 1880 federal census schedule entry for Sidney Jones.',
          },
          {
            id: 'm-c2',
            kind: 'record_scan',
            person_id: 'p_fig_order',
            source_id: 'src-c2',
            file: '/media/synth-fig-c2.svg',
            caption: 'Estate settlement ledger from Probate Docket 88.',
          },
        ],
      } as unknown as ArchiveBundle;

      const irB = await compileBookIr({
        bundle: bundleB,
        siteConfig,
        options: { generatedAtIso: GENERATED_AT_ISO, imageDimensionsByFile },
      });
      const volB = irB.volumes[0]!;
      const typB = emitTypstVolumeFromIr(irB, volB, {
        trimPreset: 'trade-6x9',
        resolveMediaPath: resolveSynth,
        imageDimensionsByFile,
      });
      const scB = compileAndLintTypstVolume({
        typSource: typB,
        trimPreset: 'trade-6x9',
        expectedVolume: volB,
        extraFiles: mediaFiles,
        stubImages: true,
      });
      expect(
        scB.violations.filter((v) => v.code === 'FIGURE_ORDER_VIOLATION'),
        `Scenario B orphan/demoted figure violations:\n${formatLayoutScorecardMarkdown(scB, 'FigOrderB')}`
      ).toEqual([]);
      expect(scB.figureOrderViolations).toBe(0);
    }, 120_000);

    it('never strands a 4-11 line Column 1 beside a 40+ line Column 2 on multi-page 2-column continuation tails', async () => {
      // Synthetic 2-page continuation whose final page starts with a ~5-line paragraph followed by a ~43-line paragraph.
      // Pass-1 -> computeBalancedContinuationBreaks -> Pass-2 must NEVER emit a lopsided #colbreak() causing COLUMN_IMBALANCE.
      const bundleTail: ArchiveBundle = {
        schemaVersion: 1,
        generatedAt: GENERATED_AT_ISO,
        people: [
          {
            id: 'p_tail_imbal',
            slug: 'p-tail-imbal',
            full_name: 'Clara Vance',
            given_name: 'Clara',
            surname: 'Vance',
            alt_names: [],
            sex: 'F',
            birth_edtf: '1851-04-12',
            death_edtf: '1926-09-18',
            is_living: false,
            lineage_group: 'ancestor',
            primary_place_id: 'pl-oak',
          },
        ],
        places: [
          {
            id: 'pl-oak',
            name: 'Oak Ridge, Mercer County, Illinois',
            lat: 41.21,
            lng: -90.75,
            summary: 'Synthetic prairie township.',
          },
        ],
        sources: [
          { id: 'src-tail-1', citation: 'Mercer County Probate Register, Vol. 4.', source_type: 'probate' },
        ],
        events: [
          {
            id: 'ev-tail-1',
            kind: 'birth',
            date_edtf: '1851-04-12',
            place_id: 'pl-oak',
            description: 'Born in Oak Ridge.',
            participants: [{ person_id: 'p_tail_imbal', role: 'principal' }],
            sources: [{ source_id: 'src-tail-1' }],
          },
        ],
        kinship: [],
        residence_spans: [],
        media: [],
        narratives: [
          {
            id: 'nar-tail',
            slug: 'nar-tail',
            subject_person_id: 'p_tail_imbal',
            person_ids: ['p_tail_imbal'],
            event_ids: [],
            place_ids: ['pl-oak'],
            media_ids: [],
            source_ids: ['src-tail-1'],
            tags: [],
            title: 'Biographical Chronicle',
            body_md: [
              // Opener (~320 words)
              buildSyntheticParagraph(801, 160, { marker: 'Opening biography paragraph one:' }),
              buildSyntheticParagraph(802, 160, { marker: 'Opening biography paragraph two:' }),
              // Continuation page 1 (fills 2 columns on quarto-8.5x11: ~645 words)
              '## Homestead Years and Civic Records',
              buildSyntheticParagraph(803, 215, { marker: 'Homestead settlement chronicle:' }),
              buildSyntheticParagraph(804, 215, { marker: 'County tax ledger survey:' }),
              buildSyntheticParagraph(805, 215, { marker: 'Township school district minutes:' }),
              // Continuation page 2 tail: ~5-line short intro paragraph followed by a single ~43-line long paragraph
              buildSyntheticParagraph(807, 35, { marker: 'Closing transition note:' }),
              buildSyntheticParagraph(808, 220, { marker: 'Final testament and estate record:' }),
            ].join('\n\n'),
          },
        ],
      } as unknown as ArchiveBundle;

      const siteConfig: KinloomSiteConfig = {
        site: {
          title: 'Synthetic Tail Balance Monograph',
          subtitle: 'Continuation Column Balance Verification',
          description: 'Synthetic test archive',
          base_url: 'https://archive.example.com',
          mode: 'public',
        },
        branches: [{ id: 'main', label: 'Main Line' }],
      } as unknown as KinloomSiteConfig;

      const ir = await compileBookIr({
        bundle: bundleTail,
        siteConfig,
        options: { generatedAtIso: GENERATED_AT_ISO },
      });
      const vol = ir.volumes[0]!;
      const trimPreset = 'quarto-8.5x11' as const;

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-tail-bal-'));
      try {
        const typPath = path.join(tmpDir, 'book.typ');
        const pass1Src = emitTypstVolumeFromIr(ir, vol, { trimPreset });
        fs.writeFileSync(typPath, pass1Src, 'utf8');

        const layoutReport1 = queryTypstReport(
          TYPST_BIN!,
          typPath,
          tmpDir,
          'query(<kinloom-layout-report>).first().value',
          '<kinloom-layout-report>',
          true
        );
        const breaks = computeBalancedContinuationBreaks(layoutReport1, trimPreset, 24);
        expect(breaks).toEqual({});
        const pass2Src = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          ...(Object.keys(breaks).length > 0 ? { contColBreakIndexByPersonId: breaks } : {}),
        });
        const sc = compileAndLintTypstVolume({
          typSource: pass2Src,
          trimPreset,
          expectedVolume: vol,
          stubImages: true,
        });
        expect(
          sc.violations.filter((v) => v.code === 'COLUMN_IMBALANCE'),
          `Tail balance failed with breaks=${JSON.stringify(breaks)}:\n${formatLayoutScorecardMarkdown(sc, 'TailBalance')}`
        ).toEqual([]);
        expect(sc.columnImbalances).toBe(0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }, 90_000);

    it('guarantees even physical page counts on both Pass 1 and Pass 2 even when Pass-2 pagination shifts by 1 page and extracts fresh Pass-2 probes', async () => {
      const { bundle, siteConfig } = buildAdversarialSyntheticBundle({
        seed: 909,
        style: 'mixed-adversarial',
        childCount: 2,
        spouseCount: 1,
        eventCount: 4,
        includePortrait: false,
        includeExhibits: false,
        includeBlockquotes: false,
        includeConsecutiveHeadings: false,
        nonEnglish: false,
      });
      const ir = await compileBookIr({
        bundle,
        siteConfig,
        options: { generatedAtIso: GENERATED_AT_ISO },
      });
      const vol = ir.volumes[0]!;
      const trimPreset = 'quarto-8.5x11' as const;

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-pass2-even-'));
      try {
        // Case 1: Pass 1 (no padEvenVerso flag) must ALREADY end on an even physical page count
        const p1Typ = path.join(tmpDir, 'p1.typ');
        const p1Pdf = path.join(tmpDir, 'p1.pdf');
        fs.writeFileSync(p1Typ, emitTypstVolumeFromIr(ir, vol, { trimPreset }), 'utf8');
        runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, p1Typ, p1Pdf]);
        const p1Pages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(p1Pdf))).pageCount;
        expect(p1Pages % 2).toBe(0);

        // Case 2: Simulate Pass-2 shifting content by +1 page (odd shift) while padEvenVerso is false:
        // Typst's native even-page guard must STILL produce an even PDF page count AND up-to-date Pass-2 probes!
        const p2OddShiftTyp = path.join(tmpDir, 'p2-odd-shift.typ');
        const p2OddShiftPdf = path.join(tmpDir, 'p2-odd-shift.pdf');
        const p2OddShiftSrc = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          padLedgerPages: 1,
          padEvenVerso: false,
        });
        fs.writeFileSync(p2OddShiftTyp, p2OddShiftSrc, 'utf8');
        runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, p2OddShiftTyp, p2OddShiftPdf]);
        const p2OddPages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(p2OddShiftPdf))).pageCount;
        expect(p2OddPages % 2).toBe(0);

        // Case 3: Simulate Pass-2 where padEvenVerso: true was passed from stale Pass-1, yet Pass-2 content landed on an even page:
        // Must STILL produce an even PDF page count (never double-pad to an odd count!).
        const p2EvenShiftTyp = path.join(tmpDir, 'p2-even-shift.typ');
        const p2EvenShiftPdf = path.join(tmpDir, 'p2-even-shift.pdf');
        const p2EvenShiftSrc = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          padLedgerPages: 2,
          padEvenVerso: true,
        });
        fs.writeFileSync(p2EvenShiftTyp, p2EvenShiftSrc, 'utf8');
        runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, p2EvenShiftTyp, p2EvenShiftPdf]);
        const p2EvenPages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(p2EvenShiftPdf))).pageCount;
        expect(p2EvenPages % 2).toBe(0);

        // Fresh Pass-2 probes must reflect the Pass-2 page count and lint cleanly with 0 errors
        const p2Probes = queryTypstReport(
          TYPST_BIN!,
          p2OddShiftTyp,
          tmpDir,
          'query(<kinloom-layout-report>).first().value',
          '<kinloom-layout-report>',
          false
        );
        const p2Bbox = execFileSync('pdftotext', ['-bbox-layout', p2OddShiftPdf, '-'], {
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        });
        const scP2 = analyzeRenderedPdfLayout({
          bboxLayoutXml: p2Bbox,
          layoutProbes: p2Probes,
          trimPreset,
          expectedVolume: vol,
        });
        expect(scP2.totalPages).toBe(p2OddPages);
        expect(scP2.errorCount).toBe(0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }, 90_000);

    it('renders clean cross-volume frontispiece and orientation refs (zero BROKEN_CROSS_REF_PUNCTUATION) and packs opener-with-side-by-side-exhibit without underfill void', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-frontispiece-opener-'));
      try {
        const assetPath = path.join(tmpDir, 'synthetic-card.svg');
        fs.writeFileSync(
          assetPath,
          '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#d8cbb5"/></svg>',
          'utf8'
        );

        const buildProse = (targetChars: number, opener: string): string => {
          const sentences = [
            `${opener} settled in Pleasant Township after traveling west along the river road with her family in early spring.`,
            'County land records and church ledgers document her household across four consecutive federal enumerations.',
            'Neighbors recalled her careful management of the orchard, dairy records, and seasonal correspondence with kin in Ohio.',
            'Probate vouchers filed at the courthouse confirm the division of acreage and household furnishings among her children.',
          ];
          let out = '';
          let idx = 0;
          while (out.length < targetChars) {
            out += (out ? ' ' : '') + sentences[idx % sentences.length];
            idx += 1;
          }
          return out;
        };

        const p1 = buildProse(480, 'Rachel Mercer');
        const p2 = buildProse(460, 'By 1864 she');
        const p3 = buildProse(1580, 'During the postwar decades she');
        const blocks: readonly BookIrNarrativeBlock[] = [
          { kind: 'paragraph', plainText: p1, runs: [{ kind: 'text', text: p1 }], dropCap: true },
          { kind: 'paragraph', plainText: p2, runs: [{ kind: 'text', text: p2 }] },
          { kind: 'paragraph', plainText: p3, runs: [{ kind: 'text', text: p3 }] },
        ];

        const ir: BookIntermediateRepresentation = {
          schemaVersion: BOOK_IR_SCHEMA_VERSION,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          contentHash: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
          title: 'Alder Family Archive',
          subtitle: 'A Documented Genealogy of the Alder Line',
          familyName: 'Alder',
          edition: 'private',
          editionLabel: 'Private Family Edition',
          editionYear: '2026',
          compiledDateLabel: '2026-12-15',
          generatedAt: GENERATED_AT_ISO,
          privacyNotice: 'Private Family Edition.',
          frontispiece: {
            mediaId: 'med_frontispiece',
            file: 'synthetic-card.svg',
            caption: 'Studio cabinet portrait of Samuel Alder (PIDs AA11-BBB and CC22-DDD).',
            metaParts: ['Archival Collection Plate I.', 'Wayne County Historical Society.'],
            linkedPersonId: 'per_vol2_samuel',
            maxWidthIn: 2.8,
          },
          stats: {
            includedPeople: 2,
            excludedLivingPeople: 0,
            includedEvents: 0,
            includedPlaces: 0,
            includedSources: 0,
            includedMedia: 2,
            excludedLivingMedia: 0,
          },
          volumes: [
            {
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Alder Family Archive — Volume I',
              yearSpan: '1832–1904',
              personRangeLabel: 'Rachel Mercer',
              chapters: [
                {
                  id: 'ch-1',
                  number: 1,
                  romanNumeral: 'I',
                  title: 'Generation I · Frontier Founders',
                  subtitle: 'Wayne County records',
                  people: [
                    {
                      id: 'per_rachel',
                      displayName: 'Rachel Mercer',
                      sortName: 'Mercer, Rachel',
                      registerNumber: 'F-2a',
                      dossierNumber: 1,
                      generationRoman: 'I',
                      lifespan: '1832–1904',
                      birthYear: 1832,
                      deathYear: 1904,
                      parentNames: ['William Mercer'],
                      spouseNames: ['Thomas Mercer'],
                      childNames: ['Clara Mercer', 'Samuel Alder'],
                      lineageContext: {
                        kickerLabel: 'Direct Line',
                        summaryText: 'Mother of Samuel Alder in Volume II.',
                        summarySegments: [
                          { text: 'Mother of ' },
                          {
                            text: 'Samuel Alder',
                            bold: true,
                            personRefId: 'per_vol2_samuel',
                            personInScope: true,
                          },
                          { text: ' in Volume II.' },
                        ],
                        descentTrail: [{ shortName: 'Samuel Alder', personId: 'per_vol2_samuel' }],
                      },
                      biographyParagraphs: [p1, p2, p3],
                      narrativeBlocks: blocks,
                      inlineExhibits: [
                        {
                          figNum: 1,
                          mediaId: 'med_deed',
                          file: 'synthetic-card.svg',
                          placement: 'opener-main',
                          afterBlockIndex: 0,
                          layout: 'portrait-card',
                          aspectRatio: 0.72,
                          footnoteNums: [],
                          provenanceLine: 'Wayne County Record Book B, p. 44',
                          caption: 'Portrait and recorded 1858 county land deed.',
                        },
                      ],
                      events: [],
                      media: [],
                      citationIndices: [],
                      estimatedLines: 80,
                      entryKind: 'full_dossier',
                    },
                  ],
                },
              ],
              photoPlates: [],
              galleryPlates: [],
              indexEntries: [],
              estimatedPages: 24,
              personCount: 1,
            },
            {
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'Alder Family Archive — Volume II',
              yearSpan: '1870–1942',
              personRangeLabel: 'Samuel Alder',
              chapters: [
                {
                  id: 'ch-2',
                  number: 2,
                  romanNumeral: 'II',
                  title: 'Generation II · Descendants',
                  subtitle: 'Later generations',
                  people: [
                    {
                      id: 'per_vol2_samuel',
                      displayName: 'Samuel Alder',
                      sortName: 'Alder, Samuel',
                      registerNumber: 'S-12',
                      dossierNumber: 2,
                      generationRoman: 'II',
                      lifespan: '1870–1942',
                      birthYear: 1870,
                      deathYear: 1942,
                      parentNames: ['Rachel Mercer'],
                      spouseNames: [],
                      childNames: [],
                      biographyParagraphs: ['Samuel Alder farmed in Pleasant Township, Wayne County.'],
                      events: [],
                      media: [],
                      citationIndices: [],
                      estimatedLines: 20,
                      entryKind: 'full_dossier',
                    },
                  ],
                },
              ],
              photoPlates: [],
              galleryPlates: [],
              indexEntries: [],
              estimatedPages: 24,
              personCount: 1,
            },
          ],
          gazetteer: [],
          endnotes: [],
        };

        const typPath = path.join(tmpDir, 'vol1.typ');
        const pdfPath = path.join(tmpDir, 'vol1.pdf');
        const typSrc = emitTypstVolumeFromIr(ir, ir.volumes[0]!, {
          trimPreset: 'quarto-8.5x11',
          resolveMediaPath: () => 'synthetic-card.svg',
          openerRailBudgetScaleByPersonId: { per_rachel: 0.72 },
        });
        fs.writeFileSync(typPath, typSrc, 'utf8');
        runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);

        const probes = queryTypstReport(
          TYPST_BIN!,
          typPath,
          tmpDir,
          'query(<kinloom-layout-report>).first().value',
          '<kinloom-layout-report>',
          false
        );
        const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        });
        const sc = analyzeRenderedPdfLayout({
          bboxLayoutXml: bboxXml,
          layoutProbes: probes,
          trimPreset: 'quarto-8.5x11',
          actualPageCount: 24,
        });

        const pages = parsePdftotextBboxLayout(bboxXml);
        const page2Text = (pages.find((p) => p.physicalPage === 2)?.lines ?? []).map((l) => l.text).join(' ');
        expect(page2Text).toContain('see Vol. II, S-12.');
        expect(page2Text).not.toContain('#S-12');
        expect(page2Text).not.toMatch(/·\s*\./);

        expect(sc.brokenCrossRefPunctuation).toBe(0);
        expect(sc.openerUnderfillWastes).toBe(0);
        expect(sc.orphanProsePages).toBe(0);
        expect(sc.violations).toEqual([]);
        expect(sc.errorCount).toBe(0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }, 90_000);

    it('balances multi-exhibit continuations + short events, eliminates Quick Finder 3-page spill & duplicate vol labels, lists 60+ chapter dossiers, signposts Vol III endnotes, and balances index-final', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-audit9-'));
      try {
        const cardSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="300" viewBox="0 0 420 300"><rect width="420" height="300" fill="#ECE6D8" stroke="#1B2A4A" stroke-width="2"/><text x="210" y="155" text-anchor="middle" font-size="18" fill="#1B2A4A">Synthetic Exhibit</text></svg>`;
        fs.writeFileSync(path.join(tmpDir, 'ex-card.svg'), cardSvg, 'utf8');

        // Build 60 synthetic people in Chapter 1 so Chapter Divider tests >=60 entries without truncation
        // plus an exhibit-heavy dossier (2 continuation exhibits + short paragraph + 3-row events table)
        // and a 6-line prose continuation above a 3-row events table, plus trailing index entries.
        const sixtyPeople = Array.from({ length: 60 }, (_, idx) => {
          const n = idx + 1;
          const surnames = ['Alder', 'Bramwell', 'Finch', 'Garcia', 'Mercer', 'Penn', 'Vance', 'Zhang'];
          const sn = surnames[idx % surnames.length] ?? 'Alder';
          const isExhibitDossier = idx === 0;
          const isShortTailDossier = idx === 1;
          return {
            id: `per_ch_${n}`,
            dossierNumber: n,
            registerNumber: String(n),
            entryKind: 'full_dossier' as const,
            displayName: isExhibitDossier
              ? 'Sidney Alexander Bramwell'
              : isShortTailDossier
                ? 'Clara Elizabeth Vance'
                : `Relative${n} ${sn}`,
            indexName: isExhibitDossier
              ? 'Bramwell, Sidney Alexander'
              : isShortTailDossier
                ? 'Vance, Clara Elizabeth'
                : `${sn}, Relative${n}`,
            sortName: isExhibitDossier
              ? 'Bramwell, Sidney Alexander'
              : isShortTailDossier
                ? 'Vance, Clara Elizabeth'
                : `${sn}, Relative${n}`,
            lifespan: `${1810 + (idx % 60)}–${1886 + (idx % 60)}`,
            birthYear: 1810 + (idx % 60),
            deathYear: 1886 + (idx % 60),
            birthDateLabel: `12 May ${1810 + (idx % 60)}`,
            deathDateLabel: `4 November ${1886 + (idx % 60)}`,
            media: [],
            generationNumber: 1 + (idx % 3),
            generationRoman: ['I', 'II', 'III'][idx % 3] ?? 'I',
            parentNames: [],
            spouseNames: [],
            childNames: [],
            biographyParagraphs: isExhibitDossier
              ? [
                  'Sidney Alexander Bramwell farmed along the upper Riverbend valley for forty years and served as township assessor, road commissioner, and school district moderator across three decades of county development.',
                  'County court dockets, federal census schedules, and township assessment rolls document his steady acquisition of timberland and river-bottom parcels between 1848 and 1879.',
                  'A concise continuation paragraph accompanies the two archival exhibits on the following spread, summarizing his final land partition and probate settlement among his surviving children.',
                ]
              : isShortTailDossier
                ? [
                    'Clara Elizabeth Vance taught in the Riverbend district schoolhouse and maintained the family ledger throughout the late nineteenth century.',
                    'Her correspondence and county land records trace the family migration from coastal New England to western Michigan, noting seasonal harvests, township fairs, and the founding of the local library association in 1884.',
                  ]
                : [`Relative${n} ${sn} resided in Riverbend Township according to county vital records.`],
            narrativeBlocks: isExhibitDossier
              ? [
                  {
                    kind: 'paragraph' as const,
                    plainText:
                      'Sidney Alexander Bramwell farmed along the upper Riverbend valley for forty years and served as township assessor, road commissioner, and school district moderator across three decades of county development. '.repeat(
                        5
                      ),
                    runs: [
                      {
                        kind: 'text' as const,
                        text: 'Sidney Alexander Bramwell farmed along the upper Riverbend valley for forty years and served as township assessor, road commissioner, and school district moderator across three decades of county development. '.repeat(
                          5
                        ),
                      },
                    ],
                    dropCap: true,
                  },
                  {
                    kind: 'paragraph' as const,
                    plainText:
                      'County court dockets, federal census schedules, and township assessment rolls document his steady acquisition of timberland and river-bottom parcels between 1848 and 1879. '.repeat(
                        4
                      ),
                    runs: [
                      {
                        kind: 'text' as const,
                        text: 'County court dockets, federal census schedules, and township assessment rolls document his steady acquisition of timberland and river-bottom parcels between 1848 and 1879. '.repeat(
                          4
                        ),
                      },
                    ],
                  },
                  {
                    kind: 'paragraph' as const,
                    plainText:
                      'A concise continuation paragraph accompanies the two archival exhibits on the following spread, summarizing his final land partition and probate settlement among his surviving children in Riverbend Township.',
                    runs: [
                      {
                        kind: 'text' as const,
                        text: 'A concise continuation paragraph accompanies the two archival exhibits on the following spread, summarizing his final land partition and probate settlement among his surviving children in Riverbend Township.',
                      },
                    ],
                  },
                ]
              : undefined,
            inlineExhibits: isExhibitDossier
              ? [
                  {
                    figNum: 1,
                    mediaId: 'med_ex_1',
                    file: '/media/ex-card.svg',
                    placement: 'continuation' as const,
                    afterBlockIndex: 2,
                    layout: 'landscape-card' as const,
                    aspectRatio: 1.4,
                    footnoteNums: [1],
                    provenanceLine: '1860 · Riverbend Township Roll',
                    caption: 'First continuation exhibit documenting the Bramwell homestead parcel.',
                  },
                  {
                    figNum: 2,
                    mediaId: 'med_ex_2',
                    file: '/media/ex-card.svg',
                    placement: 'continuation' as const,
                    afterBlockIndex: 2,
                    layout: 'landscape-card' as const,
                    aspectRatio: 1.4,
                    footnoteNums: [1],
                    provenanceLine: '1875 · Kent County Probate Ledger',
                    caption: 'Second continuation exhibit recording the final partition deed.',
                  },
                ]
              : [],
            events: isExhibitDossier
              ? [
                  {
                    id: 'ev_1',
                    kind: 'birth',
                    dateLabel: '12 May 1810',
                    sortYear: 1810,
                    titleLabel: 'Birth recorded in Riverbend parish register',
                    citationIndices: [1],
                    confidenceTier: 'confirmed' as const,
                    confidenceLabel: 'Confirmed' as const,
                  },
                  {
                    id: 'ev_2',
                    kind: 'census',
                    dateLabel: '1860',
                    sortYear: 1860,
                    titleLabel: 'Enumerated as head of household in Riverbend Township',
                    citationIndices: [1],
                    confidenceTier: 'confirmed' as const,
                    confidenceLabel: 'Confirmed' as const,
                  },
                  {
                    id: 'ev_3',
                    kind: 'probate',
                    dateLabel: '4 November 1886',
                    sortYear: 1886,
                    titleLabel: 'Estate inventory filed with county probate court',
                    citationIndices: [1],
                    confidenceTier: 'confirmed' as const,
                    confidenceLabel: 'Confirmed' as const,
                  },
                ]
              : [],
            citationIndices: [1],
            estimatedLines: 30,
          };
        });

        const ir: BookIntermediateRepresentation = {
          schemaVersion: BOOK_IR_SCHEMA_VERSION,
          engineVersion: BOOK_TYPST_ENGINE_VERSION,
          contentHash: 'sha256:audit9-synthetic',
          title: 'The Bramwell Family Archive',
          subtitle: 'Documented Lives and Records',
          familyName: 'Bramwell',
          edition: 'public',
          editionLabel: 'Public Archival Edition',
          editionYear: '2026',
          compiledDateLabel: '15 December 2026',
          archiveYearSpan: { earliestYear: '1810', latestYear: '1985' },
          totalGenerations: 4,
          generatedAt: GENERATED_AT_ISO,
          privacyNotice: 'Living relatives withheld.',
          stats: {
            includedPeople: 1149,
            excludedLivingPeople: 42,
            includedEvents: 1980,
            includedPlaces: 120,
            includedSources: 1467,
            includedMedia: 310,
            excludedLivingMedia: 0,
          },
          preface: {
            heading: 'Archival Preface & Methodology',
            subtitle: 'Genealogical Proof Standard, privacy safeguards, and editorial conventions',
            openingParagraph:
              'This archival monograph preserves 1,149 documented individuals across 4 generations of the Bramwell lineage.',
            privacyParagraph: 'In keeping with archival privacy standards, living relatives are withheld.',
            conventionsBody:
              'Dates are standardized in genealogical day–month–year order. Biographical dossiers present vital records, structured kinship blocks, continuous narrative prose, and chronological life timelines linked to numbered back-of-book endnotes.',
            gpsBody:
              'Citations follow the Board for Certification of Genealogists Genealogical Proof Standard.',
            inventoryRows: [
              { category: 'Included Ancestors', count: 1149 },
              { category: 'Chronological Life Events', count: 1980 },
              { category: 'Archival & Documentary Sources', count: 1467 },
            ],
            confidenceTiers: [
              { tier: 'confirmed', label: 'Confirmed', description: 'Directly corroborated by records.' },
            ],
          },
          volumes: [
            {
              volumeNumber: 1,
              totalVolumes: 3,
              volumeTitle: 'The Bramwell Family Archive — Volume I of III',
              yearSpan: '1810–1946',
              personRangeLabel: 'Alder – Zhang',
              quickFinder: {
                heading: 'Modern Family Quick Finder',
                subtitle: 'Immediate family directory across Volumes I–III',
                focalCoupleLabel: 'Sidney Alexander Bramwell & Clara Elizabeth Vance',
                focalPersonId: 'per_ch_1',
                groups: [
                  {
                    heading: 'Focal Couple',
                    entries: [
                      {
                        personId: 'per_ch_1',
                        displayName: 'Sidney Alexander Bramwell',
                        lifespan: '1810–1886',
                        relationLabel: 'Focal Anchor',
                        volumeNumber: 1,
                        registerNumber: '1',
                      },
                      {
                        personId: 'per_ch_2',
                        displayName: 'Clara Elizabeth Vance',
                        lifespan: '1811–1887',
                        relationLabel: 'Spouse',
                        volumeNumber: 1,
                        registerNumber: '2',
                      },
                    ],
                  },
                  {
                    heading: 'Parents',
                    entries: Array.from({ length: 4 }, (_, i) => ({
                      personId: `per_ch_${i + 3}`,
                      displayName: `Parent ${i + 1} Bramwell`,
                      lifespan: '1785–1860',
                      relationLabel: 'Parent',
                      volumeNumber: 3,
                      registerNumber: `${i + 2}`,
                    })),
                  },
                  {
                    heading: 'Children',
                    entries: Array.from({ length: 10 }, (_, i) => ({
                      personId: `per_ch_${i + 10}`,
                      displayName: `Child ${i + 1} Bramwell`,
                      lifespan: '1840–1915',
                      relationLabel: 'Child',
                      volumeNumber: 1,
                      registerNumber: `${i + 10}`,
                    })),
                  },
                  {
                    heading: 'Grandchildren',
                    entries: Array.from({ length: 6 }, (_, i) => ({
                      personId: `per_ch_${i + 25}`,
                      displayName: `Grandchild ${i + 1} Mercer`,
                      lifespan: '1870–1945',
                      relationLabel: 'Grandchild',
                      volumeNumber: 2,
                      registerNumber: `${i + 25}`,
                    })),
                  },
                ],
              },
              chapters: [
                {
                  id: 'ch_1',
                  number: 1,
                  romanNumeral: 'I',
                  title: 'Riverbend Line',
                  subtitle: 'Sixty synthetic dossiers testing full chapter directory & balanced layouts',
                  yearSpan: '1810–1946',
                  people: sixtyPeople,
                },
              ],
              photoPlates: [],
              galleryPlates: [],
              indexEntries: sixtyPeople.map((p) => ({
                term: p.indexName ?? p.displayName,
                category: 'person' as const,
                letter: (p.indexName ?? p.displayName).slice(0, 1).toUpperCase(),
                sortKey: (p.indexName ?? p.displayName).toLowerCase(),
                principalPersonId: p.id,
                mentioningPersonIds: [],
              })),
              estimatedPages: 72,
              personCount: 60,
            },
          ],
          gazetteer: [],
          endnotes: [
            {
              index: 1,
              sourceId: 'src_1',
              title: 'Riverbend Township Roll',
              formattedText: '1860 Riverbend Township Roll, Kent County Archives, ark:/61903/1:1:SYNTH-999.',
            },
          ],
        };

        const typPath = path.join(tmpDir, 'audit9.typ');
        const pdfPath = path.join(tmpDir, 'audit9.pdf');
        const typSrc = emitTypstVolumeFromIr(ir, ir.volumes[0]!, {
          trimPreset: 'quarto-8.5x11',
          resolveMediaPath: () => 'ex-card.svg',
        });
        fs.writeFileSync(typPath, typSrc, 'utf8');
        runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);

        const probes = queryTypstReport(
          TYPST_BIN!,
          typPath,
          tmpDir,
          'query(<kinloom-layout-report>).first().value',
          '<kinloom-layout-report>',
          false
        );
        const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
        });
        const sc = analyzeRenderedPdfLayout({
          bboxLayoutXml: bboxXml,
          layoutProbes: probes,
          trimPreset: 'quarto-8.5x11',
        });
        const pages = parsePdftotextBboxLayout(bboxXml);
        const fullText = pages.map((p) => p.lines.map((l) => l.text).join('\n')).join('\n');
        const normalizedText = fullText.replace(/\s+/g, ' ');

        // Item 2: Multi-exhibit continuation balanced across both columns (zero COLUMN_IMBALANCE)
        expect(sc.columnImbalances).toBe(0);

        // Item 3: Quick Finder fits in <= 2 pages (zero 3-page spill, zero TABLE_ORPHAN_ROW) & no duplicate Vol. III in FOLIO
        const qfPages = sc.pages.filter((p) => p.role === 'quick-finder');
        expect(qfPages.length).toBeGreaterThanOrEqual(1);
        expect(qfPages.length).toBeLessThanOrEqual(2);
        expect(sc.tableOrphanRows).toBe(0);
        const qfText = qfPages
          .map((pm) =>
            (pages.find((p) => p.physicalPage === pm.physicalPage)?.lines ?? []).map((l) => l.text).join('\n')
          )
          .join('\n');
        expect(qfText).not.toMatch(/Vol\.\s*III\s*·\s*#\d+\s+Vol\.\s*III/);

        // Item 4: All 60 dossiers appear on Chapter Divider with ZERO truncation notice
        expect(normalizedText).not.toContain('additional biographical dossier');
        const chOpenerPage = sc.pages.find((p) => p.role === 'chapter-opener');
        expect(chOpenerPage).toBeDefined();
        const chOpenerText = (pages.find((p) => p.physicalPage === chOpenerPage!.physicalPage)?.lines ?? [])
          .map((l) => l.text)
          .join(' ');
        expect(chOpenerText).toContain('Relative60');
        expect(chOpenerText).toContain('Sidney Alexander Bramwell');

        // Item 5: Multi-volume Endnotes signposting on TOC, Preface, Reference Note before Index, & thousands commas
        expect(normalizedText).toContain('Full endnotes in Vol.');
        expect(normalizedText).toContain(
          'Numbered endnotes for all volumes appear in the Endnotes section at the back of Volume III'
        );
        expect(normalizedText).toContain(
          'unified 1-entry Source Citations & Provenance Endnotes section at the back of Volume III'
        );
        expect(normalizedText).toContain('1,149');
        expect(normalizedText).toContain('1,980');
        expect(normalizedText).toContain('1,467');

        // Item 8: Balanced Index final page (both columns occupied, zero COLUMN_IMBALANCE)
        const idxFinal = sc.pages.find((p) => p.role === 'index-final');
        expect(idxFinal).toBeDefined();
        expect(idxFinal?.columnLineCounts[0] ?? 0).toBeGreaterThan(0);
        expect(idxFinal?.columnLineCounts[1] ?? 0).toBeGreaterThan(0);

        expect(sc.captionRawJargon).toBe(0);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }, 120_000);
  }
);

describe('Round-2 Blind Reader & Fleet Audit Regressions (5 exact findings)', () => {
  const mkLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]): string => {
    const step = Math.max(8, (x2 - x1) / Math.max(1, words.length));
    return `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
      .map((w, i) => {
        const wx1 = x1 + i * step;
        const wx2 = Math.min(x2, wx1 + Math.max(4, step - 2));
        return `<word xMin="${wx1.toFixed(1)}" yMin="${y1}" xMax="${wx2.toFixed(1)}" yMax="${y2}">${w}</word>`;
      })
      .join('')}</line>`;
  };
  const mkPage = (w: number, h: number, lines: readonly string[]): string =>
    `<page width="${w}" height="${h}"><flow><block>${lines.join('')}</block></flow></page>`;
  const wrapBbox = (pages: readonly string[]): string => `<doc>${pages.join('')}</doc>`;

  it('unblinds COLUMN_IMBALANCE on index-intermediate, gazetteer-intermediate, and endnotes-intermediate pages', () => {
    const probes = [
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 60,
        yPt: 70,
        val: { kind: 'page-section', section: 'gazetteer', cols: 2 },
      },
      {
        physPage: 3,
        bodyPage: 3,
        xPt: 60,
        yPt: 70,
        val: { kind: 'page-section', section: 'endnotes', cols: 2 },
      },
      {
        physPage: 5,
        bodyPage: 5,
        xPt: 60,
        yPt: 70,
        val: { kind: 'page-section', section: 'index', cols: 2 },
      },
      { physPage: 7, bodyPage: 7, xPt: 60, yPt: 70, val: { kind: 'page-section', section: 'colophon' } },
    ];
    const mkCol1OnlyPage = (label: string) =>
      mkPage(
        612,
        792,
        Array.from({ length: 18 }, (_, i) =>
          mkLine(65, 110 + i * 16, 260, 122 + i * 16, [`${label}`, `Entry`, `${i + 1}`, 'Riverbend'])
        )
      );
    const mkBalancedPage = (label: string) =>
      mkPage(612, 792, [
        ...Array.from({ length: 12 }, (_, i) =>
          mkLine(65, 110 + i * 16, 260, 122 + i * 16, [`${label}`, `Left`, `${i + 1}`, 'Riverbend'])
        ),
        ...Array.from({ length: 12 }, (_, i) =>
          mkLine(320, 110 + i * 16, 520, 122 + i * 16, [`${label}`, `Right`, `${i + 1}`, 'Riverbend'])
        ),
      ]);
    const xml = wrapBbox([
      mkCol1OnlyPage('Gazetteer'), // p1: gazetteer-intermediate (blank right col!)
      mkBalancedPage('Gazetteer'), // p2: gazetteer-final
      mkCol1OnlyPage('Endnote'), // p3: endnotes-intermediate (blank right col!)
      mkBalancedPage('Endnote'), // p4: endnotes-final
      mkCol1OnlyPage('Index'), // p5: index-intermediate (blank right col!)
      mkBalancedPage('Index'), // p6: index-final
      mkPage(612, 792, [mkLine(120, 300, 480, 312, ['Archival', 'Colophon'])]), // p7: colophon
    ]);
    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });
    const colImbPages = sc.violations
      .filter((v) => v.code === 'COLUMN_IMBALANCE')
      .map((v) => v.physicalPage)
      .sort((a, b) => a - b);
    expect(colImbPages).toEqual([1, 3, 5]);
  });

  it('cleans trailing slashes and empty image tokens after archival jargon stripping and detects them in BROKEN_CROSS_REF_PUNCTUATION', () => {
    expect(
      stripRawArchivalJargon('NARA T9 (DGS 005157447, Image 93) / FamilySearch ark:/61903/1:1:ABCD-123')
    ).toBe('NARA T9 (DGS 005157447, Image 93)');
    expect(stripRawArchivalJargon('NARA M33 Roll 67 / ark:/61903/1:1:WXYZ-456')).toBe('NARA M33 Roll 67');
    expect(stripRawArchivalJargon('(FHL 1003440, DGS 007607650, Image 564, image fileId 9981)')).toBe(
      '(FHL 1003440, DGS 007607650, Image 564)'
    );
    expect(
      cleanArchivalProvenance('NARA T9 (DGS 005157447, Image 93) / FamilySearch ark:/61903/1:1:ABCD-123')
    ).toBe('NARA T9 (DGS 005157447, Image 93)');
    expect(cleanArchivalProvenance('(FHL 1003440, DGS 007607650, Image 564, image scan_01.jpg)')).toBe(
      '(FHL 1003440, DGS 007607650, Image 564)'
    );

    // Linter catches dangling trailing `/` and `, image )`
    const xml = wrapBbox([
      mkPage(612, 792, [
        mkLine(72, 120, 420, 132, ['NARA', 'M33', 'Roll', '67', '/']),
        mkLine(72, 140, 460, 152, ['(FHL', '1003440,', 'DGS', '007607650,', 'Image', '564,', 'image', ')']),
      ]),
    ]);
    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    const broken = sc.violations.filter((v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION');
    expect(broken.length).toBeGreaterThanOrEqual(2);
    expect(broken.map((v) => v.measured?.['pattern'])).toEqual(
      expect.arrayContaining(['dangling-trailing-slash', 'empty-image-token'])
    );
  });

  it('distinguishes legitimate blockquote-in-caption reuse from genuine TEXT_CONSERVATION_DUPLICATE', () => {
    const quoteText =
      'the thirteenth of november in the yeare of our lord sixteen hundred forty two in riverbend parish';
    const dupParaText =
      'Arthur Bramwell acquired eighty acres of timberland along the north branch of Riverbend Creek in 1852.';

    const expectedVolume: BookIrVolume = {
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'The Bramwell Family Archive',
      yearSpan: '1810–1886',
      personRangeLabel: 'Bramwell',
      chapters: [
        {
          id: 'ch_1',
          number: 1,
          romanNumeral: 'I',
          title: 'Riverbend Line',
          subtitle: 'Synthetic conservation test',
          yearSpan: '1810–1886',
          people: [
            {
              id: 'per_quote',
              displayName: 'Arthur Bramwell',
              sortName: 'Bramwell, Arthur',
              birthYear: 1810,
              deathYear: 1886,
              lifespan: '1810–1886',
              generationRoman: 'I',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: [dupParaText, quoteText],
              narrativeBlocks: [
                {
                  kind: 'paragraph',
                  plainText: dupParaText,
                  runs: [{ kind: 'text', text: dupParaText }],
                },
                {
                  kind: 'blockquote',
                  plainText: quoteText,
                  runs: [{ kind: 'text', text: quoteText }],
                },
              ],
              inlineExhibits: [
                {
                  figNum: 1,
                  mediaId: 'med_q1',
                  file: '/media/q1.svg',
                  placement: 'continuation',
                  afterBlockIndex: 1,
                  layout: 'landscape-card',
                  aspectRatio: 1.4,
                  footnoteNums: [1],
                  provenanceLine: '1642 · Riverbend Parish Register',
                  caption: `Parish register entry reading "${quoteText}" preserved in county archives.`,
                },
              ],
              events: [],
              citationIndices: [1],
              estimatedLines: 20,
            },
          ],
        },
      ],
      photoPlates: [],
      galleryPlates: [],
      estimatedPages: 10,
      personCount: 1,
    };

    const probes = [
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 65,
        yPt: 70,
        val: { kind: 'dossier-opener-start', id: 'per_quote', name: 'Arthur Bramwell' },
      },
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 65,
        yPt: 300,
        val: { kind: 'dossier-opener-rail-end', id: 'per_quote' },
      },
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 220,
        yPt: 400,
        val: { kind: 'dossier-opener-main-end', id: 'per_quote' },
      },
      { physPage: 1, bodyPage: 1, xPt: 220, yPt: 410, val: { kind: 'dossier-end', id: 'per_quote' } },
    ];

    // Legitimate: quote appears once in blockquote AND once verbatim in inline exhibit caption -> 0 duplicates
    const legitXml = wrapBbox([
      mkPage(612, 792, [
        mkLine(220, 120, 520, 132, dupParaText.split(' ')),
        mkLine(220, 150, 520, 162, quoteText.split(' ')),
        mkLine(220, 200, 520, 212, [
          'FIG.',
          '1',
          'Parish',
          'register',
          'entry',
          'reading',
          ...quoteText.split(' '),
        ]),
      ]),
    ]);
    const scLegit = analyzeRenderedPdfLayout({
      bboxLayoutXml: legitXml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume,
    });
    expect(scLegit.duplicateParagraphCount).toBe(0);
    expect(scLegit.violations.filter((v) => v.code === 'TEXT_CONSERVATION_DUPLICATE')).toHaveLength(0);

    // Genuine duplication: biography paragraph accidentally rendered twice -> MUST fail TEXT_CONSERVATION_DUPLICATE
    const dupXml = wrapBbox([
      mkPage(612, 792, [
        mkLine(220, 120, 520, 132, dupParaText.split(' ')),
        mkLine(220, 140, 520, 152, dupParaText.split(' ')),
        mkLine(220, 165, 520, 177, quoteText.split(' ')),
      ]),
    ]);
    const scDup = analyzeRenderedPdfLayout({
      bboxLayoutXml: dupXml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume,
    });
    expect(scDup.duplicateParagraphCount).toBeGreaterThanOrEqual(1);
    expect(scDup.violations.some((v) => v.code === 'TEXT_CONSERVATION_DUPLICATE')).toBe(true);
  });

  it('never inserts a Pass-2 #colbreak() right after a float preceded by a sticky subheading', () => {
    const probes = [
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 65,
        yPt: 70,
        val: { kind: 'dossier-opener-start', id: 'p_fl', name: 'Clara Vance' },
      },
      { physPage: 1, bodyPage: 1, xPt: 65, yPt: 300, val: { kind: 'dossier-opener-rail-end', id: 'p_fl' } },
      { physPage: 1, bodyPage: 1, xPt: 220, yPt: 300, val: { kind: 'dossier-opener-main-end', id: 'p_fl' } },
      {
        physPage: 2,
        bodyPage: 2,
        xPt: 65,
        yPt: 70,
        val: { kind: 'dossier-cont-prose-start', id: 'p_fl', cols: 2 },
      },
      {
        physPage: 2,
        bodyPage: 2,
        xPt: 65,
        yPt: 80,
        val: { kind: 'cont-item', id: 'p_fl', idx: 0, sticky: false, isFloat: false },
      },
      {
        physPage: 3,
        bodyPage: 3,
        xPt: 65,
        yPt: 80,
        val: { kind: 'cont-item', id: 'p_fl', idx: 1, sticky: true, isFloat: false },
      },
      {
        physPage: 3,
        bodyPage: 3,
        xPt: 65,
        yPt: 110,
        val: { kind: 'cont-item', id: 'p_fl', idx: 2, sticky: false, isFloat: true },
      },
      {
        physPage: 3,
        bodyPage: 3,
        xPt: 65,
        yPt: 300,
        val: { kind: 'cont-item', id: 'p_fl', idx: 3, sticky: false, isFloat: false },
      },
      { physPage: 3, bodyPage: 3, xPt: 65, yPt: 580, val: { kind: 'cont-prose-tail-end', id: 'p_fl' } },
      { physPage: 3, bodyPage: 3, xPt: 65, yPt: 590, val: { kind: 'dossier-cont-prose-end', id: 'p_fl' } },
      { physPage: 3, bodyPage: 3, xPt: 65, yPt: 600, val: { kind: 'dossier-end', id: 'p_fl' } },
    ];
    expect(computeBalancedContinuationBreaks(probes, 'quarto-8.5x11', 120)).toEqual({});
  });

  describe.skipIf(!HAS_REAL_LAYOUT_TOOLCHAIN)(
    'End-to-end Typst regressions for multi-page index, single-exhibit tails, multi-page subheading tails, opener packing, prose jargon, and TOC Vol. III pointer',
    () => {
      it('renders balanced multi-page Index (1.3 pages), full-width single-exhibit tail, balanced subheading+30-line multi-page tail, clean prose jargon, filled opener, and Vol. III TOC pointer', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-round2-audit-'));
        try {
          const exSvg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="420" height="280"><rect width="420" height="280" fill="#f3ede0" stroke="#1b2a4a" stroke-width="4"/><text x="36" y="145" font-size="20" fill="#1b2a4a">Synthetic Exhibit Card</text></svg>';
          fs.writeFileSync(path.join(tmpDir, 'ex-card.svg'), exSvg, 'utf8');

          // Dossier 1: Single-exhibit continuation tail above CHRONOLOGICAL LIFE EVENTS + prose jargon + blockquote reused in caption
          const sharedQuote =
            'the thirteenth of november in the yeare of our lord sixteen hundred forty two in riverbend parish';
          const d1p1 = buildSyntheticParagraph(9101, 165);
          const d1p2 = `He appears on the 1860 township schedule (FamilySearch PIDs K1AB-23C and K9XY-88Z, ark:/61903/1:1:N36R-XQ2). ${buildSyntheticParagraph(9102, 130)}`;
          const d1p3 = buildSyntheticParagraph(9103, 90);
          const singleExDossier: BookIrPersonDossier = {
            id: 'per_r2_single_ex',
            registerNumber: '1',
            displayName: 'Sidney Alexander Bramwell',
            sortName: 'Bramwell, Sidney Alexander',
            indexName: 'Bramwell, Sidney Alexander (1810–1886)',
            birthYear: 1810,
            deathYear: 1886,
            lifespan: '1810–1886',
            generationRoman: 'I',
            birthDateLabel: '12 May 1810',
            birthPlace: 'Riverbend Township, Kent County, Michigan',
            deathDateLabel: '19 October 1886',
            deathPlace: 'Riverbend Township, Kent County, Michigan',
            parentNames: [],
            spouseNames: ['Clara Elizabeth Vance'],
            childNames: [],
            media: [],
            biographyParagraphs: [d1p1, d1p2, sharedQuote, d1p3],
            narrativeBlocks: [
              {
                kind: 'paragraph',
                plainText: d1p1,
                runs: [{ kind: 'text', text: d1p1 }],
                dropCap: true,
              },
              {
                kind: 'paragraph',
                plainText: d1p2,
                runs: [{ kind: 'text', text: d1p2 }],
              },
              {
                kind: 'blockquote',
                plainText: sharedQuote,
                runs: [{ kind: 'text', text: sharedQuote }],
              },
              {
                kind: 'paragraph',
                plainText: d1p3,
                runs: [{ kind: 'text', text: d1p3 }],
              },
            ],
            inlineExhibits: [
              {
                figNum: 1,
                mediaId: 'med_r2_1',
                file: '/media/ex-card.svg',
                placement: 'continuation',
                afterBlockIndex: 3,
                layout: 'landscape-card',
                aspectRatio: 1.5,
                footnoteNums: [1],
                provenanceLine: 'NARA T9 (DGS 005157447, Image 93) / FamilySearch ark:/61903/1:1:ABCD-123',
                caption: `Parish clerk transcription reading "${sharedQuote}" (FHL 1003440, Image 564, image fileId 9981).`,
              },
            ],
            events: Array.from({ length: 4 }, (_, i) => ({
              id: `ev_r2_s_${i}`,
              kind: 'census',
              dateLabel: `${1850 + i * 10}`,
              sortYear: 1850 + i * 10,
              titleLabel: `Enumerated on federal agricultural schedule in Riverbend Township (${1850 + i * 10})`,
              citationIndices: [1],
              confidenceTier: 'confirmed' as const,
              confidenceLabel: 'Confirmed' as const,
            })),
            citationIndices: [1],
            estimatedLines: 50,
          };

          // Dossier 2: Multi-page continuation ending with a subheading + 30-line paragraph
          const d2p1 = buildSyntheticParagraph(9201, 210);
          const d2p2 = buildSyntheticParagraph(9202, 340);
          const d2p3 = buildSyntheticParagraph(9203, 340);
          const d2p4 = buildSyntheticParagraph(9204, 240);
          const multiPageSubheadDossier: BookIrPersonDossier = {
            id: 'per_r2_multi_subhead',
            registerNumber: '2',
            displayName: 'Clara Elizabeth Vance',
            sortName: 'Vance, Clara Elizabeth',
            indexName: 'Vance, Clara Elizabeth (1814–1892)',
            birthYear: 1814,
            deathYear: 1892,
            lifespan: '1814–1892',
            generationRoman: 'I',
            birthDateLabel: '8 April 1814',
            birthPlace: 'Oakridge, Kent County, Michigan',
            deathDateLabel: '22 November 1892',
            deathPlace: 'Riverbend Township, Kent County, Michigan',
            parentNames: [],
            spouseNames: ['Sidney Alexander Bramwell'],
            childNames: [],
            media: [],
            biographyParagraphs: [
              d2p1,
              d2p2,
              d2p3,
              '**Later Years and Estate Settlement (1880–1892)**',
              d2p4,
            ],
            narrativeBlocks: [
              {
                kind: 'paragraph',
                plainText: d2p1,
                runs: [{ kind: 'text', text: d2p1 }],
                dropCap: true,
              },
              {
                kind: 'paragraph',
                plainText: d2p2,
                runs: [{ kind: 'text', text: d2p2 }],
              },
              {
                kind: 'paragraph',
                plainText: d2p3,
                runs: [{ kind: 'text', text: d2p3 }],
              },
              {
                kind: 'heading',
                plainText: 'Later Years and Estate Settlement (1880–1892)',
                runs: [{ kind: 'text', text: 'Later Years and Estate Settlement (1880–1892)' }],
              },
              {
                kind: 'paragraph',
                plainText: d2p4,
                runs: [{ kind: 'text', text: d2p4 }],
              },
            ],
            events: [],
            citationIndices: [1],
            estimatedLines: 160,
          };

          // Dossier 3: Opener underfill repro — opener has 2 short paragraphs followed by heading + long paragraphs
          const d3p1 = buildSyntheticParagraph(9301, 95);
          const d3p2 = buildSyntheticParagraph(9302, 95);
          const d3p3 = buildSyntheticParagraph(9303, 280);
          const d3p4 = buildSyntheticParagraph(9304, 280);
          const openerPackDossier: BookIrPersonDossier = {
            id: 'per_r2_opener_pack',
            registerNumber: '3',
            displayName: 'Arthur William Mercer',
            sortName: 'Mercer, Arthur William',
            indexName: 'Mercer, Arthur William (1822–1898)',
            birthYear: 1822,
            deathYear: 1898,
            lifespan: '1822–1898',
            generationRoman: 'II',
            birthDateLabel: '3 March 1822',
            birthPlace: 'Riverbend Township, Kent County, Michigan',
            deathDateLabel: '14 July 1898',
            deathPlace: 'Riverbend Township, Kent County, Michigan',
            parentNames: [],
            spouseNames: [],
            childNames: [],
            media: [],
            biographyParagraphs: [
              d3p1,
              d3p2,
              '**Civic Stewardship and Mill Operations (1855–1898)**',
              d3p3,
              d3p4,
            ],
            narrativeBlocks: [
              {
                kind: 'paragraph',
                plainText: d3p1,
                runs: [{ kind: 'text', text: d3p1 }],
                dropCap: true,
              },
              {
                kind: 'paragraph',
                plainText: d3p2,
                runs: [{ kind: 'text', text: d3p2 }],
              },
              {
                kind: 'heading',
                plainText: 'Civic Stewardship and Mill Operations (1855–1898)',
                runs: [{ kind: 'text', text: 'Civic Stewardship and Mill Operations (1855–1898)' }],
              },
              {
                kind: 'paragraph',
                plainText: d3p3,
                runs: [{ kind: 'text', text: d3p3 }],
              },
              {
                kind: 'paragraph',
                plainText: d3p4,
                runs: [{ kind: 'text', text: d3p4 }],
              },
            ],
            events: [],
            citationIndices: [1],
            estimatedLines: 120,
          };

          // Dossier 4: Zero-prose single-exhibit continuation tail above CHRONOLOGICAL LIFE EVENTS
          const d4p1 = buildSyntheticParagraph(9401, 220);
          const zeroProseSingleExDossier: BookIrPersonDossier = {
            id: 'per_r2_zero_prose_ex',
            registerNumber: '4',
            displayName: 'Eleanor Grace Halstead',
            sortName: 'Halstead, Eleanor Grace',
            indexName: 'Halstead, Eleanor Grace (1828–1904)',
            birthYear: 1828,
            deathYear: 1904,
            lifespan: '1828–1904',
            generationRoman: 'II',
            birthDateLabel: '14 June 1828',
            birthPlace: 'Riverbend Township, Kent County, Michigan',
            deathDateLabel: '2 February 1904',
            deathPlace: 'Riverbend Township, Kent County, Michigan',
            parentNames: [],
            spouseNames: [],
            childNames: [],
            media: [],
            biographyParagraphs: [d4p1],
            narrativeBlocks: [
              {
                kind: 'paragraph',
                plainText: d4p1,
                runs: [{ kind: 'text', text: d4p1 }],
                dropCap: true,
              },
            ],
            inlineExhibits: [
              {
                figNum: 1,
                mediaId: 'med_r2_2',
                file: '/media/ex-card.svg',
                placement: 'continuation',
                afterBlockIndex: 0,
                layout: 'landscape-card',
                aspectRatio: 1.5,
                footnoteNums: [1],
                provenanceLine: 'NARA M33 Roll 67 / ark:/61903/1:1:WXYZ-456',
                caption:
                  'Single leftover archival deed card rendered cleanly above chronological life events.',
              },
            ],
            events: Array.from({ length: 4 }, (_, i) => ({
              id: `ev_r2_z_${i}`,
              kind: 'residence',
              dateLabel: `${1860 + i * 10}`,
              sortYear: 1860 + i * 10,
              titleLabel: `Recorded in Kent County township assessment book (${1860 + i * 10})`,
              citationIndices: [1],
              confidenceTier: 'confirmed' as const,
              confidenceLabel: 'Confirmed' as const,
            })),
            citationIndices: [1],
            estimatedLines: 30,
          };

          // 115 synthetic people so Surname & Place Index spans ~1.3 pages (index-intermediate + index-final)
          const surnames = [
            'Alder',
            'Bramwell',
            'Caldwell',
            'Dalton',
            'Ellsworth',
            'Fairchild',
            'Garrison',
            'Halstead',
            'Ingram',
            'Jennings',
            'Kensington',
            'Langford',
            'Mercer',
            'Northrop',
            'Oakhurst',
            'Prescott',
            'Quimby',
            'Radcliffe',
            'Sterling',
            'Thornton',
            'Underwood',
            'Vance',
            'Whitmore',
            'Yardley',
          ];
          const extraPeople: BookIrPersonDossier[] = Array.from({ length: 111 }, (_, idx) => {
            const num = idx + 5;
            const surname = surnames[idx % surnames.length]!;
            const given = `Synthetic${num}`;
            return {
              id: `per_r2_${num}`,
              registerNumber: `${num}`,
              displayName: `${given} ${surname}`,
              sortName: `${surname}, ${given}`,
              indexName: `${surname}, ${given} (${1820 + (idx % 50)}–${1890 + (idx % 50)})`,
              birthYear: 1820 + (idx % 50),
              deathYear: 1890 + (idx % 50),
              lifespan: `${1820 + (idx % 50)}–${1890 + (idx % 50)}`,
              generationRoman: 'II',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: [
                `${given} ${surname} resided in Riverbend Township and appears in Kent County tax assessments.`,
              ],
              events: [],
              citationIndices: [1],
              estimatedLines: 8,
            };
          });

          const allPeople: BookIrPersonDossier[] = [
            singleExDossier,
            multiPageSubheadDossier,
            openerPackDossier,
            zeroProseSingleExDossier,
            ...extraPeople,
          ];

          const sortedIndexEntries = [...allPeople]
            .map((p) => {
              const term = p.indexName ?? p.displayName;
              return {
                term,
                category: 'person' as const,
                letter: term.slice(0, 1).toUpperCase(),
                sortKey: term.toLowerCase(),
                principalPersonId: p.id,
                mentioningPersonIds: [],
              };
            })
            .sort((a, b) => a.sortKey.localeCompare(b.sortKey));

          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:round2-audit-synthetic',
            title: 'The Bramwell Family Archive',
            subtitle: 'Documented Lives and Records',
            familyName: 'Bramwell',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '15 December 2026',
            archiveYearSpan: { earliestYear: '1810', latestYear: '1945' },
            totalGenerations: 3,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: allPeople.length,
              excludedLivingPeople: 0,
              includedEvents: 12,
              includedPlaces: 4,
              includedSources: 1,
              includedMedia: 1,
              excludedLivingMedia: 0,
            },
            volumes: [
              {
                volumeNumber: 1,
                totalVolumes: 3,
                volumeTitle: 'The Bramwell Family Archive — Volume I of III',
                yearSpan: '1810–1945',
                personRangeLabel: 'Alder – Yardley',
                chapters: [
                  {
                    id: 'ch_1',
                    number: 1,
                    romanNumeral: 'I',
                    title: 'Riverbend Line',
                    subtitle: 'Round-2 blind reader audit synthetic verification',
                    yearSpan: '1810–1945',
                    people: allPeople,
                  },
                ],
                photoPlates: [],
                galleryPlates: [],
                indexEntries: sortedIndexEntries,
                estimatedPages: 130,
                personCount: allPeople.length,
              },
            ],
            gazetteer: [],
            endnotes: [
              {
                index: 1,
                sourceId: 'src_1',
                title: 'Riverbend Township Census & Probate Roll',
                formattedText:
                  '1860 U.S. Census, Riverbend Township, Kent County, Michigan, FamilySearch ark:/61903/1:1:N36R-XQ2.',
              },
            ],
          };

          const typPath = path.join(tmpDir, 'round2.typ');
          const pdfPath = path.join(tmpDir, 'round2.pdf');
          const typSrc1 = emitTypstVolumeFromIr(ir, ir.volumes[0]!, {
            trimPreset: 'quarto-8.5x11',
            resolveMediaPath: () => 'ex-card.svg',
          });
          fs.writeFileSync(typPath, typSrc1, 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);

          const probes1 = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const breaks = computeBalancedContinuationBreaks(probes1, 'quarto-8.5x11', 130);
          const typSrcFinal =
            Object.keys(breaks).length > 0
              ? emitTypstVolumeFromIr(ir, ir.volumes[0]!, {
                  trimPreset: 'quarto-8.5x11',
                  resolveMediaPath: () => 'ex-card.svg',
                  contColBreakIndexByPersonId: breaks,
                })
              : typSrc1;
          if (typSrcFinal !== typSrc1) {
            fs.writeFileSync(typPath, typSrcFinal, 'utf8');
            runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);
          }

          const probes = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes,
            trimPreset: 'quarto-8.5x11',
            expectedVolume: ir.volumes[0]!,
          });
          const pages = parsePdftotextBboxLayout(bboxXml);

          // Finding 1: Multi-page Index fills BOTH Col 1 & Col 2 on index-intermediate (>= 0.70) and balances index-final
          const idxInterPages = sc.pages.filter((p) => p.role === 'index-intermediate');
          const idxFinalPage = sc.pages.find((p) => p.role === 'index-final');
          expect(idxInterPages.length).toBeGreaterThanOrEqual(1);
          for (const inter of idxInterPages) {
            expect(inter.columnLineCounts[0] ?? 0).toBeGreaterThan(20);
            expect(inter.columnLineCounts[1] ?? 0).toBeGreaterThan(20);
            expect(inter.columnBalanceRatio ?? 0).toBeGreaterThanOrEqual(0.7);
          }
          expect(idxFinalPage).toBeDefined();
          expect(idxFinalPage?.columnLineCounts[0] ?? 0).toBeGreaterThan(0);
          expect(idxFinalPage?.columnLineCounts[1] ?? 0).toBeGreaterThan(0);

          // Finding 2: 0 COLUMN_IMBALANCE and 0 ORPHANED_COLUMN_HEADING (single-exhibit tail + multi-page subheading tail)
          expect(sc.columnImbalances).toBe(0);
          expect(sc.orphanedColumnHeadings).toBe(0);

          // Finding 3: 0 OPENER_UNDERFILL_WASTE, 0 OPENER_SPILL, 0 TEXT_CONSERVATION_DUPLICATE, 0 TEXT_CONSERVATION_MISSING
          expect(sc.openerSpills).toBe(0);
          expect(sc.openerUnderfillWastes).toBe(0);
          expect(sc.duplicateParagraphCount).toBe(0);
          expect(sc.missingParagraphCount).toBe(0);

          // Finding 4: 0 CAPTION_RAW_JARGON and 0 BROKEN_CROSS_REF_PUNCTUATION (prose ark:/ + PID + trailing / + image ))
          expect(sc.captionRawJargon).toBe(0);
          expect(sc.brokenCrossRefPunctuation).toBe(0);

          // Finding 5: TOC cross-volume Endnotes row prints "Vol. III" instead of colliding with Index folio number
          const tocPage = pages.find((p) => p.lines.some((l) => /Table of Contents/i.test(l.text)));
          expect(tocPage).toBeDefined();
          const endnotesTocLine = tocPage!.lines.find((l) =>
            /Source Citations & Provenance Endnotes/i.test(l.text)
          );
          const indexTocLine = tocPage!.lines.find((l) => /Surname & Place Index/i.test(l.text));
          expect(endnotesTocLine).toBeDefined();
          expect(indexTocLine).toBeDefined();
          const indexFolioMatch = /(\d+)\s*$/.exec(indexTocLine!.text.trim());
          expect(indexFolioMatch?.[1]).toBeTruthy();
          expect(endnotesTocLine!.text.trim()).toMatch(/Vol\.\s*III$/);
          expect(endnotesTocLine!.text.trim()).not.toMatch(new RegExp(`\\b${indexFolioMatch![1]}$`));
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 120_000);
    }
  );
});

describe('Round-3 Full-Fleet Audit Blockers (5 exact root causes)', () => {
  const mkWordLine = (x1: number, y1: number, x2: number, y2: number, words: readonly string[]): string => {
    const step = Math.max(8, (x2 - x1) / Math.max(1, words.length));
    return `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${words
      .map((w, i) => {
        const wx1 = x1 + i * step;
        const wx2 = Math.min(x2, wx1 + Math.max(5, step - 2));
        return `<word xMin="${wx1}" yMin="${y1}" xMax="${wx2}" yMax="${y2}">${w}</word>`;
      })
      .join('')}</line>`;
  };
  const mkBboxPage = (w: number, h: number, lines: readonly string[]): string =>
    `<page width="${w}" height="${h}"><flow><block xMin="0" yMin="0" xMax="${w}" yMax="${h}">${lines.join('')}</block></flow></page>`;
  const wrapXml = (pages: readonly string[]): string => `<doc>${pages.join('')}</doc>`;

  it('Blocker 1: detects INDEX_ORDER_VIOLATION when multi-page Index columns regress alphabetically and passes valid multi-group indexes', () => {
    const badIndexXml = wrapXml([
      // p.1: Col 1 ends at H, Col 2 jumps to M, N, P, R
      mkBboxPage(612, 792, [
        mkWordLine(72, 110, 220, 120, ['INDEX', 'OF', 'PERSONAL', 'NAMES']),
        mkWordLine(72, 130, 82, 141, ['B']),
        mkWordLine(72, 145, 240, 155, ['Bramwell,', 'Arthur,', '12,', '14']),
        mkWordLine(72, 165, 82, 176, ['H']),
        mkWordLine(72, 180, 240, 190, ['Halstead,', 'Clara,', '18']),
        mkWordLine(325, 130, 336, 141, ['M']),
        mkWordLine(325, 145, 510, 155, ['Mercer,', 'Hannah,', '22']),
        mkWordLine(325, 165, 336, 176, ['R']),
        mkWordLine(325, 180, 510, 190, ['Radcliffe,', 'Thomas,', '25']),
      ]),
      // p.2: Col 1 regresses back to H, K, L while Col 2 prints S
      mkBboxPage(612, 792, [
        mkWordLine(72, 100, 240, 110, ['Harrow,', 'Evelyn,', '19']),
        mkWordLine(72, 120, 82, 131, ['K']),
        mkWordLine(72, 135, 240, 145, ['Kensington,', 'Martha,', '21']),
        mkWordLine(72, 155, 82, 166, ['L']),
        mkWordLine(72, 170, 240, 180, ['Langford,', 'Peter,', '23']),
        mkWordLine(325, 100, 336, 111, ['S']),
        mkWordLine(325, 115, 510, 125, ['Sterling,', 'Owen,', '28']),
      ]),
    ]);
    const indexProbes = [
      {
        val: { kind: 'page-section', section: 'index', cols: 2 },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 80,
      },
      { val: { kind: 'page-section', section: 'colophon' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 80 },
    ];
    const badSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: badIndexXml,
      layoutProbes: indexProbes,
      trimPreset: 'quarto-8.5x11',
    });
    expect(badSc.indexOrderViolations).toBeGreaterThanOrEqual(1);
    expect(badSc.violations.some((v) => v.code === 'INDEX_ORDER_VIOLATION')).toBe(true);

    // Valid multi-group index (Personal Names A..Z then Historic Places A..Z on same page) must pass
    const validIndexXml = wrapXml([
      mkBboxPage(612, 792, [
        mkWordLine(72, 110, 220, 120, ['INDEX', 'OF', 'PERSONAL', 'NAMES']),
        mkWordLine(72, 130, 82, 141, ['A']),
        mkWordLine(72, 145, 240, 155, ['Alder,', 'Clara,', '12']),
        mkWordLine(325, 130, 336, 141, ['V']),
        mkWordLine(325, 145, 510, 155, ['Vance,', 'Owen,', '22']),
        mkWordLine(72, 220, 230, 230, ['INDEX', 'OF', 'HISTORIC', 'PLACES']),
        mkWordLine(72, 240, 82, 251, ['C']),
        mkWordLine(72, 255, 240, 265, ['Cedar', 'County,', '12']),
        mkWordLine(325, 240, 336, 251, ['R']),
        mkWordLine(325, 255, 510, 265, ['Riverbend,', '22']),
      ]),
    ]);
    const validSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: validIndexXml,
      layoutProbes: [
        {
          val: { kind: 'page-section', section: 'index', cols: 2 },
          physPage: 1,
          bodyPage: 1,
          xPt: 72,
          yPt: 80,
        },
      ],
      trimPreset: 'quarto-8.5x11',
    });
    expect(validSc.indexOrderViolations).toBe(0);
  });

  it('Blocker 2: unblinds COLUMN_IMBALANCE for empty Col 2 above full-width Chronological Life Events and computes Pass-2 tail adjustments', () => {
    // 2-page continuation whose final page (p.3) has 8 lines in Col 1, 0 in Col 2, and full-width Chronological Life Events below
    const col1ProseLines = Array.from({ length: 8 }, (_, idx) =>
      mkWordLine(72, 100 + idx * 13, 290, 110 + idx * 13, [
        'Riverbend',
        'township',
        'probate',
        'deed',
        'ledger',
        `line${idx + 1}.`,
      ])
    );
    const eventsTableLines = [
      mkWordLine(72, 240, 260, 250, ['CHRONOLOGICAL', 'LIFE', 'EVENTS']),
      mkWordLine(72, 260, 150, 270, ['18', 'March', '1852']),
      mkWordLine(170, 260, 470, 270, ['Deed', 'conveyance', 'in', 'Riverbend', 'Township']),
      mkWordLine(490, 260, 545, 270, ['CONFIRMED']),
    ];
    const xml = wrapXml([
      mkBboxPage(612, 792, [mkWordLine(72, 100, 280, 112, ['Opener', 'page'])]),
      mkBboxPage(612, 792, [
        ...Array.from({ length: 24 }, (_, idx) =>
          mkWordLine(72, 100 + idx * 14, 290, 110 + idx * 14, ['Col1', 'intermediate', `l${idx}`])
        ),
        ...Array.from({ length: 24 }, (_, idx) =>
          mkWordLine(325, 100 + idx * 14, 540, 110 + idx * 14, ['Col2', 'intermediate', `r${idx}`])
        ),
      ]),
      mkBboxPage(612, 792, [...col1ProseLines, ...eventsTableLines]),
    ]);
    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_empty_col2', name: 'Hannah Alder' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_empty_col2', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_empty_col2' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 215,
      },
      {
        val: { kind: 'dossier-events-start', id: 'p_empty_col2' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 235,
      },
      {
        val: { kind: 'dossier-events-end', id: 'p_empty_col2' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 300,
      },
      { val: { kind: 'dossier-end', id: 'p_empty_col2' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 310 },
    ];
    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });
    const p3Imb = sc.violations.filter((v) => v.code === 'COLUMN_IMBALANCE' && v.physicalPage === 3);
    expect(p3Imb.length).toBe(1);

    // Verify computeContinuationTailAdjustments handles all 4 cases cleanly:
    // (1) lone exhibit stranded in Col 1 -> promotedFullWidthExhibitFigNumsByPersonId
    // (2) spilled prior-page prose above item 1 on finalPage -> contColBreakIndexByPersonId
    // (3) single unbreakable block at top of finalPage -> contBalancedTailStartIndexByPersonId
    // (4) single spilled paragraph with 0 probes on finalPage -> contSplitLastParagraphByPersonId
    const adjProbes = [
      // Dossier A: lone exhibit Fig. 5 in Col 1 on p.3 with empty Col 2
      {
        val: { kind: 'dossier-opener-start', id: 'p_ex_lone', name: 'Clara Mercer' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_ex_lone', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_ex_lone', idx: 0, sticky: false, isFloat: false },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_ex_lone', idx: 1, sticky: false, isFloat: true },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 72,
      },
      {
        val: { kind: 'exhibit', figNum: 5, variant: 'continuation' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 74,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_ex_lone' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 310 },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_ex_lone' },
        physPage: 3,
        bodyPage: 3,
        xPt: 72,
        yPt: 315,
      },
      { val: { kind: 'dossier-end', id: 'p_ex_lone' }, physPage: 3, bodyPage: 3, xPt: 72, yPt: 480 },

      // Dossier B: spilled prior-page prose (190pt) above item 1 on p.6 (0 prior items on p.6!)
      {
        val: { kind: 'dossier-opener-start', id: 'p_spill_brk', name: 'Owen Vance' },
        physPage: 4,
        bodyPage: 4,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_spill_brk', cols: 2 },
        physPage: 5,
        bodyPage: 5,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_spill_brk', idx: 0, sticky: false, isFloat: false },
        physPage: 5,
        bodyPage: 5,
        xPt: 330,
        yPt: 520,
      },
      {
        val: { kind: 'cont-item', id: 'p_spill_brk', idx: 1, sticky: false, isFloat: false },
        physPage: 6,
        bodyPage: 6,
        xPt: 72,
        yPt: 260,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'p_spill_brk' },
        physPage: 6,
        bodyPage: 6,
        xPt: 72,
        yPt: 470,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_spill_brk' },
        physPage: 6,
        bodyPage: 6,
        xPt: 72,
        yPt: 475,
      },
      { val: { kind: 'dossier-end', id: 'p_spill_brk' }, physPage: 6, bodyPage: 6, xPt: 72, yPt: 600 },

      // Dossier C: single unbreakable block starting at top of p.9
      {
        val: { kind: 'dossier-opener-start', id: 'p_bal_tail', name: 'Evelyn Thorne' },
        physPage: 7,
        bodyPage: 7,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_bal_tail', cols: 2 },
        physPage: 8,
        bodyPage: 8,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal_tail', idx: 0, sticky: false, isFloat: false },
        physPage: 8,
        bodyPage: 8,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_bal_tail', idx: 1, sticky: false, isFloat: false },
        physPage: 9,
        bodyPage: 9,
        xPt: 72,
        yPt: 72,
      },
      { val: { kind: 'cont-prose-tail-end', id: 'p_bal_tail' }, physPage: 9, bodyPage: 9, xPt: 72, yPt: 320 },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_bal_tail' },
        physPage: 9,
        bodyPage: 9,
        xPt: 72,
        yPt: 325,
      },
      { val: { kind: 'dossier-end', id: 'p_bal_tail' }, physPage: 9, bodyPage: 9, xPt: 72, yPt: 460 },

      // Dossier D: single prior-page paragraph spilling 95pt onto p.12 with 0 probes on p.12
      {
        val: { kind: 'dossier-opener-start', id: 'p_split_last', name: 'Arthur Caldwell' },
        physPage: 10,
        bodyPage: 10,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_split_last', cols: 2 },
        physPage: 11,
        bodyPage: 11,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_split_last', idx: 0, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 11,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'cont-item', id: 'p_split_last', idx: 1, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 11,
        xPt: 330,
        yPt: 580,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'p_split_last' },
        physPage: 12,
        bodyPage: 12,
        xPt: 72,
        yPt: 165,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_split_last' },
        physPage: 12,
        bodyPage: 12,
        xPt: 72,
        yPt: 170,
      },
      { val: { kind: 'dossier-end', id: 'p_split_last' }, physPage: 12, bodyPage: 12, xPt: 72, yPt: 320 },
    ];
    const adj = computeContinuationTailAdjustments(adjProbes, 'quarto-8.5x11', 120);
    expect(adj.promotedFullWidthExhibitFigNumsByPersonId['p_ex_lone']).toEqual([5]);
    expect(adj.contColBreakIndexByPersonId['p_spill_brk']).toBe(1);
    expect(adj.contBalancedTailStartIndexByPersonId['p_bal_tail']).toBe(1);
    expect(adj.contSplitLastParagraphByPersonId['p_split_last']).toBeGreaterThan(0.5);
    expect(adj.contSplitLastParagraphByPersonId['p_split_last']).toBeLessThan(0.92);
  });

  it('Blocker 3: cleans orphaned mid-line slash before parentheses and distinguishes wrapped slashes from genuine BROKEN_CROSS_REF_PUNCTUATION', () => {
    expect(
      stripRawArchivalJargon(
        'NARA M704 Roll 394 / FamilySearch ark:/61903/1:1:SYNTH-1 (DGS 001234567, Image 12)'
      )
    ).toBe('NARA M704 Roll 394 (DGS 001234567, Image 12)');
    expect(stripRawArchivalJargon('NARA M432 / ark:/61903/1:1:SYNTH-2 (DGS 007654321, Image 45)')).toBe(
      'NARA M432 (DGS 007654321, Image 45)'
    );
    expect(stripRawArchivalJargon('NARA M432 / FamilySearch ark:/61903/1:1:SYNTH-3 / County Clerk')).toBe(
      'NARA M432 / County Clerk'
    );
    expect(stripRawArchivalJargon('NARA M432 / , Riverbend')).toBe('NARA M432, Riverbend');
    expect(stripRawArchivalJargon('Section 1/2 (northwest parcel)')).toBe('Section 1/2 (northwest parcel)');
    expect(
      sanitizeNarrativeProseJargon(
        'Recorded on NARA M704 Roll 394 / FamilySearch ark:/61903/1:1:SYNTH-4 (DGS 123).'
      )
    ).toBe('Recorded on NARA M704 Roll 394 (DGS 123).');

    // Valid wrapped slashes MUST PASS (0 false positives)
    const validWrappedXml = wrapXml([
      mkBboxPage(612, 792, [
        // Wrapped provenance line: NARA / \n FamilySearch
        mkWordLine(72, 120, 260, 129, ['NARA', 'M704', 'Roll', '394', '/']),
        mkWordLine(72, 132, 260, 141, ['FamilySearch', 'FHL', 'Film', '12345']),
        // Wrapped gravestone inscription: "JANE / \n DOE"
        mkWordLine(72, 170, 260, 180, ['monument', 'inscribed', '“JANE', '/']),
        mkWordLine(72, 183, 260, 193, ['DOE', '1812–1888”']),
        // Wrapped Old-Style double date: 1715/ \n 16
        mkWordLine(72, 220, 260, 230, ['baptized', 'in', 'February', '1715/']),
        mkWordLine(72, 233, 260, 243, ['16', 'at', 'Cedar', 'Parish']),
      ]),
    ]);
    const validSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: validWrappedXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    expect(validSc.brokenCrossRefPunctuation).toBe(0);

    // Genuine orphaned mid-line ` / (` and block-ending `NARA M432 /` MUST FAIL
    const brokenSlashXml = wrapXml([
      mkBboxPage(612, 792, [
        mkWordLine(72, 120, 340, 130, ['NARA', 'M704', 'Roll', '394', '/', '(DGS', '001234567)']),
        mkWordLine(72, 180, 220, 190, ['NARA', 'M432', '/']),
      ]),
    ]);
    const brokenSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: brokenSlashXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    const bcr = brokenSc.violations.filter((v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION');
    expect(bcr.length).toBe(2);
    expect(bcr.map((v) => v.measured?.['pattern'])).toEqual(
      expect.arrayContaining(['orphaned-slash-before-punct', 'dangling-trailing-slash'])
    );
  });

  it('Blocker 4: never triggers false FIGURE_ORDER_VIOLATION when a promoted full-width Fig. 5 caption straddles midX on a 2-column continuation page', () => {
    // Reproduces exact geometry: 2-column continuation holding Fig. 3 (Col 1) and Fig. 4 (Col 2) + citation "(See Fig. 5.)",
    // followed by a promoted full-width horizontal Fig. 5 card whose "FIG." and "5 · NOTE 12" straddle midX (~306pt).
    const xml = wrapXml([
      // p.1 Opener with Fig. 1 & Fig. 2
      mkBboxPage(612, 792, [
        mkWordLine(72, 200, 180, 210, ['FIG.', '1', '·', 'NOTE', '1']),
        mkWordLine(250, 200, 420, 210, ['FIG.', '2', '·', 'NOTE', '2']),
      ]),
      // p.2 Continuation with Fig. 3 (Col 1), Fig. 4 + "(See Fig. 5.)" (Col 2), and full-width Fig. 5 straddling midX
      mkBboxPage(612, 792, [
        mkWordLine(72, 260, 260, 270, ['FIG.', '3', '·', 'NOTE', '3']),
        mkWordLine(330, 220, 520, 230, ['FIG.', '4', '·', 'NOTE', '4']),
        mkWordLine(330, 320, 520, 330, ['Buried', 'at', 'Cedar', 'Hill.', '(See', 'Fig.', '5.)']),
        // Full-width horizontal Fig. 5 card at y=470: "FIG." sits at x=302..314 (left of midX=315), "5" sits at x=318..324 (right of midX)
        `<line xMin="302" yMin="470" xMax="420" yMax="480"><word xMin="302" yMin="470" xMax="314" yMax="480">FIG.</word><word xMin="318" yMin="470" xMax="324" yMax="480">5</word><word xMin="328" yMin="470" xMax="334" yMax="480">·</word><word xMin="338" yMin="470" xMax="370" yMax="480">NOTE</word><word xMin="374" yMin="470" xMax="390" yMax="480">12</word></line>`,
      ]),
    ]);
    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'p_fw_fig5', name: 'Owen Mercer' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      { val: { kind: 'exhibit', figNum: 1, variant: 'rail' }, physPage: 1, bodyPage: 1, xPt: 72, yPt: 140 },
      { val: { kind: 'exhibit', figNum: 2, variant: 'main' }, physPage: 1, bodyPage: 1, xPt: 250, yPt: 140 },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_fw_fig5', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'exhibit', figNum: 3, variant: 'continuation' },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 120,
      },
      {
        val: { kind: 'exhibit', figNum: 4, variant: 'continuation' },
        physPage: 2,
        bodyPage: 2,
        xPt: 330,
        yPt: 120,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_fw_fig5' },
        physPage: 2,
        bodyPage: 2,
        xPt: 330,
        yPt: 380,
      },
      {
        val: { kind: 'exhibit', figNum: 5, variant: 'full-width' },
        physPage: 2,
        bodyPage: 2,
        xPt: 72,
        yPt: 430,
      },
      { val: { kind: 'dossier-end', id: 'p_fw_fig5' }, physPage: 2, bodyPage: 2, xPt: 72, yPt: 600 },
    ];
    const sc = analyzeRenderedPdfLayout({
      bboxLayoutXml: xml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
    });
    expect(sc.figureOrderViolations).toBe(0);
    expect(sc.violations.filter((v) => v.code === 'FIGURE_ORDER_VIOLATION')).toEqual([]);
  });

  describe.skipIf(!TYPST_BIN)(
    'End-to-end Typst stress & regression tests (1,500 endnotes + 300-entry A..Z index, Quick Finder alignment)',
    () => {
      it('compiles 1,500 endnotes + 300 alphabetical index entries in O(1) memory with strict A..Z reading order, 0 BBOX_OVERLAP, 0 INDEX_ORDER_VIOLATION, and consistent Quick Finder column widths', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r3-stress-'));
        try {
          const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
          const people: BookIrPersonDossier[] = Array.from({ length: 300 }, (_, idx) => {
            const letter = letters[Math.floor((idx * 26) / 300)]!;
            const surname = `${letter}alder${String(idx).padStart(3, '0')}`;
            const given = `Synthetic${idx + 1}`;
            return {
              id: `per_stress_${idx + 1}`,
              registerNumber: `${idx + 1}`,
              displayName: `${given} ${surname}`,
              sortName: `${surname}, ${given}`,
              indexName: `${surname}, ${given} (${1810 + (idx % 60)}–${1880 + (idx % 60)})`,
              birthYear: 1810 + (idx % 60),
              deathYear: 1880 + (idx % 60),
              lifespan: `${1810 + (idx % 60)}–${1880 + (idx % 60)}`,
              generationRoman: 'II',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: [
                `${given} ${surname} farmed in Cedar County and recorded parcel deeds in Riverbend Township.`,
              ],
              events: [],
              citationIndices: [(idx % 1500) + 1],
              estimatedLines: 8,
            };
          });
          const sortedIndexEntries = people.map((p, idx) => {
            const term = p.indexName ?? p.displayName;
            return {
              term,
              category: 'person' as const,
              letter: term.slice(0, 1).toUpperCase(),
              sortKey: term.toLowerCase(),
              principalPersonId: idx < 12 ? p.id : undefined,
              mentioningPersonIds: [
                `per_stress_${(idx % 12) + 1}`,
                `per_stress_${((idx + 3) % 12) + 1}`,
                `per_stress_${((idx + 7) % 12) + 1}`,
              ],
            };
          });
          const endnotes = Array.from({ length: 1500 }, (_, i) => ({
            index: i + 1,
            sourceId: `src_stress_${i + 1}`,
            title: `Cedar County Probate Register Vol. ${(i % 12) + 1}`,
            formattedText: `Cedar County Court Records, Vol. ${(i % 12) + 1}, Folio ${100 + i}, Riverbend Township Archive.`,
          }));

          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r3-stress-1500-300',
            title: 'The Alder Synthetic Stress Archive',
            subtitle: 'Large Back-Matter Memory & Ordering Verification',
            familyName: 'Alder',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1810', latestYear: '1940' },
            totalGenerations: 2,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: people.length,
              excludedLivingPeople: 0,
              includedEvents: 0,
              includedPlaces: 0,
              includedSources: endnotes.length,
              includedMedia: 0,
              excludedLivingMedia: 0,
            },
            volumes: [
              {
                volumeNumber: 1,
                totalVolumes: 1,
                volumeTitle: 'The Alder Synthetic Stress Archive',
                yearSpan: '1810–1940',
                personRangeLabel: 'Aalder000 – Zalder299',
                quickFinder: {
                  heading: 'Modern Family Quick Finder',
                  subtitle: 'Synthetic alignment check',
                  focalCoupleLabel: 'Synthetic1 Alder',
                  focalPersonId: 'per_stress_1',
                  groups: [
                    {
                      heading: 'Children',
                      entries: Array.from({ length: 6 }, (_, i) => ({
                        personId: `per_stress_${i + 1}`,
                        displayName: `Synthetic${i + 1} Alder`,
                        lifespan: `18${20 + i}–18${90 + i}`,
                        relationLabel: i % 2 === 0 ? 'Child' : 'Child of Focal Anchor',
                        volumeNumber: 1,
                        registerNumber: `${i + 1}`,
                      })),
                    },
                  ],
                },
                chapters: [
                  {
                    id: 'ch_1',
                    number: 1,
                    romanNumeral: 'I',
                    title: 'Synthetic Stress Line',
                    subtitle: '300 dossiers and 1,500 endnotes',
                    yearSpan: '1810–1940',
                    people: people.slice(0, 12),
                  },
                ],
                photoPlates: [],
                galleryPlates: [],
                indexEntries: sortedIndexEntries,
                estimatedPages: 80,
                personCount: people.length,
              },
            ],
            gazetteer: [],
            endnotes,
          };

          const typPath = path.join(tmpDir, 'r3-stress.typ');
          const pdfPath = path.join(tmpDir, 'r3-stress.pdf');
          const typSrc = emitTypstVolumeFromIr(ir, ir.volumes[0]!, { trimPreset: 'quarto-8.5x11' });
          // Blocker 1: must NEVER emit O(N^2) #kin-balanced-tail-cols or #kin-pack-balanced-grid
          expect(typSrc).not.toContain('kin-balanced-tail-cols');
          expect(typSrc).not.toContain('kin-pack-balanced-grid');
          // Blocker 5: Quick Finder table and nested atomic pair grids share identical fixed column widths
          expect(typSrc).toContain('columns: (1.5fr, 1.05fr, 1.22in, 0.48in)');
          expect(typSrc).not.toContain('columns: (1.5fr, 1.05fr, auto, auto)');

          fs.writeFileSync(typPath, typSrc, 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);

          const probes = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes,
            trimPreset: 'quarto-8.5x11',
          });

          const idxPages = sc.pages.filter(
            (p) => p.role === 'index-intermediate' || p.role === 'index-final'
          );
          expect(idxPages.length).toBeGreaterThanOrEqual(2);
          expect(sc.indexOrderViolations).toBe(0);
          expect(sc.bboxOverlaps).toBe(0);
          expect(sc.columnImbalances).toBe(0);
          expect(sc.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 120_000);
    }
  );
});

describe('Round-4 Full-Fleet Blockers (5 exact root causes)', () => {
  it('flags literal Typst [] brackets and broken credit slashes while allowing gravestone epitaph slashes and editorial restorations', () => {
    const buildSinglePageBbox = (
      lines: readonly { readonly text: string; readonly yMin: number; readonly yMax: number }[]
    ): string => {
      const rendered = lines
        .map(
          (ln) =>
            `<line xMin="72" yMin="${ln.yMin}" xMax="290" yMax="${ln.yMax}"><word xMin="72" yMin="${ln.yMin}" xMax="290" yMax="${ln.yMax}">${ln.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</word></line>`
        )
        .join('');
      return `<!DOCTYPE html><html><body><doc><page width="630" height="810"><flow><block xMin="72" yMin="70" xMax="290" yMax="400">${rendered}</block></flow></page></doc></body></html>`;
    };

    const validEpitaphsXml = buildSinglePageBbox([
      { text: 'Riverbend Cemetery holds a granite marker inscribed “OUR MOTHER /', yMin: 90, yMax: 100 },
      { text: 'BELOVED WIFE” above a carved willow.', yMin: 112, yMax: 122 },
      { text: 'A nearby stone bears the inscription HANNAH ALDER /', yMin: 140, yMax: 150 },
      { text: '‘ALDER, / [DIED] / Nov. [6], 1865, / Aged 32 Years.’', yMin: 170, yMax: 180 },
      { text: 'Fragmentary tablet reading ‘THOMAS MERCER [Sr.] / […SON] OF’', yMin: 200, yMax: 210 },
    ]);
    const validSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: validEpitaphsXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    expect(validSc.brokenCrossRefPunctuation).toBe(0);

    const brokenXml = buildSinglePageBbox([
      { text: '[]', yMin: 90, yMax: 100 },
      { text: 'postcard without copyright notice; credit Jane Alder /.', yMin: 120, yMax: 130 },
      { text: 'Published 1934 with no copyright notice (© /.', yMin: 150, yMax: 160 },
      { text: 'NARA M704 / (DGS 123456)', yMin: 180, yMax: 190 },
      { text: 'credit Marcus Vance /', yMin: 210, yMax: 220 },
    ]);
    const brokenSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: brokenXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    const punctViols = brokenSc.violations.filter((v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION');
    expect(punctViols.map((v) => v.measured?.['pattern'])).toEqual([
      'literal-typst-brackets',
      'orphaned-slash-before-punct',
      'orphaned-slash-before-punct',
      'orphaned-slash-before-punct',
      'dangling-trailing-slash',
    ]);
  });

  it('strips orphaned "/." and trailing "/" credit artifacts in endnotes and provenance while preserving archival URLs', () => {
    const creditSrc = formatEvidenceExplainedSource(
      {
        id: 'src_credit_1',
        source_type: 'photograph',
        citation: 'Early 1900s photographic postcard without copyright notice; credit Jane Alder /.',
      },
      true
    );
    expect(creditSrc.text).toBe(
      'Early 1900s photographic postcard without copyright notice; credit Jane Alder.'
    );

    const unrestrictedSrc = formatEvidenceExplainedSource(
      {
        id: 'src_unrestricted_1',
        source_type: 'photograph',
        citation: 'Riverbend Historical Collection (Series 42); Unrestricted /.',
      },
      true
    );
    expect(unrestrictedSrc.text).toBe('Riverbend Historical Collection (Series 42); Unrestricted.');

    const copyrightSrc = formatEvidenceExplainedSource(
      {
        id: 'src_copyright_1',
        source_type: 'photograph',
        citation: 'Published 1934 with no copyright notice (© /.',
      },
      true
    );
    expect(copyrightSrc.text).toBe('Published 1934 with no copyright notice.');

    const urlSrc = formatEvidenceExplainedSource(
      {
        id: 'src_url_1',
        source_type: 'deed',
        citation: 'Cedar County Register of Deeds, https://archive.example.org/record/104/',
      },
      false
    );
    expect(urlSrc.text).toBe('Cedar County Register of Deeds, https://archive.example.org/record/104/.');

    expect(cleanArchivalProvenance('(© / http://archive.example.org/item)')).toBe('(©)');
    expect(cleanArchivalProvenance('Unrestricted / ark:/61903/1:1:SYNTH-99.')).toBe('Unrestricted');
    expect(stripRawArchivalJargon('credit Thomas Mercer /.')).toBe('credit Thomas Mercer.');
  });

  it('keeps Col-1 floated exhibits in Col 1 when computing Pass-2 continuation breaks so Col 1 is never starved', () => {
    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'per_float_test', name: 'Clara Vance' },
        physPage: 10,
        bodyPage: 1,
        xPt: 58,
        yPt: 69,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'per_float_test' },
        physPage: 10,
        bodyPage: 1,
        xPt: 58,
        yPt: 340,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'per_float_test' },
        physPage: 10,
        bodyPage: 1,
        xPt: 235,
        yPt: 640,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'per_float_test', cols: 2 },
        physPage: 11,
        bodyPage: 2,
        xPt: 72,
        yPt: 69,
      },
      {
        val: { kind: 'cont-item', id: 'per_float_test', idx: 0, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 2,
        xPt: 72,
        yPt: 69,
      },
      {
        val: { kind: 'cont-item', id: 'per_float_test', idx: 1, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 2,
        xPt: 334,
        yPt: 610,
      },
      // On page 12 Col 1: floated exhibit (idx=2) sits at top of Col 1 (y=69..294), spilled prose sits below it
      // (y=294..369), then heading (idx=3, y=369) and long prose (idx=4, y=378..730 + Col 2 y=69..112).
      {
        val: { kind: 'cont-item', id: 'per_float_test', idx: 2, sticky: false, isFloat: true },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 369,
      },
      {
        val: { kind: 'exhibit', figNum: 4, variant: 'continuation' },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 69,
      },
      {
        val: { kind: 'cont-item', id: 'per_float_test', idx: 3, sticky: true, isFloat: false },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 369,
      },
      {
        val: { kind: 'cont-item', id: 'per_float_test', idx: 4, sticky: false, isFloat: false },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 378,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'per_float_test' },
        physPage: 12,
        bodyPage: 3,
        xPt: 320,
        yPt: 112,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'per_float_test' },
        physPage: 13,
        bodyPage: 4,
        xPt: 72,
        yPt: 69,
      },
      {
        val: { kind: 'dossier-events-start', id: 'per_float_test' },
        physPage: 13,
        bodyPage: 4,
        xPt: 72,
        yPt: 69,
      },
      {
        val: { kind: 'dossier-events-end', id: 'per_float_test' },
        physPage: 13,
        bodyPage: 4,
        xPt: 72,
        yPt: 240,
      },
      { val: { kind: 'dossier-end', id: 'per_float_test' }, physPage: 13, bodyPage: 4, xPt: 72, yPt: 240 },
    ];
    const adj = computeContinuationTailAdjustments(probes, 'quarto-8.5x11', 200);
    // Must break AFTER the Col-1 float (at idx=3, the subheading), NEVER at idx=2 (which would move the exhibit into Col 2)
    expect(adj.contColBreakIndexByPersonId['per_float_test']).toBe(3);
  });

  describe.skipIf(!TYPST_BIN)(
    'End-to-end Typst regressions for 15,000-hit OOM cap, single-sentence tail balancing, Col-1 float breaks, and zero [] brackets',
    () => {
      it('balances an 8-9 line single-sentence continuation tail above Chronological Life Events with zero COLUMN_IMBALANCE, zero LOOSE_JUSTIFIED_LINE, and zero [] brackets', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r4-tail-'));
        try {
          const topics = [
            'wheat harvest',
            'barley acreage',
            'clover pasture',
            'apple orchard',
            'walnut timber',
            'millpond sluice',
            'gristmill gear',
            'plank bridge',
            'schoolhouse stove',
            'wagon road',
            'stone quarry',
            'lime kiln',
            'drainage ditch',
            'fencing rails',
            'creek ford',
            'township pound',
            'springhouse well',
            'granary loft',
            'blacksmith anvil',
            'tannery vat',
            'sawmill dam',
            'hay meadow',
            'sheepfold pen',
            'cider press',
            'corn crib',
            'smoke house',
            'wagon shed',
            'haystack rick',
            'well sweep',
            'flax brake',
            'wool loom',
            'cheese press',
            'maple sugarbush',
          ];
          const fillerBlocks: BookIrNarrativeBlock[] = Array.from({ length: 33 }, (_, idx) => {
            const topic = topics[idx % topics.length] ?? 'parcel survey';
            const text = `Entry ${idx + 1} in Riverbend Township Book ${String.fromCharCode(65 + (idx % 26))} records ${topic} valuations, boundary stakes along Cedar Creek section ${10 + idx}, and highway labor vouchers from 184${idx % 9} to 187${idx % 9}. Neighbors in Meadowbrook District attested ${topic} ledger folio ${100 + idx} during the annual county court audit #${idx + 1}.`;
            return {
              kind: 'paragraph' as const,
              plainText: text,
              runs: [{ kind: 'text' as const, text }],
              dropCap: idx === 0,
            };
          });
          // Long single-sentence final paragraph (no internal period!) tuned to spill ~8-9 lines onto page 3 Col 1
          const singleLongSentence =
            'Throughout the closing decade of his residence in Riverbend Township, Thomas Alder witnessed township road petitions, settled boundary covenants with neighboring freeholders along the north fork of Cedar Creek, verified millpond easements recorded in Vol. 14 of the county court docket (p. 218), served as appraiser for three adjoining farm estates in Meadowbrook District, transferred forty acres of bottomland pasture to his younger kin under a life-use stipulation registered in Deed Book K (p. 402), attested bridge timber contracts with Cedar Creek millwrights, audited schoolhouse fuel subscriptions across Willowbrook Precinct, and maintained detailed seasonal harvest journals documenting grain prices, timber contracts, bridge repairs, and parish assessments until his final winter in Cedar County.';
          const narrativeBlocks: BookIrNarrativeBlock[] = [
            ...fillerBlocks,
            {
              kind: 'paragraph',
              plainText: singleLongSentence,
              runs: [{ kind: 'text', text: singleLongSentence }],
            },
          ];
          const events = Array.from({ length: 8 }, (_, i) => ({
            id: `evt_r4_tail_${i + 1}`,
            kind: 'residence',
            dateLabel: `184${i}`,
            sortYear: 1840 + i,
            titleLabel: `Recorded in Riverbend Township tax list #${i + 1}`,
            placeName: 'Riverbend Township, Cedar County',
            citationIndices: [1],
            confidenceTier: 'confirmed' as const,
            confidenceLabel: 'Confirmed' as const,
          }));
          const dossier: BookIrPersonDossier = {
            id: 'per_alder_single_sent',
            dossierNumber: 1,
            registerNumber: '1',
            displayName: 'Thomas Alder',
            sortName: 'Alder, Thomas',
            indexName: 'Alder, Thomas',
            birthYear: 1812,
            deathYear: 1889,
            lifespan: '1812–1889',
            generationRoman: 'I',
            parentNames: [],
            spouseNames: ['Hannah Mercer'],
            childNames: ['Clara Alder', 'Samuel Alder'],
            media: [],
            biographyParagraphs: narrativeBlocks.map((b) => b.plainText),
            narrativeBlocks,
            events,
            citationIndices: [1],
            estimatedLines: 140,
          };
          const vol: BookIrVolume = {
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'The Alder Synthetic Tail Archive',
            yearSpan: '1812–1889',
            personRangeLabel: 'Alder, Thomas',
            chapters: [
              {
                id: 'ch_1',
                number: 1,
                romanNumeral: 'I',
                title: 'First Generation',
                subtitle: 'Synthetic tail balancing test',
                yearSpan: '1812–1889',
                people: [dossier],
              },
            ],
            photoPlates: [],
            galleryPlates: [],
            indexEntries: [],
            estimatedPages: 18,
            personCount: 1,
          };
          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r4-single-sentence-tail',
            title: 'The Alder Synthetic Tail Archive',
            subtitle: 'Continuation Tail Balance Verification',
            familyName: 'Alder',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1812', latestYear: '1889' },
            totalGenerations: 1,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: 1,
              excludedLivingPeople: 0,
              includedEvents: events.length,
              includedPlaces: 1,
              includedSources: 1,
              includedMedia: 0,
              excludedLivingMedia: 0,
            },
            volumes: [vol],
            gazetteer: [],
            endnotes: [
              {
                index: 1,
                sourceId: 'src_1',
                title: 'Cedar County Deed Book K',
                formattedText: 'Cedar County Register of Deeds, Deed Book K, p. 402.',
              },
            ],
          };

          const typ1 = path.join(tmpDir, 'tail-p1.typ');
          const pdf1 = path.join(tmpDir, 'tail-p1.pdf');
          const pass1Src = emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' });
          expect(pass1Src).toContain('last-para-words:');
          fs.writeFileSync(typ1, pass1Src, 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typ1, pdf1]);
          const probes1 = queryTypstReport(
            TYPST_BIN!,
            typ1,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml1 = execFileSync('pdftotext', ['-bbox-layout', pdf1, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const plainPdfText1 = execFileSync('pdftotext', [pdf1, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          expect(plainPdfText1).not.toMatch(/^\s*\[\]\s*$/m);
          const sc1 = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml1,
            layoutProbes: probes1,
            trimPreset: 'quarto-8.5x11',
            expectedVolume: vol,
          });
          expect(sc1.columnImbalances).toBe(0);
          expect(sc1.columnWidowLines).toBe(0);
          expect(sc1.looseJustifiedLines).toBe(0);
          expect(sc1.brokenCrossRefPunctuation).toBe(0);
          expect(sc1.textConservationOk).toBe(true);
          expect(sc1.errorCount).toBe(0);

          // Explicit Pass-2 contSplitLastParagraphByPersonId path also renders cleanly with zero widows
          const typ2 = path.join(tmpDir, 'tail-p2.typ');
          const pdf2 = path.join(tmpDir, 'tail-p2.pdf');
          const pass2Src = emitTypstVolumeFromIr(ir, vol, {
            trimPreset: 'quarto-8.5x11',
            contSplitLastParagraphByPersonId: { per_alder_single_sent: 0.78 },
          });
          expect(pass2Src).toContain('#kin-split-justified-para(');
          fs.writeFileSync(typ2, pass2Src, 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typ2, pdf2]);
          const probes2 = queryTypstReport(
            TYPST_BIN!,
            typ2,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml2 = execFileSync('pdftotext', ['-bbox-layout', pdf2, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const sc2 = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml2,
            layoutProbes: probes2,
            trimPreset: 'quarto-8.5x11',
            expectedVolume: vol,
          });
          expect(sc2.columnImbalances).toBe(0);
          expect(sc2.columnWidowLines).toBe(0);
          expect(sc2.looseJustifiedLines).toBe(0);
          expect(sc2.brokenCrossRefPunctuation).toBe(0);
          expect(sc2.textConservationOk).toBe(true);
          expect(sc2.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 60_000);

      it('balances a final continuation page with a Col-1 floated exhibit plus spilled prose and subheading without starving Col 1', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r4-float-'));
        try {
          const exhibitRelPath = 'media/r4-float-deed.svg';
          fs.mkdirSync(path.join(tmpDir, 'media'), { recursive: true });
          fs.writeFileSync(path.join(tmpDir, exhibitRelPath), makeSyntheticPng(380, 420));

          const topics = [
            'deed book',
            'probate bond',
            'survey stake',
            'millpond weir',
            'township levy',
            'bridge plank',
            'timber lot',
            'pasture lease',
            'orchard tract',
            'quarry stone',
            'school levy',
            'road warrant',
            'hay meadow',
            'gristmill toll',
            'wagon ford',
            'cider press',
            'tannery pit',
            'lime kiln',
            'springhouse pipe',
            'fence viewer',
            'creek dike',
            'grain bin',
            'smithing forge',
            'wool carding',
            'maple camp',
            'granary beam',
            'threshing floor',
            'well curb',
            'flax field',
            'cheese vat',
            'haystack lot',
            'wagon shed',
            'ditch survey',
            'parish vestry',
          ];
          const mkPara = (idx: number, extra = ''): BookIrNarrativeBlock => {
            const topic = topics[idx % topics.length] ?? 'land docket';
            const text = `Folio ${idx + 1} in Cedar County Register ${String.fromCharCode(65 + (idx % 26))} records ${topic} transfers, boundary posts along Riverbend Creek lot ${20 + idx}, and sworn clerk receipts from 184${idx % 9} to 187${idx % 9}. Freeholders of Willowbrook District audited ${topic} ledger page ${200 + idx} during court session #${idx + 1}.${extra}`;
            return {
              kind: 'paragraph',
              plainText: text,
              runs: [{ kind: 'text', text }],
              dropCap: idx === 0,
            };
          };
          const tailProse =
            'Following the spring term of 1882, Clara Vance petitioned the Cedar County probate bench to confirm the northern easement along Willowbrook Creek, presenting three notarized deeds and sworn testimony from adjoining parcel owners. The commissioners surveyed forty-eight acres of bottomland timber, verified the corner oak marker recorded in Plat Book D, and entered a final decree partitioning the millrace frontage between the elder and younger heirs without dispute. Subsequent tax duplicates from 1883 through 1889 confirm uninterrupted cultivation of the lower meadow, timely settlement of township highway assessments, and joint upkeep of the timber footbridge serving Meadowbrook Schoolhouse.';
          const narrativeBlocks: BookIrNarrativeBlock[] = [
            ...Array.from({ length: 34 }, (_, idx) => mkPara(idx)),
            {
              kind: 'heading',
              plainText: 'Later Estate Partition & Creek Easement',
              runs: [{ kind: 'text', text: 'Later Estate Partition & Creek Easement' }],
            },
            { kind: 'paragraph', plainText: tailProse, runs: [{ kind: 'text', text: tailProse }] },
          ];
          const dossier: BookIrPersonDossier = {
            id: 'per_vance_float_tail',
            dossierNumber: 1,
            registerNumber: '1',
            displayName: 'Clara Vance',
            sortName: 'Vance, Clara',
            indexName: 'Vance, Clara',
            birthYear: 1816,
            deathYear: 1894,
            lifespan: '1816–1894',
            generationRoman: 'II',
            parentNames: [],
            spouseNames: ['Samuel Mercer'],
            childNames: ['Hannah Vance', 'Arthur Vance'],
            inlineExhibits: [
              {
                figNum: 1,
                mediaId: 'med_r4_deed',
                file: exhibitRelPath,
                placement: 'continuation',
                afterBlockIndex: 33,
                layout: 'portrait-card',
                aspectRatio: 380 / 420,
                footnoteNums: [1],
                provenanceLine: 'Cedar County Probate Court',
                caption: 'Cedar County Deed Book D, plat survey of Riverbend Creek tract, 1882.',
              },
            ],
            media: [],
            biographyParagraphs: narrativeBlocks
              .filter((b) => b.kind === 'paragraph')
              .map((b) => b.plainText),
            narrativeBlocks,
            events: Array.from({ length: 6 }, (_, i) => ({
              id: `evt_r4_float_${i + 1}`,
              kind: 'residence',
              dateLabel: `185${i}`,
              sortYear: 1850 + i,
              titleLabel: `Willowbrook assessment roll #${i + 1}`,
              placeName: 'Willowbrook District, Cedar County',
              citationIndices: [1],
              confidenceTier: 'confirmed' as const,
              confidenceLabel: 'Confirmed',
            })),
            citationIndices: [1],
            estimatedLines: 155,
          };
          const vol: BookIrVolume = {
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'The Vance Synthetic Exhibit Archive',
            yearSpan: '1816–1894',
            personRangeLabel: 'Vance, Clara',
            chapters: [
              {
                id: 'ch_1',
                number: 1,
                romanNumeral: 'I',
                title: 'Second Generation',
                subtitle: 'Synthetic Col-1 float break test',
                yearSpan: '1816–1894',
                people: [dossier],
              },
            ],
            photoPlates: [],
            galleryPlates: [],
            indexEntries: [],
            estimatedPages: 18,
            personCount: 1,
          };
          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r4-float-break',
            title: 'The Vance Synthetic Exhibit Archive',
            subtitle: 'Col-1 Float Break Verification',
            familyName: 'Vance',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1816', latestYear: '1894' },
            totalGenerations: 1,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: 1,
              excludedLivingPeople: 0,
              includedEvents: 6,
              includedPlaces: 1,
              includedSources: 1,
              includedMedia: 1,
              excludedLivingMedia: 0,
            },
            volumes: [vol],
            gazetteer: [],
            endnotes: [
              {
                index: 1,
                sourceId: 'src_1',
                title: 'Cedar County Plat Book D',
                formattedText: 'Cedar County Probate Court, Plat Book D, folio 88.',
              },
            ],
          };

          const typ1 = path.join(tmpDir, 'float-p1.typ');
          fs.writeFileSync(
            typ1,
            emitTypstVolumeFromIr(ir, vol, {
              trimPreset: 'quarto-8.5x11',
              resolveMediaPath: (f) => (f === exhibitRelPath ? exhibitRelPath : null),
            }),
            'utf8'
          );
          const probes1 = queryTypstReport(
            TYPST_BIN!,
            typ1,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const adj = computeContinuationTailAdjustments(probes1, 'quarto-8.5x11', 20);
          const typ2 = path.join(tmpDir, 'float-p2.typ');
          const pdf2 = path.join(tmpDir, 'float-p2.pdf');
          fs.writeFileSync(
            typ2,
            emitTypstVolumeFromIr(ir, vol, {
              trimPreset: 'quarto-8.5x11',
              resolveMediaPath: (f) => (f === exhibitRelPath ? exhibitRelPath : null),
              contColBreakIndexByPersonId: adj.contColBreakIndexByPersonId,
              promotedFullWidthExhibitFigNumsByPersonId: adj.promotedFullWidthExhibitFigNumsByPersonId,
              contBalancedTailStartIndexByPersonId: adj.contBalancedTailStartIndexByPersonId,
              contSplitLastParagraphByPersonId: adj.contSplitLastParagraphByPersonId,
            }),
            'utf8'
          );
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typ2, pdf2]);
          const probes2 = queryTypstReport(
            TYPST_BIN!,
            typ2,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdf2, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes2,
            trimPreset: 'quarto-8.5x11',
            expectedVolume: vol,
          });
          expect(sc.columnImbalances).toBe(0);
          expect(sc.textConservationOk).toBe(true);
          expect(sc.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 60_000);

      it('compiles 15,000+ place/person hits + 1,500 endnotes + 600 index entries + 200 gazetteer places cleanly under 3G RAM with 0 layout errors and 0 [] lines', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r4-15k-stress-'));
        try {
          const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
          const places = Array.from({ length: 200 }, (_, i) => {
            const letter = letters[i % letters.length] ?? 'A';
            const num = String(i).padStart(3, '0');
            return {
              id: `pla_r4_${num}`,
              name: `${letter}riverbend Precinct ${num}`,
              fullName: `${letter}riverbend Precinct ${num}, Cedar County`,
              placeTypeLabel: 'Township',
              summary: `Historic agricultural township documented across regional probate and land ledgers.`,
              linkedPeopleCount: 1,
              linkedPersonIds: [`per_r4_${String(i % 25).padStart(3, '0')}`],
            };
          });
          const people: BookIrPersonDossier[] = Array.from({ length: 400 }, (_, i) => {
            const letter = letters[i % letters.length] ?? 'A';
            const num = String(i).padStart(3, '0');
            const surname = `${letter}thorne${num}`;
            const given = `Clara${num}`;
            // First 30 dossiers carry rich multi-block biographies emitting >15,000 deduplicated place/person hit markers total
            const blocks: BookIrNarrativeBlock[] =
              i < 30
                ? Array.from({ length: 28 }, (_, bIdx) => {
                    const placeBatch = Array.from(
                      { length: 22 },
                      (__, k) => places[(i * 19 + bIdx * 13 + k) % places.length]!.id
                    );
                    const personBatch = Array.from(
                      { length: 10 },
                      (__, k) => `per_r4_${String((i + bIdx + k + 1) % 30).padStart(3, '0')}`
                    );
                    const text = `Record ${bIdx + 1} for ${given} ${surname} documents land transfers, township meetings, and probate bonds recorded in Cedar County across several decades of nineteenth-century rural settlement.`;
                    return {
                      kind: 'paragraph' as const,
                      plainText: text,
                      runs: [
                        { kind: 'text' as const, text },
                        { kind: 'cite' as const, citationIndices: [((i * 20 + bIdx) % 1500) + 1] },
                      ],
                      dropCap: bIdx === 0,
                      mentionedPlaceIds: placeBatch,
                      mentionedPersonIds: personBatch,
                    };
                  })
                : [];
            return {
              id: `per_r4_${num}`,
              dossierNumber: i + 1,
              registerNumber: `${i + 1}`,
              displayName: `${given} ${surname}`,
              sortName: `${surname}, ${given}`,
              indexName: `${surname}, ${given}`,
              birthYear: 1810 + (i % 60),
              deathYear: 1880 + (i % 60),
              lifespan: `${1810 + (i % 60)}–${1880 + (i % 60)}`,
              generationRoman: 'II',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: blocks.map((b) => b.plainText),
              narrativeBlocks: blocks,
              events: [],
              citationIndices: [(i % 1500) + 1],
              estimatedLines: blocks.length > 0 ? 90 : 8,
            };
          });

          const personIndexEntries = people.map((p, idx) => {
            const term = p.indexName ?? p.displayName;
            return {
              term,
              category: 'person' as const,
              letter: term.slice(0, 1).toUpperCase(),
              sortKey: term.toLowerCase(),
              principalPersonId: idx < 30 ? p.id : undefined,
              mentioningPersonIds: [`per_r4_${String(idx % 30).padStart(3, '0')}`],
            };
          });
          const placeIndexEntries = places.map((pl) => ({
            term: pl.fullName,
            category: 'place' as const,
            letter: pl.fullName.slice(0, 1).toUpperCase(),
            sortKey: pl.fullName.toLowerCase(),
            principalPlaceId: pl.id,
            mentioningPersonIds: pl.linkedPersonIds,
          }));
          const sortedIndexEntries = [...personIndexEntries, ...placeIndexEntries].sort(
            (a, b) =>
              a.category.localeCompare(b.category) ||
              a.letter.localeCompare(b.letter, 'en') ||
              a.sortKey.localeCompare(b.sortKey, 'en', { sensitivity: 'base' })
          );
          expect(sortedIndexEntries.length).toBe(600);

          const endnotes = Array.from({ length: 1500 }, (_, i) => ({
            index: i + 1,
            sourceId: `src_r4_${i + 1}`,
            title: `Cedar County Probate Register Vol. ${(i % 15) + 1}`,
            formattedText: `Cedar County Court Records, Vol. ${(i % 15) + 1}, Folio ${100 + i}, Riverbend Township Archive.`,
          }));

          const vol: BookIrVolume = {
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'The Thorne 15k-Hit Stress Archive',
            yearSpan: '1810–1940',
            personRangeLabel: 'Athorne000 – Zthorne399',
            chapters: [
              {
                id: 'ch_1',
                number: 1,
                romanNumeral: 'I',
                title: 'Stress Lineage',
                subtitle: '15,000+ hits, 1,500 endnotes, 600 index entries',
                yearSpan: '1810–1940',
                people: people.slice(0, 30),
              },
            ],
            photoPlates: [],
            galleryPlates: [],
            indexEntries: sortedIndexEntries,
            estimatedPages: 120,
            personCount: people.length,
          };
          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r4-15k-stress',
            title: 'The Thorne 15k-Hit Stress Archive',
            subtitle: 'O(1) Batched Query Memory Cap Verification',
            familyName: 'Thorne',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1810', latestYear: '1940' },
            totalGenerations: 2,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: people.length,
              excludedLivingPeople: 0,
              includedEvents: 0,
              includedPlaces: places.length,
              includedSources: endnotes.length,
              includedMedia: 0,
              excludedLivingMedia: 0,
            },
            volumes: [vol],
            gazetteer: places,
            endnotes,
          };

          const typPath = path.join(tmpDir, 'r4-15k-stress.typ');
          const pdfPath = path.join(tmpDir, 'r4-15k-stress.pdf');
          const typSrc = emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' });

          const countTupleHitKeys = (src: string, tag: string): number => {
            const re = new RegExp(`#metadata\\(\\(([^)]*)\\)\\)<${tag}>`, 'g');
            let total = 0;
            for (const m of src.matchAll(re)) {
              const keys = (m[1] ?? '').match(/"\d+"/g);
              total += keys ? keys.length : 0;
            }
            return total;
          };
          const totalHitKeys =
            countTupleHitKeys(typSrc, 'kin-plhit') + countTupleHitKeys(typSrc, 'kin-perhit');
          const totalHitTags = (typSrc.match(/<kin-(?:pl|per)hit>/g) ?? []).length;
          expect(totalHitKeys).toBeGreaterThanOrEqual(15_000);
          // Batching per-block arrays collapses 15,000+ logical hits into ~1,500 metadata elements
          expect(totalHitTags).toBeLessThan(2_500);
          // Must use O(1) batched shared labels — ZERO per-hit <plhit-*> / <perhit-*> labels, ZERO #kin-endnote-link( calls,
          // and a single shared <kin-pmeta> label for page headers/footers instead of 8 per-page query() scans
          expect(typSrc).not.toContain('<plhit-');
          expect(typSrc).not.toContain('<perhit-');
          expect(typSrc).not.toContain('#kin-endnote-link(');
          expect(typSrc).toContain('<kin-pmeta>');
          expect(typSrc).not.toContain('<kinloom-blind-page>');
          expect(typSrc).not.toContain('<kinloom-drop-page>');
          expect(typSrc).not.toContain('<kinloom-opener-page>');
          expect(typSrc).not.toContain('<kinloom-cont-banner-start>');
          expect(typSrc).not.toContain('<kinloom-reg-num>');
          expect(typSrc).not.toContain('<kinloom-page-sec>');

          fs.writeFileSync(typPath, typSrc, 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);

          const probes = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 128 * 1024 * 1024,
          });
          const plainText = execFileSync('pdftotext', [pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 128 * 1024 * 1024,
          });
          expect(plainText).not.toMatch(/^\s*\[\]\s*$/m);

          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes,
            trimPreset: 'quarto-8.5x11',
          });
          expect(sc.brokenCrossRefPunctuation).toBe(0);
          expect(sc.indexOrderViolations).toBe(0);
          expect(sc.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 120_000);
    }
  );
});

describe('Round-5 Full-Fleet Final 4 Root Causes', () => {
  it('allows wrapped endnote trailing slashes across column and page breaks while flagging genuine dangling slashes', () => {
    const mkLine = (xMin: number, yMin: number, xMax: number, yMax: number, text: string): string =>
      `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}"><word xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</word></line>`;

    // Page 1 (recto): Col 1 bottom wraps across to Col 2 top; Col 2 bottom wraps across to Page 2 Col 1 top
    const validPagesXml = `<!DOCTYPE html><html><body><doc>
      <page width="630" height="810"><flow><block xMin="72" yMin="67" xMax="572" yMax="725">
        ${mkLine(86, 709, 285, 718, 'Cedar County Probate Clerk, Riverbend Historical Archive /')}
        ${mkLine(342, 68, 540, 77, 'Public Registry (Collection 1042, Reel 9, Frame 214).')}
        ${mkLine(342, 708, 555, 717, 'TABLET / OF / THOMAS MERCER / BORN / MAY 12. 1824 /')}
      </block></flow></page>
      <page width="630" height="810"><flow><block xMin="58" yMin="35" xMax="558" yMax="725">
        ${mkLine(58, 36, 320, 51, 'Source Citations & Provenance Endnotes (continued)')}
        ${mkLine(86, 68, 280, 77, 'DIED / NOV. 4. 1899 / Oak Hollow Cemetery); Cedar Registry.')}
      </block></flow></page>
    </doc></body></html>`;

    const validSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: validPagesXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    expect(validSc.brokenCrossRefPunctuation).toBe(0);

    // Genuine dangling slashes before a new numbered endnote, before a figure caption, or at section end MUST still fail
    const brokenPagesXml = `<!DOCTYPE html><html><body><doc>
      <page width="630" height="810"><flow><block xMin="72" yMin="67" xMax="572" yMax="725">
        ${mkLine(86, 709, 285, 718, 'Cedar County Deed Book A; credit Clara Alder /')}
        ${mkLine(342, 68, 540, 77, '42. Riverbend Township Tax Roll, 1870, folio 19.')}
        ${mkLine(342, 708, 555, 717, 'Oak Hollow Parish Register; credit Owen Vance /')}
      </block></flow></page>
      <page width="630" height="810"><flow><block xMin="58" yMin="35" xMax="558" yMax="725">
        ${mkLine(58, 36, 320, 51, 'Source Citations & Provenance Endnotes (continued)')}
        ${mkLine(86, 68, 280, 77, '43. Pine Ridge Probate Ledger, Book C, p. 112.')}
      </block></flow></page>
    </doc></body></html>`;

    const brokenSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: brokenPagesXml,
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    const slashViols = brokenSc.violations.filter(
      (v) =>
        v.code === 'BROKEN_CROSS_REF_PUNCTUATION' && v.measured?.['pattern'] === 'dangling-trailing-slash'
    );
    expect(slashViols.length).toBe(2);
  });

  it('scopes literal-typst-brackets away from quoted prose/code and bracketed quotes while catching bare [] artifacts', () => {
    const mkPage = (lines: readonly string[]): string => {
      const rendered = lines
        .map((txt, idx) => {
          const y0 = 80 + idx * 18;
          return `<line xMin="72" yMin="${y0}" xMax="290" yMax="${y0 + 10}"><word xMin="72" yMin="${y0}" xMax="290" yMax="${y0 + 10}">${txt.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</word></line>`;
        })
        .join('');
      return `<!DOCTYPE html><html><body><doc><page width="630" height="810"><flow><block xMin="72" yMin="70" xMax="290" yMax="400">${rendered}</block></flow></page></doc></body></html>`;
    };

    const validSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: mkPage([
        'record carries zero parents (‘parents: []’), whereas duplicate entries diverge',
        "schema field ('children: []') and key: [] stay empty in the ledger",
        'Naturalized [‘Na’], daughter Alice [“Mice”] 8, and Clara [‘Clarie’] 5',
      ]),
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    expect(validSc.brokenCrossRefPunctuation).toBe(0);

    const brokenSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: mkPage([
        '[]',
        '  [ ]  ',
        'Unquoted Typst bracket leak [] inside narrative text',
        "Thomas's ledger and Mary's [] stray bracket",
      ]),
      layoutProbes: [],
      trimPreset: 'quarto-8.5x11',
    });
    const bracketViols = brokenSc.violations.filter(
      (v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION' && v.measured?.['pattern'] === 'literal-typst-brackets'
    );
    expect(bracketViols.length).toBe(4);
  });

  it('preserves Col-1-to-Col-2 reading order above CHRONOLOGICAL LIFE EVENTS in TEXT_CONSERVATION while still catching dropped paragraphs', () => {
    const mkLine = (xMin: number, yMin: number, xMax: number, yMax: number, text: string): string =>
      `<line xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}"><word xMin="${xMin}" yMin="${yMin}" xMax="${xMax}" yMax="${yMax}">${text}</word></line>`;

    const p1 =
      'Hannah Mercer was born in Riverbend Township in May 1856 and spent her brief infancy along Cedar Creek.';
    const p2 =
      'The municipal death register recorded her loss in August 1856 before her younger brother Thomas arrived later in August 1859.';
    const pMissing =
      'This third paragraph was intentionally omitted from the rendered PDF to prove strict conservation checking.';

    const buildDossierVol = (includeMissing: boolean): BookIrVolume => ({
      volumeNumber: 1,
      totalVolumes: 1,
      volumeTitle: 'The Mercer Conservation Fixture',
      yearSpan: '1856–1859',
      personRangeLabel: 'Mercer',
      chapters: [
        {
          id: 'ch_1',
          number: 1,
          romanNumeral: 'I',
          title: 'Conservation Line',
          subtitle: 'Synthetic fixture',
          yearSpan: '1856–1859',
          people: [
            {
              id: 'per_hannah_mercer_cons',
              dossierNumber: 1,
              registerNumber: '1',
              displayName: 'Hannah Mercer',
              sortName: 'Mercer, Hannah',
              birthYear: 1856,
              deathYear: 1856,
              lifespan: '1856–1856',
              generationRoman: 'I',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: includeMissing ? [p1, p2, pMissing] : [p1, p2],
              narrativeBlocks: (includeMissing ? [p1, p2, pMissing] : [p1, p2]).map((text, idx) => ({
                kind: 'paragraph' as const,
                plainText: text,
                runs: [{ kind: 'text' as const, text }],
                dropCap: idx === 0,
              })),
              events: [],
              citationIndices: [],
              estimatedLines: 20,
            },
          ],
        },
      ],
      photoPlates: [],
      galleryPlates: [],
      indexEntries: [],
      estimatedPages: 4,
      personCount: 1,
    });

    const probes = [
      {
        val: { kind: 'dossier-opener-start', id: 'per_hannah_mercer_cons', name: 'Hannah Mercer' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-opener-rail-end', id: 'per_hannah_mercer_cons' },
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 400,
      },
      {
        val: { kind: 'dossier-opener-main-end', id: 'per_hannah_mercer_cons' },
        physPage: 1,
        bodyPage: 1,
        xPt: 250,
        yPt: 400,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'per_hannah_mercer_cons', cols: 2 },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 70,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'per_hannah_mercer_cons' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 145,
      },
      {
        val: { kind: 'dossier-events-start', id: 'per_hannah_mercer_cons' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 150,
      },
      {
        val: { kind: 'dossier-events-end', id: 'per_hannah_mercer_cons' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 210,
      },
      {
        val: { kind: 'dossier-end', id: 'per_hannah_mercer_cons' },
        physPage: 2,
        bodyPage: 2,
        xPt: 58,
        yPt: 210,
      },
    ];

    // Page 2 splits p2 across Col 1 and Col 2 right above left-aligned CHRONOLOGICAL LIFE EVENTS + date cells
    const bboxXml = `<!DOCTYPE html><html><body><doc>
      <page width="630" height="810"><flow><block xMin="72" yMin="70" xMax="558" yMax="400">
        ${mkLine(250, 100, 550, 112, p1)}
      </block></flow></page>
      <page width="630" height="810"><flow><block xMin="58" yMin="67" xMax="558" yMax="220">
        ${mkLine(58, 70, 295, 81, 'The municipal death register recorded her loss in August')}
        ${mkLine(58, 82, 295, 93, '1856 before her younger brother Thomas arrived')}
        ${mkLine(320, 70, 540, 81, 'later in August 1859.')}
        ${mkLine(58, 152, 172, 160, 'CHRONOLOGICAL LIFE EVENTS')}
        ${mkLine(58, 166, 110, 174, '1 May 1856')}
        ${mkLine(140, 166, 360, 174, 'Birth of Hannah Mercer in Riverbend')}
      </block></flow></page>
    </doc></body></html>`;

    const okSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: bboxXml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume: buildDossierVol(false),
    });
    expect(okSc.textConservationOk).toBe(true);
    expect(okSc.missingParagraphCount).toBe(0);

    const missingSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: bboxXml,
      layoutProbes: probes,
      trimPreset: 'quarto-8.5x11',
      expectedVolume: buildDossierVol(true),
    });
    expect(missingSc.textConservationOk).toBe(false);
    expect(missingSc.missingParagraphCount).toBe(1);
    expect(missingSc.violations.some((v) => v.code === 'TEXT_CONSERVATION_MISSING')).toBe(true);
  });

  it('triggers Pass-2 split on 6-line spilled tails and discounts prior-page blocking floated exhibits in hPrev', () => {
    const probes = [
      // Dossier 1: 6-line spilled tail (y=135.83 -> col1H=66.35pt >= 60pt)
      {
        val: { kind: 'dossier-opener-start', id: 'p_six_line', name: 'Owen Alder' },
        physPage: 10,
        bodyPage: 1,
        xPt: 58,
        yPt: 69.5,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_six_line', cols: 2 },
        physPage: 11,
        bodyPage: 2,
        xPt: 72,
        yPt: 69.5,
      },
      {
        val: { kind: 'cont-item', id: 'p_six_line', idx: 0, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 2,
        xPt: 72,
        yPt: 100,
      },
      {
        val: { kind: 'cont-item', id: 'p_six_line', idx: 1, sticky: false, isFloat: false },
        physPage: 11,
        bodyPage: 2,
        xPt: 333,
        yPt: 540,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'p_six_line' },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 135.8,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_six_line' },
        physPage: 12,
        bodyPage: 3,
        xPt: 58,
        yPt: 142,
      },
      { val: { kind: 'dossier-end', id: 'p_six_line' }, physPage: 12, bodyPage: 3, xPt: 58, yPt: 300 },
      // Dossier 2: prior page has 2 floated exhibits in Col 2 blocking lastItem started in Col 1
      {
        val: { kind: 'dossier-opener-start', id: 'p_float_prev', name: 'Clara Vance' },
        physPage: 14,
        bodyPage: 5,
        xPt: 58,
        yPt: 69.5,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_float_prev', cols: 2 },
        physPage: 15,
        bodyPage: 6,
        xPt: 72,
        yPt: 69.5,
      },
      {
        val: { kind: 'cont-item', id: 'p_float_prev', idx: 0, sticky: false, isFloat: false },
        physPage: 15,
        bodyPage: 6,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'cont-item', id: 'p_float_prev', idx: 1, sticky: false, isFloat: false },
        physPage: 15,
        bodyPage: 6,
        xPt: 72,
        yPt: 640,
      },
      {
        val: { kind: 'exhibit', figNum: 2, variant: 'continuation' },
        physPage: 15,
        bodyPage: 6,
        xPt: 333,
        yPt: 70,
      },
      {
        val: { kind: 'exhibit', figNum: 3, variant: 'continuation' },
        physPage: 15,
        bodyPage: 6,
        xPt: 333,
        yPt: 460,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'p_float_prev' },
        physPage: 16,
        bodyPage: 7,
        xPt: 58,
        yPt: 220,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_float_prev' },
        physPage: 16,
        bodyPage: 7,
        xPt: 58,
        yPt: 230,
      },
      { val: { kind: 'dossier-end', id: 'p_float_prev' }, physPage: 16, bodyPage: 7, xPt: 58, yPt: 400 },
      // Dossier 3: single Col-1 float on final page with deep spilled prose below (col1H > 360pt, empty Col 2)
      {
        val: { kind: 'dossier-opener-start', id: 'p_deep_float_final', name: 'Martha Thorne' },
        physPage: 18,
        bodyPage: 9,
        xPt: 58,
        yPt: 69.5,
      },
      {
        val: { kind: 'dossier-cont-prose-start', id: 'p_deep_float_final', cols: 2 },
        physPage: 19,
        bodyPage: 10,
        xPt: 72,
        yPt: 69.5,
      },
      {
        val: { kind: 'cont-item', id: 'p_deep_float_final', idx: 0, sticky: false, isFloat: false },
        physPage: 19,
        bodyPage: 10,
        xPt: 72,
        yPt: 80,
      },
      {
        val: { kind: 'cont-item', id: 'p_deep_float_final', idx: 1, sticky: false, isFloat: false },
        physPage: 19,
        bodyPage: 10,
        xPt: 333,
        yPt: 688,
      },
      {
        val: { kind: 'exhibit', figNum: 4, variant: 'continuation' },
        physPage: 20,
        bodyPage: 11,
        xPt: 58,
        yPt: 69.5,
      },
      {
        val: { kind: 'cont-prose-tail-end', id: 'p_deep_float_final' },
        physPage: 20,
        bodyPage: 11,
        xPt: 58,
        yPt: 592,
      },
      {
        val: { kind: 'dossier-cont-prose-end', id: 'p_deep_float_final' },
        physPage: 20,
        bodyPage: 11,
        xPt: 58,
        yPt: 602,
      },
      {
        val: { kind: 'dossier-end', id: 'p_deep_float_final' },
        physPage: 20,
        bodyPage: 11,
        xPt: 58,
        yPt: 700,
      },
    ];
    const adj = computeContinuationTailAdjustments(probes, 'quarto-8.5x11', 20);
    expect(adj.contSplitLastParagraphByPersonId['p_six_line']).toBeGreaterThan(0.5);
    // Without float discounting rawHPrev (~750pt) would push fraction > 0.90; discounting 2 Col-2 floats keeps it balanced
    expect(adj.contSplitLastParagraphByPersonId['p_float_prev']).toBeGreaterThan(0.5);
    expect(adj.contSplitLastParagraphByPersonId['p_float_prev']).toBeLessThan(0.86);
    expect(adj.contSplitLastParagraphByPersonId['p_deep_float_final']).toBeGreaterThan(0.2);
    expect(adj.contSplitLastParagraphByPersonId['p_deep_float_final']).toBeLessThan(0.5);
  });

  describe.skipIf(!TYPST_BIN)(
    'End-to-end Typst regressions for 6-line spilled tails, lopsided 2-vs-9 sentence splits, and final index balance',
    () => {
      it('balances a 6-line single-sentence tail AND a lopsided 2-vs-9 sentence-boundary tail above CHRONOLOGICAL LIFE EVENTS with 0 COLUMN_IMBALANCE and 0 COLUMN_WIDOW_LINE', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r5-tails-'));
        try {
          const ordinals = [
            'First',
            'Second',
            'Third',
            'Fourth',
            'Fifth',
            'Sixth',
            'Seventh',
            'Eighth',
            'Ninth',
            'Tenth',
            'Eleventh',
            'Twelfth',
            'Thirteenth',
            'Fourteenth',
          ];
          const mkFillerBlock = (idx: number, family: string): BookIrNarrativeBlock => {
            const ord = ordinals[idx] ?? `Term ${idx + 1}`;
            const year = 1852 + idx;
            const text = `During the ${ord.toLowerCase()} season of ${year}, the ${family} household filed agricultural surveys, township boundary inspections, timber deeds, and probate inventories in Cedar County clerks’ ledgers, confirming steady residence along Riverbend Creek and Oak Hollow Road across successive tax assessments and county court terms.`;
            return {
              kind: 'paragraph',
              plainText: text,
              runs: [{ kind: 'text', text }],
              dropCap: idx === 0,
            };
          };

          // Dossier 1: 6-line single-sentence tail spilling onto final continuation page above Chronological Life Events
          const sixLineTailPara =
            'Throughout the closing decade of his stewardship along Riverbend Creek, Thomas Alder maintained the stone gristmill, witnessed neighboring timber deeds, settled estate accounts before the Cedar County surrogate, preserved the family ledger of surveys and boundary markers, and was buried beside his wife Martha in the Oak Hollow Burying Ground on the south side of Millbrook Road, where his carved limestone tablet—already transcribed in a 1924 county historical survey fifty years before the regional cemetery inventory—still stands beside the old creek crossing.';
          const sixLineBlocks: BookIrNarrativeBlock[] = [
            ...Array.from({ length: 14 }, (_, i) => mkFillerBlock(i, 'Alder')),
            {
              kind: 'paragraph',
              plainText: sixLineTailPara,
              runs: [
                { kind: 'text', text: sixLineTailPara },
                { kind: 'cite', citationIndices: [1] },
              ],
            },
          ];

          // Dossier 2: Lopsided sentence-boundary tail (short 1-line sentence followed by long 9-line sentence) above Chronological Life Events
          const lopsidedTailPara = [
            'On Thursday, 8 May 1941, Riverbend funeral directors conducted services at Oak Hollow Chapel before burial along the cedar ridge beside her parents and siblings.',
            'The Cedar County Gazette published her memorial notice the next morning, Friday, 9 May 1941.',
            'Her widower Samuel Vance registered for the national draft in April 1942 from 433 South Millbrook Street in Riverbend naming brother Arthur Vance as emergency contact, continued operating the family orchard and grain depot for ten years across Pine Ridge Township until his death on Saturday, 24 November 1951 at age sixty-two as documented in the Riverbend Chronicle of 29 November 1951, and was laid to rest nearby in Section 8, Row 11 of Oak Hollow Cemetery beneath a carved granite Vance family monument shared with their eldest son Chester Vance, who served as township clerk until December 1972.',
          ].join(' ');
          const lopsidedBlocks: BookIrNarrativeBlock[] = [
            ...Array.from({ length: 13 }, (_, i) => mkFillerBlock(i, 'Vance')),
            {
              kind: 'paragraph',
              plainText: lopsidedTailPara,
              runs: [
                { kind: 'text', text: lopsidedTailPara },
                { kind: 'cite', citationIndices: [1] },
              ],
            },
          ];

          const mkEvents = (slug: string, name: string) => [
            {
              id: `evt_${slug}_birth`,
              kind: 'birth' as const,
              sortYear: 1850,
              dateLabel: '14 May 1850',
              titleLabel: `Birth of ${name} in Riverbend Township`,
              proofLabel: 'CONFIRMED',
              citationIndices: [1],
            },
            {
              id: `evt_${slug}_death`,
              kind: 'death' as const,
              sortYear: 1920,
              dateLabel: '19 October 1920',
              titleLabel: `Death and burial of ${name} at Oak Hollow Cemetery`,
              proofLabel: 'CONFIRMED',
              citationIndices: [1],
            },
          ];

          const people: BookIrPersonDossier[] = [
            {
              id: 'per_r5_six_line_alder',
              dossierNumber: 1,
              registerNumber: '1',
              displayName: 'Thomas Alder',
              sortName: 'Alder, Thomas',
              indexName: 'Alder, Thomas',
              birthYear: 1850,
              deathYear: 1920,
              lifespan: '1850–1920',
              generationRoman: 'I',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: sixLineBlocks.map((b) => b.plainText),
              narrativeBlocks: sixLineBlocks,
              events: mkEvents('alder', 'Thomas Alder'),
              citationIndices: [1],
              estimatedLines: 95,
            },
            {
              id: 'per_r5_lopsided_vance',
              dossierNumber: 2,
              registerNumber: '2',
              displayName: 'Clara Vance',
              sortName: 'Vance, Clara',
              indexName: 'Vance, Clara',
              birthYear: 1880,
              deathYear: 1941,
              lifespan: '1880–1941',
              generationRoman: 'II',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: lopsidedBlocks.map((b) => b.plainText),
              narrativeBlocks: lopsidedBlocks,
              events: mkEvents('vance', 'Clara Vance'),
              citationIndices: [1],
              estimatedLines: 95,
            },
          ];

          const vol: BookIrVolume = {
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'The Alder & Vance Continuation Tail Archive',
            yearSpan: '1850–1941',
            personRangeLabel: 'Alder – Vance',
            chapters: [
              {
                id: 'ch_1',
                number: 1,
                romanNumeral: 'I',
                title: 'Riverbend Line',
                subtitle: 'Synthetic tail balance tests',
                yearSpan: '1850–1941',
                people,
              },
            ],
            photoPlates: [],
            galleryPlates: [],
            indexEntries: [],
            estimatedPages: 16,
            personCount: people.length,
          };

          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r5-tail-balance',
            title: 'The Alder & Vance Continuation Tail Archive',
            subtitle: 'Synthetic Continuation Tail Regression',
            familyName: 'Alder',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1850', latestYear: '1941' },
            totalGenerations: 2,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: people.length,
              excludedLivingPeople: 0,
              includedEvents: 4,
              includedPlaces: 0,
              includedSources: 1,
              includedMedia: 0,
              excludedLivingMedia: 0,
            },
            volumes: [vol],
            gazetteer: [],
            endnotes: [
              {
                index: 1,
                sourceId: 'src_r5_1',
                title: 'Cedar County Register of Deeds, Vol. IV',
                formattedText: 'Cedar County Register of Deeds, Vol. IV, p. 118, Riverbend Archive.',
              },
            ],
          };

          const typPath = path.join(tmpDir, 'r5-tails.typ');
          const pdfPath = path.join(tmpDir, 'r5-tails.pdf');
          fs.writeFileSync(typPath, emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' }), 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);
          const probes = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 32 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes,
            trimPreset: 'quarto-8.5x11',
            expectedVolume: vol,
          });
          expect(sc.violations).toEqual([]);
          expect(sc.columnImbalances).toBe(0);
          expect(sc.columnWidowLines).toBe(0);
          expect(sc.looseJustifiedLines).toBe(0);
          expect(sc.textConservationOk).toBe(true);
          expect(sc.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 60_000);

      it('balances the final Surname & Place Index page after Personal Names index shrinks on Pass 3 with ~40 trailing place entries', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-r5-index-'));
        try {
          const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
          // 55 person entries (fills ~half of first index page after balancing)
          // + 185 place entries (fills rest of page 1, full page 2, and ~35-45 entries on fresh final page 3)
          const people: BookIrPersonDossier[] = Array.from({ length: 55 }, (_, i) => {
            const letter = letters[i % letters.length] ?? 'A';
            const num = String(i).padStart(2, '0');
            const surname = `${letter}mercer${num}`;
            const given = `Arthur${num}`;
            const blocks: BookIrNarrativeBlock[] =
              i < 12
                ? [
                    {
                      kind: 'paragraph',
                      plainText: `${given} ${surname} resided in Cedar County across several townships and witnessed probate records in Riverbend.`,
                      runs: [
                        {
                          kind: 'text',
                          text: `${given} ${surname} resided in Cedar County across several townships and witnessed probate records in Riverbend.`,
                        },
                      ],
                      dropCap: true,
                      mentionedPlaceIds: Array.from(
                        { length: 18 },
                        (__, k) => `pla_r5_${String((i * 15 + k) % 185).padStart(3, '0')}`
                      ),
                      mentionedPersonIds: [`per_r5_${String((i + 1) % 55).padStart(2, '0')}`],
                    },
                  ]
                : [];
            return {
              id: `per_r5_${num}`,
              dossierNumber: i + 1,
              registerNumber: `${i + 1}`,
              displayName: `${given} ${surname}`,
              sortName: `${surname}, ${given}`,
              indexName: `${surname}, ${given}`,
              birthYear: 1810 + (i % 50),
              deathYear: 1880 + (i % 50),
              lifespan: `${1810 + (i % 50)}–${1880 + (i % 50)}`,
              generationRoman: 'I',
              parentNames: [],
              spouseNames: [],
              childNames: [],
              media: [],
              biographyParagraphs: blocks.map((b) => b.plainText),
              narrativeBlocks: blocks,
              events: [],
              citationIndices: [],
              estimatedLines: blocks.length > 0 ? 12 : 6,
            };
          });

          const places = Array.from({ length: 185 }, (_, i) => {
            const letter = letters[Math.floor((i * letters.length) / 185)] ?? 'A';
            const num = String(i).padStart(3, '0');
            return {
              id: `pla_r5_${num}`,
              name: `${letter}riverbend Precinct ${num}`,
              fullName: `${letter}riverbend Precinct ${num}, Cedar County, Northland`,
              placeTypeLabel: 'Township',
              summary: `Historic agricultural township documented in Cedar County ledgers.`,
              linkedPeopleCount: 1,
              linkedPersonIds: [`per_r5_${String(i % 12).padStart(2, '0')}`],
            };
          });

          const indexEntries = [
            ...people.map((p, idx) => ({
              term: p.indexName ?? p.displayName,
              category: 'person' as const,
              letter: (p.indexName ?? p.displayName).slice(0, 1).toUpperCase(),
              sortKey: (p.indexName ?? p.displayName).toLowerCase(),
              principalPersonId: idx < 12 ? p.id : undefined,
              mentioningPersonIds: [`per_r5_${String(idx % 12).padStart(2, '0')}`],
            })),
            ...places.map((pl) => ({
              term: pl.fullName,
              category: 'place' as const,
              letter: pl.fullName.slice(0, 1).toUpperCase(),
              sortKey: pl.fullName.toLowerCase(),
              principalPlaceId: pl.id,
              mentioningPersonIds: pl.linkedPersonIds,
            })),
          ].sort(
            (a, b) =>
              a.category.localeCompare(b.category) ||
              a.letter.localeCompare(b.letter, 'en') ||
              a.sortKey.localeCompare(b.sortKey, 'en', { sensitivity: 'base' })
          );

          const vol: BookIrVolume = {
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'The Mercer Multi-Page Index Archive',
            yearSpan: '1810–1930',
            personRangeLabel: 'Amercer00 – Zmercer54',
            chapters: [
              {
                id: 'ch_1',
                number: 1,
                romanNumeral: 'I',
                title: 'Index Line',
                subtitle: 'Multi-page person + place index balance',
                yearSpan: '1810–1930',
                people: people.slice(0, 12),
              },
            ],
            photoPlates: [],
            galleryPlates: [],
            indexEntries,
            estimatedPages: 32,
            personCount: people.length,
          };

          const ir: BookIntermediateRepresentation = {
            schemaVersion: BOOK_IR_SCHEMA_VERSION,
            engineVersion: BOOK_TYPST_ENGINE_VERSION,
            contentHash: 'sha256:r5-index-balance',
            title: 'The Mercer Multi-Page Index Archive',
            subtitle: 'Synthetic Multi-Page Index Balance',
            familyName: 'Mercer',
            edition: 'public',
            editionLabel: 'Public Archival Edition',
            editionYear: '2026',
            compiledDateLabel: '16 December 2026',
            archiveYearSpan: { earliestYear: '1810', latestYear: '1930' },
            totalGenerations: 1,
            generatedAt: GENERATED_AT_ISO,
            privacyNotice: 'Living relatives withheld.',
            stats: {
              includedPeople: people.length,
              excludedLivingPeople: 0,
              includedEvents: 0,
              includedPlaces: places.length,
              includedSources: 0,
              includedMedia: 0,
              excludedLivingMedia: 0,
            },
            volumes: [vol],
            gazetteer: places,
            endnotes: [],
          };

          const typPath = path.join(tmpDir, 'r5-index.typ');
          const pdfPath = path.join(tmpDir, 'r5-index.pdf');
          fs.writeFileSync(typPath, emitTypstVolumeFromIr(ir, vol, { trimPreset: 'quarto-8.5x11' }), 'utf8');
          runTypstBoundedSync(TYPST_BIN!, ['compile', '--root', tmpDir, typPath, pdfPath]);
          const probes = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>',
            false
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 64 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probes,
            trimPreset: 'quarto-8.5x11',
          });
          const idxPages = sc.pages.filter(
            (p) => p.role === 'index-intermediate' || p.role === 'index-final'
          );
          expect(idxPages.length).toBeGreaterThanOrEqual(3);
          expect(sc.columnImbalances).toBe(0);
          expect(sc.indexOrderViolations).toBe(0);
          expect(sc.errorCount).toBe(0);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }, 90_000);
    }
  );

  it('flags unbalanced parentheses in rendered plate caption blocks while allowing balanced multi-line wrapped parentheticals', () => {
    const mkLine = (x1: number, y1: number, x2: number, y2: number, text: string): string =>
      `<line xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}"><word xMin="${x1}" yMin="${y1}" xMax="${x2}" yMax="${y2}">${text}</word></line>`;

    const brokenPlateXml = `<doc><page width="612" height="792">
      ${mkLine(350, 120, 410, 127.2, 'PLATE 1')}
      ${mkLine(350, 134, 540, 144.6, 'Eyewitness 1865 lithograph of the historic')}
      ${mkLine(350, 148, 540, 158.6, 'warehouses (Buildings No. 1')}
      ${mkLine(350, 166, 540, 174.4, 'Through No. 4) in Riverbend, Virginia.')}
      ${mkLine(350, 182, 510, 189.9, 'Alder Family Collection')}
    </page></doc>`;

    const plateProbes = [
      {
        physPage: 1,
        bodyPage: 1,
        xPt: 72,
        yPt: 72,
        val: { kind: 'page-section', section: 'plates', id: 'sec-plates' },
      },
    ];

    const brokenSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: brokenPlateXml,
      layoutProbes: plateProbes,
      trimPreset: 'quarto-8.5x11',
    });
    const unbalanced = brokenSc.violations.filter(
      (v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION' && v.measured['pattern'] === 'unbalanced-plate-parens'
    );
    expect(unbalanced).toHaveLength(2);
    expect(unbalanced.map((v) => v.measured['matchedText'])).toEqual(['(', ')']);

    const balancedPlateXml = `<doc><page width="612" height="792">
      ${mkLine(350, 120, 410, 127.2, 'PLATE 1')}
      ${mkLine(350, 134, 540, 144.6, 'Eyewitness 1865 lithograph (Buildings No. 1')}
      ${mkLine(350, 148, 540, 158.6, 'through No. 4) in Riverbend, Virginia')}
      ${mkLine(350, 166, 540, 174.4, 'Drawn by Thomas Mercer in May 1865.')}
    </page></doc>`;

    const cleanSc = analyzeRenderedPdfLayout({
      bboxLayoutXml: balancedPlateXml,
      layoutProbes: plateProbes,
      trimPreset: 'quarto-8.5x11',
    });
    const cleanUnbalanced = cleanSc.violations.filter(
      (v) => v.code === 'BROKEN_CROSS_REF_PUNCTUATION' && v.measured['pattern'] === 'unbalanced-plate-parens'
    );
    expect(cleanUnbalanced).toHaveLength(0);
  });

  it.skipIf(!HAS_REAL_LAYOUT_TOOLCHAIN)(
    'verifies zero MARGIN_BLEED and BBOX_OVERLAP violations on copyright and colophon pages with digitalArchive QR across portrait and landscape trims',
    async () => {
      const fixture = buildSyntheticArchetypeFixture();
      const siteConfig: KinloomSiteConfig = {
        ...fixture.siteConfig,
        site: {
          ...fixture.siteConfig.site,
          canonicalUrl: 'https://archive.example.com/alder-chronicle',
        },
      };
      const ir = await compileBookIr({
        bundle: fixture.bundle,
        siteConfig,
        options: {
          edition: 'public',
          generatedAtIso: GENERATED_AT_ISO,
        },
      });
      expect(ir.digitalArchive?.url).toBe('https://archive.example.com/alder-chronicle');

      const trimsToCheck: readonly BookTrimPresetId[] = [
        'quarto-8.5x11',
        'trade-6x9',
        'us-letter-landscape',
        'small-9x7-landscape',
        'photo-10x8-landscape',
        'a4-landscape',
      ];
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-qr-lint-'));
      try {
        for (const trimPreset of trimsToCheck) {
          const vol = ir.volumes[0]!;
          const typSrc = emitTypstVolumeFromIr(ir, vol, { trimPreset });
          const typPath = path.join(tmpDir, `book-${trimPreset}.typ`);
          const pdfPath = path.join(tmpDir, `book-${trimPreset}.pdf`);
          fs.writeFileSync(typPath, typSrc, 'utf8');

          runTypstBoundedSync(TYPST_BIN!, [
            'compile',
            '--root',
            tmpDir,
            '--input',
            'kinloom-stub-images=true',
            typPath,
            pdfPath,
          ]);
          const probesRaw = queryTypstReport(
            TYPST_BIN!,
            typPath,
            tmpDir,
            'query(<kinloom-layout-report>).first().value',
            '<kinloom-layout-report>'
          );
          const bboxXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
            encoding: 'utf8',
            maxBuffer: 25 * 1024 * 1024,
          });
          const sc = analyzeRenderedPdfLayout({
            bboxLayoutXml: bboxXml,
            layoutProbes: probesRaw,
            trimPreset,
          });

          const copyrightPage = sc.pages.find((p) => p.role === 'copyright');
          const colophonPage = sc.pages.find((p) => p.role === 'colophon');
          expect(copyrightPage, `copyright page should be detected for ${trimPreset}`).toBeDefined();
          expect(colophonPage, `colophon page should be detected for ${trimPreset}`).toBeDefined();

          const relevantViolations = sc.violations.filter(
            (v) =>
              (v.code === 'MARGIN_BLEED' || v.code === 'BBOX_OVERLAP') &&
              (v.physicalPage === copyrightPage?.physicalPage ||
                v.physicalPage === colophonPage?.physicalPage)
          );
          expect(
            relevantViolations,
            `Unexpected MARGIN_BLEED/BBOX_OVERLAP on copyright/colophon for ${trimPreset}: ${JSON.stringify(relevantViolations)}`
          ).toEqual([]);
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    180_000
  );
});
