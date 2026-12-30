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

  it('excludes all living people (fail-closed) and skips approximate/partial EDTF dates', () => {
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
  });

  it('excludes anniversary events whose title or summary names a living person even without living participants', () => {
    const livingWithAlt = makePerson({
      id: 'p-living-alt',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: ['Lexi Garcia'],
      is_living: true,
      birth_edtf: '1992-06-18',
      death_edtf: '',
    });

    const unlinkedTitleLeak = makeEvent({
      id: 'e-title-leak',
      title: 'Marriage of Sidney Jones and Alex Garcia',
      category: 'marriage',
      edtf_date: '2015-06-20',
      summary: 'Ceremony in Springfield.',
      participants: [],
    });

    const deceasedOnlySummaryLeak = makeEvent({
      id: 'e-summary-leak',
      title: 'Family Anniversary Celebration',
      category: 'anniversary',
      edtf_date: '2016-06-21',
      summary: 'Hosted by Sidney Jones with Lexi Garcia attending.',
      participants: [{ person_id: 'p-deceased', role: 'honoree' }],
    });

    const diacriticTitleLeak = makeEvent({
      id: 'e-diacritic-leak',
      title: 'Wedding of Aléx-Garcia',
      category: 'marriage',
      edtf_date: '2017-06-22',
      summary: 'Private ceremony.',
      participants: [],
    });

    const milestones = extractCalendarMilestones({
      people: [deceased, livingWithAlt],
      events: [marriageEvent, unlinkedTitleLeak, deceasedOnlySummaryLeak, diacriticTitleLeak],
      referenceYear: 2026,
    });

    expect(milestones.map((m) => m.id)).toEqual([
      'birthday-p-deceased',
      'anniversary-e-marriage',
      'memorial-p-deceased',
    ]);

    // Verify extractUpcomingMilestones also excludes unlinked living-name leaks
    const upcoming = extractUpcomingMilestones({
      people: [deceased, livingWithAlt],
      events: [marriageEvent, unlinkedTitleLeak, deceasedOnlySummaryLeak, diacriticTitleLeak],
      referenceYear: 2026,
      fromDate: new Date(Date.UTC(2026, 5, 19)), // 2026-06-19
      windowDays: 14,
    });
    expect(upcoming.map((m) => m.id)).toEqual(['anniversary-e-marriage']);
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

  it('handles fallback names, skipped Living placeholders, event scopes/kinds, keyword titles, and missing participants', () => {
    const fallbackNamePerson = makePerson({
      id: 'p-fallback',
      slug: 'zhang-wei-elder',
      full_name: '   ',
      given_name: 'Zhang',
      surname: 'Wei',
      birth_edtf: '1890-01-31',
      death_edtf: '1960-12-31',
    });
    const livingPlaceholder = makePerson({
      id: 'p-placeholder',
      slug: 'living-placeholder',
      full_name: 'Living',
      given_name: 'Living',
      surname: '',
      is_living: false,
      birth_edtf: '1850-03-10',
      death_edtf: '1920-03-10',
    });
    const worldEvent = makeEvent({
      id: 'e-world',
      title: 'Royal Wedding',
      scope: 'global',
      category: 'marriage',
      edtf_date: '1911-06-22',
      participants: [],
    });
    const spanEvent = makeEvent({
      id: 'e-span',
      title: 'Family Anniversary Span',
      event_kind: 'context_span',
      category: 'anniversary',
      edtf_date: '1912-06-22',
      participants: [],
    });
    const keywordNoParticipant = makeEvent({
      id: 'e-keyword',
      title: 'Golden Wedding Celebration',
      category: 'community',
      edtf_date: '1935-06-20',
      summary: '   ',
      participants: [],
    });
    const blankTitleEvent = makeEvent({
      id: 'e-blank-title',
      title: '   ',
      category: 'marriage',
      edtf_date: '1936-06-20',
      participants: [],
    });

    const milestones = extractCalendarMilestones({
      people: [fallbackNamePerson, livingPlaceholder],
      events: [worldEvent, spanEvent, keywordNoParticipant, blankTitleEvent],
      referenceYear: 2026,
      categories: [],
    });

    expect(milestones.map((m) => m.id)).toEqual([
      'birthday-p-fallback',
      'anniversary-e-keyword',
      'memorial-p-fallback',
    ]);
    expect(milestones[0]?.title).toBe("Zhang Wei's Birthday");
    expect(milestones[1]?.canonicalPath).toBe('/');
    expect(milestones[1]?.summary).toBe('Golden Wedding Celebration (1935-06-20)');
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

  it('skips Feb 29 in non-leap years, includes it in leap years, and sorts same-day milestones deterministically', () => {
    const leapPerson = makePerson({
      id: 'p-leap',
      slug: 'leap-ancestor',
      full_name: 'Clara Jones',
      birth_edtf: '1880-02-29',
      death_edtf: '1940-02-29',
    });

    const nonLeap = extractUpcomingMilestones({
      people: [leapPerson],
      events: [],
      referenceYear: 2026,
      fromDate: new Date(Date.UTC(2026, 1, 25)),
    });
    expect(nonLeap).toEqual([]);

    const leap = extractUpcomingMilestones({
      people: [leapPerson],
      events: [],
      referenceYear: 2028,
      fromDate: new Date(Date.UTC(2028, 1, 25)),
      windowDays: 10,
    });
    expect(leap.map((m) => m.id)).toEqual(['birthday-p-leap', 'memorial-p-leap']);
    expect(leap[0]?.occurrenceDate).toBe('2028-02-29');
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
    expect(ics).toContain('DTSTART;VALUE=DATE:19720212\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:19720213\r\n');
    expect(ics).toContain('RRULE:FREQ=YEARLY\r\n');
    expect(ics).toContain('DESCRIPTION:Born 1809-02-12\\nView in archive:');
    expect(ics).toContain('URL:https://archive.example.org/person/abraham-lincoln\r\n');
    expect(ics).toContain('END:VCALENDAR\r\n');

    // Every physical line must be <= 75 UTF-8 octets
    const encoder = new TextEncoder();
    for (const line of ics.split('\r\n')) {
      expect(encoder.encode(line).byteLength).toBeLessThanOrEqual(75);
    }
  });

  it('anchors pre-1972 historical dates, preserves >=1972 years, and handles Feb 29 leap years safely', () => {
    const milestones = extractCalendarMilestones({
      people: [
        makePerson({
          id: 'p-samuel',
          slug: 'samuel-lincoln',
          full_name: 'Samuel Lincoln',
          birth_edtf: '1622-08-24',
          death_edtf: '1690-05-26',
        }),
        makePerson({
          id: 'p-leap',
          slug: 'leap-ancestor',
          full_name: 'Clara Leap',
          birth_edtf: '1864-02-29',
          death_edtf: '1932-02-29',
        }),
        makePerson({
          id: 'p-modern',
          slug: 'modern-deceased',
          full_name: 'Sidney Modern',
          birth_edtf: '1972-05-10',
          death_edtf: '1985-11-03',
        }),
      ],
      events: [],
      referenceYear: 2026,
    });

    const defaultIcs = serializeMilestonesToIcs(milestones, {
      calendarName: 'Historical Milestones',
      siteOrigin: 'https://archive.example.org',
    });

    // 1622-08-24 anchored to 19720824 with original year preserved in DESCRIPTION
    expect(defaultIcs).toContain('UID:kinloom-birthday-p-samuel@archive.example.org\r\n');
    expect(defaultIcs).toContain('DTSTART;VALUE=DATE:19720824\r\n');
    expect(defaultIcs).toContain('DTEND;VALUE=DATE:19720825\r\n');
    expect(defaultIcs).toContain('DESCRIPTION:Born 1622-08-24\\nView in archive:');

    // 1864-02-29 anchored to leap year 19720229 -> DTEND 19720301, preserving Born 1864-02-29
    expect(defaultIcs).toContain('UID:kinloom-birthday-p-leap@archive.example.org\r\n');
    expect(defaultIcs).toContain('DTSTART;VALUE=DATE:19720229\r\n');
    expect(defaultIcs).toContain('DTEND;VALUE=DATE:19720301\r\n');
    expect(defaultIcs).toContain('DESCRIPTION:Born 1864-02-29\\nView in archive:');

    // >= 1972 originYear preserved unchanged
    expect(defaultIcs).toContain('DTSTART;VALUE=DATE:19720510\r\n');
    expect(defaultIcs).toContain('DTSTART;VALUE=DATE:19851103\r\n');

    // Custom non-leap anchor year advances Feb 29 to the next Gregorian leap year while keeping UID stable
    const customAnchorIcs = serializeMilestonesToIcs(milestones, {
      calendarName: 'Historical Milestones',
      siteOrigin: 'https://archive.example.org',
      minAnchorYear: 2025,
    });
    expect(customAnchorIcs).toContain('UID:kinloom-birthday-p-leap@archive.example.org\r\n');
    expect(customAnchorIcs).toContain('DTSTART;VALUE=DATE:20280229\r\n');
    expect(customAnchorIcs).toContain('DTEND;VALUE=DATE:20280301\r\n');
    expect(customAnchorIcs).toContain('DTSTART;VALUE=DATE:20250824\r\n');

    // Century non-leap year boundary (2100 is not a leap year -> advances to 2104)
    const centuryAnchorIcs = serializeMilestonesToIcs(
      milestones.filter((m) => m.id === 'birthday-p-leap'),
      {
        calendarName: 'Century Test',
        siteOrigin: 'https://archive.example.org',
        minAnchorYear: 2099,
      }
    );
    expect(centuryAnchorIcs).toContain('DTSTART;VALUE=DATE:21040229\r\n');
    expect(centuryAnchorIcs).toContain('DTEND;VALUE=DATE:21040301\r\n');
  });

  it('handles month-end/year-end DTEND rollover, fallback origin/host/name, default dtstamp, and relative paths', () => {
    const ics = serializeMilestonesToIcs(
      [
        {
          id: 'birthday-jan31',
          category: 'birthday',
          title: 'Jan End',
          summary: 'Born 1884-01-31',
          month: 1,
          day: 31,
          originYear: 1884,
          edtfDate: '1884-01-31',
          personIds: ['p-1'],
          canonicalPath: 'person/jan-end',
        },
        {
          id: 'memorial-dec31',
          category: 'memorial',
          title: 'Dec End',
          summary: 'Passed away 1899-12-31',
          month: 12,
          day: 31,
          originYear: 1899,
          edtfDate: '1899-12-31',
          personIds: ['p-2'],
          canonicalPath: '/person/dec-end',
        },
      ],
      {
        calendarName: '   ',
        siteOrigin: 'not-a-valid-origin',
      }
    );

    expect(ics).toContain('X-WR-CALNAME:Family Archive Milestones\r\n');
    expect(ics).toContain('DTSTAMP:20260101T000000Z\r\n');
    expect(ics).toContain('UID:kinloom-birthday-jan31@kinloom.local\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:19720201\r\n');
    expect(ics).toContain('DTEND;VALUE=DATE:19730101\r\n');
    expect(ics).toContain('URL:not-a-valid-origin/person/jan-end\r\n');

    const emptyOriginIcs = serializeMilestonesToIcs(
      [
        {
          id: 'birthday-empty-origin',
          category: 'birthday',
          title: 'Empty Origin',
          summary: 'Born 1900-05-05',
          month: 5,
          day: 5,
          originYear: 1900,
          edtfDate: '1900-05-05',
          personIds: ['p-3'],
          canonicalPath: 'person/empty-origin',
        },
      ],
      {
        calendarName: 'Test',
        siteOrigin: '   ',
      }
    );
    expect(emptyOriginIcs).toContain('URL:/person/empty-origin\r\n');
  });

  it('escapes RFC 5545 special characters and folds long UTF-8 lines safely', () => {
    expect(escapeIcsText('a\\b;c,d\r\ne\rf\ng')).toBe('a\\\\b\\;c\\,d\\ne\\nf\\ng');
    const longLine = `SUMMARY:${'A'.repeat(120)}`;
    const folded = foldIcsLine(longLine);
    expect(folded).toContain('\r\n ');
    expect(folded.replaceAll('\r\n ', '')).toBe(longLine);

    // Exercise 1-byte, 2-byte, 3-byte, and 4-byte surrogate-pair UTF-8 widths and lone surrogates
    const encoder = new TextEncoder();
    const samples = [
      '',
      'BEGIN:VEVENT',
      `SUMMARY:${'A'.repeat(67)}`, // exactly 75 bytes
      `SUMMARY:${'A'.repeat(68)}`, // 76 bytes -> wraps
      `SUMMARY:${'é'.repeat(45)}`, // 2-byte code points
      `SUMMARY:${'漢'.repeat(35)}`, // 3-byte code points
      `SUMMARY:${'🌳'.repeat(25)}`, // 4-byte surrogate pairs
      `SUMMARY:mix-${'é漢🌳'.repeat(15)}-\ud800-${'z'.repeat(80)}`,
    ];
    for (const sample of samples) {
      const out = foldIcsLine(sample);
      expect(out.replaceAll('\r\n ', '')).toBe(sample);
      for (const physLine of out.split('\r\n')) {
        expect(encoder.encode(physLine).byteLength).toBeLessThanOrEqual(75);
      }
    }
  });

  it('emits REFRESH-INTERVAL, X-PUBLISHED-TTL, and folded X-WR-CALDESC within 75 UTF-8 octets', () => {
    const encoder = new TextEncoder();
    const longDescription =
      'Historical birthdays, anniversaries, and memorials — spanning Hingham, Norfolk; Springfield, Illinois; and Montréal, Québec with multi-byte UTF-8 glyphs.';
    const ics = serializeMilestonesToIcs([], {
      calendarName: 'Alder Family Archive Milestones',
      calendarDescription: longDescription,
      siteOrigin: 'https://archive.example.org',
    });

    expect(ics).toContain('REFRESH-INTERVAL;VALUE=DURATION:P1D\r\n');
    expect(ics).toContain('X-PUBLISHED-TTL:PT24H\r\n');
    const unfolded = ics.replaceAll('\r\n ', '');
    expect(unfolded).toContain(`X-WR-CALDESC:${escapeIcsText(longDescription)}\r\n`);

    for (const rawLine of ics.split('\r\n')) {
      expect(encoder.encode(rawLine).byteLength).toBeLessThanOrEqual(75);
    }

    const withoutDesc = serializeMilestonesToIcs([], {
      calendarName: 'Alder Family Archive Milestones',
      calendarDescription: '   ',
      siteOrigin: 'https://archive.example.org',
    });
    expect(withoutDesc).not.toContain('X-WR-CALDESC:');
    expect(withoutDesc).toContain('REFRESH-INTERVAL;VALUE=DURATION:P1D\r\n');
    expect(withoutDesc).toContain('X-PUBLISHED-TTL:PT24H\r\n');
  });
});
