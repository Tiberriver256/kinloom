import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Place,
  parseKinloomConfigYaml,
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
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../cli.js';
import { EXIT_ERROR, EXIT_OK } from '../../errors.js';
import {
  analyzePortraitMediaHygiene,
  classifyNonPersonMediaSubject,
  formatMediaAuditTextReport,
  isObituarySourceRecord,
  type OpsIo,
  obituaryCitationOmitsLiving,
  runMediaAuditCommand,
  runVerifyCommand,
} from './index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  delete process.env['KINLOOM_TELEMETRY_FILE'];
  delete process.env['KINLOOM_TELEMETRY_PARENT'];
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function createCaptureIo(): { io: OpsIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    stdout,
    stderr,
  };
}

function makePerson(overrides: Partial<RawPerson> & { id: string; full_name: string }): RawPerson {
  const parts = overrides.full_name.split(' ');
  const given = overrides.given_name ?? parts[0] ?? 'Alex';
  const surname = overrides.surname ?? parts.at(-1) ?? 'Garcia';
  return {
    slug: overrides.slug ?? overrides.id.replace(/^per_/, '').replaceAll('_', '-'),
    given_name: given,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'alder',
    birth_edtf: '1880-01-01',
    death_edtf: '1950-01-01',
    portrait_url: null,
    ...overrides,
  };
}

function makeMedia(
  overrides: Partial<MediaItem> & { id: string; kind: MediaItem['kind']; file: string; caption: string }
): MediaItem {
  return {
    ...overrides,
  };
}

function makeSiteConfig(stripLivingPortraits = true): KinloomSiteConfig {
  return parseKinloomConfigYaml(
    serializeKinloomConfigYaml({
      schemaVersion: 1,
      site: {
        title: 'Alder Historical Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        footerCredit: 'Built with Kinloom',
      },
      theme: { accent: '#7A4612' },
      defaultBranchId: 'alder',
      branches: [
        {
          id: 'alder',
          label: 'Alder Line',
          surnames: ['Jones', 'Garcia', 'Wei'],
          lineageGroups: ['ancestor', 'descendant', 'extended'],
          supportsDirectMode: true,
        },
      ],
      lineageSections: [],
      featuredKinshipPairs: [],
      migrationEras: [],
      mapDefaults: { centerLat: 40.0, centerLng: -83.0, zoom: 5, minSpanDeg: 1.2 },
      privacy: {
        livingCutoffYears: 101,
        referenceYear: 2026,
        privateModeShowsBirthYear: true,
        privateModeShowsBirthDate: false,
        stripLivingPortraits,
        stripLivingResidenceSpans: true,
        markGedcomLivingConfidential: true,
      },
    })
  );
}

const MINIMAL_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

async function createArchiveRepo(params: {
  people: RawPerson[];
  media: MediaItem[];
  kinship?: KinshipEdge[];
  sources?: SourceRecord[];
  events?: RawEvent[];
  narratives?: Narrative[];
  stripLivingPortraits?: boolean;
  configLocation?: 'root' | 'data' | 'none';
}): Promise<string> {
  const repoDir = await makeTempDir('kinloom-portrait-audit-');
  const dataDir = path.join(repoDir, 'data');
  const mediaDir = path.join(repoDir, 'media');
  await mkdir(dataDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });

  const mediaFiles = new Set<string>();
  for (const item of params.media) {
    if (item.file.startsWith('/media/')) {
      mediaFiles.add(item.file.slice('/media/'.length));
    }
  }
  for (const person of params.people) {
    if (person.portrait_url?.startsWith('/media/')) {
      mediaFiles.add(person.portrait_url.slice('/media/'.length));
    }
  }
  for (const rel of mediaFiles) {
    const abs = path.join(mediaDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, MINIMAL_JPEG);
  }

  const places: Place[] = [
    {
      id: 'plc_cedar_town',
      slug: 'cedar-town',
      name: 'Cedar Town',
      full_name: 'Cedar Town, Ohio, United States',
      place_type: 'town',
      parent_id: null,
      lat: 40.1,
      lng: -82.9,
    },
  ];

  const cfgLocation = params.configLocation ?? 'root';
  const cfgYaml = serializeKinloomConfigYaml(makeSiteConfig(params.stripLivingPortraits ?? true));
  if (cfgLocation === 'root') {
    await writeFile(path.join(repoDir, 'kinloom.config.yaml'), cfgYaml, 'utf8');
  } else if (cfgLocation === 'data') {
    await writeFile(path.join(dataDir, 'kinloom.config.yaml'), cfgYaml, 'utf8');
  }

  await writeFile(path.join(dataDir, 'people.yaml'), serializePeopleYaml(params.people), 'utf8');
  await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml(places), 'utf8');
  await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml(params.sources ?? []), 'utf8');
  await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml(params.events ?? []), 'utf8');
  await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml(params.kinship ?? []), 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml(params.media), 'utf8');
  await writeFile(
    path.join(dataDir, 'narratives.yaml'),
    serializeNarrativesYaml(params.narratives ?? []),
    'utf8'
  );

  return repoDir;
}

describe('classifyNonPersonMediaSubject false-positive resistance and detection', () => {
  it('flags inanimate places, buildings, objects, documents, and gravestones accurately', () => {
    expect(
      classifyNonPersonMediaSubject({
        file: '/media/place-first-church.jpg',
        caption: 'First Methodist Church, Cedar Town, 1904',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'place_or_building',
      matchedIn: 'file',
      token: 'place',
    });

    expect(
      classifyNonPersonMediaSubject({
        file: '/media/img_042.jpg',
        caption: 'Cedar County Courthouse, ca. 1910',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'place_or_building',
      matchedIn: 'caption',
      token: 'Courthouse',
    });

    expect(
      classifyNonPersonMediaSubject({
        file: '/media/img_043.jpg',
        caption: 'Bronze watch fob engraved 1908',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'object_or_artifact',
      matchedIn: 'caption',
      token: 'watch fob',
    });

    expect(
      classifyNonPersonMediaSubject({
        file: '/media/veteran-star-marker.jpg',
        caption: 'GAR veteran star marker',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'object_or_artifact',
      matchedIn: 'file',
      token: 'veteran-star',
    });

    expect(
      classifyNonPersonMediaSubject({
        file: '/media/img_044.jpg',
        caption: 'Newspaper clipping from the Cedar Chronicle, 1918',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'document_or_record',
      matchedIn: 'caption',
      token: 'Newspaper clipping',
    });

    expect(
      classifyNonPersonMediaSubject({
        file: '/media/headstone-sidney-jones.jpg',
        caption: 'Granite headstone of Sidney Jones',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'gravestone_or_headstone',
      matchedIn: 'file',
      token: 'headstone',
    });

    // Headstone is allowed when includeHeadstones is false (portrait_url fallback policy).
    expect(
      classifyNonPersonMediaSubject({
        file: '/media/headstone-sidney-jones.jpg',
        caption: 'Granite headstone of Sidney Jones',
        includeHeadstones: false,
      })
    ).toBeNull();

    // Unmarked cemetery lawn is still caught even when includeHeadstones is false.
    expect(
      classifyNonPersonMediaSubject({
        file: '/media/cemetery-lawn-section-b.jpg',
        caption: 'Unmarked cemetery lawn in Section B',
        includeHeadstones: false,
      })
    ).toEqual({
      subjectKind: 'place_or_building',
      matchedIn: 'file',
      token: 'cemetery-lawn',
    });

    // Studio cabinet-card portrait whose photographer imprint mentions Main Street is a real portrait.
    expect(
      classifyNonPersonMediaSubject({
        file: '/media/photos/eliza-smith-portrait-c1891.jpg',
        caption: 'Eliza Smith at about age three, cropped from a studio cabinet card made at 120 Main Street',
        includeHeadstones: true,
      })
    ).toBeNull();

    // Explicit inanimate subject cue overrides generic words.
    expect(
      classifyNonPersonMediaSubject({
        file: '/media/img_045.jpg',
        caption: 'Exterior view of the historic hotel lobby built in 1898',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'place_or_building',
      matchedIn: 'caption',
      token: 'Exterior view',
    });

    // Empty file path does not crash.
    expect(
      classifyNonPersonMediaSubject({
        file: '   ',
        caption: 'Grand river dike at flood stage, 1924',
        includeHeadstones: true,
      })
    ).toEqual({
      subjectKind: 'place_or_building',
      matchedIn: 'caption',
      token: 'river',
    });
  });

  it('does not false-positive on genuine portraits and family photos mentioning a setting or attire', () => {
    const genuineCaptions = [
      {
        file: '/media/portrait-sidney-jones.jpg',
        caption: 'Studio portrait of Sidney Jones outside rural home, ca. 1912',
      },
      {
        file: '/media/portrait-alex-garcia.jpg',
        caption: 'Outdoor portrait of Alex Garcia in front of First Baptist Church',
      },
      {
        file: '/media/family-zhang-depot.jpg',
        caption: 'Zhang Wei seated outside the train depot with relatives, 1922',
      },
      {
        file: '/media/family-morgan-river.jpg',
        caption: 'Morgan Lee standing beside the Cedar River with family, 1930',
      },
      {
        file: '/media/portrait-taylor-medal.jpg',
        caption: 'Taylor Brooks wearing veteran medal in dress uniform, 1919',
      },
      {
        file: '/media/portrait-sidney-bible.jpg',
        caption: 'Portrait of Sidney Jones holding family bible, ca. 1895',
      },
      {
        file: '/media/family-courthouse-steps.jpg',
        caption: 'Sidney Jones and Alex Garcia outside Cedar County Courthouse',
      },
      {
        file: '/media/portrait-child-white-house.jpg',
        caption: 'Portrait of young Taylor Brooks taken shortly before his death at the White House',
      },
      {
        file: '/media/example-obituary-portrait.jpg',
        caption: 'Sidney Jones, ca. 1990',
      },
      {
        file: '/media/example-obit-portrait.jpg',
        caption: 'Obituary portrait of Alex Garcia',
      },
      {
        file: '/media/portrait-obituary.jpg',
        caption: 'Portrait from obituary of Zhang Wei',
      },
      {
        file: '/media/portrait-from-obituary.jpg',
        caption: '',
      },
      {
        file: '/media/example-obituary_photo.jpg',
        caption: 'Morgan Lee',
      },
      {
        file: '/media/example-obit-headshot.jpg',
        caption: 'Headshot from obituary of Taylor Brooks',
      },
      {
        file: '/media/example-obituary.jpg',
        caption: 'Obituary portrait of Sidney Jones',
      },
    ];

    for (const sample of genuineCaptions) {
      expect(
        classifyNonPersonMediaSubject({
          file: sample.file,
          caption: sample.caption,
          includeHeadstones: true,
        }),
        `Unexpected false positive for: ${sample.file} (${sample.caption})`
      ).toBeNull();
    }
  });

  it('still flags obituary clippings, scans, notices, text files, and plain obituary filenames without portrait cues', () => {
    const nonPortraitObituaries = [
      {
        file: '/media/example-obituary.jpg',
        caption: 'Obituary of Sidney Jones, 1994',
        expectedToken: 'obituary',
      },
      {
        file: '/media/example-obituary-clipping.jpg',
        caption: 'Newspaper obituary clipping for Alex Garcia',
        expectedToken: 'clipping',
      },
      {
        file: '/media/example-obit-scan.jpg',
        caption: 'Scan of obituary notice',
        expectedToken: 'scan',
      },
      {
        file: '/media/example-obit-notice.jpg',
        caption: 'Death notice for Zhang Wei',
        expectedToken: 'obit',
      },
      {
        file: '/media/example-obit-notice-photo.jpg',
        caption: 'Photo of obituary notice for Zhang Wei',
        expectedToken: 'obit',
      },
      {
        file: '/media/example-obituary-text.jpg',
        caption: 'Obituary text for Morgan Lee',
        expectedToken: 'obituary',
      },
    ];

    for (const sample of nonPortraitObituaries) {
      expect(
        classifyNonPersonMediaSubject({
          file: sample.file,
          caption: sample.caption,
          includeHeadstones: false,
        }),
        `Expected document_or_record for: ${sample.file}`
      ).toEqual({
        subjectKind: 'document_or_record',
        matchedIn: 'file',
        token: sample.expectedToken,
      });
    }
  });
});

describe('analyzePortraitMediaHygiene behavioral checks', () => {
  it('allows own headstone and shared couple headstones as portrait_url fallbacks while flagging real-photo upgrade opportunities', () => {
    const people = [
      makePerson({
        id: 'per_sidney',
        full_name: 'Sidney Jones',
        portrait_url: '/media/headstone-couple-jones.jpg',
      }),
      makePerson({
        id: 'per_alex',
        full_name: 'Alex Garcia',
        portrait_url: '/media/headstone-couple-jones.jpg',
      }),
      makePerson({
        id: 'per_zhang',
        full_name: 'Zhang Wei',
        portrait_url: '/media/headstone-zhang-wei.jpg',
      }),
      makePerson({
        id: 'per_morgan',
        full_name: 'Morgan Lee',
        portrait_url: '/media/headstone-uncatalogued-morgan.jpg',
      }),
    ];

    const media: MediaItem[] = [
      makeMedia({
        id: 'med_couple_headstone',
        kind: 'headstone',
        person_ids: ['per_sidney', 'per_alex'],
        file: '/media/headstone-couple-jones.jpg',
        caption: 'Shared granite headstone of Sidney Jones and Alex Garcia',
      }),
      makeMedia({
        id: 'med_zhang_headstone',
        kind: 'headstone',
        person_id: 'per_zhang',
        file: '/media/headstone-zhang-wei.jpg',
        caption: 'Headstone of Zhang Wei in Cedar Cemetery',
      }),
      makeMedia({
        id: 'med_zhang_portrait',
        kind: 'portrait',
        person_id: 'per_zhang',
        file: '/media/portrait-zhang-wei.jpg',
        caption: 'Studio portrait of Zhang Wei, ca. 1915',
      }),
      // Mislabeled church portrait for Sidney should NOT trigger a bogus headstone upgrade suggestion.
      makeMedia({
        id: 'med_sidney_mislabeled_church',
        kind: 'portrait',
        person_id: 'per_sidney',
        file: '/media/place-first-church.jpg',
        caption: 'First Baptist Church sanctuary, 1902',
      }),
    ];

    const result = analyzePortraitMediaHygiene({
      people,
      media,
      kinship: [],
      sources: [],
      referenceYear: 2026,
    });

    expect(result.ok).toBe(true);
    expect(result.strictOk).toBe(false);
    expect(result.counts).toEqual({
      non_person_portrait_url: 0,
      portrait_url_person_mismatch: 0,
      headstone_portrait_has_real_photo: 1,
      non_person_family_photo: 1,
      multi_person_solo_portrait: 0,
      living_portrait_assigned: 0,
      obituary_descendant_gap: 0,
    });

    const upgrade = result.warnings.find((w) => w.category === 'headstone_portrait_has_real_photo');
    expect(upgrade).toEqual(
      expect.objectContaining({
        entityId: 'per_zhang',
        personId: 'per_zhang',
        mediaId: 'med_zhang_headstone',
        candidateMediaIds: ['med_zhang_portrait'],
      })
    );
  });

  it('catches non_person_portrait_url, portrait_url_person_mismatch, non_person_family_photo, multi_person_solo_portrait, and living_portrait_assigned', () => {
    const people = [
      makePerson({
        id: 'per_milestone_avatar',
        full_name: 'Sidney Jones',
        portrait_url: '/media/place-old-depot.jpg',
      }),
      makePerson({
        id: 'per_scan_avatar',
        full_name: 'Alex Garcia',
        portrait_url: '/media/scan-1900-census.jpg',
      }),
      makePerson({
        id: 'per_fob_avatar',
        full_name: 'Zhang Wei',
        portrait_url: '/media/watch-fob-1908.jpg',
      }),
      makePerson({
        id: 'per_uncatalogued_river',
        full_name: 'Morgan Lee',
        portrait_url: '/media/river-dike-1924.jpg',
      }),
      makePerson({
        id: 'per_wrong_headstone',
        full_name: 'Taylor Brooks',
        portrait_url: '/media/headstone-other-person.jpg',
      }),
      makePerson({
        id: 'per_other',
        full_name: 'Robin Shaw',
        portrait_url: '/media/headstone-other-person.jpg',
      }),
      makePerson({
        id: 'per_living_secret',
        full_name: 'Casey Private Living',
        is_living: true,
        birth_edtf: '1994',
        death_edtf: '',
        portrait_url: '/media/portrait-living-casey.jpg',
      }),
    ];

    const media: MediaItem[] = [
      makeMedia({
        id: 'med_old_depot',
        kind: 'milestone',
        person_id: 'per_milestone_avatar',
        file: '/media/place-old-depot.jpg',
        caption: 'Cedar Town railroad depot, 1905',
      }),
      makeMedia({
        id: 'med_census_scan',
        kind: 'record_scan',
        person_id: 'per_scan_avatar',
        file: '/media/scan-1900-census.jpg',
        caption: '1900 U.S. Federal Census sheet 4A',
      }),
      makeMedia({
        id: 'med_watch_fob',
        kind: 'family_photo',
        person_id: 'per_fob_avatar',
        file: '/media/watch-fob-1908.jpg',
        caption: 'Engraved bronze watch fob, 1908',
      }),
      makeMedia({
        id: 'med_other_headstone',
        kind: 'headstone',
        person_id: 'per_other',
        file: '/media/headstone-other-person.jpg',
        caption: 'Headstone of Robin Shaw',
      }),
      makeMedia({
        id: 'med_mislabeled_headstone',
        kind: 'family_photo',
        person_id: 'per_other',
        file: '/media/gravestone-robin.jpg',
        caption: 'Gravestone marker in Oak Hill Cemetery',
      }),
      makeMedia({
        id: 'med_mislabeled_census',
        kind: 'family_photo',
        person_id: 'per_other',
        file: '/media/img_901.jpg',
        caption: '1910 Census Schedule I enumeration sheet',
      }),
      makeMedia({
        id: 'med_multi_portrait',
        kind: 'portrait',
        person_ids: ['per_milestone_avatar', 'per_scan_avatar'],
        file: '/media/portrait-two-people.jpg',
        caption: 'Studio portrait of Sidney Jones and Alex Garcia',
      }),
      makeMedia({
        id: 'med_living_portrait',
        kind: 'portrait',
        person_id: 'per_living_secret',
        file: '/media/portrait-living-casey.jpg',
        caption: 'Portrait fixture',
      }),
    ];

    const result = analyzePortraitMediaHygiene({
      people,
      media,
      kinship: [],
      sources: [],
      privacy: { stripLivingPortraits: true, referenceYear: 2026 },
    });

    expect(result.ok).toBe(false);
    expect(result.counts).toEqual({
      non_person_portrait_url: 4,
      portrait_url_person_mismatch: 1,
      headstone_portrait_has_real_photo: 0,
      non_person_family_photo: 3,
      multi_person_solo_portrait: 1,
      living_portrait_assigned: 1,
      obituary_descendant_gap: 0,
    });

    // Living-person finding must NOT leak the living person's name.
    const livingFinding = result.errors.find((e) => e.category === 'living_portrait_assigned');
    expect(livingFinding?.entityId).toBe('per_living_secret');
    expect(livingFinding?.message).not.toContain('Casey Private Living');

    // Disabling stripLivingPortraits permits living portraits without raising living_portrait_assigned.
    const privateAllowed = analyzePortraitMediaHygiene({
      people: [people[6]!],
      media: [media[7]!],
      kinship: [],
      sources: [],
      privacy: { stripLivingPortraits: false, referenceYear: 2026 },
    });
    expect(privateAllowed.ok).toBe(true);
    expect(privateAllowed.counts.living_portrait_assigned).toBe(0);
  });

  it('allows obituary-portrait media with zero errors or warnings while still flagging obituary-clipping and plain obituary portrait_url', () => {
    const cleanObituaryPortrait = analyzePortraitMediaHygiene({
      people: [
        makePerson({
          id: 'per_sidney',
          full_name: 'Sidney Jones',
          portrait_url: '/media/example-obituary-portrait.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_sidney_obit_portrait',
          kind: 'portrait',
          person_id: 'per_sidney',
          file: '/media/example-obituary-portrait.jpg',
          caption: 'Obituary portrait of Sidney Jones, 1974',
        }),
      ],
      kinship: [],
      sources: [],
      referenceYear: 2026,
    });

    expect(cleanObituaryPortrait.ok).toBe(true);
    expect(cleanObituaryPortrait.strictOk).toBe(true);
    expect(cleanObituaryPortrait.errors).toEqual([]);
    expect(cleanObituaryPortrait.warnings).toEqual([]);

    const flaggedObituaryDocs = analyzePortraitMediaHygiene({
      people: [
        makePerson({
          id: 'per_alex',
          full_name: 'Alex Garcia',
          portrait_url: '/media/example-obituary-clipping.jpg',
        }),
        makePerson({
          id: 'per_zhang',
          full_name: 'Zhang Wei',
          portrait_url: '/media/example-obituary.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_alex_obit_clipping',
          kind: 'portrait',
          person_id: 'per_alex',
          file: '/media/example-obituary-clipping.jpg',
          caption: 'Newspaper obituary clipping for Alex Garcia',
        }),
        makeMedia({
          id: 'med_zhang_obit_plain',
          kind: 'portrait',
          person_id: 'per_zhang',
          file: '/media/example-obituary.jpg',
          caption: 'Obituary of Zhang Wei',
        }),
      ],
      kinship: [],
      sources: [],
      referenceYear: 2026,
    });

    expect(flaggedObituaryDocs.ok).toBe(false);
    expect(flaggedObituaryDocs.counts.non_person_portrait_url).toBe(2);
    expect(flaggedObituaryDocs.errors.map((e) => ({ entityId: e.entityId, category: e.category }))).toEqual([
      { entityId: 'per_alex', category: 'non_person_portrait_url' },
      { entityId: 'per_zhang', category: 'non_person_portrait_url' },
    ]);
  });

  it('flags modern obituary descendant gaps (>= 1980) while skipping pre-1980 decedents and covered families', () => {
    expect(
      isObituarySourceRecord({
        id: 'src_obit_1995',
        citation: 'Cedar Daily News, 14 March 1995',
        source_type: 'newspaper',
      })
    ).toBe(true);
    expect(obituaryCitationOmitsLiving('Obituary omits all living survivors.')).toBe(true);
    expect(obituaryCitationOmitsLiving('Living children withheld for privacy.')).toBe(true);
    expect(obituaryCitationOmitsLiving('Survived by two daughters.')).toBe(false);

    const people = [
      makePerson({
        id: 'per_omits_survivors',
        full_name: 'Sidney Jones',
        birth_edtf: '1918',
        death_edtf: '1994-06-10',
      }),
      makePerson({
        id: 'per_zero_children',
        full_name: 'Alex Garcia',
        birth_edtf: '1922',
        death_edtf: '2003-11-02',
      }),
      makePerson({
        id: 'per_covered_modern',
        full_name: 'Zhang Wei',
        birth_edtf: '1920',
        death_edtf: '1999-05-01',
      }),
      makePerson({
        id: 'per_historic_1975',
        full_name: 'Morgan Lee',
        birth_edtf: '1900',
        death_edtf: '1975-08-20',
      }),
      makePerson({
        id: 'per_child_1',
        full_name: 'Jordan Jones',
        is_living: true,
        birth_edtf: '1950',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_child_2',
        full_name: 'Robin Wei',
        is_living: true,
        birth_edtf: '1952',
        death_edtf: '',
      }),
      makePerson({
        id: 'per_narrative_obit',
        full_name: 'Taylor Brooks',
        birth_edtf: '1925',
        death_edtf: '2010-01-15',
      }),
    ];

    const sources: SourceRecord[] = [
      {
        id: 'src_sidney_obituary',
        citation: 'Cedar Gazette obituary for Sidney Jones (June 1994); note omits all living survivors.',
        source_type: 'obituary',
      },
      {
        id: 'src_alex_death_notice',
        citation: 'Death notice for Alex Garcia, Valley Times, November 2003.',
        source_type: 'newspaper',
      },
      {
        id: 'src_zhang_obituary',
        citation: 'Valley Times obituary for Zhang Wei, May 1999.',
        source_type: 'obituary',
      },
      {
        id: 'src_morgan_obituary_1975',
        citation: 'Cedar Gazette obituary for Morgan Lee, August 1975 (omits living survivors).',
        source_type: 'obituary',
      },
      {
        id: 'src_taylor_obituary',
        citation: 'Cedar Times obituary, January 2010.',
        source_type: 'obituary',
      },
    ];

    const events: RawEvent[] = [
      {
        id: 'evt_sidney_death',
        title: 'Death of Sidney Jones',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1994-06-10',
        place_id: null,
        summary: 'Died in Cedar Town.',
        participants: [{ person_id: 'per_sidney_omits', role: 'subject' }],
        sources: [],
      },
      {
        id: 'evt_zhang_death',
        title: 'Death of Zhang Wei',
        scope: 'personal',
        event_kind: 'point_event',
        edtf_date: '1999-05-01',
        place_id: null,
        summary: 'Died in Cedar Town.',
        participants: [{ person_id: 'per_covered_modern', role: 'subject' }],
        sources: [{ source_id: 'src_zhang_obituary', confidence: 'high' }],
      },
    ];

    const media: MediaItem[] = [
      makeMedia({
        id: 'med_alex_obit_clipping',
        kind: 'record_scan',
        source_id: 'src_alex_death_notice',
        person_id: 'per_zero_children',
        file: '/media/scan-alex-obituary.jpg',
        caption: 'Newspaper obituary clipping for Alex Garcia',
      }),
    ];

    const narratives: Narrative[] = [
      {
        id: 'nar_taylor_bio',
        slug: 'taylor-brooks-bio',
        kind: 'biography',
        subject_person_id: 'per_narrative_obit',
        title: 'Taylor Brooks',
        body_md: 'Taylor Brooks lived in Cedar Town[^src_taylor_obituary].',
        person_ids: ['per_narrative_obit'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_taylor_obituary'],
      },
    ];

    // Sidney has 1 child recorded via `parent` edge, Zhang has 1 child recorded via `child` edge.
    const kinship: KinshipEdge[] = [
      { from: 'per_omits_survivors', to: 'per_child_1', relation: 'parent' },
      { from: 'per_child_2', to: 'per_covered_modern', relation: 'child' },
    ];

    const result = analyzePortraitMediaHygiene({
      people,
      media,
      kinship,
      sources,
      events,
      narratives,
      referenceYear: 2026,
    });

    expect(result.ok).toBe(true);
    expect(result.strictOk).toBe(true);
    expect(result.counts.obituary_descendant_gap).toBe(3);
    expect(result.advisories.map((a) => a.entityId)).toEqual([
      'per_narrative_obit',
      'per_omits_survivors',
      'per_zero_children',
    ]);
    expect(result.advisories.find((a) => a.entityId === 'per_omits_survivors')?.detail).toBe(
      'obituary citation notes omitted/withheld living survivors'
    );
    expect(result.advisories.find((a) => a.entityId === 'per_zero_children')?.recordedChildrenCount).toBe(0);
  });
});

describe('kinloom media audit and kinloom verify CLI integration', () => {
  it('runs kinloom media audit in text and --json modes, enforcing exit codes for errors, --strict warnings, and non-blocking advisories', async () => {
    // 1. Clean repo with only an advisory obituary gap -> exit 0 even with --strict.
    const advisoryRepo = await createArchiveRepo({
      configLocation: 'data',
      people: [
        makePerson({
          id: 'per_modern',
          full_name: 'Sidney Jones',
          birth_edtf: '1920',
          death_edtf: '1998-04-12',
          portrait_url: '/media/portrait-sidney.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_sidney_portrait',
          kind: 'portrait',
          person_id: 'per_modern',
          file: '/media/portrait-sidney.jpg',
          caption: 'Studio portrait of Sidney Jones',
        }),
      ],
      sources: [
        {
          id: 'src_sidney_obit',
          citation: 'Cedar Times obituary for Sidney Jones (omits all living survivors).',
          source_type: 'obituary',
        },
      ],
    });

    const advTextCap = createCaptureIo();
    expect(await runCli(['media', 'audit', '--repo', advisoryRepo, '--strict'], { io: advTextCap.io })).toBe(
      EXIT_OK
    );
    const advText = advTextCap.stdout.join('\n');
    expect(advText).toContain('Media audit [PASS]');
    expect(advText).toContain('Advisory obituary descendant gaps (1):');
    expect(advText).toContain('obituary_descendant_gap');

    const advJsonCap = createCaptureIo();
    expect(await runCli(['media', 'audit', '--repo', advisoryRepo, '--json'], { io: advJsonCap.io })).toBe(
      EXIT_OK
    );
    const advJson = JSON.parse(advJsonCap.stdout.join('\n')) as {
      ok: boolean;
      strictOk: boolean;
      privacyFilter: string;
      advisories: Array<{ entityId: string }>;
    };
    expect(advJson.ok).toBe(true);
    expect(advJson.strictOk).toBe(true);
    expect(advJson.privacyFilter).toBe('raw');
    expect(advJson.advisories).toHaveLength(1);
    expect(advJson.advisories[0]?.entityId).toBe('per_modern');

    // 2. Repo with warnings only (no kinloom.config.yaml) -> exit 0 default, exit 1 with --strict.
    const warnRepo = await createArchiveRepo({
      configLocation: 'none',
      people: [
        makePerson({
          id: 'per_alex',
          full_name: 'Alex Garcia',
          portrait_url: '/media/headstone-alex.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_alex_headstone',
          kind: 'headstone',
          person_id: 'per_alex',
          file: '/media/headstone-alex.jpg',
          caption: 'Headstone of Alex Garcia',
        }),
        makeMedia({
          id: 'med_alex_portrait',
          kind: 'portrait',
          person_id: 'per_alex',
          file: '/media/portrait-alex.jpg',
          caption: 'Portrait of Alex Garcia',
        }),
      ],
    });

    const warnDefaultCap = createCaptureIo();
    expect(await runCli(['media', 'audit', '--repo', warnRepo], { io: warnDefaultCap.io })).toBe(EXIT_OK);
    expect(warnDefaultCap.stdout.join('\n')).toContain('Media audit [WARN]');
    expect(warnDefaultCap.stdout.join('\n')).toContain('Warnings (1):');

    const warnStrictCap = createCaptureIo();
    expect(await runCli(['media', 'audit', '--repo', warnRepo, '--strict'], { io: warnStrictCap.io })).toBe(
      EXIT_ERROR
    );
    expect(warnStrictCap.stdout.join('\n')).toContain('Media audit [FAIL]');

    // 3. Repo with high-severity error -> exit 1 even without --strict.
    const errRepo = await createArchiveRepo({
      people: [
        makePerson({
          id: 'per_zhang',
          full_name: 'Zhang Wei',
          portrait_url: '/media/place-church.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_church',
          kind: 'milestone',
          person_id: 'per_zhang',
          file: '/media/place-church.jpg',
          caption: 'Old Methodist Church, 1901',
        }),
      ],
    });

    const errCap = createCaptureIo();
    expect(await runCli(['media', 'audit', '--repo', errRepo], { io: errCap.io })).toBe(EXIT_ERROR);
    expect(errCap.stdout.join('\n')).toContain('Media audit [FAIL]');
    expect(errCap.stdout.join('\n')).toContain('Errors (1):');
    expect(errCap.stdout.join('\n')).toContain('non_person_portrait_url');
  });

  it('integrates check 15 cleanly into kinloom verify with default warn and --strict-portrait-media / --strict failure', async () => {
    // Warning-only repo: passes default verify, fails --strict-portrait-media and --strict.
    const warnRepo = await createArchiveRepo({
      people: [
        makePerson({
          id: 'per_sidney',
          full_name: 'Sidney Jones',
          portrait_url: '/media/portrait-sidney.jpg',
        }),
        makePerson({
          id: 'per_alex',
          full_name: 'Alex Garcia',
          portrait_url: null,
        }),
      ],
      media: [
        makeMedia({
          id: 'med_sidney_portrait',
          kind: 'portrait',
          person_ids: ['per_sidney', 'per_alex'],
          file: '/media/portrait-sidney.jpg',
          caption: 'Studio portrait of Sidney Jones and Alex Garcia',
        }),
      ],
    });

    const defaultRes = await runVerifyCommand({ repoDir: warnRepo, plugins: [] });
    expect(defaultRes.ok).toBe(true);
    expect(defaultRes.checks.portraitMedia.counts.multi_person_solo_portrait).toBe(1);
    expect(defaultRes.rendered).toContain('15. Portrait & media hygiene: WARN | errors=0 warnings=1');

    const strictFlagCap = createCaptureIo();
    expect(
      await runCli(['verify', '--repo', warnRepo, '--strict-portrait-media', '--json'], {
        io: strictFlagCap.io,
      })
    ).toBe(EXIT_ERROR);
    const strictParsed = JSON.parse(strictFlagCap.stdout.join('\n')) as {
      ok: boolean;
      strictPortraitMedia: boolean;
      errors: string[];
    };
    expect(strictParsed.ok).toBe(false);
    expect(strictParsed.strictPortraitMedia).toBe(true);
    expect(strictParsed.errors.some((e) => e.includes('portrait-media(multi_person_solo_portrait)'))).toBe(
      true
    );

    const strictText = await runVerifyCommand({
      repoDir: warnRepo,
      strictPortraitMedia: true,
      plugins: [],
    });
    expect(strictText.ok).toBe(false);
    expect(strictText.rendered).toContain('15. Portrait & media hygiene: FAIL | errors=0 warnings=1');

    // Error repo: fails default verify without any strict flag.
    const errRepo = await createArchiveRepo({
      people: [
        makePerson({
          id: 'per_a',
          full_name: 'Sidney Jones',
          portrait_url: '/media/portrait-alex.jpg',
        }),
        makePerson({
          id: 'per_b',
          full_name: 'Alex Garcia',
          portrait_url: '/media/portrait-alex.jpg',
        }),
      ],
      media: [
        makeMedia({
          id: 'med_alex_portrait',
          kind: 'portrait',
          person_id: 'per_b',
          file: '/media/portrait-alex.jpg',
          caption: 'Studio portrait of Alex Garcia',
        }),
      ],
    });

    const errRes = await runVerifyCommand({ repoDir: errRepo, plugins: [] });
    expect(errRes.ok).toBe(false);
    expect(errRes.checks.portraitMedia.counts.portrait_url_person_mismatch).toBe(1);
    expect(errRes.rendered).toContain('15. Portrait & media hygiene: FAIL | errors=1 warnings=0');
  });

  it('smoke-tests examples/demo with zero false positives across all deceased portraits, family photos, headstones, milestones, and scans', async () => {
    const demoDir = path.resolve(process.cwd(), 'examples/demo');
    const result = await runMediaAuditCommand({ repoDir: demoDir, json: true });
    expect(result.counts).toEqual({
      non_person_portrait_url: 0,
      portrait_url_person_mismatch: 0,
      headstone_portrait_has_real_photo: 0,
      non_person_family_photo: 0,
      multi_person_solo_portrait: 0,
      // Intentional synthetic living privacy fixture p_jordan_mercer_living in examples/demo/data/people.yaml.
      living_portrait_assigned: 1,
      // Advisory lead: p_robert_todd_lincoln_beckwith (died 1985, obituary citation, 0 children).
      obituary_descendant_gap: 1,
    });
    expect(result.errors.map((e) => e.entityId)).toEqual(['p_jordan_mercer_living']);
    expect(result.advisories.map((a) => a.entityId)).toEqual(['p_robert_todd_lincoln_beckwith']);
    expect(formatMediaAuditTextReport(result)).toContain('Media audit [FAIL]');
  });
});
