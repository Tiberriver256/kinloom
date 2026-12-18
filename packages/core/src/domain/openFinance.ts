export const OPEN_FINANCE_PLUGIN_ID = 'kinloom-open-finance';

export const DONATION_PLATFORM_IDS = [
  'github_sponsors',
  'buy_me_a_coffee',
  'ko_fi',
  'open_collective',
  'stripe',
  'paypal_me',
] as const;

export type DonationPlatformId = (typeof DONATION_PLATFORM_IDS)[number];

export const OPEN_FINANCE_COST_CATEGORIES = [
  'domain',
  'hosting',
  'storage',
  'ai_tooling',
  'archival_subscriptions',
  'other',
] as const;

export type OpenFinanceCostCategory = (typeof OPEN_FINANCE_COST_CATEGORIES)[number];

export const OPEN_FINANCE_COST_CADENCES = ['monthly', 'annual', 'one_time'] as const;

export type OpenFinanceCostCadence = (typeof OPEN_FINANCE_COST_CADENCES)[number];

export const OPEN_FINANCE_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'] as const;

export type OpenFinanceCurrency = (typeof OPEN_FINANCE_CURRENCIES)[number];

export type AllowlistedDonationUrl = string & { readonly __brand: 'AllowlistedDonationUrl' };

export interface DonationPlatformSpec {
  readonly id: DonationPlatformId;
  readonly name: string;
  readonly defaultCtaLabel: string;
  readonly allowedHosts: readonly string[];
  readonly canonicalHost: string;
  readonly canonicalPrefix: string;
  readonly pathMode: 'sponsors_prefix' | 'single_segment';
  readonly handlePattern: RegExp;
  readonly handleExample: string;
  readonly placeholderUrl: string;
  readonly settingFieldKey: string;
}

export const DONATION_PLATFORM_REGISTRY: Readonly<Record<DonationPlatformId, DonationPlatformSpec>> = {
  github_sponsors: {
    id: 'github_sponsors',
    name: 'GitHub Sponsors',
    defaultCtaLabel: 'Sponsor on GitHub',
    allowedHosts: ['github.com'],
    canonicalHost: 'github.com',
    canonicalPrefix: 'https://github.com/sponsors/',
    pathMode: 'sponsors_prefix',
    handlePattern: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
    handleExample: 'archive-steward',
    placeholderUrl: 'https://github.com/sponsors/archive-steward',
    settingFieldKey: 'github_sponsors_url',
  },
  buy_me_a_coffee: {
    id: 'buy_me_a_coffee',
    name: 'Buy Me a Coffee',
    defaultCtaLabel: 'Buy Me a Coffee',
    allowedHosts: ['buymeacoffee.com', 'www.buymeacoffee.com'],
    canonicalHost: 'buymeacoffee.com',
    canonicalPrefix: 'https://buymeacoffee.com/',
    pathMode: 'single_segment',
    handlePattern: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/,
    handleExample: 'alderarchive',
    placeholderUrl: 'https://buymeacoffee.com/alderarchive',
    settingFieldKey: 'buy_me_a_coffee_url',
  },
  ko_fi: {
    id: 'ko_fi',
    name: 'Ko-fi',
    defaultCtaLabel: 'Support on Ko-fi',
    allowedHosts: ['ko-fi.com', 'www.ko-fi.com'],
    canonicalHost: 'ko-fi.com',
    canonicalPrefix: 'https://ko-fi.com/',
    pathMode: 'single_segment',
    handlePattern: /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/,
    handleExample: 'alderarchive',
    placeholderUrl: 'https://ko-fi.com/alderarchive',
    // Keep historical ko_fi settingFieldKey exact ('kofi_url') for backwards compatibility!
    settingFieldKey: 'kofi_url',
  },
  open_collective: {
    id: 'open_collective',
    name: 'Open Collective',
    defaultCtaLabel: 'Contribute on Open Collective',
    allowedHosts: ['opencollective.com', 'www.opencollective.com'],
    canonicalHost: 'opencollective.com',
    canonicalPrefix: 'https://opencollective.com/',
    pathMode: 'single_segment',
    handlePattern: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?$/,
    handleExample: 'alder-family-archive',
    placeholderUrl: 'https://opencollective.com/alder-family-archive',
    settingFieldKey: 'open_collective_url',
  },
  stripe: {
    id: 'stripe',
    name: 'Stripe Payment Link',
    defaultCtaLabel: 'Donate via Stripe',
    allowedHosts: ['buy.stripe.com'],
    canonicalHost: 'buy.stripe.com',
    canonicalPrefix: 'https://buy.stripe.com/',
    pathMode: 'single_segment',
    handlePattern: /^[A-Za-z0-9_-]{6,128}$/,
    handleExample: 'test_aEU000000000',
    placeholderUrl: 'https://buy.stripe.com/aEU000000000',
    settingFieldKey: 'stripe_payment_link_url',
  },
  paypal_me: {
    id: 'paypal_me',
    name: 'PayPal.me',
    defaultCtaLabel: 'Support via PayPal.me',
    allowedHosts: ['paypal.me', 'www.paypal.me'],
    canonicalHost: 'paypal.me',
    canonicalPrefix: 'https://paypal.me/',
    pathMode: 'single_segment',
    handlePattern: /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,62}[A-Za-z0-9])?$/,
    handleExample: 'alderarchive',
    placeholderUrl: 'https://paypal.me/alderarchive',
    settingFieldKey: 'paypal_me_url',
  },
};

export type DonationUrlValidationResult =
  | {
      readonly ok: true;
      readonly url: AllowlistedDonationUrl;
      readonly handle: string;
      readonly host: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type ReceiptHttpsUrlValidationResult =
  | {
      readonly ok: true;
      readonly url: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface OpenFinanceVisibility {
  readonly show_support_page: boolean;
  readonly show_in_nav: boolean;
  readonly show_in_footer: boolean;
}

export interface OpenFinancePlatformConfig {
  readonly platform: DonationPlatformId;
  readonly url: AllowlistedDonationUrl;
  readonly handle: string;
  readonly label: string;
  readonly description?: string;
  readonly enabled: boolean;
}

export interface OpenFinanceCostItem {
  readonly id: string;
  readonly label: string;
  readonly category: OpenFinanceCostCategory;
  readonly cadence: OpenFinanceCostCadence;
  readonly amount_cents: number;
  readonly vendor?: string | undefined;
  readonly notes?: string | undefined;
  readonly receipt_url?: string | undefined;
  readonly incurred_date?: string | undefined;
  readonly active?: boolean | undefined;
}

export interface OpenFinanceFundingGoal {
  readonly enabled: boolean;
  readonly period: 'monthly' | 'annual';
  readonly target_cents: number;
  readonly received_cents: number;
  readonly label?: string | undefined;
  readonly as_of_date?: string | undefined;
}

export interface OpenFinanceConfig {
  readonly page_title: string;
  readonly nav_label: string;
  readonly supporter_message: string;
  readonly currency: OpenFinanceCurrency;
  readonly visibility: OpenFinanceVisibility;
  readonly primary_platform: DonationPlatformId | null;
  readonly platforms: readonly OpenFinancePlatformConfig[];
  readonly cost_items: readonly OpenFinanceCostItem[];
  readonly funding_goal: OpenFinanceFundingGoal | null;
}

export interface OpenFinancePublicPlatform {
  readonly platform: DonationPlatformId;
  readonly name: string;
  readonly url: AllowlistedDonationUrl;
  readonly host: string;
  readonly handle: string;
  readonly label: string;
  readonly description?: string;
  readonly is_primary: boolean;
}

export interface OpenFinancePublicCostItem {
  readonly id: string;
  readonly label: string;
  readonly category: OpenFinanceCostCategory;
  readonly cadence: OpenFinanceCostCadence;
  readonly amount_cents: number;
  readonly monthly_equivalent_cents: number;
  readonly annual_equivalent_cents: number;
  readonly vendor?: string;
  readonly notes?: string;
  readonly receipt_url?: string;
  readonly incurred_date?: string;
}

export interface OpenFinanceFundingGoalSummary {
  readonly period: 'monthly' | 'annual';
  readonly target_cents: number;
  readonly received_cents: number;
  readonly remaining_cents: number;
  readonly progress_percent: number;
  readonly raw_percent: number;
  readonly label?: string;
  readonly as_of_date?: string;
}

export interface OpenFinanceCostTotals {
  readonly recurring_monthly_direct_cents: number;
  readonly recurring_annual_direct_cents: number;
  readonly monthly_operating_cents: number;
  readonly annual_operating_cents: number;
  readonly one_time_cents: number;
  readonly first_year_total_cents: number;
  readonly active_item_count: number;
}

export interface OpenFinancePublicSummary {
  readonly page_title: string;
  readonly nav_label: string;
  readonly supporter_message: string;
  readonly currency: OpenFinanceCurrency;
  readonly visibility: OpenFinanceVisibility;
  readonly platforms: readonly OpenFinancePublicPlatform[];
  readonly cost_items: readonly OpenFinancePublicCostItem[];
  readonly totals: OpenFinanceCostTotals;
  readonly funding_goal: OpenFinanceFundingGoalSummary | null;
  readonly updated_at: string | null;
}

export interface OpenFinanceAdminConfigResponse {
  readonly config: OpenFinanceConfig;
  readonly summary: OpenFinancePublicSummary;
  readonly updated_at: string | null;
  readonly updated_by: string | null;
  readonly persistence_available: boolean;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional security check rejecting ASCII control characters in donation URLs
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007F\\]/;
const ENCODED_SLASH_RE = /%(?:2f|5c)/i;
const OPEN_FINANCE_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isOpenFinanceIsoDate(value: string): boolean {
  return OPEN_FINANCE_ISO_DATE_RE.test(value);
}

/**
 * Validates an optional HTTPS receipt or invoice link attached to an operating cost line item.
 * Rejects non-HTTPS protocols, credentials, custom ports, control characters, and traversal segments.
 */
export function validateReceiptHttpsUrl(rawUrl: string): ReceiptHttpsUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Receipt URL must not be empty when provided.' };
  }
  if (trimmed.length > 256) {
    return { ok: false, error: 'Receipt URL must be at most 256 characters.' };
  }
  if (CONTROL_OR_SPACE_RE.test(trimmed)) {
    return {
      ok: false,
      error: 'Receipt URL must not contain whitespace, control characters, or backslashes.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Receipt URL must be a valid https:// URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `Receipt URL must use https:// (got ${parsed.protocol}).` };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Receipt URL must not include embedded credentials.' };
  }
  if (parsed.port !== '') {
    return { ok: false, error: 'Receipt URL must not specify a custom port.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) {
    return { ok: false, error: 'Receipt URL must specify a valid public hostname.' };
  }
  if (ENCODED_SLASH_RE.test(parsed.pathname)) {
    return { ok: false, error: 'Receipt URL path contains disallowed encoded separators.' };
  }
  for (const segment of parsed.pathname.split('/').filter(Boolean)) {
    if (segment === '.' || segment === '..') {
      return { ok: false, error: 'Receipt URL path must not contain traversal segments.' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

export function isDonationPlatformId(value: unknown): value is DonationPlatformId {
  return typeof value === 'string' && (DONATION_PLATFORM_IDS as readonly string[]).includes(value);
}

export function isOpenFinanceCostCategory(value: unknown): value is OpenFinanceCostCategory {
  return typeof value === 'string' && (OPEN_FINANCE_COST_CATEGORIES as readonly string[]).includes(value);
}

export function isOpenFinanceCostCadence(value: unknown): value is OpenFinanceCostCadence {
  return typeof value === 'string' && (OPEN_FINANCE_COST_CADENCES as readonly string[]).includes(value);
}

export function isOpenFinanceCurrency(value: unknown): value is OpenFinanceCurrency {
  return typeof value === 'string' && (OPEN_FINANCE_CURRENCIES as readonly string[]).includes(value);
}

/**
 * Strictly validates and canonicalizes a donation platform URL against the platform allowlist.
 * Rejects non-HTTPS protocols, credentials, custom ports, query/hash smuggling, arbitrary hosts,
 * path traversal, and malformed handles.
 */
export function validateDonationPlatformUrl(
  platform: DonationPlatformId,
  rawUrl: string
): DonationUrlValidationResult {
  const spec = DONATION_PLATFORM_REGISTRY[platform];
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: `${spec.name} URL is required.` };
  }
  if (CONTROL_OR_SPACE_RE.test(trimmed)) {
    return {
      ok: false,
      error: `${spec.name} URL must not contain whitespace, control characters, or backslashes.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: `${spec.name} URL must be a valid HTTPS URL (for example, ${spec.placeholderUrl}).`,
    };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `${spec.name} URL must use https:// (got ${parsed.protocol}).` };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: `${spec.name} URL must not include embedded credentials.` };
  }
  if (parsed.port !== '') {
    return { ok: false, error: `${spec.name} URL must not specify a custom port.` };
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return { ok: false, error: `${spec.name} URL must not include query parameters or hash fragments.` };
  }

  const host = parsed.hostname.toLowerCase();
  if (!spec.allowedHosts.includes(host)) {
    return {
      ok: false,
      error: `${spec.name} URL host '${host}' is not allowlisted (expected ${spec.allowedHosts.join(' or ')}).`,
    };
  }

  if (ENCODED_SLASH_RE.test(parsed.pathname)) {
    return { ok: false, error: `${spec.name} URL path contains disallowed encoded separators.` };
  }

  const rawSegments = parsed.pathname.split('/').filter(Boolean);
  for (const segment of rawSegments) {
    if (segment === '.' || segment === '..') {
      return { ok: false, error: `${spec.name} URL path must not contain traversal segments.` };
    }
  }

  let handle: string;
  if (spec.pathMode === 'sponsors_prefix') {
    if (rawSegments.length !== 2 || rawSegments[0]?.toLowerCase() !== 'sponsors') {
      return {
        ok: false,
        error: `${spec.name} URL must match ${spec.canonicalPrefix}<handle>.`,
      };
    }
    handle = rawSegments[1] ?? '';
    if (handle.includes('--')) {
      return { ok: false, error: `${spec.name} handle '${handle}' must not contain consecutive hyphens.` };
    }
  } else {
    if (rawSegments.length !== 1) {
      return {
        ok: false,
        error: `${spec.name} URL must match ${spec.canonicalPrefix}<handle>.`,
      };
    }
    handle = rawSegments[0] ?? '';
  }

  if (!spec.handlePattern.test(handle) || handle.includes('..')) {
    return {
      ok: false,
      error: `${spec.name} handle '${handle}' is invalid (for example, ${spec.handleExample}).`,
    };
  }

  const canonical = `${spec.canonicalPrefix}${handle}` as AllowlistedDonationUrl;
  return {
    ok: true,
    url: canonical,
    handle,
    host: spec.canonicalHost,
  };
}

/**
 * Accepts either a full allowlisted HTTPS URL or a bare handle/slug for a supported platform
 * and validates it through the strict allowlist validator.
 */
export function buildDonationPlatformUrl(
  platform: DonationPlatformId,
  handleOrUrl: string
): DonationUrlValidationResult {
  const trimmed = handleOrUrl.trim();
  if (!trimmed) {
    return { ok: false, error: `${DONATION_PLATFORM_REGISTRY[platform].name} handle or URL is required.` };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.includes('://')) {
    return validateDonationPlatformUrl(platform, trimmed);
  }
  if (trimmed.includes('/') || trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('@')) {
    return {
      ok: false,
      error: `${DONATION_PLATFORM_REGISTRY[platform].name} handle '${trimmed}' contains disallowed URL characters.`,
    };
  }
  const spec = DONATION_PLATFORM_REGISTRY[platform];
  return validateDonationPlatformUrl(platform, `${spec.canonicalPrefix}${trimmed}`);
}

/**
 * Exact integer-cents cost rollup with zero floating-point drift across recurring monthly,
 * recurring annual, and one-time operating expenses.
 */
export function computeOpenFinanceTotals(costItems: readonly OpenFinanceCostItem[]): OpenFinanceCostTotals {
  let recurringMonthlyDirectCents = 0;
  let recurringAnnualDirectCents = 0;
  let oneTimeCents = 0;
  let activeItemCount = 0;

  for (const item of costItems) {
    if (item.active === false) {
      continue;
    }
    activeItemCount += 1;
    switch (item.cadence) {
      case 'monthly':
        recurringMonthlyDirectCents += item.amount_cents;
        break;
      case 'annual':
        recurringAnnualDirectCents += item.amount_cents;
        break;
      case 'one_time':
        oneTimeCents += item.amount_cents;
        break;
      default: {
        const _exhaustive: never = item.cadence;
        throw new Error(`Unhandled cadence: ${String(_exhaustive)}`);
      }
    }
  }

  const annualOperatingCents = recurringMonthlyDirectCents * 12 + recurringAnnualDirectCents;
  const monthlyOperatingCents = Math.round(annualOperatingCents / 12);
  const firstYearTotalCents = annualOperatingCents + oneTimeCents;

  return {
    recurring_monthly_direct_cents: recurringMonthlyDirectCents,
    recurring_annual_direct_cents: recurringAnnualDirectCents,
    monthly_operating_cents: monthlyOperatingCents,
    annual_operating_cents: annualOperatingCents,
    one_time_cents: oneTimeCents,
    first_year_total_cents: firstYearTotalCents,
    active_item_count: activeItemCount,
  };
}

export function computeFundingGoalSummary(
  goal: OpenFinanceFundingGoal | null,
  totals: OpenFinanceCostTotals
): OpenFinanceFundingGoalSummary | null {
  if (!goal?.enabled) {
    return null;
  }
  const effectiveTarget =
    goal.target_cents > 0
      ? goal.target_cents
      : goal.period === 'monthly'
        ? totals.monthly_operating_cents
        : totals.annual_operating_cents;

  const rawPercent = effectiveTarget > 0 ? Math.round((goal.received_cents * 100) / effectiveTarget) : 0;
  const progressPercent = Math.min(100, Math.max(0, rawPercent));
  const remainingCents = Math.max(0, effectiveTarget - goal.received_cents);

  return {
    period: goal.period,
    target_cents: effectiveTarget,
    received_cents: goal.received_cents,
    remaining_cents: remainingCents,
    progress_percent: progressPercent,
    raw_percent: rawPercent,
    ...(goal.label ? { label: goal.label } : {}),
    ...(goal.as_of_date ? { as_of_date: goal.as_of_date } : {}),
  };
}

export function buildOpenFinancePublicSummary(
  config: OpenFinanceConfig,
  updatedAt: string | null = null
): OpenFinancePublicSummary {
  const totals = computeOpenFinanceTotals(config.cost_items);
  const fundingGoal = computeFundingGoalSummary(config.funding_goal, totals);

  const enabledPlatforms = config.platforms.filter((p) => p.enabled);
  const effectivePrimary =
    config.primary_platform && enabledPlatforms.some((p) => p.platform === config.primary_platform)
      ? config.primary_platform
      : (enabledPlatforms[0]?.platform ?? null);

  const publicPlatforms: OpenFinancePublicPlatform[] = enabledPlatforms.map((entry) => {
    const spec = DONATION_PLATFORM_REGISTRY[entry.platform];
    return {
      platform: entry.platform,
      name: spec.name,
      url: entry.url,
      host: spec.canonicalHost,
      handle: entry.handle,
      label: entry.label,
      ...(entry.description ? { description: entry.description } : {}),
      is_primary: entry.platform === effectivePrimary,
    };
  });

  const publicItems: OpenFinancePublicCostItem[] = config.cost_items
    .filter((item) => item.active !== false)
    .map((item) => {
      const monthlyEquivalentCents =
        item.cadence === 'monthly'
          ? item.amount_cents
          : item.cadence === 'annual'
            ? Math.round(item.amount_cents / 12)
            : 0;
      const annualEquivalentCents =
        item.cadence === 'monthly'
          ? item.amount_cents * 12
          : item.cadence === 'annual'
            ? item.amount_cents
            : 0;

      return {
        id: item.id,
        label: item.label,
        category: item.category,
        cadence: item.cadence,
        amount_cents: item.amount_cents,
        monthly_equivalent_cents: monthlyEquivalentCents,
        annual_equivalent_cents: annualEquivalentCents,
        ...(item.vendor ? { vendor: item.vendor } : {}),
        ...(item.notes ? { notes: item.notes } : {}),
        ...(item.receipt_url ? { receipt_url: item.receipt_url } : {}),
        ...(item.incurred_date ? { incurred_date: item.incurred_date } : {}),
      };
    });

  return {
    page_title: config.page_title,
    nav_label: config.nav_label,
    supporter_message: config.supporter_message,
    currency: config.currency,
    visibility: config.visibility,
    platforms: publicPlatforms,
    cost_items: publicItems,
    totals,
    funding_goal: fundingGoal,
    updated_at: updatedAt,
  };
}

const CURRENCY_PREFIX: Readonly<Record<OpenFinanceCurrency, string>> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  CAD: 'CA$',
  AUD: 'A$',
};

/**
 * Formats integer cents as currency using exact integer division and modulo (no float division).
 */
export function formatCurrencyCents(cents: number, currency: OpenFinanceCurrency = 'USD'): string {
  const safe = Number.isSafeInteger(cents) ? cents : Number.isFinite(cents) ? Math.round(cents) : 0;
  const negative = safe < 0;
  const abs = Math.abs(safe);
  const whole = Math.trunc(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${CURRENCY_PREFIX[currency]}${grouped}.${frac}`;
}
