import {
  type ArchiveEvent,
  compileArchive,
  type KinloomServerPlugin,
  type MediaItem,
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
    expect(viaLiving.isError).toBeUndefined();
    expect(viaLiving.payload).toEqual({ connected: false, path: [] });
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
    expect((placesRes.payload as { items: Array<{ event_count: number }> }).items[0]?.event_count).toBe(1);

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

  it('enforces living-person redaction on private-mode narratives, sources, resources, revisions, and counts', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const deceased = createSyntheticHistoricalPerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      birth_edtf: '1875-04-12',
      death_edtf: '1945-10-03',
      has_primary_source: true,
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_alice',
      slug: 'alice-livingmarker',
      full_name: 'Alice LivingMarker',
      given_name: 'Alice',
      surname: 'LivingMarker',
      alt_names: ['Ally LivingMarker'],
    });
    const historicalNarrative: Narrative = {
      id: 'nar_historical',
      slug: 'sidney-homestead',
      title: 'Sidney Jones Homestead',
      body_md: 'Sidney Jones settled the farm in 1898.',
      subject_person_id: deceased.id,
      person_ids: [deceased.id],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const livingSubjectNarrative: Narrative = {
      id: 'nar_living_subject',
      slug: 'alice-living-bio',
      title: 'Biography of Alice LivingMarker',
      body_md: 'Private notes about Alice LivingMarker.',
      subject_person_id: living.id,
      person_ids: [],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const livingParticipantNarrative: Narrative = {
      id: 'nar_living_participant',
      slug: 'family-gathering-modern',
      title: 'Modern Family Gathering',
      body_md: 'Sidney Jones descendants including Alice LivingMarker met in 2024.',
      person_ids: [deceased.id, living.id],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const proseMentionNarrative: Narrative = {
      id: 'nar_prose_mention',
      slug: 'heirloom-quilt-notes',
      title: 'Heirloom Quilt Held by Alice LivingMarker',
      body_md: 'Preserved from Sidney Jones and currently kept by Ally LivingMarker.',
      person_ids: [deceased.id],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const livingMentionSource: SourceRecord = {
      id: 'src_living_notes',
      source_type: 'authored',
      citation: 'Oral history interview with Alice LivingMarker regarding Sidney Jones',
      author: 'Alice LivingMarker',
      publisher: 'Family Press',
      repository: 'Private collection of Ally LivingMarker',
    };
    const historicalSource: SourceRecord = {
      id: 'src_historical_census',
      source_type: 'original',
      citation: '1900 U.S. Federal Census, Sidney Jones household',
      author: 'U.S. Census Bureau',
      repository: 'National Archives',
    };

    const compiled = compileArchive({
      mode: 'private',
      referenceYear: 2026,
      siteConfig,
      people: [deceased, living],
      events: [],
      places: [],
      sources: [livingMentionSource, historicalSource],
      media: [],
      narratives: [
        historicalNarrative,
        livingSubjectNarrative,
        livingParticipantNarrative,
        proseMentionNarrative,
      ],
      kinship: [],
    });

    const revisions: RevisionRecord[] = [
      {
        revision_id: 10,
        entity_type: 'narrative',
        entity_id: historicalNarrative.id,
        action: 'create',
        created_at: '2026-12-02T10:00:00.000Z',
        author_type: 'human',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        summary: 'Created historical narrative',
        batch_id: null,
        parent_revision_id: null,
        reverted_revision_id: null,
        before_json: null,
        after_json: null,
        has_primary_source: true,
      },
      {
        revision_id: 11,
        entity_type: 'narrative',
        entity_id: livingSubjectNarrative.id,
        action: 'create',
        created_at: '2026-12-02T10:05:00.000Z',
        author_type: 'human',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        summary: 'Created living subject narrative',
        batch_id: null,
        parent_revision_id: null,
        reverted_revision_id: null,
        before_json: null,
        after_json: null,
        has_primary_source: false,
      },
      {
        revision_id: 12,
        entity_type: 'narrative',
        entity_id: livingParticipantNarrative.id,
        action: 'create',
        created_at: '2026-12-02T10:10:00.000Z',
        author_type: 'human',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        summary: 'Created living participant narrative',
        batch_id: null,
        parent_revision_id: null,
        reverted_revision_id: null,
        before_json: null,
        after_json: null,
        has_primary_source: false,
      },
    ];

    const privateCtx: McpCatalogExecutionContext = {
      bundle: compiled.bundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      listRevisions: async ({ entityId }) =>
        entityId ? revisions.filter((r) => r.entity_id === entityId) : revisions,
      siblingPlugins: [],
    };

    // archive_overview excludes living-person narratives from counts
    const overview = await executeMcpTool('archive_overview', {}, privateCtx);
    expect((overview.payload as { counts: { narratives: number } }).counts.narratives).toBe(2);

    // get_narrative rejects living subject and living participant narratives by ID and slug
    const livingSubById = await executeMcpTool(
      'get_narrative',
      { id_or_slug: 'nar_living_subject' },
      privateCtx
    );
    expect(livingSubById.isError).toBe(true);
    expect((livingSubById.payload as { error: string }).error).toBe(
      'Narrative not found or is living/redacted.'
    );
    expect(
      (await executeMcpTool('get_narrative', { id_or_slug: 'alice-living-bio' }, privateCtx)).isError
    ).toBe(true);
    expect(
      (await executeMcpTool('get_narrative', { id_or_slug: 'nar_living_participant' }, privateCtx)).isError
    ).toBe(true);

    // get_narrative scrubs living names (including alt_names) in prose on non-living narratives
    const proseNar = await executeMcpTool('get_narrative', { id_or_slug: 'nar_prose_mention' }, privateCtx);
    expect(proseNar.isError).toBeUndefined();
    const prosePayload = proseNar.payload as { title: string; body: { text: string } };
    expect(prosePayload.title).toContain('Living');
    expect(prosePayload.title).not.toContain('Alice LivingMarker');
    expect(prosePayload.body.text).toContain('Living');
    expect(prosePayload.body.text).not.toContain('Ally LivingMarker');

    // Historical narrative remains accessible unchanged
    const histNar = await executeMcpTool('get_narrative', { id_or_slug: 'sidney-homestead' }, privateCtx);
    expect(histNar.isError).toBeUndefined();
    expect((histNar.payload as { title: string }).title).toBe('Sidney Jones Homestead');

    // kinloom://narrative/* blocks living narratives and scrubs prose mentions
    expect((await readMcpResource('kinloom://narrative/alice-living-bio', privateCtx)).found).toBe(false);
    expect((await readMcpResource('kinloom://narrative/nar_living_participant', privateCtx)).found).toBe(
      false
    );
    const proseRes = await readMcpResource('kinloom://narrative/heirloom-quilt-notes', privateCtx);
    expect(proseRes.found).toBe(true);
    expect(proseRes.text).not.toContain('Alice LivingMarker');
    expect(proseRes.text).not.toContain('Ally LivingMarker');

    // search_sources scrubs living names before matching so living names yield zero hits
    const livingNameSearch = await executeMcpTool(
      'search_sources',
      { query: 'Alice LivingMarker' },
      privateCtx
    );
    expect((livingNameSearch.payload as { items: unknown[] }).items).toEqual([]);
    const livingAltSearch = await executeMcpTool(
      'search_sources',
      { query: 'Ally LivingMarker' },
      privateCtx
    );
    expect((livingAltSearch.payload as { items: unknown[] }).items).toEqual([]);

    // Matching by non-living text returns scrubbed citation and repository
    const oralSearch = await executeMcpTool('search_sources', { query: 'Oral history' }, privateCtx);
    const oralItems = (
      oralSearch.payload as {
        items: Array<{ id: string; citation: { text: string }; repository: string | null }>;
      }
    ).items;
    expect(oralItems).toHaveLength(1);
    expect(oralItems[0]?.id).toBe('src_living_notes');
    expect(oralItems[0]?.citation.text).toContain('Living');
    expect(oralItems[0]?.citation.text).not.toContain('Alice LivingMarker');
    expect(oralItems[0]?.repository).toContain('Living');
    expect(oralItems[0]?.repository).not.toContain('Ally LivingMarker');

    // kinloom://source/* scrubs living names
    const srcResource = await readMcpResource('kinloom://source/src_living_notes', privateCtx);
    expect(srcResource.found).toBe(true);
    expect(srcResource.text).toContain('Living');
    expect(srcResource.text).not.toContain('Alice LivingMarker');
    expect(srcResource.text).not.toContain('Ally LivingMarker');

    // Historical source remains intact
    const histSrcResource = await readMcpResource('kinloom://source/src_historical_census', privateCtx);
    expect(histSrcResource.found).toBe(true);
    expect(histSrcResource.text).toContain('Sidney Jones');

    // list_recent_revisions excludes revisions for living-person narratives
    const revAll = await executeMcpTool('list_recent_revisions', { limit: 20 }, privateCtx);
    expect(
      (revAll.payload as { revisions: Array<{ revision_id: number }> }).revisions.map((r) => r.revision_id)
    ).toEqual([10]);
    const revLivingNar = await executeMcpTool(
      'list_recent_revisions',
      { entity_id: 'nar_living_subject' },
      privateCtx
    );
    expect(revLivingNar.payload).toEqual({ revisions: [] });
  });

  it('scrubs revision summaries, excludes living-linked media revisions and living events from overview counts, and preserves deceased namesake names', async () => {
    const baseSiteConfig = createSyntheticSiteConfig();
    const siteConfig = {
      ...baseSiteConfig,
      privacy: { ...baseSiteConfig.privacy, stripLivingPortraits: false },
    };
    const deceasedAncestor = createSyntheticHistoricalPerson({
      id: 'per_sidney_sr',
      slug: 'sidney-jones-sr',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: ['Sid Jones'],
      birth_edtf: '1840-03-15',
      death_edtf: '1912-11-20',
      has_primary_source: true,
    });
    const livingNamesake = createSyntheticLivingPerson({
      id: 'per_sidney_jr',
      slug: 'sidney-jones-jr',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: ['Sidney Jones Jr.'],
    });
    const livingRelative = createSyntheticLivingPerson({
      id: 'per_living_alice',
      slug: 'alice-livingmarker',
      full_name: 'Alice LivingMarker',
      given_name: 'Alice',
      surname: 'LivingMarker',
      alt_names: ['Ally LivingMarker'],
    });

    const historicalEvent = createSyntheticEvent({
      id: 'evt_historical_farm',
      title: 'Sidney Jones purchased farm',
      summary: 'Recorded in 1882 county deed.',
      edtf_date: '1882-05-01',
      participants: [{ person_id: deceasedAncestor.id, role: 'principal' }],
    });
    const livingEvent = createSyntheticEvent({
      id: 'evt_living_reunion',
      title: 'Modern family reunion',
      summary: 'Attended by Alice LivingMarker.',
      edtf_date: '2024-07-04',
      participants: [
        { person_id: deceasedAncestor.id, role: 'other' },
        { person_id: livingRelative.id, role: 'principal' },
      ],
    });

    const historicalNarrative: Narrative = {
      id: 'nar_sidney_life',
      slug: 'sidney-jones-biography',
      title: 'Biography of Sidney Jones',
      body_md:
        'Sidney Jones farmed in Michigan; letters were later digitized by Sidney Jones Jr. and Alice LivingMarker.',
      subject_person_id: deceasedAncestor.id,
      person_ids: [deceasedAncestor.id],
      place_ids: [],
      event_ids: [historicalEvent.id],
      source_ids: [],
    };
    const historicalSource: SourceRecord = {
      id: 'src_sidney_deed',
      source_type: 'original',
      citation: '1882 Land Deed for Sidney Jones, transcribed by Alice LivingMarker',
      author: 'County Recorder',
      repository: 'Collection of Sidney Jones Jr.',
    };

    const historicalMedia: MediaItem = {
      id: 'med_historical_deed',
      kind: 'document_scan',
      caption: '1882 Land Deed Scan',
      person_id: deceasedAncestor.id,
      person_ids: [deceasedAncestor.id],
      event_id: historicalEvent.id,
      file: 'media/deed-1882.jpg',
    };
    const livingDirectMedia: MediaItem = {
      id: 'med_living_portrait',
      kind: 'portrait',
      caption: 'Living Portrait',
      person_id: livingRelative.id,
      file: 'media/living-portrait.jpg',
    };
    const livingTaggedMedia: MediaItem = {
      id: 'med_living_group',
      kind: 'family_photo',
      caption: 'Family Group Photo',
      person_ids: [deceasedAncestor.id, livingNamesake.id],
      file: 'media/living-group.jpg',
    };
    const livingEventMedia: MediaItem = {
      id: 'med_living_event_photo',
      kind: 'family_photo',
      caption: 'Reunion Snapshot',
      event_id: livingEvent.id,
      file: 'media/reunion.jpg',
    };

    const compiled = compileArchive({
      mode: 'private',
      referenceYear: 2026,
      siteConfig,
      people: [deceasedAncestor, livingNamesake, livingRelative],
      events: [historicalEvent, livingEvent],
      places: [],
      sources: [historicalSource],
      media: [historicalMedia, livingDirectMedia, livingTaggedMedia, livingEventMedia],
      narratives: [historicalNarrative],
      kinship: [],
    });
    expect(compiled.bundle.media?.map((m) => m.id)).toEqual([
      historicalMedia.id,
      livingDirectMedia.id,
      livingTaggedMedia.id,
      livingEventMedia.id,
    ]);

    const baseRev = {
      action: 'update' as const,
      created_at: '2026-12-03T10:00:00.000Z',
      author_type: 'human' as const,
      author_id: 'steward@example.org',
      author_name: 'Steward',
      batch_id: null,
      parent_revision_id: null,
      reverted_revision_id: null,
      before_json: null,
      after_json: null,
      has_primary_source: true,
    };
    const revisions: RevisionRecord[] = [
      {
        ...baseRev,
        revision_id: 20,
        entity_type: 'source',
        entity_id: historicalSource.id,
        summary: 'Added deed for Sidney Jones contributed by Alice LivingMarker and Sidney Jones Jr.',
      },
      {
        ...baseRev,
        revision_id: 21,
        entity_type: 'media',
        entity_id: historicalMedia.id,
        summary: 'Uploaded historical deed scan for Sidney Jones',
      },
      {
        ...baseRev,
        revision_id: 22,
        entity_type: 'media',
        entity_id: livingDirectMedia.id,
        summary: 'Uploaded portrait of Alice LivingMarker',
      },
      {
        ...baseRev,
        revision_id: 23,
        entity_type: 'media',
        entity_id: livingTaggedMedia.id,
        summary: 'Uploaded group photo with Sidney Jones Jr.',
      },
      {
        ...baseRev,
        revision_id: 24,
        entity_type: 'media',
        entity_id: livingEventMedia.id,
        summary: 'Uploaded reunion photo',
      },
    ];

    const privateCtx: McpCatalogExecutionContext = {
      bundle: compiled.bundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      listRevisions: async ({ entityId }) =>
        entityId ? revisions.filter((r) => r.entity_id === entityId) : revisions,
      siblingPlugins: [],
    };

    // archive_overview excludes events with living participants from counts.events
    const overview = await executeMcpTool('archive_overview', {}, privateCtx);
    const counts = (
      overview.payload as { counts: { deceased_people: number; events: number; narratives: number } }
    ).counts;
    expect(counts.deceased_people).toBe(1);
    expect(counts.events).toBe(1);
    expect(counts.narratives).toBe(1);

    // Deceased namesake "Sidney Jones" is preserved in get_narrative, while unique living names are scrubbed
    const narRes = await executeMcpTool('get_narrative', { id_or_slug: historicalNarrative.id }, privateCtx);
    expect(narRes.isError).toBeUndefined();
    const narPayload = narRes.payload as { title: string; body: { text: string } };
    expect(narPayload.title).toBe('Biography of Sidney Jones');
    expect(narPayload.body.text).toContain('Sidney Jones farmed in Michigan');
    expect(narPayload.body.text).not.toContain('Sidney Jones Jr.');
    expect(narPayload.body.text).not.toContain('Alice LivingMarker');
    expect(narPayload.body.text).toContain('Living');

    // Deceased namesake is preserved in search_sources and kinloom://source/*
    const srcSearch = await executeMcpTool('search_sources', { query: 'Sidney Jones' }, privateCtx);
    const srcItems = (
      srcSearch.payload as {
        items: Array<{ id: string; citation: { text: string }; repository: string | null }>;
      }
    ).items;
    expect(srcItems).toHaveLength(1);
    expect(srcItems[0]?.citation.text).toContain('Sidney Jones');
    expect(srcItems[0]?.citation.text).not.toContain('Alice LivingMarker');
    expect(srcItems[0]?.repository).not.toContain('Sidney Jones Jr.');
    expect(srcItems[0]?.repository).toContain('Living');

    const srcResource = await readMcpResource(`kinloom://source/${historicalSource.id}`, privateCtx);
    expect(srcResource.found).toBe(true);
    expect(srcResource.text).toContain('Sidney Jones');
    expect(srcResource.text).not.toContain('Alice LivingMarker');
    expect(srcResource.text).not.toContain('Sidney Jones Jr.');

    // list_recent_revisions scrubs living names in summaries and excludes living-linked media revisions
    const revAll = await executeMcpTool('list_recent_revisions', { limit: 20 }, privateCtx);
    const returnedRevs = (revAll.payload as { revisions: Array<{ revision_id: number; summary: string }> })
      .revisions;
    expect(returnedRevs.map((r) => r.revision_id)).toEqual([20, 21]);
    expect(returnedRevs[0]?.summary).toContain('Sidney Jones');
    expect(returnedRevs[0]?.summary).not.toContain('Alice LivingMarker');
    expect(returnedRevs[0]?.summary).not.toContain('Sidney Jones Jr.');
    expect(returnedRevs[0]?.summary).toContain('Living');

    // Querying living-linked media entity_ids directly returns empty
    for (const blockedMediaId of [livingDirectMedia.id, livingTaggedMedia.id, livingEventMedia.id]) {
      const blockedRev = await executeMcpTool(
        'list_recent_revisions',
        { entity_id: blockedMediaId },
        privateCtx
      );
      expect(blockedRev.payload).toEqual({ revisions: [] });
    }
  });

  it('scrubs living names in get_person, search_events, get_event, search_places, and redacts bundles passed to sibling plugins', async () => {
    const baseSiteConfig = createSyntheticSiteConfig();
    const siteConfig = {
      ...baseSiteConfig,
      privacy: { ...baseSiteConfig.privacy, stripLivingPortraits: false },
    };
    const deceased = createSyntheticHistoricalPerson({
      id: 'per_deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      birth_edtf: '1875-04-12',
      death_edtf: '1945-10-03',
      has_primary_source: true,
    });
    const livingNamesake = createSyntheticLivingPerson({
      id: 'per_living_namesake',
      slug: 'sidney-jones-jr',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: ['Sidney Jones Jr.'],
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_pat',
      slug: 'pat-livingmarker',
      full_name: 'Pat LivingMarker',
      given_name: 'Pat',
      surname: 'LivingMarker',
      alt_names: ['Patty LivingMarker'],
    });

    const place: Place = {
      id: 'plc_homestead',
      slug: 'cedar-valley',
      name: 'Cedar Valley',
      full_name: 'Cedar Valley, Michigan, USA',
      place_type: 'town',
      parent_id: null,
      lat: 42.9634,
      lng: -85.6681,
      summary: 'Historic valley homestead preserved by Pat LivingMarker and Sidney Jones.',
    };
    const source: SourceRecord = {
      id: 'src_deed_1898',
      source_type: 'original',
      citation: '1898 County Deed for Sidney Jones, held by Pat LivingMarker',
      author: 'Pat LivingMarker',
      repository: 'Collection of Patty LivingMarker',
    };
    const deceasedEvent = createSyntheticEvent({
      id: 'evt_deceased',
      event_kind: 'point_event',
      category: 'migration',
      title: 'Sidney Jones deed archived by Pat LivingMarker',
      summary: 'Original deed for Sidney Jones digitized by Patty LivingMarker in Cedar Valley.',
      place_id: place.id,
      edtf_date: '1898-06-01',
      participants: [{ person_id: deceased.id, role: 'principal' }],
      sources: [
        {
          source_id: source.id,
          confidence: 'high',
          citation_detail: 'Photocopy provided by Pat LivingMarker for Sidney Jones',
          scan_title: 'Deed scan from Patty LivingMarker',
        },
      ],
    });
    const livingEvent = createSyntheticEvent({
      id: 'evt_living_gathering',
      event_kind: 'point_event',
      category: 'family',
      title: 'Modern Gathering With Pat LivingMarker',
      summary: 'Private gathering.',
      place_id: place.id,
      edtf_date: '2024-07-04',
      participants: [
        { person_id: deceased.id, role: 'other' },
        { person_id: living.id, role: 'principal' },
      ],
    });
    const deceasedNarrative: Narrative = {
      id: 'nar_deceased',
      slug: 'cedar-valley-notes',
      title: 'Cedar Valley Notes from Pat LivingMarker',
      summary: 'Summary mentioning Patty LivingMarker.',
      body_md: 'Sidney Jones settled Cedar Valley; notes compiled by Pat LivingMarker.',
      subject_person_id: deceased.id,
      person_ids: [deceased.id],
      place_ids: [place.id],
      event_ids: [deceasedEvent.id],
      source_ids: [source.id],
    };
    const livingNarrative: Narrative = {
      id: 'nar_living',
      slug: 'pat-bio',
      title: 'Biography of Pat LivingMarker',
      body_md: 'Private living biography.',
      subject_person_id: living.id,
      person_ids: [living.id],
      place_ids: [],
      event_ids: [],
      source_ids: [],
    };
    const deceasedMedia: MediaItem = {
      id: 'med_deceased_deed',
      kind: 'document_scan',
      caption: '1898 Deed scan donated by Pat LivingMarker',
      person_id: deceased.id,
      event_id: deceasedEvent.id,
      file: 'media/deed-1898.jpg',
    };
    const livingMedia: MediaItem = {
      id: 'med_living_photo',
      kind: 'portrait',
      caption: 'Portrait of Pat LivingMarker',
      person_id: living.id,
      file: 'media/pat.jpg',
    };

    const siblingPlugin: KinloomServerPlugin = {
      id: 'privacy-audit',
      name: 'Privacy Audit',
      mcpTools: [
        {
          name: 'inspect_bundle',
          description: 'Inspects bundle contents received by sibling tool',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          readOnly: true,
          inputSchema: z.object({}),
          execute: async (_input, toolCtx) => ({
            mode: toolCtx.mode,
            bundle_mode: toolCtx.bundle.meta.build_mode,
            people_ids: toolCtx.bundle.people.map((p) => p.id),
            people_names: toolCtx.bundle.people.map((p) => p.full_name),
            event_ids: toolCtx.bundle.events.map((e) => e.id),
            event_titles: toolCtx.bundle.events.map((e) => e.title),
            event_summaries: toolCtx.bundle.events.map((e) => e.summary),
            event_source_details: toolCtx.bundle.events.flatMap((e) =>
              e.sources.map((s) => `${s.citation_detail ?? ''}|${s.scan_title ?? ''}`)
            ),
            place_summaries: toolCtx.bundle.places.map((p) => p.summary ?? ''),
            kinship_count: toolCtx.bundle.kinship.length,
            source_citations: toolCtx.bundle.sources.map((s) => `${s.citation}|${s.repository ?? ''}`),
            narrative_ids: (toolCtx.bundle.narratives ?? []).map((n) => n.id),
            narrative_bodies: (toolCtx.bundle.narratives ?? []).map(
              (n) => `${n.title}|${n.summary ?? ''}|${n.body_md}`
            ),
            media_ids: (toolCtx.bundle.media ?? []).map((m) => m.id),
            media_captions: (toolCtx.bundle.media ?? []).map((m) => m.caption ?? ''),
            pronunciation_keys: Object.keys(toolCtx.bundle.pronunciations ?? {}),
            uncited_entity_keys: toolCtx.bundle.meta.uncited_entity_keys ?? [],
          }),
        },
      ],
      mcpResources: [
        {
          uri: 'kinloom://audit/bundle',
          name: 'Audit Bundle',
          description: 'Serializes sibling resource bundle snapshot',
          mimeType: 'application/json',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          read: async (toolCtx) =>
            JSON.stringify({
              people_ids: toolCtx.bundle.people.map((p) => p.id),
              people_names: toolCtx.bundle.people.map((p) => p.full_name),
              event_ids: toolCtx.bundle.events.map((e) => e.id),
              narrative_ids: (toolCtx.bundle.narratives ?? []).map((n) => n.id),
              media_ids: (toolCtx.bundle.media ?? []).map((m) => m.id),
            }),
        },
      ],
    };

    for (const mode of ['private', 'public'] as const) {
      const compiled = compileArchive({
        mode,
        referenceYear: 2026,
        siteConfig,
        people: [deceased, livingNamesake, living],
        events: [deceasedEvent, livingEvent],
        places: [place],
        sources: [source],
        media: [deceasedMedia, livingMedia],
        narratives: [deceasedNarrative, livingNarrative],
        kinship: [{ from: deceased.id, to: living.id, relation: 'parent' }],
      });

      const ctx: McpCatalogExecutionContext = {
        bundle: {
          ...compiled.bundle,
          meta: {
            ...compiled.bundle.meta,
            uncited_entity_keys: [
              `person:${deceased.id}`,
              `person:${living.id}`,
              `event:${livingEvent.id}`,
              'invalid_key',
            ],
          },
          pronunciations: {
            [deceased.id]: { ipa: '/ˈsɪdni dʒoʊnz/', phonetic: 'SID-nee johnz' },
            [living.id]: { ipa: '/pæt/', phonetic: 'pat' },
          },
        },
        siteConfig,
        mode,
        origin: 'https://archive.example.org',
        scope: 'archive:read',
        listRevisions: async () => [],
        siblingPlugins: [siblingPlugin],
      };

      const getEventRes = await executeMcpTool('get_event', { id: 'evt_deceased' }, ctx);
      expect(getEventRes.isError).toBeUndefined();
      const eventText = JSON.stringify(getEventRes.payload);
      expect(eventText).toContain('Sidney Jones');
      expect(eventText).toContain('Living');
      expect(eventText).not.toContain('Pat LivingMarker');
      expect(eventText).not.toContain('Patty LivingMarker');

      expect((await executeMcpTool('get_event', { id: 'evt_living_gathering' }, ctx)).isError).toBe(true);

      const searchEventsLiving = await executeMcpTool('search_events', { query: 'Pat LivingMarker' }, ctx);
      expect((searchEventsLiving.payload as { items: unknown[] }).items).toEqual([]);
      const searchEventsAlt = await executeMcpTool('search_events', { query: 'Patty LivingMarker' }, ctx);
      expect((searchEventsAlt.payload as { items: unknown[] }).items).toEqual([]);
      const searchEventsDeceased = await executeMcpTool('search_events', { query: 'Cedar Valley' }, ctx);
      const searchEventItems = (
        searchEventsDeceased.payload as { items: Array<{ id: string; title: string }> }
      ).items;
      expect(searchEventItems.map((e) => e.id)).toEqual(['evt_deceased']);
      expect(searchEventItems[0]?.title).toContain('Sidney Jones');
      expect(searchEventItems[0]?.title).not.toContain('Pat LivingMarker');

      const getPersonRes = await executeMcpTool('get_person', { id_or_slug: 'per_deceased' }, ctx);
      expect(getPersonRes.isError).toBeUndefined();
      const personEvents = (getPersonRes.payload as { events: Array<{ id: string; title: string }> }).events;
      expect(personEvents.map((e) => e.id)).toEqual(['evt_deceased']);
      expect(personEvents[0]?.title).toContain('Sidney Jones');
      expect(personEvents[0]?.title).not.toContain('Pat LivingMarker');

      const searchPlacesLiving = await executeMcpTool('search_places', { query: 'Pat LivingMarker' }, ctx);
      expect((searchPlacesLiving.payload as { items: unknown[] }).items).toEqual([]);
      const searchPlacesOk = await executeMcpTool('search_places', { query: 'Cedar Valley' }, ctx);
      const placeItems = (searchPlacesOk.payload as { items: Array<{ id: string; event_count: number }> })
        .items;
      expect(placeItems).toHaveLength(1);
      expect(placeItems[0]?.id).toBe('plc_homestead');
      expect(placeItems[0]?.event_count).toBe(1);

      const siblingToolRes = await executeMcpTool('privacy_audit_inspect_bundle', {}, ctx);
      expect(siblingToolRes.isError).toBeUndefined();
      const siblingPayload = siblingToolRes.payload as {
        bundle_mode: string;
        people_ids: string[];
        people_names: string[];
        event_ids: string[];
        kinship_count: number;
        narrative_ids: string[];
        media_ids: string[];
        pronunciation_keys: string[];
        uncited_entity_keys: string[];
      };
      expect(siblingPayload.bundle_mode).toBe('public');
      expect(siblingPayload.people_ids).toEqual(['per_deceased']);
      expect(siblingPayload.people_names).toEqual(['Sidney Jones']);
      expect(siblingPayload.event_ids).toEqual(['evt_deceased']);
      expect(siblingPayload.kinship_count).toBe(0);
      expect(siblingPayload.media_ids).toEqual(['med_deceased_deed']);
      expect(siblingPayload.pronunciation_keys).toEqual(['per_deceased']);
      expect(siblingPayload.uncited_entity_keys).toEqual(['person:per_deceased']);
      expect(siblingPayload.narrative_ids).toEqual(['nar_deceased']);
      const siblingJson = JSON.stringify(siblingPayload);
      expect(siblingJson).not.toContain('Pat LivingMarker');
      expect(siblingJson).not.toContain('Patty LivingMarker');
      expect(siblingJson).not.toContain('Sidney Jones Jr.');

      const siblingResourceRes = await readMcpResource('kinloom://audit/bundle', ctx);
      expect(siblingResourceRes.found).toBe(true);
      expect(siblingResourceRes.text).not.toContain('Pat LivingMarker');
      expect(siblingResourceRes.text).not.toContain('per_living_pat');
      expect(siblingResourceRes.text).not.toContain('evt_living_gathering');
      expect(siblingResourceRes.text).not.toContain('nar_living');
      expect(siblingResourceRes.text).not.toContain('med_living_photo');
      expect(siblingResourceRes.text).toContain('Sidney Jones');
    }

    // Zero-living-people bundle works cleanly without regressions
    const deceasedOnlyCompiled = compileArchive({
      mode: 'private',
      referenceYear: 2026,
      siteConfig,
      people: [deceased],
      events: [deceasedEvent],
      places: [place],
      sources: [source],
      media: [deceasedMedia],
      narratives: [deceasedNarrative],
      kinship: [],
    });
    const zeroLivingCtx: McpCatalogExecutionContext = {
      bundle: deceasedOnlyCompiled.bundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      referenceYear: 2026,
      listRevisions: async () => [],
      siblingPlugins: [siblingPlugin],
    };
    const zeroLivingEvent = await executeMcpTool('get_event', { id: 'evt_deceased' }, zeroLivingCtx);
    expect(zeroLivingEvent.isError).toBeUndefined();
    const zeroLivingSibling = await executeMcpTool('privacy_audit_inspect_bundle', {}, zeroLivingCtx);
    expect((zeroLivingSibling.payload as { people_ids: string[] }).people_ids).toEqual(['per_deceased']);
  });

  it('strips living-only places across all 4 MCP read paths, keeps get_kinship_path strictly deceased-only, and never mutates the shared bundle', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ancA = createSyntheticHistoricalPerson({
      id: 'per_anc_a',
      slug: 'anc-a',
      full_name: 'Arthur Ancestor',
      given_name: 'Arthur',
      surname: 'Ancestor',
      birth_edtf: '1850',
      death_edtf: '1920',
    });
    const ancB = createSyntheticHistoricalPerson({
      id: 'per_anc_b',
      slug: 'anc-b',
      full_name: 'Beatrice Ancestor',
      given_name: 'Beatrice',
      surname: 'Ancestor',
      birth_edtf: '1875',
      death_edtf: '1945',
    });
    const ancC = createSyntheticHistoricalPerson({
      id: 'per_anc_c',
      slug: 'anc-c',
      full_name: 'Charles Ancestor',
      given_name: 'Charles',
      surname: 'Ancestor',
      birth_edtf: '1878',
      death_edtf: '1950',
    });
    const ancD = createSyntheticHistoricalPerson({
      id: 'per_anc_d',
      slug: 'anc-d',
      full_name: 'Dorothy Ancestor',
      given_name: 'Dorothy',
      surname: 'Ancestor',
      birth_edtf: '1900',
      death_edtf: '1970',
    });
    // Effective living via cutoff (born 1990, no death date, even if is_living flag was false)
    const livingCutoff = createSyntheticHistoricalPerson({
      id: 'per_living_cutoff',
      slug: 'casey-living',
      full_name: 'Casey Living',
      given_name: 'Casey',
      surname: 'Living',
      birth_edtf: '1990',
      death_edtf: '',
    });

    const historicalPlace: Place = {
      id: 'plc_historical',
      slug: 'old-harbor',
      name: 'Old Harbor',
      full_name: 'Old Harbor, Maine, USA',
      place_type: 'town',
      parent_id: null,
      lat: 43.65,
      lng: -70.25,
      summary: 'Historic harbor town.',
    };
    const livingOnlyPlace: Place = {
      id: 'plc_living_home',
      slug: 'secret-street-42',
      name: '42 Secret Street',
      full_name: '42 Secret Street, Suburbia, USA',
      place_type: 'homestead',
      parent_id: null,
      lat: 42.0,
      lng: -83.0,
      summary: 'Private residence of Casey Living.',
    };

    const deceasedEvent = createSyntheticEvent({
      id: 'evt_hist',
      title: 'Old Harbor Deed',
      summary: 'Arthur signed a deed.',
      place_id: historicalPlace.id,
      edtf_date: '1880',
      participants: [{ person_id: ancA.id, role: 'principal' }],
    });
    const livingHomeEvent = createSyntheticEvent({
      id: 'evt_living_home',
      title: 'Casey Move-in',
      summary: 'Moved into 42 Secret Street.',
      place_id: livingOnlyPlace.id,
      edtf_date: '2020',
      participants: [{ person_id: livingCutoff.id, role: 'principal' }],
    });

    const compiled = compileArchive({
      mode: 'private',
      referenceYear: 2026,
      siteConfig,
      people: [ancA, ancB, ancC, ancD, livingCutoff],
      events: [deceasedEvent, livingHomeEvent],
      places: [historicalPlace, livingOnlyPlace],
      sources: [],
      media: [],
      narratives: [],
      kinship: [
        // Shorter 2-hop path through living person: ancA -> livingCutoff -> ancD
        { from: ancA.id, to: livingCutoff.id, relation: 'parent' },
        { from: livingCutoff.id, to: ancD.id, relation: 'parent' },
        // Longer 3-hop deceased-only path: ancA -> ancB -> ancC -> ancD
        { from: ancA.id, to: ancB.id, relation: 'parent' },
        { from: ancB.id, to: ancC.id, relation: 'spouse' },
        { from: ancC.id, to: ancD.id, relation: 'parent' },
      ],
    });
    // Force a living-only place reference on livingCutoff and livingHomeEvent
    const livingHomePlaceBundle = {
      ...compiled.bundle,
      people: compiled.bundle.people.map((p) =>
        p.id === livingCutoff.id ? { ...p, is_living: false, primary_place_id: livingOnlyPlace.id } : p
      ),
      events: compiled.bundle.events.map((e) =>
        e.id === livingHomeEvent.id ? { ...e, place_id: livingOnlyPlace.id } : e
      ),
    };
    const originalSnapshot = JSON.stringify(livingHomePlaceBundle);

    const mutatingSibling: KinloomServerPlugin = {
      id: 'mutator-ext',
      name: 'Mutator Extension',
      mcpTools: [
        {
          name: 'inspect_and_mutate',
          description: 'Attempts to mutate received bundle places and people',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          readOnly: true,
          inputSchema: z.object({}),
          execute: async (_input, toolCtx) => {
            const placeIds = toolCtx.bundle.places.map((p) => p.id);
            if (toolCtx.bundle.places[0]) {
              toolCtx.bundle.places[0].summary = 'MUTATED_BY_SIBLING';
            }
            if (toolCtx.bundle.people[0]) {
              toolCtx.bundle.people[0].full_name = 'MUTATED_NAME';
            }
            return { place_ids: placeIds, place_ancestors_keys: Object.keys(toolCtx.bundle.place_ancestors) };
          },
        },
      ],
    };

    const revisions: RevisionRecord[] = [
      {
        revision_id: 1 as RevisionRecord['revision_id'],
        batch_id: null,
        entity_type: 'place',
        entity_id: historicalPlace.id,
        action: 'create',
        parent_revision_id: null,
        author_type: 'human',
        author_id: 'admin@example.com',
        author_name: 'Admin',
        summary: 'Added Old Harbor',
        has_primary_source: true,
        before_json: null,
        after_json: null,
        created_at: '2026-06-01T00:00:00.000Z',
        reverted_revision_id: null,
      },
      {
        revision_id: 2 as RevisionRecord['revision_id'],
        batch_id: null,
        entity_type: 'place',
        entity_id: livingOnlyPlace.id,
        action: 'create',
        parent_revision_id: null,
        author_type: 'human',
        author_id: 'admin@example.com',
        author_name: 'Admin',
        summary: 'Added 42 Secret Street',
        has_primary_source: false,
        before_json: null,
        after_json: null,
        created_at: '2026-06-02T00:00:00.000Z',
        reverted_revision_id: null,
      },
    ];

    const ctx: McpCatalogExecutionContext = {
      bundle: livingHomePlaceBundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      referenceYear: 2026,
      listRevisions: async () => revisions,
      siblingPlugins: [mutatingSibling],
    };

    // Path 1: archive_overview counts only historicalPlace
    const overview = await executeMcpTool('archive_overview', {}, ctx);
    expect((overview.payload as { counts: { places: number } }).counts.places).toBe(1);

    // Path 2: search_places excludes livingOnlyPlace
    const searchLivingPlace = await executeMcpTool('search_places', { query: 'Secret Street' }, ctx);
    expect((searchLivingPlace.payload as { items: unknown[] }).items).toEqual([]);
    const searchHistPlace = await executeMcpTool('search_places', { query: 'Old Harbor' }, ctx);
    expect((searchHistPlace.payload as { items: Array<{ id: string }> }).items.map((p) => p.id)).toEqual([
      historicalPlace.id,
    ]);

    // Path 3: list_recent_revisions excludes livingOnlyPlace revision
    const revRes = await executeMcpTool('list_recent_revisions', { limit: 10 }, ctx);
    expect(
      (revRes.payload as { revisions: Array<{ entity_id: string }> }).revisions.map((r) => r.entity_id)
    ).toEqual([historicalPlace.id]);

    // Path 4: sibling plugin receives only historicalPlace and cannot mutate the shared cached bundle
    const siblingRes = await executeMcpTool('mutator_ext_inspect_and_mutate', {}, ctx);
    expect((siblingRes.payload as { place_ids: string[] }).place_ids).toEqual([historicalPlace.id]);
    expect(JSON.stringify(livingHomePlaceBundle)).toBe(originalSnapshot);

    // get_kinship_path routes strictly through deceased ancestors even when a shorter living-cutoff bridge exists
    const kinshipRes = await executeMcpTool(
      'get_kinship_path',
      { from_person: ancA.id, to_person: ancD.id },
      ctx
    );
    expect(kinshipRes.isError).toBeUndefined();
    const kinshipPayload = kinshipRes.payload as { connected: boolean; path: Array<{ id: string }> };
    expect(kinshipPayload.connected).toBe(true);
    expect(kinshipPayload.path.map((p) => p.id)).toEqual([ancA.id, ancB.id, ancC.id, ancD.id]);
    expect(kinshipPayload.path.map((p) => p.id)).not.toContain(livingCutoff.id);

    // Querying a living-cutoff person directly (even with stale is_living: false) is refused
    expect(
      (await executeMcpTool('get_kinship_path', { from_person: ancA.id, to_person: livingCutoff.id }, ctx))
        .isError
    ).toBe(true);
  });

  it('memoizes privacy indexes and redacted sibling bundles per (bundle, privacyKey) with clone isolation and key sensitivity', async () => {
    const baseSiteConfig = createSyntheticSiteConfig();
    const siteConfig = {
      ...baseSiteConfig,
      privacy: {
        ...baseSiteConfig.privacy,
        livingCutoffYears: 100,
        referenceYear: 2026,
        privateModeShowsBirthYear: true,
        stripLivingPortraits: true,
        stripLivingResidenceSpans: true,
        markGedcomLivingConfidential: true,
      },
    };

    const historicalPlace: Place = {
      id: 'pl_memo_hist',
      slug: 'old-mill',
      name: 'Old Mill',
      full_name: 'Old Mill, Vermont',
      place_type: 'town',
      parent_id: null,
      lat: 44.26,
      lng: -72.57,
      summary: 'Mill founded by Arthur Mercer near Casey Mercer.',
    };
    const livingPlace: Place = {
      id: 'pl_memo_living',
      slug: 'private-lane',
      name: 'Private Lane',
      full_name: 'Private Lane, Vermont',
      place_type: 'homestead',
      parent_id: null,
      lat: 44.27,
      lng: -72.58,
    };
    const deceased = createSyntheticHistoricalPerson({
      id: 'p_memo_dec',
      slug: 'arthur-mercer',
      given_name: 'Arthur',
      surname: 'Mercer',
      full_name: 'Arthur Mercer',
      birth_edtf: '1890',
      death_edtf: '1960',
    });
    // Born in 1920 with no death date: deceased under cutoff=100 at refYear=2026 (age 106),
    // but living under cutoff=110 at refYear=2026 or cutoff=100 at refYear=2015.
    const borderline = createSyntheticHistoricalPerson({
      id: 'p_memo_border',
      slug: 'clara-mercer',
      given_name: 'Clara',
      surname: 'Mercer',
      full_name: 'Clara Mercer',
      birth_edtf: '1920',
      death_edtf: '',
    });
    const living = createSyntheticHistoricalPerson({
      id: 'p_memo_living',
      slug: 'casey-mercer',
      given_name: 'Casey',
      surname: 'Mercer',
      full_name: 'Casey Mercer',
      birth_edtf: '1990',
      death_edtf: '',
      is_living: true,
    });

    const compiled = compileArchive({
      mode: 'private',
      referenceYear: 2026,
      siteConfig,
      people: [deceased, borderline, living],
      events: [
        createSyntheticEvent({
          id: 'ev_memo_1',
          category: 'census',
          title: 'Mill Census mentioning Casey Mercer',
          summary: 'Arthur Mercer recorded at Old Mill with Casey Mercer.',
          edtf_date: '1930',
          place_id: historicalPlace.id,
          participants: [{ person_id: deceased.id, role: 'principal' }],
        }),
        createSyntheticEvent({
          id: 'ev_memo_2',
          category: 'vital',
          title: 'Living visit at Old Mill',
          summary: 'Casey Mercer visited Old Mill.',
          edtf_date: '2020',
          place_id: historicalPlace.id,
          participants: [{ person_id: living.id, role: 'principal' }],
        }),
      ],
      places: [historicalPlace, livingPlace],
      sources: [
        {
          id: 'src_memo_1',
          source_type: 'original',
          repository: 'Vermont State Archives',
          citation: 'Town ledger citing Arthur Mercer and Casey Mercer',
        },
      ],
      media: [],
      narratives: [],
      kinship: [{ from: deceased.id, to: borderline.id, relation: 'parent' }],
    });

    // Wrap key bundle properties with read counters to verify memoization avoids redundant full scans.
    const rawBundle = compiled.bundle;
    const reads = { places: 0, placeAncestors: 0, residenceSpans: 0 };
    const instrumentedBundle = { ...rawBundle };
    Object.defineProperty(instrumentedBundle, 'places', {
      enumerable: true,
      get: () => {
        reads.places += 1;
        return rawBundle.places;
      },
    });
    Object.defineProperty(instrumentedBundle, 'place_ancestors', {
      enumerable: true,
      get: () => {
        reads.placeAncestors += 1;
        return rawBundle.place_ancestors;
      },
    });
    Object.defineProperty(instrumentedBundle, 'residence_spans', {
      enumerable: true,
      get: () => {
        reads.residenceSpans += 1;
        return rawBundle.residence_spans;
      },
    });

    let siblingToolCalls = 0;
    const mutatingSibling: KinloomServerPlugin = {
      id: 'memo-mutator',
      name: 'Memo Mutator',
      mcpTools: [
        {
          name: 'mutate_bundle',
          description: 'Mutates the received redacted bundle to verify clone isolation',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          readOnly: true,
          inputSchema: z.object({}),
          execute: async (_input, toolCtx) => {
            siblingToolCalls += 1;
            const seenFirstPlaceSummary = toolCtx.bundle.places[0]?.summary ?? '';
            const seenFirstPersonName = toolCtx.bundle.people[0]?.full_name ?? '';
            if (toolCtx.bundle.places[0]) {
              toolCtx.bundle.places[0].summary = `MUTATED_SUMMARY_${siblingToolCalls}`;
            }
            if (toolCtx.bundle.people[0]) {
              toolCtx.bundle.people[0].full_name = `MUTATED_PERSON_${siblingToolCalls}`;
            }
            toolCtx.bundle.people.pop();
            return {
              call: siblingToolCalls,
              seenFirstPlaceSummary,
              seenFirstPersonName,
              remainingPeople: toolCtx.bundle.people.length,
            };
          },
        },
      ],
      mcpResources: [
        {
          uri: 'kinloom://memo-mutator/inspect',
          name: 'Inspect Redacted Bundle',
          description: 'Inspects redacted bundle in sibling resource',
          mimeType: 'application/json',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          read: async (toolCtx) =>
            JSON.stringify({
              peopleCount: toolCtx.bundle.people.length,
              firstPersonName: toolCtx.bundle.people[0]?.full_name ?? '',
              firstPlaceSummary: toolCtx.bundle.places[0]?.summary ?? '',
            }),
        },
      ],
    };

    const baseCtx: McpCatalogExecutionContext = {
      bundle: instrumentedBundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      referenceYear: 2026,
      listRevisions: async () => [],
      siblingPlugins: [mutatingSibling],
    };

    // 1. Warm core tool workflow: places & residence_spans should be scanned once for collectVisiblePlaces,
    //    then reused across subsequent archive_overview, search_places, list_recent_revisions, and kinloom://source/.
    const overview1 = await executeMcpTool('archive_overview', {}, baseCtx);
    const placesReadsAfterCold = reads.places;
    const spansReadsAfterCold = reads.residenceSpans;
    expect(placesReadsAfterCold).toBeGreaterThan(0);

    const overview2 = await executeMcpTool('archive_overview', {}, baseCtx);
    expect(overview2.payload).toEqual(overview1.payload);

    // search_places uses cached visiblePlaces and visibleEventCountByPlaceId (excludes living event ev_memo_2)
    const placesRes = await executeMcpTool('search_places', { query: 'Old Mill' }, baseCtx);
    expect(placesRes.payload).toMatchObject({
      items: [{ id: historicalPlace.id, event_count: 1 }],
    });
    await executeMcpTool('list_recent_revisions', { limit: 10 }, baseCtx);
    const srcRes = await readMcpResource('kinloom://source/src_memo_1', baseCtx);
    expect(srcRes.found).toBe(true);
    expect(srcRes.text).not.toContain('Casey Mercer');

    expect(reads.places).toBe(placesReadsAfterCold);
    expect(reads.residenceSpans).toBe(spansReadsAfterCold);

    // 2. Sibling tool called twice + sibling resource read: redactBundleForMcpSibling runs once,
    //    and mutations in call 1 do not leak into call 2, sibling resource, or rawBundle.
    const rawSnapshot = JSON.stringify(rawBundle);
    const firstSibling = await executeMcpTool('memo_mutator_mutate_bundle', {}, baseCtx);
    const placeAncestorsReadsAfterFirstSibling = reads.placeAncestors;
    expect(placeAncestorsReadsAfterFirstSibling).toBeGreaterThan(0);

    const secondSibling = await executeMcpTool('memo_mutator_mutate_bundle', {}, baseCtx);
    expect(reads.placeAncestors).toBe(placeAncestorsReadsAfterFirstSibling);

    const firstPayload = firstSibling.payload as {
      seenFirstPlaceSummary: string;
      seenFirstPersonName: string;
    };
    const secondPayload = secondSibling.payload as {
      seenFirstPlaceSummary: string;
      seenFirstPersonName: string;
    };
    expect(firstPayload.seenFirstPlaceSummary).not.toContain('Casey Mercer');
    expect(secondPayload.seenFirstPlaceSummary).toBe(firstPayload.seenFirstPlaceSummary);
    expect(secondPayload.seenFirstPersonName).toBe(firstPayload.seenFirstPersonName);

    const siblingRes = await readMcpResource('kinloom://memo-mutator/inspect', baseCtx);
    expect(reads.placeAncestors).toBe(placeAncestorsReadsAfterFirstSibling);
    expect(JSON.parse(siblingRes.text ?? '{}')).toEqual({
      peopleCount: 2,
      firstPersonName: firstPayload.seenFirstPersonName,
      firstPlaceSummary: firstPayload.seenFirstPlaceSummary,
    });
    expect(JSON.stringify(rawBundle)).toBe(rawSnapshot);

    // 3. Changing referenceYear or siteConfig.privacy fields produces distinct memo entries (no stale results).
    const cutoff110Ctx: McpCatalogExecutionContext = {
      ...baseCtx,
      siteConfig: {
        ...siteConfig,
        privacy: { ...siteConfig.privacy, livingCutoffYears: 110 },
      },
    };
    const overviewCutoff110 = await executeMcpTool('archive_overview', {}, cutoff110Ctx);
    expect(
      (overviewCutoff110.payload as { counts: { deceased_people: number } }).counts.deceased_people
    ).toBe(1);
    expect((overview1.payload as { counts: { deceased_people: number } }).counts.deceased_people).toBe(2);

    const refYear2015Ctx: McpCatalogExecutionContext = {
      ...baseCtx,
      referenceYear: 2015,
    };
    const overview2015 = await executeMcpTool('archive_overview', {}, refYear2015Ctx);
    expect((overview2015.payload as { counts: { deceased_people: number } }).counts.deceased_people).toBe(1);

    // Exercise LRU hit + bounded per-bundle eviction (> 4 distinct privacy keys on the same bundle).
    await executeMcpTool('archive_overview', {}, baseCtx);
    for (const toggles of [
      { privateModeShowsBirthYear: false },
      { stripLivingPortraits: false },
      { stripLivingResidenceSpans: false },
      { markGedcomLivingConfidential: false },
    ]) {
      const res = await executeMcpTool(
        'archive_overview',
        {},
        {
          ...baseCtx,
          siteConfig: {
            ...siteConfig,
            privacy: { ...siteConfig.privacy, ...toggles },
          },
        }
      );
      expect((res.payload as { counts: { deceased_people: number } }).counts.deceased_people).toBe(2);
    }

    // 4. Full-tool parity between warm memoized bundle and fresh cold clones across referenceYear & cutoff configs.
    const toolCalls: ReadonlyArray<{ readonly name: string; readonly args: Record<string, unknown> }> = [
      { name: 'archive_overview', args: {} },
      { name: 'search_people', args: { query: 'Mercer' } },
      { name: 'get_person', args: { id_or_slug: deceased.id } },
      { name: 'get_person', args: { id_or_slug: borderline.id } },
      { name: 'get_person', args: { id_or_slug: living.id } },
      { name: 'get_kinship_path', args: { from_person: deceased.id, to_person: borderline.id } },
      { name: 'search_events', args: { query: 'Mill' } },
      { name: 'get_event', args: { id: 'ev_memo_1' } },
      { name: 'get_event', args: { id: 'ev_memo_2' } },
      { name: 'search_places', args: { query: 'Vermont' } },
      { name: 'search_sources', args: { query: 'ledger' } },
      { name: 'list_recent_revisions', args: { limit: 10 } },
      { name: 'get_evidence_gaps', args: { limit: 10 } },
    ];
    for (const variantCtx of [baseCtx, cutoff110Ctx, refYear2015Ctx]) {
      for (const call of toolCalls) {
        const warm = await executeMcpTool(call.name, call.args, variantCtx);
        const cold = await executeMcpTool(call.name, call.args, {
          ...variantCtx,
          bundle: structuredClone(rawBundle),
        });
        expect(warm).toEqual(cold);
        expect(JSON.stringify(warm)).not.toContain('Casey Mercer');
      }
      const warmBorderline = await executeMcpTool('get_person', { id_or_slug: borderline.id }, variantCtx);
      const expectBorderlineLiving = variantCtx !== baseCtx;
      expect(Boolean(warmBorderline.isError)).toBe(expectBorderlineLiving);
    }
  });

  it('scrubs living names from media transcription, translation, and callouts in the MCP deceased-only bundle', async () => {
    const { ctx } = createCatalogFixture();
    const livingPerson = createSyntheticLivingPerson({
      id: 'per_jordan_living',
      slug: 'jordan-mercer',
      full_name: 'Jordan Mercer',
      given_name: 'Jordan',
      surname: 'Mercer',
    });
    const rawBundle = structuredClone(ctx.bundle);
    rawBundle.people.push({
      ...livingPerson,
      birth_year: 1990,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    });
    rawBundle.media = [
      {
        id: 'med_mcp_reading',
        kind: 'document_scan',
        person_id: 'per_sidney',
        file: '/media/letter.jpg',
        caption: 'Letter from Sidney Jones',
        provenance: 'Family archive',
        transcription: 'Letter mentioning Jordan Mercer.',
        translation: 'Translated letter mentioning Jordan Mercer.',
        callouts: [
          {
            id: 'c1',
            label: 'Zoom to Jordan Mercer mention',
            note: 'Margin note mentions Jordan Mercer.',
            bbox: [0.1, 0.2, 0.4, 0.15],
          },
          {
            label: 'Zoom to date',
            bbox: [0.05, 0.05, 0.2, 0.08],
          },
        ],
      },
    ];
    let seenMedia: readonly MediaItem[] | undefined;
    const probePlugin: KinloomServerPlugin = {
      id: 'reading-probe',
      name: 'Reading Probe',
      mcpTools: [
        {
          name: 'inspect_media',
          description: 'Inspect sanitized media items',
          requiredScope: 'archive:read',
          privacy: 'deceased_only',
          readOnly: true,
          inputSchema: z.object({}),
          execute: async (_input, toolCtx) => {
            seenMedia = toolCtx.bundle.media;
            return { count: seenMedia?.length ?? 0 };
          },
        },
      ],
    };
    const res = await executeMcpTool(
      'reading_probe_inspect_media',
      {},
      {
        ...ctx,
        bundle: rawBundle,
        siblingPlugins: [probePlugin],
      }
    );
    expect(res.found).toBe(true);
    expect(res.isError).toBeUndefined();
    expect(seenMedia?.[0]?.transcription).toBe('Letter mentioning Living.');
    expect(seenMedia?.[0]?.translation).toBe('Translated letter mentioning Living.');
    expect(seenMedia?.[0]?.callouts?.[0]?.label).toBe('Zoom to Living mention');
    expect(seenMedia?.[0]?.callouts?.[0]?.note).toBe('Margin note mentions Living.');
    expect(seenMedia?.[0]?.callouts?.[1]?.label).toBe('Zoom to date');
  });

  it('memoizes scrubbed search_events results without leaking living names across queries, pagination, or reference years', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const deceased = createSyntheticHistoricalPerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      birth_edtf: '1875-04-12',
      death_edtf: '1945-10-03',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_taylor',
      slug: 'taylor-livingmarker',
      full_name: 'Taylor LivingMarker',
      given_name: 'Taylor',
      surname: 'LivingMarker',
    });
    const borderline = createSyntheticHistoricalPerson({
      id: 'per_borderline',
      slug: 'casey-borderline',
      full_name: 'Casey Borderline',
      given_name: 'Casey',
      surname: 'Borderline',
      birth_edtf: '1930-06-15',
      death_edtf: '',
    });

    const ev1 = createSyntheticEvent({
      id: 'evt_census_1',
      event_kind: 'point_event',
      category: 'census',
      title: '1900 Census noted by Taylor LivingMarker',
      summary: 'Sidney Jones census entry transcribed by Taylor LivingMarker.',
      edtf_date: '1900',
      participants: [{ person_id: deceased.id, role: 'principal' }],
    });
    const ev2 = createSyntheticEvent({
      id: 'evt_census_2',
      event_kind: 'point_event',
      category: 'census',
      title: '1910 Census for Sidney Jones',
      summary: 'Second historical census record.',
      edtf_date: '1910',
      participants: [{ person_id: deceased.id, role: 'principal' }],
    });
    const ev3 = createSyntheticEvent({
      id: 'evt_borderline',
      event_kind: 'point_event',
      category: 'census',
      title: '1940 Census for Casey Borderline',
      summary: 'Borderline age-cutoff census record.',
      edtf_date: '1940',
      participants: [{ person_id: borderline.id, role: 'principal' }],
    });

    const compiled = compileArchive({
      mode: 'private',
      referenceYear: 2040,
      siteConfig,
      people: [deceased, living, borderline],
      events: [ev1, ev2, ev3],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    });

    const baseCtx: McpCatalogExecutionContext = {
      bundle: compiled.bundle,
      siteConfig,
      mode: 'private',
      origin: 'https://archive.example.org',
      scope: 'archive:read',
      referenceYear: 2026,
      listRevisions: async () => [],
      siblingPlugins: [],
    };

    // Living name must never match search_events query, and borderline person (born 1930, age 96 in 2026) is living.
    const livingQuery = await executeMcpTool('search_events', { query: 'Taylor LivingMarker' }, baseCtx);
    expect((livingQuery.payload as { items: unknown[]; total: number }).total).toBe(0);

    // Keyword search returns scrubbed titles and exact pagination across pages.
    const page1 = await executeMcpTool('search_events', { query: 'census', limit: 1 }, baseCtx);
    const p1 = page1.payload as {
      items: Array<{ id: string; title: string; person_ids: string[] }>;
      total: number;
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(p1.total).toBe(2);
    expect(p1.has_more).toBe(true);
    expect(p1.next_cursor).toBe('1');
    expect(p1.items[0]?.id).toBe('evt_census_1');
    expect(p1.items[0]?.title).toBe('1900 Census noted by Living');
    expect(p1.items[0]?.title).not.toContain('Taylor LivingMarker');

    // Mutating returned person_ids must not corrupt memoized state.
    p1.items[0]?.person_ids.push('per_mutated');
    const page1Repeat = await executeMcpTool('search_events', { query: 'census', limit: 1 }, baseCtx);
    expect((page1Repeat.payload as { items: Array<{ person_ids: string[] }> }).items[0]?.person_ids).toEqual([
      deceased.id,
    ]);

    const page2 = await executeMcpTool(
      'search_events',
      { query: 'census', limit: 1, cursor: p1.next_cursor ?? undefined },
      baseCtx
    );
    const p2 = page2.payload as {
      items: Array<{ id: string; title: string }>;
      total: number;
      has_more: boolean;
      next_cursor: string | null;
    };
    expect(p2.total).toBe(2);
    expect(p2.has_more).toBe(false);
    expect(p2.next_cursor).toBeNull();
    expect(p2.items[0]?.id).toBe('evt_census_2');

    // Different referenceYear (2040 -> born 1930 is 110 > 101 cutoff) uses a distinct memo key.
    const laterYear = await executeMcpTool(
      'search_events',
      { query: 'census', limit: 10 },
      { ...baseCtx, referenceYear: 2040 }
    );
    expect((laterYear.payload as { total: number }).total).toBe(3);
  });
});
