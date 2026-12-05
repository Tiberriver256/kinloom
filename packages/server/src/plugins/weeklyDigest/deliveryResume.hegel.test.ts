import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  type DigestDeliveryProvider,
  type FrozenDigestSnapshot,
  LEASE_TTL_MS,
  processDigestRunChunk,
} from './deliveryEngine.js';
import { type DigestRunRow, InMemoryWeeklyDigestStore } from './store.js';

const HEGEL_SETTINGS = {
  testCases: 24,
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

describe('weeklyDigest deliveryResume (24-case Hegel fault-injection suite)', () => {
  it('guarantees at-most-once delivery, zero stranded sending rows, frozen content consistency, and bounded termination', async () => {
    await hegel.testAsync(async (tc) => {
      const subscriberCount = tc.draw(gs.integers({ minValue: 1, maxValue: 65 }));
      const provider = tc.draw(gs.sampledFrom<DigestDeliveryProvider>(['resend', 'cloudflare_email']));
      const injectCrashAfterClaim = tc.draw(gs.booleans());
      const inject429Once = tc.draw(gs.booleans());
      const injectPerm422 = tc.draw(gs.booleans());

      const store = new InMemoryWeeklyDigestStore();
      const baseMs = Date.parse('2026-12-06T14:00:00.000Z');
      const emails: string[] = [];
      for (let i = 0; i < subscriberCount; i += 1) {
        const email = `member${i}@example.org`;
        emails.push(email);
        await store.upsertSubscriber({
          email,
          subscribed: true,
          consent_source: 'self_opt_in',
          nowIso: new Date(baseMs).toISOString(),
        });
      }

      const snapshot: FrozenDigestSnapshot = {
        subject: 'Weekly Archive Updates — Dec 1–6',
        htmlTemplate: '<p>Frozen Digest <a href="{{UNSUBSCRIBE_URL}}">Unsubscribe</a></p>',
        textTemplate: 'Frozen Digest {{UNSUBSCRIBE_URL}}',
        includedBatchIds: ['batch_1', 'batch_2'],
      };

      const runRow: DigestRunRow = {
        run_id: 'run_hegel_1',
        week_key: '2026-W49',
        trigger_kind: 'scheduled',
        triggered_by: 'cron',
        window_start: '2026-11-29T14:00:00.000Z',
        window_end: '2026-12-06T14:00:00.000Z',
        status: 'partial',
        lease_owner: null,
        lease_expires_at: null,
        last_heartbeat_at: null,
        tick_count: 0,
        frozen_digest_json: JSON.stringify(snapshot),
        batch_count: 2,
        recipient_count: subscriberCount,
        sent_count: 0,
        failed_count: 0,
        excluded_summary_json: null,
        subject: snapshot.subject,
        error_summary: null,
        started_at: new Date(baseMs).toISOString(),
        completed_at: null,
      };

      const created = await store.createRunWithDeliveries({ run: runRow, recipientEmails: emails });
      expect(created.created).toBe(true);

      // Single-active-run guard rejects concurrent second run
      const dupRun = await store.createRunWithDeliveries({
        run: { ...runRow, run_id: 'run_hegel_2', trigger_kind: 'manual' },
        recipientEmails: emails,
      });
      expect(dupRun).toEqual({ created: false, reason: 'ACTIVE_RUN_EXISTS' });

      // Optional crash_after_sending_cas simulation: claim 1 row on an orphaned lease
      if (injectCrashAfterClaim) {
        await store.claimDeliveriesForChunk({
          runId: runRow.run_id,
          leaseOwner: 'crashed-worker-0',
          chunkIndex: 0,
          limit: 1,
          nowIso: new Date(baseMs).toISOString(),
        });
      }

      const deliveredCounts = new Map<string, number>();
      const deliveredSubjects = new Set<string>();
      let rateLimitFired = false;

      const fetchMock = (async (_url: string | URL, init?: RequestInit) => {
        if (inject429Once && !rateLimitFired) {
          rateLimitFired = true;
          return new Response('rate limit', { status: 429 });
        }
        if (injectPerm422) {
          return new Response('E_RECIPIENT_SUPPRESSED', { status: 422 });
        }
        const items = JSON.parse(String(init?.body ?? '[]')) as Array<{
          to: string[];
          subject: string;
        }>;
        const ids = items.map((item, idx) => {
          const recipient = item.to[0] ?? '';
          deliveredCounts.set(recipient, (deliveredCounts.get(recipient) ?? 0) + 1);
          deliveredSubjects.add(item.subject);
          return { id: `re_${recipient}_${idx}` };
        });
        return new Response(JSON.stringify({ data: ids }), { status: 200 });
      }) as unknown as typeof fetch;

      const emailSender = {
        sendMagicLink: async () => {},
        sendEmail: async (msg: { to: string; subject: string }) => {
          if (injectPerm422) {
            throw new Error('E_RECIPIENT_SUPPRESSED');
          }
          deliveredCounts.set(msg.to, (deliveredCounts.get(msg.to) ?? 0) + 1);
          deliveredSubjects.add(msg.subject);
          return { messageId: `cf_${msg.to}` };
        },
      };

      // Drive ticks until terminal state (bounded <= 15 ticks)
      let currentMs = baseMs + LEASE_TTL_MS + 60_000;
      let finalStatus: DigestRunRow['status'] = 'partial';
      let ticks = 0;

      while (ticks < 15) {
        ticks += 1;
        const currentRun = await store.getRunById(runRow.run_id);
        expect(currentRun).not.toBeNull();
        if (!currentRun || (currentRun.status !== 'partial' && currentRun.status !== 'running')) {
          finalStatus = currentRun?.status ?? 'failed';
          break;
        }
        const res = await processDigestRunChunk({
          store,
          run: currentRun,
          provider,
          fromEmail: 'updates@archive.example.org',
          fromName: 'The Jones Family Archive',
          siteOrigin: 'https://archive.example.org',
          hmacSecret: 'hegel-hmac-secret-2026',
          resendApiKey: 're_test_123456',
          emailSender,
          leaseOwner: `worker-${ticks}`,
          nowDate: new Date(currentMs),
          fetchImpl: fetchMock,
          sleepImpl: async () => {},
        });
        finalStatus = res.status;
        if (finalStatus !== 'partial' && finalStatus !== 'running') {
          break;
        }
        currentMs += 20 * 60 * 1000; // advance 20m past backoff
      }

      // Bounded termination to a terminal state
      expect(['sent', 'partial_complete', 'failed']).toContain(finalStatus);

      // Frozen snapshot cleared on terminal state
      const terminalRun = await store.getRunById(runRow.run_id);
      expect(terminalRun?.frozen_digest_json).toBeNull();

      // Zero stranded 'sending' or 'pending' rows
      const finalDeliveries = await store.listDeliveriesForRun(runRow.run_id);
      expect(finalDeliveries.every((d) => d.status === 'sent' || d.status === 'failed_permanent')).toBe(true);

      // At-most-once delivery invariant per recipient
      for (const count of deliveredCounts.values()) {
        expect(count).toBeLessThanOrEqual(1);
      }

      // Frozen content consistency across all chunks
      expect(deliveredSubjects.size).toBeLessThanOrEqual(1);

      // included_batches recorded ONLY when sent_count > 0
      const included = await store.listIncludedBatchIds();
      if ((terminalRun?.sent_count ?? 0) > 0) {
        expect(included.has('batch_1')).toBe(true);
      } else {
        expect(included.size).toBe(0);
      }
    }, HEGEL_SETTINGS);
  });
});
