#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(THIS_DIR, '..');
const SEARCH_JSON_PATH = path.join(DOCS_DIR, 'dist', 'api', 'search.json');

async function loadZbsearch() {
  const require = createRequire(import.meta.url);
  const candidates = [DOCS_DIR, path.resolve(DOCS_DIR, '..', '..')];
  for (const base of candidates) {
    try {
      const resolved = require.resolve('zbsearch', { paths: [base] });
      return await import(pathToFileURL(resolved).href);
    } catch {
      // Keep scanning parent lookup paths.
    }
  }
  return await import('zbsearch');
}

const { create, load, search } = await loadZbsearch();

if (!fs.existsSync(SEARCH_JSON_PATH)) {
  throw new Error(
    `Built search index not found at ${SEARCH_JSON_PATH}. Run npm run build --workspace=@kinloom/docs first.`
  );
}

const raw = JSON.parse(fs.readFileSync(SEARCH_JSON_PATH, 'utf8'));
const db = create({
  schema: {
    url: 'string',
    title: 'string',
    breadcrumbs: 'string[]',
    description: 'string',
    content: 'string',
    keywords: 'string',
    locale: 'enum',
  },
  language: 'english',
});
load(db, raw);

const cases = [
  { query: 'Family Tree', expectedUrl: '/exploring/family-tree' },
  { query: 'Wall Print', expectedUrl: '/exploring/wall-print' },
  { query: 'Sign in', expectedUrl: '/getting-started/sign-in' },
  { query: 'Discussion Mode', expectedUrl: '/collaborating/discussion-mode' },
  { query: 'Backup', expectedUrl: '/admin/updates-and-backups' },
  { query: 'Recipe', expectedUrl: '/optional-features/family-recipe-box' },
  { query: 'Poster', expectedUrl: '/exploring/wall-print' },
  { query: '/podcast', expectedUrl: '/optional-features/podcast-subscription' },
  { query: 'Podcast', expectedUrl: '/optional-features/podcast-subscription' },
  { query: 'Migration Map', expectedUrl: '/exploring/migration-map' },
  { query: 'Share link preview', expectedUrl: '/exploring/share-and-invite' },
  { query: 'Privacy', expectedUrl: '/exploring/living-relatives-privacy' },
  { query: 'Calendar', expectedUrl: '/exploring/calendar-subscription' },
  { query: 'AI assistants', expectedUrl: '/optional-features/ai-assistants' },
  { query: 'Visit statistics', expectedUrl: '/admin/page-visit-stats' },
  { query: 'GEDCOM', expectedUrl: '/exploring/export-family-tree' },
  { query: 'Save Card Image', expectedUrl: '/exploring/share-and-invite' },
  { query: 'Ancestor Fan Chart', expectedUrl: '/exploring/family-tree' },
  { query: 'Family Guest Pass', expectedUrl: '/exploring/share-and-invite' },
];

const indexedDocs = raw.internalDocumentIDStore?.internalIdToId?.length ?? 0;
console.log(`Loaded ${indexedDocs} indexed page(s) from ${SEARCH_JSON_PATH}\n`);

const evaluated = await Promise.all(
  cases.map(async ({ query, expectedUrl }) => ({
    query,
    expectedUrl,
    res: await search(db, {
      term: query,
      tolerance: 1,
      boost: { title: 4, description: 2, content: 1 },
    }),
  }))
);

for (const { query, expectedUrl, res } of evaluated) {
  const top = res.hits[0]?.document.url ?? null;
  const topScore = res.hits[0]?.score ?? 0;
  const second = res.hits[1]?.document.url ?? null;
  const secondScore = res.hits[1]?.score ?? 0;
  const ratio = secondScore > 0 ? `${(topScore / secondScore).toFixed(2)}x` : 'n/a';
  console.log(
    `${top === expectedUrl ? 'PASS' : 'FAIL'} "${query}" -> #1=${top ?? '(none)'} (${topScore.toFixed(2)}), #2=${second ?? '(none)'} (${secondScore.toFixed(2)}), lead=${ratio}`
  );
  assert.equal(top, expectedUrl, `Expected "${query}" to rank ${expectedUrl} #1, got ${top}`);
}

console.log(`\nAll ${cases.length} offline search ranking assertions passed.`);
