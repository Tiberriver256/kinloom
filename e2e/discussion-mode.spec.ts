import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { type LiveWikiTestHarness, startLiveWikiTestServer } from './helpers/wikiTestServer.js';

const STATIC_DEMO_ORIGIN = 'http://127.0.0.1:4173';
const SCREENSHOTS_DIR = process.env['KINLOOM_DISCUSSION_SCREENSHOTS_DIR']?.trim() || '';

let wiki: LiveWikiTestHarness;

test.beforeEach(async () => {
  wiki = await startLiveWikiTestServer();
});

test.afterEach(async () => {
  await wiki.close();
});

async function captureScreenshot(page: Page, filename: string, fullPage = false): Promise<void> {
  if (!SCREENSHOTS_DIR) {
    return;
  }
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, filename),
    fullPage,
    animations: 'disabled',
  });
}

async function applyTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((nextTheme) => {
    window.localStorage.setItem('kinloom-theme', nextTheme);
    document.documentElement.setAttribute('data-theme', nextTheme);
    document.documentElement.style.colorScheme = nextTheme;
    window.dispatchEvent(new CustomEvent('kinloom-theme-change', { detail: nextTheme }));
  }, theme);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.getAttribute('data-theme')))
    .toBe(theme);
  await page.evaluate(async () => {
    const nextFrameBounded = (timeoutMs = 250) =>
      new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) {
            return;
          }
          settled = true;
          window.clearTimeout(timer);
          resolve();
        };
        const timer = window.setTimeout(done, timeoutMs);
        window.requestAnimationFrame(done);
      });

    const finishFiniteDocumentTransitions = () => {
      // Force style recalc so CSS transitions triggered by data-theme exist before finishing them.
      void document.documentElement.offsetHeight;
      for (const anim of document.getAnimations()) {
        if (anim.playState === 'finished' || anim.playState === 'idle' || anim.playState === 'paused') {
          continue;
        }
        if (typeof DocumentTimeline !== 'undefined' && !(anim.timeline instanceof DocumentTimeline)) {
          continue;
        }
        if (anim.playbackRate <= 0) {
          continue;
        }
        const timing = anim.effect?.getComputedTiming();
        const iterations = timing?.iterations ?? 1;
        const duration = Number(timing?.duration ?? 0);
        if (!Number.isFinite(iterations) || !Number.isFinite(duration)) {
          continue;
        }
        try {
          anim.finish();
        } catch {
          // Ignore animations that cannot be finished synchronously.
        }
      }
    };

    // Wait for data-theme and kinloom-theme-change listeners to start CSS transitions, then snap
    // finite document-timeline animations to their end state so axe never reads mid-transition colors.
    await nextFrameBounded();
    finishFiniteDocumentTransitions();
    await nextFrameBounded();
    finishFiniteDocumentTransitions();
    await nextFrameBounded();
  });
}

async function signInAs(
  page: Page,
  params: {
    readonly email: string;
    readonly displayName: string;
    readonly role: 'viewer' | 'editor' | 'admin';
  }
): Promise<void> {
  const { cookieName, cookieValue } = await wiki.createUserSession(params);
  await page.context().clearCookies();
  await page.context().addCookies([
    {
      name: cookieName,
      value: cookieValue,
      url: wiki.baseUrl,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);
}

function attachRuntimeErrorCollectors(page: Page): {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedResponses: string[];
} {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Ignore strict live-server CSP notices on pre-rendered static demo inline scripts / Google Fonts links.
      if (text.includes('violates the following Content Security Policy directive')) {
        return;
      }
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() === 404 && !res.url().includes('favicon')) {
      failedResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  return { consoleErrors, pageErrors, failedResponses };
}

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected on ${label}: scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`
  ).toBeLessThanOrEqual(metrics.clientWidth);
}

async function assertAxeClean(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();

  const seriousOrCritical = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious'
  );
  const formatted = seriousOrCritical.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => ({
      target: n.target.join(' '),
      summary: n.failureSummary,
    })),
  }));
  expect(formatted, `Axe serious/critical violations on ${label}`).toEqual([]);

  const allOther = results.violations
    .filter((v) => v.impact !== 'critical' && v.impact !== 'serious')
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => n.target.join(' ')),
    }));
  if (allOther.length > 0) {
    console.warn(`[axe-other] ${label}:`, JSON.stringify(allOther));
  }
}

async function assertTouchTargetsAtLeast44px(locator: Locator, label: string): Promise<void> {
  const count = await locator.count();
  expect(count, `Expected at least one touch control for ${label}`).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const el = locator.nth(i);
    if (!(await el.isVisible())) {
      continue;
    }
    const box = await el.boundingBox();
    const text = (await el.innerText().catch(() => '')) || (await el.getAttribute('aria-label')) || `#${i}`;
    expect(box, `Missing bounding box for ${label} (${text})`).not.toBeNull();
    expect(
      box!.height,
      `Touch target height < 44px on ${label} (${text}): got ${box!.height}px`
    ).toBeGreaterThanOrEqual(44);
  }
}

/**
 * Finds the exact on-screen coordinates of `phrase` inside `[data-discussion-field]`
 * and drags the real browser mouse across it to create a native user text selection.
 */
async function selectTextByMouseDrag(
  page: Page,
  fieldSelector: string,
  phrase: string
): Promise<{ readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }> {
  const region = page.locator(fieldSelector).first();
  await region.scrollIntoViewIfNeeded();

  const coords = await region.evaluate((el, targetPhrase) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const segments: Array<{ readonly node: Text; readonly start: number; readonly end: number }> = [];
    let full = '';
    let node = walker.nextNode();
    while (node !== null) {
      const parentEl = node.parentElement;
      if (!parentEl?.closest('[data-discussion-ignore="true"]')) {
        const value = node.nodeValue ?? '';
        if (value.length > 0) {
          const start = full.length;
          full += value;
          segments.push({ node: node as Text, start, end: full.length });
        }
      }
      node = walker.nextNode();
    }
    const idx = full.indexOf(targetPhrase);
    if (idx === -1) {
      return null;
    }
    const endIdx = idx + targetPhrase.length;
    const startSeg = segments.find((s) => idx >= s.start && idx < s.end);
    const endSeg = segments.find((s) => endIdx > s.start && endIdx <= s.end);
    if (!startSeg || !endSeg) {
      return null;
    }
    const startOffset = idx - startSeg.start;
    const endOffset = endIdx - endSeg.start;

    const startRange = document.createRange();
    startRange.setStart(startSeg.node, startOffset);
    startRange.setEnd(startSeg.node, Math.min(startSeg.node.length, startOffset + 1));
    const startRect = startRange.getBoundingClientRect();

    const endRange = document.createRange();
    endRange.setStart(endSeg.node, Math.max(0, endOffset - 1));
    endRange.setEnd(endSeg.node, endOffset);
    const endRect = endRange.getBoundingClientRect();

    const fullRange = document.createRange();
    fullRange.setStart(startSeg.node, startOffset);
    fullRange.setEnd(endSeg.node, endOffset);
    const fullRect = fullRange.getBoundingClientRect();

    return {
      startX: startRect.left + 1,
      startY: startRect.top + startRect.height / 2,
      endX: endRect.right - 1,
      endY: endRect.top + endRect.height / 2,
      left: fullRect.left,
      top: fullRect.top,
      right: fullRect.right,
      bottom: fullRect.bottom,
    };
  }, phrase);

  expect(coords, `Could not locate phrase "${phrase}" in ${fieldSelector}`).not.toBeNull();

  await page.mouse.move(coords!.startX, coords!.startY);
  await page.mouse.down();
  await page.mouse.move(coords!.endX, coords!.endY, { steps: 10 });
  await page.mouse.up();

  return {
    left: coords!.left,
    top: coords!.top,
    right: coords!.right,
    bottom: coords!.bottom,
  };
}

async function fetchJsonAsSession<T>(
  cookieHeader: string,
  urlPath: string,
  init?: RequestInit
): Promise<{ readonly status: number; readonly body: T }> {
  const headers = new Headers(init?.headers);
  headers.set('cookie', cookieHeader);
  headers.set('origin', wiki.baseUrl);
  if (init?.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const res = await wiki.server.fetch(
    new Request(`${wiki.baseUrl}${urlPath}`, {
      ...init,
      headers,
    })
  );
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

test('1. Reading Mode default, zero chrome noise, and static demo silence', async ({ page }) => {
  // Static demo: zero discussion controls and zero /api/discussions 404s
  const staticErrors = attachRuntimeErrorCollectors(page);
  const staticDiscussionRequests: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/discussions')) {
      staticDiscussionRequests.push(req.url());
    }
  });

  await page.goto(`${STATIC_DEMO_ORIGIN}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Family discussion controls' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Discuss\b/ })).toHaveCount(0);
  await expect(page.locator('mark')).toHaveCount(0);
  expect(staticDiscussionRequests).toEqual([]);
  expect(staticErrors.consoleErrors).toEqual([]);
  expect(staticErrors.pageErrors).toEqual([]);
  expect(staticErrors.failedResponses).toEqual([]);

  // Live server as signed-in viewer: Reading Mode is ON by default
  const liveErrors = attachRuntimeErrorCollectors(page);
  await signInAs(page, { email: 'viewer@example.com', displayName: 'Alex Garcia', role: 'viewer' });
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await applyTheme(page, 'light');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  const actionStrip = page.getByRole('region', {
    name: /Contribute to Abraham Lincoln|Actions for Abraham Lincoln/,
  });
  await expect(actionStrip).toBeVisible();
  const toggleBtn = actionStrip.getByRole('button', { name: /^Discuss\b/ });
  await expect(toggleBtn).toBeVisible();
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'false');

  await expect(page.locator('mark')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Family discussions margin' })).toHaveCount(0);

  await assertNoHorizontalOverflow(page, 'person reading mode desktop light');
  await assertAxeClean(page, 'person reading mode desktop light');
  await captureScreenshot(page, '01-person-reading-desktop-light.png');

  await applyTheme(page, 'dark');
  await assertAxeClean(page, 'person reading mode desktop dark');

  expect(liveErrors.consoleErrors).toEqual([]);
  expect(liveErrors.pageErrors).toEqual([]);
  expect(liveErrors.failedResponses).toEqual([]);
});

test('2. Viewer role boundaries, URL sync, real mouse text selection, comment, research request, reply, and delete', async ({
  page,
}) => {
  const errors = attachRuntimeErrorCollectors(page);
  await signInAs(page, { email: 'viewer@example.com', displayName: 'Alex Garcia', role: 'viewer' });

  // Viewer cannot access /research (no nav link, restricted screen, API returns 403)
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await applyTheme(page, 'light');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Research Queue/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Photo' })).toHaveCount(0);

  const researchApiRes = await page.request.get(`${wiki.baseUrl}/api/research-requests`);
  expect(researchApiRes.status()).toBe(403);

  await page.goto(`${wiki.baseUrl}/research`);
  await expect(
    page.getByText('Sign in with an Editor or Admin account to review and answer family research requests.')
  ).toBeVisible();

  // Return to Abraham Lincoln and turn on Discussion Mode
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  const toggleBtn = page.getByRole('button', { name: /^Discuss\b/ });
  await toggleBtn.click();
  await expect(page).toHaveURL(/\?discussion=1/);
  await expect(page.getByRole('button', { name: /^Discuss\b/ })).toHaveAttribute('aria-pressed', 'true');
  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  await expect(rail).toBeVisible();

  // Expand biography if collapsed so full passage and inline citations are visible
  const readFullBio = page.getByRole('button', { name: 'Read full biography' });
  if (await readFullBio.isVisible()) {
    await readFullBio.click();
  }

  // Real browser mouse drag across text adjacent to an inline citation
  const passageOne = 'frontier upbringing from Hardin County, Kentucky';
  const passageOneRect = await selectTextByMouseDrag(
    page,
    '[data-discussion-field="narrative.nar_abraham_lincoln_bio"]',
    passageOne
  );

  const popover = page.getByRole('toolbar', { name: 'Annotate selected text' });
  await expect(popover).toBeVisible();

  // Popover must stay inside viewport bounds and not collide with sticky top bar
  const popoverBox = await popover.boundingBox();
  const topBarBox = await page.locator('header').first().boundingBox();
  expect(popoverBox).not.toBeNull();
  expect(popoverBox!.x).toBeGreaterThanOrEqual(0);
  expect(popoverBox!.y).toBeGreaterThanOrEqual(topBarBox ? topBarBox.y + topBarBox.height : 0);
  expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(1440);
  expect(popoverBox!.y + popoverBox!.height).toBeLessThanOrEqual(900);
  // Must not cover the selected text line
  const overlapsSelection =
    popoverBox!.y < passageOneRect.bottom && popoverBox!.y + popoverBox!.height > passageOneRect.top;
  expect(overlapsSelection, 'Selection popover covered the selected prose line').toBe(false);

  // Create Family Comment
  await popover.getByRole('button', { name: 'Add Comment' }).click();
  const draftCard = rail.getByRole('article', { name: 'New discussion draft' });
  await expect(draftCard).toBeVisible();
  await draftCard
    .getByLabel('Family comment')
    .fill('Grandma always noted the Hardin County creek cabin in her ledger.');
  await draftCard.getByRole('button', { name: 'Post Comment' }).click();
  await expect(draftCard).toHaveCount(0);

  // Verify highlight renders cleanly without duplicating characters or breaking surrounding text/citations
  const firstMark = page.locator('mark', { hasText: passageOne });
  await expect(firstMark).toHaveCount(1);
  await expect(page.locator('[data-discussion-field="narrative.nar_abraham_lincoln_bio"]')).toContainText(
    'In December 1859, Abraham Lincoln sketched his frontier upbringing from Hardin County, Kentucky, through Indiana to Illinois for Jesse W. Fell.'
  );

  // Verify margin card shows Rev # badge + author name + ZERO raw email in DOM
  await expect(rail).toContainText('Alex Garcia');
  await expect(rail).toContainText(/Rev #\d+/);
  const fullHtml = await page.content();
  expect(fullHtml).not.toContain('viewer@example.com');

  // Select second passage and submit a Research Request with email notification checked
  const passageTwo = 'U.S. Patent No. 6,469 for buoying river vessels over shoals';
  await selectTextByMouseDrag(
    page,
    '[data-discussion-field="narrative.nar_abraham_lincoln_bio"]',
    passageTwo
  );
  await expect(popover).toBeVisible();
  await popover.getByRole('button', { name: 'Ask a Researcher' }).click();
  await expect(draftCard).toBeVisible();
  const notifyCheckbox = draftCard.getByRole('checkbox', { name: 'Notify me by email when answered' });
  await expect(notifyCheckbox).toBeChecked();
  await draftCard
    .getByLabel('Research question')
    .fill('Can we attach the National Archives patent drawing citation to this passage?');
  await draftCard.getByRole('button', { name: 'Send Research Request' }).click();
  await expect(draftCard).toHaveCount(0);

  const secondMark = page.locator('mark', { hasText: passageTwo });
  await expect(secondMark).toHaveCount(1);

  // Capture desktop light, desktop dark, and mobile exploratory screenshots + axe checks
  await assertNoHorizontalOverflow(page, 'person discussion desktop light');
  await assertAxeClean(page, 'person discussion desktop light');
  await captureScreenshot(page, '02-person-discussion-desktop-light.png');

  await applyTheme(page, 'dark');
  await assertAxeClean(page, 'person discussion desktop dark');
  await captureScreenshot(page, '03-person-discussion-desktop-dark.png');

  await applyTheme(page, 'light');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await assertNoHorizontalOverflow(page, 'person discussion mobile 390');
  await assertAxeClean(page, 'person discussion mobile 390');
  await assertTouchTargetsAtLeast44px(
    page.locator('main button:visible').filter({ hasText: /^Discuss\b|Reply|Delete|Comment on section/ }),
    'person discussion mobile buttons'
  );
  await captureScreenshot(page, '04-person-discussion-mobile-390.png', false);

  await page.setViewportSize({ width: 1440, height: 900 });

  // Full page reload persists ?discussion=1 and re-anchors both highlights
  await page.reload();
  await expect(page).toHaveURL(/discussion=1/);
  await expect(page.getByRole('complementary', { name: 'Family discussions margin' })).toBeVisible();
  if (await page.getByRole('button', { name: 'Read full biography' }).isVisible()) {
    await page.getByRole('button', { name: 'Read full biography' }).click();
  }
  await expect(page.locator('mark', { hasText: passageOne })).toHaveCount(1);
  await expect(page.locator('mark', { hasText: passageTwo })).toHaveCount(1);

  // Bidirectional highlight <-> card activation
  await page.locator('mark', { hasText: passageOne }).locator('button').click();
  const commentCard = rail.locator('article').filter({ hasText: 'Hardin County creek cabin' });
  const requestCard = rail.locator('article').filter({ hasText: 'National Archives patent drawing' });
  await expect(commentCard.locator('button[aria-pressed="true"]').first()).toBeVisible();

  await requestCard.getByRole('button', { name: 'Research Request' }).click();
  await expect(page.locator('mark', { hasText: passageTwo })).toHaveAttribute(
    'data-discussion-active',
    'true'
  );

  // Reply to thread and delete own reply via inline confirmation (no window.confirm)
  let dialogTriggered = false;
  page.on('dialog', async (d) => {
    dialogTriggered = true;
    await d.dismiss();
  });

  await commentCard.getByRole('button', { name: 'Reply' }).click();
  await commentCard.getByLabel('Reply to thread').fill('Adding a follow-up note to test delete.');
  await commentCard.getByRole('button', { name: 'Post Reply' }).click();
  await expect(commentCard).toContainText('Adding a follow-up note to test delete.');

  const replyItem = commentCard.locator('li').filter({ hasText: 'Adding a follow-up note to test delete.' });
  await replyItem.getByRole('button', { name: 'Delete' }).click();
  await expect(replyItem).toContainText('Delete this comment permanently?');
  await replyItem.getByRole('button', { name: 'Delete Comment' }).click();
  await expect(commentCard).not.toContainText('Adding a follow-up note to test delete.');
  expect(dialogTriggered).toBe(false);

  // Reload confirms reply stays deleted while parent comment persists
  await page.reload();
  const reloadedCommentCard = page
    .getByRole('complementary', { name: 'Family discussions margin' })
    .locator('article')
    .filter({ hasText: 'Hardin County creek cabin' });
  await expect(reloadedCommentCard).toBeVisible();
  await expect(reloadedCommentCard).not.toContainText('Adding a follow-up note to test delete.');

  expect(errors.consoleErrors).toEqual([]);
  expect(errors.pageErrors).toEqual([]);
  expect(errors.failedResponses).toEqual([]);
});

test('3. Keyboard-only commenting, aria-live announcements, and keyboard highlight navigation', async ({
  page,
}) => {
  await signInAs(page, { email: 'viewer@example.com', displayName: 'Alex Garcia', role: 'viewer' });
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  // Toggle Discussion Mode via keyboard Space/Enter
  const toggleBtn = page.getByRole('button', { name: /^Discuss\b/ });
  await toggleBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /^Discuss\b/ })).toHaveAttribute('aria-pressed', 'true');

  if (await page.getByRole('button', { name: 'Read full biography' }).isVisible()) {
    await page.getByRole('button', { name: 'Read full biography' }).focus();
    await page.keyboard.press('Enter');
  }

  // Activate "Comment on section" via keyboard without any mouse selection
  const sectionCommentBtn = page
    .locator('[data-discussion-field="narrative.nar_abraham_lincoln_bio"]')
    .getByRole('button', { name: /Comment on section:/ });
  await sectionCommentBtn.focus();
  await page.keyboard.press('Enter');

  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  const draftCard = rail.getByRole('article', { name: 'New discussion draft' });
  await expect(draftCard).toBeVisible();

  const textarea = draftCard.getByLabel('Family comment');
  await textarea.focus();
  await page.keyboard.type('Keyboard-authored note on this biography section.');

  const postBtn = draftCard.getByRole('button', { name: 'Post Comment' });
  await postBtn.focus();
  await page.keyboard.press('Enter');
  await expect(draftCard).toHaveCount(0);

  // Verify polite aria-live announcement
  await expect(page.locator('[aria-live="polite"]').filter({ hasText: 'Family comment added.' })).toHaveCount(
    1
  );

  // Navigate highlight by keyboard and press Enter to activate
  const markBtn = page
    .locator('[data-discussion-field="narrative.nar_abraham_lincoln_bio"] mark button')
    .first();
  await expect(markBtn).toBeVisible();
  await markBtn.focus();
  await page.keyboard.press('Enter');
  await expect(markBtn).toHaveAttribute('aria-pressed', 'true');
});

test('4. Photo / Document Lightbox Region Annotator (pointer drag + keyboard fallback + desktop & mobile persistence)', async ({
  page,
}) => {
  await signInAs(page, { email: 'viewer@example.com', displayName: 'Alex Garcia', role: 'viewer' });
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await applyTheme(page, 'light');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  // Open a real media item in ArchivalLightbox
  const mediaCard = page
    .locator('#person-media button')
    .filter({ hasText: /Lincoln/i })
    .first();
  await mediaCard.scrollIntoViewIfNeeded();
  await mediaCard.click();

  const lightbox = page.getByRole('dialog', { name: 'Photo and document lightbox' });
  await expect(lightbox).toBeVisible();

  // Open folio drawer if not already open
  const detailsBtn = lightbox.getByRole('button', { name: /Details/i });
  if ((await detailsBtn.getAttribute('aria-pressed')) !== 'true') {
    await detailsBtn.click();
  }

  // Enable Discussion Mode inside Lightbox drawer
  const lbDiscussionToggle = lightbox.getByRole('button', { name: 'Discussion Mode' });
  await expect(lbDiscussionToggle).toBeVisible();
  await lbDiscussionToggle.click();
  await expect(lbDiscussionToggle).toHaveAttribute('aria-pressed', 'true');

  // Verify overlay box aligns with the rendered image (NOT offset by letterboxing)
  const overlay = lightbox.getByTestId('lightbox-region-overlay');
  const stageImg = lightbox.locator('img').first();
  await expect(stageImg).toBeVisible();
  await expect(overlay).toBeVisible();

  await expect
    .poll(async () => {
      const [imgBoxNow, overlayBoxNow] = await Promise.all([stageImg.boundingBox(), overlay.boundingBox()]);
      if (!imgBoxNow || !overlayBoxNow) {
        return Number.POSITIVE_INFINITY;
      }
      return Math.max(
        Math.abs(overlayBoxNow.x - imgBoxNow.x),
        Math.abs(overlayBoxNow.y - imgBoxNow.y),
        Math.abs(overlayBoxNow.width - imgBoxNow.width),
        Math.abs(overlayBoxNow.height - imgBoxNow.height)
      );
    })
    .toBeLessThanOrEqual(3);

  const overlayBox = await overlay.boundingBox();
  expect(overlayBox).not.toBeNull();

  // Real pointer drag across the image
  await lightbox.getByRole('button', { name: 'Mark area on photo' }).click();
  const startX = overlayBox!.x + overlayBox!.width * 0.2;
  const startY = overlayBox!.y + overlayBox!.height * 0.2;
  const endX = overlayBox!.x + overlayBox!.width * 0.65;
  const endY = overlayBox!.y + overlayBox!.height * 0.6;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 10 });
  await page.mouse.up();

  await expect(lightbox.getByTestId('lightbox-region-draft-box')).toBeVisible();
  await lightbox
    .getByLabel('Photo annotation note')
    .fill('Alexander Gardner studio collar detail from 1863.');
  await lightbox.getByRole('button', { name: 'Save Photo Note' }).click();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 1' })).toBeVisible();

  // Keyboard-only "Mark center area (keyboard)" fallback
  await lightbox.getByRole('button', { name: 'Mark center area (keyboard)' }).focus();
  await page.keyboard.press('Enter');
  await expect(lightbox.getByTestId('lightbox-region-draft-box')).toBeVisible();
  await lightbox.getByLabel('Photo annotation note').fill('Keyboard-pinned studio backdrop note.');
  await lightbox.getByRole('button', { name: 'Save Photo Note' }).click();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 2' })).toBeVisible();

  // Clicking pin 1 activates its matching card in LightboxFolioDrawer
  await lightbox.getByRole('button', { name: 'Photo annotation 1' }).click();
  await expect(
    lightbox.locator('button[aria-pressed="true"]').filter({ hasText: 'Alexander Gardner studio collar' })
  ).toBeVisible();

  await assertAxeClean(page, 'lightbox region annotator desktop');
  await captureScreenshot(page, '06-lightbox-region-annotator-desktop.png');

  // Reload on ?discussion=1&thread=<photo_thread_id> -> lightbox auto-opens with region & drawer active
  await page.reload();
  await expect(lightbox).toBeVisible();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 1' })).toBeVisible();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 2' })).toBeVisible();
  await expect(
    lightbox.locator('button[aria-pressed="true"]').filter({ hasText: 'Alexander Gardner studio collar' })
  ).toBeVisible();
  await expect(lightbox.getByRole('button', { name: 'Copy link' }).first()).toBeVisible();
  await assertAxeClean(page, 'lightbox deep-link auto-open desktop');

  // Closing the lightbox keeps it closed while ?discussion=1&thread=<id> remains active,
  // revealing the visual photo-anchor card and Copy link control in the Discussion Margin Rail
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeHidden();
  await page.evaluate(() => window.scrollTo(0, 0));
  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  await expect(rail).toBeVisible();
  const photoAnchorCard = rail.getByRole('button', { name: /Open photo/i }).first();
  await expect(photoAnchorCard).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Copy link' }).first()).toBeVisible();
  await assertAxeClean(page, 'discussion margin rail photo-anchor card light');
  await captureScreenshot(page, '06b-margin-rail-photo-anchor-light.png');

  await applyTheme(page, 'dark');
  await assertAxeClean(page, 'discussion margin rail photo-anchor card dark');
  await captureScreenshot(page, '06c-margin-rail-photo-anchor-dark.png');
  await applyTheme(page, 'light');

  // Clicking the photo-anchor card in the margin rail reopens the lightbox on that photo
  await photoAnchorCard.click();
  await expect(lightbox).toBeVisible();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 1' })).toBeVisible();
  await expect(lightbox.getByRole('button', { name: 'Photo annotation 2' })).toBeVisible();

  // Verify on Mobile (390x844) — wait for ResizeObserver to settle after viewport resize
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => {
      const mOverlay = await overlay.boundingBox();
      const mImg = await stageImg.boundingBox();
      if (!mOverlay || !mImg) {
        return 999;
      }
      return Math.max(
        Math.abs(mOverlay.x - mImg.x),
        Math.abs(mOverlay.y - mImg.y),
        Math.abs(mOverlay.width - mImg.width),
        Math.abs(mOverlay.height - mImg.height)
      );
    })
    .toBeLessThanOrEqual(3);
  await captureScreenshot(page, '07-lightbox-region-annotator-mobile-390.png');
});

test('5. Live steward edit (Rev N -> Rev N+1): re-anchoring, Outdated state, and View Rev #N modal with Escape focus restoration', async ({
  page,
}) => {
  const viewerSession = await wiki.createUserSession({
    email: 'viewer@example.com',
    displayName: 'Alex Garcia',
    role: 'viewer',
  });
  const editorSession = await wiki.createUserSession({
    email: 'researcher@example.com',
    displayName: 'Zhang Wei',
    role: 'editor',
  });
  const editorCookie = `${editorSession.cookieName}=${editorSession.cookieValue}`;

  await page.context().addCookies([
    {
      name: viewerSession.cookieName,
      value: viewerSession.cookieValue,
      url: wiki.baseUrl,
      httpOnly: true,
      sameSite: 'Lax',
    },
  ]);

  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
  await applyTheme(page, 'light');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  if (await page.getByRole('button', { name: 'Read full biography' }).isVisible()) {
    await page.getByRole('button', { name: 'Read full biography' }).click();
  }

  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  const popover = page.getByRole('toolbar', { name: 'Annotate selected text' });

  // Passage 1: will survive edit (shifted by prepended text)
  const keptQuote = 'frontier upbringing from Hardin County, Kentucky';
  await selectTextByMouseDrag(page, '[data-discussion-field="narrative.nar_abraham_lincoln_bio"]', keptQuote);
  await popover.getByRole('button', { name: 'Add Comment' }).click();
  await rail.getByLabel('Family comment').fill('Passage 1 note that should re-anchor cleanly.');
  await rail.getByRole('button', { name: 'Post Comment' }).click();

  // Passage 2: will be rewritten/removed by steward
  const removedQuote = 'U.S. Patent No. 6,469 for buoying river vessels over shoals';
  await selectTextByMouseDrag(
    page,
    '[data-discussion-field="narrative.nar_abraham_lincoln_bio"]',
    removedQuote
  );
  await popover.getByRole('button', { name: 'Add Comment' }).click();
  await rail.getByLabel('Family comment').fill('Passage 2 note that should become outdated.');
  await rail.getByRole('button', { name: 'Post Comment' }).click();

  await expect(page.locator('mark', { hasText: keptQuote })).toHaveCount(1);
  await expect(page.locator('mark', { hasText: removedQuote })).toHaveCount(1);

  // Steward edits Abraham Lincoln's narrative: prepends text before Passage 1 and removes Passage 2
  const narRes = await fetchJsonAsSession<{
    entity: Record<string, unknown> & { body_md: string };
    current_revision_id: number;
  }>(editorCookie, '/api/entities/narrative/nar_abraham_lincoln_bio');
  expect(narRes.status).toBe(200);

  const originalBody = narRes.body.entity.body_md;
  const updatedBody = `Archival editorial preface added in revision update.\n\n${originalBody.replace(
    'In May 1849, he received U.S. Patent No. 6,469 for buoying river vessels over shoals.[^src_nara_patent_6469|med_scan_nara_patent_6469_petition]',
    'In May 1849, federal inventors registered a riverboat buoyancy device in Washington.'
  )}`;

  const updateRes = await fetchJsonAsSession<{ revision_id: number }>(
    editorCookie,
    '/api/entities/narrative/nar_abraham_lincoln_bio',
    {
      method: 'PUT',
      body: JSON.stringify({
        expected_parent_revision_id: narRes.body.current_revision_id,
        data: { ...narRes.body.entity, body_md: updatedBody },
        summary: 'Add archival preface and rewrite patent sentence',
        has_primary_source: true,
      }),
    }
  );
  expect(updateRes.status).toBe(200);

  // Reload as viewer with ?discussion=1
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  if (await page.getByRole('button', { name: 'Read full biography' }).isVisible()) {
    await page.getByRole('button', { name: 'Read full biography' }).click();
  }

  // Thread 1 stays highlighted with "Anchored · added on Rev #N"
  await expect(page.locator('mark', { hasText: keptQuote })).toHaveCount(1);
  const keptCard = rail
    .locator('article')
    .filter({ hasText: 'Passage 1 note that should re-anchor cleanly.' });
  await expect(keptCard).toContainText(/Anchored · added on Rev #\d+/);

  // Thread 2 moves into "Outdated on Rev #..." with badge "Outdated · from Rev #N"
  await expect(
    page.locator('[data-discussion-field="narrative.nar_abraham_lincoln_bio"] mark', {
      hasText: removedQuote,
    })
  ).toHaveCount(0);
  await expect(rail.getByRole('heading', { name: /Quoted text changed since Rev #\d+ \(1\)/ })).toBeVisible();
  const outdatedCard = rail
    .locator('article')
    .filter({ hasText: 'Passage 2 note that should become outdated.' });
  await expect(outdatedCard).toContainText(/Outdated · from Rev #\d+/);

  // Expand native <details> to verify prefix + exact + suffix and open View Rev #N dialog
  await outdatedCard.locator('summary').click();
  await expect(outdatedCard).toContainText(removedQuote);

  const viewRevBtn = outdatedCard.getByRole('button', { name: /View Rev #\d+/ });
  await expect(viewRevBtn).toBeVisible();
  await viewRevBtn.click();

  const revDialog = page.getByRole('dialog', { name: /Revision #\d+ Snapshot/ });
  await expect(revDialog).toBeVisible();
  await expect(revDialog.locator('mark', { hasText: removedQuote })).toBeVisible();

  await assertAxeClean(page, 'revision snapshot dialog desktop');
  await captureScreenshot(page, '05-revision-snapshot-dialog-desktop.png');

  // Press Escape -> dialog closes AND focus strictly restores to triggering View Rev #N button
  await page.keyboard.press('Escape');
  await expect(revDialog).toHaveCount(0);
  await expect(viewRevBtn).toBeFocused();
});

test('6. Researcher Queue (/research) claim, complete & notify, email payload, one-click opt-out, preference switch, and living-person redaction', async ({
  page,
}) => {
  const viewerSession = await wiki.createUserSession({
    email: 'viewer@example.com',
    displayName: 'Alex Garcia',
    role: 'viewer',
  });
  const viewerCookie = `${viewerSession.cookieName}=${viewerSession.cookieValue}`;

  // Seed two research requests as viewer: one on Abraham Lincoln, one on living person Jordan Mercer
  const lincolnReq = await fetchJsonAsSession<{ thread: { thread_id: string } }>(
    viewerCookie,
    '/api/discussions/person/p_abraham_lincoln_1809/threads',
    {
      method: 'POST',
      body: JSON.stringify({
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_abraham_lincoln_bio',
          exact: 'married Mary Ann Todd on November 4, 1842',
          prefix: 'After settling in Springfield, he ',
          suffix: '.',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Please verify the Sangamon County marriage register volume and page.',
        notify_on_complete: true,
      }),
    }
  );
  expect(lincolnReq.status).toBe(201);
  const lincolnThreadId = lincolnReq.body.thread.thread_id;

  const secondLincolnReq = await fetchJsonAsSession<{ thread: { thread_id: string } }>(
    viewerCookie,
    '/api/discussions/person/p_abraham_lincoln_1809/threads',
    {
      method: 'POST',
      body: JSON.stringify({
        anchor: {
          kind: 'whole_entity',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Follow-up request to verify opt-out skips email.',
        notify_on_complete: true,
      }),
    }
  );
  expect(secondLincolnReq.status).toBe(201);
  const secondThreadId = secondLincolnReq.body.thread.thread_id;

  const livingReq = await fetchJsonAsSession<{ thread: { thread_id: string } }>(
    viewerCookie,
    '/api/discussions/person/p_jordan_mercer_living/threads',
    {
      method: 'POST',
      body: JSON.stringify({
        anchor: {
          kind: 'whole_entity',
          revision_id: 1,
        },
        thread_kind: 'research_request',
        body_md: 'Check private birth certificate for Jordan Mercer born 1995-04-12.',
        notify_on_complete: true,
      }),
    }
  );
  expect(livingReq.status).toBe(201);
  const livingThreadId = livingReq.body.thread.thread_id;

  // Sign in as editor/researcher and verify quiet /research nav link + count badge
  await signInAs(page, { email: 'researcher@example.com', displayName: 'Zhang Wei', role: 'editor' });
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await applyTheme(page, 'light');

  const researchNavLink = page.locator('header nav a[href="/research"]').first();
  if (await researchNavLink.isVisible()) {
    await expect(researchNavLink).toContainText('Research Queue');
    await expect(researchNavLink).toContainText('3');
    await researchNavLink.click();
  } else {
    await page.goto(`${wiki.baseUrl}/research`);
  }

  await expect(page.getByRole('heading', { name: 'Research Queue', exact: true })).toBeVisible();

  // Keyboard arrow navigation across status tabs
  const openTab = page.getByRole('tab', { name: /Open/ });
  await expect(openTab).toHaveAttribute('aria-selected', 'true');
  await openTab.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /In Progress/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(openTab).toHaveAttribute('aria-selected', 'true');

  // Claim Abraham Lincoln request (open -> in_progress)
  const lincolnCard = page
    .locator('li')
    .filter({ hasText: 'Sangamon County marriage register volume and page' });
  await expect(lincolnCard).toBeVisible();
  await lincolnCard.getByRole('button', { name: 'Claim Request' }).click();

  await page.getByRole('tab', { name: /In Progress/ }).click();
  const claimedCard = page
    .locator('li')
    .filter({ hasText: 'Sangamon County marriage register volume and page' });
  await expect(claimedCard).toContainText('Claimed by Zhang Wei');

  // Open resolution composer, attach a real archive source, and inspect screenshots
  await claimedCard.getByRole('button', { name: 'Answer & Notify' }).click();
  await claimedCard
    .getByLabel('Findings & resolution summary')
    .fill(
      'Verified in Sangamon County Marriage Register, Vol. 2, p. 114, officiated by Rev. Charles Dresser.'
    );
  await claimedCard.getByLabel('Linked Sources').fill('Sangamon');
  await claimedCard.locator('ul[aria-label="Matching archive sources"] button').first().click();
  await expect(claimedCard.getByRole('group', { name: 'Selected linked sources' })).toBeVisible();

  await assertNoHorizontalOverflow(page, 'research queue desktop light');
  await assertAxeClean(page, 'research queue desktop light');
  await captureScreenshot(page, '08-research-queue-desktop-light.png');

  await applyTheme(page, 'dark');
  await assertAxeClean(page, 'research queue desktop dark');
  await captureScreenshot(page, '09-research-queue-desktop-dark.png');

  await applyTheme(page, 'light');
  await page.setViewportSize({ width: 390, height: 844 });
  await assertNoHorizontalOverflow(page, 'research queue mobile 390');
  await assertAxeClean(page, 'research queue mobile 390');
  await assertTouchTargetsAtLeast44px(
    page.locator('main button:visible').filter({ hasText: /Complete & Send Email|Cancel|All|Open/ }),
    'research queue mobile controls'
  );
  await captureScreenshot(page, '10-research-queue-mobile-390.png', true);

  await page.setViewportSize({ width: 1440, height: 900 });

  // Complete & Send Email
  await claimedCard.getByRole('button', { name: 'Complete & Send Email' }).click();
  await expect(page.getByText('Answered and emailed requester.')).toBeVisible();

  // Verify captured outbound email payload
  const completionEmail = wiki.sentEmails.find(
    (m) => m.idempotencyKey === `research-complete-${lincolnThreadId}-v1`
  );
  expect(completionEmail).toBeDefined();
  expect(completionEmail!.to).toBe('viewer@example.com');
  expect(completionEmail!.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  expect(completionEmail!.headers?.['List-Unsubscribe']).toContain('/api/discussions/email-opt-out?token=');
  expect(completionEmail!.html).toContain('Verified in Sangamon County Marriage Register');
  expect(completionEmail!.text).toContain('Verified in Sangamon County Marriage Register');

  // Deep link has ?discussion=1&thread=<id> with ZERO PII in query params
  const deepLinkMatch = completionEmail!.text.match(/https?:\/\/[^\s]+\/person\/[^\s]+/);
  expect(deepLinkMatch, 'Expected deep link in completion email text').not.toBeNull();
  const deepLinkUrl = new URL(deepLinkMatch![0]);
  expect(deepLinkUrl.searchParams.get('discussion')).toBe('1');
  expect(deepLinkUrl.searchParams.get('thread')).toBe(lincolnThreadId);
  expect(deepLinkUrl.search).not.toContain('viewer@example.com');

  // Navigate deep link against live test server -> Discussion Mode opens focused on answered thread
  await page.goto(`${wiki.baseUrl}${deepLinkUrl.pathname}${deepLinkUrl.search}`);
  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  await expect(rail).toBeVisible();
  const resolvedCard = rail
    .locator('article')
    .filter({ hasText: 'Verified in Sangamon County Marriage Register' });
  await expect(resolvedCard).toBeVisible();
  await expect(resolvedCard).toContainText('Resolution');
  await expect(resolvedCard.getByRole('group', { name: 'Linked sources' })).toBeVisible();

  // Complete living-person request BEFORE opt-out and verify ZERO living PII in email
  await page.goto(`${wiki.baseUrl}/research`);
  await page.getByRole('tab', { name: /Open/ }).click();
  const livingCard = page.locator('li').filter({ hasText: 'Check private birth certificate' });
  await expect(livingCard).toBeVisible();
  await livingCard.getByRole('button', { name: 'Answer & Notify' }).click();
  await livingCard
    .getByLabel('Findings & resolution summary')
    .fill('Confirmed confidential vital record for Jordan Mercer dated 1995-04-12.');
  await livingCard.getByRole('button', { name: 'Complete & Send Email' }).click();
  await expect(page.getByText('Answered and emailed requester.')).toBeVisible();

  const livingEmail = wiki.sentEmails.find(
    (m) => m.idempotencyKey === `research-complete-${livingThreadId}-v1`
  );
  expect(livingEmail).toBeDefined();
  const livingCombined = `${livingEmail!.subject}\n${livingEmail!.html}\n${livingEmail!.text}`;
  expect(livingCombined).not.toContain('Jordan Mercer');
  expect(livingCombined).not.toContain('1995-04-12');
  expect(livingCombined).not.toContain('confidential vital record');
  expect(livingCombined).not.toContain('Check private birth certificate');

  // Extract signed one-click opt-out URL from completion email and visit it
  const optOutMatch = completionEmail!.text.match(
    /https?:\/\/[^\s]+\/api\/discussions\/email-opt-out\?token=[^\s]+/
  );
  expect(optOutMatch, 'Expected signed one-click opt-out URL in completion email').not.toBeNull();
  const optOutUrl = new URL(optOutMatch![0]);
  await page.goto(`${wiki.baseUrl}${optOutUrl.pathname}${optOutUrl.search}`);
  await expect(page.getByRole('heading', { name: 'Email notifications turned off' })).toBeVisible();

  // Completing subsequent request for same opted-out viewer skips email
  await page.goto(`${wiki.baseUrl}/research`);
  await page.getByRole('tab', { name: /Open/ }).click();
  const secondCard = page.locator('li').filter({ hasText: 'verify opt-out skips email' });
  await expect(secondCard).toBeVisible();
  await secondCard.getByRole('button', { name: 'Answer & Notify' }).click();
  await secondCard.getByLabel('Findings & resolution summary').fill('Verified opted-out follow-up.');
  await secondCard.getByRole('button', { name: 'Complete & Send Email' }).click();
  await expect(page.getByText(/requester opted out of research emails/i)).toBeVisible();
  expect(
    wiki.sentEmails.find((m) => m.idempotencyKey === `research-complete-${secondThreadId}-v1`)
  ).toBeUndefined();

  // Sign back in as viewer and toggle Research email notifications switch in top-bar account menu.
  // Wait for Abraham Lincoln's profile heading before clicking the top bar so PersonLoadingView
  // has already transitioned to PersonPage and will not unmount/remount ExplorerTopBar mid-click.
  await signInAs(page, { email: 'viewer@example.com', displayName: 'Alex Garcia', role: 'viewer' });
  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  const initialPrefsResponse = page.waitForResponse(
    (res) =>
      res.url().includes('/api/discussions/preferences') && res.request().method() === 'GET' && res.ok()
  );
  await page.getByRole('button', { name: /Account menu for Alex Garcia/ }).click();
  await initialPrefsResponse;
  const emailSwitch = page.getByRole('switch', { name: 'Answers to my research requests' });
  await expect(emailSwitch).toBeVisible();
  await expect(emailSwitch).toBeEnabled();
  await expect(emailSwitch).toHaveAttribute('aria-checked', 'false');

  const enableResponse = page.waitForResponse(
    (res) =>
      res.url().includes('/api/discussions/preferences') && res.request().method() === 'POST' && res.ok()
  );
  await emailSwitch.click();
  await enableResponse;
  await expect(emailSwitch).toHaveAttribute('aria-checked', 'true');

  const prefsAfterEnable = await page.request.get(`${wiki.baseUrl}/api/discussions/preferences`);
  expect(prefsAfterEnable.status()).toBe(200);
  expect(await prefsAfterEnable.json()).toEqual({ research_email_opt_out: false });

  const disableResponse = page.waitForResponse(
    (res) =>
      res.url().includes('/api/discussions/preferences') && res.request().method() === 'POST' && res.ok()
  );
  await emailSwitch.click();
  await disableResponse;
  await expect(emailSwitch).toHaveAttribute('aria-checked', 'false');
});

test('7. Read-only guest pass (invite_viewer) in Discussion Mode and Admin viewer role management', async ({
  page,
}) => {
  const viewerSession = await wiki.createUserSession({
    email: 'viewer@example.com',
    displayName: 'Alex Garcia',
    role: 'viewer',
  });
  const viewerCookie = `${viewerSession.cookieName}=${viewerSession.cookieValue}`;

  // Seed one anchored text comment + one photo region note
  const textThread = await fetchJsonAsSession<{ thread: { thread_id: string } }>(
    viewerCookie,
    '/api/discussions/person/p_abraham_lincoln_1809/threads',
    {
      method: 'POST',
      body: JSON.stringify({
        anchor: {
          kind: 'text_quote',
          field: 'narrative.nar_abraham_lincoln_bio',
          exact: 'frontier upbringing from Hardin County, Kentucky',
          prefix: 'sketched his ',
          suffix: ', through Indiana',
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Visible to invited reunion cousins in read-only mode.',
        notify_on_complete: false,
      }),
    }
  );
  expect(textThread.status).toBe(201);

  const photoThread = await fetchJsonAsSession<{ thread: { thread_id: string } }>(
    viewerCookie,
    '/api/discussions/person/p_abraham_lincoln_1809/threads',
    {
      method: 'POST',
      body: JSON.stringify({
        anchor: {
          kind: 'media_region',
          media_id: 'med_portrait_abraham_lincoln',
          x: 0.25,
          y: 0.2,
          w: 0.45,
          h: 0.4,
          revision_id: 1,
        },
        thread_kind: 'comment',
        body_md: 'Photo box visible to invited guests.',
        notify_on_complete: false,
      }),
    }
  );
  expect(photoThread.status).toBe(201);

  // Open invite link as guest (invite_viewer)
  const guestErrors = attachRuntimeErrorCollectors(page);
  const guestForbiddenResponses: string[] = [];
  page.on('response', (res) => {
    if (res.status() === 403) {
      guestForbiddenResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  await page.goto(`${wiki.baseUrl}/api/auth/invite/${wiki.inviteToken}`);
  await expect(page.getByRole('region', { name: 'Invite access notice' })).toBeVisible();

  await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
  await applyTheme(page, 'light');
  await page.getByRole('button', { name: /^Discuss\b/ }).click();
  if (await page.getByRole('button', { name: 'Read full biography' }).isVisible()) {
    await page.getByRole('button', { name: 'Read full biography' }).click();
  }

  const rail = page.getByRole('complementary', { name: 'Family discussions margin' });
  await expect(rail).toBeVisible();
  await expect(rail).toContainText(
    "You're viewing with a guest pass. Sign in for lasting access to add comments or ask a researcher."
  );
  await expect(rail).toContainText('Visible to invited reunion cousins in read-only mode.');
  await expect(
    page.locator('mark', { hasText: 'frontier upbringing from Hardin County, Kentucky' })
  ).toHaveCount(1);

  // No write controls or selection popover for guest pass
  await expect(rail.getByRole('button', { name: 'Reply' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Comment on section/ })).toHaveCount(0);
  await selectTextByMouseDrag(
    page,
    '[data-discussion-field="narrative.nar_abraham_lincoln_bio"]',
    'married Mary Ann Todd'
  );
  await expect(page.getByRole('toolbar', { name: 'Annotate selected text' })).toHaveCount(0);

  await assertAxeClean(page, 'guest invite discussion desktop');
  await captureScreenshot(page, '11-guest-invite-discussion-desktop.png');

  expect(guestErrors.consoleErrors).toEqual([]);
  expect(guestErrors.pageErrors).toEqual([]);
  expect(guestErrors.failedResponses).toEqual([]);
  expect(guestForbiddenResponses).toEqual([]);

  // Admin -> Members -> enroll new viewer + change role cleanly
  await signInAs(page, { email: wiki.adminEmail, displayName: 'Archive Steward', role: 'admin' });
  await page.goto(`${wiki.baseUrl}/admin`);
  await expect(page.getByRole('heading', { name: 'Enrolled Family Members' })).toBeVisible();

  await page.getByLabel('Member email').fill('newviewer@example.com');
  await page.getByLabel('Display name').fill('Sidney Jones');
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('viewer');
  await page.getByRole('button', { name: 'Add & Email Member' }).click();

  const sidneyRow = page.locator('tr').filter({ hasText: 'Sidney Jones' });
  await expect(sidneyRow).toBeVisible();
  await expect(sidneyRow.getByLabel('Role for Sidney Jones')).toHaveValue('viewer');

  await sidneyRow.getByLabel('Role for Sidney Jones').selectOption('editor');
  await expect(sidneyRow.getByLabel('Role for Sidney Jones')).toHaveValue('editor');
  await sidneyRow.getByLabel('Role for Sidney Jones').selectOption('viewer');
  await expect(sidneyRow.getByLabel('Role for Sidney Jones')).toHaveValue('viewer');
});
