import {
  type AtomicMutationOp,
  type KinloomSiteConfig,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import {
  canCommentOnRecipe,
  canCreateOrEditRecipe,
  canStarRecipe,
  computeRecipePermissions,
  createRecipesServerPlugin,
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
  RECIPES_API_PREFIX,
} from './serverPlugin.js';

const SESSION_SECRET = 'test-recipes-server-branch-secret-32-chars!!';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: { title: 'Recipes Branch Archive', familyName: 'Alder', gedcomSourceName: 'REC_SRV_BRANCH' },
  });
}

async function createCookie(
  clock: FixedClock,
  email: string,
  role: 'admin' | 'editor',
  displayName: string
): Promise<string> {
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email, display_name: displayName, role },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('Recipes serverPlugin permission helpers and HTTP error/edge branches', () => {
  it('evaluates permission helpers across principal kinds and runtime settings', () => {
    const anon = { kind: 'anonymous' as const };
    const agent = { kind: 'agent' as const, token_id: 'tok1', label: 'Bot', scope: 'read_backup' as const };
    const viewer = { kind: 'invite_viewer' as const, invite_token: 'inv1', label: 'Guest' };
    const editor = { kind: 'user' as const, email: 'ed@a.org', display_name: 'Ed', role: 'editor' as const };
    const admin = { kind: 'user' as const, email: 'ad@a.org', display_name: 'Ad', role: 'admin' as const };

    expect(canCreateOrEditRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(
      canCreateOrEditRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, create_edit_min_role: 'admin' })
    ).toBe(false);
    expect(
      canCreateOrEditRecipe(admin, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, create_edit_min_role: 'admin' })
    ).toBe(true);

    expect(canStarRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canStarRecipe(viewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canStarRecipe(viewer, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' })).toBe(
      true
    );
    expect(canStarRecipe(editor, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);

    expect(canCommentOnRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(
      canCommentOnRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'disabled' })
    ).toBe(false);
    expect(
      canCommentOnRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(false);
    expect(
      canCommentOnRecipe(admin, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(true);

    expect(
      computeRecipePermissions(agent, { created_by_id: 'ed@a.org' }, DEFAULT_RECIPES_RUNTIME_SETTINGS)
    ).toEqual({
      can_edit: false,
      can_delete: false,
      can_upload: false,
      can_star: false,
      can_comment: false,
    });
    expect(
      computeRecipePermissions(
        viewer,
        { created_by_id: 'ed@a.org' },
        { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' }
      )
    ).toMatchObject({ can_star: true, can_comment: false });
  });

  it('exercises HTTP 400/403/404/409 validation, conflict, photo, comment, and status fallback paths', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    await ports.repository.upsertUser({
      email: 'editor2@archive.example',
      display_name: 'Editor Two',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });

    const op: AtomicMutationOp = {
      entity_type: 'person',
      entity_id: 'p-ada',
      slug: 'ada-lovelace',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed Ada',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-ada',
        slug: 'ada-lovelace',
        full_name: 'Ada Lovelace',
        given_name: 'Ada',
        surname: 'Lovelace',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1815',
        death_edtf: '1852',
        portrait_url: null,
      }),
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T12:00:00.000Z',
      operations: [op],
    });

    const repo = new InMemoryRecipesRepository();
    const plugin = createRecipesServerPlugin({
      repository: repo,
      readMinRole: 'public',
      initialSettings: { max_photos_per_recipe: 1 },
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const adminCookie = await createCookie(
      ports.clock as FixedClock,
      'admin@archive.example',
      'admin',
      'Admin'
    );
    const editor2Cookie = await createCookie(
      ports.clock as FixedClock,
      'editor2@archive.example',
      'editor',
      'Editor Two'
    );
    const adminHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };
    const editor2Headers = {
      cookie: editor2Cookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Unknown route shapes -> 404 across GET, POST, PUT, PATCH, DELETE
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}/a/b/c/d`))).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/a/b/c/d`, {
            method: 'POST',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/a/b`, {
            method: 'PUT',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/a/b`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/a/b/c/d`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);

    // Invalid query params -> 400 (course/sort validation) and pagination bounds
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}?course=invalid_course`)))
        .status
    ).toBe(400);
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}?sort=invalid_sort`)))
        .status
    ).toBe(400);
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}?limit=abc`))).status
    ).toBe(400);

    // Missing recipe 404s across endpoints
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}/missing`))).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/star`, {
            method: 'POST',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/star`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/comments`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'hi' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/comments/c1`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'hi' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/comments/c1`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/photos/reorder`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ photo_ids: [] }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/photos/p1`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/missing/photos/p1`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);

    // Create two recipes to test version conflict & slug conflict
    const r1Res = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ title: 'Biscuits', slug: 'biscuits', attributed_person_id: 'p-ada' }),
      })
    );
    expect(r1Res.status).toBe(201);
    const r2Res = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ title: 'Pie', slug: 'pie' }),
      })
    );
    expect(r2Res.status).toBe(201);

    // Slug conflict -> 409
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/pie`, {
            method: 'PUT',
            headers: adminHeaders,
            body: JSON.stringify({ title: 'Pie', slug: 'biscuits', expected_version: 1 }),
          })
        )
      ).status
    ).toBe(409);

    // Version conflict -> 409
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ title: 'Biscuits v2', expected_version: 99 }),
          })
        )
      ).status
    ).toBe(409);

    // Comment edge cases: invalid parent, max depth exceeded, edit other's comment -> 403, missing comment -> 404
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'reply', parent_comment_id: 'no-such-parent' }),
          })
        )
      ).status
    ).toBe(400);

    const cRootRes = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ body_md: 'Root comment' }),
      })
    );
    const { comment: cRoot } = (await cRootRes.json()) as { comment: { id: string } };
    const cReplyRes = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ body_md: 'Depth 1 reply', parent_comment_id: cRoot.id }),
      })
    );
    const { comment: cReply } = (await cReplyRes.json()) as { comment: { id: string } };

    // Depth 2 reply -> 400 MAX_THREAD_DEPTH_EXCEEDED
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'Too deep', parent_comment_id: cReply.id }),
          })
        )
      ).status
    ).toBe(400);

    // Non-owner edit -> 403; missing comment edit/delete -> 404
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments/${cRoot.id}`, {
            method: 'PATCH',
            headers: editor2Headers,
            body: JSON.stringify({ body_md: 'Hijack' }),
          })
        )
      ).status
    ).toBe(403);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments/missing-c`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'Nope' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/comments/missing-c`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);

    // Photo upload validation errors: non-multipart, missing file, long caption, bad card_side, missing photo patch/delete
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos`, {
            method: 'POST',
            headers: adminHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(400);

    const noFileForm = new FormData();
    noFileForm.append('caption', 'No file');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: noFileForm,
          })
        )
      ).status
    ).toBe(400);

    const longCapForm = new FormData();
    longCapForm.append(
      'file',
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
      'a.png'
    );
    longCapForm.append('caption', 'x'.repeat(250));
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: longCapForm,
          })
        )
      ).status
    ).toBe(400);

    const badSideForm = new FormData();
    badSideForm.append(
      'file',
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }),
      'a.png'
    );
    badSideForm.append('card_side', 'upside_down');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: badSideForm,
          })
        )
      ).status
    ).toBe(400);

    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos/missing-p`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ caption: 'x' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/biscuits/photos/missing-p`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);

    // getStatus / getReadonlySettings error handling (missing table vs generic error)
    const missingTablePlugin = createRecipesServerPlugin({
      repository: {
        ...repo,
        adapterKind: 'd1',
        countActiveRecipes: async () => {
          throw new Error('no such table: plugin_recipes_items');
        },
      } as unknown as InMemoryRecipesRepository,
    });
    expect(await missingTablePlugin.getStatus?.()).toMatchObject({ status: 'degraded' });
    expect(
      await missingTablePlugin.getReadonlySettings?.({
        values: {},
        configuredSecrets: {},
        ports,
        mode: 'public',
        siteConfig: {} as never,
      })
    ).toMatchObject({ recipe_count: 'migration required' });

    const genericErrPlugin = createRecipesServerPlugin({
      repository: {
        ...repo,
        adapterKind: 'd1',
        countActiveRecipes: async () => {
          throw new Error('connection lost');
        },
      } as unknown as InMemoryRecipesRepository,
    });
    expect(await genericErrPlugin.getStatus?.()).toMatchObject({
      status: 'degraded',
      detail: 'storage=d1 probe failed',
    });
    expect(
      await genericErrPlugin.getReadonlySettings?.({
        values: {},
        configuredSecrets: {},
        ports,
        mode: 'public',
        siteConfig: {} as never,
      })
    ).toMatchObject({ recipe_count: 0 });
  });

  it('covers whitespace segments, multipart field types, anonymous reads, error causes, invalid settings fallback, and repo race 404s', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T12:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-sidney',
          slug: 'sidney-jones',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Sidney',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-sidney',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1880',
            death_edtf: '1950',
            portrait_url: null,
          }),
        },
      ],
    });

    // Store invalid/out-of-range plugin settings so mergeRecipesSettings falls back to defaults
    await ports.pluginSettingsStore?.savePluginSettings({
      pluginId: 'kinloom-recipes',
      values: {
        create_edit_min_role: 'invalid',
        upload_min_role: 'invalid',
        star_min_role: 'invalid',
        comment_min_role: 'invalid',
        max_photo_mb: 999,
        max_photos_per_recipe: 0,
        show_home_widget: 'not-a-bool' as unknown as boolean,
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-11-27T12:00:00.000Z',
    });

    const repo = new InMemoryRecipesRepository();
    const plugin = createRecipesServerPlugin({
      repository: repo,
      readMinRole: 'public',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const adminCookie = await createCookie(
      ports.clock as FixedClock,
      'admin@archive.example',
      'admin',
      'Admin'
    );
    const adminHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Create a recipe attributed to Sidney Jones
    const createRes = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ title: 'Sourdough', slug: 'sourdough', attributed_person_id: 'p-sidney' }),
      })
    );
    expect(createRes.status).toBe(201);

    // Anonymous reads covering viewerActorKey === null branches
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}?favorites=1`))).status
    ).toBe(200);
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}/by-person/p-sidney`)))
        .status
    ).toBe(200);
    expect(
      (await server.fetch(new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough`))).status
    ).toBe(200);

    // Whitespace-encoded segments across GET/POST/PATCH/DELETE -> 404/400
    const whitespaceCases: Array<{ method: string; path: string; expected: number; body?: string }> = [
      { method: 'GET', path: '/photos/%20', expected: 404 },
      { method: 'GET', path: '/%20/photos/p1', expected: 404 },
      { method: 'GET', path: '/no-such-recipe/photos/p1', expected: 404 },
      { method: 'GET', path: '/by-person/%20', expected: 400 },
      { method: 'GET', path: '/%20/comments', expected: 404 },
      { method: 'GET', path: '/%20', expected: 404 },
      { method: 'PATCH', path: '/%20', expected: 404, body: '{}' },
      { method: 'POST', path: '/%20/comments', expected: 404, body: JSON.stringify({ body_md: 'x' }) },
      { method: 'POST', path: '/%20/star', expected: 404 },
      { method: 'POST', path: '/%20/photos', expected: 404 },
      {
        method: 'POST',
        path: '/%20/photos/reorder',
        expected: 404,
        body: JSON.stringify({ photo_ids: ['p1'] }),
      },
      {
        method: 'PATCH',
        path: '/%20/comments/c1',
        expected: 404,
        body: JSON.stringify({ body_md: 'x' }),
      },
      {
        method: 'PATCH',
        path: '/sourdough/comments/%20',
        expected: 404,
        body: JSON.stringify({ body_md: 'x' }),
      },
      { method: 'PATCH', path: '/%20/photos/p1', expected: 404, body: '{}' },
      { method: 'DELETE', path: '/%20/star', expected: 404 },
      { method: 'DELETE', path: '/%20', expected: 404 },
      { method: 'DELETE', path: '/%20/comments/c1', expected: 404 },
      { method: 'DELETE', path: '/sourdough/comments/%20', expected: 404 },
      { method: 'DELETE', path: '/%20/photos/p1', expected: 404 },
    ];
    for (const tc of whitespaceCases) {
      const res = await server.fetch(
        new Request(`https://archive.example${RECIPES_API_PREFIX}${tc.path}`, {
          method: tc.method,
          ...(tc.method === 'GET' ? {} : { headers: adminHeaders }),
          ...(tc.body ? { body: tc.body } : {}),
        })
      );
      expect(res.status, `${tc.method} ${tc.path}`).toBe(tc.expected);
    }

    // Multipart upload field validation branches (non-string caption/card_side/set_cover/sort_order, empty/invalid sort_order, false set_cover)
    const pngBlob = new Blob(
      [
        new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
          0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
          0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
          0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
          0x42, 0x60, 0x82,
        ]),
      ],
      { type: 'image/png' }
    );

    const badCaptionFile = new FormData();
    badCaptionFile.append('file', pngBlob, 'a.png');
    badCaptionFile.append('caption', new Blob(['x']), 'cap.txt');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: badCaptionFile,
          })
        )
      ).status
    ).toBe(400);

    const badSideFile = new FormData();
    badSideFile.append('file', pngBlob, 'a.png');
    badSideFile.append('card_side', new Blob(['front']), 'side.txt');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: badSideFile,
          })
        )
      ).status
    ).toBe(400);

    const badSetCoverFile = new FormData();
    badSetCoverFile.append('file', pngBlob, 'a.png');
    badSetCoverFile.append('set_cover', new Blob(['true']), 'cov.txt');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: badSetCoverFile,
          })
        )
      ).status
    ).toBe(400);

    const badSortFile = new FormData();
    badSortFile.append('file', pngBlob, 'a.png');
    badSortFile.append('sort_order', new Blob(['1']), 'sort.txt');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: badSortFile,
          })
        )
      ).status
    ).toBe(400);

    const nonIntSort = new FormData();
    nonIntSort.append('file', pngBlob, 'a.png');
    nonIntSort.append('sort_order', 'abc');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: nonIntSort,
          })
        )
      ).status
    ).toBe(400);

    const validBlankSort = new FormData();
    validBlankSort.append('file', pngBlob, 'a.png');
    validBlankSort.append('set_cover', '0');
    validBlankSort.append('sort_order', '   ');
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: validBlankSort,
          })
        )
      ).status
    ).toBe(201);

    // isMissingRecipesTableError cause branches (Error cause, string cause, plain string error)
    const errCausePlugin = createRecipesServerPlugin({
      repository: {
        ...repo,
        adapterKind: 'd1',
        countActiveRecipes: async () => {
          throw new Error('wrapper', { cause: new Error('no such table: plugin_recipes_items') });
        },
      } as unknown as InMemoryRecipesRepository,
    });
    expect(await errCausePlugin.getStatus?.()).toMatchObject({ status: 'degraded' });

    const strCausePlugin = createRecipesServerPlugin({
      repository: {
        ...repo,
        adapterKind: 'd1',
        countActiveRecipes: async () => {
          throw new Error('wrapper', { cause: 'no such table: plugin_recipes_items' });
        },
      } as unknown as InMemoryRecipesRepository,
    });
    expect(await strCausePlugin.getStatus?.()).toMatchObject({ status: 'degraded' });

    const plainStrPlugin = createRecipesServerPlugin({
      repository: {
        ...repo,
        adapterKind: 'd1',
        countActiveRecipes: () => Promise.reject('no such table: plugin_recipes_items'),
      } as unknown as InMemoryRecipesRepository,
    });
    expect(await plainStrPlugin.getStatus?.()).toMatchObject({ status: 'degraded' });

    // Repository race-condition not_found branches across update/comment/star/unstar/delete/photo
    const commentRes = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/comments`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ body_md: 'Great recipe' }),
      })
    );
    const { comment: seededComment } = (await commentRes.json()) as { comment: { id: string } };

    const raceRepo = Object.assign(Object.create(Object.getPrototypeOf(repo)), repo, {
      updateRecipe: async () => ({ kind: 'not_found' as const }),
      addComment: async () => ({ kind: 'recipe_not_found' as const }),
      starRecipe: async () => ({ kind: 'not_found' as const }),
      unstarRecipe: async () => ({ kind: 'not_found' as const }),
      addPhoto: async () => null,
      reorderPhotos: async () => null,
      updateComment: async () => ({ kind: 'not_found' as const }),
      softDeleteRecipe: async () => false,
      softDeleteComment: async () => ({ kind: 'not_found' as const }),
    }) as InMemoryRecipesRepository;

    const raceServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ repository: raceRepo, readMinRole: 'public' })],
      },
      sessionSecret: SESSION_SECRET,
    });

    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ title: 'Updated', expected_version: 1 }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/comments`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'Race' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/star`, {
            method: 'POST',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/star`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    const racePhotoForm = new FormData();
    racePhotoForm.append('file', pngBlob, 'race.png');
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos`, {
            method: 'POST',
            headers: { cookie: adminCookie, origin: 'https://archive.example' },
            body: racePhotoForm,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/photos/reorder`, {
            method: 'POST',
            headers: adminHeaders,
            body: JSON.stringify({ photo_ids: ['p1'] }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/comments/${seededComment.id}`, {
            method: 'PATCH',
            headers: adminHeaders,
            body: JSON.stringify({ body_md: 'Race edit' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await raceServer.fetch(
          new Request(`https://archive.example${RECIPES_API_PREFIX}/sourdough/comments/${seededComment.id}`, {
            method: 'DELETE',
            headers: adminHeaders,
          })
        )
      ).status
    ).toBe(404);
  });
});
