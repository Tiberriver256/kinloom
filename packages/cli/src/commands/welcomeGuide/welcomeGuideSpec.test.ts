import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WELCOME_GUIDE_VIEWPORT,
  DEMO_INVITE_ROUTE,
  resolveWelcomeGuideRoute,
  selectWelcomeGuideSteps,
  WELCOME_GUIDE_STEPS,
} from './welcomeGuideSpec.js';

describe('welcomeGuideSpec', () => {
  it('defines 5 sequential steps with plain, minimizing-word-free copy and unique IDs', () => {
    expect(WELCOME_GUIDE_STEPS).toHaveLength(5);
    const stepIds = new Set<string>();
    const screenIds = new Set<string>();
    const minimizingWordRe = /\b(?:simply|easily|just|quick|quickly|obviously|trivial|trivially)\b/i;

    WELCOME_GUIDE_STEPS.forEach((step, idx) => {
      expect(step.stepNumber).toBe(idx + 1);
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

    expect(WELCOME_GUIDE_STEPS[0]?.screens[0]?.route).toBe(DEMO_INVITE_ROUTE);
    expect(DEFAULT_WELCOME_GUIDE_VIEWPORT).toEqual({ width: 1080, height: 720, deviceScaleFactor: 2 });
  });

  it('encodes featured person slugs cleanly in route templates', () => {
    expect(resolveWelcomeGuideRoute('/person/{featuredPersonSlug}', 'clara-alder')).toBe(
      '/person/clara-alder'
    );
    expect(resolveWelcomeGuideRoute('/person/{featuredPersonSlug}', 'clara alder/2')).toBe(
      '/person/clara%20alder%2F2'
    );
    expect(resolveWelcomeGuideRoute('/tree?surface=diagram', 'clara-alder')).toBe('/tree?surface=diagram');
  });

  it('filters out book screens when includeBooks is false and includes all 6 screens by default', () => {
    const withBooks = selectWelcomeGuideSteps();
    const totalWithBooks = withBooks.reduce((acc, s) => acc + s.screens.length, 0);
    expect(totalWithBooks).toBe(6);

    const withoutBooks = selectWelcomeGuideSteps({ includeBooks: false });
    const totalWithoutBooks = withoutBooks.reduce((acc, s) => acc + s.screens.length, 0);
    expect(totalWithoutBooks).toBe(5);
    expect(withoutBooks[4]?.screens.map((s) => s.id)).toEqual(['step-5a-family-tree']);
  });
});
