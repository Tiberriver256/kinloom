import type { ArchivalWallPrintPalette, ArchivalWallPrintPreset, ArchivalWallPrintSize } from '@kinloom/core';
import { getArchivalWallPrintPresetMeta } from '@kinloom/core';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';
import {
  applyWallPrintConfigToSearchParams,
  DEFAULT_WALL_PRINT_PRESET,
  parseWallPrintConfigFromSearchParams,
  type WallPrintConfig,
} from '../../lib/wallPrintUrlSync.js';

function createDefaultConfig(
  eligibleFocalIds: ReadonlySet<string>,
  initialFocalPersonId?: string | null
): WallPrintConfig {
  const defaultMeta = getArchivalWallPrintPresetMeta(DEFAULT_WALL_PRINT_PRESET);
  return {
    preset: DEFAULT_WALL_PRINT_PRESET,
    palette: defaultMeta.defaultPalette,
    size: defaultMeta.recommendedSize,
    focalPersonId:
      initialFocalPersonId && eligibleFocalIds.has(initialFocalPersonId) ? initialFocalPersonId : '',
    includePortraits: true,
    includeEvents: true,
  };
}

function resolveCurrentConfig(params: {
  readonly searchParams?: URLSearchParams | undefined;
  readonly eligibleFocalIds: ReadonlySet<string>;
  readonly initialFocalPersonId?: string | null | undefined;
}): WallPrintConfig {
  if (params.searchParams) {
    return parseWallPrintConfigFromSearchParams({
      searchParams: params.searchParams,
      eligibleFocalIds: params.eligibleFocalIds,
      initialFocalPersonId: params.initialFocalPersonId,
    });
  }
  return createDefaultConfig(params.eligibleFocalIds, params.initialFocalPersonId);
}

export function useWallPrintConfigState(params: {
  readonly open: boolean;
  readonly eligibleFocalIds: ReadonlySet<string>;
  readonly initialFocalPersonId?: string | null | undefined;
  readonly searchParams?: URLSearchParams | undefined;
  readonly setSearchParams?: SetURLSearchParams | undefined;
  readonly onResetFeedback: () => void;
  readonly onResetViewport: () => void;
}) {
  const {
    open,
    eligibleFocalIds,
    initialFocalPersonId,
    searchParams,
    setSearchParams,
    onResetFeedback,
    onResetViewport,
  } = params;

  const serializedSearch = searchParams ? searchParams.toString() : null;
  const [config, setConfig] = useState<WallPrintConfig>(() =>
    resolveCurrentConfig({ searchParams, eligibleFocalIds, initialFocalPersonId })
  );
  const [prevOpen, setPrevOpen] = useState(open);
  const [prevInitialFocalPersonId, setPrevInitialFocalPersonId] = useState(initialFocalPersonId);
  const [prevObservedSearch, setPrevObservedSearch] = useState<string | null>(serializedSearch);
  const [pendingSelfSearch, setPendingSelfSearch] = useState<string | null>(null);

  if (open !== prevOpen || initialFocalPersonId !== prevInitialFocalPersonId) {
    setPrevOpen(open);
    setPrevInitialFocalPersonId(initialFocalPersonId);
    setPrevObservedSearch(serializedSearch);
    setPendingSelfSearch(null);
    if (open) {
      onResetFeedback();
      onResetViewport();
      setConfig(resolveCurrentConfig({ searchParams, eligibleFocalIds, initialFocalPersonId }));
    }
  } else if (open && serializedSearch !== prevObservedSearch) {
    setPrevObservedSearch(serializedSearch);
    if (serializedSearch === pendingSelfSearch) {
      setPendingSelfSearch(null);
    } else {
      setPendingSelfSearch(null);
      setConfig(resolveCurrentConfig({ searchParams, eligibleFocalIds, initialFocalPersonId }));
    }
  }

  const latestConfigRef = useRef<WallPrintConfig>(config);
  const searchParamsRef = useRef<URLSearchParams | undefined>(searchParams);
  const setSearchParamsRef = useRef<SetURLSearchParams | undefined>(setSearchParams);

  useLayoutEffect(() => {
    latestConfigRef.current = config;
    searchParamsRef.current = searchParams;
    setSearchParamsRef.current = setSearchParams;
  }, [config, searchParams, setSearchParams]);

  const commitConfig = useCallback((updater: (prev: WallPrintConfig) => WallPrintConfig): void => {
    const nextConfig = updater(latestConfigRef.current);
    latestConfigRef.current = nextConfig;
    setConfig(nextConfig);
    const currentParams = searchParamsRef.current;
    const commitSearch = setSearchParamsRef.current;
    if (!commitSearch || !currentParams) {
      return;
    }
    const nextParams = applyWallPrintConfigToSearchParams(currentParams, nextConfig);
    if (nextParams !== currentParams) {
      searchParamsRef.current = nextParams;
      setPendingSelfSearch(nextParams.toString());
      commitSearch(nextParams, { replace: true });
    }
  }, []);

  const selectPreset = useCallback(
    (nextPreset: ArchivalWallPrintPreset): void => {
      const meta = getArchivalWallPrintPresetMeta(nextPreset);
      commitConfig((prev) => ({
        ...prev,
        preset: nextPreset,
        size: meta.recommendedSize,
        palette: meta.defaultPalette,
      }));
      onResetViewport();
      onResetFeedback();
    },
    [commitConfig, onResetViewport, onResetFeedback]
  );

  const selectPalette = useCallback(
    (nextPalette: ArchivalWallPrintPalette): void => {
      commitConfig((prev) => ({ ...prev, palette: nextPalette }));
      onResetFeedback();
    },
    [commitConfig, onResetFeedback]
  );

  const selectSize = useCallback(
    (nextSize: ArchivalWallPrintSize): void => {
      commitConfig((prev) => ({ ...prev, size: nextSize }));
      onResetFeedback();
    },
    [commitConfig, onResetFeedback]
  );

  const selectFocalPerson = useCallback(
    (nextId: string): void => {
      const safeId = nextId && eligibleFocalIds.has(nextId) ? nextId : '';
      commitConfig((prev) => ({ ...prev, focalPersonId: safeId }));
      onResetFeedback();
    },
    [commitConfig, eligibleFocalIds, onResetFeedback]
  );

  const togglePortraits = useCallback(
    (nextVal: boolean): void => {
      commitConfig((prev) => ({ ...prev, includePortraits: nextVal }));
    },
    [commitConfig]
  );

  const toggleEvents = useCallback(
    (nextVal: boolean): void => {
      commitConfig((prev) => ({ ...prev, includeEvents: nextVal }));
    },
    [commitConfig]
  );

  return {
    config,
    selectPreset,
    selectPalette,
    selectSize,
    selectFocalPerson,
    togglePortraits,
    toggleEvents,
  };
}
