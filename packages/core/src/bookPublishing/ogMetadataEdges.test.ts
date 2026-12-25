import { describe, expect, it } from 'vitest';
import type { BookPublishedArtifactEntry, BookPublishedManifest } from './contracts.js';
import { buildBookOgAndJsonLdFromManifest } from './ogMetadata.js';

function makeArtifact(overrides: Partial<BookPublishedArtifactEntry> = {}): BookPublishedArtifactEntry {
  return {
    artifactId: 'art-1',
    format: 'portrait-pdf',
    kind: 'interior',
    volumeNumber: 1,
    totalVolumes: 1,
    volumeTitle: 'Volume I: Early Years',
    filename: 'jones-vol-1.pdf',
    contentType: 'application/pdf',
    byteLength: 1_000_000,
    sha256: 'sha256:1111',
    r2Key: 'books/jones-vol-1.pdf',
    ...overrides,
  };
}

function makeManifest(overrides: Partial<BookPublishedManifest> = {}): BookPublishedManifest {
  return {
    contentHash: 'hash-1',
    engineVersion: '2.3.4',
    irSchemaVersion: '2.1.0',
    edition: 'public',
    publishedAt: '2026-12-20T00:00:00.000Z',
    publishedBy: 'steward@example.org',
    backendKind: 'static',
    totalPeople: 12,
    totalVolumes: 1,
    artifacts: [makeArtifact()],
    ...overrides,
  };
}

describe('buildBookOgAndJsonLdFromManifest edge branches', () => {
  it('fails closed for private edition, missing edition, and empty artifacts', () => {
    expect(buildBookOgAndJsonLdFromManifest({ manifest: makeManifest({ edition: 'private' }) })).toBeNull();
    expect(buildBookOgAndJsonLdFromManifest({ manifest: makeManifest({ edition: undefined }) })).toBeNull();
    expect(buildBookOgAndJsonLdFromManifest({ manifest: makeManifest({ artifacts: [] }) })).toBeNull();
  });

  it('excludes epub-bundle entries from format counts, page counts, selection, and covers', () => {
    const manifest = makeManifest({
      totalPeople: 1,
      totalVolumes: 1,
      artifacts: [
        makeArtifact({
          artifactId: 'bundle-zip',
          format: 'epub-bundle',
          kind: 'epub-bundle',
          pageCount: 999,
          coverPreviewUrl: '/books/bundle-cover.png',
        }),
        makeArtifact({
          artifactId: 'epub-1',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'E-Reader Volume 1',
          contentType: 'application/epub+zip',
          filename: 'jones.epub',
          pageCount: 64,
        }),
      ],
    });

    const derived = buildBookOgAndJsonLdFromManifest({
      manifest,
      format: 'epub',
      volume: 1,
    });

    expect(derived).not.toBeNull();
    expect(derived?.effectiveFormat).toBe('epub');
    expect(derived?.effectiveVolume).toBe(1);
    expect(derived?.bookMetadata.formats).toEqual([
      {
        format: 'epub',
        label: 'Kindle / E-Reader (EPUB)',
        totalVolumes: 1,
        pageCount: 64,
      },
    ]);
    expect(derived?.bookMetadata.pageCount).toBe(64);
    expect(derived?.bookMetadata.selectedVolumeTitle).toBe('E-Reader Volume 1');
    expect(derived?.bookMetadata.selectedVolumePageCount).toBe(64);
    expect(derived?.bookJsonLd.name).toBe('Family Archive — Family Book');
    expect(derived?.bookJsonLd.description).toBe(
      'Read or download the Family Archive Family Book (1 volume, 1 ancestor).'
    );
    expect(derived?.bookJsonLd.bookFormat).toBe('https://schema.org/EBook');
    expect(derived?.bookJsonLd.workExample).toEqual([
      {
        format: 'epub',
        name: 'Family Archive — Kindle / E-Reader (EPUB)',
        url: '/books?format=epub',
        bookFormat: 'https://schema.org/EBook',
        encodingFormat: 'application/epub+zip',
        numberOfPages: 64,
      },
    ]);
  });

  it('prefers matching format cover, then interior, then global safe relative preview URL while rejecting unsafe URLs', () => {
    const manifest = makeManifest({
      totalVolumes: 2,
      artifacts: [
        makeArtifact({
          artifactId: 'port-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          coverPreviewUrl: 'https://evil.example.com/cover.png',
        }),
        makeArtifact({
          artifactId: 'land-v2-cover',
          format: 'landscape-pdf',
          kind: 'cover',
          volumeNumber: 2,
          totalVolumes: 2,
          coverPreviewUrl: '/books/landscape-v2-cover.png',
        }),
        makeArtifact({
          artifactId: 'land-v2-interior',
          format: 'landscape-pdf',
          kind: 'interior',
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'Landscape Volume II',
          pageCount: 150,
          coverPreviewUrl: '/books/landscape-v2-interior.png',
        }),
        makeArtifact({
          artifactId: 'land-v1-interior',
          format: 'landscape-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Landscape Volume I',
          pageCount: 120,
          coverPreviewUrl: '//cdn.example.com/bad.png',
        }),
      ],
    });

    const selectedLandV2 = buildBookOgAndJsonLdFromManifest({
      manifest,
      siteTitle: '  Jones Family  ',
      canonicalBooksUrl: 'https://archive.example.com/books?old=1#top',
      format: 'landscape-pdf',
      volume: '2',
    });
    expect(selectedLandV2?.coverPreviewUrl).toBe('/books/landscape-v2-cover.png');
    expect(selectedLandV2?.bookMetadata.selectedVolumeTitle).toBe('Landscape Volume II');
    expect(selectedLandV2?.bookMetadata.selectedVolumePageCount).toBe(150);
    expect(selectedLandV2?.bookMetadata.pageCount).toBe(270); // falls back to landscape-pdf when portrait has no pageCount
    expect(selectedLandV2?.bookJsonLd.bookFormat).toBe('https://schema.org/Hardcover');
    expect(selectedLandV2?.bookJsonLd.numberOfPages).toBe(150);
    expect(selectedLandV2?.bookJsonLd.description).toBe(
      'Read or download the Jones Family Family Book (2 volumes, 12 ancestors).'
    );
    expect(selectedLandV2?.bookJsonLd.workExample?.[1]).toEqual({
      format: 'landscape-pdf',
      name: 'Jones Family — Landscape Monograph PDF',
      url: 'https://archive.example.com/books?format=landscape-pdf',
      bookFormat: 'https://schema.org/Hardcover',
      encodingFormat: 'application/pdf',
      numberOfPages: 270,
    });
  });

  it('returns null coverPreviewUrl when every candidate URL is unsafe or missing', () => {
    const manifest = makeManifest({
      artifacts: [
        makeArtifact({ artifactId: 'a1', coverPreviewUrl: 'javascript:alert(1)' }),
        makeArtifact({ artifactId: 'a2', coverPreviewUrl: '/books/../secret.png' }),
        makeArtifact({ artifactId: 'a3', coverPreviewUrl: '   ' }),
      ],
    });

    const derived = buildBookOgAndJsonLdFromManifest({ manifest });
    expect(derived).not.toBeNull();
    expect(derived?.coverPreviewUrl).toBeNull();
    expect(derived?.bookMetadata.coverPreviewUrl).toBeUndefined();
    expect(derived?.bookJsonLd.numberOfPages).toBeUndefined();
  });

  it('resolves volume without format, respects epubTotalVolumes bounds, and drops out-of-range volume', () => {
    const manifest = makeManifest({
      totalPeople: 30,
      totalVolumes: 2,
      epubTotalVolumes: 4,
      artifacts: [
        makeArtifact({
          artifactId: 'port-v1-cover',
          format: 'portrait-pdf',
          kind: 'cover',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Portrait Cover I',
          pageCount: 2,
        }),
        makeArtifact({
          artifactId: 'port-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Portrait Interior I',
          pageCount: 140,
        }),
        makeArtifact({
          artifactId: 'epub-v3',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 3,
          totalVolumes: 3,
          volumeTitle: 'EPUB Volume III',
        }),
      ],
    });

    // Without format, prefers interior artifact for volume 1 and ignores cover pageCount in sum
    const volOnly = buildBookOgAndJsonLdFromManifest({ manifest, volume: 1 });
    expect(volOnly?.effectiveFormat).toBeUndefined();
    expect(volOnly?.effectiveVolume).toBe(1);
    expect(volOnly?.bookMetadata.selectedVolumeTitle).toBe('Portrait Interior I');
    expect(volOnly?.bookMetadata.pageCount).toBe(140);
    expect(volOnly?.bookMetadata.epubTotalVolumes).toBe(4);

    // epub format honors manifest.epubTotalVolumes (4) over artifact totalVolumes (3)
    const epubVol3 = buildBookOgAndJsonLdFromManifest({
      manifest,
      format: 'epub',
      volume: 3,
    });
    expect(epubVol3?.bookMetadata.selectedFormatTotalVolumes).toBe(4);
    expect(epubVol3?.bookMetadata.selectedVolumeTitle).toBe('EPUB Volume III');

    // Out-of-bounds volume is dropped while valid format is kept
    const epubOutOfBounds = buildBookOgAndJsonLdFromManifest({
      manifest,
      format: 'epub',
      volume: 5,
    });
    expect(epubOutOfBounds?.effectiveFormat).toBe('epub');
    expect(epubOutOfBounds?.effectiveVolume).toBeUndefined();
    expect(epubOutOfBounds?.bookMetadata.selectedVolumeNumber).toBeUndefined();
  });

  it('handles portrait-pdf schema format, non-integer pageCount filtering, and requested format with no artifacts', () => {
    const manifest = makeManifest({
      totalVolumes: 2,
      artifacts: [
        makeArtifact({
          artifactId: 'port-v1',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          pageCount: 0,
        }),
        makeArtifact({
          artifactId: 'port-v2-cover',
          format: 'portrait-pdf',
          kind: 'cover',
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'Portrait Cover II',
          pageCount: 4,
          coverPreviewUrl: './covers/vol2.png',
        }),
      ],
    });

    const portrait = buildBookOgAndJsonLdFromManifest({
      manifest,
      format: 'portrait-pdf',
      volume: 2,
    });
    expect(portrait?.bookJsonLd.bookFormat).toBe('https://schema.org/Paperback');
    expect(portrait?.coverPreviewUrl).toBe('./covers/vol2.png');
    expect(portrait?.bookMetadata.selectedVolumeTitle).toBe('Portrait Cover II');
    expect(portrait?.bookMetadata.pageCount).toBeUndefined();

    // Requested format absent from manifest still sets effectiveFormat and falls back to manifest bounds
    const absentFormat = buildBookOgAndJsonLdFromManifest({
      manifest,
      format: 'epub',
      volume: 1,
    });
    expect(absentFormat?.effectiveFormat).toBe('epub');
    expect(absentFormat?.effectiveVolume).toBe(1);
    expect(absentFormat?.bookJsonLd.bookFormat).toBe('https://schema.org/EBook');
    expect(absentFormat?.bookMetadata.selectedFormatTotalVolumes).toBeUndefined();

    // Volume matching only non-interior when no format is supplied
    const coverOnlyVol = buildBookOgAndJsonLdFromManifest({
      manifest,
      volume: 2,
    });
    expect(coverOnlyVol?.bookMetadata.selectedVolumeTitle).toBe('Portrait Cover II');
  });

  it('handles manifest with only epub-bundle artifacts (empty formats and no workExample)', () => {
    const manifest = makeManifest({
      artifacts: [
        makeArtifact({
          artifactId: 'only-bundle',
          format: 'epub-bundle',
          kind: 'epub-bundle',
          volumeNumber: 1,
          totalVolumes: 1,
        }),
      ],
    });

    const derived = buildBookOgAndJsonLdFromManifest({ manifest });
    expect(derived).not.toBeNull();
    expect(derived?.bookMetadata.formats).toBeUndefined();
    expect(derived?.bookJsonLd.workExample).toBeUndefined();
  });
});
