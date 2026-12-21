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
});
