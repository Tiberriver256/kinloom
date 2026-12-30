import {
  escapeIcsText,
  extractCalendarMilestones,
  extractUpcomingMilestones,
  foldIcsLine,
  type RawEvent,
  type RawPerson,
  serializeMilestonesToIcs,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  escapeIcsTextFast,
  extractCalendarMilestonesFast,
  extractUpcomingMilestonesFast,
  foldIcsLineFast,
  foldTextForLivingScanFast,
  serializeMilestonesToIcsFast,
} from './calendarFastPath.js';

function makePerson(overrides: Partial<RawPerson>): RawPerson {
  return {
    id: 'p-1',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'direct',
    birth_edtf: '1884-02-12',
    death_edtf: '1958-10-03',
    portrait_url: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<RawEvent>): RawEvent {
  return {
    id: 'e-1',
    title: 'Marriage of Sidney Jones and Clara Jones',
    scope: 'family',
    event_kind: 'point_event',
    category: 'marriage',
    edtf_date: '1910-06-20',
    place_id: null,
    summary: 'Married in Springfield.',
    participants: [{ person_id: 'p-1', role: 'spouse' }],
    sources: [],
    ...overrides,
  };
}

describe('calendarFastPath byte-for-byte ICS and privacy parity', () => {
  it('matches foldIcsLine and escapeIcsText across ASCII, multibyte UTF-8, emojis, and lone surrogates', () => {
    const foldCases = [
      '',
      'BEGIN:VEVENT',
      'a'.repeat(25),
      'a'.repeat(74),
      'a'.repeat(75),
      'a'.repeat(76),
      'a'.repeat(200),
      'é'.repeat(37),
      'é'.repeat(38),
      'é'.repeat(80),
      '中'.repeat(25),
      '中'.repeat(26),
      '中'.repeat(60),
      '🎉'.repeat(18),
      '🎉'.repeat(19),
      '🎉'.repeat(40),
      `${'a'.repeat(73)}🎉${'b'.repeat(72)}中${'é'.repeat(40)}`,
      `${'a'.repeat(74)}\uD800${'b'.repeat(80)}\uDC00${'c'.repeat(80)}`,
      'DESCRIPTION:José María Núñez-Sánchez — celebrating 100 years in 東京 🎂, see https://archive.example.org/person/jose-maria-nunez-sanchez',
    ];
    for (const tc of foldCases) {
      expect(foldIcsLineFast(tc)).toBe(foldIcsLine(tc));
    }

    const escCases = [
      '',
      'Plain ASCII Title',
      'Line1\r\nLine2\rLine3\nLine4;semi,comma\\slash\\n',
      '\\\\\r\n\r\n;;,,',
      'Born 1884-02-12\nView in archive: https://archive.example.org/person/sidney-jones',
    ];
    for (const tc of escCases) {
      expect(escapeIcsTextFast(tc)).toBe(escapeIcsText(tc));
    }
  });

  it('matches foldTextForLivingScan on clean ASCII, punctuation, diacritics, and whitespace', () => {
    const cases = [
      '',
      'Sidney Jones',
      '  Sidney   Jones  ',
      "Élodie Marie O'Brien",
      'José María Núñez-Sánchez',
      'Aléx-Garcia',
      'Alex_Garcia/Test',
      'tab\there\nline',
    ];
    const refFold = (v: string) =>
      v
        .normalize('NFKD')
        .replace(/\p{Mn}+/gu, '')
        .replace(/['’‘`\-–—_/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
    for (const tc of cases) {
      expect(foldTextForLivingScanFast(tc)).toBe(refFold(tc));
    }
  });

  it('matches extractCalendarMilestones and serializeMilestonesToIcs byte-for-byte across living-name edge cases', () => {
    const people: RawPerson[] = [
      makePerson({
        id: 'p-dec-1',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        birth_edtf: '1884-02-12',
        death_edtf: '1958-10-03',
      }),
      makePerson({
        id: 'p-dec-superset',
        slug: 'alex-garcia-sr',
        full_name: 'Alex Garcia Sr',
        given_name: 'Alex',
        surname: 'Garcia Sr',
        birth_edtf: '1896-02-29',
        death_edtf: '1970-12-31',
      }),
      makePerson({
        id: 'p-dec-derived-collision',
        slug: 'morgan-chen',
        full_name: 'Morgan Chen',
        given_name: 'Morgan',
        surname: 'Chen',
        birth_edtf: '1875-05-05',
        death_edtf: '1945-01-01',
      }),
      makePerson({
        id: 'p-dec-unicode',
        slug: 'jose-nunez',
        full_name: 'José María Núñez-Sánchez',
        given_name: 'José María',
        surname: 'Núñez-Sánchez',
        birth_edtf: '1880-08-15',
        death_edtf: '1952-09-22',
      }),
      makePerson({
        id: 'p-liv-explicit',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: ['Lexi Garcia', 'Sunny'],
        is_living: true,
        birth_edtf: '1992-06-18',
        death_edtf: '',
      }),
      makePerson({
        id: 'p-liv-cutoff',
        slug: 'zhang-wei',
        full_name: '张伟',
        given_name: '张',
        surname: '伟',
        is_living: false,
        birth_edtf: '1988-07-04',
        death_edtf: '',
      }),
      makePerson({
        id: 'p-liv-derived',
        slug: 'morgan-lee-chen',
        full_name: 'Morgan Lee Chen',
        given_name: 'Morgan Lee',
        surname: 'Chen',
        is_living: true,
        birth_edtf: '1980-01-01',
        death_edtf: '',
      }),
      makePerson({
        id: 'p-liv-derived-active',
        slug: 'riley-jordan-miller',
        full_name: 'Riley Jordan Miller',
        given_name: 'Riley Jordan',
        surname: 'Miller',
        is_living: true,
        birth_edtf: '1990-04-04',
        death_edtf: '',
      }),
      makePerson({
        id: 'p-liv-diacritic',
        slug: 'elodie-obrien',
        full_name: "Élodie Marie O'Brien",
        given_name: 'Élodie Marie',
        surname: "O'Brien",
        is_living: true,
        birth_edtf: '1995-02-02',
        death_edtf: '',
      }),
    ];

    const events: RawEvent[] = [
      // Safe deceased marriage
      makeEvent({
        id: 'e-safe',
        title: 'Marriage of Sidney Jones and Clara Jones',
        edtf_date: '1910-06-20',
        summary: 'Married in Springfield, Illinois; witnesses recorded.',
        participants: [{ person_id: 'p-dec-1', role: 'spouse' }],
      }),
      // Safe deceased superset name ("Alex Garcia Sr" must NOT be blocked by living "Alex Garcia")
      makeEvent({
        id: 'e-superset-safe',
        title: 'Marriage of Alex Garcia Sr and Maria Garcia',
        edtf_date: '1920-04-10',
        summary: 'Historical parish marriage.',
        participants: [{ person_id: 'p-dec-superset', role: 'spouse' }],
      }),
      // Safe deceased derived collision ("Morgan Chen" is deceased, living is "Morgan Lee Chen")
      makeEvent({
        id: 'e-derived-collision-safe',
        title: 'Anniversary of Morgan Chen',
        edtf_date: '1985-05-05',
        summary: 'Memorial anniversary for Morgan Chen.',
        participants: [{ person_id: 'p-dec-derived-collision', role: 'honoree' }],
      }),
      // Safe historical event before living Riley Miller's minYear (1988)
      makeEvent({
        id: 'e-before-minyear',
        title: 'Marriage of Riley Miller in 1925',
        edtf_date: '1925-07-01',
        summary: 'Unrelated historical namesake.',
        participants: [{ person_id: 'p-dec-1', role: 'witness' }],
      }),
      // Blocked: after Riley Miller's minYear (1988)
      makeEvent({
        id: 'e-after-minyear-leak',
        title: 'Wedding of Riley Miller',
        edtf_date: '2015-07-01',
        summary: 'Modern wedding.',
        participants: [],
      }),
      // Blocked: exact living single-word alt_name ("Sunny")
      makeEvent({
        id: 'e-single-alt-leak',
        title: 'Family Anniversary',
        category: 'anniversary',
        edtf_date: '2012-03-03',
        summary: 'Hosted by Sunny at the lake.',
        participants: [],
      }),
      // Blocked: diacritic + punctuation folded leak ("Aléx-Garcia" -> "alex garcia")
      makeEvent({
        id: 'e-folded-leak',
        title: 'Wedding of Aléx-Garcia',
        edtf_date: '2016-08-08',
        summary: 'Private ceremony.',
        participants: [],
      }),
      // Blocked: folded non-ASCII living person ("Elodie Marie O Brien")
      makeEvent({
        id: 'e-diacritic-person-leak',
        title: 'Anniversary with Elodie Marie O Brien',
        edtf_date: '2018-09-09',
        summary: 'Dinner.',
        participants: [],
      }),
      // Blocked: pure non-ASCII living person ("张伟")
      makeEvent({
        id: 'e-cjk-leak',
        title: 'Wedding milestone of 张伟',
        edtf_date: '2019-10-10',
        summary: 'Ceremony.',
        participants: [],
      }),
      // Blocked: Unicode long-s U+017F folding to 's' in "Alex Garcia" / "Sunny"
      makeEvent({
        id: 'e-long-s-leak',
        title: 'Anniversary hosted by \u017funny',
        category: 'anniversary',
        edtf_date: '2020-11-11',
        summary: 'Reception.',
        participants: [],
      }),
      // Blocked: direct living participant
      makeEvent({
        id: 'e-living-participant',
        title: 'Golden Anniversary',
        edtf_date: '2018-01-01',
        summary: 'Safe text.',
        participants: [{ person_id: 'p-liv-explicit', role: 'spouse' }],
      }),
    ];

    const input = {
      people,
      events,
      referenceYear: 2026,
    };
    const expectedMilestones = extractCalendarMilestones(input);
    const actualMilestones = extractCalendarMilestonesFast(input);
    expect(actualMilestones).toEqual(expectedMilestones);

    const icsOptions = {
      calendarName: 'José María & Family Archive Milestones; Special, Line\\Test',
      calendarDescription:
        'Recurring historical birthdays, anniversaries, and memorials from José María Núñez-Sánchez Archive — celebrating 100+ years 🎂.',
      siteOrigin: 'https://archive.example.org///',
      dtstampDate: new Date(Date.UTC(2026, 5, 15, 12, 0, 0)),
    };
    expect(serializeMilestonesToIcsFast(actualMilestones, icsOptions)).toBe(
      serializeMilestonesToIcs(expectedMilestones, icsOptions)
    );
  });

  it('handles zero living people and zero candidate anniversary events cleanly', () => {
    const deceasedOnly: RawPerson[] = [
      makePerson({ id: 'p-1', birth_edtf: '1884-02-12', death_edtf: '1958-10-03' }),
    ];
    const events: RawEvent[] = [makeEvent({ id: 'e-1', edtf_date: '1910-06-20' })];

    expect(extractCalendarMilestonesFast({ people: deceasedOnly, events, referenceYear: 2026 })).toEqual(
      extractCalendarMilestones({ people: deceasedOnly, events, referenceYear: 2026 })
    );

    expect(extractCalendarMilestonesFast({ people: deceasedOnly, events: [], referenceYear: 2026 })).toEqual(
      extractCalendarMilestones({ people: deceasedOnly, events: [], referenceYear: 2026 })
    );
  });

  it('matches extractUpcomingMilestones across year boundaries, leap years, 0/14/365-day windows, and living privacy', () => {
    const people: RawPerson[] = [
      makePerson({
        id: 'p-feb29',
        slug: 'leap-ancestor',
        full_name: 'Clara Leap Ancestor',
        given_name: 'Clara',
        surname: 'Ancestor',
        birth_edtf: '1896-02-29',
        death_edtf: '1970-12-31',
      }),
      makePerson({
        id: 'p-newyear',
        slug: 'new-year-ancestor',
        full_name: 'Arthur NewYear',
        given_name: 'Arthur',
        surname: 'NewYear',
        birth_edtf: '1880-01-03',
        death_edtf: '1950-06-18',
      }),
      makePerson({
        id: 'p-living',
        slug: 'elodie-obrien',
        full_name: "Élodie Marie O'Brien",
        given_name: 'Élodie Marie',
        surname: "O'Brien",
        alt_names: ["Elodie O'Brien"],
        is_living: true,
        birth_edtf: '1994-01-02',
        death_edtf: '',
      }),
    ];
    const events: RawEvent[] = [
      makeEvent({
        id: 'e-safe-dec',
        title: 'Marriage of Clara Ancestor and Arthur NewYear',
        edtf_date: '1920-12-28',
        summary: 'Winter wedding.',
        participants: [{ person_id: 'p-feb29', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e-leak-jan',
        title: 'Anniversary noted by Elodie O Brien',
        edtf_date: '1945-01-04',
        summary: 'Private note.',
        participants: [{ person_id: 'p-newyear', role: 'subject' }],
      }),
    ];

    const cases: Array<{ fromDate: Date; windowDays?: number }> = [
      { fromDate: new Date('2026-12-25T12:00:00.000Z'), windowDays: 14 },
      { fromDate: new Date('2024-02-25T00:00:00.000Z'), windowDays: 14 },
      { fromDate: new Date('2025-02-25T00:00:00.000Z'), windowDays: 14 },
      { fromDate: new Date('2026-06-18T00:00:00.000Z'), windowDays: 0 },
      { fromDate: new Date('2023-06-15T00:00:00.000Z'), windowDays: 365 },
      { fromDate: new Date('2026-06-15T00:00:00.000Z'), windowDays: 365 },
    ];
    for (const c of cases) {
      const input = {
        people,
        events,
        referenceYear: 2026,
        fromDate: c.fromDate,
        windowDays: c.windowDays,
      };
      expect(extractUpcomingMilestonesFast(input)).toEqual(extractUpcomingMilestones(input));
    }
  });

  it('handles category filters, invalid fromDate, fallback display names, non-point/non-personal events, and helper edge cases', () => {
    const people: RawPerson[] = [
      makePerson({
        id: 'p_nofull',
        slug: 'clara-alder',
        full_name: '   ',
        given_name: 'Clara',
        surname: 'Alder',
        birth_edtf: '1880-06-18',
        death_edtf: '1950-06-19',
      }),
      makePerson({
        id: 'p_living_placeholder',
        slug: 'living-1',
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        is_living: false,
        birth_edtf: '1880-06-18',
        death_edtf: '1950-06-19',
      }),
      makePerson({
        id: 'p_empty_name',
        slug: 'empty-1',
        full_name: '',
        given_name: '',
        surname: '',
        birth_edtf: '1880-06-18',
        death_edtf: '1950-06-19',
      }),
      makePerson({
        id: 'p_liv_short',
        slug: 'li-wu',
        full_name: 'Li A Wu',
        given_name: 'Li',
        surname: 'Wu',
        alt_names: ['  ', 'Li Wu'],
        is_living: true,
        birth_edtf: '1995-06-18',
        death_edtf: '',
      }),
      makePerson({
        id: 'p_liv_nosurname',
        slug: 'only-given',
        full_name: 'Jordan',
        given_name: 'Jordan',
        surname: '',
        is_living: true,
        birth_edtf: '1996-06-18',
        death_edtf: '',
      }),
    ];
    const events: RawEvent[] = [
      makeEvent({
        id: 'e_non_point',
        event_kind: 'residence_anchor',
        scope: 'personal',
        category: 'anniversary',
        edtf_date: '1910-06-18',
        participants: [{ person_id: 'p_nofull', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e_global_scope',
        event_kind: 'point_event',
        scope: 'global',
        category: 'anniversary',
        edtf_date: '1910-06-18',
        participants: [{ person_id: 'p_nofull', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e_non_anniv',
        event_kind: 'point_event',
        scope: 'personal',
        category: 'census',
        edtf_date: '1910-06-18',
        participants: [{ person_id: 'p_nofull', role: 'head' }],
      }),
      makeEvent({
        id: 'e_no_exact_day',
        event_kind: 'point_event',
        scope: 'family',
        category: 'marriage',
        edtf_date: '1910',
        participants: [{ person_id: 'p_nofull', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e_empty_title',
        title: '   ',
        event_kind: 'point_event',
        scope: 'family',
        category: 'marriage',
        edtf_date: '1910-06-20',
        participants: [{ person_id: 'p_missing_id', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e_valid_nosum',
        title: 'Alder Homestead Wedding',
        summary: '',
        event_kind: 'point_event',
        scope: 'family',
        category: 'marriage',
        edtf_date: '1910-06-21',
        participants: [{ person_id: 'p_nofull', role: 'spouse' }],
      }),
      makeEvent({
        id: 'e_valid_tie',
        title: 'Alder Homestead Wedding',
        summary: '',
        event_kind: 'point_event',
        scope: 'family',
        category: 'marriage',
        edtf_date: '1910-06-21',
        participants: [{ person_id: 'p_nofull', role: 'spouse' }],
      }),
    ];

    // Category subsets: birthday only, memorial only, anniversary only
    for (const categories of [['birthday'], ['memorial'], ['anniversary']] as const) {
      const input = {
        people,
        events,
        referenceYear: 2026,
        categories: [...categories],
      };
      expect(extractCalendarMilestonesFast(input)).toEqual(extractCalendarMilestones(input));
    }

    // Invalid fromDate returns empty list
    expect(
      extractUpcomingMilestonesFast({
        people,
        events,
        referenceYear: 2026,
        fromDate: new Date(Number.NaN),
      })
    ).toEqual([]);
  });
});
