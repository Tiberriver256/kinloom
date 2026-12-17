#!/usr/bin/env node
/**
 * Build-verified Family Welcome Guide gate (`npm run check:welcome-guide`).
 * Generates the offline HTML and printable PDF guide against the public Lincoln & Todd demo
 * and exits non-zero if any documented UI control, interaction, console log, or privacy check drifts.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(THIS_FILE), '..');
const DEMO_DIR = path.join(ROOT_DIR, 'examples', 'demo');
const DEMO_DIST_DIR = path.join(DEMO_DIR, 'dist');
const CLI_DIST_ENTRY = path.join(ROOT_DIR, 'packages', 'cli', 'dist', 'index.js');
const DEFAULT_OUT_DIR = path.join(ROOT_DIR, '.welcome-guide-preview');

function ensureBuilt(targetPath, workspaceName) {
  if (fs.existsSync(targetPath)) {
    return;
  }
  const res = spawnSync('npm', ['run', 'build', `--workspace=${workspaceName}`], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const outIdx = args.indexOf('--out');
  const outDir =
    outIdx !== -1 && args[outIdx + 1] ? path.resolve(process.cwd(), args[outIdx + 1]) : DEFAULT_OUT_DIR;

  ensureBuilt(CLI_DIST_ENTRY, '@kinloom/cli');
  ensureBuilt(path.join(DEMO_DIST_DIR, 'index.html'), '@kinloom/demo');

  const { runWelcomeGuideCommand } = await import(CLI_DIST_ENTRY);
  const result = await runWelcomeGuideCommand({
    repoDir: DEMO_DIR,
    distDir: DEMO_DIST_DIR,
    outDir,
    siteUrl: 'https://archive.example.com',
    steward: 'Archive Steward',
    keepScreenshots: true,
    includeBooks: true,
    check: true,
  });

  if (asJson) {
    process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
  } else {
    process.stdout.write(`${result.rendered}\n`);
  }

  if (!result.ok) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
