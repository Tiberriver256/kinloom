import type { ChecklistVisibility, OnboardingRole, UserOnboardingState } from '@kinloom/core';

export const ONBOARDING_STORAGE_KEY_PREFIX = 'kinloom.onboarding.v1:';

export type OnboardingClientSignal =
  | 'tree_focus'
  | 'person_visit'
  | 'map_or_time_interact'
  | 'tutorial_open'
  | 'entity_saved'
  | 'source_read'
  | 'media_uploaded'
  | 'changes_visit'
  | 'admin_diagnostics_healthy'
  | 'admin_invite_created'
  | 'admin_settings_or_token_saved';

const SIGNAL_TO_CORE_STEP_BY_ROLE: Readonly<
  Record<OnboardingRole, Partial<Record<OnboardingClientSignal, string>>>
> = {
  viewer: {
    tree_focus: 'core:viewer:open-tree',
    person_visit: 'core:viewer:read-dossier',
    map_or_time_interact: 'core:viewer:explore-map-time',
    tutorial_open: 'core:viewer:open-tutorials',
  },
  editor: {
    entity_saved: 'core:editor:first-person-or-edit',
    source_read: 'core:editor:cite-source',
    media_uploaded: 'core:editor:upload-scan',
    changes_visit: 'core:editor:review-changes',
  },
  admin: {
    admin_diagnostics_healthy: 'core:admin:verify-diagnostics',
    admin_invite_created: 'core:admin:create-invite',
    admin_settings_or_token_saved: 'core:admin:configure-plugins-backups',
  },
};

export function resolveOnboardingSignalStepId(
  signal: OnboardingClientSignal,
  role: OnboardingRole
): string | null {
  return SIGNAL_TO_CORE_STEP_BY_ROLE[role][signal] ?? null;
}

export function buildOnboardingStorageKey(origin: string): string {
  const normalized = origin.trim() || 'default';
  return `${ONBOARDING_STORAGE_KEY_PREFIX}${normalized}`;
}

function parseOnboardingStepIdList(value: unknown): string[] | null {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      return null;
    }
    const trimmed = item.trim();
    if (trimmed.length < 1 || trimmed.length > 120) {
      return null;
    }
    out.push(trimmed);
  }
  return out;
}

function parseNullableNonEmptyString(
  value: unknown,
  maxLen?: number
): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== 'string' || value.length < 1) {
    return { ok: false };
  }
  if (maxLen !== undefined && value.length > maxLen) {
    return { ok: false };
  }
  return { ok: true, value };
}

export function parseUserOnboardingStateValue(raw: unknown): UserOnboardingState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;

  let schemaVersion = 1;
  if (obj['schema_version'] !== undefined) {
    const v = obj['schema_version'];
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
      return null;
    }
    schemaVersion = v;
  }

  let checklistVisibility: ChecklistVisibility = 'collapsed';
  if (obj['checklist_visibility'] !== undefined) {
    const v = obj['checklist_visibility'];
    if (v !== 'open' && v !== 'collapsed' && v !== 'dismissed') {
      return null;
    }
    checklistVisibility = v;
  }

  const completedStepIds = parseOnboardingStepIdList(obj['completed_step_ids']);
  if (completedStepIds === null) {
    return null;
  }
  const skippedStepIds = parseOnboardingStepIdList(obj['skipped_step_ids']);
  if (skippedStepIds === null) {
    return null;
  }
  const completedChapterIds = parseOnboardingStepIdList(obj['completed_chapter_ids']);
  if (completedChapterIds === null) {
    return null;
  }

  const tutorialModalDismissedAt = parseNullableNonEmptyString(obj['tutorial_modal_dismissed_at']);
  if (!tutorialModalDismissedAt.ok) {
    return null;
  }
  const checklistDismissedAt = parseNullableNonEmptyString(obj['checklist_dismissed_at']);
  if (!checklistDismissedAt.ok) {
    return null;
  }
  const lastSeenVersion = parseNullableNonEmptyString(obj['last_seen_version'], 64);
  if (!lastSeenVersion.ok) {
    return null;
  }
  const updatedAt = parseNullableNonEmptyString(obj['updated_at']);
  if (!updatedAt.ok) {
    return null;
  }

  return {
    schema_version: schemaVersion,
    checklist_visibility: checklistVisibility,
    completed_step_ids: completedStepIds,
    skipped_step_ids: skippedStepIds,
    completed_chapter_ids: completedChapterIds,
    tutorial_modal_dismissed_at: tutorialModalDismissedAt.value,
    checklist_dismissed_at: checklistDismissedAt.value,
    last_seen_version: lastSeenVersion.value,
    updated_at: updatedAt.value,
  };
}

export function parseStoredOnboardingState(raw: string | null): UserOnboardingState | null {
  if (!raw) {
    return null;
  }
  try {
    const parsedJson: unknown = JSON.parse(raw);
    return parseUserOnboardingStateValue(parsedJson);
  } catch {
    return null;
  }
}
