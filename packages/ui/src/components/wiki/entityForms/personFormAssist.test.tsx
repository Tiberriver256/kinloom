/** @vitest-environment jsdom */
import type { ArchiveBundle, ArchiveDataSource, KinloomSiteConfig, RevisionRecord } from '@kinloom/core';
import { asRevisionId, compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ArchiveProvider } from '../../../context/ArchiveProvider.js';
import { CreateEntityModal } from '../CreateEntityModal.js';
import { EntityEditDrawer } from '../EntityEditDrawer.js';
import { PersonLivePreviewCard } from './PersonLivePreviewCard.js';
import {
  buildPersonCreateSummarySuggestions,
  checkVitalDateChronology,
  computeSyncedFullName,
  evaluateVitalDates,
  formatPersonPreviewLifespan,
  hasInvalidVitalDate,
  parseNaturalHistoricalDate,
  suggestPersonEditSummary,
} from './personFormAssist.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'ALDER_PERSON_UX_TEST',
  },
});

const { bundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [
    {
      id: 'per_abraham',
      slug: 'abraham-lincoln',
      full_name: 'Abraham Lincoln',
      given_name: 'Abraham',
      surname: 'Lincoln',
      alt_names: ['Abe'],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      portrait_url: null,
    },
    {
      id: 'per_mary',
      slug: 'mary-todd',
      full_name: 'Mary Todd Lincoln',
      given_name: 'Mary',
      surname: 'Todd',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1818-12-13',
      death_edtf: '1882-07-16',
      portrait_url: null,
    },
  ],
  places: [],
  events: [],
  sources: [
    {
      id: 'src_1850',
      citation: '1850 US Federal Census',
      source_type: 'census',
      has_primary_source: true,
    },
  ],
  kinship: [],
});

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function findRadioByLabel(container: HTMLElement, text: string): HTMLInputElement | undefined {
  const label = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.includes(text));
  return label?.querySelector<HTMLInputElement>('input[type="radio"]') ?? undefined;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

describe('personFormAssist — forgiving historical dates, chronology poka-yoke, and smart summaries', () => {
  it('parses canonical EDTF, decades, approximate prefixes, natural dates, and rejects future years', () => {
    expect(parseNaturalHistoricalDate('')).toEqual({ status: 'empty', normalized: '', humanLabel: '' });
    expect(parseNaturalHistoricalDate('1845')).toMatchObject({
      status: 'valid',
      normalized: '1845',
      humanLabel: '1845',
    });
    expect(parseNaturalHistoricalDate('1845-06')).toMatchObject({
      status: 'valid',
      normalized: '1845-06',
      humanLabel: 'June 1845',
    });
    expect(parseNaturalHistoricalDate('1845-06-14')).toMatchObject({
      status: 'valid',
      normalized: '1845-06-14',
      humanLabel: 'June 14, 1845',
    });
    expect(parseNaturalHistoricalDate('1842~')).toMatchObject({
      status: 'valid',
      normalized: '1842~',
      humanLabel: 'About 1842',
    });
    expect(parseNaturalHistoricalDate('1842?')).toMatchObject({
      status: 'valid',
      normalized: '1842?',
      humanLabel: '1842 (uncertain)',
    });
    expect(parseNaturalHistoricalDate('184X')).toMatchObject({
      status: 'valid',
      normalized: '184X',
      humanLabel: '1840s',
    });
    expect(parseNaturalHistoricalDate('1840s')).toMatchObject({
      status: 'suggestion',
      normalized: '184X',
      humanLabel: '1840s',
    });
    expect(parseNaturalHistoricalDate('about 1842')).toMatchObject({
      status: 'suggestion',
      normalized: '1842~',
      humanLabel: 'About 1842',
    });
    expect(parseNaturalHistoricalDate('c. June 14, 1842')).toMatchObject({
      status: 'suggestion',
      normalized: '1842-06-14~',
      humanLabel: 'About June 14, 1842',
    });
    expect(parseNaturalHistoricalDate('June 14, 1845')).toMatchObject({
      status: 'suggestion',
      normalized: '1845-06-14',
      humanLabel: 'June 14, 1845',
    });
    expect(parseNaturalHistoricalDate('14 Jun 1845')).toMatchObject({
      status: 'suggestion',
      normalized: '1845-06-14',
      humanLabel: 'June 14, 1845',
    });
    expect(parseNaturalHistoricalDate('June 1845')).toMatchObject({
      status: 'suggestion',
      normalized: '1845-06',
      humanLabel: 'June 1845',
    });
    expect(parseNaturalHistoricalDate('6/14/1845')).toMatchObject({
      status: 'suggestion',
      normalized: '1845-06-14',
      humanLabel: 'June 14, 1845',
    });
    expect(parseNaturalHistoricalDate('2099').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('2099').hint).toContain('in the future');
    expect(parseNaturalHistoricalDate('1845-02-30').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('sometime in summer').status).toBe('invalid');
    expect(hasInvalidVitalDate('sometime', '', false)).toBe(true);
    expect(hasInvalidVitalDate('1845', '1845-99-99', false)).toBe(true);
    expect(hasInvalidVitalDate('1845', '1845-99-99', true)).toBe(false);
  });

  it('catches reversed years, decades, same-year month/day inversions, and >125y lifespans', () => {
    expect(checkVitalDateChronology('1900', '1850', false)).toContain('earlier than birth date');
    expect(checkVitalDateChronology('1880s', '1850', false)).toContain('earlier than birth date');
    expect(checkVitalDateChronology('1845-10-12', '1845-03-01', false)).toContain('earlier than birth date');
    expect(checkVitalDateChronology('1845-06-20', '1845-06-10', false)).toContain('earlier than birth date');
    expect(checkVitalDateChronology('1800', '1950', false)).toContain('exceeds 125 years');
    expect(checkVitalDateChronology('1845-06-14', '1915-03-01', false)).toBeNull();
    expect(checkVitalDateChronology('1900', '1850', true)).toBeNull();
  });

  it('formats preview lifespan cleanly without leaking raw gibberish', () => {
    expect(formatPersonPreviewLifespan('1984', '', true)).toBe('Living · Privacy Protected');
    expect(formatPersonPreviewLifespan('about 1842', 'June 14, 1915', false)).toBe(
      'About 1842 – June 14, 1915'
    );
    expect(formatPersonPreviewLifespan('1842', '', false)).toBe('b. 1842');
    expect(formatPersonPreviewLifespan('', '1915', false)).toBe('d. 1915');
    expect(formatPersonPreviewLifespan('not a date', '', false)).toBe('Dates not entered yet');
  });

  it('auto-syncs full name only while linked and suggests smart edit & create summaries', () => {
    expect(computeSyncedFullName('Abraham', 'Lincoln', 'Abraham Lincoln', 'Abe', 'Lincoln')).toBe(
      'Abe Lincoln'
    );
    expect(
      computeSyncedFullName('Abraham', 'Lincoln', 'Abraham T. Lincoln Sr.', 'Abe', 'Lincoln')
    ).toBeNull();

    const base = {
      full_name: 'Abraham Lincoln',
      given_name: 'Abraham',
      surname: 'Lincoln',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      alt_names: ['Abe'],
      is_living: false,
      sex: 'M',
      lineage_group: 'ancestor',
      pronunciation: null,
    };
    expect(suggestPersonEditSummary(base, base).changedCount).toBe(0);
    expect(suggestPersonEditSummary(base, { ...base, birth_edtf: '1809' }).suggestedSummary).toBe(
      'Updated birth date'
    );
    expect(
      suggestPersonEditSummary(base, { ...base, alt_names: ['Abe', 'Honest Abe'] }, { citationChanged: true })
        .suggestedSummary
    ).toBe('Updated nicknames and source status');
    expect(suggestPersonEditSummary(base, { ...base, sex: 'U' }).suggestedSummary).toBe('Updated sex');
    expect(
      suggestPersonEditSummary(base, {
        ...base,
        full_name: 'Abe Lincoln',
        given_name: 'Abe',
        birth_edtf: '1809',
        death_edtf: '1865',
      }).suggestedSummary
    ).toBe('Updated name, birth date, and 1 more');

    expect(
      buildPersonCreateSummarySuggestions(
        'Martha Alder',
        { relation: 'parent', anchorPersonName: 'Abraham Lincoln' },
        'create'
      )[0]
    ).toBe('Added Martha Alder as parent of Abraham Lincoln');
    expect(
      buildPersonCreateSummarySuggestions(
        'Mary Todd',
        { relation: 'spouse', anchorPersonName: 'Abraham Lincoln' },
        'link'
      )[0]
    ).toBe('Linked Mary Todd as spouse of Abraham Lincoln');
  });
});

describe('Person authoring & editing UX behavioral flows', () => {
  it('renders PersonLivePreviewCard cleanly for create, child, spouse, and link modes', () => {
    const c = mountEl(
      <div>
        <PersonLivePreviewCard
          fullName="Martha Alder"
          birthEdtf="about 1842"
          deathEdtf="June 14, 1915"
          isLiving={false}
          hasPrimarySource
          altNames={['Marty']}
          relativeContext={{
            anchorPersonId: 'per_abraham',
            anchorPersonName: 'Abraham Lincoln',
            relation: 'parent',
          }}
        />
        <PersonLivePreviewCard
          fullName="Willie Lincoln"
          birthEdtf="1850"
          deathEdtf="1862"
          isLiving={false}
          hasPrimarySource={false}
          relativeContext={{
            anchorPersonId: 'per_abraham',
            anchorPersonName: 'Abraham Lincoln',
            relation: 'child',
          }}
        />
        <PersonLivePreviewCard
          fullName=""
          birthEdtf=""
          deathEdtf=""
          isLiving={false}
          hasPrimarySource
          isLinkMode
          relativeContext={{
            anchorPersonId: 'per_abraham',
            anchorPersonName: 'Abraham Lincoln',
            relation: 'spouse',
          }}
        />
      </div>
    );

    expect(c.textContent).toContain('Martha Alder');
    expect(c.textContent).toContain('About 1842 – June 14, 1915');
    expect(c.textContent).toContain('parent of');
    expect(c.textContent).toContain('child of');
    expect(c.textContent).toContain('Choose a relative below');
    expect(c.textContent).toContain('spouse of');
  });

  it('preserves death date across Living toggle, reveals errors on submit click, and guards discard in sticky footer', () => {
    let closed = false;
    let createCalls = 0;
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      createEntity: async (_t, body) => {
        createCalls += 1;
        return {
          entity: body.data,
          revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
          etag: '"r2"',
        };
      },
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <CreateEntityModal
          open
          defaultKind="person"
          onClose={() => {
            closed = true;
          }}
        />
      </ArchiveProvider>
    );

    const inputs = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [givenInput, surnameInput, birthInput, deathInput, noteInput] = inputs;
    setInput(givenInput!, 'Martha');
    setInput(surnameInput!, 'Alder');
    setInput(birthInput!, 'about 1842');
    setInput(deathInput!, 'June 14, 1915');

    // Toggle Living then back to Deceased via native radio — death date must be restored!
    const livingRadio = findRadioByLabel(c, 'Living person');
    const deceasedRadio = findRadioByLabel(c, 'Deceased ancestor');
    expect(livingRadio).not.toBeUndefined();
    expect(deceasedRadio).not.toBeUndefined();

    act(() => {
      livingRadio?.click();
    });
    expect(c.querySelector('[data-testid="living-privacy-shield"]')).not.toBeNull();

    act(() => {
      deceasedRadio?.click();
    });
    const restoredDeathInput = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'))[3];
    expect(restoredDeathInput?.value).toBe('June 14, 1915');

    // Invalid date blocks submission when Save is clicked and reveals inline hint
    setInput(birthInput!, 'not a real date');
    setInput(noteInput!, 'Added Martha');
    expect(c.textContent).toContain('Finish entering a valid date');
    const submitBtn = c.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(submitBtn?.disabled).toBe(false);
    act(() => {
      submitBtn?.click();
    });
    expect(createCalls).toBe(0);
    expect(c.textContent).toContain('Try a year like 1845');

    // Cancel opens sticky-footer discard guard and repeated Cancel does NOT silently close
    const cancelBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
    act(() => {
      cancelBtn?.click();
    });
    expect(c.textContent).toContain('Unsaved entry — discard what you typed?');
    expect(closed).toBe(false);

    // Click Discard & Close closes cleanly
    const discardBtn = Array.from(c.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Discard & Close')
    );
    act(() => {
      discardBtn?.click();
    });
    expect(closed).toBe(true);
  });

  it('allows typing multi-word comma-separated nicknames and removing chips in EntityEditDrawer', () => {
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      updateEntity: async (_t, _id, body) => ({
        ok: true,
        entity: body.data,
        revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
        etag: '"r2"',
      }),
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <EntityEditDrawer
          open
          entityType="person"
          entityId="per_abraham"
          revisionId={1}
          initialData={bundle.people[0] as unknown as Record<string, unknown>}
          title="Abraham Lincoln"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const altInput = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]')).find((el) =>
      el.placeholder.includes('Honest Abe')
    )!;
    setInput(altInput, 'Abe, Honest Abe, ');
    // Raw trailing comma & space must NOT be eaten while typing!
    expect(altInput.value).toBe('Abe, Honest Abe, ');
    expect(c.textContent).toContain('Honest Abe');

    // Clicking × on Honest Abe removes it cleanly
    const removeBtn = c.querySelector<HTMLButtonElement>('button[aria-label="Remove Honest Abe"]');
    expect(removeBtn).not.toBeNull();
    act(() => {
      removeBtn?.click();
    });
    expect(altInput.value).toBe('Abe');
  });

  it('covers empty/short note blur hint, Source Verification radios, Keep Editing, and LinkExistingRelativeFields zero-match + pinned selection', () => {
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      createEntity: async (_t, body) => ({
        entity: body.data,
        revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
        etag: '"r2"',
      }),
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <CreateEntityModal
          open
          defaultKind="person"
          relativeContext={{
            anchorPersonId: 'per_abraham',
            anchorPersonName: 'Abraham Lincoln',
            relation: 'spouse',
          }}
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    // Trigger blur invalid hints on birth & death dates + chronology warning + empty summary blur
    const textInputs = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [givenInput, surnameInput, birthInput, deathInput, noteInput] = textInputs;
    setInput(givenInput!, 'Sarah');
    setInput(surnameInput!, 'Bush');
    setInput(birthInput!, 'bad-date');
    act(() => {
      birthInput!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(c.textContent).toContain('Try a year like 1845');

    setInput(birthInput!, '1900');
    setInput(deathInput!, 'bad-death');
    act(() => {
      deathInput!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(c.textContent).toContain('Try a year like 1845');

    setInput(deathInput!, '1850');
    expect(c.textContent).toContain('earlier than birth date');

    setInput(deathInput!, '1950');
    // Empty note on Person create auto-defaults cleanly; an explicit 2-char note MUST show inline error
    expect(noteInput!.getAttribute('aria-invalid')).toBeNull();
    setInput(noteInput!, 'hi');
    act(() => {
      noteInput!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(noteInput!.getAttribute('aria-invalid')).toBe('true');
    expect(c.textContent).toContain('at least 3 characters');

    // Switch Source Verification radio to Cited and click a quick-note chip
    const citedRadio = findRadioByLabel(c, 'Backed by an original or derivative archival source');
    act(() => {
      citedRadio?.click();
    });
    expect(citedRadio?.checked).toBe(true);

    const censusChip = Array.from(c.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('From census or vital record')
    );
    act(() => {
      censusChip?.click();
    });
    expect(noteInput!.value).toBe('From census or vital record');

    // Trigger Cancel -> Keep Editing restores footer
    const cancelBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
    act(() => {
      cancelBtn?.click();
    });
    const keepBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Keep Editing');
    act(() => {
      keepBtn?.click();
    });
    expect(c.textContent).not.toContain('Unsaved entry — discard what you typed?');

    // Switch to Link existing person tab, select Mary Todd Lincoln, then filter to zero matches
    const linkTab = Array.from(c.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find((b) =>
      b.textContent?.includes('Link existing person')
    );
    act(() => {
      linkTab?.click();
    });
    const selectEl = c.querySelector<HTMLSelectElement>('select');
    setInput(selectEl!, 'per_mary');
    expect(c.textContent).toContain('Mary Todd Lincoln');

    const searchInput = c.querySelector<HTMLInputElement>('input[type="search"]');
    setInput(searchInput!, 'Mary');
    expect(c.textContent).toContain('1 matching person');
    setInput(searchInput!, 'zzzznomatch');
    expect(c.textContent).toContain('No people match');
    // Pinned selected person remains in <select> options even when filtered out
    expect(selectEl?.value).toBe('per_mary');
  });

  it('covers EntityEditDrawer custom full-name reset, Living death-date stash, blur date validation, citation dirty state, smart summary chip, and sticky discard', () => {
    let closed = false;
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      updateEntity: async (_t, _id, body) => ({
        ok: true,
        entity: body.data,
        revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
        etag: '"r2"',
      }),
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <EntityEditDrawer
          open
          entityType="person"
          entityId="per_abraham"
          revisionId={1}
          initialData={bundle.people[0] as unknown as Record<string, unknown>}
          title="Abraham Lincoln"
          onClose={() => {
            closed = true;
          }}
        />
      </ArchiveProvider>
    );

    const textInputs = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [givenInput, surnameInput, fullInput, birthInput] = textInputs;

    // Auto-sync then custom full name + Reset button
    setInput(givenInput!, 'Abe');
    expect(fullInput!.value).toBe('Abe Lincoln');
    setInput(fullInput!, 'Abraham T. Lincoln Sr.');
    setInput(surnameInput!, 'Lincoln');
    expect(fullInput!.value).toBe('Abraham T. Lincoln Sr.');
    const resetBtn = Array.from(c.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Custom · Reset to')
    );
    expect(resetBtn).not.toBeUndefined();
    act(() => {
      resetBtn?.click();
    });
    expect(fullInput!.value).toBe('Abe Lincoln');

    // Toggle Living then back to Deceased via native radio — death date restored!
    const livingRadio = findRadioByLabel(c, 'Living person');
    const deceasedRadio = findRadioByLabel(c, 'Deceased ancestor');
    act(() => {
      livingRadio?.click();
    });
    expect(c.textContent).toContain('Saving as living will clear the recorded death date');
    act(() => {
      deceasedRadio?.click();
    });
    expect(Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'))[4]?.value).toBe(
      '1865-04-15'
    );

    // Invalid birth/death date blur + chronology warning
    setInput(birthInput!, 'not-a-date');
    act(() => {
      birthInput!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(c.textContent).toContain('Finish entering a valid date');
    setInput(birthInput!, '1809-02-12');
    const liveDeathInput = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'))[4]!;
    setInput(liveDeathInput, 'bad-death');
    act(() => {
      liveDeathInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(c.textContent).toContain('Finish entering a valid date');
    setInput(liveDeathInput, '1865-04-15');

    // Switch citation mode -> Family memory, verify auto-filled summary helper in RecordChangeCard
    const familyRadio = findRadioByLabel(c, 'Family story or personal memory');
    act(() => {
      familyRadio?.click();
    });
    expect(c.textContent).toContain('Leave blank to save as “Updated');

    // Cancel opens sticky discard guard (and NOT a duplicate top banner); Keep Editing stays; Discard closes
    const cancelBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
    act(() => {
      cancelBtn?.click();
    });
    expect(c.textContent).toContain('Unsaved changes — discard your edits?');
    const keepBtn = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Keep Editing');
    act(() => {
      keepBtn?.click();
    });
    expect(closed).toBe(false);
    act(() => {
      const nextCancel = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
      nextCancel?.click();
    });
    const discardBtn = Array.from(c.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Discard & Close')
    );
    act(() => {
      discardBtn?.click();
    });
    expect(closed).toBe(true);
  });
});

describe('Person authoring & editing — canonical no-op, validation summary, optional details, and Retry Link idempotency', () => {
  it('handles edge-case natural dates, lowercase decades, and invalid calendar dates', () => {
    expect(parseNaturalHistoricalDate('184x')).toMatchObject({
      status: 'valid',
      normalized: '184X',
      humanLabel: '1840s',
    });
    expect(parseNaturalHistoricalDate('circa 1842')).toMatchObject({
      status: 'suggestion',
      normalized: '1842~',
      humanLabel: 'About 1842',
    });
    expect(parseNaturalHistoricalDate('c. 1845-06')).toMatchObject({
      status: 'suggestion',
      normalized: '1845-06~',
      humanLabel: 'About June 1845',
    });
    expect(parseNaturalHistoricalDate('1845-13-01').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('1845-04-31').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('04/31/1845').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('Feb 30, 1845').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('30 Feb 1845').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('1840s?').status).toBe('invalid');
    expect(parseNaturalHistoricalDate('1845-06?').status).toBe('valid');
    expect(checkVitalDateChronology('1845', '1845-06-14', false)).toBeNull();
    expect(checkVitalDateChronology('1845-06', '1845-05', false)).toContain('earlier than birth date');
  });

  it('matches Gregorian leap-year calendar rules exactly and evaluates vital dates in a single pass', () => {
    // Leap years divisible by 4 (1848, 2024) and by 400 (1600, 2000) accept Feb 29; century non-leaps (1700, 1800, 1900) reject Feb 29.
    for (const year of [1600, 1700, 1800, 1848, 1900, 2000, 2024, 2025]) {
      const expectedFebMax = new Date(Date.UTC(year, 2, 0)).getUTCDate();
      expect(parseNaturalHistoricalDate(`${year}-02-${expectedFebMax}`).status).toBe('valid');
      expect(parseNaturalHistoricalDate(`${year}-02-${expectedFebMax + 1}`).status).toBe('invalid');
    }
    expect(evaluateVitalDates('June 14, 1845', 'about 1918', false)).toEqual({
      chronologyError: null,
      hasInvalidDate: false,
    });
    const reversed = evaluateVitalDates('1900', '1850', false);
    expect(reversed.hasInvalidDate).toBe(false);
    expect(reversed.chronologyError).toContain('earlier than birth date');
    expect(evaluateVitalDates('not-a-date', '1918', false)).toEqual({
      chronologyError: null,
      hasInvalidDate: true,
    });
    expect(evaluateVitalDates('1900', 'bad-death', true)).toEqual({
      chronologyError: null,
      hasInvalidDate: false,
    });
  });

  it('detects canonical no-op date edits, surfaces client-side validation errors, and saves Sex/Branch with auto-defaulted summary', async () => {
    const updatePayloads: Array<{ summary: string; data: Record<string, unknown> }> = [];
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      updateEntity: async (_t, _id, body) => {
        updatePayloads.push({ summary: body.summary, data: body.data });
        return {
          ok: true,
          entity: body.data,
          revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
          etag: '"r2"',
        };
      },
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <EntityEditDrawer
          open
          entityType="person"
          entityId="per_mary"
          revisionId={1}
          initialData={bundle.people[1] as unknown as Record<string, unknown>}
          title="Mary Todd Lincoln"
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const textInputs = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [givenInput, surnameInput, fullInput, birthInput] = textInputs;

    // 1. Re-typing the exact same birth date in natural format triggers canonical no-op notice (0 API calls, 0 error banners)
    setInput(birthInput!, 'December 13, 1818');
    const form = c.querySelector<HTMLFormElement>('form')!;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(c.textContent).toContain('No changes to save. Your entries already match the saved record.');
    expect(updatePayloads).toHaveLength(0);

    // 2. Clearing all name fields and submitting triggers client-side validation error summary
    setInput(givenInput!, '');
    setInput(surnameInput!, '');
    setInput(fullInput!, '');
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(c.textContent).toContain('Enter a name before saving.');
    expect(updatePayloads).toHaveLength(0);

    // 3. Restore name, edit Sex & Family branch, blur nicknames, and submit with blank summary -> auto-defaults summary
    setInput(givenInput!, 'Mary');
    setInput(surnameInput!, 'Todd');
    setInput(fullInput!, 'Mary Todd Lincoln');
    const altInput = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]')).find((el) =>
      el.placeholder.includes('Honest Abe')
    )!;
    setInput(altInput, 'Molly, ');
    act(() => {
      altInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(altInput.value).toBe('Molly');

    const selects = Array.from(c.querySelectorAll<HTMLSelectElement>('select'));
    const [sexSelect, branchSelect] = selects;
    setInput(sexSelect!, 'U');
    setInput(branchSelect!, 'collateral');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0]?.summary).toContain('Updated');
    expect(updatePayloads[0]?.data['sex']).toBe('U');
    expect(updatePayloads[0]?.data['lineage_group']).toBe('collateral');
  });

  it('auto-defaults note on Person create and retries kinship link without duplicating person on partial failure', async () => {
    let createPersonCalls = 0;
    let createKinshipCalls = 0;
    const ds: ArchiveDataSource = {
      loadArchive: async () => ({ bundle, etag: '"r1"', notModified: false }),
      loadReadings: async () => null,
      createEntity: async (entityType, body) => {
        if (entityType !== 'person') {
          createKinshipCalls += 1;
          if (createKinshipCalls === 1) {
            throw new Error('Simulated kinship link network timeout');
          }
          return {
            entity: { ...body.data, id: 'kin_new' },
            revision: { revision_id: asRevisionId(3) } as unknown as RevisionRecord,
            etag: '"r3"',
          };
        }
        createPersonCalls += 1;
        return {
          entity: { ...body.data, id: 'per_thomas_new' },
          revision: { revision_id: asRevisionId(2) } as unknown as RevisionRecord,
          etag: '"r2"',
        };
      },
    };

    const c = mountEl(
      <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle} dataSource={ds}>
        <CreateEntityModal
          open
          defaultKind="person"
          relativeContext={{
            anchorPersonId: 'per_abraham',
            anchorPersonName: 'Abraham Lincoln',
            relation: 'parent',
          }}
          onClose={() => {}}
        />
      </ArchiveProvider>
    );

    const textInputs = Array.from(c.querySelectorAll<HTMLInputElement>('input[type="text"]'));
    const [givenInput, surnameInput, birthInput, deathInput] = textInputs;
    setInput(givenInput!, 'Thomas');
    setInput(surnameInput!, 'Lincoln');
    setInput(birthInput!, '1778');
    setInput(deathInput!, '1851');

    // Submit with blank note -> auto-defaults note, creates person once, fails kinship link -> Retry Link button appears
    const form = c.querySelector<HTMLFormElement>('form')!;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(createPersonCalls).toBe(1);
    expect(createKinshipCalls).toBe(1);
    expect(c.textContent).toContain('Retry Link');

    // Second submit retries ONLY kinship link without duplicating person creation
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(createPersonCalls).toBe(1);
    expect(createKinshipCalls).toBe(2);
  });
});
