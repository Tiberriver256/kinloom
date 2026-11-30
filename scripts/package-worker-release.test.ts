import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertSelfContainedWorkerBundle,
  computeCloudflareSpaAssetHash,
  packageWorkerRelease,
} from './package-worker-release.mjs';

describe('scripts/package-worker-release.mjs behavioral contracts', () => {
  it('computes Cloudflare Direct Upload 32-hex asset hashes identically to SHA256(base64 + extWithoutDot).slice(0, 32)', () => {
    const htmlBuf = Buffer.from('<!doctype html><title>Archive</title>', 'utf8');
    const expectedHtmlHash = createHash('sha256')
      .update(`${htmlBuf.toString('base64')}html`)
      .digest('hex')
      .slice(0, 32);
    expect(computeCloudflareSpaAssetHash(htmlBuf, '/index.html')).toBe(expectedHtmlHash);
    expect(computeCloudflareSpaAssetHash(htmlBuf, '\\index.html')).toBe(expectedHtmlHash);

    const noticeBuf = Buffer.from('Kinloom Apache-2.0 Notice', 'utf8');
    const expectedExtlessHash = createHash('sha256')
      .update(noticeBuf.toString('base64'))
      .digest('hex')
      .slice(0, 32);
    expect(computeCloudflareSpaAssetHash(noticeBuf, '/NOTICE')).toBe(expectedExtlessHash);
  });

  it('rejects unbundled @kinloom/* or relative imports and missing default exports in Worker bundles', () => {
    expect(() =>
      assertSelfContainedWorkerBundle(
        'import { env } from "cloudflare:workers";\nexport default { fetch() { return new Response("ok"); } };\n'
      )
    ).not.toThrow();

    expect(() =>
      assertSelfContainedWorkerBundle('const w = { fetch() {} };\nexport { w as default };\n')
    ).not.toThrow();

    expect(() =>
      assertSelfContainedWorkerBundle(
        'import { parseKinloomConfig } from "@kinloom/core";\nexport default {};'
      )
    ).toThrow(/unbundled module specifier "@kinloom\/core"/);

    expect(() =>
      assertSelfContainedWorkerBundle('import { helper } from "./helper.js";\nexport default {};')
    ).toThrow(/unbundled module specifier "\.\/helper\.js"/);

    expect(() =>
      assertSelfContainedWorkerBundle('export { x } from "../shared.js";\nexport default {};')
    ).toThrow(/unbundled module specifier "\.\.\/shared\.js"/);

    expect(() =>
      assertSelfContainedWorkerBundle(
        'const load = () => import("./lazyChunk.js");\nexport default { fetch: load };'
      )
    ).toThrow(/unbundled dynamic import "\.\/lazyChunk\.js"/);

    expect(() => assertSelfContainedWorkerBundle('export const namedOnly = 42;\n')).toThrow(
      /missing an ES module default export/
    );
  });

  it('packages pre-built --spa-dist-dir assets alongside the bundled Worker and SHA256SUMS.txt', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'kinloom-pkg-test-'));
    const spaDir = join(tmpRoot, 'spa-dist');
    const outDir = join(tmpRoot, 'out');
    try {
      mkdirSync(join(spaDir, 'assets'), { recursive: true });
      writeFileSync(
        join(spaDir, 'index.html'),
        '<!doctype html><div id="root"></div><script type="module" src="/assets/main.js"></script>'
      );
      writeFileSync(join(spaDir, 'assets', 'main.js'), 'console.log("kinloom-spa");');
      writeFileSync(join(spaDir, '.DS_Store'), 'ignored-dotfile');

      const res = await packageWorkerRelease({
        version: '0.99.2',
        outDir,
        spaDistDir: spaDir,
      });
      expect(res.tag).toBe('v0.99.2');
      expect(res.spaAssetCount).toBe(2);

      const spaManifest = JSON.parse(readFileSync(res.spaAssetsPath, 'utf8')) as {
        files: Array<{ path: string; hash: string; size: number; content_type: string }>;
      };
      expect(spaManifest.files.map((f) => f.path)).toEqual(['/assets/main.js', '/index.html']);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
