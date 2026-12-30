import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useManagedTimeout } from '../../hooks/useTransientFlag.js';
import {
  BOOK_PUBLISHING_SERVER_PLUGIN_ID,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  type UiBookCompileResponse,
  type UiBookEstimateResponse,
  type UiBookPrintJob,
  type UiBookStatusResponse,
} from '../../lib/bookPublishingModel.js';
import {
  clearFieldError,
  clearFieldErrors,
  type FieldErrorMap,
  focusFirstInvalidControl,
} from '../../lib/formValidation.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { useBookPublishingContext } from './BookPublishingContext.js';
import {
  type ActionFeedback,
  applyCompileResultToStatus,
  type BookPublishingFieldKey,
  type BookSpecFormState,
  buildCompilePayload,
  computeSpecMatchesCompiled,
  hydrateFromStatusResponse,
  INITIAL_SHIPPING_FORM,
  INITIAL_SPEC_FORM,
  type ShippingFormState,
  validateCompilePreconditions,
  validateEstimatePreconditions,
  validateSubmitJobPreconditions,
} from './bookPublishingAdminState.js';
import { computeLivePrepressMetrics } from './prepressPreview.js';

const EMPTY_FIELD_ERRORS: FieldErrorMap<BookPublishingFieldKey> = {};

const SHIPPING_PATCH_FIELD_KEYS: ReadonlySet<BookPublishingFieldKey> = new Set([
  'recipientName',
  'street1',
  'city',
  'postalCode',
  'countryCode',
  'phoneNumber',
  'confirmProductionOrder',
]);

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function useBookPublishingAdmin() {
  const { client } = useBookPublishingContext();
  const { subscribePluginSettings } = useKinloomPlugins();

  const [status, setStatus] = useState<UiBookStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [endpointDisabled, setEndpointDisabled] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [specForm, setSpecForm] = useState<BookSpecFormState>(INITIAL_SPEC_FORM);
  const [shippingForm, setShippingForm] = useState<ShippingFormState>(INITIAL_SHIPPING_FORM);

  const [compiled, setCompiled] = useState<UiBookCompileResponse | null>(null);
  const [compiling, setCompiling] = useState<boolean>(false);
  const [estimate, setEstimate] = useState<UiBookEstimateResponse | null>(null);
  const [estimateStale, setEstimateStale] = useState<boolean>(false);
  const [estimating, setEstimating] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [jobs, setJobs] = useState<readonly UiBookPrintJob[]>([]);
  const [refreshingJobId, setRefreshingJobId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback>({ kind: 'idle' });
  const [fieldErrors, setFieldErrors] = useState<FieldErrorMap<BookPublishingFieldKey>>(EMPTY_FIELD_ERRORS);
  const panelRef = useRef<HTMLElement | null>(null);
  const invalidFocusTimer = useManagedTimeout();

  const scheduleInvalidFocus = useCallback((): void => {
    invalidFocusTimer.schedule(() => {
      focusFirstInvalidControl(panelRef.current);
    }, 0);
  }, [invalidFocusTimer]);

  const updateSpec = useCallback((patch: Partial<BookSpecFormState>): void => {
    setSpecForm((prev) => ({ ...prev, ...patch }));
    if (Object.keys(patch).length > 0) {
      setEstimateStale(true);
    }
    if ('confirmPrivateLiving' in patch || 'edition' in patch) {
      setFieldErrors((prev) => clearFieldError(prev, 'confirmPrivateLiving'));
    }
  }, []);

  const updateShipping = useCallback((patch: Partial<ShippingFormState>): void => {
    setShippingForm((prev) => ({ ...prev, ...patch }));
    const patchKeys = Object.keys(patch);
    if (patchKeys.some((key) => key !== 'confirmProductionOrder')) {
      setEstimateStale(true);
    }
    const keysToClear = (patchKeys as BookPublishingFieldKey[]).filter((key) =>
      SHIPPING_PATCH_FIELD_KEYS.has(key)
    );
    if (keysToClear.length > 0) {
      setFieldErrors((prev) => clearFieldErrors(prev, keysToClear));
    }
  }, []);

  const loadStatus = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setLoadError(null);
      try {
        const result = await client.getStatus(signal ? { signal } : {});
        if (signal?.aborted) {
          return;
        }
        if (result === null) {
          setEndpointDisabled(true);
          setStatus(null);
          return;
        }
        setEndpointDisabled(false);
        setStatus(result);
        setSpecForm((prev) => hydrateFromStatusResponse(result, prev).nextSpec);
        if (result.cached_render) {
          setCompiled(hydrateFromStatusResponse(result, INITIAL_SPEC_FORM).nextCompiled);
        }
        setShippingForm((prev) => ({ ...prev, shippingLevel: result.defaults.shipping_level }));
        setJobs(result.jobs);
      } catch (err) {
        if (!signal?.aborted) {
          setLoadError(formatErrorMessage(err));
        }
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadStatus]);

  useEffect(() => {
    return subscribePluginSettings(BOOK_PUBLISHING_SERVER_PLUGIN_ID, (evt) => {
      if (evt.source === 'plugin-settings-section') {
        void loadStatus();
      }
    });
  }, [subscribePluginSettings, loadStatus]);

  const isProductionMode = status?.publisher_provider === 'lulu' && status?.environment === 'production';
  const archiveContentChanged = status?.content_changed === true;
  const specMatchesCompiled = computeSpecMatchesCompiled(compiled, specForm);
  const isCachedRenderUpToDate = Boolean(compiled && !archiveContentChanged && specMatchesCompiled);

  const livePrepress = useMemo(
    () =>
      computeLivePrepressMetrics({
        trimPreset: specForm.trimPreset,
        binding: specForm.binding,
        paperStock: specForm.paperStock,
        edition: specForm.edition,
        includeLiving: specForm.edition === 'private' ? specForm.confirmPrivateLiving : false,
        branchId: specForm.branchId,
        status,
        exactCompiledPages: specMatchesCompiled ? compiled?.report.counts.finalPageCount : null,
        exactCompiledSpineIn: specMatchesCompiled ? compiled?.report.coverDimensions.spineWidthIn : null,
      }),
    [specForm, status, specMatchesCompiled, compiled]
  );

  const handleCompile = async (): Promise<void> => {
    if (compiling) {
      return;
    }
    const check = validateCompilePreconditions(specForm);
    if (!check.ok) {
      setFieldErrors(check.fieldErrors);
      setFeedback({ kind: 'error', message: check.error });
      scheduleInvalidFocus();
      return;
    }
    setFieldErrors(EMPTY_FIELD_ERRORS);
    setFeedback({ kind: 'idle' });
    setCompiling(true);
    try {
      const result = await client.compileBook(buildCompilePayload(specForm));
      setCompiled(result);
      setStatus((prev) => applyCompileResultToStatus(prev, result, specForm));
      setFeedback({
        kind: 'success',
        message: result.cached
          ? `Loaded cached ${result.report.counts.finalPageCount}-page ${result.report.edition} hardcover book PDFs (content unchanged).`
          : `Compiled ${result.report.counts.finalPageCount}-page ${result.report.edition} hardcover book PDFs.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: formatErrorMessage(err) });
    } finally {
      setCompiling(false);
    }
  };

  const handleEstimate = async (): Promise<void> => {
    if (estimating) {
      return;
    }
    const check = validateEstimatePreconditions(shippingForm);
    if (!check.ok) {
      setFieldErrors(check.fieldErrors);
      setFeedback({ kind: 'error', message: check.error });
      scheduleInvalidFocus();
      return;
    }
    setFieldErrors(EMPTY_FIELD_ERRORS);
    setFeedback({ kind: 'idle' });
    setEstimating(true);
    try {
      const result = await client.estimateCost({
        trimPreset: specForm.trimPreset,
        binding: specForm.binding,
        paperStock: specForm.paperStock,
        interiorPageCount: livePrepress.estimatedPages,
        quantity: shippingForm.quantity,
        shippingLevel: shippingForm.shippingLevel,
        shippingAddress: check.address,
      });
      setEstimate(result);
      setEstimateStale(false);
      setFeedback({
        kind: 'success',
        message: `Estimated total: ${formatBookCurrencyCents(result.quote.totalCostCents, result.quote.currency)} (${result.quote.providerSku}).`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: formatErrorMessage(err) });
    } finally {
      setEstimating(false);
    }
  };

  const handleSubmitJob = async (): Promise<void> => {
    if (submitting) {
      return;
    }
    const check = validateSubmitJobPreconditions(specForm, shippingForm, isProductionMode);
    if (!check.ok) {
      setFieldErrors(check.fieldErrors);
      setFeedback({ kind: 'error', message: check.error });
      scheduleInvalidFocus();
      return;
    }
    setFieldErrors(EMPTY_FIELD_ERRORS);
    setFeedback({ kind: 'idle' });
    setSubmitting(true);
    try {
      const result = await client.submitPrintJob({
        ...buildCompilePayload(specForm),
        quantity: shippingForm.quantity,
        shippingLevel: shippingForm.shippingLevel,
        shippingAddress: check.address,
        confirmProduction: isProductionMode ? shippingForm.confirmProductionOrder : false,
      });
      setJobs((prev) => [result.job, ...prev.filter((j) => j.jobId !== result.job.jobId)]);
      setFeedback({
        kind: 'success',
        message: `Submitted print job ${result.job.jobId} (${formatBookJobStatusLabel(result.job.status)}).`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', message: formatErrorMessage(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshJob = async (jobId: string): Promise<void> => {
    setRefreshingJobId(jobId);
    try {
      const updated = await client.getJobStatus(jobId);
      setJobs((prev) => prev.map((j) => (j.jobId === jobId ? updated : j)));
    } catch (err) {
      setFeedback({ kind: 'error', message: formatErrorMessage(err) });
    } finally {
      setRefreshingJobId(null);
    }
  };

  return {
    status,
    loading,
    endpointDisabled,
    loadError,
    specForm,
    shippingForm,
    compiled,
    compiling,
    estimate,
    estimateStale,
    estimating,
    submitting,
    jobs,
    refreshingJobId,
    feedback,
    fieldErrors,
    panelRef,
    isProductionMode,
    archiveContentChanged,
    isCachedRenderUpToDate,
    livePrepress,
    updateSpec,
    updateShipping,
    loadStatus,
    handleCompile,
    handleEstimate,
    handleSubmitJob,
    handleRefreshJob,
  };
}
