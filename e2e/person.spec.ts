import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('person profile displays vital facts, compositional pronunciation, residence spans, shared headstone, and exports GEDCOM 7', async ({
  page,
}) => {
  await page.goto('/person/abraham-lincoln-1809');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
  await expect(page.getByText('Feb 12, 1809 – Apr 15, 1865')).toBeVisible();

  // Compositional full-name pronunciation opens via inline speaker button without single-word prefix clutter
  const fullSpeaker = page.getByRole('button', { name: 'Pronunciation for Abraham Lincoln' });
  await expect(fullSpeaker).toBeVisible();
  await fullSpeaker.click();
  const fullPron = page.getByRole('region', { name: 'Pronunciation for Abraham Lincoln' });
  await expect(fullPron).toBeVisible();
  await expect(fullPron).toHaveAttribute('data-coverage', 'full');
  await expect(fullPron).toContainText('AY-bruh-ham LING-kun');
  await expect(fullPron).not.toContainText('Surname:');
  await page.keyboard.press('Escape');

  await page.locator('.person-family-disclosure-toggle').click();
  await expect(page.getByLabel('Immediate family connections')).toBeVisible();
  await expect(page.getByLabel('Documented residence spans')).toBeVisible();
  await expect(page.getByLabel('Documented residence spans')).toContainText('Springfield');

  // Shared multi-person headstone via MediaItem.person_ids appears on Abraham Lincoln's page
  const mediaSection = page.locator('section[aria-label="Photos and documents"]');
  await expect(mediaSection).toContainText(/Oak Ridge Cemetery monument/);

  // Open lightbox from media card and close via Escape
  await mediaSection.locator('button.person-media-card').first().click();
  await expect(page.getByLabel('Photo and document lightbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Photo and document lightbox')).toHaveCount(0);

  // Person profile omits technical GEDCOM export clutter (archive export lives in directory footer)
  await expect(page.getByRole('button', { name: 'Export GEDCOM' })).toHaveCount(0);

  // Verify GEDCOM 7 export from People Directory utility footer
  await page.goto('/');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Export GEDCOM/i }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.ged$/);
  const dlPath = await download.path();
  expect(dlPath).not.toBeNull();
  if (dlPath) {
    const content = await fs.readFile(dlPath, 'utf8');
    expect(content).toContain('2 VERS 7.0');
    expect(content).toContain('1 SOUR LINCOLN_TODD_DEMO');
    expect(content).toContain('Abraham /Lincoln/');
  }

  // Navigate to spouse Mary Ann Todd and confirm compositional 3-part pronunciation + shared headstone
  await page.goto('/person/mary-ann-todd');
  await expect(page.getByRole('heading', { name: 'Mary Ann Todd', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pronunciation for Mary Ann Todd' }).click();
  const maryPron = page.getByRole('region', { name: 'Pronunciation for Mary Ann Todd' });
  await expect(maryPron).toHaveAttribute('data-coverage', 'full');
  await expect(maryPron).toContainText('MAIR-ee AN TAHD');
  await page.keyboard.press('Escape');
  await expect(page.locator('section[aria-label="Photos and documents"]')).toContainText(
    /Oak Ridge Cemetery monument/
  );

  // Navigate to Thomas Lincoln (surname-only lexicon match) and confirm canonical "Surname:" scope label
  await page.goto('/person/thomas-lincoln');
  await expect(page.getByRole('heading', { name: 'Thomas Lincoln', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Pronunciation for Thomas Lincoln' }).click();
  const thomasPron = page.getByRole('region', { name: 'Pronunciation for Thomas Lincoln' });
  await expect(thomasPron).toHaveAttribute('data-coverage', 'surname');
  await expect(thomasPron).toContainText('Surname: LING-kun');
  await page.keyboard.press('Escape');
});

test('index page exports filtered GEDCOM 7 with configured source name', async ({ page }) => {
  await page.goto('/');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Export GEDCOM \(\d+\)/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^lincoln-todd-family-.*\.ged$/);
  const dlPath = await download.path();
  if (dlPath) {
    const content = await fs.readFile(dlPath, 'utf8');
    expect(content).toContain('1 SOUR LINCOLN_TODD_DEMO');
    expect(content).toContain('2 NAME Lincoln & Todd Historical Archive');
    expect(content).not.toContain('Jordan Mercer');
  }
});

test('compact person header places Biography above the fold on mobile and desktop with collapsible Family & Residences disclosure', async ({
  page,
}) => {
  // 1. Mobile 390x844: Biography starts above fold (<= 410px), Explore compass trigger, inline speaker popover, collapsed disclosure
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/person/abraham-lincoln-1809');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  const toggle = page.locator('.person-family-disclosure-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toContainText('Family & Residences');
  await expect(toggle).toContainText('7 relatives · 3 places');

  const speakerBtn = page.getByRole('button', { name: /Pronunciation for Abraham Lincoln/i });
  await expect(speakerBtn).toBeVisible();
  const exploreBtn = page.getByRole('button', { name: /Explore Abraham Lincoln/i });
  await expect(exploreBtn).toBeVisible();

  const mobileMetrics = await page.evaluate(() => {
    const header = document.querySelector('.person-header');
    const bio = document.querySelector('section[aria-label="Biography"]');
    const speaker = document.querySelector('.person-speaker-inline-btn');
    const toggleBtn = document.querySelector('.person-family-disclosure-toggle');
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 999,
      bioTop: bio ? Math.round(bio.getBoundingClientRect().top) : 999,
      speakerWidth: speaker ? Math.round(speaker.getBoundingClientRect().width) : 0,
      speakerHeight: speaker ? Math.round(speaker.getBoundingClientRect().height) : 0,
      toggleHeight: toggleBtn ? Math.round(toggleBtn.getBoundingClientRect().height) : 0,
    };
  });
  expect(mobileMetrics.overflow).toBeLessThanOrEqual(0);
  expect(mobileMetrics.headerHeight).toBeLessThanOrEqual(240);
  expect(mobileMetrics.bioTop).toBeLessThanOrEqual(410);
  expect(mobileMetrics.speakerWidth).toBeGreaterThanOrEqual(44);
  expect(mobileMetrics.speakerHeight).toBeGreaterThanOrEqual(44);
  expect(mobileMetrics.toggleHeight).toBeGreaterThanOrEqual(44);

  // Tapping inline speaker opens in-flow pronunciation popover and Escape dismisses it cleanly
  await speakerBtn.click();
  await expect(speakerBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('region', { name: 'Pronunciation for Abraham Lincoln' })).toContainText(
    'AY-bruh-ham LING-kun'
  );
  await page.keyboard.press('Escape');
  await expect(speakerBtn).toHaveAttribute('aria-expanded', 'false');

  // Expanding disclosure reveals landmarks and >= 44px family & residence links
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('Immediate family connections')).toBeVisible();
  await expect(page.getByLabel('Documented residence spans')).toBeVisible();

  const minChipHeight = await page.evaluate(() => {
    const chips = [...document.querySelectorAll('.person-family-chip')].map((el) =>
      Math.round(el.getBoundingClientRect().height)
    );
    return chips.length > 0 ? Math.min(...chips) : 0;
  });
  expect(minChipHeight).toBeGreaterThanOrEqual(44);

  // Collapsing back and emulating print forces disclosure panel visible without toggle chrome
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.emulateMedia({ media: 'print' });
  const printState = await page.evaluate(() => {
    const toggleBtn = document.querySelector('.person-family-disclosure-toggle');
    const panel = document.querySelector('.person-family-disclosure-panel');
    return {
      toggleDisplay: toggleBtn ? window.getComputedStyle(toggleBtn).display : 'missing',
      panelDisplay: panel ? window.getComputedStyle(panel).display : 'missing',
    };
  });
  expect(printState.toggleDisplay).toBe('none');
  expect(printState.panelDisplay).not.toBe('none');
  await page.emulateMedia({ media: 'screen' });

  // 2. Desktop 1280x800: collapsed by default, Biography starts at y <= 280px, no duplicate Share button in header actions
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/person/abraham-lincoln-1809');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.person-header-actions [data-testid="share-page-btn"]')).toBeHidden();
  await expect(page.locator('[data-testid="topbar-share-desktop-btn"]')).toBeVisible();

  const desktopCollapsedBioTop = await page.evaluate(() => {
    const bio = document.querySelector('section[aria-label="Biography"]');
    return bio ? Math.round(bio.getBoundingClientRect().top) : 999;
  });
  expect(desktopCollapsedBioTop).toBeLessThanOrEqual(280);

  // Expanding disclosure on desktop reveals two-column family & residence strips
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('Immediate family connections')).toBeVisible();
  await expect(page.getByLabel('Documented residence spans')).toBeVisible();

  const desktopExpandedMetrics = await page.evaluate(() => {
    const fam = document.querySelector('[aria-label="Immediate family connections"]');
    const res = document.querySelector('[aria-label="Documented residence spans"]');
    return {
      famLeft: fam ? Math.round(fam.getBoundingClientRect().left) : 0,
      resLeft: res ? Math.round(res.getBoundingClientRect().left) : 0,
    };
  });
  expect(desktopExpandedMetrics.resLeft).toBeGreaterThan(desktopExpandedMetrics.famLeft);

  // 3. Desktop 1024x768: collapsed by default, Biography starts at or above 45% viewport height (345px)
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/person/abraham-lincoln-1809');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const laptopBioTop = await page.evaluate(() => {
    const bio = document.querySelector('section[aria-label="Biography"]');
    return bio ? Math.round(bio.getBoundingClientRect().top) : 999;
  });
  expect(laptopBioTop).toBeLessThanOrEqual(345);
});

test('person profile Wall Print link opens ArchivalWallPrintModal pre-focused on person and downloads SVG with embedded WOFF2 fonts', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/person/abraham-lincoln-1809');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  const wallPrintBtn = page.locator('.person-header-actions').getByRole('button', { name: 'Wall Print' });
  await expect(wallPrintBtn).toBeVisible();
  await wallPrintBtn.click();

  const dialog = page.locator('dialog[aria-modal="true"]');
  await expect(dialog).toBeVisible();

  // Focal person select is pre-selected to Abraham Lincoln
  const focalSelect = dialog.locator('select').nth(1);
  const selectedText = await focalSelect.evaluate((el) => {
    const sel = el as HTMLSelectElement;
    return sel.options[sel.selectedIndex]?.textContent ?? '';
  });
  expect(selectedText).toContain('Abraham Lincoln');

  // Live preview SVG stays lightweight without @font-face
  const previewHtml = await dialog.locator('[data-testid="wall-print-svg-preview"]').innerHTML();
  expect(previewHtml).toContain('<svg');
  expect(previewHtml).not.toContain('@font-face');

  // Downloaded SVG embeds Newsreader and IBM Plex Mono WOFF2 @font-face rules
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'Download SVG' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.svg$/);
  const dlPath = await download.path();
  expect(dlPath).not.toBeNull();
  if (dlPath) {
    const svgContent = await fs.readFile(dlPath, 'utf8');
    expect(svgContent).toContain('<defs><style>@font-face{');
    expect(svgContent).toContain("font-family:'Newsreader'");
    expect(svgContent).toContain("font-family:'IBM Plex Mono'");
    expect(svgContent).toContain('data:font/woff2;base64,');
  }
});

test('natural-aspect document thumbnails and inline cropped document strips open lightbox on the referenced callout', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/person/abraham-lincoln-1809');
  await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();

  // Natural-aspect document framing on scan cards vs photo framing on portrait cards
  const mediaSection = page.locator('section[aria-label="Photos and documents"]');
  await expect(mediaSection.locator('[data-media-framing="natural-document"]').first()).toBeVisible();
  await expect(mediaSection.locator('[data-media-framing="photo"]').first()).toBeVisible();

  const scanAspectCheck = await mediaSection.evaluate((sec) => {
    const scanImg = sec.querySelector<HTMLImageElement>('[data-media-framing="natural-document"] img');
    if (!scanImg) return null;
    const style = window.getComputedStyle(scanImg);
    return {
      objectFit: style.objectFit,
      aspectRatio: style.aspectRatio,
    };
  });
  expect(scanAspectCheck).toEqual({
    objectFit: 'contain',
    aspectRatio: 'auto',
  });

  // Expand Lincoln biography and verify both inline cropped document strips render between paragraphs
  const readFullBio = page.getByRole('button', { name: 'Read full biography' });
  if (await readFullBio.isVisible()) {
    await readFullBio.click();
  }

  const strips = page.locator('#person-biography [data-testid="inline-media-strip"]');
  await expect(strips).toHaveCount(2);
  await expect(strips.nth(0)).toHaveAttribute('data-media-id', 'med_scan_nara_patent_6469_petition');
  await expect(strips.nth(0)).toContainText('Read the handwriting');
  await expect(strips.nth(1)).toHaveAttribute('data-media-id', 'med_scan_census_1850');
  await expect(strips.nth(1)).toContainText('Lines 32–35 of the 1850 Springfield federal census');

  // Clicking the 1850 census strip opens ArchivalLightbox pre-zoomed to the Lincoln household callout
  await strips.nth(1).locator('button').click();
  const lightbox = page.getByLabel('Photo and document lightbox');
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator('[data-testid="lightbox-callout-highlight"]')).toBeVisible();
  await expect(
    lightbox.getByRole('button', { name: 'Zoom to Lincoln household', exact: true })
  ).toHaveAttribute('aria-pressed', 'true');

  // First Escape resets callout zoom to 100%, second Escape closes the lightbox
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeVisible();
  await expect(lightbox.locator('[data-testid="lightbox-callout-highlight"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(lightbox).toHaveCount(0);
});
