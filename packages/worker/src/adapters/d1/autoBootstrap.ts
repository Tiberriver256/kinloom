import type { D1Database } from '../../types.js';
import {
  MEDIA_URL_REFERENCES_INIT_META_SQL,
  MEDIA_URL_REFERENCES_META_SQL,
  parseMediaUrlReferenceMetaRow,
} from './mediaUrlReferences.js';
import {
  PERSON_NARRATIVE_LINKS_INIT_META_SQL,
  PERSON_NARRATIVE_LINKS_META_SQL,
  parsePersonNarrativeLinksMetaRow,
} from './personNarrativeLinks.js';
import {
  PERSON_PRIVACY_INDEX_INIT_META_SQL,
  PERSON_PRIVACY_INDEX_META_SQL,
  parsePersonPrivacyIndexMetaRow,
} from './personPrivacyIndex.js';
import {
  PORTRAIT_MEDIA_LINKS_INIT_META_SQL,
  PORTRAIT_MEDIA_LINKS_META_SQL,
  parsePortraitMediaLinksMetaRow,
} from './portraitMediaLinks.js';
import {
  parseReadingSourceLinksMetaRow,
  READING_SOURCE_LINKS_INIT_META_SQL,
  READING_SOURCE_LINKS_META_SQL,
} from './readingSourceLinks.js';
import {
  ensureSiteUpdateCheckpointsWorkerVersionColumn,
  isSiteUpdateCheckpointsWorkerVersionColumnVerified,
  markSiteUpdateCheckpointsWorkerVersionColumnVerified,
  SITE_RUNTIME_CONFIG_DDL,
} from './runtimeConfigStore.js';
import { setD1SchemaCapability } from './schemaCapabilities.js';
import { ensureAdditiveColumns, ensureCachedAdditiveColumns } from './sqlHelpers.js';

const verifiedRevisionsChangesetColumnsDbs = new WeakSet<D1Database>();
const verifiedMagicLinksNextPathColumnDbs = new WeakSet<D1Database>();
const verifiedMediaUrlReferencesSchemaDbs = new WeakSet<D1Database>();
const verifiedPortraitMediaLinksSchemaDbs = new WeakSet<D1Database>();
const verifiedReadingSourceLinksSchemaDbs = new WeakSet<D1Database>();
const verifiedPersonNarrativeLinksSchemaDbs = new WeakSet<D1Database>();
const verifiedPersonPrivacyIndexSchemaDbs = new WeakSet<D1Database>();
const verifiedDiscussionsAndViewerRoleSchemaDbs = new WeakSet<D1Database>();

/**
 * Idempotent core D1 schema statements for zero-config first-boot provisioning
 * (used by 1-click "Deploy to Cloudflare" deployments before manual `kinloom migrate`).
 * Mirrors canonical migrations `0001_initial.sql` through `0024_person_privacy_and_revision_index.sql`.
 */
export const CORE_BOOTSTRAP_STATEMENTS: readonly string[] = [
  // 0001_initial.sql — core tables (+ 0011_revision_batches.sql additive columns on revisions)
  `CREATE TABLE IF NOT EXISTS entities (
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')),
    entity_id TEXT NOT NULL,
    slug TEXT,
    data_json TEXT NOT NULL,
    current_revision_id INTEGER NOT NULL,
    has_primary_source INTEGER NOT NULL DEFAULT 1,
    deleted_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
  )`,
  `CREATE TABLE IF NOT EXISTS kinship_edges (
    edge_id TEXT PRIMARY KEY,
    from_person_id TEXT NOT NULL,
    to_person_id TEXT NOT NULL,
    relation TEXT NOT NULL CHECK (relation IN ('parent', 'child', 'spouse')),
    family_xref TEXT,
    current_revision_id INTEGER NOT NULL,
    deleted_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS revisions (
    revision_id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative', 'kinship_edge')),
    entity_id TEXT NOT NULL,
    parent_revision_id INTEGER,
    action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'revert')),
    reverted_revision_id INTEGER,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent', 'system_seed')),
    summary TEXT NOT NULL,
    has_primary_source INTEGER NOT NULL,
    before_json TEXT,
    after_json TEXT,
    created_at TEXT NOT NULL,
    change_kind TEXT CHECK (change_kind IS NULL OR change_kind IN ('addition', 'story', 'research', 'fix', 'chore')),
    include_in_digest INTEGER CHECK (include_in_digest IS NULL OR include_in_digest IN (0, 1)),
    CHECK (action IN ('create', 'restore') OR parent_revision_id IS NOT NULL)
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
    added_by TEXT NOT NULL,
    added_at TEXT NOT NULL,
    last_login_at TEXT,
    calendar_token_nonce INTEGER NOT NULL DEFAULT 1,
    podcast_token_nonce INTEGER NOT NULL DEFAULT 1,
    research_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_email_opt_out IN (0, 1))
  )`,
  `CREATE TABLE IF NOT EXISTS invites (
    token TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    uses INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS magic_links (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    invite_token TEXT,
    next_path TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS agent_tokens (
    token_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    label TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'write_batch' CHECK (scope IN ('write_batch', 'read_backup')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS talk_comments (
    comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative', 'kinship_edge')),
    entity_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    body_md TEXT NOT NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS watchlists (
    email TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (email, entity_type, entity_id)
  )`,
  // 0001_initial.sql — secondary indexes
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_entities_active_slug
    ON entities (entity_type, slug)
    WHERE slug IS NOT NULL AND deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_entities_active_type
    ON entities (entity_type, entity_id)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_entity_history
    ON revisions (entity_type, entity_id, revision_id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_batch_lookup
    ON revisions (batch_id, revision_id DESC)
    WHERE batch_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_author_type_recent
    ON revisions (author_type, revision_id DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_kinship_active_edge
    ON kinship_edges (from_person_id, to_person_id, relation)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_kinship_to_person
    ON kinship_edges (to_person_id)
    WHERE deleted_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tokens_hash
    ON agent_tokens (token_hash)
    WHERE revoked_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_talk_comments_entity
    ON talk_comments (entity_type, entity_id, comment_id ASC)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_magic_links_email_expires
    ON magic_links (email, expires_at DESC)`,
  // 0002_pronunciations.sql + 0003_pronunciation_provenance.sql
  `CREATE TABLE IF NOT EXISTS pronunciation_lexicon (
    term TEXT PRIMARY KEY,
    phonetic TEXT,
    ipa TEXT,
    language TEXT,
    audio_url TEXT,
    note TEXT,
    updated_by TEXT,
    updated_at TEXT NOT NULL,
    source_url TEXT,
    source_label TEXT,
    region TEXT,
    variants_json TEXT
  )`,
  // 0004_plugin_settings.sql
  `CREATE TABLE IF NOT EXISTS plugin_settings (
    plugin_id TEXT PRIMARY KEY,
    values_json TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS plugin_setting_secrets (
    plugin_id TEXT NOT NULL,
    field_key TEXT NOT NULL,
    secret_value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, field_key)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_plugin_setting_secrets_plugin_id
    ON plugin_setting_secrets (plugin_id)`,
  // 0005_page_visit_stats.sql
  `CREATE TABLE IF NOT EXISTS page_visit_daily (
    route_key TEXT NOT NULL,
    entity_kind TEXT NOT NULL,
    entity_slug TEXT,
    day_utc TEXT NOT NULL,
    views INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (route_key, day_utc)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_page_visit_daily_day_utc
    ON page_visit_daily (day_utc)`,
  `CREATE INDEX IF NOT EXISTS idx_page_visit_daily_kind_day
    ON page_visit_daily (entity_kind, day_utc)`,
  `CREATE TABLE IF NOT EXISTS observability_cache_daily (
    day_utc TEXT NOT NULL PRIMARY KEY,
    hits INTEGER NOT NULL DEFAULT 0,
    misses INTEGER NOT NULL DEFAULT 0,
    not_modified INTEGER NOT NULL DEFAULT 0
  )`,
  // 0006_plugin_migrations.sql
  `CREATE TABLE IF NOT EXISTS plugin_migrations (
    plugin_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    migration_id TEXT NOT NULL,
    checksum_sha256 TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (plugin_id, version)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_plugin_migrations_namespace
    ON plugin_migrations (namespace, version DESC)`,
  // 0007_steward_reviews.sql
  `CREATE TABLE IF NOT EXISTS steward_reviews (
    target_kind TEXT NOT NULL CHECK (target_kind IN ('revision', 'batch')),
    target_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    reviewer_name TEXT NOT NULL,
    note TEXT,
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (target_kind, target_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_steward_reviews_reviewed_at
    ON steward_reviews (reviewed_at DESC)`,
  // 0008_user_onboarding.sql
  `CREATE TABLE IF NOT EXISTS user_onboarding_state (
    email TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL DEFAULT 1,
    checklist_visibility TEXT NOT NULL DEFAULT 'open'
      CHECK (checklist_visibility IN ('open', 'collapsed', 'dismissed')),
    first_login_pending INTEGER NOT NULL DEFAULT 0 CHECK (first_login_pending IN (0, 1)),
    completed_step_ids_json TEXT NOT NULL DEFAULT '[]',
    skipped_step_ids_json TEXT NOT NULL DEFAULT '[]',
    completed_chapter_ids_json TEXT NOT NULL DEFAULT '[]',
    tutorial_modal_dismissed_at TEXT,
    checklist_dismissed_at TEXT,
    last_seen_version TEXT,
    updated_at TEXT NOT NULL
  )`,
  // 0009_site_updates.sql
  `CREATE TABLE IF NOT EXISTS site_update_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    mode TEXT NOT NULL DEFAULT 'patch_only',
    channel TEXT NOT NULL DEFAULT 'stable',
    auto_backup_before_update INTEGER NOT NULL DEFAULT 1,
    auto_rollback_on_health_failure INTEGER NOT NULL DEFAULT 1,
    maintenance_window_utc TEXT,
    updated_at TEXT,
    updated_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS site_update_checkpoints (
    checkpoint_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    from_version TEXT NOT NULL,
    target_version TEXT NOT NULL,
    head_revision_id INTEGER NOT NULL,
    entity_count INTEGER NOT NULL,
    schema_migration_level TEXT,
    backup_ref TEXT NOT NULL,
    d1_bookmark TEXT,
    worker_version_id TEXT,
    note TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS site_update_runs (
    run_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    from_version TEXT NOT NULL,
    to_version TEXT NOT NULL,
    triggered_by TEXT NOT NULL,
    trigger_source TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    checkpoint_id TEXT,
    error_message TEXT,
    steps_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_site_update_checkpoints_created_at
    ON site_update_checkpoints (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_site_update_runs_started_at
    ON site_update_runs (started_at DESC)`,
  // 0010_site_update_runtime.sql
  SITE_RUNTIME_CONFIG_DDL,
  // 0011_revision_batches.sql
  `CREATE TABLE IF NOT EXISTS revision_batches (
    batch_id TEXT PRIMARY KEY,
    batch_group_id TEXT,
    change_kind TEXT NOT NULL CHECK (
      change_kind IN ('addition', 'story', 'research', 'fix', 'chore')
    ),
    title TEXT NOT NULL,
    notes TEXT,
    include_in_digest INTEGER NOT NULL DEFAULT 1 CHECK (include_in_digest IN (0, 1)),
    revision_count INTEGER NOT NULL DEFAULT 0,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_type TEXT NOT NULL CHECK (author_type IN ('human', 'agent', 'system_seed')),
    reverted_at TEXT,
    updated_at TEXT,
    updated_by TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_revision_batches_created
    ON revision_batches (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_revision_batches_digest_window
    ON revision_batches (include_in_digest, created_at DESC)
    WHERE reverted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_revision_batches_group
    ON revision_batches (batch_group_id)
    WHERE batch_group_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_standalone_created
    ON revisions (created_at DESC)
    WHERE batch_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_created_at
    ON revisions (created_at DESC, revision_id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_revisions_reverted_target
    ON revisions (reverted_revision_id)
    WHERE reverted_revision_id IS NOT NULL`,
  // 0014_revisions_type_rev_index.sql
  `CREATE INDEX IF NOT EXISTS idx_revisions_type_rev_entity
    ON revisions (entity_type, revision_id, entity_id)`,
  // 0021_revisions_change_kind_index.sql
  `CREATE INDEX IF NOT EXISTS idx_revisions_change_kind_recent
    ON revisions (change_kind, revision_id DESC)
    WHERE change_kind IS NOT NULL`,
  // Index entity_id-only revision lookups (e.g. MCP list_revisions without entity_type)
  `CREATE INDEX IF NOT EXISTS idx_revisions_entity_id
    ON revisions (entity_id, revision_id DESC)`,
  // 0015_media_url_references.sql
  `CREATE TABLE IF NOT EXISTS media_url_references (
    media_url TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (
      source_kind IN (
        'person_portrait',
        'media_person',
        'media_event',
        'media_malformed',
        'event_person',
        'event_malformed'
      )
    ),
    entity_id TEXT NOT NULL,
    linked_person_id TEXT,
    linked_event_id TEXT,
    is_malformed INTEGER NOT NULL DEFAULT 0 CHECK (is_malformed IN (0, 1))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_media_url_references_dedupe
    ON media_url_references (
      media_url,
      source_kind,
      entity_id,
      COALESCE(linked_person_id, ''),
      COALESCE(linked_event_id, ''),
      is_malformed
    )`,
  `CREATE INDEX IF NOT EXISTS idx_media_url_references_url
    ON media_url_references (media_url)`,
  `CREATE TABLE IF NOT EXISTS media_url_references_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_type TEXT,
    entity_cursor_id TEXT
  )`,
  // 0017_discussion_threads_and_viewer_role.sql
  `CREATE TABLE IF NOT EXISTS discussion_threads (
    thread_id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL CHECK (
      entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')
    ),
    entity_id TEXT NOT NULL,
    revision_id INTEGER NOT NULL,
    anchor_kind TEXT NOT NULL CHECK (
      anchor_kind IN ('text_quote', 'media_region', 'whole_entity')
    ),
    anchor_json TEXT NOT NULL,
    thread_kind TEXT NOT NULL DEFAULT 'comment' CHECK (
      thread_kind IN ('comment', 'research_request')
    ),
    status TEXT NOT NULL DEFAULT 'open' CHECK (
      status IN ('open', 'in_progress', 'answered', 'resolved', 'declined')
    ),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    notify_on_complete INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_complete IN (0, 1)),
    claimed_by_email TEXT,
    claimed_by_name TEXT,
    resolution_summary TEXT,
    linked_sources_json TEXT NOT NULL DEFAULT '[]',
    completion_email_sent_at TEXT,
    completion_email_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS discussion_comments (
    comment_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES discussion_threads(thread_id),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL CHECK (author_role IN ('viewer', 'editor', 'admin')),
    body_md TEXT NOT NULL,
    is_resolution INTEGER NOT NULL DEFAULT 0 CHECK (is_resolution IN (0, 1)),
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_entity
    ON discussion_threads (entity_type, entity_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_research_queue
    ON discussion_threads (thread_kind, status, created_at DESC)
    WHERE deleted_at IS NULL AND thread_kind = 'research_request'`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_thread
    ON discussion_comments (thread_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  // 0020_discussion_comments_author_created_index.sql
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_author_created
    ON discussion_comments (author_id, created_at)`,
  // 0018_portrait_media_links.sql
  `CREATE TABLE IF NOT EXISTS portrait_media_links (
    person_id TEXT NOT NULL,
    media_entity_id TEXT NOT NULL,
    PRIMARY KEY (person_id, media_entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_portrait_media_links_media
    ON portrait_media_links (media_entity_id)`,
  `CREATE TABLE IF NOT EXISTS portrait_media_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_id TEXT
  )`,
  // 0022_reading_source_links.sql
  `CREATE TABLE IF NOT EXISTS reading_source_links (
    source_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('event', 'media', 'narrative')),
    entity_id TEXT NOT NULL,
    PRIMARY KEY (source_id, entity_type, entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reading_source_links_entity
    ON reading_source_links (entity_type, entity_id)`,
  `CREATE TABLE IF NOT EXISTS reading_source_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_type TEXT,
    entity_cursor_id TEXT
  )`,
  // 0023_personal_share_email_log.sql
  `CREATE TABLE IF NOT EXISTS personal_share_email_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_email TEXT NOT NULL,
    sent_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_personal_share_email_log_sender_sent_at
    ON personal_share_email_log (sender_email, sent_at DESC)`,
  // Indexed person -> narrative link projection table and backfill watermark
  `CREATE TABLE IF NOT EXISTS person_narrative_links (
    person_id TEXT NOT NULL,
    narrative_entity_id TEXT NOT NULL,
    PRIMARY KEY (person_id, narrative_entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_person_narrative_links_narrative
    ON person_narrative_links (narrative_entity_id)`,
  `CREATE TABLE IF NOT EXISTS person_narrative_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_id TEXT
  )`,
  // 0024_person_privacy_and_revision_index.sql
  `CREATE TABLE IF NOT EXISTS person_privacy_index (
    entity_id TEXT PRIMARY KEY,
    is_living INTEGER NOT NULL CHECK (is_living IN (0, 1)),
    has_death_date INTEGER NOT NULL CHECK (has_death_date IN (0, 1)),
    birth_year INTEGER,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_person_privacy_living_cutoff
    ON person_privacy_index (is_living, has_death_date, birth_year, entity_id)`,
  `CREATE TABLE IF NOT EXISTS person_privacy_index_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL
  )`,
];

export interface AutoBootstrapResult {
  readonly bootstrapped: boolean;
  readonly statementsExecuted: number;
}

/**
 * Idempotently ensures additive `change_kind` and `include_in_digest` columns exist on `revisions`
 * for sites upgrading from pre-`0011_revision_batches.sql` schemas.
 */
export async function ensureRevisionsChangesetColumns(db: D1Database): Promise<boolean> {
  return ensureCachedAdditiveColumns(
    db,
    verifiedRevisionsChangesetColumnsDbs,
    'revisions',
    [
      {
        name: 'change_kind',
        alterSql:
          "ALTER TABLE revisions ADD COLUMN change_kind TEXT CHECK (change_kind IS NULL OR change_kind IN ('addition', 'story', 'research', 'fix', 'chore'))",
      },
      {
        name: 'include_in_digest',
        alterSql:
          'ALTER TABLE revisions ADD COLUMN include_in_digest INTEGER CHECK (include_in_digest IS NULL OR include_in_digest IN (0, 1))',
      },
    ],
    {
      onVerified: (verifiedDb) => {
        setD1SchemaCapability(verifiedDb, 'changesetSchema', true);
      },
    }
  );
}

/**
 * Idempotently ensures additive `next_path` column exists on `magic_links`
 * for sites upgrading from pre-`0012_magic_link_next_path.sql` schemas.
 */
export async function ensureMagicLinksNextPathColumn(db: D1Database): Promise<boolean> {
  return ensureCachedAdditiveColumns(
    db,
    verifiedMagicLinksNextPathColumnDbs,
    'magic_links',
    [
      {
        name: 'next_path',
        alterSql: 'ALTER TABLE magic_links ADD COLUMN next_path TEXT',
      },
    ],
    {
      onVerified: (verifiedDb) => {
        setD1SchemaCapability(verifiedDb, 'magicLinksNextPath', true);
      },
    }
  );
}

const BOOTSTRAP_CORE_TABLES: readonly string[] = [
  'entities',
  'site_update_checkpoints',
  'site_runtime_config',
  'revision_batches',
];

const BOOTSTRAP_DISCUSSION_INDEXES: readonly string[] = [
  'idx_discussion_threads_entity',
  'idx_discussion_threads_research_queue',
  'idx_discussion_comments_thread',
  'idx_discussion_comments_author_created',
];

const BOOTSTRAP_PROBE_MASTER_SQL = `SELECT type, name, sql FROM sqlite_master
  WHERE (type = 'table' AND name IN (
    'entities', 'revisions', 'users', 'magic_links', 'site_update_checkpoints',
    'site_runtime_config', 'revision_batches',
    'media_url_references', 'media_url_references_meta',
    'discussion_threads', 'discussion_comments',
    'portrait_media_links', 'portrait_media_links_meta',
    'reading_source_links', 'reading_source_links_meta',
    'person_narrative_links', 'person_narrative_links_meta',
    'person_privacy_index', 'person_privacy_index_meta'
  ))
  OR (type = 'index' AND name IN (
    'idx_revisions_type_rev_entity',
    'idx_revisions_entity_id',
    'idx_revisions_change_kind_recent',
    'idx_discussion_threads_entity',
    'idx_discussion_threads_research_queue',
    'idx_discussion_comments_thread',
    'idx_discussion_comments_author_created'
  ))`;

function hasColumnInTableSql(tableSql: string | undefined, columnName: string): boolean {
  if (!tableSql) {
    return false;
  }
  const openParen = tableSql.indexOf('(');
  if (openParen < 0) {
    return false;
  }
  const body = tableSql.slice(openParen + 1);
  return new RegExp(`(?:^|[,\\s(\`"\\[])${columnName}(?:[\\s\`"\\],)]|$)`, 'i').test(body);
}

function isBootstrapWarmVerified(db: D1Database): boolean {
  return (
    isSiteUpdateCheckpointsWorkerVersionColumnVerified(db) &&
    verifiedRevisionsChangesetColumnsDbs.has(db) &&
    verifiedMagicLinksNextPathColumnDbs.has(db) &&
    verifiedUsersCalendarTokenNonceColumnDbs.has(db) &&
    verifiedUsersPodcastTokenNonceColumnDbs.has(db) &&
    verifiedRevisionsTypeRevEntityIndexDbs.has(db) &&
    verifiedRevisionsEntityIdIndexDbs.has(db) &&
    verifiedRevisionsChangeKindIndexDbs.has(db) &&
    verifiedMediaUrlReferencesSchemaDbs.has(db) &&
    verifiedDiscussionsAndViewerRoleSchemaDbs.has(db) &&
    verifiedPortraitMediaLinksSchemaDbs.has(db) &&
    verifiedReadingSourceLinksSchemaDbs.has(db) &&
    verifiedPersonNarrativeLinksSchemaDbs.has(db)
  );
}

async function runDdlStatementsBatched(db: D1Database, statements: readonly string[]): Promise<void> {
  if (typeof db.batch === 'function' && statements.length > 1) {
    await db.batch(statements.map((sql) => db.prepare(sql)));
    return;
  }
  for (const sql of statements) {
    await db.prepare(sql).run();
  }
}

async function runAllPostBootstrapEnsures(db: D1Database): Promise<void> {
  await Promise.all([
    ensureSiteUpdateCheckpointsWorkerVersionColumn(db),
    (async () => {
      await ensureRevisionsChangesetColumns(db);
      await ensureRevisionsChangeKindIndex(db);
    })(),
    ensureMagicLinksNextPathColumn(db),
    (async () => {
      await ensureUsersCalendarTokenNonceColumn(db);
      await ensureUsersPodcastTokenNonceColumn(db);
      await ensureDiscussionsAndViewerRoleSchema(db);
    })(),
    ensureRevisionsTypeRevEntityIndex(db),
    ensureRevisionsEntityIdIndex(db),
    ensureMediaUrlReferencesSchema(db),
    ensurePortraitMediaLinksSchema(db),
    ensureReadingSourceLinksSchema(db),
    ensurePersonNarrativeLinksSchema(db),
    ensurePersonPrivacyIndexSchema(db),
  ]);
}

function applyMetaCapabilitiesFromBatchRow(
  db: D1Database,
  kind: 'media' | 'portrait' | 'reading' | 'personNarrative' | 'personPrivacy',
  row: unknown
): void {
  if (kind === 'media') {
    setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded', true);
    if (parseMediaUrlReferenceMetaRow(row)?.backfillComplete) {
      setD1SchemaCapability(db, 'mediaUrlReferences', true);
    }
    verifiedMediaUrlReferencesSchemaDbs.add(db);
  } else if (kind === 'portrait') {
    setD1SchemaCapability(db, 'portraitMediaLinksTable', true);
    setD1SchemaCapability(db, 'portraitMediaLinksMetaSeeded', true);
    if (parsePortraitMediaLinksMetaRow(row)?.backfillComplete) {
      setD1SchemaCapability(db, 'portraitMediaLinks', true);
    }
    verifiedPortraitMediaLinksSchemaDbs.add(db);
  } else if (kind === 'reading') {
    setD1SchemaCapability(db, 'readingSourceLinksTable', true);
    setD1SchemaCapability(db, 'readingSourceLinksMetaSeeded', true);
    if (parseReadingSourceLinksMetaRow(row)?.backfillComplete) {
      setD1SchemaCapability(db, 'readingSourceLinks', true);
    }
    verifiedReadingSourceLinksSchemaDbs.add(db);
  } else if (kind === 'personNarrative') {
    setD1SchemaCapability(db, 'personNarrativeLinksTable', true);
    setD1SchemaCapability(db, 'personNarrativeLinksMetaSeeded', true);
    if (parsePersonNarrativeLinksMetaRow(row)?.backfillComplete) {
      setD1SchemaCapability(db, 'personNarrativeLinks', true);
    }
    verifiedPersonNarrativeLinksSchemaDbs.add(db);
  } else {
    setD1SchemaCapability(db, 'personPrivacyIndexTable', true);
    setD1SchemaCapability(db, 'personPrivacyIndexMetaSeeded', true);
    if (parsePersonPrivacyIndexMetaRow(row)?.backfillComplete) {
      setD1SchemaCapability(db, 'personPrivacyIndex', true);
    }
    verifiedPersonPrivacyIndexSchemaDbs.add(db);
  }
}

/**
 * Idempotently ensures core Kinloom D1 tables exist on first boot.
 * Fast-paths with a single sqlite_master lookup when already provisioned and warm,
 * and collapses cold-isolate schema checks and first-boot DDL into batched D1 roundtrips.
 */
export async function ensureD1SchemaBootstrapped(db: D1Database): Promise<AutoBootstrapResult> {
  if (typeof db.batch !== 'function') {
    const existing = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'site_update_checkpoints', 'site_runtime_config', 'revision_batches')"
      )
      .first<{ cnt: number }>();

    if (Number(existing?.cnt ?? 0) >= 4) {
      await runAllPostBootstrapEnsures(db);
      return { bootstrapped: false, statementsExecuted: 0 };
    }

    // Ensure pre-0011 revisions tables have change_kind before CORE_BOOTSTRAP_STATEMENTS
    // creates idx_revisions_change_kind_recent.
    await ensureRevisionsChangesetColumns(db);
    for (const sql of CORE_BOOTSTRAP_STATEMENTS) {
      await db.prepare(sql).run();
    }
    setD1SchemaCapability(db, 'stewardReviews', true);
    await runAllPostBootstrapEnsures(db);
    return { bootstrapped: true, statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length };
  }

  // Warm isolate fast-path: all schema WeakSets already verified -> single sqlite_master check.
  if (isBootstrapWarmVerified(db)) {
    const existing = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'site_update_checkpoints', 'site_runtime_config', 'revision_batches')"
      )
      .first<{ cnt: number }>();
    if (Number(existing?.cnt ?? 0) >= 4) {
      return { bootstrapped: false, statementsExecuted: 0 };
    }
  }

  // Cold isolate probe: inspect all tables, indexes, and column DDL in a single sqlite_master query
  // (SQLite updates sqlite_master.sql on ALTER TABLE ADD COLUMN, eliminating 6 PRAGMA table_info queries).
  const masterQueryRes = await db.prepare(BOOTSTRAP_PROBE_MASTER_SQL).all<unknown>();

  const masterRows = Array.isArray(masterQueryRes?.results) ? masterQueryRes.results : [];
  const tableSqlByName = new Map<string, string>();
  const indexNames = new Set<string>();
  for (const row of masterRows) {
    const rec = row as { type?: unknown; name?: unknown; sql?: unknown };
    if (rec.type === 'table' && typeof rec.name === 'string') {
      tableSqlByName.set(rec.name, typeof rec.sql === 'string' ? rec.sql : '');
    } else if (rec.type === 'index' && typeof rec.name === 'string') {
      indexNames.add(rec.name);
    }
  }

  const checkpointsSql = tableSqlByName.get('site_update_checkpoints');
  const revisionsSql = tableSqlByName.get('revisions');
  const magicLinksSql = tableSqlByName.get('magic_links');
  const usersSql = tableSqlByName.get('users') ?? '';
  const mediaMetaSql = tableSqlByName.get('media_url_references_meta');
  const portraitMetaSql = tableSqlByName.get('portrait_media_links_meta');

  let coreTableCount = 0;
  for (const name of BOOTSTRAP_CORE_TABLES) {
    if (tableSqlByName.has(name)) {
      coreTableCount += 1;
    }
  }

  if (coreTableCount >= 4) {
    const tasks: Promise<unknown>[] = [];

    if (hasColumnInTableSql(checkpointsSql, 'worker_version_id')) {
      markSiteUpdateCheckpointsWorkerVersionColumnVerified(db);
    } else {
      tasks.push(ensureSiteUpdateCheckpointsWorkerVersionColumn(db));
    }

    const hasChangesetCols =
      hasColumnInTableSql(revisionsSql, 'change_kind') &&
      hasColumnInTableSql(revisionsSql, 'include_in_digest');
    const hasChangeKindIdx = indexNames.has('idx_revisions_change_kind_recent');
    if (hasChangesetCols) {
      verifiedRevisionsChangesetColumnsDbs.add(db);
      setD1SchemaCapability(db, 'changesetSchema', true);
      if (hasChangeKindIdx) {
        verifiedRevisionsChangeKindIndexDbs.add(db);
      } else {
        tasks.push(ensureRevisionsChangeKindIndex(db));
      }
    } else {
      tasks.push(
        (async () => {
          await ensureRevisionsChangesetColumns(db);
          await ensureRevisionsChangeKindIndex(db);
        })()
      );
    }

    if (hasColumnInTableSql(magicLinksSql, 'next_path')) {
      verifiedMagicLinksNextPathColumnDbs.add(db);
      setD1SchemaCapability(db, 'magicLinksNextPath', true);
    } else {
      tasks.push(ensureMagicLinksNextPathColumn(db));
    }

    const hasCalendarNonce = hasColumnInTableSql(usersSql, 'calendar_token_nonce');
    const hasPodcastNonce = hasColumnInTableSql(usersSql, 'podcast_token_nonce');
    const discussionsReady =
      /'viewer'/i.test(usersSql) &&
      hasColumnInTableSql(usersSql, 'research_email_opt_out') &&
      tableSqlByName.has('discussion_threads') &&
      tableSqlByName.has('discussion_comments') &&
      BOOTSTRAP_DISCUSSION_INDEXES.every((idx) => indexNames.has(idx));

    if (hasCalendarNonce) {
      verifiedUsersCalendarTokenNonceColumnDbs.add(db);
    }
    if (hasPodcastNonce) {
      verifiedUsersPodcastTokenNonceColumnDbs.add(db);
    }
    if (discussionsReady) {
      verifiedDiscussionsAndViewerRoleSchemaDbs.add(db);
    }
    if (!hasCalendarNonce || !hasPodcastNonce || !discussionsReady) {
      tasks.push(
        (async () => {
          if (!hasCalendarNonce) {
            await ensureUsersCalendarTokenNonceColumn(db);
          }
          if (!hasPodcastNonce) {
            await ensureUsersPodcastTokenNonceColumn(db);
          }
          if (!discussionsReady) {
            await ensureDiscussionsAndViewerRoleSchema(db);
          }
        })()
      );
    }

    if (indexNames.has('idx_revisions_type_rev_entity')) {
      verifiedRevisionsTypeRevEntityIndexDbs.add(db);
    } else {
      tasks.push(ensureRevisionsTypeRevEntityIndex(db));
    }

    if (indexNames.has('idx_revisions_entity_id')) {
      verifiedRevisionsEntityIdIndexDbs.add(db);
    } else {
      tasks.push(ensureRevisionsEntityIdIndex(db));
    }

    // Batch read-only meta watermark SELECTs first (skipping 4 redundant INSERT OR IGNORE writes when
    // meta rows already exist; seed only any missing meta rows on demand).
    const metaSelectStmts: ReturnType<D1Database['prepare']>[] = [];
    const metaKinds: Array<{
      kind: 'media' | 'portrait' | 'reading' | 'personNarrative' | 'personPrivacy';
      selectIdx: number;
    }> = [];

    const mediaRefsReady =
      tableSqlByName.has('entities') &&
      tableSqlByName.has('revisions') &&
      tableSqlByName.has('media_url_references') &&
      tableSqlByName.has('media_url_references_meta') &&
      hasColumnInTableSql(mediaMetaSql, 'entity_cursor_type') &&
      hasColumnInTableSql(mediaMetaSql, 'entity_cursor_id');
    if (mediaRefsReady) {
      if (!verifiedMediaUrlReferencesSchemaDbs.has(db)) {
        metaKinds.push({ kind: 'media', selectIdx: metaSelectStmts.length });
        metaSelectStmts.push(db.prepare(MEDIA_URL_REFERENCES_META_SQL));
      }
    } else {
      tasks.push(ensureMediaUrlReferencesSchema(db));
    }

    const portraitLinksReady =
      tableSqlByName.has('entities') &&
      tableSqlByName.has('portrait_media_links') &&
      tableSqlByName.has('portrait_media_links_meta') &&
      hasColumnInTableSql(portraitMetaSql, 'entity_cursor_id');
    if (portraitLinksReady) {
      if (!verifiedPortraitMediaLinksSchemaDbs.has(db)) {
        metaKinds.push({ kind: 'portrait', selectIdx: metaSelectStmts.length });
        metaSelectStmts.push(db.prepare(PORTRAIT_MEDIA_LINKS_META_SQL));
      }
    } else {
      tasks.push(ensurePortraitMediaLinksSchema(db));
    }

    const readingLinksReady =
      tableSqlByName.has('entities') &&
      tableSqlByName.has('reading_source_links') &&
      tableSqlByName.has('reading_source_links_meta');
    if (readingLinksReady) {
      if (!verifiedReadingSourceLinksSchemaDbs.has(db)) {
        metaKinds.push({ kind: 'reading', selectIdx: metaSelectStmts.length });
        metaSelectStmts.push(db.prepare(READING_SOURCE_LINKS_META_SQL));
      }
    } else {
      tasks.push(ensureReadingSourceLinksSchema(db));
    }

    const personNarrativeLinksReady =
      tableSqlByName.has('entities') &&
      tableSqlByName.has('person_narrative_links') &&
      tableSqlByName.has('person_narrative_links_meta');
    if (personNarrativeLinksReady) {
      if (!verifiedPersonNarrativeLinksSchemaDbs.has(db)) {
        metaKinds.push({ kind: 'personNarrative', selectIdx: metaSelectStmts.length });
        metaSelectStmts.push(db.prepare(PERSON_NARRATIVE_LINKS_META_SQL));
      }
    } else {
      tasks.push(ensurePersonNarrativeLinksSchema(db));
    }

    const personPrivacyIndexReady =
      tableSqlByName.has('entities') &&
      tableSqlByName.has('person_privacy_index') &&
      tableSqlByName.has('person_privacy_index_meta');
    if (personPrivacyIndexReady) {
      if (!verifiedPersonPrivacyIndexSchemaDbs.has(db)) {
        metaKinds.push({ kind: 'personPrivacy', selectIdx: metaSelectStmts.length });
        metaSelectStmts.push(db.prepare(PERSON_PRIVACY_INDEX_META_SQL));
      }
    } else {
      tasks.push(ensurePersonPrivacyIndexSchema(db));
    }

    if (metaSelectStmts.length > 0) {
      tasks.push(
        (async () => {
          try {
            const metaResults = await db.batch(metaSelectStmts);
            const missingKinds: Array<
              'media' | 'portrait' | 'reading' | 'personNarrative' | 'personPrivacy'
            > = [];
            for (const entry of metaKinds) {
              const row = metaResults[entry.selectIdx]?.results?.[0] ?? null;
              if (row === null) {
                missingKinds.push(entry.kind);
              } else {
                applyMetaCapabilitiesFromBatchRow(db, entry.kind, row);
              }
            }
            if (missingKinds.length > 0) {
              const nowIso = new Date().toISOString();
              const seedStmts: ReturnType<D1Database['prepare']>[] = [];
              const seedEntries: Array<{
                kind: 'media' | 'portrait' | 'reading' | 'personNarrative' | 'personPrivacy';
                selectIdx: number;
              }> = [];
              for (const kind of missingKinds) {
                if (kind === 'media') {
                  seedStmts.push(db.prepare(MEDIA_URL_REFERENCES_INIT_META_SQL).bind(nowIso));
                  seedEntries.push({ kind, selectIdx: seedStmts.length });
                  seedStmts.push(db.prepare(MEDIA_URL_REFERENCES_META_SQL));
                } else if (kind === 'portrait') {
                  seedStmts.push(db.prepare(PORTRAIT_MEDIA_LINKS_INIT_META_SQL).bind(nowIso));
                  seedEntries.push({ kind, selectIdx: seedStmts.length });
                  seedStmts.push(db.prepare(PORTRAIT_MEDIA_LINKS_META_SQL));
                } else if (kind === 'reading') {
                  seedStmts.push(db.prepare(READING_SOURCE_LINKS_INIT_META_SQL).bind(nowIso));
                  seedEntries.push({ kind, selectIdx: seedStmts.length });
                  seedStmts.push(db.prepare(READING_SOURCE_LINKS_META_SQL));
                } else if (kind === 'personNarrative') {
                  seedStmts.push(db.prepare(PERSON_NARRATIVE_LINKS_INIT_META_SQL).bind(nowIso));
                  seedEntries.push({ kind, selectIdx: seedStmts.length });
                  seedStmts.push(db.prepare(PERSON_NARRATIVE_LINKS_META_SQL));
                } else {
                  seedStmts.push(db.prepare(PERSON_PRIVACY_INDEX_INIT_META_SQL).bind(nowIso));
                  seedEntries.push({ kind, selectIdx: seedStmts.length });
                  seedStmts.push(db.prepare(PERSON_PRIVACY_INDEX_META_SQL));
                }
              }
              const seedResults = await db.batch(seedStmts);
              for (const entry of seedEntries) {
                const row = seedResults[entry.selectIdx]?.results?.[0] ?? null;
                applyMetaCapabilitiesFromBatchRow(db, entry.kind, row);
              }
            }
          } catch {
            await Promise.all(
              metaKinds.map((entry) =>
                entry.kind === 'media'
                  ? ensureMediaUrlReferencesSchema(db)
                  : entry.kind === 'portrait'
                    ? ensurePortraitMediaLinksSchema(db)
                    : entry.kind === 'reading'
                      ? ensureReadingSourceLinksSchema(db)
                      : entry.kind === 'personNarrative'
                        ? ensurePersonNarrativeLinksSchema(db)
                        : ensurePersonPrivacyIndexSchema(db)
              )
            );
          }
        })()
      );
    }

    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
    return { bootstrapped: false, statementsExecuted: 0 };
  }

  // Fresh empty DB: provision all CORE_BOOTSTRAP_STATEMENTS + seed & read all meta watermarks in 1 batch!
  if (tableSqlByName.size === 0) {
    const nowIso = new Date().toISOString();
    const batchStmts = CORE_BOOTSTRAP_STATEMENTS.map((sql) => db.prepare(sql));
    const mediaSelectIdx = batchStmts.length + 1;
    batchStmts.push(
      db.prepare(MEDIA_URL_REFERENCES_INIT_META_SQL).bind(nowIso),
      db.prepare(MEDIA_URL_REFERENCES_META_SQL)
    );
    const portraitSelectIdx = batchStmts.length + 1;
    batchStmts.push(
      db.prepare(PORTRAIT_MEDIA_LINKS_INIT_META_SQL).bind(nowIso),
      db.prepare(PORTRAIT_MEDIA_LINKS_META_SQL)
    );
    const readingSelectIdx = batchStmts.length + 1;
    batchStmts.push(
      db.prepare(READING_SOURCE_LINKS_INIT_META_SQL).bind(nowIso),
      db.prepare(READING_SOURCE_LINKS_META_SQL)
    );
    const personNarrativeSelectIdx = batchStmts.length + 1;
    batchStmts.push(
      db.prepare(PERSON_NARRATIVE_LINKS_INIT_META_SQL).bind(nowIso),
      db.prepare(PERSON_NARRATIVE_LINKS_META_SQL)
    );
    const personPrivacySelectIdx = batchStmts.length + 1;
    batchStmts.push(
      db.prepare(PERSON_PRIVACY_INDEX_INIT_META_SQL).bind(nowIso),
      db.prepare(PERSON_PRIVACY_INDEX_META_SQL)
    );

    const results = await db.batch(batchStmts);
    setD1SchemaCapability(db, 'stewardReviews', true);
    markSiteUpdateCheckpointsWorkerVersionColumnVerified(db);
    verifiedRevisionsChangesetColumnsDbs.add(db);
    setD1SchemaCapability(db, 'changesetSchema', true);
    verifiedMagicLinksNextPathColumnDbs.add(db);
    setD1SchemaCapability(db, 'magicLinksNextPath', true);
    verifiedUsersCalendarTokenNonceColumnDbs.add(db);
    verifiedUsersPodcastTokenNonceColumnDbs.add(db);
    verifiedRevisionsTypeRevEntityIndexDbs.add(db);
    verifiedRevisionsChangeKindIndexDbs.add(db);
    verifiedDiscussionsAndViewerRoleSchemaDbs.add(db);
    applyMetaCapabilitiesFromBatchRow(db, 'media', results[mediaSelectIdx]?.results?.[0] ?? null);
    applyMetaCapabilitiesFromBatchRow(db, 'portrait', results[portraitSelectIdx]?.results?.[0] ?? null);
    applyMetaCapabilitiesFromBatchRow(db, 'reading', results[readingSelectIdx]?.results?.[0] ?? null);
    applyMetaCapabilitiesFromBatchRow(
      db,
      'personNarrative',
      results[personNarrativeSelectIdx]?.results?.[0] ?? null
    );
    applyMetaCapabilitiesFromBatchRow(
      db,
      'personPrivacy',
      results[personPrivacySelectIdx]?.results?.[0] ?? null
    );
    return { bootstrapped: true, statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length };
  }

  // Partial legacy DB: ensure pre-0011 revisions columns before CORE_BOOTSTRAP_STATEMENTS
  // creates idx_revisions_change_kind_recent, then batch core DDL and run parallel post-checks.
  if (
    tableSqlByName.has('revisions') &&
    (!hasColumnInTableSql(revisionsSql, 'change_kind') ||
      !hasColumnInTableSql(revisionsSql, 'include_in_digest'))
  ) {
    await ensureRevisionsChangesetColumns(db);
  }
  await runDdlStatementsBatched(db, CORE_BOOTSTRAP_STATEMENTS);
  setD1SchemaCapability(db, 'stewardReviews', true);
  await runAllPostBootstrapEnsures(db);
  return { bootstrapped: true, statementsExecuted: CORE_BOOTSTRAP_STATEMENTS.length };
}

const MEDIA_URL_REFERENCES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS media_url_references (
    media_url TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (
      source_kind IN (
        'person_portrait',
        'media_person',
        'media_event',
        'media_malformed',
        'event_person',
        'event_malformed'
      )
    ),
    entity_id TEXT NOT NULL,
    linked_person_id TEXT,
    linked_event_id TEXT,
    is_malformed INTEGER NOT NULL DEFAULT 0 CHECK (is_malformed IN (0, 1))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_media_url_references_dedupe
    ON media_url_references (
      media_url,
      source_kind,
      entity_id,
      COALESCE(linked_person_id, ''),
      COALESCE(linked_event_id, ''),
      is_malformed
    )`,
  `CREATE INDEX IF NOT EXISTS idx_media_url_references_url
    ON media_url_references (media_url)`,
  `CREATE TABLE IF NOT EXISTS media_url_references_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_type TEXT,
    entity_cursor_id TEXT
  )`,
  // 0017_discussion_threads_and_viewer_role.sql
  `CREATE TABLE IF NOT EXISTS discussion_threads (
    thread_id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL CHECK (
      entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')
    ),
    entity_id TEXT NOT NULL,
    revision_id INTEGER NOT NULL,
    anchor_kind TEXT NOT NULL CHECK (
      anchor_kind IN ('text_quote', 'media_region', 'whole_entity')
    ),
    anchor_json TEXT NOT NULL,
    thread_kind TEXT NOT NULL DEFAULT 'comment' CHECK (
      thread_kind IN ('comment', 'research_request')
    ),
    status TEXT NOT NULL DEFAULT 'open' CHECK (
      status IN ('open', 'in_progress', 'answered', 'resolved', 'declined')
    ),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    notify_on_complete INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_complete IN (0, 1)),
    claimed_by_email TEXT,
    claimed_by_name TEXT,
    resolution_summary TEXT,
    linked_sources_json TEXT NOT NULL DEFAULT '[]',
    completion_email_sent_at TEXT,
    completion_email_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS discussion_comments (
    comment_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES discussion_threads(thread_id),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL CHECK (author_role IN ('viewer', 'editor', 'admin')),
    body_md TEXT NOT NULL,
    is_resolution INTEGER NOT NULL DEFAULT 0 CHECK (is_resolution IN (0, 1)),
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_entity
    ON discussion_threads (entity_type, entity_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_research_queue
    ON discussion_threads (thread_kind, status, created_at DESC)
    WHERE deleted_at IS NULL AND thread_kind = 'research_request'`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_thread
    ON discussion_comments (thread_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  // 0020_discussion_comments_author_created_index.sql
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_author_created
    ON discussion_comments (author_id, created_at)`,
];

/**
 * Idempotently ensures the `media_url_references` tables, indexes, 0019 cursor columns,
 * and initial meta watermark row exist for fresh bootstraps and pre-0015/pre-0019 upgrades.
 */
export async function ensureMediaUrlReferencesSchema(db: D1Database): Promise<boolean> {
  if (verifiedMediaUrlReferencesSchemaDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'revisions', 'media_url_references', 'media_url_references_meta')"
      )
      .all<{ name?: unknown }>();
    const names = new Set((Array.isArray(info.results) ? info.results : []).map((row) => String(row.name)));
    if (!names.has('entities') || !names.has('revisions')) {
      return false;
    }
    if (!names.has('media_url_references') || !names.has('media_url_references_meta')) {
      await runDdlStatementsBatched(db, MEDIA_URL_REFERENCES_DDL);
    }
    const cursorColsReady = await ensureAdditiveColumns(db, 'media_url_references_meta', [
      {
        name: 'entity_cursor_type',
        alterSql: 'ALTER TABLE media_url_references_meta ADD COLUMN entity_cursor_type TEXT',
      },
      {
        name: 'entity_cursor_id',
        alterSql: 'ALTER TABLE media_url_references_meta ADD COLUMN entity_cursor_id TEXT',
      },
    ]);
    if (!cursorColsReady) {
      return false;
    }
    await db.prepare(MEDIA_URL_REFERENCES_INIT_META_SQL).bind(new Date().toISOString()).run();
    setD1SchemaCapability(db, 'mediaUrlReferencesTable', true);
    setD1SchemaCapability(db, 'mediaUrlReferencesMetaSeeded', true);
    const metaRow = await db.prepare(MEDIA_URL_REFERENCES_META_SQL).first<unknown>();
    const meta = parseMediaUrlReferenceMetaRow(metaRow);
    if (meta?.backfillComplete) {
      setD1SchemaCapability(db, 'mediaUrlReferences', true);
    }
    verifiedMediaUrlReferencesSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

const verifiedUsersCalendarTokenNonceColumnDbs = new WeakSet<D1Database>();
const verifiedRevisionsTypeRevEntityIndexDbs = new WeakSet<D1Database>();
const verifiedRevisionsEntityIdIndexDbs = new WeakSet<D1Database>();
const verifiedRevisionsChangeKindIndexDbs = new WeakSet<D1Database>();

/**
 * Idempotently ensures the `idx_revisions_entity_id` index exists on `revisions`
 * so entity_id-only queries (without entity_type) use an index scan instead of scanning `revisions`.
 */
export async function ensureRevisionsEntityIdIndex(db: D1Database): Promise<boolean> {
  if (verifiedRevisionsEntityIdIndexDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE (type = 'table' AND name = 'revisions') OR (type = 'index' AND name = 'idx_revisions_entity_id')"
      )
      .all<{ type?: unknown; name?: unknown }>();
    const rows = Array.isArray(info.results) ? info.results : [];
    const hasRevisionsTable = rows.some((row) => row.type === 'table' && row.name === 'revisions');
    if (!hasRevisionsTable) {
      return false;
    }
    const hasIndex = rows.some((row) => row.type === 'index' && row.name === 'idx_revisions_entity_id');
    if (!hasIndex) {
      await db
        .prepare(
          'CREATE INDEX IF NOT EXISTS idx_revisions_entity_id ON revisions (entity_id, revision_id DESC)'
        )
        .run();
    }
    verifiedRevisionsEntityIdIndexDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotently ensures the covering `idx_revisions_type_rev_entity` index exists on `revisions`
 * for sites upgrading from pre-`0014_revisions_type_rev_index.sql` schemas.
 */
export async function ensureRevisionsTypeRevEntityIndex(db: D1Database): Promise<boolean> {
  if (verifiedRevisionsTypeRevEntityIndexDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE (type = 'table' AND name = 'revisions') OR (type = 'index' AND name = 'idx_revisions_type_rev_entity')"
      )
      .all<{ type?: unknown; name?: unknown }>();
    const rows = Array.isArray(info.results) ? info.results : [];
    const hasRevisionsTable = rows.some((row) => row.type === 'table' && row.name === 'revisions');
    if (!hasRevisionsTable) {
      return false;
    }
    const hasIndex = rows.some((row) => row.type === 'index' && row.name === 'idx_revisions_type_rev_entity');
    if (!hasIndex) {
      await db
        .prepare(
          'CREATE INDEX IF NOT EXISTS idx_revisions_type_rev_entity ON revisions (entity_type, revision_id, entity_id)'
        )
        .run();
    }
    verifiedRevisionsTypeRevEntityIndexDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotently ensures the partial composite `idx_revisions_change_kind_recent` index exists on `revisions`
 * for sites upgrading from pre-`0021_revisions_change_kind_index.sql` schemas.
 */
export async function ensureRevisionsChangeKindIndex(db: D1Database): Promise<boolean> {
  if (verifiedRevisionsChangeKindIndexDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE (type = 'table' AND name = 'revisions') OR (type = 'index' AND name = 'idx_revisions_change_kind_recent')"
      )
      .all<{ type?: unknown; name?: unknown }>();
    const rows = Array.isArray(info.results) ? info.results : [];
    const hasRevisionsTable = rows.some((row) => row.type === 'table' && row.name === 'revisions');
    if (!hasRevisionsTable) {
      return false;
    }
    const hasIndex = rows.some(
      (row) => row.type === 'index' && row.name === 'idx_revisions_change_kind_recent'
    );
    if (!hasIndex) {
      await db
        .prepare(
          'CREATE INDEX IF NOT EXISTS idx_revisions_change_kind_recent ON revisions (change_kind, revision_id DESC) WHERE change_kind IS NOT NULL'
        )
        .run();
    }
    verifiedRevisionsChangeKindIndexDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

/**
 * Idempotently ensures additive `calendar_token_nonce` column exists on `users`
 * for sites upgrading from pre-`0013_user_calendar_token_nonce.sql` schemas.
 */
export async function ensureUsersCalendarTokenNonceColumn(db: D1Database): Promise<boolean> {
  return ensureCachedAdditiveColumns(db, verifiedUsersCalendarTokenNonceColumnDbs, 'users', [
    {
      name: 'calendar_token_nonce',
      alterSql: 'ALTER TABLE users ADD COLUMN calendar_token_nonce INTEGER NOT NULL DEFAULT 1',
    },
  ]);
}

const verifiedUsersPodcastTokenNonceColumnDbs = new WeakSet<D1Database>();

/**
 * Idempotently ensures additive `podcast_token_nonce` column exists on `users`
 * for sites upgrading from pre-`0016_user_podcast_token_nonce.sql` schemas.
 */
export async function ensureUsersPodcastTokenNonceColumn(db: D1Database): Promise<boolean> {
  return ensureCachedAdditiveColumns(db, verifiedUsersPodcastTokenNonceColumnDbs, 'users', [
    {
      name: 'podcast_token_nonce',
      alterSql: 'ALTER TABLE users ADD COLUMN podcast_token_nonce INTEGER NOT NULL DEFAULT 1',
    },
  ]);
}

const DISCUSSIONS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS discussion_threads (
    thread_id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL CHECK (
      entity_type IN ('person', 'event', 'place', 'source', 'media', 'narrative')
    ),
    entity_id TEXT NOT NULL,
    revision_id INTEGER NOT NULL,
    anchor_kind TEXT NOT NULL CHECK (
      anchor_kind IN ('text_quote', 'media_region', 'whole_entity')
    ),
    anchor_json TEXT NOT NULL,
    thread_kind TEXT NOT NULL DEFAULT 'comment' CHECK (
      thread_kind IN ('comment', 'research_request')
    ),
    status TEXT NOT NULL DEFAULT 'open' CHECK (
      status IN ('open', 'in_progress', 'answered', 'resolved', 'declined')
    ),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    notify_on_complete INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_complete IN (0, 1)),
    claimed_by_email TEXT,
    claimed_by_name TEXT,
    resolution_summary TEXT,
    linked_sources_json TEXT NOT NULL DEFAULT '[]',
    completion_email_sent_at TEXT,
    completion_email_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS discussion_comments (
    comment_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES discussion_threads(thread_id),
    author_id TEXT NOT NULL,
    author_key TEXT NOT NULL,
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL CHECK (author_role IN ('viewer', 'editor', 'admin')),
    body_md TEXT NOT NULL,
    is_resolution INTEGER NOT NULL DEFAULT 0 CHECK (is_resolution IN (0, 1)),
    created_at TEXT NOT NULL,
    edited_at TEXT,
    deleted_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_entity
    ON discussion_threads (entity_type, entity_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_threads_research_queue
    ON discussion_threads (thread_kind, status, created_at DESC)
    WHERE deleted_at IS NULL AND thread_kind = 'research_request'`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_thread
    ON discussion_comments (thread_id, created_at ASC)
    WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_discussion_comments_author_created
    ON discussion_comments (author_id, created_at)`,
];

/**
 * Idempotently ensures the `users` table permits the `viewer` role and has `research_email_opt_out`,
 * and creates `discussion_threads`, `discussion_comments`, and their hot-path partial indexes
 * for sites upgrading from pre-`0017_discussion_threads_and_viewer_role.sql` schemas.
 */
export async function ensureDiscussionsAndViewerRoleSchema(db: D1Database): Promise<boolean> {
  if (verifiedDiscussionsAndViewerRoleSchemaDbs.has(db)) {
    return true;
  }
  try {
    const usersMeta = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .first<{ sql?: unknown }>();
    if (typeof usersMeta?.sql !== 'string') {
      return false;
    }

    const usersCols = await db.prepare('PRAGMA table_info(users)').all<{ name?: unknown }>();
    const colNames = new Set(
      (Array.isArray(usersCols.results) ? usersCols.results : []).map((col) => String(col.name))
    );
    const hasViewerConstraint = /'viewer'/i.test(usersMeta.sql);
    const hasOptOutCol = colNames.has('research_email_opt_out');

    if (!hasViewerConstraint || !hasOptOutCol) {
      const calendarExpr = colNames.has('calendar_token_nonce') ? 'calendar_token_nonce' : '1';
      const podcastExpr = colNames.has('podcast_token_nonce') ? 'podcast_token_nonce' : '1';
      const optOutExpr = hasOptOutCol ? 'research_email_opt_out' : '0';

      await db.batch([
        db.prepare('DROP TABLE IF EXISTS users_v0017'),
        db.prepare(`CREATE TABLE users_v0017 (
          email TEXT PRIMARY KEY,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
          added_by TEXT NOT NULL,
          added_at TEXT NOT NULL,
          last_login_at TEXT,
          calendar_token_nonce INTEGER NOT NULL DEFAULT 1,
          podcast_token_nonce INTEGER NOT NULL DEFAULT 1,
          research_email_opt_out INTEGER NOT NULL DEFAULT 0 CHECK (research_email_opt_out IN (0, 1))
        )`),
        db.prepare(`INSERT INTO users_v0017 (
          email, display_name, role, added_by, added_at, last_login_at,
          calendar_token_nonce, podcast_token_nonce, research_email_opt_out
        )
        SELECT
          email, display_name, role, added_by, added_at, last_login_at,
          ${calendarExpr}, ${podcastExpr}, ${optOutExpr}
        FROM users`),
        db.prepare('DROP TABLE users'),
        db.prepare('ALTER TABLE users_v0017 RENAME TO users'),
      ]);
    }

    for (const ddl of DISCUSSIONS_DDL) {
      await db.prepare(ddl).run();
    }

    verifiedDiscussionsAndViewerRoleSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

const PORTRAIT_MEDIA_LINKS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS portrait_media_links (
    person_id TEXT NOT NULL,
    media_entity_id TEXT NOT NULL,
    PRIMARY KEY (person_id, media_entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_portrait_media_links_media
    ON portrait_media_links (media_entity_id)`,
  `CREATE TABLE IF NOT EXISTS portrait_media_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_id TEXT
  )`,
];

/**
 * Idempotently ensures the `portrait_media_links` tables, index, 0019 cursor column,
 * and initial meta watermark row exist for fresh bootstraps and pre-0018/pre-0019 upgrades.
 */
export async function ensurePortraitMediaLinksSchema(db: D1Database): Promise<boolean> {
  if (verifiedPortraitMediaLinksSchemaDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'portrait_media_links', 'portrait_media_links_meta')"
      )
      .all<{ name?: unknown }>();
    const names = new Set((Array.isArray(info.results) ? info.results : []).map((row) => String(row.name)));
    if (!names.has('entities')) {
      return false;
    }
    if (!names.has('portrait_media_links') || !names.has('portrait_media_links_meta')) {
      await runDdlStatementsBatched(db, PORTRAIT_MEDIA_LINKS_DDL);
    }
    const cursorColReady = await ensureAdditiveColumns(db, 'portrait_media_links_meta', [
      {
        name: 'entity_cursor_id',
        alterSql: 'ALTER TABLE portrait_media_links_meta ADD COLUMN entity_cursor_id TEXT',
      },
    ]);
    if (!cursorColReady) {
      return false;
    }
    await db.prepare(PORTRAIT_MEDIA_LINKS_INIT_META_SQL).bind(new Date().toISOString()).run();
    setD1SchemaCapability(db, 'portraitMediaLinksTable', true);
    setD1SchemaCapability(db, 'portraitMediaLinksMetaSeeded', true);
    const metaRow = await db.prepare(PORTRAIT_MEDIA_LINKS_META_SQL).first<unknown>();
    const meta = parsePortraitMediaLinksMetaRow(metaRow);
    if (meta?.backfillComplete) {
      setD1SchemaCapability(db, 'portraitMediaLinks', true);
    }
    verifiedPortraitMediaLinksSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

const READING_SOURCE_LINKS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS reading_source_links (
    source_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('event', 'media', 'narrative')),
    entity_id TEXT NOT NULL,
    PRIMARY KEY (source_id, entity_type, entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reading_source_links_entity
    ON reading_source_links (entity_type, entity_id)`,
  `CREATE TABLE IF NOT EXISTS reading_source_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_type TEXT,
    entity_cursor_id TEXT
  )`,
];

/**
 * Idempotently ensures the `reading_source_links` tables, index, and initial meta watermark row
 * exist for fresh bootstraps and pre-0022 upgrades.
 */
export async function ensureReadingSourceLinksSchema(db: D1Database): Promise<boolean> {
  if (verifiedReadingSourceLinksSchemaDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'reading_source_links', 'reading_source_links_meta')"
      )
      .all<{ name?: unknown }>();
    const names = new Set((Array.isArray(info.results) ? info.results : []).map((row) => String(row.name)));
    if (!names.has('entities')) {
      return false;
    }
    if (!names.has('reading_source_links') || !names.has('reading_source_links_meta')) {
      await runDdlStatementsBatched(db, READING_SOURCE_LINKS_DDL);
    }
    await db.prepare(READING_SOURCE_LINKS_INIT_META_SQL).bind(new Date().toISOString()).run();
    setD1SchemaCapability(db, 'readingSourceLinksTable', true);
    setD1SchemaCapability(db, 'readingSourceLinksMetaSeeded', true);
    const metaRow = await db.prepare(READING_SOURCE_LINKS_META_SQL).first<unknown>();
    const meta = parseReadingSourceLinksMetaRow(metaRow);
    if (meta?.backfillComplete) {
      setD1SchemaCapability(db, 'readingSourceLinks', true);
    }
    verifiedReadingSourceLinksSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

const PERSON_NARRATIVE_LINKS_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS person_narrative_links (
    person_id TEXT NOT NULL,
    narrative_entity_id TEXT NOT NULL,
    PRIMARY KEY (person_id, narrative_entity_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_person_narrative_links_narrative
    ON person_narrative_links (narrative_entity_id)`,
  `CREATE TABLE IF NOT EXISTS person_narrative_links_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL,
    entity_cursor_id TEXT
  )`,
];

/**
 * Idempotently ensures the `person_narrative_links` tables, index, and initial meta watermark row
 * exist for fresh bootstraps and upgrades of pre-existing archives.
 */
export async function ensurePersonNarrativeLinksSchema(db: D1Database): Promise<boolean> {
  if (verifiedPersonNarrativeLinksSchemaDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'person_narrative_links', 'person_narrative_links_meta')"
      )
      .all<{ name?: unknown }>();
    const names = new Set((Array.isArray(info.results) ? info.results : []).map((row) => String(row.name)));
    if (!names.has('entities')) {
      return false;
    }
    if (!names.has('person_narrative_links') || !names.has('person_narrative_links_meta')) {
      await runDdlStatementsBatched(db, PERSON_NARRATIVE_LINKS_DDL);
    }
    await db.prepare(PERSON_NARRATIVE_LINKS_INIT_META_SQL).bind(new Date().toISOString()).run();
    setD1SchemaCapability(db, 'personNarrativeLinksTable', true);
    setD1SchemaCapability(db, 'personNarrativeLinksMetaSeeded', true);
    const metaRow = await db.prepare(PERSON_NARRATIVE_LINKS_META_SQL).first<unknown>();
    const meta = parsePersonNarrativeLinksMetaRow(metaRow);
    if (meta?.backfillComplete) {
      setD1SchemaCapability(db, 'personNarrativeLinks', true);
    }
    verifiedPersonNarrativeLinksSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}

const PERSON_PRIVACY_INDEX_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS person_privacy_index (
    entity_id TEXT PRIMARY KEY,
    is_living INTEGER NOT NULL CHECK (is_living IN (0, 1)),
    has_death_date INTEGER NOT NULL CHECK (has_death_date IN (0, 1)),
    birth_year INTEGER,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_person_privacy_living_cutoff
    ON person_privacy_index (is_living, has_death_date, birth_year, entity_id)`,
  `CREATE TABLE IF NOT EXISTS person_privacy_index_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    backfilled_revision_id INTEGER NOT NULL DEFAULT 0,
    backfill_complete INTEGER NOT NULL DEFAULT 0 CHECK (backfill_complete IN (0, 1)),
    updated_at TEXT NOT NULL
  )`,
];

/**
 * Idempotently ensures the `person_privacy_index` tables, covering index, and initial meta watermark
 * row exist for fresh bootstraps and upgrades of pre-0024 archives.
 */
export async function ensurePersonPrivacyIndexSchema(db: D1Database): Promise<boolean> {
  if (verifiedPersonPrivacyIndexSchemaDbs.has(db)) {
    return true;
  }
  try {
    const info = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'person_privacy_index', 'person_privacy_index_meta')"
      )
      .all<{ name?: unknown }>();
    const names = new Set((Array.isArray(info.results) ? info.results : []).map((row) => String(row.name)));
    if (!names.has('entities')) {
      return false;
    }
    if (!names.has('person_privacy_index') || !names.has('person_privacy_index_meta')) {
      await runDdlStatementsBatched(db, PERSON_PRIVACY_INDEX_DDL);
    }
    await db.prepare(PERSON_PRIVACY_INDEX_INIT_META_SQL).bind(new Date().toISOString()).run();
    setD1SchemaCapability(db, 'personPrivacyIndexTable', true);
    setD1SchemaCapability(db, 'personPrivacyIndexMetaSeeded', true);
    const metaRow = await db.prepare(PERSON_PRIVACY_INDEX_META_SQL).first<unknown>();
    const meta = parsePersonPrivacyIndexMetaRow(metaRow);
    if (meta?.backfillComplete) {
      setD1SchemaCapability(db, 'personPrivacyIndex', true);
    }
    verifiedPersonPrivacyIndexSchemaDbs.add(db);
    return true;
  } catch {
    return false;
  }
}
