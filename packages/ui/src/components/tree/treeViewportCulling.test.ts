import { describe, expect, it } from 'vitest';
import type { ArchivalDiagramLayout } from '../../lib/archivalTreeModel.js';
import {
  buildLayoutSpatialIndex,
  computeQuantizedCullRect,
  computeVisibleGraphRect,
  rectsIntersect,
  shouldUpdateCullRect,
} from './treeViewportCulling.js';

describe('treeViewportCulling geometry and spatial index', () => {
  it('computes visible and quantized cull rects including non-finite fallbacks', () => {
    const fallback = computeVisibleGraphRect({
      pan: { x: Number.NaN, y: Number.POSITIVE_INFINITY },
      zoom: Number.NaN,
      viewportWidth: Number.NaN,
      viewportHeight: Number.NaN,
    });
    expect(fallback.minX + 0).toBe(0);
    expect(fallback.minY + 0).toBe(0);
    expect(fallback.maxX).toBe(1200);
    expect(fallback.maxY).toBe(760);

    const rect = computeQuantizedCullRect({
      pan: { x: -200, y: -100 },
      zoom: 2,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    expect(rect.minX).toBeLessThan(100);
    expect(rect.maxX).toBeGreaterThan(500);
    expect(rect.minY).toBeLessThan(50);
    expect(rect.maxY).toBeGreaterThan(350);
  });

  it('decides cull rect updates across null, out-of-margin pan, zoom-in hysteresis, and stable states', () => {
    const snap = { pan: { x: 0, y: 0 }, zoom: 1, viewportWidth: 800, viewportHeight: 600 };
    expect(shouldUpdateCullRect(null, snap)).toBe(true);

    const current = computeQuantizedCullRect(snap);
    expect(shouldUpdateCullRect(current, snap)).toBe(false);

    // Pan beyond right/bottom/left/top margins
    expect(shouldUpdateCullRect(current, { ...snap, pan: { x: -2000, y: 0 } })).toBe(true);
    expect(shouldUpdateCullRect(current, { ...snap, pan: { x: 2000, y: 0 } })).toBe(true);
    expect(shouldUpdateCullRect(current, { ...snap, pan: { x: 0, y: -2000 } })).toBe(true);
    expect(shouldUpdateCullRect(current, { ...snap, pan: { x: 0, y: 2000 } })).toBe(true);

    // Zoomed in far enough that the cached rect exceeds oversized hysteresis threshold
    expect(
      shouldUpdateCullRect(
        { minX: -5000, minY: -5000, maxX: 5000, maxY: 5000 },
        { pan: { x: 0, y: 0 }, zoom: 4, viewportWidth: 400, viewportHeight: 300 }
      )
    ).toBe(true);
  });

  it('tests rectangle intersection boundaries and indexes every layout layer', () => {
    expect(
      rectsIntersect({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, { minX: 10, minY: 10, maxX: 20, maxY: 20 })
    ).toBe(true);
    expect(
      rectsIntersect({ minX: 0, minY: 0, maxX: 9, maxY: 10 }, { minX: 10, minY: 0, maxX: 20, maxY: 10 })
    ).toBe(false);

    const layout = {
      nodes: [{ x: 10, y: 20, width: 100, height: 50 }],
      buses: [
        {
          hubX: 50,
          hubY: 50,
          railMinX: 40,
          railMaxX: 60,
          busY: 80,
          stemPoints: [
            { x: 30, y: 40 },
            { x: 70, y: 90 },
          ],
          childDrops: [
            {
              x: 20,
              toY: 30,
              points: [
                { x: 10, y: 25 },
                { x: 95, y: 120 },
              ],
            },
            {
              x: 85,
              toY: 110,
              points: [],
            },
          ],
        },
      ],
      hangingRails: [
        {
          spineX: 100,
          topY: 50,
          bottomY: 150,
          ticks: [
            { toX: 80, y: 40 },
            { toX: 130, y: 170 },
          ],
        },
      ],
      earlyLossStrips: [
        {
          x: 10,
          y: 20,
          width: 40,
          height: 20,
          stemFromX: 5,
          stemFromY: 10,
          chips: [{ x: 0, y: 15, width: 60, height: 25, person: { id: 'p-1' } }],
        },
      ],
      siblingToggles: [{ x: 20, y: 30, width: 50, height: 20, stemFromX: 10, stemFromY: 25 }],
      hubs: [
        {
          x: 100,
          y: 100,
          leftX: 60,
          rightX: 140,
          connectorY: 95,
          union: { kind: 'couple', totalMarriagesForPrimary: 2 },
        },
        {
          x: 200,
          y: 200,
          leftX: 200,
          rightX: 200,
          connectorY: 200,
          union: { kind: 'single', totalMarriagesForPrimary: 1 },
        },
      ],
    } as unknown as ArchivalDiagramLayout;

    const index = buildLayoutSpatialIndex(layout);
    expect(index.nodeBounds[0]).toEqual({ minX: 10, minY: 20, maxX: 110, maxY: 70 });
    expect(index.busBounds[0]).toEqual({ minX: 10, minY: 25, maxX: 95, maxY: 120 });
    expect(index.hangingRailBounds[0]).toEqual({ minX: 80, minY: 40, maxX: 130, maxY: 170 });
    expect(index.earlyLossStripBounds[0]).toEqual({ minX: 0, minY: 1, maxX: 60, maxY: 54 });
    expect(index.earlyLossStripPersonIds[0]?.has('p-1')).toBe(true);
    expect(index.siblingToggleBounds[0]).toEqual({ minX: 10, minY: 16, maxX: 70, maxY: 64 });
    expect(index.hubBounds[0]).toEqual({ minX: 60, minY: 88, maxX: 140, maxY: 112 });
    expect(index.hubBounds[1]).toEqual({ minX: 192, minY: 192, maxX: 208, maxY: 208 });
  });
});
