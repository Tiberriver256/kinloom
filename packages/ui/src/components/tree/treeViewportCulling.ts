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

export interface UniformSpatialGrid {
  readonly count: number;
  readonly minX: number;
  readonly minY: number;
  readonly invCellW: number;
  readonly invCellH: number;
  readonly cols: number;
  readonly rows: number;
  readonly boundsMinX: Float64Array;
  readonly boundsMinY: Float64Array;
  readonly boundsMaxX: Float64Array;
  readonly boundsMaxY: Float64Array;
  readonly cellOffsets: Int32Array;
  readonly cellItems: Int32Array;
  readonly visitMarks: Uint32Array;
  visitEpoch: number;
}

export interface LayoutSpatialIndex {
  readonly nodeBounds: readonly DiagramBounds[];
  readonly busBounds: readonly DiagramBounds[];
  readonly hangingRailBounds: readonly DiagramBounds[];
  readonly earlyLossStripBounds: readonly DiagramBounds[];
  readonly earlyLossStripPersonIds: readonly ReadonlySet<string>[];
  readonly siblingToggleBounds: readonly DiagramBounds[];
  readonly hubBounds: readonly DiagramBounds[];
  readonly nodeGrid: UniformSpatialGrid;
  readonly busGrid: UniformSpatialGrid;
  readonly hangingRailGrid: UniformSpatialGrid;
  readonly earlyLossStripGrid: UniformSpatialGrid;
  readonly siblingToggleGrid: UniformSpatialGrid;
  readonly hubGrid: UniformSpatialGrid;
  readonly nodeIndexByPersonId: ReadonlyMap<string, number>;
}

const SPATIAL_GRID_CELL_W = 640;
const SPATIAL_GRID_CELL_H = 480;
const MAX_GRID_DIM = 512;

export function buildUniformSpatialGrid(bounds: readonly DiagramBounds[]): UniformSpatialGrid {
  const count = bounds.length;
  const boundsMinX = new Float64Array(count);
  const boundsMinY = new Float64Array(count);
  const boundsMaxX = new Float64Array(count);
  const boundsMaxY = new Float64Array(count);

  if (count === 0) {
    return {
      count: 0,
      minX: 0,
      minY: 0,
      invCellW: 1 / SPATIAL_GRID_CELL_W,
      invCellH: 1 / SPATIAL_GRID_CELL_H,
      cols: 0,
      rows: 0,
      boundsMinX,
      boundsMinY,
      boundsMaxX,
      boundsMaxY,
      cellOffsets: new Int32Array(1),
      cellItems: new Int32Array(0),
      visitMarks: new Uint32Array(0),
      visitEpoch: 0,
    };
  }

  let globalMinX = Infinity;
  let globalMinY = Infinity;
  let globalMaxX = -Infinity;
  let globalMaxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const b = bounds[i];
    if (!b) {
      continue;
    }
    boundsMinX[i] = b.minX;
    boundsMinY[i] = b.minY;
    boundsMaxX[i] = b.maxX;
    boundsMaxY[i] = b.maxY;
    if (b.minX < globalMinX) globalMinX = b.minX;
    if (b.minY < globalMinY) globalMinY = b.minY;
    if (b.maxX > globalMaxX) globalMaxX = b.maxX;
    if (b.maxY > globalMaxY) globalMaxY = b.maxY;
  }

  const spanX = Math.max(1, globalMaxX - globalMinX);
  const spanY = Math.max(1, globalMaxY - globalMinY);
  const cellW = Math.max(SPATIAL_GRID_CELL_W, spanX / MAX_GRID_DIM);
  const cellH = Math.max(SPATIAL_GRID_CELL_H, spanY / MAX_GRID_DIM);
  const invCellW = 1 / cellW;
  const invCellH = 1 / cellH;
  const cols = Math.max(1, Math.min(MAX_GRID_DIM, Math.floor(spanX * invCellW) + 1));
  const rows = Math.max(1, Math.min(MAX_GRID_DIM, Math.floor(spanY * invCellH) + 1));
  const totalCells = cols * rows;

  const cellCounts = new Int32Array(totalCells);
  const itemC0 = new Int32Array(count);
  const itemC1 = new Int32Array(count);
  const itemR0 = new Int32Array(count);
  const itemR1 = new Int32Array(count);
  let totalRefs = 0;

  for (let i = 0; i < count; i += 1) {
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor(((boundsMinX[i] ?? 0) - globalMinX) * invCellW)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor(((boundsMaxX[i] ?? 0) - globalMinX) * invCellW)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor(((boundsMinY[i] ?? 0) - globalMinY) * invCellH)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor(((boundsMaxY[i] ?? 0) - globalMinY) * invCellH)));
    itemC0[i] = c0;
    itemC1[i] = c1;
    itemR0[i] = r0;
    itemR1[i] = r1;
    for (let r = r0; r <= r1; r += 1) {
      const rowBase = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        const cellIdx = rowBase + c;
        cellCounts[cellIdx] = (cellCounts[cellIdx] ?? 0) + 1;
        totalRefs += 1;
      }
    }
  }

  const cellOffsets = new Int32Array(totalCells + 1);
  let offset = 0;
  for (let cellIdx = 0; cellIdx < totalCells; cellIdx += 1) {
    cellOffsets[cellIdx] = offset;
    offset += cellCounts[cellIdx] ?? 0;
  }
  cellOffsets[totalCells] = offset;

  const cellItems = new Int32Array(totalRefs);
  const writeCursor = new Int32Array(cellOffsets.subarray(0, totalCells));
  for (let i = 0; i < count; i += 1) {
    const c0 = itemC0[i] ?? 0;
    const c1 = itemC1[i] ?? 0;
    const r0 = itemR0[i] ?? 0;
    const r1 = itemR1[i] ?? 0;
    for (let r = r0; r <= r1; r += 1) {
      const rowBase = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        const cellIdx = rowBase + c;
        const pos = writeCursor[cellIdx] ?? 0;
        cellItems[pos] = i;
        writeCursor[cellIdx] = pos + 1;
      }
    }
  }

  return {
    count,
    minX: globalMinX,
    minY: globalMinY,
    invCellW,
    invCellH,
    cols,
    rows,
    boundsMinX,
    boundsMinY,
    boundsMaxX,
    boundsMaxY,
    cellOffsets,
    cellItems,
    visitMarks: new Uint32Array(count),
    visitEpoch: 0,
  };
}

/**
 * Queries all item indices whose bounding box intersects `rect` in O(touched cells + hits)
 * using zero-allocation epoch stamping. Returns indices in ascending document order.
 */
export function querySpatialGridIndices(grid: UniformSpatialGrid, rect: DiagramBounds): number[] {
  const { count, cols, rows, minX, minY, invCellW, invCellH } = grid;
  if (count === 0 || cols === 0 || rows === 0) {
    return [];
  }
  const c0 = Math.floor((rect.minX - minX) * invCellW);
  const c1 = Math.floor((rect.maxX - minX) * invCellW);
  const r0 = Math.floor((rect.minY - minY) * invCellH);
  const r1 = Math.floor((rect.maxY - minY) * invCellH);
  if (c1 < 0 || c0 >= cols || r1 < 0 || r0 >= rows) {
    return [];
  }
  const clampedC0 = c0 < 0 ? 0 : c0;
  const clampedC1 = c1 >= cols ? cols - 1 : c1;
  const clampedR0 = r0 < 0 ? 0 : r0;
  const clampedR1 = r1 >= rows ? rows - 1 : r1;

  let epoch = grid.visitEpoch + 1;
  if (epoch >= 0xffff_ffff) {
    grid.visitMarks.fill(0);
    epoch = 1;
  }
  grid.visitEpoch = epoch;

  const { boundsMinX, boundsMinY, boundsMaxX, boundsMaxY, cellOffsets, cellItems, visitMarks } = grid;
  const qMinX = rect.minX;
  const qMinY = rect.minY;
  const qMaxX = rect.maxX;
  const qMaxY = rect.maxY;
  const hits: number[] = [];

  for (let r = clampedR0; r <= clampedR1; r += 1) {
    const rowBase = r * cols;
    for (let c = clampedC0; c <= clampedC1; c += 1) {
      const cellIdx = rowBase + c;
      const start = cellOffsets[cellIdx] ?? 0;
      const end = cellOffsets[cellIdx + 1] ?? start;
      for (let p = start; p < end; p += 1) {
        const idx = cellItems[p] ?? 0;
        if (visitMarks[idx] === epoch) {
          continue;
        }
        visitMarks[idx] = epoch;
        if (
          (boundsMaxX[idx] ?? 0) >= qMinX &&
          (boundsMinX[idx] ?? 0) <= qMaxX &&
          (boundsMaxY[idx] ?? 0) >= qMinY &&
          (boundsMinY[idx] ?? 0) <= qMaxY
        ) {
          hits.push(idx);
        }
      }
    }
  }

  if (hits.length > 1) {
    hits.sort((a, b) => a - b);
  }
  return hits;
}

/**
 * O(1) point hit-test against a UniformSpatialGrid, returning the highest-index item
 * containing `(x, y)` or `-1` if no item covers the point.
 */
export function hitTestSpatialGrid(grid: UniformSpatialGrid, x: number, y: number): number {
  const { count, cols, rows, minX, minY, invCellW, invCellH } = grid;
  if (count === 0 || cols === 0 || rows === 0) {
    return -1;
  }
  const c = Math.floor((x - minX) * invCellW);
  const r = Math.floor((y - minY) * invCellH);
  if (c < 0 || c >= cols || r < 0 || r >= rows) {
    return -1;
  }
  const cellIdx = r * cols + c;
  const start = grid.cellOffsets[cellIdx] ?? 0;
  const end = grid.cellOffsets[cellIdx + 1] ?? start;
  const { boundsMinX, boundsMinY, boundsMaxX, boundsMaxY, cellItems } = grid;
  for (let p = end - 1; p >= start; p -= 1) {
    const idx = cellItems[p] ?? 0;
    if (
      x >= (boundsMinX[idx] ?? 0) &&
      x <= (boundsMaxX[idx] ?? 0) &&
      y >= (boundsMinY[idx] ?? 0) &&
      y <= (boundsMaxY[idx] ?? 0)
    ) {
      return idx;
    }
  }
  return -1;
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
  const nodeBounds = layout.nodes.map(computeNodeBounds);
  const busBounds = layout.buses.map(computeBusBounds);
  const hangingRailBounds = layout.hangingRails.map(computeHangingRailBounds);
  const earlyLossStripBounds = layout.earlyLossStrips.map(computeEarlyLossStripBounds);
  const siblingToggleBounds = layout.siblingToggles.map(computeSiblingToggleBounds);
  const hubBounds = layout.hubs.map(computeHubBounds);
  const nodeIndexByPersonId = new Map<string, number>();
  for (let i = 0; i < layout.nodes.length; i += 1) {
    const node = layout.nodes[i];
    if (node?.person?.id) {
      nodeIndexByPersonId.set(node.person.id, i);
    }
  }
  return {
    nodeBounds,
    busBounds,
    hangingRailBounds,
    earlyLossStripBounds,
    earlyLossStripPersonIds: layout.earlyLossStrips.map(
      (strip) => new Set(strip.chips.map((chip) => chip.person.id))
    ),
    siblingToggleBounds,
    hubBounds,
    nodeGrid: buildUniformSpatialGrid(nodeBounds),
    busGrid: buildUniformSpatialGrid(busBounds),
    hangingRailGrid: buildUniformSpatialGrid(hangingRailBounds),
    earlyLossStripGrid: buildUniformSpatialGrid(earlyLossStripBounds),
    siblingToggleGrid: buildUniformSpatialGrid(siblingToggleBounds),
    hubGrid: buildUniformSpatialGrid(hubBounds),
    nodeIndexByPersonId,
  };
}

export interface SpatialIndexQueryResult {
  readonly nodes: readonly number[];
  readonly buses: readonly number[];
  readonly hangingRails: readonly number[];
  readonly earlyLossStrips: readonly number[];
  readonly siblingToggles: readonly number[];
  readonly hubs: readonly number[];
}

export function queryLayoutSpatialIndex(
  index: LayoutSpatialIndex,
  rect: DiagramBounds
): SpatialIndexQueryResult {
  return {
    nodes: querySpatialGridIndices(index.nodeGrid, rect),
    buses: querySpatialGridIndices(index.busGrid, rect),
    hangingRails: querySpatialGridIndices(index.hangingRailGrid, rect),
    earlyLossStrips: querySpatialGridIndices(index.earlyLossStripGrid, rect),
    siblingToggles: querySpatialGridIndices(index.siblingToggleGrid, rect),
    hubs: querySpatialGridIndices(index.hubGrid, rect),
  };
}
