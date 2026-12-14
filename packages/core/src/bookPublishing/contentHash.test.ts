import { describe, expect, it } from 'vitest';
import { parseKinloomConfig } from '../schemas/config.js';
import type { ArchiveBundle } from '../schemas/index.js';
import { computeBookConfigHash, computeBookContentHash } from './contentHash.js';

function makeBundle(overrides: Record<string, unknown> = {}): ArchiveBundle {
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-14T00:00:00Z',
    site: { title: 'Alder Family Archive', familyName: 'Alder', mode: 'public' },
    people: {},
    events: {},
    places: {},
    sources: {},
    media: {},
    narratives: {},
    kinship: {
      parentsByPerson: {},
      childrenByPerson: {},
      spousesByPerson: {},
    },
    ...overrides,
  } as unknown as ArchiveBundle;
}

describe('computeBookConfigHash and computeBookContentHash', () => {
  it('computes deterministic config hashes and changes when config or referenceYear changes', async () => {
    const emptyHash = await computeBookConfigHash();
    expect(emptyHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    const config = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
    });
    const h2026 = await computeBookConfigHash({ siteConfig: config });
    const h2027 = await computeBookConfigHash({ siteConfig: config, referenceYear: 2027 });
    expect(h2026).not.toBe(emptyHash);
    expect(h2026).not.toBe(h2027);
  });

  it('handles escaped strings, non-ASCII UTF-8, arrays, primitives, non-finite numbers, skipped values, and >64KB buffer growth', async () => {
    const largeNotes = 'A'.repeat(70_000);
    const bundleA = makeBundle({
      people: {
        z_person: {
          id: 'z_person',
          name: 'Zhang Wei "quoted" \\ slash — café',
          flags: [true, false, null, undefined, 42, Number.NaN, Number.POSITIVE_INFINITY],
          ignoredFn: () => 'skip',
          ignoredSym: Symbol('skip'),
          ignoredUndef: undefined,
          notes: largeNotes,
        },
        a_person: {
          id: 'a_person',
          name: 'Sidney Jones',
        },
      },
    });
    const bundleB = makeBundle({
      people: {
        a_person: {
          name: 'Sidney Jones',
          id: 'a_person',
        },
        z_person: {
          notes: largeNotes,
          flags: [true, false, null, undefined, 42, Number.NaN, Number.POSITIVE_INFINITY],
          name: 'Zhang Wei "quoted" \\ slash — café',
          id: 'z_person',
        },
      },
    });

    const hashA = await computeBookContentHash(bundleA, {
      edition: 'private',
      title: 'Alder Chronicle',
      subtitle: '1850–1950',
      dedication: 'For future readers',
    });
    const hashB = await computeBookContentHash(bundleB, {
      edition: 'private',
      title: 'Alder Chronicle',
      subtitle: '1850–1950',
      dedication: 'For future readers',
    });

    expect(hashA).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashA).toBe(hashB);
  });
});
