import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_MAIN_PATH = join(REPO_ROOT, 'examples', 'demo', 'src', 'main.tsx');
const DEMO_INDEX_HTML = join(REPO_ROOT, 'examples', 'demo', 'dist', 'index.html');

interface AstNode {
  readonly type?: string;
  readonly id?: { readonly name?: string } | null;
  readonly async?: boolean;
  readonly [key: string]: unknown;
}

function walkAst(node: unknown, visit: (current: AstNode) => void): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkAst(item, visit);
    }
    return;
  }
  const astNode = node as AstNode;
  visit(astNode);
  for (const value of Object.values(astNode)) {
    if (value && typeof value === 'object') {
      walkAst(value, visit);
    }
  }
}

describe('demo bootstrap async plugin hydration regression', () => {
  it('mounts KinloomApp synchronously in static mode without awaiting plugin imports', () => {
    const source = readFileSync(DEMO_MAIN_PATH, 'utf8');
    const parsed = parseSync(DEMO_MAIN_PATH, source);

    let bootstrapFn: AstNode | null = null;
    const awaitedDynamicImportSpecifiers: string[] = [];

    walkAst(parsed.program, (node) => {
      if (node.type === 'FunctionDeclaration' && node.id?.name === 'bootstrap') {
        bootstrapFn = node;
      }
      if (node.type === 'AwaitExpression') {
        const arg = node['argument'] as AstNode | undefined;
        if (arg?.type === 'ImportExpression') {
          const src = arg['source'] as { readonly value?: unknown } | undefined;
          if (typeof src?.value === 'string') {
            awaitedDynamicImportSpecifiers.push(src.value);
          }
        }
      }
    });

    expect(bootstrapFn, 'examples/demo/src/main.tsx must define bootstrap()').not.toBeNull();
    expect(
      (bootstrapFn as AstNode | null)?.async,
      'bootstrap() must be synchronous so static mode mounts KinloomApp before plugin imports resolve'
    ).toBe(false);

    let bootstrapAwaitCount = 0;
    walkAst(bootstrapFn, (node) => {
      if (node.type === 'AwaitExpression') {
        bootstrapAwaitCount += 1;
      }
    });
    expect(bootstrapAwaitCount, 'bootstrap() must not await any promise before initial render').toBe(0);

    const awaitedPluginImports = awaitedDynamicImportSpecifiers.filter((spec) =>
      /plugins\/|demoStoryPlugin/i.test(spec)
    );
    expect(
      awaitedPluginImports,
      'examples/demo/src/main.tsx must not sequentially await plugin dynamic imports'
    ).toEqual([]);
  });

  it('keeps all plugin chunks out of initial entry and modulepreload assets in examples/demo/dist', () => {
    const html = readFileSync(DEMO_INDEX_HTML, 'utf8');
    const initialAssetMatches = [
      ...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+\.(?:m?js|css))["'][^>]*>/gi),
    ]
      .map((m) => m[1] ?? '')
      .filter(Boolean);

    expect(initialAssetMatches.length).toBeGreaterThan(0);

    const pluginInitialAssets = initialAssetMatches.filter((asset) =>
      /narrativeAudio|bookPublishing|demoStory|recipesPlugin|openFinance|observabilityStats|webMcp/i.test(
        asset
      )
    );
    expect(
      pluginInitialAssets,
      'No plugin JS or CSS asset may appear in initial index.html script/preload tags'
    ).toEqual([]);
  });
});
