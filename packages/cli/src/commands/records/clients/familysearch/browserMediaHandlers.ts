import {
  assertBrowserNotChallengedOrSignedOut,
  fetchInContextWithRateLimitRetry,
  GEDCOMX_JSON_ACCEPT,
  SERVICE_JSON_ACCEPT,
} from './browserFetch.js';
import type { BrowserSessionRunner } from './browserSession.js';
import {
  buildDasFilmErrorHint,
  buildRecordImageDirectDownloadUrl,
  type DasFrameIdentity,
  parseFilmTarget,
  resolveFamilySearchFilm,
} from './dasFilm.js';
import { runFamilySearchDownloadWorkflow } from './downloadWorkflow.js';
import { assertAllowedFamilySearchUrl } from './identifiers.js';
import { performFamilySearchNodeHttp } from './nodeHttp.js';
import {
  assertValidBinaryDownloadResponse,
  detectFamilySearchChallenge,
  detectFamilySearchLoginRedirect,
  FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES,
} from './rateLimitAndBinary.js';
import { INTERACTIVE_LOGIN_ACTION } from './session.js';
import { FamilySearchError, type FamilySearchTransport, type HeadedBrowserHandle } from './types.js';

export async function fetchImageMetaJson(
  session: Pick<BrowserSessionRunner, 'timeoutMs' | 'retryOpts'>,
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
    timeoutMs: session.timeoutMs,
    retry: session.retryOpts,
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
  if (metaRes.status === 404 || metaRes.status === 410) {
    const reason =
      metaRes.status === 404
        ? 'was not found or is not digitized online (HTTP 404)'
        : 'is retired or no longer available online (HTTP 410)';
    throw new FamilySearchError('NOT_FOUND', `Resource '${label}' ${reason}: ${metaRes.url}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: metaRes.status,
      hint: buildDasFilmErrorHint('NOT_FOUND', label),
    });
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

export function createBrowserMediaHandlers(
  session: BrowserSessionRunner
): Pick<FamilySearchTransport, 'downloadMemory' | 'getFilm'> {
  const { env, endpoints, timeoutMs, retryOpts, ctx, overrides, withAuthenticatedPage, fetchJsonViaBrowser } =
    session;

  return {
    async downloadMemory(memoryIdOrUrl: string, downloadOptions?: { readonly offset?: number | undefined }) {
      const webOriginLower = new URL(endpoints.webOrigin).origin.toLowerCase();
      const isSameOrigin = (rawUrl: string): boolean =>
        new URL(rawUrl).origin.toLowerCase() === webOriginLower;

      const downloadDirectViaNode = async (artifactUrl: string, ark: string | null) => {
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
          fetchImageMetaJson(session, handle, url, accept, resourceLabel),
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
            fetchImageMetaJson(session, handle, url, accept, resourceLabel),
        })
      );
    },
  };
}
