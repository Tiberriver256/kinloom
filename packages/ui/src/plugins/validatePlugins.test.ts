import type { KinloomTutorialChapterInput, PluginDocumentation } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  EntityCreateFormEntry,
  EntityEditFormEntry,
} from '../components/wiki/entityForms/fieldTypes.js';
import type {
  KinloomOnboardingContext,
  KinloomOnboardingStep,
  KinloomOnboardingStepAction,
  KinloomTutorialContext,
  KinloomUiPlugin,
} from './types.js';
import {
  resolveDynamicPluginOnboardingSteps,
  resolveDynamicPluginTutorialChapters,
  validateAndCompileUiPlugins,
} from './validatePlugins.js';

const DUMMY_ROUTE_COMPONENT = () => null;
const DUMMY_EDIT_FORM = (() => null) as unknown as EntityEditFormEntry;
const DUMMY_CREATE_FORM = (() => null) as unknown as EntityCreateFormEntry;
const EMPTY_ZOD_SCHEMA = z.object({});

function validDoc(overrides: Partial<PluginDocumentation> = {}): PluginDocumentation {
  return {
    id: 'guide',
    title: 'Plugin Guide',
    summary: 'How to use this plugin.',
    externalUrl: 'https://archive.example.org/docs',
    sections: [{ id: 'intro', heading: 'Getting Started', markdown: 'Read the docs.' }],
    ...overrides,
  };
}

function validChapter(
  pluginId: string,
  overrides: Partial<KinloomTutorialChapterInput> = {}
): KinloomTutorialChapterInput {
  return {
    id: `${pluginId}:intro`,
    title: 'Introduction',
    summary: 'Walk through the archive workflow.',
    minRole: 'editor',
    roles: ['editor', 'admin'],
    order: 50,
    estimatedSeconds: 120,
    steps: [
      {
        id: 'step-one',
        title: 'Open panel',
        instructions: 'Select the panel from navigation.',
        transcript: 'Select the panel to begin.',
        targetRoute: '/custom-route',
        targetRouteLabel: 'Open custom route',
        highlights: ['Check citations first.'],
        media: {
          posterAlt: 'Archive panel preview',
          posterUrl: '/tutorials/poster.png',
          videoMp4Url: 'https://archive.example.org/video.mp4',
          videoWebmUrl: '/tutorials/video.webm',
          captionsVttUrl: '/tutorials/captions.vtt',
          durationSeconds: 45,
        },
      },
    ],
    ...overrides,
  };
}

function validStep(overrides: Partial<KinloomOnboardingStep> = {}): KinloomOnboardingStep {
  return {
    id: 'ext:welcome',
    title: 'Configure plugin',
    description: 'Review initial plugin preferences.',
    minRole: 'viewer',
    roles: ['viewer', 'editor'],
    order: 100,
    targetRoute: '/ext-home',
    tutorialChapterId: 'ext:intro',
    action: { kind: 'route', label: 'Go to extension', to: '/ext-home' },
    ...overrides,
  };
}

describe('validateAndCompileUiPlugins', () => {
  it('compiles valid plugins, normalizes route paths, and sorts onboarding steps and tutorial chapters deterministically', () => {
    const compiled = validateAndCompileUiPlugins([
      {
        id: 'beta-plugin',
        name: 'Beta Plugin',
        documentation: validDoc(),
        webMcpTools: [
          {
            name: 'list_records',
            description: 'List deceased records',
            privacy: 'deceased_only',
            readOnly: true,
            inputSchema: EMPTY_ZOD_SCHEMA,
            execute: async () => ({}),
          },
        ],
        routes: [
          {
            path: '/beta-home///',
            navLabel: 'Beta',
            navMatchPrefix: '/beta/',
            navOrder: 10,
            component: DUMMY_ROUTE_COMPONENT,
          },
        ],
        mediaRenderers: [{ match: () => false, render: () => null }],
        entityEditForms: { person: DUMMY_EDIT_FORM },
        entityCreateForms: { place: DUMMY_CREATE_FORM },
        onboardingSteps: [
          validStep({
            id: 'beta:step-b',
            order: 20,
            action: { kind: 'tutorial', label: 'Watch', chapterId: 'beta-plugin:intro' },
          }),
          validStep({
            id: 'beta:step-a',
            order: 20,
            action: { kind: 'callback', label: 'Run', onActivate: () => {} },
          }),
        ],
        tutorialChapters: [
          validChapter('beta-plugin', { id: 'beta-plugin:z', order: 10 }),
          validChapter('beta-plugin', { id: 'beta-plugin:a', order: 10 }),
        ],
      },
      {
        id: 'alpha-plugin',
        name: 'Alpha Plugin',
        onboardingSteps: [validStep({ id: 'alpha:step', order: 20 })],
        tutorialChapters: [validChapter('alpha-plugin', { id: 'alpha-plugin:intro', order: 10 })],
      },
    ]);

    expect(compiled.routes[0]?.path).toBe('/beta-home');
    expect(compiled.routes[0]?.navMatchPrefix).toBe('/beta');
    expect(compiled.mediaRenderers).toHaveLength(1);
    expect(compiled.entityEditForms.person).toBe(DUMMY_EDIT_FORM);
    expect(compiled.entityCreateForms.place).toBe(DUMMY_CREATE_FORM);
    expect(compiled.onboardingSteps.map((s) => s.id)).toEqual(['alpha:step', 'beta:step-a', 'beta:step-b']);
    expect(compiled.tutorialChapters.map((c) => c.id)).toEqual([
      'alpha-plugin:intro',
      'beta-plugin:a',
      'beta-plugin:z',
    ]);
  });

  it('rejects empty/duplicate plugin IDs, invalid documentation, invalid WebMCP tools, route collisions, and conflicting form overrides', () => {
    expect(() => validateAndCompileUiPlugins([{ id: '   ', name: 'Blank' }])).toThrow(/non-empty string/);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'dup', name: 'One' },
        { id: 'dup', name: 'Two' },
      ])
    ).toThrow(/Duplicate UI plugin id/);

    // Invalid documentation checks
    expect(() =>
      validateAndCompileUiPlugins([{ id: 'doc1', name: 'D1', documentation: validDoc({ sections: [] }) }])
    ).toThrow(/invalid documentation/);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'doc2', name: 'D2', documentation: validDoc({ externalUrl: 'javascript:alert(1)' }) },
      ])
    ).toThrow(/externalUrl/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'doc3',
          name: 'D3',
          documentation: validDoc({ sections: [{ id: 's1', heading: '', markdown: 'x' }] }),
        },
      ])
    ).toThrow(/each section requires/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'doc4',
          name: 'D4',
          documentation: validDoc({
            sections: [
              { id: 'same', heading: 'One', markdown: 'a' },
              { id: 'same', heading: 'Two', markdown: 'b' },
            ],
          }),
        },
      ])
    ).toThrow(/Duplicate documentation section id/);

    // Invalid WebMCP tool checks
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'mcp1',
          name: 'M1',
          webMcpTools: [
            {
              name: 't1',
              description: '   ',
              privacy: 'deceased_only',
              readOnly: true,
              inputSchema: EMPTY_ZOD_SCHEMA,
              execute: async () => ({}),
            },
          ],
        },
      ])
    ).toThrow(/non-empty description/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'mcp2',
          name: 'M2',
          webMcpTools: [
            {
              name: 't1',
              description: 'ok',
              privacy: 'all' as unknown as 'deceased_only',
              readOnly: true,
              inputSchema: EMPTY_ZOD_SCHEMA,
              execute: async () => ({}),
            },
          ],
        },
      ])
    ).toThrow(/deceased_only/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'mcp3',
          name: 'M3',
          webMcpTools: [
            {
              name: 't1',
              description: 'ok',
              privacy: 'deceased_only',
              readOnly: false as unknown as true,
              inputSchema: EMPTY_ZOD_SCHEMA,
              execute: async () => ({}),
            },
          ],
        },
      ])
    ).toThrow(/readOnly: true/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'mcp4',
          name: 'M4',
          webMcpTools: [
            {
              name: 'dup',
              description: 'one',
              privacy: 'deceased_only',
              readOnly: true,
              inputSchema: EMPTY_ZOD_SCHEMA,
              execute: async () => ({}),
            },
            {
              name: 'dup',
              description: 'two',
              privacy: 'deceased_only',
              readOnly: true,
              inputSchema: EMPTY_ZOD_SCHEMA,
              execute: async () => ({}),
            },
          ],
        },
      ])
    ).toThrow(/Duplicate WebMCP tool/);

    // Route validation: missing leading slash, reserved route (exact & dynamic param), duplicate route, non-finite navOrder
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'r1', name: 'R1', routes: [{ path: 'no-slash', component: DUMMY_ROUTE_COMPONENT }] },
      ])
    ).toThrow(/must start with/);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'r2', name: 'R2', routes: [{ path: '/', component: DUMMY_ROUTE_COMPONENT }] },
      ])
    ).toThrow(/collides with reserved/);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'r3', name: 'R3', routes: [{ path: '/person/:id', component: DUMMY_ROUTE_COMPONENT }] },
      ])
    ).toThrow(/collides with reserved/);
    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'r4a', name: 'R4a', routes: [{ path: '/custom/:a', component: DUMMY_ROUTE_COMPONENT }] },
        { id: 'r4b', name: 'R4b', routes: [{ path: '/custom/:b', component: DUMMY_ROUTE_COMPONENT }] },
      ])
    ).toThrow(/Duplicate UI plugin route/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'r5',
          name: 'R5',
          routes: [{ path: '/custom-order', navOrder: Number.NaN, component: DUMMY_ROUTE_COMPONENT }],
        },
      ])
    ).toThrow(/navOrder must be a finite number/);

    // Conflicting entityEditForms / entityCreateForms
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'ef1',
          name: 'EF1',
          entityEditForms: {
            person: DUMMY_EDIT_FORM,
            event: undefined,
          } as unknown as KinloomUiPlugin['entityEditForms'] & object,
        },
        { id: 'ef2', name: 'EF2', entityEditForms: { person: DUMMY_EDIT_FORM } },
      ])
    ).toThrow(/Conflicting UI plugin entityEditForms/);
    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'cf1',
          name: 'CF1',
          entityCreateForms: {
            place: DUMMY_CREATE_FORM,
            event: undefined,
          } as unknown as KinloomUiPlugin['entityCreateForms'] & object,
        },
        { id: 'cf2', name: 'CF2', entityCreateForms: { place: DUMMY_CREATE_FORM } },
      ])
    ).toThrow(/Conflicting UI plugin entityCreateForms/);
  });

  it('rejects invalid onboarding step fields, unsafe routes, reserved prefixes, duplicate IDs, and malformed actions', () => {
    const checkReject = (step: KinloomOnboardingStep, pattern: RegExp) => {
      expect(() =>
        validateAndCompileUiPlugins([{ id: 'ext', name: 'Ext', onboardingSteps: [step] }])
      ).toThrow(pattern);
    };

    checkReject(validStep({ id: '' }), /invalid id/);
    checkReject(validStep({ title: 'x'.repeat(101) }), /invalid title/);
    checkReject(validStep({ description: '' }), /invalid description/);
    checkReject(validStep({ minRole: 'owner' as unknown as 'admin' }), /invalid minRole/);
    checkReject(validStep({ roles: [] }), /invalid roles/);
    checkReject(validStep({ roles: ['bad' as unknown as 'viewer'] }), /invalid roles\.0/);
    checkReject(validStep({ order: Number.POSITIVE_INFINITY }), /invalid order/);
    checkReject(validStep({ targetRoute: '//evil.example' }), /invalid targetRoute/);
    checkReject(validStep({ targetRoute: '/javascript:alert(1)' }), /invalid targetRoute/);
    checkReject(validStep({ tutorialChapterId: '' }), /invalid tutorialChapterId/);
    checkReject(validStep({ id: 'core:spoof' }), /reserved 'core:' prefix/);
    checkReject(validStep({ action: { kind: 'route', label: '  ', to: '/ok' } }), /action\.label/);
    checkReject(validStep({ action: { kind: 'route', label: 'Go', to: '//evil.example' } }), /action\.to/);
    checkReject(
      validStep({ action: { kind: 'tutorial', label: 'Go', chapterId: ' ' } }),
      /action\.chapterId/
    );
    checkReject(
      validStep({ action: { kind: 'callback', label: 'Go', onActivate: null as unknown as () => void } }),
      /action\.onActivate/
    );
    checkReject(
      validStep({ action: { kind: 'other', label: 'Go' } as unknown as KinloomOnboardingStepAction }),
      /unsupported action kind/
    );

    expect(() =>
      validateAndCompileUiPlugins([
        { id: 'ext1', name: 'E1', onboardingSteps: [validStep({ id: 'shared:step' })] },
        { id: 'ext2', name: 'E2', onboardingSteps: [validStep({ id: 'shared:step' })] },
      ])
    ).toThrow(/Duplicate UI plugin onboarding step id/);
  });

  it('rejects malformed tutorial chapters, steps, media URLs, durations, and namespaces', () => {
    const checkReject = (chapter: unknown, pattern: RegExp) => {
      expect(() =>
        validateAndCompileUiPlugins([
          {
            id: 'ext',
            name: 'Ext',
            tutorialChapters: [chapter as KinloomTutorialChapterInput],
          },
        ])
      ).toThrow(pattern);
    };

    checkReject(null, /Expected object/);
    checkReject({ ...validChapter('ext'), extraField: true }, /Unrecognized key/);
    checkReject({ ...validChapter('ext'), id: 123 }, /invalid id/);
    checkReject({ ...validChapter('ext'), id: 'BAD ID' }, /invalid id/);
    checkReject({ ...validChapter('ext'), title: '' }, /invalid title/);
    checkReject({ ...validChapter('ext'), summary: '' }, /invalid summary/);
    checkReject({ ...validChapter('ext'), minRole: 'boss' }, /invalid minRole/);
    checkReject({ ...validChapter('ext'), roles: [] }, /invalid roles/);
    checkReject({ ...validChapter('ext'), roles: ['boss'] }, /invalid roles\.0/);
    checkReject({ ...validChapter('ext'), order: -1 }, /invalid order/);
    checkReject({ ...validChapter('ext'), estimatedSeconds: 0 }, /invalid estimatedSeconds/);
    checkReject({ ...validChapter('ext'), steps: [] }, /invalid steps/);
    checkReject({ ...validChapter('ext'), steps: [null] }, /steps\.0/);
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], badKey: 1 }] },
      /Unrecognized key/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], id: 42 }] },
      /steps\.0\.id/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], id: 'INVALID!' }] },
      /steps\.0\.id/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], targetRoute: 99 }] },
      /steps\.0\.targetRoute/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], targetRoute: 'http://bad' }] },
      /steps\.0\.targetRoute/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], targetAction: 'unknown-action' }],
      },
      /steps\.0\.targetAction/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], targetAction: 123 }] },
      /steps\.0\.targetAction/
    );
    const compiledWithAction = validateAndCompileUiPlugins([
      {
        id: 'ext',
        name: 'Ext',
        tutorialChapters: [
          {
            id: 'ext:search-action',
            title: 'Search Action Chapter',
            summary: 'Verifies targetAction preservation.',
            steps: [
              {
                id: 'step-search',
                title: 'Search Step',
                instructions: 'Open Global Search.',
                transcript: 'Open Global Search from the tutorial.',
                targetAction: 'open-search',
                targetRouteLabel: 'Open Global Search',
              },
            ],
          },
        ],
      },
    ]);
    expect(compiledWithAction.tutorialChapters[0]?.steps[0]?.targetAction).toBe('open-search');
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], targetRouteLabel: '' }] },
      /steps\.0\.targetRouteLabel/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], highlights: ['a', 'b', 'c', 'd', 'e', 'f'] }],
      },
      /steps\.0\.highlights/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], highlights: [''] }] },
      /steps\.0\.highlights\.0/
    );
    checkReject(
      { ...validChapter('ext'), steps: [{ ...validChapter('ext').steps[0], media: 'nope' }] },
      /steps\.0\.media/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], media: { posterAlt: 'alt', extra: 1 } }],
      },
      /Unrecognized key/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], media: { posterAlt: '' } }],
      },
      /posterAlt/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], media: { posterAlt: 'ok', posterUrl: 123 } }],
      },
      /posterUrl/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [
          {
            ...validChapter('ext').steps[0],
            media: { posterAlt: 'ok', posterUrl: 'http://insecure.example/x.png' },
          },
        ],
      },
      /posterUrl/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [{ ...validChapter('ext').steps[0], media: { posterAlt: 'ok', durationSeconds: 999 } }],
      },
      /durationSeconds/
    );
    checkReject(
      {
        ...validChapter('ext'),
        steps: [validChapter('ext').steps[0], validChapter('ext').steps[0]],
      },
      /must be unique/
    );
    checkReject(validChapter('ext', { id: 'core:spoof' }), /reserved 'core-' or 'core:'/);
    checkReject(validChapter('ext', { id: 'other:intro' }), /must be namespaced/);

    expect(() =>
      validateAndCompileUiPlugins([
        {
          id: 'ext',
          name: 'Ext',
          tutorialChapters: [validChapter('ext'), validChapter('ext')],
        },
      ])
    ).toThrow(/Duplicate UI plugin tutorial chapter id/);
  });

  it('fault-isolates dynamic onboarding steps and tutorial chapters from throwing, non-array, or invalid hooks', () => {
    const onboardingCtx = {} as KinloomOnboardingContext;
    const tutorialCtx = {} as KinloomTutorialContext;

    const plugins: KinloomUiPlugin[] = [
      { id: 'no-hooks', name: 'No Hooks' },
      {
        id: 'throws',
        name: 'Throws',
        getOnboardingSteps: () => {
          throw new Error('boom');
        },
        getTutorialChapters: () => {
          throw new Error('boom');
        },
      },
      {
        id: 'non-array',
        name: 'Non Array',
        getOnboardingSteps: () => null as unknown as KinloomOnboardingStep[],
        getTutorialChapters: () => 'invalid' as unknown as KinloomTutorialChapterInput[],
      },
      {
        id: 'mixed',
        name: 'Mixed',
        getOnboardingSteps: () => [
          null as unknown as KinloomOnboardingStep,
          validStep({ id: 'static-dup' }),
          validStep({ id: 'core:spoof' }),
          validStep({ id: 'mixed:ok', order: 5 }),
        ],
        getTutorialChapters: () => [
          null as unknown as KinloomTutorialChapterInput,
          validChapter('mixed', { id: 'mixed:static-dup' }),
          validChapter('mixed', { id: 'wrong-prefix:bad' }),
          validChapter('mixed', { id: 'mixed:ok', order: 5 }),
        ],
      },
    ];

    const dynSteps = resolveDynamicPluginOnboardingSteps(plugins, new Set(['static-dup']), onboardingCtx);
    expect(dynSteps.map((s) => s.id)).toEqual(['mixed:ok']);

    const dynChapters = resolveDynamicPluginTutorialChapters(
      plugins,
      new Set(['mixed:static-dup']),
      tutorialCtx
    );
    expect(dynChapters.map((c) => c.id)).toEqual(['mixed:ok']);
  });
});
