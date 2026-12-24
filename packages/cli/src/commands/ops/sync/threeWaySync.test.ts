import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type ArchiveBundle,
  type EntityPatch,
  type EntityPayload,
  type EntityType,
  type KinloomSiteConfig,
  parseEventsYaml,
  parseMediaYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  serializeEventsYaml,
  serializeKinshipYaml,
  serializeMediaYaml,
  serializeNarrativesYaml,
  serializePeopleYaml,
  serializePlacesYaml,
  serializeSourcesYaml,
} from '@kinloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../../cli.js';
import { CliValidationError, EXIT_OK, KinloomApiError } from '../../../errors.js';
import {
  applyLocalDeltaUpdatesToArchive,
  buildSanitizedLocalEntries,
  computeSyncPlan,
  indexRemoteSnapshot,
  mergeEntity3Way,
  normalizeSyncEntityForMerge,
  resolveSyncBase,
  runSyncCommand,
  SYNC_BASE_RELATIVE_PATH,
} from '../sync.js';
import { isRetryableSyncConflictError } from './remoteClient.js';
import type {
  LocalArchiveFiles,
  RemoteEntityEntry,
  RemoteSnapshotResponse,
  WranglerExecutor,
} from './types.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function makeConfig(): KinloomSiteConfig {
  return {
    schemaVersion: 1,
    site: {
      title: 'Alder Archive',
      familyName: 'Alder',
      description: 'Fictional test archive',
      gedcomSourceName: 'ALDER_TEST',
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#335577' },
    defaultBranchId: 'alder',
    branches: [
      {
        id: 'alder',
        label: 'Alder Line',
        description: 'Fictional test line',
        lineageGroups: ['ancestor', 'descendant'],
        surnames: ['Alder', 'Vance', 'Finch', 'Reid'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: { centerLat: 42.5, centerLng: -92.4, zoom: 6, minSpanDeg: 1 },
    privacy: {
      livingCutoffYears: 100,
      referenceYear: 2026,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
    pronunciations: {},
    extensions: {},
  };
}

function makeSeedLocalArchive(): LocalArchiveFiles {
  return {
    siteConfig: makeConfig(),
    places: [
      {
        id: 'plc_cedar_falls',
        slug: 'cedar-falls-ia',
        name: 'Cedar Falls',
        full_name: 'Cedar Falls, Black Hawk County, Iowa, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.5278,
        lng: -92.4455,
        summary: 'Mill town on the Cedar River.',
        has_primary_source: true,
      },
      {
        id: 'plc_old_mill',
        slug: 'old-mill-crossing-ia',
        name: 'Old Mill Crossing',
        full_name: 'Old Mill Crossing, Iowa, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.51,
        lng: -92.4,
        summary: 'Unused test place.',
        has_primary_source: true,
      },
    ],
    sources: [
      {
        id: 'src_1910_census',
        source_type: 'census',
        repository: 'NARA',
        citation: '1910 U.S. Census, Black Hawk Co., IA.',
        has_primary_source: true,
      },
    ],
    people: [
      {
        id: 'per_arthur_alder',
        slug: 'arthur-alder',
        full_name: 'Arthur Alder',
        given_name: 'Arthur',
        surname: 'Alder',
        alt_names: ['A. Alder'],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        birth_edtf: '1870',
        death_edtf: '1940',
        portrait_url: null,
        extensions: { biography: 'Original Arthur bio.', research_notes: 'Initial notes.' },
        has_primary_source: true,
      },
      {
        id: 'per_clara_vance',
        slug: 'clara-vance',
        full_name: 'Clara Vance',
        given_name: 'Clara',
        surname: 'Vance',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        birth_edtf: '1874',
        death_edtf: '1948',
        portrait_url: null,
        extensions: { biography: 'Original Clara bio.' },
        has_primary_source: true,
      },
      {
        id: 'per_elias_finch',
        slug: 'elias-finch',
        full_name: 'Elias Finch',
        given_name: 'Elias',
        surname: 'Finch',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        birth_edtf: '1868',
        death_edtf: '1935',
        portrait_url: null,
        extensions: { biography: 'Original Elias bio.' },
        has_primary_source: true,
      },
      {
        id: 'per_nora_reid',
        slug: 'nora-reid',
        full_name: 'Nora Reid',
        given_name: 'Nora',
        surname: 'Reid',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'ancestor',
        branch: 'alder',
        birth_edtf: '1876',
        death_edtf: '1952',
        portrait_url: null,
        extensions: { biography: 'Original Nora bio.' },
        has_primary_source: true,
      },
      {
        id: 'per_living_sample',
        slug: 'living-sample',
        full_name: 'Jordan Private Alder',
        given_name: 'Jordan',
        surname: 'Alder',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'descendant',
        branch: 'alder',
        birth_edtf: '1992-04-12',
        death_edtf: '',
        portrait_url: null,
        has_primary_source: true,
      },
    ],
    events: [
      {
        id: 'evt_1910_census',
        scope: 'family',
        event_kind: 'point_event',
        title: '1910 Census Household',
        summary: '1910 federal census entry.',
        edtf_date: '1910',
        place_id: 'plc_cedar_falls',
        participants: [{ person_id: 'per_arthur_alder', role: 'head' }],
        sources: [{ source_id: 'src_1910_census', confidence: 'high' }],
        has_primary_source: true,
      },
    ],
    kinship: [],
    media: [
      {
        id: 'med_1910_sheet',
        file: '/media/1910-sheet.jpg',
        kind: 'document_scan',
        caption: '1910 Census Sheet',
        person_ids: ['per_arthur_alder'],
        event_id: 'evt_1910_census',
        source_id: 'src_1910_census',
        has_primary_source: true,
      },
      {
        id: 'med_living_only',
        file: '/media/living-only.jpg',
        kind: 'portrait',
        caption: 'Private Living Portrait',
        person_ids: ['per_living_sample'],
        event_id: null,
        source_id: null,
        has_primary_source: true,
      },
    ],
    narratives: [],
  };
}

class InMemoryArchiveServer {
  headRevision = 10;
  bundleRevision = 10;
  entities: Record<EntityType, Map<string, RemoteEntityEntry>> = {
    place: new Map(),
    source: new Map(),
    person: new Map(),
    event: new Map(),
    kinship_edge: new Map(),
    media: new Map(),
    narrative: new Map(),
  };
  activeTokens = new Map<string, string>([['backup_01', 'backup']]);
  submittedBatchIds = new Set<string>();
  dropNextBatchOnce = false;
  conflicts409 = 0;

  constructor(seed: LocalArchiveFiles) {
    const sanitized = buildSanitizedLocalEntries(seed);
    for (const entityType of Object.keys(this.entities) as EntityType[]) {
      for (const entry of sanitized.byType[entityType]) {
        if (entityType === 'person' && entry.isLiving) continue;
        this.entities[entityType].set(entry.entity_id, {
          revisionId: 10,
          data: structuredClone(entry.data),
          has_primary_source: entry.has_primary_source,
        });
      }
    }
  }

  toSnapshotResponse(): RemoteSnapshotResponse {
    const entities: RemoteSnapshotResponse['entities'][number][] = [];
    const kinship: RemoteSnapshotResponse['kinship'][number][] = [];
    for (const [entityType, map] of Object.entries(this.entities) as [
      EntityType,
      Map<string, RemoteEntityEntry>,
    ][]) {
      for (const [id, entry] of map.entries()) {
        if (entityType === 'kinship_edge') {
          kinship.push({
            edge_id: id,
            edge: structuredClone(entry.data) as RemoteSnapshotResponse['kinship'][number]['edge'],
            current_revision_id: entry.revisionId,
            deleted_at: null,
            updated_at: '2026-12-09T00:00:00.000Z',
          } as RemoteSnapshotResponse['kinship'][number]);
        } else {
          const slugVal = typeof entry.data['slug'] === 'string' ? entry.data['slug'] : null;
          entities.push({
            entity_type: entityType,
            entity_id: id,
            slug: slugVal,
            data: structuredClone(entry.data),
            current_revision_id: entry.revisionId,
            has_primary_source: entry.has_primary_source,
            deleted_at: null,
            updated_at: '2026-12-09T00:00:00.000Z',
          } as RemoteSnapshotResponse['entities'][number]);
        }
      }
    }
    return { head_revision_id: this.headRevision, entities, kinship };
  }

  makeSyntheticBundle(): ArchiveBundle {
    return {
      meta: {
        version: '0.132.0',
        generated_at: '2026-12-09T00:00:00.000Z',
        build_mode: 'public',
        max_revision_id: this.bundleRevision,
        counts: {
          people: this.entities.person.size,
          living_redacted: 0,
          events: this.entities.event.size,
          residence_spans: 0,
          places: this.entities.place.size,
          sources: this.entities.source.size,
        },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
    };
  }

  createFetchImpl(jitterMs = 2): typeof fetch {
    return async (input, init) => {
      if (jitterMs > 0) {
        await new Promise((r) => setTimeout(r, Math.floor(Math.random() * jitterMs)));
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.endsWith('/api/export/snapshot')) {
        return new Response(JSON.stringify(this.toSnapshotResponse()), {
          status: 200,
          headers: { 'Content-Type': 'application/json', etag: `"r${this.headRevision}"` },
        });
      }

      if (url.endsWith('/api/batches')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          batch_id: string;
          patches: EntityPatch[];
        };
        if (this.submittedBatchIds.has(body.batch_id)) {
          return new Response(JSON.stringify({ error: 'DUPLICATE_BATCH_ID' }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        // Strict atomic pre-check
        for (const patch of body.patches) {
          const map = this.entities[patch.entity_type];
          const existing = map.get(patch.entity_id);
          if (patch.action === 'create') {
            if (existing) {
              this.conflicts409 += 1;
              return new Response(
                JSON.stringify({
                  error: 'OPTIMISTIC_CONFLICT',
                  message: `Already exists ${patch.entity_id}`,
                }),
                { status: 409, headers: { 'Content-Type': 'application/json' } }
              );
            }
          } else if (patch.action === 'update' || patch.action === 'delete') {
            if (!existing) {
              this.conflicts409 += 1;
              return new Response(
                JSON.stringify({ error: 'OPTIMISTIC_CONFLICT', message: `Missing ${patch.entity_id}` }),
                { status: 409, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (patch.parent_revision_id !== undefined && existing.revisionId !== patch.parent_revision_id) {
              this.conflicts409 += 1;
              return new Response(
                JSON.stringify({
                  error: 'OPTIMISTIC_CONFLICT',
                  message: `Stale rev on ${patch.entity_id}: expected ${patch.parent_revision_id}, got ${existing.revisionId}`,
                }),
                { status: 409, headers: { 'Content-Type': 'application/json' } }
              );
            }
          }
        }

        for (const patch of body.patches) {
          this.headRevision += 1;
          const map = this.entities[patch.entity_type];
          if (patch.action === 'create' || patch.action === 'update') {
            map.set(patch.entity_id, {
              revisionId: this.headRevision,
              data: structuredClone(patch.data),
              has_primary_source: patch.has_primary_source ?? true,
            });
          } else if (patch.action === 'delete') {
            map.delete(patch.entity_id);
          }
        }
        this.bundleRevision = this.headRevision;
        this.submittedBatchIds.add(body.batch_id);

        if (this.dropNextBatchOnce) {
          this.dropNextBatchOnce = false;
          throw new Error('fetch failed: ECONNRESET after commit');
        }

        return new Response(
          JSON.stringify({
            batch_id: body.batch_id,
            revisions: [],
            head_revision_id: this.headRevision,
            etag: `"r${this.headRevision}"`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/bundle')) {
        return new Response(JSON.stringify(this.makeSyntheticBundle()), {
          status: 200,
          headers: { 'Content-Type': 'application/json', etag: `"r${this.bundleRevision}-compiled"` },
        });
      }

      return new Response('not found', { status: 404 });
    };
  }

  createWranglerMock(): WranglerExecutor {
    return async (_bin, args) => {
      if (args[0] === 'd1') {
        const sql = args[args.indexOf('--command') + 1] ?? '';
        if (sql.includes('INSERT INTO agent_tokens')) {
          const idMatches = [...sql.matchAll(/VALUES\s*\('([^']+)'/g)].map((m) => m[1] ?? '');
          for (const id of idMatches) {
            if (id) this.activeTokens.set(id, 'tmp');
          }
          return {
            stdout: JSON.stringify(idMatches.map(() => ({ success: true, results: [] }))),
            stderr: '',
          };
        }
        if (sql.includes('DELETE FROM agent_tokens')) {
          const delMatches = [...sql.matchAll(/DELETE FROM agent_tokens WHERE token_id = '([^']+)'/g)].map(
            (m) => m[1] ?? ''
          );
          for (const id of delMatches) {
            this.activeTokens.delete(id);
          }
          const inMatch = sql.match(/WHERE token_id IN \(([^)]+)\)/);
          const checkedIds = inMatch?.[1]
            ? [...inMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '')
            : [];
          const remainingOwn = checkedIds.filter((id) => this.activeTokens.has(id)).length;
          const backupCount = [...this.activeTokens.values()].filter((v) => v === 'backup').length;
          return {
            stdout: JSON.stringify([
              ...delMatches.map(() => ({ success: true, results: [] })),
              { success: true, results: [{ count: backupCount }] },
              { success: true, results: [{ count: remainingOwn }] },
            ]),
            stderr: '',
          };
        }
      }
      if (args[0] === 'r2') {
        this.bundleRevision = this.headRevision;
        return { stdout: 'ok', stderr: '' };
      }
      return { stdout: '[]', stderr: '' };
    };
  }
}

async function writeArchiveRepoFiles(repoDir: string, archive: LocalArchiveFiles): Promise<void> {
  const dataDir = path.join(repoDir, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(repoDir, 'kinloom.config.yaml'),
    [
      'schemaVersion: 1',
      'site:',
      '  title: Alder Archive',
      '  familyName: Alder',
      '  description: Fictional test archive',
      '  gedcomSourceName: ALDER_TEST',
      '  footerCredit: Built with Kinloom',
      'theme:',
      '  accent: "#335577"',
      'defaultBranchId: alder',
      'branches:',
      '  - id: alder',
      '    label: Alder Line',
      '    description: Fictional test line',
      '    lineageGroups: [ancestor, descendant]',
      '    surnames: [Alder, Vance, Finch, Reid]',
      '    supportsDirectMode: true',
      'privacy:',
      '  livingCutoffYears: 100',
      '  referenceYear: 2026',
      '  stripLivingPortraits: true',
      '',
    ].join('\n'),
    'utf8'
  );
  await writeFile(
    path.join(repoDir, 'wrangler.jsonc'),
    JSON.stringify({
      d1_databases: [{ database_name: 'alder-db' }],
      r2_buckets: [{ bucket_name: 'alder-media' }],
      routes: [{ pattern: 'alder.example.org/*' }],
    }),
    'utf8'
  );
  await writeFile(path.join(dataDir, 'places.yaml'), serializePlacesYaml(archive.places, { sortById: true }));
  await writeFile(
    path.join(dataDir, 'sources.yaml'),
    serializeSourcesYaml(archive.sources, { sortById: true })
  );
  await writeFile(path.join(dataDir, 'people.yaml'), serializePeopleYaml(archive.people, { sortById: true }));
  await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml(archive.events, { sortById: true }));
  await writeFile(
    path.join(dataDir, 'kinship.yaml'),
    serializeKinshipYaml(archive.kinship, { sortDeterministic: true })
  );
  await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml(archive.media, { sortById: true }));
  await writeFile(
    path.join(dataDir, 'narratives.yaml'),
    serializeNarrativesYaml(archive.narratives, { sortById: true })
  );
}

function initGitOriginAndClones(
  rootDir: string,
  cloneNames: readonly string[],
  seedRepoDir: string
): Record<string, string> {
  const bareOrigin = path.join(rootDir, 'origin.git');
  execFileSync('git', ['init', '--bare', '-b', 'main', bareOrigin], { stdio: 'ignore' });
  execFileSync('git', ['init', '-b', 'main'], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.org'], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Author'], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'chore: seed archive'], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', bareOrigin], { cwd: seedRepoDir, stdio: 'ignore' });
  execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: seedRepoDir, stdio: 'ignore' });

  const clones: Record<string, string> = {};
  for (const name of cloneNames) {
    const dest = path.join(rootDir, name);
    execFileSync('git', ['clone', bareOrigin, dest], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.org'], { cwd: dest, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', name], { cwd: dest, stdio: 'ignore' });
    clones[name] = dest;
  }
  return clones;
}

describe('3-way co-author kinloom sync engine', () => {
  it('merges disjoint nested fields, set-union ID arrays, keyed participants, and enforces privacy monotonicity', () => {
    const base = {
      id: 'per_arthur_alder',
      full_name: 'Arthur Alder',
      alt_names: ['A. Alder', 'Old Typo'],
      is_living: false,
      extensions: { biography: 'Base bio', research_notes: 'Base notes' },
    } as unknown as EntityPayload;

    const local = {
      id: 'per_arthur_alder',
      full_name: 'Arthur Alder',
      alt_names: ['A. Alder', 'Artie Alder'], // removed 'Old Typo', added 'Artie Alder'
      is_living: false,
      extensions: { biography: 'Local improved bio', research_notes: 'Base notes' },
    } as unknown as EntityPayload;

    const remote = {
      id: 'per_arthur_alder',
      full_name: 'Arthur Alder',
      alt_names: ['A. Alder', 'Old Typo', 'Arthur J. Alder'], // added 'Arthur J. Alder'
      is_living: false,
      extensions: { biography: 'Base bio', research_notes: 'Peer GPS notes' },
    } as unknown as EntityPayload;

    const merged = mergeEntity3Way('person', base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.changedVsRemote).toBe(true);
    expect(merged.changedVsLocal).toBe(true);
    expect(merged.merged['alt_names']).toEqual(['A. Alder', 'Arthur J. Alder', 'Artie Alder']);
    expect(merged.merged['extensions']).toEqual({
      biography: 'Local improved bio',
      research_notes: 'Peer GPS notes',
    });

    // Privacy monotonicity: is_living=true always wins if either side marks living
    const privMerge = mergeEntity3Way(
      'person',
      { id: 'per_x', is_living: false } as unknown as EntityPayload,
      { id: 'per_x', is_living: false } as unknown as EntityPayload,
      { id: 'per_x', is_living: true } as unknown as EntityPayload
    );
    expect(privMerge.merged['is_living']).toBe(true);

    // Keyed participants & sources merge
    const baseEvt = {
      id: 'evt_1',
      participants: [{ person_id: 'per_a', role: 'head' }],
      sources: [{ source_id: 'src_1' }],
    } as unknown as EntityPayload;
    const localEvt = {
      id: 'evt_1',
      participants: [
        { person_id: 'per_a', role: 'head' },
        { person_id: 'per_b', role: 'child' },
      ],
      sources: [{ source_id: 'src_1' }, { source_id: 'src_2' }],
    } as unknown as EntityPayload;
    const remoteEvt = {
      id: 'evt_1',
      participants: [
        { person_id: 'per_a', role: 'head' },
        { person_id: 'per_c', role: 'child' },
      ],
      sources: [{ source_id: 'src_1' }, { source_id: 'src_3' }],
    } as unknown as EntityPayload;
    const evtMerge = mergeEntity3Way('event', baseEvt, localEvt, remoteEvt);
    expect(evtMerge.conflicts).toEqual([]);
    expect(evtMerge.merged['sources']).toEqual([
      { source_id: 'src_1' },
      { source_id: 'src_2' },
      { source_id: 'src_3' },
    ]);
    expect(evtMerge.merged['participants']).toHaveLength(3);

    // Normalization equivalence prevents false conflicts on [] vs undefined & default has_primary_source
    const normA = normalizeSyncEntityForMerge('person', {
      id: 'per_n',
      alt_names: [],
      extensions: {},
    } as unknown as EntityPayload);
    const normB = normalizeSyncEntityForMerge('person', {
      id: 'per_n',
      has_primary_source: true,
    } as unknown as EntityPayload);
    expect(normA).toEqual(normB);

    // Same scalar edited differently reports a conflict cleanly
    const conflictRes = mergeEntity3Way(
      'person',
      base,
      {
        ...base,
        extensions: { biography: 'Bio 1', research_notes: 'Base notes' },
      } as unknown as EntityPayload,
      {
        ...base,
        extensions: { biography: 'Bio 2', research_notes: 'Base notes' },
      } as unknown as EntityPayload
    );
    expect(conflictRes.conflicts).toHaveLength(1);
    expect(conflictRes.conflicts[0]?.path).toBe('person.extensions.biography');
  });

  it('guards allowDeletes against peer creations, checks cross-worker dangling references, and orders deletes in reverse dependency order', () => {
    const seed = makeSeedLocalArchive();
    const baseSanitized = buildSanitizedLocalEntries(seed);
    const baseByType = Object.fromEntries(
      (Object.keys(baseSanitized.byType) as EntityType[]).map((t) => [
        t,
        new Map(baseSanitized.byType[t].map((e) => [e.entity_id, e.data])),
      ])
    ) as Record<EntityType, Map<string, EntityPayload>>;

    // Remote has a brand-new peer source `src_peer_new` AND deleted `plc_old_mill`
    const srv = new InMemoryArchiveServer(seed);
    srv.entities.source.set('src_peer_new', {
      revisionId: 11,
      data: {
        id: 'src_peer_new',
        title: 'Peer Created Source',
        source_type: 'vital_record',
        repository: 'State Archives',
        citation: 'Peer citation',
        has_primary_source: true,
      } as unknown as EntityPayload,
      has_primary_source: true,
    });
    srv.entities.place.delete('plc_old_mill');

    // Local removes `src_1910_census` (not in peer update, except evt_1910_census references it!)
    // AND tries to create an event referencing deleted `plc_old_mill`
    const localArchive = makeSeedLocalArchive();
    localArchive.events.push({
      id: 'evt_dangling_place',
      scope: 'family',
      event_kind: 'residence_anchor',
      title: 'Residence at deleted place',
      summary: 'Residence test event.',
      edtf_date: '1912',
      place_id: 'plc_old_mill',
      participants: [{ person_id: 'per_arthur_alder', role: 'principal' }],
      sources: [{ source_id: 'src_1910_census', confidence: 'high' }],
      has_primary_source: true,
    });
    const localSanitized = buildSanitizedLocalEntries(localArchive);
    const plan = computeSyncPlan({
      selectedTypes: ['place', 'source', 'person', 'event', 'kinship_edge', 'media', 'narrative'],
      baseByType,
      localByType: localSanitized.byType,
      remoteByType: indexRemoteSnapshot(srv.toSnapshotResponse()),
      includeLiving: false,
      allowDeletes: true,
      explicitDeletes: [],
    });

    // Peer's `src_peer_new` is NEVER deleted even with allowDeletes=true; instead queued to pull!
    expect(plan.patches.some((p) => p.action === 'delete' && p.entity_id === 'src_peer_new')).toBe(false);
    expect(plan.localUpdatesToPull.some((u) => u.entity_id === 'src_peer_new' && u.action === 'upsert')).toBe(
      true
    );
    // Dangling reference to peer-deleted `plc_old_mill` is caught!
    expect(
      plan.conflicts.some(
        (c) => c.entity_id === 'evt_dangling_place' && c.reason === 'dangling_reference_after_merge'
      )
    ).toBe(true);

    // Reverse delete ordering: deleting media + event + source puts media -> event -> source!
    const cleanDeleteLocal = makeSeedLocalArchive();
    cleanDeleteLocal.media = cleanDeleteLocal.media.filter((m) => m.id !== 'med_1910_sheet');
    cleanDeleteLocal.events = [];
    cleanDeleteLocal.sources = [];
    const srvClean = new InMemoryArchiveServer(seed);
    const deletePlan = computeSyncPlan({
      selectedTypes: ['place', 'source', 'person', 'event', 'kinship_edge', 'media', 'narrative'],
      baseByType,
      localByType: buildSanitizedLocalEntries(cleanDeleteLocal).byType,
      remoteByType: indexRemoteSnapshot(srvClean.toSnapshotResponse()),
      includeLiving: false,
      allowDeletes: true,
      explicitDeletes: [],
    });
    const deleteOrder = deletePlan.patches.filter((p) => p.action === 'delete').map((p) => p.entity_type);
    expect(deleteOrder).toEqual(['media', 'event', 'source']);
  });

  it('runs 4 separate co-author Git folders concurrently via Promise.all with 409 retries, network drop recovery, living privacy preservation, and full convergence', async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-3way-coauthor-'));
    tempDirs.push(rootDir);
    const seedDir = path.join(rootDir, 'seed');
    const seedArchive = makeSeedLocalArchive();
    await writeArchiveRepoFiles(seedDir, seedArchive);

    const folders = initGitOriginAndClones(rootDir, ['w1', 'w2', 'w3', 'w4'], seedDir);
    const server = new InMemoryArchiveServer(seedArchive);
    server.dropNextBatchOnce = true; // Inject a post-commit ECONNRESET drop!

    // Helper to edit each folder independently
    const editFolder = async (
      folder: string,
      personId: string,
      newBio: string,
      newSourceId: string,
      sharedTag: string,
      commitLocally = false
    ) => {
      const dataDir = path.join(folder, 'data');
      const people = parsePeopleYaml(await readFile(path.join(dataDir, 'people.yaml'), 'utf8'));
      const target = people.find((p) => p.id === personId);
      if (target) {
        target.extensions = { ...(target.extensions ?? {}), biography: newBio };
      }
      await writeFile(path.join(dataDir, 'people.yaml'), serializePeopleYaml(people, { sortById: true }));

      const sources = parseSourcesYaml(await readFile(path.join(dataDir, 'sources.yaml'), 'utf8'));
      sources.push({
        id: newSourceId,
        source_type: 'vital_record',
        repository: 'State Archives',
        citation: `Primary citation for ${newSourceId}`,
        has_primary_source: true,
      });
      await writeFile(path.join(dataDir, 'sources.yaml'), serializeSourcesYaml(sources, { sortById: true }));

      const media = parseMediaYaml(await readFile(path.join(dataDir, 'media.yaml'), 'utf8'));
      const sheet = media.find((m) => m.id === 'med_1910_sheet');
      if (sheet) {
        sheet.person_ids = [...(sheet.person_ids ?? []), sharedTag];
      }
      await writeFile(path.join(dataDir, 'media.yaml'), serializeMediaYaml(media, { sortById: true }));

      const events = parseEventsYaml(await readFile(path.join(dataDir, 'events.yaml'), 'utf8'));
      const evt = events.find((e) => e.id === 'evt_1910_census');
      if (evt) {
        evt.sources = [...(evt.sources ?? []), { source_id: newSourceId, confidence: 'high' }];
      }
      await writeFile(path.join(dataDir, 'events.yaml'), serializeEventsYaml(events, { sortById: true }));

      if (commitLocally) {
        execFileSync('git', ['add', 'data'], { cwd: folder, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', `research: ${personId}`], { cwd: folder, stdio: 'ignore' });
      }
    };

    await editFolder(
      folders['w1']!,
      'per_arthur_alder',
      'Arthur W1 verified bio',
      'src_w1',
      'per_clara_vance'
    );
    await editFolder(folders['w2']!, 'per_clara_vance', 'Clara W2 verified bio', 'src_w2', 'per_elias_finch');
    await editFolder(
      folders['w3']!,
      'per_elias_finch',
      'Elias W3 committed bio',
      'src_w3',
      'per_nora_reid',
      true // committed locally ahead of origin/main!
    );
    await editFolder(folders['w4']!, 'per_nora_reid', 'Nora W4 verified bio', 'src_w4', 'per_nora_reid');

    const fetchImpl = server.createFetchImpl(4);
    const execWrangler = server.createWranglerMock();

    // Launch all 4 folders TRULY CONCURRENTLY!
    const syncResults = await Promise.all(
      (['w1', 'w2', 'w3', 'w4'] as const).map((name) =>
        runSyncCommand({
          repoDir: folders[name]!,
          message: `research: Concurrent sync from ${name}`,
          includeLiving: false,
          chunkSize: 2,
          maxRetries: 8,
          verifyLive: true,
          fetchImpl,
          execWrangler,
        })
      )
    );

    for (const res of syncResults) {
      expect(res.conflicts).toEqual([]);
      expect(res.coAuthor?.enabled).toBe(true);
      expect(res.coAuthor?.baseSource).toBe('git-merge-base');
      expect(res.liveVerification?.ok).toBe(true);
      expect(res.cleanup?.remainingTmpCount).toBe(0);
      expect(res.cleanup?.backupCount).toBe(1);
    }

    // All 4 disjoint person bios & sources survived on D1 — ZERO silent reverts!
    expect(
      (server.entities.person.get('per_arthur_alder')?.data['extensions'] as Record<string, unknown>)?.[
        'biography'
      ]
    ).toBe('Arthur W1 verified bio');
    expect(
      (server.entities.person.get('per_clara_vance')?.data['extensions'] as Record<string, unknown>)?.[
        'biography'
      ]
    ).toBe('Clara W2 verified bio');
    expect(
      (server.entities.person.get('per_elias_finch')?.data['extensions'] as Record<string, unknown>)?.[
        'biography'
      ]
    ).toBe('Elias W3 committed bio');
    expect(
      (server.entities.person.get('per_nora_reid')?.data['extensions'] as Record<string, unknown>)?.[
        'biography'
      ]
    ).toBe('Nora W4 verified bio');

    for (const sid of ['src_w1', 'src_w2', 'src_w3', 'src_w4']) {
      expect(server.entities.source.has(sid)).toBe(true);
    }

    // Shared media & event set-union preserved EVERY worker's additions!
    expect(server.entities.media.get('med_1910_sheet')?.data['person_ids']).toEqual([
      'per_arthur_alder',
      'per_clara_vance',
      'per_elias_finch',
      'per_nora_reid',
    ]);
    expect(
      (
        (server.entities.event.get('evt_1910_census')?.data['sources'] as
          | Array<{ source_id: string }>
          | undefined) ?? []
      ).map((s) => s.source_id)
    ).toEqual(['src_1910_census', 'src_w1', 'src_w2', 'src_w3', 'src_w4']);

    // Living person & living-only media NEVER leaked to D1, AND preserved locally in every folder!
    expect(server.entities.person.has('per_living_sample')).toBe(false);
    expect(server.entities.media.has('med_living_only')).toBe(false);

    // Final convergence pass across all 4 folders (using persisted .kinloom/sync-base.json!)
    for (const name of ['w1', 'w2', 'w3', 'w4'] as const) {
      const catchup = await runSyncCommand({
        repoDir: folders[name]!,
        message: `chore: Catch-up convergence ${name}`,
        includeLiving: false,
        fetchImpl,
        execWrangler,
      });
      expect(catchup.conflicts).toEqual([]);
      expect(catchup.coAuthor?.baseSource).toBe('sync-base');
      expect(catchup.totalPatches).toBe(0);

      const localPeople = parsePeopleYaml(
        await readFile(path.join(folders[name]!, 'data', 'people.yaml'), 'utf8')
      );
      const localMedia = parseMediaYaml(
        await readFile(path.join(folders[name]!, 'data', 'media.yaml'), 'utf8')
      );
      const localSources = parseSourcesYaml(
        await readFile(path.join(folders[name]!, 'data', 'sources.yaml'), 'utf8')
      );

      // Living person + living-only media stayed 100% intact locally!
      expect(localPeople.find((p) => p.id === 'per_living_sample')?.full_name).toBe('Jordan Private Alder');
      expect(localMedia.some((m) => m.id === 'med_living_only')).toBe(true);
      // All 4 peer sources converged into every folder!
      expect(localSources.map((s) => s.id).toSorted()).toEqual([
        'src_1910_census',
        'src_w1',
        'src_w2',
        'src_w3',
        'src_w4',
      ]);
      // .kinloom/sync-base.json written cleanly!
      const syncBaseRaw = await readFile(path.join(folders[name]!, SYNC_BASE_RELATIVE_PATH), 'utf8');
      expect(JSON.parse(syncBaseRaw).schema).toBe(1);
    }

    // Only backup token remains in D1!
    expect([...server.activeTokens.keys()]).toEqual(['backup_01']);
  });

  it('aborts cleanly with structured conflicts on same-scalar collision and validates CLI flags', async () => {
    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-3way-conflict-'));
    tempDirs.push(rootDir);
    const seedDir = path.join(rootDir, 'seed');
    const seedArchive = makeSeedLocalArchive();
    await writeArchiveRepoFiles(seedDir, seedArchive);
    const folders = initGitOriginAndClones(rootDir, ['w1', 'w2'], seedDir);
    const server = new InMemoryArchiveServer(seedArchive);
    const fetchImpl = server.createFetchImpl(0);
    const execWrangler = server.createWranglerMock();

    // Both W1 and W2 edit Arthur's biography to conflicting strings
    for (const [name, bio] of [
      ['w1', 'Arthur version one'],
      ['w2', 'Arthur version two'],
    ] as const) {
      const pPath = path.join(folders[name]!, 'data', 'people.yaml');
      const people = parsePeopleYaml(await readFile(pPath, 'utf8'));
      const arthur = people.find((p) => p.id === 'per_arthur_alder');
      if (arthur) arthur.extensions = { ...(arthur.extensions ?? {}), biography: bio };
      await writeFile(pPath, serializePeopleYaml(people, { sortById: true }));
    }

    const r1 = await runSyncCommand({
      repoDir: folders['w1']!,
      message: 'research: Arthur bio v1',
      fetchImpl,
      execWrangler,
    });
    expect(r1.conflicts).toEqual([]);

    const r2 = await runSyncCommand({
      repoDir: folders['w2']!,
      message: 'research: Arthur bio v2',
      fetchImpl,
      execWrangler,
    });
    expect(r2.conflicts).toHaveLength(1);
    expect(r2.conflicts?.[0]?.reason).toBe('concurrent_field_conflict');
    expect(r2.batchesSubmitted).toEqual([]);
    expect(r2.rendered).toContain('CONFLICTS DETECTED (1)');
    // Remote preserved W1's value (zero silent clobber!)
    expect(
      (server.entities.person.get('per_arthur_alder')?.data['extensions'] as Record<string, unknown>)?.[
        'biography'
      ]
    ).toBe('Arthur version one');

    // Verify retryable conflict error classifier
    expect(isRetryableSyncConflictError(new Error('fetch failed: ECONNRESET'))).toBe(true);
    expect(isRetryableSyncConflictError(new Error('Validation error'))).toBe(false);

    // Verify invalid internal maxRetries option fails cleanly
    await expect(
      runSyncCommand({
        repoDir: folders['w2']!,
        maxRetries: -1,
        dryRun: true,
        fetchImpl,
        execWrangler,
      })
    ).rejects.toThrow(CliValidationError);

    // Verify `kinloom sync --help` stays minimal (pit-of-success defaults without manual co-author flags)
    const helpOut: string[] = [];
    const helpCode = await runCli(['sync', '--help'], {
      io: {
        stdout: (chunk) => {
          helpOut.push(chunk);
        },
        stderr: () => {},
      },
    });
    expect(helpCode).toBe(EXIT_OK);
    expect(helpOut.join('')).not.toContain('--no-three-way');
    expect(helpOut.join('')).not.toContain('--no-pull');
    expect(helpOut.join('')).not.toContain('--max-retries');

    // Suppress unused import warning while verifying places YAML round-trip
    const places = parsePlacesYaml(await readFile(path.join(folders['w1']!, 'data', 'places.yaml'), 'utf8'));
    expect(places.length).toBeGreaterThan(0);
  });

  it('covers all 3-way planner conflict modes, referential-integrity guards, explicit deletes, and living propagation', () => {
    const seed = makeSeedLocalArchive();
    const baseSanitized = buildSanitizedLocalEntries(seed);
    const baseByType = Object.fromEntries(
      (Object.keys(baseSanitized.byType) as EntityType[]).map((t) => [
        t,
        new Map(baseSanitized.byType[t].map((e) => [e.entity_id, e.data])),
      ])
    ) as Record<EntityType, Map<string, EntityPayload>>;

    // 1. Concurrent same-ID creation (disjoint auto-merge vs scalar conflict) + delete/update conflicts + remote delete propagation
    const srv = new InMemoryArchiveServer(seed);
    // Remote creates plc_joint (disjoint) and src_clash (conflicting)
    srv.entities.place.set('plc_joint', {
      revisionId: 12,
      data: {
        id: 'plc_joint',
        slug: 'joint-town',
        name: 'Joint Town',
        full_name: 'Joint Town, IA',
        place_type: 'town',
        parent_id: null,
        lat: 42.1,
        lng: -92.1,
        summary: 'Remote summary',
        has_primary_source: true,
      } as unknown as EntityPayload,
      has_primary_source: true,
    });
    srv.entities.source.set('src_clash', {
      revisionId: 12,
      data: {
        id: 'src_clash',
        source_type: 'census',
        repository: 'Remote Repo',
        citation: 'Remote citation',
        has_primary_source: true,
      } as unknown as EntityPayload,
      has_primary_source: true,
    });
    // Remote modifies per_clara_vance (while local deletes it)
    const remoteClara = srv.entities.person.get('per_clara_vance')!;
    remoteClara.revisionId = 13;
    remoteClara.data = {
      ...remoteClara.data,
      extensions: { biography: 'Remote updated Clara' },
    };
    // Remote deletes per_elias_finch (local updates it -> conflict!) and deletes plc_old_mill (local unchanged -> pull delete!)
    srv.entities.person.delete('per_elias_finch');
    srv.entities.place.delete('plc_old_mill');
    // Remote marks per_nora_reid as living!
    const remoteNora = srv.entities.person.get('per_nora_reid')!;
    remoteNora.data = { ...remoteNora.data, is_living: true };

    const local = makeSeedLocalArchive();
    local.places.push({
      id: 'plc_joint',
      slug: 'joint-town',
      name: 'Joint Town',
      full_name: 'Joint Town, IA',
      place_type: 'town',
      parent_id: null,
      lat: 42.1,
      lng: -92.1,
      has_primary_source: true,
    });
    local.sources.push({
      id: 'src_clash',
      source_type: 'census',
      repository: 'Local Repo',
      citation: 'Local citation',
      has_primary_source: true,
    });
    // Local deletes per_clara_vance (conflict with remote update) and updates per_elias_finch (conflict with remote delete)
    local.people = local.people.filter((p) => p.id !== 'per_clara_vance');
    const elias = local.people.find((p) => p.id === 'per_elias_finch')!;
    elias.extensions = { biography: 'Local updated Elias' };
    // Local creates an event referencing nonexistent source_id -> dangling_reference_after_merge
    local.events.push({
      id: 'evt_dangling_src',
      scope: 'family',
      event_kind: 'point_event',
      title: 'Missing Source Event',
      summary: 'Dangling source ref.',
      edtf_date: '1915',
      place_id: 'plc_cedar_falls',
      participants: [{ person_id: 'per_arthur_alder', role: 'principal' }],
      sources: [{ source_id: 'src_does_not_exist', confidence: 'high' }],
      has_primary_source: true,
    });

    const plan1 = computeSyncPlan({
      selectedTypes: ['place', 'source', 'person', 'event', 'kinship_edge', 'media', 'narrative'],
      baseByType,
      localByType: buildSanitizedLocalEntries(local).byType,
      remoteByType: indexRemoteSnapshot(srv.toSnapshotResponse()),
      includeLiving: false,
      allowDeletes: true,
      explicitDeletes: [],
    });

    expect(plan1.conflicts.map((c) => c.reason)).toEqual(
      expect.arrayContaining([
        'concurrent_create_same_id',
        'delete_vs_remote_update',
        'local_update_vs_remote_delete',
        'dangling_reference_after_merge',
      ])
    );
    expect(
      plan1.localUpdatesToPull.some((u) => u.entity_id === 'plc_old_mill' && u.action === 'delete')
    ).toBe(true);
    expect(
      plan1.localUpdatesToPull.some((u) => u.entity_id === 'per_nora_reid' && u.data?.['is_living'] === true)
    ).toBe(true);
    expect(plan1.localUpdatesToPull.some((u) => u.entity_id === 'plc_joint' && u.action === 'upsert')).toBe(
      true
    );

    // 2. Delete without allowDeletes -> skippedDeletes + pulled back locally; explicit delete on place/source referenced by remote -> delete_referenced_by_remote
    const localDel = makeSeedLocalArchive();
    localDel.places = localDel.places.filter((p) => p.id !== 'plc_old_mill');
    const srvRef = new InMemoryArchiveServer(seed);
    const planNoDel = computeSyncPlan({
      selectedTypes: ['place', 'source'],
      baseByType,
      localByType: buildSanitizedLocalEntries(localDel).byType,
      remoteByType: indexRemoteSnapshot(srvRef.toSnapshotResponse()),
      includeLiving: false,
      allowDeletes: false,
      explicitDeletes: [
        { entity_type: 'place', entity_id: 'plc_cedar_falls' },
        { entity_type: 'source', entity_id: 'src_1910_census' },
        { entity_type: 'person', entity_id: 'per_nora_reid' }, // outside selectedTypes!
      ],
    });
    expect(planNoDel.skippedDeletes).toBe(1);
    expect(planNoDel.conflicts.filter((c) => c.reason === 'delete_referenced_by_remote')).toHaveLength(2);
    expect(planNoDel.patches.some((p) => p.action === 'delete' && p.entity_id === 'per_nora_reid')).toBe(
      true
    );
  });

  it('covers git-head fallback, corrupt sync-base fallback, all-type delta writes, and retryable error helpers', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-3way-branches-'));
    tempDirs.push(tmpDir);
    const seed = makeSeedLocalArchive();
    await writeArchiveRepoFiles(tmpDir, seed);

    // 1. Non-git dir -> source: 'none'
    const noneBase = await resolveSyncBase({
      repoDir: tmpDir,
      localArchive: seed,
      enabled: true,
      buildSanitized: buildSanitizedLocalEntries,
    });
    expect(noneBase.source).toBe('none');

    // 2. Disabled -> source: 'none'
    const disabledBase = await resolveSyncBase({
      repoDir: tmpDir,
      localArchive: seed,
      enabled: false,
      buildSanitized: buildSanitizedLocalEntries,
    });
    expect(disabledBase.source).toBe('none');

    // 3. Local-only git repo (no origin/main) + corrupt sync-base.json -> falls back cleanly to 'git-head'!
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.org'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Author'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: local init'], { cwd: tmpDir, stdio: 'ignore' });
    await mkdir(path.join(tmpDir, '.kinloom'), { recursive: true });
    await writeFile(path.join(tmpDir, SYNC_BASE_RELATIVE_PATH), '{corrupt json', 'utf8');

    const gitHeadBase = await resolveSyncBase({
      repoDir: tmpDir,
      localArchive: seed,
      enabled: true,
      buildSanitized: buildSanitizedLocalEntries,
    });
    expect(gitHeadBase.source).toBe('git-head');
    expect(gitHeadBase.byType?.person.has('per_arthur_alder')).toBe(true);

    // 4. applyLocalDeltaUpdatesToArchive across ALL 7 entity types (upsert + delete)
    const kinshipEdge = {
      from: 'per_arthur_alder',
      to: 'per_clara_vance',
      relation: 'spouse',
      family_xref: '@F1@',
    } as unknown as EntityPayload;
    const narrativeItem = {
      id: 'nar_test_1',
      slug: 'test-narrative',
      title: 'Test Narrative',
      body_md: 'Short historical narrative.',
      person_ids: ['per_arthur_alder'],
      place_ids: ['plc_cedar_falls'],
      event_ids: ['evt_1910_census'],
      source_ids: ['src_1910_census'],
      media_ids: ['med_1910_sheet'],
      has_primary_source: true,
    } as unknown as EntityPayload;

    const upserted = applyLocalDeltaUpdatesToArchive({
      repoDir: tmpDir,
      localArchive: seed,
      pullUpdates: [
        {
          entity_type: 'kinship_edge',
          entity_id: 'per_arthur_alder:spouse:per_clara_vance',
          action: 'upsert',
          data: kinshipEdge,
        },
        { entity_type: 'narrative', entity_id: 'nar_test_1', action: 'upsert', data: narrativeItem },
        { entity_type: 'place', entity_id: 'plc_old_mill', action: 'delete' },
        { entity_type: 'media', entity_id: 'med_1910_sheet', action: 'delete' },
      ],
      pushedPatches: [
        { action: 'delete', entity_type: 'event', entity_id: 'evt_1910_census' },
        { action: 'delete', entity_type: 'source', entity_id: 'src_1910_census' },
        { action: 'delete', entity_type: 'person', entity_id: 'per_nora_reid' },
      ],
    });
    expect(upserted.writtenFiles).toHaveLength(7);
    expect(upserted.updatedArchive.kinship.some((k) => k.family_xref === '@F1@')).toBe(true);
    expect(upserted.updatedArchive.narratives.some((n) => n.id === 'nar_test_1')).toBe(true);
    expect(upserted.updatedArchive.places.some((p) => p.id === 'plc_old_mill')).toBe(false);

    const delKinNar = applyLocalDeltaUpdatesToArchive({
      repoDir: tmpDir,
      localArchive: upserted.updatedArchive,
      pullUpdates: [
        {
          entity_type: 'kinship_edge',
          entity_id: 'per_arthur_alder:spouse:per_clara_vance',
          action: 'delete',
        },
        { entity_type: 'narrative', entity_id: 'nar_test_1', action: 'delete' },
      ],
      pushedPatches: [],
    });
    expect(delKinNar.updatedArchive.kinship.some((k) => k.family_xref === '@F1@')).toBe(false);
    expect(delKinNar.updatedArchive.narratives.some((n) => n.id === 'nar_test_1')).toBe(false);

    // 5. Keyed array conflict + retryable error helpers
    const keyedConflict = mergeEntity3Way(
      'event',
      {
        id: 'evt_k',
        participants: [{ person_id: 'per_a', role: 'head', note: 'base' }],
        sources: [{ source_id: 'src_1', page: 'p1', locator: 'L1', confidence: 'high' }],
      } as unknown as EntityPayload,
      {
        id: 'evt_k',
        participants: [{ person_id: 'per_a', role: 'head', note: 'local' }],
        sources: [{ source_id: 'src_1', page: 'p1', locator: 'L1', confidence: 'medium' }],
      } as unknown as EntityPayload,
      {
        id: 'evt_k',
        participants: [{ person_id: 'per_a', role: 'head', note: 'remote' }],
        sources: [{ source_id: 'src_1', page: 'p1', locator: 'L1', confidence: 'low' }],
      } as unknown as EntityPayload
    );
    expect(keyedConflict.conflicts).toHaveLength(2);

    const api409 = new KinloomApiError({ status: 409, code: 'OPTIMISTIC_CONFLICT', message: 'conflict' });
    expect(isRetryableSyncConflictError(api409)).toBe(true);
    expect(isRetryableSyncConflictError(new Error('wrapped', { cause: api409 }))).toBe(true);
    expect(isRetryableSyncConflictError(new Error('outer', { cause: new Error('ETIMEDOUT') }))).toBe(true);
    expect(isRetryableSyncConflictError('non-error')).toBe(false);
  });

  it('refines clean git-merge-base to pre-commit ancestor when user commits & pushes before first kinloom sync', async () => {
    const seed = makeSeedLocalArchive();
    const server = new InMemoryArchiveServer(seed);

    const rootDir = await mkdtemp(path.join(os.tmpdir(), 'kinloom-push-before-sync-'));
    const seedDir = path.join(rootDir, 'seed');
    tempDirs.push(rootDir);

    await writeArchiveRepoFiles(seedDir, seed);
    const clones = initGitOriginAndClones(rootDir, ['work'], seedDir);
    const workDir = clones['work'] as string;
    const preCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workDir,
      encoding: 'utf8',
    }).trim();

    // Case 1: Peer also added a new source directly on live D1 while user committed & pushed locally!
    server.headRevision += 1;
    server.entities.source.set('src_peer_live', {
      revisionId: server.headRevision,
      data: {
        id: 'src_peer_live',
        source_type: 'vital_record',
        repository: 'County Clerk',
        citation: 'Live peer source added concurrently.',
        has_primary_source: true,
      },
      has_primary_source: true,
    });

    // User edits Arthur + adds two new sources, commits straight to main, AND pushes BEFORE running kinloom sync
    const edited = structuredClone(seed);
    edited.people[0]!.alt_names = ['A. Alder', 'Artie Alder'];
    edited.sources.push(
      {
        id: 'src_committed_1',
        source_type: 'census',
        repository: 'NARA',
        citation: '1920 Census committed before sync.',
        has_primary_source: true,
      },
      {
        id: 'src_committed_2',
        source_type: 'vital_record',
        repository: 'State Archives',
        citation: '1930 Vital record committed before sync.',
        has_primary_source: true,
      }
    );
    await writeArchiveRepoFiles(workDir, edited);
    execFileSync('git', ['add', '.'], { cwd: workDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'research: Arthur Alder committed before sync'], {
      cwd: workDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: workDir, stdio: 'ignore' });

    const res = await runSyncCommand({
      repoDir: workDir,
      message: 'research: sync committed Arthur Alder updates',
      fetchImpl: server.createFetchImpl(),
      execWrangler: server.createWranglerMock(),
    });

    // Must detect preCommitSha (HEAD~1) as true ancestor, push all 3 local changes + 1 living person create, AND pull src_peer_live!
    expect(res.conflicts).toEqual([]);
    expect(res.coAuthor?.gitRef).toBe(preCommitSha);
    expect(res.totalPatches).toBe(4);
    expect(server.entities.person.has('per_living_sample')).toBe(true);
    expect(server.entities.source.has('src_committed_1')).toBe(true);
    expect(server.entities.source.has('src_committed_2')).toBe(true);
    expect(server.entities.source.has('src_peer_live')).toBe(true);
    expect(server.entities.person.get('per_arthur_alder')?.data['alt_names']).toEqual([
      'A. Alder',
      'Artie Alder',
    ]);
    const localSourcesAfter = parseSourcesYaml(
      await readFile(path.join(workDir, 'data', 'sources.yaml'), 'utf8')
    );
    expect(localSourcesAfter.some((s) => s.id === 'src_committed_1')).toBe(true);
    expect(localSourcesAfter.some((s) => s.id === 'src_peer_live')).toBe(true);

    // Case 2: Clean already-synced repo where ONLY remote web UI advances (no .kinloom/sync-base.json)
    await rm(path.join(workDir, SYNC_BASE_RELATIVE_PATH), { force: true });
    execFileSync('git', ['add', '.'], { cwd: workDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'sync peer pull'], { cwd: workDir, stdio: 'ignore' });
    execFileSync('git', ['push', 'origin', 'main'], { cwd: workDir, stdio: 'ignore' });
    const syncedHeadSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workDir,
      encoding: 'utf8',
    }).trim();

    server.headRevision += 1;
    server.entities.source.set('src_webui_edit', {
      revisionId: server.headRevision,
      data: {
        id: 'src_webui_edit',
        source_type: 'newspaper',
        repository: 'Local Paper',
        citation: 'Edited directly via Web UI.',
        has_primary_source: true,
      },
      has_primary_source: true,
    });

    const webUiRes = await runSyncCommand({
      repoDir: workDir,
      message: 'chore: pull web ui edits',
      fetchImpl: server.createFetchImpl(),
      execWrangler: server.createWranglerMock(),
    });
    // Must keep syncedHeadSha (HEAD~1 is farther from remote), push 0 patches, and pull src_webui_edit!
    expect(webUiRes.conflicts).toEqual([]);
    expect(webUiRes.coAuthor?.gitRef).toBe(syncedHeadSha);
    expect(webUiRes.totalPatches).toBe(0);
    expect(webUiRes.coAuthor?.pulledUpdates).toBe(1);
    const localSourcesFinal = parseSourcesYaml(
      await readFile(path.join(workDir, 'data', 'sources.yaml'), 'utf8')
    );
    expect(localSourcesFinal.some((s) => s.id === 'src_webui_edit')).toBe(true);
  });
});
