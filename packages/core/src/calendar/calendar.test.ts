import { describe, expect, it } from 'vitest';
import type { RawEvent, RawPerson } from '../schemas/entities.js';
import {
  extractCalendarMilestones,
  extractUpcomingMilestones,
  parseExactCalendarDay,
} from './extractMilestones.js';
import { escapeIcsText, foldIcsLine, serializeMilestonesToIcs } from './serializeIcs.js';

function makePerson(overrides: Partial<RawPerson>): RawPerson {
  return {
    id: 'p-1',
    slug: 'abraham-lincoln',
    full_name: 'Abraham Lincoln',
    given_name: 'Abraham',
    surname: 'Lincoln',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'direct',
    birth_edtf: '1809-02-12',
    death_edtf: '1865-04-15',
    portrait_url: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<RawEvent>): RawEvent {
  return {
    id: 'e-1',
    title: 'Marriage of Abraham Lincoln and Mary Todd',
    scope: 'family',
    event_kind: 'point_event',
    category: 'marriage',
    edtf_date: '1842-11-04',
    place_id: null,
    summary: 'Married in Springfield, Illinois.',
    participants: [{ person_id: 'p-1', role: 'spouse' }],
    sources: [],
    ...overrides,
  };
}

describe('parseExactCalendarDay', () => {
  it('accepts strict exact-day YYYY-MM-DD dates including leap day', () => {
    expect(parseExactCalendarDay('1809-02-12')).toEqual({
      year: 1809,
      month: 2,
      day: 12,
      isoDate: '1809-02-12',
    });
    expect(parseExactCalendarDay('2000-02-29')).toEqual({
      year: 2000,
      month: 2,
      day: 29,
      isoDate: '2000-02-29',
    });
  });

  it('rejects approximate, uncertain, year-only, month-only, decade, interval, and invalid dates', () => {
    expect(parseExactCalendarDay('')).toBeNull();
    expect(parseExactCalendarDay(null)).toBeNull();
    expect(parseExactCalendarDay(undefined)).toBeNull();
    expect(parseExactCalendarDay('1884')).toBeNull();
    expect(parseExactCalendarDay('1884-02')).toBeNull();
    expect(parseExactCalendarDay('1884-02-12~')).toBeNull();
    expect(parseExactCalendarDay('1884-02-12?')).toBeNull();
    expect(parseExactCalendarDay('1884-02-12%')).toBeNull();
    expect(parseExactCalendarDay('188X-02-12')).toBeNull();
    expect(parseExactCalendarDay('1884-02-12/1885-01-01')).toBeNull();
    expect(parseExactCalendarDay('1999-02-29')).toBeNull();
    expect(parseExactCalendarDay('1999-13-01')).toBeNull();
    expect(parseExactCalendarDay('0999-01-01')).toBeNull();
  });
});

describe('extractCalendarMilestones', () => {
  const deceased = makePerson({
    id: 'p-deceased',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    birth_edtf: '1884-02-12',
    death_edtf: '1958-10-03',
  });

  const livingExplicit = makePerson({
    id: 'p-living-flag',
    slug: 'alex-garcia',
    full_name: 'Alex Garcia',
    given_name: 'Alex',
    surname: 'Garcia',
    is_living: true,
    birth_edtf: '1992-06-18',
    death_edtf: '',
  });

  const livingByCutoff = makePerson({
    id: 'p-living-cutoff',
    slug: 'zhang-wei',
    full_name: 'Zhang Wei',
    given_name: 'Zhang',
    surname: 'Wei',
    is_living: false,
    birth_edtf: '1985-07-04',
    death_edtf: '',
  });

  const approxPerson = makePerson({
    id: 'p-approx',
    slug: 'approx-ancestor',
    full_name: 'Martha Lyford',
    given_name: 'Martha',
    surname: 'Lyford',
    birth_edtf: '1625~',
    death_edtf: '1693-04',
  });

  const marriageEvent = makeEvent({
    id: 'e-marriage',
    title: 'Marriage of Sidney Jones and Clara Jones',
    category: 'marriage',
    edtf_date: '1910-06-20',
    participants: [{ person_id: 'p-deceased', role: 'spouse' }],
  });

  const livingMarriageEvent = makeEvent({
    id: 'e-living-marriage',
    title: 'Wedding of Alex Garcia',
    category: 'marriage',
    edtf_date: '2018-08-10',
    participants: [{ person_id: 'p-living-flag', role: 'spouse' }],
  });

  const approxMarriageEvent = makeEvent({
    id: 'e-approx-marriage',
    title: 'Marriage of Martha Lyford',
    category: 'marriage',
    edtf_date: '1649-05-01~',
    participants: [{ person_id: 'p-approx', role: 'spouse' }],
  });

  const nonMilestoneEvent = makeEvent({
    id: 'e-census',
    title: '1920 Federal Census',
    category: 'census',
    edtf_date: '1920-01-15',
    participants: [{ person_id: 'p-deceased', role: 'resident' }],
  });

  it('excludes all living people by default (fail-closed) and skips approximate/partial EDTF dates', () => {
    const milestones = extractCalendarMilestones({
      people: [deceased, livingExplicit, livingByCutoff, approxPerson],
      events: [marriageEvent, livingMarriageEvent, approxMarriageEvent, nonMilestoneEvent],
      referenceYear: 2026,
    });

    expect(milestones.map((m) => m.id)).toEqual([
      'birthday-p-deceased',
      'anniversary-e-marriage',
      'memorial-p-deceased',
    ]);
    expect(milestones[0]?.title).toBe("Sidney Jones' Birthday");
    expect(milestones.every((m) => !m.isLiving)).toBe(true);
  });

  it('includes living relatives only when includeLiving is explicitly true', () => {
    const milestones = extractCalendarMilestones({
      people: [deceased, livingExplicit, livingByCutoff],
      events: [marriageEvent, livingMarriageEvent],
      referenceYear: 2026,
      includeLiving: true,
    });

    const ids = milestones.map((m) => m.id);
    expect(ids).toContain('birthday-p-living-flag');
    expect(ids).toContain('birthday-p-living-cutoff');
    expect(ids).toContain('anniversary-e-living-marriage');
  });

  it('filters by requested milestone categories', () => {
    const onlyBirthdays = extractCalendarMilestones({
      people: [deceased],
      events: [marriageEvent],
      referenceYear: 2026,
      categories: ['birthday'],
    });
    expect(onlyBirthdays.map((m) => m.category)).toEqual(['birthday']);
  });
});

describe('extractUpcomingMilestones', () => {
  it('returns public-safe milestones within 14 days including year wraparound and skips living people', () => {
    const people = [
      makePerson({
        id: 'p-dec',
        slug: 'dec-ancestor',
        full_name: 'Samuel Lincoln',
        birth_edtf: '1622-12-28',
        death_edtf: '1690-05-26',
      }),
      makePerson({
        id: 'p-jan',
        slug: 'jan-ancestor',
        full_name: 'Mary Todd',
        birth_edtf: '1818-01-04',
        death_edtf: '1882-07-16',
      }),
      makePerson({
        id: 'p-living-jan',
        slug: 'living-relative',
        full_name: 'Alex Garcia',
        is_living: true,
        birth_edtf: '1990-01-02',
        death_edtf: '',
      }),
    ];

    const upcoming = extractUpcomingMilestones({
      people,
      events: [],
      referenceYear: 2026,
      fromDate: new Date(Date.UTC(2026, 11, 25)), // 2026-12-25
      windowDays: 14,
    });

    expect(upcoming.map((m) => ({ id: m.id, date: m.occurrenceDate, display: m.displayDate }))).toEqual([
      { id: 'birthday-p-dec', date: '2026-12-28', display: 'Dec 28' },
      { id: 'birthday-p-jan', date: '2027-01-04', display: 'Jan 4' },
    ]);
  });
});

describe('serializeMilestonesToIcs', () => {
  it('emits RFC 5545 VCALENDAR with stable UIDs, RRULE:FREQ=YEARLY, canonical links, CRLF, and line folding', () => {
    const milestones = extractCalendarMilestones({
      people: [
        makePerson({
          id: 'p-lincoln',
          slug: 'abraham-lincoln',
          full_name: 'Abraham Lincoln, Jr.; "Honest Abe"',
          birth_edtf: '1809-02-12',
          death_edtf: '1865-04-15',
        }),
      ],
      events: [],
      referenceYear: 2026,
    });

    const ics = serializeMilestonesToIcs(milestones, {
      calendarName: 'Lincoln & Todd Family Milestones',
      siteOrigin: 'https://archive.example.org/',
      dtstampDate: new Date(Date.UTC(2026, 5, 1, 12, 0, 0)),
    });

    expect(ics).toContain('BEGIN:VCALENDAR\r\n');
    expect(ics).toContain('VERSION:2.0\r\n');
    expect(ics).toContain('PRODID:-//Kinloom//Family Archive Calendar//EN\r\n');
    expect(ics).toContain('BEGIN:VEVENT\r\n');
    expect(ics).toContain('UID:kinloom-birthday-p-lincoln@archive.example.org\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:18090212\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:18090213\r\n');
    expect(ics).toContain('RRULE:FREQ=YEARLY\r\n');
    expect(ics).toContain('URL:https://archive.example.org/person/abraham-lincoln\r\n');
    expect(ics).toContain('END:VCALENDAR\r\n');

    // Every physical line must be <= 75 UTF-8 octets
    const encoder = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      expect(encoder.encode(line).byteLength).toBeLessThanOrEqual(75);
    }
  });

  it('escapes RFC 5545 special characters and folds long UTF-8 lines safely', () => {
    expect(escapeIcsText('a\\b;c,d\ne')).toBe('a\\\\b\\;c\\,d\\ne');
    const longLine = `SUMMARY:${'A'.repeat(120)}`;
    const folded = foldIcsLine(longLine);
    expect(folded).toContain('\r\n ');
    expect(folded.replaceAll('\r\n ', '')).toBe(longLine);
  });
});
