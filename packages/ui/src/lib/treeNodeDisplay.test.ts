import { describe, expect, it } from 'vitest';
import { fitTreeCardNameToWidth, formatTreeCardName } from './treeNodeDisplay.js';

describe('treeNodeDisplay quoted nickname formatting', () => {
  it('drops double-quoted nicknames instead of producing literal quote initials', () => {
    expect(fitTreeCardNameToWidth('Thomas "Tad" Lincoln', 130, 11.5)).toBe('Thomas Lincoln');
    expect(formatTreeCardName('Thomas "Tad" Lincoln', 16)).toBe('Thomas Lincoln');
  });

  it('handles single-quoted, curly-quoted, parenthetical, and multi-word nicknames', () => {
    expect(fitTreeCardNameToWidth("Thomas 'Tad' Lincoln", 130, 11.5)).toBe('Thomas Lincoln');
    expect(fitTreeCardNameToWidth('Thomas “Tad” Lincoln', 130, 11.5)).toBe('Thomas Lincoln');
    expect(fitTreeCardNameToWidth('Thomas (Tad) Lincoln', 130, 11.5)).toBe('Thomas Lincoln');
    expect(formatTreeCardName('Thomas "Little Tad" Lincoln', 18)).toBe('Thomas Lincoln');
  });

  it('preserves real middle initials and suffixes when a quoted nickname is also present', () => {
    expect(formatTreeCardName('Thomas "Tad" Edward Lincoln', 20)).toBe('Thomas E. Lincoln');
    expect(formatTreeCardName('Thomas "Tad" Lincoln Jr.', 18)).toBe('Thomas Lincoln Jr.');
    expect(fitTreeCardNameToWidth('Thomas "Tad Lincoln', 140, 11.5)).toBe('Thomas T. Lincoln');
  });
});
