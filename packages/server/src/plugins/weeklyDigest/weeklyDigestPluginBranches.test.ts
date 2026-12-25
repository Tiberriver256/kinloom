import {
  type ArchiveBundle,
  asRevisionId,
  type BatchId,
  type BundleCache,
  type CachedBundleObject,
  type CallerPrincipal,
  type EmailSender,
  type KinloomServerPlugin,
  type KinloomServerPluginContext,
  type KinloomServerPluginScheduledContext,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../../index.js';
import { createSyntheticHistoricalPerson } from '../../testing/adapterContractSuite.js';
import { createWeeklyDigestPlugin, WEEKLY_DIGEST_PLUGIN_ID } from '../weeklyDigestPlugin.js';
import { type DigestRunRow, InMemoryWeeklyDigestStore } from './store.js';
import { signDigestToken } from './unsubscribeToken.js';

const ORIGIN = 'https://archive.example.com';
const HMAC_SECRET = 'synthetic-weekly-digest-hmac-secret-0123456789';
const INITIAL_ISO = '2026-12-06T14:00:00.000Z';

const ADMIN_PRINCIPAL: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'steward@example.org',
  display_name: 'Taylor Brown',
  role: 'admin',
};

const MEMBER_PRINCIPAL: Extract<CallerPrincipal, { kind: 'user' }> = {
  kind: 'user',
  email: 'alex@example.com',
  display_name: 'Alex Garcia',
  role: 'editor',
};

const ANON_PRINCIPAL: CallerPrincipal = { kind: 'anonymous' };

function makeConfig(overrides?: { title?: string; referenceYear?: number }): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: overrides?.title ?? 'Jones Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'JONES_BRANCH_TEST',
    },
    ...(overrides?.referenceYear !== undefined
      ? {
          privacy: {
            livingCutoffYears: 110,
            stripLivingPortraits: true,
            referenceYear: overrides.referenceYear,
          },
        }
      : {}),
  });
}

function findRoute(plugin: KinloomServerPlugin, method: string, pathPrefix: string) {
  const route = plugin.routes?.find(
    (entry) => entry.method.toUpperCase() === method.toUpperCase() && entry.pathPrefix === pathPrefix
  );
  if (!route) {
    throw new Error(`Missing route ${method} ${pathPrefix}`);
  }
  return route;
}

async function createFixture(opts?: {
  enabled?: boolean;
  provider?: 'resend' | 'cloudflare_email';
  siteOrigin?: string | undefined;
  resendApiKey?: string | undefined;
  hmacSecret?: string | null;
  withStoreOverride?: boolean;
  withFetchAndSleep?: boolean;
  siteConfig?: KinloomSiteConfig;
  initialIso?: string;
  bundleCacheOverride?: BundleCache | undefined;
}) {
  const siteConfig = opts?.siteConfig ?? makeConfig();
  const basePorts = createInMemoryServerPorts(siteConfig, {
    initialIso: opts?.initialIso ?? INITIAL_ISO,
  });
  const pluginSettingsStore = basePorts.pluginSettingsStore;
  if (!pluginSettingsStore) {
    throw new Error('Expected in-memory pluginSettingsStore');
  }
  const store = new InMemoryWeeklyDigestStore();

  await basePorts.repository.upsertUser({
    email: ADMIN_PRINCIPAL.email,
    display_name: ADMIN_PRINCIPAL.display_name,
    role: 'admin',
    added_by: 'bootstrap',
    added_at: basePorts.clock.nowIso(),
    last_login_at: null,
  });
  await basePorts.repository.upsertUser({
    email: MEMBER_PRINCIPAL.email,
    display_name: MEMBER_PRINCIPAL.display_name,
    role: 'editor',
    added_by: ADMIN_PRINCIPAL.email,
    added_at: basePorts.clock.nowIso(),
    last_login_at: null,
  });

  const secretMutations: Array<{ key: string; action: 'set' | 'clear'; value?: string }> = [];
  if (opts?.hmacSecret !== null) {
    secretMutations.push({
      key: 'unsubscribe_hmac_secret',
      action: 'set',
      value: opts?.hmacSecret ?? HMAC_SECRET,
    });
  }

  await pluginSettingsStore.savePluginSettings({
    pluginId: WEEKLY_DIGEST_PLUGIN_ID,
    values: {
      enabled: opts?.enabled ?? true,
      delivery_provider: opts?.provider ?? 'cloudflare_email',
      schedule_timezone: 'America/New_York',
      schedule_day_local: 'sunday',
      schedule_hour_local: 9,
      from_name: 'Jones Family Archive',
      from_email: 'steward@example.org',
    },
    secretMutations,
    updatedBy: ADMIN_PRINCIPAL.email,
    updatedAt: basePorts.clock.nowIso(),
  });

  const sentEmails: Array<{ to: string; subject: string }> = [];
  const emailSender: EmailSender = {
    sendMagicLink: async () => {},
    sendEmail: async (msg) => {
      sentEmails.push({ to: msg.to, subject: msg.subject });
      return { sent: true, messageId: `msg_${sentEmails.length}` };
    },
  };

  const ports = {
    ...basePorts,
    emailSender,
    bundleCache:
      opts && 'bundleCacheOverride' in opts
        ? (opts.bundleCacheOverride as BundleCache)
        : basePorts.bundleCache,
  };

  const plugin = createWeeklyDigestPlugin({
    ...(opts && 'siteOrigin' in opts
      ? opts.siteOrigin !== undefined
        ? { siteOrigin: opts.siteOrigin }
        : {}
      : { siteOrigin: ORIGIN }),
    ...(opts?.resendApiKey !== undefined ? { resendApiKey: opts.resendApiKey } : {}),
    ...(opts?.withStoreOverride === false ? {} : { storeOverride: store }),
    ...(opts?.withFetchAndSleep
      ? {
          fetchImpl: vi.fn(
            async () =>
              new Response(JSON.stringify({ data: [{ id: 're_branch_1' }] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
          ),
          sleepImpl: async () => {},
        }
      : {}),
  });

  const makeCtx = (params: {
    request: Request;
    principal?: CallerPrincipal;
    siteConfigOverride?: KinloomSiteConfig;
    mode?: 'private' | 'public';
    portsOverride?: typeof ports;
  }): KinloomServerPluginContext => ({
    request: params.request,
    url: new URL(params.request.url),
    principal: params.principal ?? ADMIN_PRINCIPAL,
    siteConfig: params.siteConfigOverride ?? siteConfig,
    ports: params.portsOverride ?? ports,
    mode: params.mode ?? 'private',
  });

  return {
    siteConfig,
    ports,
    clock: basePorts.clock,
    store,
    plugin,
    sentEmails,
    makeCtx,
  };
}

async function commitHistoricalPersonChange(
  fixture: Awaited<ReturnType<typeof createFixture>>,
  entityId: string,
  fullName: string,
  nowIso: string,
  batchId: BatchId | null = null
) {
  return fixture.ports.repository.commitAtomicMutations({
    batch_id: batchId,
    author: {
      author_id: ADMIN_PRINCIPAL.email,
      author_name: ADMIN_PRINCIPAL.display_name,
      author_type: 'human',
    },
    nowIso,
    operations: [
      {
        action: 'create',
        entity_type: 'person',
        entity_id: entityId,
        expected_parent_revision_id: null,
        summary: `Add ${fullName}`,
        has_primary_source: true,
        before_json: null,
        after_json: createSyntheticHistoricalPerson({
          id: entityId,
          full_name: fullName,
          birth_edtf: '1880-05-10',
          death_edtf: '1950-08-12',
        }),
      },
    ],
  });
}

function makePublicBundle(revisionId: ReturnType<typeof asRevisionId>): ArchiveBundle {
  return {
    meta: {
      build_mode: 'public',
      generated_at: INITIAL_ISO,
      max_revision_id: revisionId,
      counts: {
        people: 0,
        living_redacted: 0,
        events: 0,
        residence_spans: 0,
        places: 0,
        sources: 0,
        media: 0,
        narratives: 0,
      },
    },
    people: [],
    events: [],
    places: [],
    sources: [],
    media: [],
    narratives: [],
    kinship: [],
    residence_spans: [],
    place_ancestors: {},
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('weeklyDigestPlugin uncovered branch behavior', () => {
  it('handles JSON and HTML content negotiation on GET unsubscribe for disabled, missing HMAC, invalid token, and archive href schemes', async () => {
    const disabled = await createFixture({ enabled: false, siteOrigin: 'http://archive.example.com' });
    const getUnsubDisabled = findRoute(disabled.plugin, 'GET', '/api/plugins/weekly-digest/unsubscribe');

    const jsonDisabled = await getUnsubDisabled.handle(
      disabled.makeCtx({
        request: new Request('http://archive.example.com/api/plugins/weekly-digest/unsubscribe', {
          headers: { accept: 'application/json' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(jsonDisabled.status).toBe(404);
    expect(jsonDisabled.headers.get('content-type')).toContain('application/json');

    const htmlDisabled = await getUnsubDisabled.handle(
      disabled.makeCtx({
        request: new Request('http://archive.example.com/api/plugins/weekly-digest/unsubscribe', {
          headers: { accept: 'text/html, application/json' },
        }),
        principal: ANON_PRINCIPAL,
        siteConfigOverride: {
          ...disabled.siteConfig,
          site: { ...disabled.siteConfig.site, title: '' },
        },
      })
    );
    expect(htmlDisabled.status).toBe(404);
    const htmlDisabledBody = await htmlDisabled.text();
    expect(htmlDisabledBody).toContain('Return to Family Archive');
    expect(htmlDisabledBody).toContain('href="http://archive.example.com/"');

    const noHmac = await createFixture({ hmacSecret: null, siteOrigin: 'ftp://archive.example.com' });
    const getUnsubNoHmac = findRoute(noHmac.plugin, 'GET', '/api/plugins/weekly-digest/unsubscribe');

    const jsonNoHmac = await getUnsubNoHmac.handle(
      noHmac.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          headers: { accept: 'application/json' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(jsonNoHmac.status).toBe(503);

    const htmlNoHmac = await getUnsubNoHmac.handle(
      noHmac.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(htmlNoHmac.status).toBe(503);
    expect(await htmlNoHmac.text()).toContain('href="/"');

    const active = await createFixture({ siteOrigin: 'not-a-valid-url' });
    const getUnsubActive = findRoute(active.plugin, 'GET', '/api/plugins/weekly-digest/unsubscribe');
    const jsonInvalid = await getUnsubActive.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=bad`, {
          headers: { accept: 'application/json' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(jsonInvalid.status).toBe(400);
    expect(await jsonInvalid.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });

    const htmlInvalid = await getUnsubActive.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=bad`, {
          headers: { accept: 'text/html' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(htmlInvalid.status).toBe(400);
    expect(await htmlInvalid.text()).toContain('href="/"');
  });

  it('extracts tokens across content-length, null body, empty stream chunk, non-POST, JSON, and form-urlencoded branches', async () => {
    const fixture = await createFixture();
    const postUnsub = findRoute(fixture.plugin, 'POST', '/api/plugins/weekly-digest/unsubscribe');
    const validToken = await signDigestToken(
      {
        purpose: 'unsub',
        canonicalOrigin: ORIGIN,
        email: MEMBER_PRINCIPAL.email,
        subscriptionNonce: 1,
        issuedAtUnix: Math.floor(fixture.clock.now().getTime() / 1000),
      },
      HMAC_SECRET
    );

    // Non-POST request with no query token falls through extractDigestToken -> 400 invalid token
    const nonPostRes = await postUnsub.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'GET',
          headers: { accept: 'text/html', 'cf-connecting-ip': '198.51.100.1' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(nonPostRes.status).toBe(400);

    // Oversized JSON content-length header -> 413 HTML
    const oversizedJsonHtml = await postUnsub.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/json',
            'content-length': '99999',
            'cf-connecting-ip': '198.51.100.2',
          },
          body: '{}',
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(oversizedJsonHtml.status).toBe(413);
    expect(await oversizedJsonHtml.text()).toContain('Request too large');

    // Non-numeric content-length + JSON with non-string token -> 400
    const nonStringToken = await postUnsub.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': 'abc',
            'cf-connecting-ip': '198.51.100.3',
          },
          body: JSON.stringify({ token: 42 }),
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(nonStringToken.status).toBe(400);

    // Request with body === null (short text and oversized text)
    const nullBodySmallReq = new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.4',
      },
      body: JSON.stringify({ token: validToken }),
    });
    Object.defineProperty(nullBodySmallReq, 'body', { value: null });
    const nullBodySmallRes = await postUnsub.handle(
      fixture.makeCtx({ request: nullBodySmallReq, principal: ANON_PRINCIPAL })
    );
    expect(nullBodySmallRes.status).toBe(200);

    const nullBodyBigReq = new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.5',
      },
      body: JSON.stringify({ token: 'x'.repeat(9000) }),
    });
    Object.defineProperty(nullBodyBigReq, 'body', { value: null });
    const nullBodyBigRes = await postUnsub.handle(
      fixture.makeCtx({ request: nullBodyBigReq, principal: ANON_PRINCIPAL })
    );
    expect(nullBodyBigRes.status).toBe(413);

    // Stream returning an undefined chunk before closing
    const streamReq = new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': '198.51.100.6',
      },
      body: 'other=1',
    });
    const fakeBody = {
      getReader: () => {
        let step = 0;
        return {
          read: async () => {
            step += 1;
            if (step === 1) {
              return { done: false, value: undefined };
            }
            if (step === 2) {
              return { done: false, value: new TextEncoder().encode('other=1') };
            }
            return { done: true, value: undefined };
          },
          cancel: async () => {},
          releaseLock: () => {},
        };
      },
    };
    Object.defineProperty(streamReq, 'body', { value: fakeBody });
    const streamFormRes = await postUnsub.handle(
      fixture.makeCtx({ request: streamReq, principal: ANON_PRINCIPAL })
    );
    expect(streamFormRes.status).toBe(400);

    // Valid token via form-urlencoded for non-existing subscriber returns HTML 200
    const missingSubHtml = await postUnsub.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/x-www-form-urlencoded',
            'cf-connecting-ip': '198.51.100.7',
          },
          body: `token=${encodeURIComponent(validToken)}`,
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(missingSubHtml.status).toBe(200);
    expect(await missingSubHtml.text()).toContain('You are unsubscribed');
  });

  it('covers HTML error responses and empty-title fallback on POST unsubscribe and POST resubscribe', async () => {
    const disabled = await createFixture({ enabled: false });
    const postUnsubDisabled = findRoute(disabled.plugin, 'POST', '/api/plugins/weekly-digest/unsubscribe');
    const postResubDisabled = findRoute(disabled.plugin, 'POST', '/api/plugins/weekly-digest/resubscribe');

    const emptyTitleCfg = {
      ...disabled.siteConfig,
      site: { ...disabled.siteConfig.site, title: '' },
    };
    expect(
      (
        await postUnsubDisabled.handle(
          disabled.makeCtx({
            request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
              method: 'POST',
              headers: { accept: 'text/html' },
            }),
            principal: ANON_PRINCIPAL,
            siteConfigOverride: emptyTitleCfg,
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await postResubDisabled.handle(
          disabled.makeCtx({
            request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
              method: 'POST',
              headers: { accept: 'text/html' },
            }),
            principal: ANON_PRINCIPAL,
            siteConfigOverride: emptyTitleCfg,
          })
        )
      ).status
    ).toBe(404);

    const noHmac = await createFixture({ hmacSecret: null });
    const postUnsubNoHmac = findRoute(noHmac.plugin, 'POST', '/api/plugins/weekly-digest/unsubscribe');
    const postResubNoHmac = findRoute(noHmac.plugin, 'POST', '/api/plugins/weekly-digest/resubscribe');
    expect(
      (
        await postUnsubNoHmac.handle(
          noHmac.makeCtx({
            request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe`, {
              method: 'POST',
              headers: { accept: 'text/html' },
            }),
            principal: ANON_PRINCIPAL,
          })
        )
      ).status
    ).toBe(503);
    expect(
      (
        await postResubNoHmac.handle(
          noHmac.makeCtx({
            request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
              method: 'POST',
              headers: { accept: 'text/html' },
            }),
            principal: ANON_PRINCIPAL,
          })
        )
      ).status
    ).toBe(503);

    const active = await createFixture();
    const postUnsub = findRoute(active.plugin, 'POST', '/api/plugins/weekly-digest/unsubscribe');
    const postResub = findRoute(active.plugin, 'POST', '/api/plugins/weekly-digest/resubscribe');

    // Oversized JSON on resubscribe returns HTML 413
    const resubTooBig = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/json',
            'content-length': '12000',
            'cf-connecting-ip': '198.51.100.10',
          },
          body: '{}',
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubTooBig.status).toBe(413);

    // Invalid token HTML on resubscribe
    const resubBadToken = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe?token=bad`, {
          method: 'POST',
          headers: { accept: 'text/html', 'cf-connecting-ip': '198.51.100.11' },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubBadToken.status).toBe(400);

    // Suppressed subscriber HTML on resubscribe
    const suppressedRow = await active.store.upsertSubscriber({
      email: MEMBER_PRINCIPAL.email,
      subscribed: false,
      consent_source: 'self_opt_in',
      display_name: MEMBER_PRINCIPAL.display_name,
      bumpNonce: true,
      nowIso: active.clock.nowIso(),
    });
    await active.store.suppressSubscriber(MEMBER_PRINCIPAL.email, 'hard_bounce', active.clock.nowIso());
    const suppressedToken = await signDigestToken(
      {
        purpose: 'resub',
        canonicalOrigin: ORIGIN,
        email: MEMBER_PRINCIPAL.email,
        subscriptionNonce: suppressedRow.subscription_nonce,
        issuedAtUnix: Math.floor(active.clock.now().getTime() / 1000),
      },
      HMAC_SECRET
    );
    const resubSuppressed = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.12',
          },
          body: JSON.stringify({ token: suppressedToken }),
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubSuppressed.status).toBe(403);
    expect(await resubSuppressed.text()).toContain('Email delivery paused');

    // Inactive/non-member subscriber HTML on resubscribe
    const formerEmail = 'zhangwei@example.com';
    const formerRow = await active.store.upsertSubscriber({
      email: formerEmail,
      subscribed: false,
      consent_source: 'self_opt_in',
      display_name: 'Zhang Wei',
      bumpNonce: true,
      nowIso: active.clock.nowIso(),
    });
    const formerToken = await signDigestToken(
      {
        purpose: 'resub',
        canonicalOrigin: ORIGIN,
        email: formerEmail,
        subscriptionNonce: formerRow.subscription_nonce,
        issuedAtUnix: Math.floor(active.clock.now().getTime() / 1000),
      },
      HMAC_SECRET
    );
    const resubInactive = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe`, {
          method: 'POST',
          headers: {
            accept: 'text/html',
            'content-type': 'application/json',
            'cf-connecting-ip': '198.51.100.13',
          },
          body: JSON.stringify({ token: formerToken }),
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubInactive.status).toBe(403);
    expect(await resubInactive.text()).toContain('Active archive membership required');

    // Exhaust invalid-token rate limiter (20 failures) for one IP, then check HTML 429 on both unsub and resub
    const blockedIp = '198.51.100.99';
    for (let i = 0; i < 20; i += 1) {
      await postUnsub.handle(
        active.makeCtx({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=invalid_${i}`, {
            method: 'POST',
            headers: { 'cf-connecting-ip': blockedIp },
          }),
          principal: ANON_PRINCIPAL,
        })
      );
    }
    const unsubBlockedHtml = await postUnsub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/unsubscribe?token=invalid_x`, {
          method: 'POST',
          headers: { accept: 'text/html', 'cf-connecting-ip': blockedIp },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(unsubBlockedHtml.status).toBe(429);

    const resubBlockedHtml = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe?token=invalid_x`, {
          method: 'POST',
          headers: { accept: 'text/html', 'cf-connecting-ip': blockedIp },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubBlockedHtml.status).toBe(429);

    const resubBlockedJson = await postResub.handle(
      active.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/resubscribe?token=invalid_x`, {
          method: 'POST',
          headers: { 'cf-connecting-ip': blockedIp },
        }),
        principal: ANON_PRINCIPAL,
      })
    );
    expect(resubBlockedJson.status).toBe(429);
  });

  it('handles missing pluginDb when storeOverride is absent and evaluates subscription suppression state', async () => {
    const noStore = await createFixture({ withStoreOverride: false });
    const previewRoute = findRoute(noStore.plugin, 'GET', '/api/plugins/weekly-digest/preview');
    await expect(
      previewRoute.handle(
        noStore.makeCtx({
          request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        })
      )
    ).rejects.toThrow('Weekly digest plugin requires a scoped PluginDatabasePort');

    const withStore = await createFixture();
    const getSub = findRoute(withStore.plugin, 'GET', '/api/plugins/weekly-digest/subscription');

    await withStore.store.upsertSubscriber({
      email: MEMBER_PRINCIPAL.email,
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: MEMBER_PRINCIPAL.display_name,
      nowIso: withStore.clock.nowIso(),
    });
    const activeRes = await getSub.handle(
      withStore.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
        principal: MEMBER_PRINCIPAL,
      })
    );
    expect(await activeRes.json()).toMatchObject({ subscribed: true, suppressed: false });

    await withStore.store.suppressSubscriber(MEMBER_PRINCIPAL.email, 'complaint', withStore.clock.nowIso());
    const suppressedRes = await getSub.handle(
      withStore.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/subscription`),
        principal: MEMBER_PRINCIPAL,
      })
    );
    expect(await suppressedRes.json()).toMatchObject({
      subscribed: false,
      suppressed: true,
      suppression_reason: 'complaint',
    });
  });

  it('covers quiet-week empty title, invalid windowEnd, cache invalidation/retention, and bundleCache branches', async () => {
    const fixture = await createFixture();
    const preview = findRoute(fixture.plugin, 'GET', '/api/plugins/weekly-digest/preview');

    // Quiet week with empty site title and invalid clock.nowIso() -> falls back to static subject and empty milestones
    const origNowIso = fixture.clock.nowIso.bind(fixture.clock);
    const nowIsoSpy = vi.spyOn(fixture.clock, 'nowIso').mockReturnValue('not-a-date');
    const quietEmptyTitle = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: {
          ...fixture.siteConfig,
          site: { ...fixture.siteConfig.site, title: '' },
        },
      })
    );
    expect(quietEmptyTitle.status).toBe(200);
    const quietEmptyBody = (await quietEmptyTitle.json()) as {
      digest: { upcomingMilestones: unknown[]; subject: string };
    };
    expect(quietEmptyBody.digest.upcomingMilestones).toEqual([]);
    expect(quietEmptyBody.digest.subject).toContain('Weekly Archive Updates');
    nowIsoSpy.mockImplementation(origNowIso);

    // Quiet cache replacement: configKey differs
    const sharedNoRefYearCfg = makeConfig({ title: 'Morgan Lee Archive' });
    const quietConfigChange = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
      })
    );
    expect(quietConfigChange.status).toBe(200);

    // Quiet cache replacement: identical configKey, different referenceYear (via clock year)
    fixture.clock.setIso('2027-12-06T14:00:00.000Z');
    const quietYearChange = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
      })
    );
    expect(quietYearChange.status).toBe(200);

    // Quiet cache NOT replaced when loaded.head_revision_id < slot.quiet.headRevisionId
    const origGetHead = fixture.ports.repository.getHeadRevisionId.bind(fixture.ports.repository);
    const origLoadByTypes = fixture.ports.repository.loadActiveEntitiesByTypes?.bind(
      fixture.ports.repository
    );
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(10));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(10) };
      });
    }
    await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
      })
    );
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(5));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(5) };
      });
    }
    const quietLowerRev = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
      })
    );
    expect(quietLowerRev.status).toBe(200);

    // Now trigger active digest while slot.quiet has headRevisionId=10:
    // Case A: active loaded.head_revision_id=6 (< 10), same configKey, same referenceYear -> keeps slot.quiet
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockImplementation(origGetHead);
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(origLoadByTypes);
    }
    await commitHistoricalPersonChange(fixture, 'per_hist_1', 'Sidney Jones', '2027-12-05T12:00:00.000Z');
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(6));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(6) };
      });
    }
    const repoWithoutBatch = { ...fixture.ports.repository };
    delete repoWithoutBatch.listRevisionBatchesByIds;
    const activeRetainsQuiet = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
        portsOverride: {
          ...fixture.ports,
          bundleCache: undefined as unknown as BundleCache,
          repository: repoWithoutBatch,
        },
      })
    );
    expect(activeRetainsQuiet.status).toBe(200);

    // Case B: active digest with same configKey and different referenceYear clears slot.quiet
    fixture.clock.setIso('2028-12-06T14:00:00.000Z');
    await commitHistoricalPersonChange(fixture, 'per_hist_2', 'Taylor Brown', '2028-12-05T12:00:00.000Z');
    const activeClearsQuietYear = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: sharedNoRefYearCfg,
        portsOverride: {
          ...fixture.ports,
          bundleCache: {
            hasWarmMemo: () => true,
            getCachedFromMemo: () => ({ status: 'miss' as const }),
            getCached: async () => ({ status: 'miss' as const }),
          } as unknown as BundleCache,
        },
      })
    );
    expect(activeClearsQuietYear.status).toBe(200);

    // Case C: active digest with different configKey
    const activeClearsQuietConfig = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        siteConfigOverride: makeConfig({ title: 'Jones Family Archive', referenceYear: 2027 }),
        portsOverride: {
          ...fixture.ports,
          bundleCache: {
            hasWarmMemo: () => true,
            getCachedFromMemo: () => ({ status: 'miss' as const }),
            getCached: async () => ({ status: 'miss' as const }),
          } as unknown as BundleCache,
        },
      })
    );
    expect(activeClearsQuietConfig.status).toBe(200);

    // Case C: bundleCache returning wrong revision_id with ReadableStream body cancels the stream
    // and bundleCache returning non-object parsedBundle triggers isUsablePublicArchiveBundle false
    const streamCancelled = vi.fn();
    const mismatchedStream = new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        streamCancelled();
      },
    });
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(7));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(7) };
      });
    }
    const mismatchRes = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        portsOverride: {
          ...fixture.ports,
          bundleCache: {
            hasWarmMemo: () => false,
            getCached: async () => ({
              status: 'hit' as const,
              object: {
                revision_id: asRevisionId(99),
                body: mismatchedStream,
              } as CachedBundleObject,
            }),
          } as unknown as BundleCache,
        },
      })
    );
    expect(mismatchRes.status).toBe(200);
    expect(streamCancelled).toHaveBeenCalledTimes(1);

    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(8));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(8) };
      });
    }
    const nonObjectBundleRes = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        portsOverride: {
          ...fixture.ports,
          bundleCache: {
            hasWarmMemo: () => true,
            getCachedFromMemo: () => ({
              status: 'hit' as const,
              object: {
                revision_id: asRevisionId(8),
                etag: '"rev-8"',
                byteLength: 4,
                generated_at: INITIAL_ISO,
                body: JSON.stringify(null),
              },
            }),
          } as unknown as BundleCache,
        },
      })
    );
    expect(nonObjectBundleRes.status).toBe(200);

    // Also hit valid public bundle cache hit with revision match to ensure clean baseline
    vi.spyOn(fixture.ports.repository, 'getHeadRevisionId').mockResolvedValue(asRevisionId(9));
    if (origLoadByTypes) {
      vi.spyOn(fixture.ports.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
        const res = await origLoadByTypes(types);
        return { ...res, head_revision_id: asRevisionId(9) };
      });
    }
    const validCacheRes = await preview.handle(
      fixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/preview`),
        portsOverride: {
          ...fixture.ports,
          bundleCache: {
            getCached: async () => ({
              status: 'hit' as const,
              object: {
                revision_id: asRevisionId(9),
                body: JSON.stringify(makePublicBundle(asRevisionId(9))),
                parsedBundle: makePublicBundle(asRevisionId(9)),
              } as CachedBundleObject,
            }),
          } as unknown as BundleCache,
        },
      })
    );
    expect(validCacheRes.status).toBe(200);
  });

  it('covers onScheduled without fetchImpl/sleepImpl, omitted mode, and createRunWithDeliveries race', async () => {
    const fixture = await createFixture({ provider: 'cloudflare_email', withFetchAndSleep: false });
    await fixture.store.upsertSubscriber({
      email: MEMBER_PRINCIPAL.email,
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: MEMBER_PRINCIPAL.display_name,
      nowIso: fixture.clock.nowIso(),
    });
    await commitHistoricalPersonChange(fixture, 'per_sched_1', 'Sidney Jones', '2026-12-05T12:00:00.000Z');

    // Race: createRunWithDeliveries returns { created: false } -> skips delivery
    const createSpy = vi
      .spyOn(fixture.store, 'createRunWithDeliveries')
      .mockResolvedValueOnce({ created: false, reason: 'ACTIVE_RUN_EXISTS' });
    const scheduledCtx: KinloomServerPluginScheduledContext = {
      cron: '0 * * * *',
      scheduledTime: fixture.clock.now().getTime(),
      siteConfig: fixture.siteConfig,
      ports: fixture.ports,
      mode: undefined as unknown as 'private',
      siteOrigin: ORIGIN,
    };
    await fixture.plugin.onScheduled?.(scheduledCtx);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(fixture.sentEmails).toHaveLength(0);
    createSpy.mockRestore();

    // Seed an active run and resume it via onScheduled without fetchImpl/sleepImpl
    const activeRun: DigestRunRow = {
      run_id: 'run_resume_branch',
      week_key: '2026-W49',
      trigger_kind: 'scheduled',
      triggered_by: 'cron',
      window_start: '2026-11-29T14:00:00.000Z',
      window_end: INITIAL_ISO,
      status: 'partial',
      lease_owner: null,
      lease_expires_at: null,
      last_heartbeat_at: INITIAL_ISO,
      tick_count: 0,
      frozen_digest_json: JSON.stringify({
        subject: 'Weekly Updates',
        htmlTemplate: '<p>{{DISPLAY_NAME}} <a href="{{UNSUBSCRIBE_URL}}">unsub</a></p>',
        textTemplate: '{{DISPLAY_NAME}} {{UNSUBSCRIBE_URL}}',
        includedBatchIds: [],
      }),
      batch_count: 0,
      recipient_count: 1,
      sent_count: 0,
      failed_count: 0,
      excluded_summary_json: '{}',
      subject: 'Weekly Updates',
      error_summary: null,
      started_at: INITIAL_ISO,
      completed_at: null,
    };
    await fixture.store.createRunWithDeliveries({
      run: activeRun,
      recipientEmails: [MEMBER_PRINCIPAL.email],
    });
    await fixture.plugin.onScheduled?.({
      cron: '0 * * * *',
      scheduledTime: fixture.clock.now().getTime(),
      siteConfig: fixture.siteConfig,
      ports: fixture.ports,
      mode: 'private',
      siteOrigin: ORIGIN,
    });
    expect(fixture.sentEmails).toHaveLength(1);
    expect((await fixture.store.getCronState())?.last_outcome).toBe('resumed_active_run');
  });

  it('covers send-test Resend without injected fetchImpl/sleepImpl and send-now partial 202 response', async () => {
    const resendFixture = await createFixture({
      provider: 'resend',
      resendApiKey: 're_synthetic_key_001',
      withFetchAndSleep: false,
    });
    const fetchStub = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
    );
    vi.stubGlobal('fetch', fetchStub);

    const sendTest = findRoute(resendFixture.plugin, 'POST', '/api/plugins/weekly-digest/send-test');
    const testRes = await sendTest.handle(
      resendFixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-test`, { method: 'POST' }),
        principal: ADMIN_PRINCIPAL,
      })
    );
    expect(testRes.status).toBe(200);
    expect(fetchStub).toHaveBeenCalledTimes(1);

    // send-now with transient sendEmail failure yields status 'partial' and HTTP 202
    const manualFixture = await createFixture({
      provider: 'cloudflare_email',
      withFetchAndSleep: false,
    });
    await manualFixture.store.upsertSubscriber({
      email: MEMBER_PRINCIPAL.email,
      subscribed: true,
      consent_source: 'self_opt_in',
      display_name: MEMBER_PRINCIPAL.display_name,
      nowIso: manualFixture.clock.nowIso(),
    });
    await commitHistoricalPersonChange(
      manualFixture,
      'per_manual_1',
      'Sidney Jones',
      '2026-12-05T12:00:00.000Z'
    );
    const failingSender: EmailSender = {
      sendMagicLink: async () => {},
      sendEmail: async () => {
        throw new Error('Transient SMTP timeout');
      },
    };
    const sendNow = findRoute(manualFixture.plugin, 'POST', '/api/plugins/weekly-digest/send-now');
    const nowRes = await sendNow.handle(
      manualFixture.makeCtx({
        request: new Request(`${ORIGIN}/api/plugins/weekly-digest/send-now`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        }),
        portsOverride: { ...manualFixture.ports, emailSender: failingSender },
      })
    );
    expect(nowRes.status).toBe(202);
    expect(await nowRes.json()).toMatchObject({ status: 'partial', failed_count: 0 });
  });
});
