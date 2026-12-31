/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { WebMcpHostAdapter, WebMcpRegisteredToolDefinition } from '../../browser/webMcpAdapter.js';
import { type ArchiveCapabilities, ArchiveDataProvider } from '../../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../../context/ArchiveUiContext.js';
import { resolveWebMcpRouteScope } from '../../lib/webMcpModel.js';
import { KinloomPluginProvider, PluginSlot } from '../PluginContext.js';
import type { KinloomUiPlugin } from '../types.js';
import { createWebMcpPlugin } from '../webMcpPlugin.js';
import { WebMcpAdminPanel } from './WebMcpAdminPanel.js';
import { bindWebMcpProvider } from './WebMcpContext.js';
import { WebMcpShellBridge } from './WebMcpShellBridge.js';
import { WebMcpStatusPill } from './WebMcpStatusPill.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Behavioral WebMCP Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'WEBMCP_BEHAVIOR',
  },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [
    {
      id: 'p_alice',
      slug: 'alice-alder',
      full_name: 'Alice Alder',
      given_name: 'Alice',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1850-01-10',
      death_edtf: '1920-05-12',
      portrait_url: null,
    },
    {
      id: 'p_bob',
      slug: 'bob-alder',
      full_name: 'Bob Alder',
      given_name: 'Bob',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'pivot_ancestor',
      birth_edtf: '1875-03-04',
      death_edtf: '1945-07-08',
      portrait_url: null,
    },
    {
      id: 'p_living_bridge',
      slug: 'carol-living',
      full_name: 'Carol Living',
      given_name: 'Carol',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1985-06-15',
      death_edtf: '',
      portrait_url: null,
    },
    {
      id: 'p_dan',
      slug: 'dan-alder',
      full_name: 'Dan Alder',
      given_name: 'Dan',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'descendant',
      birth_edtf: '1960-09-20',
      death_edtf: '2018-11-01',
      portrait_url: null,
    },
    {
      id: 'p_redacted',
      slug: 'living-placeholder',
      full_name: 'Living',
      given_name: 'Living',
      surname: '',
      alt_names: [],
      sex: 'U',
      is_living: false,
      lineage_group: 'descendant',
      birth_edtf: '',
      death_edtf: '',
      portrait_url: null,
    },
  ],
  places: [
    {
      id: 'pl_hudsonville',
      slug: 'hudsonville-michigan',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.87,
      lng: -85.86,
    },
  ],
  events: [
    {
      id: 'ev_alice_birth',
      title: 'Birth of Alice Alder',
      summary: 'Born in Hudsonville.',
      event_kind: 'point_event',
      scope: 'personal',
      edtf_date: '1850-01-10',
      place_id: 'pl_hudsonville',
      participants: [{ person_id: 'p_alice', role: 'principal' }],
      sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
    },
    {
      id: 'ev_carol_birth',
      title: 'Birth of Carol Living',
      summary: 'Born in Hudsonville.',
      event_kind: 'point_event',
      scope: 'personal',
      edtf_date: '1985-06-15',
      place_id: 'pl_hudsonville',
      participants: [{ person_id: 'p_living_bridge', role: 'principal' }],
      sources: [{ source_id: 'src_private_note', confidence: 'high' }],
    },
  ],
  sources: [
    {
      id: 'src_census_1880',
      source_type: 'census',
      citation: '1880 United States Federal Census, Ottawa County, Michigan.',
    },
    {
      id: 'src_private_note',
      source_type: 'note',
      citation: 'Private living record note.',
    },
  ],
  kinship: [
    // Direct deceased-to-deceased edge: Alice -> Bob
    { from: 'p_alice', to: 'p_bob', relation: 'parent' },
    // Living-bridge path ONLY: Bob -> Carol (living) -> Dan (deceased)
    { from: 'p_bob', to: 'p_living_bridge', relation: 'parent' },
    { from: 'p_living_bridge', to: 'p_dan', relation: 'parent' },
  ],
});

interface RecordedTool {
  readonly def: WebMcpRegisteredToolDefinition;
  readonly signal: AbortSignal;
}

function createFakeAdapter(supported: boolean): {
  adapter: WebMcpHostAdapter;
  registrations: RecordedTool[];
  activeTools: () => RecordedTool[];
  findTool: (name: string) => RecordedTool | undefined;
} {
  const registrations: RecordedTool[] = [];
  const adapter: WebMcpHostAdapter = {
    isSecureContext: () => true,
    isSupported: () => supported,
    registerTool: (def, signal) => {
      if (!supported) return false;
      registrations.push({ def, signal });
      return true;
    },
    waitForToolsUntil: () => {},
  };
  const activeTools = () => registrations.filter((r) => !r.signal.aborted);
  return {
    adapter,
    registrations,
    activeTools,
    findTool: (name) => activeTools().find((r) => r.def.name === name),
  };
}

async function execTool<T = unknown>(
  tool: RecordedTool | undefined,
  input: unknown,
  ctx?: { readonly signal?: AbortSignal }
): Promise<T> {
  expect(tool).toBeDefined();
  let result: unknown;
  await act(async () => {
    result = await tool?.def.execute(input, ctx);
  });
  return result as T;
}

let mountNode: HTMLDivElement | null = null;
let mountedRoot: Root | null = null;

async function unmountCurrent(): Promise<void> {
  if (mountedRoot) {
    const rootToUnmount = mountedRoot;
    mountedRoot = null;
    await act(async () => {
      rootToUnmount.unmount();
    });
  }
  if (mountNode) {
    mountNode.remove();
    mountNode = null;
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderHarness(options: {
  readonly supported: boolean;
  readonly initialRoute?: string;
  readonly capabilities?: Partial<ArchiveCapabilities>;
  readonly plugins?: readonly KinloomUiPlugin[];
  readonly includeAdmin?: boolean;
  readonly includePill?: boolean;
}) {
  await unmountCurrent();
  const fake = createFakeAdapter(options.supported);
  const Provider = bindWebMcpProvider({ adapter: fake.adapter });

  const container = document.createElement('div');
  document.body.appendChild(container);
  mountNode = container;
  const root = createRoot(container);
  mountedRoot = root;

  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[options.initialRoute ?? '/']}>
        <ArchiveDataProvider
          siteConfig={SITE_CONFIG}
          initialBundle={TEST_BUNDLE}
          initialReadings={{
            version: 1,
            documents: {
              src_census_1880: {
                source_id: 'src_census_1880',
                title: '1880 Census',
                author: 'US Census Bureau',
                provenance: 'NARA',
                pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Alice Alder household.' }],
              },
            },
            event_page_map: {},
          }}
          capabilities={{
            canEdit: false,
            canUploadMedia: false,
            hasRevisionHistory: false,
            hasTalk: false,
            canManageSite: true,
            canReadArchive: true,
            hasMcp: true,
            ...options.capabilities,
          }}
        >
          <ArchiveUiProvider>
            <KinloomPluginProvider plugins={options.plugins ?? []}>
              <Provider>
                <WebMcpShellBridge />
                {options.includePill && <WebMcpStatusPill />}
                {options.includeAdmin && <WebMcpAdminPanel />}
              </Provider>
            </KinloomPluginProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
  });
  await flushMicrotasks();

  return { container, fake, root };
}

afterEach(async () => {
  await unmountCurrent();
  vi.restoreAllMocks();
});

describe('WebMcpAdminPanel & WebMcpStatusPill behavior', () => {
  it('renders Browser Not Supported state in WebMcpAdminPanel when WebMCP is unsupported', async () => {
    const { container } = await renderHarness({
      supported: false,
      includeAdmin: true,
      capabilities: { hasMcp: true },
    });

    expect(container.textContent).toContain('Browser Not Supported');
    expect(container.textContent).not.toContain('Pause in This Tab');
    expect(container.querySelector('a[href="/ai-assistants"]')).not.toBeNull();
  });

  it('renders Active and Paused states in WebMcpAdminPanel and toggles tool registration', async () => {
    const { container, fake } = await renderHarness({
      supported: true,
      includeAdmin: true,
    });

    expect(container.textContent).toContain('Active (5 tools)');
    expect(container.textContent).toContain('Registered tools: kinloom_get_archive_overview');

    const pauseBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Pause in This Tab')
    );
    expect(pauseBtn).toBeDefined();

    await act(async () => {
      pauseBtn?.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Paused in This Tab');
    expect(fake.activeTools()).toHaveLength(0);

    const resumeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Resume in This Tab')
    );
    await act(async () => {
      resumeBtn?.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Active (5 tools)');
    expect(fake.activeTools()).toHaveLength(5);
  });

  it('supports Escape and outside-click dismissal with focus return and dedicated live region in WebMcpStatusPill', async () => {
    const { container } = await renderHarness({
      supported: true,
      includePill: true,
    });

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-expanded]');
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-live')).toBeNull();

    const liveStatus = container.querySelector<HTMLElement>('[role="status"][aria-live="polite"]');
    expect(liveStatus).not.toBeNull();
    expect(liveStatus?.textContent).toContain('Agent Tools Ready (5)');

    await act(async () => {
      trigger?.click();
    });
    const controlsId = trigger?.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    const popover = container.querySelector<HTMLElement>(`#${CSS.escape(controlsId ?? '')}`);
    expect(popover).not.toBeNull();

    // Escape closes popover and returns focus to trigger button
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="region"][aria-label="Browser AI assistant tools"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Re-open and dismiss via outside click
    await act(async () => {
      trigger?.click();
    });
    expect(
      container.querySelector('[role="region"][aria-label="Browser AI assistant tools"]')
    ).not.toBeNull();

    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(container.querySelector('[role="region"][aria-label="Browser AI assistant tools"]')).toBeNull();
  });
});

describe('WebMCP all 11 tool handlers, privacy walls, route scoping, abort & rate limiting', () => {
  it('covers global tools: overview, search_people, get_person, search_places, navigate (with living-person and bad-encoding refusals)', async () => {
    const { fake } = await renderHarness({ supported: true, initialRoute: '/' });

    expect(fake.activeTools().map((t) => t.def.name)).toEqual([
      'kinloom_get_archive_overview',
      'kinloom_search_people',
      'kinloom_get_person',
      'kinloom_search_places',
      'kinloom_navigate',
    ]);

    // 1. kinloom_get_archive_overview (excludes Carol Living & Living placeholder -> 3 deceased: Alice, Bob, Dan)
    const overview = await execTool(fake.findTool('kinloom_get_archive_overview'), {});
    expect(overview).toEqual({
      ok: true,
      data: {
        siteTitle: 'Behavioral WebMCP Archive',
        currentRoute: '/',
        deceasedPeopleCount: 3,
        placesCount: 1,
        sourcesCount: 2,
      },
    });

    // 2. kinloom_search_people
    const searchRes = await execTool<{ ok: boolean; data?: { slug: string }[] }>(
      fake.findTool('kinloom_search_people'),
      { query: 'Alder' }
    );
    expect(searchRes.ok).toBe(true);
    expect(searchRes.data?.map((p) => p.slug).sort()).toEqual(['alice-alder', 'bob-alder', 'dan-alder']);
    expect(await execTool(fake.findTool('kinloom_search_people'), { query: 'Carol' })).toEqual({
      ok: true,
      data: [],
    });
    expect(await execTool(fake.findTool('kinloom_search_people'), { query: '' })).toMatchObject({
      ok: false,
      error: 'INVALID_INPUT',
    });

    // 3. kinloom_get_person
    const aliceRes = await execTool<{
      ok: boolean;
      data?: { slug: string; deceasedRelatives: { slug: string }[] };
    }>(fake.findTool('kinloom_get_person'), { slug: 'alice-alder' });
    expect(aliceRes.ok).toBe(true);
    expect(aliceRes.data?.slug).toBe('alice-alder');
    expect(aliceRes.data?.deceasedRelatives.map((r) => r.slug)).toEqual(['bob-alder']);

    expect(await execTool(fake.findTool('kinloom_get_person'), { slug: 'carol-living' })).toMatchObject({
      ok: false,
      error: 'NOT_FOUND_OR_REDACTED',
    });
    expect(await execTool(fake.findTool('kinloom_get_person'), { slug: 'living-placeholder' })).toMatchObject(
      {
        ok: false,
        error: 'NOT_FOUND_OR_REDACTED',
      }
    );

    // 4. kinloom_search_places
    expect(await execTool(fake.findTool('kinloom_search_places'), { query: 'Hudsonville' })).toEqual({
      ok: true,
      data: [{ slug: 'hudsonville-michigan', name: 'Hudsonville', placeType: 'town' }],
    });

    // 5. kinloom_navigate
    expect(await execTool(fake.findTool('kinloom_navigate'), { route: '/places' })).toEqual({
      ok: true,
      data: { navigatedTo: '/places' },
    });
    expect(await execTool(fake.findTool('kinloom_navigate'), { route: '/person/alice-alder' })).toEqual({
      ok: true,
      data: { navigatedTo: '/person/alice-alder' },
    });
    expect(
      await execTool(fake.findTool('kinloom_navigate'), { route: '/person/carol-living' })
    ).toMatchObject({
      ok: false,
      error: 'NOT_FOUND_OR_REDACTED',
    });
    expect(
      await execTool(fake.findTool('kinloom_navigate'), { route: '/place/hudsonville-michigan' })
    ).toEqual({
      ok: true,
      data: { navigatedTo: '/place/hudsonville-michigan' },
    });
    expect(await execTool(fake.findTool('kinloom_navigate'), { route: '/person/%E0%A4%A' })).toMatchObject({
      ok: false,
      error: 'INVALID_INPUT',
    });
    expect(await execTool(fake.findTool('kinloom_navigate'), { route: '/place/%E0%A4%A' })).toMatchObject({
      ok: false,
      error: 'INVALID_INPUT',
    });
    expect(await execTool(fake.findTool('kinloom_navigate'), { route: '/admin' })).toMatchObject({
      ok: false,
      error: 'INVALID_INPUT',
    });
  });

  it('covers route-scoped person sources (deceased vs living) and place people tools', async () => {
    // 6. kinloom_get_current_person_sources on deceased person
    const personHarness = await renderHarness({
      supported: true,
      initialRoute: '/person/alice-alder',
    });
    const personSourcesTool = personHarness.fake.findTool('kinloom_get_current_person_sources');
    expect(personSourcesTool).toBeDefined();
    expect(personHarness.fake.findTool('kinloom_get_current_place_people')).toBeUndefined();

    const sourcesRes = await execTool<{
      ok: boolean;
      data?: { personSlug: string; sources: { id: string; readable: boolean }[] };
    }>(personSourcesTool, {});
    expect(sourcesRes.ok).toBe(true);
    expect(sourcesRes.data?.personSlug).toBe('alice-alder');
    expect(sourcesRes.data?.sources).toHaveLength(1);
    expect(sourcesRes.data?.sources[0]?.id).toBe('src_census_1880');
    expect(sourcesRes.data?.sources[0]?.readable).toBe(true);

    // Refuses living person on /person/carol-living
    const livingPersonHarness = await renderHarness({
      supported: true,
      initialRoute: '/person/carol-living',
    });
    expect(
      await execTool(livingPersonHarness.fake.findTool('kinloom_get_current_person_sources'), {})
    ).toMatchObject({ ok: false, error: 'NOT_FOUND_OR_REDACTED' });

    // 7. kinloom_get_current_place_people (lists Alice, excludes Carol Living)
    const placeHarness = await renderHarness({
      supported: true,
      initialRoute: '/place/hudsonville-michigan',
    });
    const placePeopleRes = await execTool(placeHarness.fake.findTool('kinloom_get_current_place_people'), {});
    expect(placePeopleRes).toEqual({
      ok: true,
      data: {
        placeSlug: 'hudsonville-michigan',
        people: [{ slug: 'alice-alder', fullName: 'Alice Alder' }],
      },
    });
  });

  it('covers tree focus, timeline filter, kinship (including living-bridge refusal), and source reader tools', async () => {
    // 8. kinloom_focus_tree_person
    const treeHarness = await renderHarness({ supported: true, initialRoute: '/tree' });
    expect(
      await execTool(treeHarness.fake.findTool('kinloom_focus_tree_person'), { slug: 'alice-alder' })
    ).toEqual({
      ok: true,
      data: { focusedSlug: 'alice-alder' },
    });
    expect(
      await execTool(treeHarness.fake.findTool('kinloom_focus_tree_person'), { slug: 'carol-living' })
    ).toMatchObject({
      ok: false,
      error: 'NOT_FOUND_OR_REDACTED',
    });

    // 9. kinloom_filter_timeline_year
    const timeHarness = await renderHarness({ supported: true, initialRoute: '/time' });
    expect(await execTool(timeHarness.fake.findTool('kinloom_filter_timeline_year'), { year: 1880 })).toEqual(
      {
        ok: true,
        data: { activeYear: 1880 },
      }
    );
    expect(
      await execTool(timeHarness.fake.findTool('kinloom_filter_timeline_year'), { year: 500 })
    ).toMatchObject({
      ok: false,
      error: 'INVALID_INPUT',
    });

    // 10. kinloom_compute_kinship (direct deceased path succeeds; living-bridge path is refused!)
    const kinshipHarness = await renderHarness({ supported: true, initialRoute: '/kinship' });
    const directPath = await execTool<{ ok: boolean; data?: { path: { slug: string }[] } }>(
      kinshipHarness.fake.findTool('kinloom_compute_kinship'),
      { fromSlug: 'alice-alder', toSlug: 'bob-alder' }
    );
    expect(directPath.ok).toBe(true);
    expect(directPath.data?.path.map((n) => n.slug)).toEqual(['alice-alder', 'bob-alder']);

    // Bob -> Carol (living) -> Dan (deceased) MUST be refused!
    const livingBridgePath = await execTool(kinshipHarness.fake.findTool('kinloom_compute_kinship'), {
      fromSlug: 'bob-alder',
      toSlug: 'dan-alder',
    });
    expect(livingBridgePath).toMatchObject({
      ok: false,
      error: 'NOT_FOUND_OR_REDACTED',
    });

    // 11. kinloom_open_source_reader
    const evidenceHarness = await renderHarness({ supported: true, initialRoute: '/evidence' });
    expect(
      await execTool(evidenceHarness.fake.findTool('kinloom_open_source_reader'), {
        sourceId: 'src_census_1880',
      })
    ).toEqual({
      ok: true,
      data: { openedSourceId: 'src_census_1880' },
    });
    expect(
      await execTool(evidenceHarness.fake.findTool('kinloom_open_source_reader'), {
        sourceId: 'src_private_note',
      })
    ).toMatchObject({
      ok: false,
      error: 'NOT_FOUND_OR_REDACTED',
    });
  });

  it('exports sibling tool JSON Schema via z.toJSONSchema and enforces abort and rate limiting', async () => {
    const siblingPlugin: KinloomUiPlugin = {
      id: 'kinloom-recipes',
      name: 'Family Recipes',
      webMcpTools: [
        {
          name: 'search',
          description: 'Search historical family recipes',
          inputSchema: z.object({
            ingredient: z.string().min(1),
            maxResults: z.number().int().min(1).max(10).optional(),
          }),
          privacy: 'deceased_only',
          readOnly: true,
          execute: async (input) => ({ matched: input }),
        },
      ],
    };

    const { fake } = await renderHarness({
      supported: true,
      initialRoute: '/',
      plugins: [siblingPlugin],
    });

    const siblingTool = fake.findTool('recipes_search');
    expect(siblingTool).toBeDefined();
    expect(siblingTool?.def.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        ingredient: { type: 'string' },
      },
      required: ['ingredient'],
    });
    expect(await execTool(siblingTool, { ingredient: 'apple' })).toEqual({
      ok: true,
      data: { matched: { ingredient: 'apple' } },
    });

    // Abort signal check -> SESSION_EXPIRED
    const abortedController = new AbortController();
    abortedController.abort();
    expect(
      await execTool(siblingTool, { ingredient: 'apple' }, { signal: abortedController.signal })
    ).toMatchObject({
      ok: false,
      error: 'SESSION_EXPIRED',
    });

    // Rate limit check (30 calls allowed in 10s window; 1 already used above -> 29 more allowed, then RATE_LIMITED)
    const overviewTool = fake.findTool('kinloom_get_archive_overview');
    for (let i = 0; i < 29; i += 1) {
      const res = await execTool(overviewTool, {});
      expect(res).toMatchObject({ ok: true });
    }
    const rateLimited = await execTool(overviewTool, {});
    expect(rateLimited).toMatchObject({
      ok: false,
      error: 'RATE_LIMITED',
    });
  });

  it('guards malformed percent-encoding in resolveWebMcpRouteScope without throwing URIError', () => {
    expect(() => resolveWebMcpRouteScope('/person/%E0%A4%A')).not.toThrow();
    expect(resolveWebMcpRouteScope('/person/%E0%A4%A')).toEqual({ scope: 'global' });
    expect(() => resolveWebMcpRouteScope('/place/%ZZ')).not.toThrow();
    expect(resolveWebMcpRouteScope('/place/%ZZ')).toEqual({ scope: 'global' });
  });

  it('lazy-loads WebMcpAdminPanel via adminSettings slot only when canManageSite is true', async () => {
    const fake = createFakeAdapter(true);
    const plugin = createWebMcpPlugin({ enabled: true, adapter: fake.adapter });

    const viewerHost = document.createElement('div');
    document.body.appendChild(viewerHost);
    const viewerRoot = createRoot(viewerHost);
    const adminHost = document.createElement('div');
    document.body.appendChild(adminHost);
    const adminRoot = createRoot(adminHost);

    try {
      await act(async () => {
        viewerRoot.render(
          <MemoryRouter initialEntries={['/admin']}>
            <ArchiveDataProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              capabilities={{ canManageSite: false }}
            >
              <ArchiveUiProvider>
                <KinloomPluginProvider plugins={[plugin]}>
                  <PluginSlot name="adminSettings" />
                </KinloomPluginProvider>
              </ArchiveUiProvider>
            </ArchiveDataProvider>
          </MemoryRouter>
        );
      });
      expect(viewerHost.textContent).toBe('');

      await act(async () => {
        adminRoot.render(
          <MemoryRouter initialEntries={['/admin']}>
            <ArchiveDataProvider
              siteConfig={SITE_CONFIG}
              initialBundle={TEST_BUNDLE}
              capabilities={{ canManageSite: true }}
            >
              <ArchiveUiProvider>
                <KinloomPluginProvider plugins={[plugin]}>
                  <PluginSlot name="adminSettings" />
                </KinloomPluginProvider>
              </ArchiveUiProvider>
            </ArchiveDataProvider>
          </MemoryRouter>
        );
      });
      const deadline = Date.now() + 2000;
      while (!adminHost.textContent?.includes('In-Browser AI Tools') && Date.now() < deadline) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(adminHost.textContent).toContain('In-Browser AI Tools');
    } finally {
      await act(async () => {
        viewerRoot.unmount();
        adminRoot.unmount();
      });
      viewerHost.remove();
      adminHost.remove();
    }
  });
});
