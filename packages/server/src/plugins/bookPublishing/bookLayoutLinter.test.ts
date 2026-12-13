import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ArchiveBundle,
  type ArchiveEvent,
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
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseImageBytesDimensions } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { computeTrimLiveTextArea, normalizeBookPageCount } from './geometry.js';
import {
  analyzeRenderedPdfLayout,
  computeTightenedOpenerBudgetScales,
  extractSpilledOpenerPersonIds,
  formatLayoutScorecardMarkdown,
  type LayoutScorecard,
  parsePdftotextBboxLayout,
  parseTypstLayoutProbes,
} from './layoutLinter.js';
import { inspectPdfPrepress } from './pdfEngine.js';
import { BOOK_TRIM_PRESET_IDS, type BookTrimPresetId } from './types.js';
import { emitTypstVolumeFromIr, parseTypstPageMapEntries } from './typstEmitter.js';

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
  label: string
): unknown {
  try {
    const out = execFileSync(typstBin, ['eval', expr, '--in', typPath, '--root', rootDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return JSON.parse(out);
  } catch {
    const out = execFileSync(
      typstBin,
      ['query', typPath, label, '--field', 'value', '--one', '--root', rootDir],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 32 * 1024 * 1024,
      }
    );
    return JSON.parse(out);
  }
}

function compileAndLintTypstVolume(params: {
  readonly typSource: string;
  readonly trimPreset: BookTrimPresetId;
  readonly expectedVolume?: BookIrVolume | undefined;
  readonly mediaSourceDir?: string | undefined;
  readonly extraFiles?: Readonly<Record<string, Uint8Array>> | undefined;
}): LayoutScorecard {
  if (!TYPST_BIN) {
    throw new Error('Typst binary is required to run rendered-PDF layout linting.');
  }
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
    execFileSync(TYPST_BIN, ['compile', '--root', tmpDir, typPath, pdfPath], {
      stdio: 'pipe',
      maxBuffer: 32 * 1024 * 1024,
    });
    const layoutProbes = queryTypstReport(
      TYPST_BIN,
      typPath,
      tmpDir,
      'query(<kinloom-layout-report>).first().value',
      '<kinloom-layout-report>'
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
    | 'sylvia-4x350'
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
  } else if (cfg.style === 'sylvia-4x350') {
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
});

describe.skipIf(!HAS_REAL_LAYOUT_TOOLCHAIN)(
  'Rendered-PDF Property-Based & Differential Layout Invariants (Typst 0.15.1 + Poppler)',
  () => {
    it('enforces zero opener spill, >=78% intermediate fill, and 100% text conservation across adversarial archetypes and ALL 6 trim presets', async () => {
      const archetypes: readonly AdversarialScenarioConfig[] = [
        {
          seed: 101,
          style: 'sylvia-4x350',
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
        // Run primary Sylvia-pattern + wall-of-text across EVERY trim preset, and micro/footnote-storm on portrait + narrow + landscape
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
            sc.violations,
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
          sc.violations,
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
          'sylvia-4x350',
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
        fc.asyncProperty(arbConfig, async ({ trimPreset, ...cfg }) => {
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
            sc.violations,
            `Seed ${cfg.seed} (${trimPreset} / ${cfg.style}) failed:\n${formatLayoutScorecardMarkdown(sc)}`
          ).toEqual([]);
        }),
        { numRuns: 8, seed: 20261213, endOnFailure: true }
      );
    }, 180_000);

    it('passes differential monotonicity, Pass-1 vs Pass-2 page convergence, and full layout lint on the real Abraham Lincoln Demo archive', async () => {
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
        const typ1 = emitTypstVolumeFromIr(ir, vol, {
          trimPreset,
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          resolveMediaPath: resolveDemoMediaPath,
        });
        const sc1 = compileAndLintTypstVolume({
          typSource: typ1,
          trimPreset,
          expectedVolume: vol,
          mediaSourceDir: path.join(DEMO_PUBLIC_DIR, 'media'),
        });

        expect(
          sc1.violations,
          `Demo archive (${trimPreset}) failed layout lint:\n${formatLayoutScorecardMarkdown(sc1, `Demo ${trimPreset}`)}`
        ).toEqual([]);
        expect(sc1.textConservationOk).toBe(true);

        resultsByTrim.push({
          trimPreset,
          areaSqIn: computeTrimLiveTextArea(trimPreset).liveAreaSqIn,
          scorecard: sc1,
        });
      }

      // Differential monotonicity: smallest printable area (trade-6x9) should never have fewer pages than largest (quarto / landscape)
      const tradePages = resultsByTrim.find((r) => r.trimPreset === 'trade-6x9')?.scorecard.totalPages ?? 0;
      const quartoPages =
        resultsByTrim.find((r) => r.trimPreset === 'quarto-8.5x11')?.scorecard.totalPages ?? 0;
      expect(tradePages).toBeGreaterThanOrEqual(quartoPages);

      // Pass 1 vs Pass 2 convergence check on quarto-8.5x11
      if (TYPST_BIN) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-diff-p1p2-'));
        try {
          fs.symlinkSync(path.join(DEMO_PUBLIC_DIR, 'media'), path.join(tmpDir, 'media'));
          const p1Typ = path.join(tmpDir, 'p1.typ');
          const p1Pdf = path.join(tmpDir, 'p1.pdf');
          fs.writeFileSync(
            p1Typ,
            emitTypstVolumeFromIr(ir, vol, {
              trimPreset: 'quarto-8.5x11',
              resolveMediaPath: resolveDemoMediaPath,
            }),
            'utf8'
          );
          execFileSync(TYPST_BIN, ['compile', '--root', tmpDir, p1Typ, p1Pdf], { stdio: 'pipe' });
          const rawP1Pages = inspectPdfPrepress(new Uint8Array(fs.readFileSync(p1Pdf))).pageCount;
          const norm = normalizeBookPageCount(rawP1Pages);
          const rawMap1 = queryTypstReport(
            TYPST_BIN,
            p1Typ,
            tmpDir,
            'query(<kinloom-page-map>).first().value',
            '<kinloom-page-map>'
          );
          const map1 = parseTypstPageMapEntries(rawMap1);

          const p2Typ = path.join(tmpDir, 'p2.typ');
          const p2Pdf = path.join(tmpDir, 'p2.pdf');
          fs.writeFileSync(
            p2Typ,
            emitTypstVolumeFromIr(ir, vol, {
              trimPreset: 'quarto-8.5x11',
              actualPageCount: norm.finalPages,
              resolveMediaPath: resolveDemoMediaPath,
              resolvedChartFolios: map1.chartFolios,
              resolvedPersonPages: map1.personPages,
              padLedgerPages: norm.ledgerPages,
              padEvenVerso: norm.versoPad,
            }),
            'utf8'
          );
          execFileSync(TYPST_BIN, ['compile', '--root', tmpDir, p2Typ, p2Pdf], { stdio: 'pipe' });
          const rawMap2 = queryTypstReport(
            TYPST_BIN,
            p2Typ,
            tmpDir,
            'query(<kinloom-page-map>).first().value',
            '<kinloom-page-map>'
          );
          const map2 = parseTypstPageMapEntries(rawMap2);

          // Exact Pass 1 -> Pass 2 person page convergence
          expect(map2.personPages).toEqual(map1.personPages);
          expect(map2.chartFolios).toEqual(map1.chartFolios);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    }, 180_000);
  }
);
