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
    const inviteViewer = { kind: 'invite_viewer' as const, invite_token: 'inv1', label: 'Guest' };
    const signedInViewer = {
      kind: 'user' as const,
      email: 'vw@a.org',
      display_name: 'Viewer',
      role: 'viewer' as const,
    };
    const editor = { kind: 'user' as const, email: 'ed@a.org', display_name: 'Ed', role: 'editor' as const };
    const admin = { kind: 'user' as const, email: 'ad@a.org', display_name: 'Ad', role: 'admin' as const };

    expect(canCreateOrEditRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCreateOrEditRecipe(inviteViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCreateOrEditRecipe(signedInViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCreateOrEditRecipe(editor, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(canCreateOrEditRecipe(admin, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(
      canCreateOrEditRecipe(signedInViewer, {
        ...DEFAULT_RECIPES_RUNTIME_SETTINGS,
        create_edit_min_role: 'admin',
      })
    ).toBe(false);
    expect(
      canCreateOrEditRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, create_edit_min_role: 'admin' })
    ).toBe(false);
    expect(
      canCreateOrEditRecipe(admin, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, create_edit_min_role: 'admin' })
    ).toBe(true);

    expect(canStarRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canStarRecipe(anon, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' })).toBe(false);
    expect(canStarRecipe(inviteViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(
      canStarRecipe(inviteViewer, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' })
    ).toBe(true);
    expect(canStarRecipe(signedInViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(
      canStarRecipe(signedInViewer, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, star_min_role: 'viewer' })
    ).toBe(true);
    expect(canStarRecipe(editor, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(canStarRecipe(admin, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);

    expect(canCommentOnRecipe(anon, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCommentOnRecipe(inviteViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(false);
    expect(canCommentOnRecipe(signedInViewer, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(canCommentOnRecipe(editor, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(canCommentOnRecipe(admin, DEFAULT_RECIPES_RUNTIME_SETTINGS)).toBe(true);
    expect(
      canCommentOnRecipe(signedInViewer, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(false);
    expect(
      canCommentOnRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(false);
    expect(
      canCommentOnRecipe(admin, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'admin' })
    ).toBe(true);
    expect(
      canCommentOnRecipe(signedInViewer, {
        ...DEFAULT_RECIPES_RUNTIME_SETTINGS,
        comment_min_role: 'disabled',
      })
    ).toBe(false);
    expect(
      canCommentOnRecipe(editor, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'disabled' })
    ).toBe(false);
    expect(
      canCommentOnRecipe(admin, { ...DEFAULT_RECIPES_RUNTIME_SETTINGS, comment_min_role: 'disabled' })
    ).toBe(false);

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
        signedInViewer,
        { created_by_id: 'ed@a.org' },
        DEFAULT_RECIPES_RUNTIME_SETTINGS
      )
    ).toEqual({
      can_edit: false,
      can_delete: false,
      can_upload: false,
      can_star: true,
      can_comment: true,
    });
    expect(
      computeRecipePermissions(
        inviteViewer,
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

    // Cookbook export query filters, boolean param parsing, favorites scope, invalid params -> 400
    const filteredJson = await server.fetch(
      new Request(
        `https://archive.example${RECIPES_API_PREFIX}/export/cookbook?scope=filtered&format=json&group_by=ancestor&q=biscuits&course=bread&era=1920s&tag=heirloom&attributed_person_id=p-ada&title=My%20Book&dedication=To%20all&include_photos=no&include_stories=0`
      )
    );
    expect(filteredJson.status).toBe(200);

    const favJson = await server.fetch(
      new Request(
        `https://archive.example${RECIPES_API_PREFIX}/export/cookbook?scope=favorites&format=json&include_photos=yes&include_stories=1`,
        { headers: { cookie: adminCookie } }
      )
    );
    expect(favJson.status).toBe(200);

    const badCourse = await server.fetch(
      new Request(
        `https://archive.example${RECIPES_API_PREFIX}/export/cookbook?scope=filtered&course=invalid_course`
      )
    );
    expect(badCourse.status).toBe(400);

    const badFormat = await server.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}/export/cookbook?format=docx`)
    );
    expect(badFormat.status).toBe(400);

    // Private archive anonymous cookbook export -> 401
    const privateServer = createKinloomServer({
      siteConfig: makeSiteConfig(),
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });
    const privAnonExport = await privateServer.fetch(
      new Request(`https://archive.example${RECIPES_API_PREFIX}/export/cookbook?format=json`)
    );
    expect(privAnonExport.status).toBe(401);
  });
});
