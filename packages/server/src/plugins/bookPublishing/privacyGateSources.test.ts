import {
  type ArchiveBundle,
  type KinloomSiteConfig,
  type Person,
  parseKinloomConfig,
  type SourceRecord,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { createKinloomServer } from '../../http/router.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE, createBookPublishingServerPlugin } from '../bookPublishing.js';
import { compileBookIr } from './bookIrCompiler.js';
import { compileArchivalBook } from './compiler.js';
import { compileArchivalBookEpub } from './epubEngine.js';
import { emitEpubFromBookIr } from './epubFromIr.js';
import { createDeterministicPdfRenderer } from './pdfEngine.js';
import { runBookPrivacyGate } from './privacyGate.js';
import { emitTypstVolumeFromIr } from './typstEmitter.js';

const GENERATED_AT_ISO = '2026-12-13T00:00:00.000Z';
const SESSION_SECRET = 'test-book-source-privacy-secret-32-chars!!';

const PRIMARY_LIVING_NAME = 'Alex Garcia';
const ANCESTRAL_LIVING_NAME = 'Jordan Rivera';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Jones Family Archive',
      familyName: 'Jones',
      description: 'Synthetic test archive for book source privacy redaction.',
      baseUrl: 'https://archive.example.com',
      gedcomSourceName: 'JONES_PRIVACY_TEST',
    },
    branches: [{ id: 'jones', label: 'Jones Branch', surnames: ['Jones'], lineageGroups: ['direct'] }],
  });
}

function makeDeceasedPerson(): Person {
  return {
    id: 'p_sidney_jones',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'direct',
    branch: 'jones',
    birth_edtf: '1854-04-12',
    death_edtf: '1928-10-03',
    birth_year: 1854,
    death_year: 1928,
    portrait_url: null,
    thumb_url: null,
    primary_place_id: 'pl_springfield',
    event_count: 1,
    media_count: 0,
  };
}

function makeLivingPerson(id: string, fullName: string, givenName: string, surname: string): Person {
  return {
    id,
    slug: id,
    full_name: fullName,
    given_name: givenName,
    surname,
    alt_names: [],
    sex: 'U',
    is_living: true,
    lineage_group: 'direct',
    branch: 'jones',
    birth_edtf: '1992-06-15',
    death_edtf: '',
    birth_year: 1992,
    death_year: null,
    portrait_url: null,
    thumb_url: null,
    primary_place_id: null,
    event_count: 0,
    media_count: 0,
  };
}

type BundleWithAncestralContext = ArchiveBundle & {
  readonly ancestralContext?: {
    readonly people?: readonly Person[];
  };
};

function makeFixtureBundle(): BundleWithAncestralContext {
  const deceased = makeDeceasedPerson();
  const primaryLiving = makeLivingPerson('p_alex_garcia', PRIMARY_LIVING_NAME, 'Alex', 'Garcia');
  const ancestralLiving = makeLivingPerson('p_jordan_rivera', ANCESTRAL_LIVING_NAME, 'Jordan', 'Rivera');

  const sources: SourceRecord[] = [
    {
      id: 'S1',
      citation: `Family Bible transcription prepared by ${PRIMARY_LIVING_NAME}, 1880.`,
      author: `${PRIMARY_LIVING_NAME} (compiler)`,
      publisher: `${PRIMARY_LIVING_NAME} Family Press`,
      repository: `Private Collection of ${PRIMARY_LIVING_NAME}`,
      source_type: 'authored',
    },
    {
      id: 'S2',
      citation: `County Deed Register abstracted by ${ANCESTRAL_LIVING_NAME}, 1882.`,
      author: `${ANCESTRAL_LIVING_NAME}`,
      publisher: `${ANCESTRAL_LIVING_NAME} Research Notes`,
      repository: `Papers held by ${ANCESTRAL_LIVING_NAME}`,
      source_type: 'derivative',
    },
    {
      id: 'S3',
      citation: '1880 United States Federal Census, Sangamon County, Illinois.',
      author: undefined,
      publisher: '',
      repository: undefined,
      source_type: 'original',
    },
  ];

  return {
    meta: {
      build_mode: 'private',
      generated_at: GENERATED_AT_ISO,
      counts: {
        people: 2,
        living_redacted: 0,
        events: 1,
        residence_spans: 0,
        places: 1,
        sources: sources.length,
        media: 0,
        narratives: 0,
      },
    },
    people: [deceased, primaryLiving],
    events: [
      {
        id: 'ev_sidney_census',
        title: '1880 Federal Census Residence',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'census',
        edtf_date: '1880-06-10',
        display_date: '10 June 1880',
        year: 1880,
        time_min: 1880,
        time_max: 1880,
        place_id: 'pl_springfield',
        summary: 'Sidney Jones enumerated in Sangamon County, Illinois.',
        participants: [{ person_id: deceased.id, role: 'primary' }],
        sources: [
          { source_id: 'S1', confidence: 'high' },
          { source_id: 'S2', confidence: 'medium' },
          { source_id: 'S3', confidence: 'high' },
        ],
      },
    ],
    residence_spans: [],
    places: [
      {
        id: 'pl_springfield',
        slug: 'springfield-il',
        name: 'Springfield',
        full_name: 'Springfield, Sangamon County, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.7817,
        lng: -89.6501,
        summary: 'Historic Illinois county seat.',
      },
    ],
    place_ancestors: {
      pl_springfield: ['pl_springfield'],
    },
    kinship: [],
    sources,
    media: [],
    narratives: [],
    ancestralContext: {
      people: [ancestralLiving],
    },
  };
}

describe('Book source metadata privacy redaction', () => {
  it('scrubs living names from citation, author, publisher, and repository in runBookPrivacyGate without mutating inputs', () => {
    const siteConfig = makeSiteConfig();
    const bundle = makeFixtureBundle();
    const originalSourcesSnapshot = structuredClone(bundle.sources);

    const pub = runBookPrivacyGate({
      bundle,
      siteConfig,
      edition: 'public',
      includeLiving: false,
      allowLivingPortraits: false,
      acknowledgeReviewFlags: true,
      referenceYear: 2026,
    });

    const s1 = pub.sources.find((s) => s.id === 'S1');
    const s2 = pub.sources.find((s) => s.id === 'S2');
    const s3 = pub.sources.find((s) => s.id === 'S3');

    expect(s1).toBeDefined();
    expect(s1?.citation).not.toContain(PRIMARY_LIVING_NAME);
    expect(s1?.author).not.toContain(PRIMARY_LIVING_NAME);
    expect(s1?.publisher).not.toContain(PRIMARY_LIVING_NAME);
    expect(s1?.repository).not.toContain(PRIMARY_LIVING_NAME);
    expect(s1?.citation).toContain('Living');
    expect(s1?.author).toContain('Living');
    expect(s1?.publisher).toContain('Living');
    expect(s1?.repository).toContain('Living');

    // Ancestral context living person must also be scrubbed from all four fields
    expect(s2).toBeDefined();
    expect(s2?.citation).not.toContain(ANCESTRAL_LIVING_NAME);
    expect(s2?.author).not.toContain(ANCESTRAL_LIVING_NAME);
    expect(s2?.publisher).not.toContain(ANCESTRAL_LIVING_NAME);
    expect(s2?.repository).not.toContain(ANCESTRAL_LIVING_NAME);
    expect(s2?.author).toContain('Living');
    expect(s2?.publisher).toContain('Living');
    expect(s2?.repository).toContain('Living');

    // Sources with undefined or empty optional metadata fields are preserved cleanly
    expect(s3).toBeDefined();
    expect(s3?.citation).toBe('1880 United States Federal Census, Sangamon County, Illinois.');
    expect(s3?.author).toBeUndefined();
    expect(s3?.publisher).toBe('');
    expect(s3?.repository).toBeUndefined();

    // Cached bundle.sources must never be mutated in place
    expect(bundle.sources).toEqual(originalSourcesSnapshot);

    // Private edition with includeLiving: true retains all four fields unchanged
    const priv = runBookPrivacyGate({
      bundle,
      siteConfig,
      edition: 'private',
      includeLiving: true,
      allowLivingPortraits: false,
      referenceYear: 2026,
    });

    const privS1 = priv.sources.find((s) => s.id === 'S1');
    const privS2 = priv.sources.find((s) => s.id === 'S2');
    expect(privS1?.citation).toContain(PRIMARY_LIVING_NAME);
    expect(privS1?.author).toContain(PRIMARY_LIVING_NAME);
    expect(privS1?.publisher).toContain(PRIMARY_LIVING_NAME);
    expect(privS1?.repository).toContain(PRIMARY_LIVING_NAME);
    expect(privS2?.citation).toContain(ANCESTRAL_LIVING_NAME);
    expect(privS2?.author).toContain(ANCESTRAL_LIVING_NAME);
    expect(privS2?.publisher).toContain(ANCESTRAL_LIVING_NAME);
    expect(privS2?.repository).toContain(ANCESTRAL_LIVING_NAME);
  });

  it('scrubs living names across compileBookIr, Typst, EPUB from IR, HTML book, and legacy EPUB in public edition while preserving them in private edition', async () => {
    const siteConfig = makeSiteConfig();
    const bundle = makeFixtureBundle();

    const publicIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        acknowledgeReviewFlags: true,
        referenceYear: 2026,
        generatedAtIso: GENERATED_AT_ISO,
      },
    });

    const pubEndnoteS1 = publicIr.endnotes.find((n) => n.sourceId === 'S1');
    const pubEndnoteS2 = publicIr.endnotes.find((n) => n.sourceId === 'S2');
    expect(pubEndnoteS1).toBeDefined();
    expect(pubEndnoteS2).toBeDefined();

    for (const endnote of [pubEndnoteS1, pubEndnoteS2]) {
      for (const canary of [PRIMARY_LIVING_NAME, ANCESTRAL_LIVING_NAME]) {
        expect(endnote?.title).not.toContain(canary);
        expect(endnote?.author ?? '').not.toContain(canary);
        expect(endnote?.formattedText).not.toContain(canary);
        expect(endnote?.formattedHtml).not.toContain(canary);
      }
    }

    const firstVolume = publicIr.volumes[0];
    expect(firstVolume).toBeDefined();
    const pubTypst = emitTypstVolumeFromIr(publicIr, firstVolume!, {
      trimPreset: 'quarto-8.5x11',
    });
    const pubEpub = emitEpubFromBookIr(publicIr);
    const pubEpubText = new TextDecoder().decode(pubEpub.bytes);

    const pubHtmlBook = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        acknowledgeReviewFlags: true,
        referenceYear: 2026,
        generatedAtIso: GENERATED_AT_ISO,
      },
    });

    const pubLegacyEpub = await compileArchivalBookEpub({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        referenceYear: 2026,
        generatedAtIso: GENERATED_AT_ISO,
      },
    });
    const pubLegacyEpubText = new TextDecoder().decode(pubLegacyEpub.bytes);

    for (const canary of [PRIMARY_LIVING_NAME, ANCESTRAL_LIVING_NAME]) {
      expect(pubTypst).not.toContain(canary);
      expect(pubEpubText).not.toContain(canary);
      expect(pubHtmlBook.interiorHtml).not.toContain(canary);
      expect(pubHtmlBook.coverHtml).not.toContain(canary);
      expect(pubLegacyEpubText).not.toContain(canary);
    }

    // Private edition with includeLiving: true preserves source metadata unchanged
    const privateIr = await compileBookIr({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: false,
        referenceYear: 2026,
        generatedAtIso: GENERATED_AT_ISO,
      },
    });

    const privEndnoteS1 = privateIr.endnotes.find((n) => n.sourceId === 'S1');
    const privEndnoteS2 = privateIr.endnotes.find((n) => n.sourceId === 'S2');
    expect(privEndnoteS1?.title).toContain(PRIMARY_LIVING_NAME);
    expect(privEndnoteS1?.author).toContain(PRIMARY_LIVING_NAME);
    expect(privEndnoteS1?.formattedText).toContain(PRIMARY_LIVING_NAME);
    expect(privEndnoteS2?.title).toContain(ANCESTRAL_LIVING_NAME);
    expect(privEndnoteS2?.author).toContain(ANCESTRAL_LIVING_NAME);
    expect(privEndnoteS2?.formattedText).toContain(ANCESTRAL_LIVING_NAME);

    const privTypst = emitTypstVolumeFromIr(privateIr, privateIr.volumes[0]!, {
      trimPreset: 'quarto-8.5x11',
    });
    const privEpubText = new TextDecoder().decode(emitEpubFromBookIr(privateIr).bytes);
    expect(privTypst).toContain(PRIMARY_LIVING_NAME);
    expect(privEpubText).toContain(PRIMARY_LIVING_NAME);
  });

  it('scrubs living names from source metadata in POST /api/plugins/book-publishing/member/compile', async () => {
    const ORIGIN = 'https://archive.example.com';
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);

    await ports.repository.upsertUser({
      email: 'steward@example.org',
      display_name: 'Steward',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-12-01T10:00:00.000Z',
      last_login_at: '2026-12-01T10:00:00.000Z',
    });

    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: ports.clock as FixedClock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'steward@example.org',
        display_name: 'Steward',
        role: 'admin',
      },
    });
    const authCookie = `${getSessionCookieName(true)}=${token}`;

    const seedRes = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T10:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p_sidney_jones',
          slug: 'sidney-jones',
          expected_parent_revision_id: null,
          summary: 'Seed deceased ancestor',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p_sidney_jones',
            slug: 'sidney-jones',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'F',
            is_living: false,
            lineage_group: 'direct',
            branch: 'jones',
            birth_edtf: '1854',
            death_edtf: '1928',
            portrait_url: null,
          }),
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p_alex_garcia',
          slug: 'alex-garcia',
          expected_parent_revision_id: null,
          summary: 'Seed living relative',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p_alex_garcia',
            slug: 'alex-garcia',
            full_name: PRIMARY_LIVING_NAME,
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'direct',
            branch: 'jones',
            birth_edtf: '1992',
            death_edtf: '',
            portrait_url: null,
          }),
        },
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'S1',
          expected_parent_revision_id: null,
          summary: 'Seed source with living name in metadata',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'S1',
            citation: `Family Bible transcription prepared by ${PRIMARY_LIVING_NAME}, 1880.`,
            author: `${PRIMARY_LIVING_NAME} (compiler)`,
            publisher: `${PRIMARY_LIVING_NAME} Family Press`,
            repository: `Private Collection of ${PRIMARY_LIVING_NAME}`,
            source_type: 'authored',
            confidence: 'high',
          }),
        },
        {
          action: 'create',
          entity_type: 'event',
          entity_id: 'ev_sidney_census',
          expected_parent_revision_id: null,
          summary: 'Seed census event citing S1',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'ev_sidney_census',
            title: '1880 Federal Census Residence',
            event_type: 'census',
            scope: 'personal',
            event_kind: 'point_event',
            edtf_date: '1880',
            place_id: null,
            summary: 'Sidney Jones enumerated in Illinois.',
            participants: [{ person_id: 'p_sidney_jones', role: 'primary' }],
            sources: [{ source_id: 'S1', confidence: 'high' }],
          }),
        },
      ],
    });
    expect(seedRes.kind).toBe('committed');

    const capturedHtmlPayloads: string[] = [];
    const baseRenderer = createDeterministicPdfRenderer();
    const capturingRenderer = {
      adapterKind: 'cloudflare-browser-rendering' as const,
      renderInterior: async (doc: Parameters<typeof baseRenderer.renderInterior>[0]) => {
        capturedHtmlPayloads.push(doc.interiorHtml);
        return baseRenderer.renderInterior(doc);
      },
      renderCover: async (
        doc: Parameters<typeof baseRenderer.renderCover>[0],
        override?: Parameters<typeof baseRenderer.renderCover>[1]
      ) => {
        capturedHtmlPayloads.push(doc.coverHtml);
        return baseRenderer.renderCover(doc, override);
      },
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: capturingRenderer,
      artifactSigningSecret: 'book-source-privacy-artifact-secret-0123456',
    });
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });

    const memberRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: authCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          format: 'portrait-pdf',
        }),
      })
    );
    expect(memberRes.status, await memberRes.clone().text()).toBe(200);
    expect(capturedHtmlPayloads.length).toBeGreaterThanOrEqual(2);
    for (const html of capturedHtmlPayloads) {
      expect(html).not.toContain(PRIMARY_LIVING_NAME);
    }

    const epubRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: authCookie,
          origin: ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          format: 'epub',
        }),
      })
    );
    expect(epubRes.status, await epubRes.clone().text()).toBe(200);
    const epubJson = (await epubRes.json()) as {
      artifacts?: { epub_url?: string };
    };
    const epubDownloadUrl = epubJson.artifacts?.epub_url;
    expect(epubDownloadUrl).toBeTruthy();
    if (epubDownloadUrl) {
      const downloadRes = await server.fetch(
        new Request(epubDownloadUrl.startsWith('http') ? epubDownloadUrl : `${ORIGIN}${epubDownloadUrl}`, {
          method: 'GET',
          headers: { cookie: authCookie },
        })
      );
      expect(downloadRes.status).toBe(200);
      const epubBytes = new Uint8Array(await downloadRes.arrayBuffer());
      const epubText = new TextDecoder().decode(epubBytes);
      expect(epubText).not.toContain(PRIMARY_LIVING_NAME);
    }
  });
});
