import type { ArchiveBundle, KinloomServerPlugin, RevisionRecord } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createSyntheticSiteConfig } from '../../testing/adapterContractSuite.js';
import {
  executeMcpTool,
  listMcpPrompts,
  type McpCatalogExecutionContext,
  readMcpResource,
} from './mcpCatalog.js';
import {
  computePkceS256Challenge,
  createStatelessDcrClient,
  isAllowedOAuthRedirectUri,
  issueAuthorizationCode,
  issueOAuthAccessToken,
  renderOAuthConsentHtml,
  renderOAuthSignInRequiredHtml,
  resolveOAuthClientDisplay,
  signConsentCsrfToken,
  verifyAuthorizationCode,
  verifyConsentCsrfToken,
  verifyOAuthAccessToken,
} from './mcpOAuth.js';
import {
  frameUntrustedArchivalText,
  isAllowedMcpOrigin,
  jsonRpcSuccess,
  McpSlidingWindowLimiter,
  negotiateMcpProtocolVersion,
  validateMcpRoutingHeaders,
} from './mcpProtocol.js';

const TEST_SECRET = 'synthetic-test-secret-for-mcp-oauth-unit-tests';

describe('mcpProtocol branch coverage', () => {
  it('handles jsonRpcSuccess with undefined id, origin matching, protocol negotiation, and Mcp-Name validation', async () => {
    const res = jsonRpcSuccess(undefined, { ok: true }, '2026-07-28');
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: null, result: { ok: true } });

    expect(isAllowedMcpOrigin('https://archive.example.com/', 'https://archive.example.com', '')).toBe(true);
    expect(
      isAllowedMcpOrigin(
        'https://client.example.org',
        'https://archive.example.com',
        'https://client.example.org/'
      )
    ).toBe(true);
    expect(isAllowedMcpOrigin('https://evil.example.net', 'https://archive.example.com', '')).toBe(false);

    expect(negotiateMcpProtocolVersion('2025-11-25')).toBe('2025-11-25');
    expect(negotiateMcpProtocolVersion('1999-01-01')).toBeNull();
    expect(negotiateMcpProtocolVersion('   ')).toBe('2026-07-28');

    const mismatchNameReq = new Request('https://archive.example.com/mcp', {
      method: 'POST',
      headers: { 'Mcp-Name': 'get_person' },
    });
    expect(
      validateMcpRoutingHeaders(mismatchNameReq, {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'search_people' },
      })
    ).toContain('Mcp-Name');
    expect(
      validateMcpRoutingHeaders(mismatchNameReq, {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 123 },
      })
    ).toContain('Mcp-Name');
    expect(
      validateMcpRoutingHeaders(mismatchNameReq, {
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { name: 'get_person' },
      })
    ).toBeNull();
  });

  it('truncates multi-byte archival text and prunes stale limiter buckets above 512 keys', () => {
    const multiByte = 'é'.repeat(80);
    const framed = frameUntrustedArchivalText(multiByte, 30);
    expect(framed.truncated).toBe(true);
    expect(framed.text.endsWith('…')).toBe(true);

    const limiter = new McpSlidingWindowLimiter();
    for (let i = 0; i < 514; i += 1) {
      expect(limiter.check(`actor-${i}`, 1_000, 5).allowed).toBe(true);
    }
    // Advance past 60s window so stale entries are pruned
    expect(limiter.check('actor-fresh', 70_000, 5).allowed).toBe(true);
    // Exhaust limit on actor-fresh
    for (let i = 0; i < 4; i += 1) {
      expect(limiter.check('actor-fresh', 70_001 + i, 5).allowed).toBe(true);
    }
    const blocked = limiter.check('actor-fresh', 70_010, 5);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('mcpOAuth branch coverage', () => {
  it('validates redirect URIs across https, loopback, fragments, and invalid schemes', () => {
    expect(isAllowedOAuthRedirectUri('https://client.example.org/cb')).toBe(true);
    expect(isAllowedOAuthRedirectUri('https://client.example.org/cb#frag')).toBe(false);
    expect(isAllowedOAuthRedirectUri('http://localhost:8787/cb')).toBe(true);
    expect(isAllowedOAuthRedirectUri('http://127.0.0.1:8787/cb')).toBe(true);
    expect(isAllowedOAuthRedirectUri('http://[::1]:8787/cb')).toBe(true);
    expect(isAllowedOAuthRedirectUri('http://remote.example.org/cb')).toBe(false);
    expect(isAllowedOAuthRedirectUri('not-a-url')).toBe(false);
  });

  it('resolves DCR, CIMD, bare, and invalid OAuth client identifiers', async () => {
    expect((await resolveOAuthClientDisplay('   ', 'https://client.example.org/cb', TEST_SECRET)).valid).toBe(
      false
    );
    expect(
      (await resolveOAuthClientDisplay('assistant', 'http://evil.example.org/cb', TEST_SECRET)).valid
    ).toBe(false);

    // Invalid DCR token (bad format / bad sig)
    expect(
      (await resolveOAuthClientDisplay('klm_client_badtoken', 'https://client.example.org/cb', TEST_SECRET))
        .valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('klm_client_abc.!!!', 'https://client.example.org/cb', TEST_SECRET))
        .valid
    ).toBe(false);
    expect(
      (await resolveOAuthClientDisplay('klm_client_abc.def', 'https://client.example.org/cb', TEST_SECRET))
        .valid
    ).toBe(false);

    // Valid DCR client with mismatched redirect_uri and empty clientName fallback
    const dcr = await createStatelessDcrClient(
      { clientName: '', redirectUris: ['https://client.example.org/cb'] },
      TEST_SECRET
    );
    const mismatch = await resolveOAuthClientDisplay(
      dcr.client_id,
      'https://other.example.org/cb',
      TEST_SECRET
    );
    expect(mismatch.valid).toBe(false);
    const matched = await resolveOAuthClientDisplay(
      dcr.client_id,
      'https://client.example.org/cb',
      TEST_SECRET
    );
    expect(matched).toEqual({ valid: true, displayName: 'AI Assistant' });

    // CIMD URL client_id branches
    expect(
      (
        await resolveOAuthClientDisplay(
          'http://client.example.org/meta.json',
          'https://client.example.org/cb',
          TEST_SECRET
        )
      ).valid
    ).toBe(false);
    expect(
      (
        await resolveOAuthClientDisplay(
          'https://client.example.org/meta.json',
          'https://other.example.org/cb',
          TEST_SECRET
        )
      ).valid
    ).toBe(false);
    expect(
      await resolveOAuthClientDisplay(
        'https://client.example.org/meta.json',
        'https://client.example.org/cb',
        TEST_SECRET
      )
    ).toEqual({ valid: true, displayName: 'client.example.org' });
    expect(
      (await resolveOAuthClientDisplay('https://[invalid', 'https://client.example.org/cb', TEST_SECRET))
        .valid
    ).toBe(false);

    // Bare non-DCR client_id valid vs domain-like invalid
    expect(
      await resolveOAuthClientDisplay('Archive Reader 1', 'https://client.example.org/cb', TEST_SECRET)
    ).toEqual({ valid: true, displayName: 'Archive Reader 1' });
    expect(
      (await resolveOAuthClientDisplay('spoof.example.com', 'https://client.example.org/cb', TEST_SECRET))
        .valid
    ).toBe(false);
  });

  it('verifies CSRF, authorization codes, access tokens, and HTML templates across failure and optional paths', async () => {
    const challenge = await computePkceS256Challenge('synthetic-verifier-1234567890');
    expect(challenge.length).toBeGreaterThan(10);

    // CSRF invalid, wrong sub, expired
    expect(await verifyConsentCsrfToken('wrong_prefix', 'steward@example.org', TEST_SECRET)).toBeNull();
    const csrf = await signConsentCsrfToken(
      {
        sub: 'steward@example.org',
        client_id: 'Archive Reader',
        redirect_uri: 'https://client.example.org/cb',
        code_challenge: challenge,
        state: 's1',
      },
      TEST_SECRET
    );
    expect(await verifyConsentCsrfToken(csrf, 'other@example.org', TEST_SECRET)).toBeNull();

    // Authorization code invalid & expired
    expect(await verifyAuthorizationCode('bad_code', TEST_SECRET)).toBeNull();
    const code = await issueAuthorizationCode(
      {
        iss: 'https://archive.example.com',
        sub: 'steward@example.org',
        name: 'Sidney Jones',
        client_id: 'Archive Reader',
        redirect_uri: 'https://client.example.org/cb',
        code_challenge: challenge,
        aud: 'https://archive.example.com/mcp',
      },
      TEST_SECRET
    );
    expect((await verifyAuthorizationCode(code, TEST_SECRET))?.sub).toBe('steward@example.org');

    // Access token invalid, wrong iss, wrong aud, expired
    expect(
      await verifyOAuthAccessToken(
        'klm_oauth_invalid',
        'https://archive.example.com',
        'https://archive.example.com/mcp',
        TEST_SECRET
      )
    ).toBeNull();
    const { accessToken } = await issueOAuthAccessToken(
      {
        iss: 'https://archive.example.com',
        sub: 'steward@example.org',
        name: 'Sidney Jones',
        aud: 'https://archive.example.com/mcp',
      },
      TEST_SECRET
    );
    expect(
      await verifyOAuthAccessToken(
        accessToken,
        'https://wrong.example.com',
        'https://archive.example.com/mcp',
        TEST_SECRET
      )
    ).toBeNull();
    expect(
      await verifyOAuthAccessToken(
        accessToken,
        'https://archive.example.com',
        'https://archive.example.com/other',
        TEST_SECRET
      )
    ).toBeNull();

    // Advance time to test expiration branches
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 40 * 24 * 60 * 60 * 1000);
    try {
      expect(await verifyConsentCsrfToken(csrf, 'steward@example.org', TEST_SECRET)).toBeNull();
      expect(await verifyAuthorizationCode(code, TEST_SECRET)).toBeNull();
      expect(
        await verifyOAuthAccessToken(
          accessToken,
          'https://archive.example.com',
          'https://archive.example.com/mcp',
          TEST_SECRET
        )
      ).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }

    // HTML rendering with and without redirectHost / hasGoogleAuth
    const signInNoExtras = renderOAuthSignInRequiredHtml({
      archiveTitle: 'Jones Archive',
      clientName: 'Reader',
      authorizeReturnPath: '/oauth/authorize?client_id=Reader',
      hasGoogleAuth: false,
    });
    expect(signInNoExtras).not.toContain('Continue with Google');
    expect(signInNoExtras).not.toContain('Redirect destination');

    const signInWithExtras = renderOAuthSignInRequiredHtml({
      archiveTitle: 'Jones Archive',
      clientName: 'Reader',
      authorizeReturnPath: '/oauth/authorize?client_id=Reader',
      hasGoogleAuth: true,
      redirectHost: 'client.example.org',
    });
    expect(signInWithExtras).toContain('Continue with Google');
    expect(signInWithExtras).toContain('client.example.org');

    const consentNoHost = renderOAuthConsentHtml({
      archiveTitle: 'Jones Archive',
      clientName: 'Reader',
      userName: 'Sidney Jones',
      userEmail: 'steward@example.org',
      csrfToken: csrf,
    });
    expect(consentNoHost).not.toContain('Redirect destination');
  });
});

describe('mcpCatalog validation and edge-case branches', () => {
  it('handles invalid tool arguments, optional null fields, filters, and sibling prompt/tool edge cases', async () => {
    const bundle = {
      schema_version: 2,
      generated_at: '2026-01-01T00:00:00Z',
      mode: 'public',
      people: [
        {
          id: 'p_a',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          alt_names: [],
          birth_year: 1880,
          death_year: 1950,
          birth_edtf: '',
          death_edtf: '',
          is_living: false,
          is_redacted: false,
          has_primary_source: false,
        },
        {
          id: 'p_b',
          slug: 'alex-jones',
          full_name: 'Alex Jones',
          alt_names: [],
          birth_year: 1905,
          death_year: 1980,
          birth_edtf: '1905',
          death_edtf: '1980',
          is_living: false,
          is_redacted: false,
          has_primary_source: true,
        },
      ],
      places: [
        {
          id: 'pl_1',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Illinois',
          place_type: 'city',
        },
      ],
      events: [
        {
          id: 'ev_1',
          scope: 'personal',
          event_kind: 'point_event',
          title: 'Farm Deed',
          summary: 'Signed farm deed in Springfield',
          edtf_date: '1920',
          display_date: '',
          place_id: null,
          time_min: null,
          time_max: null,
          participants: [{ person_id: 'p_a', role: 'principal' }],
          sources: [],
        },
      ],
      sources: [
        {
          id: 'src_1',
          source_type: 'original',
          citation: 'County Deed Book A',
        },
      ],
      kinship: [{ from: 'p_b', to: 'p_a', relation: 'child' }],
      narratives: [
        {
          id: 'nar_1',
          slug: 'homestead-note',
          title: 'Homestead Note',
          body_md: undefined as unknown as string,
          person_ids: ['p_a'],
        },
      ],
      media: [],
      search_index: [],
    } as unknown as ArchiveBundle;

    const siblingPlugins: readonly KinloomServerPlugin[] = [
      {
        id: 'notes',
        name: 'Notes',
        version: '1.0.0',
        mcpPrompts: [
          {
            name: 'summary',
            description: 'Summarize',
            requiredScope: 'archive:read',
            render: () => 'ok',
          },
        ],
      },
    ];

    const revisions: readonly RevisionRecord[] = [
      {
        revision_id: 1,
        batch_id: null,
        entity_type: 'kinship_edge',
        entity_id: 'edge_1',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        created_at: '2026-01-01T00:00:00Z',
        author_type: 'human',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        summary: 'Added edge',
        before_json: null,
        after_json: null,
        has_primary_source: false,
      },
      {
        revision_id: 2,
        batch_id: null,
        entity_type: 'unknown_type' as 'person',
        entity_id: 'x_1',
        parent_revision_id: null,
        action: 'create',
        reverted_revision_id: null,
        created_at: '2026-01-01T00:00:00Z',
        author_type: 'human',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        summary: 'Unknown',
        before_json: null,
        after_json: null,
        has_primary_source: false,
      },
    ];

    const ctx: McpCatalogExecutionContext = {
      bundle,
      siteConfig: createSyntheticSiteConfig(),
      mode: 'public',
      origin: 'https://archive.example.com',
      scope: 'archive:read',
      siblingPlugins,
      listRevisions: async () => revisions,
    };

    expect(listMcpPrompts(ctx.siblingPlugins).some((p) => p.name.includes('summary'))).toBe(true);

    // Invalid and undefined args for all core tools
    for (const tool of [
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
      const bad = await executeMcpTool(tool, { bad: true, limit: -5 }, ctx);
      expect(bad.isError).toBe(true);
      await executeMcpTool(tool, undefined, ctx);
    }
    expect(
      (
        (await executeMcpTool('search_people', { query: 'sidney' }, ctx)).payload as {
          items: { branch: string | null }[];
        }
      ).items[0]?.branch
    ).toBeNull();
    // Missing narratives array fallback
    await executeMcpTool('archive_overview', undefined, {
      ...ctx,
      bundle: { ...bundle, narratives: undefined as unknown as ArchiveBundle['narratives'] },
    });

    // Exercise null/optional field fallbacks
    const personRes = await executeMcpTool('get_person', { id_or_slug: 'p_a' }, ctx);
    expect(personRes.isError).toBeUndefined();
    const personPayload = personRes.payload as {
      relatives: { id: string }[];
      birth_date: string | null;
      branch: string | null;
    };
    expect(personPayload.relatives.map((r) => r.id)).toEqual(['p_b']);
    expect(personPayload.birth_date).toBeNull();
    expect(personPayload.branch).toBeNull();

    // search_events filters (place_id mismatch, query mismatch, query match)
    expect(
      (
        (await executeMcpTool('search_events', { place_id: 'pl_missing' }, ctx)).payload as {
          items: unknown[];
        }
      ).items
    ).toHaveLength(0);
    expect(
      ((await executeMcpTool('search_events', { query: 'nomatch' }, ctx)).payload as { items: unknown[] })
        .items
    ).toHaveLength(0);
    expect(
      ((await executeMcpTool('search_events', { query: 'deed' }, ctx)).payload as { items: unknown[] }).items
    ).toHaveLength(1);

    // get_event, search_places, search_sources, get_narrative, list_recent_revisions, get_evidence_gaps
    expect((await executeMcpTool('get_event', { id: 'ev_1' }, ctx)).isError).toBeUndefined();
    expect(
      ((await executeMcpTool('search_places', { query: 'springfield' }, ctx)).payload as { items: unknown[] })
        .items
    ).toHaveLength(1);
    expect(
      ((await executeMcpTool('search_sources', { query: 'deed' }, ctx)).payload as { items: unknown[] }).items
    ).toHaveLength(1);
    expect((await executeMcpTool('get_narrative', { id_or_slug: 'nar_1' }, ctx)).isError).toBeUndefined();
    expect(
      ((await executeMcpTool('list_recent_revisions', {}, ctx)).payload as { revisions: unknown[] }).revisions
    ).toHaveLength(0);
    expect(
      ((await executeMcpTool('get_evidence_gaps', undefined, ctx)).payload as { count: number }).count
    ).toBe(1);

    // readMcpResource source with null repository
    const srcRes = await readMcpResource('kinloom://source/src_1', ctx);
    expect(srcRes.found).toBe(true);
    expect(JSON.parse(srcRes.text ?? '{}').repository).toBeNull();
  });
});
