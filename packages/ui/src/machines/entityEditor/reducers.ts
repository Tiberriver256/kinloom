import { type EntityPayload, rebaseEntityDraft, validateEntityDraft } from '@kinloom/core';
import { CHANGE_TITLE_MAX_LENGTH, CHANGE_TITLE_MIN_LENGTH } from '@kinloom/core/changesets';
import { defaultCitationMode } from './actors.js';
import type { EntityEditorContext, EntityEditorEvent, EntityEditorInput } from './types.js';

const HAS_OWN = Object.prototype.hasOwnProperty;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Fast pure-JS recursive clone for JSON-compatible entity values, avoiding V8's C++
 * `structuredClone` serialization boundary on plain objects/arrays while falling back
 * to `structuredClone` for exotic non-plain values.
 */
export function cloneEntityValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array<unknown>(len);
    for (let i = 0; i < len; i += 1) {
      out[i] = cloneEntityValue(value[i]);
    }
    return out as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key in value) {
      if (HAS_OWN.call(value, key)) {
        out[key] = cloneEntityValue(value[key]);
      }
    }
    return out as T;
  }
  return structuredClone(value);
}

export function cloneEntityPayload(payload: EntityPayload): EntityPayload {
  return cloneEntityValue(payload);
}

/**
 * Structural-sharing single-field update: shallow-clones only the top-level draft record
 * so untouched nested values remain shared and `baseSnapshot` / prior drafts stay immutable.
 */
export function patchEntityDraftField(draft: EntityPayload, key: string, value: unknown): EntityPayload {
  if (HAS_OWN.call(draft, key) && Object.is(draft[key], value)) {
    return draft;
  }
  return { ...draft, [key]: value };
}

/**
 * Structural-sharing nested path update: shallow-clones only objects along `path`
 * while keeping sibling branches shared and prior drafts immutable.
 */
export function patchEntityDraftPath(
  draft: EntityPayload,
  path: readonly string[],
  value: unknown
): EntityPayload {
  const firstKey = path[0];
  if (firstKey === undefined) {
    return draft;
  }
  if (path.length === 1) {
    return patchEntityDraftField(draft, firstKey, value);
  }
  const updateAt = (node: Record<string, unknown>, depth: number): Record<string, unknown> => {
    const key = path[depth];
    if (key === undefined) {
      return node;
    }
    if (depth === path.length - 1) {
      if (HAS_OWN.call(node, key) && Object.is(node[key], value)) {
        return node;
      }
      return { ...node, [key]: value };
    }
    const existing = node[key];
    const child = isPlainObject(existing) ? existing : {};
    const nextChild = updateAt(child, depth + 1);
    if (nextChild === existing) {
      return node;
    }
    return { ...node, [key]: nextChild };
  };
  return updateAt(draft, 0);
}

/**
 * Zero-allocation short-circuiting deep equality for JSON-compatible entity values.
 * Matches JSON serialization semantics: omits `undefined` object properties and treats
 * `undefined` array slots as `null`, while short-circuiting immediately on reference
 * equality (`a === b`) or the first differing key/element.
 */
export function areJsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    return true;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) {
    return false;
  }
  if (aIsArray) {
    const arrA = a as readonly unknown[];
    const arrB = b as readonly unknown[];
    const len = arrA.length;
    if (len !== arrB.length) {
      return false;
    }
    for (let i = 0; i < len; i += 1) {
      const av = arrA[i] === undefined ? null : arrA[i];
      const bv = arrB[i] === undefined ? null : arrB[i];
      if (!areJsonValuesEqual(av, bv)) {
        return false;
      }
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  let definedCountA = 0;
  for (const key in recA) {
    if (!HAS_OWN.call(recA, key)) {
      continue;
    }
    const av = recA[key];
    if (av === undefined) {
      continue;
    }
    definedCountA += 1;
    if (!HAS_OWN.call(recB, key)) {
      return false;
    }
    const bv = recB[key];
    if (bv === undefined || !areJsonValuesEqual(av, bv)) {
      return false;
    }
  }
  let definedCountB = 0;
  for (const key in recB) {
    if (!HAS_OWN.call(recB, key)) {
      continue;
    }
    if (recB[key] !== undefined) {
      definedCountB += 1;
      if (definedCountB > definedCountA) {
        return false;
      }
    }
  }
  return definedCountB === definedCountA;
}

export function areEntityPayloadsEqual(a: EntityPayload, b: EntityPayload): boolean {
  return areJsonValuesEqual(a, b);
}

export function isMachineSummaryValid(summary: string): boolean {
  const trimmed = summary.trim();
  return trimmed.length >= CHANGE_TITLE_MIN_LENGTH && trimmed.length <= CHANGE_TITLE_MAX_LENGTH;
}

export function createInitialEntityEditorContext(input: EntityEditorInput): EntityEditorContext {
  const baseSnapshot = cloneEntityPayload(input.snapshot);
  return {
    entityType: input.entityType,
    entityId: input.entityId,
    baseRevisionId: input.revisionId,
    baseSnapshot,
    draft: baseSnapshot,
    summary: '',
    citationMode: defaultCitationMode(input.hasPrimarySource),
    sourceIds: [],
    changeKind: null,
    lastSavedChangeKind: null,
    dirty: false,
    saveGen: 0,
    lastAppliedGen: 0,
    lastSavedEntityId: null,
    lastEtag: null,
    beforeSaveSnapshot: null,
    preSaveDraft: null,
    preSaveSummary: '',
    revertError: null,
    conflict: null,
    validationErrors: [],
    networkError: null,
    pendingEntityChange: null,
    deleteSummary: '',
    deleteError: null,
    dataSource: input.dataSource,
  };
}

export function buildResetDraftPatch(context: EntityEditorContext): Partial<EntityEditorContext> {
  return {
    draft: context.baseSnapshot,
    summary: '',
    dirty: false,
    revertError: null,
    conflict: null,
    validationErrors: [],
    networkError: null,
    pendingEntityChange: null,
    deleteSummary: '',
    deleteError: null,
  };
}

export function buildOpenEditPatch(
  context: EntityEditorContext,
  event: EntityEditorEvent
): Partial<EntityEditorContext> {
  if (event.type !== 'OPEN_EDIT') {
    return {};
  }
  const baseSnapshot =
    event.snapshot === undefined || event.snapshot === context.baseSnapshot
      ? context.baseSnapshot
      : cloneEntityPayload(event.snapshot);
  return {
    entityType: event.entityType ?? context.entityType,
    entityId: event.entityId ?? context.entityId,
    baseRevisionId: event.revisionId ?? context.baseRevisionId,
    baseSnapshot,
    draft: baseSnapshot,
    summary: '',
    citationMode:
      event.hasPrimarySource !== undefined
        ? defaultCitationMode(event.hasPrimarySource)
        : context.citationMode,
    sourceIds: [],
    dirty: false,
    beforeSaveSnapshot: null,
    preSaveDraft: null,
    preSaveSummary: '',
    revertError: null,
    conflict: null,
    validationErrors: [],
    networkError: null,
    pendingEntityChange: null,
    deleteSummary: '',
    deleteError: null,
  };
}

export function buildEntityTargetPatch(event: EntityEditorEvent): Partial<EntityEditorContext> {
  if (event.type !== 'ENTITY_CHANGED') {
    return {};
  }
  const baseSnapshot = cloneEntityPayload(event.snapshot);
  return {
    entityType: event.entityType,
    entityId: event.entityId,
    baseRevisionId: event.revisionId,
    baseSnapshot,
    draft: baseSnapshot,
    summary: '',
    citationMode: defaultCitationMode(event.hasPrimarySource),
    sourceIds: [],
    dirty: false,
    beforeSaveSnapshot: null,
    preSaveDraft: null,
    preSaveSummary: '',
    revertError: null,
    conflict: null,
    validationErrors: [],
    networkError: null,
    pendingEntityChange: null,
    deleteSummary: '',
    deleteError: null,
  };
}

export function buildPendingLeavePatch(context: EntityEditorContext): Partial<EntityEditorContext> {
  const target = context.pendingEntityChange;
  if (!target) {
    return buildResetDraftPatch(context);
  }
  return {
    entityType: target.entityType,
    entityId: target.entityId,
    baseRevisionId: target.revisionId,
    baseSnapshot: target.snapshot,
    draft: target.snapshot,
    summary: '',
    citationMode: defaultCitationMode(target.hasPrimarySource),
    sourceIds: [],
    dirty: false,
    beforeSaveSnapshot: null,
    preSaveDraft: null,
    preSaveSummary: '',
    revertError: null,
    conflict: null,
    validationErrors: [],
    networkError: null,
    pendingEntityChange: null,
    deleteSummary: '',
    deleteError: null,
  };
}

export function collectValidationErrors(context: EntityEditorContext): readonly string[] {
  const errors: string[] = [];
  if (!context.dirty) {
    errors.push('Make at least one change before saving.');
  }
  if (!isMachineSummaryValid(context.summary)) {
    errors.push(`Edit summary must be ${CHANGE_TITLE_MIN_LENGTH}–${CHANGE_TITLE_MAX_LENGTH} characters.`);
  }
  const check = validateEntityDraft(context.entityType, context.draft);
  if (!check.ok) {
    errors.push(...check.errors);
  }
  return errors;
}

export function buildRebasePatch(context: EntityEditorContext): Partial<EntityEditorContext> {
  if (!context.conflict) {
    return {};
  }
  const latestSnapshot = cloneEntityPayload(context.conflict.latestSnapshot);
  return {
    baseRevisionId: context.conflict.latestRevisionId,
    baseSnapshot: latestSnapshot,
    draft: rebaseEntityDraft(context.baseSnapshot, latestSnapshot, context.draft),
    conflict: null,
    dirty: true,
  };
}
