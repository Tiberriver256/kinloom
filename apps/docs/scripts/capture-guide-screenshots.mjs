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
import {
  handlePhase4MockApi,
  PHASE4_SCREENSHOT_SPECS,
  WORKSPACE_MOCK_VERSIONS,
} from './phase4-capture-specs.mjs';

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
          const controller = new AbortController();
          const settle = () => {
            clearTimeout(timer);
            controller.abort();
            resolve();
          };
          const timer = setTimeout(settle, 4000);
          img.addEventListener('load', settle, { once: true, signal: controller.signal });
          img.addEventListener('error', settle, { once: true, signal: controller.signal });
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
    fullPage: true,
    waitForSelector: 'button:has-text("Browse as read-only guest"), a:has-text("Browse as read-only guest")',
    prepare: async (page) => {
      await page.waitForSelector('text=Send sign-in link', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('text=Sign in with Google', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('[class*="private-archive-gate-preview"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await waitForImagesLoaded(page);
      await page.waitForTimeout(250);
    },
  },
  {
    id: 'mobile-navigation-and-menu',
    filename: 'mobile-navigation-and-menu.png',
    mode: 'static',
    route: '/',
    customCapture: async (browser, outPath) => {
      const capturePhone = async (mode, openMenu) => {
        const [server, context] = await Promise.all([
          startDemoCaptureServer(mode),
          browser.newContext({
            viewport: { width: 390, height: 700 },
            deviceScaleFactor: 2,
            hasTouch: true,
            colorScheme: 'light',
            reducedMotion: 'reduce',
          }),
        ]);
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
          await page.goto(`${server.origin}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
          await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
          if (openMenu) {
            const btn = page.locator('button[aria-label="Archive menu"]').first();
            await btn.waitFor({ state: 'visible', timeout: 15_000 });
            await btn.click();
            await page.waitForSelector('[aria-label="Appearance"]', { state: 'visible', timeout: 10_000 });
          } else {
            await page.waitForSelector('button[aria-label^="Account menu"]', {
              state: 'visible',
              timeout: 15_000,
            });
          }
          await page.evaluate(async () => {
            if (document.fonts?.ready) {
              await document.fonts.ready;
            }
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          });
          await page.waitForTimeout(250);
          const rects = await page.evaluate(() => {
            const acct = document.querySelector('button[aria-label^="Account menu"]');
            const nav = document.querySelector('nav[aria-label="Primary navigation"], [class*="nav-links"]');
            const box = (el) => {
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { top: r.top, left: r.left, width: r.width, height: r.height };
            };
            return { acct: box(acct), nav: box(nav) };
          });
          const png = await page.screenshot({ type: 'png', animations: 'disabled', fullPage: false });
          return { png, rects };
        } finally {
          await Promise.all([context.close(), server.close()]);
        }
      };

      const [left, right, composeCtx] = await Promise.all([
        capturePhone('editor', false),
        capturePhone('static', true),
        browser.newContext({
          viewport: { width: 1280, height: 780 },
          deviceScaleFactor: 2,
          colorScheme: 'light',
          reducedMotion: 'reduce',
        }),
      ]);
      const composePage = await composeCtx.newPage();
      try {
        const leftData = `data:image/png;base64,${left.png.toString('base64')}`;
        const rightData = `data:image/png;base64,${right.png.toString('base64')}`;
        const scale = 374 / 390;
        const acctRing = left.rects.acct
          ? `top:${(left.rects.acct.top * scale - 3).toFixed(1)}px;left:${(left.rects.acct.left * scale - 3).toFixed(1)}px;width:${(left.rects.acct.width * scale + 6).toFixed(1)}px;height:${(left.rects.acct.height * scale + 6).toFixed(1)}px;`
          : '';
        const navRing = left.rects.nav
          ? `top:${(left.rects.nav.top * scale - 2).toFixed(1)}px;left:${(left.rects.nav.left * scale + 4).toFixed(1)}px;width:${(left.rects.nav.width * scale - 8).toFixed(1)}px;height:${(left.rects.nav.height * scale + 4).toFixed(1)}px;`
          : '';
        await composePage.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 780px;
    background: #faf6ee;
    color: #23272e;
    font-family: "Inter", "Noto Sans", system-ui, -apple-system, sans-serif;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 20px 44px 22px;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 44px;
    align-items: start;
  }
  .panel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
  }
  .caption-row {
    width: 410px;
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }
  .badge {
    width: 26px;
    height: 26px;
    border-radius: 999px;
    background: #562e07;
    color: #fffdf8;
    font-weight: 700;
    font-size: 13px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    margin-top: 1px;
  }
  .caption-title {
    font-size: 15px;
    font-weight: 700;
    color: #23272e;
    line-height: 1.25;
  }
  .caption-sub {
    font-size: 12.5px;
    color: #5c5549;
    line-height: 1.32;
    margin-top: 2px;
  }
  .phone-wrap {
    position: relative;
    width: 374px;
    height: 672px;
    border-radius: 26px;
    border: 3px solid #2d2a25;
    background: #fffdf8;
    overflow: hidden;
    box-shadow: 0 10px 28px rgba(35, 39, 46, 0.14);
  }
  .phone-wrap img {
    width: 374px;
    height: auto;
    display: block;
  }
  .highlight-ring {
    position: absolute;
    border: 2.5px solid #b45309;
    border-radius: 9px;
    box-shadow: 0 0 0 2px rgba(255, 253, 248, 0.9);
    pointer-events: none;
  }
</style>
</head>
<body>
  <div class="grid">
    <div class="panel">
      <div class="caption-row">
        <span class="badge">1</span>
        <div>
          <div class="caption-title">Phone top bar &amp; scrollable section row</div>
          <div class="caption-sub">Top-right initials button (signed in) or three-line icon ☰ (guests), plus sections below the title.</div>
        </div>
      </div>
      <div class="phone-wrap">
        <img src="${leftData}" alt="Phone top bar with top-right initials button and scrollable navigation row" />
        ${acctRing ? `<div class="highlight-ring" style="${acctRing}"></div>` : ''}
        ${navRing ? `<div class="highlight-ring" style="${navRing} border-color:#562e07;"></div>` : ''}
      </div>
    </div>
    <div class="panel">
      <div class="caption-row">
        <span class="badge">2</span>
        <div>
          <div class="caption-title">Open menu: sections &amp; Appearance</div>
          <div class="caption-sub">Source Reader, Evidence &amp; Sources, Kinship Finder, and Light / Dark / System themes.</div>
        </div>
      </div>
      <div class="phone-wrap">
        <img src="${rightData}" alt="Open mobile Archive menu showing Source Reader, Evidence and Sources, Kinship Finder, and Appearance theme options" />
      </div>
    </div>
  </div>
</body>
</html>`);
        await composePage.waitForTimeout(200);
        await composePage.screenshot({ path: outPath, type: 'png', animations: 'disabled', fullPage: false });
      } finally {
        await composeCtx.close();
      }
    },
  },
  {
    id: 'add-to-home-screen-iphone',
    filename: 'add-to-home-screen-iphone.png',
    mode: 'static',
    route: '/',
    customCapture: async (browser, outPath) => {
      const ctx = await browser.newContext({
        viewport: { width: 1280, height: 700 },
        deviceScaleFactor: 2,
        colorScheme: 'light',
        reducedMotion: 'reduce',
      });
      const page = await ctx.newPage();
      try {
        await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px;
    height: 700px;
    background: #faf6ee;
    color: #23272e;
    font-family: "Inter", "Noto Sans", system-ui, -apple-system, sans-serif;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 28px 36px;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 18px;
    padding-bottom: 12px;
    border-bottom: 1px solid #ded5c3;
  }
  .kicker {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #562e07;
  }
  .title {
    font-family: "Noto Serif", Georgia, serif;
    font-size: 22px;
    font-weight: 700;
    color: #23272e;
    margin-top: 2px;
  }
  .sub {
    font-size: 13px;
    color: #5c5549;
  }
  .steps {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 24px;
    flex: 1;
  }
  .step-card {
    background: #fffdf8;
    border: 1px solid #ded5c3;
    border-radius: 14px;
    padding: 18px 18px 16px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    box-shadow: 0 4px 14px rgba(35, 39, 46, 0.06);
  }
  .step-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 14px;
  }
  .num {
    width: 28px;
    height: 28px;
    border-radius: 999px;
    background: #562e07;
    color: #fffdf8;
    font-weight: 700;
    font-size: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    margin-top: 1px;
  }
  .step-title {
    font-size: 15.5px;
    font-weight: 700;
    color: #23272e;
    line-height: 1.25;
  }
  .step-desc {
    font-size: 12.5px;
    color: #5c5549;
    margin-top: 3px;
    line-height: 1.35;
  }
  .iphone {
    border: 2.5px solid #2d2a25;
    border-radius: 24px;
    background: #f5f0e5;
    height: 430px;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
  }
  .status-bar {
    height: 28px;
    background: #fcf9f2;
    border-bottom: 1px solid #e6dfd0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px;
    font-size: 11px;
    font-weight: 600;
    color: #4e4a42;
  }
  .top-chrome {
    background: #fcf9f2;
    border-bottom: 1px solid #e6dfd0;
    padding: 9px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 13px;
  }
  .screen-body {
    flex: 1;
    padding: 16px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    background: #faf6ee;
  }
  .site-card {
    background: #fffdf8;
    border: 1px solid #ded5c3;
    border-radius: 10px;
    padding: 14px;
  }
  .site-kicker {
    font-size: 10px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #8c6239;
    font-weight: 700;
  }
  .site-name {
    font-family: "Noto Serif", Georgia, serif;
    font-size: 17px;
    font-weight: 700;
    color: #23272e;
    margin-top: 4px;
  }
  .site-lines {
    margin-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .line {
    height: 8px;
    border-radius: 4px;
    background: #e9e1d2;
  }
  .bottom-bar {
    background: #fcf9f2;
    border-top: 1px solid #ded5c3;
    padding: 10px 14px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .url-pill {
    background: #f2ece0;
    border: 1px solid #ded5c3;
    border-radius: 10px;
    padding: 6px 10px;
    text-align: center;
    font-size: 11.5px;
    color: #4e4a42;
    font-weight: 500;
  }
  .icon-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 10px 0;
  }
  .bar-icon {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #6a6459;
  }
  .bar-icon.highlight {
    background: #fef3c7;
    color: #562e07;
    border: 2.5px solid #b45309;
    box-shadow: 0 0 0 3px rgba(180, 83, 9, 0.18);
  }
  .callout-tag {
    position: absolute;
    background: #562e07;
    color: #fffdf8;
    font-size: 11.5px;
    font-weight: 700;
    padding: 5px 10px;
    border-radius: 999px;
    box-shadow: 0 4px 12px rgba(35, 39, 46, 0.22);
    white-space: nowrap;
  }
  .sheet {
    background: #fffdf8;
    border-top: 1px solid #ded5c3;
    border-radius: 16px 16px 0 0;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-shadow: 0 -4px 14px rgba(35, 39, 46, 0.08);
  }
  .sheet-row {
    background: #faf6ee;
    border: 1px solid #e6dfd0;
    border-radius: 10px;
    padding: 9px 12px;
    font-size: 12.5px;
    font-weight: 600;
    color: #4e4a42;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .sheet-row.highlight {
    background: #fef3c7;
    border: 2px solid #b45309;
    color: #23272e;
  }
  .add-confirm {
    background: #fffdf8;
    border: 1px solid #ded5c3;
    border-radius: 14px;
    overflow: hidden;
    margin-top: 6px;
  }
  .add-confirm-head {
    background: #fcf9f2;
    border-bottom: 1px solid #e6dfd0;
    padding: 9px 12px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 12.5px;
  }
  .add-btn {
    background: #fef3c7;
    color: #562e07;
    border: 2px solid #b45309;
    border-radius: 8px;
    padding: 3px 10px;
    font-weight: 700;
    font-size: 12.5px;
  }
  .add-confirm-body {
    padding: 10px 12px;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .app-icon-tile {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: #562e07;
    color: #fffdf8;
    font-family: "Noto Serif", Georgia, serif;
    font-size: 18px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
  }
</style>
</head>
<body>
  <div class="header">
    <div>
      <div class="kicker">iPhone &amp; iPad Visual Guide</div>
      <div class="title">Save your family archive to your Home Screen</div>
    </div>
    <div class="sub">Free shortcut only · never copies archive photos onto phone storage</div>
  </div>
  <div class="steps">
    <div class="step-card">
      <div class="step-head">
        <span class="num">1</span>
        <div>
          <div class="step-title">From Messages, open Safari</div>
          <div class="step-desc">Select the Safari compass icon in the bottom-right corner first.</div>
        </div>
      </div>
      <div class="iphone">
        <div class="status-bar"><span>9:41</span><span>5G · 100%</span></div>
        <div class="top-chrome"><span style="color:#562e07;font-weight:600;">Done</span><span style="font-weight:600;color:#4e4a42;">archive.example.com</span><span style="color:#6a6459;">AA</span></div>
        <div class="screen-body">
          <div class="site-card">
            <div class="site-kicker">Family Invitation</div>
            <div class="site-name">Lincoln Family Archive</div>
            <div class="site-lines">
              <div class="line" style="width:92%;"></div>
              <div class="line" style="width:74%;"></div>
            </div>
          </div>
          <div style="font-size:11.5px;color:#5c5549;background:#f2ece0;border:1px solid #ded5c3;border-radius:8px;padding:9px 10px;line-height:1.4;">
            Texted links open inside Messages first. Open full Safari so your sign-in and Home Screen icon save properly.
          </div>
        </div>
        <div class="callout-tag" style="bottom: 66px; right: 12px;">Bottom-right: Safari compass ↓</div>
        <div class="bottom-bar">
          <div class="icon-row">
            <span class="bar-icon">‹</span>
            <span class="bar-icon">›</span>
            <span class="bar-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>
            </span>
            <span class="bar-icon highlight" aria-label="Safari compass">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="step-card">
      <div class="step-head">
        <span class="num">2</span>
        <div>
          <div class="step-title">In Safari, select Share</div>
          <div class="step-desc">After signing in, select the square-with-arrow Share icon at the bottom.</div>
        </div>
      </div>
      <div class="iphone">
        <div class="status-bar"><span>9:41</span><span>5G · 100%</span></div>
        <div class="screen-body">
          <div class="site-card">
            <div class="site-kicker">Signed In · Family Archive</div>
            <div class="site-name">Lincoln Family Archive</div>
            <div class="site-lines">
              <div class="line" style="width:95%;"></div>
              <div class="line" style="width:86%;"></div>
              <div class="line" style="width:68%;"></div>
            </div>
          </div>
        </div>
        <div class="callout-tag" style="bottom: 102px; left: 50%; transform: translateX(-50%);">Bottom center: Share icon ↓</div>
        <div class="bottom-bar">
          <div class="url-pill">archive.example.com</div>
          <div class="icon-row">
            <span class="bar-icon">‹</span>
            <span class="bar-icon">›</span>
            <span class="bar-icon highlight" aria-label="Share icon">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>
            </span>
            <span class="bar-icon">☆</span>
            <span class="bar-icon">❐</span>
          </div>
        </div>
      </div>
    </div>

    <div class="step-card">
      <div class="step-head">
        <span class="num">3</span>
        <div>
          <div class="step-title">Add to Home Screen, then Add</div>
          <div class="step-desc">Scroll the pop-up menu, choose Add to Home Screen, and select top-right Add.</div>
        </div>
      </div>
      <div class="iphone">
        <div class="status-bar"><span>9:41</span><span>5G · 100%</span></div>
        <div class="screen-body" style="padding: 12px; gap: 10px;">
          <div class="sheet" style="border-radius: 14px; border: 1px solid #ded5c3; box-shadow: none;">
            <div style="font-size:11px;font-weight:700;color:#6a6459;text-transform:uppercase;letter-spacing:0.06em;">Pop-up menu (scroll down)</div>
            <div class="sheet-row"><span>Copy Link</span><span>❐</span></div>
            <div class="sheet-row highlight">
              <span>Add to Home Screen</span>
              <span style="font-size:16px;font-weight:700;color:#562e07;">＋</span>
            </div>
          </div>
          <div class="add-confirm">
            <div class="add-confirm-head">
              <span style="color:#6a6459;">Cancel</span>
              <strong style="color:#23272e;">Add to Home Screen</strong>
              <span class="add-btn">Add</span>
            </div>
            <div class="add-confirm-body">
              <div class="app-icon-tile">L</div>
              <div>
                <div style="font-size:13px;font-weight:700;color:#23272e;">Lincoln Archive</div>
                <div style="font-size:11px;color:#6a6459;">archive.example.com</div>
              </div>
            </div>
          </div>
          <div style="font-size:11.5px;color:#5c5549;line-height:1.35;padding:0 2px;">
            Leaving the default short name works fine. Select top-right <strong>Add</strong> to finish.
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`);
        await page.waitForTimeout(200);
        await page.screenshot({ path: outPath, type: 'png', animations: 'disabled', fullPage: false });
      } finally {
        await ctx.close();
      }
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
      await page.getByRole('menuitem', { name: /Archive Guide/i }).click();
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
    id: 'export-family-tree',
    filename: 'export-family-tree.png',
    mode: 'static',
    route: '/?branch=lincoln',
    waitForSelector: 'button:has-text("Export GEDCOM")',
    prepare: async (page) => {
      await waitForImagesLoaded(page);
      const exportButton = page.getByRole('button', { name: /Export GEDCOM/i });
      await exportButton.waitFor({ state: 'visible', timeout: 10_000 });
      await exportButton.scrollIntoViewIfNeeded();
      await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
      });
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
        .filter({ hasText: /1850 U\.S\. Federal Census/i })
        .first();
      await scanBtn.scrollIntoViewIfNeeded();
      await scanBtn.click();
      await page.waitForSelector('dialog[open]', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('[data-testid="lightbox-reading-panel"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await waitForImagesLoaded(page);
      const householdCallout = page.getByRole('button', { name: /^Zoom to Lincoln household/i });
      if (await householdCallout.isVisible()) {
        await householdCallout.click();
        await page.waitForSelector('[data-testid="lightbox-callout-note"]', {
          state: 'visible',
          timeout: 10_000,
        });
        await page.evaluate(() => {
          const panel = document.querySelector('[data-testid="lightbox-reading-panel"]');
          if (panel instanceof HTMLElement) {
            panel.scrollIntoView({ block: 'start', behavior: 'instant' });
          }
        });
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
      const treeBtn = page.getByRole('button', { name: 'Tree', exact: true });
      if (await treeBtn.isVisible()) {
        await treeBtn.click();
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
      await page.waitForSelector('button:has-text("Print PNG")', { state: 'visible', timeout: 15_000 });
      await page.waitForSelector('button:has-text("Print / PDF")', { state: 'visible', timeout: 15_000 });
      await page.waitForSelector('output:has-text("px")', { state: 'visible', timeout: 15_000 });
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
    id: 'living-relatives-privacy',
    filename: 'living-relatives-privacy.png',
    mode: 'static',
    route: '/privacy',
    waitForSelector: 'h1:has-text("Privacy Policy")',
    prepare: async (page) => {
      await page.waitForSelector('h2:has-text("Protection of Living Relatives")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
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
      await page.waitForSelector('[data-testid="qr-code-toggle"]', {
        state: 'visible',
        timeout: 10_000,
      });
      const shareCardImg = page.locator('[data-testid="share-card-image"]');
      await shareCardImg.waitFor({ state: 'visible', timeout: 10_000 });
      await shareCardImg.evaluate(async (img) => {
        if (typeof img.decode === 'function') {
          try {
            await img.decode();
          } catch {
            // Fall through to naturalWidth check below.
          }
        }
        if (!img.complete || img.naturalWidth === 0) {
          await new Promise((resolve) => {
            const controller = new AbortController();
            const settle = () => {
              clearTimeout(timer);
              controller.abort();
              resolve();
            };
            const timer = setTimeout(settle, 4000);
            img.addEventListener('load', settle, { once: true, signal: controller.signal });
            img.addEventListener('error', settle, { once: true, signal: controller.signal });
          });
        }
      });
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
      await page.waitForSelector('text=Private archive feed:', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('text=Personal Subscription Link', { state: 'visible', timeout: 10_000 });
      await page.waitForSelector('button:has-text("Create New Link")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('[data-testid="qr-code-toggle"]', {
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
    waitForSelector: 'button[aria-label^="Pronunciation for "], button[aria-label^="Add pronunciation for "]',
    prepare: async (page) => {
      const speakerBtn = page
        .locator('button[aria-label^="Pronunciation for "], button[aria-label^="Add pronunciation for "]')
        .first();
      await speakerBtn.click();
      const pronBtn = page
        .locator('button:has-text("Edit Pronunciation"), button:has-text("Add Pronunciation")')
        .first();
      await pronBtn.waitFor({ state: 'visible', timeout: 10_000 });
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
          destination: {
            kind: 'person',
            title: 'Abraham Lincoln',
            description: '1809–1865 · Born in Hodgenville, Kentucky',
            imageUrl: '/og/person/abraham-lincoln-1809.png',
          },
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
          archive_mode: 'private',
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
          current_version: WORKSPACE_MOCK_VERSIONS.currentVersion,
          latest_version: WORKSPACE_MOCK_VERSIONS.currentVersion,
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
            last_seen_version: WORKSPACE_MOCK_VERSIONS.currentVersion,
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

    if (
      mode !== 'static' &&
      pathname === '/stories/stories-manifest.json' &&
      handlePhase4MockApi(pathname, req, res, sendJson)
    ) {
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

const UI_SRC_DIR = path.join(REPO_ROOT, 'packages', 'ui', 'src');
const UI_DIST_ENTRY = path.join(REPO_ROOT, 'packages', 'ui', 'dist', 'index.js');

export function getNewestMtimeMs(dirPath, { excludeDirs = new Set() } = {}) {
  if (!fs.existsSync(dirPath)) {
    return 0;
  }
  let newest = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!excludeDirs.has(entry.name)) {
          stack.push(path.join(current, entry.name));
        }
      } else if (entry.isFile()) {
        const stat = fs.statSync(path.join(current, entry.name));
        if (stat.mtimeMs > newest) {
          newest = stat.mtimeMs;
        }
      }
    }
  }
  return newest;
}

export function isDemoBuildStale({
  demoDistIndexPath = path.join(DEMO_DIST_DIR, 'index.html'),
  uiSrcDir = UI_SRC_DIR,
  demoDir = DEMO_DIR,
} = {}) {
  if (!fs.existsSync(demoDistIndexPath)) {
    return true;
  }
  const distMtimeMs = fs.statSync(demoDistIndexPath).mtimeMs;
  const newestUiMtimeMs = getNewestMtimeMs(uiSrcDir);
  if (newestUiMtimeMs > distMtimeMs) {
    return true;
  }
  const newestDemoMtimeMs = getNewestMtimeMs(demoDir, {
    excludeDirs: new Set(['dist', 'node_modules']),
  });
  return newestDemoMtimeMs > distMtimeMs;
}

export function ensureDemoBuilt({ skipBuild = false } = {}) {
  const demoDistIndexPath = path.join(DEMO_DIST_DIR, 'index.html');
  if (skipBuild && fs.existsSync(demoDistIndexPath)) {
    return;
  }
  if (!isDemoBuildStale({ demoDistIndexPath })) {
    return;
  }

  const uiDistMtimeMs = fs.existsSync(UI_DIST_ENTRY) ? fs.statSync(UI_DIST_ENTRY).mtimeMs : 0;
  if (getNewestMtimeMs(UI_SRC_DIR) > uiDistMtimeMs) {
    console.log('Rebuilding @kinloom/ui because packages/ui/src/ is newer than packages/ui/dist/...');
    const uiRes = spawnSync('npm', ['run', 'build', '--workspace=@kinloom/ui'], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    if (uiRes.status !== 0) {
      throw new Error(`@kinloom/ui build failed with status ${uiRes.status}`);
    }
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

async function captureAll({ onlyIds = null, skipBuild = false } = {}) {
  ensureDemoBuilt({ skipBuild });
  fs.mkdirSync(IMAGES_OUT_DIR, { recursive: true });

  const entries = onlyIds ? SCREENSHOT_MANIFEST.filter((item) => onlyIds.has(item.id)) : SCREENSHOT_MANIFEST;

  const launchOptions = {
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-dev-shm-usage'],
  };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOptions.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const browser = await chromium.launch(launchOptions);

  try {
    for (const entry of entries) {
      if (typeof entry.customCapture === 'function') {
        const outPath = path.join(IMAGES_OUT_DIR, entry.filename);
        await entry.customCapture(browser, outPath);
        const stat = fs.statSync(outPath);
        console.log(`Captured ${entry.filename} (${(stat.size / 1024).toFixed(1)} KiB) via customCapture`);
        continue;
      }
      const server = await startDemoCaptureServer(entry.mode);
      const context = await browser.newContext({
        viewport: entry.viewport ?? { width: 1280, height: 800 },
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
          fullPage: Boolean(entry.fullPage),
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
  const skipBuild = args.includes('--skip-build');
  captureAll({ onlyIds, skipBuild }).catch((err) => {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
