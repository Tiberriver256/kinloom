import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runArchitectureCheck } from './check-architecture.mjs';

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-arch-guard-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('check-architecture plugin boundary guardrails', () => {
  it('flags core server http/services importing server plugins', () => {
    const repo = createTempRepo({
      'packages/server/src/http/pluginLifecycle.ts':
        "import type { Foo } from '../plugins/bookPublishing/pdfEngine.js';\nexport type X = Foo;\n",
      'packages/server/src/services/helper.ts':
        "import { bar } from '../plugins/recipes/serverPlugin.js';\nexport const y = bar;\n",
      'packages/server/src/plugins/bookPublishing/pdfEngine.ts': 'export interface Foo { id: string }\n',
      'packages/server/src/plugins/recipes/serverPlugin.ts': 'export const bar = 1;\n',
    });

    const result = runArchitectureCheck(repo);
    const rules = result.violations.map((v) => ({ rule: v.rule, file: v.file }));
    expect(rules).toEqual([
      { rule: 'no-server-core-plugin-import', file: 'packages/server/src/http/pluginLifecycle.ts' },
      { rule: 'no-server-core-plugin-import', file: 'packages/server/src/services/helper.ts' },
    ]);
  });

  it('flags core UI importing plugin files while allowing PluginContext, types, and validatePlugins', () => {
    const repo = createTempRepo({
      'packages/ui/src/plugins/PluginContext.tsx': 'export const useKinloomPlugins = () => ({});\n',
      'packages/ui/src/plugins/types.ts': 'export interface KinloomUiPlugin { id: string }\n',
      'packages/ui/src/plugins/validatePlugins.ts': 'export const validate = () => [];\n',
      'packages/ui/src/plugins/storiesPlugin.tsx': 'export const STORIES_ID = "stories";\n',
      'packages/ui/src/components/GoodHostConsumer.tsx': [
        "import { useKinloomPlugins } from '../plugins/PluginContext.js';",
        "import type { KinloomUiPlugin } from '../plugins/types.js';",
        "export const load = () => import('../plugins/validatePlugins.js');",
        'export type P = KinloomUiPlugin;',
        'export const useP = useKinloomPlugins;',
      ].join('\n'),
      'packages/ui/src/components/LeakyMedia.tsx':
        "import styles from '../plugins/narrativeAudioPlugin.module.css';\nexport const s = styles;\n",
      'packages/ui/src/pages/LeakyPage.tsx':
        "import { STORIES_ID } from '../plugins/storiesPlugin.js';\nexport const id = STORIES_ID;\n",
      'packages/ui/src/KinloomApp.tsx':
        "import { PluginAdminPanel } from './plugin-sdk.js';\nexport const p = PluginAdminPanel;\n",
      'packages/ui/src/plugin-sdk.ts': 'export const PluginAdminPanel = () => null;\n',
    });

    const result = runArchitectureCheck(repo);
    const rules = result.violations.map((v) => ({ rule: v.rule, file: v.file }));
    expect(rules).toEqual([
      { rule: 'no-kinloom-app-plugin-sdk-import', file: 'packages/ui/src/KinloomApp.tsx' },
      { rule: 'no-ui-core-plugin-import', file: 'packages/ui/src/components/LeakyMedia.tsx' },
      { rule: 'no-ui-core-plugin-import', file: 'packages/ui/src/pages/LeakyPage.tsx' },
    ]);
  });

  it('enforces public/SDK-only imports and blocks relative escapes in packages/plugin-*', () => {
    const repo = createTempRepo({
      'packages/core/package.json': JSON.stringify({
        name: '@kinloom/core',
        exports: { '.': './dist/index.js', './plugin-sdk': './dist/plugin-sdk.js' },
      }),
      'packages/server/package.json': JSON.stringify({
        name: '@kinloom/server',
        exports: { '.': './dist/index.js', './plugin-sdk': './dist/plugin-sdk.js' },
      }),
      'packages/ui/package.json': JSON.stringify({
        name: '@kinloom/ui',
        exports: { '.': './dist/index.js', './plugin-sdk': './dist/plugin-sdk.js' },
      }),
      'packages/plugin-sample/src/clean.ts': [
        "import type { KinloomServerPlugin } from '@kinloom/core/plugin-sdk';",
        "import { jsonResponse } from '@kinloom/server/plugin-sdk';",
        "import { PluginAdminPanel } from '@kinloom/ui/plugin-sdk';",
        'export const ok = [jsonResponse, PluginAdminPanel];',
        'export type S = KinloomServerPlugin;',
      ].join('\n'),
      'packages/plugin-sample/src/leaky.ts': [
        "import { secret } from '../../server/src/http/httpPrimitives.js';",
        "import { internalCore } from '@kinloom/core/src/privacy.js';",
        "import { internalServer } from '@kinloom/server/http/httpPrimitives';",
        "import wikiStyles from '@kinloom/ui/components/wiki/WikiChrome.module.css';",
        'export const bad = [secret, internalCore, internalServer, wikiStyles];',
      ].join('\n'),
    });

    const result = runArchitectureCheck(repo);
    expect(result.violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
      { rule: 'no-plugin-package-relative-escape', file: 'packages/plugin-sample/src/leaky.ts', line: 1 },
      { rule: 'no-plugin-package-internal-import', file: 'packages/plugin-sample/src/leaky.ts', line: 2 },
      { rule: 'no-plugin-package-internal-import', file: 'packages/plugin-sample/src/leaky.ts', line: 3 },
      { rule: 'no-plugin-package-internal-import', file: 'packages/plugin-sample/src/leaky.ts', line: 4 },
    ]);
  });

  it('flags cross-request Promise caches in worker and server source while allowing synchronous state caches', () => {
    const repo = createTempRepo({
      'packages/worker/src/badPromiseMap.ts': [
        'export const inFlight = new WeakMap<object, Promise<void>>();',
        'let pendingInit: Promise<void> | null = null;',
        'export const readPending = () => pendingInit;',
      ].join('\n'),
      'packages/server/src/badServerCache.ts': [
        'export const inFlight = new Map<string, Promise<string>>();',
        'let inflightLoad: Promise<string> | undefined = undefined;',
        'export const readLoad = () => inflightLoad;',
      ].join('\n'),
      'packages/worker/src/safeSyncCache.ts': [
        'export const completed = new WeakSet<object>();',
        'export const persistedOrigin = new WeakMap<object, string | null>();',
        'export let initialized = false;',
      ].join('\n'),
    });

    const result = runArchitectureCheck(repo);
    expect(result.violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
      { rule: 'no-cross-request-promise-cache', file: 'packages/server/src/badServerCache.ts', line: 1 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/server/src/badServerCache.ts', line: 2 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/badPromiseMap.ts', line: 1 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/badPromiseMap.ts', line: 2 },
    ]);
  });

  it('flags wrapper interfaces and type aliases containing Promise fields in WeakMap/Map/Set/let caches', () => {
    const repo = createTempRepo({
      'packages/worker/src/wrappedInFlight.ts': [
        'interface InFlightLivingPeopleLoad {',
        '  readonly referenceYear: number;',
        '  readonly promise: Promise<ReadonlySet<string>>;',
        '}',
        'type PendingEntry = { pending: Promise<string> };',
        'type DirectPromiseAlias = Promise<void>;',
        'export const byDb = new WeakMap<object, InFlightLivingPeopleLoad>();',
        'export const byKey = new Map<string, PendingEntry>();',
        'export const pendingSet = new Set<DirectPromiseAlias>();',
        'let currentLoad: InFlightLivingPeopleLoad | null = null;',
        'export const getLoad = () => currentLoad;',
      ].join('\n'),
      'packages/worker/src/safeServiceWrapper.ts': [
        'interface SyncState { readonly headRevisionId: number; readonly ids: Set<string>; }',
        'interface AsyncPort { read(id: string): Promise<string>; }',
        'export const stateCache = new WeakMap<object, SyncState>();',
        'export const portCache = new WeakMap<object, AsyncPort>();',
      ].join('\n'),
    });

    const result = runArchitectureCheck(repo);
    expect(result.violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/wrappedInFlight.ts', line: 7 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/wrappedInFlight.ts', line: 8 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/wrappedInFlight.ts', line: 9 },
      { rule: 'no-cross-request-promise-cache', file: 'packages/worker/src/wrappedInFlight.ts', line: 10 },
    ]);
  });

  it('flags regex lookbehinds (literals and dynamic RegExp strings/templates) in packages/ui/src and packages/core/src while allowing lookaheads, named groups, and comments', () => {
    const repo = createTempRepo({
      'packages/ui/src/badLiteral.ts': [
        '// Comments mentioning (?<=foo) or (?<!bar) are allowed.',
        'export const badNeg = /(?<!\\w)_([^_]+)_(?!\\w)/g;',
        'export const badPos = /(?<=-)/;',
      ].join('\n'),
      'packages/core/src/badDynamic.ts': [
        "export const badStr = new RegExp('(?<!\\\\w)foo', 'gu');",
        `export const badTpl = (body: string) => new RegExp(\`(?<=\\\\s)(?:\${body})\`, "gu");`,
      ].join('\n'),
      'packages/ui/src/safeRegex.ts': [
        '/* Block comment (?<!foo) */',
        'export const lookahead = /foo(?=bar)(?!baz)/g;',
        'export const namedGroup = /(?<year>\\d{4})/u;',
        'export const boundary = new RegExp(`(^|[^\\\\p{L}])(foo)(?![\\\\p{L}])`, "gu");',
      ].join('\n'),
    });

    const result = runArchitectureCheck(repo);
    expect(result.violations.map((v) => ({ rule: v.rule, file: v.file, line: v.line }))).toEqual([
      { rule: 'no-regex-lookbehind', file: 'packages/core/src/badDynamic.ts', line: 1 },
      { rule: 'no-regex-lookbehind', file: 'packages/core/src/badDynamic.ts', line: 2 },
      { rule: 'no-regex-lookbehind', file: 'packages/ui/src/badLiteral.ts', line: 2 },
      { rule: 'no-regex-lookbehind', file: 'packages/ui/src/badLiteral.ts', line: 3 },
    ]);
  });
});
