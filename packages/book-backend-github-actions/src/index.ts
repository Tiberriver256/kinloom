import {
  type BookBackendBuildStatus,
  type BookBackendChangeCheckResult,
  type BookBackendContext,
  type BookBackendHealthReport,
  type BookBackendScheduleState,
  type BookBackendScheduleUpdate,
  BookBackendScheduleUpdateSchema,
  type BookBackendSetupCheck,
  type BookBackendSetupReport,
  type BookBackendSyncDeploymentRequest,
  type BookBackendSyncDeploymentResult,
  type BookBackendTriggerRequest,
  type BookBackendTriggerResult,
  type BookPublishingBackend,
  evaluateBookBackendChangeCheck,
} from '@kinloom/core';
import {
  DEFAULT_BOOK_PUBLISH_CRON,
  DEFAULT_BOOK_PUBLISH_WORKFLOW_PATH,
  parseBookPublishWorkflowYaml,
  renderBookPublishWorkflowYaml,
} from './workflowYaml.js';

export {
  type BookPublishWorkflowSpec,
  DEFAULT_BOOK_PUBLISH_CRON,
  DEFAULT_BOOK_PUBLISH_WORKFLOW_PATH,
  type ParsedBookPublishWorkflow,
  parseBookPublishWorkflowYaml,
  renderBookPublishWorkflowYaml,
} from './workflowYaml.js';

export const GITHUB_ACTIONS_BOOK_BACKEND_ID = 'kinloom-book-backend-github-actions';
export const GITHUB_ACTIONS_BOOK_BACKEND_VERSION = '0.159.11';
export const DEFAULT_GITHUB_API_BASE_URL = 'https://api.github.com';

export interface GitHubActionsBookBackendOptions {
  readonly owner: string;
  readonly repo: string;
  readonly branch?: string | undefined;
  readonly workflowPath?: string | undefined;
  readonly githubToken?: string | null | undefined;
  readonly ciPublishTokenConfigured?: boolean | undefined;
  readonly defaultCron?: string | undefined;
  readonly githubApiBaseUrl?: string | undefined;
  readonly version?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

interface GitHubContentFile {
  readonly sha: string;
  readonly content: string;
  readonly htmlUrl: string | null;
}

interface GitHubWorkflowRunSummary {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly htmlUrl: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function decodeUtf8Base64(encoded: string): string {
  const cleaned = encoded.replaceAll(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function mapGitHubRunToBuildStatus(run: GitHubWorkflowRunSummary | null): BookBackendBuildStatus {
  if (!run) {
    return 'idle';
  }
  if (run.status === 'queued' || run.status === 'waiting' || run.status === 'pending') {
    return 'queued';
  }
  if (run.status === 'in_progress') {
    return 'running';
  }
  if (run.status === 'completed') {
    if (run.conclusion === 'success') {
      return 'succeeded';
    }
    if (run.conclusion === 'skipped') {
      return 'skipped_unchanged';
    }
    return 'failed';
  }
  return 'idle';
}

function encodeWorkflowPathSegments(workflowPath: string): string {
  return workflowPath
    .replace(/^\/+/, '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function extractWorkflowFilename(workflowPath: string): string {
  const parts = workflowPath.replace(/^\/+/, '').split('/');
  return parts[parts.length - 1] ?? 'kinloom-book-publish.yml';
}

/**
 * GitHub Actions book publishing backend plugin.
 * Implements the shared `BookPublishingBackend` interface:
 * - External GitHub Actions schedule polls Kinloom Server's content hash
 * - Admin-only manual dispatch (`workflow_dispatch`)
 * - Inspect & update cron schedule directly in `.github/workflows/kinloom-book-publish.yml`
 * - Health monitoring (Actions runs, content-hash drift, workflow version drift)
 * - Setup preflight verification & automatic workflow YAML sync on npm plugin updates
 */
export function createGitHubActionsBookBackend(
  options: GitHubActionsBookBackendOptions
): BookPublishingBackend {
  const owner = options.owner.trim();
  const repo = options.repo.trim();
  const branch = options.branch?.trim() || 'main';
  const workflowPath = options.workflowPath?.trim() || DEFAULT_BOOK_PUBLISH_WORKFLOW_PATH;
  const workflowFilename = extractWorkflowFilename(workflowPath);
  const defaultCron = options.defaultCron?.trim() || DEFAULT_BOOK_PUBLISH_CRON;
  const apiBase = (options.githubApiBaseUrl?.trim() || DEFAULT_GITHUB_API_BASE_URL).replace(/\/+$/, '');
  const version = options.version?.trim() || GITHUB_ACTIONS_BOOK_BACKEND_VERSION;
  const githubToken = options.githubToken?.trim() || '';

  function resolveFetch(ctx: BookBackendContext): typeof fetch {
    return options.fetchImpl ?? ctx.fetchImpl ?? globalThis.fetch;
  }

  function buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': `kinloom-book-backend-github-actions/${version}`,
    };
    if (githubToken) {
      headers['Authorization'] = `Bearer ${githubToken}`;
    }
    return headers;
  }

  async function fetchWorkflowFile(ctx: BookBackendContext): Promise<GitHubContentFile | null> {
    if (!owner || !repo || !githubToken) {
      return null;
    }
    const fetchFn = resolveFetch(ctx);
    const url = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeWorkflowPathSegments(workflowPath)}?ref=${encodeURIComponent(branch)}`;
    const response = await fetchFn(url, { method: 'GET', headers: buildHeaders() });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`GitHub Contents API returned HTTP ${response.status} while reading ${workflowPath}.`);
    }
    const body = (await response.json()) as {
      sha?: string;
      content?: string;
      html_url?: string;
    };
    if (!body.sha || typeof body.content !== 'string') {
      throw new Error(`Unexpected GitHub Contents API response for ${workflowPath}.`);
    }
    return {
      sha: body.sha,
      content: decodeUtf8Base64(body.content),
      htmlUrl: typeof body.html_url === 'string' ? body.html_url : null,
    };
  }

  async function putWorkflowFile(
    ctx: BookBackendContext,
    params: {
      readonly yaml: string;
      readonly message: string;
      readonly existingSha: string | null;
    }
  ): Promise<{ readonly commitUrl: string | null }> {
    if (!owner || !repo || !githubToken) {
      throw new Error(
        'GitHub Actions backend requires owner, repo, and githubToken to update workflow YAML.'
      );
    }
    const fetchFn = resolveFetch(ctx);
    const url = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeWorkflowPathSegments(workflowPath)}`;
    const payload: Record<string, unknown> = {
      message: params.message,
      content: encodeUtf8Base64(params.yaml),
      branch,
    };
    if (params.existingSha) {
      payload['sha'] = params.existingSha;
    }
    const response = await fetchFn(url, {
      method: 'PUT',
      headers: {
        ...buildHeaders(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`GitHub Contents API returned HTTP ${response.status} while writing ${workflowPath}.`);
    }
    const body = (await response.json()) as {
      commit?: { html_url?: string };
      content?: { html_url?: string };
    };
    return {
      commitUrl: body.commit?.html_url ?? body.content?.html_url ?? null,
    };
  }

  async function fetchLatestWorkflowRun(ctx: BookBackendContext): Promise<GitHubWorkflowRunSummary | null> {
    if (!owner || !repo || !githubToken) {
      return null;
    }
    const fetchFn = resolveFetch(ctx);
    const url = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowFilename)}/runs?per_page=1`;
    const response = await fetchFn(url, { method: 'GET', headers: buildHeaders() });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`GitHub Actions API returned HTTP ${response.status} while querying workflow runs.`);
    }
    const body = (await response.json()) as {
      workflow_runs?: Array<{
        id?: number;
        status?: string;
        conclusion?: string | null;
        html_url?: string;
        created_at?: string;
        updated_at?: string;
      }>;
    };
    const first = body.workflow_runs?.[0];
    if (!first || typeof first.id !== 'number') {
      return null;
    }
    return {
      id: first.id,
      status: first.status ?? 'unknown',
      conclusion: first.conclusion ?? null,
      htmlUrl: first.html_url ?? null,
      createdAt: first.created_at ?? null,
      updatedAt: first.updated_at ?? null,
    };
  }

  return {
    id: GITHUB_ACTIONS_BOOK_BACKEND_ID,
    kind: 'github-actions',
    displayName: 'GitHub Actions Scheduled Publisher',
    version,
    capabilities: {
      supportsLiveHealth: true,
      supportsSchedule: true,
      supportsManualTrigger: true,
      supportsDeploymentSync: true,
    },

    async checkForChanges(ctx: BookBackendContext): Promise<BookBackendChangeCheckResult> {
      return evaluateBookBackendChangeCheck(ctx, false);
    },

    async triggerBuild(
      ctx: BookBackendContext,
      request?: BookBackendTriggerRequest
    ): Promise<BookBackendTriggerResult> {
      if (!owner || !repo || !githubToken) {
        return {
          accepted: false,
          status: 'failed',
          runId: null,
          runUrl: null,
          message:
            'GitHub Actions backend is not configured (missing owner, repo, or GitHub token in Site Admin).',
          triggeredAt: ctx.nowIso,
        };
      }
      const force = Boolean(request?.force);
      const changeCheck = evaluateBookBackendChangeCheck(ctx, force);
      if (!changeCheck.needsRebuild) {
        return {
          accepted: false,
          status: 'skipped_unchanged',
          runId: null,
          runUrl: null,
          message:
            'Books are already up to date with the current archive content hash. Pass force=true to rebuild anyway.',
          triggeredAt: ctx.nowIso,
        };
      }

      const fetchFn = resolveFetch(ctx);
      const url = `${apiBase}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowFilename)}/dispatches`;
      const response = await fetchFn(url, {
        method: 'POST',
        headers: {
          ...buildHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ref: branch,
          inputs: {
            force: force ? 'true' : 'false',
            reason: request?.reason?.trim() || 'manual-admin-trigger',
          },
        }),
      });
      if (!response.ok) {
        return {
          accepted: false,
          status: 'failed',
          runId: null,
          runUrl: null,
          message: `GitHub Actions workflow_dispatch failed with HTTP ${response.status}.`,
          triggeredAt: ctx.nowIso,
        };
      }

      return {
        accepted: true,
        status: 'queued',
        runId: null,
        runUrl: `https://github.com/${owner}/${repo}/actions/workflows/${workflowFilename}`,
        message: `Dispatched ${workflowPath} on ${owner}/${repo} (${branch}).`,
        triggeredAt: ctx.nowIso,
      };
    },

    async getSchedule(ctx: BookBackendContext): Promise<BookBackendScheduleState> {
      if (!owner || !repo || !githubToken) {
        return {
          supported: true,
          enabled: false,
          cron: defaultCron,
          timezone: 'UTC',
          description: 'GitHub Actions backend is not configured yet.',
          lastRunAt: ctx.lastBuildAt,
          nextRunAt: null,
          source: workflowPath,
        };
      }
      const file = await fetchWorkflowFile(ctx);
      if (!file) {
        return {
          supported: true,
          enabled: false,
          cron: defaultCron,
          timezone: 'UTC',
          description: `Workflow file ${workflowPath} has not been installed yet. Run Sync Deployment to create it.`,
          lastRunAt: ctx.lastBuildAt,
          nextRunAt: null,
          source: workflowPath,
        };
      }
      const parsed = parseBookPublishWorkflowYaml(file.content);
      return {
        supported: true,
        enabled: parsed.scheduleEnabled,
        cron: parsed.cron ?? defaultCron,
        timezone: 'UTC',
        description: parsed.scheduleEnabled
          ? `Scheduled via GitHub Actions (${parsed.cron ?? defaultCron} UTC).`
          : 'GitHub Actions schedule is paused (manual admin dispatch still works).',
        lastRunAt: ctx.lastBuildAt,
        nextRunAt: null,
        source: workflowPath,
      };
    },

    async updateSchedule(
      ctx: BookBackendContext,
      update: BookBackendScheduleUpdate
    ): Promise<BookBackendScheduleState> {
      const validated = BookBackendScheduleUpdateSchema.parse(update);
      const existing = await fetchWorkflowFile(ctx);
      const existingParsed = existing ? parseBookPublishWorkflowYaml(existing.content) : null;
      const targetVersion = existingParsed?.pluginVersion ?? ctx.pluginVersion;
      const nextYaml = renderBookPublishWorkflowYaml({
        pluginVersion: targetVersion,
        cron: validated.cron,
        scheduleEnabled: validated.enabled,
        siteUrl: ctx.siteOrigin,
      });

      await putWorkflowFile(ctx, {
        yaml: nextYaml,
        existingSha: existing?.sha ?? null,
        message: validated.enabled
          ? `chore(books): update GitHub Actions book publish schedule to "${validated.cron}"`
          : 'chore(books): pause GitHub Actions book publish schedule',
      });

      return {
        supported: true,
        enabled: validated.enabled,
        cron: validated.cron,
        timezone: validated.timezone,
        description: validated.enabled
          ? `Scheduled via GitHub Actions (${validated.cron} ${validated.timezone}).`
          : 'GitHub Actions schedule is paused (manual admin dispatch still works).',
        lastRunAt: ctx.lastBuildAt,
        nextRunAt: null,
        source: workflowPath,
      };
    },

    async getHealth(ctx: BookBackendContext): Promise<BookBackendHealthReport> {
      const contentHashDrift =
        ctx.publishedContentHash === null || ctx.publishedContentHash !== ctx.currentContentHash;
      if (!owner || !repo || !githubToken) {
        return {
          backendId: GITHUB_ACTIONS_BOOK_BACKEND_ID,
          backendKind: 'github-actions',
          status: 'unconfigured',
          monitored: true,
          summary: 'GitHub Actions backend is missing repository or token configuration.',
          checkedAt: ctx.nowIso,
          lastBuildAt: ctx.lastBuildAt,
          lastBuildStatus: ctx.lastBuildStatus,
          lastBuildUrl: null,
          contentHashDrift,
          pluginVersionDrift: false,
          deployedPluginVersion: null,
          expectedPluginVersion: ctx.pluginVersion,
          checks: [
            {
              id: 'github-config',
              label: 'GitHub Repository & Token',
              status: 'fail',
              detail: 'Configure GitHub owner, repository, and access token in Site Admin.',
            },
          ],
        };
      }

      try {
        const [workflowFile, latestRun] = await Promise.all([
          fetchWorkflowFile(ctx),
          fetchLatestWorkflowRun(ctx),
        ]);
        const parsed = workflowFile ? parseBookPublishWorkflowYaml(workflowFile.content) : null;
        const deployedVersion = parsed?.pluginVersion ?? null;
        const pluginVersionDrift = deployedVersion !== ctx.pluginVersion;
        const latestStatus = latestRun ? mapGitHubRunToBuildStatus(latestRun) : ctx.lastBuildStatus;
        const checks: BookBackendSetupCheck[] = [
          {
            id: 'workflow-file',
            label: 'Workflow YAML Installed',
            status: workflowFile ? 'pass' : 'fail',
            detail: workflowFile
              ? `${workflowPath} found on branch ${branch}.`
              : `${workflowPath} is missing on branch ${branch}.`,
          },
          {
            id: 'workflow-version',
            label: 'Workflow Plugin Version Sync',
            status: pluginVersionDrift ? 'warn' : 'pass',
            detail: pluginVersionDrift
              ? `Workflow is pinned to v${deployedVersion ?? 'unknown'}, while server is on v${ctx.pluginVersion}.`
              : `Workflow matches server plugin v${ctx.pluginVersion}.`,
          },
          {
            id: 'last-workflow-run',
            label: 'Latest GitHub Actions Run',
            status: latestStatus === 'failed' ? 'fail' : 'pass',
            detail: latestRun
              ? `Run #${latestRun.id}: ${latestRun.status}${latestRun.conclusion ? ` (${latestRun.conclusion})` : ''}.`
              : 'No GitHub Actions runs recorded yet.',
          },
        ];

        const status =
          !workflowFile || latestStatus === 'failed'
            ? 'unhealthy'
            : pluginVersionDrift || contentHashDrift
              ? 'degraded'
              : 'healthy';

        return {
          backendId: GITHUB_ACTIONS_BOOK_BACKEND_ID,
          backendKind: 'github-actions',
          status,
          monitored: true,
          summary:
            status === 'healthy'
              ? 'GitHub Actions book publishing backend is healthy and up to date.'
              : status === 'degraded'
                ? 'GitHub Actions backend is reachable, with pending content rebuild or workflow version sync.'
                : 'GitHub Actions backend requires attention (missing workflow or failed last run).',
          checkedAt: ctx.nowIso,
          lastBuildAt: latestRun?.updatedAt ?? ctx.lastBuildAt,
          lastBuildStatus: latestStatus,
          lastBuildUrl: latestRun?.htmlUrl ?? null,
          contentHashDrift,
          pluginVersionDrift,
          deployedPluginVersion: deployedVersion,
          expectedPluginVersion: ctx.pluginVersion,
          checks,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          backendId: GITHUB_ACTIONS_BOOK_BACKEND_ID,
          backendKind: 'github-actions',
          status: 'unhealthy',
          monitored: true,
          summary: `GitHub Actions health probe failed: ${message}`,
          checkedAt: ctx.nowIso,
          lastBuildAt: ctx.lastBuildAt,
          lastBuildStatus: ctx.lastBuildStatus,
          lastBuildUrl: null,
          contentHashDrift,
          pluginVersionDrift: false,
          deployedPluginVersion: null,
          expectedPluginVersion: ctx.pluginVersion,
          checks: [
            {
              id: 'github-api',
              label: 'GitHub API Reachability',
              status: 'fail',
              detail: message,
            },
          ],
        };
      }
    },

    async inspectSetup(ctx: BookBackendContext): Promise<BookBackendSetupReport> {
      const checks: BookBackendSetupCheck[] = [];
      checks.push({
        id: 'repo',
        label: 'Target GitHub Repository',
        status: owner && repo ? 'pass' : 'fail',
        detail:
          owner && repo ? `${owner}/${repo} (branch: ${branch})` : 'Owner or repository name is not set.',
        ...(owner && repo
          ? {}
          : { remediation: 'Set GitHub Owner and Repository in Site Admin -> Book Publishing.' }),
      });
      checks.push({
        id: 'github-token',
        label: 'GitHub Actions API Token',
        status: githubToken ? 'pass' : 'fail',
        detail: githubToken ? 'GitHub API token is configured.' : 'No GitHub API token is stored.',
        ...(githubToken
          ? {}
          : {
              remediation:
                'Add a fine-grained GitHub token with Actions:write and Contents:write permissions.',
            }),
      });
      checks.push({
        id: 'ci-publish-token',
        label: 'CI R2 Artifact Upload Token',
        status: options.ciPublishTokenConfigured === false ? 'fail' : 'pass',
        detail:
          options.ciPublishTokenConfigured === false
            ? 'CI publish token is not configured for authenticated R2 uploads.'
            : 'Authenticated CI artifact publish endpoint is ready.',
        ...(options.ciPublishTokenConfigured === false
          ? {
              remediation:
                'Generate a Book CI Publish Token in Site Admin and add it as KINLOOM_BOOK_CI_TOKEN in GitHub Secrets.',
            }
          : {}),
      });

      if (owner && repo && githubToken) {
        try {
          const workflowFile = await fetchWorkflowFile(ctx);
          const parsed = workflowFile ? parseBookPublishWorkflowYaml(workflowFile.content) : null;
          checks.push({
            id: 'workflow-installed',
            label: 'Workflow File Installed',
            status: workflowFile ? 'pass' : 'fail',
            detail: workflowFile
              ? `Found ${workflowPath} on ${branch}.`
              : `${workflowPath} does not exist yet on ${branch}.`,
            ...(workflowFile
              ? {}
              : {
                  remediation:
                    'Click "Sync Workflow YAML" in Site Admin to install the workflow automatically.',
                }),
          });
          if (workflowFile) {
            const versionMatches = parsed?.pluginVersion === ctx.pluginVersion;
            checks.push({
              id: 'workflow-version-sync',
              label: 'Workflow Matches Plugin Version',
              status: versionMatches ? 'pass' : 'warn',
              detail: versionMatches
                ? `Workflow is synced to v${ctx.pluginVersion}.`
                : `Workflow is on v${parsed?.pluginVersion ?? 'unknown'}, expected v${ctx.pluginVersion}.`,
              ...(versionMatches
                ? {}
                : {
                    remediation:
                      'Run Sync Deployment to update the workflow YAML to the latest plugin version.',
                  }),
            });
          }
        } catch (error) {
          checks.push({
            id: 'github-api-access',
            label: 'GitHub API Authentication',
            status: 'fail',
            detail: error instanceof Error ? error.message : String(error),
            remediation:
              'Verify the GitHub token has not expired and has Contents + Actions permissions on this repository.',
          });
        }
      }

      const ready = checks.every((check) => check.status !== 'fail');
      return {
        backendId: GITHUB_ACTIONS_BOOK_BACKEND_ID,
        backendKind: 'github-actions',
        ready,
        summary: ready
          ? 'GitHub Actions book publishing backend is fully configured and ready.'
          : 'GitHub Actions book publishing setup has items requiring attention.',
        checkedAt: ctx.nowIso,
        checks,
      };
    },

    async syncDeployment(
      ctx: BookBackendContext,
      request: BookBackendSyncDeploymentRequest
    ): Promise<BookBackendSyncDeploymentResult> {
      const existing = await fetchWorkflowFile(ctx);
      const parsed = existing ? parseBookPublishWorkflowYaml(existing.content) : null;
      const previousVersion = request.previousVersion ?? parsed?.pluginVersion ?? ctx.syncedPluginVersion;
      const cron = request.preserveSchedule && parsed?.cron ? parsed.cron : defaultCron;
      const scheduleEnabled = request.preserveSchedule && parsed ? parsed.scheduleEnabled : true;

      const nextYaml = renderBookPublishWorkflowYaml({
        pluginVersion: request.targetVersion,
        cron,
        scheduleEnabled,
        siteUrl: ctx.siteOrigin,
      });

      if (existing && existing.content === nextYaml) {
        return {
          updated: false,
          targetVersion: request.targetVersion,
          previousVersion,
          targetResource: `${owner}/${repo}:${workflowPath}`,
          summary: `${workflowPath} is already synced to v${request.targetVersion}.`,
          syncedAt: ctx.nowIso,
          changeUrl: existing.htmlUrl,
        };
      }

      if (request.dryRun) {
        return {
          updated: true,
          targetVersion: request.targetVersion,
          previousVersion,
          targetResource: `${owner}/${repo}:${workflowPath}`,
          summary: `Dry run: would update ${workflowPath} to v${request.targetVersion} (cron: ${cron}).`,
          syncedAt: ctx.nowIso,
          changeUrl: existing?.htmlUrl ?? null,
        };
      }

      const { commitUrl } = await putWorkflowFile(ctx, {
        yaml: nextYaml,
        existingSha: existing?.sha ?? null,
        message: existing
          ? `chore(books): sync Kinloom book publish workflow to v${request.targetVersion}`
          : `chore(books): install Kinloom book publish workflow v${request.targetVersion}`,
      });

      return {
        updated: true,
        targetVersion: request.targetVersion,
        previousVersion,
        targetResource: `${owner}/${repo}:${workflowPath}`,
        summary: `Updated ${workflowPath} on ${owner}/${repo} (${branch}) to v${request.targetVersion}.`,
        syncedAt: ctx.nowIso,
        changeUrl: commitUrl,
      };
    },
  };
}
