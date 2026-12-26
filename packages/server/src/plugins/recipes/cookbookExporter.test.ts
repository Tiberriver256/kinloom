import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { sha256Hex } from '../../crypto.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import {
  buildCookbookDocument,
  emitCookbookEpubBytes,
  emitCookbookTypstSource,
  isPhotoEligibleForCookbook,
  MAX_COOKBOOK_PHOTO_BYTES,
  MAX_COOKBOOK_PHOTO_EDGE_PX,
  MAX_COOKBOOK_RECIPES,
  MAX_COOKBOOK_TOTAL_PHOTO_BYTES,
  redactRecipeForCookbookExport,
  renderCookbookPdfBytes,
  serializeCookbookJson,
} from './cookbookExporter.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import type { RecipeCommentRecord, RecipeRecord } from './schemas.js';
import { createRecipesServerPlugin } from './serverPlugin.js';

function makeSyntheticRecipe(overrides: Partial<RecipeRecord> = {}): RecipeRecord {
  return {
    id: overrides.id ?? 'rec_001',
    slug: overrides.slug ?? 'oatmeal-hearth-bread',
    title: overrides.title ?? 'Oatmeal Hearth Bread',
    summary: overrides.summary ?? 'Hearty weekend loaf baked in cast iron.',
    story_md: overrides.story_md ?? 'Passed down from the Cedar Valley farmstead.',
    prep_minutes: overrides.prep_minutes ?? 25,
    cook_minutes: overrides.cook_minutes ?? 45,
    servings: overrides.servings ?? '2 loaves',
    course: overrides.course ?? 'bread',
    source_era: overrides.source_era ?? '1930s',
    provenance_note: overrides.provenance_note ?? 'Handwritten card in tin box.',
    attributed_person_id: overrides.attributed_person_id ?? 'per_deceased_1',
    tags: overrides.tags ?? ['baking', 'heirloom'],
    ingredients: overrides.ingredients ?? [
      { id: 'ing_1', quantity: '3', unit: 'cups', item: 'rolled oats', note: 'toasted', group: '' },
      { id: 'ing_2', quantity: '2', unit: 'cups', item: 'bread flour', note: '', group: '' },
    ],
    steps: overrides.steps ?? [
      { id: 'stp_1', instruction: 'Warm the milk and steep the oats for 15 minutes.', note: '' },
      { id: 'stp_2', instruction: 'Knead until smooth and bake at 375F until golden.', note: 'Tap crust' },
    ],
    cover_photo_id: overrides.cover_photo_id ?? null,
    star_count: overrides.star_count ?? 2,
    comment_count: overrides.comment_count ?? 0,
    version: overrides.version ?? 1,
    created_by_id: overrides.created_by_id ?? 'usr_1',
    created_by_name: overrides.created_by_name ?? 'Archive Steward',
    updated_by_id: overrides.updated_by_id ?? 'usr_1',
    updated_by_name: overrides.updated_by_name ?? 'Archive Steward',
    created_at: overrides.created_at ?? '2026-04-01T12:00:00Z',
    updated_at: overrides.updated_at ?? '2026-04-01T12:00:00Z',
    deleted_at: overrides.deleted_at ?? null,
  };
}

describe('cookbookExporter', () => {
  it('redacts living ancestor attribution and scrubs living names from all exported text', () => {
    const livingIds = new Set(['per_living_1']);
    const livingPattern = /\b(?:Riley\s+Alder|Riley)\b/gu;
    const recipe = makeSyntheticRecipe({
      title: "Riley Alder's Sunday Stew",
      summary: 'Made every autumn with Riley Alder.',
      story_md: 'Riley Alder learned this in the valley kitchen.',
      provenance_note: 'Copied by Riley Alder in 1998.',
      attributed_person_id: 'per_living_1',
      ingredients: [
        {
          id: 'ing_1',
          quantity: '1',
          unit: 'lb',
          item: 'root vegetables',
          note: "Riley's favorite",
          group: '',
        },
      ],
      steps: [{ id: 'stp_1', instruction: 'Simmer slowly as Riley Alder taught.', note: 'Watch heat' }],
    });
    const comments: RecipeCommentRecord[] = [
      {
        id: 'cmt_1',
        recipe_id: recipe.id,
        parent_comment_id: null,
        depth: 0,
        author_id: 'usr_2',
        author_key: 'user:usr_2',
        author_name: 'Riley Alder',
        body_md: 'Riley Alder adds extra thyme.',
        created_at: '2026-04-02T12:00:00Z',
        edited_at: null,
        deleted_at: null,
        deleted_by_role: null,
      },
    ];

    const redacted = redactRecipeForCookbookExport({
      recipe,
      livingIds,
      livingPattern,
      ancestorRef: { id: 'per_living_1', slug: 'riley-alder', full_name: 'Riley Alder' },
      includeStories: true,
      comments,
    });

    expect(redacted.attributedAncestor).toBeNull();
    const doc = buildCookbookDocument({
      title: 'Alder Family Cookbook',
      dedication: 'Dedicated to Riley Alder and family.',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: false,
      includeStories: true,
      generatedAt: '2026-04-10T00:00:00Z',
      livingPattern,
      recipes: [redacted],
    });

    const jsonStr = JSON.stringify(serializeCookbookJson(doc));
    const typstStr = emitCookbookTypstSource(doc);
    const epubStr = new TextDecoder('latin1').decode(emitCookbookEpubBytes(doc));

    for (const output of [jsonStr, typstStr, epubStr]) {
      expect(output).not.toContain('Riley Alder');
      expect(output).not.toContain('Riley');
    }
  });

  it('enforces bounded recipe count and photo resolution/byte limits', () => {
    const manyRecipes = Array.from({ length: MAX_COOKBOOK_RECIPES + 10 }, (_, idx) =>
      redactRecipeForCookbookExport({
        recipe: makeSyntheticRecipe({
          id: `rec_${idx}`,
          slug: `recipe-${idx}`,
          title: `Heirloom Dish ${idx}`,
        }),
        livingIds: new Set(),
        livingPattern: null,
        ancestorRef: null,
        includeStories: false,
      })
    );

    const doc = buildCookbookDocument({
      title: 'Bounded Cookbook',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: false,
      includeStories: false,
      generatedAt: '2026-04-10T00:00:00Z',
      livingPattern: null,
      recipes: manyRecipes,
    });

    expect(doc.totalRecipes).toBe(MAX_COOKBOOK_RECIPES);
    expect(doc.truncated).toBe(true);

    expect(
      isPhotoEligibleForCookbook({ mime_type: 'image/jpeg', size_bytes: 50_000, width: 800, height: 600 }, 0)
    ).toBe(true);
    expect(
      isPhotoEligibleForCookbook({ mime_type: 'image/webp', size_bytes: 50_000, width: 800, height: 600 }, 0)
    ).toBe(false);
    expect(
      isPhotoEligibleForCookbook(
        { mime_type: 'image/png', size_bytes: MAX_COOKBOOK_PHOTO_BYTES + 1, width: 800, height: 600 },
        0
      )
    ).toBe(false);
    expect(
      isPhotoEligibleForCookbook(
        { mime_type: 'image/jpeg', size_bytes: 50_000, width: MAX_COOKBOOK_PHOTO_EDGE_PX + 1, height: 600 },
        0
      )
    ).toBe(false);
    expect(
      isPhotoEligibleForCookbook(
        { mime_type: 'image/jpeg', size_bytes: 100_000, width: 800, height: 600 },
        MAX_COOKBOOK_TOTAL_PHOTO_BYTES - 50_000
      )
    ).toBe(false);
  });

  it('generates valid PDF, EPUB 3.0, and JSON outputs via standalone HTTP routes without bookPublishing', async () => {
    const repo = new InMemoryRecipesRepository();
    const deceasedId = 'per_deceased_1';
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    await repo.createRecipe({
      id: 'rec_001',
      data: {
        title: 'Oatmeal Hearth Bread',
        summary: 'Hearty weekend loaf baked in cast iron.',
        story_md: 'Baked every Sunday morning.',
        prep_minutes: 25,
        cook_minutes: 45,
        servings: '2 loaves',
        course: 'bread',
        source_era: '1930s',
        provenance_note: 'Tin box card.',
        attributed_person_id: deceasedId,
        tags: ['baking'],
        ingredients: [{ id: 'ing_1', quantity: '3', unit: 'cups', item: 'rolled oats', note: '', group: '' }],
        steps: [{ id: 'stp_1', instruction: 'Bake at 375F until golden.', note: '' }],
      },
      actor: { id: 'usr_1', name: 'Archive Steward' },
      nowIso: '2026-04-01T12:00:00Z',
    });

    const sessionSecret = 'test-session-secret-0123456789';
    const server = createKinloomServer({
      siteConfig,
      sessionSecret,
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });

    // Anonymous requests fail closed (401) in default private mode
    const anonRes = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook?scope=all&format=json')
    );
    expect(anonRes.status).toBe(401);

    await ports.repository.upsertUser({
      email: 'steward@alder.example.test',
      display_name: 'Archive Steward',
      role: 'editor',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });

    const token = await signSessionToken({
      secret: sessionSecret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@alder.example.test',
        display_name: 'Archive Steward',
        role: 'editor',
      },
    });
    const cookieHeader = `${getSessionCookieName(true)}=${token}`;

    const pdfRes = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://archive.example.org',
          cookie: cookieHeader,
        },
        body: JSON.stringify({
          scope: 'all',
          format: 'pdf',
          title: 'Alder Family Cookbook',
          group_by: 'ancestor',
        }),
      })
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder('latin1').decode(pdfBytes.slice(0, 8))).toContain('%PDF-1.4');

    const epubRes = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?scope=all&format=epub&group_by=course',
        { headers: { cookie: cookieHeader } }
      )
    );
    expect(epubRes.status).toBe(200);
    expect(epubRes.headers.get('content-type')).toBe('application/epub+zip');
    const epubBytes = new Uint8Array(await epubRes.arrayBuffer());
    // ZIP local file header PK\x03\x04 and uncompressed mimetype entry
    expect(epubBytes[0]).toBe(0x50);
    expect(epubBytes[1]).toBe(0x4b);
    const epubText = new TextDecoder('latin1').decode(epubBytes);
    expect(epubText).toContain('application/epub+zip');
    expect(epubText).toContain('OEBPS/content.opf');
    expect(epubText).toContain('Oatmeal Hearth Bread');

    const jsonRes = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook?scope=all&format=json', {
        headers: { cookie: cookieHeader },
      })
    );
    expect(jsonRes.status).toBe(200);
    const jsonPayload = (await jsonRes.json()) as {
      readonly total_recipes: number;
      readonly chapters: readonly { readonly recipes: readonly { readonly title: string }[] }[];
    };
    expect(jsonPayload.total_recipes).toBe(1);
    expect(jsonPayload.chapters[0]?.recipes[0]?.title).toBe('Oatmeal Hearth Bread');

    // Verify custom Typst compiler hook is invoked when provided
    const customPdf = await renderCookbookPdfBytes(
      buildCookbookDocument({
        title: 'Custom Hook',
        familyName: 'Alder',
        groupBy: 'course',
        includePhotos: false,
        includeStories: false,
        generatedAt: '2026-04-10T00:00:00Z',
        livingPattern: null,
        recipes: [],
      }),
      {
        compileTypstPdf: async () => new TextEncoder().encode('%PDF-1.7-TYPST'),
      }
    );
    expect(customPdf.engine).toBe('typst');
    expect(new TextDecoder().decode(customPdf.bytes)).toBe('%PDF-1.7-TYPST');
  });

  it('anonymizes comment author_name even when commenter is not in livingIds/livingPattern', () => {
    const recipe = makeSyntheticRecipe();
    const comments: RecipeCommentRecord[] = [
      {
        id: 'cmt_member_1',
        recipe_id: recipe.id,
        parent_comment_id: null,
        depth: 0,
        author_id: 'usr_99',
        author_key: 'user:usr_99',
        author_name: 'Jordan UnlinkedMember',
        body_md: 'Use salted butter for best crust.',
        created_at: '2026-04-02T12:00:00Z',
        edited_at: null,
        deleted_at: null,
        deleted_by_role: null,
      },
    ];

    const redacted = redactRecipeForCookbookExport({
      recipe,
      livingIds: new Set(),
      livingPattern: null,
      ancestorRef: null,
      includeStories: true,
      comments,
    });

    expect(redacted.comments).toHaveLength(1);
    expect(redacted.comments[0]?.authorName).toBe('Family Contributor');

    const doc = buildCookbookDocument({
      title: 'Alder Cookbook',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: false,
      includeStories: true,
      generatedAt: '2026-04-10T00:00:00Z',
      livingPattern: null,
      recipes: [redacted],
    });

    for (const out of [
      JSON.stringify(serializeCookbookJson(doc)),
      emitCookbookTypstSource(doc),
      new TextDecoder('latin1').decode(emitCookbookEpubBytes(doc)),
    ]) {
      expect(out).not.toContain('Jordan UnlinkedMember');
      expect(out).toContain('Family Contributor');
    }
  });

  it('escapes Typst comment delimiters, tilde, equals, and image path quotes', () => {
    const recipe = redactRecipeForCookbookExport({
      recipe: makeSyntheticRecipe({
        title: 'Pie // not a comment /* block */ ~1 = 2',
        summary: 'Mix 1/2 cup // carefully',
      }),
      livingIds: new Set(),
      livingPattern: null,
      ancestorRef: null,
      includeStories: false,
      photos: [
        {
          id: 'pho_1',
          filename: 'card"evil\\path.jpg',
          mimeType: 'image/jpeg',
          bytes: new Uint8Array([0xff, 0xd8, 0xff]),
          width: 400,
          height: 300,
          caption: 'Card // caption',
        },
      ],
    });

    const doc = buildCookbookDocument({
      title: 'Alder // Kitchen',
      dedication: 'For /* all */ ~family = love',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: true,
      includeStories: false,
      generatedAt: '2026-04-10T00:00:00Z',
      livingPattern: null,
      recipes: [recipe],
    });

    const typst = emitCookbookTypstSource(doc);
    expect(typst).toContain('Alder \\/\\/ Kitchen');
    expect(typst).toContain('\\/\\* all \\*\\/ \\~family \\= love');
    expect(typst).toContain('Pie \\/\\/ not a comment \\/\\* block \\*\\/ \\~1 \\= 2');
    expect(typst).toContain('#image("card\\"evil/path.jpg", width: 70%)');
  });

  it('enforces readMinRole: viewer on POST /export/cookbook even in public mode', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Public Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const sessionSecret = 'test-session-secret-0123456789';
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret,
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo, readMinRole: 'viewer' })],
      },
    });

    const anonGet = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook?format=json')
    );
    expect(anonGet.status).toBe(401);

    const anonPost = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://archive.example.org',
        },
        body: JSON.stringify({ scope: 'all', format: 'json' }),
      })
    );
    expect(anonPost.status).toBe(401);

    await ports.repository.upsertUser({
      email: 'viewer@alder.example.test',
      display_name: 'Archive Viewer',
      role: 'viewer',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const token = await signSessionToken({
      secret: sessionSecret,
      clock: ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'viewer@alder.example.test',
        display_name: 'Archive Viewer',
        role: 'viewer',
      },
    });
    const authPost = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://archive.example.org',
          cookie: `${getSessionCookieName(true)}=${token}`,
        },
        body: JSON.stringify({ scope: 'all', format: 'json' }),
      })
    );
    expect(authPost.status).toBe(200);
  });

  it('batches photo/comment queries and avoids unused R2 mediaStore.get calls across formats', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    for (const idx of [1, 2]) {
      const recId = `rec_batch_${idx}`;
      await repo.createRecipe({
        id: recId,
        data: {
          title: `Batch Recipe ${idx}`,
          summary: 'Summary',
          story_md: 'Story',
          prep_minutes: 10,
          cook_minutes: 20,
          servings: '4',
          course: 'bread',
          source_era: '1940s',
          provenance_note: 'Card',
          attributed_person_id: null,
          tags: [],
          ingredients: [{ id: `ing_${idx}`, quantity: '1', unit: 'cup', item: 'flour', note: '', group: '' }],
          steps: [{ id: `stp_${idx}`, instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
      for (const pIdx of [1, 2]) {
        const key = `plugins/recipes/photos/${recId}_${pIdx}.jpg`;
        const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
        const photoSha = await sha256Hex(jpgBytes);
        await ports.mediaStore.put({
          key,
          body: jpgBytes.buffer,
          contentType: 'image/jpeg',
          sha256: photoSha,
        });
        await repo.addPhoto({
          id: `pho_${recId}_${pIdx}`,
          recipe_id: recId,
          r2_key: key,
          mime_type: 'image/jpeg',
          size_bytes: jpgBytes.byteLength,
          sha256: photoSha,
          width: 400,
          height: 300,
          orientation: 1,
          caption: `Photo ${pIdx}`,
          card_side: 'front',
          uploaded_by: { id: 'usr_1', name: 'Steward' },
          nowIso: '2026-04-01T12:00:00Z',
        });
      }
      await repo.addComment({
        id: `cmt_${recId}`,
        recipe_id: recId,
        parent_comment_id: null,
        author_id: 'usr_1',
        author_key: 'user:usr_1',
        author_name: 'Steward',
        body_md: 'Good tip.',
        nowIso: '2026-04-02T12:00:00Z',
      });
    }

    const mediaGetSpy = vi.spyOn(ports.mediaStore, 'get');
    const batchPhotosSpy = vi.spyOn(repo, 'listPhotosForRecipes');
    const batchCommentsSpy = vi.spyOn(repo, 'listCommentsForRecipes');
    const singlePhotoSpy = vi.spyOn(repo, 'listPhotosForRecipe');
    const singleCommentSpy = vi.spyOn(repo, 'listCommentsForRecipe');

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });

    // 1. JSON export: batched queries, 0 mediaStore.get calls
    const jsonRes = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=json&include_photos=true&include_stories=true'
      )
    );
    expect(jsonRes.status).toBe(200);
    expect(mediaGetSpy).toHaveBeenCalledTimes(0);
    expect(batchPhotosSpy).toHaveBeenCalledTimes(1);
    expect(batchCommentsSpy).toHaveBeenCalledTimes(1);
    expect(singleCommentSpy).toHaveBeenCalledTimes(0);

    mediaGetSpy.mockClear();
    batchPhotosSpy.mockClear();
    batchCommentsSpy.mockClear();
    singlePhotoSpy.mockClear();

    // 2. Pure-TS PDF export (no compileTypstPdf): 0 mediaStore.get calls and 0 photo queries
    const pdfRes = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=pdf&include_photos=true&include_stories=false'
      )
    );
    expect(pdfRes.status).toBe(200);
    expect(mediaGetSpy).toHaveBeenCalledTimes(0);
    expect(batchPhotosSpy).toHaveBeenCalledTimes(0);
    expect(singlePhotoSpy).toHaveBeenCalledTimes(0);

    mediaGetSpy.mockClear();
    batchPhotosSpy.mockClear();

    // 3. EPUB export: fetches at most 1 primary photo per recipe (2 total, not 4)
    const epubRes = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=epub&include_photos=true&include_stories=false'
      )
    );
    expect(epubRes.status).toBe(200);
    expect(batchPhotosSpy).toHaveBeenCalledTimes(1);
    expect(mediaGetSpy).toHaveBeenCalledTimes(2);
  });
});
