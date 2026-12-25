import { type ArchiveBundle, compileArchive, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import type { CompiledKinloomTutorialChapter } from '../plugins/validatePlugins.js';
import {
  buildCoreTutorialChapters,
  CORE_TUTORIAL_CHAPTERS,
  resolveCoreTutorialStepForViewport,
} from './coreTutorialChapters.js';
import {
  CORE_TUTORIAL_CHAPTER_META,
  createLightweightTutorialCatalog,
  formatTutorialDuration,
  isChapterVisibleForRole,
  readTutorialQueryParam,
  resolveInitialTutorialChapterId,
  resolveTutorialAssetUrl,
  resolveTutorialCatalog,
  resolveTutorialChapterIdAlias,
  resolveTutorialMediaMode,
  stripTutorialQueryParam,
} from './tutorialModel.js';
import { KINLOOM_VOCABULARY } from './vocabulary.js';

function must<T>(val: T | undefined, label = 'value'): T {
  if (val === undefined) throw new Error(`Expected ${label}`);
  return val;
}

const SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Synthetic Tutorial Model Archive',
    familyName: 'Synthetic Family',
    gedcomSourceName: 'TUTORIAL_MODEL_TEST',
  },
});

const SEEDED_BUNDLE: ArchiveBundle = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [
    {
      id: 'p_abraham',
      slug: 'abraham-lincoln-1809',
      full_name: 'Abraham Lincoln',
      given_name: 'Abraham',
      surname: 'Lincoln',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [],
  kinship: [],
}).bundle;

describe('coreTutorialChapters and tutorialModel pure logic', () => {
  it('defines all 6 core chapters matching #54 IDs and hydrates Person Profile route from loaded bundle', () => {
    expect(CORE_TUTORIAL_CHAPTERS.map((c) => c.id)).toEqual([
      'core-navigation-search',
      'core-person-dossier',
      'core-tree-pedigree',
      'core-map-timeline',
      'core-editing-records',
      'core-admin-settings',
    ]);
    expect(CORE_TUTORIAL_CHAPTERS.every((c) => c.source === 'core')).toBe(true);

    const navChapter = CORE_TUTORIAL_CHAPTERS.find((c) => c.id === 'core-navigation-search');
    const searchStep = navChapter?.steps.find((s) => s.id === 'nav-global-search');
    expect(searchStep?.targetAction).toBe('open-search');
    expect(searchStep?.targetRoute).toBeUndefined();
    expect(searchStep?.targetRouteLabel).toBe('Open Global Search');

    const unhydratedDossier = CORE_TUTORIAL_CHAPTERS.find((c) => c.id === 'core-person-dossier');
    const unhydratedAudioStep = unhydratedDossier?.steps.find(
      (s) => s.id === 'profile-pronunciations-and-audio'
    );
    expect(unhydratedAudioStep?.targetRoute).toBe('/');
    expect(unhydratedAudioStep?.targetRouteLabel).toBe('Open a Person Profile');

    const hydrated = buildCoreTutorialChapters(SEEDED_BUNDLE);
    const dossier = hydrated.find((c) => c.id === 'core-person-dossier');
    expect(dossier?.steps[0]?.targetRoute).toBe('/person/abraham-lincoln-1809');
    expect(dossier?.steps[0]?.targetRouteLabel).toBe('Open Abraham Lincoln');
    const hydratedAudioStep = dossier?.steps.find((s) => s.id === 'profile-pronunciations-and-audio');
    expect(hydratedAudioStep?.targetRoute).toBe('/person/abraham-lincoln-1809');
    expect(hydratedAudioStep?.targetRouteLabel).toBe('Open Abraham Lincoln');

    expect(buildCoreTutorialChapters(null)).toBe(CORE_TUTORIAL_CHAPTERS);
  });

  it('filters chapters by hierarchical minRole and exact roles overrides', () => {
    expect(isChapterVisibleForRole({ minRole: 'viewer' }, 'viewer')).toBe(true);
    expect(isChapterVisibleForRole({ minRole: 'editor' }, 'viewer')).toBe(false);
    expect(isChapterVisibleForRole({ minRole: 'editor' }, 'editor')).toBe(true);
    expect(isChapterVisibleForRole({ minRole: 'editor' }, 'admin')).toBe(true);
    expect(isChapterVisibleForRole({ minRole: 'admin', roles: ['admin'] }, 'editor')).toBe(false);
    expect(isChapterVisibleForRole({ minRole: 'admin', roles: ['admin'] }, 'admin')).toBe(true);
    expect(isChapterVisibleForRole({ minRole: 'viewer', roles: ['viewer'] }, 'admin')).toBe(false);
  });

  it('resolves role-filtered tutorial catalogs, completion counts, aliases, and initial selection', () => {
    const pluginChapter: CompiledKinloomTutorialChapter = {
      id: 'kinloom-recipes:overview',
      title: 'Heirloom Recipes',
      summary: 'Browse family recipes.',
      minRole: 'viewer',
      order: 200,
      source: 'plugin',
      pluginId: 'kinloom-recipes',
      pluginName: 'Family Recipes',
      steps: [
        {
          id: 'browse-recipes',
          title: 'Browse recipes',
          instructions: 'Open the Recipes page.',
          transcript: 'Open Recipes from the top bar.',
          targetRoute: '/recipes',
        },
      ],
    };

    const viewerCatalog = resolveTutorialCatalog({
      role: 'viewer',
      coreChapters: CORE_TUTORIAL_CHAPTERS,
      pluginChapters: [pluginChapter],
      completedChapterIds: ['core-navigation-search'],
    });
    expect(viewerCatalog.coreChapters.map((c) => c.id)).toEqual([
      'core-navigation-search',
      'core-person-dossier',
      'core-tree-pedigree',
      'core-map-timeline',
    ]);
    expect(viewerCatalog.pluginChapters.map((c) => c.id)).toEqual(['kinloom-recipes:overview']);
    expect(viewerCatalog.completedCount).toBe(1);
    expect(viewerCatalog.totalCount).toBe(5);
    expect(viewerCatalog.firstIncompleteChapterId).toBe('core-person-dossier');

    expect(resolveTutorialChapterIdAlias('core-getting-started')).toBe('core-navigation-search');
    expect(resolveTutorialChapterIdAlias('  ')).toBeNull();
    expect(resolveTutorialChapterIdAlias(undefined)).toBeNull();

    expect(resolveInitialTutorialChapterId(viewerCatalog, 'core-getting-started')).toBe(
      'core-navigation-search'
    );
    expect(resolveInitialTutorialChapterId(viewerCatalog, 'core-admin-settings')).toBe('core-person-dossier');
    expect(resolveInitialTutorialChapterId(viewerCatalog)).toBe('core-person-dossier');

    const allDoneCatalog = resolveTutorialCatalog({
      role: 'viewer',
      coreChapters: CORE_TUTORIAL_CHAPTERS,
      pluginChapters: [],
      completedChapterIds: [
        'core-navigation-search',
        'core-person-dossier',
        'core-tree-pedigree',
        'core-map-timeline',
      ],
    });
    expect(allDoneCatalog.firstIncompleteChapterId).toBeNull();
    expect(resolveInitialTutorialChapterId(allDoneCatalog)).toBe('core-navigation-search');

    const emptyCatalog = resolveTutorialCatalog({
      role: 'viewer',
      coreChapters: [],
      pluginChapters: [],
      completedChapterIds: [],
    });
    expect(resolveInitialTutorialChapterId(emptyCatalog)).toBeNull();
  });

  it('keeps CORE_TUTORIAL_CHAPTER_META in sync with CORE_TUTORIAL_CHAPTERS and computes lightweight counts synchronously', () => {
    expect(CORE_TUTORIAL_CHAPTER_META).toEqual(
      CORE_TUTORIAL_CHAPTERS.map((chapter) => ({
        id: chapter.id,
        minRole: chapter.minRole ?? 'viewer',
        ...(chapter.roles ? { roles: chapter.roles } : {}),
      }))
    );

    const lightweightViewer = createLightweightTutorialCatalog({
      role: 'viewer',
      pluginChapters: [{ id: 'kinloom-recipes:overview', minRole: 'viewer' }],
      completedChapterIds: ['core-navigation-search'],
    });
    expect(lightweightViewer.chapters).toEqual([]);
    expect(lightweightViewer.completedCount).toBe(1);
    expect(lightweightViewer.totalCount).toBe(5);
    expect(lightweightViewer.firstIncompleteChapterId).toBe('core-person-dossier');

    const lightweightAdmin = createLightweightTutorialCatalog({
      role: 'admin',
      pluginChapters: [],
      completedChapterIds: CORE_TUTORIAL_CHAPTER_META.map((c) => c.id),
    });
    expect(lightweightAdmin.completedCount).toBe(6);
    expect(lightweightAdmin.totalCount).toBe(6);
    expect(lightweightAdmin.firstIncompleteChapterId).toBeNull();
  });

  it('resolves tutorial asset URLs and graceful zero-CDN media fallback modes', () => {
    expect(resolveTutorialAssetUrl(undefined, undefined, '/')).toBeUndefined();
    expect(resolveTutorialAssetUrl('   ', undefined, '/')).toBeUndefined();
    expect(resolveTutorialAssetUrl('//evil.example/a.mp4', undefined, '/')).toBeUndefined();
    expect(resolveTutorialAssetUrl('https://archive.example.test/t/v.mp4', '/media', '/')).toBe(
      'https://archive.example.test/t/v.mp4'
    );
    expect(resolveTutorialAssetUrl('/tutorials/a.mp4', undefined, '/')).toBe('/tutorials/a.mp4');
    expect(resolveTutorialAssetUrl('/tutorials/a.mp4', '/media', '/')).toBe('/media/tutorials/a.mp4');
    expect(resolveTutorialAssetUrl('/media/tutorials/a.mp4', '/media', '/')).toBe('/media/tutorials/a.mp4');

    const baseStep = must(CORE_TUTORIAL_CHAPTERS[2]?.steps[0], 'baseStep');
    expect(
      resolveTutorialMediaMode({
        step: baseStep,
        reducedMotion: false,
        videoFailed: false,
        baseUrl: '/',
      })
    ).toEqual({ kind: 'card-only' });

    const stepWithMedia = {
      ...baseStep,
      media: {
        videoMp4Url: '/tutorials/tree.mp4',
        videoWebmUrl: '/tutorials/tree.webm',
        posterUrl: '/tutorials/tree.png',
        posterAlt: 'Family Tree preview',
        captionsVttUrl: '/tutorials/tree.vtt',
        durationSeconds: 30,
      },
    };

    expect(
      resolveTutorialMediaMode({
        step: stepWithMedia,
        reducedMotion: false,
        videoFailed: false,
        mediaBaseUrl: '/assets',
        baseUrl: '/',
      })
    ).toEqual({
      kind: 'video',
      mp4Url: '/assets/tutorials/tree.mp4',
      webmUrl: '/assets/tutorials/tree.webm',
      posterUrl: '/assets/tutorials/tree.png',
      posterAlt: 'Family Tree preview',
      captionsVttUrl: '/assets/tutorials/tree.vtt',
      durationSeconds: 30,
    });

    expect(
      resolveTutorialMediaMode({
        step: stepWithMedia,
        reducedMotion: true,
        videoFailed: false,
        baseUrl: '/',
      })
    ).toEqual({
      kind: 'static-slide',
      posterUrl: '/tutorials/tree.png',
      posterAlt: 'Family Tree preview',
      reason: 'reduced-motion',
    });

    expect(
      resolveTutorialMediaMode({
        step: stepWithMedia,
        reducedMotion: false,
        videoFailed: true,
        baseUrl: '/',
      })
    ).toEqual({
      kind: 'static-slide',
      posterUrl: '/tutorials/tree.png',
      posterAlt: 'Family Tree preview',
      reason: 'video-error',
    });

    expect(
      resolveTutorialMediaMode({
        step: {
          ...baseStep,
          media: { posterUrl: '/tutorials/only-poster.png', posterAlt: 'Static poster' },
        },
        reducedMotion: false,
        videoFailed: false,
        baseUrl: '/',
      })
    ).toEqual({
      kind: 'static-slide',
      posterUrl: '/tutorials/only-poster.png',
      posterAlt: 'Static poster',
      reason: 'no-video',
    });

    expect(
      resolveTutorialMediaMode({
        step: {
          ...baseStep,
          media: { videoMp4Url: '/tutorials/no-poster.mp4', posterAlt: 'No poster fallback' },
        },
        reducedMotion: false,
        videoFailed: true,
        baseUrl: '/',
      })
    ).toEqual({ kind: 'card-only' });
  });

  it('formats durations and reads/strips tutorial query params without disturbing other params', () => {
    expect(formatTutorialDuration(undefined)).toBeNull();
    expect(formatTutorialDuration(0)).toBeNull();
    expect(formatTutorialDuration(45)).toBe('45s');
    expect(formatTutorialDuration(60)).toBe('1m');
    expect(formatTutorialDuration(85)).toBe('1m 25s');

    expect(readTutorialQueryParam('')).toBeNull();
    expect(readTutorialQueryParam('?tab=citations')).toBeNull();
    expect(readTutorialQueryParam('?tutorial=core-tree-pedigree')).toBe('core-tree-pedigree');
    expect(readTutorialQueryParam('?tutorial=core-getting-started&view=az')).toBe('core-navigation-search');

    expect(stripTutorialQueryParam('')).toBe('');
    expect(stripTutorialQueryParam('?view=az')).toBe('?view=az');
    expect(stripTutorialQueryParam('?tutorial=core-tree-pedigree')).toBe('');
    expect(stripTutorialQueryParam('?view=az&tutorial=core-tree-pedigree&branch=lincoln')).toBe(
      '?view=az&branch=lincoln'
    );
  });

  it('adapts Chapter 1 navigation and search steps by viewport and coarse pointer', () => {
    const navChapter = must(
      CORE_TUTORIAL_CHAPTERS.find((c) => c.id === 'core-navigation-search'),
      'core-navigation-search'
    );
    const navStep = must(
      navChapter.steps.find((s) => s.id === 'nav-top-bar-axes'),
      'nav-top-bar-axes'
    );
    const searchStep = must(
      navChapter.steps.find((s) => s.id === 'nav-global-search'),
      'nav-global-search'
    );

    // Desktop (>= 1280px)
    const desktopNav = resolveCoreTutorialStepForViewport(navChapter.id, navStep, {
      viewport: 'desktop',
      isCoarsePointer: false,
    });
    expect(desktopNav.instructions).toContain('People, Places, Evidence, Time, Tree, Map, and Kinship');
    const desktopSearch = resolveCoreTutorialStepForViewport(navChapter.id, searchStep, {
      viewport: 'desktop',
      isCoarsePointer: false,
    });
    expect(desktopSearch.instructions).toContain('Search button');
    expect(desktopSearch.instructions).toContain('/ or Cmd/Ctrl+K');

    // Compact desktop (1024px-1279px)
    const compactNav = resolveCoreTutorialStepForViewport(navChapter.id, navStep, {
      viewport: 'compact-desktop',
      isCoarsePointer: false,
    });
    expect(compactNav.instructions).toContain('People, Places, Evidence, Time, Tree, and Map');
    expect(compactNav.instructions).toContain('More');
    expect(compactNav.instructions).toContain('Kinship');

    // Mobile (<= 1023px)
    const mobileNav = resolveCoreTutorialStepForViewport(navChapter.id, navStep, {
      viewport: 'mobile',
      isCoarsePointer: false,
    });
    expect(mobileNav.instructions).toContain('People, Places, Time, Tree, and Map');
    expect(mobileNav.instructions).toContain('Archive menu');
    expect(mobileNav.instructions).toContain('Evidence & Sources');
    expect(mobileNav.instructions).toContain('Kinship Finder');

    const mobileSearch = resolveCoreTutorialStepForViewport(navChapter.id, searchStep, {
      viewport: 'mobile',
      isCoarsePointer: false,
    });
    expect(mobileSearch.instructions).toContain('Tap the Search button');
    expect(mobileSearch.instructions).not.toContain('Cmd/Ctrl+K');
    expect(mobileSearch.instructions).not.toContain(' / ');
    expect(mobileSearch.highlights?.join(' ')).toContain('Tap Close');
    expect(mobileSearch.highlights?.join(' ')).not.toContain('Escape');

    // Coarse pointer on desktop width still uses tap instructions without keyboard shortcuts
    const coarseSearch = resolveCoreTutorialStepForViewport(navChapter.id, searchStep, {
      viewport: 'desktop',
      isCoarsePointer: true,
    });
    expect(coarseSearch.instructions).toContain('Tap the Search button');
    expect(coarseSearch.instructions).not.toContain('Cmd/Ctrl+K');

    // Non-Chapter-1 steps are returned unchanged
    const treeChapter = must(
      CORE_TUTORIAL_CHAPTERS.find((c) => c.id === 'core-tree-pedigree'),
      'core-tree-pedigree'
    );
    const treeStep = must(treeChapter.steps[0], 'treeStep');
    expect(
      resolveCoreTutorialStepForViewport(treeChapter.id, treeStep, {
        viewport: 'mobile',
        isCoarsePointer: true,
      })
    ).toBe(treeStep);
  });

  it('keeps Chapter 3 aligned with live KINLOOM_VOCABULARY.tree labels and excludes removed controls', () => {
    const treeChapter = must(
      CORE_TUTORIAL_CHAPTERS.find((c) => c.id === 'core-tree-pedigree'),
      'core-tree-pedigree'
    );
    const allTreeText = [
      treeChapter.summary,
      ...treeChapter.steps.flatMap((step) => [
        step.title,
        step.instructions,
        step.transcript,
        ...(step.highlights ?? []),
      ]),
    ].join('\n');

    expect(allTreeText).toContain(KINLOOM_VOCABULARY.tree.treeViewShort);
    expect(allTreeText).toContain(KINLOOM_VOCABULARY.tree.fanViewShort);
    expect(allTreeText).toContain('Options');
    expect(allTreeText).toContain('Find person');
    expect(allTreeText).toContain('Share');
    expect(allTreeText).toContain('Wall Print');
    expect(allTreeText).toContain('Focus Drawer');

    expect(allTreeText).not.toMatch(/\bChart\b/);
    expect(allTreeText).not.toMatch(/\bList\b/);
    expect(allTreeText).not.toContain('Direct Line');
  });
});

describe('resolveTutorialMediaMode image fallback (#126)', () => {
  it('falls back to card-only when poster image fails to load under video-error, reduced-motion, or poster-only modes', () => {
    const baseStep = must(CORE_TUTORIAL_CHAPTERS[2]?.steps[0], 'baseStep');
    const stepWithMedia = {
      ...baseStep,
      media: {
        videoMp4Url: '/tutorials/tree.mp4',
        posterUrl: '/tutorials/tree.png',
        posterAlt: 'Family Tree preview',
      },
    };

    expect(
      resolveTutorialMediaMode({
        step: stepWithMedia,
        reducedMotion: false,
        videoFailed: true,
        imageFailed: true,
        baseUrl: '/',
      })
    ).toEqual({ kind: 'card-only' });

    expect(
      resolveTutorialMediaMode({
        step: stepWithMedia,
        reducedMotion: true,
        videoFailed: false,
        imageFailed: true,
        baseUrl: '/',
      })
    ).toEqual({ kind: 'card-only' });

    expect(
      resolveTutorialMediaMode({
        step: {
          ...baseStep,
          media: { posterUrl: '/tutorials/only-poster.png', posterAlt: 'Static poster' },
        },
        reducedMotion: false,
        videoFailed: false,
        imageFailed: true,
        baseUrl: '/',
      })
    ).toEqual({ kind: 'card-only' });
  });
});
