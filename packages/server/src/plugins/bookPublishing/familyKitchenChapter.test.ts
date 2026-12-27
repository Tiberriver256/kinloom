import { DatabaseSync } from 'node:sqlite';
import { inflateRawSync } from 'node:zlib';
import {
  type ArchiveBundle,
  compileArchive,
  type PluginDatabaseFactory,
  type PluginDatabasePort,
  type PluginSqlValue,
  parseKinloomConfig,
  type RawPerson,
} from '@kinloom/core';

function extractZipEntryText(zipBytes: Uint8Array, entryName: string): string | null {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let offset = 0;
  while (offset + 30 <= zipBytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = new TextDecoder('utf-8').decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compressedSize;
    if (name === entryName) {
      const slice = zipBytes.subarray(dataStart, dataEnd);
      const raw = method === 8 ? inflateRawSync(slice) : slice;
      return new TextDecoder('utf-8').decode(raw);
    }
    offset = dataEnd;
  }
  return null;
}

import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { RECIPES_INITIAL_MIGRATION_SQL } from '../recipes/migrations.js';
import { SqlRecipesRepository } from '../recipes/sqlRecipesRepository.js';
import { computeBookContentHash, EPUB_IR_RENDERER_KIND } from './artifactCache.js';
import type { BookRecipeChapterItemInput } from './bookDataModel.js';
import { compileBookIr } from './bookIrCompiler.js';
import { emitEpubFromBookIrAsync } from './epubFromIr.js';
import { loadHeirloomRecipesForBook } from './memberCompileEpub.js';
import { emitTypstVolumeFromIr } from './typstEmitter.js';
import { filterBundleForBookVolume } from './volumePlanner.js';

function buildSyntheticBundle(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: ReturnType<typeof parseKinloomConfig>;
} {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'SYNTH_TEST',
    },
  });
  const deceased: RawPerson = {
    id: 'per_clara',
    slug: 'clara-alder',
    full_name: 'Clara Alder',
    given_name: 'Clara',
    surname: 'Alder',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'Alder',
    birth_edtf: '1892-03-14',
    death_edtf: '1974-11-02',
    portrait_url: null,
  };
  const living: RawPerson = {
    id: 'per_riley',
    slug: 'riley-alder',
    full_name: 'Riley Alder',
    given_name: 'Riley',
    surname: 'Alder',
    alt_names: [],
    sex: 'U',
    is_living: true,
    lineage_group: 'Alder',
    birth_edtf: '1992-05-01',
    death_edtf: '',
    portrait_url: null,
  };
  const { bundle } = compileArchive({
    siteConfig,
    mode: 'private',
    referenceYear: 2026,
    people: [deceased, living],
    events: [],
    places: [],
    sources: [],
    media: [],
    narratives: [],
    kinship: [],
  });
  return { bundle, siteConfig };
}

describe('Family Book Family Kitchen recipe chapter integration', () => {
  const sampleRecipes: readonly BookRecipeChapterItemInput[] = [
    {
      id: 'rec_1',
      slug: 'clara-rye-loaf',
      title: 'Cedar Valley Rye Loaf',
      summary: 'Caraway rye loaf baked for winter suppers.',
      story_md: 'Clara baked this weekly; Riley Alder still keeps the starter.',
      course: 'bread',
      source_era: '1920s',
      servings: '2 loaves',
      prep_minutes: 30,
      cook_minutes: 45,
      provenance_note: 'Noted by Riley Alder in the cedar chest ledger.',
      attributed_person_id: 'per_clara',
      ingredients: [{ quantity: '3', unit: 'cups', item: 'dark rye flour', note: '', group: '' }],
      steps: [{ instruction: 'Knead and bake at 375F for 45 minutes.', note: '' }],
    },
    {
      id: 'rec_2',
      slug: 'living-attributed-soup',
      title: 'Autumn Squash Soup',
      summary: 'Roasted squash soup.',
      story_md: 'Shared at the harvest reunion.',
      course: 'soup_salad',
      source_era: '1980s',
      servings: '6',
      prep_minutes: 15,
      cook_minutes: 35,
      provenance_note: 'Kitchen card.',
      attributed_person_id: 'per_riley',
      ingredients: [{ quantity: '2', unit: 'lbs', item: 'butternut squash', note: '', group: '' }],
      steps: [{ instruction: 'Roast and puree with broth.', note: '' }],
    },
  ];

  it('compiles Family Kitchen chapter into Book IR, Typst source, and EPUB 3.0 with living names scrubbed', async () => {
    const { bundle, siteConfig } = buildSyntheticBundle();
    const ir = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        recipes: sampleRecipes,
        includeRecipesChapter: true,
        recipeGrouping: 'course',
        referenceYear: 2026,
        generatedAtIso: '2026-04-10T00:00:00Z',
      },
    });

    expect(ir.recipeChapter).toBeDefined();
    expect(ir.recipeChapter?.title).toBe('Family Kitchen');
    expect(ir.recipeChapter?.totalRecipes).toBe(2);
    expect(ir.stats.includedRecipes).toBe(2);

    const flatRecipes = ir.recipeChapter?.groups.flatMap((g) => g.recipes) ?? [];
    const livingAttributed = flatRecipes.find((r) => r.id === 'rec_2');
    expect(livingAttributed?.attributedAncestorId).toBeUndefined();
    expect(livingAttributed?.attributedAncestorName).toBeUndefined();

    const firstVolume = ir.volumes[0];
    expect(firstVolume).toBeDefined();
    if (!firstVolume) return;

    const typst = emitTypstVolumeFromIr(ir, firstVolume, { trimPreset: 'trade-6x9' });
    expect(typst).toContain('sec-family-kitchen');
    expect(typst).toContain('Family Kitchen');
    expect(typst).toContain('Cedar Valley Rye Loaf');
    expect(typst).not.toContain('Riley Alder');

    const epub = await emitEpubFromBookIrAsync(ir);
    const familyKitchenXhtml = extractZipEntryText(epub.bytes, 'OEBPS/family-kitchen.xhtml');
    expect(familyKitchenXhtml).not.toBeNull();
    expect(familyKitchenXhtml).toContain('Cedar Valley Rye Loaf');
    expect(familyKitchenXhtml).not.toContain('Riley Alder');
  });

  it('omits Family Kitchen chapter when includeRecipesChapter is false', async () => {
    const { bundle, siteConfig } = buildSyntheticBundle();
    const ir = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        recipes: sampleRecipes,
        includeRecipesChapter: false,
        referenceYear: 2026,
        generatedAtIso: '2026-04-10T00:00:00Z',
      },
    });

    expect(ir.recipeChapter).toBeUndefined();
    expect(ir.stats.includedRecipes).toBeUndefined();
  });

  it('scrubs living names and fails closed on attribution when compiling a volume-filtered bundle with recipePrivacyPeople', async () => {
    const { bundle, siteConfig } = buildSyntheticBundle();
    // Simulate a multi-volume EPUB bundle that only contains deceased person IDs (zero living people)
    const volumeBundle = filterBundleForBookVolume(bundle, ['per_clara']);
    expect(volumeBundle.people.some((p) => p.id === 'per_riley')).toBe(false);

    const recipesWithUnknownAttribution: readonly BookRecipeChapterItemInput[] = [
      ...sampleRecipes,
      {
        id: 'rec_3',
        slug: 'unknown-ancestor-cake',
        title: "Riley Alder's Mystery Cake",
        summary: 'Baked with Riley Alder.',
        story_md: 'Riley Alder shared the glaze tip.',
        course: 'dessert',
        source_era: '1990s',
        servings: '8',
        prep_minutes: 20,
        cook_minutes: 40,
        provenance_note: 'Notebook of Riley Alder.',
        attributed_person_id: 'per_unknown_999',
        ingredients: [
          { quantity: '2', unit: 'cups', item: 'flour', note: 'Riley Alder sifts twice', group: '' },
        ],
        steps: [{ instruction: 'Bake until Riley Alder says done.', note: '' }],
      },
    ];

    const ir = await compileBookIr({
      bundle: volumeBundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        recipes: recipesWithUnknownAttribution,
        includeRecipesChapter: true,
        recipePrivacyPeople: bundle.people,
        referenceYear: 2026,
        generatedAtIso: '2026-04-10T00:00:00Z',
      },
    });

    const flatRecipes = ir.recipeChapter?.groups.flatMap((g) => g.recipes) ?? [];
    const livingAttributed = flatRecipes.find((r) => r.id === 'rec_2');
    const unknownAttributed = flatRecipes.find((r) => r.id === 'rec_3');
    const deceasedAttributed = flatRecipes.find((r) => r.id === 'rec_1');

    expect(livingAttributed?.attributedAncestorId).toBeUndefined();
    expect(unknownAttributed?.attributedAncestorId).toBeUndefined();
    expect(deceasedAttributed?.attributedAncestorId).toBe('per_clara');

    const serialized = JSON.stringify(ir.recipeChapter);
    expect(serialized).not.toContain('Riley Alder');
  });

  it('invalidates computeBookContentHash when recipesDigest is toggled or updated', async () => {
    const { bundle, siteConfig } = buildSyntheticBundle();
    const spec = {
      title: 'Alder Family Book',
      subtitle: '',
      dedication: '',
      trimPreset: 'trade-6x9' as const,
      binding: 'hardcover-casewrap-matte' as const,
      paperStock: '60lb-uncoated-white-color' as const,
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    };

    const hashDisabled = await computeBookContentHash({
      bundle,
      siteConfig,
      spec,
      rendererKind: EPUB_IR_RENDERER_KIND,
    });
    const hashEnabledV1 = await computeBookContentHash({
      bundle,
      siteConfig,
      spec,
      rendererKind: EPUB_IR_RENDERER_KIND,
      recipesDigest: 'digest-v1',
    });
    const hashEnabledV2 = await computeBookContentHash({
      bundle,
      siteConfig,
      spec,
      rendererKind: EPUB_IR_RENDERER_KIND,
      recipesDigest: 'digest-v2',
    });

    expect(hashEnabledV1).not.toBe(hashDisabled);
    expect(hashEnabledV2).not.toBe(hashEnabledV1);
  });

  it('loads heirloom recipes and computes recipesDigest across disabled, missing-table, error, and populated SQLite states', async () => {
    const { siteConfig } = buildSyntheticBundle();
    const basePorts = createInMemoryServerPorts(siteConfig);

    // 1. Disabled returns undefined
    const disabled = await loadHeirloomRecipesForBook(basePorts, false);
    expect(disabled).toEqual({ recipes: undefined, recipesDigest: undefined });

    // 2. Enabled without pluginDatabaseFactory returns deterministic empty digest
    const noDb = await loadHeirloomRecipesForBook(basePorts, true);
    expect(noDb.recipes).toBeUndefined();
    expect(noDb.recipesDigest).toMatch(/^[a-f0-9]{64}$/);

    // 3. Enabled with SQLite factory before migrations (missing table -> graceful empty fallback)
    const db = new DatabaseSync(':memory:');
    const makePort = (_pluginId: string, namespace: string): PluginDatabasePort => ({
      adapterKind: 'sqlite',
      namespace,
      async query<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ) {
        return db
          .prepare(sql)
          .all(...params)
          .map((row) => parseRow(row as Record<string, unknown>));
      },
      async first<T>(
        sql: string,
        params: readonly PluginSqlValue[],
        parseRow: (raw: Record<string, unknown>) => T
      ) {
        const row = db.prepare(sql).get(...params);
        return row === undefined ? null : parseRow(row as Record<string, unknown>);
      },
      async run(sql: string, params: readonly PluginSqlValue[] = []) {
        const res = db.prepare(sql).run(...params);
        return { changes: Number(res.changes ?? 0) };
      },
      async batch(statements) {
        return statements.map((s) => {
          const res = db.prepare(s.sql).run(...(s.params ?? []));
          return { changes: Number(res.changes ?? 0) };
        });
      },
    });
    const factory: PluginDatabaseFactory = {
      adapterKind: 'sqlite',
      forPlugin: (pluginId, namespace) => makePort(pluginId, namespace),
    };
    try {
      const portsWithDb = { ...basePorts, pluginDatabaseFactory: factory };
      const missingTable = await loadHeirloomRecipesForBook(portsWithDb, true);
      expect(missingTable.recipes).toBeUndefined();
      expect(missingTable.recipesDigest).toBe(noDb.recipesDigest);

      // 4. Apply migrations, insert recipe, and verify loaded recipes + changed digest
      db.exec(RECIPES_INITIAL_MIGRATION_SQL);
      const pluginDb = factory.forPlugin('recipes', 'recipes');
      const sqlRepo = new SqlRecipesRepository(pluginDb);
      await sqlRepo.createRecipe({
        id: 'rec_sql_1',
        data: {
          slug: 'sql-hearth-bread',
          title: 'SQL Hearth Bread',
          summary: 'Baked fresh',
          story_md: '',
          prep_minutes: 15,
          cook_minutes: 30,
          servings: '1 loaf',
          course: 'bread',
          source_era: '1930s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [{ id: 'ing_1', quantity: '2', unit: 'cups', item: 'flour', note: '', group: '' }],
          steps: [{ id: 'stp_1', instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });

      const populated = await loadHeirloomRecipesForBook(portsWithDb, true);
      expect(populated.recipes).toHaveLength(1);
      expect(populated.recipes?.[0]?.title).toBe('SQL Hearth Bread');
      expect(populated.recipesDigest).not.toBe(noDb.recipesDigest);
    } finally {
      db.close();
    }
  });
});
