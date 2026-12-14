import type { BookBackendContext } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createGitHubActionsBookBackend,
  parseBookPublishWorkflowYaml,
  renderBookPublishWorkflowYaml,
} from './index.js';

function makeCtx(overrides: Partial<BookBackendContext> = {}): BookBackendContext {
  return {
    siteOrigin: 'https://archive.example.com',
    currentContentHash: 'sha256:current',
    publishedContentHash: 'sha256:old',
    engineVersion: '2.0.0',
    publishedEngineVersion: '2.0.0',
    pluginVersion: '0.142.0',
    syncedPluginVersion: '0.142.0',
    lastBuildAt: '2026-12-08T06:00:00Z',
    lastBuildStatus: 'succeeded',
    nowIso: '2026-12-09T12:00:00Z',
    ...overrides,
  };
}

function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe('@kinloom/book-backend-github-actions', () => {
  it('renders and round-trip parses workflow YAML with version and schedule metadata', () => {
    const yaml = renderBookPublishWorkflowYaml({
      pluginVersion: '0.142.0',
      cron: '30 5 * * *',
      scheduleEnabled: true,
    });
    expect(yaml).toContain('@kinloom/cli@0.142.0');
    expect(yaml).toContain('/api/plugins/book-publishing/build-check');
    expect(yaml).toContain('cron: "30 5 * * *"');
    expect(yaml).toContain(
      'https://github.com/typst/typst/releases/latest/download/typst-x86_64-unknown-linux-musl.tar.xz'
    );
    expect(yaml).toContain('echo "$HOME/.local/bin" >> "$GITHUB_PATH"');
    expect(yaml).toContain('"$HOME/.local/bin/typst" --version');
    expect(yaml).not.toContain('typst.community');

    const parsed = parseBookPublishWorkflowYaml(yaml);
    expect(parsed).toEqual({
      pluginVersion: '0.142.0',
      cron: '30 5 * * *',
      scheduleEnabled: true,
    });

    const pausedYaml = renderBookPublishWorkflowYaml({
      pluginVersion: '0.142.0',
      cron: '30 5 * * *',
      scheduleEnabled: false,
    });
    expect(parseBookPublishWorkflowYaml(pausedYaml)).toEqual({
      pluginVersion: '0.142.0',
      cron: '30 5 * * *',
      scheduleEnabled: false,
    });
  });

  it('dispatches workflow_dispatch when content changed or forced, and skips when up to date', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const backend = createGitHubActionsBookBackend({
      owner: 'example-org',
      repo: 'example-archive',
      githubToken: 'ghp_test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const skipped = await backend.triggerBuild(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(skipped.accepted).toBe(false);
    expect(skipped.status).toBe('skipped_unchanged');
    expect(fetchMock).not.toHaveBeenCalled();

    const dispatched = await backend.triggerBuild(makeCtx(), {
      force: false,
      reason: 'admin-button',
    });
    expect(dispatched.accepted).toBe(true);
    expect(dispatched.status).toBe('queued');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/actions/workflows/kinloom-book-publish.yml/dispatches');
    expect(init.method).toBe('POST');
  });

  it('reads and updates cron schedule directly in the GitHub Actions workflow YAML', async () => {
    let storedYaml = renderBookPublishWorkflowYaml({
      pluginVersion: '0.142.0',
      cron: '0 6 * * *',
      scheduleEnabled: true,
    });
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { content: string };
        storedYaml = Buffer.from(body.content, 'base64').toString('utf8');
        return new Response(
          JSON.stringify({
            commit: { html_url: 'https://github.com/example-org/example-archive/commit/abc' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ sha: 'sha-1', content: encodeBase64(storedYaml) }), {
        status: 200,
      });
    });

    const backend = createGitHubActionsBookBackend({
      owner: 'example-org',
      repo: 'example-archive',
      githubToken: 'ghp_test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const before = await backend.getSchedule(makeCtx());
    expect(before.enabled).toBe(true);
    expect(before.cron).toBe('0 6 * * *');

    const after = await backend.updateSchedule(makeCtx(), {
      enabled: true,
      cron: '15 4 * * 0',
      timezone: 'UTC',
    });
    expect(after.cron).toBe('15 4 * * 0');
    expect(parseBookPublishWorkflowYaml(storedYaml).cron).toBe('15 4 * * 0');
  });

  it('monitors health, inspects setup, and preserves schedule when syncing workflow YAML to a new npm version', async () => {
    let storedYaml = renderBookPublishWorkflowYaml({
      pluginVersion: '0.141.0',
      cron: '45 3 * * *',
      scheduleEnabled: true,
    });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/runs')) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 99,
                status: 'completed',
                conclusion: 'success',
                html_url: 'https://github.com/example-org/example-archive/actions/runs/99',
                updated_at: '2026-12-09T03:46:00Z',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { content: string };
        storedYaml = Buffer.from(body.content, 'base64').toString('utf8');
        return new Response(
          JSON.stringify({
            commit: { html_url: 'https://github.com/example-org/example-archive/commit/def' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ sha: 'sha-old', content: encodeBase64(storedYaml) }), {
        status: 200,
      });
    });

    const backend = createGitHubActionsBookBackend({
      owner: 'example-org',
      repo: 'example-archive',
      githubToken: 'ghp_test',
      ciPublishTokenConfigured: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const healthBefore = await backend.getHealth(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(healthBefore.monitored).toBe(true);
    expect(healthBefore.pluginVersionDrift).toBe(true);
    expect(healthBefore.status).toBe('degraded');

    const setup = await backend.inspectSetup(makeCtx());
    expect(setup.ready).toBe(true);

    const sync = await backend.syncDeployment(makeCtx(), {
      targetVersion: '0.142.0',
      preserveSchedule: true,
      dryRun: false,
    });
    expect(sync.updated).toBe(true);
    expect(sync.changeUrl).toContain('/commit/def');

    const parsedAfter = parseBookPublishWorkflowYaml(storedYaml);
    expect(parsedAfter.pluginVersion).toBe('0.142.0');
    expect(parsedAfter.cron).toBe('45 3 * * *');
    expect(parsedAfter.scheduleEnabled).toBe(true);

    const healthAfter = await backend.getHealth(
      makeCtx({ currentContentHash: 'sha256:same', publishedContentHash: 'sha256:same' })
    );
    expect(healthAfter.pluginVersionDrift).toBe(false);
    expect(healthAfter.status).toBe('healthy');
  });

  it('reports unconfigured state cleanly when repository or token is missing', async () => {
    const backend = createGitHubActionsBookBackend({ owner: '', repo: '', githubToken: '' });
    const health = await backend.getHealth(makeCtx());
    expect(health.status).toBe('unconfigured');
    const setup = await backend.inspectSetup(makeCtx());
    expect(setup.ready).toBe(false);
    const trigger = await backend.triggerBuild(makeCtx());
    expect(trigger.accepted).toBe(false);
  });

  it('accepts valid prerelease semver versions and rejects malformed pluginVersion or cron values in renderBookPublishWorkflowYaml', () => {
    const prereleaseYaml = renderBookPublishWorkflowYaml({
      pluginVersion: '0.153.2-rc.1',
      cron: '0 6 * * *',
      scheduleEnabled: true,
    });
    expect(prereleaseYaml).toContain('# kinloom-book-backend-version: 0.153.2-rc.1');
    expect(prereleaseYaml).toContain('npx --yes "@kinloom/cli@0.153.2-rc.1"');
    expect(parseBookPublishWorkflowYaml(prereleaseYaml).pluginVersion).toBe('0.153.2-rc.1');

    const invalidVersions = [
      '',
      ' 0.153.2',
      '0.153.2 ',
      '0.153.2\n',
      'v0.153.2',
      '0.153',
      '0.153.2" # INERT_QUOTE_BREAKOUT_MARKER\n# INERT_NEWLINE_YAML_MARKER: true',
      '0.153.2"; id #',
      '0.153.2$(whoami)',
      '0.153.2`whoami`',
      '0.153.2 | cat /etc/passwd',
      '0.153.2 && echo hi',
      '0.153.2-',
      `0.153.2-${'a'.repeat(60)}`,
    ];
    for (const invalidVersion of invalidVersions) {
      expect(
        () =>
          renderBookPublishWorkflowYaml({
            pluginVersion: invalidVersion,
            cron: '0 6 * * *',
            scheduleEnabled: true,
          }),
        `Expected invalid version ${JSON.stringify(invalidVersion)} to throw`
      ).toThrow();
    }

    const invalidCrons = [
      '0 6 * * *\n# INERT_NEWLINE_YAML_MARKER: true',
      '0\n6 * * *',
      '0 6 * * *"',
      '0 6 * *',
      '0 6 * * * $(id)',
      '0\t6 * * *',
    ];
    for (const invalidCron of invalidCrons) {
      expect(
        () =>
          renderBookPublishWorkflowYaml({
            pluginVersion: '0.153.2',
            cron: invalidCron,
            scheduleEnabled: true,
          }),
        `Expected invalid cron ${JSON.stringify(invalidCron)} to throw`
      ).toThrow();
    }
  });

  it('returns pluginVersion null for corrupted workflow headers so updateSchedule falls back to ctx.pluginVersion', async () => {
    const corruptedYaml = `# Managed by @kinloom/book-backend-github-actions
# kinloom-book-backend-version: 0.153.2" # injected
# kinloom-book-schedule-enabled: true
# kinloom-book-schedule-cron: 0 6 * * *
on:
  schedule:
    - cron: "0 6 * * *"
`;
    const parsedCorrupted = parseBookPublishWorkflowYaml(corruptedYaml);
    expect(parsedCorrupted.pluginVersion).toBeNull();
    expect(parsedCorrupted.cron).toBe('0 6 * * *');

    let writtenYaml = '';
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { content: string };
        writtenYaml = Buffer.from(body.content, 'base64').toString('utf8');
        return new Response(
          JSON.stringify({
            commit: { html_url: 'https://github.com/example-org/example-archive/commit/ghi' },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ sha: 'sha-bad', content: encodeBase64(corruptedYaml) }), {
        status: 200,
      });
    });

    const backend = createGitHubActionsBookBackend({
      owner: 'example-org',
      repo: 'example-archive',
      githubToken: 'ghp_test',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await backend.updateSchedule(makeCtx({ pluginVersion: '0.153.2' }), {
      enabled: true,
      cron: '15 4 * * 0',
      timezone: 'UTC',
    });
    expect(parseBookPublishWorkflowYaml(writtenYaml)).toEqual({
      pluginVersion: '0.153.2',
      cron: '15 4 * * 0',
      scheduleEnabled: true,
    });
  });

  it('normalizes multi-space cron expressions and parses large whitespace header lines linearly', () => {
    const rendered = renderBookPublishWorkflowYaml({
      pluginVersion: '0.156.0',
      cron: '  0   6   *  *   *  ',
      scheduleEnabled: true,
    });
    expect(rendered).toContain('# kinloom-book-schedule-cron: 0 6 * * *');
    expect(rendered).toContain('- cron: "0 6 * * *"');
    expect(rendered).toContain('npx --yes "@kinloom/cli@0.156.0"');

    const whitespaceHeavyHeader = `# kinloom-book-backend-version: 0.156.0${' '.repeat(20_000)}\n# kinloom-book-schedule-cron: 0   6   *  *  *${' '.repeat(20_000)}\n`;
    const parsed = parseBookPublishWorkflowYaml(whitespaceHeavyHeader);
    expect(parsed.pluginVersion).toBe('0.156.0');
    expect(parsed.cron).toBe('0 6 * * *');
  });
});
