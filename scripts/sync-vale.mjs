#!/usr/bin/env node
/**
 * Generates and verifies `.vale/styles/Kinloom/*.yml` from the canonical rule manifest
 * in `scripts/prose-rules.mjs`.
 *
 * Usage:
 *   node scripts/sync-vale.mjs          # Regenerate `.vale/styles/Kinloom/*.yml`
 *   node scripts/sync-vale.mjs --check  # Fail if any Vale rule file is missing, stale, or extra
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { buildValeStyleFiles } from './prose-rules.mjs';

const DEFAULT_ROOT = path.resolve(import.meta.dirname, '..');
const VALE_STYLE_REL_DIR = path.join('.vale', 'styles', 'Kinloom');

export function checkValeSync(rootDir = DEFAULT_ROOT) {
  const styleDir = path.join(rootDir, VALE_STYLE_REL_DIR);
  const expected = buildValeStyleFiles();
  const diffs = [];

  for (const [fileName, expectedContent] of expected.entries()) {
    const absPath = path.join(styleDir, fileName);
    const relPath = path.posix.join('.vale/styles/Kinloom', fileName);
    if (!fs.existsSync(absPath)) {
      diffs.push(`${relPath} is missing (expected from scripts/prose-rules.mjs).`);
      continue;
    }
    const actualContent = fs.readFileSync(absPath, 'utf8');
    if (actualContent !== expectedContent) {
      diffs.push(`${relPath} is out of sync with scripts/prose-rules.mjs.`);
    }
  }

  if (fs.existsSync(styleDir)) {
    for (const entry of fs.readdirSync(styleDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.yml') && !expected.has(entry.name)) {
        diffs.push(
          `${path.posix.join('.vale/styles/Kinloom', entry.name)} is not defined in scripts/prose-rules.mjs.`
        );
      }
    }
  }

  return {
    ok: diffs.length === 0,
    ruleCount: expected.size,
    diffs,
  };
}

export function syncValeStyles(rootDir = DEFAULT_ROOT) {
  const styleDir = path.join(rootDir, VALE_STYLE_REL_DIR);
  const expected = buildValeStyleFiles();
  fs.mkdirSync(styleDir, { recursive: true });

  for (const [fileName, content] of expected.entries()) {
    fs.writeFileSync(path.join(styleDir, fileName), content, 'utf8');
  }

  for (const entry of fs.readdirSync(styleDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.yml') && !expected.has(entry.name)) {
      fs.rmSync(path.join(styleDir, entry.name));
    }
  }

  return {
    writtenFiles: [...expected.keys()],
    ruleCount: expected.size,
  };
}

function main() {
  const checkOnly = process.argv.includes('--check');

  if (checkOnly) {
    const result = checkValeSync(DEFAULT_ROOT);
    if (!result.ok) {
      for (const diff of result.diffs) {
        console.error(`FAIL [vale-sync] ${diff}`);
      }
      console.error('Run `npm run vale:sync` to regenerate.');
      process.exit(1);
    }
    console.log(
      `PASS [vale-sync] Verified ${result.ruleCount} Vale style rule files in .vale/styles/Kinloom/ match scripts/prose-rules.mjs.`
    );
    return;
  }

  const result = syncValeStyles(DEFAULT_ROOT);
  console.log(
    `Synced ${result.ruleCount} Vale style rule files in .vale/styles/Kinloom/ from scripts/prose-rules.mjs.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
