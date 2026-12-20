#!/usr/bin/env node
/**
 * Finalizes the static build output of `apps/docs` into `apps/docs/dist/`,
 * hoisting React Router's basename-nested prerender output (`build/client/kinloom/*`)
 * to the deployable site root (`dist/*`) so GitHub Pages serves `/kinloom/` directly
 * alongside `assets/`, `images/`, `404.html`, `api/search.json`, and both PDF guides.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DOCS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_CLIENT_DIR = path.join(DOCS_DIR, 'build', 'client');
const DIST_DIR = path.join(DOCS_DIR, 'dist');
const PUBLIC_DIR = path.join(DOCS_DIR, 'public');

function normalizeBaseSegment(raw) {
  const value = (raw ?? '/kinloom/').trim().replace(/^\/+|\/+$/g, '');
  return value;
}

if (!fs.existsSync(BUILD_CLIENT_DIR)) {
  throw new Error(`Expected React Router static build output at ${BUILD_CLIENT_DIR}`);
}

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.cpSync(BUILD_CLIENT_DIR, DIST_DIR, { recursive: true });

const baseSegment = normalizeBaseSegment(process.env['VITE_DOCS_BASE_PATH']);
if (baseSegment) {
  const nestedDir = path.join(DIST_DIR, baseSegment);
  if (fs.existsSync(nestedDir) && fs.statSync(nestedDir).isDirectory()) {
    for (const entry of fs.readdirSync(nestedDir)) {
      fs.cpSync(path.join(nestedDir, entry), path.join(DIST_DIR, entry), { recursive: true });
    }
    fs.rmSync(nestedDir, { recursive: true, force: true });
  }
}

for (const filename of ['404.html', 'kinloom-family-guide.pdf', 'kinloom-admin-guide.pdf']) {
  const src = path.join(PUBLIC_DIR, filename);
  const dst = path.join(DIST_DIR, filename);
  if (fs.existsSync(src) && !fs.existsSync(dst)) {
    fs.copyFileSync(src, dst);
  }
}

const requiredFiles = [
  'index.html',
  '404.html',
  'api/search.json',
  'kinloom-family-guide.pdf',
  'kinloom-admin-guide.pdf',
];
for (const rel of requiredFiles) {
  if (!fs.existsSync(path.join(DIST_DIR, rel))) {
    throw new Error(`Expected finalized static artifact missing: apps/docs/dist/${rel}`);
  }
}

console.log(`Finalized static docs output in ${DIST_DIR}`);
