import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
  serializeEventsYaml,
  serializeKinloomConfigYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const resolveEffectiveLivingSpy = vi.fn();
const compileLivingNameMatcherSpy = vi.fn();
let runVerifyCommand: typeof import('../verify.js')['runVerifyCommand'];
let scanPublicLivingNames: typeof import('../verify.js')['scanPublicLivingNames'];
let runDualCompileCheckWithArtifacts: typeof import('./checks.js')['runDualCompileCheckWithArtifacts'];

beforeAll(async () => {
  vi.resetModules();
  vi.doMock('@kinloom/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@kinloom/core')>();
    resolveEffectiveLivingSpy.mockImplementation(actual.resolveEffectiveLiving);
    compileLivingNameMatcherSpy.mockImplementation(actual.compileLivingNameMatcher);
    return {
      ...actual,
      resolveEffectiveLiving: resolveEffectiveLivingSpy,
      compileLivingNameMatcher: compileLivingNameMatcherSpy,
    };
  });
  const verifyModule = await import('../verify.js');
  const checksModule = await import('./checks.js');
  runVerifyCommand = verifyModule.runVerifyCommand;
  scanPublicLivingNames = verifyModule.scanPublicLivingNames;
  runDualCompileCheckWithArtifacts = checksModule.runDualCompileCheckWithArtifacts;
});

afterAll(() => {
  vi.doUnmock('@kinloom/core');
  vi.resetModules();
});

const tempDirs: string[] = [];

afterEach(async () => {
  resolveEffectiveLivingSpy.mockClear();
  compileLivingNameMatcherSpy.mockClear();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('runVerifyCommand privacy context and LivingNameMatcher reuse', () => {
  it('reuses living classification and CompiledLivingNameMatcher from runDualCompileCheckWithArtifacts inside scanPublicLivingNames', async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-verify-privacy-reuse-'));
    tempDirs.push(repoDir);

    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(dataDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });

    const config = parseKinloomConfig({
      site: {
        title: 'Privacy Reuse Verify Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_VERIFY',
      },
      theme: { accent: '#2F5245' },
      branches: [{ id: 'alder', label: 'Alder Line', surnames: ['Alder'] }],
      privacy: { referenceYear: 2026 },
    });
    await writeFile(path.join(repoDir, 'kinloom.config.yaml'), serializeKinloomConfigYaml(config), 'utf8');

    const people: RawPerson[] = [
      {
        id: 'per_dec',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1850',
        death_edtf: '1920',
        portrait_url: null,
      },
      {
        id: 'per_liv_derived',
        slug: 'jordan-taylor-alder',
        full_name: 'Jordan Taylor Alder',
        given_name: 'Jordan Taylor',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1992-05-01',
        death_edtf: '',
        portrait_url: null,
      },
      {
        id: 'per_liv_unicode',
        slug: 'asa-linnea-ostrom',
        full_name: 'Åsa Linnea Öström',
        given_name: 'Åsa Linnea',
        surname: 'Öström',
        alt_names: [],
        sex: 'F',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1990-04-12',
        death_edtf: '',
        portrait_url: null,
      },
    ];
    const sources: SourceRecord[] = [
      {
        id: 'src_1880',
        citation: '1880 Federal Census (historical record)',
        source_type: 'census',
      },
    ];
    const events: RawEvent[] = [
      {
        id: 'evt_modern_leak',
        title: 'Modern reunion note',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'milestone',
        edtf_date: '2015-07-04',
        place_id: 'plc_oak',
        summary: 'Mentions derived names Jordan Alder and Åsa Öström.',
        participants: [{ person_id: 'per_dec', role: 'principal' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
    ];

    await writeFile(path.join(dataDir, 'people.yaml'), serializePeopleYaml(people), 'utf8');
    await writeFile(
      path.join(dataDir, 'places.yaml'),
      serializePlacesYaml([
        {
          id: 'plc_oak',
          slug: 'oak-town',
          name: 'Oak Town',
          full_name: 'Oak Town, Ohio, USA',
          place_type: 'town',
          parent_id: null,
          lat: 40.2,
          lng: -82.8,
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml(sources), 'utf8');
    await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml(events), 'utf8');
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    resolveEffectiveLivingSpy.mockClear();
    compileLivingNameMatcherSpy.mockClear();

    const result = await runVerifyCommand({ repoDir, json: true, plugins: [] });

    // CLI verify must not rebuild CompiledLivingNameMatcher or re-run resolveEffectiveLiving across all people in scanPublicLivingNames.
    expect(compileLivingNameMatcherSpy).not.toHaveBeenCalled();
    // Only pronunciation-checks.ts inspects non-living people (`per_dec`); scanPublicLivingNames skips all 3 people.
    expect(resolveEffectiveLivingSpy).toHaveBeenCalledTimes(1);

    // Still catches both ASCII derived First Surname and Unicode derived First Surname leaks.
    expect(result.checks.livingNames.ok).toBe(false);
    expect(result.checks.livingNames.hits).toEqual([
      { location: 'event:evt_modern_leak:summary', match: 'Jordan Alder' },
      { location: 'event:evt_modern_leak:summary', match: 'Åsa Öström' },
    ]);
  });

  it('produces identical scanPublicLivingNames results with precomputed context vs standalone fallback across edge cases', () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Parity Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_PARITY',
      },
      branches: [{ id: 'alder', label: 'Alder Line', surnames: ['Alder'] }],
      privacy: { referenceYear: 2026 },
    });

    const people: RawPerson[] = [
      {
        id: 'per_dec_namesake',
        slug: 'arthur-henry-alder',
        full_name: 'Arthur Henry Alder',
        given_name: 'Arthur Henry',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        birth_edtf: '1845',
        death_edtf: '1915',
        portrait_url: null,
      },
      {
        id: 'per_liv_namesake',
        slug: 'arthur-james-alder',
        full_name: 'Arthur James Alder',
        given_name: 'Arthur James',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'collateral',
        birth_edtf: '1991',
        death_edtf: '',
        portrait_url: null,
      },
      {
        id: 'per_liv_unicode',
        slug: 'asa-linnea-ostrom',
        full_name: 'Åsa Linnea Öström',
        given_name: 'Åsa Linnea',
        surname: 'Öström',
        alt_names: [],
        sex: 'F',
        is_living: false, // Undated death + 1994 birth => effectively living
        lineage_group: 'collateral',
        birth_edtf: '1994',
        death_edtf: '',
        portrait_url: null,
      },
    ];

    const events: RawEvent[] = [
      {
        id: 'evt_old',
        title: 'Historical record',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'census',
        edtf_date: '1880',
        place_id: null,
        summary: 'Lists Arthur Alder and Åsa Öström in 1880.',
        participants: [{ person_id: 'per_dec_namesake', role: 'principal' }],
        sources: [],
      },
      {
        id: 'evt_recent',
        title: 'Recent note',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'milestone',
        edtf_date: '2018',
        place_id: null,
        summary:
          'Deceased namesake Arthur Alder is ignored, while Åsa Öström and Arthur James Alder are flagged.',
        participants: [{ person_id: 'per_dec_namesake', role: 'principal' }],
        sources: [],
      },
    ];

    const artifacts = runDualCompileCheckWithArtifacts({
      people,
      events,
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      enrichments: [],
      siteConfig,
    });

    resolveEffectiveLivingSpy.mockClear();
    compileLivingNameMatcherSpy.mockClear();

    const withPrecomputed = scanPublicLivingNames({
      people,
      events,
      sources: [],
      media: [],
      narratives: [],
      privacy: siteConfig.privacy,
      precomputedPublicNarratives: artifacts.publicNarratives,
      precomputedPublicMedia: artifacts.publicMedia ?? [],
      precomputedLivingIds: artifacts.publicLivingIds,
      precomputedLivingNameMatcher: artifacts.publicLivingNameMatcher,
    });
    expect(resolveEffectiveLivingSpy).not.toHaveBeenCalled();
    expect(compileLivingNameMatcherSpy).not.toHaveBeenCalled();

    const withOnlyIds = scanPublicLivingNames({
      people,
      events,
      sources: [],
      media: [],
      narratives: [],
      privacy: siteConfig.privacy,
      precomputedLivingIds: artifacts.publicLivingIds,
    });
    expect(resolveEffectiveLivingSpy).not.toHaveBeenCalled();
    expect(compileLivingNameMatcherSpy).toHaveBeenCalledTimes(1);

    resolveEffectiveLivingSpy.mockClear();
    compileLivingNameMatcherSpy.mockClear();

    const standalone = scanPublicLivingNames({
      people,
      events,
      sources: [],
      media: [],
      narratives: [],
      privacy: siteConfig.privacy,
    });
    expect(resolveEffectiveLivingSpy).toHaveBeenCalledTimes(people.length);
    expect(compileLivingNameMatcherSpy).toHaveBeenCalledTimes(1);

    expect(withPrecomputed).toEqual(standalone);
    expect(withOnlyIds).toEqual(standalone);
    expect(withPrecomputed).toEqual({
      ok: false,
      hits: [
        { location: 'event:evt_recent:summary', match: 'Arthur James Alder' },
        { location: 'event:evt_recent:summary', match: 'Åsa Öström' },
      ],
    });
  });
});
