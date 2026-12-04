import type { ArchiveBundle, Person } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  checkWebMcpRateLimit,
  isDeceasedPublicPersonForWebMcp,
  projectDeceasedPersonForWebMcp,
  resolveActiveSiblingWebMcpTools,
  resolveWebMcpRouteScope,
  searchDeceasedPeopleForWebMcp,
  truncateUntrustedArchivalText,
  WEBMCP_MAX_TEXT_BYTES,
} from '../../lib/webMcpModel.js';
import type { KinloomUiPlugin } from '../types.js';
import { validateAndCompileUiPlugins } from '../validatePlugins.js';
import { createWebMcpPlugin, WEBMCP_UI_PLUGIN_ID } from '../webMcpPlugin.js';

function makePerson(overrides: Partial<Person>): Person {
  return {
    id: 'P-1',
    slug: 'john-stout',
    full_name: 'John Stout',
    is_living: false,
    alt_names: [],
    birth_year: 1820,
    death_year: 1890,
    primary_place_id: null,
    ...overrides,
  } as Person;
}

function makeBundle(people: Person[]): ArchiveBundle {
  return {
    schema_version: 1,
    compiled_at: '2026-12-04T00:00:00Z',
    mode: 'public',
    people,
    places: [],
    events: [],
    sources: [],
    media: [],
    narratives: [],
    kinship: [],
  } as unknown as ArchiveBundle;
}

describe('WebMCP plugin & pure model', () => {
  it('returns an inert disabled plugin by default (zero provider, zero slots)', () => {
    const plugin = createWebMcpPlugin();
    expect(plugin.id).toBe(WEBMCP_UI_PLUGIN_ID);
    expect(plugin.status).toBe('disabled');
    expect(plugin.provider).toBeUndefined();
    expect(plugin.slots).toBeUndefined();
  });

  it('activates provider and slots only when enabled: true', () => {
    const plugin = createWebMcpPlugin({ enabled: true });
    expect(plugin.status).toBe('active');
    expect(plugin.provider).toBeDefined();
    expect(plugin.slots?.appShell).toBeDefined();
    expect(plugin.slots?.footer).toBeDefined();
    expect(plugin.slots?.adminSettings).toBeDefined();
  });

  it('strictly refuses living people and Living placeholders in projections and search', () => {
    const deceased = makePerson({ id: 'P-1', slug: 'john-stout', full_name: 'John Stout', is_living: false });
    const living = makePerson({ id: 'P-2', slug: 'jane-living', full_name: 'Jane Living', is_living: true });
    const redacted = makePerson({ id: 'P-3', slug: 'living-3', full_name: 'Living', is_living: false });
    const bundle = makeBundle([deceased, living, redacted]);

    expect(isDeceasedPublicPersonForWebMcp(deceased)).toBe(true);
    expect(isDeceasedPublicPersonForWebMcp(living)).toBe(false);
    expect(isDeceasedPublicPersonForWebMcp(redacted)).toBe(false);

    expect(projectDeceasedPersonForWebMcp(living, bundle)).toBeNull();
    expect(projectDeceasedPersonForWebMcp(redacted, bundle)).toBeNull();
    expect(projectDeceasedPersonForWebMcp(deceased, bundle)?.slug).toBe('john-stout');

    const matches = searchDeceasedPeopleForWebMcp(bundle, 'e', 10);
    expect(matches.every((m) => m.slug !== 'jane-living' && m.fullName !== 'Living')).toBe(true);
  });

  it('truncates untrusted archival prose cleanly to <= 8 KB with contentTrust metadata', () => {
    const huge = 'Historical biography text. '.repeat(600);
    const out = truncateUntrustedArchivalText(huge);
    expect(out.truncated).toBe(true);
    expect(out.contentTrust).toBe('untrusted_archival_text');
    expect(new TextEncoder().encode(out.text).byteLength).toBeLessThanOrEqual(WEBMCP_MAX_TEXT_BYTES + 4);
  });

  it('enforces sliding-window rate limits cleanly', () => {
    let state = { timestamps: [] as number[] };
    for (let i = 0; i < 30; i += 1) {
      const res = checkWebMcpRateLimit(state, 1_000 + i * 10);
      expect(res.allowed).toBe(true);
      state = { timestamps: [...res.nextState.timestamps] };
    }
    const blocked = checkWebMcpRateLimit(state, 2_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
  });

  it('resolves route scopes and namespaces active sibling plugin webMcpTools', () => {
    expect(resolveWebMcpRouteScope('/person/john-stout')).toEqual({
      scope: 'person_detail',
      slug: 'john-stout',
    });
    expect(resolveWebMcpRouteScope('/tree')).toEqual({ scope: 'tree' });

    const active = resolveActiveSiblingWebMcpTools(
      [
        {
          pluginId: 'kinloom-recipes',
          tool: {
            name: 'search',
            description: 'Search family recipes',
            inputSchema: z.object({ q: z.string() }),
            routePrefix: '/recipes',
            privacy: 'deceased_only',
            readOnly: true,
            execute: async () => [],
          },
        },
      ],
      '/recipes/apple-pie'
    );
    expect(active.map((t) => t.namespacedName)).toEqual(['recipes_search']);

    const inactive = resolveActiveSiblingWebMcpTools(
      active.map((a) => ({ pluginId: a.pluginId, tool: a.contribution })),
      '/tree'
    );
    expect(inactive).toHaveLength(0);
  });

  it('rejects non-deceased or mutating sibling webMcpTools at startup validation', () => {
    const badPlugin: KinloomUiPlugin = {
      id: 'bad-plugin',
      name: 'Bad Plugin',
      webMcpTools: [
        {
          name: 'mutate',
          description: 'Tries to write',
          inputSchema: z.object({}),
          privacy: 'deceased_only',
          readOnly: false,
          execute: async () => ({}),
        },
      ],
    };
    expect(() => validateAndCompileUiPlugins([badPlugin])).toThrow(/readOnly/i);
  });
});
