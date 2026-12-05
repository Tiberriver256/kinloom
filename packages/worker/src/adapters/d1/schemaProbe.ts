import type { D1Database } from '../../types.js';

/**
 * Non-destructively detects the highest applied Kinloom D1 schema migration.
 * Checks Wrangler's d1_migrations ledger first, then falls back to inspecting schema tables/columns.
 */
export async function probeD1SchemaMigrationLevel(db: D1Database): Promise<string | null> {
  try {
    const migrationRow = await db
      .prepare('SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1')
      .first<{ name?: unknown }>();
    if (typeof migrationRow?.name === 'string' && migrationRow.name.trim().length > 0) {
      return migrationRow.name.trim();
    }
  } catch {
    // d1_migrations table may not exist when SQL migrations are applied directly (e.g. local Miniflare).
  }

  try {
    const tablesRes = await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entities', 'pronunciation_lexicon', 'plugin_settings', 'plugin_setting_secrets', 'page_visit_daily', 'observability_cache_daily', 'plugin_migrations', 'steward_reviews', 'user_onboarding_state', 'site_update_checkpoints', 'site_runtime_config', 'revision_batches', 'magic_links')"
      )
      .all<{ name?: unknown }>();
    const tableNames = new Set(
      tablesRes.results
        .map((row) => (typeof row.name === 'string' ? row.name : ''))
        .filter((name) => name.length > 0)
    );
    if (tableNames.has('magic_links')) {
      const magicColsRes = await db.prepare('PRAGMA table_info(magic_links)').all<{ name?: unknown }>();
      if (magicColsRes.results.some((col) => col.name === 'next_path')) {
        return '0012_magic_link_next_path.sql';
      }
    }
    if (tableNames.has('revision_batches')) {
      const revColsRes = await db.prepare('PRAGMA table_info(revisions)').all<{ name?: unknown }>();
      const hasChangeKind = revColsRes.results.some((col) => col.name === 'change_kind');
      const hasIncludeInDigest = revColsRes.results.some((col) => col.name === 'include_in_digest');
      if (hasChangeKind && hasIncludeInDigest) {
        return '0011_revision_batches.sql';
      }
    }
    if (tableNames.has('site_runtime_config')) {
      return '0010_site_update_runtime.sql';
    }
    if (tableNames.has('site_update_checkpoints')) {
      return '0009_site_updates.sql';
    }
    if (tableNames.has('user_onboarding_state')) {
      return '0008_user_onboarding.sql';
    }
    if (tableNames.has('steward_reviews')) {
      return '0007_steward_reviews.sql';
    }
    if (tableNames.has('plugin_migrations')) {
      return '0006_plugin_migrations.sql';
    }
    if (tableNames.has('page_visit_daily') && tableNames.has('observability_cache_daily')) {
      return '0005_page_visit_stats.sql';
    }
    if (tableNames.has('plugin_settings') && tableNames.has('plugin_setting_secrets')) {
      return '0004_plugin_settings.sql';
    }
    if (tableNames.has('pronunciation_lexicon')) {
      const colsRes = await db.prepare('PRAGMA table_info(pronunciation_lexicon)').all<{ name?: unknown }>();
      const hasProvenance = colsRes.results.some((col) => col.name === 'source_url');
      return hasProvenance ? '0003_pronunciation_provenance.sql' : '0002_pronunciations.sql';
    }
    if (tableNames.has('entities')) {
      return '0001_initial.sql';
    }
    return null;
  } catch {
    return null;
  }
}
