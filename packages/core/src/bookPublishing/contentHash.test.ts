import { describe, expect, it } from 'vitest';
import { parseKinloomConfig } from '../schemas/config.js';
import type { ArchiveBundle } from '../schemas/index.js';
import { computeBookConfigHash, computeBookContentHash, computeCrc32 } from './contentHash.js';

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

  it('handles array-of-objects shape hints, custom prototypes, >64-key objects, control escapes, and surrogate pairs', async () => {
    const nullProtoPerson = Object.create(null) as Record<string, unknown>;
    nullProtoPerson['b'] = 2;
    nullProtoPerson['a'] = 1;

    const protoBase = { inherited_prop: 'ignored' };
    const customProtoA = Object.assign(Object.create(protoBase) as Record<string, unknown>, {
      b: 2,
      a: 1,
    });
    const customProtoB = Object.assign(Object.create(protoBase) as Record<string, unknown>, {
      b: 4,
      a: 3,
    });
    const customProtoMismatch = Object.assign(Object.create(protoBase) as Record<string, unknown>, {
      a: 5,
      c: 6,
    });

    const wideObject: Record<string, number> = {};
    for (let i = 0; i < 66; i += 1) {
      wideObject[`k_${String(i).padStart(2, '0')}`] = i;
    }

    const bundle = makeBundle({
      people: [
        { id: 'p1', label: 'A\nB\rC\tD\bE\fF\u0007G\u001bH' },
        { id: 'p2', label: 'Emoji 🌳 and BMP 中 and unpaired \uD800x \uD800 \uDC00' },
        { id: 'p3', extra: -42.5, zero: 0, big: 123_456_789, empty: {} },
        nullProtoPerson,
        customProtoA,
        customProtoB,
        customProtoMismatch,
        wideObject,
        Symbol('top-level-elem'),
        [1, 2, [3, 4]],
      ],
      events: [
        { id: 'e1', title: 'First' },
        { id: 'e2', title: 'Second' },
      ],
    });

    const hashDefault = await computeBookContentHash(bundle);
    const hashExplicitPublic = await computeBookContentHash(bundle, { edition: 'public' });
    const hashPrivate = await computeBookContentHash(bundle, { edition: 'private' });

    expect(hashDefault).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashDefault).toBe(hashExplicitPublic);
    expect(hashPrivate).not.toBe(hashDefault);
  });

  it('computes exact IEEE 802.3 CRC-32 across empty, short, aligned, and unaligned byte slices', () => {
    const referenceCrc32 = (bytes: Uint8Array): number => {
      let crc = 0xffffffff;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
          crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    };

    expect(computeCrc32(new Uint8Array(0))).toBe(0x00000000);
    expect(computeCrc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);

    const backing = new Uint8Array(96);
    for (let i = 0; i < backing.length; i += 1) {
      backing[i] = (i * 37 + 13) & 0xff;
    }

    // Exercise aligned (offset 0) and unaligned (offsets 1, 2, 3) slices with lengths >= 16 and varied tails
    for (const offset of [0, 1, 2, 3]) {
      for (const len of [16, 17, 23, 24, 31, 64, 77]) {
        const slice = backing.subarray(offset, offset + len);
        expect(computeCrc32(slice), `offset=${offset},len=${len}`).toBe(referenceCrc32(slice));
      }
    }
  });
});
