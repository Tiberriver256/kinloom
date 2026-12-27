import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli/runCli.js';
import { runDoctorCommand } from './doctor.js';
import { runSetupCommand, STATIC_DEPLOY_PAGES_WORKFLOW_FILENAME } from './setup.js';
import { STATIC_AUTO_UPDATE_WORKFLOW_FILENAME } from './update.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('kinloom doctor & kinloom setup — under-2-minute onboarding engine', () => {
  it('reports Node, Cloudflare Wrangler auth, malformed gh JSON, and blocks public repos in Cloudflare mode via doctor', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-doctor-'));
    tempDirs.push(dir);

    const publicReport = await runDoctorCommand({
      targetDir: dir,
      mode: 'cloudflare',
      nodeVersion: '24.1.0',
      exec: async (cmd) => {
        if (cmd === 'npx') {
          return { ok: true, stdout: '| Account Name | Alder Family |\n', stderr: '' };
        }
        return {
          ok: true,
          stdout: JSON.stringify({ visibility: 'PUBLIC', nameWithOwner: 'user/my-family' }),
          stderr: '',
        };
      },
    });
    expect(publicReport.ok).toBe(false);
    expect(publicReport.wrangler_logged_in).toBe(true);
    expect(publicReport.repo_visibility).toBe('public');
    expect(publicReport.checks.some((c) => c.id === 'repo_privacy_guard' && c.status === 'fail')).toBe(true);

    const privateReport = await runDoctorCommand({
      targetDir: dir,
      mode: 'cloudflare',
      nodeVersion: '18.0.0',
      exec: async (cmd) => {
        if (cmd === 'npx') {
          return { ok: false, stdout: 'You are not authenticated.', stderr: '' };
        }
        return {
          ok: true,
          stdout: JSON.stringify({ visibility: 'PRIVATE', nameWithOwner: 'user/private-family' }),
          stderr: '',
        };
      },
    });
    expect(privateReport.ok).toBe(false);
    expect(privateReport.wrangler_logged_in).toBe(false);
    expect(privateReport.repo_visibility).toBe('private');

    // Malformed JSON from gh falls back to unknown
    const unknownReport = await runDoctorCommand({
      targetDir: dir,
      mode: 'static',
      nodeVersion: 'v24.0.0',
      exec: async () => ({ ok: true, stdout: '{not-json', stderr: '' }),
    });
    expect(unknownReport.ok).toBe(true);
    expect(unknownReport.repo_visibility).toBe('unknown');

    // Cloudflare mode with unparseable Node version, generic Wrangler whoami, and unavailable gh CLI
    const fallbackReport = await runDoctorCommand({
      targetDir: dir,
      mode: 'cloudflare',
      nodeVersion: 'unknown',
      exec: async (cmd) =>
        cmd === 'npx'
          ? { ok: true, stdout: 'You are logged in.', stderr: '' }
          : { ok: false, stdout: '', stderr: 'gh not installed' },
    });
    expect(fallbackReport.ok).toBe(false);
    expect(fallbackReport.cloudflare_account).toBe('Authenticated Cloudflare account');
    expect(fallbackReport.repo_visibility).toBe('unknown');
  });

  it('provisions Cloudflare D1/R2, pipes secrets without leaking them, deploys, and is idempotent on re-run', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-setup-cf-'));
    tempDirs.push(dir);
    const stdinSecrets: Record<string, string> = {};

    const privateDoctorExec = async (cmd: string) =>
      cmd === 'npx'
        ? { ok: true, stdout: 'Account Name | Alder Family', stderr: '' }
        : {
            ok: true,
            stdout: JSON.stringify({ visibility: 'PRIVATE', nameWithOwner: 'user/alder-archive' }),
            stderr: '',
          };

    const result = await runSetupCommand({
      targetDir: dir,
      mode: 'cloudflare',
      family: 'Alder',
      accent: '#2F5245',
      adminEmail: 'steward@example.com',
      doctorExec: privateDoctorExec,
      exec: async ({ args, stdin }) => {
        const key = args.join(' ');
        if (key.includes('d1 create')) {
          return {
            ok: true,
            stdout: 'database_id = "11111111-2222-3333-4444-555555555555"',
            stderr: '',
          };
        }
        if (key.includes('r2 bucket create')) {
          return { ok: true, stdout: 'Created bucket', stderr: '' };
        }
        if (key.includes('secret put')) {
          stdinSecrets[args[3] ?? ''] = stdin ?? '';
          return { ok: true, stdout: 'Success', stderr: '' };
        }
        if (key.includes('deploy')) {
          return { ok: true, stdout: 'Deployed https://alder-archive.example.workers.dev', stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      },
    });

    expect(result.d1DatabaseId).toBe('11111111-2222-3333-4444-555555555555');
    expect(result.deployedUrl).toBe('https://alder-archive.example.workers.dev');
    expect(result.secretsConfigured).toEqual(['SESSION_SECRET', 'BOOTSTRAP_ADMIN_EMAIL']);
    expect(stdinSecrets['SESSION_SECRET']!.trim().length).toBeGreaterThanOrEqual(32);
    expect(stdinSecrets['BOOTSTRAP_ADMIN_EMAIL']!.trim()).toBe('steward@example.com');
    expect(JSON.stringify(result)).not.toContain(stdinSecrets['SESSION_SECRET']!.trim());

    const wranglerContent = await readFile(path.join(dir, 'wrangler.jsonc'), 'utf8');
    expect(wranglerContent).toContain('11111111-2222-3333-4444-555555555555');

    // Second run is idempotent: skips scaffold & D1 creation, handles existing R2 bucket cleanly
    const second = await runSetupCommand({
      targetDir: dir,
      mode: 'cloudflare',
      family: 'Alder',
      adminEmail: 'steward@example.com',
      skipDeploy: true,
      doctorExec: privateDoctorExec,
      exec: async ({ args }) => {
        if (args.join(' ').includes('r2 bucket create')) {
          return { ok: false, stdout: '', stderr: 'Bucket already exists' };
        }
        return { ok: true, stdout: 'ok', stderr: '' };
      },
    });
    expect(second.steps.find((s) => s.step === 'scaffold')?.status).toBe('skipped');
    expect(second.steps.find((s) => s.step === 'provision_d1')?.status).toBe('skipped');
    expect(second.steps.find((s) => s.step === 'provision_r2')?.status).toBe('skipped');
    expect(second.steps.find((s) => s.step === 'deploy')?.status).toBe('skipped');

    // Non-ASCII family slug fallback and Wrangler output without UUID or workers.dev URL
    const dir2 = await mkdtemp(path.join(os.tmpdir(), 'kinloom-setup-slug-'));
    tempDirs.push(dir2);
    const minimal = await runSetupCommand({
      targetDir: dir2,
      mode: 'cloudflare',
      family: '!!!',
      adminEmail: 'steward@example.com',
      doctorExec: async () => ({ ok: false, stdout: '', stderr: '' }),
      exec: async () => ({ ok: true, stdout: 'done', stderr: '' }),
    });
    expect(minimal.r2BucketName).toBe('kinloom-archive-media');
    expect(minimal.d1DatabaseId).toBeNull();
    expect(minimal.deployedUrl).toBeNull();
  });

  it('surfaces Wrangler failures cleanly across D1, R2, secret put, and deploy stages', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-setup-err-'));
    tempDirs.push(dir);
    const okDoctor = async () => ({ ok: false, stdout: '', stderr: '' });

    // D1 failure
    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'a@example.com',
        doctorExec: okDoctor,
        exec: async () => ({ ok: false, stdout: '', stderr: 'D1 quota exceeded' }),
      })
    ).rejects.toThrow(/Failed to create Cloudflare D1/);

    // R2 failure (non-already-exists)
    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'a@example.com',
        doctorExec: okDoctor,
        exec: async ({ args }) =>
          args.join(' ').includes('d1 create')
            ? { ok: true, stdout: '"database_id": "11111111-2222-3333-4444-555555555555"', stderr: '' }
            : { ok: false, stdout: '', stderr: 'R2 permission denied' },
      })
    ).rejects.toThrow(/Failed to create Cloudflare R2/);

    // SESSION_SECRET failure
    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'a@example.com',
        doctorExec: okDoctor,
        exec: async ({ args }) =>
          args.join(' ').includes('SESSION_SECRET')
            ? { ok: false, stdout: '', stderr: 'secret error' }
            : { ok: true, stdout: 'ok', stderr: '' },
      })
    ).rejects.toThrow(/Failed to set SESSION_SECRET/);

    // BOOTSTRAP_ADMIN_EMAIL failure
    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'a@example.com',
        doctorExec: okDoctor,
        exec: async ({ args }) =>
          args.join(' ').includes('BOOTSTRAP_ADMIN_EMAIL')
            ? { ok: false, stdout: '', stderr: 'email secret error' }
            : { ok: true, stdout: 'ok', stderr: '' },
      })
    ).rejects.toThrow(/Failed to set BOOTSTRAP_ADMIN_EMAIL/);

    // Deploy failure
    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'a@example.com',
        doctorExec: okDoctor,
        exec: async ({ args }) =>
          args.join(' ').includes('deploy')
            ? { ok: false, stdout: '', stderr: 'deploy boom' }
            : { ok: true, stdout: 'ok', stderr: '' },
      })
    ).rejects.toThrow(/Wrangler deploy failed/);
  });

  it('refuses private Cloudflare setup on a public GitHub repo, supports static/dry-run modes, and dispatches via runCli', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-setup-static-'));
    tempDirs.push(dir);

    await expect(
      runSetupCommand({
        targetDir: dir,
        mode: 'cloudflare',
        family: 'Alder',
        adminEmail: 'steward@example.com',
        doctorExec: async () => ({
          ok: true,
          stdout: JSON.stringify({ visibility: 'PUBLIC', nameWithOwner: 'user/public-oops' }),
          stderr: '',
        }),
      })
    ).rejects.toThrow(/Switch the repository visibility to Private/);

    // Dry-run Cloudflare mode
    const dryRes = await runSetupCommand({
      targetDir: dir,
      mode: 'cloudflare',
      family: 'Alder',
      adminEmail: 'steward@example.com',
      dryRun: true,
      doctorExec: async () => ({ ok: false, stdout: '', stderr: '' }),
    });
    expect(dryRes.steps.every((s) => s.status === 'pass' || s.status === 'skipped')).toBe(true);

    // Static GitHub Pages mode (first run creates workflows, second run preserves them)
    const staticRes = await runSetupCommand({
      targetDir: dir,
      mode: 'static',
      family: 'Lincoln',
      doctorExec: async () => ({ ok: false, stdout: '', stderr: '' }),
    });
    expect(staticRes.mode).toBe('static');
    const pagesWorkflow = await readFile(path.join(dir, STATIC_DEPLOY_PAGES_WORKFLOW_FILENAME), 'utf8');
    expect(pagesWorkflow).toContain('deploy-pages');
    expect(pagesWorkflow).toContain('actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce');
    expect(pagesWorkflow).toContain('actions/upload-pages-artifact@184611a949513b20f61dfa428290541c8711cfdf');
    expect(pagesWorkflow).toContain('actions/deploy-pages@368f82528645a54fb793d4d04e342629a3f51346');
    expect(pagesWorkflow).toContain('kinloom prerender-static --dist dist');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression syntax
    expect(pagesWorkflow).toContain("VITE_BASE_PATH: ${{ vars.VITE_BASE_PATH || '' }}");
    expect(await readFile(path.join(dir, STATIC_AUTO_UPDATE_WORKFLOW_FILENAME), 'utf8')).toContain(
      'kinloom/auto-update'
    );
    const staticAgain = await runSetupCommand({
      targetDir: dir,
      mode: 'static',
      family: 'Lincoln',
      doctorExec: async () => ({ ok: false, stdout: '', stderr: '' }),
    });
    expect(staticAgain.steps.find((s) => s.step === 'scaffold')?.status).toBe('skipped');

    // Dispatch through runCli for doctor and setup without spawning live wrangler
    const out: string[] = [];
    const io = { stdout: (m: string) => out.push(m), stderr: (m: string) => out.push(m) };
    expect(await runCli(['doctor', '--mode', 'static', '--json'], { cwd: dir, io })).toBe(0);
    expect(await runCli(['doctor', '--mode', 'static'], { cwd: dir, io })).toBe(0);
    expect(
      await runCli(
        [
          'setup',
          '--mode',
          'static',
          '--family',
          'Alder',
          '--title',
          'Alder Archive',
          '--admin-email',
          'steward@example.com',
          '--accent',
          '#2F5245',
          '--dry-run',
          '--skip-deploy',
          '--allow-public-repo',
        ],
        { cwd: dir, io }
      )
    ).toBe(0);
    expect(await runCli(['setup', '--mode', 'invalid', '--family', 'Alder'], { cwd: dir, io })).not.toBe(0);

    // Validation errors
    await expect(runSetupCommand({ targetDir: dir, mode: 'static', family: '   ' })).rejects.toThrow(
      /--family/
    );
    await expect(runSetupCommand({ targetDir: dir, mode: 'cloudflare', family: 'Alder' })).rejects.toThrow(
      /--admin-email/
    );
    await writeFile(path.join(dir, 'dummy.txt'), 'ok', 'utf8');
  });
});
