import { describe, expect, it } from 'vitest';
import {
  extractFirstSentence,
  formatArchivalProse,
  formatGeographicCoordinates,
  formatYearSpan,
} from './timeFormatting.js';

describe('timeFormatting institutional editorial rules', () => {
  it('uses en-dashes for closed ranges and never pairs en-dash with between or from', () => {
    expect(formatYearSpan(1850, 1863)).toBe('1850–1863');
    expect(formatArchivalProse('Built 1850-1863 on the ridge.')).toBe('Built 1850–1863 on the ridge.');
    expect(formatArchivalProse('Settled between 1850-1863 and farmed from 1917-1923.')).toBe(
      'Settled between 1850 and 1863 and farmed from 1917 to 1923.'
    );
    expect(formatArchivalProse('Active between 1850–1863; served from 1917–1923.')).toBe(
      'Active between 1850 and 1863; served from 1917 to 1923.'
    );
  });

  it('formats plural decades without apostrophes and keeps downward apostrophes on elided decades', () => {
    expect(formatArchivalProse(`Moved in the 1980's after the '70s boom.`)).toBe(
      'Moved in the 1980s after the ’70s boom.'
    );
  });

  it('preserves straight primes and minus signs on coordinates and measurements without curly quotes', () => {
    expect(formatGeographicCoordinates(39.78, -89.65, 'dms')).toBe(`39°46'48"N, 89°39'00"W`);
    expect(formatGeographicCoordinates(39.78, -89.65, 'dms-prime')).toBe('39°46′48″N, 89°39′00″W');
    expect(formatGeographicCoordinates(39.78, -89.65, 'signed-decimal')).toBe('39.78°, −89.65°');
    expect(formatGeographicCoordinates(39.78, -89.65, 'signed-dms')).toBe('39° 46′ 48″, −89° 39′ 00″');

    expect(formatArchivalProse(`Surveyed at -118° 19' 36.9" and −118° 19′ 36.9″ with a 6' 10" rod.`)).toBe(
      `Surveyed at −118° 19' 36.9" and −118° 19′ 36.9″ with a 6' 10" rod.`
    );
  });

  it('normalizes era designations without periods and places AD before year numbers', () => {
    expect(formatArchivalProse('Inscribed 50 A.D. and dated to 176 B.C.E.')).toBe(
      'Inscribed AD 50 and dated to 176 BCE'
    );
  });

  it('does not split sentences on scholarly or honorific abbreviations', () => {
    expect(extractFirstSentence('Built ca. 1881 near St. Louis. Restored in 1910.')).toBe(
      'Built ca. 1881 near St. Louis.'
    );
    expect(extractFirstSentence('Sgt. Rock led the U.K. survey in 1912. Returned home.')).toBe(
      'Sgt. Rock led the U.K. survey in 1912.'
    );
  });

  it('converts exact double hyphens to em-dashes while preserving single and triple-plus hyphens', () => {
    expect(formatArchivalProse('--start--')).toBe('—start—');
    expect(formatArchivalProse('one-two--three---four----five')).toBe('one-two—three---four----five');
    expect(formatArchivalProse('---')).toBe('---');
    expect(formatArchivalProse('--')).toBe('—');
  });
});
