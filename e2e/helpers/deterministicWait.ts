import type { Page } from '@playwright/test';

/**
 * Waits for browser layout and paint to settle across two animation frames
 * instead of sleeping for an arbitrary wall-clock duration.
 */
export async function waitForLayoutSettled(page: Page, frames = 2): Promise<void> {
  await page.evaluate(
    (frameCount) =>
      new Promise<void>((resolve) => {
        let remaining = Math.max(1, frameCount);
        const step = (): void => {
          remaining -= 1;
          if (remaining <= 0) {
            resolve();
            return;
          }
          window.requestAnimationFrame(step);
        };
        window.requestAnimationFrame(step);
      }),
    frames
  );
}

/**
 * Waits until `window.scrollY` stops changing across consecutive animation frames
 * so momentum scrolling completes deterministically without wall-clock sleeps.
 */
export async function waitForScrollSettled(page: Page, maxFrames = 60): Promise<void> {
  await page.evaluate(
    (limit) =>
      new Promise<void>((resolve) => {
        let lastY = window.scrollY;
        let stableFrames = 0;
        let totalFrames = 0;
        const tick = (): void => {
          totalFrames += 1;
          const currentY = window.scrollY;
          if (Math.abs(currentY - lastY) < 0.5) {
            stableFrames += 1;
          } else {
            stableFrames = 0;
            lastY = currentY;
          }
          if (stableFrames >= 3 || totalFrames >= limit) {
            resolve();
            return;
          }
          window.requestAnimationFrame(tick);
        };
        window.requestAnimationFrame(tick);
      }),
    maxFrames
  );
}
