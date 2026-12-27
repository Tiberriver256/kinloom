import { describe, expect, it, vi } from 'vitest';
import type { SendEmailBinding, SendEmailMessageBuilder } from '../types.js';
import {
  buildTransactionalEmailMessage,
  CloudflareEmailSender,
  encodeRfc2047Base64,
} from './cloudflareEmailSender.js';

function decodeRfc2047Base64(encoded: string): string {
  const words = encoded.split(' ');
  const chunks: Uint8Array[] = [];
  for (const word of words) {
    const match = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/.exec(word);
    expect(match).not.toBeNull();
    const binary = atob(match![1]!);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    chunks.push(bytes);
  }
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(merged);
}

describe('CloudflareEmailSender.sendEmail and RFC 2047 encoding', () => {
  it('leaves pure ASCII headers untouched while stripping control characters', () => {
    expect(encodeRfc2047Base64('Weekly Archive Updates')).toBe('Weekly Archive Updates');
    expect(encodeRfc2047Base64('Line 1\r\nBcc: evil@example.com')).toBe('Line 1 Bcc: evil@example.com');
  });

  it('encodes non-ASCII Subject and From display names with RFC 2047 Base64 without splitting UTF-8 codepoints', () => {
    const emDashSubject = 'Alder Family Archive — Weekly Updates (José’s Notes)';
    const encodedShort = encodeRfc2047Base64(emDashSubject);
    expect(encodedShort.startsWith('=?UTF-8?B?')).toBe(true);
    expect(encodedShort.endsWith('?=')).toBe(true);
    expect(decodeRfc2047Base64(encodedShort)).toBe(emDashSubject);

    const longMultibyte = '家族の記録 — 毎週のお知らせ — René & François — 🌿📖✨ '.repeat(4).trim();
    const encodedLong = encodeRfc2047Base64(longMultibyte);
    const parts = encodedLong.split(' ');
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(75);
      expect(part).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    }
    expect(decodeRfc2047Base64(encodedLong)).toBe(longMultibyte);
  });

  it('sends transactional email with RFC 2047 encoding, Reply-To, and List-Unsubscribe headers', async () => {
    const sentPayloads: SendEmailMessageBuilder[] = [];
    const binding: SendEmailBinding = {
      send: vi.fn(async (msg: SendEmailMessageBuilder) => {
        sentPayloads.push(msg);
        return { messageId: 'cf-msg-12345' };
      }),
    };

    const sender = new CloudflareEmailSender({
      binding,
      fromEmail: 'digest@alder.example.test',
    });
    expect(sender.configured).toBe(true);

    const result = await sender.sendEmail({
      to: 'cousin@example.test',
      from: 'digest@alder.example.test',
      fromName: 'Alder — Family Archive',
      replyTo: 'steward@alder.example.test',
      subject: 'Weekly Updates — Dec 5, 2026',
      html: '<p>Hello family</p>',
      text: 'Hello family',
      headers: {
        'List-Unsubscribe': '<https://alder.example.test/api/plugins/weekly-digest/unsubscribe?token=abc>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      idempotencyKey: 'kinloom-digest-run1-chunk0',
    });

    expect(result).toEqual({ messageId: 'cf-msg-12345' });
    expect(sentPayloads).toHaveLength(1);
    const payload = sentPayloads[0]!;
    expect(payload.to).toBe('cousin@example.test');
    expect(payload.replyTo).toBe('steward@alder.example.test');
    expect(typeof payload.from).toBe('object');
    const fromObj = payload.from as { email: string; name: string };
    expect(fromObj.email).toBe('digest@alder.example.test');
    expect(fromObj.name).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeRfc2047Base64(fromObj.name)).toBe('Alder — Family Archive');
    expect(payload.subject).toMatch(/^=\?UTF-8\?B\?/);
    expect(decodeRfc2047Base64(payload.subject)).toBe('Weekly Updates — Dec 5, 2026');
    expect(payload.headers).toEqual({
      'List-Unsubscribe': '<https://alder.example.test/api/plugins/weekly-digest/unsubscribe?token=abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('omits optional fields cleanly and handles unconfigured binding and delivery errors', async () => {
    const bare = buildTransactionalEmailMessage({
      to: 'reader@example.test',
      from: 'digest@alder.example.test',
      subject: 'Plain ASCII Subject',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(bare.from).toBe('digest@alder.example.test');
    expect(bare.subject).toBe('Plain ASCII Subject');
    expect('replyTo' in bare).toBe(false);
    expect('headers' in bare).toBe(false);

    const unconfigured = new CloudflareEmailSender();
    expect(unconfigured.configured).toBe(false);
    await expect(
      unconfigured.sendEmail({
        to: 'reader@example.test',
        from: 'digest@alder.example.test',
        subject: 'Hi',
        html: '<p>Hi</p>',
        text: 'Hi',
      })
    ).rejects.toMatchObject({ status: 503, code: 'EMAIL_SENDER_UNCONFIGURED' });

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const suppressedSender = new CloudflareEmailSender({
        binding: {
          send: async () => {
            const err = Object.assign(
              new Error('Suppressed recipient secret-person@example.test token inv_secretToken_98765'),
              {
                code: 'E_RECIPIENT_SUPPRESSED',
              }
            );
            throw err;
          },
        },
      });
      await expect(
        suppressedSender.sendEmail({
          to: 'secret-person@example.test',
          from: 'digest@alder.example.test',
          subject: 'Hi',
          html: '<p>Hi</p>',
          text: 'Hi',
        })
      ).rejects.toMatchObject({ status: 502, code: 'EMAIL_RECIPIENT_NOT_ALLOWED' });

      expect(errorSpy).toHaveBeenCalled();
      expect(String(errorSpy.mock.calls[0]?.[0])).not.toContain('secret-person@example.test');
      expect(String(errorSpy.mock.calls[0]?.[0])).not.toContain('inv_secretToken_98765');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
