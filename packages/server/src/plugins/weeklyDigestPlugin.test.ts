import { createHmac } from 'node:crypto';
import {
  type ArchiveBundle,
  asRevisionId,
  type BundleCache,
  compileArchive,
  type EmailSender,
  parseKinloomConfig,
} from '@kinloom/core';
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

vi.mock('@kinloom/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@kinloom/core')>();
  return {
    ...actual,
    compileArchive: vi.fn(actual.compileArchive),
  };
});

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
    mode?: 'private' | 'public';
    siteTitle?: string;
  } = {}
) {
  const siteConfig = parseKinloomConfig({
    site: {
      title: opts.siteTitle ?? 'The Jones Family Archive',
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
    mode: opts.mode ?? 'private',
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

  it('reports getStatus states (disabled, degraded origin, degraded missing key, active) and requires pluginDb without storeOverride', async () => {
    const hDisabled = await setupHarness({ enabled: false });
    expect(
      await hDisabled.plugin.getStatus?.({
        siteConfig: hDisabled.siteConfig,
        mode: 'private',
        ports: {
          repository: hDisabled.repository,
          bundleCache: hDisabled.bundleCache,
          mediaStore: hDisabled.mediaStore,
          emailSender: hDisabled.emailSender,
          clock: hDisabled.clock,
          pluginSettingsStore: hDisabled.pluginSettingsStore,
        },
      })
    ).toEqual({ status: 'disabled', summary: 'Weekly updates email is off.' });

    const hBadOrigin = await setupHarness({ siteOrigin: 'http://localhost:8787' });
    expect(
      await hBadOrigin.plugin.getStatus?.({
        siteConfig: hBadOrigin.siteConfig,
        mode: 'private',
        ports: {
          repository: hBadOrigin.repository,
          bundleCache: hBadOrigin.bundleCache,
          mediaStore: hBadOrigin.mediaStore,
          emailSender: hBadOrigin.emailSender,
          clock: hBadOrigin.clock,
          pluginSettingsStore: hBadOrigin.pluginSettingsStore,
        },
      })
    ).toEqual({ status: 'degraded', summary: 'SITE_ORIGIN must be a valid public HTTPS URL.' });

    // Missing Resend API key degrades status
    const barePlugin = createWeeklyDigestPlugin({ siteOrigin: ORIGIN });
    const hNoKey = await setupHarness({ provider: 'resend' });
    await hNoKey.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: { enabled: true, delivery_provider: 'resend' },
      secretMutations: [{ key: 'resend_api_key', action: 'clear' }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: hNoKey.clock.nowIso(),
    });
    expect(
      await barePlugin.getStatus?.({
        siteConfig: hNoKey.siteConfig,
        mode: 'private',
        ports: {
          repository: hNoKey.repository,
          bundleCache: hNoKey.bundleCache,
          mediaStore: hNoKey.mediaStore,
          emailSender: hNoKey.emailSender,
          clock: hNoKey.clock,
          pluginSettingsStore: hNoKey.pluginSettingsStore,
        },
      })
    ).toEqual({ status: 'degraded', summary: 'Resend API key is not configured.' });

    // Active status with configured key
    const hActive = await setupHarness({ provider: 'resend' });
    expect(
      await hActive.plugin.getStatus?.({
        siteConfig: hActive.siteConfig,
        mode: 'private',
        ports: {
          repository: hActive.repository,
          bundleCache: hActive.bundleCache,
          mediaStore: hActive.mediaStore,
          emailSender: hActive.emailSender,
          clock: hActive.clock,
          pluginSettingsStore: hActive.pluginSettingsStore,
        },
      })
    ).toEqual({ status: 'active', summary: 'Active (resend).' });

    // onUserDeleted is a safe no-op when neither pluginDb nor storeOverride is provided
    await expect(
      barePlugin.onUserDeleted?.({ email: 'alex@example.com', deletedAt: hActive.clock.nowIso() })
    ).resolves.toBeUndefined();
  });

  it('covers onScheduled branches: disabled, misconfigured origin, active run resume, not due, empty digest, and zero recipients', async () => {
    const hDisabled = await setupHarness({ enabled: false });
    await hDisabled.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hDisabled.clock.now().getTime(),
      siteConfig: hDisabled.siteConfig,
      mode: 'private',
      ports: {
        repository: hDisabled.repository,
        bundleCache: hDisabled.bundleCache,
        mediaStore: hDisabled.mediaStore,
        emailSender: hDisabled.emailSender,
        clock: hDisabled.clock,
        pluginSettingsStore: hDisabled.pluginSettingsStore,
      },
    });
    expect(await hDisabled.store.getCronState()).toBeNull();

    // Misconfigured siteOrigin records MISCONFIGURED_SITE_ORIGIN
    const hBadOrigin = await setupHarness({ siteOrigin: 'not-a-url' });
    await hBadOrigin.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hBadOrigin.clock.now().getTime(),
      siteConfig: hBadOrigin.siteConfig,
      mode: 'private',
      ports: {
        repository: hBadOrigin.repository,
        bundleCache: hBadOrigin.bundleCache,
        mediaStore: hBadOrigin.mediaStore,
        emailSender: hBadOrigin.emailSender,
        clock: hBadOrigin.clock,
        pluginSettingsStore: hBadOrigin.pluginSettingsStore,
      },
    });
    expect((await hBadOrigin.store.getCronState())?.last_skip_reason).toBe('MISCONFIGURED_SITE_ORIGIN');

    // Empty digest creates skipped_empty run
    const hEmpty = await setupHarness({ withChanges: false });
    await hEmpty.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hEmpty.clock.now().getTime(),
      siteConfig: hEmpty.siteConfig,
      mode: 'private',
      ports: {
        repository: hEmpty.repository,
        bundleCache: hEmpty.bundleCache,
        mediaStore: hEmpty.mediaStore,
        emailSender: hEmpty.emailSender,
        clock: hEmpty.clock,
        pluginSettingsStore: hEmpty.pluginSettingsStore,
      },
    });
    const emptyRuns = await hEmpty.store.listRecentRuns(5);
    expect(emptyRuns[0]?.status).toBe('skipped_empty');

    // Due with changes but 0 subscribed recipients creates no run
    const hNoSubs = await setupHarness({ withChanges: true });
    await hNoSubs.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hNoSubs.clock.now().getTime(),
      siteConfig: hNoSubs.siteConfig,
      mode: 'private',
      ports: {
        repository: hNoSubs.repository,
        bundleCache: hNoSubs.bundleCache,
        mediaStore: hNoSubs.mediaStore,
        emailSender: hNoSubs.emailSender,
        clock: hNoSubs.clock,
        pluginSettingsStore: hNoSubs.pluginSettingsStore,
      },
    });
    expect(await hNoSubs.store.listRecentRuns(5)).toEqual([]);

    // Active partial run gets resumed and cron state records resumed_active_run
    const hResume = await setupHarness({ provider: 'cloudflare_email' });
    await hResume.store.createRunWithDeliveries({
      run: {
        run_id: 'run_partial_resume',
        week_key: '2026-W49',
        trigger_kind: 'scheduled',
        triggered_by: 'cron',
        window_start: '2026-11-29T14:00:00.000Z',
        window_end: '2026-12-06T14:00:00.000Z',
        status: 'partial',
        lease_owner: null,
        lease_expires_at: null,
        last_heartbeat_at: hResume.clock.nowIso(),
        tick_count: 1,
        frozen_digest_json: JSON.stringify({
          subject: 'Weekly Update',
          htmlTemplate: '<p>{{UNSUBSCRIBE_URL}}</p>',
          textTemplate: '{{UNSUBSCRIBE_URL}}',
          includedBatchIds: ['batch_digest_01'],
        }),
        batch_count: 1,
        recipient_count: 1,
        sent_count: 0,
        failed_count: 0,
        excluded_summary_json: '{}',
        subject: 'Weekly Update',
        error_summary: null,
        started_at: hResume.clock.nowIso(),
        completed_at: null,
      },
      recipientEmails: ['member@archive.example.org'],
    });
    await hResume.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hResume.clock.now().getTime(),
      siteConfig: hResume.siteConfig,
      mode: 'private',
      ports: {
        repository: hResume.repository,
        bundleCache: hResume.bundleCache,
        mediaStore: hResume.mediaStore,
        emailSender: hResume.emailSender,
        clock: hResume.clock,
        pluginSettingsStore: hResume.pluginSettingsStore,
      },
    });
    expect((await hResume.store.getCronState())?.last_outcome).toBe('resumed_active_run');
    expect((await hResume.store.getRunById('run_partial_resume'))?.status).toBe('sent');

    // Outside schedule window records NOT_DUE
    const hNotDue = await setupHarness({ provider: 'resend' });
    await hNotDue.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        schedule_day_local: 'wednesday',
        schedule_hour_local: 9,
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example.org',
      updatedAt: hNotDue.clock.nowIso(),
    });
    await hNotDue.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hNotDue.clock.now().getTime(),
      siteConfig: hNotDue.siteConfig,
      mode: 'private',
      ports: {
        repository: hNotDue.repository,
        bundleCache: hNotDue.bundleCache,
        mediaStore: hNotDue.mediaStore,
        emailSender: hNotDue.emailSender,
        clock: hNotDue.clock,
        pluginSettingsStore: hNotDue.pluginSettingsStore,
      },
    });
    expect((await hNotDue.store.getCronState())?.last_skip_reason).toBe('NOT_DUE');
  });

  it('covers diagnostics warnings, send-test rate limit & missing provider config, send-now guards, unsubscribe rate limit, resubscribe guards, and non-suppression webhooks', async () => {
    // Diagnostics warnings: bad origin, invalid fromEmail, cloudflare multi-recipient, slow cron cadence
    const hWarn = await setupHarness({ provider: 'cloudflare_email', siteOrigin: 'http://localhost:3000' });
    await hWarn.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        from_email: 'not-an-email',
      },
      secretMutations: [],
      updatedBy: 'admin@archive.example.org',
      updatedAt: hWarn.clock.nowIso(),
    });
    await hWarn.store.upsertSubscriber({
      email: 'a@example.com',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: hWarn.clock.nowIso(),
    });
    await hWarn.store.upsertSubscriber({
      email: 'b@example.com',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: hWarn.clock.nowIso(),
    });
    await hWarn.store.upsertCronState({
      last_tick_at: hWarn.clock.nowIso(),
      last_cron_expr: '0 */3 * * *',
      observed_interval_minutes: 180,
      last_outcome: 'idle',
      last_skip_reason: 'NOT_DUE',
      next_scheduled_send_utc: null,
      updated_at: hWarn.clock.nowIso(),
    });
    const diagWarnRes = await hWarn.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/diagnostics`, { headers: hWarn.adminHeaders })
    );
    expect(diagWarnRes.status).toBe(200);
    const diagWarnJson = (await diagWarnRes.json()) as { cron_status: string; warnings: string[] };
    expect(diagWarnJson.cron_status).toBe('active');
    expect(diagWarnJson.warnings).toEqual([
      'MISCONFIGURED_SITE_ORIGIN',
      'INVALID_FROM_EMAIL',
      'SEND_EMAIL_MULTI_RECIPIENT_WARNING',
      'CRON_CADENCE_MISMATCH',
    ]);

    // send-now rejects bad SITE_ORIGIN with 400
    const badOriginSendNow = await hWarn.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...hWarn.adminHeaders, 'content-type': 'application/json' },
        body: 'invalid-json',
      })
    );
    expect(badOriginSendNow.status).toBe(400);

    // send-test rate limit (5 allowed, 6th returns 429)
    const hRate = await setupHarness({ provider: 'cloudflare_email' });
    for (let i = 0; i < 5; i += 1) {
      const r = await hRate.server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
          method: 'POST',
          headers: hRate.adminHeaders,
        })
      );
      expect(r.status).toBe(200);
    }
    const sixth = await hRate.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: hRate.adminHeaders,
      })
    );
    expect(sixth.status).toBe(429);

    // send-now when digest is empty returns skipped_empty, and when active run exists returns 409
    const hEmpty = await setupHarness({ withChanges: false });
    const emptySendNow = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...hEmpty.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: true, confirm_force: true }),
      })
    );
    expect(emptySendNow.status).toBe(200);
    expect((await emptySendNow.json()) as { status: string }).toMatchObject({ status: 'skipped_empty' });

    await hEmpty.store.createRunWithDeliveries({
      run: {
        run_id: 'run_active_block',
        week_key: '2026-W49',
        trigger_kind: 'manual',
        triggered_by: 'admin@archive.example.org',
        window_start: '2026-11-29T14:00:00.000Z',
        window_end: hEmpty.clock.nowIso(),
        status: 'running',
        lease_owner: 'worker-1',
        lease_expires_at: '2026-12-06T14:30:00.000Z',
        last_heartbeat_at: hEmpty.clock.nowIso(),
        tick_count: 1,
        frozen_digest_json: '{}',
        batch_count: 1,
        recipient_count: 1,
        sent_count: 0,
        failed_count: 0,
        excluded_summary_json: '{}',
        subject: 'Weekly Update',
        error_summary: null,
        started_at: hEmpty.clock.nowIso(),
        completed_at: null,
      },
      recipientEmails: ['member@archive.example.org'],
    });
    const conflictSendNow = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...hEmpty.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(conflictSendNow.status).toBe(409);

    // Unsubscribe POST invalid token -> 400 for 20 attempts, then 429 on 21st
    for (let i = 0; i < 20; i += 1) {
      const r = await hEmpty.server.fetch(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=invalid_tok`, {
          method: 'POST',
          headers: { 'cf-connecting-ip': '198.51.100.7' },
        })
      );
      expect(r.status).toBe(400);
    }
    const throttled = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=invalid_tok`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': '198.51.100.7' },
      })
    );
    expect(throttled.status).toBe(429);

    // Resubscribe invalid token -> 400
    const badResub = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: 'bad-json',
      })
    );
    expect(badResub.status).toBe(400);

    // Resubscribe suppressed subscriber -> 403 SUPPRESSED
    await hEmpty.store.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: false,
      consent_source: 'self_opt_in',
      nowIso: hEmpty.clock.nowIso(),
    });
    await hEmpty.store.suppressSubscriber('member@archive.example.org', 'hard_bounce', hEmpty.clock.nowIso());
    const { signDigestToken } = await import('./weeklyDigest/unsubscribeToken.js');
    const suppressedRow = await hEmpty.store.getSubscriber('member@archive.example.org');
    const supResubToken = await signDigestToken(
      {
        purpose: 'resub',
        canonicalOrigin: ORIGIN,
        email: 'member@archive.example.org',
        subscriptionNonce: suppressedRow!.subscription_nonce,
        issuedAtUnix: Math.floor(hEmpty.clock.now().getTime() / 1000),
      },
      HMAC_SECRET
    );
    const supResubRes = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: supResubToken }),
      })
    );
    expect(supResubRes.status).toBe(403);

    // Resubscribe for non-member user -> 403 FORBIDDEN
    const nonMemberToken = await signDigestToken(
      {
        purpose: 'resub',
        canonicalOrigin: ORIGIN,
        email: 'former@archive.example.org',
        subscriptionNonce: 1,
        issuedAtUnix: Math.floor(hEmpty.clock.now().getTime() / 1000),
      },
      HMAC_SECRET
    );
    const nonMemberRes = await hEmpty.server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/resubscribe?token=${encodeURIComponent(nonMemberToken)}`,
        {
          method: 'POST',
          headers: { origin: ORIGIN },
        }
      )
    );
    expect(nonMemberRes.status).toBe(403);

    // Non-suppression webhook event (email.delivered) returns suppressed: 0
    const deliveredBody = JSON.stringify({
      type: 'email.delivered',
      data: { to: ['member@archive.example.org'] },
    });
    const ts = String(Math.floor(hEmpty.clock.now().getTime() / 1000));
    const svixId = 'msg_svix_delivered_1';
    const svixSig = makeSvixSignature(WEBHOOK_SECRET, svixId, ts, deliveredBody);
    const deliveredRes = await hEmpty.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': svixId,
          'svix-timestamp': ts,
          'svix-signature': svixSig,
        },
        body: deliveredBody,
      })
    );
    expect(deliveredRes.status).toBe(200);
    expect((await deliveredRes.json()) as { suppressed: number }).toEqual({ ok: true, suppressed: 0 });
  });

  it('gates public digest routes with 404 when disabled and rejects former hardcoded fallback tokens', async () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'The Jones Family Archive',
        familyName: 'Jones Family',
        gedcomSourceName: 'JONES_DIGEST_DEFAULT_TEST',
      },
    });
    const basePorts = createInMemoryServerPorts(siteConfig, {
      initialIso: '2026-12-06T14:00:00.000Z',
    });
    const store = new InMemoryWeeklyDigestStore();
    const plugin = createWeeklyDigestPlugin({
      siteOrigin: ORIGIN,
      storeOverride: store,
    });
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...basePorts,
        plugins: [plugin],
      },
    });

    const { signDigestToken } = await import('./weeklyDigest/unsubscribeToken.js');
    const nowUnix = Math.floor(basePorts.clock.now().getTime() / 1000);
    const forgedUnsub = await signDigestToken(
      {
        purpose: 'unsub',
        canonicalOrigin: ORIGIN,
        email: 'member@archive.example.org',
        subscriptionNonce: 1,
        issuedAtUnix: nowUnix,
      },
      'kinloom-default-digest-hmac-fallback'
    );
    const forgedResub = await signDigestToken(
      {
        purpose: 'resub',
        canonicalOrigin: ORIGIN,
        email: 'member@archive.example.org',
        subscriptionNonce: 1,
        issuedAtUnix: nowUnix,
      },
      'kinloom-default-digest-hmac-fallback'
    );

    const getDisabled = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(forgedUnsub)}`)
    );
    expect(getDisabled.status).toBe(404);

    const postDisabled = await server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(forgedUnsub)}`,
        {
          method: 'POST',
        }
      )
    );
    expect(postDisabled.status).toBe(404);

    const resubDisabled = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: forgedResub }),
      })
    );
    expect(resubDisabled.status).toBe(404);

    const webhookDisabled = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/webhooks/resend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'email.bounced',
          data: { to: ['member@archive.example.org'], bounce: { type: 'Permanent' } },
        }),
      })
    );
    expect(webhookDisabled.status).toBe(404);
    expect(await store.getSubscriber('member@archive.example.org')).toBeNull();
  });

  it('derives deployment-bound HMAC key when unsubscribe_hmac_secret is unset and avoids inserting unknown subscribers', async () => {
    const h = await setupHarness({ provider: 'resend' });
    // Clear explicit unsubscribe_hmac_secret so plugin derives key via derivePluginSigningKey
    await h.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'resend',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        from_name: 'The Jones Family Archive',
        from_email: 'updates@archive.example.org',
      },
      secretMutations: [{ key: 'unsubscribe_hmac_secret', action: 'clear' }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: h.clock.nowIso(),
    });

    await h.store.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: h.clock.nowIso(),
    });

    const { signDigestToken } = await import('./weeklyDigest/unsubscribeToken.js');
    const nowUnix = Math.floor(h.clock.now().getTime() / 1000);
    const forgedUnsub = await signDigestToken(
      {
        purpose: 'unsub',
        canonicalOrigin: ORIGIN,
        email: 'member@archive.example.org',
        subscriptionNonce: 1,
        issuedAtUnix: nowUnix,
      },
      'kinloom-default-digest-hmac-fallback'
    );

    const forgedGet = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(forgedUnsub)}`)
    );
    expect(forgedGet.status).toBe(400);

    const forgedPost = await h.server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(forgedUnsub)}`,
        {
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.55' },
        }
      )
    );
    expect(forgedPost.status).toBe(400);
    expect((await h.store.getSubscriber('member@archive.example.org'))?.subscribed).toBe(true);

    // send-now signs unsubscribe tokens with the derived key
    const sendNowRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: false }),
      })
    );
    expect(sendNowRes.status).toBe(200);

    const sentPayload = JSON.stringify(h.resendRequests[0]?.body ?? '');
    const tokenMatch = /unsubscribe\?token=([^"&\\\s>]+)/.exec(sentPayload);
    expect(tokenMatch?.[1]).toBeTruthy();
    const derivedUnsubToken = decodeURIComponent(tokenMatch![1]!);

    const goodGet = await h.server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(derivedUnsubToken)}`
      )
    );
    expect(goodGet.status).toBe(200);

    const goodPost = await h.server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(derivedUnsubToken)}`,
        {
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.56' },
        }
      )
    );
    expect(goodPost.status).toBe(200);
    const unsubJson = (await goodPost.json()) as { unsubscribed: boolean; resubscribe_token?: string };
    expect(unsubJson.unsubscribed).toBe(true);
    expect(unsubJson.resubscribe_token).toBeTruthy();

    const resubRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ token: unsubJson.resubscribe_token }),
      })
    );
    expect(resubRes.status).toBe(200);

    // Unsubscribing an address not in the subscriber store does not insert a row or mint a resubscribe token
    await h.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: { enabled: true },
      secretMutations: [{ key: 'unsubscribe_hmac_secret', action: 'set', value: HMAC_SECRET }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: h.clock.nowIso(),
    });
    const unknownUnsubToken = await signDigestToken(
      {
        purpose: 'unsub',
        canonicalOrigin: ORIGIN,
        email: 'unknown@archive.example.org',
        subscriptionNonce: 1,
        issuedAtUnix: nowUnix,
      },
      HMAC_SECRET
    );
    const unknownPost = await h.server.fetch(
      new Request(
        `${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unknownUnsubToken)}`,
        {
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.57' },
        }
      )
    );
    expect(unknownPost.status).toBe(200);
    const unknownJson = (await unknownPost.json()) as { unsubscribed: boolean; resubscribe_token?: string };
    expect(unknownJson).toEqual({ unsubscribed: true });
    expect(await h.store.getSubscriber('unknown@archive.example.org')).toBeNull();
  });

  it('fails closed when neither unsubscribe_hmac_secret nor derivePluginSigningKey is available', async () => {
    const h = await setupHarness({ provider: 'cloudflare_email' });
    await h.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
      },
      secretMutations: [{ key: 'unsubscribe_hmac_secret', action: 'clear' }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: h.clock.nowIso(),
    });
    await h.store.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: h.clock.nowIso(),
    });

    const basePorts = {
      repository: h.repository,
      bundleCache: h.bundleCache,
      mediaStore: h.mediaStore,
      emailSender: h.emailSender,
      clock: h.clock,
      pluginSettingsStore: h.pluginSettingsStore,
    };

    // onScheduled skips with MISCONFIGURED_HMAC_SECRET when no key can be resolved
    await h.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: h.clock.now().getTime(),
      siteConfig: h.siteConfig,
      mode: 'private',
      ports: basePorts,
    });
    expect((await h.store.getCronState())?.last_skip_reason).toBe('MISCONFIGURED_HMAC_SECRET');
    expect(h.sentEmails.length).toBe(0);

    // Direct route invocations without derivePluginSigningKey return 503
    const getUnsubRoute = h.plugin.routes?.find(
      (r) => r.method === 'GET' && r.pathPrefix === '/api/plugins/weekly-digest/unsubscribe'
    );
    const postUnsubRoute = h.plugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === '/api/plugins/weekly-digest/unsubscribe'
    );
    const postResubRoute = h.plugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === '/api/plugins/weekly-digest/resubscribe'
    );
    const sendNowRoute = h.plugin.routes?.find(
      (r) => r.method === 'POST' && r.pathPrefix === '/api/plugins/weekly-digest/send-now'
    );

    const makeDirectCtx = (req: Request) => ({
      request: req,
      url: new URL(req.url),
      principal: { kind: 'anonymous' as const },
      siteConfig: h.siteConfig,
      ports: basePorts,
      mode: 'private' as const,
    });

    const getRes = await getUnsubRoute!.handle(
      makeDirectCtx(new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=abc`))
    );
    expect(getRes.status).toBe(503);

    const postRes = await postUnsubRoute!.handle(
      makeDirectCtx(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=abc`, { method: 'POST' })
      )
    );
    expect(postRes.status).toBe(503);

    const resubRes = await postResubRoute!.handle(
      makeDirectCtx(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: 'abc' }),
        })
      )
    );
    expect(resubRes.status).toBe(503);

    const sendNowRes = await sendNowRoute!.handle({
      ...makeDirectCtx(
        new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        })
      ),
      principal: {
        kind: 'user' as const,
        email: 'admin@archive.example.org',
        display_name: 'Archive Admin',
        role: 'admin' as const,
      },
    });
    expect(sendNowRes.status).toBe(503);
  });

  it('covers error, fallback, non-user principal, reply-to, and provider edge branches', async () => {
    const h = await setupHarness({ provider: 'resend' });

    // Plugin without storeOverride throws when pluginDb is missing
    const noStorePlugin = createWeeklyDigestPlugin({});
    const statusNoOrigin = await noStorePlugin.getStatus?.({
      mode: 'public',
      ports: {
        repository: h.repository,
        bundleCache: h.bundleCache,
        mediaStore: h.mediaStore,
        emailSender: h.emailSender,
        clock: h.clock,
        pluginSettingsStore: h.pluginSettingsStore,
      },
      siteConfig: h.siteConfig,
    });
    expect(statusNoOrigin?.status).toBe('degraded');

    const runsRouteNoStore = noStorePlugin.routes?.find(
      (r) => r.method === 'GET' && r.pathPrefix === '/api/plugins/weekly-digest/runs'
    );
    await expect(
      runsRouteNoStore!.handle({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/runs`),
        url: new URL(`${ORIGIN}/api/plugins/weekly-digest/runs`),
        principal: { kind: 'anonymous' },
        siteConfig: h.siteConfig,
        ports: {
          repository: h.repository,
          bundleCache: h.bundleCache,
          mediaStore: h.mediaStore,
          emailSender: h.emailSender,
          clock: h.clock,
          pluginSettingsStore: h.pluginSettingsStore,
        },
      })
    ).rejects.toThrow('Weekly digest plugin requires a scoped PluginDatabasePort');

    // Configure reply_to_email + agent_batch_policy: 'include_all' and clear resend_api_key
    await h.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'resend',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        from_name: 'The Jones Family Archive',
        from_email: 'updates@archive.example.org',
        reply_to_email: 'reply@archive.example.org',
        agent_batch_policy: 'include_all',
      },
      secretMutations: [{ key: 'resend_api_key', action: 'clear' }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: h.clock.nowIso(),
    });

    const basePorts = {
      repository: h.repository,
      bundleCache: h.bundleCache,
      mediaStore: h.mediaStore,
      emailSender: { sendMagicLink: async () => {} } as EmailSender,
      clock: h.clock,
      pluginSettingsStore: h.pluginSettingsStore,
    };

    const minimalPlugin = createWeeklyDigestPlugin({
      storeOverride: h.store,
    });
    const findRoute = (method: string, pathPrefix: string) =>
      minimalPlugin.routes?.find((r) => r.method === method && r.pathPrefix === pathPrefix);

    const adminPrincipal = {
      kind: 'user' as const,
      email: 'admin@archive.example.org',
      display_name: 'Archive Admin',
      role: 'admin' as const,
    };
    const anonPrincipal = { kind: 'anonymous' as const };

    // Non-user principal rejected with 403 on send-test and subscription routes
    const sendTestRoute = findRoute('POST', '/api/plugins/weekly-digest/send-test')!;
    const getSubRoute = findRoute('GET', '/api/plugins/weekly-digest/subscription')!;
    const postSubRoute = findRoute('POST', '/api/plugins/weekly-digest/subscription')!;

    expect(
      (
        await sendTestRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-test`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
        })
      ).status
    ).toBe(403);

    expect(
      (
        await getSubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
        })
      ).status
    ).toBe(403);

    expect(
      (
        await postSubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ subscribed: true }),
          }),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
        })
      ).status
    ).toBe(403);

    // POST /subscription with omitted consent_source defaults to self_opt_in, and GET /subscription when suppressed
    const subOk = await postSubRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subscribed: true }),
      }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
    });
    expect(subOk.status).toBe(200);
    await h.store.suppressSubscriber('admin@archive.example.org', 'hard_bounce', h.clock.nowIso());
    const subSuppressed = await getSubRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
    });
    expect((await subSuppressed.json()) as { subscribed: boolean; suppressed: boolean }).toMatchObject({
      subscribed: false,
      suppressed: true,
    });

    // send-test missing resend API key -> 400
    const missingKeyRes = await sendTestRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-test`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
    });
    expect(missingKeyRes.status).toBe(400);

    // send-test via resend with reply_to_email + empty fetch response
    const resendWithReplyPlugin = createWeeklyDigestPlugin({
      siteOrigin: ORIGIN,
      resendApiKey: 're_test_key',
      storeOverride: h.store,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    });
    const sendTestReplyRoute = resendWithReplyPlugin.routes!.find(
      (r) => r.method === 'POST' && r.pathPrefix === '/api/plugins/weekly-digest/send-test'
    )!;
    const replyResendRes = await sendTestReplyRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-test`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
    });
    expect(replyResendRes.status).toBe(200);

    // Switch to cloudflare_email without sendEmail -> 400, then with sendEmail returning no messageId -> 200
    await h.pluginSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        reply_to_email: 'reply@archive.example.org',
      },
      secretMutations: [{ key: 'unsubscribe_hmac_secret', action: 'clear' }],
      updatedBy: 'admin@archive.example.org',
      updatedAt: h.clock.nowIso(),
    });

    const missingSenderRes = await sendTestRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-test`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
    });
    expect(missingSenderRes.status).toBe(400);

    const noMsgIdRes = await sendTestRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-test`),
      principal: adminPrincipal,
      siteConfig: h.siteConfig,
      ports: {
        ...basePorts,
        emailSender: {
          sendMagicLink: async () => {},
          sendEmail: async () => ({}),
        },
      },
    });
    expect(noMsgIdRes.status).toBe(200);
    expect((await noMsgIdRes.json()) as { messageId: string | null }).toMatchObject({ messageId: null });

    // derivePluginSigningKey returning empty string -> 503 on public unsubscribe/resubscribe routes
    const getUnsubRoute = findRoute('GET', '/api/plugins/weekly-digest/unsubscribe')!;
    const postUnsubRoute = findRoute('POST', '/api/plugins/weekly-digest/unsubscribe')!;
    const postResubRoute = findRoute('POST', '/api/plugins/weekly-digest/resubscribe')!;

    expect(
      (
        await getUnsubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
          derivePluginSigningKey: async () => '',
        })
      ).status
    ).toBe(503);

    // Public routes with missing ?token=, missing cf-connecting-ip, and no options.siteOrigin (uses url.origin)
    const derivedKey = async () => 'derived-secret-key-at-least-32-chars-long';
    expect(
      (
        await getUnsubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
          derivePluginSigningKey: derivedKey,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await postUnsubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, { method: 'POST' }),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
          derivePluginSigningKey: derivedKey,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await postResubRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, { method: 'POST' }),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`),
          principal: anonPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
          derivePluginSigningKey: derivedKey,
        })
      ).status
    ).toBe(400);

    // Preview route with omitted ctx.mode
    const previewRoute = findRoute('GET', '/api/plugins/weekly-digest/preview')!;
    expect(
      (
        await previewRoute.handle({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
          url: new URL(`${ORIGIN}/api/plugins/weekly-digest/preview`),
          principal: adminPrincipal,
          siteConfig: h.siteConfig,
          ports: basePorts,
        })
      ).status
    ).toBe(200);

    // send-now race condition (createRunWithDeliveries returns created: false) with non-user principal
    const conflictStore = new InMemoryWeeklyDigestStore();
    vi.spyOn(conflictStore, 'createRunWithDeliveries').mockResolvedValueOnce({
      created: false,
      reason: 'ACTIVE_RUN_EXISTS',
    });
    const conflictPlugin = createWeeklyDigestPlugin({
      siteOrigin: ORIGIN,
      storeOverride: conflictStore,
    });
    const sendNowConflictRoute = conflictPlugin.routes!.find(
      (r) => r.method === 'POST' && r.pathPrefix === '/api/plugins/weekly-digest/send-now'
    )!;
    const conflictRes = await sendNowConflictRoute.handle({
      request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
      url: new URL(`${ORIGIN}/api/plugins/weekly-digest/send-now`),
      principal: anonPrincipal,
      siteConfig: h.siteConfig,
      ports: basePorts,
      derivePluginSigningKey: derivedKey,
    });
    expect(conflictRes.status).toBe(409);

    // onScheduled with recent prevRun (window_end > maxLookbackIso) and omitted ctx.mode
    const scheduledStore = new InMemoryWeeklyDigestStore();
    const recentEnd = new Date(h.clock.now().getTime() - 2 * 86_400_000).toISOString();
    await scheduledStore.createRunWithDeliveries({
      run: {
        run_id: 'run_prev_terminal',
        week_key: '2026-W48',
        trigger_kind: 'scheduled',
        triggered_by: 'cron',
        window_start: new Date(h.clock.now().getTime() - 9 * 86_400_000).toISOString(),
        window_end: recentEnd,
        status: 'sent',
        lease_owner: null,
        lease_expires_at: null,
        last_heartbeat_at: recentEnd,
        tick_count: 1,
        frozen_digest_json: null,
        batch_count: 1,
        recipient_count: 1,
        sent_count: 1,
        failed_count: 0,
        excluded_summary_json: '{}',
        subject: 'Prev',
        error_summary: null,
        started_at: recentEnd,
        completed_at: recentEnd,
      },
      recipientEmails: [],
    });
    await scheduledStore.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      nowIso: h.clock.nowIso(),
    });
    const scheduledPlugin = createWeeklyDigestPlugin({
      siteOrigin: ORIGIN,
      storeOverride: scheduledStore,
    });
    await scheduledPlugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: h.clock.now().getTime(),
      mode: 'public',
      siteConfig: h.siteConfig,
      ports: {
        ...basePorts,
        emailSender: {
          sendMagicLink: async () => {},
          sendEmail: async () => ({ messageId: 'cf_ok' }),
        },
      },
      derivePluginSigningKey: derivedKey,
    });
    const recentRuns = await scheduledStore.listRecentRuns(5);
    expect(recentRuns.length).toBeGreaterThanOrEqual(2);
  });

  it('skips loadActiveSnapshot and listIncludedBatchIds on quiet weeks for onScheduled and send-now while preserving preview/send-test milestones', async () => {
    // 1. Quiet-week onScheduled makes zero loadActiveSnapshot and zero listIncludedBatchIds calls
    const hEmptyCron = await setupHarness({ withChanges: false });
    const cronLoadSnapshotSpy = vi.spyOn(hEmptyCron.repository, 'loadActiveSnapshot');
    const cronListRevisionsSpy = vi.spyOn(hEmptyCron.repository, 'listRevisions');
    const cronIncludedBatchesSpy = vi.spyOn(hEmptyCron.store, 'listIncludedBatchIds');

    await hEmptyCron.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: hEmptyCron.clock.now().getTime(),
      siteConfig: hEmptyCron.siteConfig,
      mode: 'private',
      ports: {
        repository: hEmptyCron.repository,
        bundleCache: hEmptyCron.bundleCache,
        mediaStore: hEmptyCron.mediaStore,
        emailSender: hEmptyCron.emailSender,
        clock: hEmptyCron.clock,
        pluginSettingsStore: hEmptyCron.pluginSettingsStore,
      },
    });

    expect(cronListRevisionsSpy).toHaveBeenCalledTimes(1);
    expect(cronLoadSnapshotSpy).not.toHaveBeenCalled();
    expect(cronIncludedBatchesSpy).not.toHaveBeenCalled();
    const emptyRuns = await hEmptyCron.store.listRecentRuns(5);
    expect(emptyRuns[0]?.status).toBe('skipped_empty');
    expect(emptyRuns[0]?.subject).toBe('Weekly Archive Updates — Nov 29 – Dec 6, 2026');
    expect(JSON.parse(emptyRuns[0]?.excluded_summary_json ?? '{}')).toEqual({
      privacy: 0,
      system_seed: 0,
      chore: 0,
      reverted: 0,
      create_delete_cancelled: 0,
      previously_included: 0,
      unreviewed_agent: 0,
      outside_window: 0,
    });

    // 2. Quiet-week POST /api/plugins/weekly-digest/send-now makes zero loadActiveSnapshot calls
    const hEmptySendNow = await setupHarness({ withChanges: false });
    const sendNowLoadSnapshotSpy = vi.spyOn(hEmptySendNow.repository, 'loadActiveSnapshot');
    const sendNowIncludedBatchesSpy = vi.spyOn(hEmptySendNow.store, 'listIncludedBatchIds');

    const emptySendNowRes = await hEmptySendNow.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...hEmptySendNow.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(emptySendNowRes.status).toBe(200);
    expect((await emptySendNowRes.json()) as { status: string; recipient_count: number }).toEqual({
      status: 'skipped_empty',
      recipient_count: 0,
    });
    expect(sendNowLoadSnapshotSpy).not.toHaveBeenCalled();
    expect(sendNowIncludedBatchesSpy).not.toHaveBeenCalled();

    // 3. Active week calls listRevisions before loadActiveEntitiesByTypes (skipping loadActiveSnapshot) and filters listIncludedBatchIds by window batchIds
    const hActive = await setupHarness({ withChanges: true });
    const callOrder: string[] = [];
    const origListRevisions = hActive.repository.listRevisions.bind(hActive.repository);
    const origLoadByTypes = hActive.repository.loadActiveEntitiesByTypes!.bind(hActive.repository);
    const origListIncludedBatchIds = hActive.store.listIncludedBatchIds.bind(hActive.store);

    vi.spyOn(hActive.repository, 'listRevisions').mockImplementation(async (params) => {
      callOrder.push('listRevisions');
      return origListRevisions(params);
    });
    const activeLoadSnapshotSpy = vi.spyOn(hActive.repository, 'loadActiveSnapshot');
    const activeLoadByTypesSpy = vi
      .spyOn(hActive.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        callOrder.push('loadActiveEntitiesByTypes');
        return origLoadByTypes(types);
      });
    const activeIncludedSpy = vi
      .spyOn(hActive.store, 'listIncludedBatchIds')
      .mockImplementation(async (batchIds) => {
        callOrder.push('listIncludedBatchIds');
        return origListIncludedBatchIds(batchIds);
      });

    const activePreviewRes = await hActive.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hActive.adminHeaders })
    );
    expect(activePreviewRes.status).toBe(200);
    expect(callOrder).toEqual(['listRevisions', 'loadActiveEntitiesByTypes', 'listIncludedBatchIds']);
    expect(activeLoadSnapshotSpy).not.toHaveBeenCalled();
    expect(activeLoadByTypesSpy).toHaveBeenCalledWith([
      'person',
      'event',
      'place',
      'source',
      'media',
      'narrative',
    ]);
    expect(activeIncludedSpy).toHaveBeenCalledWith(['batch_digest_01']);

    // 4. Quiet-week preview and send-test use targeted ['person', 'event'] reads with 0 compileArchive calls and preserve upcomingMilestones parity
    const hMilestone = await setupHarness({ withChanges: false, provider: 'cloudflare_email' });
    const deceasedWithMilestone = createSyntheticHistoricalPerson({
      id: 'per_milestone_ancestor',
      slug: 'milestone-ancestor',
      full_name: 'Martha Jones',
      given_name: 'Martha',
      surname: 'Jones',
      birth_edtf: '1890-12-12',
      death_edtf: '1965-04-01',
    });
    // Seed person outside the upcoming 7-day window by writing at an earlier timestamp
    const oldBatchRes = await hMilestone.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: {
          ...hMilestone.adminHeaders,
          'content-type': 'application/json',
          'X-Kinloom-Changeset-Version': '1',
        },
        body: JSON.stringify({
          batch_id: 'batch_old_milestone',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Seeded historical ancestor',
          summary: 'addition: Seeded historical ancestor',
          include_in_digest: true,
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'person',
              entity_id: deceasedWithMilestone.id,
              data: deceasedWithMilestone,
            },
          ],
        }),
      })
    );
    expect(oldBatchRes.status).toBe(201);

    // Force listRevisions to return 0 items (simulating a quiet week after the ancestor was seeded)
    vi.spyOn(hMilestone.repository, 'listRevisions').mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    const milestoneSnapshotSpy = vi.spyOn(hMilestone.repository, 'loadActiveSnapshot');
    const milestoneLoadByTypesSpy = vi.spyOn(hMilestone.repository, 'loadActiveEntitiesByTypes');
    const milestoneIncludedSpy = vi.spyOn(hMilestone.store, 'listIncludedBatchIds');
    vi.mocked(compileArchive).mockClear();

    const quietPreviewRes = await hMilestone.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hMilestone.adminHeaders })
    );
    expect(quietPreviewRes.status).toBe(200);
    const quietPreview = (await quietPreviewRes.json()) as {
      digest: { isEmpty: boolean; upcomingMilestones?: Array<{ title: string }> };
      html: string;
    };
    expect(quietPreview.digest.isEmpty).toBe(true);
    expect(quietPreview.digest.upcomingMilestones?.length).toBeGreaterThanOrEqual(1);
    expect(quietPreview.html).toContain('Martha Jones');
    expect(milestoneSnapshotSpy).not.toHaveBeenCalled();
    expect(milestoneLoadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(milestoneLoadByTypesSpy).toHaveBeenCalledWith(['person', 'event']);
    expect(milestoneIncludedSpy).not.toHaveBeenCalled();
    expect(compileArchive).toHaveBeenCalledTimes(0);

    const quietTestSendRes = await hMilestone.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: hMilestone.adminHeaders,
      })
    );
    expect(quietTestSendRes.status).toBe(200);
    expect(hMilestone.sentEmails.length).toBe(1);
    // Repeated quiet-week send-test at the same head revision hits the quiet-week cache with 0 additional entity reads
    expect(milestoneLoadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(milestoneSnapshotSpy).not.toHaveBeenCalled();
    expect(compileArchive).toHaveBeenCalledTimes(0);
  });

  it('caches active-week digest context by (headRevisionId, referenceYear) across preview, send-test, and send-now and invalidates on revision or year change', async () => {
    const h = await setupHarness({ withChanges: true, provider: 'cloudflare_email' });
    await h.store.upsertSubscriber({
      email: 'member@archive.example.org',
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: 'Alice Member',
      nowIso: h.clock.nowIso(),
    });

    const getHeadSpy = vi.spyOn(h.repository, 'getHeadRevisionId');
    const loadSnapshotSpy = vi.spyOn(h.repository, 'loadActiveSnapshot');
    const loadByTypesSpy = vi.spyOn(h.repository, 'loadActiveEntitiesByTypes');
    vi.mocked(compileArchive).mockClear();

    // 1. Cold active-week preview populates the revision cache via targeted non-kinship read
    const preview1 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(preview1.status).toBe(200);
    expect(getHeadSpy).toHaveBeenCalledTimes(1);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadByTypesSpy).toHaveBeenCalledWith(['person', 'event', 'place', 'source', 'media', 'narrative']);
    expect(compileArchive).toHaveBeenCalledTimes(1);
    expect(vi.mocked(compileArchive).mock.calls[0]?.[0]).toMatchObject({
      mode: 'public',
      kinship: [],
    });

    // 2. Repeated preview, send-test, and send-now at the same head revision perform 0 entity reads and 0 compileArchive calls
    const preview2 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(preview2.status).toBe(200);

    const sendTest = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: h.adminHeaders,
      })
    );
    expect(sendTest.status).toBe(200);

    const sendNow = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(sendNow.status).toBe(200);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(compileArchive).toHaveBeenCalledTimes(1);
    expect(getHeadSpy).toHaveBeenCalledTimes(4);

    // 3. Committing a new revision advances headRevisionId and invalidates the cache automatically
    const secondAncestor = createSyntheticHistoricalPerson({
      id: 'per_elena_garcia',
      slug: 'elena-garcia',
      full_name: 'Elena Garcia',
      given_name: 'Elena',
      surname: 'Garcia',
    });
    const batch2Res = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: {
          ...h.adminHeaders,
          'content-type': 'application/json',
          'X-Kinloom-Changeset-Version': '1',
        },
        body: JSON.stringify({
          batch_id: 'batch_digest_02',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Added Elena Garcia from 1910 census',
          summary: 'addition: Added Elena Garcia from 1910 census',
          include_in_digest: true,
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'person',
              entity_id: secondAncestor.id,
              data: secondAncestor,
            },
          ],
        }),
      })
    );
    expect(batch2Res.status).toBe(201);
    vi.mocked(compileArchive).mockClear();

    const preview3 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(preview3.status).toBe(200);
    const preview3Body = (await preview3.json()) as { html: string };
    expect(preview3Body.html).toContain('Elena Garcia');
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    expect(compileArchive).toHaveBeenCalledTimes(1);

    // 4. Advancing referenceYear at the same headRevisionId invalidates and refreshes the cache
    h.clock.setIso('2027-01-03T14:00:00.000Z');
    const adminToken2027 = await signSessionToken({
      secret: SESSION_SECRET,
      clock: h.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@archive.example.org',
        display_name: 'Archive Admin',
        role: 'admin',
      },
    });
    const adminHeaders2027 = {
      cookie: `${getSessionCookieName(true)}=${adminToken2027}`,
      origin: ORIGIN,
    };
    const origListRevisions = h.repository.listRevisions.bind(h.repository);
    const allRevs = await origListRevisions({ limit: 50 });
    vi.spyOn(h.repository, 'listRevisions').mockResolvedValue(allRevs);
    vi.mocked(compileArchive).mockClear();

    const preview4 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: adminHeaders2027 })
    );
    expect(preview4.status).toBe(200);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(3);
    expect(compileArchive).toHaveBeenCalledTimes(1);
  });

  it('reuses warm public-mode ports.bundleCache hits and ignores private-mode, stale, or corrupt bundleCache entries', async () => {
    // 1. Public archive with warm parsedBundle + ReadableStream body -> 0 compileArchive calls & stream cancelled
    const hPublic = await setupHarness({ withChanges: true, mode: 'public' });
    const headRev = await hPublic.repository.getHeadRevisionId();
    const snapshot = await hPublic.repository.loadActiveSnapshot();
    const publicCompiled = compileArchive({
      mode: 'public',
      referenceYear: hPublic.clock.currentYear(),
      siteConfig: hPublic.siteConfig,
      people: snapshot.entities.filter((e) => e.entity_type === 'person').map((e) => e.data as never),
      events: [],
      places: [],
      sources: [],
      media: [],
      narratives: [],
      kinship: [],
    }).bundle;

    let streamCancelled = false;
    const fakeStream = new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        streamCancelled = true;
      },
    });
    vi.spyOn(hPublic.bundleCache, 'getCached').mockResolvedValue({
      status: 'hit',
      object: {
        etag: `"r${headRev}"`,
        revision_id: headRev,
        body: fakeStream,
        byteLength: 100,
        generated_at: hPublic.clock.nowIso(),
        parsedBundle: publicCompiled,
      },
    });
    vi.mocked(compileArchive).mockClear();

    const pubRes1 = await hPublic.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hPublic.adminHeaders })
    );
    expect(pubRes1.status).toBe(200);
    expect(compileArchive).toHaveBeenCalledTimes(0);
    expect(streamCancelled).toBe(true);

    // 2. Public archive with JSON string body (no parsedBundle) via warm memo -> 0 compileArchive calls
    const hPublicString = await setupHarness({ withChanges: true, mode: 'public' });
    const headRevStr = await hPublicString.repository.getHeadRevisionId();
    const memoBundleCache: BundleCache = hPublicString.bundleCache;
    memoBundleCache.hasWarmMemo = () => true;
    memoBundleCache.getCachedFromMemo = () => ({
      status: 'hit',
      object: {
        etag: `"r${headRevStr}"`,
        revision_id: headRevStr,
        body: JSON.stringify(publicCompiled),
        byteLength: 100,
        generated_at: hPublicString.clock.nowIso(),
      },
    });
    vi.mocked(compileArchive).mockClear();

    const pubRes2 = await hPublicString.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hPublicString.adminHeaders })
    );
    expect(pubRes2.status).toBe(200);
    expect(compileArchive).toHaveBeenCalledTimes(0);

    // 3. Public archive with ReadableStream body (no parsedBundle) -> 0 compileArchive calls
    const hPublicStream = await setupHarness({ withChanges: true, mode: 'public' });
    const headRevStream = await hPublicStream.repository.getHeadRevisionId();
    const encoded = new TextEncoder().encode(JSON.stringify(publicCompiled));
    vi.spyOn(hPublicStream.bundleCache, 'getCached').mockResolvedValue({
      status: 'hit',
      object: {
        etag: `"r${headRevStream}"`,
        revision_id: headRevStream,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded);
            controller.close();
          },
        }),
        byteLength: encoded.byteLength,
        generated_at: hPublicStream.clock.nowIso(),
      },
    });
    vi.mocked(compileArchive).mockClear();

    const pubRes3 = await hPublicStream.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hPublicStream.adminHeaders })
    );
    expect(pubRes3.status).toBe(200);
    expect(compileArchive).toHaveBeenCalledTimes(0);

    // 4. Private archive with warm private-mode bundleCache hit -> MUST ignore and compile in 'public' mode once
    const hPrivate = await setupHarness({ withChanges: true, mode: 'private' });
    const privHeadRev = await hPrivate.repository.getHeadRevisionId();
    const privateCompiled: ArchiveBundle = {
      ...publicCompiled,
      meta: { ...publicCompiled.meta, build_mode: 'private' },
    };
    vi.spyOn(hPrivate.bundleCache, 'getCached').mockResolvedValue({
      status: 'hit',
      object: {
        etag: `"r${privHeadRev}"`,
        revision_id: privHeadRev,
        body: JSON.stringify(privateCompiled),
        byteLength: 100,
        generated_at: hPrivate.clock.nowIso(),
        parsedBundle: privateCompiled,
      },
    });
    const privSnapshotSpy = vi.spyOn(hPrivate.repository, 'loadActiveSnapshot');
    vi.mocked(compileArchive).mockClear();

    const privRes = await hPrivate.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hPrivate.adminHeaders })
    );
    expect(privRes.status).toBe(200);
    expect(privSnapshotSpy).not.toHaveBeenCalled();
    expect(compileArchive).toHaveBeenCalledTimes(1);
    expect(vi.mocked(compileArchive).mock.calls[0]?.[0]).toMatchObject({
      mode: 'public',
      kinship: [],
    });

    // 5. Stale revision_id in bundleCache cancels stream and falls back to compileArchive
    const hStale = await setupHarness({ withChanges: true, mode: 'public' });
    let staleCancelled = false;
    vi.spyOn(hStale.bundleCache, 'getCached').mockResolvedValue({
      status: 'hit',
      object: {
        etag: '"r0"',
        revision_id: asRevisionId(0),
        body: new ReadableStream<Uint8Array>({
          start() {},
          cancel() {
            staleCancelled = true;
          },
        }),
        byteLength: 10,
        generated_at: hStale.clock.nowIso(),
        parsedBundle: publicCompiled,
      },
    });
    vi.mocked(compileArchive).mockClear();

    const staleRes = await hStale.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hStale.adminHeaders })
    );
    expect(staleRes.status).toBe(200);
    expect(staleCancelled).toBe(true);
    expect(compileArchive).toHaveBeenCalledTimes(1);

    // 6. Corrupt JSON body in bundleCache fails closed and falls back to compileArchive
    const hCorrupt = await setupHarness({ withChanges: true, mode: 'public' });
    const corruptHeadRev = await hCorrupt.repository.getHeadRevisionId();
    vi.spyOn(hCorrupt.bundleCache, 'getCached').mockResolvedValue({
      status: 'hit',
      object: {
        etag: `"r${corruptHeadRev}"`,
        revision_id: corruptHeadRev,
        body: '{invalid-json',
        byteLength: 13,
        generated_at: hCorrupt.clock.nowIso(),
      },
    });
    vi.mocked(compileArchive).mockClear();

    const corruptRes = await hCorrupt.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hCorrupt.adminHeaders })
    );
    expect(corruptRes.status).toBe(200);
    expect(compileArchive).toHaveBeenCalledTimes(1);
  });

  it('falls back to loadActiveSnapshot when loadActiveEntitiesByTypes is omitted and enforces livingGuard subject fallback on quiet-week preview', async () => {
    const h = await setupHarness({
      withChanges: false,
      siteTitle: 'Alex Garcia Family Archive',
    });
    // Seed a living person whose name appears in site.title
    const livingBatchRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/batches`, {
        method: 'POST',
        headers: {
          ...h.adminHeaders,
          'content-type': 'application/json',
          'X-Kinloom-Changeset-Version': '1',
        },
        body: JSON.stringify({
          batch_id: 'batch_living_person',
          author_type: 'human',
          change_kind: 'addition',
          title: 'Seeded living family member',
          summary: 'addition: Seeded living family member',
          include_in_digest: true,
          has_primary_source: true,
          patches: [
            {
              action: 'create',
              entity_type: 'person',
              entity_id: 'per_living_alex',
              data: {
                id: 'per_living_alex',
                slug: 'alex-garcia',
                full_name: 'Alex Garcia',
                given_name: 'Alex',
                surname: 'Garcia',
                is_living: true,
                birth_edtf: '1992-05-14',
                confidence: 'confirmed',
              },
            },
          ],
        }),
      })
    );
    expect(livingBatchRes.status).toBe(201);

    // Simulate a repository that omits loadActiveEntitiesByTypes
    Object.defineProperty(h.repository, 'loadActiveEntitiesByTypes', {
      value: undefined,
      configurable: true,
    });
    const fallbackSnapshotSpy = vi.spyOn(h.repository, 'loadActiveSnapshot');
    vi.spyOn(h.repository, 'listRevisions').mockResolvedValue({ items: [], next_cursor: null });
    vi.mocked(compileArchive).mockClear();

    const quietRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(quietRes.status).toBe(200);
    const quietBody = (await quietRes.json()) as {
      digest: { subject: string; subjectFallbackUsed: boolean };
    };
    expect(quietBody.digest.subjectFallbackUsed).toBe(true);
    expect(quietBody.digest.subject).not.toContain('Alex Garcia');
    expect(quietBody.digest.subject).toContain('Weekly Archive Updates');
    expect(fallbackSnapshotSpy).toHaveBeenCalledTimes(1);
    expect(compileArchive).toHaveBeenCalledTimes(0);

    // Active-week request on a warm active cache is also reused by a subsequent quiet-week preview (0 extra reads)
    const hWarmReuse = await setupHarness({ withChanges: true });
    const warmLoadByTypesSpy = vi.spyOn(hWarmReuse.repository, 'loadActiveEntitiesByTypes');
    vi.mocked(compileArchive).mockClear();

    const activeRes = await hWarmReuse.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hWarmReuse.adminHeaders })
    );
    expect(activeRes.status).toBe(200);
    expect(warmLoadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(compileArchive).toHaveBeenCalledTimes(1);

    vi.spyOn(hWarmReuse.repository, 'listRevisions').mockResolvedValue({ items: [], next_cursor: null });
    const quietAfterActive = await hWarmReuse.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: hWarmReuse.adminHeaders })
    );
    expect(quietAfterActive.status).toBe(200);
    expect(warmLoadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(compileArchive).toHaveBeenCalledTimes(1);
  });

  it('renders styled archival HTML for browser GET/POST unsubscribe and form-POST resubscribe while preserving RFC 8058 JSON and CSRF enforcement', async () => {
    const h = await setupHarness({ provider: 'resend' });

    // 1. GET /subscription exposes enabled=true
    const subGet = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, { headers: h.memberHeaders })
    );
    expect(subGet.status).toBe(200);
    expect(await subGet.json()).toMatchObject({ enabled: true, subscribed: false });

    // Opt member in and send digest so a signed unsubscribe token is minted
    await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, {
        method: 'POST',
        headers: { ...h.memberHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ subscribed: true }),
      })
    );
    const sendRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...h.adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ force: false }),
      })
    );
    expect(sendRes.status).toBe(200);

    const sentPayload = JSON.stringify(h.resendRequests[0]?.body ?? '');
    const tokenMatch = /unsubscribe\?token=([^"&\\\s>]+)/.exec(sentPayload);
    expect(tokenMatch?.[1]).toBeTruthy();
    const unsubToken = decodeURIComponent(tokenMatch![1]!);

    // 2. Browser GET /unsubscribe renders styled archival parchment HTML with head, viewport, archive link, and UNSUB_SECURITY_HEADERS
    const getHtmlRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
        headers: { accept: 'text/html,application/xhtml+xml' },
      })
    );
    expect(getHtmlRes.status).toBe(200);
    expect(getHtmlRes.headers.get('content-type')).toContain('text/html');
    expect(getHtmlRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(getHtmlRes.headers.get('content-security-policy')).toContain("style-src 'unsafe-inline'");
    const getHtml = await getHtmlRes.text();
    expect(getHtml).toContain('<head>');
    expect(getHtml).toContain('name="viewport"');
    expect(getHtml).toContain(`href="${ORIGIN}/"`);
    expect(getHtml).toContain('Confirm Unsubscribe');
    expect(getHtml).not.toContain('<script');

    // 3. Browser POST /unsubscribe with Accept: text/html renders styled confirmation + inline form POST to /resubscribe
    const postHtmlRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
        method: 'POST',
        headers: {
          accept: 'text/html,application/xhtml+xml',
          'cf-connecting-ip': '203.0.113.50',
        },
      })
    );
    expect(postHtmlRes.status).toBe(200);
    expect(postHtmlRes.headers.get('content-type')).toContain('text/html');
    expect(postHtmlRes.headers.get('referrer-policy')).toBe('no-referrer');
    const postHtml = await postHtmlRes.text();
    expect(postHtml).toContain('You are unsubscribed');
    expect(postHtml).toContain(`href="${ORIGIN}/"`);
    expect(postHtml).toContain('action="/api/plugins/weekly-digest/resubscribe"');
    expect(postHtml).toContain('Resubscribe to Weekly Updates');
    expect(postHtml).not.toContain('<script');

    const hiddenTokenMatch = /name="token" value="([^"]+)"/.exec(postHtml);
    expect(hiddenTokenMatch?.[1]).toBeTruthy();
    const resubToken = hiddenTokenMatch![1]!;

    // 4. Cross-origin POST /resubscribe is rejected with 403 CSRF
    const crossOriginResub = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: {
          accept: 'text/html',
          origin: 'https://evil.example',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ token: resubToken }).toString(),
      })
    );
    expect(crossOriginResub.status).toBe(403);

    // 5. Same-origin browser form POST from Referrer-Policy: no-referrer page (Origin: null + Sec-Fetch-Site: same-origin + cookie) succeeds and renders styled HTML
    const formResubRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: {
          accept: 'text/html,application/xhtml+xml',
          origin: 'null',
          'sec-fetch-site': 'same-origin',
          cookie: h.memberHeaders.cookie,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ token: resubToken }).toString(),
      })
    );
    expect(formResubRes.status).toBe(200);
    expect(formResubRes.headers.get('content-type')).toContain('text/html');
    expect(formResubRes.headers.get('referrer-policy')).toBe('no-referrer');
    const formResubHtml = await formResubRes.text();
    expect(formResubHtml).toContain('You are resubscribed');
    expect(formResubHtml).toContain(`href="${ORIGIN}/"`);
    expect(formResubHtml).not.toContain('<script');

    // 6. Replaying the same resubscribe token in HTML mode returns 409 styled HTML
    const replayHtmlRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: {
          accept: 'text/html',
          origin: ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ token: resubToken }).toString(),
      })
    );
    expect(replayHtmlRes.status).toBe(409);
    expect(replayHtmlRes.headers.get('content-type')).toContain('text/html');
    expect(await replayHtmlRes.text()).toContain('This link was already used');

    // 7. RFC 8058 List-Unsubscribe=One-Click with empty Accept or Accept: application/json continues returning JSON
    const oneClickRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': '203.0.113.51',
        },
        body: 'List-Unsubscribe=One-Click',
      })
    );
    expect(oneClickRes.status).toBe(200);
    expect(oneClickRes.headers.get('content-type')).toContain('application/json');
    expect(await oneClickRes.json()).toMatchObject({ unsubscribed: true });

    // 8. Disabled server plugin returns enabled=false on /subscription and 404 styled HTML on browser unsubscribe
    const hDisabled = await setupHarness({ enabled: false });
    const subDisabled = await hDisabled.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`, { headers: hDisabled.memberHeaders })
    );
    expect(subDisabled.status).toBe(200);
    expect(await subDisabled.json()).toMatchObject({ enabled: false });

    const unsubDisabledHtml = await hDisabled.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=any`, {
        headers: { accept: 'text/html' },
      })
    );
    expect(unsubDisabledHtml.status).toBe(404);
    expect(unsubDisabledHtml.headers.get('content-type')).toContain('text/html');
    expect(await unsubDisabledHtml.text()).toContain('Weekly updates unavailable');
  });

  it('hardens unsubscribe CSP, rejects oversized bodies with 413 before HMAC verification, and invalidates cache on privacy config changes', async () => {
    const h = await setupHarness({ withChanges: true, provider: 'resend' });

    // 1. Strict CSP includes script-src, img-src, object-src, base-uri, and form-action.
    const cspRes = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=invalid`, {
        headers: { accept: 'text/html' },
      })
    );
    const csp = cspRes.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("img-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'self'");

    // 2. Bodies exceeding 8 KiB return HTTP 413 on public unsubscribe and resubscribe routes.
    const hugeBody = `token=${'a'.repeat(9_000)}`;
    const unsub413 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': '203.0.113.99',
        },
        body: hugeBody,
      })
    );
    expect(unsub413.status).toBe(413);

    const resub413 = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/x-www-form-urlencoded',
          'cf-connecting-ip': '203.0.113.98',
        },
        body: hugeBody,
      })
    );
    expect(resub413.status).toBe(413);

    // 3. Cache invalidates immediately when siteConfig.privacy changes at the same head revision.
    const loadByTypesSpy = vi.spyOn(h.repository, 'loadActiveEntitiesByTypes');
    const firstPreview = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(firstPreview.status).toBe(200);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    h.siteConfig.privacy.livingCutoffYears = 150;
    const secondPreview = await h.server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, { headers: h.adminHeaders })
    );
    expect(secondPreview.status).toBe(200);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
  });

  it('parallelizes loadSettings D1 reads and reuses loaded settings on send-test, send-now, and onScheduled', async () => {
    const siteConfig = parseKinloomConfig({
      site: {
        title: 'The Jones Family Archive',
        familyName: 'Jones Family',
        gedcomSourceName: 'JONES_PARALLEL_TEST',
      },
    });
    const basePorts = createInMemoryServerPorts(siteConfig, {
      initialIso: '2026-12-06T14:00:00.000Z',
    });
    const baseSettingsStore = basePorts.pluginSettingsStore!;
    await baseSettingsStore.savePluginSettings({
      pluginId: WEEKLY_DIGEST_PLUGIN_ID,
      values: {
        enabled: true,
        delivery_provider: 'cloudflare_email',
        schedule_timezone: 'America/New_York',
        schedule_day_local: 'sunday',
        schedule_hour_local: 9,
        from_name: 'The Jones Family Archive',
        from_email: 'updates@archive.example.org',
      },
      secretMutations: [
        { key: 'resend_api_key', action: 'set', value: 're_parallel_123456' },
        { key: 'resend_webhook_secret', action: 'set', value: WEBHOOK_SECRET },
        { key: 'unsubscribe_hmac_secret', action: 'set', value: HMAC_SECRET },
      ],
      updatedBy: 'admin@archive.example.org',
      updatedAt: basePorts.clock.nowIso(),
    });

    await basePorts.repository.upsertUser({
      email: 'admin@archive.example.org',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: basePorts.clock.nowIso(),
      last_login_at: null,
    });

    let activeReads = 0;
    let maxActiveReads = 0;
    let getSettingsCalls = 0;
    let getSecretCalls = 0;
    const resetCounters = () => {
      activeReads = 0;
      maxActiveReads = 0;
      getSettingsCalls = 0;
      getSecretCalls = 0;
    };
    const trackRead = async <T>(fn: () => Promise<T>): Promise<T> => {
      activeReads += 1;
      if (activeReads > maxActiveReads) maxActiveReads = activeReads;
      await new Promise((resolve) => setTimeout(resolve, 10));
      try {
        return await fn();
      } finally {
        activeReads -= 1;
      }
    };
    const instrumentedSettingsStore = {
      adapterKind: baseSettingsStore.adapterKind,
      getSettings: (pluginId: string) => {
        getSettingsCalls += 1;
        return trackRead(() => baseSettingsStore.getSettings(pluginId));
      },
      getSecretValue: (pluginId: string, key: string) => {
        getSecretCalls += 1;
        return trackRead(() => baseSettingsStore.getSecretValue!(pluginId, key));
      },
      getSecretMetadata: (pluginId: string) => baseSettingsStore.getSecretMetadata(pluginId),
      savePluginSettings: (params: Parameters<typeof baseSettingsStore.savePluginSettings>[0]) =>
        baseSettingsStore.savePluginSettings(params),
    };

    const store = new InMemoryWeeklyDigestStore();
    const plugin = createWeeklyDigestPlugin({
      siteOrigin: ORIGIN,
      storeOverride: store,
      sleepImpl: async () => {},
    });
    const emailSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async () => ({ messageId: 'cf_parallel_1' }),
    };
    const ports = {
      ...basePorts,
      pluginSettingsStore: instrumentedSettingsStore,
      emailSender,
      plugins: [plugin],
    };
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports,
    });
    const adminToken = await signSessionToken({
      secret: SESSION_SECRET,
      clock: basePorts.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: 'admin@archive.example.org',
        display_name: 'Archive Admin',
        role: 'admin',
      },
    });
    const adminHeaders = {
      cookie: `${getSessionCookieName(true)}=${adminToken}`,
      origin: ORIGIN,
    };

    // 1. getStatus runs getSettings + all 4 getSecretValue calls in parallel (5 concurrent reads)
    resetCounters();
    const status = await plugin.getStatus?.({ ports, siteConfig, mode: 'private' });
    expect(status?.status).toBe('active');
    expect(getSettingsCalls).toBe(1);
    expect(getSecretCalls).toBe(4);
    expect(maxActiveReads).toBe(5);

    // 2. POST /send-test loads settings once and reuses them inside compileLiveDigest
    resetCounters();
    const sendTestRes = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, {
        method: 'POST',
        headers: adminHeaders,
      })
    );
    expect(sendTestRes.status).toBe(200);
    expect(getSettingsCalls).toBe(1);
    expect(getSecretCalls).toBe(4);
    expect(maxActiveReads).toBe(5);

    // 3. POST /send-now loads settings once and reuses them inside compileLiveDigest
    resetCounters();
    const sendNowRes = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
        method: 'POST',
        headers: { ...adminHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
    );
    expect(sendNowRes.status).toBe(200);
    expect(getSettingsCalls).toBe(1);
    expect(getSecretCalls).toBe(4);
    expect(maxActiveReads).toBe(5);

    // 4. onScheduled loads settings once and reuses them inside compileLiveDigest
    resetCounters();
    const deriveKey = vi.fn(async () => 'derived-fallback-hmac-secret-at-least-32-chars');
    await plugin.onScheduled?.({
      scheduledTime: basePorts.clock.now().getTime(),
      cron: '*/15 * * * *',
      ports,
      siteConfig,
      mode: 'private',
      siteOrigin: ORIGIN,
      derivePluginSigningKey: deriveKey,
    });
    expect(getSettingsCalls).toBe(1);
    expect(getSecretCalls).toBe(4);
    expect(maxActiveReads).toBe(5);
    expect(deriveKey).not.toHaveBeenCalled();

    // 5. GET /preview still loads settings when compileLiveDigest is called without preloaded settings
    resetCounters();
    const previewRes = await server.fetch(
      new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`, {
        headers: adminHeaders,
      })
    );
    expect(previewRes.status).toBe(200);
    expect(getSettingsCalls).toBe(1);
    expect(getSecretCalls).toBe(4);
    expect(maxActiveReads).toBe(5);
  });
});
