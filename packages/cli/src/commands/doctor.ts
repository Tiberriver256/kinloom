import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: DoctorCheckStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly cwd: string;
  readonly node_version: string;
  readonly wrangler_logged_in: boolean;
  readonly cloudflare_account: string | null;
  readonly repo_visibility: 'private' | 'public' | 'unknown';
  readonly repo_name: string | null;
  readonly has_config: boolean;
  readonly has_wrangler_config: boolean;
  readonly checks: readonly DoctorCheckItem[];
}

export interface DoctorExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type DoctorExecFn = (
  command: string,
  args: readonly string[],
  cwd: string
) => Promise<DoctorExecResult>;

export interface DoctorCommandOptions {
  readonly targetDir?: string;
  readonly mode?: 'cloudflare' | 'static';
  readonly nodeVersion?: string;
  readonly exec?: DoctorExecFn;
}

async function defaultExec(command: string, args: readonly string[], cwd: string): Promise<DoctorExecResult> {
  try {
    const res = await execFileAsync(command, [...args], { cwd, timeout: 15000 });
    return { ok: true, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? err.message ?? ''),
    };
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function parseMajorNodeVersion(version: string): number {
  const match = /^v?(\d+)/.exec(version.trim());
  return match ? Number(match[1]) : 0;
}

export async function runDoctorCommand(options: DoctorCommandOptions = {}): Promise<DoctorReport> {
  const cwd = path.resolve(options.targetDir ?? process.cwd());
  const mode = options.mode ?? 'cloudflare';
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const exec = options.exec ?? defaultExec;
  const checks: DoctorCheckItem[] = [];

  const majorNode = parseMajorNodeVersion(nodeVersion);
  checks.push({
    id: 'node_version',
    label: 'Node.js runtime',
    status: majorNode >= 20 ? 'pass' : 'fail',
    detail:
      majorNode >= 20
        ? `Node.js v${nodeVersion.replace(/^v/, '')} detected.`
        : `Node.js 20+ is required (found ${nodeVersion}).`,
  });

  const [hasConfig, hasWranglerConfig] = await Promise.all([
    exists(path.join(cwd, 'kinloom.config.yaml')),
    exists(path.join(cwd, 'wrangler.jsonc')),
  ]);

  let wranglerLoggedIn = false;
  let cloudflareAccount: string | null = null;
  if (mode === 'cloudflare') {
    const whoami = await exec('npx', ['--no-install', 'wrangler', 'whoami'], cwd);
    const combined = `${whoami.stdout}\n${whoami.stderr}`;
    if (whoami.ok && !/not authenticated|not logged in/i.test(combined)) {
      wranglerLoggedIn = true;
      const acctMatch = /Account Name[^│|]*[│|]\s*([^\n│|]+)/i.exec(whoami.stdout);
      cloudflareAccount = acctMatch?.[1]?.trim() || 'Authenticated Cloudflare account';
    }
    checks.push({
      id: 'wrangler_auth',
      label: 'Cloudflare Wrangler authentication',
      status: wranglerLoggedIn ? 'pass' : 'warn',
      detail: wranglerLoggedIn
        ? `Logged into Cloudflare (${cloudflareAccount}).`
        : 'Not logged into Cloudflare yet. Run `npx wrangler login` once to authorize deployment.',
    });
  }

  let repoVisibility: 'private' | 'public' | 'unknown' = 'unknown';
  let repoName: string | null = null;
  const ghRepo = await exec('gh', ['repo', 'view', '--json', 'visibility,nameWithOwner'], cwd);
  if (ghRepo.ok) {
    try {
      const parsed = JSON.parse(ghRepo.stdout) as { visibility?: string; nameWithOwner?: string };
      if (parsed.visibility?.toLowerCase() === 'private') {
        repoVisibility = 'private';
      } else if (parsed.visibility?.toLowerCase() === 'public') {
        repoVisibility = 'public';
      }
      repoName = parsed.nameWithOwner ?? null;
    } catch {
      repoVisibility = 'unknown';
    }
  }

  if (mode === 'cloudflare' && repoVisibility === 'public') {
    checks.push({
      id: 'repo_privacy_guard',
      label: 'Private repository privacy guard',
      status: 'fail',
      detail: `Repository ${repoName ?? 'current repo'} is PUBLIC. Switch it to Private in GitHub Settings before seeding private family data.`,
    });
  } else {
    checks.push({
      id: 'repo_privacy_guard',
      label: 'Repository privacy check',
      status: 'pass',
      detail:
        repoVisibility === 'private'
          ? `Repository ${repoName ?? 'current repo'} is Private.`
          : mode === 'static'
            ? 'Static public archive mode selected (living-person redaction is enforced at build time).'
            : 'GitHub repo visibility not detected locally; ensure your archive repo is Private before pushing family YAML.',
    });
  }

  const ok = checks.every((c) => c.status !== 'fail');
  return {
    ok,
    cwd,
    node_version: nodeVersion,
    wrangler_logged_in: wranglerLoggedIn,
    cloudflare_account: cloudflareAccount,
    repo_visibility: repoVisibility,
    repo_name: repoName,
    has_config: hasConfig,
    has_wrangler_config: hasWranglerConfig,
    checks,
  };
}
