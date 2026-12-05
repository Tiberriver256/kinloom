import { createHmac } from 'node:crypto';
import { type EmailSender, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createInMemoryServerPorts,
  createKinloomServer,
  getSessionCookieName,
  signSessionToken,
} from '../index.js';
import { createSyntheticHistoricalPerson } from '../testing/adapterContractSuite.js';
import { InMemoryWeeklyDigestStore } from './weeklyDigest/store.js';
import { createWeeklyDigestPlugin, WEEKLY_DIGEST_PLUGIN_ID } from './weeklyDigestPlugin.js';

const ORIGIN = 'https://archive.example.org';
const SESSION_SECRET = 'test-session-secret-for-weekly-digest-plugin-at-least-32-chars';
const WEBHOOK_SECRET = `whsec_${Buffer.from('0123456789abcdef0123456789abcdef').toString('base64')}`;
const HMAC_SECRET = 'digest-hmac-secret-at-least-32-characters-long';

function makeSvixSignature(secret: string, id: string, timestamp: string, rawBody: string): string {
  const keyBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const sig = createHmac('sha256', keyBytes).update(`${id}.${timestamp}.${rawBody}`).digest('base64');
  return `v1,${sig}`;
}

async function setupHarness(
  opts: {
    provider?: 'resend' | 'cloudflare_email';
    enabled?: boolean;
    siteOrigin?: string;
    withChanges?: boolean;
  } = {}
) {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'The Jones Family Archive',
      familyName: 'Jones Family',
      gedcomSourceName: 'JONES_DIGEST_TEST',
    },
  });
  const basePorts = createInMemoryServerPorts(siteConfig, {
    initialIso: '2026-12-06T14:00:00.000Z',
  });
  const clock = basePorts.clock;
  const repository = basePorts.repository;
  const bundleCache = basePorts.bundleCache;
  const mediaStore = basePorts.mediaStore;
  const pluginSettingsStore = basePorts.pluginSettingsStore!;
  const store = new InMemoryWeeklyDigestStore();

  await repository.upsertUser({
    email: 'admin@archive.example.org',
    display_name: 'Archive Admin',
    role: 'admin',
    added_by: 'bootstrap',
    added_at: clock.nowIso(),
    last_login_at: null,
  });
  await repository.upsertUser({
    email: 'member@archive.example.org',
    display_name: 'Alice Member',
    role: 'editor',
    added_by: 'admin@archive.example.org',
    added_at: clock.nowIso(),
    last_login_at: null,
  });

  await pluginSettingsStore.savePluginSettings({
    pluginId: WEEKLY_DIGEST_PLUGIN_ID,
    values: {
      enabled: opts.enabled ?? true,
      delivery_provider: opts.provider ?? 'resend',
      schedule_timezone: 'America/New_York',
      schedule_day_local: 'sunday',
      schedule_hour_local: 9,
      from_name: 'The Jones Family Archive',
      from_email: 'updates@archive.example.org',
    },
    secretMutations: [
      { key: 'resend_api_key', action: 'set', value: 're_test_key_123456' },
      { key: 'resend_webhook_secret', action: 'set', value: WEBHOOK_SECRET },
      { key: 'unsubscribe_hmac_secret', action: 'set', value: HMAC_SECRET },
    ],
    updatedBy: 'admin@archive.example.org',
    updatedAt: clock.nowIso(),
  });

  const sentEmails: Array<{ to: string; subject: string }> = [];
  const emailSender: EmailSender = {
    sendMagicLink: async () => {},
    sendEmail: async (msg) => {
      sentEmails.push({ to: msg.to, subject: msg.subject });
      return { sent: true, messageId: `cf_msg_${sentEmails.length}` };
    },
  };

  const resendRequests: Array<{ url: string; body: unknown }> = [];
  const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    resendRequests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ data: [{ id: 're_msg_1' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });

  const plugin = createWeeklyDigestPlugin({
    siteOrigin: opts.siteOrigin ?? ORIGIN,
    resendApiKey: 're_test_key_123456',
    resendWebhookSecret: WEBHOOK_SECRET,
    storeOverride: store,
    fetchImpl,
    sleepImpl: async () => {},
  });

  const server = createKinloomServer({
    siteConfig,
    mode: 'private',
    sessionSecret: SESSION_SECRET,
    ports: {
      repository,
      bundleCache,
      mediaStore,
      emailSender,
      clock,
      pluginSettingsStore,
      plugins: [plugin],
    },
  });

  const adminToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'admin@archive.example.org',
      display_name: 'Archive Admin',
      role: 'admin',
    },
  });
  const memberToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'member@archive.example.org',
      display_name: 'Alice Member',
      role: 'editor',
    },
  });

  const cookieName = getSessionCookieName(true);
  const adminHeaders = { cookie: `${cookieName}=${adminToken}`, origin: ORIGIN };
  const memberHeaders = { cookie: `${cookieName}=${memberToken}`, origin: ORIGIN };

  if (opts.withChanges !== false) {
    const ancestor = createSyntheticHistoricalPerson({
      id: 'per_sidney_jones',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    });
    const seedRes = await server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json', 'X-Kinloom-Changeset-Version': '1' },
        body: JSON.stringify({
          batch_id: 'batch_digest_01',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Added Sidney Jones from 1900 Grand Rapids census',
          summary: 'addition: Added Sidney Jones from 1900 Grand Rapids census',
          include_in_digest: true,
          has_primary_source: true,
          patches: [{ action: 'create', entity_type: 'person', entity_id: ancestor.id, data: ancestor }],
        }),
      })
    );
    expect(seedRes.status).toBe(201);
  }

  return {
    clock,
    siteConfig,
    repository,
    pluginSettingsStore,
    store,
    plugin,
    server,
    sentEmails,
    resendRequests,
    adminHeaders,
    memberHeaders,
    emailSender,
    bundleCache,
    mediaStore,
  };
}

describe('kinloom-weekly-digest server plugin (all 9 routes + lifecycle hooks)', () => {
  it('handles preview, diagnostics, subscription opt-in/out, send-test, send-now, runs, unsubscribe/resubscribe, and webhook suppression', async () => {
    const h = await setupHarness({ provider: 'resend' });

    // 1. Admin diagnostics before any cron tick
    const diagRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/diagnostics`, { headers: h.adminHeaders })
    );
    expect(diagRes.status).toBe(200);
    const diagJson = (await diagRes.json()) as {
      enabled: boolean;
      cron_status: string;
      subscriber_count: number;
      warnings: string[];
    };
    expect(diagJson.enabled).toBe(true);
    expect(diagJson.cron_status).toBe('awaiting_first_tick');
    expect(diagJson.subscriber_count).toBe(0);

    // 2. Member subscription GET (default false) -> POST opt-in -> GET true
    const subGet1 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, { headers: h.memberHeaders })
    );
    expect(subGet1.status).toBe(200);
    expect((await subGet1.json()) as { subscribed: boolean }).toMatchObject({ subscribed: false });

    const subPostBad = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, {
        method: 'POST',
        headers: { ...h.memberHeaders, 'content-type': 'application/json' },
        body: 'not-json',
      })
    );
    expect(subPostBad.status).toBe(400);

    const subPost = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, {
        method: 'POST',
        headers: { ...h.memberHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ subscribed: true, consent_source: 'onboarding' }),
      })
    );
    expect(subPost.status).toBe(200);
    expect((await subPost.json()) as { subscribed: boolean }).toMatchObject({ subscribed: true });

    // 3. Admin preview
    const previewRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      subject: string;
      html: string;
      text: string;
      html_bytes: number;
    };
    expect(previewJson.html).toContain('Sidney Jones');
    expect(previewJson.html_bytes).toBeGreaterThan(0);

    // 4. Admin send-test via Resend
    const testRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: h.adminHeaders,
      })
    );
    expect(testRes.status).toBe(200);
    expect(h.resendRequests.length).toBe(1);

    // 5. Admin send-now force guard -> valid send-now -> cooldown 429 -> runs list
    const badForceRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: true }),
      })
    );
    expect(badForceRes.status).toBe(400);

    const sendNowRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: false }),
      })
    );
    expect(sendNowRes.status).toBe(200);
    const sendNowJson = (await sendNowRes.json()) as { sent_count: number; status: string };
    expect(sendNowJson.sent_count).toBe(1);
    expect(sendNowJson.status).toBe('sent');

    const cooldownRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(cooldownRes.status).toBe(429);

    const runsRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/runs`, { headers: h.adminHeaders })
    );
    expect(runsRes.status).toBe(200);
    const runsJson = (await runsRes.json()) as { runs: Array<{ run_id: string }> };
    expect(runsJson.runs.length).toBe(1);

    // 6. Public GET & POST unsubscribe + POST resubscribe + replay 409
    const badGetUnsub = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=bad`)
    );
    expect(badGetUnsub.status).toBe(400);

    // Extract the real signed unsubscribe token generated by send-now
    const sentPayload = JSON.stringify(h.resendRequests[1]?.body ?? '');
    const tokenMatch = /unsubscribe\?token=([^"&\\\s>]+)/.exec(sentPayload);
    expect(tokenMatch?.[1]).toBeTruthy();
    const unsubToken = decodeURIComponent(tokenMatch![1]!);
    const goodGetUnsub = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`)
    );
    expect(goodGetUnsub.status).toBe(200);
    expect(await goodGetUnsub.text()).toContain('Confirm Unsubscribe');

    const postUnsub = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      })
    );
    expect(postUnsub.status).toBe(200);
    const unsubBody = (await postUnsub.json()) as { unsubscribed: boolean; resubscribe_token: string };
    expect(unsubBody.unsubscribed).toBe(true);

    const resubRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: unsubBody.resubscribe_token }),
      })
    );
    expect(resubRes.status).toBe(200);

    const replayResub = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: unsubBody.resubscribe_token }),
      })
    );
    expect(replayResub.status).toBe(409);

    // 7. Resend Svix webhook hard-bounce suppression
    const rawWebhook = JSON.stringify({
      type: 'email.bounced',
      data: { to: ['member@archive.example.org'], bounce: { type: 'Permanent' } },
    });
    const ts = String(Math.floor(h.clock.now().getTime() / 1000));
    const svixId = 'msg_svix_test_1';
    const svixSig = makeSvixSignature(WEBHOOK_SECRET, svixId, ts, rawWebhook);
    const webhookRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': ts,
          'svix-signature': svixSig,
        },
        body: rawWebhook,
      })
    );
    expect(webhookRes.status).toBe(200);
    expect((await webhookRes.json()) as { suppressed: number }).toMatchObject({ suppressed: 1 });
    const suppressedRow = await h.store.getSubscriber('member@archive.example.org');
    expect(suppressedRow?.suppressed_at).not.toBeNull();

    // 8. Invalid webhook signature returns 401
    const badWebhook = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/webhooks/resend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: rawWebhook,
      })
    );
    expect(badWebhook.status).toBe(401);
  });

  it('exercises cloudflare_email send-test, onScheduled due send, and onUserDeleted cleanup', async () => {
    const h = await setupHarness({ provider: 'cloudflare_email' });

    await h.store.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: h.clock.nowIso(),
    });

    const testRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: h.adminHeaders,
      })
    );
    expect(testRes.status).toBe(200);
    expect(h.sentEmails.length).toBe(1);

    // Invoke onScheduled on Sunday 09:00 America/New_York -> sends digest to opted-in member
    await h.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: h.clock.now().getTime(),
      siteConfig: h.siteConfig,
      mode: 'private',
      ports: {
        repository: h.repository,
        bundleCache: h.bundleCache,
        mediaStore: h.mediaStore,
        emailSender: h.emailSender,
        clock: h.clock,
        pluginSettingsStore: h.pluginSettingsStore,
      },
    });
    expect(h.sentEmails.length).toBe(2);

    // Second tick in same week skips already-sent week and records cron state
    await h.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: h.clock.now().getTime() + 3600_000,
      siteConfig: h.siteConfig,
      mode: 'private',
      ports: {
        repository: h.repository,
        bundleCache: h.bundleCache,
        mediaStore: h.mediaStore,
        emailSender: h.emailSender,
        clock: h.clock,
        pluginSettingsStore: h.pluginSettingsStore,
      },
    });
    expect(h.sentEmails.length).toBe(2);
    const cronState = await h.store.getCronState();
    expect(cronState?.last_cron_expr).toBe('0 * * * *');

    // onUserDeleted scrubs subscriber row
    await h.plugin.onUserDeleted?.({
      email: 'member@archive.example.org',
      deletedAt: h.clock.nowIso(),
    });
    expect(await h.store.getSubscriber('member@archive.example.org')).toBeNull();
  });
});
