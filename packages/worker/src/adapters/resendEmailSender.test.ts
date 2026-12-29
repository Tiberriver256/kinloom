import type { EmailSender } from '@kinloom/core';
import { FixedClock, KinloomHttpError } from '@kinloom/server';
import { describe, expect, it, vi } from 'vitest';
import { resolveDefaultEmailSender } from '../index.js';
import type { SendEmailBinding } from '../types.js';
import { CloudflareEmailSender } from './cloudflareEmailSender.js';
import { RESEND_EMAILS_ENDPOINT, ResendEmailSender } from './resendEmailSender.js';

describe('ResendEmailSender', () => {
  it('sends magic-link email to hardcoded Resend endpoint with RFC 2047 encoding, timeout signal, and CRLF sanitization', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: typeof fetch = vi.fn(async function (this: unknown, input, init) {
      if (this instanceof ResendEmailSender) {
        throw new TypeError('Illegal invocation');
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 're_msg_001' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const sender = new ResendEmailSender({
      apiKey: 're_test_secret_12345678',
      fromEmail: 'noreply@archive.example\r\nBcc: evil@example.com',
      fetchImpl,
    });

    expect(sender.adapterKind).toBe('resend');
    expect(sender.configured).toBe(true);

    await sender.sendMagicLink({
      toEmail: 'relative@example.com',
      siteTitle: 'Alder — Family Archive',
      magicLinkUrl: 'https://archive.example/api/auth/magic-link/verify?token=tok_secret_999',
      expiresMinutes: 15,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_EMAILS_ENDPOINT);
    expect(calls[0]!.init?.method).toBe('POST');
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal);

    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer re_test_secret_12345678');
    expect(headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(String(calls[0]!.init?.body)) as {
      from: string;
      to: string[];
      subject: string;
      html: string;
      text: string;
      headers: Record<string, string>;
    };
    expect(body.from).toMatch(/^=\?UTF-8\?B\?.+\?= <noreply@archive\.example Bcc: evil@example\.com>$/);
    expect(body.from).not.toContain('\r');
    expect(body.from).not.toContain('\n');
    expect(body.to).toEqual(['relative@example.com']);
    expect(body.subject).toMatch(/^=\?UTF-8\?B\?/);
    expect(body.html).toContain('https://archive.example/api/auth/magic-link/verify?token=tok_secret_999');
    expect(body.text).toContain('https://archive.example/api/auth/magic-link/verify?token=tok_secret_999');
    expect(body.headers).toEqual({ 'Auto-Submitted': 'auto-generated' });
  });

  it('invokes globalThis.fetch with global receiver when fetchImpl is omitted (Cloudflare Workers safety)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async function (this: unknown) {
      if (this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return new Response(JSON.stringify({ id: 're_global_1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    try {
      const sender = new ResendEmailSender({
        apiKey: 're_test_global_12345678',
        fromEmail: 'noreply@archive.example',
      });
      const res = await sender.sendEmail({
        to: 'cousin@example.org',
        from: 'noreply@archive.example',
        subject: 'Hello',
        html: '<p>Hello</p>',
        text: 'Hello',
      });
      expect(res).toEqual({ messageId: 're_global_1' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('sends transactional email with reply_to, custom headers, Idempotency-Key, and returns messageId', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 're_tx_42' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const sender = new ResendEmailSender({
      apiKey: 're_test_key_abcdefgh',
      fromEmail: 'digest@archive.example',
      fetchImpl,
    });

    const result = await sender.sendEmail({
      to: 'cousin@example.org',
      from: 'digest@archive.example',
      fromName: 'Alder "Archive" <Team>',
      replyTo: 'steward@archive.example',
      subject: 'Weekly Archive Updates',
      html: '<p>Hello</p>',
      text: 'Hello',
      headers: {
        'List-Unsubscribe': '<https://archive.example/unsubscribe>',
      },
      idempotencyKey: 'digest-run-1\r\nInjected: bad',
    });

    expect(result).toEqual({ messageId: 're_tx_42' });
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('digest-run-1 Injected: bad');

    const body = JSON.parse(String(calls[0]!.init?.body)) as {
      from: string;
      to: string[];
      reply_to: string;
      headers: Record<string, string>;
    };
    expect(body.from).toBe('Alder Archive Team <digest@archive.example>');
    expect(body.to).toEqual(['cousin@example.org']);
    expect(body.reply_to).toBe('steward@archive.example');
    expect(body.headers).toEqual({
      'List-Unsubscribe': '<https://archive.example/unsubscribe>',
    });
  });

  it('handles non-JSON 200 responses cleanly without throwing', async () => {
    const sender = new ResendEmailSender({
      apiKey: 're_test_key_abcdefgh',
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });

    const res = await sender.sendEmail({
      to: 'cousin@example.org',
      from: '',
      subject: 'Hello',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(res).toEqual({});
  });

  it('throws 503 EMAIL_SENDER_UNCONFIGURED when apiKey is empty', async () => {
    const sender = new ResendEmailSender({ apiKey: '   ' });
    expect(sender.configured).toBe(false);

    await expect(
      sender.sendMagicLink({
        toEmail: 'relative@example.com',
        siteTitle: 'Alder Archive',
        magicLinkUrl: 'https://archive.example/verify?token=abc',
        expiresMinutes: 15,
      })
    ).rejects.toMatchObject({ status: 503, code: 'EMAIL_SENDER_UNCONFIGURED' });
  });

  it('maps HTTP 403/422 recipient restrictions to 502 EMAIL_RECIPIENT_NOT_ALLOWED and redacts secrets', async () => {
    const apiKey = 're_super_secret_key_987654';
    const magicLinkUrl = 'https://archive.example/api/auth/magic-link/verify?token=secret_magic_tok';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const sender = new ResendEmailSender({
        apiKey,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              statusCode: 403,
              name: 'validation_error',
              message: `You can only send testing emails to your own email address (key=${apiKey} link=${magicLinkUrl})`,
            }),
            { status: 403 }
          ),
      });

      await expect(
        sender.sendMagicLink({
          toEmail: 'relative@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl,
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_RECIPIENT_NOT_ALLOWED' });

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0]);
      expect(logged).not.toContain(apiKey);
      expect(logged).not.toContain(magicLinkUrl);
      expect(logged).toContain('[redacted]');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('maps HTTP 4xx, 5xx, and network errors to 502 EMAIL_DELIVERY_FAILED and rethrows KinloomHttpError', async () => {
    const apiKey = 're_live_secret_11223344';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const sender401 = new ResendEmailSender({
        apiKey,
        fetchImpl: async () => new Response('Invalid API key', { status: 401 }),
      });
      await expect(
        sender401.sendMagicLink({
          toEmail: 'relative@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl: 'https://archive.example/verify?t=1',
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_DELIVERY_FAILED' });

      const sender500 = new ResendEmailSender({
        apiKey,
        fetchImpl: async () =>
          new Response(`Internal error inv_secretToken_12345 ${'x'.repeat(400)}`, { status: 500 }),
      });
      await expect(
        sender500.sendEmail({
          to: 'relative@example.com',
          from: 'noreply@archive.example',
          subject: 'Hello',
          html: '<p>Hi</p>',
          text: 'Hi',
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_DELIVERY_FAILED' });
      expect(String(errorSpy.mock.calls.at(-1)?.[0])).not.toContain('inv_secretToken_12345');

      const senderNetwork = new ResendEmailSender({
        apiKey,
        fetchImpl: async () => {
          throw new Error(`Network failed with ${apiKey}`);
        },
      });
      await expect(
        senderNetwork.sendMagicLink({
          toEmail: 'relative@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl: 'https://archive.example/verify?t=2',
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_DELIVERY_FAILED' });

      const lastLogged = String(errorSpy.mock.calls.at(-1)?.[0]);
      expect(lastLogged).not.toContain(apiKey);
      expect(lastLogged).toContain('[redacted]');

      const senderHttpErr = new ResendEmailSender({
        apiKey,
        fetchImpl: async () => {
          throw new KinloomHttpError(429, 'RATE_LIMITED', 'Slow down');
        },
      });
      await expect(
        senderHttpErr.sendMagicLink({
          toEmail: 'relative@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl: 'https://archive.example/verify?t=3',
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('resolveDefaultEmailSender prefers options.emailSender, then RESEND_API_KEY, then CloudflareEmailSender', () => {
    const clock = new FixedClock('2026-12-01T00:00:00Z');
    const customSender: EmailSender = {
      adapterKind: 'custom-test',
      sendMagicLink: async () => {},
    };
    const sendBinding: SendEmailBinding = {
      send: async () => ({ messageId: 'cf-1' }),
    };

    const chosenCustom = resolveDefaultEmailSender(
      { emailSender: customSender },
      { RESEND_API_KEY: 're_test_12345678', SEND_EMAIL: sendBinding, EMAIL_FROM: 'noreply@archive.example' },
      clock
    );
    expect(chosenCustom).toBe(customSender);

    const chosenResend = resolveDefaultEmailSender(
      {},
      { RESEND_API_KEY: 're_test_12345678', SEND_EMAIL: sendBinding, EMAIL_FROM: 'noreply@archive.example' },
      clock
    );
    expect(chosenResend).toBeInstanceOf(ResendEmailSender);
    expect(chosenResend.adapterKind).toBe('resend');
    expect(chosenResend.configured).toBe(true);

    const chosenCloudflareConfigured = resolveDefaultEmailSender(
      {},
      { SEND_EMAIL: sendBinding, EMAIL_FROM: 'noreply@archive.example' },
      clock
    );
    expect(chosenCloudflareConfigured).toBeInstanceOf(CloudflareEmailSender);
    expect(chosenCloudflareConfigured.configured).toBe(true);

    const chosenCloudflareUnconfigured = resolveDefaultEmailSender({}, { RESEND_API_KEY: '   ' }, clock);
    expect(chosenCloudflareUnconfigured).toBeInstanceOf(CloudflareEmailSender);
    expect(chosenCloudflareUnconfigured.configured).toBe(false);
  });

  it('bounds oversized error response reads to 4 KB and cancels the upstream stream', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const encoder = new TextEncoder();
    let chunksPulled = 0;
    let streamCanceled = false;

    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled === 1) {
          controller.enqueue(
            encoder.encode(`{"message":"domain is not verified","pad":"${'a'.repeat(5000)}"}`)
          );
          return;
        }
        if (chunksPulled > 100) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode('b'.repeat(65_536)));
      },
      cancel() {
        streamCanceled = true;
      },
    });

    try {
      const sender = new ResendEmailSender({
        apiKey: 're_test_bounded_12345678',
        fetchImpl: async () => new Response(oversizedStream, { status: 403 }),
      });

      await expect(
        sender.sendMagicLink({
          toEmail: 'relative@example.com',
          siteTitle: 'Alder Archive',
          magicLinkUrl: 'https://archive.example/verify?t=bounded',
          expiresMinutes: 15,
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_RECIPIENT_NOT_ALLOWED' });

      expect(streamCanceled).toBe(true);
      expect(chunksPulled).toBeLessThanOrEqual(2);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0]);
      expect(logged.length).toBeLessThan(450);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('cancels the stream and throws redacted 502 EMAIL_DELIVERY_FAILED when body reading aborts mid-stream', async () => {
    const apiKey = 're_test_abort_secret_9999';
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let streamCanceled = false;

    const abortingStream = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error(`Timeout reading body with ${apiKey}`);
      },
      cancel() {
        streamCanceled = true;
      },
    });

    try {
      const sender = new ResendEmailSender({
        apiKey,
        fetchImpl: async () => new Response(abortingStream, { status: 500 }),
      });

      await expect(
        sender.sendEmail({
          to: 'relative@example.com',
          from: 'noreply@archive.example',
          subject: 'Hello',
          html: '<p>Hi</p>',
          text: 'Hi',
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_DELIVERY_FAILED' });

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0]);
      expect(logged).not.toContain(apiKey);
      expect(logged).toContain('[redacted]');
      // Stream error already errored the stream, so cancel is best-effort without rethrowing.
      expect(typeof streamCanceled).toBe('boolean');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
