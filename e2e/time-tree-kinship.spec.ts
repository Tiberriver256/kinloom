import { expect, test } from '@playwright/test';

test('time route updates town lanes when selecting anchor years, caps desktop chips behind More years, and scrubs slider', async ({
  page,
}) => {
  await page.goto('/time');
  await expect(page.getByRole('heading', { name: /Historical Snapshot \d{4}/ })).toBeVisible();

  // Desktop caps flat milestone chips to <= 7 and puts extra years in More years popover (#101)
  const flatChipCount = await page.locator('.time-anchor-btn').count();
  expect(flatChipCount).toBeLessThanOrEqual(7);
  const moreYearsBtn = page.locator('.time-more-years-btn');
  await expect(moreYearsBtn).toBeVisible();
  await moreYearsBtn.click();
  await expect(page.locator('.time-more-years-popover')).toBeVisible();
  await page.locator('.time-more-year-item', { hasText: '1637' }).click();
  await expect(page.locator('.handwritten-year-hero')).toHaveText('1637');

  // Click the 1860 anchor year button
  await page.locator('.time-anchor-btn', { hasText: '1860' }).click();
  await expect(page.locator('.handwritten-year-hero')).toHaveText('1860');
  await expect(page.locator('.time-lanes')).toContainText('Springfield');
  await expect(page.locator('.time-lanes')).toContainText('Abraham Lincoln');
  await expect(page.locator('.time-macro-ribbon')).toContainText('1860 United States Presidential Election');

  // Scrub slider to 1820
  const slider = page.getByLabel(/Select year to inspect/);
  await slider.fill('1820');
  await expect(page.locator('.handwritten-year-hero')).toHaveText('1820');
  await expect(page.locator('.time-lanes')).toContainText('Little Pigeon Creek');
});

test('tree route filters branches, switches Tree/Fan surfaces, and opens focus drawer', async ({ page }) => {
  await page.goto('/tree');
  const canvas = page.getByRole('group', { name: /family tree chart/ });
  await expect(canvas).toBeVisible();

  // Switch branch filter
  const branchSelect = page.getByLabel('Select family branch');
  await expect(branchSelect).toBeVisible();
  await branchSelect.selectOption('todd_edwards');
  await expect(page.locator('.tree-node-card', { hasText: 'Levi Todd' }).first()).toBeVisible();

  // Switch back to all and toggle Fan chart surface
  await branchSelect.selectOption('all');
  const fanBtn = page.getByRole('button', { name: 'Fan', exact: true });
  await fanBtn.click();
  await expect(fanBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main.tree-page')).toHaveAttribute('data-surface', 'fan');
  await expect(page.locator('.fan-chart-shell')).toBeVisible();

  // Return to Tree diagram and open focus drawer on Abraham Lincoln
  const treeBtn = page.getByRole('button', { name: 'Tree', exact: true });
  await treeBtn.click();
  await expect(treeBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main.tree-page')).toHaveAttribute('data-surface', 'diagram');
  const lincolnNode = page.locator('.tree-node-card[aria-label^="Abraham Lincoln 1809"]').first();
  await lincolnNode.focus();
  await page.keyboard.press('Enter');
  const popover = page.locator('.tree-popover');
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Abraham Lincoln');
  await expect(popover.getByRole('link', { name: 'Open Profile →' })).toBeVisible();
});

test('kinship finder evaluates configured featured pairs and custom selections', async ({ page }) => {
  await page.goto('/kinship');
  await expect(page.getByRole('heading', { name: 'Kinship Finder' })).toBeVisible();

  // Click configured featured kinship pair
  await page.getByRole('button', { name: 'Abraham Lincoln ↔ Mary Ann Todd' }).click();
  await expect(page.locator('main')).toContainText('Spouse of');
  await expect(page.locator('main')).toContainText('Springfield');

  // Click grandfather-grandson featured pair
  await page.getByRole('button', { name: 'Abraham Lincoln (1744) ↔ Abraham Lincoln (1809)' }).click();
  await expect(page.locator('main')).toContainText('Grandparent of');

  // Swap direction via Swap button
  await page.getByRole('button', { name: 'Swap relatives' }).click();
  await expect(page.locator('main')).toContainText('Grandchild of');
});
