import {
  type AtomicMutationOp,
  asSha256Hex,
  type KinloomSiteConfig,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import type { FixedClock } from '../../adapters/systemClock.js';
import { KinloomHttpError } from '../../errors.js';
import { createKinloomServer } from '../../http/router.js';
import {
  DEFAULT_CONTENT_SECURITY_POLICY,
  PDF_MEDIA_CONTENT_SECURITY_POLICY,
} from '../../http/securityHeaders.js';
import { getSessionCookieName, signSessionToken } from '../../http/session.js';
import { computeCoverDimensionsOffline } from './geometry.js';
import { type CloudflareBrowserBinding, createDeterministicPdfRenderer } from './pdfEngine.js';
import { createMockBookPublisherAdapter, signLuluWebhookHmacHex } from './publishers.js';
import { BOOK_PUBLISHING_MEDIA_ROUTE, createBookPublishingServerPlugin } from './serverPlugin.js';
import {
  BOOK_PUBLISHING_ARTIFACTS_ROUTE,
  BOOK_PUBLISHING_COMPILE_ROUTE,
  BOOK_PUBLISHING_ESTIMATE_ROUTE,
  BOOK_PUBLISHING_JOBS_ROUTE,
  BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE,
  BOOK_PUBLISHING_MEMBER_STATUS_ROUTE,
  BOOK_PUBLISHING_PLUGIN_ID,
  BOOK_PUBLISHING_STATUS_ROUTE,
  BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE,
  type BookPublisherProvider,
  type BookShippingAddress,
} from './types.js';

const SESSION_SECRET = 'test-book-publishing-branch-secret-32-chars!!';

const SAMPLE_ADDRESS: BookShippingAddress = {
  name: 'Rowan Alder',
  street1: '100 Maple Archival Lane',
  city: 'Springfield',
  stateCode: 'IL',
  countryCode: 'US',
  postalCode: '62701',
  phoneNumber: '+15555550100',
};

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Alder Chronicle',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_BRANCH_TEST',
    },
    branches: [{ id: 'alder', label: 'Alder Branch', surnames: ['Alder'], lineageGroups: ['direct'] }],
  });
}

async function seedAdminAndPerson(ports: ReturnType<typeof createInMemoryServerPorts>): Promise<string> {
  await ports.repository.upsertUser({
    email: 'admin@archive.example',
    display_name: 'Admin',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-11-27T10:00:00.000Z',
    last_login_at: '2026-11-27T10:00:00.000Z',
  });
  const op: AtomicMutationOp = {
    entity_type: 'person',
    entity_id: 'p-thomas',
    slug: 'thomas-alder',
    action: 'create',
    expected_parent_revision_id: null,
    summary: 'Seed Thomas Alder',
    has_primary_source: true,
    before_json: null,
    after_json: toEntityPayload({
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
      birth_edtf: '1840',
      death_edtf: '1912',
      portrait_url: null,
    }),
  };
  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
    nowIso: '2026-11-27T12:00:00.000Z',
    operations: [op],
  });
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('BookPublishing serverPlugin behavioral edge cases and HTTP error contracts', () => {
  it('validates route paths, malformed JSON, schema validation, inline base64, privacy errors, and settings validation', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'fixed-signing-secret-for-branch-tests-32',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Subpath 404 guards on every route
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}/extra`, {
            headers: { cookie: adminCookie },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}/extra`, {
            method: 'POST',
            headers: authHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}/extra`, {
            method: 'POST',
            headers: authHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/extra`, {
            method: 'POST',
            headers: authHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/a/b`, {
            headers: { cookie: adminCookie },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}`))).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}/extra`, {
            method: 'POST',
            body: '{}',
          })
        )
      ).status
    ).toBe(404);

    // Malformed JSON -> 400 on compile, estimate, jobs
    for (const route of [
      BOOK_PUBLISHING_COMPILE_ROUTE,
      BOOK_PUBLISHING_ESTIMATE_ROUTE,
      BOOK_PUBLISHING_JOBS_ROUTE,
    ]) {
      const badJsonRes = await server.fetch(
        new Request(`https://archive.example${route}`, {
          method: 'POST',
          headers: authHeaders,
          body: '{not-json',
        })
      );
      expect(badJsonRes.status).toBe(400);
    }

    // Schema validation failures -> 422 on compile, estimate, jobs
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ edition: 'bogus' }),
          })
        )
      ).status
    ).toBe(422);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ interiorPageCount: 5, shippingAddress: SAMPLE_ADDRESS }),
          })
        )
      ).status
    ).toBe(422);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ quantity: 0 }),
          })
        )
      ).status
    ).toBe(422);

    // Compile with includeInlineBase64=true and privacy gate failure on private edition without includeLiving
    const inlineRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ includeInlineBase64: true }),
      })
    );
    expect(inlineRes.status).toBe(200);
    const inlineJson = (await inlineRes.json()) as {
      artifacts: { interior_pdf_base64?: string; cover_pdf_base64?: string };
    };
    expect(inlineJson.artifacts.interior_pdf_base64).toBeTruthy();
    expect(inlineJson.artifacts.cover_pdf_base64).toBeTruthy();

    const privErrRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ edition: 'private', includeLiving: false }),
      })
    );
    expect(privErrRes.status).toBe(422);

    // Estimate with odd interiorPageCount rounds up to even
    const oddEstRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ interiorPageCount: 25, quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
      })
    );
    expect(oddEstRes.status).toBe(200);

    // GET /jobs list and GET /jobs/:unknown -> 404
    const listJobsRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(listJobsRes.status).toBe(200);
    expect(((await listJobsRes.json()) as { jobs: unknown[] }).jobs).toEqual([]);

    const missingJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/does-not-exist`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(missingJobRes.status).toBe(404);

    // Artifact token edge cases: no dot, empty part
    expect(
      (await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/nodot`)))
        .status
    ).toBe(401);
    expect(
      (await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/.onlysig`)))
        .status
    ).toBe(401);

    // Settings contact_email validator: invalid email rejected, empty string allowed
    const badEmailRes = await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ values: { contact_email: 'not-an-email' } }),
      })
    );
    expect(badEmailRes.status).toBe(422);

    const clearEmailRes = await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ values: { contact_email: '' } }),
      })
    );
    expect(clearEmailRes.status).toBe(200);

    // Switch provider to lulu without credentials -> estimate returns 422 BOOK_PUBLISHER_CREDENTIALS_MISSING
    await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ values: { publisher_provider: 'lulu', environment: 'sandbox' } }),
      })
    );
    const noCredsRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ interiorPageCount: 24, quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
      })
    );
    expect(noCredsRes.status).toBe(422);
    expect(await noCredsRes.text()).toContain('BOOK_PUBLISHER_CREDENTIALS_MISSING');
  });

  it('handles production confirmation, preflight failures, cached job fallback, and webhook edge payloads', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    let failPreflight = false;
    let failGetStatus = false;
    const baseMock = createMockBookPublisherAdapter({ webhookSecret: 'wh-secret-123' });

    const customProvider: BookPublisherProvider = {
      ...baseMock,
      sandbox: false,
      getCoverDimensions: (spec) => Promise.resolve(computeCoverDimensionsOffline(spec)),
      estimateCost: (req) => baseMock.estimateCost(req),
      validateInteriorAndCover: async (req) => {
        if (failPreflight) {
          return {
            interior: {
              validationId: 'val-err',
              ok: false,
              status: 'error',
              errors: ['Bleed too small'],
              warnings: [],
            },
            cover: { validationId: 'val-ok', ok: true, status: 'normalized', errors: [], warnings: [] },
          };
        }
        return baseMock.validateInteriorAndCover(req);
      },
      createPrintJob: (req) => baseMock.createPrintJob(req),
      getPrintJobStatus: async (jobId) => {
        if (failGetStatus) {
          throw new Error('upstream timeout');
        }
        return baseMock.getPrintJobStatus(jobId);
      },
      verifyWebhookSignature: (raw, headers) => baseMock.verifyWebhookSignature!(raw, headers),
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'lulu',
      defaultEnvironment: 'production',
      publisherFactory: () => customProvider,
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Store webhook secret
    await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          secrets: { lulu_webhook_secret: { action: 'set', value: 'wh-secret-123' } },
        }),
      })
    );

    // 1. Non-sandbox provider rejects without confirmProduction=true
    const unconfirmedRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ quantity: 1, shippingAddress: SAMPLE_ADDRESS }),
      })
    );
    expect(unconfirmedRes.status).toBe(422);
    expect(await unconfirmedRes.text()).toContain('PRODUCTION_CONFIRMATION_REQUIRED');

    // 2. Preflight failure deletes artifacts and returns 422 BOOK_PREFLIGHT_FAILED
    failPreflight = true;
    const preflightFailRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
          confirmProduction: true,
          contactEmail: 'steward@archive.example',
        }),
      })
    );
    expect(preflightFailRes.status).toBe(422);
    expect(await preflightFailRes.text()).toContain('BOOK_PREFLIGHT_FAILED');
    failPreflight = false;

    // 3. Successful production job creation + fallback to cached job when provider poll fails
    const okJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
          confirmProduction: true,
          contactEmail: 'steward@archive.example',
        }),
      })
    );
    expect(okJobRes.status).toBe(201);
    const { job } = (await okJobRes.json()) as { job: { jobId: string } };

    failGetStatus = true;
    const cachedJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/${job.jobId}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(cachedJobRes.status).toBe(200);
    expect(((await cachedJobRes.json()) as { job: { jobId: string } }).job.jobId).toBe(job.jobId);

    // 4. Webhooks: valid HMAC with invalid JSON -> 400; valid HMAC with no data -> updated:false; unknown jobId with string status -> creates record
    const badJsonBytes = new TextEncoder().encode('{bad');
    const badJsonSig = await signLuluWebhookHmacHex('wh-secret-123', badJsonBytes);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
            method: 'POST',
            headers: { 'Lulu-HMAC-SHA256': badJsonSig },
            body: badJsonBytes,
          })
        )
      ).status
    ).toBe(400);

    const pingBytes = new TextEncoder().encode(JSON.stringify({ topic: 'PING' }));
    const pingSig = await signLuluWebhookHmacHex('wh-secret-123', pingBytes);
    const pingRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'Lulu-HMAC-SHA256': pingSig },
        body: pingBytes,
      })
    );
    expect(pingRes.status).toBe(200);
    expect(await pingRes.json()).toEqual({ accepted: true, updated: false });

    const newJobBytes = new TextEncoder().encode(
      JSON.stringify({
        topic: 'PRINT_JOB_STATUS_CHANGED',
        data: { id: 'ext-unknown-99', status: 'IN_PRODUCTION' },
      })
    );
    const newJobSig = await signLuluWebhookHmacHex('wh-secret-123', newJobBytes);
    const newJobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'Lulu-HMAC-SHA256': newJobSig },
        body: newJobBytes,
      })
    );
    expect(newJobRes.status).toBe(200);
    expect(await newJobRes.json()).toMatchObject({
      accepted: true,
      updated: true,
      job_id: 'ext-unknown-99',
      status: 'in_production',
    });
  });
  it('serves status readiness, verifies/expires/revokes signed artifact tokens, and updates existing jobs via Lulu webhook', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'fixed-signing-secret-for-artifact-tests-32',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Configure webhook secret
    await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${BOOK_PUBLISHING_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          secrets: { lulu_webhook_secret: { action: 'set', value: 'wh-secret-existing' } },
        }),
      })
    );

    // 1. GET /status returns readiness metrics and defaults
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      plugin_id: string;
      readiness: { included_people: number; estimated_pages: number } | null;
      jobs: unknown[];
    };
    expect(statusJson.plugin_id).toBe(BOOK_PUBLISHING_PLUGIN_ID);
    expect(statusJson.readiness?.included_people).toBeGreaterThanOrEqual(1);
    expect(statusJson.readiness?.estimated_pages).toBeGreaterThanOrEqual(24);

    // 2. Compile book to obtain signed capability artifact URLs
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({}),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileJson = (await compileRes.json()) as {
      artifacts: { interior_pdf_url: string; cover_pdf_url: string };
    };
    const interiorUrl = new URL(compileJson.artifacts.interior_pdf_url, 'https://archive.example').toString();
    const coverUrl = new URL(compileJson.artifacts.cover_pdf_url, 'https://archive.example').toString();
    expect(interiorUrl).toContain(BOOK_PUBLISHING_ARTIFACTS_ROUTE);

    // Valid token serves inline PDF with private, no-store, noindex, and same-origin framing headers
    const pdfRes = await server.fetch(new Request(interiorUrl));
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfRes.headers.get('content-disposition')).toMatch(/^inline; filename=".*\.pdf"$/);
    expect(pdfRes.headers.get('cache-control')).toBe('private, no-store');
    expect(pdfRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pdfRes.headers.get('x-robots-tag')).toContain('noindex');
    expect(pdfRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(pdfRes.headers.get('content-security-policy')).toBe(PDF_MEDIA_CONTENT_SECURITY_POLICY);
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(new TextDecoder().decode(pdfBytes.slice(0, 5))).toBe('%PDF-');

    // ?download=1 forces attachment disposition with strict framing denial headers
    const pdfDownloadUrl = new URL(interiorUrl);
    pdfDownloadUrl.searchParams.set('download', '1');
    const pdfDownloadRes = await server.fetch(new Request(pdfDownloadUrl.toString()));
    expect(pdfDownloadRes.status).toBe(200);
    expect(pdfDownloadRes.headers.get('content-type')).toBe('application/pdf');
    expect(pdfDownloadRes.headers.get('content-disposition')).toMatch(/^attachment; filename=".*\.pdf"$/);
    expect(pdfDownloadRes.headers.get('cache-control')).toBe('private, no-store');
    expect(pdfDownloadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(pdfDownloadRes.headers.get('x-frame-options')).toBe('DENY');
    expect(pdfDownloadRes.headers.get('content-security-policy')).toBe(DEFAULT_CONTENT_SECURITY_POLICY);

    // Tampered signature -> 401 with default framing denial headers
    const tamperedUrl = `${interiorUrl.slice(0, -4)}XXXX`;
    const tamperedRes = await server.fetch(new Request(tamperedUrl));
    expect(tamperedRes.status).toBe(401);
    expect(tamperedRes.headers.get('x-frame-options')).toBe('DENY');
    expect(tamperedRes.headers.get('content-security-policy')).toBe(DEFAULT_CONTENT_SECURITY_POLICY);

    // Create a print job, then test invalid webhook HMAC (401) and valid webhook updating existing job (200)
    const jobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
          contactEmail: 'steward@archive.example',
        }),
      })
    );
    expect(jobRes.status).toBe(201);
    const { job } = (await jobRes.json()) as { job: { jobId: string } };

    // Invalid webhook signature -> 401
    const invalidSigRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'Lulu-HMAC-SHA256': '0000deadbeef' },
        body: JSON.stringify({ topic: 'PRINT_JOB_STATUS_CHANGED', data: { id: job.jobId } }),
      })
    );
    expect(invalidSigRes.status).toBe(401);

    // Valid webhook updating existing job to SHIPPED with tracking URL + revoking artifacts
    const shippedBytes = new TextEncoder().encode(
      JSON.stringify({
        topic: 'PRINT_JOB_STATUS_CHANGED',
        data: {
          id: job.jobId,
          status: { name: 'SHIPPED', message: 'Dispatched via USPS Priority' },
          line_items: [{ tracking_urls: ['https://tracking.example/usps-123'] }],
        },
      })
    );
    const shippedSig = await signLuluWebhookHmacHex('wh-secret-existing', shippedBytes);
    const shippedRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
        method: 'POST',
        headers: { 'Lulu-HMAC-SHA256': shippedSig },
        body: shippedBytes,
      })
    );
    expect(shippedRes.status).toBe(200);
    expect(await shippedRes.json()).toMatchObject({
      accepted: true,
      updated: true,
      job_id: job.jobId,
      status: 'shipped',
    });

    // Advance clock past artifact TTL (48h+) so cover token expires and triggers cleanup
    (ports.clock as FixedClock).advanceMs(72 * 60 * 60 * 1000);
    expect((await server.fetch(new Request(coverUrl))).status).toBe(401);
  });
  it('covers disabled plugin state, job privacy/contact errors, live job refresh merge, revoked media, and signed malformed artifact tokens', async () => {
    // 1. Disabled plugin option
    const disabled = createBookPublishingServerPlugin({ enabled: false });
    expect(disabled.status).toBe('disabled');
    expect(disabled.getStatus?.()).toMatchObject({ status: 'disabled' });

    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);
    const signingSecret = 'fixed-signing-secret-for-malformed-tokens-32';

    let refreshTracking: string[] = [];
    const baseMock = createMockBookPublisherAdapter();
    const refreshProvider: BookPublisherProvider = {
      ...baseMock,
      getPrintJobStatus: async (jobId) => ({
        providerId: 'mock',
        jobId,
        externalId: jobId,
        title: `Refreshed ${jobId}`,
        status: 'in_production',
        statusDetail: refreshTracking.length > 0 ? 'Printing' : undefined,
        trackingUrls: refreshTracking,
        sandbox: true,
        quantity: 1,
        spec: {
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: 24,
        },
        updatedAt: '2026-11-28T12:00:00.000Z',
      }),
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: signingSecret,
      publisherFactory: () => refreshProvider,
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // 2. POST /jobs with private edition + includeLiving=false -> 422 privacy error
    const jobPrivErr = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
          contactEmail: 'steward@archive.example',
          edition: 'private',
          includeLiving: false,
        }),
      })
    );
    expect(jobPrivErr.status).toBe(422);

    // 3. GET /jobs/:id when job is NOT yet cached locally (fresh provider lookup)
    refreshTracking = [];
    const uncachedRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/remote-job-42`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(uncachedRes.status).toBe(200);
    expect(((await uncachedRes.json()) as { job: { jobId: string } }).job.jobId).toBe('remote-job-42');

    // 4. GET /jobs/:id again when job IS cached locally (merges refreshed status + trackingUrls)
    refreshTracking = ['https://track.example/merged-42'];
    const mergedRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/remote-job-42`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(mergedRes.status).toBe(200);
    const mergedJson = (await mergedRes.json()) as { job: { trackingUrls: string[] } };
    expect(mergedJson.job.trackingUrls).toEqual(['https://track.example/merged-42']);

    // 5. Signed artifact tokens with malformed JSON, missing fields, unsafe aid, and missing stored media
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(signingSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signPayload = async (rawPayload: string): Promise<string> => {
      const b64 = Buffer.from(rawPayload, 'utf8').toString('base64url');
      const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(b64));
      const sig = Buffer.from(sigBuf).toString('base64url');
      return `${b64}.${sig}`;
    };

    const futureExp = Date.parse(ports.clock.nowIso()) + 3_600_000;
    const badTokens = await Promise.all([
      signPayload('{not-json'),
      signPayload(JSON.stringify({ wrong: true })),
      signPayload(JSON.stringify({ aid: '../escape', exp: futureExp })),
      signPayload(JSON.stringify({ aid: 'art_missing_media_1234', exp: futureExp })),
    ]);
    for (const tok of badTokens) {
      const res = await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_ARTIFACTS_ROUTE}/${tok}`)
      );
      expect(res.status).toBe(401);
    }
  });

  it('rewrites private archive media to signed book-media URLs with header dimension probing and enforces token/key validation', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: 'book-media-test-secret-0123456789',
    });
    const server = createKinloomServer({
      siteConfig: siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });

    // Minimal valid 1200x900 PNG header (24 bytes) stored in private mediaStore
    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
      0x00, 0x04, 0xb0, 0x00, 0x00, 0x03, 0x84,
    ]);
    await ports.mediaStore.put({
      key: 'media/portrait-1890.png',
      body: pngHeader.buffer,
      contentType: 'image/png',
      sha256: 'a'.repeat(64) as never,
    });
    await ports.mediaStore.put({
      key: 'media/not-image.txt',
      body: new TextEncoder().encode('hello').buffer,
      contentType: 'text/plain',
      sha256: 'b'.repeat(64) as never,
    });
    await ports.mediaStore.put({
      key: 'sources/scan-1890.png',
      body: pngHeader.buffer,
      contentType: '',
      sha256: 'c'.repeat(64) as never,
    });

    const seedRes = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@archive.example', author_name: 'Steward', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_media_test',
          expected_parent_revision_id: null,
          summary: 'seed person with portrait',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_media_test',
            slug: 'media-test',
            full_name: 'Cornelis Maple',
            given_name: 'Cornelis',
            surname: 'Maple',
            alt_names: [],
            sex: 'M',
            living: false,
            is_living: false,
            birth_edtf: '1850',
            death_edtf: '1920',
            portrait_url: '/media/portrait-1890.png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_media_test',
          expected_parent_revision_id: null,
          summary: 'seed media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_media_test',
            kind: 'portrait',
            person_id: 'per_media_test',
            file: '/media/portrait-1890.png',
            caption: 'Studio portrait of Cornelis Maple',
            date_edtf: '1890',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_same_origin_url',
          expected_parent_revision_id: null,
          summary: 'seed same-origin media url',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_same_origin_url',
            kind: 'family_photo',
            person_id: 'per_media_test',
            file: 'https://archive.example/media/portrait-1890.png',
            caption: 'Same-origin URL photo',
            date_edtf: '1891',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_external_url',
          expected_parent_revision_id: null,
          summary: 'seed external media url',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_external_url',
            kind: 'family_photo',
            person_id: 'per_media_test',
            file: 'https://other.example/external.jpg',
            caption: 'External URL photo',
            date_edtf: '1892',
            mime_type: 'image/jpeg',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_bare_file',
          expected_parent_revision_id: null,
          summary: 'seed bare filename media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_bare_file',
            kind: 'family_photo',
            person_id: 'per_media_test',
            file: 'portrait-1890.png',
            caption: 'Bare filename photo',
            date_edtf: '1893',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },

        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_data_uri',
          expected_parent_revision_id: null,
          summary: 'seed data uri media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_data_uri',
            kind: 'family_photo',
            person_id: 'per_media_test',
            file: 'data:image/png;base64,iVBORw0KGgo=',
            caption: 'Inline data URI photo',
            date_edtf: '1894',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_non_image_file',
          expected_parent_revision_id: null,
          summary: 'seed non-image media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_non_image_file',
            kind: 'document_scan',
            person_id: 'per_media_test',
            file: '/media/not-image.txt',
            caption: 'Plain text file',
            date_edtf: '1895',
            mime_type: 'text/plain',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_traversal_file',
          expected_parent_revision_id: null,
          summary: 'seed traversal media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_traversal_file',
            kind: 'document_scan',
            person_id: 'per_media_test',
            file: '/media/../secret.png',
            caption: 'Traversal path',
            date_edtf: '1896',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_missing_file',
          expected_parent_revision_id: null,
          summary: 'seed missing media',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_missing_file',
            kind: 'family_photo',
            person_id: 'per_media_test',
            file: '/media/does-not-exist.png',
            caption: 'Missing media file',
            date_edtf: '1897',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'med_source_scan',
          expected_parent_revision_id: null,
          summary: 'seed sources scan with inferred mime',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'med_source_scan',
            kind: 'document_scan',
            person_id: 'per_media_test',
            file: '/sources/scan-1890.png',
            caption: 'Source scan photo',
            date_edtf: '1898',
            mime_type: 'image/png',
            has_primary_source: true,
          },
        },
      ],
    });
    expect(seedRes.kind).toBe('committed');

    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          edition: 'public',
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compiled = (await compileRes.json()) as { preview: { interior_html: string } };
    const signedMatch = /https:\/\/archive\.example\/api\/plugins\/book-publishing\/media\/[^"'\s]+/.exec(
      compiled.preview.interior_html
    );
    expect(signedMatch?.[0]).toBeDefined();

    // Unauthenticated headless browser fetches signed URL -> 200 image/png with media CSP!
    const imgRes = await server.fetch(new Request(signedMatch![0]));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    expect(imgRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");

    // Extract portrait token
    const tokenPart = new URL(signedMatch![0]).pathname
      .slice(`${BOOK_PUBLISHING_MEDIA_ROUTE}/`.length)
      .split('/')[0]!;

    // Swapping :storeKey on a valid key-scoped token -> 403
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${tokenPart}/media/missing.png`)
        )
      ).status
    ).toBe(403);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${tokenPart}/sources/scan-1890.png`
          )
        )
      ).status
    ).toBe(403);

    // Invalid token -> 401; bad prefix -> 404
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/bad.sig/media/portrait-1890.png`)
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${tokenPart}/secrets/key.png`)
        )
      ).status
    ).toBe(404);

    // Missing slash / bare route / malformed token without dot -> 401/404
    expect(
      (await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}`))).status
    ).toBe(404);
    expect(
      (await server.fetch(new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/notoken`)))
        .status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/nodot/media/portrait-1890.png`)
        )
      ).status
    ).toBe(401);

    // Malformed percent-encoding -> 400; encoded path traversal -> 404
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${tokenPart}/media/%E0%A4%A.png`)
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${tokenPart}/media/..%2Fsecret.png`
          )
        )
      ).status
    ).toBe(404);

    // Valid HMAC with non-JSON, wrong purpose, missing key, missing object, or non-image -> 401/404
    const mediaKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode('book-media-test-secret-0123456789:book-media'),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signMediaPayload = async (raw: string): Promise<string> => {
      const b64 = Buffer.from(raw, 'utf8').toString('base64url');
      const sigBuf = await crypto.subtle.sign('HMAC', mediaKey, new TextEncoder().encode(b64));
      return `${b64}.${Buffer.from(sigBuf).toString('base64url')}`;
    };
    const nowExp = Date.parse(ports.clock.nowIso()) + 60_000;
    const badJsonMediaTok = await signMediaPayload('{bad-json');
    const wrongPurposeTok = await signMediaPayload(
      JSON.stringify({ p: 'wrong-purpose', exp: nowExp, key: 'media/portrait-1890.png' })
    );
    const unscopedTok = await signMediaPayload(JSON.stringify({ p: 'book-media', exp: nowExp }));
    const missingKeyTok = await signMediaPayload(
      JSON.stringify({ p: 'book-media', exp: nowExp, key: 'media/missing.png' })
    );
    const nonImageKeyTok = await signMediaPayload(
      JSON.stringify({ p: 'book-media', exp: nowExp, key: 'media/not-image.txt' })
    );
    const sourceScanTok = await signMediaPayload(
      JSON.stringify({ p: 'book-media', exp: nowExp, key: 'sources/scan-1890.png' })
    );
    // Sources prefix with its own scoped token and empty stored contentType infers image/png + media CSP
    const sourceRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${sourceScanTok}/sources/scan-1890.png`
      )
    );
    expect(sourceRes.status).toBe(200);
    expect(sourceRes.headers.get('content-type')).toBe('image/png');
    expect(sourceRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${badJsonMediaTok}/media/portrait-1890.png`
          )
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${wrongPurposeTok}/media/portrait-1890.png`
          )
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${unscopedTok}/media/portrait-1890.png`
          )
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${missingKeyTok}/media/missing.png`
          )
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${nonImageKeyTok}/media/not-image.txt`
          )
        )
      ).status
    ).toBe(404);

    // Expired token (>10m) -> 401
    (ports.clock as FixedClock).advanceMs(15 * 60 * 1000);
    expect((await server.fetch(new Request(signedMatch![0]))).status).toBe(401);
  });

  it('blocks key-swapped living portrait fetches, enforces living-person redaction, rejects SVG, and sets media CSP', async () => {
    const baseConfig = makeSiteConfig();
    const siteConfig = {
      ...baseConfig,
      privacy: { ...baseConfig.privacy, stripLivingPortraits: false },
    };
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
      0x00, 0x01, 0x90, 0x00, 0x00, 0x01, 0x2c, 0x08, 0x02, 0x00, 0x00, 0x00,
    ]);
    await ports.mediaStore.put({
      key: 'media/deceased-canary.png',
      body: pngHeader.buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('a'.repeat(64)),
    });
    await ports.mediaStore.put({
      key: 'media/living-canary.png',
      body: pngHeader.buffer,
      contentType: 'image/png',
      sha256: asSha256Hex('b'.repeat(64)),
    });
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    await ports.mediaStore.put({
      key: 'media/unsafe-vector.svg',
      body: svgBytes.buffer,
      contentType: 'image/svg+xml',
      sha256: asSha256Hex('c'.repeat(64)),
    });

    const seedRes = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@archive.example', author_name: 'Archive Admin', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_deceased_canary',
          expected_parent_revision_id: null,
          summary: 'seed deceased canary person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_deceased_canary',
            slug: 'sidney-jones-1890',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            sex: 'F',
            is_living: false,
            lineage_group: 'Maternal',
            birth_edtf: '1890',
            death_edtf: '1965',
            birth_year: 1890,
            death_year: 1965,
            portrait_url: '/media/deceased-canary.png',
            alt_names: [],
            event_count: 0,
            media_count: 1,
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_living_canary',
          expected_parent_revision_id: null,
          summary: 'seed living canary person',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_living_canary',
            slug: 'alex-garcia-1992',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            sex: 'U',
            is_living: true,
            lineage_group: 'Maternal',
            birth_edtf: '1992',
            death_edtf: '',
            birth_year: 1992,
            death_year: null,
            portrait_url: '/media/living-canary.png',
            alt_names: [],
            event_count: 0,
            media_count: 0,
          },
        },
      ],
    });
    expect(seedRes.kind).toBe('committed');

    const secret = 'book-media-policy-secret-0123456789';
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: secret,
    });
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // 1. Compile a public book (includeLiving: false) to obtain a minted mediaToken
    const compileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          edition: 'public',
          includeLiving: false,
          allowLivingPortraits: false,
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(compileRes.status).toBe(200);
    const { preview } = (await compileRes.json()) as { preview: { interior_html: string } };
    const tokenMatch =
      /\/api\/plugins\/book-publishing\/media\/([^/"'\s]+)\/media\/deceased-canary\.png/.exec(
        preview.interior_html
      );
    expect(tokenMatch?.[1]).toBeDefined();
    const mediaToken = tokenMatch?.[1] ?? '';

    // Legitimate deceased portrait works with strict media CSP
    const deceasedRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${mediaToken}/media/deceased-canary.png`
      )
    );
    expect(deceasedRes.status).toBe(200);
    expect(deceasedRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");

    // 2. Swapping :storeKey to a living person's portrait is rejected with 403
    const swappedLivingRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${mediaToken}/media/living-canary.png`
      )
    );
    expect(swappedLivingRes.status).toBe(403);

    // 3. Even a validly signed token for the living portrait with includeLiving: false fails closed with 404
    const mediaKey = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(`${secret}:book-media`),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signPayload = async (payload: Record<string, unknown>): Promise<string> => {
      const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const sigBuf = await crypto.subtle.sign('HMAC', mediaKey, new TextEncoder().encode(b64));
      return `${b64}.${Buffer.from(sigBuf).toString('base64url')}`;
    };
    const exp = Date.parse(ports.clock.nowIso()) + 60_000;

    const livingPublicTok = await signPayload({
      p: 'book-media',
      exp,
      key: 'media/living-canary.png',
      includeLiving: false,
    });
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${livingPublicTok}/media/living-canary.png`
          )
        )
      ).status
    ).toBe(404);

    // 4. Private edition token (includeLiving: true) on a private archive with stripLivingPortraits: false
    // serves its own scoped key (200) while still rejecting swapped keys (403)
    const livingPrivateTok = await signPayload({
      p: 'book-media',
      exp,
      key: 'media/living-canary.png',
      includeLiving: true,
    });
    const allowedLivingRes = await server.fetch(
      new Request(
        `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${livingPrivateTok}/media/living-canary.png`
      )
    );
    expect(allowedLivingRes.status).toBe(200);
    expect(allowedLivingRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${livingPrivateTok}/media/deceased-canary.png`
          )
        )
      ).status
    ).toBe(403);

    // 5. Public archive mode always redacts living portraits even when token has includeLiving: true
    const publicServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    expect(
      (
        await publicServer.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${livingPrivateTok}/media/living-canary.png`
          )
        )
      ).status
    ).toBe(404);

    // 6. SVG blobs are rejected with 404 even with a validly signed scoped token
    const svgTok = await signPayload({
      p: 'book-media',
      exp,
      key: 'media/unsafe-vector.svg',
    });
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${BOOK_PUBLISHING_MEDIA_ROUTE}/${svgTok}/media/unsafe-vector.svg`
          )
        )
      ).status
    ).toBe(404);

    // 7. Private compile with includeLiving: true and allowLivingPortraits: false never mints a living-portrait token
    const privateNoPortraitsRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          edition: 'private',
          includeLiving: true,
          allowLivingPortraits: false,
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(privateNoPortraitsRes.status).toBe(200);
    const { preview: privateNoPortraitsPreview } = (await privateNoPortraitsRes.json()) as {
      preview: { interior_html: string };
    };
    expect(privateNoPortraitsPreview.interior_html).not.toContain('living-canary.png');
    const privateDeceasedMatch =
      /\/api\/plugins\/book-publishing\/media\/([^/"'\s]+)\/media\/deceased-canary\.png/.exec(
        privateNoPortraitsPreview.interior_html
      );
    expect(privateDeceasedMatch?.[1]).toBeDefined();
    const privateDeceasedPayloadB64 = (privateDeceasedMatch?.[1] ?? '').split('.')[0] ?? '';
    const privateDeceasedClaims = JSON.parse(
      Buffer.from(privateDeceasedPayloadB64, 'base64url').toString('utf8')
    ) as { key?: string; includeLiving?: boolean };
    expect(privateDeceasedClaims.key).toBe('media/deceased-canary.png');
    expect(privateDeceasedClaims.includeLiving).toBeUndefined();
  });

  it('caches compiled book PDFs by content hash, serves fresh download URLs across expiry, and invalidates when archive content changes', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    let interiorRenderCalls = 0;
    let coverRenderCalls = 0;
    const baseRenderer = createDeterministicPdfRenderer();
    const countingRenderer = {
      adapterKind: baseRenderer.adapterKind,
      renderInterior: async (...args: Parameters<typeof baseRenderer.renderInterior>) => {
        interiorRenderCalls += 1;
        return baseRenderer.renderInterior(...args);
      },
      renderCover: async (...args: Parameters<typeof baseRenderer.renderCover>) => {
        coverRenderCalls += 1;
        return baseRenderer.renderCover(...args);
      },
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: countingRenderer,
      artifactSigningSecret: 'book-cache-test-secret-0123456789ab',
      artifactTokenTtlSeconds: 60,
    });
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // 1. Initial GET /status has no cached_render and content_changed: true
    const st0 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as {
      current_content_hash: string;
      content_changed: boolean;
      cached_render: null | Record<string, unknown>;
    };
    expect(st0.current_content_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(st0.content_changed).toBe(true);
    expect(st0.cached_render).toBeNull();

    // 2. First compile renders once and persists cache manifest + PDFs
    const c1 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        })
      )
    ).json()) as {
      cached: boolean;
      content_hash: string;
      artifacts: { interior_pdf_url: string; cover_pdf_url: string };
    };
    expect(c1.cached).toBe(false);
    expect(c1.content_hash).toBe(st0.current_content_hash);
    expect(interiorRenderCalls).toBe(1);
    expect(coverRenderCalls).toBe(1);

    // 3. Second GET /status reports content_changed: false + up_to_date cached_render with working download URL
    const st1 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as {
      content_changed: boolean;
      cached_render: {
        content_hash: string;
        up_to_date: boolean;
        artifacts: { interior_pdf_url: string; cover_pdf_url: string };
      } | null;
    };
    expect(st1.content_changed).toBe(false);
    expect(st1.cached_render?.up_to_date).toBe(true);
    expect(st1.cached_render?.content_hash).toBe(c1.content_hash);
    const cachedPdfRes = await server.fetch(
      new Request(
        new URL(st1.cached_render!.artifacts.interior_pdf_url, 'https://archive.example').toString()
      )
    );
    expect(cachedPdfRes.status).toBe(200);
    expect(cachedPdfRes.headers.get('content-type')).toBe('application/pdf');

    // 4. Second compile with same archive + spec is an instant cache hit (0 extra renders) and supports includeInlineBase64
    const c2 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ includeInlineBase64: true }),
        })
      )
    ).json()) as {
      cached: boolean;
      content_hash: string;
      artifacts: { interior_pdf_base64?: string; cover_pdf_base64?: string };
    };
    expect(c2.cached).toBe(true);
    expect(c2.content_hash).toBe(c1.content_hash);
    expect(interiorRenderCalls).toBe(1);
    expect(coverRenderCalls).toBe(1);
    expect(c2.artifacts.interior_pdf_base64).toBeTruthy();
    expect(c2.artifacts.cover_pdf_base64).toBeTruthy();

    // 5. Advancing clock past download token TTL (60s) expires old URL (401) without deleting cached R2 PDFs
    const oldUrl = new URL(c1.artifacts.interior_pdf_url, 'https://archive.example').toString();
    (ports.clock as FixedClock).advanceMs(120 * 1000);
    expect((await server.fetch(new Request(oldUrl))).status).toBe(401);
    const stAfterExpiry = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as {
      content_changed: boolean;
      cached_render: { artifacts: { interior_pdf_url: string } } | null;
    };
    expect(stAfterExpiry.content_changed).toBe(false);
    const freshPdfRes = await server.fetch(
      new Request(
        new URL(stAfterExpiry.cached_render!.artifacts.interior_pdf_url, 'https://archive.example').toString()
      )
    );
    expect(freshPdfRes.status).toBe(200);

    // 6. Mutating archive content changes the content hash, flips content_changed: true, and triggers a fresh render
    const commitRes = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'steward@archive.example', author_name: 'Steward', author_type: 'human' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'per_cache_new_ancestor',
          expected_parent_revision_id: null,
          summary: 'add ancestor to invalidate book cache',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'per_cache_new_ancestor',
            slug: 'new-ancestor',
            full_name: 'Pieter Maple',
            given_name: 'Pieter',
            surname: 'Maple',
            alt_names: [],
            sex: 'M',
            living: false,
            is_living: false,
            birth_edtf: '1820',
            death_edtf: '1895',
            has_primary_source: true,
          },
        },
      ],
    });
    expect(commitRes.kind).toBe('committed');

    const st2 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as {
      current_content_hash: string;
      content_changed: boolean;
      cached_render: { content_hash: string; up_to_date: boolean } | null;
    };
    expect(st2.content_changed).toBe(true);
    expect(st2.cached_render?.up_to_date).toBe(false);
    expect(st2.current_content_hash).not.toBe(c1.content_hash);

    const c3 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        })
      )
    ).json()) as { cached: boolean; content_hash: string };
    expect(c3.cached).toBe(false);
    expect(c3.content_hash).toBe(st2.current_content_hash);
    expect(interiorRenderCalls).toBe(2);
    expect(coverRenderCalls).toBe(2);

    // 7. Corrupted manifest JSON, invalid manifest version, or missing cached PDF gracefully falls back to cache miss
    await ports.mediaStore.put({
      key: 'plugins/book-publishing/cache/latest.json',
      body: new TextEncoder().encode('{broken-json').buffer,
      contentType: 'application/json',
      sha256: '1'.repeat(64) as never,
    });
    const stCorrupt = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as { cached_render: unknown; content_changed: boolean };
    expect(stCorrupt.cached_render).toBeNull();
    expect(stCorrupt.content_changed).toBe(true);

    await ports.mediaStore.put({
      key: 'plugins/book-publishing/cache/latest.json',
      body: new TextEncoder().encode(JSON.stringify({ version: 2 })).buffer,
      contentType: 'application/json',
      sha256: '2'.repeat(64) as never,
    });
    const stBadVer = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as { cached_render: unknown };
    expect(stBadVer.cached_render).toBeNull();

    // Missing underlying PDF object invalidates cache cleanly
    await ports.mediaStore.delete?.(
      `plugins/book-publishing/cache_${c3.content_hash.slice(0, 24)}_interior.pdf`
    );
    const c4 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({}),
        })
      )
    ).json()) as { cached: boolean };
    expect(c4.cached).toBe(false);
    expect(interiorRenderCalls).toBe(3);

    // Private edition with includeLiving: true also caches cleanly
    const cPriv1 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            edition: 'private',
            includeLiving: true,
            title: 'Family Book',
            subtitle: 'Private Vol',
            dedication: 'To all',
            branchId: 'alder',
          }),
        })
      )
    ).json()) as { cached: boolean };
    expect(cPriv1.cached).toBe(false);
    const cPriv2 = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            edition: 'private',
            includeLiving: true,
            title: 'Family Book',
            subtitle: 'Private Vol',
            dedication: 'To all',
            branchId: 'alder',
          }),
        })
      )
    ).json()) as { cached: boolean };
    expect(cPriv2.cached).toBe(true);
  });

  it('serves member multi-format Portrait PDF, Landscape PDF, and Kindle EPUB 3.0 compile, caching, download headers, and privacy isolation', async () => {
    const siteConfig = makeSiteConfig();
    const portsNoPdf = createInMemoryServerPorts(siteConfig);
    const adminCookieNoPdf = await seedAdminAndPerson(portsNoPdf);

    // 1. Without a PDF renderer configured, EPUB still compiles and downloads while PDF compile returns 400
    const epubOnlyPlugin = createBookPublishingServerPlugin({
      artifactSigningSecret: 'member-epub-only-secret-0123456789abcd',
    });
    const epubOnlyServer = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...portsNoPdf, plugins: [epubOnlyPlugin] },
    });
    const noPdfHeaders = {
      cookie: adminCookieNoPdf,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Route subpath 404 guards, invalid JSON 400, schema 422
    expect(
      (
        await epubOnlyServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}/extra`, {
            headers: { cookie: adminCookieNoPdf },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await epubOnlyServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}/extra`, {
            method: 'POST',
            headers: noPdfHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await epubOnlyServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
            method: 'POST',
            headers: noPdfHeaders,
            body: '{bad-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await epubOnlyServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
            method: 'POST',
            headers: noPdfHeaders,
            body: JSON.stringify({ format: 'invalid-format' }),
          })
        )
      ).status
    ).toBe(422);

    // Requesting Portrait PDF without renderer returns 400 PDF_RENDERER_UNCONFIGURED
    const pdfUnconfiguredRes = await epubOnlyServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: noPdfHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(pdfUnconfiguredRes.status).toBe(400);

    // Compiling EPUB succeeds without PDF renderer
    const epubCompile1 = (await (
      await epubOnlyServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: noPdfHeaders,
          body: JSON.stringify({ format: 'epub' }),
        })
      )
    ).json()) as {
      cached: boolean;
      format: string;
      content_hash: string;
      renderer: string;
      artifacts: { epub_url: string; epub_bytes: number };
    };
    expect(epubCompile1.cached).toBe(false);
    expect(epubCompile1.format).toBe('epub');
    expect(epubCompile1.renderer).toBe('kinloom-epub3-ir-v2');
    expect(epubCompile1.artifacts.epub_bytes).toBeGreaterThan(500);

    // Downloading the EPUB artifact returns application/epub+zip with attachment disposition and strict framing denial
    const epubDownloadRes = await epubOnlyServer.fetch(
      new Request(new URL(epubCompile1.artifacts.epub_url, 'https://archive.example').toString())
    );
    expect(epubDownloadRes.status).toBe(200);
    expect(epubDownloadRes.headers.get('content-type')).toBe('application/epub+zip');
    expect(epubDownloadRes.headers.get('content-disposition')).toMatch(/^attachment; filename=".*\.epub"$/);
    expect(epubDownloadRes.headers.get('cache-control')).toBe('private, no-store');
    expect(epubDownloadRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(epubDownloadRes.headers.get('x-frame-options')).toBe('DENY');
    expect(epubDownloadRes.headers.get('content-security-policy')).toBe(DEFAULT_CONTENT_SECURITY_POLICY);

    // Second EPUB compile hits cache
    const epubCompile2 = (await (
      await epubOnlyServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: noPdfHeaders,
          body: JSON.stringify({ format: 'epub' }),
        })
      )
    ).json()) as { cached: boolean; format: string; content_hash: string };
    expect(epubCompile2.cached).toBe(true);
    expect(epubCompile2.format).toBe('epub');
    expect(epubCompile2.content_hash).toBe(epubCompile1.content_hash);

    // Branch-scoped EPUB compile runs cleanly without overwriting whole-archive format cache
    const epubBranchRes = (await (
      await epubOnlyServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: noPdfHeaders,
          body: JSON.stringify({ format: 'epub', branchId: 'alder', title: 'Alder EPUB' }),
        })
      )
    ).json()) as { cached: boolean; format: string; spec: { branchId: string; title: string } };
    expect(epubBranchRes.cached).toBe(false);
    expect(epubBranchRes.spec.branchId).toBe('alder');
    expect(epubBranchRes.spec.title).toBe('Alder EPUB');

    // Member status without PDF renderer still surfaces epub_available: true and cached_renders_by_format.epub
    const statusNoPdf = (await (
      await epubOnlyServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
          headers: { cookie: adminCookieNoPdf },
        })
      )
    ).json()) as {
      pdf_available: boolean;
      epub_available: boolean;
      cached_render: unknown;
      cached_renders_by_format: Record<
        string,
        { up_to_date: boolean; format: string; artifacts: { epub_url: string } }
      >;
    };
    expect(statusNoPdf.pdf_available).toBe(false);
    expect(statusNoPdf.epub_available).toBe(true);
    expect(statusNoPdf.cached_render).toBeNull();
    expect(statusNoPdf.cached_renders_by_format['epub']?.up_to_date).toBe(true);
    expect(statusNoPdf.cached_renders_by_format['epub']?.artifacts.epub_url).toContain(
      BOOK_PUBLISHING_ARTIFACTS_ROUTE
    );

    // Deleting cached EPUB object invalidates manifest lookup cleanly
    await portsNoPdf.mediaStore.delete?.(
      `plugins/book-publishing/cache_${epubCompile1.content_hash.slice(0, 24)}_epub.epub`
    );
    const epubCompile3 = (await (
      await epubOnlyServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: noPdfHeaders,
          body: JSON.stringify({ format: 'epub' }),
        })
      )
    ).json()) as { cached: boolean };
    expect(epubCompile3.cached).toBe(false);

    // 2. With PDF renderer enabled, member can compile Portrait PDF, Landscape PDF, default trim, trade-6x9, and branch PDFs
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);
    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: 'member-multi-format-secret-0123456789',
    });
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });
    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    const portraitRes = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ format: 'portrait-pdf' }),
        })
      )
    ).json()) as { cached: boolean; spec: { trimPreset: string } };
    expect(portraitRes.cached).toBe(false);
    expect(portraitRes.spec.trimPreset).toBe('quarto-8.5x11');

    const landscapeRes = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ format: 'landscape-pdf' }),
        })
      )
    ).json()) as { cached: boolean; spec: { trimPreset: string } };
    expect(landscapeRes.cached).toBe(false);
    expect(landscapeRes.spec.trimPreset).toBe('us-letter-landscape');

    // Empty body uses defaultTrimPreset ('us-letter-landscape') and hits cache from landscapeRes
    const emptyBodyRes = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: '',
        })
      )
    ).json()) as { cached: boolean; spec: { trimPreset: string } };
    expect(emptyBodyRes.cached).toBe(true);
    expect(emptyBodyRes.spec.trimPreset).toBe('us-letter-landscape');

    // Explicit trimPreset 'trade-6x9' with branchId compiles without overwriting whole-archive cache
    const tradeBranchRes = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ trimPreset: 'trade-6x9', branchId: 'alder', title: 'Trade Vol' }),
        })
      )
    ).json()) as { cached: boolean; spec: { trimPreset: string; branchId: string } };
    expect(tradeBranchRes.cached).toBe(false);
    expect(tradeBranchRes.spec.trimPreset).toBe('trade-6x9');
    expect(tradeBranchRes.spec.branchId).toBe('alder');

    // Compile EPUB as well so all 3 formats appear in member status
    const epubMemberRes = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ format: 'epub' }),
        })
      )
    ).json()) as { cached: boolean; format: string };
    expect(epubMemberRes.cached).toBe(false);
    expect(epubMemberRes.format).toBe('epub');

    // Member status surfaces all 3 cached formats with up_to_date: true
    const fullStatus = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as {
      pdf_available: boolean;
      epub_available: boolean;
      content_changed: boolean;
      cached_render: { up_to_date: boolean } | null;
      cached_renders_by_format: Record<string, { up_to_date: boolean; format: string }>;
    };
    expect(fullStatus.pdf_available).toBe(true);
    expect(fullStatus.epub_available).toBe(true);
    expect(fullStatus.cached_render).not.toBeNull();
    expect(fullStatus.cached_renders_by_format['portrait-pdf']?.up_to_date).toBe(true);
    expect(fullStatus.cached_renders_by_format['landscape-pdf']?.up_to_date).toBe(true);
    expect(fullStatus.cached_renders_by_format['epub']?.up_to_date).toBe(true);

    // Admin private render with includeLiving: true must NEVER leak into member cached_render
    const privCompileRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ edition: 'private', includeLiving: true }),
      })
    );
    expect(privCompileRes.status).toBe(200);
    const statusAfterPrivate = (await (
      await server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
          headers: { cookie: adminCookie },
        })
      )
    ).json()) as { cached_render: unknown; content_changed: boolean };
    expect(statusAfterPrivate.cached_render).toBeNull();
    expect(statusAfterPrivate.content_changed).toBe(true);
  });

  it('resolves Cloudflare Browser binding, Browser Rendering API token, unconfigured 503 errors, and invalid settings fallbacks', async () => {
    const siteConfig = makeSiteConfig();

    // 1. Unconfigured PDF renderer returns 503 on admin compile with setup guidance
    const portsUnconf = createInMemoryServerPorts(siteConfig);
    const cookieUnconf = await seedAdminAndPerson(portsUnconf);
    const unconfPlugin = createBookPublishingServerPlugin();
    const unconfServer = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...portsUnconf, plugins: [unconfPlugin] },
    });
    const unconfCompile = await unconfServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: cookieUnconf,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: '{}',
      })
    );
    expect(unconfCompile.status).toBe(503);
    expect(await unconfCompile.text()).toContain('Cloudflare Browser Rendering is required');
    const unconfStatus = await unconfPlugin.getStatus?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
    });
    expect(unconfStatus?.detail).toContain('renderer=unconfigured');

    // 2. Legacy browserBinding without quickAction returns 503 mentioning compatibility_date
    const portsLegacyBinding = createInMemoryServerPorts(siteConfig);
    const cookieLegacy = await seedAdminAndPerson(portsLegacyBinding);
    const legacyBindingPlugin = createBookPublishingServerPlugin({
      browserBinding: {} as CloudflareBrowserBinding,
    });
    const legacyServer = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...portsLegacyBinding, plugins: [legacyBindingPlugin] },
    });
    const legacyCompile = await legacyServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: {
          cookie: cookieLegacy,
          origin: 'https://archive.example',
          'content-type': 'application/json',
        },
        body: '{}',
      })
    );
    expect(legacyCompile.status).toBe(503);
    expect(await legacyCompile.text()).toContain('compatibility_date');

    // 3. Native quickAction browserBinding resolves cloudflare-browser-binding in status & readonly settings
    const quickActionBinding: CloudflareBrowserBinding = {
      quickAction: async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 }),
    };
    const bindingPlugin = createBookPublishingServerPlugin({
      browserBinding: quickActionBinding,
    });
    const bindingStatus = await bindingPlugin.getStatus?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
    });
    expect(bindingStatus?.detail).toContain('renderer=cloudflare-browser-binding');
    const bindingReadonly = await bindingPlugin.getReadonlySettings?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
      values: {},
      configuredSecrets: {},
    });
    expect(bindingReadonly?.['pdf_renderer']).toBe('cloudflare-browser-binding');
    expect(String(bindingReadonly?.['configured_credentials'])).toContain('env.BROWSER');

    // 4. Cloudflare Account ID + API token resolves cloudflare-browser-rendering in status & readonly settings,
    // and invalid stored enum values safely fall back to defaults
    const apiTokenPlugin = createBookPublishingServerPlugin({
      defaultCloudflareAccountId: 'acct-demo-1234',
      fetchImpl: async () => new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46]), { status: 200 }),
    });
    await portsUnconf.pluginSettingsStore?.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: { cloudflare_account_id: 'acct-demo-1234' },
      secretMutations: [
        { key: 'cloudflare_browser_api_token', action: 'set', value: 'cf-browser-token-demo' },
      ],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });
    const apiTokenStatus = await apiTokenPlugin.getStatus?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
    });
    expect(apiTokenStatus?.detail).toContain('renderer=cloudflare-browser-rendering');
    const apiTokenReadonly = await apiTokenPlugin.getReadonlySettings?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
      values: {
        publisher_provider: 'bogus-provider',
        environment: 'bogus-env',
        default_trim_preset: 'bogus-trim',
        default_binding: 'bogus-binding',
        default_paper_stock: 'bogus-stock',
        default_shipping_level: 'bogus-shipping',
        contact_email: 123 as unknown as string,
        cloudflare_account_id: 'acct-demo-1234',
      },
      configuredSecrets: {
        cloudflare_browser_api_token: true,
        lulu_client_id: true,
        lulu_client_secret: true,
      },
    });
    expect(apiTokenReadonly?.['pdf_renderer']).toBe('cloudflare-browser-rendering');
    expect(apiTokenReadonly?.['active_publisher']).toBe('mock');

    const unconfReadonly = await unconfPlugin.getReadonlySettings?.({
      ports: portsUnconf,
      siteConfig,
      mode: 'private',
      values: {},
      configuredSecrets: {},
    });
    expect(unconfReadonly?.['pdf_renderer']).toBe('unconfigured');
  });

  it('handles Lulu credential validation, Lulu webhook verification across canceled/rejected/missing-status updates, and contactEmail fallback', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    // 1. Lulu provider with missing lulu_client_secret fails with 422 BOOK_PUBLISHER_CREDENTIALS_MISSING
    await ports.pluginSettingsStore?.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: { publisher_provider: 'lulu', environment: 'sandbox' },
      secretMutations: [{ key: 'lulu_client_id', action: 'set', value: 'lulu-cid-demo' }],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      artifactSigningSecret: 'lulu-webhook-branch-secret-0123456789',
    });
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });
    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    const missingSecretEst = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          interiorPageCount: 32,
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
        }),
      })
    );
    expect(missingSecretEst.status).toBe(422);

    // 2. Configure complete Lulu credentials + webhook secret and verify signed webhooks for CANCELED, REJECTED, and omitted status/line_items
    const webhookSecret = 'lulu-webhook-hmac-secret-demo-12345';
    await ports.pluginSettingsStore?.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: { publisher_provider: 'lulu', environment: 'sandbox' },
      secretMutations: [
        { key: 'lulu_client_id', action: 'set', value: 'lulu-cid-demo' },
        { key: 'lulu_client_secret', action: 'set', value: 'lulu-csec-demo-secret' },
        { key: 'lulu_webhook_secret', action: 'set', value: webhookSecret },
      ],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });

    const sendSignedWebhook = async (payload: Record<string, unknown>) => {
      const bodyStr = JSON.stringify(payload);
      const sig = await signLuluWebhookHmacHex(webhookSecret, new TextEncoder().encode(bodyStr));
      return server.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_WEBHOOK_LULU_ROUTE}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'lulu-hmac-sha256': sig,
          },
          body: bodyStr,
        })
      );
    };

    // Initial webhook creates job with tracking url and statusDetail
    const wh1 = await sendSignedWebhook({
      data: {
        id: 'job-lulu-wh-1',
        status: { name: 'SHIPPED', message: 'Dispatched' },
        line_items: [{ tracking_urls: ['https://carrier.example/track/1'] }],
      },
    });
    expect(wh1.status).toBe(200);

    // Follow-up webhook with CANCELED string status and empty line_items preserves trackingUrls and statusDetail
    const wh2 = await sendSignedWebhook({
      data: {
        id: 'job-lulu-wh-1',
        status: 'CANCELED',
        line_items: [{}],
      },
    });
    expect(wh2.status).toBe(200);
    const wh2Json = (await wh2.json()) as { status: string };
    expect(wh2Json.status).toBe('canceled');

    // Webhook with REJECTED status and omitted line_items
    const wh3 = await sendSignedWebhook({
      data: {
        id: 'job-lulu-wh-1',
        status: 'REJECTED',
      },
    });
    expect(wh3.status).toBe(200);
    const wh3Json = (await wh3.json()) as { status: string };
    expect(wh3Json.status).toBe('rejected');

    // Webhook with omitted status defaults to created
    const wh4 = await sendSignedWebhook({
      data: {
        id: 'job-lulu-wh-2',
      },
    });
    expect(wh4.status).toBe(200);
    const wh4Json = (await wh4.json()) as { status: string };
    expect(wh4Json.status).toBe('created');

    // 3. Mock provider POST /jobs without contactEmail and blank configured contact_email returns 422 CONTACT_EMAIL_REQUIRED
    await ports.pluginSettingsStore?.savePluginSettings({
      pluginId: BOOK_PUBLISHING_PLUGIN_ID,
      values: { publisher_provider: 'mock', environment: 'sandbox', contact_email: '' },
      secretMutations: [],
      updatedBy: 'admin@archive.example',
      updatedAt: '2026-12-07T00:00:00.000Z',
    });
    const jobRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
        }),
      })
    );
    expect(jobRes.status).toBe(422);
    expect(await jobRes.text()).toContain('CONTACT_EMAIL_REQUIRED');

    // 4. GET /jobs-extra (prefix match without trailing slash) returns 404
    const jobsPrefixGet = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}-extra`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(jobsPrefixGet.status).toBe(404);

    // 5. Inline data: portrait URL is preserved without rewriting, and missing portrait path leaves person unchanged
    const inlinePng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-07T01:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-data-uri',
          slug: 'sidney-data',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add person with data URI portrait',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-data-uri',
            slug: 'sidney-data',
            full_name: 'Sidney Jones',
            given_name: 'Sidney',
            surname: 'Jones',
            alt_names: [],
            sex: 'F',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1855',
            death_edtf: '1920',
            portrait_url: inlinePng,
          }),
        },
        {
          entity_type: 'person',
          entity_id: 'p-missing-media',
          slug: 'alex-missing',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add person with missing portrait media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-missing-media',
            slug: 'alex-missing',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'M',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1860',
            death_edtf: '1925',
            portrait_url: 'media/does-not-exist.png',
          }),
        },
      ],
    });
    const epubWithDataUri = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'epub' }),
      })
    );
    expect(epubWithDataUri.status).toBe(200);
  });

  it('strips external and unresolved image URLs across /compile, /member/compile, /jobs, and absent mediaStore', async () => {
    const ORIGIN = 'https://archive.example';
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    // Store one legitimate archive image in mediaStore
    const validPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00,
      0x00, 0x02, 0x58, 0x00, 0x00, 0x03, 0x20, 0x08, 0x02, 0x00, 0x00, 0x00,
    ]);
    await ports.mediaStore.put({
      key: 'media/verified-portrait.png',
      body: validPng.buffer,
      contentType: 'image/png',
      sha256: 'd'.repeat(64) as never,
    });

    const inlinePng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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
      artifactSigningSecret: 'book-ssrf-test-secret-0123456789abcd',
    });
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: { ...ports, plugins: [plugin] },
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    // Seed deceased person with external portrait_url plus verified and external media records
    const seedRes = await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T10:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p_alder_deceased',
          slug: 'alder-deceased',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person with external portrait URL',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p_alder_deceased',
            slug: 'alder-deceased',
            full_name: 'Sidney Alder',
            given_name: 'Sidney',
            surname: 'Alder',
            alt_names: [],
            sex: 'F',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1852',
            death_edtf: '1924',
            portrait_url: 'https://canary.invalid/person-portrait-probe.png',
          }),
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm_verified_archive',
          expected_parent_revision_id: null,
          summary: 'Seed verified archive media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm_verified_archive',
            kind: 'family_photo',
            person_id: 'p_alder_deceased',
            file: '/media/verified-portrait.png',
            caption: 'Verified Archive Homestead',
            date_edtf: '1890',
            mime_type: 'image/png',
            has_primary_source: true,
          }),
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm_inline_data',
          expected_parent_revision_id: null,
          summary: 'Seed inline data URI media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm_inline_data',
            kind: 'family_photo',
            person_id: 'p_alder_deceased',
            file: inlinePng,
            caption: 'Inline Data URI Photo',
            date_edtf: '1891',
            mime_type: 'image/png',
            has_primary_source: true,
          }),
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm_ssrf_https_upper',
          expected_parent_revision_id: null,
          summary: 'Seed uppercase scheme and credentialed external media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm_ssrf_https_upper',
            kind: 'family_photo',
            person_id: 'p_alder_deceased',
            file: 'HTTP://archive.example@canary.invalid/cred-probe.png',
            caption: 'Credentialed Canary',
            date_edtf: '1892',
            mime_type: 'image/png',
            has_primary_source: true,
          }),
        },
        {
          action: 'create',
          entity_type: 'media',
          entity_id: 'm_inline_svg_data',
          expected_parent_revision_id: null,
          summary: 'Seed inline SVG data URI media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm_inline_svg_data',
            kind: 'family_photo',
            person_id: 'p_alder_deceased',
            file: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjwvc3ZnPg==',
            caption: 'Inline SVG Data URI',
            date_edtf: '1893',
            mime_type: 'image/svg+xml',
            has_primary_source: true,
          }),
        },
      ],
    });
    expect(seedRes.kind).toBe('committed');

    // Also create a media entity with an external inert URL via POST /api/entities/media
    const mediaRes = await server.fetch(
      new Request(`${ORIGIN}/api/entities/media`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          entity_id: 'm_ssrf_canary',
          summary: 'Add media',
          has_primary_source: true,
          data: {
            id: 'm_ssrf_canary',
            kind: 'portrait',
            person_id: 'p_alder_deceased',
            file: 'http://canary.invalid/book-ssrf-probe.png',
            caption: 'Canary Portrait',
          },
        }),
      })
    );
    expect(mediaRes.status).toBe(201);

    // 1. POST /api/plugins/book-publishing/compile
    const compileRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          edition: 'public',
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(compileRes.status).toBe(200);
    const compileJson = (await compileRes.json()) as {
      preview: { interior_html: string; cover_html: string };
    };
    expect(compileJson.preview.interior_html).not.toContain('canary.invalid');
    expect(compileJson.preview.cover_html).not.toContain('canary.invalid');
    expect(compileJson.preview.interior_html).not.toContain('data:image/svg+xml');
    expect(compileJson.preview.cover_html).not.toContain('data:image/svg+xml');
    expect(compileJson.preview.interior_html).toContain(`${ORIGIN}${BOOK_PUBLISHING_MEDIA_ROUTE}/`);
    expect(compileJson.preview.interior_html).toContain(inlinePng);

    // 2. POST /api/plugins/book-publishing/member/compile with format: 'portrait-pdf'
    const beforeMemberCount = capturedHtmlPayloads.length;
    const memberRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(memberRes.status).toBe(200);
    const memberPayloads = capturedHtmlPayloads.slice(beforeMemberCount);
    expect(memberPayloads.length).toBeGreaterThanOrEqual(2);
    for (const html of memberPayloads) {
      expect(html).not.toContain('canary.invalid');
      expect(html).not.toContain('src="http://canary.invalid/book-ssrf-probe.png"');
      expect(html).not.toContain('data:image/svg+xml');
    }

    // 3. POST /api/plugins/book-publishing/jobs
    const beforeJobsCount = capturedHtmlPayloads.length;
    const jobsRes = await server.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_JOBS_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
          contactEmail: 'steward@example.org',
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(jobsRes.status).toBe(201);
    const jobsPayloads = capturedHtmlPayloads.slice(beforeJobsCount);
    expect(jobsPayloads.length).toBeGreaterThanOrEqual(2);
    for (const html of jobsPayloads) {
      expect(html).not.toContain('canary.invalid');
    }

    // 4. When ports.mediaStore.get is unavailable, unresolved paths & external URLs are stripped while data:image/ survives
    const noStoreServer = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        mediaStore: {
          put: ports.mediaStore.put.bind(ports.mediaStore),
          head: ports.mediaStore.head.bind(ports.mediaStore),
          get: undefined as unknown as typeof ports.mediaStore.get,
        },
        plugins: [
          createBookPublishingServerPlugin({
            pdfRenderer: capturingRenderer,
            artifactSigningSecret: 'book-ssrf-nostore-secret-0123456789',
          }),
        ],
      },
    });
    const noStoreRes = await noStoreServer.fetch(
      new Request(`${ORIGIN}${BOOK_PUBLISHING_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          edition: 'public',
          acknowledgeReviewFlags: true,
        }),
      })
    );
    expect(noStoreRes.status).toBe(200);
    const noStoreJson = (await noStoreRes.json()) as {
      preview: { interior_html: string; cover_html: string };
    };
    expect(noStoreJson.preview.interior_html).not.toContain('canary.invalid');
    expect(noStoreJson.preview.interior_html).not.toContain('data:image/svg+xml');
    expect(noStoreJson.preview.interior_html).not.toContain('verified-portrait.png');
    expect(noStoreJson.preview.interior_html).toContain(inlinePng);
    expect(noStoreJson.preview.cover_html).not.toContain('canary.invalid');
    expect(noStoreJson.preview.cover_html).not.toContain('data:image/svg+xml');
  });

  it('maps PDF renderer failures (429 rate-limit, 504 timeout, 413 payload-too-large, 502 unexpected) and reports readiness counts', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    // Seed a living person + living media + deceased media to cover computeFastPublicReadinessCounts branches
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T12:05:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'per_living_readiness',
          slug: 'alex-living-readiness',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'per_living_readiness',
            slug: 'alex-living-readiness',
            full_name: 'Alex Garcia',
            given_name: 'Alex',
            surname: 'Garcia',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: '1990',
            portrait_url: null,
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'med_living_readiness',
          slug: 'med-living-readiness',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living media',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_living_readiness',
            kind: 'portrait',
            person_id: 'per_living_readiness',
            file: '/media/living.png',
            caption: 'Living portrait',
            mime_type: 'image/png',
            has_primary_source: true,
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'med_deceased_readiness',
          slug: 'med-deceased-readiness',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased media',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'med_deceased_readiness',
            kind: 'portrait',
            person_id: 'p-thomas',
            file: '/media/deceased.png',
            caption: 'Deceased portrait',
            mime_type: 'image/png',
            has_primary_source: true,
          }),
        },
      ],
    });

    let nextRenderError: unknown = new Error('429 Too Many Requests from renderer');
    const failingRenderer = {
      name: 'failing-test-renderer',
      adapterKind: 'deterministic-fallback' as const,
      async renderInterior(): Promise<Uint8Array> {
        throw nextRenderError;
      },
      async renderCover(): Promise<Uint8Array> {
        throw nextRenderError;
      },
    };
    const server = createKinloomServer({
      siteConfig,
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        plugins: [
          createBookPublishingServerPlugin({
            pdfRenderer: failingRenderer,
            artifactSigningSecret: 'book-error-map-secret-0123456789',
          }),
        ],
      },
    });
    const ORIGIN = 'https://archive.example';
    const authHeaders = {
      cookie: adminCookie,
      origin: ORIGIN,
      'content-type': 'application/json',
    };

    // 1. Member status endpoint exercises computeFastPublicReadinessCounts with living + deceased media
    const readyRes = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/book-publishing/member/status`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(readyRes.status).toBe(200);
    const readyJson = (await readyRes.json()) as {
      readiness: { excluded_living_people: number; excluded_living_media: number; included_media: number };
    };
    expect(readyJson.readiness.excluded_living_people).toBeGreaterThanOrEqual(1);
    expect(readyJson.readiness.excluded_living_media).toBeGreaterThanOrEqual(0);
    expect(readyJson.readiness.included_media).toBeGreaterThanOrEqual(1);

    // 2. wrapBookRenderError mappings across 429, 504, 413, and 502 via /member/compile
    const cases: Array<{ err: unknown; status: number; code: string }> = [
      { err: new Error('429 rate limit exceeded'), status: 429, code: 'PDF_RENDERER_BUSY' },
      { err: new Error('navigation timeout after 30s'), status: 504, code: 'PDF_RENDER_TIMEOUT' },
      { err: new Error('413 payload too large: out of memory'), status: 413, code: 'BOOK_TOO_LARGE' },
      { err: 'unexpected string error', status: 502, code: 'PDF_RENDER_FAILED' },
      { err: new Error(''), status: 502, code: 'PDF_RENDER_FAILED' },
    ];
    for (const tc of cases) {
      nextRenderError = tc.err;
      const res = await server.fetch(
        new Request(`${ORIGIN}${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ format: 'portrait-pdf' }),
        })
      );
      expect(res.status).toBe(tc.status);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe(tc.code);
    }
  });

  it('uses mediaStore.head() byte sizes to split media-heavy archives, keeps latest.json isolated from volume renders, and names failed volumes in 413/504 errors', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(basePorts);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: 'https://archive.example',
    };

    // Seed 6 additional deceased relatives with archival photo items whose R2 HEAD size is 12 MiB each (72 MiB > 46 MiB cap)
    const ops: AtomicMutationOp[] = [
      {
        entity_type: 'source',
        entity_id: 'src-heavy-album',
        slug: 'src-heavy-album',
        action: 'create',
        expected_parent_revision_id: null,
        summary: 'Seed source for heavy scans',
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: 'src-heavy-album',
          citation: 'Alder Family High-Resolution Glass Plate Negatives (1870–1915).',
          source_type: 'photograph',
          repository: 'Alder Archive',
        }),
      },
    ];

    for (let i = 1; i <= 6; i += 1) {
      const pid = `p-heavy-${i}`;
      const mid = `m-heavy-${i}`;
      const mediaKey = `media/heavy-plate-${i}.jpg`;
      await basePorts.mediaStore.put({
        key: mediaKey,
        body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
        contentType: 'image/jpeg',
        sha256: asSha256Hex(`${String(i).repeat(64)}`.slice(0, 64)),
      });
      ops.push(
        {
          entity_type: 'person',
          entity_id: pid,
          slug: `alder-heavy-${i}`,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed ${pid}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: pid,
            slug: `alder-heavy-${i}`,
            full_name: `Ancestor ${i} Alder`,
            given_name: `Ancestor ${i}`,
            surname: 'Alder',
            alt_names: [],
            sex: i % 2 === 0 ? 'F' : 'M',
            is_living: false,
            lineage_group: 'direct',
            branch: 'alder',
            birth_edtf: `${1840 + i * 6}`,
            death_edtf: `${1905 + i * 6}`,
            portrait_url: null,
          }),
        },
        {
          entity_type: 'media',
          entity_id: mid,
          slug: mid,
          action: 'create',
          expected_parent_revision_id: null,
          summary: `Seed ${mid}`,
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: mid,
            kind: 'family_photo',
            person_id: pid,
            source_id: 'src-heavy-album',
            file: `/${mediaKey}`,
            caption: `Glass plate ${i}`,
          }),
        }
      );
    }

    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T00:00:00.000Z',
      operations: ops,
    });

    // Wrap mediaStore.head so high-res archival plates report 12 MiB each without allocating 72 MiB in test memory
    const originalHead = basePorts.mediaStore.head.bind(basePorts.mediaStore);
    const wrappedMediaStore = {
      ...basePorts.mediaStore,
      async head(key: string) {
        if (key.startsWith('media/heavy-plate-')) {
          return { exists: true, sizeBytes: 12 * 1024 * 1024, contentType: 'image/jpeg' };
        }
        return originalHead(key);
      },
      get: basePorts.mediaStore.get.bind(basePorts.mediaStore),
      put: basePorts.mediaStore.put.bind(basePorts.mediaStore),
    };

    let failVol2With413 = false;
    const baseRenderer = createDeterministicPdfRenderer();
    const customRenderer = {
      adapterKind: 'cloudflare-browser-binding',
      async renderInterior(doc: Parameters<typeof baseRenderer.renderInterior>[0]) {
        if (failVol2With413) {
          throw new Error('HTTP 413 Payload Too Large: Worker exceeded memory limit');
        }
        return baseRenderer.renderInterior(doc);
      },
      async renderCover(
        doc: Parameters<typeof baseRenderer.renderCover>[0],
        dims?: Parameters<typeof baseRenderer.renderCover>[1]
      ) {
        return baseRenderer.renderCover(doc, dims);
      },
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: customRenderer,
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'fixed-signing-secret-heavy-media-test-32',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...basePorts, mediaStore: wrappedMediaStore, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // 1. GET /member/status splits into 2+ volumes via R2 HEAD byte budget despite having only 7 people (< 40 pages)
    const status1 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(status1.status).toBe(200);
    const status1Json = (await status1.json()) as {
      volume_plans_by_format: Record<
        string,
        Record<string, { is_multi_volume: boolean; total_volumes: number }>
      >;
    };
    const portraitPlan = status1Json.volume_plans_by_format['portrait-pdf']?.[''];
    expect(portraitPlan?.is_multi_volume).toBe(true);
    expect(portraitPlan?.total_volumes).toBeGreaterThanOrEqual(2);

    // 2. Compiling Volume 1 populates cached_renders_by_volume without polluting cached_render / cached_renders_by_format
    const vol1Res = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf', volumeNumber: 1 }),
      })
    );
    expect(vol1Res.status).toBe(200);

    const status2 = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    const status2Json = (await status2.json()) as {
      cached_render: unknown;
      cached_renders_by_format: Record<string, unknown>;
      cached_renders_by_volume: Record<string, unknown>;
    };
    expect(status2Json.cached_render).toBeNull();
    expect(status2Json.cached_renders_by_format['portrait-pdf']).toBeUndefined();
    expect(status2Json.cached_renders_by_volume['portrait-pdf::::vol-1']).toBeDefined();

    // 3. A 413 memory failure on Volume 2 names "Volume II of ..." rather than "This complete archive"
    failVol2With413 = true;
    const vol2FailRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf', volumeNumber: 2 }),
      })
    );
    expect(vol2FailRes.status).toBe(413);
    const vol2FailText = await vol2FailRes.text();
    expect(vol2FailText).toContain('Volume II of');
    expect(vol2FailText).not.toContain('This complete archive');
  });

  it('streams NDJSON progress/result/error events and classifies 429, 504, 413, and 502 PDF renderer failures', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: 'https://archive.example',
    };

    // 1. Streaming NDJSON success on member compile with explicit portrait/landscape trim presets
    const okPlugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'stream-signing-secret-32-chars-minimum!',
    });
    const okServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [okPlugin] },
      sessionSecret: SESSION_SECRET,
    });

    const streamRes = await okServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/x-ndjson' },
        body: JSON.stringify({ format: 'portrait-pdf', trimPreset: 'trade-6x9' }),
      })
    );
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toContain('application/x-ndjson');
    const ndjsonLines = (await streamRes.text())
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { type: string; data?: { format?: string; spec?: { trimPreset?: string } } }
      );
    const resultEvent = ndjsonLines.find((e) => e.type === 'result');
    expect(resultEvent?.data?.format).toBe('portrait-pdf');
    expect(resultEvent?.data?.spec?.trimPreset).toBe('trade-6x9');

    // Landscape explicit trim preset resolution
    const landRes = await okServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', trimPreset: 'small-9x7-landscape' }),
      })
    );
    expect(landRes.status).toBe(200);
    const landBody = (await landRes.json()) as { spec: { trimPreset: string } };
    expect(landBody.spec.trimPreset).toBe('small-9x7-landscape');

    // 2. Renderer error mapping across 429, 504 timeout, 413 OOM, and 502 generic errors (both JSON & NDJSON)
    const errorCases: readonly {
      readonly message: string;
      readonly throwRawString?: boolean;
      readonly expectedStatus: number;
      readonly expectedCode: string;
    }[] = [
      {
        message: 'HTTP 429 too many requests from browser pool',
        expectedStatus: 429,
        expectedCode: 'PDF_RENDERER_BUSY',
      },
      {
        message: 'Navigation timeout exceeded after 30000ms',
        expectedStatus: 504,
        expectedCode: 'PDF_RENDER_TIMEOUT',
      },
      {
        message: '413 payload too large: renderer out of memory',
        expectedStatus: 413,
        expectedCode: 'BOOK_TOO_LARGE',
      },
      { message: '', expectedStatus: 502, expectedCode: 'PDF_RENDER_FAILED' },
      {
        message: 'raw non-error timeout 504 string',
        throwRawString: true,
        expectedStatus: 504,
        expectedCode: 'PDF_RENDER_TIMEOUT',
      },
    ];

    for (const errCase of errorCases) {
      const failPorts = createInMemoryServerPorts(siteConfig);
      const failCookie = await seedAdminAndPerson(failPorts);
      const failPlugin = createBookPublishingServerPlugin({
        pdfRenderer: {
          adapterKind: 'deterministic-fallback',
          async renderInterior() {
            if (errCase.throwRawString) {
              throw errCase.message;
            }
            throw new Error(errCase.message);
          },
          async renderCover() {
            if (errCase.throwRawString) {
              throw errCase.message;
            }
            throw new Error(errCase.message);
          },
        },
        defaultProvider: 'mock',
        defaultEnvironment: 'sandbox',
        fetchImpl: globalThis.fetch,
      });
      const failServer = createKinloomServer({
        siteConfig,
        ports: { ...failPorts, plugins: [failPlugin] },
        sessionSecret: SESSION_SECRET,
      });

      const jsonFail = await failServer.fetch(
        new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
          method: 'POST',
          headers: {
            cookie: failCookie,
            'content-type': 'application/json',
            origin: 'https://archive.example',
          },
          body: JSON.stringify({ format: 'portrait-pdf' }),
        })
      );
      expect(jsonFail.status).toBe(errCase.expectedStatus);
      const jsonErrBody = (await jsonFail.json()) as { error?: { code?: string }; code?: string };
      expect(jsonErrBody.error?.code ?? jsonErrBody.code).toBe(errCase.expectedCode);

      if (errCase.expectedStatus === 429) {
        const streamFail = await failServer.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
            method: 'POST',
            headers: {
              cookie: failCookie,
              'content-type': 'application/json',
              origin: 'https://archive.example',
              accept: 'application/x-ndjson',
            },
            body: JSON.stringify({ format: 'portrait-pdf' }),
          })
        );
        expect(streamFail.status).toBe(200);
        const failEvents = (await streamFail.text())
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { type: string; status?: number; code?: string });
        const errEvt = failEvents.find((e) => e.type === 'error');
        expect(errEvt?.status).toBe(429);
        expect(errEvt?.code).toBe('PDF_RENDERER_BUSY');
      }
    }
  });

  it('uses fast bundleCache hits (parsedBundle, JSON string, ReadableStream, and fallback) and counts living media on status', async () => {
    const siteConfig = makeSiteConfig();
    const basePorts = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(basePorts);

    // Add a living person and 3 media items (one by person_id living, one by person_ids living, one deceased)
    await basePorts.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T01:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-living-status',
          slug: 'casey-living',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add living person for readiness count',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-living-status',
            slug: 'casey-living',
            full_name: 'Casey Living',
            given_name: 'Casey',
            surname: 'Living',
            alt_names: [],
            sex: 'U',
            is_living: true,
            lineage_group: 'direct',
            birth_edtf: '1995',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-liv-1',
          slug: 'm-liv-1',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Media linked by person_id to living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-liv-1',
            kind: 'portrait',
            file: '/media/liv1.jpg',
            caption: 'Living portrait',
            person_id: 'p-living-status',
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-liv-2',
          slug: 'm-liv-2',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Media linked by person_ids to living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-liv-2',
            kind: 'family_photo',
            file: '/media/liv2.jpg',
            caption: 'Group with living person',
            person_ids: ['p-thomas', 'p-living-status'],
          }),
        },
        {
          entity_type: 'media',
          entity_id: 'm-dec-1',
          slug: 'm-dec-1',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Historical media for deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'm-dec-1',
            kind: 'record_scan',
            file: '/media/dec1.jpg',
            caption: 'Historical census scan',
            person_id: 'p-thomas',
          }),
        },
      ],
    });

    const cachedBundle = {
      meta: {
        build_mode: 'private' as const,
        generated_at: '2026-12-08T01:00:00.000Z',
        counts: {
          people: 2,
          living_redacted: 1,
          places: 0,
          events: 0,
          residence_spans: 0,
          sources: 0,
          media: 3,
          narratives: 0,
        },
      },
      people: [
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
          birth_edtf: '1840',
          death_edtf: '1912',
          portrait_url: null,
          extensions: {},
          has_primary_source: true,
        },
        {
          id: 'p-living-status',
          slug: 'casey-living',
          full_name: 'Casey Living',
          given_name: 'Casey',
          surname: 'Living',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'direct',
          birth_edtf: '1995',
          death_edtf: '',
          portrait_url: null,
          extensions: {},
          has_primary_source: false,
        },
      ],
      places: [],
      place_ancestors: {},
      residence_spans: [],
      events: [],
      sources: [],
      media: [
        {
          id: 'm-liv-1',
          kind: 'portrait',
          file: '/media/liv1.jpg',
          caption: 'Living',
          person_id: 'p-living-status',
        },
        {
          id: 'm-liv-2',
          kind: 'family_photo',
          file: '/media/liv2.jpg',
          caption: 'Group',
          person_ids: ['p-living-status'],
        },
        {
          id: 'm-dec-1',
          kind: 'record_scan',
          file: '/media/dec1.jpg',
          caption: 'Historical',
          person_id: 'p-thomas',
        },
      ],
      kinship: [],
      narratives: [],
    };
    const headRev = await basePorts.repository.getHeadRevisionId();
    const serialized = JSON.stringify(cachedBundle);

    const cacheVariants = [
      async () => ({
        status: 'hit' as const,
        object: {
          etag: `"r${headRev}"`,
          revision_id: headRev,
          byteLength: serialized.length,
          generated_at: basePorts.clock.nowIso(),
          body: serialized,
          parsedBundle: cachedBundle,
        },
      }),
      async () => ({
        status: 'hit' as const,
        object: {
          etag: `"r${headRev}"`,
          revision_id: headRev,
          byteLength: serialized.length,
          generated_at: basePorts.clock.nowIso(),
          body: serialized,
        },
      }),
      async () => ({
        status: 'hit' as const,
        object: {
          etag: `"r${headRev}"`,
          revision_id: headRev,
          byteLength: serialized.length,
          generated_at: basePorts.clock.nowIso(),
          body: new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode(serialized));
              c.close();
            },
          }),
        },
      }),
      async () => {
        throw new Error('simulated cache outage');
      },
    ];

    for (const [idx, getCached] of cacheVariants.entries()) {
      const plugin = createBookPublishingServerPlugin({
        pdfRenderer: createDeterministicPdfRenderer(),
        defaultProvider: 'mock',
        defaultEnvironment: 'sandbox',
        artifactSigningSecret: 'status-cache-secret-32-chars-minimum!!',
      });
      const srv = createKinloomServer({
        siteConfig,
        ports: {
          ...basePorts,
          bundleCache: {
            getCached,
            setCached: async () => undefined,
            invalidate: async () => undefined,
          } as unknown as typeof basePorts.bundleCache,
          plugins: [plugin],
        },
        sessionSecret: SESSION_SECRET,
      });
      const statusUrl =
        idx === 0
          ? `https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}?lite=1`
          : `https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`;
      const res = await srv.fetch(
        new Request(statusUrl, {
          headers: { cookie: adminCookie },
        })
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        readiness: {
          included_people: number;
          excluded_living_people: number;
          included_media: number;
          excluded_living_media: number;
        };
      };
      expect(body.readiness.included_people).toBe(1);
      expect(body.readiness.excluded_living_people).toBe(1);
      expect(body.readiness.included_media).toBe(1);
      expect(body.readiness.excluded_living_media).toBe(idx < 3 ? 2 : 0);
    }
  });

  it('validates multi-volume member compile bounds, caches volume renders, and reports cached_renders_by_volume on member/status', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);

    // Seed 80 synthetic people with narratives so landscape-pdf plans >= 2 volumes
    const ops: AtomicMutationOp[] = [];
    for (let i = 1; i <= 80; i += 1) {
      const pid = `p-mv-${i}`;
      ops.push({
        entity_type: 'person',
        entity_id: pid,
        slug: `mv-person-${i}`,
        action: 'create',
        expected_parent_revision_id: null,
        summary: `Seed synthetic person ${i}`,
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: pid,
          slug: `mv-person-${i}`,
          full_name: `Sidney Jones ${i}`,
          given_name: `Sidney ${i}`,
          surname: 'Jones',
          alt_names: [],
          sex: i % 2 === 0 ? 'F' : 'M',
          is_living: false,
          lineage_group: 'direct',
          branch: 'alder',
          birth_edtf: `${1750 + i * 2}`,
          death_edtf: `${1815 + i * 2}`,
          portrait_url: null,
        }),
      });
      ops.push({
        entity_type: 'narrative',
        entity_id: `nar-mv-${i}`,
        slug: `nar-mv-${i}`,
        action: 'create',
        expected_parent_revision_id: null,
        summary: `Seed biography ${i}`,
        has_primary_source: true,
        before_json: null,
        after_json: toEntityPayload({
          id: `nar-mv-${i}`,
          slug: `nar-mv-${i}`,
          kind: 'biography',
          subject_person_id: pid,
          title: `Biography of Sidney Jones ${i}`,
          summary: `Biography ${i}`,
          body_md: `Documented Riverbend Township biography for Sidney Jones ${i}. `.repeat(155),
          person_ids: [pid],
          place_ids: [],
          event_ids: [],
          source_ids: [],
        }),
      });
    }
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-12-08T02:00:00.000Z',
      operations: ops,
    });

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: {
        adapterKind: 'deterministic-fallback',
        async renderInterior() {
          return new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
        },
        async renderCover() {
          return new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
        },
      },
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
      artifactSigningSecret: 'multivolume-cache-secret-32-chars-min!',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: 'https://archive.example',
    };

    // Out-of-range volumeNumber (within schema bounds) returns 422 INVALID_VOLUME_NUMBER
    const badVol = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 12 }),
      })
    );
    expect(badVol.status).toBe(422);
    const badBody = (await badVol.json()) as { error?: { code?: string }; code?: string };
    expect(badBody.error?.code ?? badBody.code).toBe('INVALID_VOLUME_NUMBER');

    // Compile Volume 1 (cold cache)
    const firstVol = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 1 }),
      })
    );
    expect(firstVol.status).toBe(200);
    const firstBody = (await firstVol.json()) as {
      cached: boolean;
      volume_number: number | null;
      total_volumes: number;
    };
    expect(firstBody.cached).toBe(false);
    expect(firstBody.total_volumes).toBeGreaterThanOrEqual(2);
    expect(firstBody.volume_number).toBe(1);

    // Repeat Volume 1 (warm cache hit)
    const secondVol = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'landscape-pdf', volumeNumber: 1 }),
      })
    );
    expect(secondVol.status).toBe(200);
    const secondBody = (await secondVol.json()) as { cached: boolean; volume_number: number | null };
    expect(secondBody.cached).toBe(true);
    expect(secondBody.volume_number).toBe(1);

    // Member status surfaces cached_renders_by_volume for landscape-pdf vol-1
    const statusRes = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_STATUS_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      cached_renders_by_volume: Record<string, { volume_number: number; up_to_date: boolean }>;
    };
    const cachedVol = statusBody.cached_renders_by_volume['landscape-pdf::::vol-1'];
    expect(cachedVol?.volume_number).toBe(1);
    expect(cachedVol?.up_to_date).toBe(true);
  }, 30_000);

  it('validates estimate/jobs error paths, odd interiorPageCount rounding, KinloomHttpError passthrough, and fallback signing secret', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedAdminAndPerson(ports);
    const authHeaders = {
      cookie: adminCookie,
      'content-type': 'application/json',
      origin: 'https://archive.example',
    };

    const plugin = createBookPublishingServerPlugin({
      pdfRenderer: createDeterministicPdfRenderer(),
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
    });
    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // POST /estimate: 404 trailing path, 400 malformed JSON, 422 schema failure, 200 odd interiorPageCount rounding
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}/extra`, {
            method: 'POST',
            headers: authHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: '{bad-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ interiorPageCount: -1 }),
          })
        )
      ).status
    ).toBe(422);
    const oddEst = await server.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_ESTIMATE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          interiorPageCount: 31,
          quantity: 1,
          shippingAddress: SAMPLE_ADDRESS,
        }),
      })
    );
    expect(oddEst.status).toBe(200);
    const oddEstBody = (await oddEst.json()) as { cover_dimensions: { interiorPageCount?: number } };
    expect(oddEstBody.cover_dimensions).toBeDefined();

    // POST /jobs: 404 trailing path, 400 malformed JSON, 422 schema failure
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}/extra`, {
            method: 'POST',
            headers: authHeaders,
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: '{bad-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${BOOK_PUBLISHING_JOBS_ROUTE}`, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({ quantity: 0 }),
          })
        )
      ).status
    ).toBe(422);

    // KinloomHttpError thrown by pdfRenderer passes through wrapBookRenderError unchanged
    const customErrPlugin = createBookPublishingServerPlugin({
      pdfRenderer: {
        adapterKind: 'deterministic-fallback',
        async renderInterior() {
          throw new KinloomHttpError(409, 'CUSTOM_BOOK_CONFLICT', 'Custom renderer conflict');
        },
        async renderCover() {
          throw new KinloomHttpError(409, 'CUSTOM_BOOK_CONFLICT', 'Custom renderer conflict');
        },
      },
      defaultProvider: 'mock',
      defaultEnvironment: 'sandbox',
    });
    const customErrServer = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [customErrPlugin] },
      sessionSecret: SESSION_SECRET,
    });
    const customErrRes = await customErrServer.fetch(
      new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ format: 'portrait-pdf' }),
      })
    );
    expect(customErrRes.status).toBe(409);
    const customErrJson = (await customErrRes.json()) as { error?: { code?: string }; code?: string };
    expect(customErrJson.error?.code ?? customErrJson.code).toBe('CUSTOM_BOOK_CONFLICT');

    // Direct plugin route call without derivePluginSigningKey exercises fallback random signing secret
    const compileRoute = plugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE
    );
    const directRes = await compileRoute!.handle({
      request: new Request(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'epub', branchId: 'alder' }),
      }),
      url: new URL(`https://archive.example${BOOK_PUBLISHING_MEMBER_COMPILE_ROUTE}`),
      principal: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
      siteConfig,
      ports,
      mode: 'private',
    });
    expect(directRes.status).toBe(200);
  });
});
