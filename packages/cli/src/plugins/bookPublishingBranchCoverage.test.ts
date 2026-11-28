import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXIT_ERROR, EXIT_OK } from '../errors.js';
import type { KinloomCliPluginContext } from '../pluginTypes.js';
import { createBookPublishingCliPlugin } from './bookPublishing.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-book-cli-'));
  tempDirs.push(dir);
  return dir;
}

function makeCtx(cwd: string): { ctx: KinloomCliPluginContext; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    ctx: {
      cwd,
      io: {
        stdout: (msg: string) => out.push(msg),
        stderr: (msg: string) => err.push(msg),
      },
    } as unknown as KinloomCliPluginContext,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('createBookPublishingCliPlugin behavioral branch coverage', () => {
  it('returns empty commands when disabled, prints help, and rejects unknown subcommands', async () => {
    const disabled = createBookPublishingCliPlugin({ enabled: false });
    expect(disabled.commands).toEqual([]);

    const plugin = createBookPublishingCliPlugin();
    const cmd = plugin.commands?.[0];
    expect(cmd).toBeDefined();

    const { ctx, out } = makeCtx(process.cwd());
    expect(await cmd?.run([], ctx)).toBe(EXIT_OK);
    expect(out[0]).toContain('Usage: kinloom book');

    expect(await cmd?.run(['--help'], ctx)).toBe(EXIT_OK);
    await expect(cmd?.run(['unknown'], ctx)).rejects.toThrow(/Unknown 'book' subcommand/);
  });

  it('validates quote, status, and submit error paths including provider credentials and production confirmation', async () => {
    const dir = makeTempDir();
    const plugin = createBookPublishingCliPlugin({ env: {} });
    const cmd = (plugin.commands ?? [])[0]!;
    const { ctx, out } = makeCtx(dir);

    // quote validation errors
    await expect(cmd.run(['quote'], ctx)).rejects.toThrow(/Missing required --pages/);
    await expect(cmd.run(['quote', '--pages', '40'], ctx)).rejects.toThrow(/Missing required --postal/);
    await expect(
      cmd.run(['quote', '--pages', '40', '--postal', '49426', '--provider', 'bogus'], ctx)
    ).rejects.toThrow(/Invalid --provider/);
    await expect(
      cmd.run(['quote', '--pages', '40', '--postal', '49426', '--provider', 'lulu'], ctx)
    ).rejects.toThrow(/KINLOOM_LULU_CLIENT_ID/);

    // quote success (text + json)
    expect(await cmd.run(['quote', '--pages', '40', '--postal', '49426'], ctx)).toBe(EXIT_OK);
    expect(out.at(-1)).toContain('Total:');
    expect(await cmd.run(['quote', '--pages', '40', '--postal', '49426', '--json'], ctx)).toBe(EXIT_OK);

    // status validation + injected provider success (text + json)
    await expect(cmd.run(['status'], ctx)).rejects.toThrow(/Missing required --job-id/);
    const statusPlugin = createBookPublishingCliPlugin({
      publisherProvider: {
        id: 'mock',
        displayName: 'Mock',
        getPrintJobStatus: vi.fn().mockResolvedValue({
          providerId: 'mock',
          jobId: 'job-99',
          externalId: 'ext-1',
          title: 'Test',
          status: 'shipped',
          trackingUrls: [],
          sandbox: true,
          quantity: 1,
          updatedAt: '2026-11-28T00:00:00Z',
        }),
      } as never,
    });
    expect(await (statusPlugin.commands ?? [])[0]!.run(['status', '--job-id', 'job-99'], ctx)).toBe(EXIT_OK);
    expect(await (statusPlugin.commands ?? [])[0]!.run(['status', '--job-id', 'job-99', '--json'], ctx)).toBe(
      EXIT_OK
    );

    // build option validation
    await expect(cmd.run(['build', '--trim', 'bad-trim'], ctx)).rejects.toThrow(/Invalid --trim/);
    await expect(cmd.run(['build', '--binding', 'bad-binding'], ctx)).rejects.toThrow(/Invalid --binding/);
    await expect(cmd.run(['build', '--paper', 'bad-paper'], ctx)).rejects.toThrow(/Invalid --paper/);
    await expect(cmd.run(['build', '--edition', 'bad-edition'], ctx)).rejects.toThrow(/Invalid --edition/);

    // submit validation: missing address-file, corrupt PDF, production without --confirm-production, failed preflight
    await expect(cmd.run(['submit'], ctx)).rejects.toThrow(/Missing required --address-file/);

    const distDir = path.join(dir, 'dist-book');
    fs.mkdirSync(distDir, { recursive: true });
    const addrPath = path.join(dir, 'shipping.json');
    fs.writeFileSync(
      addrPath,
      JSON.stringify({
        name: 'Ada',
        street1: '1 Main',
        city: 'Hudsonville',
        stateCode: 'MI',
        countryCode: 'US',
        postalCode: '49426',
        phoneNumber: '+15555550100',
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(distDir, 'prepress-report.json'),
      JSON.stringify({
        title: 'Test Book',
        edition: 'public',
        spec: {
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: 24,
        },
        counts: { finalPageCount: 24, excludedLivingPeople: 0 },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(distDir, 'interior.pdf'), 'not-a-pdf');
    fs.writeFileSync(path.join(distDir, 'cover.pdf'), 'not-a-pdf');

    await expect(cmd.run(['submit', '--dir', distDir, '--address-file', addrPath], ctx)).rejects.toThrow(
      /failed PDF integrity inspection/
    );

    const minimalPdf = '%PDF-1.4\n/Type /Page\n%%EOF\n';
    fs.writeFileSync(path.join(distDir, 'interior.pdf'), minimalPdf);
    fs.writeFileSync(path.join(distDir, 'cover.pdf'), minimalPdf);

    await expect(
      cmd.run(['submit', '--dir', distDir, '--address-file', addrPath, '--production'], ctx)
    ).rejects.toThrow(/--confirm-production/);

    // Dry-run text + json
    expect(await cmd.run(['submit', '--dir', distDir, '--address-file', addrPath, '--dry-run'], ctx)).toBe(
      EXIT_OK
    );
    expect(
      await cmd.run(['submit', '--dir', distDir, '--address-file', addrPath, '--dry-run', '--json'], ctx)
    ).toBe(EXIT_OK);

    // Failed publisher validation returns EXIT_ERROR
    const failingProviderPlugin = createBookPublishingCliPlugin({
      publisherProvider: {
        id: 'mock',
        displayName: 'Mock',
        getCoverDimensions: vi.fn(),
        estimateCost: vi.fn().mockResolvedValue({
          providerId: 'mock',
          providerSku: 'SKU',
          currency: 'USD',
          manufacturingCostCents: 1000,
          shippingCostCents: 500,
          fulfillmentFeeCents: 0,
          taxCents: 0,
          totalCostCents: 1500,
          sandbox: true,
        }),
        validateInteriorAndCover: vi.fn().mockResolvedValue({
          interior: { ok: false, errors: ['bad'] },
          cover: { ok: true, errors: [] },
        }),
        createPrintJob: vi.fn(),
        getPrintJobStatus: vi.fn(),
      } as never,
    });
    const { ctx: errCtx, err } = makeCtx(dir);
    expect(
      await (failingProviderPlugin.commands ?? [])[0]!.run(
        ['submit', '--dir', distDir, '--address-file', addrPath],
        errCtx
      )
    ).toBe(EXIT_ERROR);
    expect(err.at(-1)).toContain('Publisher preflight validation failed');
  });
});
