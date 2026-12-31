import { sanitizeOgBookFormat } from '@kinloom/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStatusAnnouncement } from '../../components/StatusAnnouncer.js';
import type { UiBookPrebuiltResponse } from '../../lib/bookBackendModel.js';
import type {
  UiBookCachedRender,
  UiBookCompileProgress,
  UiBookCompileProgressStage,
  UiBookCompileResponse,
  UiBookDownloadFormat,
  UiBookMemberStatusResponse,
} from '../../lib/bookPublishingModel.js';
import { useBookPublishingContext } from './BookPublishingContext.js';
import {
  getFormatMeta,
  inferCachedFormat,
  resolveAvailableFormats,
  resolveInitialMemberFormat,
  resolveVolumePlanForFormat,
  shouldRefreshVolumePlanOnError,
  type VolumeArtifactLookup,
} from './bookDownloadHelpers.js';

export function useBookCompileStatusAnnouncement(params: {
  readonly compiling: boolean;
  readonly stage: UiBookCompileProgressStage | null;
  readonly stageMessage: string | null;
  readonly compileError: string | null;
  readonly selectedFormat: UiBookDownloadFormat;
}): string {
  const { compiling, stage, stageMessage, compileError, selectedFormat } = params;
  const { message, announce, clear } = useStatusAnnouncement();
  const wasCompilingRef = useRef<boolean>(false);
  const lastStageRef = useRef<UiBookCompileProgressStage | null>(null);

  useEffect(() => {
    if (compiling) {
      wasCompilingRef.current = true;
      if (stage && stage !== lastStageRef.current && stageMessage) {
        lastStageRef.current = stage;
        announce(stageMessage);
      }
      return;
    }
    if (wasCompilingRef.current) {
      wasCompilingRef.current = false;
      lastStageRef.current = null;
      if (compileError) {
        clear();
      } else {
        const formatMeta = getFormatMeta(selectedFormat);
        announce(`${formatMeta.label} ready to download.`);
      }
    }
  }, [compiling, stage, stageMessage, compileError, selectedFormat, announce, clear]);

  return message;
}

function isFormatAvailableForStatus(
  res: UiBookMemberStatusResponse,
  format: UiBookDownloadFormat,
  canCompile: boolean
): boolean {
  return resolveAvailableFormats(res, canCompile).some((f) => f.id === format);
}

function parseRequestedFormatFromSearch(search?: string): UiBookDownloadFormat | undefined {
  const effectiveSearch = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  if (!effectiveSearch) {
    return undefined;
  }
  return sanitizeOgBookFormat(new URLSearchParams(effectiveSearch).get('format'));
}

function isAuthError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false;
  }
  if ('status' in err) {
    const status = (err as { readonly status?: unknown }).status;
    if (status === 401 || status === 403) {
      return true;
    }
  }
  if ('code' in err) {
    const code = String((err as { readonly code?: unknown }).code ?? '');
    if (code === 'AUTH_REQUIRED' || code === 'UNAUTHORIZED' || code === 'FORBIDDEN') {
      return true;
    }
  }
  return false;
}

export function useBookDownloadController(locationSearch?: string) {
  const { client } = useBookPublishingContext();
  const canCompile = Boolean(client.compileMemberBook);
  const requestedFormat = parseRequestedFormatFromSearch(locationSearch);
  const [prebuilt, setPrebuilt] = useState<UiBookPrebuiltResponse | null>(null);
  const [status, setStatus] = useState<UiBookMemberStatusResponse | null>(null);
  const [authRequired, setAuthRequired] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formatSelection, setFormatSelection] = useState<{
    readonly requestedFormat: UiBookDownloadFormat | undefined;
    readonly format: UiBookDownloadFormat;
  } | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [compiling, setCompiling] = useState<boolean>(false);
  const [activeVolumeNumber, setActiveVolumeNumber] = useState<number | null>(null);
  const [compileProgress, setCompileProgress] = useState<UiBookCompileProgress | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [compiledByKey, setCompiledByKey] = useState<Record<string, UiBookCompileResponse>>({});
  const [compileError, setCompileError] = useState<string | null>(null);
  const [failedVolumeTitle, setFailedVolumeTitle] = useState<string | null>(null);

  const selectedFormat: UiBookDownloadFormat = (() => {
    if (status) {
      if (
        formatSelection &&
        formatSelection.requestedFormat === requestedFormat &&
        isFormatAvailableForStatus(status, formatSelection.format, canCompile)
      ) {
        return formatSelection.format;
      }
      if (requestedFormat && isFormatAvailableForStatus(status, requestedFormat, canCompile)) {
        return requestedFormat;
      }
      return resolveInitialMemberFormat(status);
    }
    if (formatSelection && formatSelection.requestedFormat === requestedFormat) {
      return formatSelection.format;
    }
    return requestedFormat ?? 'portrait-pdf';
  })();

  const loadMemberStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      setAuthRequired(false);
      try {
        const reqOpts = signal ? { signal } : {};
        let prebuiltErr: unknown = null;
        if (client.getPrebuiltManifest) {
          try {
            const prebuiltValue = await client.getPrebuiltManifest(reqOpts);
            if (signal?.aborted) {
              return;
            }
            if (prebuiltValue) {
              setPrebuilt(prebuiltValue);
              setStatus(null);
              return;
            }
          } catch (err) {
            if (signal?.aborted) {
              return;
            }
            prebuiltErr = err;
          }
        }
        setPrebuilt(null);

        let memberErr: unknown = null;
        if (client.getMemberStatus) {
          try {
            const memberValue = await client.getMemberStatus(reqOpts);
            if (signal?.aborted) {
              return;
            }
            if (memberValue) {
              setStatus(memberValue);
              return;
            }
          } catch (err) {
            if (signal?.aborted) {
              return;
            }
            memberErr = err;
          }
        }

        if (isAuthError(prebuiltErr) || isAuthError(memberErr)) {
          setStatus(null);
          setAuthRequired(true);
          return;
        }

        if (memberErr !== null) {
          setStatus(null);
          setLoadError(memberErr instanceof Error ? memberErr.message : 'Unable to check book availability.');
          return;
        }

        if (prebuiltErr !== null && !client.getMemberStatus) {
          setStatus(null);
          setLoadError(
            prebuiltErr instanceof Error ? prebuiltErr.message : 'Unable to check book availability.'
          );
          return;
        }

        setStatus(null);
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client]
  );

  const refreshMemberStatusSilently = useCallback(async (): Promise<void> => {
    if (!client.getMemberStatus) {
      return;
    }
    try {
      const res = await client.getMemberStatus({});
      if (res) {
        setStatus(res);
      }
    } catch {
      // Preserve existing status and volume cards if background resync fails.
    }
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    void loadMemberStatus(controller.signal);
    return (): void => {
      controller.abort();
    };
  }, [loadMemberStatus]);

  useEffect(() => {
    if (!compiling) {
      return;
    }
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return (): void => {
      window.clearInterval(timer);
    };
  }, [compiling]);

  const activeVolumePlan = resolveVolumePlanForFormat(status, selectedFormat, selectedBranchId);

  const compileKey = `${selectedFormat}::${selectedBranchId}`;
  const compiled = compiledByKey[compileKey] ?? null;

  const getVolumeArtifacts = useCallback<VolumeArtifactLookup>(
    (volNumber: number) => {
      const volKey = `${selectedFormat}::${selectedBranchId}::vol-${volNumber}`;
      const fresh = compiledByKey[volKey];
      if (fresh) {
        return {
          artifacts: fresh.artifacts,
          pageCount: fresh.report.counts.finalPageCount,
        };
      }
      const cached = status?.cached_renders_by_volume?.[volKey];
      if (cached) {
        return {
          artifacts: cached.artifacts,
          pageCount: cached.report.counts.finalPageCount,
        };
      }
      return null;
    },
    [compiledByKey, selectedBranchId, selectedFormat, status]
  );

  const handleCompile = useCallback(async (): Promise<void> => {
    if (!client.compileMemberBook) {
      return;
    }
    setCompiling(true);
    setActiveVolumeNumber(null);
    setCompileError(null);
    setFailedVolumeTitle(null);
    setCompileProgress({
      stage: 'checking_cache',
      percent: 5,
      message: 'Preparing your book…',
    });
    try {
      const res = await client.compileMemberBook(
        {
          format: selectedFormat,
          ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
        },
        {
          onProgress: (evt) => {
            setCompileProgress(evt);
          },
        }
      );
      if ((res.total_volumes ?? 1) > 1 && res.volume_number) {
        const volKey = `${selectedFormat}::${selectedBranchId}::vol-${res.volume_number}`;
        setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
        void refreshMemberStatusSilently();
      } else {
        setCompiledByKey((prev) => ({ ...prev, [compileKey]: res }));
      }
    } catch (err) {
      setCompileError(err instanceof Error ? err.message : 'Could not generate the family book.');
      if (shouldRefreshVolumePlanOnError(err)) {
        void refreshMemberStatusSilently();
      }
    } finally {
      setCompiling(false);
      setCompileProgress(null);
    }
  }, [client, compileKey, refreshMemberStatusSilently, selectedBranchId, selectedFormat]);

  const handleCompileVolume = useCallback(
    async (volumeNumber: number): Promise<void> => {
      if (!client.compileMemberBook) {
        return;
      }
      const plannedTitle =
        activeVolumePlan?.volumes.find((v) => v.volume_number === volumeNumber)?.title ??
        `Volume ${volumeNumber}`;
      setCompiling(true);
      setActiveVolumeNumber(volumeNumber);
      setCompileError(null);
      setFailedVolumeTitle(null);
      setCompileProgress({
        stage: 'checking_cache',
        percent: 5,
        message: `Preparing ${plannedTitle}…`,
      });
      try {
        const res = await client.compileMemberBook(
          {
            format: selectedFormat,
            ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
            volumeNumber,
          },
          {
            onProgress: (evt) => {
              setCompileProgress(evt);
            },
          }
        );
        const volKey = `${selectedFormat}::${selectedBranchId}::vol-${volumeNumber}`;
        setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
        if (
          res.total_volumes !== undefined &&
          activeVolumePlan &&
          res.total_volumes !== activeVolumePlan.total_volumes
        ) {
          void refreshMemberStatusSilently();
        }
      } catch (err) {
        setFailedVolumeTitle(plannedTitle);
        setCompileError(err instanceof Error ? err.message : `Could not generate ${plannedTitle}.`);
        if (shouldRefreshVolumePlanOnError(err)) {
          void refreshMemberStatusSilently();
        }
      } finally {
        setCompiling(false);
        setActiveVolumeNumber(null);
        setCompileProgress(null);
      }
    },
    [activeVolumePlan, client, refreshMemberStatusSilently, selectedBranchId, selectedFormat]
  );

  const handleCompileAllVolumes = useCallback(async (): Promise<void> => {
    const compileFn = client.compileMemberBook;
    if (!compileFn || !activeVolumePlan) {
      return;
    }
    const pendingVolumes = activeVolumePlan.volumes.filter((v) => !getVolumeArtifacts(v.volume_number));
    const queue = pendingVolumes.length > 0 ? pendingVolumes : activeVolumePlan.volumes;
    let currentVolumeTitle: string | null = null;
    let planMismatchDetected = false;

    const compileSequentially = async (idx: number): Promise<void> => {
      const vol = queue[idx];
      if (!vol) {
        return;
      }
      currentVolumeTitle = vol.title;
      setActiveVolumeNumber(vol.volume_number);
      setElapsedSeconds(0);
      setCompileProgress({
        stage: 'checking_cache',
        percent: 5,
        message: `${vol.title} · Checking archive…`,
      });
      const res = await compileFn(
        {
          format: selectedFormat,
          ...(selectedBranchId ? { branchId: selectedBranchId } : {}),
          volumeNumber: vol.volume_number,
        },
        {
          onProgress: (evt) => {
            setCompileProgress(evt);
          },
        }
      );
      if (res.total_volumes !== undefined && res.total_volumes !== activeVolumePlan.total_volumes) {
        planMismatchDetected = true;
      }
      const volKey = `${selectedFormat}::${selectedBranchId}::vol-${vol.volume_number}`;
      setCompiledByKey((prev) => ({ ...prev, [volKey]: res }));
      if (planMismatchDetected) {
        return;
      }
      await compileSequentially(idx + 1);
    };

    setCompiling(true);
    setCompileError(null);
    setFailedVolumeTitle(null);
    try {
      await compileSequentially(0);
      if (planMismatchDetected) {
        void refreshMemberStatusSilently();
      }
    } catch (err) {
      setFailedVolumeTitle(currentVolumeTitle);
      setCompileError(err instanceof Error ? err.message : 'Could not complete the volume set.');
      if (shouldRefreshVolumePlanOnError(err)) {
        void refreshMemberStatusSilently();
      }
    } finally {
      setCompiling(false);
      setActiveVolumeNumber(null);
      setCompileProgress(null);
    }
  }, [
    activeVolumePlan,
    client,
    getVolumeArtifacts,
    refreshMemberStatusSilently,
    selectedBranchId,
    selectedFormat,
  ]);

  const cachedForSelectedFormat: UiBookCachedRender | null = (() => {
    if (selectedBranchId !== '' || !status) {
      return null;
    }
    const fromMap = status.cached_renders_by_format?.[selectedFormat];
    if (fromMap) {
      return fromMap;
    }
    if (status.cached_render && inferCachedFormat(status.cached_render) === selectedFormat) {
      return status.cached_render;
    }
    return null;
  })();

  const activeArtifacts = compiled?.artifacts ?? cachedForSelectedFormat?.artifacts ?? null;
  const isExactCompiledCount = Boolean(compiled || cachedForSelectedFormat);
  const isArtifactsUpToDate = Boolean(
    activeArtifacts &&
      (compiled !== null ||
        (cachedForSelectedFormat?.up_to_date !== false && status?.content_changed !== true))
  );
  const activePageCount =
    compiled?.report.counts.finalPageCount ??
    cachedForSelectedFormat?.report.counts.finalPageCount ??
    activeVolumePlan?.total_estimated_pages ??
    status?.readiness?.estimated_pages ??
    null;

  return {
    prebuilt,
    status,
    authRequired,
    loading,
    loadError,
    selectedFormat,
    selectedBranchId,
    activeVolumePlan,
    canCompile,
    compiling,
    activeVolumeNumber,
    compileProgress,
    elapsedSeconds,
    compileError,
    failedVolumeTitle,
    activeArtifacts,
    activePageCount,
    isExactCompiledCount,
    isArtifactsUpToDate,
    getVolumeArtifacts,
    selectFormat: (format: UiBookDownloadFormat) => {
      setFormatSelection({ requestedFormat, format });
      setCompileError(null);
      setFailedVolumeTitle(null);
    },
    selectBranch: (branchId: string) => {
      setSelectedBranchId(branchId);
      setCompileError(null);
      setFailedVolumeTitle(null);
    },
    handleCompile,
    handleCompileVolume,
    handleCompileAllVolumes,
  };
}
