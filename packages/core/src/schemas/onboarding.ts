import { z } from 'zod';
import { isSafeInternalRoute } from '../onboardingHelpers.js';

export {
  applyOnboardingPatch,
  type ChecklistVisibility,
  createDefaultOnboardingSessionResponse,
  createDefaultUserOnboardingState,
  isSafeInternalRoute,
  type OnboardingCapabilitiesLike,
  type OnboardingRole,
  type OnboardingSessionLike,
  type OnboardingSessionResponse,
  resolveOnboardingRole,
  toOnboardingSessionResponse,
  type UpdateOnboardingStateRequest,
  type UserOnboardingState,
} from '../onboardingHelpers.js';

export const OnboardingRoleSchema = z.enum(['viewer', 'editor', 'admin']);

/**
 * Discriminated visibility state for the inline onboarding checklist.
 */
export const ChecklistVisibilitySchema = z.enum(['open', 'collapsed', 'dismissed']);

export const OnboardingStepIdSchema = z.string().trim().min(1).max(120);

export const KinloomOnboardingStepSchema = z
  .object({
    id: OnboardingStepIdSchema,
    title: z.string().trim().min(1).max(100),
    description: z.string().trim().min(1).max(280),
    minRole: OnboardingRoleSchema.optional(),
    roles: z.array(OnboardingRoleSchema).min(1).optional(),
    order: z.number().finite().optional(),
    targetRoute: z
      .string()
      .trim()
      .min(1)
      .refine(isSafeInternalRoute, 'targetRoute must be a safe internal path starting with "/".')
      .optional(),
    tutorialChapterId: z.string().trim().min(1).max(120).optional(),
  })
  .strict();
export type KinloomOnboardingStepMetadata = z.infer<typeof KinloomOnboardingStepSchema>;

/**
 * Shared persisted progress record unifying onboarding steps (#54) and tutorial chapters (#53).
 */
export const UserOnboardingStateSchema = z.object({
  schema_version: z.number().int().positive().default(1),
  checklist_visibility: ChecklistVisibilitySchema.default('collapsed'),
  completed_step_ids: z.array(OnboardingStepIdSchema).default([]),
  skipped_step_ids: z.array(OnboardingStepIdSchema).default([]),
  completed_chapter_ids: z.array(OnboardingStepIdSchema).default([]),
  tutorial_modal_dismissed_at: z.string().min(1).nullable().default(null),
  checklist_dismissed_at: z.string().min(1).nullable().default(null),
  last_seen_version: z.string().min(1).max(64).nullable().default(null),
  updated_at: z.string().min(1).nullable().default(null),
});

export const OnboardingSessionResponseSchema = z.object({
  state: UserOnboardingStateSchema,
  is_first_login: z.boolean(),
  should_auto_open_tutorial_modal: z.boolean(),
});

export const UpdateOnboardingStateRequestSchema = z
  .object({
    checklist_visibility: ChecklistVisibilitySchema.optional(),
    complete_step_ids: z.array(OnboardingStepIdSchema).max(50).optional(),
    skip_step_ids: z.array(OnboardingStepIdSchema).max(50).optional(),
    complete_chapter_ids: z.array(OnboardingStepIdSchema).max(50).optional(),
    dismiss_tutorial_modal: z.boolean().optional(),
    dismiss_checklist: z.boolean().optional(),
    reset_progress: z.boolean().optional(),
    last_seen_version: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
