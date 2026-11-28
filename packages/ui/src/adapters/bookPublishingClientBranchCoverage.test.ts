import { describe, expect, it, vi } from 'vitest';
import {
  formatBookByteSize,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  validateUiShippingAddress,
} from '../lib/bookPublishingModel.js';
import { createHttpBookPublishingClient } from './bookPublishingClient.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('bookPublishingModel helpers & parsers', () => {
  it('formats currency, byte sizes, and job status labels across all variants', () => {
    expect(formatBookCurrencyCents(2499, 'USD')).toBe('$24.99');
    expect(formatBookCurrencyCents(Number.NaN, 'USD')).toBe('$0.00');
    expect(formatBookCurrencyCents(1500, 'EUR')).toBe('15.00 EUR');

    expect(formatBookByteSize(Number.NaN)).toBe('0 B');
    expect(formatBookByteSize(-50)).toBe('0 B');
    expect(formatBookByteSize(512)).toBe('512 B');
    expect(formatBookByteSize(2048)).toBe('2.0 KB');
    expect(formatBookByteSize(2 * 1024 * 1024)).toBe('2.00 MB');

    expect(formatBookJobStatusLabel('created')).toBe('Created');
    expect(formatBookJobStatusLabel('validating')).toBe('Validating PDFs');
    expect(formatBookJobStatusLabel('ready_for_production')).toBe('Ready for Print');
    expect(formatBookJobStatusLabel('in_production')).toBe('In Production');
    expect(formatBookJobStatusLabel('shipped')).toBe('Shipped');
    expect(formatBookJobStatusLabel('rejected')).toBe('Rejected');
    expect(formatBookJobStatusLabel('canceled')).toBe('Canceled');
    expect(formatBookJobStatusLabel('custom_status')).toBe('custom_status');
  });

  it('validates shipping addresses for every missing or invalid field', () => {
    const valid = {
      name: 'Ada Lovelace',
      street1: '10 Downing St',
      city: 'London',
      countryCode: 'GB',
      postalCode: 'SW1A 2AA',
      phoneNumber: '555-1234',
    };
    expect(validateUiShippingAddress({ ...valid, name: '   ' })).toMatch(/Recipient name/);
    expect(validateUiShippingAddress({ ...valid, street1: '' })).toMatch(/Street address/);
    expect(validateUiShippingAddress({ ...valid, city: '' })).toMatch(/City/);
    expect(validateUiShippingAddress({ ...valid, countryCode: 'USA' })).toMatch(/2-letter ISO/);
    expect(validateUiShippingAddress({ ...valid, postalCode: '' })).toMatch(/Postal code/);
    expect(validateUiShippingAddress({ ...valid, phoneNumber: '1234' })).toMatch(/Phone number/);
    expect(validateUiShippingAddress(valid)).toBeNull();
  });

  it('parses status, compile, estimate, and submit job responses with defaults and error rejections', () => {
    expect(() => parseUiBookStatusResponse(null)).toThrow(/Malformed book publishing status/);
    expect(() => parseUiBookCompileResponse({})).toThrow(/Malformed book compile/);
    expect(() => parseUiBookEstimateResponse({})).toThrow(/Malformed book cost estimate/);
    expect(() => parseUiBookSubmitJobResponse({})).toThrow(/Malformed book print job/);
    expect(() => parseUiBookSubmitJobResponse({ job: {} })).toThrow(/Malformed print job record/);

    const status = parseUiBookStatusResponse({
      plugin_id: 'kinloom-book-publishing',
      active_publisher: 'lulu',
      environment: 'production',
      defaults: {
        trim_preset: 'a4-landscape',
        binding: 'hardcover-casewrap-matte',
        paper_stock: '60lb-uncoated-white-color',
        shipping_level: 'express',
        contact_email: 'archivist@example.org',
      },
      branches: [{ id: 'b1' }, { id: 'b2', label: 'Stout Line' }, { bad: true }],
      readiness: {
        included_people: 10,
        excluded_living_people: 2,
        included_media: 5,
        excluded_living_media: 1,
        estimated_pages: 48,
        spine_width_in: 0.35,
        allow_spine_text: true,
        provider_sku: 'SKU-1',
        review_flags_detected: 0,
      },
      jobs: [
        {
          jobId: 'job-1',
          statusDetail: 'Printing',
          trackingUrls: ['https://track.example/1', 42],
          sandbox: false,
          quantity: 2,
        },
      ],
    });
    expect(status.environment).toBe('production');
    expect(status.defaults.trim_preset).toBe('a4-landscape');
    expect(status.defaults.binding).toBe('hardcover-casewrap-matte');
    expect(status.defaults.paper_stock).toBe('60lb-uncoated-white-color');
    expect(status.defaults.shipping_level).toBe('express');
    expect(status.branches).toEqual([
      { id: 'b1', label: 'b1' },
      { id: 'b2', label: 'Stout Line' },
    ]);
    expect(status.jobs[0]?.statusDetail).toBe('Printing');
    expect(status.jobs[0]?.trackingUrls).toEqual(['https://track.example/1']);

    const fallbackStatus = parseUiBookStatusResponse({
      plugin_id: 'kinloom-book-publishing',
      active_publisher: 'mock',
      defaults: {
        trim_preset: 'unknown',
        binding: 'unknown',
        paper_stock: 'unknown',
        shipping_level: 'unknown',
      },
      jobs: [{ jobId: 'job-2', trackingUrls: 'not-array', quantity: Number.NaN }],
    });
    expect(fallbackStatus.environment).toBe('sandbox');
    expect(fallbackStatus.defaults.trim_preset).toBe('us-letter-landscape');
    expect(fallbackStatus.defaults.binding).toBe('hardcover-casewrap-glossy');
    expect(fallbackStatus.defaults.paper_stock).toBe('80lb-coated-white-color');
    expect(fallbackStatus.defaults.shipping_level).toBe('ground');
    expect(fallbackStatus.readiness).toBeNull();
    expect(fallbackStatus.jobs[0]?.quantity).toBe(1);

    const compiled = parseUiBookCompileResponse({
      report: {
        edition: 'private',
        warnings: [{ code: 'W1', message: 'Check cover' }, 'ignored'],
      },
      artifacts: {
        interior_pdf_url: 'interior.pdf',
        cover_pdf_url: 'https://cdn.example/cover.pdf',
      },
    });
    expect(compiled.report.edition).toBe('private');
    expect(compiled.report.warnings).toEqual([{ code: 'W1', message: 'Check cover' }]);
  });
});

describe('createHttpBookPublishingClient', () => {
  it('handles getStatus 404, non-OK errors, invalid JSON payloads, and abort signals', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'FORBIDDEN', message: 'Denied' } }, 403))
      .mockResolvedValueOnce(jsonResponse({ invalid: true }, 200))
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          active_publisher: 'mock',
        })
      );

    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example/',
      fetchImpl: fetchMock,
    });

    const ac = new AbortController();
    expect(await client.getStatus({ signal: ac.signal })).toBeNull();
    await expect(client.getStatus()).rejects.toThrow(/Denied/);
    await expect(client.getStatus()).rejects.toThrow(/Invalid book publishing status payload/);
    const ok = await client.getStatus();
    expect(ok?.plugin_id).toBe('kinloom-book-publishing');
  });

  it('handles compileBook, estimateCost, submitPrintJob, and getJobStatus success and failure paths', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // compileBook: ok (tests both relative without leading slash & absolute https URL), !ok, invalid payload
      .mockResolvedValueOnce(
        jsonResponse({
          report: { title: 'History', edition: 'public' },
          artifacts: {
            interior_pdf_url: 'api/files/interior.pdf',
            cover_pdf_url: 'https://cdn.example/cover.pdf',
            interior_bytes: 1000,
            cover_bytes: 500,
            expires_at: '2026-12-01T00:00:00Z',
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'BAD', message: 'Compile failed' } }, 400))
      .mockResolvedValueOnce(jsonResponse({ bad: true }, 200))
      // estimateCost: ok, !ok, invalid payload
      .mockResolvedValueOnce(
        jsonResponse({
          quote: { providerId: 'lulu', totalCostCents: 3500 },
          cover_dimensions: { totalWidthIn: 22, totalHeightIn: 9 },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'BAD', message: 'Estimate failed' } }, 422))
      .mockResolvedValueOnce(jsonResponse({ bad: true }, 200))
      // submitPrintJob: ok, !ok, invalid payload
      .mockResolvedValueOnce(jsonResponse({ job: { jobId: 'j-1', status: 'created' } }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'BAD', message: 'Submit failed' } }, 500))
      .mockResolvedValueOnce(jsonResponse({ bad: true }, 200))
      // getJobStatus: ok, !ok, invalid payload
      .mockResolvedValueOnce(jsonResponse({ job: { jobId: 'j-1', status: 'shipped' } }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'NOT_FOUND', message: 'Missing job' } }, 404))
      .mockResolvedValueOnce(jsonResponse({ bad: true }, 200));

    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });

    const compileInput = {
      trimPreset: 'us-letter-landscape' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
    };
    const compiled = await client.compileBook(compileInput);
    expect(compiled.artifacts.interior_pdf_url).toBe('https://archive.example/api/files/interior.pdf');
    expect(compiled.artifacts.cover_pdf_url).toBe('https://cdn.example/cover.pdf');
    await expect(client.compileBook(compileInput)).rejects.toThrow(/Compile failed/);
    await expect(client.compileBook(compileInput)).rejects.toThrow(/Invalid book compile payload/);

    const address = {
      name: 'Ada',
      street1: '1 Main',
      city: 'Town',
      countryCode: 'US',
      postalCode: '12345',
      phoneNumber: '555-5555',
    };
    const estimateInput = {
      ...compileInput,
      interiorPageCount: 40,
      quantity: 1,
      shippingLevel: 'ground' as const,
      shippingAddress: address,
    };
    const estimate = await client.estimateCost(estimateInput);
    expect(estimate.quote.totalCostCents).toBe(3500);
    await expect(client.estimateCost(estimateInput)).rejects.toThrow(/Estimate failed/);
    await expect(client.estimateCost(estimateInput)).rejects.toThrow(/Invalid book estimate payload/);

    const submitInput = {
      ...compileInput,
      quantity: 1,
      shippingLevel: 'ground' as const,
      shippingAddress: address,
    };
    const submitted = await client.submitPrintJob(submitInput);
    expect(submitted.job.jobId).toBe('j-1');
    await expect(client.submitPrintJob(submitInput)).rejects.toThrow(/Submit failed/);
    await expect(client.submitPrintJob(submitInput)).rejects.toThrow(/Invalid print job payload/);

    const status = await client.getJobStatus('j-1');
    expect(status.status).toBe('shipped');
    await expect(client.getJobStatus('j-1')).rejects.toThrow(/Missing job/);
    await expect(client.getJobStatus('j-1')).rejects.toThrow(/Invalid print job status payload/);
  });
});
