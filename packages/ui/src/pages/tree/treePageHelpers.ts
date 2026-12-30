import type { ArchiveBundle } from '@kinloom/core';
import type { TreeLineageMode, TreeViewSurface } from '../../lib/archivalTreeModel.js';
import { isRedactedLivingPlaceholder } from '../../lib/archivalTreeModel.js';
import { parseTreeKinshipPathParam } from '../../lib/tree/treeKinshipPath.js';
import type { CanvasTransform } from '../../lib/treeGestures.js';

export { parseTreeKinshipPathParam };

export const INITIAL_TREE_TRANSFORM: CanvasTransform = {
  pan: { x: 40, y: 40 },
  zoom: 0.85,
};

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
  _viewportWidth?: number
): {
  readonly surface: TreeViewSurface;
  readonly mode: TreeLineageMode;
  readonly maxGenerations: number | null;
  readonly branchFilter: string;
  readonly focusSlug: string | null;
  readonly kinshipPathTokens: readonly string[];
} {
  const surfaceParam = searchParams.get('surface');
  const viewAlias = searchParams.get('view');
  const rawBranch = searchParams.get('branch')?.trim();
  const branchFilter = rawBranch && rawBranch.length > 0 ? rawBranch : 'all';
  const rawFocus = searchParams.get('focus')?.trim();
  const focusSlug = rawFocus && rawFocus.length > 0 ? rawFocus : null;
  const kinshipPathTokens = parseTreeKinshipPathParam(searchParams.get('path'));

  // Primary view is always the interactive Tree ('diagram'); secondary view is 'fan'.
  // Legacy ?surface=roll, ?surface=loom, ?view=list, ?view=loom gracefully fall back to 'diagram'.
  const surface: TreeViewSurface = surfaceParam === 'fan' || viewAlias === 'fan' ? 'fan' : 'diagram';

  // Always show the full tree; the Direct/Full toggle was removed to reduce cognitive load.
  const mode: TreeLineageMode = 'full';

  const maxGenerations = parseTreeGenerationDepthParam(searchParams.get('depth') ?? searchParams.get('gens'));

  return { surface, mode, maxGenerations, branchFilter, focusSlug, kinshipPathTokens };
}

export interface TreeSearchParamsPatch {
  readonly surface?: TreeViewSurface | undefined;
  readonly mode?: TreeLineageMode | undefined;
  readonly anchorSlug?: string | null | undefined;
  readonly maxGenerations?: number | null | undefined;
  readonly branch?: string | null | undefined;
  readonly focusSlug?: string | null | undefined;
  readonly kinshipPath?: readonly string[] | null | undefined;
}

export function buildNextTreeSearchParams(
  current: URLSearchParams,
  patch: TreeSearchParamsPatch,
  _viewportWidth?: number
): URLSearchParams {
  const next = new URLSearchParams(current);

  if (patch.surface !== undefined) {
    if (patch.surface === 'fan') {
      next.set('surface', 'fan');
    } else {
      next.delete('surface');
    }
    next.delete('view');
  }

  if (patch.anchorSlug !== undefined) {
    if (patch.anchorSlug && patch.anchorSlug.trim().length > 0) {
      next.set('anchor', patch.anchorSlug.trim());
    } else {
      next.delete('anchor');
    }
  }

  // Always clean legacy mode param since Tree is always Full
  next.delete('mode');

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

  if (patch.kinshipPath !== undefined) {
    if (patch.kinshipPath && patch.kinshipPath.length > 0) {
      next.set('path', patch.kinshipPath.join(','));
    } else {
      next.delete('path');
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
