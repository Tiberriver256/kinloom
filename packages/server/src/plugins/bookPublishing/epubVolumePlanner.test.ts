import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import {
  BOOK_IR_SCHEMA_VERSION,
  BOOK_TYPST_ENGINE_VERSION,
  type BookIntermediateRepresentation,
  type BookIrChapter,
  type BookIrPersonDossier,
  type BookIrVolume,
  EPUB_DEFAULT_MAX_BYTES,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildEpubBundleZip,
  buildFallbackEpubCoverPng,
  sha256HexSync,
  validateEpubPackage,
  validateEpubPackageAsync,
} from './epubFromIr.js';
import {
  buildCrossVolumeTargetMap,
  emitMultiVolumeEpubSet,
  emitMultiVolumeEpubSetAsync,
  planEpubVolumes,
  sliceBookIrForEpubVolume,
} from './epubVolumePlanner.js';

interface ParsedZipEntry {
  readonly name: string;
  readonly method: number;
  readonly data: Uint8Array;
}

function readZipEntries(zipBytes: Uint8Array): Map<string, ParsedZipEntry> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, ParsedZipEntry>();
  let offset = 0;

  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const raw = zipBytes.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? new Uint8Array(zlib.inflateRawSync(raw)) : raw;
    entries.set(name, { name, method, data });
    offset = dataStart + compressedSize;
  }

  return entries;
}

function makeFakeJpeg(seed: number, sizeBytes = 256): Uint8Array {
  const out = new Uint8Array(Math.max(16, sizeBytes));
  out[0] = 0xff;
  out[1] = 0xd8;
  out[2] = 0xff;
  out[3] = 0xe0;
  for (let i = 4; i < out.length - 2; i += 1) {
    out[i] = (seed * 31 + i * 17) & 0xff;
  }
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function makeDossier(opts: {
  readonly id: string;
  readonly name: string;
  readonly birthYear: number;
  readonly deathYear: number;
  readonly registerNumber?: string;
  readonly dossierNumber?: number;
  readonly portraitFile?: string;
  readonly exhibitFiles?: readonly string[];
  readonly spouseId?: string;
  readonly spouseName?: string;
  readonly spouseRegisterNumber?: string;
  readonly isInlinePartner?: boolean;
  readonly partnerOfPersonId?: string;
  readonly childLinks?: readonly {
    readonly id: string;
    readonly name: string;
    readonly registerNumber?: string;
  }[];
  readonly citationIndices?: readonly number[];
  readonly placeId?: string;
  readonly placeName?: string;
}): BookIrPersonDossier {
  const cites = opts.citationIndices ?? [];
  return {
    id: opts.id,
    dossierNumber: opts.dossierNumber,
    registerNumber: opts.registerNumber,
    isInlinePartner: opts.isInlinePartner,
    partnerOfPersonId: opts.partnerOfPersonId,
    displayName: opts.name,
    sortName: opts.name,
    lifespan: `${opts.birthYear}–${opts.deathYear}`,
    birthYear: opts.birthYear,
    deathYear: opts.deathYear,
    vitalPlaceIds: opts.placeId ? [opts.placeId] : [],
    parentNames: [],
    spouseNames: opts.spouseName ? [opts.spouseName] : [],
    childNames: (opts.childLinks ?? []).map((c) => c.name),
    kinship: {
      parents: [],
      spouses:
        opts.spouseId && opts.spouseName
          ? [
              {
                personId: opts.spouseId,
                displayName: opts.spouseName,
                inScope: true,
                registerNumber: opts.spouseRegisterNumber,
              },
            ]
          : [],
      children: (opts.childLinks ?? []).map((c) => ({
        personId: c.id,
        displayName: c.name,
        inScope: true,
        registerNumber: c.registerNumber,
      })),
    },
    portraitFile: opts.portraitFile,
    biographyParagraphs: [`Biographical sketch of ${opts.name} in the synthetic Alder archive.`],
    narrativeBlocks: [
      {
        kind: 'paragraph',
        plainText: `Biographical sketch of ${opts.name}.`,
        runs: [
          { kind: 'text', text: `Biographical sketch of ${opts.name}.` },
          ...(cites.length > 0 ? [{ kind: 'cite' as const, citationIndices: cites }] : []),
        ],
        dropCap: true,
        mentionedPlaceIds: opts.placeId ? [opts.placeId] : [],
      },
    ],
    inlineExhibits: (opts.exhibitFiles ?? []).map((file, idx) => ({
      figNum: idx + 1,
      mediaId: `${opts.id}-ex-${idx + 1}`,
      file,
      placement: 'continuation' as const,
      afterBlockIndex: 0,
      layout: 'landscape-card' as const,
      aspectRatio: 1.5,
      footnoteNums: cites.slice(0, 1),
      provenanceLine: 'Synthetic Alder Archive',
      caption: `Archival document ${idx + 1} for ${opts.name}`,
    })),
    events: [
      {
        id: `ev-${opts.id}`,
        kind: 'residence',
        dateLabel: String(opts.birthYear + 25),
        sortYear: opts.birthYear + 25,
        titleLabel: `Recorded in ${opts.placeName ?? 'Springfield'}`,
        placeLabel: opts.placeName ?? 'Springfield',
        placeIds: opts.placeId ? [opts.placeId] : [],
        citationIndices: cites,
      },
    ],
    media: [],
    citationIndices: cites,
    estimatedLines: 30,
  };
}

function makeBookIr(
  volumesSpec: readonly { readonly volumeNumber: number; readonly chapters: readonly BookIrChapter[] }[]
): BookIntermediateRepresentation {
  const allPeople = volumesSpec.flatMap((v) => v.chapters.flatMap((c) => c.people));
  const volumes: BookIrVolume[] = volumesSpec.map((vs) => {
    const people = vs.chapters.flatMap((c) => c.people);
    const years = people
      .flatMap((p) => [p.birthYear, p.deathYear])
      .filter((y): y is number => typeof y === 'number');
    const yearSpan = years.length > 0 ? `${Math.min(...years)}–${Math.max(...years)}` : '';
    return {
      volumeNumber: vs.volumeNumber,
      totalVolumes: volumesSpec.length,
      volumeTitle: `The Alder Family Archive — Volume ${vs.volumeNumber}`,
      yearSpan,
      personRangeLabel: `${people[0]?.displayName ?? 'Empty'} – ${people.at(-1)?.displayName ?? 'Empty'}`,
      chapters: vs.chapters,
      photoPlates: [],
      estimatedPages: Math.max(10, people.length * 4),
      personCount: people.length,
    };
  });

  const allPlaceIds = new Set<string>();
  const allCites = new Set<number>();
  for (const p of allPeople) {
    for (const pid of p.vitalPlaceIds ?? []) allPlaceIds.add(pid);
    for (const c of p.citationIndices) allCites.add(c);
  }

  return {
    schemaVersion: BOOK_IR_SCHEMA_VERSION,
    engineVersion: BOOK_TYPST_ENGINE_VERSION,
    contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    title: 'The Alder Family Archive',
    subtitle: 'Synthetic multi-volume genealogy fixture',
    familyName: 'Alder Family',
    edition: 'public',
    generatedAt: '2026-12-20T00:00:00Z',
    privacyNotice: 'Synthetic public-domain test fixture. Living individuals are excluded.',
    stats: {
      includedPeople: allPeople.length,
      excludedLivingPeople: 0,
      includedEvents: allPeople.length,
      includedPlaces: allPlaceIds.size,
      includedSources: allCites.size,
      includedMedia: 0,
      excludedLivingMedia: 0,
    },
    volumes,
    gazetteer: [...allPlaceIds].map((pid) => ({
      id: pid,
      name: `Town ${pid}`,
      fullName: `Town ${pid}, Synthetic County`,
      linkedPeopleCount: allPeople.filter((p) => (p.vitalPlaceIds ?? []).includes(pid)).length,
      linkedPersonIds: allPeople.filter((p) => (p.vitalPlaceIds ?? []).includes(pid)).map((p) => p.id),
      thumbnailFile: `/media/place-${pid}.jpg`,
    })),
    endnotes: [...allCites]
      .sort((a, b) => a - b)
      .map((index) => ({
        index,
        sourceId: `src-${index}`,
        title: `Synthetic Census Record ${index}`,
        formattedText: `Synthetic Census Record ${index}, National Archives.`,
      })),
    indexEntries: allPeople.map((p) => ({
      term: p.displayName,
      category: 'person' as const,
      letter: p.displayName[0]?.toUpperCase() ?? 'A',
      sortKey: p.displayName.toLowerCase(),
      principalPersonId: p.id,
      mentioningPersonIds: allPeople
        .filter((other) => other.kinship?.children.some((c) => c.personId === p.id))
        .map((other) => other.id),
    })),
  };
}

describe('epubVolumePlanner: byte-budgeted multi-volume EPUB planning & emission', () => {
  it('computes RFC 6234 SHA-256 hex digests matching node:crypto exactly', () => {
    for (const sample of ['', 'kinloom', 'a'.repeat(55), 'b'.repeat(64), 'c'.repeat(1000)]) {
      const bytes = new TextEncoder().encode(sample);
      const expected = createHash('sha256').update(bytes).digest('hex');
      expect(sha256HexSync(bytes)).toBe(expected);
    }
  });

  it('keeps an entire archive in 1 single EPUB volume when total bytes fit <= maxBytes', () => {
    const p1 = makeDossier({
      id: 'p1',
      name: 'Sidney Jones',
      birthYear: 1850,
      deathYear: 1920,
      portraitFile: '/media/p1.jpg',
      citationIndices: [1],
      placeId: 'pl-1',
    });
    const p2 = makeDossier({
      id: 'p2',
      name: 'Zhang Wei',
      birthYear: 1880,
      deathYear: 1955,
      portraitFile: '/media/p2.jpg',
      citationIndices: [2],
      placeId: 'pl-2',
    });
    const ir = makeBookIr([
      {
        volumeNumber: 1,
        chapters: [{ id: 'ch-1', number: 1, title: 'Generation I', people: [p1, p2] }],
      },
    ]);

    const plan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/media/p1.jpg': 400_000,
        '/media/p2.jpg': 450_000,
        '/media/place-pl-1.jpg': 120_000,
        '/media/place-pl-2.jpg': 120_000,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });

    expect(plan.totalVolumes).toBe(1);
    expect(plan.volumes).toHaveLength(1);
    expect(plan.alignedWithPdfVolumes).toBe(true);
    expect(plan.personVolumeMap).toEqual({ p1: 1, p2: 1 });
    expect(plan.warnings).toHaveLength(0);
    expect(plan.volumes[0]?.estimatedBytes).toBeLessThan(EPUB_DEFAULT_MAX_BYTES);
  });

  it('aligns 1:1 with existing PDF volume boundaries whenever each PDF volume fits <= maxBytes', () => {
    const p1 = makeDossier({
      id: 'p1',
      name: 'Alder One',
      birthYear: 1800,
      deathYear: 1870,
      portraitFile: '/media/v1.jpg',
      placeId: 'pl-1',
    });
    const p2 = makeDossier({
      id: 'p2',
      name: 'Alder Two',
      birthYear: 1840,
      deathYear: 1910,
      portraitFile: '/media/v2.jpg',
      placeId: 'pl-2',
    });
    const p3 = makeDossier({
      id: 'p3',
      name: 'Alder Three',
      birthYear: 1880,
      deathYear: 1950,
      portraitFile: '/media/v3.jpg',
      placeId: 'pl-3',
    });

    const ir = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Vol 1', people: [p1] }] },
      { volumeNumber: 2, chapters: [{ id: 'ch-2', number: 2, title: 'Vol 2', people: [p2] }] },
      { volumeNumber: 3, chapters: [{ id: 'ch-3', number: 3, title: 'Vol 3', people: [p3] }] },
    ]);

    // Total is ~60 MiB (> 45 MiB), while each PDF volume is ~20 MiB (<= 45 MiB).
    const plan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/media/v1.jpg': 20 * 1024 * 1024,
        '/media/v2.jpg': 20 * 1024 * 1024,
        '/media/v3.jpg': 20 * 1024 * 1024,
        '/media/place-pl-1.jpg': 50_000,
        '/media/place-pl-2.jpg': 50_000,
        '/media/place-pl-3.jpg': 50_000,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });

    expect(plan.totalVolumes).toBe(3);
    expect(plan.alignedWithPdfVolumes).toBe(true);
    expect(plan.personVolumeMap).toEqual({ p1: 1, p2: 2, p3: 3 });
    expect(plan.volumes.map((v) => v.sourcePdfVolumeNumber)).toEqual([1, 2, 3]);
    for (const vol of plan.volumes) {
      expect(vol.estimatedBytes).toBeLessThanOrEqual(EPUB_DEFAULT_MAX_BYTES);
    }
  });

  it('subdivides an oversized PDF volume cleanly while keeping spouse pairs together', () => {
    const people: BookIrPersonDossier[] = [
      makeDossier({
        id: 'p1',
        name: 'Alice Alder',
        birthYear: 1820,
        deathYear: 1890,
        portraitFile: '/media/p1.jpg',
      }),
      makeDossier({
        id: 'p2',
        name: 'Bernard Alder',
        birthYear: 1822,
        deathYear: 1895,
        portraitFile: '/media/p2.jpg',
      }),
      // Spouse pair right at the midpoint where a naive byte cut would split them!
      makeDossier({
        id: 'p3',
        name: 'Clara Alder',
        birthYear: 1845,
        deathYear: 1915,
        portraitFile: '/media/p3.jpg',
        spouseId: 'p4',
        spouseName: 'David Alder',
      }),
      makeDossier({
        id: 'p4',
        name: 'David Alder',
        birthYear: 1844,
        deathYear: 1918,
        portraitFile: '/media/p4.jpg',
        spouseId: 'p3',
        spouseName: 'Clara Alder',
        isInlinePartner: true,
        partnerOfPersonId: 'p3',
      }),
      makeDossier({
        id: 'p5',
        name: 'Eleanor Alder',
        birthYear: 1870,
        deathYear: 1945,
        portraitFile: '/media/p5.jpg',
      }),
      makeDossier({
        id: 'p6',
        name: 'Frank Alder',
        birthYear: 1874,
        deathYear: 1950,
        portraitFile: '/media/p6.jpg',
      }),
    ];

    const ir = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Large Single Chapter', people }] },
    ]);

    const mediaBytesByFile: Record<string, number> = {
      '/media/p1.jpg': 12 * 1024 * 1024,
      '/media/p2.jpg': 12 * 1024 * 1024,
      '/media/p3.jpg': 10 * 1024 * 1024,
      '/media/p4.jpg': 10 * 1024 * 1024,
      '/media/p5.jpg': 12 * 1024 * 1024,
      '/media/p6.jpg': 12 * 1024 * 1024,
    };

    const plan = planEpubVolumes(ir, {
      mediaBytesByFile,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });

    expect(plan.totalVolumes).toBeGreaterThanOrEqual(2);
    expect(plan.alignedWithPdfVolumes).toBe(false);
    // Spouse pair p3 & p4 MUST stay together in the exact same EPUB volume!
    expect(plan.personVolumeMap['p3']).toBeDefined();
    expect(plan.personVolumeMap['p3']).toBe(plan.personVolumeMap['p4']);
    for (const vol of plan.volumes) {
      expect(vol.estimatedBytes).toBeLessThanOrEqual(EPUB_DEFAULT_MAX_BYTES);
    }

    // Deterministic output check
    const planSecondRun = planEpubVolumes(ir, { mediaBytesByFile, maxBytes: EPUB_DEFAULT_MAX_BYTES });
    expect(planSecondRun).toEqual(plan);
  });

  it('deduplicates shared raster images per volume using SHA-256 content hash (not just path string)', () => {
    const sharedHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const p1 = makeDossier({
      id: 'p1',
      name: 'Sidney Jones',
      birthYear: 1850,
      deathYear: 1920,
      portraitFile: '/media/copy-a.jpg',
    });
    const p2 = makeDossier({
      id: 'p2',
      name: 'Alex Garcia',
      birthYear: 1860,
      deathYear: 1930,
      portraitFile: '/media/copy-b.jpg',
    });
    const ir = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Shared Scan', people: [p1, p2] }] },
    ]);

    // Each path points to a 30 MiB image, which would total 60 MiB (> 45 MiB) without SHA-256 dedupe!
    const plan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/media/copy-a.jpg': { bytes: 30 * 1024 * 1024, sha256: sharedHash },
        '/media/copy-b.jpg': { bytes: 30 * 1024 * 1024, sha256: sharedHash },
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });

    expect(plan.totalVolumes).toBe(1);
    expect(plan.volumes[0]?.uniqueMediaCount).toBe(1);
    expect(plan.volumes[0]?.estimatedMediaBytes).toBe(30 * 1024 * 1024);
  });

  it('handles a single huge-scan dossier exceeding maxBytes cleanly without infinite looping', () => {
    const pHuge = makeDossier({
      id: 'p-huge',
      name: 'Oversized Scan Subject',
      birthYear: 1850,
      deathYear: 1920,
      portraitFile: '/media/huge.jpg',
    });
    const pNormal = makeDossier({
      id: 'p-normal',
      name: 'Normal Subject',
      birthYear: 1875,
      deathYear: 1945,
      portraitFile: '/media/normal.jpg',
    });
    const ir = makeBookIr([
      {
        volumeNumber: 1,
        chapters: [{ id: 'ch-1', number: 1, title: 'Edge Case', people: [pHuge, pNormal] }],
      },
    ]);

    const plan = planEpubVolumes(ir, {
      mediaBytesByFile: {
        '/media/huge.jpg': 60 * 1024 * 1024,
        '/media/normal.jpg': 500_000,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });

    expect(plan.totalVolumes).toBe(2);
    expect(plan.volumes[0]?.personIds).toEqual(['p-huge']);
    expect(plan.volumes[1]?.personIds).toEqual(['p-normal']);
    expect(plan.warnings.some((w) => w.includes('exceeding maxBytes'))).toBe(true);
  });

  it('slices IR, rewrites cross-volume links, emits valid multi-volume EPUBs + STORE-mode zip box set', async () => {
    const p1 = makeDossier({
      id: 'p-parent',
      name: 'Sidney Jones',
      birthYear: 1850,
      deathYear: 1920,
      registerNumber: '1',
      dossierNumber: 1,
      portraitFile: '/media/parent.jpg',
      childLinks: [
        { id: 'p-child-reg', name: 'Clara Jones', registerNumber: '42' },
        { id: 'p-child-plain', name: 'Zhang Wei' },
      ],
      citationIndices: [10],
      placeId: 'pl-east',
      placeName: 'Eastbrook',
    });
    const p2 = makeDossier({
      id: 'p-child-reg',
      name: 'Clara Jones',
      birthYear: 1882,
      deathYear: 1960,
      registerNumber: '42',
      dossierNumber: 2,
      portraitFile: '/media/child1.jpg',
      citationIndices: [20],
      placeId: 'pl-west',
      placeName: 'Westfield',
    });
    const p3 = makeDossier({
      id: 'p-child-plain',
      name: 'Zhang Wei',
      birthYear: 1885,
      deathYear: 1962,
      dossierNumber: 3,
      portraitFile: '/media/child2.jpg',
      citationIndices: [20],
      placeId: 'pl-west',
      placeName: 'Westfield',
    });

    const ir = makeBookIr([
      {
        volumeNumber: 1,
        chapters: [
          { id: 'ch-1', number: 1, title: 'Generation I', people: [p1] },
          { id: 'ch-2', number: 2, title: 'Generation II', people: [p2, p3] },
        ],
      },
    ]);

    const jpegParent = makeFakeJpeg(1, 2000);
    const jpegChild1 = makeFakeJpeg(2, 2000);
    const jpegChild2 = makeFakeJpeg(3, 2000);
    const jpegEast = makeFakeJpeg(4, 1000);
    const jpegWest = makeFakeJpeg(5, 1000);
    const mediaMap: Record<string, Uint8Array> = {
      '/media/parent.jpg': jpegParent,
      '/media/child1.jpg': jpegChild1,
      '/media/child2.jpg': jpegChild2,
      '/media/place-pl-east.jpg': jpegEast,
      '/media/place-pl-west.jpg': jpegWest,
    };

    // Force a clean 2-volume split at the chapter boundary using synthetic byte measurements
    const syntheticSizes: Record<string, number> = {
      '/media/parent.jpg': 30 * 1024 * 1024,
      '/media/child1.jpg': 15 * 1024 * 1024,
      '/media/child2.jpg': 15 * 1024 * 1024,
      '/media/place-pl-east.jpg': 100_000,
      '/media/place-pl-west.jpg': 100_000,
    };

    const setSync = emitMultiVolumeEpubSet(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset: (file) => {
        const bytes = mediaMap[file];
        return bytes ? { bytes, mediaType: 'image/jpeg' } : null;
      },
      coverImageForVolume: () => ({
        bytes: buildFallbackEpubCoverPng(100, 160),
        mediaType: 'image/png',
      }),
    });

    expect(setSync.plan.totalVolumes).toBe(2);
    expect(setSync.volumes).toHaveLength(2);
    expect(setSync.bundleZip).toBeDefined();

    // Verify slicing directly: endnotes and gazetteer are strictly scoped per volume
    const vol1Ir = sliceBookIrForEpubVolume(ir, setSync.plan, 1);
    const vol2Ir = sliceBookIrForEpubVolume(ir, setSync.plan, 2);
    expect(vol1Ir.endnotes.map((n) => n.sourceId)).toEqual(['src-10']);
    expect(vol1Ir.endnotes[0]?.index).toBe(1);
    expect(vol2Ir.endnotes.map((n) => n.sourceId)).toEqual(['src-20']);
    expect(vol2Ir.endnotes[0]?.index).toBe(1);
    expect(vol1Ir.gazetteer.map((g) => g.id)).toEqual(['pl-east']);
    expect(vol2Ir.gazetteer.map((g) => g.id)).toEqual(['pl-west']);

    const crossMapV1 = buildCrossVolumeTargetMap(ir, setSync.plan, 1);
    expect(crossMapV1.get('p-child-reg')).toMatchObject({
      volumeNumber: 2,
      totalVolumes: 2,
      registerNumber: '42',
    });
    expect(crossMapV1.get('p-child-plain')).toMatchObject({ volumeNumber: 2, totalVolumes: 2 });

    // Validate BOTH volumes with validateEpubPackage (0 broken links, 0 WebP, valid toc.ncx + nav.xhtml!)
    for (let i = 0; i < setSync.volumes.length; i += 1) {
      const volEpub = setSync.volumes[i]!;
      expect(volEpub.volumeNumber).toBe(i + 1);
      expect(volEpub.totalVolumes).toBe(2);
      expect(volEpub.filename).toBe(`alder-family-vol-0${i + 1}.epub`);

      const validation = validateEpubPackage(volEpub.bytes, { maxBytes: EPUB_DEFAULT_MAX_BYTES });
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
      expect(validation.brokenLinks).toEqual([]);
      expect(validation.webpEntries).toEqual([]);
      expect(validation.hasTocNcx).toBe(true);
      expect(validation.hasNavXhtml).toBe(true);
      expect(validation.checkedInternalLinks).toBeGreaterThan(5);
    }

    // Inspect Volume 1 OPF & chapter XHTML for series metadata, Arabic title, and cross-volume text citations!
    const v1Entries = readZipEntries(setSync.volumes[0]!.bytes);
    const v1Opf = new TextDecoder().decode(v1Entries.get('OEBPS/content.opf')?.data);
    expect(v1Opf).toContain('<dc:title>The Alder Family Archive — Volume 1 of 2</dc:title>');
    expect(v1Opf).toContain(
      '<meta property="belongs-to-collection" id="collection-1">The Alder Family Archive</meta>'
    );
    expect(v1Opf).toContain('<meta refines="#collection-1" property="collection-type">set</meta>');
    expect(v1Opf).toContain('<meta refines="#collection-1" property="group-position">1</meta>');
    expect(v1Opf).toContain('<meta name="calibre:series" content="The Alder Family Archive"/>');
    expect(v1Opf).toContain('<meta name="calibre:series_index" content="1"/>');

    const v1Ch1 = new TextDecoder().decode(v1Entries.get('OEBPS/ch-001.xhtml')?.data);
    expect(v1Ch1).toContain('Clara Jones <span class="vol-xref">(Vol. 2, no. 42)</span>');
    expect(v1Ch1).toContain('Zhang Wei <span class="vol-xref">(Volume 2)</span>');
    // Must NOT have broken href links to Volume 2 dossiers
    expect(v1Ch1).not.toContain('person-p-child-reg');
    expect(v1Ch1).not.toContain('person-p-child-plain');

    // Inspect .zip box set: STORE mode (method 0) on every entry + clear READ-ME.txt
    const bundleZip = setSync.bundleZip!;
    expect(bundleZip.filename).toBe('alder-family-epub-volumes.zip');
    expect(bundleZip.entryNames).toEqual(['READ-ME.txt', 'Volume-01.epub', 'Volume-02.epub']);
    const zipEntries = readZipEntries(bundleZip.bytes);
    for (const name of bundleZip.entryNames) {
      const entry = zipEntries.get(name);
      expect(entry).toBeDefined();
      expect(entry?.method).toBe(0); // ZIP STORE mode
    }
    const readme = new TextDecoder().decode(zipEntries.get('READ-ME.txt')?.data);
    expect(readme).toContain('UNZIP THIS FOLDER FIRST');
    expect(readme).toContain('Do NOT upload this .zip file directly to Amazon Send to Kindle');
    expect(readme).toContain('https://www.amazon.com/sendtokindle');
    expect(readme).toContain('Volume-01.epub');
    expect(readme).toContain('Volume-02.epub');
    // Byte-for-byte integrity of packaged EPUBs inside the box-set ZIP
    expect(zipEntries.get('Volume-01.epub')?.data).toEqual(setSync.volumes[0]!.bytes);
    expect(zipEntries.get('Volume-02.epub')?.data).toEqual(setSync.volumes[1]!.bytes);

    // Also verify async multi-volume emission + async validation with deflate compression!
    const setAsync = await emitMultiVolumeEpubSetAsync(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset: (file) => {
        const bytes = mediaMap[file];
        return bytes ? { bytes, mediaType: 'image/jpeg' } : null;
      },
    });
    expect(setAsync.volumes).toHaveLength(2);
    for (const volEpub of setAsync.volumes) {
      const asyncValidation = await validateEpubPackageAsync(volEpub.bytes, {
        maxBytes: EPUB_DEFAULT_MAX_BYTES,
      });
      expect(asyncValidation.errors).toEqual([]);
      expect(asyncValidation.valid).toBe(true);
    }

    // Standalone buildEpubBundleZip sorts out-of-order inputs deterministically
    const reorderedZip = buildEpubBundleZip(
      [
        { volumeNumber: 2, totalVolumes: 2, bytes: setSync.volumes[1]!.bytes, yearSpan: '1882–1962' },
        { volumeNumber: 1, totalVolumes: 2, bytes: setSync.volumes[0]!.bytes, yearSpan: '1850–1920' },
      ],
      { title: ir.title, familyName: ir.familyName }
    );
    expect(reorderedZip.entryNames).toEqual(['READ-ME.txt', 'Volume-01.epub', 'Volume-02.epub']);
  });

  it('handles empty archives, single-volume slicing passthrough, invalid volume errors, and media measurement fallbacks', () => {
    const emptyIr = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-empty', number: 1, title: 'Empty', people: [] }] },
    ]);
    const emptyPlan = planEpubVolumes(emptyIr);
    expect(emptyPlan.totalVolumes).toBe(1);
    expect(emptyPlan.volumes[0]?.personCount).toBe(0);
    expect(emptyPlan.volumes[0]?.personRangeLabel).toBe('Empty volume');
    expect(emptyPlan.volumes[0]?.yearSpan).toBe('');
    expect(sliceBookIrForEpubVolume(emptyIr, emptyPlan, 1)).toBe(emptyIr);
    expect(buildCrossVolumeTargetMap(emptyIr, emptyPlan, 1).size).toBe(0);

    // Undated single-person archive with data URI, resolver miss, resolver hit, and fallback estimate
    const dataUri = `data:image/jpeg;base64,${'A'.repeat(400)}`;
    const richPerson: BookIrPersonDossier = {
      ...makeDossier({
        id: 'p-rich',
        name: 'Alex Garcia',
        birthYear: 1900,
        deathYear: 1900,
        registerNumber: '7',
        portraitFile: '/media/from-map-no-hash.jpg',
        exhibitFiles: ['/media/from-resolver.jpg', '/media/missing.jpg', dataUri],
      }),
      birthYear: null,
      deathYear: null,
      personExhibitionPlates: [
        {
          plateNumber: 1,
          mediaId: 'pl-plate-1',
          file: '/media/unmeasured-fallback.jpg',
          title: 'Homestead Deed',
          context: 'Original county land grant.',
          metaLine: '1892',
          rightsLine: 'Public domain',
          mentionedPlaceIds: ['pl-grant'],
        },
      ],
      narrativeBlocks: [
        {
          kind: 'paragraph',
          plainText: 'Archival narrative referencing place and source.',
          runs: [
            { kind: 'text', text: 'Archival narrative ' },
            { kind: 'cite', citationIndices: [1] },
          ],
          mentionedPlaceIds: ['pl-narr'],
        },
      ],
      stubContext: {
        rows: [
          {
            label: 'Residence',
            segments: [{ text: 'Riverbend Township' }],
            placeIds: ['pl-stub'],
          },
        ],
        citedSources: [
          { citationNum: 1, formattedText: '1900 Census', formattedHtml: '<em>1900 Census</em>' },
          { citationNum: null, formattedText: 'Family bible note', formattedHtml: 'Family bible note' },
        ],
        archivalScans: [],
        scanPlaceIds: ['pl-scan'],
      },
    };

    const singleIr: BookIntermediateRepresentation = {
      ...makeBookIr([
        { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Chapter 1', people: [richPerson] }] },
      ]),
      overview: {
        heading: 'Timeline',
        subtitle: 'Overview',
        timelineSvgByTrim: { 'us-letter-landscape': '<svg viewBox="0 0 100 100"></svg>' },
        milestonesByTrim: {},
      },
      pedigreePlatesByTrim: {
        'quarto-8.5x11': [
          {
            plateId: 'ped-1',
            heading: 'Pedigree',
            subtitle: 'Ancestors',
            chartCodes: ['A1'],
            svg: '<svg viewBox="0 0 200 100"></svg>',
          },
        ],
      },
      migrationAtlasByTrim: {
        'trade-6x9': {
          heading: 'Atlas',
          subtitle: 'Routes',
          stopCount: 1,
          geolocatedPlaceCount: 1,
          segmentCount: 0,
          svg: '<svg viewBox="0 0 200 100"></svg>',
          stopNumberByPlaceId: {},
          stopColorByPlaceId: {},
        },
      },
      frontispiece: {
        mediaId: 'front-1',
        file: '/media/frontispiece.jpg',
        caption: 'Archive Frontispiece',
        metaParts: ['1890'],
        maxWidthIn: 5,
      },
    };

    const resolvedJpeg = makeFakeJpeg(99, 4096);
    const planWithResolver = planEpubVolumes(singleIr, {
      mediaBytesByFile: {
        '/media/from-map-no-hash.jpg': { bytes: 50_000 },
      },
      resolveMediaAsset: (file) => {
        if (file === '/media/from-resolver.jpg') {
          return { bytes: resolvedJpeg, mediaType: 'image/jpeg' };
        }
        if (file === '/media/missing.jpg') {
          return { bytes: new Uint8Array(0), mediaType: 'image/jpeg' };
        }
        return null;
      },
      defaultUnmeasuredImageBytes: 12_000,
    });

    expect(planWithResolver.totalVolumes).toBe(1);
    expect(planWithResolver.volumes[0]?.registerRangeLabel).toBe('#7');
    expect(planWithResolver.volumes[0]?.yearSpan).toBe('');

    // Fallback data URI + defaultUnmeasuredImageBytes path when no resolver is passed
    const planNoResolver = planEpubVolumes(singleIr, {
      defaultUnmeasuredImageBytes: 15_000,
    });
    expect(planNoResolver.totalVolumes).toBe(1);
    expect(planNoResolver.volumes[0]?.uniqueMediaCount).toBeGreaterThanOrEqual(3);

    // Synchronous and async single-volume emission omit bundleZip
    const singleSync = emitMultiVolumeEpubSet(singleIr, {
      mediaBytesByFile: { '/media/from-map-no-hash.jpg': 20_000 },
    });
    expect(singleSync.volumes).toHaveLength(1);
    expect(singleSync.bundleZip).toBeUndefined();
  });

  it('scopes private livingLedger, galleryPlates, frontispiece, indexEntries, inlineExhibits, and stubContext across split volumes', async () => {
    const p1: BookIrPersonDossier = {
      ...makeDossier({
        id: 'p1',
        name: 'Sidney Jones',
        birthYear: 1840,
        deathYear: 1840,
        registerNumber: '1',
        portraitFile: '/media/p1.jpg',
        exhibitFiles: ['/media/ex1.jpg'],
        citationIndices: [1, 999],
        placeId: 'pl-1',
      }),
      narrativeBlocks: [
        {
          kind: 'paragraph',
          plainText: 'Sidney lived in East County.',
          runs: [
            { kind: 'text', text: 'Sidney lived in East County.' },
            { kind: 'cite', citationIndices: [1, 999] },
          ],
          mentionedPlaceIds: ['pl-1'],
        },
      ],
      stubContext: {
        rows: [{ label: 'Origin', segments: [{ text: 'East County' }], placeIds: ['pl-1'] }],
        citedSources: [
          { citationNum: 1, formattedText: 'Source 1', formattedHtml: '<em>Source 1</em>' },
          { citationNum: null, formattedText: 'Unindexed note', formattedHtml: 'Unindexed note' },
        ],
        archivalScans: [],
        scanPlaceIds: ['pl-1'],
      },
    };
    const p2 = makeDossier({
      id: 'p2',
      name: 'Zhang Wei',
      birthYear: 1875,
      deathYear: 1945,
      registerNumber: '2',
      portraitFile: '/media/p2.jpg',
      citationIndices: [2],
      placeId: 'pl-2',
    });

    const baseIr = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Early Era', people: [p1] }] },
      { volumeNumber: 2, chapters: [{ id: 'ch-2', number: 2, title: 'Later Era', people: [p2] }] },
    ]);

    const privateIr: BookIntermediateRepresentation = {
      ...baseIr,
      edition: 'private',
      frontispiece: {
        mediaId: 'front-p2',
        file: '/media/front-p2.jpg',
        caption: 'Frontispiece linked to Vol 2',
        metaParts: ['1910'],
        linkedPersonId: 'p2',
        maxWidthIn: 5,
      },
      volumes: baseIr.volumes.map((v, idx) => ({
        ...v,
        galleryPlates:
          idx === 0
            ? [
                {
                  plateNumber: 1,
                  mediaId: 'gp-1',
                  file: '/media/gp-unattributed.jpg',
                  title: 'Unattributed Homestead',
                  context: 'Vol 1 default',
                  metaLine: '1880',
                  rightsLine: 'Public domain',
                },
                {
                  plateNumber: 2,
                  mediaId: 'gp-2',
                  file: '/media/gp-p2.jpg',
                  title: 'Zhang Wei Portrait Plate',
                  context: 'Attributed to Vol 2',
                  metaLine: '1905',
                  rightsLine: 'Public domain',
                  mentionedPersonIds: ['p2'],
                },
              ]
            : [],
        timelineSvgByTrim: { 'trade-6x9': '<svg viewBox="0 0 100 50"></svg>' },
        pedigreePlatesByTrim: {
          'trade-6x9': [
            {
              plateId: `ped-v${idx + 1}`,
              heading: 'Pedigree',
              subtitle: 'Branch',
              chartCodes: ['A1'],
              svg: '<svg viewBox="0 0 100 50"></svg>',
            },
          ],
        },
        migrationAtlasByTrim: {
          'trade-6x9': {
            heading: 'Atlas',
            subtitle: 'Migration',
            stopCount: 1,
            geolocatedPlaceCount: 1,
            segmentCount: 0,
            svg: '<svg viewBox="0 0 100 50"></svg>',
            stopNumberByPlaceId: {},
            stopColorByPlaceId: {},
          },
        },
      })),
      livingLedger: [
        {
          id: 'liv-1',
          displayName: 'Living Relative One',
          givenName: 'Living',
          surname: 'One',
          birthYear: 1995,
          parents: [{ personId: 'p1', displayName: 'Sidney Jones', inScope: true }],
          spouses: [],
          children: [],
          siblings: [],
        },
        {
          id: 'liv-disconnected',
          displayName: 'Living Relative Two',
          givenName: 'Living',
          surname: 'Two',
          birthYear: 2001,
          parents: [],
          spouses: [],
          children: [],
          siblings: [],
        },
      ],
      indexEntries: [
        ...(baseIr.indexEntries ?? []),
        {
          term: 'Multi-Principal Entry',
          category: 'person',
          letter: 'M',
          sortKey: 'multi',
          principalPersonIds: ['p2'],
          mentioningPersonIds: [],
        },
        {
          term: 'Living Relative One',
          category: 'person',
          letter: 'L',
          sortKey: 'living one',
          livingLedgerPersonId: 'liv-1',
          mentioningPersonIds: [],
        },
        {
          term: 'Town pl-1',
          category: 'place',
          letter: 'T',
          sortKey: 'town pl-1',
          principalPlaceId: 'pl-1',
          mentioningPersonIds: [],
        },
        {
          term: 'Unrelated Entry',
          category: 'person',
          letter: 'U',
          sortKey: 'unrelated',
          mentioningPersonIds: [],
        },
      ],
    };

    const sizes = new Map<string, number>([
      ['/media/p1.jpg', 28 * 1024 * 1024],
      ['/media/p2.jpg', 28 * 1024 * 1024],
      ['/media/ex1.jpg', 500_000],
      ['/media/front-p2.jpg', 200_000],
      ['/media/gp-unattributed.jpg', 200_000],
      ['/media/gp-p2.jpg', 200_000],
    ]);

    const plan = planEpubVolumes(privateIr, { mediaBytesByFile: sizes, maxBytes: EPUB_DEFAULT_MAX_BYTES });
    expect(plan.totalVolumes).toBe(2);
    expect(() => sliceBookIrForEpubVolume(privateIr, plan, 99)).toThrow(/EPUB volume 99 not found/);

    const v1 = sliceBookIrForEpubVolume(privateIr, plan, 1);
    const v2 = sliceBookIrForEpubVolume(privateIr, plan, 2);

    // Frontispiece linked to p2 goes strictly to Volume 2
    expect(v1.frontispiece).toBeUndefined();
    expect(v2.frontispiece?.mediaId).toBe('front-p2');

    // Unattributed gallery plate goes to Vol 1; p2-attributed plate goes to Vol 2
    expect(v1.volumes[0]?.galleryPlates?.map((g) => g.mediaId)).toEqual(['gp-1']);
    expect(v2.volumes[0]?.galleryPlates?.map((g) => g.mediaId)).toEqual(['gp-2']);

    // Private living ledger: connected to p1 -> Vol 1; disconnected -> final volume (Vol 2)
    expect(v1.livingLedger?.map((l) => l.id)).toEqual(['liv-1']);
    expect(v2.livingLedger?.map((l) => l.id)).toEqual(['liv-disconnected']);
    expect(v1.stats.includedLivingPeople).toBe(1);
    expect(v2.stats.includedLivingPeople).toBe(1);

    // Index entries strictly scoped per volume
    expect(v1.indexEntries?.some((e) => e.term === 'Living Relative One')).toBe(true);
    expect(v1.indexEntries?.some((e) => e.term === 'Town pl-1')).toBe(true);
    expect(v1.indexEntries?.some((e) => e.term === 'Multi-Principal Entry')).toBe(false);
    expect(v2.indexEntries?.some((e) => e.term === 'Multi-Principal Entry')).toBe(true);
    expect(v1.indexEntries?.some((e) => e.term === 'Unrelated Entry')).toBe(false);

    // Async emission with includeBundleZip: false and async coverImageForVolume
    const mediaMap: Record<string, Uint8Array> = {
      '/media/p1.jpg': makeFakeJpeg(1),
      '/media/p2.jpg': makeFakeJpeg(2),
      '/media/ex1.jpg': makeFakeJpeg(3),
      '/media/front-p2.jpg': makeFakeJpeg(4),
      '/media/gp-unattributed.jpg': makeFakeJpeg(5),
      '/media/gp-p2.jpg': makeFakeJpeg(6),
    };
    const asyncNoZip = await emitMultiVolumeEpubSetAsync(privateIr, {
      mediaBytesByFile: sizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      includeBundleZip: false,
      resolveMediaAsset: (f) => (mediaMap[f] ? { bytes: mediaMap[f]!, mediaType: 'image/jpeg' } : null),
      coverImageForVolume: async () => ({
        bytes: buildFallbackEpubCoverPng(100, 160),
        mediaType: 'image/png',
      }),
    });
    expect(asyncNoZip.volumes).toHaveLength(2);
    expect(asyncNoZip.bundleZip).toBeUndefined();
  });

  it('warns when an indivisible spouse pair exceeds maxBytes and nudges split spouse pairs across PDF volume cuts', () => {
    // 1. Oversized adjacent spouse pair exceeding maxBytes triggers separation warning
    const heavyA = makeDossier({
      id: 'sp-heavy-a',
      name: 'Partner Alpha',
      birthYear: 1850,
      deathYear: 1920,
      portraitFile: '/media/heavy-a.jpg',
      spouseId: 'sp-heavy-b',
      spouseName: 'Partner Beta',
    });
    const heavyB = makeDossier({
      id: 'sp-heavy-b',
      name: 'Partner Beta',
      birthYear: 1852,
      deathYear: 1922,
      portraitFile: '/media/heavy-b.jpg',
      isInlinePartner: true,
      partnerOfPersonId: 'sp-heavy-a',
      spouseId: 'sp-heavy-a',
      spouseName: 'Partner Alpha',
    });
    const heavyIr = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Heavy', people: [heavyA, heavyB] }] },
    ]);
    const heavyPlan = planEpubVolumes(heavyIr, {
      mediaBytesByFile: {
        '/media/heavy-a.jpg': 30 * 1024 * 1024,
        '/media/heavy-b.jpg': 30 * 1024 * 1024,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });
    expect(heavyPlan.totalVolumes).toBe(2);
    expect(heavyPlan.warnings.some((w) => /Spouse pair.*exceeds maxBytes/i.test(w))).toBe(true);

    // 2. Boundary nudge moves a spouse across adjacent PDF volume boundary (both L->R and R->L cases)
    const p1 = makeDossier({
      id: 'n1',
      name: 'Anchor One',
      birthYear: 1820,
      deathYear: 1890,
      portraitFile: '/media/n1.jpg',
    });
    const p2 = makeDossier({
      id: 'n2',
      name: 'Spouse Left',
      birthYear: 1830,
      deathYear: 1900,
      portraitFile: '/media/n2.jpg',
      spouseId: 'n3',
      spouseName: 'Spouse Right',
    });
    const p3 = makeDossier({
      id: 'n3',
      name: 'Spouse Right',
      birthYear: 1832,
      deathYear: 1902,
      portraitFile: '/media/n3.jpg',
      spouseId: 'n2',
      spouseName: 'Spouse Left',
    });
    const p4 = makeDossier({
      id: 'n4',
      name: 'Anchor Two',
      birthYear: 1860,
      deathYear: 1930,
      portraitFile: '/media/n4.jpg',
    });
    const p5 = makeDossier({
      id: 'n5',
      name: 'Anchor Three',
      birthYear: 1870,
      deathYear: 1940,
      portraitFile: '/media/n5.jpg',
    });

    const nudgeIr = makeBookIr([
      { volumeNumber: 1, chapters: [{ id: 'ch-1', number: 1, title: 'Vol 1', people: [p1, p2] }] },
      { volumeNumber: 2, chapters: [{ id: 'ch-2', number: 2, title: 'Vol 2', people: [p3, p4, p5] }] },
    ]);
    // Vol 1 fits <= 45 MiB (25 MiB), Vol 2 exceeds 45 MiB (60 MiB) so Path 3 runs and boundary nudge reunites n2 + n3
    const nudgePlanL2R = planEpubVolumes(nudgeIr, {
      mediaBytesByFile: {
        '/media/n1.jpg': 20 * 1024 * 1024,
        '/media/n2.jpg': 5 * 1024 * 1024,
        '/media/n3.jpg': 5 * 1024 * 1024,
        '/media/n4.jpg': 28 * 1024 * 1024,
        '/media/n5.jpg': 28 * 1024 * 1024,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });
    expect(nudgePlanL2R.personVolumeMap['n2']).toBe(nudgePlanL2R.personVolumeMap['n3']);

    // Reverse weights so moving rightFirst -> left produces the smaller volume
    const nudgePlanR2L = planEpubVolumes(nudgeIr, {
      mediaBytesByFile: {
        '/media/n1.jpg': 4 * 1024 * 1024,
        '/media/n2.jpg': 4 * 1024 * 1024,
        '/media/n3.jpg': 4 * 1024 * 1024,
        '/media/n4.jpg': 30 * 1024 * 1024,
        '/media/n5.jpg': 30 * 1024 * 1024,
      },
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
    });
    expect(nudgePlanR2L.personVolumeMap['n2']).toBe(nudgePlanR2L.personVolumeMap['n3']);
  });

  it('matches reference full-bucket calculations bit-for-bit across chapter and unit packing edge cases', () => {
    const sharedHash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const plateSharedHash = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

    const makeRichPerson = (
      idx: number,
      opts?: {
        readonly spouseId?: string;
        readonly spouseName?: string;
        readonly isInlinePartner?: boolean;
        readonly partnerOfPersonId?: string;
        readonly portraitFile?: string;
        readonly exhibitFiles?: readonly string[];
        readonly placeId?: string;
      }
    ): BookIrPersonDossier =>
      makeDossier({
        id: `rp-${idx}`,
        name: `Alder Subject ${idx}`,
        birthYear: 1820 + idx * 2,
        deathYear: 1890 + idx * 2,
        registerNumber: String(idx),
        portraitFile: opts?.portraitFile ?? `/media/rp-${idx}.jpg`,
        ...(opts?.exhibitFiles ? { exhibitFiles: opts.exhibitFiles } : {}),
        ...(opts?.spouseId ? { spouseId: opts.spouseId } : {}),
        ...(opts?.spouseName ? { spouseName: opts.spouseName } : {}),
        ...(opts?.isInlinePartner ? { isInlinePartner: opts.isInlinePartner } : {}),
        ...(opts?.partnerOfPersonId ? { partnerOfPersonId: opts.partnerOfPersonId } : {}),
        placeId: opts?.placeId ?? `pl-${idx % 4}`,
        placeName: `Town ${idx % 4}`,
        citationIndices: [1 + (idx % 3)],
      });

    // Reference full-bucket byte calculator mirroring the original scan-all algorithm
    const computeReferenceBucketEstimate = (
      ir: BookIntermediateRepresentation,
      personIdsInBucket: readonly string[],
      isFirstVolume: boolean,
      mediaBytesByFile: Readonly<
        Record<string, number | { readonly bytes: number; readonly sha256?: string }>
      >
    ): {
      readonly totalBytes: number;
      readonly mediaBytes: number;
      readonly textBytes: number;
      readonly uniqueMediaCount: number;
    } => {
      const personById = new Map<string, BookIrPersonDossier>();
      for (const vol of ir.volumes) {
        for (const ch of vol.chapters) {
          for (const p of ch.people) personById.set(p.id, p);
        }
      }
      const personIdSet = new Set(personIdsInBucket);
      const placeIdSet = new Set<string>();
      const mediaByKey = new Map<string, number>();

      const addFile = (file: string | undefined): void => {
        if (!file) return;
        const entry = mediaBytesByFile[file];
        const bytes =
          typeof entry === 'number'
            ? Math.max(0, Math.round(entry))
            : entry
              ? Math.max(0, Math.round(entry.bytes))
              : 180 * 1024;
        if (bytes <= 0) return;
        const key = typeof entry === 'object' && entry.sha256 ? `sha256:${entry.sha256}` : `file:${file}`;
        if (!mediaByKey.has(key)) mediaByKey.set(key, bytes);
      };

      let textBytes = 190 * 1024; // FIXED_EPUB_CHROME_BYTES (no SVGs in this fixture)
      for (const pid of personIdsInBucket) {
        const p = personById.get(pid)!;
        let rawChars = p.displayName.length + p.lifespan.length;
        for (const blk of p.narrativeBlocks ?? []) rawChars += blk.plainText.length;
        for (const para of p.biographyParagraphs) rawChars += para.length;
        for (const ev of p.events) {
          rawChars +=
            (ev.titleLabel?.length ?? 0) + (ev.description?.length ?? 0) + (ev.placeName?.length ?? 0) + 64;
        }
        for (const ex of p.inlineExhibits ?? []) {
          rawChars += ex.caption.length + ex.provenanceLine.length + 80;
        }
        textBytes += Math.round(
          2_200 + rawChars * 0.42 + p.events.length * 140 + p.citationIndices.length * 130
        );

        if (p.portraitFile) addFile(p.portraitFile);
        for (const ex of p.inlineExhibits ?? []) addFile(ex.file);
        for (const plate of p.personExhibitionPlates ?? []) addFile(plate.file);

        for (const pl of p.vitalPlaceIds ?? []) placeIdSet.add(pl);
        for (const ev of p.events) {
          for (const pl of ev.placeIds ?? []) placeIdSet.add(pl);
        }
        for (const blk of p.narrativeBlocks ?? []) {
          for (const pl of blk.mentionedPlaceIds ?? []) placeIdSet.add(pl);
        }
      }

      if (ir.frontispiece?.file) {
        const linked = ir.frontispiece.linkedPersonId;
        if ((linked && personIdSet.has(linked)) || (!linked && isFirstVolume)) {
          addFile(ir.frontispiece.file);
        }
      }

      for (const vol of ir.volumes) {
        for (const card of vol.galleryPlates ?? []) {
          const mentioned = card.mentionedPersonIds ?? [];
          const inVol = mentioned.length > 0 ? mentioned.some((pid) => personIdSet.has(pid)) : isFirstVolume;
          if (inVol) {
            addFile(card.file);
            textBytes += 260;
          }
        }
      }

      for (const gaz of ir.gazetteer) {
        const linkedToVol =
          placeIdSet.has(gaz.id) || (gaz.linkedPersonIds ?? []).some((pid) => personIdSet.has(pid));
        if (linkedToVol) {
          addFile(gaz.thumbnailFile);
          textBytes += 220 + (gaz.summary?.length ?? 0) * 0.42;
        }
      }

      let mediaBytes = 0;
      for (const b of mediaByKey.values()) mediaBytes += b;
      const roundedText = Math.round(textBytes);
      return {
        totalBytes: mediaBytes + roundedText,
        mediaBytes,
        textBytes: roundedText,
        uniqueMediaCount: mediaByKey.size,
      };
    };

    // Scenario A: Chapter-boundary packing (Path 3a) with shared SHA-256 media, unattributed + shared plates,
    // linked + unlinked frontispiece, and gazetteer entries with non-empty summaries
    const chapterPeople = [
      // Chapter 1: two people sharing same SHA-256 portrait + zero-byte exhibit
      makeRichPerson(1, {
        portraitFile: '/media/shared-a.jpg',
        exhibitFiles: ['/media/zero.jpg'],
        placeId: 'pl-0',
      }),
      makeRichPerson(2, {
        portraitFile: '/media/shared-b.jpg',
        placeId: 'pl-0',
      }),
      // Chapter 2: spouse pair sharing a gallery plate and gazetteer summary
      makeRichPerson(3, {
        spouseId: 'rp-4',
        spouseName: 'Alder Subject 4',
        placeId: 'pl-1',
      }),
      makeRichPerson(4, {
        spouseId: 'rp-3',
        spouseName: 'Alder Subject 3',
        isInlinePartner: true,
        partnerOfPersonId: 'rp-3',
        placeId: 'pl-1',
      }),
      // Chapter 3 & 4: additional chapters forcing multi-volume packing
      makeRichPerson(5, { placeId: 'pl-2' }),
      makeRichPerson(6, { placeId: 'pl-3' }),
      makeRichPerson(7, { placeId: 'pl-2' }),
      makeRichPerson(8, { placeId: 'pl-3' }),
    ];

    const baseChapterIr = makeBookIr([
      {
        volumeNumber: 1,
        chapters: [
          { id: 'ch-1', number: 1, title: 'Chapter 1', people: chapterPeople.slice(0, 2) },
          { id: 'ch-2', number: 2, title: 'Chapter 2', people: chapterPeople.slice(2, 4) },
          { id: 'ch-3', number: 3, title: 'Chapter 3', people: chapterPeople.slice(4, 6) },
          { id: 'ch-4', number: 4, title: 'Chapter 4', people: chapterPeople.slice(6, 8) },
        ],
      },
    ]);

    const richIr: BookIntermediateRepresentation = {
      ...baseChapterIr,
      frontispiece: {
        mediaId: 'front-unlinked',
        file: '/media/frontispiece.jpg',
        caption: 'Unlinked frontispiece',
        metaParts: ['1880'],
        maxWidthIn: 5,
      },
      volumes: baseChapterIr.volumes.map((v) => ({
        ...v,
        galleryPlates: [
          {
            plateNumber: 1,
            mediaId: 'gp-unattr',
            file: '/media/gp-unattr.jpg',
            title: 'Unattributed Homestead',
            context: 'Volume 1 only',
            metaLine: '1875',
            rightsLine: 'Public domain',
          },
          {
            plateNumber: 2,
            mediaId: 'gp-shared-ch2',
            file: '/media/gp-shared.jpg',
            title: 'Shared Couple Plate',
            context: 'Mentioned by both spouses',
            metaLine: '1888',
            rightsLine: 'Public domain',
            mentionedPersonIds: ['rp-3', 'rp-4', 'rp-3'],
          },
          {
            plateNumber: 3,
            mediaId: 'gp-dedupe-ch3',
            file: '/media/gp-shared-copy.jpg',
            title: 'Duplicate Hash Plate',
            context: 'Same SHA-256 as plate 2',
            metaLine: '1890',
            rightsLine: 'Public domain',
            mentionedPersonIds: ['rp-4', 'rp-5'],
          },
        ],
      })),
      gazetteer: baseChapterIr.gazetteer.map((g, idx) => ({
        ...g,
        summary: `Historical gazetteer summary ${idx} with odd length ${'x'.repeat(idx * 7 + 3)}.`,
        linkedPersonIds: idx === 0 ? ['rp-1', 'rp-2', 'rp-5'] : g.linkedPersonIds,
      })),
    };

    const mediaBytesByFile: Record<string, number | { readonly bytes: number; readonly sha256?: string }> = {
      '/media/shared-a.jpg': { bytes: 800_000, sha256: sharedHash },
      '/media/shared-b.jpg': { bytes: 800_000, sha256: sharedHash },
      '/media/zero.jpg': 0,
      '/media/rp-3.jpg': 700_000,
      '/media/rp-4.jpg': 750_000,
      '/media/rp-5.jpg': 900_000,
      '/media/rp-6.jpg': 950_000,
      '/media/rp-7.jpg': 850_000,
      '/media/rp-8.jpg': 880_000,
      '/media/frontispiece.jpg': 300_000,
      '/media/gp-unattr.jpg': 200_000,
      '/media/gp-shared.jpg': { bytes: 250_000, sha256: plateSharedHash },
      '/media/gp-shared-copy.jpg': { bytes: 250_000, sha256: plateSharedHash },
      '/media/place-pl-0.jpg': 90_000,
      '/media/place-pl-1.jpg': 95_000,
      '/media/place-pl-2.jpg': 100_000,
      '/media/place-pl-3.jpg': 105_000,
    };

    // Path 3a: every chapter fits <= maxBytes (3 MiB), total > maxBytes
    const chapterPlan = planEpubVolumes(richIr, {
      mediaBytesByFile,
      maxBytes: 3 * 1024 * 1024,
    });
    expect(chapterPlan.totalVolumes).toBeGreaterThanOrEqual(2);
    let expectedTotal = 0;
    for (const vol of chapterPlan.volumes) {
      const ref = computeReferenceBucketEstimate(
        richIr,
        vol.personIds,
        vol.volumeNumber === 1,
        mediaBytesByFile
      );
      expect(vol.estimatedBytes).toBe(ref.totalBytes);
      expect(vol.estimatedMediaBytes).toBe(ref.mediaBytes);
      expect(vol.estimatedTextBytes).toBe(ref.textBytes);
      expect(vol.uniqueMediaCount).toBe(ref.uniqueMediaCount);
      expectedTotal += ref.totalBytes;
    }
    expect(chapterPlan.totalEstimatedBytes).toBe(expectedTotal);

    // Scenario B: Single large chapter forcing Path 3b atomic-unit packing with linked frontispiece
    const singleChapterIr: BookIntermediateRepresentation = {
      ...richIr,
      frontispiece: {
        mediaId: 'front-linked',
        file: '/media/frontispiece.jpg',
        caption: 'Linked frontispiece',
        metaParts: ['1895'],
        linkedPersonId: 'rp-6',
        maxWidthIn: 5,
      },
      volumes: [
        {
          ...richIr.volumes[0]!,
          chapters: [{ id: 'ch-all', number: 1, title: 'All Generations', people: chapterPeople }],
        },
      ],
    };

    const unitPlan = planEpubVolumes(singleChapterIr, {
      mediaBytesByFile,
      maxBytes: 2_600_000,
    });
    expect(unitPlan.totalVolumes).toBeGreaterThanOrEqual(3);
    // Spouse pair rp-3 & rp-4 must stay together
    expect(unitPlan.personVolumeMap['rp-3']).toBe(unitPlan.personVolumeMap['rp-4']);
    let expectedUnitTotal = 0;
    for (const vol of unitPlan.volumes) {
      const ref = computeReferenceBucketEstimate(
        singleChapterIr,
        vol.personIds,
        vol.volumeNumber === 1,
        mediaBytesByFile
      );
      expect(vol.estimatedBytes).toBe(ref.totalBytes);
      expect(vol.estimatedMediaBytes).toBe(ref.mediaBytes);
      expect(vol.estimatedTextBytes).toBe(ref.textBytes);
      expect(vol.uniqueMediaCount).toBe(ref.uniqueMediaCount);
      expectedUnitTotal += ref.totalBytes;
    }
    expect(unitPlan.totalEstimatedBytes).toBe(expectedUnitTotal);
  });

  it('scales linearly on large synthetic multi-volume archives without quadratic blowup', () => {
    const buildArchive = (
      personCount: number
    ): {
      readonly ir: BookIntermediateRepresentation;
      readonly mediaBytesByFile: Record<string, number>;
    } => {
      const chapterSize = 50;
      const placeCount = Math.max(20, Math.floor(personCount / 4));
      const plateCount = Math.max(20, Math.floor(personCount / 3));
      const mediaBytesByFile: Record<string, number> = {
        '/media/frontispiece.jpg': 200_000,
      };
      const chapters: BookIrChapter[] = [];

      for (let i = 0; i < personCount; i += chapterSize) {
        const chNum = Math.floor(i / chapterSize) + 1;
        const people: BookIrPersonDossier[] = [];
        for (let j = i; j < Math.min(i + chapterSize, personCount); j += 1) {
          const portrait = `/media/scale-p-${j}.jpg`;
          mediaBytesByFile[portrait] = 600_000 + (j % 5) * 100_000;
          const isSpouseFirst = j % 4 === 0 && j + 1 < personCount;
          const isSpouseSecond = j % 4 === 1;
          people.push(
            makeDossier({
              id: `sp-${j}`,
              name: `Alder Scale ${j}`,
              birthYear: 1840 + (j % 40),
              deathYear: 1910 + (j % 40),
              portraitFile: portrait,
              placeId: `pl-${j % placeCount}`,
              placeName: `Town ${j % placeCount}`,
              ...(isSpouseFirst
                ? { spouseId: `sp-${j + 1}`, spouseName: `Alder Scale ${j + 1}` }
                : isSpouseSecond
                  ? {
                      spouseId: `sp-${j - 1}`,
                      spouseName: `Alder Scale ${j - 1}`,
                      isInlinePartner: true,
                      partnerOfPersonId: `sp-${j - 1}`,
                    }
                  : {}),
            })
          );
        }
        chapters.push({ id: `ch-${chNum}`, number: chNum, title: `Chapter ${chNum}`, people });
      }

      const base = makeBookIr([{ volumeNumber: 1, chapters }]);
      for (let p = 0; p < placeCount; p += 1) {
        mediaBytesByFile[`/media/place-pl-${p}.jpg`] = 80_000;
      }
      const galleryPlates = Array.from({ length: plateCount }, (_, g) => {
        const file = `/media/scale-plate-${g}.jpg`;
        mediaBytesByFile[file] = 150_000;
        return {
          plateNumber: g + 1,
          mediaId: `scale-gp-${g}`,
          file,
          title: `Synthetic Plate ${g + 1}`,
          context: 'Synthetic benchmark plate',
          metaLine: '1900',
          rightsLine: 'Public domain',
          mentionedPersonIds:
            g % 25 === 0 ? [] : [`sp-${(g * 3) % personCount}`, `sp-${(g * 3 + 1) % personCount}`],
        };
      });

      const ir: BookIntermediateRepresentation = {
        ...base,
        frontispiece: {
          mediaId: 'scale-front',
          file: '/media/frontispiece.jpg',
          caption: 'Synthetic Frontispiece',
          metaParts: ['1890'],
          maxWidthIn: 5,
        },
        volumes: base.volumes.map((v) => ({ ...v, galleryPlates })),
        gazetteer: base.gazetteer.map((g, idx) => ({
          ...g,
          summary: `Historical gazetteer entry ${idx} for synthetic scaling verification.`,
        })),
      };

      return { ir, mediaBytesByFile };
    };

    const measureOnce = (
      ir: BookIntermediateRepresentation,
      mediaBytesByFile: Record<string, number>,
      maxBytes: number
    ): { readonly elapsedMs: number; readonly plan: ReturnType<typeof planEpubVolumes> } => {
      const start = performance.now();
      const plan = planEpubVolumes(ir, { mediaBytesByFile, maxBytes });
      return { elapsedMs: performance.now() - start, plan };
    };

    const maxBytes = 12 * 1024 * 1024;
    const small = buildArchive(500);
    const large = buildArchive(2000);

    // Warmup both sizes before interleaved paired trials to avoid parallel-worker CPU burst skew
    let smallPlan = planEpubVolumes(small.ir, { mediaBytesByFile: small.mediaBytesByFile, maxBytes });
    let largePlan = planEpubVolumes(large.ir, { mediaBytesByFile: large.mediaBytesByFile, maxBytes });
    const smallSamples: number[] = [];
    const largeSamples: number[] = [];
    for (let r = 0; r < 5; r += 1) {
      if (r % 2 === 0) {
        const s = measureOnce(small.ir, small.mediaBytesByFile, maxBytes);
        const l = measureOnce(large.ir, large.mediaBytesByFile, maxBytes);
        smallSamples.push(s.elapsedMs);
        largeSamples.push(l.elapsedMs);
        smallPlan = s.plan;
        largePlan = l.plan;
      } else {
        const l = measureOnce(large.ir, large.mediaBytesByFile, maxBytes);
        const s = measureOnce(small.ir, small.mediaBytesByFile, maxBytes);
        largeSamples.push(l.elapsedMs);
        smallSamples.push(s.elapsedMs);
        largePlan = l.plan;
        smallPlan = s.plan;
      }
    }
    smallSamples.sort((a, b) => a - b);
    largeSamples.sort((a, b) => a - b);
    const smallRun = { medianMs: smallSamples[Math.floor(smallSamples.length / 2)]!, plan: smallPlan };
    const largeRun = { medianMs: largeSamples[Math.floor(largeSamples.length / 2)]!, plan: largePlan };

    expect(smallRun.plan.totalVolumes).toBeGreaterThanOrEqual(20);
    expect(largeRun.plan.totalVolumes).toBeGreaterThanOrEqual(80);
    for (const vol of largeRun.plan.volumes) {
      expect(vol.estimatedBytes).toBeLessThanOrEqual(maxBytes);
    }

    // 4x archive size should scale near-linearly (~4x), not quadratically (~16x)
    const ratio = largeRun.medianMs / Math.max(smallRun.medianMs, 2);
    expect(ratio).toBeLessThan(10);
    expect(largeRun.medianMs).toBeLessThan(500);
  });

  it('emitMultiVolumeEpubSetAsync bounds volume concurrency at 2, keeps deterministic volume/warning/zip order, and propagates errors', async () => {
    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
    ]);
    const mediaMap: Record<string, { readonly bytes: Uint8Array; readonly mediaType: string }> = {};
    const syntheticSizes: Record<string, number> = {};

    // Build 3 chapters with distinct portraits + one WebP exhibit each so every volume emits a distinct warning
    const chapters: BookIrChapter[] = [0, 1, 2].map((chapIdx) => {
      const people: BookIrPersonDossier[] = [0, 1].map((pIdx) => {
        const id = `p-v${chapIdx + 1}-${pIdx + 1}`;
        const portraitFile = `/media/v${chapIdx + 1}-p${pIdx + 1}.jpg`;
        const webpFile = `/media/v${chapIdx + 1}-p${pIdx + 1}-skip.webp`;
        mediaMap[portraitFile] = {
          bytes: makeFakeJpeg(chapIdx * 10 + pIdx + 1, 512),
          mediaType: 'image/jpeg',
        };
        mediaMap[webpFile] = { bytes: webpBytes, mediaType: 'image/webp' };
        syntheticSizes[portraitFile] = 16 * 1024 * 1024;
        syntheticSizes[webpFile] = 1024;
        return makeDossier({
          id,
          name: `Sidney Alder V${chapIdx + 1}P${pIdx + 1}`,
          birthYear: 1840 + chapIdx * 20 + pIdx * 5,
          deathYear: 1910 + chapIdx * 20 + pIdx * 5,
          registerNumber: `${chapIdx * 2 + pIdx + 1}`,
          portraitFile,
          exhibitFiles: [webpFile],
        });
      });
      return {
        id: `ch-mv-${chapIdx + 1}`,
        number: chapIdx + 1,
        title: `Generation ${chapIdx + 1}`,
        people,
      };
    });

    const ir = makeBookIr([{ volumeNumber: 1, chapters }]);
    const syncDeflate = (raw: Uint8Array): Uint8Array => new Uint8Array(zlib.deflateRawSync(raw));
    const resolveMediaAsset = (file: string) => mediaMap[file] ?? null;

    const baselineSync = emitMultiVolumeEpubSet(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset,
      deflateRaw: syncDeflate,
    });
    expect(baselineSync.plan.totalVolumes).toBe(3);
    expect(baselineSync.warnings.length).toBeGreaterThanOrEqual(3);

    // Control volume resolution order via coverImageForVolume (vol 2 completes before vol 1, then vol 3)
    let inFlight = 0;
    let maxInFlight = 0;
    const claimedVolumes: number[] = [];
    const deferredByVol = new Map<number, () => void>();

    const asyncPromise = emitMultiVolumeEpubSetAsync(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset,
      deflateRawAsync: async (raw) => syncDeflate(raw),
      coverImageForVolume: (volumeNumber) => {
        claimedVolumes.push(volumeNumber);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<undefined>((resolve) => {
          deferredByVol.set(volumeNumber, () => {
            inFlight -= 1;
            resolve(undefined);
          });
        });
      },
    });

    // First wave must claim exactly 2 volumes (concurrency limit = 2)
    await Promise.resolve();
    expect(claimedVolumes).toEqual([1, 2]);
    expect(maxInFlight).toBe(2);

    // Release volume 2 FIRST so it finishes ahead of volume 1 and triggers volume 3
    deferredByVol.get(2)?.();
    for (let spin = 0; spin < 50 && !deferredByVol.has(3); spin += 1) {
      await Promise.resolve();
    }
    expect(claimedVolumes).toEqual([1, 2, 3]);
    expect(maxInFlight).toBe(2);

    // Release volume 3 before volume 1
    deferredByVol.get(3)?.();
    await Promise.resolve();
    deferredByVol.get(1)?.();

    const asyncResult = await asyncPromise;
    expect(maxInFlight).toBe(2);
    expect(asyncResult.volumes).toHaveLength(3);
    expect(asyncResult.warnings).toEqual(baselineSync.warnings);
    expect(asyncResult.volumes.map((v) => v.volumeNumber)).toEqual([1, 2, 3]);
    for (let i = 0; i < 3; i += 1) {
      expect(asyncResult.volumes[i]?.bytes).toEqual(baselineSync.volumes[i]?.bytes);
    }
    expect(asyncResult.bundleZip?.entryNames).toEqual(baselineSync.bundleZip?.entryNames);
    expect(asyncResult.bundleZip?.bytes).toEqual(baselineSync.bundleZip?.bytes);

    // Error propagation: failing volume 1 stops volume 3 from being claimed
    const errClaimed: number[] = [];
    const errDeferreds: Array<{ readonly resolve: () => void; readonly reject: (e: Error) => void }> = [];
    const failingPromise = emitMultiVolumeEpubSetAsync(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset,
      deflateRawAsync: async (raw) => syncDeflate(raw),
      coverImageForVolume: (volumeNumber) => {
        errClaimed.push(volumeNumber);
        return new Promise<undefined>((resolve, reject) => {
          errDeferreds.push({ resolve: () => resolve(undefined), reject });
        });
      },
    });

    await Promise.resolve();
    expect(errClaimed).toEqual([1, 2]);
    errDeferreds[0]?.reject(new Error('volume cover failed'));
    errDeferreds[1]?.resolve();

    await expect(failingPromise).rejects.toThrow('volume cover failed');
    expect(errClaimed).toEqual([1, 2]);

    // Non-multiplicative nested concurrency: 2 concurrent volumes x 2 inner deflates <= 4 global in-flight
    let deflateInFlight = 0;
    let maxDeflateInFlight = 0;
    let totalDeflateCalls = 0;
    const deflatePending: Array<() => void> = [];

    const nestedPromise = emitMultiVolumeEpubSetAsync(ir, {
      mediaBytesByFile: syntheticSizes,
      maxBytes: EPUB_DEFAULT_MAX_BYTES,
      resolveMediaAsset,
      deflateRawAsync: (raw) => {
        totalDeflateCalls += 1;
        deflateInFlight += 1;
        maxDeflateInFlight = Math.max(maxDeflateInFlight, deflateInFlight);
        return new Promise<Uint8Array>((resolve) => {
          deflatePending.push(() => {
            deflateInFlight -= 1;
            resolve(syncDeflate(raw));
          });
        });
      },
    });

    let nestedSettled = false;
    void nestedPromise.finally(() => {
      nestedSettled = true;
    });

    for (let spin = 0; spin < 500 && !nestedSettled; spin += 1) {
      await Promise.resolve();
      if (deflatePending.length === 0) {
        continue;
      }
      const batch = deflatePending.splice(0, deflatePending.length).reverse();
      for (const release of batch) {
        release();
      }
    }

    const nestedResult = await nestedPromise;
    expect(totalDeflateCalls).toBeGreaterThan(8);
    expect(maxDeflateInFlight).toBeLessThanOrEqual(4);
    expect(maxDeflateInFlight).toBeGreaterThan(2);
    expect(nestedResult.bundleZip?.bytes).toEqual(baselineSync.bundleZip?.bytes);
  });
});
