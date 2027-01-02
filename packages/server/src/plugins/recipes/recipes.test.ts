import { DatabaseSync } from 'node:sqlite';
import {
  asRevisionId,
  type EntityLookupKey,
  type EntityReadStore,
  entityLookupCompositeKey,
  type PluginDatabasePort,
  type PluginSqlRunResult,
  type PluginSqlStatement,
  type PluginSqlValue,
  PrivacyViolationError,
  type StoredEntityRecord,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import {
  assertScopedPluginSql,
  splitPluginSqlStatements,
  validatePluginMigrations,
} from '../../http/pluginMigrations.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import {
  CONTRACT_SESSION_SECRET,
  CONTRACT_TEST_ORIGIN,
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../../testing/adapterContractSuite.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import {
  RECIPES_INITIAL_MIGRATION_SQL,
  RECIPES_PLUGIN_MIGRATIONS,
  RECIPES_SEARCH_INDEXES_MIGRATION_SQL,
} from './migrations.js';
import { runRecipesRepositoryContractSuite } from './recipesRepositoryContractSuite.js';
import {
  assertDeceasedRecipeAttribution,
  CreateRecipeCommentSchema,
  CreateRecipeInputSchema,
  deriveRecipeActorKey,
  parseRecipeStarDbRow,
  RECIPES_DATABASE_NAMESPACE,
  RECIPES_PLUGIN_ID,
  type RecipeCommentRecord,
  type RecipeCourse,
  redactLivingRecipeAttribution,
  slugifyRecipeTitle,
  toPublicRecipeComment,
  UpdateRecipeCommentSchema,
  UpdateRecipePhotoInputSchema,
} from './schemas.js';
import { createRecipesServerPlugin, resolveDeceasedAncestorRefs } from './serverPlugin.js';
import { SqlRecipesRepository } from './sqlRecipesRepository.js';

function createNodeSqlitePluginDb(namespace: string): {
  readonly port: PluginDatabasePort;
  readonly db: DatabaseSync;
  readonly close: () => void;
} {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  for (const migration of RECIPES_PLUGIN_MIGRATIONS) {
    for (const stmt of splitPluginSqlStatements(migration.sql)) {
      db.exec(stmt);
    }
  }

  const port: PluginDatabasePort = {
    adapterKind: 'node-sqlite',
    namespace,
    async query<T>(
      sql: string,
      params: readonly PluginSqlValue[],
      parseRow: (raw: Record<string, unknown>) => T
    ): Promise<readonly T[]> {
      const scoped = assertScopedPluginSql(namespace, sql);
      const rows = db.prepare(scoped).all(...params) as Record<string, unknown>[];
      return rows.map((row) => parseRow(row));
    },
    async first<T>(
      sql: string,
      params: readonly PluginSqlValue[],
      parseRow: (raw: Record<string, unknown>) => T
    ): Promise<T | null> {
      const scoped = assertScopedPluginSql(namespace, sql);
      const row = db.prepare(scoped).get(...params) as Record<string, unknown> | undefined;
      return row ? parseRow(row) : null;
    },
    async run(sql: string, params: readonly PluginSqlValue[] = []): Promise<PluginSqlRunResult> {
      const scoped = assertScopedPluginSql(namespace, sql);
      const res = db.prepare(scoped).run(...params);
      return {
        changes: Number(res.changes),
        lastRowId: Number(res.lastInsertRowid),
      };
    },
    async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
      const validated = statements.map((item) => ({
        sql: assertScopedPluginSql(namespace, item.sql),
        params: item.params ?? [],
      }));
      db.exec('BEGIN');
      try {
        const results: PluginSqlRunResult[] = [];
        for (const item of validated) {
          const res = db.prepare(item.sql).run(...item.params);
          results.push({
            changes: Number(res.changes),
            lastRowId: Number(res.lastInsertRowid),
          });
        }
        db.exec('COMMIT');
        return results;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return { port, db, close: () => db.close() };
}

runRecipesRepositoryContractSuite('InMemoryRecipesRepository', async () => ({
  repo: new InMemoryRecipesRepository(),
}));

runRecipesRepositoryContractSuite('SqlRecipesRepository (node:sqlite)', async () => {
  const { port, close } = createNodeSqlitePluginDb(RECIPES_DATABASE_NAMESPACE);
  return {
    repo: new SqlRecipesRepository(port),
    async dispose() {
      close();
    },
  };
});

describe('Recipes plugin migrations, schemas, privacy guard, and default-off invariant', () => {
  it('validates RECIPES_PLUGIN_MIGRATIONS cleanly against strict plugin SQL namespace guard', () => {
    const validated = validatePluginMigrations({
      id: RECIPES_PLUGIN_ID,
      databaseNamespace: RECIPES_DATABASE_NAMESPACE,
      migrations: RECIPES_PLUGIN_MIGRATIONS,
    });
    expect(validated).toHaveLength(3);
    expect(validated[0]!.migration.id).toBe('0001_recipes_initial');
    expect(validated[0]!.statements.length).toBeGreaterThanOrEqual(13);
    expect(validated[1]!.migration.id).toBe('0002_recipes_search_indexes');
    expect(validated[1]!.statements).toHaveLength(5);
    expect(validated[2]!.migration.id).toBe('0003_recipes_search_tokens');
    expect(validated[2]!.statements).toHaveLength(3);
  });

  it('backfills active recipe tags during v2 migration, keeps tags synchronized on writes, and uses secondary indexes in EXPLAIN QUERY PLAN', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON;');
    try {
      // Apply v1 migration only and seed existing active + soft-deleted rows directly.
      for (const stmt of splitPluginSqlStatements(RECIPES_INITIAL_MIGRATION_SQL)) {
        db.exec(stmt);
      }
      db.prepare(
        `INSERT INTO plugin_recipes_items (
          id, slug, title, summary, story_md, ingredients_json, steps_json,
          prep_minutes, cook_minutes, servings, course, tags_json,
          provenance_note, source_era, attributed_person_id, cover_photo_id,
          star_count, comment_count, version,
          created_by_id, created_by_name, updated_by_id, updated_by_name,
          created_at, updated_at, deleted_at
        ) VALUES
          ('rec_active_1', 'active-one', 'Autumn Pie', 'Spiced pie', '', '[]', '[]', NULL, NULL, '', 'dessert', '["Autumn", "Pie", "autumn", "  Holiday  "]', '', '1940s', NULL, NULL, 5, 0, 1, 'a', 'A', 'a', 'A', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', NULL),
          ('rec_active_empty', 'active-empty', 'Plain Broth', '', '', '[]', '[]', NULL, NULL, '', 'soup_salad', '[]', '', '1930s', NULL, NULL, 1, 0, 1, 'a', 'A', 'a', 'A', '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:00.000Z', NULL),
          ('rec_deleted_1', 'deleted-one', 'Deleted Cake', '', '', '[]', '[]', NULL, NULL, '', 'dessert', '["ghost-tag", "autumn"]', '', '1920s', NULL, NULL, 9, 0, 1, 'a', 'A', 'a', 'A', '2026-01-01T00:02:00.000Z', '2026-01-01T00:02:00.000Z', '2026-01-03T00:00:00.000Z')`
      ).run();

      // Apply v2 forward migration.
      for (const stmt of splitPluginSqlStatements(RECIPES_SEARCH_INDEXES_MIGRATION_SQL)) {
        db.exec(stmt);
      }

      const backfilled = db
        .prepare('SELECT recipe_id, tag FROM plugin_recipes_tags ORDER BY recipe_id ASC, tag ASC')
        .all() as Array<{ recipe_id: string; tag: string }>;
      expect(backfilled).toEqual([
        { recipe_id: 'rec_active_1', tag: 'autumn' },
        { recipe_id: 'rec_active_1', tag: 'holiday' },
        { recipe_id: 'rec_active_1', tag: 'pie' },
      ]);

      // Verify EXPLAIN QUERY PLAN uses indexes for course, source_era, tag, most_starred, and facets.
      const explain = (sql: string, params: readonly PluginSqlValue[] = []): string => {
        const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail?: string }>;
        return rows.map((r) => r.detail ?? '').join(' | ');
      };

      expect(
        explain(
          'SELECT id FROM plugin_recipes_items WHERE deleted_at IS NULL AND course = ? ORDER BY created_at DESC LIMIT 40 OFFSET 0',
          ['dessert']
        )
      ).toContain('idx_plugin_recipes_items_course');

      expect(
        explain(
          'SELECT id FROM plugin_recipes_items WHERE deleted_at IS NULL AND LOWER(TRIM(source_era)) = ? ORDER BY created_at DESC LIMIT 40 OFFSET 0',
          ['1940s']
        )
      ).toContain('idx_plugin_recipes_items_source_era');

      expect(
        explain(
          'SELECT r.id FROM plugin_recipes_items r INNER JOIN plugin_recipes_tags ft ON ft.recipe_id = r.id WHERE r.deleted_at IS NULL AND ft.tag = ? LIMIT 40 OFFSET 0',
          ['autumn']
        )
      ).toContain('idx_plugin_recipes_tags_tag_recipe');

      expect(
        explain(
          'SELECT id FROM plugin_recipes_items WHERE deleted_at IS NULL ORDER BY star_count DESC, updated_at DESC, created_at DESC, id ASC LIMIT 40 OFFSET 0'
        )
      ).toContain('idx_plugin_recipes_items_star_order');

      expect(explain('SELECT DISTINCT tag FROM plugin_recipes_tags ORDER BY tag ASC')).toContain(
        'idx_plugin_recipes_tags_tag_recipe'
      );
    } finally {
      db.close();
    }

    // Verify tag sync on update, optimistic version conflict non-corruption, and softDelete.
    const { port, db: syncDb, close } = createNodeSqlitePluginDb(RECIPES_DATABASE_NAMESPACE);
    try {
      const repo = new SqlRecipesRepository(port);
      const actor = { id: 'clara@archive.example.test', name: 'Clara Alder' };
      await repo.createRecipe({
        id: 'rec_sync',
        data: CreateRecipeInputSchema.parse({
          title: 'Sync Loaf',
          course: 'bread',
          tags: ['sourdough', 'winter'],
        }),
        actor,
        nowIso: '2026-01-01T00:00:00.000Z',
      });
      expect((await repo.getCatalogFacets()).tags).toEqual(['sourdough', 'winter']);

      // Stale-version conflict must NOT modify plugin_recipes_tags.
      const conflict = await repo.updateRecipe({
        id: 'rec_sync',
        data: {
          ...CreateRecipeInputSchema.parse({
            title: 'Sync Loaf v2',
            course: 'bread',
            tags: ['corrupted'],
          }),
          expected_version: 99,
        },
        actor,
        nowIso: '2026-01-01T01:00:00.000Z',
      });
      expect(conflict.kind).toBe('conflict');
      expect((await repo.getCatalogFacets()).tags).toEqual(['sourdough', 'winter']);

      // Valid update replaces tags atomically.
      const updated = await repo.updateRecipe({
        id: 'rec_sync',
        data: {
          ...CreateRecipeInputSchema.parse({
            title: 'Sync Loaf v2',
            course: 'bread',
            tags: ['rye', 'heritage'],
          }),
          expected_version: 1,
        },
        actor,
        nowIso: '2026-01-01T02:00:00.000Z',
      });
      expect(updated.kind).toBe('updated');
      expect((await repo.getCatalogFacets()).tags).toEqual(['heritage', 'rye']);
      expect((await repo.listRecipes({ tag: 'sourdough' })).total).toBe(0);
      expect((await repo.listRecipes({ tag: 'rye' })).total).toBe(1);

      // Soft delete clears plugin_recipes_tags rows for the deleted recipe.
      expect(await repo.softDeleteRecipe('rec_sync', '2026-01-01T03:00:00.000Z', actor)).toBe(true);
      expect((await repo.getCatalogFacets()).tags).toEqual([]);
      const remainingTagRows = syncDb
        .prepare('SELECT COUNT(*) AS count FROM plugin_recipes_tags WHERE recipe_id = ?')
        .get('rec_sync') as { count: number };
      expect(remainingTagRows.count).toBe(0);
    } finally {
      close();
    }
  });

  it('slugifies titles, validates schemas, derives non-reversible actor keys, and redacts emails in public comments', async () => {
    expect(slugifyRecipeTitle("Nana's Crème Brûlée & Tart!")).toBe('nana-s-creme-brulee-tart');
    expect(slugifyRecipeTitle('A')).toBe('a-recipe');
    expect(slugifyRecipeTitle('!!!')).toBe('recipe');

    expect(
      CreateRecipeInputSchema.parse({
        title: '  Rhubarb Crisp  ',
        tags: ['Summer', 'Fruit Pie'],
      })
    ).toMatchObject({
      title: 'Rhubarb Crisp',
      course: 'other',
      tags: ['summer', 'fruit pie'],
      attributed_person_id: null,
    });

    expect(UpdateRecipePhotoInputSchema.parse({ caption: '  Card back  ', set_cover: true })).toEqual({
      caption: 'Card back',
      set_cover: true,
    });
    expect(CreateRecipeCommentSchema.parse({ body_md: '  Delicious!  ' })).toEqual({
      body_md: 'Delicious!',
      parent_comment_id: null,
    });
    expect(UpdateRecipeCommentSchema.parse({ body_md: '  Updated note  ' })).toEqual({
      body_md: 'Updated note',
    });
    expect(
      parseRecipeStarDbRow({
        recipe_id: 'rec_1',
        actor_key: 'usr_abc',
        created_at: '2026-11-27T10:00:00.000Z',
      })
    ).toEqual({
      recipe_id: 'rec_1',
      actor_key: 'usr_abc',
      created_at: '2026-11-27T10:00:00.000Z',
    });

    const userKey1 = await deriveRecipeActorKey({
      kind: 'user',
      email: 'Clara@Archive.Example.Test',
      display_name: 'Clara',
      role: 'editor',
    });
    const userKey2 = await deriveRecipeActorKey({
      kind: 'user',
      email: 'clara@archive.example.test',
      display_name: 'Clara',
      role: 'editor',
    });
    expect(userKey1).toBe(userKey2);
    expect(userKey1).toMatch(/^usr_[0-9a-f]{24}$/);
    expect(userKey1).not.toContain('clara');

    const inviteKey = await deriveRecipeActorKey({
      kind: 'invite_viewer',
      invite_token: 'tok_example_12345',
      label: 'Family Link',
    });
    expect(inviteKey).toMatch(/^inv_[0-9a-f]{24}$/);
    expect(await deriveRecipeActorKey({ kind: 'anonymous' })).toBeNull();
    expect(
      await deriveRecipeActorKey({
        kind: 'agent',
        token_id: 'agt_1',
        label: 'Bot',
        scope: 'write_batch',
      })
    ).toBeNull();

    const activeComment: RecipeCommentRecord = {
      id: 'cmt_1',
      recipe_id: 'rec_1',
      parent_comment_id: null,
      depth: 0,
      author_id: 'clara@archive.example.test',
      author_key: userKey1 ?? 'usr_0',
      author_name: 'Clara Alder',
      body_md: 'Baked this for Sunday supper.',
      created_at: '2026-11-27T10:00:00.000Z',
      edited_at: null,
      deleted_at: null,
      deleted_by_role: null,
    };

    const ownerView = toPublicRecipeComment(activeComment, {
      kind: 'user',
      email: 'clara@archive.example.test',
      display_name: 'Clara Alder',
      role: 'editor',
    });
    expect(JSON.stringify(ownerView)).not.toContain('clara@archive.example.test');
    expect(ownerView.can_edit).toBe(true);
    expect(ownerView.can_delete).toBe(true);

    const adminView = toPublicRecipeComment(activeComment, {
      kind: 'user',
      email: 'steward@archive.example.test',
      display_name: 'Steward',
      role: 'admin',
    });
    expect(adminView.can_edit).toBe(false);
    expect(adminView.can_delete).toBe(true);

    const deletedComment: RecipeCommentRecord = {
      ...activeComment,
      deleted_at: '2026-11-27T11:00:00.000Z',
      deleted_by_role: 'admin',
    };
    const tombstone = toPublicRecipeComment(deletedComment, {
      kind: 'user',
      email: 'clara@archive.example.test',
      display_name: 'Clara Alder',
      role: 'admin',
    });
    expect(tombstone).toMatchObject({
      deleted: true,
      deleted_by_role: 'admin',
      author_name: null,
      author_key: null,
      body_md: '',
      can_edit: false,
      can_delete: false,
    });
  });

  it('enforces living-person attribution privacy guard on write and read paths', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const deceased = createSyntheticHistoricalPerson({
      id: 'per_deceased_baker',
      slug: 'hannah-alder',
      full_name: 'Hannah Alder',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_baker',
      slug: 'sam-alder',
      full_name: 'Sam Alder',
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@archive.example.test', author_name: 'Admin', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: deceased.id,
          slug: deceased.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: deceased,
          summary: 'Add deceased ancestor',
          has_primary_source: true,
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: living,
          summary: 'Add living person',
          has_primary_source: true,
        },
      ],
    });

    expect(await assertDeceasedRecipeAttribution(null, ports.repository)).toBeNull();
    expect(await assertDeceasedRecipeAttribution('   ', ports.repository)).toBeNull();
    expect(await assertDeceasedRecipeAttribution(deceased.id, ports.repository)).toBe(deceased.id);

    await expect(assertDeceasedRecipeAttribution(living.id, ports.repository)).rejects.toBeInstanceOf(
      PrivacyViolationError
    );

    await expect(assertDeceasedRecipeAttribution('per_nonexistent', ports.repository)).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_ANCESTOR_REFERENCE',
    });

    // Also catches entity whose data has is_living: true even if not in livingIds set
    await expect(
      assertDeceasedRecipeAttribution('per_flag_living', {
        async getLivingPersonIds() {
          return new Set();
        },
        async getEntity() {
          return {
            entity_type: 'person',
            entity_id: 'per_flag_living',
            slug: 'flag-living',
            data: { id: 'per_flag_living', is_living: true },
            current_revision_id: asRevisionId(1),
            has_primary_source: true,
            deleted_at: null,
            updated_at: '2026-11-27T10:00:00.000Z',
          };
        },
      })
    ).rejects.toBeInstanceOf(PrivacyViolationError);

    // Read-path redaction
    const redacted = redactLivingRecipeAttribution(
      { id: 'rec_1', attributed_person_id: living.id },
      new Set([living.id])
    );
    expect(redacted.attributed_person_id).toBeNull();
  });

  it('exposes zero /api/plugins/recipes routes when plugins array is empty (default-off invariant)', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [] },
      sessionSecret: CONTRACT_SESSION_SECRET,
    });
    const res = await server.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes`));
    expect(res.status).toBe(404);
  });

  it('batches ancestor lookups via getEntitiesBatch when available and falls back to parallel getEntity otherwise', async () => {
    const makePersonRecord = (
      id: string,
      slug: string,
      fullName: string,
      overrides?: { is_living?: boolean; deleted_at?: string | null }
    ): StoredEntityRecord => ({
      entity_type: 'person',
      entity_id: id,
      slug,
      data: {
        id,
        slug,
        full_name: fullName,
        ...(overrides?.is_living !== undefined ? { is_living: overrides.is_living } : {}),
      },
      current_revision_id: asRevisionId(1),
      has_primary_source: true,
      deleted_at: overrides?.deleted_at ?? null,
      updated_at: '2026-11-27T10:00:00.000Z',
    });

    const records = new Map<string, StoredEntityRecord>([
      ['per_1', makePersonRecord('per_1', 'sidney-jones', 'Sidney Jones', { is_living: false })],
      ['per_2', makePersonRecord('per_2', 'zhang-wei', 'Zhang Wei', { is_living: false })],
      [
        'per_flag_living',
        makePersonRecord('per_flag_living', 'alex-garcia', 'Alex Garcia', { is_living: true }),
      ],
      [
        'per_redacted_name',
        makePersonRecord('per_redacted_name', 'living-person', 'Living', { is_living: false }),
      ],
      [
        'per_deleted',
        makePersonRecord('per_deleted', 'deleted-person', 'Deleted Ancestor', {
          deleted_at: '2026-11-27T12:00:00.000Z',
        }),
      ],
    ]);

    const getEntitySpy = vi.fn(
      async (_entityType: string, entityId: string) => records.get(entityId) ?? null
    );
    const getEntitiesBatchSpy = vi.fn(async (keys: readonly EntityLookupKey[]) => {
      const out = new Map<string, StoredEntityRecord | null>();
      for (const key of keys) {
        out.set(entityLookupCompositeKey(key.entityType, key.entityId), records.get(key.entityId) ?? null);
      }
      return out;
    });

    const batchStore: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch'> = {
      getEntity: getEntitySpy,
      getEntitiesBatch: getEntitiesBatchSpy,
    };

    const resolvedBatch = await resolveDeceasedAncestorRefs(
      [
        'per_1',
        'per_2',
        'per_1',
        'per_living_set',
        'per_flag_living',
        'per_redacted_name',
        'per_deleted',
        'per_missing',
      ],
      batchStore,
      new Set(['per_living_set'])
    );

    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(1);
    expect(getEntitySpy).toHaveBeenCalledTimes(0);
    // Living ID in livingPersonIds must never be requested from the store
    const requestedIds = getEntitiesBatchSpy.mock.calls[0]?.[0].map((k) => k.entityId) ?? [];
    expect(requestedIds).not.toContain('per_living_set');
    expect(requestedIds).toEqual([
      'per_1',
      'per_2',
      'per_flag_living',
      'per_redacted_name',
      'per_deleted',
      'per_missing',
    ]);
    expect([...resolvedBatch.keys()]).toEqual(['per_1', 'per_2']);
    expect(resolvedBatch.get('per_1')).toEqual({
      id: 'per_1',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
    });
    expect(resolvedBatch.get('per_2')).toEqual({ id: 'per_2', slug: 'zhang-wei', full_name: 'Zhang Wei' });

    // Empty or all-living inputs skip store calls completely
    getEntitiesBatchSpy.mockClear();
    const emptyResolved = await resolveDeceasedAncestorRefs(
      ['per_living_set'],
      batchStore,
      new Set(['per_living_set'])
    );
    expect(emptyResolved.size).toBe(0);
    expect(getEntitiesBatchSpy).toHaveBeenCalledTimes(0);

    // Fallback when getEntitiesBatch is omitted calls getEntity in parallel
    let inFlight = 0;
    let maxConcurrency = 0;
    const fallbackGetEntity = vi.fn(async (_entityType: string, entityId: string) => {
      inFlight += 1;
      maxConcurrency = Math.max(maxConcurrency, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return records.get(entityId) ?? null;
    });
    const fallbackStore: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch'> = {
      getEntity: fallbackGetEntity,
    };
    const resolvedFallback = await resolveDeceasedAncestorRefs(
      ['per_1', 'per_2', 'per_living_set'],
      fallbackStore,
      new Set(['per_living_set'])
    );
    expect(fallbackGetEntity).toHaveBeenCalledTimes(2);
    expect(maxConcurrency).toBe(2);
    expect([...resolvedFallback.keys()]).toEqual(['per_1', 'per_2']);
  });

  it('executes at most 3 sequential DB waves on a 200-recipe catalog and skips unnecessary queries for by-person, anonymous favorites, and ?q= search', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig, {
      initialIso: '2026-11-27T12:00:00.000Z',
    });

    // Seed 100 unique deceased ancestors and 1 living person
    const deceasedOperations = Array.from({ length: 100 }, (_, idx) => {
      const id = `per_dec_${String(idx).padStart(3, '0')}`;
      const slug = `ancestor-${String(idx).padStart(3, '0')}`;
      const person = createSyntheticHistoricalPerson({
        id,
        slug,
        full_name: `Sidney Ancestor ${idx}`,
      });
      return {
        action: 'create' as const,
        entity_type: 'person' as const,
        entity_id: person.id,
        slug: person.slug,
        expected_parent_revision_id: null,
        before_json: null,
        after_json: person,
        summary: `Seed deceased ancestor ${idx}`,
        has_primary_source: true,
      };
    });
    const livingPerson = createSyntheticLivingPerson({
      id: 'per_living_bench',
      slug: 'alex-living-bench',
      full_name: 'Alex Garcia',
    });
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: basePorts.clock.nowIso(),
      operations: [
        ...deceasedOperations,
        {
          action: 'create',
          entity_type: 'person',
          entity_id: livingPerson.id,
          slug: livingPerson.slug,
          expected_parent_revision_id: null,
          before_json: null,
          after_json: livingPerson,
          summary: 'Seed living relative',
          has_primary_source: true,
        },
      ],
    });
    await basePorts.repository.upsertUser({
      email: 'steward@example.org',
      display_name: 'Archive Steward',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: basePorts.clock.nowIso(),
      last_login_at: null,
    });

    const { port: rawSqlPort, close } = createNodeSqlitePluginDb(RECIPES_DATABASE_NAMESPACE);
    try {
      const seedRepo = new SqlRecipesRepository(rawSqlPort);
      const courses: readonly RecipeCourse[] = ['breakfast', 'soup_salad', 'main', 'bread', 'dessert'];
      const actor = { id: 'steward@example.org', name: 'Archive Steward' };
      const viewerActorKey = await deriveRecipeActorKey({
        kind: 'user',
        email: 'steward@example.org',
        display_name: 'Archive Steward',
        role: 'editor',
      });
      expect(viewerActorKey).not.toBeNull();

      // Seed 200 active recipes.
      // Newest 100 recipes (idx 100..199) each attribute to a distinct deceased ancestor per_dec_000..099.
      // Older 100 recipes (idx 0..99) include living attribution on idx 0 and various tags/courses.
      for (let idx = 0; idx < 200; idx += 1) {
        const id = `rec_${String(idx).padStart(3, '0')}`;
        const attributedPersonId =
          idx >= 100
            ? `per_dec_${String(idx - 100).padStart(3, '0')}`
            : idx === 0
              ? livingPerson.id
              : `per_dec_${String(idx % 50).padStart(3, '0')}`;
        const createdAt = new Date(Date.UTC(2026, 0, 1, 0, idx, 0)).toISOString();
        await seedRepo.createRecipe({
          id,
          data: CreateRecipeInputSchema.parse({
            title: idx >= 80 ? `Heritage Harvest Dish ${idx}` : `Archive Dish ${idx}`,
            summary: `Family recipe summary ${idx}`,
            ingredients: [{ id: `ing-${idx}`, quantity: '2', unit: 'cups', item: 'flour' }],
            steps: [{ id: `step-${idx}`, instruction: 'Bake until golden.' }],
            course: courses[idx % courses.length],
            tags: idx % 3 === 0 ? ['autumn', 'family'] : idx % 3 === 1 ? ['holiday'] : [],
            source_era: idx % 2 === 0 ? '1940s' : '1950s',
            attributed_person_id: attributedPersonId,
          }),
          actor,
          nowIso: createdAt,
        });
        if (idx % 4 === 0 && viewerActorKey) {
          await seedRepo.starRecipe(id, viewerActorKey, createdAt);
        }
      }

      // Instrumentation counters reset before each request
      let activeInFlight = 0;
      let sequentialWaves = 0;
      let getEntitiesBatchCalls = 0;
      let getEntityCalls = 0;
      const executedSql: Array<{ readonly sql: string; readonly paramCount: number }> = [];

      const resetMetrics = (): void => {
        activeInFlight = 0;
        sequentialWaves = 0;
        getEntitiesBatchCalls = 0;
        getEntityCalls = 0;
        executedSql.length = 0;
      };

      const trackWave = async <T>(fn: () => Promise<T>): Promise<T> => {
        if (activeInFlight === 0) {
          sequentialWaves += 1;
        }
        activeInFlight += 1;
        try {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return await fn();
        } finally {
          activeInFlight -= 1;
        }
      };

      const instrumentedDb: PluginDatabasePort = {
        adapterKind: rawSqlPort.adapterKind,
        namespace: rawSqlPort.namespace,
        query(sql, params, parseRow) {
          executedSql.push({ sql, paramCount: params.length });
          return trackWave(() => rawSqlPort.query(sql, params, parseRow));
        },
        first(sql, params, parseRow) {
          executedSql.push({ sql, paramCount: params.length });
          return trackWave(() => rawSqlPort.first(sql, params, parseRow));
        },
        run(sql, params = []) {
          executedSql.push({ sql, paramCount: params.length });
          return trackWave(() => rawSqlPort.run(sql, params));
        },
        batch(statements) {
          for (const stmt of statements) {
            executedSql.push({ sql: stmt.sql, paramCount: stmt.params?.length ?? 0 });
          }
          return trackWave(() => rawSqlPort.batch(statements));
        },
      };

      const baseRepo = basePorts.repository;
      const instrumentedRepo = new Proxy(baseRepo, {
        get(target, prop, receiver) {
          if (prop === 'getLivingPersonIds') {
            return () => trackWave(() => target.getLivingPersonIds());
          }
          if (prop === 'getEntity') {
            return (entityType: Parameters<EntityReadStore['getEntity']>[0], entityId: string) => {
              getEntityCalls += 1;
              return trackWave(() => target.getEntity(entityType, entityId));
            };
          }
          if (prop === 'getEntitiesBatch') {
            return (keys: readonly EntityLookupKey[]) => {
              getEntitiesBatchCalls += 1;
              return trackWave(() => {
                if (!target.getEntitiesBatch) {
                  throw new Error('Expected in-memory repository to support getEntitiesBatch');
                }
                return target.getEntitiesBatch(keys);
              });
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const recipesPlugin = createRecipesServerPlugin({
        repository: new SqlRecipesRepository(instrumentedDb),
        readMinRole: 'public',
      });
      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...basePorts,
          repository: instrumentedRepo,
          plugins: [recipesPlugin],
        },
        sessionSecret: CONTRACT_SESSION_SECRET,
      });

      const sessionToken = await signSessionToken({
        secret: CONTRACT_SESSION_SECRET,
        clock: basePorts.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: 'steward@example.org',
          display_name: 'Archive Steward',
          role: 'editor',
        },
      });
      const authHeaders = {
        cookie: `${getSessionCookieName(CONTRACT_TEST_ORIGIN.startsWith('https://'))}=${sessionToken}`,
      };

      // 1. Signed-in GET /api/plugins/recipes?limit=40 -> <= 3 waves, 1 getEntitiesBatch, 0 getEntity
      resetMetrics();
      const res40 = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?limit=40`, { headers: authHeaders })
      );
      expect(res40.status).toBe(200);
      const body40 = (await res40.json()) as {
        recipes: Array<{ id: string; viewer_has_starred: boolean; attributed_person: { id: string } | null }>;
        total: number;
        facets: { courses: string[]; tags: string[] };
      };
      expect(body40.total).toBe(200);
      expect(body40.recipes).toHaveLength(40);
      expect(body40.facets.courses).toEqual(['bread', 'breakfast', 'dessert', 'main', 'soup_salad']);
      expect(body40.facets.tags).toEqual(['autumn', 'family', 'holiday']);
      expect(sequentialWaves).toBeLessThanOrEqual(3);
      expect(getEntitiesBatchCalls).toBe(1);
      expect(getEntityCalls).toBe(0);
      expect(executedSql.some((q) => q.sql.includes('SELECT recipe_id FROM plugin_recipes_stars'))).toBe(
        false
      );

      // 2. Signed-in GET /api/plugins/recipes?limit=100 (100 unique ancestors) -> <= 3 waves, 1 getEntitiesBatch, 0 getEntity
      resetMetrics();
      const res100 = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?limit=100`, { headers: authHeaders })
      );
      expect(res100.status).toBe(200);
      const body100 = (await res100.json()) as {
        recipes: Array<{ id: string; viewer_has_starred: boolean; attributed_person: { id: string } | null }>;
        total: number;
      };
      expect(body100.total).toBe(200);
      expect(body100.recipes).toHaveLength(100);
      const uniqueResolvedAncestors = new Set(
        body100.recipes.map((r) => r.attributed_person?.id).filter((id): id is string => Boolean(id))
      );
      expect(uniqueResolvedAncestors.size).toBe(100);
      expect(sequentialWaves).toBeLessThanOrEqual(3);
      expect(getEntitiesBatchCalls).toBe(1);
      expect(getEntityCalls).toBe(0);

      // 3. GET /api/plugins/recipes/by-person/:personId skips facet queries
      resetMetrics();
      const resByPerson = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes/by-person/per_dec_000`, {
          headers: authHeaders,
        })
      );
      expect(resByPerson.status).toBe(200);
      const bodyByPerson = (await resByPerson.json()) as { recipes: unknown[]; total: number };
      expect(bodyByPerson.total).toBe(2);
      expect(executedSql.some((q) => q.sql.includes('SELECT DISTINCT'))).toBe(false);

      // 4. Anonymous favorites=1 fetches only facets (no COUNT(*), no page SELECT)
      resetMetrics();
      const resAnonFav = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?favorites=1`)
      );
      expect(resAnonFav.status).toBe(200);
      const bodyAnonFav = (await resAnonFav.json()) as {
        recipes: unknown[];
        total: number;
        facets: { courses: string[]; tags: string[] };
      };
      expect(bodyAnonFav.recipes).toEqual([]);
      expect(bodyAnonFav.total).toBe(0);
      expect(bodyAnonFav.facets.courses).toEqual(['bread', 'breakfast', 'dessert', 'main', 'soup_salad']);
      expect(executedSql.every((q) => q.sql.includes('SELECT DISTINCT'))).toBe(true);
      expect(executedSql.some((q) => q.sql.includes('COUNT(*)'))).toBe(false);

      // 5. ?q= search executes bounded SQL pagination (LIMIT/OFFSET + COUNT(*)) with zero hydration queries and queries plugin_recipes_tags for tag facets
      resetMetrics();
      const resSearch = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?q=Heritage+Harvest&limit=100`, {
          headers: authHeaders,
        })
      );
      expect(resSearch.status).toBe(200);
      const bodySearch = (await resSearch.json()) as {
        recipes: Array<{ id: string; viewer_has_starred: boolean }>;
        total: number;
        facets: { courses: string[]; tags: string[] };
      };
      expect(bodySearch.total).toBe(120);
      expect(bodySearch.recipes).toHaveLength(100);
      expect(bodySearch.facets.tags).toEqual(['autumn', 'family', 'holiday']);
      // Search page query must be bounded with LIMIT ? OFFSET ? and use plugin_recipes_tags (never tags_json)
      const searchPageQuery = executedSql.find(
        (q) => q.sql.includes('LOWER(r.title) LIKE') && q.sql.includes('LIMIT ? OFFSET ?')
      );
      expect(searchPageQuery).toBeDefined();
      expect(searchPageQuery?.sql).toContain('plugin_recipes_tags');
      expect(searchPageQuery?.sql).not.toContain('LOWER(r.tags_json)');
      // Search page query folds COUNT(*) OVER() into the bounded page query (no separate COUNT(*) scan)
      expect(searchPageQuery?.sql).toContain('COUNT(*) OVER() AS __total_count');
      const separateCountQueries = executedSql.filter(
        (q) => q.sql.includes('SELECT COUNT(*) AS count') && q.sql.includes('LOWER(r.title) LIKE')
      );
      expect(separateCountQueries).toHaveLength(0);
      // No second-round hydration query (r.id IN (...))
      const hydrationQueries = executedSql.filter((q) => q.sql.includes('r.id IN ('));
      expect(hydrationQueries).toHaveLength(0);
      // Facets are served from the isolate TTL cache (or plugin_recipes_tags on cold load, never tags_json)
      expect(executedSql.some((q) => q.sql.includes('SELECT DISTINCT tags_json'))).toBe(false);

      // 5a. GET /api/plugins/recipes?include_facets=0 skips facet queries while keeping pagination accurate
      resetMetrics();
      const resNoFacets = await server.fetch(
        new Request(
          `${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?q=Heritage+Harvest&limit=20&offset=20&include_facets=0`,
          { headers: authHeaders }
        )
      );
      expect(resNoFacets.status).toBe(200);
      const bodyNoFacets = (await resNoFacets.json()) as {
        recipes: Array<{ id: string }>;
        total: number;
        facets: { courses: string[]; tags: string[] };
      };
      expect(bodyNoFacets.total).toBe(120);
      expect(bodyNoFacets.recipes).toHaveLength(20);
      expect(bodyNoFacets.facets).toEqual({ courses: [], tags: [] });
      expect(executedSql.some((q) => q.sql.includes('SELECT DISTINCT'))).toBe(false);
      expect(executedSql.filter((q) => q.sql.includes('r.id IN ('))).toHaveLength(0);

      // Anonymous favorites=1&include_facets=0 skips facet queries too
      resetMetrics();
      const resAnonFavNoFacets = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?favorites=1&include_facets=0`)
      );
      expect(resAnonFavNoFacets.status).toBe(200);
      const bodyAnonFavNoFacets = (await resAnonFavNoFacets.json()) as {
        recipes: unknown[];
        total: number;
        facets: { courses: string[]; tags: string[] };
      };
      expect(bodyAnonFavNoFacets.recipes).toEqual([]);
      expect(bodyAnonFavNoFacets.total).toBe(0);
      expect(bodyAnonFavNoFacets.facets).toEqual({ courses: [], tags: [] });
      expect(executedSql).toHaveLength(0);

      // 5b. getStarredRecipeIds with > 120 IDs chunks <= 76 params per query and short-circuits empty arrays
      resetMetrics();
      const sqlRepo = new SqlRecipesRepository(instrumentedDb);
      const manyIds = Array.from({ length: 130 }, (_, idx) => `rec_${String(idx).padStart(3, '0')}`);
      const starredMany = await sqlRepo.getStarredRecipeIds(viewerActorKey ?? 'usr_missing', manyIds);
      expect(starredMany.size).toBe(33); // idx 0, 4, 8, ..., 128
      const starChunkQueries = executedSql.filter((q) => q.sql.includes('recipe_id IN ('));
      expect(starChunkQueries.length).toBe(2);
      for (const q of starChunkQueries) {
        expect(q.paramCount).toBeLessThanOrEqual(76);
      }
      resetMetrics();
      expect((await sqlRepo.getStarredRecipeIds(viewerActorKey ?? 'usr_missing', [])).size).toBe(0);
      expect(executedSql).toHaveLength(0);

      // 6. Living-person attribution remains redacted on offset=100..199 page (rec_000)
      const resOlder = await server.fetch(
        new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes?limit=100&offset=100`, {
          headers: authHeaders,
        })
      );
      expect(resOlder.status).toBe(200);
      const bodyOlder = (await resOlder.json()) as {
        recipes: Array<{ id: string; attributed_person_id: string | null; attributed_person: unknown }>;
      };
      const livingAttributedRecipe = bodyOlder.recipes.find((r) => r.id === 'rec_000');
      expect(livingAttributedRecipe).toBeDefined();
      expect(livingAttributedRecipe?.attributed_person_id).toBeNull();
      expect(livingAttributedRecipe?.attributed_person).toBeNull();
    } finally {
      close();
    }
  });

  it('0002_recipes_search_indexes CTE handles NULL, empty, malformed, and non-array tags_json idempotently', () => {
    const db = new DatabaseSync(':memory:');
    try {
      // Create a permissive plugin_recipes_items table (allowing NULL tags_json to prove CTE safety on legacy rows).
      db.exec(`
        CREATE TABLE plugin_recipes_items (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL,
          title TEXT NOT NULL,
          tags_json TEXT,
          source_era TEXT NOT NULL DEFAULT '',
          star_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          deleted_at TEXT
        );
      `);
      const insert = db.prepare(
        `INSERT INTO plugin_recipes_items (id, slug, title, tags_json, source_era, star_count, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, '1940s', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`
      );
      insert.run('r_null', 'r-null', 'Null tags', null, null);
      insert.run('r_empty', 'r-empty', 'Empty tags', '', null);
      insert.run('r_invalid', 'r-invalid', 'Malformed JSON', '{not valid json', null);
      insert.run('r_object', 'r-object', 'JSON object', '{"a":"b"}', null);
      insert.run('r_number', 'r-number', 'JSON number', '42', null);
      insert.run('r_string', 'r-string', 'JSON string', '"hello"', null);
      insert.run('r_jnull', 'r-jnull', 'JSON null', 'null', null);
      insert.run(
        'r_mixed',
        'r-mixed',
        'Mixed array',
        '["Autumn", "  Pie  ", "autumn", "", "   ", 123, null, {"a":1}, true]',
        null
      );
      insert.run('r_deleted', 'r-deleted', 'Soft deleted', '["ghost"]', '2026-01-02T00:00:00.000Z');

      // Run migration 0002 twice to confirm both backfill correctness and idempotency.
      for (let pass = 0; pass < 2; pass += 1) {
        for (const stmt of splitPluginSqlStatements(RECIPES_SEARCH_INDEXES_MIGRATION_SQL)) {
          db.exec(stmt);
        }
      }

      const rows = db
        .prepare('SELECT recipe_id, tag FROM plugin_recipes_tags ORDER BY recipe_id ASC, tag ASC')
        .all() as Array<{ recipe_id: string; tag: string }>;
      expect(rows).toEqual([
        { recipe_id: 'r_mixed', tag: 'autumn' },
        { recipe_id: 'r_mixed', tag: 'pie' },
      ]);
    } finally {
      db.close();
    }
  });

  it('reports degraded status and 503 PLUGIN_MIGRATION_REQUIRED when 0001 is applied without 0002 plugin_recipes_tags', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      for (const stmt of splitPluginSqlStatements(RECIPES_INITIAL_MIGRATION_SQL)) {
        db.exec(stmt);
      }
      const unmigratedPort: PluginDatabasePort = {
        adapterKind: 'node-sqlite',
        namespace: RECIPES_DATABASE_NAMESPACE,
        async query<T>(
          sql: string,
          params: readonly PluginSqlValue[],
          parseRow: (raw: Record<string, unknown>) => T
        ): Promise<readonly T[]> {
          const scoped = assertScopedPluginSql(RECIPES_DATABASE_NAMESPACE, sql);
          const rows = db.prepare(scoped).all(...params) as Record<string, unknown>[];
          return rows.map((row) => parseRow(row));
        },
        async first<T>(
          sql: string,
          params: readonly PluginSqlValue[],
          parseRow: (raw: Record<string, unknown>) => T
        ): Promise<T | null> {
          const scoped = assertScopedPluginSql(RECIPES_DATABASE_NAMESPACE, sql);
          const row = db.prepare(scoped).get(...params) as Record<string, unknown> | undefined;
          return row ? parseRow(row) : null;
        },
        async run(sql: string, params: readonly PluginSqlValue[] = []): Promise<PluginSqlRunResult> {
          const scoped = assertScopedPluginSql(RECIPES_DATABASE_NAMESPACE, sql);
          const res = db.prepare(scoped).run(...params);
          return { changes: Number(res.changes), lastRowId: Number(res.lastInsertRowid) };
        },
        async batch(statements: readonly PluginSqlStatement[]): Promise<readonly PluginSqlRunResult[]> {
          return statements.map((s) => {
            const scoped = assertScopedPluginSql(RECIPES_DATABASE_NAMESPACE, s.sql);
            const res = db.prepare(scoped).run(...(s.params ?? []));
            return { changes: Number(res.changes), lastRowId: Number(res.lastInsertRowid) };
          });
        },
      };

      const siteConfig = createSyntheticSiteConfig();
      const basePorts = createInMemoryServerPorts(siteConfig);
      const plugin = createRecipesServerPlugin({ readMinRole: 'public' });
      const pluginDatabaseFactory = {
        adapterKind: 'node-sqlite',
        forPlugin: () => unmigratedPort,
      };

      const status = await plugin.getStatus?.({
        mode: 'public',
        siteConfig,
        ports: { ...basePorts, pluginDatabaseFactory },
      });
      expect(status?.status).toBe('degraded');
      expect(status?.detail).toContain('0002_recipes_search_indexes');

      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...basePorts,
          pluginDatabaseFactory,
          plugins: [plugin],
        },
        sessionSecret: CONTRACT_SESSION_SECRET,
      });
      const res = await server.fetch(new Request(`${CONTRACT_TEST_ORIGIN}/api/plugins/recipes`));
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      expect(body.error?.code).toBe('PLUGIN_MIGRATION_REQUIRED');
      expect(body.error?.message).toContain('0002_recipes_search_indexes');
    } finally {
      db.close();
    }
  });
});
