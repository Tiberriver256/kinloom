import {
  CdpEndpointError,
  type CdpTargetSpec,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  formatStoredCdpTarget,
  getDefaultDevToolsActivePortPaths,
  parseCdpTargetSpec,
  type ResolveCdpEndpointOptions,
  resolveLocalhostCdpEndpoint,
  validateLocalhostCdpUrl,
} from '../../runtime/cdp.js';
import { FamilySearchError } from './types.js';

export {
  type CdpTargetSpec,
  DEFAULT_CDP_CONNECT_TIMEOUT_MS,
  formatStoredCdpTarget,
  getDefaultDevToolsActivePortPaths,
  type ResolveCdpEndpointOptions,
};

export function rethrowAsFamilySearchCdpError(err: unknown): never {
  if (err instanceof CdpEndpointError) {
    throw new FamilySearchError(err.code, err.message, {
      exitCode: err.exitCode,
      requiresInteractiveHuman: false,
    });
  }
  throw err;
}

export function validateCdpUrl(rawUrl: string): string {
  try {
    return validateLocalhostCdpUrl(rawUrl);
  } catch (err: unknown) {
    rethrowAsFamilySearchCdpError(err);
  }
}

export function parseCdpTarget(rawUrl: string): CdpTargetSpec {
  try {
    return parseCdpTargetSpec(rawUrl);
  } catch (err: unknown) {
    rethrowAsFamilySearchCdpError(err);
  }
}

export function resolveCdpEndpoint(rawUrl: string, options: ResolveCdpEndpointOptions = {}): string {
  try {
    return resolveLocalhostCdpEndpoint(rawUrl, options);
  } catch (err: unknown) {
    rethrowAsFamilySearchCdpError(err);
  }
}
