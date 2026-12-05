import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  CHANGE_KINDS,
  type ChangeKind,
  defaultIncludeInDigest,
  inferLegacyBatchChangeKind,
  inferLegacyChangeKind,
  parseChangeKindFromSummary,
} from './changeKind.js';
import type { PureEntityType } from './pureHelpers.js';

const HEGEL_SETTINGS = {
  testCases: 60,
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

const VALID_TITLE_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-\'"()/&';

const validTitleGen = gs
  .arrays(gs.sampledFrom([...VALID_TITLE_CHARS]), { minSize: 5, maxSize: 90 })
  .map((chars) => chars.join('').trim())
  .filter((s) => s.length >= 5 && s.length <= 120);

const kindGen = gs.sampledFrom([...CHANGE_KINDS]);

const scopeGen = gs
  .arrays(gs.sampledFrom([...'abcdefghijklmnopqrstuvwxyz0123456789-_']), { minSize: 1, maxSize: 20 })
  .map((chars) => chars.join(''));

const entityTypeGen = gs.sampledFrom<PureEntityType>([
  'person',
  'event',
  'place',
  'source',
  'media',
  'narrative',
  'kinship_edge',
]);

describe('changeKind Conventional-Commit parser (Hegel property suite)', () => {
  it('round-trips canonical "<kind>: <title>" idempotently and preserves colons in titles', () => {
    hegel.test((tc) => {
      const kind = tc.draw(kindGen);
      const title = tc.draw(validTitleGen);
      const withScope = tc.draw(gs.booleans());
      const scope = withScope ? `(${tc.draw(scopeGen)})` : '';
      const bang = tc.draw(gs.booleans()) ? '!' : '';
      const raw = `${kind}${scope}${bang}: ${title}`;

      const parsed = parseChangeKindFromSummary(raw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.change_kind).toBe(kind);
      expect(parsed.title).toBe(title);
      expect(parsed.include_in_digest).toBe(defaultIncludeInDigest(kind));
      expect(parsed.summary).toBe(`${kind}: ${title}`);

      const reparsed = parseChangeKindFromSummary(parsed.summary);
      expect(reparsed).toEqual(parsed);
    }, HEGEL_SETTINGS);
  });

  it('extracts multiline notes cleanly and rejects conflicting explicit --notes', () => {
    hegel.test((tc) => {
      const kind = tc.draw(kindGen);
      const title = tc.draw(validTitleGen);
      const note = tc.draw(validTitleGen);
      const raw = `${kind}: ${title}\n${note}`;

      const parsed = parseChangeKindFromSummary(raw);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.notes).toBe(note);
      }

      const conflict = parseChangeKindFromSummary({ summary: raw, notes: 'Extra note' });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.code).toBe('CONFLICTING_FLAGS');
      }
    }, HEGEL_SETTINGS);
  });

  it('rejects titles that are too short, too long, contain control chars, or use unknown git prefixes', () => {
    hegel.test((tc) => {
      const kind = tc.draw(kindGen);

      const shortRes = parseChangeKindFromSummary(`${kind}: abcd`);
      expect(shortRes.ok).toBe(false);
      if (!shortRes.ok) expect(shortRes.code).toBe('TITLE_TOO_SHORT');

      const longRes = parseChangeKindFromSummary(`${kind}: ${'a'.repeat(121)}`);
      expect(longRes.ok).toBe(false);
      if (!longRes.ok) expect(longRes.code).toBe('TITLE_TOO_LONG');

      const ctrlRes = parseChangeKindFromSummary({
        change_kind: kind,
        title: 'Valid title\x07with bell',
      });
      expect(ctrlRes.ok).toBe(false);
      if (!ctrlRes.ok) expect(ctrlRes.code).toBe('CONTROL_CHARS');

      const gitPrefix = tc.draw(gs.sampledFrom(['feat', 'docs', 'refactor', 'ci', 'build']));
      const unknownRes = parseChangeKindFromSummary(`${gitPrefix}: Updated archive notes`);
      expect(unknownRes.ok).toBe(false);
      if (!unknownRes.ok) {
        expect(unknownRes.code).toBe('UNKNOWN_PREFIX');
        expect(unknownRes.hint).toBeTruthy();
      }
    }, HEGEL_SETTINGS);
  });

  it('enforces explicit --kind conflict detection and deterministic legacy batch precedence', () => {
    hegel.test((tc) => {
      const kindA = tc.draw(kindGen);
      const kindB = tc.draw(kindGen.filter((k) => k !== kindA));
      const title = tc.draw(validTitleGen);

      const conflict = parseChangeKindFromSummary({
        summary: `${kindB}: ${title}`,
        change_kind: kindA,
      });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.code).toBe('CONFLICTING_KIND');

      const matching = parseChangeKindFromSummary({
        summary: `${kindA}: ${title}`,
        change_kind: kindA,
      });
      expect(matching.ok).toBe(true);
      if (matching.ok) {
        expect(matching.change_kind).toBe(kindA);
        expect(matching.title).toBe(title);
      }

      const et = tc.draw(entityTypeGen);
      expect(inferLegacyChangeKind(et, 'revert')).toBeNull();
      const batchKind: ChangeKind = inferLegacyBatchChangeKind([
        { entity_type: 'person', action: 'create' },
        { entity_type: et, action: 'update' },
      ]);
      expect(batchKind).toBe('addition');
    }, HEGEL_SETTINGS);
  });
});
