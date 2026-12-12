import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runStaticUpdateCommand, STATIC_AUTO_UPDATE_WORKFLOW_FILENAME } from './update.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('CLI static GitHub Pages auto-PR updater', () => {
  it('scaffolds pinned kinloom-auto-update.yml workflow and builds a clear PR body when an update is available', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-static-update-'));
    tempDirs.push(dir);
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'alder-static-archive', dependencies: { '@kinloom/ui': '^0.91.0' } }, null, 2),
      'utf8'
    );

    const result = await runStaticUpdateCommand({
      targetDir: dir,
      latestVersion: '0.92.0',
      scaffoldWorkflow: true,
    });

    expect(result.currentVersion).toBe('0.91.0');
    expect(result.latestVersion).toBe('0.92.0');
    expect(result.bumpKind).toBe('minor');
    expect(result.updateAvailable).toBe(true);
    expect(result.workflowWritten).toBe(STATIC_AUTO_UPDATE_WORKFLOW_FILENAME);
    expect(result.prBody).toContain('v0.91.0');
    expect(result.prBody).toContain('v0.92.0');
    expect(result.prBody).toContain('Revert');

    const workflowYaml = await readFile(path.join(dir, STATIC_AUTO_UPDATE_WORKFLOW_FILENAME), 'utf8');
    expect(workflowYaml).toContain('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1');
    expect(workflowYaml).toContain('pull-requests: write');
    expect(workflowYaml).toContain('gh pr create');

    // Re-running without force skips overwriting existing workflow; up-to-date yields null prBody
    const secondRun = await runStaticUpdateCommand({
      targetDir: dir,
      latestVersion: '0.91.0',
      scaffoldWorkflow: true,
      force: false,
    });
    expect(secondRun.workflowWritten).toBeNull();
    expect(secondRun.updateAvailable).toBe(false);
    expect(secondRun.prBody).toBeNull();
  });

  it('queries npm registry via fetchImpl, handles missing package.json, and surfaces registry errors cleanly', async () => {
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-static-empty-'));
    tempDirs.push(emptyDir);

    const okResult = await runStaticUpdateCommand({
      targetDir: emptyDir,
      fetchImpl: async () =>
        new Response(JSON.stringify({ version: '0.91.2' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    expect(okResult.currentVersion).toBe('0.0.0');
    expect(okResult.latestVersion).toBe('0.91.2');
    expect(okResult.updateAvailable).toBe(true);

    await expect(
      runStaticUpdateCommand({
        targetDir: emptyDir,
        fetchImpl: async () => new Response('down', { status: 503 }),
      })
    ).rejects.toThrow(/HTTP 503/);

    await expect(
      runStaticUpdateCommand({
        targetDir: emptyDir,
        fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
      })
    ).rejects.toThrow(/did not include a version field/);
  });
});
