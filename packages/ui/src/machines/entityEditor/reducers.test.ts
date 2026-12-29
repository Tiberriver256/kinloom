import type { EntityPayload } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createActor } from 'xstate';
import { entityEditorMachine } from '../entityEditorMachine.js';
import {
  areEntityPayloadsEqual,
  areJsonValuesEqual,
  cloneEntityPayload,
  patchEntityDraftField,
  patchEntityDraftPath,
} from './reducers.js';

const BASE_PERSON: EntityPayload = {
  id: 'per_sidney',
  slug: 'sidney-jones',
  full_name: 'Sidney Jones',
  given_name: 'Sidney',
  surname: 'Jones',
  alt_names: ['Sid', 'S. Jones'],
  sex: 'U',
  is_living: false,
  lineage_group: 'ancestor',
  birth_edtf: '1845-06-14',
  death_edtf: '1918-11-02',
  extensions: {
    notes: { source: 'census', folio: 42 },
    tags: ['carpenter', 'civic'],
  },
};

describe('entityEditor structural sharing, immutability, and deep equality', () => {
  it('isolates cloned snapshots from external mutation and shares untouched branches on single-field edits', () => {
    const externalInput = cloneEntityPayload(BASE_PERSON);
    const actor = createActor(entityEditorMachine, {
      input: {
        entityType: 'person',
        entityId: 'per_sidney',
        revisionId: 1,
        snapshot: externalInput,
        hasPrimarySource: true,
      },
    });
    actor.start();

    // External mutation after initialization must not leak into machine baseSnapshot or draft.
    externalInput['full_name'] = 'Mutated Externally';
    (externalInput['alt_names'] as string[]).push('Injected');

    expect(actor.getSnapshot().context.baseSnapshot['full_name']).toBe('Sidney Jones');
    expect(actor.getSnapshot().context.baseSnapshot['alt_names']).toEqual(['Sid', 'S. Jones']);

    actor.send({ type: 'START_EDIT' });
    const baseBefore = actor.getSnapshot().context.baseSnapshot;
    const edited = patchEntityDraftField(actor.getSnapshot().context.draft, 'full_name', 'Sidney A. Jones');
    expect(edited['extensions']).toBe(baseBefore['extensions']);
    expect(edited['alt_names']).toBe(baseBefore['alt_names']);
    expect(baseBefore['full_name']).toBe('Sidney Jones');

    actor.send({ type: 'EDIT_FIELD', draft: edited });
    expect(actor.getSnapshot().matches({ editing: 'dirty' })).toBe(true);
    expect(actor.getSnapshot().context.baseSnapshot['full_name']).toBe('Sidney Jones');

    // Reverting the edited field back to its original value returns cleanly to editing.clean.
    const reverted = patchEntityDraftField(actor.getSnapshot().context.draft, 'full_name', 'Sidney Jones');
    actor.send({ type: 'EDIT_FIELD', draft: reverted });
    expect(actor.getSnapshot().matches({ editing: 'clean' })).toBe(true);
    expect(actor.getSnapshot().context.dirty).toBe(false);

    // No-op field patch returns the exact same draft reference.
    expect(patchEntityDraftField(reverted, 'full_name', 'Sidney Jones')).toBe(reverted);

    actor.stop();
  });

  it('shallow-clones only the changed nested path in patchEntityDraftPath while preserving sibling references', () => {
    const updated = patchEntityDraftPath(BASE_PERSON, ['extensions', 'notes', 'folio'], 99);
    expect(updated).not.toBe(BASE_PERSON);
    expect(updated['extensions']).not.toBe(BASE_PERSON['extensions']);
    expect((updated['extensions'] as Record<string, unknown>)['tags']).toBe(
      (BASE_PERSON['extensions'] as Record<string, unknown>)['tags']
    );
    expect(
      ((BASE_PERSON['extensions'] as Record<string, unknown>)['notes'] as Record<string, unknown>)['folio']
    ).toBe(42);
    expect(
      ((updated['extensions'] as Record<string, unknown>)['notes'] as Record<string, unknown>)['folio']
    ).toBe(99);
    expect(patchEntityDraftPath(updated, ['extensions', 'notes', 'folio'], 99)).toBe(updated);
  });

  it('matches JSON equality semantics for undefined properties, arrays, key order, and nested diffs', () => {
    const clone = cloneEntityPayload(BASE_PERSON);
    expect(areEntityPayloadsEqual(BASE_PERSON, clone)).toBe(true);
    expect(areEntityPayloadsEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(areEntityPayloadsEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(areEntityPayloadsEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(areEntityPayloadsEqual({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);
    expect(areEntityPayloadsEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(areJsonValuesEqual([1, undefined, 3], [1, null, 3])).toBe(true);
    expect(areJsonValuesEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(areJsonValuesEqual({ a: [1, { x: 'y' }] }, { a: [1, { x: 'z' }] })).toBe(false);
  });
});
