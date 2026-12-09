import { describe, expect, it } from 'vitest';
import type { UiOpenFinancePublicCostItem } from '../../lib/openFinanceModel.js';
import {
  buildCategoryMonthlyBars,
  composeCostItemNotes,
  formatTabularUtcDate,
  parseCostItemMetadata,
  validateSafeHttpsReceiptUrl,
} from './receiptNotesHelper.js';

describe('receiptNotesHelper', () => {
  it('validates safe HTTPS receipt URLs and rejects unsafe inputs', () => {
    expect(validateSafeHttpsReceiptUrl('   ')).toEqual({
      ok: false,
      error: 'Receipt URL must not be empty when provided.',
    });
    expect(validateSafeHttpsReceiptUrl(`https://archive.example.com/${'a'.repeat(210)}`)).toEqual({
      ok: false,
      error: 'Receipt URL must be 220 characters or fewer.',
    });
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/has space')).toEqual({
      ok: false,
      error: 'Receipt URL must not contain spaces, control characters, or backslashes.',
    });
    expect(validateSafeHttpsReceiptUrl('not-a-valid-url')).toEqual({
      ok: false,
      error: 'Receipt URL must be a valid https:// URL.',
    });
    expect(validateSafeHttpsReceiptUrl('http://archive.example.com/receipt.pdf')).toEqual({
      ok: false,
      error: 'Receipt URL must start with https://.',
    });
    expect(validateSafeHttpsReceiptUrl('https://user:pass@archive.example.com/receipt')).toEqual({
      ok: false,
      error: 'Receipt URL must not contain embedded credentials.',
    });
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com:8443/receipt')).toEqual({
      ok: false,
      error: 'Receipt URL must not specify a custom port.',
    });
    expect(validateSafeHttpsReceiptUrl('https://localhost/receipt')).toEqual({
      ok: false,
      error: 'Receipt URL must specify a valid public hostname.',
    });
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/a%2fb')).toEqual({
      ok: false,
      error: 'Receipt URL path contains disallowed encoded separators.',
    });
    expect(validateSafeHttpsReceiptUrl('https://archive.example.com/receipts/invoice.pdf')).toEqual({
      ok: true,
      url: 'https://archive.example.com/receipts/invoice.pdf',
    });
  });

  it('parses and composes cost item metadata from explicit fields and embedded notes', () => {
    const fromEmbedded = parseCostItemMetadata({
      notes: '[Date: 2026-03-14] Annual registrar renewal [Receipt](https://archive.example.com/inv-1.pdf)',
    });
    expect(fromEmbedded).toEqual({
      cleanNotes: 'Annual registrar renewal',
      receiptUrl: 'https://archive.example.com/inv-1.pdf',
      incurredDate: '2026-03-14',
    });

    const fromExplicit = parseCostItemMetadata({
      notes: 'Hosting fee [Receipt](https://localhost/bad)',
      receipt_url: 'https://archive.example.com/inv-2.pdf',
      incurred_date: '2026-04-01',
    });
    expect(fromExplicit).toEqual({
      cleanNotes: 'Hosting fee [Receipt](https://localhost/bad)',
      receiptUrl: 'https://archive.example.com/inv-2.pdf',
      incurredDate: '2026-04-01',
    });

    const invalidExplicit = parseCostItemMetadata({
      receipt_url: 'http://archive.example.com/insecure',
      incurred_date: 'not-a-date',
    });
    expect(invalidExplicit).toEqual({
      cleanNotes: '',
      receiptUrl: null,
      incurredDate: null,
    });

    expect(
      composeCostItemNotes({
        cleanNotes: 'Domain renewal',
        incurredDate: '2026-03-14',
        receiptUrl: 'https://archive.example.com/inv-1.pdf',
      })
    ).toBe('[Date: 2026-03-14] Domain renewal [Receipt](https://archive.example.com/inv-1.pdf)');

    expect(composeCostItemNotes({ cleanNotes: '   ', incurredDate: 'bad', receiptUrl: '' })).toBe('');
  });

  it('builds category monthly bars and formats tabular UTC dates', () => {
    expect(buildCategoryMonthlyBars([], 0)).toEqual([]);

    const items: UiOpenFinancePublicCostItem[] = [
      {
        id: 'c1',
        label: 'Domain',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
        monthly_equivalent_cents: 100,
        annual_equivalent_cents: 1200,
        notes: '',
      },
      {
        id: 'c2',
        label: 'Extra Domain',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
        monthly_equivalent_cents: 100,
        annual_equivalent_cents: 1200,
        notes: '',
      },
      {
        id: 'c3',
        label: 'Hosting',
        category: 'hosting',
        cadence: 'monthly',
        amount_cents: 200,
        monthly_equivalent_cents: 200,
        annual_equivalent_cents: 2400,
        notes: '',
      },
      {
        id: 'c4',
        label: 'One-time scan',
        category: 'other',
        cadence: 'one_time',
        amount_cents: 5000,
        monthly_equivalent_cents: 0,
        annual_equivalent_cents: 0,
        notes: '',
      },
    ];
    const bars = buildCategoryMonthlyBars(items, 400);
    expect(bars.map((b) => [b.category, b.monthlyCents, b.itemCount, b.sharePercent])).toEqual([
      ['domain', 200, 2, 50],
      ['hosting', 200, 1, 50],
    ]);

    expect(formatTabularUtcDate(null)).toBe('—');
    expect(formatTabularUtcDate(undefined)).toBe('—');
    expect(formatTabularUtcDate('2026-05-09')).toBe('2026-05-09');
    expect(formatTabularUtcDate('invalid-date')).toBe('invalid-date');
    expect(formatTabularUtcDate('2026-05-09T14:22:00Z')).toBe('2026-05-09');
  });
});
