import { describe, expect, it, vi } from 'vitest';
import { createHttpWeeklyDigestClient } from './weeklyDigestClient.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('createHttpWeeklyDigestClient', () => {
  it('calls all 7 weekly digest endpoints with expected methods, paths, and payloads', async () => {
    const calls: Array<{ url: string; method: string; body: string | null }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : null;
      calls.push({ url, method, body });

      if (url.endsWith('/preview')) {
        return jsonResponse({
          subject: 'Weekly Family Updates — Dec 1–6',
          html: '<p>Hello</p>',
          text: 'Hello',
          html_bytes: 1024,
          trimmed_count: 0,
        });
      }
      if (url.endsWith('/diagnostics')) {
        return jsonResponse({
          enabled: true,
          delivery_provider: 'resend',
          subscriber_count: 14,
          cron_status: 'active',
          warnings: [],
        });
      }
      if (url.endsWith('/runs')) {
        return jsonResponse({
          runs: [
            {
              run_id: 'run_1',
              week_key: '2026-W50',
              trigger_kind: 'scheduled',
              triggered_by: 'cron',
              window_start: '2026-12-01T00:00:00.000Z',
              window_end: '2026-12-07T00:00:00.000Z',
              status: 'sent',
              batch_count: 3,
              recipient_count: 14,
              sent_count: 14,
              failed_count: 0,
              subject: 'Weekly Family Updates',
              error_summary: null,
              started_at: '2026-12-07T14:00:00.000Z',
              completed_at: '2026-12-07T14:00:05.000Z',
            },
          ],
        });
      }
      if (url.endsWith('/send-test')) {
        return jsonResponse({ ok: true, to: 'admin@archive.example.org', messageId: 'msg_1' });
      }
      if (url.endsWith('/send-now')) {
        return jsonResponse({
          run_id: 'run_manual_1',
          status: 'sent',
          sent_count: 14,
          failed_count: 0,
          recipient_count: 14,
        });
      }
      if (url.endsWith('/subscription') && method === 'GET') {
        return jsonResponse({
          enabled: true,
          email: 'member@archive.example.org',
          subscribed: false,
          suppressed: false,
          suppression_reason: null,
        });
      }
      if (url.endsWith('/subscription') && method === 'POST') {
        return jsonResponse({
          enabled: true,
          email: 'member@archive.example.org',
          subscribed: true,
          suppressed: false,
          suppression_reason: null,
        });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404);
    });

    const client = createHttpWeeklyDigestClient({ apiBaseUrl: 'https://archive.example.org', fetchImpl });

    const preview = await client.getPreview();
    expect(preview?.subject).toBe('Weekly Family Updates — Dec 1–6');

    const diagnostics = await client.getDiagnostics();
    expect(diagnostics?.subscriber_count).toBe(14);

    const runs = await client.getRuns();
    expect(runs).toHaveLength(1);
    expect(runs?.[0]?.run_id).toBe('run_1');

    const testRes = await client.sendTest();
    expect(testRes).toEqual({ ok: true, to: 'admin@archive.example.org', messageId: 'msg_1' });

    const sendRes = await client.sendNow({ force: true, confirmForce: true });
    expect(sendRes).toMatchObject({ run_id: 'run_manual_1', status: 'sent', sent_count: 14 });

    const subBefore = await client.getSubscription();
    expect(subBefore).toMatchObject({ enabled: true, subscribed: false, suppressed: false });

    const subAfter = await client.setSubscription({ subscribed: true, consentSource: 'self_opt_in' });
    expect(subAfter).toMatchObject({ subscribed: true });

    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      'GET /api/plugins/weekly-digest/preview',
      'GET /api/plugins/weekly-digest/diagnostics',
      'GET /api/plugins/weekly-digest/runs',
      'POST /api/plugins/weekly-digest/send-test',
      'POST /api/plugins/weekly-digest/send-now',
      'GET /api/plugins/weekly-digest/subscription',
      'POST /api/plugins/weekly-digest/subscription',
    ]);
    expect(JSON.parse(calls[4]?.body ?? '{}')).toEqual({ force: true, confirm_force: true });
    expect(JSON.parse(calls[6]?.body ?? '{}')).toEqual({
      subscribed: true,
      consent_source: 'self_opt_in',
    });
  });

  it('returns null on 404 for read endpoints and throws ApiClientError on server errors', async () => {
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/send-now')) {
        return jsonResponse({ error: { code: 'COOLDOWN_ACTIVE', message: 'Wait 10 minutes' } }, 429);
      }
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not Found' } }, 404);
    });

    const client = createHttpWeeklyDigestClient({ fetchImpl });
    expect(await client.getPreview()).toBeNull();
    expect(await client.getDiagnostics()).toBeNull();
    expect(await client.getRuns()).toBeNull();
    expect(await client.getSubscription()).toBeNull();
    await expect(client.sendNow()).rejects.toThrow('Wait 10 minutes');
  });

  it('parses optional fields, falls back cleanly on unknown enum values, and skips malformed run rows', async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(init?.signal).toBe(controller.signal);
      if (url.endsWith('/preview')) {
        return jsonResponse({
          subject: 'Weekly Update',
          html: '<p>Body</p>',
          excluded_privacy_count: 2,
          held_unreviewed_count: 1,
          duplicate_warning_count: 3,
          html_bytes: Number.NaN,
          trimmed_count: 'bad',
        });
      }
      if (url.endsWith('/diagnostics')) {
        return jsonResponse({
          enabled: 1,
          delivery_provider: 'unknown_provider',
          subscriber_count: 'bad',
          cron_status: 'unknown_cron',
          warnings: ['Check sender domain', 42, null],
        });
      }
      if (url.endsWith('/runs')) {
        return jsonResponse({
          runs: [
            null,
            { not_run_id: true },
            {
              run_id: 'run_2',
              trigger_kind: 'unexpected',
              status: 'unexpected',
              batch_count: null,
            },
          ],
        });
      }
      if (url.endsWith('/send-test')) {
        return jsonResponse({ ok: false, to: 'steward@example.org', outcome: 'suppressed' });
      }
      if (url.endsWith('/send-now')) {
        return jsonResponse({});
      }
      if (url.endsWith('/subscription') && init?.method === 'POST') {
        return jsonResponse({
          email: 'alex@example.com',
          subscribed: true,
          suppressed: true,
          suppression_reason: 'hard_bounce',
        });
      }
      return jsonResponse({
        enabled: false,
        email: 'alex@example.com',
        subscribed: false,
        suppressed: true,
        suppression_reason: 'unknown_reason',
      });
    });

    const client = createHttpWeeklyDigestClient({ fetchImpl });
    const reqOpts = { signal: controller.signal };

    const preview = await client.getPreview(reqOpts);
    expect(preview).toEqual({
      subject: 'Weekly Update',
      html: '<p>Body</p>',
      text: '',
      html_bytes: '<p>Body</p>'.length,
      trimmed_count: 0,
      excluded_privacy_count: 2,
      held_unreviewed_count: 1,
      duplicate_warning_count: 3,
    });

    const diagnostics = await client.getDiagnostics(reqOpts);
    expect(diagnostics).toEqual({
      enabled: true,
      delivery_provider: 'resend',
      subscriber_count: 0,
      cron_status: 'awaiting_first_tick',
      warnings: ['Check sender domain'],
    });

    const runs = await client.getRuns(reqOpts);
    expect(runs).toEqual([
      {
        run_id: 'run_2',
        week_key: '',
        trigger_kind: 'scheduled',
        triggered_by: null,
        window_start: '',
        window_end: '',
        status: 'sent',
        batch_count: 0,
        recipient_count: 0,
        sent_count: 0,
        failed_count: 0,
        subject: '',
        error_summary: null,
        started_at: '',
        completed_at: null,
      },
    ]);

    expect(await client.sendTest(reqOpts)).toEqual({
      ok: false,
      to: 'steward@example.org',
      outcome: 'suppressed',
    });

    expect(await client.sendNow(undefined, reqOpts)).toEqual({
      status: 'sent',
      recipient_count: 0,
    });

    expect(await client.getSubscription(reqOpts)).toEqual({
      enabled: false,
      email: 'alex@example.com',
      subscribed: false,
      suppressed: true,
      suppression_reason: null,
    });

    expect(await client.setSubscription({ subscribed: true }, reqOpts)).toEqual({
      enabled: true,
      email: 'alex@example.com',
      subscribed: true,
      suppressed: true,
      suppression_reason: 'hard_bounce',
    });
  });

  it('throws INVALID_API_RESPONSE on non-JSON bodies and malformed endpoint payloads', async () => {
    const nonJsonFetch: typeof fetch = vi.fn(
      async () => new Response('<html>oops</html>', { status: 200, headers: { 'content-type': 'text/html' } })
    );
    const nonJsonClient = createHttpWeeklyDigestClient({ fetchImpl: nonJsonFetch });
    await expect(nonJsonClient.getPreview()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });

    const malformedPayloads = new Map<string, unknown>([
      ['/preview', { subject: 'Missing html' }],
      ['/diagnostics', 'not-an-object'],
      ['/runs', { runs: 'not-an-array' }],
      ['/send-test', 123],
      ['/send-now', null],
      ['/subscription', 42],
    ]);
    const badPayloadFetch: typeof fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      const pathname = new URL(url, 'https://archive.example.com').pathname;
      const key = Object.keys(Object.fromEntries(malformedPayloads)).find((k) => pathname.endsWith(k));
      return jsonResponse(key ? malformedPayloads.get(key) : null);
    });
    const badClient = createHttpWeeklyDigestClient({ fetchImpl: badPayloadFetch });

    await expect(badClient.getPreview()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.getDiagnostics()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.getRuns()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.sendTest()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.sendNow()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.getSubscription()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(badClient.setSubscription({ subscribed: false })).rejects.toMatchObject({
      code: 'INVALID_API_RESPONSE',
    });
  });

  it('rejects top-level JSON array responses with INVALID_API_RESPONSE instead of parsing as objects', async () => {
    const arrayFetch: typeof fetch = vi.fn(async () => jsonResponse([{ ok: true, enabled: true }]));
    const client = createHttpWeeklyDigestClient({ fetchImpl: arrayFetch });

    await expect(client.getPreview()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.getDiagnostics()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.getRuns()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.sendTest()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.sendNow()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.getSubscription()).rejects.toMatchObject({ code: 'INVALID_API_RESPONSE' });
    await expect(client.setSubscription({ subscribed: true })).rejects.toMatchObject({
      code: 'INVALID_API_RESPONSE',
    });
  });

  it('extracts structured object outcome errorMessage, errorCode, and top-level error fallbacks in sendTest', async () => {
    const payloads = [
      { ok: false, to: 'a@example.org', outcome: { ok: false, errorMessage: 'Domain not verified' } },
      { ok: false, to: 'a@example.org', outcome: { ok: false, errorCode: 'RESEND_403' } },
      { ok: false, to: 'a@example.org', errorMessage: 'API key missing' },
      { ok: false, to: 'a@example.org', error: 'Transport timeout' },
    ];
    let idx = 0;
    const client = createHttpWeeklyDigestClient({
      fetchImpl: vi.fn(async () => jsonResponse(payloads[idx++] ?? { ok: false, to: 'a@example.org' })),
    });

    expect(await client.sendTest()).toMatchObject({ ok: false, outcome: 'Domain not verified' });
    expect(await client.sendTest()).toMatchObject({ ok: false, outcome: 'RESEND_403' });
    expect(await client.sendTest()).toMatchObject({ ok: false, outcome: 'API key missing' });
    expect(await client.sendTest()).toMatchObject({ ok: false, outcome: 'Transport timeout' });
  });
});
