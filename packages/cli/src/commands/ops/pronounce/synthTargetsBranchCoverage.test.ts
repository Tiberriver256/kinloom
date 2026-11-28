import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectPronounceSynthTargets } from './synthTargets.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-pronounce-targets-'));
  tempDirs.push(dir);
  return dir;
}

const BASE_CONFIG_YAML = `site:
  title: Test Archive
  familyName: Stout
  gedcomSourceName: STOUT_GEDCOM
  baseUrl: https://example.com
`;

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('collectPronounceSynthTargets behavioral branch coverage', () => {
  it('validates missing repo directory, missing config, and living-person privacy leaks', () => {
    expect(() =>
      collectPronounceSynthTargets({
        repoDir: '/nonexistent/path/for/kinloom',
        scope: 'lexicon',
        voice: 'Charon',
        format: 'mp3',
        phonemeMode: 'phonetic',
      })
    ).toThrow(/Repository directory does not exist/);

    const emptyDir = makeTempDir();
    expect(() =>
      collectPronounceSynthTargets({
        repoDir: emptyDir,
        scope: 'lexicon',
        voice: 'Charon',
        format: 'mp3',
        phonemeMode: 'phonetic',
      })
    ).toThrow(/Missing .*kinloom\.config\.yaml/);

    const leakDir = makeTempDir();
    fs.mkdirSync(path.join(leakDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(leakDir, 'kinloom.config.yaml'), BASE_CONFIG_YAML, 'utf8');
    fs.writeFileSync(
      path.join(leakDir, 'data', 'people.yaml'),
      [
        `- id: p-living`,
        `  slug: living-person`,
        `  given_name: Living`,
        `  surname: Person`,
        `  full_name: Living Person`,
        `  is_living: true`,
        `  pronunciation:`,
        `    phonetic: LIV-ing`,
      ].join('\n'),
      'utf8'
    );
    expect(() =>
      collectPronounceSynthTargets({
        repoDir: leakDir,
        scope: 'all',
        voice: 'Charon',
        format: 'mp3',
        phonemeMode: 'phonetic',
      })
    ).toThrow(/Privacy fence blocked synthesis/);
  });

  it('collects lexicon, curated, and all-scope targets with deduplication across explicit overrides', () => {
    const repoDir = makeTempDir();
    fs.mkdirSync(path.join(repoDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'kinloom.config.yaml'),
      `${BASE_CONFIG_YAML}pronunciations:
  "Drenthe":
    phonetic: "DREN-tuh"
    ipa: "/ˈdrɛn.tə/"
    language: "nl"
    audio_url: "/media/existing.mp3"
  "Stout":
    phonetic: "STOWT"
`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(repoDir, 'data', 'places.yaml'),
      [
        `- id: pl-1`,
        `  slug: drenthe`,
        `  name: Drenthe`,
        `  full_name: Drenthe, Netherlands`,
        `  place_type: state`,
        `  parent_id: ""`,
        `  lat: 52.8`,
        `  lng: 6.6`,
        `  pronunciation:`,
        `    phonetic: "DREN-tuh"`,
        `    ipa: "/ˈdrɛn.tə/"`,
        `    language: "nl"`,
        `- id: pl-2`,
        `  slug: stout-ohio`,
        `  name: Stout`,
        `  full_name: Stout, Ohio`,
        `  place_type: town`,
        `  parent_id: ""`,
        `  lat: 38.6`,
        `  lng: -83.4`,
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(repoDir, 'data', 'people.yaml'),
      [
        `- id: p-1`,
        `  slug: willem-stout`,
        `  given_name: Willem`,
        `  surname: Stout`,
        `  full_name: Willem Stout`,
        `  birth_edtf: "1850"`,
        `  death_edtf: "1920"`,
        `  pronunciation:`,
        `    phonetic: "VIL-em STOWT"`,
        `- id: p-2`,
        `  slug: jan-stout`,
        `  given_name: Jan`,
        `  surname: Stout`,
        `  full_name: Jan Stout`,
        `  birth_edtf: "1875"`,
        `  death_edtf: "1940"`,
        `- id: p-living`,
        `  slug: living`,
        `  given_name: Living`,
        `  surname: Stout`,
        `  full_name: Living`,
        `  is_living: true`,
      ].join('\n'),
      'utf8'
    );

    const allScope = collectPronounceSynthTargets({
      repoDir,
      scope: 'all',
      voice: 'Charon',
      format: 'mp3',
      phonemeMode: 'phonetic',
    });

    expect(allScope.livingExcluded).toBe(1);
    expect(allScope.deduplicatedCount).toBeGreaterThanOrEqual(1);
    expect(allScope.deduplicatedOverrides.some((d) => d.scope === 'place' && d.key === 'pl-1')).toBe(true);
    expect(
      allScope.targets.some(
        (t) => t.id === 'lexicon:Drenthe' && t.existing_audio_url === '/media/existing.mp3'
      )
    ).toBe(true);
    expect(allScope.targets.some((t) => t.id === 'person:p-1')).toBe(true);
  });
});
