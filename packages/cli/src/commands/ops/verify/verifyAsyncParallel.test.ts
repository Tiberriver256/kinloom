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
import { afterEach, describe, expect, it } from 'vitest';
import type { KinloomCliPlugin } from '../../../plugins.js';
import { runVerifyCommand } from '../verify.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function createMinimalArchive(): Promise<string> {
  const repoDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-verify-parallel-'));
  tempDirs.push(repoDir);

  const dataDir = path.join(repoDir, 'data');
  const mediaDir = path.join(repoDir, 'media');
  await mkdir(dataDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });

  const config = parseKinloomConfig({
    site: {
      title: 'Parallel Verify Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_PARALLEL',
    },
    theme: { accent: '#2F5245' },
    branches: [{ id: 'alder', label: 'Alder Line' }],
  });
  await writeFile(path.join(repoDir, 'kinloom.config.yaml'), serializeKinloomConfigYaml(config), 'utf8');
  await writeFile(
    path.join(dataDir, 'people.yaml'),
    serializePeopleYaml([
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
    ]),
    'utf8'
  );
  await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'kinship.yaml'), serializeKinshipYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml([]), 'utf8');
  await writeFile(path.join(dataDir, 'narratives.yaml'), serializeNarrativesYaml([]), 'utf8');
  return repoDir;
}

describe('runVerifyCommand async concurrency and ordering', () => {
  it('runs plugin verifyChecks concurrently while preserving registration order in pluginChecks and diagnostics', async () => {
    const repoDir = await createMinimalArchive();
    const events: string[] = [];

    let releaseFirst: (() => void) | undefined;
    const firstReady = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    let secondStartedResolve: (() => void) | undefined;
    const secondStarted = new Promise<void>((resolve) => {
      secondStartedResolve = resolve;
    });

    const pluginA: KinloomCliPlugin = {
      id: 'plugin-a',
      name: 'Plugin A',
      verifyChecks: [
        {
          id: 'check-alpha',
          name: 'Alpha Check',
          run: async () => {
            events.push('alpha:start');
            // Wait until check-beta has started to prove concurrent execution (sequential would deadlock/timeout).
            await secondStarted;
            await firstReady;
            events.push('alpha:end');
            return { errors: [], warnings: ['alpha warning'] };
          },
        },
      ],
    };

    const pluginB: KinloomCliPlugin = {
      id: 'plugin-b',
      name: 'Plugin B',
      verifyChecks: [
        {
          id: 'check-beta',
          name: 'Beta Check',
          run: async () => {
            events.push('beta:start');
            secondStartedResolve?.();
            releaseFirst?.();
            events.push('beta:end');
            return { errors: [], warnings: ['beta warning'] };
          },
        },
      ],
    };

    const result = await runVerifyCommand({
      repoDir,
      plugins: [pluginA, pluginB],
    });

    expect(result.ok).toBe(true);
    // Both checks started before alpha finished, confirming concurrent execution.
    expect(events.slice(0, 2)).toEqual(['alpha:start', 'beta:start']);
    // Output preserves registration order even though beta completed before alpha.
    expect(result.pluginChecks.map((check) => `${check.pluginId}:${check.id}`)).toEqual([
      'plugin-a:check-alpha',
      'plugin-b:check-beta',
    ]);
    const alphaWarnIdx = result.warnings.findIndex((w) => w.includes('alpha warning'));
    const betaWarnIdx = result.warnings.findIndex((w) => w.includes('beta warning'));
    expect(alphaWarnIdx).toBeGreaterThanOrEqual(0);
    expect(betaWarnIdx).toBeGreaterThan(alphaWarnIdx);
  });

  it('settles background promises cleanly without unhandled rejections when plugin validation throws', async () => {
    const repoDir = await createMinimalArchive();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const duplicatePlugin: KinloomCliPlugin = {
        id: 'dup-plugin',
        name: 'Duplicate Plugin',
        verifyChecks: [
          {
            id: 'dup-check',
            name: 'Duplicate Check',
            run: async () => ({ errors: [], warnings: [] }),
          },
        ],
      };

      await expect(
        runVerifyCommand({
          repoDir,
          plugins: [duplicatePlugin, duplicatePlugin],
        })
      ).rejects.toThrow(/Duplicate CLI plugin id/);

      // Allow microtasks and I/O callbacks to settle.
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
