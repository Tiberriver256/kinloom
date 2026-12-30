import {
  hasPendingConflict,
  isEditSummaryValid,
  isMatchingSaveGeneration,
  validateEntityDraft,
} from '@kinloom/core';
import { assign, setup } from 'xstate';
import {
  defaultCitationMode,
  defaultDeleteEntityActor,
  defaultLoadLatestEntityActor,
  defaultRevertEntityActor,
  defaultSaveEntityActor,
  readSaveEntityOutput,
} from './entityEditor/actors.js';
import {
  areEntityPayloadsEqual,
  buildEntityTargetPatch,
  buildOpenEditPatch,
  buildPendingLeavePatch,
  buildRebasePatch,
  buildResetDraftPatch,
  cloneEntityPayload,
  collectValidationErrors,
  createInitialEntityEditorContext,
  isMachineSummaryValid,
} from './entityEditor/reducers.js';
import type {
  DeleteEntityInput,
  EntityEditorConflict,
  EntityEditorContext,
  EntityEditorEvent,
  EntityEditorInput,
  LoadLatestEntityInput,
  LoadLatestEntityResult,
  PendingEntityTarget,
  RevertEntityInput,
  RevertEntityResult,
  SaveEntityInput,
  SaveEntityResult,
} from './entityEditor/types.js';

export type {
  DeleteEntityInput,
  EntityEditorConflict,
  EntityEditorContext,
  EntityEditorEvent,
  EntityEditorInput,
  LoadLatestEntityInput,
  LoadLatestEntityResult,
  PendingEntityTarget,
  RevertEntityInput,
  RevertEntityResult,
  SaveEntityInput,
  SaveEntityResult,
};
export {
  defaultDeleteEntityActor,
  defaultLoadLatestEntityActor,
  defaultRevertEntityActor,
  defaultSaveEntityActor,
};

export const entityEditorMachine = setup({
  types: {
    context: {} as EntityEditorContext,
    events: {} as EntityEditorEvent,
    input: {} as EntityEditorInput,
  },
  actors: {
    loadLatestEntity: defaultLoadLatestEntityActor,
    saveEntity: defaultSaveEntityActor,
    deleteEntity: defaultDeleteEntityActor,
    revertEntity: defaultRevertEntityActor,
  },
  guards: {
    canSyncLatest: ({ context }) => Boolean(context.dataSource?.getEntity),
    canSubmit: ({ context }) =>
      context.dirty &&
      isMachineSummaryValid(context.summary) &&
      validateEntityDraft(context.entityType, context.draft).ok,
    canConfirmDelete: ({ context }) =>
      Boolean(context.dataSource?.deleteEntity) && isEditSummaryValid(context.deleteSummary),
    canUndoSave: ({ context }) => Boolean(context.dataSource?.revertRevision),
    isDirty: ({ context }) => context.dirty,
    isDraftCleanAtBase: ({ context }) =>
      context.draft === context.baseSnapshot &&
      !context.dirty &&
      context.summary === '' &&
      context.revertError === null &&
      context.conflict === null &&
      context.validationErrors.length === 0 &&
      context.networkError === null &&
      context.pendingEntityChange === null &&
      context.deleteSummary === '' &&
      context.deleteError === null,
    hasPendingConflict: ({ context }) => hasPendingConflict(context.conflict),
    isOkResult: ({ context, event }) => {
      const output = readSaveEntityOutput(event);
      return (
        output !== null &&
        output.kind === 'ok' &&
        isMatchingSaveGeneration({
          activeEntityId: context.entityId,
          activeSaveGen: context.saveGen,
          responseEntityId: output.entityId,
          responseSaveGen: output.reqGen,
        })
      );
    },
    isConflict409Result: ({ context, event }) => {
      const output = readSaveEntityOutput(event);
      return (
        output !== null &&
        output.kind === 'conflict409' &&
        isMatchingSaveGeneration({
          activeEntityId: context.entityId,
          activeSaveGen: context.saveGen,
          responseEntityId: output.entityId,
          responseSaveGen: output.reqGen,
        })
      );
    },
  },
  actions: {
    resetDraftToBase: assign(({ context }) => buildResetDraftPatch(context)),
    applyOpenEditTarget: assign(({ context, event }) => buildOpenEditPatch(context, event)),
    applyEntityTarget: assign(({ event }) => buildEntityTargetPatch(event)),
    stashPendingEntityChange: assign(({ event }) => {
      if (event.type !== 'ENTITY_CHANGED') {
        return {};
      }
      return {
        pendingEntityChange: {
          entityType: event.entityType,
          entityId: event.entityId,
          revisionId: event.revisionId,
          snapshot: cloneEntityPayload(event.snapshot),
          hasPrimarySource: event.hasPrimarySource,
        },
      };
    }),
    applyPendingLeave: assign(({ context }) => buildPendingLeavePatch(context)),
    clearPendingEntityChange: assign(() => ({ pendingEntityChange: null })),
    clearDeleteState: assign(() => ({ deleteSummary: '', deleteError: null })),
    recordValidationErrors: assign(({ context }) => ({
      validationErrors: collectValidationErrors(context),
    })),
    incrementSaveGen: assign(({ context }) => ({
      saveGen: context.saveGen + 1,
      validationErrors: [],
      networkError: null,
      revertError: null,
    })),
    rebaseOntoServer: assign(({ context }) => buildRebasePatch(context)),
  },
}).createMachine({
  id: 'entityEditor',
  initial: 'viewing',
  context: ({ input }) => createInitialEntityEditorContext(input),
  states: {
    viewing: {
      tags: ['readonly'],
      on: {
        OPEN_EDIT: [
          { guard: 'canSyncLatest', target: 'syncingRevision', actions: [{ type: 'applyOpenEditTarget' }] },
          { target: 'editing', actions: [{ type: 'applyOpenEditTarget' }] },
        ],
        START_EDIT: [
          { guard: 'isDraftCleanAtBase', target: 'editing' },
          { target: 'editing', actions: [{ type: 'resetDraftToBase' }] },
        ],
        ENTITY_CHANGED: { actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    syncingRevision: {
      tags: ['busy', 'syncing'],
      invoke: {
        id: 'loadLatestEntity',
        src: 'loadLatestEntity',
        input: ({ context }) => ({
          entityType: context.entityType,
          entityId: context.entityId,
          dataSource: context.dataSource,
        }),
        onDone: {
          target: 'editing.clean',
          actions: assign(({ event }) => {
            if (!event.output) {
              return {};
            }
            const nextSnapshot = cloneEntityPayload(event.output.snapshot);
            return {
              baseRevisionId: event.output.revisionId,
              baseSnapshot: nextSnapshot,
              draft: nextSnapshot,
              citationMode: defaultCitationMode(event.output.hasPrimarySource),
              dirty: false,
              conflict: null,
              validationErrors: [],
              networkError: null,
            };
          }),
        },
        onError: { target: 'editing.clean' },
      },
      on: {
        CANCEL_EDIT: { target: 'viewing' },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    editing: {
      initial: 'clean',
      tags: ['editing'],
      on: {
        REQUEST_DELETE: { target: 'confirmingDelete', actions: [{ type: 'clearDeleteState' }] },
      },
      states: {
        clean: {
          on: {
            OPEN_EDIT: [
              {
                guard: 'canSyncLatest',
                target: '#entityEditor.syncingRevision',
                actions: [{ type: 'applyOpenEditTarget' }],
              },
              { actions: [{ type: 'applyOpenEditTarget' }] },
            ],
            EDIT_FIELD: {
              target: 'dirty',
              actions: assign(({ event }) => ({ draft: event.draft, dirty: true })),
            },
            SET_SUMMARY: { actions: assign(({ event }) => ({ summary: event.summary })) },
            SET_CITATION: {
              target: 'dirty',
              actions: assign(({ event }) => ({
                citationMode: event.mode,
                sourceIds: event.sourceIds,
                dirty: true,
              })),
            },
            CANCEL_EDIT: { target: '#entityEditor.viewing' },
            ENTITY_CHANGED: { target: '#entityEditor.viewing', actions: [{ type: 'applyEntityTarget' }] },
          },
        },
        dirty: {
          tags: ['dirty'],
          on: {
            EDIT_FIELD: [
              {
                guard: ({ context, event }) =>
                  context.sourceIds.length === 0 && areEntityPayloadsEqual(event.draft, context.baseSnapshot),
                target: 'clean',
                actions: assign(({ event }) => ({ draft: event.draft, dirty: false })),
              },
              { actions: assign(({ event }) => ({ draft: event.draft, dirty: true })) },
            ],
            SET_SUMMARY: { actions: assign(({ event }) => ({ summary: event.summary })) },
            SET_CITATION: {
              actions: assign(({ event }) => ({
                citationMode: event.mode,
                sourceIds: event.sourceIds,
              })),
            },
            SUBMIT: { target: '#entityEditor.validating' },
            DISCARD_DRAFT: { target: '#entityEditor.viewing', actions: [{ type: 'resetDraftToBase' }] },
            ENTITY_CHANGED: {
              target: '#entityEditor.confirmingLeave',
              actions: [{ type: 'stashPendingEntityChange' }],
            },
          },
        },
      },
    },
    confirmingLeave: {
      tags: ['dirty', 'confirming'],
      on: {
        CONFIRM_LEAVE: { target: 'viewing', actions: [{ type: 'applyPendingLeave' }] },
        STAY_EDITING: [
          {
            guard: 'hasPendingConflict',
            target: 'conflict409.resolvingConflict',
            actions: [{ type: 'clearPendingEntityChange' }],
          },
          { target: 'editing.dirty', actions: [{ type: 'clearPendingEntityChange' }] },
        ],
      },
    },
    confirmingDelete: {
      tags: ['confirmingDelete'],
      on: {
        SET_DELETE_SUMMARY: {
          actions: assign(({ event }) => ({ deleteSummary: event.summary, deleteError: null })),
        },
        CONFIRM_DELETE: {
          guard: 'canConfirmDelete',
          target: 'deleting',
          actions: assign(() => ({ deleteError: null })),
        },
        CANCEL_DELETE: [
          { guard: 'isDirty', target: 'editing.dirty', actions: [{ type: 'clearDeleteState' }] },
          { target: 'editing.clean', actions: [{ type: 'clearDeleteState' }] },
        ],
        CANCEL_EDIT: { target: 'viewing', actions: [{ type: 'resetDraftToBase' }] },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    deleting: {
      tags: ['busy', 'deleting'],
      invoke: {
        id: 'deleteEntity',
        src: 'deleteEntity',
        input: ({ context }) => ({
          entityType: context.entityType,
          entityId: context.entityId,
          expectedParentRevisionId: context.baseRevisionId,
          summary: context.deleteSummary,
          dataSource: context.dataSource,
        }),
        onDone: {
          target: 'deleted',
          actions: assign(() => ({ dirty: false, deleteSummary: '', deleteError: null })),
        },
        onError: {
          target: 'confirmingDelete',
          actions: assign(({ event }) => ({
            deleteError: event.error instanceof Error ? event.error.message : String(event.error),
          })),
        },
      },
    },
    deleted: {
      tags: ['deleted'],
      on: {
        DISMISS_DELETED: { target: 'viewing', actions: [{ type: 'resetDraftToBase' }] },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    validating: {
      always: [
        { guard: 'canSubmit', target: 'saving', actions: [{ type: 'incrementSaveGen' }] },
        { target: 'validationError', actions: [{ type: 'recordValidationErrors' }] },
      ],
    },
    validationError: {
      tags: ['dirty', 'error'],
      on: {
        EDIT_FIELD: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({ draft: event.draft, dirty: true, validationErrors: [] })),
        },
        SET_SUMMARY: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({ summary: event.summary, validationErrors: [] })),
        },
        SET_CITATION: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({
            citationMode: event.mode,
            sourceIds: event.sourceIds,
            validationErrors: [],
          })),
        },
        SUBMIT: {
          target: 'validating',
          actions: assign(({ context, event }) => ({
            changeKind: event.changeKind ?? context.changeKind,
          })),
        },
        REQUEST_DELETE: { target: 'confirmingDelete', actions: [{ type: 'clearDeleteState' }] },
        DISCARD_DRAFT: { target: 'viewing', actions: [{ type: 'resetDraftToBase' }] },
        ENTITY_CHANGED: { target: 'confirmingLeave', actions: [{ type: 'stashPendingEntityChange' }] },
      },
    },
    saving: {
      tags: ['busy', 'dirty'],
      invoke: {
        id: 'saveEntity',
        src: 'saveEntity',
        input: ({ context }) => ({
          entityType: context.entityType,
          entityId: context.entityId,
          expectedParentRevisionId: context.baseRevisionId,
          draft: context.draft,
          summary: context.summary,
          hasPrimarySource: context.citationMode === 'cited',
          sourceIds: context.sourceIds,
          ...(context.changeKind ? { changeKind: context.changeKind } : {}),
          reqGen: context.saveGen,
          dataSource: context.dataSource,
        }),
        onDone: [
          {
            guard: 'isOkResult',
            target: 'saved',
            actions: assign(({ context, event }) => {
              if (event.output.kind !== 'ok') {
                return {};
              }
              const nextSnapshot = cloneEntityPayload(event.output.snapshot);
              return {
                beforeSaveSnapshot: context.baseSnapshot,
                preSaveDraft: context.draft,
                preSaveSummary: context.summary,
                baseRevisionId: event.output.revisionId,
                baseSnapshot: nextSnapshot,
                draft: nextSnapshot,
                dirty: false,
                conflict: null,
                lastAppliedGen: event.output.reqGen,
                lastSavedEntityId: event.output.entityId,
                lastSavedChangeKind: event.output.changeKind ?? context.changeKind,
                lastEtag: event.output.etag,
                networkError: null,
                revertError: null,
              };
            }),
          },
          {
            guard: 'isConflict409Result',
            target: 'conflict409',
            actions: assign(({ event }) =>
              event.output.kind === 'conflict409'
                ? { conflict: event.output.conflict, dirty: true, networkError: null }
                : {}
            ),
          },
          { target: 'editing.dirty' },
        ],
        onError: {
          target: 'networkErrorRetryable',
          actions: assign(({ event }) => ({
            networkError: event.error instanceof Error ? event.error.message : String(event.error),
          })),
        },
      },
      on: {
        CANCEL_SAVE: { target: 'editing.dirty' },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    saved: {
      tags: ['saved'],
      on: {
        EDIT_FIELD: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({
            draft: event.draft,
            summary: '',
            dirty: true,
            revertError: null,
          })),
        },
        SET_CITATION: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({
            citationMode: event.mode,
            sourceIds: event.sourceIds,
            summary: '',
            dirty: true,
            revertError: null,
          })),
        },
        UNDO_SAVE: {
          guard: 'canUndoSave',
          target: 'reverting',
          actions: assign(() => ({ revertError: null })),
        },
        DISMISS_SAVED: { target: 'viewing' },
        OPEN_EDIT: [
          { guard: 'canSyncLatest', target: 'syncingRevision', actions: [{ type: 'applyOpenEditTarget' }] },
          { target: 'editing', actions: [{ type: 'applyOpenEditTarget' }] },
        ],
        START_EDIT: { target: 'editing', actions: [{ type: 'resetDraftToBase' }] },
        REQUEST_DELETE: { target: 'confirmingDelete', actions: [{ type: 'clearDeleteState' }] },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    reverting: {
      tags: ['busy', 'reverting'],
      invoke: {
        id: 'revertEntity',
        src: 'revertEntity',
        input: ({ context }) => ({
          entityType: context.entityType,
          entityId: context.entityId,
          revisionId: context.baseRevisionId,
          fallbackSnapshot: context.beforeSaveSnapshot ?? context.baseSnapshot,
          dataSource: context.dataSource,
        }),
        onDone: {
          target: 'reverted',
          actions: assign(({ event }) => {
            const nextSnapshot = cloneEntityPayload(event.output.snapshot);
            return {
              baseRevisionId: event.output.revisionId,
              baseSnapshot: nextSnapshot,
              draft: nextSnapshot,
              dirty: false,
              revertError: null,
            };
          }),
        },
        onError: {
          target: 'saved',
          actions: assign(({ event }) => ({
            revertError: event.error instanceof Error ? event.error.message : String(event.error),
          })),
        },
      },
      on: {
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    reverted: {
      tags: ['reverted'],
      on: {
        REOPEN_AFTER_UNDO: {
          target: 'editing.dirty',
          actions: assign(({ context }) => ({
            draft: context.preSaveDraft ?? context.baseSnapshot,
            summary: context.preSaveSummary,
            dirty: true,
            revertError: null,
          })),
        },
        EDIT_FIELD: {
          target: 'editing.dirty',
          actions: assign(({ event }) => ({
            draft: event.draft,
            summary: '',
            dirty: true,
            revertError: null,
          })),
        },
        DISMISS_SAVED: { target: 'viewing' },
        CANCEL_EDIT: { target: 'viewing' },
        ENTITY_CHANGED: { target: 'viewing', actions: [{ type: 'applyEntityTarget' }] },
      },
    },
    conflict409: {
      initial: 'resolvingConflict',
      tags: ['dirty', 'conflict'],
      states: {
        resolvingConflict: {
          on: {
            ACCEPT_SERVER: {
              target: '#entityEditor.viewing',
              actions: assign(({ context }) => {
                if (!context.conflict) {
                  return {};
                }
                const nextSnapshot = cloneEntityPayload(context.conflict.latestSnapshot);
                return {
                  baseRevisionId: context.conflict.latestRevisionId,
                  baseSnapshot: nextSnapshot,
                  draft: nextSnapshot,
                  summary: '',
                  dirty: false,
                  conflict: null,
                  validationErrors: [],
                  networkError: null,
                };
              }),
            },
            REBASE_AND_RETRY: { target: '#entityEditor.validating', actions: [{ type: 'rebaseOntoServer' }] },
            REBASE_TO_EDIT: {
              target: '#entityEditor.editing.dirty',
              actions: [{ type: 'rebaseOntoServer' }],
            },
            DISCARD_DRAFT: { target: '#entityEditor.viewing', actions: [{ type: 'resetDraftToBase' }] },
            ENTITY_CHANGED: {
              target: '#entityEditor.confirmingLeave',
              actions: [{ type: 'stashPendingEntityChange' }],
            },
          },
        },
      },
    },
    networkErrorRetryable: {
      tags: ['dirty', 'error'],
      on: {
        RETRY_SAVE: { target: 'validating' },
        RETURN_TO_EDIT: { target: 'editing.dirty' },
        REQUEST_DELETE: { target: 'confirmingDelete', actions: [{ type: 'clearDeleteState' }] },
        DISCARD_DRAFT: { target: 'viewing', actions: [{ type: 'resetDraftToBase' }] },
        ENTITY_CHANGED: { target: 'confirmingLeave', actions: [{ type: 'stashPendingEntityChange' }] },
      },
    },
  },
});
