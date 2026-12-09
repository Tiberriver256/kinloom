import type { ArchiveBundle } from '@kinloom/core';
import type { TreeLineageMode, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { isRedactedLivingPlaceholder, resolveInitialTreePreferences } from '../../lib/archivalTreeModel.js';
import type { CanvasTransform } from '../../lib/treeGestures.js';

export const INITIAL_TREE_TRANSFORM: CanvasTransform = {
  pan: { x: 40, y: 40 },
  zoom: 0.85,
};

export const TREE_GENERATION_DEPTH_OPTIONS = [2, 3, 5, 8] as const;

export function parseTreeGenerationDepthParam(raw: string | null): number | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 30) {
    return null;
  }
  return parsed;
}

export function readInitialTreePreferences(
  searchParams: URLSearchParams,
  viewportWidth?: number
): {
  readonly surface: TreeViewSurface;
  readonly mode: TreeLineageMode;
  readonly maxGenerations: number | null;
  readonly branchFilter: string;
  readonly focusSlug: string | null;
} {
  const width = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1200);
  const fallback = resolveInitialTreePreferences(width);
  const surfaceParam = searchParams.get('surface');
  const viewAlias = searchParams.get('view');
  const modeParam = searchParams.get('mode');
  const hasAnchorParam = Boolean(searchParams.get('anchor')?.trim());
  const rawBranch = searchParams.get('branch')?.trim();
  const branchFilter = rawBranch && rawBranch.length > 0 ? rawBranch : 'all';
  const rawFocus = searchParams.get('focus')?.trim();
  const focusSlug = rawFocus && rawFocus.length > 0 ? rawFocus : null;

  let surface: TreeViewSurface = fallback.surface;
  if (surfaceParam === 'diagram' || surfaceParam === 'roll' || surfaceParam === 'loom') {
    surface = surfaceParam;
  } else if (viewAlias === 'chart') {
    surface = 'diagram';
  } else if (viewAlias === 'list') {
    surface = 'roll';
  } else if (viewAlias === 'loom') {
    surface = 'loom';
  }

  const mode: TreeLineageMode =
    modeParam === 'spine' || modeParam === 'full' ? modeParam : hasAnchorParam ? 'spine' : fallback.mode;

  const maxGenerations = parseTreeGenerationDepthParam(searchParams.get('depth') ?? searchParams.get('gens'));

  return { surface, mode, maxGenerations, branchFilter, focusSlug };
}

export interface TreeSearchParamsPatch {
  readonly surface?: TreeViewSurface | undefined;
  readonly mode?: TreeLineageMode | undefined;
  readonly anchorSlug?: string | null | undefined;
  readonly maxGenerations?: number | null | undefined;
  readonly branch?: string | null | undefined;
  readonly focusSlug?: string | null | undefined;
}

export function buildNextTreeSearchParams(
  current: URLSearchParams,
  patch: TreeSearchParamsPatch,
  viewportWidth?: number
): URLSearchParams {
  const width = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 1200);
  const fallback = resolveInitialTreePreferences(width);
  const next = new URLSearchParams(current);

  if (patch.surface !== undefined) {
    next.set('surface', patch.surface);
    next.delete('view');
  }

  if (patch.anchorSlug !== undefined) {
    if (patch.anchorSlug && patch.anchorSlug.trim().length > 0) {
      next.set('anchor', patch.anchorSlug.trim());
    } else {
      next.delete('anchor');
    }
  }

  const effectiveHasAnchor = Boolean(next.get('anchor')?.trim());
  const contextualDefaultMode: TreeLineageMode = effectiveHasAnchor ? 'spine' : fallback.mode;

  if (patch.mode !== undefined) {
    if (patch.mode === contextualDefaultMode) {
      next.delete('mode');
    } else {
      next.set('mode', patch.mode);
    }
  } else if (patch.anchorSlug !== undefined && patch.anchorSlug) {
    next.delete('mode');
  }

  if (patch.maxGenerations !== undefined) {
    if (patch.maxGenerations !== null && patch.maxGenerations > 0) {
      next.set('depth', String(patch.maxGenerations));
    } else {
      next.delete('depth');
    }
    next.delete('gens');
  }

  if (patch.branch !== undefined) {
    const trimmedBranch = patch.branch?.trim() ?? '';
    if (trimmedBranch.length > 0 && trimmedBranch !== 'all') {
      next.set('branch', trimmedBranch);
    } else {
      next.delete('branch');
    }
  }

  if (patch.focusSlug !== undefined) {
    const trimmedFocus = patch.focusSlug?.trim() ?? '';
    if (trimmedFocus.length > 0) {
      next.set('focus', trimmedFocus);
    } else {
      next.delete('focus');
    }
  }

  return next;
}

export function computeTreeBranchCounts(
  bundle: ArchiveBundle | null,
  defaultBranchId: string
): Record<string, number> {
  const counts: Record<string, number> = { all: 0 };
  if (!bundle) {
    return counts;
  }
  for (const p of bundle.people) {
    if (isRedactedLivingPlaceholder(p)) {
      continue;
    }
    counts['all'] = (counts['all'] ?? 0) + 1;
    const b = p.branch || defaultBranchId;
    counts[b] = (counts[b] || 0) + 1;
  }
  return counts;
}
