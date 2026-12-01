import type { KinshipEdge, RawEvent, RawPerson } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { analyzeTreeHygiene } from './checks.js';

function makePerson(id: string, overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id,
    slug: id,
    full_name: `Person ${id}`,
    surname: 'Alder',
    sex: 'U',
    birth_edtf: '',
    death_edtf: '',
    is_living: false,
    tags: [],
    ...overrides,
  } as unknown as RawPerson;
}

function makeEvent(id: string, overrides: Record<string, unknown> = {}): RawEvent {
  return {
    id,
    type: 'other',
    title: `Event ${id}`,
    edtf_date: '',
    participants: [],
    ...overrides,
  } as unknown as RawEvent;
}

describe('analyzeTreeHygiene behavioral branch coverage', () => {
  it('detects excess parents, adoptive exemptions, parent-child chronology, child marriage, duplicate vitals, and placeholder events', () => {
    const people: RawPerson[] = [
      makePerson('child-1', { full_name: 'Child One', birth_edtf: '1880' }),
      makePerson('mom-1', { full_name: 'Mom One', sex: 'F', birth_edtf: '1872', death_edtf: '1879' }),
      makePerson('mom-2', { full_name: 'Mom Two', sex: 'F', birth_edtf: '1855' }),
      makePerson('dad-1', { full_name: 'Dad One', sex: 'M', birth_edtf: '1850', death_edtf: '1875' }),
      makePerson('dad-2', { full_name: 'Dad Two', sex: 'M', birth_edtf: '1852' }),
      makePerson('adopt-parent', { full_name: 'Adoptive Parent', sex: 'M', birth_edtf: '1878' }),
      makePerson('spouse-young', { full_name: 'Young Spouse', sex: 'F', birth_edtf: '1890' }),
      makePerson('spouse-old', { full_name: 'Older Spouse', sex: 'M', birth_edtf: '1875' }),
    ];

    const kinship: KinshipEdge[] = [
      { id: 'k1', from: 'mom-1', to: 'child-1', relation: 'parent', family_xref: 'F1' } as KinshipEdge,
      { id: 'k1b', from: 'child-1', to: 'mom-1', relation: 'child', family_xref: 'F2' } as KinshipEdge,
      { id: 'k1c', from: 'child-1', to: 'mom-1', relation: 'child', family_xref: 'F3' } as KinshipEdge,
      { id: 'k2', from: 'mom-2', to: 'child-1', relation: 'parent', family_xref: '' } as KinshipEdge,
      { id: 'k3', from: 'dad-1', to: 'child-1', relation: 'parent', family_xref: 'F1' } as KinshipEdge,
      { id: 'k4', from: 'dad-2', to: 'child-1', relation: 'parent', family_xref: 'F4' } as KinshipEdge,
      {
        id: 'k5',
        from: 'adopt-parent',
        to: 'child-1',
        relation: 'parent',
        family_xref: 'F99-ADOP',
      } as KinshipEdge,
    ];

    const events: RawEvent[] = [
      makeEvent('ev-adop', {
        type: 'adoption',
        title: 'Adoption of Child One',
        edtf_date: '1882',
        participants: [
          { person_id: 'child-1', role: 'adoptee' },
          { person_id: 'adopt-parent', role: 'adoptive_parent' },
        ],
      }),
      makeEvent('ev-placeholder', {
        type: 'other',
        title: '  Recorded event for Child One',
        edtf_date: '1885',
        participants: [{ person_id: 'child-1', role: 'subject' }],
      }),
      makeEvent('ev-b1', {
        type: 'birth',
        title: 'Birth 1',
        edtf_date: '1880-01-01',
        participants: [{ person_id: 'child-1', role: 'subject' }],
      }),
      makeEvent('ev-b2', {
        type: 'birth',
        title: 'Birth 2',
        edtf_date: '1880-01-02',
        participants: [
          { person_id: 'child-1', role: 'subject' },
          { person_id: 'mom-1', role: 'mother' },
        ],
      }),
      makeEvent('ev-d1', {
        type: 'death',
        title: 'Death 1',
        edtf_date: '1950',
        participants: [{ person_id: 'child-1', role: 'subject' }],
      }),
      makeEvent('ev-d2', {
        type: 'death',
        title: 'Death 2',
        edtf_date: '',
        participants: [
          { person_id: 'child-1', role: 'subject' },
          { person_id: 'mom-2', role: 'witness' },
        ],
      }),
      makeEvent('ev-m1', {
        type: 'marriage',
        title: 'Marriage 1',
        edtf_date: '1900',
        participants: [
          { person_id: 'spouse-young', role: 'spouse' },
          { person_id: 'spouse-old', role: 'spouse' },
        ],
      }),
      makeEvent('ev-m2', {
        type: 'marriage',
        title: 'Marriage 2',
        edtf_date: 'invalid-date',
        participants: [
          { person_id: 'spouse-young', role: 'spouse' },
          { person_id: 'spouse-old', role: 'spouse' },
        ],
      }),
    ];

    const summary = analyzeTreeHygiene({ people, events, kinship });
    expect(summary.counts.excess_parents).toBe(1);
    expect(summary.counts.parent_child_chronology).toBeGreaterThanOrEqual(3);
    expect(summary.counts.child_marriage).toBe(1);
    expect(summary.counts.duplicate_vital_event).toBe(3);
    expect(summary.counts.placeholder_event).toBe(1);
  });

  it('handles unknown-sex parents, missing birth dates, birth-event fallback, adoptive extra xrefs, and empty vital event dates', () => {
    const people: RawPerson[] = [
      makePerson('child-from-event', { full_name: 'Event Born', birth_edtf: '' }),
      makePerson('child-no-birth', { full_name: 'Undated Child', birth_edtf: '' }),
      makePerson('parent-unknown-sex', {
        full_name: 'Unknown Sex Parent',
        sex: 'U',
        birth_edtf: '',
        death_edtf: '1870',
      }),
      makePerson('adopt-extra', { full_name: 'Adoptive Extra', sex: 'F', birth_edtf: '1860' }),
      makePerson('spouse-no-birth', { full_name: 'Undated Spouse', sex: 'F', birth_edtf: '' }),
      makePerson('spouse-dated', { full_name: 'Dated Spouse', sex: 'M', birth_edtf: '1870' }),
    ];

    const kinship: KinshipEdge[] = [
      {
        id: 'k1',
        from: 'parent-unknown-sex',
        to: 'child-from-event',
        relation: 'parent',
        family_xref: '',
      } as KinshipEdge,
      {
        id: 'k2',
        from: 'parent-unknown-sex',
        to: 'child-no-birth',
        relation: 'parent',
        family_xref: '',
      } as KinshipEdge,
      {
        id: 'k3',
        from: 'adopt-extra',
        to: 'child-from-event',
        relation: 'parent',
        family_xref: 'F10',
      } as KinshipEdge,
      {
        id: 'k4',
        from: 'adopt-extra',
        to: 'child-from-event',
        relation: 'parent',
        family_xref: 'F10-ADOP',
      } as KinshipEdge,
    ];

    const events: RawEvent[] = [
      makeEvent('ev-b1', {
        type: 'birth',
        title: 'Birth 1',
        edtf_date: '1880',
        participants: [{ person_id: 'child-from-event', role: 'subject' }],
      }),
      makeEvent('ev-b2', {
        type: 'birth',
        title: 'Birth 2',
        edtf_date: '',
        participants: [{ person_id: 'child-from-event', role: 'subject' }],
      }),
      makeEvent('ev-m-undated-spouse', {
        type: 'marriage',
        title: 'Marriage',
        edtf_date: '1895',
        participants: [
          { person_id: 'spouse-no-birth', role: 'spouse' },
          { person_id: 'spouse-dated', role: 'spouse' },
        ],
      }),
      makeEvent('ev-placeholder-undated', {
        type: 'other',
        title: 'Recorded event for Undated Child',
        edtf_date: '',
        participants: [{ person_id: 'child-no-birth', role: 'subject' }],
      }),
    ];

    const summary = analyzeTreeHygiene({ people, events, kinship });
    expect(
      summary.warnings.some(
        (w) =>
          w.category === 'parent_child_chronology' &&
          w.message.includes('parent') &&
          w.message.includes('Unknown Sex Parent')
      )
    ).toBe(true);
    expect(summary.counts.duplicate_vital_event).toBe(1);
    expect(summary.counts.placeholder_event).toBe(1);
  });
});
