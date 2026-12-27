import { describe, expect, it } from 'vitest';
import { renderInviteEmail, renderWelcomeEmail } from './onboardingEmails.js';

describe('onboardingEmails', () => {
  it('renders branded archival welcome email in HTML and plain text with escaped fields', () => {
    const rendered = renderWelcomeEmail({
      siteTitle: 'Alder & Sons <Archive>',
      recipientName: 'Clara <script>alert(1)</script>',
      role: 'editor',
      signInUrl: 'https://alder.example.com/',
      addedByName: 'Micah "Admin" Alder',
    });

    expect(rendered.subject).toBe('Welcome to Alder & Sons <Archive>');
    expect(rendered.html).toContain(
      'You have been enrolled as an archive Editor in Alder &amp; Sons &lt;Archive&gt;.'
    );
    expect(rendered.html).not.toContain('as a Editor');
    expect(rendered.html).toContain('<!DOCTYPE html>');
    expect(rendered.html).toContain('kl-cta');
    expect(rendered.html).toContain('kl-note');
    expect(rendered.html).toContain('Sign in to the Archive');
    expect(rendered.html).toContain('Alder &amp; Sons &lt;Archive&gt;');
    expect(rendered.html).toContain('Clara &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(rendered.html).toContain('Micah &quot;Admin&quot; Alder');
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.text).toContain('Hello Clara <script>alert(1)</script>,');
    expect(rendered.text).toContain('https://alder.example.com/');
    expect(rendered.text).toContain('Editor');
  });

  it('renders viewer and admin role descriptions in welcome emails', () => {
    const viewer = renderWelcomeEmail({
      siteTitle: 'Alder Archive',
      recipientName: 'Sidney Jones',
      role: 'viewer',
      signInUrl: 'https://alder.example.com/',
    });
    expect(viewer.html).toContain('Viewer');
    expect(viewer.html).toContain('You have been enrolled as an archive Viewer in Alder Archive.');
    expect(viewer.text).toContain('family discussions');

    const admin = renderWelcomeEmail({
      siteTitle: 'Alder Archive',
      recipientName: 'Alex Garcia',
      role: 'admin',
      signInUrl: 'https://alder.example.com/',
    });
    expect(admin.html).toContain('Administrator');
    expect(admin.html).toContain('You have been enrolled as an archive Administrator in Alder Archive.');
    expect(admin.html).not.toContain('as a Administrator');
    expect(admin.text).toContain('archive settings');
  });

  it('renders branded invite email with personal note, page title, expiry notice, and HTML escaping', () => {
    const rendered = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/invite/inv_abc?next=%2Fperson%2Farthur-alder',
      senderName: 'Zhang Wei',
      pageTitle: 'Arthur Alder <1882>',
      personalNote: 'Thought you would enjoy <this> note & photo!',
      expiresAt: '2026-12-31T00:00:00.000Z',
    });

    expect(rendered.subject).toBe('Arthur Alder <1882> — Alder Family Archive');
    expect(rendered.html).toContain('Open Shared Page');
    expect(rendered.html).toContain('Arthur Alder &lt;1882&gt;');
    expect(rendered.html).toContain('Thought you would enjoy &lt;this&gt; note &amp; photo!');
    expect(rendered.html).toContain('December 31, 2026');
    expect(rendered.html).toContain('https://alder.example.com/invite/inv_abc?next=%2Fperson%2Farthur-alder');
    expect(rendered.text).toContain('Zhang Wei shared "Arthur Alder <1882>"');
    expect(rendered.text).toContain('Thought you would enjoy <this> note & photo!');
    expect(rendered.text).toContain('December 31, 2026');
    expect(rendered.text).toContain('an archive administrator can turn it off at any time');
    expect(rendered.text).not.toContain('revoked');
  });

  it('renders invite email without expiry or personal note and supports existing-member-only share links', () => {
    const noExpiry = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/invite/inv_forever',
      inviteLabel: 'Spring Reunion',
      expiresAt: null,
    });
    expect(noExpiry.subject).toBe('You are invited to Alder Family Archive');
    expect(noExpiry.html).toContain('Open Family Archive');
    expect(noExpiry.html).toContain('Spring Reunion');
    expect(noExpiry.text).toContain('an archive administrator can turn it off at any time');
    expect(noExpiry.text).not.toContain('revoked');

    const memberOnly = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/person/arthur-alder',
      pageTitle: 'Arthur Alder',
      isGuestInvite: false,
      archiveMode: 'private',
    });
    expect(memberOnly.html).toContain('enrolled family account');
    expect(memberOnly.text).toContain('enrolled family account');
    expect(memberOnly.text).toContain('view this page');

    const archiveMemberOnly = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/',
      isGuestInvite: false,
      archiveMode: 'private',
    });
    expect(archiveMemberOnly.html).toContain('Open Family Archive');
    expect(archiveMemberOnly.html).toContain('explore this archive');
    expect(archiveMemberOnly.text).toContain('explore this archive');
    expect(archiveMemberOnly.text).not.toContain('view this page');

    const publicShare = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/person/arthur-alder',
      pageTitle: 'Arthur Alder',
      isGuestInvite: false,
      archiveMode: 'public',
    });
    expect(publicShare.html).toContain('publicly accessible');
    expect(publicShare.text).toContain('publicly accessible');
    expect(publicShare.text).toContain('view this page');
    expect(publicShare.html).not.toContain('private family archive');
    expect(publicShare.html).not.toContain('enrolled family account');

    const archivePublicShare = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/',
      isGuestInvite: false,
      archiveMode: 'public',
    });
    expect(archivePublicShare.html).toContain('Open Family Archive');
    expect(archivePublicShare.html).toContain('explore this archive');
    expect(archivePublicShare.text).toContain('explore this archive');
    expect(archivePublicShare.text).not.toContain('view this page');
  });

  it('strips and collapses ASCII control characters from single-line email headers and subjects', () => {
    const hasControlChar = (value: string, allowNewline = false): boolean =>
      [...value].some((ch) => {
        const code = ch.charCodeAt(0);
        if (allowNewline && (code === 0x0a || code === 0x09)) {
          return false;
        }
        return code <= 0x1f || code === 0x7f;
      });

    const welcome = renderWelcomeEmail({
      siteTitle: 'Alder Archive\r\nBcc: victim@example.com\x00',
      recipientName: 'Clara\r\nAlder\x1f',
      role: 'viewer',
      signInUrl: 'https://alder.example.com/',
      addedByName: 'Micah\nAlder\x7f',
    });
    expect(hasControlChar(welcome.subject)).toBe(false);
    expect(welcome.subject).toBe('Welcome to Alder Archive Bcc: victim@example.com');
    expect(welcome.text).toContain('Hello Clara Alder,');
    expect(welcome.text).toContain('Micah Alder has enrolled you');

    const invite = renderInviteEmail({
      siteTitle: 'Alder Archive\r\nX-Injected: 1',
      inviteUrl: 'https://alder.example.com/invite/inv_clean',
      senderName: 'Zhang\r\nWei',
      pageTitle: 'Arthur Alder\r\nBcc: victim@example.com',
      inviteLabel: 'Reunion\0Link',
      personalNote: 'Line one\r\nLine two\x00\x07',
    });
    expect(hasControlChar(invite.subject)).toBe(false);
    expect(invite.subject).toBe('Arthur Alder Bcc: victim@example.com — Alder Archive X-Injected: 1');
    expect(invite.text).toContain('Line one\nLine two');
    expect(hasControlChar(invite.text, true)).toBe(false);
  });

  it('renders archival preview card image, destination kind, and summary in HTML and plain text', () => {
    const rendered = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/person/arthur-alder?og=v1.signedkey',
      senderName: 'Zhang Wei',
      pageTitle: 'Arthur Alder (1882–1954)',
      previewKind: 'person',
      previewImageUrl: 'https://alder.example.com/og/person/p_arthur_alder.png?og=v1.signedkey',
      previewDescription: 'Schoolteacher and keeper of the Alder family letters <1882–1954>.',
      personalNote: 'Thought you would enjoy seeing this portrait.',
      isGuestInvite: false,
      archiveMode: 'private',
    });

    expect(rendered.html).toContain('Shared Archival Page · Family Member');
    expect(rendered.html).toContain(
      '<img src="https://alder.example.com/og/person/p_arthur_alder.png?og=v1.signedkey"'
    );
    expect(rendered.html).toContain(
      'alt="Arthur Alder (1882–1954) (Family Member) — Alder Family Archive archival preview"'
    );
    expect(rendered.html).toContain('Family Member');
    expect(rendered.html).toContain(
      'Schoolteacher and keeper of the Alder family letters &lt;1882–1954&gt;.'
    );
    // Preview card appears before personal note and CTA button
    expect(rendered.html.indexOf('/og/person/p_arthur_alder.png')).toBeLessThan(
      rendered.html.indexOf('Thought you would enjoy seeing this portrait.')
    );
    expect(rendered.html.indexOf('Thought you would enjoy seeing this portrait.')).toBeLessThan(
      rendered.html.indexOf('Open Shared Page')
    );

    expect(rendered.text).toContain('Shared Archival Page · Family Member');
    expect(rendered.text).toContain('Family Member: Arthur Alder (1882–1954)');
    expect(rendered.text).toContain('Schoolteacher and keeper of the Alder family letters <1882–1954>.');
  });

  it('omits preview card markup when preview metadata is absent and rejects non-http preview image URLs', () => {
    const rootInvite = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/invite/inv_root',
      senderName: 'Zhang Wei',
    });
    expect(rootInvite.html).not.toContain('<img');
    expect(rootInvite.html).not.toContain('archival preview');

    const unsafeImage = renderInviteEmail({
      siteTitle: 'Alder Family Archive',
      inviteUrl: 'https://alder.example.com/person/arthur-alder',
      pageTitle: 'Arthur Alder',
      previewImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
      previewKind: 'Custom Highlight',
    });
    expect(unsafeImage.html).not.toContain('<img');
    expect(unsafeImage.html).not.toContain('data:image/png');
    expect(unsafeImage.html).toContain('Custom Highlight');
    expect(unsafeImage.text).toContain('Custom Highlight: Arthur Alder');
  });
});
