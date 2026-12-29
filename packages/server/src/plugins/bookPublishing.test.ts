import {
  type ArchiveBundle,
  type AtomicMutationOp,
  type BundleCache,
  compileArchive,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Place,
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { FixedClock } from '../adapters/systemClock.js';
import { base64UrlEncodeString, hmacSignBase64Url, sha256Hex } from '../crypto.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import { loadArchiveBundleForBook } from './bookPublishing/archiveReadiness.js';
import { compileArchivalBook } from './bookPublishing/compiler.js';
import {
  BOOK_TRIM_PRESETS,
  computeCoverDimensionsOffline,
  computeInsideGutterIn,
  computeInteriorGeometry,
  computeOfflineSpineWidthIn,
  evaluateImageDpi,
  inchesToMm,
  normalizeBookPageCount,
  resolveLuluPodPackageId,
} from './bookPublishing/geometry.js';
import {
  InMemoryBookPublishingJobsStore,
  isMissingBookPublishingTableError,
  SqlBookPublishingJobsStore,
} from './bookPublishing/jobsStore.js';
import {
  CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE,
  type CloudflareBrowserBinding,
  createCloudflareBrowserBindingPdfRenderer,
  createCloudflareBrowserPdfRenderer,
  createDeterministicPdfRenderer,
  encodePdfLiteralString,
  inspectPdfPrepress,
  isCloudflareBrowserQuickActionBinding,
  stampPdfPrepressBoxes,
} from './bookPublishing/pdfEngine.js';
import { BookPrivacyError, runBookPrivacyGate } from './bookPublishing/privacyGate.js';
import {
  createLuluBookPublisherAdapter,
  createMockBookPublisherAdapter,
  LULU_PRODUCTION_BASE_URL,
  LULU_SANDBOX_BASE_URL,
  mapLuluStatusToBookPrintJobStatus,
  parseDecimalDollarsToCents,
  signLuluWebhookHmacHex,
  verifyLuluWebhookHmac,
} from './bookPublishing/publishers.js';
import { createBookPublishingRuntimeContext } from './bookPublishing/runtimeContext.js';
import {
  BOOK_PUBLISHING_MEDIA_ROUTE,
  createBookPublishingServerPlugin,
} from './bookPublishing/serverPlugin.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_ESTIMATE_ROUTE,
  BOOK_PUBLISHING_JOBS_ROUTE,
  BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  BOOK_PUBLISHING_STATUS_ROUTE,
  BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
  type BookPhysicalSpec,
  type BookShippingAddress,
  type PdfRendererPort,
} from './bookPublishing/types.js';

const SESSION_SECRET = 'test-book-publishing-secret-at-least-32-chars!!';

const SAMPLE_ADDRESS: BookShippingAddress = {
  name: 'Rowan Alder',
  street1: '100 Maple Archival Lane',
  city: 'Springfield',
  stateCode: 'IL',
  countryCode: 'US',
  postalCode: '62701',
  phoneNumber: '+15555550100',
};

function makeSyntheticSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Alder Family Chronicle',
      familyName: 'Alder Family',
      gedcomSourceName: 'ALDER_BOOK_TEST',
      description: 'Synthetic historical family chronicle for archival print verification.',
    },
    branches: [
      {
        id: 'alder',
        label: 'Alder Branch',
        surnames: ['Alder'],
        lineageGroups: ['direct'],
      },
      {
        id: 'cedar',
        label: 'Cedar Branch',
        surnames: ['Cedar'],
        lineageGroups: ['collateral'],
      },
    ],
    lineageSections: [
      {
        id: 'founding-alders',
        title: 'Founding Alder Generation',
        subtitle: 'Primary settlers and documented land grants',
        lineageGroups: ['direct'],
        branchId: 'alder',
      },
    ],
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
    },
  });
}

function makeSyntheticRawArchive(): {
  people: RawPerson[];
  events: RawEvent[];
  places: Place[];
  sources: SourceRecord[];
  kinship: Array<{ from: string; to: string; relation: 'parent' | 'child' | 'spouse' }>;
  media: MediaItem[];
  narratives: Narrative[];
} {
  const people: RawPerson[] = [
    {
      id: 'p-thomas',
      slug: 'thomas-alder',
      full_name: 'Thomas Alder',
      given_name: 'Thomas',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'direct',
      branch: 'alder',
      birth_edtf: '1840-03-14',
      death_edtf: '1912-11-02',
      portrait_url: '/media/thomas-portrait.jpg',
    },
    {
      id: 'p-clara',
      slug: 'clara-cedar',
      full_name: 'Clara Cedar',
      given_name: 'Clara',
      surname: 'Cedar',
      alt_names: ['Clara Alder'],
      sex: 'F',
      is_living: false,
      lineage_group: 'collateral',
      branch: 'cedar',
      birth_edtf: '1844-07-19',
      death_edtf: '1919-04-08',
      portrait_url: null,
    },
    {
      id: 'p-living-morgan',
      slug: 'morgan-alder',
      full_name: 'Morgan SecretLiving Alder',
      given_name: 'Morgan',
      surname: 'Alder',
      alt_names: ['Morgie SecretAlias'],
      sex: 'X',
      is_living: true,
      lineage_group: 'direct',
      branch: 'alder',
      birth_edtf: '1992-05-10',
      death_edtf: '',
      portrait_url: '/media/living-morgan-portrait.jpg',
    },
  ];

  const places: Place[] = [
    {
      id: 'pl-springfield',
      slug: 'springfield-il',
      name: 'Springfield',
      full_name: 'Springfield, Sangamon County, Illinois',
      place_type: 'town',
      parent_id: null,
      lat: 39.7817,
      lng: -89.6501,
      summary: 'County seat where Thomas Alder operated a mill and Morgan SecretLiving Alder visited.',
    },
    {
      id: 'pl-lexington',
      slug: 'lexington-ky',
      name: 'Lexington',
      full_name: 'Lexington, Fayette County, Kentucky',
      place_type: 'town',
      parent_id: null,
      lat: 38.0406,
      lng: -84.5037,
      summary: 'Early homestead prior to the Illinois migration.',
    },
  ];

  const sources: SourceRecord[] = [
    {
      id: 'src-census-1880',
      citation: '1880 U.S. Federal Census, Sangamon County, Illinois, p. 42.',
      author: 'U.S. Census Bureau',
      publisher: 'National Archives',
      source_type: 'census',
      repository: 'NARA',
    },
    {
      id: 'src-deed-1868',
      citation: 'Sangamon County Land Deed Book 12, p. 88 (1868).',
      author: 'County Recorder',
      publisher: 'Sangamon County',
      source_type: 'deed',
    },
  ];

  const events: RawEvent[] = [
    {
      id: 'ev-thomas-birth',
      title: 'Birth of Thomas Alder',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1840-03-14',
      place_id: 'pl-lexington',
      summary: 'Born in Fayette County, Kentucky.',
      participants: [{ person_id: 'p-thomas', role: 'subject' }],
      sources: [{ source_id: 'src-census-1880', confidence: 'high' }],
    },
    {
      id: 'ev-migration-1868',
      title: 'Settlement in Springfield',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1868-06-01',
      place_id: 'pl-springfield',
      summary: 'Thomas Alder and Clara Cedar acquired farmland near Springfield.',
      participants: [
        { person_id: 'p-thomas', role: 'subject' },
        { person_id: 'p-clara', role: 'spouse' },
      ],
      sources: [{ source_id: 'src-deed-1868', confidence: 'high' }],
    },
    {
      id: 'ev-living-birth',
      title: 'Birth of Morgan SecretLiving Alder',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1992-05-10',
      place_id: 'pl-springfield',
      summary: 'Private living relative birth event.',
      participants: [{ person_id: 'p-living-morgan', role: 'subject' }],
      sources: [],
    },
  ];

  const kinship: Array<{ from: string; to: string; relation: 'parent' | 'child' | 'spouse' }> = [
    { from: 'p-thomas', to: 'p-clara', relation: 'spouse' },
    { from: 'p-thomas', to: 'p-living-morgan', relation: 'parent' },
  ];

  const media: MediaItem[] = [
    {
      id: 'med-thomas-1',
      kind: 'portrait',
      person_id: 'p-thomas',
      file: 'media/thomas-1880.jpg',
      caption: 'Tintype portrait of Thomas Alder (1880) with note mentioning Morgan SecretLiving Alder.',
      date_edtf: '1880',
      provenance: 'Alder Trunk Collection',
    },
    {
      id: 'med-living-1',
      kind: 'portrait',
      person_id: 'p-living-morgan',
      file: 'media/living-morgan-2024.jpg',
      caption: 'Private modern photo of Morgan SecretLiving Alder.',
      date_edtf: '2024',
      provenance: 'Private Family Camera',
    },
  ];

  const narratives: Narrative[] = [
    {
      id: 'nar-thomas-mill',
      slug: 'thomas-alder-mill',
      kind: 'biography',
      subject_person_id: 'p-thomas',
      title: 'The Springfield Mill Years',
      summary: 'Account of the grist mill built in 1868.',
      body_md:
        '# The Mill\n\nThomas Alder operated a mill in Springfield. Descendant Morgan SecretLiving Alder later preserved the ledger.',
      person_ids: ['p-thomas', 'p-living-morgan'],
      place_ids: ['pl-springfield'],
      event_ids: ['ev-migration-1868'],
      source_ids: ['src-census-1880', 'src-deed-1868'],
    },
  ];

  return { people, events, places, sources, kinship, media, narratives };
}

function makeSyntheticBundle(): { bundle: ArchiveBundle; siteConfig: KinloomSiteConfig } {
  const siteConfig = makeSyntheticSiteConfig();
  const raw = makeSyntheticRawArchive();
  const { bundle } = compileArchive({
    ...raw,
    siteConfig,
    mode: 'private',
    generatedAt: '2026-11-27T12:00:00.000Z',
    referenceYear: 2026,
  });
  // Re-attach raw media so tests prove runBookPrivacyGate strips living media even if an unredacted bundle arrives.
  return { bundle: { ...bundle, media: raw.media }, siteConfig };
}

async function createSessionCookie(params: {
  clock: FixedClock;
  email: string;
  role: 'admin' | 'editor';
  displayName: string;
}): Promise<string> {
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: params.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: params.email,
      display_name: params.displayName,
      role: params.role,
    },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

async function seedInMemoryRepo(ports: ReturnType<typeof createInMemoryServerPorts>) {
  const raw = makeSyntheticRawArchive();
  const makeOp = (
    entity_type: AtomicMutationOp['entity_type'],
    entity_id: string,
    payload: Record<string, unknown>,
    slug?: string | null
  ): AtomicMutationOp => ({
    entity_type,
    entity_id,
    slug: slug ?? null,
    action: 'create',
    expected_parent_revision_id: null,
    summary: `Seed ${entity_type} ${entity_id}`,
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload(payload),
  });

  const ops: AtomicMutationOp[] = [
    ...raw.people.map((p) => makeOp('person', p.id, p, p.slug)),
    ...raw.places.map((pl) => makeOp('place', pl.id, pl, pl.slug)),
    ...raw.sources.map((s) => makeOp('source', s.id, s)),
    ...raw.events.map((e) => makeOp('event', e.id, e)),
    ...raw.media.map((m) => makeOp('media', m.id, m)),
    ...raw.narratives.map((n) => makeOp('narrative', n.id, n, n.slug)),
    ...raw.kinship.map((k, idx) => makeOp('kinship_edge', `k-${idx}`, k)),
  ];

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
    nowIso: '2026-11-27T12:00:00.000Z',
    operations: ops,
  });
}

describe('book prepress geometry and pagination math', () => {
  it('computes exact bleed, MediaBox, BleedBox, TrimBox, and mm conversions for all landscape presets', () => {
    const usLetter = computeInteriorGeometry({
      trimPreset: 'us-letter-landscape',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 120,
    });
    expect(usLetter.bleedWidthIn).toBe(11.25);
    expect(usLetter.bleedHeightIn).toBe(8.75);
    expect(usLetter.mediaBoxPt).toEqual({ x0: 0, y0: 0, x1: 810, y1: 630 });
    expect(usLetter.trimBoxPt).toEqual({ x0: 9, y0: 9, x1: 801, y1: 621 });
    expect(usLetter.insideGutterIn).toBe(0.625);
    expect(inchesToMm(11)).toBe(279.4);

    const a4 = computeInteriorGeometry({
      trimPreset: 'a4-landscape',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      interiorPageCount: 320,
    });
    expect(a4.bleedWidthIn).toBe(11.94);
    expect(a4.bleedHeightIn).toBe(8.52);
    expect(a4.insideGutterIn).toBe(0.875);
    expect(BOOK_TRIM_PRESETS['photo-10x8-landscape'].luluTrimToken).toBe('1000X0800');
    expect(BOOK_TRIM_PRESETS['small-9x7-landscape'].luluTrimToken).toBe('0900X0700');
  });

  it('enforces 24..800 even page counts, stepped gutters, and spine tiers', () => {
    expect(normalizeBookPageCount(10)).toEqual({
      rawPages: 10,
      finalPages: 24,
      paddingPages: 14,
      ledgerPages: 14,
      versoPad: false,
    });
    expect(normalizeBookPageCount(25)).toEqual({
      rawPages: 25,
      finalPages: 26,
      paddingPages: 1,
      ledgerPages: 0,
      versoPad: true,
    });
    expect(() => normalizeBookPageCount(0)).toThrow(RangeError);
    expect(() => normalizeBookPageCount(801)).toThrow(/800-page hardcover/);

    expect(computeInsideGutterIn(150)).toBe(0.625);
    expect(computeInsideGutterIn(200)).toBe(0.75);
    expect(computeInsideGutterIn(400)).toBe(0.875);
    expect(computeInsideGutterIn(600)).toBe(1.0);

    expect(computeOfflineSpineWidthIn(40, '80lb-coated-white-color')).toBe(0.25);
    expect(computeOfflineSpineWidthIn(120, '80lb-coated-white-color')).toBe(0.5);
    expect(computeOfflineSpineWidthIn(160, '80lb-coated-white-color')).toBe(0.625);
    expect(computeOfflineSpineWidthIn(180, '80lb-coated-white-color')).toBe(0.6875);
    expect(computeOfflineSpineWidthIn(210, '80lb-coated-white-color')).toBe(0.75);
    expect(computeOfflineSpineWidthIn(300, '80lb-coated-white-color')).toBe(0.9375);
    expect(computeOfflineSpineWidthIn(100, '60lb-uncoated-white-color')).toBe(0.5625);
  });

  it('computes exact wraparound cover dimensions, omits spine text below 80 pages, and reserves barcode zone', () => {
    const cover120 = computeCoverDimensionsOffline({
      trimPreset: 'us-letter-landscape',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 120,
    });
    expect(cover120.totalWidthIn).toBe(24.0);
    expect(cover120.totalHeightIn).toBe(10.0);
    expect(cover120.totalWidthPt).toBe(1728);
    expect(cover120.totalHeightPt).toBe(720);
    expect(cover120.allowSpineText).toBe(true);
    expect(cover120.providerSku).toBe('1100X0850.FC.PRE.CW.080CW444.GXX');
    expect(cover120.barcodeClearanceIn).toEqual({ xIn: 9.25, yIn: 1.25, widthIn: 2, heightIn: 1.25 });

    const cover40 = computeCoverDimensionsOffline({
      trimPreset: 'a4-landscape',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      interiorPageCount: 40,
    });
    expect(cover40.allowSpineText).toBe(false);
    expect(cover40.maxSpineTextHeightIn).toBe(0);
    expect(
      resolveLuluPodPackageId({
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        interiorPageCount: 40,
      })
    ).toBe('1169X0827.FC.PRE.CW.060UC444.MXX');
  });

  it('classifies raster DPI across pass, warn, and low tiers with recommended frame sizing', () => {
    const pass = evaluateImageDpi({
      mediaId: 'm1',
      file: 'hi.jpg',
      widthPx: 1800,
      heightPx: 1200,
      placedWidthIn: 4.5,
      placedHeightIn: 3.25,
    });
    expect(pass.status).toBe('pass');
    expect(pass.effectiveDpi).toBe(369);

    const warn = evaluateImageDpi({
      mediaId: 'm2',
      file: 'med.jpg',
      widthPx: 1100,
      heightPx: 800,
      placedWidthIn: 4.5,
      placedHeightIn: 3.25,
    });
    expect(warn.status).toBe('warn');

    const low = evaluateImageDpi({
      mediaId: 'm3',
      file: 'lo.jpg',
      widthPx: 600,
      heightPx: 400,
      placedWidthIn: 4.5,
      placedHeightIn: 3.25,
    });
    expect(low.status).toBe('low');
    expect(low.recommendedWidthIn).toBeLessThan(4.5);
  });
});

describe('mandatory living-person privacy redaction gate and compiler', () => {
  it('excludes living people, private media, and scrubs living names from HTML and PDF in public edition', async () => {
    const { bundle, siteConfig } = makeSyntheticBundle();
    const compiled = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'public',
        dedication: 'Dedicated to Thomas Alder and Morgan SecretLiving Alder.',
        imageDimensionsByFile: {
          'media/thomas-1880.jpg': { widthPx: 700, heightPx: 500 },
        },
      },
    });

    expect(compiled.report.counts.includedPeople).toBe(2);
    expect(compiled.report.counts.excludedLivingPeople).toBe(1);
    expect(compiled.report.counts.excludedLivingMedia).toBe(1);
    expect(compiled.report.counts.finalPageCount).toBeGreaterThanOrEqual(24);
    expect(compiled.report.counts.finalPageCount % 2).toBe(0);
    expect(compiled.report.warnings.some((w) => w.code === 'low_resolution_image')).toBe(true);

    // Living person name, alias, and private photo file must NEVER appear in compiled HTML or index
    expect(compiled.interiorHtml).not.toContain('Morgan SecretLiving Alder');
    expect(compiled.interiorHtml).not.toContain('Morgie SecretAlias');
    expect(compiled.interiorHtml).not.toContain('living-morgan-2024.jpg');
    expect(compiled.coverHtml).not.toContain('Morgan SecretLiving Alder');
    expect(compiled.indexEntries.some((e) => e.term.includes('Morgan'))).toBe(false);
    expect(compiled.interiorHtml).toContain('Thomas Alder');
    expect(compiled.interiorHtml).toContain('1880 U.S. Federal Census');

    // Render deterministic interior + cover PDFs and inspect actual binary output
    const renderer = createDeterministicPdfRenderer();
    const interiorBytes = await renderer.renderInterior(compiled);
    const coverBytes = await renderer.renderCover(compiled);

    const interiorInfo = inspectPdfPrepress(interiorBytes);
    expect(interiorInfo.validHeader).toBe(true);
    expect(interiorInfo.validEof).toBe(true);
    expect(interiorInfo.pageCount).toBe(compiled.report.counts.finalPageCount);
    expect(interiorInfo.mediaBoxPt).toEqual({ x0: 0, y0: 0, x1: 810, y1: 630 });
    expect(interiorInfo.trimBoxPt).toEqual({ x0: 9, y0: 9, x1: 801, y1: 621 });
    expect(interiorInfo.rawText).toContain('Thomas Alder');
    expect(interiorInfo.rawText).not.toContain('Morgan SecretLiving Alder');
    expect(interiorInfo.rawText).not.toContain('living-morgan-2024.jpg');

    const coverInfo = inspectPdfPrepress(coverBytes);
    expect(coverInfo.validHeader).toBe(true);
    expect(coverInfo.validEof).toBe(true);
    expect(coverInfo.pageCount).toBe(1);
    expect(coverInfo.mediaBoxPt?.x1).toBe(compiled.report.coverDimensions.totalWidthPt);
    expect(coverInfo.mediaBoxPt?.y1).toBe(compiled.report.coverDimensions.totalHeightPt);
  });

  it('fails closed when public privacy review flags exist unless acknowledged, and gates private edition', () => {
    const { bundle, siteConfig } = makeSyntheticBundle();
    // Inject an event whose summary mentions a living person without listing them as a participant
    const flaggedBundle: ArchiveBundle = {
      ...bundle,
      events: [
        ...bundle.events,
        {
          id: 'ev-unlinked-mention',
          title: 'Town Reunion',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1900',
          display_date: '1900',
          year: 1900,
          time_min: 19000101,
          time_max: 19001231,
          place_id: 'pl-springfield',
          summary: 'Later researched by Morgan SecretLiving Alder.',
          participants: [{ person_id: 'p-thomas', role: 'subject' }],
          sources: [],
        },
      ],
    };

    expect(() =>
      runBookPrivacyGate({
        bundle: flaggedBundle,
        siteConfig,
        edition: 'public',
        referenceYear: 2026,
      })
    ).toThrow(BookPrivacyError);

    const acknowledged = compileArchivalBook({
      bundle: flaggedBundle,
      siteConfig,
      options: { edition: 'public', acknowledgeReviewFlags: true, referenceYear: 2026 },
    });
    expect(acknowledged.report.privacy.reviewFlagsDetected).toBeGreaterThan(0);
    expect(acknowledged.report.privacy.reviewFlagsAcknowledged).toBe(true);
    expect(acknowledged.interiorHtml).not.toContain('Morgan SecretLiving Alder');

    expect(() =>
      runBookPrivacyGate({
        bundle,
        siteConfig,
        edition: 'private',
        referenceYear: 2026,
      })
    ).toThrow(/includeLiving/);

    const privateEdition = compileArchivalBook({
      bundle,
      siteConfig,
      options: {
        edition: 'private',
        includeLiving: true,
        allowLivingPortraits: false,
        branchId: 'alder',
        proofMarks: true,
        referenceYear: 2026,
      },
    });
    expect(privateEdition.report.edition).toBe('private');
    expect(privateEdition.report.colophonNotice).toBe('Private Family Edition. Not for Public Distribution.');
    expect(privateEdition.report.counts.includedPeople).toBe(2); // Thomas + Morgan in alder branch
    expect(privateEdition.report.counts.excludedLivingMedia).toBe(1); // living portrait still stripped
  });

  it('escapes PDF literal characters and supports Cloudflare Browser Rendering adapter', async () => {
    expect(encodePdfLiteralString('A (test) \\ — “quoted”')).toBe('A \\(test\\) \\\\ \\227 \\223quoted\\224');

    const calls: string[] = [];
    const cfRenderer = createCloudflareBrowserPdfRenderer({
      accountId: 'acct-123',
      apiToken: 'cf-token',
      fetchImpl: async (input) => {
        calls.push(String(input));
        return new Response(new TextEncoder().encode('%PDF-1.4\n%%EOF\n'), { status: 200 });
      },
    });

    const { bundle, siteConfig } = makeSyntheticBundle();
    const compiled = compileArchivalBook({ bundle, siteConfig, options: { edition: 'public' } });
    const interior = await cfRenderer.renderInterior(compiled);
    const cover = await cfRenderer.renderCover(compiled);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('/accounts/acct-123/browser-rendering/pdf');
    expect(inspectPdfPrepress(interior).validHeader).toBe(true);
    expect(inspectPdfPrepress(cover).validHeader).toBe(true);

    const failingRenderer = createCloudflareBrowserPdfRenderer({
      accountId: 'acct-123',
      apiToken: 'bad',
      fetchImpl: async () => new Response('unauthorized', { status: 401 }),
    });
    await expect(failingRenderer.renderInterior(compiled)).rejects.toThrow(/401/);
  });
});

describe('BookPublisherProvider adapters (Lulu Print API & Mock)', () => {
  it('parses decimal dollar amounts into exact integer cents and maps Lulu statuses', () => {
    expect(parseDecimalDollarsToCents('54.06')).toBe(5406);
    expect(parseDecimalDollarsToCents('0.995')).toBe(100);
    expect(parseDecimalDollarsToCents(12.5)).toBe(1250);
    expect(parseDecimalDollarsToCents(null)).toBe(0);
    expect(() => parseDecimalDollarsToCents('not-a-number')).toThrow(RangeError);

    expect(mapLuluStatusToBookPrintJobStatus('UNPAID')).toBe('created');
    expect(mapLuluStatusToBookPrintJobStatus('NORMALIZING')).toBe('validating');
    expect(mapLuluStatusToBookPrintJobStatus('PRODUCTION_READY')).toBe('ready_for_production');
    expect(mapLuluStatusToBookPrintJobStatus('IN_PRODUCTION')).toBe('in_production');
    expect(mapLuluStatusToBookPrintJobStatus('SHIPPED')).toBe('shipped');
    expect(mapLuluStatusToBookPrintJobStatus('REJECTED')).toBe('rejected');
    expect(mapLuluStatusToBookPrintJobStatus('CANCELED')).toBe('canceled');
  });

  it('handles Lulu OAuth2 token caching, 401 token refresh, dimensions, cost quote, preflight, print job, and HMAC verification', async () => {
    let tokenFetches = 0;
    let costCalls = 0;
    const requestedUrls: string[] = [];

    const lulu = createLuluBookPublisherAdapter({
      environment: 'sandbox',
      clientId: 'lulu-key',
      clientSecret: 'lulu-secret-value',
      webhookSecret: 'webhook-signing-secret',
      nowMs: () => 1_760_000_000_000,
      fetchImpl: async (input, init) => {
        const url = String(input);
        requestedUrls.push(url);

        if (url.endsWith('/openid-connect/token')) {
          tokenFetches += 1;
          return new Response(
            JSON.stringify({ access_token: `tok-${tokenFetches}`, expires_in: 3600, token_type: 'bearer' }),
            { status: 200 }
          );
        }
        if (url.endsWith('/cover-dimensions/')) {
          return new Response(JSON.stringify({ width: '24.000', height: '10.000', unit: 'inch' }), {
            status: 200,
          });
        }
        if (url.endsWith('/print-job-cost-calculations/')) {
          costCalls += 1;
          // Force a 401 on the first call to verify automatic token refresh retry
          if (
            costCalls === 1 &&
            init?.headers &&
            new Headers(init.headers).get('authorization') === 'Bearer tok-1'
          ) {
            return new Response('token expired', { status: 401 });
          }
          return new Response(
            JSON.stringify({
              currency: 'USD',
              line_item_costs: [{ total_cost_excl_tax: '32.50' }],
              shipping_cost: { total_cost_excl_tax: '11.99' },
              fulfillment_cost: { total_cost_excl_tax: '1.50' },
              total_tax: '3.22',
              total_cost_incl_tax: '49.21',
            }),
            { status: 200 }
          );
        }
        if (url.endsWith('/validate-interior/')) {
          return new Response(JSON.stringify({ id: 'val-int-1', status: 'NORMALIZED', errors: [] }), {
            status: 200,
          });
        }
        if (url.endsWith('/validate-cover/')) {
          return new Response(JSON.stringify({ id: 'val-cov-1', status: 'VALIDATED', errors: [] }), {
            status: 200,
          });
        }
        if (url.endsWith('/print-jobs/')) {
          return new Response(
            JSON.stringify({
              id: 98765,
              external_id: 'ext-1',
              status: { name: 'CREATED', message: 'Queued' },
              line_items: [{ title: 'Alder Chronicle', quantity: 2, tracking_urls: [] }],
              date_modified: '2026-11-27T12:00:00Z',
            }),
            { status: 201 }
          );
        }
        if (url.endsWith('/print-jobs/98765/')) {
          return new Response(
            JSON.stringify({
              id: 98765,
              external_id: 'ext-1',
              status: { name: 'SHIPPED', message: 'Carrier picked up' },
              line_items: [
                { title: 'Alder Chronicle', quantity: 2, tracking_urls: ['https://track.example/98765'] },
              ],
              date_modified: '2026-11-28T12:00:00Z',
            }),
            { status: 200 }
          );
        }
        return new Response('unexpected', { status: 404 });
      },
    });

    const spec: BookPhysicalSpec = {
      trimPreset: 'us-letter-landscape',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 120,
    };

    const dims = await lulu.getCoverDimensions(spec);
    expect(dims.source).toBe('provider_api');
    expect(dims.totalWidthIn).toBe(24);
    expect(dims.totalHeightIn).toBe(10);
    expect(tokenFetches).toBe(1);

    const quote = await lulu.estimateCost({
      spec,
      quantity: 2,
      shippingAddress: SAMPLE_ADDRESS,
      shippingLevel: 'ground',
    });
    expect(tokenFetches).toBe(2); // refreshed after 401
    expect(quote.manufacturingCostCents).toBe(3250);
    expect(quote.shippingCostCents).toBe(1199);
    expect(quote.fulfillmentFeeCents).toBe(150);
    expect(quote.taxCents).toBe(322);
    expect(quote.totalCostCents).toBe(4921);
    expect(quote.sandbox).toBe(true);
    expect(requestedUrls.every((u) => u.startsWith(LULU_SANDBOX_BASE_URL))).toBe(true);

    const validated = await lulu.validateInteriorAndCover({
      spec,
      interiorPdfUrl: 'https://archive.example/int.pdf',
      coverPdfUrl: 'https://archive.example/cov.pdf',
    });
    expect(validated.interior.ok).toBe(true);
    expect(validated.cover.ok).toBe(true);

    const created = await lulu.createPrintJob({
      externalId: 'ext-1',
      title: 'Alder Chronicle',
      contactEmail: 'steward@archive.example',
      spec,
      quantity: 2,
      interiorPdfUrl: 'https://archive.example/int.pdf',
      coverPdfUrl: 'https://archive.example/cov.pdf',
      shippingAddress: SAMPLE_ADDRESS,
      shippingLevel: 'ground',
    });
    expect(created.jobId).toBe('98765');
    expect(created.status).toBe('created');

    const polled = await lulu.getPrintJobStatus('98765');
    expect(polled.status).toBe('shipped');
    expect(polled.trackingUrls).toEqual(['https://track.example/98765']);

    // Verify Lulu-HMAC-SHA256 on raw body bytes
    const rawBody = new TextEncoder().encode(
      JSON.stringify({ topic: 'PRINT_JOB_STATUS_CHANGED', data: { id: 98765 } })
    );
    const validHex = await signLuluWebhookHmacHex('webhook-signing-secret', rawBody);
    expect(await lulu.verifyWebhookSignature?.(rawBody, new Headers({ 'Lulu-HMAC-SHA256': validHex }))).toBe(
      true
    );
    expect(
      await lulu.verifyWebhookSignature?.(
        new TextEncoder().encode('{"tampered":true}'),
        new Headers({ 'Lulu-HMAC-SHA256': validHex })
      )
    ).toBe(false);
    expect(await verifyLuluWebhookHmac('webhook-signing-secret', rawBody, 'not-valid')).toBe(false);

    // Production adapter targets production base URL
    let prodUrl = '';
    const prodLulu = createLuluBookPublisherAdapter({
      environment: 'production',
      clientId: 'prod-key',
      clientSecret: 'prod-secret',
      fetchImpl: async (input) => {
        prodUrl = String(input);
        return new Response('nope', { status: 401 });
      },
    });
    await expect(prodLulu.getCoverDimensions(spec)).rejects.toThrow(/OAuth token request failed/);
    expect(prodUrl.startsWith(LULU_PRODUCTION_BASE_URL)).toBe(true);
  });

  it('executes deterministic offline flows with MockBookPublisherAdapter', async () => {
    const mock = createMockBookPublisherAdapter({ webhookSecret: 'mock-secret' });
    const spec: BookPhysicalSpec = {
      trimPreset: 'us-letter-landscape',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      interiorPageCount: 24,
    };
    const quote = await mock.estimateCost({
      spec,
      quantity: 1,
      shippingAddress: SAMPLE_ADDRESS,
      shippingLevel: 'mail',
    });
    expect(quote.providerId).toBe('mock');
    expect(quote.totalCostCents).toBeGreaterThan(0);

    const job = await mock.createPrintJob({
      externalId: 'dry-1',
      title: 'Alder Test Book',
      contactEmail: 'steward@archive.example',
      spec,
      quantity: 1,
      interiorPdfUrl: 'https://archive.example/i.pdf',
      coverPdfUrl: 'https://archive.example/c.pdf',
      shippingAddress: SAMPLE_ADDRESS,
      shippingLevel: 'mail',
    });
    expect(job.jobId).toBe('mock-job-1');
    expect((await mock.getPrintJobStatus(job.jobId)).status).toBe('ready_for_production');
    await expect(mock.getPrintJobStatus('unknown-job')).rejects.toThrow(/was not found/);
  });
});

describe('createBookPublishingServerPlugin off-by-default isolation, RBAC, secrets, and HTTP lifecycle', () => {
  it('exposes zero routes when unregistered or disabled', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const defaultPorts = createInMemoryServerPorts(siteConfig);
    const defaultServer = createKinloomServer({
      siteConfig,
      ports: defaultPorts,
      sessionSecret: SESSION_SECRET,
    });
    const res = await defaultServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`)
    );
    expect(res.status).toBe(404);

    const disabledPlugin = createBookPublishingServerPlugin({ enabled: false });
    expect(disabledPlugin.status).toBe('disabled');
    expect(disabledPlugin.routes).toBeUndefined();
    expect(disabledPlugin.settingsSchema).toBeUndefined();
    expect(disabledPlugin.getStatus?.()).toEqual({
      status: 'disabled',
      detail: 'Disabled via plugin options',
    });
  });

  it('enforces admin RBAC, CSRF, write-only #44 secret hygiene, PDF artifact capability tokens, and HMAC webhooks', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const bundlePorts = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(bundlePorts);

    await bundlePorts.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    await bundlePorts.repository.upsertUser({
      email: 'editor@archive.example',
      display_name: 'Archive Editor',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });

    const bookPlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: 'artifact-signing-secret-for-tests-32-chars',
    });

    const server = createKinloomServer({
      siteConfig,
      ports: { ...bundlePorts, plugins: [bookPlugin] },
      sessionSecret: SESSION_SECRET,
    });

    const adminCookie = await createSessionCookie({
      clock: bundlePorts.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });
    const editorCookie = await createSessionCookie({
      clock: bundlePorts.clock,
      email: 'editor@archive.example',
      role: 'editor',
      displayName: 'Archive Editor',
    });

    // 1. Anonymous & non-admin RBAC checks
    const anonRes = await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`));
    expect(anonRes.status).toBe(401);

    const editorRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: editorCookie },
      })
    );
    expect(editorRes.status).toBe(403);

    // 2. Write-only #44 settingsSchema secret storage & zero plaintext leakage
    const saveSecretsRes = await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          values: {
            publisher_provider: 'mock',
            environment: 'sandbox',
            contact_email: 'steward@archive.example',
          },
          secrets: {
            lulu_client_id: { action: 'set', value: 'SUPER_SECRET_LULU_CLIENT_ID_999' },
            lulu_client_secret: { action: 'set', value: 'SUPER_SECRET_LULU_CLIENT_SECRET_999' },
            lulu_webhook_secret: { action: 'set', value: 'SUPER_SECRET_WEBHOOK_KEY_999' },
          },
        }),
      })
    );
    expect(saveSecretsRes.status).toBe(200);
    const saveSettingsText = await saveSecretsRes.text();
    expect(saveSettingsText).not.toContain('SUPER_SECRET_LULU_CLIENT_ID_999');
    expect(saveSettingsText).not.toContain('SUPER_SECRET_LULU_CLIENT_SECRET_999');
    expect(saveSettingsText).not.toContain('SUPER_SECRET_WEBHOOK_KEY_999');

    const getSettingsRes = await server.fetch(
      new Request('https://archive.example/api/admin/plugin-settings', {
        headers: { cookie: adminCookie },
      })
    );
    expect(getSettingsRes.status).toBe(200);
    const getSettingsText = await getSettingsRes.text();
    expect(getSettingsText).not.toContain('SUPER_SECRET_LULU_CLIENT_ID_999');
    expect(getSettingsText).not.toContain('SUPER_SECRET_LULU_CLIENT_SECRET_999');
    expect(getSettingsText).not.toContain('SUPER_SECRET_WEBHOOK_KEY_999');
    expect(getSettingsText).toContain('lulu_client_id, lulu_client_secret, lulu_webhook_secret');

    // 3. Status endpoint reports readiness & excluded living counts
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      active_publisher: string;
      readiness: { included_people: number; excluded_living_people: number; estimated_pages: number };
    };
    expect(statusJson.active_publisher).toBe('mock');
    expect(statusJson.readiness.included_people).toBe(2);
    expect(statusJson.readiness.excluded_living_people).toBe(1);
    expect(statusJson.readiness.estimated_pages).toBe(24);

    // 4. CSRF rejection on POST compile without matching Origin
    const csrfBadRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({}),
      })
    );
    expect(csrfBadRes.status).toBe(403);

    // 5. Compile book & download signed PDF artifacts; prove living person never leaks
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Alder Family Hardcover',
          trimPreset: 'us-letter-landscape',
          edition: 'public',
        }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileJson = (await compileRes.json()) as {
      report: { counts: { finalPageCount: number; excludedLivingPeople: number } };
      artifacts: { interior_pdf_url: string; cover_pdf_url: string };
      preview: { interior_html: string };
    };
    expect(compileJson.report.counts.finalPageCount).toBe(24);
    expect(compileJson.report.counts.excludedLivingPeople).toBe(1);
    expect(compileJson.preview.interior_html).not.toContain('Morgan SecretLiving Alder');

    const interiorPdfRes = await server.fetch(
      new Request(`https://archive.example${compileJson.artifacts.interior_pdf_url}`)
    );
    expect(interiorPdfRes.status).toBe(200);
    expect(interiorPdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(interiorPdfRes.headers.get('cache-control')).toBe('private, no-store');
    const pdfInfo = inspectPdfPrepress(new Uint8Array(await interiorPdfRes.arrayBuffer()));
    expect(pdfInfo.validHeader).toBe(true);
    expect(pdfInfo.pageCount).toBe(24);
    expect(pdfInfo.rawText).not.toContain('Morgan SecretLiving Alder');

    const badArtifactRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/tampered.token`)
    );
    expect(badArtifactRes.status).toBe(401);

    // 6. Estimate cost
    const estimateRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          interiorPageCount: 24,
          quantity: 2,
          shippingLevel: 'ground',
          shippingAddress: SAMPLE_ADDRESS,
        }),
      })
    );
    expect(estimateRes.status).toBe(200);
    const estimateJson = (await estimateRes.json()) as { quote: { totalCostCents: number } };
    expect(estimateJson.quote.totalCostCents).toBeGreaterThan(0);

    // 7. Submit print job & poll status
    const createJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Alder Family Hardcover',
          quantity: 1,
          shippingLevel: 'ground',
          shippingAddress: SAMPLE_ADDRESS,
        }),
      })
    );
    expect(createJobRes.status).toBe(201);
    const createdJobJson = (await createJobRes.json()) as { job: { jobId: string; status: string } };
    expect(createdJobJson.job.jobId).toBe('mock-job-1');

    const getJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/${createdJobJson.job.jobId}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(getJobRes.status).toBe(200);

    // 8. Inbound Lulu webhook HMAC verification (reject invalid, accept valid & update job status)
    const webhookBody = new TextEncoder().encode(
      JSON.stringify({
        topic: 'PRINT_JOB_STATUS_CHANGED',
        data: {
          id: createdJobJson.job.jobId,
          status: { name: 'SHIPPED', message: 'Shipped via UPS' },
          line_items: [{ tracking_urls: ['https://track.example/alder-1'] }],
        },
      })
    );
    const badWebhookRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Lulu-HMAC-SHA256': '00'.repeat(32) },
        body: webhookBody,
      })
    );
    expect(badWebhookRes.status).toBe(401);

    const validSig = await signLuluWebhookHmacHex('SUPER_SECRET_WEBHOOK_KEY_999', webhookBody);
    const goodWebhookRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Lulu-HMAC-SHA256': validSig },
        body: webhookBody,
      })
    );
    expect(goodWebhookRes.status).toBe(200);
    const webhookJson = (await goodWebhookRes.json()) as { accepted: boolean; status: string };
    expect(webhookJson.accepted).toBe(true);
    expect(webhookJson.status).toBe('shipped');
  });

  it('avoids crypto.getRandomValues during registration, derives deterministic cross-isolate signing keys, persists PDFs in mediaStore, and cleans up revoked/expired artifacts', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });

    const originalGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
    const blockedSpy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(() => {
      throw new Error('Disallowed operation called within global scope (10021)');
    });

    let isolateAPlugin: ReturnType<typeof createBookPublishingServerPlugin>;
    let isolateBPlugin: ReturnType<typeof createBookPublishingServerPlugin>;
    try {
      isolateAPlugin = createBookPublishingServerPlugin({ pdfRenderer: createDeterministicPdfRenderer() });
      isolateBPlugin = createBookPublishingServerPlugin({ pdfRenderer: createDeterministicPdfRenderer() });
      expect(blockedSpy).not.toHaveBeenCalled();
      // Cloudflare Browser Rendering settings are wired in settingsSchema for museum-grade live PDFs.
      const allFieldKeys =
        isolateAPlugin.settingsSchema?.sections.flatMap((s) => s.fields.map((f) => f.key)) ?? [];
      expect(allFieldKeys).toContain('cloudflare_account_id');
      expect(allFieldKeys).toContain('cloudflare_browser_api_token');
    } finally {
      blockedSpy.mockRestore();
    }

    const observedLengths: number[] = [];
    const countingSpy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((array) => {
      observedLengths.push(array.byteLength);
      return originalGetRandomValues(array);
    });

    try {
      const serverA = createKinloomServer({
        siteConfig,
        ports: { ...ports, plugins: [isolateAPlugin] },
        sessionSecret: SESSION_SECRET,
      });
      const serverB = createKinloomServer({
        siteConfig,
        ports: { ...ports, plugins: [isolateBPlugin] },
        sessionSecret: SESSION_SECRET,
      });
      expect(observedLengths).toEqual([]);

      const adminCookie = await createSessionCookie({
        clock: ports.clock,
        email: 'admin@archive.example',
        role: 'admin',
        displayName: 'Archive Admin',
      });
      observedLengths.length = 0;

      // Compile on isolate A.
      const compileRes = await serverA.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: {
            cookie: adminCookie,
            origin: 'https://archive.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ title: 'Alder Cross-Isolate Check', edition: 'public' }),
        })
      );
      expect(compileRes.status).toBe(200);
      // Zero 32-byte random signing key calls because signing key derives deterministically from sessionSecret.
      expect(observedLengths.filter((len) => len === 32)).toHaveLength(0);

      const compileJson = (await compileRes.json()) as {
        artifacts: { interior_pdf_url: string; cover_pdf_url: string };
      };

      // Download BOTH artifacts from brand-new isolate B sharing mediaStore + sessionSecret!
      const interiorRes = await serverB.fetch(
        new Request(`https://archive.example${compileJson.artifacts.interior_pdf_url}`)
      );
      expect(interiorRes.status).toBe(200);
      expect(interiorRes.headers.get('content-type')).toBe('application/pdf');
      const interiorInfo = inspectPdfPrepress(new Uint8Array(await interiorRes.arrayBuffer()));
      expect(interiorInfo.validHeader).toBe(true);

      const coverRes = await serverB.fetch(
        new Request(`https://archive.example${compileJson.artifacts.cover_pdf_url}`)
      );
      expect(coverRes.status).toBe(200);
      expect(coverRes.headers.get('content-type')).toBe('application/pdf');

      // Forged token rejected cleanly without CSPRNG calls.
      const callsBeforeBad = observedLengths.length;
      const badRes = await serverB.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/forged.sig`)
      );
      expect(badRes.status).toBe(401);
      expect(observedLengths).toHaveLength(callsBeforeBad);

      // Advance clock past TTL -> token expires and returns 401.
      ports.clock.advanceMs(3 * 60 * 60 * 1000);
      const expiredRes = await serverB.fetch(
        new Request(`https://archive.example${compileJson.artifacts.interior_pdf_url}`)
      );
      expect(expiredRes.status).toBe(401);

      // Update publisher settings on isolate A -> cold isolate B getStatus reflects persisted publisher.
      const freshAdminCookie = await createSessionCookie({
        clock: ports.clock,
        email: 'admin@archive.example',
        role: 'admin',
        displayName: 'Archive Admin',
      });
      const saveRes = await serverA.fetch(
        new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
          method: 'PUT',
          headers: {
            cookie: freshAdminCookie,
            origin: 'https://archive.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            values: { publisher_provider: 'lulu', environment: 'production' },
          }),
        })
      );
      expect(saveRes.status).toBe(200);
      const coldStatus = await isolateBPlugin.getStatus?.({
        siteConfig,
        ports,
        mode: 'private',
      });
      expect(coldStatus?.detail).toContain('publisher=lulu-production');
    } finally {
      countingSpy.mockRestore();
    }
  });

  it('persists, updates, clears artifacts, and falls back on missing tables in SqlBookPublishingJobsStore and InMemoryBookPublishingJobsStore', async () => {
    expect(isMissingBookPublishingTableError(new Error('no such table: plugin_book_publishing_jobs'))).toBe(
      true
    );
    expect(
      isMissingBookPublishingTableError(
        new Error('wrapper', { cause: new Error('no such table: plugin_book_publishing_jobs') })
      )
    ).toBe(true);
    expect(
      isMissingBookPublishingTableError(
        new Error('wrapper', { cause: 'no such table: plugin_book_publishing_jobs' })
      )
    ).toBe(true);
    expect(isMissingBookPublishingTableError('no such table: plugin_book_publishing_jobs')).toBe(true);
    expect(isMissingBookPublishingTableError(new Error('unrelated error'))).toBe(false);
    expect(isMissingBookPublishingTableError(null)).toBe(false);

    const sampleJob = {
      providerId: 'mock',
      jobId: 'job-sql-1',
      externalId: 'ext-1',
      title: 'Alder Book',
      status: 'created' as const,
      statusDetail: 'Queued',
      trackingUrls: ['https://track.example/1'],
      sandbox: true,
      quantity: 2,
      spec: {
        trimPreset: 'us-letter-landscape' as const,
        binding: 'hardcover-casewrap-glossy' as const,
        paperStock: '80lb-coated-white-color' as const,
        interiorPageCount: 24,
      },
      updatedAt: '2026-11-27T12:00:00.000Z',
    };

    const memStore = new InMemoryBookPublishingJobsStore();
    expect(await memStore.clearArtifactIds('missing')).toEqual([]);
    await memStore.upsertJob(sampleJob, ['art_1', 'art_2']);
    await memStore.upsertJob({ ...sampleJob, status: 'shipped' });
    expect((await memStore.getJob('job-sql-1'))?.artifactIds).toEqual(['art_1', 'art_2']);
    expect(await memStore.listJobs()).toHaveLength(1);
    expect(await memStore.clearArtifactIds('job-sql-1')).toEqual(['art_1', 'art_2']);
    expect(await memStore.clearArtifactIds('job-sql-1')).toEqual([]);

    // Exercise SqlBookPublishingJobsStore happy path + missing-table fallback + non-missing rethrow
    const rows = new Map<string, Record<string, unknown>>();
    let mode: 'ok' | 'missing' | 'boom' = 'ok';
    const fakeDb = {
      adapterKind: 'd1',
      namespace: 'book_publishing',
      async query<T>(
        _sql: string,
        _params: readonly unknown[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<readonly T[]> {
        if (mode === 'missing') throw new Error('no such table: plugin_book_publishing_jobs');
        if (mode === 'boom') throw new Error('disk full');
        return [...rows.values()].map((r) => parseRow(r));
      },
      async first<T>(
        _sql: string,
        params: readonly unknown[],
        parseRow: (raw: Record<string, unknown>) => T
      ): Promise<T | null> {
        if (mode === 'missing') throw new Error('no such table: plugin_book_publishing_jobs');
        if (mode === 'boom') throw new Error('disk full');
        const found = rows.get(String(params[0]));
        return found ? parseRow(found) : null;
      },
      async run(sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> {
        if (mode === 'missing') throw new Error('no such table: plugin_book_publishing_jobs');
        if (mode === 'boom') throw new Error('disk full');
        if (sql.startsWith('INSERT INTO')) {
          rows.set(String(params[0]), {
            job_id: params[0],
            provider_id: params[1],
            external_id: params[2],
            title: params[3],
            status: params[4],
            status_detail: params[5],
            tracking_urls_json: params[6],
            sandbox: params[7],
            quantity: params[8],
            spec_json: params[9],
            artifact_ids_json: params[10],
            updated_at: params[11],
          });
        } else if (sql.startsWith('UPDATE')) {
          const existing = rows.get(String(params[0]));
          if (existing) {
            rows.set(String(params[0]), { ...existing, artifact_ids_json: '[]' });
          }
        }
        return { changes: 1 };
      },
      async batch(): Promise<readonly { changes: number }[]> {
        return [];
      },
    };

    const fallback = new InMemoryBookPublishingJobsStore();
    const sqlStore = new SqlBookPublishingJobsStore(fakeDb, fallback);
    await sqlStore.upsertJob(sampleJob, ['art_a', 'art_b']);
    expect((await sqlStore.listJobs())[0]?.jobId).toBe('job-sql-1');
    expect((await sqlStore.getJob('job-sql-1'))?.artifactIds).toEqual(['art_a', 'art_b']);
    await sqlStore.upsertJob({ ...sampleJob, sandbox: false, statusDetail: undefined });
    expect((await sqlStore.getJob('job-sql-1'))?.job.sandbox).toBe(false);
    expect(await sqlStore.clearArtifactIds('job-sql-1')).toEqual(['art_a', 'art_b']);
    expect(await sqlStore.clearArtifactIds('job-sql-1')).toEqual([]);
    expect(await sqlStore.getJob('unknown')).toBeNull();

    // Missing-table errors degrade cleanly to in-memory fallback
    mode = 'missing';
    await sqlStore.upsertJob(sampleJob, ['art_fb']);
    expect(await sqlStore.listJobs()).toHaveLength(1);
    expect((await sqlStore.getJob('job-sql-1'))?.artifactIds).toEqual(['art_fb']);
    expect(await sqlStore.clearArtifactIds('job-sql-1')).toEqual(['art_fb']);

    // Unrelated errors rethrow
    mode = 'boom';
    await expect(sqlStore.listJobs()).rejects.toThrow('disk full');
    await expect(sqlStore.getJob('job-sql-1')).rejects.toThrow('disk full');
    await expect(sqlStore.upsertJob(sampleJob)).rejects.toThrow('disk full');
    await expect(sqlStore.clearArtifactIds('job-sql-1')).rejects.toThrow('disk full');
  });

  it('switches automatically to Cloudflare Browser Rendering when cloudflare_account_id and cloudflare_browser_api_token are stored in Admin Settings', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });

    const browserPayloads: Array<{ url: string; auth: string | null; html: string }> = [];
    const stubFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as { html?: string };
      const headers = new Headers(init?.headers);
      browserPayloads.push({ url, auth: headers.get('authorization'), html: body.html ?? '' });
      return new Response(new TextEncoder().encode('%PDF-1.4\n%browser-rendered\n%%EOF'), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    };

    const plugin = createBookPublishingServerPlugin({ fetchImpl: stubFetch });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    const adminCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });

    // Save Cloudflare Account ID and write-only Browser Rendering API token via Admin Plugin Settings API
    const saveRes = await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          values: { cloudflare_account_id: 'cf-acct-12345' },
          secrets: {
            cloudflare_browser_api_token: { action: 'set', value: 'cf-browser-secret-token' },
          },
        }),
      })
    );
    expect(saveRes.status).toBe(200);
    expect(await saveRes.text()).not.toContain('cf-browser-secret-token');

    // Status reports cloudflare-browser-rendering
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { pdf_renderer: string };
    expect(statusJson.pdf_renderer).toBe('cloudflare-browser-rendering');

    // Readonly settings & getStatus reflect cloudflare-browser-rendering
    const readonlyVals = await plugin.getReadonlySettings?.({
      siteConfig,
      ports,
      mode: 'private',
      values: { cloudflare_account_id: 'cf-acct-12345' },
      configuredSecrets: { cloudflare_browser_api_token: true },
    });
    expect(readonlyVals?.['pdf_renderer']).toBe('cloudflare-browser-rendering');
    expect(String(readonlyVals?.['configured_credentials'])).toContain('cloudflare_browser_api_token');
    const liveStatus = await plugin.getStatus?.({ siteConfig, ports, mode: 'private' });
    expect(liveStatus?.detail).toContain('renderer=cloudflare-browser-rendering');

    // Compile sends full museum-grade HTML to Cloudflare Browser Rendering
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Alder Museum Edition', edition: 'public' }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileJson = (await compileRes.json()) as { renderer: string };
    expect(compileJson.renderer).toBe('cloudflare-browser-rendering');
    expect(browserPayloads).toHaveLength(2);
    expect(browserPayloads[0]?.url).toContain('/accounts/cf-acct-12345/browser-rendering/pdf');
    expect(browserPayloads[0]?.auth).toBe('Bearer cf-browser-secret-token');
    expect(browserPayloads[0]?.html).toContain('book-running-head');
    expect(browserPayloads[0]?.html).toContain('Caladea');
  });

  it('returns pdf_renderer=unconfigured and 503 PDF_RENDERER_NOT_CONFIGURED when Browser Rendering is not configured', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    const plugin = createBookPublishingServerPlugin();
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    const adminCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });

    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    expect(((await statusRes.json()) as { pdf_renderer: string }).pdf_renderer).toBe('unconfigured');

    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Alder Museum Edition', edition: 'public' }),
      })
    );
    expect(compileRes.status).toBe(503);
    expect(((await compileRes.json()) as { error: { code: string } }).error.code).toBe(
      'PDF_RENDERER_NOT_CONFIGURED'
    );
  });

  it('renders interior and cover PDFs via createCloudflareBrowserBindingPdfRenderer quickAction("pdf", ...) and handles non-OK, invalid PDF, thrown, and missing-quickAction errors', async () => {
    expect(CLOUDFLARE_BROWSER_QUICK_ACTION_MIN_COMPATIBILITY_DATE).toBe('2026-03-24');
    expect(isCloudflareBrowserQuickActionBinding(null)).toBe(false);
    expect(isCloudflareBrowserQuickActionBinding(undefined)).toBe(false);
    expect(isCloudflareBrowserQuickActionBinding({ fetch: async () => new Response('legacy') })).toBe(false);

    const { bundle, siteConfig } = makeSyntheticBundle();
    const compiled = compileArchivalBook({
      bundle,
      siteConfig,
      options: { edition: 'public', acknowledgeReviewFlags: true },
    });

    const calls: Array<{
      action: string;
      payload: {
        html: string;
        gotoOptions: { waitUntil: string };
        pdfOptions: {
          preferCSSPageSize: boolean;
          printBackground: boolean;
          width: string;
          height: string;
          margin: Record<string, string>;
        };
      };
    }> = [];

    const stubBinding: CloudflareBrowserBinding = {
      async quickAction(action, payload) {
        calls.push({
          action,
          payload: payload as (typeof calls)[number]['payload'],
        });
        return new Response(new TextEncoder().encode('%PDF-1.4\n%binding-ok\n%%EOF'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      },
    };
    expect(isCloudflareBrowserQuickActionBinding(stubBinding)).toBe(true);

    const renderer = createCloudflareBrowserBindingPdfRenderer({ binding: stubBinding });
    expect(renderer.adapterKind).toBe('cloudflare-browser-binding');

    const interiorBytes = await renderer.renderInterior(compiled);
    const coverBytes = await renderer.renderCover(compiled);
    expect(new TextDecoder().decode(interiorBytes)).toContain('%binding-ok');
    expect(new TextDecoder().decode(coverBytes)).toContain('%binding-ok');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.action).toBe('pdf');
    expect(calls[0]?.payload.html).toContain('book-running-head');
    expect(calls[0]?.payload.gotoOptions).toEqual({ waitUntil: 'load', timeout: 60000 });
    expect(calls[0]?.payload.pdfOptions).toEqual({
      preferCSSPageSize: true,
      printBackground: true,
      width: `${compiled.report.interiorGeometry.bleedWidthIn}in`,
      height: `${compiled.report.interiorGeometry.bleedHeightIn}in`,
      margin: { top: '0in', right: '0in', bottom: '0in', left: '0in' },
    });
    expect(calls[1]?.action).toBe('pdf');
    expect(calls[1]?.payload.pdfOptions.width).toBe(`${compiled.report.coverDimensions.totalWidthIn}in`);
    expect(calls[1]?.payload.pdfOptions.height).toBe(`${compiled.report.coverDimensions.totalHeightIn}in`);

    // Explicit overrideCoverDimensions passed to renderCover
    const customCoverDims = {
      ...compiled.report.coverDimensions,
      totalWidthIn: 25.5,
      totalHeightIn: 10.5,
    };
    await renderer.renderCover(compiled, customCoverDims);
    expect(calls[2]?.payload.pdfOptions.width).toBe('25.5in');
    expect(calls[2]?.payload.pdfOptions.height).toBe('10.5in');

    // 1. Non-OK response error handling (with body text and with rejecting .text())
    const failingBinding: CloudflareBrowserBinding = {
      async quickAction() {
        return new Response('browser isolate overloaded', { status: 502 });
      },
    };
    const failingRenderer = createCloudflareBrowserBindingPdfRenderer({ binding: failingBinding });
    await expect(failingRenderer.renderInterior(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) failed \(502; requires compatibility_date >= "2026-03-24"\): browser isolate overloaded/
    );

    const unreadableErrorBinding: CloudflareBrowserBinding = {
      async quickAction() {
        return {
          ok: false,
          status: 500,
          text: async () => {
            throw new Error('stream closed');
          },
        } as unknown as Response;
      },
    };
    const unreadableRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: unreadableErrorBinding,
    });
    await expect(unreadableRenderer.renderInterior(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) failed \(500; requires compatibility_date >= "2026-03-24"\): $/
    );

    // 2. Empty or invalid %PDF- magic bytes
    const emptyPdfRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: {
        async quickAction() {
          return new Response(new Uint8Array(0), { status: 200 });
        },
      },
    });
    await expect(emptyPdfRenderer.renderInterior(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) returned an empty or invalid PDF payload \(0 bytes; expected %PDF- header with compatibility_date >= "2026-03-24"\)/
    );

    const nonPdfMagicRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: {
        async quickAction() {
          return new Response('<html>not a pdf</html>', { status: 200 });
        },
      },
    });
    await expect(nonPdfMagicRenderer.renderCover(compiled)).rejects.toThrow(
      /expected %PDF- header with compatibility_date >= "2026-03-24"/
    );

    // 3. Thrown Error and thrown non-Error value from quickAction
    const throwingErrorRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: {
        async quickAction() {
          throw new Error('Quick Action session limit reached');
        },
      },
    });
    await expect(throwingErrorRenderer.renderInterior(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) threw an error \(requires compatibility_date >= "2026-03-24"\): Quick Action session limit reached/
    );

    const throwingStringRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: {
        async quickAction() {
          throw 'raw string failure';
        },
      },
    });
    await expect(throwingStringRenderer.renderCover(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) threw an error \(requires compatibility_date >= "2026-03-24"\): raw string failure/
    );

    // 4. Missing quickAction on legacy compatibility_date < "2026-03-24" binding
    const legacyBindingRenderer = createCloudflareBrowserBindingPdfRenderer({
      binding: { fetch: async () => new Response('legacy') } as unknown as CloudflareBrowserBinding,
    });
    await expect(legacyBindingRenderer.renderInterior(compiled)).rejects.toThrow(
      /env\.BROWSER\.quickAction\('pdf', \.\.\.\) is not available\. Ensure wrangler\.jsonc sets compatibility_date >= "2026-03-24"/
    );
  });

  it('resolves PDF renderer with precedence: explicit pdfRenderer > native browserBinding (quickAction) > stored REST API credentials > unconfigured', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    const adminCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });

    let bindingCalls = 0;
    let restCalls = 0;
    const stubBinding: CloudflareBrowserBinding = {
      async quickAction(action) {
        expect(action).toBe('pdf');
        bindingCalls += 1;
        return new Response(new TextEncoder().encode('%PDF-1.4\n%from-binding\n%%EOF'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      },
    };
    const stubRestFetch: typeof fetch = async () => {
      restCalls += 1;
      return new Response(new TextEncoder().encode('%PDF-1.4\n%from-rest\n%%EOF'), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    };

    // 1. Store REST API credentials first, then verify native browserBinding STILL takes precedence automatically!
    const bindingPlugin = createBookPublishingServerPlugin({
      browserBinding: stubBinding,
      fetchImpl: stubRestFetch,
    });
    const bindingServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [bindingPlugin] },
      sessionSecret: SESSION_SECRET,
    });

    const saveRestRes = await bindingServer.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          values: { cloudflare_account_id: 'cf-acct-999' },
          secrets: {
            cloudflare_browser_api_token: { action: 'set', value: 'cf-token-stored' },
          },
        }),
      })
    );
    expect(saveRestRes.status).toBe(200);

    const stBinding = (await (
      await bindingServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as { pdf_renderer: string };
    expect(stBinding.pdf_renderer).toBe('cloudflare-browser-binding');

    const roBindingWins = await bindingPlugin.getReadonlySettings?.({
      siteConfig,
      ports,
      mode: 'private',
      values: { cloudflare_account_id: 'cf-acct-999' },
      configuredSecrets: { cloudflare_browser_api_token: true },
    });
    expect(roBindingWins?.['pdf_renderer']).toBe('cloudflare-browser-binding');
    expect(String(roBindingWins?.['configured_credentials'])).toContain('cloudflare_browser_api_token');
    expect(String(roBindingWins?.['configured_credentials'])).toContain(
      'env.BROWSER (native Worker binding)'
    );

    const liveBindingStatus = await bindingPlugin.getStatus?.({ siteConfig, ports, mode: 'private' });
    expect(liveBindingStatus?.detail).toContain('renderer=cloudflare-browser-binding');

    const compileBindingRes = await bindingServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Binding Precedence Edition', edition: 'public' }),
      })
    );
    expect(compileBindingRes.status).toBe(200);
    expect(((await compileBindingRes.json()) as { renderer: string }).renderer).toBe(
      'cloudflare-browser-binding'
    );
    expect(bindingCalls).toBe(2);
    expect(restCalls).toBe(0);

    // 2. When env.BROWSER is NOT bound (or is a legacy pre-2026-03-24 Fetcher without quickAction), falls back to stored REST credentials
    const legacyFetcherOnly = {
      fetch: async () => new Response('legacy-only'),
    } as unknown as CloudflareBrowserBinding;
    const restFallbackPlugin = createBookPublishingServerPlugin({
      browserBinding: legacyFetcherOnly,
      fetchImpl: stubRestFetch,
    });
    const restFallbackServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [restFallbackPlugin] },
      sessionSecret: SESSION_SECRET,
    });
    const roRestFallback = await restFallbackPlugin.getReadonlySettings?.({
      siteConfig,
      ports,
      mode: 'private',
      values: { cloudflare_account_id: 'cf-acct-999' },
      configuredSecrets: { cloudflare_browser_api_token: true },
    });
    expect(roRestFallback?.['pdf_renderer']).toBe('cloudflare-browser-rendering');
    expect(String(roRestFallback?.['configured_credentials'])).not.toContain('env.BROWSER');

    const compileRestRes = await restFallbackServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'REST Fallback Edition', edition: 'public' }),
      })
    );
    expect(compileRestRes.status).toBe(200);
    expect(((await compileRestRes.json()) as { renderer: string }).renderer).toBe(
      'cloudflare-browser-rendering'
    );
    expect(bindingCalls).toBe(2);
    expect(restCalls).toBe(2);

    // 3. Explicit pdfRenderer override takes precedence over both browserBinding and REST API token
    const overridePlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      browserBinding: stubBinding,
      fetchImpl: stubRestFetch,
    });
    const overrideServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [overridePlugin] },
      sessionSecret: SESSION_SECRET,
    });
    const compileOverrideRes = await overrideServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Override Edition', edition: 'public' }),
      })
    );
    expect(compileOverrideRes.status).toBe(200);
    expect(((await compileOverrideRes.json()) as { renderer: string }).renderer).toBe('deterministic-pdf');
    expect(bindingCalls).toBe(2);
    expect(restCalls).toBe(2);

    // 4. Zero-arg plugin picks up ports.browserBinding automatically (even when REST creds exist) AND reports compatibility_date guidance when legacy binding lacks quickAction
    const portsOnlyPorts = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(portsOnlyPorts);
    await portsOnlyPorts.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });

    // Legacy ports.browserBinding without quickAction + no REST creds -> 503 mentioning compatibility_date >= "2026-03-24"
    const legacyPortServer = createKinloomServer({
      siteConfig,
      ports: {
        ...portsOnlyPorts,
        browserBinding: legacyFetcherOnly,
        plugins: [createBookPublishingServerPlugin()],
      },
      sessionSecret: SESSION_SECRET,
    });
    const legacyCompileRes = await legacyPortServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Legacy Port Binding Edition', edition: 'public' }),
      })
    );
    expect(legacyCompileRes.status).toBe(503);
    const legacyErr = (await legacyCompileRes.json()) as { error: { code: string; message: string } };
    expect(legacyErr.error.code).toBe('PDF_RENDERER_NOT_CONFIGURED');
    expect(legacyErr.error.message).toContain('compatibility_date >= "2026-03-24"');

    let portBindingCalls = 0;
    const portBinding: CloudflareBrowserBinding = {
      async quickAction(action) {
        expect(action).toBe('pdf');
        portBindingCalls += 1;
        return new Response(new TextEncoder().encode('%PDF-1.4\n%from-port-binding\n%%EOF'), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      },
    };
    const zeroArgPlugin = createBookPublishingServerPlugin();
    const portWiredPorts = { ...portsOnlyPorts, browserBinding: portBinding, plugins: [zeroArgPlugin] };
    const portWiredServer = createKinloomServer({
      siteConfig,
      ports: portWiredPorts,
      sessionSecret: SESSION_SECRET,
    });
    const portStatusRes = await portWiredServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(((await portStatusRes.json()) as { pdf_renderer: string }).pdf_renderer).toBe(
      'cloudflare-browser-binding'
    );
    const portCompileRes = await portWiredServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Worker Port Binding Edition', edition: 'public' }),
      })
    );
    expect(portCompileRes.status).toBe(200);
    expect(((await portCompileRes.json()) as { renderer: string }).renderer).toBe(
      'cloudflare-browser-binding'
    );
    expect(portBindingCalls).toBe(2);
  });

  it('stamps PDF prepress boxes idempotently and renders index/toc/chapter edge layouts and global fetch fallback', async () => {
    const bleed = { x0: 0, y0: 0, x1: 810, y1: 630 };
    const trim = { x0: 9, y0: 9, x1: 801, y1: 621 };

    // Non-PDF or missing xref/trailer fields return original bytes untouched
    const nonPdf = new TextEncoder().encode('plain text');
    expect(stampPdfPrepressBoxes(nonPdf, bleed, trim)).toBe(nonPdf);

    const noXref = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
    expect(stampPdfPrepressBoxes(noXref, bleed, trim)).toBe(noXref);

    const missingStartxref = new TextEncoder().encode('%PDF-1.4\nxref\ntrailer\n<< /Size 2 /Root 1 0 R >>\n');
    expect(stampPdfPrepressBoxes(missingStartxref, bleed, trim)).toBe(missingStartxref);

    const missingSize = new TextEncoder().encode(
      '%PDF-1.4\nxref\ntrailer\n<< /Root 1 0 R >>\nstartxref\n9\n%%EOF\n'
    );
    expect(stampPdfPrepressBoxes(missingSize, bleed, trim)).toBe(missingSize);

    const missingRoot = new TextEncoder().encode(
      '%PDF-1.4\nxref\ntrailer\n<< /Size 2 >>\nstartxref\n9\n%%EOF\n'
    );
    expect(stampPdfPrepressBoxes(missingRoot, bleed, trim)).toBe(missingRoot);

    // Valid minimal Chromium-style PDF without /TrimBox gets /BleedBox and /TrimBox stamped once
    const minimalPdf = new TextEncoder().encode(
      [
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 810 630] >> endobj',
        'xref',
        '0 4',
        '0000000000 65535 f ',
        'trailer',
        '<< /Size 4 /Root 1 0 R >>',
        'startxref',
        '180',
        '%%EOF',
      ].join('\n')
    );
    const stamped = stampPdfPrepressBoxes(minimalPdf, bleed, trim);
    const stampedText = new TextDecoder('latin1').decode(stamped);
    expect(stampedText).toContain('/BleedBox [0 0 810 630] /TrimBox [9 9 801 621]');
    // Deterministic PDF already has /TrimBox on every /Type /Page -> updates.length === 0 no-op
    const alreadyTrimmed = new TextEncoder().encode(
      [
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 810 630] /TrimBox [9 9 801 621] >> endobj',
        'xref',
        '0 4',
        '0000000000 65535 f ',
        'trailer',
        '<< /Size 4 /Root 1 0 R >>',
        'startxref',
        '180',
        '%%EOF',
      ].join('\n')
    );
    expect(stampPdfPrepressBoxes(alreadyTrimmed, bleed, trim)).toBe(alreadyTrimmed);

    // Control characters, Latin-1 accents, and Astral/BMP fallback in encodePdfLiteralString
    const encoded = encodePdfLiteralString('A\nB\tC\r\u00e9\u2603');
    expect(encoded).toBe('A B C \\351 ');

    // Exercise deterministic PDF page layout edge cases (empty headings/subtitles, long TOC/index, overflow columns)
    const { bundle, siteConfig } = makeSyntheticBundle();
    const baseDoc = compileArchivalBook({ bundle, siteConfig, options: { edition: 'public' } });
    const manyRosterLines = Array.from({ length: 90 }, (_, idx) => `Ancestor Entry ${idx + 1}`);
    const edgeDoc = {
      ...baseDoc,
      pages: [
        {
          pageNumber: 1,
          kind: 'half-title' as const,
          sectionTitle: '',
          heading: '',
          lines: [],
          footnotes: [],
        },
        {
          pageNumber: 2,
          kind: 'toc' as const,
          sectionTitle: 'Contents',
          heading: 'Contents',
          displayFolio: 'ii',
          lines: [
            'PrefaceWithoutFolio',
            `${'Very Long Section Label Filling Width '.repeat(3)}  12`,
            ...Array.from({ length: 40 }, (_, i) => `Chapter ${i + 1}  ${i + 3}`),
          ],
          footnotes: [],
        },
        {
          pageNumber: 3,
          kind: 'chapter-opener' as const,
          sectionTitle: 'Plain Heading Without Dot',
          heading: 'Founders',
          lines: [],
          footnotes: [],
        },
        {
          pageNumber: 4,
          kind: 'chapter-opener' as const,
          sectionTitle: 'Part II · Overflow',
          heading: 'Extended Roster',
          subtitle: '90 entries',
          lines: manyRosterLines,
          footnotes: [],
        },
        {
          pageNumber: 5,
          kind: 'index' as const,
          sectionTitle: 'Index',
          heading: 'Name & Place Index',
          lines: [
            '   ',
            'Alder, Thomas  4, 8',
            `${'LongIndexEntryWithoutDotLeaderSpace'.repeat(3)}  99`,
            ...Array.from({ length: 85 }, (_, i) => `Surname ${i}  ${i + 1}`),
          ],
          footnotes: [],
        },
      ],
    };
    const detPdf = await createDeterministicPdfRenderer().renderInterior(edgeDoc);
    expect(inspectPdfPrepress(detPdf).validHeader).toBe(true);

    // Default globalThis.fetch fallback in createCloudflareBrowserPdfRenderer + trailing slash trimming
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(new TextEncoder().encode('%PDF-1.4\n%%EOF'), { status: 200 }));
    try {
      const defaultFetchRenderer = createCloudflareBrowserPdfRenderer({
        accountId: 'acct-global',
        apiToken: 'tok-global',
        apiBaseUrl: 'https://api.cloudflare.com/client/v4///',
      });
      const bytes = await defaultFetchRenderer.renderInterior(baseDoc);
      expect(inspectPdfPrepress(bytes).validHeader).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('covers serverPlugin status/settings fallbacks, Lulu adapter/webhook branches, media cache, and RangeError prepress limits', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(basePorts);
    await basePorts.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    const adminCookie = await createSessionCookie({
      clock: basePorts.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });

    // 1. getStatus(undefined), missing pluginSettingsStore, and getSecretValue omitted
    const barePlugin = createBookPublishingServerPlugin();
    expect((await barePlugin.getStatus?.())?.detail).toContain('renderer=unconfigured');
    const { pluginSettingsStore: _omittedStore, ...portsNoSettings } = basePorts;
    expect(
      (await barePlugin.getStatus?.({ siteConfig, ports: portsNoSettings, mode: 'private' }))?.detail
    ).toContain('renderer=unconfigured');
    const portsReadonlySecrets = {
      ...basePorts,
      pluginSettingsStore: {
        adapterKind: 'in-memory',
        getSettings: async () => null,
        savePluginSettings: (
          params: Parameters<typeof basePorts.pluginSettingsStore.savePluginSettings>[0]
        ) => basePorts.pluginSettingsStore.savePluginSettings(params),
        getSecretMetadata: async () => ({}),
      },
    };
    expect(
      (await barePlugin.getStatus?.({ siteConfig, ports: portsReadonlySecrets, mode: 'private' }))?.detail
    ).toContain('renderer=unconfigured');
    const roEmpty = await barePlugin.getReadonlySettings?.({
      siteConfig,
      ports: basePorts,
      mode: 'private',
      values: { cloudflare_account_id: 42 as unknown as string },
      configuredSecrets: {},
    });
    expect(roEmpty?.['configured_credentials']).toBe('none stored');

    // 2. Lulu provider credentials check (clientId present, clientSecret missing -> 422; both present -> live Lulu adapter & webhook)
    const luluCalls: string[] = [];
    const luluFetch: typeof fetch = async (input) => {
      const url = String(input);
      luluCalls.push(url);
      if (url.endsWith('/openid-connect/token')) {
        return new Response(JSON.stringify({ access_token: 'lulu-tok', expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/cover-dimensions/')) {
        return new Response(JSON.stringify({ width: '24.0', height: '10.0', unit: 'inch' }), { status: 200 });
      }
      if (url.endsWith('/print-job-cost-calculations/')) {
        return new Response(
          JSON.stringify({
            currency: 'USD',
            line_item_costs: [{ total_cost_excl_tax: '20.00' }],
            shipping_cost: { total_cost_excl_tax: '8.00' },
            fulfillment_cost: { total_cost_excl_tax: '1.00' },
            total_tax: '2.00',
            total_cost_incl_tax: '31.00',
          }),
          { status: 200 }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const luluPlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'lulu',
      defaultEnvironment: 'sandbox',
      fetchImpl: luluFetch,
    });
    // Minimal pluginDatabaseFactory so ctx.pluginDb is exercised
    const memRows = new Map<string, Record<string, unknown>>();
    const portsWithDb = {
      ...basePorts,
      pluginDatabaseFactory: {
        adapterKind: 'memory',
        forPlugin: () => ({
          adapterKind: 'memory',
          namespace: 'book_publishing',
          query: async <T>(_sql: string, _p: readonly unknown[], parse: (r: Record<string, unknown>) => T) =>
            [...memRows.values()].map(parse),
          first: async <T>(_sql: string, p: readonly unknown[], parse: (r: Record<string, unknown>) => T) => {
            const row = memRows.get(String(p[0]));
            return row ? parse(row) : null;
          },
          run: async () => ({ changes: 1 }),
          batch: async () => [],
        }),
      },
      plugins: [luluPlugin],
    };
    const luluServer = createKinloomServer({
      siteConfig,
      ports: portsWithDb,
      sessionSecret: SESSION_SECRET,
    });

    // Save only lulu_client_id (missing lulu_client_secret)
    await luluServer.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          values: { publisher_provider: 'lulu', environment: 'sandbox' },
          secrets: { lulu_client_id: { action: 'set', value: 'only-client-id' } },
        }),
      })
    );
    const missingSecretEst = await luluServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ interiorPageCount: 24, quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
      })
    );
    expect(missingSecretEst.status).toBe(422);

    // Save lulu_client_secret + webhook secret -> estimate succeeds via Lulu adapter & webhook verifies via Lulu adapter
    await luluServer.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          values: { publisher_provider: 'lulu', environment: 'sandbox' },
          secrets: {
            lulu_client_secret: { action: 'set', value: 'lulu-secret-12345' },
            lulu_webhook_secret: { action: 'set', value: 'lulu-wh-secret-12345' },
          },
        }),
      })
    );
    const okEst = await luluServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ interiorPageCount: 24, quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
      })
    );
    expect(okEst.status).toBe(200);
    expect(luluCalls.length).toBeGreaterThanOrEqual(2);

    // Webhook with string status 'CREATED' (no artifact revocation) and 'CANCELED' (revokes artifacts) for unknown job ID
    for (const statusStr of ['CREATED', 'CANCELED']) {
      const whPayload = new TextEncoder().encode(
        JSON.stringify({ data: { id: `ext-wh-${statusStr}`, status: statusStr } })
      );
      const whSig = await signLuluWebhookHmacHex('lulu-wh-secret-12345', whPayload);
      const whRes = await luluServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'Lulu-HMAC-SHA256': whSig },
          body: whPayload,
        })
      );
      expect(whRes.status).toBe(200);
    }

    // 3. Direct route context without derivePluginSigningKey (fallbackRandomSigningSecret) + agent principal missing contactEmail
    const noSignPlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
    });
    const jobsPostRoute = noSignPlugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === BOOK_PUBLISHING_JOBS_ROUTE
    );
    await expect(
      jobsPostRoute?.handle({
        request: new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
        }),
        url: new URL(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`),
        principal: { kind: 'agent', token_id: 'tok-1', label: 'CI Bot', scope: 'write_batch' },
        siteConfig,
        ports: basePorts,
        mode: 'private',
      })
    ).rejects.toMatchObject({ status: 422, code: 'CONTACT_EMAIL_REQUIRED' });

    const compileRoute = noSignPlugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === BOOK_PUBLISHING_COMPILE_ROUTE
    );
    // Call twice without derivePluginSigningKey so fallbackRandomSigningSecret initializes once and reuses
    for (let i = 0; i < 2; i += 1) {
      const directCompileRes = await compileRoute?.handle({
        request: new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: `Direct Run ${i}`, edition: 'public' }),
        }),
        url: new URL(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`),
        principal: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
        siteConfig,
        ports: basePorts,
        mode: 'private',
      });
      expect(directCompileRes?.status).toBe(200);
    }

    // 4. Media edge cases: data: URI, duplicate media path cache hit, corrupt image bytes, and >800-page RangeError
    const portraitBytes = new Uint8Array([1, 2, 3, 4]);
    await basePorts.mediaStore.put({
      key: 'media/thomas-portrait.jpg',
      body: portraitBytes.buffer,
      contentType: 'image/jpeg',
      sha256: await sha256Hex(portraitBytes),
    });
    const dupMediaOp: AtomicMutationOp = {
      entity_type: 'media',
      entity_id: 'med-data-and-dup',
      slug: null,
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Add data URI media',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'med-data-and-dup',
        kind: 'portrait',
        person_id: 'p-thomas',
        file: 'data:image/png;base64,iVBORw0KGgo=',
        caption: 'Inline data image',
        date_edtf: '1880',
        provenance: 'Archive',
      }),
    };
    const dupMediaOp2: AtomicMutationOp = {
      entity_type: 'media',
      entity_id: 'med-dup-portrait',
      slug: null,
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Duplicate portrait ref',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'med-dup-portrait',
        kind: 'portrait',
        person_id: 'p-thomas',
        file: '/media/thomas-portrait.jpg',
        caption: 'Duplicate ref to thomas-portrait.jpg',
        date_edtf: '1880',
        provenance: 'Archive',
      }),
    };
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T12:05:00.000Z',
      operations: [dupMediaOp, dupMediaOp2],
    });
    const mediaCompileRes = await luluServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Media Edge Check', edition: 'public' }),
      })
    );
    expect(mediaCompileRes.status).toBe(200);

    // Media route 404/401 guards
    expect(
      (await luluServer.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}`))).status
    ).toBe(404);
    expect(
      (await luluServer.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/badtoken`)))
        .status
    ).toBe(401);

    // 5. sanitizePdfFilename fallbacks (empty cleaned, missing .pdf suffix, non-string fn) + non-ISO clock + >800 page RangeError
    const fixedSecret = 'fixed-artifact-secret-for-edge-coverage-32';
    const edgePorts = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(edgePorts);
    await edgePorts.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-11-27T10:00:00.000Z',
      last_login_at: '2026-11-27T10:00:00.000Z',
    });
    const edgeCookie = await createSessionCookie({
      clock: edgePorts.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });

    const customPdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF');
    await edgePorts.mediaStore.put({
      key: 'plugins/book-publishing/art_custom1234.pdf',
      body: customPdfBytes.buffer,
      contentType: 'application/pdf',
      sha256: await sha256Hex(customPdfBytes),
    });

    const nonIsoClock = {
      now: () => edgePorts.clock.now(),
      nowIso: () => 'invalid-iso',
      currentYear: () => edgePorts.clock.currentYear(),
    };
    const edgePlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: fixedSecret,
    });
    const edgeServer = createKinloomServer({
      siteConfig,
      ports: { ...edgePorts, clock: nonIsoClock, plugins: [edgePlugin] },
      sessionSecret: SESSION_SECRET,
    });

    // Hit status, compile, jobs, and artifacts with non-ISO clock
    expect(
      (
        await edgeServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
            headers: { cookie: edgeCookie },
          })
        )
      ).status
    ).toBe(200);
    expect(
      (
        await edgeServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
            method: 'POST',
            headers: {
              cookie: edgeCookie,
              origin: 'https://archive.example',
              'content-type': 'application/json',
            },
            body: JSON.stringify({ title: 'Non-ISO Compile', edition: 'public' }),
          })
        )
      ).status
    ).toBe(200);
    expect(
      (
        await edgeServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
            method: 'POST',
            headers: {
              cookie: edgeCookie,
              origin: 'https://archive.example',
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              title: 'Non-ISO Job',
              contactEmail: 'steward@archive.example',
              quantity: 1,
              shippingAddress: SAMPLE_ADDRESS,
            }),
          })
        )
      ).status
    ).toBe(201);

    for (const fnVal of ['***', 'archive-proof', 999]) {
      const pB64 = base64UrlEncodeString(
        JSON.stringify({ aid: 'art_custom1234', exp: Date.now() + 600_000, fn: fnVal })
      );
      const sig = await hmacSignBase64Url(fixedSecret, pB64);
      const artRes = await edgeServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${pB64}.${sig}`)
      );
      expect(artRes.status).toBe(200);
    }
    expect(
      (await edgeServer.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/tok/file`)))
        .status
    ).toBe(401);

    // Seed 820 deceased people so book exceeds 800 pages -> status readiness: null & compile returns 422 BOOK_PREPRESS_ERROR
    const manyPeopleOps: AtomicMutationOp[] = Array.from({ length: 820 }, (_, idx) => ({
      entity_type: 'person',
      entity_id: `p-overflow-${idx}`,
      slug: `overflow-person-${idx}`,
      action: 'create',
      expected_parent_revision_id: null,
      summary: `Seed overflow person ${idx}`,
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: `p-overflow-${idx}`,
        slug: `overflow-person-${idx}`,
        full_name: `Historical Ancestor ${idx} Alder`,
        given_name: `Ancestor${idx}`,
        surname: 'Alder',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'direct',
        branch: 'alder',
        birth_edtf: '1820',
        death_edtf: '1890',
        portrait_url: null,
      }),
    }));
    await edgePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T12:10:00.000Z',
      operations: manyPeopleOps,
    });

    const overflowStatus = await edgeServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: edgeCookie },
      })
    );
    expect(overflowStatus.status).toBe(200);
    expect(((await overflowStatus.json()) as { readiness: unknown }).readiness).toBeNull();

    const overflowCompile = await edgeServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: edgeCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ title: 'Too Long', edition: 'public' }),
      })
    );
    expect(overflowCompile.status).toBe(422);
    expect(((await overflowCompile.json()) as { error: { code: string } }).error.code).toBe(
      'BOOK_PREPRESS_ERROR'
    );
  });

  it('streams NDJSON progress and classifies 429, 504 timeout, 413 OOM, and 502 renderer failures on member compile', async () => {
    let nextRenderError: Error | null = null;
    const flakyRenderer: PdfRendererPort = {
      adapterKind: 'cloudflare-browser-binding',
      async renderInterior() {
        if (nextRenderError) {
          throw nextRenderError;
        }
        return new TextEncoder().encode('%PDF-1.4\n%interior-stream\n%%EOF');
      },
      async renderCover() {
        if (nextRenderError) {
          throw nextRenderError;
        }
        return new TextEncoder().encode('%PDF-1.4\n%cover-stream\n%%EOF');
      },
    };

    const { siteConfig } = makeSyntheticBundle();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-12-08T10:00:00.000Z',
      last_login_at: '2026-12-08T10:00:00.000Z',
    });
    const adminCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'admin@archive.example',
      role: 'admin',
      displayName: 'Archive Admin',
    });
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: flakyRenderer,
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const parseNdjson = (text: string): Array<Record<string, unknown>> =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);

    // 1. Streamed PDF compile emits progress frames and a final result frame.
    const pdfStreamRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          accept: 'application/x-ndjson, application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ format: 'portrait-pdf', title: 'Streamed Example Volume' }),
      })
    );
    expect(pdfStreamRes.status).toBe(200);
    expect(pdfStreamRes.headers.get('content-type')).toContain('application/x-ndjson');
    const pdfFrames = parseNdjson(await pdfStreamRes.text());
    expect(pdfFrames.some((frame) => frame['type'] === 'progress')).toBe(true);
    const pdfResultFrame = pdfFrames.find((frame) => frame['type'] === 'result');
    expect(pdfResultFrame).toBeDefined();

    // 2. Streamed EPUB compile emits progress frames and a final result frame.
    const epubStreamRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          accept: 'application/x-ndjson',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ format: 'epub', title: 'Streamed Example EPUB' }),
      })
    );
    expect(epubStreamRes.status).toBe(200);
    const epubFrames = parseNdjson(await epubStreamRes.text());
    expect(epubFrames.some((frame) => frame['type'] === 'result')).toBe(true);

    // 3. Renderer failure classification across 429, 504 timeout, 413 OOM, and generic 502 (streamed + non-streamed).
    const errorCases: Array<{
      error: Error;
      expectedStatus: number;
      expectedCode: string;
      streamed: boolean;
    }> = [
      {
        error: new Error('HTTP 429 Too Many Requests from browser pool'),
        expectedStatus: 429,
        expectedCode: 'PDF_RENDERER_BUSY',
        streamed: true,
      },
      {
        error: new Error('Navigation timeout after 60000ms'),
        expectedStatus: 504,
        expectedCode: 'PDF_RENDER_TIMEOUT',
        streamed: true,
      },
      {
        error: new Error('HTTP 413 Payload Too Large out of memory'),
        expectedStatus: 413,
        expectedCode: 'BOOK_TOO_LARGE',
        streamed: false,
      },
      {
        error: new Error('unexpected renderer crash'),
        expectedStatus: 502,
        expectedCode: 'PDF_RENDER_FAILED',
        streamed: false,
      },
    ];

    for (let i = 0; i < errorCases.length; i += 1) {
      const testCase = errorCases[i];
      if (!testCase) continue;
      nextRenderError = testCase.error;
      const res = await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: {
            cookie: adminCookie,
            origin: 'https://archive.example',
            accept: testCase.streamed ? 'application/x-ndjson' : 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            format: 'landscape-pdf',
            title: `Failure Probe ${i}`,
          }),
        })
      );
      if (testCase.streamed) {
        expect(res.status).toBe(200);
        const frames = parseNdjson(await res.text());
        const errFrame = frames.find((frame) => frame['type'] === 'error');
        expect(errFrame).toMatchObject({
          type: 'error',
          status: testCase.expectedStatus,
          code: testCase.expectedCode,
        });
      } else {
        expect(res.status).toBe(testCase.expectedStatus);
        expect(await res.json()).toMatchObject({
          error: { code: testCase.expectedCode },
        });
      }
    }
  });

  it('serves fast ?lite=1 and multi-volume member status from bundleCache without reloading raw repository snapshot', async () => {
    const { bundle, siteConfig } = makeSyntheticBundle();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    await ports.repository.upsertUser({
      email: 'viewer@archive.example',
      display_name: 'Family Viewer',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-12-08T10:00:00.000Z',
      last_login_at: '2026-12-08T10:00:00.000Z',
    });
    const viewerCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'viewer@archive.example',
      role: 'editor',
      displayName: 'Family Viewer',
    });

    let snapshotLoads = 0;
    const origLoad = ports.repository.loadActiveSnapshot.bind(ports.repository);
    ports.repository.loadActiveSnapshot = async () => {
      snapshotLoads += 1;
      return origLoad();
    };

    // Build a multi-volume private bundle (>130 deceased people + 2 living people with living media)
    const manyDeceased = Array.from({ length: 135 }, (_, idx) => ({
      ...bundle.people[0]!,
      id: `p_fast_${idx}`,
      slug: `fast-${idx}`,
      full_name: `Chronicle Ancestor ${idx}`,
      is_living: false,
      birth_year: 1600 + idx * 2,
      birth_edtf: `${1600 + idx * 2}`,
      death_year: 1665 + idx * 2,
      death_edtf: `${1665 + idx * 2}`,
      event_count: 12,
    }));
    const livingRelatives = [
      {
        ...bundle.people[0]!,
        id: 'p_living_1',
        slug: 'living-1',
        full_name: 'Living Relative One',
        is_living: true,
      },
    ];
    const cachedPrivateBundle = {
      ...bundle,
      meta: { ...bundle.meta, build_mode: 'private' as const },
      people: [...manyDeceased, ...livingRelatives],
      media: [
        ...(bundle.media ?? []),
        {
          id: 'med_living_only',
          kind: 'portrait' as const,
          person_id: 'p_living_1',
          person_ids: ['p_living_1'],
          file: 'media/living.jpg',
          caption: 'Living photo',
          date_edtf: '2020',
          provenance: 'Family',
          extensions: {},
        },
      ],
    };

    const headRev = await ports.repository.getHeadRevisionId();
    let cacheReads = 0;
    ports.bundleCache.getCached = async () => {
      cacheReads += 1;
      return {
        status: 'hit' as const,
        object: {
          etag: `"r${headRev}-fast"`,
          revision_id: headRev,
          body: '',
          byteLength: 0,
          generated_at: '2026-12-08T10:00:00.000Z',
          parsedBundle: cachedPrivateBundle,
        },
      };
    };

    // 1. Unconfigured PDF renderer on ?lite=1 short-circuits immediately with zero D1 or R2 reads
    const unconfiguredServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [createBookPublishingServerPlugin()],
      },
      sessionSecret: SESSION_SECRET,
    });
    const unconfLiteRes = await unconfiguredServer.fetch(
      new Request('https://archive.example/api/plugins/book-publishing/member/status?lite=1', {
        headers: { cookie: viewerCookie },
      })
    );
    expect(unconfLiteRes.status).toBe(200);
    expect(await unconfLiteRes.json()).toMatchObject({
      pdf_available: false,
      readiness: null,
    });
    expect(snapshotLoads).toBe(0);
    expect(cacheReads).toBe(0);

    // 2. Configured PDF renderer serves ?lite=1 and full multi-volume status from bundleCache with zero snapshot reloads
    const configuredServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [createBookPublishingServerPlugin({ pdfRenderer: createDeterministicPdfRenderer() })],
      },
      sessionSecret: SESSION_SECRET,
    });
    const liteRes = await configuredServer.fetch(
      new Request('https://archive.example/api/plugins/book-publishing/member/status?lite=1', {
        headers: { cookie: viewerCookie },
      })
    );
    expect(liteRes.status).toBe(200);
    const liteJson = (await liteRes.json()) as {
      pdf_available: boolean;
      readiness: {
        included_people: number;
        excluded_living_people: number;
        excluded_living_media: number;
        estimated_pages: number;
      };
    };
    expect(liteJson.pdf_available).toBe(true);
    expect(liteJson.readiness.included_people).toBe(135);
    expect(liteJson.readiness.excluded_living_people).toBe(1);
    expect(liteJson.readiness.excluded_living_media).toBeGreaterThanOrEqual(1);
    expect(liteJson.readiness.estimated_pages).toBeGreaterThan(420);
    expect(snapshotLoads).toBe(0);
    expect(cacheReads).toBe(1);

    const fullRes = await configuredServer.fetch(
      new Request('https://archive.example/api/plugins/book-publishing/member/status', {
        headers: { cookie: viewerCookie },
      })
    );
    expect(fullRes.status).toBe(200);
    const fullJson = (await fullRes.json()) as {
      volume_plan: { is_multi_volume: boolean; total_volumes: number };
    };
    expect(fullJson.volume_plan.is_multi_volume).toBe(true);
    expect(fullJson.volume_plan.total_volumes).toBeGreaterThanOrEqual(2);
    expect(snapshotLoads).toBe(0);
  });

  it('resolveBookBackend reads settings and all three secrets in parallel and preserves empty-settings fallback on error', async () => {
    const siteConfig = makeSyntheticSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig, {
      initialIso: '2026-12-06T14:00:00.000Z',
    });
    const baseStore = basePorts.pluginSettingsStore!;
    await baseStore.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: { book_backend: 'github-actions' },
      secretMutations: [
        { key: 'book_ci_publish_token', action: 'set', value: 'tok_ci_parallel' },
        { key: 'github_token', action: 'set', value: 'tok_gh_parallel' },
        { key: 'container_auth_token', action: 'set', value: 'tok_ct_parallel' },
      ],
      updatedBy: 'steward@example.org',
      updatedAt: basePorts.clock.nowIso(),
    });

    let activeReads = 0;
    let maxActiveReads = 0;
    const trackRead = async <T>(fn: () => Promise<T>): Promise<T> => {
      activeReads += 1;
      if (activeReads > maxActiveReads) maxActiveReads = activeReads;
      await new Promise((resolve) => setTimeout(resolve, 10));
      try {
        return await fn();
      } finally {
        activeReads -= 1;
      }
    };

    const observedFactoryCalls: Array<{
      settings: Readonly<Record<string, unknown>>;
      secrets: Readonly<Record<string, string | null>>;
    }> = [];
    const runtime = createBookPublishingRuntimeContext({
      bookBackendFactory: ({ settings, secrets }) => {
        observedFactoryCalls.push({ settings, secrets });
        return null;
      },
    });

    const parallelPorts = {
      ...basePorts,
      pluginSettingsStore: {
        adapterKind: baseStore.adapterKind,
        getSettings: (pluginId: string) => trackRead(() => baseStore.getSettings(pluginId)),
        getSecretValue: (pluginId: string, key: string) =>
          trackRead(() => baseStore.getSecretValue!(pluginId, key)),
        getSecretMetadata: (pluginId: string) => baseStore.getSecretMetadata(pluginId),
        savePluginSettings: (params: Parameters<typeof baseStore.savePluginSettings>[0]) =>
          baseStore.savePluginSettings(params),
      },
    };

    await runtime.resolveBookBackend(parallelPorts);
    expect(maxActiveReads).toBe(4);
    expect(observedFactoryCalls).toHaveLength(1);
    expect(observedFactoryCalls[0]).toEqual({
      settings: { book_backend: 'github-actions' },
      secrets: {
        book_ci_publish_token: 'tok_ci_parallel',
        github_token: 'tok_gh_parallel',
        container_auth_token: 'tok_ct_parallel',
      },
    });

    // Store error falls back cleanly to empty settings and empty secrets
    const failingPorts = {
      ...basePorts,
      pluginSettingsStore: {
        adapterKind: baseStore.adapterKind,
        getSettings: () => baseStore.getSettings(BOOK_PUBLISHING_PLUGIN_ID),
        getSecretValue: async () => {
          throw new Error('simulated D1 error');
        },
        getSecretMetadata: (pluginId: string) => baseStore.getSecretMetadata(pluginId),
        savePluginSettings: (params: Parameters<typeof baseStore.savePluginSettings>[0]) =>
          baseStore.savePluginSettings(params),
      },
    };
    await runtime.resolveBookBackend(failingPorts);
    expect(observedFactoryCalls).toHaveLength(2);
    expect(observedFactoryCalls[1]).toEqual({
      settings: {},
      secrets: {},
    });
  });

  it('loadArchiveBundleForBook reuses fresh private bundleCache hits (memo and R2), cancels unused streams, and fails closed on stale or public entries', async () => {
    const { bundle, siteConfig } = makeSyntheticBundle();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    const headRev = await ports.repository.getHeadRevisionId();

    let snapshotLoads = 0;
    const origLoad = ports.repository.loadActiveSnapshot.bind(ports.repository);
    ports.repository.loadActiveSnapshot = async () => {
      snapshotLoads += 1;
      return origLoad();
    };

    const freshPrivateBundle: ArchiveBundle = {
      ...bundle,
      meta: { ...bundle.meta, build_mode: 'private', max_revision_id: headRev },
    };
    const publicOnlyBundle: ArchiveBundle = {
      ...bundle,
      meta: { ...bundle.meta, build_mode: 'public', max_revision_id: headRev },
      people: bundle.people.filter((p) => !p.is_living),
    };

    const makeTrackedStream = (text: string) => {
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        },
        cancel() {
          cancelled = true;
        },
      });
      return { stream, wasCancelled: () => cancelled };
    };

    // 1. Warm memo hit returns private bundle with zero snapshot loads and zero R2 getCached calls
    let r2Reads = 0;
    const cachePort: BundleCache = ports.bundleCache;
    cachePort.hasWarmMemo = () => true;
    cachePort.getCachedFromMemo = (_etag, expectedRev) =>
      expectedRev === headRev
        ? {
            status: 'hit' as const,
            object: {
              etag: `"r${headRev}"`,
              revision_id: headRev,
              body: '',
              byteLength: 0,
              generated_at: ports.clock.nowIso(),
              parsedBundle: freshPrivateBundle,
            },
          }
        : { status: 'miss' as const };
    cachePort.getCached = async () => {
      r2Reads += 1;
      return { status: 'miss' as const };
    };

    const fromMemo = await loadArchiveBundleForBook(ports, siteConfig);
    expect(fromMemo.meta.build_mode).toBe('private');
    expect(fromMemo.people.length).toBe(freshPrivateBundle.people.length);
    expect(snapshotLoads).toBe(0);
    expect(r2Reads).toBe(0);

    // 2. R2 hit with parsedBundle + ReadableStream cancels unused stream body and skips snapshot reload
    cachePort.hasWarmMemo = () => false;
    const trackedHitStream = makeTrackedStream(JSON.stringify(freshPrivateBundle));
    cachePort.getCached = async () => {
      r2Reads += 1;
      return {
        status: 'hit' as const,
        object: {
          etag: `"r${headRev}"`,
          revision_id: headRev,
          body: trackedHitStream.stream,
          byteLength: 100,
          generated_at: ports.clock.nowIso(),
          parsedBundle: freshPrivateBundle,
        },
      };
    };

    const fromR2 = await loadArchiveBundleForBook(ports, siteConfig);
    expect(fromR2.meta.build_mode).toBe('private');
    expect(trackedHitStream.wasCancelled()).toBe(true);
    expect(snapshotLoads).toBe(0);
    expect(r2Reads).toBe(1);

    // 3. Stale revision_id cancels stream and falls back to fresh snapshot compile
    const trackedStaleStream = makeTrackedStream(JSON.stringify(freshPrivateBundle));
    ports.bundleCache.getCached = async () => ({
      status: 'hit' as const,
      object: {
        etag: `"r${Math.max(0, Number(headRev) - 1)}"`,
        revision_id: Math.max(0, Number(headRev) - 1) as never,
        body: trackedStaleStream.stream,
        byteLength: 100,
        generated_at: ports.clock.nowIso(),
        parsedBundle: freshPrivateBundle,
      },
    });

    const fromStaleFallback = await loadArchiveBundleForBook(ports, siteConfig);
    expect(trackedStaleStream.wasCancelled()).toBe(true);
    expect(snapshotLoads).toBe(1);
    expect(fromStaleFallback.meta.build_mode).toBe('private');
    expect(fromStaleFallback.people.some((p) => p.is_living)).toBe(true);

    // 4. Public-mode cached bundle is rejected fail-closed so living names are never missed
    const trackedPublicStream = makeTrackedStream(JSON.stringify(publicOnlyBundle));
    ports.bundleCache.getCached = async () => ({
      status: 'hit' as const,
      object: {
        etag: `"r${headRev}-pub"`,
        revision_id: headRev,
        body: trackedPublicStream.stream,
        byteLength: 100,
        generated_at: ports.clock.nowIso(),
        parsedBundle: publicOnlyBundle,
      },
    });

    const fromPublicFallback = await loadArchiveBundleForBook(ports, siteConfig);
    expect(trackedPublicStream.wasCancelled()).toBe(true);
    expect(snapshotLoads).toBe(2);
    expect(fromPublicFallback.meta.build_mode).toBe('private');
    expect(fromPublicFallback.people.some((p) => p.is_living)).toBe(true);

    // 5. Corrupt JSON body in bundleCache fails closed and falls back to snapshot compile
    ports.bundleCache.getCached = async () => ({
      status: 'hit' as const,
      object: {
        etag: `"r${headRev}-corrupt"`,
        revision_id: headRev,
        body: '{invalid-json',
        byteLength: 13,
        generated_at: ports.clock.nowIso(),
      },
    });

    const fromCorruptFallback = await loadArchiveBundleForBook(ports, siteConfig);
    expect(snapshotLoads).toBe(3);
    expect(fromCorruptFallback.meta.build_mode).toBe('private');
  });

  it('GET /api/plugins/book-publishing/status runs settings, bundleCache, jobs, and latest manifest reads concurrently without snapshot reload', async () => {
    const { bundle, siteConfig } = makeSyntheticBundle();
    const ports = createInMemoryServerPorts(siteConfig);
    await seedInMemoryRepo(ports);
    const headRev = await ports.repository.getHeadRevisionId();
    await ports.repository.upsertUser({
      email: 'steward@archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-12-08T10:00:00.000Z',
      last_login_at: '2026-12-08T10:00:00.000Z',
    });
    const adminCookie = await createSessionCookie({
      clock: ports.clock,
      email: 'steward@archive.example',
      role: 'admin',
      displayName: 'Archive Steward',
    });

    let snapshotLoads = 0;
    const origLoad = ports.repository.loadActiveSnapshot.bind(ports.repository);
    ports.repository.loadActiveSnapshot = async () => {
      snapshotLoads += 1;
      return origLoad();
    };

    const cachedPrivateBundle: ArchiveBundle = {
      ...bundle,
      meta: { ...bundle.meta, build_mode: 'private', max_revision_id: headRev },
    };

    let activeIo = 0;
    let maxActiveIo = 0;
    const trackIo = async <T>(fn: () => Promise<T>): Promise<T> => {
      activeIo += 1;
      if (activeIo > maxActiveIo) maxActiveIo = activeIo;
      await new Promise((r) => setTimeout(r, 10));
      try {
        return await fn();
      } finally {
        activeIo -= 1;
      }
    };

    const origSettingsGet = ports.pluginSettingsStore!.getSettings.bind(ports.pluginSettingsStore!);
    ports.pluginSettingsStore!.getSettings = (id) => trackIo(() => origSettingsGet(id));
    const origHeadRev = ports.repository.getHeadRevisionId.bind(ports.repository);
    ports.repository.getHeadRevisionId = () => trackIo(() => origHeadRev());
    const origMediaGet = ports.mediaStore.get.bind(ports.mediaStore);
    ports.mediaStore.get = (key) => trackIo(() => origMediaGet(key));
    const cachePort: BundleCache = ports.bundleCache;
    cachePort.hasWarmMemo = () => true;
    cachePort.getCachedFromMemo = (_etag, expectedRev) =>
      expectedRev === headRev
        ? {
            status: 'hit' as const,
            object: {
              etag: `"r${headRev}"`,
              revision_id: headRev,
              body: '',
              byteLength: 0,
              generated_at: ports.clock.nowIso(),
              parsedBundle: cachedPrivateBundle,
            },
          }
        : { status: 'miss' as const };

    const server = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        plugins: [createBookPublishingServerPlugin({ pdfRenderer: createDeterministicPdfRenderer() })],
      },
      sessionSecret: SESSION_SECRET,
    });

    const res = await server.fetch(
      new Request('https://archive.example/api/plugins/book-publishing/status', {
        headers: { cookie: adminCookie },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      readiness: { included_people: number; excluded_living_people: number };
      jobs: unknown[];
    };
    expect(snapshotLoads).toBe(0);
    expect(maxActiveIo).toBeGreaterThanOrEqual(3);
    expect(body.readiness.included_people).toBeGreaterThan(0);
    expect(body.readiness.excluded_living_people).toBe(1);
    expect(body.jobs).toEqual([]);
  });
});
