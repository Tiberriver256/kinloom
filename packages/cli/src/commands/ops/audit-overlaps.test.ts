import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAuditBatchCommand } from './audit-overlaps.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('runAuditBatchCommand concurrency and parsed patch reuse', () => {
  it('preserves deterministic person order and reuses parsed patches and live media in analyzeStagedOverlaps without re-reading patch.json from disk', async () => {
    const tmp = await makeTempDir('kinloom-audit-batch-reuse-');
    await mkdir(path.join(tmp, 'data'), { recursive: true });
    await writeFile(
      path.join(tmp, 'kinloom.config.yaml'),
      'site:\n  title: Synthetic Archive\n  familyName: Jones\n  gedcomSourceName: JONES\nbranches:\n  - id: jones\n    label: Jones\n    surnames: [Jones]\n'
    );

    const people = Array.from({ length: 4 }, (_, i) => ({
      id: `per_batch_${i}`,
      slug: `sidney-jones-${i}`,
      full_name: `Sidney Jones ${i}`,
      given_name: 'Sidney',
      surname: `Jones${i}`,
      alt_names: [],
      sex: 'M' as const,
      is_living: false,
      lineage_group: 'primary',
      portrait_url: null,
      birth_edtf: '1870',
      death_edtf: '1940',
      branch: 'jones',
    }));
    await writeFile(path.join(tmp, 'data', 'people.yaml'), serializePeopleYaml(people));
    await writeFile(path.join(tmp, 'data', 'events.yaml'), serializeEventsYaml([]));
    await writeFile(path.join(tmp, 'data', 'places.yaml'), serializePlacesYaml([]));
    await writeFile(path.join(tmp, 'data', 'sources.yaml'), serializeSourcesYaml([]));
    await writeFile(path.join(tmp, 'data', 'kinship.yaml'), serializeKinshipYaml([]));
    await writeFile(path.join(tmp, 'data', 'media.yaml'), serializeMediaYaml([]));
    await writeFile(path.join(tmp, 'data', 'narratives.yaml'), serializeNarrativesYaml([]));

    const personIds = people.map((p) => p.id);
    for (const pid of personIds) {
      const pkgDir = path.join(tmp, 'research', 'people', pid);
      await mkdir(pkgDir, { recursive: true });
      await writeFile(
        path.join(pkgDir, 'patch.json'),
        JSON.stringify({
          person_id: pid,
          sources: [
            {
              id: 'src_shared_census',
              source_type: 'original',
              citation: '1900 U.S. Federal Census',
              repository: 'National Archives',
            },
          ],
          events: [],
        })
      );
      await writeFile(path.join(pkgDir, 'dossier.md'), `# ${pid}\n`);
    }

    const readSyncSpy = vi.spyOn(fs, 'readFileSync');
    const result = await runAuditBatchCommand({
      repoDir: tmp,
      personIds,
      plugins: [],
    });

    expect(result.ok).toBe(true);
    expect(result.people.map((p) => p.person_id)).toEqual(personIds);
    expect(result.overlaps.sharedSourceIds.map((s) => s.id)).toEqual(['src_shared_census']);
    expect(result.overlaps.sharedSourceIds[0]?.person_ids).toEqual(personIds);

    const syncPatchReads = readSyncSpy.mock.calls.filter(([filePath]) =>
      String(filePath).endsWith('patch.json')
    );
    expect(syncPatchReads).toHaveLength(0);
    // data/media.yaml is loaded at most once during batch repo preload and never re-read by analyzeStagedOverlaps.
    const syncMediaYamlReads = readSyncSpy.mock.calls.filter(([filePath]) =>
      String(filePath).endsWith(path.join('data', 'media.yaml'))
    );
    expect(syncMediaYamlReads.length).toBeLessThanOrEqual(1);
  });
});
