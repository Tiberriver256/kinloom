import type { AdminDiagnosticsReport } from '@kinloom/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { copyToClipboard } from '../../components/shareHelpers.js';
import {
  buildGitHubBugReportUrl,
  type ClientEnvironmentSnapshot,
  formatDiagnosticsMarkdown,
  mergePluginDiagnostics,
  type UiPluginDiagnosticInput,
} from '../../lib/adminDiagnostics.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import {
  type CopyFeedbackState,
  collectClientEnvironment,
  summarizeUiPluginHooks,
} from './SystemDiagnosticsCards.js';
import { buildKeyedRecentErrors } from './SystemDiagnosticsTables.js';

export function useSystemDiagnosticsState(
  report: AdminDiagnosticsReport | null,
  maxIssueUrlLength: number | undefined
) {
  const { plugins: uiPlugins } = useKinloomPlugins();
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedbackState>({ kind: 'idle' });
  const [copiedSha, setCopiedSha] = useState<boolean>(false);
  const lastAnnouncementRef = useRef<string>('');
  const resetTimerRef = useRef<number | null>(null);
  const shaTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (typeof window !== 'undefined') {
        if (resetTimerRef.current !== null) {
          window.clearTimeout(resetTimerRef.current);
          resetTimerRef.current = null;
        }
        if (shaTimerRef.current !== null) {
          window.clearTimeout(shaTimerRef.current);
          shaTimerRef.current = null;
        }
      }
    };
  }, []);

  const clientEnv = useMemo<ClientEnvironmentSnapshot>(() => collectClientEnvironment(), []);

  const uiPluginInputs = useMemo<readonly UiPluginDiagnosticInput[]>(
    () =>
      uiPlugins.map((plugin) => ({
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        status: plugin.status,
        routeCount: plugin.routes?.length ?? 0,
        hooks: summarizeUiPluginHooks(plugin),
      })),
    [uiPlugins]
  );

  const mergedPlugins = useMemo(
    () => mergePluginDiagnostics(report?.plugins ?? [], uiPluginInputs),
    [report, uiPluginInputs]
  );

  const keyedRecentErrors = useMemo(() => buildKeyedRecentErrors(report?.recent_errors ?? []), [report]);

  const markdownBundle = useMemo(
    () =>
      report
        ? formatDiagnosticsMarkdown({
            report,
            client: clientEnv,
            mergedPlugins,
          })
        : '',
    [report, clientEnv, mergedPlugins]
  );

  const bugReportLink = useMemo(
    () =>
      report
        ? buildGitHubBugReportUrl({
            report,
            client: clientEnv,
            markdown: markdownBundle,
            maxUrlLength: maxIssueUrlLength,
          })
        : null,
    [report, clientEnv, markdownBundle, maxIssueUrlLength]
  );

  const announceCopy = (ok: boolean): void => {
    if (!mountedRef.current) {
      return;
    }
    if (resetTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(resetTimerRef.current);
    }
    const baseMessage = ok ? 'Copied' : 'Copy failed';
    // Append a no-break space on repeated identical announcements so VoiceOver announces repeat clicks.
    const message = lastAnnouncementRef.current === baseMessage ? `${baseMessage}\u00A0` : baseMessage;
    lastAnnouncementRef.current = message;
    setCopyFeedback(ok ? { kind: 'success', message } : { kind: 'error', message });
    if (typeof window !== 'undefined') {
      resetTimerRef.current = window.setTimeout(() => {
        resetTimerRef.current = null;
        if (mountedRef.current) {
          setCopyFeedback({ kind: 'idle' });
        }
      }, 2500);
    }
  };

  const handleCopyMarkdown = async (): Promise<void> => {
    if (!markdownBundle) {
      return;
    }
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) {
      announceCopy(false);
      return;
    }
    try {
      await clipboard.writeText(markdownBundle);
      announceCopy(true);
    } catch {
      announceCopy(false);
    }
  };

  const handleCopyCommitSha = (sha: string): void => {
    void copyToClipboard(sha).then((ok) => {
      if (!mountedRef.current || !ok) {
        return;
      }
      setCopiedSha(true);
      if (typeof window !== 'undefined') {
        if (shaTimerRef.current !== null) {
          window.clearTimeout(shaTimerRef.current);
        }
        shaTimerRef.current = window.setTimeout(() => {
          shaTimerRef.current = null;
          if (mountedRef.current) {
            setCopiedSha(false);
          }
        }, 2000);
      }
    });
  };

  return {
    clientEnv,
    mergedPlugins,
    keyedRecentErrors,
    markdownBundle,
    bugReportLink,
    copyFeedback,
    copiedSha,
    handleCopyMarkdown,
    handleCopyCommitSha,
  };
}
