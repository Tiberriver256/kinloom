import { getSessionCookieName, signSessionToken } from '@kinloom/server';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { type LiveWikiTestHarness, startLiveWikiTestServer } from './helpers/wikiTestServer.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

// Valid 1-frame 16x16 VP8 WebM video fixture (548 bytes) for HTTP 206 byte-range verification.
const TINY_WEBM_BYTES = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAH0EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1OsggHe7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAWQAAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIie6t9UdySrCcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QF9eEA4JCwgRC6gRCagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3PVY8CLY8WIie6t9UdySrBnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuMTAwMDAwMDAwAB9DtnWo54EAo6OBAACAEAIAnQEqEAAQAABHCIWFiIWEiAICAAwNYAD+/6tQgBxTu2uRu4+zgQC3iveBAfGCAbHwgQM=',
  'base64'
);

const STATIC_DEMO_ORIGIN = 'http://127.0.0.1:4173';
const SESSION_SECRET = 'kinloom-e2e-test-session-secret-0123456789abcdef';

let wiki: LiveWikiTestHarness;

test.beforeEach(async () => {
  wiki = await startLiveWikiTestServer();
});

test.afterEach(async () => {
  await wiki.close();
});

async function dismissFirstLoginTutorialModal(page: Page): Promise<void> {
  const tutorialModal = page.getByTestId('tutorial-modal');
  await expect(tutorialModal).toBeVisible();
  const dismissResponse = page.waitForResponse(
    (res) => res.url().includes('/api/auth/me/onboarding') && res.request().method() === 'PUT' && res.ok()
  );
  await tutorialModal.getByRole('button', { name: 'Close' }).click();
  await dismissResponse;
  await expect(tutorialModal).toHaveCount(0);
}

async function enrollEditorViaInviteAndMagicLink(page: Page, email: string): Promise<void> {
  await page.goto(`${wiki.baseUrl}/api/auth/invite/${wiki.inviteToken}`);
  const inviteNotice = page.getByRole('region', { name: 'Invite access notice' });
  await expect(inviteNotice).toBeVisible();
  await inviteNotice.getByRole('button', { name: 'Sign in for lasting access' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to family archive' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Email address').fill(email);
  await dialog.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(dialog).toContainText(`We sent a one-time sign-in link to ${email} (valid for 15 minutes).`);

  const sent = wiki.ports.emailSender.sentMessages.at(-1);
  expect(sent).toBeDefined();
  expect(sent?.toEmail).toBe(email);

  await page.goto(sent!.magicLinkUrl);
  await page.getByRole('button', { name: /Continue to/ }).click();
  await expect(page.getByRole('button', { name: /Account menu for/ })).toBeVisible();
  await dismissFirstLoginTutorialModal(page);
}

test('backend modularity: same KinloomApp responds to Static Files vs Live HTTP Wiki capabilities', async ({
  page,
}) => {
  // 1. Static Files backend explicitly reports anonymous session and disabled write capabilities
  await page.goto(`${STATIC_DEMO_ORIGIN}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: /Contribute to/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /History/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Family Notes/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Photo' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Account menu for/ })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Invite access notice' })).toHaveCount(0);

  await page.goto(`${STATIC_DEMO_ORIGIN}/admin`);
  await expect(page.getByText('Administrator permissions are required')).toBeVisible();

  // 2. Exact same built KinloomApp on Live HTTP Wiki backend unlocks controls dynamically
  await enrollEditorViaInviteAndMagicLink(page, 'modularity.editor@archive.example');
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Contribute to Abraham Lincoln' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /History/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Family Notes/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Photo' })).toBeVisible();

  await page.getByRole('button', { name: /Account menu for/ }).click();
  await expect(
    page.locator('.topbar-account-menu').getByRole('link', { name: 'Revision History' })
  ).toBeVisible();
  await expect(
    page.locator('.topbar-account-menu').getByRole('link', { name: 'Site Administration' })
  ).toHaveCount(0);
});

test('1. read-only invite shows viewer banner and magic-link sign-in auto-enrolls strictly as editor', async ({
  page,
}) => {
  await page.goto(`${wiki.baseUrl}/api/auth/invite/${wiki.inviteToken}`);

  const inviteBanner = page.getByRole('region', { name: 'Invite access notice' });
  await expect(inviteBanner).toBeVisible();
  await expect(inviteBanner).toContainText('Family invite (Reunion Cousins)');

  // Invite viewer can read History and Family Notes, while Edit Page and Add Photo stay hidden
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('button', { name: /History/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Family Notes/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Photo' })).toHaveCount(0);

  // One-click sign-in upgrade via magic link
  await inviteBanner.getByRole('button', { name: 'Sign in for lasting access' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in to family archive' });
  await dialog.getByLabel('Email address').fill('cousin.clara@archive.example');
  await dialog.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(dialog).toContainText(
    'We sent a one-time sign-in link to cousin.clara@archive.example (valid for 15 minutes).'
  );

  const magicEmail = wiki.ports.emailSender.sentMessages.at(-1);
  expect(magicEmail?.magicLinkUrl).toContain('/api/auth/magic-link/verify?token=');
  await page.goto(magicEmail!.magicLinkUrl);
  await page.getByRole('button', { name: /Continue to/ }).click();

  const accountBtn = page.getByRole('button', { name: /Account menu for/ });
  await expect(accountBtn).toBeVisible();
  await dismissFirstLoginTutorialModal(page);
  await accountBtn.click();
  const accountMenu = page.getByRole('navigation', { name: 'Account options' });
  await expect(accountMenu.locator('.wiki-role-chip')).toHaveText('Editor');
  await expect(accountMenu).not.toContainText('Site Administration');

  const meRes = await page.request.get(`${wiki.baseUrl}/api/auth/me`);
  expect(meRes.status()).toBe(200);
  const meBody = (await meRes.json()) as {
    session: { authenticated: boolean; principal_kind: string; role: string; email: string };
    capabilities: { canEdit: boolean; canManageSite: boolean };
  };
  expect(meBody.session.authenticated).toBe(true);
  expect(meBody.session.principal_kind).toBe('user');
  expect(meBody.session.role).toBe('editor');
  expect(meBody.capabilities.canEdit).toBe(true);
  expect(meBody.capabilities.canManageSite).toBe(false);

  const storedUser = await wiki.ports.repository.getUser('cousin.clara@archive.example');
  expect(storedUser?.role).toBe('editor');

  const adminAttempt = await page.request.get(`${wiki.baseUrl}/api/admin/users`);
  expect(adminAttempt.status()).toBe(403);

  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
});

test('2. inline edit without primary source renders Family memory badge and persists across reload', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'family.editor@archive.example');
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: /Edit Abraham Lincoln/ });
  await expect(drawer).toBeVisible();

  const altNamesInput = drawer.getByLabel('Nicknames or maiden names');
  await expect(altNamesInput).toBeEnabled();
  await altNamesInput.fill('Abe Lincoln, Rail-Splitter, Honest Abe');

  await drawer.locator('label.wiki-radio-card', { hasText: 'Family memory' }).click();
  await drawer.getByLabel(/Short summary/).fill('Record oral family nickname without primary citation');

  await drawer.getByRole('button', { name: 'Save Changes' }).click();
  await expect(drawer).toContainText('Saved changes to Abraham Lincoln.');
  await drawer.getByRole('button', { name: 'Done' }).click();

  await expect(page.locator('.person-header')).toContainText('Family memory');
  await expect(page.locator('.person-header')).toContainText('Honest Abe');

  await page.reload();
  await expect(page.locator('.person-header')).toContainText('Family memory');
  await expect(page.locator('.person-header')).toContainText('Honest Abe');
});

test('3. optimistic concurrency 409 Conflict shows field diff and Rebase & Save Again preserves both edits', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'editor.one@archive.example');
  await page.goto(`${wiki.baseUrl}/person/mary-ann-todd`);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: /Edit Mary Ann Todd/ });
  await expect(drawer).toBeVisible();

  const altNamesInput = drawer.getByLabel('Nicknames or maiden names');
  await expect(altNamesInput).toBeEnabled();
  await altNamesInput.fill('Mary Todd Lincoln, Molly Todd');
  await drawer.getByLabel(/Short summary/).fill('Add childhood nickname from family letters');

  // Trigger a concurrent server update to a different field while the drawer stays open
  await wiki.ports.repository.upsertUser({
    email: 'peer.archivist@archive.example',
    display_name: 'Peer Archivist',
    role: 'editor',
    added_by: wiki.adminEmail,
    added_at: wiki.ports.clock.nowIso(),
    last_login_at: null,
  });
  const sessionCookieName = getSessionCookieName(false);
  const peerToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: wiki.ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'peer.archivist@archive.example',
      display_name: 'Peer Archivist',
      role: 'editor',
    },
  });
  const liveEntityRes = await wiki.server.fetch(
    new Request(`${wiki.baseUrl}/api/entities/person/p_mary_todd_lincoln`, {
      headers: { cookie: `${sessionCookieName}=${peerToken}` },
    })
  );
  const liveEntity = (await liveEntityRes.json()) as {
    entity: Record<string, unknown>;
    current_revision_id: number;
  };
  const concurrentRes = await wiki.server.fetch(
    new Request(`${wiki.baseUrl}/api/entities/person/p_mary_todd_lincoln`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: wiki.baseUrl,
        cookie: `${sessionCookieName}=${peerToken}`,
      },
      body: JSON.stringify({
        expected_parent_revision_id: liveEntity.current_revision_id,
        data: { ...liveEntity.entity, given_name: 'Mary Ann (Todd)' },
        summary: 'Clarify maiden given name formatting',
        has_primary_source: true,
      }),
    })
  );
  expect(concurrentRes.status).toBe(200);

  // Submit the now-stale draft from the browser drawer
  await drawer.getByRole('button', { name: 'Save Changes' }).click();

  const conflictBox = drawer.getByRole('alert', { name: 'Edit conflict resolution' });
  await expect(conflictBox).toBeVisible();
  await expect(conflictBox).toContainText('Edit Conflict · Server at r');
  await expect(conflictBox).toContainText('Peer Archivist');
  await expect(conflictBox).toContainText('Molly Todd');

  await conflictBox.getByRole('button', { name: 'Keep My Edits & Save Now' }).click();
  await expect(drawer).toContainText('Saved changes to Mary Ann Todd.');
  await drawer.getByRole('button', { name: 'Done' }).click();

  await page.reload();
  await expect(page.locator('.person-header')).toContainText('Molly Todd');

  const finalEntityRes = await page.request.get(`${wiki.baseUrl}/api/entities/person/p_mary_todd_lincoln`);
  const finalEntity = (await finalEntityRes.json()) as {
    entity: { given_name: string; alt_names: string[] };
  };
  expect(finalEntity.entity.given_name).toBe('Mary Ann (Todd)');
  expect(finalEntity.entity.alt_names).toContain('Molly Todd');
});

test('4. History tab renders visual side-by-side diff and one-click Undo / Revert restores prior value', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'historian@archive.example');
  await page.goto(`${wiki.baseUrl}/person/robert-todd-lincoln`);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: /Edit Robert Todd Lincoln/ });
  const altNamesInput = drawer.getByLabel('Nicknames or maiden names');
  await expect(altNamesInput).toBeEnabled();
  await altNamesInput.fill('Bob Lincoln');
  await drawer.getByLabel(/Short summary/).fill('Add informal family nickname');
  await drawer.getByRole('button', { name: 'Save Changes' }).click();
  await expect(drawer).toContainText('Saved changes to Robert Todd Lincoln.');
  await drawer.getByRole('button', { name: 'Done' }).click();

  await expect(page.locator('.person-header')).toContainText('Bob Lincoln');

  await page.getByRole('button', { name: /History/ }).click();
  const historyPanel = page.getByRole('region', { name: 'Revision history' });
  await expect(historyPanel).toBeVisible();
  await expect(historyPanel).toContainText('Add informal family nickname');
  await expect(historyPanel).toContainText('Bob Lincoln');

  const latestItem = historyPanel.locator('article.wiki-revision-item').first();
  await latestItem.getByRole('button', { name: 'Revert', exact: true }).click();
  await latestItem.getByRole('button', { name: /^Revert r\d+$/ }).click();
  await expect(historyPanel).toContainText(/Reverted r\d+ in new revision r\d+/);
  await expect(historyPanel.locator('.wiki-action-tag.action-revert').first()).toHaveText('Reverted');

  await page.getByRole('button', { name: '← Back to Profile' }).click();
  await expect(page.locator('.person-header')).not.toContainText('Bob Lincoln');
});

test('5. soft-delete hides record from active views and restore brings it back cleanly', async ({ page }) => {
  await enrollEditorViaInviteAndMagicLink(page, 'curator@archive.example');
  await page.goto(`${wiki.baseUrl}/person/samuel-lincoln-jr`);
  await expect(page.getByRole('heading', { name: 'Samuel Lincoln Jr.', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: /Edit Samuel Lincoln Jr\./ });
  await expect(drawer.getByLabel('Full name')).toBeEnabled();

  await drawer.getByRole('button', { name: 'Remove from Archive' }).click();
  await drawer
    .getByPlaceholder('Why are you removing this? (at least 3 characters)')
    .fill('Archive duplicate entry pending verification');
  await drawer.getByRole('button', { name: 'Remove from Archive' }).click();

  await expect(page.getByRole('heading', { name: 'Person Not Found' })).toBeVisible();

  await page.goto(`${wiki.baseUrl}/`);
  await expect(page.getByRole('link', { name: /Samuel Lincoln Jr\./ })).toHaveCount(0);

  // Restore via Research Field Reports one-click Revert on the delete revision
  await page.goto(`${wiki.baseUrl}/changes`);
  const deleteRow = page
    .locator('article.wiki-revision-item[data-revision-action="delete"]')
    .filter({ hasText: 'Removed person: Samuel Lincoln Jr.' })
    .first();
  await expect(deleteRow).toBeVisible();
  await deleteRow.getByRole('button', { name: 'Revert' }).click();
  await deleteRow.getByRole('button', { name: 'Restore Record' }).click();
  await expect(page.locator('.wiki-status-banner.is-success')).toContainText(/Reverted r\d+/);

  await page.goto(`${wiki.baseUrl}/person/samuel-lincoln-jr`);
  await expect(page.getByRole('heading', { name: 'Samuel Lincoln Jr.', exact: true })).toBeVisible();
});

test('6. media upload supports PNG and HTTP 206 WebM video streaming while blocking living-person portrait with 422', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'archivist@archive.example');
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);

  // 1. Upload a valid PNG photograph via UI
  await page.getByRole('button', { name: 'Add Photo' }).click();
  const modal = page.getByRole('dialog', { name: 'Upload photo or document' });
  await expect(modal).toBeVisible();

  await modal.locator('input[type="file"]').setInputFiles({
    name: 'springfield-desk.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BYTES,
  });
  await modal.getByLabel('Caption').fill('Springfield Law Office Desk Scan');
  await modal.getByRole('button', { name: 'Upload Photo' }).click();
  await expect(modal).toContainText('Uploaded and attached media');

  // 2. Upload a valid WebM video fixture via UI
  await modal.getByRole('button', { name: 'Upload Another' }).click();
  await modal.locator('input[type="file"]').setInputFiles({
    name: 'springfield-reel.webm',
    mimeType: 'video/webm',
    buffer: TINY_WEBM_BYTES,
  });
  await modal.getByLabel('Caption').fill('Springfield Oral History Clip');
  await modal.getByRole('button', { name: 'Upload Video' }).click();
  await expect(modal).toContainText('Uploaded and attached media');
  await modal.getByRole('button', { name: 'Done' }).click();

  // 3. Verify <video> renders on page and GET /media/:key serves HTTP 206 Partial Content with Content-Range
  const showAllBtn = page.getByRole('button', { name: /Show All/ });
  if (await showAllBtn.isVisible()) {
    await showAllBtn.click();
  }
  const videoEl = page.locator('video[aria-label="Springfield Oral History Clip"]');
  await expect(videoEl).toBeVisible();
  const videoSrc = await videoEl.locator('source').getAttribute('src');
  expect(videoSrc).toMatch(/\/media\/[0-9a-f]{64}\.webm$/);

  const rangeRes = await page.request.get(`${wiki.baseUrl}${videoSrc}`, {
    headers: { range: 'bytes=0-127' },
  });
  expect(rangeRes.status()).toBe(206);
  expect(rangeRes.headers()['accept-ranges']).toBe('bytes');
  expect(rangeRes.headers()['content-range']).toBe(`bytes 0-127/${TINY_WEBM_BYTES.byteLength}`);
  expect((await rangeRes.body()).byteLength).toBe(128);

  // 4. Verify living-person portrait upload is blocked in UI and returns HTTP 422 on server without leaking
  await page.getByRole('button', { name: 'Add Photo' }).click();
  const livingModal = page.getByRole('dialog', { name: 'Upload photo or document' });
  await livingModal.getByLabel('Who is in this item? (deceased only)').selectOption('p_jordan_mercer_living');
  await expect(livingModal).toContainText('Living Privacy Rule');
  await livingModal.locator('input[type="file"]').setInputFiles({
    name: 'living-portrait.png',
    mimeType: 'image/png',
    buffer: TINY_PNG_BYTES,
  });
  await livingModal.getByRole('button', { name: 'Upload Photo' }).click();
  await expect(livingModal).toContainText('Upload blocked:');
  await livingModal.getByRole('button', { name: 'Close', exact: true }).click();

  const putsBefore = wiki.ports.mediaStore.putCount;
  const blockedRes = await page.request.post(`${wiki.baseUrl}/api/media/upload`, {
    headers: { origin: wiki.baseUrl },
    multipart: {
      file: {
        name: 'blocked-living.png',
        mimeType: 'image/png',
        buffer: TINY_PNG_BYTES,
      },
      metadata: JSON.stringify({
        kind: 'portrait',
        caption: 'Should be blocked for living person',
        person_ids: ['p_jordan_mercer_living'],
      }),
      summary: 'addition: Attempt living portrait attach',
    },
  });
  expect(blockedRes.status()).toBe(422);
  const blockedBody = (await blockedRes.json()) as { error: { code: string } };
  expect(blockedBody.error.code).toBe('LIVING_MEDIA_FORBIDDEN');
  expect(wiki.ports.mediaStore.putCount).toBe(putsBefore);

  const bundleRes = await page.request.get(`${wiki.baseUrl}/api/bundle`);
  const bundleData = (await bundleRes.json()) as {
    media?: { person_ids?: string[]; person_id?: string | null; caption: string }[];
  };
  const leaked = (bundleData.media ?? []).filter(
    (m) => m.person_id === 'p_jordan_mercer_living' || (m.person_ids ?? []).includes('p_jordan_mercer_living')
  );
  expect(leaked).toEqual([]);
});

test('7. AI agent batch submit shows Research agent badge in /changes and one-click Batch Revert unwinds in reverse order', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'reviewer@archive.example');

  const batchId = 'wave_e2e_1860_census';
  const batchRes = await page.request.post(`${wiki.baseUrl}/api/batches`, {
    headers: {
      authorization: `Bearer ${wiki.agentWriteToken}`,
      'content-type': 'application/json',
    },
    data: {
      batch_id: batchId,
      summary: 'research: Import verified 1860 census source and alias',
      has_primary_source: true,
      patches: [
        {
          action: 'create',
          entity_type: 'source',
          entity_id: 'src_e2e_agent_census',
          data: {
            id: 'src_e2e_agent_census',
            citation: '1860 U.S. Federal Census, Coles County, Illinois (Agent Verified)',
            source_type: 'census',
          },
          summary: 'Create 1860 Coles County census citation',
        },
        {
          action: 'update',
          entity_type: 'person',
          entity_id: 'p_thomas_lincoln',
          merge: true,
          data: {
            alt_names: ['Tom Lincoln of Kentucky'],
          },
          summary: 'Attach census alias to Thomas Lincoln',
        },
      ],
    },
  });
  expect(batchRes.status()).toBe(201);

  await page.goto(`${wiki.baseUrl}/person/thomas-lincoln`);
  await expect(page.locator('.person-header')).toContainText('Tom Lincoln of Kentucky');

  await page.goto(`${wiki.baseUrl}/changes`);
  const batchSection = page.locator('section.wiki-batch-group', { hasText: batchId });
  await expect(batchSection).toBeVisible();
  await expect(batchSection).toContainText('Import verified 1860 census source and alias');
  await expect(batchSection).toContainText('Research agent · Demo Research Agent');
  await expect(batchSection).toContainText('2 individual record changes');

  await batchSection.getByRole('button', { name: /^Revert Batch \(\d+ changes?\)$/ }).click();
  await batchSection.getByRole('button', { name: /^Revert \d+ changes?$/ }).click();
  await expect(page.locator('.wiki-status-banner.is-success')).toContainText(
    `Reverted batch ${batchId} across 2 revisions`
  );

  // Confirm both entities unwound cleanly in reverse order
  await page.goto(`${wiki.baseUrl}/person/thomas-lincoln`);
  await expect(page.locator('.person-header')).not.toContainText('Tom Lincoln of Kentucky');

  const sourceRes = await page.request.get(`${wiki.baseUrl}/api/entities/source/src_e2e_agent_census`);
  const sourceBody = (await sourceRes.json()) as { deleted_at: string | null };
  expect(sourceBody.deleted_at).not.toBeNull();
});

test('8. Family Notes panel supports posting a discussion note and soft-deleting it cleanly', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'researcher@archive.example');
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);

  await page.getByRole('button', { name: /Family Notes/ }).click();
  const talkPanel = page.getByRole('region', { name: 'Family Notes' });
  await expect(talkPanel).toBeVisible();

  await talkPanel
    .getByLabel('Add an internal editor note')
    .fill('Cross-check 1850 Springfield census dwelling number 442.');
  await talkPanel.getByRole('button', { name: 'Post Note' }).click();
  await expect(talkPanel).toContainText('Cross-check 1850 Springfield census dwelling number 442.');

  await page.reload();
  await page.getByRole('button', { name: /Family Notes/ }).click();
  const reloadedTalk = page.getByRole('region', { name: 'Family Notes' });
  await expect(reloadedTalk).toContainText('Cross-check 1850 Springfield census dwelling number 442.');

  await reloadedTalk.getByRole('button', { name: 'Delete' }).click();
  await reloadedTalk.getByRole('button', { name: 'Delete Note' }).click();
  await expect(reloadedTalk).not.toContainText('Cross-check 1850 Springfield census dwelling number 442.');

  await page.reload();
  await page.getByRole('button', { name: /Family Notes/ }).click();
  await expect(page.getByRole('region', { name: 'Family Notes' })).not.toContainText(
    'Cross-check 1850 Springfield census dwelling number 442.'
  );
});

test('9. KinloomUiPlugin mounts custom /stories/demo-reel route and personDetail slot cleanly', async ({
  page,
}) => {
  await enrollEditorViaInviteAndMagicLink(page, 'plugin.reader@archive.example');
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);

  const slot = page.getByTestId('demo-plugin-person-slot');
  await expect(slot).toBeVisible();
  await expect(slot).toContainText('Archival Story Spotlight: Abraham Lincoln');

  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('button', { name: 'More archive sections' })
    .click();
  await page.locator('.nav-links a', { hasText: 'Stories' }).click();
  await expect(page).toHaveURL(/\/stories\/demo-reel$/);
  await expect(page.getByTestId('demo-reel-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Archival Story Reel' })).toBeVisible();
});

test('10. Admin Settings & Diagnostics enforces admin RBAC and renders redacted GitHub bug-report bundle', async ({
  page,
}) => {
  // 1. Unauthenticated caller receives 401 on GET /api/admin/system
  const unauthRes = await page.request.get(`${wiki.baseUrl}/api/admin/system`);
  expect(unauthRes.status()).toBe(401);

  // 2. Enrolled editor receives 403 ADMIN_REQUIRED
  await enrollEditorViaInviteAndMagicLink(page, 'diag.editor@archive.example');
  const editorRes = await page.request.get(`${wiki.baseUrl}/api/admin/system`);
  expect(editorRes.status()).toBe(403);

  // 3. Sign in as administrator via signed session cookie and verify AdminPage diagnostics
  const sessionCookieName = getSessionCookieName(false);
  const adminToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: wiki.ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: wiki.adminEmail,
      display_name: 'Archive Steward',
      role: 'admin',
    },
  });
  await page.context().addCookies([
    {
      name: sessionCookieName,
      value: adminToken,
      url: wiki.baseUrl,
    },
  ]);

  await page.goto(`${wiki.baseUrl}/admin`);
  await page.getByRole('tab', { name: /Diagnostics & Docs/i }).click();
  const diagSection = page.getByTestId('admin-system-diagnostics');
  await expect(diagSection).toBeVisible();
  await expect(diagSection).toContainText('System Diagnostics & Runtime Status');
  await expect(diagSection).toContainText('Versions & Build Provenance');
  await expect(diagSection).toContainText('Live Health Checks');
  await expect(diagSection).toContainText('repository');
  await expect(diagSection).toContainText('bundle_cache');
  await expect(diagSection).toContainText('media_store');
  await expect(diagSection).toContainText('Archival Story Reel');
  await expect(diagSection).toContainText('demo-story-reel');

  // Verify the collapsible Markdown preview contains diagnostics and zero admin email / living names / secrets
  await diagSection.getByText('Preview Redacted GitHub Diagnostics Markdown').click();
  const previewCode = diagSection.locator('pre code');
  await expect(previewCode).toContainText('<summary>Kinloom Diagnostics</summary>');
  const markdownText = (await previewCode.textContent()) ?? '';
  expect(markdownText).not.toContain(wiki.adminEmail);
  expect(markdownText).not.toContain(SESSION_SECRET);
  expect(markdownText).not.toContain('Jordan Mercer');
  expect(markdownText).not.toContain('jordan-mercer-living');

  // Verify GitHub issue link points to the bug report form template
  const ghLink = diagSection.getByRole('link', { name: 'Open GitHub Bug Report' });
  await expect(ghLink).toBeVisible();
  const href = await ghLink.getAttribute('href');
  expect(href).toContain('https://github.com/Tiberriver256/kinloom/issues/new?template=bug_report.yml');
});

test('11. Declarative Plugin Settings UI enforces RBAC, masks write-only secrets, preserves secrets across partial saves, and supports explicit clear', async ({
  page,
}) => {
  // 1. Unauthenticated caller receives 401; editor receives 403
  const unauthRes = await page.request.get(`${wiki.baseUrl}/api/admin/plugin-settings`);
  expect(unauthRes.status()).toBe(401);

  await enrollEditorViaInviteAndMagicLink(page, 'plugins.editor@archive.example');
  const editorRes = await page.request.get(`${wiki.baseUrl}/api/admin/plugin-settings`);
  expect(editorRes.status()).toBe(403);

  // 2. Sign in as administrator and open /admin
  const sessionCookieName = getSessionCookieName(false);
  const adminToken = await signSessionToken({
    secret: SESSION_SECRET,
    clock: wiki.ports.clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: wiki.adminEmail,
      display_name: 'Archive Steward',
      role: 'admin',
    },
  });
  await page.context().addCookies([
    {
      name: sessionCookieName,
      value: adminToken,
      url: wiki.baseUrl,
    },
  ]);

  await page.goto(`${wiki.baseUrl}/admin`);
  await page.getByRole('tab', { name: /Plugins & Publishing/i }).click();
  const pluginSection = page.getByTestId('admin-plugin-settings');
  await expect(pluginSection).toBeVisible();
  await expect(pluginSection).toContainText('Plugins & Publishing');

  // Both reference adopters render automatically from settingsSchema
  const obsCard = page.getByTestId('plugin-settings-card-kinloom-workers-observability');
  const pronCard = page.getByTestId('plugin-settings-card-kinloom-pronunciation');
  await expect(obsCard).toBeVisible();
  await expect(pronCard).toBeVisible();
  await expect(obsCard).toContainText('Cloudflare Backend & Observability');
  await expect(pronCard).toContainText('Pronunciation & TTS Settings');

  // 3. Set a write-only API key ({ type: 'string', secret: true }) on Pronunciation & TTS
  const secretValue = 'AIzaSyE2EWriteOnlySecret_20261127';
  await pronCard.getByRole('button', { name: 'Set Gemini API Key' }).click();
  const keyInput = pronCard.locator('input[name="gemini_api_key"]');
  await expect(keyInput).toHaveAttribute('type', 'password');
  await keyInput.fill(secretValue);
  await pronCard.getByRole('button', { name: 'Save Pronunciation & TTS Settings' }).click();
  await expect(pronCard).toContainText('Settings saved.');
  await expect(pronCard).toContainText('Configured');

  // Verify secret NEVER appears in DOM, GET /api/admin/plugin-settings, or /api/bundle
  const pageHtml = await page.content();
  expect(pageHtml).not.toContain(secretValue);

  const apiSettingsRes = await page.request.get(`${wiki.baseUrl}/api/admin/plugin-settings`);
  expect(apiSettingsRes.status()).toBe(200);
  const apiSettingsText = await apiSettingsRes.text();
  expect(apiSettingsText).not.toContain(secretValue);

  const bundleRes = await page.request.get(`${wiki.baseUrl}/api/bundle`);
  expect(await bundleRes.text()).not.toContain(secretValue);

  // 4. Reload /admin, edit an unrelated field (Default Voice), and confirm the stored secret stays intact
  await page.reload();
  const reloadedPronCard = page.getByTestId('plugin-settings-card-kinloom-pronunciation');
  await expect(reloadedPronCard).toContainText('Configured');
  await reloadedPronCard.locator('input[name="default_voice"]').fill('Kore');
  await reloadedPronCard.getByRole('button', { name: 'Save Pronunciation & TTS Settings' }).click();
  await expect(reloadedPronCard).toContainText('Settings saved.');
  await expect(reloadedPronCard).toContainText('Configured');
  expect(await wiki.ports.pluginSettingsStore.getSecretValue('kinloom-pronunciation', 'gemini_api_key')).toBe(
    secretValue
  );

  // 5. Explicitly clear the secret and verify it is removed from storage
  await reloadedPronCard.getByRole('button', { name: 'Clear Gemini API Key' }).click();
  await reloadedPronCard.getByRole('button', { name: 'Save Pronunciation & TTS Settings' }).click();
  await expect(reloadedPronCard).toContainText('Not Configured');
  expect(
    await wiki.ports.pluginSettingsStore.getSecretValue('kinloom-pronunciation', 'gemini_api_key')
  ).toBeNull();
});

test('Issue #133: /invite/:token lands on guest-first gate with View shared page as guest, invite_viewer pass-through, permanent enrollment, authenticated bypass, and warm expired state', async ({
  page,
  context,
}) => {
  const targetPath = '/person/abraham-lincoln-1809';
  const secondTargetPath = '/places';
  const inviteLandingUrl = `${wiki.baseUrl}/invite/${wiki.inviteToken}?next=${encodeURIComponent(targetPath)}`;
  const secondInviteUrl = `${wiki.baseUrl}/invite/${wiki.inviteToken}?next=${encodeURIComponent(secondTargetPath)}`;

  // 1. Valid /invite/:token?next=... lands on guest-first gate WITHOUT auto-starting a guest session
  await page.goto(inviteLandingUrl);
  await expect(page.getByRole('heading', { name: /You[’']ve been invited to/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(
    page.getByText('Abraham Lincoln (1809–1865) in Lincoln & Todd Historical Archive.')
  ).toBeVisible();
  const guestBtn = page.getByRole('button', { name: 'View shared page as guest' });
  await expect(guestBtn).toBeVisible();
  const meBeforeClick = await (await page.request.get(`${wiki.baseUrl}/api/auth/me`)).json();
  expect(meBeforeClick.session.principal_kind).toBe('anonymous');

  // 2. Clicking "View shared page as guest" starts temporary guest session & displays the dismissible invite status strip
  await guestBtn.click();
  await expect(page).toHaveURL(new RegExp(`${targetPath}$`));
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Invite access notice' })).toBeVisible();

  // 2b. Active invite_viewer visiting a second invite link bypasses the gate straight to the target page
  await page.goto(secondInviteUrl);
  await expect(page).toHaveURL(new RegExp(`${secondTargetPath}$`));
  await expect(page.getByRole('heading', { name: 'Places', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'View shared page as guest' })).toHaveCount(0);

  // 3. Fresh browser context: completing email magic link from /invite/:token?next=... enrolls permanent editor & redirects to next
  const memberContext = await context.browser()!.newContext();
  const memberPage = await memberContext.newPage();
  await memberPage.goto(inviteLandingUrl);
  await expect(memberPage.getByRole('heading', { name: /You[’']ve been invited to/ })).toBeVisible();
  await memberPage.getByLabel('Email address').fill('invited.member.133@archive.example');
  await memberPage.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(memberPage.getByText(/Check your email for your sign-in link/i)).toBeVisible();

  const sent = wiki.ports.emailSender.sentMessages.at(-1);
  expect(sent?.toEmail).toBe('invited.member.133@archive.example');
  await memberPage.goto(sent!.magicLinkUrl);
  await memberPage.getByRole('button', { name: /Continue to/ }).click();
  await expect(memberPage).toHaveURL(new RegExp(`${targetPath}$`));
  await expect(memberPage.getByRole('button', { name: /Account menu for/ })).toBeVisible();

  // 4. Already-authenticated member visiting /invite/:token?next=... bypasses gate straight to next
  await memberPage.goto(inviteLandingUrl);
  await expect(memberPage).toHaveURL(new RegExp(`${targetPath}$`));
  await expect(memberPage.getByRole('button', { name: 'View shared page as guest' })).toHaveCount(0);
  await memberContext.close();

  // 5. Invalid /invite/:token renders distinct unrecognized-invite notice on Sign-In page with NO guest button
  const expiredContext = await context.browser()!.newContext();
  const expiredPage = await expiredContext.newPage();
  await expiredPage.goto(`${wiki.baseUrl}/invite/inv_nonexistent_133?next=${encodeURIComponent(targetPath)}`);
  await expect(expiredPage.getByText('We didn’t recognize that family invite link')).toBeVisible();
  await expect(
    expiredPage.getByText(
      'The link may be incomplete or no longer active. Ask an archive administrator for a fresh invite link, or sign in below if your email is already enrolled.'
    )
  ).toBeVisible();
  await expect(expiredPage.getByRole('button', { name: 'View shared page as guest' })).toHaveCount(0);
  await expect(expiredPage.getByRole('button', { name: 'Browse as read-only guest' })).toHaveCount(0);
  await expiredContext.close();
});

test('mobile 390px invite guest sees invite status banner on arrival and compact top-bar Sign in button after dismissal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${wiki.baseUrl}/invite/${wiki.inviteToken}`);

  const openArchiveBtn = page.getByRole('button', { name: 'Browse as read-only guest' });
  await expect(openArchiveBtn).toBeVisible();
  await openArchiveBtn.click();

  await expect(page).toHaveURL(new RegExp(`^${wiki.baseUrl}/?$`));

  const inviteBanner = page.getByRole('region', { name: 'Invite access notice' });
  await expect(inviteBanner).toBeVisible();
  await expect(inviteBanner).toContainText('Family invite (Reunion Cousins)');

  const bannerSignInBtn = inviteBanner.getByRole('button', { name: 'Sign in for lasting access' });
  const bannerDismissBtn = inviteBanner.getByRole('button', { name: 'Dismiss family invite notice' });
  await expect(bannerSignInBtn).toBeVisible();
  await expect(bannerDismissBtn).toBeVisible();

  // Touch targets on banner controls must stay at least 44px high and --auth-banner-height must sync
  const bannerMetrics = await page.evaluate(() => {
    const signIn = document.querySelector<HTMLElement>('.wiki-auth-banner-link');
    const dismiss = document.querySelector<HTMLElement>('.wiki-auth-banner-dismiss');
    return {
      signInHeight: signIn ? Math.round(signIn.getBoundingClientRect().height) : 0,
      dismissHeight: dismiss ? Math.round(dismiss.getBoundingClientRect().height) : 0,
      bannerHeightVar: document.documentElement.style.getPropertyValue('--auth-banner-height'),
      dismissedKey: window.sessionStorage.getItem('kinloom:invite-strip-dismissed:Reunion Cousins'),
    };
  });
  expect(bannerMetrics.signInHeight).toBeGreaterThanOrEqual(44);
  expect(bannerMetrics.dismissHeight).toBeGreaterThanOrEqual(44);
  expect(Number.parseInt(bannerMetrics.bannerHeightVar, 10)).toBeGreaterThanOrEqual(44);
  expect(bannerMetrics.dismissedKey).toBeNull();

  // Dismissing the banner persists dismissal and reveals the compact mobile top-bar Sign in button
  await bannerDismissBtn.click();
  await expect(inviteBanner).toHaveCount(0);

  const topbarSignInBtn = page.locator('header').getByRole('button', { name: 'Sign in for lasting access' });
  await expect(topbarSignInBtn).toBeVisible();

  const postDismissMetrics = await page.evaluate(() => {
    const header = document.querySelector('header');
    const brand = header?.querySelector<HTMLElement>('a');
    const signIn = header?.querySelector<HTMLElement>('button[aria-label="Sign in for lasting access"]');
    const search = header?.querySelector<HTMLElement>('button[aria-label="Search archive"]');
    const menu = header?.querySelector<HTMLElement>('button[aria-label="Archive menu"]');
    return {
      dismissedKey: window.sessionStorage.getItem('kinloom:invite-strip-dismissed:Reunion Cousins'),
      bannerHeightVar: document.documentElement.style.getPropertyValue('--auth-banner-height'),
      signInText: signIn?.innerText.trim() ?? '',
      signInRect: signIn?.getBoundingClientRect().toJSON(),
      brandTop: brand ? Math.round(brand.getBoundingClientRect().top) : -1,
      signInTop: signIn ? Math.round(signIn.getBoundingClientRect().top) : -1,
      searchTop: search ? Math.round(search.getBoundingClientRect().top) : -1,
      menuTop: menu ? Math.round(menu.getBoundingClientRect().top) : -1,
      headerRight: header ? Math.round(header.getBoundingClientRect().right) : 0,
      menuRight: menu ? Math.round(menu.getBoundingClientRect().right) : 0,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(postDismissMetrics.dismissedKey).toBe('1');
  expect(postDismissMetrics.bannerHeightVar).toBe('0px');
  expect(postDismissMetrics.signInText).toBe('Sign in');
  expect(Math.round(postDismissMetrics.signInRect.height)).toBeGreaterThanOrEqual(44);
  expect(postDismissMetrics.scrollWidth).toBeLessThanOrEqual(postDismissMetrics.innerWidth);
  // Brand, Sign in, Search, and Menu must stay aligned on the first row without wrapping
  expect(Math.abs(postDismissMetrics.brandTop - postDismissMetrics.signInTop)).toBeLessThanOrEqual(4);
  expect(Math.abs(postDismissMetrics.signInTop - postDismissMetrics.searchTop)).toBeLessThanOrEqual(4);
  expect(Math.abs(postDismissMetrics.signInTop - postDismissMetrics.menuTop)).toBeLessThanOrEqual(4);
  expect(postDismissMetrics.menuRight).toBeLessThanOrEqual(postDismissMetrics.headerRight + 1);

  // Confirm narrow 360px phone viewport also stays free of overflow and wrapping
  await page.setViewportSize({ width: 360, height: 800 });
  const narrowMetrics = await page.evaluate(() => {
    const header = document.querySelector('header');
    const brand = header?.querySelector<HTMLElement>('a');
    const signIn = header?.querySelector<HTMLElement>('button[aria-label="Sign in for lasting access"]');
    const menu = header?.querySelector<HTMLElement>('button[aria-label="Archive menu"]');
    return {
      signInHeight: signIn ? Math.round(signIn.getBoundingClientRect().height) : 0,
      brandTop: brand ? Math.round(brand.getBoundingClientRect().top) : -1,
      signInTop: signIn ? Math.round(signIn.getBoundingClientRect().top) : -1,
      menuTop: menu ? Math.round(menu.getBoundingClientRect().top) : -1,
      headerRight: header ? Math.round(header.getBoundingClientRect().right) : 0,
      menuRight: menu ? Math.round(menu.getBoundingClientRect().right) : 0,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  expect(narrowMetrics.signInHeight).toBeGreaterThanOrEqual(44);
  expect(narrowMetrics.scrollWidth).toBeLessThanOrEqual(narrowMetrics.innerWidth);
  expect(Math.abs(narrowMetrics.brandTop - narrowMetrics.signInTop)).toBeLessThanOrEqual(4);
  expect(Math.abs(narrowMetrics.signInTop - narrowMetrics.menuTop)).toBeLessThanOrEqual(4);
  expect(narrowMetrics.menuRight).toBeLessThanOrEqual(narrowMetrics.headerRight + 1);
  await page.setViewportSize({ width: 390, height: 844 });

  // Activating the mobile top-bar Sign in button opens SignInModal and closing via Escape restores focus cleanly
  await topbarSignInBtn.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Sign in to family archive' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Reunion Cousins');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(topbarSignInBtn).toBeFocused();
});
