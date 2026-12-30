import { describe, expect, it } from 'vitest';
import { formatArchivalEdtfDate, normalizeEraDesignations } from './edtfArchivalFormat.js';

describe('edtfArchivalFormat', () => {
  it('preserves standard archival EDTF formatting contracts', () => {
    expect(formatArchivalEdtfDate('1778-01-05')).toBe('5 Jan 1778');
    expect(formatArchivalEdtfDate('1781~')).toBe('c. 1781');
    expect(formatArchivalEdtfDate('1781?')).toBe('est. 1781');
    expect(formatArchivalEdtfDate('1778-01')).toBe('Jan 1778');
    expect(formatArchivalEdtfDate('/1820')).toBe('Bef. 1820');
    expect(formatArchivalEdtfDate('1840/')).toBe('Aft. 1840');
    expect(formatArchivalEdtfDate('1840/1845')).toBe('1840–1845');
    expect(formatArchivalEdtfDate('1778-01-05/1780-06-12')).toBe('5 Jan 1778 – 12 Jun 1780');
    expect(formatArchivalEdtfDate('192X')).toBe('1920s');
    expect(formatArchivalEdtfDate(null)).toBe('Undated');
  });

  it('formats plain-English epistemic qualifiers for public labels', () => {
    expect(formatArchivalEdtfDate('1781~', { register: 'public' })).toBe('about 1781');
    expect(formatArchivalEdtfDate('1781?', { register: 'public' })).toBe('estimated 1781');
    expect(formatArchivalEdtfDate('/1820', { register: 'public' })).toBe('before 1820');
    expect(formatArchivalEdtfDate('1840/', { register: 'public' })).toBe('after 1840');
    expect(formatArchivalEdtfDate('1840/1845', { register: 'public' })).toBe('1840–1845');
  });

  it('preserves Old Style double-dating and Julian/Gregorian dual dates verbatim', () => {
    expect(formatArchivalEdtfDate('1731/2')).toBe('1731/2');
    expect(formatArchivalEdtfDate('1731/32')).toBe('1731/32');
    expect(formatArchivalEdtfDate('1731/2~')).toBe('c. 1731/2');
    expect(formatArchivalEdtfDate('1731/2~', { register: 'public' })).toBe('about 1731/2');
    expect(formatArchivalEdtfDate('1731/2-02-11')).toBe('11 Feb 1731/2');
    expect(formatArchivalEdtfDate('1564/5-01')).toBe('Jan 1564/5');
    expect(formatArchivalEdtfDate('February 11, 1731/2')).toBe('February 11, 1731/2');
    expect(formatArchivalEdtfDate('21 January 1564/5')).toBe('21 January 1564/5');
    expect(formatArchivalEdtfDate('11/21 July 1605')).toBe('11/21 July 1605');
  });

  it('formats era designations without periods and places AD before year numbers', () => {
    expect(normalizeEraDesignations('176 B.C.E.')).toBe('176 BCE');
    expect(normalizeEraDesignations('476 C.E.')).toBe('476 CE');
    expect(normalizeEraDesignations('44 B.C.')).toBe('44 BC');
    expect(normalizeEraDesignations('50 A.D.')).toBe('AD 50');
    expect(normalizeEraDesignations('third century A.D.')).toBe('third century AD');
    expect(formatArchivalEdtfDate('-0050')).toBe('50 BCE');
    expect(formatArchivalEdtfDate('-0176/-0134')).toBe('176–134 BCE');
  });
});
