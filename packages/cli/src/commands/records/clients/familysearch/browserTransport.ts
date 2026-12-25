import { waitForTerminalEnter } from '../../runtime/cdp.js';
import type { RecordCommandContext } from '../../runtime/types.js';
import { ensureBridgeRunning, isBridgeDisabled } from './bridge.js';
import {
  assertBrowserNotChallengedOrSignedOut,
  buildCurrentUserFallbacks,
  fetchBrowserJsonWithServiceFallback,
  fetchInContextWithRateLimitRetry,
  fetchInContextWithTreeDataWarmup,
  GEDCOMX_ATOM_ACCEPT,
  GEDCOMX_JSON_ACCEPT,
  parseBrowserJsonResponse,
  type RateLimitRetryOptions,
  runWithTransientBrowserRetry,
  SERVICE_JSON_ACCEPT,
  tryParseJsonBytes,
} from './browserFetch.js';
import {
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  formatStoredCdpTarget,
  parseCdpTarget,
  resolveCdpEndpoint,
} from './cdpDiscovery.js';
import {
  buildDasFilmErrorHint,
  buildRecordImageDirectDownloadUrl,
  type DasFrameIdentity,
  parseFilmTarget,
  resolveFamilySearchFilm,
} from './dasFilm.js';
import { runFamilySearchDownloadWorkflow } from './downloadWorkflow.js';
import { normalizeMemoriesResponse } from './gedcomx/memories.js';
import {
  isExplicitlySignedOutUserPayload,
  normalizeCurrentUser,
  normalizePersonResponse,
} from './gedcomx/personAndUser.js';
import { normalizeRecordResponse } from './gedcomx/records.js';
import { normalizeSearchResponse } from './gedcomx/search.js';
import { normalizeAncestryResponse, normalizeSourcesResponse } from './gedcomx/sourcesAndAncestry.js';
import {
  assertAllowedFamilySearchUrl,
  buildRecordRequestUrl,
  extractForwardedPersonPid,
  parseRecordTarget,
  validatePid,
} from './identifiers.js';
import {
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  parseCatalogIdTarget,
} from './marcCatalog.js';
import { performFamilySearchNodeHttp } from './nodeHttp.js';
import { defaultHeadedBrowserFactory, isReusableFamilySearchPageUrl } from './playwrightLifecycle.js';
import { buildCatalogItemRequestUrl, buildCatalogRequestUrl } from './publicCatalog.js';
import {
  assertValidBinaryDownloadResponse,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
} from './rateLimitAndBinary.js';
import { buildSearchQueryParams } from './searchQuery.js';
import {
  assertInteractiveHuman,
  INTERACTIVE_LOGIN_ACTION,
  resolveBrowserProfileDir,
  saveSession,
} from './session.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchEnv,
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchOverrides,
  type FamilySearchTransport,
  type FamilySearchUserSummary,
  type FsCatalogParams,
  type FsPersonResult,
  type FsSearchParams,
  type HeadedBrowserFactory,
  type HeadedBrowserHandle,
  type StoredBrowserSession,
} from './types.js';
import {
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
} from './webServiceNormalizers.js';

const defaultWaitForEnter = waitForTerminalEnter;

function attachPersonRedirectMetadata(person: FsPersonResult, requestedPid: string): FsPersonResult {
  if (person.pid === requestedPid) {
    return person;
  }
  return {
    ...person,
    requested_pid: requestedPid,
    redirected_from: requestedPid,
  };
}

async function acquireBrowserHandle(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir: string;
  readonly storedCdpSetting: string | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides: FamilySearchOverrides | undefined;
}): Promise<HeadedBrowserHandle> {
  const { env, profileDir, storedCdpSetting, timeoutMs, ctx, overrides } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];
  if (storedCdpSetting && !overrides?.browserFactory && !isBridgeDisabled(ctx.env)) {
    return ensureBridgeRunning({
      env: ctx.env,
      familySearchEnv: env,
      cdpTarget: storedCdpSetting,
      spawnDaemon: overrides?.bridgeSpawner,
      validateBeforeSpawn: () => {
        resolveCdpEndpoint(storedCdpSetting, { env: ctx.env });
      },
    });
  }
  const factory: HeadedBrowserFactory = overrides?.browserFactory ?? defaultHeadedBrowserFactory;
  const resolvedCdpUrl = storedCdpSetting
    ? resolveCdpEndpoint(storedCdpSetting, { env: ctx.env })
    : undefined;
  const connectTimeoutMs = resolvedCdpUrl ? Math.max(timeoutMs, DEFAULT_CDP_CONNECT_TIMEOUT_MS) : timeoutMs;
  return factory({
    env: ctx.env,
    profileDir,
    cdpUrl: resolvedCdpUrl,
    webOrigin: endpoints.webOrigin,
    timeoutMs: connectTimeoutMs,
  });
}

export async function runBrowserLogin(options: {
  readonly env: FamilySearchEnv;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs: number;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): Promise<{ readonly session: StoredBrowserSession; readonly sessionPath: string }> {
  const { ctx, overrides } = options;
  assertInteractiveHuman(
    ctx.env,
    'Cannot start interactive FamilySearch browser login in a non-interactive environment.',
    overrides?.isInteractive
  );

  const rawCdpUrl = options.cdpUrl?.trim() || ctx.env['KINLOOM_FAMILYSEARCH_CDP_URL']?.trim() || undefined;
  const cdpTarget = rawCdpUrl ? parseCdpTarget(rawCdpUrl) : undefined;
  const storedCdpUrl = cdpTarget ? formatStoredCdpTarget(cdpTarget) : undefined;
  const profileDir = resolveBrowserProfileDir(ctx.env);
  const endpoints = FAMILYSEARCH_ENDPOINTS[options.env];

  const handle = await acquireBrowserHandle({
    env: options.env,
    profileDir,
    storedCdpSetting: storedCdpUrl,
    timeoutMs: options.timeoutMs,
    ctx,
    overrides,
  });

  try {
    const shouldNavigate =
      handle.kind !== 'cdp' ||
      !isReusableFamilySearchPageUrl((await handle.currentState()).url, endpoints.webOrigin);
    if (shouldNavigate) {
      await handle.goto(`${endpoints.webOrigin}/tree/overview`, options.timeoutMs);
    }
    ctx.io.stderr(
      'A visible browser window is open at FamilySearch. Sign in manually (including any MFA or verification prompt), then return to this terminal.'
    );
    const waitFn = overrides?.waitForEnter ?? defaultWaitForEnter;
    await waitFn('Press Enter after completing FamilySearch sign-in in the browser window: ');

    const state = await handle.currentState();
    assertBrowserNotChallengedOrSignedOut(state.url, state.html);

    let user: FamilySearchUserSummary | undefined;
    try {
      const userResult = await fetchBrowserJsonWithServiceFallback(
        handle,
        {
          primaryUrl: `${endpoints.webOrigin}/platform/users/current`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: buildCurrentUserFallbacks(endpoints.webOrigin),
          fallbackNotFoundIsAuthError: true,
        },
        options.timeoutMs,
        { sleepFn: ctx.sleepFn, nowMs: ctx.nowMs, random: overrides?.random }
      );
      if (isExplicitlySignedOutUserPayload(userResult.data)) {
        throw new FamilySearchError(
          'SESSION_EXPIRED',
          'FamilySearch browser session is signed out. Sign in interactively in a visible browser with `kinloom familysearch login --mode browser`.',
          {
            exitCode: 1,
            requiresInteractiveHuman: true,
            status: 401,
            actionRequired: INTERACTIVE_LOGIN_ACTION,
          }
        );
      }
      user = normalizeCurrentUser(userResult.data);
    } catch (err: unknown) {
      if (
        err instanceof FamilySearchError &&
        (err.errorCode === 'SESSION_EXPIRED' ||
          err.errorCode === 'ANTI_BOT_CHALLENGE' ||
          err.errorCode === 'UNSUPPORTED_HOST')
      ) {
        throw err;
      }
      // Best-effort user metadata lookup.
    }

    const session: StoredBrowserSession = {
      schema: 1,
      mode: 'browser',
      env: options.env,
      profile_dir: storedCdpUrl ? undefined : profileDir,
      cdp_url: storedCdpUrl,
      authenticated_at: new Date(ctx.nowMs()).toISOString(),
      user,
    };
    const sessionPath = saveSession(ctx.env, session);
    return { session, sessionPath };
  } finally {
    await handle.close();
  }
}

export function createBrowserTransport(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): FamilySearchTransport {
  const { env, ctx, overrides } = options;
  const endpoints = FAMILYSEARCH_ENDPOINTS[env];
  const timeoutMs = options.timeoutMs ?? 30_000;
  const profileDir = options.profileDir ?? resolveBrowserProfileDir(ctx.env);
  const cdpTarget = options.cdpUrl ? parseCdpTarget(options.cdpUrl) : undefined;
  const storedCdpSetting = cdpTarget ? formatStoredCdpTarget(cdpTarget) : undefined;

  const retryOpts: RateLimitRetryOptions = {
    sleepFn: ctx.sleepFn,
    nowMs: ctx.nowMs,
    random: overrides?.random,
  };

  let activeHandle: HeadedBrowserHandle | null = null;

  async function withAuthenticatedPage<T>(fn: (handle: HeadedBrowserHandle) => Promise<T>): Promise<T> {
    if (activeHandle) {
      return await fn(activeHandle);
    }
    const handle = await acquireBrowserHandle({
      env,
      profileDir,
      storedCdpSetting,
      timeoutMs,
      ctx,
      overrides,
    });
    try {
      if (handle.kind === 'cdp') {
        const current = await runWithTransientBrowserRetry(() => handle.currentState(), retryOpts);
        if (isReusableFamilySearchPageUrl(current.url, endpoints.webOrigin)) {
          assertBrowserNotChallengedOrSignedOut(current.url, current.html);
          return await fn(handle);
        }
      }
      const landing = await runWithTransientBrowserRetry(
        () => handle.goto(`${endpoints.webOrigin}/tree/overview`, timeoutMs),
        retryOpts
      );
      assertBrowserNotChallengedOrSignedOut(landing.url, landing.html);
      return await fn(handle);
    } finally {
      await handle.close();
    }
  }

  async function fetchJsonViaBrowser(
    handle: HeadedBrowserHandle,
    url: string,
    accept: string,
    allowNoContent = false
  ): Promise<unknown> {
    const result = await fetchBrowserJsonWithServiceFallback(
      handle,
      {
        primaryUrl: url,
        primaryAccept: accept,
        fallbackUrls: [],
        allowNoContent,
        webOrigin: endpoints.webOrigin,
      },
      timeoutMs,
      retryOpts
    );
    return result.data;
  }

  async function fetchImageMetaJson(
    handle: HeadedBrowserHandle,
    url: string,
    acceptHeader: string,
    label: string
  ): Promise<unknown> {
    assertAllowedFamilySearchUrl(url);
    const metaRes = await fetchInContextWithRateLimitRetry({
      handle,
      url,
      acceptHeader,
      timeoutMs,
      retry: retryOpts,
    });
    const metaText = Buffer.from(metaRes.bodyBase64, 'base64').toString('utf8');
    if (detectFamilySearchChallenge(metaText)) {
      throw new FamilySearchError(
        'ANTI_BOT_CHALLENGE',
        `FamilySearch presented an anti-bot/WAF challenge while loading '${label}'. Complete it in your visible browser window before retrying.`,
        { exitCode: 1, requiresInteractiveHuman: true, status: metaRes.status }
      );
    }
    if (metaRes.status === 429) {
      throw new FamilySearchError(
        'RATE_LIMITED',
        `FamilySearch rate limited image metadata request (HTTP 429) for ${metaRes.url} after ${FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES + 1} attempts.`,
        { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
      );
    }
    if (detectFamilySearchLoginRedirect(metaRes.url, metaText) || metaRes.status === 401) {
      throw new FamilySearchError(
        'SESSION_EXPIRED',
        `FamilySearch browser session expired or unauthorized (HTTP ${metaRes.status}) for ${metaRes.url}.`,
        {
          exitCode: 1,
          requiresInteractiveHuman: true,
          status: metaRes.status,
          actionRequired: INTERACTIVE_LOGIN_ACTION,
        }
      );
    }
    if (metaRes.status === 403) {
      throw new FamilySearchError(
        'IMAGE_RESTRICTED',
        `Resource '${label}' is restricted (HTTP 403): viewing requires a FamilySearch Center, affiliate library, or partner authorization.`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 403,
          hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, metaText),
        }
      );
    }
    if (metaRes.status === 404) {
      throw new FamilySearchError(
        'NOT_FOUND',
        `Resource '${label}' was not found or is not digitized online (HTTP 404): ${metaRes.url}`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 404,
          hint: buildDasFilmErrorHint('NOT_FOUND', label),
        }
      );
    }
    if (metaRes.status === 410) {
      throw new FamilySearchError(
        'NOT_FOUND',
        `Resource '${label}' is retired or no longer available online (HTTP 410): ${metaRes.url}`,
        {
          exitCode: 1,
          requiresInteractiveHuman: false,
          status: 410,
          hint: buildDasFilmErrorHint('NOT_FOUND', label),
        }
      );
    }
    if (metaRes.status < 200 || metaRes.status >= 300) {
      throw new FamilySearchError(
        'TRANSPORT_ERROR',
        `FamilySearch returned HTTP ${metaRes.status} for ${metaRes.url}.`,
        { exitCode: 1, requiresInteractiveHuman: false, status: metaRes.status }
      );
    }
    if (metaRes.status === 204 || metaText.trim().length === 0) {
      return {};
    }
    try {
      return JSON.parse(metaText) as unknown;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new FamilySearchError('TRANSPORT_ERROR', `Invalid JSON metadata from ${metaRes.url}: ${detail}`, {
        exitCode: 1,
        requiresInteractiveHuman: false,
      });
    }
  }

  return {
    mode: 'browser',
    env,

    async withSession<T>(fn: () => Promise<T>): Promise<T> {
      if (activeHandle) {
        return await fn();
      }
      return withAuthenticatedPage(async (handle) => {
        activeHandle = handle;
        try {
          return await fn();
        } finally {
          activeHandle = null;
        }
      });
    },

    async verifyStatus() {
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/users/current`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: buildCurrentUserFallbacks(endpoints.webOrigin),
            fallbackNotFoundIsAuthError: true,
          },
          timeoutMs,
          retryOpts
        );
        if (isExplicitlySignedOutUserPayload(result.data)) {
          throw new FamilySearchError(
            'SESSION_EXPIRED',
            'FamilySearch browser session is signed out. Sign in interactively in a visible browser with `kinloom familysearch login --mode browser`.',
            {
              exitCode: 1,
              requiresInteractiveHuman: true,
              status: 401,
              actionRequired: INTERACTIVE_LOGIN_ACTION,
            }
          );
        }
        return {
          verified: true,
          authenticated: true,
          user: normalizeCurrentUser(result.data),
        };
      });
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const probePlatformRedirect = async (): Promise<{
          readonly survivingPid: string | null;
          readonly platformData: unknown;
        }> => {
          const probeUrl = `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}`;
          assertAllowedFamilySearchUrl(probeUrl);
          const probeRes = await fetchInContextWithRateLimitRetry({
            handle,
            url: probeUrl,
            acceptHeader: GEDCOMX_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
          });
          const probeBytes = Buffer.from(probeRes.bodyBase64, 'base64');
          const probeSample = probeBytes.subarray(0, 8192).toString('utf8');
          if (detectFamilySearchChallenge(probeSample)) {
            assertBrowserNotChallengedOrSignedOut(probeRes.url, probeSample, probeRes.status);
          }
          const probeJson = tryParseJsonBytes(probeBytes);
          const survivingPid = extractForwardedPersonPid({
            requestedPid: pid,
            forwardedIdHeader: probeRes.xEntityForwardedId,
            locationHeader: probeRes.location,
            responseUrl: probeRes.url,
            payload: probeJson,
          });
          return {
            survivingPid,
            platformData: probeRes.status >= 200 && probeRes.status < 300 ? probeJson : undefined,
          };
        };

        const fetchServicePersonOnce = async (targetPid: string): Promise<FsPersonResult> => {
          const serviceUrl = `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(targetPid)}/all`;
          assertAllowedFamilySearchUrl(serviceUrl);
          const svcRes = await fetchInContextWithTreeDataWarmup({
            handle,
            url: serviceUrl,
            acceptHeader: SERVICE_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
            webOrigin: endpoints.webOrigin,
          });
          const svcBytes = Buffer.from(svcRes.bodyBase64, 'base64');
          const svcSample = svcBytes.subarray(0, 8192).toString('utf8');
          assertBrowserNotChallengedOrSignedOut(svcRes.url, svcSample, svcRes.status);
          const svcData = parseBrowserJsonResponse(svcRes, svcBytes, false);
          return attachPersonRedirectMetadata(
            normalizeServicePersonResponse(svcData, targetPid, env, 'browser'),
            pid
          );
        };

        const primaryUrl = `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}?relatives=true`;
        assertAllowedFamilySearchUrl(primaryUrl);
        const primaryRes = await fetchInContextWithRateLimitRetry({
          handle,
          url: primaryUrl,
          acceptHeader: GEDCOMX_JSON_ACCEPT,
          timeoutMs,
          retry: retryOpts,
        });
        const primaryBytes = Buffer.from(primaryRes.bodyBase64, 'base64');
        const primarySample = primaryBytes.subarray(0, 8192).toString('utf8');
        if (
          detectFamilySearchChallenge(primarySample) ||
          detectFamilySearchLoginRedirect(primaryRes.url, primarySample)
        ) {
          assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        }

        const primaryForwardedPid = extractForwardedPersonPid({
          requestedPid: pid,
          forwardedIdHeader: primaryRes.xEntityForwardedId,
          locationHeader: primaryRes.location,
          responseUrl: primaryRes.url,
          payload: tryParseJsonBytes(primaryBytes),
        });

        if (primaryRes.status === 401 || primaryRes.status === 403) {
          const pageState = await runWithTransientBrowserRetry(() => handle.currentState(), retryOpts);
          assertBrowserNotChallengedOrSignedOut(pageState.url, pageState.html);

          const fallbackUrl = `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/all`;
          assertAllowedFamilySearchUrl(fallbackUrl);
          const fbRes = await fetchInContextWithTreeDataWarmup({
            handle,
            url: fallbackUrl,
            acceptHeader: SERVICE_JSON_ACCEPT,
            timeoutMs,
            retry: retryOpts,
            webOrigin: endpoints.webOrigin,
          });
          const fbBytes = Buffer.from(fbRes.bodyBase64, 'base64');
          const fbSample = fbBytes.subarray(0, 8192).toString('utf8');
          assertBrowserNotChallengedOrSignedOut(fbRes.url, fbSample, fbRes.status);

          if (fbRes.status === 301 || fbRes.status === 302 || fbRes.status === 404 || fbRes.status === 410) {
            let survivingPid =
              extractForwardedPersonPid({
                requestedPid: pid,
                forwardedIdHeader: fbRes.xEntityForwardedId,
                locationHeader: fbRes.location,
                responseUrl: fbRes.url,
                payload: tryParseJsonBytes(fbBytes),
              }) ?? primaryForwardedPid;
            let platformData: unknown;
            if (!survivingPid) {
              const probed = await probePlatformRedirect();
              survivingPid = probed.survivingPid;
              platformData = probed.platformData;
            }
            if (survivingPid) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch (retryErr: unknown) {
                if (platformData !== undefined) {
                  return attachPersonRedirectMetadata(
                    normalizePersonResponse(platformData, survivingPid, env, 'browser'),
                    pid
                  );
                }
                throw retryErr;
              }
            }
          }

          const fbData = parseBrowserJsonResponse(fbRes, fbBytes, false);
          return attachPersonRedirectMetadata(
            normalizeServicePersonResponse(fbData, pid, env, 'browser'),
            pid
          );
        }

        if (
          primaryRes.status === 301 ||
          primaryRes.status === 302 ||
          primaryRes.status === 404 ||
          primaryRes.status === 410
        ) {
          let survivingPid = primaryForwardedPid;
          let platformData: unknown;
          if (!survivingPid) {
            const probed = await probePlatformRedirect();
            survivingPid = probed.survivingPid;
            platformData = probed.platformData;
          }
          if (survivingPid) {
            if (platformData !== undefined) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch {
                return attachPersonRedirectMetadata(
                  normalizePersonResponse(platformData, survivingPid, env, 'browser'),
                  pid
                );
              }
            }
            const retryResult = await fetchBrowserJsonWithServiceFallback(
              handle,
              {
                primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(survivingPid)}?relatives=true`,
                primaryAccept: GEDCOMX_JSON_ACCEPT,
                fallbackUrls: [
                  `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(survivingPid)}/all`,
                ],
                webOrigin: endpoints.webOrigin,
              },
              timeoutMs,
              retryOpts
            );
            const normalized =
              retryResult.source === 'service'
                ? normalizeServicePersonResponse(retryResult.data, survivingPid, env, 'browser')
                : normalizePersonResponse(retryResult.data, survivingPid, env, 'browser');
            return attachPersonRedirectMetadata(normalized, pid);
          }
        }

        assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        const primaryData = parseBrowserJsonResponse(primaryRes, primaryBytes, false);
        return attachPersonRedirectMetadata(
          normalizePersonResponse(primaryData, primaryForwardedPid ?? pid, env, 'browser'),
          pid
        );
      });
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/sources`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/sources`,
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/source-references`,
            ],
            allowNoContent: true,
            webOrigin: endpoints.webOrigin,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceSourcesResponse(result.data, pid, limit, env, 'browser')
          : normalizeSourcesResponse(result.data, pid, limit, env, 'browser');
      });
    },

    async getAncestry(rawPid: string, generations: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const qs = new URLSearchParams({
          person: pid,
          generations: String(generations),
          personDetails: 'true',
        });
        const fallbackQs = new URLSearchParams({ generations: String(generations) });
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/ancestry?${qs.toString()}`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/ancestry?${fallbackQs.toString()}`,
            ],
            webOrigin: endpoints.webOrigin,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceAncestryResponse(result.data, pid, generations, env, 'browser')
          : normalizeAncestryResponse(result.data, pid, generations, env, 'browser');
      });
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchBrowserJsonWithServiceFallback(
          handle,
          {
            primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/memories`,
            primaryAccept: GEDCOMX_JSON_ACCEPT,
            fallbackUrls: [
              `${endpoints.webOrigin}/service/memories/manager/persons/personsByTreePersonId/${encodedPid}/memories`,
            ],
            allowNoContent: true,
          },
          timeoutMs,
          retryOpts
        );
        return result.source === 'service'
          ? normalizeServiceMemoriesResponse(result.data, pid, filterType, limit, env, 'browser')
          : normalizeMemoriesResponse({
              payload: result.data,
              pid,
              filterType,
              limit,
              env,
              transport: 'browser',
            });
      });
    },

    async downloadMemory(memoryIdOrUrl: string, downloadOptions?: { readonly offset?: number | undefined }) {
      const webOriginLower = new URL(endpoints.webOrigin).origin.toLowerCase();
      const isSameOrigin = (rawUrl: string): boolean =>
        new URL(rawUrl).origin.toLowerCase() === webOriginLower;

      const downloadDirectViaNode = async (
        artifactUrl: string,
        ark: string | null
      ): Promise<{
        readonly sourceUrl: string;
        readonly bytes: Buffer;
        readonly contentType: string;
        readonly ark: string | null;
        readonly dgsNumber: string | null;
        readonly imageNumber: number | null;
      }> => {
        const response = await performFamilySearchNodeHttp({
          url: artifactUrl,
          accept: '*/*',
          ctx,
          timeoutMs,
          binary: true,
          rateLimitRequestLabel: 'download request',
          random: overrides?.random,
        });
        return {
          sourceUrl: response.url,
          bytes: response.bytes,
          contentType: response.contentType,
          ark,
          dgsNumber: null,
          imageNumber: null,
        };
      };

      const fetchDasImageBytes = async (
        handle: HeadedBrowserHandle,
        apidOrId: string,
        fallbackId: string,
        label: string,
        ark: string | null,
        frameIdentity: DasFrameIdentity
      ) => {
        const directDownloadUrl = buildRecordImageDirectDownloadUrl(
          endpoints.webOrigin,
          apidOrId,
          fallbackId
        );
        const imgRes = await fetchInContextWithRateLimitRetry({
          handle,
          url: directDownloadUrl,
          acceptHeader: '*/*',
          timeoutMs,
          retry: retryOpts,
          retryEmptyBody: true,
        });
        const bytes = Buffer.from(imgRes.bodyBase64, 'base64');
        const sample = bytes.subarray(0, 8192).toString('utf8');
        if (detectFamilySearchChallenge(sample)) {
          throw new FamilySearchError(
            'ANTI_BOT_CHALLENGE',
            `FamilySearch presented an anti-bot/WAF challenge while downloading '${label}'. Complete it in your visible browser window before retrying.`,
            { exitCode: 1, requiresInteractiveHuman: true, status: imgRes.status }
          );
        }
        if (detectFamilySearchLoginRedirect(imgRes.url, sample)) {
          throw new FamilySearchError(
            'SESSION_EXPIRED',
            `FamilySearch browser session expired while downloading '${label}'.`,
            {
              exitCode: 1,
              requiresInteractiveHuman: true,
              status: imgRes.status,
              actionRequired: INTERACTIVE_LOGIN_ACTION,
            }
          );
        }
        if (imgRes.status === 401 || imgRes.status === 403) {
          throw new FamilySearchError(
            'IMAGE_RESTRICTED',
            `Image '${label}' cannot be downloaded (HTTP ${imgRes.status}). It may be partner-restricted or require affiliate library access.`,
            {
              exitCode: 1,
              requiresInteractiveHuman: false,
              status: imgRes.status,
              hint: buildDasFilmErrorHint('IMAGE_RESTRICTED', label, sample),
            }
          );
        }
        assertValidBinaryDownloadResponse({
          status: imgRes.status,
          url: imgRes.url,
          contentType: imgRes.contentType,
          bytes,
        });
        return {
          sourceUrl: imgRes.url,
          bytes,
          contentType: imgRes.contentType,
          ark,
          dgsNumber: frameIdentity.dgs_number,
          imageNumber: frameIdentity.image_number,
        };
      };

      return runFamilySearchDownloadWorkflow({
        memoryIdOrUrl,
        downloadOptions,
        env,
        imageMetaOrigin: endpoints.webOrigin,
        dasOrigin: endpoints.webOrigin,
        memoryMetaOrigin: endpoints.webOrigin,
        imageMetaAccept: GEDCOMX_JSON_ACCEPT,
        dasAccept: SERVICE_JSON_ACCEPT,
        memoryMetaAccept: GEDCOMX_JSON_ACCEPT,
        tryDownloadDirectArtifactUrl: async ({ url, ark }) =>
          isSameOrigin(url) ? null : downloadDirectViaNode(url, ark),
        withContext: withAuthenticatedPage,
        fetchImageMetaJson: (handle, { url, accept, resourceLabel }) =>
          fetchImageMetaJson(handle, url, accept, resourceLabel),
        fetchMemoryMetaJson: (handle, { url, accept }) => fetchJsonViaBrowser(handle, url, accept),
        downloadVerifiedImage: (handle, req) =>
          fetchDasImageBytes(handle, req.apidOrId, req.fallbackId, req.label, req.ark, req.frameIdentity),
        downloadArtifactUrl: async (handle, { url, ark }) => {
          if (!isSameOrigin(url)) {
            return downloadDirectViaNode(url, ark);
          }
          const res = await fetchInContextWithRateLimitRetry({
            handle,
            url,
            acceptHeader: '*/*',
            timeoutMs,
            retry: retryOpts,
            retryEmptyBody: true,
          });
          const bytes = Buffer.from(res.bodyBase64, 'base64');
          const sample = bytes.subarray(0, 8192).toString('utf8');
          assertBrowserNotChallengedOrSignedOut(res.url, sample, res.status);
          assertValidBinaryDownloadResponse({
            status: res.status,
            url: res.url,
            contentType: res.contentType,
            bytes,
          });
          return {
            sourceUrl: res.url,
            bytes,
            contentType: res.contentType,
            ark,
            dgsNumber: null,
            imageNumber: null,
          };
        },
      });
    },

    async getFilm(
      rawTarget: string,
      filmOptions: { readonly start?: number | undefined; readonly limit: number }
    ) {
      const parsedTarget = parseFilmTarget(rawTarget, env);
      return withAuthenticatedPage((handle) =>
        resolveFamilySearchFilm({
          parsedTarget,
          filmOptions,
          env,
          transport: 'browser',
          imageMetaOrigin: endpoints.webOrigin,
          dasOrigin: endpoints.webOrigin,
          imageMetaAccept: GEDCOMX_JSON_ACCEPT,
          dasAccept: SERVICE_JSON_ACCEPT,
          fetchJson: ({ url, accept, resourceLabel }) =>
            fetchImageMetaJson(handle, url, accept, resourceLabel),
        })
      );
    },

    async search(params: FsSearchParams) {
      const qs = buildSearchQueryParams(params);
      const searchUrl =
        params.scope === 'tree'
          ? `${endpoints.webOrigin}/platform/tree/search?${qs.toString()}`
          : `${endpoints.webOrigin}/service/search/hr/v2/personas?${qs.toString()}`;
      const accept = params.scope === 'tree' ? GEDCOMX_ATOM_ACCEPT : SERVICE_JSON_ACCEPT;
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, searchUrl, accept, true);
        return normalizeSearchResponse(data, params, env, 'browser');
      });
    },

    async getRecord(arkOrUrl: string) {
      const { ark, canonicalUrl } = parseRecordTarget(arkOrUrl, env);
      const requestUrl = buildRecordRequestUrl(ark, endpoints.webOrigin);
      const currentYear = new Date(ctx.nowMs()).getUTCFullYear();
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, requestUrl, GEDCOMX_JSON_ACCEPT);
        return normalizeRecordResponse(data, ark, canonicalUrl, 'browser', currentYear);
      });
    },

    async searchCatalog(params: FsCatalogParams) {
      const url = buildCatalogRequestUrl(params, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', true);
        return normalizeCatalogResponse(data, params, env, 'browser');
      });
    },

    async getCatalogItem(catalogId: string) {
      const safeId = parseCatalogIdTarget(catalogId);
      const url = buildCatalogItemRequestUrl(safeId, env);
      return withAuthenticatedPage(async (handle) => {
        const data = await fetchJsonViaBrowser(handle, url, 'application/json', false);
        return normalizeCatalogItemResponse(data, safeId, env, 'browser');
      });
    },
  };
}
