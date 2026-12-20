#!/usr/bin/env node
/**
 * Deterministic Playwright screenshot capture harness for the Kinloom End-User Guide.
 * Serves the built public-domain Abraham Lincoln demo (`examples/demo/dist`) locally on 127.0.0.1
 * at 1280x800 @ 2x DPR in light archival theme, supporting both static reader pages and
 * mocked signed-in Editor / Admin or private invite gate sessions with strictly synthetic fixtures.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseKinloomConfigYaml } from '@kinloom/core';
import { chromium } from '@playwright/test';
import { handlePhase4MockApi, PHASE4_SCREENSHOT_SPECS } from './phase4-capture-specs.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(THIS_DIR, '..');
const REPO_ROOT = path.resolve(DOCS_DIR, '..', '..');
const DEMO_DIR = path.join(REPO_ROOT, 'examples', 'demo');
const DEMO_DIST_DIR = path.join(DEMO_DIR, 'dist');
const IMAGES_OUT_DIR = path.join(DOCS_DIR, 'public', 'images');

const STATIC_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * Strictly synthetic public-domain fixtures for mocked Editor / Admin / Invite Gate screenshots.
 */
const SYNTHETIC_ADMIN_USERS = [
  {
    email: 'steward@example.org',
    display_name: 'Sidney Jones',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-01-10T15:00:00Z',
    last_login_at: '2026-03-14T18:20:00Z',
  },
  {
    email: 'alex@example.com',
    display_name: 'Alex Garcia',
    role: 'editor',
    added_by: 'steward@example.org',
    added_at: '2026-01-18T11:30:00Z',
    last_login_at: '2026-03-12T09:45:00Z',
  },
  {
    email: 'wei@example.com',
    display_name: 'Zhang Wei',
    role: 'viewer',
    added_by: 'steward@example.org',
    added_at: '2026-02-04T16:10:00Z',
    last_login_at: '2026-03-11T14:05:00Z',
  },
];

const SYNTHETIC_ADMIN_INVITES = [
  {
    token: 'demo-family-pass-2026',
    label: 'Spring Reunion Guest Pass',
    created_by: 'steward@example.org',
    created_at: '2026-02-20T12:00:00Z',
    expires_at: '2026-06-20T12:00:00Z',
    revoked_at: null,
    uses: 4,
    last_used_at: '2026-03-10T20:15:00Z',
  },
];

const SYNTHETIC_AGENT_TOKENS = [
  {
    token_id: 'tok_demo_backup_01',
    label: 'Monthly Offline Archive Backup',
    scope: 'read_backup',
    created_by: 'steward@example.org',
    created_at: '2026-01-25T08:00:00Z',
    revoked_at: null,
    last_used_at: '2026-03-01T08:05:00Z',
  },
];

const SYNTHETIC_TALK_COMMENTS = [
  {
    comment_id: 1,
    entity_type: 'person',
    entity_id: 'p_abraham_lincoln_1809',
    author_id: 'steward@example.org',
    author_name: 'Sidney Jones',
    body_md:
      'Checked the 1859 autobiographical sketch written for Jesse W. Fell — spelling of Hardin County matches the Kentucky county deeds.',
    created_at: '2026-03-04T15:20:00Z',
    edited_at: null,
    deleted_at: null,
  },
  {
    comment_id: 2,
    entity_type: 'person',
    entity_id: 'p_abraham_lincoln_1809',
    author_id: 'alex@example.com',
    author_name: 'Alex Garcia',
    body_md:
      'Added a cross-check note for the 1860 Springfield household enumeration on p. 113 before our next citation review.',
    created_at: '2026-03-09T11:10:00Z',
    edited_at: null,
    deleted_at: null,
  },
];

const SYNTHETIC_DISCUSSIONS_PAYLOAD = {
  entity_type: 'person',
  entity_id: 'p_abraham_lincoln_1809',
  current_revision_id: 12,
  entity_revisions: {
    'narrative.nar_abraham_lincoln_bio': 12,
    'media.med_family_abraham_tad_1865': 12,
  },
  threads: [
    {
      thread_id: 'thr_demo_bio_01',
      entity_type: 'person',
      entity_id: 'p_abraham_lincoln_1809',
      revision_id: 12,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_abraham_lincoln_bio',
        exact: 'sketched his frontier upbringing from Hardin County, Kentucky',
        prefix: 'In December 1859, Abraham Lincoln ',
        suffix: ', through Indiana to Illinois',
        revision_id: 12,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_demo_sidney',
      author_name: 'Sidney Jones',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-03-06T14:15:00Z',
      updated_at: '2026-03-07T09:30:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_demo_bio_01',
          thread_id: 'thr_demo_bio_01',
          author_key: 'usr_demo_sidney',
          author_name: 'Sidney Jones',
          author_role: 'admin',
          body_md:
            'The original manuscript sent to Jesse W. Fell is preserved at the Library of Congress and confirms the February 12, 1809 birth date.',
          is_resolution: false,
          created_at: '2026-03-06T14:15:00Z',
          edited_at: null,
          deleted_at: null,
        },
        {
          comment_id: 'cmt_demo_bio_02',
          thread_id: 'thr_demo_bio_01',
          author_key: 'usr_demo_alex',
          author_name: 'Alex Garcia',
          author_role: 'editor',
          body_md: 'Linked the transcription under Sources so relatives can read the full letter.',
          is_resolution: false,
          created_at: '2026-03-07T09:30:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
    {
      thread_id: 'thr_demo_req_02',
      entity_type: 'person',
      entity_id: 'p_abraham_lincoln_1809',
      revision_id: 12,
      anchor_kind: 'text_quote',
      anchor: {
        kind: 'text_quote',
        field: 'narrative.nar_abraham_lincoln_bio',
        exact: 'Jesse W. Fell',
        prefix: 'through Indiana to Illinois for ',
        suffix: '.',
        revision_id: 12,
      },
      thread_kind: 'research_request',
      status: 'open',
      author_key: 'usr_demo_wei',
      author_name: 'Zhang Wei',
      notify_on_complete: true,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-03-10T16:40:00Z',
      updated_at: '2026-03-10T16:40:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_demo_req_02',
          thread_id: 'thr_demo_req_02',
          author_key: 'usr_demo_wei',
          author_name: 'Zhang Wei',
          author_role: 'viewer',
          body_md: 'Can we confirm whether Jesse W. Fell lived in Bloomington, Illinois in December 1859?',
          is_resolution: false,
          created_at: '2026-03-10T16:40:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
    {
      thread_id: 'thr_demo_photo_03',
      entity_type: 'person',
      entity_id: 'p_abraham_lincoln_1809',
      revision_id: 12,
      anchor_kind: 'media_region',
      anchor: {
        kind: 'media_region',
        media_id: 'med_family_abraham_tad_1865',
        x: 0.06,
        y: 0.26,
        w: 0.23,
        h: 0.4,
        revision_id: 12,
      },
      thread_kind: 'comment',
      status: 'open',
      author_key: 'usr_demo_alex',
      author_name: 'Alex Garcia',
      notify_on_complete: false,
      claimed_by_name: null,
      resolution_summary: null,
      linked_sources: [],
      completion_email_sent_at: null,
      created_at: '2026-03-11T10:05:00Z',
      updated_at: '2026-03-11T10:05:00Z',
      completed_at: null,
      comments: [
        {
          comment_id: 'cmt_demo_photo_03',
          thread_id: 'thr_demo_photo_03',
          author_key: 'usr_demo_alex',
          author_name: 'Alex Garcia',
          author_role: 'editor',
          body_md:
            'Thomas “Tad” Lincoln (age 11) standing beside his father while looking through a photograph album in Alexander Gardner’s studio.',
          is_resolution: false,
          created_at: '2026-03-11T10:05:00Z',
          edited_at: null,
          deleted_at: null,
        },
      ],
    },
  ],
};

const SYNTHETIC_RESEARCH_REQUESTS = [
  {
    thread_id: 'thr_rq_01',
    entity_type: 'person',
    entity_id: 'p_abraham_lincoln_1809',
    revision_id: 12,
    anchor_kind: 'text_quote',
    anchor: {
      kind: 'text_quote',
      field: 'narrative.nar_abraham_lincoln_bio',
      exact: 'sketched his frontier upbringing from Hardin County, Kentucky',
      prefix: '',
      suffix: '',
      revision_id: 12,
    },
    thread_kind: 'research_request',
    status: 'open',
    author_key: 'usr_demo_wei',
    author_name: 'Zhang Wei',
    notify_on_complete: true,
    claimed_by_name: null,
    resolution_summary: null,
    linked_sources: [],
    completion_email_sent_at: null,
    created_at: '2026-03-12T14:20:00Z',
    updated_at: '2026-03-12T14:20:00Z',
    completed_at: null,
    comments: [
      {
        comment_id: 'cmt_rq_01',
        thread_id: 'thr_rq_01',
        author_key: 'usr_demo_wei',
        author_name: 'Zhang Wei',
        author_role: 'viewer',
        body_md:
          'Can we verify the exact page and family number for the Lincoln household in the 1850 Springfield federal census?',
        is_resolution: false,
        created_at: '2026-03-12T14:20:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ],
    entity_title: 'Abraham Lincoln',
    entity_slug: 'abraham-lincoln-1809',
    is_living_linked: false,
    opening_comment_preview:
      'Can we verify the exact page and family number for the Lincoln household in the 1850 Springfield federal census?',
    reply_count: 0,
  },
  {
    thread_id: 'thr_rq_02',
    entity_type: 'person',
    entity_id: 'p_abraham_lincoln_1809',
    revision_id: 12,
    anchor_kind: 'whole_entity',
    anchor: {
      kind: 'whole_entity',
      revision_id: 12,
    },
    thread_kind: 'research_request',
    status: 'in_progress',
    author_key: 'usr_demo_sidney',
    author_name: 'Sidney Jones',
    notify_on_complete: true,
    claimed_by_name: 'Alex Garcia',
    resolution_summary: null,
    linked_sources: [],
    completion_email_sent_at: null,
    created_at: '2026-03-10T09:15:00Z',
    updated_at: '2026-03-11T16:45:00Z',
    completed_at: null,
    comments: [
      {
        comment_id: 'cmt_rq_02',
        thread_id: 'thr_rq_02',
        author_key: 'usr_demo_sidney',
        author_name: 'Sidney Jones',
        author_role: 'admin',
        body_md:
          'Does the 1860 U.S. Federal Census list the value of the Eighth Street property in Springfield?',
        is_resolution: false,
        created_at: '2026-03-10T09:15:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ],
    entity_title: 'Abraham Lincoln',
    entity_slug: 'abraham-lincoln-1809',
    is_living_linked: false,
    opening_comment_preview:
      'Does the 1860 U.S. Federal Census list the value of the Eighth Street property in Springfield?',
    reply_count: 0,
  },
  {
    thread_id: 'thr_rq_03',
    entity_type: 'place',
    entity_id: 'pl_springfield_il',
    revision_id: 11,
    anchor_kind: 'whole_entity',
    anchor: {
      kind: 'whole_entity',
      revision_id: 11,
    },
    thread_kind: 'research_request',
    status: 'answered',
    author_key: 'usr_demo_wei',
    author_name: 'Zhang Wei',
    notify_on_complete: true,
    claimed_by_name: 'Alex Garcia',
    resolution_summary:
      'Confirmed on the 1850 U.S. Federal Census Schedule I, City of Springfield, Sangamon County, Illinois, p. 129A, family 375.',
    linked_sources: [
      {
        id: 'src_census_1850_springfield',
        title: '1850 U.S. Federal Census, Springfield, Sangamon County, Illinois',
        kind: 'source',
      },
    ],
    completion_email_sent_at: '2026-03-08T18:05:00Z',
    created_at: '2026-03-05T13:00:00Z',
    updated_at: '2026-03-08T18:05:00Z',
    completed_at: '2026-03-08T18:05:00Z',
    comments: [
      {
        comment_id: 'cmt_rq_03',
        thread_id: 'thr_rq_03',
        author_key: 'usr_demo_wei',
        author_name: 'Zhang Wei',
        author_role: 'viewer',
        body_md: 'Which Springfield ward appears on the 1850 census schedule?',
        is_resolution: false,
        created_at: '2026-03-05T13:00:00Z',
        edited_at: null,
        deleted_at: null,
      },
    ],
    entity_title: 'Springfield, Sangamon County, Illinois, USA',
    entity_slug: 'springfield-illinois',
    is_living_linked: false,
    opening_comment_preview: 'Which Springfield ward appears on the 1850 census schedule?',
    reply_count: 1,
  },
];

const SYNTHETIC_PRONUNCIATIONS = {
  abraham: {
    phonetic: 'AY-bruh-ham',
    ipa: '/ˈeɪ.brə.hæm/',
    language: 'en-US',
    note: 'Primary stress on the first syllable.',
    source_label: 'General American pronunciation',
  },
  lincoln: {
    phonetic: 'LING-kuhn',
    ipa: '/ˈlɪŋ.kən/',
    language: 'en-US',
    note: 'The second l is silent.',
    source_label: 'Wiktionary (English IPA)',
  },
};

const SYNTHETIC_REVISIONS_PAYLOAD = {
  items: [
    {
      revision_id: 105,
      batch_id: 'batch_1860_census_verify',
      entity_type: 'event',
      entity_id: 'evt_1860_census_springfield_dup',
      parent_revision_id: null,
      action: 'create',
      reverted_revision_id: null,
      author_id: 'agent:census_researcher',
      author_name: 'census_researcher',
      author_type: 'agent',
      summary: 'Add 1860 Sangamon County census household transcription',
      has_primary_source: true,
      change_kind: 'research',
      include_in_digest: true,
      before_json: null,
      after_json: {
        id: 'evt_1860_census_springfield_dup',
        title: '1860 U.S. Census household listing in Springfield',
        scope: 'family',
        category: 'homestead',
        edtf_date: '1860-07-14',
        place_id: 'pl_springfield_il',
        participants: [{ person_id: 'p_abraham_lincoln_1809', role: 'principal' }],
      },
      created_at: '2026-04-12T18:20:00Z',
    },
    {
      revision_id: 104,
      batch_id: 'batch_1860_census_verify',
      entity_type: 'person',
      entity_id: 'p_abraham_lincoln_1809',
      parent_revision_id: 99,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'agent:census_researcher',
      author_name: 'census_researcher',
      author_type: 'agent',
      summary: 'Add 1860 census spelling variant to alternate names',
      has_primary_source: true,
      change_kind: 'research',
      include_in_digest: true,
      before_json: { alt_names: ['A. Lincoln'] },
      after_json: { alt_names: ['A. Lincoln', 'Abram Lincoln'] },
      created_at: '2026-04-12T18:19:50Z',
    },
    {
      revision_id: 103,
      batch_id: null,
      entity_type: 'person',
      entity_id: 'p_abraham_lincoln_1809',
      parent_revision_id: 98,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'user:steward@example.org',
      author_name: 'Sidney Jones',
      author_type: 'human',
      summary: 'Clarify Springfield legal practice note from family letter',
      has_primary_source: false,
      change_kind: 'fix',
      include_in_digest: true,
      before_json: { alt_names: ['A. Lincoln'], birth_edtf: '1809-02-12' },
      after_json: { alt_names: ['A. Lincoln', 'Honest Abe'], birth_edtf: '1809-02-12' },
      created_at: '2026-04-11T15:05:00Z',
    },
    {
      revision_id: 102,
      batch_id: null,
      entity_type: 'place',
      entity_id: 'pl_springfield_il',
      parent_revision_id: 97,
      action: 'update',
      reverted_revision_id: null,
      author_id: 'user:alex@example.com',
      author_name: 'Alex Garcia',
      author_type: 'human',
      summary: 'Verify Sangamon County coordinates',
      has_primary_source: true,
      change_kind: 'research',
      include_in_digest: true,
      before_json: { lat: 39.78 },
      after_json: { lat: 39.8 },
      created_at: '2026-04-10T11:30:00Z',
      review: {
        target_kind: 'revision',
        target_id: '102',
        reviewer_id: 'user:steward@example.org',
        reviewer_name: 'Zhang Wei',
        note: null,
        reviewed_at: '2026-04-10T14:00:00Z',
      },
    },
  ],
  next_cursor: null,
  total: 4,
  batches: {
    batch_1860_census_verify: {
      batch_id: 'batch_1860_census_verify',
      batch_group_id: null,
      change_kind: 'research',
      title: 'Import 1860 Springfield census household records',
      notes: 'Cross-checked NARA M653 Roll 226 page 113.',
      include_in_digest: true,
      revision_count: 2,
      author_id: 'agent:census_researcher',
      author_name: 'census_researcher',
      author_type: 'agent',
      reverted_at: null,
      updated_at: null,
      updated_by: null,
      created_at: '2026-04-12T18:19:50Z',
    },
  },
};

async function waitForImagesLoaded(page) {
  await page.evaluate(async () => {
    const imgs = [...document.querySelectorAll('img')];
    await Promise.all(
      imgs.map((img) => {
        if (img.complete) {
          return Promise.resolve();
        }
        return new Promise((resolve) => {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
          setTimeout(resolve, 4000);
        });
      })
    );
  });
}

export const SCREENSHOT_MANIFEST = [
  {
    id: 'sign-in-gate',
    filename: 'sign-in-gate.png',
    mode: 'private-invite-gate',
    route: '/invite/demo-family-pass-2026',
    waitForSelector: 'button:has-text("Open family archive"), a:has-text("Open family archive")',
    prepare: async (page) => {
      await page.waitForSelector('text=Send sign-in link', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('text=Sign in with Google', { state: 'visible', timeout: 10_000 });
      await page.evaluate(() => {
        const card = document.querySelector('main, [class*="gate-card"], [class*="auth-card"]');
        if (card) {
          const rect = card.getBoundingClientRect();
          const overflow = rect.bottom - window.innerHeight + 20;
          if (overflow > 0) {
            window.scrollTo(0, overflow);
          }
        } else {
          window.scrollTo(0, 80);
        }
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'navigation-and-shortcuts',
    filename: 'navigation-and-shortcuts.png',
    mode: 'static',
    route: '/',
    waitForSelector: 'button:has-text("Guide")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Guide', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Keyboard Shortcuts' }).click();
      await page.waitForSelector('h2:has-text("Keyboard Shortcuts")', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'global-search',
    filename: 'global-search.png',
    mode: 'static',
    route: '/',
    waitForSelector: 'button[aria-label*="Search"]',
    prepare: async (page) => {
      await page.locator('button[aria-label*="Search"]').first().click();
      const input = page.getByRole('combobox', { name: 'Search the archive' });
      await input.waitFor({ state: 'visible', timeout: 10_000 });
      await input.fill('Springfield');
      await page.waitForSelector('[aria-label="Selected result preview"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'interactive-tutorials',
    filename: 'interactive-tutorials.png',
    mode: 'static',
    route: '/',
    waitForSelector: 'button:has-text("Guide")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Guide', exact: true }).click();
      await page.getByRole('menuitem', { name: /Interactive Tutorials/i }).click();
      await page.waitForSelector('h2:has-text("Kinloom Archive Guide")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'people-directory',
    filename: 'people-directory.png',
    mode: 'static',
    route: '/?branch=lincoln',
    waitForSelector: 'text=View branch in Family Tree',
    prepare: async (page) => {
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'person-profile',
    filename: 'person-profile.png',
    mode: 'static',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Family & Residences")',
    prepare: async (page) => {
      await page.getByRole('button', { name: /Family & Residences/i }).click();
      await page.waitForSelector('text=Also recorded as:', { state: 'visible', timeout: 10_000 });
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'evidence-legend',
    filename: 'evidence-legend.png',
    mode: 'static',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: '#person-timeline',
    prepare: async (page) => {
      await page.getByRole('button', { name: /How we weigh evidence/i }).click();
      await page.waitForSelector('text=Inspect full Source Registry', { state: 'visible', timeout: 10_000 });
      await page.evaluate(() => {
        const el = document.querySelector('#person-timeline');
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 68;
          window.scrollTo(0, Math.max(0, top));
        }
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'photo-and-scan-viewer',
    filename: 'photo-and-scan-viewer.png',
    mode: 'static',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: '#person-media',
    prepare: async (page) => {
      const scanBtn = page
        .locator('#person-media button')
        .filter({ hasText: /1860 U\.S\. Federal Census/i })
        .first();
      await scanBtn.scrollIntoViewIfNeeded();
      await scanBtn.click();
      await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 10_000 });
      await waitForImagesLoaded(page);
      const rulerBtn = page.getByRole('button', { name: /Reading Ruler/i });
      if (await rulerBtn.isVisible()) {
        await rulerBtn.click();
      }
      const zoomInBtn = page.getByRole('button', { name: 'Zoom in', exact: true });
      if (await zoomInBtn.isVisible()) {
        await zoomInBtn.click();
      }
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'place-profile',
    filename: 'place-profile.png',
    mode: 'static',
    route: '/place/hingham-massachusetts',
    waitForSelector: 'h2:has-text("Historical Profile")',
    prepare: async (page) => {
      await waitForImagesLoaded(page);
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'migration-map',
    filename: 'migration-map.png',
    mode: 'static',
    route: '/map?person=abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Play Route")',
    prepare: async (page) => {
      await page.waitForSelector('canvas', { state: 'visible', timeout: 10_000 });
      const nextBtn = page.getByRole('button', { name: /Next/i });
      if (await nextBtn.isVisible()) {
        await nextBtn.click();
        await page.waitForTimeout(400);
        await nextBtn.click();
      }
      await page.waitForSelector('[aria-label="Selected stop details"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(600);
    },
  },
  {
    id: 'time-explorer',
    filename: 'time-explorer.png',
    mode: 'static',
    route: '/time?year=1860',
    waitForSelector: 'h1:has-text("Historical Snapshot 1860")',
    prepare: async (page) => {
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'family-tree',
    filename: 'family-tree.png',
    mode: 'static',
    route: '/tree',
    waitForSelector: '[aria-label="Family tree view controls"]',
    prepare: async (page) => {
      const chartBtn = page.getByRole('button', { name: 'Chart', exact: true });
      if (await chartBtn.isVisible()) {
        await chartBtn.click();
      }
      await page.waitForTimeout(350);
    },
  },
  {
    id: 'archival-wall-print',
    filename: 'archival-wall-print.png',
    mode: 'static',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Wall Print")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Wall Print', exact: true }).click();
      await page.waitForSelector('button:has-text("Download SVG")', { state: 'visible', timeout: 15_000 });
      await page.waitForSelector('text=Ready to export', { state: 'visible', timeout: 15_000 });
      await waitForImagesLoaded(page);
      await page.waitForTimeout(350);
    },
  },
  {
    id: 'kinship-finder',
    filename: 'kinship-finder.png',
    mode: 'static',
    route: '/kinship?from=abraham-lincoln-1809&to=dennis-friend-hanks',
    waitForSelector: 'text=Highlight Path in Tree',
    prepare: async (page) => {
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'evidence-and-sources',
    filename: 'evidence-and-sources.png',
    mode: 'static',
    route: '/evidence?tab=citations',
    waitForSelector: 'text=Source Registry',
    prepare: async (page) => {
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'source-reader',
    filename: 'source-reader.png',
    mode: 'static',
    route: '/evidence?tab=citations',
    waitForSelector: 'text=Source Registry',
    prepare: async (page) => {
      const filterInput = page.getByLabel('Filter archival sources');
      await filterInput.fill('1850 U.S. Federal Census');
      await page.waitForTimeout(200);
      await page.getByRole('button', { name: 'Open Source Reader →', exact: true }).first().click();
      await page.waitForSelector('dialog[aria-label="Source Reader"]', {
        state: 'visible',
        timeout: 10_000,
      });
      const sideBySideBtn = page.getByRole('button', { name: 'Side-by-Side', exact: true });
      await sideBySideBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await sideBySideBtn.click();
      await waitForImagesLoaded(page);
      await page.waitForTimeout(350);
    },
  },
  {
    id: 'share-and-invite',
    filename: 'share-and-invite.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: '[data-testid="topbar-share-desktop-btn"], [data-testid="share-page-btn"]',
    prepare: async (page) => {
      const shareBtn = page
        .locator('[data-testid="topbar-share-desktop-btn"], [data-testid="share-page-btn"]')
        .first();
      await shareBtn.click();
      await page.waitForSelector('[data-testid="share-invite-modal"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('text=Family Guest Pass', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('button:has-text("Copy Link"):not([disabled])', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'calendar-subscription',
    filename: 'calendar-subscription.png',
    mode: 'editor',
    route: '/',
    waitForSelector: '[data-testid="index-subscribe-calendar-btn"]',
    prepare: async (page) => {
      const calBtn = page.locator('[data-testid="index-subscribe-calendar-btn"]');
      await calBtn.scrollIntoViewIfNeeded();
      await calBtn.click();
      await page.waitForSelector('[data-testid="subscribe-calendar-modal"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('text=Personal Subscription Link', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('button:has-text("Create New Link")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'family-notes',
    filename: 'family-notes.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Family Notes")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Family Notes', exact: true }).click();
      await page.waitForSelector('h2:has-text("Family Notes")', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('text=Post Note', { state: 'visible', timeout: 10_000 });
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'discussion-mode',
    filename: 'discussion-mode.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809?discussion=1',
    waitForSelector: 'aside[aria-label="Family discussions margin"]',
    prepare: async (page) => {
      await page.waitForSelector('#discussion-thread-thr_demo_bio_01', { state: 'visible', timeout: 10_000 });
      await page.evaluate(() => {
        const el =
          document.querySelector('section[aria-label="Family discussion controls"]') ??
          document.querySelector('#person-narrative') ??
          document.querySelector('aside[aria-label="Family discussions margin"]');
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 68;
          window.scrollTo(0, Math.max(0, top));
        }
      });
      await waitForImagesLoaded(page);
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'photo-annotations',
    filename: 'photo-annotations.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809?discussion=1&thread=thr_demo_photo_03',
    waitForSelector: 'dialog[open]',
    prepare: async (page) => {
      await page.waitForSelector('text=Photo Annotations', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('button:has-text("Mark area on photo")', {
        state: 'visible',
        timeout: 10_000,
      });
      await waitForImagesLoaded(page);
      await page.evaluate(() => {
        const drawer = document.querySelector('aside[aria-label="Archival folio details"]');
        if (drawer) {
          drawer.scrollTop = drawer.scrollHeight;
        }
      });
      await page.waitForTimeout(350);
    },
  },
  {
    id: 'research-questions',
    filename: 'research-questions.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809?discussion=1',
    waitForSelector: 'aside[aria-label="Family discussions margin"]',
    prepare: async (page) => {
      const commentSectionBtn = page.getByRole('button', { name: /Comment on section/i }).first();
      await commentSectionBtn.click();
      await page.waitForSelector('article[aria-label="New discussion draft"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page
        .getByRole('group', { name: 'Note type' })
        .getByRole('button', { name: 'Research Request' })
        .click();
      await page
        .locator('article[aria-label="New discussion draft"] textarea')
        .fill('Can we verify the 1850 Sangamon County census page number for this household?');
      await page.waitForSelector('text=Notify me by email when answered', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.evaluate(() => {
        const el =
          document.querySelector('section[aria-label="Family discussion controls"]') ??
          document.querySelector('#person-narrative') ??
          document.querySelector('aside[aria-label="Family discussions margin"]');
        if (el) {
          const top = el.getBoundingClientRect().top + window.scrollY - 68;
          window.scrollTo(0, Math.max(0, top));
        }
      });
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'research-queue',
    filename: 'research-queue.png',
    mode: 'editor',
    route: '/research',
    waitForSelector: 'h1:has-text("Research Queue")',
    prepare: async (page) => {
      await page.getByRole('tab', { name: /^In Progress/ }).click();
      await page.waitForSelector('button:has-text("Complete & Notify")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.getByRole('button', { name: 'Complete & Notify', exact: true }).first().click();
      await page.waitForSelector('button:has-text("Complete & Send Email")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page
        .getByLabel('Findings & resolution summary')
        .fill('Confirmed on the 1860 U.S. Federal Census, Springfield, Sangamon County, Illinois, p. 113.');
      const sourceSearch = page.getByPlaceholder('Search archive sources to attach…');
      await sourceSearch.fill('1860 U.S. Federal Census');
      const firstMatch = page.locator('ul[aria-label="Matching archive sources"] button').first();
      await firstMatch.waitFor({ state: 'visible', timeout: 10_000 });
      await firstMatch.click();
      await sourceSearch.fill('1860 U.S. Federal Census');
      await page.waitForTimeout(300);
    },
  },
  {
    id: 'add-person-or-family-link',
    filename: 'add-person-or-family-link.png',
    mode: 'editor',
    route: '/',
    waitForSelector: 'button:has-text("+ Add Person")',
    prepare: async (page) => {
      await page.getByRole('button', { name: '+ Add Person', exact: true }).click();
      await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 10_000 });
      await page.getByLabel('Given name').fill('Martha');
      await page.getByLabel('Surname').fill('Morgan');
      await page.getByLabel('Birth date (optional)').fill('about 1842');
      await page.waitForSelector('text=✓ About 1842', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'add-event-or-place',
    filename: 'add-event-or-place.png',
    mode: 'editor',
    route: '/',
    waitForSelector: 'button:has-text("+ Add Person")',
    prepare: async (page) => {
      await page.getByRole('button', { name: '+ Add Person', exact: true }).click();
      const dialog = page.locator('dialog[open]');
      await dialog.waitFor({ state: 'visible', timeout: 10_000 });
      await dialog.getByRole('tab', { name: 'Event', exact: true }).click();
      await dialog.getByLabel('Event title').fill('1850 Springfield Federal Census');
      await dialog.getByLabel('Date').fill('1850-06');
      await dialog.getByLabel('Primary person').selectOption('p_abraham_lincoln_1809');
      await dialog.getByLabel('Place').selectOption('pl_springfield_il');
      await dialog
        .getByLabel('Summary')
        .fill('Household recorded on Schedule I, City of Springfield, p. 129A.');
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'edit-records-and-conflicts',
    filename: 'edit-records-and-conflicts.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Edit")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('button:has-text("Save Changes")', { state: 'visible', timeout: 10_000 });
      const birthInput = page.getByLabel('Birth date (optional)');
      await birthInput.fill('about 1809');
      await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
      await page.waitForSelector('section[aria-label="Edit conflict resolution"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'uncertain-dates',
    filename: 'uncertain-dates.png',
    mode: 'editor',
    route: '/',
    waitForSelector: 'button:has-text("+ Add Person")',
    prepare: async (page) => {
      await page.getByRole('button', { name: '+ Add Person', exact: true }).click();
      await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 10_000 });
      await page.getByLabel('Given name').fill('Sidney');
      await page.getByLabel('Surname').fill('Jones');
      await page.getByLabel('Living person').check();
      await page.waitForSelector('[data-testid="living-privacy-shield"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.getByLabel('Birth date (optional)').fill('about 1984');
      await page.waitForSelector('text=✓ About 1984', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'upload-media',
    filename: 'upload-media.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button:has-text("Add Photo")',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Add Photo', exact: true }).click();
      await page.waitForSelector('dialog[aria-label="Upload photo or document"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.getByLabel('Type of item').selectOption('record_scan');
      await page.getByLabel('Caption').fill('1860 Springfield federal census household page');
      await page.getByLabel('Approximate date (optional)').fill('about 1860');
      await page.waitForSelector('text=✓ About 1860', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'pronunciations',
    filename: 'pronunciations.png',
    mode: 'editor',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: 'button[aria-label*="Edit pronunciation"], button:has-text("+ Add pronunciation")',
    prepare: async (page) => {
      const pronBtn = page
        .locator('button[aria-label*="Edit pronunciation"], button:has-text("+ Add pronunciation")')
        .first();
      await pronBtn.click();
      const dialog = page.locator('dialog[open]');
      await dialog.waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForSelector('dialog[open] [data-testid="pronunciation-token-chips"]', {
        state: 'visible',
        timeout: 10_000,
      });
      const lincolnChip = dialog.locator('[data-testid="pronunciation-token-chips"] button').last();
      await lincolnChip.click();
      await dialog.locator('button:has-text("Save for all")').waitFor({ state: 'visible', timeout: 10_000 });
      await page.evaluate(() => {
        const dialogEl = document.querySelector('dialog[open]');
        const chips = dialogEl?.querySelector('[data-testid="pronunciation-token-chips"]');
        const fieldset = chips?.closest('fieldset');
        const preview = dialogEl?.querySelector('[data-testid="person-live-preview"]');
        if (fieldset) {
          let scroller = fieldset.parentElement;
          while (scroller && scroller !== dialogEl) {
            const ov = getComputedStyle(scroller).overflowY;
            if ((ov === 'auto' || ov === 'scroll') && scroller.scrollHeight > scroller.clientHeight) {
              break;
            }
            scroller = scroller.parentElement;
          }
          if (scroller) {
            const sRect = scroller.getBoundingClientRect();
            const fRect = fieldset.getBoundingClientRect();
            const pHeight = preview ? preview.getBoundingClientRect().height + 16 : 96;
            scroller.scrollTop = Math.max(0, scroller.scrollTop + (fRect.top - sRect.top) - pHeight);
          }
        }
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'revision-history-and-revert',
    filename: 'revision-history-and-revert.png',
    mode: 'editor',
    route: '/changes',
    waitForSelector: 'h1:has-text("Revision History")',
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Family Editors', exact: true }).click();
      await page.waitForSelector('button:has-text("View Diff")', { state: 'visible', timeout: 10_000 });
      await page.getByRole('button', { name: 'View Diff', exact: true }).first().click();
      await page.waitForSelector('[aria-label="Field differences"]', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'mark-as-reviewed',
    filename: 'mark-as-reviewed.png',
    mode: 'editor',
    route: '/changes',
    waitForSelector: 'h1:has-text("Revision History")',
    prepare: async (page) => {
      const needsReviewBtn = page.getByRole('button', { name: /^Needs review \(\d+\)$/ });
      await needsReviewBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await needsReviewBtn.click();
      await page.waitForSelector('text=Possible duplicate event detected:', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('button:has-text("Mark as Reviewed")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'admin-members-and-roles',
    filename: 'admin-members-and-roles.png',
    mode: 'admin',
    route: '/admin',
    waitForSelector: '#admin-members-heading',
    prepare: async (page) => {
      await page.waitForSelector('table', { state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(250);
    },
  },
  ...PHASE4_SCREENSHOT_SPECS,
];

function stripExternalFonts(html) {
  return html.replace(
    /<link\b[^>]*href=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com[^"']*["'][^>]*>\s*/gi,
    ''
  );
}

function injectHttpBackendMeta(rawHtml, { allPlugins = false } = {}) {
  const clean = stripExternalFonts(rawHtml);
  const tags = [];
  if (!/name\s*=\s*["']kinloom-backend["']/i.test(clean)) {
    tags.push('<meta name="kinloom-backend" content="http" />');
  }
  if (allPlugins && !/name\s*=\s*["']kinloom-all-plugins["']/i.test(clean)) {
    tags.push('<meta name="kinloom-all-plugins" content="true" />');
  }
  if (tags.length === 0) {
    return clean;
  }
  const joined = tags.join('\n  ');
  if (/<\/head>/i.test(clean)) {
    return clean.replace(/<\/head>/i, `  ${joined}\n</head>`);
  }
  return `${joined}\n${clean}`;
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function resolveSafeFile(rootDir, pathname) {
  const normalizedRoot = path.resolve(rootDir);
  const candidate = path.resolve(normalizedRoot, pathname.replace(/^\/+/, ''));
  if (candidate === normalizedRoot || !candidate.startsWith(`${normalizedRoot}${path.sep}`)) {
    return null;
  }
  return candidate;
}

function buildAuthPayload(mode) {
  if (mode === 'private-invite-gate') {
    return {
      session: {
        authenticated: false,
        principal_kind: 'anonymous',
      },
      capabilities: {
        canEdit: false,
        canUploadMedia: false,
        hasRevisionHistory: false,
        hasTalk: false,
        canManageSite: false,
        canCreateInvites: false,
        canReadArchive: false,
        hasReadings: false,
        hasMediaChecklist: false,
      },
      authProviders: { google: true, magicLink: true },
    };
  }
  if (mode === 'admin' || mode === 'admin-plugins') {
    const withPlugins = mode === 'admin-plugins';
    return {
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'steward@example.org',
        displayName: 'Sidney Jones',
        role: 'admin',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: true,
        canCreateInvites: true,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: true,
        ...(withPlugins
          ? {
              hasMcp: true,
              mcpAuthMode: 'oauth',
              mcpEndpointUrl: 'https://archive.example.org/mcp',
            }
          : {}),
      },
      authProviders: { google: true, magicLink: true },
    };
  }
  if (mode === 'editor' || mode === 'editor-plugins') {
    const withPlugins = mode === 'editor-plugins';
    return {
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'alex@example.com',
        displayName: 'Alex Garcia',
        role: 'editor',
      },
      capabilities: {
        canEdit: true,
        canUploadMedia: true,
        hasRevisionHistory: true,
        hasTalk: true,
        canManageSite: false,
        canCreateInvites: true,
        canReadArchive: true,
        hasReadings: true,
        hasMediaChecklist: true,
        ...(withPlugins
          ? {
              hasMcp: true,
              mcpAuthMode: 'oauth',
              mcpEndpointUrl: 'https://archive.example.org/mcp',
            }
          : {}),
      },
      authProviders: { google: true, magicLink: true },
    };
  }
  return null;
}

async function startDemoCaptureServer(mode) {
  const indexHtmlPath = path.join(DEMO_DIST_DIR, 'index.html');
  const archiveJsonPath = path.join(DEMO_DIST_DIR, 'data', 'archive.json');
  const configYamlPath = path.join(DEMO_DIR, 'data', 'kinloom.config.yaml');
  const rawIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  const archiveBundle = JSON.parse(fs.readFileSync(archiveJsonPath, 'utf8'));
  const baseSiteConfig = parseKinloomConfigYaml(fs.readFileSync(configYamlPath, 'utf8'));
  const siteConfig =
    mode === 'private-invite-gate'
      ? {
          ...baseSiteConfig,
          site: {
            ...baseSiteConfig.site,
            description: 'Public-domain Lincoln & Todd family history archive (1622–1985).',
          },
          privacy: {
            ...baseSiteConfig.privacy,
            mode: 'private',
          },
        }
      : mode === 'editor' || mode === 'editor-plugins'
        ? {
            ...baseSiteConfig,
            privacy: {
              ...baseSiteConfig.privacy,
              mode: 'private',
            },
          }
        : baseSiteConfig;
  const allPlugins = mode === 'editor-plugins' || mode === 'admin-plugins';
  const htmlToServe =
    mode === 'static'
      ? stripExternalFonts(rawIndexHtml)
      : injectHttpBackendMeta(rawIndexHtml, { allPlugins });
  const authPayload = buildAuthPayload(mode);

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (mode !== 'static' && pathname.startsWith('/api/')) {
      if (pathname === '/api/bootstrap' || pathname === '/api/site-config') {
        sendJson(res, 200, {
          siteConfig,
          authenticated: Boolean(authPayload?.session?.authenticated),
          enabledServerPlugins: [],
          ...authPayload,
          pronunciations: { ...SYNTHETIC_PRONUNCIATIONS, ...(archiveBundle.pronunciations ?? {}) },
        });
        return;
      }
      if (pathname === '/api/auth/me') {
        sendJson(res, 200, authPayload);
        return;
      }
      if (pathname.startsWith('/api/auth/invite/') && pathname.endsWith('/preview')) {
        sendJson(res, 200, {
          status: 'active',
          label: 'Spring Reunion Guest Pass',
          expires_at: '2026-06-20T12:00:00Z',
        });
        return;
      }
      if (pathname === '/api/invites/personal') {
        sendJson(res, 200, {
          share_url:
            'https://archive.example.com/invite/demo-family-pass-2026?next=%2Fperson%2Fabraham-lincoln-1809',
          invite: SYNTHETIC_ADMIN_INVITES[0],
        });
        return;
      }
      if (pathname === '/api/og/preview-key') {
        sendJson(res, 200, { key: null, query_param: 'og' });
        return;
      }
      if (pathname === '/api/calendar/token' || pathname === '/api/calendar/token/rotate') {
        sendJson(res, 200, {
          token: 'demo-personal-calendar-link',
          feed_url:
            'https://archive.example.com/api/calendar/milestones.ics?token=demo-personal-calendar-link',
          webcal_url:
            'webcal://archive.example.com/api/calendar/milestones.ics?token=demo-personal-calendar-link',
        });
        return;
      }
      if (pathname === '/api/bundle') {
        if (mode === 'private-invite-gate') {
          sendJson(res, 401, { error: 'Authentication required' });
          return;
        }
        const payload =
          mode === 'editor' || mode === 'editor-plugins'
            ? {
                ...archiveBundle,
                meta: {
                  ...archiveBundle.meta,
                  build_mode: 'private',
                },
              }
            : archiveBundle;
        sendJson(res, 200, payload);
        return;
      }
      if (handlePhase4MockApi(pathname, req, res, sendJson)) {
        return;
      }
      if (pathname === '/api/admin/users') {
        sendJson(res, 200, { users: SYNTHETIC_ADMIN_USERS });
        return;
      }
      if (pathname === '/api/admin/invites') {
        sendJson(res, 200, { invites: SYNTHETIC_ADMIN_INVITES });
        return;
      }
      if (pathname === '/api/admin/agent-tokens') {
        sendJson(res, 200, { tokens: SYNTHETIC_AGENT_TOKENS });
        return;
      }
      if (pathname === '/api/admin/plugin-settings') {
        sendJson(res, 200, { plugins: [] });
        return;
      }
      if (pathname === '/api/admin/updates') {
        sendJson(res, 200, {
          current_version: '0.168.0',
          latest_version: '0.168.0',
          update_available: false,
          last_checked_at: '2026-03-14T18:00:00Z',
          policy: { auto_update: false, auto_backup: true, channel: 'stable' },
          checkpoints: [],
          releases: [],
        });
        return;
      }
      if (
        pathname === '/api/discussions/research-requests/counts' ||
        pathname === '/api/research-requests/counts'
      ) {
        sendJson(res, 200, { counts: { all: 3, open: 1, in_progress: 1, answered: 1 } });
        return;
      }
      if (pathname === '/api/research-requests') {
        const statusFilter = reqUrl.searchParams.get('status');
        const filtered = statusFilter
          ? SYNTHETIC_RESEARCH_REQUESTS.filter((item) => item.status === statusFilter)
          : SYNTHETIC_RESEARCH_REQUESTS;
        sendJson(res, 200, {
          items: filtered,
          counts: { all: 3, open: 1, in_progress: 1, answered: 1 },
        });
        return;
      }
      if (pathname === '/api/discussions/preferences') {
        sendJson(res, 200, { research_email_opt_out: false });
        return;
      }
      if (pathname.startsWith('/api/discussions/person/')) {
        sendJson(res, 200, SYNTHETIC_DISCUSSIONS_PAYLOAD);
        return;
      }
      if (pathname.startsWith('/api/talk/')) {
        sendJson(res, 200, { comments: SYNTHETIC_TALK_COMMENTS });
        return;
      }
      if (pathname === '/api/pronunciations') {
        sendJson(res, 200, { pronunciations: SYNTHETIC_PRONUNCIATIONS });
        return;
      }
      if (pathname === '/api/entities/person/p_abraham_lincoln_1809') {
        const abe =
          archiveBundle.people.find((p) => p.id === 'p_abraham_lincoln_1809') ?? archiveBundle.people[0];
        if (req.method === 'PUT') {
          sendJson(res, 409, {
            error: {
              code: 'OPTIMISTIC_CONFLICT',
              message: 'Entity person/p_abraham_lincoln_1809 was modified by another editor.',
              details: {
                kind: 'conflict',
                entity_type: 'person',
                entity_id: 'p_abraham_lincoln_1809',
                expected_parent_revision_id: 12,
                server_revision_id: 13,
                server_entity: {
                  ...abe,
                  birth_edtf: '1809-02-12',
                  alt_names: ['A. Lincoln', 'Honest Abe'],
                },
                server_deleted_at: null,
                last_author_name: 'Sidney Jones',
                last_updated_at: '2026-04-12T18:10:00Z',
                diff: {
                  fields: [
                    { path: 'birth_edtf', kind: 'changed', before: '1809-02-12', after: '1809~' },
                    {
                      path: 'alt_names',
                      kind: 'changed',
                      before: ['A. Lincoln', 'Honest Abe'],
                      after: ['A. Lincoln'],
                    },
                  ],
                  addedCount: 0,
                  removedCount: 0,
                  changedCount: 2,
                  hasChanges: true,
                },
              },
            },
          });
          return;
        }
        sendJson(res, 200, {
          entity: abe,
          current_revision_id: 12,
          has_primary_source: true,
          deleted_at: null,
          updated_at: '2026-04-12T18:00:00Z',
        });
        return;
      }
      if (pathname === '/api/revisions') {
        const authorFilter = reqUrl.searchParams.get('author_type');
        const kindFilter = reqUrl.searchParams.get('change_kind');
        const entityType = reqUrl.searchParams.get('entity_type');
        const entityId = reqUrl.searchParams.get('entity_id');
        let items = SYNTHETIC_REVISIONS_PAYLOAD.items;
        if (authorFilter) {
          items = items.filter((item) => item.author_type === authorFilter);
        }
        if (kindFilter) {
          items = items.filter((item) => item.change_kind === kindFilter);
        }
        if (entityType && entityId) {
          items = items.filter((item) => item.entity_type === entityType && item.entity_id === entityId);
        }
        sendJson(res, 200, {
          ...SYNTHETIC_REVISIONS_PAYLOAD,
          items,
          total: items.length,
        });
        return;
      }
      if (pathname === '/api/auth/me/onboarding' || pathname === '/api/onboarding/state') {
        sendJson(res, 200, {
          state: {
            schema_version: 1,
            checklist_visibility: 'dismissed',
            completed_step_ids: [],
            skipped_step_ids: [],
            completed_chapter_ids: [],
            tutorial_modal_dismissed_at: '2026-03-01T00:00:00Z',
            checklist_dismissed_at: '2026-03-01T00:00:00Z',
            last_seen_version: '0.168.0',
            updated_at: '2026-03-01T00:00:00Z',
          },
          is_first_login: false,
          should_auto_open_tutorial_modal: false,
        });
        return;
      }
      if (pathname === '/api/observability/config') {
        sendJson(res, 200, { enabled: false, public_badges_enabled: false, record_spa_beacons: false });
        return;
      }
      sendJson(res, 200, {});
      return;
    }

    const staticCandidate = pathname !== '/' ? resolveSafeFile(DEMO_DIST_DIR, pathname) : null;
    if (staticCandidate && fs.existsSync(staticCandidate) && fs.statSync(staticCandidate).isFile()) {
      const ext = path.extname(staticCandidate).toLowerCase();
      res.writeHead(200, {
        'content-type': STATIC_CONTENT_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(fs.readFileSync(staticCandidate));
      return;
    }

    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(htmlToServe);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function ensureDemoBuilt() {
  if (fs.existsSync(path.join(DEMO_DIST_DIR, 'index.html'))) {
    return;
  }
  console.log('Building @kinloom/demo before capturing screenshots...');
  const res = spawnSync('npm', ['run', 'build', '--workspace=@kinloom/demo'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    throw new Error(`@kinloom/demo build failed with status ${res.status}`);
  }
}

async function captureAll({ onlyIds = null } = {}) {
  ensureDemoBuilt();
  fs.mkdirSync(IMAGES_OUT_DIR, { recursive: true });

  const entries = onlyIds ? SCREENSHOT_MANIFEST.filter((item) => onlyIds.has(item.id)) : SCREENSHOT_MANIFEST;

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'],
  });

  try {
    for (const entry of entries) {
      const server = await startDemoCaptureServer(entry.mode);
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 2,
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();

      await page.addInitScript(() => {
        window.localStorage.setItem('kinloom:theme', 'light');
        window.localStorage.setItem('kinloom_theme', 'light');
        window.localStorage.setItem('kinloom-theme', 'light');
        document.documentElement.setAttribute('data-theme', 'light');
      });

      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (url.startsWith(server.origin) || url.startsWith('data:') || url.startsWith('blob:')) {
          await route.continue();
          return;
        }
        await route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
      });

      try {
        await page.goto(`${server.origin}${entry.route}`, {
          waitUntil: 'domcontentloaded',
          timeout: 20_000,
        });
        await page.evaluate(() => {
          document.documentElement.setAttribute('data-theme', 'light');
        });
        await page.waitForSelector(entry.waitForSelector, { state: 'visible', timeout: 15_000 });
        if (entry.prepare) {
          await entry.prepare(page);
        }
        await page.evaluate(async () => {
          if (document.fonts?.ready) {
            await document.fonts.ready;
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });

        const outPath = path.join(IMAGES_OUT_DIR, entry.filename);
        await page.screenshot({
          path: outPath,
          type: 'png',
          animations: 'disabled',
          fullPage: false,
        });
        const stat = fs.statSync(outPath);
        console.log(`Captured ${entry.filename} (${(stat.size / 1024).toFixed(1)} KiB) from ${entry.route}`);
      } finally {
        await context.close();
        await server.close();
      }
    }
  } finally {
    await browser.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isMain) {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const onlyIds = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').filter(Boolean)) : null;
  captureAll({ onlyIds }).catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
