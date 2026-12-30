import {
  asBatchId,
  asRevisionId,
  type EntityPayload,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Place,
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  type RevisionRecord,
  type SourceRecord,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import { KinloomHttpError } from '../errors.js';
import { BundleReadService, type BundleReadTelemetry } from './bundleReadService.js';

function makeTelemetry() {
  const spans: Array<{ span: string; ms: number }> = [];
  const statuses: string[] = [];
  const revisions: Array<number | null> = [];
  let t = 100;
  const telemetry: BundleReadTelemetry = {
    now: () => {
      t += 5;
      return t;
    },
    recordSpan: (span, durationMs) => {
      spans.push({ span, ms: durationMs });
    },
    setCacheStatus: (status) => {
      statuses.push(status);
    },
    setBundleRevision: (rev) => {
      revisions.push(rev);
    },
  };
  return { telemetry, spans, statuses, revisions };
}

function makeFixtures() {
  const deceasedPerson: RawPerson = {
    id: 'per_dec',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: ['Morgan Lee'], // Homonym with living alt_name to exercise deceased collision filter
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: '/media/sidney.jpg',
  };
  const livingPerson: RawPerson = {
    id: 'per_liv',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    alt_names: ['Morgan Lee', 'Lexi Garcia'],
    sex: 'U',
    is_living: true,
    lineage_group: 'descendant',
    birth_edtf: '1994-06-18',
    death_edtf: '',
    portrait_url: '/media/alex.jpg',
  };
  const livingByBirthOnly: RawPerson = {
    id: 'per_liv_age',
    slug: 'elodie-mercer',
    full_name: 'Élodie Mercer',
    given_name: 'Élodie',
    surname: 'Mercer',
    alt_names: ['Élo Mercer'],
    sex: 'F',
    is_living: false,
    lineage_group: 'descendant',
    birth_edtf: '1998-03-04',
    death_edtf: '',
    portrait_url: null,
  };
  const deceasedEvent: RawEvent = {
    id: 'evt_dec',
    title: 'Census for Sidney Jones and Alex Garcia',
    scope: 'personal',
    event_kind: 'point_event',
    category: 'census',
    edtf_date: '1880',
    place_id: 'plc_1',
    summary: 'Mentions Alex Garcia and Morgan Lee in ledger.',
    participants: [{ person_id: 'per_dec', role: 'head' }],
    sources: [
      {
        source_id: 'src_1',
        confidence: 'high',
        citation_detail: 'Page 4 copied by Alex Garcia',
        scan_title: 'Scan sent by Lexi Garcia',
      },
    ],
  };
  const livingEvent: RawEvent = {
    id: 'evt_liv',
    title: 'Birthday of Alex Garcia',
    scope: 'personal',
    event_kind: 'point_event',
    category: 'birth',
    edtf_date: '1994-06-18',
    place_id: 'plc_1',
    summary: 'Private event summary for Alex Garcia.',
    photo_url: '/media/liv-event.jpg',
    photo_placeholder_caption: 'Caption for Alex Garcia',
    participants: [{ person_id: 'per_liv', role: 'principal' }],
    sources: [
      {
        source_id: 'src_1',
        confidence: 'high',
        citation_detail: 'Private detail',
        claimed_date: '1994-06-18',
        scan_url: '/media/scan.jpg',
        scan_title: 'Private scan',
      },
    ],
    alternate_dates: [{ edtf_date: '1994-06-19', source_id: 'src_1', note: 'Note by Alex Garcia' }],
    alternate_places: [{ place_name: 'Oak Town', source_id: 'src_1', note: 'Place note by Alex Garcia' }],
    fact_conflicts: [{ claim: 'Day differs', source_id: 'src_1', note: 'Conflict by Alex Garcia' }],
  };
  const placeWithText: Place = {
    id: 'plc_1',
    slug: 'oak-town',
    name: 'Oak Town',
    full_name: 'Oak Town, Ohio',
    place_type: 'town',
    parent_id: null,
    lat: 40.1,
    lng: -82.5,
    summary: 'Visited by Alex Garcia and Morgan Lee.',
    photo_caption: 'Photo by Alex Garcia.',
  };
  const placeBare: Place = {
    id: 'plc_2',
    slug: 'cedar-county',
    name: 'Cedar County',
    full_name: 'Cedar County, Ohio',
    place_type: 'county',
    parent_id: null,
    lat: 40.2,
    lng: -82.6,
  };
  const sourceWithLiving: SourceRecord = {
    id: 'src_1',
    citation: 'Register transcribed by Alex Garcia',
    author: 'Lexi Garcia',
    publisher: 'Garcia Press',
    repository: 'Archive of Alex Garcia',
    source_type: 'census',
  };
  const safeMedia: MediaItem = {
    id: 'med_safe',
    kind: 'family_photo',
    file: '/media/safe.jpg',
    caption: 'Photo archived by Alex Garcia',
    provenance: 'Album of Alex Garcia',
    transcription: 'Back says Alex Garcia',
    translation: 'Translated by Alex Garcia',
    person_ids: ['per_dec'],
    callouts: [{ id: 'c1', bbox: [0.1, 0.1, 0.2, 0.2], label: 'Alex Garcia note', note: 'Also Alex Garcia' }],
  };
  const livingMediaByPerson: MediaItem = {
    id: 'med_liv_p',
    kind: 'portrait',
    file: '/media/liv-p.jpg',
    caption: 'Living portrait',
    person_ids: ['per_liv'],
  };
  const livingMediaByEvent: MediaItem = {
    id: 'med_liv_e',
    kind: 'family_photo',
    file: '/media/liv-e.jpg',
    caption: 'Living event photo',
    event_id: 'evt_liv',
  };
  const livingMediaLegacy: MediaItem = {
    id: 'med_legacy',
    kind: 'family_photo',
    file: '/media/legacy.jpg',
    caption: 'Legacy deceased photo',
    person_id: 'per_dec',
  };
  const livingOnlyNarrative: Narrative = {
    id: 'nar_liv',
    slug: 'alex-story',
    kind: 'biography',
    subject_person_id: 'per_liv',
    title: 'Story of Alex Garcia',
    summary: 'About Alex Garcia',
    body_md: 'Living-only story about Alex Garcia.',
    person_ids: ['per_liv'],
    place_ids: [],
    event_ids: [],
    source_ids: [],
  };
  const mixedNarrative: Narrative = {
    id: 'nar_mixed',
    slug: 'mixed-story',
    kind: 'family_story',
    subject_person_id: 'per_dec',
    title: 'Sidney Jones and Alex Garcia',
    summary: 'Summary mentioning Alex Garcia',
    body_md: 'Body mentioning Alex Garcia and Morgan Lee.',
    person_ids: ['per_dec', 'per_liv'],
    place_ids: [],
    event_ids: [],
    source_ids: [],
  };
  const deceasedNarrative: Narrative = {
    id: 'nar_dec',
    slug: 'sidney-story',
    kind: 'biography',
    subject_person_id: 'per_dec',
    title: 'Sidney Jones Story',
    body_md: 'Mentions Alex Garcia and Morgan Lee.',
    person_ids: ['per_dec'],
    place_ids: [],
    event_ids: [],
    source_ids: [],
  };
  const kinshipEdge: KinshipEdge = { from: 'per_dec', to: 'per_liv', relation: 'parent' };

  return {
    deceasedPerson,
    livingPerson,
    livingByBirthOnly,
    deceasedEvent,
    livingEvent,
    placeWithText,
    placeBare,
    sourceWithLiving,
    safeMedia,
    livingMediaByPerson,
    livingMediaByEvent,
    livingMediaLegacy,
    livingOnlyNarrative,
    mixedNarrative,
    deceasedNarrative,
    kinshipEdge,
  };
}

describe('BundleReadService privacy redaction, caching, revisions, and exports', () => {
  it('handles getBundle cold rebuild, warm hit, memo hit/miss, stale ReadableStream cancellation, and ETag not_modified', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_BRS' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const svc = new BundleReadService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
      mode: 'public',
    });

    const t1 = makeTelemetry();
    const first = await svc.getBundle({ ifNoneMatch: null, telemetry: t1.telemetry });
    expect(first.status).toBe('hit');
    expect(t1.statuses).toEqual(['miss']);

    const etag = first.status === 'hit' ? first.object.etag : '';
    const t2 = makeTelemetry();
    const second = await svc.getBundle({ ifNoneMatch: etag, telemetry: t2.telemetry });
    expect(second).toEqual({ status: 'not_modified', etag });
    expect(t2.statuses).toEqual(['not_modified']);

    const t3 = makeTelemetry();
    const third = await svc.getBundle({ ifNoneMatch: null, telemetry: t3.telemetry });
    expect(third.status).toBe('hit');
    expect(t3.statuses).toEqual(['hit']);

    // Exercise stale ReadableStream body cancellation and memo hit/miss paths
    let cancelled = false;
    const staleStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        cancelled = true;
      },
    });
    const customCache = {
      ...ports.bundleCache,
      hasWarmMemo: () => true,
      getCachedFromMemo: () => ({ status: 'miss' as const }),
      getCached: async () => ({
        status: 'hit' as const,
        object: {
          body: staleStream,
          etag: '"r0-stale"',
          revision_id: asRevisionId(0),
          byteLength: 3,
          generated_at: '2026-06-01T00:00:00.000Z',
        },
      }),
      rebuildAndStore: async (snap: Parameters<typeof ports.bundleCache.rebuildAndStore>[0]) =>
        ports.bundleCache.rebuildAndStore(snap),
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-10T00:00:00Z',
      operations: [
        {
          entity_type: 'place',
          entity_id: 'plc_bump',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({ ...makeFixtures().placeBare, id: 'plc_bump' }),
          summary: 'Bump head rev',
          has_primary_source: true,
        },
      ],
    });
    const svcCustom = new BundleReadService({
      repository: ports.repository,
      bundleCache: customCache,
      clock: ports.clock,
      siteConfig,
      mode: 'public',
    });
    const rebuilt = await svcCustom.getBundle({ ifNoneMatch: null });
    expect(rebuilt.status).toBe('hit');
    expect(cancelled).toBe(true);
    // Matching ETag right after rebuild returns not_modified
    const rebuiltEtag = rebuilt.status === 'hit' ? rebuilt.object.etag : '';
    const afterRebuildNotMod = await svcCustom.getBundle({ ifNoneMatch: rebuiltEtag });
    expect(afterRebuildNotMod).toEqual({ status: 'not_modified', etag: rebuiltEtag });
  });

  it('redacts getEntity across all entity types in both public and private modes and enforces 404 fail-closed guards', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_BRS' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const fx = makeFixtures();

    const seed = async (
      entityType: 'person' | 'event' | 'place' | 'source' | 'media' | 'narrative' | 'kinship_edge',
      entityId: string,
      after: EntityPayload
    ) => {
      await ports.repository.commitAtomicMutations({
        batch_id: null,
        author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
        nowIso: '2026-06-10T00:00:00Z',
        operations: [
          {
            entity_type: entityType,
            entity_id: entityId,
            action: 'create',
            expected_parent_revision_id: null,
            before_json: null,
            after_json: after,
            summary: `Seed ${entityId}`,
            has_primary_source: true,
          },
        ],
      });
    };

    await seed('person', fx.deceasedPerson.id, toEntityPayload(fx.deceasedPerson));
    await seed('person', fx.livingPerson.id, toEntityPayload(fx.livingPerson));
    await seed('person', fx.livingByBirthOnly.id, toEntityPayload(fx.livingByBirthOnly));
    await seed('event', fx.deceasedEvent.id, toEntityPayload(fx.deceasedEvent));
    await seed('event', fx.livingEvent.id, toEntityPayload(fx.livingEvent));
    await seed('place', fx.placeWithText.id, toEntityPayload(fx.placeWithText));
    await seed('place', fx.placeBare.id, toEntityPayload(fx.placeBare));
    await seed('source', fx.sourceWithLiving.id, toEntityPayload(fx.sourceWithLiving));
    await seed('media', fx.safeMedia.id, toEntityPayload(fx.safeMedia));
    await seed('media', fx.livingMediaByPerson.id, toEntityPayload(fx.livingMediaByPerson));
    await seed('media', fx.livingMediaByEvent.id, toEntityPayload(fx.livingMediaByEvent));
    await seed('media', fx.livingMediaLegacy.id, toEntityPayload(fx.livingMediaLegacy));
    await seed('narrative', fx.livingOnlyNarrative.id, toEntityPayload(fx.livingOnlyNarrative));
    await seed('narrative', fx.mixedNarrative.id, toEntityPayload(fx.mixedNarrative));
    await seed('narrative', fx.deceasedNarrative.id, toEntityPayload(fx.deceasedNarrative));
    await seed('kinship_edge', 'per_dec:parent:per_liv', toEntityPayload(fx.kinshipEdge));

    const publicSvc = new BundleReadService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
      mode: 'public',
    });
    const privateSvc = new BundleReadService({
      repository: ports.repository,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
      mode: 'private',
    });

    // Missing entity -> 404
    await expect(publicSvc.getEntity({ entityType: 'person', entityId: 'per_missing' })).rejects.toThrow(
      KinloomHttpError
    );
    // Kinship edge
    const kin = await publicSvc.getEntity({ entityType: 'kinship_edge', entityId: 'per_dec:parent:per_liv' });
    expect(kin.entity['relation']).toBe('parent');

    // Person (public redacts full_name to Living; private keeps full_name)
    const pubLiv = await publicSvc.getEntity({ entityType: 'person', entityId: 'per_liv' });
    expect(pubLiv.entity['full_name']).toBe('Living');
    const privLiv = await privateSvc.getEntity({ entityType: 'person', entityId: 'per_liv' });
    expect(privLiv.entity['full_name']).toBe('Alex Garcia');

    // Events: living event scrubbed including alt notes & sources; deceased event scrubs unlinked living names but keeps deceased homonym "Morgan Lee"
    const pubLivEv = await publicSvc.getEntity({ entityType: 'event', entityId: 'evt_liv' });
    expect(pubLivEv.entity['place_id']).toBeNull();
    expect(pubLivEv.entity['photo_url']).toBeUndefined();
    expect(String(pubLivEv.entity['title'])).not.toContain('Alex Garcia');
    expect(JSON.stringify(pubLivEv.entity['alternate_dates'])).not.toContain('Alex Garcia');
    expect(JSON.stringify(pubLivEv.entity['alternate_places'])).not.toContain('Alex Garcia');
    expect(JSON.stringify(pubLivEv.entity['fact_conflicts'])).not.toContain('Alex Garcia');

    const pubDecEv = await publicSvc.getEntity({ entityType: 'event', entityId: 'evt_dec' });
    expect(String(pubDecEv.entity['summary'])).not.toContain('Alex Garcia');
    expect(String(pubDecEv.entity['summary'])).toContain('Morgan Lee');
    expect(JSON.stringify(pubDecEv.entity['sources'])).not.toContain('Alex Garcia');
    expect(JSON.stringify(pubDecEv.entity['sources'])).not.toContain('Lexi Garcia');

    const privLivEv = await privateSvc.getEntity({ entityType: 'event', entityId: 'evt_liv' });
    expect(privLivEv.entity['place_id']).toBeNull();

    // Media: living-linked media 404s; safe media scrubs caption/provenance/transcription/translation/callouts in public mode
    await expect(publicSvc.getEntity({ entityType: 'media', entityId: 'med_liv_p' })).rejects.toThrow(
      KinloomHttpError
    );
    await expect(publicSvc.getEntity({ entityType: 'media', entityId: 'med_liv_e' })).rejects.toThrow(
      KinloomHttpError
    );
    const pubSafeMed = await publicSvc.getEntity({ entityType: 'media', entityId: 'med_safe' });
    expect(String(pubSafeMed.entity['caption'])).not.toContain('Alex Garcia');
    expect(String(pubSafeMed.entity['provenance'])).not.toContain('Alex Garcia');
    expect(String(pubSafeMed.entity['transcription'])).not.toContain('Alex Garcia');
    expect(String(pubSafeMed.entity['translation'])).not.toContain('Alex Garcia');
    expect(JSON.stringify(pubSafeMed.entity['callouts'])).not.toContain('Alex Garcia');

    const privSafeMed = await privateSvc.getEntity({ entityType: 'media', entityId: 'med_safe' });
    expect(privSafeMed.entity['caption']).toBe('Photo archived by Alex Garcia');

    // Narratives: living-only 404s in public; mixed & deceased scrub living names
    await expect(publicSvc.getEntity({ entityType: 'narrative', entityId: 'nar_liv' })).rejects.toThrow(
      KinloomHttpError
    );
    const pubMixedNar = await publicSvc.getEntity({ entityType: 'narrative', entityId: 'nar_mixed' });
    expect(String(pubMixedNar.entity['body_md'])).not.toContain('Alex Garcia');
    const pubDecNar = await publicSvc.getEntity({ entityType: 'narrative', entityId: 'nar_dec' });
    expect(String(pubDecNar.entity['body_md'])).not.toContain('Alex Garcia');
    expect(String(pubDecNar.entity['body_md'])).toContain('Morgan Lee');
    const privLivNar = await privateSvc.getEntity({ entityType: 'narrative', entityId: 'nar_liv' });
    expect(privLivNar.entity['id']).toBe('nar_liv');

    // Places & Sources in public mode (including >16KB text fallback and non-ASCII text)
    const pubPlace = await publicSvc.getEntity({ entityType: 'place', entityId: 'plc_1' });
    expect(String(pubPlace.entity['summary'])).not.toContain('Alex Garcia');
    expect(String(pubPlace.entity['summary'])).toContain('Morgan Lee');
    expect(String(pubPlace.entity['photo_caption'])).not.toContain('Alex Garcia');
    const pubPlaceBare = await publicSvc.getEntity({ entityType: 'place', entityId: 'plc_2' });
    expect(pubPlaceBare.entity['id']).toBe('plc_2');

    const pubSource = await publicSvc.getEntity({ entityType: 'source', entityId: 'src_1' });
    expect(String(pubSource.entity['citation'])).not.toContain('Alex Garcia');
    expect(String(pubSource.entity['author'])).not.toContain('Lexi Garcia');

    // Fallback when repository lacks loadActiveEntitiesByTypes and getEntitiesBatch
    const {
      loadActiveEntitiesByTypes: _omitTypes,
      getEntitiesBatch: _omitBatch,
      ...restRepo
    } = ports.repository;
    const minimalRepo = {
      ...restRepo,
      getHeadRevisionId: () => ports.repository.getHeadRevisionId(),
      getLivingPersonIds: () => ports.repository.getLivingPersonIds(),
      loadActiveSnapshot: () => ports.repository.loadActiveSnapshot(),
      getEntity: (t: Parameters<typeof ports.repository.getEntity>[0], id: string) =>
        ports.repository.getEntity(t, id),
      listRevisions: (q: Parameters<typeof ports.repository.listRevisions>[0]) =>
        ports.repository.listRevisions(q),
      getRevisionById: (id: Parameters<typeof ports.repository.getRevisionById>[0]) =>
        ports.repository.getRevisionById(id),
    };
    const fallbackSvc = new BundleReadService({
      repository: minimalRepo,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
      mode: 'public',
    });
    await expect(fallbackSvc.getEntity({ entityType: 'media', entityId: 'med_liv_e' })).rejects.toThrow(
      KinloomHttpError
    );

    // exportYaml & exportSnapshot (including not_modified ETag short-circuit)
    const yamlRes = await privateSvc.exportYaml({ ifNoneMatch: null });
    expect(yamlRes.status).toBe('ok');
    if (yamlRes.status === 'ok') {
      expect(yamlRes.files['people.yaml']).toContain('per_dec');
      expect(yamlRes.files['media.yaml']).not.toContain('med_liv_p');
      expect(yamlRes.files['media.yaml']).not.toContain('med_liv_e');
      expect(yamlRes.files['media.yaml']).toContain('med_legacy');
      const yamlNotMod = await privateSvc.exportYaml({ ifNoneMatch: yamlRes.etag });
      expect(yamlNotMod.status).toBe('not_modified');
    }

    const snapRes = await privateSvc.exportSnapshot({ ifNoneMatch: null });
    expect(snapRes.status).toBe('ok');
    if (snapRes.status === 'ok') {
      const exportedIds = snapRes.snapshot.entities.map((e) => e.entity_id);
      expect(exportedIds).toContain('med_safe');
      expect(exportedIds).toContain('med_legacy');
      expect(exportedIds).not.toContain('med_liv_p');
      expect(exportedIds).not.toContain('med_liv_e');
      const snapNotMod = await privateSvc.exportSnapshot({ ifNoneMatch: snapRes.etag });
      expect(snapNotMod.status).toBe('not_modified');
    }
  });

  it('redacts listRevisions, batch metadata, getRevisionSnapshot, and malformed legacy revision payloads fail-closed', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_BRS' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const fx = makeFixtures();

    // Seed valid people so privacyCtx knows living & deceased
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-10T00:00:00Z',
      operations: [fx.deceasedPerson, fx.livingPerson].map((p) => ({
        entity_type: 'person' as const,
        entity_id: p.id,
        action: 'create' as const,
        expected_parent_revision_id: null,
        before_json: null,
        after_json: toEntityPayload(p),
        summary: `Created ${p.full_name}`,
        has_primary_source: true,
      })),
    });

    const batchId = asBatchId('batch_pub');
    const longText = `${'Archive note '.repeat(1400)}Alex Garcia`;
    const malformedRevs: RevisionRecord[] = [
      {
        revision_id: asRevisionId(101),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'person',
        entity_id: 'per_liv',
        action: 'update',
        summary: 'Malformed person update for Alex Garcia',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:00:00Z',
        before_json: { id: 'per_liv', bad_shape: true, birth_edtf: '1994', portrait_url: '/media/x.jpg' },
        after_json: { id: 'per_liv', bad_shape: true, birth_edtf: '1994', portrait_url: '/media/x.jpg' },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(102),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'event',
        entity_id: 'evt_bad',
        action: 'update',
        summary: 'Malformed event for Alex Garcia',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:01:00Z',
        before_json: null,
        after_json: { id: 'evt_bad', title: 'Event of Alex Garcia', sources: [{ source_id: 's1' }] },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(103),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'media',
        entity_id: 'med_bad',
        action: 'create',
        summary: 'Malformed media for Alex Garcia',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:02:00Z',
        before_json: null,
        after_json: { id: 'med_bad', kind: 'portrait', malformed: true },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(104),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'narrative',
        entity_id: 'nar_bad',
        action: 'create',
        summary: 'Malformed narrative',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:03:00Z',
        before_json: null,
        after_json: {
          id: 'nar_bad',
          title: 'Title for Alex Garcia',
          person_ids: ['per_liv', 'per_dec'],
          summary: 'secret',
        },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(105),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'place',
        entity_id: 'plc_bad',
        action: 'create',
        summary: 'Malformed place',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:04:00Z',
        before_json: null,
        after_json: { id: 'plc_bad', summary: 'Visited by Alex Garcia', photo_caption: 123 },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(106),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'source',
        entity_id: 'src_bad',
        action: 'create',
        summary: 'Malformed source',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:05:00Z',
        before_json: null,
        after_json: { id: 'src_bad', citation: longText, author: 42 },
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(107),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'narrative',
        entity_id: 'nar_liv',
        action: 'create',
        summary: 'Living-only narrative',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:06:00Z',
        before_json: null,
        after_json: toEntityPayload(fx.livingOnlyNarrative),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(108),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'media',
        entity_id: 'med_safe',
        action: 'create',
        summary: 'Safe media rev',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:07:00Z',
        before_json: null,
        after_json: toEntityPayload(fx.safeMedia),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(109),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'place',
        entity_id: 'plc_1',
        action: 'create',
        summary: 'Valid place rev',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:08:00Z',
        before_json: null,
        after_json: toEntityPayload(fx.placeWithText),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(110),
        parent_revision_id: null,
        batch_id: batchId,
        entity_type: 'source',
        entity_id: 'src_1',
        action: 'create',
        summary: 'Valid source rev',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:09:00Z',
        before_json: null,
        after_json: toEntityPayload(fx.sourceWithLiving),
        reverted_revision_id: null,
      },
      {
        revision_id: asRevisionId(111),
        parent_revision_id: null,
        batch_id: null,
        entity_type: 'person',
        entity_id: 'per_deleted',
        action: 'delete',
        summary: 'Deleted person',
        author_id: 'steward@example.org',
        author_name: 'Steward',
        author_type: 'human',
        has_primary_source: true,
        created_at: '2026-06-10T00:10:00Z',
        before_json: toEntityPayload(fx.deceasedPerson),
        after_json: null,
        reverted_revision_id: null,
      },
    ];

    const customRepo = {
      ...ports.repository,
      getHeadRevisionId: () => ports.repository.getHeadRevisionId(),
      getLivingPersonIds: () => ports.repository.getLivingPersonIds(),
      loadActiveSnapshot: () => ports.repository.loadActiveSnapshot(),
      loadActiveEntitiesByTypes: (
        types: Parameters<NonNullable<typeof ports.repository.loadActiveEntitiesByTypes>>[0]
      ) => ports.repository.loadActiveEntitiesByTypes!(types),
      getEntity: (t: Parameters<typeof ports.repository.getEntity>[0], id: string) =>
        ports.repository.getEntity(t, id),
      listRevisions: async () => ({ items: malformedRevs, next_cursor: null }),
      getRevisionById: async (id: number) => malformedRevs.find((r) => r.revision_id === id) ?? null,
      listRevisionBatchesByIds: async () =>
        new Map([
          [
            batchId,
            {
              batch_id: batchId,
              batch_group_id: null,
              title: 'Batch by Alex Garcia',
              notes: 'Notes about Alex Garcia',
              change_kind: 'research' as const,
              include_in_digest: true,
              author_id: 'steward@example.org',
              author_name: 'Steward',
              author_type: 'human' as const,
              revision_count: 10,
              created_at: '2026-06-10T00:00:00Z',
              updated_at: '2026-06-10T00:00:00Z',
              updated_by: 'steward@example.org',
              reverted_at: null,
            },
          ],
        ]),
    };

    const pubSvc = new BundleReadService({
      repository: customRepo,
      bundleCache: ports.bundleCache,
      clock: ports.clock,
      siteConfig,
      mode: 'public',
    });

    const listed = await pubSvc.listRevisions({ limit: 20 });
    expect(listed.batches[batchId]?.title).not.toContain('Alex Garcia');
    expect(listed.batches[batchId]?.notes).not.toContain('Alex Garcia');

    const byId = new Map(listed.items.map((i) => [i.revision_id, i]));
    expect(byId.get(asRevisionId(101))?.after_json?.['full_name']).toBe('Living');
    expect(byId.get(asRevisionId(102))?.after_json?.['sources']).toEqual([]);
    expect(byId.get(asRevisionId(103))?.after_json?.['redacted']).toBe(true);
    expect(byId.get(asRevisionId(104))?.after_json?.['living_redacted']).toBe(true);
    expect(byId.get(asRevisionId(104))?.after_json?.['person_ids']).toEqual(['per_dec']);
    expect(byId.get(asRevisionId(105))?.after_json?.['photo_caption']).toBeUndefined();
    expect(byId.get(asRevisionId(106))?.after_json?.['author']).toBeUndefined();
    expect(byId.get(asRevisionId(107))?.after_json?.['redacted']).toBe(true);
    expect(String(byId.get(asRevisionId(108))?.after_json?.['caption'])).not.toContain('Alex Garcia');
    expect(String(byId.get(asRevisionId(109))?.after_json?.['summary'])).not.toContain('Alex Garcia');
    expect(String(byId.get(asRevisionId(110))?.after_json?.['citation'])).not.toContain('Alex Garcia');

    // getRevisionSnapshot fail-closed 404s for missing, null after_json, redacted media, and living-only narrative
    await expect(pubSvc.getRevisionSnapshot(asRevisionId(999))).rejects.toThrow(KinloomHttpError);
    await expect(pubSvc.getRevisionSnapshot(asRevisionId(111))).rejects.toThrow(KinloomHttpError);
    await expect(pubSvc.getRevisionSnapshot(asRevisionId(103))).rejects.toThrow(KinloomHttpError);
    await expect(pubSvc.getRevisionSnapshot(asRevisionId(107))).rejects.toThrow(KinloomHttpError);

    // Valid snapshot reads in public mode (including >16KB source text)
    const snap106 = await pubSvc.getRevisionSnapshot(asRevisionId(106));
    expect(String(snap106.data['citation'])).not.toContain('Alex Garcia');
    const snap108 = await pubSvc.getRevisionSnapshot(asRevisionId(108));
    expect(String(snap108.data['caption'])).not.toContain('Alex Garcia');
    const snap109 = await pubSvc.getRevisionSnapshot(asRevisionId(109));
    expect(String(snap109.data['summary'])).not.toContain('Alex Garcia');
    const snap110 = await pubSvc.getRevisionSnapshot(asRevisionId(110));
    expect(String(snap110.data['citation'])).not.toContain('Alex Garcia');

    // Additional getEntity single-entity branches: place (summary-only, caption-only), source (single-field),
    // narrative without summary in public mode, private mode passthrough, and media with stripLivingPortraits: false
    const relaxedConfig = parseKinloomConfig({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_BRS_RELAX' },
      privacy: { stripLivingPortraits: false },
    });
    const ports2 = createInMemoryServerPorts(relaxedConfig);
    const fx2 = makeFixtures();
    await ports2.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@example.org', author_name: 'Steward', author_type: 'human' },
      nowIso: '2026-06-10T00:00:00Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_dec',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(fx2.deceasedPerson),
          summary: 'Deceased',
          has_primary_source: true,
        },
        {
          entity_type: 'person',
          entity_id: 'per_liv',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload(fx2.livingPerson),
          summary: 'Living',
          has_primary_source: true,
        },
        {
          entity_type: 'place',
          entity_id: 'plc_sum_only',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({
            ...fx2.placeBare,
            id: 'plc_sum_only',
            summary: 'Mentioned Alex Garcia here.',
          }),
          summary: 'Place sum only',
          has_primary_source: true,
        },
        {
          entity_type: 'place',
          entity_id: 'plc_cap_only',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({
            ...fx2.placeBare,
            id: 'plc_cap_only',
            photo_caption: 'Caption by Alex Garcia.',
          }),
          summary: 'Place cap only',
          has_primary_source: true,
        },
        {
          entity_type: 'source',
          entity_id: 'src_one_field',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({
            id: 'src_one_field',
            citation: 'Single citation mentioning Alex Garcia',
            source_type: 'census',
          }),
          summary: 'Source 1 field',
          has_primary_source: true,
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_no_sum',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar_no_sum',
            slug: 'nar-no-sum',
            title: 'Story for Sidney Jones',
            kind: 'family_story',
            person_ids: ['per_dec'],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            body_md: 'Mentions Alex Garcia in body.',
          }),
          summary: 'Nar no summary',
          has_primary_source: true,
        },
        {
          entity_type: 'media',
          entity_id: 'med_liv_relaxed',
          action: 'create',
          expected_parent_revision_id: null,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_liv_relaxed',
            kind: 'portrait',
            file: '/media/alex.jpg',
            person_id: 'per_liv',
            caption: 'Portrait of Alex Garcia',
          }),
          summary: 'Living portrait',
          has_primary_source: true,
        },
      ],
    });

    const pubRelaxed = new BundleReadService({
      repository: ports2.repository,
      bundleCache: ports2.bundleCache,
      clock: ports2.clock,
      siteConfig: relaxedConfig,
      mode: 'public',
    });
    const privRelaxed = new BundleReadService({
      repository: ports2.repository,
      bundleCache: ports2.bundleCache,
      clock: ports2.clock,
      siteConfig: relaxedConfig,
      mode: 'private',
    });

    expect(
      String(
        (await pubRelaxed.getEntity({ entityType: 'place', entityId: 'plc_sum_only' })).entity['summary']
      )
    ).not.toContain('Alex Garcia');
    expect(
      String(
        (await pubRelaxed.getEntity({ entityType: 'place', entityId: 'plc_cap_only' })).entity[
          'photo_caption'
        ]
      )
    ).not.toContain('Alex Garcia');
    expect(
      String(
        (await pubRelaxed.getEntity({ entityType: 'source', entityId: 'src_one_field' })).entity['citation']
      )
    ).not.toContain('Alex Garcia');
    expect(
      String(
        (await pubRelaxed.getEntity({ entityType: 'narrative', entityId: 'nar_no_sum' })).entity['body_md']
      )
    ).not.toContain('Alex Garcia');
    expect(
      String(
        (await privRelaxed.getEntity({ entityType: 'narrative', entityId: 'nar_no_sum' })).entity['body_md']
      )
    ).toContain('Alex Garcia');
    expect(
      String(
        (await privRelaxed.getEntity({ entityType: 'media', entityId: 'med_liv_relaxed' })).entity['caption']
      )
    ).toContain('Alex Garcia');
  });
});
