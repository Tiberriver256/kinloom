import type {
  ArchivalDiagramLayout,
  DiagramBounds,
  DiagramEarlyLossStrip,
  DiagramHangingGridRail,
  DiagramOrthogonalBus,
  DiagramPlacedNode,
  DiagramSiblingToggle,
  DiagramUnionHub,
} from '../../lib/archivalTreeModel.js';

export interface TreeViewportSnapshot {
  readonly pan: { readonly x: number; readonly y: number };
  readonly zoom: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface LayoutSpatialIndex {
  readonly nodeBounds: readonly DiagramBounds[];
  readonly busBounds: readonly DiagramBounds[];
  readonly hangingRailBounds: readonly DiagramBounds[];
  readonly earlyLossStripBounds: readonly DiagramBounds[];
  readonly earlyLossStripPersonIds: readonly ReadonlySet<string>[];
  readonly siblingToggleBounds: readonly DiagramBounds[];
  readonly hubBounds: readonly DiagramBounds[];
}

const MIN_SAFE_ZOOM = 0.05;
const OVERSCAN_RATIO = 0.35;
const MIN_OVERSCAN_X = 240;
const MIN_OVERSCAN_Y = 180;
const MARGIN_RATIO = 0.12;
const MIN_MARGIN_X = 80;
const MIN_MARGIN_Y = 60;
const QUANTIZE_STEP_RATIO = 0.25;
const MIN_QUANTIZE_STEP_X = 120;
const MIN_QUANTIZE_STEP_Y = 90;
const MAX_OVERSIZED_BUFFER_RATIO = 3;
const OVERSIZED_HYSTERESIS_FACTOR = 1.5;
const TOUCH_TARGET_PADDING = 14;

export function computeVisibleGraphRect(snapshot: TreeViewportSnapshot): DiagramBounds {
  const safeZoom = Math.max(MIN_SAFE_ZOOM, Number.isFinite(snapshot.zoom) ? snapshot.zoom : 1);
  const safeWidth = Math.max(1, Number.isFinite(snapshot.viewportWidth) ? snapshot.viewportWidth : 1200);
  const safeHeight = Math.max(1, Number.isFinite(snapshot.viewportHeight) ? snapshot.viewportHeight : 760);
  const panX = Number.isFinite(snapshot.pan.x) ? snapshot.pan.x : 0;
  const panY = Number.isFinite(snapshot.pan.y) ? snapshot.pan.y : 0;
  const minX = -panX / safeZoom;
  const minY = -panY / safeZoom;
  return {
    minX,
    minY,
    maxX: minX + safeWidth / safeZoom,
    maxY: minY + safeHeight / safeZoom,
  };
}

export function computeQuantizedCullRect(snapshot: TreeViewportSnapshot): DiagramBounds {
  const visible = computeVisibleGraphRect(snapshot);
  const viewW = visible.maxX - visible.minX;
  const viewH = visible.maxY - visible.minY;
  const padX = Math.max(MIN_OVERSCAN_X, viewW * OVERSCAN_RATIO);
  const padY = Math.max(MIN_OVERSCAN_Y, viewH * OVERSCAN_RATIO);
  const stepX = Math.max(MIN_QUANTIZE_STEP_X, Math.round(viewW * QUANTIZE_STEP_RATIO));
  const stepY = Math.max(MIN_QUANTIZE_STEP_Y, Math.round(viewH * QUANTIZE_STEP_RATIO));

  return {
    minX: Math.floor((visible.minX - padX) / stepX) * stepX,
    minY: Math.floor((visible.minY - padY) / stepY) * stepY,
    maxX: Math.ceil((visible.maxX + padX) / stepX) * stepX,
    maxY: Math.ceil((visible.maxY + padY) / stepY) * stepY,
  };
}

export function shouldUpdateCullRect(current: DiagramBounds | null, snapshot: TreeViewportSnapshot): boolean {
  if (!current) {
    return true;
  }
  const visible = computeVisibleGraphRect(snapshot);
  const viewW = visible.maxX - visible.minX;
  const viewH = visible.maxY - visible.minY;
  const marginX = Math.max(MIN_MARGIN_X, viewW * MARGIN_RATIO);
  const marginY = Math.max(MIN_MARGIN_Y, viewH * MARGIN_RATIO);

  if (
    visible.minX - marginX < current.minX ||
    visible.maxX + marginX > current.maxX ||
    visible.minY - marginY < current.minY ||
    visible.maxY + marginY > current.maxY
  ) {
    return true;
  }

  const currentW = current.maxX - current.minX;
  const currentH = current.maxY - current.minY;
  const padX = Math.max(MIN_OVERSCAN_X, viewW * OVERSCAN_RATIO);
  const padY = Math.max(MIN_OVERSCAN_Y, viewH * OVERSCAN_RATIO);
  const stepX = Math.max(MIN_QUANTIZE_STEP_X, Math.round(viewW * QUANTIZE_STEP_RATIO));
  const stepY = Math.max(MIN_QUANTIZE_STEP_Y, Math.round(viewH * QUANTIZE_STEP_RATIO));
  const maxAllowedW = Math.max(
    viewW * MAX_OVERSIZED_BUFFER_RATIO,
    (viewW + 2 * padX + 2 * stepX) * OVERSIZED_HYSTERESIS_FACTOR
  );
  const maxAllowedH = Math.max(
    viewH * MAX_OVERSIZED_BUFFER_RATIO,
    (viewH + 2 * padY + 2 * stepY) * OVERSIZED_HYSTERESIS_FACTOR
  );
  return currentW > maxAllowedW || currentH > maxAllowedH;
}

export function rectsIntersect(a: DiagramBounds, b: DiagramBounds): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
}

function computeNodeBounds(node: DiagramPlacedNode): DiagramBounds {
  return {
    minX: node.x,
    minY: node.y,
    maxX: node.x + node.width,
    maxY: node.y + node.height,
  };
}

function computeBusBounds(bus: DiagramOrthogonalBus): DiagramBounds {
  let minX = Math.min(bus.hubX, bus.railMinX, bus.railMaxX);
  let maxX = Math.max(bus.hubX, bus.railMinX, bus.railMaxX);
  let minY = Math.min(bus.hubY, bus.busY);
  let maxY = Math.max(bus.hubY, bus.busY);

  for (const pt of bus.stemPoints) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  for (const drop of bus.childDrops) {
    if (drop.x < minX) minX = drop.x;
    if (drop.x > maxX) maxX = drop.x;
    if (drop.toY < minY) minY = drop.toY;
    if (drop.toY > maxY) maxY = drop.toY;
    for (const pt of drop.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  return { minX, minY, maxX, maxY };
}

function computeHangingRailBounds(rail: DiagramHangingGridRail): DiagramBounds {
  let minX = rail.spineX;
  let maxX = rail.spineX;
  let minY = Math.min(rail.topY, rail.bottomY);
  let maxY = Math.max(rail.topY, rail.bottomY);

  for (const tick of rail.ticks) {
    if (tick.toX < minX) minX = tick.toX;
    if (tick.toX > maxX) maxX = tick.toX;
    if (tick.y < minY) minY = tick.y;
    if (tick.y > maxY) maxY = tick.y;
  }

  return { minX, minY, maxX, maxY };
}

function computeEarlyLossStripBounds(strip: DiagramEarlyLossStrip): DiagramBounds {
  let minX = Math.min(strip.x, strip.stemFromX);
  let maxX = Math.max(strip.x + strip.width, strip.stemFromX);
  let minY = Math.min(strip.y, strip.stemFromY);
  let maxY = Math.max(strip.y + strip.height, strip.stemFromY);

  for (const chip of strip.chips) {
    minX = Math.min(minX, chip.x);
    maxX = Math.max(maxX, chip.x + chip.width);
    minY = Math.min(minY, chip.y - TOUCH_TARGET_PADDING);
    maxY = Math.max(maxY, chip.y + chip.height + TOUCH_TARGET_PADDING);
  }

  return { minX, minY, maxX, maxY };
}

function computeSiblingToggleBounds(toggle: DiagramSiblingToggle): DiagramBounds {
  return {
    minX: Math.min(toggle.x, toggle.stemFromX),
    minY: Math.min(toggle.y - TOUCH_TARGET_PADDING, toggle.stemFromY),
    maxX: Math.max(toggle.x + toggle.width, toggle.stemFromX),
    maxY: Math.max(toggle.y + toggle.height + TOUCH_TARGET_PADDING, toggle.stemFromY),
  };
}

function computeHubBounds(hub: DiagramUnionHub): DiagramBounds {
  const radius = hub.union.totalMarriagesForPrimary > 1 ? 12 : 8;
  let minX = hub.x - radius;
  let maxX = hub.x + radius;
  let minY = hub.y - radius;
  let maxY = hub.y + radius;

  if (hub.union.kind === 'couple') {
    minX = Math.min(minX, hub.leftX, hub.rightX);
    maxX = Math.max(maxX, hub.leftX, hub.rightX);
    minY = Math.min(minY, hub.connectorY);
    maxY = Math.max(maxY, hub.connectorY);
  }

  return { minX, minY, maxX, maxY };
}

export function buildLayoutSpatialIndex(layout: ArchivalDiagramLayout): LayoutSpatialIndex {
  return {
    nodeBounds: layout.nodes.map(computeNodeBounds),
    busBounds: layout.buses.map(computeBusBounds),
    hangingRailBounds: layout.hangingRails.map(computeHangingRailBounds),
    earlyLossStripBounds: layout.earlyLossStrips.map(computeEarlyLossStripBounds),
    earlyLossStripPersonIds: layout.earlyLossStrips.map(
      (strip) => new Set(strip.chips.map((chip) => chip.person.id))
    ),
    siblingToggleBounds: layout.siblingToggles.map(computeSiblingToggleBounds),
    hubBounds: layout.hubs.map(computeHubBounds),
  };
}
