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
});
