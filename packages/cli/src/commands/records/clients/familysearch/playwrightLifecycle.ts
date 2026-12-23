import {
  createHeadedPlaywrightBrowserHandle,
  type PlaywrightBearerCookieConfig,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightHeadedModule,
  type PlaywrightPageLike,
  type PlaywrightResponseHeaderMapping,
} from '../../runtime/playwrightLifecycle.js';
import { rethrowAsFamilySearchCdpError } from './cdpDiscovery.js';
import { assertAllowedFamilySearchUrl } from './identifiers.js';
import { detectFamilySearchLoginRedirect } from './rateLimitAndBinary.js';
import { FAMILYSEARCH_ENDPOINTS, type HeadedBrowserHandle } from './types.js';

export type { PlaywrightBrowserLike, PlaywrightContextLike, PlaywrightHeadedModule, PlaywrightPageLike };

const FAMILYSEARCH_BEARER_COOKIE: PlaywrightBearerCookieConfig = {
  cookieName: 'fssessionid',
  allowedHosts: [
    'familysearch.org',
    'www.familysearch.org',
    'beta.familysearch.org',
    'integration.familysearch.org',
  ],
  pathPrefixes: ['/platform/', '/service/', '/ark:/'],
};

const FAMILYSEARCH_RESPONSE_HEADERS: readonly PlaywrightResponseHeaderMapping[] = [
  { header: 'retry-after', property: 'retryAfter' },
  { header: 'location', property: 'location' },
  { header: 'x-entity-forwarded-id', property: 'xEntityForwardedId' },
];

export function isReusableFamilySearchPageUrl(rawUrl: string, webOrigin: string): boolean {
  let parsed: URL;
  let target: URL;
  try {
    parsed = new URL(rawUrl);
    target = new URL(webOrigin);
  } catch {
    return false;
  }
  if (parsed.origin.toLowerCase() !== target.origin.toLowerCase()) {
    return false;
  }
  return !detectFamilySearchLoginRedirect(parsed.toString());
}

export async function defaultHeadedBrowserFactory(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly profileDir: string;
  readonly cdpUrl?: string | undefined;
  readonly webOrigin?: string | undefined;
  readonly timeoutMs: number;
  readonly loadPlaywright?: (() => Promise<PlaywrightHeadedModule>) | undefined;
}): Promise<HeadedBrowserHandle> {
  const targetWebOrigin = options.webOrigin ?? FAMILYSEARCH_ENDPOINTS.production.webOrigin;
  return createHeadedPlaywrightBrowserHandle({
    env: options.env,
    profileDir: options.profileDir,
    cdpUrl: options.cdpUrl,
    timeoutMs: options.timeoutMs,
    loadPlaywright: options.loadPlaywright,
    validateUrl: assertAllowedFamilySearchUrl,
    isReusablePageUrl: (candidateUrl) => isReusableFamilySearchPageUrl(candidateUrl, targetWebOrigin),
    mapCdpError: rethrowAsFamilySearchCdpError,
    bearerCookie: FAMILYSEARCH_BEARER_COOKIE,
    responseHeaders: FAMILYSEARCH_RESPONSE_HEADERS,
  });
}
