import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_DIST_DIR = join(REPO_ROOT, 'examples', 'demo', 'dist');
const DEMO_ASSETS_DIR = join(DEMO_DIST_DIR, 'assets');
const DEMO_INDEX_HTML = join(DEMO_DIST_DIR, 'index.html');

// Baseline before deferring non-essential root modules was 605.10 KiB (619,619 B),
// then 463.63 KiB (474,758 B) before deferring IndexPage, top-bar menus,
// onboarding runtime, and bundleFastValidate (~381.87 KiB after; AuthCapableArchiveDataProvider
// stays eager so live Worker archives never suspend behind fallback={null}, while
// authActorRuntime/vendor-xstate remain deferred).
const MAX_INITIAL_JS_BYTES = 385 * 1024;

function extractInitialJsAssets(html: string): string[] {
  const assets = new Set<string>();
  const scriptRe = /<script\b[^>]*\bsrc=["']([^"']+\.m?js)["'][^>]*>/gi;
  const preloadRe = /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+\.m?js)["'][^>]*>/gi;
  const preloadAltRe = /<link\b[^>]*\bhref=["']([^"']+\.m?js)["'][^>]*\brel=["']modulepreload["'][^>]*>/gi;

  for (const re of [scriptRe, preloadRe, preloadAltRe]) {
    for (const match of html.matchAll(re)) {
      const rawPath = match[1];
      if (!rawPath) continue;
      const normalized = rawPath.replace(/^\.\//, '').replace(/^\//, '');
      assets.add(normalized);
    }
  }
  return [...assets];
}

describe('demo initial bundle budget regression', () => {
  it('excludes deferred modules from initial entry chunks and stays within budget', () => {
    let html: string;
    try {
      html = readFileSync(DEMO_INDEX_HTML, 'utf8');
    } catch (err) {
      throw new Error('examples/demo/dist/index.html must exist (run `npm run build` first)', {
        cause: err,
      });
    }
    const initialAssets = extractInitialJsAssets(html);
    expect(initialAssets.length).toBeGreaterThan(0);

    // Ensure deferred chunks are absent from initial modulepreload/script tags.
    for (const asset of initialAssets) {
      expect(asset).not.toMatch(
        /vendor-xstate|xstate-react|MediaPlayer|ArchivalPdfViewer|coreTutorialChapters|validatePlugins|IndexPage|TopBarAccountMenu|TopBarGuideMenu|OnboardingRuntimeProvider|bundleFastValidate/i
      );
    }

    const forbiddenMarkers: Array<{ label: string; pattern: RegExp }> = [
      { label: 'vendor-xstate (authSessionMachine)', pattern: /requestingMagicLink|awaitingMagicLinkClick/ },
      { label: 'MediaPlayer', pattern: /media-player-audio|media-player-download-link/ },
      { label: 'ArchivalPdfViewer', pattern: /media-player-pdf-open-link|media-player-pdf-fallback/ },
      { label: 'coreTutorialChapters', pattern: /Read vital facts, evidence badges/ },
      { label: 'validatePlugins', pattern: /Step IDs within a tutorial chapter must be unique\./ },
      { label: 'IndexPage', pattern: /View branch in Family Tree/ },
      { label: 'TopBarAccountMenu', pattern: /account-menu-invite-family|Single-key shortcuts/ },
      { label: 'TopBarGuideMenuPanel', pattern: /Jump to chapter…|Reset Tutorial & Onboarding Progress/ },
      {
        label: 'useOnboardingPersistence',
        pattern: /Onboarding step marked complete\.|Onboarding progress reset\./,
      },
      {
        label: 'bundleFastValidate',
        pattern: /point_event[`'"],[`'"]residence_anchor[`'"],[`'"]context_span/,
      },
    ];

    const initialSet = new Set(initialAssets);
    let totalBytes = 0;
    for (const relAsset of initialAssets) {
      const fullPath = join(DEMO_DIST_DIR, relAsset);
      let buf: Buffer;
      try {
        buf = readFileSync(fullPath);
      } catch (err) {
        throw new Error(`Initial asset missing on disk: ${relAsset}`, { cause: err });
      }
      totalBytes += buf.byteLength;
      const code = buf.toString('utf8');

      for (const { label, pattern } of forbiddenMarkers) {
        expect(
          pattern.test(code),
          `Deferred module ${label} re-entered initial entry chunk ${relAsset}`
        ).toBe(false);
      }
    }

    // Positive verification: each marker must still exist in a deferred (non-initial) chunk
    // so renamed markers cannot cause false passes.
    const deferredChunks = readdirSync(DEMO_ASSETS_DIR)
      .filter((name) => name.endsWith('.js') && !initialSet.has(`assets/${name}`))
      .map((name) => readFileSync(join(DEMO_ASSETS_DIR, name), 'utf8'));

    for (const { label, pattern } of forbiddenMarkers) {
      const presentInDeferred = deferredChunks.some((code) => pattern.test(code));
      expect(
        presentInDeferred,
        `Expected marker for ${label} to exist in a deferred chunk (marker may be stale)`
      ).toBe(true);
    }

    expect(
      totalBytes,
      `Initial entry + modulepreload JS (${(totalBytes / 1024).toFixed(2)} KiB) exceeded budget (${(MAX_INITIAL_JS_BYTES / 1024).toFixed(2)} KiB)`
    ).toBeLessThanOrEqual(MAX_INITIAL_JS_BYTES);
  });

  it('preloads IndexPage on exact / and /people routes without matching deep subroutes', () => {
    const html = readFileSync(DEMO_INDEX_HTML, 'utf8');
    const metaMatch = html.match(/<meta\s+name="kinloom-route-preload"\s+content="([^"]+)">/);
    expect(metaMatch?.[1]).toBeTruthy();

    const routeMap = JSON.parse(Buffer.from(metaMatch?.[1] ?? '', 'base64').toString('utf8')) as Record<
      string,
      { j: string[]; c: string[] }
    >;

    expect(routeMap['/']?.j.some((url) => /IndexPage-[^/]+\.js$/.test(url))).toBe(true);
    expect(routeMap['/people']?.j.some((url) => /IndexPage-[^/]+\.js$/.test(url))).toBe(true);
    expect(routeMap['/map']?.j.some((url) => /IndexPage-[^/]+\.js$/.test(url))).toBe(false);
    expect(routeMap['/person/']?.j.some((url) => /IndexPage-[^/]+\.js$/.test(url))).toBe(false);

    // Inline preloader must guard exact '/' matching so deep routes never preload IndexPage.
    expect(html).toContain("k==='/'?p==='/'");
  });
});
