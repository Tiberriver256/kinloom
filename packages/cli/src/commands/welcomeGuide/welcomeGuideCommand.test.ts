import fs from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { QR_MAX_UTF8_BYTES, renderQrCodeSvg } from '@kinloom/core';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../cli/runCli.js';
import { CliValidationError } from '../../errors.js';
import {
  patchSpaIndexHtmlForLoopback,
  preparePublicWelcomeArchive,
  startWelcomeGuideLoopbackServer,
} from './loopbackServer.js';
import type { BoundingBox } from './types.js';
import {
  countPdfPages,
  defaultWelcomeGuideBrowserFactory,
  formatWelcomeGuideSummary,
  resolveLocator,
  runWelcomeGuideCommand,
  type WelcomeGuideBrowserHandle,
  type WelcomeGuideLocatorHandle,
  type WelcomeGuidePageHandle,
} from './welcomeGuideCommand.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeBlankPng(width = 1680, height = 1240): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 245, g: 239, b: 226, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

const VALID_TWO_PAGE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n%%EOF\n',
  'latin1'
);

const VALID_THREE_PAGE_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Pages /Count 3 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type /Page >> endobj\n4 0 obj << /Type /Page >> endobj\n%%EOF\n',
  'latin1'
);

interface FakeBrowserOptions {
  readonly boxByQuery?: Readonly<Record<string, BoundingBox | null>>;
  readonly countByQuery?: Readonly<Record<string, number>>;
  readonly consoleErrorOnUrl?: RegExp | undefined;
  readonly pageErrorOnUrl?: RegExp | undefined;
  readonly pdfBuffer?: Buffer | undefined;
}

function createFakeBrowser(rawPng: Buffer, opts: FakeBrowserOptions = {}): WelcomeGuideBrowserHandle {
  let lastRouteCount = 0;

  const makeLocator = (key: string): WelcomeGuideLocatorHandle => {
    const loc: WelcomeGuideLocatorHandle = {
      async waitFor() {},
      async scrollIntoViewIfNeeded() {},
      async fill() {},
      async click() {},
      async boundingBox() {
        if (opts.boxByQuery && key in opts.boxByQuery) {
          return opts.boxByQuery[key] ?? null;
        }
        return { x: 180, y: 180, width: 180, height: 42 };
      },
      async isVisible() {
        return true;
      },
      async count() {
        if (opts.countByQuery && key in opts.countByQuery) {
          return opts.countByQuery[key]!;
        }
        return 1;
      },
      nth() {
        return loc;
      },
      first() {
        return loc;
      },
    };
    return loc;
  };

  return {
    async newContext(ctxOpts) {
      const width = (ctxOpts?.viewport?.width ?? 840) * (ctxOpts?.deviceScaleFactor ?? 2);
      const height = (ctxOpts?.viewport?.height ?? 620) * (ctxOpts?.deviceScaleFactor ?? 2);
      const resizedPng =
        width === 1680 && height === 1240
          ? rawPng
          : await sharp(rawPng).resize(width, height).png().toBuffer();

      return {
        async newPage(): Promise<WelcomeGuidePageHandle> {
          const consoleHandlers: Array<(msg: { type(): string; text(): string }) => void> = [];
          const pageErrorHandlers: Array<(err: Error) => void> = [];
          let routeHandler:
            | ((route: {
                request(): { url(): string; resourceType(): string };
                continue(): Promise<void>;
                fulfill(response: { status: number; contentType?: string; body: string }): Promise<void>;
              }) => Promise<void>)
            | undefined;

          return {
            async goto(url) {
              if (routeHandler && lastRouteCount === 0) {
                lastRouteCount += 1;
                await routeHandler({
                  request: () => ({ url: () => url, resourceType: () => 'document' }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
                await routeHandler({
                  request: () => ({
                    url: () => 'https://fonts.googleapis.com/css2',
                    resourceType: () => 'stylesheet',
                  }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
                await routeHandler({
                  request: () => ({
                    url: () => 'https://cdn.example.com/pixel.txt',
                    resourceType: () => 'fetch',
                  }),
                  continue: async () => {},
                  fulfill: async () => {},
                });
              }
              if (opts.consoleErrorOnUrl?.test(url)) {
                for (const h of consoleHandlers) {
                  h({ type: () => 'log', text: () => 'Ignored info log' });
                  h({ type: () => 'error', text: () => 'Simulated 500 error' });
                }
              }
              if (opts.pageErrorOnUrl?.test(url)) {
                for (const h of pageErrorHandlers) {
                  h(new Error('Simulated uncaught runtime error'));
                }
              }
            },
            async setContent() {},
            getByRole(role, options) {
              return makeLocator(`role:${role}:${String(options?.name ?? '')}`);
            },
            locator(selector, options) {
              return makeLocator(`css:${selector}:${String(options?.hasText ?? '')}`);
            },
            async screenshot() {
              return new Uint8Array(resizedPng);
            },
            async pdf() {
              return new Uint8Array(opts.pdfBuffer ?? VALID_TWO_PAGE_PDF);
            },
            async evaluate() {
              return undefined as never;
            },
            on(event: 'console' | 'pageerror', handler: unknown) {
              if (event === 'console') {
                consoleHandlers.push(handler as (msg: { type(): string; text(): string }) => void);
              } else {
                pageErrorHandlers.push(handler as (err: Error) => void);
              }
            },
            async route(_pattern, handler) {
              routeHandler = handler;
            },
            async close() {},
          };
        },
        async close() {},
      };
    },
    async close() {},
  };
}

describe('loopbackServer and public archive preparation', () => {
  it('patches SPA index.html cleanly without duplicating meta tags', () => {
    const raw =
      '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Newsreader" /></head><body></body></html>';
    const patched = patchSpaIndexHtmlForLoopback(raw);
    expect(patched).not.toContain('fonts.googleapis.com');
    expect(patched).toContain('name="kinloom-backend" content="http"');
    expect(patchSpaIndexHtmlForLoopback(patched)).toBe(patched);

    const headless = patchSpaIndexHtmlForLoopback('<div>no head</div>');
    expect(headless).toContain('name="kinloom-backend"');
  });

  it('extracts living-person names for leak checks and falls back cleanly when data/ is absent', async () => {
    const repoDir = await makeTempDir('kinloom-wg-repo-');
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });

    await writeFile(
      path.join(repoDir, 'kinloom.config.yaml'),
      `site:
  title: Alder Synthetic Archive
  familyName: Alder Family
  gedcomSourceName: ALDER_TEST
  canonicalUrl: https://archive.example.com
theme:
  accent: "#7A4612"
privacy:
  livingCutoffYears: 101
  referenceYear: 2026
`,
      'utf8'
    );

    await writeFile(
      path.join(repoDir, 'data', 'people.yaml'),
      `- id: p_clara
  slug: clara-alder
  full_name: Clara Alder
  given_name: Clara
  surname: Alder
  alt_names: []
  sex: F
  is_living: false
  lineage_group: pivot_ancestor
  birth_edtf: "1890-05-01"
  death_edtf: "1968-10-12"
- id: p_sidney
  slug: sidney-jones
  full_name: Sidney Jones
  given_name: Sidney
  surname: Jones
  alt_names: []
  sex: X
  is_living: true
  lineage_group: descendant
  birth_edtf: "1995-03-14"
`,
      'utf8'
    );

    const prepared = preparePublicWelcomeArchive(repoDir);
    expect(prepared.siteConfig.site.title).toBe('Alder Synthetic Archive');
    expect(prepared.livingNames).toContain('Sidney Jones');
    expect(prepared.livingNames).not.toContain('Clara Alder');

    const emptyDir = await makeTempDir('kinloom-wg-empty-');
    const fallback = preparePublicWelcomeArchive(emptyDir);
    expect(fallback.siteConfig.site.title).toBe('Alder Family Archive');
    expect(fallback.livingNames).toEqual([]);

    await writeFile(
      path.join(emptyDir, 'kinloom.config.yaml'),
      `site:\n  title: Custom Empty Archive\n  familyName: Alder Family\n  gedcomSourceName: CUSTOM\n`,
      'utf8'
    );
    expect(preparePublicWelcomeArchive(emptyDir).siteConfig.site.title).toBe('Custom Empty Archive');
  });

  it('serves invite-gate API endpoints, real magic-link confirmation HTML, and rejects missing dist/index.html', async () => {
    const repoDir = await makeTempDir('kinloom-wg-srv-');
    const distDir = path.join(repoDir, 'dist');
    const archive = preparePublicWelcomeArchive(repoDir);

    await expect(startWelcomeGuideLoopbackServer({ distDir, archive })).rejects.toThrow(
      /Built SPA index\.html not found/
    );

    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(
      path.join(distDir, 'index.html'),
      '<html><head></head><body><div id="root"></div></body></html>'
    );
    await writeFile(path.join(distDir, 'app.js'), 'console.log("ok");');
    await writeFile(path.join(distDir, 'data.bin'), Buffer.from([1, 2, 3]));

    const server = await startWelcomeGuideLoopbackServer({ distDir, archive });
    try {
      const authAnon = await fetch(`${server.origin}/api/auth/me`);
      expect(authAnon.status).toBe(200);
      expect(((await authAnon.json()) as { session: { authenticated: boolean } }).session.authenticated).toBe(
        false
      );

      const bundle401 = await fetch(`${server.origin}/api/bundle`);
      expect(bundle401.status).toBe(401);

      const inviteRes = await fetch(`${server.origin}/api/auth/invite/demo-family-pass/preview`);
      expect(inviteRes.status).toBe(200);
      expect(((await inviteRes.json()) as { status: string }).status).toBe('active');

      const magicRes = await fetch(`${server.origin}/api/auth/magic-link/request`, {
        method: 'POST',
        body: JSON.stringify({ email: 'relative@example.com' }),
      });
      expect(magicRes.status).toBe(200);
      expect(server.getMagicLinkRequestCount()).toBe(1);

      const magicAlias = await fetch(`${server.origin}/api/auth/magic-link`, {
        method: 'POST',
        body: JSON.stringify({ email: 'relative@example.com' }),
      });
      expect(magicAlias.status).toBe(200);
      expect(server.getMagicLinkRequestCount()).toBe(2);

      const verifyRes = await fetch(`${server.origin}/api/auth/magic-link/verify?token=demo-token`);
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.headers.get('content-type')).toContain('text/html');
      const verifyHtml = await verifyRes.text();
      expect(verifyHtml).toContain('Continue to Alder Family Archive');
      expect(verifyHtml).toContain('Select Continue below to finish signing in');

      for (const okPath of [
        '/api/bootstrap',
        '/api/site-config',
        '/api/auth/me',
        '/api/observability/config',
        '/api/open-finance/summary',
        '/app.js',
        '/data.bin',
        '/invite/demo-family-pass',
      ]) {
        const res = await fetch(`${server.origin}${okPath}`);
        expect(res.status, `Expected 200 for ${okPath}`).toBe(200);
      }

      const beaconRes = await fetch(`${server.origin}/api/observability/page-visits/beacon`, {
        method: 'POST',
        body: '{}',
      });
      expect(beaconRes.status).toBe(204);

      expect((await fetch(`${server.origin}/api/nonexistent`)).status).toBe(404);
      expect((await fetch(`${server.origin}/..%2Findex.html`)).status).toBe(200);
    } finally {
      await server.close();
    }
  });
});

describe('welcomeGuideCommand and CLI integration', () => {
  it('counts PDF pages accurately and handles missing Playwright cleanly', async () => {
    expect(countPdfPages(VALID_TWO_PAGE_PDF)).toBe(2);
    expect(countPdfPages(VALID_THREE_PAGE_PDF)).toBe(3);
    expect(countPdfPages(Buffer.from('not a pdf'))).toBe(0);
    expect(countPdfPages(Buffer.from('%PDF-1.4\n%%EOF\n'))).toBe(0);

    await expect(
      defaultWelcomeGuideBrowserFactory(async () => {
        throw new Error('missing');
      })
    ).rejects.toThrow(/requires optional `playwright-core`/);

    const fakeHandle = createFakeBrowser(await makeBlankPng(64, 64));
    const launched = await defaultWelcomeGuideBrowserFactory(async (name) => {
      if (name === 'playwright-core') {
        return { notChromium: true };
      }
      if (name === 'playwright') {
        return { chromium: { executablePath: () => '/nonexistent', launch: async () => fakeHandle } };
      }
      throw new Error('not found');
    });
    expect(launched).toBe(fakeHandle);

    await expect(
      defaultWelcomeGuideBrowserFactory(async () => ({ chromium: { launch: 'not-a-fn' } }))
    ).rejects.toThrow(/requires optional/);
  });

  it('runs welcome-guide end-to-end via CLI and fails closed on missing controls, wrong page count, console errors, and leaks', async () => {
    const repoDir = await makeTempDir('kinloom-wg-e2e-');
    const distDir = path.join(repoDir, 'dist');
    const outDir = path.join(repoDir, 'out');
    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html><head></head><body></body></html>');

    const rawPng = await makeBlankPng();

    // 1. CLI --help exits 0
    const helpLines: string[] = [];
    const helpExit = await runCli(['welcome-guide', '--help'], {
      cwd: repoDir,
      io: { stdout: (l) => helpLines.push(l), stderr: () => {} },
    });
    expect(helpExit).toBe(0);
    expect(helpLines.join('\n')).toContain('Usage: kinloom welcome-guide');
    expect(helpLines.join('\n')).toContain('--invite-url');
    expect(helpLines.join('\n')).toContain('--no-qr');

    // 2. CLI invalid --timeout-ms exits 2
    const errLines: string[] = [];
    const badArgExit = await runCli(['welcome-guide', '--timeout-ms', 'abc'], {
      cwd: repoDir,
      io: { stdout: () => {}, stderr: (l) => errLines.push(l) },
    });
    expect(badArgExit).toBe(2);

    // 3. Full happy path via runCli with --json and --keep-screenshots
    const jsonLines: string[] = [];
    const okStderr: string[] = [];
    const okExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        outDir,
        '--site-url',
        'https://archive.example.com',
        '--steward',
        'Alex Garcia',
        '--keep-screenshots',
        '--check',
        '--json',
      ],
      {
        cwd: repoDir,
        io: { stdout: (l) => jsonLines.push(l), stderr: (l) => okStderr.push(l) },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(okExit, `stdout=${jsonLines.join('\n')}\nstderr=${okStderr.join('\n')}`).toBe(0);
    const parsedReport = JSON.parse(jsonLines.join('\n')) as {
      ok: boolean;
      siteUrl: string | null;
      inviteUrlEmbedded: boolean;
      qrCodeEmbedded: boolean;
      stepsVerified: number;
      screensVerified: number;
      pdfPages: number;
      htmlPath: string;
      pdfPath: string;
    };
    expect(parsedReport.ok).toBe(true);
    expect(parsedReport.siteUrl).toBe('https://archive.example.com');
    expect(parsedReport.inviteUrlEmbedded).toBe(false);
    expect(parsedReport.qrCodeEmbedded).toBe(true);
    expect(parsedReport.stepsVerified).toBe(4);
    expect(parsedReport.screensVerified).toBe(5);
    expect(parsedReport.pdfPages).toBe(2);
    expect(fs.existsSync(parsedReport.htmlPath)).toBe(true);
    expect(fs.existsSync(parsedReport.pdfPath)).toBe(true);
    const siteHtml = await readFile(parsedReport.htmlPath, 'utf8');
    expect(siteHtml).toContain('href="https://archive.example.com"');
    expect(siteHtml).toContain(
      renderQrCodeSvg('https://archive.example.com', { darkColor: '#1C1B18', lightColor: '#FFFFFF' })
    );
    expect(fs.existsSync(path.join(outDir, 'screenshots', 'step-1-open-invite.png'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'screenshots', 'step-4b-email-confirm.png'))).toBe(true);

    // 4. Missing required button and console/page errors fail closed (exit 1)
    const failTextLines: string[] = [];
    const failExit = await runCli(
      ['welcome-guide', '--repo', repoDir, '--out', path.join(repoDir, 'out-fail')],
      {
        cwd: repoDir,
        io: { stdout: (l) => failTextLines.push(l), stderr: () => {} },
        welcomeGuideBrowserFactory: async () =>
          createFakeBrowser(rawPng, {
            countByQuery: { 'role:button:/^Send sign-in link$/i': 0 },
            consoleErrorOnUrl: /\/invite\//,
            pageErrorOnUrl: /\/magic-link\/verify/,
          }),
      }
    );
    expect(failExit).toBe(1);
    expect(failTextLines.join('\n')).toContain('Family Account Sign-Up Guide: FAIL');
    expect(failTextLines.join('\n')).toContain('Missing required UI control');
    expect(failTextLines.join('\n')).toContain('Console errors:');

    // 5. Missing bounding box, empty PDF, and wrong PDF page count fail closed
    const badPdfResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-badpdf'),
      browserFactory: async () =>
        createFakeBrowser(rawPng, {
          boxByQuery: { 'role:button:/^Continue to /i': null },
          pdfBuffer: Buffer.from('broken'),
        }),
    });
    expect(badPdfResult.ok).toBe(false);
    expect(badPdfResult.report.failedSteps.some((f) => f.reason.includes('bounding box'))).toBe(true);
    expect(badPdfResult.report.failedSteps.some((f) => f.stepId === 'pdf-output')).toBe(true);

    const wrongPageCountResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-3pages'),
      browserFactory: async () =>
        createFakeBrowser(rawPng, {
          pdfBuffer: VALID_THREE_PAGE_PDF,
        }),
    });
    expect(wrongPageCountResult.ok).toBe(false);
    expect(
      wrongPageCountResult.report.failedSteps.some((f) =>
        f.reason.includes('Expected 2 PDF pages, generated 3')
      )
    ).toBe(true);

    // 6. Living-person name leak blocks writing HTML/PDF
    const leakResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-leak'),
      steward: 'Sidney Jones',
      prepareArchive: (dir) => ({
        ...preparePublicWelcomeArchive(dir),
        livingNames: ['Sidney Jones'],
      }),
      browserFactory: async () => createFakeBrowser(rawPng),
    });
    expect(leakResult.ok).toBe(false);
    expect(leakResult.report.livingLeaks).toEqual(['Sidney Jones']);
    expect(leakResult.report.htmlPath).toBeNull();
    expect(formatWelcomeGuideSummary(leakResult.report)).toContain('Living-person leaks: Sidney Jones');

    // 7. Default examples/demo/dist fallback, indexed locator, optional callout skip, and non-Error throw handling
    const monoRepoDir = await makeTempDir('kinloom-wg-mono-');
    const demoDistDir = path.join(monoRepoDir, 'examples', 'demo', 'dist');
    fs.mkdirSync(demoDistDir, { recursive: true });
    await writeFile(path.join(demoDistDir, 'index.html'), '<html><head></head><body></body></html>');

    const fakePage = await (await createFakeBrowser(rawPng).newContext()).newPage();
    expect(resolveLocator(fakePage, { kind: 'css', selector: 'h1', index: 0 })).toBeDefined();

    const optionalSkipResult = await runWelcomeGuideCommand({
      repoDir: monoRepoDir,
      outDir: path.join(monoRepoDir, 'out-opt'),
      steps: [
        {
          stepNumber: 1,
          badgeLabel: 'Start',
          id: 'custom-step',
          title: 'Custom Step',
          summary: 'Verifies optional callout skip.',
          screens: [
            {
              id: 'screen-opt',
              caption: 'Optional skip',
              route: '/',
              viewport: { width: 840, height: 620, deviceScaleFactor: 2 },
              waitFor: { kind: 'css', selector: 'h1' },
              callouts: [
                {
                  number: 1,
                  label: 'Present heading',
                  detail: 'Visible target.',
                  locator: { kind: 'css', selector: 'h1' },
                },
                {
                  number: 2,
                  label: 'Optional missing',
                  detail: 'Skipped cleanly.',
                  locator: { kind: 'css', selector: '.missing' },
                  optional: true,
                },
              ],
            },
          ],
        },
      ],
      browserFactory: async () =>
        createFakeBrowser(rawPng, {
          countByQuery: { 'css:.missing:': 0 },
        }),
    });
    expect(optionalSkipResult.ok).toBe(true);

    const nonErrorStepResult = await runWelcomeGuideCommand({
      repoDir: monoRepoDir,
      outDir: path.join(monoRepoDir, 'out-nonerr'),
      steps: [
        {
          stepNumber: 1,
          badgeLabel: 'Start',
          id: 'failing-step',
          title: 'Failing Step',
          summary: 'Triggers string rejection.',
          screens: [
            {
              id: 'screen-fail',
              caption: 'Fail',
              route: '/',
              viewport: { width: 840, height: 620, deviceScaleFactor: 2 },
              waitFor: { kind: 'css', selector: 'h1', index: 0 },
              callouts: [
                {
                  number: 1,
                  label: 'Heading',
                  detail: 'Main heading',
                  locator: { kind: 'css', selector: 'h1', index: 0 },
                },
              ],
            },
          ],
        },
      ],
      browserFactory: async () => ({
        async newContext() {
          return {
            async newPage() {
              const p = await (await createFakeBrowser(rawPng).newContext()).newPage();
              return {
                ...p,
                async goto() {
                  throw 'string-rejection';
                },
              };
            },
            async close() {},
          };
        },
        async close() {},
      }),
    });
    expect(nonErrorStepResult.ok).toBe(false);
    expect(nonErrorStepResult.report.failedSteps[0]?.reason).toBe('string-rejection');

    // Missing dist dir throws clearly when resolving default dist path
    const missingDistRepo = await makeTempDir('kinloom-wg-nodist-');
    await expect(
      runWelcomeGuideCommand({
        repoDir: missingDistRepo,
        outDir: path.join(missingDistRepo, 'out'),
        browserFactory: async () => createFakeBrowser(rawPng),
      })
    ).rejects.toThrow(/Built SPA index\.html not found/);
  }, 45_000);

  it('supports --invite-url, --no-qr, and rejects invalid or oversized URLs cleanly', async () => {
    const repoDir = await makeTempDir('kinloom-wg-invite-');
    const distDir = path.join(repoDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html><head></head><body></body></html>');
    const rawPng = await makeBlankPng();

    // 1. --invite-url embeds clickable invite link + QR code for invite URL without leaking raw token into report
    const inviteUrl = 'https://archive.example.com/invite/family-reunion-pass';
    const inviteOutDir = path.join(repoDir, 'out-invite');
    const inviteJsonLines: string[] = [];
    const inviteExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        inviteOutDir,
        '--site-url',
        'https://archive.example.com',
        '--invite-url',
        inviteUrl,
        '--json',
      ],
      {
        cwd: repoDir,
        io: { stdout: (l) => inviteJsonLines.push(l), stderr: () => {} },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(inviteExit).toBe(0);
    const inviteReportRaw = inviteJsonLines.join('\n');
    expect(inviteReportRaw).not.toContain('family-reunion-pass');
    const inviteReport = JSON.parse(inviteReportRaw) as {
      ok: boolean;
      inviteUrlEmbedded: boolean;
      qrCodeEmbedded: boolean;
      pdfPages: number;
      htmlPath: string;
    };
    expect(inviteReport.ok).toBe(true);
    expect(inviteReport.inviteUrlEmbedded).toBe(true);
    expect(inviteReport.qrCodeEmbedded).toBe(true);
    expect(inviteReport.pdfPages).toBe(2);

    const inviteHtml = await readFile(inviteReport.htmlPath, 'utf8');
    expect(inviteHtml).toContain('Private invitation link:');
    expect(inviteHtml).toContain(`href="${inviteUrl}"`);
    expect(inviteHtml).toContain(renderQrCodeSvg(inviteUrl, { darkColor: '#1C1B18', lightColor: '#FFFFFF' }));

    // 2. --no-qr omits QR card while keeping clickable links
    const noQrOutDir = path.join(repoDir, 'out-noqr');
    const noQrJsonLines: string[] = [];
    const noQrExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        noQrOutDir,
        '--site-url',
        'https://archive.example.com',
        '--no-qr',
        '--json',
      ],
      {
        cwd: repoDir,
        io: { stdout: (l) => noQrJsonLines.push(l), stderr: () => {} },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(noQrExit).toBe(0);
    const noQrReport = JSON.parse(noQrJsonLines.join('\n')) as {
      ok: boolean;
      inviteUrlEmbedded: boolean;
      qrCodeEmbedded: boolean;
      htmlPath: string;
    };
    expect(noQrReport.ok).toBe(true);
    expect(noQrReport.inviteUrlEmbedded).toBe(false);
    expect(noQrReport.qrCodeEmbedded).toBe(false);
    const noQrHtml = await readFile(noQrReport.htmlPath, 'utf8');
    expect(noQrHtml).toContain('href="https://archive.example.com"');
    expect(noQrHtml).not.toContain('class="wg-qr-card"');
    expect(noQrHtml).not.toContain('<svg ');

    // 3. javascript: URL fails validation cleanly with exit 2 and writes no HTML
    const jsErrLines: string[] = [];
    const jsOutDir = path.join(repoDir, 'out-js');
    const jsExit = await runCli(
      [
        'welcome-guide',
        '--repo',
        repoDir,
        '--dist',
        distDir,
        '--out',
        jsOutDir,
        '--invite-url',
        'javascript:alert(1)',
      ],
      {
        cwd: repoDir,
        io: { stdout: () => {}, stderr: (l) => jsErrLines.push(l) },
        welcomeGuideBrowserFactory: async () => createFakeBrowser(rawPng),
      }
    );
    expect(jsExit).toBe(2);
    expect(jsErrLines.join('\n')).toContain('http:// or https://');
    expect(fs.existsSync(path.join(jsOutDir, 'family-welcome-guide.html'))).toBe(false);

    // 4. Over-limit URL (> QR_MAX_UTF8_BYTES) rejects cleanly via runWelcomeGuideCommand
    const overLimitUrl = `https://archive.example.com/invite/${'a'.repeat(QR_MAX_UTF8_BYTES)}`;
    await expect(
      runWelcomeGuideCommand({
        repoDir,
        distDir,
        outDir: path.join(repoDir, 'out-overlimit'),
        inviteUrl: overLimitUrl,
        browserFactory: async () => createFakeBrowser(rawPng),
      })
    ).rejects.toThrow(CliValidationError);

    // 5. Living-person name inside --invite-url is caught by privacy guard and blocks writing HTML/PDF
    const plainLeakResult = await runWelcomeGuideCommand({
      repoDir,
      distDir,
      outDir: path.join(repoDir, 'out-invite-plain-leak'),
      inviteUrl: 'https://archive.example.com/invite/Sidney-Jones',
      prepareArchive: (dir) => ({
        ...preparePublicWelcomeArchive(dir),
        livingNames: ['Sidney-Jones'],
      }),
      browserFactory: async () => createFakeBrowser(rawPng),
    });
    expect(plainLeakResult.ok).toBe(false);
    expect(plainLeakResult.report.livingLeaks).toEqual(['Sidney-Jones']);
    expect(plainLeakResult.report.htmlPath).toBeNull();
    expect(plainLeakResult.report.inviteUrlEmbedded).toBe(false);
    expect(plainLeakResult.report.qrCodeEmbedded).toBe(false);
  }, 45_000);
});
