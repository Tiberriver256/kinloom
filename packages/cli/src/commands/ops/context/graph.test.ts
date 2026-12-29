import { compileLivingNamePattern } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  collectPersonEventsAndReferences,
  scanTargetAndUnknownYearEvents,
  scrubPersonMedia,
  selectRawPersonMedia,
} from './graph.js';
import type { LivingPrivacyState, LooseYamlRecord } from './types.js';

describe('context graph scanning parity and cloning invariants', () => {
  it('matches quoted, unquoted, flow-style, and multi-participant person_id tokens without substring false positives or duplicate dates', () => {
    const eventBlocks = [
      [
        '- id: evt_block_double',
        '  edtf_date: "1888-03"',
        '  participants:',
        '    - person_id: "per_1"',
        '      role: subject',
        '    - person_id: "per_1"',
        '      role: witness',
      ].join('\n'),
      [
        '- id: evt_block_single',
        "  edtf_date: '1891'",
        '  participants:',
        "    - person_id: 'per_10' # comment",
        '      role: principal',
      ].join('\n'),
      [
        '- id: evt_flow',
        '  edtf_date: 1895',
        '  participants: [{person_id: per_1, role: parent}, {"person_id": "per_2", role: child}]',
      ].join('\n'),
      [
        '- id: evt_target',
        '  edtf_date: "1902-07-04"',
        '  participants:',
        '    - person_id: per_target',
        '      role: principal',
      ].join('\n'),
    ];

    const parsedPeople: LooseYamlRecord[] = [
      { id: 'per_1', is_living: false, birth_edtf: '', death_edtf: '' },
      { id: 'per_10', is_living: false, birth_edtf: '', death_edtf: '' },
      { id: 'per_2', is_living: false, birth_edtf: '', death_edtf: '' },
      { id: 'per_target', is_living: false, birth_edtf: '1870', death_edtf: '1940' },
    ];

    const result = scanTargetAndUnknownYearEvents(eventBlocks, 'per_target', parsedPeople);
    expect(result.rawPersonEvents).toHaveLength(1);
    expect(result.rawPersonEvents[0]?.['id']).toBe('evt_target');
    // per_1 must not match per_10 and must not duplicate evt_block_double
    expect(result.unknownYearEventsByPerson.get('per_1')).toEqual([
      { edtf_date: '1888-03' },
      { edtf_date: '1895' },
    ]);
    expect(result.unknownYearEventsByPerson.get('per_10')).toEqual([{ edtf_date: '1891' }]);
    expect(result.unknownYearEventsByPerson.get('per_2')).toEqual([{ edtf_date: '1895' }]);
  });

  it('keeps raw events and media unmutated when scrubbing with or without a living name pattern and matches media by event_id', () => {
    const rawEvents: LooseYamlRecord[] = [
      {
        id: 'evt_1',
        edtf_date: '1998-04-02',
        place_id: 'plc_home',
        photo_url: '/media/private.jpg',
        summary: 'Robin Alder visited Arthur Alder.',
        participants: [
          { person_id: 'per_target', role: 'parent' },
          { person_id: 'per_living', role: 'child' },
        ],
        sources: [{ source_id: 'src_1' }],
      },
    ];
    const snapshotBefore = structuredClone(rawEvents);
    const livingPattern = compileLivingNamePattern(['Robin Alder']);
    const privacyWithPattern: LivingPrivacyState = {
      livingIds: new Set(['per_living']),
      livingAncestryPids: new Set(),
      livingNamePattern: livingPattern,
      privacy: { livingCutoffYears: 101, referenceYear: 2026 },
    };

    const collected = collectPersonEventsAndReferences(rawEvents, { id: 'per_target' }, privacyWithPattern);
    expect(rawEvents).toEqual(snapshotBefore);
    expect(collected.events[0]?.['edtf_date']).toBe('1998');
    expect(collected.events[0]?.['place_id']).toBeNull();
    expect(collected.events[0]?.['photo_url']).toBeUndefined();

    const mediaBlocks = [
      '- id: med_by_event_quoted\n  event_id: "evt_1"\n  file: /media/ev1.jpg\n  caption: Robin Alder scan\n',
      '- id: med_unrelated\n  event_id: evt_10\n  file: /media/other.jpg\n',
    ];
    const rawMedia = selectRawPersonMedia({
      mediaBlocks,
      personId: 'per_target',
      personEventIds: collected.personEventIds,
      privacyState: privacyWithPattern,
    });
    expect(rawMedia).toHaveLength(1);
    expect(rawMedia[0]?.['id']).toBe('med_by_event_quoted');

    const rawMediaBefore = structuredClone(rawMedia);
    const scrubbedMedia = scrubPersonMedia(rawMedia, collected.referencedSourceIds, privacyWithPattern);
    expect(rawMedia).toEqual(rawMediaBefore);
    expect(scrubbedMedia[0]?.['caption']).not.toContain('Robin Alder');
  });
});
