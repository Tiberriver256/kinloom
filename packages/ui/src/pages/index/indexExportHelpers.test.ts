// @vitest-environment jsdom
import { compileArchive, parseGedcomText, parseKinloomConfig } from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { triggerPersonGedcomDownload } from '../../browser/download.js';
import { buildPeopleDirectoryModel } from '../../lib/peopleDirectoryModel.js';
import { exportFilteredGedcom, parseRawDirectoryParams } from './indexExportHelpers.js';

function createArchiveFixture() {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
    },
    branches: [{ id: 'primary', label: 'Alder Line' }],
  });

  const { bundle } = compileArchive({
    people: [
      {
        id: 'per_william',
        slug: 'william-alder',
        full_name: 'William Alder',
        given_name: 'William',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestors',
        branch: 'primary',
        birth_edtf: '1850',
        death_edtf: '1922',
        portrait_url: null,
      },
      {
        id: 'per_martha',
        slug: 'martha-alder',
        full_name: 'Martha Alder',
        given_name: 'Martha',
        surname: 'Alder',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestors',
        branch: 'primary',
        birth_edtf: '1853',
        death_edtf: '1928',
        portrait_url: null,
      },
    ],
    events: [],
    places: [],
    sources: [
      {
        id: 'src_register',
        citation: 'County Register of Deeds (1882)',
        source_type: 'archival_index',
        repository: 'County Archives',
      },
    ],
    kinship: [],
    narratives: [
      {
        id: 'nar_william_bio',
        slug: 'william-alder-bio',
        kind: 'biography',
        subject_person_id: 'per_william',
        title: 'William Alder Biography',
        summary: 'Millwright and county surveyor.',
        body_md: 'William Alder built the river mill in 1882.',
        person_ids: ['per_william'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_register'],
      },
      {
        id: 'nar_family_story',
        slug: 'alder-mill-story',
        kind: 'family_story',
        title: 'The Alder Mill Years',
        body_md: 'William and Martha operated the mill together for three decades.',
        person_ids: ['per_william', 'per_martha'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_register'],
      },
    ],
    siteConfig,
    mode: 'public',
    generatedAt: '2026-12-01T00:00:00.000Z',
  });

  return {
    siteConfig,
    bundle,
    placesById: new Map(bundle.places.map((p) => [p.id, p])),
    sourcesById: new Map(bundle.sources.map((s) => [s.id, s])),
  };
}

describe('GEDCOM narrative export in indexExportHelpers and triggerPersonGedcomDownload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exportFilteredGedcom reports exported narrative count and writes SNOTE records to downloaded GEDCOM', async () => {
    const { siteConfig, bundle, placesById, sourcesById } = createArchiveFixture();
    const capturedBlobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        capturedBlobs.push(obj);
      }
      return 'blob:mock-gedcom';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const model = buildPeopleDirectoryModel({
      bundle,
      siteConfig,
      placesById,
      filter: {
        branch: 'all',
        query: '',
        onlyWithPhotos: false,
        view: 'generation',
      },
    });

    const statusUpdates: string[] = [];
    const status = await exportFilteredGedcom({
      bundle,
      model,
      siteConfig,
      placesById,
      sourcesById,
      branch: 'all',
      activeBranchLabel: null,
      onlyWithPhotos: false,
      query: '',
      view: 'generation',
      onStatus: (nextStatus) => {
        statusUpdates.push(nextStatus);
      },
    });

    expect(status).toBe('Exported 2 relatives and 2 narratives to GEDCOM 7.0');
    expect(statusUpdates).toEqual(['Exported 2 relatives and 2 narratives to GEDCOM 7.0']);
    expect(capturedBlobs).toHaveLength(1);
    const gedcomText = await capturedBlobs[0]!.text();
    const parsed = parseGedcomText(gedcomText);
    expect(parsed.snotes.size).toBe(2);
    expect(gedcomText).toContain('0 @N1@ SNOTE The Alder Mill Years');
    expect(gedcomText).toContain('0 @N2@ SNOTE William Alder Biography');
    expect(gedcomText).toContain('1 SOUR @S1@');
  });

  it('triggerPersonGedcomDownload includes person biographies, shared stories, and SOUR citations', async () => {
    const { siteConfig, bundle, placesById, sourcesById } = createArchiveFixture();
    const capturedBlobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) {
        capturedBlobs.push(obj);
      }
      return 'blob:mock-person-gedcom';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const william = bundle.people.find((p) => p.id === 'per_william')!;
    triggerPersonGedcomDownload({
      person: william,
      bundle,
      placesById,
      sourcesById,
      siteConfig,
    });

    expect(capturedBlobs).toHaveLength(1);
    const gedcomText = await capturedBlobs[0]!.text();
    const parsed = parseGedcomText(gedcomText);
    expect(parsed.indis.size).toBe(1);
    expect(parsed.snotes.size).toBe(2);
    const indi = parsed.indis.get('@I1@');
    expect(indi?.snotes).toEqual(['@N1@', '@N2@']);
    expect(parsed.snotes.get('@N1@')?.text).toContain('William Alder Biography');
    expect(parsed.snotes.get('@N1@')?.sources).toEqual(['@S1@']);
    expect(parsed.snotes.get('@N2@')?.text).toContain('The Alder Mill Years');
  });

  it('parseRawDirectoryParams and exportFilteredGedcom cover empty, single-relative, photo/query filter, and singular narrative branches', async () => {
    expect(parseRawDirectoryParams(new URLSearchParams())).toEqual({
      urlQuery: '',
      rawView: 'generation',
      rawBranch: 'all',
      onlyWithPhotos: false,
    });
    expect(parseRawDirectoryParams(new URLSearchParams('q=alder&view=az&branch=primary&photos=1'))).toEqual({
      urlQuery: 'alder',
      rawView: 'az',
      rawBranch: 'primary',
      onlyWithPhotos: true,
    });
    expect(parseRawDirectoryParams(new URLSearchParams('photos=true')).onlyWithPhotos).toBe(true);

    const { siteConfig, bundle, placesById, sourcesById } = createArchiveFixture();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-gedcom-extra');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const emptyModel = buildPeopleDirectoryModel({
      bundle,
      siteConfig,
      placesById,
      filter: {
        view: 'az',
        branch: 'all',
        onlyWithPhotos: true,
        query: 'nonexistent',
      },
    });
    expect(
      await exportFilteredGedcom({
        bundle,
        model: emptyModel,
        siteConfig,
        placesById,
        sourcesById,
        branch: 'all',
        activeBranchLabel: null,
        onlyWithPhotos: true,
        query: 'nonexistent',
        view: 'az',
      })
    ).toBeNull();

    // Single person with 1 narrative + activeBranchLabel + onlyWithPhotos + query
    const oneNarrativeBundle = {
      ...bundle,
      narratives: (bundle.narratives ?? []).slice(0, 1),
    };
    const oneModel = buildPeopleDirectoryModel({
      bundle: oneNarrativeBundle,
      siteConfig,
      placesById,
      filter: {
        view: 'az',
        branch: 'primary',
        onlyWithPhotos: false,
        query: 'William',
      },
    });
    const status = await exportFilteredGedcom({
      bundle: oneNarrativeBundle,
      model: oneModel,
      siteConfig,
      placesById,
      sourcesById,
      branch: 'primary',
      activeBranchLabel: 'Alder Line',
      onlyWithPhotos: true,
      query: 'William',
      view: 'az',
    });
    expect(status).toBe('Exported 1 relative and 1 narrative to GEDCOM 7.0');
  });
});
