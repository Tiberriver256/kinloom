import { describe, expect, it, vi } from 'vitest';
import { RESEND_BATCH_ENDPOINT, sendResendEmailBatch } from './resendSender.js';
import { MAX_RESEND_WEBHOOK_BODY_BYTES, verifyResendWebhook } from './resendWebhook.js';
import { isValidBareEmailAddress, sanitizeDigestError } from './unsubscribeToken.js';

async function signSvix(secretB64: string, id: string, ts: string, body: string): Promise<string> {
  const rawKey = Uint8Array.from(atob(secretB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`))
  );
  let bin = '';
  for (const b of sig) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

describe('Resend Batch API sender & Svix webhook verifier', () => {
  it('sends a Resend batch to the hardcoded endpoint with deterministic Idempotency-Key', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(JSON.stringify({ data: [{ id: 're_msg_1' }, { id: 're_msg_2' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const outcomes = await sendResendEmailBatch({
      apiKey: 're_test_secret_123456',
      runId: 'run_42',
      chunkIndex: 0,
      items: [
        {
          to: 'alice@example.org',
          from: 'updates@archive.example.org',
          fromName: 'The Jones Family Archive',
          replyTo: 'steward@archive.example.org',
          subject: 'Weekly Updates',
          html: '<p>Hello</p>',
          text: 'Hello',
          headers: { 'List-Unsubscribe': '<https://archive.example.org/unsub>' },
        },
        {
          to: 'bob@example.org',
          from: 'updates@archive.example.org',
          subject: 'Weekly Updates',
          html: '<p>Hello</p>',
          text: 'Hello',
        },
      ],
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async () => {},
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(RESEND_BATCH_ENDPOINT);
    expect(calls[0]?.headers['Idempotency-Key']).toBe('kinloom-digest-run_42-chunk-0');
    expect(outcomes).toEqual([
      { email: 'alice@example.org', ok: true, messageId: 're_msg_1' },
      { email: 'bob@example.org', ok: true, messageId: 're_msg_2' },
    ]);
  });

  it('retries 429 with backoff and classifies 422 as permanent suppression without retrying', async () => {
    let attempts = 0;
    const fetch429Then200 = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response('rate limited', { status: 429 });
      }
      return new Response(JSON.stringify({ data: [{ id: 're_retry_ok' }] }), { status: 200 });
    });

    const okAfterRetry = await sendResendEmailBatch({
      apiKey: 're_test_123456',
      runId: 'run_43',
      chunkIndex: 0,
      items: [
        {
          to: 'alice@example.org',
          from: 'updates@archive.example.org',
          subject: 'Weekly Updates',
          html: '<p>Hi</p>',
          text: 'Hi',
        },
      ],
      fetchImpl: fetch429Then200 as unknown as typeof fetch,
      sleepImpl: async () => {},
    });
    expect(attempts).toBe(2);
    expect(okAfterRetry[0]?.ok).toBe(true);

    const fetch422 = vi.fn(
      async () => new Response('E_RECIPIENT_SUPPRESSED for alice@example.org', { status: 422 })
    );
    const suppressed = await sendResendEmailBatch({
      apiKey: 're_test_123456',
      runId: 'run_44',
      chunkIndex: 0,
      items: [
        {
          to: 'alice@example.org',
          from: 'updates@archive.example.org',
          subject: 'Weekly Updates',
          html: '<p>Hi</p>',
          text: 'Hi',
        },
      ],
      fetchImpl: fetch422 as unknown as typeof fetch,
      sleepImpl: async () => {},
    });
    expect(fetch422).toHaveBeenCalledTimes(1);
    expect(suppressed[0]?.ok).toBe(false);
    expect(suppressed[0]?.permanent).toBe(true);
    expect(suppressed[0]?.suppress).toBe(true);
    expect(suppressed[0]?.errorMessage).not.toContain('alice@example.org');
  });

  it('verifies Svix webhooks, enforces 404/413/300s skew, and extracts bounce/complaint emails', async () => {
    const secretB64 = btoa('super-secret-svix-key-2026');
    const secret = `whsec_${secretB64}`;
    const now = 1_796_000_000;
    const rawBody = JSON.stringify({
      type: 'email.bounced',
      data: { to: ['Bounced@Example.org'] },
    });
    const sig = await signSvix(secretB64, 'msg_1', String(now), rawBody);

    // 404 when secret unset
    const unconfigured = await verifyResendWebhook({
      secret: null,
      rawBody,
      svixId: 'msg_1',
      svixTimestamp: String(now),
      svixSignature: sig,
      nowUnixSeconds: now,
    });
    expect(unconfigured).toEqual({ ok: false, status: 404, code: 'WEBHOOK_NOT_CONFIGURED' });

    // 413 when > 64 KB
    const tooLarge = await verifyResendWebhook({
      secret,
      rawBody: 'x'.repeat(MAX_RESEND_WEBHOOK_BODY_BYTES + 1),
      svixId: 'msg_1',
      svixTimestamp: String(now),
      svixSignature: sig,
      nowUnixSeconds: now,
    });
    expect(tooLarge).toEqual({ ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE' });

    // 401 when timestamp skew > 300s
    const stale = await verifyResendWebhook({
      secret,
      rawBody,
      svixId: 'msg_1',
      svixTimestamp: String(now - 301),
      svixSignature: sig,
      nowUnixSeconds: now,
    });
    expect(stale).toEqual({ ok: false, status: 401, code: 'EXPIRED_TIMESTAMP' });

    // Valid bounce event
    const valid = await verifyResendWebhook({
      secret,
      rawBody,
      svixId: 'msg_1',
      svixTimestamp: String(now),
      svixSignature: sig,
      nowUnixSeconds: now,
    });
    expect(valid).toEqual({
      ok: true,
      suppression: {
        eventType: 'email.bounced',
        reason: 'hard_bounce',
        emails: ['bounced@example.org'],
      },
    });
  });

  it('validates bare addr-spec emails and scrubs secrets/PII from error strings', () => {
    expect(isValidBareEmailAddress('updates@archive.example.org')).toBe(true);
    expect(isValidBareEmailAddress('Bad <updates@archive.example.org>')).toBe(false);
    expect(isValidBareEmailAddress('updates@archive.example.org\r\nBcc: evil@x.org')).toBe(false);

    const scrubbed = sanitizeDigestError(
      'Failed for alice@example.org with Bearer sk_live_abc123 and re_secret_987654321'
    );
    expect(scrubbed).not.toContain('alice@example.org');
    expect(scrubbed).not.toContain('sk_live_abc123');
    expect(scrubbed).not.toContain('re_secret_987654321');
    expect(scrubbed.length).toBeLessThanOrEqual(200);
  });

  it('passes an AbortSignal timeout and bounds/cancels large error response streams', async () => {
    let seenSignal: AbortSignal | null | undefined;
    let chunksPulled = 0;
    let cancelled = false;
    const hugeErrorStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled > 200) {
          controller.close();
          return;
        }
        controller.enqueue(new TextEncoder().encode('X'.repeat(2048)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchMock = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      seenSignal = init?.signal;
      return new Response(hugeErrorStream, { status: 400 });
    });

    const outcomes = await sendResendEmailBatch({
      apiKey: 're_test_secret_123456',
      runId: 'run_45',
      chunkIndex: 0,
      timeoutMs: 5_000,
      items: [
        {
          to: 'alice@example.org',
          from: 'updates@archive.example.org',
          subject: 'Weekly Updates',
          html: '<p>Hi</p>',
          text: 'Hi',
        },
      ],
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async () => {},
    });

    expect(seenSignal).toBeInstanceOf(AbortSignal);
    expect(cancelled).toBe(true);
    expect(chunksPulled).toBeLessThan(10);
    expect(outcomes[0]?.ok).toBe(false);
    expect(outcomes[0]?.errorCode).toBe('RESEND_HTTP_400');
  });
});
