import {
  assertBrowserNotChallengedOrSignedOut,
  buildCurrentUserFallbacks,
  fetchBrowserJsonWithServiceFallback,
  fetchInContextWithRateLimitRetry,
  fetchInContextWithTreeDataWarmup,
  GEDCOMX_JSON_ACCEPT,
  parseBrowserJsonResponse,
  runWithTransientBrowserRetry,
  SERVICE_JSON_ACCEPT,
  tryParseJsonBytes,
} from './browserFetch.js';
import type { BrowserSessionRunner } from './browserSession.js';
import { normalizeMemoriesResponse } from './gedcomx/memories.js';
import {
  isExplicitlySignedOutUserPayload,
  normalizeCurrentUser,
  normalizePersonResponse,
} from './gedcomx/personAndUser.js';
import { normalizeAncestryResponse, normalizeSourcesResponse } from './gedcomx/sourcesAndAncestry.js';
import { assertAllowedFamilySearchUrl, extractForwardedPersonPid, validatePid } from './identifiers.js';
import { detectFamilySearchChallenge, detectFamilySearchLoginRedirect } from './rateLimitAndBinary.js';
import { INTERACTIVE_LOGIN_ACTION } from './session.js';
import {
  FamilySearchError,
  type FamilySearchMemoryFilter,
  type FamilySearchTransport,
  type FsPersonResult,
  type HeadedBrowserFetchResponse,
  type HeadedBrowserHandle,
} from './types.js';
import {
  normalizeServiceAncestryResponse,
  normalizeServiceMemoriesResponse,
  normalizeServicePersonResponse,
  normalizeServiceSourcesResponse,
} from './webServiceNormalizers.js';

export function attachPersonRedirectMetadata(person: FsPersonResult, requestedPid: string): FsPersonResult {
  if (person.pid === requestedPid) {
    return person;
  }
  return { ...person, requested_pid: requestedPid, redirected_from: requestedPid };
}

function decodeResponseSample(bodyBase64: string): { readonly bytes: Buffer; readonly sample: string } {
  const bytes = Buffer.from(bodyBase64, 'base64');
  return { bytes, sample: bytes.subarray(0, 8192).toString('utf8') };
}

function isRedirectOrMissingStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 404 || status === 410;
}

function extractForwardedFromResponse(
  requestedPid: string,
  res: HeadedBrowserFetchResponse,
  payload: unknown
): string | null {
  return extractForwardedPersonPid({
    requestedPid,
    forwardedIdHeader: res.xEntityForwardedId,
    locationHeader: res.location,
    responseUrl: res.url,
    payload,
  });
}

export function createBrowserTreeHandlers(
  session: BrowserSessionRunner
): Pick<FamilySearchTransport, 'verifyStatus' | 'getPerson' | 'getSources' | 'getAncestry' | 'getMemories'> {
  const { env, endpoints, timeoutMs, retryOpts, withAuthenticatedPage } = session;

  const fetchWithFallback = (
    handle: HeadedBrowserHandle,
    config: Parameters<typeof fetchBrowserJsonWithServiceFallback>[1]
  ) => fetchBrowserJsonWithServiceFallback(handle, config, timeoutMs, retryOpts);

  const fetchPlatformRaw = async (handle: HeadedBrowserHandle, url: string) => {
    assertAllowedFamilySearchUrl(url);
    const res = await fetchInContextWithRateLimitRetry({
      handle,
      url,
      acceptHeader: GEDCOMX_JSON_ACCEPT,
      timeoutMs,
      retry: retryOpts,
    });
    return { res, ...decodeResponseSample(res.bodyBase64) };
  };

  const fetchServicePersonRaw = async (handle: HeadedBrowserHandle, targetPid: string) => {
    const url = `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(targetPid)}/all`;
    assertAllowedFamilySearchUrl(url);
    const res = await fetchInContextWithTreeDataWarmup({
      handle,
      url,
      acceptHeader: SERVICE_JSON_ACCEPT,
      timeoutMs,
      retry: retryOpts,
      webOrigin: endpoints.webOrigin,
    });
    const decoded = decodeResponseSample(res.bodyBase64);
    assertBrowserNotChallengedOrSignedOut(res.url, decoded.sample, res.status);
    return { res, ...decoded };
  };

  return {
    async verifyStatus() {
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchWithFallback(handle, {
          primaryUrl: `${endpoints.webOrigin}/platform/users/current`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: buildCurrentUserFallbacks(endpoints.webOrigin),
          fallbackNotFoundIsAuthError: true,
        });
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
        return { verified: true, authenticated: true, user: normalizeCurrentUser(result.data) };
      });
    },

    async getPerson(rawPid: string) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const resolveSurvivingPid = async (
          initialPid: string | null
        ): Promise<{ readonly survivingPid: string | null; readonly platformData: unknown }> => {
          if (initialPid) {
            return { survivingPid: initialPid, platformData: undefined };
          }
          const {
            res: probeRes,
            bytes: probeBytes,
            sample: probeSample,
          } = await fetchPlatformRaw(handle, `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}`);
          if (detectFamilySearchChallenge(probeSample)) {
            assertBrowserNotChallengedOrSignedOut(probeRes.url, probeSample, probeRes.status);
          }
          const probeJson = tryParseJsonBytes(probeBytes);
          return {
            survivingPid: extractForwardedFromResponse(pid, probeRes, probeJson),
            platformData: probeRes.status >= 200 && probeRes.status < 300 ? probeJson : undefined,
          };
        };

        const normalizePlatformPerson = (data: unknown, targetPid: string) =>
          attachPersonRedirectMetadata(normalizePersonResponse(data, targetPid, env, 'browser'), pid);
        const normalizeServicePerson = (data: unknown, targetPid: string) =>
          attachPersonRedirectMetadata(normalizeServicePersonResponse(data, targetPid, env, 'browser'), pid);

        const fetchServicePersonOnce = async (targetPid: string): Promise<FsPersonResult> => {
          const { res: svcRes, bytes: svcBytes } = await fetchServicePersonRaw(handle, targetPid);
          return normalizeServicePerson(parseBrowserJsonResponse(svcRes, svcBytes, false), targetPid);
        };

        const {
          res: primaryRes,
          bytes: primaryBytes,
          sample: primarySample,
        } = await fetchPlatformRaw(
          handle,
          `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}?relatives=true`
        );
        if (
          detectFamilySearchChallenge(primarySample) ||
          detectFamilySearchLoginRedirect(primaryRes.url, primarySample)
        ) {
          assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        }
        const primaryForwardedPid = extractForwardedFromResponse(
          pid,
          primaryRes,
          tryParseJsonBytes(primaryBytes)
        );

        if (primaryRes.status === 401 || primaryRes.status === 403) {
          const pageState = await runWithTransientBrowserRetry(() => handle.currentState(), retryOpts);
          assertBrowserNotChallengedOrSignedOut(pageState.url, pageState.html);

          const { res: fbRes, bytes: fbBytes } = await fetchServicePersonRaw(handle, pid);
          if (isRedirectOrMissingStatus(fbRes.status)) {
            const initialPid =
              extractForwardedFromResponse(pid, fbRes, tryParseJsonBytes(fbBytes)) ?? primaryForwardedPid;
            const { survivingPid, platformData } = await resolveSurvivingPid(initialPid);
            if (survivingPid) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch (retryErr: unknown) {
                if (platformData !== undefined) {
                  return normalizePlatformPerson(platformData, survivingPid);
                }
                throw retryErr;
              }
            }
          }
          return normalizeServicePerson(parseBrowserJsonResponse(fbRes, fbBytes, false), pid);
        }

        if (isRedirectOrMissingStatus(primaryRes.status)) {
          const { survivingPid, platformData } = await resolveSurvivingPid(primaryForwardedPid);
          if (survivingPid) {
            if (platformData !== undefined) {
              try {
                return await fetchServicePersonOnce(survivingPid);
              } catch {
                return normalizePlatformPerson(platformData, survivingPid);
              }
            }
            const retryResult = await fetchWithFallback(handle, {
              primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodeURIComponent(survivingPid)}?relatives=true`,
              primaryAccept: GEDCOMX_JSON_ACCEPT,
              fallbackUrls: [
                `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodeURIComponent(survivingPid)}/all`,
              ],
              webOrigin: endpoints.webOrigin,
            });
            return retryResult.source === 'service'
              ? normalizeServicePerson(retryResult.data, survivingPid)
              : normalizePlatformPerson(retryResult.data, survivingPid);
          }
        }

        assertBrowserNotChallengedOrSignedOut(primaryRes.url, primarySample, primaryRes.status);
        return normalizePlatformPerson(
          parseBrowserJsonResponse(primaryRes, primaryBytes, false),
          primaryForwardedPid ?? pid
        );
      });
    },

    async getSources(rawPid: string, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchWithFallback(handle, {
          primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/sources`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: [
            `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/sources`,
            `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/source-references`,
          ],
          allowNoContent: true,
          webOrigin: endpoints.webOrigin,
        });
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
        const result = await fetchWithFallback(handle, {
          primaryUrl: `${endpoints.webOrigin}/platform/tree/ancestry?${qs.toString()}`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: [
            `${endpoints.webOrigin}/service/tree/tree-data/v8/person/${encodedPid}/ancestry?${fallbackQs.toString()}`,
          ],
          webOrigin: endpoints.webOrigin,
        });
        return result.source === 'service'
          ? normalizeServiceAncestryResponse(result.data, pid, generations, env, 'browser')
          : normalizeAncestryResponse(result.data, pid, generations, env, 'browser');
      });
    },

    async getMemories(rawPid: string, filterType: FamilySearchMemoryFilter, limit: number) {
      const pid = validatePid(rawPid);
      const encodedPid = encodeURIComponent(pid);
      return withAuthenticatedPage(async (handle) => {
        const result = await fetchWithFallback(handle, {
          primaryUrl: `${endpoints.webOrigin}/platform/tree/persons/${encodedPid}/memories`,
          primaryAccept: GEDCOMX_JSON_ACCEPT,
          fallbackUrls: [
            `${endpoints.webOrigin}/service/memories/manager/persons/personsByTreePersonId/${encodedPid}/memories`,
          ],
          allowNoContent: true,
        });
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
  };
}
