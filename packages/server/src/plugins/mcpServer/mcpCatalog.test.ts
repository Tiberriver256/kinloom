import {
  type ArchiveEvent,
  compileArchive,
  type KinloomServerPlugin,
  type Narrative,
  type Place,
  type RevisionRecord,
  type SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createSyntheticEvent,
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../../testing/adapterContractSuite.js';
import {
  executeMcpTool,
  getMcpPrompt,
  listMcpPrompts,
  listMcpResources,
  listMcpTools,
  type McpCatalogExecutionContext,
  readMcpResource,
} from './mcpCatalog.js';
import {
  createStatelessDcrClient,
  issueOAuthAccessToken,
  resolveOAuthClientDisplay,
  signConsentCsrfToken,
  verifyAuthorizationCode,
  verifyConsentCsrfToken,
  verifyOAuthAccessToken,
} from './mcpOAuth.js';
import {
  frameUntrustedArchivalText,
  isAllowedMcpOrigin,
  McpSlidingWindowLimiter,
  negotiateMcpProtocolVersion,
  validateMcpRoutingHeaders,
} from './mcpProtocol.js';

function createCatalogFixture(): {
  readonly ctx: McpCatalogExecutionContext;
  readonly siblingPlugin: KinloomServerPlugin;
} {
  const siteConfig = createSyntheticSiteConfig();
  const ancestorA = createSyntheticHistoricalPerson({
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: ['S. Jones'],
    birth_edtf: '1875-04-12',
    death_edtf: '1945-10-03',
    branch: 'jones',
    has_primary_source: true,
  });
  const ancestorB = createSyntheticHistoricalPerson({
    id: 'per_zhang',
    slug: 'zhang-wei',
    full_name: 'Zhang Wei',
    given_name: 'Wei',
    surname: 'Zhang',
    birth_edtf: '1902-07-01',
    death_edtf: '1978-02-19',
    branch: 'zhang',
    has_primary_source: false,
  });
  const ancestorIsolated = createSyntheticHistoricalPerson({
    id: 'per_garcia',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    birth_edtf: '',
    death_edtf: '1960',
    branch: 'garcia',
    has_primary_source: false,
  });
  const living = createSyntheticLivingPerson({
    id: 'per_living',
    slug: 'living-relative',
    full_name: 'Living Relative',
    given_name: 'Living',
    surname: 'Relative',
  });
  const ancestorThroughLiving = createSyntheticHistoricalPerson({
    id: 'per_bridge_end',
    slug: 'morgan-lee',
    full_name: 'Morgan Lee',
    given_name: 'Morgan',
    surname: 'Lee',
    birth_edtf: '1890',
    death_edtf: '1950',
    has_primary_source: true,
  });

  const place: Place = {
    id: 'plc_grand_rapids',
    slug: 'grand-rapids-mi',
    name: 'Grand Rapids',
    full_name: 'Grand Rapids, Kent County, Michigan, USA',
    place_type: 'town',
    parent_id: null,
    lat: 42.9634,
    lng: -85.6681,
    summary: 'Historic furniture-making city in Michigan.',
  };

  const source: SourceRecord = {
    id: 'src_census_1900',
    source_type: 'original',
    citation: '1900 U.S. Federal Census, Kent County, Michigan, Sidney Jones household',
    author: 'U.S. Census Bureau',
    repository: 'National Archives',
  };

  const narrative: Narrative = {
    id: 'nar_jones_story',
    slug: 'jones-homestead-story',
    title: 'The Jones Homestead Story',
    body_md: 'Sidney Jones settled near Grand Rapids in 1898.',
    person_ids: [ancestorA.id],
    place_ids: [place.id],
    event_ids: ['evt_homestead'],
    source_ids: [source.id],
  };

  const historicalEvent = createSyntheticEvent({
    id: 'evt_homestead',
    event_kind: 'point_event',
    category: 'migration',
    title: 'Sidney Jones Homestead Purchase',
    summary: 'Sidney Jones acquired farmland in Grand Rapids.',
    place_id: place.id,
    edtf_date: '1898',
    participants: [{ person_id: ancestorA.id, role: 'principal' }],
    sources: [{ source_id: source.id, confidence: 'high' }],
  });
  const livingEventRaw = createSyntheticEvent({
    id: 'evt_private_reunion',
    event_kind: 'point_event',
    category: 'family',
    title: 'Private Reunion With Living Relative',
    summary: 'Private gathering.',
    place_id: place.id,
    participants: [
      { person_id: ancestorA.id, role: 'principal' },
      { person_id: living.id, role: 'participant' },
    ],
  });
  const livingEvent: ArchiveEvent = {
    ...livingEventRaw,
    display_date: '1999',
    year: 1999,
    time_min: 1999,
    time_max: 1999,
  };

  const compiled = compileArchive({
    mode: 'public',
    referenceYear: 2026,
    siteConfig,
    people: [ancestorA, ancestorB, ancestorIsolated, living, ancestorThroughLiving],
    events: [historicalEvent, livingEventRaw],
    places: [place],
    sources: [source],
    media: [],
    narratives: [narrative],
    kinship: [
      { from: ancestorA.id, to: ancestorB.id, relation: 'parent' },
      { from: ancestorA.id, to: living.id, relation: 'parent' },
      { from: living.id, to: ancestorThroughLiving.id, relation: 'parent' },
    ],
  });

  const revisions: RevisionRecord[] = [
    {
      revision_id: 1,
      entity_type: 'person',
      entity_id: ancestorA.id,
      action: 'update',
      created_at: '2026-12-01T10:00:00.000Z',
      author_type: 'human',
      author_id: 'steward@example.org',
      author_name: 'Steward',
      summary: 'Updated Sidney Jones birth citation',
      batch_id: null,
      parent_revision_id: null,
      reverted_revision_id: null,
      before_json: null,
      after_json: null,
      has_primary_source: true,
    },
    {
      revision_id: 2,
      entity_type: 'person',
      entity_id: living.id,
      action: 'update',
      created_at: '2026-12-01T10:05:00.000Z',
      author_type: 'human',
      author_id: 'steward@example.org',
      author_name: 'Steward',
      summary: 'Living person note',
      batch_id: null,
      parent_revision_id: null,
      reverted_revision_id: null,
      before_json: null,
      after_json: null,
      has_primary_source: false,
    },
    {
      revision_id: 3,
      entity_type: 'kinship_edge',
      entity_id: 'kin_1',
      action: 'create',
      created_at: '2026-12-01T10:10:00.000Z',
      author_type: 'human',
      author_id: 'steward@example.org',
      author_name: 'Steward',
      summary: 'Added kinship edge',
      batch_id: null,
      parent_revision_id: null,
      reverted_revision_id: null,
      before_json: null,
      after_json: null,
      has_primary_source: false,
    },
    {
      revision_id: 4,
      entity_type: 'event',
      entity_id: livingEvent.id,
      action: 'create',
      created_at: '2026-12-01T10:15:00.000Z',
      author_type: 'human',
      author_id: 'steward@example.org',
      author_name: 'Steward',
      summary: 'Living event',
      batch_id: null,
      parent_revision_id: null,
      reverted_revision_id: null,
      before_json: null,
      after_json: null,
      has_primary_source: false,
    },
  ];

  const siblingPlugin: KinloomServerPlugin = {
    id: 'sample-ext',
    name: 'Sample Extension',
    mcpTools: [
      {
        name: 'count_items',
        description: 'Count items in extension',
        requiredScope: 'archive:read',
        privacy: 'deceased_only',
        readOnly: true,
        inputSchema: z.object({ prefix: z.string().min(1) }),
        execute: async (input) => ({ prefix: (input as { prefix: string }).prefix, count: 3 }),
      },
      {
        name: 'count_items',
        description: 'Duplicate name ignored',
        requiredScope: 'archive:read',
        privacy: 'deceased_only',
        readOnly: true,
        inputSchema: z.object({}),
        execute: async () => ({ dup: true }),
      },
      {
        name: 'mutate_items',
        description: 'Write tool must be excluded from read-only catalog',
        requiredScope: 'archive:write',
        privacy: 'deceased_only',
        readOnly: false,
        inputSchema: z.object({}),
        execute: async () => ({ mutated: true }),
      },
    ],
    mcpResources: [
      {
        uri: 'kinloom://ext/summary',
        name: 'Extension Summary',
        description: 'Summary text',
        mimeType: 'text/plain',
        requiredScope: 'archive:read',
        privacy: 'deceased_only',
        read: async () => 'extension-summary-body',
      },
    ],
    mcpPrompts: [
      {
        name: 'summarize_branch',
        description: 'Summarize a branch',
        requiredScope: 'archive:read',
        arguments: [{ name: 'branch', description: 'Branch slug', required: true }],
        render: (args) => `Branch summary for ${args['branch'] ?? 'all'}`,
      },
    ],
  };

  const ctx: McpCatalogExecutionContext = {
    bundle: {
      ...compiled.bundle,
      // Include a living-participant event in the bundle to verify defense-in-depth redaction inside mcpCatalog.
      events: [...compiled.bundle.events, livingEvent],
    },
    siteConfig,
    mode: 'public',
    origin: 'https://archive.example.org',
    scope: 'archive:read',
    listRevisions: async ({ entityId }) =>
      entityId ? revisions.filter((r) => r.entity_id === entityId) : revisions,
    siblingPlugins: [siblingPlugin],
  };

  return { ctx, siblingPlugin };
}

describe('mcpCatalog tools, resources, prompts, and privacy redaction', () => {
  it('lists core and read-only sibling tools, resources, and prompts in sorted order', () => {
    const { siblingPlugin } = createCatalogFixture();
    const tools = listMcpTools([siblingPlugin, { id: 'no-tools', name: 'Empty' }]);
    expect(tools.some((t) => t.name === 'archive_overview')).toBe(true);
    expect(tools.some((t) => t.name === 'sample_ext_count_items')).toBe(true);
    expect(tools.some((t) => t.name.includes('mutate_items'))).toBe(false);
    expect(tools.filter((t) => t.name === 'sample_ext_count_items')).toHaveLength(1);

    const resources = listMcpResources([siblingPlugin]);
    expect(resources.map((r) => r.uri)).toEqual([
      'kinloom://archive/overview',
      'kinloom://ext/summary',
      'kinloom://revisions/recent',
    ]);

    const prompts = listMcpPrompts([siblingPlugin]);
    expect(prompts.map((p) => p.name)).toContain('sample_ext_summarize_branch');
    expect(prompts.map((p) => p.name)).toContain('verify_person_citations');
  });

  it('executes archive_overview, search_people (filters + pagination + invalid args), and get_person (redacting living relatives and events)', async () => {
    const { ctx } = createCatalogFixture();

    const overview = await executeMcpTool('archive_overview', undefined, ctx);
    expect(overview.found).toBe(true);
    expect((overview.payload as { counts: { deceased_people: number } }).counts.deceased_people).toBe(4);

    // Invalid search_people args
    const badSearch = await executeMcpTool('search_people', { query: '' }, ctx);
    expect(badSearch.isError).toBe(true);

    // Search with birth_year_min, birth_year_max, and cursor pagination
    const allMatch = await executeMcpTool(
      'search_people',
      { query: 'zhang', birth_year_min: 1870, birth_year_max: 1910, limit: 1, cursor: '0' },
      ctx
    );
    const page1 = allMatch.payload as {
      items: Array<{ id: string }>;
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(page1.items.map((p) => p.id)).toEqual(['per_zhang']);
    expect(page1.has_more).toBe(false);
    expect(page1.next_cursor).toBeNull();

    // Filter out by birth_year_min and birth_year_max bounds
    const filteredOutMin = await executeMcpTool(
      'search_people',
      { query: 'jones', birth_year_min: 1900 },
      ctx
    );
    expect((filteredOutMin.payload as { items: unknown[] }).items).toEqual([]);
    const filteredOutMax = await executeMcpTool(
      'search_people',
      { query: 'zhang', birth_year_max: 1890 },
      ctx
    );
    expect((filteredOutMax.payload as { items: unknown[] }).items).toEqual([]);

    // Non-numeric/negative cursor falls back to 0 and matches multiple with next_cursor
    const paginated = await executeMcpTool('search_people', { query: 'e', limit: 1, cursor: 'invalid' }, ctx);
    const pageA = paginated.payload as { items: unknown[]; has_more: boolean; next_cursor: string | null };
    expect(pageA.items).toHaveLength(1);
    expect(pageA.has_more).toBe(true);
    expect(pageA.next_cursor).toBe('1');

    // get_person invalid args, living person rejection, and deceased person dossier
    expect((await executeMcpTool('get_person', {}, ctx)).isError).toBe(true);
    expect((await executeMcpTool('get_person', { id_or_slug: 'per_living' }, ctx)).isError).toBe(true);
    const dossier = await executeMcpTool('get_person', { id_or_slug: 'sidney-jones' }, ctx);
    expect(dossier.isError).toBeUndefined();
    const personPayload = dossier.payload as {
      relatives: Array<{ id: string }>;
      events: Array<{ id: string }>;
    };
    expect(personPayload.relatives.map((r) => r.id)).toEqual(['per_zhang']);
    expect(personPayload.events.map((e) => e.id)).toEqual(['evt_homestead']);
  });

  it('executes get_kinship_path across connected, disconnected, living-bridge, missing, and invalid inputs', async () => {
    const { ctx } = createCatalogFixture();

    expect((await executeMcpTool('get_kinship_path', {}, ctx)).isError).toBe(true);
    expect(
      (await executeMcpTool('get_kinship_path', { from_person: 'per_sidney', to_person: 'per_living' }, ctx))
        .isError
    ).toBe(true);

    const connected = await executeMcpTool(
      'get_kinship_path',
      { from_person: 'sidney-jones', to_person: 'zhang-wei' },
      ctx
    );
    expect((connected.payload as { connected: boolean; path: Array<{ id: string }> }).connected).toBe(true);
    expect((connected.payload as { path: Array<{ id: string }> }).path.map((p) => p.id)).toEqual([
      'per_sidney',
      'per_zhang',
    ]);

    const disconnected = await executeMcpTool(
      'get_kinship_path',
      { from_person: 'per_sidney', to_person: 'per_garcia' },
      ctx
    );
    expect(disconnected.payload).toEqual({ connected: false, path: [] });

    const viaLiving = await executeMcpTool(
      'get_kinship_path',
      { from_person: 'per_sidney', to_person: 'per_bridge_end' },
      ctx
    );
    expect(viaLiving.isError).toBe(true);
  });

  it('executes search_events, get_event, search_places, search_sources, get_narrative, list_recent_revisions, get_evidence_gaps, and sibling tools', async () => {
    const { ctx } = createCatalogFixture();

    // search_events filters + invalid args
    expect((await executeMcpTool('search_events', { limit: 0 }, ctx)).isError).toBe(true);
    const evFiltered = await executeMcpTool(
      'search_events',
      {
        query: 'homestead',
        event_type: 'migration',
        person_id: 'per_sidney',
        place_id: 'plc_grand_rapids',
      },
      ctx
    );
    expect((evFiltered.payload as { items: Array<{ id: string }> }).items.map((e) => e.id)).toEqual([
      'evt_homestead',
    ]);
    const evMissType = await executeMcpTool('search_events', { event_type: 'burial' }, ctx);
    expect((evMissType.payload as { items: unknown[] }).items).toEqual([]);
    const evMissPerson = await executeMcpTool('search_events', { person_id: 'per_garcia' }, ctx);
    expect((evMissPerson.payload as { items: unknown[] }).items).toEqual([]);
    const evMissPlace = await executeMcpTool('search_events', { place_id: 'plc_other' }, ctx);
    expect((evMissPlace.payload as { items: unknown[] }).items).toEqual([]);
    const evMissQuery = await executeMcpTool('search_events', { query: 'nonexistent-term' }, ctx);
    expect((evMissQuery.payload as { items: unknown[] }).items).toEqual([]);

    // get_event valid, redacted living event, invalid args
    expect((await executeMcpTool('get_event', {}, ctx)).isError).toBe(true);
    expect((await executeMcpTool('get_event', { id: 'evt_private_reunion' }, ctx)).isError).toBe(true);
    const evOk = await executeMcpTool('get_event', { id: 'evt_homestead' }, ctx);
    expect((evOk.payload as { id: string }).id).toBe('evt_homestead');

    // search_places & search_sources
    expect((await executeMcpTool('search_places', {}, ctx)).isError).toBe(true);
    const placesRes = await executeMcpTool('search_places', { query: 'grand rapids' }, ctx);
    expect((placesRes.payload as { items: Array<{ event_count: number }> }).items[0]?.event_count).toBe(2);

    expect((await executeMcpTool('search_sources', {}, ctx)).isError).toBe(true);
    const sourcesRes = await executeMcpTool('search_sources', { query: '1900' }, ctx);
    expect((sourcesRes.payload as { items: Array<{ id: string }> }).items.map((s) => s.id)).toEqual([
      'src_census_1900',
    ]);

    // get_narrative
    expect((await executeMcpTool('get_narrative', {}, ctx)).isError).toBe(true);
    expect((await executeMcpTool('get_narrative', { id_or_slug: 'missing' }, ctx)).isError).toBe(true);
    const narOk = await executeMcpTool('get_narrative', { id_or_slug: 'jones-homestead-story' }, ctx);
    expect((narOk.payload as { id: string }).id).toBe('nar_jones_story');

    // list_recent_revisions filters out living people, living events, and kinship_edge
    expect((await executeMcpTool('list_recent_revisions', { limit: 0 }, ctx)).isError).toBe(true);
    const revLivingFilter = await executeMcpTool('list_recent_revisions', { entity_id: 'per_living' }, ctx);
    expect(revLivingFilter.payload).toEqual({ revisions: [] });
    const revAll = await executeMcpTool('list_recent_revisions', { limit: 10 }, ctx);
    expect(
      (revAll.payload as { revisions: Array<{ revision_id: number }> }).revisions.map((r) => r.revision_id)
    ).toEqual([1]);

    // get_evidence_gaps
    expect((await executeMcpTool('get_evidence_gaps', { limit: 0 }, ctx)).isError).toBe(true);
    const gaps = await executeMcpTool('get_evidence_gaps', { limit: 10 }, ctx);
    expect((gaps.payload as { gaps: Array<{ id: string }> }).gaps.map((g) => g.id)).toEqual([
      'per_zhang',
      'per_garcia',
    ]);

    // Sibling tool valid, invalid args, and unknown tool
    const sibOk = await executeMcpTool('sample_ext_count_items', { prefix: 'abc' }, ctx);
    expect(sibOk).toEqual({ found: true, payload: { prefix: 'abc', count: 3 } });
    const sibBad = await executeMcpTool('sample_ext_count_items', { prefix: '' }, ctx);
    expect(sibBad.isError).toBe(true);
    const unknownTool = await executeMcpTool('nonexistent_tool', {}, ctx);
    expect(unknownTool.found).toBe(false);
  });

  it('reads core and sibling MCP resources and renders all core and sibling MCP prompts', async () => {
    const { ctx, siblingPlugin } = createCatalogFixture();

    expect((await readMcpResource('kinloom://archive/overview', ctx)).found).toBe(true);
    expect((await readMcpResource('kinloom://revisions/recent', ctx)).found).toBe(true);
    expect((await readMcpResource('kinloom://person/per_sidney', ctx)).found).toBe(true);
    expect((await readMcpResource('kinloom://person/per_living', ctx)).found).toBe(false);
    expect((await readMcpResource('kinloom://source/src_census_1900', ctx)).found).toBe(true);
    expect((await readMcpResource('kinloom://source/missing', ctx)).found).toBe(false);
    expect((await readMcpResource('kinloom://narrative/jones-homestead-story', ctx)).found).toBe(true);
    expect((await readMcpResource('kinloom://narrative/missing', ctx)).found).toBe(false);
    expect(await readMcpResource('kinloom://ext/summary', ctx)).toEqual({
      found: true,
      mimeType: 'text/plain',
      text: 'extension-summary-body',
    });
    expect(await readMcpResource('kinloom://unknown/uri', ctx)).toEqual({ found: false });

    expect(getMcpPrompt('verify_person_citations', { person_slug: 'sidney-jones' }, []).text).toContain(
      'sidney-jones'
    );
    expect(getMcpPrompt('draft_biography_from_sources', {}, []).text).toContain('<person_slug>');
    expect(getMcpPrompt('resolve_fact_conflict', { person_slug: 'zhang-wei' }, []).text).toContain(
      'zhang-wei'
    );
    expect(getMcpPrompt('prepare_research_batch', { topic: 'Michigan branch' }, []).text).toContain(
      'Michigan branch'
    );
    expect(getMcpPrompt('prepare_research_batch', {}, []).text).toContain('this archive');
    expect(getMcpPrompt('sample_ext_summarize_branch', { branch: 'jones' }, [siblingPlugin])).toEqual({
      found: true,
      text: 'Branch summary for jones',
    });
    expect(getMcpPrompt('unknown_prompt', {}, [siblingPlugin])).toEqual({ found: false });
  });

  it('covers mcpOAuth client/token validation edge cases and mcpProtocol origin/header/limiter branches', async () => {
    const secret = 'test-oauth-signing-secret-32-chars';

    // resolveOAuthClientDisplay edge cases
    expect((await resolveOAuthClientDisplay('   ', 'https://app.example/cb', secret)).valid).toBe(false);
    expect((await resolveOAuthClientDisplay('client-a', 'javascript:alert(1)', secret)).valid).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('klm_client_bad!chars', 'https://app.example/cb', secret)).valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('klm_client_nodot', 'https://app.example/cb', secret)).valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('klm_client_abc.bad!sig', 'https://app.example/cb', secret)).valid
    ).toBe(false);

    const dcr = await createStatelessDcrClient(
      { clientName: '', redirectUris: ['https://app.example/cb'] },
      secret
    );
    expect((await resolveOAuthClientDisplay(dcr.client_id, 'https://other.example/cb', secret)).valid).toBe(
      false
    );
    expect(await resolveOAuthClientDisplay(dcr.client_id, 'https://app.example/cb', secret)).toEqual({
      valid: true,
      displayName: 'AI Assistant',
    });

    // URL client_id edge cases: non-https, mismatched origin, loopback match, invalid URL
    expect(
      (await resolveOAuthClientDisplay('http://app.example/client', 'https://app.example/cb', secret)).valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('https://app.example/client', 'https://other.example/cb', secret))
        .valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('https://app.example/client', 'http://127.0.0.1:8080/cb', secret))
        .valid
    ).toBe(true);
    expect(
      (await resolveOAuthClientDisplay('https://[bad-url', 'https://app.example/cb', secret)).valid
    ).toBe(false);

    // Token verification failure branches
    expect(await verifyConsentCsrfToken('wrong_prefix_abc.def', 'user-1', secret)).toBeNull();
    const csrf = await signConsentCsrfToken(
      {
        sub: 'user-1',
        client_id: 'client-a',
        redirect_uri: 'https://app.example/cb',
        code_challenge: 'challenge',
        state: 'state-1',
      },
      secret
    );
    expect(await verifyConsentCsrfToken(csrf, 'user-2', secret)).toBeNull();
    expect(await verifyAuthorizationCode('wrong_code', secret)).toBeNull();
    expect(
      await verifyOAuthAccessToken(
        'wrong_token',
        'https://origin.example',
        'https://origin.example/mcp',
        secret
      )
    ).toBeNull();
    const { accessToken } = await issueOAuthAccessToken(
      {
        iss: 'https://origin.example',
        sub: 'user-1',
        name: 'Alder',
        aud: 'https://origin.example/mcp',
      },
      secret
    );
    expect(
      await verifyOAuthAccessToken(accessToken, 'https://other.example', 'https://origin.example/mcp', secret)
    ).toBeNull();
    expect(
      await verifyOAuthAccessToken(accessToken, 'https://origin.example', 'https://other.example/mcp', secret)
    ).toBeNull();

    // mcpProtocol edge cases
    expect(isAllowedMcpOrigin('https://archive.example/', 'https://archive.example', '')).toBe(true);
    expect(
      isAllowedMcpOrigin('https://allowed.example/', 'https://archive.example', 'https://allowed.example')
    ).toBe(true);
    expect(negotiateMcpProtocolVersion('1999-01-01')).toBeNull();
    expect(negotiateMcpProtocolVersion(null)).not.toBeNull();

    const mismatchReq = new Request('https://archive.example/mcp', {
      method: 'POST',
      headers: { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'search_people' },
    });
    expect(validateMcpRoutingHeaders(mismatchReq, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).toContain(
      'Mcp-Method'
    );
    expect(
      validateMcpRoutingHeaders(mismatchReq, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {} })
    ).toContain('Mcp-Name');

    // Multi-byte UTF-8 truncation loop
    const multiByte = frameUntrustedArchivalText('é'.repeat(200), 64);
    expect(multiByte.truncated).toBe(true);
    expect(new TextEncoder().encode(multiByte.text).byteLength).toBeLessThanOrEqual(70);

    // Sliding-window limiter > 512 bucket pruning + rate-limit block
    const limiter = new McpSlidingWindowLimiter();
    for (let i = 0; i < 515; i += 1) {
      limiter.check(`actor-${i}`, 1_000, 2);
    }
    // Trigger prune pass at later timestamp where old buckets are expired
    expect(limiter.check('fresh-actor', 120_000, 1).allowed).toBe(true);
    const blocked = limiter.check('fresh-actor', 120_001, 1);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Core MCP tool invalid-argument validation branches
    const { ctx } = createCatalogFixture();
    for (const toolName of [
      'search_people',
      'get_person',
      'get_kinship_path',
      'search_events',
      'get_event',
      'search_places',
      'search_sources',
      'get_narrative',
      'list_recent_revisions',
      'get_evidence_gaps',
    ]) {
      const bad = await executeMcpTool(toolName, { limit: -5, slug: '', from: '', to: '', id: '' }, ctx);
      expect(bad.found).toBe(true);
      expect(bad.isError).toBe(true);
    }
  });
});
