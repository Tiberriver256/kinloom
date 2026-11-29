import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import type { D1Database } from '../../types.js';
import { CORE_BOOTSTRAP_STATEMENTS, ensureD1SchemaBootstrapped } from './autoBootstrap.js';
import { probeD1SchemaMigrationLevel } from './schemaProbe.js';

describe('ensureD1SchemaBootstrapped (Miniflare D1)', () => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    d1Databases: { FRESH_DB: 'test-auto-bootstrap-db' },
  });

  afterAll(async () => {
    await mf.dispose();
  });

  it('provisions all core D1 tables on an empty database and fast-paths on subsequent boots', async () => {
    const db = (await mf.getD1Database('FRESH_DB')) as unknown as D1Database;
    expect(await probeD1SchemaMigrationLevel(db)).toBeNull();

    const first = await ensureD1SchemaBootstrapped(db);
    expect(first.bootstrapped).toBe(true);
    expect(first.statementsExecuted).toBe(CORE_BOOTSTRAP_STATEMENTS.length);
    expect(await probeD1SchemaMigrationLevel(db)).toBe('0009_site_updates.sql');

    // Second call fast-paths with 0 statements executed
    const second = await ensureD1SchemaBootstrapped(db);
    expect(second.bootstrapped).toBe(false);
    expect(second.statementsExecuted).toBe(0);
  });
});
