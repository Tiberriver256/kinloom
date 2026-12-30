import { describe, expect, it, vi } from 'vitest';
import {
  doesBookSpecMatchForm,
  formatBookByteSize,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  formatBookTimestampLabel,
  parseDownloadFormat,
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookMemberStatusResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  validateUiShippingAddress,
} from '../lib/bookPublishingModel.js';
import { createHttpBookPublishingClient, createStaticBookPublishingClient } from './bookPublishingClient.js';
import { ApiClientError } from './httpWiki/httpClient.js';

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
      branches: [{ id: 'b1' }, { id: 'b2', label: 'Alder Line' }, { bad: true }],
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
      { id: 'b2', label: 'Alder Line' },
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

  it('formats timestamps, matches render specs against form state, and parses multi-format member status & EPUB compile payloads', () => {
    expect(formatBookTimestampLabel(null)).toBe('');
    expect(formatBookTimestampLabel('   ')).toBe('');
    expect(formatBookTimestampLabel('2026-12-07T14:35:10.000Z')).toBe('2026-12-07 14:35 UTC');
    expect(formatBookTimestampLabel('2026-12-07')).toBe('2026-12-07');
    expect(formatBookTimestampLabel('invalid-date')).toBe('');

    expect(parseDownloadFormat('portrait-pdf')).toBe('portrait-pdf');
    expect(parseDownloadFormat('landscape-pdf')).toBe('landscape-pdf');
    expect(parseDownloadFormat('epub')).toBe('epub');
    expect(parseDownloadFormat('unknown-format')).toBeUndefined();

    const baseSpec = {
      title: 'Alder Chronicle',
      subtitle: 'Vol 1',
      dedication: 'For readers',
      trimPreset: 'quarto-8.5x11' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: 'alder',
      rootPersonId: '',
      proofMarks: false,
    };
    const matchingForm = {
      title: '  Alder Chronicle ',
      subtitle: 'Vol 1 ',
      dedication: ' For readers',
      trimPreset: 'quarto-8.5x11' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: true, // ignored on public edition
      branchId: ' alder ',
    };
    expect(doesBookSpecMatchForm(baseSpec, matchingForm)).toBe(true);
    expect(doesBookSpecMatchForm(baseSpec, { ...matchingForm, branchId: 'other' })).toBe(false);
    expect(
      doesBookSpecMatchForm(
        { ...baseSpec, edition: 'private', includeLiving: true },
        { ...matchingForm, edition: 'private', includeLiving: true }
      )
    ).toBe(true);

    const epubCompiled = parseUiBookCompileResponse({
      cached: true,
      format: 'epub',
      content_hash: 'hash-epub-1',
      compiled_at: '2026-12-07T12:00:00.000Z',
      spec: { edition: 'private', trimPreset: 'quarto-8.5x11', includeLiving: true },
      renderer: 'kinloom-epub3',
      report: { title: 'Alder Chronicle', edition: 'public' },
      artifacts: {
        interior_pdf_url: '',
        cover_pdf_url: '',
        epub_url: '/api/plugins/book-publishing/artifacts/tok_epub',
        epub_bytes: 12345,
        expires_at: '2026-12-07T14:00:00.000Z',
      },
    });
    expect(epubCompiled.cached).toBe(true);
    expect(epubCompiled.format).toBe('epub');
    expect(epubCompiled.spec?.edition).toBe('private');
    expect(epubCompiled.artifacts.epub_url).toBe('/api/plugins/book-publishing/artifacts/tok_epub');
    expect(epubCompiled.artifacts.epub_bytes).toBe(12345);

    const statusWithCached = parseUiBookStatusResponse({
      plugin_id: 'kinloom-book-publishing',
      active_publisher: 'mock',
      current_content_hash: 'hash-status-1',
      content_changed: false,
      cached_render: {
        content_hash: 'hash-status-1',
        compiled_at: '2026-12-07T12:00:00.000Z',
        format: 'portrait-pdf',
        up_to_date: true,
        spec: null,
        report: { title: 'Alder Chronicle' },
        artifacts: { interior_pdf_url: '/a.pdf', cover_pdf_url: '/b.pdf' },
      },
    });
    expect(statusWithCached.current_content_hash).toBe('hash-status-1');
    expect(statusWithCached.content_changed).toBe(false);
    expect(statusWithCached.cached_render?.format).toBe('portrait-pdf');

    const memberStatus = parseUiBookMemberStatusResponse({
      plugin_id: 'kinloom-book-publishing',
      pdf_available: true,
      epub_available: true,
      cached_render: {
        content_hash: '', // empty content_hash rejected -> null
        report: {},
        artifacts: {},
      },
      cached_renders_by_format: {
        'portrait-pdf': {
          content_hash: 'hash-p1',
          compiled_at: '2026-12-07T12:00:00.000Z',
          format: 'portrait-pdf',
          up_to_date: true,
          spec: { trimPreset: 'quarto-8.5x11' },
          report: { title: 'Alder Chronicle' },
          artifacts: { interior_pdf_url: '/p.pdf', cover_pdf_url: '/pc.pdf' },
        },
        epub: {
          content_hash: 'hash-e1',
          compiled_at: '2026-12-07T12:00:00.000Z',
          format: 'epub',
          up_to_date: true,
          spec: { trimPreset: 'quarto-8.5x11' },
          report: { title: 'Alder Chronicle' },
          artifacts: { epub_url: '/book.epub', epub_bytes: 9999 },
        },
        'landscape-pdf': { invalid: true },
      },
    });
    expect(memberStatus.epub_available).toBe(true);
    expect(memberStatus.readiness).toBeNull();
    expect(memberStatus.branches).toEqual([]);
    expect(memberStatus.cached_render).toBeNull();
    expect(memberStatus.cached_renders_by_format?.['portrait-pdf']?.content_hash).toBe('hash-p1');
    expect(memberStatus.cached_renders_by_format?.epub?.artifacts.epub_url).toBe('/book.epub');
    expect(memberStatus.cached_renders_by_format?.['landscape-pdf']).toBeUndefined();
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

  it('handles getStatus cached_render URL resolution, getMemberStatus, compileMemberBook, and createStaticBookPublishingClient multi-format manifests', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // getStatus with cached_render
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          active_publisher: 'mock',
          cached_render: {
            content_hash: 'h1',
            compiled_at: '2026-12-07T00:00:00.000Z',
            up_to_date: true,
            spec: {},
            report: { title: 'Alder Chronicle' },
            artifacts: {
              interior_pdf_url: '/api/plugins/book-publishing/artifacts/i1',
              cover_pdf_url: 'api/plugins/book-publishing/artifacts/c1',
              interior_bytes: 100,
              cover_bytes: 50,
              expires_at: '2026-12-07T02:00:00.000Z',
            },
          },
        })
      )
      // getMemberStatus: 404, 401, 403 -> null; 500 -> error; invalid json -> error; ok with cached_render + cached_renders_by_format
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(new Response('unauth', { status: 401 }))
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'ERR', message: 'Server error' } }, 500))
      .mockResolvedValueOnce(jsonResponse({ invalid: true }, 200))
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          pdf_available: true,
          epub_available: true,
          cached_render: {
            content_hash: 'h-land',
            compiled_at: '2026-12-07T00:00:00.000Z',
            format: 'landscape-pdf',
            up_to_date: true,
            spec: { trimPreset: 'us-letter-landscape' },
            report: { title: 'Alder Chronicle' },
            artifacts: {
              interior_pdf_url: '/api/plugins/book-publishing/artifacts/l-int',
              cover_pdf_url: '/api/plugins/book-publishing/artifacts/l-cov',
              interior_bytes: 400,
              cover_bytes: 200,
              expires_at: '2026-12-07T02:00:00.000Z',
            },
          },
          cached_renders_by_format: {
            epub: {
              content_hash: 'h-epub',
              compiled_at: '2026-12-07T00:00:00.000Z',
              format: 'epub',
              up_to_date: true,
              spec: { trimPreset: 'quarto-8.5x11' },
              report: { title: 'Alder Chronicle' },
              artifacts: {
                interior_pdf_url: '',
                cover_pdf_url: '',
                epub_url: '/api/plugins/book-publishing/artifacts/epub1',
                epub_bytes: 900,
                expires_at: '2026-12-07T02:00:00.000Z',
              },
            },
          },
        })
      )
      // getMemberStatus ok with no cached_render and no cached_renders_by_format
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          pdf_available: false,
          epub_available: true,
        })
      )
      // compileMemberBook: ok epub, !ok error, invalid payload
      .mockResolvedValueOnce(
        jsonResponse({
          cached: false,
          format: 'epub',
          renderer: 'kinloom-epub3',
          report: { title: 'Alder Chronicle' },
          artifacts: {
            interior_pdf_url: '',
            cover_pdf_url: '',
            epub_url: 'api/plugins/book-publishing/artifacts/epub2',
            epub_bytes: 1200,
            expires_at: '2026-12-07T02:00:00.000Z',
          },
        })
      )
      .mockResolvedValueOnce(jsonResponse({ error: { code: 'BAD', message: 'Member compile failed' } }, 400))
      .mockResolvedValueOnce(jsonResponse({ invalid: true }, 200));

    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });

    const st = await client.getStatus();
    expect(st?.cached_render?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/i1'
    );
    expect(st?.cached_render?.artifacts.cover_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/c1'
    );

    const ac = new AbortController();
    expect(await client.getMemberStatus?.({ signal: ac.signal })).toBeNull();
    expect(await client.getMemberStatus?.()).toBeNull();
    expect(await client.getMemberStatus?.()).toBeNull();
    await expect(client.getMemberStatus?.()).rejects.toThrow(/Server error/);
    await expect(client.getMemberStatus?.()).rejects.toThrow(/Invalid member book status payload/);

    const memberOk = await client.getMemberStatus?.();
    expect(memberOk?.cached_render?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/l-int'
    );
    expect(memberOk?.cached_renders_by_format?.epub?.artifacts.epub_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/epub1'
    );
    expect(memberOk?.cached_renders_by_format?.epub?.artifacts.interior_pdf_url).toBe('');

    const memberEmpty = await client.getMemberStatus?.();
    expect(memberEmpty?.cached_render).toBeNull();
    expect(memberEmpty?.cached_renders_by_format).toBeUndefined();

    const compiledEpub = await client.compileMemberBook?.();
    expect(compiledEpub?.artifacts.epub_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/epub2'
    );
    await expect(client.compileMemberBook?.({ format: 'epub' })).rejects.toThrow(/Member compile failed/);
    await expect(client.compileMemberBook?.({ format: 'epub' })).rejects.toThrow(
      /Invalid member book compile payload/
    );

    // Static client: baseUrl normalization, read-only guards, multi-format manifest URL resolution, and error fallbacks
    const staticFetch = vi
      .fn<typeof fetch>()
      // non-OK -> null
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      // malformed JSON -> null
      .mockResolvedValueOnce(
        new Response('{bad', { status: 200, headers: { 'content-type': 'application/json' } })
      )
      // valid multi-format manifest
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          pdf_available: true,
          epub_available: true,
          cached_renders_by_format: {
            'portrait-pdf': {
              content_hash: 'sp1',
              compiled_at: '2026-12-07T00:00:00.000Z',
              format: 'portrait-pdf',
              up_to_date: true,
              spec: { trimPreset: 'quarto-8.5x11' },
              report: { title: 'Alder Chronicle' },
              artifacts: {
                interior_pdf_url: '/books/portrait-interior.pdf',
                cover_pdf_url: 'https://cdn.example/portrait-cover.pdf',
                interior_bytes: 5000,
                cover_bytes: 1000,
                expires_at: '2099-12-31T00:00:00.000Z',
              },
            },
            epub: {
              content_hash: 'se1',
              compiled_at: '2026-12-07T00:00:00.000Z',
              format: 'epub',
              up_to_date: true,
              spec: { trimPreset: 'quarto-8.5x11' },
              report: { title: 'Alder Chronicle' },
              artifacts: {
                interior_pdf_url: '',
                cover_pdf_url: '',
                epub_url: 'books/alder-kindle.epub',
                epub_bytes: 8000,
                expires_at: '2099-12-31T00:00:00.000Z',
              },
            },
          },
        })
      );

    const staticClient = createStaticBookPublishingClient({
      baseUrl: '/demo-site',
      fetchImpl: staticFetch,
    });
    expect(await staticClient.getStatus()).toBeNull();
    await expect(
      staticClient.compileBook({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
      })
    ).rejects.toThrow(/live Kinloom server/);
    await expect(
      staticClient.estimateCost({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 24,
        quantity: 1,
        shippingLevel: 'ground',
        shippingAddress: {
          name: 'Sidney Jones',
          street1: '1 Main',
          city: 'Springfield',
          countryCode: 'US',
          postalCode: '62701',
          phoneNumber: '555-0100',
        },
      })
    ).rejects.toThrow(/live Kinloom server/);
    await expect(
      staticClient.submitPrintJob({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
        quantity: 1,
        shippingLevel: 'ground',
        shippingAddress: {
          name: 'Sidney Jones',
          street1: '1 Main',
          city: 'Springfield',
          countryCode: 'US',
          postalCode: '62701',
          phoneNumber: '555-0100',
        },
      })
    ).rejects.toThrow(/live Kinloom server/);
    await expect(staticClient.getJobStatus('j-1')).rejects.toThrow(/live Kinloom server/);

    expect(await staticClient.getMemberStatus?.()).toBeNull();
    expect(await staticClient.getMemberStatus?.()).toBeNull();
    const staticOk = await staticClient.getMemberStatus?.();
    expect(staticOk?.cached_renders_by_format?.['portrait-pdf']?.artifacts.interior_pdf_url).toBe(
      '/demo-site/books/portrait-interior.pdf'
    );
    expect(staticOk?.cached_renders_by_format?.['portrait-pdf']?.artifacts.cover_pdf_url).toBe(
      'https://cdn.example/portrait-cover.pdf'
    );
    expect(staticOk?.cached_renders_by_format?.epub?.artifacts.epub_url).toBe(
      '/demo-site/books/alder-kindle.epub'
    );

    // Blank baseUrl normalizes to '/'
    const rootStaticClient = createStaticBookPublishingClient({
      baseUrl: '   ',
      fetchImpl: vi.fn(async (url) => {
        expect(String(url)).toBe('/books/manifest.json');
        return new Response('missing', { status: 404 });
      }),
    });
    expect(await rootStaticClient.getMemberStatus?.()).toBeNull();

    // Non-Error rejection from res.json() across HTTP client methods formats String(err) cleanly
    const badJsonResp = () =>
      ({
        ok: true,
        status: 200,
        json: async () => {
          throw 'non-error-json-failure';
        },
      }) as unknown as Response;
    const stringErrClient = createHttpBookPublishingClient({
      fetchImpl: vi.fn(async () => badJsonResp()),
    });
    await expect(stringErrClient.getStatus()).rejects.toThrow(/non-error-json-failure/);
    await expect(
      stringErrClient.compileBook({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
      })
    ).rejects.toThrow(/non-error-json-failure/);
    await expect(
      stringErrClient.estimateCost({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 24,
        quantity: 1,
        shippingLevel: 'ground',
        shippingAddress: {
          name: 'Sidney Jones',
          street1: '1 Main',
          city: 'Springfield',
          countryCode: 'US',
          postalCode: '62701',
          phoneNumber: '555-0100',
        },
      })
    ).rejects.toThrow(/non-error-json-failure/);
    await expect(
      stringErrClient.submitPrintJob({
        trimPreset: 'us-letter-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        edition: 'public',
        quantity: 1,
        shippingLevel: 'ground',
        shippingAddress: {
          name: 'Sidney Jones',
          street1: '1 Main',
          city: 'Springfield',
          countryCode: 'US',
          postalCode: '62701',
          phoneNumber: '555-0100',
        },
      })
    ).rejects.toThrow(/non-error-json-failure/);
    await expect(stringErrClient.getJobStatus('j-1')).rejects.toThrow(/non-error-json-failure/);
    await expect(stringErrClient.getMemberStatus?.()).rejects.toThrow(/non-error-json-failure/);
    await expect(stringErrClient.compileMemberBook?.({ format: 'epub' })).rejects.toThrow(
      /non-error-json-failure/
    );
  });

  it('streams NDJSON progress, result, error, and incomplete-stream responses in compileMemberBook', async () => {
    const encoder = new TextEncoder();
    const makeNdjsonStream = (chunks: readonly string[]): Response =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        }
      );

    const compilePayload = {
      cached: false,
      format: 'portrait-pdf',
      renderer: 'cloudflare-browser-binding',
      report: { title: 'Example Chronicle', edition: 'public' },
      artifacts: {
        interior_pdf_url: '/api/plugins/book-publishing/artifacts/int-1',
        cover_pdf_url: 'api/plugins/book-publishing/artifacts/cov-1',
        interior_bytes: 2048,
        cover_bytes: 1024,
        expires_at: '2026-12-08T16:00:00.000Z',
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      // 1. Chunked progress (with & without completed/total, blank lines) + trailing result without trailing newline
      .mockResolvedValueOnce(
        makeNdjsonStream([
          '\n{"type":"progress","stage":"preparing_media","percent":18,"message":"Preparing photos","completed":2,"total":4}\n',
          '{"type":"progress"}\n',
          `{"type":"result","data":${JSON.stringify(compilePayload)}}`,
        ])
      )
      // 2. Explicit error frame
      .mockResolvedValueOnce(
        makeNdjsonStream([
          '{"type":"error","status":504,"code":"PDF_RENDER_TIMEOUT","message":"Timed out rendering"}\n',
        ])
      )
      // 3. Minimal error frame exercising fallback status/code/message
      .mockResolvedValueOnce(makeNdjsonStream(['{"type":"error"}\n']))
      // 4. Stream ending without result frame -> INCOMPLETE_STREAM
      .mockResolvedValueOnce(
        makeNdjsonStream(['{"type":"progress","stage":"typesetting","percent":50,"message":"Working"}\n'])
      );

    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });

    const events: Array<{
      stage: string;
      percent: number;
      message: string;
      completed?: number;
      total?: number;
    }> = [];
    const result = await client.compileMemberBook?.(
      { format: 'portrait-pdf' },
      { onProgress: (evt) => events.push(evt) }
    );
    expect(result?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/int-1'
    );
    expect(result?.artifacts.cover_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/cov-1'
    );
    expect(events).toEqual([
      {
        stage: 'preparing_media',
        percent: 18,
        message: 'Preparing photos',
        completed: 2,
        total: 4,
      },
      {
        stage: 'typesetting',
        percent: 0,
        message: 'Generating book…',
      },
    ]);

    await expect(
      client.compileMemberBook?.({ format: 'portrait-pdf' }, { onProgress: () => undefined })
    ).rejects.toThrow(/Timed out rendering/);
    await expect(
      client.compileMemberBook?.({ format: 'portrait-pdf' }, { onProgress: () => undefined })
    ).rejects.toThrow(/Could not generate the family book/);
    await expect(
      client.compileMemberBook?.({ format: 'portrait-pdf' }, { onProgress: () => undefined })
    ).rejects.toThrow(/stream ended before completing/);
  });

  it('wraps corrupt_json and parse failures in ApiClientError(INVALID_API_RESPONSE) across all 6 backend methods', async () => {
    const corruptFetch = vi.fn<typeof fetch>(
      async () =>
        new Response('<html>502 Bad Gateway</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        })
    );
    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: corruptFetch,
    });

    const isInvalidResponseError = (err: unknown): boolean =>
      err instanceof ApiClientError && err.code === 'INVALID_API_RESPONSE' && err.status === 200;

    await expect(client.getBackendHealth?.()).rejects.toSatisfy(isInvalidResponseError);
    await expect(client.getBackendSetup?.()).rejects.toSatisfy(isInvalidResponseError);
    await expect(client.getBackendSchedule?.()).rejects.toSatisfy(isInvalidResponseError);
    await expect(
      client.updateBackendSchedule?.({
        enabled: true,
        cron: '0 3 * * 0',
      })
    ).rejects.toSatisfy(isInvalidResponseError);
    await expect(client.triggerBackendBuild?.({ force: true })).rejects.toSatisfy(isInvalidResponseError);
    await expect(client.syncBackendDeployment?.({ preserveSchedule: true, dryRun: false })).rejects.toSatisfy(
      isInvalidResponseError
    );

    // 404 and 503 return null on the 3 backend read endpoints
    const unavailableFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    const unavailableClient = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: unavailableFetch,
    });
    expect(await unavailableClient.getBackendHealth?.()).toBeNull();
    expect(await unavailableClient.getBackendSetup?.()).toBeNull();
    expect(await unavailableClient.getBackendSchedule?.()).toBeNull();
  });

  it('throws 501 NOT_SUPPORTED from compileMemberBook when injected apiClient omits requestRaw', async () => {
    const minimalApi = {
      resolveUrl: (path: string) => (path.startsWith('/') ? path : `/${path}`),
      requestJson: vi.fn(),
      uploadMultipart: vi.fn(),
      deleteNoContent: vi.fn(),
    };
    const client = createHttpBookPublishingClient({ apiClient: minimalApi });
    await expect(client.compileMemberBook?.({ format: 'epub' })).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiClientError && err.status === 501 && err.code === 'NOT_SUPPORTED'
    );
  });

  it('parses multi-chunk NDJSON lines split mid-frame with exact parity and zero rescan regressions', async () => {
    const encoder = new TextEncoder();
    const compilePayload = {
      cached: false,
      format: 'portrait-pdf',
      renderer: 'cloudflare-browser-binding',
      report: { title: 'Multi-Chunk Chronicle', edition: 'public' },
      artifacts: {
        interior_pdf_url: '/api/plugins/book-publishing/artifacts/split-int',
        cover_pdf_url: '/api/plugins/book-publishing/artifacts/split-cov',
        interior_bytes: 4096,
        cover_bytes: 1024,
        expires_at: '2026-12-08T16:00:00.000Z',
      },
    };
    const fullNdjson =
      [
        '{"type":"progress","stage":"preparing_media","percent":10,"message":"Loading media"}',
        '{"type":"progress","stage":"typesetting","percent":65,"message":"Typesetting pages","completed":3,"total":5}',
        `{"type":"result","data":${JSON.stringify(compilePayload)}}`,
      ].join('\n') + '\n';

    // Split into tiny 17-byte chunks so every JSON line spans many chunks without newlines
    const splitChunks: Uint8Array[] = [];
    const encoded = encoder.encode(fullNdjson);
    for (let i = 0; i < encoded.length; i += 17) {
      splitChunks.push(encoded.subarray(i, i + 17));
    }

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of splitChunks) {
              controller.enqueue(chunk);
            }
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8' },
        }
      )
    );

    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });
    const events: Array<{
      stage: string;
      percent: number;
      message: string;
      completed?: number;
      total?: number;
    }> = [];
    const result = await client.compileMemberBook?.(
      { format: 'portrait-pdf' },
      { onProgress: (evt) => events.push(evt) }
    );

    expect(events).toEqual([
      { stage: 'preparing_media', percent: 10, message: 'Loading media' },
      { stage: 'typesetting', percent: 65, message: 'Typesetting pages', completed: 3, total: 5 },
    ]);
    expect(result?.report.title).toBe('Multi-Chunk Chronicle');
    expect(result?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/split-int'
    );
    expect(result?.artifacts.cover_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/split-cov'
    );
  });

  it('covers lite member status, volume render maps, prebuilt/backend signals, default sync args, and static manifest edge cases', async () => {
    const seenUrls: string[] = [];
    const seenSignals: Array<AbortSignal | null | undefined> = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.push(url);
      seenSignals.push(init?.signal);
      if (url.includes('/member/status?lite=1')) {
        return jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          pdf_available: true,
          epub_available: false,
          cached_renders_by_volume: {
            'vol-1': {
              content_hash: 'hv1',
              compiled_at: '2026-12-07T00:00:00.000Z',
              format: 'portrait-pdf',
              up_to_date: true,
              spec: { trimPreset: 'quarto-8.5x11' },
              report: { title: 'Vol 1' },
              artifacts: {
                interior_pdf_url: '/api/plugins/book-publishing/artifacts/v1-int',
                cover_pdf_url: '/api/plugins/book-publishing/artifacts/v1-cov',
                interior_bytes: 500,
                cover_bytes: 200,
                expires_at: '2026-12-08T00:00:00.000Z',
              },
            },
          },
        });
      }
      if (url.includes('/prebuilt')) {
        return jsonResponse({
          currentContentHash: 'sha256:abc',
          publishedContentHash: 'sha256:abc',
          isUpToDate: true,
          lastBuildAt: '2026-12-07T00:00:00.000Z',
          lastBuildStatus: 'succeeded',
          manifest: {
            contentHash: 'sha256:abc',
            engineVersion: '1.0',
            irSchemaVersion: '1',
            publishedAt: '2026-12-07T00:00:00.000Z',
            publishedBy: 'ci',
            backendKind: 'github-actions',
            totalPeople: 12,
            totalVolumes: 1,
            artifacts: [
              {
                artifactId: 'art-1',
                format: 'portrait-pdf',
                kind: 'interior',
                volumeNumber: 1,
                totalVolumes: 1,
                volumeTitle: 'Volume I',
                filename: 'book.pdf',
                contentType: 'application/pdf',
                byteLength: 1024,
                sha256: 'deadbeef',
                r2Key: 'books/art-1.pdf',
              },
            ],
          },
        });
      }
      if (url.includes('/backend/sync')) {
        return jsonResponse({
          updated: false,
          targetVersion: '1.0.0',
          previousVersion: '1.0.0',
          targetResource: '.github/workflows/book.yml',
          summary: 'Already up to date',
          syncedAt: '2026-12-07T00:00:00.000Z',
        });
      }
      return new Response('unavailable', { status: 503 });
    });

    const ac = new AbortController();
    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: fetchMock,
    });

    const liteStatus = await client.getMemberStatus?.({ lite: true, signal: ac.signal });
    expect(liteStatus?.cached_renders_by_volume?.['vol-1']?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/v1-int'
    );
    const prebuilt = await client.getPrebuiltManifest?.({ signal: ac.signal });
    expect(prebuilt?.manifest?.artifacts[0]?.downloadUrl).toBe(
      'https://archive.example/api/plugins/book-publishing/prebuilt/download/art-1'
    );
    expect(await client.getBackendHealth?.({ signal: ac.signal })).toBeNull();
    expect(await client.getBackendSetup?.({ signal: ac.signal })).toBeNull();
    expect(await client.getBackendSchedule?.({ signal: ac.signal })).toBeNull();
    await client.syncBackendDeployment?.();
    expect(seenSignals.filter((s) => s === ac.signal)).toHaveLength(5);
    expect(seenUrls[0]).toContain('/member/status?lite=1');

    // Static client edge cases: trailing-slash baseUrl, non-JSON content-type -> null, cached_render + volume map + data: URL
    const staticFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          plugin_id: 'kinloom-book-publishing',
          pdf_available: true,
          epub_available: false,
          cached_render: {
            content_hash: 'hc1',
            compiled_at: '2026-12-07T00:00:00.000Z',
            format: 'portrait-pdf',
            up_to_date: true,
            spec: { trimPreset: 'quarto-8.5x11' },
            report: { title: 'Static Book' },
            artifacts: {
              interior_pdf_url: 'data:application/pdf;base64,AA==',
              cover_pdf_url: '',
              interior_bytes: 200,
              cover_bytes: 0,
              expires_at: '2099-01-01T00:00:00.000Z',
            },
          },
          cached_renders_by_volume: {
            'vol-1': {
              content_hash: 'hv1',
              compiled_at: '2026-12-07T00:00:00.000Z',
              format: 'portrait-pdf',
              up_to_date: true,
              spec: { trimPreset: 'quarto-8.5x11' },
              report: { title: 'Vol 1' },
              artifacts: {
                interior_pdf_url: 'books/vol1.pdf',
                cover_pdf_url: 'books/vol1-cover.pdf',
                interior_bytes: 300,
                cover_bytes: 100,
                expires_at: '2099-01-01T00:00:00.000Z',
              },
            },
          },
        })
      );

    const staticClient = createStaticBookPublishingClient({
      baseUrl: '/static-demo/',
      fetchImpl: staticFetch,
    });
    expect(await staticClient.getMemberStatus?.({ signal: ac.signal })).toBeNull();
    const manifest = await staticClient.getMemberStatus?.();
    expect(manifest?.cached_render?.artifacts.interior_pdf_url).toBe('data:application/pdf;base64,AA==');
    expect(manifest?.cached_render?.artifacts.cover_pdf_url).toBe('');
    expect(manifest?.cached_renders_by_volume?.['vol-1']?.artifacts.interior_pdf_url).toBe(
      '/static-demo/books/vol1.pdf'
    );
  });
});
