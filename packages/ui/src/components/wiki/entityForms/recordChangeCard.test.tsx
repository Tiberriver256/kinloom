// @vitest-environment jsdom
import type { ArchiveBundle, ArchiveDataSource, RevisionRecord } from '@kinloom/core';
import { asRevisionId } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import { ArchiveDataProvider } from '../../../context/ArchiveDataContext.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { entityEditorMachine } from '../../../machines/entityEditorMachine.js';
import { EntityEditDrawer } from '../EntityEditDrawer.js';
import {
  CONTINUATION_WINDOW_MS,
  clearContinuationWindows,
  recordContinuationSave,
} from './continuationWindow.js';
import { deriveEntityChangeSuggestion } from './entityEditDrawerHelpers.js';
import { RecordChangeCard } from './RecordChangeCard.js';

const roots: Root[] = [];
const containers: HTMLElement[] = [];

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (next: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  containers.push(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    rerender: (next) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function getButtonByName(container: HTMLElement, name: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent?.trim() === name
  );
  if (!btn) {
    throw new Error(`Expected button with accessible name "${name}"`);
  }
  return btn;
}

function getControlByLabel<T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(
  container: HTMLElement,
  labelText: string | RegExp
): T {
  const labels = Array.from(container.querySelectorAll<HTMLLabelElement>('label'));
  const matching = labels.find((lbl) => {
    const text = lbl.textContent?.trim() ?? '';
    return typeof labelText === 'string' ? text === labelText : labelText.test(text);
  });
  if (!matching) {
    throw new Error(`Expected label matching ${String(labelText)}`);
  }
  const htmlFor = matching.getAttribute('for');
  const control = htmlFor
    ? container.querySelector<T>(`#${CSS.escape(htmlFor)}`)
    : matching.querySelector<T>('input, select, textarea');
  if (!control) {
    throw new Error(`Expected form control associated with label ${String(labelText)}`);
  }
  return control;
}

function setReactInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function setReactSelect(el: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function flushUi(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25));
  });
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    act(() => {
      root?.unmount();
    });
  }
  while (containers.length > 0) {
    containers.pop()?.remove();
  }
  clearContinuationWindows();
});

describe('deriveEntityChangeSuggestion', () => {
  it('derives changeKind and 5..120 char summaries across all 6 entity types and modes', () => {
    const personCreate = deriveEntityChangeSuggestion(
      'person',
      'create',
      {},
      { full_name: 'Sidney Jones' },
      false
    );
    expect(personCreate.changeKind).toBe('addition');
    expect(personCreate.autoDefaultSummary).toBe('Added Sidney Jones to the family tree');

    const personCited = deriveEntityChangeSuggestion(
      'person',
      'edit',
      { full_name: 'Sidney Jones', birth_edtf: '1880' },
      { full_name: 'Sidney Jones', birth_edtf: '1892' },
      true,
      { sourceLabel: '1880 US Federal Census' }
    );
    expect(personCited.changeKind).toBe('research');
    expect(personCited.autoDefaultSummary).toContain('Sidney Jones');
    expect(personCited.autoDefaultSummary).toContain('1880 US Federal Census');

    const personFix = deriveEntityChangeSuggestion(
      'person',
      'edit',
      { full_name: 'Sidney Jones', birth_edtf: '1880' },
      { full_name: 'Sidney Jones', birth_edtf: '1881' },
      false
    );
    expect(personFix.changeKind).toBe('fix');
    expect(personFix.autoDefaultSummary).toContain('birth date');

    const personChore = deriveEntityChangeSuggestion(
      'person',
      'edit',
      { full_name: 'Sidney Jones', pronunciation: null },
      { full_name: 'Sidney Jones', pronunciation: { respelling: 'SID-nee' } },
      false
    );
    expect(personChore.changeKind).toBe('chore');
    expect(personChore.autoDefaultSummary).toBe('Updated pronunciation for Sidney Jones');

    const placeEdit = deriveEntityChangeSuggestion(
      'place',
      'edit',
      { name: 'Grand Rapids, Michigan', lat: 42.9, lng: -85.6 },
      { name: 'Grand Rapids, Michigan', lat: 42.9634, lng: -85.6681 },
      false
    );
    expect(placeEdit.changeKind).toBe('fix');
    expect(placeEdit.autoDefaultSummary).toBe('Updated coordinates for Grand Rapids, Michigan');

    const eventCreate = deriveEntityChangeSuggestion(
      'event',
      'create',
      {},
      { title: '1880 Residence' },
      true
    );
    expect(eventCreate.changeKind).toBe('research');
    expect(eventCreate.autoDefaultSummary).toBe('Added 1880 Residence event');

    const sourceEdit = deriveEntityChangeSuggestion(
      'source',
      'edit',
      { title: '1880 US Federal Census', transcription: 'Old text', repository: 'NARA' },
      { title: '1880 US Federal Census', transcription: 'Updated transcription text', repository: 'NARA' },
      false
    );
    expect(sourceEdit.changeKind).toBe('fix');
    expect(sourceEdit.autoDefaultSummary).toBe('Updated transcription for 1880 US Federal Census');

    const storyCreate = deriveEntityChangeSuggestion(
      'narrative',
      'create',
      {},
      { title: 'Winter on the Grand River' },
      false
    );
    expect(storyCreate.changeKind).toBe('story');
    expect(storyCreate.autoDefaultSummary).toBe('Added story: Winter on the Grand River');

    const mediaEdit = deriveEntityChangeSuggestion(
      'media',
      'edit',
      { title: '1912 porch photograph', caption: 'Porch', date_edtf: '1912' },
      { title: '1912 porch photograph', caption: 'Jones family on the front porch', date_edtf: '1912' },
      false
    );
    expect(mediaEdit.changeKind).toBe('fix');
    expect(mediaEdit.autoDefaultSummary).toBe('Updated caption on 1912 porch photograph');

    const deleteAny = deriveEntityChangeSuggestion(
      'event',
      'delete',
      { title: '1880 Residence' },
      { title: '1880 Residence' },
      false
    );
    expect(deleteAny.changeKind).toBe('chore');
    expect(deleteAny.autoDefaultSummary).toBe('Removed 1880 Residence event');

    // Clamps very long entity titles within 5..120 chars
    const longTitle = 'A'.repeat(160);
    const clamped = deriveEntityChangeSuggestion('narrative', 'create', {}, { title: longTitle }, false);
    expect(clamped.autoDefaultSummary.length).toBeGreaterThanOrEqual(5);
    expect(clamped.autoDefaultSummary.length).toBeLessThanOrEqual(120);
  });
});

describe('RecordChangeCard', () => {
  it('renders optional summary input, polite counter at <=20 remaining, Change select, and zero email UI', () => {
    const onChangeSummary = vi.fn();
    const onChangeKind = vi.fn();
    const autoDefaultSummary = "Updated Sidney Jones's birth date from 1880 Census";

    const { container, rerender } = mount(
      <RecordChangeCard
        summary=""
        autoDefaultSummary={autoDefaultSummary}
        changeKind="research"
        suggestedChangeKind="research"
        onChangeSummary={onChangeSummary}
        onChangeKind={onChangeKind}
      />
    );

    // Zero email UI or notification checkboxes
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.textContent?.toLowerCase()).not.toContain('email');
    expect(container.textContent?.toLowerCase()).not.toContain('digest');

    const summaryInput = getControlByLabel<HTMLInputElement>(container, 'Short summary (optional)');
    expect(summaryInput.getAttribute('placeholder')).toBe(autoDefaultSummary);
    expect(summaryInput.hasAttribute('required')).toBe(false);
    expect(container.textContent).not.toContain('characters remaining');

    // Character counter appears only when <= 20 remaining (length >= 100)
    rerender(
      <RecordChangeCard
        summary={'x'.repeat(105)}
        autoDefaultSummary={autoDefaultSummary}
        changeKind="research"
        suggestedChangeKind="research"
        onChangeSummary={onChangeSummary}
        onChangeKind={onChangeKind}
      />
    );
    const counter = container.querySelector('[role="status"]');
    expect(counter?.getAttribute('aria-live')).toBe('polite');
    expect(counter?.textContent).toContain('15 characters remaining');

    // Compact 1-line Change type strip + Change type disclosure opening single native <select>
    const changeBtn = getButtonByName(container, 'Change type');
    expect(changeBtn.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      changeBtn.click();
    });
    expect(changeBtn.getAttribute('aria-expanded')).toBe('true');

    const select = getControlByLabel<HTMLSelectElement>(container, 'Type of change');
    expect(select.options).toHaveLength(5);
    expect(select.value).toBe('research');
    setReactSelect(select, 'fix');
    expect(onChangeKind).toHaveBeenCalledWith('fix');
  });

  it('shows Smart Continuation strip for same person, changeKind, and source within 60m with Edit summary and Start a separate update', () => {
    const baseNow = 1_700_000_000_000;
    const activeWindow = recordContinuationSave({
      authorId: 'alice@example.com',
      primaryPersonId: 'per_sidney',
      changeKind: 'research',
      sourceKey: 'src_1880',
      headline: 'Added 1880 census details for Sidney Jones',
      mode: 'separate',
      nowMs: baseNow,
    });

    const onChangeSummary = vi.fn();
    const onContinuationModeChange = vi.fn();

    const { container } = mount(
      <RecordChangeCard
        summary=""
        autoDefaultSummary="Updated Sidney Jones's occupation"
        changeKind="research"
        suggestedChangeKind="research"
        activeContinuation={activeWindow}
        primaryPersonId="per_sidney"
        sourceKey="src_1880"
        nowMs={baseNow + 12 * 60_000}
        onChangeSummary={onChangeSummary}
        onChangeKind={vi.fn()}
        onContinuationModeChange={onContinuationModeChange}
      />
    );

    expect(container.textContent).toContain('Reusing summary from your edit 12 min ago');
    expect(container.textContent).toContain('Added 1880 census details for Sidney Jones');

    act(() => {
      getButtonByName(container, 'Edit summary').click();
    });
    expect(onChangeSummary).toHaveBeenCalledWith('Added 1880 census details for Sidney Jones');
    expect(getControlByLabel<HTMLInputElement>(container, 'Edit summary for this revision')).toBeTruthy();

    act(() => {
      getButtonByName(container, 'Write a new summary').click();
    });
    expect(onContinuationModeChange).toHaveBeenCalledWith('separate');
    expect(getControlByLabel<HTMLInputElement>(container, 'Short summary (optional)')).toBeTruthy();
  });

  it('auto-splits when changeKind, source, or person changes, with 1-tap Add to previous update instead override', () => {
    const baseNow = 1_700_000_000_000;
    const activeWindow = recordContinuationSave({
      authorId: 'alice@example.com',
      primaryPersonId: 'per_sidney',
      changeKind: 'research',
      sourceKey: 'src_1880',
      headline: 'Added 1880 census details for Sidney Jones',
      mode: 'separate',
      nowMs: baseNow,
    });

    const onContinuationModeChange = vi.fn();
    const { container } = mount(
      <RecordChangeCard
        summary=""
        autoDefaultSummary="Added photo: 1912 porch photograph"
        changeKind="addition"
        suggestedChangeKind="addition"
        activeContinuation={activeWindow}
        primaryPersonId="per_sidney"
        sourceKey="src_1880"
        nowMs={baseNow + 5 * 60_000}
        onChangeSummary={vi.fn()}
        onChangeKind={vi.fn()}
        onContinuationModeChange={onContinuationModeChange}
      />
    );

    // Defaults to separate update form with 1-tap override
    expect(getControlByLabel<HTMLInputElement>(container, 'Short summary (optional)')).toBeTruthy();
    act(() => {
      getButtonByName(container, 'Reuse previous summary instead').click();
    });
    expect(onContinuationModeChange).toHaveBeenCalledWith('continue');
    expect(container.textContent).toContain('Reusing summary from your edit 5 min ago');
  });

  it('does not show continuation strip after the 60-minute sliding idle window expires', () => {
    const baseNow = 1_700_000_000_000;
    const expiredWindow = recordContinuationSave({
      authorId: 'alice@example.com',
      primaryPersonId: 'per_sidney',
      changeKind: 'research',
      sourceKey: 'src_1880',
      headline: 'Earlier census session',
      mode: 'separate',
      nowMs: baseNow,
    });

    const { container } = mount(
      <RecordChangeCard
        summary=""
        autoDefaultSummary="Updated Sidney Jones's birth date"
        changeKind="research"
        suggestedChangeKind="research"
        activeContinuation={expiredWindow}
        primaryPersonId="per_sidney"
        sourceKey="src_1880"
        nowMs={baseNow + CONTINUATION_WINDOW_MS + 1_000}
        onChangeSummary={vi.fn()}
        onChangeKind={vi.fn()}
      />
    );

    expect(container.textContent).not.toContain('Adding to your update');
    expect(getControlByLabel<HTMLInputElement>(container, 'Short summary (optional)')).toBeTruthy();
  });
});

describe('entityEditorMachine saved -> editing and UNDO_SAVE -> Re-open', () => {
  function buildTestDataSource() {
    let revCounter = 2;
    const dataSource: ArchiveDataSource = {
      loadArchive: vi.fn(async () => ({
        bundle: {
          meta: {
            build_mode: 'public' as const,
            generated_at: '2026-12-05T12:00:00Z',
            counts: {
              people: 0,
              living_redacted: 0,
              places: 0,
              events: 0,
              residence_spans: 0,
              sources: 0,
              narratives: 0,
              media: 0,
            },
          },
          people: [],
          places: [],
          events: [],
          sources: [],
          narratives: [],
          media: [],
          kinship: [],
          residence_spans: [],
          place_ancestors: {},
        },
        etag: '"r1"',
        notModified: false,
      })),
      loadReadings: vi.fn(async () => null),
      updateEntity: vi.fn(async (_type, _id, input) => {
        const revId = asRevisionId(revCounter++);
        const revision: RevisionRecord = {
          revision_id: revId,
          batch_id: null,
          entity_type: 'person',
          entity_id: 'per_sidney',
          parent_revision_id: asRevisionId(1),
          action: 'update',
          reverted_revision_id: null,
          author_id: 'alice@example.com',
          author_name: 'Alice',
          author_type: 'human',
          summary: input.summary,
          has_primary_source: input.has_primary_source,
          before_json: { full_name: 'Sidney Jones', birth_edtf: '1880' },
          after_json: input.data,
          created_at: '2026-12-05T12:00:00Z',
        };
        return { ok: true as const, entity: input.data, revision, etag: `"r${revId}"` };
      }),
      revertRevision: vi.fn(async (revisionId) => {
        const nextRevId = asRevisionId(revCounter++);
        const revision: RevisionRecord = {
          revision_id: nextRevId,
          batch_id: null,
          entity_type: 'person',
          entity_id: 'per_sidney',
          parent_revision_id: revisionId,
          action: 'revert',
          reverted_revision_id: revisionId,
          author_id: 'alice@example.com',
          author_name: 'Alice',
          author_type: 'human',
          summary: 'Undo recent edit',
          has_primary_source: false,
          before_json: { full_name: 'Sidney Jones', birth_edtf: '1892' },
          after_json: { full_name: 'Sidney Jones', birth_edtf: '1880' },
          created_at: '2026-12-05T12:01:00Z',
        };
        return { revision, etag: `"r${nextRevId}"` };
      }),
    };
    return dataSource;
  }

  it('allows EDIT_FIELD directly from saved -> editing.dirty and clears summary', async () => {
    const dataSource = buildTestDataSource();
    const actor = createActor(entityEditorMachine, {
      input: {
        entityType: 'person',
        entityId: 'per_sidney',
        revisionId: 1,
        snapshot: {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1880',
          is_living: false,
        },
        dataSource,
      },
    }).start();

    actor.send({ type: 'START_EDIT' });
    actor.send({
      type: 'EDIT_FIELD',
      draft: {
        id: 'per_sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1892',
        is_living: false,
      },
    });
    actor.send({ type: 'SET_SUMMARY', summary: 'Updated birth year from census' });
    actor.send({ type: 'SUBMIT' });

    await waitFor(actor, (s) => s.matches('saved'));

    actor.send({
      type: 'EDIT_FIELD',
      draft: {
        id: 'per_sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney A. Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1892',
        is_living: false,
      },
    });

    expect(actor.getSnapshot().matches({ editing: 'dirty' })).toBe(true);
    expect(actor.getSnapshot().context.summary).toBe('');
    expect(actor.getSnapshot().context.draft['full_name']).toBe('Sidney A. Jones');
    actor.stop();
  });

  it('transitions saved -> UNDO_SAVE -> reverting -> reverted and restores previous draft on REOPEN_AFTER_UNDO', async () => {
    const dataSource = buildTestDataSource();
    const actor = createActor(entityEditorMachine, {
      input: {
        entityType: 'person',
        entityId: 'per_sidney',
        revisionId: 1,
        snapshot: {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1880',
          is_living: false,
        },
        dataSource,
      },
    }).start();

    actor.send({ type: 'START_EDIT' });
    actor.send({
      type: 'EDIT_FIELD',
      draft: {
        id: 'per_sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1892',
        is_living: false,
      },
    });
    actor.send({ type: 'SET_SUMMARY', summary: 'Updated birth year from census' });
    actor.send({ type: 'SUBMIT' });

    await waitFor(actor, (s) => s.matches('saved'));

    actor.send({ type: 'UNDO_SAVE' });
    await waitFor(actor, (s) => s.matches('reverted'));

    expect(dataSource.revertRevision).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().context.baseSnapshot['birth_edtf']).toBe('1880');

    actor.send({ type: 'REOPEN_AFTER_UNDO' });
    expect(actor.getSnapshot().matches({ editing: 'dirty' })).toBe(true);
    expect(actor.getSnapshot().context.draft['birth_edtf']).toBe('1892');
    expect(actor.getSnapshot().context.summary).toBe('Updated birth year from census');
    actor.stop();
  });

  it('renders v4 drawer copy, post-save footer status with focus on Done, and forgiving Undo -> Re-open to edit', async () => {
    const dataSource = buildTestDataSource();
    const bundle = {
      meta: {
        build_mode: 'public' as const,
        generated_at: '2026-12-05T12:00:00Z',
        counts: { people: 1, places: 0, events: 0, sources: 1, narratives: 0, media: 0, kinship: 0 },
      },
      people: [
        {
          id: 'per_sidney',
          slug: 'sidney-jones',
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1880',
          death_edtf: '1950',
          is_living: false,
          alt_names: [],
          sex: 'M',
          lineage_group: 'primary',
          primary_place_id: null,
        },
      ],
      places: [],
      events: [],
      sources: [{ id: 'src_1880', citation: '1880 US Federal Census', source_type: 'census' }],
      narratives: [],
      media: [],
      kinship: [],
      residence_spans: [],
      place_ancestors: {},
    } as unknown as ArchiveBundle;

    const { container } = mount(
      <ArchiveDataProvider
        siteConfig={
          {
            schemaVersion: 1,
            site: { title: 'Test Archive', familyName: 'Jones', gedcomSourceName: 'Test', footerCredit: '' },
          } as unknown as Parameters<typeof ArchiveDataProvider>[0]['siteConfig']
        }
        initialBundle={bundle}
        dataSource={dataSource}
      >
        <EntityEditDrawer
          open
          entityType="person"
          entityId="per_sidney"
          revisionId={1}
          initialData={bundle.people[0] as unknown as Record<string, unknown>}
          title="Sidney Jones"
          onClose={vi.fn()}
        />
      </ArchiveDataProvider>
    );

    // Drawer header subtitle & plain family source verification copy
    expect(container.textContent).toContain(
      'Record edits go live for all public visitors and family members when you select Save Changes and can be reverted in Revision History. Shared pronunciation saves and Remove from Archive apply immediately.'
    );
    expect(container.textContent).toContain('Backed by a record (census, certificate, newspaper, or book)');
    expect(container.textContent).toContain('Family story or personal memory (you can add a record later)');

    // Update birth date and submit (leaving summary blank to use autoDefaultSummary)
    const birthInput = getControlByLabel<HTMLInputElement>(container, /Birth date/i);
    setReactInput(birthInput, '1892');

    const form = container.querySelector('form');
    await act(async () => {
      form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushUi();

    expect(container.textContent).toContain('Saved changes to Sidney Jones.');
    const statusRegion = container.querySelector('[role="status"][aria-atomic="true"]');
    expect(statusRegion?.getAttribute('aria-live')).toBe('polite');
    expect(statusRegion?.textContent).toContain('Saved to Revision History · Correction');

    const doneBtn = getButtonByName(container, 'Done');
    expect(document.activeElement).toBe(doneBtn);

    // Click Undo -> Change undone. -> focus on Re-open to edit
    const undoBtn = getButtonByName(container, 'Undo');
    act(() => {
      undoBtn.click();
    });
    await flushUi();

    expect(container.textContent).toContain('Change undone.');
    const reopenBtn = getButtonByName(container, 'Re-open to edit');
    expect(document.activeElement).toBe(reopenBtn);

    // Re-open to edit restores the previous draft value ('1892')
    act(() => {
      reopenBtn.click();
    });
    expect(getControlByLabel<HTMLInputElement>(container, /Birth date/i).value).toBe('1892');
  });
});
