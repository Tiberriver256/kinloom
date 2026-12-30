/**
 * Phase 4 Playwright screenshot capture specifications and synthetic public-domain fixtures
 * for the Kinloom End-User Documentation Guide (Part 4 pages #36-#44 & Part 5 pages #46-#55).
 *
 * Designed to merge cleanly into `apps/docs/scripts/capture-guide-screenshots.mjs`.
 * Uses strictly public-domain Abraham Lincoln / Mary Todd historical data and synthetic
 * `@example.com` / `@example.org` personas. Zero private family data.
 *
 * Integration notes for `capture-guide-screenshots.mjs`:
 * 1. Inject `<meta name="kinloom-all-plugins" content="true" />` when `mode` is
 *    `'editor-plugins'` or `'admin-plugins'` so `examples/demo/src/main.tsx` activates
 *    `observabilityStatsPlugin`, `openFinancePlugin`, `recipesPlugin`,
 *    `bookPublishingPlugin`, `storiesPlugin`, and `webMcpPlugin`.
 * 2. Include `hasMcp: true`, `mcpAuthMode: 'oauth'`, and
 *    `mcpEndpointUrl: 'https://archive.example.org/mcp'` in `buildAuthPayload` for
 *    `'editor-plugins'` and `'admin-plugins'` modes.
 * 3. Mount the route handlers in `PHASE4_MOCK_API_ROUTES` inside `startDemoCaptureServer`.
 * 4. Page #42 (`weekly-family-updates.mdx`) intentionally keeps `screenshot: null`
 *    because `WeeklyDigestOptInBanner` is not auto-mounted in `examples/demo/src/main.tsx`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CORE_PACKAGE_JSON_PATH = path.resolve(THIS_DIR, '..', '..', '..', 'packages', 'core', 'package.json');

export function deriveMockVersions(currentVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(currentVersion).trim());
  if (!match) {
    throw new Error(`Invalid semantic version in packages/core/package.json: ${currentVersion}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const nextMinorVersion = `${major}.${minor + 1}.0`;
  const previousMinorVersion = minor > 0 ? `${major}.${minor - 1}.0` : `${Math.max(0, major - 1)}.0.0`;
  return {
    currentVersion: `${major}.${minor}.${match[3]}`,
    nextMinorVersion,
    previousMinorVersion,
  };
}

function readWorkspaceVersions() {
  const pkg = JSON.parse(fs.readFileSync(CORE_PACKAGE_JSON_PATH, 'utf8'));
  return deriveMockVersions(pkg.version);
}

export const WORKSPACE_MOCK_VERSIONS = readWorkspaceVersions();
const {
  currentVersion: CURRENT_VERSION,
  nextMinorVersion: NEXT_MINOR_VERSION,
  previousMinorVersion: PREVIOUS_MINOR_VERSION,
} = WORKSPACE_MOCK_VERSIONS;

export const PHASE4_SYNTHETIC_FIXTURES = {
  podcastToken: {
    token: 'demo-personal-podcast-link',
    feed_url: 'https://archive.example.org/api/podcast/feed.xml?token=demo-personal-podcast-link',
    podcast_url: 'podcast://archive.example.org/api/podcast/feed.xml?token=demo-personal-podcast-link',
    archive_mode: 'private',
  },

  bookMemberStatus: {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    epub_available: true,
    branches: [
      { id: 'lincoln', label: 'Lincoln Line (1622–1985)' },
      { id: 'hanks', label: 'Hanks & Johnston Line' },
      { id: 'todd_edwards', label: 'Todd & Edwards Line' },
      { id: 'harlan', label: 'Harlan Line' },
    ],
    readiness: {
      included_people: 34,
      excluded_living_people: 0,
      included_media: 22,
      excluded_living_media: 0,
      estimated_pages: 96,
    },
    content_changed: false,
    cached_render: {
      content_hash: 'a1b2c3d4e5f60718',
      compiled_at: '2026-04-10T16:00:00Z',
      renderer: 'typst',
      spec: {
        trim_preset: 'quarto-8.5x11',
        binding: 'hardcover-casewrap-matte',
        paper_stock: '80lb-coated-white-color',
        edition: 'public',
      },
      report: {
        title: 'Lincoln & Todd Historical Archive',
        edition: 'public',
        includedPeople: 34,
        excludedLivingPeople: 0,
        finalPageCount: 96,
        providerSku: '0850X1100FCSTDCW080CW444MXX',
        coverDimensions: {
          totalWidthIn: 18.75,
          totalHeightIn: 12.5,
          spineWidthIn: 0.44,
          allowSpineText: true,
          providerSku: '0850X1100FCSTDCW080CW444MXX',
        },
      },
      artifacts: {
        interior_pdf_url: '/api/plugins/book-publishing/artifacts/demo-portrait-interior.pdf',
        interior_size_bytes: 3_482_112,
        cover_pdf_url: '/api/plugins/book-publishing/artifacts/demo-portrait-cover.pdf',
        cover_size_bytes: 1_124_864,
      },
    },
    cached_renders_by_format: {
      'portrait-pdf': {
        content_hash: 'a1b2c3d4e5f60718',
        compiled_at: '2026-04-10T16:00:00Z',
        renderer: 'typst',
        report: {
          title: 'Lincoln & Todd Historical Archive',
          edition: 'public',
          includedPeople: 34,
          excludedLivingPeople: 0,
          finalPageCount: 96,
          providerSku: '0850X1100FCSTDCW080CW444MXX',
          coverDimensions: {
            totalWidthIn: 18.75,
            totalHeightIn: 12.5,
            spineWidthIn: 0.44,
            allowSpineText: true,
            providerSku: '0850X1100FCSTDCW080CW444MXX',
          },
        },
        artifacts: {
          interior_pdf_url: '/api/plugins/book-publishing/artifacts/demo-portrait-interior.pdf',
          interior_size_bytes: 3_482_112,
          cover_pdf_url: '/api/plugins/book-publishing/artifacts/demo-portrait-cover.pdf',
          cover_size_bytes: 1_124_864,
        },
      },
    },
  },

  bookAdminStatus: {
    plugin_id: 'kinloom-book-publishing',
    active_publisher: 'Lulu Print API (Sandbox)',
    publisher_provider: 'lulu',
    environment: 'sandbox',
    pdf_renderer: 'typst',
    lulu_credentials_configured: true,
    defaults: {
      trim_preset: 'us-letter-landscape',
      binding: 'hardcover-casewrap-matte',
      paper_stock: '80lb-coated-white-color',
      shipping_level: 'ground',
      contact_email: 'steward@example.org',
    },
    branches: [
      { id: 'lincoln', label: 'Lincoln Line (1622–1985)' },
      { id: 'todd_edwards', label: 'Todd & Edwards Line' },
    ],
    readiness: {
      included_people: 34,
      excluded_living_people: 4,
      included_media: 22,
      excluded_living_media: 2,
      estimated_pages: 108,
      spine_width_in: 0.49,
      allow_spine_text: true,
      provider_sku: '1100X0850FCSTDCW080CW444MXX',
      review_flags_detected: 0,
    },
    current_content_hash: 'a1b2c3d4e5f60718',
    content_changed: false,
    cached_render: {
      content_hash: 'a1b2c3d4e5f60718',
      compiled_at: '2026-04-10T16:00:00Z',
      renderer: 'typst',
      spec: {
        trim_preset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-matte',
        paper_stock: '80lb-coated-white-color',
        edition: 'public',
      },
      report: {
        title: 'Lincoln & Todd Historical Archive',
        edition: 'public',
        includedPeople: 34,
        excludedLivingPeople: 4,
        finalPageCount: 108,
        providerSku: '1100X0850FCSTDCW080CW444MXX',
        coverDimensions: {
          totalWidthIn: 23.99,
          totalHeightIn: 10.0,
          spineWidthIn: 0.49,
          allowSpineText: true,
          providerSku: '1100X0850FCSTDCW080CW444MXX',
        },
      },
      artifacts: {
        interior_pdf_url: '/api/plugins/book-publishing/artifacts/demo-landscape-interior.pdf',
        interior_size_bytes: 4_215_296,
        cover_pdf_url: '/api/plugins/book-publishing/artifacts/demo-landscape-cover.pdf',
        cover_size_bytes: 1_318_912,
      },
    },
    jobs: [
      {
        jobId: 'job_demo_hardcover_01',
        providerId: 'lulu',
        providerSku: '1100X0850FCSTDCW080CW444MXX',
        status: 'in_production',
        quantity: 2,
        sandbox: true,
        updatedAt: '2026-04-12T15:30:00Z',
        trackingUrls: ['https://example.org/tracking/demo-hardcover-01'],
      },
    ],
  },

  bookEstimate: {
    quote: {
      providerId: 'lulu',
      providerSku: '1100X0850FCSTDCW080CW444MXX',
      currency: 'USD',
      manufacturingCostCents: 2840,
      shippingCostCents: 799,
      fulfillmentFeeCents: 150,
      taxCents: 245,
      totalCostCents: 4034,
      sandbox: true,
    },
    cover_dimensions: {
      totalWidthIn: 23.99,
      totalHeightIn: 10.0,
      spineWidthIn: 0.49,
      allowSpineText: true,
      providerSku: '1100X0850FCSTDCW080CW444MXX',
    },
  },

  storiesManifest: {
    version: 1,
    updatedAt: '2026-04-12T18:00:00Z',
    stories: [
      {
        id: 'story_lincoln_springfield',
        slug: 'abraham-lincoln-springfield-years',
        personId: 'p_abraham_lincoln_1809',
        personName: 'Abraham Lincoln',
        title: 'From Hardin County to Springfield',
        subtitle: 'Frontier upbringing, New Salem, and the Illinois prairie',
        summary:
          'Narrated archival documentary tracing Abraham Lincoln from Kentucky and Indiana to his Springfield law practice.',
        format: 'documentary',
        beatCount: 6,
        durationMs: 145_000,
        citationCount: 4,
        publishedAt: '2026-03-18T12:00:00Z',
        bundlePath: 'abraham-lincoln-springfield-years.story.json',
      },
      {
        id: 'story_mary_todd_lexington',
        slug: 'mary-todd-lincoln-lexington-parlor',
        personId: 'p_mary_todd_lincoln',
        personName: 'Mary Ann Todd Lincoln',
        title: 'Lexington to Eighth Street',
        subtitle: 'Letters, household records, and family milestones',
        summary:
          'Illustrated scroll story following Mary Ann Todd Lincoln through family correspondence and Springfield records.',
        format: 'scroll',
        beatCount: 5,
        citationCount: 3,
        publishedAt: '2026-03-22T15:30:00Z',
        bundlePath: 'mary-todd-lincoln-lexington-parlor.story.json',
      },
      {
        id: 'story_lincoln_migration_map',
        slug: 'lincoln-family-migration-westward',
        personId: 'p_abraham_lincoln_1809',
        personName: 'Abraham Lincoln',
        title: 'Westward Across Four States',
        subtitle: 'Virginia, Kentucky, Indiana, and Illinois (1782–1861)',
        summary:
          'Chronological journey map plotting documented Lincoln family residences and county land entries.',
        format: 'map',
        beatCount: 7,
        citationCount: 5,
        publishedAt: '2026-03-28T09:45:00Z',
        bundlePath: 'lincoln-family-migration-westward.story.json',
      },
    ],
  },

  recipesList: {
    recipes: [
      {
        id: 'rec_white_almond_cake',
        slug: 'mary-todd-white-almond-cake',
        title: 'White Almond Celebration Cake',
        summary: 'Blanched almond layer cake baked in Springfield for family gatherings.',
        prep_minutes: 25,
        cook_minutes: 45,
        servings: '12 slices',
        course: 'dessert',
        tags: ['heirloom', 'springfield', 'baking'],
        provenance_note: 'Recorded from an 1850s Lexington and Springfield parlor receipt.',
        source_era: '1850s',
        attributed_person_id: 'p_mary_todd_lincoln',
        attributed_person: {
          id: 'p_mary_todd_lincoln',
          slug: 'mary-ann-todd-lincoln',
          full_name: 'Mary Ann Todd Lincoln',
        },
        cover_photo_id: null,
        cover_photo_url: null,
        star_count: 8,
        comment_count: 3,
        viewer_has_starred: true,
        version: 2,
        created_by_name: 'Alex Garcia',
        updated_by_name: 'Sidney Jones',
        created_at: '2026-02-14T15:00:00Z',
        updated_at: '2026-03-08T11:20:00Z',
      },
      {
        id: 'rec_gingerbread_men',
        slug: 'indiana-molasses-gingerbread',
        title: 'Indiana Molasses Gingerbread',
        summary: 'Warm spiced sorghum and ginger pan cake remembered from Spencer County.',
        prep_minutes: 15,
        cook_minutes: 35,
        servings: '9 squares',
        course: 'bread',
        tags: ['frontier', 'autumn', 'heirloom'],
        provenance_note: 'Passed down in Kentucky and Indiana household notebooks.',
        source_era: '1820s',
        attributed_person_id: 'p_abraham_lincoln_1809',
        attributed_person: {
          id: 'p_abraham_lincoln_1809',
          slug: 'abraham-lincoln-1809',
          full_name: 'Abraham Lincoln',
        },
        cover_photo_id: null,
        cover_photo_url: null,
        star_count: 6,
        comment_count: 2,
        viewer_has_starred: false,
        version: 1,
        created_by_name: 'Sidney Jones',
        updated_by_name: 'Sidney Jones',
        created_at: '2026-02-20T18:10:00Z',
        updated_at: '2026-02-20T18:10:00Z',
      },
    ],
    total: 2,
    limit: 24,
    offset: 0,
    facets: {
      courses: ['dessert', 'bread'],
      tags: ['heirloom', 'springfield', 'baking', 'frontier', 'autumn'],
    },
    display: { show_home_widget: true },
    permissions: { can_create: true, can_star: true },
  },

  openFinanceSummary: {
    page_title: 'Archive Operating Costs & Support',
    nav_label: 'Support',
    supporter_message:
      'This family archive publishes its annual domain, hosting, and backup costs so relatives can see what it takes to preserve records online.',
    currency: 'USD',
    visibility: {
      show_support_page: true,
      show_in_nav: true,
      show_in_footer: true,
    },
    platforms: [
      {
        platform: 'open_collective',
        name: 'Open Collective',
        url: 'https://opencollective.com/example-family-archive',
        host: 'opencollective.com',
        handle: 'example-family-archive',
        label: 'Contribute on Open Collective',
        description: 'Monthly or one-time contribution toward archive hosting.',
        is_primary: true,
      },
      {
        platform: 'ko_fi',
        name: 'Ko-fi',
        url: 'https://ko-fi.com/examplearchive',
        host: 'ko-fi.com',
        handle: 'examplearchive',
        label: 'Support on Ko-fi',
        is_primary: false,
      },
    ],
    cost_items: [
      {
        id: 'cost_hosting',
        label: 'Edge Hosting & Database',
        category: 'hosting',
        cadence: 'monthly',
        amount_cents: 500,
        monthly_equivalent_cents: 500,
        annual_equivalent_cents: 6000,
        vendor: 'Cloudflare',
        receipt_url: 'https://example.org/receipts/2026-hosting.pdf',
        incurred_date: '2026-03-01',
      },
      {
        id: 'cost_domain',
        label: 'Annual Domain Registration',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
        monthly_equivalent_cents: 100,
        annual_equivalent_cents: 1200,
        vendor: 'Cloudflare Registrar',
        receipt_url: 'https://example.org/receipts/2026-domain.pdf',
        incurred_date: '2026-01-15',
      },
      {
        id: 'cost_backups',
        label: 'Encrypted Offsite Backup Storage',
        category: 'storage',
        cadence: 'monthly',
        amount_cents: 300,
        monthly_equivalent_cents: 300,
        annual_equivalent_cents: 3600,
        vendor: 'R2 Archival Storage',
        incurred_date: '2026-03-01',
      },
    ],
    totals: {
      recurring_monthly_direct_cents: 800,
      recurring_annual_direct_cents: 1200,
      monthly_operating_cents: 900,
      annual_operating_cents: 10800,
      one_time_cents: 0,
      first_year_total_cents: 10800,
      active_item_count: 3,
    },
    funding_goal: {
      period: 'annual',
      target_cents: 10800,
      received_cents: 7200,
      remaining_cents: 3600,
      progress_percent: 67,
      raw_percent: 67,
      label: '2026 Annual Archive Hosting Goal',
      as_of_date: '2026-04-01',
    },
    updated_at: '2026-04-01T12:00:00Z',
  },

  observabilityAdminStats: {
    generated_at: '2026-04-12T18:00:00Z',
    window: '30d',
    privacy_mode: 'aggregate-cookie-free',
    public_badges_enabled: true,
    bundle_revision: 12,
    workers_observability_paired: true,
    totals: {
      views_7d: 148,
      views_30d: 612,
      views_all_time: 2490,
    },
    cache: {
      hits: 510,
      misses: 28,
      not_modified: 74,
      total_requests: 612,
      hit_ratio: 0.954,
    },
    daily_trend: [
      { day_utc: '2026-04-06', views: 18 },
      { day_utc: '2026-04-07', views: 22 },
      { day_utc: '2026-04-08', views: 27 },
      { day_utc: '2026-04-09', views: 19 },
      { day_utc: '2026-04-10', views: 25 },
      { day_utc: '2026-04-11', views: 21 },
      { day_utc: '2026-04-12', views: 16 },
    ],
    top_pages: [
      {
        route_key: '/person/abraham-lincoln-1809',
        entity_kind: 'person',
        entity_slug: 'abraham-lincoln-1809',
        title: 'Abraham Lincoln',
        views: 194,
      },
      {
        route_key: '/place/springfield-illinois',
        entity_kind: 'place',
        entity_slug: 'springfield-illinois',
        title: 'Springfield, Illinois',
        views: 112,
      },
      {
        route_key: '/person/mary-ann-todd-lincoln',
        entity_kind: 'person',
        entity_slug: 'mary-ann-todd-lincoln',
        title: 'Mary Ann Todd Lincoln',
        views: 89,
      },
      {
        route_key: '/tree',
        entity_kind: 'route',
        entity_slug: null,
        title: 'Family Tree',
        views: 74,
      },
    ],
    top_by_kind: {
      people: [
        {
          route_key: '/person/abraham-lincoln-1809',
          entity_kind: 'person',
          entity_slug: 'abraham-lincoln-1809',
          title: 'Abraham Lincoln',
          views: 194,
        },
        {
          route_key: '/person/mary-ann-todd-lincoln',
          entity_kind: 'person',
          entity_slug: 'mary-ann-todd-lincoln',
          title: 'Mary Ann Todd Lincoln',
          views: 89,
        },
      ],
      places: [
        {
          route_key: '/place/springfield-illinois',
          entity_kind: 'place',
          entity_slug: 'springfield-illinois',
          title: 'Springfield, Illinois',
          views: 112,
        },
      ],
      narratives: [],
    },
  },

  siteUpdates: {
    current_version: CURRENT_VERSION,
    deployment_mode: 'live_server',
    supports_live_apply: true,
    github_writeback_required: false,
    release_feed_origin: 'https://github.com/Tiberriver256/kinloom',
    last_checked_at: '2026-04-12T17:45:00Z',
    available_release: {
      version: NEXT_MINOR_VERSION,
      tag: `v${NEXT_MINOR_VERSION}`,
      bump_kind: 'minor',
      published_at: '2026-04-12T12:00:00Z',
      summary: 'Adds recipe box print formatting improvements and faster book PDF typesetting.',
      highlights: [
        'Two-column printable recipe cards with automatic ingredient scaling.',
        'Improved cover spine calculations for multi-volume family books.',
      ],
      release_url: `https://github.com/Tiberriver256/kinloom/releases/tag/v${NEXT_MINOR_VERSION}`,
      provenance_url: 'https://github.com/Tiberriver256/kinloom/attestations',
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      requires_migrations: [],
      breaking_notes: null,
    },
    preflight_checks: [
      {
        id: 'db_migrations',
        label: 'Database schema compatibility',
        status: 'pass',
        detail: 'Schema v18 ready',
      },
      {
        id: 'backup_storage',
        label: 'R2 pre-update checkpoint storage',
        status: 'pass',
        detail: 'R2 bucket ready for pre-update version checkpoints',
      },
      {
        id: 'health_probe',
        label: 'Post-update health check endpoint',
        status: 'pass',
        detail: 'Configured and verified',
      },
    ],
    policy: {
      mode: 'patch_only',
      channel: 'stable',
      auto_backup_before_update: true,
      auto_rollback_on_health_failure: true,
      maintenance_window_utc: '03:00-05:00',
      updated_at: '2026-04-01T03:00:00Z',
      updated_by: 'Sidney Jones',
    },
    checkpoints: [
      {
        checkpoint_id: `chk_20260401_${PREVIOUS_MINOR_VERSION.replaceAll('.', '_')}`,
        created_at: '2026-04-01T03:15:00Z',
        created_by: 'Sidney Jones',
        from_version: PREVIOUS_MINOR_VERSION,
        target_version: CURRENT_VERSION,
        head_revision_id: 12,
        entity_count: 142,
        schema_migration_level: '0018_family_recipes',
        backup_ref: 'backups/2026-04-01-r12.json.gz',
        d1_bookmark: null,
        note: null,
      },
    ],
    recent_runs: [],
    pending_migrations: [],
  },

  pluginSettings: [
    {
      plugin_id: 'kinloom-mcp-server',
      plugin_name: 'AI Assistants (Remote MCP)',
      plugin_version: CURRENT_VERSION,
      status: 'active',
      updated_at: '2026-04-10T14:00:00Z',
      schema: {
        title: 'AI Assistants (Remote MCP)',
        description: 'Allow read-only AI assistants to answer questions about deceased historical records.',
        sections: [
          {
            id: 'access',
            title: 'Assistant Access Controls',
            fields: [
              { key: 'enabled', label: 'Enable AI Assistant Connection (/mcp)', type: 'boolean' },
              {
                key: 'oauth_enabled',
                label: 'Enable Built-In OAuth 2.1 Sign-In (Recommended)',
                type: 'boolean',
              },
              { key: 'rate_limit_rpm', label: 'Rate Limit (Requests per Minute)', type: 'number' },
            ],
          },
        ],
      },
      values: {
        enabled: true,
        oauth_enabled: true,
        rate_limit_rpm: 60,
      },
      readonly_values: {},
      secrets: {},
    },
    {
      plugin_id: 'kinloom-weekly-digest',
      plugin_name: 'Weekly Family Updates Email',
      plugin_version: CURRENT_VERSION,
      status: 'active',
      updated_at: '2026-04-11T09:00:00Z',
      schema: {
        title: 'Weekly Family Updates Email',
        description: 'Schedule calm weekly email summaries of newly added family records and photos.',
        sections: [
          {
            id: 'schedule',
            title: 'Schedule & Delivery',
            fields: [
              { key: 'enabled', label: 'Enable Weekly Updates Email', type: 'boolean' },
              { key: 'timezone', label: 'Schedule timezone (IANA)', type: 'string' },
              { key: 'delivery_day', label: 'Delivery day', type: 'string' },
              { key: 'delivery_hour', label: 'Delivery hour (0-23)', type: 'number' },
              { key: 'delivery_provider', label: 'Delivery provider', type: 'string' },
              { key: 'sender_name', label: 'Sender display name', type: 'string' },
              { key: 'sender_email', label: 'Sender email address', type: 'string' },
              { key: 'resend_api_key', label: 'Resend API key (write-only fallback)', type: 'secret' },
            ],
          },
        ],
      },
      values: {
        enabled: true,
        timezone: 'America/New_York',
        delivery_day: 'sunday',
        delivery_hour: 9,
        delivery_provider: 'resend',
        sender_name: 'Lincoln & Todd Archive Updates',
        sender_email: 'updates@archive.example.org',
      },
      readonly_values: {},
      secrets: {
        resend_api_key: { configured: true, updated_at: '2026-04-01T10:00:00Z' },
      },
    },
  ],

  systemDiagnostics: {
    generated_at: '2026-04-12T18:15:00Z',
    versions: {
      core_version: CURRENT_VERSION,
      server_version: CURRENT_VERSION,
      worker_version: CURRENT_VERSION,
      build_commit_sha: 'a4f9c21d8b3e6019',
      build_timestamp: '2026-04-10T14:22:00Z',
      schema_migration_level: '0018_family_recipes',
    },
    runtime: {
      platform: 'cloudflare-workers',
      node_version: null,
      workers_compatibility_date: '2026-03-01',
      adapters: {
        repository: 'd1-sqlite',
        bundle_cache: 'r2-object-cache',
        media_store: 'r2-media',
        email_sender: 'resend',
        auth_provider_configured: true,
        auth_provider_id: 'google',
        pronunciation_generator: 'gemini-tts',
        pronunciation_lexicon_store: 'd1-sqlite',
      },
    },
    config: {
      mode: 'private',
      read_only_demo: false,
      auth_methods: {
        google_oauth: true,
        magic_link: true,
        invite_links: true,
        agent_tokens: true,
      },
      observability: {
        enabled: true,
        server_timing: true,
        security_telemetry: true,
        web_analytics: false,
      },
      wiki: {
        allow_talk: true,
        allow_watchlists: true,
        max_upload_bytes: 10_485_760,
      },
      privacy: {
        living_cutoff_years: 101,
        private_mode_shows_birth_year: true,
        strip_living_portraits: true,
        strip_living_residence_spans: true,
        mark_gedcom_living_confidential: true,
      },
    },
    archive: {
      head_revision_id: 12,
      bundle_cache_status: 'hit',
      counts: {
        people_deceased: 34,
        people_living: 4,
        events: 58,
        places: 18,
        sources: 24,
        media: 22,
        narratives: 5,
      },
    },
    health_checks: [
      { name: 'repository', status: 'pass', latency_ms: 4.2, detail: 'Read/write OK' },
      { name: 'media_store', status: 'pass', latency_ms: 11.8, detail: 'Bucket reachable' },
      { name: 'bundle_cache', status: 'pass', latency_ms: 2.1, detail: 'Revision r12 cached' },
    ],
    plugins: [
      {
        id: 'kinloom-mcp-server',
        name: 'AI Assistants (Remote MCP)',
        surface: 'server',
        version: CURRENT_VERSION,
        status: 'active',
        route_count: 1,
        hooks: ['http'],
        detail: 'OAuth 2.1 enabled',
      },
      {
        id: 'kinloom-book-publishing',
        name: 'Archival Book Publishing',
        surface: 'server',
        version: CURRENT_VERSION,
        status: 'active',
        route_count: 6,
        hooks: ['http'],
        detail: 'Typst renderer active',
      },
    ],
    recent_errors: [],
  },
};

export const PHASE4_SCREENSHOT_SPECS = [
  // --- Part 4: Optional archive features (#36-#44) ---
  {
    pageNumber: 36,
    id: 'spoken-biographies',
    filename: 'spoken-biographies.png',
    mode: 'static',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: '[data-testid="narrative-audio-margin-bar"]',
    alt: "Abraham Lincoln's Person Profile showing the Listen to Biography audio margin bar with Editor's Notes jump control and persistent bottom player",
    prepare: async (page) => {
      const bar = page.locator('[data-testid="narrative-audio-margin-bar"]').first();
      await bar.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 37,
    id: 'podcast-subscription',
    filename: 'podcast-subscription.png',
    mode: 'editor-plugins',
    route: '/person/abraham-lincoln-1809',
    waitForSelector: '[data-testid="narrative-audio-podcast-btn"]',
    alt: 'Subscribe to Family Podcast modal showing Episode Categories checkboxes, Personal Subscription Link, Show QR Code, Open in Podcast App, and Create New Link controls',
    prepare: async (page) => {
      await page.locator('[data-testid="narrative-audio-podcast-btn"]').first().click();
      await page.waitForSelector('[data-testid="subscribe-podcast-modal"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('button:has-text("Create New Link")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('[data-testid="qr-code-toggle"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 38,
    id: 'family-book',
    filename: 'family-book.png',
    mode: 'editor-plugins',
    route: '/books',
    waitForSelector: '[data-testid="member-book-download-page"]',
    alt: 'Family Book page showing Edition Format options for Portrait PDF, Landscape PDF, and Kindle EPUB alongside Read in browser and download controls',
    prepare: async (page) => {
      await page.waitForSelector('[data-testid="member-book-format-group"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 39,
    id: 'family-stories',
    filename: 'family-stories.png',
    mode: 'editor-plugins',
    route: '/stories',
    waitForSelector: 'h1:has-text("Family Stories")',
    alt: 'Family Stories shelf showing All Formats, Documentary, Scroll Story, and Journey Map filters, story search input, and published Lincoln family story cards',
    prepare: async (page) => {
      await page.waitForSelector('text=From Hardin County to Springfield', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 40,
    id: 'family-recipe-box',
    filename: 'family-recipe-box.png',
    mode: 'editor-plugins',
    route: '/recipes',
    waitForSelector: 'h1:has-text("Family Recipe Box")',
    alt: 'Family Recipe Box catalog showing All Recipes and My Favorites tabs, Course and Ancestor filters, and heirloom recipe cards',
    prepare: async (page) => {
      await page.waitForSelector('text=White Almond Celebration Cake', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 41,
    id: 'add-and-edit-recipes',
    filename: 'add-and-edit-recipes.png',
    mode: 'editor-plugins',
    route: '/recipes/new',
    waitForSelector: 'h1:has-text("Add Family Recipe")',
    alt: 'Add Family Recipe editor showing Recipe Details, Timing Yield and Provenance, Attributed Ancestor search, and structured Ingredients fields',
    prepare: async (page) => {
      await page.getByLabel(/^Title/).fill('White Almond Celebration Cake');
      await page.getByLabel('Course').selectOption('dessert');
      await page.getByLabel('Source Era').fill('about 1850s');
      await page.waitForTimeout(250);
    },
  },
  // Page #42 (weekly-family-updates.mdx): screenshot: null (WeeklyDigestOptInBanner is standalone, not mounted in KinloomApp yet)
  {
    pageNumber: 43,
    id: 'operating-costs-and-support',
    filename: 'operating-costs-and-support.png',
    mode: 'editor-plugins',
    route: '/support',
    waitForSelector: '[data-testid="open-finance-support-page"]',
    alt: 'Archive support page showing Monthly Operating Cost, Annual Operating Cost, funding goal progress, external support platforms, and Transparent Operating Cost Breakdown',
    prepare: async (page) => {
      await page.waitForSelector('[data-testid="open-finance-ledger"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 44,
    id: 'ai-assistants',
    filename: 'ai-assistants.png',
    mode: 'editor-plugins',
    route: '/ai-assistants',
    waitForSelector: 'h1:has-text("Use This Archive with an AI Assistant")',
    alt: 'Use This Archive with an AI Assistant page showing the Archive Connection Address, access mode notice, and Claude, ChatGPT, Grok, Meta Muse, and Gemini CLI tabs',
    prepare: async (page) => {
      await page.waitForSelector('button:has-text("Copy Address")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },

  // --- Part 5: Managing your archive (#46-#55; #45 admin-members-and-roles.png already exists) ---
  {
    pageNumber: 46,
    id: 'admin-invite-links',
    filename: 'admin-invite-links.png',
    mode: 'admin-plugins',
    route: '/admin#invites',
    waitForSelector: '#admin-invites-heading',
    alt: 'Site Administration People & Access tab scrolled to Family Invite Links showing the Invite label form, Expires days input, and active invite table',
    prepare: async (page) => {
      await page.locator('#invites').scrollIntoViewIfNeeded();
      await page.waitForSelector('button:has-text("Generate Invite Link")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 47,
    id: 'admin-access-tokens',
    filename: 'admin-access-tokens.png',
    mode: 'admin-plugins',
    route: '/admin#agent-tokens',
    waitForSelector: '#admin-tokens-heading',
    alt: 'Site Administration People & Access tab scrolled to Access Tokens showing Token label, Permission scope selector, and active token roster table',
    prepare: async (page) => {
      await page.locator('#agent-tokens').scrollIntoViewIfNeeded();
      await page.waitForSelector('button:has-text("Create Token")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 48,
    id: 'admin-updates-and-backups',
    filename: 'admin-updates-and-backups.png',
    mode: 'admin-plugins',
    route: '/admin?tab=updates',
    viewport: { width: 1280, height: 1320 },
    waitForSelector: '[data-testid="site-updates-section"]',
    alt: 'Site Administration Updates & Backups tab showing Check for Updates, Automatic Update Policy options, and Version Checkpoints & Rollback table',
    prepare: async (page) => {
      await page.waitForSelector('[data-testid="site-updates-policy-card"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForSelector('#admin-checkpoints-heading', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 49,
    id: 'admin-optional-features',
    filename: 'admin-optional-features.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="admin-plugin-settings"]',
    alt: 'Site Administration Plugins & Publishing tab showing configurable extension cards, switches, write-only secret controls, and Save Settings actions',
    prepare: async (page) => {
      await page.waitForSelector('[data-testid="plugin-settings-card-kinloom-mcp-server"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 50,
    id: 'admin-build-family-books',
    filename: 'admin-build-family-books.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="admin-book-publishing-panel"]',
    alt: 'Archival Hardcover Book Publishing admin panel showing readiness cards, Automatic Book Publishing schedule controls, prepress options, and Live Prepress Spread preview',
    prepare: async (page) => {
      const panel = page.locator('[data-testid="admin-book-publishing-panel"]');
      await panel.scrollIntoViewIfNeeded();
      await page.waitForSelector('[data-testid="bp-spread-previewer"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 51,
    id: 'admin-order-printed-books',
    filename: 'admin-order-printed-books.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="bp-estimate-btn"]',
    alt: 'Archival Hardcover Book Publishing Section 2 and Section 3 showing shipping address fields, Estimate Print & Shipping Cost quote breakdown, and Print Job Status Tracker',
    prepare: async (page) => {
      const orderBtn = page.locator('[data-testid="bp-estimate-btn"]');
      await orderBtn.scrollIntoViewIfNeeded();
      await page.getByLabel('Recipient Name').fill('Sidney Jones');
      await page.getByLabel('Street Address').fill('100 Archival Way');
      await page.getByLabel('City').fill('Springfield');
      await page.getByLabel('State / Region').fill('IL');
      await page.getByLabel('Postal Code').fill('62701');
      await page.getByLabel('Phone Number').fill('555-0100');
      await orderBtn.click();
      await page.waitForSelector('[data-testid="bp-quote-summary"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 52,
    id: 'admin-weekly-updates',
    filename: 'admin-weekly-updates.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="plugin-settings-card-kinloom-weekly-digest"]',
    alt: 'Site Administration Plugins & Publishing tab showing Weekly Family Updates Email schedule, delivery provider, sender settings, and secret controls',
    prepare: async (page) => {
      const card = page.locator('[data-testid="plugin-settings-card-kinloom-weekly-digest"]');
      await card.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 53,
    id: 'admin-operating-costs',
    filename: 'admin-operating-costs.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="admin-open-finance-panel"]',
    alt: 'Open Finance & Donations Ledger admin panel showing Visibility & Messaging switches, Donation Platforms list, and Operating Cost Breakdown items',
    prepare: async (page) => {
      const panel = page.locator('[data-testid="admin-open-finance-panel"]');
      await panel.scrollIntoViewIfNeeded();
      await page.waitForSelector('[data-testid="admin-of-monthly-preview"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 54,
    id: 'admin-page-visit-stats',
    filename: 'admin-page-visit-stats.png',
    mode: 'admin-plugins',
    route: '/admin?tab=plugins',
    waitForSelector: '[data-testid="admin-observability-stats"]',
    alt: 'Archive Traffic & Page Visit Stats admin panel showing 7 Days, 30 Days, and All Time window controls, KPI cards, Daily Visit Trend chart, and Top Visited Pages table',
    prepare: async (page) => {
      const panel = page.locator('[data-testid="admin-observability-stats"]');
      await panel.scrollIntoViewIfNeeded();
      await page.waitForSelector('[data-testid="obs-daily-trend-chart"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
  {
    pageNumber: 55,
    id: 'admin-diagnostics-and-docs',
    filename: 'admin-diagnostics-and-docs.png',
    mode: 'admin-plugins',
    route: '/admin?tab=system',
    waitForSelector: '[data-testid="admin-system-diagnostics"]',
    alt: 'Site Administration Diagnostics & Docs tab showing Core Application Settings & Diagnostics summary cards, Copy Diagnostics for GitHub Issue, and Live Health Checks',
    prepare: async (page) => {
      await page.waitForSelector('button:has-text("Copy Diagnostics for GitHub Issue")', {
        state: 'visible',
        timeout: 10_000,
      });
      await page.waitForTimeout(250);
    },
  },
];

/**
 * Helper to register Phase 4 mock HTTP API routes inside `startDemoCaptureServer`.
 * Returns `true` if handled, `false` otherwise.
 */
export function handlePhase4MockApi(pathname, req, res, sendJson) {
  if (pathname === '/api/podcast/token' || pathname === '/api/podcast/token/rotate') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.podcastToken);
    return true;
  }
  if (pathname === '/api/plugins/book-publishing/prebuilt') {
    sendJson(res, 404, { error: 'Prebuilt manifest not configured in demo capture' });
    return true;
  }
  if (pathname === '/api/plugins/book-publishing/member/status') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.bookMemberStatus);
    return true;
  }
  if (pathname === '/api/plugins/book-publishing/status') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.bookAdminStatus);
    return true;
  }
  if (pathname === '/api/plugins/book-publishing/estimate' && req.method === 'POST') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.bookEstimate);
    return true;
  }
  if (pathname.startsWith('/api/plugins/book-publishing/backend/')) {
    sendJson(res, 404, { error: 'Backend control plane omitted in synthetic capture' });
    return true;
  }
  if (pathname === '/stories/stories-manifest.json') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.storiesManifest);
    return true;
  }
  if (pathname === '/api/plugins/recipes') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.recipesList);
    return true;
  }
  if (pathname === '/api/open-finance/summary') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.openFinanceSummary);
    return true;
  }
  if (pathname === '/api/admin/open-finance/config') {
    const s = PHASE4_SYNTHETIC_FIXTURES.openFinanceSummary;
    sendJson(res, 200, {
      summary: s,
      config: {
        page_title: s.page_title,
        nav_label: s.nav_label,
        supporter_message: s.supporter_message,
        currency: s.currency,
        visibility: s.visibility,
        platforms: s.platforms.map((p) => ({
          platform: p.platform,
          url: p.url,
          label: p.label,
          enabled: true,
          is_primary: p.is_primary,
        })),
        cost_items: s.cost_items.map((c) => ({
          id: c.id,
          label: c.label,
          category: c.category,
          cadence: c.cadence,
          amount_cents: c.amount_cents,
          vendor: c.vendor,
          receipt_url: c.receipt_url,
          incurred_date: c.incurred_date,
          active: true,
        })),
        funding_goal: {
          enabled: true,
          period: s.funding_goal.period,
          target_cents: s.funding_goal.target_cents,
          received_cents: s.funding_goal.received_cents,
          label: s.funding_goal.label,
          as_of_date: s.funding_goal.as_of_date,
        },
      },
      updated_at: s.updated_at,
      updated_by: 'Sidney Jones',
    });
    return true;
  }
  if (pathname === '/api/admin/observability/stats') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.observabilityAdminStats);
    return true;
  }
  if (pathname === '/api/admin/updates') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.siteUpdates);
    return true;
  }
  if (pathname === '/api/admin/plugin-settings') {
    sendJson(res, 200, { plugins: PHASE4_SYNTHETIC_FIXTURES.pluginSettings });
    return true;
  }
  if (pathname === '/api/admin/system') {
    sendJson(res, 200, PHASE4_SYNTHETIC_FIXTURES.systemDiagnostics);
    return true;
  }
  if (pathname === '/api/admin/docs') {
    sendJson(res, 200, { generated_at: '2026-04-12T18:15:00Z', core_docs: [], plugin_docs: [] });
    return true;
  }
  if (pathname === '/api/admin/changelogs') {
    sendJson(res, 200, { generated_at: '2026-04-12T18:15:00Z', modules: [], plugins: [] });
    return true;
  }
  return false;
}
