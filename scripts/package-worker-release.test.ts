import { Buffer } from 'node:buffer';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertSelfContainedWorkerBundle,
  computeCloudflareSpaAssetHash,
  packageWorkerRelease,
  resolveWorkerSpaChunkGroup,
} from './package-worker-release.mjs';

describe('Worker Release SPA Chunking & Bundle Guards', () => {
  it('assigns deterministic vendor, print renderer, and tree layout chunk groups without capturing eager barrel helpers', () => {
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/maplibre-gl/dist/maplibre-gl.js')).toBe(
      'vendor-maplibre'
    );
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/react/index.js')).toBe('vendor-react');
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/react-dom/client.js')).toBe('vendor-react');
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/scheduler/index.js')).toBe('vendor-react');
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/react-router/dist/index.mjs')).toBe(
      'vendor-router'
    );
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/zod/v4/index.js')).toBe('vendor-zod');
    expect(resolveWorkerSpaChunkGroup('/repo/node_modules/xstate/dist/xstate.esm.js')).toBe('vendor-xstate');
    expect(resolveWorkerSpaChunkGroup('/repo/packages/core/dist/prints/renderSpacetimeTapestry.js')).toBe(
      'kinloom-prints'
    );
    expect(
      resolveWorkerSpaChunkGroup('/repo/packages/core/dist/prints/wallPrintPrimitives.js')
    ).toBeUndefined();
    expect(resolveWorkerSpaChunkGroup('/repo/packages/ui/dist/lib/tree/brandesKopf.js')).toBe(
      'kinloom-tree-layout'
    );
    expect(
      resolveWorkerSpaChunkGroup('/repo/packages/ui/dist/lib/tree/generationInference.js')
    ).toBeUndefined();
  });

  it('computes Cloudflare 32-hex SPA asset hashes and enforces self-contained Worker bundle invariants', () => {
    const hash = computeCloudflareSpaAssetHash(Buffer.from('body{}'), '/assets/index.css');
    expect(hash).toMatch(/^[0-9a-f]{32}$/);

    expect(() =>
      assertSelfContainedWorkerBundle('const handler = {}; export default handler;')
    ).not.toThrow();
    expect(() =>
      assertSelfContainedWorkerBundle('import { x } from "@kinloom/core"; export default x;')
    ).toThrow(/unbundled module specifier/);
    expect(() =>
      assertSelfContainedWorkerBundle('export const load = () => import("./chunk.js"); export default load;')
    ).toThrow(/unbundled dynamic import/);
    expect(() => assertSelfContainedWorkerBundle('export const named = 1;')).toThrow(
      /missing an ES module default export/
    );
  });

  it('packages self-contained standard and dynamic-og Worker bundles with GitHub Actions book backend wired in', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'kinloom-pkg-worker-test-'));
    const stubSpaDir = join(tmpRoot, 'spa');
    const outDir = join(tmpRoot, 'out');
    try {
      mkdirSync(stubSpaDir, { recursive: true });
      writeFileSync(join(stubSpaDir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8');

      const result = await packageWorkerRelease({
        version: '0.171.0',
        outDir,
        spaDistDir: stubSpaDir,
      });

      const standardBundle = readFileSync(result.workerBundlePath, 'utf8');
      assertSelfContainedWorkerBundle(standardBundle);
      expect(standardBundle).toContain('kinloom-book-backend-github-actions');

      const dynamicOgBundle = readFileSync(result.dynamicOgWorkerBundlePath, 'utf8');
      assertSelfContainedWorkerBundle(dynamicOgBundle, { allowedRelativeImports: ['./resvg.wasm'] });
      expect(dynamicOgBundle).toContain('kinloom-book-backend-github-actions');
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 60_000);
});
