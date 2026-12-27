import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { waitForLayoutSettled } from './helpers/deterministicWait.js';
import {
  applyMobileTheme,
  assertCleanMobileScrollAndNoOverflow,
  assertDiscussionModeProseCoverage,
  assertSelectionActionBarSafeOnTouch,
  attachMobileRuntimeCollectors,
  auditTouchTargetsInViewport,
  createMobileTouchContext,
  dispatchTouchGesture,
  MOBILE_TOUCH_PROFILES,
  selectTextPhraseOnTouch,
  tapAndAssertInViewportResponse,
  tapPointRaw,
  tapVisibleCenterRaw,
} from './helpers/mobileTouchRig.js';
import { stubExternalMapTiles } from './helpers/stubExternalMapTiles.js';
import { type LiveWikiTestHarness, startLiveWikiTestServer } from './helpers/wikiTestServer.js';

const SCREENSHOTS_DIR = process.env['KINLOOM_MOBILE_RIG_SCREENSHOTS_DIR']?.trim() || '';

let wiki: LiveWikiTestHarness;

test.beforeEach(async () => {
  wiki = await startLiveWikiTestServer();
});

test.afterEach(async () => {
  await wiki.close();
});

async function captureRigScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOTS_DIR) {
    return;
  }
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, filename),
    fullPage: false,
    animations: 'disabled',
  });
}

async function captureDarkAndLightScreenshots(
  page: Page,
  baseName: string,
  restoreTheme: 'dark' | 'light' = 'dark'
): Promise<void> {
  if (!SCREENSHOTS_DIR) {
    return;
  }
  await applyMobileTheme(page, 'dark');
  await captureRigScreenshot(page, `${baseName}-dark.png`);
  await applyMobileTheme(page, 'light');
  await captureRigScreenshot(page, `${baseName}-light.png`);
  await applyMobileTheme(page, restoreTheme);
}

async function signInMobileContext(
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

async function blockExternalMapTiles(page: Page): Promise<void> {
  await stubExternalMapTiles(page);
}

test('Invariant 1: Mobile OS selection safe-zone clearance for TextSelectionPopover (390x844 dark & 412x915 light)', async ({
  browser,
}) => {
  for (const [profileKey, theme, targetPhrase] of [
    ['iphone390', 'dark', 'Hardin County, Kentucky'],
    ['android412', 'light', 'November 4, 1842'],
  ] as const) {
    const profile = MOBILE_TOUCH_PROFILES[profileKey];
    const context = await createMobileTouchContext(browser, profile, theme);
    const page = await context.newPage();
    const collectors = attachMobileRuntimeCollectors(page);

    try {
      await blockExternalMapTiles(page);
      await signInMobileContext(page, {
        email: 'alex@example.com',
        displayName: 'Alex Garcia',
        role: 'editor',
      });

      await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
      await applyMobileTheme(page, theme);
      await expect(page.getByRole('button', { name: 'More actions' })).toHaveClass(
        /\bis-discussion-active\b/
      );
      await expect(page.getByRole('region', { name: /Contribute to/i })).toBeVisible();

      // Scroll slightly so selection is comfortably mid-viewport where OS callout spawns right above it
      const bodySelRect = await selectTextPhraseOnTouch(
        page,
        '#person-biography [data-discussion-field="narrative.nar_abraham_lincoln_bio"]',
        targetPhrase
      );
      const selectionBar = page.locator('[role="toolbar"][aria-label="Annotate selected text"]');
      await assertSelectionActionBarSafeOnTouch(
        page,
        bodySelRect,
        selectionBar,
        `[${profile.name} ${theme}] Biography body selection`
      );
      if (profileKey === 'iphone390') {
        await captureDarkAndLightScreenshots(page, '02-mobile-selection-docked', theme);
      }

      // Tapping "Add Comment" must open an IN-VIEWPORT composer even after touch clears native DOM selection
      const addCommentBtn = selectionBar.getByRole('button', { name: 'Add Comment' });
      const tapResponseBudgetMs = browser.browserType().name() === 'webkit' ? 3000 : 800;
      const draftTextarea = page.getByPlaceholder(/Share a family memory|What should a family researcher/i);
      await tapAndAssertInViewportResponse(
        page,
        addCommentBtn,
        draftTextarea,
        `[${profile.name} ${theme}] Selection "Add Comment" -> in-viewport composer`,
        tapResponseBudgetMs
      );

      const noteBody = `Touch rig selection note (${profile.name} ${theme})`;
      await draftTextarea.fill(noteBody);
      const postBtn = page.getByRole('button', { name: 'Post Comment' });
      await tapVisibleCenterRaw(page, postBtn, 'Post Comment');

      // Wait for posted thread to appear inside the mobile sheet before closing it
      await expect(page.locator('dialog[open]').getByText(noteBody)).toBeVisible({ timeout: 4000 });
      const closeSheetBtn = page
        .locator('dialog[open] button')
        .filter({ hasText: /^Close$/ })
        .first();
      await tapVisibleCenterRaw(page, closeSheetBtn, 'Close mobile thread sheet');
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      const inlineMarkBtn = page
        .locator('#person-biography mark button')
        .filter({ hasText: targetPhrase })
        .first();
      await inlineMarkBtn.scrollIntoViewIfNeeded();
      await waitForLayoutSettled(page);
      await tapAndAssertInViewportResponse(
        page,
        inlineMarkBtn,
        page.locator('dialog[open]').getByText(noteBody),
        `[${profile.name} ${theme}] Inline <mark> tap -> in-viewport thread sheet`,
        tapResponseBudgetMs
      );
      if (profileKey === 'iphone390') {
        await captureDarkAndLightScreenshots(page, '03-mobile-thread-sheet', theme);
      }

      expect(collectors.consoleErrors, 'Console errors').toEqual([]);
      expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
      expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('Invariant 2: Tapping "Comment on section" responds inside the current mobile viewport within 800ms', async ({
  browser,
}) => {
  for (const [profileKey, theme] of [
    ['iphone390', 'dark'],
    ['android412', 'light'],
  ] as const) {
    const profile = MOBILE_TOUCH_PROFILES[profileKey];
    const context = await createMobileTouchContext(browser, profile, theme);
    const page = await context.newPage();
    const collectors = attachMobileRuntimeCollectors(page);

    try {
      await blockExternalMapTiles(page);
      await signInMobileContext(page, {
        email: 'alex@example.com',
        displayName: 'Alex Garcia',
        role: 'editor',
      });

      await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
      await applyMobileTheme(page, theme);
      await expect(page.getByRole('button', { name: 'More actions' })).toHaveClass(
        /\bis-discussion-active\b/
      );
      await expect(page.getByRole('region', { name: /Contribute to/i })).toBeVisible();

      // Use a visible "Comment on section" button (timeline or biography)
      const sectionCommentBtn = page
        .locator('#person-timeline button')
        .filter({ hasText: 'Comment on section' })
        .first();
      await sectionCommentBtn.scrollIntoViewIfNeeded();
      await waitForLayoutSettled(page);

      const tapResponseBudgetMs = browser.browserType().name() === 'webkit' ? 3000 : 800;
      const draftTextarea = page.getByPlaceholder(/Share a family memory|What should a family researcher/i);
      await tapAndAssertInViewportResponse(
        page,
        sectionCommentBtn,
        draftTextarea,
        `[${profile.name} ${theme}] "Comment on section" -> in-viewport composer`,
        tapResponseBudgetMs
      );
      if (profileKey === 'iphone390') {
        await captureDarkAndLightScreenshots(page, '01-mobile-section-composer', theme);
      }

      // Verify clean dismiss via Cancel
      const cancelBtn = page
        .locator('dialog[open] button, aside button')
        .filter({ hasText: /^Cancel$/ })
        .first();
      await tapVisibleCenterRaw(page, cancelBtn, 'Cancel section draft');
      await expect(draftTextarea).toHaveCount(0);

      expect(collectors.consoleErrors, 'Console errors').toEqual([]);
      expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
      expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
    } finally {
      await context.close();
    }
  }
});

test('Invariant 4: Complete Discussion Mode prose coverage (biography heading, summary intro & collapsed preview button)', async ({
  browser,
}) => {
  const context = await createMobileTouchContext(browser, MOBILE_TOUCH_PROFILES.iphone390, 'dark');
  const page = await context.newPage();
  const collectors = attachMobileRuntimeCollectors(page);

  try {
    await blockExternalMapTiles(page);
    await signInMobileContext(page, {
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
      role: 'editor',
    });

    await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
    await applyMobileTheme(page, 'dark');
    await expect(page.getByRole('button', { name: 'More actions' })).toHaveClass(/\bis-discussion-active\b/);
    await expect(page.getByRole('region', { name: /Contribute to/i })).toBeVisible();

    await assertDiscussionModeProseCoverage(page);

    // Selecting biography heading AND summary intro must both open the safe-zone selection bar
    const selectionBar = page.locator('[role="toolbar"][aria-label="Annotate selected text"]');
    const headingSelRect = await selectTextPhraseOnTouch(
      page,
      '#person-biography article h3',
      'Original Records'
    );
    await assertSelectionActionBarSafeOnTouch(
      page,
      headingSelRect,
      selectionBar,
      'Biography heading selection'
    );

    const summarySelRect = await selectTextPhraseOnTouch(
      page,
      '#person-biography article p[class*="person-biography-summary"]',
      'Springfield'
    );
    await assertSelectionActionBarSafeOnTouch(
      page,
      summarySelRect,
      selectionBar,
      'Biography summary selection'
    );

    expect(collectors.consoleErrors, 'Console errors').toEqual([]);
    expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
    expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Invariant 5a: Mobile Lightbox immediate annotation affordance, off-canvas nav arrows & full-width bottom-sheet handle', async ({
  browser,
}) => {
  const context = await createMobileTouchContext(browser, MOBILE_TOUCH_PROFILES.iphone390, 'dark');
  const page = await context.newPage();
  const collectors = attachMobileRuntimeCollectors(page);

  try {
    await blockExternalMapTiles(page);
    await signInMobileContext(page, {
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
      role: 'editor',
    });

    await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
    await applyMobileTheme(page, 'dark');
    await expect(page.getByRole('button', { name: 'More actions' })).toHaveClass(/\bis-discussion-active\b/);

    const firstMediaCard = page.locator('#person-media button[class*="person-media-card"]').first();
    await firstMediaCard.scrollIntoViewIfNeeded();
    await waitForLayoutSettled(page);
    await tapVisibleCenterRaw(page, firstMediaCard, 'First gallery media card');

    const dialog = page.locator('dialog[open]').last();
    await expect(dialog).toBeVisible();
    await captureDarkAndLightScreenshots(page, '04-mobile-lightbox-open', 'dark');

    // Collect all three mobile lightbox chrome checks together so every defect surfaces clearly
    const chromeIssues: string[] = [];

    const annotateBtn = dialog
      .locator('header button, footer button, [data-testid="lightbox-mobile-annotate-btn"]')
      .filter({ hasText: /Annotate|Mark area|Pin note/i })
      .first();
    if ((await annotateBtn.count()) === 0 || !(await annotateBtn.isVisible())) {
      chromeIssues.push(
        'Missing visible Annotate / Mark area button in mobile Lightbox chrome when Discussion Mode is ON'
      );
    } else {
      const box = await annotateBtn.boundingBox();
      if (!box || box.height < 43.5) {
        chromeIssues.push(`Mobile Lightbox Annotate button height < 44px (${box?.height ?? 0}px)`);
      }
    }

    const arrowOverlap = await dialog.evaluate((dlg) => {
      const img = dlg.querySelector<HTMLImageElement>('img[class*="archival-lightbox-image"]');
      if (!img) {
        return { overlapping: false, detail: '' };
      }
      const imgRect = img.getBoundingClientRect();
      const navButtons = [
        ...dlg.querySelectorAll<HTMLButtonElement>('button[class*="archival-lightbox-nav"]'),
      ];
      for (const btn of navButtons) {
        const style = window.getComputedStyle(btn);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number.parseFloat(style.opacity) === 0
        ) {
          continue;
        }
        const br = btn.getBoundingClientRect();
        if (
          br.width > 0 &&
          br.height > 0 &&
          br.left < imgRect.right - 1 &&
          br.right > imgRect.left + 1 &&
          br.top < imgRect.bottom - 1 &&
          br.bottom > imgRect.top + 1
        ) {
          return {
            overlapping: true,
            detail: `Nav button "${btn.getAttribute('aria-label')}" overlaps stage image on mobile touch`,
          };
        }
      }
      return { overlapping: false, detail: '' };
    });
    if (arrowOverlap.overlapping) {
      chromeIssues.push(arrowOverlap.detail);
    }

    const mobileHandle = dialog.locator('button[class*="archival-lightbox-mobile-handle"]').first();
    const handleBox = await mobileHandle.boundingBox();
    if (!handleBox || handleBox.height < 47.5) {
      chromeIssues.push(`Mobile bottom-sheet header bar height ${handleBox?.height ?? 0}px < 48px`);
    } else {
      await tapPointRaw(page, handleBox.x + handleBox.width * 0.5, handleBox.y + 8);
      const afterTopTap = await mobileHandle.getAttribute('aria-expanded');
      if (afterTopTap !== 'true') {
        chromeIssues.push(
          'Tapping grab handle pill at top-center of bottom-sheet header did not open Details'
        );
      } else {
        const openHandleBox = await mobileHandle.boundingBox();
        if (openHandleBox) {
          await tapPointRaw(page, openHandleBox.x + 36, openHandleBox.y + openHandleBox.height * 0.5);
          const afterLeftTap = await mobileHandle.getAttribute('aria-expanded');
          if (afterLeftTap !== 'false') {
            chromeIssues.push('Tapping left side of bottom-sheet header did not close Details');
          }
        }
      }
    }

    expect(chromeIssues, `Mobile Lightbox chrome defects:\n${chromeIssues.join('\n')}`).toEqual([]);

    const lightboxAudit = await auditTouchTargetsInViewport(page, {
      routeLabel: 'Mobile Lightbox (390x844 dark)',
    });
    expect(
      lightboxAudit.violations,
      `Touch target violations inside Mobile Lightbox:\n${JSON.stringify(lightboxAudit.violations, null, 2)}`
    ).toEqual([]);

    expect(collectors.consoleErrors, 'Console errors').toEqual([]);
    expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
    expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Invariant 5b: Mobile Lightbox touch swipe wrap-around, filmstrip active-sync, zero stale focus & touch region draw', async ({
  browser,
}) => {
  const context = await createMobileTouchContext(browser, MOBILE_TOUCH_PROFILES.iphone390, 'dark');
  const page = await context.newPage();
  const collectors = attachMobileRuntimeCollectors(page);

  try {
    await blockExternalMapTiles(page);
    await signInMobileContext(page, {
      email: 'alex@example.com',
      displayName: 'Alex Garcia',
      role: 'editor',
    });

    await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809?discussion=1`);
    await applyMobileTheme(page, 'dark');
    await expect(page.getByRole('button', { name: 'More actions' })).toHaveClass(/\bis-discussion-active\b/);

    const firstMediaCard = page.locator('#person-media button[class*="person-media-card"]').first();
    await firstMediaCard.scrollIntoViewIfNeeded();
    await waitForLayoutSettled(page);
    await tapVisibleCenterRaw(page, firstMediaCard, 'First gallery media card');

    const dialog = page.locator('dialog[open]').last();
    await expect(dialog).toBeVisible();

    const counterEl = dialog.locator('[class*="archival-lightbox-counter"]').first();
    const initialCounterText = ((await counterEl.textContent()) ?? '').trim();
    const match = /^(\d+)\s*\/\s*(\d+)$/.exec(initialCounterText);
    expect(match, `Expected "1 / N" counter, got "${initialCounterText}"`).not.toBeNull();
    const totalItems = Number(match![2]);
    expect(totalItems).toBeGreaterThanOrEqual(8);

    const stage = dialog.locator('[class*="archival-lightbox-stage"]').first();
    const stageBox = await stage.boundingBox();
    expect(stageBox).not.toBeNull();
    const midY = stageBox!.y + stageBox!.height * 0.5;

    // Tap thumbnail #1 so it is focused, then swipe right to wrap 1 -> N
    const firstThumb = dialog.locator('nav[class*="archival-lightbox-thumbs"] button').first();
    await tapVisibleCenterRaw(page, firstThumb, 'Thumbnail #1');

    const assertSlideAndFilmstrip = async (expectedIdx: number, stepLabel: string): Promise<void> => {
      await expect(counterEl, `${stepLabel}: counter`).toHaveText(`${expectedIdx + 1} / ${totalItems}`);
      await expect
        .poll(
          async () =>
            dialog.evaluate(() => {
              const err = document.querySelector('dialog[open] [data-image-status="error"]');
              const img = document.querySelector<HTMLImageElement>(
                'dialog[open] img[class*="archival-lightbox-image"]'
              );
              if (err || !img) {
                return false;
              }
              const r = img.getBoundingClientRect();
              return img.complete && img.naturalWidth > 0 && r.width >= 60 && r.height >= 60;
            }),
          { timeout: 4000, message: `${stepLabel}: stage image did not load cleanly` }
        )
        .toBe(true);

      await expect
        .poll(
          async () =>
            dialog.evaluate((_dlg, idx) => {
              const nav = document.querySelector<HTMLElement>(
                'dialog[open] nav[class*="archival-lightbox-thumbs"]'
              );
              if (!nav) {
                return { ok: false, detail: 'missing filmstrip nav' };
              }
              const thumbs = [
                ...nav.querySelectorAll<HTMLButtonElement>('button[class*="archival-lightbox-thumb-btn"]'),
              ];
              const activeThumb = thumbs[idx];
              if (!activeThumb) {
                return { ok: false, detail: `missing thumb ${idx}` };
              }
              const navRect = nav.getBoundingClientRect();
              const thumbRect = activeThumb.getBoundingClientRect();
              const ariaCurrentOk = activeThumb.getAttribute('aria-current') === 'true';
              const inStripViewport =
                thumbRect.left >= navRect.left - 3 && thumbRect.right <= navRect.right + 3;
              const staleThumbs = thumbs
                .map((t, i) => ({
                  index: i,
                  ariaCurrent: t.getAttribute('aria-current'),
                  isFocused: document.activeElement === t,
                  focusVisible: t.matches(':focus-visible'),
                }))
                .filter(
                  (t) => t.index !== idx && (t.ariaCurrent === 'true' || t.isFocused || t.focusVisible)
                );
              return {
                ok: ariaCurrentOk && inStripViewport && staleThumbs.length === 0,
                detail: `idx=${idx} ariaCurrent=${ariaCurrentOk} thumb=[${Math.round(thumbRect.left)},${Math.round(thumbRect.right)}] nav=[${Math.round(navRect.left)},${Math.round(navRect.right)}] scrollLeft=${Math.round(nav.scrollLeft)} stale=${JSON.stringify(staleThumbs)}`,
              };
            }, expectedIdx),
          { timeout: 1500, intervals: [80, 150, 250], message: `${stepLabel}: filmstrip active-sync failed` }
        )
        .toMatchObject({ ok: true });
    };

    // Swipe RIGHT: 1 -> N wrap-around
    await dispatchTouchGesture(page, {
      startX: stageBox!.x + stageBox!.width * 0.2,
      startY: midY,
      endX: stageBox!.x + stageBox!.width * 0.82,
      endY: midY,
      steps: 10,
    });
    await assertSlideAndFilmstrip(totalItems - 1, `Swipe wrap 1 -> ${totalItems}`);
    await captureDarkAndLightScreenshots(page, '05-mobile-lightbox-swiped-last', 'dark');

    // Swipe LEFT: N -> 1 -> 2
    await dispatchTouchGesture(page, {
      startX: stageBox!.x + stageBox!.width * 0.82,
      startY: midY,
      endX: stageBox!.x + stageBox!.width * 0.2,
      endY: midY,
      steps: 10,
    });
    await assertSlideAndFilmstrip(0, `Swipe wrap ${totalItems} -> 1`);

    await dispatchTouchGesture(page, {
      startX: stageBox!.x + stageBox!.width * 0.82,
      startY: midY,
      endX: stageBox!.x + stageBox!.width * 0.2,
      endY: midY,
      steps: 10,
    });
    await assertSlideAndFilmstrip(1, 'Swipe 1 -> 2');

    // Draw a region box via real touch drag using immediate Annotate button without scrolling background page
    const annotateBtn = dialog
      .locator('header button, footer button, [data-testid="lightbox-mobile-annotate-btn"]')
      .filter({ hasText: /Annotate|Mark area|Pin note/i })
      .first();
    await expect(annotateBtn).toBeVisible();
    const bgScrollBefore = await page.evaluate(() => window.scrollY);
    await tapVisibleCenterRaw(page, annotateBtn, 'Mobile Lightbox Annotate button');
    await expect(
      dialog.getByTestId('lightbox-mobile-annotate-btn'),
      'Tapping mobile Lightbox Annotate button did not enter drawing mode'
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 3000 });

    const overlay = dialog.getByTestId('lightbox-region-overlay');
    await expect(overlay).toBeVisible();
    const overlayBox = await overlay.boundingBox();
    expect(overlayBox).not.toBeNull();

    await dispatchTouchGesture(page, {
      startX: overlayBox!.x + overlayBox!.width * 0.24,
      startY: overlayBox!.y + overlayBox!.height * 0.24,
      endX: overlayBox!.x + overlayBox!.width * 0.68,
      endY: overlayBox!.y + overlayBox!.height * 0.62,
      steps: 12,
      stepDelayMs: 16,
    });

    const bgScrollAfter = await page.evaluate(() => window.scrollY);
    expect(bgScrollAfter, 'Touch-dragging region box scrolled background page!').toBe(bgScrollBefore);

    await expect(dialog.getByTestId('lightbox-region-draft-box')).toBeVisible({ timeout: 2000 });
    const photoTextarea = dialog.getByPlaceholder(/Who or what is shown/i);
    await expect(photoTextarea).toBeVisible({ timeout: 2000 });
    await captureDarkAndLightScreenshots(page, '05b-mobile-lightbox-region-composer', 'dark');

    await photoTextarea.fill('Touch-drawn photo annotation from mobile rig');
    const savePhotoBtn = dialog.getByRole('button', { name: 'Save Photo Note' });
    await savePhotoBtn.scrollIntoViewIfNeeded();
    await tapVisibleCenterRaw(page, savePhotoBtn, 'Save Photo Note button');
    await expect(dialog.getByRole('button', { name: 'Photo annotation 1' })).toBeVisible({ timeout: 3000 });

    expect(collectors.consoleErrors, 'Console errors').toEqual([]);
    expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
    expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Invariant 3 & 6: Multi-route mobile touch sweep (overflow, sticky chrome, hit targets >= 44px, zero occlusion)', async ({
  browser,
}) => {
  const context = await createMobileTouchContext(browser, MOBILE_TOUCH_PROFILES.iphone390, 'dark');
  const page = await context.newPage();
  const collectors = attachMobileRuntimeCollectors(page);

  const routes: ReadonlyArray<{
    readonly label: string;
    readonly path: string;
    readonly screenshotBase?: string;
  }> = [
    { label: 'People Directory (/)', path: '/', screenshotBase: '06-mobile-people' },
    { label: 'Person Reading Mode', path: '/person/abraham-lincoln-1809' },
    {
      label: 'Person Discussion Mode',
      path: '/person/abraham-lincoln-1809?discussion=1',
      screenshotBase: '07-mobile-person-discussion',
    },
    { label: 'Research Queue (/research)', path: '/research', screenshotBase: '08-mobile-research' },
    { label: 'Family Tree (/tree)', path: '/tree' },
    { label: 'Historical Map (/map)', path: '/map' },
    { label: 'Evidence Registry (/evidence)', path: '/evidence' },
    { label: 'Places Directory (/places)', path: '/places' },
    { label: 'Timeline (/time)', path: '/time' },
  ];

  const allRouteViolations: Array<{ readonly route: string; readonly violations: unknown[] }> = [];

  try {
    await blockExternalMapTiles(page);
    await signInMobileContext(page, {
      email: 'steward@example.org',
      displayName: 'Steward Admin',
      role: 'admin',
    });

    // Seed a real open research request so /research exercises live cards & action buttons on mobile
    const seedRes = await context.request.post(
      `${wiki.baseUrl}/api/discussions/person/p_abraham_lincoln_1809/threads`,
      {
        headers: { origin: wiki.baseUrl },
        data: {
          anchor: { kind: 'whole_entity', revision_id: 1 },
          thread_kind: 'research_request',
          body_md: 'Verify 1850 Sangamon County census page number on mobile.',
          notify_on_complete: false,
        },
      }
    );
    expect(seedRes.status(), 'Failed to seed research request for mobile sweep').toBe(201);

    for (const route of routes) {
      await page.goto(`${wiki.baseUrl}${route.path}`, { waitUntil: 'networkidle' });
      await applyMobileTheme(page, 'dark');
      await expect(page.locator('main')).toBeVisible();
      await expect(page.getByText('Loading archive…')).toHaveCount(0);
      await waitForLayoutSettled(page);

      if (route.screenshotBase) {
        await captureDarkAndLightScreenshots(page, route.screenshotBase, 'dark');
      }

      const topAudit = await auditTouchTargetsInViewport(page, {
        routeLabel: route.label,
        checkHeaderOverlapAtTop: true,
      });
      if (topAudit.violations.length > 0) {
        allRouteViolations.push({ route: `${route.label} (top)`, violations: [...topAudit.violations] });
      }

      await assertCleanMobileScrollAndNoOverflow(page, route.label);

      // Scroll to mid-page on long routes to audit below-the-fold controls as well
      const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      if (scrollHeight > 1400) {
        await page.evaluate(() => window.scrollTo(0, 900));
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await waitForLayoutSettled(page);
        const midAudit = await auditTouchTargetsInViewport(page, {
          routeLabel: `${route.label} (scrolled)`,
        });
        if (midAudit.violations.length > 0) {
          allRouteViolations.push({
            route: `${route.label} (scrolled)`,
            violations: [...midAudit.violations],
          });
        }
      }
    }

    // Open TopBar Account Menu via touch tap and audit its touch targets & occlusion
    await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
    await applyMobileTheme(page, 'dark');
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByText('Loading archive…')).toHaveCount(0);
    await expect(page.locator('#person-biography')).toBeVisible();
    const accountTrigger = page.getByRole('button', { name: /Account menu for Steward Admin/i });
    await expect(accountTrigger).toBeVisible();
    await tapVisibleCenterRaw(page, accountTrigger, 'TopBar Account Menu trigger');
    await expect(page.getByRole('dialog', { name: 'Account options' })).toBeVisible();
    await waitForLayoutSettled(page);
    await captureDarkAndLightScreenshots(page, '09-mobile-account-menu', 'dark');

    const accountMenuAudit = await auditTouchTargetsInViewport(page, {
      routeLabel: 'TopBar Account Menu (390x844 dark)',
    });
    if (accountMenuAudit.violations.length > 0) {
      allRouteViolations.push({
        route: 'TopBar Account Menu',
        violations: [...accountMenuAudit.violations],
      });
    }

    expect(
      allRouteViolations,
      `Multi-route mobile touch violations surfaced:\n${JSON.stringify(allRouteViolations, null, 2)}`
    ).toEqual([]);
    expect(collectors.consoleErrors, 'Console errors').toEqual([]);
    expect(collectors.pageErrors, 'Uncaught page errors').toEqual([]);
    expect(collectors.failedResponses, 'Failed 404 responses').toEqual([]);
  } finally {
    await context.close();
  }
});

test('Invariant 7: iPad portrait (820x1180) and iPhone (390x844) fixed topbar, safe-area status-bar shield, and scroll-reveal pinning', async ({
  browser,
}) => {
  const cases = [
    { profileKey: 'iphone390' as const, safeAreaTop: 47, theme: 'dark' as const },
    { profileKey: 'ipad820' as const, safeAreaTop: 24, theme: 'light' as const },
  ];

  for (const entry of cases) {
    const profile = MOBILE_TOUCH_PROFILES[entry.profileKey];
    const context = await createMobileTouchContext(browser, profile, entry.theme);
    const page = await context.newPage();
    const collectors = attachMobileRuntimeCollectors(page);
    const label = `[${profile.name} safeTop=${entry.safeAreaTop}px ${entry.theme}]`;

    try {
      await blockExternalMapTiles(page);
      await signInMobileContext(page, {
        email: 'alex@example.com',
        displayName: 'Alex Garcia',
        role: 'viewer',
      });
      await page.goto(`${wiki.baseUrl}/person/abraham-lincoln-1809`);
      await applyMobileTheme(page, entry.theme);
      await expect(page.locator('#person-biography')).toBeVisible();
      await page.evaluate((insetPx) => {
        document.documentElement.style.setProperty('--safe-area-top', `${insetPx}px`);
      }, entry.safeAreaTop);
      await expect
        .poll(() =>
          page.evaluate(() => {
            const shield = document.querySelector<HTMLElement>('[data-testid="topbar-safe-area-shield"]');
            return shield ? Math.round(shield.getBoundingClientRect().height) : -1;
          })
        )
        .toBe(entry.safeAreaTop);
      await waitForLayoutSettled(page);

      const probeStatusZone = async () =>
        page.evaluate((insetPx) => {
          const header = document.querySelector<HTMLElement>('header.topbar');
          const brand = header?.querySelector<HTMLElement>('a');
          const main = document.querySelector<HTMLElement>('main#main-content');
          const shield = document.querySelector<HTMLElement>('[data-testid="topbar-safe-area-shield"]');
          const headerStyle = header ? window.getComputedStyle(header) : null;
          const shieldStyle = shield ? window.getComputedStyle(shield) : null;
          const headerRect = header?.getBoundingClientRect() ?? null;
          const brandRect = brand?.getBoundingClientRect() ?? null;
          const mainRect = main?.getBoundingClientRect() ?? null;
          const shieldRect = shield?.getBoundingClientRect() ?? null;

          const parseAlpha = (bg: string): number => {
            const rgbaMatch = /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/.exec(bg);
            if (rgbaMatch) {
              return Number.parseFloat(rgbaMatch[1]!);
            }
            if (/^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/.test(bg)) {
              return 1;
            }
            const slashMatch = /\/\s*([0-9.]+%?)\s*\)$/.exec(bg);
            if (slashMatch) {
              const raw = slashMatch[1]!;
              return raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw);
            }
            if (bg && bg !== 'transparent' && bg !== 'none') {
              return 1;
            }
            return 0;
          };

          const probeX = Math.floor(window.innerWidth / 2);
          const probeY = Math.floor(insetPx / 2);
          // Temporarily enable pointer-events synchronously so elementsFromPoint reflects real visual paint order.
          const prevShieldPointerEvents = shield?.style.pointerEvents ?? '';
          if (shield) {
            shield.style.pointerEvents = 'auto';
          }
          let stack: Element[];
          try {
            stack = document.elementsFromPoint(probeX, probeY);
          } finally {
            if (shield) {
              shield.style.pointerEvents = prevShieldPointerEvents;
            }
          }
          const shieldIdx = shield ? stack.indexOf(shield) : -1;
          const headerIdx = header ? stack.findIndex((el) => el === header || header.contains(el)) : -1;
          const mainIdx = main ? stack.findIndex((el) => el === main || main.contains(el)) : -1;

          return {
            scrollY: Math.round(window.scrollY),
            headerPosition: headerStyle?.position ?? null,
            headerHidden: header?.getAttribute('data-hidden') ?? null,
            headerTop: headerRect ? Math.round(headerRect.top) : null,
            headerBottom: headerRect ? Math.round(headerRect.bottom) : null,
            brandTop: brandRect ? Math.round(brandRect.top) : null,
            mainTop: mainRect ? Math.round(mainRect.top) : null,
            shieldPresent: Boolean(shield),
            shieldTop: shieldRect ? Math.round(shieldRect.top) : null,
            shieldHeight: shieldRect ? Math.round(shieldRect.height) : null,
            shieldBg: shieldStyle?.backgroundColor ?? '',
            shieldAlpha: shieldStyle ? parseAlpha(shieldStyle.backgroundColor) : 0,
            shieldIdx,
            headerIdx,
            mainIdx,
          };
        }, entry.safeAreaTop);

      // At top (scrollY = 0): fixed topbar pinned to y = 0, brand below safe-area, main cleanly below topbar
      const atTop = await probeStatusZone();
      expect(atTop.headerPosition, `${label} topbar computed position`).toBe('fixed');
      expect(atTop.headerTop, `${label} topbar rect.top at scrollY=0`).toBe(0);
      expect(atTop.brandTop, `${label} brand-link clears safe-area inset`).toBeGreaterThanOrEqual(
        entry.safeAreaTop
      );
      expect(atTop.mainTop, `${label} main starts cleanly at/below topbar bottom`).toBeGreaterThanOrEqual(
        (atTop.headerBottom ?? 0) - 1
      );
      expect(atTop.shieldPresent, `${label} safe-area shield mounted`).toBe(true);
      expect(atTop.shieldTop, `${label} shield top at y=0`).toBe(0);
      expect(atTop.shieldHeight, `${label} shield height matches safe-area inset`).toBe(entry.safeAreaTop);
      expect(atTop.shieldAlpha, `${label} shield background is opaque (${atTop.shieldBg})`).toBe(1);

      // Scroll past any sticky subbar sentinel so topbar auto-hide engages cleanly on both phone and iPad.
      // Re-measure sentinel after the first scroll because lazy-loaded photos above the timeline can shift it.
      const scrollStep = async (targetY: number): Promise<void> => {
        await page.evaluate((y) => {
          window.scrollTo(0, y);
        }, targetY);
        await waitForLayoutSettled(page);
      };
      const computePastSentinelY = async (extraPx: number): Promise<number> =>
        page.evaluate((offset) => {
          const sentinel = document.querySelector<HTMLElement>(
            '[data-jump-strip-sentinel="true"], [data-sticky-subbar-sentinel="true"]'
          );
          const sentinelAbsTop = sentinel
            ? Math.ceil(sentinel.getBoundingClientRect().top + window.scrollY)
            : 200;
          const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
          return Math.min(Math.max(240, sentinelAbsTop + offset), Math.max(0, maxScroll - 60));
        }, extraPx);

      await scrollStep(await computePastSentinelY(120));
      await scrollStep(await computePastSentinelY(320));
      await scrollStep(await computePastSentinelY(520));
      await expect(
        page.locator('header.topbar'),
        `${label} topbar auto-hides on scroll down`
      ).toHaveAttribute('data-hidden', 'true');
      await expect
        .poll(async () => (await probeStatusZone()).headerBottom ?? 999, {
          timeout: 5000,
          message: `${label} hidden topbar slides off-screen`,
        })
        .toBeLessThanOrEqual(1);

      const whileHidden = await probeStatusZone();
      expect(whileHidden.shieldTop, `${label} hidden: shield stays pinned at y=0`).toBe(0);
      expect(whileHidden.shieldHeight, `${label} hidden: shield height matches inset`).toBe(
        entry.safeAreaTop
      );
      expect(whileHidden.shieldAlpha, `${label} hidden: shield remains opaque`).toBe(1);
      expect(
        whileHidden.shieldIdx,
        `${label} hidden: shield must be in elementsFromPoint hit stack`
      ).toBeGreaterThanOrEqual(0);
      if (whileHidden.mainIdx !== -1) {
        expect(
          whileHidden.shieldIdx,
          `${label} hidden: shield must hit before <main> at status-bar midpoint`
        ).toBeLessThan(whileHidden.mainIdx);
      }

      // Scroll back up in two real frames from the settled scrollY to trigger topbar reveal (data-hidden="false")
      const hiddenY = await page.evaluate(() => Math.round(window.scrollY));
      await scrollStep(Math.max(0, hiddenY - 120));
      await scrollStep(Math.max(0, hiddenY - 240));
      await expect(page.locator('header.topbar'), `${label} topbar reveals on scroll up`).toHaveAttribute(
        'data-hidden',
        'false'
      );
      await expect
        .poll(async () => (await probeStatusZone()).headerTop ?? 999, {
          timeout: 5000,
          message: `${label} revealed topbar returns to y=0 without downward detachment`,
        })
        .toBe(0);

      const afterReveal = await probeStatusZone();
      expect(afterReveal.headerTop, `${label} revealed: zero downward detachment`).toBe(0);
      const topChromeIdx =
        afterReveal.shieldIdx >= 0 && afterReveal.headerIdx >= 0
          ? Math.min(afterReveal.shieldIdx, afterReveal.headerIdx)
          : Math.max(afterReveal.shieldIdx, afterReveal.headerIdx);
      expect(
        topChromeIdx,
        `${label} revealed: shield or topbar must be in elementsFromPoint hit stack`
      ).toBeGreaterThanOrEqual(0);
      if (afterReveal.mainIdx !== -1) {
        expect(
          topChromeIdx,
          `${label} revealed: shield/topbar must hit before <main> at status-bar midpoint`
        ).toBeLessThan(afterReveal.mainIdx);
      }

      expect(collectors.consoleErrors, `${label} console errors`).toEqual([]);
      expect(collectors.pageErrors, `${label} page errors`).toEqual([]);
      expect(collectors.failedResponses, `${label} failed 404 responses`).toEqual([]);
    } finally {
      await context.close();
    }
  }
});
