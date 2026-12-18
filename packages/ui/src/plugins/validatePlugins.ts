import {
  type EntityType,
  type KinloomTutorialChapter,
  type KinloomTutorialChapterInput,
  type KinloomTutorialStep,
  namespaceAgentToolName,
  type OnboardingRole,
  type PluginDocumentation,
  type TutorialStepMedia,
  type TutorialTargetAction,
} from '@kinloom/core';
import type {
  EntityCreateFormEntry,
  EntityEditFormEntry,
} from '../components/wiki/entityForms/fieldTypes.js';
import type {
  KinloomMediaRenderer,
  KinloomOnboardingContext,
  KinloomOnboardingStep,
  KinloomTutorialContext,
  KinloomUiPlugin,
  KinloomUiPluginRoute,
} from './types.js';

export type CompiledKinloomOnboardingStep = KinloomOnboardingStep & {
  readonly pluginId: string;
};

export interface CompiledKinloomTutorialChapter extends KinloomTutorialChapter {
  readonly source: 'core' | 'plugin';
  readonly pluginId?: string;
  readonly pluginName?: string;
}

export interface CompiledKinloomUiPlugins {
  readonly plugins: readonly KinloomUiPlugin[];
  readonly routes: readonly (KinloomUiPluginRoute & { pluginId: string })[];
  readonly mediaRenderers: readonly KinloomMediaRenderer[];
  readonly entityEditForms: Readonly<Partial<Record<EntityType, EntityEditFormEntry>>>;
  readonly entityCreateForms: Readonly<Partial<Record<EntityType, EntityCreateFormEntry>>>;
  readonly onboardingSteps: readonly CompiledKinloomOnboardingStep[];
  readonly tutorialChapters: readonly CompiledKinloomTutorialChapter[];
}

export const RESERVED_UI_ROUTE_PATHS: readonly string[] = [
  '/',
  '/people',
  '/person/:slug',
  '/places',
  '/place/:slug',
  '/time',
  '/tree',
  '/map',
  '/kinship',
  '/evidence',
  '/changes',
  '/research',
  '/admin',
  '/ai-assistants',
];

const ONBOARDING_ROLES = new Set<string>(['viewer', 'editor', 'admin']);
const TUTORIAL_TARGET_ACTIONS = new Set<string>(['open-search']);
const TUTORIAL_ID_RE = /^[a-z0-9][a-z0-9:_-]{1,118}$/;
const SAFE_TUTORIAL_ROUTE_RE = /^\/(?!\/)[^\s<>"]*$/;
const SAFE_TUTORIAL_MEDIA_URL_RE = /^(?:\/(?!\/)|https:\/\/)[^\s<>"]+$/i;

const ONBOARDING_STEP_KEYS = new Set([
  'id',
  'title',
  'description',
  'minRole',
  'roles',
  'order',
  'targetRoute',
  'tutorialChapterId',
]);

const TUTORIAL_CHAPTER_KEYS = new Set([
  'id',
  'title',
  'summary',
  'minRole',
  'roles',
  'order',
  'estimatedSeconds',
  'steps',
]);

const TUTORIAL_STEP_KEYS = new Set([
  'id',
  'title',
  'instructions',
  'transcript',
  'targetRoute',
  'targetAction',
  'targetRouteLabel',
  'highlights',
  'media',
]);

const TUTORIAL_MEDIA_KEYS = new Set([
  'videoMp4Url',
  'videoWebmUrl',
  'posterUrl',
  'posterAlt',
  'captionsVttUrl',
  'durationSeconds',
]);

function isSafeInternalRouteLocal(route: string): boolean {
  const trimmed = route.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  return !lower.startsWith('/javascript:') && !lower.includes('\u0000');
}

function isSafeTutorialRouteLocal(route: string): boolean {
  const trimmed = route.trim();
  if (!SAFE_TUTORIAL_ROUTE_RE.test(trimmed) || trimmed.includes('\\') || trimmed.includes('\u0000')) {
    return false;
  }
  return !trimmed.toLowerCase().startsWith('/javascript:');
}

function isSafeTutorialMediaUrlLocal(url: string): boolean {
  const trimmed = url.trim();
  if (!SAFE_TUTORIAL_MEDIA_URL_RE.test(trimmed) || trimmed.includes('\\') || trimmed.includes('\u0000')) {
    return false;
  }
  return !trimmed.toLowerCase().startsWith('/javascript:');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOnboardingRole(value: unknown): value is OnboardingRole {
  return typeof value === 'string' && ONBOARDING_ROLES.has(value);
}

type ValidationResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly path: string; readonly message: string };

function validateTrimmedString(
  value: unknown,
  path: string,
  minLen: number,
  maxLen?: number
): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { success: false, path, message: 'Expected string' };
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    return { success: false, path, message: `String must contain at least ${minLen} character(s)` };
  }
  if (maxLen !== undefined && trimmed.length > maxLen) {
    return { success: false, path, message: `String must contain at most ${maxLen} character(s)` };
  }
  return { success: true, data: trimmed };
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string
): ValidationResult<null> {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return {
        success: false,
        path: prefix,
        message: `Unrecognized key(s) in object: '${key}'`,
      };
    }
  }
  return { success: true, data: null };
}

interface ParsedOnboardingStepMetadata {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly minRole?: OnboardingRole;
  readonly roles?: OnboardingRole[];
  readonly order?: number;
  readonly targetRoute?: string;
  readonly tutorialChapterId?: string;
}

function parseOnboardingStepMetadata(
  raw: Record<string, unknown>
): ValidationResult<ParsedOnboardingStepMetadata> {
  const unknownCheck = checkUnknownKeys(raw, ONBOARDING_STEP_KEYS, 'step');
  if (!unknownCheck.success) {
    return unknownCheck;
  }

  const idRes = validateTrimmedString(raw['id'], 'id', 1, 120);
  if (!idRes.success) {
    return idRes;
  }
  const titleRes = validateTrimmedString(raw['title'], 'title', 1, 100);
  if (!titleRes.success) {
    return titleRes;
  }
  const descRes = validateTrimmedString(raw['description'], 'description', 1, 280);
  if (!descRes.success) {
    return descRes;
  }

  let minRole: OnboardingRole | undefined;
  if (raw['minRole'] !== undefined) {
    if (!isOnboardingRole(raw['minRole'])) {
      return {
        success: false,
        path: 'minRole',
        message: "Invalid role; expected 'viewer', 'editor', or 'admin'",
      };
    }
    minRole = raw['minRole'];
  }

  let roles: OnboardingRole[] | undefined;
  if (raw['roles'] !== undefined) {
    if (!Array.isArray(raw['roles']) || raw['roles'].length < 1) {
      return { success: false, path: 'roles', message: 'Array must contain at least 1 element(s)' };
    }
    const parsedRoles: OnboardingRole[] = [];
    for (let i = 0; i < raw['roles'].length; i += 1) {
      const role = raw['roles'][i];
      if (!isOnboardingRole(role)) {
        return {
          success: false,
          path: `roles.${i}`,
          message: "Invalid role; expected 'viewer', 'editor', or 'admin'",
        };
      }
      parsedRoles.push(role);
    }
    roles = parsedRoles;
  }

  let order: number | undefined;
  if (raw['order'] !== undefined) {
    if (typeof raw['order'] !== 'number' || !Number.isFinite(raw['order'])) {
      return { success: false, path: 'order', message: 'Expected finite number' };
    }
    order = raw['order'];
  }

  let targetRoute: string | undefined;
  if (raw['targetRoute'] !== undefined) {
    const routeRes = validateTrimmedString(raw['targetRoute'], 'targetRoute', 1);
    if (!routeRes.success) {
      return routeRes;
    }
    if (!isSafeInternalRouteLocal(routeRes.data)) {
      return {
        success: false,
        path: 'targetRoute',
        message: 'targetRoute must be a safe internal path starting with "/".',
      };
    }
    targetRoute = routeRes.data;
  }

  let tutorialChapterId: string | undefined;
  if (raw['tutorialChapterId'] !== undefined) {
    const chapRes = validateTrimmedString(raw['tutorialChapterId'], 'tutorialChapterId', 1, 120);
    if (!chapRes.success) {
      return chapRes;
    }
    tutorialChapterId = chapRes.data;
  }

  return {
    success: true,
    data: {
      id: idRes.data,
      title: titleRes.data,
      description: descRes.data,
      ...(minRole !== undefined ? { minRole } : {}),
      ...(roles !== undefined ? { roles } : {}),
      ...(order !== undefined ? { order } : {}),
      ...(targetRoute !== undefined ? { targetRoute } : {}),
      ...(tutorialChapterId !== undefined ? { tutorialChapterId } : {}),
    },
  };
}

function parseTutorialStepMedia(raw: unknown, prefix: string): ValidationResult<TutorialStepMedia> {
  if (!isPlainObject(raw)) {
    return { success: false, path: prefix, message: 'Expected object' };
  }
  const unknownCheck = checkUnknownKeys(raw, TUTORIAL_MEDIA_KEYS, prefix);
  if (!unknownCheck.success) {
    return unknownCheck;
  }

  const posterAltRes = validateTrimmedString(raw['posterAlt'], `${prefix}.posterAlt`, 1, 240);
  if (!posterAltRes.success) {
    return posterAltRes;
  }

  const out: {
    videoMp4Url?: string;
    videoWebmUrl?: string;
    posterUrl?: string;
    posterAlt: string;
    captionsVttUrl?: string;
    durationSeconds?: number;
  } = {
    posterAlt: posterAltRes.data,
  };

  for (const urlKey of ['videoMp4Url', 'videoWebmUrl', 'posterUrl', 'captionsVttUrl'] as const) {
    const val = raw[urlKey];
    if (val !== undefined) {
      if (typeof val !== 'string') {
        return { success: false, path: `${prefix}.${urlKey}`, message: 'Expected string' };
      }
      const trimmed = val.trim();
      if (!isSafeTutorialMediaUrlLocal(trimmed)) {
        return {
          success: false,
          path: `${prefix}.${urlKey}`,
          message: 'Media URL must be a safe relative path starting with "/" or an https:// URL.',
        };
      }
      out[urlKey] = trimmed;
    }
  }

  if (raw['durationSeconds'] !== undefined) {
    const dur = raw['durationSeconds'];
    if (typeof dur !== 'number' || !Number.isInteger(dur) || dur <= 0 || dur > 600) {
      return {
        success: false,
        path: `${prefix}.durationSeconds`,
        message: 'Expected positive integer <= 600',
      };
    }
    out.durationSeconds = dur;
  }

  return { success: true, data: out };
}

function parseTutorialStep(raw: unknown, index: number): ValidationResult<KinloomTutorialStep> {
  const prefix = `steps.${index}`;
  if (!isPlainObject(raw)) {
    return { success: false, path: prefix, message: 'Expected object' };
  }
  const unknownCheck = checkUnknownKeys(raw, TUTORIAL_STEP_KEYS, prefix);
  if (!unknownCheck.success) {
    return unknownCheck;
  }

  if (typeof raw['id'] !== 'string') {
    return { success: false, path: `${prefix}.id`, message: 'Expected string' };
  }
  const id = raw['id'].trim();
  if (!TUTORIAL_ID_RE.test(id)) {
    return {
      success: false,
      path: `${prefix}.id`,
      message: 'Tutorial step id must match /^[a-z0-9][a-z0-9:_-]{1,118}$/.',
    };
  }

  const titleRes = validateTrimmedString(raw['title'], `${prefix}.title`, 1, 100);
  if (!titleRes.success) {
    return titleRes;
  }
  const instructionsRes = validateTrimmedString(raw['instructions'], `${prefix}.instructions`, 1, 500);
  if (!instructionsRes.success) {
    return instructionsRes;
  }
  const transcriptRes = validateTrimmedString(raw['transcript'], `${prefix}.transcript`, 1, 2000);
  if (!transcriptRes.success) {
    return transcriptRes;
  }

  let targetRoute: string | undefined;
  if (raw['targetRoute'] !== undefined) {
    if (typeof raw['targetRoute'] !== 'string') {
      return { success: false, path: `${prefix}.targetRoute`, message: 'Expected string' };
    }
    const trimmedRoute = raw['targetRoute'].trim();
    if (!isSafeTutorialRouteLocal(trimmedRoute)) {
      return {
        success: false,
        path: `${prefix}.targetRoute`,
        message: 'Route must be a safe internal path starting with "/".',
      };
    }
    targetRoute = trimmedRoute;
  }

  let targetAction: TutorialTargetAction | undefined;
  if (raw['targetAction'] !== undefined) {
    if (typeof raw['targetAction'] !== 'string' || !TUTORIAL_TARGET_ACTIONS.has(raw['targetAction'])) {
      return {
        success: false,
        path: `${prefix}.targetAction`,
        message: 'Expected one of: open-search',
      };
    }
    targetAction = raw['targetAction'] as TutorialTargetAction;
  }

  let targetRouteLabel: string | undefined;
  if (raw['targetRouteLabel'] !== undefined) {
    const labelRes = validateTrimmedString(raw['targetRouteLabel'], `${prefix}.targetRouteLabel`, 1, 60);
    if (!labelRes.success) {
      return labelRes;
    }
    targetRouteLabel = labelRes.data;
  }

  let highlights: string[] | undefined;
  if (raw['highlights'] !== undefined) {
    if (!Array.isArray(raw['highlights']) || raw['highlights'].length > 5) {
      return {
        success: false,
        path: `${prefix}.highlights`,
        message: 'Expected array with at most 5 elements',
      };
    }
    const parsedHighlights: string[] = [];
    for (let i = 0; i < raw['highlights'].length; i += 1) {
      const hlRes = validateTrimmedString(raw['highlights'][i], `${prefix}.highlights.${i}`, 1, 160);
      if (!hlRes.success) {
        return hlRes;
      }
      parsedHighlights.push(hlRes.data);
    }
    highlights = parsedHighlights;
  }

  let media: TutorialStepMedia | undefined;
  if (raw['media'] !== undefined) {
    const mediaRes = parseTutorialStepMedia(raw['media'], `${prefix}.media`);
    if (!mediaRes.success) {
      return mediaRes;
    }
    media = mediaRes.data;
  }

  return {
    success: true,
    data: {
      id,
      title: titleRes.data,
      instructions: instructionsRes.data,
      transcript: transcriptRes.data,
      ...(targetRoute !== undefined ? { targetRoute } : {}),
      ...(targetAction !== undefined ? { targetAction } : {}),
      ...(targetRouteLabel !== undefined ? { targetRouteLabel } : {}),
      ...(highlights !== undefined ? { highlights } : {}),
      ...(media !== undefined ? { media } : {}),
    },
  };
}

function parseTutorialChapter(raw: unknown): ValidationResult<KinloomTutorialChapter> {
  if (!isPlainObject(raw)) {
    return { success: false, path: 'chapter', message: 'Expected object' };
  }
  const unknownCheck = checkUnknownKeys(raw, TUTORIAL_CHAPTER_KEYS, 'chapter');
  if (!unknownCheck.success) {
    return unknownCheck;
  }

  if (typeof raw['id'] !== 'string') {
    return { success: false, path: 'id', message: 'Expected string' };
  }
  const id = raw['id'].trim();
  if (!TUTORIAL_ID_RE.test(id)) {
    return {
      success: false,
      path: 'id',
      message: 'Tutorial chapter id must match /^[a-z0-9][a-z0-9:_-]{1,118}$/.',
    };
  }

  const titleRes = validateTrimmedString(raw['title'], 'title', 1, 100);
  if (!titleRes.success) {
    return titleRes;
  }
  const summaryRes = validateTrimmedString(raw['summary'], 'summary', 1, 260);
  if (!summaryRes.success) {
    return summaryRes;
  }

  let minRole: OnboardingRole = 'viewer';
  if (raw['minRole'] !== undefined) {
    if (!isOnboardingRole(raw['minRole'])) {
      return {
        success: false,
        path: 'minRole',
        message: "Invalid role; expected 'viewer', 'editor', or 'admin'",
      };
    }
    minRole = raw['minRole'];
  }

  let roles: OnboardingRole[] | undefined;
  if (raw['roles'] !== undefined) {
    if (!Array.isArray(raw['roles']) || raw['roles'].length < 1 || raw['roles'].length > 3) {
      return { success: false, path: 'roles', message: 'Expected array of 1 to 3 roles' };
    }
    const parsedRoles: OnboardingRole[] = [];
    for (let i = 0; i < raw['roles'].length; i += 1) {
      const role = raw['roles'][i];
      if (!isOnboardingRole(role)) {
        return {
          success: false,
          path: `roles.${i}`,
          message: "Invalid role; expected 'viewer', 'editor', or 'admin'",
        };
      }
      parsedRoles.push(role);
    }
    roles = parsedRoles;
  }

  let order = 200;
  if (raw['order'] !== undefined) {
    if (
      typeof raw['order'] !== 'number' ||
      !Number.isInteger(raw['order']) ||
      raw['order'] < 0 ||
      raw['order'] > 9999
    ) {
      return { success: false, path: 'order', message: 'Expected integer between 0 and 9999' };
    }
    order = raw['order'];
  }

  let estimatedSeconds: number | undefined;
  if (raw['estimatedSeconds'] !== undefined) {
    const est = raw['estimatedSeconds'];
    if (typeof est !== 'number' || !Number.isInteger(est) || est <= 0 || est > 1800) {
      return { success: false, path: 'estimatedSeconds', message: 'Expected positive integer <= 1800' };
    }
    estimatedSeconds = est;
  }

  if (!Array.isArray(raw['steps']) || raw['steps'].length < 1 || raw['steps'].length > 12) {
    return { success: false, path: 'steps', message: 'Expected array of 1 to 12 steps' };
  }
  const steps: KinloomTutorialStep[] = [];
  const seenStepIds = new Set<string>();
  for (let i = 0; i < raw['steps'].length; i += 1) {
    const stepRes = parseTutorialStep(raw['steps'][i], i);
    if (!stepRes.success) {
      return stepRes;
    }
    if (seenStepIds.has(stepRes.data.id)) {
      return {
        success: false,
        path: 'chapter',
        message: 'Step IDs within a tutorial chapter must be unique.',
      };
    }
    seenStepIds.add(stepRes.data.id);
    steps.push(stepRes.data);
  }

  return {
    success: true,
    data: {
      id,
      title: titleRes.data,
      summary: summaryRes.data,
      minRole,
      ...(roles !== undefined ? { roles } : {}),
      order,
      ...(estimatedSeconds !== undefined ? { estimatedSeconds } : {}),
      steps,
    },
  };
}

function normalizeUiRoutePath(raw: string, pluginId: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) {
    throw new RangeError(`UI plugin '${pluginId}' route path '${raw}' must start with '/'.`);
  }
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end > 0 ? trimmed.slice(0, end) : '/';
}

/**
 * Canonicalize dynamic parameter segments (`:slug`, `:id`) into `:` so
 * `/person/:id` is detected as colliding with built-in `/person/:slug`.
 */
function routeCollisionKey(normalizedPath: string): string {
  if (normalizedPath === '/') {
    return '/';
  }
  return normalizedPath
    .split('/')
    .map((seg) => (seg.startsWith(':') ? ':' : seg.toLowerCase()))
    .join('/');
}

const RESERVED_UI_ROUTE_KEYS = new Map<string, string>(
  RESERVED_UI_ROUTE_PATHS.map((p) => [routeCollisionKey(p), p])
);

function compareCompiledOnboardingSteps(
  a: CompiledKinloomOnboardingStep,
  b: CompiledKinloomOnboardingStep
): number {
  const orderA = a.order ?? 200;
  const orderB = b.order ?? 200;
  if (orderA !== orderB) {
    return orderA - orderB;
  }
  const byPlugin = a.pluginId.localeCompare(b.pluginId);
  if (byPlugin !== 0) {
    return byPlugin;
  }
  return a.id.localeCompare(b.id);
}

function compareCompiledTutorialChapters(
  a: CompiledKinloomTutorialChapter,
  b: CompiledKinloomTutorialChapter
): number {
  const orderA = a.order ?? 200;
  const orderB = b.order ?? 200;
  if (orderA !== orderB) {
    return orderA - orderB;
  }
  const byPlugin = (a.pluginId ?? '').localeCompare(b.pluginId ?? '');
  if (byPlugin !== 0) {
    return byPlugin;
  }
  return a.id.localeCompare(b.id);
}

function validatePluginOnboardingStep(
  step: KinloomOnboardingStep,
  pluginId: string,
  seenStepOwners: Map<string, string>
): CompiledKinloomOnboardingStep {
  const parsed = parseOnboardingStepMetadata({
    id: step.id,
    title: step.title,
    description: step.description,
    ...(step.minRole !== undefined ? { minRole: step.minRole } : {}),
    ...(step.roles !== undefined ? { roles: [...step.roles] } : {}),
    ...(step.order !== undefined ? { order: step.order } : {}),
    ...(step.targetRoute !== undefined ? { targetRoute: step.targetRoute } : {}),
    ...(step.tutorialChapterId !== undefined ? { tutorialChapterId: step.tutorialChapterId } : {}),
  });

  if (!parsed.success) {
    throw new RangeError(
      `UI plugin '${pluginId}' onboarding step '${String(step.id ?? '')}' has invalid ${parsed.path}: ${parsed.message}.`
    );
  }

  const normalizedId = parsed.data.id;
  if (normalizedId.toLowerCase().startsWith('core:')) {
    throw new RangeError(
      `UI plugin '${pluginId}' onboarding step '${normalizedId}' cannot use reserved 'core:' prefix.`
    );
  }

  const existingOwner = seenStepOwners.get(normalizedId);
  if (existingOwner) {
    throw new RangeError(
      `Duplicate UI plugin onboarding step id '${normalizedId}' in plugin '${pluginId}' (already registered by plugin '${existingOwner}').`
    );
  }

  if (step.action !== undefined) {
    const action = step.action;
    if (typeof action.label !== 'string' || action.label.trim().length === 0) {
      throw new RangeError(
        `UI plugin '${pluginId}' onboarding step '${normalizedId}' action.label must be a non-empty string.`
      );
    }
    if (action.kind === 'route') {
      if (typeof action.to !== 'string' || !isSafeInternalRouteLocal(action.to)) {
        throw new RangeError(
          `UI plugin '${pluginId}' onboarding step '${normalizedId}' action.to '${String(action.to)}' must be a safe internal route starting with '/'.`
        );
      }
    } else if (action.kind === 'tutorial') {
      if (typeof action.chapterId !== 'string' || action.chapterId.trim().length === 0) {
        throw new RangeError(
          `UI plugin '${pluginId}' onboarding step '${normalizedId}' action.chapterId must be a non-empty string.`
        );
      }
    } else if (action.kind === 'callback') {
      if (typeof action.onActivate !== 'function') {
        throw new RangeError(
          `UI plugin '${pluginId}' onboarding step '${normalizedId}' action.onActivate must be a function.`
        );
      }
    } else {
      throw new RangeError(
        `UI plugin '${pluginId}' onboarding step '${normalizedId}' has unsupported action kind.`
      );
    }
  }

  seenStepOwners.set(normalizedId, pluginId);

  return {
    ...step,
    id: normalizedId,
    title: parsed.data.title,
    description: parsed.data.description,
    ...(parsed.data.targetRoute !== undefined ? { targetRoute: parsed.data.targetRoute } : {}),
    ...(parsed.data.tutorialChapterId !== undefined
      ? { tutorialChapterId: parsed.data.tutorialChapterId }
      : {}),
    pluginId,
  };
}

function validatePluginTutorialChapter(
  chapter: KinloomTutorialChapterInput,
  pluginId: string,
  pluginName: string,
  seenChapterOwners: Map<string, string>
): CompiledKinloomTutorialChapter {
  const parsed = parseTutorialChapter(chapter);
  if (!parsed.success) {
    throw new RangeError(
      `UI plugin '${pluginId}' tutorial chapter '${String(chapter?.id ?? '')}' has invalid ${parsed.path}: ${parsed.message}.`
    );
  }

  const normalizedId = parsed.data.id;
  const lowerId = normalizedId.toLowerCase();
  if (lowerId.startsWith('core-') || lowerId.startsWith('core:')) {
    throw new RangeError(
      `UI plugin '${pluginId}' tutorial chapter '${normalizedId}' cannot use reserved 'core-' or 'core:' prefix.`
    );
  }

  const expectedPrefix = `${pluginId}:`;
  if (!normalizedId.startsWith(expectedPrefix)) {
    throw new RangeError(
      `UI plugin '${pluginId}' tutorial chapter '${normalizedId}' must be namespaced with '${expectedPrefix}'.`
    );
  }

  const existingOwner = seenChapterOwners.get(normalizedId);
  if (existingOwner) {
    throw new RangeError(
      `Duplicate UI plugin tutorial chapter id '${normalizedId}' in plugin '${pluginId}' (already registered by plugin '${existingOwner}').`
    );
  }

  seenChapterOwners.set(normalizedId, pluginId);

  return {
    ...parsed.data,
    source: 'plugin',
    pluginId,
    pluginName,
  };
}

/**
 * Fault-isolated resolver for dynamic `plugin.getOnboardingSteps(ctx)` hooks.
 * Invalid, spoofed (`core:*`), duplicate, or throwing plugin hooks are ignored safely.
 */
export function resolveDynamicPluginOnboardingSteps(
  plugins: readonly KinloomUiPlugin[],
  staticStepIds: ReadonlySet<string>,
  ctx: KinloomOnboardingContext
): readonly CompiledKinloomOnboardingStep[] {
  const seenStepOwners = new Map<string, string>();
  for (const id of staticStepIds) {
    seenStepOwners.set(id, 'static');
  }
  const resolved: CompiledKinloomOnboardingStep[] = [];

  for (const plugin of plugins) {
    if (typeof plugin.getOnboardingSteps !== 'function') {
      continue;
    }
    let rawSteps: readonly KinloomOnboardingStep[];
    try {
      const result = plugin.getOnboardingSteps(ctx);
      if (!Array.isArray(result)) {
        continue;
      }
      rawSteps = result;
    } catch {
      continue;
    }

    for (const rawStep of rawSteps) {
      if (!rawStep || typeof rawStep !== 'object') {
        continue;
      }
      try {
        resolved.push(validatePluginOnboardingStep(rawStep, plugin.id.trim(), seenStepOwners));
      } catch {
        // Ignore malformed or colliding dynamic plugin steps rather than crashing the shell.
      }
    }
  }

  return resolved.toSorted(compareCompiledOnboardingSteps);
}

/**
 * Fault-isolated resolver for dynamic `plugin.getTutorialChapters(ctx)` hooks.
 * Invalid, spoofed (`core-*`/`core:*`), un-namespaced, duplicate, or throwing plugin hooks are dropped safely.
 */
export function resolveDynamicPluginTutorialChapters(
  plugins: readonly KinloomUiPlugin[],
  staticChapterIds: ReadonlySet<string>,
  ctx: KinloomTutorialContext
): readonly CompiledKinloomTutorialChapter[] {
  const seenChapterOwners = new Map<string, string>();
  for (const id of staticChapterIds) {
    seenChapterOwners.set(id, 'static');
  }
  const resolved: CompiledKinloomTutorialChapter[] = [];

  for (const plugin of plugins) {
    if (typeof plugin.getTutorialChapters !== 'function') {
      continue;
    }
    let rawChapters: readonly KinloomTutorialChapterInput[];
    try {
      const result = plugin.getTutorialChapters(ctx);
      if (!Array.isArray(result)) {
        continue;
      }
      rawChapters = result;
    } catch {
      continue;
    }

    const pluginId = plugin.id.trim();
    for (const rawChapter of rawChapters) {
      if (!rawChapter || typeof rawChapter !== 'object') {
        continue;
      }
      try {
        resolved.push(validatePluginTutorialChapter(rawChapter, pluginId, plugin.name, seenChapterOwners));
      } catch {
        // Ignore malformed or colliding dynamic plugin chapters rather than crashing the shell.
      }
    }
  }

  return resolved.toSorted(compareCompiledTutorialChapters);
}

/**
 * Validate UI plugin IDs, route paths, entity form overrides, static onboarding steps,
 * and static tutorial chapters at provider startup.
 * Throws RangeError on empty/duplicate IDs, reserved or duplicate routes, conflicting form overrides,
 * or invalid onboarding steps / tutorial chapters.
 */

function assertValidUiPluginDocumentation(doc: PluginDocumentation, ownerLabel: string): void {
  if (
    !doc ||
    typeof doc !== 'object' ||
    typeof doc.id !== 'string' ||
    doc.id.trim().length === 0 ||
    typeof doc.title !== 'string' ||
    doc.title.trim().length === 0 ||
    typeof doc.summary !== 'string' ||
    doc.summary.trim().length === 0 ||
    !Array.isArray(doc.sections) ||
    doc.sections.length === 0
  ) {
    throw new RangeError(
      `${ownerLabel} has invalid documentation: id, title, summary, and non-empty sections are required.`
    );
  }
  if (doc.externalUrl !== undefined) {
    if (typeof doc.externalUrl !== 'string' || !/^https?:\/\//i.test(doc.externalUrl.trim())) {
      throw new RangeError(
        `${ownerLabel} has invalid documentation: externalUrl must use http:// or https://.`
      );
    }
  }
  const seen = new Set<string>();
  for (const sec of doc.sections) {
    if (
      !sec ||
      typeof sec !== 'object' ||
      typeof sec.id !== 'string' ||
      sec.id.trim().length === 0 ||
      typeof sec.heading !== 'string' ||
      sec.heading.trim().length === 0 ||
      typeof sec.markdown !== 'string' ||
      sec.markdown.trim().length === 0
    ) {
      throw new RangeError(
        `${ownerLabel} has invalid documentation: each section requires non-empty id, heading, and markdown.`
      );
    }
    const id = sec.id.trim();
    if (seen.has(id)) {
      throw new RangeError(
        `${ownerLabel} has invalid documentation: Duplicate documentation section id '${id}'.`
      );
    }
    seen.add(id);
  }
}

export function validateAndCompileUiPlugins(plugins: readonly KinloomUiPlugin[]): CompiledKinloomUiPlugins {
  const seenPluginIds = new Set<string>();
  const seenRouteOwners = new Map<string, { pluginId: string; path: string }>();
  const seenStepOwners = new Map<string, string>();
  const seenChapterOwners = new Map<string, string>();
  const editFormOwners = new Map<EntityType, string>();
  const createFormOwners = new Map<EntityType, string>();

  const routes: (KinloomUiPluginRoute & { pluginId: string })[] = [];
  const mediaRenderers: KinloomMediaRenderer[] = [];
  const entityEditForms: Partial<Record<EntityType, EntityEditFormEntry>> = {};
  const entityCreateForms: Partial<Record<EntityType, EntityCreateFormEntry>> = {};
  const onboardingSteps: CompiledKinloomOnboardingStep[] = [];
  const tutorialChapters: CompiledKinloomTutorialChapter[] = [];

  for (const plugin of plugins) {
    const pluginId = plugin.id.trim();
    if (!pluginId) {
      throw new RangeError('UI plugin id must be a non-empty string.');
    }
    if (seenPluginIds.has(pluginId)) {
      throw new RangeError(`Duplicate UI plugin id '${pluginId}'.`);
    }
    seenPluginIds.add(pluginId);

    if (plugin.documentation !== undefined) {
      assertValidUiPluginDocumentation(plugin.documentation, `UI plugin '${pluginId}'`);
    }

    if (plugin.webMcpTools) {
      const seenToolNames = new Set<string>();
      for (const tool of plugin.webMcpTools) {
        const namespaced = namespaceAgentToolName(pluginId, tool.name);
        if (!tool.description.trim()) {
          throw new RangeError(
            `UI plugin '${pluginId}' WebMCP tool '${tool.name}' requires a non-empty description.`
          );
        }
        if (tool.privacy !== 'deceased_only') {
          throw new RangeError(
            `UI plugin '${pluginId}' WebMCP tool '${tool.name}' must declare privacy: 'deceased_only' in v1.`
          );
        }
        if (tool.readOnly !== true) {
          throw new RangeError(
            `UI plugin '${pluginId}' WebMCP tool '${tool.name}' must declare readOnly: true in v1.`
          );
        }
        if (seenToolNames.has(namespaced)) {
          throw new RangeError(`Duplicate WebMCP tool '${namespaced}' in UI plugin '${pluginId}'.`);
        }
        seenToolNames.add(namespaced);
      }
    }

    if (plugin.routes) {
      for (const route of plugin.routes) {
        const normalizedPath = normalizeUiRoutePath(route.path, pluginId);
        const key = routeCollisionKey(normalizedPath);
        const reservedMatch = RESERVED_UI_ROUTE_KEYS.get(key);
        if (reservedMatch !== undefined) {
          throw new RangeError(
            `UI plugin '${pluginId}' route '${normalizedPath}' collides with reserved built-in route '${reservedMatch}'.`
          );
        }
        const existingOwner = seenRouteOwners.get(key);
        if (existingOwner) {
          throw new RangeError(
            `Duplicate UI plugin route '${normalizedPath}' in plugin '${pluginId}' conflicts with '${existingOwner.path}' in plugin '${existingOwner.pluginId}'.`
          );
        }
        seenRouteOwners.set(key, { pluginId, path: normalizedPath });
        let normalizedPrefix: string | undefined;
        if (route.navMatchPrefix !== undefined) {
          normalizedPrefix = normalizeUiRoutePath(route.navMatchPrefix, pluginId);
        }
        if (route.navOrder !== undefined && !Number.isFinite(route.navOrder)) {
          throw new RangeError(
            `UI plugin '${pluginId}' route '${normalizedPath}' navOrder must be a finite number.`
          );
        }
        routes.push({
          ...route,
          path: normalizedPath,
          ...(normalizedPrefix !== undefined ? { navMatchPrefix: normalizedPrefix } : {}),
          pluginId,
        });
      }
    }

    if (plugin.mediaRenderers) {
      mediaRenderers.push(...plugin.mediaRenderers);
    }

    if (plugin.entityEditForms) {
      for (const [entityType, entry] of Object.entries(plugin.entityEditForms) as [
        EntityType,
        EntityEditFormEntry | undefined,
      ][]) {
        if (!entry) {
          continue;
        }
        const existingOwner = editFormOwners.get(entityType);
        if (existingOwner) {
          throw new RangeError(
            `Conflicting UI plugin entityEditForms override for '${entityType}' in plugin '${pluginId}' (already registered by plugin '${existingOwner}').`
          );
        }
        editFormOwners.set(entityType, pluginId);
        entityEditForms[entityType] = entry;
      }
    }

    if (plugin.entityCreateForms) {
      for (const [entityType, entry] of Object.entries(plugin.entityCreateForms) as [
        EntityType,
        EntityCreateFormEntry | undefined,
      ][]) {
        if (!entry) {
          continue;
        }
        const existingOwner = createFormOwners.get(entityType);
        if (existingOwner) {
          throw new RangeError(
            `Conflicting UI plugin entityCreateForms override for '${entityType}' in plugin '${pluginId}' (already registered by plugin '${existingOwner}').`
          );
        }
        createFormOwners.set(entityType, pluginId);
        entityCreateForms[entityType] = entry;
      }
    }

    if (plugin.onboardingSteps) {
      for (const step of plugin.onboardingSteps) {
        onboardingSteps.push(validatePluginOnboardingStep(step, pluginId, seenStepOwners));
      }
    }

    if (plugin.tutorialChapters) {
      for (const chapter of plugin.tutorialChapters) {
        tutorialChapters.push(
          validatePluginTutorialChapter(chapter, pluginId, plugin.name, seenChapterOwners)
        );
      }
    }
  }

  return {
    plugins,
    routes,
    mediaRenderers,
    entityEditForms,
    entityCreateForms,
    onboardingSteps: onboardingSteps.toSorted(compareCompiledOnboardingSteps),
    tutorialChapters: tutorialChapters.toSorted(compareCompiledTutorialChapters),
  };
}
