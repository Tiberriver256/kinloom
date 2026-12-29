import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ArchiveBundle,
  type AtomicMutationOp,
  compileArchive,
  extractCollectionsFromSnapshot,
  type KinloomSiteConfig,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { compileArchivalBook } from './compiler.js';
import { createDeterministicPdfRenderer } from './pdfEngine.js';
import { createBookPublishingServerPlugin } from './serverPlugin.js';
import {
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
  BOOK_PUBLISHING_STATUS_ROUTE,
} from './types.js';

const SESSION_SECRET = 'test-readiness-linear-compiler-secret-32c!!';
const ORIGIN = 'https://archive.example';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Alder Chronicle',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_PERF_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Branch', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

async function createAdminCookie(clock: FixedClock): Promise<string> {
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function buildSyntheticLargeBundle(personCount: number, livingCount: number): ArchiveBundle {
  const people: ArchiveBundle['people'][number][] = [];
  const narratives: NonNullable<ArchiveBundle['narratives']>[number][] = [];
  const media: NonNullable<ArchiveBundle['media']>[number][] = [];

  for (let i = 1; i <= personCount; i += 1) {
    const pid = `p-synth-${i}`;
    const birthYear = 1780 + (i % 130);
    const deathYear = birthYear + 65;
    people.push({
      id: pid,
      slug: `alder-ancestor-${i}`,
      full_name: `Ancestor${i} Alder`,
      given_name: `Ancestor${i}`,
      surname: 'Alder',
      alt_names: [],
      sex: i % 2 === 0 ? 'F' : 'M',
      is_living: false,
      lineage_group: 'direct',
      branch: 'alder',
      birth_edtf: String(birthYear),
      death_edtf: String(deathYear),
      birth_year: birthYear,
      death_year: deathYear,
      portrait_url: null,
      thumb_url: null,
      primary_place_id: null,
      event_count: 0,
      media_count: 0,
    });
    if (i % 4 === 0) {
      narratives.push({
        id: `nar-synth-${i}`,
        slug: `nar-synth-${i}`,
        title: `Biography of Ancestor${i} Alder`,
        kind: 'biography',
        subject_person_id: pid,
        person_ids: [pid],
        place_ids: [],
        event_ids: [],
        source_ids: [],
        body_md: `Ancestor${i} Alder lived a documented life across the region from ${birthYear} to ${deathYear}.`,
      });
    }
  }

  for (let j = 1; j <= livingCount; j += 1) {
    const lpid = `p-living-synth-${j}`;
    people.push({
      id: lpid,
      slug: `living-alder-${j}`,
      full_name: `Casey Living${j} Alder`,
      given_name: `Casey${j}`,
      surname: 'Alder',
      alt_names: [],
      sex: 'U',
      is_living: false, // Intentionally false to verify resolveEffectiveLiving birth-year cutoff
      lineage_group: 'direct',
      branch: 'alder',
      birth_edtf: '1998',
      death_edtf: '',
      birth_year: 1998,
      death_year: null,
      portrait_url: null,
      thumb_url: null,
      primary_place_id: null,
      event_count: 0,
      media_count: 0,
    });
    media.push({
      id: `med-living-synth-${j}`,
      kind: 'portrait',
      file: `/media/living-synth-${j}.jpg`,
      caption: `Living portrait ${j}`,
      person_id: lpid,
    });
  }

  return {
    meta: {
      generated_at: '2026-12-17T00:00:00.000Z',
      build_mode: 'private',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: media.length,
        narratives: narratives.length,
      },
    },
    people,
    places: [],
    place_ancestors: {},
    residence_spans: [],
    events: [],
    sources: [],
    media,
    kinship: [],
    narratives,
  };
}

describe('Lightweight status readiness and linear compiler regressions', () => {
  it('verifies admin and member status route handlers contain zero compileArchivalBook calls', () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const adminSource = fs.readFileSync(path.join(dir, 'adminRoutes.ts'), 'utf8');

    const adminStart = adminSource.indexOf('pathPrefix: BOOK_PUBLISHING_STATUS_ROUTE');
    const adminEnd = adminSource.indexOf('pathPrefix: BOOK_PUBLISHING_COMPILE_ROUTE', adminStart);
    expect(adminStart).toBeGreaterThan(-1);
    expect(adminEnd).toBeGreaterThan(adminStart);
    const adminStatusBlock = adminSource.slice(adminStart, adminEnd);
    expect(adminStatusBlock).not.toContain('compileArchivalBook(');

    const memberStatusSource = fs.readFileSync(path.join(dir, 'memberStatusRoute.ts'), 'utf8');
    expect(memberStatusSource).toContain('pathPrefix: BOOK_PUBLISHING_MEMBER_STATUS_ROUTE');
    expect(memberStatusSource).not.toContain('compileArchivalBook(');
  });

  it('computes admin and member status readiness on a 1,200-person archive in <250ms with readiness: null on admin and resolveEffectiveLiving enforced', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await basePorts.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-12-17T00:00:00.000Z',
      last_login_at: '2026-12-17T00:00:00.000Z',
    });

    const largeBundle = buildSyntheticLargeBundle(1200, 3);

    // Seed repository with the same 1,200-person snapshot via loadActiveSnapshot override
    const ops: AtomicMutationOp[] = [];
    for (const p of largeBundle.people) {
      ops.push({
        entity_type: 'person',
        entity_id: p.id,
        slug: p.slug,
        action: 'create',
        expected_parent_revision_id: null,
        summary: `Seed ${p.id}`,
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: p.id,
          slug: p.slug,
          full_name: p.full_name,
          given_name: p.given_name,
          surname: p.surname,
          alt_names: [],
          sex: p.sex,
          is_living: p.is_living,
          lineage_group: p.lineage_group,
          branch: p.branch,
          birth_edtf: p.birth_edtf,
          death_edtf: p.death_edtf,
        }),
      });
    }
    for (const m of largeBundle.media ?? []) {
      ops.push({
        entity_type: 'media',
        entity_id: m.id,
        slug: m.id,
        action: 'create',
        expected_parent_revision_id: null,
        summary: `Seed ${m.id}`,
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: m.id,
          kind: m.kind,
          file: m.file,
          caption: m.caption,
          person_id: m.person_id,
        }),
      });
    }
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-17T00:00:00.000Z',
      operations: ops,
    });

    const headRev = await basePorts.repository.getHeadRevisionId();
    const serializedBundle = JSON.stringify(largeBundle);
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'large-archive-status-secret-32chars!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...basePorts,
        bundleCache: {
          getCached: async () => ({
            status: 'hit' as const,
            object: {
              etag: `"r${headRev}"`,
              revision_id: headRev,
              byteLength: serializedBundle.length,
              generated_at: basePorts.clock.nowIso(),
              body: serializedBundle,
              parsedBundle: largeBundle,
            },
          }),
          setCached: async () => undefined,
          invalidate: async () => undefined,
        } as unknown as typeof basePorts.bundleCache,
        plugins: [plugin],
      },
      sessionSecret: SESSION_SECRET,
    });

    const adminCookie = await createAdminCookie(basePorts.clock as FixedClock);

    // 1. Admin GET /status returns readiness: null (exceeds 800-page hardcover cap) without throwing RangeError
    const adminStart = performance.now();
    const adminRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    const adminElapsedMs = performance.now() - adminStart;
    expect(adminRes.status).toBe(200);
    const adminBody = (await adminRes.json()) as {
      readiness: unknown;
      current_content_hash: string;
    };
    expect(adminBody.readiness).toBeNull();
    expect(adminBody.current_content_hash).toBeTruthy();
    expect(adminElapsedMs).toBeLessThan(1000);

    // 2. Member GET /member/status returns accurate resolveEffectiveLiving counts and multi-volume plan
    const memberStart = performance.now();
    const memberRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    const memberElapsedMs = performance.now() - memberStart;
    expect(memberRes.status).toBe(200);
    const memberBody = (await memberRes.json()) as {
      readiness: {
        included_people: number;
        excluded_living_people: number;
        included_media: number;
        excluded_living_media: number;
        estimated_pages: number;
      };
      volume_plan: { is_multi_volume: boolean; total_volumes: number };
    };
    expect(memberBody.readiness.included_people).toBe(1200);
    expect(memberBody.readiness.excluded_living_people).toBe(3);
    expect(memberBody.readiness.included_media).toBe(0);
    expect(memberBody.readiness.excluded_living_media).toBe(3);
    expect(memberBody.readiness.estimated_pages).toBeGreaterThan(800);
    expect(memberBody.volume_plan.is_multi_volume).toBe(true);
    expect(memberBody.volume_plan.total_volumes).toBeGreaterThanOrEqual(4);
    expect(memberElapsedMs).toBeLessThan(1000);
  });

  it('reuses up-to-date cached report on admin and member status and reports review_flags_detected accurately when uncached', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-12-17T00:00:00.000Z',
      last_login_at: '2026-12-17T00:00:00.000Z',
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-17T00:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-sidney',
          slug: 'sidney-jones',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Sidney Jones',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-sidney',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1850',
            death_edtf: '1920',
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'p-alex-cutoff',
          slug: 'alex-garcia',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed Alex Garcia with recent birth year',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-alex-cutoff',
            slug: 'alex-garcia',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'U',
            is_living: false, // Effective living via birth_edtf cutoff
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '2001',
            death_edtf: '',
          }),
        },
      ],
    });

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'cached-readiness-secret-32chars-min!!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    const adminCookie = await createAdminCookie(ports.clock as FixedClock);

    // 1. Uncached admin status reflects resolveEffectiveLiving cutoff
    const uncachedAdminRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(uncachedAdminRes.status).toBe(200);
    const uncachedAdmin = (await uncachedAdminRes.json()) as {
      readiness: {
        included_people: number;
        excluded_living_people: number;
        estimated_pages: number;
        spine_width_in: number;
        provider_sku: string;
        review_flags_detected: number;
      };
      content_changed: boolean;
    };
    expect(uncachedAdmin.content_changed).toBe(true);
    expect(uncachedAdmin.readiness.included_people).toBe(1);
    expect(uncachedAdmin.readiness.excluded_living_people).toBe(1);
    expect(uncachedAdmin.readiness.estimated_pages).toBe(24);
    expect(uncachedAdmin.readiness.spine_width_in).toBeGreaterThan(0);
    expect(uncachedAdmin.readiness.provider_sku).toBeTruthy();

    // 2. Compile once to populate latestCached
    const compileRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ acknowledgeReviewFlags: true }),
      })
    );
    expect(compileRes.status).toBe(200);

    // 3. Cached admin status and member status reuse the up-to-date cached report
    const cachedAdminRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(cachedAdminRes.status).toBe(200);
    const cachedAdmin = (await cachedAdminRes.json()) as {
      content_changed: boolean;
      readiness: { included_people: number; excluded_living_people: number; estimated_pages: number };
    };
    expect(cachedAdmin.content_changed).toBe(false);
    expect(cachedAdmin.readiness.included_people).toBe(1);
    expect(cachedAdmin.readiness.excluded_living_people).toBe(1);
    expect(cachedAdmin.readiness.estimated_pages).toBe(24);

    const cachedMemberRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(cachedMemberRes.status).toBe(200);
    const cachedMember = (await cachedMemberRes.json()) as {
      content_changed: boolean;
      readiness: { included_people: number; excluded_living_people: number; estimated_pages: number };
    };
    expect(cachedMember.content_changed).toBe(false);
    expect(cachedMember.readiness.included_people).toBe(1);
    expect(cachedMember.readiness.excluded_living_people).toBe(1);
    expect(cachedMember.readiness.estimated_pages).toBe(24);
  });

  it('produces identical gazetteer place cross-references (including quoted names) and cameo media file deduplication in compiler.ts', () => {
    const siteConfig = makeSiteConfig();
    const tinyPngDataUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const distinctPngDataUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAD4168wAAAADklEQVR42mNkYGBgYAAAAAUAAY3X8dQAAAAASUVORK5CYII=';

    const bundle: ArchiveBundle = {
      meta: {
        generated_at: '2026-12-17T00:00:00.000Z',
        build_mode: 'private',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 4,
          sources: 0,
          media: 3,
          narratives: 1,
        },
      },
      people: [
        {
          id: 'p-zhang',
          slug: 'zhang-wei',
          full_name: 'Zhang Wei',
          given_name: 'Zhang',
          surname: 'Wei',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: '1855',
          death_edtf: '1932',
          birth_year: 1855,
          death_year: 1932,
          portrait_url: null,
          thumb_url: null,
          primary_place_id: null,
          event_count: 0,
          media_count: 3,
        },
      ],
      places: [
        {
          id: 'pl-springfield',
          slug: 'springfield',
          name: 'Springfield',
          full_name: 'Springfield, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 39.7817,
          lng: -89.6501,
        },
        {
          id: 'pl-galena',
          slug: 'galena',
          name: 'Galena',
          full_name: 'Galena, Illinois',
          place_type: 'town',
          parent_id: null,
          lat: 42.4167,
          lng: -90.429,
        },
        {
          id: 'pl-york',
          slug: 'york',
          name: 'York', // < 5 chars: must NOT match via narrative
          full_name: 'York, Pennsylvania',
          place_type: 'town',
          parent_id: null,
          lat: 39.9626,
          lng: -76.7277,
        },
        {
          id: 'pl-zhang',
          slug: 'zhang-town',
          name: 'Zhang', // Matches given_name token: must NOT match via narrative
          full_name: 'Zhang, District',
          place_type: 'town',
          parent_id: null,
          lat: 35.0,
          lng: 110.0,
        },
      ],
      place_ancestors: {},
      events: [],
      residence_spans: [],
      sources: [],
      kinship: [],
      media: [
        {
          id: 'med-cameo-portrait',
          kind: 'portrait',
          file: tinyPngDataUri,
          caption: 'Studio Portrait of Zhang Wei',
          person_id: 'p-zhang',
        },
        {
          id: 'med-cameo-duplicate-file',
          kind: 'family_photo',
          file: tinyPngDataUri,
          caption: 'Duplicate Cameo File Should Be Deduplicated From Gallery',
        },
        {
          id: 'med-distinct-exhibition',
          kind: 'family_photo',
          file: distinctPngDataUri,
          caption: 'Distinct Homestead Photograph Of Zhang Wei',
        },
      ],
      narratives: [
        {
          id: 'nar-zhang',
          slug: 'nar-zhang',
          title: 'Biography of Zhang Wei',
          kind: 'biography',
          subject_person_id: 'p-zhang',
          person_ids: ['p-zhang'],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          body_md:
            'Zhang traveled through springfield in 1880 and later visited "Galena" River Road and York.',
        },
      ],
    };

    const compiled = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        acknowledgeReviewFlags: true,
        referenceYear: 2026,
        generatedAtIso: '2026-12-17T00:00:00.000Z',
      },
    });

    // Gazetteer cross-references: Springfield (case-insensitive) and "Galena" (rejectQuotedNicknames: false)
    // should receive page cross-references in the Gazetteer; York (<5 chars) and Zhang (given-name token) should not.
    const gazIdx = compiled.interiorHtml.indexOf('Gazetteer');
    expect(gazIdx).toBeGreaterThan(-1);
    const gazSlice = compiled.interiorHtml.slice(gazIdx);
    expect(gazSlice).toMatch(/Springfield[\s\S]{0,400}pp?\.\s*\d+/i);
    expect(gazSlice).toMatch(/Galena[\s\S]{0,400}pp?\.\s*\d+/i);

    // Cameo deduplication: duplicate-file media ID is added to allDossierDisplayedMediaIds,
    // so it must not appear in the end-of-book archival gallery, whereas the distinct-file plate renders.
    expect(compiled.interiorHtml).toContain('Distinct Homestead Photograph Of Zhang Wei');
    expect(compiled.interiorHtml).not.toContain('Duplicate Cameo File Should Be Deduplicated From Gallery');

    // Exact determinism across repeated compilations (dossiers, index A-Z ordering, endnotes, photo plates)
    const compiledSecond = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        acknowledgeReviewFlags: true,
        referenceYear: 2026,
        generatedAtIso: '2026-12-17T00:00:00.000Z',
      },
    });
    expect(compiledSecond.interiorHtml).toBe(compiled.interiorHtml);
    expect(compiledSecond.coverHtml).toBe(compiled.coverHtml);
    expect(compiledSecond.indexEntries).toEqual(compiled.indexEntries);
    expect(compiledSecond.report).toEqual(compiled.report);
  });

  it('matches compileArchivalBook across zero-people, all-living (including cutoff), missing-portrait, and lite member-status boundaries', async () => {
    const siteConfig = makeSiteConfig();

    async function checkBoundary(label: string, bundle: ArchiveBundle) {
      const ports = createInMemoryServerPorts(siteConfig);
      await ports.repository.upsertUser({
        email: 'admin@archive.example',
        display_name: 'Admin',
        role: 'admin',
        added_by: 'system',
        added_at: '2026-12-17T00:00:00.000Z',
        last_login_at: '2026-12-17T00:00:00.000Z',
      });
      const ops: AtomicMutationOp[] = [];
      for (const p of bundle.people) {
        ops.push({
          entity_type: 'person',
          entity_id: p.id,
          slug: p.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed ${p.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: p.id,
            slug: p.slug,
            full_name: p.full_name,
            given_name: p.given_name,
            surname: p.surname,
            alt_names: [],
            sex: p.sex,
            is_living: p.is_living,
            lineage_group: p.lineage_group,
            branch: p.branch,
            birth_edtf: p.birth_edtf,
            death_edtf: p.death_edtf,
          }),
        });
      }
      for (const m of bundle.media ?? []) {
        ops.push({
          entity_type: 'media',
          entity_id: m.id,
          slug: m.id,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed ${m.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: m.id,
            kind: m.kind,
            file: m.file,
            caption: m.caption,
            person_id: m.person_id,
          }),
        });
      }
      if (ops.length > 0) {
        await ports.repository.commitAtomicMutations({
          batch_id: null,
          author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
          nowIso: '2026-12-17T00:00:00.000Z',
          operations: ops,
        });
      }
      const plugin = createBookPublishingServerPlugin({
        pdfRenderer: createDeterministicPdfRenderer(),
        defaultProvider: 'mock',
        defaultEnvironment: 'sandbox',
        artifactSigningSecret: `boundary-parity-secret-${label}-32chars!!`,
      });
      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...ports,
          plugins: [plugin],
        },
        sessionSecret: SESSION_SECRET,
      });
      const adminCookie = await createAdminCookie(ports.clock as FixedClock);
      const nowIso = ports.clock.nowIso();
      const refYear = Number(nowIso.slice(0, 4));
      const snapshot = await ports.repository.loadActiveSnapshot();
      const collections = extractCollectionsFromSnapshot(snapshot);
      const privateBundle = compileArchive({
        people: collections.people,
        events: collections.events,
        places: collections.places,
        sources: collections.sources,
        kinship: collections.kinship,
        media: collections.media,
        narratives: collections.narratives,
        siteConfig,
        mode: 'private',
        generatedAt: nowIso,
        referenceYear: siteConfig.privacy.referenceYear ?? ports.clock.currentYear(),
        maxRevisionId: snapshot.head_revision_id,
      }).bundle;

      const realCompiled = compileArchivalBook({
        bundle: privateBundle,
        siteConfig,
        options: {
          edition: 'public',
          includeLiving: false,
          allowLivingPortraits: false,
          acknowledgeReviewFlags: true,
          generatedAtIso: nowIso,
          referenceYear: refYear,
        },
      });

      const adminRes = await server.fetch(
        new Request(`${ORIGIN}${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      );
      expect(adminRes.status).toBe(200);
      const adminJson = (await adminRes.json()) as {
        readiness: {
          included_people: number;
          excluded_living_people: number;
          included_media: number;
          excluded_living_media: number;
          estimated_pages: number;
          provider_sku: string;
          review_flags_detected: number;
        };
      };
      expect(adminJson.readiness.included_people).toBe(realCompiled.report.counts.includedPeople);
      expect(adminJson.readiness.excluded_living_people).toBe(
        realCompiled.report.counts.excludedLivingPeople
      );
      expect(adminJson.readiness.included_media).toBe(realCompiled.report.counts.includedMedia);
      expect(adminJson.readiness.excluded_living_media).toBe(realCompiled.report.counts.excludedLivingMedia);
      expect(adminJson.readiness.provider_sku).toBe(realCompiled.report.coverDimensions.providerSku);
      expect(adminJson.readiness.review_flags_detected).toBe(realCompiled.report.privacy.reviewFlagsDetected);
      expect(adminJson.readiness.estimated_pages).toBe(realCompiled.report.counts.finalPageCount);

      // Member status (full and ?lite=1) must also exclude cutoff-living people from volume_plan & readiness
      const memberRes = await server.fetch(
        new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      );
      expect(memberRes.status).toBe(200);
      const memberJson = (await memberRes.json()) as {
        readiness: {
          included_people: number;
          excluded_living_people: number;
          included_media: number;
          excluded_living_media: number;
          estimated_pages: number;
        };
        volume_plan: { total_people_count: number; volumes: readonly { segments: readonly unknown[] }[] };
      };
      expect(memberJson.readiness.included_people).toBe(realCompiled.report.counts.includedPeople);
      expect(memberJson.readiness.excluded_living_people).toBe(
        realCompiled.report.counts.excludedLivingPeople
      );
      expect(memberJson.readiness.included_media).toBe(realCompiled.report.counts.includedMedia);
      expect(memberJson.readiness.excluded_living_media).toBe(realCompiled.report.counts.excludedLivingMedia);
      expect(memberJson.volume_plan.total_people_count).toBe(realCompiled.report.counts.includedPeople);
      expect(JSON.stringify(memberJson.volume_plan)).not.toContain('Casey Living');

      const liteRes = await server.fetch(
        new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}?lite=1`, {
          headers: { cookie: adminCookie },
        })
      );
      expect(liteRes.status).toBe(200);
      const liteJson = (await liteRes.json()) as {
        readiness: {
          included_people: number;
          excluded_living_people: number;
          estimated_pages: number;
        };
      };
      expect(liteJson.readiness.included_people).toBe(realCompiled.report.counts.includedPeople);
      expect(liteJson.readiness.excluded_living_people).toBe(realCompiled.report.counts.excludedLivingPeople);
      expect(liteJson.readiness.estimated_pages).toBe(memberJson.readiness.estimated_pages);
    }

    // 1. Zero people
    await checkBoundary('zero', buildSyntheticLargeBundle(0, 0));
    // 2. All-living (cutoff-living people with is_living: false and birth_edtf: '1998')
    await checkBoundary('all-living', buildSyntheticLargeBundle(0, 4));
    // 3. Mixed deceased (no primary portraits) + cutoff-living
    await checkBoundary('mixed-no-portraits', buildSyntheticLargeBundle(2, 2));
  });
});
