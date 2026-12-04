import type { DiagramOrthogonalBus, DiagramPoint } from '../../lib/archivalTreeModel.js';

export function pointsToOrthogonalPath(points: readonly DiagramPoint[]): string {
  if (points.length === 0) {
    return '';
  }
  const first = points[0];
  if (!first) return '';
  let d = `M ${first.x} ${first.y}`;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    if (!prev || !cur) continue;
    if (cur.x === prev.x) {
      d += ` V ${cur.y}`;
    } else if (cur.y === prev.y) {
      d += ` H ${cur.x}`;
    } else {
      d += ` L ${cur.x} ${cur.y}`;
    }
  }
  return d;
}

export function resolveBusStroke(isLit: boolean, isDirect: boolean): string {
  if (isLit) {
    return 'var(--accent-primary)';
  }
  return isDirect ? 'var(--surface-header)' : 'var(--border-control)';
}

export function resolveBusStrokeWidth(
  isLit: boolean,
  isDirect: boolean,
  litWidth: number,
  directWidth: number,
  defaultWidth: number
): number {
  if (isLit) {
    return litWidth;
  }
  return isDirect ? directWidth : defaultWidth;
}

export function resolveBusClassName(base: string, isDirect: boolean, isLit: boolean): string {
  return `${base}${isDirect ? ' is-direct' : ''}${isLit ? ' is-lit' : ''}`;
}

export function resolveStemPath(bus: DiagramOrthogonalBus): string {
  return bus.stemPoints.length >= 2
    ? pointsToOrthogonalPath(bus.stemPoints)
    : `M ${bus.hubX} ${bus.hubY} V ${bus.busY}`;
}

export function resolveDropPath(drop: DiagramOrthogonalBus['childDrops'][number], busY: number): string {
  return drop.points.length >= 2 ? pointsToOrthogonalPath(drop.points) : `M ${drop.x} ${busY} V ${drop.toY}`;
}

export function isBusDropLit(
  dropChildId: string,
  parentIds: readonly string[],
  highlightedIds: ReadonlySet<string> | null
): boolean {
  if (!highlightedIds?.has(dropChildId)) {
    return false;
  }
  return parentIds.some((pid) => highlightedIds.has(pid));
}
