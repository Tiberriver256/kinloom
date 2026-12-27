import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../../adapters/inMemory.js';
import { createKinloomServer } from '../router.js';
import { getSessionCookieName, signSessionToken } from '../session.js';

const ORIGIN = 'https://alder.example.com';
const SESSION_SECRET = 'test-secret-for-onboarding-emails-001';

async function makeUserCookie(
  email: string,
  role: 'admin' | 'editor' | 'viewer',
  displayName: string
): Promise<string> {
  const clock = {
    now: () => new Date('2026-11-29T12:00:00Z'),
    nowIso: () => '2026-11-29T12:00:00.000Z',
    currentYear: () => 2026,
  };
  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email, role, display_name: displayName },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function createFixture(options?: {
  readonly emailConfigured?: boolean;
  readonly failSendEmail?: boolean;
  readonly mode?: 'private' | 'public';
  readonly dynamicOg?: boolean;
}) {
  const siteConfig = parseKinloomConfig({
    site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_EMAIL' },
    ...(options?.dynamicOg ? { brand: { dynamicOg: true } } : {}),
  });
  const ports = createInMemoryServerPorts(siteConfig);
  const emailSender = {
    adapterKind: 'test-email',
    configured: options?.emailConfigured ?? true,
    sentEmails: ports.emailSender.sentEmails,
    sendMagicLink: ports.emailSender.sendMagicLink.bind(ports.emailSender),
    sendEmail: options?.failSendEmail
      ? async () => {
          throw new Error('SMTP provider timeout');
        }
      : ports.emailSender.sendEmail.bind(ports.emailSender),
  };

  const makeServer = () =>
    createKinloomServer({
      siteConfig,
      mode: options?.mode ?? 'private',
      ports: {
        ...ports,
        emailSender,
      },
      sessionSecret: SESSION_SECRET,
    });

  const server = makeServer();

  return { siteConfig, ports, emailSender, server, makeServer };
}

describe('Direct server-side welcome & invite email delivery', () => {
  it('exposes capabilities.canSendEmail based on EmailSender configuration', async () => {
    const configured = createFixture({ emailConfigured: true });
    const adminCookie = await makeUserCookie('admin@alder.example.com', 'admin', 'Micah Alder');
    await configured.ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah Alder',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });

    const meConfigured = await configured.server.fetch(
      new Request(`${ORIGIN}/api/auth/me`, { headers: { cookie: adminCookie } })
    );
    expect(meConfigured.status).toBe(200);
    const meConfiguredJson = (await meConfigured.json()) as {
      capabilities: { canSendEmail?: boolean };
      authProviders: { magicLink: boolean };
    };
    expect(meConfiguredJson.capabilities.canSendEmail).toBe(true);
    expect(meConfiguredJson.authProviders.magicLink).toBe(true);

    const unconfigured = createFixture({ emailConfigured: false });
    const meUnconfigured = await unconfigured.server.fetch(
      new Request(`${ORIGIN}/api/auth/me`, { headers: { cookie: adminCookie } })
    );
    expect(meUnconfigured.status).toBe(200);
    const meUnconfiguredJson = (await meUnconfigured.json()) as {
      capabilities: { canSendEmail?: boolean };
      authProviders: { magicLink: boolean };
    };
    expect(meUnconfiguredJson.capabilities.canSendEmail).toBe(false);
    expect(meUnconfiguredJson.authProviders.magicLink).toBe(false);
  });

  it('sends a branded welcome email on POST /api/admin/users when send_welcome_email is true and preserves user on email failure', async () => {
    const { server, ports } = createFixture({ emailConfigured: true });
    const adminCookie = await makeUserCookie('admin@alder.example.com', 'admin', 'Micah Alder');
    await ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah Alder',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });

    // 1. Create member with send_welcome_email: true -> 201, email_sent: true
    const createRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'clara@alder.example.com',
          display_name: 'Clara Alder',
          role: 'editor',
          send_welcome_email: true,
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const createJson = (await createRes.json()) as {
      user: { email: string; display_name: string; role: string };
      email_sent: boolean;
    };
    expect(createJson.user.email).toBe('clara@alder.example.com');
    expect(createJson.email_sent).toBe(true);
    expect(ports.emailSender.sentEmails).toHaveLength(1);
    const sentWelcome = ports.emailSender.sentEmails[0]!;
    expect(sentWelcome.to).toBe('clara@alder.example.com');
    expect(sentWelcome.subject).toContain('Welcome to Alder Family Archive');
    expect(sentWelcome.html).toContain('Clara Alder');
    expect(sentWelcome.html).toContain('Sign in to the Archive');
    expect(sentWelcome.html).toContain(`${ORIGIN}/`);
    expect(sentWelcome.text).toContain('Clara Alder');

    // 2. Create member without send_welcome_email -> no email sent
    const silentRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'sidney@alder.example.com',
          display_name: 'Sidney Jones',
          role: 'viewer',
        }),
      })
    );
    expect(silentRes.status).toBe(201);
    const silentJson = (await silentRes.json()) as { email_sent: boolean };
    expect(silentJson.email_sent).toBe(false);
    expect(ports.emailSender.sentEmails).toHaveLength(1);

    // 3. Failing email adapter leaves newly created member intact and reports email_sent: false
    const failing = createFixture({ emailConfigured: true, failSendEmail: true });
    await failing.ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah Alder',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    const failRes = await failing.server.fetch(
      new Request(`${ORIGIN}/api/admin/users`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alex@alder.example.com',
          display_name: 'Alex Garcia',
          role: 'viewer',
          send_welcome_email: true,
        }),
      })
    );
    expect(failRes.status).toBe(201);
    const failJson = (await failRes.json()) as {
      user: { email: string };
      email_sent: boolean;
      email_error?: string;
    };
    expect(failJson.user.email).toBe('alex@alder.example.com');
    expect(failJson.email_sent).toBe(false);
    expect(failJson.email_error).toBeTruthy();
    expect(await failing.ports.repository.getUser('alex@alder.example.com')).not.toBeNull();
  });

  it('creates and emails admin invites via POST /api/admin/invites and POST /api/admin/invites/:token/send', async () => {
    const { server, ports } = createFixture({ emailConfigured: true });
    const adminCookie = await makeUserCookie('admin@alder.example.com', 'admin', 'Micah Alder');
    await ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah Alder',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });

    // 1. Invalid recipient email on POST /api/admin/invites -> 400 and does not create invite
    const badRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          label: 'Bad Email Invite',
          recipient_email: 'Clara <clara@example.com>',
        }),
      })
    );
    expect(badRes.status).toBe(400);
    expect(await ports.repository.listInvites()).toHaveLength(0);

    // 2. Valid recipient email on POST /api/admin/invites -> 201, email_sent: true
    const createRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          label: 'Spring Reunion',
          expires_in_days: 14,
          recipient_email: 'relative@alder.example.com',
          personal_note: 'Hope you enjoy the family photos!',
        }),
      })
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      invite: { token: string; label: string };
      invite_url: string;
      email_sent: boolean;
    };
    expect(created.email_sent).toBe(true);
    expect(ports.emailSender.sentEmails).toHaveLength(1);
    const inviteMail = ports.emailSender.sentEmails[0]!;
    expect(inviteMail.to).toBe('relative@alder.example.com');
    expect(inviteMail.replyTo).toBe('admin@alder.example.com');
    expect(inviteMail.html).toContain(`${ORIGIN}/invite/${created.invite.token}`);
    expect(inviteMail.html).toContain('Alder Family Archive');
    expect(inviteMail.html).toContain('Hope you enjoy the family photos!');
    expect(inviteMail.html).toContain('stays active until');

    // 3. Send existing active invite to another relative via POST /api/admin/invites/:token/send
    const resendRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/${created.invite.token}/send`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'cousin@alder.example.com',
          personal_note: 'Here is our family archive link.',
        }),
      })
    );
    expect(resendRes.status).toBe(200);
    expect(await resendRes.json()).toEqual({
      email_sent: true,
      recipient_email: 'cousin@alder.example.com',
    });
    expect(ports.emailSender.sentEmails).toHaveLength(2);
    expect(ports.emailSender.sentEmails[1]?.replyTo).toBe('admin@alder.example.com');

    // 4. Invalid email on /send -> 400
    const badSendRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/${created.invite.token}/send`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'not-an-email' }),
      })
    );
    expect(badSendRes.status).toBe(400);

    // 5. Revoked invite cannot be emailed -> 400
    await ports.repository.revokeInvite(created.invite.token, '2026-11-29T12:05:00.000Z');
    const revokedSendRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/${created.invite.token}/send`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'cousin@alder.example.com' }),
      })
    );
    expect(revokedSendRes.status).toBe(400);

    // 6. Expired invite cannot be emailed -> 400
    await ports.repository.createInvite({
      token: 'inv_expired_test',
      label: 'Old Invite',
      created_by: 'admin@alder.example.com',
      created_at: '2025-01-01T00:00:00.000Z',
      expires_at: '2025-02-01T00:00:00.000Z',
      revoked_at: null,
      uses: 0,
      last_used_at: null,
    });
    const expiredSendRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/invites/inv_expired_test/send`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'cousin@alder.example.com' }),
      })
    );
    expect(expiredSendRes.status).toBe(400);

    // 7. Failing adapter on POST /api/admin/invites keeps invite intact
    const failing = createFixture({ emailConfigured: true, failSendEmail: true });
    await failing.ports.repository.upsertUser({
      email: 'admin@alder.example.com',
      display_name: 'Micah Alder',
      role: 'admin',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    const failInviteRes = await failing.server.fetch(
      new Request(`${ORIGIN}/api/admin/invites`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          label: 'Fallback Invite',
          recipient_email: 'cousin@alder.example.com',
        }),
      })
    );
    expect(failInviteRes.status).toBe(201);
    const failInviteJson = (await failInviteRes.json()) as {
      invite: { token: string };
      email_sent: boolean;
      email_error?: string;
    };
    expect(failInviteJson.email_sent).toBe(false);
    expect(failInviteJson.email_error).toBeTruthy();
    expect(await failing.ports.repository.getInvite(failInviteJson.invite.token)).not.toBeNull();
  });

  it('sends editor personal share emails via POST /api/invites/personal/send-email and enforces validation, living-person privacy, and persistent rate limits', async () => {
    const { server, makeServer, ports } = createFixture({ emailConfigured: true, dynamicOg: true });
    await ports.repository.upsertUser({
      email: 'editor@alder.example.com',
      display_name: 'Zhang Wei',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'viewer@alder.example.com',
      display_name: 'Sidney Jones',
      role: 'viewer',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    // Seed a deceased person and a living person to verify server-side title derivation & privacy redaction
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'editor@alder.example.com', author_name: 'Zhang Wei', author_type: 'human' },
      nowIso: '2026-01-01T00:00:00.000Z',
      operations: [
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p_arthur_alder',
          slug: 'arthur-alder',
          expected_parent_revision_id: null,
          summary: 'Seed Arthur Alder',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p_arthur_alder',
            slug: 'arthur-alder',
            full_name: 'Arthur Alder',
            given_name: 'Arthur',
            surname: 'Alder',
            is_living: false,
            birth_edtf: '1882-05-10',
            death_edtf: '1954-09-22',
            lineage_group: 'core',
            alt_names: [],
            sex: 'M',
            portrait_url: null,
          },
        },
        {
          action: 'create',
          entity_type: 'person',
          entity_id: 'p_living_alder',
          slug: 'living-alder',
          expected_parent_revision_id: null,
          summary: 'Seed Living Alder',
          has_primary_source: true,
          before_json: null,
          after_json: {
            id: 'p_living_alder',
            slug: 'living-alder',
            full_name: 'Alex Alder',
            given_name: 'Alex',
            surname: 'Alder',
            is_living: true,
            birth_edtf: '1995-03-14',
            death_edtf: '',
            lineage_group: 'core',
            alt_names: [],
            sex: 'U',
            portrait_url: null,
          },
        },
      ],
    });

    const editorCookie = await makeUserCookie('editor@alder.example.com', 'editor', 'Zhang Wei');
    const viewerCookie = await makeUserCookie('viewer@alder.example.com', 'viewer', 'Sidney Jones');

    // 1. Viewer cannot send personal invite emails -> 403
    const viewerRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: viewerCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'relative@alder.example.com' }),
      })
    );
    expect(viewerRes.status).toBe(403);

    // 2. Invalid email address -> 400
    const badEmailRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'bad email@example.com' }),
      })
    );
    expect(badEmailRes.status).toBe(400);

    // 3. Valid editor send for deceased person -> 200, derives title server-side (ignoring forged client title)
    const okRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'aunt.clara@alder.example.com',
          personal_note: 'Look at this biography!',
          next: '/person/arthur-alder',
          page_title: 'Forged Title\r\nBcc: victim@example.com',
        }),
      })
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      email_sent: boolean;
      recipient_email: string;
      share_url: string;
    };
    expect(okJson.email_sent).toBe(true);
    expect(okJson.recipient_email).toBe('aunt.clara@alder.example.com');
    expect(okJson.share_url).toContain('/invite/');
    expect(okJson.share_url).toContain('next=%2Fperson%2Farthur-alder');

    const sent = ports.emailSender.sentEmails[0]!;
    expect(sent.to).toBe('aunt.clara@alder.example.com');
    expect(sent.replyTo).toBe('editor@alder.example.com');
    expect(sent.subject).toBe('Arthur Alder — Alder Family Archive');
    expect(sent.subject).not.toContain('Forged');
    expect(sent.subject).not.toMatch(/[\r\n]/);
    expect(sent.html).toContain('Look at this biography!');
    expect(sent.html).toContain(okJson.share_url);
    expect(sent.html).toContain('Family Member');
    expect(sent.html).toMatch(
      /src="https:\/\/alder\.example\.com\/og\/person\/p_arthur_alder\.png\?og=v1\.[^"]+"/
    );
    expect(sent.text).toContain('Family Member: Arthur Alder');

    // 4. Living-person target redacts title, preview card, and ?og= server-side even if client sends page_title
    const livingRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'cousin.living@alder.example.com',
          next: '/person/living-alder',
          page_title: 'Alex Alder',
          include_invite: false,
        }),
      })
    );
    expect(livingRes.status).toBe(200);
    const livingJson = (await livingRes.json()) as { share_url: string };
    expect(livingJson.share_url).toBe(`${ORIGIN}/person/living-alder`);
    expect(livingJson.share_url).not.toContain('og=');
    const livingMail = ports.emailSender.sentEmails[1]!;
    expect(livingMail.replyTo).toBe('editor@alder.example.com');
    expect(livingMail.subject).toBe('You are invited to Alder Family Archive');
    expect(livingMail.html).not.toContain('Alex Alder');
    expect(livingMail.html).not.toContain('<img');
    expect(livingMail.html).not.toContain('og=');
    expect(livingMail.text).not.toContain('Alex Alder');

    // 4b. Private non-invite share for deceased person appends signed ?og= to share_url and preview image
    const privateNoInviteRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'uncle.ben@alder.example.com',
          next: '/person/arthur-alder#timeline',
          include_invite: false,
        }),
      })
    );
    expect(privateNoInviteRes.status).toBe(200);
    const privateNoInviteJson = (await privateNoInviteRes.json()) as { share_url: string };
    expect(privateNoInviteJson.share_url).toMatch(
      /^https:\/\/alder\.example\.com\/person\/arthur-alder\?og=v1\.[^#]+#timeline$/
    );
    const parsedShareUrl = new URL(privateNoInviteJson.share_url);
    const ogKeyParam = parsedShareUrl.searchParams.get('og');
    expect(ogKeyParam).toBeTruthy();
    const signedOutPreviewRes = await server.fetch(
      new Request(
        `${ORIGIN}/api/og/preview?path=${encodeURIComponent('/person/arthur-alder')}&og=${encodeURIComponent(ogKeyParam ?? '')}`
      )
    );
    expect(signedOutPreviewRes.status).toBe(200);
    const signedOutPreviewJson = (await signedOutPreviewRes.json()) as {
      destination?: { kind: string; title: string; imageUrl?: string } | null;
    };
    expect(signedOutPreviewJson.destination?.kind).toBe('person');
    expect(signedOutPreviewJson.destination?.title).toBe('Arthur Alder (1882–1954)');
    expect(signedOutPreviewJson.destination?.imageUrl).toContain('/og/person/p_arthur_alder.png');

    const privateNoInviteMail = ports.emailSender.sentEmails[2]!;
    expect(privateNoInviteMail.replyTo).toBe('editor@alder.example.com');
    expect(privateNoInviteMail.html).toContain(privateNoInviteJson.share_url);
    expect(privateNoInviteMail.html).toMatch(
      /src="https:\/\/alder\.example\.com\/og\/person\/p_arthur_alder\.png\?og=v1\.[^"]+"/
    );
    expect(privateNoInviteMail.html).toContain('enrolled family account');

    // 4c. Stale ?og= query parameter in next is replaced instead of duplicated
    const staleOgRes = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'aunt.sue@alder.example.com',
          next: '/person/arthur-alder?og=v1.stale_key&tab=bio#timeline',
          include_invite: false,
        }),
      })
    );
    expect(staleOgRes.status).toBe(200);
    const staleOgJson = (await staleOgRes.json()) as { share_url: string };
    const staleParsedUrl = new URL(staleOgJson.share_url);
    expect(staleParsedUrl.searchParams.getAll('og')).toHaveLength(1);
    expect(staleParsedUrl.searchParams.get('og')).toBe(ogKeyParam);
    expect(staleParsedUrl.searchParams.get('tab')).toBe('bio');
    expect(staleParsedUrl.hash).toBe('#timeline');

    // 5. Rate limit enforcement persists across fresh createKinloomServer instances (Cloudflare Workers parity):
    // 4 already sent above, 6 more succeed (total 10), 11th returns 429 on a fresh server instance
    for (let i = 0; i < 6; i += 1) {
      const freshServer = makeServer();
      const res = await freshServer.fetch(
        new Request(`${ORIGIN}/api/invites/personal/send-email`, {
          method: 'POST',
          headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ recipient_email: `relative${i}@alder.example.com` }),
        })
      );
      expect(res.status).toBe(200);
    }

    const rateLimitedRes = await makeServer().fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'relative10@alder.example.com' }),
      })
    );
    expect(rateLimitedRes.status).toBe(429);

    // 6. Unconfigured email sender returns 503 without consuming quota
    const unconfigured = createFixture({ emailConfigured: false });
    await unconfigured.ports.repository.upsertUser({
      email: 'editor@alder.example.com',
      display_name: 'Zhang Wei',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    const unconfiguredRes = await unconfigured.server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ recipient_email: 'aunt.clara@alder.example.com' }),
      })
    );
    expect(unconfiguredRes.status).toBe(503);
    expect(
      await unconfigured.ports.repository.countRecentPersonalShareEmails?.(
        'editor@alder.example.com',
        '2020-01-01T00:00:00.000Z'
      )
    ).toBe(0);
  });

  it('emits accurate public-archive copy on POST /api/invites/personal/send-email when mode is public', async () => {
    const { server, ports } = createFixture({ emailConfigured: true, mode: 'public' });
    await ports.repository.upsertUser({
      email: 'editor@alder.example.com',
      display_name: 'Zhang Wei',
      role: 'editor',
      added_by: 'system',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    const editorCookie = await makeUserCookie('editor@alder.example.com', 'editor', 'Zhang Wei');

    const res = await server.fetch(
      new Request(`${ORIGIN}/api/invites/personal/send-email`, {
        method: 'POST',
        headers: { cookie: editorCookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          recipient_email: 'friend@alder.example.com',
          next: '/',
          include_invite: false,
        }),
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { share_url: string };
    expect(json.share_url).toBe(`${ORIGIN}/`);
    const mail = ports.emailSender.sentEmails[0]!;
    expect(mail.html).toContain('publicly accessible');
    expect(mail.html).not.toContain('private family archive');
    expect(mail.html).not.toContain('enrolled family account');
  });
});
