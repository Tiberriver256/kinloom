import type { RecordCommandContext } from '../../runtime/types.js';
import { createBrowserMediaHandlers } from './browserMediaHandlers.js';
import { createBrowserSearchAndCatalogHandlers } from './browserSearchAndCatalogHandlers.js';
import { createBrowserSessionRunner, runBrowserLogin } from './browserSession.js';
import { createBrowserTreeHandlers } from './browserTreeHandlers.js';
import type { FamilySearchEnv, FamilySearchOverrides, FamilySearchTransport } from './types.js';

export { runBrowserLogin };

export function createBrowserTransport(options: {
  readonly env: FamilySearchEnv;
  readonly profileDir?: string | undefined;
  readonly cdpUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly ctx: RecordCommandContext;
  readonly overrides?: FamilySearchOverrides | undefined;
}): FamilySearchTransport {
  const session = createBrowserSessionRunner(options);
  return {
    mode: 'browser',
    env: session.env,
    withSession: session.withSession,
    ...createBrowserTreeHandlers(session),
    ...createBrowserMediaHandlers(session),
    ...createBrowserSearchAndCatalogHandlers(session),
  };
}
