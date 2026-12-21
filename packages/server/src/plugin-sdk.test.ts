import { KinloomSiteConfigSchema } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from './adapters/inMemory.js';
import {
  compileLivingNamePatternFromStore,
  decodeSegment,
  isMediaBlobLinkedToLiving,
  isSafeRelativeMediaKey,
  jsonResponse,
  MEDIA_CONTENT_SECURITY_POLICY,
  readJsonBody,
  validatePluginMigrations,
} from './plugin-sdk.js';

const SITE_CONFIG = KinloomSiteConfigSchema.parse({
  site: {
    title: 'Example Archive',
    familyName: 'Jones',
    gedcomSourceName: 'EXAMPLE',
    description: 'Synthetic Archive',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
  },
});

describe('@kinloom/server/plugin-sdk', () => {
  it('exports HTTP primitives, living-privacy guards, CSP constants, and migration validators', async () => {
    const res = jsonResponse({ ok: true }, 201, { 'x-test': '1' });
    expect(res.status).toBe(201);
    expect(res.headers.get('x-test')).toBe('1');
    expect(await res.json()).toEqual({ ok: true });

    const req = new Request('https://archive.example.com/api/test', {
      method: 'POST',
      body: JSON.stringify({ title: 'Sourdough' }),
    });
    expect(await readJsonBody(req)).toEqual({ title: 'Sourdough' });
    expect(decodeSegment('grandma%20pie')).toBe('grandma pie');

    expect(isSafeRelativeMediaKey('photos/scan.jpg')).toBe(true);
    expect(isSafeRelativeMediaKey('../secret.txt')).toBe(false);
    expect(MEDIA_CONTENT_SECURITY_POLICY).toContain("default-src 'none'");

    const ports = createInMemoryServerPorts(SITE_CONFIG);
    expect(await isMediaBlobLinkedToLiving(ports.repository, '/media/photos/scan.jpg')).toBe(false);
    expect(await compileLivingNamePatternFromStore(ports.repository, SITE_CONFIG, 2026)).toBeNull();

    const validated = validatePluginMigrations({
      id: 'kinloom-sample',
      databaseNamespace: 'sample',
      migrations: [
        {
          version: 1,
          id: '0001_sample_init',
          description: 'Init sample table',
          sql: 'CREATE TABLE IF NOT EXISTS plugin_sample_items (id TEXT PRIMARY KEY);',
        },
      ],
    });
    expect(validated).toHaveLength(1);
    expect(validated[0]?.migration.id).toBe('0001_sample_init');
  });
});
