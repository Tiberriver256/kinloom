import { describe, expect, it } from 'vitest';
import {
  buildAccessibleName,
  formatVisibleLabel,
  hasVisibleLabelInName,
  normalizeAccessibleText,
} from './accessibleName.js';

describe('accessibleName', () => {
  describe('normalizeAccessibleText', () => {
    it('collapses runs of spaces, tabs, newlines, and NBSP characters', () => {
      expect(normalizeAccessibleText('  1837–1861\u00A0(24\u00A0yrs)\n\t  ')).toBe('1837–1861 (24 yrs)');
    });

    it('returns empty string for whitespace-only input', () => {
      expect(normalizeAccessibleText(' \u00A0 \n\t ')).toBe('');
    });
  });

  describe('formatVisibleLabel', () => {
    it('normalizes a single string token', () => {
      expect(formatVisibleLabel('  System\u00A0(dark)  ')).toBe('System (dark)');
    });

    it('joins non-empty tokens and skips nullish, false, and blank entries', () => {
      expect(formatVisibleLabel(['Starred', 3, null, undefined, false, '   ', ''])).toBe('Starred 3');
    });
  });

  describe('buildAccessibleName', () => {
    it('prefixes supplemental context with the exact visible label text', () => {
      const name = buildAccessibleName('Details', 'toggle archival details');
      expect(name).toBe('Details — toggle archival details');
      expect(hasVisibleLabelInName('Details', name)).toBe(true);
    });

    it('supports array tokens for both visible label and context', () => {
      const name = buildAccessibleName(['Chapter 2 of 5', 'All chapters'], ['Tracing', 'Places']);
      expect(name).toBe('Chapter 2 of 5 All chapters — Tracing Places');
      expect(hasVisibleLabelInName('Chapter 2 of 5 All chapters', name)).toBe(true);
    });

    it('supports a custom separator', () => {
      expect(buildAccessibleName('System (dark)', 'theme', { separator: ' ' })).toBe('System (dark) theme');
      expect(buildAccessibleName('Hide', 'overview minimap', { separator: ' ' })).toBe(
        'Hide overview minimap'
      );
    });

    it('returns the visible label alone when context is omitted, empty, or blank', () => {
      expect(buildAccessibleName('Done')).toBe('Done');
      expect(buildAccessibleName('Done', '')).toBe('Done');
      expect(buildAccessibleName('Done', '   \u00A0 ')).toBe('Done');
      expect(buildAccessibleName('Done', [null, false, undefined])).toBe('Done');
    });

    it('deduplicates when context matches the visible label case-insensitively', () => {
      expect(buildAccessibleName('Springfield', 'springfield')).toBe('Springfield');
    });

    it('falls back to supplemental context when visible label is empty', () => {
      expect(buildAccessibleName('', 'Close dialog')).toBe('Close dialog');
      expect(buildAccessibleName([null, false, '  '], 'Close dialog')).toBe('Close dialog');
      expect(buildAccessibleName('', '')).toBe('');
    });
  });

  describe('hasVisibleLabelInName', () => {
    it('matches case-insensitively with whitespace normalization', () => {
      expect(hasVisibleLabelInName('1837–1861\u00A0(24\u00A0yrs)', '1837–1861 (24 yrs) — inspect')).toBe(
        true
      );
      expect(hasVisibleLabelInName('System (dark)', 'system (dark) theme')).toBe(true);
    });

    it('detects label-content-name-mismatch failures', () => {
      expect(hasVisibleLabelInName('Done', 'Close map filters')).toBe(false);
      expect(hasVisibleLabelInName('System (dark)', 'System theme (currently dark)')).toBe(false);
    });

    it('treats empty visible labels as satisfied', () => {
      expect(hasVisibleLabelInName('', 'Clear focus')).toBe(true);
      expect(hasVisibleLabelInName('   ', 'Clear focus')).toBe(true);
    });
  });
});
