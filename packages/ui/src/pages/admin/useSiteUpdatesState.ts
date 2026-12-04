import type {
  AdminSiteUpdatesResponse,
  ApplySiteUpdateRequest,
  AutoUpdateMode,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  SiteUpdateRunRecord,
  UpdateSiteUpdatePolicyRequest,
} from '@kinloom/core';
import { useEffect, useRef, useState } from 'react';
import { copyToClipboard } from '../../components/shareHelpers.js';

export type SiteUpdatesBusyAction = 'check' | 'policy' | 'apply' | 'rollback' | null;

export interface UseSiteUpdatesStateOptions {
  readonly updates: AdminSiteUpdatesResponse | null;
  readonly onCheckUpdates: () => Promise<void>;
  readonly onUpdatePolicy: (input: UpdateSiteUpdatePolicyRequest) => Promise<void>;
  readonly onApplyUpdate: (input: ApplySiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
  readonly onRollbackUpdate: (input: RollbackSiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
}

function isPolicyDirty(
  updates: AdminSiteUpdatesResponse | null,
  policyMode: AutoUpdateMode,
  autoBackup: boolean,
  autoRollback: boolean
): boolean {
  if (!updates) {
    return false;
  }
  return (
    policyMode !== updates.policy.mode ||
    autoBackup !== updates.policy.auto_backup_before_update ||
    autoRollback !== updates.policy.auto_rollback_on_health_failure
  );
}

function canApplyRelease(
  updates: AdminSiteUpdatesResponse | null,
  confirmMajor: boolean,
  busyAction: SiteUpdatesBusyAction
): boolean {
  const release = updates?.available_release ?? null;
  if (!updates?.supports_live_apply || !release || busyAction !== null) {
    return false;
  }
  if (updates.preflight_checks.some((c) => c.status === 'fail')) {
    return false;
  }
  return release.bump_kind !== 'major' || confirmMajor;
}

export function useSiteUpdatesState({
  updates,
  onCheckUpdates,
  onUpdatePolicy,
  onApplyUpdate,
  onRollbackUpdate,
}: UseSiteUpdatesStateOptions) {
  const [busyAction, setBusyAction] = useState<SiteUpdatesBusyAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [policySavedNotice, setPolicySavedNotice] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<SiteUpdateRunRecord | null>(null);
  const [copiedIdKey, setCopiedIdKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [createBackup, setCreateBackup] = useState(true);
  const [confirmMajor, setConfirmMajor] = useState(false);

  const [policyMode, setPolicyMode] = useState<AutoUpdateMode>(updates?.policy.mode ?? 'patch_only');
  const [autoBackup, setAutoBackup] = useState<boolean>(updates?.policy.auto_backup_before_update ?? true);
  const [autoRollback, setAutoRollback] = useState<boolean>(
    updates?.policy.auto_rollback_on_health_failure ?? true
  );

  const [pendingRollbackId, setPendingRollbackId] = useState<string | null>(null);
  const [restoreDataSnapshot, setRestoreDataSnapshot] = useState(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!updates) return;
    setPolicyMode(updates.policy.mode);
    setAutoBackup(updates.policy.auto_backup_before_update);
    setAutoRollback(updates.policy.auto_rollback_on_health_failure);
  }, [
    updates?.policy.mode,
    updates?.policy.auto_backup_before_update,
    updates?.policy.auto_rollback_on_health_failure,
    updates,
  ]);

  const handleCopyIdentifier = (key: string, value: string): void => {
    void copyToClipboard(value).then((ok) => {
      if (!ok) {
        return;
      }
      setCopiedIdKey(key);
      if (typeof window !== 'undefined') {
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedIdKey((curr) => (curr === key ? null : curr));
        }, 2000);
      }
    });
  };

  const runAction = async (
    action: Exclude<SiteUpdatesBusyAction, null>,
    clearPolicyNotice: boolean,
    fn: () => Promise<void>
  ): Promise<void> => {
    setBusyAction(action);
    setActionError(null);
    if (clearPolicyNotice) {
      setPolicySavedNotice(null);
    }
    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheck = async (): Promise<void> => {
    await runAction('check', true, onCheckUpdates);
  };

  const handleSavePolicy = async (): Promise<void> => {
    await runAction('policy', true, async () => {
      await onUpdatePolicy({
        mode: policyMode,
        channel: updates?.policy.channel ?? 'stable',
        auto_backup_before_update: autoBackup,
        auto_rollback_on_health_failure: autoRollback,
        maintenance_window_utc: updates?.policy.maintenance_window_utc ?? '03:00-05:00',
      });
      setPolicySavedNotice('Update preferences saved.');
    });
  };

  const handleApply = async (): Promise<void> => {
    const release = updates?.available_release;
    if (!release) return;
    await runAction('apply', true, async () => {
      const result = await onApplyUpdate({
        target_version: release.version,
        create_backup: createBackup,
        confirm_major_upgrade: confirmMajor,
      });
      setLastRun(result.run);
      setConfirmMajor(false);
    });
  };

  const handleConfirmRollback = async (checkpointId: string): Promise<void> => {
    await runAction('rollback', false, async () => {
      const result = await onRollbackUpdate({
        checkpoint_id: checkpointId,
        restore_data_snapshot: restoreDataSnapshot,
      });
      setLastRun(result.run);
      setPendingRollbackId(null);
      setRestoreDataSnapshot(false);
    });
  };

  return {
    busyAction,
    actionError,
    policySavedNotice,
    setPolicySavedNotice,
    displayRun: lastRun ?? updates?.recent_runs[0] ?? null,
    copiedIdKey,
    createBackup,
    setCreateBackup,
    confirmMajor,
    setConfirmMajor,
    policyMode,
    setPolicyMode,
    autoBackup,
    setAutoBackup,
    autoRollback,
    setAutoRollback,
    pendingRollbackId,
    setPendingRollbackId,
    restoreDataSnapshot,
    setRestoreDataSnapshot,
    policyDirty: isPolicyDirty(updates, policyMode, autoBackup, autoRollback),
    canClickApply: canApplyRelease(updates, confirmMajor, busyAction),
    handleCopyIdentifier,
    handleCheck,
    handleSavePolicy,
    handleApply,
    handleConfirmRollback,
  };
}
