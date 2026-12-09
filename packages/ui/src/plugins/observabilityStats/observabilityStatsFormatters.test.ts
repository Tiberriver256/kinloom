import { describe, expect, it } from 'vitest';
import type { UiAdminObservabilityStats } from '../../lib/observabilityStatsModel.js';
import {
  computeWindowVisitsDenominator,
  format7dComparativeMeta,
  format30dComparativeMeta,
  formatPrivacyModeLabel,
  formatTabularUtcDateTime,
  getToggleFeedbackClass,
  parseObsCatParam,
  parseObsWindowParam,
} from './observabilityStatsFormatters.js';

describe('observabilityStatsFormatters', () => {
  it('parses window and category params with fallbacks', () => {
    expect(parseObsWindowParam('7d', '30d')).toBe('7d');
    expect(parseObsWindowParam('30d', '7d')).toBe('30d');
    expect(parseObsWindowParam('all', '7d')).toBe('all');
    expect(parseObsWindowParam('invalid', '30d')).toBe('30d');
    expect(parseObsWindowParam(null, '7d')).toBe('7d');

    expect(parseObsCatParam('people')).toBe('people');
    expect(parseObsCatParam('places')).toBe('places');
    expect(parseObsCatParam('narratives')).toBe('narratives');
    expect(parseObsCatParam('unknown')).toBe('all');
    expect(parseObsCatParam(null)).toBe('all');
  });

  it('formats tabular UTC datetimes and privacy mode labels', () => {
    expect(formatTabularUtcDateTime('not-a-date')).toBe('not-a-date');
    expect(formatTabularUtcDateTime('2026-04-05T08:09:00Z')).toBe('2026-04-05 · 08:09\u00A0UTC');

    expect(formatPrivacyModeLabel('aggregate-cookie-free')).toBe('Cookie-free aggregate');
    expect(formatPrivacyModeLabel('custom-mode')).toBe('custom-mode');
  });

  it('formats 7d and 30d comparative metadata across zero, steady, positive, and negative paces', () => {
    expect(format7dComparativeMeta(14, 0)).toBe('2.0 visits/day · Rolling 7 UTC days');
    expect(format7dComparativeMeta(7, 30)).toBe('1.0 visits/day · Steady vs 30d pace');
    expect(format7dComparativeMeta(14, 30)).toBe('2.0 visits/day · +100% vs 30d pace');
    expect(format7dComparativeMeta(0, 30)).toBe('0.0 visits/day · -100% vs 30d pace');

    expect(format30dComparativeMeta(30, 0)).toBe('1.0 visits/day · Rolling 30 UTC days');
    expect(format30dComparativeMeta(30, 120)).toBe('1.0 visits/day · 25.0% of all-time');
  });

  it('computes window visits denominator and toggle feedback classes', () => {
    expect(computeWindowVisitsDenominator(null, '7d', [{ views: 5 }])).toBe(0);

    const stats = {
      totals: { views_7d: 10, views_30d: 40, views_all_time: 100 },
    } as UiAdminObservabilityStats;
    expect(computeWindowVisitsDenominator(stats, '7d', [{ views: 4 }])).toBe(10);
    expect(computeWindowVisitsDenominator(stats, '30d', [{ views: 25 }, { views: 20 }])).toBe(45);
    expect(computeWindowVisitsDenominator(stats, 'all', [{ views: 10 }])).toBe(100);

    expect(getToggleFeedbackClass('success')).toBe('obs-status-msg is-success');
    expect(getToggleFeedbackClass('error')).toBe('obs-status-msg is-error');
    expect(getToggleFeedbackClass('idle')).toBe('obs-status-msg');
  });
});
