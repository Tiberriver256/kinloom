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

  it('covers cookbookExporter branches: ancestor grouping, empty/minimal fields, PDF special chars & pagination, EPUB edge cases, and compileTypstPdf hook', async () => {
    const deceasedAncestor = {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
    };

    const richRecipe = redactRecipeForCookbookExport({
      recipe: makeSyntheticRecipe({
        id: 'rec_rich',
        slug: 'rich-loaf',
        title: 'Clara’s Hearth Loaf (1932) — Café \\ Special 🍞',
        summary: 'Summary with\ttabs\nand “quotes” — 350°F…',
        story_md: 'First paragraph.\n\nSecond paragraph with élan.',
        provenance_note: 'Tin box card #1.',
        attributed_person_id: 'per_clara',
        ingredients: [
          { id: 'ing_a', quantity: '', unit: '', item: 'pinch of salt', note: 'sea salt', group: '' },
        ],
        steps: [
          { id: 'stp_a', instruction: 'Mix well', note: 'do not overwork' },
          { id: 'stp_b', instruction: 'Bake until golden', note: '' },
        ],
      }),
      livingIds: new Set<string>(),
      livingPattern: null,
      ancestorRef: deceasedAncestor,
      includeStories: true,
      photos: [
        {
          id: 'pho_nocap',
          filename: 'pho_nocap.png',
          mimeType: 'image/png',
          bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
          width: 300,
          height: 200,
          caption: '',
        },
      ],
      comments: [
        {
          id: 'cmt_1',
          recipe_id: 'rec_rich',
          parent_comment_id: null,
          depth: 0,
          author_id: 'usr_1',
          author_key: 'user:usr_1',
          author_name: 'Member',
          body_md: 'Great with butter.',
          created_at: '2026-04-02T00:00:00Z',
          edited_at: null,
          deleted_at: null,
          deleted_by_role: null,
        },
      ],
    });

    const minimalRecipe = redactRecipeForCookbookExport({
      recipe: makeSyntheticRecipe({
        id: 'rec_min',
        slug: 'min-dish',
        title: 'Second Clara Dish',
        summary: '',
        story_md: '   ',
        provenance_note: 'Handwritten note only.',
        prep_minutes: null,
        cook_minutes: null,
        servings: '',
        source_era: '',
        attributed_person_id: 'per_clara',
        ingredients: [],
        steps: [],
      }),
      livingIds: new Set<string>(),
      livingPattern: null,
      ancestorRef: deceasedAncestor,
      includeStories: true,
    });

    const sharedRecipe = redactRecipeForCookbookExport({
      recipe: makeSyntheticRecipe({
        id: 'rec_shared',
        slug: 'shared-dish',
        title: 'Shared Tradition',
        summary: '',
        story_md: '',
        provenance_note: '',
        course: 'other',
        attributed_person_id: null,
        ingredients: [],
        steps: [],
      }),
      livingIds: new Set<string>(),
      livingPattern: null,
      ancestorRef: null,
      includeStories: false,
    });

    // Ancestor grouping with multiple recipes per ancestor + shared kitchen + fallback title/familyName
    const ancestorDoc = buildCookbookDocument({
      title: '   ',
      dedication: 'To our shared table.',
      familyName: '   ',
      groupBy: 'ancestor',
      includePhotos: true,
      includeStories: true,
      generatedAt: '2026-04-05T00:00:00Z',
      livingPattern: null,
      recipes: [richRecipe, minimalRecipe, sharedRecipe],
    });
    expect(ancestorDoc.title).toBe('    Cookbook');
    expect(ancestorDoc.familyName).toBe('Family Archive');
    expect(ancestorDoc.groups.length).toBe(2);

    const typst = emitCookbookTypstSource(ancestorDoc);
    expect(typst).toContain('From Clara Alder');
    expect(typst).toContain('pho_nocap.png');
    expect(typst).toContain('KITCHEN NOTES');

    // Pure-TS PDF with rich characters, comments, dedication, and custom compileTypstPdf hook
    const purePdf = await renderCookbookPdfBytes(ancestorDoc);
    expect(purePdf.engine).toBe('pure-ts-folio');
    expect(new TextDecoder().decode(purePdf.bytes.slice(0, 8))).toBe('%PDF-1.4');

    const typstPdf = await renderCookbookPdfBytes(ancestorDoc, {
      compileTypstPdf: async (src, assets) => {
        expect(src).toContain('CHAPTER I');
        expect(assets.size).toBeGreaterThanOrEqual(1);
        return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
      },
    });
    expect(typstPdf.engine).toBe('typst');

    // EPUB with ancestor grouping, photo without caption, minimal recipes, and single-recipe cover
    const epubBytes = emitCookbookEpubBytes(ancestorDoc);
    expect(epubBytes[0]).toBe(0x50);
    expect(epubBytes[1]).toBe(0x4b);

    const singleDoc = buildCookbookDocument({
      title: 'Solo Book',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: false,
      includeStories: false,
      generatedAt: '2026-04-05T00:00:00Z',
      livingPattern: null,
      recipes: [sharedRecipe],
    });
    const singleEpub = emitCookbookEpubBytes(singleDoc);
    expect(singleEpub.byteLength).toBeGreaterThan(200);

    // Multi-page pagination in pure-TS PDF (TOC + chapter ensureSpace overflow)
    const manyRecipes = Array.from({ length: 45 }, (_, i) =>
      redactRecipeForCookbookExport({
        recipe: makeSyntheticRecipe({
          id: `rec_page_${i}`,
          slug: `page-recipe-${i}`,
          title: `Long Archival Heirloom Recipe Number ${i + 1}`,
          summary: 'A long summary line that wraps across multiple lines in the 6x9 folio page layout.',
          story_md:
            'Paragraph one with enough words to trigger line wrapping.\n\nParagraph two for pagination.',
          attributed_person_id: 'per_clara',
        }),
        livingIds: new Set<string>(),
        livingPattern: null,
        ancestorRef: deceasedAncestor,
        includeStories: true,
      })
    );
    const pagedDoc = buildCookbookDocument({
      title: 'Paged Folio',
      familyName: 'Alder',
      groupBy: 'course',
      includePhotos: false,
      includeStories: true,
      generatedAt: '2026-04-05T00:00:00Z',
      livingPattern: null,
      recipes: manyRecipes,
    });
    const pagedPdf = await renderCookbookPdfBytes(pagedDoc);
    expect(pagedPdf.bytes.byteLength).toBeGreaterThan(5000);
  });

  it('covers httpRoutes GET query parsing, validation errors, favorites scope, photo edge cases, and compileTypstPdf', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    await repo.createRecipe({
      id: 'rec_q1',
      data: {
        slug: 'autumn-tart',
        title: 'Autumn Tart',
        summary: 'Spiced tart',
        story_md: 'Made every October.',
        prep_minutes: 15,
        cook_minutes: 30,
        servings: '8',
        course: 'dessert',
        source_era: '1940s',
        provenance_note: 'Notebook',
        attributed_person_id: null,
        tags: ['autumn'],
        ingredients: [{ id: 'ing_1', quantity: '2', unit: 'cups', item: 'apples', note: '', group: '' }],
        steps: [{ id: 'stp_1', instruction: 'Bake.', note: '' }],
      },
      actor: { id: 'usr_1', name: 'Steward' },
      nowIso: '2026-04-01T12:00:00Z',
    });

    // Add 3 photos: (1) ineligible webp -> skipped, (2) missing R2 object -> skipped, (3) valid PNG
    await repo.addPhoto({
      id: 'pho_webp',
      recipe_id: 'rec_q1',
      r2_key: 'plugins/recipes/photos/webp.webp',
      mime_type: 'image/webp',
      size_bytes: 100,
      sha256: 'a'.repeat(64),
      width: 200,
      height: 200,
      orientation: 1,
      caption: 'WebP',
      card_side: 'front',
      uploaded_by: { id: 'usr_1', name: 'Steward' },
      nowIso: '2026-04-01T12:00:00Z',
    });
    await repo.addPhoto({
      id: 'pho_missing',
      recipe_id: 'rec_q1',
      r2_key: 'plugins/recipes/photos/does-not-exist.jpg',
      mime_type: 'image/jpeg',
      size_bytes: 100,
      sha256: 'b'.repeat(64),
      width: 200,
      height: 200,
      orientation: 1,
      caption: 'Missing',
      card_side: 'front',
      uploaded_by: { id: 'usr_1', name: 'Steward' },
      nowIso: '2026-04-01T12:01:00Z',
    });
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngSha = await sha256Hex(pngBytes);
    await ports.mediaStore.put({
      key: 'plugins/recipes/photos/valid.png',
      body: pngBytes.buffer,
      contentType: 'image/png',
      sha256: pngSha,
    });
    await repo.addPhoto({
      id: 'pho_png',
      recipe_id: 'rec_q1',
      r2_key: 'plugins/recipes/photos/valid.png',
      mime_type: 'image/png',
      size_bytes: pngBytes.byteLength,
      sha256: pngSha,
      width: 300,
      height: 200,
      orientation: 1,
      caption: 'Valid PNG',
      card_side: 'front',
      uploaded_by: { id: 'usr_1', name: 'Steward' },
      nowIso: '2026-04-01T12:02:00Z',
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [
          createRecipesServerPlugin({
            enabled: true,
            repository: repo,
            compileTypstPdf: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]),
          }),
        ],
      },
    });

    // Invalid course query -> 400
    const badCourse = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook?course=not_a_course')
    );
    expect(badCourse.status).toBe(400);

    // Invalid format query -> 400
    const badFormat = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook?format=docx')
    );
    expect(badFormat.status).toBe(400);

    // GET with all query params + include_photos=no + include_stories=maybe (default fallback)
    const filteredGet = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?scope=filtered&format=json&group_by=ancestor&q=tart&course=dessert&era=1940s&tag=autumn&attributed_person_id=per_none&include_photos=no&include_stories=maybe&title=Autumn+Edition&dedication=For+fall'
      )
    );
    expect(filteredGet.status).toBe(200);
    const filteredJson = (await filteredGet.json()) as { title: string; dedication: string };
    expect(filteredJson.title).toBe('Autumn Edition');
    expect(filteredJson.dedication).toBe('For fall');

    // GET PDF with compileTypstPdf + include_photos=yes exercises skipped webp, missing R2, and valid PNG
    const typstGet = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=pdf&include_photos=yes&include_stories=0'
      )
    );
    expect(typstGet.status).toBe(200);
    expect(typstGet.headers.get('content-type')).toBe('application/pdf');

    // POST favorites scope for anonymous public visitor returns 0 recipes safely
    const anonFav = await server.fetch(
      new Request('https://archive.example.org/api/plugins/recipes/export/cookbook', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scope: 'favorites', format: 'json', group_by: 'course' }),
      })
    );
    expect(anonFav.status).toBe(200);
    expect(anonFav.headers.get('x-kinloom-cookbook-recipe-count')).toBe('0');
  });

  it('fetches cookbook photos with bounded concurrency (<= 6), deterministic order, and missing-key fallback', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    // Empty EPUB export exercises runWithConcurrency empty-input guard with 0 mediaStore.get calls.
    const emptyMediaGetSpy = vi.spyOn(ports.mediaStore, 'get');
    const emptyServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });
    const emptyEpubRes = await emptyServer.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=epub&include_photos=true&include_stories=false'
      )
    );
    expect(emptyEpubRes.status).toBe(200);
    expect(emptyEpubRes.headers.get('x-kinloom-cookbook-recipe-count')).toBe('0');
    expect(emptyMediaGetSpy).toHaveBeenCalledTimes(0);
    emptyMediaGetSpy.mockRestore();

    const recipeCount = 12;
    for (let i = 1; i <= recipeCount; i += 1) {
      const padded = String(i).padStart(2, '0');
      const recId = `rec_conc_${padded}`;
      await repo.createRecipe({
        id: recId,
        data: {
          title: `Concurrent Loaf ${padded}`,
          summary: `Summary ${padded}`,
          story_md: '',
          prep_minutes: 10,
          cook_minutes: 20,
          servings: '4',
          course: 'bread',
          source_era: '1940s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [
            { id: `ing_${padded}`, quantity: '1', unit: 'cup', item: 'flour', note: '', group: '' },
          ],
          steps: [{ id: `stp_${padded}`, instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });

      if (i === 3) {
        // First photo record points to a missing R2 object; worker must fall back to the second photo.
        await repo.addPhoto({
          id: `pho_${recId}_missing`,
          recipe_id: recId,
          r2_key: `plugins/recipes/photos/${recId}_missing.jpg`,
          mime_type: 'image/jpeg',
          size_bytes: 64,
          sha256: 'c'.repeat(64),
          width: 400,
          height: 300,
          orientation: 1,
          caption: 'Missing primary photo',
          card_side: 'front',
          uploaded_by: { id: 'usr_1', name: 'Steward' },
          nowIso: '2026-04-01T12:00:00Z',
        });
      }

      const key = `plugins/recipes/photos/${recId}_ok.jpg`;
      const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, i, 0xff, 0xd9]);
      const photoSha = await sha256Hex(jpgBytes);
      await ports.mediaStore.put({
        key,
        body: jpgBytes.buffer,
        contentType: 'image/jpeg',
        sha256: photoSha,
      });
      await repo.addPhoto({
        id: `pho_${recId}_ok`,
        recipe_id: recId,
        r2_key: key,
        mime_type: 'image/jpeg',
        size_bytes: jpgBytes.byteLength,
        sha256: photoSha,
        width: 400,
        height: 300,
        orientation: 1,
        caption: `Photo ${padded}`,
        card_side: 'front',
        uploaded_by: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:01:00Z',
      });
    }

    // Intercept mediaStore.get with deferred gates that release batches in reverse order.
    const originalGet = ports.mediaStore.get.bind(ports.mediaStore);
    let inFlight = 0;
    let peakInFlight = 0;
    const pendingReleases: Array<() => void> = [];
    const mediaGetSpy = vi.spyOn(ports.mediaStore, 'get').mockImplementation(async (key: string) => {
      inFlight += 1;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
      await new Promise<void>((resolve) => {
        pendingReleases.push(resolve);
      });
      try {
        return await originalGet(key);
      } finally {
        inFlight -= 1;
      }
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });

    let requestSettled = false;
    const epubPromise = server
      .fetch(
        new Request(
          'https://archive.example.org/api/plugins/recipes/export/cookbook?format=epub&include_photos=true&include_stories=false'
        )
      )
      .finally(() => {
        requestSettled = true;
      });

    while (!requestSettled) {
      if (pendingReleases.length > 0) {
        const batch = pendingReleases.splice(0, pendingReleases.length).reverse();
        for (const release of batch) {
          release();
        }
      }
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }

    const epubRes = await epubPromise;
    expect(epubRes.status).toBe(200);
    expect(epubRes.headers.get('content-type')).toBe('application/epub+zip');
    expect(epubRes.headers.get('x-kinloom-cookbook-recipe-count')).toBe(String(recipeCount));
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(6);
    expect(peakInFlight).toBe(6);
    // 12 recipes + 1 missing primary photo for recipe 03 that fell back to its second photo
    expect(mediaGetSpy).toHaveBeenCalledTimes(recipeCount + 1);

    // EPUB ZIP entries are stored uncompressed (STORE); verify deterministic recipe order and fallback photo.
    const epubText = new TextDecoder('latin1').decode(new Uint8Array(await epubRes.arrayBuffer()));
    expect(epubText).toContain('pho_rec_conc_03_ok.jpg');
    expect(epubText).not.toContain('pho_rec_conc_03_missing.jpg');

    let previousOffset = -1;
    for (let i = 1; i <= recipeCount; i += 1) {
      const title = `Concurrent Loaf ${String(i).padStart(2, '0')}`;
      const offset = epubText.indexOf(title);
      expect(offset).toBeGreaterThan(previousOffset);
      previousOffset = offset;
    }
  });

  it('strictly enforces MAX_COOKBOOK_TOTAL_PHOTO_BYTES under concurrent R2 photo fetches', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    // Each photo is 1,500,000 bytes (< MAX_COOKBOOK_PHOTO_BYTES = 1,572,864).
    // 10 photos = 15,000,000 bytes (<= 15 MiB = 15,728,640); 11 photos = 16,500,000 bytes (> 15 MiB).
    const photoSize = 1_500_000;
    expect(photoSize).toBeLessThanOrEqual(MAX_COOKBOOK_PHOTO_BYTES);
    const maxFittingPhotos = Math.floor(MAX_COOKBOOK_TOTAL_PHOTO_BYTES / photoSize);
    expect(maxFittingPhotos).toBe(10);

    const payloadBytes = new Uint8Array(photoSize);
    payloadBytes[0] = 0xff;
    payloadBytes[1] = 0xd8;
    payloadBytes[photoSize - 2] = 0xff;
    payloadBytes[photoSize - 1] = 0xd9;
    const payloadSha = await sha256Hex(payloadBytes);

    const recipeCount = 12;
    for (let i = 1; i <= recipeCount; i += 1) {
      const padded = String(i).padStart(2, '0');
      const recId = `rec_cap_${padded}`;
      await repo.createRecipe({
        id: recId,
        data: {
          title: `Budget Bread ${padded}`,
          summary: '',
          story_md: '',
          prep_minutes: 5,
          cook_minutes: 15,
          servings: '2',
          course: 'bread',
          source_era: '1950s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [
            { id: `ing_cap_${padded}`, quantity: '1', unit: 'cup', item: 'oats', note: '', group: '' },
          ],
          steps: [{ id: `stp_cap_${padded}`, instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
      const key = `plugins/recipes/photos/${recId}.jpg`;
      await ports.mediaStore.put({
        key,
        body: payloadBytes.buffer,
        contentType: 'image/jpeg',
        sha256: payloadSha,
      });
      await repo.addPhoto({
        id: `pho_${recId}`,
        recipe_id: recId,
        r2_key: key,
        mime_type: 'image/jpeg',
        size_bytes: photoSize,
        sha256: payloadSha,
        width: 800,
        height: 600,
        orientation: 1,
        caption: `Budget photo ${padded}`,
        card_side: 'front',
        uploaded_by: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
    }

    const originalGet = ports.mediaStore.get.bind(ports.mediaStore);
    let inFlight = 0;
    let peakInFlight = 0;
    const pendingReleases: Array<() => void> = [];
    const mediaGetSpy = vi.spyOn(ports.mediaStore, 'get').mockImplementation(async (key: string) => {
      inFlight += 1;
      if (inFlight > peakInFlight) {
        peakInFlight = inFlight;
      }
      await new Promise<void>((resolve) => {
        pendingReleases.push(resolve);
      });
      try {
        return await originalGet(key);
      } finally {
        inFlight -= 1;
      }
    });

    let capturedAssets: ReadonlyMap<string, Uint8Array> | null = null;
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [
          createRecipesServerPlugin({
            enabled: true,
            repository: repo,
            compileTypstPdf: async (_source, assets) => {
              capturedAssets = assets;
              return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
            },
          }),
        ],
      },
    });

    let requestSettled = false;
    const pdfPromise = server
      .fetch(
        new Request(
          'https://archive.example.org/api/plugins/recipes/export/cookbook?format=pdf&include_photos=true&include_stories=false'
        )
      )
      .finally(() => {
        requestSettled = true;
      });

    while (!requestSettled) {
      if (pendingReleases.length > 0) {
        const batch = pendingReleases.splice(0, pendingReleases.length).reverse();
        for (const release of batch) {
          release();
        }
      }
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }

    const pdfRes = await pdfPromise;
    expect(pdfRes.status).toBe(200);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(6);
    expect(capturedAssets).not.toBeNull();

    const assetsMap = capturedAssets ?? new Map<string, Uint8Array>();
    let totalEmbeddedBytes = 0;
    for (const assetBytes of assetsMap.values()) {
      totalEmbeddedBytes += assetBytes.byteLength;
    }
    expect(assetsMap.size).toBe(maxFittingPhotos);
    expect(totalEmbeddedBytes).toBe(maxFittingPhotos * photoSize);
    expect(totalEmbeddedBytes).toBeLessThanOrEqual(MAX_COOKBOOK_TOTAL_PHOTO_BYTES);

    // Deterministic collected-order selection: recipes 01..10 win photo slots and 11..12 are skipped
    // even though R2 responses resolved in reverse order, with zero wasted R2 fetches for 11..12.
    expect(mediaGetSpy).toHaveBeenCalledTimes(maxFittingPhotos);
    for (let i = 1; i <= maxFittingPhotos; i += 1) {
      const padded = String(i).padStart(2, '0');
      expect(assetsMap.has(`pho_rec_cap_${padded}.jpg`)).toBe(true);
    }
    for (let i = maxFittingPhotos + 1; i <= recipeCount; i += 1) {
      const padded = String(i).padStart(2, '0');
      expect(assetsMap.has(`pho_rec_cap_${padded}.jpg`)).toBe(false);
    }
  });

  it('refills remaining photo budget deterministically in collected order when an earlier R2 photo is missing', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    const photoSize = 1_500_000;
    const payloadBytes = new Uint8Array(photoSize);
    payloadBytes[0] = 0xff;
    payloadBytes[1] = 0xd8;
    payloadBytes[photoSize - 2] = 0xff;
    payloadBytes[photoSize - 1] = 0xd9;
    const payloadSha = await sha256Hex(payloadBytes);

    const recipeCount = 12;
    for (let i = 1; i <= recipeCount; i += 1) {
      const padded = String(i).padStart(2, '0');
      const recId = `rec_refill_${padded}`;
      await repo.createRecipe({
        id: recId,
        data: {
          title: `Refill Bread ${padded}`,
          summary: '',
          story_md: '',
          prep_minutes: 5,
          cook_minutes: 15,
          servings: '2',
          course: 'bread',
          source_era: '1950s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [
            { id: `ing_refill_${padded}`, quantity: '1', unit: 'cup', item: 'oats', note: '', group: '' },
          ],
          steps: [{ id: `stp_refill_${padded}`, instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
      const key = `plugins/recipes/photos/${recId}.jpg`;
      // Omit recipe 03 from R2 so its budget slot deterministically refills to recipe 11.
      if (i !== 3) {
        await ports.mediaStore.put({
          key,
          body: payloadBytes.buffer,
          contentType: 'image/jpeg',
          sha256: payloadSha,
        });
      }
      await repo.addPhoto({
        id: `pho_${recId}`,
        recipe_id: recId,
        r2_key: key,
        mime_type: 'image/jpeg',
        size_bytes: photoSize,
        sha256: payloadSha,
        width: 800,
        height: 600,
        orientation: 1,
        caption: `Refill photo ${padded}`,
        card_side: 'front',
        uploaded_by: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
    }

    let capturedAssets: ReadonlyMap<string, Uint8Array> | null = null;
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [
          createRecipesServerPlugin({
            enabled: true,
            repository: repo,
            compileTypstPdf: async (_source, assets) => {
              capturedAssets = assets;
              return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
            },
          }),
        ],
      },
    });

    const pdfRes = await server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=pdf&include_photos=true&include_stories=false'
      )
    );
    expect(pdfRes.status).toBe(200);
    const assetsMap = capturedAssets ?? new Map<string, Uint8Array>();
    expect(assetsMap.size).toBe(10);
    expect(assetsMap.has('pho_rec_refill_03.jpg')).toBe(false);
    expect(assetsMap.has('pho_rec_refill_11.jpg')).toBe(true);
    expect(assetsMap.has('pho_rec_refill_12.jpg')).toBe(false);
  });

  it('stops claiming remaining R2 photo fetches when a concurrent worker rejects', async () => {
    const repo = new InMemoryRecipesRepository();
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'SYNTH_TEST',
      },
    });
    const ports = createInMemoryServerPorts(siteConfig);

    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]);
    const photoSha = await sha256Hex(jpgBytes);
    const recipeCount = 12;
    for (let i = 1; i <= recipeCount; i += 1) {
      const padded = String(i).padStart(2, '0');
      const recId = `rec_err_${padded}`;
      await repo.createRecipe({
        id: recId,
        data: {
          title: `Error Loaf ${padded}`,
          summary: '',
          story_md: '',
          prep_minutes: 5,
          cook_minutes: 15,
          servings: '2',
          course: 'bread',
          source_era: '1950s',
          provenance_note: '',
          attributed_person_id: null,
          tags: [],
          ingredients: [
            { id: `ing_err_${padded}`, quantity: '1', unit: 'cup', item: 'flour', note: '', group: '' },
          ],
          steps: [{ id: `stp_err_${padded}`, instruction: 'Bake.', note: '' }],
        },
        actor: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
      const key = `plugins/recipes/photos/${recId}.jpg`;
      await ports.mediaStore.put({
        key,
        body: jpgBytes.buffer,
        contentType: 'image/jpeg',
        sha256: photoSha,
      });
      await repo.addPhoto({
        id: `pho_${recId}`,
        recipe_id: recId,
        r2_key: key,
        mime_type: 'image/jpeg',
        size_bytes: jpgBytes.byteLength,
        sha256: photoSha,
        width: 400,
        height: 300,
        orientation: 1,
        caption: `Error photo ${padded}`,
        card_side: 'front',
        uploaded_by: { id: 'usr_1', name: 'Steward' },
        nowIso: '2026-04-01T12:00:00Z',
      });
    }

    const originalGet = ports.mediaStore.get.bind(ports.mediaStore);
    const pendingGates: Array<{ readonly key: string; readonly release: () => void }> = [];
    const mediaGetSpy = vi.spyOn(ports.mediaStore, 'get').mockImplementation(async (key: string) => {
      await new Promise<void>((resolve) => {
        pendingGates.push({ key, release: resolve });
      });
      if (key.endsWith('rec_err_01.jpg')) {
        throw new Error('Simulated R2 read failure');
      }
      return originalGet(key);
    });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: 'test-session-secret-0123456789',
      ports: {
        ...ports,
        plugins: [createRecipesServerPlugin({ enabled: true, repository: repo })],
      },
    });

    const epubPromise = server.fetch(
      new Request(
        'https://archive.example.org/api/plugins/recipes/export/cookbook?format=epub&include_photos=true&include_stories=false'
      )
    );

    // Wait for the initial wave of 6 workers to all enter mediaStore.get.
    while (pendingGates.length < 6) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }

    // Release the failing worker first, then release the other 5 in-flight workers.
    const failingGate = pendingGates.find((g) => g.key.endsWith('rec_err_01.jpg'));
    expect(failingGate).toBeDefined();
    failingGate?.release();
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    for (const gate of pendingGates) {
      if (gate !== failingGate) {
        gate.release();
      }
    }

    const res = await epubPromise;
    expect(res.status).toBe(500);

    // Allow any stray microtasks/next-tick continuations to settle, then verify no items beyond
    // the initial 6 in-flight workers were ever claimed from R2.
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    expect(mediaGetSpy).toHaveBeenCalledTimes(6);
  });
});
