import { describe, expect, it } from 'vitest';
import {
  type AllowlistedDonationUrl,
  buildDonationPlatformUrl,
  buildOpenFinancePublicSummary,
  computeFundingGoalSummary,
  computeOpenFinanceTotals,
  DONATION_PLATFORM_IDS,
  DONATION_PLATFORM_REGISTRY,
  formatCurrencyCents,
  isDonationPlatformId,
  isOpenFinanceCostCadence,
  isOpenFinanceCostCategory,
  isOpenFinanceCurrency,
  isOpenFinanceIsoDate,
  OPEN_FINANCE_COST_CADENCES,
  OPEN_FINANCE_COST_CATEGORIES,
  OPEN_FINANCE_CURRENCIES,
  OPEN_FINANCE_PLUGIN_ID,
  type OpenFinanceConfig,
  validateDonationPlatformUrl,
  validateReceiptHttpsUrl,
} from './openFinance.js';

describe('@kinloom/core/open-finance domain module', () => {
  it('exposes canonical constants, registry metadata, and type guards', () => {
    expect(OPEN_FINANCE_PLUGIN_ID).toBe('kinloom-open-finance');
    expect(DONATION_PLATFORM_REGISTRY.ko_fi.settingFieldKey).toBe('kofi_url');
    expect(DONATION_PLATFORM_REGISTRY.github_sponsors.settingFieldKey).toBe('github_sponsors_url');

    for (const id of DONATION_PLATFORM_IDS) {
      expect(isDonationPlatformId(id)).toBe(true);
      expect(DONATION_PLATFORM_REGISTRY[id].id).toBe(id);
    }
    expect(isDonationPlatformId('patreon')).toBe(false);
    expect(isDonationPlatformId(null)).toBe(false);

    for (const cat of OPEN_FINANCE_COST_CATEGORIES) {
      expect(isOpenFinanceCostCategory(cat)).toBe(true);
    }
    expect(isOpenFinanceCostCategory('travel')).toBe(false);

    for (const cad of OPEN_FINANCE_COST_CADENCES) {
      expect(isOpenFinanceCostCadence(cad)).toBe(true);
    }
    expect(isOpenFinanceCostCadence('weekly')).toBe(false);

    for (const cur of OPEN_FINANCE_CURRENCIES) {
      expect(isOpenFinanceCurrency(cur)).toBe(true);
    }
    expect(isOpenFinanceCurrency('JPY')).toBe(false);
  });

  it('validates and canonicalizes allowlisted HTTPS URLs and bare handles across all 6 platforms', () => {
    const validCases = [
      [
        'github_sponsors',
        'https://github.com/sponsors/alder-archive/',
        'https://github.com/sponsors/alder-archive',
        'alder-archive',
        'github.com',
      ],
      [
        'buy_me_a_coffee',
        'https://www.buymeacoffee.com/alder.archive',
        'https://buymeacoffee.com/alder.archive',
        'alder.archive',
        'buymeacoffee.com',
      ],
      [
        'ko_fi',
        'https://www.ko-fi.com/alder_archive/',
        'https://ko-fi.com/alder_archive',
        'alder_archive',
        'ko-fi.com',
      ],
      [
        'open_collective',
        'https://www.opencollective.com/alder-family-archive',
        'https://opencollective.com/alder-family-archive',
        'alder-family-archive',
        'opencollective.com',
      ],
      [
        'stripe',
        'https://buy.stripe.com/test_aEU000000000',
        'https://buy.stripe.com/test_aEU000000000',
        'test_aEU000000000',
        'buy.stripe.com',
      ],
      [
        'paypal_me',
        'https://www.paypal.me/alderArchive/',
        'https://paypal.me/alderArchive',
        'alderArchive',
        'paypal.me',
      ],
    ] as const;

    for (const [platform, raw, expectedUrl, expectedHandle, expectedHost] of validCases) {
      expect(validateDonationPlatformUrl(platform, raw)).toEqual({
        ok: true,
        url: expectedUrl,
        handle: expectedHandle,
        host: expectedHost,
      });
    }

    expect(buildDonationPlatformUrl('github_sponsors', 'alder-steward')).toEqual({
      ok: true,
      url: 'https://github.com/sponsors/alder-steward',
      handle: 'alder-steward',
      host: 'github.com',
    });
    expect(buildDonationPlatformUrl('ko_fi', 'https://ko-fi.com/alderarchive')).toEqual({
      ok: true,
      url: 'https://ko-fi.com/alderarchive',
      handle: 'alderarchive',
      host: 'ko-fi.com',
    });
  });

  it('rejects unsafe, malformed, or non-allowlisted donation URLs and handles', () => {
    const rejected: readonly [(typeof DONATION_PLATFORM_IDS)[number], string][] = [
      ['github_sponsors', ''],
      ['github_sponsors', 'https://github.com/sponsors/bad space'],
      ['github_sponsors', 'https://github.com/sponsors/bad\\slash'],
      ['github_sponsors', 'not-a-url'],
      ['github_sponsors', 'javascript:alert(1)'],
      ['ko_fi', 'http://ko-fi.com/alderarchive'],
      ['ko_fi', 'https://user:pass@ko-fi.com/alderarchive'],
      ['ko_fi', 'https://ko-fi.com:8443/alderarchive'],
      ['ko_fi', 'https://ko-fi.com/alderarchive?ref=x'],
      ['ko_fi', 'https://ko-fi.com/alderarchive#frag'],
      ['ko_fi', 'https://evil.example/alderarchive'],
      ['ko_fi', 'https://ko-fi.com/alder%2farchive'],
      ['ko_fi', 'https://ko-fi.com/..'],
      ['ko_fi', 'https://ko-fi.com/a/b'],
      ['github_sponsors', 'https://github.com/alderarchive'],
      ['github_sponsors', 'https://github.com/sponsors/alder--bad'],
      ['buy_me_a_coffee', 'https://buymeacoffee.com/bad..handle'],
      ['stripe', 'https://buy.stripe.com/short'],
    ];

    for (const [platform, raw] of rejected) {
      expect(validateDonationPlatformUrl(platform, raw).ok, `${platform}: ${raw}`).toBe(false);
    }

    expect(buildDonationPlatformUrl('ko_fi', '').ok).toBe(false);
    expect(buildDonationPlatformUrl('ko_fi', 'bad/handle').ok).toBe(false);
    expect(buildDonationPlatformUrl('ko_fi', '@handle').ok).toBe(false);
    expect(buildDonationPlatformUrl('ko_fi', 'javascript:alert(1)').ok).toBe(false);
  });

  it('computes exact integer-cent totals, funding goal progress, and public summaries including receipt metadata', () => {
    const totals = computeOpenFinanceTotals([
      {
        id: 'domain',
        label: 'Archive Domain',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
        active: true,
      },
      {
        id: 'hosting',
        label: 'Edge Hosting',
        category: 'hosting',
        cadence: 'monthly',
        amount_cents: 500,
      },
      {
        id: 'scan',
        label: 'Flatbed Scanner',
        category: 'other',
        cadence: 'one_time',
        amount_cents: 3000,
        active: true,
      },
      {
        id: 'retired',
        label: 'Retired Storage',
        category: 'storage',
        cadence: 'monthly',
        amount_cents: 900,
        active: false,
      },
    ]);

    expect(totals).toEqual({
      recurring_monthly_direct_cents: 500,
      recurring_annual_direct_cents: 1200,
      monthly_operating_cents: 600,
      annual_operating_cents: 7200,
      one_time_cents: 3000,
      first_year_total_cents: 10200,
      active_item_count: 3,
    });

    expect(computeFundingGoalSummary(null, totals)).toBeNull();
    expect(
      computeFundingGoalSummary(
        { enabled: false, period: 'annual', target_cents: 1000, received_cents: 500 },
        totals
      )
    ).toBeNull();

    expect(
      computeFundingGoalSummary(
        {
          enabled: true,
          period: 'annual',
          target_cents: 0,
          received_cents: 3600,
          label: '2026 Hosting',
          as_of_date: '2026-12-01',
        },
        totals
      )
    ).toEqual({
      period: 'annual',
      target_cents: 7200,
      received_cents: 3600,
      remaining_cents: 3600,
      progress_percent: 50,
      raw_percent: 50,
      label: '2026 Hosting',
      as_of_date: '2026-12-01',
    });

    expect(
      computeFundingGoalSummary(
        { enabled: true, period: 'monthly', target_cents: 0, received_cents: 900 },
        totals
      )
    ).toEqual({
      period: 'monthly',
      target_cents: 600,
      received_cents: 900,
      remaining_cents: 0,
      progress_percent: 100,
      raw_percent: 150,
    });

    expect(
      computeFundingGoalSummary(
        { enabled: true, period: 'monthly', target_cents: 0, received_cents: 100 },
        computeOpenFinanceTotals([])
      )
    ).toEqual({
      period: 'monthly',
      target_cents: 0,
      received_cents: 100,
      remaining_cents: 0,
      progress_percent: 0,
      raw_percent: 0,
    });

    const config: OpenFinanceConfig = {
      page_title: 'Open Finance & Support',
      nav_label: 'Support',
      supporter_message: 'Transparent operating costs.',
      currency: 'USD',
      visibility: {
        show_support_page: true,
        show_in_nav: true,
        show_in_footer: true,
      },
      primary_platform: 'ko_fi',
      platforms: [
        {
          platform: 'ko_fi',
          url: 'https://ko-fi.com/alderarchive' as AllowlistedDonationUrl,
          handle: 'alderarchive',
          label: 'Support on Ko-fi',
          enabled: false,
        },
        {
          platform: 'github_sponsors',
          url: 'https://github.com/sponsors/alder-archive' as AllowlistedDonationUrl,
          handle: 'alder-archive',
          label: 'Sponsor on GitHub',
          description: 'Monthly archive stewardship',
          enabled: true,
        },
      ],
      cost_items: [
        {
          id: 'domain',
          label: 'Domain',
          category: 'domain',
          cadence: 'annual',
          amount_cents: 1200,
          vendor: 'Cloudflare',
          notes: 'Annual renewal',
          receipt_url: 'https://receipts.archive.example/2026-domain.pdf',
          incurred_date: '2026-01-15',
          active: true,
        },
        {
          id: 'hosting',
          label: 'Workers',
          category: 'hosting',
          cadence: 'monthly',
          amount_cents: 500,
          active: true,
        },
        {
          id: 'scan',
          label: 'Scanner',
          category: 'other',
          cadence: 'one_time',
          amount_cents: 3000,
          active: true,
        },
        {
          id: 'inactive',
          label: 'Inactive',
          category: 'other',
          cadence: 'monthly',
          amount_cents: 100,
          active: false,
        },
      ],
      funding_goal: {
        enabled: true,
        period: 'annual',
        target_cents: 7200,
        received_cents: 3600,
      },
    };

    const summary = buildOpenFinancePublicSummary(config);
    expect(summary.updated_at).toBeNull();
    expect(summary.platforms).toEqual([
      {
        platform: 'github_sponsors',
        name: 'GitHub Sponsors',
        url: 'https://github.com/sponsors/alder-archive',
        host: 'github.com',
        handle: 'alder-archive',
        label: 'Sponsor on GitHub',
        description: 'Monthly archive stewardship',
        is_primary: true,
      },
    ]);
    expect(summary.cost_items).toEqual([
      {
        id: 'domain',
        label: 'Domain',
        category: 'domain',
        cadence: 'annual',
        amount_cents: 1200,
        monthly_equivalent_cents: 100,
        annual_equivalent_cents: 1200,
        vendor: 'Cloudflare',
        notes: 'Annual renewal',
        receipt_url: 'https://receipts.archive.example/2026-domain.pdf',
        incurred_date: '2026-01-15',
      },
      {
        id: 'hosting',
        label: 'Workers',
        category: 'hosting',
        cadence: 'monthly',
        amount_cents: 500,
        monthly_equivalent_cents: 500,
        annual_equivalent_cents: 6000,
      },
      {
        id: 'scan',
        label: 'Scanner',
        category: 'other',
        cadence: 'one_time',
        amount_cents: 3000,
        monthly_equivalent_cents: 0,
        annual_equivalent_cents: 0,
      },
    ]);
  });

  it('formats currency cents across all supported currencies with exact integer arithmetic', () => {
    expect(formatCurrencyCents(0)).toBe('$0.00');
    expect(formatCurrencyCents(123456, 'USD')).toBe('$1,234.56');
    expect(formatCurrencyCents(-50, 'EUR')).toBe('-€0.50');
    expect(formatCurrencyCents(1999, 'GBP')).toBe('£19.99');
    expect(formatCurrencyCents(250000, 'CAD')).toBe('CA$2,500.00');
    expect(formatCurrencyCents(12.6, 'AUD')).toBe('A$0.13');
    expect(formatCurrencyCents(Number.NaN, 'USD')).toBe('$0.00');
    expect(formatCurrencyCents(Number.POSITIVE_INFINITY, 'USD')).toBe('$0.00');
  });

  it('validates HTTPS receipt URLs and ISO dates strictly', () => {
    expect(validateReceiptHttpsUrl('https://receipts.archive.example/2026-domain.pdf')).toEqual({
      ok: true,
      url: 'https://receipts.archive.example/2026-domain.pdf',
    });

    const badReceiptUrls = [
      '',
      '   ',
      `https://receipts.archive.example/${'a'.repeat(250)}`,
      'https://receipts.archive.example/bad space.pdf',
      'https://receipts.archive.example/bad\\slash.pdf',
      'not-a-url',
      'javascript:alert(1)',
      'http://receipts.archive.example/2026.pdf',
      'https://user:pass@receipts.archive.example/2026.pdf',
      'https://receipts.archive.example:8443/2026.pdf',
      'https://localhost/2026.pdf',
      'https://receipts.archive.example./2026.pdf',
      'https://receipts.archive.example/a%2fb.pdf',
    ];
    for (const bad of badReceiptUrls) {
      expect(validateReceiptHttpsUrl(bad).ok, bad).toBe(false);
    }

    expect(isOpenFinanceIsoDate('2026-01-15')).toBe(true);
    expect(isOpenFinanceIsoDate('2026/01/15')).toBe(false);
    expect(isOpenFinanceIsoDate('not-a-date')).toBe(false);
  });
});
