import { getSessionCookieName, signSessionToken } from '@kinloom/server';
import { expect, test } from '@playwright/test';
import { type LiveWikiTestHarness, startLiveWikiTestServer } from './helpers/wikiTestServer.js';

const SESSION_SECRET = 'kinloom-e2e-test-session-secret-0123456789abcdef';

test.describe('Issue #54 Onboarding checklist, Guide menu, and 360px mobile overflow verification', () => {
  let wiki: LiveWikiTestHarness;

  test.beforeEach(async () => {
    wiki = await startLiveWikiTestServer();
  });

  test.afterEach(async () => {
    await wiki.close();
  });

  test('viewer checklist on / has zero overflow at 360px and 1280px, persists dismissal, and reopens via Guide menu', async ({
    page,
  }) => {
    // 1. Mobile 360x800 check on live invite_viewer /
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${wiki.baseUrl}/api/auth/invite/${wiki.inviteToken}`, {
      waitUntil: 'networkidle',
    });
    const card = page.getByTestId('onboarding-checklist-card');
    const guideTrigger = page.getByTestId('frontispiece-guide-trigger');
    const liveRegion = page.getByTestId('onboarding-live-region');
    await expect(guideTrigger).toHaveCount(0);
    await expect(card).toHaveCount(0);

    const mobileOverflowCollapsed = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(mobileOverflowCollapsed).toBeLessThanOrEqual(1);

    // Open checklist drawer from mobile Archive menu -> Guide and help
    await page.getByRole('button', { name: 'Archive menu' }).click();
    const mobileGuideGroup = page.getByRole('group', { name: 'Guide and help' });
    await expect(mobileGuideGroup.getByRole('button', { name: 'Archive Guide' })).toBeVisible();
    await expect(mobileGuideGroup.getByRole('button', { name: 'Getting Started Checklist' })).toBeVisible();
    await expect(mobileGuideGroup.getByRole('button', { name: 'Keyboard Shortcuts' })).toBeVisible();
    await mobileGuideGroup.getByRole('button', { name: 'Getting Started Checklist' }).click();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Getting Started Checklist · Reader');
    await expect(card).toContainText('Listen to a narrated story');
    await expect(liveRegion).toHaveText('Getting Started checklist opened.');

    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(mobileOverflow).toBeLessThanOrEqual(1);

    // Close the modal drawer before opening the mobile Archive menu behind the backdrop
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[data-testid="onboarding-checklist-card"]')).toHaveCount(0);
    await expect(guideTrigger).toHaveCount(0);

    // Mobile Archive Menu opens real interactive TutorialModal
    await page.getByRole('button', { name: 'Archive menu' }).click();
    await page
      .getByRole('group', { name: 'Guide and help' })
      .getByRole('button', { name: 'Archive Guide' })
      .click();

    const tutorialModal = page.getByTestId('tutorial-modal');
    await expect(tutorialModal).toBeVisible();
    await expect(tutorialModal).toContainText('Kinloom Archive Guide');
    await expect(tutorialModal).not.toContainText('Person Dossiers');

    // Verify full-width subtitle (never squeezed beside buttons) and visible action footer at 360x800
    const mobileMetrics = await tutorialModal.evaluate((dialog) => {
      const shell = dialog.querySelector('[class*="tutorial-shell"]');
      const desc = dialog.querySelector('[class*="tutorial-desc"]');
      const footer = dialog.querySelector('footer');
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        shellWidth: shell ? shell.getBoundingClientRect().width : 0,
        descWidth: desc ? desc.getBoundingClientRect().width : 0,
        footerBottom: footer ? footer.getBoundingClientRect().bottom : 0,
        viewportHeight: window.innerHeight,
      };
    });
    expect(mobileMetrics.overflow).toBeLessThanOrEqual(1);
    expect(mobileMetrics.descWidth).toBeGreaterThanOrEqual(mobileMetrics.shellWidth - 40);
    expect(mobileMetrics.footerBottom).toBeLessThanOrEqual(mobileMetrics.viewportHeight);

    // Interactive chapter picker + Try it now route navigation at 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await tutorialModal.getByRole('button', { name: /All chapters/i }).click();
    await tutorialModal.getByRole('button', { name: /Exploring the Family Tree/ }).click();
    await expect(tutorialModal).toContainText('Switch between Tree and Fan layouts');
    await tutorialModal.getByRole('button', { name: /Try it now:/ }).click();
    await expect(tutorialModal).toHaveCount(0);
    await expect(page).toHaveURL(/\/tree$/);

    // Return to / for desktop checks
    await page.goto(`${wiki.baseUrl}/`, { waitUntil: 'networkidle' });

    // 2. Desktop 1280x800 check: mark step, dismiss, reload, reopen via Guide menu, open shortcuts, reset
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'Guide', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
    await expect(card).toBeVisible();
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(desktopOverflow).toBeLessThanOrEqual(1);

    // Opening Interactive Tutorials already auto-completed the guide step (1 of 5).
    await page.getByRole('button', { name: 'Mark "Explore the family tree" as completed' }).click();
    await expect(card).toContainText('2 of 5 steps completed');
    await expect(card).toContainText('Have family photos or corrections to share?');
    const signInToEditBtn = card.getByRole('button', { name: 'Sign in to edit' });
    await expect(signInToEditBtn).toBeVisible();
    await signInToEditBtn.click();
    const signInDialog = page.getByRole('dialog', { name: 'Sign in to family archive' });
    await expect(signInDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(signInDialog).toHaveCount(0);

    await page.getByRole('button', { name: 'Mark "Open a Person Profile" as completed' }).click();
    await expect(card).toContainText('3 of 5 steps completed');

    await page.getByRole('button', { name: 'Dismiss checklist' }).click();
    await expect(card).toHaveCount(0);
    await expect(guideTrigger).toHaveCount(0);
    await expect(liveRegion).toHaveText('Getting Started checklist dismissed.');

    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('onboarding-checklist-card')).toHaveCount(0);
    await expect(guideTrigger).toHaveCount(0);

    const guideBtn = page.getByRole('button', { name: 'Guide', exact: true });
    await guideBtn.click();
    await page.getByRole('menuitem', { name: 'Keyboard Shortcuts' }).click();
    await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts' })).toHaveCount(0);

    await guideBtn.click();
    await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
    await expect(page.getByTestId('onboarding-checklist-card')).toBeVisible();

    // Guide button remains visible while checklist is open, and Collapse closes drawer with no frontispiece pill
    await expect(guideBtn).toBeVisible();
    await page.getByRole('button', { name: 'Collapse' }).click();
    await expect(page.getByTestId('onboarding-checklist-card')).toHaveCount(0);
    await expect(guideTrigger).toHaveCount(0);
    await expect(liveRegion).toHaveText('Getting Started checklist collapsed.');
    await expect(guideBtn).toBeVisible();
    await guideBtn.click();
    await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
    await expect(page.getByTestId('onboarding-checklist-card')).toContainText('Explore this family archive');

    // Collapse drawer before opening Guide menu again to reset progress
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[data-testid="onboarding-checklist-card"]')).toHaveCount(0);
    await expect(guideTrigger).toHaveCount(0);

    await guideBtn.click();
    await page.getByRole('menuitem', { name: 'Reset Tutorial & Onboarding Progress' }).click();
    await expect(page.getByTestId('onboarding-checklist-card')).toContainText('0 of 5 steps completed');
  });

  test('signed-in admin /admin renders Admin Setup Checklist with zero overflow at 360px and persists via API', async ({
    page,
  }) => {
    const cookieName = getSessionCookieName(false);
    const token = await signSessionToken({
      secret: SESSION_SECRET,
      clock: wiki.ports.clock,
      ttlSeconds: 3600,
      payload: {
        kind: 'user',
        email: wiki.adminEmail,
        display_name: 'Archive Admin',
        role: 'admin',
      },
    });
    await page.context().addCookies([
      {
        name: cookieName,
        value: token,
        url: wiki.baseUrl,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${wiki.baseUrl}/admin`, { waitUntil: 'networkidle' });
    const card = page.getByTestId('onboarding-checklist-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Getting Started Checklist');
    await expect(card).toContainText('Admin');
    const adminCollapsedHeight = await card.evaluate((el) => Math.round(el.getBoundingClientRect().height));
    expect(adminCollapsedHeight).toBeLessThanOrEqual(48);
    const mobileCollapsedOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(mobileCollapsedOverflow, '/admin collapsed overflow @ 360px').toBeLessThanOrEqual(1);

    const navTopBeforeOpen = await page
      .locator('[role="tablist"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const accessPanelTopBeforeOpen = await page
      .locator('#admin-panel-access')
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));

    await card.getByRole('button', { name: 'Open Getting Started Checklist' }).click();
    await expect(card).toContainText('Verify your Kinloom archive');
    await expect(card).toHaveRole('dialog');
    await expect(page.locator('dialog[data-testid="onboarding-checklist-card"]')).toBeVisible();

    const navTopAfterOpen = await page
      .locator('[role="tablist"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const accessPanelTopAfterOpen = await page
      .locator('#admin-panel-access')
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    expect(navTopAfterOpen, 'AdminNavTabs vertical shift on /admin').toBe(navTopBeforeOpen);
    expect(accessPanelTopAfterOpen, '#admin-panel-access vertical shift on /admin').toBe(
      accessPanelTopBeforeOpen
    );

    const mobileExpandedOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(mobileExpandedOverflow, '/admin expanded overflow @ 360px').toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${wiki.baseUrl}/admin`, { waitUntil: 'networkidle' });
    await expect(card).toBeVisible();
    await expect(card).toContainText('Verify your Kinloom archive');
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(desktopOverflow, '/admin overflow @ 1280px').toBeLessThanOrEqual(1);

    // Complete a step and verify persistence across reload via GET/PUT /api/auth/me/onboarding
    const settingsBtn = page.getByRole('button', {
      name: 'Mark "Review plugin settings and backup tokens" as completed',
    });
    if ((await settingsBtn.count()) > 0 && (await settingsBtn.isEnabled())) {
      const persistStepPromise = page.waitForResponse(
        (res) => res.url().includes('/api/auth/me/onboarding') && res.request().method() === 'PUT' && res.ok()
      );
      await settingsBtn.click();
      await persistStepPromise;
    }
    await expect(
      page.getByRole('button', { name: 'Review plugin settings and backup tokens completed' })
    ).toBeDisabled();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(card).toContainText('Verify your Kinloom archive');
    await expect(
      page.getByRole('button', { name: 'Review plugin settings and backup tokens completed' })
    ).toBeDisabled();

    // Dismiss admin checklist and verify persistent live region announcement and no legacy copy
    await card.getByRole('button', { name: 'Dismiss checklist' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('onboarding-live-region')).toHaveText(
      'Getting Started checklist dismissed.'
    );
    await expect(page.locator('main')).not.toContainText('npx kinloom slice-gedcom');

    // Navigate to a non-Access tab (/admin?tab=updates) and reopen checklist via Guide menu
    await page.goto(`${wiki.baseUrl}/admin?tab=updates`, { waitUntil: 'networkidle' });
    await expect(card).toHaveCount(0);
    const adminGuideBtn = page.getByRole('button', { name: 'Guide', exact: true });
    await adminGuideBtn.click();
    await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Verify your Kinloom archive');
    const focusInsideDrawer = await card.evaluate((el) => el.contains(document.activeElement));
    expect(focusInsideDrawer).toBe(true);
  });

  test('opening checklist drawer on / causes 0px vertical shift to IndexFilterBar and Samuel Lincoln across desktop, tablet, and mobile viewports', async ({
    page,
  }) => {
    for (const vp of [
      { name: '1280x800', width: 1280, height: 800, isMobile: false },
      { name: '1024x768', width: 1024, height: 768, isMobile: false },
      { name: '390x844', width: 390, height: 844, isMobile: true },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto('/', { waitUntil: 'networkidle' });
      const expandAllBtn = page.locator('.index-directory-toggle-all');
      await expect(expandAllBtn).toBeVisible();
      await expandAllBtn.click();
      await page.waitForSelector('.person-card', { state: 'visible' });
      // Wait for the 220ms ::details-content block-size transition on open generation cards to settle
      // before taking the pre-drawer vertical baseline.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const groups = [
              ...document.querySelectorAll<HTMLDetailsElement>('details[data-directory-group][open]'),
            ];
            return (
              groups.length > 0 &&
              groups.every((group) => {
                const summary = group.querySelector<HTMLElement>('summary');
                const body = group.querySelector<HTMLElement>('.index-group-body');
                if (!summary || !body) {
                  return true;
                }
                return group.clientHeight >= summary.offsetHeight + body.offsetHeight - 1;
              })
            );
          })
        )
        .toBe(true);
      const frontispieceTrigger = page.getByTestId('frontispiece-guide-trigger');
      await expect(frontispieceTrigger).toHaveCount(0);
      await expect(page.getByTestId('onboarding-checklist-card')).toHaveCount(0);

      const measurePositions = () =>
        page.evaluate(() => {
          const filterBar = document.querySelector('[aria-label="Directory filters"], .index-filter-bar');
          const samuel = [...document.querySelectorAll('.person-card')].find((el) =>
            el.textContent?.includes('Samuel Lincoln')
          );
          return {
            filterBarTop: filterBar ? Math.round(filterBar.getBoundingClientRect().top) : null,
            samuelTop: samuel ? Math.round(samuel.getBoundingClientRect().top) : null,
          };
        });

      const before = await measurePositions();
      expect(before.samuelTop, `Samuel Lincoln found at ${vp.name}`).not.toBeNull();

      if (vp.isMobile) {
        await page.getByRole('button', { name: 'Archive menu' }).click();
        await page
          .getByRole('group', { name: 'Guide and help' })
          .getByRole('button', { name: 'Getting Started Checklist' })
          .click();
      } else {
        await page.getByRole('button', { name: 'Guide', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
      }

      const drawer = page.locator('dialog[data-testid="onboarding-checklist-card"]');
      await expect(drawer).toBeVisible();
      await expect(drawer).toHaveRole('dialog');

      const after = await measurePositions();
      expect(after.filterBarTop, `IndexFilterBar shift at ${vp.name}`).toBe(before.filterBarTop);
      expect(after.samuelTop, `Samuel Lincoln shift at ${vp.name}`).toBe(before.samuelTop);

      // Verify closing the drawer cleanly: full-width mobile drawer uses Collapse; right-aligned desktop/tablet closes on backdrop click
      if (vp.isMobile) {
        await drawer.getByRole('button', { name: 'Collapse' }).click();
      } else {
        await page.mouse.click(8, Math.round(vp.height / 2));
      }
      await expect(drawer).toHaveCount(0);
      await expect(frontispieceTrigger).toHaveCount(0);

      // Reopen via Guide / Archive menu and verify Escape closes cleanly
      if (vp.isMobile) {
        await page.getByRole('button', { name: 'Archive menu' }).click();
        await page
          .getByRole('group', { name: 'Guide and help' })
          .getByRole('button', { name: 'Getting Started Checklist' })
          .click();
      } else {
        await page.getByRole('button', { name: 'Guide', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Getting Started Checklist' }).click();
      }
      await expect(drawer).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toHaveCount(0);
    }
  });
});
