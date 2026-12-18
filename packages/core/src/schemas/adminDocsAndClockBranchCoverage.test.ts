import { describe, expect, it } from 'vitest';
import { getCurrentReferenceYear, parseIsoReferenceYear } from '../clock.js';
import { daysSinceEpoch, epochDaysToYear, lastDayOfMonth } from '../edtf/calendar.js';
import { parseAdminDocsResponse, validatePluginDocumentation } from './adminDocs.js';

describe('adminDocs schema, clock, and EDTF calendar behavioral coverage', () => {
  it('validates plugin documentation, rejects duplicate section ids and unsafe URLs, and parses admin docs responses', () => {
    const valid = validatePluginDocumentation(
      {
        id: 'sample-plugin',
        title: 'Sample Plugin',
        summary: 'Provides archival tools.',
        sections: [
          { id: 'overview', heading: 'Overview', markdown: 'Details here.' },
          { id: 'usage', heading: 'Usage', markdown: 'Run commands.' },
        ],
        externalUrl: '  https://example.org/docs  ',
      },
      'sample-plugin'
    );
    expect(valid.sections).toHaveLength(2);
    expect(valid.externalUrl).toBe('https://example.org/docs');

    expect(() =>
      validatePluginDocumentation(
        {
          id: 'dup-plugin',
          title: 'Dup Plugin',
          summary: 'Duplicate section ids',
          sections: [
            { id: 'intro', heading: 'Intro', markdown: 'First' },
            { id: 'intro', heading: 'Intro 2', markdown: 'Second' },
          ],
          externalUrl: 'javascript:alert(1)',
        },
        'dup-plugin'
      )
    ).toThrow(/External documentation URL must use http:\/\/ or https:\/\/\./);

    expect(() => validatePluginDocumentation('not-an-object', 'bad-plugin')).toThrow(RangeError);

    const response = parseAdminDocsResponse({
      generated_at: '2026-11-28T00:00:00Z',
      core_docs: [
        {
          id: 'core-guide',
          title: 'Core Guide',
          summary: 'Core documentation',
          kind: 'core',
          source_id: 'kinloom-core',
          source_name: 'Kinloom Core',
          sections: [{ id: 'start', heading: 'Start', markdown: 'Begin here.' }],
        },
      ],
      plugin_docs: [],
    });
    expect(response.core_docs).toHaveLength(1);
  });

  it('parses ISO reference years, resolves explicit/default clocks, and handles out-of-range calendar months', () => {
    expect(
      getCurrentReferenceYear({
        now: () => new Date('2030-01-01T00:00:00Z'),
        nowIso: () => '2030-01-01T00:00:00Z',
        currentYear: () => 2030,
      })
    ).toBe(2030);
    expect(getCurrentReferenceYear()).toBeGreaterThanOrEqual(2024);
    expect(parseIsoReferenceYear(undefined)).toBeUndefined();
    expect(parseIsoReferenceYear('')).toBeUndefined();
    expect(parseIsoReferenceYear('not-a-date')).toBeUndefined();
    expect(parseIsoReferenceYear('1800-01-01')).toBeUndefined();
    expect(parseIsoReferenceYear('2300-01-01')).toBeUndefined();
    expect(parseIsoReferenceYear('2026-11-28T12:00:00Z')).toBe(2026);

    expect(lastDayOfMonth(2024, 0)).toBe(31);
    expect(lastDayOfMonth(2024, 13)).toBe(31);
    expect(lastDayOfMonth(2024, 2)).toBe(29);
    expect(epochDaysToYear(daysSinceEpoch(1970, 1, 1))).toBe(1970);
  });
});
