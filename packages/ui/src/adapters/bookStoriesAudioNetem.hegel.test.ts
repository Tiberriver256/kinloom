import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import type {
  DocumentaryBeat,
  DocumentaryStory,
  MapStop,
  SpecialtyStory,
  StoryFormat,
  StoryManifestEntry,
  StoryWordTimestamp,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  doesBookSpecMatchForm,
  formatBookByteSize,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  formatBookTimestampLabel,
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  UI_BOOK_BINDINGS,
  UI_BOOK_PAPER_STOCKS,
  UI_BOOK_TRIM_PRESETS,
  type UiBookBindingStyle,
  type UiBookCompileInput,
  type UiBookEdition,
  type UiBookEstimateInput,
  type UiBookPaperStock,
  type UiBookRenderSpec,
  type UiBookShippingAddress,
  type UiBookSubmitJobInput,
  type UiBookTrimPresetId,
  validateUiShippingAddress,
} from '../lib/bookPublishingModel.js';
import {
  buildNarrativeAudioDownload,
  extractAudioExtension,
  type NarrativeAudioDownloadKind,
  sanitizeAudioFilenameStem,
} from '../lib/narrativeAudioDownload.js';
import {
  clampBeatIndex,
  filterStorySummaries,
  formatStoryClockMs,
  formatStoryDurationLabel,
  formatStoryFormatLabel,
  parseStoryFormatFilter,
  projectMapStops,
  resolveActiveWordIndex,
  resolveDocumentaryBeatAtTime,
  resolveStoryTotalDurationMs,
  type StoryFormatFilter,
} from '../lib/storiesModel.js';
import { createHttpBookPublishingClient } from './bookPublishingClient.js';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError } from './httpWiki/httpClient.js';
import { createHttpStoriesClient, createStaticStoriesClient } from './storiesClient.js';

const PASS7_SETTINGS = {
  ...HEGEL_NETEM_SETTINGS,
  testCases: 35,
} as const;

const NON_CORRUPT_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const HTTP_ERROR_FAULTS: readonly NetemFaultKind[] = [
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
];

const TRIM_PRESET_IDS: readonly UiBookTrimPresetId[] = UI_BOOK_TRIM_PRESETS.map((p) => p.id);
const BINDING_IDS: readonly UiBookBindingStyle[] = UI_BOOK_BINDINGS.map((b) => b.id);
const PAPER_STOCK_IDS: readonly UiBookPaperStock[] = UI_BOOK_PAPER_STOCKS.map((p) => p.id);
const STORY_FORMATS: readonly StoryFormat[] = ['documentary', 'scroll', 'map'];
const AUDIO_KINDS: readonly NarrativeAudioDownloadKind[] = [
  'biography',
  'family_story',
  'research_note',
  'memoir',
];
const KNOWN_AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac', 'opus', 'webm'] as const;

const slugGen = gs.fromRegex('^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8}){0,2}$');
const personIdGen = gs.fromRegex('^person-[a-z0-9]{1,6}$');
const safeWordGen = gs.fromRegex('^[A-Za-z0-9 ]{1,24}$').map((s) => s.trim() || 'story');

function makeBookStatusPayload(jobId: string, trimPreset: UiBookTrimPresetId) {
  return {
    plugin_id: 'kinloom-book-publishing',
    active_publisher: 'lulu',
    publisher_provider: 'lulu',
    environment: 'sandbox',
    pdf_renderer: 'deterministic-pdf',
    lulu_credentials_configured: true,
    defaults: {
      trim_preset: trimPreset,
      binding: 'hardcover-casewrap-glossy',
      paper_stock: '80lb-coated-white-color',
      shipping_level: 'ground',
      contact_email: 'archivist@example.test',
    },
    branches: [{ id: 'main', label: 'Main Branch' }],
    readiness: {
      included_people: 12,
      excluded_living_people: 2,
      included_media: 8,
      excluded_living_media: 1,
      estimated_pages: 48,
      spine_width_in: 0.35,
      allow_spine_text: true,
      provider_sku: 'SKU-48',
      review_flags_detected: 0,
    },
    current_content_hash: 'hash-abc',
    content_changed: false,
    cached_render: {
      content_hash: 'hash-abc',
      compiled_at: '2026-12-01T10:30:00Z',
      renderer: 'deterministic-pdf',
      up_to_date: true,
      spec: {
        title: 'Family Book',
        subtitle: 'Vol 1',
        dedication: 'For all',
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
        includeLiving: false,
        allowLivingPortraits: false,
        branchId: 'main',
        rootPersonId: 'person-1',
        proofMarks: false,
      },
      report: {
        title: 'Family Book',
        subtitle: 'Vol 1',
        edition: 'public',
        colophonNotice: 'Printed',
        counts: {
          includedPeople: 12,
          excludedLivingPeople: 2,
          includedMedia: 8,
          excludedLivingMedia: 1,
          rawContentPages: 44,
          paddingPages: 4,
          finalPageCount: 48,
        },
        coverDimensions: {
          totalWidthIn: 22.35,
          totalHeightIn: 8.75,
          spineWidthIn: 0.35,
          allowSpineText: true,
          providerSku: 'SKU-48',
        },
        warnings: [],
      },
      artifacts: {
        interior_pdf_url: '/api/plugins/book-publishing/artifacts/interior.pdf',
        cover_pdf_url: 'api/plugins/book-publishing/artifacts/cover.pdf',
        interior_bytes: 120000,
        cover_bytes: 24000,
        expires_at: '2026-12-02T10:30:00Z',
      },
    },
    jobs: [
      {
        providerId: 'lulu',
        jobId,
        externalId: `ext-${jobId}`,
        title: 'Family Book',
        status: 'created',
        trackingUrls: [],
        sandbox: true,
        quantity: 1,
        updatedAt: '2026-12-01T10:30:00Z',
      },
    ],
  };
}

function makeBookCompilePayload(interiorUrl: string, coverUrl: string) {
  return {
    cached: false,
    content_hash: 'hash-compile-1',
    compiled_at: '2026-12-01T12:00:00Z',
    renderer: 'deterministic-pdf',
    report: {
      title: 'Compiled Book',
      subtitle: 'Edition 1',
      edition: 'public',
      colophonNotice: 'Archival',
      counts: {
        includedPeople: 10,
        excludedLivingPeople: 0,
        includedMedia: 5,
        excludedLivingMedia: 0,
        rawContentPages: 30,
        paddingPages: 2,
        finalPageCount: 32,
      },
      coverDimensions: {
        totalWidthIn: 22.25,
        totalHeightIn: 8.75,
        spineWidthIn: 0.25,
        allowSpineText: false,
        providerSku: 'SKU-32',
      },
      warnings: [{ code: 'W1', message: 'Low DPI' }],
    },
    artifacts: {
      interior_pdf_url: interiorUrl,
      cover_pdf_url: coverUrl,
      interior_bytes: 65536,
      cover_bytes: 16384,
      expires_at: '2026-12-03T12:00:00Z',
    },
  };
}

function makeBookEstimatePayload(totalCostCents: number) {
  return {
    quote: {
      providerId: 'lulu',
      providerSku: 'SKU-32',
      currency: 'USD',
      manufacturingCostCents: Math.max(0, totalCostCents - 500),
      shippingCostCents: 350,
      fulfillmentFeeCents: 100,
      taxCents: 50,
      totalCostCents,
      sandbox: true,
    },
    cover_dimensions: {
      totalWidthIn: 22.25,
      totalHeightIn: 8.75,
      spineWidthIn: 0.25,
      allowSpineText: false,
      providerSku: 'SKU-32',
    },
  };
}

function makeBookJobPayload(jobId: string, status: string, quantity: number) {
  return {
    job: {
      providerId: 'lulu',
      jobId,
      externalId: `ext-${jobId}`,
      title: 'Archival Hardcover Book',
      status,
      trackingUrls: ['https://carrier.example.test/track/123'],
      sandbox: true,
      quantity,
      updatedAt: '2026-12-01T12:00:00Z',
    },
  };
}

const VALID_ADDRESS: UiBookShippingAddress = {
  name: 'Ada Lovelace',
  street1: '12 Archive Way',
  city: 'Grand Rapids',
  stateCode: 'MI',
  countryCode: 'US',
  postalCode: '49503',
  phoneNumber: '6165550100',
};

const storyManifestEntryGen: gs.PrintableGenerator<StoryManifestEntry> = gs
  .record({
    id: gs.fromRegex('^st-[a-z0-9]{1,6}$'),
    slug: slugGen,
    personId: personIdGen,
    personName: gs.optional(safeWordGen),
    title: safeWordGen,
    subtitle: gs.optional(safeWordGen),
    summary: safeWordGen,
    format: gs.sampledFrom([...STORY_FORMATS]),
    beatCount: gs.integers({ minValue: 1, maxValue: 20 }),
    durationMs: gs.optional(gs.integers({ minValue: 0, maxValue: 600_000 })),
    citationCount: gs.integers({ minValue: 0, maxValue: 15 }),
    publishedAt: gs.just('2026-12-01T00:00:00Z'),
    bundlePath: gs.optional(gs.just('story.json')),
  })
  .map((entry) => ({
    id: entry.id,
    slug: entry.slug,
    personId: entry.personId,
    ...(entry.personName !== null ? { personName: entry.personName } : {}),
    title: entry.title,
    ...(entry.subtitle !== null ? { subtitle: entry.subtitle } : {}),
    summary: entry.summary,
    format: entry.format,
    beatCount: entry.beatCount,
    ...(entry.durationMs !== null ? { durationMs: entry.durationMs } : {}),
    citationCount: entry.citationCount,
    publishedAt: entry.publishedAt,
    ...(entry.bundlePath !== null ? { bundlePath: entry.bundlePath } : {}),
  }));

function makeValidDocumentaryStory(
  slug: string,
  personId: string,
  title: string,
  beats: readonly DocumentaryBeat[],
  audioDurationMs?: number
): DocumentaryStory {
  return {
    schemaVersion: 1,
    id: `id-${slug}`,
    slug,
    personId,
    personName: 'Jane Doe',
    title,
    summary: `Summary for ${title}`,
    publishedAt: '2026-12-01T00:00:00Z',
    citations: [],
    format: 'documentary',
    aspectRatio: '16:9',
    ...(audioDurationMs !== undefined
      ? { audio: { asset: `/media/${slug}.mp3`, durationMs: audioDurationMs } }
      : {}),
    beats: [...beats],
  };
}

describe('Pass 7: Book Publishing client under netem fault injection', () => {
  it('handles all non-corrupt netem faults deterministically in getStatus', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(NON_CORRUPT_FAULTS));
      const trimPreset = tc.draw(gs.sampledFrom([...TRIM_PRESET_IDS]));
      const jobId = tc.draw(slugGen);
      const return404 = tc.draw(gs.booleans());

      const handle = createHegelNetemFetch(async () => {
        if (return404) {
          return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makeBookStatusPayload(jobId, trimPreset)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }, [fault]);

      const client = createHttpBookPublishingClient({
        apiBaseUrl: 'https://kinloom.test/',
        fetchImpl: handle.fetch,
      });

      if (fault.kind === 'ok' || fault.kind === 'delay_reorder' || fault.kind === 'duplicate_replay') {
        const result = await client.getStatus();
        if (return404) {
          expect(result).toBeNull();
        } else {
          expect(result).not.toBeNull();
          expect(result?.defaults.trim_preset).toBe(trimPreset);
          expect(result?.jobs[0]?.jobId).toBe(jobId);
          expect(result?.cached_render?.artifacts.interior_pdf_url).toBe(
            'https://kinloom.test/api/plugins/book-publishing/artifacts/interior.pdf'
          );
          expect(result?.cached_render?.artifacts.cover_pdf_url).toBe(
            'https://kinloom.test/api/plugins/book-publishing/artifacts/cover.pdf'
          );
        }
      } else if (fault.kind === 'loss') {
        await expect(client.getStatus()).rejects.toThrow(TypeError);
      } else if (fault.kind === 'timeout') {
        await expect(client.getStatus()).rejects.toThrow(/aborted/i);
      } else {
        const expectedStatus = Number(fault.kind.slice(5));
        await expect(client.getStatus()).rejects.toSatisfy(
          (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
        );
      }
      expect(handle.callCount()).toBe(1);
    }, PASS7_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: bookPublishingClient.ts:65,104,137,162,182 calls `await res.json()`
  // outside the `try { ... } catch { throw new ApiClientError(res.status, 'INVALID_API_RESPONSE', ...) }`
  // block in all 5 methods. Under `corrupt_json`, raw `SyntaxError: Unexpected end of JSON input` leaks.
  // Shrunk counterexample: fault={kind:"corrupt_json",delayTicks:0,retryAfterSec:0,corruptVariant:0}, op="getStatus"
  it('wraps corrupt_json HTTP 200 responses into ApiClientError(INVALID_API_RESPONSE)', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const op = tc.draw(
        gs.sampledFrom([
          'getStatus',
          'compileBook',
          'estimateCost',
          'submitPrintJob',
          'getJobStatus',
        ] as const)
      );
      const handle = createHegelNetemFetch(async () => new Response('{}', { status: 200 }), [fault]);
      const client = createHttpBookPublishingClient({
        apiBaseUrl: 'https://kinloom.test',
        fetchImpl: handle.fetch,
      });

      const call = (): Promise<unknown> => {
        switch (op) {
          case 'getStatus':
            return client.getStatus();
          case 'compileBook':
            return client.compileBook({
              trimPreset: 'us-letter-landscape',
              binding: 'hardcover-casewrap-glossy',
              paperStock: '80lb-coated-white-color',
              edition: 'public',
            });
          case 'estimateCost':
            return client.estimateCost({
              trimPreset: 'us-letter-landscape',
              binding: 'hardcover-casewrap-glossy',
              paperStock: '80lb-coated-white-color',
              interiorPageCount: 32,
              quantity: 1,
              shippingLevel: 'ground',
              shippingAddress: VALID_ADDRESS,
            });
          case 'submitPrintJob':
            return client.submitPrintJob({
              trimPreset: 'us-letter-landscape',
              binding: 'hardcover-casewrap-glossy',
              paperStock: '80lb-coated-white-color',
              edition: 'public',
              quantity: 1,
              shippingLevel: 'ground',
              shippingAddress: VALID_ADDRESS,
            });
          case 'getJobStatus':
            return client.getJobStatus('job-1');
        }
      };

      await expect(call()).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiClientError && err.code === 'INVALID_API_RESPONSE'
      );
    }, PASS7_SETTINGS);
  });

  it('handles mixed compileBook, estimateCost, submitPrintJob, and getJobStatus schedules under netem', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({ minSize: 1, maxSize: 5, allowedKinds: NON_CORRUPT_FAULTS })
      );
      const ops = tc.draw(
        gs.arrays(gs.sampledFrom(['compile', 'estimate', 'submit', 'jobStatus'] as const), {
          minSize: schedule.length,
          maxSize: schedule.length,
        })
      );
      const jobId = tc.draw(gs.fromRegex('^job [a-z0-9]{1,5}/[0-9]{1,3}$'));
      const totalCostCents = tc.draw(gs.integers({ minValue: 500, maxValue: 500_000 }));
      const quantity = tc.draw(gs.integers({ minValue: 1, maxValue: 25 }));

      const handle = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/compile')) {
          return new Response(
            JSON.stringify(makeBookCompilePayload('/artifacts/int.pdf', 'https://cdn.test/cov.pdf')),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/estimate')) {
          return new Response(JSON.stringify(makeBookEstimatePayload(totalCostCents)), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makeBookJobPayload(jobId, 'in_production', quantity)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }, schedule);

      const client = createHttpBookPublishingClient({
        apiBaseUrl: 'https://kinloom.test/',
        fetchImpl: handle.fetch,
      });

      const compileInput: UiBookCompileInput = {
        trimPreset: 'trade-6x9',
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        edition: 'public',
      };
      const estimateInput: UiBookEstimateInput = {
        trimPreset: 'trade-6x9',
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        interiorPageCount: 32,
        quantity,
        shippingLevel: 'ground',
        shippingAddress: VALID_ADDRESS,
      };
      const submitInput: UiBookSubmitJobInput = {
        ...compileInput,
        quantity,
        shippingLevel: 'ground',
        shippingAddress: VALID_ADDRESS,
      };

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        const op = ops[i];
        if (!step || !op) continue;

        const runOp = async () => {
          if (op === 'compile') return client.compileBook(compileInput);
          if (op === 'estimate') return client.estimateCost(estimateInput);
          if (op === 'submit') return client.submitPrintJob(submitInput);
          return client.getJobStatus(jobId);
        };

        if (step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay') {
          const res = await runOp();
          if (op === 'compile') {
            const compiled = res as Awaited<ReturnType<typeof client.compileBook>>;
            expect(compiled.artifacts.interior_pdf_url).toBe('https://kinloom.test/artifacts/int.pdf');
            expect(compiled.artifacts.cover_pdf_url).toBe('https://cdn.test/cov.pdf');
          } else if (op === 'estimate') {
            const est = res as Awaited<ReturnType<typeof client.estimateCost>>;
            expect(est.quote.totalCostCents).toBe(totalCostCents);
          } else if (op === 'submit') {
            const sub = res as Awaited<ReturnType<typeof client.submitPrintJob>>;
            expect(sub.job.jobId).toBe(jobId);
            expect(sub.job.quantity).toBe(quantity);
          } else {
            const job = res as Awaited<ReturnType<typeof client.getJobStatus>>;
            expect(job.jobId).toBe(jobId);
            expect(handle.events[handle.events.length - 1]?.url).toContain(encodeURIComponent(jobId));
          }
        } else if (step.kind === 'loss') {
          await expect(runOp()).rejects.toThrow(TypeError);
        } else if (step.kind === 'timeout') {
          await expect(runOp()).rejects.toThrow(/aborted/i);
        } else {
          const expectedStatus = Number(step.kind.slice(5));
          await expect(runOp()).rejects.toSatisfy(
            (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
          );
        }
      }
      expect(handle.callCount()).toBe(schedule.length);
    }, PASS7_SETTINGS);
  });

  it('isolates concurrent getJobStatus calls under delay_reorder and respects AbortSignal', async () => {
    await hegel.testAsync(async (tc) => {
      const jobIds = tc.draw(gs.arrays(slugGen, { minSize: 2, maxSize: 4 }).map((ids) => [...new Set(ids)]));
      if (jobIds.length < 2) return;
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: jobIds.length,
          maxSize: jobIds.length,
          allowedKinds: ['ok', 'delay_reorder', 'duplicate_replay'],
        })
      );

      const handle = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const id = decodeURIComponent(url.split('/').pop() ?? '');
        return new Response(JSON.stringify(makeBookJobPayload(id, 'shipped', 2)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }, schedule);

      const client = createHttpBookPublishingClient({
        apiBaseUrl: 'https://kinloom.test',
        fetchImpl: handle.fetch,
      });

      const results = await Promise.all(jobIds.map((id) => client.getJobStatus(id)));
      expect(results.map((r) => r.jobId)).toEqual(jobIds);

      const controller = new AbortController();
      controller.abort();
      await expect(client.getStatus({ signal: controller.signal })).rejects.toThrow(/aborted/i);
    }, PASS7_SETTINGS);
  });
});

describe('Pass 7: Stories client under netem fault injection', () => {
  it('handles listStories and getStory across non-corrupt netem faults', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(NON_CORRUPT_FAULTS));
      const entries = tc.draw(gs.arrays(storyManifestEntryGen, { minSize: 1, maxSize: 5 }));
      const targetEntry = entries[0];
      if (!targetEntry) return;
      const filterByPerson = tc.draw(gs.booleans());

      const docStory = makeValidDocumentaryStory(targetEntry.slug, targetEntry.personId, targetEntry.title, [
        {
          id: 'b1',
          title: 'Opening',
          startMs: 0,
          durationMs: 5000,
          narration: 'Hello',
          caption: 'Cap',
          citationIds: [],
        },
      ]);

      const handle = createHegelNetemFetch(
        async (input) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.endsWith('stories-manifest.json')) {
            return new Response(
              JSON.stringify({
                version: 1,
                updatedAt: '2026-12-01T00:00:00Z',
                stories: entries,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify(docStory), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
        [fault, fault]
      );

      const client = createHttpStoriesClient({
        baseUrl: 'https://kinloom.test/',
        fetchImpl: handle.fetch,
      });

      const personFilter = filterByPerson ? targetEntry.personId : undefined;

      if (fault.kind === 'ok' || fault.kind === 'delay_reorder' || fault.kind === 'duplicate_replay') {
        const list = await client.listStories(personFilter ? { personId: personFilter } : {});
        const expectedCount = personFilter
          ? entries.filter((e) => e.personId === personFilter).length
          : entries.length;
        expect(list.length).toBe(expectedCount);
        const fetched = await client.getStory(targetEntry.slug);
        expect(fetched?.slug).toBe(targetEntry.slug);
      } else if (HTTP_ERROR_FAULTS.includes(fault.kind)) {
        await expect(client.listStories()).resolves.toEqual([]);
        await expect(client.getStory(targetEntry.slug)).resolves.toBeNull();
      } else if (fault.kind === 'loss') {
        await expect(client.listStories()).rejects.toThrow(TypeError);
        await expect(client.getStory(targetEntry.slug)).rejects.toThrow(TypeError);
      } else if (fault.kind === 'timeout') {
        await expect(client.listStories()).rejects.toThrow(/aborted/i);
        await expect(client.getStory(targetEntry.slug)).rejects.toThrow(/aborted/i);
      }
    }, PASS7_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: storiesClient.ts:67 and :80 call `await res.json()` without try/catch.
  // Both listStories and getStory fail-soft to `[]` / `null` on `!res.ok` and Zod `safeParse` failures,
  // but throw an uncaught `SyntaxError` on HTTP 200 with corrupt/truncated JSON or HTML gateway bodies.
  // Shrunk counterexample: fault={kind:"corrupt_json",delayTicks:0,retryAfterSec:0,corruptVariant:0}, slug="0"
  it('degrades gracefully on corrupt_json HTTP 200 responses in listStories and getStory', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const slug = tc.draw(slugGen);
      const handle = createHegelNetemFetch(async () => new Response('{}', { status: 200 }), [fault, fault]);
      const client = createHttpStoriesClient({
        baseUrl: 'https://kinloom.test',
        fetchImpl: handle.fetch,
      });

      await expect(client.listStories()).resolves.toEqual([]);
      await expect(client.getStory(slug)).resolves.toBeNull();
    }, PASS7_SETTINGS);
  });

  it('createStaticStoriesClient sorts deterministically and filters by personId', async () => {
    await hegel.testAsync(async (tc) => {
      const rawSpecs = tc.draw(
        gs.arrays(
          gs.record({
            slug: slugGen,
            personId: personIdGen,
            title: safeWordGen,
          }),
          { minSize: 0, maxSize: 8 }
        )
      );
      const uniqueBySlug = new Map<string, SpecialtyStory>();
      for (const spec of rawSpecs) {
        if (!uniqueBySlug.has(spec.slug)) {
          uniqueBySlug.set(
            spec.slug,
            makeValidDocumentaryStory(spec.slug, spec.personId, spec.title, [
              {
                id: 'b1',
                title: 'Beat 1',
                startMs: 0,
                durationMs: 3000,
                narration: 'Text',
                caption: 'Cap',
                citationIds: [],
              },
            ])
          );
        }
      }
      const stories = [...uniqueBySlug.values()];
      const client = createStaticStoriesClient({ stories });
      const all = await client.listStories();

      expect(all.length).toBe(stories.length);
      for (let i = 1; i < all.length; i += 1) {
        const prev = all[i - 1];
        const curr = all[i];
        if (prev && curr) {
          expect(prev.title.localeCompare(curr.title)).toBeLessThanOrEqual(0);
        }
      }

      const probePerson = stories[0]?.personId ?? 'person-none';
      const filtered = await client.listStories({ personId: probePerson });
      expect(filtered.every((s) => s.personId === probePerson)).toBe(true);
      expect(filtered.length).toBe(stories.filter((s) => s.personId === probePerson).length);

      for (const s of stories) {
        expect((await client.getStory(s.slug))?.id).toBe(s.id);
      }
      expect(await client.getStory('non-existent-slug-xyz')).toBeNull();
    }, PASS7_SETTINGS);
  });
});

describe('Pass 7: Narrative Audio download invariants and netem fault injection', () => {
  it('always produces safe lowercase filenames and valid extensions across arbitrary inputs', () => {
    hegel.test((tc) => {
      const narrativeSlug = tc.draw(gs.optional(gs.text({ minSize: 0, maxSize: 120 })));
      const personSlug = tc.draw(gs.optional(gs.text({ minSize: 0, maxSize: 120 })));
      const narrativeTitle = tc.draw(gs.text({ minSize: 0, maxSize: 120 }));
      const narrativeKind = tc.draw(gs.sampledFrom([...AUDIO_KINDS]));
      const ext = tc.draw(gs.sampledFrom([...KNOWN_AUDIO_EXTENSIONS, 'exe', 'html', '']));
      const pathKind = tc.draw(
        gs.sampledFrom(['relative_media', 'http_media', 'external', 'empty'] as const)
      );
      const fileBase = tc.draw(slugGen);

      let src = '';
      if (pathKind === 'relative_media') {
        src = `/media/${fileBase}${ext ? `.${ext}` : ''}?v=1`;
      } else if (pathKind === 'http_media') {
        src = `https://kinloom.test/media/${fileBase}${ext ? `.${ext}` : ''}`;
      } else if (pathKind === 'external') {
        src = `https://cdn.example.test/audio/${fileBase}${ext ? `.${ext}` : ''}`;
      }

      const desc = buildNarrativeAudioDownload({
        src,
        narrativeSlug: narrativeSlug ?? null,
        personSlug: personSlug ?? null,
        narrativeTitle,
        narrativeKind,
      });

      expect(desc.filename).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*\.(mp3|wav|m4a|ogg|aac|flac|opus|webm)$/);
      expect(desc.filename).not.toContain('..');
      expect(desc.filename).not.toContain('/');
      expect(desc.filename).not.toContain('\\');
      expect(desc.formatLabel).toBe(desc.extension.toUpperCase());

      if (pathKind === 'relative_media' || pathKind === 'http_media') {
        expect(desc.href).toContain('download=1');
        expect(desc.href).toContain(`filename=${encodeURIComponent(desc.filename)}`);
      } else if (pathKind === 'external') {
        expect(desc.href).toBe(src);
      } else {
        expect(desc.href).toBe('');
      }

      const stem = sanitizeAudioFilenameStem(narrativeTitle);
      expect(stem.length).toBeLessThanOrEqual(80);
      if (stem.length > 0) {
        expect(stem).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      }
    }, PASS7_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: narrativeAudioDownload.ts:69-70 appends '-biography' to `personSlugStem`
  // without re-clamping to `MAX_FILENAME_STEM_LENGTH` (80), allowing stems up to 90 chars.
  // Shrunk counterexample: len=71, ch="a" -> personSlug="a".repeat(71) produces 81-char stem.
  it('keeps resolved filename stem within MAX_FILENAME_STEM_LENGTH (80) for biography kind', () => {
    hegel.test((tc) => {
      const len = tc.draw(gs.integers({ minValue: 1, maxValue: 95 }));
      const ch = tc.draw(gs.sampledFrom(['a', 'b', 'c', '1', '2'] as const));
      const personSlug = ch.repeat(len);
      const narrativeTitle = tc.draw(safeWordGen);
      const desc = buildNarrativeAudioDownload({
        src: '/media/bio.mp3',
        narrativeSlug: null,
        personSlug,
        narrativeTitle,
        narrativeKind: 'biography',
      });
      const stem = desc.filename.slice(0, -(desc.extension.length + 1));
      expect(stem.length).toBeLessThanOrEqual(80);
    }, PASS7_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: narrativeAudioDownload.ts:53 does not trim `src` before matching
  // the extension regex, whereas `buildDownloadHref` (line 87) trims `src`. Trailing whitespace
  // causes non-mp3 extensions (e.g. `.wav `) to silently fall back to `'mp3'`.
  // Shrunk counterexample: ext="wav", padLeft="", padRight=" " (rawSrc="/media/clip.wav ")
  it('extracts the same audio extension regardless of surrounding whitespace on src', () => {
    hegel.test((tc) => {
      const ext = tc.draw(gs.sampledFrom([...KNOWN_AUDIO_EXTENSIONS]));
      const padLeft = tc.draw(gs.fromRegex('^ {0,3}$'));
      const padRight = tc.draw(gs.fromRegex('^ {0,3}$'));
      const rawSrc = `${padLeft}/media/clip.${ext}${padRight}`;
      expect(extractAudioExtension(rawSrc)).toBe(ext);
    }, PASS7_SETTINGS);
  });

  it('fetches generated narrative audio download hrefs cleanly under netem fault schedules', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(netemScheduleGen({ minSize: 1, maxSize: 4 }));
      const slug = tc.draw(slugGen);
      const ext = tc.draw(gs.sampledFrom([...KNOWN_AUDIO_EXTENSIONS]));
      const desc = buildNarrativeAudioDownload({
        src: `https://kinloom.test/media/${slug}.${ext}`,
        narrativeSlug: slug,
        narrativeTitle: 'Family Recording',
        narrativeKind: 'family_story',
      });

      const handle = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(url);
        expect(parsed.searchParams.get('download')).toBe('1');
        expect(parsed.searchParams.get('filename')).toBe(desc.filename);
        return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
          status: 200,
          headers: {
            'content-type': 'audio/mpeg',
            'content-disposition': `attachment; filename="${desc.filename}"`,
          },
        });
      }, schedule);

      for (const step of schedule) {
        if (step.kind === 'loss') {
          await expect(handle.fetch(desc.href)).rejects.toThrow(TypeError);
        } else if (step.kind === 'timeout') {
          await expect(handle.fetch(desc.href)).rejects.toThrow(/aborted/i);
        } else {
          const res = await handle.fetch(desc.href);
          if (
            step.kind === 'ok' ||
            step.kind === 'delay_reorder' ||
            step.kind === 'duplicate_replay' ||
            step.kind === 'corrupt_json'
          ) {
            expect(res.status).toBe(200);
          } else {
            expect(res.status).toBe(Number(step.kind.slice(5)));
          }
        }
      }
      expect(handle.callCount()).toBe(schedule.length);
    }, PASS7_SETTINGS);
  });
});

describe('Pass 7: Book Publishing model pure invariants', () => {
  it('formats currency, timestamps, and job status labels deterministically', () => {
    hegel.test((tc) => {
      const cents = tc.draw(gs.integers({ minValue: -1_000_000, maxValue: 1_000_000 }));
      const currency = tc.draw(gs.sampledFrom(['USD', 'EUR', 'GBP', 'CAD'] as const));
      const formatted = formatBookCurrencyCents(cents, currency);
      if (currency === 'USD') {
        expect(formatted).toMatch(/^\$-?\d+\.\d{2}$/);
      } else {
        expect(formatted).toMatch(new RegExp(`^-?\\d+\\.\\d{2} ${currency}$`));
      }
      expect(formatBookCurrencyCents(Number.NaN, 'USD')).toBe('$0.00');
      expect(formatBookCurrencyCents(Number.POSITIVE_INFINITY, 'USD')).toBe('$0.00');

      const bytes = tc.draw(gs.integers({ minValue: -100, maxValue: 50_000_000 }));
      const byteLabel = formatBookByteSize(bytes);
      expect(byteLabel).toMatch(/^\d+(?:\.\d{1,2})? (B|KB|MB)$/);

      const year = tc.draw(gs.integers({ minValue: 1900, maxValue: 2100 }));
      const month = String(tc.draw(gs.integers({ minValue: 1, maxValue: 12 }))).padStart(2, '0');
      const day = String(tc.draw(gs.integers({ minValue: 1, maxValue: 28 }))).padStart(2, '0');
      const hour = String(tc.draw(gs.integers({ minValue: 0, maxValue: 23 }))).padStart(2, '0');
      const minute = String(tc.draw(gs.integers({ minValue: 0, maxValue: 59 }))).padStart(2, '0');
      expect(formatBookTimestampLabel(`${year}-${month}-${day}T${hour}:${minute}:00Z`)).toBe(
        `${year}-${month}-${day} ${hour}:${minute} UTC`
      );
      expect(formatBookTimestampLabel(`${year}-${month}-${day}`)).toBe(`${year}-${month}-${day}`);

      const status = tc.draw(
        gs.sampledFrom([
          'created',
          'validating',
          'ready_for_production',
          'in_production',
          'shipped',
          'rejected',
          'canceled',
          'custom_status',
        ] as const)
      );
      expect(formatBookJobStatusLabel(status).length).toBeGreaterThan(0);
    }, PASS7_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: bookPublishingModel.ts:223-224 computes `Math.max(0, Math.round(bytes || 0))`
  // inside the `!Number.isFinite(bytes)` guard. For `Infinity`, `Infinity || 0` is `Infinity`, so
  // `formatBookByteSize(Infinity)` returns `"Infinity B"` instead of `"0 B"`.
  // Shrunk counterexample: nonFinite=Infinity
  it('formatBookByteSize never emits Infinity or NaN for non-finite numbers', () => {
    hegel.test((tc) => {
      const nonFinite = tc.draw(
        gs.sampledFrom([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
      );
      const label = formatBookByteSize(nonFinite);
      expect(label).toBe('0 B');
    }, PASS7_SETTINGS);
  });

  it('validates shipping addresses and matches render specs consistently', () => {
    hegel.test((tc) => {
      const trimPreset = tc.draw(gs.sampledFrom([...TRIM_PRESET_IDS]));
      const binding = tc.draw(gs.sampledFrom([...BINDING_IDS]));
      const paperStock = tc.draw(gs.sampledFrom([...PAPER_STOCK_IDS]));
      const edition = tc.draw(gs.sampledFrom(['public', 'private'] as const)) as UiBookEdition;
      const includeLiving = tc.draw(gs.booleans());
      const title = tc.draw(safeWordGen);
      const subtitle = tc.draw(safeWordGen);
      const dedication = tc.draw(safeWordGen);
      const branchId = tc.draw(slugGen);

      const spec: UiBookRenderSpec = {
        title,
        subtitle,
        dedication,
        trimPreset,
        binding,
        paperStock,
        edition,
        includeLiving: edition === 'private' ? includeLiving : false,
        allowLivingPortraits: false,
        branchId,
        rootPersonId: 'person-1',
        proofMarks: false,
      };

      expect(
        doesBookSpecMatchForm(spec, {
          title: `  ${title}  `,
          subtitle: ` ${subtitle} `,
          dedication: `${dedication}  `,
          trimPreset,
          binding,
          paperStock,
          edition,
          includeLiving: edition === 'public' ? !spec.includeLiving : includeLiving,
          branchId: ` ${branchId} `,
        })
      ).toBe(true);

      const countryCode = tc.draw(gs.fromRegex('^[A-Za-z]{2}$'));
      const phoneNumber = tc.draw(gs.fromRegex('^[0-9]{5,15}$'));
      expect(
        validateUiShippingAddress({
          name: title,
          street1: '100 Main St',
          city: 'Holland',
          countryCode,
          postalCode: '49423',
          phoneNumber,
        })
      ).toBeNull();

      const badCountry = tc.draw(gs.sampledFrom(['', 'U', 'USA', '12', 'U1']));
      expect(
        validateUiShippingAddress({
          ...VALID_ADDRESS,
          countryCode: badCountry,
        })
      ).not.toBeNull();
    }, PASS7_SETTINGS);
  });

  it('parsers preserve valid book responses, default invalid enums, and reject malformed roots', () => {
    hegel.test((tc) => {
      const trimPreset = tc.draw(gs.sampledFrom([...TRIM_PRESET_IDS]));
      const jobId = tc.draw(slugGen);
      const rawStatus = makeBookStatusPayload(jobId, trimPreset);
      const parsedStatus = parseUiBookStatusResponse(rawStatus);
      expect(parsedStatus.defaults.trim_preset).toBe(trimPreset);
      expect(parsedStatus.jobs.length).toBe(1);
      expect(parsedStatus.jobs[0]?.jobId).toBe(jobId);

      const parsedCompile = parseUiBookCompileResponse(makeBookCompilePayload('/a.pdf', '/b.pdf'));
      expect(parsedCompile.report.counts.finalPageCount).toBeGreaterThanOrEqual(24);

      const cents = tc.draw(gs.integers({ minValue: 0, maxValue: 999_999 }));
      const parsedEst = parseUiBookEstimateResponse(makeBookEstimatePayload(cents));
      expect(parsedEst.quote.totalCostCents).toBe(cents);

      const parsedJob = parseUiBookSubmitJobResponse(makeBookJobPayload(jobId, 'shipped', 3));
      expect(parsedJob.job.quantity).toBe(3);

      const badRoot = tc.draw(gs.sampledFrom([null, undefined, 42, 'bad', {}, []]));
      expect(() => parseUiBookStatusResponse(badRoot)).toThrow();
      expect(() => parseUiBookCompileResponse(badRoot)).toThrow();
      expect(() => parseUiBookEstimateResponse(badRoot)).toThrow();
      expect(() => parseUiBookSubmitJobResponse(badRoot)).toThrow();
    }, PASS7_SETTINGS);
  });
});

describe('Pass 7: Stories model pure invariants', () => {
  it('format filters, duration labels, and clock labels obey bounds and determinism', () => {
    hegel.test((tc) => {
      const rawFilter = tc.draw(gs.optional(gs.text({ minSize: 0, maxSize: 20 })));
      const parsed = parseStoryFormatFilter(rawFilter);
      expect(['all', 'documentary', 'scroll', 'map']).toContain(parsed);
      expect(parseStoryFormatFilter(parsed)).toBe(parsed);

      const fmt = tc.draw(gs.sampledFrom([...STORY_FORMATS]));
      expect(formatStoryFormatLabel(fmt).length).toBeGreaterThan(0);

      const nonPos = tc.draw(gs.integers({ minValue: -50_000, maxValue: 0 }));
      expect(formatStoryDurationLabel(nonPos)).toBe('');
      expect(formatStoryDurationLabel(undefined)).toBe('');

      const posMs = tc.draw(gs.integers({ minValue: 1, maxValue: 3_600_000 }));
      expect(formatStoryDurationLabel(posMs)).toMatch(/^(\d+s|\d+m|\d+m \d+s)$/);

      const clockMs = tc.draw(gs.integers({ minValue: 0, maxValue: 3_600_000 }));
      const clock = formatStoryClockMs(clockMs);
      expect(clock).toMatch(/^\d{2,}:\d{2}$/);
      const secs = Number(clock.split(':')[1]);
      expect(secs).toBeGreaterThanOrEqual(0);
      expect(secs).toBeLessThan(60);
      expect(formatStoryClockMs(-1)).toBe('00:00');
    }, PASS7_SETTINGS);
  });

  it('enforces chapter/beat ordering, clamping, total duration, and active word timestamp bounds', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 0, maxValue: 30 }));
      const idx = tc.draw(gs.integers({ minValue: -50, maxValue: 60 }));
      const clamped = clampBeatIndex(idx, count);
      if (count <= 0) {
        expect(clamped).toBe(0);
      } else {
        expect(clamped).toBeGreaterThanOrEqual(0);
        expect(clamped).toBeLessThan(count);
        expect(clampBeatIndex(clamped, count)).toBe(clamped);
      }

      const durations = tc.draw(
        gs.arrays(gs.integers({ minValue: 500, maxValue: 10_000 }), { minSize: 1, maxSize: 8 })
      );
      let cursor = 0;
      const beats: DocumentaryBeat[] = durations.map((durationMs, i) => {
        const beat: DocumentaryBeat = {
          id: `beat-${i}`,
          title: `Chapter ${i + 1}`,
          startMs: cursor,
          durationMs,
          narration: `Narration ${i}`,
          caption: `Caption ${i}`,
          citationIds: [],
        };
        cursor += durationMs;
        return beat;
      });

      const storyNoAudio = makeValidDocumentaryStory('chapter-test', 'person-1', 'Chapters', beats);
      expect(resolveStoryTotalDurationMs(storyNoAudio)).toBe(cursor);

      const audioDur = tc.draw(gs.integers({ minValue: 100, maxValue: 100_000 }));
      const storyWithAudio = makeValidDocumentaryStory(
        'chapter-test',
        'person-1',
        'Chapters',
        beats,
        audioDur
      );
      expect(resolveStoryTotalDurationMs(storyWithAudio)).toBe(audioDur);

      const t1 = tc.draw(gs.integers({ minValue: -1000, maxValue: cursor + 5000 }));
      const t2 = tc.draw(gs.integers({ minValue: t1, maxValue: cursor + 5000 }));
      const b1 = resolveDocumentaryBeatAtTime(storyNoAudio, t1);
      const b2 = resolveDocumentaryBeatAtTime(storyNoAudio, t2);
      expect(b1).toBeGreaterThanOrEqual(0);
      expect(b1).toBeLessThan(beats.length);
      expect(b2).toBeGreaterThanOrEqual(b1);
      expect(b2).toBeLessThan(beats.length);

      const wordDurations = tc.draw(
        gs.arrays(gs.integers({ minValue: 100, maxValue: 1000 }), { minSize: 1, maxSize: 10 })
      );
      let wCursor = 0;
      const words: StoryWordTimestamp[] = wordDurations.map((d, i) => {
        const w: StoryWordTimestamp = { word: `w${i}`, startMs: wCursor, endMs: wCursor + d };
        wCursor += d;
        return w;
      });
      const probeMs = tc.draw(gs.integers({ minValue: -500, maxValue: wCursor + 500 }));
      const activeIdx = resolveActiveWordIndex(words, probeMs);
      if (activeIdx === -1) {
        expect(probeMs < 0 || probeMs > wCursor).toBe(true);
      } else {
        const matched = words[activeIdx];
        expect(matched).toBeDefined();
        if (matched) {
          expect(probeMs).toBeGreaterThanOrEqual(matched.startMs);
          expect(probeMs).toBeLessThanOrEqual(matched.endMs);
        }
      }
    }, PASS7_SETTINGS);
  });

  it('filterStorySummaries is order-preserving, idempotent, monotonic, and case-insensitive', () => {
    hegel.test((tc) => {
      const stories = tc.draw(gs.arrays(storyManifestEntryGen, { minSize: 0, maxSize: 12 }));
      const format = tc.draw(
        gs.sampledFrom(['all', 'documentary', 'scroll', 'map'] as const)
      ) as StoryFormatFilter;
      const rawPersonId = tc.draw(gs.optional(personIdGen));
      const rawQuery = tc.draw(gs.optional(gs.fromRegex('^[A-Za-z0-9 ]{0,8}$')));
      const personId = rawPersonId ?? undefined;
      const query = rawQuery ?? undefined;

      const once = filterStorySummaries(stories, { format, personId, query });
      const twice = filterStorySummaries(once, { format, personId, query });
      expect(twice).toEqual(once);

      const formatOnly = filterStorySummaries(stories, { format });
      expect(once.length).toBeLessThanOrEqual(formatOnly.length);
      expect(formatOnly.length).toBeLessThanOrEqual(stories.length);

      if (query !== undefined) {
        const upper = filterStorySummaries(stories, {
          format,
          personId,
          query: `  ${query.toUpperCase()}  `,
        });
        expect(upper).toEqual(once);
      }

      let prevIndex = -1;
      for (const item of once) {
        const idx = stories.indexOf(item, prevIndex + 1);
        expect(idx).toBeGreaterThan(prevIndex);
        prevIndex = idx;
      }
    }, PASS7_SETTINGS);
  });

  it('projectMapStops keeps all coordinates within padded SVG viewport and preserves geography order', () => {
    hegel.test((tc) => {
      const stopCoords = tc.draw(
        gs.arrays(
          gs.record({
            lat: gs.integers({ minValue: -85, maxValue: 85 }),
            lng: gs.integers({ minValue: -175, maxValue: 175 }),
          }),
          { minSize: 0, maxSize: 10 }
        )
      );
      const width = tc.draw(gs.integers({ minValue: 200, maxValue: 1200 }));
      const height = tc.draw(gs.integers({ minValue: 200, maxValue: 800 }));
      const padding = tc.draw(gs.integers({ minValue: 10, maxValue: 60 }));

      const stops: MapStop[] = stopCoords.map((coordinates, i) => ({
        id: `stop-${i}`,
        title: `Stop ${i}`,
        date: '1900',
        year: 1900 + i,
        placeLabel: `Place ${i}`,
        coordinates,
        narrative: 'Narrative',
        caption: 'Caption',
        citationIds: [],
      }));

      const projected = projectMapStops(stops, width, height, padding);
      expect(projected.length).toBe(stops.length);

      for (let i = 0; i < projected.length; i += 1) {
        const p = projected[i];
        expect(p).toBeDefined();
        if (!p) continue;
        expect(p.index).toBe(i);
        expect(Number.isFinite(p.x)).toBe(true);
        expect(Number.isFinite(p.y)).toBe(true);
        expect(p.x).toBeGreaterThanOrEqual(padding - 0.1);
        expect(p.x).toBeLessThanOrEqual(width - padding + 0.1);
        expect(p.y).toBeGreaterThanOrEqual(padding - 0.1);
        expect(p.y).toBeLessThanOrEqual(height - padding + 0.1);
      }

      for (let i = 0; i < projected.length; i += 1) {
        for (let j = i + 1; j < projected.length; j += 1) {
          const a = projected[i];
          const b = projected[j];
          if (!a || !b) continue;
          if (a.stop.coordinates.lng < b.stop.coordinates.lng) {
            expect(a.x).toBeLessThanOrEqual(b.x);
          }
          if (a.stop.coordinates.lat < b.stop.coordinates.lat) {
            expect(a.y).toBeGreaterThanOrEqual(b.y);
          }
        }
      }
    }, PASS7_SETTINGS);
  });
});
