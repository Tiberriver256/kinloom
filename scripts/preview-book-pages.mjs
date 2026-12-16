#!/usr/bin/env node
/**
 * Book Preview & Layout Linter Workbench Rig (`npm run book:preview`).
 *
 * Compiles a 100% synthetic multi-volume (Volume I of III) archival stress fixture
 * covering title-page descenders, Quick Finder/TOC, #F-3 underfill/Col-1-orphan dossier,
 * full-opener #F-4 continuation, 11-child portrait rail, living family unit spread,
 * inline deceased partner, archival exhibits, and back matter across Portrait & Landscape.
 *
 * Usage:
 *   npm run book:preview -- --check
 *   npm run book:preview -- --out .book-preview --serve --port 4181
 *   npm run book:preview -- --check --json
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { runTypstSync } from '../packages/cli/dist/plugins/typstRunner.js';
import { compileArchive, parseKinloomConfig, RawPersonSchema } from '../packages/core/dist/index.js';
import {
  analyzeRenderedPdfLayout,
  BOOK_TRIM_PRESETS,
  compileBookIr,
  computeContinuationTailAdjustments,
  computeTightenedOpenerBudgetScales,
  emitEpubFromBookIr,
  emitTypstCoverFromIr,
  emitTypstVolumeFromIr,
  extractSpilledOpenerColumns,
  normalizeBookPageCount,
  parseImageBytesDimensions,
  parseTypstPageMapEntries,
} from '../packages/server/dist/index.js';
import { renderBookWorkbenchHtml } from './book-preview-workbench.mjs';
import { checkEpubFragmentation } from './check-epub-fragmentation.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, '.book-preview');
const DEFAULT_PORT = 4181;
const MAX_CONTACT_SHEET_BYTES = 58 * 1024;
const GENERATED_AT_ISO = '2026-12-15T00:00:00.000Z';

function escapeXmlSimple(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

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
  throw new Error('Typst CLI not found. Install Typst 0.15.1 in ~/.local/bin/typst or pass --typst-bin.');
}

async function buildSyntheticPortraitJpeg(bgTop, bgBottom, coat) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="450" viewBox="0 0 360 450">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bgTop}"/>
        <stop offset="100%" stop-color="${bgBottom}"/>
      </linearGradient>
    </defs>
    <rect width="360" height="450" fill="url(#bg)"/>
    <ellipse cx="180" cy="435" rx="140" ry="150" fill="${coat}"/>
    <path d="M144 272 L180 330 L216 272 Z" fill="#efe6d6"/>
    <ellipse cx="180" cy="180" rx="56" ry="70" fill="#d8bf9f"/>
    <path d="M124 168 C126 112 234 112 236 168 C222 138 138 138 124 168 Z" fill="#3a2f26"/>
    <rect x="14" y="14" width="332" height="422" fill="none" stroke="#c8a97e" stroke-opacity="0.45" stroke-width="2"/>
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 80, progressive: false }).toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function buildSyntheticDeedScanJpeg(headline = 'WAYNE COUNTY LAND PATENT · 1854') {
  const lines = Array.from(
    { length: 14 },
    (_, i) =>
      `<line x1="56" y1="${110 + i * 24}" x2="${i % 3 === 2 ? 410 : 544}" y2="${110 + i * 24}" stroke="#4b3f31" stroke-opacity="0.55" stroke-width="2"/>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="440" viewBox="0 0 600 440">
    <rect width="600" height="440" fill="#efe5d1"/>
    <rect x="20" y="20" width="560" height="400" fill="none" stroke="#8a6b3e" stroke-width="2"/>
    <text x="300" y="68" text-anchor="middle" font-family="DejaVu Serif, serif" font-size="20" fill="#2c241d">${escapeXmlSimple(headline)}</text>
    ${lines}
    <circle cx="496" cy="368" r="28" fill="#9c4221" fill-opacity="0.25" stroke="#9c4221" stroke-width="2"/>
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 80, progressive: false }).toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function makeParagraph(lead, sentences) {
  const parts = [lead];
  for (let i = 1; i <= sentences; i += 1) {
    parts.push(
      `County probate dockets and township tax rolls from District ${i} document steady parcel stewardship, annual grain harvests, and recorded quitclaim deeds filed at the courthouse during the autumn term of 18${60 + (i % 35)}.`
    );
  }
  return parts.join(' ');
}

function buildSyntheticStressBundle() {
  const siteConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'A Documented Genealogy and Archival Chronicle of the Alder and Mercer Families',
      canonicalUrl: 'https://archive.example.com',
      footerCredit: 'Built with Kinloom',
    },
    branches: [{ id: 'alder', label: 'Alder' }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });

  const elevenChildren = Array.from({ length: 11 }, (_, idx) => {
    const num = idx + 1;
    const given = [
      'Arthur',
      'Eleanor',
      'Samuel',
      'Martha',
      'Henry',
      'Florence',
      'George',
      'Beatrice',
      'Walter',
      'Alice',
      'Edward',
    ][idx];
    const birthYear = 1853 + idx * 2;
    return {
      id: `per_child_${num}`,
      slug: `child-${num}-alder`,
      full_name: `${given} Alder`,
      given_name: given,
      surname: 'Alder',
      alt_names: [],
      sex: idx % 2 === 0 ? 'M' : 'F',
      birth_edtf: String(birthYear),
      death_edtf: String(birthYear + 68),
      is_living: false,
      branch_ids: ['alder'],
      primary_place_id: 'pl_wayne',
    };
  });

  const rawPeople = [
    {
      id: 'per_thomas_alder',
      slug: 'thomas-alder',
      full_name: 'Thomas Alder',
      given_name: 'Thomas',
      surname: 'Alder',
      sex: 'M',
      birth_edtf: '1826',
      death_edtf: '1902',
      is_living: false,
      branch: 'alder',
      lineage_group: 'direct',
    },
    {
      id: 'per_hannah_reed',
      slug: 'hannah-reed',
      full_name: 'Hannah Reed Alder',
      given_name: 'Hannah',
      surname: 'Alder',
      alt_names: ['Hannah Reed'],
      sex: 'F',
      birth_edtf: '1830',
      death_edtf: '1908',
      is_living: false,
      branch: 'alder',
      lineage_group: 'direct',
    },
    {
      id: 'per_william_mercer',
      slug: 'william-mercer',
      full_name: 'William Mercer',
      given_name: 'William',
      surname: 'Mercer',
      sex: 'M',
      birth_edtf: '1828',
      death_edtf: '1906',
      is_living: false,
      branch: 'alder',
      lineage_group: 'direct',
    },
    {
      id: 'per_clara_mercer',
      slug: 'clara-mercer',
      full_name: 'Clara Vance Mercer',
      given_name: 'Clara',
      surname: 'Mercer',
      alt_names: ['Clara Vance'],
      sex: 'F',
      birth_edtf: '1831',
      death_edtf: '1906',
      is_living: false,
      branch: 'alder',
      lineage_group: 'direct',
    },
    ...elevenChildren.map((ch) => ({
      id: ch.id,
      slug: ch.slug,
      full_name: ch.full_name,
      given_name: ch.given_name,
      surname: ch.surname,
      sex: ch.sex,
      birth_edtf: ch.birth_edtf,
      death_edtf: ch.death_edtf,
      is_living: false,
      branch: 'alder',
      lineage_group: 'direct',
    })),
    {
      id: 'per_jordan_mercer',
      slug: 'jordan-mercer',
      full_name: 'Jordan Mercer',
      given_name: 'Jordan',
      surname: 'Mercer',
      sex: 'M',
      birth_edtf: '1966',
      is_living: true,
      branch: 'alder',
      lineage_group: 'direct',
    },
    {
      id: 'per_riley_mercer',
      slug: 'riley-mercer',
      full_name: 'Riley Mercer',
      given_name: 'Riley',
      surname: 'Mercer',
      sex: 'F',
      birth_edtf: '1968',
      is_living: true,
      branch: 'alder',
      lineage_group: 'direct',
    },
    {
      id: 'per_casey_mercer',
      slug: 'casey-mercer',
      full_name: 'Casey Mercer',
      given_name: 'Casey',
      surname: 'Mercer',
      sex: 'U',
      birth_edtf: '1994',
      is_living: true,
      branch: 'alder',
      lineage_group: 'direct',
    },
  ];
  const people = rawPeople.map((p) => RawPersonSchema.parse(p));

  const places = [
    {
      id: 'pl_wayne',
      slug: 'wayne-county-ohio',
      name: 'Pleasant Township',
      full_name: 'Pleasant Township, Wayne County, Ohio',
      place_type: 'town',
      parent_id: null,
      lat: 40.829,
      lng: -81.936,
    },
    {
      id: 'pl_lansing',
      slug: 'lansing-michigan',
      name: 'Lansing',
      full_name: 'Lansing, Ingham County, Michigan',
      place_type: 'town',
      parent_id: null,
      lat: 42.7325,
      lng: -84.5555,
    },
  ];

  const sources = [
    {
      id: 'src_birth_reg',
      citation: 'Wayne County Probate Court, Birth Register, Vol. A, p. 14.',
      source_type: 'original',
      author: 'Wayne County Clerk',
    },
    {
      id: 'src_marriage_led',
      citation: 'Wayne County Clerk of Courts, Marriage Ledger 1851, p. 88.',
      source_type: 'original',
      author: 'Wayne County Clerk',
    },
    {
      id: 'src_census_1860',
      citation: '1860 U.S. Census, Wayne County, Ohio, Pleasant Township, p. 214.',
      source_type: 'derivative',
      author: 'U.S. Census Bureau',
      url: 'https://archive.example.com/collections/wayne-county-ohio-1860-federal-population-agricultural-schedule/reel-00412/sheet-214a',
    },
    {
      id: 'src_probate_1906',
      citation: 'Wayne County Probate Docket 412 (1906), final settlement file.',
      source_type: 'original',
      author: 'Wayne County Probate Court',
    },
  ];

  const mkEvent = (
    id,
    title,
    category,
    year,
    edtf,
    displayDate,
    placeId,
    participants,
    sourceId,
    confidence = 'high'
  ) => ({
    id,
    title,
    scope: participants.length > 1 ? 'family' : 'personal',
    event_kind: 'point_event',
    category,
    edtf_date: edtf,
    display_date: displayDate,
    year,
    time_min: year * 10000 + 101,
    time_max: year * 10000 + 1231,
    place_id: placeId,
    summary: title,
    participants,
    sources: [{ source_id: sourceId, confidence }],
  });

  const events = [
    mkEvent(
      'ev_thomas_birth',
      'Birth of Thomas Alder',
      'birth',
      1826,
      '1826',
      '1826',
      'pl_wayne',
      [{ person_id: 'per_thomas_alder', role: 'principal' }],
      'src_birth_reg'
    ),
    mkEvent(
      'ev_thomas_marriage',
      'Marriage of Thomas Alder and Hannah Reed',
      'marriage',
      1850,
      '1850-05-12',
      '12 May 1850',
      'pl_wayne',
      [
        { person_id: 'per_thomas_alder', role: 'spouse' },
        { person_id: 'per_hannah_reed', role: 'spouse' },
      ],
      'src_marriage_led'
    ),
    mkEvent(
      'ev_thomas_census',
      'Federal agricultural schedule with homestead acreage',
      'census',
      1860,
      '1860',
      '1860',
      'pl_wayne',
      [{ person_id: 'per_thomas_alder', role: 'principal' }],
      'src_census_1860'
    ),
    mkEvent(
      'ev_thomas_death',
      'Death and probate of Thomas Alder',
      'death',
      1902,
      '1902',
      '1902',
      'pl_wayne',
      [{ person_id: 'per_thomas_alder', role: 'principal' }],
      'src_probate_1906'
    ),
    mkEvent(
      'ev_hannah_birth',
      'Birth of Hannah Reed',
      'birth',
      1830,
      '1830',
      '1830',
      'pl_wayne',
      [{ person_id: 'per_hannah_reed', role: 'principal' }],
      'src_birth_reg'
    ),
    mkEvent(
      'ev_hannah_death',
      'Death of Hannah Reed Alder',
      'death',
      1908,
      '1908',
      '1908',
      'pl_wayne',
      [{ person_id: 'per_hannah_reed', role: 'principal' }],
      'src_probate_1906'
    ),
    mkEvent(
      'ev_wm_birth',
      'Birth in Pleasant Township',
      'birth',
      1828,
      '1828',
      '1828',
      'pl_wayne',
      [{ person_id: 'per_william_mercer', role: 'principal' }],
      'src_birth_reg'
    ),
    mkEvent(
      'ev_wm_marriage',
      'Marriage to Clara Vance',
      'marriage',
      1851,
      '1851-10-14',
      '14 Oct 1851',
      'pl_wayne',
      [
        { person_id: 'per_william_mercer', role: 'spouse' },
        { person_id: 'per_clara_mercer', role: 'spouse' },
      ],
      'src_marriage_led'
    ),
    mkEvent(
      'ev_wm_census_1860',
      'Federal census household enumerated',
      'census',
      1860,
      '1860',
      '1860',
      'pl_wayne',
      [{ person_id: 'per_william_mercer', role: 'principal' }],
      'src_census_1860'
    ),
    mkEvent(
      'ev_wm_census_1870',
      'Federal census agricultural schedule',
      'census',
      1870,
      '1870',
      '1870',
      'pl_wayne',
      [{ person_id: 'per_william_mercer', role: 'principal' }],
      'src_census_1860'
    ),
    mkEvent(
      'ev_wm_tax_1880',
      'Township tax duplicate and deed filing',
      'residence',
      1880,
      '1880',
      '1880',
      'pl_wayne',
      [{ person_id: 'per_william_mercer', role: 'principal' }],
      'src_probate_1906',
      'medium'
    ),
    ...Array.from({ length: 8 }, (_, idx) => {
      const yr = 1882 + idx * 3;
      return mkEvent(
        `ev_wm_docket_${yr}`,
        `Township road assessment and parcel ledger audit (${yr} autumn term)`,
        'residence',
        yr,
        String(yr),
        String(yr),
        idx % 2 === 0 ? 'pl_wayne' : 'pl_lansing',
        [{ person_id: 'per_william_mercer', role: 'principal' }],
        'src_probate_1906',
        idx % 3 === 0 ? 'medium' : 'high'
      );
    }),
    mkEvent(
      'ev_wm_death',
      'Estate probate and burial register',
      'death',
      1906,
      '1906',
      '1906',
      'pl_wayne',
      [{ person_id: 'per_william_mercer', role: 'principal' }],
      'src_probate_1906'
    ),
    mkEvent(
      'ev_clara_birth',
      'Birth of Clara Vance',
      'birth',
      1831,
      '1831',
      '1831',
      'pl_wayne',
      [{ person_id: 'per_clara_mercer', role: 'principal' }],
      'src_birth_reg'
    ),
    mkEvent(
      'ev_clara_death',
      'Estate probate recorded in Wayne County',
      'death',
      1906,
      '1906',
      '1906',
      'pl_wayne',
      [{ person_id: 'per_clara_mercer', role: 'principal' }],
      'src_probate_1906'
    ),
  ];

  const kinship = [
    { from: 'per_thomas_alder', to: 'per_hannah_reed', relation: 'spouse' },
    ...elevenChildren.flatMap((ch) => [
      { from: 'per_thomas_alder', to: ch.id, relation: 'parent' },
      { from: 'per_hannah_reed', to: ch.id, relation: 'parent' },
    ]),
    { from: 'per_william_mercer', to: 'per_clara_mercer', relation: 'spouse' },
    { from: 'per_william_mercer', to: 'per_jordan_mercer', relation: 'parent' },
    { from: 'per_clara_mercer', to: 'per_jordan_mercer', relation: 'parent' },
    { from: 'per_jordan_mercer', to: 'per_riley_mercer', relation: 'spouse' },
    { from: 'per_jordan_mercer', to: 'per_casey_mercer', relation: 'parent' },
    { from: 'per_riley_mercer', to: 'per_casey_mercer', relation: 'parent' },
  ];

  const media = [
    {
      id: 'med_thomas_portrait',
      file: '/media/thomas-portrait.jpg',
      kind: 'portrait',
      caption: 'Cabinet portrait of Thomas Alder, c. 1882',
      provenance: 'Alder Family Collection',
      person_id: 'per_thomas_alder',
      person_ids: ['per_thomas_alder'],
      place_id: 'pl_wayne',
    },
    {
      id: 'med_deed_scan',
      file: '/media/wayne-deed-1854.jpg',
      kind: 'document_scan',
      caption: 'Recorded quitclaim patent for the northwest quarter-section in Pleasant Township, 1854',
      provenance: 'Wayne County Recorder Office, Deed Book 14',
      person_ids: ['per_thomas_alder'],
      source_id: 'src_census_1860',
      place_id: 'pl_wayne',
    },
    {
      id: 'med_probate_scan',
      file: '/media/wayne-probate-1902.jpg',
      kind: 'document_scan',
      caption: 'Final probate docket and land partition ledger for the Alder homestead, 1902',
      provenance: 'Wayne County Probate Court, Docket 412',
      person_ids: ['per_thomas_alder'],
      source_id: 'src_probate_1906',
      place_id: 'pl_wayne',
    },
  ];

  const mercerF3Body = [
    'William Mercer was born in 1828 in Pleasant Township, Wayne County, Ohio, where his parents cleared timberland along the creek valley and established a modest farmstead near the county road.',
    'Following his marriage in 1851 to Clara Vance, the household expanded across two adjoining forty-acre parcels recorded on the township plat map and verified in decennial federal census schedules.',
    '## Agricultural Tenure and Township Service in Wayne County (1852–1879)',
    makeParagraph(
      'Across three decades in Pleasant Township, William Mercer maintained continuous title to the northwest quarter-section and served several terms as road supervisor and school district clerk.',
      8
    ),
    '## Widowhood in Pleasant Township and the Michigan Migration Link (1880–1906)',
    makeParagraph(
      'During the final quarter-century of the household record, estate settlements, rural mail route directories, and county court ledgers traced the gradual westward relocation of adult children toward southern Michigan.',
      9
    ),
  ].join('\n\n');

  const claraF4Body = [
    'Clara Vance Mercer was born in 1831 in Wayne County, Ohio, and brought careful ledger-keeping habits to the Mercer homestead following her October 1851 marriage.',
    'Township school records and church roll books document her continuous residence in Pleasant Township for more than five decades.',
    '## Homestead Ledger Stewardship in Wayne County (1852–1879)',
    makeParagraph(
      'Clara Vance Mercer managed the homestead accounts and township correspondence after 1851, maintaining careful ledger entries across thirty harvests.',
      14
    ),
    '## Widowhood in Pleasant Township and the Michigan Migration Link (1880–1906)',
    makeParagraph(
      'During the final quarter-century of the household record, estate settlements, rural mail route directories, and county court ledgers traced the gradual westward relocation of adult children toward southern Michigan.',
      9
    ),
  ].join('\n\n');

  const thomasBody = [
    'Thomas Alder settled in Pleasant Township in 1849, clearing timber along the upper creek bottom before filing his 1854 county land patent.[^src_census_1860]',
    'Together with his wife Hannah Reed Alder, he raised eleven children whose births span twenty-two years in the county parish ledger.',
    '## Homestead Expansion and Probate Record (1854–1902)',
    `${makeParagraph(
      'Over four decades of township farming, Thomas Alder expanded his grain acreage and deeded adjoining lots to several married sons.',
      7
    )}[^src_probate_1906]`,
  ].join('\n\n');

  const narratives = [
    {
      id: 'nar_thomas',
      slug: 'thomas-alder-bio',
      kind: 'biography',
      subject_person_id: 'per_thomas_alder',
      title: 'Thomas Alder Biography',
      body_md: thomasBody,
      person_ids: ['per_thomas_alder'],
      place_ids: ['pl_wayne'],
      event_ids: ['ev_thomas_birth', 'ev_thomas_marriage', 'ev_thomas_census', 'ev_thomas_death'],
      source_ids: ['src_birth_reg', 'src_census_1860', 'src_probate_1906'],
    },
    {
      id: 'nar_william',
      slug: 'william-mercer-bio',
      kind: 'biography',
      subject_person_id: 'per_william_mercer',
      title: 'William Mercer Biography',
      body_md: mercerF3Body,
      person_ids: ['per_william_mercer'],
      place_ids: ['pl_wayne', 'pl_lansing'],
      event_ids: [
        'ev_wm_birth',
        'ev_wm_marriage',
        'ev_wm_census_1860',
        'ev_wm_census_1870',
        'ev_wm_tax_1880',
        ...Array.from({ length: 8 }, (_, idx) => `ev_wm_docket_${1882 + idx * 3}`),
        'ev_wm_death',
      ],
      source_ids: ['src_birth_reg', 'src_marriage_led', 'src_census_1860', 'src_probate_1906'],
    },
    {
      id: 'nar_clara',
      slug: 'clara-mercer-bio',
      kind: 'biography',
      subject_person_id: 'per_clara_mercer',
      title: 'Clara Vance Mercer Biography',
      body_md: claraF4Body,
      person_ids: ['per_clara_mercer'],
      place_ids: ['pl_wayne', 'pl_lansing'],
      event_ids: ['ev_clara_birth', 'ev_wm_marriage', 'ev_clara_death'],
      source_ids: ['src_marriage_led', 'src_census_1860', 'src_probate_1906'],
    },
  ];

  const compiled = compileArchive({
    people,
    events,
    places,
    sources,
    kinship,
    media,
    narratives,
    siteConfig,
    mode: 'private',
    generatedAt: GENERATED_AT_ISO,
    referenceYear: 2026,
    maxRevisionId: 1,
  });

  return { bundle: compiled.bundle, siteConfig };
}

function queryTypstIntrospection(typstBin, typPath, rootDir) {
  const extraArgs = ['--root', rootDir];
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
    const rawLayout = JSON.parse(
      runTypstSync(typstBin, [
        'query',
        typPath,
        '<kinloom-layout-report>',
        '--field',
        'value',
        '--one',
        ...extraArgs,
      ])
    );
    const maxPhys = Array.isArray(rawLayout)
      ? rawLayout.reduce(
          (acc, el) => (typeof el?.physPage === 'number' ? Math.max(acc, el.physPage) : acc),
          0
        )
      : 0;
    return {
      chartFolios: {},
      personPages: {},
      layoutReport: rawLayout,
      totalPages: maxPhys,
    };
  }
}

async function composeBookContactSheet(tiles, sheetPath, cols = 3) {
  const tileW = 280;
  const tileH = 340;
  const headerH = 26;
  const pad = 12;
  const gap = 10;
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const canvasW = pad * 2 + cols * tileW + (cols - 1) * gap;
  const canvasH = pad * 2 + rows * (tileH + headerH) + (rows - 1) * gap;

  const labelParts = [];
  const composites = [];

  for (let i = 0; i < tiles.length; i += 1) {
    const tile = tiles[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + gap);
    const y = pad + row * (tileH + headerH + gap);
    const statusColor = tile.hasError ? '#991b1b' : '#166534';
    const badge = tile.hasError ? `FAIL (${tile.errorCount})` : 'PASS';
    const labelText = `${tile.label} | ${badge}`;

    labelParts.push(
      `<rect x="${x}" y="${y}" width="${tileW}" height="${headerH}" fill="#ede6d6"/>`,
      `<text x="${x + 7}" y="${y + 17}" fill="${statusColor}" font-family="DejaVu Sans, sans-serif" font-size="11" font-weight="700">${escapeXmlSimple(labelText.slice(0, 40))}</text>`,
      `<rect x="${x - 1}" y="${y + headerH - 1}" width="${tileW + 2}" height="${tileH + 2}" fill="none" stroke="${tile.hasError ? '#b91c1c' : '#c7bcaa'}" stroke-width="1"/>`
    );

    const resized = await sharp(tile.imagePath)
      .resize(tileW, tileH, { fit: 'contain', background: { r: 245, g: 239, b: 226, alpha: 1 } })
      .png()
      .toBuffer();

    composites.push({
      input: resized,
      left: x,
      top: y + headerH,
    });
  }

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    <rect width="${canvasW}" height="${canvasH}" fill="#f5efe2"/>
    ${labelParts.join('\n    ')}
  </svg>`;

  const basePng = await sharp(Buffer.from(bgSvg)).composite(composites).png().toBuffer();

  let bestJpeg = null;
  const scales = [1.0, 0.85, 0.72, 0.6];
  const qualities = [70, 60, 52, 44, 36];

  outer: for (const scale of scales) {
    const targetW = Math.round(canvasW * scale);
    for (const quality of qualities) {
      const candidate = await sharp(basePng)
        .resize({ width: targetW })
        .jpeg({ quality, progressive: false, chromaSubsampling: '4:2:0' })
        .toBuffer();
      bestJpeg = candidate;
      if (candidate.byteLength <= MAX_CONTACT_SHEET_BYTES) {
        break outer;
      }
    }
  }

  fs.writeFileSync(sheetPath, bestJpeg);
  return {
    name: path.basename(sheetPath),
    path: sheetPath,
    bytes: bestJpeg.byteLength,
  };
}

function rasterizePdfPage(pdfPath, pageNum, outPrefix, dpi = 115) {
  execFileSync(
    'pdftoppm',
    [
      '-jpeg',
      '-jpegopt',
      'quality=72,progressive=n',
      '-r',
      String(dpi),
      '-f',
      String(pageNum),
      '-l',
      String(pageNum),
      pdfPath,
      outPrefix,
    ],
    { stdio: 'ignore' }
  );
  const dir = path.dirname(outPrefix);
  const base = path.basename(outPrefix);
  const file = fs.readdirSync(dir).find((f) => f.startsWith(`${base}-`) && f.endsWith('.jpg'));
  if (!file) {
    throw new Error(`pdftoppm failed to emit JPEG for page ${pageNum} of ${pdfPath}`);
  }
  return path.join(dir, file);
}

async function buildEditionPreview({
  typstBin,
  ir,
  volume,
  trimPreset,
  label,
  outDir,
  editionKey,
  resolveMediaPath,
  imageDimensionsByFile,
}) {
  const edDir = path.join(outDir, editionKey);
  const pagesDir = path.join(edDir, 'pages');
  fs.mkdirSync(pagesDir, { recursive: true });

  const typPath = path.join(edDir, 'book.typ');
  const pdfPath = path.join(edDir, 'book.pdf');
  const coverTypPath = path.join(edDir, 'cover.typ');
  const coverPdfPath = path.join(edDir, 'cover.pdf');

  // Pass 1 -> Pass 2 self-healing + continuation balancing (mirrors production pipeline)
  const pass1Src = emitTypstVolumeFromIr(ir, volume, {
    trimPreset,
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    resolveMediaPath,
    imageDimensionsByFile,
  });
  fs.writeFileSync(typPath, pass1Src, 'utf8');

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
    const healedSrc = emitTypstVolumeFromIr(ir, volume, {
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

  const tailAdj = computeContinuationTailAdjustments(introspected.layoutReport, trimPreset, inspectedPages);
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
    const balancedSrc = emitTypstVolumeFromIr(ir, volume, {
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
  const pass2Src = emitTypstVolumeFromIr(ir, volume, {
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
  runTypstSync(typstBin, ['compile', '--root', outDir, typPath, pdfPath]);

  const finalProbes = queryTypstIntrospection(typstBin, typPath, outDir).layoutReport;
  const bboxLayoutXml = execFileSync('pdftotext', ['-bbox-layout', pdfPath, '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });

  const scorecard = analyzeRenderedPdfLayout({
    bboxLayoutXml,
    layoutProbes: finalProbes,
    trimPreset,
    expectedVolume: volume,
    expectedEdition: 'private',
  });

  const coverSrc = emitTypstCoverFromIr(ir, volume, {
    trimPreset,
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    actualPageCount: scorecard.totalPages,
  });
  fs.writeFileSync(coverTypPath, coverSrc, 'utf8');
  runTypstSync(typstBin, ['compile', '--root', outDir, coverTypPath, coverPdfPath]);

  // Select key showcase pages (cover, title page, quick-finder/TOC, key dossiers, living spread, back matter, plus any failing pages)
  const metricByPage = new Map(scorecard.pages.map((p) => [p.physicalPage, p]));
  const violationCountByPage = new Map();
  for (const v of scorecard.violations) {
    violationCountByPage.set(v.physicalPage, (violationCountByPage.get(v.physicalPage) ?? 0) + 1);
  }

  const selectedPages = new Set([1, 3]);
  for (const p of scorecard.pages) {
    if (
      p.role === 'quick-finder' ||
      p.role === 'living-spread' ||
      p.role === 'endnotes-final' ||
      p.role === 'index-final' ||
      p.role === 'colophon' ||
      (violationCountByPage.get(p.physicalPage) ?? 0) > 0
    ) {
      selectedPages.add(p.physicalPage);
    }
  }
  for (const d of scorecard.dossiers) {
    if (['per_thomas_alder', 'per_hannah_reed', 'per_william_mercer', 'per_clara_mercer'].includes(d.id)) {
      for (let p = d.openerStartPage; p <= d.dossierEndPage; p += 1) {
        selectedPages.add(p);
      }
    }
  }

  const renderedPages = [];
  const coverJpg = rasterizePdfPage(coverPdfPath, 1, path.join(pagesDir, 'cover'), 90);
  renderedPages.push({
    physicalPage: 0,
    label: `${label} Cover`,
    imagePath: coverJpg,
    relativePath: path.relative(outDir, coverJpg).replaceAll(path.sep, '/'),
    metric: null,
    hasError: false,
    errorCount: 0,
  });

  for (const pNum of [...selectedPages].sort((a, b) => a - b)) {
    if (pNum < 1 || pNum > scorecard.totalPages) continue;
    const metric = metricByPage.get(pNum) ?? null;
    const jpgPath = rasterizePdfPage(
      pdfPath,
      pNum,
      path.join(pagesDir, `p${String(pNum).padStart(2, '0')}`),
      105
    );
    const errCount = violationCountByPage.get(pNum) ?? 0;
    const shortRole = metric?.ownerName
      ? `p.${pNum} ${metric.ownerName.split(' ')[0]} (${metric.role
          .replace('dossier-continuation-final', 'cont')
          .replace('dossier-continuation-intermediate', 'cont')
          .replace('dossier-', '')})`
      : pNum === 1
        ? 'p.1 Half-Title'
        : pNum === 3
          ? 'p.3 Title Page'
          : `p.${pNum} ${metric?.role ?? 'page'}`;
    renderedPages.push({
      physicalPage: pNum,
      label: shortRole,
      imagePath: jpgPath,
      relativePath: path.relative(outDir, jpgPath).replaceAll(path.sep, '/'),
      metric,
      hasError: errCount > 0,
      errorCount: errCount,
    });
  }

  return {
    editionKey,
    label,
    trimPreset,
    pdfPath,
    coverPdfPath,
    scorecard,
    renderedPages,
  };
}

const ALL_TRIM_EDITION_SPECS = [
  { trimPreset: 'quarto-8.5x11', editionKey: 'portrait-quarto', label: 'Portrait 8.5x11' },
  { trimPreset: 'us-letter-landscape', editionKey: 'landscape-letter', label: 'Landscape 11x8.5' },
  { trimPreset: 'trade-6x9', editionKey: 'trade-6x9', label: 'Trade 6x9' },
  { trimPreset: 'a4-landscape', editionKey: 'a4-landscape', label: 'A4 Landscape' },
  { trimPreset: 'photo-10x8-landscape', editionKey: 'photo-10x8', label: 'Photo 10x8' },
  { trimPreset: 'small-9x7-landscape', editionKey: 'small-9x7', label: 'Small 9x7' },
];

export async function generateBookPreviewDeck(options = {}) {
  const outDir = path.resolve(options.outDir ?? DEFAULT_OUT_DIR);
  const contactSheet = options.contactSheet !== false;
  const allTrims = options.allTrims !== false;
  const checkEpub = options.checkEpub !== false;
  const liveReload = Boolean(options.liveReload);
  const typstBin = findTypstBin(options.typstBin);

  fs.mkdirSync(outDir, { recursive: true });
  const mediaDir = path.join(outDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const [portraitBytes, deedBytes, probateBytes] = await Promise.all([
    buildSyntheticPortraitJpeg('#5b4a3d', '#241d17', '#1e2736'),
    buildSyntheticDeedScanJpeg('WAYNE COUNTY LAND PATENT · 1854'),
    buildSyntheticDeedScanJpeg('WAYNE COUNTY PROBATE DOCKET · 1902'),
  ]);
  const portraitPath = path.join(mediaDir, 'thomas-portrait.jpg');
  const deedPath = path.join(mediaDir, 'wayne-deed-1854.jpg');
  const probatePath = path.join(mediaDir, 'wayne-probate-1902.jpg');
  fs.writeFileSync(portraitPath, portraitBytes);
  fs.writeFileSync(deedPath, deedBytes);
  fs.writeFileSync(probatePath, probateBytes);

  const imageDimensionsByFile = {};
  const pDims = parseImageBytesDimensions(portraitBytes);
  if (pDims)
    imageDimensionsByFile['/media/thomas-portrait.jpg'] = { widthPx: pDims.width, heightPx: pDims.height };
  const dDims = parseImageBytesDimensions(deedBytes);
  if (dDims)
    imageDimensionsByFile['/media/wayne-deed-1854.jpg'] = { widthPx: dDims.width, heightPx: dDims.height };
  const prDims = parseImageBytesDimensions(probateBytes);
  if (prDims)
    imageDimensionsByFile['/media/wayne-probate-1902.jpg'] = {
      widthPx: prDims.width,
      heightPx: prDims.height,
    };

  const resolveMediaPath = (mediaFile) => {
    if (!mediaFile?.startsWith('/')) return null;
    const rel = mediaFile.replace(/^\/+/, '');
    return fs.existsSync(path.join(outDir, rel)) ? `/${rel}` : null;
  };
  const resolveMediaAsset = (mediaFile) => {
    if (!mediaFile?.startsWith('/')) return null;
    const full = path.join(outDir, mediaFile.replace(/^\/+/, ''));
    if (!fs.existsSync(full)) return null;
    const raw = fs.readFileSync(full);
    return {
      bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      mediaType: full.endsWith('.png') ? 'image/png' : 'image/jpeg',
    };
  };

  const { bundle, siteConfig } = buildSyntheticStressBundle();
  const ir = await compileBookIr({
    bundle,
    siteConfig,
    options: {
      edition: 'private',
      includeLiving: true,
      allowLivingPortraits: false,
      generatedAtIso: GENERATED_AT_ISO,
      referenceYear: 2026,
      strategy: 'hourglass',
      numbering: 'ngsq-modified-register',
      modernQuickFinderPersonId: 'per_jordan_mercer',
      imageDimensionsByFile,
    },
  });

  const baseVol = ir.volumes[0];
  if (!baseVol) {
    throw new Error('compileBookIr produced zero volumes for synthetic stress fixture.');
  }

  // Exercise exact multi-volume Volume I of III title shape generated by bookIrCompiler
  const multiVol = {
    ...baseVol,
    volumeNumber: 1,
    totalVolumes: 3,
    volumeTitle: `${ir.title} — Volume I of III`,
  };
  const multiIr = {
    ...ir,
    volumes: [multiVol],
  };

  // Verify every BOOK_TRIM_PRESETS key is represented in ALL_TRIM_EDITION_SPECS
  const knownPresetKeys = Object.keys(BOOK_TRIM_PRESETS);
  for (const key of knownPresetKeys) {
    if (!ALL_TRIM_EDITION_SPECS.some((s) => s.trimPreset === key)) {
      ALL_TRIM_EDITION_SPECS.push({ trimPreset: key, editionKey: key, label: key });
    }
  }

  const targetSpecs = allTrims ? ALL_TRIM_EDITION_SPECS : ALL_TRIM_EDITION_SPECS.slice(0, 2);
  const editions = [];
  for (const spec of targetSpecs) {
    // Strictly serialized one Typst compilation at a time
    const built = await buildEditionPreview({
      typstBin,
      ir: multiIr,
      volume: multiVol,
      trimPreset: spec.trimPreset,
      label: spec.label,
      outDir,
      editionKey: spec.editionKey,
      resolveMediaPath,
      imageDimensionsByFile,
    });
    editions.push(built);
  }

  const portrait = editions.find((e) => e.trimPreset === 'quarto-8.5x11') ?? editions[0];
  const landscape =
    editions.find((e) => e.trimPreset === 'us-letter-landscape') ?? editions[1] ?? editions[0];

  const contactSheets = [];
  const sheetsDir = path.join(outDir, 'sheets');
  if (contactSheet) {
    fs.mkdirSync(sheetsDir, { recursive: true });

    const pickPortraitCore = portrait.renderedPages.filter(
      (p) =>
        p.physicalPage === 0 ||
        p.physicalPage === 3 ||
        p.metric?.ownerId === 'per_william_mercer' ||
        p.metric?.ownerId === 'per_clara_mercer'
    );
    const pickPortraitStress = portrait.renderedPages.filter(
      (p) =>
        p.metric?.role === 'quick-finder' ||
        p.metric?.ownerId === 'per_thomas_alder' ||
        p.metric?.ownerId === 'per_hannah_reed' ||
        p.metric?.role === 'living-spread' ||
        p.metric?.role === 'colophon'
    );
    const pickLandscapeCore = landscape.renderedPages.filter(
      (p) =>
        p.physicalPage === 0 ||
        p.physicalPage === 3 ||
        p.metric?.ownerId === 'per_william_mercer' ||
        p.metric?.ownerId === 'per_clara_mercer'
    );
    const extraTrims = editions.filter(
      (e) => e.trimPreset !== 'quarto-8.5x11' && e.trimPreset !== 'us-letter-landscape'
    );
    const pickAllTrimsTiles = extraTrims.flatMap((ed) => {
      const titlePg = ed.renderedPages.find((p) => p.physicalPage === 3);
      const mercerPg = ed.renderedPages.find((p) => p.metric?.ownerId === 'per_william_mercer');
      const picked = [titlePg, mercerPg].filter(Boolean);
      return picked.slice(0, 2).map((p) => ({
        ...p,
        label: `${ed.label} ${p.label}`,
      }));
    });

    const sheetSpecs = [
      { name: 'sheet-01-portrait-title-and-mercer.jpg', tiles: pickPortraitCore.slice(0, 6), cols: 3 },
      { name: 'sheet-02-portrait-stress-and-living.jpg', tiles: pickPortraitStress.slice(0, 6), cols: 3 },
      { name: 'sheet-03-landscape-title-and-mercer.jpg', tiles: pickLandscapeCore.slice(0, 6), cols: 3 },
      ...(pickAllTrimsTiles.length > 0
        ? [{ name: 'sheet-04-all-trims-sweep.jpg', tiles: pickAllTrimsTiles.slice(0, 6), cols: 3 }]
        : []),
    ];
    for (const spec of sheetSpecs) {
      if (spec.tiles.length === 0) continue;
      const built = await composeBookContactSheet(spec.tiles, path.join(sheetsDir, spec.name), spec.cols);
      contactSheets.push({
        ...built,
        relativePath: `sheets/${built.name}`,
      });
    }
  }

  // EPUB 3.0 structural validation + Playwright multi-viewport fragmentation check
  let epubReport = null;
  if (checkEpub) {
    const epubOutDir = path.join(outDir, 'epub-check');
    fs.mkdirSync(epubOutDir, { recursive: true });
    const compiledEpub = emitEpubFromBookIr(multiIr, {
      resolveMediaAsset,
      deflateRaw: zlib.deflateRawSync,
    });
    const epubPath = path.join(epubOutDir, compiledEpub.filename);
    fs.writeFileSync(epubPath, compiledEpub.bytes);
    epubReport = await checkEpubFragmentation({
      epubBytes: compiledEpub.bytes,
      epubPath,
      outDir: epubOutDir,
      sheetsDir: contactSheet ? sheetsDir : undefined,
      contactSheetName: 'sheet-05-epub-fragmentation.jpg',
      skipContactSheet: !contactSheet,
    });
    if (epubReport.contactSheet) {
      contactSheets.push({
        ...epubReport.contactSheet,
        relativePath: `sheets/${epubReport.contactSheet.name}`,
      });
    }
  }

  const generatedAt = new Date().toISOString();
  const pdfErrors = editions.reduce((s, e) => s + e.scorecard.errorCount, 0);
  const epubErrors = epubReport?.errorCount ?? 0;
  const totalErrors = pdfErrors + epubErrors;
  const totalWarnings =
    editions.reduce((s, e) => s + e.scorecard.warningCount, 0) + (epubReport?.warningCount ?? 0);

  const indexPath = path.join(outDir, 'index.html');
  fs.writeFileSync(
    indexPath,
    renderBookWorkbenchHtml({ editions, epubReport, generatedAt, liveReload, contactSheets }),
    'utf8'
  );

  const report = {
    generatedAt,
    ok: totalErrors === 0,
    totalErrors,
    totalWarnings,
    contactSheets: contactSheets.map((s) => ({
      name: s.name,
      relativePath: s.relativePath,
      bytes: s.bytes,
    })),
    epub: epubReport
      ? {
          passed: epubReport.passed,
          errorCount: epubReport.errorCount,
          warningCount: epubReport.warningCount,
          spineCount: epubReport.spineCount,
          checkedChapters: epubReport.checkedChapters,
          chapterChecks: epubReport.chapterChecks,
          violations: epubReport.violations,
        }
      : null,
    editions: editions.map((e) => ({
      editionKey: e.editionKey,
      label: e.label,
      trimPreset: e.trimPreset,
      passed: e.scorecard.passed,
      totalPages: e.scorecard.totalPages,
      errorCount: e.scorecard.errorCount,
      warningCount: e.scorecard.warningCount,
      openerSpills: e.scorecard.openerSpills,
      openerUnderfillWastes: e.scorecard.openerUnderfillWastes,
      strandedHeadings: e.scorecard.strandedHeadings,
      orphanedColumnHeadings: e.scorecard.orphanedColumnHeadings,
      columnImbalances: e.scorecard.columnImbalances,
      gutterBleeds: e.scorecard.gutterBleeds,
      hyphenLadders: e.scorecard.hyphenLadders,
      looseJustifiedLines: e.scorecard.looseJustifiedLines,
      columnWidowLines: e.scorecard.columnWidowLines,
      figureOrderViolations: e.scorecard.figureOrderViolations,
      tableOrphanRows: e.scorecard.tableOrphanRows,
      titleLeadingPunctuation: e.scorecard.titleLeadingPunctuation,
      titleLineCollisions: e.scorecard.titleLineCollisions,
      violations: e.scorecard.violations,
    })),
  };

  const reportPath = path.join(outDir, 'report.json');
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  return {
    outDir,
    indexPath,
    reportPath,
    report,
    editions,
    epubReport,
    contactSheets,
  };
}

function parseCliArgs(argv) {
  const opts = {
    outDir: DEFAULT_OUT_DIR,
    check: false,
    allTrims: undefined,
    checkEpub: true,
    contactSheet: true,
    serve: false,
    port: DEFAULT_PORT,
    json: false,
    typstBin: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--port' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
        opts.port = parsed;
      }
      i += 1;
    } else if (arg === '--typst-bin' && argv[i + 1]) {
      opts.typstBin = argv[i + 1];
      i += 1;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--all-trims') {
      opts.allTrims = true;
    } else if (arg === '--fast-trims') {
      opts.allTrims = false;
    } else if (arg === '--no-epub') {
      opts.checkEpub = false;
    } else if (arg === '--contact-sheet') {
      opts.contactSheet = true;
    } else if (arg === '--no-contact-sheet') {
      opts.contactSheet = false;
    } else if (arg === '--serve') {
      opts.serve = true;
    } else if (arg === '--json') {
      opts.json = true;
    }
  }
  if (opts.allTrims === undefined) {
    opts.allTrims = true;
  }
  return opts;
}

function contentTypeForPath(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.pdf')) return 'application/pdf';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function startDevServer(outDir, port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const target = path.resolve(outDir, rel);
    if (
      !target.startsWith(path.resolve(outDir)) ||
      !fs.existsSync(target) ||
      fs.statSync(target).isDirectory()
    ) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      'content-type': contentTypeForPath(target),
      'cache-control': 'no-store',
    });
    fs.createReadStream(target).pipe(res);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Book Preview Workbench serving at http://127.0.0.1:${port}/`);
  });
  return server;
}

function printSummary(result) {
  const { report, indexPath, contactSheets } = result;
  console.log(
    `Book Preview Rig rendered ${report.editions.length} editions -> ${path.relative(ROOT_DIR, indexPath)}`
  );
  if (contactSheets.length > 0) {
    console.log(
      `Contact sheets (${contactSheets.length}): ${contactSheets
        .map((s) => `${s.name} (${(s.bytes / 1024).toFixed(1)} KB)`)
        .join(', ')}`
    );
  }
  console.log(
    `Lint summary: ${report.ok ? 'PASS' : 'FAIL'} (${report.totalErrors} errors, ${report.totalWarnings} warnings)`
  );
  for (const ed of report.editions) {
    console.log(
      `  [${ed.passed ? 'PASS' : 'FAIL'}] ${ed.label} (${ed.trimPreset}, ${ed.totalPages}p): ${ed.errorCount} errors, ${ed.warningCount} warnings`
    );
    for (const v of ed.violations) {
      console.log(`    ${v.severity.toUpperCase()} [${v.code}] p.${v.physicalPage}: ${v.message}`);
    }
  }
  if (report.epub) {
    console.log(
      `  [${report.epub.passed ? 'PASS' : 'FAIL'}] EPUB 3.0 Fragmentation (${report.epub.checkedChapters.length} chapters x 3 containers): ${report.epub.errorCount} errors, ${report.epub.warningCount} warnings`
    );
    for (const v of report.epub.violations) {
      console.log(
        `    ${v.severity.toUpperCase()} [${v.code}] ${v.file}${v.viewport ? ` @ ${v.viewport}` : ''}: ${v.message}`
      );
    }
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = await generateBookPreviewDeck({
    outDir: opts.outDir,
    allTrims: opts.allTrims,
    checkEpub: opts.checkEpub,
    contactSheet: opts.contactSheet,
    liveReload: false,
    typstBin: opts.typstBin,
  });

  if (opts.json) {
    console.log(JSON.stringify(result.report, null, 2));
  } else {
    printSummary(result);
  }

  if (opts.check && !result.report.ok) {
    process.exitCode = 1;
    return;
  }

  if (opts.serve) {
    startDevServer(opts.outDir, opts.port);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  await main();
}
