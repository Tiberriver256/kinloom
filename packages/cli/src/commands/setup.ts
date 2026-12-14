import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CliValidationError } from '../errors.js';
import { type DoctorExecFn, runDoctorCommand } from './doctor.js';
import { runInitCommand } from './init.js';
import { STATIC_AUTO_UPDATE_WORKFLOW_FILENAME, STATIC_AUTO_UPDATE_WORKFLOW_YAML } from './update.js';

export type SetupDeploymentMode = 'cloudflare' | 'static';

export interface SetupStepResult {
  readonly step: string;
  readonly status: 'pass' | 'skipped';
  readonly detail: string;
}

export interface SetupExecInput {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly stdin?: string;
}

export interface SetupExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type SetupExecFn = (input: SetupExecInput) => Promise<SetupExecResult>;

export interface SetupCommandOptions {
  readonly targetDir?: string;
  readonly mode: SetupDeploymentMode;
  readonly family: string;
  readonly title?: string;
  readonly adminEmail?: string;
  readonly accent?: string;
  readonly dryRun?: boolean;
  readonly skipDeploy?: boolean;
  readonly allowPublicRepo?: boolean;
  readonly exec?: SetupExecFn;
  readonly doctorExec?: DoctorExecFn;
}

export interface SetupCommandResult {
  readonly mode: SetupDeploymentMode;
  readonly targetDir: string;
  readonly family: string;
  readonly title: string;
  readonly deployedUrl: string | null;
  readonly d1DatabaseId: string | null;
  readonly r2BucketName: string | null;
  readonly secretsConfigured: readonly string[];
  readonly steps: readonly SetupStepResult[];
}

export const STATIC_DEPLOY_PAGES_WORKFLOW_FILENAME = '.github/workflows/deploy-pages.yml';

export const STATIC_DEPLOY_PAGES_WORKFLOW_YAML = `name: Deploy Kinloom Static Archive to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: "24"
          cache: npm
      - run: npm ci
      - name: Build static SPA bundle
        env:
          VITE_BASE_PATH: \${{ vars.VITE_BASE_PATH || '/' }}
          VITE_CANONICAL_ORIGIN: \${{ vars.VITE_CANONICAL_ORIGIN || '' }}
        run: npm run build
      - name: Pre-render per-route HTML, 404.html, and Open Graph PNG cards
        env:
          VITE_BASE_PATH: \${{ vars.VITE_BASE_PATH || '/' }}
          VITE_CANONICAL_ORIGIN: \${{ vars.VITE_CANONICAL_ORIGIN || '' }}
        run: npx kinloom prerender-static --dist dist
      - uses: actions/upload-pages-artifact@7b1f4a764d45c48632c6b24a0339c27f5614fb0b # v4.0.0
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e # v4.0.5
`;

async function defaultSetupExec(input: SetupExecInput): Promise<SetupExecResult> {
  return new Promise((resolve) => {
    const child = spawn(input.command, [...input.args], {
      cwd: input.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      resolve({ ok: false, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      resolve({ ok: code === 0, stdout, stderr });
    });
    if (input.stdin !== undefined) {
      child.stdin.write(input.stdin);
    }
    child.stdin.end();
  });
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function slugify(raw: string): string {
  const s = raw
    .normalize('NFKD')
    .replaceAll(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  return s || 'kinloom';
}

function extractD1DatabaseId(stdout: string): string | null {
  const jsonMatch = /"database_id"\s*:\s*"([a-f0-9-]{36})"/i.exec(stdout);
  if (jsonMatch?.[1]) return jsonMatch[1];
  const plainMatch = /database_id\s*=\s*"?([a-f0-9-]{36})"?/i.exec(stdout);
  return plainMatch?.[1] ?? null;
}

function extractDeployedUrl(stdout: string): string | null {
  const match = /(https:\/\/[a-z0-9-]+\.[a-z0-9.-]+\.workers\.dev)/i.exec(stdout);
  return match?.[1] ?? null;
}

/**
 * Idempotent, secret-safe, single-command onboarding engine used by both
 * hobbyist humans (`npx kinloom setup`) and AI coding agents (`AGENTS.md`).
 * - Never echoes or writes `SESSION_SECRET` to disk or stdout.
 * - Blocks private-mode setup on public GitHub repositories unless explicitly overridden.
 * - Resumes cleanly if re-run after an interrupted deployment.
 */
export async function runSetupCommand(options: SetupCommandOptions): Promise<SetupCommandResult> {
  const family = options.family.trim();
  if (!family) {
    throw new CliValidationError('Option `--family` is required (e.g. --family "Alder").');
  }
  const title = options.title?.trim() || `${family} Family Archive`;
  const targetDir = path.resolve(options.targetDir ?? process.cwd());
  const exec = options.exec ?? defaultSetupExec;
  const steps: SetupStepResult[] = [];

  if (options.mode === 'cloudflare' && !options.adminEmail?.trim()) {
    throw new CliValidationError(
      'Option `--admin-email` is required for Cloudflare mode so Kinloom can enroll your admin account.'
    );
  }

  // 1. Preflight doctor & privacy guard
  const doctor = await runDoctorCommand({
    targetDir,
    mode: options.mode,
    ...(options.doctorExec ? { exec: options.doctorExec } : {}),
  });
  if (options.mode === 'cloudflare' && doctor.repo_visibility === 'public' && !options.allowPublicRepo) {
    throw new CliValidationError(
      `Refusing to configure a private Cloudflare archive in public repository ${doctor.repo_name ?? targetDir}. Switch the repository visibility to Private in GitHub Settings first (or pass --mode static for a public historical archive).`
    );
  }
  steps.push({
    step: 'preflight',
    status: 'pass',
    detail: `Preflight checks passed (Node v${doctor.node_version.replace(/^v/, '')}, mode=${options.mode}).`,
  });

  // 2. Idempotent scaffold
  const configPath = path.join(targetDir, 'kinloom.config.yaml');
  if (!(await fileExists(configPath))) {
    if (!options.dryRun) {
      await runInitCommand({
        targetDir,
        family,
        title,
        ...(options.accent ? { accent: options.accent } : {}),
        force: false,
      });
    }
    steps.push({
      step: 'scaffold',
      status: 'pass',
      detail: options.dryRun
        ? `Would scaffold Kinloom archive files for "${title}".`
        : `Scaffolded Kinloom archive configuration and starter YAML for "${title}".`,
    });
  } else {
    steps.push({
      step: 'scaffold',
      status: 'skipped',
      detail: 'kinloom.config.yaml already exists — preserved existing archive configuration.',
    });
  }

  // 3. Static GitHub Pages lane
  if (options.mode === 'static') {
    if (!options.dryRun) {
      for (const [relPath, content] of [
        [STATIC_AUTO_UPDATE_WORKFLOW_FILENAME, STATIC_AUTO_UPDATE_WORKFLOW_YAML],
        [STATIC_DEPLOY_PAGES_WORKFLOW_FILENAME, STATIC_DEPLOY_PAGES_WORKFLOW_YAML],
      ] as const) {
        const abs = path.join(targetDir, relPath);
        if (!(await fileExists(abs))) {
          await mkdir(path.dirname(abs), { recursive: true });
          await writeFile(abs, content, 'utf8');
        }
      }
    }
    steps.push({
      step: 'static_workflows',
      status: 'pass',
      detail:
        'Configured GitHub Pages deployment and weekly auto-PR update workflows (living-person redaction enforced at build time).',
    });
    return {
      mode: 'static',
      targetDir,
      family,
      title,
      deployedUrl: null,
      d1DatabaseId: null,
      r2BucketName: null,
      secretsConfigured: [],
      steps,
    };
  }

  // 4. Cloudflare Workers + D1 + R2 lane (idempotent & secret-safe)
  const slug = slugify(family);
  const d1Name = `${slug}-archive-db`;
  const r2Name = `${slug}-archive-media`;
  const wranglerPath = path.join(targetDir, 'wrangler.jsonc');
  let wranglerText = (await fileExists(wranglerPath)) ? await readFile(wranglerPath, 'utf8') : '';

  let d1DatabaseId: string | null = null;
  const existingUuid = /"database_id"\s*:\s*"([a-f0-9-]{36})"/i.exec(wranglerText)?.[1] ?? null;

  if (existingUuid) {
    d1DatabaseId = existingUuid;
    steps.push({
      step: 'provision_d1',
      status: 'skipped',
      detail: `Reusing existing Cloudflare D1 database_id ${existingUuid}.`,
    });
  } else if (options.dryRun) {
    steps.push({
      step: 'provision_d1',
      status: 'pass',
      detail: `Would create Cloudflare D1 database "${d1Name}" and bind it in wrangler.jsonc.`,
    });
  } else {
    const d1Res = await exec({ command: 'npx', args: ['wrangler', 'd1', 'create', d1Name], cwd: targetDir });
    if (!d1Res.ok) {
      throw new CliValidationError(`Failed to create Cloudflare D1 database "${d1Name}": ${d1Res.stderr}`);
    }
    d1DatabaseId = extractD1DatabaseId(`${d1Res.stdout}\n${d1Res.stderr}`);
    if (d1DatabaseId && wranglerText.includes('REPLACE_WITH_D1_DATABASE_ID')) {
      wranglerText = wranglerText.replaceAll('REPLACE_WITH_D1_DATABASE_ID', d1DatabaseId);
      await writeFile(wranglerPath, wranglerText, 'utf8');
    }
    steps.push({
      step: 'provision_d1',
      status: 'pass',
      detail: `Provisioned Cloudflare D1 database "${d1Name}"${d1DatabaseId ? ` (${d1DatabaseId})` : ''}.`,
    });
  }

  if (options.dryRun) {
    steps.push({
      step: 'provision_r2',
      status: 'pass',
      detail: `Would ensure Cloudflare R2 bucket "${r2Name}" exists.`,
    });
  } else {
    const r2Res = await exec({
      command: 'npx',
      args: ['wrangler', 'r2', 'bucket', 'create', r2Name],
      cwd: targetDir,
    });
    const alreadyExists = /already exists/i.test(`${r2Res.stdout}\n${r2Res.stderr}`);
    if (!r2Res.ok && !alreadyExists) {
      throw new CliValidationError(`Failed to create Cloudflare R2 bucket "${r2Name}": ${r2Res.stderr}`);
    }
    steps.push({
      step: 'provision_r2',
      status: alreadyExists ? 'skipped' : 'pass',
      detail: alreadyExists
        ? `Cloudflare R2 bucket "${r2Name}" already exists — reusing.`
        : `Provisioned Cloudflare R2 bucket "${r2Name}".`,
    });
  }

  // Pipe secrets straight into wrangler stdin — never log or persist to disk
  const secretsConfigured: string[] = [];
  if (options.dryRun) {
    steps.push({
      step: 'configure_secrets',
      status: 'pass',
      detail:
        'Would generate 32-byte SESSION_SECRET in-memory and pipe SESSION_SECRET + BOOTSTRAP_ADMIN_EMAIL directly to Wrangler.',
    });
  } else {
    const generatedSecret = randomBytes(32).toString('base64url');
    const secRes = await exec({
      command: 'npx',
      args: ['wrangler', 'secret', 'put', 'SESSION_SECRET'],
      cwd: targetDir,
      stdin: `${generatedSecret}\n`,
    });
    if (!secRes.ok) {
      throw new CliValidationError(`Failed to set SESSION_SECRET via Wrangler: ${secRes.stderr}`);
    }
    secretsConfigured.push('SESSION_SECRET');

    const adminRes = await exec({
      command: 'npx',
      args: ['wrangler', 'secret', 'put', 'BOOTSTRAP_ADMIN_EMAIL'],
      cwd: targetDir,
      stdin: `${(options.adminEmail ?? '').trim()}\n`,
    });
    if (!adminRes.ok) {
      throw new CliValidationError(`Failed to set BOOTSTRAP_ADMIN_EMAIL via Wrangler: ${adminRes.stderr}`);
    }
    secretsConfigured.push('BOOTSTRAP_ADMIN_EMAIL');

    steps.push({
      step: 'configure_secrets',
      status: 'pass',
      detail: 'Configured SESSION_SECRET (generated in-memory, never logged) and BOOTSTRAP_ADMIN_EMAIL.',
    });
  }

  let deployedUrl: string | null = null;
  if (options.skipDeploy || options.dryRun) {
    steps.push({
      step: 'deploy',
      status: 'skipped',
      detail: options.dryRun
        ? 'Dry-run mode — skipped `npx wrangler deploy`.'
        : 'Skipped deployment (--skip-deploy). Run `npx wrangler deploy` when ready.',
    });
  } else {
    const deployRes = await exec({ command: 'npx', args: ['wrangler', 'deploy'], cwd: targetDir });
    if (!deployRes.ok) {
      throw new CliValidationError(`Wrangler deploy failed: ${deployRes.stderr}`);
    }
    deployedUrl = extractDeployedUrl(`${deployRes.stdout}\n${deployRes.stderr}`);
    steps.push({
      step: 'deploy',
      status: 'pass',
      detail: deployedUrl
        ? `Deployed live Kinloom archive to ${deployedUrl}.`
        : 'Deployed live Kinloom archive via Wrangler.',
    });
  }

  return {
    mode: 'cloudflare',
    targetDir,
    family,
    title,
    deployedUrl,
    d1DatabaseId,
    r2BucketName: r2Name,
    secretsConfigured,
    steps,
  };
}
