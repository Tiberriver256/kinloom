import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  annotateScreenshotBuffer,
  buildAnnotationSvg,
  DEFAULT_ANNOTATION_ACCENT,
  planCalloutPlacements,
  validateCalloutBoxes,
} from './annotateScreenshot.js';
import type { AnnotatedCalloutTarget, CalloutQuadrant } from './types.js';

const VIEWPORT = { width: 800, height: 600, deviceScaleFactor: 2 } as const;

describe('annotateScreenshot', () => {
  it('fails closed on empty targets, non-finite coordinates, zero sizes, or out-of-viewport boxes', () => {
    expect(() => validateCalloutBoxes([], VIEWPORT)).toThrow(/At least one callout target/);

    expect(() =>
      validateCalloutBoxes(
        [{ number: 1, label: 'Bad NaN', detail: 'd', box: { x: Number.NaN, y: 10, width: 50, height: 30 } }],
        VIEWPORT
      )
    ).toThrow(/non-finite/);

    expect(() =>
      validateCalloutBoxes(
        [{ number: 1, label: 'Zero', detail: 'd', box: { x: 10, y: 10, width: 0, height: 30 } }],
        VIEWPORT
      )
    ).toThrow(/empty bounding box/);

    expect(() =>
      validateCalloutBoxes(
        [{ number: 1, label: 'Off right', detail: 'd', box: { x: 820, y: 10, width: 50, height: 30 } }],
        VIEWPORT
      )
    ).toThrow(/outside the 800x600 viewport/);

    expect(() =>
      validateCalloutBoxes(
        [{ number: 1, label: 'Mostly clipped', detail: 'd', box: { x: 785, y: 10, width: 100, height: 30 } }],
        VIEWPORT
      )
    ).toThrow(/mostly clipped/);
  });

  it('places badges inside viewport bounds without colliding across adjacent targets and quadrants', () => {
    const quadrants: readonly CalloutQuadrant[] = [
      'right',
      'left',
      'top',
      'bottom',
      'top-left',
      'top-right',
      'bottom-left',
      'bottom-right',
    ];

    for (const q of quadrants) {
      const [placed] = planCalloutPlacements(
        [
          {
            number: 1,
            label: `Quadrant ${q}`,
            detail: 'Test target',
            box: { x: 300, y: 240, width: 140, height: 40 },
            preferredQuadrant: q,
          },
        ],
        VIEWPORT
      );
      expect(placed).toBeDefined();
      expect(placed!.badgeCenter.x).toBeGreaterThanOrEqual(28);
      expect(placed!.badgeCenter.x).toBeLessThanOrEqual(VIEWPORT.width - 28);
      expect(placed!.badgeCenter.y).toBeGreaterThanOrEqual(28);
      expect(placed!.badgeCenter.y).toBeLessThanOrEqual(VIEWPORT.height - 28);
    }

    const crowdedTargets: readonly AnnotatedCalloutTarget[] = [
      {
        number: 1,
        label: 'Right edge control',
        detail: 'Near right border',
        box: { x: 690, y: 40, width: 95, height: 36 },
        preferredQuadrant: 'right',
      },
      {
        number: 2,
        label: 'Stacked below',
        detail: 'Directly underneath first control',
        box: { x: 690, y: 88, width: 95, height: 36 },
        preferredQuadrant: 'right',
      },
      {
        number: 3,
        label: 'Bottom corner control',
        detail: 'Near bottom-left edge',
        box: { x: 14, y: 550, width: 110, height: 36 },
        preferredQuadrant: 'bottom-left',
      },
    ];

    const placements = planCalloutPlacements(crowdedTargets, VIEWPORT);
    expect(placements).toHaveLength(3);
    for (let i = 0; i < placements.length; i += 1) {
      const p = placements[i]!;
      expect(p.badgeCenter.x).toBeGreaterThanOrEqual(28);
      expect(p.badgeCenter.x).toBeLessThanOrEqual(VIEWPORT.width - 28);
      expect(p.badgeCenter.y).toBeGreaterThanOrEqual(28);
      expect(p.badgeCenter.y).toBeLessThanOrEqual(VIEWPORT.height - 28);
      for (let j = i + 1; j < placements.length; j += 1) {
        const other = placements[j]!;
        const dist = Math.hypot(p.badgeCenter.x - other.badgeCenter.x, p.badgeCenter.y - other.badgeCenter.y);
        expect(dist).toBeGreaterThanOrEqual(p.badgeRadius * 2);
      }
    }
  });

  it('handles full-viewport targets gracefully when badge center sits inside the highlight box', () => {
    const placements = planCalloutPlacements(
      [
        {
          number: 1,
          label: 'Large panel',
          detail: 'Covers most of viewport',
          box: { x: 10, y: 10, width: 780, height: 580 },
        },
      ],
      VIEWPORT
    );
    expect(placements).toHaveLength(1);
    expect(placements[0]!.arrowheadPoints).toHaveLength(3);
  });

  it('builds deterministic retina SVG overlays and composites them onto a PNG buffer via sharp', async () => {
    const smallViewport = { width: 320, height: 200, deviceScaleFactor: 2 };
    const rawPng = await sharp({
      create: {
        width: 640,
        height: 400,
        channels: 4,
        background: { r: 245, g: 239, b: 226, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const targets: readonly AnnotatedCalloutTarget[] = [
      {
        number: 1,
        label: 'Primary button',
        detail: 'Starts guest preview',
        box: { x: 90, y: 80, width: 120, height: 34 },
        preferredQuadrant: 'right',
      },
    ];

    const result = await annotateScreenshotBuffer(rawPng, targets, {
      viewport: smallViewport,
      accentColor: 'not-a-hex-color',
    });

    expect(result.width).toBe(640);
    expect(result.height).toBe(400);
    expect(result.svg).toContain('viewBox="0 0 640 400"');
    expect(result.svg).toContain(DEFAULT_ANNOTATION_ACCENT);
    expect(result.svg).toContain('<polygon points=');
    expect(result.svg).toContain('>1</text>');

    const customSvg = buildAnnotationSvg(result.placements, smallViewport, '#2F5245');
    expect(customSvg).toContain('#2F5245');

    const meta = await sharp(result.pngBuffer).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(400);
  });
});
