import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseKinloomConfig,
  serializeEventsYaml,
  serializeKinloomConfigYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { parseYamlSpy } = vi.hoisted(() => ({
  parseYamlSpy: vi.fn(),
}));

vi.mock('@kinloom/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kinloom/core')>();
  parseYamlSpy.mockImplementation(actual.parseYaml);
  return {
    ...actual,
    parseYaml: parseYamlSpy,
  };
});

import { runVerifyCommand } from '../verify.js';

const tempDirs: string[] = [];

afterEach(async () => {
  parseYamlSpy.mockClear();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('runVerifyCommand pre-parsed YAML reuse', () => {
  it('avoids re-parsing collection YAML files via parseYaml during verify while still detecting unknown keys', async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-verify-reuse-'));
    tempDirs.push(repoDir);

    const dataDir = path.join(repoDir, 'data');
    const mediaDir = path.join(repoDir, 'media');
    await mkdir(dataDir, { recursive: true });
    await mkdir(mediaDir, { recursive: true });

    const config = parseKinloomConfig({
      site: {
        title: 'Reuse Test Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_REUSE',
      },
      theme: { accent: '#2F5245' },
      branches: [{ id: 'alder', label: 'Alder Line' }],
    });
    await writeFile(path.join(repoDir, 'kinloom.config.yaml'), serializeKinloomConfigYaml(config), 'utf8');

    const peopleYaml = serializePeopleYaml([
      {
        id: 'per_sidney',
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
    ]);
    await writeFile(
      path.join(dataDir, 'people.yaml'),
      `${peopleYaml.trimEnd()}\n  birth_date: "1850"\n`,
      'utf8'
    );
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
    await writeFile(
      path.join(dataDir, 'sources.yaml'),
      serializeSourcesYaml([
        {
          id: 'src_1880',
          citation: '1880 Federal Census',
          source_type: 'census',
        },
      ]),
      'utf8'
    );
    await writeFile(
      path.join(dataDir, 'events.yaml'),
      serializeEventsYaml([
        {
          id: 'evt_birth',
          title: 'Birth of Sidney Jones',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'life_milestone',
          edtf_date: '1850',
          place_id: 'plc_oak',
          summary: 'Born in Oak Town.',
          participants: [{ person_id: 'per_sidney', role: 'birth_subject' }],
          sources: [{ source_id: 'src_1880', confidence: 'high' }],
        },
      ]),
      'utf8'
    );
    await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
    await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');

    parseYamlSpy.mockClear();
    const result = await runVerifyCommand({ repoDir, json: true, plugins: [] });

    expect(parseYamlSpy).not.toHaveBeenCalled();
    expect(result.checks.unknownKeys.ok).toBe(false);
    expect(result.checks.unknownKeys.filesChecked).toBe(6);
    expect(result.checks.unknownKeys.hits).toEqual([
      {
        collection: 'people',
        file: 'data/people.yaml',
        entityId: 'per_sidney',
        key: 'birth_date',
        suggestion: 'birth_edtf',
      },
    ]);
  });
});
