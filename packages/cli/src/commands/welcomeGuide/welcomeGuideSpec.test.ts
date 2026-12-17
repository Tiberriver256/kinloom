import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WELCOME_GUIDE_VIEWPORT,
  DEMO_INVITE_ROUTE,
  DEMO_MAGIC_LINK_VERIFY_ROUTE,
  EXPECTED_WELCOME_GUIDE_PDF_PAGES,
  FOCUSED_SIGN_IN_VIEWPORT,
  resolveWelcomeGuideCopy,
  SIDE_BY_SIDE_VIEWPORT,
  selectWelcomeGuideSteps,
  WELCOME_GUIDE_STEPS,
} from './welcomeGuideSpec.js';

describe('welcomeGuideSpec', () => {
  it('defines 4 sequential sign-up steps (5 screens) with plain, minimizing-word-free copy and unique IDs', () => {
    expect(WELCOME_GUIDE_STEPS).toHaveLength(4);
    expect(EXPECTED_WELCOME_GUIDE_PDF_PAGES).toBe(2);

    const stepIds = new Set<string>();
    const screenIds = new Set<string>();
    const minimizingWordRe = /\b(?:simply|easily|just|quick|quickly|obviously|trivial|trivially)\b/i;

    WELCOME_GUIDE_STEPS.forEach((step, idx) => {
      expect(step.stepNumber).toBe(idx + 1);
      expect(step.badgeLabel.length).toBeGreaterThan(0);
      expect(stepIds.has(step.id)).toBe(false);
      stepIds.add(step.id);
      expect(minimizingWordRe.test(step.title)).toBe(false);
      expect(minimizingWordRe.test(step.summary)).toBe(false);
      expect(step.screens.length).toBeGreaterThan(0);

      for (const screen of step.screens) {
        expect(screenIds.has(screen.id)).toBe(false);
        screenIds.add(screen.id);
        expect(screen.callouts.length).toBeGreaterThan(0);
        expect(screen.viewport.width).toBeGreaterThan(0);
        expect(screen.viewport.height).toBeGreaterThan(0);
        expect(screen.viewport.deviceScaleFactor).toBeGreaterThanOrEqual(1);
        for (const callout of screen.callouts) {
          expect(minimizingWordRe.test(callout.label)).toBe(false);
          expect(minimizingWordRe.test(callout.detail)).toBe(false);
        }
      }
    });

    const allSteps = selectWelcomeGuideSteps();
    expect(allSteps).toHaveLength(4);
    expect(allSteps.reduce((acc, s) => acc + s.screens.length, 0)).toBe(5);
    expect(allSteps[0]?.screens[0]?.route).toBe(DEMO_INVITE_ROUTE);
    expect(allSteps[2]?.pageBreakBefore).toBe(true);
    expect(allSteps[3]?.screens[1]?.route).toBe(DEMO_MAGIC_LINK_VERIFY_ROUTE);

    expect(DEFAULT_WELCOME_GUIDE_VIEWPORT).toEqual({ width: 840, height: 620, deviceScaleFactor: 2 });
    expect(FOCUSED_SIGN_IN_VIEWPORT).toEqual({ width: 840, height: 410, deviceScaleFactor: 2 });
    expect(SIDE_BY_SIDE_VIEWPORT).toEqual({ width: 720, height: 560, deviceScaleFactor: 2 });
  });

  it('interpolates archive titles cleanly in step copy templates', () => {
    expect(resolveWelcomeGuideCopy('Open the email from {archiveTitle}.', 'Alder Archive')).toBe(
      'Open the email from Alder Archive.'
    );
    expect(resolveWelcomeGuideCopy('Open the email from {archiveTitle}.', '   ')).toBe(
      'Open the email from your family archive.'
    );
  });
});
