import {
  type BookBackendBuildStatus,
  BookBackendBuildStatusSchema,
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

export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID = 'kinloom-book-backend-cloudflare-container';
export const CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION = '0.157.0';
export const DEFAULT_CONTAINER_IMAGE_REPOSITORY = 'ghcr.io/tiberriver256/kinloom-book-typst';

export interface CloudflareContainerFetcher {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface CloudflareContainerBookBackendOptions {
  /** Base URL for the Cloudflare Container service (e.g. https://book-container.internal). */
  readonly containerUrl?: string | undefined;
  /** Optional Cloudflare Workers Container Fetcher binding (`env.BOOK_CONTAINER`). */
  readonly containerBinding?: CloudflareContainerFetcher | undefined;
  /** Shared bearer secret for authenticating requests to the container. */
  readonly authToken?: string | null | undefined;
  /** Container image repository used when syncing to a new plugin npm version. */
  readonly imageRepository?: string | undefined;
  readonly defaultCron?: string | undefined;
  readonly version?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

interface ContainerHealthPayload {
  readonly ok?: boolean;
  readonly typstVersion?: string | null;
  readonly pluginVersion?: string | null;
  readonly lastBuildAt?: string | null;
  readonly lastBuildStatus?: string | null;
}

interface ContainerSchedulePayload {
  readonly enabled?: boolean;
  readonly cron?: string | null;
  readonly timezone?: string | null;
  readonly lastRunAt?: string | null;
  readonly nextRunAt?: string | null;
}

function stripTrailingChar(value: string, char: string): string {
  const targetCode = char.charCodeAt(0);
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === targetCode) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function parseIpv4Octets(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

function isPrivateOrReservedIpv4Octets(octets: readonly [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved / broadcast
  return false;
}

function expandIpv6(rawIp: string): number[] | null {
  let normalized = rawIp.toLowerCase();
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx !== -1) {
    normalized = normalized.slice(0, zoneIdx);
  }
  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseGroupList = (segment: string): number[] | null => {
    if (segment === '') {
      return [];
    }
    const items = segment.split(':');
    const out: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const part = items[i];
      if (part === undefined) continue;
      if (i === items.length - 1 && part.includes('.')) {
        const octets = parseIpv4Octets(part);
        if (!octets) {
          return null;
        }
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) {
          return null;
        }
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseGroupList(doubleColonParts[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroupList(doubleColonParts[0] ?? '');
  const right = parseGroupList(doubleColonParts[1] ?? '');
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function isPrivateOrReservedIpv6(rawIp: string): boolean {
  const groups = expandIpv6(rawIp);
  if (!groups) {
    return true;
  }
  const g0 = groups[0] ?? 0;
  const g1 = groups[1] ?? 0;
  const g2 = groups[2] ?? 0;
  const g3 = groups[3] ?? 0;
  const g4 = groups[4] ?? 0;
  const g5 = groups[5] ?? 0;

  // Unspecified (::), loopback (::1), IPv4-compatible (::/96), and IPv4-mapped (::ffff:0:0/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    return true;
  }
  // NAT64 well-known prefix (64:ff9b::/96)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }
  // 6to4 (2002::/16) carrying an embedded IPv4 address
  if (g0 === 0x2002) {
    return isPrivateOrReservedIpv4Octets([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 documentation
  return false;
}

/**
 * Validates that an external Cloudflare Container endpoint URL is a public,
 * credential-free, query/hash-free HTTPS endpoint.
 */
export function validateCloudflareContainerEndpointUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Cloudflare Container endpoint URL must be a valid absolute HTTPS URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Cloudflare Container endpoint URL must use the https:// protocol.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Cloudflare Container endpoint URL must not include embedded credentials.');
  }
  if (parsed.search !== '' || parsed.hash !== '' || trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error('Cloudflare Container endpoint URL must not include a query string or fragment.');
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const isBracketedIpv6 = rawHostname.startsWith('[') && rawHostname.endsWith(']');
  const bareHost = isBracketedIpv6 ? rawHostname.slice(1, -1) : stripTrailingChar(rawHostname, '.');
  if (!bareHost) {
    throw new Error('Cloudflare Container endpoint URL must include a valid public hostname.');
  }

  if (isBracketedIpv6 || bareHost.includes(':')) {
    if (isPrivateOrReservedIpv6(bareHost)) {
      throw new Error(
        `Cloudflare Container endpoint URL must not target a private, loopback, or reserved IPv6 address ('${bareHost}').`
      );
    }
    return parsed;
  }

  const ipv4Octets = parseIpv4Octets(bareHost);
  if (ipv4Octets) {
    if (isPrivateOrReservedIpv4Octets(ipv4Octets)) {
      throw new Error(
        `Cloudflare Container endpoint URL must not target a private, loopback, link-local, or reserved IPv4 address ('${bareHost}').`
      );
    }
    return parsed;
  }

  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.local') ||
    !bareHost.includes('.')
  ) {
    throw new Error(
      `Cloudflare Container endpoint URL must target a public multi-label hostname (rejected '${bareHost}').`
    );
  }

  return parsed;
}

function parseBuildStatus(
  raw: string | null | undefined,
  fallback: BookBackendBuildStatus
): BookBackendBuildStatus {
  if (!raw) {
    return fallback;
  }
  const parsed = BookBackendBuildStatusSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallback;
}

/**
 * Cloudflare Containers book publishing backend plugin.
 * Implements the exact same `BookPublishingBackend` interface as the GitHub Actions
 * and static backends, delegating Typst compilation to a Cloudflare Container.
 */
export function createCloudflareContainerBookBackend(
  options: CloudflareContainerBookBackendOptions = {}
): BookPublishingBackend {
  const rawContainerUrl = options.containerUrl?.trim() ?? '';
  const baseUrl = stripTrailingChar(
    rawContainerUrl || (options.containerBinding ? 'https://container.internal' : ''),
    '/'
  );
  const authToken = options.authToken?.trim() || '';
  const imageRepository = options.imageRepository?.trim() || DEFAULT_CONTAINER_IMAGE_REPOSITORY;
  const defaultCron = options.defaultCron?.trim() || '0 6 * * *';
  const version = options.version?.trim() || CLOUDFLARE_CONTAINER_BOOK_BACKEND_VERSION;

  function isConfigured(): boolean {
    return Boolean(options.containerBinding || baseUrl);
  }

  async function containerRequest(
    ctx: BookBackendContext,
    path: string,
    init: RequestInit = {}
  ): Promise<Response> {
    if (!isConfigured()) {
      throw new Error(
        'Cloudflare Container backend is not configured (missing containerBinding or containerUrl).'
      );
    }
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');
    headers.set('User-Agent', `kinloom-book-backend-cloudflare-container/${version}`);
    if (authToken) {
      headers.set('Authorization', `Bearer ${authToken}`);
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (options.containerBinding) {
      const targetUrl = `${baseUrl}${normalizedPath}`;
      return options.containerBinding.fetch(targetUrl, { ...init, headers });
    }
    const validatedBase = validateCloudflareContainerEndpointUrl(rawContainerUrl);
    const normalizedBase = `${validatedBase.origin}${stripTrailingChar(validatedBase.pathname, '/')}`;
    const targetUrl = `${normalizedBase}${normalizedPath}`;
    validateCloudflareContainerEndpointUrl(targetUrl);
    const fetchFn = options.fetchImpl ?? ctx.fetchImpl ?? globalThis.fetch;
    const response = await fetchFn(targetUrl, { ...init, headers, redirect: 'error' });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Cloudflare Container endpoint returned an unexpected redirect (HTTP ${response.status}).`
      );
    }
    return response;
  }

  return {
    id: CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID,
    kind: 'cloudflare-container',
    displayName: 'Cloudflare Containers Typst Publisher',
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
      if (!isConfigured()) {
        return {
          accepted: false,
          status: 'failed',
          runId: null,
          runUrl: null,
          message: 'Cloudflare Container backend is not configured.',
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
          message: 'Books are already up to date with the current archive content hash.',
          triggeredAt: ctx.nowIso,
        };
      }

      const response = await containerRequest(ctx, '/internal/book/build', {
        method: 'POST',
        body: JSON.stringify({
          siteOrigin: ctx.siteOrigin,
          currentContentHash: ctx.currentContentHash,
          engineVersion: ctx.engineVersion,
          force,
          reason: request?.reason ?? 'manual-admin-trigger',
          formats: request?.formats,
        }),
      });
      if (!response.ok) {
        return {
          accepted: false,
          status: 'failed',
          runId: null,
          runUrl: null,
          message: `Cloudflare Container build trigger failed with HTTP ${response.status}.`,
          triggeredAt: ctx.nowIso,
        };
      }
      const body = (await response.json()) as {
        runId?: string;
        status?: string;
        message?: string;
      };
      return {
        accepted: true,
        status: parseBuildStatus(body.status, 'queued'),
        runId: body.runId ?? `container-${ctx.nowIso}`,
        runUrl: null,
        message: body.message ?? 'Triggered Typst book build on Cloudflare Container.',
        triggeredAt: ctx.nowIso,
      };
    },

    async getSchedule(ctx: BookBackendContext): Promise<BookBackendScheduleState> {
      if (!isConfigured()) {
        return {
          supported: true,
          enabled: false,
          cron: defaultCron,
          timezone: 'UTC',
          description: 'Cloudflare Container backend is not configured yet.',
          lastRunAt: ctx.lastBuildAt,
          nextRunAt: null,
          source: 'cloudflare-container',
        };
      }
      const response = await containerRequest(ctx, '/internal/book/schedule', { method: 'GET' });
      if (!response.ok) {
        throw new Error(`Cloudflare Container schedule endpoint returned HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as ContainerSchedulePayload;
      const enabled = Boolean(payload.enabled);
      const cron = payload.cron ?? defaultCron;
      const timezone = payload.timezone ?? 'UTC';
      return {
        supported: true,
        enabled,
        cron,
        timezone,
        description: enabled
          ? `Scheduled via Cloudflare Container (${cron} ${timezone}).`
          : 'Cloudflare Container schedule is paused.',
        lastRunAt: payload.lastRunAt ?? ctx.lastBuildAt,
        nextRunAt: payload.nextRunAt ?? null,
        source: 'cloudflare-container',
      };
    },

    async updateSchedule(
      ctx: BookBackendContext,
      update: BookBackendScheduleUpdate
    ): Promise<BookBackendScheduleState> {
      const validated = BookBackendScheduleUpdateSchema.parse(update);
      const response = await containerRequest(ctx, '/internal/book/schedule', {
        method: 'PUT',
        body: JSON.stringify(validated),
      });
      if (!response.ok) {
        throw new Error(`Cloudflare Container schedule update returned HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as ContainerSchedulePayload;
      return {
        supported: true,
        enabled: payload.enabled ?? validated.enabled,
        cron: payload.cron ?? validated.cron,
        timezone: payload.timezone ?? validated.timezone,
        description:
          (payload.enabled ?? validated.enabled)
            ? `Scheduled via Cloudflare Container (${payload.cron ?? validated.cron} ${payload.timezone ?? validated.timezone}).`
            : 'Cloudflare Container schedule is paused.',
        lastRunAt: payload.lastRunAt ?? ctx.lastBuildAt,
        nextRunAt: payload.nextRunAt ?? null,
        source: 'cloudflare-container',
      };
    },

    async getHealth(ctx: BookBackendContext): Promise<BookBackendHealthReport> {
      const contentHashDrift =
        ctx.publishedContentHash === null || ctx.publishedContentHash !== ctx.currentContentHash;
      if (!isConfigured()) {
        return {
          backendId: CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID,
          backendKind: 'cloudflare-container',
          status: 'unconfigured',
          monitored: true,
          summary: 'Cloudflare Container backend is missing binding or endpoint URL.',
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
              id: 'container-binding',
              label: 'Cloudflare Container Endpoint',
              status: 'fail',
              detail: 'Bind env.BOOK_CONTAINER or configure containerUrl in Site Admin.',
            },
          ],
        };
      }

      try {
        const response = await containerRequest(ctx, '/internal/book/health', { method: 'GET' });
        if (!response.ok) {
          throw new Error(`Container health probe returned HTTP ${response.status}.`);
        }
        const payload = (await response.json()) as ContainerHealthPayload;
        const deployedVersion = payload.pluginVersion ?? null;
        const pluginVersionDrift = deployedVersion !== ctx.pluginVersion;
        const lastBuildStatus = parseBuildStatus(payload.lastBuildStatus, ctx.lastBuildStatus);
        const typstReady = Boolean(payload.typstVersion);

        const checks: BookBackendSetupCheck[] = [
          {
            id: 'container-health',
            label: 'Container Runtime Reachable',
            status: payload.ok ? 'pass' : 'fail',
            detail: payload.ok ? 'Container responded healthy.' : 'Container reported unhealthy state.',
          },
          {
            id: 'typst-binary',
            label: 'Typst Engine Binary',
            status: typstReady ? 'pass' : 'fail',
            detail: typstReady
              ? `Typst ${payload.typstVersion} available inside container.`
              : 'Typst binary was not reported by the container.',
          },
          {
            id: 'container-version',
            label: 'Container Plugin Version Sync',
            status: pluginVersionDrift ? 'warn' : 'pass',
            detail: pluginVersionDrift
              ? `Container is running v${deployedVersion ?? 'unknown'}, expected v${ctx.pluginVersion}.`
              : `Container matches server plugin v${ctx.pluginVersion}.`,
          },
        ];

        const status =
          !payload.ok || !typstReady || lastBuildStatus === 'failed'
            ? 'unhealthy'
            : pluginVersionDrift || contentHashDrift
              ? 'degraded'
              : 'healthy';

        return {
          backendId: CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID,
          backendKind: 'cloudflare-container',
          status,
          monitored: true,
          summary:
            status === 'healthy'
              ? 'Cloudflare Container Typst publisher is healthy and up to date.'
              : status === 'degraded'
                ? 'Cloudflare Container is healthy with pending content rebuild or version sync.'
                : 'Cloudflare Container reported an unhealthy state.',
          checkedAt: ctx.nowIso,
          lastBuildAt: payload.lastBuildAt ?? ctx.lastBuildAt,
          lastBuildStatus,
          lastBuildUrl: null,
          contentHashDrift,
          pluginVersionDrift,
          deployedPluginVersion: deployedVersion,
          expectedPluginVersion: ctx.pluginVersion,
          checks,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          backendId: CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID,
          backendKind: 'cloudflare-container',
          status: 'unhealthy',
          monitored: true,
          summary: `Cloudflare Container health check failed: ${message}`,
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
              id: 'container-health',
              label: 'Container Runtime Reachable',
              status: 'fail',
              detail: message,
            },
          ],
        };
      }
    },

    async inspectSetup(ctx: BookBackendContext): Promise<BookBackendSetupReport> {
      const checks: BookBackendSetupCheck[] = [
        {
          id: 'container-endpoint',
          label: 'Container Binding or URL',
          status: isConfigured() ? 'pass' : 'fail',
          detail: options.containerBinding
            ? 'Cloudflare Workers Container binding (env.BOOK_CONTAINER) is attached.'
            : baseUrl
              ? `Container endpoint configured: ${baseUrl}`
              : 'No container binding or URL configured.',
          ...(isConfigured()
            ? {}
            : {
                remediation: 'Bind env.BOOK_CONTAINER in wrangler.jsonc or set Container URL in Site Admin.',
              }),
        },
        {
          id: 'container-auth',
          label: 'Container Auth Token',
          status: authToken || options.containerBinding ? 'pass' : 'warn',
          detail: authToken
            ? 'Bearer auth token configured for container requests.'
            : options.containerBinding
              ? 'Using internal Cloudflare Workers binding authentication.'
              : 'No bearer token set for external container URL.',
        },
      ];

      if (isConfigured()) {
        const health = await this.getHealth(ctx);
        for (const check of health.checks) {
          checks.push(check);
        }
      }

      const ready = checks.every((check) => check.status !== 'fail');
      return {
        backendId: CLOUDFLARE_CONTAINER_BOOK_BACKEND_ID,
        backendKind: 'cloudflare-container',
        ready,
        summary: ready
          ? 'Cloudflare Container book publishing backend is configured and ready.'
          : 'Cloudflare Container book publishing setup needs attention.',
        checkedAt: ctx.nowIso,
        checks,
      };
    },

    async syncDeployment(
      ctx: BookBackendContext,
      request: BookBackendSyncDeploymentRequest
    ): Promise<BookBackendSyncDeploymentResult> {
      const targetImage = `${imageRepository}:v${request.targetVersion}`;
      const previousVersion = request.previousVersion ?? ctx.syncedPluginVersion;
      if (request.dryRun) {
        return {
          updated: true,
          targetVersion: request.targetVersion,
          previousVersion,
          targetResource: targetImage,
          summary: `Dry run: would sync Cloudflare Container image to ${targetImage}.`,
          syncedAt: ctx.nowIso,
          changeUrl: null,
        };
      }
      const response = await containerRequest(ctx, '/internal/book/sync', {
        method: 'POST',
        body: JSON.stringify({
          targetVersion: request.targetVersion,
          imageRef: targetImage,
          preserveSchedule: request.preserveSchedule,
        }),
      });
      if (!response.ok) {
        throw new Error(`Cloudflare Container deployment sync returned HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as {
        updated?: boolean;
        summary?: string;
      };
      return {
        updated: payload.updated ?? true,
        targetVersion: request.targetVersion,
        previousVersion,
        targetResource: targetImage,
        summary: payload.summary ?? `Synced Cloudflare Container to ${targetImage}.`,
        syncedAt: ctx.nowIso,
        changeUrl: null,
      };
    },
  };
}
