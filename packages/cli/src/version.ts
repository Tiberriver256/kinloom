import { readFileSync } from 'node:fs';
import { KINLOOM_CORE_VERSION } from '@kinloom/core';

export const VERSION_FLAGS: ReadonlySet<string> = new Set(['--version', '-V', '-v']);

let cachedCliPackageVersion: string | undefined;

export function getCliPackageVersion(): string {
  if (cachedCliPackageVersion !== undefined) {
    return cachedCliPackageVersion;
  }
  try {
    const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'string' &&
      parsed.version.trim().length > 0
    ) {
      cachedCliPackageVersion = parsed.version.trim();
      return cachedCliPackageVersion;
    }
  } catch {
    // Fall back to @kinloom/core version if package.json is unavailable.
  }
  cachedCliPackageVersion = KINLOOM_CORE_VERSION;
  return cachedCliPackageVersion;
}

export type VersionInvocation =
  | { readonly matched: false }
  | { readonly matched: true; readonly ok: true; readonly asJson: boolean }
  | { readonly matched: true; readonly ok: false; readonly invalidArg: string };

export function parseVersionInvocation(argv: readonly string[]): VersionInvocation {
  const first = argv[0];
  if (first === undefined) {
    return { matched: false };
  }
  const startsWithVersionFlag = VERSION_FLAGS.has(first);
  const startsWithJsonThenVersion =
    first === '--json' && argv.length > 1 && argv.slice(1).some((arg) => VERSION_FLAGS.has(arg));
  if (!startsWithVersionFlag && !startsWithJsonThenVersion) {
    return { matched: false };
  }

  const invalidArg = argv.find((arg) => !VERSION_FLAGS.has(arg) && arg !== '--json');
  if (invalidArg !== undefined) {
    return { matched: true, ok: false, invalidArg };
  }

  return { matched: true, ok: true, asJson: argv.includes('--json') };
}
