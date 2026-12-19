import { CliValidationError } from '../../../errors.js';
import {
  DEFAULT_BACKUP_TOKEN_LABEL,
  defaultWranglerExecutor,
  loadEphemeralWranglerBindings,
  resolveWranglerBin,
  sqlLiteral,
} from '../shared/ephemeralAuth.js';
import { stripJsoncCommentsAndTrailingCommas } from '../shared/wrangler.js';
import type { WranglerBindings } from './types.js';

export const SYNC_TEMP_TOKEN_LABEL = 'tmp-kinloom-sync';
export const SYNC_TEMP_TOKEN_ID_PREFIX = 'tmp_sync_';

export {
  DEFAULT_BACKUP_TOKEN_LABEL,
  defaultWranglerExecutor,
  resolveWranglerBin,
  sqlLiteral,
  stripJsoncCommentsAndTrailingCommas,
};

export function loadWranglerBindings(repoDir: string, siteUrlOverride?: string): WranglerBindings {
  const bindings = loadEphemeralWranglerBindings(repoDir, siteUrlOverride);
  if (!bindings.r2Bucket) {
    throw new CliValidationError(`Could not read r2_buckets[0].bucket_name from ${bindings.configPath}.`);
  }
  if (!bindings.baseUrl || !bindings.domain) {
    throw new CliValidationError(
      `No --site-url provided and no routes[0].pattern found in ${bindings.configPath}. Pass --site-url <url>.`
    );
  }
  return {
    configPath: bindings.configPath,
    dbName: bindings.dbName,
    r2Bucket: bindings.r2Bucket,
    domain: bindings.domain,
    baseUrl: bindings.baseUrl,
  };
}
