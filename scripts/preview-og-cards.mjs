#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  KINLOOM_OG_DIMENSIONS,
  parseKinloomConfig,
  resolveRouteOgMetadata,
} from '../packages/core/dist/index.js';
import { handleDynamicOgRequest, resolveRouteHeadTagsBlock } from '../packages/server/dist/index.js';
import { createResvgOgImageRasterizer } from '../packages/worker/dist/adapters/resvgOgRasterizer.js';
import { lintOgDeck } from './og-preview-linter.mjs';
import { renderWorkbenchHtml } from './og-preview-workbench.mjs';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, '.og-preview');
const DEFAULT_PORT = 4179;
const MAX_CONTACT_SHEET_BYTES = 58 * 1024;
const DEMO_ORIGIN = 'https://archive.example.com';
const DEMO_DOMAIN = 'archive.example.com';
const DEMO_SESSION_SECRET = 'synthetic-og-preview-workbench-secret-0123456789';

const WATCHED_PATHS = [
  'packages/core/src/brandkit.ts',
  'packages/core/src/brandkitSvg.ts',
  'packages/server/src/http/routes/ogRoutes.ts',
  'packages/server/src/http/routes/og/ogAuth.ts',
  'packages/server/src/http/routes/og/ogEntityCards.ts',
  'packages/server/src/http/routes/og/ogExplorerCards.ts',
  'packages/server/src/http/routes/og/ogPathAndCache.ts',
  'packages/server/src/http/routes/og/ogRasterizeResponse.ts',
  'packages/server/src/http/routes/og/ogVignettePrivacy.ts',
  'packages/server/src/services/ogImageHelpers.ts',
  'packages/server/src/http/ogContentResolvers.ts',
  'packages/server/src/http/ogHeadRewrite.ts',
  'packages/worker/src/adapters/resvgOgRasterizer.ts',
];

function escapeXmlSimple(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function buildSyntheticPortraitJpeg(options = {}) {
  const bgTop = options.bgTop ?? '#4a3d31';
  const bgBottom = options.bgBottom ?? '#241d17';
  const coat = options.coat ?? '#1b2029';
  const skin = options.skin ?? '#d8bf9f';
  const rim = options.rim ?? '#c8a97e';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="560" viewBox="0 0 420 560">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${bgTop}"/>
        <stop offset="100%" stop-color="${bgBottom}"/>
      </linearGradient>
      <radialGradient id="halo" cx="50%" cy="38%" r="48%">
        <stop offset="0%" stop-color="${rim}" stop-opacity="0.45"/>
        <stop offset="100%" stop-color="${bgBottom}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="420" height="560" fill="url(#bg)"/>
    <rect width="420" height="560" fill="url(#halo)"/>
    <ellipse cx="210" cy="545" rx="168" ry="185" fill="${coat}"/>
    <path d="M168 338 L210 412 L252 338 Z" fill="#efe6d6"/>
    <rect x="184" y="295" width="52" height="58" rx="18" fill="${skin}"/>
    <ellipse cx="210" cy="222" rx="68" ry="86" fill="${skin}"/>
    <path d="M142 204 C144 134 276 134 278 204 C264 166 156 166 142 204 Z" fill="#3a2f26"/>
    <circle cx="186" cy="220" r="5" fill="#2c241d"/>
    <circle cx="234" cy="220" r="5" fill="#2c241d"/>
    <path d="M196 262 Q210 272 224 262" fill="none" stroke="#6c513c" stroke-width="3.5" stroke-linecap="round"/>
    <rect x="16" y="16" width="388" height="528" fill="none" stroke="${rim}" stroke-opacity="0.35" stroke-width="2"/>
  </svg>`;

  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 82, progressive: false }).toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/**
 * Deterministic high-entropy archival portrait texture whose lossless PNG output inside
 * the 294x430 card frame exceeds KINLOOM_OG_DIMENSIONS.recommendedMaxBytes (300 KiB),
 * reproducing the silent portrait-to-pedigree fallback in ogRoutes.ts.
 */
export async function buildSyntheticHighDetailPortraitJpeg() {
  const width = 420;
  const height = 560;
  const raw = Buffer.alloc(width * height * 3);
  let state = 0x12345678;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const grain = ((state >>> 24) & 0xff) - 128;
      const dx = (x - 210) / 140;
      const dy = (y - 230) / 190;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const base = Math.max(25, Math.min(225, Math.round(185 - dist * 95)));
      const idx = (y * width + x) * 3;
      raw[idx] = Math.max(0, Math.min(255, base + Math.round(grain * 0.45)));
      raw[idx + 1] = Math.max(0, Math.min(255, Math.round(base * 0.9) + Math.round(grain * 0.42)));
      raw[idx + 2] = Math.max(0, Math.min(255, Math.round(base * 0.78) + Math.round(grain * 0.4)));
    }
  }
  const buf = await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 85, progressive: false })
    .toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function buildSyntheticLandscapeJpeg() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="560" viewBox="0 0 420 560">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#87a4b8"/>
        <stop offset="100%" stop-color="#e5dcc8"/>
      </linearGradient>
    </defs>
    <rect width="420" height="560" fill="url(#sky)"/>
    <path d="M0 320 Q110 245 220 300 T420 275 L420 560 L0 560 Z" fill="#5b6f5c"/>
    <path d="M0 390 Q150 340 280 395 T420 370 L420 560 L0 560 Z" fill="#3a4b3d"/>
    <rect x="148" y="295" width="94" height="62" fill="#e9e0cf" stroke="#5b4d3e" stroke-width="2"/>
    <polygon points="138,295 195,248 252,295" fill="#7a4612"/>
    <rect x="184" y="324" width="22" height="33" fill="#4e3d2d"/>
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 82, progressive: false }).toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function buildSyntheticRecipeJpeg() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="560" viewBox="0 0 420 560">
    <rect width="420" height="560" fill="#e9dec8"/>
    <ellipse cx="210" cy="310" rx="145" ry="96" fill="#9c5c26"/>
    <ellipse cx="210" cy="296" rx="134" ry="82" fill="#c17d38"/>
    <path d="M126 286 Q210 250 294 286" fill="none" stroke="#f5e3be" stroke-width="7" stroke-linecap="round"/>
    <path d="M142 318 Q210 288 278 318" fill="none" stroke="#f5e3be" stroke-width="6" stroke-linecap="round"/>
    <rect x="28" y="28" width="364" height="504" fill="none" stroke="#7a4612" stroke-opacity="0.3" stroke-width="2"/>
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).jpeg({ quality: 82, progressive: false }).toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function createInMemoryMediaStore(filesByKey) {
  return {
    async head(key) {
      const entry = filesByKey.get(key);
      if (!entry) {
        return { exists: false };
      }
      return { exists: true, sizeBytes: entry.bytes.byteLength, contentType: entry.contentType };
    },
    async put() {},
    async delete() {},
    async get(key) {
      const entry = filesByKey.get(key);
      if (!entry) {
        return null;
      }
      const copy = new Uint8Array(entry.bytes);
      return {
        key,
        contentType: entry.contentType,
        sizeBytes: copy.byteLength,
        etag: `"${key}"`,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
      };
    },
  };
}

function buildSyntheticFixtures() {
  const defaultSiteConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Archival family history explorer for the Alder family.',
      canonicalUrl: DEMO_ORIGIN,
      footerCredit: 'Built with Kinloom',
    },
    brand: {
      surface: 'parchment',
      dynamicOg: true,
    },
    branches: [{ id: 'alder', label: 'Alder' }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });

  const customAccentLightConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Archival family history explorer for the Alder family.',
      canonicalUrl: DEMO_ORIGIN,
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    brand: {
      accent: '#2F5245',
      surface: 'parchment',
      dynamicOg: true,
    },
    branches: [{ id: 'alder', label: 'Alder' }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });

  const customAccentNavyConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Archival family history explorer for the Alder family.',
      canonicalUrl: DEMO_ORIGIN,
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#C47B2B' },
    brand: {
      accent: '#C47B2B',
      surface: 'navy',
      dynamicOg: true,
    },
    branches: [{ id: 'alder', label: 'Alder' }],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });

  const people = [
    {
      id: 'per_clara_vance',
      slug: 'clara-vance',
      full_name: 'Clara Vance',
      given_name: 'Clara',
      surname: 'Vance',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1872',
      death_edtf: '1948',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-clara.jpg',
      thumb_url: null,
    },
    {
      id: 'per_arthur_mercer',
      slug: 'arthur-henry-mercer',
      full_name: 'Arthur Henry Mercer',
      given_name: 'Arthur Henry',
      surname: 'Mercer',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1884',
      death_edtf: '1962',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-arthur.jpg',
      thumb_url: null,
    },
    {
      id: 'per_walter_mercers',
      slug: 'walter-henry-mercers',
      full_name: 'Walter Henry Mercers',
      given_name: 'Walter Henry',
      surname: 'Mercers',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1881',
      death_edtf: '1957',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-arthur.jpg',
      thumb_url: null,
    },
    {
      id: 'per_bartholomew_mercer',
      slug: 'bartholomew-nathaniel-mercer-jr',
      full_name: 'Bartholomew Nathaniel Mercer Jr.',
      given_name: 'Bartholomew Nathaniel',
      surname: 'Mercer',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1839',
      death_edtf: '1911',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-arthur.jpg',
      thumb_url: null,
    },
    {
      id: 'per_elodie_moreau_vance',
      slug: 'elodie-moreau-vance',
      full_name: 'Élodie Moreau-Vance',
      given_name: 'Élodie',
      surname: 'Moreau-Vance',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1866',
      death_edtf: '1944',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-clara.jpg',
      thumb_url: null,
    },
    {
      id: 'per_edward_mercer',
      slug: 'edward-samuel-mercer',
      full_name: 'Edward Samuel Mercer',
      given_name: 'Edward Samuel',
      surname: 'Mercer',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1858',
      death_edtf: '1932',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: '/media/portrait-high-detail.jpg',
      thumb_url: null,
    },
    {
      id: 'per_hannah_mercer',
      slug: 'hannah-abigail-mercer',
      full_name: 'Hannah Abigail Mercer',
      given_name: 'Hannah Abigail',
      surname: 'Mercer',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1844',
      death_edtf: '1921',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    },
  ];

  const places = [
    {
      id: 'pl_hingham',
      slug: 'hingham',
      name: 'Hingham',
      full_name: 'Hingham, Massachusetts',
      place_type: 'town',
      parent_id: null,
      summary: 'Coastal parish settled in the seventeenth century.',
      photo_url: '/media/place-hingham.jpg',
      lat: 42.2418,
      lng: -70.8898,
    },
    {
      id: 'pl_fergus_falls',
      slug: 'fergus-falls-minnesota',
      name: 'Fergus Falls',
      full_name: 'Fergus Falls, Otter Tail County, Minnesota',
      place_type: 'town',
      parent_id: null,
      summary: 'Prairie mill town along the Otter Tail River.',
      photo_url: null,
      lat: 46.283,
      lng: -96.0776,
    },
  ];

  const storyAsset = {
    id: 'nar_river_crossing_1878',
    slug: 'river-crossing-1878',
    personId: 'per_arthur_mercer',
    personName: 'Arthur Henry Mercer',
    title: 'The River Crossing of 1878',
    summary: 'How two wagons crossed the spring floodwaters on their way west.',
    format: 'scroll',
    citations: [],
    beats: [
      {
        id: 'beat_1',
        key: 'crossing',
        title: 'High Water at Dawn',
        body: 'The ferry cable held through the April thaw.',
        caption: 'Spring river crossing.',
        citationIds: [],
      },
    ],
  };

  const recipeContent = {
    title: "Grandmother's Maple Oat Bread",
    summary: 'Hearth-baked brown bread passed down from the 1890s kitchen ledger.',
    attributedPersonId: 'per_clara_vance',
    attributedPersonName: 'Clara Vance',
    attributedPersonRedacted: false,
    coverMediaKey: '/media/recipe-bread.jpg',
    sourceEra: '1890s',
    course: 'Bread',
  };

  const peopleById = new Map(people.map((p) => [p.id, p]));
  const peopleBySlug = new Map(people.map((p) => [p.slug, p]));
  const placesById = new Map(places.map((p) => [p.id, p]));
  const placesBySlug = new Map(places.map((p) => [p.slug, p]));

  const repository = {
    async getHeadRevisionId() {
      return 1;
    },
    async getLivingPersonIds() {
      return new Set();
    },
    async getEntity(entityType, id) {
      if (entityType === 'person') {
        const person = peopleById.get(id);
        return person ? { data: person, deleted_at: null } : null;
      }
      if (entityType === 'place') {
        const place = placesById.get(id);
        return place ? { data: place, deleted_at: null } : null;
      }
      return null;
    },
    async getEntityBySlug(entityType, slugOrId) {
      if (entityType === 'person') {
        const person = peopleBySlug.get(slugOrId) ?? peopleById.get(slugOrId);
        return person ? { data: person, deleted_at: null } : null;
      }
      if (entityType === 'place') {
        const place = placesBySlug.get(slugOrId) ?? placesById.get(slugOrId);
        return place ? { data: place, deleted_at: null } : null;
      }
      return null;
    },
  };

  const assetHandler = {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === `/stories/${storyAsset.slug}.story.json`) {
        return new Response(JSON.stringify(storyAsset), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    },
  };

  const plugins = [
    {
      id: 'kinloom-recipes',
      async resolveOgContent({ kind, slug }) {
        if (kind === 'recipe' && slug === 'maple-oat-bread') {
          return recipeContent;
        }
        return null;
      },
    },
  ];

  const deck = [
    {
      id: 'person-portrait-short',
      label: 'Person with portrait — short name (11 chars)',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_clara_vance.png',
      routeDescriptor: { kind: 'person', id: 'per_clara_vance' },
      metaOptions: { person: peopleById.get('per_clara_vance') },
      expectPortrait: true,
    },
    {
      id: 'person-portrait-medium-19',
      label: 'Person with portrait — medium name (19 chars)',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_arthur_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_arthur_mercer' },
      metaOptions: { person: peopleById.get('per_arthur_mercer') },
      expectPortrait: true,
    },
    {
      id: 'person-portrait-medium-20',
      label: 'Person with portrait — 20-char name clip repro',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_walter_mercers.png',
      routeDescriptor: { kind: 'person', id: 'per_walter_mercers' },
      metaOptions: { person: peopleById.get('per_walter_mercers') },
      expectPortrait: true,
    },
    {
      id: 'person-portrait-long-32',
      label: 'Person with portrait — long name (32 chars)',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_bartholomew_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_bartholomew_mercer' },
      metaOptions: { person: peopleById.get('per_bartholomew_mercer') },
      expectPortrait: true,
    },
    {
      id: 'person-portrait-accented',
      label: 'Person with portrait — accented & hyphenated',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_elodie_moreau_vance.png',
      routeDescriptor: { kind: 'person', id: 'per_elodie_moreau_vance' },
      metaOptions: { person: peopleById.get('per_elodie_moreau_vance') },
      expectPortrait: true,
    },
    {
      id: 'person-portrait-300k-fallback',
      label: 'Person with high-detail portrait — 300 KiB fallback repro',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_edward_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_edward_mercer' },
      metaOptions: { person: peopleById.get('per_edward_mercer') },
      expectPortrait: true,
    },
    {
      id: 'person-no-portrait',
      label: 'Person without portrait — pedigree fallback',
      category: 'person',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/person/per_hannah_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_hannah_mercer' },
      metaOptions: { person: peopleById.get('per_hannah_mercer') },
      expectPortrait: false,
    },
    {
      id: 'place-short',
      label: 'Place card — short name with photo',
      category: 'place',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/place/pl_hingham.png',
      routeDescriptor: { kind: 'place', id: 'pl_hingham' },
      metaOptions: { place: placesById.get('pl_hingham') },
      expectPortrait: true,
    },
    {
      id: 'place-long',
      label: 'Place card — long name (42 chars)',
      category: 'place',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/place/pl_fergus_falls.png',
      routeDescriptor: { kind: 'place', id: 'pl_fergus_falls' },
      metaOptions: { place: placesById.get('pl_fergus_falls') },
      expectPortrait: false,
    },
    {
      id: 'tree-default',
      label: 'Explorer — Family Tree',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/tree.png',
      routeDescriptor: { kind: 'tree' },
      metaOptions: {},
      expectPortrait: false,
    },
    {
      id: 'tree-focus',
      label: 'Explorer — Family Tree focused on person',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/tree.png?focus=per_arthur_mercer',
      routeDescriptor: { kind: 'tree', focus: 'per_arthur_mercer' },
      metaOptions: { focusPerson: peopleById.get('per_arthur_mercer') },
      expectPortrait: false,
    },
    {
      id: 'map-era',
      label: 'Explorer — Migration Map (1880)',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/map.png?year=1880',
      routeDescriptor: { kind: 'map', year: '1880' },
      metaOptions: {},
      expectPortrait: false,
    },
    {
      id: 'kinship-pair',
      label: 'Explorer — Kinship two-person pair',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/kinship.png?from=per_arthur_mercer&to=per_clara_vance',
      routeDescriptor: { kind: 'kinship', from: 'per_arthur_mercer', to: 'per_clara_vance' },
      metaOptions: {
        fromPerson: peopleById.get('per_arthur_mercer'),
        toPerson: peopleById.get('per_clara_vance'),
      },
      expectPortrait: false,
    },
    {
      id: 'time-snapshot',
      label: 'Explorer — Historical Snapshot (1900)',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/time.png?year=1900',
      routeDescriptor: { kind: 'time', year: '1900' },
      metaOptions: {},
      expectPortrait: false,
    },
    {
      id: 'books',
      label: 'Explorer — Family Book',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/books.png',
      routeDescriptor: { kind: 'books' },
      metaOptions: {},
      expectPortrait: false,
    },
    {
      id: 'site-home',
      label: 'Site Home card (default archival palette)',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/site.png',
      routeDescriptor: { kind: 'site' },
      metaOptions: {},
      expectPortrait: false,
    },
    {
      id: 'invite-preview',
      label: 'Invite Preview — private signed ?og= share flow',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      inviteUrl: `${DEMO_ORIGIN}/invite/inv_synthetic_demo?next=%2Fperson%2Fper_arthur_mercer`,
      ogPath: '/og/person/per_arthur_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_arthur_mercer' },
      metaOptions: { person: peopleById.get('per_arthur_mercer') },
      expectPortrait: true,
    },
    {
      id: 'recipe',
      label: 'Recipe card with cover photo',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/recipe/maple-oat-bread.png',
      routeDescriptor: { kind: 'recipe', slug: 'maple-oat-bread' },
      metaOptions: {
        recipe: {
          slug: 'maple-oat-bread',
          title: recipeContent.title,
          summary: recipeContent.summary,
          attributedPersonName: recipeContent.attributedPersonName,
          attributedPerson: peopleById.get('per_clara_vance'),
        },
      },
      expectPortrait: true,
    },
    {
      id: 'story',
      label: 'Story card',
      category: 'explorer',
      siteConfig: defaultSiteConfig,
      ogPath: '/og/story/river-crossing-1878.png',
      routeDescriptor: { kind: 'story', slug: 'river-crossing-1878' },
      metaOptions: {
        story: {
          slug: storyAsset.slug,
          title: storyAsset.title,
          summary: storyAsset.summary,
          personId: storyAsset.personId,
          person: peopleById.get('per_arthur_mercer'),
        },
      },
      expectPortrait: false,
    },
    {
      id: 'person-custom-accent',
      label: 'Custom palette — pine accent (#2F5245) light parchment',
      category: 'custom-palette',
      siteConfig: customAccentLightConfig,
      ogPath: '/og/person/per_arthur_mercer.png',
      routeDescriptor: { kind: 'person', id: 'per_arthur_mercer' },
      metaOptions: { person: peopleById.get('per_arthur_mercer') },
      expectPortrait: true,
    },
    {
      id: 'site-custom-accent-navy',
      label: 'Custom palette — amber accent (#C47B2B) on navy surface',
      category: 'custom-palette',
      siteConfig: customAccentNavyConfig,
      ogPath: '/og/site.png',
      routeDescriptor: { kind: 'site' },
      metaOptions: {},
      expectPortrait: false,
    },
  ];

  return { repository, assetHandler, plugins, deck };
}

export async function composeContactSheets(renderedCards, sheetsDir) {
  fs.mkdirSync(sheetsDir, { recursive: true });
  const perSheet = 4;
  const sheets = [];

  for (let start = 0; start < renderedCards.length; start += perSheet) {
    const chunk = renderedCards.slice(start, start + perSheet);
    const sheetIndex = Math.floor(start / perSheet) + 1;
    const sheetName = `sheet-${String(sheetIndex).padStart(2, '0')}.jpg`;
    const sheetPath = path.join(sheetsDir, sheetName);

    const tileW = 540;
    const tileH = 284;
    const headerH = 28;
    const pad = 16;
    const gap = 16;
    const cols = 2;
    const rows = Math.ceil(chunk.length / cols);
    const canvasW = pad * 2 + cols * tileW + (cols - 1) * gap;
    const canvasH = pad * 2 + rows * (tileH + headerH) + (rows - 1) * gap;

    const labelParts = [];
    const composites = [];

    for (let i = 0; i < chunk.length; i += 1) {
      const card = chunk[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (tileW + gap);
      const y = pad + row * (tileH + headerH + gap);
      const statusText = card.lint.ok ? 'PASS' : `FAIL (${card.lint.errors.length})`;
      const statusColor = card.lint.ok ? '#166534' : '#991b1b';
      const labelText = `${card.id}  |  ${statusText}  |  ${(card.pngBytes.byteLength / 1024).toFixed(0)} KB`;

      labelParts.push(
        `<rect x="${x}" y="${y}" width="${tileW}" height="${headerH}" fill="#ede6d6"/>`,
        `<text x="${x + 8}" y="${y + 19}" fill="${statusColor}" font-family="DejaVu Sans, sans-serif" font-size="13" font-weight="700">${escapeXmlSimple(labelText)}</text>`,
        `<rect x="${x - 1}" y="${y + headerH - 1}" width="${tileW + 2}" height="${tileH + 2}" fill="none" stroke="#c7bcaa" stroke-width="1"/>`
      );

      const resizedTile = await sharp(Buffer.from(card.pngBytes))
        .resize(tileW, tileH, { fit: 'fill' })
        .png()
        .toBuffer();

      composites.push({
        input: resizedTile,
        left: x,
        top: y + headerH,
      });
    }

    const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
      <rect width="${canvasW}" height="${canvasH}" fill="#f5efe2"/>
      ${labelParts.join('\n      ')}
    </svg>`;

    const basePng = await sharp(Buffer.from(bgSvg)).composite(composites).png().toBuffer();

    let bestJpeg = null;
    const widths = [canvasW, Math.round(canvasW * 0.88), Math.round(canvasW * 0.76)];
    const qualities = [78, 70, 62, 54, 46, 38];

    outer: for (const targetW of widths) {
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
    sheets.push({
      name: sheetName,
      path: sheetPath,
      relativePath: `sheets/${sheetName}`,
      bytes: bestJpeg.byteLength,
      cardIds: chunk.map((c) => c.id),
    });
  }

  return sheets;
}

export async function generateOgPreviewDeck(options = {}) {
  const outDir = path.resolve(options.outDir ?? DEFAULT_OUT_DIR);
  const contactSheet = options.contactSheet !== false;
  const liveReload = Boolean(options.liveReload);

  const cardsDir = path.join(outDir, 'cards');
  fs.mkdirSync(cardsDir, { recursive: true });

  const [claraJpeg, arthurJpeg, highDetailJpeg, placeJpeg, recipeJpeg] = await Promise.all([
    buildSyntheticPortraitJpeg({ bgTop: '#5b4a3d', bgBottom: '#2d231c', coat: '#2e2532', skin: '#e0c7a8' }),
    buildSyntheticPortraitJpeg({ bgTop: '#3e4752', bgBottom: '#1c232d', coat: '#1b2430', skin: '#d6ba99' }),
    buildSyntheticHighDetailPortraitJpeg(),
    buildSyntheticLandscapeJpeg(),
    buildSyntheticRecipeJpeg(),
  ]);

  const mediaStore = createInMemoryMediaStore(
    new Map([
      ['media/portrait-clara.jpg', { bytes: claraJpeg, contentType: 'image/jpeg' }],
      ['media/portrait-arthur.jpg', { bytes: arthurJpeg, contentType: 'image/jpeg' }],
      ['media/portrait-high-detail.jpg', { bytes: highDetailJpeg, contentType: 'image/jpeg' }],
      ['media/place-hingham.jpg', { bytes: placeJpeg, contentType: 'image/jpeg' }],
      ['media/recipe-bread.jpg', { bytes: recipeJpeg, contentType: 'image/jpeg' }],
    ])
  );

  const { repository, assetHandler, plugins, deck } = buildSyntheticFixtures();
  const baseRasterizer = createResvgOgImageRasterizer();
  const ports = { repository, mediaStore };

  const renderedCards = [];

  for (const item of deck) {
    const capturedSvgs = [];
    const spyRasterizer = {
      async rasterizeSvgToPng(svg, renderOpts) {
        capturedSvgs.push(svg);
        return baseRasterizer.rasterizeSvgToPng(svg, renderOpts);
      },
    };

    let requestPathname;
    let requestSearchParams;
    let mode = 'public';
    let ogPreviewKey;
    let absoluteImageUrl;

    if (item.inviteUrl) {
      const headTags = await resolveRouteHeadTagsBlock({
        url: new URL(item.inviteUrl),
        mode: 'private',
        principal: { kind: 'anonymous' },
        siteConfig: item.siteConfig,
        entityStore: repository,
        sessionSecret: DEMO_SESSION_SECRET,
        previewInvite: async () => ({ status: 'active' }),
      });
      const imageMatch = headTags?.match(/property="og:image"\s+content="([^"]+)"/i);
      const imageUrl = new URL((imageMatch?.[1] ?? `${DEMO_ORIGIN}${item.ogPath}`).replaceAll('&amp;', '&'));
      requestPathname = imageUrl.pathname;
      requestSearchParams = imageUrl.searchParams;
      ogPreviewKey = imageUrl.searchParams.get('og');
      mode = 'private';
      absoluteImageUrl = imageUrl.toString();
    } else {
      const parsedUrl = new URL(item.ogPath, DEMO_ORIGIN);
      requestPathname = parsedUrl.pathname;
      requestSearchParams = parsedUrl.searchParams;
      absoluteImageUrl = parsedUrl.toString();
    }

    const response = await handleDynamicOgRequest({
      pathname: requestPathname,
      searchParams: requestSearchParams,
      origin: DEMO_ORIGIN,
      headOnly: false,
      isSecure: true,
      mode,
      principal: { kind: 'anonymous' },
      ogPreviewKey,
      sessionSecret: DEMO_SESSION_SECRET,
      siteConfig: item.siteConfig,
      repository,
      mediaStore,
      assetHandler,
      ogImageRasterizer: spyRasterizer,
      plugins,
      ports,
    });

    if (response?.status !== 200) {
      throw new Error(
        `Failed to render fixture "${item.id}" (${requestPathname}): HTTP ${response?.status ?? 'null'}`
      );
    }

    const pngBytes = new Uint8Array(await response.arrayBuffer());
    const finalSvg = capturedSvgs[capturedSvgs.length - 1] ?? '';
    const portraitFallbackTriggered = capturedSvgs.length > 1;

    const meta = resolveRouteOgMetadata({
      siteConfig: item.siteConfig,
      route: item.routeDescriptor,
      ...item.metaOptions,
    });

    const pngPath = path.join(cardsDir, `${item.id}.png`);
    const svgPath = path.join(cardsDir, `${item.id}.svg`);
    fs.writeFileSync(pngPath, pngBytes);
    fs.writeFileSync(svgPath, finalSvg, 'utf8');

    renderedCards.push({
      id: item.id,
      label: item.label,
      category: item.category,
      siteTitle: item.siteConfig.site.title,
      domain: DEMO_DOMAIN,
      routePath: item.inviteUrl
        ? new URL(item.inviteUrl).pathname + new URL(item.inviteUrl).search
        : item.ogPath,
      pngPath,
      svgPath,
      pngRelativePath: `cards/${item.id}.png`,
      svg: finalSvg,
      pngBytes,
      expectPortrait: item.expectPortrait,
      portraitFallbackTriggered,
      meta: {
        ...meta,
        absoluteImageUrl,
      },
    });
  }

  const lintReport = await lintOgDeck(renderedCards);
  const lintById = new Map(lintReport.results.map((r) => [r.id, r]));
  const cardsWithLint = renderedCards.map((card) => ({
    ...card,
    lint: lintById.get(card.id),
  }));

  const contactSheets = contactSheet
    ? await composeContactSheets(cardsWithLint, path.join(outDir, 'sheets'))
    : [];

  const generatedAt = new Date().toISOString();
  const workbenchHtml = renderWorkbenchHtml({
    cards: cardsWithLint,
    lintReport,
    generatedAt,
    liveReload,
    contactSheets,
  });
  const indexPath = path.join(outDir, 'index.html');
  fs.writeFileSync(indexPath, workbenchHtml, 'utf8');

  const manifestPath = path.join(outDir, 'report.json');
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(
      {
        generatedAt,
        dimensions: { width: KINLOOM_OG_DIMENSIONS.width, height: KINLOOM_OG_DIMENSIONS.height },
        lintReport,
        contactSheets: contactSheets.map((s) => ({
          name: s.name,
          relativePath: s.relativePath,
          bytes: s.bytes,
          cardIds: s.cardIds,
        })),
      },
      null,
      2
    )}\n`,
    'utf8'
  );

  return {
    outDir,
    indexPath,
    manifestPath,
    cards: cardsWithLint,
    lintReport,
    contactSheets,
  };
}

function parseCliArgs(argv) {
  const opts = {
    outDir: DEFAULT_OUT_DIR,
    check: false,
    contactSheet: true,
    serve: false,
    watch: false,
    port: DEFAULT_PORT,
    json: false,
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
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--contact-sheet') {
      opts.contactSheet = true;
    } else if (arg === '--no-contact-sheet') {
      opts.contactSheet = false;
    } else if (arg === '--serve') {
      opts.serve = true;
    } else if (arg === '--watch') {
      opts.watch = true;
    } else if (arg === '--json') {
      opts.json = true;
    }
  }
  return opts;
}

function printSummary(result) {
  const { lintReport, indexPath, contactSheets } = result;
  console.log(
    `OG Preview Rig rendered ${lintReport.totalCards} cards -> ${path.relative(ROOT_DIR, indexPath)}`
  );
  if (contactSheets.length > 0) {
    console.log(
      `Contact sheets (${contactSheets.length}): ${contactSheets
        .map((s) => `${s.name} (${(s.bytes / 1024).toFixed(1)} KB)`)
        .join(', ')}`
    );
  }
  console.log(
    `Lint summary: ${lintReport.failedCards}/${lintReport.totalCards} cards with errors (${lintReport.errorCount} errors, ${lintReport.warningCount} warnings)`
  );
  for (const r of lintReport.results) {
    if (r.errors.length === 0 && r.warnings.length === 0) {
      continue;
    }
    console.log(`  [${r.ok ? 'WARN' : 'FAIL'}] ${r.id} (${(r.metrics.pngBytes / 1024).toFixed(1)} KB)`);
    for (const err of r.errors) {
      console.log(`    ERROR [${err.code}]: ${err.message}`);
    }
    for (const warn of r.warnings) {
      console.log(`    WARN  [${warn.code}]: ${warn.message}`);
    }
  }
}

function contentTypeForPath(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  if (filePath.endsWith('.svg')) return 'image/svg+xml; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function startDevServer(outDir, port, watchEnabled) {
  const sseClients = new Set();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname === '/__events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('retry: 1000\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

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
    console.log(`OG Preview Workbench serving at http://127.0.0.1:${port}/`);
  });

  if (watchEnabled) {
    startWatcher(outDir, () => {
      for (const client of sseClients) {
        client.write('event: reload\ndata: updated\n\n');
      }
    });
  }

  return server;
}

function startWatcher(outDir, onRebuilt) {
  let debounceTimer = null;
  const triggerRebuild = (changedRel) => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      console.log(`\nChange detected in ${changedRel}; rebuilding affected workspace and re-rendering...`);
      const workspaces = [];
      if (changedRel.startsWith('packages/core/')) {
        workspaces.push('@kinloom/core', '@kinloom/server', '@kinloom/worker');
      } else if (changedRel.startsWith('packages/server/')) {
        workspaces.push('@kinloom/server', '@kinloom/worker');
      } else if (changedRel.startsWith('packages/worker/')) {
        workspaces.push('@kinloom/worker');
      }
      for (const ws of workspaces) {
        const buildRes = spawnSync('npm', ['run', 'build', `--workspace=${ws}`], {
          cwd: ROOT_DIR,
          stdio: 'inherit',
        });
        if (buildRes.status !== 0) {
          console.error(`Build failed for ${ws}; waiting for next change.`);
          return;
        }
      }
      const rerun = spawnSync(process.execPath, [THIS_FILE, '--out', outDir], {
        cwd: ROOT_DIR,
        stdio: 'inherit',
      });
      if (rerun.status === 0) {
        onRebuilt?.();
      }
    }, 300);
  };

  for (const rel of WATCHED_PATHS) {
    const abs = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(abs)) {
      continue;
    }
    fs.watch(abs, () => triggerRebuild(rel));
  }
  console.log(`Watching ${WATCHED_PATHS.length} OG source files for changes...`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = await generateOgPreviewDeck({
    outDir: opts.outDir,
    contactSheet: opts.contactSheet,
    liveReload: opts.serve && opts.watch,
  });

  if (opts.json) {
    console.log(JSON.stringify(result.lintReport, null, 2));
  } else {
    printSummary(result);
  }

  if (opts.check && !result.lintReport.ok) {
    process.exitCode = 1;
    return;
  }

  if (opts.serve) {
    startDevServer(opts.outDir, opts.port, opts.watch);
  } else if (opts.watch) {
    startWatcher(opts.outDir);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  await main();
}
